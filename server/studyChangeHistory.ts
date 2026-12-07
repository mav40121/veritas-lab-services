// server/studyChangeHistory.ts
//
// B14d part 3 (2026-12-01): a study's change history, printed as an appendix to its PDF after everything else on the
// report (the review block stays on page 1), and so also in the Word copy, which is built from the same HTML.
//
// What it lists, oldest first, each with who, when, what changed and the value before and after where it is stored:
//   - the VeritaCheck audit rows that point at the study: its signature, a criterion set aside under the lab's locked
//     list, a protocol deviation recorded or taken back, a file imported into it, a finding opened from it, a record
//     correction by Veritas;
//   - what the study's own record holds with a date: when it was made (and of which study it is an amendment), each
//     point excluded from the statistics with its reason, a verdict changed by an exclusion with its justification, the
//     signature (for a study signed in a group, which writes no per-study audit row), its archiving, and each later
//     amendment opened from it and signed.
// Notes are left out: they are the lab's working notes, never part of the record and never printed.
// A signed study's history runs to the signature and includes any later amendment; nothing else after the signature is
// printed. Read from the database for the study in its own laboratory, never from a request body.
//
// B33 (2026-12-07): each save before signing is one entry, "Edited before signing", with every field and data point it changed
// listed under it one by one, before and after (server/studyEditHistory.ts), and a laboratory acceptance rule set aside for the
// study is listed too. A study saved before that release says "Edits before <date> were not recorded one by one."

import { labLocalDate, labTimeZoneById } from "./dateLocal";
import { timeZoneLabel } from "@shared/labTimeZone";
import { deviationKindText } from "@shared/labAcceptanceCriteria";
import { editsNotListedSentence } from "./studyEditHistory";
import type { EditChange } from "./studyEditChanges";

type Sqlite = any;

export interface HistoryEntry {
  at: string;        // ISO instant
  when: string;      // in the lab's time zone, as printed
  who: string;
  what: string;
  before: string;
  after: string;
  amendment?: boolean;
  /** B33: one save before signing, its changes one by one. */
  changes?: EditChange[];
}

const AUDIT_TYPES = ["study", "study_signature", "study_criterion_override", "study_file_import", "study_finding", "study_edit", "study_rule_set_aside"];

const KEY_WORDS: Record<string, string> = {
  lifecycle_state: "record", status: "result", decision: "decision", capacity: "signed as", capacity_label: "signed as", signed_with: "signed with",
  kind: "kind", kind_other: "what", done_instead: "done instead", justification: "justification", laboratory: "laboratory's list",
  study_value: "value on the study", reason: "reason", analyte: "analyte", instruments: "analyzers", fileName: "file", importKind: "kind of import",
  rowsImported: "rows imported", rowsRead: "rows read", finding_id: "finding", recorded_by_name: "recorded by",
};
const SKIP_KEYS = new Set(["study_id", "lab_id", "signed_at", "id", "recorded_by_user_id", "recorded_at", "carried_from_id", "importedByUserId", "importedAt", "importedOn", "importedByName", "capacity"]);

function plain(v: unknown): string {
  if (v === null || v === undefined || v === "") return "";
  if (typeof v === "string") return v === "finalized" ? "signed" : v === "draft" ? "draft" : v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map(plain).filter(Boolean).join(", ");
  return Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}: ${plain(x)}`).join("; ");
}

/** A stored before or after value as one short line: "result: pass; record: draft". */
export function describeValues(json: string | null | undefined): string {
  if (!json) return "";
  let v: any;
  try { v = JSON.parse(json); } catch { return String(json).slice(0, 240); }
  if (v === null || typeof v !== "object" || Array.isArray(v)) return plain(v).slice(0, 240);
  // A deviation's kind in the words the report prints; "Other" carries its own text.
  if (typeof v.kind === "string") { v.kind = deviationKindText({ kind: v.kind, kind_other: v.kind_other ?? null } as any); delete v.kind_other; }
  const shown = (k: string, x: unknown): string => {
    if (k === "status" && typeof x === "string" && /^(pass|fail)$/i.test(x)) return x.toUpperCase();
    if (k === "signed_with") {
      const m = x && typeof x === "object" ? (x as any) : { method: x };
      return m.method === "sso" ? `${m.provider || "hospital"} sign-in` : m.method === "password" ? "name and password" : plain(x);
    }
    return plain(x);
  };
  const parts = Object.entries(v).filter(([k, x]) => !SKIP_KEYS.has(k) && x !== null && x !== undefined && x !== "")
    .map(([k, x]) => `${KEY_WORDS[k] || k.replace(/_/g, " ")}: ${shown(k, x)}`);
  const line = parts.join("; ");
  return line.length > 240 ? `${line.slice(0, 237)}...` : line;
}

function auditWhat(type: string, action: string): string {
  switch (type) {
    case "study_signature": return "Signed";
    case "study_criterion_override": return "Acceptance criterion: the study's value kept, set aside from the lab's locked list";
    case "study_protocol_deviation": return action === "delete" ? "Protocol deviation taken back" : "Protocol deviation recorded";
    case "study_file_import": return "Data imported from a file";
    case "study_finding": return "VeritaResponse finding opened from this study";
    case "study_rule_set_aside": return "Laboratory acceptance rule set aside for this study";
    case "study": return action === "update" ? "Record corrected" : "Study record changed";
    default: return type.replace(/_/g, " ");
  }
}

// SQLite's datetime('now') is UTC with no zone; ISO strings keep theirs.
const toIso = (s: string | null | undefined): string => {
  if (!s) return "";
  const t = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? `${s.replace(" ", "T")}Z` : s;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? s : d.toISOString();
};

/** The history, or null when the study isn't in this laboratory (then nothing is printed). */
export function studyChangeHistory(sqlite: Sqlite, studyId: number, labId: number | null): HistoryEntry[] | null {
  if (!Number.isInteger(studyId) || studyId <= 0 || !labId) return null;
  const row = sqlite.prepare("SELECT * FROM studies WHERE id = ? AND lab_id = ?").get(studyId, labId) as any;
  if (!row) return null;
  const tz = labTimeZoneById(sqlite, labId);
  const userName = (id: unknown): string => {
    const n = Number(id);
    if (!Number.isFinite(n)) return "";
    if (n === 0) return "Veritas Lab Services";
    return (sqlite.prepare("SELECT name FROM users WHERE id = ?").get(n) as any)?.name || `User ${n}`;
  };
  const out: Array<Omit<HistoryEntry, "when">> = [];

  // The audit rows that point at this study.
  const audits = sqlite.prepare(
    `SELECT id, user_id, action, entity_type, before_json, after_json, acting_as, created_at FROM audit_log
      WHERE module = 'veritacheck' AND (
        (entity_type IN (${AUDIT_TYPES.map(() => "?").join(",")}) AND entity_id = ?)
        OR (entity_type = 'study_protocol_deviation' AND (json_extract(after_json, '$.study_id') = ? OR json_extract(before_json, '$.study_id') = ?))
      ) ORDER BY created_at, id`
  ).all(...AUDIT_TYPES, String(studyId), studyId, studyId) as any[];
  let auditSignature = false;
  for (const a of audits) {
    if (a.entity_type === "study" && a.action === "delete") continue;
    if (a.entity_type === "study_signature") auditSignature = true;
    const who = `${userName(a.user_id)}${a.acting_as === "vls_support" ? " (Veritas support)" : ""}`;
    if (a.entity_type === "study_edit") {
      let e: any = null;
      try { e = JSON.parse(a.after_json || "null"); } catch { e = null; }
      const changes: EditChange[] = Array.isArray(e?.changes)
        ? e.changes.filter((c: any) => c && typeof c.what === "string").map((c: any) => ({ what: String(c.what), before: String(c.before ?? ""), after: String(c.after ?? "") }))
        : [];
      if (!changes.length) continue;
      // The save's own moment (the audit row's time is to the second).
      out.push({ at: toIso(typeof e?.at === "string" ? e.at : a.created_at), who, what: `Edited before signing: ${changes.length} change${changes.length === 1 ? "" : "s"}`, before: "", after: "", changes });
      continue;
    }
    out.push({ at: toIso(a.created_at), who, what: auditWhat(a.entity_type, a.action), before: describeValues(a.before_json), after: describeValues(a.after_json) });
  }

  // What the study's own record holds.
  out.push({
    at: toIso(row.created_at), who: userName(row.created_by_user_id ?? row.user_id),
    what: row.amends_study_id ? `Study created as an amendment of study ${row.amends_study_id}` : "Study created", before: "", after: "",
  });
  let points: any[] = [];
  try { const dp = JSON.parse(row.data_points || "[]"); points = Array.isArray(dp) ? dp : []; } catch { points = []; }
  points.forEach((p, i) => {
    if (p && p.excluded && p.excluded_at) {
      const label = p.customLabel || (p.level !== undefined ? `Level ${p.level}` : p.specimenId || `Point ${i + 1}`);
      out.push({ at: toIso(p.excluded_at), who: userName(p.excluded_by_user_id), what: `${label} excluded from the statistics`, before: "included", after: `excluded; reason: ${p.exclusion_reason || "not given"}` });
    }
  });
  if (row.verdict_override_at) {
    out.push({ at: toIso(row.verdict_override_at), who: userName(row.verdict_override_by_user_id), what: "Result changed by an exclusion", before: String(row.verdict_before_override || "fail").toUpperCase(), after: `PASS; justification: ${row.verdict_override_justification || ""}` });
  }
  if (row.lifecycle_state === "finalized" && row.finalized_at && !auditSignature) {
    const decision = row.finalized_decision === "accepted" ? "Accepted" : row.finalized_decision === "not_accepted" ? "Not accepted" : "";
    out.push({ at: toIso(row.finalized_at), who: row.finalized_signature || userName(row.finalized_by_user_id), what: "Signed", before: "draft", after: [decision && `decision: ${decision}`, row.finalized_capacity_label && `signed as: ${row.finalized_capacity_label}`].filter(Boolean).join("; ") || "signed" });
  }
  const amendments = sqlite.prepare("SELECT id, created_at, created_by_user_id, user_id, lifecycle_state, finalized_at, finalized_signature, finalized_by_user_id FROM studies WHERE amends_study_id = ? AND lab_id = ? ORDER BY id").all(studyId, labId) as any[];
  for (const m of amendments) {
    out.push({ at: toIso(m.created_at), who: userName(m.created_by_user_id ?? m.user_id), what: `Amendment opened: study ${m.id}`, before: "", after: "", amendment: true });
    if (m.lifecycle_state === "finalized" && m.finalized_at) out.push({ at: toIso(m.finalized_at), who: m.finalized_signature || userName(m.finalized_by_user_id), what: `Amendment signed: study ${m.id}`, before: "", after: "", amendment: true });
  }
  if (row.archived_at) {
    const superseded = /^Superseded by amendment/.test(String(row.archive_reason || ""));
    out.push({ at: toIso(row.archived_at), who: userName(row.archived_by_user_id), what: superseded ? "Archived: replaced by its amendment" : "Archived", before: "", after: row.archive_reason ? `reason: ${row.archive_reason}` : "", amendment: superseded });
  }

  // A signed study: up to and including the signature, and any later amendment.
  const signedAt = row.lifecycle_state === "finalized" && row.finalized_at ? new Date(toIso(row.finalized_at)).getTime() : null;
  const kept = out.filter((e) => signedAt === null || e.amendment || new Date(e.at).getTime() <= signedAt + 1000);
  kept.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));
  return kept.map((e) => ({ ...e, when: `${labLocalDate(e.at, true, tz)} ${timeZoneLabel(tz)}` }));
}

/** B33: "Edits before <date> were not recorded one by one." for a study saved before edits were listed, else null. */
export function studyEditsNotListed(sqlite: Sqlite, studyId: number, labId: number | null): string | null {
  if (!Number.isInteger(studyId) || studyId <= 0 || !labId) return null;
  const row = sqlite.prepare("SELECT edits_listed_from FROM studies WHERE id = ? AND lab_id = ?").get(studyId, labId) as any;
  return row ? editsNotListedSentence(sqlite, row, labId) : null;
}

/** What the study PDF prints, read for the study in this laboratory (never from the request body). */
export function attachChangeHistoryForPdf(sqlite: Sqlite, study: any, labId: number | null) {
  if (!study || typeof study !== "object") return;
  const id = Number(study.id);
  study._changeHistory = (Number.isInteger(id) && id > 0 && labId ? studyChangeHistory(sqlite, id, labId) : null) ?? undefined;
  study._changeHistorySigned = String(study.lifecycle_state || "") === "finalized";
  study._changeHistoryNote = study._changeHistory ? studyEditsNotListed(sqlite, id, labId) : null;
}
