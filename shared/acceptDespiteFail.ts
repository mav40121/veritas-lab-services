// shared/acceptDespiteFail.ts
//
// Accepted on a FAIL needs its reason (Michael 2026-12-23, M5 = option 1). When the laboratory director or designee ticks
// "Accepted for patient testing" on a VeritaCheck study whose verdict is FAIL (any study type, a single sign-off and a Sign-off
// Group alike), a written reason is required: stored with the sign-off, printed on page 1 inside the LABORATORY DIRECTOR OR
// DESIGNEE REVIEW block beside the signature ("Accepted despite FAIL: <reason>") and shown on the results page. Not accepted
// needs none. The reason is the signer's own words; VeritaCheck never suggests one. Studies signed before have none and print
// as before.
import { detectStainPhi } from "./stainLogRules";

export const ACCEPT_REASON_MAX = 500;
export const ACCEPT_REASON_PREFIX = "Accepted despite FAIL";

export type AcceptReasonCheck =
  | { ok: true; reason: string | null }
  | { ok: false; status: 400; body: { error: string; code: "ACCEPT_REASON_REQUIRED" | "ACCEPT_REASON_TOO_LONG" | "PHI_REFUSED"; labels?: string[] } };

/** Whether a sign-off needs a reason, and the reason to store (null when none is needed). `failing` = the study (or a study of
 * the group) reads FAIL at signing. */
export function checkAcceptReason(decision: unknown, failing: boolean, raw: unknown): AcceptReasonCheck {
  if (decision !== "accepted" || !failing) return { ok: true, reason: null };
  const reason = typeof raw === "string" ? raw.trim() : "";
  if (!reason) return { ok: false, status: 400, body: { error: "This study's verdict is FAIL. To mark it Accepted, write the reason it is accepted.", code: "ACCEPT_REASON_REQUIRED" } };
  if (reason.length > ACCEPT_REASON_MAX) return { ok: false, status: 400, body: { error: `The reason is ${reason.length} characters; it can be up to ${ACCEPT_REASON_MAX}.`, code: "ACCEPT_REASON_TOO_LONG" } };
  const phi = detectStainPhi(reason);
  if (phi.length) return { ok: false, status: 400, body: { error: `The reason looks like it holds patient information (${phi.join(", ")}). Write it without anything that identifies a patient.`, code: "PHI_REFUSED", labels: phi } };
  return { ok: true, reason };
}

/** "Accepted despite FAIL: <reason>", or "" when the sign-off has none. */
export function acceptReasonLine(row: { finalized_decision?: string | null; finalized_accept_reason?: string | null } | null | undefined): string {
  const r = row?.finalized_accept_reason ? String(row.finalized_accept_reason).trim() : "";
  return row?.finalized_decision === "accepted" && r ? `${ACCEPT_REASON_PREFIX}: ${r}` : "";
}
