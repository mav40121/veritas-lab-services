// shared/labAcceptanceCriteria.ts
//
// B14a: VeritaCheck acceptance criteria a laboratory sets and locks, and protocol deviation records on a study. The server
// (server/labAcceptanceCriteria.ts), the Acceptance criteria page and the study form read the same rules from here.
//
// The list. One per laboratory, by analyte. It starts as the CLIA limits the study form already carries (shared/cliaPresets.ts),
// shown as "CLIA default" until the laboratory changes one; only a row the laboratory changed (or added) is stored. Each row
// holds the limits studies already use, in the shapes they already have:
//   allowable total error   percent and/or units, the existing dual criterion (pass within the greater of the two)
//   precision limit         CV % or SD. A precision study already reads a percent criterion as the CV limit and a units
//                           criterion L as "2 SD within L" (CLAUDE.md, Q239 = 1), so an SD limit S is applied as L = 2 x S
//   bias limit              percent or units, applied to an accuracy/bias study's criterion
//   LoQ limit               the CV % at the limit of quantitation (the sensitivity form's LoQ CV threshold)
//   agreement threshold     the % agreement a qualitative method comparison needs (its pass threshold)
//   semi-quantitative limit the % of results within ±1 grade a semi-quantitative method comparison needs (its pass threshold;
//                           B33, 2026-12-07). The one limit that study type judges; its exact agreement is printed, never judged.
//                           Preloaded: an analyte with none stored takes the study's own default, 80%, as the form does today.
//   source                  the CLSI document or other source the laboratory names (free text)
// A precision or accuracy/bias study with no limit of its own on the row takes the row's allowable total error, which is
// what the form's picker gives those studies today.
//
// The lock. Unlocked, a new study starts from the laboratory's value and anyone with edit changes it, as today. Locked, a new
// study takes the laboratory's value; only the lab's owner or an admin chooses a different one, with a reason that is stored
// on the study and printed on its PDF. A study already saved keeps the criterion it has; nothing here rewrites a study.
//
// Analyte matching is VeritaCheck's own (server/veritacheckCoverage.ts analyteMatch, the Coverage matcher, plus the preset
// label the form picked); the server resolves, the form asks it (GET .../acceptance-criteria/for-study).

import { CLIA_PRESETS } from "./cliaPresets";
import { FIXED_CRITERION_TYPES, LAB_DEFINED_LABEL } from "./studyCriterion";

export { LAB_DEFINED_LABEL };

// A criterion in the shape a study stores it: value is a fraction when isPercentage, else the number itself in its unit.
export interface TeaCriterion { value: number; isPercentage: boolean; unit: string | null; absoluteFloor: number | null; absoluteUnit: string | null }
export interface PrecisionLimit { kind: "cv" | "sd"; value: number; unit: string | null }
export interface BiasLimit { value: number; isPercentage: boolean; unit: string | null }
/** What the laboratory stored for one analyte. tea null on a CLIA analyte means its CLIA default. */
export interface LabCriterionFields {
  tea: TeaCriterion | null;
  precision: PrecisionLimit | null;
  bias: BiasLimit | null;
  loqCvPct: number | null;
  agreementPct: number | null;
  /** B33: % within ±1 grade for a semi-quantitative comparison; null is the study's own default (SEMIQUANT_DEFAULT_PCT). */
  semiQuantWithinOnePct: number | null;
  source: string | null;
}
export interface CliaDefaultRow { analyte: string; presetLabel: string; tea: TeaCriterion | null; cfr: string }

export const SOURCE_MAX = 300;
export const UNIT_MAX = 30;
export const ANALYTE_MAX = 80;
export const REASON_MAX = 1000;
export const DEVIATION_TEXT_MAX = 2000;

/** "Creatinine (±10% or ±0.2 mg/dL)" -> "Creatinine". */
export function analyteOfPresetLabel(label: string): string {
  return String(label || "").split(" (")[0].trim();
}

/** A preset's criterion, or null for a lab-set analyte with no CLIA limit (value 0). */
export function teaOfPreset(p: { value: number; isPercentage?: boolean; unit?: string; absoluteFloor?: number; absoluteUnit?: string }): TeaCriterion | null {
  if (!p || !p.value) return null;
  const pct = p.isPercentage !== false;
  return { value: p.value, isPercentage: pct, unit: pct ? "%" : (p.unit ?? null), absoluteFloor: p.absoluteFloor ?? null, absoluteUnit: p.absoluteUnit ?? null };
}

// Every picker preset but "Custom", in the picker's order. The lab-set analytes (value 0) are on the list with no CLIA limit.
export const CLIA_DEFAULT_ROWS: CliaDefaultRow[] = CLIA_PRESETS.slice(0, -1).map((p) => ({
  analyte: analyteOfPresetLabel(p.label), presetLabel: p.label, tea: teaOfPreset(p as any), cfr: p.cfr || "",
}));

/** A key that makes "Bilirubin, Total" and "bilirubin total" one analyte on the list (uniqueness only, not matching). */
export function analyteKey(s: string): string {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// ── Numbers and text ────────────────────────────────────────────────────────────────────────────────────────────────

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** 15.000000000000002 -> "15", 0.2 -> "0.2". */
export function num(n: number): string {
  return String(Number(Number(n).toPrecision(10)));
}
const unitKey = (u: string | null | undefined) => String(u ?? "").replace(/\s+/g, "").toLowerCase();
const close = (a: number, b: number) => Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

export function teaText(c: TeaCriterion | null): string {
  if (!c) return "No limit set";
  if (!c.isPercentage) return `±${num(c.value)}${c.unit ? ` ${c.unit}` : ""}`;
  const pct = `±${num(c.value * 100)}%`;
  return c.absoluteFloor != null && c.absoluteFloor > 0 ? `${pct} or ±${num(c.absoluteFloor)}${c.absoluteUnit ? ` ${c.absoluteUnit}` : ""} (greater)` : pct;
}
export function precisionText(p: PrecisionLimit | null): string {
  if (!p) return "Not set";
  return p.kind === "cv" ? `CV ${num(p.value)}%` : `SD ${num(p.value)}${p.unit ? ` ${p.unit}` : ""}`;
}
export function biasText(b: BiasLimit | null): string {
  if (!b) return "Not set";
  return b.isPercentage ? `±${num(b.value * 100)}%` : `±${num(b.value)}${b.unit ? ` ${b.unit}` : ""}`;
}
export const pctText = (v: number | null) => (v == null ? "Not set" : `${num(v)}%`);

/** Two criteria are the same when their value, percent or units, and absolute floor (with its unit) agree. The value's unit isn't
 * compared, as classifyCriterion doesn't (a form can write its own result units there). */
export function sameCriterion(a: TeaCriterion | null, b: TeaCriterion | null): boolean {
  if (!a || !b) return !a && !b;
  if (a.isPercentage !== b.isPercentage || !close(a.value, b.value)) return false;
  const fa = a.absoluteFloor != null && a.absoluteFloor > 0 ? a.absoluteFloor : null;
  const fb = b.absoluteFloor != null && b.absoluteFloor > 0 ? b.absoluteFloor : null;
  if (fa == null || fb == null) return fa == null && fb == null;
  return close(fa, fb) && unitKey(a.absoluteUnit) === unitKey(b.absoluteUnit);
}

export function precisionAsCriterion(p: PrecisionLimit): TeaCriterion {
  return p.kind === "cv"
    ? { value: p.value / 100, isPercentage: true, unit: "%", absoluteFloor: null, absoluteUnit: null }
    : { value: 2 * p.value, isPercentage: false, unit: p.unit, absoluteFloor: null, absoluteUnit: null };
}
export function biasAsCriterion(b: BiasLimit): TeaCriterion {
  return { value: b.value, isPercentage: b.isPercentage, unit: b.isPercentage ? "%" : b.unit, absoluteFloor: null, absoluteUnit: null };
}

// ── Which limit a study uses ────────────────────────────────────────────────────────────────────────────────────────

export type LimitKind = "tea" | "precision" | "bias" | "loq" | "agreement" | "semiquant";
export const LIMIT_NAME: Record<LimitKind, string> = {
  tea: "allowable total error", precision: "precision limit", bias: "bias limit", loq: "LoQ limit", agreement: "agreement threshold",
  semiquant: "semi-quantitative agreement limit",
};
/** The kinds whose value is a threshold the study keeps in its data points (no picker preset to compare). */
export const isThresholdLimit = (k: LimitKind | null | undefined): boolean => k === "loq" || k === "agreement" || k === "semiquant";

/** B33: the % within ±1 grade a semi-quantitative comparison takes when the laboratory stored none: the study's own default (the
 * form's 80%, and computeStudyStatus's when a saved study carries no threshold). */
export const SEMIQUANT_DEFAULT_PCT = 80;

/** The laboratory limit a study of this type uses, or null for a type whose criterion is set another way (PT/INR modules, QC
 * ranges, reference intervals, carryover, manual differential, heparin range). */
export function limitKindFor(studyType: string, assayType?: string | null): LimitKind | null {
  if (studyType === "sensitivity") return "loq";
  if (FIXED_CRITERION_TYPES.has(studyType) || studyType === "manual_diff" || studyType === "heparin_range") return null;
  if (studyType === "precision") return "precision";
  if (studyType === "accuracy_bias") return "bias";
  if (studyType === "method_comparison" && assayType === "qualitative") return "agreement";
  if (studyType === "method_comparison" && assayType === "semi_quantitative") return "semiquant";
  return "tea";
}
export function semiQuantText(pct: number): string {
  return `${num(pct)}% within ±1 grade`;
}

/** One analyte as the list shows it: its CLIA default (if any) and what the laboratory stored (if anything). */
export interface ListRow {
  analyte: string;
  presetLabel: string | null;
  cfr: string;
  cliaTea: TeaCriterion | null;
  stored: LabCriterionFields | null;
}
export function effectiveTea(r: ListRow): TeaCriterion | null {
  return r.stored?.tea ?? r.cliaTea;
}
/** True when the allowable total error shown is the CLIA default (nothing of the laboratory's in its place). */
export function teaIsCliaDefault(r: ListRow): boolean {
  return !!r.cliaTea && (!r.stored?.tea || sameCriterion(r.stored.tea, r.cliaTea));
}

// `used` says which of the row's limits the value is, for the study's PDF (owner 2026-12-01: the PDF states which limit was used):
// "precision limit for Sodium: SD 1 mmol/L, applied as 2 SD within ±2 mmol/L", or "allowable total error for Ammonia: ±15%, used
// because the laboratory has no bias limit for Ammonia".
export type LabValue =
  | { kind: "criterion"; limit: LimitKind; criterion: TeaCriterion; cliaDefault: boolean; text: string; used: string }
  | { kind: "threshold"; limit: LimitKind; fraction: number; cliaDefault: false; text: string; used: string; studyDefault?: boolean };

/** The laboratory's value for a study using this limit, or null when the row has none for it. */
export function labValueFor(r: ListRow, limit: LimitKind): LabValue | null {
  const tea = effectiveTea(r);
  const teaValue = (because: string | null): LabValue | null => {
    if (!tea) return null;
    const cliaDefault = teaIsCliaDefault(r);
    const used = `allowable total error for ${r.analyte}: ${teaText(tea)}${cliaDefault ? " (CLIA default)" : ""}${because ? `, used because the laboratory has no ${because} for ${r.analyte}` : ""}`;
    return { kind: "criterion", limit, criterion: tea, cliaDefault, text: teaText(tea), used };
  };
  switch (limit) {
    case "tea": return teaValue(null);
    case "precision": {
      const p = r.stored?.precision;
      if (!p) return teaValue("precision limit");
      const text = p.kind === "sd" ? `${precisionText(p)}, applied as 2 SD within ±${num(2 * p.value)}${p.unit ? ` ${p.unit}` : ""}` : precisionText(p);
      return { kind: "criterion", limit, criterion: precisionAsCriterion(p), cliaDefault: false, text, used: `precision limit for ${r.analyte}: ${text}` };
    }
    case "bias": {
      const b = r.stored?.bias;
      return b ? { kind: "criterion", limit, criterion: biasAsCriterion(b), cliaDefault: false, text: biasText(b), used: `bias limit for ${r.analyte}: ${biasText(b)}` } : teaValue("bias limit");
    }
    case "loq": {
      const v = r.stored?.loqCvPct;
      return v != null ? { kind: "threshold", limit, fraction: v / 100, cliaDefault: false, text: `LoQ CV ${num(v)}%`, used: `LoQ limit for ${r.analyte}: CV ${num(v)}%` } : null;
    }
    case "agreement": {
      const v = r.stored?.agreementPct;
      return v != null ? { kind: "threshold", limit, fraction: v / 100, cliaDefault: false, text: `${num(v)}% agreement`, used: `agreement threshold for ${r.analyte}: ${num(v)}%` } : null;
    }
    case "semiquant": {
      // Preloaded: every analyte has one, the laboratory's or the study's own default.
      const v = r.stored?.semiQuantWithinOnePct ?? null;
      const pct = v ?? SEMIQUANT_DEFAULT_PCT;
      return {
        kind: "threshold", limit, fraction: pct / 100, cliaDefault: false, studyDefault: v == null, text: semiQuantText(pct),
        used: `semi-quantitative agreement limit for ${r.analyte}: ${semiQuantText(pct)}${v == null ? " (VeritaCheck® default)" : ""}`,
      };
    }
  }
}

/** Whether a value a study carries is the laboratory's. */
export function sameAsLabValue(lab: LabValue, submitted: SubmittedValue | null): boolean {
  if (!submitted) return false;
  if (lab.kind === "criterion") return submitted.kind === "criterion" && sameCriterion(lab.criterion, submitted.criterion);
  return submitted.kind === "threshold" && close(lab.fraction, submitted.fraction);
}

export type SubmittedValue = { kind: "criterion"; criterion: TeaCriterion } | { kind: "threshold"; fraction: number };

const parseJson = (s: unknown): any => {
  if (s && typeof s === "object") return s;
  try { return typeof s === "string" ? JSON.parse(s) : null; } catch { return null; }
};
const toNum = (v: unknown): number | null => (isNum(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

/** The value a study carries for this limit, read from a save body (camelCase) or a studies row (snake_case). */
export function studyValueFor(limit: LimitKind, s: any): SubmittedValue | null {
  if (!s) return null;
  if (isThresholdLimit(limit)) {
    const dp = parseJson(s.dataPoints ?? s.data_points);
    if (!dp || typeof dp !== "object") return null;
    if (limit === "loq") {
      const v = toNum(dp?.input?.cvThreshold);
      return v == null ? null : { kind: "threshold", fraction: v };
    }
    if (limit === "semiquant") {
      if (dp.assayType !== "semi_quantitative") return null;
      // A saved study with no threshold is judged at the default (computeStudyStatus), so that is the value it carries.
      const v = toNum(dp.passThreshold);
      return { kind: "threshold", fraction: v ?? SEMIQUANT_DEFAULT_PCT / 100 };
    }
    if (dp.assayType !== "qualitative") return null;
    const v = toNum(dp.passThreshold);
    return v == null ? null : { kind: "threshold", fraction: v };
  }
  const value = toNum(s.cliaAllowableError ?? s.clia_allowable_error);
  if (value == null) return null;
  const pct = s.teaIsPercentage ?? s.tea_is_percentage;
  const isPercentage = !(pct === 0 || pct === false || pct === "0");
  const floor = toNum(s.cliaAbsoluteFloor ?? s.clia_absolute_floor);
  const floorUnit = s.cliaAbsoluteUnit ?? s.clia_absolute_unit;
  const unit = s.teaUnit ?? s.tea_unit;
  return {
    kind: "criterion",
    criterion: { value, isPercentage, unit: typeof unit === "string" ? unit : null, absoluteFloor: floor != null && floor > 0 ? floor : null, absoluteUnit: typeof floorUnit === "string" && floorUnit ? floorUnit : null },
  };
}
export function studyAssayType(s: any): string | null {
  const dp = parseJson(s?.dataPoints ?? s?.data_points);
  return dp && typeof dp === "object" && typeof dp.assayType === "string" ? dp.assayType : null;
}
export function submittedText(v: SubmittedValue | null, limit: LimitKind): string {
  if (!v) return "none";
  if (v.kind === "criterion") return teaText(v.criterion);
  if (limit === "semiquant") return semiQuantText(v.fraction * 100);
  return limit === "loq" ? `LoQ CV ${num(v.fraction * 100)}%` : `${num(v.fraction * 100)}% agreement`;
}

// ── The edit form ───────────────────────────────────────────────────────────────────────────────────────────────────

/** What the Acceptance criteria page sends, in the units a person types (percent as 10, not 0.10). Blank is null. */
export interface CriterionInput {
  teaPercent?: number | null; teaUnits?: number | null; teaUnit?: string | null;
  precisionKind?: "cv" | "sd" | null; precisionValue?: number | null; precisionUnit?: string | null;
  biasPercent?: number | null; biasUnits?: number | null; biasUnit?: string | null;
  loqCvPct?: number | null; agreementPct?: number | null; semiQuantWithinOnePct?: number | null;
  source?: string | null;
}

export function fieldsToInput(f: LabCriterionFields | null, cliaTea: TeaCriterion | null): CriterionInput {
  const tea = f?.tea ?? cliaTea;
  const out: CriterionInput = {
    teaPercent: null, teaUnits: null, teaUnit: null, precisionKind: f?.precision?.kind ?? null, precisionValue: f?.precision?.value ?? null,
    precisionUnit: f?.precision?.unit ?? null, biasPercent: null, biasUnits: null, biasUnit: null, loqCvPct: f?.loqCvPct ?? null,
    agreementPct: f?.agreementPct ?? null, semiQuantWithinOnePct: f?.semiQuantWithinOnePct ?? null, source: f?.source ?? null,
  };
  if (tea) {
    if (tea.isPercentage) {
      out.teaPercent = Number(num(tea.value * 100));
      if (tea.absoluteFloor != null && tea.absoluteFloor > 0) { out.teaUnits = tea.absoluteFloor; out.teaUnit = tea.absoluteUnit; }
    } else { out.teaUnits = tea.value; out.teaUnit = tea.unit; }
  }
  if (f?.bias) {
    if (f.bias.isPercentage) out.biasPercent = Number(num(f.bias.value * 100));
    else { out.biasUnits = f.bias.value; out.biasUnit = f.bias.unit; }
  }
  return out;
}

type Norm = { ok: true; fields: LabCriterionFields } | { ok: false; error: string; code: string; field: string };

/** Checks what the page sent and gives the stored shape. A blank allowable total error on a CLIA analyte, or one equal to its
 * CLIA default, is stored as null (the CLIA default). */
export function normalizeCriterionInput(input: any, cliaTea: TeaCriterion | null): Norm {
  const bad = (field: string, error: string, code = "BAD_VALUE"): Norm => ({ ok: false, error, code, field });
  const n = (k: string): number | null | "bad" => {
    const v = input?.[k];
    if (v === null || v === undefined || v === "") return null;
    const x = typeof v === "string" ? Number(v.trim()) : v;
    return isNum(x) && x > 0 ? x : "bad";
  };
  const t = (k: string, max: number): string | null | "bad" => {
    const v = input?.[k];
    if (v === null || v === undefined) return null;
    if (typeof v !== "string") return "bad";
    const s = v.replace(/\s+/g, " ").trim();
    return !s ? null : s.length > max ? "bad" : s;
  };
  const teaPercent = n("teaPercent"), teaUnits = n("teaUnits"), teaUnit = t("teaUnit", UNIT_MAX);
  if (teaPercent === "bad" || (typeof teaPercent === "number" && teaPercent > 100)) return bad("teaPercent", "The allowable total error percent must be a number above 0 and at most 100.");
  if (teaUnits === "bad") return bad("teaUnits", "The allowable total error in units must be a number above 0.");
  if (teaUnit === "bad") return bad("teaUnit", `Keep the unit to ${UNIT_MAX} characters.`);
  if (teaUnits != null && !teaUnit) return bad("teaUnit", "Give the unit for the allowable total error in units (for example mg/dL).", "UNIT_REQUIRED");
  let tea: TeaCriterion | null = null;
  if (teaPercent != null) tea = { value: teaPercent / 100, isPercentage: true, unit: "%", absoluteFloor: teaUnits ?? null, absoluteUnit: teaUnits != null ? (teaUnit as string) : null };
  else if (teaUnits != null) tea = { value: teaUnits, isPercentage: false, unit: teaUnit as string, absoluteFloor: null, absoluteUnit: null };
  if (tea && cliaTea && sameCriterion(tea, cliaTea)) tea = null;

  const pk = input?.precisionKind ?? null;
  const pv = n("precisionValue"), pu = t("precisionUnit", UNIT_MAX);
  if (pk !== null && pk !== "cv" && pk !== "sd") return bad("precisionKind", "The precision limit is a CV or an SD.");
  if (pv === "bad") return bad("precisionValue", "The precision limit must be a number above 0.");
  if (pu === "bad") return bad("precisionUnit", `Keep the unit to ${UNIT_MAX} characters.`);
  let precision: PrecisionLimit | null = null;
  if (pv != null) {
    const kind = pk ?? "cv";
    if (kind === "cv" && pv > 100) return bad("precisionValue", "A CV limit is at most 100%.");
    if (kind === "sd" && !pu) return bad("precisionUnit", "Give the unit for the SD limit (for example mg/dL).", "UNIT_REQUIRED");
    precision = { kind, value: pv, unit: kind === "sd" ? (pu as string) : null };
  }

  const bp = n("biasPercent"), bu = n("biasUnits"), bunit = t("biasUnit", UNIT_MAX);
  if (bp === "bad" || (typeof bp === "number" && bp > 100)) return bad("biasPercent", "The bias limit percent must be a number above 0 and at most 100.");
  if (bu === "bad") return bad("biasUnits", "The bias limit in units must be a number above 0.");
  if (bunit === "bad") return bad("biasUnit", `Keep the unit to ${UNIT_MAX} characters.`);
  if (bp != null && bu != null) return bad("biasUnits", "Give the bias limit as a percent or in units, not both.");
  if (bu != null && !bunit) return bad("biasUnit", "Give the unit for the bias limit (for example mg/dL).", "UNIT_REQUIRED");
  const bias: BiasLimit | null = bp != null ? { value: bp / 100, isPercentage: true, unit: "%" } : bu != null ? { value: bu, isPercentage: false, unit: bunit as string } : null;

  const loq = n("loqCvPct"), agr = n("agreementPct");
  if (loq === "bad" || (typeof loq === "number" && loq > 100)) return bad("loqCvPct", "The LoQ limit is a CV percent above 0 and at most 100.");
  if (agr === "bad" || (typeof agr === "number" && agr > 100)) return bad("agreementPct", "The agreement threshold is a percent above 0 and at most 100.");
  // B33: blank keeps the study's own default. A value is kept as typed, 80 included, so a laboratory that adds an analyte for its
  // semi-quantitative studies can give it that limit and nothing else.
  const semi = n("semiQuantWithinOnePct");
  if (semi === "bad" || (typeof semi === "number" && semi > 100)) return bad("semiQuantWithinOnePct", "The semi-quantitative agreement limit is a percent above 0 and at most 100.");
  const source = t("source", SOURCE_MAX);
  if (source === "bad") return bad("source", `Keep the source to ${SOURCE_MAX} characters.`);
  return { ok: true, fields: { tea, precision, bias, loqCvPct: loq, agreementPct: agr, semiQuantWithinOnePct: semi, source } };
}

/** True when a stored row says nothing the CLIA default doesn't (it can go). */
export function fieldsAreEmpty(f: LabCriterionFields): boolean {
  return !f.tea && !f.precision && !f.bias && f.loqCvPct == null && f.agreementPct == null && f.semiQuantWithinOnePct == null && !f.source;
}

/** One line per limit, for the history list and the audit row. */
export function fieldsSummary(f: LabCriterionFields | null, cliaTea: TeaCriterion | null): string {
  if (!f) return cliaTea ? `CLIA default ${teaText(cliaTea)}` : "No limits set";
  const parts = [
    `Allowable total error ${f.tea ? teaText(f.tea) : cliaTea ? `${teaText(cliaTea)} (CLIA default)` : "not set"}`,
    `precision ${precisionText(f.precision)}`, `bias ${biasText(f.bias)}`, `LoQ ${f.loqCvPct == null ? "not set" : `CV ${num(f.loqCvPct)}%`}`,
    `agreement ${pctText(f.agreementPct)}`,
    `semi-quantitative ${semiQuantText(f.semiQuantWithinOnePct ?? SEMIQUANT_DEFAULT_PCT)}${f.semiQuantWithinOnePct == null ? " (default)" : ""}`,
  ];
  if (f.source) parts.push(`source: ${f.source}`);
  return parts.join("; ");
}

// ── Protocol deviations ─────────────────────────────────────────────────────────────────────────────────────────────

export const DEVIATION_KINDS = {
  fewer_replicates: "Fewer replicates or runs than the protocol",
  fewer_days: "Fewer days than the protocol",
  specimen_substituted: "Specimen substituted",
  run_order_changed: "Run order changed",
  other: "Other",
} as const;
export type DeviationKind = keyof typeof DEVIATION_KINDS;
export const isDeviationKind = (k: unknown): k is DeviationKind => typeof k === "string" && Object.prototype.hasOwnProperty.call(DEVIATION_KINDS, k);

export interface DeviationRow {
  id: number; kind: DeviationKind; kind_other: string | null; done_instead: string; justification: string;
  recorded_by_name: string | null; recorded_at: string; carried_from_id: number | null;
}
export function deviationKindText(d: { kind: string; kind_other?: string | null }): string {
  if (d.kind === "other") return d.kind_other ? `Other: ${d.kind_other}` : "Other";
  return (DEVIATION_KINDS as Record<string, string>)[d.kind] ?? d.kind;
}
