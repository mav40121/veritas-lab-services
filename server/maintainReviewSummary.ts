// server/maintainReviewSummary.ts
//
// The monthly maintenance review as one summary (B29, 2026-12-07). For a laboratory and a month, built once from the review itself
// (server/maintainRecordReview.ts monthReviewItems) and used three ways: the review page, the email's body (the totals), and the PDF
// attached to that email (server/maintainReviewSummaryPdf.ts). For each instrument, temperature or humidity unit and stain log: the
// maintenance done by type, schedules missed or past due, failed checklist steps and whether each has its corrective action, readings out
// of range and whether each has its action, vendor PMs still waiting on a report or the vendor's signature, and whether that item's review
// is signed. A short top section totals them.
//
// No patient information and no staff names: instrument and unit names, counts, dates and step text only. The one name is the typed
// signature on a signed review, as the review shows it. What anyone typed as a corrective action is not repeated; the summary says
// whether there is one.
import { monthReviewItems, type ItemFacts } from "./maintainRecordReview";
import { labLocalDate } from "./dateLocal";
import { EQUIP_EVENT_LABEL } from "../shared/equipmentPm";

type Sqlite = any;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthLabel = (period: string) => `${MONTHS[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;

/** What each kind of entry reads as in the summary. */
export const DONE_LABEL: Record<string, string> = { ...EQUIP_EVENT_LABEL, reading: "Readings", manual_stain: "Manual stains", stain_log_entry: "Stain log entries" };

export interface SummaryItem extends Omit<ItemFacts, "done"> {
  key: string;
  type: string;
  id: number;
  name: string;
  kind: string;
  location: string | null;
  retired: boolean;
  done: { label: string; count: number }[];
  /** Things in this item's month that still need someone's attention (see `attention` below). */
  attention: number;
  signed: { by: string; as: string; on: string } | null;
  added_after_review: number;
  /** The item as the page and the PDF print it, line by line. */
  lines: SummaryLine[];
}

export interface SummaryLine { label: string; value: string; open: boolean }

export interface SummaryTotals {
  records: number;
  signed: number;
  not_signed: number;
  entries: number;
  missed_schedules: number;
  missed_days: number;
  overdue: number;
  short_days: number;
  failed_steps: number;
  failed_steps_without_action: number;
  out_of_range: number;
  out_of_range_without_action: number;
  vendor_waiting_report: number;
  vendor_waiting_signature: number;
  stain_problems: number;
  /** The open items: everything above that still needs attention, not counting records waiting for a signature. */
  attention: number;
}

export interface ReviewSummary {
  month: string;
  month_label: string;
  lab: { name: string; clia: string | null };
  made: string;
  totals: SummaryTotals;
  /** The top section as the page, the email and the PDF print it. */
  total_lines: SummaryLine[];
  headline: string;
  items: SummaryItem[];
  /** Every record is signed and nothing happened that a reviewer would need to look at: the email says so in one line. */
  quiet: boolean;
}

const kindOf = (i: any) => (i.type === "equipment" ? "Instrument" : i.type === "temp_unit" ? (i.summary?.unit_type === "humidity" ? "Humidity log" : "Temperature log") : "Stain log");

/**
 * Needs attention: a schedule with days missed, one past due, a unit short of readings, a failed step or reading with no corrective
 * action, a vendor PM waiting, a stain log problem. A failed step or reading that has its action is shown, as the review shows it, but
 * is already handled.
 */
function attentionOf(f: ItemFacts): number {
  return f.missed.length + f.overdue.length + (f.short_days.length ? 1 : 0) + f.failed_steps.filter((s) => !s.has_action).length
    + f.out_of_range.filter((r) => !r.has_action).length + f.vendor_waiting.length + f.stain_problems.length;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const shortDay = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
const dayList = (days: string[]) => days.map(shortDay).join(", ");
const unitOf = (scale: string | null | undefined) => (scale === "RH" || scale === "%" ? "% RH" : scale ? `°${scale}` : "");
const actionWord = (has: boolean) => (has ? "corrective action recorded" : "no corrective action recorded");

/** One item, line by line: the review, what was done, and each thing missed, failed, out of range or waiting. */
function itemLines(i: Omit<SummaryItem, "lines" | "attention">): SummaryLine[] {
  const lines: SummaryLine[] = [
    { label: "Review", value: i.signed ? `Signed ${i.signed.on} by ${i.signed.by}, ${i.signed.as}` : "Not signed", open: !i.signed },
    { label: "Done this month", value: i.done.length ? i.done.map((d) => `${d.label} ${d.count}`).join("; ") : "Nothing recorded", open: false },
  ];
  if (i.range && (i.range.min !== null || i.range.max !== null)) {
    lines.push({ label: "Acceptable range", value: `${i.range.min ?? "no minimum"} to ${i.range.max ?? "no maximum"} ${unitOf(i.range.scale)}`.trim(), open: false });
  }
  for (const m of i.missed) lines.push({ label: "Days missed", value: `${m.schedule}: ${plural(m.days.length, "day")} with no record: ${dayList(m.days)}`, open: true });
  for (const o of i.overdue) lines.push({ label: "Past due", value: `${o.schedule} was due ${o.due} and is not recorded as done`, open: true });
  if (i.short_days.length) lines.push({ label: "Days short of readings", value: `${i.short_days.length}: ${dayList(i.short_days)}`, open: true });
  for (const s of i.failed_steps) lines.push({ label: "Failed step", value: `${s.day}, ${s.schedule}: ${s.step}; ${actionWord(s.has_action)}`, open: !s.has_action });
  for (const r of i.out_of_range) lines.push({ label: "Out of range", value: `${r.day}${r.time ? ` ${r.time}` : ""}: ${`${r.value} ${unitOf(i.range?.scale)}`.trim()}; ${actionWord(r.has_action)}`, open: !r.has_action });
  for (const v of i.vendor_waiting) lines.push({ label: "Vendor PM waiting", value: `${v.day}: for ${[v.report ? "the vendor report" : "", v.signature ? "the vendor's signature" : ""].filter(Boolean).join(" and ")}`, open: true });
  for (const p of i.stain_problems) lines.push({ label: "Stain log", value: p, open: true });
  if (i.added_after_review) lines.push({ label: "After signing", value: `${i.added_after_review} added after this review was signed`, open: true });
  return lines;
}

/** The summary of one laboratory's month. Call it inside the lab's clock (withLabClock) so "today" and signed days are the lab's own. */
export function reviewSummary(sqlite: Sqlite, labId: number, month: string, items: any[] = monthReviewItems(sqlite, labId, month)): ReviewSummary {
  const lab = sqlite.prepare("SELECT lab_name, clia_number FROM labs WHERE id = ?").get(labId) as any;
  const out: SummaryItem[] = items.map((i) => {
    const f: ItemFacts = i.facts;
    const base = {
      key: i.key, type: i.type, id: i.id, name: i.name, kind: kindOf(i), location: i.detail ?? null, retired: !!i.retired,
      ...f,
      done: f.done.map((d) => ({ label: DONE_LABEL[d.type] || d.type, count: d.count })),
      signed: i.review ? { by: i.review.typed_signature, as: i.review.capacity_label, on: labLocalDate(i.review.signed_at) } : null,
      added_after_review: i.entries_after_review || 0,
    };
    return { ...base, attention: attentionOf(f), lines: itemLines(base) };
  });
  const sum = (fn: (i: SummaryItem) => number) => out.reduce((n, i) => n + fn(i), 0);
  const totals: SummaryTotals = {
    records: out.length,
    signed: out.filter((i) => i.signed).length,
    not_signed: out.filter((i) => !i.signed).length,
    entries: sum((i) => i.done.reduce((n, d) => n + d.count, 0)),
    missed_schedules: sum((i) => i.missed.length),
    missed_days: sum((i) => i.missed.reduce((n, m) => n + m.days.length, 0)),
    overdue: sum((i) => i.overdue.length),
    short_days: sum((i) => i.short_days.length),
    failed_steps: sum((i) => i.failed_steps.length),
    failed_steps_without_action: sum((i) => i.failed_steps.filter((s) => !s.has_action).length),
    out_of_range: sum((i) => i.out_of_range.length),
    out_of_range_without_action: sum((i) => i.out_of_range.filter((r) => !r.has_action).length),
    vendor_waiting_report: sum((i) => i.vendor_waiting.filter((v) => v.report).length),
    vendor_waiting_signature: sum((i) => i.vendor_waiting.filter((v) => v.signature).length),
    stain_problems: sum((i) => i.stain_problems.length),
    attention: sum((i) => i.attention),
  };
  const quiet = totals.not_signed === 0 && totals.attention === 0 && totals.failed_steps === 0 && totals.out_of_range === 0;
  const s = {
    month, month_label: monthLabel(month),
    lab: { name: lab?.lab_name || "Laboratory", clia: lab?.clia_number || null },
    made: labLocalDate(new Date().toISOString()),
    totals, total_lines: totalsLines(totals), headline: "", items: out, quiet,
  };
  s.headline = summaryHeadline(s);
  return s;
}

/** The top section as label and value lines, the same on the page, in the email and in the PDF. */
export function totalsLines(t: SummaryTotals): SummaryLine[] {
  const withAction = (n: number, without: number) => (n ? `${n}${without ? `, ${without} without a corrective action` : ", each with its corrective action"}` : "0");
  return [
    { label: "Records signed", value: `${t.signed} of ${t.records}`, open: t.not_signed > 0 },
    { label: "Maintenance and log entries recorded", value: String(t.entries), open: false },
    { label: "Schedules with days missed", value: t.missed_schedules ? `${t.missed_schedules} (${plural(t.missed_days, "day")} with no record)` : "0", open: t.missed_schedules > 0 },
    { label: "Schedules past due", value: String(t.overdue), open: t.overdue > 0 },
    { label: "Temperature or humidity days short of readings", value: String(t.short_days), open: t.short_days > 0 },
    { label: "Failed checklist steps", value: withAction(t.failed_steps, t.failed_steps_without_action), open: t.failed_steps_without_action > 0 },
    { label: "Readings out of range", value: withAction(t.out_of_range, t.out_of_range_without_action), open: t.out_of_range_without_action > 0 },
    { label: "Vendor PMs waiting for the vendor report", value: String(t.vendor_waiting_report), open: t.vendor_waiting_report > 0 },
    { label: "Vendor PMs waiting for the vendor's signature", value: String(t.vendor_waiting_signature), open: t.vendor_waiting_signature > 0 },
    { label: "Stain log problems", value: String(t.stain_problems), open: t.stain_problems > 0 },
  ];
}

/** The headline: how many records are waiting for a signature and how many open items there are. */
export function summaryHeadline(s: Pick<ReviewSummary, "totals" | "month_label" | "quiet">): string {
  const t = s.totals;
  if (!t.records) return `There is nothing to review for ${s.month_label}: no instrument, temperature or stain log records.`;
  if (s.quiet) return `Every record in the ${s.month_label} review is signed, and nothing in it needs attention.`;
  const signed = t.not_signed ? `${t.not_signed} of ${plural(t.records, "record")} ${t.not_signed === 1 ? "is" : "are"} not signed` : t.records === 1 ? "The 1 record is signed" : `All ${t.records} records are signed`;
  const open = t.attention ? `${plural(t.attention, "open item")} to look at` : "no open items";
  return `${signed}, with ${open}.`;
}
