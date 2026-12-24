// The people a staff lab's CMS 209 lists (2026-12-23), read from the database: active employees, and employees who left on
// or after the day two years before the lab's today ("List below all personnel with responsibilities for testing in the last
// two years", FORM CMS-209 item 4), each with their raw roles (carrying all_specialties). leftNoDate: people who left with no
// date on file, for the readiness gaps. The lab-scoped and legacy 209 routes and both readiness routes read this one function;
// cms209Roles.ts cms209Listed decides who is in.
import { cms209Listed } from "./cms209Roles";
import { addLabDays, labLocalDate, labToday } from "./dateLocal";

export function cms209Roster(sqlite: any, whereCol: "lab_id" | "tier2_lab_id", scopeId: number): { listed: any[]; leftNoDate: any[] } {
  const employees = sqlite.prepare(
    `SELECT * FROM staff_employees WHERE ${whereCol} = ? AND status IN ('active', 'terminated') ORDER BY last_name, first_name`,
  ).all(scopeId) as any[];
  const roles = sqlite.prepare("SELECT * FROM staff_roles WHERE employee_id = ?");
  const withRoles = employees.map((emp: any) => ({ ...emp, roles: roles.all(emp.id) }));
  return cms209Listed(withRoles, labToday(), (instant) => labLocalDate(instant), (day, months) => addLabDays(day, 0, months));
}
