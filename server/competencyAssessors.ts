// server/competencyAssessors.ts
//
// B20 (owner decision 2026-12-02, option 1; the rules are in shared/competencyAssessors.ts). The server half of assigning competency
// assessors to an employee:
//   - the assignments on file for a person (competency_assessor_assignments), with each assessor's name and whether they are still
//     on this lab's active roster;
//   - who signs as the laboratory director or designee for competency: an LD role in VeritaStaff, the lab's designated medical
//     director, and anyone named in an active Letter of Delegation that gives competency (personnel_competency for a technical
//     consultant or supervisor, gs_orientation_training for a general supervisor; server/directorDelegation.ts);
//   - who may change the assignments: the lab's owner or an administrator, or the laboratory director or designee, never Veritas
//     support (also refused by server/vlsSupport.ts) and never a Staff login.
import { ownRosterRows } from "./ownRoster";
import { staffLoginOnly } from "./verificationSignatures";
import type { SignerCandidate } from "@shared/competencySignoff";
import type { AssessorAssignment } from "@shared/competencyAssessors";

type Sqlite = any;

/** Letter of Delegation duties that make someone the laboratory director's designee for competency. */
export const COMPETENCY_DESIGNEE_DUTIES = ["personnel_competency", "gs_orientation_training"] as const;

// createdAt: when the row was made (an unchanged row keeps it through later saves), the start of the assignment it records.
export interface AssessorRow extends AssessorAssignment { name: string; onRoster: boolean; createdAt: string }

const toRow = (r: any, labId: number): AssessorRow => ({
  assessorStaffEmployeeId: Number(r.aid),
  instrumentId: r.instrument_id == null ? null : Number(r.instrument_id),
  name: `${r.first_name || ""} ${r.last_name || ""}`.trim() || `Person #${r.aid}`,
  onRoster: r.status === "active" && Number(r.tier2_lab_id) === Number(labId),
  createdAt: String(r.created_at || ""),
});
const ROWS_SQL = `SELECT a.staff_employee_id AS emp, a.assessor_staff_employee_id AS aid, a.instrument_id, a.created_at, e.first_name, e.last_name, e.status, e.tier2_lab_id
                    FROM competency_assessor_assignments a LEFT JOIN staff_employees e ON e.id = a.assessor_staff_employee_id
                   WHERE a.lab_id = ?`;

/** One person's assessor assignments in this lab. */
export function loadAssessorRows(sqlite: Sqlite, labId: number, empId: number): AssessorRow[] {
  return (sqlite.prepare(`${ROWS_SQL} AND a.staff_employee_id = ? ORDER BY e.last_name, e.first_name, a.id`).all(labId, empId) as any[]).map((r) => toRow(r, labId));
}

/** Every person's assignments in this lab, by person (the observer's list reads many people at once). */
export function loadLabAssessorRows(sqlite: Sqlite, labId: number): Map<number, AssessorRow[]> {
  const out = new Map<number, AssessorRow[]>();
  for (const r of sqlite.prepare(`${ROWS_SQL} ORDER BY e.last_name, e.first_name, a.id`).all(labId) as any[]) {
    const emp = Number(r.emp);
    if (!out.has(emp)) out.set(emp, []);
    out.get(emp)!.push(toRow(r, labId));
  }
  return out;
}

/** Roster ids, in this lab, of everyone who signs as the laboratory director or designee for competency. */
export function directorOrDesigneeIds(sqlite: Sqlite, labId: number, candidates: SignerCandidate[]): Set<number> {
  const found = new Set<number>();
  for (const c of candidates) {
    if (c.staffEmployeeId == null) continue;
    if (c.isMedicalDirector || c.roles.some((r) => String(r.role).toUpperCase() === "LD")) found.add(Number(c.staffEmployeeId));
  }
  const rosterOf = (userId: unknown): number | null => {
    const row = ownRosterRows(sqlite, Number(userId), labId)[0];
    return row ? Number(row.id) : null;
  };
  // The designated medical director's own sign-in (labs.medical_director_email), the way the director gate reads it.
  const md = sqlite.prepare(
    `SELECT u.id FROM labs l JOIN users u ON lower(u.email) = lower(l.medical_director_email)
      WHERE l.id = ? AND l.medical_director_email IS NOT NULL AND TRIM(l.medical_director_email) != '' LIMIT 1`,
  ).get(labId) as any;
  if (md) { const id = rosterOf(md.id); if (id) found.add(id); }
  for (const L of sqlite.prepare("SELECT delegate_staff_employee_id, delegate_user_id, responsibilities_json FROM director_delegations WHERE lab_id = ? AND status = 'active'").all(labId) as any[]) {
    let duties: any = {};
    try { duties = JSON.parse(L.responsibilities_json || "{}"); } catch { /* no duties */ }
    if (!COMPETENCY_DESIGNEE_DUTIES.some((k) => duties[k] === true)) continue;
    const id = L.delegate_staff_employee_id != null ? Number(L.delegate_staff_employee_id) : L.delegate_user_id != null ? rosterOf(L.delegate_user_id) : null;
    if (id) found.add(id);
  }
  if (!found.size) return found;
  // Only this lab's active roster rows count.
  const active = new Set((sqlite.prepare("SELECT id FROM staff_employees WHERE tier2_lab_id = ? AND status = 'active'").all(labId) as any[]).map((r) => Number(r.id)));
  return new Set(Array.from(found).filter((id) => active.has(id)));
}

export type AssignCapacity = "owner" | "admin" | "director_or_designee";
export type AssignVerdict = { ok: true; as: AssignCapacity } | { ok: false; status: number; body: { error: string; code: string } };

/** Who may change a person's assessors: the lab's owner or an administrator, or the laboratory director or designee. */
export function mayAssignAssessors(sqlite: Sqlite, labId: number, userId: number, scope: { role?: string; viaVlsSupport?: boolean }, candidates: SignerCandidate[]): AssignVerdict {
  if (scope?.viaVlsSupport) return { ok: false, status: 403, body: { error: "Veritas support cannot assign competency assessors. That belongs to the lab's own staff.", code: "VLS_SUPPORT_CANNOT_SIGN" } };
  if (staffLoginOnly(sqlite, labId, userId)) return { ok: false, status: 403, body: { error: "A Staff login can't assign competency assessors.", code: "STAFF_LOGIN_CANNOT_ASSIGN" } };
  if (scope?.role === "owner") return { ok: true, as: "owner" };
  if (scope?.role === "admin") return { ok: true, as: "admin" };
  const own = ownRosterRows(sqlite, userId, labId)[0];
  if (own && directorOrDesigneeIds(sqlite, labId, candidates).has(Number(own.id))) return { ok: true, as: "director_or_designee" };
  return {
    ok: false, status: 403,
    body: { error: "Only the lab's owner, an administrator, or the laboratory director or designee assigns competency assessors.", code: "ASSIGN_NOT_ALLOWED" },
  };
}
