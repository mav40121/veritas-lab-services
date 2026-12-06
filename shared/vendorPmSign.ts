// shared/vendorPmSign.ts
//
// A vendor's technician signs a VeritaMaintain maintenance entry through a one-time link, without a login (B28, 2026-12-04;
// server/vendorPmSigning.ts). The server, the lab's screen (client/src/components/equipment/VendorSignPanel.tsx) and the
// technician's page (client/src/pages/VendorPmSignPage.tsx) read the same words and limits from here.

import { EQUIP_EVENT_LABEL } from "./equipmentPm";

/** A link works this many days from when it was made. */
export const VENDOR_LINK_DAYS = 7;
/** At most this many links stand open on one entry at a time (not used, not withdrawn, not expired). */
export const VENDOR_LINK_MAX_OPEN = 3;
/** The service report the technician may attach: a PDF or a photo, no larger than this. */
export const VENDOR_REPORT_MAX_MB = 20;
export const VENDOR_REPORT_TYPES = "PDF or image (PNG or JPG)";
export const VENDOR_REPORT_ACCEPT = ".pdf,.png,.jpg,.jpeg";
/** The page's requests per address in the window, wrong links included. */
export const VENDOR_PAGE_RATE_MAX = 30;
export const VENDOR_PAGE_RATE_WINDOW_MS = 15 * 60 * 1000;

/** A token is 32 random bytes in base64url: 43 characters. Anything else is a wrong link before the database is asked. */
export const VENDOR_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** The answers the technician's page can get, in plain words and with nothing of the laboratory in them. */
export const VENDOR_LINK_TEXT = {
  not_active: "This link is not active. Contact the laboratory that sent it.",
  expired: "This link has expired. Ask the laboratory for a new one.",
  spent: "This link was already used to sign. Each link signs once.",
  revoked: "The laboratory withdrew this link. Ask the laboratory for a new one.",
  closed: "This record can no longer be signed through this link. Contact the laboratory that sent it.",
  rate: "Too many tries from this network. Wait 15 minutes and try again.",
  changed: "The laboratory changed this record after you opened the page. Reload the page to see it, then sign.",
} as const;
export type VendorLinkState = keyof typeof VENDOR_LINK_TEXT;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** 2026-12-03 as "December 3, 2026", so the attestation's date can't be read two ways. */
export function longDate(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ""));
  if (!m) return String(ymd || "");
  return `${MONTHS[Number(m[2]) - 1] ?? m[2]} ${Number(m[3])}, ${m[1]}`;
}

/** What the technician ticks. A preventive maintenance entry reads as the brief wrote it; another kind of entry names its kind. */
export function vendorAttestation(eventType: string, eventDate: string): string {
  const what = eventType === "preventive_maintenance" ? "preventive maintenance" : (EQUIP_EVENT_LABEL[eventType] || "maintenance").toLowerCase();
  return `I performed the ${what} described above on ${longDate(eventDate)}, and the record is accurate.`;
}

/** How the signature came in, for the record and the printout. With no email (a reader without VeritaMaintain edit), the same words without it. */
export function vendorSignedThrough(email: string | null | undefined, emailed: boolean): string {
  if (!email) return emailed ? "Signed through a one-time link sent by email" : "Signed through a one-time link copied by the laboratory rather than emailed";
  return emailed ? `Signed through a one-time link sent to ${email}` : `Signed through a one-time link made for ${email}, copied by the laboratory rather than emailed`;
}

/** Said wherever the signature shows when the person who copied the link (not emailed) also accepted its signature. */
export const SAME_PERSON_COPIED_AND_ACCEPTED = "The person who copied this link also accepted it";

/** Per lab, links emailed in any 24 hours; per entry, links ever made (withdrawn and expired ones count). */
export const VENDOR_EMAILS_PER_LAB_PER_DAY = 20;
export const VENDOR_LINKS_PER_ENTRY_EVER = 10;

/** One checklist step as the technician's page and the printout show it: "Pass", the step, its value and limits. */
export interface SignedStep { position: number; step_text: string; kind: string; unit: string | null; min_value: number | null; max_value: number | null; result: string | null; value: number | null; corrective_action: string | null }
// Limits read as shared/equipmentSchedules.ts limitsLabel.
export const STEP_RESULT_WORD: Record<string, string> = { pass: "Pass", fail: "Fail", na: "N/A" };
export function stepValue(s: Pick<SignedStep, "value" | "unit">): string {
  return s.value != null ? `${s.value}${s.unit ? ` ${s.unit}` : ""}` : "";
}

/** A link's state on the laboratory's screen. */
export const VENDOR_LINK_STATUS_LABEL: Record<string, string> = {
  open: "Open", spent: "Used to sign", revoked: "Withdrawn", expired: "Expired", closed: "No longer usable",
};
