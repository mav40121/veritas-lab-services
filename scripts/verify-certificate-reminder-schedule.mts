// scripts/verify-certificate-reminder-schedule.mts
//
// Receipt for the VeritaLab certificate reminder schedule (Michael 2026-12-23, option 1; shared/certificateReminderSchedule.ts):
//   1. the default schedule's dates are exactly the ones routes.ts scheduleReminders always wrote (its old code is reproduced
//      here), for every expiration date across two years, so no lab on the default sees a row move;
//   2. Lifepoint's schedule (6 months, 3 months, 60 days, 30 days) on the certificate Johnson forwarded (TN Laboratory License,
//      expires 2027-08-31);
//   3. a sent schedule is read strictly (order, repeats, unknown points, null = default, [] = expiration only);
//   4. planning a certificate's rows: an edit never writes again a notice sent or skipped on that date, a schedule change
//      skips a point whose date has passed instead of sending it late, the expiration notice is never skipped that way, a new
//      certificate keeps the sender's own catch-up rule, and the notice that would go next.
// Run: npx tsx scripts/verify-certificate-reminder-schedule.mts

import {
  cleanReminderPoints, nextNotice, planCertificateRows, plannedReminders, scheduleSummary, storedReminderPoints,
  SKIP_LATER_SENT, SKIP_SCHEDULE_CHANGED, type ReminderRow,
} from "../shared/certificateReminderSchedule";

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}
const LIFEPOINT = ["6month", "3month", "60day", "30day"] as const;

// 1) The old scheduler's dates (routes.ts on main before 2026-12-23), on a UTC server as Railway is.
function oldDates(expirationDate: string) {
  const out: { type: string; date: string }[] = [];
  const exp = new Date(expirationDate);
  for (const r of [{ type: "9month", months: 9 }, { type: "6month", months: 6 }, { type: "3month", months: 3 }, { type: "30day", days: 30 }, { type: "expired" }] as any[]) {
    let d: Date;
    if (r.type === "expired") d = new Date(exp);
    else if (r.months) { d = new Date(exp); d.setUTCMonth(d.getUTCMonth() - r.months); }
    else { d = new Date(exp); d.setUTCDate(d.getUTCDate() - r.days); }
    out.push({ type: r.type, date: d.toISOString().split("T")[0] });
  }
  return out;
}
let mismatches = 0, n = 0;
for (let i = 0; i < 731; i++) {
  const d = new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10);
  n++;
  if (JSON.stringify(plannedReminders(d, null)) !== JSON.stringify(oldDates(d))) mismatches++;
}
check(`1a. the default schedule gives the old dates for all ${n} expiration dates in 2027-2028`, mismatches === 0, `${mismatches} differ`);
check("1b. the old ones include the month-end roll (Aug 31 minus 9 months = Dec 1)", JSON.stringify(plannedReminders("2027-08-31", null)[0]) === JSON.stringify({ type: "9month", date: "2026-12-01" }));
check("1c. no date, no reminders", plannedReminders(null, null).length === 0 && plannedReminders("", ["30day"]).length === 0 && plannedReminders("not a date", null).length === 0);

// 2) Lifepoint, on the TN license Johnson forwarded.
check("2a. TN Laboratory License, expires 2027-08-31, Lifepoint's schedule",
  JSON.stringify(plannedReminders("2027-08-31", [...LIFEPOINT])) === JSON.stringify([
    { type: "6month", date: "2027-03-03" }, { type: "3month", date: "2027-05-31" }, { type: "60day", date: "2027-07-02" },
    { type: "30day", date: "2027-08-01" }, { type: "expired", date: "2027-08-31" },
  ]), JSON.stringify(plannedReminders("2027-08-31", [...LIFEPOINT])));
check("2b. its summary", scheduleSummary([...LIFEPOINT]) === "6 months, 3 months, 60 days and 30 days before, and on the expiration date");
check("2c. the default's summary", scheduleSummary(null) === "9 months, 6 months, 3 months and 30 days before, and on the expiration date");

// 3) Reading a sent schedule.
const c1 = cleanReminderPoints(["30day", "6month", "60day", "3month", "30day"]);
check("3a. any order and repeats come back in schedule order", c1.ok && JSON.stringify(c1.points) === JSON.stringify(LIFEPOINT), JSON.stringify(c1));
const c2 = cleanReminderPoints(["12month"]);
check("3b. an unknown point is refused, not guessed", !c2.ok);
const c3 = cleanReminderPoints("6month");
check("3c. a string isn't a list", !c3.ok);
const c4 = cleanReminderPoints(null), c5 = cleanReminderPoints([]);
check("3d. null is the default; an empty list is the expiration notice only", c4.ok && c4.points === null && c5.ok && JSON.stringify(c5.points) === "[]" && scheduleSummary([]) === "on the expiration date");
check("3e. a stored value that can't be read is the default", storedReminderPoints("{bad") === null && storedReminderPoints('["9month","nope"]') === null && JSON.stringify(storedReminderPoints('["30day","6month"]')) === JSON.stringify(["6month", "30day"]));

// 4) Planning rows. A certificate expiring 2027-01-31; today 2026-12-17 (45 days out).
const TODAY = "2026-12-17", EXP = "2027-01-31";
const row = (type: string, date: string, extra: Partial<ReminderRow> = {}): ReminderRow => ({ id: Math.floor(Math.random() * 1e9), reminder_type: type, scheduled_date: date, is_sent: 0, skipped_at: null, ...extra });
// Under the default, the night's run sent the 3-month notice and skipped 9 and 6 months.
const old = plannedReminders(EXP, null);
const history: ReminderRow[] = old.map((d) => row(d.type, d.date, d.type === "3month" ? { is_sent: 1 } : ["9month", "6month"].includes(d.type) ? { skipped_at: "x" } : {}));
const e1 = planCertificateRows(history, EXP, null, "edit", TODAY);
check("4a. an edit with nothing changed writes nothing and removes nothing", e1.insert.length === 0 && e1.remove.length === 0, JSON.stringify(e1));
check("4b. so the next notice stays the 30-day one, not the 3-month again", nextNotice(history, TODAY)?.stage === "30day" && nextNotice(history, TODAY)?.dueNow === false);
const s1 = planCertificateRows(history, EXP, [...LIFEPOINT], "scheduleChange", TODAY);
const ins60 = s1.insert.find((r) => r.type === "60day");
check("4c. schedule change: the passed 60-day point is written skipped", !!ins60 && ins60.skipReason === SKIP_SCHEDULE_CHANGED && ins60.date === "2026-12-02", JSON.stringify(s1.insert));
check("4d. the 6- and 3-month points on file aren't written again; the waiting 30-day and expiration rows stay",
  !s1.insert.some((r) => r.type === "6month" || r.type === "3month") && s1.remove.length === 0 && s1.keep.map((r) => r.reminder_type).join(",") === "30day,expired", JSON.stringify(s1));
const after1 = [...history, ...s1.insert.map((r) => row(r.type, r.date, r.skipReason ? { skipped_at: "now" } : {}))];
check("4e. after the change nothing is due today: next is the 30-day notice on 2027-01-01", JSON.stringify(nextNotice(after1, TODAY)) === JSON.stringify({ stage: "30day", date: "2027-01-01", dueNow: false }));
// The 9-month point is no longer on Lifepoint's schedule: a waiting one is removed.
const far = plannedReminders("2028-01-31", null).map((d) => row(d.type, d.date));
const s2 = planCertificateRows(far, "2028-01-31", [...LIFEPOINT], "scheduleChange", TODAY);
check("4f. a waiting point the new schedule doesn't have is removed, the new one added", s2.remove.map((r) => r.reminder_type).join(",") === "9month" && s2.insert.map((r) => `${r.type}:${r.skipReason ?? ""}`).join(",") === "60day:", JSON.stringify({ rm: s2.remove.map((r) => r.reminder_type), ins: s2.insert }));
// Expired: a certificate already past its date keeps its expiration notice through a schedule change.
const s3 = planCertificateRows([], "2026-12-01", [...LIFEPOINT], "scheduleChange", TODAY);
check("4g. a schedule change never skips the expiration notice", s3.insert.find((r) => r.type === "expired")?.skipReason === null && s3.insert.filter((r) => r.type !== "expired").every((r) => r.skipReason === SKIP_SCHEDULE_CHANGED));
// A new certificate (edit mode, no history) keeps the sender's catch-up: every passed point waits, the sender sends the newest.
const s4 = planCertificateRows([], EXP, [...LIFEPOINT], "edit", TODAY);
const after4 = s4.insert.map((r) => row(r.type, r.date, r.skipReason ? { skipped_at: "now" } : {}));
check("4h. a new certificate 45 days out: the 60-day notice is the one due (one notice, not three)", nextNotice(after4, TODAY)?.stage === "60day" && nextNotice(after4, TODAY)?.dueNow === true && s4.insert.every((r) => r.skipReason === null));
// Edit mode where a later notice was already sent and an earlier point is new: written skipped, never sent after the later one.
const sentLater = [row("30day", "2027-01-01", { is_sent: 1 })];
const s5 = planCertificateRows(sentLater, EXP, [...LIFEPOINT], "edit", "2027-01-05");
check("4i. a point earlier than a notice already sent is written skipped", s5.insert.filter((r) => r.type !== "expired").every((r) => r.skipReason === SKIP_LATER_SENT) && s5.insert.find((r) => r.type === "expired")?.skipReason === null, JSON.stringify(s5.insert));
// A renewal: the new expiration's points are all new; the old sent rows stay as history.
const s6 = planCertificateRows(history, "2029-01-31", null, "edit", TODAY);
check("4j. a renewal writes the new date's points and removes the old waiting ones", s6.insert.length === 5 && s6.insert.every((r) => r.skipReason === null) && s6.remove.length === 2, JSON.stringify({ ins: s6.insert.length, rm: s6.remove.length }));
// Clearing the date leaves no waiting rows; history stays.
const s7 = planCertificateRows(history, null, null, "edit", TODAY);
check("4k. clearing the date removes the waiting rows and keeps the sent and skipped ones", s7.insert.length === 0 && s7.remove.length === 2);

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
