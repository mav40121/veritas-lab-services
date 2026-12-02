// scripts/verify-run-schedules-assay-report-ui.mjs
//
// Browser receipt (Gate 3 step 8) for B14f: VeritaCheck run schedules on the study form, and one report for one assay. On a LOCAL
// production build with a scratch database and made-up people, lab and studies (it registers people and provisions a lab, so it
// refuses any other host):
//   S1. the study form, Precision: the Run schedule card starts at 5 days, 1 run a day, 2 levels, 5 replicates a run (25 per level);
//       3 days turns it amber (days, and 15 of 25 per level); the day-by-day table lists the rows; Print schedule (PDF) downloads
//   S2. Correlation / Method Comparison: 40 samples; 5 days lists samples 1 to 8 on day 1; 2 samples turns it red (Run Study needs 3)
//   S3. carryover has no card (it loads its own sequence)
//   A1. from My Studies, Assay Report: choose Glucose, its three studies across two analyzers are ticked; untick one; the PDF downloads
//       with the summary and only the chosen studies' reports
//   A2. the VeritaCheck tab bar reaches the same page
//   plus dark mode and a phone width (no sideways scroll). Screenshots and the downloaded PDFs go to OUT. Run (from the repo):
//   PW_BASE=http://localhost:5417 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-run-schedules-assay-report-ui.mjs
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5417", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";
const OUT = process.env.OUT || ".";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required: this check marks onboarding done directly in a scratch database.");
mkdirSync(OUT, { recursive: true });
const PW = ["Sched", "ui", "77!"].join("-");
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not JSON */ }
  return { s: r.status, j };
};
const scratch = (fn) => { const d = new Database(process.env.SCRATCH_DB); try { return fn(d); } finally { d.close(); } };
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `b14f-${name}.png`), fullPage: false, animations: "disabled" });
const pdfText = (file) => execFileSync("python", ["-E", "-c", "import sys, fitz\nsys.stdout.reconfigure(encoding='utf-8')\nprint(' '.join(p.get_text() for p in fitz.open(sys.argv[1])))", file]).toString("utf-8").replace(/\s+/g, " ");

// ── A made-up lab and studies ────────────────────────────────────────────────
const stamp = Date.now();
const email = `b14f-owner-${stamp}@example.test`;
const reg = (await call("POST", "/api/auth/register", { email, password: PW, name: "Made Up Director", hipaa_acknowledged: true })).j;
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up Schedule UI Lab", plan: "hospital" })).j.labId;
scratch((d) => {
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, lab_id = ? WHERE email = ?").run(labId, email);
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, is_demo = 0, clia_number = ? WHERE id = ?").run(`99D${String(stamp).slice(-7)}`, labId);
  d.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = (SELECT id FROM users WHERE email = ?)").run(email);
});
const token = (await call("POST", "/api/auth/login", { email, password: PW })).j.token;
const L = `/api/labs/${labId}`;
const now = new Date().toISOString();
const calVer = (testName, an, date, pairs) => ({
  testName, instrument: an, analyst: "Made Up", date, studyType: "cal_ver", instruments: JSON.stringify([an]), cliaAllowableError: 0.1, teaIsPercentage: 1, teaUnit: "%", cliaPresetLabel: "Lab-defined",
  dataPoints: JSON.stringify(pairs.map(([e, v], i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [an]: v } }))), status: "pass", createdAt: now,
});
const corr = (testName, a, b, date) => ({
  testName, instrument: `${a}, ${b}`, analyst: "Made Up", date, studyType: "method_comparison", instruments: JSON.stringify([a, b]), cliaAllowableError: 0.1, teaIsPercentage: 1, teaUnit: "%", cliaPresetLabel: "Lab-defined",
  dataPoints: JSON.stringify([[70, 71], [95, 94], [130, 132], [180, 178], [250, 252], [320, 318]].map(([x, y], i) => ({ level: i + 1, expectedValue: null, instrumentValues: { [a]: x, [b]: y } }))), status: "pass", createdAt: now,
});
const ids = [];
for (const body of [calVer("Glucose", "Analyzer One", "2026-11-02", [[50, 51], [150, 149], [400, 404]]), calVer("Glucose", "Analyzer Two", "2026-11-10", [[50, 62], [150, 175], [400, 470]]),
  corr("Glucose", "Analyzer One", "Analyzer Two", "2026-11-20"), calVer("Sodium", "Analyzer One", "2026-11-03", [[120, 121], [140, 140], [160, 161]])]) {
  ids.push(Number((await call("POST", `${L}/studies`, body, token)).j.id));
}
check("setup: a made-up lab with three Glucose studies on two analyzers and one Sodium study", !!labId && ids.every((n) => n > 0), JSON.stringify(ids));
const me = (await call("GET", "/api/auth/me", undefined, token)).j;

let browser;
try { browser = await chromium.launch(); } catch (e) { console.log(`INFO  bundled Chromium didn't start (${String(e.message || e).split("\n")[0]}); using channel chrome`); browser = await chromium.launch({ channel: "chrome" }); }
const errors = [];
const open = async (opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 950 }, colorScheme: opts.colorScheme || "light", acceptDownloads: true });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${BASE}/`);
  await page.evaluate(([tk, usr, scheme, lab]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(usr)); localStorage.setItem(`onboarding_dismissed_${usr.id}`, "1"); localStorage.setItem("theme", scheme); localStorage.setItem("veritas_active_lab_id", String(lab)); }, [token, me.user ?? me, opts.colorScheme || "light", labId]);
  return page;
};
const noSideways = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const pickType = async (page, name) => { await page.getByTestId("select-study-type").click(); await page.getByRole("option", { name }).click(); };
const setField = async (page, field, value) => { const f = page.getByTestId(`schedule-${field}`); await f.fill(String(value)); await f.press("Tab"); };

try {
  // S1. Precision
  const p = await open();
  await p.goto(`${BASE}/labs/${labId}/study/new`, { waitUntil: "networkidle" });
  await p.getByTestId("input-test-name").fill("Glucose");
  await pickType(p, /^Precision Verification/);
  const panel = p.getByTestId("run-schedule-panel");
  await panel.waitFor({ timeout: 20000 });
  const summary = p.getByTestId("schedule-summary");
  check("S1. precision starts at the package's design: 5 days, 1 run a day, 2 levels, 5 replicates a run", (await summary.innerText()) === "5 days, 1 run a day, 2 levels, 5 replicates a run: 25 replicates per level, 50 in all.", await summary.innerText());
  check("S1. no warning at the recommendation, and the source is named", (await p.getByTestId("schedule-warnings").count()) === 0 && /Instrument Verification package, Precision: "5 days x 5 replicates at two or more concentrations"/.test(await panel.innerText()));
  await setField(p, "days", 3);
  await summary.filter({ hasText: "3 days" }).waitFor({ timeout: 10000 });
  const warn = await p.getByTestId("schedule-warnings").innerText();
  check("S1. 3 days recalculates (15 per level) and warns amber on the days and the replicates per level", /3 days, 1 run a day, 2 levels, 5 replicates a run: 15 replicates per level, 30 in all\./.test(await summary.innerText())
    && /3 days is fewer than the 5 days the product recommends/.test(warn) && /15 replicates per level is fewer than the 25/.test(warn) && (await p.getByTestId("schedule-warning-recommended").count()) === 2, warn);
  await p.getByTestId("schedule-toggle").click();
  const table = p.getByTestId("schedule-table");
  await table.waitFor();
  check("S1. the day-by-day table lists 6 rows: days 1 to 3, run 1, levels 1 and 2, 5 replicates each", (await table.locator("tbody tr").count()) === 6 && /3\s+1\s+Level 2\s+5/.test(await table.innerText()), await table.innerText());
  await panel.scrollIntoViewIfNeeded();
  await shot(p, "schedule-precision-light-1280");
  const [dl] = await Promise.all([p.waitForEvent("download", { timeout: 60000 }), p.getByTestId("schedule-print").click()]);
  const schedPdf = path.join(OUT, dl.suggestedFilename());
  await dl.saveAs(schedPdf);
  const st = pdfText(schedPdf);
  check("S1. Print schedule (PDF) downloads the same schedule, warnings included", /^VeritaCheck_Run_Schedule_Precision_Verification_Simple_mode_Glucose_\d{4}-\d{2}-\d{2}\.pdf$/.test(dl.suggestedFilename())
    && st.includes("3 days, 1 run a day, 2 levels, 5 replicates a run: 15 replicates per level, 30 in all.") && st.includes("3 days is fewer than the 5 days the product recommends") && st.includes("Made-up Schedule UI Lab"), `${dl.suggestedFilename()} ${st.slice(0, 300)}`);
  await p.getByTestId("schedule-reset").click();
  await summary.filter({ hasText: "5 days" }).waitFor({ timeout: 10000 });
  check("S1. Back to the recommended puts it back", (await summary.innerText()).startsWith("5 days, 1 run a day, 2 levels"));

  // S2. Correlation / Method Comparison
  await pickType(p, /^Method Comparison/);
  await summary.filter({ hasText: "40 samples" }).waitFor({ timeout: 10000 });
  check("S2. method comparison starts at the package's about 40 samples", (await summary.innerText()) === "1 day, 1 run a day: 40 samples in all.");
  await setField(p, "days", 5);
  await summary.filter({ hasText: "5 days" }).waitFor({ timeout: 10000 });
  if (!(await p.getByTestId("schedule-table").count())) await p.getByTestId("schedule-toggle").click();
  const t2 = await p.getByTestId("schedule-table").innerText();
  check("S2. 5 days: 8 samples a day, samples 1 to 8 on day 1 and 33 to 40 on day 5", /1\s+1\s+Samples 1 to 8\s+8/.test(t2) && /5\s+1\s+Samples 33 to 40\s+8/.test(t2), t2);
  await setField(p, "total", 2);
  await p.getByTestId("schedule-warning-run_study").waitFor({ timeout: 10000 });
  check("S2. 2 samples warns red: Run Study needs 3", /2 samples is too few to run the study: Run Study needs 3\./.test(await p.getByTestId("schedule-warning-run_study").innerText()));
  await panel.scrollIntoViewIfNeeded();
  await shot(p, "schedule-method-comparison-red-light-1280");

  // S3. Carryover
  await pickType(p, /^Carryover Verification/);
  await p.waitForTimeout(300);
  check("S3. carryover shows no schedule card (it loads its own sequence)", (await p.getByTestId("run-schedule-panel").count()) === 0);

  // Dark, phone width
  const dk = await open({ colorScheme: "dark", viewport: { width: 390, height: 844 } });
  await dk.goto(`${BASE}/labs/${labId}/study/new`, { waitUntil: "networkidle" });
  await pickType(dk, /^Precision Verification/);
  await dk.getByTestId("run-schedule-panel").waitFor({ timeout: 20000 });
  await setField(dk, "days", 3);
  await dk.getByTestId("schedule-toggle").click();
  await dk.getByTestId("run-schedule-panel").scrollIntoViewIfNeeded();
  check("S4. dark mode at a phone width: no sideways scroll", await dk.evaluate(() => document.documentElement.classList.contains("dark")) && await noSideways(dk));
  await shot(dk, "schedule-precision-dark-390");
  const dkDesk = await open({ colorScheme: "dark" });
  await dkDesk.goto(`${BASE}/labs/${labId}/study/new`, { waitUntil: "networkidle" });
  await pickType(dkDesk, /^Precision Verification/);
  await dkDesk.getByTestId("run-schedule-panel").waitFor({ timeout: 20000 });
  await setField(dkDesk, "days", 3);
  await dkDesk.getByTestId("schedule-toggle").click();
  await dkDesk.getByTestId("run-schedule-panel").scrollIntoViewIfNeeded();
  await shot(dkDesk, "schedule-precision-dark-1280");

  // A1. Assay report from My Studies
  const a = await open();
  await a.goto(`${BASE}/labs/${labId}/dashboard`, { waitUntil: "networkidle" });
  await a.getByTestId("button-assay-report").click();
  await a.getByTestId("assay-analyte").waitFor({ timeout: 20000 });
  check("A1. reached from My Studies", a.url().endsWith(`/labs/${labId}/veritacheck/assay-report`), a.url());
  await a.getByTestId("assay-analyte").click();
  await a.getByRole("option", { name: /^Glucose \(3 studies, 2 instruments\)/ }).click();
  await a.getByTestId("assay-studies-table").waitFor({ timeout: 20000 });
  const rows = a.getByTestId("assay-studies-table").locator("tbody tr");
  check("A1. Glucose's three studies across two analyzers, all ticked; Sodium not listed", (await rows.count()) === 3 && /3 of 3 studies chosen, 2 instruments/.test(await a.getByTestId("assay-chosen-count").innerText())
    && !/Sodium/.test(await a.getByTestId("assay-studies-table").innerText()), await a.getByTestId("assay-chosen-count").innerText());
  check("A1. each row: type, test, instrument, date, result, signed", /Calibration Verification \/ Linearity\s+Glucose\s+Analyzer Two\s+11\/10\/2026\s+FAIL\s+Not signed/.test(await a.getByTestId("assay-studies-table").innerText()), await a.getByTestId("assay-studies-table").innerText());
  await a.getByTestId(`assay-pick-${ids[1]}`).click();
  await a.getByTestId("assay-chosen-count").filter({ hasText: "2 of 3" }).waitFor({ timeout: 10000 });
  await shot(a, "assay-report-light-1280");
  const [dl2] = await Promise.all([a.waitForEvent("download", { timeout: 120000 }), a.getByTestId("assay-download").click()]);
  const arPdf = path.join(OUT, dl2.suggestedFilename());
  await dl2.saveAs(arPdf);
  const at = pdfText(arPdf);
  check("A1. the PDF: the summary for the two chosen studies, then their reports; the unticked FAIL study isn't in it", /^VeritaCheck_Assay_Report_Glucose_\d{4}-\d{2}-\d{2}\.pdf$/.test(dl2.suggestedFilename())
    && at.includes("Assay report: Glucose") && at.includes("2 studies") && !at.includes("11/10/2026") && (at.match(/LABORATORY DIRECTOR OR DESIGNEE REVIEW/g) || []).length === 2, `${dl2.suggestedFilename()} ${at.slice(0, 300)}`);

  // A2. The VeritaCheck tab bar
  const t = await open();
  await t.goto(`${BASE}/labs/${labId}/veritacheck`, { waitUntil: "networkidle" });
  await t.getByTestId("tab-assay-report").click();
  await t.getByTestId("assay-analyte").waitFor({ timeout: 20000 });
  check("A2. the VeritaCheck tab bar reaches the assay report", t.url().endsWith("/veritacheck/assay-report"));

  // Dark and phone
  const ad = await open({ colorScheme: "dark", viewport: { width: 390, height: 844 } });
  await ad.goto(`${BASE}/labs/${labId}/veritacheck/assay-report`, { waitUntil: "networkidle" });
  await ad.getByTestId("assay-analyte").click();
  await ad.getByRole("option", { name: /^Glucose/ }).click();
  await ad.getByTestId("assay-studies-cards").waitFor({ timeout: 20000 });
  check("A3. dark mode at a phone width: one card per study and no sideways scroll", await ad.evaluate(() => document.documentElement.classList.contains("dark")) && await noSideways(ad)
    && (await ad.getByTestId("assay-studies-cards").locator("label").count()) === 3);
  await shot(ad, "assay-report-dark-390");
  const adDesk = await open({ colorScheme: "dark" });
  await adDesk.goto(`${BASE}/labs/${labId}/veritacheck/assay-report`, { waitUntil: "networkidle" });
  await adDesk.getByTestId("assay-analyte").click();
  await adDesk.getByRole("option", { name: /^Glucose/ }).click();
  await adDesk.getByTestId("assay-studies-table").waitFor({ timeout: 20000 });
  await shot(adDesk, "assay-report-dark-1280");
  check("no page errors", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
