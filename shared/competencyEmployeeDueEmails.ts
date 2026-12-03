// shared/competencyEmployeeDueEmails.ts
//
// B16c (owner go 2026-12-03): each person emailed their own competency due dates. One setting per lab, off until the lab's owner or
// an admin turns it on (labs.competency_employee_emails), with the lab's choice of how far ahead the first notice goes
// (labs.competency_employee_lead_days, 30, 60 or 90 days; blank = 30). A person then gets one email when something of theirs comes
// inside that window, one on its due date, and one a week while it is overdue (server/competencyEmployeeDueEmails.ts). The
// supervisor digest, the director escalation and the monthly report don't read this setting.

export const EMPLOYEE_DUE_LEAD_DAYS = [30, 60, 90] as const;
export const DEFAULT_EMPLOYEE_DUE_LEAD_DAYS = 30;
/** How often an overdue item is repeated, in days. */
export const EMPLOYEE_OVERDUE_REPEAT_DAYS = 7;

export const isEmployeeDueLeadDays = (n: unknown): n is number => (EMPLOYEE_DUE_LEAD_DAYS as readonly number[]).includes(n as number);

export interface EmployeeDueEmailSettings { enabled: boolean; leadDays: number }

/** Reach, for the owner or an admin only: people on the active VeritaStaff roster who can sign in to this lab and who can't. */
export interface EmployeeDueEmailReach { people: number; withSignIn: number; noSignIn: number }

export interface EmployeeDueEmailResponse extends EmployeeDueEmailSettings {
  leadChoices: number[];
  canEdit: boolean;
  reach?: EmployeeDueEmailReach;
}

/** A save: { enabled?, leadDays? }. What isn't sent stays as it is; anything else is refused. */
export function parseEmployeeDueEmailSave(body: any, before: EmployeeDueEmailSettings): EmployeeDueEmailSettings | { error: string } {
  const b = body && typeof body === "object" ? body : {};
  if (b.enabled !== undefined && typeof b.enabled !== "boolean") return { error: "enabled must be true or false." };
  if (b.leadDays !== undefined && !isEmployeeDueLeadDays(b.leadDays)) return { error: `Choose ${EMPLOYEE_DUE_LEAD_DAYS.slice(0, -1).join(", ")} or ${EMPLOYEE_DUE_LEAD_DAYS[EMPLOYEE_DUE_LEAD_DAYS.length - 1]} days.` };
  return { enabled: b.enabled ?? before.enabled, leadDays: b.leadDays ?? before.leadDays };
}

export const employeeDueLeadLabel = (days: number): string => `${days} days before`;
