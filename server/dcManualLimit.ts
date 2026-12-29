// server/dcManualLimit.ts
//
// B17 (2026-12-01): VeritaDC edit limited to chosen manuals (shared/dcManualLimit.ts). requireModuleEdit("veritapolicy") in
// server/routes.ts is the check every VeritaDC write already goes through; after a seat passes it with Edit, it asks
// dcManualRefusal here. A route is judged by the path Express matched: a document by its id (and everything done to it), a
// manual by its id or the parent a new one goes under, a bulk approval by every document in it, and a read-and-sign assignment
// by its scope. A new document is multipart, so its manual is read in the route after the upload (req.dcManualLimit). Anything
// else that needs VeritaDC edit (settings, approval routes, groups, delegations, email notices, surveyor links, system document
// copies, IQCP, the older master list) covers the whole laboratory and is refused to a limited editor. Reads are never limited.
// The lab's owner, its admins and a seat without Edit on VeritaDC are never limited, except an admin the owner has limited
// (shared/adminModuleLimits.ts), who is judged by their seat like any editor.

import { editSeatInLab } from "./seatContext";
import { managesLabWithoutLimits } from "./adminModuleLimits";
import { effectiveSeatPermission } from "@shared/seatEditRule";
import { LAB_WIDE_CHANGE_MESSAGE, manualLimitMessage, manualsUnder, MANUAL_NOT_ALLOWED, seatManualLimit } from "@shared/dcManualLimit";
import type { SeatPermissions } from "@shared/schema";

export interface ManualLimit {
  /** The chosen manuals and their sub-manuals. */
  ids: Set<number>;
  /** The chosen manuals' names, for the message. */
  names: string[];
}
export type Refusal = { status: number; body: { error: string; code: string } };

/** The limit from chosen manual ids, read against this lab's manuals (another lab's id counts for nothing). */
function limitFrom(sqlite: any, labId: number, chosen: number[]): ManualLimit {
  const manuals = sqlite.prepare("SELECT id, parent_id, name FROM policy_manuals WHERE lab_id = ?").all(labId) as Array<{ id: number; parent_id: number | null; name: string }>;
  return {
    ids: manualsUnder(manuals, chosen),
    names: chosen.map((id) => manuals.find((m) => m.id === id)?.name).filter((n): n is string => !!n),
  };
}

/** This person's VeritaDC edit limit in this lab, or null when not limited (manages the lab unlimited, no seat, no Edit, nothing chosen). */
export function dcManualLimitFor(sqlite: any, userId: number, labId: number): ManualLimit | null {
  const seat = editSeatInLab(sqlite, userId, labId, "permissions, seat_type") as { permissions: string | null; seat_type: string | null } | null;
  const chosen = seat ? seatManualLimit(seat.permissions) : null;
  if (!chosen) return null;
  let perms: SeatPermissions = null;
  try { perms = JSON.parse(seat!.permissions || "{}"); } catch { return null; }
  if (effectiveSeatPermission(seat!.seat_type, perms, "veritapolicy") !== "edit") return null;
  if (managesLabWithoutLimits(sqlite, userId, labId)) return null;
  return limitFrom(sqlite, labId, chosen);
}

export const inLimit = (limit: ManualLimit, manualId: unknown): boolean => manualId != null && manualId !== "" && limit.ids.has(Number(manualId));
export const outsideLimit = (limit: ManualLimit): Refusal => ({ status: 403, body: { error: manualLimitMessage(limit.names), code: MANUAL_NOT_ALLOWED } });
const labWide: Refusal = { status: 403, body: { error: LAB_WIDE_CHANGE_MESSAGE, code: MANUAL_NOT_ALLOWED } };

const DC = "/api/labs/:labId/veritapolicy";

/** A document's manual: undefined when the document isn't in this lab (the route answers that), else its manual id or null. */
function documentManual(sqlite: any, labId: number, docId: unknown): number | null | undefined {
  const row = sqlite.prepare("SELECT manual_id FROM policy_documents WHERE id = ? AND lab_id = ?").get(Number(docId), labId) as { manual_id: number | null } | undefined;
  return row ? row.manual_id : undefined;
}

/**
 * For one VeritaDC write by someone whose seat (stored permissions `perms`, already judged Edit) may limit them to chosen
 * manuals: null when it may go ahead, else the refusal. "deferred" when the manual comes in the upload (a new document).
 */
export function dcManualRefusal(sqlite: any, req: any, labId: number, perms: unknown): Refusal | "deferred" | null {
  if (req.method === "GET" || req.method === "HEAD") return null;
  const chosen = seatManualLimit(perms);
  if (!chosen) return null;
  const limit = limitFrom(sqlite, labId, chosen);
  const path: string = typeof req.route?.path === "string" ? req.route.path : "";
  if (!path.startsWith(DC + "/")) return labWide; // IQCP, the older master list and settings: the whole laboratory
  const rest = path.slice(DC.length);
  const body = req.body || {};
  const docOk = (id: unknown): boolean | undefined => {
    const m = documentManual(sqlite, labId, id);
    return m === undefined ? undefined : inLimit(limit, m);
  };
  // A document by its id, and everything done to it (versions, submit, approve, reject, recall, archive, restore, notes, links,
  // share links, quiz, attestations, addenda, clerical correction, re-certify). A move names where it goes too.
  if (/^\/documents\/:id(\/|$)/.test(rest) || /^\/shared\/masters\/:id\//.test(rest)) {
    const ok = docOk(req.params.id);
    if (ok === false) return outsideLimit(limit);
    if (rest === "/documents/:id" && req.method === "PATCH" && body.manualId !== undefined && !inLimit(limit, body.manualId)) return outsideLimit(limit);
    return null;
  }
  if (rest === "/documents" && req.method === "POST") return "deferred";
  if (rest === "/manuals" && req.method === "POST") return inLimit(limit, body.parentId) ? null : outsideLimit(limit);
  if (rest === "/manuals/:id") {
    if (!inLimit(limit, req.params.id)) return outsideLimit(limit);
    if (req.method === "PUT" && Object.prototype.hasOwnProperty.call(body, "parentId") && !inLimit(limit, body.parentId)) return outsideLimit(limit);
    return null;
  }
  if (/^\/manuals\/:manualId\/approvers(\/|$)/.test(rest)) return inLimit(limit, req.params.manualId) ? null : outsideLimit(limit);
  if (rest === "/approvals/bulk") {
    const items = Array.isArray(body.items) ? body.items : [];
    return items.some((i: any) => docOk(i?.documentId) === false) ? outsideLimit(limit) : null;
  }
  if (rest === "/read-sign" || rest === "/read-sign/notice") {
    if (body.scope === "lab") return outsideLimit(limit);
    if (body.scope === "manual") return inLimit(limit, body.id) ? null : outsideLimit(limit);
    if (body.scope === "document") return docOk(body.id) === false ? outsideLimit(limit) : null;
    return null; // the route answers a bad scope
  }
  if (rest === "/read-sign/:assignmentId") {
    const a = sqlite.prepare("SELECT scope_type, manual_id, document_id FROM policy_read_sign_assignments WHERE id = ? AND lab_id = ?").get(Number(req.params.assignmentId), labId) as any;
    if (!a) return null;
    if (a.scope_type === "manual") return inLimit(limit, a.manual_id) ? null : outsideLimit(limit);
    if (a.scope_type === "document") return docOk(a.document_id) === false ? outsideLimit(limit) : null;
    return outsideLimit(limit);
  }
  return labWide;
}
