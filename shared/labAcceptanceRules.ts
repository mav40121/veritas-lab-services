// shared/labAcceptanceRules.ts
//
// B26: acceptance rules a laboratory adds to its VeritaCheck acceptance criteria (B14a, shared/labAcceptanceCriteria.ts). A rule
// names a statistic a study type already calculates (the results page's own numbers, client/src/lib/studyResults.ts
// computeStudyResults), a comparison (at most, at least, between) and the value(s), with a name and the source the laboratory cites.
// Only the statistics below are offered; nobody types a formula. The server (server/labAcceptanceRules.ts), the Acceptance criteria
// page, the study form, the results page, the PDF and the Excel report read the rules and their wording from here.
//
// How a rule reaches a study. When a study is saved, the rules in force for its laboratory, study type and analyte are copied onto
// the study (studies.lab_rules_json, the "snapshot"). The snapshot is what the study is judged on from then on, so a later edit of
// the list never re-judges a saved study, and a signed study (which can't be saved again) keeps the rules it was signed with. A
// study with no snapshot (every study saved before rules existed, and any study with no rule in force) reads exactly as before.
//
// The verdict (owner decision to confirm, the brief's default): the study's overall pass needs the CLIA criterion AND every lab rule
// that applies. The bold CLIA determination sentence is unchanged and states only the CLIA result; a separate sentence lists the
// laboratory's rules and whether each was met (labRulesSentence).
//
// The lock (B14a's, the same switch). Unlocked, every rule in force applies to a new study and anyone who edits studies may set one
// aside for that study. Locked, only the lab's owner or an admin may set one aside, giving a reason that is stored with the study and
// printed on its PDF. A rule set aside is listed as set aside and is not part of the verdict.

import { chosenRegression } from "../client/src/lib/calculations";
import { num } from "./labAcceptanceCriteria";

export const RULE_NAME_MAX = 80;
export const RULE_SOURCE_MAX = 300;
export const RULE_REASON_MAX = 1000;
export const RULE_LEVEL_MAX = 50;

export type RuleComparison = "at_most" | "at_least" | "between";
export const RULE_COMPARISONS: Record<RuleComparison, string> = { at_most: "At most", at_least: "At least", between: "Between" };

/** The study types rules can be added for, in the order the editor lists them. */
export const RULE_STUDY_TYPES: Array<{ key: string; label: string }> = [
  { key: "method_comparison", label: "Correlation / Method Comparison" },
  { key: "precision", label: "Precision" },
  { key: "linearity", label: "Linearity" },
  { key: "cal_ver", label: "Calibration Verification / Linearity" },
  { key: "accuracy_bias", label: "Accuracy / Bias" },
  { key: "reportable_range", label: "Reportable Range" },
  { key: "sensitivity", label: "Analytical Sensitivity (LoB, LoD, LoQ)" },
];
export const ruleStudyTypeLabel = (k: string) => RULE_STUDY_TYPES.find((t) => t.key === k)?.label ?? k;

type Assay = "quantitative" | "qualitative" | "semi_quantitative";
type Param = "level" | "decision_point";
interface ValueOut { label: string | null; value: number | null }
export interface StatisticDef {
  key: string;
  studyType: string;
  /** For a method comparison: which kind of comparison the statistic belongs to. */
  assay?: Assay;
  label: string;
  /** Appended to a value when it is shown ("%"), or "" for a plain number in the study's units. */
  suffix: string;
  dp: number;
  /** "level": optional level number (blank = every level). "decision_point": a concentration, required. */
  param?: Param;
  /** How the number is worked out, in plain words, for the editor and the PDF. */
  how: string;
  values: (results: any, param: number | null) => ValueOut[];
}

// ── Reading the results the page shows ──────────────────────────────────────────────────────────────────────────────

const finite = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Comparison analyzers of a quantitative method comparison, in the order the results list them. */
function comparisonNames(r: any): string[] {
  const out: string[] = [];
  for (const lr of r?.levelResults || []) for (const n of Object.keys(lr?.instruments || {})) if (!out.includes(n)) out.push(n);
  return out;
}
/** One value per comparison analyzer, from the line the study reports (the model saved with it, else Deming). */
function perComparison(r: any, pick: (row: any, ba: any) => number | null): ValueOut[] {
  if (r?.type !== "method_comparison") return [];
  const names = comparisonNames(r);
  return names.map((n) => {
    const row = chosenRegression(r, n).row as any;
    const ba = (r.blandAltman || {})[n];
    return { label: names.length > 1 ? n : null, value: pick(row, ba) };
  });
}
/** One value per calibration verification analyzer, from its own line against the assigned values. */
function perCalVerAnalyzer(r: any, pick: (row: any) => number | null): ValueOut[] {
  if (r?.type !== "cal_ver") return [];
  const names: string[] = [];
  for (const lr of r.levelResults || []) for (const n of Object.keys(lr?.instruments || {})) if (!names.includes(n)) names.push(n);
  return names.map((n) => ({ label: names.length > 1 ? n : null, value: pick((r.regression || {})[`${n} vs. Assigned`]) }));
}
const levelName = (l: any, i: number) => String(l?.levelName || l?.name || (l?.customLabel ? l.customLabel : `Level ${l?.level ?? i + 1}`));
/** A statistic held per level: every level, or the one level the rule names (1 = the first). */
function perLevel(levels: any[] | undefined, param: number | null, pick: (l: any) => number | null, skipMissing: boolean): ValueOut[] {
  const list = Array.isArray(levels) ? levels : [];
  if (param != null) {
    const l = list[Math.round(param) - 1];
    return [{ label: l ? levelName(l, Math.round(param) - 1) : `Level ${Math.round(param)}`, value: l ? pick(l) : null }];
  }
  const out = list.map((l, i) => ({ label: levelName(l, i), value: pick(l) }));
  return skipMissing ? out.filter((v) => v.value != null) : out;
}
const linearityUsable = (r: any) => (r?.levels || []).filter((l: any) => l?.verdict === "pass" || l?.verdict === "fail").length >= 3;
const lin = (r: any, k: "slope" | "intercept" | "r2"): ValueOut[] => (r?.type === "linearity" ? [{ label: null, value: linearityUsable(r) ? finite(r[k]) : null }] : []);
const meanRecovery = (levels: any[] | undefined): ValueOut[] => {
  const xs = (levels || []).map((l: any) => finite(l?.pctRecovery)).filter((v): v is number => v != null);
  return [{ label: null, value: mean(xs) }];
};
const sens = (r: any, pick: (r: any) => number | null): ValueOut[] => (r?.type === "sensitivity" ? [{ label: null, value: pick(r) }] : []);

const PER_LEVEL_HOW = "Each level is judged (or the one level the rule names).";

export const STATISTICS: StatisticDef[] = [
  // Correlation / Method Comparison, quantitative: one value per comparison analyzer, each must meet the rule.
  { key: "mc_slope", studyType: "method_comparison", assay: "quantitative", label: "Slope", suffix: "", dp: 3,
    how: "The slope of the regression line the study reports (the model saved with it; Deming for a study saved before the choice). Each comparison analyzer is judged.",
    values: (r) => perComparison(r, (row) => finite(row?.slope)) },
  { key: "mc_intercept", studyType: "method_comparison", assay: "quantitative", label: "Intercept", suffix: "", dp: 3,
    how: "The intercept of that regression line, in the study's units. Each comparison analyzer is judged.",
    values: (r) => perComparison(r, (row) => finite(row?.intercept)) },
  { key: "mc_r", studyType: "method_comparison", assay: "quantitative", label: "Correlation coefficient (r)", suffix: "", dp: 4,
    how: "The Pearson correlation coefficient, the square root of r squared. Each comparison analyzer is judged.",
    values: (r) => perComparison(r, (row) => (finite(row?.r2) != null ? Math.sqrt(row.r2) : null)) },
  { key: "mc_r2", studyType: "method_comparison", assay: "quantitative", label: "r squared", suffix: "", dp: 4,
    how: "r squared of that regression line. Each comparison analyzer is judged.",
    values: (r) => perComparison(r, (row) => finite(row?.r2)) },
  { key: "mc_mean_bias", studyType: "method_comparison", assay: "quantitative", label: "Mean bias (study units)", suffix: "", dp: 3,
    how: "The Bland-Altman mean difference, comparison minus primary, in the study's units. Each comparison analyzer is judged.",
    values: (r) => perComparison(r, (_row, ba) => finite(ba?.meanDiff)) },
  { key: "mc_mean_bias_pct", studyType: "method_comparison", assay: "quantitative", label: "Mean bias (%)", suffix: "%", dp: 2,
    how: "The Bland-Altman mean percent difference, comparison against primary. Each comparison analyzer is judged.",
    values: (r) => perComparison(r, (_row, ba) => finite(ba?.pctMeanDiff)) },
  { key: "mc_bias_at_point", studyType: "method_comparison", assay: "quantitative", label: "Bias at a decision point (study units)", suffix: "", dp: 3, param: "decision_point",
    how: "The bias the regression line gives at the decision point the rule names: intercept + (slope - 1) x decision point. Each comparison analyzer is judged.",
    values: (r, x) => perComparison(r, (row) => (x != null && finite(row?.slope) != null && finite(row?.intercept) != null ? row.intercept + (row.slope - 1) * x : null)) },
  { key: "mc_bias_at_point_pct", studyType: "method_comparison", assay: "quantitative", label: "Bias at a decision point (%)", suffix: "%", dp: 2, param: "decision_point",
    how: "That bias as a percent of the decision point: (intercept + (slope - 1) x decision point) / decision point x 100. Each comparison analyzer is judged.",
    values: (r, x) => perComparison(r, (row) => (x && finite(row?.slope) != null && finite(row?.intercept) != null ? ((row.intercept + (row.slope - 1) * x) / x) * 100 : null)) },
  // Qualitative and semi-quantitative comparisons.
  { key: "qual_agreement", studyType: "method_comparison", assay: "qualitative", label: "Overall percent agreement (qualitative)", suffix: "%", dp: 1,
    how: "Samples where the comparison method's result matches the reference, as a percent.",
    values: (r) => (r?.type === "qualitative" ? [{ label: null, value: finite(r.percentAgreement) }] : []) },
  { key: "qual_kappa", studyType: "method_comparison", assay: "qualitative", label: "Cohen's kappa (qualitative)", suffix: "", dp: 3,
    how: "Cohen's kappa, agreement beyond chance.",
    values: (r) => (r?.type === "qualitative" ? [{ label: null, value: finite(r.cohensKappa) }] : []) },
  { key: "semi_within_one", studyType: "method_comparison", assay: "semi_quantitative", label: "Agreement within one grade (semi-quantitative)", suffix: "%", dp: 1,
    how: "Samples whose grades are within one grade of the reference, as a percent.",
    values: (r) => (r?.type === "semi_quantitative" ? [{ label: null, value: finite(r.percentWithinOneGrade) }] : []) },
  { key: "semi_kappa", studyType: "method_comparison", assay: "semi_quantitative", label: "Weighted kappa (semi-quantitative)", suffix: "", dp: 3,
    how: "The linear weighted kappa of the grade agreement.",
    values: (r) => (r?.type === "semi_quantitative" ? [{ label: null, value: finite(r.weightedKappa) }] : []) },
  // Precision: per level.
  { key: "prec_cv", studyType: "precision", label: "CV (%)", suffix: "%", dp: 2, param: "level",
    how: `The coefficient of variation at a level (the total CV for a multi-day study). ${PER_LEVEL_HOW}`,
    values: (r, lv) => (r?.type === "precision" ? perLevel(r.levelResults, lv, (l) => finite(l?.totalCV ?? l?.cv), false) : []) },
  { key: "prec_sd", studyType: "precision", label: "SD (study units)", suffix: "", dp: 4, param: "level",
    how: `The standard deviation at a level (the total SD for a multi-day study), in the study's units. ${PER_LEVEL_HOW}`,
    values: (r, lv) => (r?.type === "precision" ? perLevel(r.levelResults, lv, (l) => finite(l?.totalSD ?? l?.sd), false) : []) },
  // Linearity (EP06).
  { key: "lin_slope", studyType: "linearity", label: "Slope", suffix: "", dp: 4,
    how: "The slope of the line through the level means against their assigned values (at least three usable levels).", values: (r) => lin(r, "slope") },
  { key: "lin_intercept", studyType: "linearity", label: "Intercept", suffix: "", dp: 3,
    how: "The intercept of that line, in the study's units.", values: (r) => lin(r, "intercept") },
  { key: "lin_r2", studyType: "linearity", label: "r squared", suffix: "", dp: 4,
    how: "r squared of that line.", values: (r) => lin(r, "r2") },
  { key: "lin_recovery", studyType: "linearity", label: "Recovery (%)", suffix: "%", dp: 2, param: "level",
    how: `Level mean divided by its assigned value, as a percent. ${PER_LEVEL_HOW}`,
    values: (r, lv) => (r?.type === "linearity" ? perLevel(r.levels, lv, (l) => finite(l?.pctRecovery), lv == null) : []) },
  { key: "lin_mean_recovery", studyType: "linearity", label: "Mean recovery (%)", suffix: "%", dp: 2,
    how: "The average of the levels' percent recoveries.", values: (r) => (r?.type === "linearity" ? meanRecovery(r.levels) : []) },
  // Calibration verification.
  { key: "cv_recovery", studyType: "cal_ver", label: "Recovery (%)", suffix: "%", dp: 2, param: "level",
    how: `The analyzers' mean at a level divided by its assigned value, as a percent. ${PER_LEVEL_HOW}`,
    values: (r, lv) => (r?.type === "cal_ver" ? perLevel(r.levelResults, lv, (l) => finite(l?.pctRecovery), false) : []) },
  { key: "cv_mean_recovery", studyType: "cal_ver", label: "Mean recovery (%)", suffix: "%", dp: 2,
    how: "The average of the levels' percent recoveries.", values: (r) => (r?.type === "cal_ver" ? meanRecovery(r.levelResults) : []) },
  { key: "cv_slope", studyType: "cal_ver", label: "Slope", suffix: "", dp: 4,
    how: "The slope of each analyzer's results against the assigned values. Each analyzer is judged.", values: (r) => perCalVerAnalyzer(r, (row) => finite(row?.slope)) },
  { key: "cv_intercept", studyType: "cal_ver", label: "Intercept", suffix: "", dp: 3,
    how: "The intercept of each analyzer's line, in the study's units. Each analyzer is judged.", values: (r) => perCalVerAnalyzer(r, (row) => finite(row?.intercept)) },
  { key: "cv_r2", studyType: "cal_ver", label: "r squared", suffix: "", dp: 4,
    how: "r squared of each analyzer's line. Each analyzer is judged.", values: (r) => perCalVerAnalyzer(r, (row) => finite(row?.r2)) },
  // Accuracy / bias and reportable range: per level.
  { key: "ab_recovery", studyType: "accuracy_bias", label: "Recovery (%)", suffix: "%", dp: 2, param: "level",
    how: `Level mean divided by its assigned value, as a percent. ${PER_LEVEL_HOW}`,
    values: (r, lv) => (r?.type === "accuracy_bias" ? perLevel(r.levels, lv, (l) => finite(l?.pctRecovery), false) : []) },
  { key: "ab_mean_recovery", studyType: "accuracy_bias", label: "Mean recovery (%)", suffix: "%", dp: 2,
    how: "The average of the levels' percent recoveries.", values: (r) => (r?.type === "accuracy_bias" ? meanRecovery(r.levels) : []) },
  { key: "ab_bias_pct", studyType: "accuracy_bias", label: "Bias, absolute (%)", suffix: "%", dp: 2, param: "level",
    how: `|Level mean - assigned value| as a percent of the assigned value. ${PER_LEVEL_HOW}`,
    values: (r, lv) => (r?.type === "accuracy_bias" ? perLevel(r.levels, lv, (l) => finite(l?.absBiasPct), false) : []) },
  { key: "ab_bias", studyType: "accuracy_bias", label: "Bias, absolute (study units)", suffix: "", dp: 3, param: "level",
    how: `|Level mean - assigned value| in the study's units. ${PER_LEVEL_HOW}`,
    values: (r, lv) => (r?.type === "accuracy_bias" ? perLevel(r.levels, lv, (l) => finite(l?.absBias), false) : []) },
  { key: "rr_recovery", studyType: "reportable_range", label: "Recovery (%)", suffix: "%", dp: 2, param: "level",
    how: `Level mean divided by its assigned value, as a percent. ${PER_LEVEL_HOW}`,
    values: (r, lv) => (r?.type === "reportable_range" ? perLevel(r.levels, lv, (l) => finite(l?.pctRecovery), false) : []) },
  { key: "rr_mean_recovery", studyType: "reportable_range", label: "Mean recovery (%)", suffix: "%", dp: 2,
    how: "The average of the levels' percent recoveries.", values: (r) => (r?.type === "reportable_range" ? meanRecovery(r.levels) : []) },
  // Analytical sensitivity (EP17-A2).
  { key: "sens_lob", studyType: "sensitivity", label: "LoB (study units)", suffix: "", dp: 3,
    how: "The limit of blank the study reports (parametric).", values: (r) => sens(r, (x) => finite(x?.lob?.parametric)) },
  { key: "sens_lod", studyType: "sensitivity", label: "LoD (study units)", suffix: "", dp: 3,
    how: "The limit of detection the study reports.", values: (r) => sens(r, (x) => finite(x?.lod?.value)) },
  { key: "sens_loq", studyType: "sensitivity", label: "LoQ (study units)", suffix: "", dp: 3,
    how: "The limit of quantitation the study reports (the lowest level meeting its CV and bias limits); none found is not met.", values: (r) => sens(r, (x) => finite(x?.loq?.value)) },
];
export const statisticDef = (key: string) => STATISTICS.find((s) => s.key === key) ?? null;
export const statisticsFor = (studyType: string) => STATISTICS.filter((s) => s.studyType === studyType);

// ── A rule ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A rule as the list holds it and as a study's snapshot copies it. analyte null = every analyte of the study type. */
export interface LabRule {
  id: number;
  name: string;
  studyType: string;
  analyte: string | null;
  statistic: string;
  param: number | null;
  comparison: RuleComparison;
  low: number | null;
  high: number | null;
  source: string | null;
}
export interface RuleSetAside { reason: string | null; byUserId: number | null; byName: string | null; at: string; locked: boolean }
export interface SnapshotRule extends LabRule { setAside: RuleSetAside | null }
export interface RulesSnapshot { v: 1; at: string; analyte: string | null; rules: SnapshotRule[] }

export function parseSnapshot(s: unknown): RulesSnapshot | null {
  let o: any = s;
  if (typeof s === "string") { try { o = JSON.parse(s); } catch { return null; } }
  if (!o || typeof o !== "object" || !Array.isArray(o.rules) || o.rules.length === 0) return null;
  return o as RulesSnapshot;
}

/** "from 0.95 to 1.05", "at most 5%", "at least 0.975". */
export function ruleText(r: Pick<LabRule, "statistic" | "comparison" | "low" | "high">): string {
  const def = statisticDef(r.statistic);
  const sfx = def?.suffix ?? "";
  const v = (x: number | null) => (x == null ? "?" : `${num(x)}${sfx}`);
  if (r.comparison === "at_most") return `at most ${v(r.high)}`;
  if (r.comparison === "at_least") return `at least ${v(r.low)}`;
  return `from ${v(r.low)} to ${v(r.high)}`;
}
/** The statistic as a rule names it: "Slope", "CV (%) at level 2", "Bias at a decision point (%) at 126". */
export function ruleStatisticText(r: Pick<LabRule, "statistic" | "param">): string {
  const def = statisticDef(r.statistic);
  if (!def) return r.statistic;
  if (def.param === "level") return r.param == null ? `${def.label}, every level` : `${def.label}, level ${Math.round(r.param)}`;
  if (def.param === "decision_point") return `${def.label} at ${r.param == null ? "?" : num(r.param)}`;
  return def.label;
}
/** One line per rule for the history list and the audit row. */
export function ruleSummary(r: LabRule): string {
  return `${r.name}: ${ruleStudyTypeLabel(r.studyType)}, ${r.analyte ?? "every analyte"}, ${ruleStatisticText(r)} ${ruleText(r)}${r.source ? `; source: ${r.source}` : ""}`;
}

const EPS = (x: number) => 1e-9 * Math.max(1, Math.abs(x));
export function meetsRule(value: number, r: Pick<LabRule, "comparison" | "low" | "high">): boolean {
  const lowOk = r.low == null || value >= r.low - EPS(r.low);
  const highOk = r.high == null || value <= r.high + EPS(r.high);
  if (r.comparison === "at_most") return r.high != null && highOk;
  if (r.comparison === "at_least") return r.low != null && lowOk;
  return r.low != null && r.high != null && lowOk && highOk;
}

// ── Evaluating a study ──────────────────────────────────────────────────────────────────────────────────────────────

export interface RuleValue { label: string | null; value: number | null; text: string; met: boolean }
export interface RuleOutcome {
  rule: SnapshotRule;
  statisticText: string;
  ruleText: string;
  values: RuleValue[];
  /** null when the rule was set aside for this study. */
  met: boolean | null;
  valueText: string;
}
export interface RulesEvaluation { outcomes: RuleOutcome[]; applied: number; metCount: number; allMet: boolean }

export function formatRuleValue(v: number | null, def: StatisticDef | null): string {
  if (v == null || !Number.isFinite(v)) return "not available";
  return `${v.toFixed(def?.dp ?? 3)}${def?.suffix ?? ""}`;
}

/** Each rule of the snapshot judged on the study's calculated results (the results page's own numbers). */
export function evaluateLabRules(snapshot: RulesSnapshot | string | null | undefined, results: any): RulesEvaluation | null {
  const snap = parseSnapshot(snapshot);
  if (!snap) return null;
  const outcomes: RuleOutcome[] = snap.rules.map((rule) => {
    const def = statisticDef(rule.statistic);
    const raw = def ? def.values(results, rule.param ?? null) : [];
    const values: RuleValue[] = raw.map((x) => ({ label: x.label, value: x.value, text: formatRuleValue(x.value, def), met: x.value != null && meetsRule(x.value, rule) }));
    const met = rule.setAside ? null : values.length > 0 && values.every((x) => x.met);
    const valueText = values.length === 0 ? "not available for this study"
      : values.map((x) => (x.label ? `${x.label}: ${x.text}` : x.text)).join("; ");
    return { rule, statisticText: ruleStatisticText(rule), ruleText: ruleText(rule), values, met, valueText };
  });
  const judged = outcomes.filter((o) => o.met !== null);
  const metCount = judged.filter((o) => o.met).length;
  return { outcomes, applied: judged.length, metCount, allMet: metCount === judged.length };
}

/** The study's overall pass: the CLIA criterion and every laboratory rule that applies. */
export function overallWithRules(cliaPass: boolean, ev: RulesEvaluation | null): boolean {
  return cliaPass && (!ev || ev.allMet);
}
/** The stored verdict with the laboratory's rules folded in: a pass whose rules are not all met is a fail. Never the other way. */
export function foldRulesIntoStatus(status: string, ev: RulesEvaluation | null): string {
  return status === "pass" && ev && !ev.allMet ? "fail" : status;
}

/** A short value for a sentence: the one value, or how many of several met the rule. */
function shortValue(o: RuleOutcome): string {
  if (o.values.length === 0) return "not available";
  if (o.values.length === 1) return o.values[0].text;
  return `${o.values.filter((v) => v.met).length} of ${o.values.length} meet it`;
}

/**
 * The separate sentence after the bold CLIA determination (screen and PDF alike). PASS and FAIL read the same way; only "met",
 * "not met" and the result differ. null when the study has no rules.
 */
export function labRulesSentence(ev: RulesEvaluation | null, cliaPass: boolean): string | null {
  if (!ev || ev.outcomes.length === 0) return null;
  const parts = ev.outcomes.map((o) => `${o.rule.name} (${o.statisticText} ${o.ruleText}): ${o.met === null ? "set aside for this study" : `${o.met ? "met" : "not met"}, ${shortValue(o)}`}`);
  return `The laboratory's own acceptance rules: ${parts.join("; ")}. With these rules, the study's overall result is ${overallWithRules(cliaPass, ev) ? "PASS" : "FAIL"}.`;
}

/** Puts the rules sentence before the closing line of a narrative (which must stay last), or at its end. */
export function withRulesSentence(narrative: string, sentence: string | null, closing: string): string {
  if (!sentence || !narrative) return narrative;
  return narrative.endsWith(closing) ? `${narrative.slice(0, -closing.length)}${sentence} ${closing}` : `${narrative} ${sentence}`;
}

// ── The editor ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the Acceptance criteria page sends for a rule. */
export interface RuleInput { name?: unknown; studyType?: unknown; analyte?: unknown; statistic?: unknown; param?: unknown; comparison?: unknown; low?: unknown; high?: unknown; source?: unknown }
export type RuleNorm = { ok: true; rule: Omit<LabRule, "id"> } | { ok: false; error: string; code: string; field: string };

export function normalizeRuleInput(input: RuleInput): RuleNorm {
  const bad = (field: string, error: string, code = "BAD_VALUE"): RuleNorm => ({ ok: false, error, code, field });
  const text = (v: unknown, max: number): string | null | "bad" => {
    if (v == null) return null;
    if (typeof v !== "string") return "bad";
    const s = v.replace(/\s+/g, " ").trim();
    return !s ? null : s.length > max ? "bad" : s;
  };
  const number = (v: unknown): number | null | "bad" => {
    if (v === null || v === undefined || v === "") return null;
    const x = typeof v === "string" ? Number(v.trim()) : v;
    return typeof x === "number" && Number.isFinite(x) ? x : "bad";
  };
  const name = text(input.name, RULE_NAME_MAX);
  if (name === "bad") return bad("name", `Keep the rule's name to ${RULE_NAME_MAX} characters.`);
  if (!name) return bad("name", "Give the rule a name.", "NAME_REQUIRED");
  const studyType = typeof input.studyType === "string" ? input.studyType : "";
  if (!RULE_STUDY_TYPES.some((t) => t.key === studyType)) return bad("studyType", "Pick a study type rules can be set for.", "BAD_STUDY_TYPE");
  const def = typeof input.statistic === "string" ? statisticDef(input.statistic) : null;
  if (!def || def.studyType !== studyType) return bad("statistic", "Pick a statistic this study type calculates.", "BAD_STATISTIC");
  const analyte = text(input.analyte, 80);
  if (analyte === "bad") return bad("analyte", "Keep the analyte to 80 characters.");
  let param = number(input.param);
  if (param === "bad") return bad("param", "That isn't a number.");
  if (def.param === "decision_point") {
    if (param == null || param <= 0) return bad("param", "Give the decision point, a concentration above 0.", "DECISION_POINT_REQUIRED");
  } else if (def.param === "level") {
    if (param != null && (!Number.isInteger(param) || param < 1 || param > RULE_LEVEL_MAX)) return bad("param", `The level is a whole number from 1 to ${RULE_LEVEL_MAX}, or blank for every level.`);
  } else param = null;
  const comparison = input.comparison as RuleComparison;
  if (!Object.prototype.hasOwnProperty.call(RULE_COMPARISONS, comparison)) return bad("comparison", "Pick at most, at least or between.", "BAD_COMPARISON");
  const low = number(input.low), high = number(input.high);
  if (low === "bad") return bad("low", "The lower value must be a number.");
  if (high === "bad") return bad("high", "The upper value must be a number.");
  if (comparison === "at_most" && high == null) return bad("high", "Give the value the statistic must be at most.", "VALUE_REQUIRED");
  if (comparison === "at_least" && low == null) return bad("low", "Give the value the statistic must be at least.", "VALUE_REQUIRED");
  if (comparison === "between" && (low == null || high == null)) return bad(low == null ? "low" : "high", "Give both values for between.", "VALUE_REQUIRED");
  if (comparison === "between" && (low as number) > (high as number)) return bad("high", "The upper value must not be below the lower value.");
  const source = text(input.source, RULE_SOURCE_MAX);
  if (source === "bad") return bad("source", `Keep the source to ${RULE_SOURCE_MAX} characters.`);
  return { ok: true, rule: {
    name, studyType, analyte, statistic: def.key, param: param as number | null, comparison,
    low: comparison === "at_most" ? null : (low as number), high: comparison === "at_least" ? null : (high as number), source,
  } };
}

/** Whether a statistic applies to a study of this kind (a method comparison's statistics are kept to their kind of comparison). */
export function statisticFitsStudy(statistic: string, studyType: string, assayType: string | null): boolean {
  const def = statisticDef(statistic);
  if (!def || def.studyType !== studyType) return false;
  if (!def.assay) return true;
  const kind: Assay = assayType === "qualitative" ? "qualitative" : assayType === "semi_quantitative" ? "semi_quantitative" : "quantitative";
  return def.assay === kind;
}
