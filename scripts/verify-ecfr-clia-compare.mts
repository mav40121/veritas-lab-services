// scripts/verify-ecfr-clia-compare.mts
//
// B25 receipt: the built-in CLIA presets (shared/cliaPresets.ts) against the eCFR, run on the saved eCFR responses in
// tests/fixtures/ecfr (eCFR current as of 2026-12-02). No network: the fetch is fake. PASS / FAIL per case, exit 1 on any failure.
//   1. the saved answers read: the "current as of" date, each section's last amendment, the six criteria tables
//   2. known analytes parse to the criterion the eCFR prints (percent, units, the greater of, SD, and the other forms)
//   3. every preset with a Subpart I citation, one line each: Same against the saved eCFR
//   4. the totals: Same / Different / Not found / couldn't be read, and the eCFR entries not in our list
//   5. a changed eCFR: Different with both values; a removed analyte: Not found; a new one: Not in our list
//   6. an entry the reader can't read is reported with its text, never guessed; an unknown table layout is reported
//   7. the picker line in both states, and no line when there's nothing to say
// Run: npx tsx scripts/verify-ecfr-clia-compare.mts
import { CLIA_PRESETS } from "../shared/cliaPresets";
import { comparePresets, parseCriterion, parseSubpartI, formatCriterion, PRESET_ECFR_ANALYTE } from "../server/ecfrClia";
import { fetchEcfrSubpartI, readTitlesJson, readVersionsJson } from "../server/ecfrCliaFetch";
import { buildEcfrReport } from "../server/ecfrCliaCheck";
import { ecfrPickerLine, longDate } from "../shared/ecfrCliaStatus";
import { presetKeyForLabel } from "../shared/presetAnalytes";
import { SAVED, SAVED_AS_OF, fixtureFetch, withCriterion, withoutRow, withRowAfter } from "../tests/integration/ecfrFixture";

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const reportFor = async (xml?: string) => buildEcfrReport(await fetchEcfrSubpartI(fixtureFetch({ xml })));

// ── 1. The saved answers ──
const titles = readTitlesJson(SAVED.titles);
check(`1a. titles.json: title 42 current as of ${SAVED_AS_OF}`, titles.asOf === SAVED_AS_OF, titles.asOf);
const amended = readVersionsJson(SAVED.versions);
check("1b. versions: §493.931, .933, .937, .941 last amended 2024-07-11 (the CLIA PT final rule's effective date)",
  ["493.931", "493.933", "493.937", "493.941"].every((s) => amended[s] === "2024-07-11"), JSON.stringify(amended));
const sections = parseSubpartI(SAVED.xml);
const sizes = Object.fromEntries(sections.filter((s) => s.entries.length).map((s) => [s.section, s.entries.length]));
check("1c. six criteria tables read: 927 (20), 931 (38), 933 (18), 937 (14), 941 (10), 959 (5)",
  JSON.stringify(sizes) === JSON.stringify({ "493.927": 20, "493.931": 38, "493.933": 18, "493.937": 14, "493.941": 10, "493.959": 5 }), JSON.stringify(sizes));
check("1d. no table layout problems, one note row (the INR reporting note in §493.941)",
  sections.every((s) => s.problems.length === 0) && sections.flatMap((s) => s.notes).length === 1 && /INR should be reported/.test(sections.find((s) => s.section === "493.941")!.notes[0] ?? ""));
const fetched = fixtureFetch();
await fetchEcfrSubpartI(fetched);
check("1e. three documented Versioner calls, in order: titles.json, versions (part 493, subpart I), full XML on the as-of date",
  fetched.calls.length === 3 && fetched.calls[0].endsWith("/api/versioner/v1/titles.json")
    && fetched.calls[1].endsWith(`/api/versioner/v1/versions/title-42.json?part=493&subpart=I&issue_date%5Blte%5D=${SAVED_AS_OF}`)
    && fetched.calls[2].endsWith(`/api/versioner/v1/full/${SAVED_AS_OF}/title-42.xml?part=493&subpart=I`), fetched.calls.join(" "));

// ── 2. Known analytes ──
const entry = (sec: string, analyte: string) => sections.find((s) => s.section === sec)?.entries.find((e) => e.analyte === analyte);
const KNOWN: Array<[string, string, string]> = [
  ["493.931", "Sodium", "±4 mmol/L"],
  ["493.931", "Potassium", "±0.3 mmol/L"],
  ["493.931", "Calcium, total", "±1.0 mg/dL"],
  ["493.931", "Glucose (excluding measurements devices cleared by FDA for home use.)", "±8% or ±6 mg/dL (greater)"],
  ["493.931", "Alanine aminotransferase (ALT/SGPT)", "±15% or ±6 U/L (greater)"],
  ["493.931", "Creatinine", "±10% or ±0.2 mg/dL (greater)"],
  ["493.931", "Blood gas pH", "±0.04"],
  ["493.931", "Blood gas pCO2", "±8% or ±5 mm Hg (greater)"],
  ["493.931", "Chloride", "±5%"],
  ["493.931", "Troponin I", "±30% or ±0.9 ng/mL (greater)"],
  ["493.933", "Thyroid-stimulating hormone", "±20% or ±0.2 mIU/L (greater)"],
  ["493.937", "Digoxin, total", "±15% or ±0.2 ng/mL (greater)"],
  ["493.941", "Hemoglobin", "±4%"],
  ["493.941", "Prothrombin time (seconds or INR)", "±15%"],
  ["493.941", "White blood cell differential", "±3 SD based on the percentage of different types of white blood cells in the samples"],
  ["493.927", "Antinuclear antibody (ANA)", "±2 dilutions or positive or negative"],
  ["493.927", "HBsAg", "Reactive (positive) or nonreactive (negative)"],
  ["493.959", "ABO group", "100% accuracy"],
  ["493.959", "Antibody identification", "80%+ accuracy"],
  ["493.941", "Cell identification", "80% or greater consensus on identification"],
];
for (const [sec, analyte, want] of KNOWN) {
  const e = entry(sec, analyte);
  check(`2. §${sec} ${analyte} reads ${want}`, !!e?.criterion && formatCriterion(e.criterion) === want, e ? `${formatCriterion(e.criterion)} from "${e.text}"` : "not found");
}
const hcg = sections.find((s) => s.section === "493.933")!.entries.find((e) => /^Human chorionic/.test(e.analyte));
check("2. hCG, printed over two table rows, reads as one: ±18% or ±3 mIU/mL (greater) or positive or negative, with a note",
  !!hcg?.criterion && formatCriterion(hcg.criterion) === "±18% or ±3 mIU/mL (greater) or positive or negative" && /two table rows/.test(hcg.note ?? ""), JSON.stringify(hcg));
const ft4 = entry("493.933", "Free thyroxine");
check(`2. Free thyroxine ("Target value or ±15% ...") reads ±15% or ±0.3 ng/dL (greater), the stray "or" noted`,
  !!ft4?.criterion && formatCriterion(ft4.criterion) === "±15% or ±0.3 ng/dL (greater)" && /stray "or"/.test(ft4.note ?? ""), JSON.stringify(ft4));
check("2. the reverse order (±6 mg/dL or ±8% (greater)) reads as the same limit", formatCriterion(parseCriterion("Target value ±6 mg/dL or ±8% (greater).").criterion) === "±8% or ±6 mg/dL (greater)");

// ── 3. Every preset, one line each ──
const today = await reportFor();
const cited = CLIA_PRESETS.filter((p) => /493\.9\d\d/.test(p.cfr));
check(`3. ${cited.length} presets cite a Subpart I section, and each has an eCFR name on file`, cited.length === 78 && cited.every((p) => !!PRESET_ECFR_ANALYTE[presetKeyForLabel(p.label)]));
for (const p of today.presets) check(`3. ${p.label}: ${p.status === "same" ? "Same" : p.status} (ours ${p.ours}; eCFR §${p.ecfrSection} ${p.ecfrAnalyte}: ${p.ecfr ?? p.ecfrText})`, p.status === "same", p.note ?? "");

// ── 4. Totals ──
const c = today.counts;
console.log(`      eCFR as of ${today.asOf}: ${c.same} Same, ${c.different} Different, ${c.notFound} Not found, ${c.unreadable} couldn't be read; ${c.notInOurList} eCFR entries not in our list`);
check("4a. against the saved eCFR: 78 Same, 0 Different, 0 Not found, 0 couldn't be read", c.presets === 78 && c.same === 78 && c.different === 0 && c.notFound === 0 && c.unreadable === 0, JSON.stringify(c));
check("4b. 27 eCFR entries not in our list (all of §493.927, cell identification, the WBC differential, all of §493.959)",
  c.notInOurList === 27 && today.notInOurList.filter((e) => e.section === "493.927").length === 20 && today.notInOurList.filter((e) => e.section === "493.959").length === 5, JSON.stringify(today.notInOurList.map((e) => e.analyte)));
check("4c. each preset carries its section's last amendment date (§493.931: 2024-07-11)", today.presets.every((p) => p.changedOn === "2024-07-11"));

// ── 5. A changed eCFR ──
const changed = await reportFor(withRowAfter(withoutRow(withCriterion(SAVED.xml, "Sodium", "Target value ±5 mmol/L."), "Troponin T"), "Vancomycin", "Made-up new drug", "Target Value ±20%."));
const na = changed.presets.find((p) => p.label.startsWith("Sodium"))!;
check("5a. Sodium changed to ±5 mmol/L: Different, showing ours (±4 mmol/L) and the eCFR's (±5 mmol/L)", na.status === "different" && na.ours === "±4 mmol/L" && na.ecfr === "±5 mmol/L", JSON.stringify(na));
const tnt = changed.presets.find((p) => p.label.startsWith("Troponin T"))!;
check("5b. Troponin T removed: Not found in the eCFR", tnt.status === "not_found" && tnt.ecfr === null, JSON.stringify(tnt));
check("5c. a new row: Not in our list", changed.notInOurList.some((e) => e.analyte === "Made-up new drug" && e.criterion === "±20%"));
check("5d. nothing else moved: 76 Same", changed.counts.same === 76 && changed.counts.different === 1 && changed.counts.notFound === 1, JSON.stringify(changed.counts));
const pctChange = await reportFor(withCriterion(SAVED.xml, "Glucose (excluding measurements devices cleared by FDA for home use.)", "Target value ±7% or ±6 mg/dL (greater)."));
const glu = pctChange.presets.find((p) => p.label.startsWith("Glucose"))!;
check("5e. Glucose ±7% or ±6 mg/dL: Different, both shown", glu.status === "different" && glu.ours === "±8% or ±6 mg/dL (greater)" && glu.ecfr === "±7% or ±6 mg/dL (greater)", JSON.stringify(glu));
const unitChange = await reportFor(withCriterion(SAVED.xml, "Calcium, total", "Target value ±1.0 mmol/L."));
check("5f. Calcium ±1.0 mmol/L (unit changed): Different", unitChange.presets.find((p) => p.label.startsWith("Calcium"))!.status === "different");
const kindChange = await reportFor(withCriterion(SAVED.xml, "Chloride", "Target value ±5% or ±2 mmol/L (greater)."));
check("5g. Chloride gains a floor: Different", kindChange.presets.find((p) => p.label.startsWith("Chloride"))!.status === "different");

// ── 6. What the reader can't read ──
const garbled = await reportFor(withCriterion(SAVED.xml, "Potassium", "Target value ±0.3 mmol/L or as the program decides."));
const k = garbled.presets.find((p) => p.label.startsWith("Potassium"))!;
check("6a. Potassium's text unreadable: the preset is 'couldn't be read', not Same or Different, and no eCFR value is made up", k.status === "unreadable" && k.ecfr === null && k.ecfrText === "Target value ±0.3 mmol/L or as the program decides.", JSON.stringify(k));
check("6b. ... and it is listed with its text and why", garbled.unreadable.some((u) => u.analyte === "Potassium" && /as the program decides/.test(u.text) && /unknown text after the limit/.test(u.reason)), JSON.stringify(garbled.unreadable));
for (const [t, why] of [["", "empty"], ["Target value ±", "a sign with no number"], ["See paragraph (c)(3)", "a cross-reference"], ["Target value ±2 mmol/L or so", "a vague tail"], ["Target value ±15% or ±3 (greater)", "a floor with no unit"]] as const) {
  const r = parseCriterion(t);
  check(`6c. "${t}" (${why}) is not read`, r.criterion === null && !!r.unreadable, JSON.stringify(r));
}
const badHeader = garbled.problems.length === 0 && comparePresets(parseSubpartI(SAVED.xml.replace("Criteria for acceptable performance</TH>", "Limits</TH>"))).problems.length === 1;
check("6d. a criteria table with an unknown header is reported as a problem, its rows not read", badHeader);

// ── 7. The picker line ──
const body = (status: "same" | "different" | "not_found" | "unreadable") => ({ checkedAt: "2026-12-07T10:00:00.000Z", asOf: SAVED_AS_OF, presets: { "Sodium (±4 mmol/L)": { status, changedOn: "2024-07-11" } } });
check(`7a. Same: "Matches the eCFR as of December 2, 2026"`, ecfrPickerLine(body("same"), "Sodium (±4 mmol/L)") === "Matches the eCFR as of December 2, 2026");
check(`7b. Different: "The eCFR changed on July 11, 2024; Veritas is reviewing"`, ecfrPickerLine(body("different"), "Sodium (±4 mmol/L)") === "The eCFR changed on July 11, 2024; Veritas is reviewing");
check("7c. Not found reads as a change too", ecfrPickerLine(body("not_found"), "Sodium (±4 mmol/L)") === "The eCFR changed on July 11, 2024; Veritas is reviewing");
check("7d. no line: couldn't be read, no comparison stored, a preset not in the comparison",
  ecfrPickerLine(body("unreadable"), "Sodium (±4 mmol/L)") === null && ecfrPickerLine({ checkedAt: null, asOf: null, presets: {} }, "Sodium (±4 mmol/L)") === null && ecfrPickerLine(body("same"), "Custom") === null);
check("7e. dates print long: 2026-12-02 -> December 2, 2026", longDate("2026-12-02") === "December 2, 2026" && longDate("bad") === "bad");

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
