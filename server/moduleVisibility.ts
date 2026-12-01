// server/moduleVisibility.ts
//
// B17 (2026-12-01): the server half of a module Hidden for one person in one laboratory (shared/moduleVisibility.ts).
// labScopeMiddleware (server/routes.ts) asks hiddenModuleForRequest on every /api/labs/:labId route and answers 403
// MODULE_HIDDEN; GET /api/labs/me carries hiddenModulesInLab for each lab so the navigation and module list leave it out.
// The person's seat in the lab is the one every edit check reads (server/seatContext.ts editSeatInLab). The lab's owner, its
// admins and its organization's owners and admins are never hidden from anything.

import { editSeatInLab, managesLab } from "./seatContext";
import { labRouteModule, seatHiddenModules } from "@shared/moduleVisibility";
import type { SeatModuleKey } from "@shared/schema";

/** The modules hidden for this person in this lab: none for anyone who manages the lab, else what their seat there hides. */
export function hiddenModulesInLab(sqlite: any, userId: number, labId: number): SeatModuleKey[] {
  const seat = editSeatInLab(sqlite, userId, labId, "permissions") as { permissions: string | null } | null;
  const hidden = seat ? seatHiddenModules(seat.permissions) : [];
  if (!hidden.length || managesLab(sqlite, userId, labId)) return [];
  return hidden;
}

/**
 * The module this lab-scoped request belongs to when it is hidden for the person making it, else null. `role` is
 * labScopeMiddleware's (an org admin and Veritas support read as admin), so a manager is let through before any lookup.
 */
export function hiddenModuleForRequest(sqlite: any, req: any, labId: number, role: string | null): SeatModuleKey | null {
  if (role === "owner" || role === "admin") return null;
  const routePath = typeof req.route?.path === "string" ? req.route.path : String(req.originalUrl || req.url || "");
  const module = labRouteModule(routePath, req.method);
  if (!module) return null;
  return hiddenModulesInLab(sqlite, Number(req.userId), labId).includes(module) ? module : null;
}
