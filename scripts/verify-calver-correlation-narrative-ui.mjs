// scripts/verify-calver-correlation-narrative-ui.mjs
// Gate 3 receipt for the Calibration Verification + Correlation narratives (2026-12-23 walk of the combined study). Run against a
// LOCAL production build on a scratch database with made-up values (it registers an owner, provisions a lab and writes to
// SCRATCH_DB, so it refuses any other host):
//   PW_BASE=http://localhost:5356 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-calver-correlation-narrative-ui.mjs
// A Sodium (±4 mmol/L) study where the second analyzer is 6 mmol/L off at 130:
//   1. the results screen's narrative names the criterion, the calibration verification limits' paragraphs (42 CFR
//      §493.1255(b)(2) and §493.1253(b)(3), never 493.1255(b)(3), which is how often), §493.1281(a), the failing analyzer, the
//      material and the closing line, as page 1 of the PDF does (it said "within the adopted acceptance criterion" and no more);
//   2. Download PDF still downloads a PDF; dark mode; no page errors.
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5356", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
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

const email = `cvc-narr-${Date.now()}@example.test`;
const reg = await call("POST", "/api/auth/register", { email, password: ["Cvc", "narr", "77!"].join("-"), name: "Made Up Director", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up Narrative Lab", plan: "hospital" })).labId;
scratch((d) => {
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email = ?").run(email);
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, clia_number = '99D9999998' WHERE id = ?").run(labId);
});
const A = "Abbott Alinity c (S/N MU-AC10001)", B = "Abbott Alinity c (S/N MU-AC10002)";
const rows = [[120, 119, 121], [130, 131, 136], [140, 140, 141]];
const study = await call("POST", `/api/labs/${labId}/studies`, {
  testName: "Sodium", instrument: A, analyst: "MU", date: "2026-12-23", studyType: "cal_ver_correlation",
  cliaAllowableError: 4, teaIsPercentage: 0, teaUnit: "mmol/L", cliaAbsoluteFloor: null, cliaAbsoluteUnit: null, cliaPresetLabel: "Sodium (±4 mmol/L)",
  instruments: JSON.stringify([A, B]), dataPoints: JSON.stringify(rows.map(([e, a, b], i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [A]: a, [B]: b } }))),
  status: "pass", createdAt: new Date().toISOString(),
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
  await page.goto(`${BASE}/labs/${labId}/study/${study.id}/results`, { waitUntil: "networkidle" });
  await page.getByText("STUDY NARRATIVE SUMMARY", { exact: false }).first().waitFor({ timeout: 20000 });
  return page;
};
const page = await open();
const box = page.getByText("STUDY NARRATIVE SUMMARY", { exact: false }).first().locator("xpath=ancestor::div[1]/..");
const narrative = (await box.innerText()).replace(/\s+/g, " ");
await box.scrollIntoViewIfNeeded();
await page.screenshot({ path: path.join(OUT, "cvc-narrative-1-screen.png"), animations: "disabled" });
for (const [what, phrase] of [
  ["the criterion and its standing", "adopted acceptance criterion (CLIA TEa) of ±4 mmol/L per 42 CFR §493.931"],
  ["the calibration verification limits' paragraphs", "(42 CFR §493.1255(b)(2) and §493.1253(b)(3))"],
  ["the correlation paragraph", "(42 CFR §493.1281(a))"],
  ["the failing analyzer (calibration)", `One or more levels did not satisfy this criterion (${B})`],
  ["the failing analyzer (correlation)", `One or more samples did not satisfy this criterion (${B})`],
  ["the material", "not patient specimens"],
  ["the closing line", "Final approval and clinical determination must be made by the laboratory director or designee."],
]) check(`1. screen narrative: ${what}`, narrative.includes(phrase), narrative.slice(0, 600));
check("1. never 493.1255(b)(3) as the limits", !narrative.includes("§493.1255(b)(3))"));
const dl = page.waitForEvent("download", { timeout: 60000 });
await page.getByTestId("button-download-pdf").first().click();
const d = await dl;
const pdfPath = path.join(OUT, "cvc-narrative-study.pdf");
await d.saveAs(pdfPath);
const head = fs.readFileSync(pdfPath).subarray(0, 5).toString();
check("2. Download PDF downloads a PDF", head === "%PDF-", head);
const dark = await open({ colorScheme: "dark" });
await dark.getByText("STUDY NARRATIVE SUMMARY", { exact: false }).first().scrollIntoViewIfNeeded();
await dark.screenshot({ path: path.join(OUT, "cvc-narrative-2-dark.png"), animations: "disabled" });
check("2. no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
