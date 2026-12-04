// shared/apiAccess.ts
//
// The read-only API for a health system's own systems (B19, 2026-12-04; server/apiKeys.ts, server/apiV1.ts). An organization's
// owner makes an API key on the API access page; the key reads, never writes, the laboratories it was given, under /api/v1/.
// The server and the two screens (client/src/pages/ApiAccessPage.tsx and ApiDocsPage.tsx) read the same numbers and the same
// list of endpoints, so the documentation can't drift from what the server answers (tests/integration/readonly-api.test.ts
// checks every documented field against a live answer).

/** Every key starts with this, so a key pasted where a sign-in goes is plainly not one, and a sign-in token can't be one. */
export const API_KEY_PREFIX = "vla_";
/** The random part: 32 bytes, base64url (43 characters). */
export const API_KEY_RANDOM_BYTES = 32;
export const API_KEY_PATTERN = /^vla_[A-Za-z0-9_-]{43}$/;
/** How much of a key the list shows (the prefix and the first 8 characters), so the owner can tell keys apart. */
export const API_KEY_SHOWN_CHARS = API_KEY_PREFIX.length + 8;

export const API_KEY_NAME_MAX = 80;
export const API_KEY_EXPIRY_DAYS_DEFAULT = 365;
export const API_KEY_EXPIRY_DAYS_MAX = 730;
export const API_KEY_EXPIRY_CHOICES: ReadonlyArray<{ days: number; label: string }> = [
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 180, label: "6 months" },
  { days: 365, label: "1 year" },
  { days: 730, label: "2 years" },
];
/** Active (not revoked, not expired) keys one organization may hold at once. */
export const API_KEYS_PER_ORGANIZATION_MAX = 25;

/** Requests one key may make in a minute; the next answers 429 with Retry-After. */
export const API_RATE_LIMIT_PER_MINUTE = 60;
/** Requests one organization's keys may make in a minute between them (security review, 2026-12-04). */
export const API_ORG_RATE_LIMIT_PER_MINUTE = 120;
/** Requests from one address in a minute with a key that can't be used (unknown, revoked, expired) before the address waits. */
export const API_FAILED_AUTH_PER_MINUTE = 30;
/** How long competency and verification coverage, which work out a whole laboratory, are kept before they are worked out again. */
export const API_CACHE_SECONDS = 60;
export const API_PAGE_SIZE_DEFAULT = 100;
export const API_PAGE_SIZE_MAX = 500;
/** How long each use of a key is kept on the key's use log. */
export const API_USE_LOG_KEEP_DAYS = 730;

export const API_BASE_URL = "https://www.veritaslabservices.com";

export type ApiKeyStatus = "active" | "expired" | "revoked";

export interface ApiKeyView {
  id: number;
  name: string;
  /** The first characters of the key, e.g. vla_AbCd1234 */
  shown: string;
  status: ApiKeyStatus;
  lab_scope: "all" | "chosen";
  labs: { id: number; name: string }[];
  created_by: string;
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
}

export interface ApiEndpointDoc {
  path: string;
  title: string;
  what: string;
  params: { name: string; what: string }[];
  /** The fields of each row (or of the answer, for one that isn't a list). */
  fields: { name: string; what: string }[];
  /** Where the fields above sit in the answer: "data" (a page of rows) or "" (the answer itself). */
  rowsAt: "data" | "";
  example: string;
}

const PAGING = [
  { name: "page", what: "Which page, from 1 (default 1)." },
  { name: "per_page", what: `Rows per page, 1 to ${API_PAGE_SIZE_MAX} (default ${API_PAGE_SIZE_DEFAULT}).` },
];
const SINCE = { name: "updated_since", what: "Only rows changed on or after this date or moment (for example 2026-12-01 or 2026-12-01T14:00:00Z)." };
const curl = (path: string) => `curl -H "Authorization: Bearer vla_YOUR_KEY" "${API_BASE_URL}${path}"`;

/** The endpoints, in the order the documentation shows them. */
export const API_ENDPOINTS: ApiEndpointDoc[] = [
  {
    path: "/api/v1/labs",
    title: "Laboratories",
    what: "The laboratories this key reaches.",
    params: [...PAGING, SINCE],
    fields: [
      { name: "id", what: "The laboratory's id, used in every other path." },
      { name: "name", what: "The laboratory's name." },
      { name: "clia_number", what: "Its CLIA number." },
      { name: "accreditors", what: "Its accrediting bodies (CAP, TJC, COLA, AABB, ISO); empty when CLIA only." },
      { name: "organization", what: "The organization (id and name)." },
      { name: "groups", what: "The organization's regions and groups this laboratory is in (id, name, kind)." },
      { name: "time_zone", what: "The laboratory's time zone; dates are its own calendar days." },
      { name: "updated_at", what: "When the laboratory's settings last changed." },
    ],
    rowsAt: "data",
    example: curl("/api/v1/labs"),
  },
  {
    path: "/api/v1/labs/{id}/readiness",
    title: "Inspection readiness",
    what: "The Inspection Readiness page's counts for one laboratory, by module.",
    params: [],
    fields: [
      { name: "lab", what: "The laboratory (id, name, clia_number)." },
      { name: "as_of", what: "The laboratory's calendar day the counts were made on." },
      { name: "modules", what: "One entry per module: key, label, status (ok, attention, overdue, not_set_up), overdue, due_soon, other, total and the headline the page shows." },
      { name: "overall", what: "The laboratory's overall status and totals." },
    ],
    rowsAt: "",
    example: curl("/api/v1/labs/12/readiness"),
  },
  {
    path: "/api/v1/labs/{id}/competency",
    title: "Competency (VeritaComp™)",
    what: "Each testing person on the laboratory's roster, with each method's competency status, last sign-off and next due date, as the competency register reads them. For the organization's own HR and learning systems.",
    params: PAGING,
    fields: [
      { name: "roster_id", what: "The person's roster id in VeritaStaff™." },
      { name: "first_name", what: "First name, as on the roster." },
      { name: "last_name", what: "Last name, as on the roster." },
      { name: "title", what: "Title, as on the roster." },
      { name: "status", what: "overdue, not_cleared, due_30, due_90 or compliant (status_label has the register's words)." },
      { name: "status_label", what: "The register's words for the status." },
      { name: "next_item", what: "What is due next." },
      { name: "next_due", what: "When it is due (YYYY-MM-DD), or null." },
      { name: "methods", what: "Each assigned method: method, complexity, status (initial_not_signed, remediation_open, overdue, due_30, due_90, current), status_label, last_signoff (milestone, date, determination), next_item, next_due and late_ceiling." },
    ],
    rowsAt: "data",
    example: curl("/api/v1/labs/12/competency?per_page=200"),
  },
  {
    path: "/api/v1/labs/{id}/verification-coverage",
    title: "Verification coverage (VeritaCheck®)",
    what: "The studies the laboratory's Coverage page still needs: missing, overdue and to review, by analyzer and test.",
    params: PAGING,
    fields: [
      { name: "requirement", what: "cal_ver (calibration verification or linearity) or method_comparison." },
      { name: "analyzer", what: "The analyzer, as Coverage names it (several for a comparison)." },
      { name: "test", what: "The test." },
      { name: "specialty", what: "The test's specialty on the VeritaMap®." },
      { name: "status", what: "missing, overdue or review." },
      { name: "reason", what: "Why, in Coverage's words." },
      { name: "due_on", what: "The date it was due, for an overdue study; otherwise null." },
    ],
    rowsAt: "data",
    example: curl("/api/v1/labs/12/verification-coverage"),
  },
  {
    path: "/api/v1/labs/{id}/qc-summary",
    title: "QC summary (VeritaQC™)",
    what: "One month of control runs by test and level: runs, rejected runs and open corrective actions. Voided runs are left out.",
    params: [{ name: "month", what: "The month, YYYY-MM (default: the laboratory's current month)." }, ...PAGING],
    fields: [
      { name: "test", what: "The test (the control lot's analyte)." },
      { name: "level", what: "The control level." },
      { name: "lots", what: "Control lots with runs in the month." },
      { name: "runs", what: "Runs recorded in the month." },
      { name: "rejected_runs", what: "Runs a rejection rule flagged." },
      { name: "open_corrective_actions", what: "Corrective actions on the month's runs still open." },
      { name: "rejections_without_corrective_action", what: "Rejected runs with no corrective action filed." },
    ],
    rowsAt: "data",
    example: curl("/api/v1/labs/12/qc-summary?month=2026-11"),
  },
  {
    path: "/api/v1/labs/{id}/findings",
    title: "Findings (VeritaResponse™)",
    what: "Findings and other entries on the laboratory's VeritaResponse list, with status, standard, due date and the role of the person it is assigned to. No description or notes.",
    params: [{ name: "status", what: "open for open entries only; all (default) for every entry." }, ...PAGING, SINCE],
    fields: [
      { name: "id", what: "The entry's id." },
      { name: "finding_number", what: "The finding's number, as entered." },
      { name: "accreditor", what: "CAP, TJC, COLA, CMS, AABB, ISO or Other." },
      { name: "entry_type", what: "inspection, pt_failure, internal_nce, fda_deviation, qc_escalation or aaa_escalation." },
      { name: "standard", what: "The standard or requirement cited." },
      { name: "status", what: "open, drafting, submitted, accepted, rejected_resubmit or closed." },
      { name: "due_date", what: "The due date (YYYY-MM-DD), or null." },
      { name: "past_due", what: "True when a hard deadline (CMS, CAP, TJC, ISO) has passed." },
      { name: "owner_role", what: "The role of the person it is assigned to in the laboratory, or null when unassigned. No names." },
      { name: "created_at", what: "When it was entered." },
      { name: "updated_at", what: "When it last changed." },
    ],
    rowsAt: "data",
    example: curl("/api/v1/labs/12/findings?status=open"),
  },
  {
    path: "/api/v1/labs/{id}/documents",
    title: "Documents (VeritaDC™)",
    what: "The laboratory's controlled documents in VeritaDC™ (archived ones left out), with number, title, approved version, status and review date.",
    params: [...PAGING, SINCE],
    fields: [
      { name: "id", what: "The document's id." },
      { name: "doc_number", what: "The laboratory's own document number, or null." },
      { name: "title", what: "The title." },
      { name: "manual", what: "The manual it sits in, or null." },
      { name: "status", what: "draft, in_review, approved or expired (past review)." },
      { name: "approved_version", what: "The approved version (for example 2.1), or null when none is approved." },
      { name: "effective_date", what: "When the approved version took effect, or null." },
      { name: "next_review_date", what: "When it is next due for review, or null." },
      { name: "review_overdue", what: "True when the review date has passed." },
      { name: "updated_at", what: "When it last changed." },
    ],
    rowsAt: "data",
    example: curl("/api/v1/labs/12/documents?updated_since=2026-11-01"),
  },
];

/** The refusals every endpoint can answer, for the documentation. */
export const API_ERRORS: ReadonlyArray<{ status: number; code: string; when: string }> = [
  { status: 400, code: "BAD_PARAMETER", when: "A parameter isn't one the endpoint takes in that form." },
  { status: 401, code: "API_KEY_REQUIRED", when: "No API key was sent, or something else was (a sign-in session doesn't work here)." },
  { status: 401, code: "API_KEY_INVALID", when: "The key isn't one we know." },
  { status: 401, code: "API_KEY_REVOKED", when: "The key was revoked." },
  { status: 401, code: "API_KEY_EXPIRED", when: "The key has passed its expiry date." },
  { status: 404, code: "LAB_NOT_FOUND", when: "The laboratory isn't one this key reaches." },
  { status: 405, code: "READ_ONLY", when: "Anything but GET. The API never changes a record." },
  { status: 429, code: "RATE_LIMITED", when: `More than ${API_RATE_LIMIT_PER_MINUTE} requests in a minute with one key, more than ${API_ORG_RATE_LIMIT_PER_MINUTE} across your organization's keys, or too many keys that can't be used from one address. Wait the seconds in Retry-After.` },
];
