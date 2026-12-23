// Veritas support access (2026-10-08, docs/design/VLS_Support_Access_Design.docx).
//
// A Veritas Lab Services person (users.vls_support = 1) may reach any lab whose
// owner has left labs.vls_support_access on, with admin-level SETUP access, no
// seat, no billing, and no place on the lab's roster. labScopeMiddleware grants
// it (alongside the org-admin path) and marks req.scope.viaVlsSupport.
//
// What it may never do is SIGN for the lab: attestations, approvals, sign-offs,
// medical director designation, ownership, billing. CLIA puts those on the
// director and the lab's own qualified staff. vlsSupportBlocked() is the single
// list of those routes; labScopeMiddleware refuses them for a Veritas user
// (403 VLS_SUPPORT_CANNOT_SIGN) before any handler runs.
//
// Every change a Veritas user makes is recorded in vls_support_activity (one
// row per non-GET request) and stamped acting_as='vls_support' on any audit row
// it writes, through vlsContext.
import { AsyncLocalStorage } from "node:async_hooks";

export type VlsContext = { actingAs: "vls_support"; labId: number; userId: number };
export const vlsContext = new AsyncLocalStorage<VlsContext>();

export function isVlsSupportUser(sqlite: any, userId: number): boolean {
  try {
    const r = sqlite.prepare("SELECT vls_support FROM users WHERE id = ?").get(userId) as any;
    return Number(r?.vls_support) === 1;
  } catch { return false; }
}

/**
 * Does this person hold a place of their own in this laboratory: its owner, or an active member? The same line
 * labScopeMiddleware draws (a Veritas user with a membership reaches a lab as a member, not through support access).
 */
function ownsOrBelongsTo(sqlite: any, userId: number, labId: number): boolean {
  try {
    return !!sqlite.prepare(
      "SELECT 1 FROM labs WHERE id = ? AND owner_user_id = ? UNION SELECT 1 FROM lab_members WHERE lab_id = ? AND user_id = ? AND status = 'active' LIMIT 1"
    ).get(labId, userId, labId, userId);
  } catch { return false; }
}

/**
 * Is this Veritas support account acting AS SUPPORT in this laboratory (Michael 2026-12-16, Q40 = 1)? The flag counts
 * only in a lab reached through support access. In a lab the person owns or is an active member of, they act as
 * themselves: they sign, are linked to the roster and read-and-sign like anyone else there, under the lab's own rules.
 * Before, a set of checks read users.vls_support alone, so Michael couldn't sign a VeritaCheck study or be linked to
 * his own roster entry in his own lab 3 (Saint Francis demo, 12/16). No lab known: support, as before.
 */
export function actsAsVlsSupportIn(sqlite: any, userId: number, labId: number | null | undefined): boolean {
  if (!isVlsSupportUser(sqlite, userId)) return false;
  const lab = Number(labId);
  if (!Number.isInteger(lab) || lab <= 0) return true;
  return !ownsOrBelongsTo(sqlite, userId, lab);
}

/**
 * Pick lists (the VeritaStaff "not on the roster yet" prompt, VeritaDC's document-owner choices) offer a Veritas support
 * account only in a laboratory a Veritas support account owns (Michael's own labs), so his name doesn't appear in a
 * client's lists where he keeps an admin seat after handing the lab over. Refusals follow actsAsVlsSupportIn.
 */
export function labOwnedByVlsSupport(sqlite: any, labId: number): boolean {
  try {
    return !!sqlite.prepare(
      "SELECT 1 FROM labs l JOIN users o ON o.id = l.owner_user_id WHERE l.id = ? AND COALESCE(o.vls_support, 0) = 1"
    ).get(labId);
  } catch { return false; }
}

export function labAllowsVlsSupport(sqlite: any, labId: number): boolean {
  try {
    const r = sqlite.prepare("SELECT vls_support_access, retired_at FROM labs WHERE id = ?").get(labId) as any;
    // A retired lab (POST /api/admin/labs/:labId/retire) is out of Veritas support reach.
    return r ? Number(r.vls_support_access ?? 1) === 1 && !r.retired_at : false;
  } catch { return false; }
}

// Routes a Veritas user may NOT call. Matched on the server's OWN route
// definition (METHOD + req.route.path, e.g. "POST /api/labs/:labId/qc/period-reviews"),
// never on the raw URL: case, a leading zero in the lab id, or a %-encoded
// character cannot slip past it. Built from a full inventory of signature,
// attestation, approval, ownership and member-governance routes (2026-10-08).
//
// The three lab-scoped CREATES (studies, verification packages, competency
// assessments) are refused because the row they make would carry the Veritas
// user's own id, and an older unscoped sign route ("is this row yours?") would
// then let them sign it. Those are the lab's own records, not setup.
const ALWAYS: Record<string, string> = {
  // Ownership, the director role, governance of who signs, and this switch.
  "POST /api/labs/:labId/transfer-ownership": "transfer ownership of a lab",
  "PUT /api/labs/:labId/medical-director": "designate the medical director",
  "PATCH /api/labs/:labId/vls-support": "change its own access to a lab",
  "POST /api/labs/:labId/director-delegations": "write a medical director delegation",
  "PUT /api/labs/:labId/director-delegations/:id": "edit a medical director delegation",
  "DELETE /api/labs/:labId/director-delegations/:id": "discard a medical director delegation draft",
  "POST /api/labs/:labId/director-delegations/:id/sign": "sign a medical director delegation",
  "POST /api/labs/:labId/director-delegations/:id/paper-signature": "record a medical director's paper signature on a delegation",
  "POST /api/labs/:labId/director-delegations/:id/revoke": "revoke a medical director delegation",
  "PATCH /api/labs/:labId/members/:memberId": "change a member role",
  "PATCH /api/labs/:labId/members/:memberId/email": "change a member login email",
  "PATCH /api/labs/:labId/members/:memberId/permissions": "change member permissions",
  "PATCH /api/labs/:labId/members/:memberId/role-name": "change a member's role name",
  "DELETE /api/labs/:labId/members/:memberId": "remove a member",
  // Two-factor sign-in: a lab's security rule and resets stay with the lab's own owner/admins.
  "PUT /api/labs/:labId/two-factor": "change the lab's two-factor sign-in rule",
  "POST /api/labs/:labId/two-factor/reset/:userId": "reset a person's two-factor sign-in",
  "POST /api/labs/:labId/seat-invites/:id/reissue": "reissue an invitation link",
  "POST /api/labs/:labId/seat-invites/:id/dismiss": "cancel an invitation",
  // VeritaQC
  "POST /api/labs/:labId/qc/period-reviews": "sign the monthly QC review",
  "POST /api/labs/:labId/qc/period-reviews/md-cosign": "co-sign the monthly QC review",
  "POST /api/labs/:labId/qc/md-cosign-setting": "change the QC co-sign requirement",
  "POST /api/labs/:labId/qc/corrective-actions/:id/resolve": "close out a QC corrective action",
  // Support sets up an import's mapping and names; the laboratory puts the runs on its record, takes them back, and chooses its allowable errors.
  "POST /api/labs/:labId/qc/file-imports": "import QC results",
  "POST /api/labs/:labId/qc/file-imports/:id/undo": "take back a QC import",
  // B27: QC results received through the API: storing the waiting ones and taking a submission back are the lab's own, as an import is.
  "POST /api/labs/:labId/qc/api-results/match": "store QC results received through the API",
  "POST /api/labs/:labId/qc/api-submissions/:id/take-back": "take back QC results received through the API",
  "PUT /api/labs/:labId/qc/sigma/allowable-error": "set an allowable error",
  // B16b outside training (server/outsideTraining.ts): a certificate file carries the uploader's word that it holds no patient information,
  // and loading people's training records from a file, or taking a load back, is the laboratory's own work.
  "POST /api/labs/:labId/staff/employees/:id/documents/:docId/files": "attach a certificate to a training record",
  "POST /api/labs/:labId/staff/employees/:id/documents/:docId/files/:fileId/remove": "remove a training record's certificate",
  "POST /api/labs/:labId/veritaceu/imports": "import outside training records",
  "POST /api/labs/:labId/veritaceu/imports/:id/undo": "take back an outside training import",
  "PUT /api/labs/:labId/qc/sigma/peer-mean": "record a peer mean",
  // QCVS: correcting a lot's manufacturer values changes how the lab's next runs are judged, so it is the lab's own (server/qcLotValueSheet.ts).
  "POST /api/labs/:labId/qc/control-lots/:id/manufacturer-values": "correct a QC lot's manufacturer values",
  // The lab's own criteria for accepting a control run (42 CFR 493.1256(d)(10)), and the lock on them (B12 part 2).
  "PUT /api/labs/:labId/qc/rule-settings": "change the lab's QC rules",
  "POST /api/labs/:labId/qc/rule-settings/lock": "lock or unlock the lab's QC rules",
  // VeritaComp
  "POST /api/labs/:labId/competency/assessments": "create a competency assessment",
  "PUT /api/labs/:labId/competency/assessments/:id": "edit a competency assessment",
  "POST /api/labs/:labId/competency/assessments/:id/sign": "sign a competency assessment",
  "POST /api/labs/:labId/competency/assessments/:id/unlock": "unlock a signed competency assessment",
  "POST /api/labs/:labId/competency/employee/:employeeId/sign": "sign an employee competency record",
  // Each method is signed off on its own since 2026-10-13.
  "POST /api/labs/:labId/competency/employee/:employeeId/test-system/:instrumentId/sign": "sign a method's competency",
  "POST /api/labs/:labId/competency/employee/:employeeId/test-system/:instrumentId/signoffs/:signoffId/revoke": "unlock a method's signed competency",
  // B5: the observer signs Elements 1 and 4 as themselves.
  "POST /api/labs/:labId/competency/observations/sign": "sign a competency observation",
  // B22: which procedures a method's competency stands on, and so who owes them, is the lab's own decision.
  "POST /api/labs/:labId/competency/methods/:instrumentId/documents": "link a procedure to a method's competency",
  "DELETE /api/labs/:labId/competency/methods/:instrumentId/documents/:documentId": "unlink a procedure from a method's competency",
  // B16a: a method's training checklist is the lab's own, and a person's training on it is their record; the trainer and the trainee
  // each sign as themselves.
  "PUT /api/labs/:labId/competency/methods/:instrumentId/training-checklist": "write a method's training checklist",
  "POST /api/labs/:labId/competency/employee/:employeeId/test-system/:instrumentId/training/items/:itemId": "mark a training checklist item done",
  "DELETE /api/labs/:labId/competency/employee/:employeeId/test-system/:instrumentId/training/items/:itemId": "clear a training checklist item",
  "POST /api/labs/:labId/competency/employee/:employeeId/test-system/:instrumentId/training/sign": "sign a training checklist as trainer or trainee",
  // B20: who assesses a person's competency is governance of who signs, the laboratory director's or the lab's own decision.
  "PUT /api/labs/:labId/competency/employee/:employeeId/assessors": "assign competency assessors",
  "POST /api/labs/:labId/competency/assessments/bulk-commit": "commit signed competency records",
  "POST /api/labs/:labId/competency/assessments/cohort-commit": "commit signed competency records",
  // VeritaCheck
  "POST /api/labs/:labId/studies": "create a study",
  "POST /api/labs/:labId/studies/:id/finalize": "sign off a study",
  "POST /api/labs/:labId/studies/:id/amend": "reopen a signed study",
  "POST /api/labs/:labId/veritacheck/signoff-groups/:id/sign": "sign a study sign-off group",
  "POST /api/labs/:labId/veritacheck/verifications": "create a verification package",
  // B14c: putting a laboratory's results into a study from a file is the laboratory's own work, its remembered columns included.
  "PUT /api/labs/:labId/veritacheck/import-mappings/:kind": "import study results from a file",
  // B14a: the laboratory's acceptance criteria and their lock are its owner's or admin's to set (server/labAcceptanceCriteria.ts).
  "PUT /api/labs/:labId/veritacheck/acceptance-criteria": "change the lab's acceptance criteria",
  "POST /api/labs/:labId/veritacheck/acceptance-criteria/reset": "change the lab's acceptance criteria",
  "POST /api/labs/:labId/veritacheck/acceptance-criteria/lock": "lock or unlock the lab's acceptance criteria",
  // B26: the laboratory's acceptance rules are its owner's or admin's to set, like its criteria (server/labAcceptanceRules.ts).
  "POST /api/labs/:labId/veritacheck/acceptance-rules": "change the lab's acceptance rules",
  "PUT /api/labs/:labId/veritacheck/acceptance-rules/:ruleId": "change the lab's acceptance rules",
  "DELETE /api/labs/:labId/veritacheck/acceptance-rules/:ruleId": "change the lab's acceptance rules",
  // B14a part 3: a protocol deviation is part of the study's record, which is the lab's (server/studyProtocolDeviations.ts).
  "POST /api/labs/:labId/studies/:id/deviations": "record a study's protocol deviation",
  "DELETE /api/labs/:labId/studies/:id/deviations/:deviationId": "take back a study's protocol deviation",
  // VeritaMap
  "POST /api/labs/:labId/veritamap/maps/:id/analyte-values/:analyte/mec-review": "record MEC review of critical values",
  "POST /api/labs/:labId/veritamap/maps/:id/analyte-values/:analyte/attest-ref": "attest a reference range",
  "POST /api/labs/:labId/veritamap/maps/:id/analyte-values/:analyte/unlock-ref": "unlock an attested reference range",
  "POST /api/labs/:labId/veritamap/maps/:id/amr-values/:instId/:analyte/attest": "attest an AMR",
  "POST /api/labs/:labId/veritamap/maps/:id/amr-values/:instId/:analyte/unlock": "unlock an attested AMR",
  // VeritaPolicy
  "POST /api/labs/:labId/veritapolicy/documents/:id/approve": "approve a policy",
  // Michael 2026-12-23, option 1 (server/policyNoApproval.ts): a document made current with no approval is the lab's own act.
  "POST /api/labs/:labId/veritapolicy/documents/:id/make-current": "make a document current without approval",
  "POST /api/labs/:labId/veritapolicy/documents/:id/reject": "reject a policy",
  "POST /api/labs/:labId/veritapolicy/approvals/bulk": "approve policies",
  // Restoring puts an approved procedure back in use; turning the emails on sends them in the lab's name to its own people.
  "POST /api/labs/:labId/veritapolicy/documents/:id/restore": "restore an archived policy",
  "PUT /api/labs/:labId/veritapolicy/settings/email-notices": "turn the lab's email notices on or off",
  // System documents (server/policySharedDocuments.ts): sending one into laboratories, and each laboratory's own answer to it.
  "POST /api/labs/:labId/veritapolicy/shared/masters/:id/send": "send a system document to laboratories",
  "POST /api/labs/:labId/veritapolicy/shared/received/:copyId/decline": "decline a system document",
  "POST /api/labs/:labId/veritapolicy/shared/received/:copyId/resume": "follow a system document again",
  "POST /api/labs/:labId/veritapolicy/shared/received/:copyId/own-copy": "stop following a system document",
  "POST /api/labs/:labId/veritapolicy/shared/received/:copyId/use-existing": "use the lab's own document for a system document",
  "POST /api/labs/:labId/veritapolicy/shared/received/:copyId/take": "take a newer version of a system document",
  "PUT /api/labs/:labId/veritapolicy/shared/received/:copyId/owner": "choose who owns a document",
  "POST /api/labs/:labId/veritapolicy/documents/:id/addenda": "write a lab's addendum",
  "DELETE /api/labs/:labId/veritapolicy/documents/:id/addenda/:addendumId": "take a lab's addendum off",
  "POST /api/labs/:labId/veritapolicy/documents/:id/recertify": "recertify a policy",
  // A clerical correction goes straight to the director's signature (B13 part 2), so it is the lab's own change to make.
  "POST /api/labs/:labId/veritapolicy/documents/:id/clerical-correction": "correct an approved policy",
  // B31: a change request is a reader of the lab asking, and accepting or declining one is the lab's own decision.
  "POST /api/labs/:labId/veritapolicy/documents/:id/change-requests": "ask for a change to a policy",
  "POST /api/labs/:labId/veritapolicy/documents/:id/change-requests/:requestId/accept": "accept a change request",
  "POST /api/labs/:labId/veritapolicy/documents/:id/change-requests/:requestId/decline": "decline a change request",
  "POST /api/labs/:labId/veritapolicy/attestations/:id/complete": "attest a policy",
  "POST /api/labs/:labId/veritapolicy/attestations/:id/score-quiz": "score a policy attestation quiz",
  "POST /api/labs/:labId/veritapolicy/delegations": "delegate policy approval",
  "POST /api/labs/:labId/veritapolicy/delegations/:id/revoke": "revoke a policy approval delegation",
  "POST /api/labs/:labId/veritapolicy/manuals/:manualId/approvers": "choose policy approvers",
  "DELETE /api/labs/:labId/veritapolicy/manuals/:manualId/approvers/:approverId": "remove a policy approver",
  "POST /api/labs/:labId/veritapolicy/workflows/:id/steps": "change a policy approval workflow",
  "DELETE /api/labs/:labId/veritapolicy/documents/:id": "delete a policy and its signatures",
  "DELETE /api/labs/:labId/veritapolicy/documents/:id/attestations/:assignmentId": "delete a policy attestation",
  // VeritaStock recalls: the assigned manager or the lab's owner or admin signs off and closes a case.
  "POST /api/labs/:labId/veritastock/recalls/:id/signoff": "sign off a recall",
  "POST /api/labs/:labId/veritastock/recalls/:id/close": "close a recall",
  // VeritaStock (B18): which item a manufacturer's GTIN is belongs to the location's own people.
  "POST /api/labs/:labId/inventory/:id/gtin": "attach a GTIN to an item",
  // VeritaMaintain, VeritaResponse
  "POST /api/labs/:labId/maintain-reviews": "sign the monthly maintenance review",
  // B29: the review summary goes out in the lab's name to its own medical director or designee.
  "POST /api/labs/:labId/maintain-reviews/send": "send the monthly maintenance review for sign-off",
  "POST /api/labs/:labId/equipment/:id/events": "log maintenance as performed",
  "POST /api/labs/:labId/equipment/:id/schedules/:scheduleId/complete": "complete a maintenance schedule",
  "POST /api/labs/:labId/equipment/:id/events/:eventId/correct": "correct a maintenance entry",
  "POST /api/labs/:labId/equipment/:id/events/:eventId/void": "void a maintenance entry",
  // B28: a signing link goes out in the lab's name to a vendor's technician, and accepting their signature is the lab's own review.
  "POST /api/labs/:labId/equipment/:id/events/:eventId/vendor-links": "make a vendor signing link",
  "POST /api/labs/:labId/equipment/:id/events/:eventId/vendor-links/:linkId/revoke": "withdraw a vendor signing link",
  "POST /api/labs/:labId/equipment/:id/events/:eventId/vendor-signature/accept": "accept a vendor's PM signature",
  // Attaching a vendor report can be what makes a vendor PM count as complete.
  "POST /api/labs/:labId/equipment/:id/events/:eventId/files": "attach a file to a maintenance entry",
  "POST /api/labs/:labId/equipment/:id/files/:fileId/remove": "remove a maintenance file",
  "POST /api/labs/:labId/equipment/:id/retire": "retire an instrument",
  "POST /api/labs/:labId/equipment/:id/restore": "restore a retired instrument",
  "POST /api/labs/:labId/equipment/:id/move": "move an instrument to another lab",
  "POST /api/labs/:labId/equipment/:id/downtime": "take an instrument out of service",
  "POST /api/labs/:labId/equipment/:id/downtime/:downtimeId/end": "put an instrument back in service",
  "PUT /api/labs/:labId/equipment/:id/downtime/:downtimeId": "correct an out of service period",
  "POST /api/labs/:labId/findings/:id/signoff": "sign off a finding",
  "PUT /api/labs/:labId/findings/:id/effectiveness-checks/:checkId": "verify a corrective action",
  // Assigning work emails a person in the lab's name; who does what is the lab's own decision (server/inspectionAssign.ts).
  "PUT /api/labs/:labId/findings/:id/assignee": "assign a finding to a person",
  "PUT /api/labs/:labId/veritascan/scans/:id/items/:itemId/assignee": "assign a VeritaScan item to a person",
  // B21: attaching a file to a VeritaScan item carries the uploader's word that it holds no patient information; removing one is the lab's call.
  "POST /api/labs/:labId/veritascan/checklist/items/:itemId/files": "attach a file to a VeritaScan item",
  "POST /api/labs/:labId/veritascan/checklist/items/:itemId/files/:fileId/remove": "remove a VeritaScan item's file",
  // VeritaQA: a laboratory's results, what it concluded about them, its leadership review and which laboratory an indicator
  // belongs to are its own people's (server/veritaqaPi.ts, server/qualityFindings.ts).
  "POST /api/labs/:labId/veritaqa/pi/entries": "enter a laboratory's quality results",
  "POST /api/labs/:labId/veritaqa/pi/entries/:id/rca": "document the root cause of a quality result",
  "POST /api/labs/:labId/veritaqa/pi/entries/:id/findings": "link a finding to a quality result",
  "DELETE /api/labs/:labId/veritaqa/pi/entries/:id/findings/:linkId": "unlink a finding from a quality result",
  "POST /api/labs/:labId/veritaqa/pi/metrics/:id/assign": "assign an account-wide indicator to a laboratory",
  "DELETE /api/labs/:labId/veritaqa/pi/metrics/:id": "delete an indicator and its results",
  "POST /api/labs/:labId/veritaqa/pi/plan/reviews": "record a leadership review of the quality plan",
  // VeritaPT: the review of an event, and what the laboratory concludes about an ungraded result, are the laboratory's own.
  "POST /api/labs/:labId/pt/event-reviews": "record a proficiency testing review",
  "POST /api/labs/:labId/pt/event-reviews/:id/director-review": "record a director PT review",
  "POST /api/labs/:labId/pt/investigations/:id/sign": "sign a proficiency testing investigation",
  "POST /api/labs/:labId/pt/investigations/:id/unlock": "unlock a signed proficiency testing investigation",
  "POST /api/labs/:labId/pt/results/:id/evaluations": "record an evaluation of a proficiency testing result",
  // Compliance digest: an acknowledgment is a reader's own word that they read the issue.
  "POST /api/labs/:labId/digest/issues/:id/ack": "acknowledge a compliance digest issue",
  // The notice email goes out in the lab's name to its own people; the lab's owner or an admin sends it (PR 5).
  "POST /api/labs/:labId/digest/issues/:id/notice": "send a compliance digest notice",
};

const present = (v: any) => v !== undefined && v !== null && v !== "" && v !== false && v !== 0;
const anyKey = (b: any, keys: string[]) => !!b && keys.some((k) => present(b[k]));
const QUAL_KEYS = ["qualificationsVerifiedAt", "qualificationsVerifiedBy", "qualifications_verified_at", "qualifications_verified_by"];
const IQCP_KEYS = ["approvedByName", "approved_by_name", "approved_by_user_id"];

// Routes that both set things up AND sign: refused only when the request
// carries a signature field.
const WHEN_SIGNING: Record<string, { test: (b: any) => boolean; what: string }> = {
  // The monthly review email goes out in the lab's name to its own medical director or designee.
  "PUT /api/labs/:labId/equipment-settings": { test: (b) => !!b && b.review_due_email !== undefined, what: "turn the lab's review emails on or off" },
  "PUT /api/labs/:labId/staff/competency/:employeeId": { test: (b) => JSON.stringify(b || {}).includes("\"signed_by"), what: "sign a staff competency record" },
  "POST /api/labs/:labId/pt/aa-records": { test: (b) => anyKey(b, ["director_id", "director_reviewed_at"]), what: "record a director PT review" },
  "PUT /api/labs/:labId/pt/aa-records/:id": { test: (b) => anyKey(b, ["director_id", "director_reviewed_at"]), what: "record a director PT review" },
  "POST /api/labs/:labId/findings": { test: (b) => anyKey(b, ["signed_by", "signed_at"]) || (present(b?.status) && b.status !== "open"), what: "create a closed or signed finding" },
  "PATCH /api/labs/:labId/iqcp/plans/:id": { test: (b) => anyKey(b, IQCP_KEYS) || b?.status === "complete", what: "approve an IQCP" },
  "PUT /api/labs/:labId/iqcp/plans/:id": { test: (b) => anyKey(b, IQCP_KEYS) || b?.status === "complete", what: "approve an IQCP" },
  "POST /api/labs/:labId/staff/employees": { test: (b) => anyKey(b, QUAL_KEYS), what: "verify staff qualifications" },
  "PUT /api/labs/:labId/staff/employees/:id": { test: (b) => anyKey(b, QUAL_KEYS), what: "verify staff qualifications" },
  "POST /api/labs/:labId/studies/:id/points/:idx/exclude": { test: (b) => anyKey(b, ["justification"]), what: "override a study verdict" },
  // B14c: a study save carrying a file import (server/studyFileImport.ts). B14a: or a value other than the laboratory's locked
  // acceptance criterion, which is the lab's owner's or admin's choice (server/labAcceptanceCriteria.ts).
  // B26: or setting aside one of the laboratory's acceptance rules for the study (server/labAcceptanceRules.ts).
  "PUT /api/labs/:labId/studies/:id": {
    test: (b) => (Array.isArray(b?.fileImports) && b.fileImports.length > 0) || anyKey(b, ["criterionOverrideReason"]) || (Array.isArray(b?.labRulesSetAside) && b.labRulesSetAside.length > 0),
    what: "import study results from a file or set aside the lab's locked acceptance criterion or one of its acceptance rules",
  },
  "POST /api/labs/:labId/members": { test: (b) => b?.role === "medical_director", what: "invite a medical director" },
  // Setting a document type to need no approval is the lab's decision; support may still set review and read-and-sign rules.
  "PUT /api/labs/:labId/veritapolicy/doc-types/:type": { test: (b) => !!b && b.requiresApproval !== undefined, what: "set whether a document type needs approval" },
  // Setting several VeritaScan items at once is setup; naming the person they belong to is the lab's (server/veritascanCarry.ts).
  "POST /api/labs/:labId/veritascan/scans/:id/items/bulk-set": { test: (b) => b?.owner_user_id != null, what: "assign VeritaScan items to a person" },
  "POST /api/labs/:labId/staff-portal-invites": { test: (b) => b?.deliverEmail === false, what: "take a staff invitation link instead of emailing it" },
  // VeritaStock (B18): support may add an item, not set its typed minimum and maximum or its GTIN (the location's own stock decisions).
  "POST /api/labs/:labId/inventory": { test: (b) => anyKey(b, ["min_level", "max_level", "gtin"]), what: "set an item's minimum and maximum or its GTIN" },
};

// Every exact route pattern refused or conditionally refused (receipt + PR).
export const VLS_SUPPORT_REFUSED_ROUTES = [...Object.keys(ALWAYS), ...Object.keys(WHEN_SIGNING).map((k) => `${k} (when signing)`)];

export function vlsSupportBlocked(method: string, routePath: string | undefined, body: any): string | null {
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return null;
  // No route pattern (should not happen inside a route): refuse every write.
  if (!routePath) return "make this change";
  const key = `${m} ${routePath}`;
  if (ALWAYS[key]) return ALWAYS[key];
  const cond = WHEN_SIGNING[key];
  if (cond && cond.test(body)) return cond.what;
  return null;
}

export function recordVlsActivity(sqlite: any, labId: number, userId: number, method: string, path: string, status: number, note: string | null = null) {
  try {
    sqlite.prepare("INSERT INTO vls_support_activity (lab_id, user_id, method, path, status, note, created_at) VALUES (?, ?, ?, ?, ?, ?, datetime('now'))")
      .run(labId, userId, method, path.slice(0, 300), status, note);
  } catch { /* activity logging must never break the request */ }
}
