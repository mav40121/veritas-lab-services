// scripts/verify-competency-roster-filter.mts
//
// REQ-184, REQ-185 (Redington, Brandy Morgan 2026-12-14): the VeritaComp Employees list's name search and department filter
// (shared/competencyRosterFilter.ts). Made-up people. Exercises every branch: empty search, case, part of a name, a title, a
// department held through one of two instruments, an instrument with no department ("Other"), no match, and the department list
// order. Exits non-zero on any failure.
// Run: npx tsx scripts/verify-competency-roster-filter.mts
import { filterRosterEmployees, rosterDepartments, departmentLabel } from "../shared/competencyRosterFilter.ts";

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

const people = [
  { name: "Brandy Madeup", title: "Microbiology Supervisor", owed: [{ department: "Microbiology" }, { department: "Chemistry" }] },
  { name: "Cathy Sample", title: "MLS", owed: [{ department: "Chemistry" }] },
  { name: "Simone Example", title: "Hematology TS", owed: [{ department: "Hematology" }, { department: null }] },
  { name: "Ned Nobody", title: null, owed: [] },
];
const names = (list: typeof people) => list.map((p) => p.name).join(",");

check("1. no search and All departments: everyone", filterRosterEmployees(people, "", "").length === 4);
check("2. search is case-blind and matches part of a name", names(filterRosterEmployees(people, "  bRaN ", "")) === "Brandy Madeup");
check("3. search matches a title too", names(filterRosterEmployees(people, "hematology", "")) === "Simone Example");
check("4. a person is under every department they hold a method in", names(filterRosterEmployees(people, "", "Chemistry")) === "Brandy Madeup,Cathy Sample"
  && names(filterRosterEmployees(people, "", "Microbiology")) === "Brandy Madeup");
check("5. an instrument with no department reads Other", names(filterRosterEmployees(people, "", "Other")) === "Simone Example" && departmentLabel(null) === "Other" && departmentLabel("  ") === "Other");
check("6. a person with no instruments shows only under All departments", !filterRosterEmployees(people, "", "Chemistry").some((p) => p.name === "Ned Nobody"));
check("7. search and department together", names(filterRosterEmployees(people, "cathy", "Chemistry")) === "Cathy Sample" && filterRosterEmployees(people, "cathy", "Microbiology").length === 0);
check("8. no match gives an empty list", filterRosterEmployees(people, "zzz", "").length === 0);
check("9. departments sorted, Other last", JSON.stringify(rosterDepartments(people)) === JSON.stringify(["Chemistry", "Hematology", "Microbiology", "Other"]), JSON.stringify(rosterDepartments(people)));
check("10. no Other when every instrument has a department", JSON.stringify(rosterDepartments(people.slice(0, 2))) === JSON.stringify(["Chemistry", "Microbiology"]));

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
