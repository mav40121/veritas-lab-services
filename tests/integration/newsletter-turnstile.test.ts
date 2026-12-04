// tests/integration/newsletter-turnstile.test.ts
//
// NL3 (Michael 2026-12-03, Q4 option 1): NL2's form token stopped none of the bots (since 00:12Z on 12/3 it passed 122 and
// refused 0); they load our page in a real browser, get a token, and post about 4 nameless signups an hour, mostly real
// people's addresses. Cloudflare Turnstile now runs on every signup form, and POST /api/newsletter/subscribe asks
// Cloudflare's siteverify about the form's turnstileToken (server/newsletterGuards.ts checkNewsletterTurnstile). This boots
// the real routes with a local stand-in for siteverify and pins:
//   1. off (either key unset, or both): the form-token reply is { token, turnstileSiteKey: null }; a signup with a valid form
//      token and no Turnstile token is stored, as today (the gap: a bot that loaded the page is stored); nothing is asked of
//      Cloudflare; guard-counts says off
//   2. on: the reply carries the public site key; a missing, empty or non-string token, a failed verify, a spent token, an
//      over-long token, a wrong action (or none), a wrong hostname, a localhost hostname in production, and an unreachable
//      Cloudflare (closed port, an answer after the 5-second timeout, a 500 page) each answer exactly what a real signup gets
//      and store nothing; the same post that was stored with Turnstile off is not
//   3. on: a passing verify stores the row (www and the apex host; localhost only when NODE_ENV isn't production); the
//      siteverify POST is form-encoded and carries the secret and the token and no IP
//   4. a refused post isn't counted by the per-IP limit: after 8 from one IP, 5 real signups go through and the 6th is 429
//   5. the older guards answer first and never reach Cloudflare: a filled honeypot, a reserved address, a missing form
//      token; a bad address is still the 400
//   6. Cloudflare's published test secret: its answer (no action, hostname example.com) passes; the same answer under a
//      real secret is a wrong action; the boot line names the mode and never a key
//   7. GET /api/admin/newsletter/guard-counts: Turnstile counts by reason that match this run, on/off, and no address, IP,
//      token or secret; 403 without the header
//   8. untouched: the unsubscribe link and the admin send's dry run need no Turnstile token
//   9. the secret is in no response (body or header) and no log line; no request made any other outbound fetch (NL1: no
//      email on signup)
//  10. CSP: Cloudflare's origin is added to script-src and frame-src only; connect-src and the rest unchanged
//  11. NL4 (2026-12-04): the site key's shape decides. On 12/3 production's TURNSTILE_SITE_KEY held the text
//      "TURNSTILE_SITE_KEY"; Turnstile turned on with a key Cloudflare rejects and real signups were lost. That value and an
//      empty one are off (reply turnstileSiteKey null, a signup with no token stored, Cloudflare never asked, guard-counts
//      on false with reason site_key_bad_shape or keys_unset, a boot line that says why and prints no value); Cloudflare's
//      test site key and a well-formed 0x4 key are on (the reply carries the key, a signup with no token isn't stored). The
//      same for the secret: "TURNSTILE_SECRET_KEY" as its value is off with reason secret_key_bad_shape, an empty one
//      keys_unset, a test secret and a well-formed 0x4 secret on; both pasted names are off and the boot line names both.
//      The rules (shared/turnstileSiteKey.ts, newsletterGuards.ts turnstileSecretLooksRight) on tables of values, and the
//      signup forms read the reply through the site key's.
// On origin/main (NL2 only) sections 1 to 7 fail: there is no turnstileSiteKey in the reply, every post below with a valid
// form token is stored whatever its Turnstile token, and guard-counts has no turnstile block. On NL3 without NL4, section
// 11's checks for the pasted name fail: the reply carries it, the signup is refused as missing, and guard-counts says on.
// Every outbound fetch from the server is captured at the network edge; only the local siteverify stand-in is reached.
// Run: npm run test:newsletter-turnstile

import http from "node:http";
import crypto from "node:crypto";
import util from "node:util";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  process.stdout.write(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}\n`);
  if (!cond) failures++;
}

// Every line the server logs, to show the secret is never in one.
const logLines: string[] = [];
for (const level of ["log", "info", "warn", "error", "debug"] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    logLines.push(args.map((a) => (typeof a === "string" ? a : util.inspect(a, { depth: 5 }))).join(" "));
    original(...args);
  };
}

// A dummy secret with a Cloudflare key's shape (NL4), never a real key. Cloudflare's published test secret is used only in
// sections 6 and 11.
const SECRET = `0x4AAAAAAAnl3DummySecret${crypto.randomBytes(6).toString("hex")}`;
// The dummy site key has a Cloudflare site key's shape (NL4: anything else leaves Turnstile off); it is no real key.
const SITE_KEY = "0x4AAAAAAAnl3DummyPublicKey";
const CF_TEST_SECRET = "1x0000000000000000000000000000000AA";
const CF_TEST_SITE_KEY = "1x00000000000000000000AA";

// The local stand-in for Cloudflare's siteverify. The token picks the answer.
type StubCall = { secret: string; response: string; fields: string[]; contentType: string };
const stubCalls: StubCall[] = [];
const passAnswer = (hostname: string, action?: string) => ({
  success: true, "error-codes": [], challenge_ts: new Date().toISOString(), hostname, ...(action === undefined ? {} : { action }), cdata: "",
});
const stub = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const p = new URLSearchParams(body);
    const response = p.get("response") || "";
    stubCalls.push({ secret: p.get("secret") || "", response, fields: Array.from(p.keys()).sort(), contentType: String(req.headers["content-type"] || "") });
    const send = (status: number, obj: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
    switch (response) {
      case "tok-pass": return send(200, passAnswer("www.veritaslabservices.com", "newsletter"));
      case "tok-pass-apex": return send(200, passAnswer("veritaslabservices.com", "newsletter"));
      case "tok-pass-localhost": return send(200, passAnswer("localhost", "newsletter"));
      case "tok-wrong-action": return send(200, passAnswer("www.veritaslabservices.com", "login"));
      case "tok-no-action": return send(200, passAnswer("www.veritaslabservices.com"));
      case "tok-wrong-host": return send(200, passAnswer("bots.example.net", "newsletter"));
      case "tok-test-shape": return send(200, { success: true, "error-codes": [], challenge_ts: new Date().toISOString(), hostname: "example.com" });
      case "tok-spent": return send(200, { success: false, "error-codes": ["timeout-or-duplicate"] });
      case "tok-slow": return void setTimeout(() => send(200, passAnswer("www.veritaslabservices.com", "newsletter")), 6500);
      case "tok-500": res.writeHead(500, { "Content-Type": "text/html" }); return void res.end("<html>502 Bad Gateway</html>");
      default: return send(200, { success: false, "error-codes": ["invalid-input-response"] });
    }
  });
});

// Every fetch the server makes goes through here: the stand-in (and the closed port) are let through, anything else is
// recorded and answered locally, never sent.
const allowedPrefixes: string[] = [];
const sent: Array<{ url: string }> = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = typeof input === "string" ? input : input?.url || String(input);
  if (allowedPrefixes.some((p) => url.startsWith(p))) return realFetch(input, init);
  sent.push({ url });
  return new Response(JSON.stringify({ id: `test-${sent.length}` }), { status: 200, headers: { "Content-Type": "application/json" } });
}) as any;

const JWT = process.env.JWT_SECRET || "";
const ADMIN = process.env.ADMIN_SECRET || "";
const keyFrom = (secret: string) => crypto.createHmac("sha256", secret).update("newsletter-form-token-key").digest();
const signAt = (ms: number) => `${ms}.${crypto.createHmac("sha256", keyFrom(JWT)).update(`nlform:${ms}`).digest("hex")}`;
const validFormToken = () => signAt(Date.now() - 10_000);

function setKeys(siteKey: string | null, secret: string | null) {
  if (siteKey === null) delete process.env.TURNSTILE_SITE_KEY; else process.env.TURNSTILE_SITE_KEY = siteKey;
  if (secret === null) delete process.env.TURNSTILE_SECRET_KEY; else process.env.TURNSTILE_SECRET_KEY = secret;
}

async function main() {
  if (!JWT || !ADMIN) throw new Error("Run with JWT_SECRET and ADMIN_SECRET set to dummy values (npm run test:newsletter-turnstile).");
  if (process.env.TURNSTILE_SITE_KEY || process.env.TURNSTILE_SECRET_KEY) throw new Error("Run with the Turnstile keys unset; this test sets its own dummy ones.");
  const guards: any = await import("../../server/newsletterGuards");
  const { buildCsp } = await import("../../server/securityHeaders");
  const { registerRoutes } = await import("../../server/routes");
  const { db } = await import("../../server/db");
  const { unsubscribeToken } = await import("../../server/newsletter");
  const sqlite = (db as any).$client;

  await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
  const stubBase = `http://127.0.0.1:${(stub.address() as any).port}`;
  const closed = http.createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const closedBase = `http://127.0.0.1:${(closed.address() as any).port}`;
  await new Promise<void>((resolve) => closed.close(() => resolve()));
  allowedPrefixes.push(stubBase, closedBase);
  // Written so it runs to the end on a server without NL3 too, and shows every gap there.
  const pointAt = (url: string) => { if (typeof guards.setTurnstileSiteverifyUrl === "function") guards.setTurnstileSiteverifyUrl(url); };
  const bootLine = (): string => (typeof guards.turnstileBootLine === "function" ? guards.turnstileBootLine() : "");
  pointAt(`${stubBase}/turnstile/v0/siteverify`);

  const app = express();
  app.use(express.json({ limit: "1mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;

  const replies: string[] = []; // every reply body and header block, to look for the secret
  const keep = async (r: Response) => {
    const text = await r.text();
    replies.push(text, JSON.stringify(Array.from(r.headers.entries())));
    return text;
  };
  let ipN = 0;
  const nextIp = () => `198.51.100.${++ipN}`; // RFC 5737 documentation range, one per case
  const subscribe = async (body: Record<string, unknown>, ip = nextIp()) => {
    const r = await realFetch(base + "/api/newsletter/subscribe", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip }, body: JSON.stringify(body),
    });
    return { status: r.status, text: await keep(r) };
  };
  const formTokenReply = async () => {
    const r = await realFetch(base + "/api/newsletter/form-token");
    const text = await keep(r);
    return { status: r.status, body: (() => { try { return JSON.parse(text); } catch { return {}; } })() as any, text };
  };
  const guardCounts = async () => {
    const r = await realFetch(base + "/api/admin/newsletter/guard-counts", { headers: { "x-admin-secret": ADMIN } });
    const text = await keep(r);
    return { status: r.status, text, body: (() => { try { return JSON.parse(text); } catch { return {}; } })() as any };
  };
  const rowsFor = (email: string) => Number((sqlite.prepare("SELECT COUNT(*) AS n FROM newsletter_subscribers WHERE email = ?").get(email) as any).n);
  const allRows = () => Number((sqlite.prepare("SELECT COUNT(*) AS n FROM newsletter_subscribers").get() as any).n);
  const stamp = Date.now();
  const addr = (label: string) => `nl3-${label}-${stamp}@veritas-it-mail.com`.toLowerCase(); // stored lowercased
  const SUBSCRIBED = JSON.stringify({ success: true, message: "subscribed" });
  const expected = { passed: 0, missing: 0, failed: 0, wrongAction: 0, wrongHost: 0, unreachable: 0 };
  const priorCounts = (await guardCounts()).body?.turnstile || {};

  try {
    // 1. off
    check("1. off: the boot line says Turnstile is off", logLines.some((l) => /Turnstile is off/.test(l)), logLines.filter((l) => /Turnstile/.test(l)).join(" | "));
    const off = await formTokenReply();
    check("1. off: GET /api/newsletter/form-token is { token, turnstileSiteKey: null }", off.status === 200 && Object.keys(off.body).join() === "token,turnstileSiteKey" && off.body.turnstileSiteKey === null, off.text.slice(0, 140));
    const gap = addr("off-gap");
    const g = await subscribe({ email: gap, source: "homepage", website: "", formToken: validFormToken() });
    check("1. off: a post with a valid form token and no Turnstile token is stored, as today (the bots' way in)", g.text === SUBSCRIBED && rowsFor(gap) === 1, `${g.text} rows ${rowsFor(gap)}`);
    const junk = addr("off-junk-token");
    const j = await subscribe({ email: junk, website: "", formToken: validFormToken(), turnstileToken: "anything" });
    check("1. off: a Turnstile token is ignored and the row stored", j.text === SUBSCRIBED && rowsFor(junk) === 1, j.text);
    for (const [label, site, secret] of [["only the site key set", SITE_KEY, null], ["only the secret set", null, SECRET]] as const) {
      setKeys(site, secret);
      const half = await formTokenReply();
      const email = addr(`off-${label.replace(/\W+/g, "-")}`);
      const h = await subscribe({ email, website: "", formToken: validFormToken() });
      check(`1. off with ${label}: no site key in the reply, and the signup is stored`, half.body.turnstileSiteKey === null && h.text === SUBSCRIBED && rowsFor(email) === 1, `${half.text.slice(0, 120)} ${h.text}`);
    }
    setKeys(null, null);
    check("1. off: Cloudflare was never asked", stubCalls.length === 0, `${stubCalls.length} calls`);
    const offCounts = await guardCounts();
    check("1. off: guard-counts says Turnstile is off", offCounts.body?.turnstile?.on === false, offCounts.text);

    // 2. on: refused
    setKeys(SITE_KEY, SECRET);
    const on = await formTokenReply();
    check("2. on: the reply carries the public site key", on.status === 200 && on.body.turnstileSiteKey === SITE_KEY && typeof on.body.token === "string", on.text.slice(0, 140));
    check("2. on: the boot line for these keys says on and holds no key", bootLine() === "[newsletter] Turnstile is on: signups need a Cloudflare Turnstile pass");
    const refused: Array<[string, unknown, keyof typeof expected]> = [
      ["no Turnstile token", undefined, "missing"],
      ["an empty Turnstile token", "", "missing"],
      ["a number for a token", 12345, "missing"],
      ["a token Cloudflare fails", "tok-fail", "failed"],
      ["a spent token", "tok-spent", "failed"],
      ["a token over 2048 characters", "x".repeat(2049), "failed"],
      ["a token for another action", "tok-wrong-action", "wrongAction"],
      ["a token with no action", "tok-no-action", "wrongAction"],
      ["a token for another hostname", "tok-wrong-host", "wrongHost"],
      ["a 500 page from Cloudflare", "tok-500", "unreachable"],
    ];
    const before2 = allRows();
    for (const [label, token, reason] of refused) {
      const email = addr(`refused-${label.replace(/\W+/g, "-")}`);
      const body: Record<string, unknown> = { email, source: "homepage", website: "", formToken: validFormToken() };
      if (token !== undefined) body.turnstileToken = token;
      const r = await subscribe(body);
      expected[reason]++;
      check(`2. ${label}: 200 with exactly a real signup's answer, no row`, r.status === 200 && r.text === SUBSCRIBED && rowsFor(email) === 0, `${r.status} ${r.text} rows ${rowsFor(email)}`);
    }
    const callsNoToken = stubCalls.filter((c) => c.response === "" || c.response === "12345" || c.response.length > 2048).length;
    check("2. a missing, non-string or over-long token never reaches Cloudflare", callsNoToken === 0, `${callsNoToken}`);
    const gapOn = addr("on-gap");
    const go = await subscribe({ email: gapOn, source: "homepage", website: "", formToken: validFormToken() });
    expected.missing++;
    check("2. the post section 1 stored (a valid form token, no Turnstile token) is now not stored", go.text === SUBSCRIBED && rowsFor(gapOn) === 0, go.text);
    process.env.NODE_ENV = "production";
    const prodLocal = addr("prod-localhost");
    const pl = await subscribe({ email: prodLocal, website: "", formToken: validFormToken(), turnstileToken: "tok-pass-localhost" });
    expected.wrongHost++;
    delete process.env.NODE_ENV;
    check("2. NODE_ENV=production: a pass for hostname localhost is a wrong host, no row", pl.text === SUBSCRIBED && rowsFor(prodLocal) === 0, pl.text);
    pointAt(`${closedBase}/turnstile/v0/siteverify`);
    const closedEmail = addr("closed-port");
    const cp = await subscribe({ email: closedEmail, website: "", formToken: validFormToken(), turnstileToken: "tok-pass" });
    expected.unreachable++;
    pointAt(`${stubBase}/turnstile/v0/siteverify`);
    check("2. Cloudflare unreachable (connection refused): the success answer, no row", cp.text === SUBSCRIBED && rowsFor(closedEmail) === 0, cp.text);
    const slowEmail = addr("slow");
    const t0 = Date.now();
    const sl = await subscribe({ email: slowEmail, website: "", formToken: validFormToken(), turnstileToken: "tok-slow" });
    const took = Date.now() - t0;
    expected.unreachable++;
    check("2. Cloudflare answers after 6.5 seconds: given up at 5, the success answer, no row (its late pass changes nothing)", sl.text === SUBSCRIBED && took >= 4900 && took < 6400 && rowsFor(slowEmail) === 0, `${took} ms ${sl.text}`);
    check("2. none of the refused posts added a row", allRows() === before2, `${before2} -> ${allRows()}`);

    // 3. on: passed
    const callsBefore3 = stubCalls.length;
    const passed = addr("passed");
    const p = await subscribe({ email: passed, name: "Pat Reader", source: "upgrade-tea-table", website: "", formToken: validFormToken(), turnstileToken: "tok-pass" });
    expected.passed++;
    const pRow = sqlite.prepare("SELECT name, source, active FROM newsletter_subscribers WHERE email = ?").get(passed) as any;
    check("3. a pass for www.veritaslabservices.com and action newsletter: stored with its name and source, active", p.text === SUBSCRIBED && rowsFor(passed) === 1 && pRow?.source === "upgrade-tea-table" && pRow?.name === "Pat Reader" && pRow?.active === 1, `${p.text} ${JSON.stringify(pRow)}`);
    const call = stubCalls[callsBefore3];
    check("3. the siteverify POST is form-encoded with the secret and the token, and nothing else (no IP)", !!call && /application\/x-www-form-urlencoded/.test(call.contentType) && call.secret === SECRET && call.response === "tok-pass" && call.fields.join() === "response,secret", JSON.stringify({ ...call, secret: call?.secret === SECRET ? "(the secret)" : "(other)" }));
    const apex = addr("apex");
    const ap = await subscribe({ email: apex, website: "", formToken: validFormToken(), turnstileToken: "tok-pass-apex" });
    expected.passed++;
    check("3. a pass for the apex host veritaslabservices.com: stored", ap.text === SUBSCRIBED && rowsFor(apex) === 1, ap.text);
    const local = addr("dev-localhost");
    const lo = await subscribe({ email: local, website: "", formToken: validFormToken(), turnstileToken: "tok-pass-localhost" });
    expected.passed++;
    check("3. NODE_ENV not production: a pass for localhost is stored", lo.text === SUBSCRIBED && rowsFor(local) === 1, lo.text);
    const again = await subscribe({ email: passed, website: "", formToken: validFormToken(), turnstileToken: "tok-pass" });
    expected.passed++;
    check("3. the same address again with a pass: already_subscribed, still one row", JSON.parse(again.text).message === "already_subscribed" && rowsFor(passed) === 1, again.text);

    // 4. refused posts aren't counted by the per-IP limit
    const rlIp = "198.51.100.200";
    for (let i = 0; i < 8; i++) { await subscribe({ email: addr(`rl-bot-${i}`), website: "", formToken: validFormToken(), turnstileToken: "tok-fail" }, rlIp); expected.failed++; }
    let realOk = 0;
    for (let i = 0; i < 5; i++) {
      const r = await subscribe({ email: addr(`rl-${i}`), website: "", formToken: validFormToken(), turnstileToken: "tok-pass" }, rlIp);
      expected.passed++;
      if (r.text === SUBSCRIBED && rowsFor(addr(`rl-${i}`)) === 1) realOk++;
    }
    check("4. after 8 refused posts from one IP, 5 passing signups from it are all stored", realOk === 5, `${realOk} of 5`);
    const sixth = await subscribe({ email: addr("rl-5"), website: "", formToken: validFormToken(), turnstileToken: "tok-pass" }, rlIp);
    expected.passed++;
    check("4. the 6th passing signup is 429, as before", sixth.status === 429 && rowsFor(addr("rl-5")) === 0, `${sixth.status}`);

    // 5. the older guards answer first and never reach Cloudflare
    const callsBefore5 = stubCalls.length;
    const hp = await subscribe({ email: addr("honeypot"), website: "http://spam.example", formToken: validFormToken(), turnstileToken: "tok-pass" });
    const rs = await subscribe({ email: `pw-nl3-${stamp}@example.com`, website: "", turnstileToken: "tok-pass" });
    const nf = await subscribe({ email: addr("no-form-token"), website: "", turnstileToken: "tok-pass" });
    const bad = await subscribe({ email: "not-an-address", website: "", turnstileToken: "tok-pass" });
    check("5. a filled honeypot, a reserved address and a missing form token: the success answer, no row", [hp, rs, nf].every((r) => r.text === SUBSCRIBED) && rowsFor(addr("honeypot")) + rowsFor(addr("no-form-token")) === 0, [hp, rs, nf].map((r) => r.text).join(" "));
    check("5. a bad address is still the 400", bad.status === 400, `${bad.status}`);
    check("5. none of them reached Cloudflare", stubCalls.length === callsBefore5, `${stubCalls.length - callsBefore5} calls`);

    // 6. Cloudflare's published test secret
    const shape = addr("cf-test-shape-real-secret");
    const sr = await subscribe({ email: shape, website: "", formToken: validFormToken(), turnstileToken: "tok-test-shape" });
    expected.wrongAction++;
    check("6. under a real secret, Cloudflare's test answer (no action, hostname example.com) is a wrong action, no row", sr.text === SUBSCRIBED && rowsFor(shape) === 0, sr.text);
    setKeys(CF_TEST_SITE_KEY, CF_TEST_SECRET);
    const testLine = bootLine();
    check("6. the boot line for Cloudflare's test keys says so and holds no key", /test keys/.test(testLine) && !testLine.includes(CF_TEST_SECRET) && !testLine.includes(CF_TEST_SITE_KEY), testLine);
    const cfTest = addr("cf-test-secret");
    const ct = await subscribe({ email: cfTest, website: "", formToken: validFormToken(), turnstileToken: "tok-test-shape" });
    expected.passed++;
    check("6. under Cloudflare's test secret, its test answer passes and the row is stored", ct.text === SUBSCRIBED && rowsFor(cfTest) === 1, ct.text);
    const cfFail = addr("cf-test-secret-fail");
    const cf = await subscribe({ email: cfFail, website: "", formToken: validFormToken(), turnstileToken: "tok-fail" });
    expected.failed++;
    check("6. under the test secret a failed answer is still refused", cf.text === SUBSCRIBED && rowsFor(cfFail) === 0, cf.text);
    setKeys(CF_TEST_SITE_KEY, SECRET);
    check("6. a test site key with a real secret: the boot line warns that no signup will pass", /no signup will pass/.test(bootLine()) && !bootLine().includes(SECRET), bootLine());
    setKeys(SITE_KEY, SECRET);

    // 7. guard-counts
    const noHeader = await realFetch(base + "/api/admin/newsletter/guard-counts");
    check("7. guard-counts: 403 without the header", noHeader.status === 403, `${noHeader.status}`);
    const c = await guardCounts();
    const t = c.body?.turnstile || {};
    const got = Object.fromEntries(Object.keys(expected).map((k) => [k, (t[k] ?? -1) - (priorCounts[k] ?? 0)]));
    check("7. Turnstile counts by reason equal this run's posts", c.status === 200 && JSON.stringify(got) === JSON.stringify(expected), `got ${JSON.stringify(got)} expected ${JSON.stringify(expected)}`);
    const refusedTotal = expected.missing + expected.failed + expected.wrongAction + expected.wrongHost + expected.unreachable;
    check("7. refused is the sum of the reasons, on is true, and the form token counts are still there", t.refused - (priorCounts.refused ?? 0) === refusedTotal && t.on === true && typeof c.body?.formToken?.passed === "number", c.text);
    check("7. no address, IP, token or secret in the answer", !c.text.includes("@") && !/\d+\.\d+\.\d+\.\d+/.test(c.text) && !c.text.includes("tok-") && !c.text.includes(SECRET), c.text);

    // 8. untouched
    const u = await realFetch(base + `/api/newsletter/unsubscribe?e=${encodeURIComponent(passed)}&t=${unsubscribeToken(passed)}`);
    const uText = await keep(u);
    const uRow = sqlite.prepare("SELECT active FROM newsletter_subscribers WHERE email = ?").get(passed) as any;
    check("8. with Turnstile on, the unsubscribe link works with no token", u.status === 200 && /You have been unsubscribed/.test(uText) && uRow?.active === 0, JSON.stringify(uRow));
    const dry = await realFetch(base + "/api/admin/newsletter/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, dryRun: true }) });
    const dryBody = JSON.parse((await keep(dry)) || "{}");
    const recips: string[] = dryBody.recipients || [];
    check("8. the admin send's dry run needs no Turnstile token, lists the stored signups and no refused address", dry.status === 200 && recips.includes(apex) && !recips.some((e) => e.includes("-refused-") || e.includes("-rl-bot-") || e === gapOn), `${dry.status} ${dryBody.recipientCount}`);

    // 9. the secret and outbound mail
    await new Promise((resolve) => setTimeout(resolve, 1500)); // the slow stand-in's late answer has landed
    check("9. the secret is in no response body or header", !replies.some((r) => r.includes(SECRET)), `${replies.length} replies looked at`);
    check("9. the secret is in no log line", !logLines.some((l) => l.includes(SECRET)), `${logLines.length} lines looked at`);
    check("9. Cloudflare's test secret is in no log line either", !logLines.some((l) => l.includes(CF_TEST_SECRET)));
    check("9. the whole run made no outbound fetch but the siteverify stand-in (no email on signup)", sent.length === 0, sent.map((m) => m.url).join(", "));

    // 10. CSP
    const csp = buildCsp(["'sha256-x'"]);
    const directive = (name: string) => csp.split("; ").find((d) => d.startsWith(name + " ")) || "";
    check("10. script-src adds https://challenges.cloudflare.com", directive("script-src") === "script-src 'self' 'sha256-x' https://www.googletagmanager.com https://challenges.cloudflare.com", directive("script-src"));
    check("10. frame-src adds https://challenges.cloudflare.com", directive("frame-src") === "frame-src 'self' blob: https://challenges.cloudflare.com", directive("frame-src"));
    check("10. connect-src is unchanged (the widget's own calls run in its frame)", directive("connect-src") === "connect-src 'self' https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://www.google.com https://*.sentry.io", directive("connect-src"));
    check("10. Cloudflare appears in no other directive", csp.split("; ").filter((d) => d.includes("challenges.cloudflare.com")).length === 2, csp);

    // 11. NL4: the site key's shape decides on or off
    const PASTED_NAME = "TURNSTILE_SITE_KEY"; // what production held on 2026-12-03
    const PASTED_SECRET_NAME = "TURNSTILE_SECRET_KEY"; // the same paste error, on the secret
    const BAD_SHAPE_LINE = "[newsletter] Turnstile site key doesn't look like a Cloudflare site key; Turnstile is off: signups skip the Cloudflare check";
    const BAD_SECRET_LINE = "[newsletter] Turnstile secret key doesn't look like a Cloudflare secret key; Turnstile is off: signups skip the Cloudflare check";
    const BOTH_BAD_LINE = "[newsletter] Turnstile site key and secret key don't look like Cloudflare keys; Turnstile is off: signups skip the Cloudflare check";
    const UNSET_LINE = "[newsletter] Turnstile is off (TURNSTILE_SITE_KEY or TURNSTILE_SECRET_KEY unset): signups skip the Cloudflare check";
    const OTHER_SECRET = "0x4AAAAAAAnl4OtherDummySecret_-9"; // a second well-formed dummy, with _ and -
    const shapes: Array<[string, string, string, boolean, string?, string?]> = [
      // label, site key, secret, on, reason when off, boot line when off
      ["the variable's name pasted as its value", PASTED_NAME, SECRET, false, "site_key_bad_shape", BAD_SHAPE_LINE],
      ["an empty site key", "", SECRET, false, "keys_unset", UNSET_LINE],
      ["Cloudflare's published test site key", CF_TEST_SITE_KEY, CF_TEST_SECRET, true],
      ["a well-formed 0x4 site key", SITE_KEY, SECRET, true],
      ["the secret variable's name pasted as the secret", SITE_KEY, PASTED_SECRET_NAME, false, "secret_key_bad_shape", BAD_SECRET_LINE],
      ["an empty secret", SITE_KEY, "", false, "keys_unset", UNSET_LINE],
      ["Cloudflare's always-fails test secret with its test site key", "2x00000000000000000000AB", "2x0000000000000000000000000000000AA", true],
      ["a well-formed 0x4 secret", SITE_KEY, OTHER_SECRET, true],
      ["both variables' names pasted as their values", PASTED_NAME, PASTED_SECRET_NAME, false, "site_key_bad_shape", BOTH_BAD_LINE],
    ];
    for (const [label, site, secret, on, wantReason, wantLine] of shapes) {
      setKeys(site, secret);
      const callsBefore = stubCalls.length;
      const reply = await formTokenReply();
      const line = bootLine();
      const email = addr(`shape-${label.replace(/\W+/g, "-")}`);
      const s = await subscribe({ email, source: "homepage", website: "", formToken: validFormToken() });
      const counts = await guardCounts();
      const tb = counts.body?.turnstile || {};
      if (on) {
        check(`11. ${label}: on, and the form-token reply carries the key`, reply.status === 200 && reply.body.turnstileSiteKey === site, reply.text.slice(0, 140));
        check(`11. ${label}: a signup with no Turnstile token gets the success answer and no row`, s.text === SUBSCRIBED && rowsFor(email) === 0, `${s.text} rows ${rowsFor(email)}`);
        check(`11. ${label}: guard-counts says on with reason null`, tb.on === true && tb.reason === null, counts.text);
        check(`11. ${label}: the boot line says on`, /Turnstile is on/.test(line) && !/no signup will pass/.test(line), line);
      } else {
        check(`11. ${label}: off, and the form-token reply is { token, turnstileSiteKey: null }`, reply.status === 200 && Object.keys(reply.body).join() === "token,turnstileSiteKey" && reply.body.turnstileSiteKey === null, reply.text.slice(0, 140));
        check(`11. ${label}: a signup with no Turnstile token is stored, as with the keys unset`, s.text === SUBSCRIBED && rowsFor(email) === 1, `${s.text} rows ${rowsFor(email)}`);
        check(`11. ${label}: Cloudflare was never asked`, stubCalls.length === callsBefore, `${stubCalls.length - callsBefore} calls`);
        const noValue = (text: string) => (!site || !text.includes(site)) && (!secret || !text.includes(secret));
        check(`11. ${label}: guard-counts says on false with reason ${wantReason} and holds no key value`, tb.on === false && tb.reason === wantReason && noValue(counts.text), counts.text);
        check(`11. ${label}: the boot line says which key and prints no value`, line === wantLine && noValue(line), line);
      }
    }
    // The rule itself (shared/turnstileSiteKey.ts), on values either side of each edge.
    const shapeRule: any = await import("../../shared/turnstileSiteKey").catch(() => ({}));
    const looksRight = (v: unknown) => (typeof shapeRule.turnstileSiteKeyLooksRight === "function" ? shapeRule.turnstileSiteKeyLooksRight(v) : null);
    const table: Array<[unknown, boolean]> = [
      [PASTED_NAME, false], ["", false], [null, false], [12345, false], ["TURNSTILE_SECRET_KEY", false],
      ["0x4" + "A".repeat(15), false], ["0x4" + "A".repeat(16), true], ["0x4AAAAAAAAB-c_9zZyYxXwW", true],
      ["0x4AAAAAAAAAAAAAAAA!", false], ["0x3AAAAAAAAAAAAAAAAAAA", false], ["0X4AAAAAAAAAAAAAAAAAAA", false], [" 0x4AAAAAAAAAAAAAAAAAAA", false],
      ["1x00000000000000000000AA", true], ["2x00000000000000000000AB", true], ["1x00000000000000000000BB", true],
      ["2x00000000000000000000BB", true], ["3x00000000000000000000FF", true], ["1x0000000000000000000AA", false],
      [CF_TEST_SECRET, false],
    ];
    const wrong = table.filter(([v, want]) => looksRight(v) !== want).map(([v]) => JSON.stringify(v));
    check(`11. the shape rule gives the expected answer for all ${table.length} values`, wrong.length === 0, wrong.join(", "));
    const secretLooksRight = (v: unknown) => (typeof guards.turnstileSecretLooksRight === "function" ? guards.turnstileSecretLooksRight(v) : null);
    const secretTable: Array<[unknown, boolean]> = [
      [PASTED_SECRET_NAME, false], ["", false], [null, false], [PASTED_NAME, false],
      ["0x4" + "A".repeat(15), false], ["0x4" + "A".repeat(16), true], [OTHER_SECRET, true], ["0x4AAAAAAAAAAAAAAAA!", false],
      ["1x0000000000000000000000000000000AA", true], ["2x0000000000000000000000000000000AA", true], ["3x0000000000000000000000000000000AA", true],
      ["1x000000000000000000000000000000AA", false], [CF_TEST_SITE_KEY, false],
    ];
    const wrongSecret = secretTable.filter(([v, want]) => secretLooksRight(v) !== want).map(([v]) => JSON.stringify(v));
    check(`11. the secret's shape rule gives the expected answer for all ${secretTable.length} values`, wrongSecret.length === 0, wrongSecret.join(", "));
    // The signup forms read the form-token reply through the same rule, so a server sending the pasted name renders no widget.
    const serverFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ token: "t", turnstileSiteKey: PASTED_NAME }), { status: 200, headers: { "Content-Type": "application/json" } })) as any;
    let formKey: unknown = "(not read)";
    try {
      const forms: any = await import("../../client/src/lib/newsletterFormToken");
      formKey = await forms.newsletterTurnstileSiteKey();
    } catch (e) {
      formKey = `(import failed: ${(e as Error).message})`;
    } finally {
      globalThis.fetch = serverFetch;
    }
    check("11. the signup forms take a reply's site key \"TURNSTILE_SITE_KEY\" as no key (no widget)", formKey === null, String(formKey));
    check("11. still no outbound fetch, and the secret is in no reply and no log line", sent.length === 0 && !replies.some((r) => r.includes(SECRET)) && !logLines.some((l) => l.includes(SECRET)), sent.map((m) => m.url).join(", "));
  } finally {
    setKeys(null, null);
    server.close();
    stub.close();
  }
  process.stdout.write(failures ? `${failures} FAIL\n` : "ALL PASS\n");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
