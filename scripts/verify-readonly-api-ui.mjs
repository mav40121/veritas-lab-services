// scripts/verify-readonly-api-ui.mjs
//
// Browser receipt (Gate 3 step 8) for B19 (2026-12-04): the API access page and the API documentation page (server/apiKeys.ts,
// server/apiV1.ts, client/src/pages/ApiAccessPage.tsx, ApiDocsPage.tsx). On a local server with a scratch DB, a made-up
// organization owner, an org admin, an organization and two labs, written through the app's own routes or the scratch DB only:
//   S1. Inspection Readiness shows the owner an API access button; the page opens with no keys
//   S2. the owner makes a key for one chosen lab with their name and password: the key is shown once, the database holds only its
//       hash, and the key reads that lab through /api/v1 (and not the other)
//   S3. after "I've stored it" the key is gone from the screen; the list shows its name, first characters, reach, maker, expiry,
//       last used and status
//   S4. revoke asks the password again; the list says Revoked and the key answers 401
//   S5. dark mode: a second key's shown-once dialog and the list
//   S6. the documentation page: every endpoint with its fields and an example, light and dark
//   S7. phone width (390 px): both pages and the make dialog fit, no sideways scroll
//   S8. an org admin sees no API access button and the page refuses them
// Localhost only. Screenshots go to OUT. Run (from the repo):
//   PW_BASE=http://127.0.0.1:5419 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-readonly-api-ui.mjs
import { createRequire } from "node:module";
import crypto from "node:crypto";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE || "")) { console.log(`FAIL  PW_BASE must be a localhost URL (got ${BASE})`); process.exit(1); }
if (!process.env.SCRATCH_DB) { console.log("FAIL  SCRATCH_DB is required"); process.exit(1); }
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const call = async (method, path, body, token, headers = {}) => {
  const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid; } finally { db.close(); } };
const sqlAll = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return db.prepare(q).all(...a); } finally { db.close(); } };
const pw = ["Api", "Key", "Ui", "19!"].join("-");
const stamp = Date.now();
const KEY_RE = /^vla_[A-Za-z0-9_-]{43}$/;

// ── Made-up people, an organization and two labs on the scratch DB ───────────────────────────────────
const register = async (tag, name) => {
  const email = `b19-ui-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  return { email, name, token: r.body.token, id: Number(sql("SELECT id FROM users WHERE email = ?", email)?.id) };
};
const OWNER = await register("owner", "Made-up Owner Larkspur");
const ORGADMIN = await register("orgadmin", "Made-up Admin Juniper");
const LAB = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: OWNER.email, labName: "Made-up North Lab", plan: "hospital" })).body.labId;
const LAB2 = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: OWNER.email, labName: "Made-up South Lab", plan: "hospital" })).body.labId;
for (const u of [OWNER, ORGADMIN]) sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital' WHERE id = ?", u.id);
const now = new Date().toISOString();
const ORG = Number(sql("INSERT INTO organizations (name, billing_owner_user_id, plan, created_at, updated_at) VALUES (?, ?, 'enterprise', ?, ?)", "Made-up Health System", OWNER.id, now, now));
sql("INSERT INTO organization_members (organization_id, user_id, org_role, status, created_at, updated_at) VALUES (?, ?, 'org_owner', 'active', ?, ?)", ORG, OWNER.id, now, now);
sql("INSERT INTO organization_members (organization_id, user_id, org_role, status, created_at, updated_at) VALUES (?, ?, 'org_admin', 'active', ?, ?)", ORG, ORGADMIN.id, now, now);
for (const [l, clia] of [[LAB, `22D${String(stamp).slice(-7)}`], [LAB2, `33D${String(stamp).slice(-7)}`]]) sql("UPDATE labs SET organization_id = ?, has_completed_onboarding = 1, clia_number = ? WHERE id = ?", ORG, clia, l);
check("setup: a made-up organization with two labs, its owner and an org admin", LAB > 0 && LAB2 > 0 && ORG > 0, JSON.stringify({ LAB, LAB2, ORG }));

// ── Browser ──────────────────────────────────────────────────────────────────────────────────
let browser;
try { browser = await chromium.launch(); } catch (e) { console.log(`INFO  bundled Chromium didn't start (${String(e.message || e).split("\n")[0]}); using channel chrome`); browser = await chromium.launch({ channel: "chrome" }); }
const openAs = async (u, path, colorScheme = "light", viewport = { width: 1280, height: 950 }) => {
  const ctx = await browser.newContext({ viewport, colorScheme });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE }).catch(() => {});
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, u.token]);
  await page.evaluate(([t, usr, l, scheme]) => {
    localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(usr.user || usr)); localStorage.setItem("veritas_active_lab_id", String(l));
    if (usr?.id) localStorage.setItem(`onboarding_dismissed_${usr.id}`, "1");
    localStorage.setItem("theme", scheme); localStorage.setItem("vite-ui-theme", scheme);
  }, [u.token, me, LAB, colorScheme]);
  await page.goto(`${BASE}${path}`, { waitUntil: "load", timeout: 120000 });
  return page;
};
const shot = async (page, name, fullPage = false) => { await page.screenshot({ path: `${OUT}/${name}`, fullPage }); console.log(`INFO  screenshot ${OUT}/${name}`); };
const isDark = (page) => page.evaluate(() => document.documentElement.classList.contains("dark"));
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const v1 = async (path, key) => { const r = await fetch(BASE + path, { headers: { Authorization: `Bearer ${key}` } }); let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j }; };
const makeKey = async (page, name, labId) => {
  await page.getByTestId("api-key-new").click();
  const dlg = page.getByTestId("api-key-dialog");
  await dlg.waitFor({ timeout: 10000 });
  await dlg.getByTestId("api-key-name").fill(name);
  if (labId) { await dlg.getByTestId("api-key-scope-chosen").check(); await dlg.getByTestId(`api-key-lab-${labId}`).click(); }
  await dlg.getByTestId("api-key-signer").fill(OWNER.name);
  await dlg.getByTestId("api-key-password").fill(pw);
  return dlg;
};

let KEY = "", KEY_ID = 0;
// S1 to S4. Light: the button, the empty page, making a key, the shown-once key, the list, revoking
{
  const page = await openAs(OWNER, `/labs/${LAB}/readiness`);
  await page.getByTestId("api-access-link").waitFor({ timeout: 30000 }).catch(() => {});
  check("S1a. Inspection Readiness shows the organization's owner an API access button", await page.getByTestId("api-access-link").isVisible().catch(() => false));
  await page.getByTestId("api-access-link").click();
  await page.getByTestId("api-keys-empty").waitFor({ timeout: 30000 }).catch(() => {});
  const text = await page.locator("body").innerText();
  check("S1b. the API access page opens for the organization, with no keys yet, and links to the documentation",
    page.url().endsWith(`/labs/${LAB}/readiness/api-access`) && text.includes("Keys for Made-up Health System") && await page.getByTestId("api-keys-empty").isVisible() && await page.getByTestId("api-docs-link").isVisible(), page.url());
  await shot(page, "b19-01-api-access-empty-light.png");

  const dlg = await makeKey(page, "Data warehouse", LAB);
  await page.mouse.move(5, 5);
  await shot(page, "b19-02-make-key-light.png");
  await dlg.getByTestId("api-key-make").click();
  await dlg.getByTestId("api-key-once").waitFor({ timeout: 15000 }).catch(() => {});
  KEY = (await dlg.getByTestId("api-key-once").innerText().catch(() => "")).trim();
  const row = sql("SELECT id, key_hash, key_prefix, lab_scope FROM api_keys WHERE organization_id = ? ORDER BY id DESC LIMIT 1", ORG);
  KEY_ID = Number(row?.id);
  const everything = JSON.stringify(sqlAll("SELECT * FROM api_keys")) + JSON.stringify(sqlAll("SELECT * FROM audit_log WHERE entity_type = 'api_key'"));
  check("S2a. the key is shown once (vla_ and 43 characters) with a warning; the database holds only its SHA-256 and first 12 characters",
    KEY_RE.test(KEY) && row?.key_hash === crypto.createHash("sha256").update(KEY).digest("hex") && row?.key_prefix === KEY.slice(0, 12) && !everything.includes(KEY)
    && (await dlg.innerText()).includes("This is the only time the key is shown"), `${KEY.slice(0, 14)} ${JSON.stringify(row)}`);
  await dlg.getByTestId("api-key-copy").click();
  await page.waitForTimeout(300);
  const clip = await page.evaluate(() => navigator.clipboard.readText()).catch(() => "");
  check("S2b. Copy key puts the key on the clipboard and says Copied", clip === KEY && (await dlg.getByTestId("api-key-copy").innerText()).includes("Copied"), clip ? "a different value" : "clipboard empty");
  await shot(page, "b19-03-key-shown-once-light.png");
  const labs = await v1("/api/v1/labs", KEY), other = await v1(`/api/v1/labs/${LAB2}/readiness`, KEY), ready = await v1(`/api/v1/labs/${LAB}/readiness`, KEY);
  check("S2c. the key reads its chosen lab through /api/v1 and not the organization's other lab (404)",
    labs.status === 200 && labs.body.data?.length === 1 && labs.body.data[0].id === LAB && ready.status === 200 && Array.isArray(ready.body.modules) && other.status === 404, `${labs.status} ${JSON.stringify(labs.body).slice(0, 120)} ${other.status}`);

  await dlg.getByTestId("api-key-done").click();
  await dlg.waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
  await page.reload({ waitUntil: "load", timeout: 120000 });
  await page.getByTestId(`api-key-${KEY_ID}`).waitFor({ timeout: 30000 }).catch(() => {});
  const item = await page.getByTestId(`api-key-${KEY_ID}`).innerText().catch(() => "");
  const body = await page.locator("body").innerText();
  check("S3. the key is gone from the screen; the list shows its name, first characters, the lab it reads, who made it, expiry, last used and Active",
    !body.includes(KEY) && item.includes("Data warehouse") && item.includes(`${KEY.slice(0, 12)}...`) && item.includes("Reads Made-up North Lab") && item.includes("Made by Made-up Owner Larkspur")
    && item.includes("Expires") && item.includes("Last used") && item.includes("Active"), item);
  await shot(page, "b19-04-key-list-light.png");

  await page.getByTestId(`api-key-revoke-${KEY_ID}`).click();
  const rd = page.getByTestId("api-revoke-dialog");
  await rd.waitFor({ timeout: 10000 });
  await rd.getByTestId("api-revoke-signer").fill(OWNER.name);
  await rd.getByTestId("api-revoke-password").fill("not-the-password");
  await rd.getByTestId("api-revoke-confirm").click();
  await rd.getByTestId("api-revoke-problem").waitFor({ timeout: 10000 }).catch(() => {});
  const wrong = await rd.getByTestId("api-revoke-problem").innerText().catch(() => "");
  check("S4a. revoke asks the password again: a wrong one says so and the key still works", wrong.includes("The key was not revoked") && wrong.includes("Password incorrect") && (await v1("/api/v1/labs", KEY)).status === 200, wrong);
  await rd.getByTestId("api-revoke-password").fill(pw);
  await page.mouse.move(5, 5);
  await shot(page, "b19-05-revoke-light.png");
  await rd.getByTestId("api-revoke-confirm").click();
  await rd.waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
  await page.getByTestId(`api-key-status-${KEY_ID}`).filter({ hasText: "Revoked" }).waitFor({ timeout: 10000 }).catch(() => {});
  const after = await v1("/api/v1/labs", KEY);
  check("S4b. revoked: the list says Revoked by the owner, the Revoke button is gone, and the key answers 401 API_KEY_REVOKED",
    (await page.getByTestId(`api-key-status-${KEY_ID}`).innerText()) === "Revoked" && (await page.getByTestId(`api-key-${KEY_ID}`).innerText()).includes("Revoked by Made-up Owner Larkspur")
    && !(await page.getByTestId(`api-key-revoke-${KEY_ID}`).count()) && after.status === 401 && after.body.code === "API_KEY_REVOKED", JSON.stringify(after));
  await shot(page, "b19-06-revoked-light.png");
  await page.context().close();
}

// S5. Dark mode: a second key (every lab), shown once, then the list
{
  const page = await openAs(OWNER, `/labs/${LAB}/readiness/api-access`, "dark");
  await page.getByTestId("api-key-new").waitFor({ timeout: 30000 }).catch(() => {});
  const dlg = await makeKey(page, "HR and learning system", null);
  await dlg.getByTestId("api-key-make").click();
  await dlg.getByTestId("api-key-once").waitFor({ timeout: 15000 }).catch(() => {});
  const k2 = (await dlg.getByTestId("api-key-once").innerText().catch(() => "")).trim();
  await page.mouse.move(5, 5);
  check("S5a. dark mode: the second key is shown once and reads both labs", (await isDark(page)) && KEY_RE.test(k2) && (await v1("/api/v1/labs", k2)).body.data?.length === 2, k2.slice(0, 14));
  await shot(page, "b19-07-key-shown-once-dark.png");
  await dlg.getByTestId("api-key-done").click();
  await dlg.waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
  await page.getByTestId("api-key-list").waitFor({ timeout: 10000 }).catch(() => {});
  const listText = await page.getByTestId("api-key-list").innerText().catch(() => "");
  check("S5b. dark mode: the list shows the active key reading every lab and the revoked one", listText.includes("Reads every laboratory of Made-up Health System (2)") && listText.includes("Revoked"), listText);
  await shot(page, "b19-08-key-list-dark.png");
  await page.context().close();
}

// S6. The documentation page, light and dark
for (const scheme of ["light", "dark"]) {
  const page = await openAs(OWNER, `/labs/${LAB}/readiness/api-docs`, scheme);
  await page.getByTestId("api-docs").waitFor({ timeout: 30000 }).catch(() => {});
  const text = await page.getByTestId("api-docs").innerText().catch(() => "");
  const cards = await page.locator("[data-testid^='api-doc--api-v1']").count();
  check(`S6${scheme === "light" ? "a" : "b"}. the documentation (${scheme}): sign-in with a key, all 7 endpoints with fields and an example, the refusals; no public OpenAPI file`,
    (scheme === "light" || await isDark(page)) && cards === 7 && text.includes("Authorization: Bearer vla_YOUR_KEY") && text.includes("GET /api/v1/labs/{id}/competency") && text.includes("roster_id")
    && text.includes("curl -H") && text.includes("429 RATE_LIMITED") && text.includes("405 READ_ONLY")
    && (await call("GET", "/api/v1/openapi.json", undefined, null)).status === 404, `${cards} ${text.slice(0, 200)}`);
  await shot(page, `b19-${scheme === "light" ? "09" : "10"}-docs-${scheme}.png`);
  await page.context().close();
}

// S7. Phone width
{
  const phone = { width: 390, height: 844 };
  const page = await openAs(OWNER, `/labs/${LAB}/readiness/api-access`, "light", phone);
  await page.getByTestId("api-key-list").waitFor({ timeout: 30000 }).catch(() => {});
  check("S7a. phone width: the API access page and its key list fit, no sideways scroll", await noSideScroll(page));
  await shot(page, "b19-11-api-access-phone.png");
  await page.getByTestId("api-key-new").click();
  const dlg = page.getByTestId("api-key-dialog");
  await dlg.waitFor({ timeout: 10000 });
  await dlg.getByTestId("api-key-scope-chosen").check();
  const box = await dlg.boundingBox().catch(() => null);
  const inner = await dlg.evaluate((el) => el.scrollWidth <= el.clientWidth + 1).catch(() => false);
  check("S7b. phone width: the make-a-key dialog fits the screen", !!box && box.x >= 0 && box.x + box.width <= phone.width + 1 && inner, JSON.stringify(box));
  await shot(page, "b19-12-make-key-phone.png");
  await page.context().close();
  const docs = await openAs(OWNER, `/labs/${LAB}/readiness/api-docs`, "dark", phone);
  await docs.getByTestId("api-docs").waitFor({ timeout: 30000 }).catch(() => {});
  check("S7c. phone width, dark: the documentation fits, no sideways scroll", await noSideScroll(docs));
  await shot(docs, "b19-13-docs-phone-dark.png");
  await docs.context().close();
}

// S8. An org admin (not an owner)
{
  const page = await openAs(ORGADMIN, `/labs/${LAB}/readiness`);
  await page.getByTestId("crosslab-menu-link").waitFor({ timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1000); // the API access check answers after the groups
  const leader = await page.getByTestId("crosslab-menu-link").count(), shown = await page.getByTestId("api-access-link").count();
  await page.goto(`${BASE}/labs/${LAB}/readiness/api-access`, { waitUntil: "load", timeout: 120000 });
  await page.getByTestId("api-access-refused").waitFor({ timeout: 30000 }).catch(() => {});
  const text = await page.getByTestId("api-access-refused").innerText().catch(() => "");
  check("S8. an org admin sees the system buttons but no API access button, and the page says keys are made by an organization's owner",
    leader === 1 && shown === 0 && text.includes("organization's owner"), `${leader} ${shown} ${text}`);
  await shot(page, "b19-14-org-admin-refused-light.png");
  await page.context().close();
}

await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
