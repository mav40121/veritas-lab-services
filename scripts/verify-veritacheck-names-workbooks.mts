// scripts/verify-veritacheck-names-workbooks.mts
//
// Coordinator and Michael 2026-12-23, from the walk of the combined study (M2, M3, M4, M6):
//   M2  Load Demo Data shows only in the public demo lab and a practice lab, never on a real laboratory's form.
//   M3  the combined study has one name everywhere: "Calibration Verification / Linearity + Correlation / Method Comparison",
//       with "(CLSI EP06 and EP09)" where its references print; before it read five ways.
//   M4  every VeritaCheck study workbook has an auto-filter on every column of each data sheet's main table, usable while the
//       sheet is protected, and meets the rest of CLAUDE.md section 6 (borders, banding on tables with no formulas, the
//       muted gray for an excluded point instead of an off-shade fill, the About sheet's order).
//   M6  a nickname column reads "nickname (model, S/N serial)", and a name saved in the older "nickname, model" form reads
//       "nickname (model)" in every list, which now joins with "; ", so no list reads one analyzer as two.
// Usage: npx tsx scripts/verify-veritacheck-names-workbooks.mts
import fs from "node:fs";
import { CAL_VER_CORRELATION_NAME, CAL_VER_CORRELATION_TITLE } from "../shared/studyTypeNames";
import { analyzerBaseName, analyzerColumnName, readableInstrumentName, shortInstrumentName, instrumentListText, studyInstrumentsText } from "../shared/studyInstrumentNames";
import { buildCalVerCorrelationHTML } from "../server/pdfReport";
import { buildStudyWorkbook, studyExportMeta, STUDY_TYPE_TITLE } from "../server/studyWorkbook";
import { calculateCalVerCorrelation, type DataPoint } from "../client/src/lib/calculations";
import { STUDY_IMPORT_KIND_LABEL } from "../shared/studyFileImport";

let fails = 0;
const check = (label: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : `  :: ${detail}`}`); if (!ok) fails++; };
const src = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf-8");

// ── M3: one name ────────────────────────────────────────────────────────────────────────────────────────────────────────
check("M3. the name is built from CLAUDE.md's two labels, references as one form",
  CAL_VER_CORRELATION_TITLE === "Calibration Verification / Linearity + Correlation / Method Comparison (CLSI EP06 and EP09)");
check("M3. the workbook and the import dialog use it", STUDY_TYPE_TITLE.cal_ver_correlation === CAL_VER_CORRELATION_TITLE && STUDY_IMPORT_KIND_LABEL.cal_ver_correlation === CAL_VER_CORRELATION_NAME);
const OLD = [/Calibration Verification \+ Correlation/, /EP06 \+ EP09/, /EP06, EP09/, /Calibration verification \+ correlation/, /Linearity and Correlation \/ Method Comparison/];
const files = ["client/src/pages/VeritaCheckPage.tsx", "client/src/pages/StudyResultsPage.tsx", "client/src/pages/DashboardPage.tsx", "client/src/pages/VeritaCheckCoveragePage.tsx",
  "server/pdfReport.ts", "server/routes.ts", "server/studyWorkbook.ts", "server/veritacheckAssayReport.ts", "server/inspectionAssign.ts", "shared/studyFileImport.ts"];
for (const f of files) {
  const code = src(f).split("\n").filter((l) => !/^\s*(\/\/|\*)/.test(l)).join("\n");
  const hit = OLD.find((re) => re.test(code));
  check(`M3. ${f}: no other name for the combined study`, !hit, String(hit));
}

// ── M6: names ───────────────────────────────────────────────────────────────────────────────────────────────────────────
check("M6. a nickname column: \"nickname (model, S/N serial)\"",
  analyzerBaseName({ instrument_name: "Abbott Alinity c", nickname: "Stat Alinity", serial_number: "MU-AC10003" }) === "Stat Alinity (Abbott Alinity c, S/N MU-AC10003)");
check("M6. no nickname: \"model (S/N serial)\", unchanged", analyzerColumnName({ instrument_name: "Abbott Alinity c", serial_number: "MU-AC10001" }, []) === "Abbott Alinity c (S/N MU-AC10001)");
check("M6. an older \"nickname, model\" name reads \"nickname (model)\"", readableInstrumentName("Stat Alinity, Abbott Alinity c") === "Stat Alinity (Abbott Alinity c)");
check("M6. a model with a comma inside parentheses is left alone", readableInstrumentName("Stat Alinity (Abbott Alinity c, S/N X)") === "Stat Alinity (Abbott Alinity c, S/N X)");
check("M6. a long first part is not read as a nickname", readableInstrumentName("Roche cobas 8000 c702 module unit, bay 2") === "Roche cobas 8000 c702 module unit, bay 2");
check("M6. the short name: an older name's nickname; any other name whole",
  shortInstrumentName("Fred, Roche cobas 8000 (c702 module)") === "Fred" && shortInstrumentName("Abbott Alinity c (S/N MU-AC10002)") === "Abbott Alinity c (S/N MU-AC10002)");
const list = instrumentListText(["Stat Alinity, Abbott Alinity c", "Abbott Alinity c (S/N MU-AC10002)"]);
check("M6. a list: each readable, \"; \" between them", list === "Stat Alinity (Abbott Alinity c); Abbott Alinity c (S/N MU-AC10002)", list);
check("M6. a study with no list keeps its instrument field as saved (it can hold several names)", studyInstrumentsText({ instrument: "Analyzer A, Analyzer B" }) === "Analyzer A, Analyzer B");

// The PDF of a combined study whose first column was saved in the older form, no VeritaMap links.
const names = ["Stat Alinity, Abbott Alinity c", "Abbott Alinity c (S/N MU-AC10002)"];
const rows = [[120, 119, 121], [130, 131, 136], [140, 140, 141]];
const dp: DataPoint[] = rows.map((r, i) => ({ level: i + 1, expectedValue: r[0], instrumentValues: { [names[0]]: r[1], [names[1]]: r[2] } } as any));
const res = calculateCalVerCorrelation(dp, names, 4, false, null) as any;
const study: any = { id: 77, testName: "Sodium", studyType: "cal_ver_correlation", instrument: names.join(", "), instruments: JSON.stringify(names), analyst: "MU", date: "2026-12-23",
  cliaAllowableError: 4, teaIsPercentage: 0, tea_is_percentage: 0, teaUnit: "mmol/L", tea_unit: "mmol/L", cliaAbsoluteFloor: null, dataPoints: JSON.stringify(dp), status: "fail", lifecycle_state: "draft" };
const html = buildCalVerCorrelationHTML(study, res);
const plain = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
check("M6. PDF header: both analyzers, readable, \"; \" between", plain.includes("Instruments: Stat Alinity (Abbott Alinity c); Abbott Alinity c (S/N MU-AC10002)"), (plain.match(/Instruments?: .{0,100}/) || [""])[0]);
check("M3. PDF page 1 title is the one name", plain.includes(`${CAL_VER_CORRELATION_TITLE} - Sodium`), (plain.match(/Calibration Verification[^-]{0,120}- Sodium/) || [""])[0]);
check("M6. PDF key statistics name the older column \"Stat Alinity (Abbott Alinity c)\", never \"Abbott Alinity c (Stat Alinity)\"",
  plain.includes("Stat Alinity (Abbott Alinity c)") && !plain.includes("Abbott Alinity c (Stat Alinity)"));

// ── M4: the workbook ────────────────────────────────────────────────────────────────────────────────────────────────────
const { default: ExcelJS } = await import("exceljs");
const meta = studyExportMeta(77, { lab_name: "Made-up Lab", clia_number: "99D9999999" }, "America/New_York", new Date("2026-12-23T16:00:00Z"));
const excluded = rows.map((r, i) => ({ level: i + 1, expectedValue: r[0], instrumentValues: { [names[0]]: r[1], [names[1]]: r[2] }, ...(i === 1 ? { excluded: true, exclusion_reason: "Made-up reason" } : {}) }));
const wbStudy = { ...study, dataPoints: JSON.stringify(excluded) };
const { buffer } = await buildStudyWorkbook(wbStudy, res, meta);
const wb = new ExcelJS.Workbook();
await wb.xlsx.load(buffer);
const about = wb.getWorksheet("About")!;
const aboutText = (about.getSheetValues() as any[]).map((r) => (Array.isArray(r) ? String(r[1] ?? "") : "")).filter(Boolean);
const at = (re: RegExp) => aboutText.findIndex((t) => re.test(t));
const order = [at(/Study Workbook/), at(/^Prepared for:/), at(/^Disclaimer$/), at(/^How to use it$/), at(/^Source$/), at(/^Coverage gaps$/)];
check("M4. About in the standard's order: title, identity, disclaimer, how to use, source, coverage gaps", order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])), JSON.stringify(order));
check("M4. About is the first sheet", wb.worksheets[0].name === "About");
for (const ws of wb.worksheets.filter((w) => w.name !== "About")) {
  const af: any = (ws as any).autoFilter;
  check(`M4. ${ws.name}: an auto-filter over a table`, !!af, JSON.stringify(af));
  const p: any = (ws as any).sheetProtection;
  check(`M4. ${ws.name}: protected, and the filter can be used`, !!p?.sheet && p.autoFilter === true && !p.sort, JSON.stringify({ sheet: p?.sheet, autoFilter: p?.autoFilter, sort: p?.sort })); // read back as the option it was written with: true = the user may filter
}
{
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(buffer);
  const sheetXml = await zip.file("xl/worksheets/sheet3.xml")!.async("string");
  const prot = (sheetXml.match(/<sheetProtection[^>]*>/) || [""])[0];
  check("M4. Data sheet XML: protected with autoFilter=\"0\" (not locked) and sort locked", /sheet="1"/.test(prot) && /autoFilter="0"/.test(prot) && !/sort="0"/.test(prot), prot);
}
const data = wb.getWorksheet("Data")!;
let headRow = 0;
data.eachRow((row, n) => { if (!headRow && row.getCell(1).value === "#") headRow = n; });
const af: any = (data as any).autoFilter;
const lastHeadCol = (() => { let c = 1; while (data.getRow(headRow).getCell(c + 1).value) c++; return c; })();
const colL = (n: number) => String.fromCharCode(64 + n);
check("M4. Data: the filter covers every column of the entered-data table, its heading row to its last row",
  !!headRow && af === `A${headRow}:${colL(lastHeadCol)}${headRow + excluded.length}`, `${JSON.stringify(af)} head ${headRow} lastCol ${lastHeadCol}`);
const fillOf = (c: any) => c?.fill?.fgColor?.argb || "";
const r1 = data.getRow(headRow + 1), r2 = data.getRow(headRow + 2), r3 = data.getRow(headRow + 3);
check("M4. Data: rows alternate white and #EBF3F8", fillOf(r1.getCell(2)) === "" && fillOf(r2.getCell(2)) === "FFEBF3F8" && fillOf(r3.getCell(2)) === "", `${fillOf(r1.getCell(2))} | ${fillOf(r2.getCell(2))} | ${fillOf(r3.getCell(2))}`);
const exCell = r2.getCell(3);
check("M4. Data: the excluded point reads in the muted gray #7A7974, no off-shade fill", (exCell.font as any)?.color?.argb === "FF7A7974" && fillOf(exCell) !== "FFF3F3F3", JSON.stringify({ font: exCell.font, fill: exCell.fill }));
let offShade = 0, unbordered = 0;
for (const ws of wb.worksheets) ws.eachRow((row) => row.eachCell((c: any) => {
  if (fillOf(c) === "FFF3F3F3") offShade++;
  if (ws.name !== "About" && c.value !== null && c.value !== "" && !c.isMerged && !c.border?.top) unbordered++;
}));
check("M4. no off-shade fill anywhere", offShade === 0, String(offShade));
check("M4. every filled cell outside merged notes has a border", unbordered === 0, String(unbordered));
check("M6. Summary names both analyzers, readable, \"; \" between",
  JSON.stringify(wb.getWorksheet("Summary")!.getSheetValues()).includes("Stat Alinity (Abbott Alinity c); Abbott Alinity c (S/N MU-AC10002)"));

// ── M2: the sample data button ─────────────────────────────────────────────────────────────────────────────────────────
{
  const { sampleDataAllowed } = await import("../client/src/lib/sampleData");
  check("M2. sample data: the demo lab and a practice lab only (an allowlist)",
    sampleDataAllowed({ isDemo: true }) && sampleDataAllowed({ isPractice: true }) && !sampleDataAllowed({ isDemo: false, isPractice: false }) && !sampleDataAllowed(null) && !sampleDataAllowed(undefined));
  const page = src("client/src/pages/VeritaCheckPage.tsx");
  const at = page.indexOf('data-testid="button-load-demo-data"');
  check("M2. the page's Load Demo Data row is inside the sampleDataOk check", at > 0 && page.lastIndexOf("{sampleDataOk && <div", at) > page.lastIndexOf("</div>}", at), "");
  check("M2. no other sample-data button on the study forms", (page.match(/Load Demo Data/g) || []).length === 1);
}

console.log(fails === 0 ? "ALL PASS" : `${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
