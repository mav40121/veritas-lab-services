// shared/adminModuleLimits.ts
//
// Module access for an admin (Michael 2026-12-29, "Module access on admin rows (Changes: every lab): 1, 2 or 3?", answered "1").
// The lab's owner, and only the owner, can give an admin the Module access an editing seat has on the Members page: View, Edit or
// Hidden per module (B17), VeritaDC edit in chosen manuals (B17) and the export, import and delete switches (B24). The server
// then holds that admin to it in every module check, as it holds any editor. Until now an admin skipped every module check, and
// nothing read an admin's stored seat permissions, so those may be stale: the limits apply to an admin only once the owner's save
// has written the marker `adminLimits: true` on the admin's seat in that lab. With no marker an admin works exactly as before,
// so nobody's access changed when this shipped. Saving every module at Edit, every function on and every manual clears it.
//
//   - The lab's owner is never limited, and nobody can change their own Module access.
//   - An admin (of the lab, or of its organization, with a seat in the lab) can be limited only by the owner. Another admin, an
//     organization admin with no ownership, and Veritas support can't set or clear it.
//   - The limits are set on an editing seat. An admin whose seat in the lab is a Staff login or view-only has none to set.
//   - Managing the lab is not a module: members, roles, invitations, seats and the lab's settings stay with every admin.
//
// One rule for the screens and the API: server/adminModuleLimits.ts (managesLabWithoutLimits, roleSkipsModuleChecks) for every
// module check, GET /api/labs/me (adminModuleSettings, hiddenModules, dcManualLimit, functionsOff) for the screens, and
// moduleAccessButtonFor for the Members page's button and PATCH .../members/:memberId/permissions.

import { isReadOnlySeatType } from "./seatEditRule";
import { moduleSettingsOf, permissionsWithSettings } from "./moduleVisibility";
import { seatFunctionsOff } from "./functionPermissions";
import { seatManualLimit } from "./dcManualLimit";
import { SEAT_MODULE_KEYS } from "./schema";

export const ADMIN_LIMITS_KEY = "adminLimits";

export const OWN_MODULE_ACCESS = "OWN_MODULE_ACCESS";
export const OWN_MODULE_ACCESS_MESSAGE = "Nobody can change their own Module access. Ask the lab's owner.";
export const OWNER_NEVER_LIMITED = "OWNER_NEVER_LIMITED";
export const OWNER_NEVER_LIMITED_MESSAGE = "The lab's owner sees and edits every module, so nothing can be limited for them.";
export const ADMIN_ACCESS_OWNER_ONLY = "ADMIN_ACCESS_OWNER_ONLY";
export const ADMIN_ACCESS_OWNER_ONLY_MESSAGE = "Only the lab's owner can set an admin's Module access.";
export const ADMIN_LIMITS_WRITER_SEAT_ONLY = "ADMIN_LIMITS_WRITER_SEAT_ONLY";
export const ADMIN_LIMITS_WRITER_SEAT_ONLY_MESSAGE =
  "An admin's Module access is set on an editing seat. This admin's seat here is a Staff login or view-only, so there is nothing to limit.";

const parsePerms = (perms: unknown): any => {
  let p: any = perms;
  if (typeof p === "string") {
    try { p = JSON.parse(p || "{}"); } catch { return null; }
  }
  return p && typeof p === "object" && !Array.isArray(p) ? p : null;
};

/** True when a seat's stored permissions carry the owner's limits for an admin (mode shape with adminLimits: true). */
export function seatHasAdminLimits(perms: unknown): boolean {
  const p = parsePerms(perms);
  return !!p && typeof p.mode === "string" && p[ADMIN_LIMITS_KEY] === true;
}

/** Whether an admin's seat holds them to its Module access: the marker on an editing seat. */
export function adminLimitsApply(seatType: string | null | undefined, perms: unknown): boolean {
  return !isReadOnlySeatType(seatType) && seatHasAdminLimits(perms);
}

/** True when the permissions limit nothing: every module Edit, no function off, VeritaDC in every manual. */
export function permissionsLimitNothing(perms: unknown, seatType?: string | null): boolean {
  const p = parsePerms(perms);
  const settings = moduleSettingsOf(p, seatType);
  return SEAT_MODULE_KEYS.every((k) => settings[k] === "edit") && seatFunctionsOff(p).length === 0 && seatManualLimit(p) === null;
}

/** The permissions without the marker. Every save that isn't the owner's on an admin stores this. */
export function withoutAdminLimits(perms: Record<string, unknown>): Record<string, unknown> {
  const { [ADMIN_LIMITS_KEY]: _marker, ...rest } = perms;
  return rest;
}

/** The same for a value from a request body that may not be an object (a new seat's permissions): an object loses the marker, anything else is as given. */
export function stripAdminLimits<T>(perms: T): T {
  return perms && typeof perms === "object" && !Array.isArray(perms) ? (withoutAdminLimits(perms as Record<string, unknown>) as T) : perms;
}

/**
 * What the owner's save stores for an admin: the mode shape, with the marker unless it limits nothing (then without it, so the
 * admin is back to working as every admin did before).
 */
export function withAdminLimitsMarker(perms: Record<string, unknown>, seatType?: string | null): Record<string, unknown> {
  const body = withoutAdminLimits(perms);
  const shaped = typeof body.mode === "string" ? body : { ...permissionsWithSettings(body, {}, seatType), ...(body.functions !== undefined ? { functions: body.functions } : {}) };
  return permissionsLimitNothing(shaped, seatType) ? shaped : { ...shaped, [ADMIN_LIMITS_KEY]: true };
}

/** A save from anywhere else (Account Settings, the Veritas repair route) keeps the marker the seat holds, and can't add one. */
export function withKeptAdminLimits(perms: Record<string, unknown>, storedPerms: unknown): Record<string, unknown> {
  const body = withoutAdminLimits(perms);
  return seatHasAdminLimits(storedPerms) && typeof body.mode === "string" ? { ...body, [ADMIN_LIMITS_KEY]: true } : body;
}

export interface AccessButtonFacts {
  /** The person looking manages members here (owner, admin, organization admin). */
  viewerManages: boolean;
  /** The person looking is the lab's owner. */
  viewerIsOwner: boolean;
  /** The row is the person looking. */
  isSelf: boolean;
  /** The row is the lab's owner. */
  targetIsOwner: boolean;
  /** The row manages the lab (an admin, or an organization admin). */
  targetManages: boolean;
  /** The row holds a seat in this lab (the limits live there). */
  targetHasSeat: boolean;
  /** That seat's type. */
  targetSeatType?: string | null;
}

/**
 * Whether this person may open and save Module access for this row: someone who manages members, on another person's row with a
 * seat here; on an admin's row, only the lab's owner, and only on an editing seat; never on the owner's row or their own.
 */
export function moduleAccessButtonFor(f: AccessButtonFacts): boolean {
  if (!f.viewerManages || !f.targetHasSeat || f.isSelf || f.targetIsOwner) return false;
  if (f.targetManages) return f.viewerIsOwner && !isReadOnlySeatType(f.targetSeatType);
  return true;
}

/** Why a save of this row's Module access is refused, or null when it may go ahead (the server's half of moduleAccessButtonFor). */
export function moduleAccessRefusal(f: Omit<AccessButtonFacts, "targetHasSeat" | "targetSeatType">): { code: string; error: string } | null {
  if (f.isSelf) return { code: OWN_MODULE_ACCESS, error: OWN_MODULE_ACCESS_MESSAGE };
  if (f.targetIsOwner) return { code: OWNER_NEVER_LIMITED, error: OWNER_NEVER_LIMITED_MESSAGE };
  if (f.targetManages && !f.viewerIsOwner) return { code: ADMIN_ACCESS_OWNER_ONLY, error: ADMIN_ACCESS_OWNER_ONLY_MESSAGE };
  return null;
}
