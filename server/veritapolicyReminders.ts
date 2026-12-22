// server/veritapolicyReminders.ts
//
// Phase 6B of the MediaLab functional mirror. Daily cron job that fires
// review-due reminders via Resend for any approved policy whose
// next_review_date crosses a threshold:
//
//   30 days before due  -> reminder_type='30_day_warning'
//   on or past due      -> reminder_type='overdue'
//   30 days past due    -> reminder_type='final'
//
// Idempotency: each (document_id, reminder_type, review date) gets at most
// one policy_review_reminders row with sent_at populated. The cron skips
// any row already sent. When the review date moves ahead (a review, a new
// version), the next cycle gets its own notices (BUG-187, 2026-11-24).
//
// Auto-expire: shipped 2026-06-02 (parking-lot #39 sub-item, deferred
// from Phase 6B). Policies past their next_review_date by 60+ days
// auto-flip from 'approved' to 'expired'. The 60-day buffer is one
// 'final' reminder cycle after due; that gives the owner three escalating
// emails (30-day warning, overdue, final) before any state change. Every
// auto-flip writes a policy_audit_log row with action='auto_expired'
// so a surveyor can trace the change. Idempotent: the WHERE clause
// filters status='approved', so once a row is flipped it cannot
// re-trigger. Write-path locking on status='expired' (preventing edits
// on an expired doc) is a separate hardening item — this PR ships the
// state machine flip, not the permission gate.

//
// Documents carried over from a prior system (policy_carried_records, server/veritadcBulkLoad.ts, 2026-11-06): no notice
// goes out before the row's reminders_start_on, so a load emails nobody. A document that arrived already past due counts
// its notices and its 60-day grace from the day it arrived. It reads overdue with its real date, instead of skipping every
// notice and flipping to expired on the first night.

import { Resend } from "resend";
import { DEFAULT_TEMPLATES, renderReminderEmail } from "./policyReminderTemplate";
import { reminderDays, reminderTypeForDays } from "../shared/policyCarriedOver";
import { db } from "./db";
import { labToday, labTimeZoneById, labLocalDate } from "./dateLocal";
import { writeAuditLog } from "./veritapolicyApproval";
import { NOT_PRACTICE, NOT_PRACTICE_L, NOT_PRACTICE_LAB_ID } from "./practiceLab";

const FRONTEND_URL = process.env.FRONTEND_URL || "https://www.veritaslabservices.com";

export async function runPolicyReviewReminders(): Promise<{
  scanned: number;
  sent: number;
  skipped: number;
  errors: number;
}> {
  const sqlite = (db as any).$client;
  const stats = { scanned: 0, sent: 0, skipped: 0, errors: 0 };

  // Find every approved doc with next_review_date set. Per-row threshold
  // computation happens in JS so we keep the SQL portable.
  const rows = sqlite
    .prepare(
      `SELECT d.id, d.lab_id, d.title, d.owner_user_id, d.current_version_id,
              d.next_review_date,
              u.email AS owner_email, u.name AS owner_name,
              l.lab_name AS lab_name,
              c.reminders_start_on, c.loaded_at AS carried_loaded_at
         FROM policy_documents d
         JOIN users u ON u.id = d.owner_user_id
         LEFT JOIN labs l ON l.id = d.lab_id
         LEFT JOIN policy_carried_records c ON c.document_id = d.id
        WHERE d.archived_at IS NULL
          AND d.status = 'approved'
          AND d.next_review_date IS NOT NULL
          AND ${NOT_PRACTICE_L}`
    )
    .all() as any[];

  // Per-lab time zone (2026-10-27): this job runs at midnight UTC, when the UTC day is already tomorrow for every US
  // lab, so a review due that day was called overdue the evening before. Count from each lab's own calendar day.
  const labDay = new Map<number | null, string>();
  const todayFor = (labId: number | null) => {
    if (!labDay.has(labId)) labDay.set(labId, labToday(labTimeZoneById(sqlite, labId)));
    return labDay.get(labId)!;
  };

  const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;

  for (const r of rows) {
    stats.scanned += 1;
    const dueDay = String(r.next_review_date).slice(0, 10);
    const daysUntil = Math.round((Date.parse(dueDay + "T00:00:00Z") - Date.parse(todayFor(r.lab_id ?? null) + "T00:00:00Z")) / 86400000);
    if (!Number.isFinite(daysUntil)) continue;

    // A carried-over document stays quiet until its start date.
    if (r.reminders_start_on && todayFor(r.lab_id ?? null) < String(r.reminders_start_on)) {
      stats.skipped += 1;
      continue;
    }

    // The day a carried document arrived, on the lab's calendar like "today" above. date(loaded_at) in SQL was the UTC
    // day, a day ahead of a US lab every evening, so a document loaded past due then read as not yet due.
    const loadedStamp = r.carried_loaded_at ? String(r.carried_loaded_at) : "";
    const loadedOn = loadedStamp
      ? labLocalDate(/(Z|[+-]\d\d:?\d\d)$/i.test(loadedStamp) ? loadedStamp : loadedStamp.replace(" ", "T") + "Z", false, labTimeZoneById(sqlite, r.lab_id ?? null))
      : null;
    const reminderType = reminderTypeForDays(reminderDays(todayFor(r.lab_id ?? null), dueDay, loadedOn));
    if (!reminderType) continue;

    // Idempotency check.
    const alreadySent = sqlite
      .prepare(
        `SELECT 1 FROM policy_review_reminders
          WHERE document_id = ?
            AND reminder_type = ?
            AND substr(reminder_date, 1, 10) = ?
            AND sent_at IS NOT NULL
          LIMIT 1`
      )
      .get(r.id, reminderType, dueDay);
    if (alreadySent) {
      stats.skipped += 1;
      continue;
    }

    // Insert the row first so a Resend failure doesn't re-fire on next
    // run (we'd rather silently drop than spam). The row goes in with
    // sent_at = now even if Resend errors below; the email failure is
    // logged but the reminder still counts as fired.
    const ins = sqlite.prepare(
      `INSERT INTO policy_review_reminders
         (document_id, reminder_date, sent_at, reminder_type)
       VALUES (?, ?, datetime('now'), ?)`
    );
    try {
      ins.run(r.id, r.next_review_date, reminderType);
    } catch (err: any) {
      console.error("[policy-reminders] insert failed:", err.message);
      stats.errors += 1;
      continue;
    }

    if (!resend) {
      // RESEND_API_KEY unset; row is inserted but email not sent. The
      // dashboard surface still tells the owner. Continue.
      stats.skipped += 1;
      continue;
    }

    const link = `${FRONTEND_URL}/labs/${r.lab_id}/veritapolicy-app/my-policies`;
    // Per-lab custom template for this reminder type, else the built-in default.
    const custom = sqlite
      .prepare("SELECT subject, body_html FROM policy_email_templates WHERE lab_id = ? AND reminder_type = ?")
      .get(r.lab_id, reminderType) as { subject: string; body_html: string } | undefined;
    const tpl = custom && custom.subject && custom.body_html ? custom : DEFAULT_TEMPLATES[reminderType];
    const { subject, html: body } = renderReminderEmail(tpl, {
      policy_title: r.title,
      lab_name: r.lab_name || "your lab",
      next_review_date: r.next_review_date,
      owner_name: r.owner_name || "there",
      days_until: daysUntil,
      review_link: link,
    });

    try {
      await resend.emails.send({
        from: "VeritaDC <info@veritaslabservices.com>",
        to: r.owner_email,
        subject,
        html: body,
      });
      stats.sent += 1;
      writeAuditLog(sqlite, {
        labId: r.lab_id,
        documentId: r.id,
        userId: r.owner_user_id,
        action: "review_reminder_sent",
        details: { reminder_type: reminderType, days_until: daysUntil },
      });
    } catch (err: any) {
      console.error("[policy-reminders] resend failed:", err.message);
      stats.errors += 1;
    }
  }
  return stats;
}

// Sweep approved policies past next_review_date by AUTO_EXPIRE_GRACE_DAYS
// and flip them to status='expired'. Per the module-doc auto-expire
// block: idempotent (the WHERE clause filters 'approved'), writes an
// audit-log row per flip, and uses a system user id (-1) for the
// audit.user_id because no human triggered it.
//
// Designed to run from the same daily cron entry-point as
// runPolicyReviewReminders. Returns the same stats shape so the
// admin endpoint can surface both passes uniformly.
const AUTO_EXPIRE_GRACE_DAYS = 60;
const SYSTEM_USER_ID = -1;

export function runPolicyAutoExpire(): {
  scanned: number;
  flipped: number;
  skipped: number;
  errors: number;
} {
  const sqlite = (db as any).$client;
  const stats = { scanned: 0, flipped: 0, skipped: 0, errors: 0 };

  // Find every approved doc whose next_review_date is at least
  // AUTO_EXPIRE_GRACE_DAYS in the past. Date math is done in SQL so
  // the comparison stays consistent with how the dashboard query
  // computes "overdue" + "due_soon."
  const rows = sqlite
    .prepare(
      `SELECT d.id, d.lab_id, d.title, d.owner_user_id, d.next_review_date
         FROM policy_documents d
        WHERE d.archived_at IS NULL
          AND d.status = 'approved'
          AND d.next_review_date IS NOT NULL
          AND date(d.next_review_date) < date('now', '-' || ? || ' days')
          AND NOT EXISTS (SELECT 1 FROM policy_carried_records c
                           WHERE c.document_id = d.id
                             AND date(c.loaded_at) >= date('now', '-' || ? || ' days'))`
    )
    .all(AUTO_EXPIRE_GRACE_DAYS, AUTO_EXPIRE_GRACE_DAYS) as any[];

  for (const r of rows) {
    stats.scanned += 1;
    try {
      // Idempotent: re-runs cannot pick up this row again because the
      // WHERE clause filters status='approved'. No need for a separate
      // "already flipped" check.
      const result = sqlite
        .prepare(
          `UPDATE policy_documents
              SET status = 'expired',
                  updated_at = datetime('now')
            WHERE id = ?
              AND status = 'approved'`
        )
        .run(r.id);
      if (result.changes !== 1) {
        // Race with a concurrent approval / manual edit. Skip silently.
        stats.skipped += 1;
        continue;
      }
      stats.flipped += 1;
      writeAuditLog(sqlite, {
        labId: r.lab_id,
        documentId: r.id,
        userId: SYSTEM_USER_ID,
        action: "auto_expired",
        details: {
          previous_status: "approved",
          next_review_date: r.next_review_date,
          grace_days: AUTO_EXPIRE_GRACE_DAYS,
          reason: "next_review_date past by more than grace window",
        },
      });
    } catch (err: any) {
      console.error("[policy-auto-expire] flip failed for doc", r.id, err.message);
      stats.errors += 1;
    }
  }
  return stats;
}

// BUG-081 (Michael Q45 = 1, 2026-10-27): the nightly VeritaPolicy job. Review reminders first, then the auto-expire
// sweep above (approved policies more than AUTO_EXPIRE_GRACE_DAYS past next_review_date flip to 'expired', one audit
// row each). The sweep was built 2026-06-02 to run from this entry point but was only reachable from the admin route.
// A reminder failure does not stop the sweep.
export async function runNightlyPolicyJobs(): Promise<{
  reminders: Awaited<ReturnType<typeof runPolicyReviewReminders>> | null;
  expire: ReturnType<typeof runPolicyAutoExpire>;
}> {
  let reminders: Awaited<ReturnType<typeof runPolicyReviewReminders>> | null = null;
  try {
    reminders = await runPolicyReviewReminders();
  } catch (err: any) {
    console.error("[policy-nightly] review reminders failed:", err?.message || err);
  }
  const expire = runPolicyAutoExpire();
  return { reminders, expire };
}
