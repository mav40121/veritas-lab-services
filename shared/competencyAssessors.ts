// shared/competencyAssessors.ts
//
// B20 (owner decision 2026-12-02, option 1): competency assessors assigned to an employee. It answers "Can the system assign
// individuals with security privileges to perform direct assessments of competencies?", which read Partly: who may sign was
// decided by role, complexity and specialty (shared/competencySignoff.ts), a general supervisor needed a signed delegation, and
// nobody signed their own, but nobody was assigned to a particular employee.
//
// An owner, an administrator, or the laboratory director or designee assigns one or more assessors to an employee, for all of
// that employee's methods or for chosen ones (server/competencyAssessors.ts, stored in competency_assessor_assignments). Once a
// method has assigned assessors, only one of them or the laboratory director or designee signs that employee's direct
// observations (Elements 1 and 4) and method sign-off for it; anyone else is refused with the names of who is assigned. With no
// assignment, today's rule stands. The assignment only narrows: an assigned assessor still has to qualify for the method today,
// so one whose delegation ended or who left the laboratory shows as inactive and can't sign. Signatures on file are never touched.
// These are the pure rules; the server applies them and the screens read what it sends.
import type { SignerOption } from "./competencySignoff";

export interface AssessorAssignment { assessorStaffEmployeeId: number; instrumentId: number | null }

/** The assessors assigned for one method: those assigned for all of the person's methods, and those assigned this method by any
 *  analyzer in it (a lab-chosen group is one method, Michael Q168 = 1). */
export function assessorIdsForMethod(rows: AssessorAssignment[], memberIds: number[]): number[] {
  const members = new Set(memberIds.map(Number));
  const out: number[] = [];
  for (const r of rows) {
    const id = Number(r.assessorStaffEmployeeId);
    if ((r.instrumentId == null || members.has(Number(r.instrumentId))) && !out.includes(id)) out.push(id);
  }
  return out;
}

/** "Casey Tate", "Casey Tate and Morgan Chen", "A, B and C". */
export function nameList(names: string[]): string {
  const n = names.filter(Boolean);
  if (n.length <= 1) return n[0] || "";
  return `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
}

/** The line on the employee's record. */
export function assessorsLine(names: string[]): string {
  return names.length ? `Assessors: ${nameList(names)}` : "Assessors: Any qualified assessor";
}

/** May this person sign, as far as the assignment goes? No assignment: yes (today's rule). The laboratory director or designee:
 *  yes. Otherwise only an assigned assessor. Qualification for the method is decided separately and still applies. */
export function assignmentAllows(assignedIds: number[], signerStaffEmployeeId: number | null | undefined, directorOrDesignee: boolean): boolean {
  if (!assignedIds.length || directorOrDesignee) return true;
  return signerStaffEmployeeId != null && assignedIds.includes(Number(signerStaffEmployeeId));
}

/** A sign-off entered from paper dated before the method's assessors were assigned is history from before them (coordinator,
 *  2026-12-02): today's qualification rule decides it, as if there were no assignment. since: the lab's own date (YYYY-MM-DD) the
 *  earliest assignment now covering the method was made. A sign-off dated that day or after follows the assignment. */
export function paperPredatesAssignment(signedDate: string | null | undefined, since: string | null | undefined): boolean {
  const d = String(signedDate || "").slice(0, 10);
  return !!since && /^\d{4}-\d{2}-\d{2}$/.test(d) && d < String(since);
}

/** Why someone qualified can't sign: they aren't assigned. Shown beside their name on the sign form. assignedNames are the
 *  assigned assessors who can sign now. */
export const notAssignedReason = (assignedNames: string[]): string =>
  assignedNames.length ? `Not an assigned assessor; assigned: ${nameList(assignedNames)}` : "Not an assigned assessor; no assigned assessor can sign now";

/** The refusal, naming who is assigned. assignedNames are the assigned assessors who can sign now. */
export function notAssignedMessage(signerName: string, employeeName: string, methodName: string, assignedNames: string[]): string {
  const head = `${signerName} isn't assigned to assess ${employeeName} on ${methodName}.`;
  if (!assignedNames.length) return `${head} No assigned assessor can sign it now, so the laboratory director or designee signs it, or the assessors are changed.`;
  return `${head} ${assignedNames.length === 1 ? "The assessor assigned is" : "The assessors assigned are"} ${nameList(assignedNames)}; the laboratory director or designee can also sign.`;
}

/**
 * The method's "Signed by" list with the assignment applied. A person who qualifies but isn't assigned, and isn't the laboratory
 * director or designee, can't sign (notAssigned). An assigned person keeps their own standing (a lapsed delegation still reads
 * not eligible). The designated medical director with no roster row (staffEmployeeId null) signs as the director. Eligible first.
 */
export function applyAssessorAssignment(options: SignerOption[], o: { assignedIds: number[]; directorOrDesigneeIds: Iterable<number>; assignedNames: string[] }): SignerOption[] {
  if (!o.assignedIds.length) return options;
  const dir = new Set(Array.from(o.directorOrDesigneeIds, Number));
  const out = options.map((opt) => {
    const assigned = opt.staffEmployeeId != null && o.assignedIds.includes(Number(opt.staffEmployeeId));
    const director = opt.staffEmployeeId == null ? opt.role === "LD" : dir.has(Number(opt.staffEmployeeId));
    if (assigned) return { ...opt, assigned: true };
    if (!opt.eligible || director) return opt;
    return { ...opt, eligible: false, notAssigned: true, reason: notAssignedReason(o.assignedNames) };
  });
  return out.map((x, i) => ({ x, i })).sort((a, b) => (a.x.eligible === b.x.eligible ? a.i - b.i : a.x.eligible ? -1 : 1)).map((p) => p.x);
}

/** One assigned assessor's standing on one method: active, or why not (left the laboratory, delegation ended, other specialty). */
export function assessorStanding(option: SignerOption | undefined, stillOnRoster: boolean): { active: boolean; reason: string | null } {
  if (!stillOnRoster) return { active: false, reason: "No longer active in this laboratory's VeritaStaff™" };
  if (!option) return { active: false, reason: "No laboratory director, technical consultant, technical supervisor or general supervisor role in VeritaStaff™" };
  if (!option.eligible) return { active: false, reason: option.reason || "Doesn't qualify for this method" };
  return { active: true, reason: null };
}

/** Largest assessor set one save may hold, so a mistaken body can't write thousands of rows. */
export const ASSESSORS_MAX = 25;
