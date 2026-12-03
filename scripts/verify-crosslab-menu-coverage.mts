// scripts/verify-crosslab-menu-coverage.mts
//
// Receipt for the pure parts of the test menu and missing verification studies across labs (B23, 2026-12-03;
// server/crossLabMenu.ts). No database. Cases:
//   1. gapsFromCoverage: every branch of a Coverage row (exempt, covered, review, overdue, missing with nothing, failed, not
//      signed) and of a method comparison (done this cycle, overdue, failed, not signed, never, signed with no date)
//   2. its counts equal Coverage's own summary for the same rows: missing + overdue = linearityMissing + comparisons not done
//   3. menuByTest: labs and analyzers per test, analyzer models per test, names matched ignoring case and spacing, order
//   4. parseCrossLabFilter: ids, "none", junk, long text cut, blanks
//   5. preparedFor: one organization, several, none, a long name kept inside Excel's header limit
// Run: npx tsx scripts/verify-crosslab-menu-coverage.mts
import { gapsFromCoverage, menuByTest, parseCrossLabFilter, preparedFor } from "../server/crossLabMenu";

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

const row = (analyte: string, instrument: string, linearityStatus: string, extra: Record<string, unknown> = {}) =>
  ({ instrumentTestId: 0, specialty: "Chemistry", analyte, instrument, linearityExemptMultical: false, linearityExemptNoncal: false, linearityExemptWaived: false, linearityExemptOther: "", linearityRequired: linearityStatus !== "exempt", linearityStatus, studyIds: [], verdict: "", signed: false, status: "missing", nextDueOn: null, overdue: false, outsideRecord: null, ...extra }) as any;
const mc = (analyte: string, extra: Record<string, unknown> = {}) =>
  ({ analyte, instruments: ["A (1)", "B (2)"], hasStudy: false, studyId: null, verdict: "", signed: false, status: "missing", nextDueOn: null, overdue: false, outsideRecord: null, ...extra }) as any;

// 1
const cov = {
  rows: [
    row("Exempt", "A (1)", "exempt"),
    row("Covered", "A (1)", "covered", { signed: true, nextDueOn: "2099-01-01" }),
    row("Legacy", "A (1)", "covered", { signed: true }),
    row("Review", "B (2)", "review", { status: "review" }),
    row("Overdue", "A (1)", "missing", { signed: true, nextDueOn: "2020-01-01", overdue: true }),
    row("Nothing", "A (1)", "missing"),
    row("Failed", "A (1)", "missing", { status: "failed" }),
    row("Unsigned", "A (1)", "missing", { status: "completed_unsigned" }),
  ],
  methodComparisons: [
    mc("Done", { signed: true, hasStudy: true, nextDueOn: "2099-01-01" }),
    mc("Late", { signed: true, hasStudy: true, nextDueOn: "2020-02-02", overdue: true }),
    mc("Failed", { status: "failed", hasStudy: true }),
    mc("Unsigned", { status: "completed_unsigned", hasStudy: true }),
    mc("Never"),
    mc("NoDate", { signed: true, hasStudy: true }),
  ],
};
const g = gapsFromCoverage(cov);
const line = (x: any) => `${x.requirement}|${x.test}|${x.analyzer}|${x.status}|${x.reason}|${x.due_on ?? ""}`;
const want = [
  "cal_ver|Review|B (2)|review|A study for this test is on file for another analyzer|",
  "cal_ver|Overdue|A (1)|overdue|Was due 2020-01-01|2020-01-01",
  "cal_ver|Nothing|A (1)|missing|No study on file|",
  "cal_ver|Failed|A (1)|missing|The latest study failed|",
  "cal_ver|Unsigned|A (1)|missing|The latest study is not signed|",
  "method_comparison|Late|A (1), B (2)|overdue|Was due 2020-02-02|2020-02-02",
  "method_comparison|Failed|A (1), B (2)|missing|The latest comparison failed|",
  "method_comparison|Unsigned|A (1), B (2)|missing|The latest comparison is not signed|",
  "method_comparison|Never|A (1), B (2)|missing|No comparison on file|",
  "method_comparison|NoDate|A (1), B (2)|missing|The signed comparison has no date|",
];
check("1. every branch: exempt, covered (dated or not) and a comparison done this cycle are left out; the rest say why", JSON.stringify(g.map(line)) === JSON.stringify(want), JSON.stringify(g.map(line), null, 1));
check("1. a comparison takes the specialty of its test's rows when there is one", g.find((x) => x.requirement === "method_comparison" && x.test === "Failed")?.specialty === "Chemistry" && g.find((x) => x.test === "Never")?.specialty === "");

// 2: Coverage's summary for the same rows
const linearityMissing = cov.rows.filter((r) => r.linearityStatus === "missing").length;
const linearityReview = cov.rows.filter((r) => r.linearityStatus === "review").length;
const mcDone = cov.methodComparisons.filter((m) => m.signed && m.nextDueOn && !m.overdue).length;
const owed = g.filter((x) => x.status !== "review").length;
check("2. missing + overdue = linearityMissing + comparisons needed less done; to review = linearityReview",
  owed === linearityMissing + cov.methodComparisons.length - mcDone && g.filter((x) => x.status === "review").length === linearityReview, `${owed} vs ${linearityMissing} + ${cov.methodComparisons.length} - ${mcDone}`);

// 3
const t = menuByTest([
  { lab_id: 1, analyzer: "Alpha (Ann)", analyzer_model: "Alpha", test: "Sodium" },
  { lab_id: 1, analyzer: "Beta (Ben)", analyzer_model: "Beta", test: "sodium " },
  { lab_id: 2, analyzer: "Alpha (Cy)", analyzer_model: "alpha", test: "Sodium" },
  { lab_id: 2, analyzer: "Alpha (Dee)", analyzer_model: "Alpha", test: "SODIUM" },
  { lab_id: 2, analyzer: "Alpha (Cy)", analyzer_model: "Alpha", test: "Potassium" },
  { lab_id: 3, analyzer: "Gamma", analyzer_model: "Gamma", test: "Zinc" },
]);
check("3. Sodium: 2 labs, 4 analyzers; Alpha in 2 labs on 3 analyzers, Beta in 1 lab; spellings counted together",
  t[0].test === "Sodium" && t[0].labs === 2 && t[0].analyzers === 4 && JSON.stringify(t[0].models) === JSON.stringify([{ analyzer_model: "Alpha", labs: 2, analyzers: 3 }, { analyzer_model: "Beta", labs: 1, analyzers: 1 }]), JSON.stringify(t[0]));
check("3. most labs first, then by name", JSON.stringify(t.map((x) => x.test)) === JSON.stringify(["Sodium", "Potassium", "Zinc"]), JSON.stringify(t.map((x) => x.test)));
check("3. the same analyzer name in two labs is two analyzers", menuByTest([{ lab_id: 1, analyzer: "X", analyzer_model: "X", test: "T" }, { lab_id: 2, analyzer: "X", analyzer_model: "X", test: "T" }])[0].analyzers === 2);

// 4
const f = parseCrossLabFilter({ organizationId: "7", group: "12", labId: "3", analyzer: "  Alpha   500 ", test: "x".repeat(200) });
check("4. ids, text squeezed and cut to 80", f.organizationId === 7 && f.group === 12 && f.labId === 3 && f.analyzer === "Alpha 500" && f.test.length === 80, JSON.stringify(f));
const n = parseCrossLabFilter({ group: "none", labId: "abc", organizationId: "-2" });
check("4. none, and junk read as no filter", n.group === "none" && n.labId === null && n.organizationId === null && n.analyzer === "" && n.test === "");
check("4. nothing at all", JSON.stringify(parseCrossLabFilter(undefined)) === JSON.stringify({ organizationId: null, group: "all", labId: null, analyzer: "", test: "" }));
check("4. a fraction or zero is no id", parseCrossLabFilter({ group: "1.5", labId: "0" }).group === "all" && parseCrossLabFilter({ labId: "0" }).labId === null);

// 5
check("5. one organization", preparedFor([{ organization_name: "North System" }, { organization_name: "North System" }]) === "North System, 2 laboratories");
check("5. several, sorted, and a lab outside any", preparedFor([{ organization_name: "Zed" }, { organization_name: "Abe" }, { organization_name: null }]) === "Abe, Zed, 3 laboratories");
check("5. none, and one laboratory", preparedFor([{ organization_name: null }]) === "Your laboratories, 1 laboratory");
const long = preparedFor(Array.from({ length: 30 }, (_, i) => ({ organization_name: `Organization number ${i} with a long name` })));
check("5. a long list is cut so the header stays well under 255 characters", long.length < 140 && /\.\.\., 30 laboratories$/.test(long), long);

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
