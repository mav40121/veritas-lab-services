// shared/scanItemFiles.ts
//
// Files attached directly to a VeritaScan checklist item (B21, Michael 2026-12-02 option 1; server/veritascanItemFiles.ts).
// The same types and size limit as VeritaMaintain's service reports and certificates (shared/equipmentPm.ts), and the
// confirmation every upload needs before it is sent: the system repository's HIPAA acknowledgment, worded for a file that
// must hold no patient information at all.
export { EQUIP_FILE_ACCEPT as SCAN_FILE_ACCEPT, EQUIP_FILE_MAX_MB as SCAN_FILE_MAX_MB, EQUIP_FILE_TYPES as SCAN_FILE_TYPES } from "./equipmentPm";

export const SCAN_FILE_ATTESTATION =
  "HIPAA acknowledgment: I confirm this file contains no protected health information (PHI) and I accept responsibility for its contents.";

/** A file on an item as the screens get it (never its bytes). */
export interface ScanItemFile {
  id: number;
  checklist_item_id: number;
  original_filename: string;
  mime_type: string | null;
  file_size: number | null;
  uploaded_by_user_id: number | null;
  uploaded_by_name: string | null;
  uploaded_at: string;
}

export type ProofStatus = "green" | "amber" | "red";

/**
 * How a checklist item stands on Inspection Proof. Evidence is a web-address document from the evidence library, a linked
 * VeritaDC document or an attached file. Amber: a linked VeritaDC document isn't current, or a library document is past its
 * review date. A file has no review date, so it never makes an item amber; on its own it covers the item.
 */
export function proofStatus(
  links: Array<{ review_due_date: string | null }> | undefined,
  dc: Array<{ state: string }> | undefined,
  files: unknown[] | undefined,
  now: Date = new Date(),
): ProofStatus {
  if (!links?.length && !dc?.length && !files?.length) return "red";
  if (dc?.some((d) => d.state !== "current")) return "amber";
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  for (const link of links ?? []) {
    if (!link.review_due_date) continue;
    const due = new Date(link.review_due_date + "T00:00:00");
    if (due.getTime() < today.getTime()) return "amber";
  }
  return "green";
}
