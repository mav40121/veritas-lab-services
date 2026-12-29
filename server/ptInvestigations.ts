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
//
// One investigation per failing analyte, grouped when one cause explains several (Michael 2026-12-24: "many times failures across
// multiple analytes are for the same reason (if you swap samples 1 and 3, all analytes will fail for both). Give them a way to
// group them."). "Open an investigation" opens one for each analyte of the event with an unacceptable result (with none, each
// with an ungraded result not yet settled) that no live investigation holds yet, each holding that analyte's results and prefilled
// from them; it can also open one for one analyte, or one for the whole event as before. Grouping (POST .../investigations/group,
// VeritaPT edit) puts two or more live, unsigned investigations of one event into one: a new investigation holding all their
// results and samples, its other answers from the first that has one (shared/ptInvestigation.ts ptInvGroupContent), signed once
// for every analyte in it; the ones grouped stay on file, read-only, pointing to it. Choosing a grouped one with others adds them to
// it. Ungrouping (POST .../:id/ungroup) is refused while a signature stands: each investigation comes back with the grouped one's
// answers and its own analytes' samples, and the grouped one is kept, ended. Every group, addition and ungroup writes audit rows
// naming the analytes (on the grouped investigation and on each one in it). An investigation of the whole event isn't grouped.
import type { Express } from "express";
import { createHash } from "node:crypto";
import { detectPhi } from "@shared/phiPatterns";
import {
  cleanPtInvContent, ptAnalyteKey, ptInvAnalyteSlice, ptInvAnalytesToOpen, ptInvGroupContent, ptInvGroupWording, ptInvImpactWording, ptInvMissing, ptInvNextRole, ptInvPrefill, ptInvSplitContent, ptInvState, ptInvTexts,
  PT_INV_IMPACT_WORDING_NEW, PT_INV_MAX_SAMPLES, PT_INV_PURPOSE, PT_INV_ROLES, PT_INV_ROLE_LABEL, PT_INV_ROLE_WORDS,
  type PtInvContent, type PtInvRole,
} from "@shared/ptInvestigation";
import type { PtEvent } from "@shared/ptEvents";
import { ptAudit, ptEventOfResult, ptEventsOfLab, ptStaffOwn, type PtDeps } from "./ptEvents";
import { ptEventHolding } from "./ptReviews";
import { PT_INV_LIVE, ptInvAnalytesOfRow, ptInvIsLive, ptInvMemberIds, ptInvScopeOf } from "./ptInvestigationRows";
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

/** Which analytes of each event the lab's live investigations already hold (an investigation of the whole event holds them all). */
export function ptInvHeldAnalytes(sqlite: any, labId: number, events: PtEvent[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const r of sqlite.prepare(`SELECT result_ids_json FROM pt_investigations WHERE lab_id = ? AND ${PT_INV_LIVE}`).all(labId) as any[]) {
    const ids = new Set(parseIds(r.result_ids_json));
    const e = ptEventHolding(events, Array.from(ids));
    if (!e) continue;
    const held = out.get(e.key) ?? new Set<string>();
    for (const x of e.results) if (ids.has(x.id)) held.add(ptAnalyteKey(x.analyte));
    out.set(e.key, held);
  }
  return out;
}

/** A new investigation row on one analyte of an event (its results and samples), or on the whole event when analyte is null,
 *  prefilled from its results. The import (server/ptApiImport.ts) and "Open an investigation" both build it here.
 *  A new row asks the current patient impact question (PT_INV_IMPACT_WORDING_NEW, REQ-208); `wording` is given only when the row
 *  replaces one already on file (the import's split), which keeps that one's question: its stored value, NULL for the original. */
export function ptInvRowFor(e: PtEvent, analyte: string | null, o: { labId: number; userId: number; name: string | null; now: string; importBatchId?: number | null; splitFromId?: number | null; wording?: string | null }) {
  const part = analyte ? ptInvAnalyteSlice(e, analyte) : e;
  return {
    lab_id: o.labId, result_ids_json: JSON.stringify(part.results.map((r) => r.id).sort((a, b) => a - b)), event_label: e.name, program_label: e.program,
    content_json: JSON.stringify(ptInvPrefill(part)), created_by_user_id: o.userId, created_by_name: o.name, created_at: o.now, updated_by_user_id: o.userId, updated_at: o.now,
    analyte: analyte ? part.results[0]?.analyte ?? analyte : null,
    patient_impact_wording: o.wording === undefined ? PT_INV_IMPACT_WORDING_NEW : ptInvImpactWording(o.wording) === "could" ? "could" : null,
    ...(o.importBatchId != null ? { import_batch_id: o.importBatchId } : {}), ...(o.splitFromId != null ? { split_from_id: o.splitFromId } : {}),
  };
}

export function insertPtInvRow(sqlite: any, row: Record<string, unknown>): number {
  const keys = Object.keys(row);
  return Number(sqlite.prepare(`INSERT INTO pt_investigations (${keys.join(", ")}) VALUES (${keys.map((k) => `@${k}`).join(", ")})`).run(row).lastInsertRowid);
}

/** A grouped investigation's investigations, each with the analytes it holds. */
function membersOf(sqlite: any, labId: number, row: any, event: PtEvent | null): Array<{ id: number; analytes: string[]; row: any | null }> {
  const get = sqlite.prepare("SELECT * FROM pt_investigations WHERE id = ? AND lab_id = ?");
  return ptInvMemberIds(row).map((id) => { const m = get.get(id, labId) as any; return { id, analytes: m ? ptInvAnalytesOfRow(m, event) : [], row: m ?? null }; });
}

function view(sqlite: any, labId: number, row: any, userId: number | null) {
  const content = parseContent(row.content_json);
  const signed = standingSignatures(sqlite, row.id);
  const all = sqlite.prepare("SELECT id, role, typed_name, signed_at, signed_with, signed_with_provider, signer_via, revoked_at, revoke_reason FROM pt_investigation_signatures WHERE investigation_id = ? ORDER BY id").all(row.id) as any[];
  const next = ptInvNextRole(signed);
  const missing = ptInvMissing(content, row.patient_impact_wording);
  const event = ptEventHolding(ptEventsOfLab(sqlite, labId), parseIds(row.result_ids_json));
  // A signature's day is the lab's own (a signature at 9 PM Eastern is that day, not tomorrow's UTC date).
  const tz = labTimeZoneById(sqlite, labId);
  const day = (iso: string | null) => (iso ? labLocalDate(iso, false, tz) : null);
  const scope = ptInvScopeOf(row);
  const members = scope === "group" ? membersOf(sqlite, labId, row, event) : null;
  const live = ptInvIsLive(row);
  return {
    id: Number(row.id), lab_id: Number(row.lab_id), result_ids: parseIds(row.result_ids_json),
    event_label: row.event_label, program_label: row.program_label, event_key: event?.key ?? null, event_result_id: event?.id ?? null,
    content, state: ptInvState(signed), next_role: next, missing, locked_at: row.locked_at ?? null,
    // The patient impact question this investigation asks (REQ-208): "could" for one opened from 12/29/2026, "were" before.
    impact_wording: ptInvImpactWording(row.patient_impact_wording),
    created_by_name: row.created_by_name ?? null, created_at: row.created_at, updated_at: row.updated_at,
    // A grouped investigation made from imported ones carries their import's label.
    imported: importedOf(sqlite, row.import_batch_id ?? members?.find((m) => m.row?.import_batch_id != null)?.row?.import_batch_id ?? null),
    scope, analytes: ptInvAnalytesOfRow(row, event), members: members ? members.map((m) => ({ id: m.id, analytes: m.analytes })) : null,
    grouped_into_id: row.grouped_into_id != null ? Number(row.grouped_into_id) : null,
    ended: row.ended_at ? { at: row.ended_at, day: day(row.ended_at), reason: row.ended_reason ?? null } : null,
    signatures: PT_INV_ROLES.map((r) => ({ role: r, label: PT_INV_ROLE_LABEL[r], signature: signed[r] ? { typed_name: signed[r].typed_name, signed_at: signed[r].signed_at, signed_day: day(signed[r].signed_at), signed_with: signed[r].signed_with, signed_with_provider: signed[r].signed_with_provider, via: signed[r].signer_via } : null })),
    history: all.filter((s) => s.revoked_at).map((s) => ({ role: s.role, typed_name: s.typed_name, signed_at: s.signed_at, signed_day: day(s.signed_at), revoked_at: s.revoked_at, revoked_day: day(s.revoked_at), revoke_reason: s.revoke_reason })),
    // What the person reading may do next (the server decides again when they do it). Nothing on one that isn't live.
    can: userId == null ? null : {
      sign: live && next ? mayPtInvSign(sqlite, labId, userId, next, content).ok : false,
      unlock: live && Object.keys(signed).length > 0 && mayUnlock(sqlite, labId, userId, content),
    },
  };
}

/** Why an investigation that isn't live can't be changed or signed: it is in a grouped one, or it was ended. */
const notLiveRefusal = (row: any) => row.grouped_into_id != null
  ? { status: 409, body: { error: `This investigation is grouped into investigation #${row.grouped_into_id}. Work on that one, or ungroup it.`, code: "GROUPED", grouped_into_id: Number(row.grouped_into_id) } }
  : { status: 409, body: { error: row.ended_reason === "split" ? "This investigation was replaced by one for each failing analyte." : "This grouped investigation was ungrouped; each analyte has its own investigation again.", code: "ENDED", reason: row.ended_reason ?? null } };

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

  // The live investigations of the lab, or of the event holding ?result_id=. One grouped into another, or ended, isn't listed;
  // a grouped investigation lists the ones it holds.
  app.get("/api/labs/:labId/pt/investigations", ...read, (req: any, res: any) => {
    if (!plan(req, res) || !notStaff(req, res)) return;
    const labId = req.scope.labId;
    const rows = sqlite().prepare(`SELECT * FROM pt_investigations WHERE lab_id = ? AND ${PT_INV_LIVE} ORDER BY id DESC`).all(labId) as any[];
    const events = ptEventsOfLab(sqlite(), labId);
    let list = rows;
    if (req.query.result_id != null) {
      const event = ptEventOfResult(sqlite(), labId, req.query.result_id);
      if (!event) return res.status(404).json({ error: "Event not found" });
      list = rows.filter((r) => ptEventHolding(events, parseIds(r.result_ids_json))?.key === event.key);
    }
    res.json(list.map((r) => {
      const signed = standingSignatures(sqlite(), r.id);
      const event = ptEventHolding(events, parseIds(r.result_ids_json));
      const scope = ptInvScopeOf(r);
      return {
        id: Number(r.id), event_label: r.event_label, program_label: r.program_label, state: ptInvState(signed), next_role: ptInvNextRole(signed), created_at: r.created_at, created_by_name: r.created_by_name, locked_at: r.locked_at ?? null,
        scope, analytes: ptInvAnalytesOfRow(r, event), signed: Object.keys(signed).length > 0,
        members: scope === "group" ? membersOf(sqlite(), labId, r, event).map((m) => ({ id: m.id, analytes: m.analytes })) : null,
      };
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

  // Open investigations on the event holding result_id, each prefilled from its results. { result_id } opens one for each analyte
  // that calls for one (ptInvAnalytesToOpen) and no live investigation holds yet; with none calling for one, one of the whole event.
  // { result_id, analyte } opens one for that analyte; { result_id, whole_event: true } one of the whole event, as before 12/24.
  // Answers 201 with the first one opened, and `opened` listing each with its analytes.
  app.post("/api/labs/:labId/pt/investigations", ...edit, (req: any, res: any) => {
    if (!plan(req, res)) return;
    const labId = req.scope.labId, b = req.body ?? {};
    const event = ptEventOfResult(sqlite(), labId, b.result_id);
    if (!event) return res.status(404).json({ error: "Event not found" });
    const events = ptEventsOfLab(sqlite(), labId);
    const held = ptInvHeldAnalytes(sqlite(), labId, events).get(event.key) ?? new Set<string>();
    const heldBy = (analyte: string): number | null => {
      for (const r of sqlite().prepare(`SELECT id, result_ids_json FROM pt_investigations WHERE lab_id = ? AND ${PT_INV_LIVE} ORDER BY id`).all(labId) as any[]) {
        const ids = new Set(parseIds(r.result_ids_json));
        if (ptEventHolding(events, Array.from(ids))?.key === event.key && event.results.some((x) => ids.has(x.id) && ptAnalyteKey(x.analyte) === ptAnalyteKey(analyte))) return Number(r.id);
      }
      return null;
    };
    let targets: Array<string | null>;
    if (b.whole_event === true) targets = [null];
    else if (typeof b.analyte === "string" && b.analyte.trim()) {
      const name = event.analytes.find((a) => ptAnalyteKey(a) === ptAnalyteKey(b.analyte));
      if (!name) return res.status(400).json({ error: "That analyte isn't in this event.", code: "NO_SUCH_ANALYTE" });
      if (held.has(ptAnalyteKey(name))) return res.status(409).json({ error: `${name} already has an investigation (#${heldBy(name)}).`, code: "ANALYTE_HELD", investigation_id: heldBy(name) });
      targets = [name];
    } else {
      const calls = ptInvAnalytesToOpen(event.results);
      const open = calls.filter((a) => !held.has(ptAnalyteKey(a)));
      if (!calls.length) targets = [null];
      else if (!open.length) return res.status(409).json({ error: "Every analyte that calls for an investigation already has one. Open one for one analyte or for the whole event instead.", code: "ALL_HELD" });
      else targets = open;
    }
    const now = new Date().toISOString(), name = nameOf(req.userId);
    const made: Array<ReturnType<typeof ptInvRowFor> & { id: number }> = sqlite().transaction(() => targets.map((analyte) => {
      const row = ptInvRowFor(event, analyte, { labId, userId: req.userId, name, now });
      return { ...row, id: insertPtInvRow(sqlite(), row) };
    }))();
    for (const row of made) ptAudit(req, "create", "pt_investigation", row.id, `${event.program}, ${event.name}: investigation${row.analyte ? ` of ${row.analyte}` : " of the whole event"}`, null, row);
    res.status(201).json({ ...view(sqlite(), labId, made[0], req.userId), opened: made.map((r) => ({ id: r.id, analytes: r.analyte ? [r.analyte] : event.analytes })) });
  });

  // Group live, unsigned investigations of one event into one with a shared cause and corrective action: { ids: [two or more] }.
  // With one grouped investigation among them, the others are added to it; with none, a new grouped investigation holds them all.
  app.post("/api/labs/:labId/pt/investigations/group", ...edit, (req: any, res: any) => {
    if (!plan(req, res)) return;
    const labId = req.scope.labId;
    const ids = Array.from(new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0))) as number[];
    if (ids.length < 2) return res.status(400).json({ error: "Choose two or more investigations of this event to group.", code: "GROUP_NEEDS_TWO" });
    const get = sqlite().prepare("SELECT * FROM pt_investigations WHERE id = ? AND lab_id = ?");
    const rows = ids.map((id) => get.get(id, labId) as any);
    if (rows.some((r) => !r)) return res.status(404).json({ error: "Investigation not found" });
    const notLive = rows.find((r) => !ptInvIsLive(r));
    if (notLive) { const n = notLiveRefusal(notLive); return res.status(n.status).json({ ...n.body, investigation_id: Number(notLive.id) }); }
    const signedRow = rows.find((r) => Object.keys(standingSignatures(sqlite(), r.id)).length);
    if (signedRow) return res.status(409).json({ error: `Investigation #${signedRow.id} has a signature on it. Unlock it, with a reason, before grouping it.`, code: "SIGNED", investigation_id: Number(signedRow.id) });
    const wholeEvent = rows.find((r) => ptInvScopeOf(r) === "event");
    if (wholeEvent) return res.status(409).json({ error: `Investigation #${wholeEvent.id} is of the whole event, so it already covers every analyte. Group investigations opened for one analyte each.`, code: "WHOLE_EVENT", investigation_id: Number(wholeEvent.id) });
    const events = ptEventsOfLab(sqlite(), labId);
    const eventOf = (r: any) => ptEventHolding(events, parseIds(r.result_ids_json));
    const event = eventOf(rows[0]);
    if (!event || rows.some((r) => eventOf(r)?.key !== event.key)) return res.status(409).json({ error: "Only investigations of one event are grouped.", code: "NOT_SAME_EVENT" });
    const groups = rows.filter((r) => ptInvScopeOf(r) === "group");
    if (groups.length > 1) return res.status(409).json({ error: "Two of these are grouped already. Ungroup one of them first.", code: "TWO_GROUPS" });
    const host = groups[0] ?? null;
    const adding = rows.filter((r) => r !== host).sort((x, y) => Number(x.id) - Number(y.id));
    const hostMembers = host ? membersOf(sqlite(), labId, host, event) : [];
    const memberIds = [...hostMembers.map((m) => m.id), ...adding.map((r) => Number(r.id))];
    const merged = ptInvGroupContent([...(host ? [host] : []), ...adding].map((r) => parseContent(r.content_json)));
    if (merged.samples.length > PT_INV_MAX_SAMPLES) return res.status(409).json({ error: `Together these hold ${merged.samples.length} samples, more than the ${PT_INV_MAX_SAMPLES} one investigation takes.`, code: "TOO_MANY_SAMPLES" });
    const content = cleanPtInvContent(merged);
    const resultIds = Array.from(new Set([...(host ? parseIds(host.result_ids_json) : []), ...adding.flatMap((r) => parseIds(r.result_ids_json))])).sort((a, b) => a - b);
    const now = new Date().toISOString();
    const analytesOfAdding = adding.map((r) => ({ id: Number(r.id), analytes: ptInvAnalytesOfRow(r, event) }));
    // REQ-208: the grouped investigation's patient impact question. Its answers come from the ones it holds, so it asks the new
    // question only when every one of them (and the grouped one taking them in) was opened with it; otherwise the original.
    const groupWording = ptInvGroupWording([...(host ? [host] : []), ...adding].map((r) => r.patient_impact_wording));
    const groupId = sqlite().transaction(() => {
      let gid: number;
      if (host) {
        gid = Number(host.id);
        sqlite().prepare("UPDATE pt_investigations SET result_ids_json = ?, content_json = ?, group_member_ids_json = ?, patient_impact_wording = ?, updated_by_user_id = ?, updated_at = ? WHERE id = ? AND lab_id = ?")
          .run(JSON.stringify(resultIds), JSON.stringify(content), JSON.stringify(memberIds), groupWording, req.userId, now, gid, labId);
      } else {
        gid = insertPtInvRow(sqlite(), {
          lab_id: labId, result_ids_json: JSON.stringify(resultIds), event_label: event.name, program_label: event.program, content_json: JSON.stringify(content),
          created_by_user_id: req.userId, created_by_name: nameOf(req.userId), created_at: now, updated_by_user_id: req.userId, updated_at: now, group_member_ids_json: JSON.stringify(memberIds),
          patient_impact_wording: groupWording,
        });
      }
      const mark = sqlite().prepare("UPDATE pt_investigations SET grouped_into_id = ?, updated_by_user_id = ?, updated_at = ? WHERE id = ? AND lab_id = ? AND grouped_into_id IS NULL AND ended_at IS NULL");
      for (const r of adding) mark.run(gid, req.userId, now, r.id, labId);
      return gid;
    })();
    const allAnalytes = [...hostMembers, ...analytesOfAdding].flatMap((m) => m.analytes);
    const words = (list: string[]) => list.join(", ");
    if (host) ptAudit(req, "update", "pt_investigation", groupId, `${event.program}, ${event.name}: ${words(analytesOfAdding.flatMap((m) => m.analytes))} added to the grouped investigation (${words(allAnalytes)})`,
      { members: hostMembers.map((m) => ({ id: m.id, analytes: m.analytes })), content: parseContent(host.content_json) }, { members: [...hostMembers.map((m) => ({ id: m.id, analytes: m.analytes })), ...analytesOfAdding], content });
    else ptAudit(req, "create", "pt_investigation", groupId, `${event.program}, ${event.name}: grouped investigation of ${words(allAnalytes)}`, { members: analytesOfAdding }, { members: analytesOfAdding, content });
    for (const m of analytesOfAdding) ptAudit(req, "update", "pt_investigation", m.id, `${event.program}, ${event.name}: investigation of ${words(m.analytes)} grouped into investigation #${groupId}`, { grouped_into_id: null }, { grouped_into_id: groupId });
    res.status(host ? 200 : 201).json(view(sqlite(), labId, get.get(groupId, labId), req.userId));
  });

  // Take a grouped investigation apart while no signature stands on it: each investigation it holds comes back with its answers and
  // its own analytes' samples; the grouped one is kept, ended. { } (nothing to send).
  app.post("/api/labs/:labId/pt/investigations/:id/ungroup", ...edit, (req: any, res: any) => {
    if (!plan(req, res)) return;
    const labId = req.scope.labId;
    const row = rowOf(req);
    if (!row) return res.status(404).json({ error: "Investigation not found" });
    if (!ptInvIsLive(row)) { const n = notLiveRefusal(row); return res.status(n.status).json(n.body); }
    if (ptInvScopeOf(row) !== "group") return res.status(409).json({ error: "This investigation isn't a grouped one.", code: "NOT_GROUPED" });
    if (Object.keys(standingSignatures(sqlite(), row.id)).length) return res.status(409).json({ error: "This investigation has a signature on it. Unlock it, with a reason, before ungrouping it.", code: "SIGNED" });
    const event = ptEventHolding(ptEventsOfLab(sqlite(), labId), parseIds(row.result_ids_json));
    const members = membersOf(sqlite(), labId, row, event).filter((m) => m.row && Number(m.row.grouped_into_id) === Number(row.id));
    const group = parseContent(row.content_json);
    const parts = ptInvSplitContent(group, members.map((m) => m.analytes));
    const now = new Date().toISOString();
    sqlite().transaction(() => {
      const back = sqlite().prepare("UPDATE pt_investigations SET grouped_into_id = NULL, content_json = ?, updated_by_user_id = ?, updated_at = ? WHERE id = ? AND lab_id = ?");
      members.forEach((m, i) => back.run(JSON.stringify(cleanPtInvContent(parts[i])), req.userId, now, m.id, labId));
      sqlite().prepare("UPDATE pt_investigations SET ended_at = ?, ended_reason = 'ungrouped', ended_by_user_id = ?, updated_by_user_id = ?, updated_at = ? WHERE id = ? AND lab_id = ?").run(now, req.userId, req.userId, now, row.id, labId);
    })();
    const words = (list: string[]) => list.join(", ");
    ptAudit(req, "update", "pt_investigation", row.id, `${label(row)}: ungrouped into ${members.length} investigations (${words(members.flatMap((m) => m.analytes))})`,
      { members: members.map((m) => ({ id: m.id, analytes: m.analytes })), content: group }, { ended_at: now, ended_reason: "ungrouped" });
    members.forEach((m, i) => ptAudit(req, "update", "pt_investigation", m.id, `${label(row)}: investigation of ${words(m.analytes)} ungrouped from investigation #${row.id}`,
      { grouped_into_id: Number(row.id), content: parseContent(m.row.content_json) }, { grouped_into_id: null, content: cleanPtInvContent(parts[i]) }));
    res.json({ ungrouped: Number(row.id), investigations: members.map((m) => ({ id: m.id, analytes: m.analytes })) });
  });

  // Save the form. Refused while any signature stands (unlock first), and refused when it holds what looks like patient information.
  app.put("/api/labs/:labId/pt/investigations/:id", ...edit, (req: any, res: any) => {
    if (!plan(req, res)) return;
    const row = rowOf(req);
    if (!row) return res.status(404).json({ error: "Investigation not found" });
    if (!ptInvIsLive(row)) { const n = notLiveRefusal(row); return res.status(n.status).json(n.body); }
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
    if (!ptInvIsLive(row)) { const n = notLiveRefusal(row); return res.status(n.status).json(n.body); }
    const role = String(b.role ?? "") as PtInvRole;
    if (!(PT_INV_ROLES as readonly string[]).includes(role)) return res.status(400).json({ error: "Name the sign-off: investigator, administrative_director or medical_director.", code: "BAD_ROLE" });
    const content = parseContent(row.content_json);
    const signed = standingSignatures(sqlite(), row.id);
    const next = ptInvNextRole(signed);
    if (!next) return res.status(409).json({ error: "All three sign-offs are on file; the investigation is locked.", code: "LOCKED" });
    if (role !== next) return res.status(409).json({ error: `The next sign-off is the ${PT_INV_ROLE_WORDS[next]}.`, code: "WRONG_ORDER", next_role: next });
    const missing = ptInvMissing(content, row.patient_impact_wording);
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
    if (!ptInvIsLive(row)) { const n = notLiveRefusal(row); return res.status(n.status).json(n.body); }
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
