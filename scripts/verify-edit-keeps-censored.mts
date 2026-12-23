// scripts/verify-edit-keeps-censored.mts
// Receipt (2026-12-23): Edit reads every saved censored value ("<17", ">500") back into the form exactly as stored, and a save
// from Edit (Run Study and Save Draft) stores it unchanged, for every VeritaCheck study type whose form or file import takes one:
// calibration verification, the combined study and method comparison (the grid), precision (simple and by run), reference range
// verification, and accuracy/bias, linearity and reportable range (their replicate cells). Before the fix the last three read a
// saved "<17" as a blank (readLevelsForm), so a save from Edit dropped it. Made-up values. Exits 1 on any failure.
// Run: npx tsx scripts/verify-edit-keeps-censored.mts
import { readStudyForms, studyDraftFields, buildLevelsPayload, buildPrecisionPayload, buildRefIntervalPayload, methodComparisonDataPoints } from "../client/src/lib/studyFormPayload";

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const lt = (v: number) => ({ censored: true, censor_direction: "below", censor_value: v });
const gt = (v: number) => ({ censored: true, censor_direction: "above", censor_value: v });
// Every censored value in a saved blob, in order, as "<17" / ">500".
const censoredIn = (x: unknown, out: string[] = []): string[] => {
  if (Array.isArray(x)) x.forEach((v) => censoredIn(v, out));
  else if (x && typeof x === "object") {
    const o = x as any;
    if (o.censored === true && (o.censor_direction === "below" || o.censor_direction === "above")) out.push(`${o.censor_direction === "below" ? "<" : ">"}${o.censor_value}`);
    else Object.values(o).forEach((v) => censoredIn(v, out));
  }
  return out;
};
const roundTrip = (label: string, studyType: string, saved: unknown, save: (forms: any) => unknown) => {
  const forms = readStudyForms({ studyType, dataPoints: JSON.stringify(saved) });
  const want = censoredIn(saved);
  let got: string[] = [];
  try { got = censoredIn(JSON.parse(JSON.stringify(save(forms)))); } catch (e: any) { got = [`error: ${e?.message}`]; }
  check(`${label}: ${want.join(", ")} kept through Edit and the save`, want.length > 0 && JSON.stringify(got) === JSON.stringify(want), `saved ${JSON.stringify(want)}, after ${JSON.stringify(got)}`);
};

// The grid (calibration verification, the combined study, method comparison).
const grid = [[120, 120, lt(117)], [130, 131, 129], [500, gt(500), 498]].map(([e, a, b], i) => ({ level: i + 1, expectedValue: e, instrumentValues: { "Analyzer A": a, "Analyzer B": b } }));
roundTrip("calibration verification", "cal_ver", grid, (f) => f.grid?.points);
roundTrip("combined study", "cal_ver_correlation", grid, (f) => f.grid?.points);
roundTrip("method comparison", "method_comparison", grid, (f) => methodComparisonDataPoints({ ...(f.grid?.assay ?? { assayType: "quantitative", qualCategories: [], qualPassThreshold: 0.9, gradePreset: "plus", customGrades: [], semiQuantPassThreshold: 0.8 }), points: f.grid?.points ?? [] } as any));

// Precision, simple and by run.
const precSimple = [{ level: 1, levelName: "Low", values: [lt(0.5), 0.6, 0.62, 0.61, 0.59] }, { level: 2, levelName: "High", values: [10, gt(12), 10.1, 9.9, 10.2] }];
roundTrip("precision", "precision", precSimple, (f) => buildPrecisionPayload(f.precision).dataPoints);
roundTrip("precision, Save Draft", "precision", precSimple, (f) => JSON.parse(String(studyDraftFields("precision", f)?.dataPoints ?? "null")));
const precRuns = [{ level: 1, levelName: "Low", days: [[lt(0.5), 0.6], [0.61, 0.62]], numDays: 2, runsPerDay: 1, replicatesPerRun: 2, values: [lt(0.5), 0.6, 0.61, 0.62] }];
roundTrip("precision by run", "precision", precRuns, (f) => buildPrecisionPayload(f.precision).dataPoints);

// Reference range verification.
const ref = { specimens: Array.from({ length: 20 }, (_, i) => ({ specimenId: `S${String(i + 1).padStart(3, "0")}`, value: i === 3 ? lt(2) : i === 7 ? gt(300) : 100 + i })), refLow: 3, refHigh: 250, analyte: "made-up", units: "U/L" };
roundTrip("reference range verification", "ref_interval", ref, (f) => buildRefIntervalPayload(f.ref_interval).dataPoints);

// Accuracy/bias, linearity, reportable range: Run Study and Save Draft.
const levels = { analyte: "made-up", units: "mg/dL", levels: [
  { name: "L1", assigned_value: 20, replicates: [lt(17), 19, 21] },
  { name: "L2", assigned_value: 100, replicates: [100, 101, 99] },
  { name: "L3", assigned_value: 500, replicates: [gt(500), 498, 502] },
] };
for (const t of ["linearity", "accuracy_bias", "reportable_range"] as const) {
  roundTrip(`${t}, Run Study`, t, levels, (f) => buildLevelsPayload(t, f[t]).dataPoints);
  roundTrip(`${t}, Save Draft`, t, levels, (f) => JSON.parse(String(studyDraftFields(t, f)?.dataPoints ?? "null")));
  const f = readStudyForms({ studyType: t, dataPoints: JSON.stringify(levels) })[t] as any;
  const rebuilt = buildLevelsPayload(t, f).dataPoints as any;
  check(`${t}: each replicate where it was saved`, JSON.stringify(rebuilt.levels.map((l: any) => l.replicates)) === JSON.stringify(levels.levels.map((l) => l.replicates)), JSON.stringify(rebuilt.levels.map((l: any) => l.replicates)));
}
// A level the form counts: a censored replicate is entered (filled), and the form's arithmetic reads the numbers only.
{
  const f = readStudyForms({ studyType: "linearity", dataPoints: JSON.stringify(levels) }).linearity as any;
  const built = buildLevelsPayload("linearity", f).builtLevels as any[];
  check("the form counts a censored replicate as entered and computes on the numbers", built[0].filled === 3 && JSON.stringify(built[0].replicates) === "[19,21]", JSON.stringify(built[0]));
}
console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
