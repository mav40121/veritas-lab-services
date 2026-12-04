// server/ecfrClia.ts
//
// B25: reads the "Criteria for Acceptable Performance" tables of 42 CFR 493 Subpart I (493.927 through 493.959) out of the eCFR's
// XML (server/ecfrCliaFetch.ts) and compares each built-in CLIA preset (shared/cliaPresets.ts) with what the eCFR says. Pure: no
// network, no database. Never changes a preset; the answer is for Veritas to review.
//
// Parsing is strict on purpose. A criterion is read only when its whole text fits one of the forms below; anything else is reported
// as unreadable with its text, never guessed:
//   percent      "Target value ±20%."
//   units        "Target value ±4 mmol/L."  "Target value ±0.04."
//   greater_of   "Target value ±15% or ±6 U/L (greater)."
//   sd           "Target ±3SD based on the percentage of different types of white blood cells in the samples."
//   dilutions    "Target value ±2 dilutions or positive or negative."
//   qualitative  "Reactive (positive) or nonreactive (negative)."
//   accuracy     "100% accuracy."  "80%+ accuracy."
//   consensus    "80% or greater consensus on identification."
// A numeric form may end in a qualitative alternative ("or positive or negative", "or MB elevated (presence or absence)"), kept as
// alsoAccepts. Two eCFR quirks are read and noted: an entry printed over two table rows (hCG on 2026-12-02) is read as one when the
// two rows together fit a form, and a stray "or" after "Target value" (Free thyroxine on 2026-12-02) is passed over.

import { CLIA_PRESETS } from "../shared/cliaPresets";
import { presetKeyForLabel } from "../shared/presetAnalytes";
import type { EcfrPresetStatus } from "../shared/ecfrCliaStatus";

export const SUBPART_I_FIRST = 927;
export const SUBPART_I_LAST = 959;

// percentText / valueText keep a number as printed ("1.0", not 1), for display only; comparisons use the numbers.
export type EcfrCriterion =
  | { kind: "percent"; percent: number; percentText?: string }
  | { kind: "units"; value: number; unit: string; valueText?: string }
  | { kind: "greater_of"; percent: number; value: number; unit: string; percentText?: string; valueText?: string }
  | { kind: "sd"; sd: number; basis: string | null }
  | { kind: "dilutions"; dilutions: number }
  | { kind: "qualitative" }
  | { kind: "accuracy"; percent: number; orMore: boolean }
  | { kind: "consensus"; percent: number };

export interface EcfrEntry {
  section: string;           // "493.931"
  analyte: string;           // as the eCFR prints it
  text: string;              // the criterion as the eCFR prints it (entities decoded, spaces collapsed)
  criterion: (EcfrCriterion & { alsoAccepts?: string }) | null;
  /** why the criterion couldn't be read; set exactly when criterion is null */
  unreadable?: string;
  /** an eCFR quirk read past (two rows joined, a stray "or") */
  note?: string;
}

export interface EcfrSection {
  section: string;
  heading: string;
  entries: EcfrEntry[];
  /** one-cell rows in the table (for example the INR reporting note in 493.941) */
  notes: string[];
  /** a criteria table whose layout this reader doesn't know; its rows aren't read */
  problems: string[];
}

// ── XML to text ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export function xmlText(s: string): string {
  return s
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n) => NAMED[n.toLowerCase()] ?? m)
    .replace(/\s+/g, " ")
    .trim();
}
const cellsOf = (row: string): string[] => Array.from(row.matchAll(/<T([DH])\b[^>]*>([\s\S]*?)<\/T\1>/g)).map((m) => xmlText(m[2]));

// ── Criterion text ───────────────────────────────────────────────────────────────────────────────────────────────────────────
const NUM = String.raw`(\d+(?:\.\d+)?)`;
const UNIT = String.raw`([A-Za-zµμ][A-Za-z0-9µμ/^]*(?: Hg)?)`;
const ALT_WORD = String.raw`(?:positive|negative|immune|nonimmune|reactive|nonreactive|MB elevated \(presence or absence\))`;
const ALT_TAIL = new RegExp(String.raw`^or (${ALT_WORD}(?: or ${ALT_WORD})*)$`, "i");
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** Reads one criterion. Returns the criterion, or the reason it can't be read. */
export function parseCriterion(raw: string): { criterion: (EcfrCriterion & { alsoAccepts?: string }) | null; unreadable?: string; note?: string } {
  let t = raw.replace(/\s+/g, " ").trim().replace(/±\s+/g, "±").replace(/\.$/, "").trim();
  if (!t) return { criterion: null, unreadable: "no criterion text" };
  let m: RegExpMatchArray | null;
  if (/^Reactive \(positive\) or nonreactive \(negative\)$/i.test(t)) return { criterion: { kind: "qualitative" } };
  if ((m = t.match(new RegExp(`^${NUM}%(\\+| or greater)? accuracy$`, "i")))) return { criterion: { kind: "accuracy", percent: Number(m[1]), orMore: !!m[2] } };
  if ((m = t.match(new RegExp(`^${NUM}% or greater consensus on identification$`, "i")))) return { criterion: { kind: "consensus", percent: Number(m[1]) } };

  const prefix = t.match(/^Target(?: value)?\s*/i);
  if (!prefix) return { criterion: null, unreadable: `doesn't start "Target value" or a known form` };
  t = t.slice(prefix[0].length);
  let note: string | undefined;
  if (/^or ±/i.test(t)) { t = t.slice(3); note = `the eCFR reads "Target value or ±..."; the stray "or" is passed over`; }

  // The numeric core, then an optional tail.
  let core: EcfrCriterion | null = null;
  let tail = "";
  if ((m = t.match(new RegExp(`^±${NUM}% or ±${NUM} ?${UNIT} \\(greater\\)(.*)$`)))) {
    core = { kind: "greater_of", percent: Number(m[1]), value: Number(m[2]), unit: m[3], percentText: m[1], valueText: m[2] }; tail = m[4];
  } else if ((m = t.match(new RegExp(`^±${NUM} ?${UNIT} or ±${NUM}% \\(greater\\)(.*)$`)))) {
    core = { kind: "greater_of", percent: Number(m[3]), value: Number(m[1]), unit: m[2], percentText: m[3], valueText: m[1] }; tail = m[4];
  } else if ((m = t.match(new RegExp(`^±${NUM} ?SD\\b(.*)$`, "i")))) {
    const rest = m[2].trim();
    if (rest && !/^based on .+$/i.test(rest)) return { criterion: null, unreadable: `unknown text after the SD: "${rest}"` };
    return { criterion: { kind: "sd", sd: Number(m[1]), basis: rest ? rest.replace(/^based on /i, "") : null }, note };
  } else if ((m = t.match(new RegExp(`^±${NUM} dilutions?(.*)$`, "i")))) {
    core = { kind: "dilutions", dilutions: Number(m[1]) }; tail = m[2];
  } else if ((m = t.match(new RegExp(`^±${NUM}%(.*)$`)))) {
    core = { kind: "percent", percent: Number(m[1]), percentText: m[1] }; tail = m[2];
  } else if ((m = t.match(new RegExp(`^±${NUM}(?: ?${UNIT})?(?=$| )(.*)$`)))) {
    core = { kind: "units", value: Number(m[1]), unit: m[2] ?? "", valueText: m[1] }; tail = m[3];
  }
  if (!core) return { criterion: null, unreadable: "no limit in a form this reader knows" };
  tail = tail.trim();
  if (!tail) return { criterion: core, note };
  const alt = tail.match(ALT_TAIL);
  if (!alt) return { criterion: null, unreadable: `unknown text after the limit: "${tail}"` };
  return { criterion: { ...core, alsoAccepts: alt[1] }, note };
}

/** The way this module prints a criterion (no "Target value"): "±15% or ±6 U/L (greater)", "±4 mmol/L", "±20%". */
export function formatCriterion(c: (EcfrCriterion & { alsoAccepts?: string }) | null): string {
  if (!c) return "";
  let s: string;
  switch (c.kind) {
    case "percent": s = `±${c.percentText ?? round6(c.percent)}%`; break;
    case "units": s = `±${c.valueText ?? c.value}${c.unit ? " " + c.unit : ""}`; break;
    case "greater_of": s = `±${c.percentText ?? round6(c.percent)}% or ±${c.valueText ?? c.value} ${c.unit} (greater)`; break;
    case "sd": s = `±${c.sd} SD${c.basis ? " based on " + c.basis : ""}`; break;
    case "dilutions": s = `±${c.dilutions} dilutions`; break;
    case "qualitative": s = "Reactive (positive) or nonreactive (negative)"; break;
    case "accuracy": s = `${c.percent}%${c.orMore ? "+" : ""} accuracy`; break;
    case "consensus": s = `${c.percent}% or greater consensus on identification`; break;
  }
  return c.alsoAccepts ? `${s} or ${c.alsoAccepts}` : s;
}

// ── Tables ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const startsLikeCriterion = (t: string) => /^(Target|Reactive|±|\d+(?:\.\d+)?%)/i.test(t.trim());
const inRange = (n: string) => { const m = n.match(/^493\.(\d+)$/); return !!m && Number(m[1]) >= SUBPART_I_FIRST && Number(m[1]) <= SUBPART_I_LAST; };

/** Every criteria table in sections 493.927 to 493.959 of the Subpart I XML. */
export function parseSubpartI(xml: string): EcfrSection[] {
  const out: EcfrSection[] = [];
  for (const sec of Array.from(xml.matchAll(/<DIV8\b([^>]*)>([\s\S]*?)<\/DIV8>/g))) {
    const n = (sec[1].match(/\bN="([^"]+)"/) || [])[1] || "";
    if (!inRange(n)) continue;
    const heading = xmlText((sec[2].match(/<HEAD>([\s\S]*?)<\/HEAD>/) || [])[1] || "");
    const s: EcfrSection = { section: n, heading, entries: [], notes: [], problems: [] };
    for (const tbl of Array.from(sec[2].matchAll(/<TABLE\b[\s\S]*?<\/TABLE>/g))) {
      const caption = xmlText((tbl[0].match(/<CAPTION>([\s\S]*?)<\/CAPTION>/) || [])[1] || "");
      if (!/criteria for acceptable performance/i.test(caption)) continue;
      const head = cellsOf((tbl[0].match(/<THEAD>([\s\S]*?)<\/THEAD>/) || [])[1] || "");
      if (head.length !== 2 || !/analyte or test/i.test(head[0]) || !/criteria for acceptable performance/i.test(head[1])) {
        s.problems.push(`${caption}: the header reads ${JSON.stringify(head)}, not "Analyte or test" and "Criteria for acceptable performance"; its rows weren't read`);
        continue;
      }
      const rows = Array.from(((tbl[0].match(/<TBODY>([\s\S]*?)<\/TBODY>/) || [])[1] || "").matchAll(/<TR\b[^>]*>([\s\S]*?)<\/TR>/g)).map((r) => cellsOf(r[1]));
      for (let i = 0; i < rows.length; i++) {
        const cells = rows[i];
        if (cells.length === 1) { if (cells[0]) s.notes.push(cells[0]); continue; }
        if (cells.length !== 2) { s.problems.push(`a row with ${cells.length} cells: ${JSON.stringify(cells)}`); continue; }
        const [analyte, text] = cells;
        let read = parseCriterion(text);
        let entry: EcfrEntry = { section: n, analyte, text, criterion: read.criterion };
        // An entry the eCFR prints over two rows: read the two as one only when this row can't be read alone, the next row's
        // criterion doesn't start like a criterion of its own, and the two together read cleanly.
        const next = rows[i + 1];
        if (!read.criterion && next && next.length === 2 && !startsLikeCriterion(next[1])) {
          const joined = parseCriterion(`${text} ${next[1]}`);
          if (joined.criterion) {
            read = joined;
            entry = { section: n, analyte: `${analyte} ${next[0]}`.trim(), text: `${text} ${next[1]}`.trim(), criterion: joined.criterion, note: "the eCFR prints this entry over two table rows; read as one" };
            i++;
          }
        }
        if (!read.criterion) entry.unreadable = read.unreadable;
        if (read.note) entry.note = entry.note ? `${entry.note}; ${read.note}` : read.note;
        s.entries.push(entry);
      }
    }
    out.push(s);
  }
  return out;
}

// ── Presets against the eCFR ─────────────────────────────────────────────────────────────────────────────────────────────────
// Which eCFR analyte each built-in preset is, by the preset's key (shared/presetAnalytes.ts presetKeyForLabel), as the eCFR named it
// on 2026-12-02. Matching ignores case, punctuation and parentheses (nameKey), so "Glucose (excluding ...)" is found by "Glucose".
// A preset whose analyte the eCFR no longer lists is "Not found in the eCFR". tests/integration/ecfr-clia-check.test.ts pins that
// every preset with a citation has an entry here.
export const PRESET_ECFR_ANALYTE: Record<string, string> = {
  // §493.931
  alt_sgpt: "Alanine aminotransferase (ALT/SGPT)", albumin: "Albumin", alkaline_phosphatase: "Alkaline phosphatase", amylase: "Amylase",
  ast: "Aspartate aminotransferase (AST/SGOT)", bilirubin_total: "Bilirubin, total", bnp: "B-natriuretic peptide (BNP)",
  probnp: "Pro B-natriuretic peptide (proBNP)", carbon_dioxide_serum_co2_bicarbonate: "Carbon dioxide", pco2_blood_gas_analyzer: "Blood gas pCO2",
  blood_gas_po2: "Blood gas pO2", blood_gas_ph: "Blood gas pH", calcium_total: "Calcium, total", chloride: "Chloride", cholesterol_total: "Cholesterol, total",
  cholesterol_hdl: "Cholesterol, high density lipoprotein (HDL)", cholesterol_ldl_direct: "Cholesterol, low density lipoprotein (LDL), direct measurement",
  ck: "Creatine kinase (CK)", ck_mb: "CK-MB isoenzymes", creatinine: "Creatinine", ferritin: "Ferritin", ggt: "Gamma glutamyl transferase",
  glucose: "Glucose (excluding measurements devices cleared by FDA for home use.)", hemoglobin_a1c: "Hemoglobin A1c", iron_total: "Iron, total",
  ldh: "Lactate dehydrogenase (LDH)", magnesium: "Magnesium", phosphorus: "Phosphorus", potassium: "Potassium", psa_total: "Prostate Specific Antigen, total",
  sodium: "Sodium", tibc_direct: "Total Iron Binding Capacity (TIBC). (direct measurement)", total_protein: "Total Protein", triglycerides: "Triglycerides",
  troponin_i: "Troponin I", troponin_t: "Troponin T", urea_nitrogen_bun: "Urea nitrogen", uric_acid: "Uric acid",
  // §493.933
  ca_125: "Cancer antigen (CA) 125", cea: "Carcinoembryonic antigen (CEA)", cortisol: "Cortisol", estradiol: "Estradiol", folate_serum: "Folate, serum",
  fsh: "Follicle stimulating hormone", free_t4: "Free thyroxine",
  hcg: "Human chorionic gonadotropin (excluding urine pregnancy tests done by visual color comparison categorized as waived tests)",
  lh: "Luteinizing hormone", parathyroid_hormone: "Parathyroid hormone", progesterone: "Progesterone", prolactin: "Prolactin", testosterone: "Testosterone",
  t3_uptake: "T3 uptake", t3_total: "Triiodothyronine", tsh: "Thyroid-stimulating hormone", t4_thyroxine: "Thyroxine", vitamin_b12: "Vitamin B12",
  // §493.937
  acetaminophen: "Acetaminophen", alcohol_blood: "Alcohol, blood", blood_lead: "Blood lead", carbamazepine: "Carbamazepine, total", digoxin: "Digoxin, total",
  gentamicin: "Gentamicin", lithium: "Lithium", phenobarbital: "Phenobarbital", phenytoin: "Phenytoin total", salicylate: "Salicylate", theophylline: "Theophylline",
  tobramycin: "Tobramycin", valproic_acid_total: "Valproic Acid, total", vancomycin: "Vancomycin",
  // §493.941
  erythrocyte_count_rbc: "Erythrocyte count", fibrinogen: "Fibrinogen", hematocrit: "Hematocrit (Excluding spun hematocrit)", hemoglobin: "Hemoglobin",
  leukocyte_count_wbc: "Leukocyte count", partial_thromboplastin_time: "Partial thromboplastin time", platelet_count: "Platelet count",
  prothrombin_time_pt: "Prothrombin time (seconds or INR)",
};

/** Names compared without case, punctuation or anything in parentheses. */
export const nameKey = (s: string) => s.toLowerCase().replace(/\([^()]*\)/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
/** Units compared without case or spaces; "pH units" is pH's own scale, which the eCFR writes with no unit. */
export const unitKey = (u: string | null | undefined) => { const k = String(u ?? "").toLowerCase().replace(/[µμ]/g, "mc").replace(/\s+/g, ""); return k === "phunits" ? "" : k; };

export interface PresetLike { label: string; value: number; cfr: string; isPercentage?: boolean; unit?: string; absoluteFloor?: number; absoluteUnit?: string }

/** A preset's criterion in the parser's terms, its numbers printed as its label prints them ("Calcium, Total (±1.0 mg/dL)" -> "1.0"). */
export function presetCriterion(p: PresetLike): EcfrCriterion {
  const tokens = p.label.match(/\d+(?:\.\d+)?/g) ?? [];
  const asInLabel = (n: number) => tokens.find((t) => Math.abs(Number(t) - n) < 1e-9);
  const pct = round6(p.value * 100);
  if (p.isPercentage === false) return { kind: "units", value: p.value, unit: p.unit ?? "", valueText: asInLabel(p.value) };
  if (p.absoluteFloor != null) return { kind: "greater_of", percent: pct, value: p.absoluteFloor, unit: p.absoluteUnit ?? "", percentText: asInLabel(pct), valueText: asInLabel(p.absoluteFloor) };
  return { kind: "percent", percent: pct, percentText: asInLabel(pct) };
}

/** True when two numeric criteria are the same limit. A qualitative alternative the eCFR also accepts doesn't make them differ. */
export function sameLimit(a: EcfrCriterion, b: EcfrCriterion): boolean {
  if (a.kind !== b.kind) return false;
  const eq = (x: number, y: number) => Math.abs(x - y) < 1e-9;
  if (a.kind === "percent" && b.kind === "percent") return eq(a.percent, b.percent);
  if (a.kind === "units" && b.kind === "units") return eq(a.value, b.value) && unitKey(a.unit) === unitKey(b.unit);
  if (a.kind === "greater_of" && b.kind === "greater_of") return eq(a.percent, b.percent) && eq(a.value, b.value) && unitKey(a.unit) === unitKey(b.unit);
  return false;
}

export interface PresetComparison {
  index: number;               // position in the picker
  label: string;               // the preset's label
  section: string;             // the section the preset cites ("493.931")
  status: EcfrPresetStatus;    // same | different | not_found | unreadable
  ours: string;                // the preset's criterion, printed
  ecfr: string | null;         // the eCFR's criterion, printed; null when not found or unreadable
  ecfrAnalyte: string | null;  // the eCFR's name for it
  ecfrText: string | null;     // the eCFR's criterion text as printed there
  ecfrSection: string | null;  // where the eCFR lists it
  note?: string;
}

export interface EcfrComparison {
  presets: PresetComparison[];
  /** eCFR entries no preset names */
  notInOurList: Array<{ section: string; analyte: string; criterion: string }>;
  /** eCFR entries whose criterion couldn't be read, with why */
  unreadable: Array<{ section: string; analyte: string; text: string; reason: string }>;
  /** criteria tables or rows whose layout couldn't be read */
  problems: string[];
  /** one-cell note rows in the tables */
  notes: Array<{ section: string; text: string }>;
  counts: { presets: number; same: number; different: number; notFound: number; unreadable: number; notInOurList: number };
}

/** Each preset that cites a Subpart I section, against the eCFR. */
export function comparePresets(sections: EcfrSection[], presets: PresetLike[] = CLIA_PRESETS as PresetLike[]): EcfrComparison {
  const all = sections.flatMap((s) => s.entries);
  const used = new Set<EcfrEntry>();
  const out: PresetComparison[] = [];
  presets.forEach((p, index) => {
    const sec = (p.cfr.match(/493\.(\d+)/) || [])[0];
    if (!sec || !inRange(sec)) return;
    const ours = formatCriterion(presetCriterion(p));
    const want = PRESET_ECFR_ANALYTE[presetKeyForLabel(p.label)];
    const base = { index, label: p.label, section: sec, ours };
    if (!want) {
      out.push({ ...base, status: "not_found", ecfr: null, ecfrAnalyte: null, ecfrText: null, ecfrSection: null, note: "no eCFR name is on file for this preset (server/ecfrClia.ts PRESET_ECFR_ANALYTE)" });
      return;
    }
    const k = nameKey(want);
    const hit = all.find((e) => e.section === sec && nameKey(e.analyte) === k) ?? all.find((e) => nameKey(e.analyte) === k);
    if (!hit) {
      out.push({ ...base, status: "not_found", ecfr: null, ecfrAnalyte: null, ecfrText: null, ecfrSection: null });
      return;
    }
    used.add(hit);
    const where = { ecfrAnalyte: hit.analyte, ecfrText: hit.text, ecfrSection: hit.section };
    if (!hit.criterion) {
      out.push({ ...base, ...where, status: "unreadable", ecfr: null, note: hit.unreadable });
      return;
    }
    const notes = [hit.note, hit.criterion.alsoAccepts ? `the eCFR also accepts "${hit.criterion.alsoAccepts}"` : undefined, hit.section !== sec ? `the eCFR lists it under §${hit.section}, not §${sec}` : undefined].filter(Boolean);
    const same = hit.section === sec && sameLimit(presetCriterion(p), hit.criterion);
    out.push({ ...base, ...where, status: same ? "same" : "different", ecfr: formatCriterion(hit.criterion), ...(notes.length ? { note: notes.join("; ") } : {}) });
  });
  const notInOurList = all.filter((e) => !used.has(e)).map((e) => ({ section: e.section, analyte: e.analyte, criterion: e.criterion ? formatCriterion(e.criterion) : e.text }));
  const unreadable = all.filter((e) => !e.criterion).map((e) => ({ section: e.section, analyte: e.analyte, text: e.text, reason: e.unreadable || "" }));
  const n = (s: EcfrPresetStatus) => out.filter((r) => r.status === s).length;
  return {
    presets: out, notInOurList, unreadable,
    problems: sections.flatMap((s) => s.problems.map((p) => `§${s.section}: ${p}`)),
    notes: sections.flatMap((s) => s.notes.map((text) => ({ section: s.section, text }))),
    counts: { presets: out.length, same: n("same"), different: n("different"), notFound: n("not_found"), unreadable: n("unreadable"), notInOurList: notInOurList.length },
  };
}
