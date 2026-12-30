// shared/functionPermissions.ts
//
// B24 (2026-12-03): three switches per editing seat, across every module, below the module's View, Edit or Hidden (B17):
// Export and download records, Import from files, and Delete, retire or void records. All three are on unless the lab's owner
// or an admin turns one off on the Members page (Module access), so every seat behaves exactly as before until then.
//
// Stored in the seat's permissions (user_seats.permissions, the mode shape) as functions: { export: false, ... }; only a switch
// that is off is stored, and a seat with no `functions` key has all three on. The lab's owner, its admins and an organization's
// owners and admins keep all three (anything stored is ignored once someone manages the lab), except an admin the lab's owner has
// limited (shared/adminModuleLimits.ts, Michael 2026-12-29), who is held to their seat's switches; Veritas support keeps its own rule; a view-only seat and a Staff login keep today's rules, so the switches apply to
// writer seats only.
//
// The server decides by the route Express matched (routeFunction below): labScopeMiddleware for every /api/labs/:labId route
// and authMiddleware for the rest (server/functionPermissions.ts), answering 403 with a code per function. A route that checks
// sign-in itself, or an action a body names (a study save carrying a file import), asks requireFunction in its handler.
// tests/integration/function-permissions.test.ts reads Express's routes and fails when a route whose path words say export,
// import or delete is neither guarded nor listed in FUNCTION_ROUTE_EXCEPTIONS with its reason.

export const FUNCTION_KEYS = ["export", "import", "delete"] as const;
export type FunctionKey = (typeof FUNCTION_KEYS)[number];

export const FUNCTION_LABELS: Record<FunctionKey, string> = {
  export: "Export and download records",
  import: "Import from files",
  delete: "Delete, retire or void records",
};

export const FUNCTION_DETAILS: Record<FunctionKey, string> = {
  export: "Excel, CSV, Word and PDF downloads, print copies, and Download all records, in every module",
  import: "Bringing records in from a spreadsheet or CSV file, in every module",
  delete: "Deleting, retiring, voiding, withdrawing or archiving a record, in every module",
};

export const FUNCTION_CODES: Record<FunctionKey, string> = {
  export: "EXPORT_NOT_ALLOWED",
  import: "IMPORT_NOT_ALLOWED",
  delete: "DELETE_NOT_ALLOWED",
};

const DOING: Record<FunctionKey, string> = {
  export: "Exporting and downloading records",
  import: "Importing records from files",
  delete: "Deleting, retiring and voiding records",
};

export function functionRefusedMessage(fn: FunctionKey): string {
  return `${DOING[fn]} is turned off for you in this laboratory. Ask the account owner or an admin if you need it.`;
}

/** The 403 answer's header naming the function, so every screen can say why (client/src/components/FunctionRefusalNotice.tsx). */
export const FUNCTION_REFUSED_HEADER = "X-Function-Refused";

export const BAD_FUNCTION_SETTING = "BAD_FUNCTION_SETTING";
export const FUNCTIONS_WRITER_SEAT_ONLY = "FUNCTIONS_WRITER_SEAT_ONLY";
export const FUNCTIONS_WRITER_SEAT_ONLY_MESSAGE =
  "These switches are for editing seats. A view-only seat and a Staff login keep their own rules, so nothing is turned off on them.";

const isFunctionKey = (k: string): k is FunctionKey => (FUNCTION_KEYS as readonly string[]).includes(k);

const parsePerms = (perms: unknown): any => {
  let p: any = perms;
  if (typeof p === "string") {
    try { p = JSON.parse(p || "{}"); } catch { return null; }
  }
  return p && typeof p === "object" && !Array.isArray(p) ? p : null;
};

/** The functions a seat's stored permissions turn off (functions[key] === false, mode shape only). Anything else gives none. */
export function seatFunctionsOff(perms: unknown): FunctionKey[] {
  const p = parsePerms(perms);
  if (!p || typeof p.mode !== "string" || !p.functions || typeof p.functions !== "object" || Array.isArray(p.functions)) return [];
  return FUNCTION_KEYS.filter((k) => p.functions[k] === false);
}

/** Why a `functions` value can't be stored, or null when it can: an object of export, import or delete, each true or false. */
export function badFunctionSetting(functions: unknown): string | null {
  if (!functions || typeof functions !== "object" || Array.isArray(functions)) return "functions must name export, import or delete, each on (true) or off (false).";
  for (const [k, v] of Object.entries(functions)) {
    if (!isFunctionKey(k)) return `${k} is not a function that can be switched (export, import or delete).`;
    if (typeof v !== "boolean") return `${k} must be on (true) or off (false).`;
  }
  return null;
}

/** The stored form of a `functions` value: only the switches that are off, or undefined when all three are on. */
export function storedFunctions(functions: Record<string, unknown> | null | undefined): Partial<Record<FunctionKey, false>> | undefined {
  const off = FUNCTION_KEYS.filter((k) => functions?.[k] === false);
  return off.length ? Object.fromEntries(off.map((k) => [k, false])) as Partial<Record<FunctionKey, false>> : undefined;
}

/** These settings on a seat's permissions: `functions` set to the switches that are off, or taken away when all are on. */
export function permissionsWithFunctions(perms: unknown, off: readonly FunctionKey[]): Record<string, unknown> {
  const p = { ...(parsePerms(perms) ?? {}) };
  const stored = storedFunctions(Object.fromEntries(off.map((k) => [k, false])));
  if (stored) p.functions = stored;
  else delete p.functions;
  return p;
}

// ── Which routes are which ──────────────────────────────────────────────────────────────────────────────────────────────────

/** A path segment that makes a route an export: a file format, export, download, print. */
const EXPORT_SEGMENT = /^(export|export-all|excel|xlsx|csv|pdf|pdf-all|docx|download|download-token|print|zip)$|\.(xlsx|docx|pdf|zip|csv)$|-(pdf|xlsx|excel|csv|zip)$/;
/** A path segment that makes a write an import from a file. */
const IMPORT_SEGMENT = /^(import|imports|file-imports|bulk-preview|bulk-commit)$|^import-/;
/** The last path segment of a POST, PUT or PATCH that deletes, retires or voids. */
const DELETE_LAST = /^(archive|retire|void|remove|delete|withdraw|deactivate|discontinue|purge)$/;

/** Routes whose path words don't say it, named one by one. */
export const FUNCTION_ROUTES_NAMED: ReadonlyArray<{ route: string; fn: FunctionKey; why: string }> = [
  { route: "POST /api/labs/:labId/staff/cms209", fn: "export", why: "the CMS 209 PDF" },
  { route: "POST /api/staff/cms209", fn: "export", why: "the CMS 209 PDF (older route)" },
  { route: "POST /api/labs/:labId/veritaceu/employees/:id/transcript", fn: "export", why: "a person's CE transcript PDF" },
  { route: "POST /api/productivity/leverage-report", fn: "export", why: "the VeritaPace leverage report PDF" },
  { route: "POST /api/labs/:labId/veritaqa/pi/metrics/:metricId/report", fn: "export", why: "a quality indicator's report PDF" },
  { route: "POST /api/pi/metrics/:metricId/report", fn: "export", why: "a quality indicator's report PDF (older route)" },
  { route: "GET /api/labs/:labId/veritapolicy/documents/:id/carried/original", fn: "export", why: "a carried-over document's original file, downloaded" },
  { route: "POST /api/labs/:labId/competency/survey-bundle", fn: "export", why: "the VeritaComp survey bundle PDF" },
  { route: "POST /api/labs/:labId/competency/method-history/preview", fn: "import", why: "reads a method history workbook" },
  { route: "POST /api/labs/:labId/competency/method-history/commit", fn: "import", why: "saves a method history workbook" },
  { route: "POST /api/labs/:labId/veritaqa/stewardship/antibiograms/:id/upload", fn: "import", why: "reads an antibiogram CSV from the LIS into the antibiogram" },
  // B27: QC results received through the API are an import from outside, as a file's are: storing the waiting ones by matching
  // their names, and taking a submission back (the file import's names and undo are the import function too). The sending itself
  // is under /api/v1/ (FUNCTION_PREFIX_EXCEPTIONS): a key is made by an organization's owner, who keeps every function.
  { route: "POST /api/labs/:labId/qc/api-results/match", fn: "import", why: "stores QC results received through the API by matching their names" },
  { route: "POST /api/labs/:labId/qc/api-submissions/:id/take-back", fn: "import", why: "takes back QC results received through the API, as an import's undo" },
];

const RETIRES = (v: unknown) => v === true || v === 1 || v === "1" || v === "yes" || v === "true";
const TURNS_OFF = (v: unknown) => v !== undefined && !RETIRES(v);

/**
 * Edits that retire a record by what the body says rather than by their path: refused as delete only when the body retires.
 * Each predicate reads the field the route itself reads.
 */
export const RETIRE_BY_BODY: ReadonlyArray<{ route: string; retires: (body: any) => boolean; what: string }> = [
  { route: "PATCH /api/labs/:labId/qc/control-lots/:id", retires: (b) => b?.status === "retired", what: "retiring a VeritaQC control lot" },
  { route: "PATCH /api/labs/:labId/veritascan/custom-items/:id", retires: (b) => b?.status === "retired", what: "retiring a VeritaScan custom question" },
  { route: "PATCH /api/labs/:labId/veritaceu/requirement-profiles/:id", retires: (b) => b?.status === "retired", what: "retiring a CE requirement profile" },
  { route: "PUT /api/labs/:labId/veritapolicy/groups/:id", retires: (b) => RETIRES(b?.retired), what: "retiring a VeritaDC group" },
  { route: "PUT /api/labs/:labId/veritatrack/groups/:id", retires: (b) => RETIRES(b?.retired), what: "retiring a VeritaTrack group" },
  { route: "PUT /api/labs/:labId/veritatrack/categories/:id", retires: (b) => RETIRES(b?.retired), what: "retiring a VeritaTrack category" },
  { route: "PUT /api/labs/:labId/veritastock/tissue/catalog/:id", retires: (b) => TURNS_OFF(b?.active), what: "retiring a tissue catalog row" },
  { route: "PUT /api/labs/:labId/temp-logs/units/:id", retires: (b) => TURNS_OFF(b?.active), what: "retiring a temperature log unit" },
  { route: "PUT /api/labs/:labId/stain-log/:equipmentId/rows/:rowId", retires: (b) => TURNS_OFF(b?.active), what: "retiring a stain log row" },
];

/** Paths no laboratory seat works through, or a person's own records: never one of these functions. */
export const FUNCTION_PREFIX_EXCEPTIONS: ReadonlyArray<{ prefix: string; why: string }> = [
  { prefix: "/api/admin/", why: "Veritas staff tools behind the admin secret; no laboratory seat reaches them" },
  { prefix: "/api/demo/", why: "the public demo's sample files, no laboratory's records" },
  { prefix: "/api/downloads/", why: "free documents from the website, no laboratory's records" },
  { prefix: "/api/intake-templates", why: "blank data templates from the website, no laboratory's records (server/intakeTemplates.ts)" },
  { prefix: "/api/why-veritacheck-pdf", why: "a free document from the website" },
  { prefix: "/api/public/", why: "a share link's own page; the link was made by an editor" },
  { prefix: "/api/surveyor/", why: "a surveyor link's own pages; the link was made by an editor" },
  { prefix: "/api/scheduling/", why: "the public booking calendar" },
  { prefix: "/api/auth/", why: "signing in, passwords and the hospital sign-in" },
  { prefix: "/api/staff-portal-session/", why: "a person's own records under My sign-offs" },
  { prefix: "/api/me/", why: "a person's own notices and invitations" },
  // B19 (server/apiV1.ts): read only, and an organization's API key is no seat. Only an organization's owner makes a key, and owners
  // keep every function, so the switches have nobody to limit there; no sign-in session reaches these paths.
  { prefix: "/api/v1/", why: "the API: an organization's API key only (a Read key, or a QC results key that sends control results), made by an organization's owner, who keeps every function" },
];

/** Routes whose path words say export, import or delete but that are none of them, each with its reason. */
export const FUNCTION_ROUTE_EXCEPTIONS: ReadonlyArray<{ route: string; why: string }> = [
  { route: "GET /api/pdf/:token", why: "hands over, once, a file a guarded route already made" },
  { route: "GET /api/zip/:token", why: "hands over, once, a file a guarded route already made" },
  { route: "GET /api/export-all/file/:token", why: "hands over, once, the owner's Download all records file" },
  { route: "DELETE /api/labs/:labId/members/:memberId", why: "takes a person out of the laboratory: the owner's and admins' own power, never a seat's" },
  { route: "DELETE /api/account/seats/:seatId", why: "the account owner closes a seat; never a seat's" },
  { route: "DELETE /api/rollup-groups/:id", why: "a person's own roll-up group of laboratories, not a laboratory record" },
  { route: "POST /api/organizations/:orgId/api-keys/:keyId/revoke", why: "ends an organization's API key: taking access away is never held back" },
  { route: "DELETE /api/v1{/*rest}", why: "the read-only API's answer to any write: 405, it deletes nothing" },
  { route: "DELETE /api/labs/:labId/director-delegations/:id", why: "a director's delegation of signing: signing rights stay as they are" },
  { route: "POST /api/labs/:labId/director-delegations/:id/revoke", why: "a director's delegation of signing: signing rights stay as they are" },
  { route: "POST /api/labs/:labId/veritapolicy/delegations/:id/revoke", why: "ends a delegation of VeritaDC approval: taking a right away is never held back" },
  { route: "DELETE /api/labs/:labId/veritapolicy/documents/:id/share-links/:linkId", why: "ends a share link: taking access away is never held back" },
  { route: "POST /api/labs/:labId/equipment/:id/events/:eventId/vendor-links/:linkId/revoke", why: "withdraws a vendor's one-time signing link (B28): taking access away is never held back; the row is kept" },
  { route: "DELETE /api/labs/:labId/veritapolicy/surveyor-links/:id", why: "ends a surveyor link: taking access away is never held back" },
  { route: "DELETE /api/labs/:labId/veritapolicy/email-templates/:reminderType", why: "puts a reminder email back to the standard words; a setting, not a record" },
  { route: "DELETE /api/labs/:labId/competency/programs/:id/not-applicable/:employeeId", why: "takes back a not-applicable mark, which puts the person back on the program; nothing is lost" },
  { route: "POST /api/labs/:labId/competency/employee/:employeeId/test-system/:instrumentId/signoffs/:signoffId/revoke", why: "a decision about a person's clearance on a test system, kept on the record; not removing one" },
  { route: "POST /api/labs/:labId/veritastock/recalls/:id/remove-stock", why: "takes recalled stock off the shelf counts; the recall and the stock's history stay" },
  { route: "POST /api/labs/:labId/veritastock/tissue/units/:id/dispose", why: "records a tissue's final disposition, a required entry; the unit's record stays" },
  { route: "POST /api/labs/:labId/veritacheck/acceptance-criteria/reset", why: "puts the acceptance criteria back to the standard values; a setting, not a record" },
  { route: "POST /api/labs/:labId/two-factor/reset/:userId", why: "the owner's or an admin's sign-in help for a person; not a record" },
  { route: "GET /api/labs/:labId/veritacheck/map-instruments/:mapInstrumentId/survey-bundle", why: "the screen's count of what a bundle would hold; the bundle itself is guarded" },
  { route: "GET /api/labs/:labId/competency/programs/:programId/blank-template-pdf", why: "a blank form with no records on it" },
  { route: "GET /api/labs/:labId/competency/method-history/template.xlsx", why: "an empty import template with no records on it" },
  { route: "GET /api/labs/:labId/competency/assessments/bulk-template", why: "an empty import template with no records on it" },
  { route: "GET /api/labs/:labId/intake-templates/:key", why: "a blank data template with only the laboratory's own name and CLIA on it, no records" },
  { route: "GET /api/staff/employees/template", why: "an empty import template with no records on it" },
  { route: "GET /api/labs/:labId/staff/employees/template", why: "an empty import template with no records on it" },
  { route: "GET /api/labs/:labId/veritapolicy/blank-forms/rose.docx", why: "a blank form with no records on it" },
  { route: "GET /api/labs/:labId/veritapolicy/templates/:policyId/docx", why: "a VeritaDC starter template, not the laboratory's records" },
  { route: "GET /api/labs/:labId/veritapolicy/templates/bundle.zip", why: "the VeritaDC starter templates, not the laboratory's records" },
  { route: "GET /api/labs/:labId/veritapolicy/templates/has-custom", why: "whether the starter templates carry the lab's own wording, for the screen" },
  { route: "POST /api/labs/:labId/qc/import-preview", why: "brings this laboratory's own VeritaQC results into a VeritaCheck study; no file" },
  { route: "PUT /api/labs/:labId/qc/import-mappings/:analyte", why: "remembers how this laboratory's own VeritaQC results fill a VeritaCheck study; no file" },
  { route: "POST /api/veritatrack/import-from-map", why: "builds VeritaTrack tasks from this laboratory's own VeritaMap; no file" },
  { route: "POST /api/labs/:labId/repository/documents/upload", why: "stores a document file as it is; reads no records from it" },
  { route: "POST /api/veritapolicy/policies/:id/upload", why: "stores a policy's document file as it is; reads no records from it" },
  { route: "POST /api/studies/:id/unarchive", why: "brings an archived study back; nothing is removed" },
  { route: "POST /api/labs/:labId/studies/:id/unarchive", why: "brings an archived study back; nothing is removed" },
  { route: "POST /api/labs/:labId/veritascan/scans/:id/items/bulk-set", why: "answers several checklist items at once on screen; no file" },
  { route: "POST /api/labs/:labId/staff/instruments-bulk/assign", why: "assigns several people to analyzers at once on screen; no file" },
  { route: "POST /api/labs/:labId/veritapolicy/approvals/bulk", why: "approves several documents at once on screen; no file" },
  { route: "GET /api/labs/:labId/veritapolicy/email-templates", why: "reminder email wording, a setting; not a record or a file" },
  { route: "PUT /api/labs/:labId/veritapolicy/email-templates/:reminderType", why: "reminder email wording, a setting; not a record or a file" },
  { route: "GET /api/labs/:labId/access-report", why: "the access report on screen; its workbook is guarded" },
  { route: "GET /api/labs/:labId/veritastock/waste-report", why: "the waste report on screen; its PDF and Excel are guarded" },
  { route: "GET /api/labs/:labId/pt/report", why: "the VeritaPT report on screen; its PDF and Excel are guarded" },
  { route: "GET /api/labs/:labId/veritaqa/pi/report", why: "the quality indicator report on screen; its PDF and Excel are guarded" },
  { route: "GET /api/org-quality/report", why: "the organization's quality report on screen; its PDF and Excel are guarded" },
  { route: "GET /api/labs/:labId/veritacheck/assay-report/analytes", why: "the assay report's choices on screen; the PDF is guarded" },
  { route: "GET /api/labs/:labId/veritacheck/assay-report/studies", why: "the assay report's choices on screen; the PDF is guarded" },
  { route: "GET /api/staff/cms209-readiness", why: "what the CMS 209 still needs, on screen; the PDF is guarded" },
  { route: "GET /api/labs/:labId/staff/cms209-readiness", why: "what the CMS 209 still needs, on screen; the PDF is guarded" },
  { route: "POST /api/csp-report", why: "the browser's security report to us; no laboratory records" },
];

const SEGMENT_EXCEPTION = new Set(FUNCTION_ROUTE_EXCEPTIONS.map((e) => e.route));
const NAMED = new Map(FUNCTION_ROUTES_NAMED.map((r) => [r.route, r.fn]));
const BY_BODY = new Map(RETIRE_BY_BODY.map((r) => [r.route, r.retires]));

/**
 * The function a route needs, or null. `routePath` is Express's route path ("/api/labs/:labId/studies/:id/export.xlsx"), the
 * method the request's; `body` (a request's parsed body) only matters for the edits in RETIRE_BY_BODY. Delete is read before
 * import and export: an HTTP DELETE is always a delete, but for the exceptions.
 */
export function routeFunction(routePath: string, method: string, body?: unknown): FunctionKey | null {
  const path = String(routePath || "").split("?")[0];
  const m = String(method || "").toUpperCase();
  if (!path.startsWith("/api/")) return null;
  if (FUNCTION_PREFIX_EXCEPTIONS.some((e) => path.startsWith(e.prefix))) return null;
  const key = `${m} ${path}`;
  if (SEGMENT_EXCEPTION.has(key)) return null;
  const named = NAMED.get(key);
  if (named) return named;
  const retires = BY_BODY.get(key);
  if (retires) return retires(body) ? "delete" : null;
  const segments = path.split("/").filter(Boolean);
  const last = segments[segments.length - 1] ?? "";
  const write = m !== "GET" && m !== "HEAD" && m !== "OPTIONS";
  if (m === "DELETE" || (write && DELETE_LAST.test(last))) return "delete";
  if (write && segments.some((s) => IMPORT_SEGMENT.test(s))) return "import";
  if (m !== "OPTIONS" && segments.some((s) => EXPORT_SEGMENT.test(s))) return "export";
  return null;
}
