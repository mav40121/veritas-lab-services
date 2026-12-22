// shared/delegationComplexityLabel.ts
//
// How a Letter of Delegation's complexity scope reads, on the Delegations tab (client/src/components/LettersOfDelegation.tsx)
// and on the printed letter (server/pdfReport.ts, through server/directorDelegation.ts complexityLabel).
//
// "Covers moderate" is the technical supervisor's reading: a technical supervisor for a specialty meets the technical
// consultant requirements for that specialty. A general supervisor is a high complexity position only (42 CFR 493.1459 to
// 493.1463; moderate complexity has no general supervisor), so a general supervisor's letter reads "High complexity".
// Redington, 2026-12-22 (REQ-201, Michael Q105 = 1): every high letter read "High complexity (covers moderate)", the GS's
// included, which said the opposite of the rule Michael had just sent the lab.
//
// Only the words change. What a delegate may do is decided in server/directorDelegation.ts positionCoversComplexity and
// server/delegationGate.ts, which this file does not touch.

export function delegationComplexityLabel(scope: string | null | undefined, position?: string | null): string {
  const s = String(scope || "").trim().toLowerCase();
  if (s === "moderate") return "Moderate complexity";
  if (s !== "high") return String(scope || "");
  return position === "general_supervisor" ? "High complexity" : "High complexity (covers moderate)";
}
