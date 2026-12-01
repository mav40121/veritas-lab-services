// scripts/verify-study-exports-ui.mjs
// Browser receipt for B14d (2026-12-01): a VeritaCheck study's Excel report, Word report and the change history on its
// PDF. Run against a LOCAL production build on a scratch database with made-up values (it registers an owner,
// provisions a lab and writes to SCRATCH_DB, so it refuses any other host):
//   PW_BASE=http://localhost:5231 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-study-exports-ui.mjs
// In a real browser:
//   1. the results page shows Excel report and Word report beside Export CSV and Download PDF; light and dark
//   2. Excel report downloads a workbook named with the study id and export time: About first, Summary, Data and
//      Calculations, live formulas on Calculations, the lab's name and CLIA on About
//   3. Word report downloads a .docx headed "Exported copy. The signed record is the PDF in VeritaCheck."
//   4. after a deviation and the director's signature, Download PDF prints the change history on its last pages, after
//      the review block, which stays on page 1
//   5. the sensitivity and heparin results pages (their own headers) have both buttons
//   6. a phone: the results header wraps with no sideways scroll
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const ExcelJS = require("exceljs");
const JSZip = require("jszip");
const BASE = process.env.PW_BASE || "http://localhost:5231", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required.");
fs.mkdirSync(OUT, { recursive: true });
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const call = async (method, p, body, token, labId) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(labId ? { "X-Active-Lab-Id": String(labId) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not JSON */ }
  return Object.assign(j, { _status: r.status });
};
const scratch = (fn) => { const d = new Database(process.env.SCRATCH_DB); try { return fn(d); } finally { d.close(); } };
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: false, animations: "disabled" });
const pdfText = (file) => execFileSync("python", ["-E", "-c", "import sys, fitz\nsys.stdout.reconfigure(encoding='utf-8')\nprint('\\f'.join(p.get_text() for p in fitz.open(sys.argv[1])))", file]).toString("utf-8").split("\f").map((t) => t.replace(/\s+/g, " "));

// ── A made-up lab ─────────────────────────────────────────────────────────────
const PW = ["Expo", "rts", "14d!"].join("-");
const email = `b14d-ui-${Date.now()}@example.test`;
const reg = await call("POST", "/api/auth/register", { email, password: PW, name: "Made Up Director", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up Export Lab", plan: "hospital" })).labId;
const CLIA = `99D${String(Date.now()).slice(-7)}`;
scratch((d) => {
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email = ?").run(email);
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, clia_number = ?, medical_director_email = ?, medical_director_name = 'Made Up Director' WHERE id = ?").run(CLIA, email, labId);
});
const A = "Made-up Analyzer A", B = "Made-up Analyzer B";
const base = { analyst: "Made Up", date: "2026-11-30", status: "pass", createdAt: new Date().toISOString(), cliaPresetLabel: "Lab-defined", teaIsPercentage: 1, teaUnit: "%" };
const calVer = await call("POST", `/api/labs/${labId}/studies`, { ...base, testName: "Made-up Creatinine", instrument: A, studyType: "cal_ver", cliaAllowableError: 0.1, cliaAbsoluteFloor: 0.2, cliaAbsoluteUnit: "mg/dL", instruments: JSON.stringify([A, B]),
  dataPoints: JSON.stringify([[0.5, 0.52, 0.49], [1.8, 1.84, 1.77], [4.2, 4.31, 4.12], [8.5, 8.62, 8.41], [13, 13.4, 12.8]].map(([e, a, b], i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [A]: a, [B]: b } }))) }, reg.token, labId);
const sens = await call("POST", `/api/labs/${labId}/studies`, { ...base, testName: "Made-up Troponin", instrument: A, studyType: "sensitivity", cliaAllowableError: 0, teaIsPercentage: 0, teaUnit: "ng/L", instruments: JSON.stringify([A]),
  dataPoints: JSON.stringify({ input: { mode: "establishment", cbetaMethod: "ep17_formula", blanks: [0.1, 0, 0.2, 0.1, 0, 0.1, 0.3, 0.1].map((value) => ({ value })), lowLevel: [1.1, 0.9, 1.3, 1, 1.2, 0.8].map((value) => ({ value })) } }) }, reg.token, labId);
const hep = await call("POST", `/api/labs/${labId}/studies`, { ...base, testName: "Made-up Heparin aPTT", instrument: A, studyType: "heparin_range", cliaAllowableError: 0, instruments: JSON.stringify([A]),
  dataPoints: JSON.stringify({ reagentLot: "MU-APTT-7", antiXaMethod: "Made-up chromogenic", targetLow: 0.3, targetHigh: 0.7, samples: Array.from({ length: 22 }, (_, i) => ({ id: `H-${i + 1}`, patientCode: `P${(i % 12) + 1}`, antiXa: +(0.12 + i * 0.038).toFixed(3), aptt: +(38 + i * 3.4).toFixed(1), inr: 1.1, plasma: "fresh", exclude: false, excludeReason: "" })) }) }, reg.token, labId);
check("0. a lab and three made-up studies (calibration verification, sensitivity, heparin range)", !!labId && [calVer, sens, hep].every((s) => Number(s.id) > 0), JSON.stringify([calVer._status, sens._status, hep._status]));

const browser = await chromium.launch();
const pageErrors = [];
const open = async (opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 900 }, colorScheme: opts.colorScheme || "light", acceptDownloads: true });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  await page.goto(`${BASE}/`);
  await page.evaluate(([tk, u]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); }, [reg.token, reg.user]);
  return page;
};
const section = async (name, fn) => { try { await fn(); } catch (e) { check(`${name}: ran to the end`, false, String(e?.message || e).split("\n")[0]); } };
const results = (id) => `${BASE}/labs/${labId}/study/${id}/results`;
const download = async (page, testId) => {
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 90000 }), page.getByTestId(testId).first().click()]);
  const file = path.join(OUT, dl.suggestedFilename());
  await dl.saveAs(file);
  return file;
};

await section("1-3", async () => {
  for (const scheme of ["light", "dark"]) {
    const page = await open({ colorScheme: scheme });
    await page.goto(results(calVer.id), { waitUntil: "networkidle" });
    await page.getByTestId("button-export-xlsx").first().waitFor();
    if (scheme === "light") {
      const order = await page.evaluate(() => Array.from(document.querySelectorAll("button")).map((b) => b.innerText.trim()).filter((t) => /Export CSV|Excel report|Word report|Download PDF/.test(t)));
      check("1. the results header shows Excel report and Word report between Export CSV and Download PDF", order.slice(0, 4).join(" | ") === "Export CSV | Excel report | Word report | Download PDF", order.join(" | "));
      const xlsx = await download(page, "button-export-xlsx");
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile(xlsx);
      const names = wb.worksheets.map((w) => w.name);
      let aboutText = ""; wb.getWorksheet("About").eachRow((r) => { aboutText += String(r.getCell(1).value ?? "") + "\n"; });
      let formulas = 0; wb.getWorksheet("Calculations").eachRow((r) => r.eachCell((c) => { if (c.value && typeof c.value === "object" && "formula" in c.value) formulas++; }));
      check("2. Excel report downloads, named with the study id and export time, About first then Summary, Data, Calculations",
        new RegExp(`_study${calVer.id}_exported_\\d{8}-\\d{4}\\.xlsx$`).test(xlsx) && names.slice(0, 4).join(",") === "About,Summary,Data,Calculations", `${path.basename(xlsx)} ${names}`);
      check("2. the Calculations sheet holds live formulas and About names the lab and its CLIA", formulas > 40 && aboutText.includes("Made-up Export Lab") && aboutText.includes(CLIA), `${formulas} formulas`);
      const docx = await download(page, "button-export-docx");
      const zip = await JSZip.loadAsync(fs.readFileSync(docx));
      const doc = await zip.file("word/document.xml").async("string");
      const header = (await Promise.all(Object.keys(zip.files).filter((n) => /^word\/header\d*\.xml$/.test(n)).map((n) => zip.file(n).async("string")))).join("");
      const text = (x) => Array.from(x.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)).map((m) => m[1]).join("");
      check("3. Word report downloads a .docx headed as the exported copy, with the study id and export time on every page",
        new RegExp(`_study${calVer.id}_exported_\\d{8}-\\d{4}\\.docx$`).test(docx) && text(doc).startsWith("Exported copy. The signed record is the PDF in VeritaCheck.")
          && text(header).includes("Exported copy. The signed record is the PDF in VeritaCheck.") && text(header).includes(`Study ${calVer.id}. Exported`) && /Calibration Verification/.test(text(doc)), path.basename(docx));
    }
    await page.getByTestId("button-export-xlsx").first().scrollIntoViewIfNeeded();
    await shot(page, `b14d-results-buttons-${scheme}`);
    await page.context().close();
  }
});

await section("4", async () => {
  await call("POST", `/api/labs/${labId}/studies/${calVer.id}/deviations`, { kind: "fewer_replicates", doneInstead: "One run per level instead of two.", justification: "Made-up: reagent shortage." }, reg.token, labId);
  const signed = await call("POST", `/api/labs/${labId}/studies/${calVer.id}/finalize`, { signature: "Made Up Director", password: PW, decision: "accepted" }, reg.token, labId);
  const page = await open();
  await page.goto(results(calVer.id), { waitUntil: "networkidle" });
  await page.getByTestId("button-download-pdf").first().waitFor();
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 90000 }), page.getByTestId("button-download-pdf").first().click()]);
  const file = path.join(OUT, "b14d-signed-study-with-change-history.pdf");
  await dl.saveAs(file);
  const pages = pdfText(file);
  const histPage = pages.findIndex((t) => /Change History/i.test(t));
  check("4. after a deviation and the director's signature, Download PDF prints the change history on its own page after the review block",
    signed._status === 200 && histPage > 0 && /LABORATORY DIRECTOR OR DESIGNEE REVIEW/i.test(pages[0]) && !/Change History/i.test(pages[0])
      && /Protocol deviation recorded/.test(pages.slice(histPage).join(" ")) && /Signed/.test(pages.slice(histPage).join(" ")) && /Study created/.test(pages.slice(histPage).join(" ")),
    `${signed._status} page ${histPage + 1} of ${pages.length}`);
  check("4. the history is the study's own: the deviation's justification and the signer, with dates", /Made-up: reagent shortage\./.test(pages.slice(histPage).join(" ")) && /Made Up Director/.test(pages.slice(histPage).join(" ")) && /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(pages.slice(histPage).join(" ")));
  await page.context().close();
});

await section("5", async () => {
  for (const [id, name] of [[sens.id, "sensitivity"], [hep.id, "heparin"]]) {
    for (const scheme of ["light", "dark"]) {
      const page = await open({ colorScheme: scheme });
      await page.goto(results(id), { waitUntil: "networkidle" });
      await page.getByTestId("button-export-docx").first().waitFor({ timeout: 30000 });
      if (scheme === "light") check(`5. the ${name} results page has Excel report and Word report`, (await page.getByTestId("button-export-xlsx").count()) === 1 && (await page.getByTestId("button-export-docx").count()) === 1);
      await shot(page, `b14d-${name}-buttons-${scheme}`);
      await page.context().close();
    }
  }
});

await section("6", async () => {
  const page = await open({ viewport: { width: 390, height: 844 } });
  await page.goto(results(calVer.id), { waitUntil: "networkidle" });
  await page.getByTestId("button-export-xlsx").first().waitFor();
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("6. a phone: the results header wraps the new buttons with no sideways scroll", wide <= 1, `${wide}px`);
  await shot(page, "b14d-results-buttons-phone");
  await page.context().close();
});

check("no page errors in the browser", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
