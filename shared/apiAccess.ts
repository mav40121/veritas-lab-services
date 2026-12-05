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

/**
 * What a key may do (B27, 2026-12-04). A Read key is B19's, unchanged: it reads the endpoints below and never writes. A QC results
 * key only sends control results to VeritaQC and reads what became of its own submissions (API_QC_ENDPOINTS); every other endpoint
 * refuses it, and a Read key can't send results. Both kinds are made the same way and count toward the same
 * API_KEYS_PER_ORGANIZATION_MAX active keys.
 */
export type ApiKeyKind = "read" | "qc_results";
export const API_KEY_KINDS: ReadonlyArray<{ kind: ApiKeyKind; label: string; what: string }> = [
  { kind: "read", label: "Read", what: "Reads the laboratories' readiness, competency, verification coverage, QC summary, findings and documents. It never changes a record." },
  { kind: "qc_results", label: "QC results", what: "Sends control results to VeritaQC™ as they are run, from an analyzer's middleware or the laboratory's QC program, and reads what became of them. It reads nothing else." },
];
export const apiKeyKindLabel = (k: string | null | undefined): string => (k === "qc_results" ? "QC results" : "Read");

export interface ApiKeyView {
  id: number;
  name: string;
  kind: ApiKeyKind;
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
  { status: 403, code: "WRONG_KEY_KIND", when: "A QC results key on an endpoint that reads, or a Read key sending QC results." },
  { status: 404, code: "LAB_NOT_FOUND", when: "The laboratory isn't one this key reaches." },
  { status: 405, code: "READ_ONLY", when: "Anything but GET, except sending QC results. The API changes no other record." },
  { status: 429, code: "RATE_LIMITED", when: `More than ${API_RATE_LIMIT_PER_MINUTE} requests in a minute with one key, more than ${API_ORG_RATE_LIMIT_PER_MINUTE} across your organization's keys, or too many keys that can't be used from one address. Wait the seconds in Retry-After.` },
];

// ── QC results through the API (B27, 2026-12-04; server/apiQcResults.ts) ────────────────────────────────────────────────────
// A QC results key sends control results to VeritaQC as they are run. Each result goes through the file import's own checks
// (server/qcFileImport.ts planImport): names matched the way the lab's file imports remember them, the future-date refusal,
// duplicates, a retired or held lot, and the notes on a signed month, an inactive lot or a past expiration. A stored run is judged
// by the lab's own rules exactly as a typed or imported run is, and a rejection still needs its corrective action from a person.

/** Results one request may carry; more answers 413 and nothing is stored. */
export const API_QC_MAX_RESULTS = 500;
/** The largest request body taken, in bytes; larger answers 413 and nothing is stored. */
export const API_QC_MAX_BODY_BYTES = 512 * 1024;
/** How long a result whose test, level, lot or analyzer isn't matched yet waits on VeritaQC's list before it is dropped. */
export const API_QC_WAITING_DAYS = 30;
/** Results one laboratory may have waiting at once; past that, a new unmatched result is refused rather than held. */
export const API_QC_WAITING_MAX = 5000;
/** Results (not requests) one QC results key may send in a minute, and one organization's keys between them (security review). */
export const API_QC_RESULTS_PER_MINUTE = 1000;
export const API_QC_ORG_RESULTS_PER_MINUTE = 2000;
/** How long the answer to a result that stored nothing (refused, duplicate, dropped) is kept for the status endpoints. */
export const API_QC_ANSWER_KEEP_DAYS = 90;
export const API_QC_RESULT_ID_MAX = 100;
export const API_QC_TEXT_MAX = 120;
export const API_QC_UNIT_MAX = 30;
/** The only fields a result may carry. Any other field refuses the whole request (400 UNKNOWN_FIELD), so nothing else, patient data included, can ride along. */
export const API_QC_RESULT_FIELDS = ["result_id", "test", "level", "lot", "value", "result_time", "instrument", "unit"] as const;
export type ApiQcResultField = (typeof API_QC_RESULT_FIELDS)[number];

/** What became of one result: stored as a run, a duplicate, waiting to be matched, refused; later dropped (30 days unmatched) or taken back. */
export type ApiQcStatus = "stored" | "duplicate" | "waiting" | "refused" | "dropped" | "taken_back";
export const API_QC_STATUS_WORDS: Record<ApiQcStatus, string> = {
  stored: "Stored as a run",
  duplicate: "Duplicate",
  waiting: "Waiting to be matched",
  refused: "Refused",
  dropped: "Dropped (not matched in time)",
  taken_back: "Taken back",
};

export interface ApiQcDoc {
  method: "POST" | "GET";
  path: string;
  title: string;
  what: string;
  params: { name: string; what: string }[];
  /** The request body's fields (POST only). */
  body: { name: string; required: boolean; what: string }[];
  /** The fields of the answer itself. */
  answer: { name: string; what: string }[];
  example: string;
  exampleAnswer: string;
}

/** The fields of each result in an answer: always all of them, null where they don't apply. */
export const API_QC_RESULT_ANSWER_FIELDS: ReadonlyArray<{ name: string; what: string }> = [
  { name: "index", what: "The result's place in the request's results list, from 0." },
  { name: "result_id", what: "The sender's own id for the result, as sent." },
  { name: "status", what: "stored, duplicate, waiting (to be matched), refused; later dropped or taken_back." },
  { name: "reason", what: "Why, in VeritaQC™'s words, for anything but a plain stored run; otherwise null." },
  { name: "run_id", what: "The VeritaQC™ run it was stored as, or null." },
  { name: "verdict", what: "accepted or rejected under the laboratory's own QC rules, for a stored run; otherwise null." },
  { name: "rules", what: "Each rule the run fired (rule and severity: warning or rejection); empty when none or not stored." },
  { name: "needs_corrective_action", what: "True when a rejection rule fired: a person files the corrective action in VeritaQC™." },
  { name: "added_after_review", what: "True when the run lands in a month whose review is already signed; the signed review doesn't change." },
  { name: "notes", what: "What a person should know (dated before runs on file, a lot retired or on hold, past the lot's expiration)." },
  { name: "waiting_until", what: "For a result waiting to be matched, the last day it waits before it is dropped (YYYY-MM-DD); otherwise null." },
];

const SAMPLE_BODY = `{
  "results": [
    {
      "result_id": "CHEM1-20261204-0001",
      "test": "Glucose",
      "level": "Level 1",
      "lot": "G-1234",
      "value": 98.6,
      "unit": "mg/dL",
      "result_time": "2026-12-04T07:15:00-05:00",
      "instrument": "Chemistry 1"
    }
  ]
}`;

export const API_QC_ENDPOINTS: ApiQcDoc[] = [
  {
    method: "POST",
    path: "/api/v1/labs/{id}/qc-results",
    title: "Send QC results (VeritaQC™)",
    what: `Up to ${API_QC_MAX_RESULTS} control results in one request, as JSON. Each is stored as a run and judged by the laboratory's own QC rules, the same as a run typed in or imported from a file, or answered as a duplicate, waiting to be matched, or refused with the reason. A QC results key only.`,
    params: [],
    body: [
      { name: "results", required: true, what: `The results, 1 to ${API_QC_MAX_RESULTS}. No other field is taken at this level.` },
      { name: "result_id", required: true, what: `Your own id for the result, up to ${API_QC_RESULT_ID_MAX} characters, unique in the laboratory. Sending it again never makes a second run: your key gets back the answer it got the first time (as it stands now) and nothing new is recorded, so a retry is safe. A result refused for its content can be corrected and sent again with the same result_id.` },
      { name: "test", required: true, what: "The analyzer's test code or name, as your system sends it." },
      { name: "level", required: true, what: "The control level, as your system names it." },
      { name: "lot", required: true, what: "The control lot number." },
      { name: "value", required: true, what: "The result, a JSON number (98.6, not \"98.6\")." },
      { name: "result_time", required: true, what: "When the control was run, ISO 8601 with its offset (2026-12-04T07:15:00-05:00 or 2026-12-04T12:15:00Z). It is put on the laboratory's own clock. A time in the future is refused." },
      { name: "instrument", required: false, what: "The analyzer's id or name. Matched to the laboratory's analyzers the way the file import matches them." },
      { name: "unit", required: false, what: `The unit, up to ${API_QC_UNIT_MAX} characters. Kept with the result; it isn't converted.` },
    ],
    answer: [
      { name: "submission_id", what: "This request's id, for the status endpoint." },
      { name: "received_at", what: "When it was received (UTC)." },
      { name: "lab", what: "The laboratory (id, name, clia_number)." },
      { name: "counts", what: "How many results read stored, duplicate, waiting, refused, dropped and taken_back (a result_id sent before counts as the answer it got then), and sent_before: how many of them this key had sent before." },
      { name: "results", what: "One entry per result sent, in the order sent (fields below). A result_id sent before carries the answer it got then." },
    ],
    example: `curl -X POST -H "Authorization: Bearer vla_YOUR_KEY" -H "Content-Type: application/json" \\\n  "${API_BASE_URL}/api/v1/labs/12/qc-results" \\\n  -d '${SAMPLE_BODY.replace(/\n\s*/g, " ")}'`,
    exampleAnswer: `{
  "submission_id": 41,
  "received_at": "2026-12-04T12:15:30.000Z",
  "lab": { "id": 12, "name": "Main Laboratory", "clia_number": "22D0000000" },
  "counts": { "stored": 1, "duplicate": 0, "waiting": 0, "refused": 0, "dropped": 0, "taken_back": 0, "sent_before": 0 },
  "results": [
    {
      "index": 0,
      "result_id": "CHEM1-20261204-0001",
      "status": "stored",
      "reason": null,
      "run_id": 5120,
      "verdict": "rejected",
      "rules": [{ "rule": "1-3s", "severity": "rejection" }],
      "needs_corrective_action": true,
      "added_after_review": false,
      "notes": [],
      "waiting_until": null
    }
  ]
}`,
  },
  {
    method: "GET",
    path: "/api/v1/labs/{id}/qc-results/{submission_id}",
    title: "What became of a submission",
    what: "The results this submission recorded, each as it stands now: a result that was waiting and has since been matched reads stored. A result_id it sent again isn't recorded twice; ask for it by result_id. Only the key that sent it can read it.",
    params: [],
    body: [],
    answer: [
      { name: "submission_id", what: "The submission's id." },
      { name: "received_at", what: "When it was received (UTC)." },
      { name: "lab", what: "The laboratory (id, name, clia_number)." },
      { name: "counts", what: "How many are stored, duplicate, waiting, refused, dropped and taken back now." },
      { name: "taken_back_at", what: "When a person in the laboratory took the submission back, or null." },
      { name: "results", what: "One entry per result sent (the same fields as the answer to sending)." },
    ],
    example: `curl -H "Authorization: Bearer vla_YOUR_KEY" "${API_BASE_URL}/api/v1/labs/12/qc-results/41"`,
    exampleAnswer: `{ "submission_id": 41, "received_at": "...", "lab": { ... }, "counts": { "stored": 1, ... }, "taken_back_at": null, "results": [ ... ] }`,
  },
  {
    method: "GET",
    path: "/api/v1/labs/{id}/qc-results?result_id={result_id}",
    title: "What became of one result",
    what: "One result by your own result_id, as it stands now, so your system can check before sending again. Only results this key sent.",
    params: [{ name: "result_id", what: "Your own id for the result (required)." }],
    body: [],
    answer: [
      { name: "submission_id", what: "The submission the result came in." },
      { name: "received_at", what: "When that submission was received (UTC)." },
      { name: "lab", what: "The laboratory (id, name, clia_number)." },
      { name: "result", what: "The result (the same fields as in the answer to sending)." },
    ],
    example: `curl -H "Authorization: Bearer vla_YOUR_KEY" "${API_BASE_URL}/api/v1/labs/12/qc-results?result_id=CHEM1-20261204-0001"`,
    exampleAnswer: `{ "submission_id": 41, "received_at": "...", "lab": { ... }, "result": { "index": 0, "result_id": "CHEM1-20261204-0001", "status": "stored", ... } }`,
  },
];

/** The refusals only sending QC results can answer, for the documentation. */
export const API_QC_ERRORS: ReadonlyArray<{ status: number; code: string; when: string }> = [
  { status: 400, code: "BAD_REQUEST", when: "The body isn't JSON of the form { \"results\": [ ... ] }, or the list is empty." },
  { status: 400, code: "UNKNOWN_FIELD", when: "A field that isn't one of the fields above, named in field (for example results[3].patient_name). Nothing is stored." },
  { status: 400, code: "PHI_REFUSED", when: "A text that looks like patient information (a labeled MRN, date of birth or patient name, or an SSN), named in field. Nothing is stored." },
  { status: 404, code: "NOT_FOUND", when: "No submission or result_id this key sent in this laboratory." },
  { status: 413, code: "TOO_MANY_RESULTS", when: `More than ${API_QC_MAX_RESULTS} results in one request. Nothing is stored; send them in parts.` },
  { status: 413, code: "BODY_TOO_LARGE", when: `A request body over ${API_QC_MAX_BODY_BYTES / 1024} KB. Nothing is stored.` },
  { status: 429, code: "RATE_LIMITED", when: `More than ${API_QC_RESULTS_PER_MINUTE.toLocaleString("en-US")} results in a minute with one key, or ${API_QC_ORG_RESULTS_PER_MINUTE.toLocaleString("en-US")} across your organization's QC results keys. Nothing is stored; wait the seconds in Retry-After.` },
];
