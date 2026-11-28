// shared/policyClerical.ts
//
// VeritaDC clerical corrections (B13 part 2; server/policyClerical.ts has the rules). The words the screens and the server share, and
// the one check on what the editor types about the fix.

/** The name of the one step a clerical correction waits on. */
export const CLERICAL_STEP_NAME = "Clerical correction";

/** Longest description of the fix the server keeps. */
export const CLERICAL_NOTE_MAX = 500;

/** Where a clerical correction stands (policy_versions.clerical_status). */
export type ClericalStatus = "pending" | "approved" | "declined" | "withdrawn";

/** The cleaned description of what was fixed, or why it can't be used. */
export function cleanClericalNote(raw: unknown): { ok: true; note: string } | { ok: false; error: string } {
  const note = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!note) return { ok: false, error: "Say what was fixed, so staff and the signer can see it." };
  if (note.length > CLERICAL_NOTE_MAX) return { ok: false, error: `What was fixed can be up to ${CLERICAL_NOTE_MAX} characters.` };
  return { ok: true, note };
}

/** What the upload dialog says a clerical correction is for. */
export const CLERICAL_SCOPE_TEXT =
  "For a typo, spelling, formatting or a broken reference only. A change to how a test is done, a value, a limit or a step goes through the full approval route as a new version.";

/** What happens next, in the upload dialog. */
export const CLERICAL_FLOW_TEXT =
  "It becomes the next minor version and the current one stays in history. The medical director or designee signs it once before use, with no full approval route. Staff keep reading the approved version until it is signed, and their read-and-sign carries over to the corrected version.";

/** One line for a version that is a clerical correction, as staff and the version history read it. */
export function clericalLine(c: { of_version_label: string | null; note: string }): string {
  return c.of_version_label ? `Clerical correction of ${c.of_version_label}: ${c.note}` : `Clerical correction: ${c.note}`;
}

/** What the signer is told before signing. */
export const CLERICAL_SIGNER_TEXT =
  "This is a clerical correction. Compare it with the earlier version; if it changes how a test is done, reject it so it goes through the full approval route.";
