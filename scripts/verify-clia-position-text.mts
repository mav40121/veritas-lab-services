// scripts/verify-clia-position-text.mts
//
// VeritaStaff position descriptions start from the CLIA text (Michael 2026-12-23). This holds that text to the eCFR:
//   1. every heading and paragraph in shared/cliaPositionText.ts is the eCFR's, word for word, against
//      scripts/data/ecfr_subpart_m_<date>.json (built from the eCFR by scripts/policy-cfr/build_clia_position_text.py), with em
//      and en dashes read as " - " on both sides (the house rule scripts/verify-policy-cfr-quotes.mjs uses), and no paragraph
//      left out or added;
//   2. each role's two sections are the ones the eCFR lists for that role: the responsibilities and qualifications headings name
//      the role, and the Subpart M "Condition" section just before them names the same role at the same complexity;
//   3. the text a role gets carries both sections, every paragraph in order, and the eCFR date;
//   4. the level picks: any HIGH test is high, moderate or waived tests are moderate, none is high; single-level roles keep theirs;
//   5. no em dash in the text we write.
// Run: npx tsx scripts/verify-clia-position-text.mts   (exit 1 on any FAIL)
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { CLIA_POSITION_ECFR_DATE, CLIA_POSITION_SECTIONS } from "../shared/cliaPositionText";
import {
  CLIA_POSITION_ROLES, CLIA_POSITION_ROLE_ORDER, cliaPositionText, cliaStartingTextNote, labLevelFromComplexities, roleLevel,
  type CliaLevel, type CliaPositionRole,
} from "../shared/cliaPositionDescriptions";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`);
  if (!ok) failures++;
};
const norm = (s: string) => String(s ?? "").replace(/\s*[\u2014\u2013]\s*/g, " - ").replace(/\s+/g, " ").trim();

const file = readdirSync(join(ROOT, "scripts", "data")).filter((f) => f === `ecfr_subpart_m_${CLIA_POSITION_ECFR_DATE}.json`)[0];
check("the eCFR extract for the product's date is in scripts/data", !!file, `ecfr_subpart_m_${CLIA_POSITION_ECFR_DATE}.json`);
if (!file) process.exit(1);
const extract = JSON.parse(readFileSync(join(ROOT, "scripts", "data", file), "utf8"));
const ecfr: Record<string, { heading: string; paragraphs: string[] }> = extract.sections;
check("the extract is the eCFR point-in-time edition of that date", extract.date === CLIA_POSITION_ECFR_DATE && /ecfr\.gov\/api\/versioner\/v1\/full\//.test(extract.url));

// 1. verbatim
for (const [num, s] of Object.entries(CLIA_POSITION_SECTIONS)) {
  const e = ecfr[num];
  if (!e) { check(`§${num} is in the eCFR extract`, false); continue; }
  const sameHead = norm(s.heading) === norm(e.heading);
  const sameCount = s.paragraphs.length === e.paragraphs.length;
  const diff = s.paragraphs.findIndex((p, i) => norm(p) !== norm(e.paragraphs[i] ?? ""));
  check(`§${num} heading and all ${e.paragraphs.length} paragraphs are the eCFR's word for word`, sameHead && sameCount && diff < 0,
    !sameHead ? `heading "${s.heading}"` : !sameCount ? `${s.paragraphs.length} vs ${e.paragraphs.length} paragraphs` : diff >= 0 ? `paragraph ${diff + 1}` : "");
}

// 2. the right sections for each role
const roleWords: Record<CliaPositionRole, string> = {
  LD: "laboratory director", CC: "clinical consultant", TC: "technical consultant", TS: "technical supervisor", GS: "general supervisor", TP: "testing personnel",
};
const conditions = Object.entries(ecfr).filter(([, s]) => /Condition: Laboratories performing (high|moderate) complexity testing; /i.test(s.heading))
  .map(([n, s]) => ({ n: Number(n.split(".")[1]), heading: s.heading.toLowerCase() }));
for (const role of CLIA_POSITION_ROLE_ORDER) {
  for (const level of ["high", "moderate"] as CliaLevel[]) {
    const secs = CLIA_POSITION_ROLES[role][level];
    if (!secs) continue;
    const r = ecfr[secs.responsibilities]?.heading.toLowerCase() ?? "", q = ecfr[secs.qualifications]?.heading.toLowerCase() ?? "";
    const word = roleWords[role];
    const lo = Math.min(Number(secs.responsibilities.split(".")[1]), Number(secs.qualifications.split(".")[1]));
    const cond = conditions.filter((c) => c.n < lo).sort((a, b) => b.n - a.n)[0];
    const ok = r.includes(word) && /responsibilities/.test(r) && q.includes(word) && /qualifications/.test(q)
      && !!cond && cond.heading.includes(`${level} complexity testing; ${word}`);
    check(`${role} ${level}: §${secs.responsibilities} responsibilities and §${secs.qualifications} qualifications, under "${cond?.heading ?? "no condition"}"`, ok);
  }
}
// Every role the card shows and no CLIA level left out: each Subpart M condition for one of these six roles is mapped.
for (const c of conditions) {
  const m = /laboratories performing (high|moderate) complexity testing; (.+)\.$/.exec(c.heading);
  if (!m) continue;
  const role = (Object.keys(roleWords) as CliaPositionRole[]).find((k) => roleWords[k] === m[2]);
  if (!role) continue; // cytology general supervisor and cytotechnologist are not roles on the card
  check(`eCFR condition "${m[2]}, ${m[1]} complexity" is mapped`, !!CLIA_POSITION_ROLES[role][m[1] as CliaLevel]);
}

// 3. the text a role gets
for (const role of CLIA_POSITION_ROLE_ORDER) {
  for (const lab of ["high", "moderate"] as CliaLevel[]) {
    const t = cliaPositionText(role, lab);
    const parts = [CLIA_POSITION_SECTIONS[t.sections.responsibilities], CLIA_POSITION_SECTIONS[t.sections.qualifications]];
    let at = 0, inOrder = true;
    for (const p of parts.flatMap((x) => [x.heading, ...x.paragraphs])) {
      const i = t.description.indexOf(p, at);
      if (i < 0) { inOrder = false; break; }
      at = i + p.length;
    }
    check(`${role} at a ${lab} lab: both sections, every paragraph in order, the eCFR date`, inOrder && t.description.includes("December 21, 2026") && t.ecfrDate === CLIA_POSITION_ECFR_DATE);
  }
}

// 4. the level picks
check("a lab with a HIGH test is high", labLevelFromComplexities(["MODERATE", "high", "WAIVED"]).level === "high" && labLevelFromComplexities(["HIGH"]).basis === "map");
check("a lab with only moderate or waived tests is moderate", labLevelFromComplexities(["MODERATE", "WAIVED"]).level === "moderate" && labLevelFromComplexities(["WAIVED"]).level === "moderate");
check("a lab with no tests is high, no map", JSON.stringify(labLevelFromComplexities([])) === JSON.stringify({ level: "high", basis: "no_map" }) && labLevelFromComplexities([null, ""]).basis === "no_map");
check("TC is moderate at a high lab; TS and GS are high at a moderate lab", roleLevel("TC", "high") === "moderate" && roleLevel("TS", "moderate") === "high" && roleLevel("GS", "moderate") === "high");
check("LD, CC and TP follow the lab's level", (["LD", "CC", "TP"] as CliaPositionRole[]).every((r) => roleLevel(r, "high") === "high" && roleLevel(r, "moderate") === "moderate"));
check("LD at a moderate lab cites §493.1407 and §493.1405; at a high lab §493.1445 and §493.1443",
  cliaPositionText("LD", "moderate").sections.responsibilities === "493.1407" && cliaPositionText("LD", "moderate").sections.qualifications === "493.1405"
  && cliaPositionText("LD", "high").sections.responsibilities === "493.1445" && cliaPositionText("LD", "high").sections.qualifications === "493.1443");
const noteNoMap = cliaStartingTextNote(cliaPositionText("LD", "high"), "no_map");
const noteTs = cliaStartingTextNote(cliaPositionText("TS", "moderate"), "map");
check("the note says why: no map shows the high text; a single-level role says nothing about the lab's level",
  /no VeritaMap® tests yet, so the high complexity text is shown/.test(noteNoMap) && !/because of this laboratory/.test(noteTs) && /not yet adopted/.test(noteTs));

// 5. our own words carry no em dash (the CFR text is already printed with " - ")
const ours = CLIA_POSITION_ROLE_ORDER.flatMap((r) => [cliaPositionText(r, "high"), cliaPositionText(r, "moderate")])
  .flatMap((t) => [t.title, t.description, cliaStartingTextNote(t, "map"), cliaStartingTextNote(t, "no_map")]);
check("no em or en dash in any title, text or note", ours.every((s) => !/[\u2014\u2013]/.test(s)));

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
