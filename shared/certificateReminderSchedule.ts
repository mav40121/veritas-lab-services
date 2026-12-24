// VeritaLab certificate reminder schedule (Michael 2026-12-23, option 1: Johnson at Lifepoint asked for the first notice at
// 6 months, then 3 months, 60 days and 30 days, instead of 9 months first).
//
// A certificate's reminders are notice points before its expiration date, plus the expiration notice, which always stays.
// The points come from this fixed list. An organization may choose its own (organizations.cert_reminder_points, a JSON
// list of keys); blank is the default below, the schedule every lab had before, so nothing changes for anyone who
// doesn't choose. The date math is the one routes.ts scheduleReminders always used (JS month arithmetic, so 6 months
// before August 31 is the day the calendar gives, March 3 in a non-leap year), on UTC dates, so rows already stored keep
// matching the dates this works out.

export type ReminderPointKey = "9month" | "6month" | "3month" | "60day" | "30day";
export type ReminderStage = ReminderPointKey | "expired";

export interface ReminderPoint { key: ReminderPointKey; months?: number; days?: number; short: string; label: string }

/** Farthest from expiration first. */
export const REMINDER_POINTS: ReminderPoint[] = [
  { key: "9month", months: 9, short: "9 months", label: "9-Month Reminder" },
  { key: "6month", months: 6, short: "6 months", label: "6-Month Reminder" },
  { key: "3month", months: 3, short: "3 months", label: "3-Month Reminder" },
  { key: "60day", days: 60, short: "60 days", label: "60-Day Reminder" },
  { key: "30day", days: 30, short: "30 days", label: "30-Day Reminder" },
];
export const DEFAULT_REMINDER_POINTS: ReminderPointKey[] = ["9month", "6month", "3month", "30day"];
const KEYS = new Set<string>(REMINDER_POINTS.map((p) => p.key));

/** Sort order for stages sharing a date: farther points first, the expiration notice last. */
export const STAGE_ORDER: Record<ReminderStage, number> = { "9month": 1, "6month": 2, "3month": 3, "60day": 4, "30day": 5, expired: 6 };
export const STAGE_LABEL: Record<ReminderStage, string> = {
  "9month": "9-Month Reminder", "6month": "6-Month Reminder", "3month": "3-Month Reminder", "60day": "60-Day Reminder", "30day": "30-Day Reminder", expired: "Expiration Notice",
};

/**
 * A schedule sent by a person: a list of known point keys (any order, repeats dropped), or null / undefined for the
 * default. Anything else is an error, never a guess. An empty list is allowed: only the expiration notice.
 */
export function cleanReminderPoints(input: unknown): { ok: true; points: ReminderPointKey[] | null } | { ok: false; error: string } {
  if (input === null || input === undefined) return { ok: true, points: null };
  if (!Array.isArray(input)) return { ok: false, error: "points is a list of reminder points, or null for the default schedule." };
  const seen = new Set<string>();
  for (const v of input) {
    if (typeof v !== "string" || !KEYS.has(v)) return { ok: false, error: `Unknown reminder point: ${String(v)}. Choose from ${REMINDER_POINTS.map((p) => p.key).join(", ")}.` };
    seen.add(v);
  }
  return { ok: true, points: REMINDER_POINTS.filter((p) => seen.has(p.key)).map((p) => p.key) };
}

/** A stored value (JSON text) read back; anything unreadable is the default, so a bad row never stops reminders. */
export function storedReminderPoints(raw: unknown): ReminderPointKey[] | null {
  if (raw == null || raw === "") return null;
  try {
    const c = cleanReminderPoints(JSON.parse(String(raw)));
    return c.ok ? c.points : null;
  } catch { return null; }
}

export const effectivePoints = (points: ReminderPointKey[] | null): ReminderPointKey[] => points ?? DEFAULT_REMINDER_POINTS;

/** "6 months, 3 months, 60 days and 30 days before, and on the expiration date". */
export function scheduleSummary(points: ReminderPointKey[] | null): string {
  const list = effectivePoints(points).map((k) => REMINDER_POINTS.find((p) => p.key === k)!.short);
  if (!list.length) return "on the expiration date";
  const joined = list.length === 1 ? list[0] : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
  return `${joined} before, and on the expiration date`;
}

/** The reminder rows a certificate expiring on `expirationDate` (YYYY-MM-DD) gets; none without a valid date. */
export function plannedReminders(expirationDate: string | null | undefined, points: ReminderPointKey[] | null): { type: ReminderStage; date: string }[] {
  const exp = new Date(String(expirationDate || "").slice(0, 10) + "T00:00:00Z");
  if (!expirationDate || isNaN(exp.getTime())) return [];
  const out: { type: ReminderStage; date: string }[] = [];
  for (const key of effectivePoints(points)) {
    const p = REMINDER_POINTS.find((x) => x.key === key)!;
    const d = new Date(exp);
    if (p.months) d.setUTCMonth(d.getUTCMonth() - p.months);
    else if (p.days) d.setUTCDate(d.getUTCDate() - p.days);
    out.push({ type: key, date: d.toISOString().slice(0, 10) });
  }
  out.push({ type: "expired", date: exp.toISOString().slice(0, 10) });
  return out;
}

// ── Planning a certificate's rows (server/certificateReminderSchedule.ts writes them; pure, so the dry run and the write agree) ──

export type RescheduleMode = "edit" | "scheduleChange";

export const SKIP_SCHEDULE_CHANGED = "its date had passed when the organization's reminder schedule changed";
export const SKIP_LATER_SENT = "a later notice was already sent";

export interface ReminderRow { id?: number; reminder_type: string; scheduled_date: string; is_sent: number; skipped_at: string | null }

export const reminderKey = (type: string, date: string) => `${type}|${String(date).slice(0, 10)}`;

/** What one certificate's rows become: pure, so the dry run and the write agree. */
export function planCertificateRows(existing: ReminderRow[], expirationDate: string | null | undefined, points: ReminderPointKey[] | null, mode: RescheduleMode, today: string) {
  const desired = plannedReminders(expirationDate, points);
  const desiredKeys = new Set(desired.map((d) => reminderKey(d.type, d.date)));
  const history = existing.filter((r) => Number(r.is_sent) === 1 || r.skipped_at != null);
  const historyKeys = new Set(history.map((r) => reminderKey(r.reminder_type, r.scheduled_date)));
  const pending = existing.filter((r) => Number(r.is_sent) !== 1 && r.skipped_at == null);
  const keep = pending.filter((r) => desiredKeys.has(reminderKey(r.reminder_type, r.scheduled_date)));
  const remove = pending.filter((r) => !desiredKeys.has(reminderKey(r.reminder_type, r.scheduled_date)));
  const keptKeys = new Set(keep.map((r) => reminderKey(r.reminder_type, r.scheduled_date)));
  const latestSent = history.filter((r) => Number(r.is_sent) === 1).map((r) => String(r.scheduled_date).slice(0, 10)).sort().pop() ?? null;
  const insert: { type: ReminderStage; date: string; skipReason: string | null }[] = [];
  for (const d of desired) {
    const k = reminderKey(d.type, d.date);
    if (historyKeys.has(k) || keptKeys.has(k)) continue;
    let skipReason: string | null = null;
    if (d.date < today && d.type !== "expired") {
      if (mode === "scheduleChange") skipReason = SKIP_SCHEDULE_CHANGED;
      else if (latestSent && latestSent >= d.date) skipReason = SKIP_LATER_SENT;
    }
    insert.push({ type: d.type, date: d.date, skipReason });
  }
  return { keep, remove, insert };
}

/** The notice the nightly run would send next for these rows: the newest one due (the sender's rule), else the next one waiting. */
export function nextNotice(rows: ReminderRow[], today: string): { stage: string; date: string; dueNow: boolean } | null {
  const waiting = rows.filter((r) => Number(r.is_sent) !== 1 && r.skipped_at == null)
    .sort((a, b) => (a.scheduled_date === b.scheduled_date ? (STAGE_ORDER[a.reminder_type as ReminderStage] ?? 0) - (STAGE_ORDER[b.reminder_type as ReminderStage] ?? 0) : a.scheduled_date < b.scheduled_date ? -1 : 1));
  const due = waiting.filter((r) => String(r.scheduled_date).slice(0, 10) <= today);
  if (due.length) { const r = due[due.length - 1]; return { stage: r.reminder_type, date: String(r.scheduled_date).slice(0, 10), dueNow: true }; }
  const r = waiting[0];
  return r ? { stage: r.reminder_type, date: String(r.scheduled_date).slice(0, 10), dueNow: false } : null;
}

