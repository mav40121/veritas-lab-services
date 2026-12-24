// shared/censoredLimit.ts
//
// A censored result that can't be within its level's limit (Michael 2026-12-23, M1 = option 1). In calibration verification and
// linearity (the combined Calibration Verification / Linearity + Correlation / Method Comparison study's calibration part
// included), a result typed "<17" at an assigned 120 with ±4 mmol/L says the true value is below 17, so it cannot be within
// 116 to 124 whatever it is: that level fails, whatever the study's censoring setting. Under the default setting (exclude) the
// result was dropped and the study could pass (walk w3: 7/7 with "<17" at 120). A censored result whose bound could still be
// within the limit (">118" at 120) follows the setting as before.
//
// "<x" can't be within [low, high] when x <= low; ">x" can't when x >= high. The limit is the level's own: the percent of the
// assigned value or the floor, whichever is greater, or the units value (the rule calculateCalVer and computeStudyStatus use).
// One rule for computeStudyStatus (the stored verdict), client/src/lib/calculations.ts and studyResults.ts (the results page,
// the PDF and the exports); tests/integration/censored-outside-limit.test.ts compares them.

import { isCensored, type CensoredPoint } from "./censoring";

export interface CensoredFail {
  /** The row's position in the saved data (calibration verification: the data point; linearity: the level). */
  index: number;
  level: number | string;
  /** The analyzer column (calibration verification); null for a linearity replicate. */
  analyzer: string | null;
  /** As typed: "<17". */
  shown: string;
  /** "<17 cannot be within 116 to 124" */
  reason: string;
  /** The censored bound, for a table that needs a number. */
  bound: number;
}

/** The level's allowance: max(percent of assigned, floor) for a percent criterion, the value itself for one in units. */
export function levelAllowance(assigned: number, tea: number, teaIsPercentage: boolean, floor: number | null): number {
  return teaIsPercentage ? Math.max(Math.abs(assigned) * tea, floor ?? 0) : tea;
}

const num = (v: number) => String(Number(v.toFixed(6)));

/** Whether a censored result's bound puts it outside [assigned - allowance, assigned + allowance] whatever its true value. */
export function censoredCannotBeWithin(point: unknown, assigned: number, allowance: number): point is CensoredPoint {
  if (!isCensored(point) || !Number.isFinite(assigned) || !Number.isFinite(allowance)) return false;
  const low = assigned - allowance, high = assigned + allowance;
  return point.censor_direction === "below" ? point.censor_value <= low : point.censor_value >= high;
}

export function censoredShown(point: CensoredPoint): string {
  return `${point.censor_direction === "below" ? "<" : ">"}${num(point.censor_value)}`;
}

/** "<17 cannot be within 116 to 124" */
export function censoredReason(point: CensoredPoint, assigned: number, allowance: number): string {
  return `${censoredShown(point)} cannot be within ${num(assigned - allowance)} to ${num(assigned + allowance)}`;
}

/** Calibration verification data points (as saved, before the censoring setting is applied): every analyzer's censored result
 * that can't be within its level's limit. An excluded point is left out, as the verdict leaves it out. */
export function calVerCensoredFails(dataPoints: unknown, instrumentNames: readonly string[], tea: number, teaIsPercentage: boolean, floor: number | null): CensoredFail[] {
  if (!Array.isArray(dataPoints)) return [];
  const out: CensoredFail[] = [];
  dataPoints.forEach((dp: any, index: number) => {
    if (!dp || dp.excluded || typeof dp.expectedValue !== "number" || !Number.isFinite(dp.expectedValue) || !dp.instrumentValues) return;
    const assigned = dp.expectedValue;
    const allowance = levelAllowance(assigned, tea, teaIsPercentage, floor);
    for (const n of instrumentNames) {
      const v = dp.instrumentValues[n];
      if (censoredCannotBeWithin(v, assigned, allowance)) {
        out.push({ index, level: dp.level ?? index + 1, analyzer: n, shown: censoredShown(v), reason: censoredReason(v, assigned, allowance), bound: v.censor_value });
      }
    }
  });
  return out;
}

/** Linearity levels ({ levels: [{ name, assigned_value, replicates }] }, as saved): every censored replicate that can't be within
 * its level's limit. A level with no assigned value, or an assigned value of 0, is one the results page doesn't judge. */
export function linearityCensoredFails(data: unknown, tea: number, teaIsPercentage: boolean, floor: number | null): CensoredFail[] {
  const levels = (data && typeof data === "object" && Array.isArray((data as any).levels)) ? (data as any).levels : [];
  const out: CensoredFail[] = [];
  levels.forEach((lv: any, index: number) => {
    const assigned = Number(lv?.assigned_value);
    if (!lv || !Number.isFinite(assigned) || assigned === 0 || !Array.isArray(lv.replicates)) return;
    const allowance = levelAllowance(assigned, tea, teaIsPercentage, floor);
    for (const v of lv.replicates) {
      if (censoredCannotBeWithin(v, assigned, allowance)) {
        out.push({ index, level: lv.name ?? `L${index + 1}`, analyzer: null, shown: censoredShown(v), reason: censoredReason(v, assigned, allowance), bound: v.censor_value });
      }
    }
  });
  return out;
}

/** The sentence a summary adds when the rule failed a level: "A censored result can't be within its level's limit: L1 <17
 * cannot be within 116 to 124." Empty when nothing failed this way. */
export function censoredFailSentence(fails: readonly CensoredFail[]): string {
  if (!fails.length) return "";
  const parts = fails.map((f) => `${typeof f.level === "number" ? `L${f.level}` : f.level}${f.analyzer ? ` (${f.analyzer})` : ""}: ${f.reason}`);
  return ` A censored result that cannot be within its level's limit fails that level whatever the censoring setting: ${parts.join("; ")}.`;
}
