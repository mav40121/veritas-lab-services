// server/competencyObserver.ts
//
// BUG-075 (Michael Q35 = 1, 2026-10-27). The Element 1 and Element 4 observer (direct observation of routine testing,
// and of instrument maintenance and function checks) must be a Laboratory Director, Technical Consultant or Technical
// Supervisor (42 CFR 493.1235, TJC HR.01.06.01 EP 18). Until now the person page took free text and the program dialog
// only warned, so any initials saved. Every save path now refuses an observer who is not one of the lab's LD/TC/TS
// people in VeritaStaff, on new or changed values only: a value already saved on the record is left alone, so records
// moved over from paper keep their history. People who have left the lab still count (any status), so a paper record
// signed by a former supervisor can be entered once that person is in VeritaStaff with their role.
//
// Observers are stored as initials (el1_observer_initials / el4_observer_initials); the matching rule lives in
// shared/competencyObserver.ts so the pick list and this check agree.
//
// REQ-201 (Redington, Michael Q97 = 1, 2026-12-21): a general supervisor with an active Letter of Delegation that covers
// competency may also be the observer on a HIGH complexity method. The director or technical supervisor may delegate
// "evaluating and documenting the competency of all testing personnel" to a GS (42 CFR 493.1463(b)(4)), and the method
// sign-off (shared/competencySignoff.ts) already took a delegated GS; the observer rule refused the same person. Moderate
// methods still need an LD, TC or TS. The program form doesn't carry a method's complexity, so it keeps LD/TC/TS.

import { loadInstrumentGroups } from "./competencyMethodClock";
import { normInitials, observerForms, matchObserver } from "@shared/competencyObserver";

export { normInitials, observerForms, matchObserver };

export type QualifiedObserver = {
  employeeId: number;
  name: string;
  firstName: string;
  lastName: string;
  initials: string;
  roles: string[];
  active: boolean;
  /** A general supervisor delegated for competency and nothing more: an observer on high complexity methods only. */
  delegatedGs?: boolean;
};

/** The lab's general supervisors whose active Letter of Delegation covers competency (the sign-off's own test). */
export function gsCompetencyDelegatedIds(sqlite: any, labId: number): Set<number> {
  const out = new Set<number>();
  for (const d of sqlite.prepare(
    "SELECT delegate_staff_employee_id, responsibilities_json FROM director_delegations WHERE lab_id = ? AND status = 'active' AND position = 'general_supervisor' AND delegate_staff_employee_id IS NOT NULL"
  ).all(labId) as any[]) {
    let resp: any = {};
    try { resp = JSON.parse(d.responsibilities_json || "{}"); } catch { /* ignore */ }
    if (resp.gs_orientation_training === true) out.add(Number(d.delegate_staff_employee_id));
  }
  return out;
}

/** The observers for one method: everyone on a high complexity method, LD/TC/TS only on any other. */
export const observersForMethod = (observers: QualifiedObserver[], high: boolean): QualifiedObserver[] =>
  high ? observers : observers.filter((o) => !o.delegatedGs);

/** Whether an analyzer's method (its group, when it has one) is high complexity: its highest active test, as the sign-off reads it. */
export function highMethodTest(sqlite: any, labId: number): (instrumentId: number | string | null | undefined) => boolean {
  const high = new Set((sqlite.prepare(
    `SELECT DISTINCT i.id FROM veritamap_instrument_tests t JOIN veritamap_instruments i ON i.id = t.instrument_id
       JOIN veritamap_maps m ON m.id = i.map_id WHERE m.lab_id = ? AND t.active = 1 AND UPPER(TRIM(t.complexity)) LIKE 'H%'`
  ).all(labId) as any[]).map((r) => Number(r.id)));
  const groups = loadInstrumentGroups(sqlite, labId);
  return (instrumentId) => {
    const id = Number(instrumentId);
    const g = groups.get(id);
    return high.has(id) || !!g?.memberIds.some((m) => high.has(Number(m)));
  };
}

/**
 * The lab's LD/TC/TS people in VeritaStaff, current staff first, then people who have left, then the general supervisors
 * delegated for competency (delegatedGs; last, so an LD/TC/TS with the same initials is still the one matched). A caller
 * narrows the list to the method with observersForMethod.
 */
export function loadQualifiedObservers(sqlite: any, labId: number): QualifiedObserver[] {
  const rows = sqlite.prepare(
    `SELECT e.id AS employee_id, e.first_name, e.last_name, e.middle_initial, e.status,
            GROUP_CONCAT(DISTINCT r.role) AS role_csv
     FROM staff_employees e
     JOIN staff_roles r ON r.employee_id = e.id
     WHERE e.tier2_lab_id = ?
       AND r.role IN ('LD', 'TC', 'TS')
     GROUP BY e.id, e.first_name, e.last_name, e.middle_initial, e.status
     ORDER BY CASE WHEN e.status = 'active' THEN 0 ELSE 1 END, e.last_name, e.first_name`
  ).all(labId) as Array<{
    employee_id: number; first_name: string; last_name: string; middle_initial: string | null; status: string; role_csv: string;
  }>;
  const listed = new Set(rows.map((r) => r.employee_id));
  const delegated = gsCompetencyDelegatedIds(sqlite, labId);
  const gsRows = delegated.size === 0 ? [] : (sqlite.prepare(
    `SELECT DISTINCT e.id AS employee_id, e.first_name, e.last_name, e.middle_initial, e.status, 'GS' AS role_csv
     FROM staff_employees e JOIN staff_roles r ON r.employee_id = e.id
     WHERE e.tier2_lab_id = ? AND e.status = 'active' AND r.role = 'GS'
     ORDER BY e.last_name, e.first_name`
  ).all(labId) as typeof rows).filter((r) => delegated.has(Number(r.employee_id)) && !listed.has(r.employee_id));
  const toObserver = (r: (typeof rows)[number]): QualifiedObserver => {
    const firstInitial = (r.first_name || "").trim().charAt(0).toUpperCase();
    const middleInitial = (r.middle_initial || "").trim().charAt(0).toUpperCase();
    const lastInitial = (r.last_name || "").trim().charAt(0).toUpperCase();
    const initials = [firstInitial, middleInitial, lastInitial].filter(Boolean).join("");
    const name = [r.last_name, r.first_name].filter(Boolean).join(", ") + (r.middle_initial ? ` ${r.middle_initial}.` : "");
    return {
      employeeId: r.employee_id,
      name: name || `Employee #${r.employee_id}`,
      firstName: (r.first_name || "").trim(),
      lastName: (r.last_name || "").trim(),
      initials,
      roles: (r.role_csv || "").split(",").filter(Boolean),
      active: r.status === "active",
    };
  };
  return [...rows.map(toObserver), ...gsRows.map((r) => ({ ...toObserver(r), delegatedGs: true }))];
}

/**
 * The first observer value that may not be saved, as an error message, or null when every value is allowed.
 * entries: the Element 1 / 4 observer values being saved (N/A elements left out by the caller).
 * kept: the observer values already saved on this record; re-saving one of those is not a change.
 * where: "high" for a high complexity method, "other" for any other method, "program" for the program form, which doesn't
 *   carry a method's complexity. A delegated general supervisor is allowed on "high" only.
 */
export function observerProblem(
  observers: QualifiedObserver[],
  entries: Array<{ element: number; value: unknown }>,
  kept: Iterable<unknown> = [],
  where: "high" | "other" | "program" = "program",
): string | null {
  const allowed = observersForMethod(observers, where === "high");
  const keptSet = new Set(Array.from(kept, normInitials).filter(Boolean));
  for (const { element, value } of entries) {
    const v = normInitials(value);
    if (!v || keptSet.has(v) || matchObserver(allowed, value)) continue;
    const gs = matchObserver(observers.filter((o) => o.delegatedGs), value);
    if (gs) {
      return `Element ${element} observer "${String(value).trim()}" (${gs.name}) is a general supervisor delegated for competency, which covers high complexity methods only (42 CFR 493.1463(b)(4)). ${where === "program"
        ? "This form takes a Laboratory Director, Technical Consultant or Technical Supervisor; name a delegated general supervisor on the person's own page, on the high complexity method."
        : "This method isn't high complexity, so pick a Laboratory Director, Technical Consultant or Technical Supervisor."}`;
    }
    return `Element ${element} observer "${String(value).trim()}" is not a Laboratory Director, Technical Consultant or Technical Supervisor in VeritaStaff. Add the observer in VeritaStaff with that role (someone who has left the lab can be added and marked terminated), then pick them from the list.${where === "high" ? " A general supervisor can observe this high complexity method once a signed Letter of Delegation gives them competency evaluation." : ""}`;
  }
  return null;
}

/** Element 1 / 4 observer values on program-assessment items (camelCase body shape), skipping N/A elements. */
export function itemObserverEntries(items: any[]): Array<{ element: number; value: unknown }> {
  const out: Array<{ element: number; value: unknown }> = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it?.el1Na) out.push({ element: 1, value: it?.el1ObserverInitials });
    if (!it?.el4Na) out.push({ element: 4, value: it?.el4ObserverInitials });
  }
  return out;
}

/** Element 1 / 4 observer values already saved on stored item rows. */
export function storedObserverValues(rows: any[]): string[] {
  const out: string[] = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (r?.el1_observer_initials) out.push(r.el1_observer_initials);
    if (r?.el4_observer_initials) out.push(r.el4_observer_initials);
  }
  return out;
}
