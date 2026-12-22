// shared/delegationCompetencyAttestation.ts
//
// The medical director's competency attestation on a Letter of Delegation (Michael 2026-12-22: "I want to add something for
// the medical director to attest that they have assessed and found competent the individual they are signing off"; Q111 = 1).
// CLIA puts that duty on the director: 42 CFR 493.1445(e)(12) (high complexity) and 493.1407(e)(11) (moderate), "Ensure that
// prior to testing patients' specimens, all personnel ... have demonstrated that they can perform all testing operations
// reliably". Electronic signing requires it. A paper signature entered by the owner or an admin records whether the director
// checked it on the paper letter, because letters signed on paper before this existed have no box. The exact sentence attested
// is kept with the letter (director_delegations.competency_attestation), so a later wording change never rewrites what a
// director signed. A letter signed before this existed carries no attestation and shows none.

/** The sentence the director attests to, for one delegate. */
export function competencyAttestationText(delegateName: string): string {
  const name = String(delegateName || "").replace(/\s+/g, " ").trim() || "the delegate named in this letter";
  return `I attest that I have assessed ${name} and found this individual competent to perform the responsibilities delegated in this letter.`;
}

/** Whether a request field says the director attested: true, 1, "true", "1", "yes" or "on". Anything else is no. */
export function attestedFlag(v: unknown): boolean {
  if (v === true || v === 1) return true;
  return ["true", "1", "yes", "on"].includes(String(v ?? "").trim().toLowerCase());
}

/** The Delegations tab's line for an attested letter. */
export function attestedNote(onPaper: boolean): string {
  return onPaper ? "Competency attested by the medical director on the paper letter" : "Competency attested by the medical director";
}
