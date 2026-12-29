// server/functionPermissions.ts
//
// B24 (2026-12-03): the server half of the three function switches per editing seat (shared/functionPermissions.ts): Export
// and download records, Import from files, and Delete, retire or void records. labScopeMiddleware (server/routes.ts) asks
// functionOffForRequest on every /api/labs/:labId route; authMiddleware asks functionOffForOtherRoute on every route without
// labScopeMiddleware (the older routes with no lab in their path), judged over every lab the request could land in, as the
// hidden-module check is (server/moduleVisibility.ts). A route that checks sign-in itself, or an action its body names, calls
// requireFunction in its handler. A refusal is 403 with the function's code and the X-Function-Refused header.
//
// The seat read is the one every edit check reads (server/seatContext.ts editSeatInLab). The lab's owner, its admins and an
// organization's owners and admins are never limited, nor is Veritas support (no seat); a view-only seat and a Staff login
// keep today's rules. An admin the owner has limited (shared/adminModuleLimits.ts) is judged by their seat like any editor.

import { editSeatInLab, labsRequestCanReach } from "./seatContext";
import { managesLabWithoutLimits, roleSkipsModuleChecks } from "./adminModuleLimits";
import { isReadOnlySeatType } from "@shared/seatEditRule";
import { permissionsWithSettings } from "@shared/moduleVisibility";
import {
  FUNCTION_CODES, FUNCTION_REFUSED_HEADER, functionRefusedMessage, routeFunction, seatFunctionsOff, type FunctionKey,
} from "@shared/functionPermissions";

/**
 * A permissions save that doesn't set the switches keeps the ones the seat holds (Account Settings, an older tab, the Veritas
 * admin repair), so nothing turns a function back on by accident. A legacy flat map is put in the mode shape first (the same
 * module settings), since a `functions` key in a flat map would read as a module.
 */
export function withKeptFunctions(permissions: Record<string, unknown>, storedPerms: unknown, seatType?: string | null): Record<string, unknown> {
  const { functions: _notSet, ...body } = permissions;
  const off = seatFunctionsOff(storedPerms);
  if (!off.length) return body;
  const shaped = typeof body.mode === "string" ? body : permissionsWithSettings(body, {}, seatType);
  return { ...shaped, functions: Object.fromEntries(off.map((k) => [k, false])) };
}

/** The functions turned off for this person in this lab: none for anyone who manages it unlimited or on a read-only seat, else what their writer seat holds. */
export function functionsOffInLab(sqlite: any, userId: number, labId: number): FunctionKey[] {
  const seat = editSeatInLab(sqlite, userId, labId, "permissions, seat_type") as { permissions: string | null; seat_type: string | null } | null;
  if (!seat || isReadOnlySeatType(seat.seat_type)) return [];
  const off = seatFunctionsOff(seat.permissions);
  if (!off.length || managesLabWithoutLimits(sqlite, userId, labId)) return [];
  return off;
}

export function functionRefusalBody(fn: FunctionKey) {
  return { error: functionRefusedMessage(fn), code: FUNCTION_CODES[fn], function: fn };
}

export function sendFunctionRefusal(res: any, fn: FunctionKey) {
  res.set(FUNCTION_REFUSED_HEADER, fn);
  return res.status(403).json(functionRefusalBody(fn));
}

const routePathOf = (req: any): string => (typeof req.route?.path === "string" ? req.route.path : String(req.originalUrl || req.url || ""));

/**
 * For a /api/labs/:labId route: the function this request needs when it is off for the person making it, else null. `role` is
 * labScopeMiddleware's (an org admin and Veritas support read as admin), so a manager is let through before any lookup, unless
 * the owner has limited them here.
 */
export function functionOffForRequest(sqlite: any, req: any, labId: number, role: string | null): FunctionKey | null {
  if (roleSkipsModuleChecks(sqlite, req, labId, role)) return null;
  const fn = routeFunction(routePathOf(req), req.method, req.body);
  if (!fn) return null;
  return functionsOffInLab(sqlite, Number(req.userId), labId).includes(fn) ? fn : null;
}

/** Whether this person holds any active seat with a function switched off. Nobody did before B24, so every other request stops here. */
function limitsAnything(sqlite: any, userId: number): boolean {
  return !!sqlite.prepare(`SELECT 1 FROM user_seats WHERE seat_user_id = ? AND status = 'active' AND permissions LIKE '%"functions"%' LIMIT 1`).get(userId);
}

/** Off in any lab this request could land in (the URL's lab; else the labs the header, the query and the body name, or the default labs). */
function offInReach(sqlite: any, req: any, userId: number, fn: FunctionKey): boolean {
  if (!(userId > 0) || !limitsAnything(sqlite, userId)) return false;
  return labsRequestCanReach(sqlite, userId, req).some((labId) => functionsOffInLab(sqlite, userId, labId).includes(fn));
}

/**
 * For a route without labScopeMiddleware (that one judges its own): authMiddleware asks this. The older routes with no lab in
 * their path are judged over every lab the request could land in; off in any of them refuses, as the hidden-module rule does.
 */
export function functionOffForOtherRoute(sqlite: any, req: any): FunctionKey | null {
  const stack = req.route?.stack;
  if (Array.isArray(stack) && stack.some((s: any) => s.handle?.name === "labScopeMiddleware")) return null;
  const fn = routeFunction(routePathOf(req), req.method, req.body);
  if (!fn) return null;
  return offInReach(sqlite, req, Number(req.userId), fn) ? fn : null;
}

/**
 * The helper a handler calls when the route alone doesn't say it: a route that checks sign-in itself (pass the user it
 * verified), or a function the body names (a study save carrying a file import). False after sending the refusal.
 */
export function requireFunction(sqlite: any, req: any, res: any, fn: FunctionKey, verifiedUserId?: number): boolean {
  const userId = Number(verifiedUserId ?? req.userId);
  const labId = Number(req.scope?.labId ?? req.params?.labId);
  const role = req.scope?.role ?? null;
  const off = Number.isInteger(labId) && labId > 0 && req.params?.labId
    ? !roleSkipsModuleChecks(sqlite, req, labId, role) && functionsOffInLab(sqlite, userId, labId).includes(fn)
    : offInReach(sqlite, req, userId, fn);
  if (!off) return true;
  sendFunctionRefusal(res, fn);
  return false;
}
