// shared/linearityVerdict.ts
//
// Linearity (CLSI EP06 verification): the per-level rows, the regression and the verdict, from levels whose replicates are
// already resolved through the study's censoring setting (deepResolveCensored: exclude drops a censored replicate, a
// substitute setting uses its bound or half of it). One rule for the results screen and the PDF (client/src/lib/studyResults.ts)
// and the stored verdict (server/routes.ts computeStudyStatus); before 2026-12-23 the stored verdict dropped every censored
// replicate whatever the setting (Michael 2026-12-23, option 1). M1's rule comes first: `censoredFails`
// (shared/censoredLimit.ts linearityCensoredFails, found on the data as saved) fails its level and the study.
import type { CensoredFail } from "./censoredLimit";

export interface LinearityLevelIn { name: string; assigned_value: number | null; replicates: unknown[] }

export function linearityVerdict(inLevels: LinearityLevelIn[], tea: number, teaIsPercentage: boolean, absFloor: number | null, linCensored: readonly CensoredFail[]) {
  const FP_EPS = 1e-9;
  // M1: a censored replicate that can't be within its level's limit fails that level (linCensored, found on the data as saved).
  const censoredByLevel = new Map<number, string[]>();
  for (const c of linCensored) censoredByLevel.set(c.index, [...(censoredByLevel.get(c.index) || []), c.reason]);
  // Per-level rows
  const perLevel = inLevels.map((lv, lvIndex) => {
    const reps = (lv.replicates || []).filter(v => v !== undefined && v !== null && !isNaN(v as number)) as number[];
    const n = reps.length;
    const assigned = lv.assigned_value;
    if (n === 0 || assigned === null || assigned === undefined || assigned === 0) {
      const cr = censoredByLevel.get(lvIndex);
      return { name: lv.name, assigned_value: assigned ?? null, n, mean: null, sd: null, pctRecovery: null, absBias: null, allowance: null, verdict: cr ? "fail" : "incomplete", ...(cr ? { censoredReasons: cr } : {}) };
    }
    const mean = reps.reduce((s, v) => s + v, 0) / n;
    const variance = n > 1 ? reps.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1) : 0;
    const sdv = Math.sqrt(variance);
    const pctRecovery = (mean / assigned) * 100;
    const absBias = Math.abs(mean - assigned);
    const pctAllowance = teaIsPercentage ? Math.abs(assigned) * tea : 0;
    const absAllowance = teaIsPercentage ? (absFloor ?? 0) : tea;
    const allowance = Math.max(pctAllowance, absAllowance);
    const censoredReasons = censoredByLevel.get(lvIndex);
    const pass = absBias <= allowance + FP_EPS && !censoredReasons;
    return { name: lv.name, assigned_value: assigned, n, mean, sd: sdv, pctRecovery, absBias, allowance, verdict: pass ? "pass" : "fail", ...(censoredReasons ? { censoredReasons } : {}) };
  });
  // Regression on usable levels (assigned + replicates present)
  const usablePts = perLevel
    .filter(l => l.assigned_value !== null && l.assigned_value !== undefined && l.assigned_value !== 0 && l.mean !== null)
    .map(l => ({ x: l.assigned_value as number, y: l.mean as number }));
  let slope = 0, intercept = 0, r2 = 0, slopeBiasPct = 0;
  if (usablePts.length >= 3) {
    const n = usablePts.length;
    const meanX = usablePts.reduce((s, p) => s + p.x, 0) / n;
    const meanY = usablePts.reduce((s, p) => s + p.y, 0) / n;
    const ssXX = usablePts.reduce((s, p) => s + (p.x - meanX) ** 2, 0);
    const ssYY = usablePts.reduce((s, p) => s + (p.y - meanY) ** 2, 0);
    const ssXY = usablePts.reduce((s, p) => s + (p.x - meanX) * (p.y - meanY), 0);
    slope = ssXX > 0 ? ssXY / ssXX : 0;
    intercept = meanY - slope * meanX;
    r2 = (ssXX > 0 && ssYY > 0) ? (ssXY * ssXY) / (ssXX * ssYY) : 0;
    slopeBiasPct = Math.abs(slope - 1) * 100;
  }
  // A percent limit: |slope - 1| x 100 within the percent. A limit in units (Michael 2026-11-08, Q240 = 1): every
  // usable level's mean within the limit of its assigned value, the test calibration verification already applies to a
  // units limit; there's no slope percent to compare a number in units with. r² >= 0.95 either way. Server:
  // computeStudyStatus, same rule.
  const r2Pass = r2 >= 0.95 - FP_EPS;
  const judged = perLevel.filter(l => l.verdict === "pass" || l.verdict === "fail");
  const levelsFailed = judged.filter(l => l.verdict === "fail").length;
  const maxAbsBias = judged.length ? Math.max(...judged.map(l => l.absBias as number)) : 0;
  const slopePass = teaIsPercentage ? slopeBiasPct <= tea * 100 + FP_EPS : levelsFailed === 0;
  const overallPass = usablePts.length >= 3 && slopePass && r2Pass && linCensored.length === 0;
  return { perLevel, usablePts, slope, intercept, r2, slopeBiasPct, r2Pass, judged, levelsFailed, maxAbsBias, slopePass, overallPass, FP_EPS };
}
