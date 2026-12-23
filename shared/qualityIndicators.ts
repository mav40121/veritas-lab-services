// shared/qualityIndicators.ts
//
// The VeritaQA rules the server, the screens and the reports share (B15): how a value reads against a target, what an
// organization's indicator is made of, and how a month, a quarter or a year adds up. Pure: no database, no dates from the
// clock. scripts/verify-quality-indicators.mts is the receipt.
//
// Targets are the laboratory's or the organization's own. Nothing here supplies one.

/** A lab's own indicator against its own thresholds (the VeritaQA dashboard's rule, moved here unchanged). */
export function indicatorStatus(
  value: number | null | undefined,
  m: { direction?: string | null; benchmark_green?: number | null; benchmark_yellow?: number | null },
): "green" | "yellow" | "red" | null {
  if (value == null) return null;
  if (m.benchmark_green == null && m.benchmark_yellow == null) return null;
  if (m.direction === "lower_is_better") {
    if (m.benchmark_green != null && value <= m.benchmark_green) return "green";
    if (m.benchmark_yellow != null && value <= m.benchmark_yellow) return "yellow";
    return "red";
  }
  if (m.benchmark_green != null && value >= m.benchmark_green) return "green";
  if (m.benchmark_yellow != null && value >= m.benchmark_yellow) return "yellow";
  return "red";
}

// ── An organization's indicator ─────────────────────────────────────────────

export const ORG_INDICATOR_KINDS = ["percent", "per_1000", "ratio", "count"] as const;
export type OrgIndicatorKind = (typeof ORG_INDICATOR_KINDS)[number];
export const ORG_KIND_LABEL: Record<OrgIndicatorKind, string> = {
  percent: "Percent (numerator / denominator)",
  per_1000: "Rate per 1,000",
  ratio: "Average or ratio (numerator / denominator)",
  count: "Count",
};
export const ORG_FREQUENCIES = ["monthly", "quarterly", "yearly"] as const;
export type OrgFrequency = (typeof ORG_FREQUENCIES)[number];
export const ORG_FREQUENCY_LABEL: Record<OrgFrequency, string> = { monthly: "Monthly", quarterly: "Quarterly", yearly: "Yearly" };
export const DIRECTIONS = ["lower_is_better", "higher_is_better"] as const;
export type Direction = (typeof DIRECTIONS)[number];

/** One version of an organization's indicator. effective_from is a month, YYYY-MM. */
export interface OrgIndicatorVersion {
  version: number;
  effective_from: string;
  name: string;
  definition: string | null;
  numerator_text: string | null;
  denominator_text: string | null;
  kind: OrgIndicatorKind;
  unit: string | null;
  target: number | null;
  /** The yellow (watch) band: past the target but not past this reads Watch. Null: no band, a miss is a miss. */
  target_yellow?: number | null;
  direction: Direction;
  frequency: OrgFrequency;
  department: string;
  /**
   * Laboratories may enter the value itself (the percent, the rate or the ratio) instead of the numerator and denominator, for an
   * LIS that gives no counts (Lifepoint, Johnson 2026-12-23). 1 or true allows it; a count never takes it (its one number is the
   * value already). Stored as entered and marked; nothing is worked back into counts.
   */
  direct_entry?: boolean | number | null;
}

/** Whether this version lets a laboratory enter the value itself. */
export const directEntryAllowed = (v: Pick<OrgIndicatorVersion, "kind" | "direct_entry"> | null | undefined): boolean =>
  !!v && v.kind !== "count" && (v.direct_entry === true || Number(v.direct_entry) === 1);

/** The highest value an entered value may take: a percent can't pass 100. */
export function directValueProblem(kind: OrgIndicatorKind, value: number | null): string | null {
  if (value == null || !Number.isFinite(value)) return kind === "percent" ? "Enter the percent, 0 to 100." : "Enter the value, 0 or more.";
  if (value < 0) return kind === "percent" ? "Enter the percent, 0 to 100." : "Enter the value, 0 or more.";
  if (kind === "percent" && value > 100) return "A percent can't be more than 100.";
  return null;
}

export const monthKey = (year: number, month: number) => `${year}-${String(month).padStart(2, "0")}`;

/** The version in force for a month: the newest one that had started by then, else the first. */
export function versionForMonth<V extends { version: number; effective_from: string }>(versions: V[], ym: string): V | null {
  const sorted = [...versions].sort((a, b) => a.version - b.version);
  let found: V | null = null;
  for (const v of sorted) if (v.effective_from <= ym) found = v;
  return found ?? sorted[0] ?? null;
}

/** The months an indicator takes a number in. A quarter's number goes on its last month, a year's on December. */
export function entryMonths(frequency: OrgFrequency): number[] {
  if (frequency === "quarterly") return [3, 6, 9, 12];
  if (frequency === "yearly") return [12];
  return [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
}

export const orgUnit = (kind: OrgIndicatorKind, unit?: string | null): string =>
  kind === "percent" ? "%" : kind === "per_1000" ? "per 1,000" : (unit || "");

/** The value a numerator and denominator make. Null when they can't (no denominator). */
export function orgValue(kind: OrgIndicatorKind, numerator: number | null | undefined, denominator: number | null | undefined): number | null {
  if (numerator == null || !Number.isFinite(numerator)) return null;
  if (kind === "count") return numerator;
  if (denominator == null || !Number.isFinite(denominator) || denominator <= 0) return null;
  const r = numerator / denominator;
  return kind === "percent" ? r * 100 : kind === "per_1000" ? r * 1000 : r;
}

export function targetMet(value: number | null, target: number | null | undefined, direction: string | null | undefined): boolean | null {
  if (value == null || target == null) return null;
  return direction === "higher_is_better" ? value >= target : value <= target;
}

/**
 * Green within the target; yellow (Watch) past the target but within the yellow band; red past both. Null when there is no value
 * or no target. A yellow band on the wrong side of the target is ignored.
 */
export function bandOf(value: number | null, target: number | null | undefined, yellow: number | null | undefined, direction: string | null | undefined): "green" | "yellow" | "red" | null {
  const met = targetMet(value, target, direction);
  if (met == null) return null;
  if (met) return "green";
  if (yellow == null || value == null) return "red";
  return (direction === "higher_is_better" ? value >= yellow : value <= yellow) ? "yellow" : "red";
}

/** A yellow band given with a target must sit past it: above it when lower is better, below it when higher is better. */
export function yellowProblem(target: number | null, yellow: number | null, direction: string): string | null {
  if (yellow == null) return null;
  if (target == null) return "Set the target before the yellow band.";
  if (direction === "higher_is_better" ? yellow >= target : yellow <= target) return direction === "higher_is_better" ? "The yellow band must be below the target (higher is better)." : "The yellow band must be above the target (lower is better).";
  return null;
}

export function targetText(target: number | null | undefined, direction: string | null | undefined, unit: string | null | undefined): string {
  if (target == null) return "Not set";
  const u = unit ? (unit === "%" ? "%" : ` ${unit}`) : "";
  return `${direction === "higher_is_better" ? "At least" : "At most"} ${trimNumber(target)}${u}`;
}

/** The target's words, with the yellow band when there is one: "At most 1%, Watch to 3%". */
export function bandTargetText(target: number | null | undefined, yellow: number | null | undefined, direction: string | null | undefined, unit: string | null | undefined): string {
  const t = targetText(target, direction, unit);
  if (target == null || yellow == null) return t;
  const u = unit ? (unit === "%" ? "%" : ` ${unit}`) : "";
  return `${t}, Watch to ${trimNumber(yellow)}${u}`;
}

/** Up to 2 decimals, trailing zeros dropped; 12.5, 3, 0.25. */
export function trimNumber(n: number): string {
  return String(Math.round((n + Number.EPSILON) * 100) / 100);
}

export function valueText(value: number | null | undefined, unit: string | null | undefined): string {
  if (value == null) return "";
  const u = unit ? (unit === "%" ? "%" : ` ${unit}`) : "";
  return `${trimNumber(value)}${u}`;
}

// ── Periods ────────────────────────────────────────────────────────────────

export const PERIOD_KINDS = ["month", "quarter", "ytd", "year"] as const;
export type PeriodKind = (typeof PERIOD_KINDS)[number];
export const PERIOD_LABEL: Record<PeriodKind, string> = { month: "Month", quarter: "Quarter", ytd: "Year to date", year: "Year" };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export interface Period { kind: PeriodKind; year: number; months: number[]; from: string; to: string; label: string; fileTag: string }

/** A period from a request's values, or the reason it isn't one. */
export function parsePeriod(q: { period?: unknown; year?: unknown; month?: unknown; quarter?: unknown }, kinds: readonly PeriodKind[] = PERIOD_KINDS): { period: Period } | { error: string } {
  const kind = String(q.period ?? "") as PeriodKind;
  if (!kinds.includes(kind)) return { error: `period must be one of: ${kinds.join(", ")}.` };
  const year = Number(q.year);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return { error: "year must be a year, for example 2026." };
  const make = (months: number[], label: string, fileTag: string): { period: Period } => ({
    period: { kind, year, months, from: monthKey(year, months[0]), to: monthKey(year, months[months.length - 1]), label, fileTag },
  });
  if (kind === "year") return make([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], `Year ${year}`, `${year}`);
  if (kind === "quarter") {
    const quarter = Number(q.quarter);
    if (!Number.isInteger(quarter) || quarter < 1 || quarter > 4) return { error: "quarter must be 1 to 4." };
    const first = (quarter - 1) * 3 + 1;
    return make([first, first + 1, first + 2], `Quarter ${quarter}, ${year}`, `${year}_Q${quarter}`);
  }
  const month = Number(q.month);
  if (!Number.isInteger(month) || month < 1 || month > 12) return { error: "month must be 1 to 12." };
  if (kind === "month") return make([month], `${MONTHS[month - 1]} ${year}`, monthKey(year, month));
  return make(Array.from({ length: month }, (_, i) => i + 1), `Year to date, January to ${MONTHS[month - 1]} ${year}`, `${year}_YTD_${String(month).padStart(2, "0")}`);
}

/** How many entries a period holds for a frequency. */
export function expectedEntries(frequency: OrgFrequency, months: number[]): number {
  const due = new Set(entryMonths(frequency));
  return months.filter((m) => due.has(m)).length;
}

// ── Adding a period up, from numerators and denominators only ──────────────────────

/** One entry of an organization's indicator, with the kind and target in force when it was entered. */
export interface OrgEntry {
  month: number;
  numerator: number | null;
  denominator: number | null;
  kind: OrgIndicatorKind | null;
  unit: string | null;
  target: number | null;
  direction: string | null;
  target_yellow?: number | null;
  /** "direct": the laboratory entered the value itself (value), with no numerator or denominator. Absent or "counts": counted. */
  mode?: "counts" | "direct" | null;
  value?: number | null;
}

const isDirect = (e: OrgEntry) => e.mode === "direct";
/** An entry's own value: the one entered, or the one its numerator and denominator make. */
export const entryValue = (e: OrgEntry): number | null => (isDirect(e) ? (e.value != null && Number.isFinite(e.value) ? e.value : null) : e.kind ? orgValue(e.kind, e.numerator, e.denominator) : null);

export interface PeriodResult {
  /** "no_entry": nothing was entered, so there is no value, and it counts as neither met nor missed. */
  state: "entered" | "no_entry";
  entered: number;
  expected: number;
  value: number | null;
  numerator: number | null;
  denominator: number | null;
  kind: OrgIndicatorKind | null;
  unit: string | null;
  target: number | null;
  direction: string | null;
  met: boolean | null;
  /** green within the target, yellow (Watch) within the organization's yellow band, red past both; null when not judged. */
  band?: "green" | "yellow" | "red" | null;
  target_yellow?: number | null;
  /** Why there is no value or no met or missed, in words. */
  note: string | null;
  /** "sum": numerators and denominators added (or one entry's counts). "average": at least one entry was the value itself. */
  basis?: "sum" | "average";
  /** How many of the entries were the value itself. */
  direct?: number;
  /** How the value was arrived at when it isn't a plain sum, in words. */
  basis_note?: string | null;
}

export const TARGET_CHANGED = "The target changed during the period.";

/**
 * A laboratory's number for a period: the sum of numerators over the sum of denominators, never an average of percents. When any
 * month was entered as the value itself (an indicator that allows it), there are no counts to add, so the period's value is the
 * average of its months' values, and basis_note says so; months entered as counts count with the value their counts make.
 */
export function rollPeriod(entries: OrgEntry[], expected: number): PeriodResult {
  const got = entries.filter((e) => e.kind != null && (isDirect(e) ? entryValue(e) != null : e.numerator != null && (e.kind === "count" || e.denominator != null)));
  const empty: PeriodResult = { state: "no_entry", entered: 0, expected, value: null, numerator: null, denominator: null, kind: null, unit: null, target: null, direction: null, met: null, note: null, basis: "sum", direct: 0, basis_note: null };
  if (!got.length) return empty;
  const kinds = new Set(got.map((e) => `${e.kind}|${e.unit ?? ""}`));
  if (kinds.size > 1) return { ...empty, state: "entered", entered: got.length, note: "The kind of indicator changed during the period, so its months aren't added together." };
  const kind = got[0].kind as OrgIndicatorKind;
  const direct = got.filter(isDirect).length;
  let value: number | null, numerator: number | null, denominator: number | null, basis_note: string | null = null;
  if (direct > 0) {
    const vals = got.map(entryValue) as number[];
    value = vals.reduce((s, x) => s + x, 0) / vals.length;
    numerator = null; denominator = null;
    basis_note = got.length === 1 ? "Entered as the value itself."
      : `Average of ${got.length} months' values, not a total: ${direct} entered as the value itself${got.length - direct ? `, ${got.length - direct} as counts` : ""}.`;
  } else {
    numerator = got.reduce((s, e) => s + (e.numerator as number), 0);
    denominator = kind === "count" ? null : got.reduce((s, e) => s + (e.denominator as number), 0);
    value = orgValue(kind, numerator, denominator);
  }
  const targets = new Set(got.map((e) => `${e.target ?? ""}|${e.direction ?? ""}|${e.target_yellow ?? ""}`));
  const base = { state: "entered" as const, entered: got.length, expected, value, numerator, denominator, kind, unit: got[0].unit, basis: (direct > 0 ? "average" : "sum") as "sum" | "average", direct, basis_note };
  if (targets.size > 1) return { ...base, target: null, direction: null, met: null, note: TARGET_CHANGED };
  const { target, direction } = got[0];
  if (target == null) return { ...base, target: null, direction, met: null, note: "No target set." };
  if (kind === "count" && got.length > 1) return { ...base, target, direction, met: null, note: "The target is for one entry; this is the total of several." };
  const target_yellow = got[0].target_yellow ?? null;
  return { ...base, target, direction, target_yellow, met: targetMet(value, target, direction), band: bandOf(value, target, target_yellow, direction), note: null };
}

export interface TotalResult {
  shown: boolean; reason: string | null; labs_counted: number; value: number | null; numerator: number | null; denominator: number | null; unit: string | null;
  /** "sum" when every laboratory's period is counts; "average" when any laboratory entered the value itself. */
  basis?: "sum" | "average";
  /** For an average: how it was made, in words. */
  note?: string | null;
}

/**
 * Across laboratories: sums only, and only when every laboratory counted entered the same kind of indicator. When any laboratory
 * entered the value itself, there is nothing to add, so the total is the average of the laboratories' values and says so; it is
 * never mixed in silently.
 */
export function totalAcross(rows: PeriodResult[]): TotalResult {
  const none: TotalResult = { shown: false, reason: null, labs_counted: 0, value: null, numerator: null, denominator: null, unit: null, basis: "sum", note: null };
  const entered = rows.filter((r) => r.state === "entered");
  if (!entered.length) return { ...none, reason: "No entries in this period." };
  if (entered.some((r) => r.kind == null)) return { ...none, labs_counted: entered.length, reason: "Not totaled: the kind of indicator changed during the period in at least one laboratory." };
  if (new Set(entered.map((r) => `${r.kind}|${r.unit ?? ""}`)).size > 1) return { ...none, labs_counted: entered.length, reason: "Not totaled: the laboratories entered different kinds of indicator." };
  const kind = entered[0].kind as OrgIndicatorKind;
  const averaged = entered.filter((r) => r.basis === "average");
  if (averaged.length) {
    const withValue = entered.filter((r) => r.value != null);
    if (!withValue.length) return { ...none, labs_counted: entered.length, reason: "Not totaled: no laboratory's value could be worked out." };
    const value = withValue.reduce((s, r) => s + (r.value as number), 0) / withValue.length;
    const counted = withValue.length - averaged.filter((r) => r.value != null).length;
    const note = `Average of ${withValue.length} ${withValue.length === 1 ? "laboratory's value" : "laboratories' values"}, not a total: ${averaged.length} entered the value itself, ${counted} entered counts.`;
    return { shown: true, reason: null, labs_counted: entered.length, value, numerator: null, denominator: null, unit: entered[0].unit, basis: "average", note };
  }
  const numerator = entered.reduce((s, r) => s + (r.numerator as number), 0);
  const denominator = kind === "count" ? null : entered.reduce((s, r) => s + (r.denominator as number), 0);
  return { shown: true, reason: null, labs_counted: entered.length, value: orgValue(kind, numerator, denominator), numerator, denominator, unit: entered[0].unit, basis: "sum", note: null };
}

/** The words a report prints for met, missed and neither. */
export const metText = (met: boolean | null, state: "entered" | "no_entry"): string => (state === "no_entry" ? "No entry" : met === true ? "Met" : met === false ? "Missed" : "Not judged");

/** The words for a period that may carry a yellow band: Watch when past the target but within it. */
export const bandText = (r: { met: boolean | null; band?: "green" | "yellow" | "red" | null; state: "entered" | "no_entry" }): string =>
  r.state === "no_entry" ? "No entry" : r.band === "yellow" ? "Watch" : metText(r.met, r.state);

export const ACCOUNT_WIDE_LABEL = "Account-wide, not assigned to a laboratory";
