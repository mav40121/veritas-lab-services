// server/apiKeys.ts
//
// API keys for the read-only API (B19, 2026-12-04; owner pick Q14 = 1). The API lets a health system's own systems read its
// laboratories' compliance status (server/apiV1.ts); a key is how one of those systems signs in, and it opens nothing else.
//
// Who: an organization's owner (an active org_owner of organization_members), for that organization only. Never an org admin,
// a laboratory's own owner or admin without the organization, a Staff login, the public demo, or Veritas support (whatever its
// memberships). Making or revoking a key asks the owner's name and password again through the one signature check
// (server/eSignature.ts verifySigner, purposes api_key_create and api_key_revoke), so a hospital that signs in through its own
// sign-in confirms there, and a wrong password counts toward the sign-in lockout.
//
// The key: "vla_" and 32 random bytes in base64url, shown once in the answer that makes it. Only its SHA-256 (key_hash) and its
// first 12 characters (key_prefix, for the list) are stored; a request's key is found by its prefix and compared with
// crypto.timingSafeEqual on the hashes. A key reaches the organization's laboratories as they are at each request: all of them,
// or the ones chosen when it was made, cut every time to the laboratories still in the organization, not retired, not a
// repository, whose trial hasn't ended, and whose plan (or the organization's) includes readiness (the readiness roll-up's own
// allowlist). It expires on the day chosen (one year by default, two at most); revoking ends it at once.
//
// Owner decision (named in the B19 report): a key belongs to the organization, not to the person who made it. It keeps working
// after its maker stops being an owner, for as long as the organization exists, and any owner of the organization sees and can
// revoke it. A key whose organization is gone answers 401.
//
// Every make and revoke writes an audit_log row (module account, entity api_key, before and after, never the key or its hash);
// every request a known key makes writes an api_key_uses row (server/apiV1.ts).
//
// B27 (2026-12-04): a key is one of two kinds (api_keys.kind, shared/apiAccess.ts ApiKeyKind), chosen when it is made and never
// changed: "read" (B19's, every key made before) or "qc_results", which only sends control results to VeritaQC and reads what
// became of its own submissions (server/apiQcResults.ts). Same maker, password, reach, expiry and revoke; both kinds count toward
// the one API_KEYS_PER_ORGANIZATION_MAX cap of active keys (owner decision named in the B27 report).
import crypto from "crypto";
import type { Express } from "express";
import { detectPhi } from "@shared/phiPatterns";
import { logAudit } from "./audit";
import { verifySigner, signedWithValues, type SignerVerdict } from "./eSignature";
import { clientIp } from "./sessionAuth";
import { isVlsSupportUser } from "./vlsSupport";
import {
  API_KEY_EXPIRY_DAYS_DEFAULT, API_KEY_EXPIRY_DAYS_MAX, API_KEY_NAME_MAX, API_KEY_PATTERN, API_KEY_PREFIX, API_KEY_RANDOM_BYTES,
  API_KEY_SHOWN_CHARS, API_KEYS_PER_ORGANIZATION_MAX, type ApiKeyKind, type ApiKeyStatus, type ApiKeyView,
} from "@shared/apiAccess";
import { NOT_PRACTICE_L } from "./practiceLab";

type Sqlite = any;
export type PlanOk = (plan: string | null | undefined) => boolean;

export class ApiKeyError extends Error {
  constructor(public status: number, public code: string, message: string, public extra: Record<string, unknown> = {}) {
    super(message);
  }
}

export const sha256Hex = (s: string) => crypto.createHash("sha256").update(s, "utf8").digest("hex");

/** A new key: shown once; only the hash and the shown prefix are kept. */
export function newApiKey(): { key: string; prefix: string; hash: string } {
  const key = API_KEY_PREFIX + crypto.randomBytes(API_KEY_RANDOM_BYTES).toString("base64url");
  return { key, prefix: key.slice(0, API_KEY_SHOWN_CHARS), hash: sha256Hex(key) };
}

/** The stored key a presented one is, or null. Found by its shown prefix, then compared on the hashes in constant time. */
export function findApiKey(sqlite: Sqlite, raw: string): any | null {
  if (!API_KEY_PATTERN.test(raw)) return null;
  const want = Buffer.from(sha256Hex(raw), "hex");
  let found: any = null;
  for (const row of sqlite.prepare("SELECT * FROM api_keys WHERE key_prefix = ?").all(raw.slice(0, API_KEY_SHOWN_CHARS)) as any[]) {
    const have = Buffer.from(String(row.key_hash || ""), "hex");
    if (have.length === want.length && crypto.timingSafeEqual(have, want)) found = row;
  }
  return found;
}

export function apiKeyStatus(row: { revoked_at?: string | null; expires_at?: string | null }, now = Date.now()): ApiKeyStatus {
  if (row.revoked_at) return "revoked";
  const exp = Date.parse(String(row.expires_at || ""));
  return !Number.isFinite(exp) || exp <= now ? "expired" : "active";
}

// ── Which laboratories ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ApiLabRow {
  id: number; lab_name: string | null; clia_number: string | null; time_zone: string | null; updated_at: string | null;
  organization_id: number; organization_name: string | null;
  accreditation_cap: number | null; accreditation_tjc: number | null; accreditation_cola: number | null; accreditation_aabb: number | null; accreditation_iso: number | null;
}

const trialEnded = (l: any) => Number(l.is_trial) === 1 && !!l.subscription_expires_at && new Date() >= new Date(l.subscription_expires_at);

/** The organization's laboratories a key may reach today: in the organization, not a repository, not retired, trial not ended, on a plan. */
export function organizationApiLabs(sqlite: Sqlite, organizationId: number, planOk: PlanOk): ApiLabRow[] {
  const rows = sqlite.prepare(
    `SELECT l.id, l.lab_name, l.clia_number, l.time_zone, l.updated_at, l.plan, l.is_trial, l.subscription_expires_at,
            l.accreditation_cap, l.accreditation_tjc, l.accreditation_cola, l.accreditation_aabb, l.accreditation_iso,
            l.organization_id, o.name AS organization_name, o.plan AS organization_plan
       FROM labs l JOIN organizations o ON o.id = l.organization_id
      WHERE l.organization_id = ? AND (l.is_repository IS NULL OR l.is_repository = 0) AND l.retired_at IS NULL AND ${NOT_PRACTICE_L}
      ORDER BY l.lab_name COLLATE NOCASE, l.id`
  ).all(organizationId) as any[];
  return rows.filter((l) => !trialEnded(l) && (planOk(l.organization_plan) || planOk(l.plan)));
}

/** The laboratories this key reaches at this moment. */
export function apiKeyLabs(sqlite: Sqlite, key: { id: number; organization_id: number; lab_scope: string }, planOk: PlanOk): ApiLabRow[] {
  const labs = organizationApiLabs(sqlite, Number(key.organization_id), planOk);
  if (key.lab_scope === "all") return labs;
  const chosen = new Set((sqlite.prepare("SELECT lab_id FROM api_key_labs WHERE api_key_id = ?").all(key.id) as { lab_id: number }[]).map((r) => Number(r.lab_id)));
  return labs.filter((l) => chosen.has(l.id));
}

// ── Who manages keys ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Organizations this person owns (active org_owner). */
export function ownedOrganizations(sqlite: Sqlite, userId: number): { id: number; name: string }[] {
  return sqlite.prepare(
    `SELECT o.id, o.name FROM organization_members om JOIN organizations o ON o.id = om.organization_id
      WHERE om.user_id = ? AND om.status = 'active' AND om.org_role = 'org_owner' ORDER BY o.name COLLATE NOCASE, o.id`
  ).all(userId) as { id: number; name: string }[];
}

/** Refuses anyone who may not manage keys at all; else the organizations they own. */
function managerOrgs(sqlite: Sqlite, req: any): { id: number; name: string }[] {
  if (req.isDemo) throw new ApiKeyError(403, "DEMO_RESTRICTED", "This action is disabled in the live demo.");
  if (isVlsSupportUser(sqlite, Number(req.userId))) {
    throw new ApiKeyError(403, "VLS_SUPPORT_CANNOT_MANAGE_KEYS", "Veritas support can't see, make or revoke an organization's API keys. The organization's owner does.");
  }
  const orgs = ownedOrganizations(sqlite, Number(req.userId));
  if (!orgs.length) throw new ApiKeyError(403, "ORG_OWNER_ONLY", "API keys are made by an organization's owner. Ask your organization's owner for one.");
  return orgs;
}

function ownedOrg(sqlite: Sqlite, req: any): { id: number; name: string } {
  const orgs = managerOrgs(sqlite, req);
  const id = Number(req.params.orgId);
  const org = Number.isInteger(id) && id > 0 ? orgs.find((o) => o.id === id) : undefined;
  // Same answer as an organization that doesn't exist, so an id outside one's own says nothing about it.
  if (!org) throw new ApiKeyError(404, "NOT_FOUND", "Organization not found.");
  return org;
}

// ── The list ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

const personName = (sqlite: Sqlite, userId: number | null): string | null => {
  if (userId == null) return null;
  const u = sqlite.prepare("SELECT name FROM users WHERE id = ?").get(userId) as { name: string | null } | undefined;
  return u ? (String(u.name || "").trim() || "Organization owner") : "Account removed";
};

function keyView(sqlite: Sqlite, row: any, orgLabNames: Map<number, string>): ApiKeyView {
  const chosen = row.lab_scope === "all" ? [] : (sqlite.prepare("SELECT lab_id FROM api_key_labs WHERE api_key_id = ? ORDER BY lab_id").all(row.id) as { lab_id: number }[]).map((r) => Number(r.lab_id));
  return {
    id: row.id, name: row.name, kind: row.kind === "qc_results" ? "qc_results" : "read", shown: row.key_prefix, status: apiKeyStatus(row),
    lab_scope: row.lab_scope === "all" ? "all" : "chosen",
    // A chosen laboratory that has since left the organization isn't named (the key no longer reaches it).
    labs: chosen.filter((id) => orgLabNames.has(id)).map((id) => ({ id, name: orgLabNames.get(id)! })),
    created_by: personName(sqlite, row.created_by_user_id) || "Organization owner", created_at: row.created_at, expires_at: row.expires_at,
    last_used_at: row.last_used_at ?? null, revoked_at: row.revoked_at ?? null, revoked_by: row.revoked_at ? personName(sqlite, row.revoked_by_user_id) : null,
  };
}

const labName = (l: { id: number; lab_name: string | null; clia_number: string | null }) => l.lab_name || l.clia_number || `Laboratory ${l.id}`;

/** Every organization this person owns, the laboratories a key could reach, and its keys (newest first). */
export function listApiKeys(sqlite: Sqlite, req: any, planOk: PlanOk) {
  const orgs = managerOrgs(sqlite, req);
  return {
    organizations: orgs.map((o) => {
      const labs = organizationApiLabs(sqlite, o.id, planOk);
      const names = new Map(labs.map((l) => [l.id, labName(l)]));
      const keys = (sqlite.prepare("SELECT * FROM api_keys WHERE organization_id = ? ORDER BY id DESC").all(o.id) as any[]).map((k) => keyView(sqlite, k, names));
      return { id: o.id, name: o.name, labs: labs.map((l) => ({ id: l.id, name: labName(l), clia_number: l.clia_number })), keys };
    }),
  };
}

// ── Make and revoke ───────────────────────────────────────────────────────────────────────────────────────────────────────

function cleanName(raw: unknown): string {
  const name = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!name) throw new ApiKeyError(400, "NAME_REQUIRED", "Give the key a name, such as the system that will use it.");
  if (name.length > API_KEY_NAME_MAX) throw new ApiKeyError(400, "NAME_TOO_LONG", `A key's name is ${API_KEY_NAME_MAX} characters at most.`);
  const phi = detectPhi(name);
  if (phi.length) throw new ApiKeyError(400, "PHI_REFUSED", "That name looks like patient information. Name the key by the system that will use it.", { field: "name", matched: phi });
  return name;
}

function cleanDays(raw: unknown): number {
  if (raw == null || raw === "") return API_KEY_EXPIRY_DAYS_DEFAULT;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > API_KEY_EXPIRY_DAYS_MAX) {
    throw new ApiKeyError(400, "EXPIRY_INVALID", `A key lasts from 1 day to ${API_KEY_EXPIRY_DAYS_MAX} days (two years).`);
  }
  return n;
}

/** What a make or revoke needs before the password is asked: refused here, so a typo costs no sign-in attempt. */
export function planApiKey(sqlite: Sqlite, req: any, planOk: PlanOk) {
  const org = ownedOrg(sqlite, req);
  const body = req.body || {};
  const name = cleanName(body.name);
  // B27: Read (the default, B19's) or QC results; anything else is refused rather than read as one of them.
  const kind = body.kind == null || body.kind === "" || body.kind === "read" ? "read" : body.kind === "qc_results" ? "qc_results" : null;
  if (!kind) throw new ApiKeyError(400, "KIND_INVALID", "kind is read (reads the laboratories) or qc_results (sends QC results to VeritaQC).");
  const scope =body.labScope === "chosen" ? "chosen" : body.labScope == null || body.labScope === "all" ? "all" : null;
  if (!scope) throw new ApiKeyError(400, "LAB_SCOPE_INVALID", "labScope is all (every laboratory of the organization) or chosen.");
  const labs = organizationApiLabs(sqlite, org.id, planOk);
  if (!labs.length) throw new ApiKeyError(403, "PLAN_REQUIRED", "None of this organization's laboratories is on a plan that includes the API.");
  let labIds: number[] = [];
  if (scope === "chosen") {
    if (!Array.isArray(body.labIds) || !body.labIds.length) throw new ApiKeyError(400, "LAB_IDS_REQUIRED", "Choose at least one laboratory.");
    labIds = [...new Set(body.labIds.map((x: unknown) => Number(x)))] as number[];
    if (labIds.some((n) => !Number.isInteger(n) || n <= 0)) throw new ApiKeyError(400, "LAB_IDS_INVALID", "labIds must be laboratory ids.");
    const own = new Set(labs.map((l) => l.id));
    const bad = labIds.filter((id) => !own.has(id));
    // Never trust a laboratory id from the body: only this organization's laboratories a key may reach.
    if (bad.length) throw new ApiKeyError(400, "LAB_NOT_IN_ORGANIZATION", "A key reaches only this organization's laboratories.", { labIds: bad });
    labIds.sort((a, b) => a - b);
  }
  const days = cleanDays(body.expiresInDays);
  const active = (sqlite.prepare("SELECT revoked_at, expires_at FROM api_keys WHERE organization_id = ?").all(org.id) as any[]).filter((k) => apiKeyStatus(k) === "active").length;
  if (active >= API_KEYS_PER_ORGANIZATION_MAX) {
    throw new ApiKeyError(409, "TOO_MANY_KEYS", `An organization holds ${API_KEYS_PER_ORGANIZATION_MAX} active keys at most. Revoke one it no longer uses first.`);
  }
  return { org, name, kind: kind as ApiKeyKind, scope: scope as "all" | "chosen", labIds, days };
}

export function insertApiKey(sqlite: Sqlite, req: any, plan: ReturnType<typeof planApiKey>, verdict: Extract<SignerVerdict, { ok: true }>, planOk: PlanOk) {
  const { key, prefix, hash } = newApiKey();
  const now = new Date();
  const expires = new Date(now.getTime() + plan.days * 86400000).toISOString();
  const userId = Number(req.userId);
  let id = 0;
  sqlite.transaction(() => {
    id = Number(sqlite.prepare(
      `INSERT INTO api_keys (organization_id, name, kind, key_prefix, key_hash, lab_scope, created_by_user_id, created_at, created_signed_with, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(plan.org.id, plan.name, plan.kind, prefix, hash, plan.scope, userId, now.toISOString(), signedWithValues(verdict.signedWith)[0], expires).lastInsertRowid);
    const ins = sqlite.prepare("INSERT INTO api_key_labs (api_key_id, lab_id) VALUES (?, ?)");
    for (const labId of plan.labIds) ins.run(id, labId);
    logAudit({
      userId, ownerUserId: orgBillingOwner(sqlite, plan.org.id) ?? userId, module: "account", action: "create", entityType: "api_key", entityId: id, entityLabel: plan.name,
      after: { organization_id: plan.org.id, name: plan.name, kind: plan.kind, shown: prefix, lab_scope: plan.scope, lab_ids: plan.labIds, expires_at: expires, signed_with: verdict.signedWith.method },
      ipAddress: clientIp(req) ?? undefined,
    });
  })();
  const labs = organizationApiLabs(sqlite, plan.org.id, planOk);
  const row = sqlite.prepare("SELECT * FROM api_keys WHERE id = ?").get(id);
  return { key, api_key: keyView(sqlite, row, new Map(labs.map((l) => [l.id, labName(l)]))) };
}

function orgBillingOwner(sqlite: Sqlite, orgId: number): number | null {
  const r = sqlite.prepare("SELECT billing_owner_user_id FROM organizations WHERE id = ?").get(orgId) as any;
  return r?.billing_owner_user_id != null ? Number(r.billing_owner_user_id) : null;
}

export function planRevoke(sqlite: Sqlite, req: any) {
  const org = ownedOrg(sqlite, req);
  const keyId = Number(req.params.keyId);
  const row = Number.isInteger(keyId) && keyId > 0 ? sqlite.prepare("SELECT * FROM api_keys WHERE id = ? AND organization_id = ?").get(keyId, org.id) as any : null;
  if (!row) throw new ApiKeyError(404, "NOT_FOUND", "API key not found.");
  if (row.revoked_at) throw new ApiKeyError(409, "ALREADY_REVOKED", "This key is already revoked.");
  return { org, row };
}

/**
 * B27 security review: a QC results key's results still waiting to be matched go when the key is revoked, so a later match can't
 * store what a revoked key sent. Each is dropped with the reason (the sender's status says why) and each laboratory gets one
 * VeritaQC audit row. server/apiQcResults.ts drops the same way for a key that expired or no longer reaches the laboratory.
 */
function dropWaitingOfRevokedKey(sqlite: Sqlite, key: { id: number; name: string }, userId: number, at: string): number {
  const rows = sqlite.prepare(
    `SELECT r.id, r.lab_id, r.sender_id, r.submission_id FROM qc_api_results r JOIN qc_api_submissions s ON s.id = r.submission_id
      WHERE s.api_key_id = ? AND r.status = 'waiting' ORDER BY r.id`
  ).all(key.id) as Array<{ id: number; lab_id: number; sender_id: string | null; submission_id: number }>;
  if (!rows.length) return 0;
  const drop = sqlite.prepare("UPDATE qc_api_results SET status = 'dropped', settled_at = ?, settled_by_user_id = ?, reason = ? WHERE id = ? AND status = 'waiting'");
  const reason = "Dropped because the key that sent it was revoked. Nothing was stored from it.";
  const byLab = new Map<number, typeof rows>();
  for (const r of rows) { drop.run(at, userId, reason, r.id); byLab.set(r.lab_id, [...(byLab.get(r.lab_id) ?? []), r]); }
  for (const [labId, list] of byLab) {
    const owner = Number((sqlite.prepare("SELECT owner_user_id FROM labs WHERE id = ?").get(labId) as any)?.owner_user_id ?? userId);
    logAudit({
      userId, ownerUserId: owner, module: "veritaqc", action: "update", entityType: "qc_api_results.dropped", entityId: labId,
      entityLabel: `${list.length} QC result${list.length === 1 ? "" : "s"} waiting to be matched dropped: the key "${key.name}" was revoked`,
      before: { status: "waiting" }, after: { lab_id: labId, status: "dropped", why: "key_revoked", api_key_id: key.id, count: list.length, results: list.slice(0, 500).map((r) => ({ id: r.id, result_id: r.sender_id, submission_id: r.submission_id })) },
    });
  }
  return rows.length;
}

export function revokeApiKey(sqlite: Sqlite, req: any, plan: ReturnType<typeof planRevoke>, verdict: Extract<SignerVerdict, { ok: true }>, planOk: PlanOk) {
  const userId = Number(req.userId);
  const now = new Date().toISOString();
  sqlite.transaction(() => {
    sqlite.prepare("UPDATE api_keys SET revoked_at = ?, revoked_by_user_id = ?, revoked_signed_with = ? WHERE id = ? AND revoked_at IS NULL")
      .run(now, userId, signedWithValues(verdict.signedWith)[0], plan.row.id);
    const dropped = dropWaitingOfRevokedKey(sqlite, plan.row, userId, now);
    logAudit({
      userId, ownerUserId: orgBillingOwner(sqlite, plan.org.id) ?? userId, module: "account", action: "update", entityType: "api_key", entityId: plan.row.id, entityLabel: plan.row.name,
      before: { status: apiKeyStatus(plan.row), revoked_at: null }, after: { status: "revoked", revoked_at: now, signed_with: verdict.signedWith.method, waiting_results_dropped: dropped },
      ipAddress: clientIp(req) ?? undefined,
    });
  })();
  const labs = organizationApiLabs(sqlite, plan.org.id, planOk);
  return { api_key: keyView(sqlite, sqlite.prepare("SELECT * FROM api_keys WHERE id = ?").get(plan.row.id), new Map(labs.map((l) => [l.id, labName(l)]))) };
}

// ── Routes ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * GET /api/api-keys (the API access page), POST /api/organizations/:orgId/api-keys (make one: name, kind read or qc_results, labScope all or chosen,
 * labIds, expiresInDays, typedName and password or ssoProof) and POST /api/organizations/:orgId/api-keys/:keyId/revoke
 * (typedName and password or ssoProof). Signed-in sessions only; an API key can't call these (authMiddleware takes sign-in
 * tokens only).
 */
export function registerApiKeyRoutes(app: Express, deps: { authMiddleware: any; sqlite: () => Sqlite; planOk: PlanOk }) {
  const { authMiddleware, planOk } = deps;
  const fail = (res: any, err: any, what: string) => {
    if (err instanceof ApiKeyError) return res.status(err.status).json({ error: err.message, code: err.code, ...err.extra });
    console.error(`[api-keys] ${what} failed:`, err?.message || err);
    if (!res.headersSent) res.status(500).json({ error: "That didn't work. Try again." });
  };
  const signer = (sqlite: Sqlite, req: any, purpose: "api_key_create" | "api_key_revoke") => verifySigner(sqlite, Number(req.userId), {
    typedName: req.body?.typedName, password: req.body?.password, ssoProof: req.body?.ssoProof, purpose,
  }, { ip: clientIp(req) ?? undefined });

  app.get("/api/api-keys", authMiddleware, (req: any, res: any) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      res.json(listApiKeys(deps.sqlite(), req, planOk));
    } catch (err) { fail(res, err, "list"); }
  });

  app.post("/api/organizations/:orgId/api-keys", authMiddleware, async (req: any, res: any) => {
    try {
      const sqlite = deps.sqlite();
      const plan = planApiKey(sqlite, req, planOk);
      const verdict = await signer(sqlite, req, "api_key_create");
      if (!verdict.ok) return res.status(verdict.status).json(verdict.body);
      res.setHeader("Cache-Control", "no-store");
      res.status(201).json({ ...insertApiKey(sqlite, req, plan, verdict, planOk), shown_once: true });
    } catch (err) { fail(res, err, "create"); }
  });

  app.post("/api/organizations/:orgId/api-keys/:keyId/revoke", authMiddleware, async (req: any, res: any) => {
    try {
      const sqlite = deps.sqlite();
      const plan = planRevoke(sqlite, req);
      const verdict = await signer(sqlite, req, "api_key_revoke");
      if (!verdict.ok) return res.status(verdict.status).json(verdict.body);
      res.json(revokeApiKey(sqlite, req, plan, verdict, planOk));
    } catch (err) { fail(res, err, "revoke"); }
  });
}
