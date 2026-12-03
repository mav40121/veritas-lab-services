// tests/integration/newsletter-form-token.test.ts
//
// NL2 (Michael 2026-12-01, option 1, step 2): since 11/25, 457 of 507 newsletter signups came through the homepage form,
// none named, one to three an hour from rotating networks, so the per-IP limit never tripped and the hidden field stayed
// empty: they post straight to the API. A signup is now stored only with a form token our own page fetched from
// GET /api/newsletter/form-token 3 seconds to 12 hours before (server/newsletterGuards.ts). This boots the real routes and pins:
//   1. GET /api/newsletter/form-token: public, 200 { token, turnstileSiteKey } (NL3; null with Turnstile off) and nothing
//      else, not cached, "<issuedAtMs>.<64 hex>",
//      signed as documented: HMAC-SHA256 over "nlform:" + issuedAtMs, keyed with HMAC-SHA256(JWT_SECRET, "newsletter-form-token-key")
//   2. no token, an empty or non-string one, a malformed one, a tampered one (signature or time changed), one signed with
//      another secret, a 1-second-old one, a future-dated one, a 13-hour-old one and one exactly 12 hours old: each answers
//      exactly what a real signup gets, 200 {"success":true,"message":"subscribed"}, and stores and changes no row (an
//      unsubscribed row stays unsubscribed)
//   3. a refused post isn't counted by the per-IP limit: after 8 of them from one IP, 5 real signups still go through
//      and the 6th is 429
//   4. a valid token older than 3 seconds stores the row: one signed 4 seconds back, and the real flow (fetch a token,
//      wait over 3 seconds as a person would, post); the same fetched token posted at once stores nothing
//   5. the boundaries: 2.999 s refused, 3 s accepted, 12 h less 1 ms accepted, 12 h refused
//   6. the older guards still answer first: a filled honeypot with a valid token stores nothing; a reserved address with
//      no token answers success; a bad address with no token is still the 400 it always was
//   7. GET /api/admin/newsletter/guard-counts: 403 without the x-admin-secret header, with a wrong one, or with the secret
//      only in the URL; with it, counts by reason that match this run, and no address or IP in the answer
//   8. untouched: the unsubscribe link works with no form token, and the admin send's dry run lists the stored rows only
//   9. no email on signup (NL1): no request in this run made an outbound fetch
// On NL1's routes (origin/fix/newsletter-no-welcome-email, e1180d2b) 26 checks fail, in sections 1, 2, 3, 4 (the at-once
// case), 5, 7 and 8: there is no token route, every refused post stored a row, the bots' posts used up the IP's hour,
// and their addresses were on the admin send's list.
// Every outbound fetch from the server is captured at the network edge and answered locally; nothing leaves the machine.
// Run: npm run test:newsletter-form-token

import http from "node:http";
import crypto from "node:crypto";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}

// Every fetch the server makes (the test itself calls realFetch) is recorded and answered here, never sent.
const sent: Array<{ url: string }> = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any) => {
  sent.push({ url: typeof input === "string" ? input : input?.url || String(input) });
  return new Response(JSON.stringify({ id: `test-${sent.length}` }), { status: 200, headers: { "Content-Type": "application/json" } });
}) as any;

// The derivation, written out here on its own so a change to the token's format fails this test.
const JWT = process.env.JWT_SECRET || "";
const ADMIN = process.env.ADMIN_SECRET || "";
const keyFrom = (secret: string) => crypto.createHmac("sha256", secret).update("newsletter-form-token-key").digest();
const signAt = (ms: number, secret = JWT) => `${ms}.${crypto.createHmac("sha256", keyFrom(secret)).update(`nlform:${ms}`).digest("hex")}`;
const HOUR = 60 * 60 * 1000;
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

async function main() {
  if (!JWT || !ADMIN) throw new Error("Run with JWT_SECRET and ADMIN_SECRET set to dummy values (npm run test:newsletter-form-token).");
  const guards: any = await import("../../server/newsletterGuards");
  const { registerRoutes } = await import("../../server/routes");
  const { db } = await import("../../server/db");
  const { unsubscribeToken } = await import("../../server/newsletter");
  const sqlite = (db as any).$client;
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;

  let ipN = 0;
  const nextIp = () => `203.0.113.${++ipN}`; // RFC 5737 documentation range, one per case
  const subscribe = async (body: Record<string, unknown>, ip: string) => {
    const r = await realFetch(base + "/api/newsletter/subscribe", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip }, body: JSON.stringify(body),
    });
    return { status: r.status, text: await r.text() };
  };
  const rowsFor = (email: string) => Number((sqlite.prepare("SELECT COUNT(*) AS n FROM newsletter_subscribers WHERE email = ?").get(email) as any).n);
  const allRows = () => Number((sqlite.prepare("SELECT COUNT(*) AS n FROM newsletter_subscribers").get() as any).n);
  const counts = async () => (await (await realFetch(base + "/api/admin/newsletter/guard-counts", { headers: { "x-admin-secret": ADMIN } })).json()) as any;
  const stamp = Date.now();
  const SUBSCRIBED = JSON.stringify({ success: true, message: "subscribed" });
  const expected = { passed: 0, missing: 0, malformed: 0, tampered: 0, tooNew: 0, expired: 0 };

  try {
    const counts0 = await counts().catch(() => ({}));

    // 1. the token route
    const t1 = await realFetch(base + "/api/newsletter/form-token");
    const t1Body = (await t1.json().catch(() => ({}))) as any;
    const issued = Number(String(t1Body.token || "").split(".")[0]);
    // NL3 (2026-12-03) added the public Turnstile site key beside the token, null here with Turnstile off (newsletter-turnstile.test.ts).
    check("1. GET /api/newsletter/form-token with no sign-in: 200 with { token, turnstileSiteKey: null } and nothing else", t1.status === 200 && Object.keys(t1Body).join() === "token,turnstileSiteKey" && t1Body.turnstileSiteKey === null, `${t1.status} ${JSON.stringify(t1Body).slice(0, 120)}`);
    check("1. the token is <issuedAtMs>.<64 hex>, issued now", /^\d{13}\.[0-9a-f]{64}$/.test(t1Body.token || "") && Math.abs(Date.now() - issued) < 5000, String(t1Body.token).slice(0, 30));
    check("1. it is signed as documented (HMAC over 'nlform:' + issuedAtMs, key derived from JWT_SECRET)", t1Body.token === signAt(issued));
    check("1. it is not cached", /no-store/.test(t1.headers.get("cache-control") || ""), t1.headers.get("cache-control") || "none");

    // 2. refused tokens: the same answer as a real signup, no row
    const old = Date.now() - 60_000;
    const good = signAt(old);
    const flipped = good.slice(0, -1) + (good.endsWith("0") ? "1" : "0");
    const movedTime = `${old - 1000}.${good.split(".")[1]}`;
    const refusedCases: Array<[string, unknown, keyof typeof expected]> = [
      ["no token at all", undefined, "missing"],
      ["an empty token", "", "missing"],
      ["a number", 12345, "malformed"],
      ["a word", "not-a-token", "malformed"],
      ["a time with no signature", String(old), "malformed"],
      ["an uppercase signature", good.toUpperCase(), "malformed"],
      ["a tampered signature (one character changed)", flipped, "tampered"],
      ["a tampered time (signature from another time)", movedTime, "tampered"],
      ["a token signed with another secret", signAt(old, "some-other-secret"), "tampered"],
      ["a 1-second-old token", signAt(Date.now() - 1000), "tooNew"],
      ["a token dated 1 minute in the future", signAt(Date.now() + 60_000), "tooNew"],
      ["a 13-hour-old token", signAt(Date.now() - 13 * HOUR), "expired"],
      ["a token exactly 12 hours old", signAt(Date.now() - 12 * HOUR - 50), "expired"],
    ];
    const before2 = allRows();
    for (const [label, token, reason] of refusedCases) {
      const email = `nl2-refused-${label.replace(/\W+/g, "-")}-${stamp}@veritas-it-mail.com`;
      const body: Record<string, unknown> = { email, source: "homepage", website: "" };
      if (token !== undefined) body.formToken = token;
      const r = await subscribe(body, nextIp());
      expected[reason]++;
      check(`2. ${label}: 200 with exactly a real signup's answer, no row`, r.status === 200 && r.text === SUBSCRIBED && rowsFor(email) === 0, `${r.status} ${r.text} rows ${rowsFor(email)}`);
    }
    check("2. none of the refused posts added a row", allRows() === before2, `${before2} -> ${allRows()}`);
    const gone = `nl2-unsubscribed-${stamp}@veritas-it-mail.com`;
    sqlite.prepare("INSERT INTO newsletter_subscribers (email, source, subscribed_at, unsubscribed_at, active) VALUES (?, 'homepage', ?, ?, 0)").run(gone, new Date().toISOString(), new Date().toISOString());
    const g = await subscribe({ email: gone, website: "" }, nextIp());
    expected.missing++;
    const gRow = sqlite.prepare("SELECT active FROM newsletter_subscribers WHERE email = ?").get(gone) as any;
    check("2. an unsubscribed address posted with no token: the success answer, and the row stays unsubscribed", g.text === SUBSCRIBED && gRow?.active === 0, `${g.text} ${JSON.stringify(gRow)}`);

    // 3. a refused post isn't counted by the per-IP limit
    const rlIp = nextIp();
    for (let i = 0; i < 8; i++) { await subscribe({ email: `nl2-rl-bot-${i}-${stamp}@gmail.com`, website: "" }, rlIp); expected.missing++; }
    let realOk = 0;
    for (let i = 0; i < 5; i++) {
      const r = await subscribe({ email: `nl2-rl-${i}-${stamp}@veritas-it-mail.com`, website: "", formToken: signAt(Date.now() - 10_000) }, rlIp);
      expected.passed++;
      if (r.status === 200 && r.text === SUBSCRIBED) realOk++;
    }
    check("3. after 8 token-less posts from one IP, 5 real signups from it all subscribe", realOk === 5, `${realOk} of 5`);
    const sixth = await subscribe({ email: `nl2-rl-5-${stamp}@veritas-it-mail.com`, website: "", formToken: signAt(Date.now() - 10_000) }, rlIp);
    expected.passed++;
    check("3. the 6th real signup is 429, as before", sixth.status === 429, `${sixth.status}`);

    // 4. a valid token older than 3 seconds stores the row
    const signed = `nl2-signed-${stamp}@veritas-it-mail.com`;
    const s = await subscribe({ email: signed, source: "upgrade-tea-table", website: "", formToken: signAt(Date.now() - 4000) }, nextIp());
    expected.passed++;
    const sRow = sqlite.prepare("SELECT source, active FROM newsletter_subscribers WHERE email = ?").get(signed) as any;
    check("4. a token signed 4 seconds back: subscribed, one row with its source, active", s.text === SUBSCRIBED && rowsFor(signed) === 1 && sRow?.source === "upgrade-tea-table" && sRow?.active === 1, `${s.text} ${JSON.stringify(sRow)}`);
    const fetched = ((await (await realFetch(base + "/api/newsletter/form-token")).json().catch(() => ({}))) as any).token;
    const atOnce = `nl2-at-once-${stamp}@veritas-it-mail.com`;
    const a = await subscribe({ email: atOnce, website: "", formToken: fetched }, nextIp());
    expected.tooNew++;
    check("4. a token fetched from the route and posted at once: the success answer, no row", a.text === SUBSCRIBED && rowsFor(atOnce) === 0, `${a.text} rows ${rowsFor(atOnce)}`);
    await sleep(3200);
    const person = `nl2-person-${stamp}@veritas-it-mail.com`;
    const p = await subscribe({ email: person, source: "homepage", website: "", formToken: fetched }, nextIp());
    expected.passed++;
    check("4. the same fetched token 3.2 seconds later (a person typing): subscribed and stored", p.text === SUBSCRIBED && rowsFor(person) === 1, `${p.text} rows ${rowsFor(person)}`);
    const again = await subscribe({ email: person, website: "", formToken: fetched }, nextIp());
    expected.passed++;
    check("4. the same address again with a token: already_subscribed, still one row", JSON.parse(again.text).message === "already_subscribed" && rowsFor(person) === 1, again.text);

    // 5. the boundaries, on the check itself (it counts nothing)
    const refusal = guards.newsletterFormTokenRefusal;
    if (typeof refusal !== "function") {
      check("5. newsletterFormTokenRefusal exists in server/newsletterGuards.ts", false);
    } else {
      const t0 = 1_800_000_000_000;
      const tok = signAt(t0);
      check("5. 2.999 seconds old: tooNew", refusal(tok, t0 + 2999) === "tooNew");
      check("5. 3 seconds old: accepted", refusal(tok, t0 + 3000) === null);
      check("5. 12 hours less 1 ms old: accepted", refusal(tok, t0 + 12 * HOUR - 1) === null);
      check("5. 12 hours old: expired", refusal(tok, t0 + 12 * HOUR) === "expired");
      check("5. the server's own issue matches this test's derivation", guards.issueNewsletterFormToken(t0) === tok);
      check("5. null, a non-string and an object are refused", refusal(null, t0) === "missing" && refusal(["x"], t0) === "malformed" && refusal({ a: 1 }, t0) === "malformed");
    }

    // 6. the older guards still answer first
    const hp = `nl2-honeypot-${stamp}@veritas-it-mail.com`;
    const h = await subscribe({ email: hp, website: "http://spam.example", formToken: signAt(Date.now() - 10_000) }, nextIp());
    check("6. a filled honeypot with a valid token: the success answer, no row (and the token check never ran)", h.text === SUBSCRIBED && rowsFor(hp) === 0, h.text);
    const res6 = await subscribe({ email: `pw-nl2-${stamp}@example.com`, website: "" }, nextIp());
    check("6. a reserved test address with no token: the success answer, no row", res6.text === SUBSCRIBED && rowsFor(`pw-nl2-${stamp}@example.com`) === 0, res6.text);
    const bad = await subscribe({ email: "not-an-address", website: "" }, nextIp());
    check("6. a bad address with no token: still the 400 it always was", bad.status === 400, `${bad.status} ${bad.text}`);

    // 7. the admin counts
    const noHeader = await realFetch(base + "/api/admin/newsletter/guard-counts");
    const wrong = await realFetch(base + "/api/admin/newsletter/guard-counts", { headers: { "x-admin-secret": "wrong" } });
    const inUrl = await realFetch(base + `/api/admin/newsletter/guard-counts?secret=${encodeURIComponent(ADMIN)}`);
    check("7. guard-counts: 403 with no header, a wrong one, or the secret only in the URL", noHeader.status === 403 && wrong.status === 403 && inUrl.status === 403, `${noHeader.status} ${wrong.status} ${inUrl.status}`);
    const okRes = await realFetch(base + "/api/admin/newsletter/guard-counts", { headers: { "x-admin-secret": ADMIN } });
    const okText = await okRes.text();
    const c = (() => { try { return JSON.parse(okText || "{}"); } catch { return {} as any; } })();
    const prior = (counts0 as any).formToken || { passed: 0, missing: 0, malformed: 0, tampered: 0, tooNew: 0, expired: 0 };
    const got = Object.fromEntries(Object.keys(expected).map((k) => [k, (c.formToken?.[k] ?? -1) - (prior[k] ?? 0)]));
    check("7. with the header: 200, counts by reason equal to this run's posts", okRes.status === 200 && JSON.stringify(got) === JSON.stringify(expected), `got ${JSON.stringify(got)} expected ${JSON.stringify(expected)}`);
    const refusedTotal = expected.missing + expected.malformed + expected.tampered + expected.tooNew + expected.expired;
    check("7. refused is the sum of the reasons, and since is a time", c.formToken?.refused - ((prior as any).refused ?? 0) === refusedTotal && !Number.isNaN(Date.parse(c.since)), `${c.formToken?.refused} ${c.since}`);
    check("7. no address and no IP in the answer", !okText.includes("@") && !/\d+\.\d+\.\d+\.\d+/.test(okText), okText);

    // 8. untouched: unsubscribe and the admin send
    const u = await realFetch(base + `/api/newsletter/unsubscribe?e=${encodeURIComponent(person)}&t=${unsubscribeToken(person)}`);
    const uRow = sqlite.prepare("SELECT active FROM newsletter_subscribers WHERE email = ?").get(person) as any;
    check("8. the unsubscribe link works with no form token", u.status === 200 && /You have been unsubscribed/.test(await u.text()) && uRow?.active === 0, JSON.stringify(uRow));
    const dry = await realFetch(base + "/api/admin/newsletter/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, dryRun: true }) });
    const dryBody = (await dry.json().catch(() => ({}))) as any;
    const recips: string[] = dryBody.recipients || [];
    check("8. the admin send's dry run needs no form token and lists the stored signup", dry.status === 200 && dryBody.dryRun === true && recips.includes(signed), `${dry.status} ${dryBody.recipientCount}`);
    check("8. and no refused address", !recips.some((e) => e.startsWith("nl2-refused-") || e.startsWith("nl2-rl-bot-") || e === atOnce), "");

    // 9. no email on signup
    await sleep(300);
    check("9. the whole run made zero outbound fetches (no email on signup)", sent.length === 0, sent.map((m) => m.url).join(", "));
  } finally {
    server.close();
  }
  console.log(failures ? `${failures} FAIL` : "ALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
