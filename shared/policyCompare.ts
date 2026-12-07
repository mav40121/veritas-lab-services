// shared/policyCompare.ts
//
// Comparing two versions of a VeritaDC document (B30, 2026-12-07): what the screen and the PDF are sent, and their words. The server
// half is server/policyVersionText.ts (who may compare, the text of each version), the redline itself shared/textDiff.ts.
//   - Who: VeritaDC editors and the approvers on the document's route, the people who may open its earlier versions
//     (mayOpenEarlierVersions). A limited Staff login reads the approved version only and never compares; nor does Veritas support.
//   - What: the plain text of a Word or text file (DOCX, TXT, HTML). A PDF, a picture or a spreadsheet has no text read here.
//   - Default: the version being worked on (the current one) against the approved version; for an approved document, against the
//     version before it.

import type { RedlineCounts, RedlineParagraph } from "./textDiff";
import type { VersionStanding } from "./policyVersionStanding";

/** The stored formats whose text is read, so the versions can be compared. */
export const COMPARE_FORMATS: readonly string[] = ["docx", "txt", "html"];
export const COMPARE_FORMATS_NOTE = "Comparison is available for Word and text files (DOCX, TXT, HTML).";
export const COMPARE_LEGEND = "Removed words are struck through in red. Added words are underlined in green. Unchanged text is plain.";
export const COMPARE_NOT_CONTROLLED = "A comparison for review. It is not a controlled copy of either version.";
export const COMPARE_WHO = "Comparing versions is for VeritaDC™ editors and the approvers on this document's route.";
export const COMPARE_SUPPORT = "Veritas support doesn't open comparisons of a laboratory's documents.";

// From My sign-offs an approver compares the one pair they are deciding (coordinator 2026-12-07).
export const COMPARE_ONLY_THIS_PAIR = "From My sign-offs you compare the version you are deciding with the approved version, and no other pair.";

/** Why a pair of versions can't be shown as a redline. */
export type CompareReason = "NOT_TEXT" | "TOO_LONG" | "UNREADABLE" | "FILE_MISSING" | "FILE_MISMATCH" | "PATIENT_INFO" | "TOO_DIFFERENT" | "FIRST_VERSION";

export interface CompareVersion {
  id: number;
  label: string;
  /** When the version was stored, as the lab's own date (YYYY-MM-DD). */
  uploaded_on: string;
  standing: VersionStanding;
  file_format: string;
  /** A Word or text file, so its text can be compared. */
  comparable: boolean;
}

export interface CompareView {
  document: { id: number; title: string; doc_number: string | null };
  from: CompareVersion;
  to: CompareVersion;
  /** Every version, for the two pickers. */
  versions: CompareVersion[];
  available: boolean;
  reason?: CompareReason;
  message?: string;
  paragraphs?: RedlineParagraph[];
  counts?: RedlineCounts;
  made_by: string;
  /** The lab's own date and time the comparison was made (YYYY-MM-DD HH:MM). */
  made_at: string;
}

const FORMAT_WORD: Record<string, string> = { pdf: "a PDF file", png: "a picture (PNG)", jpg: "a picture (JPG)", xlsx: "an Excel file", xls: "an Excel file" };

/** What the screen says when a version has no text to compare. */
export function notComparableMessage(label: string, format: string, reason: CompareReason): string {
  switch (reason) {
    case "NOT_TEXT": return `${COMPARE_FORMATS_NOTE} Version ${label} is ${FORMAT_WORD[format] ?? `a ${String(format).toUpperCase()} file`}. Open each version on its own.`;
    case "TOO_LONG": return `Version ${label} is too long to compare here. Open each version on its own.`;
    case "UNREADABLE": return `The text of version ${label} couldn't be read. Open each version on its own.`;
    case "FILE_MISSING": return `The file of version ${label} is missing on the server.`;
    case "FILE_MISMATCH": return `The file of version ${label} doesn't match the fingerprint recorded when it was stored, so it isn't compared. Open it to see the warning.`;
    case "PATIENT_INFO": return `Version ${label} looks like it holds patient information, so its text isn't kept for comparing. Open each version on its own.`;
    case "TOO_DIFFERENT": return "These two versions differ in too many places to show as a redline. Open each version on its own.";
    case "FIRST_VERSION": return `Version ${label} is this document's first version to be approved. There is no approved version to compare it with, so read it in full.`;
  }
}

const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

/** The counts line: "5 changes: 12 words added, 6 words removed. Paragraphs: 2 changed, 1 added, 1 removed, 3 unchanged." */
export function countsLine(c: RedlineCounts): string {
  if (c.changes === 0) return `No changes in the text. ${n(c.paragraphsSame, "paragraph")}, all unchanged.`;
  return `${n(c.changes, "change")}: ${n(c.wordsAdded, "word")} added, ${n(c.wordsDeleted, "word")} removed. `
    + `Paragraphs: ${c.paragraphsChanged} changed, ${c.paragraphsAdded} added, ${c.paragraphsDeleted} removed, ${c.paragraphsSame} unchanged.`;
}
