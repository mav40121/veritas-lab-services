// server/studyWorkbook.ts
//
// B14d (2026-12-01): a VeritaCheck study's Excel report. Four sheets, About first and active (CLAUDE.md section 6):
//   About         what the workbook is, that it is an exported copy (the signed record is the PDF), the study id and
//                 export time, how to read it, and the coverage-gaps address.
//   Summary       the study's facts and its headline statistics: as the report prints them, beside a live link to the
//                 Calculations cell that works each one out.
//   Data          the data as the study holds it, every point, including those the laboratory excluded and why.
//   Calculations  server/studyWorkbookCalc.ts: the values used and a live Excel formula for each statistic.
//   Change history  (B33) the PDF's change history appendix, each save before signing with its changes one by one.
// Lab name and CLIA come from the live labs row, on About and in every sheet's header and footer; every sheet is
// protected with the server-side export password; the file name and every footer carry the study id and export time.

import type { KeyStat } from "./studyWorkbookCalc";
import { buildCalcModel, SheetModel, A1, colLetter } from "./studyWorkbookCalc";
import { isCensored } from "@shared/censoring";
import { printedPresetLabel } from "@shared/studyCriterion";
import { CLIA_PRESETS } from "@shared/cliaPresets";
import { REGRESSION_MODEL_LABEL, savedRegressionModel } from "@shared/regressionModel";
import { overallWithRules, type RulesEvaluation } from "@shared/labAcceptanceRules";
import { labLocalDate } from "./dateLocal";
import { timeZoneLabel } from "@shared/labTimeZone";
import { aboutRowHeight } from "./excelAboutRow";
import { changeHistoryIntro } from "@shared/studyChangeHistoryText";
import { CAL_VER_CORRELATION_TITLE } from "@shared/studyTypeNames";
import { studyInstrumentsText } from "@shared/studyInstrumentNames";

export const STUDY_TYPE_TITLE: Record<string, string> = {
  cal_ver: "Calibration Verification / Linearity (CLSI EP06)",
  cal_ver_correlation: CAL_VER_CORRELATION_TITLE,
  precision: "Precision Verification (EP15)",
  method_comparison: "Correlation / Method Comparison",
  lot_to_lot: "Reagent Lot Verification (CLSI EP26)",
  ref_interval: "Reference Range Verification",
  pt_coag: "PT/INR Geometric Mean Calculator (CLSI H47)",
  qc_range: "QC Lot Verification (CLSI C24-Ed4)",
  multi_analyte_coag: "Multi-Analyte Lot Comparison (Coag)",
  sensitivity: "Sensitivity Verification (EP17)",
  manual_diff: "Manual Differential (Rümke 95% CI, CLSI H20)",
  heparin_range: "Heparin Therapeutic Range, aPTT vs Anti-Xa (Brill-Edwards)",
  linearity: "Calibration Verification / Linearity (CLSI EP06)",
  reportable_range: "Reportable Range Verification (CLSI EP06)",
  accuracy_bias: "Accuracy / Bias (CLSI EP15-A3)",
  carryover: "Carryover (CLSI EP10-A3)",
};
export const EXPORTED_COPY_LINE = "Exported copy. The signed record is the PDF in VeritaCheck.";

export interface StudyExportMeta {
  studyId: number;
  exportedAt: string;     // ISO instant
  exportedAtText: string; // in the lab's time zone, e.g. "2026-12-01 15:42 Eastern time"
  labName: string | null;
  cliaNumber: string | null;
}

export function studyExportMeta(studyId: number, lab: { lab_name?: string | null; clia_number?: string | null } | null, timeZone: string, now = new Date()): StudyExportMeta {
  const iso = now.toISOString();
  return { studyId, exportedAt: iso, exportedAtText: `${labLocalDate(iso, true, timeZone)} ${timeZoneLabel(timeZone)} time`, labName: lab?.lab_name || null, cliaNumber: lab?.clia_number || null };
}

/** "Study 42. Exported 2026-12-01 15:42 Eastern time." */
export const exportStampText = (m: StudyExportMeta) => `Study ${m.studyId}. Exported ${m.exportedAtText}.`;

const TYPE_FILE: Record<string, string> = { cal_ver: "CalVer", cal_ver_correlation: "CalVerCorrelation", precision: "Precision", method_comparison: "MethodComp", lot_to_lot: "LotToLot", pt_coag: "PTCoag", qc_range: "QCRange", multi_analyte_coag: "MultiAnalyteCoag", ref_interval: "RefInterval", sensitivity: "Sensitivity", carryover: "Carryover", accuracy_bias: "AccuracyBias", linearity: "Linearity", reportable_range: "ReportableRange", manual_diff: "ManualDiff", heparin_range: "HeparinRange" };

/** VeritaCheck_Precision_Glucose_2026-11-30_study42_exported_20261201-1542.xlsx */
export function studyExportFilename(study: { studyType: string; testName: string; date: string }, meta: StudyExportMeta, ext: "xlsx" | "docx"): string {
  const safe = (s: unknown) => String(s ?? "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "").slice(0, 60) || "Study";
  const stamp = meta.exportedAtText.slice(0, 16).replace(/[-:]/g, "").replace(" ", "-");
  return `VeritaCheck_${TYPE_FILE[study.studyType] || "Study"}_${safe(study.testName)}_${safe(study.date)}_study${meta.studyId}_exported_${stamp}.${ext}`;
}

// ─── Data sheet: what the study holds, as entered ────────────────────────────

const KEY_LABEL: Record<string, string> = {
  level: "Level", expectedValue: "Expected / assigned", customLabel: "Label", excluded: "Excluded", exclusion_reason: "Exclusion reason",
  excluded_at: "Excluded at", excluded_by_user_id: "Excluded by (user id)", expectedCategory: "Reference result", specimenId: "Specimen",
  currentLot: "Current lot", newLot: "New lot", cohort: "Cohort", levelName: "Level name", values: "Values", days: "Days",
  numDays: "Days", runsPerDay: "Runs per day", replicatesPerRun: "Replicates per run", assigned_value: "Assigned", replicates: "Replicates",
  name: "Name", analyte: "Analyte", units: "Units", sampleType: "Sample type", sample_type: "Type", sequence: "Sequence", value: "Result",
  runs: "Runs", priorLotRuns: "Prior lot runs", vendorMean: "Vendor mean", vendorSD: "Vendor SD", oldMean: "Old lot mean", oldSD: "Old lot SD",
  analyzer: "Analyzer", ptNew: "PT new", ptOld: "PT old", apttNew: "APTT new", apttOld: "APTT old", fibNew: "Fibrinogen new", fibOld: "Fibrinogen old",
  isi: "ISI", normalMeanPT: "Mean normal PT", refLow: "Reference low", refHigh: "Reference high", lot: "Lot", sample: "Sample",
  expectedConcentration: "Expected concentration", ptValues: "PT values", ptRI: "PT reference interval", inrRI: "INR reference interval",
  reagentLot: "Reagent lot", reagentExp: "Reagent expiration", x: "x", y: "y", id: "Id", tea: "TEa", patientCode: "Patient code",
  antiXa: "Anti-Xa", aptt: "aPTT", inr: "INR", plasma: "Plasma", exclude: "Excluded", excludeReason: "Exclusion reason",
  cellsCounted: "Cells counted", referenceSource: "Reference source", manualCount: "Manual count", referencePct: "Reference %",
  claimed_range_low: "Claimed range low", claimed_range_high: "Claimed range high", dateRange: "Date range", start: "Start", end: "End",
};
// Also the column names the study's edit history gives a data point (server/studyEditHistory.ts, B33).
export const labelOf = (k: string) => KEY_LABEL[k] || k.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());

function shown(v: any): string | number | null {
  if (v === null || v === undefined) return null;
  if (isCensored(v)) return `${v.censor_direction === "below" ? "<" : ">"}${v.censor_value}`;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (Array.isArray(v)) return v.map((x) => { const s = shown(x); return s === null ? "" : String(s); }).join(", ");
  if (typeof v === "object") {
    if ("value" in v && Object.keys(v).length <= 2) return shown(v.value);
    return Object.entries(v).map(([k, x]) => `${labelOf(k)}: ${shown(x) ?? ""}`).join("; ");
  }
  return String(v);
}

/** A list of records as one table: one column per field; a nested record of results (instrumentValues) becomes a column each. */
function recordTable(g: SheetModel, rows: any[]) {
  const cols: Array<{ key: string; sub?: string; label: string }> = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (!r || typeof r !== "object") continue;
    for (const [k, v] of Object.entries(r)) {
      if (v && typeof v === "object" && !Array.isArray(v) && !isCensored(v) && (k === "instrumentValues" || k === "instrumentCategories")) {
        for (const sub of Object.keys(v)) { const id = `${k}.${sub}`; if (!seen.has(id)) { seen.add(id); cols.push({ key: k, sub, label: k === "instrumentCategories" ? `${sub} (result)` : sub }); } }
      } else if (!seen.has(k)) { seen.add(k); cols.push({ key: k, label: labelOf(k) }); }
    }
  }
  if (!cols.length) { g.note("Nothing entered."); return; }
  g.head(["#", ...cols.map((c) => c.label)]);
  rows.forEach((r, i) => {
    g.put(g.r, 1, { kind: "text", v: i + 1 });
    cols.forEach((c, j) => {
      const v = shown(c.sub ? r?.[c.key]?.[c.sub] : r?.[c.key]);
      if (v !== null && v !== "") g.put(g.r, 2 + j, typeof v === "number" ? { kind: "input", v } : { kind: "text", v });
    });
    if (r?.excluded === true || r?.exclude === true) for (let j = 0; j <= cols.length; j++) { const c = g.cells.get(A1(g.r, 1 + j)); if (c) c.status = "fail"; }
    g.r++;
  });
}

function renderEntered(g: SheetModel, value: any, heading: string, depth = 0) {
  if (Array.isArray(value)) {
    if (value.length && value.every((x) => x && typeof x === "object" && !Array.isArray(x) && !isCensored(x))) { g.section(heading); recordTable(g, value); return; }
    if (value.length && value.every((x) => Array.isArray(x))) {
      g.section(heading);
      const width = Math.max(...value.map((x: any[]) => x.length));
      g.head(["#", ...Array.from({ length: width }, (_, i) => String(i + 1))]);
      value.forEach((row: any[], i: number) => { g.put(g.r, 1, { kind: "text", v: i + 1 }); row.forEach((x, j) => { const s = shown(x); if (s !== null && s !== "") g.put(g.r, 2 + j, typeof s === "number" ? { kind: "input", v: s } : { kind: "text", v: s }); }); g.r++; });
      return;
    }
    g.section(heading);
    g.head(["#", "Value"]);
    value.forEach((x, i) => { const s = shown(x); g.put(g.r, 1, { kind: "text", v: i + 1 }); if (s !== null && s !== "") g.put(g.r, 2, typeof s === "number" ? { kind: "input", v: s } : { kind: "text", v: s }); g.r++; });
    return;
  }
  if (value && typeof value === "object" && !isCensored(value)) {
    const scalars = Object.entries(value).filter(([, v]) => !(v && typeof v === "object") || isCensored(v) || (Array.isArray(v) && v.every((x) => !(x && typeof x === "object") || isCensored(x)) && v.length <= 12));
    const nested = Object.entries(value).filter(([k]) => !scalars.some(([s]) => s === k));
    if (scalars.length) {
      g.section(heading);
      for (const [k, v] of scalars) { const s = shown(v); g.stat(labelOf(k), s === null || s === "" ? { kind: "text", v: "" } : typeof s === "number" ? { kind: "input", v: s } : { kind: "text", v: s }); }
    }
    for (const [k, v] of nested) renderEntered(g, v, `${depth === 0 && !scalars.length ? "" : `${heading}: `}${labelOf(k)}`.replace(/^: /, ""), depth + 1);
    return;
  }
  g.section(heading);
  g.stat("Value", { kind: "text", v: String(shown(value) ?? "") });
}

function dataSheet(study: any, meta: StudyExportMeta): SheetModel {
  const g = new SheetModel("Data", 10);
  g.put(g.r++, 1, { kind: "section", v: `Data as entered: ${study.testName} (study ${meta.studyId})` });
  g.merges.push(`A1:${colLetter(10)}1`);
  g.note("Every point the study holds, including any the laboratory excluded (in gray, with the reason). A value entered as below or above a limit is shown as typed (for example <17); the Calculations sheet applies the study's censoring policy to it.");
  let dp: any = null;
  try { dp = JSON.parse(study.dataPoints || "null"); } catch { dp = study.dataPoints; }
  if (study.studyType === "sensitivity" && dp && typeof dp === "object" && dp.input) dp = dp.input; // the saved results are worked out again
  let names: string[] = [];
  try { names = JSON.parse(study.instruments || "[]"); } catch { names = []; }
  if (names.length) { g.section("Analyzers"); names.forEach((n, i) => g.stat(i === 0 ? "Analyzers, in order (the first is the primary)" : "", { kind: "text", v: n })); }
  renderEntered(g, dp, "Entered data");
  return g;
}

// ─── Summary sheet ───────────────────────────────────────────────────────────

const fmtNum = (v: unknown, dp?: number) => (typeof v === "number" && Number.isFinite(v) ? (dp === undefined ? String(v) : v.toFixed(dp)) : String(v ?? ""));

function criterionText(study: any): string {
  const pct = study.teaIsPercentage !== 0;
  const unit = pct ? (study.cliaAbsoluteUnit || "") : (study.teaUnit || study.cliaAbsoluteUnit || "");
  const base = pct ? `±${(Number(study.cliaAllowableError) * 100).toFixed(1)}%` : `±${study.cliaAllowableError}${unit ? ` ${unit}` : ""}`;
  const floor = pct && Number(study.cliaAbsoluteFloor) > 0 ? ` or ±${study.cliaAbsoluteFloor}${unit ? ` ${unit}` : ""} (greater)` : "";
  const preset = printedPresetLabel(study, CLIA_PRESETS);
  return `${base}${floor}${preset ? ` (${preset})` : ""}`;
}

/** How many analyzers the study lists (its instruments list, else one). */
function instrumentCount(study: any): number {
  try { const n = JSON.parse(study.instruments || "[]"); return Array.isArray(n) && n.length ? n.length : 1; } catch { return 1; }
}

function summarySheet(study: any, results: any, meta: StudyExportMeta, keyStats: KeyStat[], calcName: string): SheetModel {
  const g = new SheetModel("Summary", 4);
  g.put(g.r++, 1, { kind: "section", v: `${STUDY_TYPE_TITLE[study.studyType] || "VeritaCheck study"}: ${study.testName}` });
  g.merges.push("A1:D1");
  g.note(EXPORTED_COPY_LINE + " " + exportStampText(meta));
  g.section("Study");
  const signed = study.lifecycle_state === "finalized";
  const rules: RulesEvaluation | null = study._labRules ?? null;
  const rows: Array<[string, string]> = [
    ["Study id", String(meta.studyId)],
    ["Test", String(study.testName ?? "")],
    ["Study type", STUDY_TYPE_TITLE[study.studyType] || String(study.studyType)],
    [instrumentCount(study) > 1 ? "Analyzers" : "Analyzer", studyInstrumentsText(study)],
    ["Analyst", String(study.analyst ?? "")],
    ["Study date", String(study.date ?? "")],
    ["Acceptance criterion", ["pt_coag", "qc_range", "multi_analyte_coag", "ref_interval", "carryover", "sensitivity", "manual_diff", "heparin_range"].includes(study.studyType) ? "Set by the study type" : criterionText(study)],
    // B26: the overall result needs the acceptance criterion and every laboratory rule the study was saved with (study._labRules).
    ["Result", results?.notEvaluable ? "Not evaluable" : overallWithRules(!!results?.overallPass, rules) ? "PASS" : "FAIL"],
    ...(rules && !results?.notEvaluable ? [
      ["Result on the acceptance criterion", results?.overallPass ? "PASS" : "FAIL"] as [string, string],
      ["Laboratory acceptance rules", rules.applied ? `${rules.metCount} of ${rules.applied} met` : "All set aside for this study"] as [string, string],
    ] : []),
    ["Record", signed ? `Signed ${labLocalDate(study.finalized_at, true)} by ${study.finalized_signature || "the signer on file"}` : study.status === "draft" ? "Draft, not signed" : "Not signed"],
  ];
  const model = savedRegressionModel(study);
  if (model) rows.push(["Regression model", REGRESSION_MODEL_LABEL[model]]);
  if (study.amends_study_id) rows.push(["Amendment of", `Study ${study.amends_study_id}`]);
  if (study.censoringPolicy && study.censoringPolicy !== "exclude") rows.push(["Censoring policy", String(study.censoringPolicy)]);
  for (const [k, v] of rows) g.stat(k, { kind: "text", v, status: k.startsWith("Result") ? (v === "PASS" ? "pass" : v === "FAIL" ? "fail" : undefined) : undefined });
  if (rules && rules.outcomes.length) {
    // B26: the same rows the PDF prints after the director's review block (server/studyRecordPdf.ts labRulesHTML).
    g.section("Laboratory acceptance rules");
    g.note("The laboratory's own acceptance rules in force when this study was saved, each judged on the statistic as the report calculates it. The study's overall result needs the acceptance criterion and every rule that applies.");
    g.head(["Rule", "Statistic", "Acceptance", "Value", "Result", "Source"]);
    for (const o of rules.outcomes) {
      const res = o.met === null ? "Set aside" : o.met ? "Met" : "Not met";
      const aside = o.rule.setAside ? ` Set aside by ${o.rule.setAside.byName || "a person with edit access"}${o.rule.setAside.reason ? `: ${o.rule.setAside.reason}` : ""}.` : "";
      g.put(g.r, 1, { kind: "label", v: `${o.rule.name}${o.rule.analyte ? ` (${o.rule.analyte})` : ""}` });
      g.put(g.r, 2, { kind: "text", v: o.statisticText });
      g.put(g.r, 3, { kind: "text", v: o.ruleText });
      g.put(g.r, 4, { kind: "text", v: o.valueText });
      g.put(g.r, 5, { kind: "text", v: res, status: o.met === null ? undefined : o.met ? "pass" : "fail" });
      g.put(g.r, 6, { kind: "text", v: `${o.rule.source || ""}${aside}`.trim() });
      g.r++;
    }
  }
  g.section("Key statistics");
  g.note("Each statistic as the report prints it, and beside it the same statistic worked out by this workbook's formula on the Calculations sheet. The two agree to the precision the report prints.");
  g.head(["Statistic", "As the report prints it", "Worked out in this workbook"]);
  for (const k of keyStats) {
    g.put(g.r, 1, { kind: "label", v: k.label });
    g.put(g.r, 2, { kind: "text", v: fmtNum(k.exp, k.dp) });
    const status = typeof k.exp === "string" ? (/^(pass|yes)/i.test(k.exp) ? "pass" : /^(fail|no)$/i.test(k.exp) ? "fail" : undefined) : undefined;
    g.put(g.r, 3, { kind: "calc", f: `${calcName}!${k.ref}`, exp: k.exp, dp: k.dp, status });
    g.r++;
  }
  if (results?.summary && typeof results.summary === "string") { g.section("The report's summary"); g.note(results.summary); }
  return g;
}

// ─── Change history sheet (B33) ──────────────────────────────────────────────

/** The PDF's change history appendix (server/studyChangeHistory.ts, attached as study._changeHistory), one row per entry and,
 * under a save before signing, one row per change. Only a study read from its own lab carries one. */
function historySheet(study: any, meta: StudyExportMeta): SheetModel | null {
  const rows: any[] | undefined = study?._changeHistory;
  if (!Array.isArray(rows)) return null;
  const g = new SheetModel("Change history", 5);
  g.put(g.r++, 1, { kind: "section", v: `Change history: ${study.testName} (study ${meta.studyId})` });
  g.merges.push("A1:E1");
  g.note(changeHistoryIntro(study._changeHistorySigned === true, "report"));
  if (typeof study._changeHistoryNote === "string" && study._changeHistoryNote) g.note(study._changeHistoryNote);
  g.head(["When", "Who", "What changed", "Before", "After"]);
  if (!rows.length) { g.note("No change is recorded for this study."); return g; }
  for (const e of rows) {
    g.put(g.r, 1, { kind: "text", v: String(e.when ?? "") });
    g.put(g.r, 2, { kind: "text", v: String(e.who ?? "") });
    g.put(g.r, 3, { kind: Array.isArray(e.changes) && e.changes.length ? "label" : "text", v: String(e.what ?? "") });
    g.put(g.r, 4, { kind: "text", v: String(e.before ?? "") });
    g.put(g.r, 5, { kind: "text", v: String(e.after ?? "") });
    g.r++;
    for (const c of Array.isArray(e.changes) ? e.changes : []) {
      g.put(g.r, 3, { kind: "text", v: `    ${String(c.what ?? "")}` });
      g.put(g.r, 4, { kind: "text", v: String(c.before ?? "") });
      g.put(g.r, 5, { kind: "text", v: String(c.after ?? "") });
      g.r++;
    }
  }
  return g;
}

// ─── Writing ─────────────────────────────────────────────────────────────────

const THIN: any = { top: { style: "thin", color: { argb: "FFD0D0D0" } }, bottom: { style: "thin", color: { argb: "FFD0D0D0" } }, left: { style: "thin", color: { argb: "FFD0D0D0" } }, right: { style: "thin", color: { argb: "FFD0D0D0" } } };
const numFmt = (dp?: number) => (dp === undefined ? undefined : dp === 0 ? "0" : `0.${"0".repeat(dp)}`);
const hf = (s: unknown) => noDash(String(s ?? "")).replace(/&/g, "&&");
/** No em or en dash in a customer-facing cell (CLAUDE.md section 6): a range reads "135 to 145", any other dash a comma. */
export const noDash = (t: string) => t.replace(/(\d)\s*[\u2013\u2014]\s*(\d)/g, "$1 to $2").replace(/\s*[\u2013\u2014]\s*/g, ", ");
const sv = (v: unknown) => (typeof v === "string" ? noDash(v) : v);

function writeSheet(ws: any, g: SheetModel, widths: { first: number; rest: number }) {
  ws.getColumn(1).width = widths.first;
  for (let c = 2; c <= Math.max(g.maxCol, g.span); c++) ws.getColumn(c).width = widths.rest;
  // Row heights: a heading row tall enough for its longest wrapped heading, a sentence across a row for its length.
  const heights = new Map<number, number>();
  const rowOf = (addr: string) => Number(addr.replace(/^[A-Z]+/, ""));
  for (const [addr, cell] of Array.from(g.cells.entries())) {
    const len = String(cell.v ?? "").length;
    const width = /^A\d/.test(addr) ? widths.first : widths.rest;
    const h = cell.kind === "head" ? Math.max(2, Math.ceil(len / Math.max(6, width - 3))) * 14 + 4
      : cell.wide ? Math.max(15, Math.ceil(len / ((g.span - 2) * widths.rest * 0.95)) * 13 + 3)
      : cell.kind === "label" ? Math.max(15, Math.ceil(len / Math.max(6, widths.first - 2)) * 13 + 2) : 0;
    if (h) heights.set(rowOf(addr), Math.max(heights.get(rowOf(addr)) || 0, h));
  }
  for (const [r, h] of Array.from(heights.entries())) ws.getRow(r).height = h;
  for (const [addr, cell] of Array.from(g.cells.entries())) {
    const x = ws.getCell(addr);
    const color = cell.status === "pass" ? "FF437A22" : cell.status === "fail" ? "FFA12C7B" : "FF28251D";
    const bold = !!cell.status && cell.kind !== "text";
    switch (cell.kind) {
      case "section":
        x.value = noDash(String(cell.v ?? ""));
        x.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FF0A3A3D" } };
        x.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE6F2F2" } };
        x.alignment = { vertical: "middle", horizontal: "left", wrapText: false };
        x.border = THIN;
        ws.getRow(Number(addr.replace(/^[A-Z]+/, ""))).height = 20;
        break;
      case "head":
        x.value = noDash(String(cell.v ?? ""));
        x.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
        x.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF01696F" } };
        x.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
        x.border = THIN;
        break;
      case "note":
        x.value = noDash(String(cell.v ?? ""));
        x.font = { name: "Calibri", size: 9, italic: true, color: { argb: "FF28251D" } };
        x.alignment = { vertical: "top", horizontal: "left", wrapText: true };
        ws.getRow(Number(addr.replace(/^[A-Z]+/, ""))).height = Math.max(15, Math.ceil(String(cell.v ?? "").length / 150) * 13 + 2);
        break;
      case "calc":
        x.value = { formula: cell.f!, result: sv(cell.exp) as any };
        x.font = { name: "Calibri", size: 10, bold, color: { argb: color } };
        x.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEBF3F8" } };
        x.alignment = { vertical: "middle", horizontal: typeof cell.exp === "number" ? "right" : "center" };
        x.border = THIN;
        if (numFmt(cell.dp)) x.numFmt = numFmt(cell.dp);
        break;
      case "value":
        x.value = sv(cell.v) as any;
        x.font = { name: "Calibri", size: 10, italic: true, color: { argb: color } };
        x.alignment = { vertical: "middle", horizontal: "right" };
        x.border = THIN;
        if (numFmt(cell.dp)) x.numFmt = numFmt(cell.dp);
        break;
      case "input":
        x.value = sv(cell.v) as any;
        // An excluded point (status set by recordTable) reads in the standard's muted gray, never an off-shade fill.
        x.font = { name: "Calibri", size: 10, color: { argb: cell.status ? "FF7A7974" : "FF28251D" }, italic: !!cell.status };
        x.alignment = { vertical: "middle", horizontal: typeof cell.v === "number" ? "right" : "left", wrapText: true };
        x.border = THIN;
        break;
      case "label":
        x.value = noDash(String(cell.v ?? ""));
        x.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF28251D" } };
        x.alignment = { vertical: "middle", horizontal: "left", wrapText: true };
        x.border = THIN;
        break;
      default:
        x.value = sv(cell.v) as any;
        x.font = { name: "Calibri", size: 10, bold, color: { argb: color } };
        x.alignment = { vertical: "middle", horizontal: "left", wrapText: true };
        if (!cell.wide) x.border = THIN;
        if (cell.status === "fail" && cell.kind === "text") x.font = { name: "Calibri", size: 10, italic: true, color: { argb: "FF7A7974" } };
    }
  }
  // CLAUDE.md section 6: alternating rows on a table with no formula in it (the Data sheet's tables, the laboratory rules and the
  // change history), odd white, even #EBF3F8. A table holding formulas keeps #EBF3F8 for its formula cells only, the mark the
  // About sheet explains, so banding there would hide which cells are formulas.
  for (const t of tableRanges(g)) {
    let hasCalc = false;
    for (let r = t.row + 1; r <= t.end && !hasCalc; r++) for (let c = t.c0; c <= t.c1; c++) if (g.cells.get(A1(r, c))?.kind === "calc") { hasCalc = true; break; }
    if (hasCalc) continue;
    for (let r = t.row + 2; r <= t.end; r += 2) for (let c = t.c0; c <= t.c1; c++) {
      const x = ws.getCell(A1(r, c));
      x.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEBF3F8" } };
      if (!x.border) x.border = THIN;
    }
  }
  for (const m of g.merges) { try { ws.mergeCells(m); } catch { /* an overlapping merge is skipped */ } }
}

/** Each table on a sheet: its heading row, columns, and last row (the row before the next heading, section or note). */
function tableRanges(g: SheetModel): Array<{ row: number; c0: number; c1: number; end: number }> {
  const lastRow = Math.max(0, ...Array.from(g.cells.keys()).map((a) => Number(a.replace(/^[A-Z]+/, ""))));
  const breaks = new Set<number>();
  for (const [addr, c] of Array.from(g.cells.entries())) if (c.kind === "section" || c.kind === "note" || c.kind === "head") breaks.add(Number(addr.replace(/^[A-Z]+/, "")));
  return g.heads.map((h) => {
    let end = h.row;
    while (end < lastRow && !breaks.has(end + 1)) end++;
    return { ...h, end };
  });
}
/** The sheet's auto-filter (Excel takes one a sheet): every column of its longest table, from its heading row to its last row. */
function autoFilterRange(g: SheetModel): { from: { row: number; column: number }; to: { row: number; column: number } } | null {
  const ts = tableRanges(g);
  if (!ts.length) return null;
  const t = ts.reduce((a, b) => (b.end - b.row > a.end - a.row || (b.end - b.row === a.end - a.row && b.c1 - b.c0 > a.c1 - a.c0) ? b : a));
  return { from: { row: t.row, column: t.c0 }, to: { row: t.end, column: t.c1 } };
}

export interface BuiltWorkbook { buffer: Buffer; formulaCells: number; valueCells: number }

/** The Excel report. results come from computeStudyResults, the function the results page and the PDF use. */
export async function buildStudyWorkbook(study: any, results: any, meta: StudyExportMeta, licenseCtx?: any): Promise<BuiltWorkbook> {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = "VeritaAssure"; wb.lastModifiedBy = "VeritaAssure"; wb.created = new Date(meta.exportedAt); wb.modified = new Date(meta.exportedAt);
  (wb as any).calcProperties = { fullCalcOnLoad: true };
  const pwd = process.env.EXCEL_PROTECT_PASSWORD || "veritaassure-export";
  const labName = meta.labName || "Lab name not on file";
  const clia = meta.cliaNumber || "Not on file";
  const identity = `${labName}    CLIA: ${clia}`;
  const protect = { selectLockedCells: true, selectUnlockedCells: true, formatCells: false, formatColumns: true, formatRows: false, insertRows: false, insertColumns: false, insertHyperlinks: false, deleteRows: false, deleteColumns: false, sort: false, autoFilter: true, pivotTables: false };
  const stampSheet = (ws: any, title: string) => {
    ws.headerFooter.oddHeader = `&L&"Calibri,Regular"&10${hf(title)}&R&"Calibri,Regular"&10${hf(identity)}`;
    ws.headerFooter.oddFooter = `&L&"Calibri,Regular"&9${hf(identity)}&C&"Calibri,Regular"&9&P of &N&R&"Calibri,Regular"&9${hf(`Study ${meta.studyId}, exported ${meta.exportedAtText}`)}`;
    ws.pageSetup = { ...(ws.pageSetup || {}), orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  };

  const calc = buildCalcModel(study, results);

  // ── About ──
  const about = wb.addWorksheet("About");
  about.getColumn(1).width = 110;
  let row = 1;
  const put = (text: string, kind: "title" | "id" | "section" | "body") => {
    const c = about.getCell(`A${row}`);
    c.value = noDash(text);
    if (kind === "title") { c.font = { name: "Calibri", bold: true, size: 14, color: { argb: "FFFFFFFF" } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF01696F" } }; about.getRow(row).height = 30; }
    else if (kind === "id") { c.font = { name: "Calibri", bold: true, size: 11, color: { argb: "FF0A3A3D" } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE6F2F2" } }; about.getRow(row).height = 24; c.border = THIN; }
    else if (kind === "section") { c.font = { name: "Calibri", bold: true, size: 12, color: { argb: "FF0A3A3D" } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE6F2F2" } }; about.getRow(row).height = 22; c.border = THIN; }
    else { c.font = { name: "Calibri", size: 11, color: { argb: "FF28251D" } }; about.getRow(row).height = aboutRowHeight(text); c.border = THIN; }
    c.alignment = { vertical: kind === "title" ? "middle" : "top", horizontal: "left", wrapText: true, indent: 1 };
    row++;
  };
  put("VeritaCheck® Study Workbook", "title");
  put(`Prepared for: ${identity}`, "id");
  put("Disclaimer", "section");
  put("This workbook is a working copy for review. It is not the laboratory's signed record and it is not a regulatory submission. The study's PDF in VeritaCheck carries the director's review and signature. VeritaCheck® is a statistical tool for qualified laboratory professionals; results require interpretation by the laboratory director or designee and do not constitute medical advice.", "body");
  put("How to use it", "section");
  put(`${EXPORTED_COPY_LINE} ${exportStampText(meta)} It holds one VeritaCheck® study: ${study.testName}, ${STUDY_TYPE_TITLE[study.studyType] || study.studyType}, dated ${study.date}.`, "body");
  put(`Summary lists the study and its headline statistics: as the report prints them, beside the same statistic worked out by a formula in this workbook. Data shows every point the study holds as entered, including any the laboratory excluded and the reason. Calculations lists the values the report used (after exclusions and the censoring policy) and, under them, a live Excel formula for each statistic.${Array.isArray(study._changeHistory) ? " Change history is the PDF's change history: who changed what and when, each save before signing with every field and data point it changed, before and after." : ""}`, "body");
  put("Each sheet's main table has a filter on every column (the arrows in its heading row). On Summary and Calculations, shaded cells hold live formulas: select one to see how the number is worked out. Each opens showing the value VeritaCheck reported, and Excel recalculates it on opening; the two agree to the precision the report prints. Cells in italics are values VeritaCheck worked out by a method with no single Excel formula (for example a weighted Deming or Passing-Bablok line, or the variance components of a nested ANOVA); the note beside or under each names the method. A table with no formulas in it (the Data sheet's, the laboratory rules, the change history) alternates white and light blue rows for reading, and an excluded point reads in gray. The sheets are protected so the record cannot be changed by accident; the filters still work, and you can copy the cells you need into your own workbook to work with them.", "body");
  put("Source", "section");
  put(`VeritaCheck® study ${meta.studyId}, read from the laboratory's record at export time (${meta.exportedAtText}). The lab name and CLIA number come from the laboratory's account settings. The statistics are worked out by the same calculation the results page and the PDF use.`, "body");
  put("Coverage gaps", "section");
  put("If a statistic you need is not on the Calculations sheet, or a formula reads differently from your own method, please email info@veritaslabservices.com so it can be evaluated for a future revision.", "body");
  stampSheet(about, "VeritaCheck® Study Workbook");

  const sheets: Array<[SheetModel, { first: number; rest: number }]> = [
    [summarySheet(study, results, meta, calc.keyStats, calc.sheet.name), { first: 38, rest: 26 }],
    [dataSheet(study, meta), { first: 30, rest: 16 }],
    [calc.sheet, { first: 34, rest: 15 }],
  ];
  // B33: the PDF's change history, every save before signing with its changes one by one.
  const history = historySheet(study, meta);
  if (history) sheets.push([history, { first: 22, rest: 34 }]);
  let formulaCells = 0, valueCells = 0;
  for (const [g, widths] of sheets) {
    const ws = wb.addWorksheet(g.name);
    writeSheet(ws, g, widths);
    ws.views = [{ state: "frozen", xSplit: 1, ySplit: 1, topLeftCell: "B2", activeCell: "A1" }];
    const filter = autoFilterRange(g);
    if (filter) ws.autoFilter = filter;
    stampSheet(ws, `VeritaCheck® ${g.name}`);
    for (const c of Array.from(g.cells.values())) { if (c.kind === "calc") formulaCells++; if (c.kind === "value") valueCells++; }
  }
  for (const ws of wb.worksheets) await ws.protect(pwd, ws.name === "About" ? { ...protect, selectLockedCells: false, selectUnlockedCells: false, formatColumns: false } : protect);
  wb.views = [{ x: 0, y: 0, width: 10000, height: 20000, firstSheet: 0, activeTab: 0, visibility: "visible" }] as any;
  if (licenseCtx) {
    const { applyLicenseToExcelJS } = await import("./licenseStamp");
    applyLicenseToExcelJS(wb as any, licenseCtx);
  }
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()) as Buffer, formulaCells, valueCells };
}
