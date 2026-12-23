// server/policyNoApproval.ts
//
// Document types that need no approval (Michael 2026-12-23, option 1; Lifepoint: a blank form uploaded with "No periodic review"
// still sat in draft waiting for a first approval). A lab may set a type to "No approval needed" (policy_doc_type_settings.
// requires_approval = 0) unless the type is a policy, procedure, IQCP or Other (shared/policyDocTypes.ts
// APPROVAL_ALWAYS_REQUIRED_TYPES), because 42 CFR 493.1251(d) says "Procedures and changes in procedures must be approved,
// signed, and dated by the current laboratory director before use."
//
// A document of such a type is made current when it is uploaded, when a new version is uploaded, or by "Make current" on a draft
// that was uploaded before the setting: the same state a final approval leaves (status approved, the approved version, the
// effective date, the next review date by the same rule), and the version records who loaded it and when (no_approval_at,
// no_approval_by). No approver, signoff or signature is ever written. Turning the setting off later changes nothing already
// current; a new version then needs an approval. Veritas support never makes a document current this way.
import { typeMaySkipApproval } from "@shared/policyDocTypes";

/** Whether this lab set this document type to need no approval (and the type may skip it). */
export function typeNeedsNoApproval(sqlite: any, labId: number, docType: string | null | undefined): boolean {
  if (!docType || !typeMaySkipApproval(docType)) return false;
  const r = sqlite.prepare("SELECT requires_approval FROM policy_doc_type_settings WHERE lab_id = ? AND doc_type = ?").get(labId, docType) as any;
  return r != null && r.requires_approval === 0;
}

export type MakeCurrentDeps = {
  labToday: () => string;
  noReviewTypeSql: string; // true when the row's type is one its lab set to "no periodic review"
  writeAuditLog: (sqlite: any, e: any) => void;
  afterCurrent: (documentId: number, versionId: number) => void; // what a final approval runs next (shared documents, change requests)
};

export type MakeCurrentResult =
  | { ok: true; versionId: number }
  | { ok: false; status: number; code: string; error: string };

/**
 * Make a draft document current with no approval. Refused unless the document is a draft with a version, of a type its lab set to
 * need no approval. `how` says which path made it current (upload, new_version, make_current) for the audit row.
 */
export function makeCurrentWithoutApproval(
  sqlite: any,
  deps: MakeCurrentDeps,
  o: { labId: number; documentId: number; userId: number; how: "upload" | "new_version" | "make_current"; ip?: string; userAgent?: string },
): MakeCurrentResult {
  const doc = sqlite.prepare("SELECT id, lab_id, status, doc_type, current_version_id, archived_at FROM policy_documents WHERE id = ?").get(o.documentId) as any;
  if (!doc || doc.lab_id !== o.labId) return { ok: false, status: 404, code: "NOT_FOUND", error: "Not found" };
  if (doc.archived_at) return { ok: false, status: 409, code: "ARCHIVED", error: "This document is archived." };
  if (doc.status !== "draft" || doc.current_version_id == null) {
    return { ok: false, status: 409, code: "NOT_DRAFT", error: "Only a draft can be made current this way." };
  }
  if (!typeNeedsNoApproval(sqlite, o.labId, doc.doc_type)) {
    return { ok: false, status: 409, code: "APPROVAL_REQUIRED", error: "This document's type needs an approval before it is current. Submit it for review." };
  }
  const versionId = Number(doc.current_version_id);
  const today = deps.labToday();
  sqlite.transaction(() => {
    sqlite.prepare(
      `UPDATE policy_documents
          SET status = 'approved',
              approved_version_id = current_version_id,
              effective_date = COALESCE(effective_date, date(?)),
              next_review_date = CASE WHEN review_interval_months IS NULL OR review_interval_months <= 0 OR ${deps.noReviewTypeSql}
                                      THEN NULL
                                      ELSE date(?, '+' || review_interval_months || ' months') END,
              workflow_id = NULL,
              updated_at = datetime('now')
        WHERE id = ? AND status = 'draft'`
    ).run(today, today, o.documentId);
    sqlite.prepare("UPDATE policy_versions SET no_approval_at = datetime('now'), no_approval_by = ? WHERE id = ?").run(o.userId, versionId);
  })();
  deps.writeAuditLog(sqlite, {
    labId: o.labId,
    documentId: o.documentId,
    userId: o.userId,
    action: "made_current_without_approval",
    details: { version_id: versionId, doc_type: doc.doc_type, how: o.how, reason: "document type needs no approval in this lab" },
    ipAddress: o.ip,
    userAgent: o.userAgent,
  });
  deps.afterCurrent(o.documentId, versionId);
  return { ok: true, versionId };
}
