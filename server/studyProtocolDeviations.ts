// server/studyProtocolDeviations.ts
//
// B14a part 3: a protocol deviation recorded on a VeritaCheck study (table study_protocol_deviations; kinds and wording in
// shared/labAcceptanceCriteria.ts). Anyone who can edit the study records one: the kind (fewer replicates or runs, fewer days,
// specimen substituted, run order changed, or other with its text), what was done instead, the justification, who and when.
//
// A deviation is a record only. No verdict reads it: it never changes pass or fail, and it never stands in for the minimum counts
// the form and the server already hold a study to. It prints on the study's PDF and in the verification package, in its own short
// section after the director's review block (the report gets no new signature line).
//
// After the study is signed, a deviation is added the way any change to a signed study is: amend it (POST .../amend makes a draft
// copy), then record the deviation on the amendment. The amendment carries the original's deviations, so its record is whole; the
// signed original is never changed. Veritas support records none (server/vlsSupport.ts, and the check here).

import type { Express } from "express";
import { db } from "./db";
import { logAudit } from "./audit";
import { staffOwnScope } from "./competencySelfEntry";
import { detectPhi } from "@shared/phiPatterns";
import { DEVIATION_KINDS, DEVIATION_TEXT_MAX, deviationKindText, isDeviationKind, type DeviationRow } from "@shared/labAcceptanceCriteria";

type Sqlite = any;
const sqliteOf = (): Sqlite => (db as any).$client;

/** A study's deviations, only those recorded in its own laboratory. */
export function deviationsForStudy(sqlite: Sqlite, studyId: number, labId: number | null): DeviationRow[] {
  if (!studyId || !labId) return [];
  return sqlite.prepare(
    `SELECT id, kind, kind_other, done_instead, justification, recorded_by_name, recorded_at, carried_from_id
       FROM study_protocol_deviations WHERE study_id = ? AND lab_id = ? ORDER BY recorded_at, id`
  ).all(studyId, labId) as DeviationRow[];
}

/** A study a verification package links (already its own lab's, server/verificationLinks.ts): its deviations, in its own lab. */
export function deviationsForLinkedStudy(sqlite: Sqlite, studyId: number): DeviationRow[] {
  const lab = (sqlite.prepare("SELECT lab_id FROM studies WHERE id = ?").get(studyId) as any)?.lab_id ?? null;
  return deviationsForStudy(sqlite, studyId, lab == null ? null : Number(lab));
}

/** What the study PDF prints, read from the database for the study in this lab (never from the request body). */
export function attachDeviationsForPdf(sqlite: Sqlite, study: any, labId: number | null) {
  if (!study || typeof study !== "object") return;
  const id = Number(study.id);
  study._protocolDeviations = Number.isInteger(id) && id > 0 ? deviationsForStudy(sqlite, id, labId) : [];
}

/** An amendment starts as a copy of the signed study, so it carries the deviations recorded on it (carried_from_id names each). */
export function carryDeviationsToAmendment(sqlite: Sqlite, fromId: number, toId: number) {
  sqlite.prepare(
    `INSERT INTO study_protocol_deviations (lab_id, study_id, kind, kind_other, done_instead, justification, recorded_by_user_id, recorded_by_name, recorded_at, carried_from_id)
     SELECT d.lab_id, ?, d.kind, d.kind_other, d.done_instead, d.justification, d.recorded_by_user_id, d.recorded_by_name, d.recorded_at, d.id
       FROM study_protocol_deviations d WHERE d.study_id = ? ORDER BY d.id`
  ).run(toId, fromId);
}

export function registerStudyDeviationRoutes(app: Express, authMiddleware: any, requireWriteAccess: any, requireModuleEdit: (m: string) => any) {
  const labScopeMiddleware = (app as any).locals?.labScopeMiddleware;
  if (!labScopeMiddleware) throw new Error("registerStudyDeviationRoutes: labScopeMiddleware not registered");
  const nameOf = (userId: number) => ((sqliteOf().prepare("SELECT name FROM users WHERE id = ?").get(userId) as any)?.name || null);
  const studyHere = (req: any) => sqliteOf().prepare("SELECT id, lab_id, test_name, study_type, date, lifecycle_state FROM studies WHERE id = ? AND lab_id = ?")
    .get(parseInt(req.params.id), req.scope.labId) as any;
  const view = (d: DeviationRow, hideNames: boolean) => ({ ...d, kind_text: deviationKindText(d), recorded_by_name: hideNames ? null : d.recorded_by_name });
  // The same answer a signed study's edit gets (PUT /api/labs/:labId/studies/:id): change it through an amendment.
  const signedRefusal = (req: any, res: any, s: any) => res.status(409).json({
    error: "Study is signed off and locked. Use the amendment workflow to record a change.", code: "STUDY_SIGNED",
    replacement: `/api/labs/${req.scope.labId}/studies/${s.id}/amend`,
  });
  const ownerOf = (req: any) => req.ownerUserId ?? req.scope?.lab?.owner_user_id ?? req.userId;

  // Anyone who can open the study reads its deviations; a limited Staff login sees no names.
  app.get("/api/labs/:labId/studies/:id/deviations", authMiddleware, labScopeMiddleware, (req: any, res: any) => {
    const s = studyHere(req);
    if (!s) return res.status(404).json({ error: "Study not found" });
    const hideNames = !!staffOwnScope(sqliteOf(), req.userId, req.scope.labId, "veritacheck");
    res.json({ deviations: deviationsForStudy(sqliteOf(), s.id, Number(req.scope.labId)).map((d) => view(d, hideNames)), signed: s.lifecycle_state === "finalized", kinds: DEVIATION_KINDS });
  });

  // Body { kind, kindOther?, doneInstead, justification }. Records only; the study's data, pass or fail are untouched.
  app.post("/api/labs/:labId/studies/:id/deviations", authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit("veritacheck"), (req: any, res: any) => {
    if (req.scope?.viaVlsSupport) return res.status(403).json({ error: "Veritas support can't record a study's protocol deviation.", code: "VLS_SUPPORT_CANNOT_SIGN" });
    const s = studyHere(req);
    if (!s) return res.status(404).json({ error: "Study not found" });
    if (s.lifecycle_state === "finalized") return signedRefusal(req, res, s);
    const b = req.body || {};
    if (!isDeviationKind(b.kind)) return res.status(400).json({ error: "Pick the kind of deviation.", code: "KIND_REQUIRED" });
    const clean = (v: any) => (typeof v === "string" ? v.replace(/[ \t]+/g, " ").trim() : "");
    const other = b.kind === "other" ? clean(b.kindOther) : "";
    const doneInstead = clean(b.doneInstead), justification = clean(b.justification);
    if (b.kind === "other" && !other) return res.status(400).json({ error: "Say what the deviation was.", code: "OTHER_REQUIRED" });
    if (!doneInstead) return res.status(400).json({ error: "Say what was done instead.", code: "DONE_INSTEAD_REQUIRED" });
    if (!justification) return res.status(400).json({ error: "Give the justification.", code: "JUSTIFICATION_REQUIRED" });
    if ([other, doneInstead, justification].some((t) => t.length > DEVIATION_TEXT_MAX)) return res.status(400).json({ error: `Keep each entry to ${DEVIATION_TEXT_MAX} characters.`, code: "TEXT_TOO_LONG" });
    const phi = detectPhi(`${other}\n${doneInstead}\n${justification}`);
    if (phi.length) return res.status(400).json({ error: "That looks like patient information. Record the deviation without it.", code: "PHI_REFUSED", matched: phi });
    const sqlite = sqliteOf();
    const id = Number(sqlite.prepare(
      `INSERT INTO study_protocol_deviations (lab_id, study_id, kind, kind_other, done_instead, justification, recorded_by_user_id, recorded_by_name, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(req.scope.labId, s.id, b.kind, other || null, doneInstead, justification, req.userId, nameOf(req.userId), new Date().toISOString()).lastInsertRowid);
    logAudit({
      userId: req.userId, ownerUserId: ownerOf(req), module: "veritacheck", action: "create", entityType: "study_protocol_deviation", entityId: id,
      entityLabel: `Deviation on ${s.test_name} - ${s.study_type} (${s.date})`,
      after: { study_id: s.id, kind: b.kind, kind_other: other || null, done_instead: doneInstead, justification }, ipAddress: req.ip,
    });
    res.status(201).json({ ok: true, id, deviations: deviationsForStudy(sqlite, s.id, Number(req.scope.labId)).map((d) => view(d, false)) });
  });

  // Take one back while the study is unsigned. A signed study's record changes only through an amendment.
  app.delete("/api/labs/:labId/studies/:id/deviations/:deviationId", authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit("veritacheck"), (req: any, res: any) => {
    if (req.scope?.viaVlsSupport) return res.status(403).json({ error: "Veritas support can't change a study's protocol deviations.", code: "VLS_SUPPORT_CANNOT_SIGN" });
    const s = studyHere(req);
    if (!s) return res.status(404).json({ error: "Study not found" });
    if (s.lifecycle_state === "finalized") return signedRefusal(req, res, s);
    const sqlite = sqliteOf();
    const d = sqlite.prepare("SELECT * FROM study_protocol_deviations WHERE id = ? AND study_id = ? AND lab_id = ?").get(parseInt(req.params.deviationId), s.id, req.scope.labId) as any;
    if (!d) return res.status(404).json({ error: "Deviation not found" });
    logAudit({
      userId: req.userId, ownerUserId: ownerOf(req), module: "veritacheck", action: "delete", entityType: "study_protocol_deviation", entityId: d.id,
      entityLabel: `Deviation on ${s.test_name} - ${s.study_type} (${s.date})`, before: d, ipAddress: req.ip,
    });
    sqlite.prepare("DELETE FROM study_protocol_deviations WHERE id = ?").run(d.id);
    res.json({ ok: true, deviations: deviationsForStudy(sqlite, s.id, Number(req.scope.labId)).map((x) => view(x, false)) });
  });
}
