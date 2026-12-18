// shared/clepRefs.ts
//
// NYS PR 1 (Michael 2026-12-17, Q55 = 1; Catholic Health). A laboratory whose jurisdiction is NYS DOH / CLEP
// (labs.primary_regime 'NYS-CLEP', set on Account Settings > Laboratory Jurisdiction) answers to the Wadsworth Center
// CLEP standards of practice, so each built-in VeritaScan item carries a `clep` reference: the CLEP standard ID(s) it
// corresponds to, e.g. "QC S3, QC S5". The values come from Michael's review workbook (Lab\Regulatory\NYS\VeritaScan CLEP
// reference check), written into client/src/lib/veritaScanData.ts by scripts/apply-veritascan-clep-refs.py, the way the
// COLA and AABB references were. IDs only; no NYS text goes into the repo.
//
// Michael's decision (relayed 12/17): NYS content ships module by module behind a "pending review" label until he signs
// each set off. CLEP_REFS_SIGNED_OFF is that sign-off for VeritaScan's set: while it is false every place that shows a CLEP
// reference says "pending review". Flip it only on Michael's named sign-off.
//
// Who sees it: only a NYS-CLEP laboratory, and only once some item carries a reference (clepShownFor). A CLIA laboratory's
// scan screen, PDF and workbook are exactly what they were. tests and scripts/verify-veritascan-clep.mts pin it.

/** Michael's sign-off of VeritaScan's CLEP references. False: every CLEP reference reads "pending review". */
export const CLEP_REFS_SIGNED_OFF = false;

export const CLEP_PENDING = "pending review";

/** True when the laboratory's governing regime is NYS DOH / CLEP. */
export function isNysClepRegime(regime: string | null | undefined): boolean {
  return String(regime ?? "").trim().toUpperCase() === "NYS-CLEP";
}

/** An item's CLEP reference as shown: blank for none ("" or "N/A"), otherwise the standard IDs as written. */
export function clepRef(value: string | null | undefined): string {
  const v = String(value ?? "").trim();
  return v && v.toUpperCase() !== "N/A" ? v : "";
}

/** True when any of the items carries a CLEP reference. */
export function anyClepRef(items: ReadonlyArray<{ clep?: string | null }>): boolean {
  return items.some((it) => clepRef(it.clep) !== "");
}

/** Whether a laboratory sees the CLEP column: NYS-CLEP, and at least one item has a reference to show. */
export function clepShownFor(regime: string | null | undefined, items: ReadonlyArray<{ clep?: string | null }>): boolean {
  return isNysClepRegime(regime) && anyClepRef(items);
}

/** Column heading for an export: "NYS CLEP Standard (pending review)" until Michael signs the set off. */
export function clepColumnLabel(): string {
  return CLEP_REFS_SIGNED_OFF ? "NYS CLEP Standard" : `NYS CLEP Standard (${CLEP_PENDING})`;
}

/** The sentence an export adds when it shows the CLEP column. */
export function clepNote(): string {
  return CLEP_REFS_SIGNED_OFF
    ? "NYS CLEP references name the Wadsworth Center CLEP standard(s) each item corresponds to."
    : "NYS CLEP references name the Wadsworth Center CLEP standard(s) each item corresponds to. They are pending review by Veritas Lab Services and may change.";
}
