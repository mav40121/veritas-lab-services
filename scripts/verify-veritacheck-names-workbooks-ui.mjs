// scripts/verify-veritacheck-names-workbooks-ui.mjs
// Gate 3 receipt for M3, M4 and M6 (coordinator 2026-12-23, from the walk of the combined study). Run against a LOCAL production
// build on a scratch database with made-up values (it registers an owner, provisions a lab and writes to SCRATCH_DB, so it
// refuses any other host):
//   PW_BASE=http://localhost:5360 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-veritacheck-names-workbooks-ui.mjs
// A combined study whose first column was saved in the older "nickname, model" form and whose second names a serial:
//   1. the study type picker, the results page (badge and User Specifications) and the dashboard use the one name;
//   2. the results page and the dashboard list both analyzers readable, "; " between them, never "Stat Alinity, Abbott ...";
//   3. Excel report downloads; each data sheet has a filter, usable on the protected sheet; About is first;
//   4. Load Demo Data: absent on a real lab's form, present on a practice lab's and the demo lab's (M2);
//   5. dark mode, no page errors.
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5360", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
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
const NAME = "Calibration Verification / Linearity + Correlation / Method Comparison";
const TITLE = `${NAME} (CLSI EP06 and EP09)`;
const section = async (name, fn) => { try { await fn(); } catch (e) { check(`${name}: ran to the end`, false, String(e?.message || e).split("\n")[0]); } };

const email = `vc-names3-${Date.now()}@example.test`;
const reg = await call("POST", "/api/auth/register", { email, password: ["Names", "three", "77!"].join("-"), name: "Made Up Director", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up Names Three Lab", plan: "hospital" })).labId;
scratch((d) => {
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email = ?").run(email);
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, clia_number = '99D9999993' WHERE id = ?").run(labId);
});
const A = "Stat Alinity, Abbott Alinity c", B = "Abbott Alinity c (S/N MU-AC10002)";
const rows = [[120, 119, 121], [130, 131, 136], [140, 140, 141]];
const study = await call("POST", `/api/labs/${labId}/studies`, {
  testName: "Sodium", instrument: `${A}, ${B}`, analyst: "MU", date: "2026-12-23", studyType: "cal_ver_correlation",
  cliaAllowableError: 4, teaIsPercentage: 0, teaUnit: "mmol/L", cliaAbsoluteFloor: null, cliaAbsoluteUnit: null, cliaPresetLabel: "Sodium (±4 mmol/L)",
  instruments: JSON.stringify([A, B]), dataPoints: JSON.stringify(rows.map(([e, a, b], i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [A]: a, [B]: b } }))),
  status: "fail", createdAt: new Date().toISOString(),
}, reg.token, labId);
if (!study?.id) throw new Error(`study not saved: ${JSON.stringify(study).slice(0, 300)}`);

const browser = await chromium.launch();
const pageErrors = [];
const open = async (opts = {}) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 950 }, colorScheme: opts.colorScheme || "light", acceptDownloads: true });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  await page.goto(`${BASE}/`);
  await page.evaluate(([tk, u]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); }, [reg.token, reg.user]);
  return page;
};
const page = await open();
await section("picker", async () => {
  await page.goto(`${BASE}/labs/${labId}/study/new`, { waitUntil: "networkidle" });
  await page.getByTestId("select-study-type").click();
  const opt = page.getByRole("option", { name: TITLE });
  check("1. the study type picker offers the one name", (await opt.count()) === 1, (await page.getByRole("option").allInnerTexts()).filter((t) => /Correlation/.test(t)).join(" | "));
  await page.screenshot({ path: path.join(OUT, "names3-1-picker.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
});
await section("results", async () => {
  await page.goto(`${BASE}/labs/${labId}/study/${study.id}/results`, { waitUntil: "networkidle" });
  await page.getByTestId("study-instruments-line").waitFor({ timeout: 20000 });
  const line = await page.getByTestId("study-instruments-line").innerText();
  check("2. results page header lists both analyzers readable, \"; \" between", line === "Stat Alinity (Abbott Alinity c); Abbott Alinity c (S/N MU-AC10002)", line);
  const text = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  check("1. results page names the study type the one way", text.includes(TITLE) && !text.includes("Calibration Verification + Correlation"), (text.match(/Calibration Verification[^.]{0,90}/) || [""])[0]);
  check("2. User Specifications lists both analyzers the same way", text.includes("Instruments / Methods Stat Alinity (Abbott Alinity c); Abbott Alinity c (S/N MU-AC10002)"), (text.match(/Instruments \/ Methods.{0,90}/) || [""])[0]);
  check("2. no list reads the older name as two analyzers", !text.includes("Stat Alinity, Abbott Alinity c, Abbott"));
  await page.screenshot({ path: path.join(OUT, "names3-2-results.png"), animations: "disabled" });
  const dl = page.waitForEvent("download", { timeout: 60000 });
  await page.getByRole("button", { name: /^Excel report$/ }).first().click();
  const xlsx = path.join(OUT, "names3-study.xlsx");
  await (await dl).saveAs(xlsx);
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(xlsx);
  check("3. Excel report: About first", wb.worksheets[0]?.name === "About", wb.worksheets.map((w) => w.name).join(","));
  for (const ws of wb.worksheets.filter((w) => w.name !== "About")) {
    check(`3. Excel report ${ws.name}: a filter, usable on the protected sheet`, !!ws.autoFilter && ws.sheetProtection?.sheet && ws.sheetProtection?.autoFilter === true, JSON.stringify({ af: ws.autoFilter, p: ws.sheetProtection?.autoFilter }));
  }
  check("2. Excel Summary lists both analyzers readable", JSON.stringify(wb.getWorksheet("Summary").getSheetValues()).includes("Stat Alinity (Abbott Alinity c); Abbott Alinity c (S/N MU-AC10002)"));
  check("1. Excel Summary names the study type the one way", JSON.stringify(wb.getWorksheet("Summary").getSheetValues()).includes(TITLE));
});
await section("dashboard", async () => {
  await page.goto(`${BASE}/labs/${labId}/dashboard`, { waitUntil: "networkidle" });
  await page.getByText("Sodium").first().waitFor({ timeout: 20000 });
  const text = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  check("1. dashboard names the study type the one way", text.includes(TITLE), (text.match(/Calibration Verification[^.]{0,90}/) || [""])[0]);
  check("2. dashboard lists both analyzers readable", text.includes("Stat Alinity (Abbott Alinity c); Abbott Alinity c (S/N MU-AC10002)"), (text.match(/Stat Alinity.{0,80}/) || [""])[0]);
  await page.screenshot({ path: path.join(OUT, "names3-3-dashboard.png"), animations: "disabled" });
});
// M2 (Michael 2026-12-23, option 1): the sample data button only in the public demo lab and a practice lab.
await section("sample data", async () => {
  const practiceId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up Practice Lab", plan: "hospital" })).labId;
  const demoId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up Demo Lab", plan: "hospital" })).labId;
  scratch((d) => {
    d.prepare("UPDATE labs SET has_completed_onboarding = 1, is_practice = 1 WHERE id = ?").run(practiceId);
    d.prepare("UPDATE labs SET has_completed_onboarding = 1, is_demo = 1 WHERE id = ?").run(demoId);
  });
  const shownOn = async (id, shot) => {
    const pg = await open();
    await pg.goto(`${BASE}/labs/${id}/study/new`, { waitUntil: "networkidle" });
    await pg.getByTestId("input-test-name").waitFor({ timeout: 20000 });
    await pg.getByRole("tab", { name: "Data Entry" }).click();
    await pg.waitForTimeout(800);
    const n = await pg.getByTestId("button-load-demo-data").count();
    const label = await pg.getByText("Demo Creatinine Data").count();
    await pg.screenshot({ path: path.join(OUT, shot), animations: "disabled" });
    return { n, label };
  };
  const real = await shownOn(labId, "names3-5-real-lab-no-sample-data.png");
  check("M2. a real lab's form has no Load Demo Data and no \"Demo Creatinine Data\"", real.n === 0 && real.label === 0, JSON.stringify(real));
  const practice = await shownOn(practiceId, "names3-6-practice-lab-sample-data.png");
  check("M2. a practice lab's form has Load Demo Data", practice.n === 1, JSON.stringify(practice));
  const demo = await shownOn(demoId, "names3-7-demo-lab-sample-data.png");
  check("M2. the demo lab's form has Load Demo Data", demo.n === 1, JSON.stringify(demo));
});
await section("dark", async () => {
  const dark = await open({ colorScheme: "dark" });
  await dark.goto(`${BASE}/labs/${labId}/study/${study.id}/results`, { waitUntil: "networkidle" });
  await dark.getByTestId("study-instruments-line").waitFor({ timeout: 20000 });
  await dark.screenshot({ path: path.join(OUT, "names3-4-results-dark.png"), animations: "disabled" });
});
check("4. no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
