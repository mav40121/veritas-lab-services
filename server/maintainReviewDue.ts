// server/maintainReviewDue.ts
//
// The email when a VeritaMaintain monthly review is due (B10, 2026-11-24): on the 5th of the lab's own month, when last month still has a
// record nobody signed, one email to each person who can sign it (the designated medical director, and whoever an active Letter of
// Delegation names for this review). Off for every lab until someone who can edit VeritaMaintain turns it on (maintain_settings.review_due_email).
// Once per month per lab: the period is claimed before anything is sent, and given back only when not one email went out, so the next
// night can try again. Only a person with an active login in the lab is ever emailed, never a Veritas support account (policyNotices.ts
// activeLogin).
//
// B29 (2026-12-07): the email is the month's summary (server/maintainReviewSummary.ts): the totals in the body, the full summary as an
// attached PDF (server/maintainReviewSummaryPdf.ts) and a button to open the review and sign. When it goes is unchanged (coordinator
// 2026-12-07: only while last month's review is open; a month all signed sends nothing). Someone with VeritaMaintain edit can also send it
// for sign-off at any time from the review page (server/maintainRecordReview.ts, POST .../maintain-reviews/send), to people they pick from
// the same list; a month there where every record is signed and nothing needs attention says so in one line, with nothing attached. Each
// send is a maintain_review_sends row; a lab's month goes out at most once an hour.
// Signing stays in the application. The email names no person and no record's free text: instrument and unit names, counts, dates and step
// text, and the typed name of whoever signed, are in the PDF only.
import { labLocalDate, labTimeZoneById, withLabClock } from "./dateLocal";
import { logAudit } from "./audit";
import { activeLogin } from "./policyNotices";
import { readSignMailer } from "./policyReadSign";
import { reviewSummary, type ReviewSummary } from "./maintainReviewSummary";
import { monthReviewItems } from "./maintainRecordReview";
import { NOT_PRACTICE, NOT_PRACTICE_L, NOT_PRACTICE_LAB_ID } from "./practiceLab";

type Sqlite = any;
const GATE = "equipment_record_review";
export const REVIEW_DUE_DAY = 5;
/** A lab's month goes out at most once in this many minutes, whoever sends it. */
export const REVIEW_SEND_WINDOW_MINUTES = 60;
const FROM = "VeritaAssure® <info@veritaslabservices.com>";

export interface ReviewDuePerson { userId: number; email: string; name: string | null }

/** Who can sign this lab's review and can be emailed: the medical director and the designees in an active letter, each once. */
export function reviewDueRecipients(sqlite: Sqlite, labId: number): ReviewDuePerson[] {
  const ids: (number | null)[] = [];
  const md = sqlite.prepare(
    `SELECT u.id FROM lab_members lm JOIN users u ON u.id = lm.user_id JOIN labs l ON l.id = lm.lab_id
      WHERE lm.lab_id = ? AND lm.status = 'active' AND l.medical_director_email IS NOT NULL AND TRIM(l.medical_director_email) <> '' AND lower(u.email) = lower(l.medical_director_email) LIMIT 1`
  ).get(labId) as any;
  if (md) ids.push(md.id);
  const letters = sqlite.prepare("SELECT delegate_user_id, delegate_staff_employee_id, responsibilities_json FROM director_delegations WHERE lab_id = ? AND status = 'active'").all(labId) as any[];
  for (const l of letters) {
    let duties: any = {};
    try { duties = JSON.parse(l.responsibilities_json || "{}"); } catch { /* treated as no duties */ }
    if (duties[GATE] !== true) continue;
    if (l.delegate_user_id) ids.push(l.delegate_user_id);
    if (l.delegate_staff_employee_id) {
      // A letter can name a roster person: their Staff login here, or the sign-in linked to their roster entry (recordReviewCapacity's rule).
      const seat = sqlite.prepare("SELECT seat_user_id AS id FROM user_seats WHERE staff_employee_id = ? AND lab_id = ? AND seat_type = 'staff_portal' AND status = 'active' AND seat_user_id IS NOT NULL LIMIT 1").get(l.delegate_staff_employee_id, labId) as any;
      const linked = sqlite.prepare("SELECT login_user_id AS id FROM staff_employees WHERE id = ? AND status = 'active' AND login_user_id IS NOT NULL").get(l.delegate_staff_employee_id) as any;
      ids.push(seat?.id ?? null, linked?.id ?? null);
    }
  }
  const people = new Map<string, ReviewDuePerson>();
  for (const id of ids) {
    const p = activeLogin(sqlite, labId, id);
    if (p) people.set(p.email.toLowerCase(), p);
  }
  return [...people.values()];
}

const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Where the button goes: the review page, open on that month. */
export const reviewLink = (labId: number, period: string) => `${process.env.FRONTEND_URL || "https://www.veritaslabservices.com"}/labs/${labId}/equipment-app?review=${period}`;

/**
 * The email for one month. A quiet month (every record signed, nothing that needs attention) is one line; only a send from the review page
 * meets one, since the monthly email goes only while the review is open. Otherwise the totals, a note
 * that the full summary is attached, and the button. `source` says why it came: the lab's monthly email, or someone sending it now.
 */
export function reviewSummaryEmail(s: ReviewSummary, o: { link: string; source: "monthly" | "manual" }): { subject: string; html: string } {
  const lab = s.lab.name || "Your lab";
  if (s.quiet) {
    return { subject: `${lab}: the ${s.month_label} equipment and temperature review ${s.totals.records ? "is signed" : "has no records"}`, html: `<div>${esc(lab)}: ${esc(s.headline)}</div>` };
  }
  const due = s.totals.not_signed > 0;
  const rows = s.total_lines.map((t) =>
    `<tr><td style="padding:4px 12px 4px 0;border-bottom:1px solid #e5e7eb">${esc(t.label)}</td><td style="padding:4px 0;border-bottom:1px solid #e5e7eb;${t.open ? "font-weight:700;color:#A12C7B" : ""}">${esc(t.value)}</td></tr>`).join("");
  const why = o.source === "monthly"
    ? `Your lab turned this email on in VeritaMaintain&trade;. It is sent once a month, on the ${REVIEW_DUE_DAY}th, only while last month's review is open.`
    : `Someone in your lab sent this summary from VeritaMaintain&trade; for sign-off. It goes only to people who can sign the review.`;
  return {
    subject: `${lab}: the ${s.month_label} equipment and temperature review ${due ? "is due" : "summary"}`,
    html: `<div>The ${esc(s.month_label)} review of instrument, temperature and stain log records for ${esc(lab)}: ${esc(s.headline)}</div><div><br></div>`
      + `<table style="border-collapse:collapse;font-size:14px">${rows}</table><div><br></div>`
      + `<div>The full summary, record by record, is attached as a PDF.</div><div><br></div>`
      + `<div><a href="${esc(o.link)}" style="display:inline-block;background:#01696F;color:#ffffff;padding:10px 18px;border-radius:6px;text-decoration:none;font-weight:600">${due ? "Open the review and sign" : "Open the review"}</a></div><div><br></div>`
      + `<div>The medical director or designee reviews each record at least monthly and records corrective action for any problem found. Signing is done in VeritaMaintain&trade;, not by replying to this email.</div><div><br></div>`
      + `<div>${why}</div>`,
  };
}

export interface ReviewMail { summary: ReviewSummary; subject: string; html: string; attachments: { filename: string; content: Buffer }[] }

/** The summary, the email and its PDF for one lab's month. Builds the PDF only when the email carries one. `items`: the month's review, when already read. */
export async function buildReviewMail(sqlite: Sqlite, labId: number, period: string, source: "monthly" | "manual", items?: any[]): Promise<ReviewMail> {
  const tz = labTimeZoneById(sqlite, labId);
  const summary = withLabClock(tz, () => reviewSummary(sqlite, labId, period, items ?? monthReviewItems(sqlite, labId, period)));
  const { subject, html } = reviewSummaryEmail(summary, { link: reviewLink(labId, period), source });
  if (summary.quiet) return { summary, subject, html, attachments: [] };
  const { generateReviewSummaryPDF, reviewSummaryFilename } = await import("./maintainReviewSummaryPdf");
  return { summary, subject, html, attachments: [{ filename: reviewSummaryFilename(period), content: await generateReviewSummaryPDF(summary) }] };
}

/** One email to each person, a pause between them. */
export async function deliverReviewMail(people: ReviewDuePerson[], mail: ReviewMail): Promise<{ sent: number; failed: number }> {
  let sent = 0, failed = 0;
  for (let i = 0; i < people.length; i++) {
    if (i > 0 && readSignMailer.pauseMs) await new Promise((done) => setTimeout(done, readSignMailer.pauseMs));
    try {
      await readSignMailer.send({ to: people[i].email, from: FROM, subject: mail.subject, html: mail.html, ...(mail.attachments.length ? { attachments: mail.attachments } : {}) });
      sent += 1;
    } catch (err: any) {
      failed += 1;
      console.error("[maintain-review-summary] send failed:", err?.message || err);
    }
  }
  return { sent, failed };
}

/** When this lab's month last went out within the window, else null. A send still going counts. */
export function recentReviewSend(sqlite: Sqlite, labId: number, period: string): string | null {
  const r = sqlite.prepare(
    `SELECT created_at FROM maintain_review_sends WHERE lab_id = ? AND period = ? AND created_at > datetime('now', ?) ORDER BY id DESC LIMIT 1`
  ).get(labId, period, `-${REVIEW_SEND_WINDOW_MINUTES} minutes`) as any;
  return r?.created_at ?? null;
}

/** A send is written down before anything goes out, so a second click can't send it twice. */
export function startReviewSend(sqlite: Sqlite, o: { labId: number; period: string; source: "monthly" | "manual"; userId: number | null; recipients: number }): number {
  return Number(sqlite.prepare("INSERT INTO maintain_review_sends (lab_id, period, source, sent_by_user_id, recipients, created_at) VALUES (?, ?, ?, ?, ?, datetime('now'))")
    .run(o.labId, o.period, o.source, o.userId, o.recipients).lastInsertRowid);
}

/** How it went. One where nothing went out is taken back, so it can be tried again at once. */
export function finishReviewSend(sqlite: Sqlite, id: number, r: { sent: number; failed: number }) {
  if (!r.sent) sqlite.prepare("DELETE FROM maintain_review_sends WHERE id = ?").run(id);
  else sqlite.prepare("UPDATE maintain_review_sends SET sent = ?, failed = ?, finished_at = datetime('now') WHERE id = ?").run(r.sent, r.failed, id);
}

/** The last time this month went out, for the review page: when, how many people, and whether it was the monthly email. No names. */
export function lastReviewSend(sqlite: Sqlite, labId: number, period: string): { at: string; recipients: number; source: string } | null {
  const r = sqlite.prepare("SELECT created_at, sent, source FROM maintain_review_sends WHERE lab_id = ? AND period = ? AND sent > 0 ORDER BY id DESC LIMIT 1").get(labId, period) as any;
  return r ? { at: `${String(r.created_at).replace(" ", "T")}Z`, recipients: r.sent, source: r.source } : null;
}

export interface ReviewDueRun { labs: number; due: number; emailed: number; skipped: number; errors: number }

/** Every lab that turned it on. `now` is for the test. */
export async function runMaintainReviewDueEmails(sqlite: Sqlite, now: Date = new Date()): Promise<ReviewDueRun> {
  const out: ReviewDueRun = { labs: 0, due: 0, emailed: 0, skipped: 0, errors: 0 };
  const labs = sqlite.prepare(
    `SELECT s.lab_id, s.review_due_last_period, l.lab_name, l.owner_user_id FROM maintain_settings s JOIN labs l ON l.id = s.lab_id WHERE s.review_due_email = 1 AND l.retired_at IS NULL AND ${NOT_PRACTICE_L}`
  ).all() as any[];
  for (const lab of labs) {
    out.labs += 1;
    const tz = labTimeZoneById(sqlite, lab.lab_id);
    const today = labLocalDate(now.toISOString(), false, tz);
    if (Number(today.slice(8, 10)) < REVIEW_DUE_DAY) continue;
    const [y, m] = today.split("-").map(Number);
    const period = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
    if (lab.review_due_last_period === period) continue;
    // Only while last month still has a record nobody signed, as before B29: a month all signed sends nothing.
    const items = withLabClock(tz, () => monthReviewItems(sqlite, lab.lab_id, period));
    if (!items.some((i: any) => !i.review)) continue;
    out.due += 1;
    const people = reviewDueRecipients(sqlite, lab.lab_id);
    if (!people.length) { out.skipped += 1; continue; }
    // Claimed before anything is sent, so a second run or a restart never sends it twice.
    const claim = sqlite.prepare("UPDATE maintain_settings SET review_due_last_period = ? WHERE lab_id = ? AND COALESCE(review_due_last_period, '') <> ?").run(period, lab.lab_id, period);
    if (!claim.changes) continue;
    const release = () => sqlite.prepare("UPDATE maintain_settings SET review_due_last_period = ? WHERE lab_id = ?").run(lab.review_due_last_period ?? null, lab.lab_id);
    const sendId = startReviewSend(sqlite, { labId: lab.lab_id, period, source: "monthly", userId: null, recipients: people.length });
    let mail: ReviewMail;
    try {
      mail = await buildReviewMail(sqlite, lab.lab_id, period, "monthly", items);
    } catch (err: any) {
      // The summary or its PDF couldn't be built: nothing went out, so the next night tries again.
      console.error("[maintain-review-due] summary failed:", err?.message || err);
      finishReviewSend(sqlite, sendId, { sent: 0, failed: people.length });
      release();
      out.errors += people.length;
      continue;
    }
    const { sent, failed } = await deliverReviewMail(people, mail);
    finishReviewSend(sqlite, sendId, { sent, failed });
    if (!sent) release();
    out.emailed += sent;
    out.errors += failed;
    const t = mail.summary.totals;
    logAudit({
      userId: 0, ownerUserId: lab.owner_user_id, module: "veritamaintain", action: "create", entityType: "monthly_review_due_email", entityId: period,
      entityLabel: `${period}: review summary email`,
      after: { lab_id: lab.lab_id, period, open: t.not_signed, total: t.records, open_items: t.attention, quiet: mail.summary.quiet, pdf: mail.attachments.length > 0, recipients: people.length, sent, failed },
    });
  }
  return out;
}
