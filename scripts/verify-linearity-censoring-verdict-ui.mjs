// scripts/verify-linearity-censoring-verdict-ui.mjs
// Gate 3 receipt for Michael's 2026-12-23 decision (option 1): a stored verdict follows the study's censoring setting exactly as the
// results screen does. Run against a LOCAL production build on a scratch database with made-up values (it registers an owner,
// provisions a lab and writes to SCRATCH_DB, so it refuses any other host):
//   PW_BASE=http://localhost:5370 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-linearity-censoring-verdict-ui.mjs
// The setting is set in the scratch database, as a study saved with one carries it (the screen has no linearity control):
//   1. a linearity study with "<48" replicates at 50 (±10%), setting "half of the bound": the results page reads it not verified;
//   2. a calibration verification with "<117" at 120 (±4 mmol/L), same setting: Edit, then Run Study (the form sends no setting)
//      stores FAIL, the verdict the results page shows; before, the save judged it under Exclude and stored PASS;
//   3. the dashboard shows that study FAIL; no page errors.
import { createRequire } from "node:module";
import path from "node:path";
import { randomUUID } from "node:crypto";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5370", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required.");
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const call = async (method, p, body, token, labId) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(labId ? { "X-Active-Lab-Id": String(labId) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not JSON */ }
  return j;
};
const scratch = (fn) => { const d = new Database(process.env.SCRATCH_DB); try { return fn(d); } finally { d.close(); } };
const section = async (name, fn) => { try { await fn(); } catch (e) { check(`${name}: ran to the end`, false, String(e?.message || e).split("\n")[0]); } };
const lt = (v) => ({ censored: true, censor_direction: "below", censor_value: v });

const email = `lincens-${Date.now()}@example.test`;
const pw = `Mu-${randomUUID()}`; // made up at run time, for this scratch account only
await call("POST", "/api/auth/register", { email, password: pw, name: "Made Up Director", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up Censoring Lab", plan: "hospital" })).labId;
scratch((d) => {
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email = ?").run(email);
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, clia_number = '99D9999994' WHERE id = ?").run(labId);
  d.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = (SELECT id FROM users WHERE email = ?)").run(email);
});
const login = await call("POST", "/api/auth/login", { email, password: pw });
const token = login.token;
const AN = "Made-up Analyzer (S/N MU-1)", B = "Made-up Analyzer (S/N MU-2)";
const linId = (await call("POST", `/api/labs/${labId}/studies`, {
  testName: "Glucose", instrument: AN, analyst: "MU", date: "2026-12-23", studyType: "linearity", cliaAllowableError: 0.1, teaIsPercentage: 1, teaUnit: "%",
  cliaAbsoluteFloor: null, cliaAbsoluteUnit: null, cliaPresetLabel: "Lab-defined", instruments: JSON.stringify([AN]),
  dataPoints: JSON.stringify({ analyte: "Glucose", units: "mg/dL", levels: [{ name: "L1", assigned_value: 50, replicates: [lt(48), lt(48), 50] }, { name: "L2", assigned_value: 100, replicates: [100, 101, 99] }, { name: "L3", assigned_value: 150, replicates: [150, 149, 151] }] }),
  status: "pass", createdAt: new Date().toISOString(),
}, token, labId)).id;
const cvId = (await call("POST", `/api/labs/${labId}/studies`, {
  testName: "Sodium", instrument: `${AN}, ${B}`, analyst: "MU", date: "2026-12-23", studyType: "cal_ver", cliaAllowableError: 4, teaIsPercentage: 0, teaUnit: "mmol/L",
  cliaAbsoluteFloor: null, cliaAbsoluteUnit: null, cliaPresetLabel: "Sodium (±4 mmol/L)", instruments: JSON.stringify([AN, B]),
  dataPoints: JSON.stringify([[120, 120, lt(117)], [130, 131, 129], [140, 140, 141]].map(([e, a, b], i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [AN]: a, [B]: b } }))),
  status: "pass", createdAt: new Date().toISOString(),
}, token, labId)).id;
const stored = (id) => scratch((d) => d.prepare("SELECT status FROM studies WHERE id = ?").get(id))?.status;
check("0. saved under Exclude (the default): both PASS", stored(linId) === "pass" && stored(cvId) === "pass", `${stored(linId)} ${stored(cvId)}`);
scratch((d) => d.prepare("UPDATE studies SET censoring_policy = 'substitute_lld_half' WHERE id IN (?, ?)").run(linId, cvId));

const browser = await chromium.launch();
const pageErrors = [];
const ctx = await browser.newContext({ viewport: { width: 1280, height: 950 } });
const page = await ctx.newPage();
page.on("pageerror", (e) => pageErrors.push(String(e)));
await page.goto(`${BASE}/`);
await page.evaluate(([tk, u]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); }, [token, login.user]);
const bodyText = async () => (await page.locator("body").innerText()).replace(/\s+/g, " ");
await section("linearity", async () => {
  await page.goto(`${BASE}/labs/${labId}/study/${linId}/results`, { waitUntil: "networkidle" });
  await page.getByText("Linearity not verified").first().waitFor({ timeout: 20000 });
  check("1. linearity under half of the bound: the results page reads it not verified", /Linearity not verified/.test(await bodyText()));
  await page.screenshot({ path: path.join(OUT, "lincens-1-linearity-results.png"), animations: "disabled" });
});
await section("cal ver re-save", async () => {
  await page.goto(`${BASE}/labs/${labId}/study/${cvId}/results`, { waitUntil: "networkidle" });
  await page.getByTestId("edit-study-button").first().waitFor({ timeout: 20000 });
  check("2. the results page reads FAIL under the setting", /\bFAIL\b/.test(await bodyText()));
  await page.getByTestId("edit-study-button").first().click();
  const submit = page.getByTestId("button-submit-study");
  await submit.waitFor({ timeout: 20000 });
  await page.waitForFunction(() => { const b = document.querySelector('[data-testid="button-submit-study"]'); return b && !b.disabled; }, null, { timeout: 20000 });
  await submit.click();
  await page.waitForURL(/\/results/, { timeout: 30000 });
  await page.waitForLoadState("networkidle");
  check("2. Edit, Run Study: stored FAIL, the verdict the results page shows", stored(cvId) === "fail", stored(cvId));
  await page.screenshot({ path: path.join(OUT, "lincens-2-calver-after-run.png"), animations: "disabled" });
});
await section("dashboard", async () => {
  await page.goto(`${BASE}/labs/${labId}/dashboard`, { waitUntil: "networkidle" });
  const row = page.locator("div", { hasText: "Sodium" }).locator(".fail-badge").first();
  await row.waitFor({ timeout: 20000 });
  check("3. the dashboard shows the study FAIL", (await row.count()) > 0);
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(OUT, "lincens-3-dashboard.png"), animations: "disabled" });
});
check("3. no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
