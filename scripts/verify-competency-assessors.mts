// scripts/verify-competency-assessors.mts
//
// Receipt for B20's pure rules (shared/competencyAssessors.ts): which assessors a method has, who the assignment lets sign, and the
// "Signed by" list with it applied. Known inputs, every branch, PASS or FAIL each, exit 1 on any failure.
// Run: npx tsx scripts/verify-competency-assessors.mts
import { assessorIdsForMethod, assignmentAllows, applyAssessorAssignment, assessorStanding, assessorsLine, nameList, notAssignedMessage, notAssignedReason, paperPredatesAssignment } from "../shared/competencyAssessors";
import type { SignerOption } from "../shared/competencySignoff";

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

// Casey (id 11) for all methods, Morgan (12) for analyzer 101 only; a group of analyzers 101 and 102 is one method.
const rows = [{ assessorStaffEmployeeId: 11, instrumentId: null }, { assessorStaffEmployeeId: 12, instrumentId: 101 }, { assessorStaffEmployeeId: 12, instrumentId: 102 }];
check("1. an all-methods assessor counts on every method", JSON.stringify(assessorIdsForMethod(rows, [300])) === "[11]");
check("2. a chosen-method assessor counts on that method, by any analyzer in its group, once", JSON.stringify(assessorIdsForMethod(rows, [102, 101])) === "[11,12]");
check("3. no rows, no assessors", assessorIdsForMethod([], [101]).length === 0);

check("4. no assignment: today's rule, anyone qualified", assignmentAllows([], 99, false) === true);
check("5. an assigned assessor signs", assignmentAllows([11, 12], 12, false) === true);
check("6. the laboratory director or designee signs without being assigned", assignmentAllows([11], 99, true) === true);
check("7. anyone else is refused", assignmentAllows([11], 99, false) === false && assignmentAllows([11], null, false) === false);

const opt = (staffEmployeeId: number | null, name: string, role: SignerOption["role"], eligible = true, reason: string | null = null): SignerOption =>
  ({ staffEmployeeId, name, role, roleLabel: String(role), eligible, reason });
const options = [opt(11, "Casey Tate", "TC"), opt(12, "Morgan Chen", "TS"), opt(13, "Dana Lowe", "LD"), opt(14, "Pat Quinn", "TC"), opt(15, "Riley Park", "GS", false, "General supervisor without a signed delegation for competency"), opt(null, "Dr. Made Up", "LD")];
check("8. no assignment: the list is unchanged", applyAssessorAssignment(options, { assignedIds: [], directorOrDesigneeIds: [], assignedNames: [] }) === options);
const applied = applyAssessorAssignment(options, { assignedIds: [11, 15], directorOrDesigneeIds: [13, 14], assignedNames: ["Casey Tate"] });
const by = (id: number | null) => applied.find((o) => o.staffEmployeeId === id)!;
check("9. the assigned assessor stays eligible and is marked assigned", by(11).eligible && by(11).assigned === true);
check("10. a qualified person not assigned is refused, naming who is", !by(12).eligible && by(12).notAssigned === true && by(12).reason === "Not an assigned assessor; assigned: Casey Tate");
check("11. the director (LD role) and a designee stay eligible", by(13).eligible && !by(13).notAssigned && by(14).eligible && !by(14).notAssigned);
check("12. the designated medical director with no roster row signs as the director", by(null).eligible);
check("13. an assigned assessor who doesn't qualify keeps their own reason (not 'not assigned')", !by(15).eligible && by(15).assigned === true && !by(15).notAssigned && /without a signed delegation/.test(by(15).reason || ""));
check("14. eligible people first", applied.findIndex((o) => !o.eligible) > applied.filter((o) => o.eligible).length - 1);

check("15. standing: left the laboratory", assessorStanding(by(11), false).active === false && /No longer active/.test(assessorStanding(by(11), false).reason || ""));
check("16. standing: no supervisory role", assessorStanding(undefined, true).active === false);
check("17. standing: doesn't qualify, with the reason", assessorStanding(options[4], true).reason === "General supervisor without a signed delegation for competency");
check("18. standing: active", assessorStanding(options[0], true).active === true);

check("19. the record's line", assessorsLine([]) === "Assessors: Any qualified assessor" && assessorsLine(["Casey Tate", "Morgan Chen"]) === "Assessors: Casey Tate and Morgan Chen");
check("20. names read as a list", nameList(["A", "B", "C"]) === "A, B and C" && nameList(["A"]) === "A" && nameList([]) === "");
check("21. the refusal names one assessor", notAssignedMessage("Morgan Chen", "Sam Rivera", "CH-600", ["Casey Tate"]) === "Morgan Chen isn't assigned to assess Sam Rivera on CH-600. The assessor assigned is Casey Tate; the laboratory director or designee can also sign.");
check("22. the refusal names several", /The assessors assigned are Casey Tate and Riley Park;/.test(notAssignedMessage("M", "S", "X", ["Casey Tate", "Riley Park"])));
check("23. the refusal when no assigned assessor can sign now", /No assigned assessor can sign it now/.test(notAssignedMessage("M", "S", "X", [])) && notAssignedReason([]) === "Not an assigned assessor; no assigned assessor can sign now");

check("24. paper dated before the assignment day: today's qualification rule", paperPredatesAssignment("2026-10-31", "2026-11-01") === true);
check("25. paper dated the assignment day or after: the assignment", paperPredatesAssignment("2026-11-01", "2026-11-01") === false && paperPredatesAssignment("2026-11-20", "2026-11-01") === false);
check("26. no assignment date, or no usable signed date: the assignment holds", paperPredatesAssignment("2026-10-01", null) === false && paperPredatesAssignment("", "2026-11-01") === false && paperPredatesAssignment("10/01/2026", "2026-11-01") === false);
console.log(failures ? `${failures} FAIL` : "ALL PASS");
process.exit(failures ? 1 : 0);
