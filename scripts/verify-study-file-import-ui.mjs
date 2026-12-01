// scripts/verify-study-file-import-ui.mjs
// Browser receipt for B14c (2026-12-01): VeritaCheck file import for every study type. Run against a LOCAL production build on a
// scratch database with made-up values (it registers an owner, provisions a lab and writes to SCRATCH_DB, so it refuses any other host):
//   PW_BASE=http://localhost:5763 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-study-file-import-ui.mjs
// In a real browser, on a reference range verification (a type that had no file import before; its button read "coming soon"):
//   1. the dialog offers the type's CSV and Excel templates; the CSV has the form's columns and a marked example row
//   2. a filled template with two bad rows and a patient-looking id: the columns map themselves; the preview shows rows read,
//      rows to import, the rows left out with their row numbers and reasons, the form's minimum against the file, and the
//      warning; light screenshot
//   3. Import fills the form (nothing saved yet); Run Study saves it, the study records the file, and the PDF prints the line
//      with the director's review block still on page 1
//   4. a second file in dark mode: the laboratory's columns come back on their own; dark screenshot; a phone has no sideways scroll
//   5. heparin range (a form that keeps its own entries) imports through the same dialog
//   7. calibration verification + correlation with three analyzers: the template has a column for each, a comma decimal is
//      left out with its reason, Import fills every analyzer and keeps the level label; light and dark screenshots
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const ExcelJS = require("exceljs");
const BASE = process.env.PW_BASE || "http://localhost:5763", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required.");
fs.mkdirSync(OUT, { recursive: true });
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const call = async (method, p, body, token, labId) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(labId ? { "X-Active-Lab-Id": String(labId) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not JSON */ }
  return j;
};
const scratch = (fn) => { const d = new Database(process.env.SCRATCH_DB); try { return fn(d); } finally { d.close(); } };
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true, animations: "disabled" });
const pdfText = (file) => execFileSync("python", ["-E", "-c", "import sys, fitz\nsys.stdout.reconfigure(encoding='utf-8')\nprint('\\f'.join(p.get_text() for p in fitz.open(sys.argv[1])))", file]).toString("utf-8").split("\f").map((t) => t.replace(/\s+/g, " "));

// ── A made-up lab ─────────────────────────────────────────────────────────────
const email = `study-import-ui-${Date.now()}@example.test`;
const reg = await call("POST", "/api/auth/register", { email, password: ["Import", "every", "type!"].join("-"), name: "Made Up Director", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up Import Lab", plan: "hospital" })).labId;
scratch((d) => {
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email = ?").run(email);
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, clia_number = '99D9999140' WHERE id = ?").run(labId);
});
check("0. a made-up lab", !!labId && !!reg.token);

const browser = await chromium.launch();
const pageErrors = [];
const open = async (opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 950 }, colorScheme: opts.colorScheme || "light", acceptDownloads: true });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  await page.goto(`${BASE}/`);
  await page.evaluate(([tk, u]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); }, [reg.token, reg.user]);
  return page;
};
const section = async (name, fn) => { try { await fn(); } catch (e) { check(`${name}: ran to the end`, false, String(e?.message || e).split("\n")[0]); } };
const newStudy = async (page, studyType, testName) => {
  await page.goto(`${BASE}/labs/${labId}/study/new?studyType=${studyType}`, { waitUntil: "networkidle" });
  await page.getByTestId("input-test-name").fill(testName);
  await page.getByRole("tab", { name: "Data Entry" }).click();
};
const csvOf = (rows) => rows.map((r) => r.map((c) => { const s = String(c ?? ""); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(",")).join("\r\n") + "\r\n";
const VALUES = [138, 141, 139, 142, 140, 137, 143, 139, 140, 141, 136, 144, 139, 140, 142, 138, 141, 139, 140, 143, 137, 141];

// ── 1 to 3. Reference range verification, light ─────────────────────────────
await section("1-3", async () => {
  const page = await open();
  await newStudy(page, "ref_interval", "Made-up Sodium");
  await page.getByPlaceholder("e.g. 135").fill("135");
  await page.getByPlaceholder("e.g. 145").fill("145");
  await page.getByTestId("button-study-import").click();
  await page.getByTestId("study-import-dialog").waitFor();
  const [csvDl] = await Promise.all([page.waitForEvent("download"), page.getByTestId("import-template-csv").click()]);
  const csvPath = path.join(OUT, "template-ref-interval.csv");
  await csvDl.saveAs(csvPath);
  const tpl = fs.readFileSync(csvPath, "utf8").replace(/^﻿/, "").split(/\r?\n/);
  check("1a. the CSV template: one heading row with the form's columns", tpl[0] === "Specimen ID,Value", tpl[0]);
  check("1b. ... and an example row marked as one", /^S001,140,Example row: replace it with your own results or delete it\.$/.test(tpl[1]), tpl[1]);
  const [xDl] = await Promise.all([page.waitForEvent("download"), page.getByTestId("import-template-xlsx").click()]);
  const xPath = path.join(OUT, "template-ref-interval.xlsx");
  await xDl.saveAs(xPath);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(xPath);
  const ws = wb.worksheets[0];
  check("1c. the Excel template: Data sheet first, teal headings, the example row marked, and a How to use sheet", ws.name === "Data" && ws.getRow(1).values.slice(1).join("|") === "Specimen ID|Value"
    && ws.getCell("A1").fill?.fgColor?.argb === "FF01696F" && /^Example row/.test(String(ws.getCell("C2").value)) && wb.worksheets[1]?.name === "How to use");

  // A filled template: the example row left in, two bad rows, a patient-looking id.
  const rows = [tpl[0].split(","), ["S001", 140, "Example row: replace it with your own results or delete it."], ...VALUES.map((v, i) => [`S${String(i + 1).padStart(3, "0")}`, v])];
  rows.splice(5, 0, ["S0X1", "1,5"]);
  rows.splice(9, 0, ["S0X2", "139 mmol/L"]);
  rows[12][0] = "MRN 4455667";
  const filled = path.join(OUT, "made-up-sodium-results.csv");
  fs.writeFileSync(filled, csvOf(rows));
  await page.getByTestId("study-import-file").setInputFiles(filled);
  await page.getByTestId("import-map-specimen").waitFor();
  check("2a. the columns map themselves", (await page.getByTestId("import-map-specimen").innerText()).includes("Specimen ID") && (await page.getByTestId("import-map-value").innerText()).includes("Value"));
  await page.getByTestId("import-next-preview").click();
  await page.getByTestId("import-preview").waitFor();
  const text = await page.getByTestId("import-preview").innerText();
  check("2b. rows read, rows to import, rows left out", /24 rows read/.test(text) && /22 to import/.test(text) && /2 left out/.test(text), text.slice(0, 300));
  check("2c. each left-out row with its number and reason", /Row 6: Result value "1,5" uses a comma as the decimal mark; write it with a point \(1\.5\)\./.test(text) && /Row 10: Result value "139 mmol\/L" has units or text after the number/.test(text), text);
  check("2d. the form's minimum against the file", /This file gives 22 specimens; the form needs at least 20 specimens before Run Study\./.test(text));
  check("2e. the example row is left out and said so", /Row 2: the template's example row, left out\./.test(text));
  check("2f. the patient-looking id warns (and is not blocked)", /Row 13, Specimen ID: looks like a medical record number/.test(text));
  await shot(page, "study-import-preview-light");
  await page.getByTestId("import-confirm").click();
  await page.getByTestId("study-import-dialog").waitFor({ state: "detached" });
  const before = scratch((d) => d.prepare("SELECT COUNT(*) n FROM studies WHERE lab_id = ?").get(labId).n);
  const firstId = await page.locator("tbody input").first().inputValue();
  check("3a. Import fills the form (first specimen S001) and saves nothing", firstId === "S001" && before === 0, `${firstId} ${before}`);
  await page.getByTestId("button-submit-study").click();
  await page.waitForURL(/\/study\/\d+\/results/, { timeout: 30000 });
  const row = scratch((d) => d.prepare("SELECT id, file_imports, data_points, status FROM studies WHERE lab_id = ? ORDER BY id DESC LIMIT 1").get(labId));
  const rec = JSON.parse(row.file_imports || "[]");
  check("3b. Run Study saved the study with the file's record and who imported it", rec.length === 1 && rec[0].fileName === "made-up-sodium-results.csv" && rec[0].rowsRead === 24 && rec[0].rowsImported === 22 && rec[0].importedByName === "Made Up Director", row.file_imports);
  check("3c. the saved values are the file's (22 specimens, the MRN-looking id kept as typed would keep it)", JSON.parse(row.data_points).specimens.length === 22);
  const [pdfDl] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.locator('[data-testid^="button-download-pdf"]').first().click()]);
  const pdfPath = path.join(OUT, "study-import-ref-interval.pdf");
  await pdfDl.saveAs(pdfPath);
  const pages = pdfText(pdfPath);
  const all = pages.join(" ");
  check("3d. the PDF prints the import line", all.includes(`Imported from file "made-up-sodium-results.csv" (Reference range verification: 22 rows imported, 2 left out of 24 read) by Made Up Director on ${rec[0].importedOn}.`), all.slice(-600));
  check("3e. ... and the director's review block is still on page 1", /LABORATORY DIRECTOR OR DESIGNEE/.test(pages[0]), pages[0].slice(0, 300));
});

// ── 4. A second file in dark mode: the lab's columns come back ───────────────
await section("4", async () => {
  const page = await open({ colorScheme: "dark" });
  await newStudy(page, "ref_interval", "Made-up Sodium 2");
  await page.getByTestId("button-study-import").click();
  const other = path.join(OUT, "made-up-lis-export.csv");
  fs.writeFileSync(other, csvOf([["Specimen ID", "Value", "Run Date"], ...VALUES.slice(0, 18).map((v, i) => [`A${i + 1}`, v, "2026-11-30"])]));
  await page.getByTestId("study-import-file").setInputFiles(other);
  await page.getByTestId("import-map-specimen").waitFor();
  check("4a. the laboratory's columns from last time are filled in, and said so", await page.getByTestId("import-remembered").isVisible());
  await page.getByTestId("import-next-preview").click();
  await page.getByTestId("import-preview").waitFor();
  check("4b. fewer than the minimum is shown, not blocked", /This file gives 18 specimens; the form needs at least 20 specimens/.test(await page.getByTestId("import-minimum").innerText()) && await page.getByTestId("import-confirm").isEnabled());
  await shot(page, "study-import-preview-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  const sideways = await page.evaluate(() => {
    const d = document.querySelector('[data-testid="study-import-dialog"]');
    return { page: document.documentElement.scrollWidth > window.innerWidth + 1, dialog: d ? d.getBoundingClientRect().right > window.innerWidth + 1 : true };
  });
  check("4c. a phone: no sideways scroll, the dialog fits", !sideways.page && !sideways.dialog, JSON.stringify(sideways));
  await shot(page, "study-import-preview-phone-dark");
});

// ── 5. Heparin range: a form that keeps its own entries ───────────────────────
await section("5", async () => {
  const page = await open();
  await newStudy(page, "heparin_range", "Made-up aPTT");
  await page.getByTestId("button-study-import").click();
  const hep = path.join(OUT, "made-up-heparin.csv");
  fs.writeFileSync(hep, csvOf([["Patient Code (de-identified)", "Anti-Xa (IU/mL)", "aPTT (sec)", "INR", "Plasma"], ...Array.from({ length: 21 }, (_, i) => [`P${String((i % 11) + 1).padStart(2, "0")}`, (0.1 + i * 0.04).toFixed(2), (40 + i * 4.1).toFixed(1), "1.1", i % 3 ? "Fresh" : "Frozen"])]));
  await page.getByTestId("study-import-file").setInputFiles(hep);
  await page.getByTestId("import-next-preview").click();
  await page.getByTestId("import-confirm-replace").click();
  await page.getByTestId("import-confirm").click();
  await page.getByTestId("study-import-dialog").waitFor({ state: "detached" });
  const values = await page.getByTestId("heparin-range-form").locator("input").evaluateAll((els) => els.map((e) => e.value));
  check("5a. the heparin form holds the file's samples", values.filter((v) => v === "P01").length === 2 && values.includes("0.10") === false && values.includes("0.1") && values.includes("40"), values.slice(0, 30).join("|"));
  await page.waitForTimeout(500);
  const kept = scratch((d) => d.prepare("SELECT mapping_json FROM veritacheck_import_mappings WHERE lab_id = ? AND import_kind = 'heparin_range'").get(labId));
  check("5b. the lab's heparin columns are remembered", !!kept && JSON.parse(kept.mapping_json).patientCode === "Patient Code (de-identified)", JSON.stringify(kept));
});

// ── 7. Calibration verification + correlation, three analyzers (owner's call, 2026-12-01) ─────────────────────────
const CVC = ["Made-up Analyzer A", "Made-up Analyzer B"];
const cvcPreview = async (page) => {
  await page.goto(`${BASE}/labs/${labId}/study/new?studyType=cal_ver_correlation&instrument1=${encodeURIComponent(CVC[0])}&instrument2=${encodeURIComponent(CVC[1])}`, { waitUntil: "networkidle" });
  await page.getByTestId("input-test-name").fill("Made-up Glucose cal ver");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("tab", { name: "Data Entry" }).click();
  await page.getByTestId("button-study-import").click();
  await page.getByTestId("study-import-dialog").waitFor();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByTestId("import-template-csv").click()]);
  const tplPath = path.join(OUT, "template-cal-ver-correlation.csv");
  await dl.saveAs(tplPath);
  const head = fs.readFileSync(tplPath, "utf8").replace(/^﻿/, "").split(/\r?\n/)[0];
  const file = path.join(OUT, "made-up-calver-correlation.csv");
  fs.writeFileSync(file, csvOf([head.split(","),
    ["Cal 1", 5, 5.2, "<5", 4.9], ["Cal 2", 50, 51.1, 49.6, 50.4], ["Cal 3", 150, 148.9, "151,2", 150.8], ["Cal 4", 300, 303.5, 297.7, 301.2], ["Cal 5", 450, 446.2, 455.1, 452.3], ["Cal 6", 500, 498.8, 503.1, 499.6]]));
  await page.getByTestId("study-import-file").setInputFiles(file);
  await page.getByTestId("import-next-preview").click();
  await page.getByTestId("import-preview").waitFor();
  return { head, text: await page.getByTestId("import-preview").innerText() };
};
await section("7", async () => {
  const page = await open();
  const { head, text } = await cvcPreview(page);
  check("7a. the cal ver + correlation template has a column for each of the three analyzers", head === "Level,Assigned Value,Made-up Analyzer A,Made-up Analyzer B,Instrument 3", head);
  check("7b. preview: 6 read, 5 to import, the comma decimal left out with its reason", /6 rows read/.test(text) && /5 to import/.test(text) && /Row 4: Made-up Analyzer B result "151,2" uses a comma as the decimal mark/.test(text), text.slice(0, 400));
  const fits = await page.evaluate(() => {
    const d = document.querySelector('[data-testid="study-import-dialog"]').getBoundingClientRect();
    return ["import-preview", "import-left-out", "import-confirm"].every((id) => { const r = document.querySelector(`[data-testid="${id}"]`).getBoundingClientRect(); return r.right <= d.right + 1 && r.left >= d.left - 1; });
  });
  check("7b2. a five-column preview stays inside the dialog (its table scrolls sideways; the reasons and Import button show)", fits);
  await shot(page, "study-import-cvc-preview-light");
  await page.getByTestId("import-confirm").click();
  await page.getByTestId("study-import-dialog").waitFor({ state: "detached" });
  const cells = [await page.getByTestId("input-dp-expected-0").inputValue()];
  for (const c of [1, 2, 3]) cells.push(await page.getByTestId(`input-dp-value-0-${c}`).inputValue());
  const label = await page.getByTestId("input-level-label-0").inputValue();
  check("7c. Import fills every analyzer and keeps the level label (Cal 1: 5, 5.2, <5, 4.9)", label === "Cal 1" && cells.join("|") === "5|5.2|<5|4.9", `${label} ${cells.join("|")}`);
  await shot(page, "study-import-cvc-filled-light");
});
await section("7-dark", async () => {
  const page = await open({ colorScheme: "dark" });
  const { text } = await cvcPreview(page);
  check("7d. the same preview in dark mode", /5 to import/.test(text));
  await shot(page, "study-import-cvc-preview-dark");
});

await browser.close();
check("6. no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
