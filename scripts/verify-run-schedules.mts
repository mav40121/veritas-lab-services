// scripts/verify-run-schedules.mts
//
// B14f part 1: client/src/lib/runSchedule.ts builds a VeritaCheck run schedule only from counts the product already gives.
// Pins, for every study type that has a schedule:
//   1. the starting schedule is the product's recommendation exactly (days, runs, levels, replicates or samples), with no warning;
//   2. Run Study's minimums are studyMinimums.ts's (minFilledFor) and the form's own per-level checks, and a count below them warns
//      in red; a count between them and the recommendation warns in amber; at or above it, nothing;
//   3. changing days and runs recalculates the rows (spread in order, the earlier runs taking any extra) and keeps the totals;
//   4. every recommendation's words still appear where they are quoted from (the package page and the study form), and every
//      per-level Run Study check is still in the form, so a change there fails here;
//   5. types with no schedule (carryover loads its own sequence; single-run types) get none; inputs are clamped to the form's
//      bounds; no text says "CLSI" or carries an em or en dash.
// Run: npx tsx scripts/verify-run-schedules.mts
import { readFileSync } from "node:fs";
import {
  SCHEDULE_KEYS, SOURCES, RUN_STUDY_PER_LEVEL, DAYS_MAX, RUNS_MAX, buildRunSchedule, recommendedInput, scheduleKeyFor, scheduleQuery,
  type ScheduleKey,
} from "../client/src/lib/runSchedule";
import { minFilledFor } from "../client/src/lib/studyMinimums";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  :: ${detail}`}`); if (!ok) failures++; };

// The product's recommendation for each schedule, written out from its sources (not read from the module under test).
const EXPECTED: Record<ScheduleKey, { days: number; levels?: number; perLevel?: number; samples?: number; rows: number }> = {
  precision_simple: { days: 5, levels: 2, perLevel: 25, rows: 10 },        // package: 5 days x 5 replicates at two or more concentrations
  precision_advanced: { days: 5, levels: 2, perLevel: 25, rows: 10 },
  accuracy_bias: { days: 1, levels: 2, perLevel: 5, rows: 2 },             // form: 2-3 levels, 5 replicates per level minimum
  linearity: { days: 1, levels: 3, perLevel: 2, rows: 3 },                 // form: 3-5 levels, at least 2-3 replicates per level
  reportable_range: { days: 1, levels: 5, perLevel: 2, rows: 5 },          // package: 5-7 levels; form: at least 2 replicates per level
  sensitivity_establishment: { days: 2, levels: 2, perLevel: 60, rows: 4 },// form: ~60 blank and ~60 low-level ... multiple ... days
  sensitivity_verification: { days: 1, levels: 2, perLevel: 5, rows: 2 }, // Run Study: 5 blank, 5 low-level
  ref_interval: { days: 1, samples: 20, rows: 1 },                         // package: 20 reference subjects (adoption)
  method_comparison: { days: 1, samples: 40, rows: 1 },                    // package: About 40 paired patient specimens
  qualitative_agreement: { days: 1, samples: 40, rows: 1 },
  lot_to_lot: { days: 1, samples: 20, rows: 1 },                           // form: Minimum 20 specimens recommended
  multi_analyte_coag: { days: 1, samples: 20, rows: 1 },                   // form: Random Patients (20+)
  qc_range: { days: 10, levels: 2, perLevel: 10, rows: 20 },               // form: Minimum 10 runs recommended per level
};
// What Run Study accepts, from studyMinimums.ts and the form's checks.
const RUN_STUDY: Record<ScheduleKey, { levels?: number; perLevel?: number; samples?: number }> = {
  precision_simple: { levels: minFilledFor("precision", 1), perLevel: 3 }, precision_advanced: { levels: minFilledFor("precision", 1), perLevel: 3 },
  accuracy_bias: { levels: minFilledFor("accuracy_bias"), perLevel: 5 }, linearity: { levels: minFilledFor("linearity"), perLevel: 2 },
  reportable_range: { levels: minFilledFor("reportable_range"), perLevel: 2 },
  sensitivity_establishment: { perLevel: minFilledFor("sensitivity") }, sensitivity_verification: { perLevel: minFilledFor("sensitivity") },
  ref_interval: { samples: minFilledFor("ref_interval") }, method_comparison: { samples: minFilledFor("method_comparison") },
  qualitative_agreement: { samples: minFilledFor("method_comparison") }, lot_to_lot: { samples: minFilledFor("lot_to_lot") },
  multi_analyte_coag: { samples: minFilledFor("multi_analyte_coag") }, qc_range: { levels: minFilledFor("qc_range"), perLevel: 3 },
};

// ── 1. The starting schedule is the recommendation ──
check("1. thirteen schedules", SCHEDULE_KEYS.length === 13 && Object.keys(EXPECTED).length === 13);
for (const key of SCHEDULE_KEYS) {
  const s = buildRunSchedule(key, recommendedInput(key));
  const e = EXPECTED[key];
  const per = s.levelNames.length ? Object.values(s.perLevelTotals) : [];
  const ok = s.input.days === e.days && s.input.runsPerDay === 1
    && (e.levels == null || s.levelNames.length === e.levels) && (e.perLevel == null || per.every((n) => n === e.perLevel))
    && (e.samples == null || s.sampleTotal === e.samples) && s.rows.length === e.rows
    && s.warnings.filter((w) => w.severity !== "note").length === 0 && s.sources.length >= (key === "sensitivity_verification" ? 0 : 1);
  check(`1. ${key}: starts at ${e.days} day(s), 1 run a day, ${e.levels ? `${e.levels} levels x ${e.perLevel}` : `${e.samples} samples`}, ${e.rows} rows, no warning`, ok,
    JSON.stringify({ input: s.input, per, sampleTotal: s.sampleTotal, rows: s.rows.length, warnings: s.warnings.map((w) => w.text) }));
  // Every row's counts add up to the totals.
  const sum = s.rows.reduce((t, r) => t + r.count, 0);
  const expectedSum = e.samples ?? (e.levels! * e.perLevel!);
  check(`1. ${key}: the rows add up to ${expectedSum}`, sum === expectedSum, String(sum));
}
const p = buildRunSchedule("precision_advanced", {});
check("1. precision: every row is a day, run 1, a level, 5 replicates; days 1 to 5", p.rows.every((r) => r.run === 1 && r.count === 5 && /^Level [12]$/.test(r.item))
  && JSON.stringify([...new Set(p.rows.map((r) => r.day))]) === "[1,2,3,4,5]", JSON.stringify(p.rows.slice(0, 3)));
check("1. method comparison: one run listing samples 1 to 40", JSON.stringify(buildRunSchedule("method_comparison", {}).rows) === JSON.stringify([{ day: 1, run: 1, item: "Samples 1 to 40", count: 40 }]));
check("1. reference range and lot comparisons count specimens", buildRunSchedule("ref_interval", {}).rows[0].item === "Specimens 1 to 20" && buildRunSchedule("lot_to_lot", {}).countNoun === "specimens");
check("1. QC lot verification: 10 runs, each one result per level", buildRunSchedule("qc_range", {}).rows.every((r) => r.count === 1) && buildRunSchedule("qc_range", {}).rows.length === 20);
check("1. sensitivity names its two sample types", JSON.stringify(buildRunSchedule("sensitivity_establishment", {}).levelNames) === '["Blank","Low level"]');
const rec = (k: ScheduleKey, f: string) => buildRunSchedule(k, {}).fields.filter((x) => x.field === f).map((x) => x.recommended);
check("1. a recommendation shows only where the product gives one: days for precision (5) and sensitivity (2), none for the rest; runs per day never",
  rec("precision_simple", "days")[0] === 5 && rec("sensitivity_establishment", "days")[0] === 2 && SCHEDULE_KEYS.filter((k) => !k.startsWith("precision") && k !== "sensitivity_establishment").every((k) => rec(k, "days")[0] === null)
  && SCHEDULE_KEYS.every((k) => rec(k, "runsPerDay")[0] === null));
const pc = buildRunSchedule("precision_advanced", { days: 4, runsPerDay: 2, perRun: 3 }).fields.find((f) => f.computed);
check("1. precision shows replicates per level worked out (4 x 2 x 3 = 24) against the 25 recommended and the 3 Run Study needs", pc?.value === 24 && pc?.recommended === 25 && pc?.runStudy === 3);
const qc = buildRunSchedule("qc_range", {}).fields.find((f) => f.computed);
check("1. QC lot verification shows runs per level worked out against the 10 recommended", qc?.label === "Runs per level" && qc?.value === 10 && qc?.recommended === 10);

// ── 2. Minimums and warnings ──
for (const key of SCHEDULE_KEYS) {
  const rs = RUN_STUDY[key], rec = recommendedInput(key), e = EXPECTED[key];
  const sev = (s: ReturnType<typeof buildRunSchedule>) => s.warnings.filter((w) => w.severity !== "note").map((w) => w.severity);
  const fieldOf = (f: string) => buildRunSchedule(key, rec).fields.find((x) => x.field === f);
  if (rs.samples != null) {
    check(`2. ${key}: Run Study needs ${rs.samples}, shown beside the field`, fieldOf("total")?.runStudy === rs.samples && fieldOf("total")?.recommended === e.samples);
    const red = buildRunSchedule(key, { ...rec, total: rs.samples - 1 });
    check(`2. ${key}: ${rs.samples - 1} warns red`, rs.samples - 1 < 1 || JSON.stringify(sev(red)) === '["run_study"]', JSON.stringify(red.warnings));
    if (e.samples! - 1 >= rs.samples) {
      const amber = buildRunSchedule(key, { ...rec, total: e.samples! - 1 });
      check(`2. ${key}: ${e.samples! - 1} warns amber, naming where the count comes from`, JSON.stringify(sev(amber)) === '["recommended"]' && /the product recommends \(/.test(amber.warnings[0].text), JSON.stringify(amber.warnings));
    } else {
      check(`2. ${key}: the recommendation is Run Study's own number, so only red`, e.samples === rs.samples);
    }
  }
  if (rs.perLevel != null && key !== "qc_range" && !key.startsWith("precision")) {
    const red = buildRunSchedule(key, { ...rec, total: rs.perLevel - 1 });
    check(`2. ${key}: ${rs.perLevel - 1} per level warns red`, JSON.stringify([...new Set(sev(red))]) === '["run_study"]', JSON.stringify(red.warnings));
    if (e.perLevel! - 1 >= rs.perLevel) {
      const amber = buildRunSchedule(key, { ...rec, total: e.perLevel! - 1 });
      check(`2. ${key}: ${e.perLevel! - 1} per level warns amber`, [...new Set(sev(amber))].join() === "recommended", JSON.stringify(amber.warnings));
    }
  }
  if (rs.levels != null && rs.levels > 1) {
    const red = buildRunSchedule(key, { ...rec, levels: rs.levels - 1 });
    check(`2. ${key}: ${rs.levels - 1} level(s) warns red (Run Study needs ${rs.levels})`, sev(red).includes("run_study") && red.warnings.some((w) => w.field === "levels"), JSON.stringify(red.warnings));
  }
}
// Precision: days and replicates.
const p3 = buildRunSchedule("precision_advanced", { days: 3, runsPerDay: 1, levels: 2, perRun: 5 });
check("2. precision over 3 days warns amber on the days and on 15 per level (package: 5 days x 5)", p3.warnings.length === 2 && p3.warnings.every((w) => w.severity === "recommended")
  && /3 days is fewer than the 5 days the product recommends \(Instrument Verification package, Precision\)/.test(p3.warnings[0].text) && /15 replicates per level is fewer than the 25 replicates per level/.test(p3.warnings[1].text), JSON.stringify(p3.warnings));
const p2r = buildRunSchedule("precision_advanced", { days: 5, runsPerDay: 2, levels: 2, perRun: 3 });
check("2. precision, 5 days x 2 runs x 3 replicates = 30 per level: no warning", p2r.warnings.length === 0 && p2r.perLevelTotals["Level 1"] === 30 && p2r.rows.length === 20);
const p1 = buildRunSchedule("precision_simple", { days: 1, runsPerDay: 1, levels: 1, perRun: 2 });
check("2. precision, 1 day of 2 replicates on 1 level: red for 2 per level (Run Study needs 3), amber for days and levels",
  p1.warnings.some((w) => w.severity === "run_study" && /Run Study needs 3 for each level/.test(w.text)) && p1.warnings.some((w) => w.field === "days" && w.severity === "recommended")
  && p1.warnings.some((w) => w.field === "levels" && w.severity === "recommended"), JSON.stringify(p1.warnings));
const q5 = buildRunSchedule("qc_range", { days: 5, runsPerDay: 1, levels: 2 });
check("2. QC lot verification over 5 runs warns amber (10 runs per level recommended)", q5.warnings.length === 1 && q5.warnings[0].severity === "recommended" && /5 replicates per level is fewer than the 10/.test(q5.warnings[0].text), JSON.stringify(q5.warnings));
const q2 = buildRunSchedule("qc_range", { days: 2, runsPerDay: 1, levels: 2 });
check("2. ... and over 2 runs, red (Run Study needs 3 for each level)", q2.warnings.some((w) => w.severity === "run_study"));
const q5x2 = buildRunSchedule("qc_range", { days: 5, runsPerDay: 2, levels: 2 });
check("2. ... 5 days x 2 runs = 10 runs per level: no warning", q5x2.warnings.length === 0 && q5x2.perLevelTotals["Level 1"] === 10);
const s1 = buildRunSchedule("sensitivity_establishment", { days: 1 });
check("2. sensitivity establishment on 1 day warns amber (multiple days)", s1.warnings.length === 1 && /1 day is fewer than the multiple days/.test(s1.warnings[0].text));
const s4 = buildRunSchedule("sensitivity_establishment", { days: 2, total: 4 });
check("2. ... 4 replicates each: red for blank and for low level", s4.warnings.filter((w) => w.severity === "run_study").length === 2, JSON.stringify(s4.warnings));

// ── 3. Recalculation ──
const mc5 = buildRunSchedule("method_comparison", { days: 5 });
check("3. method comparison over 5 days: 8 samples a day, in order", JSON.stringify(mc5.rows.map((r) => [r.day, r.run, r.item, r.count])) === JSON.stringify([[1, 1, "Samples 1 to 8", 8], [2, 1, "Samples 9 to 16", 8], [3, 1, "Samples 17 to 24", 8], [4, 1, "Samples 25 to 32", 8], [5, 1, "Samples 33 to 40", 8]]), JSON.stringify(mc5.rows));
const mc3x2 = buildRunSchedule("method_comparison", { days: 3, runsPerDay: 2 });
check("3. ... over 3 days x 2 runs: 7,7,7,7,6,6, the earlier runs take the extra", JSON.stringify(mc3x2.rows.map((r) => r.count)) === "[7,7,7,7,6,6]" && mc3x2.rows[4].item === "Samples 29 to 34" && mc3x2.warnings.length === 0);
const ab3 = buildRunSchedule("accuracy_bias", { days: 3, levels: 2, total: 5 });
check("3. accuracy/bias 5 per level over 3 days: 2, 2, 1 for each level", JSON.stringify(ab3.rows.map((r) => `${r.day}:${r.item}:${r.count}`)) === JSON.stringify(["1:Level 1:2", "1:Level 2:2", "2:Level 1:2", "2:Level 2:2", "3:Level 1:1", "3:Level 2:1"]), JSON.stringify(ab3.rows));
const lot30 = buildRunSchedule("lot_to_lot", { days: 20, runsPerDay: 3, total: 20 });
check("3. more runs than specimens: rows only for runs with something to run, and a note", lot30.rows.length === 20 && lot30.rows.every((r) => r.count === 1) && lot30.warnings.some((w) => w.severity === "note" && /40 runs have nothing to run/.test(w.text)));
check("3. a schedule too large to list says so and lists nothing", (() => { const b = buildRunSchedule("linearity", { days: 20, runsPerDay: 3, levels: 40, total: 500 }); return b.tooLarge && b.rows.length === 0 && b.warnings.some((w) => /more than 1,000 rows/.test(w.text)); })());
check("3. the summary line reads the totals", buildRunSchedule("precision_simple", {}).summary === "5 days, 1 run a day, 2 levels, 5 replicates a run: 25 replicates per level, 50 in all."
  && buildRunSchedule("method_comparison", { days: 5 }).summary === "5 days, 1 run a day: 40 samples in all.", buildRunSchedule("precision_simple", {}).summary);

// ── 4. The words still appear where they are quoted from ──
const pkg = readFileSync("client/src/pages/VeritaCheckVerificationPage.tsx", "utf8");
const form = readFileSync("client/src/pages/VeritaCheckPage.tsx", "utf8");
for (const [k, s] of Object.entries(SOURCES)) {
  const file = k.startsWith("pkg") ? pkg : form;
  check(`4. ${k}: "${s.text}" is in ${k.startsWith("pkg") ? "the package page" : "the study form"}`, file.includes(s.text));
}
// The form's per-level checks before Run Study.
const FORM_CHECKS: Array<[keyof typeof RUN_STUDY_PER_LEVEL, string]> = [
  ["precision", "Please enter at least 3 measurements for each of the ${precisionLevels} levels"],
  ["accuracy_bias", "Need at least 2 levels with assigned value and 5+ replicates each"],
  ["linearity", "Need at least 3 levels with assigned value and 2+ replicates each"],
  ["reportable_range", "Need at least 2 levels with assigned value and 2+ replicates each"],
  ["qc_range", "Object.values(qcRunData).filter(arr => arr.filter(v => !isNaN(v)).length >= 3).length"],
  ["sensitivity_blank", "Enter at least 5 blank replicates"],
  ["sensitivity_low", "Enter at least 5 low-level replicates"],
];
for (const [k, snippet] of FORM_CHECKS) {
  const n = RUN_STUDY_PER_LEVEL[k].n;
  check(`4. Run Study's per-level check for ${k} (${n}) is in the form`, form.includes(snippet) && snippet.includes(String(n)), snippet);
}
check("4. the package's precision text and the Simple form's both say 5 days at 5 replicates", form.includes("a minimum of 5 days at 5 replicates per day"));
check("4. Run Study's sample minimums are studyMinimums.ts's: ref 20, method comparison 3, lot 3, sensitivity 5",
  minFilledFor("ref_interval") === 20 && minFilledFor("method_comparison") === 3 && minFilledFor("lot_to_lot") === 3 && minFilledFor("sensitivity") === 5 && minFilledFor("qc_range") === 2);
check("4. the form's input bounds the schedule reuses: Days 20, Runs / Day 3, Replicates / Run 5",
  form.includes("Math.min(20, n)") && form.includes("Math.min(3, n)") && form.includes("Math.min(5, n)") && DAYS_MAX === 20 && RUNS_MAX === 3);

// ── 5. Mapping, clamping, copy ──
check("5. the form's choices pick the schedule", scheduleKeyFor("precision", { precisionMode: "simple" }) === "precision_simple" && scheduleKeyFor("precision", { precisionMode: "advanced" }) === "precision_advanced"
  && scheduleKeyFor("method_comparison", { assayType: "quantitative" }) === "method_comparison" && scheduleKeyFor("method_comparison", { assayType: "qualitative" }) === "qualitative_agreement"
  && scheduleKeyFor("method_comparison", { assayType: "semi_quantitative" }) === "qualitative_agreement" && scheduleKeyFor("sensitivity", { sensMode: "verification" }) === "sensitivity_verification"
  && scheduleKeyFor("sensitivity", {}) === "sensitivity_establishment" && scheduleKeyFor("lot_to_lot") === "lot_to_lot" && scheduleKeyFor("qc_range") === "qc_range");
check("5. no schedule for carryover (it loads its own sequence) or the single-run types", ["carryover", "cal_ver", "cal_ver_correlation", "pt_coag", "manual_diff", "heparin_range", "cumsum"].every((t) => scheduleKeyFor(t) === null));
const cl = buildRunSchedule("precision_advanced", { days: 999, runsPerDay: 0, levels: 9, perRun: 50 });
check("5. inputs are clamped to the form's bounds: days 20, runs 1, levels 3, replicates per run 5", cl.input.days === 20 && cl.input.runsPerDay === 1 && cl.input.levels === 3 && cl.input.perRun === 5);
const junk = buildRunSchedule("method_comparison", { days: "abc", total: "" } as any);
check("5. junk reads as the recommendation", junk.input.days === 1 && junk.input.total === 40);
const allText = SCHEDULE_KEYS.flatMap((k) => { const s = buildRunSchedule(k, { days: 1, runsPerDay: 3, levels: 1, perRun: 1, total: 1 }); return [s.title, s.summary, ...s.notes, ...s.warnings.map((w) => w.text), ...s.fields.map((f) => f.label), ...s.rows.map((r) => r.item)]; });
check("5. no schedule text says CLSI or names a document", !allText.some((t) => /CLSI|EP\d/.test(t)), allText.filter((t) => /CLSI|EP\d/.test(t)).join(" | "));
check("5. no em or en dash in any schedule text", !allText.some((t) => new RegExp("[\\u2013\\u2014]").test(t)));
check("5. the PDF's query carries the same inputs", scheduleQuery("precision_simple", recommendedInput("precision_simple"), "Glucose") === "schedule=precision_simple&days=5&runsPerDay=1&levels=2&perRun=5&total=25&testName=Glucose");

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
