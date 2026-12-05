// server/apiQcResults.ts
//
// QC results through the API (B27, 2026-12-04; owner pick of 2026-12-04, answer 1, both builds). Before this a
// laboratory's control results reached VeritaQC only typed in or read from a CSV or Excel file (B12). Now an analyzer's middleware
// or the laboratory's QC program sends them as they are run: POST /api/v1/labs/:id/qc-results with an organization's QC results
// key (server/apiKeys.ts, kind 'qc_results'; server/apiV1.ts lets that kind reach these three endpoints and nothing else).
//
// Every result goes through the file import's own checks, never a second copy of them (server/qcFileImport.ts planImport, with
// source "api"): its test, level, lot and analyzer are matched the way the lab's file imports remember names (qc_import_names); a
// duplicate of a run on file is a duplicate; a future time, a lot retired or on hold before the run, or a missing field is refused
// with the reason; a month whose review is signed, an inactive lot and a past expiration are noted. Ready results are stored and
// judged by storeReadyRuns, the file import's own storing, so the lab's rules in force on the run's date judge them, the run is on
// the Levey-Jennings chart, and a rejection needs its corrective action from a person in the app, exactly as now. A run says
// "Received through the API" and the key's name (qc_results.api_submission_id, qc_api_submissions.api_key_name), never a person.
//
// The sender's result id is required and unique in the laboratory once a result is stored, waiting or taken back
// (uq_qc_api_results_sender), so a resend is answered as a duplicate and never becomes a second run; middleware can retry safely
// and ask what became of a submission or a result id (the two GETs).
//
// A result whose names aren't matched yet waits, never lost, on VeritaQC's "Waiting to be matched" list for the lab's VeritaQC
// editors (GET .../qc/api-results/waiting). Matching a name there once is remembered for every later send (the file import's names,
// saved through saveNameChoices), and stores every waiting result that now matches (POST .../qc/api-results/match). A result
// still waiting after API_QC_WAITING_DAYS is dropped (status dropped, one audit row), and the list and the status say so.
// At most API_QC_WAITING_MAX wait in a laboratory at once; past that a new unmatched result is refused rather than held.
//
// A VeritaQC editor can take one submission back (POST .../qc/api-submissions/:id/take-back): its runs with no corrective action and
// in no review signed after they were stored are voided by the module's void (void_source 'import_undo', as an import's undo, so every
// reader that leaves a taken-back import out leaves these out too), and its results still waiting go with it.
//
// Security review (2026-12-04, fixes on top of the first commit):
//   - a result that names no analyzer is the same run as any run of its lot, day, time and value (qcFileImport.ts planImport), so the
//     same result sent twice under two ids, or an API copy of a typed run, is never stored twice; the matching path too
//   - a waiting result whose key was revoked (apiKeys.ts), expired or no longer reaches the laboratory is dropped with that reason
//     before the list is shown, matched, or added to, so a match never stores what such a key sent
//   - a key sends at most API_QC_RESULTS_PER_MINUTE results a minute, its organization API_QC_ORG_RESULTS_PER_MINUTE (429, counted in
//     results); a result_id the same key sent before gets its first answer back (as it stands now) and writes no row (resent_count);
//     the answers that stored nothing (refused, duplicate, dropped) are deleted after API_QC_ANSWER_KEEP_DAYS
//   - a duplicate's answer says only that it is already on file or already received: no run number, void reason or other key's ids
//   - /api/v1 has its own 512 KB JSON parser ahead of the app's 5 MB one (server/apiV1.ts apiV1BodyParsers, server/index.ts)
//
// Records: each submission writes one audit_log row (module veritaqc, entity qc_api_submission) under the key's name (user 0, no
// person); matching, dropping and taking back write theirs. Every request is on B19's use log (api_key_uses). No email to anyone.
//
// Who, in the app: the waiting list and matching need VeritaQC edit (view-only, a Staff login and anyone outside the lab refused);
// the submissions on file follow VeritaQC's own read rule as the imports on file do (qcRuns.ts qcReader). Veritas support reads and
// never matches or takes back (server/vlsSupport.ts). B24's import switch: a key is made by an organization's owner, who keeps every
// function, so sending through the API is outside the switches (/api/v1/ is a FUNCTION_PREFIX_EXCEPTION); matching and taking back
// in the app bring outside results in or take them out, so they are the import function for a seat (FUNCTION_ROUTES_NAMED), as the
// file import's names and undo are.
import crypto from "crypto";
import type { Express } from "express";
import { logAudit } from "./audit";
import { apiKeyLabs, apiKeyStatus, type PlanOk } from "./apiKeys";
import { labTimeZoneById, labTimeZoneOf } from "./dateLocal";
import { addedAfterReview, momentMs, qcReader, signedMonths, voidQcRun } from "./qcRuns";
import { ImportRefused, planImport, saveNameChoices, storeReadyRuns, undoPlanOf, type PlannedRow } from "./qcFileImport";
import { detectPhi } from "../shared/phiPatterns";
import { wallClock, type RawRun } from "../shared/qcImportRules";
import {
  API_QC_ANSWER_KEEP_DAYS, API_QC_MAX_BODY_BYTES, API_QC_MAX_RESULTS, API_QC_ORG_RESULTS_PER_MINUTE, API_QC_RESULT_FIELDS, API_QC_RESULT_ID_MAX,
  API_QC_RESULTS_PER_MINUTE, API_QC_TEXT_MAX, API_QC_UNIT_MAX, API_QC_WAITING_DAYS, API_QC_WAITING_MAX, type ApiQcStatus,
} from "../shared/apiAccess";

type Sqlite = any;
const DAY_MS = 86_400_000;

export class QcApiError extends Error {
  constructor(public status: number, public code: string, message: string, public extra: Record<string, unknown> = {}) { super(message); }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const FIELDS = new Set<string>(API_QC_RESULT_FIELDS);
const TEXT_FIELDS = ["result_id", "test", "level", "lot", "instrument", "unit", "result_time"] as const;
const shortField = (s: string) => (s.length > 80 ? `${s.slice(0, 80)}...` : s);

// ── Reading a request ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The whole request's checks, before anything is stored: its size, its shape, any field that isn't one a result carries (so nothing
 * else, patient data included, can ride along), and any text that looks like patient information. One failure refuses everything.
 */
export function readQcRequest(body: unknown, bodyBytes: number): unknown[] {
  if (bodyBytes > API_QC_MAX_BODY_BYTES) {
    throw new QcApiError(413, "BODY_TOO_LARGE", `The request is larger than ${API_QC_MAX_BODY_BYTES / 1024} KB. Nothing was stored; send the results in parts.`);
  }
  if (!isPlainObject(body)) throw new QcApiError(400, "BAD_REQUEST", 'Send JSON of the form { "results": [ ... ] } with Content-Type: application/json.');
  for (const k of Object.keys(body)) {
    if (k !== "results") throw new QcApiError(400, "UNKNOWN_FIELD", `"${shortField(k)}" isn't a field this endpoint takes; send only results. Nothing was stored.`, { field: shortField(k) });
  }
  const results = body.results;
  if (!Array.isArray(results)) throw new QcApiError(400, "BAD_REQUEST", 'results must be a list: { "results": [ ... ] }.');
  if (!results.length) throw new QcApiError(400, "BAD_REQUEST", "results is empty. Send at least one result.");
  if (results.length > API_QC_MAX_RESULTS) {
    throw new QcApiError(413, "TOO_MANY_RESULTS", `${results.length} results in one request; the most is ${API_QC_MAX_RESULTS}. Nothing was stored; send them in parts.`, { max: API_QC_MAX_RESULTS });
  }
  results.forEach((r, i) => {
    if (!isPlainObject(r)) throw new QcApiError(400, "BAD_REQUEST", `results[${i}] isn't an object with the result's fields. Nothing was stored.`, { field: `results[${i}]` });
    for (const k of Object.keys(r)) {
      if (!FIELDS.has(k)) {
        const field = `results[${i}].${shortField(k)}`;
        throw new QcApiError(400, "UNKNOWN_FIELD", `${field} isn't a field a result carries (${API_QC_RESULT_FIELDS.join(", ")}). Nothing was stored.`, { field });
      }
    }
    for (const k of TEXT_FIELDS) {
      const v = r[k];
      const found = typeof v === "string" ? detectPhi(v) : [];
      if (found.length) {
        throw new QcApiError(400, "PHI_REFUSED", `results[${i}].${k} looks like patient information (${found.join(", ").toLowerCase()}). A control result holds none. Nothing was stored.`, { field: `results[${i}].${k}`, labels: found });
      }
    }
  });
  return results;
}

interface Incoming {
  index: number;
  senderId: string | null;
  /** The result as sent, hashed: the same key sending the same id and content again gets its first answer back. */
  payloadHash: string;
  test: string; level: string; lot: string; instrument: string; unit: string | null;
  value: number | null;
  resultTime: string | null;
  when: { date: string; time: string } | null;
  refusal: string | null;
  // Worked out below.
  status?: ApiQcStatus | "ready" | "resent";
  /** This key's earlier refused or duplicate answer to the same id and content: judged again, and if it is still that, refreshed, not repeated. */
  prev?: any;
  reason?: string | null;
  planned?: PlannedRow;
  runId?: number | null;
}

const ISO_WITH_OFFSET = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/** When a result was run, on the laboratory's own clock, from ISO 8601 with its offset; or why it can't be read. */
export function readResultTime(raw: unknown, tz: string): { date: string; time: string } | { error: string } {
  const bad = { error: "result_time must be ISO 8601 with its offset, for example 2026-12-04T07:15:00-05:00 or 2026-12-04T12:15:00Z." };
  if (typeof raw !== "string") return raw == null || raw === "" ? { error: "result_time is required." } : bad;
  const m = ISO_WITH_OFFSET.exec(raw.trim());
  if (!m) return bad;
  const ms = Date.parse(raw.trim());
  if (!Number.isFinite(ms)) return bad;
  const off = m[7] === "Z" ? 0 : (m[7][0] === "-" ? -1 : 1) * (Number(m[7].slice(1, 3)) * 60 + Number(m[7].slice(4, 6)));
  if (Math.abs(off) > 14 * 60) return bad;
  // The written date and time must be a real one (no 2026-02-30 or 25:00): put the moment back on the offset it was written with.
  const back = new Date(ms + off * 60_000).toISOString();
  if (back.slice(0, 16) !== `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}` || (m[6] !== undefined && back.slice(17, 19) !== m[6])) {
    return { error: `result_time "${raw.trim().slice(0, 40)}" isn't a real date and time.` };
  }
  const wc = wallClock(ms, tz);
  if (wc.date < "2000-01-01") return { error: `result_time reads as ${wc.date}, which isn't a run date.` };
  return wc;
}

function textOf(v: unknown, name: string, max: number, required: boolean): { value: string } | { error: string } {
  if (v === undefined || v === null || (typeof v === "string" && !v.trim())) return required ? { error: `${name} is required.` } : { value: "" };
  if (typeof v !== "string") return { error: `${name} must be text.` };
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v)) return { error: `${name} holds a control character.` };
  const t = v.replace(/\s+/g, " ").trim();
  if (t.length > max) return { error: `${name} is longer than ${max} characters.` };
  return { value: t };
}

const payloadSha = (r: Record<string, unknown>) =>
  crypto.createHash("sha256").update(JSON.stringify(Object.keys(r).sort().map((k) => [k, r[k]]))).digest("hex");

/** One result's own fields, read; a result that can't be read is refused with every reason, alone (the others go on). */
function readOne(r: Record<string, unknown>, index: number, tz: string): Incoming {
  const reasons: string[] = [];
  const take = (x: { value: string } | { error: string }): string => ("error" in x ? (reasons.push(x.error), "") : x.value);
  let senderId: string | null = null;
  const rawId = r.result_id;
  if (typeof rawId === "number" && Number.isSafeInteger(rawId)) senderId = String(rawId);
  else if (typeof rawId === "number") reasons.push("result_id must be text or a whole number.");
  else {
    const t = take(textOf(rawId, "result_id", API_QC_RESULT_ID_MAX, true));
    senderId = t || null;
  }
  const test = take(textOf(r.test, "test", API_QC_TEXT_MAX, true));
  const level = take(textOf(r.level, "level", API_QC_TEXT_MAX, true));
  const lot = take(textOf(r.lot, "lot", API_QC_TEXT_MAX, true));
  const instrument = take(textOf(r.instrument, "instrument", API_QC_TEXT_MAX, false));
  const unit = take(textOf(r.unit, "unit", API_QC_UNIT_MAX, false)) || null;
  let value: number | null = null;
  if (typeof r.value === "number" && Number.isFinite(r.value)) value = Number(r.value.toPrecision(15));
  else reasons.push(r.value === undefined || r.value === null ? "value is required." : 'value must be a number (98.6, not "98.6").');
  const when = readResultTime(r.result_time, tz);
  if ("error" in when) reasons.push(when.error);
  return {
    index, senderId, payloadHash: payloadSha(r), test, level, lot, instrument, unit, value,
    // Kept as sent only when it reads as a time; any other text isn't stored.
    resultTime: "error" in when ? null : String(r.result_time).trim(),
    when: "error" in when ? null : when,
    refusal: reasons.length ? reasons.join(" ") : null,
  };
}

// ── What a result reads as ────────────────────────────────────────────────────────────────────────────────────────────────

export interface QcResultAnswer {
  index: number; result_id: string | null; status: ApiQcStatus; reason: string | null; run_id: number | null;
  verdict: "accepted" | "rejected" | null; rules: Array<{ rule: string; severity: string }>; needs_corrective_action: boolean;
  added_after_review: boolean; notes: string[]; waiting_until: string | null;
}

/** The last day a result received at this moment waits before it is dropped, on the laboratory's calendar. */
const waitingUntil = (receivedAt: string, tz: string) => wallClock(momentMs(receivedAt) + API_QC_WAITING_DAYS * DAY_MS, tz).date;

/** Each stored result row as the API answers it, read from what is on file now (a run voided since says so). */
export function resultAnswers(sqlite: Sqlite, labId: number, rows: any[], tz: string): QcResultAnswer[] {
  const runIds = rows.map((r) => r.qc_result_id).filter((x): x is number => !!x);
  const runs = new Map<number, any>();
  const rules = new Map<number, Array<{ rule: string; severity: string }>>();
  const withCa = new Set<number>();
  if (runIds.length) {
    const ids = JSON.stringify(runIds);
    for (const r of sqlite.prepare("SELECT id, control_lot_id, result_date, created_at, voided_at, void_source FROM qc_results WHERE lab_id = ? AND id IN (SELECT value FROM json_each(?))").all(labId, ids) as any[]) runs.set(r.id, r);
    for (const v of sqlite.prepare("SELECT qc_result_id, rule_code, severity FROM qc_rule_violations WHERE superseded_at IS NULL AND qc_result_id IN (SELECT value FROM json_each(?)) ORDER BY id").all(ids) as any[]) {
      (rules.get(v.qc_result_id) ?? rules.set(v.qc_result_id, []).get(v.qc_result_id)!).push({ rule: v.rule_code, severity: v.severity });
    }
    for (const c of sqlite.prepare("SELECT DISTINCT qc_result_id FROM qc_corrective_actions WHERE qc_result_id IN (SELECT value FROM json_each(?))").all(ids) as any[]) withCa.add(c.qc_result_id);
  }
  const months = signedMonths(sqlite, labId, Array.from(runs.values()).map((r) => r.control_lot_id));
  return rows.map((row) => {
    const run = row.qc_result_id ? runs.get(row.qc_result_id) : null;
    const fired = run ? rules.get(run.id) ?? [] : [];
    const rejected = fired.some((f) => f.severity === "rejection");
    const notes: string[] = (() => { try { return JSON.parse(row.notes_json || "[]"); } catch { return []; } })();
    if (run?.voided_at && row.status === "stored") notes.push("The run was voided in VeritaQC™ after it was stored; it no longer counts.");
    const stored = !!run && (row.status === "stored" || row.status === "taken_back");
    return {
      index: Number(row.position), result_id: row.sender_id ?? null, status: row.status as ApiQcStatus, reason: row.reason ?? null,
      run_id: run ? run.id : null,
      verdict: stored ? (rejected ? "rejected" : "accepted") : null,
      rules: stored ? fired : [],
      needs_corrective_action: stored && !run.voided_at && rejected && !withCa.has(run.id),
      added_after_review: stored && !run.voided_at && !!addedAfterReview(months, run),
      notes,
      waiting_until: row.status === "waiting" ? waitingUntil(row.received_at, tz) : null,
    };
  });
}

const countOf = (answers: Array<{ status: ApiQcStatus }>, statuses: ApiQcStatus[]) =>
  Object.fromEntries(statuses.map((s) => [s, answers.filter((a) => a.status === s).length])) as Record<ApiQcStatus, number>;

// ── Dropping results that waited too long ─────────────────────────────────────────────────────────────────────────────────

/** Results waiting longer than API_QC_WAITING_DAYS are dropped (nothing was ever stored from them); one audit row per laboratory and pass. */
export function dropStaleWaiting(sqlite: Sqlite, labId: number, now = new Date()): number {
  const cutoff = new Date(now.getTime() - API_QC_WAITING_DAYS * DAY_MS).toISOString();
  const stale = sqlite.prepare("SELECT id, sender_id, submission_id FROM qc_api_results WHERE lab_id = ? AND status = 'waiting' AND received_at < ? ORDER BY id").all(labId, cutoff) as any[];
  if (!stale.length) return 0;
  const at = now.toISOString();
  sqlite.prepare(
    `UPDATE qc_api_results SET status = 'dropped', settled_at = ?,
       reason = 'Not matched within ${API_QC_WAITING_DAYS} days of arriving, so it was dropped. Nothing was stored from it.'
     WHERE lab_id = ? AND status = 'waiting' AND received_at < ?`
  ).run(at, labId, cutoff);
  logAudit({
    userId: 0, ownerUserId: labOwner(sqlite, labId), module: "veritaqc", action: "update", entityType: "qc_api_results.dropped", entityId: labId,
    entityLabel: `${stale.length} QC result${stale.length === 1 ? "" : "s"} received through the API dropped after ${API_QC_WAITING_DAYS} days unmatched`,
    before: { status: "waiting" }, after: { lab_id: labId, status: "dropped", count: stale.length, results: stale.slice(0, 500).map((s) => ({ id: s.id, result_id: s.sender_id, submission_id: s.submission_id })) },
  });
  return stale.length;
}

const labOwner = (sqlite: Sqlite, labId: number): number => Number((sqlite.prepare("SELECT owner_user_id FROM labs WHERE id = ?").get(labId) as any)?.owner_user_id ?? 0);

/**
 * Security review: a result still waiting whose key was revoked, has expired, or no longer reaches this laboratory (it left the
 * organization, or isn't one of the key's chosen labs) is dropped with that reason, so nobody's match stores it and the sender's
 * status says why. Revoking drops a key's waiting results at once (apiKeys.ts); this catches the rest before every list, match and send.
 */
export function dropWaitingFromKeysThatCantSend(sqlite: Sqlite, labId: number, planOk: PlanOk, now = new Date()): number {
  const keyIds = sqlite.prepare(
    `SELECT DISTINCT s.api_key_id AS id FROM qc_api_results r JOIN qc_api_submissions s ON s.id = r.submission_id WHERE r.lab_id = ? AND r.status = 'waiting'`
  ).all(labId) as { id: number }[];
  let dropped = 0;
  for (const { id } of keyIds) {
    const key = sqlite.prepare("SELECT * FROM api_keys WHERE id = ?").get(id) as any;
    const org = key ? sqlite.prepare("SELECT id FROM organizations WHERE id = ?").get(key.organization_id) : null;
    const state = key ? apiKeyStatus(key, now.getTime()) : null;
    const why = !key ? "the key that sent it no longer exists"
      : !org ? "the organization of the key that sent it no longer exists"
      : state === "revoked" ? "the key that sent it was revoked"
      : state === "expired" ? "the key that sent it has expired"
      : !apiKeyLabs(sqlite, key, planOk).some((l) => l.id === labId) ? "the key that sent it no longer reaches this laboratory"
      : null;
    if (!why) continue;
    const rows = sqlite.prepare(
      `SELECT r.id, r.sender_id, r.submission_id FROM qc_api_results r JOIN qc_api_submissions s ON s.id = r.submission_id
        WHERE r.lab_id = ? AND r.status = 'waiting' AND s.api_key_id = ? ORDER BY r.id`
    ).all(labId, id) as any[];
    const drop = sqlite.prepare("UPDATE qc_api_results SET status = 'dropped', settled_at = ?, reason = ? WHERE id = ? AND status = 'waiting'");
    for (const r of rows) drop.run(now.toISOString(), `Dropped because ${why}. Nothing was stored from it.`, r.id);
    logAudit({
      userId: 0, ownerUserId: labOwner(sqlite, labId), module: "veritaqc", action: "update", entityType: "qc_api_results.dropped", entityId: labId,
      entityLabel: `${rows.length} QC result${rows.length === 1 ? "" : "s"} waiting to be matched dropped: ${why}`,
      before: { status: "waiting" }, after: { lab_id: labId, status: "dropped", why, api_key_id: id, count: rows.length, results: rows.slice(0, 500).map((r) => ({ id: r.id, result_id: r.sender_id, submission_id: r.submission_id })) },
    });
    dropped += rows.length;
  }
  return dropped;
}

let lastAnswerPrune = 0;
/** The answers that stored nothing (refused, duplicate, dropped) go after API_QC_ANSWER_KEEP_DAYS, once a day at most; rows of stored runs stay. */
export function pruneSettledAnswers(sqlite: Sqlite, now = new Date(), force = false): number {
  if (!force && now.getTime() - lastAnswerPrune < DAY_MS) return 0;
  lastAnswerPrune = now.getTime();
  const cutoff = new Date(now.getTime() - API_QC_ANSWER_KEEP_DAYS * DAY_MS).toISOString();
  return Number(sqlite.prepare(
    "DELETE FROM qc_api_results WHERE status IN ('refused', 'duplicate', 'dropped') AND COALESCE(settled_at, received_at) < ?"
  ).run(cutoff).changes);
}

// ── Results a minute (security review): counted in results, per key and per organization, in memory as B19's limits are ──
const RESULT_WINDOW_MS = 60_000;
type ResultWindow = { start: number; count: number };
const resultsByKey = new Map<number, ResultWindow>();
const resultsByOrg = new Map<number, ResultWindow>();
function windowOf(map: Map<number, ResultWindow>, id: number, now: number): ResultWindow {
  let w = map.get(id);
  if (!w || now - w.start >= RESULT_WINDOW_MS) { map.delete(id); w = { start: now, count: 0 }; map.set(id, w); }
  for (const [k, v] of map) { if (now - v.start < RESULT_WINDOW_MS && map.size <= 10_000) break; map.delete(k); }
  return w;
}
/** Takes n results from the key's and its organization's minute, or says how long to wait (neither is charged then). */
export function takeResultBudget(keyId: number, orgId: number, n: number, now = Date.now()): { ok: true } | { ok: false; retryAfter: number; error: string } {
  const k = windowOf(resultsByKey, keyId, now), o = windowOf(resultsByOrg, orgId, now);
  const wait = (w: ResultWindow) => Math.max(1, Math.ceil((w.start + RESULT_WINDOW_MS - now) / 1000));
  if (k.count + n > API_QC_RESULTS_PER_MINUTE) {
    return { ok: false, retryAfter: wait(k), error: `This key may send ${API_QC_RESULTS_PER_MINUTE.toLocaleString("en-US")} results a minute; ${k.count.toLocaleString("en-US")} were sent this minute. Nothing was stored. Wait ${wait(k)} seconds.` };
  }
  if (o.count + n > API_QC_ORG_RESULTS_PER_MINUTE) {
    return { ok: false, retryAfter: wait(o), error: `Your organization's QC results keys may send ${API_QC_ORG_RESULTS_PER_MINUTE.toLocaleString("en-US")} results a minute between them. Nothing was stored. Wait ${wait(o)} seconds.` };
  }
  k.count += n; o.count += n;
  return { ok: true };
}

// ── Receiving a submission ────────────────────────────────────────────────────────────────────────────────────────────────

export interface ReceiveContext {
  lab: { id: number; lab_name: string | null; clia_number: string | null; time_zone: string | null; organization_id: number };
  key: { id: number; name: string; organization_id: number; kind?: string };
  results: unknown[];
  ip: string | null;
  planOk: PlanOk;
  now?: Date;
}

/** Stores, holds or refuses each result of one request, in one transaction, and answers what became of each. */
export function receiveQcResults(sqlite: Sqlite, ctx: ReceiveContext) {
  const now = ctx.now ?? new Date();
  const at = now.toISOString();
  const labId = ctx.lab.id;
  const tz = labTimeZoneOf(ctx.lab);
  const ins = sqlite.prepare(
    `INSERT INTO qc_api_results (submission_id, lab_id, position, sender_id, test_text, level_text, lot_text, instrument_text, unit, result_value, result_time,
       run_date, run_time, status, reason, notes_json, qc_result_id, received_at, payload_sha256)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const reused = new Map<number, number>(); // a result's index -> the earlier row (id) whose answer it gets back
  const submissionId: number = sqlite.transaction(() => {
    dropStaleWaiting(sqlite, labId, now);
    dropWaitingFromKeysThatCantSend(sqlite, labId, ctx.planOk, now);
    pruneSettledAnswers(sqlite, now);
    const subId = Number(sqlite.prepare(
      "INSERT INTO qc_api_submissions (lab_id, organization_id, api_key_id, api_key_name, received_at, result_count) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(labId, ctx.key.organization_id, ctx.key.id, ctx.key.name, at, ctx.results.length).lastInsertRowid);
    const items = ctx.results.map((r, i) => readOne(r as Record<string, unknown>, i, tz));

    // What this laboratory already holds for these ids: the row that holds an id (stored, waiting or taken back), and this key's own
    // earlier answers (security review). The same key sending an id it holds gets that answer back, as it stands now, and writes no row.
    // The same key sending again the same id and content it was refused for, or answered duplicate, is judged again (a time that was in
    // the future may not be now): still refused or duplicate, its earlier row is refreshed and no row is written; stored or waiting now,
    // it is recorded. Another key's id is a duplicate, named without its ids. Earlier in this request: a duplicate.
    const ids = Array.from(new Set(items.map((it) => it.senderId).filter((x): x is string => !!x)));
    const holding = new Map<string, any>();
    const ownEarlier = new Map<string, any[]>();
    if (ids.length) {
      for (const t of sqlite.prepare(
        `SELECT r.*, s.api_key_id FROM qc_api_results r JOIN qc_api_submissions s ON s.id = r.submission_id
          WHERE r.lab_id = ? AND r.sender_id IN (SELECT value FROM json_each(?)) ORDER BY r.id DESC`
      ).all(labId, JSON.stringify(ids)) as any[]) {
        if ((t.status === "stored" || t.status === "waiting" || t.status === "taken_back") && !holding.has(t.sender_id)) holding.set(t.sender_id, t);
        if (Number(t.api_key_id) === Number(ctx.key.id)) (ownEarlier.get(t.sender_id) ?? ownEarlier.set(t.sender_id, []).get(t.sender_id)!).push(t);
      }
    }
    const bump = sqlite.prepare("UPDATE qc_api_results SET resent_count = resent_count + 1, last_resent_at = ? WHERE id = ?");
    const refresh = sqlite.prepare("UPDATE qc_api_results SET reason = ?, resent_count = resent_count + 1, last_resent_at = ? WHERE id = ?");
    const firstAt = new Map<string, number>();
    const toPlan: Incoming[] = [];
    for (const it of items) {
      const hold = it.senderId ? holding.get(it.senderId) : undefined;
      if (it.senderId && !firstAt.has(it.senderId)) {
        if (hold && Number(hold.api_key_id) === Number(ctx.key.id)) { it.status = "resent"; reused.set(it.index, hold.id); bump.run(at, hold.id); firstAt.set(it.senderId, it.index); continue; }
        if (!hold) it.prev = (ownEarlier.get(it.senderId) ?? []).find((e) => (e.status === "refused" || e.status === "duplicate") && e.payload_sha256 === it.payloadHash);
      }
      if (it.refusal) { it.status = "refused"; it.reason = it.refusal; continue; }
      if (hold) {
        it.status = "duplicate";
        it.reason = `result_id ${it.senderId} was already received by this laboratory from another of your organization's systems, so it isn't stored again.`;
        continue;
      }
      const first = firstAt.get(it.senderId!);
      if (first !== undefined) { it.status = "duplicate"; it.reason = `result_id ${it.senderId} is also results[${first}] of this request. It isn't stored twice.`; continue; }
      firstAt.set(it.senderId!, it.index);
      toPlan.push(it);
    }

    // The file import's checks and matching (planImport), then its storing (storeReadyRuns).
    const raws: RawRun[] = toPlan.map((it) => ({
      row: it.index, column: null, instrument: it.instrument, analyte: it.test, level: it.level, lot: it.lot,
      when: it.when!, value: { value: it.value! }, operator: null, comment: null,
    }));
    const plan = raws.length ? planImport(sqlite, labId, raws, tz, now, { source: "api", twin: (row) => `results[${row}] of this request` }) : null;
    let room = API_QC_WAITING_MAX - Number((sqlite.prepare("SELECT COUNT(*) AS n FROM qc_api_results WHERE lab_id = ? AND status = 'waiting'").get(labId) as any).n);
    (plan?.rows ?? []).forEach((pr, j) => {
      const it = toPlan[j];
      it.planned = pr;
      if (pr.outcome === "ready") it.status = "ready";
      else if (pr.outcome === "duplicate") { it.status = "duplicate"; it.reason = pr.reason; }
      else if (pr.needs_match && room > 0) { room--; it.status = "waiting"; it.reason = pr.reason; }
      else if (pr.needs_match) { it.status = "refused"; it.reason = `${pr.reason} ${API_QC_WAITING_MAX.toLocaleString("en-US")} results are already waiting to be matched in this laboratory, so this one isn't held. Match the waiting results in VeritaQC™, then send it again.`; }
      else { it.status = "refused"; it.reason = pr.reason; }
    });
    const stored = plan ? storeReadyRuns(sqlite, labId, plan.rows, at, () => ({ api: { submissionId: subId } })) : [];
    const byIndex = new Map(stored.map((s) => [s.row.row, s]));
    for (const it of toPlan) {
      if (it.status !== "ready") continue;
      const s = byIndex.get(it.index)!;
      it.status = "stored"; it.reason = null; it.runId = s.id;
    }
    for (const it of items) {
      if (it.status === "resent") continue;
      if (it.prev && it.prev.status === it.status) {
        refresh.run(it.reason ?? null, at, it.prev.id);
        reused.set(it.index, it.prev.id);
        it.status = "resent";
        continue;
      }
      const pr = it.planned;
      const notes = it.status === "stored" ? pr?.notes ?? [] : [];
      ins.run(
        subId, labId, it.index, it.senderId, it.test || null, it.level || null, it.lot || null, it.instrument || null, it.unit, it.value, it.resultTime,
        it.when?.date ?? null, it.when?.time ?? null, it.status, it.reason ?? null, JSON.stringify(notes), it.runId ?? null, at, it.payloadHash,
      );
    }
    const c = { stored: 0, duplicate: 0, waiting: 0, refused: 0 };
    for (const it of items) if (it.status !== "resent") c[it.status as keyof typeof c]++;
    sqlite.prepare("UPDATE qc_api_submissions SET stored_count = ?, duplicate_count = ?, waiting_count = ?, refused_count = ? WHERE id = ?").run(c.stored, c.duplicate, c.waiting, c.refused, subId);
    // The lab's audit log: one row for the submission, under the key's name (no person sent it).
    logAudit({
      userId: 0, ownerUserId: labOwner(sqlite, labId), module: "veritaqc", action: "create", entityType: "qc_api_submission", entityId: subId,
      entityLabel: `QC results received through the API from key "${ctx.key.name}": ${c.stored} stored, ${c.waiting} waiting to be matched, ${c.refused} refused, ${c.duplicate} duplicate${reused.size ? `, ${reused.size} sent before` : ""}`,
      after: {
        lab_id: labId, received_through: "api", api_key: { id: ctx.key.id, name: ctx.key.name }, organization_id: ctx.key.organization_id, received_at: at,
        results: items.length, ...c, sent_before: reused.size, run_ids: stored.map((s) => s.id).slice(0, 500),
        rejected: stored.filter((s) => s.judged.requires_corrective_action).length,
      },
      ipAddress: ctx.ip ?? undefined,
    });
    return subId;
  })();
  // The answer: what this submission recorded, and for a result_id sent before, the answer it got then as it stands now.
  const written = submissionAnswer(sqlite, labId, submissionId, tz, { includeLater: true });
  const again = Array.from(reused.entries());
  const rowById = new Map((again.length ? sqlite.prepare("SELECT * FROM qc_api_results WHERE lab_id = ? AND id IN (SELECT value FROM json_each(?))").all(labId, JSON.stringify(again.map(([, id]) => id))) as any[] : []).map((r) => [r.id, r]));
  const againAnswers = resultAnswers(sqlite, labId, again.map(([, id]) => rowById.get(id)), tz).map((a, i) => ({ ...a, index: again[i][0] }));
  const results = [...written.results, ...againAnswers].sort((a, b) => a.index - b.index);
  const { taken_back_at: _t, ...rest } = written;
  return { ...rest, counts: { ...countOf(results, ["stored", "duplicate", "waiting", "refused", "dropped", "taken_back"]), sent_before: again.length }, results };
}

/** A submission as the API answers it: as it stands now. */
export function submissionAnswer(sqlite: Sqlite, labId: number, submissionId: number, tz: string, opts: { includeLater: boolean }) {
  const sub = sqlite.prepare("SELECT * FROM qc_api_submissions WHERE id = ? AND lab_id = ?").get(submissionId, labId) as any;
  const lab = sqlite.prepare("SELECT id, lab_name, clia_number FROM labs WHERE id = ?").get(labId) as any;
  const rows = sqlite.prepare("SELECT * FROM qc_api_results WHERE submission_id = ? AND lab_id = ? ORDER BY position, id").all(submissionId, labId) as any[];
  const results = resultAnswers(sqlite, labId, rows, tz);
  const counts = opts.includeLater
    ? countOf(results, ["stored", "duplicate", "waiting", "refused", "dropped", "taken_back"])
    : countOf(results, ["stored", "duplicate", "waiting", "refused"]);
  return {
    submission_id: sub.id, received_at: sub.received_at,
    lab: { id: lab.id, name: lab.lab_name || lab.clia_number || `Laboratory ${lab.id}`, clia_number: lab.clia_number ?? null },
    counts, ...(opts.includeLater ? { taken_back_at: sub.taken_back_at ?? null } : {}), results,
  };
}

// ── The waiting list and matching ─────────────────────────────────────────────────────────────────────────────────────────

function waitingRows(sqlite: Sqlite, labId: number): any[] {
  return sqlite.prepare(
    `SELECT r.*, s.api_key_name FROM qc_api_results r JOIN qc_api_submissions s ON s.id = r.submission_id
      WHERE r.lab_id = ? AND r.status = 'waiting' ORDER BY r.received_at, r.id LIMIT ?`
  ).all(labId, API_QC_WAITING_MAX) as any[];
}

function planWaiting(sqlite: Sqlite, labId: number, rows: any[], tz: string, now: Date) {
  const raws: RawRun[] = rows.map((r, i) => ({
    row: i, column: null, instrument: r.instrument_text || "", analyte: r.test_text || "", level: r.level_text || "", lot: r.lot_text || "",
    when: { date: r.run_date, time: r.run_time }, value: { value: Number(r.result_value) }, operator: null, comment: null,
  }));
  return planImport(sqlite, labId, raws, tz, now, { source: "api", twin: () => "another result waiting to be matched" });
}

/** VeritaQC's "Waiting to be matched" list: each result, why it waits, and the names a person chooses (the file import's chooser). */
export function waitingList(sqlite: Sqlite, labId: number, planOk: PlanOk, now = new Date()) {
  const tz = labTimeZoneById(sqlite, labId);
  dropStaleWaiting(sqlite, labId, now);
  dropWaitingFromKeysThatCantSend(sqlite, labId, planOk, now);
  const rows = waitingRows(sqlite, labId);
  const plan = rows.length ? planWaiting(sqlite, labId, rows, tz, now) : null;
  const since = new Date(now.getTime() - API_QC_WAITING_DAYS * DAY_MS).toISOString();
  const dropped = sqlite.prepare(
    `SELECT r.id, r.sender_id, r.test_text, r.level_text, r.lot_text, r.instrument_text, r.result_value, r.unit, r.run_date, r.run_time, r.received_at, r.settled_at, r.reason, s.api_key_name
       FROM qc_api_results r JOIN qc_api_submissions s ON s.id = r.submission_id
      WHERE r.lab_id = ? AND r.status = 'dropped' AND r.settled_at >= ? ORDER BY r.settled_at DESC, r.id DESC LIMIT 200`
  ).all(labId, since) as any[];
  return {
    waiting_days: API_QC_WAITING_DAYS, waiting_max: API_QC_WAITING_MAX, time_zone: tz,
    rows: rows.map((r, i) => {
      const pr = plan!.rows[i];
      return {
        id: r.id, result_id: r.sender_id, key_name: r.api_key_name, submission_id: r.submission_id, received_at: r.received_at, waiting_until: waitingUntil(r.received_at, tz),
        test: r.test_text, level: r.level_text, lot: r.lot_text, instrument: r.instrument_text, unit: r.unit, value: r.result_value, run_date: r.run_date, run_time: r.run_time,
        now: pr.outcome === "ready" ? "matches" : pr.outcome === "duplicate" ? "duplicate" : pr.needs_match ? "waiting" : "refused",
        reason: pr.outcome === "ready" ? "Matches now. It is stored when you choose Store what matches." : pr.reason,
      };
    }),
    names: plan?.names ?? [],
    dropped: dropped.map((d) => ({
      id: d.id, result_id: d.sender_id, key_name: d.api_key_name, test: d.test_text, level: d.level_text, lot: d.lot_text, instrument: d.instrument_text,
      value: d.result_value, unit: d.unit, run_date: d.run_date, run_time: d.run_time, received_at: d.received_at, dropped_at: d.settled_at, reason: d.reason,
    })),
  };
}

/** Stores every waiting result that matches now; settles the ones that became duplicates or can't be stored; the rest keep waiting. */
export function storeWhatMatches(sqlite: Sqlite, labId: number, planOk: PlanOk, who: { userId: number; name: string }, now = new Date()) {
  const tz = labTimeZoneById(sqlite, labId);
  const at = now.toISOString();
  return sqlite.transaction(() => {
    dropStaleWaiting(sqlite, labId, now);
    dropWaitingFromKeysThatCantSend(sqlite, labId, planOk, now);
    const rows = waitingRows(sqlite, labId);
    if (!rows.length) return { stored: 0, duplicate: 0, refused: 0, still_waiting: 0, run_ids: [] as number[], rejected: 0 };
    const plan = planWaiting(sqlite, labId, rows, tz, now);
    const stored = storeReadyRuns(sqlite, labId, plan.rows, at, (pr) => ({ api: { submissionId: Number(rows[pr.row].submission_id) } }));
    const byRow = new Map(stored.map((s) => [s.row.row, s]));
    const settle = sqlite.prepare("UPDATE qc_api_results SET status = ?, reason = ?, notes_json = ?, qc_result_id = ?, settled_at = ?, settled_by_user_id = ?, settled_by_name = ? WHERE id = ? AND status = 'waiting'");
    const keep = sqlite.prepare("UPDATE qc_api_results SET reason = ? WHERE id = ? AND status = 'waiting'");
    const c = { stored: 0, duplicate: 0, refused: 0, still_waiting: 0 };
    plan.rows.forEach((pr, i) => {
      const row = rows[i];
      if (pr.outcome === "ready") {
        const s = byRow.get(i)!;
        settle.run("stored", null, JSON.stringify(pr.notes), s.id, at, who.userId, who.name, row.id); c.stored++;
      } else if (pr.outcome === "duplicate") { settle.run("duplicate", pr.reason, "[]", null, at, who.userId, who.name, row.id); c.duplicate++; }
      else if (pr.needs_match) { keep.run(pr.reason, row.id); c.still_waiting++; }
      else { settle.run("refused", pr.reason, "[]", null, at, who.userId, who.name, row.id); c.refused++; }
    });
    return { ...c, run_ids: stored.map((s) => s.id), rejected: stored.filter((s) => s.judged.requires_corrective_action).length };
  })();
}

// ── Submissions on file, and taking one back ──────────────────────────────────────────────────────────────────────────────

export function submissionsOnFile(sqlite: Sqlite, labId: number) {
  const subs = sqlite.prepare("SELECT * FROM qc_api_submissions WHERE lab_id = ? ORDER BY id DESC LIMIT 200").all(labId) as any[];
  if (!subs.length) return [];
  const now = new Map<number, Record<string, number>>();
  for (const r of sqlite.prepare(
    "SELECT submission_id, status, COUNT(*) AS n FROM qc_api_results WHERE lab_id = ? AND submission_id IN (SELECT value FROM json_each(?)) GROUP BY submission_id, status"
  ).all(labId, JSON.stringify(subs.map((s) => s.id))) as any[]) {
    const m = now.get(r.submission_id) ?? {};
    m[r.status] = Number(r.n);
    now.set(r.submission_id, m);
  }
  const missingCa = new Map<number, number>((sqlite.prepare(
    `SELECT r.api_submission_id AS id, SUM(CASE WHEN EXISTS (SELECT 1 FROM qc_rule_violations v WHERE v.qc_result_id = r.id AND v.severity = 'rejection' AND v.superseded_at IS NULL)
              AND NOT EXISTS (SELECT 1 FROM qc_corrective_actions ca WHERE ca.qc_result_id = r.id) THEN 1 ELSE 0 END) AS n
       FROM qc_results r WHERE r.lab_id = ? AND r.api_submission_id IS NOT NULL AND r.voided_at IS NULL GROUP BY r.api_submission_id`
  ).all(labId) as any[]).map((r) => [r.id, Number(r.n) || 0]));
  return subs.map((s) => ({
    id: s.id, key_name: s.api_key_name, received_at: s.received_at, results: s.result_count,
    answered: { stored: s.stored_count, duplicate: s.duplicate_count, waiting: s.waiting_count, refused: s.refused_count },
    now: { stored: 0, duplicate: 0, waiting: 0, refused: 0, dropped: 0, taken_back: 0, ...(now.get(s.id) ?? {}) },
    missing_corrective_action: missingCa.get(s.id) ?? 0,
    taken_back_at: s.taken_back_at, taken_back_by_name: s.taken_back_by_name, take_back_reason: s.take_back_reason, taken_back_count: s.taken_back_count,
  }));
}

function takeBackPlan(sqlite: Sqlite, labId: number, subId: number) {
  const runs = undoPlanOf(sqlite, labId, "api_submission_id", subId);
  const waiting = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM qc_api_results WHERE submission_id = ? AND lab_id = ? AND status = 'waiting'").get(subId, labId) as any).n);
  return { goes: runs.goes, stays: runs.stays, waiting };
}

export function submissionDetail(sqlite: Sqlite, labId: number, subId: number) {
  const sub = sqlite.prepare("SELECT * FROM qc_api_submissions WHERE id = ? AND lab_id = ?").get(subId, labId) as any;
  if (!sub) return null;
  const tz = labTimeZoneById(sqlite, labId);
  const rows = sqlite.prepare("SELECT * FROM qc_api_results WHERE submission_id = ? AND lab_id = ? ORDER BY position, id").all(subId, labId) as any[];
  const answers = resultAnswers(sqlite, labId, rows, tz);
  const lots = new Map<number, any>();
  const runIds = rows.map((r) => r.qc_result_id).filter(Boolean);
  if (runIds.length) {
    for (const r of sqlite.prepare(
      "SELECT r.id, l.analyte, l.level, l.lot_number, r.instrument, r.voided_at FROM qc_results r JOIN qc_control_lots l ON l.id = r.control_lot_id WHERE r.lab_id = ? AND r.id IN (SELECT value FROM json_each(?))"
    ).all(labId, JSON.stringify(runIds)) as any[]) lots.set(r.id, r);
  }
  const plan = takeBackPlan(sqlite, labId, subId);
  return {
    submission: {
      id: sub.id, key_name: sub.api_key_name, received_at: sub.received_at, results: sub.result_count,
      taken_back_at: sub.taken_back_at, taken_back_by_name: sub.taken_back_by_name, take_back_reason: sub.take_back_reason, taken_back_count: sub.taken_back_count,
    },
    results: rows.map((r, i) => {
      const run = r.qc_result_id ? lots.get(r.qc_result_id) : null;
      return {
        ...answers[i], test: r.test_text, level: r.level_text, lot: r.lot_text, instrument: r.instrument_text, unit: r.unit, value: r.result_value,
        run_date: r.run_date, run_time: r.run_time, matched_by: r.status === "stored" && r.settled_by_name ? r.settled_by_name : null,
        stored_as: run ? { analyte: run.analyte, level: run.level, lot: run.lot_number, instrument: run.instrument, voided: !!run.voided_at } : null,
      };
    }),
    take_back: { will_void: plan.goes.length, waiting: plan.waiting, stays: plan.stays },
  };
}

export function takeBackSubmission(sqlite: Sqlite, labId: number, subId: number, who: { userId: number; name: string }, reason: string, expectedVoid: number | undefined) {
  const at = new Date().toISOString();
  return sqlite.transaction(() => {
    const sub = sqlite.prepare("SELECT * FROM qc_api_submissions WHERE id = ? AND lab_id = ?").get(subId, labId) as any;
    if (!sub) throw new ImportRefused("That submission isn't in this lab.", "NOT_FOUND", 404);
    if (sub.taken_back_at) throw new ImportRefused("This submission was already taken back.", "ALREADY_TAKEN_BACK", 409);
    const p = takeBackPlan(sqlite, labId, subId);
    if (expectedVoid !== undefined && expectedVoid !== p.goes.length) throw new ImportRefused("What would be taken back has changed. Look at it again.", "COUNT_CHANGED", 409, { will_void: p.goes.length });
    if (!p.goes.length && !p.waiting) throw new ImportRefused("No run of this submission can be taken back, and none of its results is waiting.", "NOTHING_TO_TAKE_BACK", 409, { stays: p.stays });
    for (const r of p.goes) voidQcRun(sqlite, r.id, who.userId, `API submission #${subId} taken back: ${reason}`, "import_undo");
    const mark = sqlite.prepare("UPDATE qc_api_results SET status = 'taken_back', settled_at = ?, settled_by_user_id = ?, settled_by_name = ? WHERE id = ?");
    for (const r of sqlite.prepare("SELECT id FROM qc_api_results WHERE submission_id = ? AND lab_id = ? AND status = 'waiting'").all(subId, labId) as any[]) mark.run(at, who.userId, who.name, r.id);
    const gone = new Set(p.goes.map((g: any) => g.id));
    for (const r of sqlite.prepare("SELECT id, qc_result_id FROM qc_api_results WHERE submission_id = ? AND lab_id = ? AND status = 'stored'").all(subId, labId) as any[]) {
      if (gone.has(r.qc_result_id)) mark.run(at, who.userId, who.name, r.id);
    }
    sqlite.prepare("UPDATE qc_api_submissions SET taken_back_at = ?, taken_back_by_user_id = ?, taken_back_by_name = ?, take_back_reason = ?, taken_back_count = ? WHERE id = ? AND lab_id = ?")
      .run(at, who.userId, who.name, reason, p.goes.length, subId, labId);
    return { sub, voided: p.goes.length, waiting: p.waiting, stays: p.stays };
  })();
}

// ── Routes in the app ─────────────────────────────────────────────────────────────────────────────────────────────────────

export function registerQcApiResultRoutes(app: Express, deps: {
  authMiddleware: any; labScopeMiddleware: any; requireWriteAccess: any; requireModuleEdit: (mod: string) => any; sqlite: () => Sqlite;
  resolveLabMapInstrument: (sqlite: any, labId: number, id: any) => any; planOk: PlanOk;
}) {
  const { authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit, resolveLabMapInstrument } = deps;
  const sqlite = deps.sqlite;
  // The waiting list is for the lab's VeritaQC editors; matching and taking back are writes. The submissions follow VeritaQC's read rule.
  const editors = [authMiddleware, labScopeMiddleware, requireModuleEdit("veritaqc")];
  const edit = [authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit("veritaqc")];
  const read = [authMiddleware, labScopeMiddleware, qcReader(sqlite)];
  const userName = (userId: number): string => {
    const u = sqlite().prepare("SELECT name, email FROM users WHERE id = ?").get(userId) as any;
    return (u?.name && String(u.name).trim()) || u?.email || `user ${userId}`;
  };
  const audit = (req: any, action: "create" | "update", entityType: string, entityId: number, label: string, before: any, after: any) => logAudit({
    userId: req.userId, ownerUserId: req.scope?.lab?.owner_user_id ?? req.userId, module: "veritaqc", action, entityType, entityId, entityLabel: label,
    before: before ?? undefined, after: { ...(after ?? {}), lab_id: req.scope.labId }, ipAddress: req.ip,
  });
  const refusing = (fn: (req: any, res: any) => any) => (req: any, res: any) => {
    try { return fn(req, res); } catch (e: any) {
      if (e instanceof ImportRefused) return res.status(e.status).json({ error: e.message, code: e.code, ...e.extra });
      console.error("[qc/api-results]", e?.message || e);
      if (!res.headersSent) res.status(500).json({ error: "That didn't work. Try again." });
    }
  };

  app.get("/api/labs/:labId/qc/api-results/waiting", ...editors, refusing((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ ...waitingList(sqlite(), req.scope.labId, deps.planOk), can_match: !req.scope.viaVlsSupport });
  }));

  // Remember the names a person chose (the file import's names), then store every waiting result that matches now. With no choices
  // it only checks again (after a lot was added on VeritaQC, say).
  app.post("/api/labs/:labId/qc/api-results/match", ...edit, refusing((req, res) => {
    const list: any[] = Array.isArray(req.body?.choices) ? req.body.choices : [];
    if (list.length > 2000) throw new ImportRefused("Choose 2,000 names at most at once.", "TOO_MANY_CHOICES");
    const labId: number = req.scope.labId, who = { userId: req.userId, name: userName(req.userId) };
    if (list.length) {
      const kept = saveNameChoices(sqlite(), labId, list, req.userId, who.name, resolveLabMapInstrument, { noAnalyzer: true });
      audit(req, "update", "qc_import_names", labId, `QC names chosen on the API waiting list: ${kept.length}`, null,
        { from: "api_waiting_list", choices: kept.slice(0, 200).map((k) => ({ kind: k.kind, sent: k.text, for: k.contextLabel, means: k.target, map_instrument_id: k.mapId })) });
    }
    const out = storeWhatMatches(sqlite(), labId, deps.planOk, who);
    if (out.stored || out.duplicate || out.refused) {
      audit(req, "update", "qc_api_results.match", labId,
        `QC results received through the API, matched: ${out.stored} stored, ${out.duplicate} duplicate, ${out.refused} couldn't be stored, ${out.still_waiting} still waiting`,
        null, { stored: out.stored, duplicate: out.duplicate, refused: out.refused, still_waiting: out.still_waiting, run_ids: out.run_ids.slice(0, 500), need_corrective_action: out.rejected });
    }
    res.json({ ok: true, ...out, ...waitingList(sqlite(), labId, deps.planOk) });
  }));

  app.get("/api/labs/:labId/qc/api-submissions", ...read, (req: any, res) => {
    res.json({ submissions: submissionsOnFile(sqlite(), req.scope.labId), waiting_days: API_QC_WAITING_DAYS });
  });

  app.get("/api/labs/:labId/qc/api-submissions/:id", ...read, (req: any, res) => {
    const id = Number(req.params.id);
    const d = Number.isInteger(id) && id > 0 ? submissionDetail(sqlite(), req.scope.labId, id) : null;
    if (!d) return res.status(404).json({ error: "That submission isn't in this lab." });
    res.json(d);
  });

  app.post("/api/labs/:labId/qc/api-submissions/:id/take-back", ...edit, refusing((req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new ImportRefused("That submission isn't in this lab.", "NOT_FOUND", 404);
    const reason = String(req.body?.reason ?? "").trim();
    if (!reason || reason.length > 500) throw new ImportRefused("Say why the submission is taken back, in 500 characters or fewer.", "REASON_REQUIRED");
    const phi = detectPhi(reason);
    if (phi.length) throw new ImportRefused("The reason looks like patient information. Reword it.", "PHI_REFUSED", 400, { field: "reason", labels: phi });
    const expected = req.body?.expected_void === undefined ? undefined : Number(req.body.expected_void);
    const who = { userId: req.userId, name: userName(req.userId) };
    const out = takeBackSubmission(sqlite(), req.scope.labId, id, who, reason, expected);
    audit(req, "update", "qc_api_submission.take_back", id,
      `QC results received through the API from key "${out.sub.api_key_name}", submission #${id}, taken back: ${out.voided} runs voided, ${out.waiting} waiting results withdrawn, ${out.stays.length} stay`,
      { taken_back_at: null }, { voided: out.voided, waiting_withdrawn: out.waiting, stay: out.stays.length, stay_run_ids: out.stays.map((s: any) => s.id).slice(0, 500), reason });
    res.json({ ok: true, voided: out.voided, waiting_withdrawn: out.waiting, stays: out.stays });
  }));
}

// ── The API's own endpoints (registered by server/apiV1.ts, behind its key check) ─────────────────────────────────────────

/** Where on a run it shows: "Received through the API" with the key's name, and who matched it when it waited. By run id. */
export function apiOriginsOf(sqlite: Sqlite, labId: number, runs: Array<{ id: number; api_submission_id?: number | null }>): Map<number, { submission_id: number; key_name: string; result_id: string | null; received_at: string; matched_by: string | null }> {
  const ids = runs.filter((r) => r.api_submission_id).map((r) => r.id);
  const out = new Map<number, any>();
  if (!ids.length) return out;
  for (const r of sqlite.prepare(
    `SELECT a.qc_result_id, a.sender_id, a.received_at, a.settled_by_name, s.id AS submission_id, s.api_key_name
       FROM qc_api_results a JOIN qc_api_submissions s ON s.id = a.submission_id
      WHERE a.lab_id = ? AND a.qc_result_id IN (SELECT value FROM json_each(?))`
  ).all(labId, JSON.stringify(ids)) as any[]) {
    out.set(r.qc_result_id, { submission_id: r.submission_id, key_name: r.api_key_name, result_id: r.sender_id ?? null, received_at: r.received_at, matched_by: r.settled_by_name ?? null });
  }
  return out;
}

export function registerApiQcV1Routes(app: Express, deps: {
  sqlite: () => Sqlite; apiKeyAuth: any; apiLabInReach: any; qcKey: any; refuse: (res: any, status: number, code: string, error: string) => any; planOk: PlanOk;
}) {
  const { apiKeyAuth, apiLabInReach, qcKey, refuse } = deps;
  const fail = (res: any, err: any, what: string) => {
    if (err instanceof QcApiError) return res.status(err.status).json({ error: err.message, code: err.code, ...err.extra });
    console.error(`[api/v1] qc-results ${what} failed:`, err?.message || err);
    if (!res.headersSent) refuse(res, 500, "SERVER_ERROR", "That didn't work. Nothing was stored. Try again.");
  };

  app.post("/api/v1/labs/:id/qc-results", apiKeyAuth, qcKey, apiLabInReach, (req: any, res: any) => {
    try {
      const bytes = Buffer.isBuffer(req.rawBody) ? req.rawBody.length : Number(req.headers["content-length"]) || 0;
      const results = readQcRequest(req.body, bytes);
      // Results a minute, per key and per organization (security review); a refusal charges neither and stores nothing.
      const budget = takeResultBudget(Number(req.apiKey.id), Number(req.apiKey.organization_id), results.length);
      if (!budget.ok) { res.setHeader("Retry-After", String(budget.retryAfter)); return refuse(res, 429, "RATE_LIMITED", budget.error); }
      res.json(receiveQcResults(deps.sqlite(), { lab: req.apiLab, key: req.apiKey, results, ip: req.apiAddress ?? null, planOk: deps.planOk }));
    } catch (err) { fail(res, err, "post"); }
  });

  app.get("/api/v1/labs/:id/qc-results/:submissionId", apiKeyAuth, qcKey, apiLabInReach, (req: any, res: any) => {
    try {
      const sqlite = deps.sqlite();
      const raw = String(req.params.submissionId ?? "");
      const sub = /^\d+$/.test(raw)
        ? sqlite.prepare("SELECT id FROM qc_api_submissions WHERE id = ? AND lab_id = ? AND api_key_id = ?").get(Number(raw), req.apiLab.id, req.apiKey.id) as any
        : null;
      if (!sub) return refuse(res, 404, "NOT_FOUND", "No submission with that id was sent to this laboratory with this key.");
      dropStaleWaiting(sqlite, req.apiLab.id);
      res.json(submissionAnswer(sqlite, req.apiLab.id, sub.id, labTimeZoneOf(req.apiLab), { includeLater: true }));
    } catch (err) { fail(res, err, "status"); }
  });

  app.get("/api/v1/labs/:id/qc-results", apiKeyAuth, qcKey, apiLabInReach, (req: any, res: any) => {
    try {
      const sqlite = deps.sqlite();
      const wanted = typeof req.query.result_id === "string" ? req.query.result_id.trim() : "";
      if (!wanted || wanted.length > API_QC_RESULT_ID_MAX) return refuse(res, 400, "BAD_PARAMETER", `result_id is required, up to ${API_QC_RESULT_ID_MAX} characters.`);
      dropStaleWaiting(sqlite, req.apiLab.id);
      // The row that holds the id (stored, waiting or taken back) when there is one, else the latest answer about it; this key's own only.
      const row = sqlite.prepare(
        `SELECT r.* FROM qc_api_results r JOIN qc_api_submissions s ON s.id = r.submission_id
          WHERE r.lab_id = ? AND r.sender_id = ? AND s.api_key_id = ? AND s.lab_id = ?
          ORDER BY (r.status IN ('stored', 'waiting', 'taken_back')) DESC, r.id DESC LIMIT 1`
      ).get(req.apiLab.id, wanted, req.apiKey.id, req.apiLab.id) as any;
      if (!row) return refuse(res, 404, "NOT_FOUND", "No result with that result_id was sent to this laboratory with this key.");
      const sub = sqlite.prepare("SELECT id, received_at FROM qc_api_submissions WHERE id = ?").get(row.submission_id) as any;
      const lab = sqlite.prepare("SELECT id, lab_name, clia_number FROM labs WHERE id = ?").get(req.apiLab.id) as any;
      res.json({
        submission_id: sub.id, received_at: sub.received_at,
        lab: { id: lab.id, name: lab.lab_name || lab.clia_number || `Laboratory ${lab.id}`, clia_number: lab.clia_number ?? null },
        result: resultAnswers(sqlite, req.apiLab.id, [row], labTimeZoneOf(req.apiLab))[0],
      });
    } catch (err) { fail(res, err, "status"); }
  });
}
