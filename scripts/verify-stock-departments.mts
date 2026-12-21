// scripts/verify-stock-departments.mts
//
// REQ-198 (Heywood, 2026-12-21): a lab adds its own department in VeritaStock. client/src/lib/stockDepartments.ts is the rule.
// Pins:
//   1. with no department of its own, a lab is offered exactly the built-in names, in their order;
//   2. a department an item uses is offered after them, A to Z, once, whatever the capitals or spaces;
//   3. the selected value is always offered exactly as stored, so the dropdown never shows blank;
//   4. a typed name that is already offered comes back in its own spelling; a new one is tidied and cut at the limit;
//   5. blank and null never become a department, and the "Add a department" choice is never one either.
// The items below are test fixtures in this script only; nothing is read from or written to any lab.
// Run: npx tsx scripts/verify-stock-departments.mts
import { ADD_DEPARTMENT, DEPARTMENT_MAX, departmentChoices, resolveDepartment } from "../client/src/lib/stockDepartments";

let failures = 0;
const check = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  :: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  if (!ok) failures++;
};
const BUILT_IN = ["Core Lab", "Chemistry", "Microbiology"];
const items = (...d: Array<string | null | undefined>) => d.map((department) => ({ department }));

check("1a. no items: the built-in names", departmentChoices(BUILT_IN, []), BUILT_IN);
check("1b. items in built-in departments add nothing", departmentChoices(BUILT_IN, items("Chemistry", "Core Lab")), BUILT_IN);
check("1c. the built-in list itself isn't changed", BUILT_IN, ["Core Lab", "Chemistry", "Microbiology"]);

check("2a. the lab's own come after, A to Z", departmentChoices(BUILT_IN, items("Phlebotomy", "Outpatient Draw Room")), [...BUILT_IN, "Outpatient Draw Room", "Phlebotomy"]);
check("2b. used by many items, listed once", departmentChoices(BUILT_IN, items("Draw Room", "Draw Room", "draw  room", " Draw Room ")), [...BUILT_IN, "Draw Room"]);
check("2c. a built-in name in other capitals isn't a second department", departmentChoices(BUILT_IN, items("chemistry", "CORE LAB")), BUILT_IN);

check("3a. the selected value is offered though no item uses it", departmentChoices(BUILT_IN, [], "Draw Room"), [...BUILT_IN, "Draw Room"]);
check("3b. a selected value in other capitals is offered as stored", departmentChoices(BUILT_IN, items("chemistry"), "chemistry"), [...BUILT_IN, "chemistry"]);
check("3c. a selected built-in name isn't repeated", departmentChoices(BUILT_IN, [], "Chemistry"), BUILT_IN);
check("3d. a selected value an item also uses is listed once", departmentChoices(BUILT_IN, items("Draw Room"), "Draw Room"), [...BUILT_IN, "Draw Room"]);

const offered = [...BUILT_IN, "Outpatient Draw Room"];
check("4a. a new name is kept", resolveDepartment("Phlebotomy", offered), "Phlebotomy");
check("4b. its spaces are tidied", resolveDepartment("  Outpatient   Clinic ", offered), "Outpatient Clinic");
check("4c. a built-in name in other capitals is the built-in one", resolveDepartment("chemistry", offered), "Chemistry");
check("4d. the lab's own name in other capitals and spaces is the same one", resolveDepartment(" outpatient  draw room", offered), "Outpatient Draw Room");
check("4e. a long name is cut at the limit", resolveDepartment("x".repeat(DEPARTMENT_MAX + 20), offered).length, DEPARTMENT_MAX);
check("4f. two different names stay different", resolveDepartment("Draw Room", offered), "Draw Room");

check("5a. blank, spaces and null give no department", [resolveDepartment("", offered), resolveDepartment("   ", offered), resolveDepartment(null, offered)], ["", "", ""]);
check("5b. blank and null items add nothing", departmentChoices(BUILT_IN, items("", "  ", null, undefined), null), BUILT_IN);
check("5c. the Add choice is never among the departments", departmentChoices(BUILT_IN, items("Draw Room"), "Draw Room").includes(ADD_DEPARTMENT), false);

console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
