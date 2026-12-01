// tests/integration/regressionModelRows.ts
//
// B14e: made-up Correlation / Method Comparison and Calibration Verification + Correlation studies, shaped as a study
// is saved before the regression choice existed (no regressionModel). tests/integration/regressionModelFixture.ts holds
// what origin/main e71a8bfa computed from them. Not a test by itself; used by scripts/verify-regression-models.mts and
// tests/integration/regression-models.test.ts.

const pts = (names: string[], rows: number[][], extra: Record<number, Record<string, unknown>> = {}) =>
  rows.map((r, i) => ({ level: i + 1, expectedValue: null, instrumentValues: Object.fromEntries(names.map((n, k) => [n, r[k]])), ...(extra[i] || {}) }));

const AB = ["Analyzer A", "Analyzer B"];
const ABC = ["Analyzer A", "Analyzer B", "Analyzer C"];

/** The study fields a save sends, keyed by case. */
export const LEGACY_STUDIES = {
  // Two analyzers, a percent criterion, 20 samples.
  twoAnalyzers: {
    testName: "Made-up Assay G", instrument: AB.join(", "), analyst: "IT", date: "2026-11-30", studyType: "method_comparison",
    cliaAllowableError: 0.1, teaIsPercentage: 1, teaUnit: "%", cliaAbsoluteFloor: null, cliaAbsoluteUnit: null,
    instruments: JSON.stringify(AB),
    dataPoints: JSON.stringify(pts(AB, [
      [62, 64], [75, 73], [88, 91], [94, 95], [103, 101], [110, 114], [121, 119], [135, 139], [142, 140], [158, 163],
      [167, 165], [181, 186], [196, 193], [214, 220], [233, 229], [251, 259], [276, 271], [302, 311], [338, 333], [389, 401],
    ])),
  },
  // Three analyzers, a criterion in units (4 mmol/L), one point excluded by the director.
  threeAnalyzersUnits: {
    testName: "Made-up Assay S", instrument: ABC.join(", "), analyst: "IT", date: "2026-11-30", studyType: "method_comparison",
    cliaAllowableError: 4, teaIsPercentage: 0, teaUnit: "mmol/L", cliaAbsoluteFloor: null, cliaAbsoluteUnit: null,
    instruments: JSON.stringify(ABC),
    dataPoints: JSON.stringify(pts(ABC, [
      [121, 122, 120], [126, 125, 127], [129, 131, 128], [132, 132, 134], [135, 134, 136], [137, 139, 137], [139, 138, 141],
      [141, 143, 140], [143, 142, 145], [145, 147, 144], [148, 147, 150], [151, 153, 150], [155, 154, 157], [159, 162, 158],
    ], { 6: { excluded: true, exclusion_reason: "Made-up clot" } })),
  },
  // A percent criterion with an absolute floor (8% or 0.2 mg/dL).
  percentWithFloor: {
    testName: "Made-up Assay F", instrument: AB.join(", "), analyst: "IT", date: "2026-11-30", studyType: "method_comparison",
    cliaAllowableError: 0.08, teaIsPercentage: 1, teaUnit: "%", cliaAbsoluteFloor: 0.2, cliaAbsoluteUnit: "mg/dL",
    instruments: JSON.stringify(AB),
    dataPoints: JSON.stringify(pts(AB, [
      [0.5, 0.55], [0.7, 0.68], [0.9, 0.95], [1.1, 1.08], [1.4, 1.46], [1.8, 1.77], [2.3, 2.41], [3.1, 3.02], [4.4, 4.58], [6.2, 6.05], [8.5, 8.83],
    ])),
  },
  // Calibration Verification + Correlation, three analyzers on six known-value levels.
  calVerCorrelation: {
    testName: "Made-up Assay C", instrument: ABC.join(", "), analyst: "IT", date: "2026-11-30", studyType: "cal_ver_correlation",
    cliaAllowableError: 1, teaIsPercentage: 0, teaUnit: "mg/dL", cliaAbsoluteFloor: null, cliaAbsoluteUnit: null,
    instruments: JSON.stringify(ABC), material: "Made-up linearity material",
    dataPoints: JSON.stringify([
      [4.0, 4.1, 3.9, 4.0], [6.0, 6.1, 6.0, 5.9], [8.0, 7.9, 8.1, 8.0], [10.0, 10.2, 9.9, 10.1], [12.0, 12.1, 11.8, 12.2], [14.0, 13.8, 14.1, 14.0],
    ].map((r, i) => ({ level: i + 1, expectedValue: r[0], instrumentValues: { "Analyzer A": r[1], "Analyzer B": r[2], "Analyzer C": r[3] } }))),
  },
} as const;

export type LegacyCase = keyof typeof LEGACY_STUDIES;
