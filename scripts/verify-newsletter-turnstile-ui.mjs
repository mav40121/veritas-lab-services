// scripts/verify-newsletter-turnstile-ui.mjs
// Gate 3 browser receipt for Cloudflare Turnstile on the newsletter signup forms (NL3, Michael 2026-12-03, Q4 option 1).
// Local production build only, on a scratch database, with Cloudflare's published test keys
// (developers.cloudflare.com/turnstile/troubleshooting/testing), one server start per MODE:
//   MODE=off          no keys: the forms are as before, nothing loads from Cloudflare, signups are stored
//   MODE=pass         site key 1x00000000000000000000AA, secret 1x0000000000000000000000000000000AA (always passes):
//                     homepage, TEa content upgrade and book signups store a row through the real form, light, dark and
//                     phone; the widget shows nothing; pages without a form load nothing from Cloudflare; a script that
//                     fails to load still lets the form send (the server refuses it, the person sees the usual success)
//   MODE=interactive  site key 3x00000000000000000000FF (forces a click), secret 1x...AA: what a suspected bot sees; 25
//                     seconds after Submit nothing is posted and "Check the box above to finish signing up." shows
//                     (light, dark, phone; then the content upgrade); after the click the row is stored
//                     (pass mode adds: a script that never arrives sends without a token after the 20-second limit)
//   MODE=fail         site key 1x...AA, secret 2x0000000000000000000000000000000AA (always fails): the form says it worked
//                     and nothing is stored
// Every mode: no CSP violation on any page (in the page, and none reported to /api/csp-report), no page errors.
//   PW_BASE=http://localhost:5287 OUT=<dir> MODE=pass node scripts/verify-newsletter-turnstile-ui.mjs
// The keys are given to the server, never to this script; it reads the site key the page gets from the form-token reply.
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");

const BASE = process.env.PW_BASE || "";
const OUT = process.env.OUT || ".";
const MODE = process.env.MODE || "";
const ADMIN = process.env.PW_ADMIN_SECRET || "test-admin-secret";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) {
  console.error("Refusing to run: PW_BASE must be a local build (localhost or 127.0.0.1).");
  process.exit(2);
}
if (!["off", "pass", "interactive", "fail"].includes(MODE)) {
  console.error("MODE must be off, pass, interactive or fail.");
  process.exit(2);
}
const EXPECTED_SITE_KEY = { off: null, pass: "1x00000000000000000000AA", interactive: "3x00000000000000000000FF", fail: "1x00000000000000000000AA" }[MODE];
const DUMMY_TOKEN = "XXXX.DUMMY.TOKEN.XXXX"; // what Cloudflare's test site keys answer with
const CHECK_TEXT = "Check the box above to finish signing up."; // client/src/components/NewsletterTurnstile.tsx

let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  [${MODE}] ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const shots = [];
const shot = async (page, file, opts = {}) => { const p = path.join(OUT, `${MODE}-${file}`); await page.screenshot({ path: p, ...opts }); shots.push(p); };
const SUBSCRIBED = JSON.stringify({ success: true, message: "subscribed" });
const ERROR_TEXT = /something went wrong|network error|please enter a valid email|try again/i;
const stamp = Date.now();
const CF = "https://challenges.cloudflare.com";

const byButton = (page, name) =>
  page.locator("form").filter({ has: page.locator('input[name="website"]') }).filter({ has: page.getByRole("button", { name }) }).first();
const FORMS = {
  homepage: { path: "/", source: "homepage", form: (p) => byButton(p, /^subscribe free$/i), slot: (p) => byButton(p, /^subscribe free$/i).locator("xpath=following-sibling::*[@data-testid='newsletter-turnstile'][1]"), success: (p) => p.getByText("You're subscribed.") },
  upgrade: { path: "/resources/clia-tea-lookup", source: "upgrade-tea-table", form: (p) => p.getByTestId("content-upgrade-upgrade-tea-table").locator("form"), slot: (p) => p.getByTestId("content-upgrade-upgrade-tea-table").getByTestId("newsletter-turnstile"), success: (p) => p.getByTestId("content-upgrade-done"), download: "2026-CLIA-TEa-Reference-Table.pdf" },
  book: { path: "/book", source: "book", form: (p) => byButton(p, /^notify me$/i), slot: (p) => p.locator("#notify").getByTestId("newsletter-turnstile"), success: (p) => p.getByText("You're on the list!").first() },
};
const MODES = [
  ["light", { viewport: { width: 1280, height: 900 }, colorScheme: "light" }],
  ["dark", { viewport: { width: 1280, height: 900 }, colorScheme: "dark" }],
  ["phone", { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true }],
];

async function rowOf(email) {
  const r = await fetch(`${BASE}/api/admin/newsletter?secret=${encodeURIComponent(ADMIN)}`);
  return ((await r.json().catch(() => ({}))).subscribers || []).filter((s) => s.email === email);
}
async function cspReports() {
  const r = await fetch(`${BASE}/api/admin/csp-reports`, { headers: { "x-admin-secret": ADMIN } });
  return (await r.json().catch(() => ({}))).rows || [];
}

// Records what a page asks of Cloudflare, its signup posts, CSP violations and errors.
function watch(page) {
  const seen = { cf: [], posts: [], siteKeys: [], csp: [], errors: [], console: [] };
  page.on("request", (r) => {
    if (r.url().startsWith(CF)) seen.cf.push(r.url());
    if (r.url().endsWith("/api/newsletter/subscribe") && r.method() === "POST") seen.posts.push({ at: Date.now(), body: JSON.parse(r.postData() || "{}") });
  });
  page.on("response", async (r) => {
    if (r.url().endsWith("/api/newsletter/form-token") && r.status() === 200) seen.siteKeys.push((await r.json().catch(() => ({}))).turnstileSiteKey);
  });
  page.on("console", (m) => {
    const t = m.text();
    if (/content security policy|refused to (load|frame|execute|connect)/i.test(t)) seen.csp.push(t.slice(0, 200));
    if (m.type() === "error") seen.console.push(t.slice(0, 200));
  });
  page.on("pageerror", (e) => seen.errors.push(String(e).slice(0, 200)));
  return seen;
}
const cspInPage = (page) => page.evaluate(() => window.__cspViolations || []);

async function submit(page, f, email, { expectPost = true } = {}) {
  const form = f.form(page);
  await form.waitFor({ state: "visible", timeout: 20000 });
  await form.scrollIntoViewIfNeeded();
  await form.locator('input[type="email"]').fill("");
  await form.locator('input[type="email"]').pressSequentially(email, { delay: 30 });
  const resP = expectPost ? page.waitForResponse((r) => r.url().endsWith("/api/newsletter/subscribe"), { timeout: 60000 }) : null;
  const dlP = f.download ? page.waitForEvent("download", { timeout: 60000 }).catch(() => null) : null;
  await form.locator('button[type="submit"]').click();
  if (!resP) return {};
  const res = await resP;
  const json = JSON.stringify(await res.json().catch(() => ({})));
  await f.success(page).waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
  return { status: res.status(), json, dl: dlP ? await dlP : null };
}
const noErrorShown = async (page) => !ERROR_TEXT.test((await page.locator("body").innerText()).replace(/\s+/g, " "));
const slotHeight = async (f, page) => {
  const box = await f.slot(page).boundingBox().catch(() => null);
  return box ? Math.round(box.height) : -1;
};

const browser = await chromium.launch();
let visitor = 0;
const newContext = async (opts = {}) => {
  const ctx = await browser.newContext({ ...opts, extraHTTPHeaders: { "X-Forwarded-For": `198.51.100.${++visitor}` } });
  await ctx.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => window.__cspViolations.push(`${e.effectiveDirective} ${e.blockedURI}`));
  });
  return ctx;
};
const cspBefore = (await cspReports()).reduce((n, r) => n + r.count, 0);

// A signup through the real form, checked end to end. Returns the page's record for mode-specific checks.
async function signup(key, modeName, opts, { expectStored, label = key, shotName }) {
  const f = FORMS[key];
  const ctx = await newContext({ ...opts, acceptDownloads: true });
  const page = await ctx.newPage();
  const seen = watch(page);
  await page.goto(`${BASE}${f.path}`, { waitUntil: "networkidle" });
  if (modeName === "dark") check(`${label} ${modeName}: the page is in dark mode`, await page.evaluate(() => document.documentElement.classList.contains("dark")));
  await f.form(page).scrollIntoViewIfNeeded();
  await page.waitForTimeout(3500); // a person reading the offer; the widget runs meanwhile
  check(`${label} ${modeName}: the form-token reply carried the site key ${EXPECTED_SITE_KEY ?? "null"}`, seen.siteKeys.length >= 1 && seen.siteKeys.every((k) => k === EXPECTED_SITE_KEY), JSON.stringify(seen.siteKeys));
  if (MODE === "off") check(`${label} ${modeName}: nothing loaded from Cloudflare`, seen.cf.length === 0, seen.cf.slice(0, 2).join(" "));
  else check(`${label} ${modeName}: Cloudflare's api.js loaded once and the widget frame rendered`, seen.cf.filter((u) => u.includes("/turnstile/v0/api.js")).length === 1 && page.frames().some((fr) => fr.url().startsWith(CF)), `${seen.cf.length} requests`);
  if (MODE === "pass" || MODE === "fail") check(`${label} ${modeName}: the widget takes no room (interaction-only)`, (await slotHeight(f, page)) === 0, `slot height ${await slotHeight(f, page)}`);
  const email = `nl3-ui-${stamp}-${MODE}-${modeName}-${label}@veritas-it-mail.com`.toLowerCase();
  const sub = await submit(page, f, email);
  const body = seen.posts[0]?.body || {};
  const wantToken = MODE === "off" ? undefined : DUMMY_TOKEN;
  check(`${label} ${modeName}: the post carries the form token, an empty hidden field and turnstileToken ${wantToken ?? "(none)"}`, body.email === email && typeof body.formToken === "string" && body.website === "" && body.turnstileToken === wantToken, JSON.stringify({ ...body, formToken: String(body.formToken).slice(0, 14) + "..." }));
  check(`${label} ${modeName}: the server answers a real signup's success and the form's success state shows`, sub.status === 200 && sub.json === SUBSCRIBED && (await f.success(page).isVisible()), `${sub.status} ${sub.json}`);
  if (f.download) check(`${label} ${modeName}: the PDF downloads`, !!sub.dl && sub.dl.suggestedFilename() === f.download, sub.dl ? sub.dl.suggestedFilename() : "no download");
  await page.waitForTimeout(500);
  const rows = await rowOf(email);
  check(`${label} ${modeName}: ${expectStored ? "the scratch DB holds the row, source " + f.source : "nothing is stored"}`, expectStored ? rows.length === 1 && rows[0].source === f.source && rows[0].active === 1 : rows.length === 0, JSON.stringify(rows));
  check(`${label} ${modeName}: no error shown, no page errors, no CSP violation`, (await noErrorShown(page)) && seen.errors.length === 0 && seen.csp.length === 0 && (await cspInPage(page)).length === 0, [...seen.errors, ...seen.csp, ...(await cspInPage(page))].slice(0, 3).join(" | "));
  if (modeName === "phone") {
    const sw = await page.evaluate(() => document.documentElement.scrollWidth);
    check(`${label} ${modeName}: no sideways scroll`, sw <= 376, `scrollWidth ${sw}`);
  }
  if (shotName) { await f.success(page).scrollIntoViewIfNeeded().catch(() => {}); await shot(page, shotName); }
  await ctx.close();
}

if (MODE === "off" || MODE === "pass" || MODE === "fail") {
  const stored = MODE !== "fail";
  const keys = MODE === "off" ? ["homepage", "upgrade"] : ["homepage", "upgrade"];
  for (const [modeName, opts] of MODES) {
    for (const key of keys) {
      if (MODE !== "pass" && modeName !== "light") continue; // off and fail: light is enough; pass covers every width and theme
      await signup(key, modeName, opts, { expectStored: stored, shotName: `${key}-${modeName}.png` });
    }
  }
}

if (MODE === "pass") {
  // Before the signup: the homepage form as a person sees it (nothing from Turnstile shows).
  for (const [modeName, opts] of MODES) {
    const ctx = await newContext(opts);
    const page = await ctx.newPage();
    await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await FORMS.homepage.form(page).scrollIntoViewIfNeeded();
    await page.waitForTimeout(2500);
    await shot(page, `homepage-form-${modeName}.png`);
    await ctx.close();
  }

  // The book page: two forms, two widgets; the lower one signs up twice (the widget is reset after each post).
  {
    const f = FORMS.book;
    const ctx = await newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const seen = watch(page);
    await page.goto(`${BASE}${f.path}`, { waitUntil: "networkidle" });
    await page.waitForTimeout(3500);
    const frames = page.frames().filter((fr) => fr.url().startsWith(CF)).length;
    check("book: both forms render a widget (two Cloudflare frames), api.js loaded once", frames >= 2 && seen.cf.filter((u) => u.includes("/turnstile/v0/api.js")).length === 1, `${frames} frames`);
    const emails = [`nl3-ui-${stamp}-book-1@veritas-it-mail.com`, `nl3-ui-${stamp}-book-2@veritas-it-mail.com`];
    for (const email of emails) {
      const form = page.locator("#notify form");
      await form.scrollIntoViewIfNeeded();
      await form.locator('input[type="email"]').pressSequentially(email, { delay: 20 });
      const resP = page.waitForResponse((r) => r.url().endsWith("/api/newsletter/subscribe"), { timeout: 60000 });
      await form.locator('button[type="submit"]').click();
      const res = await resP;
      check(`book: ${email.includes("-1@") ? "first" : "second (after the widget reset)"} signup answered success`, JSON.stringify(await res.json().catch(() => ({}))) === SUBSCRIBED);
      await page.waitForTimeout(4000); // the widget runs again after the reset
    }
    const tokens = seen.posts.map((p) => p.body.turnstileToken);
    check("book: both posts carried a Turnstile token", tokens.length === 2 && tokens.every((t) => t === DUMMY_TOKEN), JSON.stringify(tokens));
    const stored = (await rowOf(emails[0])).length + (await rowOf(emails[1])).length;
    check("book: both rows stored with source book", stored === 2 && (await rowOf(emails[1]))[0]?.source === "book", `${stored} rows`);
    check("book: no page errors, no CSP violation", seen.errors.length === 0 && seen.csp.length === 0 && (await cspInPage(page)).length === 0, [...seen.errors, ...seen.csp].join(" | "));
    await shot(page, "book-notify-light.png");
    await ctx.close();
  }

  // Pages without a signup form load nothing from Cloudflare.
  for (const p of ["/pricing", "/login", "/veritacheck", "/team"]) {
    const ctx = await newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const seen = watch(page);
    await page.goto(`${BASE}${p}`, { waitUntil: "networkidle" });
    await page.waitForTimeout(1500);
    const hasForm = (await page.locator('input[name="website"]').count()) > 0;
    check(`${p}: ${hasForm ? "(has a signup form)" : "no signup form"}, no request to Cloudflare, no CSP violation`, !hasForm && seen.cf.length === 0 && seen.csp.length === 0 && (await cspInPage(page)).length === 0, `${seen.cf.length} requests ${seen.csp.join(" | ")}`);
    await ctx.close();
  }

  // Cloudflare's script fails to load: the form still sends (no token), the person sees the usual success, the server
  // refuses it and stores nothing.
  {
    const f = FORMS.homepage;
    const ctx = await newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    await page.route(`${CF}/**`, (route) => route.abort());
    const seen = watch(page);
    await page.goto(`${BASE}${f.path}`, { waitUntil: "networkidle" });
    await page.waitForTimeout(3500);
    const email = `nl3-ui-${stamp}-script-blocked@veritas-it-mail.com`;
    const sub = await submit(page, f, email);
    const body = seen.posts[0]?.body || {};
    check("script blocked: the form still sent, with no Turnstile token", seen.posts.length === 1 && body.turnstileToken === undefined && typeof body.formToken === "string", JSON.stringify(Object.keys(body)));
    check("script blocked: the usual success shows, nothing is stored (the server decided)", sub.json === SUBSCRIBED && (await f.success(page).isVisible()) && (await rowOf(email)).length === 0, sub.json);
    check("script blocked: no page errors", seen.errors.length === 0, seen.errors.join(" | "));
    await ctx.close();
  }

  // Cloudflare's script never arrives (the request hangs): nothing was ever shown, so the 20-second limit applies and
  // the form sends without a token; no "check the box" line.
  {
    const f = FORMS.homepage;
    const ctx = await newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    await page.route(`${CF}/**`, () => {}); // never answered
    const seen = watch(page);
    await page.goto(`${BASE}${f.path}`, { waitUntil: "domcontentloaded" });
    await f.form(page).waitFor({ state: "visible", timeout: 20000 });
    await page.waitForTimeout(3500);
    const email = `nl3-ui-${stamp}-script-hangs@veritas-it-mail.com`;
    await f.form(page).scrollIntoViewIfNeeded();
    await f.form(page).locator('input[type="email"]').pressSequentially(email, { delay: 20 });
    const resP = page.waitForResponse((r) => r.url().endsWith("/api/newsletter/subscribe"), { timeout: 45000 });
    const clickedAt = Date.now();
    await f.form(page).locator('button[type="submit"]').click();
    const res = await resP.catch(() => null);
    const waited = Date.now() - clickedAt;
    const body = seen.posts[0]?.body || {};
    check("script hangs: the form sends without a token after the 20-second limit, no line shown", !!res && body.turnstileToken === undefined && waited >= 15000 && waited < 30000 && (await page.getByTestId("newsletter-turnstile-waiting").count()) === 0, `${waited} ms ${JSON.stringify(Object.keys(body))}`);
    await f.success(page).waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
    check("script hangs: the usual success shows, nothing is stored", (await f.success(page).isVisible()) && (await rowOf(email)).length === 0);
    await ctx.close();
  }
}

if (MODE === "interactive") {
  for (const [modeName, opts] of MODES) {
    const f = FORMS.homepage;
    const ctx = await newContext(opts);
    const page = await ctx.newPage();
    const seen = watch(page);
    await page.goto(`${BASE}${f.path}`, { waitUntil: "networkidle" });
    await f.form(page).scrollIntoViewIfNeeded();
    await page.waitForTimeout(4000);
    const h = await slotHeight(f, page);
    check(`homepage ${modeName}: Cloudflare asks for a click and the widget shows in place under the form`, h >= 60, `slot height ${h}`);
    if (modeName === "phone") {
      const sw = await page.evaluate(() => document.documentElement.scrollWidth);
      check(`homepage ${modeName}: the widget fits, no sideways scroll`, sw <= 376, `scrollWidth ${sw}`);
    }
    await f.form(page).scrollIntoViewIfNeeded();
    await shot(page, `homepage-challenge-${modeName}.png`);
    // The person submits and doesn't tick the box for 25 seconds (past the 20-second limit that applies only before
    // Cloudflare shows anything): nothing is posted, and the line asks them to tick it. Then they tick it and the row is
    // stored. (The button's label turns into a spinner, so hold the slot itself.)
    const slot = await f.slot(page).elementHandle();
    const email = `nl3-ui-${stamp}-interactive-${modeName}@veritas-it-mail.com`;
    const sub = await solveAfter(page, f, slot, email, 25000, `homepage-waiting-line-${modeName}.png`, seen);
    check(`homepage ${modeName}: 25 seconds after Submit, nothing posted`, sub.postsBefore === 0, `${sub.postsBefore} posts`);
    check(`homepage ${modeName}: the line under the box reads "${CHECK_TEXT}"`, sub.lineText === CHECK_TEXT, JSON.stringify(sub.lineText));
    check(`homepage ${modeName}: after the click the post carries the token, success shows and the row is stored`, seen.posts[0]?.body?.turnstileToken === DUMMY_TOKEN && sub.json === SUBSCRIBED && (await f.success(page).isVisible()) && (await rowOf(email)).length === 1, `${sub.json} ${JSON.stringify(seen.posts[0]?.body?.turnstileToken)}`);
    check(`homepage ${modeName}: the line is gone once it's solved`, (await page.getByTestId("newsletter-turnstile-waiting").count()) === 0);
    if (modeName === "phone") {
      const sw = await page.evaluate(() => document.documentElement.scrollWidth);
      check(`homepage ${modeName}: no sideways scroll with the line showing`, sub.scrollWidth <= 376 && sw <= 376, `scrollWidth ${sub.scrollWidth}`);
    }
    check(`homepage ${modeName}: no page errors, no CSP violation`, seen.errors.length === 0 && seen.csp.length === 0 && (await cspInPage(page)).length === 0, [...seen.errors, ...seen.csp].join(" | "));
    await ctx.close();
  }
  // The content upgrade with a challenge showing: the same wait and line, then the PDF.
  {
    const f = FORMS.upgrade;
    const ctx = await newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
    const page = await ctx.newPage();
    const seen = watch(page);
    await page.goto(`${BASE}${f.path}`, { waitUntil: "networkidle" });
    await f.form(page).scrollIntoViewIfNeeded();
    await page.waitForTimeout(4000);
    check("upgrade light: the widget shows in place under the content-upgrade form", (await slotHeight(f, page)) >= 60, `slot height ${await slotHeight(f, page)}`);
    await shot(page, "upgrade-challenge-light.png");
    const slot = await f.slot(page).elementHandle();
    const email = `nl3-ui-${stamp}-interactive-upgrade@veritas-it-mail.com`;
    const dlP = page.waitForEvent("download", { timeout: 60000 }).catch(() => null);
    const sub = await solveAfter(page, f, slot, email, 6000, "upgrade-waiting-line-light.png", seen);
    const dl = await dlP;
    check("upgrade light: nothing posted before the click, and the line shows", sub.postsBefore === 0 && sub.lineText === CHECK_TEXT, `${sub.postsBefore} ${JSON.stringify(sub.lineText)}`);
    check("upgrade light: after the click the row is stored and the PDF downloads", sub.json === SUBSCRIBED && (await rowOf(email)).length === 1 && dl?.suggestedFilename() === f.download, `${sub.json} ${dl?.suggestedFilename()}`);
    await ctx.close();
  }
}

// Types the address, submits, waits `waitMs` without touching Cloudflare's box, records what the page shows, then ticks
// the box at the left of the Cloudflare frame inside this form's slot and waits for the post.
async function solveAfter(page, f, slot, email, waitMs, shotName, seen) {
  await f.form(page).locator('input[type="email"]').pressSequentially(email, { delay: 20 });
  const resP = page.waitForResponse((r) => r.url().endsWith("/api/newsletter/subscribe"), { timeout: waitMs + 40000 });
  await f.form(page).locator('button[type="submit"]').click();
  await page.waitForTimeout(waitMs);
  const postsBefore = seen.posts.length;
  const line = page.getByTestId("newsletter-turnstile-waiting");
  const lineText = (await line.count()) ? (await line.first().innerText()).trim() : null;
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  if (lineText) await line.first().scrollIntoViewIfNeeded();
  await shot(page, shotName);
  const slotBox = slot ? await slot.boundingBox() : null;
  let box = null;
  for (const fr of page.frames().filter((x) => x.url().startsWith(CF))) {
    const b = await (await fr.frameElement().catch(() => null))?.boundingBox();
    if (b && slotBox && b.y >= slotBox.y - 1 && b.y < slotBox.y + slotBox.height && b.height > 30) box = b;
  }
  if (box) await page.mouse.click(box.x + 22, box.y + 33);
  const res = await resP.catch(() => null);
  const json = res ? JSON.stringify(await res.json().catch(() => ({}))) : "no response";
  await f.success(page).waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
  return { postsBefore, lineText, scrollWidth, json };
}
await browser.close();

// Straight to the API, as the bots do: a valid form token alone is not enough when Turnstile is on.
if (MODE !== "off") {
  const tok = (await (await fetch(`${BASE}/api/newsletter/form-token`)).json()).token;
  await new Promise((r) => setTimeout(r, 3300));
  const bot = `nl3-ui-${stamp}-${MODE}-direct@veritas-it-mail.com`;
  const r = await fetch(`${BASE}/api/newsletter/subscribe`, { method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.250" }, body: JSON.stringify({ email: bot, website: "", formToken: tok }) });
  const text = await r.text();
  check("a direct POST with a good form token and no Turnstile token: a real signup's answer, no row", text === SUBSCRIBED && (await rowOf(bot)).length === 0, text);
}

// The admin counts and the CSP reports.
{
  const r = await fetch(`${BASE}/api/admin/newsletter/guard-counts`, { headers: { "x-admin-secret": ADMIN } });
  const text = await r.text();
  const c = JSON.parse(text || "{}");
  console.log(`guard-counts: ${text}`);
  const t = c.turnstile || {};
  const want = { off: t.on === false && t.passed === 0, pass: t.on === true && t.passed >= 8 && t.missing >= 2, interactive: t.on === true && t.passed >= 3 && t.missing >= 1, fail: t.on === true && t.failed >= 2 && t.passed === 0 }[MODE];
  check("guard-counts: the Turnstile block matches this mode", r.status === 200 && want, JSON.stringify(t));
  check("guard-counts: no address in it", !text.includes("@"));
  const cspAfter = (await cspReports()).reduce((n, row) => n + row.count, 0);
  check("no CSP violation reported to /api/csp-report during this run", cspAfter === cspBefore, `${cspBefore} -> ${cspAfter}`);
}

console.log("screenshots:\n" + shots.join("\n"));
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
