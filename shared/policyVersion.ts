// shared/policyVersion.ts
//
// VeritaDC document numbers and major.minor versions (Michael 2026-11-03, Q151/Q154; parity plan Phase 1 item 2, for
// Heywood's MediaLab library, which numbers documents "183079.624" / "AH 12" and versions them 1.0, 1.1, 2.0).
//
// Versions: policy_versions.version_number stays the internal order key (file paths, history order). The label a person
// sees is major.minor from version_major / version_minor. Versions saved before these columns existed have them NULL and
// read as "<version_number>.0", so v1, v2 keep their meaning as 1.0, 2.0 and no stored row is rewritten. A major
// revision moves to the next whole number; any other new version adds .1 within the current major.

export type VersionRow = {
  version_number: number;
  version_major?: number | null;
  version_minor?: number | null;
};

export function versionParts(v: VersionRow): { major: number; minor: number } {
  if (v.version_major != null) return { major: Number(v.version_major), minor: Number(v.version_minor ?? 0) };
  return { major: Number(v.version_number), minor: 0 };
}

// A version carried over from a prior system that gave it no number (PolicyStat; Michael 2026-12-28, option 1) is stored as
// major 0, minor 0, which no real version can be (a major is always 1 or more). It reads UNSTATED_VERSION_LABEL wherever a
// version prints, never "1.0", and the document's first version made in VeritaDC is 1.0.
export const UNSTATED_VERSION_LABEL = "No version (PolicyStat import)";
// The same version in a lab whose organization hides its prior system's name (organizations.hide_prior_system_name,
// Michael 2026-12-30, Lifepoint Health; server/priorSystemName.ts). Only PolicyStat stores a 0.0 version, so this label is
// only ever a PolicyStat record's. Decided when read: the version stays stored as major 0.
export const UNSTATED_VERSION_LABEL_CARRIED = "No version (carried over)";
export const UNSTATED_VERSION_LABELS: readonly string[] = [UNSTATED_VERSION_LABEL, UNSTATED_VERSION_LABEL_CARRIED];
/** Either unstated label: it prints alone, never with a "v" and never as a number. */
export const isUnstatedVersionLabel = (label: string | null | undefined): boolean => !!label && UNSTATED_VERSION_LABELS.includes(label);
export const isUnstatedVersion = (v: VersionRow | null | undefined) => !!v && v.version_major != null && Number(v.version_major) === 0;

/** "2.1"; for an unstated version UNSTATED_VERSION_LABEL, or UNSTATED_VERSION_LABEL_CARRIED when the lab hides the prior system's name. */
export function versionLabel(v: VersionRow | null | undefined, hidePriorName = false): string | null {
  if (!v || v.version_number == null) return null;
  if (isUnstatedVersion(v)) return hidePriorName ? UNSTATED_VERSION_LABEL_CARRIED : UNSTATED_VERSION_LABEL;
  const { major, minor } = versionParts(v);
  return `${major}.${minor}`;
}

/**
 * A label already made (one stored with a system document's copy, say) as a lab reads it: UNSTATED_VERSION_LABEL reads
 * UNSTATED_VERSION_LABEL_CARRIED when the lab hides the prior system's name; any other label as it is.
 */
export function shownVersionLabel<T extends string | null | undefined>(label: T, hidePriorName = false): T | string {
  return hidePriorName && label === UNSTATED_VERSION_LABEL ? UNSTATED_VERSION_LABEL_CARRIED : label;
}

/** "v2.1" for a label, the label alone for an unstated one ("No version (PolicyStat import)", "No version (carried over)"), "" for none. */
export function vLabel(label: string | null | undefined): string {
  if (!label) return "";
  return isUnstatedVersionLabel(label) ? label : `v${label}`;
}

/** The major.minor for the next version of a document, given its existing versions. */
export function nextVersionParts(existing: VersionRow[], isMajor: boolean): { major: number; minor: number } {
  existing = existing.filter((v) => !isUnstatedVersion(v));
  if (existing.length === 0) return { major: 1, minor: 0 };
  const parts = existing.map(versionParts);
  const topMajor = Math.max(...parts.map((p) => p.major));
  if (isMajor) return { major: topMajor + 1, minor: 0 };
  const topMinor = Math.max(...parts.filter((p) => p.major === topMajor).map((p) => p.minor));
  return { major: topMajor, minor: topMinor + 1 };
}

// Document numbers: the lab's own identifier, kept as text exactly as the lab writes it (spaces collapsed, ends trimmed).
export const DOC_NUMBER_MAX = 60;

/** null when blank; "bad" when too long; otherwise the cleaned number. */
export function cleanDocNumber(raw: unknown): string | null | "bad" {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).replace(/\s+/g, " ").trim();
  if (!s) return null;
  return s.length > DOC_NUMBER_MAX ? "bad" : s;
}

/** Comparison key for uniqueness within a lab: case-insensitive. */
export const docNumberKey = (s: string) => s.toLowerCase();
