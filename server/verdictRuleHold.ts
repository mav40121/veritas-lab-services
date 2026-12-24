// server/verdictRuleHold.ts
//
// Saved VeritaCheck rows whose stored verdict a corrected rule could change. The boot recompute
// (recomputeAllStudyStatuses) leaves them as saved, the way isUnitsRuleStudy holds the units-criterion rows, until
// Michael has the counts from GET /api/admin/veritacheck/lot-abnormal-refrange-counts and decides. A re-save (Run
// Study, Save Changes) judges a row by the current rule, as for any study.
//
//   lot_to_lot_one_cohort (BUG-157, 2026-11-10): a Normal Only or Abnormal Only study (or one with no sample type,
//     which reads as Abnormal Only) holding a complete pair labeled other than its cohort. The Abnormal Only form saved
//     its pairs labeled Normal, so the old rule counted none of them; the rule now counts them (shared/lotToLotCohort.ts).
//   ref_interval (BUG-155, 2026-11-10): a reference range study the old stored reading and the results page's
//     calculator could judge differently. They agree, provably, on a row of 20 or more specimens whose every value is
//     a plain number, none excluded, with both limits numbers (scripts/verify-veritacheck-lot-refrange.mjs checks the
//     two pass tests agree for every count up to 1,000 specimens). Any other row is held: a blank or censored value, fewer
//     than 20 specimens, an exclusion flag, or a limit that isn't a number.
//   censored_outside_limit (M1, Michael 2026-12-23, option 1): a calibration verification, combined Calibration Verification /
//     Linearity + Correlation / Method Comparison or linearity study holding a censored result that can't be within its
//     level's limit (shared/censoredLimit.ts). The rule now fails that level whatever the censoring setting; the old one
//     followed the setting (exclude dropped it). Counted by GET /api/admin/veritacheck/censored-limit-counts.
//   linearity_censoring (Michael 2026-12-23, option 1): a linearity study the stored reading from before (every censored
//     replicate dropped, its own regression) and the results screen's rule on the study's censoring setting judge differently.
//     Counted by GET /api/admin/veritacheck/censoring-setting-counts.

import { lotCohortRuleChanges } from "@shared/lotToLotCohort";
import { isCensored, type CensoringPolicy } from "@shared/censoring";
import { calculateRefInterval } from "../client/src/lib/calculations";
import { deepResolveCensored } from "../client/src/lib/studyResults";
import { calVerCensoredFails, linearityCensoredFails } from "@shared/censoredLimit";
import { linearityVerdict, type LinearityLevelIn } from "@shared/linearityVerdict";

export type VerdictRuleHold = "lot_to_lot_one_cohort" | "ref_interval" | "censored_outside_limit" | "linearity_censoring";

type StudyLike = {
  studyType?: string; study_type?: string; dataPoints?: string | null; data_points?: string | null;
  instruments?: string | null; cliaAllowableError?: number; clia_allowable_error?: number;
  teaIsPercentage?: number | boolean; tea_is_percentage?: number | null; cliaAbsoluteFloor?: number | null; clia_absolute_floor?: number | null;
  censoringPolicy?: string | null; censoring_policy?: string | null;
};

/** M1: a saved calibration verification, combined or linearity study holding a censored result that can't be within its level's limit. */
export function censoredOutsideLimitRow(study: StudyLike): boolean {
  const type = study.studyType ?? study.study_type;
  if (type !== "cal_ver" && type !== "cal_ver_correlation" && type !== "linearity") return false;
  const tea = Number(study.cliaAllowableError ?? study.clia_allowable_error);
  if (!Number.isFinite(tea)) return false;
  const pctRaw = study.teaIsPercentage ?? study.tea_is_percentage;
  const pct = pctRaw === undefined || pctRaw === null ? true : pctRaw !== 0 && pctRaw !== false;
  const floor = (study.cliaAbsoluteFloor ?? study.clia_absolute_floor ?? null) as number | null;
  const data = parsed(study);
  if (type === "linearity") return linearityCensoredFails(data, tea, pct, floor).length > 0;
  let names: string[] = [];
  try { const n = JSON.parse(String(study.instruments ?? "[]")); if (Array.isArray(n)) names = n.map(String); } catch { /* none */ }
  return calVerCensoredFails(data, names, tea, pct, floor).length > 0;
}

function parsed(study: StudyLike): unknown {
  try { return JSON.parse(study.dataPoints ?? study.data_points ?? "null"); } catch { return null; }
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

// True unless the row is one the old and new reference range readings provably judge the same way.
export function refIntervalRuleChanges(dataPoints: unknown): boolean {
  if (!dataPoints || typeof dataPoints !== "object" || Array.isArray(dataPoints)) return false;
  const { specimens, refLow, refHigh } = dataPoints as { specimens?: unknown; refLow?: unknown; refHigh?: unknown };
  if (!Array.isArray(specimens)) return false;
  if (specimens.length < 20 || !isNum(refLow) || !isNum(refHigh)) return true;
  return specimens.some((s: any) => !s || typeof s !== "object" || s.excluded || !isNum(s.value));
}

// Why a held reference range row is held, for the counts read (a row can have more than one reason).
export function refIntervalHoldReasons(dataPoints: unknown, policy: CensoringPolicy) {
  const dp = (dataPoints && typeof dataPoints === "object" && !Array.isArray(dataPoints) ? dataPoints : {}) as any;
  const specimens: any[] = Array.isArray(dp.specimens) ? dp.specimens : [];
  const values = specimens.map((s) => (s && typeof s === "object" ? s.value : undefined));
  let results = -1;
  try { results = calculateRefInterval(deepResolveCensored(specimens, policy), dp.refLow, dp.refHigh, "", "").n; } catch { /* unreadable */ }
  return {
    blank: values.some((v) => v === null || v === undefined || v === ""),
    censored: values.some((v) => isCensored(v)),
    fewerThan20Results: results >= 0 && results < 20,
    other: specimens.some((s) => s && typeof s === "object" && s.excluded) || !isNum(dp.refLow) || !isNum(dp.refHigh)
      || values.some((v) => v !== null && v !== undefined && v !== "" && !isCensored(v) && !isNum(v)),
  };
}

// linearity_censoring (Michael 2026-12-23, option 1): the stored linearity verdict now follows the study's censoring setting
// exactly as the results screen does (shared/linearityVerdict.ts). This is the stored reading from before, kept only to find the
// saved rows the two judge differently: it dropped every censored replicate whatever the setting, and ran its own regression.
// Frozen as it was on 2026-12-23 (M1's rule included); never use it to judge a study.
export function linearityStatusBeforeCensoringRule(rawData: any, cliaAllowableError: number, teaIsPercentage: boolean, cliaAbsoluteFloor: number | null): "pass" | "fail" {
  // CLSI EP06 verification: ordinary-least-squares regression of per-level
  // measured-mean vs assigned target. Pass when |slope - 1| * 100 <= TEa%
  // AND r^2 >= 0.95. Replicates per level (Longstreth practice: N=3)
  // collapse to the per-level mean before regression.
  // Data shape: { analyte, units, levels: [{ name, assigned_value,
  // replicates: number[] }] }.
  const levels = (rawData?.levels || []) as Array<{ name?: string; assigned_value?: number | null; replicates?: number[] }>;
  if (!Array.isArray(levels) || levels.length < 3) return "fail";
  // M1: a censored replicate that can't be within its level's limit fails the study (shared/censoredLimit.ts).
  if (linearityCensoredFails(rawData, cliaAllowableError, teaIsPercentage, cliaAbsoluteFloor).length) return "fail";
  const pts: { x: number; y: number }[] = [];
  for (const lvl of levels) {
    const assigned = Number(lvl?.assigned_value ?? NaN);
    const reps = (lvl?.replicates || []).filter(v => v !== null && v !== undefined && !isNaN(v as number)) as number[];
    if (!isFinite(assigned) || reps.length === 0) continue;
    const mean = reps.reduce((s, v) => s + v, 0) / reps.length;
    pts.push({ x: assigned, y: mean });
  }
  if (pts.length < 3) return "fail";
  const n = pts.length;
  const meanX = pts.reduce((s, p) => s + p.x, 0) / n;
  const meanY = pts.reduce((s, p) => s + p.y, 0) / n;
  const ssXX = pts.reduce((s, p) => s + (p.x - meanX) ** 2, 0);
  const ssYY = pts.reduce((s, p) => s + (p.y - meanY) ** 2, 0);
  const ssXY = pts.reduce((s, p) => s + (p.x - meanX) * (p.y - meanY), 0);
  if (ssXX === 0 || ssYY === 0) return "fail";
  const slope = ssXY / ssXX;
  const r2 = (ssXY * ssXY) / (ssXX * ssYY);
  const slopeBiasPct = Math.abs(slope - 1) * 100;
  if (teaIsPercentage) return (slopeBiasPct <= cliaAllowableError * 100 && r2 >= 0.95) ? "pass" : "fail";
  // A limit in units (Michael 2026-11-08, Q240 = 1): every level's mean within the limit of its assigned value,
  // and r² >= 0.95, on the levels the results screen uses (assigned value present and not 0; studyResults.ts).
  // Before this, a units limit was compared as 100% slope error, so r² alone decided.
  const FP_EPS = 1e-9;
  const used = pts.filter((p) => p.x !== 0);
  if (used.length < 3) return "fail";
  const k = used.length;
  const mX = used.reduce((s, p) => s + p.x, 0) / k;
  const mY = used.reduce((s, p) => s + p.y, 0) / k;
  const sXX = used.reduce((s, p) => s + (p.x - mX) ** 2, 0);
  const sYY = used.reduce((s, p) => s + (p.y - mY) ** 2, 0);
  const sXY = used.reduce((s, p) => s + (p.x - mX) * (p.y - mY), 0);
  if (sXX === 0 || sYY === 0) return "fail";
  const r2Used = (sXY * sXY) / (sXX * sYY);
  const levelsPass = used.every((p) => Math.abs(p.y - p.x) <= cliaAllowableError + FP_EPS);
  return (levelsPass && r2Used >= 0.95 - FP_EPS) ? "pass" : "fail";
}

/** The saved verdict the current rule gives a linearity row (the results screen's reading of its censoring setting). */
export function linearityStatusNow(rawData: any, tea: number, pct: boolean, floor: number | null, policy: CensoringPolicy): "pass" | "fail" {
  const levels = (rawData?.levels || []) as LinearityLevelIn[];
  if (!Array.isArray(levels)) return "fail";
  const resolved = deepResolveCensored(levels, policy) as LinearityLevelIn[];
  return linearityVerdict(resolved, tea, pct, floor, linearityCensoredFails(rawData, tea, pct, floor)).overallPass ? "pass" : "fail";
}

/** A saved linearity row the reading from before and the current one judge differently (a row M1 holds is M1's). */
export function linearityCensoringRuleChanges(study: StudyLike): boolean {
  if ((study.studyType ?? study.study_type) !== "linearity") return false;
  const c = criterionOf(study);
  if (!c) return false;
  const data = parsed(study);
  if (!data) return false;
  const policy = ((study.censoringPolicy ?? study.censoring_policy) || "exclude") as CensoringPolicy;
  try {
    return linearityStatusBeforeCensoringRule(data, c.tea, c.pct, c.floor) !== linearityStatusNow(data, c.tea, c.pct, c.floor, policy);
  } catch { return false; }
}

function criterionOf(study: StudyLike): { tea: number; pct: boolean; floor: number | null } | null {
  const tea = Number(study.cliaAllowableError ?? study.clia_allowable_error);
  if (!Number.isFinite(tea)) return null;
  const pctRaw = study.teaIsPercentage ?? study.tea_is_percentage;
  const pct = pctRaw === undefined || pctRaw === null ? true : pctRaw !== 0 && pctRaw !== false;
  return { tea, pct, floor: (study.cliaAbsoluteFloor ?? study.clia_absolute_floor ?? null) as number | null };
}

export function heldForVerdictRuleDecision(study: StudyLike): VerdictRuleHold | null {
  const type = study.studyType ?? study.study_type;
  if (type === "lot_to_lot") return lotCohortRuleChanges(parsed(study)) ? "lot_to_lot_one_cohort" : null;
  if (type === "ref_interval") return refIntervalRuleChanges(parsed(study)) ? "ref_interval" : null;
  if (censoredOutsideLimitRow(study)) return "censored_outside_limit";
  if (linearityCensoringRuleChanges(study)) return "linearity_censoring";
  return null;
}
