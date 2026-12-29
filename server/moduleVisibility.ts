// server/moduleVisibility.ts
//
// B17 (2026-12-01): the server half of a module Hidden for one person in one laboratory (shared/moduleVisibility.ts).
// labScopeMiddleware (server/routes.ts) asks hiddenModuleForRequest on every /api/labs/:labId route and answers 403
// MODULE_HIDDEN; GET /api/labs/me carries hiddenModulesInLab for each lab so the navigation and module list leave it out.
// The person's seat in the lab is the one every edit check reads (server/seatContext.ts editSeatInLab). The lab's owner, its
// admins and its organization's owners and admins are never hidden from anything, except an admin the owner has limited
// (shared/adminModuleLimits.ts), who is judged by their seat like anyone else.

import { editSeatInLab, labsRequestCanReach } from "./seatContext";
import { managesLabWithoutLimits, roleSkipsModuleChecks } from "./adminModuleLimits";
import { labRouteModule, routeModule, seatHiddenModules } from "@shared/moduleVisibility";
import type { SeatModuleKey } from "@shared/schema";

/** The modules hidden for this person in this lab: none for anyone who manages the lab unlimited, else what their seat there hides. */
export function hiddenModulesInLab(sqlite: any, userId: number, labId: number): SeatModuleKey[] {
  const seat = editSeatInLab(sqlite, userId, labId, "permissions") as { permissions: string | null } | null;
  const hidden = seat ? seatHiddenModules(seat.permissions) : [];
  if (!hidden.length || managesLabWithoutLimits(sqlite, userId, labId)) return [];
  return hidden;
}

/**
 * The module this lab-scoped request belongs to when it is hidden for the person making it, else null. `role` is
 * labScopeMiddleware's (an org admin and Veritas support read as admin), so a manager is let through before any lookup, unless
 * the owner has limited them here.
 */
export function hiddenModuleForRequest(sqlite: any, req: any, labId: number, role: string | null): SeatModuleKey | null {
  if (roleSkipsModuleChecks(sqlite, req, labId, role)) return null;
  const routePath = typeof req.route?.path === "string" ? req.route.path : String(req.originalUrl || req.url || "");
  const module = labRouteModule(routePath, req.method);
  if (!module) return null;
  return hiddenModulesInLab(sqlite, Number(req.userId), labId).includes(module) ? module : null;
}

/** Whether this person holds any active seat with a module set to Hidden. Nobody did before B17, so every other request stops here. */
function hidesAnything(sqlite: any, userId: number): boolean {
  return !!sqlite.prepare(`SELECT 1 FROM user_seats WHERE seat_user_id = ? AND status = 'active' AND permissions LIKE '%"hidden"%' LIMIT 1`).get(userId);
}

/**
 * For a route that doesn't run labScopeMiddleware (that one judges its own): authMiddleware asks this. The older routes with no
 * laboratory in their path (/api/veritamap/..., UNSCOPED_SEGMENT_MODULE) and the few lab routes without labScopeMiddleware are
 * judged over every lab the request could land in (labsRequestCanReach: the URL's lab; else the labs the active-lab header, the
 * query and the body name, and with no valid header the default labs), the resolution the Staff rule uses in authMiddleware.
 * Hidden in any of them refuses, as that rule does. The three /api/studies routes check sign-in themselves, without
 * authMiddleware, and call this from their handlers with the user they verified.
 */
export function hiddenModuleForOtherRoute(sqlite: any, req: any, verifiedUserId?: number): SeatModuleKey | null {
  const stack = req.route?.stack;
  if (Array.isArray(stack) && stack.some((s: any) => s.handle?.name === "labScopeMiddleware")) return null;
  const routePath = typeof req.route?.path === "string" ? req.route.path : String(req.originalUrl || req.url || "");
  const module = routeModule(routePath, req.method);
  const userId = Number(verifiedUserId ?? req.userId);
  if (!module || !hidesAnything(sqlite, userId)) return null;
  return labsRequestCanReach(sqlite, userId, req).some((labId) => hiddenModulesInLab(sqlite, userId, labId).includes(module)) ? module : null;
}
