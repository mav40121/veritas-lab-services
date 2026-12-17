// shared/nysCq.ts
//
// NYS certificates of qualification (NYS CLEP PR 3, Michael 2026-12-17, Q59 = 1). A New York laboratory's director and
// technical directors each hold a certificate of qualification (CQ) issued by NYS DOH under 10 NYCRR Subpart 58-6
// (effective 09/02/2026). This file is the one rule for what VeritaStaff shows about them:
//
//   - Laboratory director CQ (58-6.2): valid two years (58-6.2(b)); renewal applied for no later than 60 days before the
//     current certificate expires (58-6.2(c)).
//   - Technical director CQ (58-6.4): issued per permit category (58-6.4(b), (f)); valid two years (58-6.4(b)); renewal
//     applied for no later than 45 days before it expires (58-6.4(d)).
//   - Transition (58-6.2(e)): a laboratory director who held a CQ before the regulation and doesn't meet 58-6.2 may keep
//     serving where currently employed until January 1, 2027.
//
// The dates are the lab's own: the issue and expiration printed on the certificate. Nothing here works out an expiration
// from an issue date or fills one in; the lab types what the certificate says. Status is worked out when read, from the
// lab's own today, and never stored.
//
// Category names are copied from the saved text of 58-6.4(f), effective 09/02/2026 (regs.health.ny.gov). The posted text of
// (21) shows the hyphen after "Oncology" struck through; the name below keeps the en dash the other categories use.

export const NYS_CQ_TYPES = ["LD", "TD"] as const;
export type NysCqType = (typeof NYS_CQ_TYPES)[number];

export const NYS_CQ_TYPE_LABEL: Record<NysCqType, string> = {
  LD: "Laboratory director",
  TD: "Technical director",
};

export const NYS_CQ_TYPE_CITATION: Record<NysCqType, string> = {
  LD: "10 NYCRR 58-6.2",
  TD: "10 NYCRR 58-6.4",
};

/** Days before expiration by which the renewal must be applied for: 58-6.2(c) and 58-6.4(d). */
export const NYS_CQ_RENEWAL_LEAD_DAYS: Record<NysCqType, number> = { LD: 60, TD: 45 };

export const NYS_CQ_RENEWAL_CITATION: Record<NysCqType, string> = {
  LD: "10 NYCRR 58-6.2(c)",
  TD: "10 NYCRR 58-6.4(d)",
};

/** The 26 technical director permit categories of 10 NYCRR 58-6.4(f), in the regulation's order. The key is the paragraph number. */
export const NYS_PERMIT_CATEGORIES: ReadonlyArray<{ key: string; name: string }> = [
  { key: "1", name: "Andrology" },
  { key: "2", name: "Bacteriology, Mycobacteriology, Mycology, Parasitology and/or Virology" },
  { key: "3", name: "Blood Banking Collection – Comprehensive" },
  { key: "4", name: "Blood Banking Collection – Limited" },
  { key: "5", name: "Blood Lead" },
  { key: "6", name: "Blood pH and Gases, Clinical Chemistry, Endocrinology, or Fetal Defect Markers" },
  { key: "7", name: "Cellular Immunology" },
  { key: "8", name: "Clinical Toxicology" },
  { key: "9", name: "Cytogenetics" },
  { key: "10", name: "Cytopathology" },
  { key: "11", name: "Diagnostic Immunology" },
  { key: "12", name: "Forensic Identity" },
  { key: "13", name: "Forensic Toxicology" },
  { key: "14", name: "Genetic Testing" },
  { key: "15", name: "Hematology" },
  { key: "16", name: "Histocompatibility" },
  { key: "17", name: "Histopathology – General" },
  { key: "18", name: "Histopathology – Dermatopathology" },
  { key: "19", name: "Histopathology – Oral Pathology" },
  { key: "20", name: "Immunohematology" },
  { key: "21", name: "Oncology – Molecular and Cellular Tumor Markers" },
  { key: "22", name: "Parentage/Identity Testing" },
  { key: "23", name: "Therapeutic Substance Monitoring/Quantitative Toxicology" },
  { key: "24", name: "Trace Elements" },
  { key: "25", name: "Transfusion Services" },
  { key: "26", name: "Transplant Monitoring" },
];

const CATEGORY_KEYS = new Set(NYS_PERMIT_CATEGORIES.map((c) => c.key));
export const nysCategoryName = (key: string): string => NYS_PERMIT_CATEGORIES.find((c) => c.key === key)?.name ?? key;

/** The transition date of 10 NYCRR 58-6.2(e). */
export const NYS_LD_TRANSITION_END = "2027-01-01";
export const NYS_LD_TRANSITION_TEXT =
  "10 NYCRR 58-6.2(e): a laboratory director who held a certificate of qualification before Subpart 58-6 took effect (09/02/2026) " +
  "and doesn't meet the qualifications in 58-6.2 may keep serving as laboratory director where currently employed until January 1, 2027.";

/** True while the 58-6.2(e) transition is still running on the lab's today. */
export const nysLdTransitionOpen = (today: string): boolean => isIsoDay(today) && today < NYS_LD_TRANSITION_END;

export const isIsoDay = (v: unknown): v is string => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

/** A calendar day moved by whole days (UTC arithmetic on a bare date, so no clock or zone moves it). */
export function addDays(isoDay: string, days: number): string {
  const d = new Date(isoDay + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(toIso + "T00:00:00Z") - Date.parse(fromIso + "T00:00:00Z")) / 86_400_000);
}

/** The last day to apply for renewal: the expiration date less 60 days (LD) or 45 days (TD). */
export const nysCqRenewalDeadline = (type: NysCqType, expirationDate: string): string =>
  addDays(expirationDate, -NYS_CQ_RENEWAL_LEAD_DAYS[type]);

export type NysCqStatus = "current" | "renewal_due" | "renewal_deadline_passed" | "expired";

export const NYS_CQ_STATUS_LABEL: Record<NysCqStatus, string> = {
  current: "Current",
  renewal_due: "Renewal due",
  renewal_deadline_passed: "Renewal deadline passed",
  expired: "Expired",
};

/** How far ahead of the renewal deadline a certificate reads "Renewal due": 90 days, so the application has time to be prepared. */
export const NYS_CQ_RENEWAL_NOTICE_DAYS = 90;

/**
 * A certificate's standing on the lab's today. A certificate is good through its expiration date.
 *   expired                  today is after the expiration date
 *   renewal_deadline_passed  today is after the renewal deadline and on or before the expiration date
 *   renewal_due              the renewal deadline is within the next 90 days (today on or before it)
 *   current                  otherwise
 */
export function nysCqStatus(type: NysCqType, expirationDate: string, today: string): NysCqStatus {
  if (today > expirationDate) return "expired";
  const deadline = nysCqRenewalDeadline(type, expirationDate);
  if (today > deadline) return "renewal_deadline_passed";
  if (daysBetween(today, deadline) <= NYS_CQ_RENEWAL_NOTICE_DAYS) return "renewal_due";
  return "current";
}

export interface NysCqInput {
  staff_employee_id?: unknown;
  cq_type?: unknown;
  certificate_number?: unknown;
  issued_date?: unknown;
  expiration_date?: unknown;
  categories?: unknown;
  notes?: unknown;
}

export interface NysCqClean {
  staff_employee_id: number;
  cq_type: NysCqType;
  certificate_number: string | null;
  issued_date: string | null;
  expiration_date: string;
  categories: string[];
  notes: string | null;
}

/** Checks a certificate as entered. Returns the cleaned row, or the reason it can't be saved and its code. */
export function cleanNysCq(b: NysCqInput): { ok: true; value: NysCqClean } | { ok: false; error: string; code: string } {
  const emp = Number(b.staff_employee_id);
  if (!Number.isInteger(emp) || emp <= 0) return { ok: false, error: "Choose the person who holds the certificate.", code: "EMPLOYEE_REQUIRED" };
  if (!NYS_CQ_TYPES.includes(b.cq_type as NysCqType)) return { ok: false, error: "Choose laboratory director or technical director.", code: "BAD_CQ_TYPE" };
  const type = b.cq_type as NysCqType;
  if (!isIsoDay(b.expiration_date)) return { ok: false, error: "Enter the expiration date printed on the certificate (YYYY-MM-DD).", code: "EXPIRATION_REQUIRED" };
  const issued = b.issued_date === undefined || b.issued_date === null || b.issued_date === "" ? null : b.issued_date;
  if (issued !== null && !isIsoDay(issued)) return { ok: false, error: "The issue date must be YYYY-MM-DD.", code: "BAD_ISSUED_DATE" };
  if (issued !== null && issued >= (b.expiration_date as string)) return { ok: false, error: "The issue date must be before the expiration date.", code: "BAD_DATES" };
  const num = typeof b.certificate_number === "string" ? b.certificate_number.trim() : "";
  if (num.length > 40) return { ok: false, error: "The certificate number must be 40 characters or fewer.", code: "BAD_CERT_NUMBER" };
  const notes = typeof b.notes === "string" ? b.notes.trim() : "";
  if (notes.length > 500) return { ok: false, error: "Notes must be 500 characters or fewer.", code: "BAD_NOTES" };
  const raw = Array.isArray(b.categories) ? b.categories.map((c) => String(c)) : [];
  const categories = NYS_PERMIT_CATEGORIES.map((c) => c.key).filter((k) => raw.includes(k));
  if (raw.some((k) => !CATEGORY_KEYS.has(k))) return { ok: false, error: "A category isn't one of the 26 in 10 NYCRR 58-6.4(f).", code: "BAD_CATEGORY" };
  if (type === "TD" && categories.length === 0) return { ok: false, error: "A technical director certificate is issued per category: choose at least one.", code: "CATEGORY_REQUIRED" };
  if (type === "LD" && categories.length > 0) return { ok: false, error: "A laboratory director certificate has no categories.", code: "LD_NO_CATEGORIES" };
  return {
    ok: true,
    value: {
      staff_employee_id: emp,
      cq_type: type,
      certificate_number: num || null,
      issued_date: issued as string | null,
      expiration_date: b.expiration_date as string,
      categories,
      notes: notes || null,
    },
  };
}

/** The lab's permit categories as entered: known keys only, in the regulation's order, no repeats. Null = an unknown key. */
export function cleanPermitCategories(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const raw = v.map((c) => String(c));
  if (raw.some((k) => !CATEGORY_KEYS.has(k))) return null;
  return NYS_PERMIT_CATEGORIES.map((c) => c.key).filter((k) => raw.includes(k));
}

export interface NysCqCoverageRow {
  key: string;
  name: string;
  /** Holders of a technical director certificate for the category that isn't expired on the lab's today. */
  holders: Array<{ staff_employee_id: number; status: NysCqStatus; expiration_date: string }>;
}

/**
 * For each category on the lab's permit (as the lab entered it), the technical director certificates on file here covering
 * it that haven't expired. An empty list is a category with no unexpired technical director certificate on file in VeritaStaff;
 * it says nothing about records kept elsewhere.
 */
export function nysCqCoverage(
  permitCategories: string[],
  certs: Array<{ staff_employee_id: number; cq_type: NysCqType; expiration_date: string; categories: string[] }>,
  today: string,
): NysCqCoverageRow[] {
  return permitCategories.map((key) => ({
    key,
    name: nysCategoryName(key),
    holders: certs
      .filter((c) => c.cq_type === "TD" && c.categories.includes(key))
      .map((c) => ({ staff_employee_id: c.staff_employee_id, status: nysCqStatus("TD", c.expiration_date, today), expiration_date: c.expiration_date }))
      .filter((h) => h.status !== "expired"),
  }));
}
