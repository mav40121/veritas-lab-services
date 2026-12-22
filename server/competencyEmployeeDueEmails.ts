// server/competencyEmployeeDueEmails.ts
//
// B16c (owner go 2026-12-03): each person emailed their own competency due dates. Before this, the supervisors got a weekly digest,
// the director an escalation and everyone listed a monthly report (server/competencyReminders.ts), and a person saw their own dates
// only by signing in. Those three emails are untouched; this is a fourth, to the person, off until the lab's owner or an admin turns
// it on (labs.competency_employee_emails; GET/PUT /api/labs/:labId/competency/employee-due-emails in server/routes.ts).
//
// What a person gets: one email per lab per run, listing only their own items in that lab that are overdue or due within the lab's
// first-notice window (30, 60 or 90 days, shared/competencyEmployeeDueEmails.ts), each with its date, and a link to sign in.
//   - technical: one line per method from the same clock the digest reads (computeOwnCompetencyDue, the candidates
//     deriveCompetencyStatus picks the soonest from), so the person's soonest date is the digest's date for them;
//   - non-technical: their rows from nontechnicalDueForLab, only when the lab set a frequency.
// When: an item sends once when it comes inside the window, once on its due date, and once a week while it is overdue, counted from
// the due date's notice (or from the first overdue notice when the due date passed with none). One email lists
// everything of theirs in the window, and every line on it is logged, so a line that rode along isn't sent again on its own.
//
// Who: only a person with a sign-in on that lab. Their roster row is found the way the bell and My sign-offs find it
// (server/ownRoster.ts ownRosterRows: a Staff login's seat, else the roster row linked to the login), and the login must be able to
// sign in to the lab today (server/policyNotices.ts activeLogin: a confirmed address, not Veritas support, the owner, an active
// member or an active seat). No sign-in, no email. Nobody else's name or record is ever read into a person's email.
//
// Log: competency_reminder_log rows with kind 'employee' (the supervisor emails read only their own kinds). item_key is
// "<staff employee id>|<item key>|<due date>", period_key the notice ('before', 'due', 'overdue'), sent_on the lab's day. The rows
// are written before the send and taken back if it fails, so a rerun the same day, or a second run at the same time, sends nothing.
// Nothing is sent or logged without RESEND_API_KEY, as the other competency emails.

import { db } from "./db";
import { labToday, labTimeZoneById } from "./dateLocal";
import { computeOwnCompetencyDue, type OwnDueItem } from "./competencyReminders";
import { nontechnicalDueForLab } from "./competencyNontechnicalDue";
import { ownRosterRows } from "./ownRoster";
import { activeLogin } from "./policyNotices";
import {
  DEFAULT_EMPLOYEE_DUE_LEAD_DAYS, EMPLOYEE_OVERDUE_REPEAT_DAYS, isEmployeeDueLeadDays,
  type EmployeeDueEmailReach, type EmployeeDueEmailSettings,
} from "@shared/competencyEmployeeDueEmails";
import { NOT_PRACTICE, NOT_PRACTICE_L, NOT_PRACTICE_LAB_ID } from "./practiceLab";

const DAY = 24 * 60 * 60 * 1000;
const LOG_KIND = "employee";

// ── Setting ─────────────────────────────────────────────────────────────────

export function readEmployeeDueEmailSettings(sqlite: any, labId: number): EmployeeDueEmailSettings {
  const row = sqlite.prepare("SELECT competency_employee_emails AS e, competency_employee_lead_days AS d FROM labs WHERE id = ?").get(labId) as any;
  const d = Number(row?.d);
  return { enabled: Number(row?.e) === 1, leadDays: isEmployeeDueLeadDays(d) ? d : DEFAULT_EMPLOYEE_DUE_LEAD_DAYS };
}

export function writeEmployeeDueEmailSettings(sqlite: any, labId: number, s: EmployeeDueEmailSettings): void {
  sqlite.prepare("UPDATE labs SET competency_employee_emails = ?, competency_employee_lead_days = ? WHERE id = ?").run(s.enabled ? 1 : 0, s.leadDays, labId);
}

// ── Who can be emailed ──────────────────────────────────────────────────────

export interface RosterSignIn { staffEmployeeId: number; userId: number; email: string; via: "staff_seat" | "login" }

/** Each active roster row in this lab that someone can sign in as, with that sign-in. A Staff login's seat first, then a linked login. */
export function rosterSignIns(sqlite: any, labId: number): Map<number, RosterSignIn> {
  const seatUsers = (sqlite.prepare(
    `SELECT DISTINCT seat_user_id AS u FROM user_seats
      WHERE lab_id = ? AND seat_type = 'staff_portal' AND status = 'active' AND staff_employee_id IS NOT NULL AND seat_user_id IS NOT NULL
      ORDER BY seat_user_id`
  ).all(labId) as any[]).map((r) => Number(r.u));
  const loginUsers = (sqlite.prepare(
    "SELECT DISTINCT login_user_id AS u FROM staff_employees WHERE tier2_lab_id = ? AND status = 'active' AND login_user_id IS NOT NULL ORDER BY login_user_id"
  ).all(labId) as any[]).map((r) => Number(r.u));
  const out = new Map<number, RosterSignIn>();
  for (const userId of Array.from(new Set([...seatUsers, ...loginUsers]))) {
    const own = ownRosterRows(sqlite, userId, labId)[0];
    if (!own || own.tier2_lab_id !== labId) continue;
    const prior = out.get(own.id);
    if (prior && (prior.via === "staff_seat" || own.via !== "staff_seat")) continue;
    const who = activeLogin(sqlite, labId, userId);
    if (!who) continue;
    out.set(own.id, { staffEmployeeId: own.id, userId, email: who.email, via: own.via });
  }
  return out;
}

/** How many people on the active roster can be emailed, for the owner's settings card. Counts only, no names. */
export function employeeDueEmailReach(sqlite: any, labId: number): EmployeeDueEmailReach {
  const ids = (sqlite.prepare("SELECT id FROM staff_employees WHERE tier2_lab_id = ? AND status = 'active'").all(labId) as any[]).map((r) => Number(r.id));
  const signIns = rosterSignIns(sqlite, labId);
  const withSignIn = ids.filter((id) => signIns.has(id)).length;
  return { people: ids.length, withSignIn, noSignIn: ids.length - withSignIn };
}

// ── Planning ────────────────────────────────────────────────────────────────

export type EmployeeNotice = "before" | "due" | "overdue";
export interface EmployeeDueLine extends OwnDueItem { notice: EmployeeNotice }
export interface EmployeeDuePlan {
  staffEmployeeId: number;
  userId: number;
  email: string;
  send: boolean;
  why: string;
  items: EmployeeDueLine[];
  subject: string;
  text: string;
  html: string;
}
export interface EmployeeDuePlanResult { today: string; settings: EmployeeDueEmailSettings; plans: EmployeeDuePlan[]; noSignIn: number[] }

const noticeOf = (daysUntil: number): EmployeeNotice => (daysUntil < 0 ? "overdue" : daysUntil === 0 ? "due" : "before");
const daysBetween = (aIso: string, bIso: string) => Math.round((Date.parse(`${bIso.slice(0, 10)}T00:00:00Z`) - Date.parse(`${aIso.slice(0, 10)}T00:00:00Z`)) / DAY);
const logKey = (staffEmployeeId: number, i: OwnDueItem) => `${staffEmployeeId}|${i.key}|${i.nextDue}`;
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const usDay = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split("-").map(Number); return `${m}/${d}/${y}`; };
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const whenText = (i: OwnDueItem) => i.daysUntil < 0
  ? `overdue by ${plural(-i.daysUntil, "day")} (was due ${usDay(i.nextDue)})`
  : i.daysUntil === 0 ? `due today (${usDay(i.nextDue)})` : `due in ${plural(i.daysUntil, "day")} (${usDay(i.nextDue)})`;
const baseUrl = () => (process.env.FRONTEND_URL || "https://www.veritaslabservices.com").replace(/\/+$/, "");

/** Every item of each person's own in this lab, by staff_employees.id: technical per method, then non-technical per program. */
function ownItemsByPerson(sqlite: any, labId: number, todayIso: string): Map<number, OwnDueItem[]> {
  const out = computeOwnCompetencyDue(sqlite, labId, todayIso);
  for (const n of nontechnicalDueForLab(sqlite, labId, todayIso)) {
    if (n.staffEmployeeId == null) continue; // not linked to a roster row, so nobody can sign in as them
    const item: OwnDueItem = { key: `p${n.programId}`, reason: n.reason, nextDue: n.nextDue, daysUntil: n.daysUntil };
    out.set(n.staffEmployeeId, [...(out.get(n.staffEmployeeId) || []), item]);
  }
  return out;
}

function composeEmail(o: { labLabel: string; firstName: string; todayIso: string; leadDays: number; link: string; items: OwnDueItem[] }) {
  const overdue = o.items.filter((i) => i.daysUntil < 0).sort((a, b) => a.daysUntil - b.daysUntil || a.reason.localeCompare(b.reason));
  const coming = o.items.filter((i) => i.daysUntil >= 0).sort((a, b) => a.daysUntil - b.daysUntil || a.reason.localeCompare(b.reason));
  const hello = o.firstName ? `Hello ${o.firstName},` : "Hello,";
  const intro = `These are your own competency due dates at ${o.labLabel}, as of ${usDay(o.todayIso)}.`;
  const footer = `Your laboratory turned on these emails in VeritaComp™. You get one when a competency of yours is ${o.leadDays} days from due, on its due date, and once a week while it is overdue. It lists only your own competencies. If a date looks wrong, ask your supervisor.`;
  const sections: Array<{ title: string; items: OwnDueItem[] }> = [
    { title: "Overdue", items: overdue },
    { title: `Coming due in the next ${o.leadDays} days`, items: coming },
  ].filter((s) => s.items.length);
  const text = [
    hello, "", intro, "",
    ...sections.flatMap((s) => [`${s.title} (${s.items.length}):`, ...s.items.map((i) => `- ${i.reason}: ${whenText(i)}`), ""]),
    `Sign in to see your competency record: ${o.link}`, "",
    footer, "", `Sent automatically by VeritaAssure® for ${o.labLabel}.`,
  ].join("\n");
  const cell = "padding:6px 8px;border-bottom:1px solid #D0D0D0;vertical-align:top";
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#28251D;max-width:680px">`
    + `<p style="margin:0 0 4px;font-weight:700;color:#01696F">VeritaComp&trade; competency due dates</p>`
    + `<p style="margin:0 0 8px">${esc(hello)}</p>`
    + `<p style="margin:0 0 8px">These are your own competency due dates at <b>${esc(o.labLabel)}</b>, as of ${usDay(o.todayIso)}.</p>`
    + sections.map((s) => `<p style="margin:16px 0 6px;font-weight:600;color:#0A3A3D">${esc(s.title)} (${s.items.length})</p>`
      + `<table style="border-collapse:collapse;font-size:13px;width:100%">`
      + s.items.map((i) => `<tr><td style="${cell}">${esc(i.reason)}</td>`
        + `<td style="${cell};color:${i.daysUntil < 0 ? "#A12C7B" : "#964219"}">${esc(whenText(i))}</td></tr>`).join("")
      + `</table>`).join("")
    + `<p style="margin:18px 0"><a href="${esc(o.link)}" style="display:inline-block;background:#01696F;color:#FFFFFF;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:600">Sign in to see your competency record</a></p>`
    + `<p style="margin:0 0 6px;font-size:12px;color:#7A7974">${footer.replace("VeritaComp™", "VeritaComp&trade;")}</p>`
    + `<p style="margin:0;font-size:12px;color:#7A7974">Sent automatically by VeritaAssure&reg; for ${esc(o.labLabel)}.</p></div>`;
  return { subject: `Your competency due dates at ${o.labLabel}`, text, html };
}

/** What today's run would send in one lab, person by person. Reads the setting's window even when the setting is off (the caller decides). */
export function planEmployeeDueEmails(sqlite: any, labId: number, todayIso: string, settings: EmployeeDueEmailSettings = readEmployeeDueEmailSettings(sqlite, labId)): EmployeeDuePlanResult {
  const lab = sqlite.prepare("SELECT lab_name, clia_number FROM labs WHERE id = ?").get(labId) as any;
  const labLabel = lab?.lab_name || lab?.clia_number || "your lab";
  const signIns = rosterSignIns(sqlite, labId);
  const logRows = sqlite.prepare("SELECT item_key, period_key, sent_on FROM competency_reminder_log WHERE lab_id = ? AND kind = ? AND item_key LIKE ?");
  const firstNameOf = sqlite.prepare("SELECT first_name FROM staff_employees WHERE id = ?");
  const plans: EmployeeDuePlan[] = [];
  const noSignIn: number[] = [];
  for (const [staffEmployeeId, all] of Array.from(ownItemsByPerson(sqlite, labId, todayIso).entries()).sort((a, b) => a[0] - b[0])) {
    const inWindow = all.filter((i) => i.daysUntil <= settings.leadDays);
    if (!inWindow.length) continue;
    const signIn = signIns.get(staffEmployeeId);
    if (!signIn) { noSignIn.push(staffEmployeeId); continue; }
    const sent = logRows.all(labId, LOG_KIND, `${staffEmployeeId}|%`) as Array<{ item_key: string; period_key: string; sent_on: string }>;
    const sentToday = sent.some((r) => r.sent_on === todayIso);
    const triggers = inWindow.filter((i) => {
      const mine = sent.filter((r) => r.item_key === logKey(staffEmployeeId, i));
      const notice = noticeOf(i.daysUntil);
      if (notice !== "overdue") return !mine.some((r) => r.period_key === notice);
      // The due date's own notice starts the weekly count, so the day after it doesn't bring a second email.
      const last = mine.filter((r) => r.period_key === "overdue" || r.period_key === "due").map((r) => r.sent_on).sort().pop();
      return !last || daysBetween(last, todayIso) >= EMPLOYEE_OVERDUE_REPEAT_DAYS;
    });
    const send = !sentToday && triggers.length > 0;
    const why = sentToday ? "already emailed today" : !triggers.length ? "nothing new since the last email" : `${plural(triggers.length, "item")} to tell them about`;
    const link = `${baseUrl()}/labs/${labId}/veritacomp-app/employee/${staffEmployeeId}`;
    const firstName = String((firstNameOf.get(staffEmployeeId) as any)?.first_name || "").trim();
    plans.push({
      staffEmployeeId, userId: signIn.userId, email: signIn.email, send, why,
      items: inWindow.map((i) => ({ ...i, notice: noticeOf(i.daysUntil) })),
      ...composeEmail({ labLabel, firstName, todayIso, leadDays: settings.leadDays, link, items: inWindow }),
    });
  }
  return { today: todayIso, settings, plans, noSignIn };
}

// ── Run ─────────────────────────────────────────────────────────────────────

// The sender, swapped for a stand-in by the tests, as equipmentMailer is (server/equipmentReminders.ts).
export const employeeDueMailer = {
  ready: (): boolean => !!process.env.RESEND_API_KEY,
  send: async (message: { to: string; subject: string; text: string; html: string }): Promise<void> => {
    const { Resend } = await import("resend");
    const out: any = await new Resend(process.env.RESEND_API_KEY).emails.send({ from: "VeritaAssure <info@veritaslabservices.com>", ...message });
    if (out?.error) throw new Error(out.error.message || "Resend refused the message");
  },
};

export interface EmployeeDueRunResult { labs: number; people: number; emailsSent: number; skipped: number; errors: number; noSignIn: number; dryRun: boolean }

/** The nightly run (server/index.ts), after the supervisor emails. Only labs that turned the setting on. todayIso pins the day for a test. */
export async function runEmployeeDueEmails(opts: { labId?: number; todayIso?: string; dryRun?: boolean } = {}): Promise<EmployeeDueRunResult> {
  const sqlite = (db as any).$client;
  const dryRun = !!opts.dryRun;
  const out: EmployeeDueRunResult = { labs: 0, people: 0, emailsSent: 0, skipped: 0, errors: 0, noSignIn: 0, dryRun };
  const pinned = opts.todayIso && /^\d{4}-\d{2}-\d{2}$/.test(opts.todayIso) ? opts.todayIso : null;
  let labs: number[] = [];
  try {
    labs = (sqlite.prepare(
      `SELECT id FROM labs
        WHERE competency_employee_emails = 1 AND retired_at IS NULL AND ${NOT_PRACTICE}
          AND NOT (COALESCE(is_trial, 0) = 1 AND subscription_expires_at IS NOT NULL AND subscription_expires_at <= ?)
          ${opts.labId ? "AND id = ?" : ""}
        ORDER BY id`
    ).all(...(opts.labId ? [new Date().toISOString(), Number(opts.labId)] : [new Date().toISOString()])) as any[]).map((r) => Number(r.id));
  } catch (err: any) {
    console.error("[competency-employee-emails] Query failed:", err?.message || err);
    return out;
  }
  const insert = sqlite.prepare(
    "INSERT INTO competency_reminder_log (lab_id, kind, item_key, period_key, sent_on, recipient_emails, item_count, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)"
  );
  const takeBack = sqlite.prepare("DELETE FROM competency_reminder_log WHERE id = ?");
  for (const labId of labs) {
    out.labs += 1;
    let result: EmployeeDuePlanResult;
    try {
      const todayIso = pinned ?? labToday(labTimeZoneById(sqlite, labId));
      result = planEmployeeDueEmails(sqlite, labId, todayIso);
    } catch (err: any) {
      out.errors += 1;
      console.error(`[competency-employee-emails] lab ${labId}:`, err?.message || err);
      continue;
    }
    out.noSignIn += result.noSignIn.length;
    for (const p of result.plans) {
      if (!p.send) continue;
      out.people += 1;
      if (dryRun) continue;
      if (!employeeDueMailer.ready()) { out.skipped += 1; continue; }
      // Claimed before the send, so a second run at the same time finds them; taken back if the send fails, so tomorrow tries again.
      const now = new Date().toISOString();
      const claimed = sqlite.transaction(() => {
        const already = sqlite.prepare("SELECT 1 FROM competency_reminder_log WHERE lab_id = ? AND kind = ? AND item_key LIKE ? AND sent_on = ? LIMIT 1")
          .get(labId, LOG_KIND, `${p.staffEmployeeId}|%`, result.today);
        if (already) return null;
        return p.items.map((i) => Number(insert.run(labId, LOG_KIND, logKey(p.staffEmployeeId, i), i.notice, result.today, p.email, now).lastInsertRowid));
      })() as number[] | null;
      if (!claimed) { out.skipped += 1; continue; }
      try {
        await employeeDueMailer.send({ to: p.email, subject: p.subject, text: p.text, html: p.html });
        out.emailsSent += 1;
      } catch (err: any) {
        for (const id of claimed) takeBack.run(id);
        out.errors += 1;
        console.error(`[competency-employee-emails] send failed for lab ${labId}:`, err?.message || err);
      }
    }
  }
  return out;
}
