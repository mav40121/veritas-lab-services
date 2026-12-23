// server/ptInvestigations.ts
//
// The proficiency testing investigation and corrective action record (Michael 2026-12-22, Q116 = 1; Lifepoint Health's form
// "LPNT PT Investigation 1.1"; the form's fields and rules are in shared/ptInvestigation.ts). One record belongs to one VeritaPT
// event and keeps the ids of the event's results, as a review does (server/ptReviews.ts), so it follows the event when results
// are added. It is opened from the event (prefilled from its results), filled in by someone with VeritaPT edit, and signed in
// order by:
//   1. the technical consultant or general supervisor performing the investigation: their own VeritaStaff roster row in this lab
//      holds TC, TS, GS or LD;
//   2. the laboratory administrative director: the lab's owner or an admin (server/seatContext.ts managesLab);
//   3. the laboratory medical director or designee: the designated medical director, or a designee whose active Letter of
//      Delegation holds the PT responsibility (gate pt_program) at the complexity of the event's analytes
//      (server/delegationGate.ts mayAttestAsDirectorOrDesignee). This one passes the view-only seat gate (qualifiedSigning.ts).
// Each signature goes through server/eSignature.ts verifySigner with its own purpose and keeps a hash of the record as signed.
// The record can't be changed while any signature stands; the medical director's or designee's signature locks it. Unlocking
// needs a reason, is for the owner, an admin or the medical director or designee, revokes every standing signature (the rows
// stay, marked revoked) and is audited. Every change writes VeritaPT's audit row. Veritas support signs and unlocks nothing
// (server/vlsSupport.ts); a limited Staff login reads none of it, because the record names technologists.
import type { Express } from "express";
import { createHash } from "node:crypto";
import { detectPhi } from "@shared/phiPatterns";
import {
  cleanPtInvContent, ptInvMissing, ptInvNextRole, ptInvPrefill, ptInvState, ptInvTexts, PT_INV_PURPOSE, PT_INV_ROLES, PT_INV_ROLE_LABEL, PT_INV_ROLE_WORDS,
  type PtInvContent, type PtInvRole,
} from "@shared/ptInvestigation";
import { ptAudit, ptEventOfResult, ptEventsOfLab, ptStaffOwn, type PtDeps } from "./ptEvents";
import { ptEventHolding } from "./ptReviews";
import { verifySigner, signedWithValues } from "./eSignature";
import { managesLab } from "./seatContext";
import { complexityForAnalyte, mayAttestAsDirectorOrDesignee } from "./delegationGate";
import { ownRosterRows } from "./ownRoster";
import { labLocalDate, labTimeZoneById } from "./dateLocal";

const parseIds = (s: unknown): number[] => { try { return (JSON.parse(String(s || "[]")) as any[]).map(Number).filter((n) => Number.isInteger(n) && n > 0); } catch { return []; } };
const parseContent = (s: unknown): PtInvContent => { try { return cleanPtInvContent(JSON.parse(String(s || "{}"))); } catch { return cleanPtInvContent({}); } };
const hashOf = (json: string): string => createHash("sha256").update(json).digest("hex");
const INVESTIGATOR_ROLES = new Set(["TC", "TS", "GS", "LD"]);

/** The import batch that opened an investigation (server/ptApiImport.ts), or null for one opened by a person. */
const importedOf = (sqlite: any, batchId: unknown): { batch_id: number; label: string; is_test: boolean } | null => {
  if (batchId == null) return null;
  const b = sqlite.prepare("SELECT id, label, is_test FROM pt_import_batches WHERE id = ?").get(Number(batchId)) as any;
  return b ? { batch_id: Number(b.id), label: String(b.label || ""), is_test: Number(b.is_test) === 1 } : null;
};

/** The standing (not revoked) signatures of an investigation, by role. */
export function standingSignatures(sqlite: any, investigationId: number): Partial<Record<PtInvRole, any>> {
  const out: Partial<Record<PtInvRole, any>> = {};
  for (const s of sqlite.prepare("SELECT * FROM pt_investigation_signatures WHERE investigation_id = ? AND revoked_at IS NULL ORDER BY id").all(investigationId) as any[]) {
    if ((PT_INV_ROLES as readonly string[]).includes(s.role)) out[s.role as PtInvRole] = s;
  }
  return out;
}

/** The roster row this person has in the lab, with its CLIA roles, or null. */
function ownRowWithRoles(sqlite: any, userId: number, labId: number): { id: number; roles: string[] } | null {
  const row = ownRosterRows(sqlite, userId, labId)[0];
  if (!row) return null;
  const roles = (sqlite.prepare("SELECT DISTINCT upper(role) AS r FROM staff_roles WHERE employee_id = ?").all(row.id) as any[]).map((r) => String(r.r));
  return { id: row.id, roles };
}

/** The highest complexity among the record's analytes (VeritaMap), so a designee's position must cover it. */
function complexityOf(labId: number, content: PtInvContent): "high" | "moderate" {
  const analytes = Array.from(new Set(content.samples.map((s) => s.analyte).filter(Boolean)));
  if (!analytes.length) return complexityForAnalyte(labId, null) === "high" ? "high" : "moderate";
  return analytes.some((a) => complexityForAnalyte(labId, a) === "high") ? "high" : "moderate";
}

/** Whether this person may sign this role on this record, and why not. */
export function mayPtInvSign(sqlite: any, labId: number, userId: number, role: PtInvRole, content: PtInvContent): { ok: true; via: string } | { ok: false; error: string; code: string } {
  if (role === "investigator") {
    const own = ownRowWithRoles(sqlite, userId, labId);
    if (!own) return { ok: false, code: "NOT_ON_ROSTER", error: "Only a person on this laboratory's VeritaStaff roster signs as the TC/GS performing the investigation. Link your sign-in to your roster entry first." };
    if (!own.roles.some((r) => INVESTIGATOR_ROLES.has(r))) return { ok: false, code: "NOT_QUALIFIED", error: "The TC/GS performing the investigation holds the TC, TS, GS or LD role on this laboratory's VeritaStaff roster." };
    return { ok: true, via: own.roles.filter((r) => INVESTIGATOR_ROLES.has(r)).join("/") };
  }
  if (role === "administrative_director") {
    if (!managesLab(sqlite, userId, labId)) return { ok: false, code: "NOT_QUALIFIED", error: "The laboratory administrative director signs as this laboratory's owner or an administrator." };
    return { ok: true, via: "administrative_director" };
  }
  const a = mayAttestAsDirectorOrDesignee(labId, userId, "pt_program", complexityOf(labId, content));
  if (!a.ok) return { ok: false, code: "NOT_QUALIFIED", error: "Only the laboratory's medical director, or a designee whose Letter of Delegation covers proficiency testing at this complexity, signs here." };
  return { ok: true, via: a.via === "designee" ? `designee (${a.position})` : "medical_director" };
}

/** Who may unlock: the owner, an admin, or the medical director or designee. */
const mayUnlock = (sqlite: any, labId: number, userId: number, content: PtInvContent): boolean =>
  managesLab(sqlite, userId, labId) || mayAttestAsDirectorOrDesignee(labId, userId, "pt_program", complexityOf(labId, content)).ok;

function view(sqlite: any, labId: number, row: any, userId: number | null) {
  const content = parseContent(row.content_json);
  const signed = standingSignatures(sqlite, row.id);
  const all = sqlite.prepare("SELECT id, role, typed_name, signed_at, signed_with, signed_with_provider, signer_via, revoked_at, revoke_reason FROM pt_investigation_signatures WHERE investigation_id = ? ORDER BY id").all(row.id) as any[];
  const next = ptInvNextRole(signed);
  const missing = ptInvMissing(content);
  const event = ptEventHolding(ptEventsOfLab(sqlite, labId), parseIds(row.result_ids_json));
  // A signature's day is the lab's own (a signature at 9 PM Eastern is that day, not tomorrow's UTC date).
  const tz = labTimeZoneById(sqlite, labId);
  const day = (iso: string | null) => (iso ? labLocalDate(iso, false, tz) : null);
  return {
    id: Number(row.id), lab_id: Number(row.lab_id), result_ids: parseIds(row.result_ids_json),
    event_label: row.event_label, program_label: row.program_label, event_key: event?.key ?? null, event_result_id: event?.id ?? null,
    content, state: ptInvState(signed), next_role: next, missing, locked_at: row.locked_at ?? null,
    created_by_name: row.created_by_name ?? null, created_at: row.created_at, updated_at: row.updated_at,
    imported: importedOf(sqlite, row.import_batch_id),
    signatures: PT_INV_ROLES.map((r) => ({ role: r, label: PT_INV_ROLE_LABEL[r], signature: signed[r] ? { typed_name: signed[r].typed_name, signed_at: signed[r].signed_at, signed_day: day(signed[r].signed_at), signed_with: signed[r].signed_with, signed_with_provider: signed[r].signed_with_provider, via: signed[r].signer_via } : null })),
    history: all.filter((s) => s.revoked_at).map((s) => ({ role: s.role, typed_name: s.typed_name, signed_at: s.signed_at, signed_day: day(s.signed_at), revoked_at: s.revoked_at, revoked_day: day(s.revoked_at), revoke_reason: s.revoke_reason })),
    // What the person reading may do next (the server decides again when they do it).
    can: userId == null ? null : {
      sign: next ? mayPtInvSign(sqlite, labId, userId, next, content).ok : false,
      unlock: Object.keys(signed).length > 0 && mayUnlock(sqlite, labId, userId, content),
    },
  };
}

export function registerPtInvestigationRoutes(app: Express, deps: PtDeps) {
  const { sqlite, authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit, hasPTAccess } = deps;
  const edit = [authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit("veritapt")];
  const read = [authMiddleware, labScopeMiddleware];
  // Signing and unlocking decide by the person's own qualification (a medical director is often on a view-only seat).
  const sign = [authMiddleware, labScopeMiddleware, requireWriteAccess];
  const plan = (req: any, res: any) => {
    if (hasPTAccess(req.user, req.scope?.lab)) return true;
    res.status(403).json({ error: "VeritaPT™ subscription required" });
    return false;
  };
  const notStaff = (req: any, res: any) => {
    if (ptStaffOwn(sqlite(), req) === null) return true;
    res.status(403).json({ error: "Proficiency testing investigations are for the laboratory's supervisors and directors.", code: "STAFF_OWN_ONLY" });
    return false;
  };
  const rowOf = (req: any) => sqlite().prepare("SELECT * FROM pt_investigations WHERE id = ? AND lab_id = ?").get(Number(req.params.id), req.scope.labId) as any;
  const nameOf = (userId: number) => (sqlite().prepare("SELECT name FROM users WHERE id = ?").get(userId) as any)?.name ?? null;
  const label = (row: any) => `${row.program_label || "PT"}, ${row.event_label || "event"}: investigation`;

  // The investigations of the lab, or of the event holding ?result_id=.
  app.get("/api/labs/:labId/pt/investigations", ...read, (req: any, res: any) => {
    if (!plan(req, res) || !notStaff(req, res)) return;
    const labId = req.scope.labId;
    const rows = sqlite().prepare("SELECT * FROM pt_investigations WHERE lab_id = ? ORDER BY id DESC").all(labId) as any[];
    let list = rows;
    if (req.query.result_id != null) {
      const event = ptEventOfResult(sqlite(), labId, req.query.result_id);
      if (!event) return res.status(404).json({ error: "Event not found" });
      const events = ptEventsOfLab(sqlite(), labId);
      list = rows.filter((r) => ptEventHolding(events, parseIds(r.result_ids_json))?.key === event.key);
    }
    res.json(list.map((r) => {
      const signed = standingSignatures(sqlite(), r.id);
      return { id: Number(r.id), event_label: r.event_label, program_label: r.program_label, state: ptInvState(signed), next_role: ptInvNextRole(signed), created_at: r.created_at, created_by_name: r.created_by_name, locked_at: r.locked_at ?? null };
    }));
  });

  app.get("/api/labs/:labId/pt/investigations/:id", ...read, (req: any, res: any) => {
    if (!plan(req, res) || !notStaff(req, res)) return;
    const row = rowOf(req);
    if (!row) return res.status(404).json({ error: "Investigation not found" });
    res.json(view(sqlite(), req.scope.labId, row, req.userId));
  });

  // The printout, laid out like the paper form (server/ptInvestigationPdf.ts), through the shared token store as every PDF here.
  app.get("/api/labs/:labId/pt/investigations/:id/pdf", ...read, async (req: any, res: any) => {
    if (!plan(req, res) || !notStaff(req, res)) return;
    const row = rowOf(req);
    if (!row) return res.status(404).json({ error: "Investigation not found" });
    try {
      const v = view(sqlite(), req.scope.labId, row, null);
      const { generatePtInvestigationPDF } = await import("./ptInvestigationPdf");
      const { storePdfToken } = await import("./pdfTokens");
      const pdf = await generatePtInvestigationPDF(v, { labName: req.scope.lab?.lab_name || null, clia: req.scope.lab?.clia_number || null }, deps.licenseCtxFromReq(req, "VeritaPT™"));
      const filename = `VeritaPT_Investigation_${row.id}.pdf`;
      res.json({ token: storePdfToken(pdf, filename), filename });
    } catch (err: any) {
      console.error("[pt/investigations/pdf] failed:", err?.message || err);
      res.status(500).json({ error: "PDF generation failed" });
    }
  });

  // Open an investigation on the event holding result_id, prefilled from its results.
  app.post("/api/labs/:labId/pt/investigations", ...edit, (req: any, res: any) => {
    if (!plan(req, res)) return;
    const labId = req.scope.labId;
    const event = ptEventOfResult(sqlite(), labId, req.body?.result_id);
    if (!event) return res.status(404).json({ error: "Event not found" });
    const content = ptInvPrefill(event);
    const now = new Date().toISOString();
    const row = {
      lab_id: labId, result_ids_json: JSON.stringify(event.results.map((r) => r.id).sort((a, b) => a - b)), event_label: event.name, program_label: event.program,
      content_json: JSON.stringify(content), created_by_user_id: req.userId, created_by_name: nameOf(req.userId), created_at: now, updated_by_user_id: req.userId, updated_at: now,
    };
    const keys = Object.keys(row);
    const id = Number(sqlite().prepare(`INSERT INTO pt_investigations (${keys.join(", ")}) VALUES (${keys.map((k) => `@${k}`).join(", ")})`).run(row).lastInsertRowid);
    ptAudit(req, "create", "pt_investigation", id, `${event.program}, ${event.name}: investigation`, null, row);
    res.status(201).json(view(sqlite(), labId, { ...row, id }, req.userId));
  });

  // Save the form. Refused while any signature stands (unlock first), and refused when it holds what looks like patient information.
  app.put("/api/labs/:labId/pt/investigations/:id", ...edit, (req: any, res: any) => {
    if (!plan(req, res)) return;
    const row = rowOf(req);
    if (!row) return res.status(404).json({ error: "Investigation not found" });
    if (Object.keys(standingSignatures(sqlite(), row.id)).length) {
      return res.status(409).json({ error: "This investigation has a signature on it. Unlock it, with a reason, before changing it.", code: "SIGNED" });
    }
    const content = cleanPtInvContent(req.body?.content);
    const phi = Array.from(new Set(ptInvTexts(content).flatMap((t) => detectPhi(t))));
    if (phi.length) return res.status(400).json({ error: "That looks like patient information. Describe the investigation without patient identifiers.", code: "PHI_REFUSED", matched: phi });
    const json = JSON.stringify(content);
    if (json === row.content_json) return res.json(view(sqlite(), req.scope.labId, row, req.userId));
    const now = new Date().toISOString();
    sqlite().prepare("UPDATE pt_investigations SET content_json = ?, updated_by_user_id = ?, updated_at = ? WHERE id = ? AND lab_id = ?").run(json, req.userId, now, row.id, row.lab_id);
    ptAudit(req, "update", "pt_investigation", row.id, label(row), { content: parseContent(row.content_json) }, { content });
    res.json(view(sqlite(), req.scope.labId, { ...row, content_json: json, updated_at: now }, req.userId));
  });

  // Sign the next sign-off: { role, typed_name, password | sso_proof }.
  app.post("/api/labs/:labId/pt/investigations/:id/sign", ...sign, async (req: any, res: any) => {
    if (!plan(req, res) || !notStaff(req, res)) return;
    const labId = req.scope.labId, b = req.body ?? {};
    const row = rowOf(req);
    if (!row) return res.status(404).json({ error: "Investigation not found" });
    const role = String(b.role ?? "") as PtInvRole;
    if (!(PT_INV_ROLES as readonly string[]).includes(role)) return res.status(400).json({ error: "Name the sign-off: investigator, administrative_director or medical_director.", code: "BAD_ROLE" });
    const content = parseContent(row.content_json);
    const signed = standingSignatures(sqlite(), row.id);
    const next = ptInvNextRole(signed);
    if (!next) return res.status(409).json({ error: "All three sign-offs are on file; the investigation is locked.", code: "LOCKED" });
    if (role !== next) return res.status(409).json({ error: `The next sign-off is the ${PT_INV_ROLE_WORDS[next]}.`, code: "WRONG_ORDER", next_role: next });
    const missing = ptInvMissing(content);
    if (missing.length) return res.status(409).json({ error: "Complete the investigation before it is signed.", code: "INCOMPLETE", missing });
    const may = mayPtInvSign(sqlite(), labId, req.userId, role, content);
    if (!may.ok) return res.status(403).json({ error: may.error, code: may.code });
    const verdict = await verifySigner(sqlite(), req.userId, { typedName: b.typed_name, password: b.password, ssoProof: b.sso_proof, purpose: PT_INV_PURPOSE[role] }, { ip: req.ip });
    if (!verdict.ok) return res.status(verdict.status).json(verdict.body);
    const [method, provider] = signedWithValues(verdict.signedWith);
    const now = new Date().toISOString();
    const sig = {
      lab_id: labId, investigation_id: row.id, role, user_id: req.userId, typed_name: String(b.typed_name).trim().slice(0, 200), signer_via: may.via,
      signed_at: now, signed_with: method, signed_with_provider: provider, content_sha: hashOf(row.content_json),
    };
    const keys = Object.keys(sig);
    const done = sqlite().transaction(() => {
      // Signed in order, once: a second request racing this one finds the role taken.
      if (sqlite().prepare("SELECT 1 FROM pt_investigation_signatures WHERE investigation_id = ? AND role = ? AND revoked_at IS NULL").get(row.id, role)) return false;
      sqlite().prepare(`INSERT INTO pt_investigation_signatures (${keys.join(", ")}) VALUES (${keys.map((k) => `@${k}`).join(", ")})`).run(sig);
      if (role === "medical_director") sqlite().prepare("UPDATE pt_investigations SET locked_at = ?, updated_at = ? WHERE id = ?").run(now, now, row.id);
      return true;
    })();
    if (!done) return res.status(409).json({ error: "That sign-off was just recorded by someone else. Read the investigation again.", code: "ALREADY_SIGNED" });
    ptAudit(req, "update", "pt_investigation", row.id, `${label(row)}: signed by the ${PT_INV_ROLE_WORDS[role]}`, { [role]: null }, { [role]: { typed_name: sig.typed_name, via: sig.signer_via, signed_with: method }, locked: role === "medical_director" });
    res.json(view(sqlite(), labId, { ...row, locked_at: role === "medical_director" ? now : row.locked_at }, req.userId));
  });

  // Unlock: { reason }. Every standing signature is revoked and kept; the record can be changed and signed again.
  app.post("/api/labs/:labId/pt/investigations/:id/unlock", ...sign, (req: any, res: any) => {
    if (!plan(req, res) || !notStaff(req, res)) return;
    const labId = req.scope.labId;
    const row = rowOf(req);
    if (!row) return res.status(404).json({ error: "Investigation not found" });
    const reason = String(req.body?.reason ?? "").trim();
    if (!reason || reason.length > 500) return res.status(400).json({ error: "Give the reason for unlocking (up to 500 characters).", code: "REASON_REQUIRED" });
    const content = parseContent(row.content_json);
    if (!mayUnlock(sqlite(), labId, req.userId, content)) return res.status(403).json({ error: "The laboratory's owner, an administrator, or the medical director or designee unlocks an investigation.", code: "NOT_QUALIFIED" });
    const signed = standingSignatures(sqlite(), row.id);
    if (!Object.keys(signed).length) return res.status(409).json({ error: "This investigation has no signature to unlock.", code: "NOT_SIGNED" });
    const now = new Date().toISOString();
    sqlite().transaction(() => {
      sqlite().prepare("UPDATE pt_investigation_signatures SET revoked_at = ?, revoked_by_user_id = ?, revoke_reason = ? WHERE investigation_id = ? AND revoked_at IS NULL").run(now, req.userId, reason, row.id);
      sqlite().prepare("UPDATE pt_investigations SET locked_at = NULL, updated_by_user_id = ?, updated_at = ? WHERE id = ?").run(req.userId, now, row.id);
    })();
    ptAudit(req, "update", "pt_investigation", row.id, `${label(row)}: unlocked`, { signatures: Object.fromEntries(Object.entries(signed).map(([r, s]) => [r, { typed_name: s.typed_name, signed_at: s.signed_at }])), locked_at: row.locked_at ?? null }, { signatures: null, reason });
    res.json(view(sqlite(), labId, { ...row, locked_at: null }, req.userId));
  });
}
