// scripts/verify-veritaqa-own-account-ui.mjs
//
// Browser receipt for whose account-wide VeritaQA rows show in a laboratory (Michael 2026-12-31, "build the VeritaQA display fix";
// server/veritaqaPi.ts accountsShownInLab). Production 2026-12-31: an admin of another owner's laboratory saw their own account's
// indicators there as "Account-wide, not assigned to a laboratory". On a LOCAL production build with a scratch DB, made-up
// people, labs and numbers only:
//   O1. SECOND (an account that owns two labs and holds account-wide indicators) opens VeritaQA in OWNER's lab as its admin:
//       no "Account-wide, not assigned to a laboratory" card or Data Entry row is SECOND's; the lab's own indicator shows, and
//       OWNER's account-wide one still shows (an admin may assign it); SECOND's plan isn't the lab's plan.
//   O2. SECOND opens VeritaQA in each of their own labs: their account-wide indicators show there, labelled.
//   O3. dark mode, and no page errors.
// Run: PW_BASE=http://localhost:5341 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-veritaqa-own-account-ui.mjs
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5341", ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const step = (what) => console.log(`STEP  ${what}`);
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const withDb = (fn) => { const db = new Database(process.env.SCRATCH_DB); db.pragma("busy_timeout = 8000"); try { return fn(db); } finally { db.close(); } };
const sql = (q, ...a) => withDb((db) => (/^\s*select/i.test(q) ? db.prepare(q).get(...a) : Number(db.prepare(q).run(...a).lastInsertRowid)));
const insert = (table, values) => withDb((db) => {
  const row = { ...values };
  for (const c of db.prepare(`PRAGMA table_info(${table})`).all()) if (c.notnull && c.dflt_value == null && !(c.name in row) && c.name !== "id") row[c.name] = /_at$/i.test(c.name) ? new Date().toISOString() : /INT|REAL/.test(c.type) ? 0 : "made-up";
  const keys = Object.keys(row);
  return Number(db.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map((k) => "@" + k).join(",")})`).run(row).lastInsertRowid);
});
const pw = ["Qa", "Own", "77!"].join("-");
const stamp = Date.now();
const register = async (tag, name) => {
  const email = `qaown-ui-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  const id = Number(sql("SELECT id FROM users WHERE email = ?", email).id);
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", id);
  return { email, name, token: r.body.token, id };
};
const labFor = async (owner, name, clia) => {
  const id = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: name, plan: "hospital" })).body.labId;
  // Created before the core quality set existed, so opening VeritaQA adds nothing.
  sql("UPDATE labs SET has_completed_onboarding = 1, is_demo = 0, clia_number = ?, time_zone = 'America/New_York', subscription_status = 'active', subscription_expires_at = '2099-12-31', created_at = '2026-11-01T00:00:00.000Z' WHERE id = ?", clia, id);
  return id;
};
const YEAR = new Date().getFullYear();

// ── Made-up world ──
const OWNER = await register("owner", "Avery Owner"), SECOND = await register("second", "Sam Second");
const L = await labFor(OWNER, "Made-up Hospital Laboratory", "22D7791101");
const L2 = Number(sql("INSERT INTO labs (lab_name, clia_number, owner_user_id, plan, subscription_status, subscription_expires_at, has_completed_onboarding, time_zone, created_at, updated_at) SELECT 'Made-up Outpatient Laboratory', '22D7791102', owner_user_id, plan, subscription_status, subscription_expires_at, 1, time_zone, created_at, updated_at FROM labs WHERE id = ?", L));
insert("lab_members", { lab_id: L2, user_id: OWNER.id, role: "owner", status: "active", permissions_json: "{}" });
const S1 = await labFor(SECOND, "Made-up Second Account Lab One", "22D7791201");
const S2 = Number(sql("INSERT INTO labs (lab_name, clia_number, owner_user_id, plan, subscription_status, subscription_expires_at, has_completed_onboarding, time_zone, created_at, updated_at) SELECT 'Made-up Second Account Lab Two', '22D7791202', owner_user_id, plan, subscription_status, subscription_expires_at, 1, time_zone, created_at, updated_at FROM labs WHERE id = ?", S1));
insert("lab_members", { lab_id: S2, user_id: SECOND.id, role: "owner", status: "active", permissions_json: "{}" });
insert("lab_members", { lab_id: L, user_id: SECOND.id, role: "admin", status: "active", permissions_json: "{}" });
// Account-wide rows (no lab): SECOND's two indicators, entries and plan; OWNER's one indicator.
const wide = (account, dept, names) => {
  const d = insert("pi_departments", { account_id: account, lab_id: null, name: dept, sort_order: 0, active: 1 });
  return names.map((name, i) => {
    const m = insert("pi_metrics", { department_id: d, account_id: account, lab_id: null, name, unit: "%", direction: "lower_is_better", benchmark_green: 2, benchmark_yellow: 3, sort_order: i, active: 1 });
    for (let month = 1; month <= 3; month++) insert("pi_entries", { metric_id: m, account_id: account, lab_id: null, year: YEAR, month, value: [1.2, 2.6, 3.4][month - 1] + i, volume: 400 });
    return m;
  });
};
const SECOND_NAMES = ["Second account redraw rate", "Second account mislabeled specimens"];
const OWNER_NAME = "Owner account hemolysis rate";
const secondMetrics = wide(SECOND.id, "Made-up Second Account Quality", SECOND_NAMES);
const [ownerMetric] = wide(OWNER.id, "Made-up Owner Chemistry", [OWNER_NAME]);
const SECOND_PLAN = "Second account quality plan";
insert("pi_plan", { account_id: SECOND.id, lab_id: null, title: SECOND_PLAN, effective_year: YEAR, status: "active", program_scope: "Every department" });
// The laboratory's own indicator.
const LAB_NAME = "Made-up clotted specimens";
const labDept = (await call("POST", `/api/labs/${L}/veritaqa/pi/departments`, { name: "Hematology", sort_order: 1 }, OWNER.token)).body.id;
const labMetric = (await call("POST", `/api/labs/${L}/veritaqa/pi/metrics`, { department_id: labDept, name: LAB_NAME, unit: "%", direction: "lower_is_better", benchmark_green: 1, benchmark_yellow: 2 }, OWNER.token)).body.id;
await call("POST", `/api/labs/${L}/veritaqa/pi/entries`, { metric_id: labMetric, year: YEAR, month: 1, value: 0.6, volume: 900 }, OWNER.token);
check("setup: two owners, four labs, account-wide rows on both accounts, one lab indicator", !!OWNER.token && !!SECOND.token && L > 0 && S1 > 0 && S2 > 0 && secondMetrics.length === 2 && ownerMetric > 0 && labMetric > 0, JSON.stringify({ L, L2, S1, S2, labMetric }));

let browser;
try { browser = await chromium.launch(); } catch (e) { console.log(`INFO  bundled Chromium didn't start (${String(e.message || e).split("\n")[0]}); using channel chrome`); browser = await chromium.launch({ channel: "chrome" }); }
const errors = [];
const openAs = async (who, labId, opts = {}) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 }, colorScheme: opts.dark ? "dark" : "light" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e.message || e).slice(0, 200)));
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, who.token]);
  await page.evaluate(([t, usr, l, dark]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(usr.user || usr)); localStorage.setItem("veritas_active_lab_id", String(l)); localStorage.setItem(`onboarding_dismissed_${(usr.user || usr).id}`, "1"); if (dark) localStorage.setItem("theme", "dark"); }, [who.token, me, labId, !!opts.dark]);
  step(`navigate /labs/${labId}/veritabench/pi as ${who.name}${opts.dark ? " (dark)" : ""}`);
  await page.goto(`${BASE}/labs/${labId}/veritabench/pi`, { waitUntil: "networkidle" });
  if (opts.dark) await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.getByTestId("qa-department-select").waitFor({ timeout: 30000 });
  return page;
};
// The indicator named beside each "Account-wide, not assigned to a laboratory" label (a dashboard card or a Data Entry row).
const wideNames = (page) => page.evaluate(() => [...document.querySelectorAll('[data-testid="qa-account-wide"]')].map((t) => (t.parentElement?.parentElement?.firstElementChild?.textContent || "").trim()));
const dataEntry = async (page) => { step("click Data Entry"); await page.getByRole("button", { name: "Data Entry" }).click(); await page.waitForTimeout(800); };
const sorted = (a) => [...a].sort();

try {
  // O1. SECOND in OWNER's laboratory.
  const inL = await openAs(SECOND, L);
  await inL.getByText(LAB_NAME).first().waitFor({ timeout: 20000 });
  await inL.getByText(OWNER_NAME).first().waitFor({ timeout: 20000 });
  const dashNames = await wideNames(inL);
  const dashText = await inL.locator("body").innerText();
  check("O1a. dashboard in OWNER's lab: the lab's own indicator shows", dashText.includes(LAB_NAME));
  check("O1b. dashboard: no Account-wide card is SECOND's account's", !SECOND_NAMES.some((n) => dashNames.includes(n) || dashText.includes(n)), JSON.stringify(dashNames));
  check("O1c. dashboard: OWNER's account-wide indicator still shows, labelled (an admin may assign it)", JSON.stringify(dashNames) === JSON.stringify([OWNER_NAME]), JSON.stringify(dashNames));
  step("screenshot own-account-other-lab-dashboard.png");
  await inL.screenshot({ path: path.join(OUT, "own-account-other-lab-dashboard.png"), fullPage: true });
  await dataEntry(inL);
  await inL.getByText(LAB_NAME).first().waitFor({ timeout: 20000 });
  const entryNames = await wideNames(inL);
  const entryText = await inL.locator("body").innerText();
  check("O1d. Data Entry: no Account-wide row is SECOND's account's, and there is no Assign on one", !SECOND_NAMES.some((n) => entryText.includes(n)) && (await inL.locator(secondMetrics.map((id) => `[data-testid="qa-assign-${id}"]`).join(", ")).count()) === 0, JSON.stringify(entryNames));
  check("O1e. Data Entry: OWNER's account-wide row is the only one labelled", JSON.stringify(entryNames) === JSON.stringify([OWNER_NAME]) && (await inL.getByTestId(`qa-assign-${ownerMetric}`).count()) === 1, JSON.stringify(entryNames));
  step("screenshot own-account-other-lab-data-entry.png");
  await inL.screenshot({ path: path.join(OUT, "own-account-other-lab-data-entry.png"), fullPage: true });
  step("click Plan");
  await inL.getByRole("button", { name: "Plan", exact: true }).click();
  await inL.waitForTimeout(1200);
  const planText = await inL.locator("body").innerText();
  const planTitles = await inL.locator("input").evaluateAll((els) => els.map((e) => e.value));
  check("O1f. Plan: SECOND's account-wide plan isn't this lab's plan", !planText.includes(SECOND_PLAN) && !planTitles.includes(SECOND_PLAN), JSON.stringify(planTitles.filter(Boolean)));
  step("screenshot own-account-other-lab-plan.png");
  await inL.screenshot({ path: path.join(OUT, "own-account-other-lab-plan.png"), fullPage: true });
  await inL.context().close();

  // O2. SECOND in their own laboratories.
  for (const [lab, tag] of [[S1, "one"], [S2, "two"]]) {
    const own = await openAs(SECOND, lab);
    await own.getByText(SECOND_NAMES[0]).first().waitFor({ timeout: 20000 });
    const names = await wideNames(own);
    check(`O2. dashboard in SECOND's own lab ${tag}: SECOND's account-wide indicators show, labelled, and only theirs`, JSON.stringify(sorted(names)) === JSON.stringify(sorted(SECOND_NAMES)) && !(await own.locator("body").innerText()).includes(OWNER_NAME), JSON.stringify(names));
    step(`screenshot own-account-own-lab-${tag}-dashboard.png`);
    await own.screenshot({ path: path.join(OUT, `own-account-own-lab-${tag}-dashboard.png`), fullPage: true });
    if (lab === S1) {
      await dataEntry(own);
      await own.getByText(SECOND_NAMES[0]).first().waitFor({ timeout: 20000 });
      check("O2. Data Entry in SECOND's own lab one: both rows labelled, each with Assign", JSON.stringify(sorted(await wideNames(own))) === JSON.stringify(sorted(SECOND_NAMES)) && (await own.locator(secondMetrics.map((id) => `[data-testid="qa-assign-${id}"]`).join(", ")).count()) === 2);
      step("click Plan");
      await own.getByRole("button", { name: "Plan", exact: true }).click();
      await own.waitForTimeout(1200);
      check("O2. Plan in SECOND's own lab one: their account-wide plan", (await own.locator("input").evaluateAll((els) => els.map((e) => e.value))).includes(SECOND_PLAN));
    }
    await own.context().close();
  }

  // O3. Dark mode.
  const dark = await openAs(SECOND, L, { dark: true });
  await dark.getByText(LAB_NAME).first().waitFor({ timeout: 20000 });
  check("O3a. dark mode: the same, no card of SECOND's account", JSON.stringify(await wideNames(dark)) === JSON.stringify([OWNER_NAME]) && await dark.evaluate(() => document.documentElement.classList.contains("dark")));
  step("screenshot own-account-other-lab-dashboard-dark.png");
  await dark.screenshot({ path: path.join(OUT, "own-account-other-lab-dashboard-dark.png"), fullPage: true });
  await dark.context().close();
  check("O3b. no page errors", errors.length === 0, errors.join(" | "));
  check("O3c. nothing stored moved: SECOND's rows are still theirs and account-wide", sql("SELECT COUNT(*) AS n FROM pi_metrics WHERE account_id = ? AND lab_id IS NULL", SECOND.id).n === 2 && sql("SELECT COUNT(*) AS n FROM pi_entries WHERE account_id = ? AND lab_id IS NULL", SECOND.id).n === 6);
} catch (e) {
  check("the script ran to the end", false, String(e?.stack || e).slice(0, 900));
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} FAILED (${passes} passed)` : `\nALL PASS (${passes})`);
process.exit(failures ? 1 : 0);
