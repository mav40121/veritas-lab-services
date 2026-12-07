// server/studyEditChanges.ts
//
// B33 (2026-12-07): what one save of a VeritaCheck study changed, read from the study's row before and after it (no database, no
// request; server/studyEditHistory.ts records it). Each change is { what, before, after }:
//   - a field of the study: test name, study type, analyzer(s), analyst, study date, acceptance criterion, the reason for a
//     criterion other than the laboratory's, lots, material, run details, regression model, units, comment, measuring range,
//     censoring policy, and the result the save left it with (last);
//   - a data point, by row and column ("Row 3, Analyzer A"), including a point excluded or put back and its reason.
// A save that brings in a file import lists its data point changes as one change ("imported 120 rows from file X"), and a save
// that changes more than EDIT_LIST_MAX values lists them as one change with the rows they are in; everything else is listed one
// by one. Receipt: scripts/verify-study-edit-changes.mts.

import { STUDY_TYPE_TITLE, labelOf } from "./studyWorkbook";
import { isCensored } from "@shared/censoring";
import { num, studyValueFor, teaText } from "@shared/labAcceptanceCriteria";
import { FIXED_CRITERION_TYPES } from "@shared/studyCriterion";
import { REGRESSION_MODEL_LABEL } from "@shared/regressionModel";
import type { FileImportClaim } from "@shared/studyFileImport";

export interface EditChange { what: string; before: string; after: string }

/** The most data point values one save lists one by one; a larger save lists them as one change. */
export const EDIT_LIST_MAX = 100;
export const BLANK = "(blank)";
const TEXT_MAX = 200;

const clip = (s: string) => (s.length > TEXT_MAX ? `${s.slice(0, TEXT_MAX - 3)}...` : s);
const str = (v: unknown): string => (v === null || v === undefined ? "" : clip(String(v).replace(/\s+/g, " ").trim()));
const numText = (v: unknown): string => (v === null || v === undefined || v === "" ? "" : typeof v === "number" && Number.isFinite(v) ? num(v) : str(v));
const parse = (s: unknown): any => {
  if (s && typeof s === "object") return s;
  if (typeof s !== "string" || !s.trim()) return null;
  try { return JSON.parse(s); } catch { return s; }
};

/** One value as the history prints it. */
function cellText(v: unknown): string {
  if (v === null || v === undefined || v === "") return "";
  if (isCensored(v)) return `${(v as any).censor_direction === "below" ? "<" : ">"}${(v as any).censor_value}`;
  if (typeof v === "number") return Number.isFinite(v) ? num(v) : "";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return str(v);
}

// ── Data points, by row and column ──────────────────────────────────────────────────────────────────────────────────

// When and by whom a point was excluded is the exclusion's own record (the history lists it from the point); a qualitative
// or sensitivity study's saved results are worked out again from its input, so they are not something anyone typed.
const DP_SKIP = new Set(["excluded_at", "excluded_by_user_id"]);
const TOP_SKIP = new Set(["results"]);
// Maps whose keys are names (an analyzer's result), printed as they are.
const NAMED_MAPS = new Set(["instrumentValues", "instrumentCategories"]);
// The column names the Excel report's Data sheet gives (labelOf), else the key in plain words: "Pass threshold", not "Pass Threshold".
const OWN_LABEL: Record<string, string> = { passThreshold: "Pass threshold", cvThreshold: "LoQ CV threshold", gradeScale: "Grade scale", assayType: "Assay type" };
const fallbackLabel = (k: string) => k.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());
function keyLabel(k: string): string {
  if (OWN_LABEL[k]) return OWN_LABEL[k];
  const l = labelOf(k);
  return l === fallbackLabel(k) ? l.charAt(0) + l.slice(1).replace(/ ([A-Z])(?=[a-z])/g, (_m, c: string) => ` ${c.toLowerCase()}`) : l;
}

interface Leaf { label: string; text: string; blank: boolean; row: number | null }

function leaves(v: unknown, out: Map<string, Leaf>, key: string, label: string[], row: number | null, named = false) {
  if (v === null || v === undefined || typeof v !== "object" || isCensored(v)) {
    const text = key === ".passThreshold" && typeof v === "number" ? `${num(v * 100)}%` : cellText(v);
    out.set(key, { label: label.join(", "), text, blank: text === "" || v === false, row });
    return;
  }
  if (Array.isArray(v)) {
    v.forEach((x, i) => leaves(x, out, `${key}[${i}]`, [...label, `row ${i + 1}`], row ?? i + 1));
    return;
  }
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (DP_SKIP.has(k) || (key === "" && TOP_SKIP.has(k))) continue;
    // "Row 3, Analyzer A": an analyzer's result is named by the analyzer alone.
    const part = NAMED_MAPS.has(k) && x && typeof x === "object" && !Array.isArray(x) ? [] : [named ? k : keyLabel(k)];
    leaves(x, out, `${key}.${k}`, [...label, ...part], row, NAMED_MAPS.has(k));
  }
}

const capFirst = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

function dataPointChanges(before: unknown, after: unknown): Array<EditChange & { row: number | null }> {
  const b = new Map<string, Leaf>(), a = new Map<string, Leaf>();
  leaves(parse(before), b, "", [], null);
  leaves(parse(after), a, "", [], null);
  const keys = [...Array.from(a.keys()), ...Array.from(b.keys()).filter((k) => !a.has(k))];
  const out: Array<EditChange & { row: number | null }> = [];
  for (const k of keys) {
    const lb = b.get(k), la = a.get(k);
    const tb = lb?.text ?? "", ta = la?.text ?? "";
    if (tb === ta || ((!lb || lb.blank) && (!la || la.blank))) continue;
    out.push({ what: capFirst((la ?? lb)!.label || "Data points"), before: tb || BLANK, after: ta || BLANK, row: (la ?? lb)!.row });
  }
  return out;
}

// ── The study's own fields ──────────────────────────────────────────────────────────────────────────────────────────

const CENSORING_TEXT: Record<string, string> = { exclude: "Exclude", substitute_lld: "Substitute LLD", substitute_lld_half: "Substitute LLD/2" };
const STATUS_TEXT: Record<string, string> = { draft: "Draft", pass: "PASS", fail: "FAIL" };

function criterionText(r: any): string {
  if (FIXED_CRITERION_TYPES.has(r.study_type) || r.study_type === "manual_diff" || r.study_type === "heparin_range") return "Set by the study type";
  const v = studyValueFor("tea", r);
  const base = v && v.kind === "criterion" ? teaText(v.criterion) : "";
  return `${base}${r.clia_preset_label ? ` (${r.clia_preset_label})` : ""}`.trim();
}
function listText(v: unknown): string {
  const x = parse(v);
  return Array.isArray(x) ? clip(x.map((s) => String(s)).join(", ")) : str(v);
}
function plainText(v: unknown): string {
  const x = parse(v);
  if (x && typeof x === "object" && !Array.isArray(x)) return clip(Object.entries(x).filter(([, y]) => y !== null && y !== "" && y !== undefined).map(([k, y]) => `${keyLabel(k)}: ${cellText(y)}`).join("; "));
  return str(v);
}

const FIELDS: Array<[string, (r: any) => string]> = [
  ["Test name", (r) => str(r.test_name)],
  ["Study type", (r) => STUDY_TYPE_TITLE[r.study_type] || str(r.study_type)],
  ["Analyzer", (r) => str(r.instrument)],
  ["Analyzers", (r) => listText(r.instruments)],
  ["Analyst", (r) => str(r.analyst)],
  ["Study date", (r) => str(r.date)],
  ["Acceptance criterion", criterionText],
  ["Reason for a criterion other than the laboratory's", (r) => str(r.criterion_override_reason)],
  ["Result units", (r) => str(r.result_units)],
  ["Material", (r) => str(r.material)],
  ["Run details", (r) => plainText(r.run_details)],
  ["Regression model", (r) => (r.regression_model ? (REGRESSION_MODEL_LABEL as Record<string, string>)[r.regression_model] || str(r.regression_model) : "")],
  ["Manufacturer SD claim", (r) => numText(r.vendor_sd)],
  ["Concentration of the SD claim", (r) => numText(r.vendor_sd_concentration)],
  ["Target mean", (r) => numText(r.target_mean)],
  ["Target CV", (r) => numText(r.target_cv)],
  ["Control lot", (r) => str(r.control_lot)],
  ["Reagent lot", (r) => str(r.reagent_lot)],
  ["Comment", (r) => str(r.comment)],
  ["AMR low", (r) => numText(r.amr_low)],
  ["AMR high", (r) => numText(r.amr_high)],
  ["AMR units", (r) => str(r.amr_units)],
  ["Censoring policy", (r) => (r.censoring_policy ? CENSORING_TEXT[r.censoring_policy] || str(r.censoring_policy) : "")],
  ["Justification for a result changed by an exclusion", (r) => str(r.verdict_override_justification)],
];

/**
 * What a save changed, before and after, read from the study's row before and after it. File imports in the save make its data
 * point changes one change; more than EDIT_LIST_MAX changed values are one change too. The result the save left comes last.
 */
export function studyEditChanges(before: any, after: any, o: { fileImports?: FileImportClaim[] } = {}): EditChange[] {
  const out: EditChange[] = [];
  for (const [what, read] of FIELDS) {
    const b = read(before), a = read(after);
    if (b !== a) out.push({ what, before: b || BLANK, after: a || BLANK });
  }
  const data = dataPointChanges(before?.data_points, after?.data_points);
  const imports = (o.fileImports ?? []).filter((c) => c && c.fileName);
  if (data.length && imports.length) {
    const files = imports.map((c) => `${c.rowsImported} row${c.rowsImported === 1 ? "" : "s"} from file "${c.fileName}"`).join(" and ");
    out.push({ what: "Data points", before: "", after: `imported ${files} (${data.length} value${data.length === 1 ? "" : "s"} changed, listed as one change)` });
  } else if (data.length > EDIT_LIST_MAX) {
    const rows = data.map((d) => d.row).filter((r): r is number => r != null);
    const where = rows.length ? ` in rows ${Math.min(...rows)} to ${Math.max(...rows)}` : "";
    out.push({ what: "Data points", before: "", after: `${data.length} values changed${where}; a save of more than ${EDIT_LIST_MAX} values is listed as one change` });
  } else {
    for (const d of data) out.push({ what: d.what, before: d.before, after: d.after });
  }
  const sb = STATUS_TEXT[String(before?.status)] ?? str(before?.status), sa = STATUS_TEXT[String(after?.status)] ?? str(after?.status);
  if (sb !== sa) out.push({ what: "Result", before: sb || BLANK, after: sa || BLANK });
  return out;
}

