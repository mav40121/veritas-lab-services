// shared/competencyMethodDocuments.ts
//
// B22 (owner decision 2026-12-02, option 1): the VeritaDC documents behind a method's competency, as a person's competency record
// shows them and as the method sign-off warns about them. The server (server/competencyMethodDocuments.ts) works out each state; the
// screens and the sign route use these words, so the record, the warning and what is kept with the sign-off say the same thing.

/** Where the person stands on one linked document's version in force. */
export type LinkedDocumentState = "signed" | "older_version" | "not_signed" | "unavailable";

export interface LinkedDocument {
  documentId: number;
  title: string;
  docNumber: string | null;
  /** the version in force now (the approved one, also while a newer revision is a draft or in review) */
  currentVersionLabel: string | null;
  state: LinkedDocumentState;
  /** the version of the signature the state reads from: the one that counts, else their newest */
  signedVersionLabel: string | null;
  /** when that signature was made, as stored (a date or a timestamp) */
  signedAt: string | null;
}

/** What is kept with a sign-off made over the warning: each document the person hadn't signed at its version in force. */
export interface UnsignedAtSignoff {
  documentId: number;
  title: string;
  docNumber: string | null;
  currentVersionLabel: string | null;
  state: "older_version" | "not_signed";
  signedVersionLabel: string | null;
}

/** The linked documents a method sign-off warns about: those the person hasn't signed at the version in force. */
export function unsignedAtSignoff(docs: LinkedDocument[] | null | undefined): UnsignedAtSignoff[] {
  return (docs ?? [])
    .filter((d) => d.state === "older_version" || d.state === "not_signed")
    .map((d) => ({
      documentId: d.documentId, title: d.title, docNumber: d.docNumber ?? null, currentVersionLabel: d.currentVersionLabel ?? null,
      state: d.state as "older_version" | "not_signed", signedVersionLabel: d.signedVersionLabel ?? null,
    }));
}

/** "SOP-12 Glucose procedure" or the title alone. */
export const documentName = (d: { title: string; docNumber?: string | null }) => (d.docNumber ? `${d.docNumber} ${d.title}` : d.title);

/**
 * The state in words. `day` turns a stored date or timestamp into the lab's day as the screen prints it (MM/DD/YYYY).
 * "Signed version 2.0 on 12/01/2026", "Signed an older version (1.0); the current version is 2.0", "Not signed".
 */
export function linkedDocumentStateText(d: Pick<LinkedDocument, "state" | "signedVersionLabel" | "signedAt" | "currentVersionLabel">, day: (s: string) => string): string {
  if (d.state === "signed") {
    const on = d.signedAt ? ` on ${day(d.signedAt)}` : "";
    return d.signedVersionLabel ? `Signed version ${d.signedVersionLabel}${on}` : `Signed${on}`;
  }
  if (d.state === "older_version") {
    const was = d.signedVersionLabel ? ` (${d.signedVersionLabel})` : "";
    return `Signed an older version${was}${d.currentVersionLabel ? `; the current version is ${d.currentVersionLabel}` : ""}`;
  }
  if (d.state === "not_signed") return "Not signed";
  return "No approved version in VeritaDC™ now";
}

/** The sign-off warning: who hasn't signed what. The evaluator can still sign; the acknowledgement is kept with the sign-off. */
export function signoffWarningText(firstName: string, docs: UnsignedAtSignoff[]): string {
  const n = docs.length;
  const what = n === 1 ? "the current version of a procedure linked to this method" : `the current version of ${n} procedures linked to this method`;
  return `${firstName} hasn't signed ${what}: ${docs.map(documentName).join("; ")}. You can still sign. Your acknowledgement is kept with the sign-off.`;
}

/** The words the evaluator ticks. */
export function signoffAcknowledgementText(firstName: string, n: number): string {
  return `I have seen that ${firstName} hasn't signed the current version of ${n === 1 ? "this procedure" : "these procedures"}, and I am signing off this method anyway.`;
}
