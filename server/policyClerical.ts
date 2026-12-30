// server/policyClerical.ts
//
// VeritaDC clerical corrections (B13 part 2, Michael 2026-11-28, option 1). Labs ask whether an administrator can fix a clerical
// error in place. 42 CFR 493.1251(d): "Procedures and changes in procedures must be approved, signed, and dated by the current
// laboratory director before use." So nothing changes without a signature, and a correction asks for exactly one:
//   - An editor uploads the corrected file against the approved version and types what was fixed (POST .../clerical-correction in
//     routes.ts). It is the next minor version; the earlier one stays in history. The document reads in review on one step,
//     "Clerical correction", which goes to the medical director or designee by the route's own rule (canUserApproveStep's
//     medical_director role: the designated director, an owner or admin designee, a manual's named approver, a delegation).
//     Until it is signed, Staff logins, share links and the inspector's link keep reading the approved version (BUG-151).
//   - That step is one policy_approval_steps row with workflow_id 0, in no route, so no route screen lists or edits it.
//     getCurrentPendingStep gives it while the current version's clerical_status is 'pending', so the approval queue, the bell,
//     bulk approval, the email notice and the approve and reject routes treat it as any step.
//   - Signed: the document is approved at the corrected version, its review date stays (a correction is not a review), and
//     clerical_status is 'approved'. A read-and-sign or attestation on the version it corrected counts on it in every lab
//     (policyMinorRevision.ts signatureStillCurrent reads clericalChain), and staff are shown what was fixed.
//   - Rejected (the signer says it isn't clerical): back to draft as any rejection, clerical_status 'declined'. Recalled by its
//     owner: 'withdrawn'. Either way the full route is the way on, and the version carries nothing over.
import { versionLabel } from "../shared/policyVersion";
import { CLERICAL_STEP_NAME, type ClericalStatus } from "../shared/policyClerical";

export interface ClericalStepRow {
  id: number;
  workflow_id: number;
  step_order: number;
  step_name: string;
  required_role: string;
  specific_user_id: number | null;
  approver_group_id: number | null;
  allow_self_approval: number;
}

const STEP_SQL = `SELECT id, workflow_id, step_order, step_name, required_role, specific_user_id, approver_group_id, allow_self_approval
  FROM policy_approval_steps WHERE workflow_id = 0 AND step_name = ? AND archived_at IS NULL ORDER BY id LIMIT 1`;

/** The one step every clerical correction waits on. Made the first time it is needed; it is the same row for every laboratory. */
export function clericalStep(sqlite: any): ClericalStepRow {
  const found = sqlite.prepare(STEP_SQL).get(CLERICAL_STEP_NAME) as ClericalStepRow | undefined;
  if (found) return found;
  sqlite.prepare(
    `INSERT INTO policy_approval_steps (workflow_id, step_order, step_name, required_role, specific_user_id, allow_self_approval)
     VALUES (0, 1, ?, 'medical_director', NULL, 0)`
  ).run(CLERICAL_STEP_NAME);
  return sqlite.prepare(STEP_SQL).get(CLERICAL_STEP_NAME) as ClericalStepRow;
}

/** Whether this step id is the clerical correction step. */
export function isClericalStepId(sqlite: any, stepId: number | null | undefined): boolean {
  if (stepId == null) return false;
  return !!sqlite.prepare("SELECT 1 FROM policy_approval_steps WHERE id = ? AND workflow_id = 0 AND step_name = ?").get(stepId, CLERICAL_STEP_NAME);
}

function statusOf(sqlite: any, versionId: number | null | undefined): ClericalStatus | null {
  if (versionId == null) return null;
  try {
    return ((sqlite.prepare("SELECT clerical_status AS s FROM policy_versions WHERE id = ?").get(versionId) as any)?.s ?? null) as ClericalStatus | null;
  } catch {
    return null; // a database from before the column: nothing is a clerical correction
  }
}

/** The step a version waits on while it is a clerical correction not yet signed, or null. */
export function clericalPendingStep(sqlite: any, versionId: number | null | undefined): ClericalStepRow | null {
  return statusOf(sqlite, versionId) === "pending" ? clericalStep(sqlite) : null;
}

/** Whether this version is a clerical correction that was signed. */
export function isSignedClerical(sqlite: any, versionId: number | null | undefined): boolean {
  return statusOf(sqlite, versionId) === "approved";
}

/** Set where a pending clerical correction stands now (approved on its signature, declined on a rejection, withdrawn on a recall). */
export function settleClerical(sqlite: any, versionId: number | null | undefined, to: Exclude<ClericalStatus, "pending">): boolean {
  if (versionId == null) return false;
  try {
    return sqlite.prepare("UPDATE policy_versions SET clerical_status = ? WHERE id = ? AND clerical_status = 'pending'").run(to, versionId).changes > 0;
  } catch {
    return false;
  }
}

/**
 * The versions a signature still answers for, read from this one back: the version itself, then, while a version is a signed
 * clerical correction, the version it corrected. A correction of a correction reaches back through both.
 */
export function clericalChain(sqlite: any, versionId: number | null | undefined): number[] {
  if (versionId == null) return [];
  const chain: number[] = [versionId];
  let at: number = versionId;
  try {
    const step = sqlite.prepare("SELECT clerical_of_version_id AS prev, clerical_status AS s FROM policy_versions WHERE id = ?");
    for (let i = 0; i < 1000; i++) {
      const row = step.get(at) as { prev: number | null; s: string | null } | undefined;
      if (!row || row.s !== "approved" || row.prev == null || chain.includes(row.prev)) break;
      chain.push(row.prev);
      at = row.prev;
    }
  } catch { /* no columns yet: the version alone */ }
  return chain;
}

/** The same chain for every version of a laboratory's documents at once, for readers that work in bulk. */
export function clericalChainsForLab(sqlite: any, labId: number): (versionId: number | null | undefined) => number[] {
  const prevOf = new Map<number, number>();
  try {
    for (const r of sqlite.prepare(
      `SELECT v.id, v.clerical_of_version_id AS prev FROM policy_versions v JOIN policy_documents d ON d.id = v.document_id
        WHERE d.lab_id = ? AND v.clerical_status = 'approved' AND v.clerical_of_version_id IS NOT NULL`
    ).all(labId) as any[]) prevOf.set(r.id, r.prev);
  } catch { /* no columns yet */ }
  return (versionId) => {
    if (versionId == null) return [];
    const chain = [versionId];
    let at = versionId;
    while (prevOf.has(at) && !chain.includes(prevOf.get(at)!)) { at = prevOf.get(at)!; chain.push(at); }
    return chain;
  };
}

export interface ClericalInfo {
  version_id: number;
  version_label: string | null;
  of_version_id: number | null;
  of_version_label: string | null;
  note: string;
  status: ClericalStatus;
}

const INFO_SQL = `SELECT v.id, v.version_number, v.version_major, v.version_minor, v.clerical_note AS note, v.clerical_status AS status,
    o.id AS of_id, o.version_number AS o_number, o.version_major AS o_major, o.version_minor AS o_minor
  FROM policy_versions v LEFT JOIN policy_versions o ON o.id = v.clerical_of_version_id
  WHERE v.id = ? AND v.clerical_status IS NOT NULL`;

/**
 * What a version says about itself as a clerical correction, or null when it isn't one. hidePrior is the lab's organization
 * setting (server/priorSystemName.ts): a correction of a PolicyStat import's 0.0 version names it "No version (carried over)".
 */
export function clericalInfo(sqlite: any, versionId: number | null | undefined, hidePrior = false): ClericalInfo | null {
  if (versionId == null) return null;
  let r: any;
  try { r = sqlite.prepare(INFO_SQL).get(versionId); } catch { return null; }
  if (!r) return null;
  return {
    version_id: r.id,
    version_label: versionLabel(r, hidePrior),
    of_version_id: r.of_id ?? null,
    of_version_label: r.of_id != null ? versionLabel({ version_number: r.o_number, version_major: r.o_major, version_minor: r.o_minor }, hidePrior) : null,
    note: r.note ?? "",
    status: r.status,
  };
}

/**
 * What was fixed between the version someone signed and the current one, newest first: each signed clerical correction in the
 * current version's chain after the signed version. Empty when the signature is on the current version or isn't in its chain.
 */
export function clericalChangesSince(sqlite: any, currentVersionId: number | null | undefined, signedVersionId: number | null | undefined, hidePrior = false): ClericalInfo[] {
  const chain = clericalChain(sqlite, currentVersionId);
  const at = signedVersionId == null ? -1 : chain.indexOf(signedVersionId);
  if (at <= 0) return [];
  return chain.slice(0, at).map((v) => clericalInfo(sqlite, v, hidePrior)).filter((c): c is ClericalInfo => !!c);
}
