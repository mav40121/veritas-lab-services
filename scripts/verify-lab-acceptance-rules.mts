// scripts/verify-lab-acceptance-rules.mts
//
// B26 receipt: the laboratory's acceptance rules on calculated statistics (shared/labAcceptanceRules.ts), on known inputs with
// expected outcomes. Runs the results page's own calculation (client/src/lib/studyResults.ts computeStudyResults) on made-up studies
// and checks each statistic's value, each comparison's edges, the verdict fold (CLIA AND every rule), the sentence (PASS and FAIL in
// the same words), a rule set aside, and that a study with no rules is untouched. No lab data.
//
//   npx tsx scripts/verify-lab-acceptance-rules.mts
import { computeStudyResults } from "../client/src/lib/studyResults";
import { calculateQualitative, type DataPoint } from "../client/src/lib/calculations";
import { LEGACY_STUDIES } from "../tests/integration/regressionModelRows";
import {
  STATISTICS, evaluateLabRules, foldRulesIntoStatus, labRulesSentence, meetsRule, normalizeRuleInput, overallWithRules, ruleText,
  type RulesSnapshot, type SnapshotRule,
} from "../shared/labAcceptanceRules";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `\n      ${detail}`}`);
  if (!ok) failures++;
}
const close = (a: number | null | undefined, b: number, tol = 1e-6) => a != null && Math.abs(a - b) <= tol;
let nextId = 1;
const rule = (o: Partial<SnapshotRule> & { statistic: string; comparison: SnapshotRule["comparison"] }): SnapshotRule => ({
  id: nextId++, name: o.name ?? o.statistic, studyType: o.studyType ?? "method_comparison", analyte: null, param: null, low: null, high: null,
  source: "Made-up source", setAside: null, ...o,
});
const snap = (rules: SnapshotRule[]): RulesSnapshot => ({ v: 1, at: "2026-12-03T12:00:00Z", analyte: null, rules });
const study = (over: Record<string, unknown>) => ({ id: 1, analyst: "IT", date: "2026-12-03", status: "pass", createdAt: "2026-12-03T12:00:00Z", ...over }) as any;

// 1. Correlation / Method Comparison, two analyzers, saved before the model choice (Deming line): slope 1.015078, intercept
// -1.140361, r squared 0.997384, Bland-Altman mean difference 1.6 and 0.843770%.
{
  const r = computeStudyResults(study(LEGACY_STUDIES.twoAnalyzers)) as any;
  const val = (k: string, p: number | null = null) => STATISTICS.find((s) => s.key === k)!.values(r, p)[0]?.value;
  check("MC slope is the Deming line's (1.015078)", close(val("mc_slope"), 1.015077638796041));
  check("MC intercept (-1.140361)", close(val("mc_intercept"), -1.1403608511804464));
  check("MC r is the square root of r squared (0.998691)", close(val("mc_r"), Math.sqrt(0.9973842679254795)));
  check("MC mean bias 1.6 and 0.843770%", close(val("mc_mean_bias"), 1.6) && close(val("mc_mean_bias_pct"), 0.8437699717672345));
  const at126 = -1.1403608511804464 + (1.015077638796041 - 1) * 126;
  check("MC bias at decision point 126: intercept + (slope - 1) x 126 = 0.759422", close(val("mc_bias_at_point", 126), at126) && close(at126, 0.759422, 1e-5));
  check("MC bias at decision point 126 in percent = 0.602716%", close(val("mc_bias_at_point_pct", 126), (at126 / 126) * 100) && close((at126 / 126) * 100, 0.602716, 1e-5));
  const ev = evaluateLabRules(snap([
    rule({ name: "Slope goal", statistic: "mc_slope", comparison: "between", low: 0.95, high: 1.05 }),
    rule({ name: "Tight slope", statistic: "mc_slope", comparison: "between", low: 0.99, high: 1.01 }),
    rule({ name: "Correlation", statistic: "mc_r", comparison: "at_least", low: 0.975 }),
  ]), r)!;
  check("MC: slope 1.015 is met for 0.95 to 1.05 and not met for 0.99 to 1.01", ev.outcomes[0].met === true && ev.outcomes[1].met === false, JSON.stringify(ev.outcomes.map((o) => o.met)));
  check("MC: r 0.9987 at least 0.975 is met; 2 of 3 met", ev.outcomes[2].met === true && ev.metCount === 2 && ev.applied === 3 && !ev.allMet);
  check("MC: values print to the statistic's places (1.015)", ev.outcomes[0].valueText === "1.015", ev.outcomes[0].valueText);
  check("MC: CLIA PASS with a rule not met is FAIL overall; the stored pass folds to fail", r.overallPass === true && !overallWithRules(true, ev) && foldRulesIntoStatus("pass", ev) === "fail");
  check("MC: a fail never folds to pass, a draft is left alone", foldRulesIntoStatus("fail", { ...ev, allMet: true }) === "fail" && foldRulesIntoStatus("draft", ev) === "draft");
  const failS = labRulesSentence(ev, true)!;
  const passEv = evaluateLabRules(snap([rule({ name: "Slope goal", statistic: "mc_slope", comparison: "between", low: 0.95, high: 1.05 })]), r)!;
  const passS = labRulesSentence(passEv, true)!;
  check("Sentence (not met): names each rule, met or not met with the value, and the overall result",
    failS === "The laboratory's own acceptance rules: Slope goal (Slope from 0.95 to 1.05): met, 1.015; Tight slope (Slope from 0.99 to 1.01): not met, 1.015; Correlation (Correlation coefficient (r) at least 0.975): met, 0.9987. With these rules, the study's overall result is FAIL.", failS);
  check("Sentence (met): the same words, PASS", passS === "The laboratory's own acceptance rules: Slope goal (Slope from 0.95 to 1.05): met, 1.015. With these rules, the study's overall result is PASS.", passS);
  check("Sentence: no instruction to the director, no em or en dash", !/\b(do not|should|must not|review)\b/i.test(failS + passS) && !/[–—]/.test(failS + passS));
}

// 2. Three comparison analyzers in units: each analyzer is judged, every one must meet the rule.
{
  const r = computeStudyResults(study(LEGACY_STUDIES.threeAnalyzersUnits)) as any;
  const ev = evaluateLabRules(snap([rule({ name: "Slope", statistic: "mc_slope", comparison: "at_most", high: 1.02 })]), r)!;
  const o = ev.outcomes[0];
  check("Two comparison analyzers: one value each, labeled", o.values.length === 2 && o.values[0].label === "Analyzer B" && o.values[1].label === "Analyzer C", JSON.stringify(o.values));
  check("Analyzer B 1.0314 > 1.02 not met, Analyzer C 1.0138 met: the rule is not met", o.values[0].met === false && o.values[1].met === true && o.met === false);
  check("Sentence for several values counts them (1 of 2 meet it)", labRulesSentence(ev, true)!.includes("not met, 1 of 2 meet it"));
}

// 3. Precision, CV per level: 40.1 mean, SD 0.737865, CV 1.840062%.
{
  const dp = JSON.stringify([{ level: 1, levelName: "Level 1", values: [40, 41, 40, 39, 40, 41, 40, 40, 39, 41] }, { level: 2, levelName: "Level 2", values: [200, 204, 196, 202, 198, 201, 199, 203, 197, 200] }]);
  const r = computeStudyResults(study({ testName: "Albumin", instrument: "A", studyType: "precision", cliaAllowableError: 0.08, teaIsPercentage: 1, teaUnit: "%", instruments: "[\"A\"]", dataPoints: dp })) as any;
  const cv = STATISTICS.find((s) => s.key === "prec_cv")!;
  const every = cv.values(r, null);
  check("Precision CV: one value per level (1.840062%, Level 2)", every.length === 2 && close(every[0].value, (Math.sqrt(4.9 / 9) / 40.1) * 100) && every[1].label === "Level 2", JSON.stringify(every));
  const ev = evaluateLabRules(snap([
    rule({ name: "CV 2%", studyType: "precision", statistic: "prec_cv", comparison: "at_most", high: 2 }),
    rule({ name: "CV 1.5% at level 1", studyType: "precision", statistic: "prec_cv", param: 1, comparison: "at_most", high: 1.5 }),
    rule({ name: "SD at level 1", studyType: "precision", statistic: "prec_sd", param: 1, comparison: "at_most", high: 0.8 }),
  ]), r)!;
  check("Precision: CV at most 2% at every level is met", ev.outcomes[0].met === true, ev.outcomes[0].valueText);
  check("Precision: CV at most 1.5% at level 1 is not met (1.84%)", ev.outcomes[1].met === false && ev.outcomes[1].valueText === "Level 1: 1.84%", ev.outcomes[1].valueText);
  check("Precision: SD at most 0.8 at level 1 is met (0.7379)", ev.outcomes[2].met === true && ev.outcomes[2].valueText === "Level 1: 0.7379", ev.outcomes[2].valueText);
  check("Precision: rule text reads 'at most 2%', statistic 'CV (%), every level'", ev.outcomes[0].ruleText === "at most 2%" && ev.outcomes[0].statisticText === "CV (%), every level");
}

// 4. Linearity: level means 5% above assigned, so every recovery is 105% and the slope 1.05.
{
  const levels = [110, 130, 150, 170].map((a, i) => ({ name: `L${i + 1}`, assigned_value: a, replicates: [a * 1.05 - 0.5, a * 1.05, a * 1.05 + 0.5] }));
  const r = computeStudyResults(study({ testName: "Albumin", instrument: "A", studyType: "linearity", cliaAllowableError: 0.08, teaIsPercentage: 1, teaUnit: "%", instruments: "[\"A\"]", dataPoints: JSON.stringify({ analyte: "Albumin", units: "g/dL", levels }) })) as any;
  const ev = evaluateLabRules(snap([
    rule({ name: "Recovery 95 to 105", studyType: "linearity", statistic: "lin_recovery", comparison: "between", low: 95, high: 105 }),
    rule({ name: "Recovery 97 to 103", studyType: "linearity", statistic: "lin_recovery", comparison: "between", low: 97, high: 103 }),
    rule({ name: "Mean recovery", studyType: "linearity", statistic: "lin_mean_recovery", comparison: "between", low: 97, high: 103 }),
    rule({ name: "Slope", studyType: "linearity", statistic: "lin_slope", comparison: "at_most", high: 1.05 }),
  ]), r)!;
  check("Linearity: recovery 105% at every level meets 95 to 105 (the edge counts)", ev.outcomes[0].met === true && ev.outcomes[0].values.length === 4, ev.outcomes[0].valueText);
  check("Linearity: and not 97 to 103", ev.outcomes[1].met === false);
  check("Linearity: mean recovery 105% not within 97 to 103", ev.outcomes[2].met === false && ev.outcomes[2].valueText === "105.00%", ev.outcomes[2].valueText);
  check("Linearity: slope 1.05 at most 1.05 is met", ev.outcomes[3].met === true && close(r.slope, 1.05));
}

// 5. Calibration verification, one analyzer 2 above at every level: slope 1, intercept 2, recovery 101.67, 101.43, 101.25%.
{
  const pts = [[120, 122], [140, 142], [160, 162]].map(([e, v], i) => ({ level: i + 1, expectedValue: e, instrumentValues: { "Analyzer A": v } }));
  const r = computeStudyResults(study({ testName: "Sodium", instrument: "A", studyType: "cal_ver", cliaAllowableError: 4, teaIsPercentage: 0, teaUnit: "mmol/L", instruments: "[\"Analyzer A\"]", dataPoints: JSON.stringify(pts) })) as any;
  const ev = evaluateLabRules(snap([
    rule({ name: "Intercept", studyType: "cal_ver", statistic: "cv_intercept", comparison: "between", low: -1, high: 1 }),
    rule({ name: "Recovery", studyType: "cal_ver", statistic: "cv_recovery", comparison: "between", low: 98, high: 102 }),
    rule({ name: "Mean recovery", studyType: "cal_ver", statistic: "cv_mean_recovery", comparison: "at_most", high: 101 }),
  ]), r)!;
  check("Cal ver: intercept 2.000 is outside -1 to 1", ev.outcomes[0].met === false && ev.outcomes[0].valueText === "2.000", ev.outcomes[0].valueText);
  check("Cal ver: recovery 101.67, 101.43, 101.25% within 98 to 102", ev.outcomes[1].met === true && ev.outcomes[1].values.length === 3);
  check("Cal ver: mean recovery 101.45% above 101", ev.outcomes[2].met === false && close(ev.outcomes[2].values[0].value, (122 / 120 + 142 / 140 + 162 / 160) / 3 * 100));
}

// 6. Accuracy / bias: absolute bias percent per level.
{
  const levels = [{ name: "Low", assigned_value: 50, replicates: [51, 51, 51] }, { name: "High", assigned_value: 200, replicates: [196, 196, 196] }];
  const r = computeStudyResults(study({ testName: "Glucose", instrument: "A", studyType: "accuracy_bias", cliaAllowableError: 0.08, teaIsPercentage: 1, teaUnit: "%", instruments: "[\"A\"]", dataPoints: JSON.stringify({ analyte: "Glucose", units: "mg/dL", levels }) })) as any;
  const ev = evaluateLabRules(snap([rule({ name: "Bias 2.5%", studyType: "accuracy_bias", statistic: "ab_bias_pct", comparison: "at_most", high: 2.5 })]), r)!;
  check("Accuracy: |bias| 2% at Low and 2% at High, at most 2.5% met", ev.outcomes[0].met === true && ev.outcomes[0].valueText === "Low: 2.00%; High: 2.00%", ev.outcomes[0].valueText);
}

// 7. Qualitative: 3 of 5 agree (60%).
{
  const rows = ["Positive", "Negative", "Positive", "Negative", "Positive"].map((c, i) => ({
    level: i + 1, expectedValue: null, instrumentValues: {}, expectedCategory: c, instrumentCategories: { New: i < 2 ? (c === "Positive" ? "Negative" : "Positive") : c },
  })) as DataPoint[];
  const r = calculateQualitative(rows, ["New"], ["Positive", "Negative"], 0.9);
  const ev = evaluateLabRules(snap([
    rule({ name: "Agreement", statistic: "qual_agreement", comparison: "at_least", low: 90 }),
    rule({ name: "Slope on a qualitative study", statistic: "mc_slope", comparison: "at_most", high: 2 }),
  ]), r)!;
  check("Qualitative: 60% agreement is not at least 90%", ev.outcomes[0].met === false && ev.outcomes[0].valueText === "60.0%", ev.outcomes[0].valueText);
  check("A statistic the study doesn't calculate reads 'not available' and is not met", ev.outcomes[1].met === false && ev.outcomes[1].valueText === "not available for this study");
}

// 8. A rule set aside for the study is listed, not judged; a study with no snapshot is untouched.
{
  const r = computeStudyResults(study(LEGACY_STUDIES.twoAnalyzers)) as any;
  const aside = rule({ name: "Tight slope", statistic: "mc_slope", comparison: "between", low: 0.99, high: 1.01, setAside: { reason: "Made-up reason", byUserId: 1, byName: "Made Up", at: "2026-12-03T12:00:00Z", locked: true } });
  const ev = evaluateLabRules(snap([aside]), r)!;
  check("Set aside: met is null, nothing applied, the overall result is the CLIA one", ev.outcomes[0].met === null && ev.applied === 0 && ev.allMet && overallWithRules(true, ev) && foldRulesIntoStatus("pass", ev) === "pass");
  check("Set aside: the sentence says so", labRulesSentence(ev, true)!.includes("Tight slope (Slope from 0.99 to 1.01): set aside for this study"));
  check("No snapshot: no evaluation, no sentence, the CLIA verdict as is", evaluateLabRules(null, r) === null && labRulesSentence(null, true) === null && foldRulesIntoStatus("pass", null) === "pass" && overallWithRules(false, null) === false);
}

// 9. Comparisons at their edges, and the editor's checks.
{
  check("at_most includes the value; at_least too; between both ends", meetsRule(1.05, { comparison: "at_most", low: null, high: 1.05 }) && meetsRule(0.975, { comparison: "at_least", low: 0.975, high: null })
    && meetsRule(0.95, { comparison: "between", low: 0.95, high: 1.05 }) && !meetsRule(1.0500001, { comparison: "between", low: 0.95, high: 1.05 }));
  check("rule text: 'from 0.95 to 1.05', 'at most 5%'", ruleText({ statistic: "mc_slope", comparison: "between", low: 0.95, high: 1.05 }) === "from 0.95 to 1.05" && ruleText({ statistic: "prec_cv", comparison: "at_most", low: null, high: 5 }) === "at most 5%");
  const ok = normalizeRuleInput({ name: " Slope goal ", studyType: "method_comparison", statistic: "mc_slope", comparison: "between", low: "0.95", high: 1.05, source: "CLSI EP09" });
  check("editor: a good rule is kept, trimmed, numbers read", ok.ok && ok.rule.name === "Slope goal" && ok.rule.low === 0.95 && ok.rule.high === 1.05 && ok.rule.param === null);
  const bad = [
    normalizeRuleInput({ name: "x", studyType: "precision", statistic: "mc_slope", comparison: "at_most", high: 1 }),
    normalizeRuleInput({ name: "x", studyType: "method_comparison", statistic: "mc_bias_at_point", comparison: "at_most", high: 1 }),
    normalizeRuleInput({ name: "x", studyType: "method_comparison", statistic: "mc_slope", comparison: "between", low: 1.1, high: 0.9 }),
    normalizeRuleInput({ name: "", studyType: "method_comparison", statistic: "mc_slope", comparison: "at_most", high: 1 }),
    normalizeRuleInput({ name: "x", studyType: "lot_to_lot", statistic: "mc_slope", comparison: "at_most", high: 1 }),
    normalizeRuleInput({ name: "x", studyType: "precision", statistic: "prec_cv", param: 1.5, comparison: "at_most", high: 1 }),
    normalizeRuleInput({ name: "x", studyType: "method_comparison", statistic: "mc_slope", comparison: "formula", high: 1 }),
  ];
  check("editor refuses: another type's statistic, a decision point missing, low above high, no name, an unsupported type, a part level, an unknown comparison",
    bad.every((b) => !b.ok), JSON.stringify(bad.map((b) => (b.ok ? "ok" : b.code))));
}

console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
