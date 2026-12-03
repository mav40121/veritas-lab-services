// shared/outsideTraining.ts
//
// Outside training records (B16b, 2026-12-03): a course or activity a person completed with a third party, kept on their
// VeritaStaff record as a continuing-education entry (staff_employee_documents, doc_type 'ce_credit'). Two things are new:
//   - the record can carry its certificate or completion file (server/outsideTraining.ts keeps the bytes, as VeritaMaintain
//     keeps a service report), and
//   - a CSV or Excel export from a learning system or a course provider loads records for many people at once.
// This file is the import's reading and matching, pure (no database, no file access), so scripts/verify-outside-training-import.mts
// checks every branch. The server loads the roster and the records on file and stores what this plans.
//
// Nothing is guessed. A person is matched to the lab's active roster by email, else by their exact name (case, spaces, periods and
// "Last, First" aside); anyone matched to nobody, or to more than one person, is listed for a person to choose. A row that can't be
// read stays out with its reason beside it. An imported record counts toward the CE requirement exactly as a typed one does: the
// same row, the same credits and activity date.

import { cellText, nameKey, ORDER_WORDS, patientColumn, readDay, type Cell, type DateOrder, type Grid } from "./qcImportRules";

// ── Certificate files ─────────────────────────────────────────────────────────────────────────────────────────────────
export const OT_FILE_MAX_MB = 20; // VeritaMaintain's limit (shared/equipmentPm.ts)
/** The formats a certificate or completion file may be, read from the file's own bytes (server/veritapolicyApproval.ts). */
export const OT_FILE_FORMATS = ["pdf", "docx", "png", "jpg"] as const;
export const OT_FILE_TYPES = "PDF, Word (DOCX) or image (PNG or JPG)";
export const OT_FILE_ACCEPT = ".pdf,.docx,.png,.jpg,.jpeg";
export const OT_FILE_ATTESTATION =
  "HIPAA acknowledgment: I confirm this file contains no protected health information (PHI) and I accept responsibility for its contents.";

/** A certificate file as the screens get it (never its bytes). */
export interface OutsideTrainingFile {
  id: number;
  document_id: number;
  original_filename: string;
  mime_type: string | null;
  file_size: number | null;
  uploaded_by_user_id: number | null;
  uploaded_by_name: string | null;
  uploaded_at: string;
}

// ── The import ────────────────────────────────────────────────────────────────────────────────────────────────────────
export const OT_IMPORT_MAX_MB = 10;
export const OT_IMPORT_MAX_ROWS = 5000;
export const OT_IMPORT_MAX_HEADER_ROW = 50;
export const OT_COURSE_MAX = 300;
export const OT_PROVIDER_MAX = 200;
export const OT_CREDITS_MAX = 1000;
export const OT_LINK_MAX = 2048;

export type OtField = "email" | "name" | "first_name" | "last_name" | "course" | "provider" | "completed" | "credits" | "expiration" | "link";
export const OT_FIELDS: Array<{ key: OtField; label: string; required?: boolean }> = [
  { key: "email", label: "Person's email" },
  { key: "name", label: "Person's full name" },
  { key: "first_name", label: "First name" },
  { key: "last_name", label: "Last name" },
  { key: "course", label: "Course", required: true },
  { key: "provider", label: "Provider" },
  { key: "completed", label: "Date completed", required: true },
  { key: "credits", label: "Credits" },
  { key: "expiration", label: "Expiration" },
  { key: "link", label: "Certificate link" },
];
const FIELD_KEYS = new Set<string>(OT_FIELDS.map((f) => f.key));

/** Which column holds each field. Remembered for the lab after an import (server/outsideTraining.ts). */
export interface OtMapping {
  sheet: string | null;
  headerRow: number;
  dateOrder: DateOrder;
  columns: Partial<Record<OtField, string>>;
}

export function readOtMapping(raw: any): { mapping?: OtMapping; error?: string } {
  if (!raw || typeof raw !== "object") return { error: "Choose the columns first." };
  const headerRow = Number(raw.headerRow);
  if (!Number.isInteger(headerRow) || headerRow < 1 || headerRow > OT_IMPORT_MAX_HEADER_ROW) return { error: `The header row must be a row from 1 to ${OT_IMPORT_MAX_HEADER_ROW}.` };
  const dateOrder = String(raw.dateOrder ?? "mdy") as DateOrder;
  if (!(dateOrder in ORDER_WORDS)) return { error: "Choose how dates are written." };
  const sheet = raw.sheet === null || raw.sheet === undefined || raw.sheet === "" ? null : String(raw.sheet).slice(0, 200);
  const columns: Partial<Record<OtField, string>> = {};
  for (const [k, v] of Object.entries(raw.columns ?? {})) {
    if (!FIELD_KEYS.has(k)) return { error: `"${k.slice(0, 40)}" isn't a field of an outside training record.` };
    if (v === null || v === undefined || v === "") continue;
    if (typeof v !== "string" || v.length > 200) return { error: "A column name is too long." };
    columns[k as OtField] = v;
  }
  if (!columns.course) return { error: "Choose the column that holds the course." };
  if (!columns.completed) return { error: "Choose the column that holds the date completed." };
  if (!columns.email && !columns.name && !(columns.first_name && columns.last_name)) {
    return { error: "Choose the column that holds each person's email or name (a full name, or a first and a last name)." };
  }
  return { mapping: { sheet, headerRow, dateOrder, columns } };
}

/** The mapped columns the file's header row doesn't have. */
export function missingOtColumns(m: OtMapping, headers: string[]): string[] {
  const have = new Set(headers);
  return Array.from(new Set(Object.values(m.columns).filter((c): c is string => !!c && !have.has(c))));
}

// The people a training file is about are the lab's own staff, so their name and email columns aren't patient information. Every
// other column the QC import refuses (patient, MRN, date of birth, SSN, accession, encounter, sex, age...) is refused here too.
const STAFF_IDENTITY_HEADERS = new Set([
  "name", "full name", "last name", "first name", "middle name", "lastname", "firstname", "lname", "fname", "surname", "given name", "family name",
  "person name", "email", "e mail", "email address", "e mail address",
]);
const headerWords = (h: string) => h.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** The header of a column that looks like patient information, or null. A staff member's own name and email columns don't. */
export function trainingPatientColumn(headers: string[]): string | null {
  return patientColumn(headers.filter((h) => !STAFF_IDENTITY_HEADERS.has(headerWords(String(h ?? "")))));
}

// ── People ────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A name with case, repeated spaces and periods aside. */
export const personKey = (s: unknown): string => String(s ?? "").normalize("NFKC").toLowerCase().replace(/\./g, " ").replace(/\s+/g, " ").trim();
export const emailKey = (s: unknown): string => String(s ?? "").normalize("NFKC").trim().toLowerCase();

/** A name as the file writes it, in first-name-first order: "Last, First M" reads as "First M Last". */
export function fileNameKey(text: string): string {
  const t = String(text ?? "");
  const comma = t.indexOf(",");
  return personKey(comma >= 0 ? `${t.slice(comma + 1)} ${t.slice(0, comma)}` : t);
}

/** Every way the roster's name of a person is written exactly: first last, first middle last, first middle-initial last. */
export function rosterNameKeys(first: string, middle: string | null | undefined, last: string): string[] {
  const f = personKey(first), l = personKey(last), m = personKey(middle);
  const keys = new Set<string>();
  if (f && l) keys.add(`${f} ${l}`);
  if (f && l && m) { keys.add(`${f} ${m} ${l}`); keys.add(`${f} ${m[0]} ${l}`); }
  return Array.from(keys);
}

export interface OtRosterPerson { id: number; name: string; first: string; middle: string | null; last: string; emails: string[] }

/** The key a file's person is listed and chosen under: their email when the row has one, else their name. */
export function otPersonKey(email: string, name: string): string {
  const e = emailKey(email);
  return e ? `e:${e}` : `n:${fileNameKey(name)}`;
}

// ── Reading the rows ──────────────────────────────────────────────────────────────────────────────────────────────────
const isBlank = (c: Cell | undefined) => c === null || c === undefined || (typeof c === "string" && c.trim() === "");
type DateRead = { date: string } | { error: string } | null;

/** A date cell: an Excel date, 20261120, or text in the mapping's order (a time after it is left off). Null when blank. */
export function readOtDate(c: Cell | undefined, order: DateOrder, what: string): DateRead {
  if (isBlank(c)) return null;
  if (typeof c === "object" && c !== null && "date" in c) return { date: c.date };
  if (typeof c === "object" && c !== null && "error" in c) return { error: `The ${what} cell shows ${c.error}.` };
  let t = typeof c === "number" ? String(c) : String(c).trim().replace(/\s+/g, " ");
  if (typeof c === "number" && !/^\d{8}$/.test(t)) return { error: `The ${what} cell holds the number ${t}, not a date. Format the column as a date in Excel.` };
  const ymd8 = /^(\d{4})(\d{2})(\d{2})$/.exec(t);
  if (ymd8) t = `${ymd8[1]}-${ymd8[2]}-${ymd8[3]}`;
  t = t.replace(/(?:T|,? )\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:[ap]\.?m\.?)?\s*(?:z|utc|gmt|[+-]\d{2}:?\d{2})?$/i, "").trim();
  const date = readDay(t, order);
  if (!date) return { error: `The ${what} "${String(c).trim().slice(0, 40)}" can't be read as ${ORDER_WORDS[order]}.` };
  if (date < "1950-01-01") return { error: `The ${what} reads as ${date}.` };
  return { date };
}

/** Credits: blank, or a plain number from 0 up. */
export function readOtCredits(c: Cell | undefined): { value: number | null } | { error: string } {
  if (isBlank(c)) return { value: null };
  let n = NaN;
  if (typeof c === "number") n = c;
  else if (typeof c === "string" && /^\d+(\.\d+)?$/.test(c.trim())) n = Number(c.trim());
  else if (typeof c === "string" && /^\.\d+$/.test(c.trim())) n = Number(`0${c.trim()}`);
  if (!Number.isFinite(n) || n < 0) return { error: `The credits "${cellText(c as Cell).slice(0, 40)}" aren't a number.` };
  if (n > OT_CREDITS_MAX) return { error: `The credits, ${n}, are more than ${OT_CREDITS_MAX}.` };
  return { value: Math.round(n * 100) / 100 };
}

export interface OtRawRow {
  row: number;            // the row number the file shows
  email: string;
  name: string;           // as the file writes it (a full name, or "first last" from two columns)
  course: string;
  provider: string;
  completed: DateRead;
  credits: { value: number | null } | { error: string };
  expiration: DateRead;
  link: string;
}

export function readOtRows(grid: Grid, headers: string[], m: OtMapping): OtRawRow[] {
  const at = (field: OtField) => { const col = m.columns[field]; return col ? headers.indexOf(col) : -1; };
  const idx = Object.fromEntries(OT_FIELDS.map((f) => [f.key, at(f.key)])) as Record<OtField, number>;
  const text = (cells: Cell[], field: OtField) => (idx[field] >= 0 ? cellText(cells[idx[field]]).replace(/\s+/g, " ").trim() : "");
  const out: OtRawRow[] = [];
  for (let r = m.headerRow; r < grid.length; r++) {
    const cells = grid[r];
    if (!cells || cells.every((c) => isBlank(c))) continue;
    const full = text(cells, "name");
    const split = [text(cells, "first_name"), text(cells, "last_name")].filter(Boolean).join(" ");
    out.push({
      row: r + 1,
      email: text(cells, "email"),
      name: full || split,
      course: text(cells, "course"),
      provider: text(cells, "provider"),
      completed: idx.completed >= 0 ? readOtDate(cells[idx.completed], m.dateOrder, "date completed") : null,
      credits: idx.credits >= 0 ? readOtCredits(cells[idx.credits]) : { value: null },
      expiration: idx.expiration >= 0 ? readOtDate(cells[idx.expiration], m.dateOrder, "expiration") : null,
      link: text(cells, "link"),
    });
  }
  return out;
}

// ── The plan ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export type OtOutcome = "ready" | "duplicate" | "unplaced";
export interface OtCounts { ready: number; duplicate: number; unplaced: number }
export const OT_OUTCOME_LABEL: Record<OtOutcome, string> = { ready: "Ready", duplicate: "Duplicate", unplaced: "Can't be placed" };

/** A record on file for the duplicate check: an outside training (CE) entry of someone on this lab's roster. */
export interface OtExisting { id: number; employee_id: number; title: string | null; activity_date: string | null }

export interface OtPlannedRow {
  row: number;
  outcome: OtOutcome;
  reason: string | null;
  person_key: string;
  person_text: string;
  employee_id: number | null;
  employee_name: string | null;
  matched_by: "email" | "name" | "chosen" | null;
  course: string;
  provider: string | null;
  completed: string | null;
  credits: number | null;
  expiration: string | null;
  link: string | null;
}

/** Someone in the file the roster doesn't settle: matched to nobody, or to more than one person. A person chooses. */
export interface OtUnmatchedPerson {
  key: string;
  email: string;
  name: string;
  rows: number;
  why: "none" | "several";
  /** The choice sent with this preview: a roster id, 0 to leave the person out, or null when none was made. */
  chosen: number | null;
  /** When several people on the roster match: their ids, so the screen can name them first. */
  candidates: number[];
}

export interface OtPlan { counts: OtCounts; rows: OtPlannedRow[]; people: OtUnmatchedPerson[] }

/** The choices a preview or import carries: a person's key to a roster id, or 0 to leave them out. */
export function readOtChoices(raw: any): { choices?: Record<string, number>; error?: string } {
  if (raw === null || raw === undefined || raw === "") return { choices: {} };
  if (typeof raw !== "object" || Array.isArray(raw)) return { error: "The people chosen can't be read." };
  const out: Record<string, number> = {};
  const entries = Object.entries(raw);
  if (entries.length > OT_IMPORT_MAX_ROWS) return { error: "Too many people chosen." };
  for (const [k, v] of entries) {
    const id = Number(v);
    if (!/^[en]:/.test(k) || k.length > 400 || !Number.isInteger(id) || id < 0) return { error: "The people chosen can't be read." };
    out[k] = id;
  }
  return { choices: out };
}

const isUrl = (s: string) => /^https?:\/\/\S+$/i.test(s) && s.length <= OT_LINK_MAX;
const dupKey = (employeeId: number, course: string | null, date: string | null) => `${employeeId}|${nameKey(course)}|${date ?? ""}`;

/**
 * What an import of these rows would do, writing nothing: each row ready, a duplicate (on file, or twice in the file) or can't be
 * placed, with the reason; and the people a person has to choose. `today` is the lab's calendar day.
 */
export function planOtImport(rows: OtRawRow[], roster: OtRosterPerson[], existing: OtExisting[], choices: Record<string, number>, today: string): OtPlan {
  const byEmail = new Map<string, OtRosterPerson[]>();
  const byName = new Map<string, OtRosterPerson[]>();
  const byId = new Map<number, OtRosterPerson>();
  for (const p of roster) {
    byId.set(p.id, p);
    for (const e of new Set(p.emails.map(emailKey).filter(Boolean))) (byEmail.get(e) ?? byEmail.set(e, []).get(e)!).push(p);
    for (const k of rosterNameKeys(p.first, p.middle, p.last)) {
      const list = byName.get(k) ?? byName.set(k, []).get(k)!;
      if (!list.includes(p)) list.push(p);
    }
  }
  const people = new Map<string, OtUnmatchedPerson>();
  const onFile = new Map<string, OtExisting>();
  for (const e of existing) { const k = dupKey(e.employee_id, e.title, e.activity_date); if (!onFile.has(k)) onFile.set(k, e); }
  const inFile = new Map<string, number>();

  const planned = rows.map((r): OtPlannedRow => {
    const key = otPersonKey(r.email, r.name);
    const personText = [r.name, r.email && (r.name ? `(${r.email})` : r.email)].filter(Boolean).join(" ");
    const out: OtPlannedRow = {
      row: r.row, outcome: "unplaced", reason: null, person_key: key, person_text: personText, employee_id: null, employee_name: null, matched_by: null,
      course: r.course, provider: r.provider || null, completed: r.completed && "date" in r.completed ? r.completed.date : null,
      credits: "value" in r.credits ? r.credits.value : null, expiration: r.expiration && "date" in r.expiration ? r.expiration.date : null, link: r.link || null,
    };
    const reasons: string[] = [];

    // Who: by email, else by exact name; otherwise a person chooses.
    if (!emailKey(r.email) && !fileNameKey(r.name)) reasons.push("There is no person.");
    else {
      const e = emailKey(r.email);
      const viaEmail = e ? byEmail.get(e) ?? [] : [];
      const viaName = fileNameKey(r.name) ? byName.get(fileNameKey(r.name)) ?? [] : [];
      let match: OtRosterPerson | null = null;
      if (viaEmail.length === 1) { match = viaEmail[0]; out.matched_by = "email"; }
      else if (viaEmail.length === 0 && viaName.length === 1) { match = viaName[0]; out.matched_by = "name"; }
      if (!match) {
        const several = viaEmail.length > 1 ? viaEmail : viaName.length > 1 && viaEmail.length === 0 ? viaName : [];
        const chosen = Object.prototype.hasOwnProperty.call(choices, key) ? choices[key] : null;
        let p = people.get(key);
        if (!p) {
          p = { key, email: r.email, name: r.name, rows: 0, why: several.length ? "several" : "none", chosen: null, candidates: several.map((x) => x.id) };
          people.set(key, p);
        }
        p.rows++;
        if (chosen === 0) { p.chosen = 0; reasons.push(`${personText} is left out: you chose not to import this person.`); }
        else if (chosen && byId.has(chosen)) { p.chosen = chosen; match = byId.get(chosen)!; out.matched_by = "chosen"; }
        else if (several.length) reasons.push(`${personText} matches ${several.length} people on the roster (${several.map((x) => x.name).join(", ")}). Choose who it is.`);
        else reasons.push(`${personText} isn't matched to anyone on the lab's active roster. Choose who it is, or leave them out.`);
      }
      if (match) { out.employee_id = match.id; out.employee_name = match.name; }
    }

    // What and when
    if (!r.course) reasons.push("There is no course.");
    else if (r.course.length > OT_COURSE_MAX) reasons.push(`The course is longer than ${OT_COURSE_MAX} characters.`);
    if (r.provider.length > OT_PROVIDER_MAX) reasons.push(`The provider is longer than ${OT_PROVIDER_MAX} characters.`);
    if (!r.completed) reasons.push("There is no date completed.");
    else if ("error" in r.completed) reasons.push(r.completed.error);
    else if (r.completed.date > today) reasons.push(`The date completed, ${r.completed.date}, is after today (${today}).`);
    if ("error" in r.credits) reasons.push(r.credits.error);
    if (r.expiration && "error" in r.expiration) reasons.push(r.expiration.error);
    else if (r.expiration && r.completed && "date" in r.completed && r.expiration.date < r.completed.date) {
      reasons.push(`The expiration, ${r.expiration.date}, is before the date completed, ${r.completed.date}.`);
    }
    if (r.link && !isUrl(r.link)) reasons.push("The certificate link isn't a web address (http or https).");

    if (reasons.length) { out.reason = reasons.join(" "); return out; }

    // Duplicates: on file already, or twice in the file.
    const k = dupKey(out.employee_id!, out.course, out.completed);
    const stored = onFile.get(k);
    if (stored) { out.outcome = "duplicate"; out.reason = `${out.employee_name} already has "${out.course}" completed ${out.completed} on file.`; return out; }
    const twin = inFile.get(k);
    if (twin !== undefined) { out.outcome = "duplicate"; out.reason = `The same as row ${twin} of this file.`; return out; }
    inFile.set(k, r.row);
    out.outcome = "ready";
    return out;
  });

  const counts: OtCounts = { ready: 0, duplicate: 0, unplaced: 0 };
  for (const r of planned) counts[r.outcome]++;
  return {
    counts, rows: planned,
    people: Array.from(people.values()).sort((a, b) => (a.chosen === null ? 0 : 1) - (b.chosen === null ? 0 : 1) || (a.name || a.email).localeCompare(b.name || b.email)),
  };
}
