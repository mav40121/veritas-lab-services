// server/apiV1.ts
//
// The read-only API for a health system's own systems (B19, 2026-12-04; owner pick Q14 = 1): /api/v1/, JSON, read only, an
// organization's API key only (server/apiKeys.ts). The endpoints and their fields are listed once in shared/apiAccess.ts
// API_ENDPOINTS, which the documentation page draws.
//
// Each answer is read through the function the laboratory's own screen uses, on the laboratory's own calendar day, so the API
// can't say something the screen doesn't:
//   readiness              computeLabReadiness (the Inspection Readiness page)
//   competency             the competency register's walk (deriveCompetencyStatus, the per-method clocks, registerPersonStatus and
//                          registerMethodStatus in server/competencyRegisterExcel.ts)
//   verification-coverage  VeritaCheck Coverage (coverageInputsForLab, computeCoverageFrom) cut to what is still owed
//                          (gapsFromCoverage, the cross-lab missing-studies list, B23)
//   qc-summary             VeritaQC runs (LIVE_RUN: a voided run doesn't count), their rejection-rule violations (superseded ones
//                          left out) and corrective actions, as Inspection Readiness counts them
//   findings               the VeritaResponse list's own open and past-due rule (shared/findingCounts.ts); no description, notes or
//                          names: the person a finding is assigned to is given as their role in the laboratory
//   documents              VeritaDC's documents less the archived ones, the approved version as a limited reader is given it
//                          (server/policyApprovedVersion.ts)
//
// Who: Authorization: Bearer <key> and nothing else. A sign-in session (the browser's token) is refused here (401
// API_KEY_REQUIRED), and a key is refused everywhere else (authMiddleware reads sign-in tokens only, and a key is no token).
// A laboratory the key doesn't reach answers 404, the same as one that doesn't exist. Any method but GET (and HEAD) answers 405.
// Limits (security review of 504ad5c1, 2026-12-04): each key makes at most API_RATE_LIMIT_PER_MINUTE requests a minute and each
// organization API_ORG_RATE_LIMIT_PER_MINUTE across its keys (429, Retry-After). A request with a wrong key, or a revoked, expired
// or orphaned one, counts against its address (apiAddress: the last X-Forwarded-For entry, the one the proxy in front of us
// appends; never the first, which the caller writes), and after API_FAILED_AUTH_PER_MINUTE of them that address waits; a live key
// is never held back by the address limit, so nobody's bad attempts can lock a working system out. The limiters' maps are kept in
// window order and pruned from the front, and capped, so a lookup stays constant however many addresses there are.
// Every request a live key makes is logged in api_key_uses (key, route, laboratory, answer, address, time), kept
// API_USE_LOG_KEEP_DAYS days; a refusal of a known key (revoked, expired, orphaned, over a limit) writes at most one row per key a
// minute, so a key can't fill the log. Competency and verification coverage, which work out the whole laboratory, are kept
// API_CACHE_SECONDS by organization, laboratory, endpoint and the laboratory's day; the reach check runs before the cache.
//
// B24's export switch (shared/functionPermissions.ts): it limits an editing seat in one laboratory. A key is no seat: only an
// organization's owner makes one, and owners keep every function, so /api/v1/ is outside the switches
// (FUNCTION_PREFIX_EXCEPTIONS). The person reading through a key is the organization's own system, not a lab member.
//
// B27 (2026-12-04): a key has a kind (api_keys.kind). The endpoints above take a Read key only; a QC results key sends control
// results and reads what became of its own submissions (server/apiQcResults.ts, registered here behind the same key check, reach,
// limits and use log) and nothing else. Either the wrong way round answers 403 WRONG_KEY_KIND. Sending is the one write: POST
// /api/v1/labs/:id/qc-results; every other write still answers 405.
import type { Express } from "express";
import { registerApiQcV1Routes } from "./apiQcResults";
import { apiKeyLabs, apiKeyStatus, findApiKey, type ApiLabRow, type PlanOk } from "./apiKeys";
import { computeLabReadiness } from "./labReadiness";
import { deriveCompetencyStatus, patientTestingClearance } from "./competencyReminders";
import { loadLabMethodClocks } from "./competencyMethodClock";
import { registerMethodStatus, registerPersonStatus } from "./competencyRegisterExcel";
import { computeCoverageFrom, coverageInputsForLab } from "./veritacheckCoverage";
import { gapsFromCoverage } from "./crossLabMenu";
import { LIVE_RUN } from "./qcRuns";
import { approvedReadVersionId } from "./policyApprovedVersion";
import { labTimeZoneOf, labToday, withLabClock } from "./dateLocal";
import { isFindingOpen, isFindingPastDue } from "@shared/findingCounts";
import { MILESTONE_LABEL } from "@shared/competencySignoff";
import { versionLabel } from "@shared/policyVersion";
import { priorSystemNameHidden } from "./priorSystemName";
import {
  API_CACHE_SECONDS, API_FAILED_AUTH_PER_MINUTE, API_KEY_PREFIX, API_ORG_RATE_LIMIT_PER_MINUTE, API_PAGE_SIZE_DEFAULT, API_PAGE_SIZE_MAX,
  API_QC_MAX_BODY_BYTES, API_RATE_LIMIT_PER_MINUTE, API_USE_LOG_KEEP_DAYS,
} from "@shared/apiAccess";

type Sqlite = any;

class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

// ── Rate limits (one fixed window a minute, in memory, as the sign-in limiter in routes.ts) ─────────────────────────────────

const WINDOW_MS = 60_000;
const MAX_TRACKED = 10_000;
type Window = { start: number; count: number };
const perKey = new Map<number, Window>();
const perOrg = new Map<number, Window>();
const failedByAddress = new Map<string, Window>();
const refusalLogged = new Map<number, Window>();

/**
 * Drops expired windows and, past MAX_TRACKED, the oldest. A window is re-inserted when it starts, so the map is in order of
 * start and the expired ones sit at the front: each call removes only what it finds there, never scans the rest.
 */
function prune<K>(map: Map<K, { start: number }>, now: number, ttl: number, max: number) {
  for (const [k, v] of map) {
    if (now - v.start < ttl && map.size <= max) break;
    map.delete(k);
  }
}

function hit<K>(map: Map<K, Window>, key: K, limit: number, now = Date.now()): { ok: boolean; count: number; retryAfter: number } {
  let w = map.get(key);
  if (!w || now - w.start >= WINDOW_MS) { map.delete(key); w = { start: now, count: 0 }; map.set(key, w); }
  w.count++;
  prune(map, now, WINDOW_MS, MAX_TRACKED);
  return { ok: w.count <= limit, count: w.count, retryAfter: Math.max(1, Math.ceil((w.start + WINDOW_MS - now) / 1000)) };
}
function waiting<K>(map: Map<K, Window>, key: K, limit: number, now = Date.now()): number {
  const w = map.get(key);
  return w && now - w.start < WINDOW_MS && w.count >= limit ? Math.max(1, Math.ceil((w.start + WINDOW_MS - now) / 1000)) : 0;
}

/**
 * The address a request came from, for the API's limits and its use log. The app trusts every proxy (index.ts trust proxy true),
 * so req.ip and sessionAuth.ts clientIp read the FIRST X-Forwarded-For entry, which the caller can write. Railway's edge sits in
 * front of us and the address it saw is the entry it adds at the end; Railway documents X-Real-IP for the client's address and
 * doesn't document X-Forwarded-For, so the last entry is used here and nothing else in the app changes. With no header (a direct
 * connection), the socket's address.
 */
export function apiAddress(req: any): string {
  const raw = req?.headers?.["x-forwarded-for"];
  const parts = (Array.isArray(raw) ? raw.join(",") : String(raw ?? "")).split(",").map((s) => s.trim()).filter(Boolean);
  return (parts.length ? parts[parts.length - 1] : String(req?.socket?.remoteAddress || "")).slice(0, 64) || "unknown";
}

// ── The cache for the two endpoints that work out a whole laboratory ──────────────────────────────────────────────────────

const CACHE_MAX = 500;
const cache = new Map<string, { start: number; value: unknown }>();
/** One organization's read of one laboratory's endpoint on one lab day, kept API_CACHE_SECONDS. Callers have checked reach. */
function cached<T>(parts: { orgId: number; labId: number; endpoint: string; labDay: string }, work: () => T): T {
  const now = Date.now();
  const key = `${parts.orgId}|${parts.labId}|${parts.endpoint}|${parts.labDay}`;
  prune(cache, now, API_CACHE_SECONDS * 1000, CACHE_MAX);
  const hitEntry = cache.get(key);
  if (hitEntry && now - hitEntry.start < API_CACHE_SECONDS * 1000) return hitEntry.value as T;
  const value = work();
  cache.delete(key);
  cache.set(key, { start: now, value });
  prune(cache, now, API_CACHE_SECONDS * 1000, CACHE_MAX);
  return value;
}

// ── The use log ─────────────────────────────────────────────────────────────────────────────────────────────────────────

let lastPrune = 0;
function logUse(sqlite: Sqlite, row: { keyId: number; orgId: number | null; labId: number | null; method: string; route: string; status: number; ip: string | null }) {
  try {
    const now = new Date();
    sqlite.prepare("INSERT INTO api_key_uses (api_key_id, organization_id, lab_id, method, route, status, ip_address, used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(row.keyId, row.orgId, row.labId, row.method, row.route.slice(0, 300), row.status, row.ip, now.toISOString());
    if (row.status < 400) sqlite.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").run(now.toISOString(), row.keyId);
    if (now.getTime() - lastPrune > 86400000) {
      lastPrune = now.getTime();
      sqlite.prepare("DELETE FROM api_key_uses WHERE used_at < ?").run(new Date(now.getTime() - API_USE_LOG_KEEP_DAYS * 86400000).toISOString());
    }
  } catch (err: any) {
    console.error("[api/v1] use log failed:", err?.message || err);
  }
}

// ── Parameters ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const intParam = (v: unknown, name: string, dflt: number, min: number, max: number): number => {
  if (v == null || v === "") return dflt;
  const n = Number(v);
  if (typeof v !== "string" || !/^\d+$/.test(v) || !Number.isInteger(n) || n < min || n > max) throw new ApiError(400, "BAD_PARAMETER", `${name} must be a whole number from ${min} to ${max}.`);
  return n;
};

function paging(q: any) {
  const page = intParam(q.page, "page", 1, 1, 1_000_000);
  const perPage = intParam(q.per_page, "per_page", API_PAGE_SIZE_DEFAULT, 1, API_PAGE_SIZE_MAX);
  return { page, perPage };
}

function pageOf<T>(rows: T[], q: any) {
  const { page, perPage } = paging(q);
  const start = (page - 1) * perPage;
  return { data: rows.slice(start, start + perPage), page, per_page: perPage, total: rows.length, next_page: start + perPage < rows.length ? page + 1 : null };
}

/** updated_since as an ISO moment for SQLite's datetime(), or null when not given. */
function sinceParam(q: any): string | null {
  const v = q.updated_since;
  if (v == null || v === "") return null;
  const s = String(v);
  const ms = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(s) ? Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00Z` : s.replace(" ", "T")) : NaN;
  if (!Number.isFinite(ms)) throw new ApiError(400, "BAD_PARAMETER", "updated_since must be a date (YYYY-MM-DD) or a moment (for example 2026-12-01T14:00:00Z).");
  return new Date(ms).toISOString();
}

/** A stored moment (ISO with a zone, or SQLite's datetime('now'), which is UTC) as ISO, or null. */
const iso = (stamp: string | null | undefined): string | null => {
  const s = String(stamp ?? "").trim();
  if (!s) return null;
  const ms = Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(s) ? s : /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00Z` : `${s.replace(" ", "T")}Z`);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};
const day = (s: string | null | undefined): string | null => { const m = String(s ?? "").match(/^\d{4}-\d{2}-\d{2}/); return m ? m[0] : null; };

const labRef = (l: ApiLabRow) => ({ id: l.id, name: l.lab_name || l.clia_number || `Laboratory ${l.id}`, clia_number: l.clia_number ?? null });

// ── What each endpoint reads ────────────────────────────────────────────────────────────────────────────────────────────

const ACCREDITORS: Array<[keyof ApiLabRow, string]> = [["accreditation_cap", "CAP"], ["accreditation_tjc", "TJC"], ["accreditation_cola", "COLA"], ["accreditation_aabb", "AABB"], ["accreditation_iso", "ISO"]];

function labsAnswer(sqlite: Sqlite, labs: ApiLabRow[], since: string | null) {
  const groups = new Map<number, { id: number; name: string; kind: string }[]>();
  if (labs.length) {
    const orgId = labs[0].organization_id;
    for (const g of sqlite.prepare(
      `SELECT g.id, g.name, g.kind, gl.lab_id FROM rollup_groups g JOIN rollup_group_labs gl ON gl.group_id = g.id
        WHERE g.organization_id = ? ORDER BY g.name COLLATE NOCASE, g.id`
    ).all(orgId) as any[]) {
      groups.set(Number(g.lab_id), [...(groups.get(Number(g.lab_id)) ?? []), { id: g.id, name: g.name, kind: g.kind }]);
    }
  }
  const sinceMs = since ? Date.parse(since) : null;
  return labs
    .filter((l) => sinceMs == null || (Date.parse(iso(l.updated_at) || "") || 0) >= sinceMs)
    .map((l) => ({
      id: l.id, name: labRef(l).name, clia_number: l.clia_number ?? null,
      accreditors: ACCREDITORS.filter(([col]) => Number(l[col]) === 1).map(([, name]) => name),
      organization: { id: l.organization_id, name: l.organization_name ?? null },
      groups: groups.get(l.id) ?? [], time_zone: labTimeZoneOf(l), updated_at: iso(l.updated_at),
    }));
}

const PERSON_STATUS: Record<string, string> = { "Overdue": "overdue", "Not cleared": "not_cleared", "Due within 30 days": "due_30", "Due within 90 days": "due_90", "Compliant": "compliant" };
const METHOD_STATUS: Record<string, string> = { "Initial not signed": "initial_not_signed", "Remediation open": "remediation_open", "Overdue": "overdue", "Due within 30 days": "due_30", "Due within 90 days": "due_90", "Current": "current" };
const complexityWord = (c?: string | null) => { const s = String(c ?? "").trim().toUpperCase(); return s === "H" || s === "HIGH" ? "high" : s === "M" || s === "MODERATE" ? "moderate" : s === "W" || s === "WAIVED" ? "waived" : s ? s.toLowerCase() : null; };

function competencyAnswer(sqlite: Sqlite, labId: number) {
  const todayIso = labToday();
  const today = new Date(todayIso + "T00:00:00Z"); // the lab's calendar day at 00:00, as the register reads it
  // The register's people: active testing personnel on this laboratory's roster.
  const people = sqlite.prepare(
    `SELECT e.id, e.first_name, e.last_name, e.title, e.highest_complexity, e.hire_date, e.created_at,
            s.recorded_as, s.initial_completed_at, s.six_month_due_at, s.six_month_completed_at,
            s.first_annual_due_at, s.first_annual_completed_at, s.annual_due_at, s.last_annual_completed_at
       FROM staff_employees e LEFT JOIN staff_competency_schedules s ON s.employee_id = e.id
      WHERE e.tier2_lab_id = ? AND e.status = 'active' AND e.performs_testing = 1
      ORDER BY e.last_name COLLATE NOCASE, e.first_name COLLATE NOCASE, e.id`
  ).all(labId) as any[];
  const clocks = loadLabMethodClocks(sqlite, labId, todayIso);
  return people.map((e) => {
    const methods = clocks.get(e.id) || [];
    const st = deriveCompetencyStatus(e, today, methods);
    const label = registerPersonStatus(st.bucket, patientTestingClearance(e).cleared);
    return {
      roster_id: e.id, first_name: e.first_name ?? null, last_name: e.last_name ?? null, title: e.title || null,
      status: PERSON_STATUS[label] ?? "compliant", status_label: label, next_item: st.reason || null, next_due: day(st.nextDue),
      methods: methods.map((m) => {
        const c = m.clock;
        const mLabel = registerMethodStatus(m, todayIso);
        const last = c.last;
        return {
          method_id: m.methodId, method: m.name, complexity: complexityWord(m.complexity), status: METHOD_STATUS[mLabel] ?? "current", status_label: mLabel,
          last_signoff: last ? { milestone: last.milestone ?? null, milestone_label: last.milestone ? (MILESTONE_LABEL as any)[last.milestone] ?? null : null, date: day(last.signedDate), determination: last.determination || "pass" } : null,
          next_item: !m.signed ? "Initial competency (before patient testing on this method)" : `${MILESTONE_LABEL[c.nextMilestone]} competency`,
          next_due: day(c.nextDue?.targetDate ?? null), late_ceiling: day(c.nextDue?.latest ?? null),
        };
      }),
    };
  });
}

function coverageAnswer(sqlite: Sqlite, labId: number) {
  const i = coverageInputsForLab(sqlite, labId);
  const cov = computeCoverageFrom(i.instruments, i.combos, i.studies, i.outside);
  const rows = gapsFromCoverage(cov);
  const count = (s: string) => rows.filter((r) => r.status === s).length;
  return { has_map: cov.hasMap, totals: { missing: count("missing"), overdue: count("overdue"), review: count("review") }, rows };
}

function monthParam(q: any): string {
  const v = q.month;
  if (v == null || v === "") return labToday().slice(0, 7);
  if (typeof v !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(v)) throw new ApiError(400, "BAD_PARAMETER", "month must be YYYY-MM.");
  return v;
}

function qcAnswer(sqlite: Sqlite, labId: number, month: string) {
  const [y, m] = month.split("-").map(Number);
  const from = `${month}-01`;
  const to = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  const REJECTED = "EXISTS (SELECT 1 FROM qc_rule_violations v WHERE v.qc_result_id = r.id AND v.severity = 'rejection' AND v.superseded_at IS NULL)";
  return (sqlite.prepare(
    `SELECT l.analyte AS test, l.level AS level, COUNT(DISTINCT l.id) AS lots, COUNT(r.id) AS runs,
            SUM(CASE WHEN ${REJECTED} THEN 1 ELSE 0 END) AS rejected_runs,
            SUM((SELECT COUNT(*) FROM qc_corrective_actions ca WHERE ca.qc_result_id = r.id AND ca.status = 'open')) AS open_corrective_actions,
            SUM(CASE WHEN ${REJECTED} AND NOT EXISTS (SELECT 1 FROM qc_corrective_actions ca WHERE ca.qc_result_id = r.id) THEN 1 ELSE 0 END) AS rejections_without_corrective_action
       FROM qc_results r JOIN qc_control_lots l ON l.id = r.control_lot_id AND l.lab_id = r.lab_id
      WHERE r.lab_id = ? AND ${LIVE_RUN("r.")} AND r.result_date >= ? AND r.result_date < ?
      GROUP BY l.analyte, l.level
      ORDER BY l.analyte COLLATE NOCASE, l.level COLLATE NOCASE`
  ).all(labId, from, to) as any[]).map((r) => ({
    test: r.test, level: r.level, lots: Number(r.lots) || 0, runs: Number(r.runs) || 0, rejected_runs: Number(r.rejected_runs) || 0,
    open_corrective_actions: Number(r.open_corrective_actions) || 0, rejections_without_corrective_action: Number(r.rejections_without_corrective_action) || 0,
  }));
}

const ROLE_WORD: Record<string, string> = { owner: "Owner", admin: "Admin", staff: "Staff" };

function findingsAnswer(sqlite: Sqlite, labId: number, q: any) {
  const status = q.status == null || q.status === "" ? "all" : String(q.status);
  if (status !== "all" && status !== "open") throw new ApiError(400, "BAD_PARAMETER", "status must be open or all.");
  const since = sinceParam(q);
  const today = labToday();
  const rows = sqlite.prepare(
    `SELECT f.id, f.finding_number, f.accreditor, f.source_type, f.standard_ref, f.status, f.due_date, f.created_at, f.updated_at, f.assignee_user_id,
            lm.role AS assignee_role, lm.role_name AS assignee_role_name, l.owner_user_id AS lab_owner_user_id
       FROM findings f JOIN labs l ON l.id = f.lab_id
       LEFT JOIN lab_members lm ON lm.lab_id = f.lab_id AND lm.user_id = f.assignee_user_id AND lm.status = 'active'
      WHERE f.lab_id = ? ${since ? "AND datetime(COALESCE(f.updated_at, f.created_at)) >= datetime(@since)" : ""}
      ORDER BY f.id`
  ).all(...(since ? [labId, { since }] : [labId])) as any[];
  return rows
    .filter((f) => status === "all" || isFindingOpen(f))
    .map((f) => ({
      id: f.id, finding_number: f.finding_number ?? null, accreditor: f.accreditor, entry_type: f.source_type || "inspection",
      standard: f.standard_ref ?? null, status: f.status, due_date: day(f.due_date), past_due: isFindingPastDue(f, today),
      owner_role: f.assignee_user_id == null ? null
        : String(f.assignee_role_name || "").trim() || ROLE_WORD[String(f.assignee_role)] || (Number(f.assignee_user_id) === Number(f.lab_owner_user_id) ? "Owner" : "Lab user"),
      created_at: iso(f.created_at), updated_at: iso(f.updated_at ?? f.created_at),
    }));
}

function documentsAnswer(sqlite: Sqlite, labId: number, q: any) {
  const since = sinceParam(q);
  const today = labToday();
  const docs = sqlite.prepare(
    `SELECT d.id, d.doc_number, d.title, d.status, d.archived_at, d.current_version_id, d.approved_version_id, d.effective_date, d.next_review_date,
            d.created_at, d.updated_at, m.name AS manual
       FROM policy_documents d LEFT JOIN policy_manuals m ON m.id = d.manual_id
      WHERE d.lab_id = ? AND d.archived_at IS NULL ${since ? "AND datetime(COALESCE(d.updated_at, d.created_at)) >= datetime(@since)" : ""}
      ORDER BY d.id`
  ).all(...(since ? [labId, { since }] : [labId])) as any[];
  const version = sqlite.prepare("SELECT version_number, version_major, version_minor FROM policy_versions WHERE id = ? AND document_id = ?");
  // A PolicyStat import's 0.0 reads "No version (carried over)" when the lab's organization hides the name (server/priorSystemName.ts).
  const hidePrior = priorSystemNameHidden(sqlite, labId);
  return docs.map((d) => {
    const vid = approvedReadVersionId(d);
    const v = vid ? version.get(vid, d.id) as any : null;
    const review = day(d.next_review_date);
    return {
      id: d.id, doc_number: d.doc_number ?? null, title: d.title, manual: d.manual ?? null, status: d.status,
      approved_version: v ? versionLabel(v, hidePrior) : null, effective_date: day(d.effective_date), next_review_date: review,
      review_overdue: !!review && review < today && (d.status === "approved" || d.status === "expired"),
      updated_at: iso(d.updated_at ?? d.created_at),
    };
  });
}

// ── Routes ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * B27 security review: /api/v1 reads JSON with its own 512 KB parser, mounted ahead of the app's 5 MB one (server/index.ts), so a
 * larger body is refused (413 BODY_TOO_LARGE) before it is read, and a body that isn't JSON answers 400 BAD_REQUEST in the API's own
 * shape. The app's parser then sees the body already read and leaves it; every other route keeps its own limit.
 */
export function apiV1BodyParsers(express: any): any[] {
  const parse = express.json({ limit: API_QC_MAX_BODY_BYTES, verify: (req: any, _res: any, buf: Buffer) => { req.rawBody = buf; } });
  const refused = (err: any, _req: any, res: any, next: any) => {
    if (err?.type === "entity.too.large") {
      res.setHeader("Cache-Control", "no-store");
      return res.status(413).json({ error: `The request is larger than ${API_QC_MAX_BODY_BYTES / 1024} KB. Nothing was stored; send the results in parts.`, code: "BODY_TOO_LARGE" });
    }
    if (err?.type === "entity.parse.failed") {
      res.setHeader("Cache-Control", "no-store");
      return res.status(400).json({ error: 'The body isn\'t JSON. Send { "results": [ ... ] } with Content-Type: application/json.', code: "BAD_REQUEST" });
    }
    return next(err);
  };
  return [parse, refused];
}

export function registerApiV1Routes(app: Express, deps: { sqlite: () => Sqlite; planOk: PlanOk }) {
  const refuse = (res: any, status: number, code: string, error: string) => res.status(status).json({ error, code });

  /** The only way in: an API key in the Authorization header. Sets req.apiKey and req.apiLabs, and logs the use on finish. */
  function apiKeyAuth(req: any, res: any, next: any) {
    const sqlite = deps.sqlite();
    res.setHeader("Cache-Control", "no-store");
    const addr = apiAddress(req);
    const header = String(req.headers.authorization || "");
    const m = header.match(/^Bearer\s+(\S+)\s*$/);
    // A key that can't be used: counted against its address, which waits once it has sent API_FAILED_AUTH_PER_MINUTE of them.
    const failed = (code: string, error: string): number => {
      const slow = waiting(failedByAddress, addr, API_FAILED_AUTH_PER_MINUTE);
      if (slow) {
        res.setHeader("Retry-After", String(slow));
        refuse(res, 429, "RATE_LIMITED", `Too many requests with a key that can't be used. Wait ${slow} seconds.`);
        return 429;
      }
      hit(failedByAddress, addr, API_FAILED_AUTH_PER_MINUTE);
      refuse(res, 401, code, error);
      return 401;
    };
    if (!m) return refuse(res, 401, "API_KEY_REQUIRED", "Send an API key: Authorization: Bearer <key>. A sign-in session doesn't work here.");
    if (!m[1].startsWith(API_KEY_PREFIX)) { failed("API_KEY_REQUIRED", "That isn't an API key. This API takes only an organization's API key; a sign-in session doesn't work here."); return; }
    const key = findApiKey(sqlite, m[1]);
    if (!key) { failed("API_KEY_INVALID", "That API key isn't one we know."); return; }
    const use = (status: number) => logUse(sqlite, { keyId: key.id, orgId: key.organization_id ?? null, labId: req.apiLabId ?? null, method: req.method, route: req.route?.path || req.path, status, ip: addr });
    // A known key refused: one row on its use log a minute at most, whatever the refusal.
    const useRefused = (status: number) => { if (hit(refusalLogged, Number(key.id), 1).count === 1) use(status); };
    const org = sqlite.prepare("SELECT id FROM organizations WHERE id = ?").get(key.organization_id);
    const state = apiKeyStatus(key);
    if (!org) { useRefused(failed("API_KEY_INVALID", "That API key's organization no longer exists.")); return; }
    if (state === "revoked") { useRefused(failed("API_KEY_REVOKED", "That API key was revoked.")); return; }
    if (state === "expired") { useRefused(failed("API_KEY_EXPIRED", "That API key has expired. Ask your organization's owner for a new one.")); return; }
    const rate = hit(perKey, Number(key.id), API_RATE_LIMIT_PER_MINUTE);
    if (!rate.ok) {
      useRefused(429);
      res.setHeader("Retry-After", String(rate.retryAfter));
      return refuse(res, 429, "RATE_LIMITED", `More than ${API_RATE_LIMIT_PER_MINUTE} requests in a minute with this key. Wait ${rate.retryAfter} seconds.`);
    }
    const orgRate = hit(perOrg, Number(key.organization_id), API_ORG_RATE_LIMIT_PER_MINUTE);
    if (!orgRate.ok) {
      useRefused(429);
      res.setHeader("Retry-After", String(orgRate.retryAfter));
      return refuse(res, 429, "RATE_LIMITED", `More than ${API_ORG_RATE_LIMIT_PER_MINUTE} requests in a minute across your organization's keys. Wait ${orgRate.retryAfter} seconds.`);
    }
    req.apiKey = key;
    req.apiAddress = addr;
    req.apiLabs = apiKeyLabs(sqlite, key, deps.planOk);
    res.on("finish", () => use(res.statusCode));
    next();
  }

  /** A laboratory id this key reaches, else 404 (the same answer as one that doesn't exist). Runs the rest on its calendar day. */
  function apiLabInReach(req: any, res: any, next: any) {
    const raw = String(req.params.id ?? "");
    const lab = /^\d+$/.test(raw) ? (req.apiLabs as ApiLabRow[]).find((l) => l.id === Number(raw)) : undefined;
    if (!lab) return refuse(res, 404, "LAB_NOT_FOUND", "Laboratory not found.");
    req.apiLab = lab;
    req.apiLabId = lab.id;
    withLabClock(labTimeZoneOf(lab), next);
  }

  /** B27: a key of the other kind is refused before its reach is looked at (403 WRONG_KEY_KIND, on the use log like any answer). */
  const keyOfKind = (kind: "read" | "qc_results") => function keyKind(req: any, res: any, next: any) {
    const have = req.apiKey?.kind === "qc_results" ? "qc_results" : "read";
    if (have === kind) return next();
    return refuse(res, 403, "WRONG_KEY_KIND", have === "qc_results"
      ? "This is a QC results key. It only sends QC results (POST /api/v1/labs/{id}/qc-results) and reads what became of them. Use a Read key to read."
      : "This is a Read key. It can't send QC results; make a QC results key on the API access page.");
  };
  const readKey = keyOfKind("read");

  const answer = (fn: (sqlite: Sqlite, req: any) => any) => (req: any, res: any) => {
    try {
      res.json(fn(deps.sqlite(), req));
    } catch (err: any) {
      if (err instanceof ApiError) return refuse(res, err.status, err.code, err.message);
      console.error(`[api/v1] ${req.route?.path || req.path} failed:`, err?.message || err);
      if (!res.headersSent) refuse(res, 500, "SERVER_ERROR", "That didn't work. Try again.");
    }
  };

  app.get("/api/v1/labs", apiKeyAuth, readKey, answer((sqlite, req) => pageOf(labsAnswer(sqlite, req.apiLabs, sinceParam(req.query)), req.query)));

  app.get("/api/v1/labs/:id/readiness", apiKeyAuth, readKey, apiLabInReach, answer((sqlite, req) => {
    const r = computeLabReadiness(sqlite, req.apiLab.id);
    return { lab: labRef(req.apiLab), as_of: labToday(), modules: r.modules, overall: r.overall };
  }));

  // The cache's key for this request: the key's organization, the laboratory (reach already checked), the endpoint and its day.
  const cacheKey = (req: any, endpoint: string) => ({ orgId: Number(req.apiKey.organization_id), labId: Number(req.apiLab.id), endpoint, labDay: labToday() });

  app.get("/api/v1/labs/:id/competency", apiKeyAuth, readKey, apiLabInReach, answer((sqlite, req) => {
    paging(req.query);
    const people = cached(cacheKey(req, "competency"), () => competencyAnswer(sqlite, req.apiLab.id));
    return { lab: labRef(req.apiLab), as_of: labToday(), ...pageOf(people, req.query) };
  }));

  app.get("/api/v1/labs/:id/verification-coverage", apiKeyAuth, readKey, apiLabInReach, answer((sqlite, req) => {
    paging(req.query);
    const c = cached(cacheKey(req, "verification-coverage"), () => coverageAnswer(sqlite, req.apiLab.id));
    return { lab: labRef(req.apiLab), as_of: labToday(), has_map: c.has_map, totals: c.totals, ...pageOf(c.rows, req.query) };
  }));

  app.get("/api/v1/labs/:id/qc-summary", apiKeyAuth, readKey, apiLabInReach, answer((sqlite, req) => {
    const month = monthParam(req.query);
    paging(req.query);
    return { lab: labRef(req.apiLab), month, ...pageOf(qcAnswer(sqlite, req.apiLab.id, month), req.query) };
  }));

  app.get("/api/v1/labs/:id/findings", apiKeyAuth, readKey, apiLabInReach, answer((sqlite, req) => {
    paging(req.query);
    return { lab: labRef(req.apiLab), as_of: labToday(), ...pageOf(findingsAnswer(sqlite, req.apiLab.id, req.query), req.query) };
  }));

  app.get("/api/v1/labs/:id/documents", apiKeyAuth, readKey, apiLabInReach, answer((sqlite, req) => {
    paging(req.query);
    return { lab: labRef(req.apiLab), as_of: labToday(), ...pageOf(documentsAnswer(sqlite, req.apiLab.id, req.query), req.query) };
  }));

  // QC results (B27, server/apiQcResults.ts): a QC results key sends results and reads what became of them, behind the same key check,
  // reach, limits and use log. Registered before the fallback below so its POST isn't answered 405.
  registerApiQcV1Routes(app, { sqlite: deps.sqlite, apiKeyAuth, apiLabInReach, qcKey: keyOfKind("qc_results"), refuse, planOk: deps.planOk });

  // Anything else under /api/v1: a path that isn't an endpoint answers 404, and any method but GET (or HEAD) 405, whoever asks.
  app.all("/api/v1{/*rest}", function apiV1Fallback(req: any, res: any) {
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "GET" || req.method === "HEAD") return refuse(res, 404, "NOT_FOUND", "There is no such endpoint. The endpoints are listed on the API documentation page.");
    // B27: the QC results path takes POST and GET; anything else there is 405 too.
    if (/^\/api\/v1\/labs\/[^/]+\/qc-results(\/[^/]+)?\/?$/.test(req.path)) {
      res.setHeader("Allow", /qc-results\/?$/.test(req.path) ? "GET, HEAD, POST" : "GET, HEAD");
      return refuse(res, 405, "METHOD_NOT_ALLOWED", "Send QC results with POST; read what became of them with GET.");
    }
    res.setHeader("Allow", "GET, HEAD");
    return refuse(res, 405, "READ_ONLY", "This API changes no record here. Use GET; the one write is POST /api/v1/labs/{id}/qc-results with a QC results key.");
  });
}
