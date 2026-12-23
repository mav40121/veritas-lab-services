// scripts/verify-edit-keeps-censored-ui.mjs
// Gate 3 receipt (2026-12-23): a study reopened in Edit shows a saved censored value as saved ("<17") and a save keeps it. Before,
// the accuracy/bias, linearity and reportable range replicate cells took numbers only and Edit read a saved "<17" as a blank, so
// Run Study from Edit dropped it. Run against a LOCAL production build on a scratch database with made-up values (it registers an
// owner, provisions a lab and writes to SCRATCH_DB, so it refuses any other host):
//   PW_BASE=http://localhost:5372 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-edit-keeps-censored-ui.mjs
//   1. a linearity study saved with "<17" in L1: Edit shows "<17" in that replicate cell;
//   2. Run Study from Edit: the saved data still holds "<17" there, every other replicate as before;
//   3. a typed ">500" in a reportable range cell is saved as typed; no page errors.
import { createRequire } from "node:module";
import path from "node:path";
import { randomUUID } from "node:crypto";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5372", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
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
const gt = (v) => ({ censored: true, censor_direction: "above", censor_value: v });

const email = `editcens-${Date.now()}@example.test`;
const pw = `Mu-${randomUUID()}`; // made up at run time, for this scratch account only
await call("POST", "/api/auth/register", { email, password: pw, name: "Made Up Director", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up Edit Lab", plan: "hospital" })).labId;
scratch((d) => {
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email = ?").run(email);
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, clia_number = '99D9999995' WHERE id = ?").run(labId);
  d.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = (SELECT id FROM users WHERE email = ?)").run(email);
});
const login = await call("POST", "/api/auth/login", { email, password: pw });
const token = login.token;
const AN = "Made-up Analyzer (S/N MU-1)";
const mk = (type, levels) => call("POST", `/api/labs/${labId}/studies`, {
  testName: "Glucose", instrument: AN, analyst: "MU", date: "2026-12-23", studyType: type, cliaAllowableError: 0.1, teaIsPercentage: 1, teaUnit: "%",
  cliaAbsoluteFloor: null, cliaAbsoluteUnit: null, cliaPresetLabel: "Lab-defined", instruments: JSON.stringify([AN]),
  dataPoints: JSON.stringify({ analyte: "Glucose", units: "mg/dL", levels }), status: "pass", createdAt: new Date().toISOString(),
}, token, labId).then((j) => j.id);
const savedLevels = [{ name: "L1", assigned_value: 20, replicates: [lt(17), 19, 21] }, { name: "L2", assigned_value: 100, replicates: [100, 101, 99] }, { name: "L3", assigned_value: 150, replicates: [150, 149, 151] }];
const linId = await mk("linearity", savedLevels);
const rrId = await mk("reportable_range", [{ name: "L1", assigned_value: 20, replicates: [20, 21] }, { name: "L2", assigned_value: 500, replicates: [498, 502] }]);
const levelsOf = (id) => scratch((d) => JSON.parse(d.prepare("SELECT data_points FROM studies WHERE id = ?").get(id).data_points).levels.map((l) => l.replicates));

const browser = await chromium.launch();
const pageErrors = [];
const ctx = await browser.newContext({ viewport: { width: 1280, height: 950 } });
const page = await ctx.newPage();
page.on("pageerror", (e) => pageErrors.push(String(e)));
await page.goto(`${BASE}/`);
await page.evaluate(([tk, u]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); }, [token, login.user]);
// Waits are polled from here: the app's content security policy refuses the page-side polling waitForFunction uses.
const waitUntil = async (fn, ms = 20000, what = "condition") => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return; } catch { /* not there yet */ } await page.waitForTimeout(250); }
  await page.screenshot({ path: path.join(OUT, `timeout-${what.replace(/\W+/g, "-")}.png`) }).catch(() => {});
  throw new Error(`timed out waiting for ${what}`);
};
const openEdit = async (id) => {
  await page.goto(`${BASE}/labs/${labId}/study/${id}/results`, { waitUntil: "networkidle" });
  await page.getByTestId("edit-study-button").first().waitFor({ timeout: 20000 });
  await page.getByTestId("edit-study-button").first().click();
  await page.waitForURL(/\/edit/, { timeout: 20000 });
  // The form opens on Setup; the replicates are on Data Entry.
  const tab = page.getByRole("tab", { name: "Data Entry" });
  await tab.waitFor({ timeout: 20000 });
  await tab.click();
};
const runFromEdit = async (id) => {
  const submit = page.getByTestId("button-submit-study");
  await waitUntil(async () => submit.isEnabled(), 20000, "Run Study enabled");
  await submit.click();
  await page.waitForURL(/\/results/, { timeout: 30000 });
  await page.waitForLoadState("networkidle");
};
await section("linearity", async () => {
  await openEdit(linId);
  const cell = page.locator('input[placeholder="#1"]').first();
  await waitUntil(async () => (await page.locator('input[placeholder="#2"]').first().inputValue()) !== "", 20000, "the saved replicates in the form");
  check("1. Edit shows the saved \"<17\" in L1's first replicate", (await cell.inputValue()) === "<17", await cell.inputValue());
  await cell.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(OUT, "editcens-1-linearity-edit.png"), animations: "disabled" });
  await runFromEdit(linId);
  const after = levelsOf(linId);
  check("2. Run Study from Edit: the saved data still holds \"<17\" where it was, every replicate as before", JSON.stringify(after) === JSON.stringify(savedLevels.map((l) => l.replicates)), JSON.stringify(after));
});
await section("reportable range", async () => {
  await openEdit(rrId);
  await waitUntil(async () => (await page.locator('input[placeholder="#1"]').nth(1).inputValue()) !== "", 20000, "the reportable range replicates in the form");
  const cell = page.locator('input[placeholder="#1"]').nth(1);
  await cell.fill(">500");
  await page.screenshot({ path: path.join(OUT, "editcens-2-reportable-typed.png"), animations: "disabled" });
  await runFromEdit(rrId);
  const after = levelsOf(rrId);
  check("3. a typed \">500\" is saved as typed", JSON.stringify(after[1][0]) === JSON.stringify(gt(500)), JSON.stringify(after));
});
check("3. no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
