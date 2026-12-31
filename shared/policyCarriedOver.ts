// shared/policyCarriedOver.ts
//
// Documents carried over into VeritaDC from a lab's prior system (Step E of Heywood's move out of MediaLab, 2026-11-06).
// The pure rules, shared by the server route (server/veritadcBulkLoad.ts), the load script (scripts/veritadc-bulk-load.mts)
// and the screens: what a carried-over record must hold, how a raw file-name title is cleaned, and how review reminders
// treat a document that arrived already past due. Receipt: scripts/verify-veritadc-carried-over.mts.

import { cleanDocNumber, UNSTATED_VERSION_LABEL, UNSTATED_VERSION_LABEL_CARRIED } from "./policyVersion";

/**
 * The words the record shows wherever carried-over history appears. Never implies anyone signed in VeritaAssure. A PolicyStat
 * document has no separate face page: its approvals are the Approval Signatures table printed in the document itself.
 * hidePriorName is the lab's organization setting (organizations.hide_prior_system_name, server/priorSystemName.ts); it changes
 * the words only for a PolicyStat record, so a MediaLab record reads the same in every lab.
 */
export function carriedOverNotice(sourceSystem: string, signaturesInDocument = false, hidePriorName = false): string {
  if (hidesPriorSystemName(sourceSystem, hidePriorName)) {
    if (signaturesInDocument) {
      return `History carried over from the prior system, with its original dates. The people in the document's own Approval Signatures table approved it in the prior system, not in VeritaAssure®.`;
    }
    return `History carried over from the prior system, with its original dates. The people on the signature face page approved and reviewed this document in the prior system, not in VeritaAssure®.`;
  }
  if (signaturesInDocument) {
    return `History carried over from the prior system (${sourceSystem}), with its original dates. The people in the document's own Approval Signatures table approved it in ${sourceSystem}, not in VeritaAssure®.`;
  }
  return `History carried over from the prior system (${sourceSystem}), with its original dates. The people on the signature face page approved and reviewed this document in ${sourceSystem}, not in VeritaAssure®.`;
}

// ── PolicyStat (Michael 2026-12-28, option 1, Southern TN - Lawrenceburg) ──
// A PolicyStat export is a folder per area holding one PDF per document. Each PDF carries its PolicyStat ID, its dates as
// month and year only (Effective 05/2024) and, at its end, an Approval Signatures table; there is no version number and no
// separate face page. So a PolicyStat document goes in with no version (never "1.0"), the PDF itself is its signature
// record, and each date is stored as the 1st of its month and shown with MONTH_ONLY words. A MediaLab load never sets
// sourceKind, so it is unchanged.
export const POLICYSTAT_SOURCE = "PolicyStat";
export type CarriedSourceKind = "medialab" | "policystat";

// ── The prior system's name, per organization (Michael 2026-12-30, for Lifepoint Health) ──
// An organization can choose that its labs read "the prior system" wherever a PolicyStat record would name PolicyStat
// (organizations.hide_prior_system_name; NULL is today's wording, server/priorSystemName.ts). Only a PolicyStat record
// changes, and only in the words shown: source_system stays "PolicyStat" in the database and every loaded file is untouched.
// A MediaLab record, and every lab of any other organization or of none, reads exactly as before.
export const PRIOR_SYSTEM_WORDS = "the prior system";

/** A record whose prior system is PolicyStat (stored "PolicyStat"; case and outer spaces aside). */
export const isPolicyStatSource = (sourceSystem: string | null | undefined): boolean =>
  String(sourceSystem ?? "").trim().toLowerCase() === POLICYSTAT_SOURCE.toLowerCase();

/** True when this record's prior system name is replaced: a PolicyStat record in a lab whose organization chose so. */
export const hidesPriorSystemName = (sourceSystem: string | null | undefined, hidePriorName: boolean | null | undefined): boolean =>
  !!hidePriorName && isPolicyStatSource(sourceSystem);

/** The prior system's name as a reader sees it: "the prior system" when hidden, else the stored name. */
export const shownPriorSystem = (sourceSystem: string, hidePriorName?: boolean | null): string =>
  hidesPriorSystemName(sourceSystem, hidePriorName) ? PRIOR_SYSTEM_WORDS : sourceSystem;

/** The change summary the PolicyStat load stores on its version (server/veritadcBulkLoad.ts), as stored. */
export const POLICYSTAT_LOAD_SUMMARY = `Carried over from ${POLICYSTAT_SOURCE}, which gives no version number`;

/** A version's change summary as shown: the PolicyStat load's own summary names the prior system when hidden; any other as stored. */
export function shownChangeSummary<T extends string | null | undefined>(summary: T, hidePriorName?: boolean | null): T | string {
  return hidePriorName && summary === POLICYSTAT_LOAD_SUMMARY ? shownPriorText(summary, POLICYSTAT_SOURCE, true) : summary;
}

// ── Text stored with a PolicyStat record's load, as shown (REQ-209, 2026-12-31) ──
// The load stored words that name PolicyStat: loaded_by ("Veritas Lab Services (PolicyStat export load)"), the batch label
// ("policystat-<lab>-<date>"), the load's change summary and its audit rows (source_kind "policystat", the correction's
// corrected_by "Veritas Lab Services (PolicyStat load correction)"). With the name hidden they read, when shown, in this order:
//   1. the stored unstated version label reads "No version (carried over)";
//   2. a token starting "PolicyStat-" (any case; the batch) starts "prior-system-": "prior-system-<lab>-<date>";
//   3. a text that is only the token "policystat" (lower case, as source_kind stores it) reads "prior-system";
//   4. "PolicyStat" before "load" or "export load" reads "prior system", with no "the": "prior system export load",
//      "prior system load correction";
//   5. any other "PolicyStat" or "Policy Stat", in any case, reads "the prior system" (the name "PolicyStat" alone included).
// Only for a PolicyStat record in a lab that hides the name (hidesPriorSystemName); every other record and lab reads the text as
// stored. Nothing stored changes.
export const PRIOR_SYSTEM_EXPORT_LOAD_WORDS = "prior system export load";
export const PRIOR_SYSTEM_TOKEN = "prior-system";
const TOKEN_PREFIX = /\bpolicystat-/gi;
const BARE_TOKEN = /^policystat$/;
const BEFORE_LOAD = /policy\s?stat(?=\s+(?:export\s+)?load\b)/gi;
const POLICYSTAT_WORD = /policy\s?stat/gi;

/** One stored text of a PolicyStat record's load as a reader sees it (the rule above); anything but a string comes back as it is. */
export function shownPriorText<T>(text: T, sourceSystem: string | null | undefined, hidePriorName: boolean | null | undefined): T | string {
  if (typeof text !== "string" || !hidesPriorSystemName(sourceSystem, hidePriorName)) return text;
  if (BARE_TOKEN.test(text)) return PRIOR_SYSTEM_TOKEN;
  return text
    .split(UNSTATED_VERSION_LABEL).join(UNSTATED_VERSION_LABEL_CARRIED)
    .replace(TOKEN_PREFIX, `${PRIOR_SYSTEM_TOKEN}-`)
    .replace(BEFORE_LOAD, "prior system")
    .replace(POLICYSTAT_WORD, PRIOR_SYSTEM_WORDS);
}

/**
 * Every string inside a stored value (an audit row's details, with its lists and nested before/after) through shownPriorText.
 * Keys and anything that isn't a string stay as they are, and the value comes back unchanged (the same object) when nothing in
 * it changed, so a record that isn't a hidden PolicyStat one answers exactly what is on file.
 */
export function shownPriorValue<T>(value: T, sourceSystem: string | null | undefined, hidePriorName: boolean | null | undefined): T {
  if (!hidesPriorSystemName(sourceSystem, hidePriorName)) return value;
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return shownPriorText(v, sourceSystem, hidePriorName);
    if (Array.isArray(v)) {
      const out = v.map(walk);
      return out.some((x, i) => x !== v[i]) ? out : v;
    }
    if (v && typeof v === "object") {
      let out: Record<string, unknown> | null = null;
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        const shown = walk(x);
        if (shown !== x) (out ??= { ...(v as Record<string, unknown>) })[k] = shown;
      }
      return out ?? v;
    }
    return v;
  };
  return walk(value) as T;
}

/** The words after a date that was given as month and year only. */
export const monthOnlyWords = (sourceSystem: string, hidePriorName?: boolean | null) => `month only, from ${shownPriorSystem(sourceSystem, hidePriorName)}`;

/** "05/2024 (month only, from PolicyStat)" for a stored "2024-05-01" ("from the prior system" when hidden); null when not a date. */
export function monthOnlyDate(iso: string | null | undefined, sourceSystem: string, hidePriorName?: boolean | null): string | null {
  const m = String(iso ?? "").match(/^(\d{4})-(\d{2})-\d{2}$/);
  return m ? `${m[2]}/${m[1]} (${monthOnlyWords(sourceSystem, hidePriorName)})` : null;
}

/** "05/2024" -> "2024-05-01"; null when blank or not a real month. */
export function monthYearToIso(s: string | null | undefined): string | null {
  const m = String(s ?? "").trim().match(/^(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const month = Number(m[1]);
  if (month < 1 || month > 12) return null;
  return `${m[2]}-${String(month).padStart(2, "0")}-01`;
}

// ── Titles ─────────────────────────────────────────────────────────────────
// Only a file extension and copy markers come off. Nothing is reworded, and inner spacing stays as it was.
const EXTENSIONS = "docx?|dotx?|pdf|pptx?|xlsx?|rtf|html?|txt";
const TRAILING_EXTENSION = new RegExp(`\\.(?:${EXTENSIONS})\\d*$`, "i");
// MediaLab's export turns "." into "-" in file names, so "PROBNP II.doc" can arrive as "PROBNP II-doc".
const TRAILING_DASHED_WORD_EXTENSION = /-docx?\d*$/i;
const TRAILING_COPY_MARKER = /\s*\(\d{1,2}\)$/;

export function cleanCarriedTitle(raw: string): { title: string; changed: boolean } {
  const start = String(raw ?? "").trim();
  let title = start;
  for (;;) {
    const next = title
      .replace(TRAILING_COPY_MARKER, "")
      .replace(TRAILING_EXTENSION, "")
      .replace(TRAILING_DASHED_WORD_EXTENSION, "")
      .trimEnd();
    if (next === title) break;
    title = next;
  }
  // A title that was nothing but a marker stays as it came rather than going blank.
  if (!title) return { title: start, changed: false };
  return { title, changed: title !== start };
}

/** Why a cleaned title still doesn't tell a reader what the document is, or null. It is reported, never rewritten. */
export function titleLooksUnclear(title: string): string | null {
  const t = String(title ?? "").trim();
  if (t.length <= 4) return "very short";
  if (/\d{6,}/.test(t)) return "catalog or file number in the title";
  if (/\b(?:docx?|pdf)\d*\b/i.test(t)) return "file type left in the title";
  if (/[\s_-]0\d{2}$/.test(t)) return "ends in a file counter";
  return null;
}

// ── Dates and versions ─────────────────────────────────────────────────────
/** "3/19/2026" -> "2026-03-19". null when blank or not a real calendar date. */
export function usDateToIso(s: string | null | undefined): string | null {
  const m = String(s ?? "").trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const iso = `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  return isRealIsoDate(iso) ? iso : null;
}

export function isRealIsoDate(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** "2.1" -> { major: 2, minor: 1 }. null unless it is exactly major.minor. */
export function parseSourceVersion(s: unknown): { major: number; minor: number } | null {
  const m = String(s ?? "").trim().match(/^(\d{1,4})\.(\d{1,4})$/);
  if (!m) return null;
  const major = Number(m[1]);
  return major >= 1 ? { major, minor: Number(m[2]) } : null;
}

// ── What a load request must hold ──────────────────────────────────────────
export const CARRIED_REVIEW_INTERVALS = [0, 6, 12, 24] as const;
export const CARRIED_MAX_MANUAL_DEPTH = 10;

export interface CarriedMeta {
  labId: number;
  expectedLabName: string;
  ownerUserId: number;
  batch: string;
  loadedBy: string;
  sourceSystem: string;
  /** "policystat": no version, the PDF holds the signatures, month-only dates. Anything else is a MediaLab load as before. */
  sourceKind: CarriedSourceKind;
  sourceStatus: string | null;
  docNumber: string;
  title: string;
  titleAsExported: string | null;
  /** major.minor from the prior system; null for PolicyStat, which has none. */
  version: string | null;
  /** Every date was given as month and year only and is stored as the 1st of that month. */
  datesMonthOnly: boolean;
  effectiveDate: string;
  lastApprovalOrReview: string | null;
  nextReviewDue: string | null;
  reviewIntervalMonths: number;
  remindersStartOn: string;
  author: string | null;
  approvalRows: number;
  reviewRows: number;
  versionCount: number;
  manualPath: string[];
  alsoFiledIn: string[];
  convertedFrom: "doc" | "ppt" | null;
  originalFilename: string | null;
  minFreeBytes: number | null;
}

const text = (v: unknown): string => (v === null || v === undefined ? "" : String(v).trim());
const count = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return 0;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : null;
};

export function validateCarriedMeta(m: any): { ok: true; value: CarriedMeta } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const labId = Number(m?.labId);
  if (!Number.isInteger(labId) || labId <= 0) problems.push("labId");
  const ownerUserId = Number(m?.ownerUserId);
  if (!Number.isInteger(ownerUserId) || ownerUserId <= 0) problems.push("ownerUserId");
  const expectedLabName = text(m?.expectedLabName);
  if (!expectedLabName) problems.push("expectedLabName");
  const batch = text(m?.batch);
  if (!batch || batch.length > 100) problems.push("batch");
  const loadedBy = text(m?.loadedBy);
  if (!loadedBy || loadedBy.length > 100) problems.push("loadedBy");
  const sourceSystem = text(m?.sourceSystem);
  if (!sourceSystem || sourceSystem.length > 40) problems.push("sourceSystem");
  const number = cleanDocNumber(m?.docNumber);
  if (!number || number === "bad") problems.push("docNumber");
  const title = text(m?.title);
  if (!title || title.length > 300) problems.push("title");
  const sourceKind: CarriedSourceKind = m?.sourceKind === "policystat" ? "policystat" : "medialab";
  if (m?.sourceKind !== undefined && m?.sourceKind !== null && m?.sourceKind !== "medialab" && m?.sourceKind !== "policystat") problems.push("sourceKind");
  if (sourceKind === "policystat" && sourceSystem !== POLICYSTAT_SOURCE) problems.push(`sourceSystem: a PolicyStat load says "${POLICYSTAT_SOURCE}"`);
  const version = text(m?.version);
  if (sourceKind === "policystat") {
    // PolicyStat prints no version number, so none is stored (never a made-up "1.0").
    if (version) problems.push("version: a PolicyStat document carries none");
  } else if (!parseSourceVersion(version)) problems.push("version");
  // A carried-over document always has its real effective date. Without one it would read as if approved at load.
  if (!isRealIsoDate(m?.effectiveDate)) problems.push("effectiveDate");
  const last = m?.lastApprovalOrReview ?? null;
  if (last !== null && !isRealIsoDate(last)) problems.push("lastApprovalOrReview");
  const next = m?.nextReviewDue ?? null;
  if (next !== null && !isRealIsoDate(next)) problems.push("nextReviewDue");
  // PolicyStat gives month and year only; each date is kept as the 1st of its month and shown as month only.
  const datesMonthOnly = sourceKind === "policystat";
  if (datesMonthOnly) {
    for (const [k, v] of [["effectiveDate", m?.effectiveDate], ["lastApprovalOrReview", last], ["nextReviewDue", next]] as const) {
      if (v !== null && isRealIsoDate(v) && !v.endsWith("-01")) problems.push(`${k}: a month-only date is stored as the 1st`);
    }
  }
  const interval = Number(m?.reviewIntervalMonths ?? (next ? 12 : 0));
  if (!(CARRIED_REVIEW_INTERVALS as readonly number[]).includes(interval)) problems.push("reviewIntervalMonths");
  if (next && interval === 0) problems.push("reviewIntervalMonths: a review date needs an interval");
  // Required so a load can't start the reminder emails by leaving it out.
  if (!isRealIsoDate(m?.remindersStartOn)) problems.push("remindersStartOn");
  const manualPath = Array.isArray(m?.manualPath) ? m.manualPath.map(text) : [];
  if (!manualPath.length || manualPath.length > CARRIED_MAX_MANUAL_DEPTH || manualPath.some((p: string) => !p || p.length > 200)) problems.push("manualPath");
  const alsoFiledIn = Array.isArray(m?.alsoFiledIn) ? m.alsoFiledIn.map(text).filter(Boolean) : [];
  const convertedFrom = m?.convertedFrom ?? null;
  if (convertedFrom !== null && convertedFrom !== "doc" && convertedFrom !== "ppt") problems.push("convertedFrom");
  const originalFilename = text(m?.originalFilename) || null;
  const approvalRows = count(m?.approvalRows);
  const reviewRows = count(m?.reviewRows);
  const versionCount = count(m?.versionCount);
  if (approvalRows === null) problems.push("approvalRows");
  if (reviewRows === null) problems.push("reviewRows");
  if (versionCount === null) problems.push("versionCount");
  const minFree = m?.minFreeBytes ?? null;
  if (minFree !== null && !(Number.isFinite(Number(minFree)) && Number(minFree) >= 0)) problems.push("minFreeBytes");
  if (problems.length) return { ok: false, problems };
  return {
    ok: true,
    value: {
      labId,
      expectedLabName,
      ownerUserId,
      batch,
      loadedBy,
      sourceSystem,
      sourceKind,
      sourceStatus: text(m?.sourceStatus) || null,
      docNumber: number as string,
      title,
      titleAsExported: text(m?.titleAsExported) || null,
      version: sourceKind === "policystat" ? null : version,
      datesMonthOnly,
      effectiveDate: m.effectiveDate,
      lastApprovalOrReview: last,
      nextReviewDue: next,
      reviewIntervalMonths: interval,
      remindersStartOn: m.remindersStartOn,
      author: text(m?.author) || null,
      approvalRows: approvalRows as number,
      reviewRows: reviewRows as number,
      versionCount: versionCount as number,
      manualPath,
      alsoFiledIn,
      convertedFrom,
      originalFilename,
      minFreeBytes: minFree === null ? null : Number(minFree),
    },
  };
}

// ── Review reminders ───────────────────────────────────────────────────────
export type ReviewReminderType = "30_day_warning" | "overdue" | "final";

/** The notice for a document this many days from its review date (negative = past due). The usual sequence. */
export function reminderTypeForDays(days: number): ReviewReminderType | null {
  if (days > 0 && days <= 30) return "30_day_warning";
  if (days === 0 || (days < 0 && days > -30)) return "overdue";
  if (days <= -30 && days > -60) return "final";
  return null;
}

const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86400000;

/**
 * The days used to choose a notice. A document that arrived already past due counts from the day it arrived, not from its
 * old due date, so it starts at the overdue notice instead of skipping every notice because the date is months old. The
 * date the notice shows stays the real one. Every other document counts from its review date as usual.
 */
export function reminderDays(todayIso: string, dueIso: string, carriedLoadedOn?: string | null): number {
  const days = Math.round(dayNumber(dueIso) - dayNumber(todayIso));
  if (!carriedLoadedOn || !isRealIsoDate(carriedLoadedOn) || dueIso >= carriedLoadedOn) return days;
  return Math.max(days, Math.round(dayNumber(carriedLoadedOn) - dayNumber(todayIso)));
}
