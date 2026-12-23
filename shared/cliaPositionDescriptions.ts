// shared/cliaPositionDescriptions.ts
//
// VeritaStaff position descriptions start from the CLIA text (Michael 2026-12-23, on a call with Lifepoint: "prepopulate these
// with the clia definitions, but give the labs the ability to edit"). For each CLIA role on the card, the responsibilities and
// qualifications sections of 42 CFR Part 493 Subpart M, as the eCFR prints them (shared/cliaPositionText.ts, generated from the
// eCFR by scripts/policy-cfr/build_clia_position_text.py and checked by scripts/verify-clia-position-text.mts).
//
// Nothing here is stored. The card shows this text as the starting text only while the lab has no saved description for the
// role; Save stores what is in the form as the lab's own, and a saved description is never replaced.
//
// A role CLIA defines at both levels (laboratory director, clinical consultant, testing personnel) takes the lab's level: high
// complexity when any active VeritaMap test is HIGH, moderate when the lab's tests are moderate or waived, and high (the
// stricter text) when the lab has no VeritaMap tests yet. The technical consultant is defined only for moderate complexity
// and the technical and general supervisors only for high complexity, so they always show their one level.
import { CLIA_POSITION_ECFR_DATE, CLIA_POSITION_SECTIONS } from "./cliaPositionText";

export type CliaPositionRole = "LD" | "CC" | "TC" | "TS" | "GS" | "TP";
export type CliaLevel = "high" | "moderate";
/** Where the lab's level came from: its VeritaMap tests, or none on file (the high complexity text is shown). */
export type CliaLevelBasis = "map" | "no_map";

interface LevelSections { responsibilities: string; qualifications: string }

/** The responsibilities and qualifications sections for each role, by complexity (42 CFR 493 Subpart M, eCFR). */
export const CLIA_POSITION_ROLES: Record<CliaPositionRole, { title: string; high?: LevelSections; moderate?: LevelSections }> = {
  LD: { title: "Laboratory Director", high: { responsibilities: "493.1445", qualifications: "493.1443" }, moderate: { responsibilities: "493.1407", qualifications: "493.1405" } },
  CC: { title: "Clinical Consultant", high: { responsibilities: "493.1457", qualifications: "493.1455" }, moderate: { responsibilities: "493.1419", qualifications: "493.1417" } },
  TC: { title: "Technical Consultant", moderate: { responsibilities: "493.1413", qualifications: "493.1411" } },
  TS: { title: "Technical Supervisor", high: { responsibilities: "493.1451", qualifications: "493.1449" } },
  GS: { title: "General Supervisor", high: { responsibilities: "493.1463", qualifications: "493.1461" } },
  TP: { title: "Testing Personnel", high: { responsibilities: "493.1495", qualifications: "493.1489" }, moderate: { responsibilities: "493.1425", qualifications: "493.1423" } },
};

export const CLIA_POSITION_ROLE_ORDER: CliaPositionRole[] = ["LD", "CC", "TC", "TS", "GS", "TP"];

/** The lab's level from its active VeritaMap test complexities (any case). */
export function labLevelFromComplexities(complexities: Array<string | null | undefined>): { level: CliaLevel; basis: CliaLevelBasis } {
  const c = complexities.map((x) => String(x ?? "").trim().toUpperCase()).filter(Boolean);
  if (!c.length) return { level: "high", basis: "no_map" };
  return { level: c.includes("HIGH") ? "high" : "moderate", basis: "map" };
}

/** The level a role's text is taken at: the lab's when CLIA defines the role at both levels, else the role's only level. */
export function roleLevel(role: CliaPositionRole, labLevel: CliaLevel): CliaLevel {
  const r = CLIA_POSITION_ROLES[role];
  if (r[labLevel]) return labLevel;
  return r.high ? "high" : "moderate";
}

const LEVEL_WORDS: Record<CliaLevel, string> = { high: "high complexity", moderate: "moderate complexity" };

/** "December 21, 2026" for the eCFR edition date. */
export function ecfrDateWords(iso = CLIA_POSITION_ECFR_DATE): string {
  const [y, m, d] = iso.split("-").map(Number);
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${months[m - 1]} ${d}, ${y}`;
}

export interface CliaPositionText {
  role: CliaPositionRole;
  title: string;
  description: string;
  level: CliaLevel;
  /** True when CLIA defines the role at both levels, so the lab's level chose the text. */
  levelChosen: boolean;
  sections: { responsibilities: string; qualifications: string };
  ecfrDate: string;
}

const sectionBlock = (label: string, num: string): string => {
  const s = CLIA_POSITION_SECTIONS[num];
  return [`${label}: 42 CFR ${s.heading}`, ...s.paragraphs].join("\n");
};

/** The CLIA starting text for one role at the lab's level: title, and the responsibilities then qualifications sections. */
export function cliaPositionText(role: CliaPositionRole, labLevel: CliaLevel): CliaPositionText {
  const r = CLIA_POSITION_ROLES[role];
  const level = roleLevel(role, labLevel);
  const secs = r[level]!;
  const description = [
    `From CLIA, 42 CFR Part 493 Subpart M, ${LEVEL_WORDS[level]} testing, as the eCFR printed it on ${ecfrDateWords()}.`,
    sectionBlock("Responsibilities", secs.responsibilities),
    sectionBlock("Qualifications", secs.qualifications),
  ].join("\n\n");
  return { role, title: r.title, description, level, levelChosen: !!(r.high && r.moderate), sections: { ...secs }, ecfrDate: CLIA_POSITION_ECFR_DATE };
}

/** What the card says above the CLIA starting text. */
export function cliaStartingTextNote(t: Pick<CliaPositionText, "level" | "levelChosen" | "sections">, basis: CliaLevelBasis): string {
  const cites = `42 CFR §${t.sections.responsibilities} and §${t.sections.qualifications}`;
  const why = !t.levelChosen
    ? ""
    : basis === "no_map"
      ? " This laboratory has no VeritaMap® tests yet, so the high complexity text is shown."
      : ` The ${LEVEL_WORDS[t.level]} text is shown because of this laboratory's VeritaMap® tests.`;
  return `CLIA text (${cites}, eCFR ${ecfrDateWords()}), not yet adopted by this laboratory.${why} Edit it as needed, then Save to make it the laboratory's position description.`;
}
