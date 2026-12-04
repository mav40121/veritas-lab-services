// shared/ecfrCliaStatus.ts
//
// B25: what the VeritaCheck study picker says under a CLIA preset about the weekly comparison with the live eCFR
// (server/ecfrCliaCheck.ts). Read from the last stored comparison by GET /api/veritacheck/ecfr-clia-status; the screen never
// calls the eCFR. Shared so the screen and the tests print the same words.

export type EcfrPresetStatus = "same" | "different" | "not_found" | "unreadable";

/** The body of GET /api/veritacheck/ecfr-clia-status. checkedAt is null until a comparison has been stored. */
export interface EcfrCliaStatusBody {
  checkedAt: string | null;
  /** the eCFR's own "current as of" date for the stored comparison (YYYY-MM-DD) */
  asOf: string | null;
  /** by preset label */
  presets: Record<string, { status: EcfrPresetStatus; changedOn: string | null }>;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "2026-12-02" -> "December 2, 2026". Anything else is printed as given. */
export function longDate(iso: string | null | undefined): string {
  const m = String(iso ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return String(iso ?? "");
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
}

/**
 * The line under the picked preset, or null for no line: no comparison stored yet, a preset with no CLIA citation, or one whose
 * eCFR entry couldn't be read (that is reported to Veritas, never shown as a match or a change).
 */
export function ecfrPickerLine(body: EcfrCliaStatusBody | null | undefined, presetLabel: string | null | undefined): string | null {
  if (!body || !body.checkedAt || !body.asOf || !presetLabel) return null;
  const p = body.presets?.[presetLabel];
  if (!p) return null;
  if (p.status === "same") return `Matches the eCFR as of ${longDate(body.asOf)}`;
  if (p.status === "different" || p.status === "not_found") return `The eCFR changed on ${longDate(p.changedOn || body.asOf)}; Veritas is reviewing`;
  return null;
}
