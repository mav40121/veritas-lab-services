// scripts/verify-regression-models.mts
//
// Math receipt for B14e (2026-12-01): weighted Deming and Passing-Bablok regression, the regression choice, residuals
// and the precision profile. Every expected statistic below is quoted from a published worked example, named with its
// page and program; none comes from this code. Printed values are compared to their printed precision (within half a
// unit of the last printed digit). Hardcoded inputs, PASS / FAIL per case, exit 1 on any failure.
//
// Sources
//   [NIST-DEM] NIST/ITL Dataplot Reference Manual, "DEMING FIT" (WEIGHTED DEMING FIT),
//              https://www.itl.nist.gov/div898/software/dataplot/refman1/auxillar/demfit.htm, Program 2: the 10 (x, y)
//              pairs printed in the program, LET DELTA = 4, then WEIGHTED DEMING FIT Y X, then SET DEMING FIT ITERATIVE
//              REWEIGHTING ON and WEIGHTED DEMING FIT Y X again. Each fit prints the estimates, their jackknife
//              standard deviations and the 90/95/99% limits (t at n - 2 = 8 degrees of freedom, printed 2.30600).
//   [NIST-PB]  NIST/ITL Dataplot Reference Manual, "PASSING BABLOK FIT",
//              https://www.itl.nist.gov/div898/software/dataplot/refman1/auxillar/pb_fit.htm, Program 1 (8 pairs) and
//              Program 2 (5 pairs): intercept, slope and the modified cusum linearity statistic (5% critical value 1.36).
//              The same page states the Passing-Bablok interval rule (ranks M1 + K and M2 + K, M2 = N - M1 + 1). Its
//              printed 95% limits sit one rank inside that rule on both examples, so they are not asserted here (see
//              the B14e report: an owner note, not a code choice).
//   [RS-PB]    Real Statistics Using Excel (C. Zaiontz), "Passing-Bablok Regression Basic Concepts", Example 1:
//              https://real-statistics.com/regression/passing-bablok-regression/passing-bablok-regression-basic-concepts/
//              Figure 1 (18 pairs; x ties at 286 and 329) and Figure 2 (the worked sheet): N 153, b 1.127358,
//              a -33.6179, b-low 0.919786, b-up 1.456376, a-low -134.362, a-up 32.77005. The page's prose quotes
//              (.92, 1.49) and (-142.8, 32.8), which its own Figure 2 does not show; Figure 2 is quoted here.
//              Figure 2 marks an x tie as -1000, counted in k; the rule used here (NCSS chapter 313, NIST pb_fit) makes it
//              +infinity, not counted. Either way the shifted ranks land on the same slopes, which is why it reproduces.
//
// Run: npx tsx scripts/verify-regression-models.mts
import {
  weightedDemingRegression, passingBablokRegression, studentTQuantile, calculateMethodComparison, calculateCalVerCorrelation,
  chosenRegression, methodCompResidualPoints, lineResiduals, precisionProfile, linearityResidualPoints, calculatePrecision,
  type DataPoint,
} from "../client/src/lib/calculations";
import { computeStudyResults } from "../client/src/lib/studyResults";
import { REGRESSION_MODELS, regressionModelToStore, savedRegressionModel } from "../shared/regressionModel";
import { LEGACY_STUDIES } from "../tests/integration/regressionModelRows";
import { MAIN_E71A8BFA_RESULTS } from "../tests/integration/regressionModelFixture";

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
// A printed value with d decimals: the computed value must round to it.
const printed = (computed: number | undefined, value: number, d: number) => typeof computed === "number" && Math.abs(computed - value) <= 0.5 * 10 ** -d + 1e-12;
const show = (o: unknown) => JSON.stringify(o);

// ── 1. Weighted Deming against [NIST-DEM] Program 2 ──
const NIST_X = [7.0, 8.3, 10.5, 9.0, 5.1, 8.2, 10.2, 10.3, 7.1, 5.9];
const NIST_Y = [7.9, 8.2, 9.6, 9.0, 6.5, 7.3, 10.2, 10.6, 6.3, 5.2];
check("1a. t(0.975, 8) = 2.30600 as NIST prints", printed(studentTQuantile(0.975, 8), 2.306, 5), String(studentTQuantile(0.975, 8)));
{
  const r = weightedDemingRegression(NIST_X, NIST_Y, { delta: 4, iterative: false });
  const f = r.fit!;
  check("1b. weighted Deming (one fit): intercept -0.32512, SD 1.96090; slope 1.03093, SD 0.21892 [NIST-DEM]",
    printed(f?.intercept, -0.32512, 5) && printed(f?.seIntercept, 1.9609, 5) && printed(f?.slope, 1.03093, 5) && printed(f?.seSlope, 0.21892, 5), show(r));
  check("1c. weighted Deming (one fit) 95% limits: slope 0.52609 to 1.53576, intercept -4.84697 to 4.19673 [NIST-DEM]",
    printed(f?.slopeLo, 0.52609, 5) && printed(f?.slopeHi, 1.53576, 5) && printed(f?.interceptLo, -4.84697, 5) && printed(f?.interceptHi, 4.19673, 5), show(f));
}
{
  const r = weightedDemingRegression(NIST_X, NIST_Y, { delta: 4, iterative: true });
  const f = r.fit!;
  check("1d. iterative weighted Deming (VeritaCheck's): intercept -0.32838, SD 1.95830; slope 1.03123, SD 0.21865 [NIST-DEM]",
    printed(f?.intercept, -0.32838, 5) && printed(f?.seIntercept, 1.9583, 5) && printed(f?.slope, 1.03123, 5) && printed(f?.seSlope, 0.21865, 5), show(r));
  check("1e. iterative weighted Deming 95% limits: slope 0.52702 to 1.53544, intercept -4.84422 to 4.18747 [NIST-DEM]",
    printed(f?.slopeLo, 0.52702, 5) && printed(f?.slopeHi, 1.53544, 5) && printed(f?.interceptLo, -4.84422, 5) && printed(f?.interceptHi, 4.18747, 5), show(f));
}

// ── 2. Passing-Bablok against [NIST-PB] and [RS-PB] ──
{
  const r = passingBablokRegression([7.0, 8.3, 10.5, 9.0, 5.1, 8.2, 10.2, 10.3], [7.9, 8.2, 9.6, 9.0, 6.5, 7.3, 10.2, 10.6]);
  check("2a. NIST Program 1 (8 pairs): intercept 1.88811, slope 0.80332, cusum 0.89443 [NIST-PB]",
    printed(r.fit?.intercept, 1.88811, 5) && printed(r.fit?.slope, 0.80332, 5) && printed(r.fit?.cusumH, 0.89443, 5) && r.fit?.linearityRejected5 === false, show(r));
}
{
  const r = passingBablokRegression([10.1, 12.2, 15.3, 14.8, 19.1], [10.5, 12.1, 15.5, 15.0, 19.5]);
  check("2b. NIST Program 2 (5 pairs): intercept -0.14419, slope 1.02326, cusum 0.57735 [NIST-PB]",
    printed(r.fit?.intercept, -0.14419, 5) && printed(r.fit?.slope, 1.02326, 5) && printed(r.fit?.cusumH, 0.57735, 5), show(r));
}
const RS_X = [347, 249, 369, 286, 329, 410, 267, 295, 500, 286, 271, 506, 117, 329, 132, 274, 277, 198];
const RS_Y = [371, 283, 373, 341, 353, 454, 214, 230, 510, 295, 286, 453, 114, 328, 109, 203, 305, 154];
{
  const r = passingBablokRegression(RS_X, RS_Y);
  const f = r.fit!;
  check("2c. Real Statistics Example 1 (18 pairs, ties in x): N = 153, b = 1.127358, a = -33.6179 [RS-PB Figure 2]",
    f?.slopesUsed === 153 && printed(f?.slope, 1.127358, 6) && printed(f?.intercept, -33.6179, 4), show(r));
  check("2d. its 95% limits: b 0.919786 to 1.456376, a -134.362 to 32.77005 [RS-PB Figure 2]",
    printed(f?.slopeLo, 0.919786, 6) && printed(f?.slopeHi, 1.456376, 6) && printed(f?.interceptLo, -134.362, 3) && printed(f?.interceptHi, 32.77005, 5), show(f));
  check("2e. ties: the two x-tie pairs are kept as vertical slopes and no pair is identical (0/0)", f?.identicalPairsOmitted === 0 && f?.slopesUsed === RS_X.length * (RS_X.length - 1) / 2, show(f));
}

// ── 3. Edge cases (refusals in plain words; no numbers asserted that a source doesn't give) ──
{
  const dupX = [...RS_X, 347], dupY = [...RS_Y, 371]; // one sample entered twice
  const r = passingBablokRegression(dupX, dupY);
  check("3a. ties: a sample entered twice leaves out exactly its one identical pair (0/0) and still fits", !!r.fit && r.fit.identicalPairsOmitted === 1 && Number.isFinite(r.fit.slope), show(r));
  const pb4 = passingBablokRegression([1, 2, 3, 4], [1.1, 2.0, 3.2, 3.9]);
  check("3b. Passing-Bablok refuses 4 samples (under its 5) with a plain message", !pb4.fit && /at least 5 samples/.test(pb4.refused || ""), show(pb4));
  const wd2 = weightedDemingRegression([1, 2], [1.1, 2.1]);
  check("3c. weighted Deming refuses 2 samples (under its 3) with a plain message", !wd2.fit && /at least 3 samples/.test(wd2.refused || ""), show(wd2));
  const negX = [10, 20, 30, 40, 50, 60], negY = [61, 52, 39, 31, 22, 9];
  const pbNeg = passingBablokRegression(negX, negY);
  check("3d. a negative slope: Passing-Bablok refuses (it needs results that rise together)", !pbNeg.fit && /rise together/.test(pbNeg.refused || ""), show(pbNeg));
  const wdNeg = weightedDemingRegression(negX, negY);
  check("3e. a negative slope: weighted Deming fits it, below zero, with its interval around it", !!wdNeg.fit && wdNeg.fit.slope < 0 && wdNeg.fit.slopeLo <= wdNeg.fit.slope && wdNeg.fit.slope <= wdNeg.fit.slopeHi, show(wdNeg));
  const same = Array(6).fill(5);
  const pbSame = passingBablokRegression(same, same), wdSame = weightedDemingRegression(same, same);
  check("3f. all points identical: both refuse with the same plain message", /same result on both analyzers/.test(pbSame.refused || "") && /same result on both analyzers/.test(wdSame.refused || ""), show([pbSame, wdSame]));
  const wdZero = weightedDemingRegression([0, 2, 4, 6], [0.1, 2.1, 3.9, 6.2]);
  check("3g. weighted Deming refuses a result at zero (its weights need concentrations above zero)", !wdZero.fit && /above zero/.test(wdZero.refused || ""), show(wdZero));
}

// ── 4. The choice: today's numbers stay, the verdict never moves ──
for (const [k, s] of Object.entries(LEGACY_STUDIES)) {
  const now = computeStudyResults({ ...(s as any), status: "completed", createdAt: "2026-11-30T12:00:00.000Z" });
  check(`4a. ${k}: a study saved before the choice computes exactly what origin/main e71a8bfa computed`, JSON.stringify(now) === JSON.stringify(MAIN_E71A8BFA_RESULTS[k]));
  const asDeming = computeStudyResults({ ...(s as any), regressionModel: "deming", status: "completed", createdAt: "2026-11-30T12:00:00.000Z" }) as any;
  const { regressionModel, ...rest } = (asDeming.correlation ?? asDeming);
  const mainMc = MAIN_E71A8BFA_RESULTS[k].correlation ?? MAIN_E71A8BFA_RESULTS[k];
  check(`4b. ${k}: Deming chosen gives the same numbers, marked with its model`, regressionModel === "deming" && JSON.stringify(rest) === JSON.stringify(mainMc));
  for (const m of REGRESSION_MODELS) {
    const r = computeStudyResults({ ...(s as any), regressionModel: m, status: "completed", createdAt: "2026-11-30T12:00:00.000Z" }) as any;
    const main = MAIN_E71A8BFA_RESULTS[k];
    const same = r.overallPass === main.overallPass && r.passCount === main.passCount && r.totalCount === main.totalCount
      && JSON.stringify((r.correlation ?? r).levelResults) === JSON.stringify((main.correlation ?? main).levelResults)
      && JSON.stringify((r.correlation ?? r).blandAltman) === JSON.stringify((main.correlation ?? main).blandAltman);
    check(`4c. ${k} with ${m}: every result passes or fails as before (verdict, counts, per-sample rows, Bland-Altman)`, same);
  }
}
{
  const s = LEGACY_STUDIES.twoAnalyzers;
  const pb = computeStudyResults({ ...(s as any), regressionModel: "passing_bablok" }) as any;
  const keys = Object.keys(pb.regression);
  check("4d. Passing-Bablok chosen: its row first, then the OLS row; no Deming row", keys.join("|") === "Analyzer B vs. Primary (Passing-Bablok)|Analyzer B vs. Primary (OLS)", keys.join("|"));
  const c = chosenRegression(pb, "Analyzer B");
  check("4e. the chosen row carries its interval, cusum and how the interval was worked out", c.rowType === "Passing-Bablok" && typeof c.row?.slopeLo === "number" && typeof c.row?.cusumH === "number" && /rank method/.test(c.row?.ciMethod || ""));
  const ols = computeStudyResults({ ...(s as any), regressionModel: "ols" }) as any;
  check("4f. OLS chosen: only the OLS row, the same row a saved study shows", Object.keys(ols.regression).join("|") === "Analyzer B vs. Primary (OLS)" && JSON.stringify(ols.regression["Analyzer B vs. Primary (OLS)"]) === JSON.stringify(MAIN_E71A8BFA_RESULTS.twoAnalyzers.regression["Analyzer B vs. Primary (OLS)"]));
  const legacy = computeStudyResults({ ...(s as any) }) as any;
  check("4g. a study saved before reads the Deming row as its chosen line", chosenRegression(legacy, "Analyzer B").row === legacy.regression["Analyzer B vs. Primary (Deming)"] && !legacy.regressionModel);
  const mcPts = (n: number) => Array.from({ length: n }, (_, i) => ({ level: i + 1, expectedValue: 10 + i, instrumentValues: { B: 10.2 + i } })) as DataPoint[];
  const few = calculateMethodComparison(mcPts(4), ["B"], 0.1, true, null, null, "passing_bablok");
  check("4h. too few samples for the chosen model: the comparison says why, and the OLS row stays", /at least 5 samples/.test(few.regressionRefusals?.B || "") && !!few.regression["B vs. Primary (OLS)"] && few.overallPass === calculateMethodComparison(mcPts(4), ["B"], 0.1).overallPass);
  const cvc = calculateCalVerCorrelation(JSON.parse(LEGACY_STUDIES.calVerCorrelation.dataPoints), ["Analyzer A", "Analyzer B", "Analyzer C"], 1, false, null, "mg/dL", "weighted_deming");
  check("4i. Calibration Verification + Correlation carries the model to its correlation half", cvc.correlation?.regressionModel === "weighted_deming" && !!chosenRegression(cvc.correlation, "Analyzer B").row);
  check("4j. a model is stored only on a type that has one, and only a known one", regressionModelToStore("method_comparison", "passing_bablok") === "passing_bablok" && regressionModelToStore("precision", "passing_bablok") === null && regressionModelToStore("method_comparison", "made-up") === null && savedRegressionModel({ regression_model: "ols" }) === "ols" && savedRegressionModel({}) === null);
}

// ── 5. Residuals and the precision profile (definitions, no published numbers needed) ──
{
  const r = calculateMethodComparison(JSON.parse(LEGACY_STUDIES.twoAnalyzers.dataPoints).map((d: any) => ({ ...d, expectedValue: d.instrumentValues["Analyzer A"], instrumentValues: { B: d.instrumentValues["Analyzer B"] } })), ["B"], 0.1, true, null, null, "passing_bablok");
  const pts = methodCompResidualPoints(r, "B")!;
  const row = chosenRegression(r, "B").row!;
  check("5a. a method comparison residual is the comparison result minus the chosen line at the primary's result", pts.length === r.levelResults.length && pts.every((p, i) => Math.abs(p.residual - (r.levelResults[i].instruments.B.value - (row.intercept + row.slope * r.levelResults[i].referenceValue))) < 1e-12));
  const lr = lineResiduals([1, 2, 3], [2, 4, 7], 2, 0);
  check("5b. lineResiduals: y - (intercept + slope * x)", show(lr) === show([{ x: 1, residual: 0 }, { x: 2, residual: 0 }, { x: 3, residual: 1 }]));
  const lin = { slope: 1.02, intercept: -0.5, levels: [{ assigned_value: 10, mean: 9.8 }, { assigned_value: 0, mean: 0.1 }, { assigned_value: 50, mean: 50.6 }, { assigned_value: 100, mean: null }, { assigned_value: 200, mean: 203.1 }] };
  const lp = linearityResidualPoints(lin)!;
  check("5c. linearity residuals use the levels the regression used (assigned not zero, a mean present)", lp.length === 3 && lp.map((p) => p.x).join(",") === "10,50,200");
  check("5d. linearity residuals need the regression's 3 levels", linearityResidualPoints({ ...lin, levels: lin.levels.slice(0, 2) }) === null);
  const pr = calculatePrecision([
    { level: 2, levelName: "High", values: [245, 251, 248, 252, 246] },
    { level: 1, levelName: "Low", values: [48, 50, 49, 51, 47] },
    { level: 3, levelName: "Mid", values: [100, 102, 99, 101, 98] },
  ], 0.05, "simple");
  const prof = precisionProfile(pr)!;
  check("5e. precision profile: levels in order of concentration with their own mean, SD and CV", prof.rows.map((r) => r.levelName).join(",") === "Low,Mid,High" && prof.rows.every((row) => pr.levelResults.some((l) => l.levelName === row.levelName && l.mean === row.mean && l.sd === row.sd && l.cv === row.cv)));
  check("5f. a percent criterion draws its CV limit (5%) and no SD limit", prof.cvLimit === 5 && prof.sdLimit === null);
  const units = calculatePrecision([{ level: 1, levelName: "L1", values: [130, 131, 129, 132] }, { level: 2, levelName: "L2", values: [150, 152, 149, 151] }], 4, "simple", { teaIsPercentage: false, unit: "mmol/L" });
  const up = precisionProfile(units)!;
  check("5g. a criterion in units draws the SD a level may reach (2 SD within 4 mmol/L: SD 2) and no CV limit", up.cvLimit === null && up.sdLimit === 2 && up.unit === "mmol/L");
  const floor = precisionProfile(calculatePrecision([{ level: 1, levelName: "L1", values: [5, 5.2, 4.9] }, { level: 2, levelName: "L2", values: [50, 52, 49] }], 0.1, "simple", { absoluteFloor: 0.6, unit: "mg/dL" }))!;
  check("5h. a percent criterion with a floor draws both (CV 10%, SD 0.3 from 2 SD within 0.6)", floor.cvLimit === 10 && Math.abs((floor.sdLimit ?? 0) - 0.3) < 1e-12);
  check("5i. one level has no profile", precisionProfile(calculatePrecision([{ level: 1, levelName: "L1", values: [5, 5.2, 4.9] }], 0.1, "simple")) === null);
}

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
