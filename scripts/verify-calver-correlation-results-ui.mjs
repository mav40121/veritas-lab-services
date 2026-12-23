// scripts/verify-calver-correlation-results-ui.mjs
// Gate 3 receipt for the Calibration Verification + Correlation results screen (2026-12-23 walk of the combined study, after
// Lifepoint entered two Abbott Alinity c analyzers at 120/130/140). Run against a LOCAL production build on a scratch database
// with made-up values (it registers an owner, provisions a lab and writes to SCRATCH_DB, so it refuses any other host):
//   PW_BASE=http://localhost:5354 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-calver-correlation-results-ui.mjs
// A Sodium (±4 mmol/L) study where the second analyzer reads 136 at the 130 level (6 mmol/L off; the mean, 133.5, is within):
//   1. the level table shows each analyzer's own difference and Pass or Fail, so the failing analyzer is seen (the table's only
//      Pass/Fail column judged the mean, so every level read Pass on a study that FAILs);
//   2. a units criterion is shown in units: the mean difference column is in mmol/L, not a percent, and the recovery chart says
//      the fixed-amount criterion is judged in the table instead of promising "±TEa bounds" it doesn't draw;
//   3. the correlation half says "Known-value samples" (it said "Patient Samples" for calibration material);
//   4. the calibration scatter's axes sit around the data (120 to 140 were drawn from 0);
//   5. a percent criterion (Glucose) keeps its percent band and percent error; dark mode; 390 px; no page errors.
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5354", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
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
const shot = (page, name, full = true) => page.screenshot({ path: path.join(OUT, `cvc-results-${name}.png`), fullPage: full, animations: "disabled" });

const email = `cvc-results-${Date.now()}@example.test`;
const reg = await call("POST", "/api/auth/register", { email, password: ["Cvc", "res", "77!"].join("-"), name: "Made Up Director", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up Results Lab", plan: "hospital" })).labId;
scratch((d) => {
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email = ?").run(email);
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, clia_number = '99D9999997' WHERE id = ?").run(labId);
});
const A = "Abbott Alinity c (S/N MU-AC10001)", B = "Abbott Alinity c (S/N MU-AC10002)";
const grid = (rows) => rows.map(([e, a, b], i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [A]: a, [B]: b } }));
const make = async (testName, crit, rows) => {
  const r = await call("POST", `/api/labs/${labId}/studies`, {
    testName, instrument: A, analyst: "MU", date: "2026-12-23", studyType: "cal_ver_correlation", ...crit,
    instruments: JSON.stringify([A, B]), dataPoints: JSON.stringify(grid(rows)), status: "pass", createdAt: new Date().toISOString(),
  }, reg.token, labId);
  if (!r?.id) throw new Error(`study not saved: ${JSON.stringify(r).slice(0, 300)}`);
  return r.id;
};
const sodium = await make("Made-up Sodium CVC", { cliaAllowableError: 4, teaIsPercentage: 0, teaUnit: "mmol/L", cliaAbsoluteFloor: null, cliaAbsoluteUnit: null, cliaPresetLabel: "Sodium (±4 mmol/L)" }, [[120, 119, 121], [130, 131, 136], [140, 140, 141]]);
const glucose = await make("Made-up Glucose CVC", { cliaAllowableError: 0.08, teaIsPercentage: 1, teaUnit: "%", cliaAbsoluteFloor: 6, cliaAbsoluteUnit: "mg/dL", cliaPresetLabel: "Glucose (±8% or ±6 mg/dL)" }, [[120, 119, 121], [130, 131, 129], [140, 140, 141]]);
check("0. the Sodium study is stored FAIL (the second analyzer is 6 mmol/L off at 130)", scratch((d) => d.prepare("SELECT status FROM studies WHERE id = ?").get(sodium))?.status === "fail");

const browser = await chromium.launch();
const pageErrors = [];
const open = async (opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 950 }, colorScheme: opts.colorScheme || "light", ...(opts.mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  await page.goto(`${BASE}/`);
  await page.evaluate(([tk, u]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); }, [reg.token, reg.user]);
  return page;
};
const results = async (page, id) => { await page.goto(`${BASE}/labs/${labId}/study/${id}/results`, { waitUntil: "networkidle" }); await page.getByTestId("cal-ver-correlation-report").waitFor({ timeout: 20000 }); await page.waitForTimeout(800); };
const section = async (name, fn) => { try { await fn(); } catch (e) { check(`${name}: ran to the end`, false, String(e?.message || e).split("\n")[0]); } };
const tableText = async (page, title) => page.locator(".rounded-xl, [class*=card]").filter({ hasText: title }).first().innerText();

const page = await open();
await section("sodium", async () => {
  await results(page, sodium);
  await shot(page, "1-sodium-results");
  const cell = page.getByTestId("calver-cell-2-1");
  const cellText = (await cell.count()) ? (await cell.innerText()).replace(/\s+/g, " ") : "";
  check("1. L2, second analyzer: its own difference and Fail", /136\.000/.test(cellText) && /\+6\.00/.test(cellText) && /Fail/.test(cellText), `cell "${cellText}"`);
  const ok = page.getByTestId("calver-cell-2-0");
  const okText = (await ok.count()) ? (await ok.innerText()).replace(/\s+/g, " ") : "";
  check("1. L2, first analyzer: its own difference and Pass", /131\.000/.test(okText) && /\+1\.00/.test(okText) && /Pass/.test(okText), `cell "${okText}"`);
  const t = await tableText(page, "Level-by-Level Results");
  check("1. the mean's column says it judges the mean", /Mean pass\?/.test(t), t.slice(0, 200));
  check("2. the mean difference is in mmol/L (+3.50 at L2), not a percent", /Mean difference \(mmol\/L\)/.test(t) && /\+3\.50/.test(t) && !/2\.69%/.test(t), t.slice(0, 400));
  const note = page.getByTestId("calver-recovery-units-note");
  check("2. the recovery chart says the fixed-amount criterion is judged in the table", (await note.count()) === 1 && /±4 mmol\/L/.test(await note.innerText()) && !(await page.getByText("Percent Recovery (±TEa bounds)").count()));
  const body = await page.locator("[data-testid=cal-ver-correlation-report]").innerText();
  check("3. the correlation half says Known-value samples, not Patient Samples", /Known-value samples/.test(body) && !/Patient Samples/.test(body));
  const scatter = page.locator(".recharts-wrapper").first();
  const ticks = (await scatter.locator(".recharts-xAxis .recharts-cartesian-axis-tick-value").evaluateAll((els) => els.map((e) => e.textContent))).map(Number).filter(Number.isFinite);
  check("4. the scatter's x axis sits around the data (starts above 100, not at 0) in whole steps", ticks.length > 1 && Math.min(...ticks) > 100 && ticks.every((t) => Number.isInteger(t)), JSON.stringify(ticks));
  await page.getByText("Statistical Analysis - Level-by-Level Results").scrollIntoViewIfNeeded();
  await shot(page, "2-sodium-level-table", false);
});
await section("glucose", async () => {
  await results(page, glucose);
  const t = await tableText(page, "Level-by-Level Results");
  check("5. a percent criterion keeps the percent error column", /Obs Error/.test(t) && /%/.test(t), t.slice(0, 200));
  check("5. ...and its percent band", (await page.getByText("Percent Recovery (±TEa bounds)").count()) === 1);
  const c = page.getByTestId("calver-cell-1-0");
  check("5. ...and each analyzer's percent difference", /-0\.83%/.test((await c.innerText()).replace(/\s+/g, " ")), await c.innerText());
  await shot(page, "3-glucose-results");
});
await section("dark and phone", async () => {
  const dark = await open({ colorScheme: "dark" });
  await results(dark, sodium);
  await dark.getByText("Statistical Analysis - Level-by-Level Results").scrollIntoViewIfNeeded();
  await shot(dark, "4-dark-level-table", false);
  check("6. dark mode: the failing cell still reads Fail", /Fail/.test(await dark.getByTestId("calver-cell-2-1").innerText()));
  const phone = await open({ viewport: { width: 390, height: 844 }, mobile: true });
  await results(phone, sodium);
  await shot(phone, "5-phone-results");
  const wide = await phone.evaluate(() => document.documentElement.scrollWidth);
  check("6. 390 px: the page itself doesn't scroll sideways (the table scrolls in its card)", wide <= 400, `scrollWidth ${wide}`);
});
check("6. no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
