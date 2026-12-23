// shared/leadershipLocation.ts
//
// A health system's leadership location (Michael 2026-12-23, option 1): "another location for lifepoint leadership as
// designated by MJ to upload documents for me to have access to, but not the individual labs. He wants to give me a mass PT
// download from API for example of all facilities." It is a lab row in the system's organization with labs.is_leadership = 1,
// never a laboratory record: no module works in it, it is left out of every system-wide reader the practice lab is left out of
// (server/practiceLab.ts NOT_PRACTICE), and nobody reaches it without an invitation. What it holds is Shared files
// (server/leadershipLocation.ts) and its Members. The screens read these constants.

export const LEADERSHIP_FILE_MAX_MB = 100;
export const LEADERSHIP_FILE_TYPES = "PDF, CSV, Excel (XLSX or XLS), Word (DOCX), ZIP, text, PNG or JPG";

/** What a refused module route or screen in a leadership location says. */
export const LEADERSHIP_NOT_A_LAB =
  "This is a leadership location, not a laboratory, so VeritaAssure modules don't run here. Use Shared files to exchange files, or switch to a laboratory.";

/** The screens a leadership location shows: Shared files, Members and the account pages. Any other lab page shows the notice. */
export function leadershipScreenAllowed(path: string): boolean {
  const p = String(path || "").split(/[?#]/)[0];
  const rest = p.replace(/^\/labs\/\d+/, "");
  if (rest === p) return true; // not a lab page
  return /^\/(shared-files|members|account)(\/|$)/.test(rest);
}

/** What the upload asks the person to confirm. */
export const LEADERSHIP_FILE_ATTESTATION = "This file contains no patient information (no names, dates of birth, record numbers or other identifiers).";

/** File types the picker offers (the server still reads each file's own bytes). */
export const LEADERSHIP_FILE_ACCEPT = ".pdf,.csv,.tsv,.txt,.xlsx,.xls,.docx,.zip,.png,.jpg,.jpeg";

/** A file's size the way the list shows it. */
export function fileSizeText(bytes: number): string {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${n} bytes`;
}
