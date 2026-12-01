// client/src/lib/studyImport.ts
//
// VeritaCheck file import for every study type (B14c, 2026-12-01). One import path: the "Import from CSV / Excel" dialog on
// the entry form (components/StudyImportDialog.tsx) reads a CSV or Excel file here, maps its columns to the form's fields,
// checks every row and builds the form the import fills. Nothing here saves, signs or judges: the page puts the built form
// in place the way Edit does (applyStudyForms), and Run Study runs its own checks on it as on typed values.
//
//   - One import kind per data layout (shared/studyFileImport.ts STUDY_IMPORT_KINDS). A study type has one kind, except
//     PT/INR (normal patient PT, two-instrument comparison, old lot vs new lot) and precision (simple, or day/run/replicate
//     when the form is in Advanced).
//   - Each kind has a template (CSV and Excel) whose columns are the form's fields, one header row, and an example row
//     marked by a note in the cell after its last column (EXAMPLE_NOTE). A row carrying the note is left out and listed.
//   - A value is a plain number ("12.5", "-0.3", "1e3"). A comma decimal ("12,5"), a thousands comma ("1,250"), a units
//     suffix ("12.5 mg/dL") or any other text is refused with its reason, never guessed. "<5" and ">500" are taken only
//     where the typed cell takes them (censored results), and refused elsewhere.
//   - A row that can't be used is left out with its row number and reason; the rest import. Text columns that can carry
//     patient information (specimen and sample ids, patient codes, level names, lots) are run through detectPhi, and a
//     mapped column whose heading looks like patient information is named: a warning, never a block.
//
// The imports from before B14c (calibration verification and quantitative method comparison; "legacy" below) read, map
// and fill as they did: their own CSV and Excel reading, their own column questions and keywords, a file with any bad row
// can't be imported, and the grid padded to 3 rows. Two changes, the owner's (2026-12-01): their values are read as strictly
// as every other kind's (main read "1,5" as 1 and "5 mg/dL" as 5 through parseFloat), and calibration verification +
// correlation, which shared calibration verification's import and filled only the first analyzer, has its own kind that
// fills every analyzer and keeps the level label. They gain the template, the remembered mapping and the import record.

import { cellText, csvDelimiter, headerLabels, nameKey, parseDelimited, patientColumn, type Cell } from "@shared/qcImportRules";
import { detectPhi } from "@shared/phiPatterns";
import { isCensored, type CensoredPoint } from "@shared/censoring";
import { STUDY_IMPORT_KIND_LABEL, cleanFileName, type FileImportClaim, type StudyImportKind } from "@shared/studyFileImport";
import { HEPARIN_MIN_SAMPLES } from "@shared/heparinRange";
import { minFilledFor } from "./studyMinimums";
import { pairRowId, type PairRow } from "./pasteCells";
import { PT_MIN_COMPARISON_PAIRS } from "./ptCoagPayload";
import {
  PRECISION_LEVEL_NAMES, PRECISION_REP_OPTIONS, lotRows, maRow, MA_DEFAULT_ROWS,
  type EntryCell, type EntryDataPoint, type GridForm, type LevelsForm, type StudyForms, type StudyFormsRead,
} from "./studyFormPayload";

export const EXAMPLE_NOTE = "Example row: replace it with your own results or delete it.";
export const IMPORT_MAX_ROWS = 10_000;
export const IMPORT_TEXT_MAX = 80;
const LEGACY_KINDS: ReadonlySet<StudyImportKind> = new Set(["cal_ver", "method_comparison"]);
export const isLegacyKind = (k: StudyImportKind) => LEGACY_KINDS.has(k);

// ── What the page tells the import about the form ────────────────────────────────────────────────────────────────
export interface ImportContext {
  studyType: string;
  instrumentNames: string[];          // the data grid's analyzers (calibration verification, method comparison)
  assayType: "quantitative" | "qualitative" | "semi_quantitative";
  categories: string[];               // qualitative categories or the semi-quantitative grade scale in use
  precisionMode: "simple" | "advanced";
  lotSampleType: "normal" | "abnormal" | "both";
  ptInstruments: string[];            // PT/INR Module 1: Instrument 1, then any added
  ptInstrument2: string;              // PT/INR Module 2's second instrument
  qc: { analytes: string[]; levels: string[]; analyzers: string[]; numRuns: number };
}
/** The form as it is now: the import keeps every field the file doesn't fill. */
export type CurrentForms = Partial<StudyForms> & { grid?: GridForm };

/** The kinds a study type offers, first one the default. */
export function importKindsFor(ctx: Pick<ImportContext, "studyType" | "assayType" | "precisionMode">): StudyImportKind[] {
  switch (ctx.studyType) {
    case "cal_ver": return ["cal_ver"];
    case "cal_ver_correlation": return ["cal_ver_correlation"];
    case "method_comparison": return [ctx.assayType === "quantitative" ? "method_comparison" : "qualitative"];
    case "precision": return [ctx.precisionMode === "advanced" ? "precision_nested" : "precision"];
    case "pt_coag": return ["pt_normals", "pt_two_instrument", "pt_lot_change"];
    case "lot_to_lot": case "qc_range": case "multi_analyte_coag": case "ref_interval": case "sensitivity": case "carryover":
    case "accuracy_bias": case "linearity": case "reportable_range": case "manual_diff": case "heparin_range":
      return [ctx.studyType];
    default: return [];
  }
}

// ── Fields and templates ─────────────────────────────────────────────────────────────────────────────────────────
export type FieldType = "number" | "whole" | "text" | "choice";
export interface ImportField {
  key: string;
  label: string;            // the form's name for it, used in the mapping question and in reasons
  header: string;           // the template's column heading
  example: string | number; // the template's example row
  type: FieldType;
  required: boolean;
  censored?: boolean;       // a number cell that takes "<5" or ">500", as the typed cell does
  choices?: Array<{ value: string; also?: string[] }>;  // a choice cell: these values (case and spaces aside)
  phi?: boolean;            // a text cell that can carry patient information
  keys: string[];           // heading words that map a column on their own
}
export interface ImportSpec {
  kind: StudyImportKind;
  title: string;
  fields: ImportField[];
  fills: string;            // what the import fills, and what it replaces
}

const num = (key: string, label: string, header: string, example: number, keys: string[], opts: Partial<ImportField> = {}): ImportField =>
  ({ key, label, header, example, type: "number", required: true, keys, ...opts });
const text = (key: string, label: string, header: string, example: string, keys: string[], opts: Partial<ImportField> = {}): ImportField =>
  ({ key, label, header, example, type: "text", required: false, keys, ...opts });
const choice = (key: string, label: string, header: string, choices: NonNullable<ImportField["choices"]>, keys: string[], opts: Partial<ImportField> = {}): ImportField =>
  ({ key, label, header, example: choices[0]?.value ?? "", type: "choice", required: true, choices, keys, ...opts });
const names = (list: string[]) => list.map((value) => ({ value }));

const LOT_CHOICES = [{ value: "Normal" }, { value: "Abnormal" }];
const SENS_CHOICES = [{ value: "Blank", also: ["LoB", "Blanks"] }, { value: "Low", also: ["LoD", "Low level", "Lowlevel"] }, { value: "LoQ", also: ["LoQ level"] }];
const CARRY_CHOICES = [{ value: "High", also: ["H"] }, { value: "Low", also: ["L"] }];
const QC_LOT_CHOICES = [{ value: "New", also: ["New lot"] }, { value: "Prior", also: ["Prior lot", "Old", "Old lot"] }];
const PLASMA_CHOICES = [{ value: "Fresh" }, { value: "Frozen" }];
const LEVEL_KEYS = ["level"];
const VALUE_KEYS = ["value", "result", "measured"];
const ID_KEYS = ["specimen", "sample"];

export function importSpec(kind: StudyImportKind, ctx: ImportContext): ImportSpec {
  const title = STUDY_IMPORT_KIND_LABEL[kind];
  const inst = (i: number, dflt: string) => ctx.instrumentNames[i] || dflt;
  switch (kind) {
    case "cal_ver": return {
      kind, title,
      fills: `Fills the data grid: each row's assigned value and the result for ${inst(0, "Instrument 1")}, replacing the grid.`,
      fields: [
        text("levelLabel", "Level label", "Level", "L1", ["level", "concentration", "tier"]),
        num("assigned", "Assigned/Expected value", "Assigned Value", 50, ["assigned", "expected", "target", "nominal", "known"]),
        num("measured", "Measured/Instrument result", "Measured Value", 51.2, ["measured", "instrument", "result", "observed", "actual"]),
      ],
    };
    case "cal_ver_correlation": {
      const analyzers = ctx.instrumentNames.length ? ctx.instrumentNames : ["Instrument 1", "Instrument 2"];
      return {
        kind, title,
        fills: `Fills the data grid: each level's label, its assigned value and the result on every analyzer (${analyzers.join(", ")}), replacing the grid.`,
        fields: [
          text("level", "Level label", "Level", "L1", ["level", "concentration", "tier"], { phi: true }),
          num("assigned", "Assigned/Expected value", "Assigned Value", 50, ["assigned", "expected", "target", "nominal", "known"], { censored: true }),
          ...analyzers.map((n, i) => num(`measured:${n}`, `${n} result`, n, +(51.2 - i * 0.4).toFixed(1), [n], { censored: true, required: i === 0 })),
        ],
      };
    }
    case "method_comparison": return {
      kind, title,
      fills: `Fills the data grid: each sample's result on ${inst(0, "Instrument 1")} and on ${inst(1, "Instrument 2")}, replacing the grid.`,
      fields: [
        text("sampleId", "Sample ID", "Sample ID", "S1", ["sample", "specimen", "id", "sample id", "specimen id"]),
        num("primary", "Primary instrument result", "Primary Result", 102.5, ["primary", "instrument 1", "method 1", "result 1", "reference"]),
        num("comparison", "Comparison instrument result", "Comparison Result", 101.8, ["comparison", "instrument 2", "method 2", "result 2", "test"]),
      ],
    };
    case "qualitative": {
      const cats = ctx.categories.length ? ctx.categories : ["Positive", "Negative"];
      const cmp = ctx.instrumentNames.slice(1);
      return {
        kind, title,
        fills: `Fills the data grid: each sample's label, the reference result (${inst(0, "Instrument 1")}) and each comparison result, replacing the grid. Results must be one of: ${cats.join(", ")}.`,
        fields: [
          text("sample", "Sample label", "Sample ID", "S1", ID_KEYS, { phi: true }),
          choice("reference", `Reference result (${inst(0, "Instrument 1")})`, `${inst(0, "Instrument 1")} (reference)`, names(cats), ["reference", inst(0, "Instrument 1")]),
          ...(cmp.length ? cmp : ["Instrument 2"]).map((n, i) => choice(`cmp:${n}`, `${n} result`, n, names(cats), [n], { required: i === 0 })),
        ],
      };
    }
    case "precision": return {
      kind, title,
      fills: "Fills each level's name and replicates (up to 3 levels), replacing the levels' values. Vendor claim, target, lots, units and comment stay as typed.",
      fields: [
        text("level", "Level", "Level", "Level 1 (Low)", LEVEL_KEYS, { phi: true }),
        num("value", "Value", "Value", 5.1, VALUE_KEYS, { censored: true }),
      ],
    };
    case "precision_nested": return {
      kind, title,
      fills: "Fills each level's day, run and replicate grid (up to 3 levels, 20 days, 3 runs a day, 5 replicates a run), replacing the levels' values.",
      fields: [
        text("level", "Level", "Level", "Level 1 (Low)", LEVEL_KEYS, { phi: true }),
        text("day", "Day", "Day", "1", ["day", "date"], { required: true }),
        text("run", "Run", "Run", "1", ["run"]),
        { key: "replicate", label: "Replicate", header: "Replicate", example: 1, type: "whole", required: false, keys: ["replicate", "rep"] },
        num("value", "Value", "Value", 5.1, VALUE_KEYS, { censored: true }),
      ],
    };
    case "lot_to_lot": return {
      kind, title,
      fills: ctx.lotSampleType === "both"
        ? "Fills the Normal and Abnormal cohorts' specimen pairs, replacing both. Lot numbers, dates, analyte and units stay as typed."
        : "Fills the specimen pairs, replacing them. Lot numbers, dates, analyte and units stay as typed.",
      fields: [
        text("specimen", "Specimen ID", "Specimen ID", "S001", ID_KEYS, { phi: true }),
        ...(ctx.lotSampleType === "both" ? [choice("cohort", "Cohort", "Cohort", LOT_CHOICES, ["cohort"])] : []),
        num("current", "Current lot result", "Current Lot", 300, ["current", "old"]),
        num("new", "New lot result", "New Lot", 305, ["new"]),
      ],
    };
    case "pt_normals": {
      const insts = ctx.ptInstruments.length ? ctx.ptInstruments : ["Instrument 1"];
      return {
        kind, title,
        fills: insts.length > 1
          ? `Fills Module 1's normal patient PT for each instrument named in the file (${insts.join(", ")}), replacing that instrument's values.`
          : `Fills Module 1's normal patient PT for ${insts[0]}, replacing its values.`,
        fields: [
          ...(insts.length > 1 ? [choice("instrument", "Instrument", "Instrument", names(insts), ["instrument", "analyzer"])] : []),
          num("pt", "PT (sec)", "PT (sec)", 11.8, ["pt", "value", "result"], { censored: true }),
        ],
      };
    }
    case "pt_two_instrument": {
      const a = ctx.ptInstruments[0] || "Instrument 1", b = ctx.ptInstrument2 || "Instrument 2";
      return {
        kind, title,
        fills: `Fills Module 2's pairs (${a} and ${b}), replacing them.`,
        fields: [num("x", `${a} PT (sec)`, `${a} PT (sec)`, 12.1, [a, "instrument 1"]), num("y", `${b} PT (sec)`, `${b} PT (sec)`, 12.3, [b, "instrument 2"])],
      };
    }
    case "pt_lot_change": return {
      kind, title,
      fills: "Fills Module 3's pairs (old lot and new lot), replacing them, and turns Module 3 on. The old lot number and dates stay as typed.",
      fields: [num("x", "Old lot PT (sec)", "Old Lot PT (sec)", 12.1, ["old"]), num("y", "New lot PT (sec)", "New Lot PT (sec)", 12.4, ["new"])],
    };
    case "qc_range": {
      const q = ctx.qc;
      const one = (list: string[]) => list.length === 1;
      return {
        kind, title,
        fills: "Fills the runs for each analyte, level and analyzer in the file (the prior lot's grid for rows marked Prior), replacing those runs only. The names must be ones already on the form.",
        fields: [
          choice("analyte", "Analyte", "Analyte", names(q.analytes), ["analyte", "test"], { required: !one(q.analytes), example: q.analytes[0] ?? "Glucose" }),
          choice("level", "Level", "Level", names(q.levels), ["level"], { required: !one(q.levels), example: q.levels[0] ?? "Normal" }),
          choice("analyzer", "Analyzer", "Analyzer", names(q.analyzers), ["analyzer", "instrument"], { required: !one(q.analyzers), example: q.analyzers[0] ?? "Instrument 1" }),
          choice("lot", "Lot (New or Prior)", "Lot", QC_LOT_CHOICES, ["lot"], { required: false }),
          num("value", "Value", "Value", 100, VALUE_KEYS),
        ],
      };
    }
    case "multi_analyte_coag": return {
      kind, title,
      fills: "Fills the specimen rows, replacing them. A specimen may have any of the three pairs. Lots, ISI, normal mean and TEa stay as typed.",
      fields: [
        text("specimen", "Specimen ID", "Specimen ID", "S001", ID_KEYS, { phi: true }),
        num("ptNew", "PT new lot (sec)", "PT New Lot (sec)", 12.1, ["pt new"], { required: false }),
        num("ptOld", "PT old lot (sec)", "PT Old Lot (sec)", 12.0, ["pt old"], { required: false }),
        num("apttNew", "aPTT new lot (sec)", "aPTT New Lot (sec)", 30.2, ["aptt new"], { required: false }),
        num("apttOld", "aPTT old lot (sec)", "aPTT Old Lot (sec)", 29.8, ["aptt old"], { required: false }),
        num("fibNew", "Fibrinogen new lot (mg/dL)", "Fibrinogen New Lot (mg/dL)", 301, ["fibrinogen new", "fib new"], { required: false }),
        num("fibOld", "Fibrinogen old lot (mg/dL)", "Fibrinogen Old Lot (mg/dL)", 296, ["fibrinogen old", "fib old"], { required: false }),
      ],
    };
    case "ref_interval": return {
      kind, title,
      fills: "Fills the specimen values (20 to 200), replacing them. Analyte, units and the reference range stay as typed.",
      fields: [text("specimen", "Specimen ID", "Specimen ID", "S001", ID_KEYS, { phi: true }), num("value", "Result value", "Value", 140, VALUE_KEYS, { censored: true })],
    };
    case "sensitivity": return {
      kind, title,
      fills: "Fills the blank replicates (LoB), the low-level replicates (LoD) and the LoQ levels, replacing each one the file has rows for.",
      fields: [
        choice("material", "Material (Blank, Low or LoQ)", "Material", SENS_CHOICES, ["material", "type"]),
        text("expected", "LoQ expected concentration", "LoQ Expected Concentration", "", ["expected", "concentration"]),
        text("sample", "Low-level sample", "Sample", "", ["sample"], { phi: true }),
        text("lot", "Lot", "Lot", "", ["lot"], { phi: true }),
        num("value", "Value", "Value", 0.1, VALUE_KEYS),
      ],
    };
    case "carryover": return {
      kind, title,
      fills: "Fills the specimen sequence (each row's material and result, in order), replacing it.",
      fields: [
        { key: "sequence", label: "Sequence", header: "Sequence", example: 1, type: "whole", required: false, keys: ["sequence", "order", "#"] },
        choice("material", "Material (High or Low)", "Material", CARRY_CHOICES, ["material", "type"]),
        num("value", "Measured value", "Value", 10.1, VALUE_KEYS),
      ],
    };
    case "accuracy_bias": case "linearity": case "reportable_range": return {
      kind, title,
      fills: `Fills each level's name, assigned value and replicates (up to ${kind === "accuracy_bias" ? 4 : 40} levels), replacing the levels. Analyte, units${kind === "accuracy_bias" ? "" : " and the claimed range"} stay as typed.`,
      fields: [
        text("level", "Level name", "Level", kind === "accuracy_bias" ? "QC Low" : "Level 1", LEVEL_KEYS, { required: true, phi: true }),
        num("assigned", "Assigned value", "Assigned Value", 40, ["assigned", "target", "expected"]),
        num("value", "Replicate value", "Value", 40.5, ["value", "replicate", "result", "measured"]),
      ],
    };
    case "manual_diff": return {
      kind, title,
      fills: "Fills the cell classes (name, manual count and reference %), replacing them. Cells counted and the reference source stay as typed.",
      fields: [
        text("name", "Cell class", "Cell Class", "Neutrophils", ["cell", "class"], { required: true }),
        { key: "count", label: "Manual count", header: "Manual Count", example: 58, type: "whole", required: true, keys: ["manual", "count"] },
        num("pct", "Reference %", "Reference %", 60.2, ["reference", "%", "pct", "percent"]),
      ],
    };
    case "heparin_range": return {
      kind, title,
      fills: "Fills the samples (patient code, anti-Xa, aPTT, INR, plasma), replacing them. Use a de-identified patient code, never a name or record number.",
      fields: [
        text("patientCode", "Patient code (de-identified)", "Patient Code (de-identified)", "P01", ["patient", "code"], { required: true, phi: true }),
        num("antiXa", "Anti-Xa (IU/mL)", "Anti-Xa (IU/mL)", 0.45, ["anti-xa", "antixa", "xa"]),
        num("aptt", "aPTT (sec)", "aPTT (sec)", 72, ["aptt"]),
        num("inr", "INR", "INR", 1.1, ["inr"], { required: false }),
        choice("plasma", "Plasma (Fresh or Frozen)", "Plasma", PLASMA_CHOICES, ["plasma"], { required: false }),
      ],
    };
  }
}

/** The template: the spec's headings and its example row. */
export function templateOf(spec: ImportSpec): { headers: string[]; example: Array<string | number> } {
  return { headers: spec.fields.map((f) => f.header), example: spec.fields.map((f) => f.example) };
}
export function templateFileName(spec: ImportSpec, ext: "csv" | "xlsx"): string {
  return `VeritaCheck_Import_Template_${spec.title.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "")}.${ext}`;
}
const csvCell = (v: unknown): string => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
/** The CSV template: the heading row, then the example row with EXAMPLE_NOTE in the cell after its last column. */
export function templateCsv(spec: ImportSpec): string {
  const t = templateOf(spec);
  return [t.headers.map(csvCell).join(","), [...t.example, EXAMPLE_NOTE].map(csvCell).join(",")].join("\r\n") + "\r\n";
}
/** The Excel template, built with the ExcelJS module the caller loaded (CLAUDE.md section 6 styling on the Data sheet). */
export async function templateWorkbook(ExcelJS: any, spec: ImportSpec): Promise<ArrayBuffer> {
  const t = templateOf(spec);
  const wb = new ExcelJS.Workbook();
  wb.creator = "VeritaCheck";
  const ws = wb.addWorksheet("Data", { views: [{ state: "frozen", xSplit: 1, ySplit: 1, activeCell: "A2" }] });
  const border = { top: { style: "thin", color: { argb: "FFD0D0D0" } }, left: { style: "thin", color: { argb: "FFD0D0D0" } }, bottom: { style: "thin", color: { argb: "FFD0D0D0" } }, right: { style: "thin", color: { argb: "FFD0D0D0" } } };
  ws.columns = spec.fields.map((f) => ({ width: Math.max(14, f.header.length + 4), style: f.type === "text" || f.type === "choice" ? { numFmt: "@" } : {} }));
  const head = ws.addRow(t.headers);
  head.height = 20;
  head.eachCell((c: any) => {
    c.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF01696F" } };
    c.alignment = { vertical: "middle", wrapText: true };
    c.border = border;
  });
  const ex = ws.addRow([...t.example, EXAMPLE_NOTE]);
  ex.eachCell((c: any, col: number) => {
    c.font = { name: "Calibri", size: 10, italic: true, color: { argb: col > t.headers.length ? "FF964219" : "FF7A7974" } };
    c.alignment = { vertical: "middle", wrapText: col <= t.headers.length };
    if (col <= t.headers.length) c.border = border;
  });
  ws.getColumn(t.headers.length + 1).width = 58;
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: t.headers.length } };
  const help = wb.addWorksheet("How to use");
  help.getColumn(1).width = 110;
  [
    `VeritaCheck® import template: ${spec.title}`,
    "",
    "1. Type or paste your results on the Data sheet, one row per result, under the headings in row 1. Keep the headings.",
    "2. Replace the example in row 2 with your own results, or delete that row. A row that still carries the example note is left out.",
    "3. Numbers only in number columns: use a point for decimals (12.5), no thousands commas, and no units in the cell.",
    "4. Use sample or specimen numbers, never patient names, medical record numbers or dates of birth.",
    "5. On the VeritaCheck® entry form choose Import from CSV / Excel, pick this file, check the columns and the preview, then import.",
    "",
    `What the import does: ${spec.fills}`,
    "Nothing is saved until you choose Run Study or Save Draft on the form.",
  ].forEach((line, i) => { const r = help.addRow([line]); r.getCell(1).font = { name: "Calibri", size: i === 0 ? 12 : 10, bold: i === 0, color: { argb: "FF28251D" } }; r.getCell(1).alignment = { wrapText: true }; });
  return wb.xlsx.writeBuffer();
}

// ── Reading a file ───────────────────────────────────────────────────────────────────────────────────────────────
export interface SheetRow { number: number; cells: Cell[]; example: boolean }
export interface ImportSheet { headers: string[]; rows: SheetRow[] }

const isBlankCell = (c: Cell | undefined) => c === null || c === undefined || (typeof c === "string" && c.trim() === "");
export const isExampleRow = (cells: Cell[]) => cells.some((c) => typeof c === "string" && /^example row\b/i.test(c.trim()));

/** An ExcelJS cell value as a Cell: a formula reads as its result, rich text and links as their text. */
export function excelCellValue(v: any): Cell {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return v;
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return String(v);
  if (v instanceof Date) {
    if (!Number.isFinite(v.getTime())) return { error: "#VALUE!" };
    const p = (n: number) => String(n).padStart(2, "0");
    return { date: `${v.getUTCFullYear()}-${p(v.getUTCMonth() + 1)}-${p(v.getUTCDate())}`, time: "" };
  }
  if (typeof v === "object") {
    if ("formula" in v || "sharedFormula" in v) return excelCellValue(v.result);
    if (Array.isArray(v.richText)) return v.richText.map((t: any) => String(t?.text ?? "")).join("");
    if ("error" in v) return { error: String(v.error) };
    if ("text" in v) return excelCellValue(v.text);
  }
  return String(v);
}

function sheetFromRows(rows: Array<{ number: number; cells: Cell[] }>): ImportSheet | { error: string } {
  const headerAt = rows.findIndex((r) => r.cells.some((c) => !isBlankCell(c)));
  if (headerAt < 0) return { error: "File must contain at least a header row and one data row." };
  const head = rows[headerAt].cells;
  let width = head.length;
  while (width > 0 && isBlankCell(head[width - 1])) width--;
  const headers = headerLabels(head, width);
  const body = rows.slice(headerAt + 1).filter((r) => r.cells.some((c) => !isBlankCell(c)));
  if (body.length === 0) return { error: "File must contain at least a header row and one data row." };
  if (body.length > IMPORT_MAX_ROWS) return { error: `The file has more than ${IMPORT_MAX_ROWS.toLocaleString("en-US")} rows. Split it and import each part.` };
  return { headers, rows: body.map((r) => ({ number: r.number, cells: r.cells, example: isExampleRow(r.cells) })) };
}

/** A CSV, TSV or text file (any of , ; tab | as the separator, RFC 4180 quoting). Row numbers are the file's lines. */
export function csvSheet(text: string): ImportSheet | { error: string } {
  const grid = parseDelimited(text, csvDelimiter(text), IMPORT_MAX_ROWS + 60);
  return sheetFromRows(grid.map((cells, i) => ({ number: i + 1, cells: cells.map((c) => c.trim()) })));
}
/** The first sheet of an ExcelJS workbook. Row numbers are the sheet's. */
export function workbookSheet(workbook: any): ImportSheet | { error: string } {
  const sheet = workbook?.worksheets?.[0];
  if (!sheet) return { error: "Excel file contains no sheets." };
  const rows: Array<{ number: number; cells: Cell[] }> = [];
  sheet.eachRow({ includeEmpty: false }, (row: any, number: number) => {
    const values = (row.values as any[]) || [];
    rows.push({ number, cells: values.slice(1).map(excelCellValue) });
  });
  return sheetFromRows(rows);
}

// The reading the three older imports have always used, kept as it was (VeritaCheckPage before B14c): lines split on line
// breaks with blank lines dropped, a comma separator unless the heading line has none and has a tab, every cell trimmed,
// rows numbered by their place among the non-blank rows; Excel cells read as text through String().
export function legacyCsvSheet(text: string): ImportSheet | { error: string } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return { error: "File must contain at least a header row and one data row." };
  let delimiter = ",";
  const commaCount = (lines[0].match(/,/g) || []).length;
  if (commaCount === 0) {
    const tabCount = (lines[0].match(/\t/g) || []).length;
    if (tabCount > 0) delimiter = "\t";
  }
  const parseLine = (line: string) => {
    const cells: string[] = [];
    let current = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"' && line[i + 1] === '"') { current += '"'; i++; }
        else if (ch === '"') { inQuotes = false; }
        else { current += ch; }
      } else {
        if (ch === '"') { inQuotes = true; }
        else if (ch === delimiter) { cells.push(current.trim()); current = ""; }
        else { current += ch; }
      }
    }
    cells.push(current.trim());
    return cells;
  };
  const headers = parseLine(lines[0]);
  const rows = lines.slice(1).map(parseLine).filter((r) => r.some((c) => c.trim()));
  return { headers, rows: rows.map((cells, i) => ({ number: i + 2, cells, example: isExampleRow(cells) })) };
}
export function legacyWorkbookSheet(workbook: any): ImportSheet | { error: string } {
  const sheet = workbook?.worksheets?.[0];
  if (!sheet) return { error: "Excel file contains no sheets." };
  // ExcelJS row.values is 1-indexed; slot 0 is undefined. Slice it off.
  const rawRows: any[][] = [];
  sheet.eachRow({ includeEmpty: false }, (row: any) => {
    const values = row.values as any[];
    rawRows.push(values.slice(1).map((v) => (v == null ? "" : v)));
  });
  if (rawRows.length < 2) return { error: "File must contain at least a header row and one data row." };
  const headers = rawRows[0].map((c: any) => String(c ?? "").trim());
  const rows = rawRows.slice(1)
    .map((r) => ({ cells: headers.map((_, i) => String(r[i] ?? "").trim()), example: isExampleRow(r.map((c) => (typeof c === "string" ? c : ""))) }))
    .filter((r) => r.cells.some((c) => c));
  return { headers, rows: rows.map((r, i) => ({ number: i + 2, cells: r.cells, example: r.example })) };
}

// ── The mapping ──────────────────────────────────────────────────────────────────────────────────────────────────
export type ImportMapping = Record<string, string>;
const headingKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9%#]+/g, " ").trim();

/** Columns chosen on their own: the template's heading first, then the field's words. */
export function autoMapping(spec: ImportSpec, headers: string[]): ImportMapping {
  if (spec.kind === "cal_ver" || spec.kind === "method_comparison") return legacyAutoMapping(spec.kind, headers);
  const out: ImportMapping = {};
  const used = new Set<string>();
  for (const f of spec.fields) {
    const exact = headers.find((h) => !used.has(h) && nameKey(h) === nameKey(f.header));
    if (exact) { out[f.key] = exact; used.add(exact); }
  }
  for (const f of spec.fields) {
    if (out[f.key]) continue;
    const hit = headers.find((h) => !used.has(h) && f.keys.some((k) => k && headingKey(h).includes(headingKey(k))));
    if (hit) { out[f.key] = hit; used.add(hit); }
  }
  return out;
}
// The older imports' own keywords and order (unchanged).
function legacyAutoMapping(kind: "cal_ver" | "method_comparison", headers: string[]): ImportMapping {
  const autoMap: ImportMapping = {};
  const lowerHeaders = headers.map((h) => h.toLowerCase());
  if (kind === "method_comparison") {
    const primaryKeys = ["primary", "instrument 1", "method 1", "result 1", "reference"];
    const compKeys = ["comparison", "instrument 2", "method 2", "result 2", "test"];
    const sampleKeys = ["sample", "specimen", "id", "sample id", "specimen id"];
    for (let i = 0; i < lowerHeaders.length; i++) {
      const h = lowerHeaders[i];
      if (!autoMap.primary && primaryKeys.some((k) => h.includes(k))) autoMap.primary = headers[i];
      if (!autoMap.comparison && compKeys.some((k) => h.includes(k))) autoMap.comparison = headers[i];
      if (!autoMap.sampleId && sampleKeys.some((k) => h.includes(k))) autoMap.sampleId = headers[i];
    }
    if (!autoMap.primary || !autoMap.comparison) {
      const resultCols = headers.filter((_, i) => lowerHeaders[i].includes("result") || lowerHeaders[i].includes("value"));
      if (resultCols.length >= 2) {
        if (!autoMap.primary) autoMap.primary = resultCols[0];
        if (!autoMap.comparison) autoMap.comparison = resultCols[1];
      }
    }
  } else {
    const assignedKeys = ["assigned", "expected", "target", "nominal", "known"];
    const measuredKeys = ["measured", "instrument", "result", "observed", "actual"];
    const levelKeys = ["level", "concentration", "tier"];
    for (let i = 0; i < lowerHeaders.length; i++) {
      const h = lowerHeaders[i];
      if (!autoMap.assigned && assignedKeys.some((k) => h.includes(k))) autoMap.assigned = headers[i];
      if (!autoMap.measured && measuredKeys.some((k) => h.includes(k))) autoMap.measured = headers[i];
      if (!autoMap.levelLabel && levelKeys.some((k) => h.includes(k))) autoMap.levelLabel = headers[i];
    }
  }
  return autoMap;
}

/** The mapping to start from: the laboratory's last one for this kind where its columns are in the file, the rest chosen on their own. */
export function startingMapping(spec: ImportSpec, headers: string[], remembered: ImportMapping | null | undefined): { mapping: ImportMapping; fromRemembered: number } {
  const auto = autoMapping(spec, headers);
  if (!remembered) return { mapping: auto, fromRemembered: 0 };
  const keys = new Set(spec.fields.map((f) => f.key));
  const kept = Object.entries(remembered).filter(([k, h]) => keys.has(k) && headers.includes(h));
  const taken = new Set(kept.map(([, h]) => h));
  const mapping: ImportMapping = {};
  for (const [k, h] of Object.entries(auto)) if (!taken.has(h)) mapping[k] = h;
  for (const [k, h] of kept) mapping[k] = h;
  return { mapping, fromRemembered: kept.length };
}

/** What is wrong with a mapping before rows are read: a required field with no column, a column chosen twice. */
export function mappingProblems(spec: ImportSpec, headers: string[], m: ImportMapping): string[] {
  if (spec.kind === "method_comparison" || spec.kind === "cal_ver") {
    const errors: string[] = [];
    if (spec.kind === "method_comparison") {
      if (!m.primary) errors.push("Please select the Primary instrument column.");
      if (!m.comparison) errors.push("Please select the Comparison instrument column.");
      if (m.primary && m.comparison && m.primary === m.comparison) errors.push("Primary and Comparison columns must be different.");
    } else {
      if (!m.assigned) errors.push("Please select the Assigned/Expected value column.");
      if (!m.measured) errors.push("Please select the Measured/Instrument result column.");
      if (m.assigned && m.measured && m.assigned === m.measured) errors.push("Assigned and Measured columns must be different.");
    }
    return errors;
  }
  const errors: string[] = [];
  for (const f of spec.fields) {
    const h = m[f.key];
    if (h && !headers.includes(h)) errors.push(`The file has no column named "${h}".`);
    else if (!h && f.required) errors.push(`Choose the column that holds ${f.label}.`);
  }
  const seen = new Map<string, string>();
  for (const f of spec.fields) {
    const h = m[f.key];
    if (!h) continue;
    if (seen.has(h)) errors.push(`The column "${h}" is chosen for both ${seen.get(h)} and ${f.label}.`);
    else seen.set(h, f.label);
  }
  if (spec.kind === "multi_analyte_coag" && !spec.fields.some((f) => f.type === "number" && m[f.key])) errors.push("Choose at least one result column.");
  return errors;
}

// ── Reading values ───────────────────────────────────────────────────────────────────────────────────────────────
const PLAIN_NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
export type ReadValue = { value: number } | { censored: CensoredPoint } | { error: string; missing?: boolean };

/** A number cell, strictly: a plain number, or (where `censored`) "<x" / ">x". Anything else says why it isn't one. */
export function readNumberCell(c: Cell | undefined, censored = false): ReadValue {
  if (isBlankCell(c)) return { error: "is missing", missing: true };
  if (typeof c === "number") return Number.isFinite(c) ? { value: Number(c.toPrecision(15)) } : { error: "is not a number" };
  if (c && typeof c === "object") return "error" in c ? { error: `shows ${c.error}` } : { error: `holds a date (${c.date}), not a number` };
  const t = String(c).trim();
  const shown = `"${t.length > 30 ? `${t.slice(0, 30)}...` : t}"`;
  if (/^[<>]/.test(t)) {
    const body = t.slice(1).trim();
    if (!PLAIN_NUMBER.test(body)) return { error: `${shown} is not a number` };
    if (!censored) return { error: `${shown} is a less-than or greater-than result; this column takes plain numbers` };
    return { censored: { censored: true, censor_direction: t[0] === "<" ? "below" : "above", censor_value: Number(body) } };
  }
  if (PLAIN_NUMBER.test(t)) return { value: Number(t) };
  if (/^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) return { error: `${shown} has a comma; write numbers with no thousands separator and a point for decimals` };
  if (/^[+-]?\d*,\d+$/.test(t)) return { error: `${shown} uses a comma as the decimal mark; write it with a point (${t.replace(",", ".")})` };
  if (/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*[^\d\s.,+-]/.test(t)) return { error: `${shown} has units or text after the number; put only the number in the cell` };
  return { error: `${shown} is not a number` };
}
function readWhole(c: Cell | undefined): { value: number } | { error: string; missing?: boolean } {
  const r = readNumberCell(c, false);
  if ("error" in r) return r;
  if (!("value" in r) || !Number.isInteger(r.value) || r.value < 0) return { error: `"${cellText(c as Cell)}" is not a whole number` };
  return r;
}

export type ParsedValue = number | CensoredPoint | string | null;
export interface ParsedRow { row: number; v: Record<string, ParsedValue>; shown: Record<string, string> }
export interface RowProblem { row: number; reason: string }

/** Each data row's mapped cells, read by field, or the first reason the row can't be used. */
function readRows(spec: ImportSpec, sheet: ImportSheet, m: ImportMapping): { rows: ParsedRow[]; problems: RowProblem[]; example: number[]; read: number } {
  const rows: ParsedRow[] = [];
  const problems: RowProblem[] = [];
  const example: number[] = [];
  let read = 0;
  const cols = spec.fields.map((f) => ({ f, i: m[f.key] ? sheet.headers.indexOf(m[f.key]) : -1 }));
  for (const r of sheet.rows) {
    if (r.example) { example.push(r.number); continue; }
    if (cols.every(({ i }) => i < 0 || isBlankCell(r.cells[i]))) continue; // nothing in the chosen columns
    read++;
    const v: Record<string, ParsedValue> = {};
    const shown: Record<string, string> = {};
    let problem: string | null = null;
    for (const { f, i } of cols) {
      if (problem) break;
      const c = i >= 0 ? r.cells[i] : null;
      shown[f.key] = cellText(c ?? null);
      if (i < 0 || isBlankCell(c)) {
        v[f.key] = null;
        if (i >= 0 && f.required) problem = `${f.label} is missing.`;
        continue;
      }
      if (f.type === "number") {
        const n = readNumberCell(c, !!f.censored);
        if ("error" in n) problem = `${f.label} ${n.error}.`;
        else v[f.key] = "value" in n ? n.value : n.censored;
      } else if (f.type === "whole") {
        const n = readWhole(c);
        if ("error" in n) problem = `${f.label} ${n.error}.`;
        else v[f.key] = n.value;
      } else {
        const t = cellText(c);
        if (t.length > IMPORT_TEXT_MAX) problem = `${f.label} is longer than ${IMPORT_TEXT_MAX} characters.`;
        else if (f.type === "choice") {
          const hit = f.choices!.find((ch) => [ch.value, ...(ch.also ?? [])].some((a) => nameKey(a) === nameKey(t)));
          if (!hit) problem = f.choices!.length
            ? `${f.label} "${t}" is not one this study has (${f.choices!.map((ch) => ch.value).join(", ")}).`
            : `${f.label} "${t}" is not on the form; add the study's ${f.label.toLowerCase()} names on the form first.`;
          else v[f.key] = hit.value;
        } else v[f.key] = t;
      }
    }
    if (problem) problems.push({ row: r.number, reason: problem });
    else rows.push({ row: r.number, v, shown });
  }
  return { rows, problems, example, read };
}

// ── The preview and the form it builds ──────────────────────────────────────────────────────────────────────────
/** What the page applies: forms through applyStudyForms (as Edit), and the parts kept outside it. */
export interface ImportedForms {
  forms: StudyFormsRead;
  pt?: { module1?: Array<{ index: number; values: EntryCell[] }>; module2?: PairRow[]; module3?: PairRow[] };
  manualDiff?: Array<{ name: string; manualCount: string; referencePct: string }>;
  heparin?: Array<{ patientCode: string; antiXa: string; aptt: string; inr: string; plasma: "fresh" | "frozen" }>;
}
export interface ImportPreview {
  kind: StudyImportKind;
  rowsRead: number;
  used: ParsedRow[];
  rejected: RowProblem[];
  exampleRows: number[];
  warnings: string[];
  blocking: boolean;          // the older imports: any row that can't be used stops the import, as before
  have: number;               // entries the import gives, counted the way the form counts them
  need: number;               // the form's minimum before Run Study (studyMinimums.ts)
  unit: string;
  result: ImportedForms;
}

const cellOf = (v: ParsedValue): EntryCell => (typeof v === "number" ? v : isCensored(v) ? v : null);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const pad3 = (n: number) => `S${String(n).padStart(3, "0")}`;
const filledCount = (vals: EntryCell[]) => vals.filter((x) => isNum(x) || isCensored(x)).length;
const smallestAtLeast = (options: number[], n: number) => options.find((o) => o >= n) ?? n;

/** Reads the rows under a mapping and builds what the import would fill. */
export function previewImport(spec: ImportSpec, ctx: ImportContext, sheet: ImportSheet, m: ImportMapping, current: CurrentForms, fileName = ""): ImportPreview {
  const warnings = phiWarnings(spec, sheet, m, fileName);
  if (spec.kind === "cal_ver" || spec.kind === "method_comparison") return legacyPreview(spec, ctx, sheet, m, warnings);
  const { rows, problems, example, read } = readRows(spec, sheet, m);
  const built = build(spec, ctx, rows, current, m);
  const rejected = [...problems, ...built.rejected].sort((a, b) => a.row - b.row);
  const rejectedRows = new Set(built.rejected.map((p) => p.row));
  return {
    kind: spec.kind, rowsRead: read, used: rows.filter((r) => !rejectedRows.has(r.row)), rejected, exampleRows: example, warnings,
    blocking: false, have: built.have, need: built.need, unit: built.unit, result: built.result,
  };
}

function phiWarnings(spec: ImportSpec, sheet: ImportSheet, m: ImportMapping, fileName: string): string[] {
  const out: string[] = [];
  const nameHit = detectPhi(fileName);
  if (nameHit.length) out.push(`The file's name looks like it holds patient information (${nameHit.join(", ").toLowerCase()}). Rename the file before you keep it.`);
  const phiFields = spec.fields.filter((f) => f.phi || (spec.kind === "method_comparison" && f.key === "sampleId") || (spec.kind === "cal_ver" && f.key === "levelLabel"));
  for (const f of phiFields) {
    const h = m[f.key];
    if (!h) continue;
    const head = patientColumn([h]);
    if (head) out.push(`The column "${h}", chosen for ${f.label}, is headed like patient information. Use sample or specimen numbers only.`);
    const i = sheet.headers.indexOf(h);
    let shown = 0;
    for (const r of sheet.rows) {
      if (r.example || i < 0) continue;
      const hit = detectPhi(cellText(r.cells[i] ?? null));
      if (!hit.length) continue;
      if (shown < 5) out.push(`Row ${r.number}, ${f.label}: looks like a ${hit.join(" and a ").toLowerCase()}. Use a sample or specimen number instead.`);
      shown++;
    }
    if (shown > 5) out.push(`${shown - 5} more rows in ${f.label} look like patient information.`);
  }
  return out;
}

// The older imports' checks and fill: any row with a value that can't be used stops the import (its reasons listed),
// negative values warned, and the grid filled from the good rows and padded to 3 rows. Values are read strictly, as every
// other kind reads them (owner, 2026-12-01): main took them with parseFloat, so "1,5" went in as 1 and "5 mg/dL" as 5.
// A "<x" or ">x" is taken as the grid takes it typed.
const MIN_GRID_ROWS = 3;
function legacyPreview(spec: ImportSpec, ctx: ImportContext, sheet: ImportSheet, m: ImportMapping, warnings: string[]): ImportPreview {
  const kind = spec.kind as "cal_ver" | "method_comparison";
  const mc = kind === "method_comparison";
  const priKey = mc ? "primary" : "assigned", secKey = mc ? "comparison" : "measured";
  const labelOf = (k: string) => spec.fields.find((f) => f.key === k)!.label;
  const priIdx = sheet.headers.indexOf(m[priKey]!);
  const secIdx = sheet.headers.indexOf(m[secKey]!);
  const idIdx = (mc ? m.sampleId : m.levelLabel) ? sheet.headers.indexOf((mc ? m.sampleId : m.levelLabel)!) : -1;
  const priName = mc ? "Primary" : "Assigned", secName = mc ? "Comparison" : "Measured";
  const rejected: RowProblem[] = [];
  const legacyWarnings: string[] = [];
  const used: ParsedRow[] = [];
  const exampleRows: number[] = [];
  const cellOfRead = (n: ReadValue): EntryCell => ("value" in n ? n.value : "censored" in n ? n.censored : null);
  let read = 0;
  for (const r of sheet.rows) {
    if (r.example) { exampleRows.push(r.number); continue; }
    read++;
    const priVal = String(r.cells[priIdx] ?? "").trim();
    const secVal = String(r.cells[secIdx] ?? "").trim();
    if (!priVal && !secVal) { rejected.push({ row: r.number, reason: "No values in the chosen columns; left out." }); continue; }
    const pri = readNumberCell(priVal, true), sec = readNumberCell(secVal, true);
    const reasons: string[] = [];
    if ("error" in pri) reasons.push(`${labelOf(priKey)} ${pri.error}.`);
    else if ("value" in pri && pri.value < 0) legacyWarnings.push(`Row ${r.number}: Negative value (${priVal}) in ${priName} column.`);
    if ("error" in sec) reasons.push(`${labelOf(secKey)} ${sec.error}.`);
    else if ("value" in sec && sec.value < 0) legacyWarnings.push(`Row ${r.number}: Negative value (${secVal}) in ${secName} column.`);
    if (reasons.length) { reasons.forEach((reason) => rejected.push({ row: r.number, reason })); continue; }
    used.push({ row: r.number, v: { pri: cellOfRead(pri), sec: cellOfRead(sec) }, shown: { id: idIdx >= 0 ? String(r.cells[idIdx] ?? "") : "", pri: priVal, sec: secVal } });
  }
  const names = ctx.instrumentNames;
  let points: EntryDataPoint[];
  if (mc) {
    const inst1 = names[0] || "Instrument 1";
    const inst2 = names[1] || "Instrument 2";
    points = used.map((row, i) => ({
      level: i + 1,
      expectedValue: null,
      instrumentValues: { [inst1]: row.v.pri as EntryCell, [inst2]: row.v.sec as EntryCell, ...Object.fromEntries(names.slice(2).map((n) => [n, null])) },
    }));
  } else {
    const inst1 = names[0] || "Instrument 1";
    points = used.map((row, i) => ({
      level: i + 1,
      expectedValue: row.v.pri as EntryCell,
      instrumentValues: { [inst1]: row.v.sec as EntryCell, ...Object.fromEntries(names.slice(1).map((n) => [n, null])) },
    }));
  }
  while (points.length < MIN_GRID_ROWS) points.push({ level: points.length + 1, expectedValue: null, instrumentValues: Object.fromEntries(names.map((n) => [n, null])) });
  const blocking = rejected.some((p) => !p.reason.startsWith("No values"));
  const has = (v: unknown) => v !== null && v !== undefined;
  const have = mc ? points.filter((dp) => names.filter((n) => has(dp.instrumentValues[n])).length >= 2).length
    : points.filter((dp) => has(dp.expectedValue) && names.some((n) => has(dp.instrumentValues[n]))).length;
  return {
    kind, rowsRead: read, used, rejected, exampleRows, warnings: [...warnings, ...legacyWarnings.slice(0, 5)], blocking,
    have, need: minFilledFor(ctx.studyType), unit: mc ? "sample" : "level", result: { forms: { grid: { points } } },
  };
}

interface Built { result: ImportedForms; rejected: RowProblem[]; have: number; need: number; unit: string }

function build(spec: ImportSpec, ctx: ImportContext, rows: ParsedRow[], current: CurrentForms, m: ImportMapping): Built {
  const rejected: RowProblem[] = [];
  const reject = (row: ParsedRow, reason: string) => rejected.push({ row: row.row, reason });
  switch (spec.kind) {
    case "cal_ver_correlation": {
      // Every analyzer the study has, one column each; the level label kept as the grid keeps a typed one (customLabel).
      const names = ctx.instrumentNames;
      const points: EntryDataPoint[] = rows.map((r, i) => ({
        level: i + 1, expectedValue: cellOf(r.v.assigned),
        instrumentValues: Object.fromEntries(names.map((n) => [n, cellOf(r.v[`measured:${n}`] ?? null)])),
        ...(typeof r.v.level === "string" && r.v.level ? { customLabel: r.v.level } : {}),
      }));
      while (points.length < MIN_GRID_ROWS) points.push({ level: points.length + 1, expectedValue: null, instrumentValues: Object.fromEntries(names.map((n) => [n, null])) });
      const have = points.filter((dp) => dp.expectedValue !== null && names.filter((n) => dp.instrumentValues[n] != null).length >= 2).length;
      return { result: { forms: { grid: { points } } }, rejected, have, need: minFilledFor("cal_ver_correlation"), unit: "level" };
    }
    case "qualitative": {
      const names = ctx.instrumentNames;
      const cmp = spec.fields.filter((f) => f.key.startsWith("cmp:") && m[f.key]).map((f) => f.key.slice(4));
      const ok = rows.filter((r) => (cmp.some((n) => r.v[`cmp:${n}`]) ? true : (reject(r, "No comparison result on this row."), false)));
      const points: EntryDataPoint[] = ok.map((r, i) => ({
        level: i + 1, expectedValue: null,
        instrumentValues: Object.fromEntries(names.map((n) => [n, null])),
        expectedCategory: r.v.reference as string,
        instrumentCategories: Object.fromEntries(names.slice(1).map((n) => [n, (r.v[`cmp:${n}`] as string) ?? null])),
        ...(typeof r.v.sample === "string" && r.v.sample ? { customLabel: r.v.sample } : {}),
      }));
      while (points.length < MIN_GRID_ROWS) points.push({ level: points.length + 1, expectedValue: null, instrumentValues: Object.fromEntries(names.map((n) => [n, null])) });
      const have = points.filter((dp) => dp.expectedCategory && names.slice(1).some((n) => dp.instrumentCategories?.[n])).length;
      return { result: { forms: { grid: { points } } }, rejected, have, need: minFilledFor("method_comparison"), unit: "sample" };
    }
    case "precision": case "precision_nested": {
      const base = current.precision ?? blankPrecision();
      const order: string[] = [];
      const levelOf = (r: ParsedRow): number => {
        const name = typeof r.v.level === "string" && r.v.level ? r.v.level : (order[0] ?? base.levelNames[0] ?? PRECISION_LEVEL_NAMES[0]);
        let i = order.findIndex((n) => nameKey(n) === nameKey(name));
        if (i < 0) {
          if (order.length >= 3) { reject(r, `The form takes up to 3 levels; "${name}" would be a fourth.`); return -1; }
          order.push(name); i = order.length - 1;
        }
        return i;
      };
      const levelNames = (n: number) => [0, 1, 2].map((i) => order[i] ?? base.levelNames[i] ?? PRECISION_LEVEL_NAMES[i]);
      if (spec.kind === "precision") {
        const values: EntryCell[][] = [[], [], []];
        for (const r of rows) { const i = levelOf(r); if (i >= 0) values[i].push(cellOf(r.v.value)); }
        const levels = Math.max(1, order.length);
        const longest = Math.max(0, ...values.map((v) => v.length));
        const form = { ...base, mode: "simple" as const, levels, levelNames: levelNames(levels), values, reps: smallestAtLeast(PRECISION_REP_OPTIONS, longest), importSource: null };
        const have = values.slice(0, levels).filter((v) => filledCount(v) >= 3).length;
        return { result: { forms: { precision: form } }, rejected, have, need: minFilledFor("precision", levels), unit: "level" };
      }
      // Day, run, replicate: days and runs by their labels in the order the file first gives them.
      const dayOrder: string[] = [], runOrder: string[] = [];
      const indexOf = (list: string[], label: string, max: number, what: string, r: ParsedRow): number => {
        let i = list.findIndex((x) => nameKey(x) === nameKey(label));
        if (i >= 0) return i;
        if (list.length >= max) { reject(r, `The form takes up to ${max} ${what}; "${label}" would be one more.`); return -1; }
        list.push(label); return list.length - 1;
      };
      const cells = new Map<string, EntryCell>();
      const nextRep = new Map<string, number>();
      let maxRep = 0;
      for (const r of rows) {
        const li = levelOf(r); if (li < 0) continue;
        const di = indexOf(dayOrder, String(r.v.day), 20, "days", r); if (di < 0) continue;
        const ri = indexOf(runOrder, typeof r.v.run === "string" && r.v.run ? r.v.run : "1", 3, "runs a day", r); if (ri < 0) continue;
        const group = `${li}|${di}|${ri}`;
        let rep: number;
        if (typeof r.v.replicate === "number") rep = r.v.replicate - 1;
        else rep = nextRep.get(group) ?? 0;
        if (rep < 0 || rep >= 5) { reject(r, "The form takes replicates 1 to 5 in a run."); continue; }
        const key = `${group}|${rep}`;
        if (cells.has(key)) { reject(r, `A second value for ${order[li]}, day ${dayOrder[di]}, run ${runOrder[ri]}, replicate ${rep + 1}.`); continue; }
        cells.set(key, cellOf(r.v.value));
        nextRep.set(group, Math.max(nextRep.get(group) ?? 0, rep + 1));
        maxRep = Math.max(maxRep, rep + 1);
      }
      const levels = Math.max(1, order.length), days = Math.max(1, dayOrder.length), runs = Math.max(1, runOrder.length), reps = Math.max(1, maxRep);
      const advancedData: EntryCell[][][] = [0, 1, 2].map((li) => li >= levels ? [] : Array.from({ length: days }, (_, di) =>
        Array.from({ length: runs * reps }, (_, ci) => cells.get(`${li}|${di}|${Math.floor(ci / reps)}|${ci % reps}`) ?? null)));
      const form = { ...base, mode: "advanced" as const, levels, levelNames: levelNames(levels), days, runsPerDay: runs, replicatesPerRun: reps, advancedData, importSource: null };
      const have = advancedData.slice(0, levels).filter((d) => filledCount(d.flat()) >= 3).length;
      return { result: { forms: { precision: form } }, rejected, have, need: minFilledFor("precision", levels), unit: "level" };
    }
    case "lot_to_lot": {
      const base = current.lot_to_lot ?? blankLotToLot(ctx.lotSampleType);
      const both = ctx.lotSampleType === "both";
      const normal: StudyForms["lot_to_lot"]["data"] = [], abnormal: StudyForms["lot_to_lot"]["data"] = [];
      for (const r of rows) {
        const list = both && r.v.cohort === "Abnormal" ? abnormal : normal;
        if (list.length >= 100) { reject(r, "The form takes up to 100 specimens."); continue; }
        const cohort = list === abnormal ? "Abnormal" as const : "Normal" as const;
        list.push({ specimenId: typeof r.v.specimen === "string" && r.v.specimen ? r.v.specimen : pad3(list.length + 1), currentLot: r.v.current as number, newLot: r.v.new as number, cohort });
      }
      const n = Math.max(3, normal.length, abnormal.length);
      const pad = (list: typeof normal, cohort: "Normal" | "Abnormal") => [...list, ...lotRows(n, cohort).slice(list.length)];
      const form = { ...base, sampleType: ctx.lotSampleType, numSpecimens: n, data: pad(normal, "Normal"), dataAbnormal: pad(abnormal, "Abnormal") };
      return { result: { forms: { lot_to_lot: form } }, rejected, have: normal.length + (both ? abnormal.length : 0), need: minFilledFor("lot_to_lot"), unit: "specimen" };
    }
    case "pt_normals": {
      const insts = ctx.ptInstruments.length ? ctx.ptInstruments : ["Instrument 1"];
      const byIndex = new Map<number, EntryCell[]>();
      for (const r of rows) {
        const i = typeof r.v.instrument === "string" ? Math.max(0, insts.findIndex((n) => n === r.v.instrument)) : 0;
        if (!byIndex.has(i)) byIndex.set(i, []);
        byIndex.get(i)!.push(cellOf(r.v.pt));
      }
      const module1 = Array.from(byIndex.entries()).sort((a, b) => a[0] - b[0])
        .map(([index, vals]) => ({ index, values: [...vals, ...Array(Math.max(0, 20 - vals.length)).fill(null)] as EntryCell[] }));
      const have = module1.length ? Math.min(...module1.map((b) => b.values.filter(isNum).length)) : 0;
      return { result: { forms: {}, pt: { module1 } }, rejected, have, need: minFilledFor("pt_coag"), unit: "specimen" };
    }
    case "pt_two_instrument": case "pt_lot_change": {
      const pairs: PairRow[] = rows.map((r, i) => ({ id: pairRowId(i), x: r.v.x as number, y: r.v.y as number }));
      while (pairs.length < 20) pairs.push({ id: pairRowId(pairs.length), x: null, y: null });
      const pt = spec.kind === "pt_two_instrument" ? { module2: pairs } : { module3: pairs };
      return { result: { forms: {}, pt }, rejected, have: rows.length, need: PT_MIN_COMPARISON_PAIRS, unit: "pair" };
    }
    case "qc_range": {
      const base = current.qc_range ?? blankQcRange(ctx);
      const only = (list: string[]) => (list.length === 1 ? list[0] : null);
      const added: Record<string, number[]> = {}, prior: Record<string, number[]> = {};
      for (const r of rows) {
        const analyte = (r.v.analyte as string) ?? only(ctx.qc.analytes);
        const level = (r.v.level as string) ?? only(ctx.qc.levels);
        const analyzer = (r.v.analyzer as string) ?? only(ctx.qc.analyzers);
        if (!analyte || !level || !analyzer) { reject(r, "Add the study's analyte, level and analyzer on the form first; the file's names must match them."); continue; }
        const key = `${analyte}|${level}|${analyzer}`;
        const target = r.v.lot === "Prior" ? prior : added;
        if (!target[key]) target[key] = [];
        if (target[key].length >= 30) { reject(r, `The form takes up to 30 runs for ${analyte}, ${level}, ${analyzer}.`); continue; }
        target[key].push(r.v.value as number);
      }
      const longest = Math.max(0, ...Object.values(added).map((v) => v.length), ...Object.values(prior).map((v) => v.length));
      const numRuns = Math.min(30, Math.max(base.numRuns, longest));
      const padRuns = (v: number[]) => [...v, ...Array(Math.max(0, numRuns - v.length)).fill(NaN)];
      const runData = { ...base.runData };
      for (const [k, v] of Object.entries(added)) runData[k] = padRuns(v);
      const priorLotRuns = { ...base.priorLotRuns };
      for (const [k, v] of Object.entries(prior)) priorLotRuns[k] = v;
      const form = { ...base, numRuns, runData, priorLotRuns, showPriorLot: base.showPriorLot || Object.keys(prior).length > 0 };
      const have = Object.values(runData).filter((arr) => arr.filter((x) => !isNaN(x)).length >= 3).length;
      return { result: { forms: { qc_range: form } }, rejected, have, need: minFilledFor("qc_range"), unit: "level" };
    }
    case "multi_analyte_coag": {
      const base = current.multi_analyte_coag ?? blankMultiAnalyte();
      const s = (v: ParsedValue) => (isNum(v) ? String(v) : "");
      const specimens = rows.map((r, i) => ({
        id: typeof r.v.specimen === "string" && r.v.specimen ? r.v.specimen : pad3(i + 1),
        ptNew: s(r.v.ptNew), ptOld: s(r.v.ptOld), apttNew: s(r.v.apttNew), apttOld: s(r.v.apttOld), fibNew: s(r.v.fibNew), fibOld: s(r.v.fibOld),
      }));
      let next = specimens.length + 1;
      while (specimens.length < MA_DEFAULT_ROWS) specimens.push(maRow(next++));
      const have = specimens.filter((x) => (x.ptNew && x.ptOld) || (x.apttNew && x.apttOld) || (x.fibNew && x.fibOld)).length;
      return { result: { forms: { multi_analyte_coag: { ...base, specimens } } }, rejected, have, need: minFilledFor("multi_analyte_coag"), unit: "specimen" };
    }
    case "ref_interval": {
      const base = current.ref_interval ?? { analyte: "", units: "", low: "" as const, high: "" as const, numSpecimens: 20, data: [] };
      const data: StudyForms["ref_interval"]["data"] = [];
      for (const r of rows) {
        if (data.length >= 200) { reject(r, "The form takes up to 200 specimens."); continue; }
        data.push({ specimenId: typeof r.v.specimen === "string" && r.v.specimen ? r.v.specimen : pad3(data.length + 1), value: cellOf(r.v.value) });
      }
      const have = data.filter((d) => isNum(d.value) || isCensored(d.value)).length;
      while (data.length < 20) data.push({ specimenId: pad3(data.length + 1), value: null });
      return { result: { forms: { ref_interval: { ...base, numSpecimens: data.length, data } } }, rejected, have, need: minFilledFor("ref_interval"), unit: "specimen" };
    }
    case "sensitivity": {
      const base = current.sensitivity ?? blankSensitivity();
      const blanks: string[] = [], low: string[] = [];
      const loq: Array<{ expectedConcentration: string; reps: string[] }> = [];
      for (const r of rows) {
        const value = String(r.v.value);
        const lot = typeof r.v.lot === "string" ? r.v.lot : "";
        const sample = typeof r.v.sample === "string" ? r.v.sample : "";
        if (/[,\t]/.test(lot) || /[,\t]/.test(sample)) { reject(r, "A lot or sample can't contain a comma or a tab."); continue; }
        if (r.v.material === "Blank") blanks.push(lot ? `${value},${lot}` : value);
        else if (r.v.material === "Low") low.push(sample ? `${value},${lot},${sample}` : lot ? `${value},${lot}` : value);
        else {
          const e = readNumberCell(typeof r.v.expected === "string" ? r.v.expected : null, false);
          if (!("value" in e)) { reject(r, `LoQ expected concentration ${"error" in e ? e.error : "is not a number"}.`); continue; }
          let g = loq.find((x) => Number(x.expectedConcentration) === e.value);
          if (!g) { g = { expectedConcentration: String(e.value), reps: [] }; loq.push(g); }
          g.reps.push(lot ? `${value},${lot}` : value);
        }
      }
      const form = {
        ...base,
        ...(blanks.length ? { blanksText: blanks.join("\n") } : {}),
        ...(low.length ? { lowLevelText: low.join("\n") } : {}),
        ...(loq.length ? { loqLevels: loq.map((g) => ({ expectedConcentration: g.expectedConcentration, repsText: g.reps.join("\n") })) } : {}),
      };
      const have = form.blanksText.split(/\r?\n/).map((l) => parseFloat(l.split(/[,\t]/)[0])).filter((v) => !isNaN(v)).length;
      return { result: { forms: { sensitivity: form } }, rejected, have, need: minFilledFor("sensitivity"), unit: "blank replicate" };
    }
    case "carryover": {
      const base = current.carryover ?? { units: "", data: [] };
      let ordered = rows;
      if (rows.some((r) => typeof r.v.sequence === "number")) {
        const seen = new Map<number, ParsedRow>();
        ordered = [];
        for (const r of rows) {
          if (typeof r.v.sequence !== "number") { reject(r, "Sequence is missing."); continue; }
          if (seen.has(r.v.sequence)) { reject(r, `Sequence ${r.v.sequence} is on row ${seen.get(r.v.sequence)!.row} too.`); continue; }
          seen.set(r.v.sequence, r); ordered.push(r);
        }
        ordered.sort((a, b) => (a.v.sequence as number) - (b.v.sequence as number));
      }
      const data = ordered.map((r, i) => ({ sequence: i + 1, sample_type: (r.v.material === "High" ? "H" : "L") as "L" | "H", value: r.v.value as number }));
      return { result: { forms: { carryover: { ...base, data } } }, rejected, have: data.length, need: minFilledFor("carryover"), unit: "result" };
    }
    case "accuracy_bias": case "linearity": case "reportable_range": {
      const kind = spec.kind;
      const base = current[kind] ?? blankLevels();
      const max = kind === "accuracy_bias" ? 4 : 40;
      const levels: LevelsForm["levels"] = [];
      const runData: Record<string, number[]> = {};
      const firstRow = new Map<string, number>();
      for (const r of rows) {
        const name = r.v.level as string;
        let lv = levels.find((l) => nameKey(l.name) === nameKey(name));
        if (!lv) {
          if (levels.length >= max) { reject(r, `The form takes up to ${max} levels; "${name}" would be one more.`); continue; }
          lv = { name, assignedValue: r.v.assigned as number }; levels.push(lv); runData[name] = []; firstRow.set(name, r.row);
        } else if (lv.assignedValue !== r.v.assigned) {
          reject(r, `Assigned value ${r.v.assigned} differs from ${lv.assignedValue} on row ${firstRow.get(lv.name)}, this level's first row.`); continue;
        }
        runData[lv.name].push(r.v.value as number);
      }
      const longest = Math.max(0, ...Object.values(runData).map((v) => v.length));
      const options = kind === "accuracy_bias" ? [5, 10, 20] : [2, 3, 5];
      const form: LevelsForm = { ...base, levels, runData, replicatesPerLevel: smallestAtLeast(options, longest), importSource: null };
      const minReps = kind === "accuracy_bias" ? 5 : 2;
      const have = levels.filter((lv) => lv.assignedValue !== null && (runData[lv.name] || []).filter(isNum).length >= minReps).length;
      return { result: { forms: { [kind]: form } as StudyFormsRead }, rejected, have, need: minFilledFor(kind), unit: "level" };
    }
    case "manual_diff": {
      const out: NonNullable<ImportedForms["manualDiff"]> = [];
      for (const r of rows) {
        const name = r.v.name as string;
        if (out.some((x) => nameKey(x.name) === nameKey(name))) { reject(r, `"${name}" is on an earlier row too.`); continue; }
        out.push({ name, manualCount: String(r.v.count), referencePct: String(r.v.pct) });
      }
      return { result: { forms: {}, manualDiff: out }, rejected, have: out.length, need: 1, unit: "cell class" };
    }
    case "heparin_range": {
      const out = rows.map((r) => ({
        patientCode: r.v.patientCode as string, antiXa: String(r.v.antiXa), aptt: String(r.v.aptt), inr: isNum(r.v.inr) ? String(r.v.inr) : "",
        plasma: (r.v.plasma === "Frozen" ? "frozen" : "fresh") as "fresh" | "frozen",
      }));
      return { result: { forms: {}, heparin: out }, rejected, have: out.length, need: HEPARIN_MIN_SAMPLES, unit: "sample" };
    }
    default:
      return { result: { forms: {} }, rejected, have: 0, need: 0, unit: "row" };
  }
}

// Forms with nothing typed, for an import onto a form the page didn't pass (the page always passes its own).
const blankPrecision = (): StudyForms["precision"] => ({
  mode: "simple", levels: 2, levelNames: [...PRECISION_LEVEL_NAMES], values: [[], [], []], reps: 20, days: 5, runsPerDay: 1, replicatesPerRun: 2,
  advancedData: [[], [], []], vendorSd: "", vendorSdConc: "", targetMean: "", targetCv: "", controlLot: "", reagentLot: "", comment: "", resultUnits: "", importSource: null,
});
const blankLotToLot = (sampleType: StudyForms["lot_to_lot"]["sampleType"]): StudyForms["lot_to_lot"] => ({
  sampleType, currentLotNum: "", currentLotExp: "", newLotNum: "", newLotExp: "", analyte: "", units: "", numSpecimens: 20, data: lotRows(20, "Normal"), dataAbnormal: lotRows(20, "Abnormal"),
});
const blankQcRange = (ctx: ImportContext): StudyForms["qc_range"] => ({
  analytes: ctx.qc.analytes, analyzers: ctx.qc.analyzers, levels: ctx.qc.levels, dateStart: "", dateEnd: "", runData: {}, oldLotData: {}, priorLotRuns: {},
  vendorValues: {}, showPriorLot: false, showVendor: false, numRuns: ctx.qc.numRuns || 15, importSource: null,
});
const blankMultiAnalyte = (): StudyForms["multi_analyte_coag"] => ({
  instrument: "", newLotPT: "", oldLotPT: "", newLotAPTT: "", oldLotAPTT: "", newLotFib: "", oldLotFib: "", isi: 0.97, normalMeanPT: 12, sampleType: "random",
  teaPT: 0.2, teaAPTT: 0.15, teaFib: 0.2, specimens: [],
});
const blankSensitivity = (): StudyForms["sensitivity"] => ({
  mode: "establishment", analyteName: "", units: "", blanksText: "", lowLevelText: "", loqLevels: [], cvThreshold: 20, biasThreshold: 25, mfgLob: "", mfgLod: "", mfgLoq: "",
});
const blankLevels = (): LevelsForm => ({ analyte: "", units: "", levels: [], replicatesPerLevel: 0, runData: {}, claimedLow: "", claimedHigh: "", importSource: null });

/** What the save records for this import (the server adds who and when). */
export function importClaim(preview: ImportPreview, fileName: string): FileImportClaim {
  const rowsImported = preview.used.length;
  return { fileName: cleanFileName(fileName) || "file", importKind: preview.kind, rowsRead: preview.rowsRead, rowsImported, rowsLeftOut: preview.rowsRead - rowsImported };
}

/** One preview row's cells, in field order, as shown. */
export function previewCells(spec: ImportSpec, row: ParsedRow): string[] {
  if (spec.kind === "cal_ver" || spec.kind === "method_comparison") return [row.shown.id ?? "", row.shown.pri ?? "", row.shown.sec ?? ""];
  return spec.fields.map((f) => {
    const v = row.v[f.key];
    if (v === null || v === undefined) return "";
    if (isCensored(v)) return `${v.censor_direction === "below" ? "<" : ">"}${v.censor_value}`;
    return String(v);
  });
}
export function previewHeaders(spec: ImportSpec, m: ImportMapping): string[] {
  if (spec.kind === "method_comparison") return [m.sampleId ? "Sample ID" : "", "Primary", "Comparison"];
  if (spec.kind === "cal_ver") return [m.levelLabel ? "Level" : "", "Assigned", "Measured"];
  return spec.fields.map((f) => f.label);
}
