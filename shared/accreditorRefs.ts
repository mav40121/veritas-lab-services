// shared/accreditorRefs.ts
//
// BUG-191 (owner pick 2026-11-27, option 1). The COLA criterion numbers and AABB standard numbers VeritaAssure supplies
// were never checked against the COLA criteria or the AABB Standards: VeritaScan's built-in items (client/src/lib/
// veritaScanData.ts aabb, cola), the CFR crosswalk (server/cfrRequirements.ts aabb_ids, cola_ids), the VeritaDC master list
// (server/veritapolicyMasterList.ts aabb_citations, cola_citations) and the VeritaCheck study PDF's reference box
// (server/pdfReport.ts REGULATORY_REFS). Until a source is checked, every screen, PDF, workbook and document that shows one
// of OUR numbers for it shows BEING_VERIFIED in its place. The numbers stay in the data files, because the check needs them.
//
// Only our built-in data goes through here. What a laboratory typed itself (a custom VeritaScan question, a custom
// VeritaDC entry, a finding's own citation) is shown as typed and never passed to these helpers.
//
// To turn a source back on once it is checked: take it off UNVERIFIED_REF_SOURCES. Nothing else changes.
// tests/integration/accreditor-refs-hidden.test.ts scans the code for a read of those fields that skips this file.
//
// One set can be checked ahead of its whole source (owner picks 2026-12-03, Q9 = 1 and Q10 = 1): VeritaScan's built-in
// items' COLA criteria and AABB standards were checked item by item and written by scripts/apply-veritascan-cola-refs.py
// and scripts/apply-veritascan-aabb-refs.py, so a caller showing a VeritaScan item's reference passes SCAN_ITEM_REFS and
// its COLA and AABB values show (blank where none applies or the check left it out). COLA and AABB numbers in the CFR
// crosswalk, the VeritaDC master list and the VeritaCheck reference box were not checked and still read BEING_VERIFIED.
// tests/integration/veritascan-cola-refs.test.ts pins it.

export type RefSource = "TJC" | "CAP" | "CFR" | "CLSI" | "COLA" | "AABB";

/** The sources whose built-in reference numbers haven't been checked yet. */
export const UNVERIFIED_REF_SOURCES: readonly RefSource[] = ["COLA", "AABB"];

/** A set of our built-in numbers checked on its own, before the rest of its source. */
export type RefSet = "veritascan-items";
/** VeritaScan's built-in checklist items (client/src/lib/veritaScanData.ts). */
export const SCAN_ITEM_REFS: RefSet = "veritascan-items";
/** For each set, the unchecked sources whose numbers in that set are checked. */
const CHECKED_IN_SET: Readonly<Record<RefSet, readonly RefSource[]>> = { "veritascan-items": ["COLA", "AABB"] };

/** What a reader sees where one of our unchecked numbers would be. */
export const BEING_VERIFIED = "Being verified";

const norm = (source: string) => String(source || "").trim().toUpperCase();

/** True when our built-in numbers for this source (in this set, when one is named) may be shown. */
export function refSourceVerified(source: string, set?: RefSet): boolean {
  const s = norm(source) as RefSource;
  if (!UNVERIFIED_REF_SOURCES.includes(s)) return true;
  return typeof set === "string" && (CHECKED_IN_SET[set] ?? []).includes(s);
}

/**
 * One of our built-in reference values as it may be shown: the value itself for a checked source, BEING_VERIFIED for one
 * that isn't (whatever the value, "N/A" and blank included, since which items a source applies to came from the same
 * unchecked mapping). Callers keep their own handling of blank and "N/A" for checked sources. A caller showing a checked
 * set's numbers names the set.
 */
export function displayRef(source: string, value: string | null | undefined, set?: RefSet): string {
  if (!refSourceVerified(source, set)) return BEING_VERIFIED;
  return value ?? "";
}

/** The list form of displayRef, for sources stored as arrays (the CFR crosswalk, the VeritaCheck reference box). */
export function displayRefList(source: string, values: readonly string[] | null | undefined): string[] {
  if (!refSourceVerified(source)) return [BEING_VERIFIED];
  return Array.isArray(values) ? [...values] : [];
}

/** "A", "A and B", "A, B and C". */
export const joinRefNames = (names: readonly string[]) =>
  names.length <= 1 ? names.join("") : names.length === 2 ? `${names[0]} and ${names[1]}` : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/**
 * The sentence a document adds when it shows a column for an unchecked source, e.g. 'COLA and AABB references read "Being
 * verified" until they are checked against the source standards.' Empty when none of the given sources is unchecked (in
 * the set, when one is named).
 */
export function unverifiedRefNote(sources: readonly string[], set?: RefSet): string {
  const pending = UNVERIFIED_REF_SOURCES.filter((s) => sources.some((x) => norm(x) === s) && !refSourceVerified(s, set));
  if (pending.length === 0) return "";
  return `${joinRefNames(pending)} references read "${BEING_VERIFIED}" until they are checked against the source standards.`;
}
