// shared/competencyRosterFilter.ts
//
// REQ-184 and REQ-185 (Redington, Brandy Morgan 2026-12-14): the VeritaComp Employees list, found by name and cut by department.
// A person's departments are the VeritaMap categories of the instruments VeritaStaff assigns them (GET .../competency/owed,
// each owed item's department), the same department the Signed competencies filter, the By instrument cards and the person
// page show; an instrument with none reads "Other", as those screens read it. A person with methods in two departments is
// listed under each. Nothing is stored: there is no department field on a person.

export interface RosterFilterEmployee {
  name: string;
  title?: string | null;
  owed: Array<{ department: string | null }>;
}

export const OTHER_DEPARTMENT = "Other";

export const departmentLabel = (d: string | null | undefined): string => (d && d.trim() ? d.trim() : OTHER_DEPARTMENT);

/** Every department anyone on the list has a method in, sorted, "Other" last. */
export function rosterDepartments(employees: RosterFilterEmployee[]): string[] {
  const all = new Set<string>();
  for (const e of employees) for (const o of e.owed || []) all.add(departmentLabel(o.department));
  const named = Array.from(all).filter((d) => d !== OTHER_DEPARTMENT).sort((a, b) => a.localeCompare(b));
  return all.has(OTHER_DEPARTMENT) ? [...named, OTHER_DEPARTMENT] : named;
}

/** The people matching a name search (any part of the name or title, case aside) and a department ("" = every department). */
export function filterRosterEmployees<T extends RosterFilterEmployee>(employees: T[], q: string, dept: string): T[] {
  const needle = q.trim().toLowerCase();
  return employees.filter((e) => {
    if (needle && !`${e.name} ${e.title || ""}`.toLowerCase().includes(needle)) return false;
    if (dept && !(e.owed || []).some((o) => departmentLabel(o.department) === dept)) return false;
    return true;
  });
}
