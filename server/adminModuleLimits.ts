// server/adminModuleLimits.ts
//
// The server half of an admin's Module access (shared/adminModuleLimits.ts; Michael 2026-12-29, option 1). Every module check that
// let the lab's owner and its admins through without reading their seat asks here instead:
//   - managesLabWithoutLimits replaces managesLab in the module checks: requireModuleEdit's twin moduleEditInLab
//     (server/labAccessGuard.ts), hidden modules (server/moduleVisibility.ts), VeritaDC manuals (server/dcManualLimit.ts) and the
//     export, import and delete switches (server/functionPermissions.ts);
//   - roleSkipsModuleChecks replaces labScopeMiddleware's "owner or admin passes" in those same checks;
//   - adminLimitedInLab is requireModuleEdit's own test (server/routes.ts).
// An admin the owner has limited is judged by their seat in the lab, exactly as an editor is. Everyone else is unchanged: the owner,
// an admin with no marker on their seat, Veritas support (no seat) and every member who doesn't manage the lab. managesLab itself
// is unchanged and still answers "may manage this lab's people and settings".

import { editSeatInLab, managesLab } from "./seatContext";
import { adminLimitsApply, ADMIN_LIMITS_KEY } from "@shared/adminModuleLimits";

/** The lab's owner: labs.owner_user_id, or an active membership with the owner role. Never limited. */
export function isOwnerOfLab(sqlite: any, userId: number, labId: number): boolean {
  return !!sqlite
    .prepare(
      `SELECT 1 AS ok FROM labs WHERE id = @lab AND owner_user_id = @user
       UNION SELECT 1 AS ok FROM lab_members WHERE lab_id = @lab AND user_id = @user AND status = 'active' AND role = 'owner'
       LIMIT 1`,
    )
    .get({ lab: labId, user: userId });
}

/** Whether this person holds the marker on any active seat. Nobody did before 2026-12-29, so every other request stops here. */
function holdsAdminLimitsAnywhere(sqlite: any, userId: number): boolean {
  return !!sqlite.prepare(`SELECT 1 FROM user_seats WHERE seat_user_id = ? AND status = 'active' AND permissions LIKE ? LIMIT 1`).get(userId, `%"${ADMIN_LIMITS_KEY}":true%`);
}

/**
 * True when the lab's owner has limited this person here: the marker on their seat in the lab (the seat every edit check reads,
 * editSeatInLab), an editing seat, and they aren't the owner. Callers ask it only of someone who manages the lab.
 */
export function adminLimitedInLab(sqlite: any, userId: number, labId: number): boolean {
  const user = Number(userId), lab = Number(labId);
  if (!(user > 0) || !(lab > 0) || !holdsAdminLimitsAnywhere(sqlite, user) || isOwnerOfLab(sqlite, user, lab)) return false;
  const seat = editSeatInLab(sqlite, user, lab, "permissions, seat_type") as { permissions: string | null; seat_type: string | null } | null;
  return !!seat && adminLimitsApply(seat.seat_type, seat.permissions);
}

/** managesLab for the module checks: the owner, or an admin the owner hasn't limited here. A limited admin is judged by their seat. */
export function managesLabWithoutLimits(sqlite: any, userId: number, labId: number): boolean {
  return managesLab(sqlite, userId, labId) && !adminLimitedInLab(sqlite, userId, labId);
}

/**
 * For labScopeMiddleware's role (an organization admin and Veritas support read as admin): true when that role lets this request
 * skip the module checks, as owners and admins always did; false for an admin the owner has limited here.
 */
export function roleSkipsModuleChecks(sqlite: any, req: any, labId: number, role: string | null | undefined): boolean {
  if (role === "owner") return true;
  if (role !== "admin") return false;
  if (req?.scope?.viaVlsSupport) return true;
  return !adminLimitedInLab(sqlite, Number(req?.userId), labId);
}
