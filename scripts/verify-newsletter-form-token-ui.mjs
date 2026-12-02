// scripts/verify-newsletter-form-token-ui.mjs
// Gate 3 browser receipt for the newsletter form token (NL2, Michael 2026-12-01, option 1, step 2). Local build only:
//   PW_BASE=http://localhost:5199 OUT=<dir> node scripts/verify-newsletter-form-token-ui.mjs
// (vls-ops/ui_run_repo_port.sh builds, serves a scratch DB with ADMIN_SECRET=test-admin-secret, and runs this.)
// A signup is stored only with a token the page fetched from GET /api/newsletter/form-token 3 seconds to 12 hours before
// (server/newsletterGuards.ts, client/src/lib/newsletterFormToken.ts). This drives the real forms:
//   1. homepage signup and TEa content upgrade, in light, dark and at phone width: the page fetches a token when it
//      renders, a person waits over 3 seconds and types an address, the post carries the token and an empty hidden
//      field, the form's own success state shows (and the PDF downloads), and the scratch DB holds the row
//   2. a person who submits right after the page loads: the form waits until the token is 3 seconds old, then the row is stored
//   3. the token fetch fails when the page renders: the form fetches one at submit, shows no error, and the row is stored
//   4. a token held over 11 hours (the page's clock moved on): the form fetches a fresh one at submit and the row is stored
//   5. a direct POST with no token, and one with a token posted at once: the same success JSON, no row
//   6. GET /api/admin/newsletter/guard-counts shows the refusals and the signups that went through
// Nothing leaves the machine: no signup sends an email since 2026-12-01 (NL1).
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");

const BASE = process.env.PW_BASE || "";
const OUT = process.env.OUT || ".";
const ADMIN = process.env.PW_ADMIN_SECRET || "test-admin-secret";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) {
  console.error("Refusing to run: PW_BASE must be a local build (localhost or 127.0.0.1).");
  process.exit(2);
}
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const shots = [];
const shot = async (page, file) => { const p = path.join(OUT, file); await page.screenshot({ path: p }); shots.push(p); };
const TOKEN_RE = /^\d{13}\.[0-9a-f]{64}$/;
const SUBSCRIBED = JSON.stringify({ success: true, message: "subscribed" });
const ERROR_TEXT = /something went wrong|network error|please enter a valid email|try again/i;
const stamp = Date.now();

const byButton = (page, name) =>
  page.locator("form").filter({ has: page.locator('input[name="website"]') }).filter({ has: page.getByRole("button", { name }) }).first();
const FORMS = [
  { key: "homepage", path: "/", source: "homepage", form: (p) => byButton(p, /^subscribe free$/i), success: (p) => p.getByText("You're subscribed.") },
  { key: "tea-upgrade", path: "/resources/clia-tea-lookup", source: "upgrade-tea-table", form: (p) => p.getByTestId("content-upgrade-upgrade-tea-table").locator("form"), success: (p) => p.getByTestId("content-upgrade-done"), download: "2026-CLIA-TEa-Reference-Table.pdf" },
];
const MODES = [
  ["light", { viewport: { width: 1280, height: 900 }, colorScheme: "light" }],
  ["dark", { viewport: { width: 1280, height: 900 }, colorScheme: "dark" }],
  ["phone", { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true }],
];

async function subscriberRows() {
  const r = await fetch(`${BASE}/api/admin/newsletter?secret=${encodeURIComponent(ADMIN)}`);
  return ((await r.json().catch(() => ({}))).subscribers || []);
}
const rowOf = async (email) => (await subscriberRows()).filter((s) => s.email === email);

// Records the token fetches and signup posts a page makes, with when each happened.
function watch(page) {
  const seen = { tokenGets: [], tokenOk: [], posts: [], errors: [] };
  page.on("request", (r) => {
    if (r.url().endsWith("/api/newsletter/form-token")) seen.tokenGets.push(Date.now());
    if (r.url().endsWith("/api/newsletter/subscribe") && r.method() === "POST") seen.posts.push({ at: Date.now(), body: JSON.parse(r.postData() || "{}") });
  });
  page.on("response", async (r) => {
    if (r.url().endsWith("/api/newsletter/form-token") && r.status() === 200) seen.tokenOk.push({ at: Date.now(), token: (await r.json().catch(() => ({}))).token });
  });
  page.on("pageerror", (e) => seen.errors.push(String(e)));
  return seen;
}

async function submitAs(page, f, email, { typeDelay = 40 } = {}) {
  const form = f.form(page);
  await form.waitFor({ state: "visible", timeout: 20000 });
  await form.scrollIntoViewIfNeeded();
  await form.locator('input[type="email"]').pressSequentially(email, { delay: typeDelay });
  const resP = page.waitForResponse((r) => r.url().endsWith("/api/newsletter/subscribe"), { timeout: 20000 });
  const dlP = f.download ? page.waitForEvent("download", { timeout: 20000 }).catch(() => null) : null;
  const clickedAt = Date.now();
  await form.locator('button[type="submit"]').click();
  const res = await resP;
  const json = JSON.stringify(await res.json().catch(() => ({})));
  await f.success(page).waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
  return { clickedAt, status: res.status(), json, dl: dlP ? await dlP : null };
}

async function noErrorShown(page) {
  const text = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  return !ERROR_TEXT.test(text);
}

const browser = await chromium.launch();
// Each context is its own visitor (an RFC 5737 documentation address in X-Forwarded-For, which the server reads first),
// so this run's nine signups aren't one network's five-an-hour limit.
let visitor = 0;
const newContext = (opts) => browser.newContext({ ...opts, extraHTTPHeaders: { "X-Forwarded-For": `198.51.100.${++visitor}` } });

// 1. the two forms, light, dark and phone
for (const [mode, opts] of MODES) {
  for (const f of FORMS) {
    const label = `1. ${f.key} ${mode}:`;
    const ctx = await newContext({ ...opts, acceptDownloads: true });
    const page = await ctx.newPage();
    const seen = watch(page);
    await page.goto(`${BASE}${f.path}`, { waitUntil: "networkidle" });
    if (mode === "dark") check(`${label} the page is in dark mode`, await page.evaluate(() => document.documentElement.classList.contains("dark")));
    check(`${label} the page fetched one form token when it rendered, before anyone typed`, seen.tokenGets.length === 1 && seen.tokenOk.length === 1 && TOKEN_RE.test(seen.tokenOk[0].token || ""), `${seen.tokenGets.length} fetches`);
    await f.form(page).scrollIntoViewIfNeeded();
    await page.waitForTimeout(3500); // a person reading the offer before typing
    const email = `nl2-ui-${stamp}-${mode}-${f.key}@veritas-it-mail.com`;
    const sub = await submitAs(page, f, email);
    const body = seen.posts[0]?.body || {};
    check(`${label} the post carries the page's token and an empty hidden field`, body.email === email && body.formToken === seen.tokenOk[0]?.token && body.website === "", JSON.stringify({ ...body, formToken: String(body.formToken).slice(0, 18) + "..." }));
    check(`${label} the server answers success and the form's own success state shows`, sub.status === 200 && sub.json === SUBSCRIBED && (await f.success(page).isVisible()), `${sub.status} ${sub.json}`);
    if (f.download) check(`${label} the PDF downloads as ${f.download}`, !!sub.dl && sub.dl.suggestedFilename() === f.download, sub.dl ? sub.dl.suggestedFilename() : "no download");
    const rows = await rowOf(email);
    check(`${label} the scratch DB holds the row, active, source ${f.source}`, rows.length === 1 && rows[0].active === 1 && rows[0].source === f.source, JSON.stringify(rows));
    check(`${label} no error shown, no page errors`, (await noErrorShown(page)) && seen.errors.length === 0, seen.errors.slice(0, 2).join(" | "));
    if (mode === "phone") {
      const sw = await page.evaluate(() => document.documentElement.scrollWidth);
      check(`${label} no sideways scroll`, sw <= 376, `scrollWidth ${sw}`);
    }
    await f.success(page).scrollIntoViewIfNeeded().catch(() => {});
    await shot(page, `1-${f.key}-${mode}-success.png`);
    await ctx.close();
  }
}

// 2. a person who submits right after the page loads: the form holds the post until the token is 3 seconds old
{
  const f = FORMS[0];
  const ctx = await newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const seen = watch(page);
  const tokenRes = page.waitForResponse((r) => r.url().endsWith("/api/newsletter/form-token"));
  await page.goto(`${BASE}${f.path}`, { waitUntil: "domcontentloaded" });
  await tokenRes;
  const email = `nl2-ui-${stamp}-quick@veritas-it-mail.com`;
  const sub = await submitAs(page, f, email, { typeDelay: 0 });
  const tokenAt = seen.tokenOk[0]?.at || 0;
  const postAt = seen.posts[0]?.at || 0;
  check("2. quick person: clicked within 3 seconds of the token arriving", sub.clickedAt - tokenAt < 3000, `${sub.clickedAt - tokenAt} ms`);
  check("2. quick person: the post went out once the token was over 3 seconds old", postAt - tokenAt >= 3000, `${postAt - tokenAt} ms after the token`);
  check("2. quick person: the success state shows and the row is stored", sub.json === SUBSCRIBED && (await f.success(page).isVisible()) && (await rowOf(email)).length === 1, sub.json);
  await shot(page, "2-homepage-quick-person.png");
  await ctx.close();
}

// 3. the token fetch fails when the page renders: one more try at submit, no error shown
{
  const f = FORMS[1];
  const ctx = await newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  let calls = 0;
  await page.route("**/api/newsletter/form-token", (route) => (++calls === 1 ? route.abort() : route.continue()));
  const seen = watch(page);
  await page.goto(`${BASE}${f.path}`, { waitUntil: "networkidle" });
  check("3. failed fetch: the page's first token fetch failed and nothing was shown for it", calls === 1 && seen.tokenOk.length === 0 && (await noErrorShown(page)), `${calls} fetches`);
  await page.waitForTimeout(3500);
  const email = `nl2-ui-${stamp}-retry@veritas-it-mail.com`;
  const sub = await submitAs(page, f, email);
  const body = seen.posts[0]?.body || {};
  check("3. failed fetch: the form fetched once more at submit and posted that token", calls === 2 && body.formToken === seen.tokenOk[0]?.token && TOKEN_RE.test(body.formToken || ""), `${calls} fetches`);
  check("3. failed fetch: the success state shows, no error, and the row is stored", sub.json === SUBSCRIBED && (await f.success(page).isVisible()) && (await noErrorShown(page)) && (await rowOf(email)).length === 1, sub.json);
  await shot(page, "3-tea-upgrade-retry-at-submit.png");
  await ctx.close();
}

// 4. a token held over 11 hours: a fresh one at submit
{
  const f = FORMS[0];
  const ctx = await newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.clock.install();
  const seen = watch(page);
  await page.goto(`${BASE}${f.path}`, { waitUntil: "networkidle" });
  const first = seen.tokenOk[0]?.token;
  await page.clock.fastForward("11:30:00");
  const email = `nl2-ui-${stamp}-stale@veritas-it-mail.com`;
  const sub = await submitAs(page, f, email);
  const body = seen.posts[0]?.body || {};
  check("4. 11.5 hours on: the form fetched a fresh token at submit and posted it, not the old one", seen.tokenOk.length === 2 && body.formToken === seen.tokenOk[1]?.token && body.formToken !== first, `${seen.tokenOk.length} tokens`);
  check("4. 11.5 hours on: the success state shows and the row is stored", sub.json === SUBSCRIBED && (await f.success(page).isVisible()) && (await rowOf(email)).length === 1, sub.json);
  await ctx.close();
}
await browser.close();

// 5. straight to the API, as the bots do
{
  const post = async (body) => {
    const r = await fetch(`${BASE}/api/newsletter/subscribe`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, text: await r.text() };
  };
  const bot = `nl2-ui-${stamp}-direct@gmail.com`;
  const d = await post({ email: bot, website: "" });
  check("5. a direct POST with no token: 200 with exactly a real signup's answer", d.status === 200 && d.text === SUBSCRIBED, `${d.status} ${d.text}`);
  check("5. and no row", (await rowOf(bot)).length === 0);
  const tok = (await (await fetch(`${BASE}/api/newsletter/form-token`)).json()).token;
  const quick = `nl2-ui-${stamp}-direct-quick@gmail.com`;
  const q = await post({ email: quick, website: "", formToken: tok });
  check("5. a direct POST with a token fetched a moment before: the same answer, no row", q.text === SUBSCRIBED && (await rowOf(quick)).length === 0, q.text);
}

// 6. the admin counts
{
  const no = await fetch(`${BASE}/api/admin/newsletter/guard-counts`);
  const r = await fetch(`${BASE}/api/admin/newsletter/guard-counts`, { headers: { "x-admin-secret": ADMIN } });
  const text = await r.text();
  const c = JSON.parse(text || "{}");
  console.log(`guard-counts: ${text}`);
  check("6. guard-counts: 403 without the header", no.status === 403, `${no.status}`);
  check("6. guard-counts: the refusals (missing, tooNew) and the 9 signups that went through", r.status === 200 && c.formToken?.missing >= 1 && c.formToken?.tooNew >= 1 && c.formToken?.passed >= 9, text);
  check("6. guard-counts: no address in it", !text.includes("@"));
}

console.log("screenshots:\n" + shots.join("\n"));
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
