// scripts/verify-study-edit-changes.mts
//
// Receipt for B33's edit list (server/studyEditHistory.ts studyEditChanges): what one save of a VeritaCheck study changed, read
// from the study's row before and after. Hardcoded made-up rows, one per data shape and branch; prints PASS or FAIL per case and
// exits non-zero on any failure. Run: npx tsx scripts/verify-study-edit-changes.mts

import { studyEditChanges, EDIT_LIST_MAX } from "../server/studyEditChanges";

let failures = 0;
const check = (name: string, cond: boolean, detail: unknown = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond ? `  :: ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  if (!cond) failures++;
};
const row = (o: Record<string, unknown> = {}) => ({
  test_name: "Made-up Sodium", study_type: "cal_ver", instrument: "Made-up A", instruments: JSON.stringify(["Made-up A"]), analyst: "Made Up", date: "2026-11-30",
  clia_allowable_error: 4, tea_is_percentage: 0, tea_unit: "mmol/L", clia_absolute_floor: null, clia_absolute_unit: null, clia_preset_label: "Sodium (±4 mmol/L)",
  status: "draft", censoring_policy: "exclude", data_points: "[]", ...o,
});
const has = (list: Array<{ what: string; before: string; after: string }>, what: string, before: string, after: string) => list.some((c) => c.what === what && c.before === before && c.after === after);

// 1. Nothing changed: nothing listed (a number typed as text is the same value; false and missing are both blank).
{
  const dp = (v: unknown, ex?: unknown) => JSON.stringify([{ level: 1, expectedValue: 140, instrumentValues: { "Made-up A": v }, ...(ex === undefined ? {} : { excluded: ex }) }]);
  check("1. the same row twice lists nothing", studyEditChanges(row({ data_points: dp(141) }), row({ data_points: dp(141) })).length === 0);
  check("1. 141 and \"141\" are the same value; false and missing are both blank", studyEditChanges(row({ data_points: dp(141) }), row({ data_points: dp("141", false) })).length === 0);
}
// 2. Fields: units criterion, analyzers list, the result left last.
{
  const c = studyEditChanges(row(), row({ clia_allowable_error: 3, clia_preset_label: "Lab-defined", instruments: JSON.stringify(["Made-up A", "Made-up B"]), status: "pass" }));
  check("2. a units criterion prints as units, never times 100", has(c, "Acceptance criterion", "±4 mmol/L (Sodium (±4 mmol/L))", "±3 mmol/L (Lab-defined)"), c);
  check("2. the analyzers list", has(c, "Analyzers", "Made-up A", "Made-up A, Made-up B"), c);
  check("2. the result comes last", c[c.length - 1]?.what === "Result" && c[c.length - 1]?.after === "PASS", c);
  const fixed = studyEditChanges(row({ study_type: "pt_coag", clia_allowable_error: 0.2 }), row({ study_type: "pt_coag", clia_allowable_error: 0.3 }));
  check("2. a type that sets its own criterion lists no criterion change", !fixed.some((x) => x.what === "Acceptance criterion"), fixed);
}
// 3. Data shapes: a grid with analyzer columns, precision levels with replicate lists, censored values.
{
  const g = (a: unknown, b: unknown) => JSON.stringify([{ level: 1, expectedValue: 100, instrumentValues: { "Made-up A": a, "Made-up B": b } }]);
  const c = studyEditChanges(row({ data_points: g(101, 99) }), row({ data_points: g(102, { censored: true, censor_value: 5, censor_direction: "below" }) }));
  check("3. a grid cell by row and analyzer; a censored value as typed", has(c, "Row 1, Made-up A", "101", "102") && has(c, "Row 1, Made-up B", "99", "<5"), c);
  const p = (vals: number[]) => JSON.stringify([{ level: 1, levelName: "Made-up Low", values: vals }]);
  const pc = studyEditChanges(row({ study_type: "precision", data_points: p([1, 2, 3]) }), row({ study_type: "precision", data_points: p([1, 2.5, 3, 4]) }));
  check("3. precision: a replicate changed and one added, by level row and replicate row", has(pc, "Row 1, Values, row 2", "2", "2.5") && has(pc, "Row 1, Values, row 4", "(blank)", "4") && pc.length === 2, pc);
}
// 4. Qualitative and semi-quantitative: the result by row and analyzer, the pass threshold as a percent.
{
  const q = (t: number, c: string) => JSON.stringify({ assayType: "semi_quantitative", gradeScale: ["Neg", "1+"], passThreshold: t, points: [{ level: 1, expectedValue: null, instrumentValues: {}, expectedCategory: "Neg", instrumentCategories: { "Made-up B": c } }] });
  const c = studyEditChanges(row({ study_type: "method_comparison", data_points: q(0.8, "Neg") }), row({ study_type: "method_comparison", data_points: q(0.9, "1+") }));
  check("4. the pass threshold as a percent; a grade by row and analyzer", has(c, "Pass threshold", "80%", "90%") && has(c, "Points, row 1, Made-up B", "Neg", "1+"), c);
}
// 5. An exclusion in the save: the flag and the reason; when and by whom are the point's own record.
{
  const e = (ex: boolean) => JSON.stringify([{ level: 2, expectedValue: 1, instrumentValues: { A: 1 }, ...(ex ? { excluded: true, exclusion_reason: "Made-up", excluded_at: "2026-12-07T00:00:00Z", excluded_by_user_id: 9 } : {}) }]);
  const c = studyEditChanges(row({ data_points: e(false) }), row({ data_points: e(true) }));
  check("5. excluded and its reason, not when or by whom", has(c, "Row 1, Excluded", "(blank)", "Yes") && has(c, "Row 1, Exclusion reason", "(blank)", "Made-up") && c.length === 2, c);
}
// 6. Caps: a file import is one change; more than EDIT_LIST_MAX typed values is one change; at the cap, listed one by one.
{
  const many = (n: number, k: number) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ level: i + 1, expectedValue: i, instrumentValues: { A: i * k } })));
  const imp = studyEditChanges(row({ data_points: "[]" }), row({ data_points: many(30, 2) }), { fileImports: [{ fileName: "made-up.xlsx", importKind: "cal_ver", rowsRead: 30, rowsImported: 30, rowsLeftOut: 0 }] });
  check("6. a file import: one change for the data", imp.length === 1 && imp[0].what === "Data points" && /^imported 30 rows from file "made-up\.xlsx" \(90 values changed, listed as one change\)$/.test(imp[0].after), imp);
  const at = studyEditChanges(row({ data_points: many(EDIT_LIST_MAX, 1) }), row({ data_points: many(EDIT_LIST_MAX, 2) }));
  check(`6. ${EDIT_LIST_MAX - 1} changed values (row 1 is 0 either way) are listed one by one`, at.length === EDIT_LIST_MAX - 1 && at[0].what === "Row 2, A", at.length);
  const over = studyEditChanges(row({ data_points: many(EDIT_LIST_MAX + 5, 1) }), row({ data_points: many(EDIT_LIST_MAX + 5, 2) }));
  check("6. more than the cap: one change with the rows", over.length === 1 && over[0].after === `${EDIT_LIST_MAX + 4} values changed in rows 2 to ${EDIT_LIST_MAX + 5}; a save of more than ${EDIT_LIST_MAX} values is listed as one change`, over);
}
// 7. Sensitivity: its saved results are worked out again, so only its input is listed.
{
  const s = (cv: number, lob: number) => JSON.stringify({ input: { cvThreshold: cv }, results: { lob } });
  const c = studyEditChanges(row({ study_type: "sensitivity", data_points: s(0.2, 1) }), row({ study_type: "sensitivity", data_points: s(0.15, 2) }));
  check("7. sensitivity: the input, not the worked results", has(c, "Input, LoQ CV threshold", "0.2", "0.15") && c.length === 1, c);
}

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
