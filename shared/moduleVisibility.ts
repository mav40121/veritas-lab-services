// shared/moduleVisibility.ts
//
// B17 (2026-12-01): a module can be Hidden for one person in one laboratory, besides View and Edit. A hidden module is not in
// that person's navigation or module list, and the server refuses that module's lab-scoped routes for them (403 MODULE_HIDDEN)
// in labScopeMiddleware, the check every /api/labs/:labId route already goes through (server/routes.ts). The owner of the lab,
// its admins and an organization's owners and admins are never hidden from anything, and Veritas support reads as an admin;
// the one exception is an admin the lab's owner has limited (shared/adminModuleLimits.ts, Michael 2026-12-29).
//
// Stored in the seat's permissions (user_seats.permissions, the mode shape): overrides[module] = 'hidden'. For every edit check
// Hidden reads as 'view' (shared/schema.ts resolveSeatPermission), so a hidden module never edits. A seat with no 'hidden' value
// behaves exactly as before.
//
// One person's own records the product shows elsewhere stay theirs: My sign-offs (/staff-access) and the bell read through
// /api/staff-portal-session/* and /api/me/*, never through a module's lab route, so a hidden VeritaComp or VeritaDC still leaves
// that person their own competency, quizzes, read-and-sign list and document lookup. KEPT_READS below are the few lookups other
// modules' screens make into a module's routes; they stay open, read only, each for the reason given.

import { resolveSeatPermission, SEAT_MODULE_KEYS, SEAT_MODULE_LABELS, type SeatModuleKey, type SeatModuleSetting, type SeatPermissions, type SeatPermMode } from "./schema";
import { isReadOnlySeatType } from "./seatEditRule";

export const MODULE_HIDDEN = "MODULE_HIDDEN";

export function moduleHiddenMessage(key: string): string {
  const label = (SEAT_MODULE_LABELS as Record<string, string>)[key] ?? key;
  return `${label} is hidden for you in this laboratory. Ask the account owner or an admin if you need it.`;
}

/** The modules a seat's stored permissions hide (overrides set to 'hidden'). A JSON string is parsed; anything else gives none. */
export function seatHiddenModules(perms: unknown): SeatModuleKey[] {
  let p: any = perms;
  if (typeof p === "string") {
    try { p = JSON.parse(p || "{}"); } catch { return []; }
  }
  if (!p || typeof p !== "object" || Array.isArray(p)) return [];
  const named = typeof p.mode === "string" ? p.overrides : p;
  if (!named || typeof named !== "object" || Array.isArray(named)) return [];
  return SEAT_MODULE_KEYS.filter((k) => named[k] === "hidden");
}

/** The settings a person can be given per module. */
export const MODULE_SETTINGS = ["view", "edit", "hidden"] as const;

/** The first module whose stored setting isn't View, Edit or Hidden, or null when every one is. */
export function badModuleSetting(perms: unknown): string | null {
  if (!perms || typeof perms !== "object" || Array.isArray(perms)) return null;
  const p: any = perms;
  const named = typeof p.mode === "string" ? p.overrides : p;
  if (!named || typeof named !== "object" || Array.isArray(named)) return null;
  for (const [k, v] of Object.entries(named)) if (!(MODULE_SETTINGS as readonly unknown[]).includes(v)) return k;
  return null;
}

const parsePerms = (perms: unknown): any => {
  if (typeof perms !== "string") return perms && typeof perms === "object" && !Array.isArray(perms) ? perms : null;
  try { const p = JSON.parse(perms || "{}"); return p && typeof p === "object" && !Array.isArray(p) ? p : null; } catch { return null; }
};

/** Each module's setting as a seat holds it: Hidden, else what the edit check reads (a Staff or view-only seat reads View). */
export function moduleSettingsOf(perms: unknown, seatType?: string | null): Record<SeatModuleKey, SeatModuleSetting> {
  const p = parsePerms(perms);
  const hidden = new Set<string>(seatHiddenModules(p));
  const out = {} as Record<SeatModuleKey, SeatModuleSetting>;
  for (const k of SEAT_MODULE_KEYS) {
    out[k] = hidden.has(k) ? "hidden" : isReadOnlySeatType(seatType) ? "view" : resolveSeatPermission(p as SeatPermissions, k);
  }
  return out;
}

/**
 * The permissions to store for these settings, keeping the seat's mode (Edit all and View all still take in modules added
 * later) and anything else it holds; only a module that differs from the mode's own default is written as an override. A legacy
 * flat map becomes the mode shape (edit_all when every key it held was edit, else custom). A Staff or view-only seat is stored
 * view_all.
 */
export function permissionsWithSettings(perms: unknown, settings: Partial<Record<string, SeatModuleSetting>>, seatType?: string | null): Record<string, unknown> {
  const p = parsePerms(perms) ?? {};
  const modeShape = typeof p.mode === "string";
  const legacyKeys = modeShape ? [] : Object.keys(p);
  let mode: SeatPermMode = modeShape && ["edit_all", "view_all", "custom"].includes(p.mode) ? p.mode
    : legacyKeys.length > 0 && legacyKeys.every((k) => p[k] === "edit") ? "edit_all" : "custom";
  if (isReadOnlySeatType(seatType)) mode = "view_all";
  const fallback: SeatModuleSetting = mode === "edit_all" ? "edit" : "view";
  const overrides: Record<string, SeatModuleSetting> = {};
  if (modeShape && p.overrides && typeof p.overrides === "object") {
    for (const [k, v] of Object.entries(p.overrides)) if (!(SEAT_MODULE_KEYS as readonly string[]).includes(k)) overrides[k] = v as SeatModuleSetting;
  }
  const current = moduleSettingsOf(p, seatType);
  for (const k of SEAT_MODULE_KEYS) {
    const v = settings[k] ?? current[k];
    if (v !== fallback) overrides[k] = v;
  }
  const { overrides: _old, mode: _mode, ...rest } = modeShape ? p : {};
  return { ...rest, mode, ...(Object.keys(overrides).length ? { overrides } : {}) };
}

/**
 * The first path segment after /api/labs/:labId, by module. Every lab route's segment is either here or in
 * LAB_SEGMENTS_NOT_A_MODULE; tests/integration/hide-module-manual-limit-role-name.test.ts reads Express's routes and fails on one
 * that is in neither.
 */
export const LAB_SEGMENT_MODULE: Record<string, SeatModuleKey> = {
  studies: "veritacheck", veritacheck: "veritacheck",
  veritamap: "veritamap",
  veritascan: "veritascan",
  competency: "veritacomp", veritacomp: "veritacomp",
  staff: "veritastaff", veritaceu: "veritastaff",
  "nys-cq": "veritastaff", // NYS CLEP certificates of qualification: VeritaStaff's NYS certificates tab (server/nysCq.ts)
  pt: "veritapt",
  veritapolicy: "veritapolicy", iqcp: "veritapolicy", repository: "veritapolicy",
  veritalab: "veritalab",
  veritatrack: "veritatrack",
  veritaqa: "veritabench", schedule: "veritabench",
  veritastock: "veritastock", inventory: "veritastock",
  findings: "veritaresponse",
  veritaops: "veritaops",
  equipment: "veritamaintain", "equipment-settings": "veritamaintain", "stain-log": "veritamaintain", "maintain-reviews": "veritamaintain", "temp-logs": "veritamaintain",
  qc: "veritaqc",
  // NYS CLEP PR 4: New York's Facility Personnel Form, on VeritaStaff (server/nysFpf.ts); the workbook download is its own segment.
  "nys-fpf": "veritastaff", "nys-fpf.xlsx": "veritastaff",
};

/** Lab routes that belong to no one module: the lab's people and settings, and the views across modules. Never hidden. */
export const LAB_SEGMENTS_NOT_A_MODULE: readonly string[] = [
  "members", "staff-portal-invites", "staff-roster-status", "seat-invites", "transfer-ownership", "medical-director",
  "two-factor", "vls-support", "account-status", "access-report", "access-report.xlsx", "export-all", "jurisdiction",
  "scope-probe", "getting-started", "assignable-people", "director-delegations",
  "readiness", "compliance", "digest", "instruments", // Inspection Readiness, the compliance score, the digest and the analyzer trail read across modules
  "shared-files", // a leadership location's shared files (server/leadershipLocation.ts), no module's
  "intake-templates", // blank data templates carrying the lab's name and CLIA, for every area (server/intakeTemplates.ts), no module's
];

/**
 * Reads other modules' screens make into a module's routes, kept open for a person who has that module hidden. GET only, by
 * Express route path after /api/labs/:labId. Anything a module's own screens read that isn't here is refused.
 */
export const KEPT_READS: ReadonlyArray<{ path: string; module: SeatModuleKey; why: string }> = [
  { path: "/veritamap/maps", module: "veritamap", why: "the lab's analyzers, which VeritaCheck verification and VeritaComp pick from" },
  { path: "/veritamap/maps/:id/instruments", module: "veritamap", why: "the lab's analyzers, which VeritaCheck verification picks from" },
  { path: "/veritamap/instruments-flat", module: "veritamap", why: "the lab's analyzers, which VeritaStaff assigns people to" },
  { path: "/veritacheck/lab-instruments", module: "veritacheck", why: "the lab's analyzers, which VeritaQC and VeritaMaintain pick from" },
  { path: "/staff/employees", module: "veritastaff", why: "the roster VeritaComp and VeritaPT pick people from (a Staff login still gets only its own row)" },
  { path: "/staff/qualified-observers", module: "veritastaff", why: "the observers VeritaComp offers on a competency record" },
  { path: "/veritapolicy/documents", module: "veritapolicy", why: "the document list VeritaMap, VeritaMaintain and VeritaScan link a procedure from" },
  { path: "/veritapolicy/documents/:id/render", module: "veritapolicy", why: "a procedure linked from another module opens; the procedure manual stays available to the people testing (42 CFR 493.1251(a))" },
  { path: "/veritapolicy/documents/:id/versions/:versionId/render", module: "veritapolicy", why: "the approved version of a procedure linked from another module opens, as above" },
  { path: "/temp-logs/units", module: "veritamaintain", why: "the storage units VeritaStock's tissue form picks from" },
];

const LAB_PREFIX = /^\/api\/labs\/[^/]+/;

/**
 * The module a lab route belongs to, or null (not one module's, not a lab route, or a kept read). `routePath` is Express's route
 * path ("/api/labs/:labId/veritamap/maps/:id") or, failing that, the URL's path.
 */
export function labRouteModule(routePath: string, method: string): SeatModuleKey | null {
  const path = String(routePath || "").split("?")[0];
  if (!LAB_PREFIX.test(path)) return null;
  const rest = path.replace(LAB_PREFIX, "");
  const segment = rest.split("/")[1] ?? "";
  const module = LAB_SEGMENT_MODULE[segment] ?? null;
  if (!module) return null;
  const m = String(method || "").toUpperCase();
  if ((m === "GET" || m === "HEAD") && KEPT_READS.some((k) => k.path === rest)) return null;
  return module;
}

/**
 * The first path segment of an older route with no laboratory in its path (/api/<segment>/...), by module. authMiddleware judges
 * these (server/moduleVisibility.ts hiddenModuleForOtherRoute) over every lab the request could land in. Not here, so never
 * hidden: My sign-offs (/api/staff-portal-session) and the bell (/api/me), a person's own records; the public booking calendar
 * (/api/scheduling); sign-in, account, readiness, organization and roll-up routes, which are no one module's.
 */
export const UNSCOPED_SEGMENT_MODULE: Record<string, SeatModuleKey> = {
  studies: "veritacheck", veritacheck: "veritacheck",
  veritamap: "veritamap",
  veritascan: "veritascan",
  competency: "veritacomp", veritacomp: "veritacomp",
  staff: "veritastaff",
  pt: "veritapt", veritapt: "veritapt",
  veritapolicy: "veritapolicy", iqcp: "veritapolicy", "system-documents": "veritapolicy",
  veritalab: "veritalab",
  veritatrack: "veritatrack",
  pi: "veritabench", productivity: "veritabench", "staffing-studies": "veritabench", "staffing-grid": "veritabench",
  inventory: "veritastock",
  findings: "veritaresponse",
  veritaops: "veritaops",
};

/**
 * The older twins of KEPT_READS' analyzer lists, kept open the same way: GET only, the same fields as the lab route beside them
 * (GET /api/labs/:labId/veritamap/maps and .../maps/:id/instruments). VeritaCheck verification and VeritaComp's program builder
 * read the lab routes when a lab is active and fall back to these when none is.
 */
export const KEPT_OLDER_READS: ReadonlyArray<{ path: string; module: SeatModuleKey; why: string }> = [
  { path: "/api/veritamap/maps", module: "veritamap", why: "the lab's analyzers, which VeritaCheck verification and VeritaComp pick from (as /api/labs/:labId/veritamap/maps)" },
  { path: "/api/veritamap/maps/:id/instruments", module: "veritamap", why: "the lab's analyzers, which VeritaCheck verification picks from (as /api/labs/:labId/veritamap/maps/:id/instruments)" },
];

/** The module any API route belongs to: a lab route as labRouteModule reads it, an older route by its first segment. */
export function routeModule(routePath: string, method: string): SeatModuleKey | null {
  const path = String(routePath || "").split("?")[0];
  if (LAB_PREFIX.test(path)) return labRouteModule(path, method);
  const m = String(method || "").toUpperCase();
  if ((m === "GET" || m === "HEAD") && KEPT_OLDER_READS.some((k) => k.path === path)) return null;
  return UNSCOPED_SEGMENT_MODULE[path.match(/^\/api\/([^/]+)/)?.[1] ?? ""] ?? null;
}

/**
 * The module a screen path belongs to: an app page (/labs/:labId/veritamap-app/...) or a module link in the navigation and the
 * All Modules page (/veritamap, /veritadc, /calculator ...). Null for anything else.
 */
const APP_PATH_MODULE: Array<[RegExp, SeatModuleKey]> = [
  [/^\/veritacheck(\/|$)/, "veritacheck"],
  [/^\/veritamap(-app)?(\/|$)/, "veritamap"],
  [/^\/veritascan(-app)?(\/|$)/, "veritascan"],
  [/^\/veritacomp(-app)?(\/|$)/, "veritacomp"],
  [/^\/(veritastaff(-app)?|veritaceu-app)(\/|$)/, "veritastaff"],
  [/^\/veritapt(\/|$)/, "veritapt"],
  [/^\/(veritadc|veritapolicy(-app)?)(\/|$)/, "veritapolicy"],
  [/^\/veritalab(-app)?(\/|$)/, "veritalab"],
  [/^\/veritatrack(-app)?(\/|$)/, "veritatrack"],
  [/^\/(veritabench|calculator)(\/|$)/, "veritabench"],
  [/^\/veritastock(\/|$)/, "veritastock"],
  [/^\/veritaresponse(\/|$)/, "veritaresponse"],
  [/^\/veritaops(-app)?(\/|$)/, "veritaops"],
  [/^\/equipment-app(\/|$)/, "veritamaintain"],
  [/^\/veritaqc(-app)?(\/|$)/, "veritaqc"],
];

export function screenPathModule(path: string): SeatModuleKey | null {
  const p = String(path || "").split(/[?#]/)[0].replace(/^\/labs\/\d+(?=\/)/, "");
  for (const [re, key] of APP_PATH_MODULE) if (re.test(p)) return key;
  return null;
}
