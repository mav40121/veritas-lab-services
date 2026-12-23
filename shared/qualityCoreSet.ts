// shared/qualityCoreSet.ts
//
// VeritaQA's core quality set (Michael 2026-12-22, Q117 = 1, from a customer system's list of the monthly quality metrics
// every one of its laboratories reports): ten indicators defined once here and read by the server (adding the set to a
// laboratory, judging an entry) and the screens (Data Entry, the add button). Pure: no database.
//
// TARGETS (Michael 2026-12-22, "actually do your research"): a target is prefilled for every laboratory only where a
// published source read on 2026-12-22 states it, and that source is cited on the indicator:
//   - blood culture contamination: green 1%, yellow 3%. CLSI M47, as stated in Bunn JD, Cornish NE, et al., J Appl Lab Med
//     2025;10(1):162-170 (PMID 39749452): laboratories "should be able to achieve BCC rates substantially below 3%, and when
//     best practices are followed a target contamination rate of 1% is achievable".
//   - crossmatch-to-transfusion ratio: green 2.0, yellow 2.5. Frank SM, et al., Anesthesiology 2014;121(3):501-509 (PMID
//     24932853): "a C/T ratio of 2.0 or lower is considered ideal"; Zewdie K, et al., BMC Health Serv Res 2019;19 (PMID
//     31694644), a ratio above 2.5 read as inappropriate blood usage.
// Every other indicator has no prefilled target: the laboratory sets its own. The turnaround threshold is the laboratory's
// own minutes. An organization sets its own targets on its organization indicators.
//
// Entry: what was counted, never a typed percent. A percent and a ratio take a numerator and a denominator (whole numbers;
// a percent's numerator can't exceed its denominator); a count takes one whole number. A period adds numerators and
// denominators (shared/qualityIndicators.ts rollPeriod), never averages percents.

import type { OrgIndicatorKind } from "./qualityIndicators";

export type CoreKind = Extract<OrgIndicatorKind, "percent" | "ratio" | "count">;

export interface CoreSource { citation: string; pmid: string | null; statement: string }

export interface CoreIndicator {
  /** Stable key, stored on the laboratory's copy (pi_metrics.core_key). Never renamed. */
  key: string;
  name: string;
  department: string;
  kind: CoreKind;
  unit: string;
  direction: "lower_is_better" | "higher_is_better";
  numerator: string;
  denominator: string | null;
  exclusions: string | null;
  /** Points a laboratory or system should settle when it adopts the indicator, worded neutrally. */
  toConfirm: string[];
  tat: { start: string; end: string } | null;
  green: number | null;
  yellow: number | null;
  sources: CoreSource[];
}

export const CORE_SET_DEPARTMENT = "Core quality indicators";
export const CORE_SET_FREQUENCY = "monthly" as const;

const TAT_START = "Received in the laboratory";
const TAT_END = "Result verified";
const tatExclusion = "Only time in the laboratory counts: from receipt in the laboratory to the verified result. Collection and transport time is not counted, because some sites have nurse-drawn specimens.";
const tatConfirm = "Measured as the percent of results within the laboratory's threshold (as defined here), or as average in-laboratory minutes.";

function tat(key: string, test: string): CoreIndicator {
  return {
    key, name: `${test} in-laboratory turnaround`, department: CORE_SET_DEPARTMENT, kind: "percent", unit: "%", direction: "higher_is_better",
    numerator: `${test} results verified within the laboratory's threshold (minutes from receipt in the laboratory)`,
    denominator: `${test} results verified`,
    exclusions: tatExclusion, toConfirm: [tatConfirm], tat: { start: TAT_START, end: TAT_END },
    green: null, yellow: null, sources: [],
  };
}

const BCC_SOURCE: CoreSource = {
  citation: "Bunn JD, Cornish NE, et al. Blood Culture Contamination and Diagnostic Stewardship: From a Clinical Laboratory Quality Monitor to a National Patient Safety Measure. J Appl Lab Med. 2025;10(1):162-170 (citing CLSI M47)",
  pmid: "39749452",
  statement: "Laboratories should be able to achieve contamination rates substantially below 3%, and a target of 1% is achievable when best practices are followed.",
};

export const CORE_SET: CoreIndicator[] = [
  tat("tat_troponin", "Troponin"),
  tat("tat_lactate", "Lactate"),
  tat("tat_pt_inr", "PT/INR"),
  tat("tat_cbc", "CBC"),
  {
    key: "bcc_rate", name: "Blood culture contamination", department: CORE_SET_DEPARTMENT, kind: "percent", unit: "%", direction: "lower_is_better",
    numerator: "Blood culture sets counted as contaminated",
    denominator: "Blood culture sets collected",
    exclusions: "Single sets (one blood culture set collected in a 24-hour period) count in neither the numerator nor the denominator. Pediatric patients are excluded from both.",
    toConfirm: ["The age below which a patient counts as pediatric."], tat: null,
    green: 1, yellow: 3, sources: [BCC_SOURCE],
  },
  {
    key: "single_set_rate", name: "Single-set blood cultures", department: CORE_SET_DEPARTMENT, kind: "percent", unit: "%", direction: "lower_is_better",
    numerator: "Blood cultures collected as a single set in a 24-hour period",
    denominator: "Blood culture collections",
    exclusions: "Pediatric patients are excluded from both.",
    toConfirm: ["The age below which a patient counts as pediatric."], tat: null,
    green: null, yellow: null,
    sources: [{ citation: BCC_SOURCE.citation, pmid: BCC_SOURCE.pmid, statement: "CDC's blood culture contamination measure includes the single-set rate as a submeasure; no numeric target is given." }],
  },
  {
    key: "prbc_transfusions", name: "Red blood cell transfusions", department: CORE_SET_DEPARTMENT, kind: "count", unit: "units", direction: "lower_is_better",
    numerator: "Red blood cell units transfused", denominator: null, exclusions: null,
    toConfirm: ["Counted as units transfused or as transfusion episodes."], tat: null,
    green: null, yellow: null, sources: [],
  },
  {
    key: "ct_ratio", name: "Crossmatch-to-transfusion (C:T) ratio", department: CORE_SET_DEPARTMENT, kind: "ratio", unit: "C:T", direction: "lower_is_better",
    numerator: "Red blood cell units crossmatched", denominator: "Red blood cell units transfused", exclusions: null,
    toConfirm: [], tat: null,
    green: 2, yellow: 2.5,
    sources: [
      { citation: "Frank SM, et al. Reducing unnecessary preoperative blood orders and costs by implementing an updated institution-specific maximum surgical blood order schedule. Anesthesiology. 2014;121(3):501-509", pmid: "24932853", statement: "A C:T ratio of 2.0 or lower is considered ideal and can be used to benchmark practice." },
      { citation: "Zewdie K, Genetu A, et al. Efficiency of blood utilization in elective surgical patients. BMC Health Serv Res. 2019;19", pmid: "31694644", statement: "A C:T ratio above 2.5 is read as inappropriate blood usage." },
    ],
  },
  {
    key: "prbc_wastage", name: "Red blood cell wastage", department: CORE_SET_DEPARTMENT, kind: "percent", unit: "%", direction: "lower_is_better",
    numerator: "Red blood cell units wasted", denominator: "Red blood cell units in the denominator the laboratory settles below", exclusions: null,
    toConfirm: ["The denominator: units received or units issued.", "Whether expired units count as wasted."], tat: null,
    green: null, yellow: null, sources: [],
  },
  {
    key: "plt_apheresis_wastage", name: "Apheresis platelet wastage", department: CORE_SET_DEPARTMENT, kind: "percent", unit: "%", direction: "lower_is_better",
    numerator: "Apheresis platelet units wasted", denominator: "Apheresis platelet units in the denominator the laboratory settles below", exclusions: null,
    toConfirm: ["The denominator: units received or units issued.", "Whether expired units count as wasted."], tat: null,
    green: null, yellow: null, sources: [],
  },
];

export const CORE_BY_KEY: Record<string, CoreIndicator> = Object.fromEntries(CORE_SET.map((c) => [c.key, c]));

/** The definition a laboratory's copy keeps (pi_metrics.measurement_methodology), so every screen and printout shows it. */
export function coreDefinitionText(c: CoreIndicator): string {
  const parts = [
    c.kind === "count" ? `Count: ${c.numerator}.` : `Numerator: ${c.numerator}. Denominator: ${c.denominator}.`,
    c.exclusions,
    c.tat ? `Start: ${c.tat.start}. End: ${c.tat.end}. Threshold: the laboratory's own minutes.` : null,
    c.toConfirm.length ? `To settle when adopting: ${c.toConfirm.join(" ")}` : null,
    c.sources.length ? `Source: ${c.sources.map((s) => `${s.statement} ${s.citation}${s.pmid ? ` (PMID ${s.pmid})` : ""}.`).join(" ")}` : "Target: set by the laboratory; none is prefilled.",
  ];
  return parts.filter(Boolean).join(" ");
}

export interface CoreEntryInput { numerator?: unknown; denominator?: unknown }
export type CoreEntryResult =
  | { ok: true; numerator: number; denominator: number | null; value: number }
  | { ok: false; code: string; error: string };

const whole = (x: unknown): number | null => {
  if (x == null || x === "") return null;
  const n = Number(x);
  return Number.isInteger(n) && n >= 0 ? n : NaN;
};

/** Checks one month's entry for a core indicator and works out its value. Whole numbers only; a percent's numerator can't exceed its denominator. */
export function checkCoreEntry(c: CoreIndicator, input: CoreEntryInput): CoreEntryResult {
  const n = whole(input.numerator), d = whole(input.denominator);
  if (n == null) return { ok: false, code: "NUMERATOR_REQUIRED", error: c.kind === "count" ? "Enter the count, a whole number 0 or more." : "Enter the numerator, a whole number 0 or more." };
  if (Number.isNaN(n)) return { ok: false, code: "WHOLE_NUMBER", error: c.kind === "count" ? "The count must be a whole number, 0 or more." : "The numerator must be a whole number, 0 or more." };
  if (c.kind === "count") return { ok: true, numerator: n, denominator: null, value: n };
  if (d == null) return { ok: false, code: "DENOMINATOR_REQUIRED", error: "Enter the denominator, a whole number above 0." };
  if (Number.isNaN(d) || d <= 0) return { ok: false, code: "WHOLE_NUMBER", error: "The denominator must be a whole number above 0." };
  if (c.kind === "percent" && n > d) return { ok: false, code: "NUMERATOR_TOO_LARGE", error: "The numerator can't be larger than the denominator." };
  const r = n / d;
  return { ok: true, numerator: n, denominator: d, value: c.kind === "percent" ? r * 100 : r };
}
