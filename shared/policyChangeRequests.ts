// shared/policyChangeRequests.ts
//
// VeritaDC change requests (B31, owner direction 2026-12-07). Anyone who can read an approved document, a Staff login included,
// asks for a change: what should change and why, and optionally the section. The document's owner and the editors who can edit
// that document are emailed. An editor accepts or declines it (a reason is required to decline); accepting can start a new draft
// version, which records the requests it answers and whose change summary is prefilled from them, and when that version is
// approved the requests it answers are Done. The person who asked is emailed when their request is accepted, declined or done.
// The server is server/policyChangeRequests.ts; the screens are client/src/components/DocumentChangeRequests.tsx and
// client/src/pages/VeritaPolicyChangeRequestsPage.tsx.

export const CHANGE_REQUEST_STATUSES = ["open", "accepted", "declined", "done"] as const;
export type ChangeRequestStatus = (typeof CHANGE_REQUEST_STATUSES)[number];

export const CHANGE_REQUEST_STATUS_LABELS: Record<ChangeRequestStatus, string> = {
  open: "Open",
  accepted: "Accepted",
  declined: "Declined",
  done: "Done",
};

export const isChangeRequestStatus = (s: unknown): s is ChangeRequestStatus =>
  typeof s === "string" && (CHANGE_REQUEST_STATUSES as readonly string[]).includes(s);

/** Longest text kept for each field. */
export const CHANGE_REQUEST_WHAT_MAX = 2000;
export const CHANGE_REQUEST_WHY_MAX = 2000;
export const CHANGE_REQUEST_SECTION_MAX = 200;
export const CHANGE_REQUEST_REASON_MAX = 1000;
/** A decline's reason needs at least this many characters. */
export const CHANGE_REQUEST_REASON_MIN = 3;

/** How many requests one person may make in any 24 hours, across every lab. Each one emails the document's editors. */
export const CHANGE_REQUESTS_PER_DAY = 10;

/** Answer codes the screens read. */
export const CHANGE_REQUEST_CODES = {
  notApproved: "NOT_APPROVED",
  whatRequired: "WHAT_REQUIRED",
  whyRequired: "WHY_REQUIRED",
  tooLong: "TOO_LONG",
  phi: "PHI_REFUSED",
  rateLimited: "RATE_LIMITED",
  reasonRequired: "REASON_REQUIRED",
  moved: "MOVED",
  badAnswers: "BAD_ANSWERS",
  supportCannotAct: "VLS_SUPPORT_CANNOT_ACT",
} as const;

export const CHANGE_REQUEST_MESSAGES = {
  notApproved: "You can ask for a change on an approved document.",
  whatRequired: "Say what should change.",
  whyRequired: "Say why it should change.",
  phi: "That looks like patient information. Write the request without it.",
  rateLimited: `You have asked for ${CHANGE_REQUESTS_PER_DAY} changes in the last 24 hours, the most one person can. Try again tomorrow, or talk to the document's owner.`,
  reasonRequired: "Say why the request is declined. The person who asked is told the reason.",
  supportCannotAct: "Veritas support can read change requests but can't make or decide one for the laboratory.",
} as const;

/** One request as the screens need it to build a version's change summary. */
export interface ChangeRequestSummarySource {
  number: number;
  section?: string | null;
  what: string;
}

const oneLine = (s: unknown, max: number): string => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 3).trimEnd()}...` : t;
};

/**
 * The change summary a new version starts with, from the requests it answers: "Change request 3 (Section 4.2): <what>" for
 * each, joined with "; ". The editor can change it before uploading.
 */
export function changeSummaryFrom(requests: readonly ChangeRequestSummarySource[]): string {
  return requests
    .map((r) => `Change request ${r.number}${r.section ? ` (${oneLine(r.section, 60)})` : ""}: ${oneLine(r.what, 160)}`)
    .join("; ");
}

/** Read the ids a version upload says it answers: a JSON array or a comma list, as a multipart field carries it. */
export function parseAnswerIds(raw: unknown): number[] | null {
  if (raw == null || raw === "") return [];
  let list: unknown[];
  if (Array.isArray(raw)) list = raw;
  else {
    const s = String(raw).trim();
    if (!s) return [];
    if (s.startsWith("[")) {
      try {
        const parsed = JSON.parse(s);
        if (!Array.isArray(parsed)) return null;
        list = parsed;
      } catch {
        return null;
      }
    } else list = s.split(",");
  }
  const ids: number[] = [];
  for (const v of list) {
    const n = Number(typeof v === "string" ? v.trim() : v);
    if (!Number.isInteger(n) || n <= 0) return null;
    if (!ids.includes(n)) ids.push(n);
  }
  return ids;
}
