// tests/integration/studyExportFixtures.ts
//
// B14d: one made-up study of every VeritaCheck study type (and every regression model), as the body POST
// /api/labs/:labId/studies takes. Made-up analyzers, specimens and values only; no person or facility.

const s = (v: unknown) => JSON.stringify(v);
const A = "Made-up Analyzer A", B = "Made-up Analyzer B", C = "Made-up Analyzer C";
const common = (testName: string, studyType: string, extra: Record<string, unknown> = {}) => ({
  testName, instrument: A, analyst: "Made Up", date: "2026-11-30", studyType, cliaAllowableError: 0.1,
  teaIsPercentage: 1, teaUnit: "%", cliaAbsoluteFloor: null, cliaAbsoluteUnit: null, cliaPresetLabel: "Lab-defined",
  instruments: s([A]), status: "pass", createdAt: "2026-11-30T15:00:00.000Z", ...extra,
});

// Paired results for a method comparison: y = 1.03 x - 0.4 with a made-up wobble, 14 samples.
const mcPairs = (n = 14) => Array.from({ length: n }, (_, i) => {
  const x = 12 + i * 17.5 + (i % 3) * 1.3;
  const y = +(1.03 * x - 0.4 + ((i * 7) % 5 - 2) * 0.9).toFixed(1);
  return [+x.toFixed(1), y] as [number, number];
});

export interface Fixture { key: string; label: string; body: Record<string, unknown> }

export function studyFixtures(): Fixture[] {
  const out: Fixture[] = [];
  // Calibration verification: two analyzers, one point excluded, analyzer B has no result at one level.
  out.push({ key: "cal_ver", label: "Calibration Verification / Linearity", body: common("Made-up Creatinine", "cal_ver", {
    instruments: s([A, B]), cliaAbsoluteFloor: 0.2, cliaAbsoluteUnit: "mg/dL", cliaPresetLabel: "Creatinine (±10% or ±0.2 mg/dL)",
    dataPoints: s([
      { level: 1, expectedValue: 0.5, instrumentValues: { [A]: 0.52, [B]: 0.49 } },
      { level: 2, expectedValue: 1.8, instrumentValues: { [A]: 1.84, [B]: 1.77 } },
      { level: 3, expectedValue: 4.2, instrumentValues: { [A]: 4.31, [B]: null } },
      { level: 4, expectedValue: 8.5, instrumentValues: { [A]: 8.62, [B]: 8.41 }, customLabel: "MU-4" },
      { level: 5, expectedValue: 13.0, instrumentValues: { [A]: 13.4, [B]: 12.8 } },
      { level: 6, expectedValue: 16.0, instrumentValues: { [A]: 19.0, [B]: 18.7 }, excluded: true, exclusion_reason: "Made-up: sample short", excluded_at: "2026-11-30T15:10:00.000Z", excluded_by_user_id: 1 },
    ]),
  }) });
  out.push({ key: "cal_ver_correlation", label: "Calibration Verification + Correlation", body: common("Made-up Glucose", "cal_ver_correlation", {
    instruments: s([A, B, C]), cliaAbsoluteFloor: 6, cliaAbsoluteUnit: "mg/dL", regressionModel: "deming",
    dataPoints: s([[40, 41, 39.5, 40.6], [90, 92, 89, 91.5], [150, 151, 148, 153], [250, 247, 252, 249], [400, 405, 396, 402]]
      .map(([e, a, b, c], i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [A]: a, [B]: b, [C]: c } }))),
  }) });
  // Correlation / Method Comparison, quantitative, one study per regression model; the Deming one has a gap.
  const mcBody = (model: string | null, gap: boolean) => common(`Made-up Potassium ${model ?? "saved before"}`, "method_comparison", {
    instruments: s([A, B]), teaIsPercentage: 0, cliaAllowableError: 6, teaUnit: "mg/dL", cliaPresetLabel: "Lab-defined",
    ...(model ? { regressionModel: model } : {}),
    dataPoints: s(mcPairs().map(([x, y], i) => ({ level: i + 1, expectedValue: null, instrumentValues: { [A]: x, [B]: gap && i === 4 ? null : y } }))),
  });
  out.push({ key: "mc_deming", label: "Correlation / Method Comparison (Deming, a missing result)", body: mcBody("deming", true) });
  out.push({ key: "mc_saved_before", label: "Correlation / Method Comparison (saved before the model choice)", body: mcBody(null, false) });
  out.push({ key: "mc_ols", label: "Correlation / Method Comparison (OLS)", body: mcBody("ols", false) });
  out.push({ key: "mc_weighted_deming", label: "Correlation / Method Comparison (weighted Deming)", body: mcBody("weighted_deming", false) });
  out.push({ key: "mc_passing_bablok", label: "Correlation / Method Comparison (Passing-Bablok)", body: mcBody("passing_bablok", false) });
  const cat = (pairs: Array<[string, string]>) => pairs.map(([e, c], i) => ({ level: i + 1, expectedValue: null, instrumentValues: {}, expectedCategory: e, instrumentCategories: { [B]: c } }));
  out.push({ key: "mc_qualitative", label: "Correlation / Method Comparison (qualitative)", body: common("Made-up hCG", "method_comparison", {
    instruments: s([A, B]),
    dataPoints: s({ assayType: "qualitative", categories: ["Positive", "Negative"], passThreshold: 0.9, points: cat([
      ["Positive", "Positive"], ["Negative", "Negative"], ["Positive", "Positive"], ["Negative", "Positive"], ["Positive", "Positive"], ["Negative", "Negative"],
      ["Positive", "Positive"], ["Negative", "Negative"], ["Positive", "Negative"], ["Negative", "Negative"], ["Positive", "Positive"], ["Negative", "Negative"]]) }),
  }) });
  out.push({ key: "mc_semi_quantitative", label: "Correlation / Method Comparison (semi-quantitative)", body: common("Made-up Urine Protein", "method_comparison", {
    instruments: s([A, B]),
    dataPoints: s({ assayType: "semi_quantitative", gradeScale: ["Negative", "Trace", "1+", "2+", "3+"], passThreshold: 0.8, points: cat([
      ["Negative", "Negative"], ["Trace", "Trace"], ["1+", "2+"], ["3+", "3+"], ["2+", "2+"], ["Trace", "Negative"], ["1+", "1+"], ["Negative", "1+"], ["2+", "3+"], ["3+", "2+"]]) }),
  }) });
  out.push({ key: "precision_simple", label: "Precision (simple, vendor SD and target)", body: common("Made-up Sodium QC", "precision", {
    cliaAllowableError: 0.05, cliaAbsoluteFloor: 4, cliaAbsoluteUnit: "mmol/L", vendorSd: 1.2, vendorSdConcentration: 140, targetMean: 139.5,
    dataPoints: s([
      { level: 1, levelName: "Made-up Low", values: [120.1, 121.0, 119.4, 120.6, 120.2, 119.8, 121.3, 120.0, 119.6, 120.9, 120.4, 119.9, 120.7, 120.1, 119.5, 120.8, 120.3, 120.0, 119.7, 121.1] },
      { level: 2, levelName: "Made-up High", values: [140.2, 139.1, 141.0, 140.5, 139.8, 140.9, 139.4, 140.1, 140.7, 139.6, 140.3, 141.2, 139.9, 140.4, 140.0, 139.7, 140.8, 140.2, 139.5, 140.6] },
    ]),
  }) });
  const advDays = (base: number) => Array.from({ length: 5 }, (_, d) => [0, 1, 2, 3].map((k) => +(base + ((d * 3 + k * 5) % 7) * 0.15 - 0.4 + (d % 2) * 0.2).toFixed(2)));
  out.push({ key: "precision_advanced", label: "Precision (advanced, nested ANOVA)", body: common("Made-up Glucose QC", "precision", {
    cliaAllowableError: 0.06,
    dataPoints: s([
      { level: 1, levelName: "Made-up Level 1", values: [], days: advDays(5.2), numDays: 5, runsPerDay: 2, replicatesPerRun: 2 },
      { level: 2, levelName: "Made-up Level 2", values: [], days: advDays(15.8), numDays: 5, runsPerDay: 2, replicatesPerRun: 2 },
    ]),
  }) });
  const lotPairs = (cohort: string, base: number, n: number) => Array.from({ length: n }, (_, i) => ({ specimenId: `${cohort[0]}${String(i + 1).padStart(3, "0")}`, currentLot: +(base + i * 7.3).toFixed(1), newLot: +(base + i * 7.3 + ((i % 4) - 1.5) * 2.1).toFixed(1), cohort }));
  out.push({ key: "lot_to_lot", label: "Reagent Lot Verification", body: common("Made-up Fibrinogen", "lot_to_lot", {
    cliaAllowableError: 0.1, cliaAbsoluteFloor: 5, cliaAbsoluteUnit: "mg/dL",
    dataPoints: s({ sampleType: "both", data: [...lotPairs("Normal", 250, 10), ...lotPairs("Abnormal", 110, 8)] }),
  }) });
  out.push({ key: "pt_coag", label: "PT/INR Geometric Mean Calculator", body: common("Made-up PT/INR", "pt_coag", {
    cliaAllowableError: 0.2,
    dataPoints: s({
      module1Instruments: [{ name: A, ptValues: Array.from({ length: 20 }, (_, i) => +(11.4 + ((i * 7) % 11) * 0.18).toFixed(1)), isi: 1.05, ptRI: { low: 10.5, high: 13.6 }, inrRI: { low: 0.85, high: 1.15 }, reagentLot: "MU-PT-1" }],
      module2: { tea: 0.2, data: Array.from({ length: 12 }, (_, i) => ({ id: `M2-${i + 1}`, x: +(11 + i * 2.6).toFixed(1), y: +(11 + i * 2.6 + ((i % 3) - 1) * 0.5).toFixed(1) })) },
      module3: { tea: 0.15, data: Array.from({ length: 10 }, (_, i) => ({ id: `M3-${i + 1}`, x: +(12 + i * 3.1).toFixed(1), y: +(12.3 + i * 3.1 * 1.02).toFixed(1) })) },
    }),
  }) });
  out.push({ key: "qc_range", label: "QC Lot Verification", body: common("Made-up QC Glucose", "qc_range", {
    instruments: s([A, B]),
    dataPoints: s({ dateRange: { start: "2026-11-01", end: "2026-11-20" }, dataPoints: [
      { analyte: "Made-up Glucose", level: "Normal", analyzer: A, runs: [100, 101, 99, 102, 100, 98, 101, 100, 99, 101, 100, 102], priorLotRuns: [99, 100, 98, 101, 100], vendorMean: 100, vendorSD: 3 },
      { analyte: "Made-up Glucose", level: "Abnormal", analyzer: A, runs: [250, 252, 248, 251, 249, 250, 253, 247, 250, 251], priorLotRuns: [240, 242, 239, 241, 243] },
      { analyte: "Made-up Glucose", level: "Normal", analyzer: B, runs: [99, 100, 101, 100, 98, 102, 100], vendorMean: 104, vendorSD: 2 },
    ] }),
  }) });
  out.push({ key: "multi_analyte_coag", label: "Multi-Analyte Lot Comparison (Coag)", body: common("Made-up Coag Panel", "multi_analyte_coag", {
    cliaAllowableError: 0.2,
    dataPoints: s({ isi: 1.02, normalMeanPT: 12.3, teas: { pt: 0.2, aptt: 0.15, fib: 0.2 }, specimens: [
      { specimenId: "S001", ptNew: 12.1, ptOld: 12.0, apttNew: 30.2, apttOld: 29.8, fibNew: 301, fibOld: 296 },
      { specimenId: "S002", ptNew: 12.6, ptOld: 12.4, apttNew: 31.0, apttOld: 30.1, fibNew: 280, fibOld: 287 },
      { specimenId: "S003", ptNew: 11.9, ptOld: 12.2, apttNew: 28.7, apttOld: 29.5, fibNew: null, fibOld: null },
      { specimenId: "S004", ptNew: 13.0, ptOld: 12.8, apttNew: null, apttOld: null, fibNew: 350, fibOld: 341 },
      { specimenId: "S005", ptNew: 12.4, ptOld: 12.5, apttNew: 33.4, apttOld: 32.2, fibNew: 260, fibOld: 268 },
      { specimenId: "S006", ptNew: 13.3, ptOld: null, apttNew: 29.9, apttOld: 30.4, fibNew: 310, fibOld: 305 },
    ] }),
  }) });
  out.push({ key: "ref_interval", label: "Reference Range Verification", body: common("Made-up Sodium", "ref_interval", {
    dataPoints: s({ analyte: "Made-up Sodium", units: "mmol/L", refLow: 135, refHigh: 145, specimens: [
      ...Array.from({ length: 21 }, (_, i) => ({ specimenId: `S${String(i + 1).padStart(3, "0")}`, value: 134 + ((i * 5) % 12) })),
      { specimenId: "S022", value: { censored: true, censor_direction: "above", censor_value: 150 } },
    ] }),
  }) });
  out.push({ key: "sensitivity", label: "Sensitivity Verification", body: common("Made-up Troponin", "sensitivity", {
    cliaAllowableError: 0, teaIsPercentage: 0, teaUnit: "ng/L",
    dataPoints: s({ input: {
      mode: "verification", cbetaMethod: "ep17_formula",
      blanks: [0.1, 0.0, 0.2, 0.1, 0.0, 0.1, 0.3, 0.1, 0.2, 0.0, 0.1, 0.2].map((v, i) => ({ value: v, lot: i < 6 ? "MU-LOT-A" : "MU-LOT-B" })),
      lowLevel: [1.1, 0.9, 1.3, 1.0, 1.2, 0.8, 1.4, 1.0, 1.1, 1.2].map((v, i) => ({ value: v, sample: i < 5 ? "MU-S1" : "MU-S2" })),
      loqLevels: [{ expectedConcentration: 2, replicates: [2.4, 1.6, 2.9, 1.5, 2.2].map((value) => ({ value })) }, { expectedConcentration: 5, replicates: [5.1, 4.8, 5.3, 5.0, 4.9].map((value) => ({ value })) }],
      cvThreshold: 0.2, biasThreshold: 0.25, manufacturerClaim: { lob: 0.4, lod: 1.6, loq: 6 },
    } }),
  }) });
  const PATTERN = "LLLHHHLLLHHHLLLHHHLLL".split("");
  out.push({ key: "carryover", label: "Carryover", body: common("Made-up ALT carryover", "carryover", {
    cliaAllowableError: 0.01,
    dataPoints: s({ units: "U/L", specimens: PATTERN.map((t, i) => ({ sequence: i + 1, sample_type: t, value: t === "L" ? +(20 + ((i * 3) % 4) * 0.4 + (i > 0 && PATTERN[i - 1] === "H" ? 0.3 : 0)).toFixed(2) : 950 + i })) }),
  }) });
  const lv = (rows: Array<[string, number, number[]]>) => rows.map(([name, assigned_value, replicates]) => ({ name, assigned_value, replicates }));
  out.push({ key: "accuracy_bias", label: "Accuracy / Bias", body: common("Made-up ALT", "accuracy_bias", {
    cliaAllowableError: 0.15, cliaAbsoluteFloor: 6, cliaAbsoluteUnit: "U/L",
    dataPoints: s({ analyte: "Made-up ALT", units: "U/L", levels: lv([["QC Low", 40, [40, 41, 39, 42, 40]], ["QC High", 200, [198, 202, 201, 199, 205]]]) }),
  }) });
  out.push({ key: "linearity", label: "Linearity", body: common("Made-up Glucose linearity", "linearity", {
    dataPoints: s({ analyte: "Made-up Glucose", units: "mg/dL", claimed_range_low: 10, claimed_range_high: 500, levels: lv([["Level 1", 20, [20, 21, 19]], ["Level 2", 120, [120, 119, 122]], ["Level 3", 250, [252, 248, 251]], ["Level 4", 450, [447, 453, 446]]]) }),
  }) });
  out.push({ key: "linearity_units", label: "Linearity (criterion in units, one incomplete level)", body: common("Made-up Calcium linearity", "linearity", {
    teaIsPercentage: 0, cliaAllowableError: 1, teaUnit: "mg/dL",
    dataPoints: s({ analyte: "Made-up Calcium", units: "mg/dL", levels: lv([["Low", 5, [5.1, 5.0]], ["Mid", 9.8, [9.7, 9.9]], ["Empty", 12, []], ["High", 14.6, [14.4, 14.5]]]) }),
  }) });
  out.push({ key: "reportable_range", label: "Reportable Range", body: common("Made-up Calcium AMR", "reportable_range", {
    cliaAllowableError: 1, teaIsPercentage: 0, teaUnit: "mg/dL",
    dataPoints: s({ analyte: "Made-up Calcium", units: "mg/dL", claimed_range_low: 5, claimed_range_high: 15, levels: lv([["Low end", 5.2, [5.2, 5.3]], ["Mid", 9.8, [9.8, 9.7]], ["High end", 14.6, [14.6, 14.5]]]) }),
  }) });
  out.push({ key: "manual_diff", label: "Manual Differential", body: common("Made-up Manual Diff", "manual_diff", {
    dataPoints: s({ cellsCounted: 200, referenceSource: "Made-up automated analyzer", classes: [
      { name: "Neutrophils", manualCount: 118, referencePct: 61.2 }, { name: "Lymphocytes", manualCount: 52, referencePct: 24.5 },
      { name: "Monocytes", manualCount: 18, referencePct: 9.8 }, { name: "Eosinophils", manualCount: 10, referencePct: 3.6 }, { name: "Basophils", manualCount: 2, referencePct: 0.9 },
    ] }),
  }) });
  out.push({ key: "heparin_range", label: "Heparin Therapeutic Range", body: common("Made-up Heparin aPTT", "heparin_range", {
    dataPoints: s({ reagentLot: "MU-APTT-7", antiXaMethod: "Made-up chromogenic", targetLow: 0.3, targetHigh: 0.7, samples: Array.from({ length: 23 }, (_, i) => ({
      id: `H-${String(i + 1).padStart(2, "0")}`, patientCode: `P${(i % 12) + 1}`, antiXa: +(0.12 + i * 0.038).toFixed(3), aptt: +(38 + i * 3.4 + ((i % 4) - 1.5) * 2.2).toFixed(1),
      inr: +(1.0 + (i % 5) * 0.07).toFixed(2), plasma: "fresh", exclude: i === 22, excludeReason: i === 22 ? "Made-up: hemolyzed" : "",
    })) }),
  }) });
  return out;
}
