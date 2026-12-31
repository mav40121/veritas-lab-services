// server/competencyMethodDocuments.ts
//
// B22 (owner decision 2026-12-02, option 1): SOP read-and-sign linked to competency. Before, VeritaDC assigned documents to groups,
// named people or everyone, and VeritaComp signed methods, and nothing tied a method to the procedures behind it.
//
//   Link    A VeritaComp editor lists the VeritaDC documents behind a method's competency, picked from the lab's approved documents
//           (competency_method_documents, one row per analyzer of the method, as a group sign-off is). Each link and unlink writes
//           VeritaComp's audit row. Veritas support, a view-only seat and a Staff login are refused.
//   Assign  The people who hold the method's competency (VeritaStaff assigns them to the method's analyzers, the same assignment the
//           person page lists test systems from) owe the documents through VeritaDC's own read-and-sign rule: one
//           policy_read_sign_assignments row per document, target_type 'competency', origin 'competency', kept while any method links
//           it (syncCompetencyRule). Who it reaches is worked out when read (server/competencyReadSign.ts), so the tracker, My
//           sign-offs, the bell, the notice and the overdue email are VeritaDC's, unchanged. Unlinking never removes a signature.
//   Show    A person's competency record lists each linked document: signed at the version in force, signed an older version, or
//           not signed (methodDocumentsForPerson, by VeritaDC's own rule, policySignatureStatus.ts personDocumentStanding).
//   Warn    Signing a method off while the person hasn't signed the version in force of a linked document needs the evaluator's
//           acknowledgement, kept on the sign-off rows (routes.ts, the method sign route). It doesn't block the sign-off.
import { loadInstrumentGroups } from "./competencyMethodClock";
import { staffOwnScope } from "./competencySelfEntry";
import { personDocumentStanding } from "./policySignatureStatus";
import { approvedReadVersionId, revisionInProgress } from "./policyApprovedVersion";
import { writeAuditLog } from "./veritapolicyApproval";
import { logAudit } from "./audit";
import { db } from "./db";
import { isUnstatedVersion, versionLabel } from "@shared/policyVersion";
import { priorSystemNameHidden } from "./priorSystemName";
import { documentName, type LinkedDocument } from "@shared/competencyMethodDocuments";

type Method = { leadId: number; memberIds: number[]; name: string; groupMembers: Array<{ id: number; name: string }> | null };

/** The method an analyzer belongs to in this lab, or null when the analyzer isn't on one of the lab's maps. */
export function methodInLab(sqlite: any, labId: number, instrumentId: number): Method | null {
  const inst = sqlite.prepare(
    `SELECT i.id, i.instrument_name FROM veritamap_instruments i JOIN veritamap_maps m ON m.id = i.map_id WHERE i.id = ? AND m.lab_id = ?`
  ).get(instrumentId, labId) as any;
  if (!inst) return null;
  const g = loadInstrumentGroups(sqlite, labId).get(instrumentId);
  return g
    ? { leadId: g.leadId, memberIds: g.memberIds, name: g.name, groupMembers: g.members.map((m) => ({ id: m.id, name: m.name })) }
    : { leadId: inst.id, memberIds: [inst.id], name: inst.instrument_name, groupMembers: null };
}

// The label a reader sees: a PolicyStat import's 0.0 reads "No version (carried over)" when its lab's organization hides the
// prior system's name (server/priorSystemName.ts). asStored (an audit row) keeps the label as the version itself gives it.
const labelOf = (sqlite: any, versionId: number | null, asStored = false): string | null => {
  if (versionId == null) return null;
  const v = sqlite.prepare(
    "SELECT v.version_number, v.version_major, v.version_minor, d.lab_id FROM policy_versions v JOIN policy_documents d ON d.id = v.document_id WHERE v.id = ?"
  ).get(versionId) as any;
  return v ? versionLabel(v, !asStored && isUnstatedVersion(v) && priorSystemNameHidden(sqlite, v.lab_id)) : null;
};

const docRow = (sqlite: any, labId: number, documentId: number) => sqlite.prepare(
  `SELECT d.id, d.title, d.doc_number, d.doc_type, d.status, d.archived_at, d.current_version_id, d.approved_version_id, d.manual_id, m.name AS manual_name
     FROM policy_documents d LEFT JOIN policy_manuals m ON m.id = d.manual_id WHERE d.id = ? AND d.lab_id = ?`
).get(documentId, labId) as any;

// A type the lab set to no read-and-sign can't go to staff to sign, as VeritaDC's own assign route says (TYPE_NO_READ_AND_SIGN).
const typeTakesNoSignature = (sqlite: any, labId: number, docType: string | null) => !!docType && !!sqlite.prepare(
  "SELECT 1 FROM policy_doc_type_settings WHERE lab_id = ? AND doc_type = ? AND requires_read_and_sign = 0"
).get(labId, docType);

/** The documents linked to a method (any of its analyzers), oldest link first, each once. */
export function linkedDocumentIds(sqlite: any, labId: number, memberIds: number[]): Array<{ documentId: number; linkedAt: string }> {
  if (!memberIds.length) return [];
  const rows = sqlite.prepare(
    `SELECT document_id, MIN(linked_at) AS linked_at FROM competency_method_documents
      WHERE lab_id = ? AND removed_at IS NULL AND instrument_id IN (${memberIds.map(() => "?").join(",")})
      GROUP BY document_id ORDER BY MIN(id)`
  ).all(labId, ...memberIds) as any[];
  return rows.map((r) => ({ documentId: r.document_id, linkedAt: r.linked_at }));
}

/**
 * The rule that sends a document to the people holding a linked method's competency: there while any method in the lab links the
 * document, taken off when the last link goes. VeritaDC's trail gets a row each time it appears or goes, as its own assign route writes.
 */
export function syncCompetencyRule(sqlite: any, labId: number, documentId: number, userId: number, meta: { ip?: string; userAgent?: string; method: string }) {
  const linked = !!sqlite.prepare("SELECT 1 FROM competency_method_documents WHERE lab_id = ? AND document_id = ? AND removed_at IS NULL").get(labId, documentId);
  const rule = sqlite.prepare(
    "SELECT id FROM policy_read_sign_assignments WHERE lab_id = ? AND scope_type = 'document' AND document_id = ? AND target_type = 'competency' AND removed_at IS NULL"
  ).get(labId, documentId) as any;
  if (linked && !rule) {
    const r = sqlite.prepare(
      `INSERT OR IGNORE INTO policy_read_sign_assignments (lab_id, scope_type, document_id, manual_id, target_type, group_id, employee_id, assigned_by, assigned_at, origin)
       VALUES (?, 'document', ?, NULL, 'competency', NULL, NULL, ?, datetime('now'), 'competency')`
    ).run(labId, documentId, userId);
    if (r.changes) {
      writeAuditLog(sqlite, {
        labId, documentId, userId, action: "read_sign_assigned",
        details: { scope: `document:${documentId}`, target: "competency", origin: "competency", method: meta.method, added: 1, emails_sent: 0 },
        ipAddress: meta.ip, userAgent: meta.userAgent,
      });
    }
    return "assigned" as const;
  }
  if (!linked && rule) {
    sqlite.prepare("UPDATE policy_read_sign_assignments SET removed_at = datetime('now'), removed_by = ? WHERE id = ?").run(userId, rule.id);
    writeAuditLog(sqlite, {
      labId, documentId, userId, action: "read_sign_unassigned",
      details: { assignment_id: rule.id, scope_type: "document", target_type: "competency", origin: "competency", method: meta.method },
      ipAddress: meta.ip, userAgent: meta.userAgent,
    });
    return "unassigned" as const;
  }
  return "unchanged" as const;
}

/**
 * Where one person stands on each document linked to their methods, for the person page and the method sign-off. Returns a reader by
 * method (its analyzers' ids). Read once per person: a lab with nothing linked costs one query.
 */
export function methodDocumentsForPerson(sqlite: any, labId: number, employeeId: number): (memberIds: number[]) => LinkedDocument[] {
  let any = false;
  try { any = !!sqlite.prepare("SELECT 1 FROM competency_method_documents WHERE lab_id = ? AND removed_at IS NULL LIMIT 1").get(labId); } catch { any = false; }
  if (!any) return () => [];
  const e = sqlite.prepare("SELECT id, login_user_id FROM staff_employees WHERE id = ?").get(employeeId) as any;
  const seat = sqlite.prepare(
    "SELECT seat_user_id FROM user_seats WHERE lab_id = ? AND seat_type = 'staff_portal' AND status = 'active' AND staff_employee_id = ? AND seat_user_id IS NOT NULL LIMIT 1"
  ).get(labId, employeeId) as any;
  const users = [e?.login_user_id, seat?.seat_user_id].filter((u): u is number => u != null);
  const cache = new Map<number, LinkedDocument | null>();
  const stateOf = (documentId: number): LinkedDocument | null => {
    if (cache.has(documentId)) return cache.get(documentId) ?? null;
    const d = docRow(sqlite, labId, documentId);
    let out: LinkedDocument | null = null;
    if (d) {
      const inForce = approvedReadVersionId(d);
      const base = { documentId: d.id, title: d.title, docNumber: d.doc_number ?? null, currentVersionLabel: labelOf(sqlite, inForce) };
      if (inForce == null) {
        out = { ...base, state: "unavailable", signedVersionLabel: null, signedAt: null };
      } else {
        const { newest, status } = personDocumentStanding(sqlite, labId, { id: d.id, current_version_id: inForce }, employeeId, users);
        out = { ...base, state: status, signedVersionLabel: newest ? (newest.label ?? labelOf(sqlite, newest.version_id ?? null)) : null, signedAt: newest?.at ?? null };
      }
    }
    cache.set(documentId, out);
    return out;
  };
  return (memberIds: number[]) => linkedDocumentIds(sqlite, labId, memberIds).map((l) => stateOf(l.documentId)).filter((x): x is LinkedDocument => !!x);
}

// ── Routes ───────────────────────────────────────────────────────────────────

export function registerCompetencyMethodDocumentRoutes(app: any, deps: {
  authMiddleware: any; requireWriteAccess: any; requireModuleEdit: (module: string) => any;
  hasCompetencyAccess: (user: any, lab?: any) => boolean; hasModuleEditAccess: (labId: number, userId: number, module: string) => boolean;
}) {
  const labScopeMiddleware = app.locals?.labScopeMiddleware;
  if (!labScopeMiddleware) throw new Error("registerCompetencyMethodDocumentRoutes: labScopeMiddleware not registered");
  const { authMiddleware, requireWriteAccess, requireModuleEdit, hasCompetencyAccess, hasModuleEditAccess } = deps;
  const sqlite = () => (db as any).$client;
  const gate = (req: any, res: any, next: any) => {
    if (!hasCompetencyAccess(req.user, req.scope?.lab)) return res.status(403).json({ error: "VeritaComp™ subscription required" });
    next();
  };
  // A Staff login reads the linked documents on its own record (the person page), not the method's list here.
  const notForStaffLogin = (req: any, res: any, next: any) =>
    (staffOwnScope(sqlite(), req.userId, req.scope.labId) ? res.status(403).json({ error: "A staff login can only open their own competency record.", code: "STAFF_OWN_ONLY" }) : next());
  const methodFrom = (req: any, res: any): Method | null => {
    const id = Number(req.params.instrumentId);
    const m = Number.isInteger(id) && id > 0 ? methodInLab(sqlite(), req.scope.labId, id) : null;
    if (!m) res.status(404).json({ error: "That method isn't on this lab's map." });
    return m;
  };
  const meta = (req: any, method: Method) => ({ ip: req.ip, userAgent: req.headers?.["user-agent"] as string | undefined, method: method.name });
  const peopleOf = (labId: number, memberIds: number[]) => Number((sqlite().prepare(
    `SELECT COUNT(DISTINCT j.employee_id) AS n FROM staff_employee_instruments j JOIN staff_employees e ON e.id = j.employee_id
      WHERE j.instrument_id IN (${memberIds.map(() => "?").join(",")}) AND e.tier2_lab_id = ? AND e.status = 'active'`
  ).get(...memberIds, labId) as any)?.n || 0);

  const methodPayload = (labId: number, userId: number, method: Method) => {
    const db0 = sqlite();
    const documents = linkedDocumentIds(db0, labId, method.memberIds).map((l) => {
      const d = docRow(db0, labId, l.documentId);
      if (!d) return null;
      const inForce = approvedReadVersionId(d);
      return {
        documentId: d.id, title: d.title, docNumber: d.doc_number ?? null, manualName: d.manual_name ?? null,
        versionLabel: labelOf(db0, inForce), available: inForce != null, revisionInProgress: revisionInProgress(d), linkedAt: l.linkedAt,
      };
    }).filter(Boolean);
    return {
      method: { id: method.leadId, name: method.name, groupMembers: method.groupMembers },
      documents,
      // How many people hold the method's competency, so the editor knows who gets the documents. A count, no names.
      people: peopleOf(labId, method.memberIds),
      canEdit: hasModuleEditAccess(labId, userId, "veritacomp"),
    };
  };

  // The documents behind one method's competency.
  app.get("/api/labs/:labId/competency/methods/:instrumentId/documents", authMiddleware, labScopeMiddleware, gate, notForStaffLogin, (req: any, res: any) => {
    const method = methodFrom(req, res);
    if (!method) return;
    res.json(methodPayload(req.scope.labId, req.userId, method));
  });

  // What an editor can pick: the lab's approved documents that go to staff for read-and-sign.
  app.get("/api/labs/:labId/competency/methods/:instrumentId/document-choices", authMiddleware, labScopeMiddleware, gate, requireModuleEdit("veritacomp"), (req: any, res: any) => {
    const method = methodFrom(req, res);
    if (!method) return;
    const labId = req.scope.labId;
    const db0 = sqlite();
    const linked = new Set(linkedDocumentIds(db0, labId, method.memberIds).map((l) => l.documentId));
    const rows = db0.prepare(
      `SELECT d.id, d.title, d.doc_number, d.doc_type, d.status, d.archived_at, d.current_version_id, d.approved_version_id, m.name AS manual_name
         FROM policy_documents d LEFT JOIN policy_manuals m ON m.id = d.manual_id
        WHERE d.lab_id = ? AND d.archived_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM policy_doc_type_settings ts WHERE ts.lab_id = d.lab_id AND ts.doc_type = d.doc_type AND ts.requires_read_and_sign = 0)
        ORDER BY d.title COLLATE NOCASE`
    ).all(labId) as any[];
    res.json({
      documents: rows.filter((d) => approvedReadVersionId(d) != null).map((d) => ({
        documentId: d.id, title: d.title, docNumber: d.doc_number ?? null, manualName: d.manual_name ?? null,
        versionLabel: labelOf(db0, approvedReadVersionId(d)), linked: linked.has(d.id),
      })),
    });
  });

  // Link. Body: { documentId }. Every analyzer of the method gets the link; the method's people owe the document through VeritaDC.
  app.post("/api/labs/:labId/competency/methods/:instrumentId/documents", authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit("veritacomp"), gate, (req: any, res: any) => {
    const method = methodFrom(req, res);
    if (!method) return;
    const labId = req.scope.labId;
    const db0 = sqlite();
    const documentId = Number(req.body?.documentId);
    if (!Number.isInteger(documentId) || documentId <= 0) return res.status(400).json({ error: "Pick a document." });
    const d = docRow(db0, labId, documentId);
    if (!d) return res.status(404).json({ error: "That document isn't in this lab's VeritaDC™." });
    if (approvedReadVersionId(d) == null) return res.status(409).json({ error: "Only an approved document can be linked. Approve it in VeritaDC™ first.", code: "NOT_APPROVED" });
    if (typeTakesNoSignature(db0, labId, d.doc_type)) return res.status(409).json({ error: "This document type doesn't need read-and-sign in this lab.", code: "TYPE_NO_READ_AND_SIGN" });
    const before = linkedDocumentIds(db0, labId, method.memberIds).map((l) => l.documentId);
    if (before.includes(documentId) && method.memberIds.every((id) => db0.prepare(
      "SELECT 1 FROM competency_method_documents WHERE lab_id = ? AND instrument_id = ? AND document_id = ? AND removed_at IS NULL"
    ).get(labId, id, documentId))) {
      return res.status(409).json({ error: `${d.title} is already linked to ${method.name}.`, code: "ALREADY_LINKED" });
    }
    let assignment = "unchanged";
    db0.transaction(() => {
      const ins = db0.prepare(
        "INSERT OR IGNORE INTO competency_method_documents (lab_id, instrument_id, document_id, linked_by_user_id, linked_at) VALUES (?, ?, ?, ?, datetime('now'))"
      );
      for (const id of method.memberIds) ins.run(labId, id, documentId, req.userId);
      assignment = syncCompetencyRule(db0, labId, documentId, req.userId, meta(req, method));
    })();
    const after = linkedDocumentIds(db0, labId, method.memberIds).map((l) => l.documentId);
    logAudit({
      userId: req.userId, ownerUserId: req.ownerUserId ?? req.userId, module: "veritacomp", action: "create",
      entityType: "competency_method_document", entityId: `${method.leadId}:${documentId}`,
      entityLabel: `Linked ${documentName({ title: d.title, docNumber: d.doc_number })} to ${method.name}`,
      before: { method_id: method.leadId, analyzers: method.memberIds, document_ids: before },
      after: { method_id: method.leadId, analyzers: method.memberIds, document_ids: after, document_id: documentId, version: labelOf(db0, approvedReadVersionId(d), true), read_and_sign: assignment },
      ipAddress: req.ip,
    });
    res.status(201).json(methodPayload(labId, req.userId, method));
  });

  // Unlink. The people stop owing it through this method; every signature already made stays.
  app.delete("/api/labs/:labId/competency/methods/:instrumentId/documents/:documentId", authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit("veritacomp"), gate, (req: any, res: any) => {
    const method = methodFrom(req, res);
    if (!method) return;
    const labId = req.scope.labId;
    const db0 = sqlite();
    const documentId = Number(req.params.documentId);
    const before = linkedDocumentIds(db0, labId, method.memberIds).map((l) => l.documentId);
    if (!Number.isInteger(documentId) || !before.includes(documentId)) return res.status(404).json({ error: "That document isn't linked to this method." });
    const d = docRow(db0, labId, documentId);
    let assignment = "unchanged";
    db0.transaction(() => {
      db0.prepare(
        `UPDATE competency_method_documents SET removed_at = datetime('now'), removed_by_user_id = ?
          WHERE lab_id = ? AND document_id = ? AND removed_at IS NULL AND instrument_id IN (${method.memberIds.map(() => "?").join(",")})`
      ).run(req.userId, labId, documentId, ...method.memberIds);
      assignment = syncCompetencyRule(db0, labId, documentId, req.userId, meta(req, method));
    })();
    logAudit({
      userId: req.userId, ownerUserId: req.ownerUserId ?? req.userId, module: "veritacomp", action: "delete",
      entityType: "competency_method_document", entityId: `${method.leadId}:${documentId}`,
      entityLabel: `Unlinked ${d ? documentName({ title: d.title, docNumber: d.doc_number }) : `document ${documentId}`} from ${method.name}`,
      before: { method_id: method.leadId, analyzers: method.memberIds, document_ids: before },
      after: { method_id: method.leadId, analyzers: method.memberIds, document_ids: before.filter((x) => x !== documentId), read_and_sign: assignment, signatures_kept: true },
      ipAddress: req.ip,
    });
    res.json(methodPayload(labId, req.userId, method));
  });
}
