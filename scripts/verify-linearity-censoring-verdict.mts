// scripts/verify-linearity-censoring-verdict.mts
// Math receipt for Michael's 2026-12-23 decision (option 1): the stored linearity verdict (computeStudyStatus) is the results
// screen's (computeStudyResults) under every censoring setting, M1's can't-pass rule first. Known made-up inputs; only the two
// public readers are imported, so the same file runs on the code before the change and shows where they disagreed.
// Run: npx tsx scripts/verify-linearity-censoring-verdict.mts
process.env.DB_PATH ??= ":memory:";
process.env.JWT_SECRET ??= "verify-only";
const { computeStudyStatus } = await import("../server/routes");
const { computeStudyResults } = await import("../client/src/lib/studyResults");

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const lt = (v: number) => ({ censored: true, censor_direction: "below", censor_value: v });
const gt = (v: number) => ({ censored: true, censor_direction: "above", censor_value: v });
const lin = (l1: unknown[], pct = true) => ({
  studyType: "linearity", testName: "made-up", instruments: "[]", cliaAllowableError: pct ? 0.1 : 4, teaIsPercentage: pct ? 1 : 0, cliaAbsoluteFloor: null,
  dataPoints: JSON.stringify({ levels: pct
    ? [{ name: "L1", assigned_value: 50, replicates: l1 }, { name: "L2", assigned_value: 100, replicates: [100, 101, 99] }, { name: "L3", assigned_value: 150, replicates: [150, 149, 151] }]
    : [{ name: "L1", assigned_value: 120, replicates: l1 }, { name: "L2", assigned_value: 130, replicates: [130, 131, 129] }, { name: "L3", assigned_value: 140, replicates: [140, 139, 141] }] }),
});
const srv = (s: any, p: string) => computeStudyStatus(s.studyType, s.dataPoints, s.instruments, s.cliaAllowableError, s.teaIsPercentage !== 0, s.cliaAbsoluteFloor, p as any);
const scr = (s: any, p: string) => ((computeStudyResults({ ...s, censoringPolicy: p } as any) as any).overallPass ? "pass" : "fail");
const cases: Array<[string, any, Record<string, string>]> = [
  ["±10%: L1 <48, <48, 50", lin([lt(48), lt(48), 50]), { exclude: "pass", substitute_lld: "pass", substitute_lld_half: "fail" }],
  ["±10%: L1 <40 (M1: cannot be within 45 to 55)", lin([lt(40), 50, 51]), { exclude: "fail", substitute_lld: "fail", substitute_lld_half: "fail" }],
  ["±4 mmol/L: L1 119, 121, >118", lin([119, 121, gt(118)], false), { exclude: "pass", substitute_lld: "pass", substitute_lld_half: "fail" }],
  ["±10%: plain numbers", lin([50, 51, 49]), { exclude: "pass", substitute_lld: "pass", substitute_lld_half: "pass" }],
];
for (const [label, s, want] of cases) for (const p of ["exclude", "substitute_lld", "substitute_lld_half"]) {
  const a = srv(s, p), b = scr(s, p);
  check(`${label}, ${p}: stored ${a}, screen ${b}, expected ${want[p]}`, a === b && a === want[p]);
}
console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
