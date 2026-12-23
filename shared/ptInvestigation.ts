// shared/ptInvestigation.ts
//
// The proficiency testing investigation and corrective action record (Michael 2026-12-22, Q116 = 1), built from Lifepoint
// Health's form "LPNT PT Investigation 1.1": the event, the initial assessment, the samples with their repeats, the investigation
// grid (six sections, each line Yes / No / N/A), findings and probable cause, root cause classification, corrective and
// preventive action with its effectiveness check, retraining or competency, patient impact, and three sign-offs: the technical
// consultant or general supervisor performing the investigation, the laboratory administrative director, and the laboratory
// medical director or designee. The server (server/ptInvestigations.ts) and the screen read the same lists and rules from here.
//
// The record belongs to a VeritaPT event (its results' ids are kept, as a review keeps them). Nothing on it is patient data:
// the samples are proficiency testing samples, and patient impact is described in words with patient identifiers refused.

import type { PtResult } from "./ptEvents";

export const PT_INV_CATEGORIES = [
  { value: "chem_core", label: "Chem Core" },
  { value: "chem_misc", label: "Chem Misc" },
  { value: "hem", label: "Hem" },
  { value: "immunohem", label: "Immunohem" },
  { value: "micro_afb", label: "Micro/AFB" },
  { value: "other", label: "Other" },
] as const;

export const PT_INV_EVENT_NUMBERS = ["1", "2", "3"] as const;
export const PT_INV_VENDORS = ["API", "CAP", "WSLH", "Other"] as const;

export const PT_INV_ASSESSMENTS = [
  { value: "unacceptable", label: "Unacceptable" },
  { value: "ungraded", label: "Ungraded" },
  { value: "educational", label: "Educational" },
  { value: "below_100", label: "<100%" },
  { value: "sdi_over_2", label: "SDI all > +/- 2.0" },
] as const;

/** The investigation grid, section by section, in the form's own words. Each line is answered Yes, No or N/A. */
export const PT_INV_GRID: ReadonlyArray<{ section: string; items: ReadonlyArray<{ key: string; label: string }> }> = [
  {
    section: "Specimen handling / pre-analytic",
    items: [
      { key: "acceptable_condition", label: "Specimen received in acceptable condition" },
      { key: "storage_issue", label: "Storage, stability, temperature or humidity issue" },
      { key: "processing_error", label: "Reconstitution, dilution, pipetting or processing error" },
      { key: "matrix_issue", label: "Hemolysis, contamination, matrix effect or unstable PT material" },
      { key: "mixup", label: "Sample mix-up, misidentification or transposition" },
    ],
  },
  {
    section: "Clerical / submission / post-analytic",
    items: [
      { key: "clerical", label: "Clerical/transcription or data-entry error" },
      { key: "wrong_code", label: "Wrong code, unit, decimal, result form, instrument, reagent or kit" },
      { key: "no_answer", label: "No answer, late submission or nonparticipation" },
      { key: "differs_from_printout", label: "Reported result differs from printout / evaluation from PT vendor" },
    ],
  },
  {
    section: "Quality control / calibration",
    items: [
      { key: "qc_out", label: "QC out of range on date of testing" },
      { key: "qc_trend", label: "QC trend, shift, drift or bias before/during event" },
      { key: "calibration", label: "Calibration problem?" },
      { key: "exceeds_amr", label: "Result exceeds analytical measurement / linearity range" },
    ],
  },
  {
    section: "Instrument / reagent / method",
    items: [
      { key: "instrument", label: "Instrument problem or recent maintenance noted during testing period" },
      { key: "reagent_expired", label: "Reagent, standard, media or kit expired / open stability exceeded" },
      { key: "reagent_storage", label: "Reagent storage, lot, manufacturer or formulation issue" },
      { key: "method", label: "Methodological problem or procedure not current" },
      { key: "manufacturer", label: "Manufacturer contacted / comparable failures identified" },
    ],
  },
  {
    section: "Personnel / procedure",
    items: [
      { key: "instructions", label: "PT instructions or assay procedure not followed" },
      { key: "calculation", label: "Calculation or technical error" },
      { key: "interpretation", label: "Interpretation error (blood cell ID, Gram stain, etc.)" },
      { key: "outside_scope", label: "Challenge outside routine scope / Reported in error" },
      { key: "unexplained", label: "Unexplained after thorough investigation" },
    ],
  },
  {
    section: "Trend",
    items: [
      { key: "prior_unacceptable", label: "Other unacceptable results for this analyte on the last three surveys" },
      { key: "multiple_same_sample", label: "Multiple failures on same sample" },
      { key: "prior_interpretation", label: "Previous interpretation errors by same performing tech" },
    ],
  },
];
export const PT_INV_GRID_KEYS: readonly string[] = PT_INV_GRID.flatMap((s) => s.items.map((i) => i.key));

export const PT_INV_ROOT_CAUSES = [
  { value: "clerical", label: "Clerical" },
  { value: "pre_analytic", label: "Pre-analytic" },
  { value: "analytic", label: "Analytic" },
  { value: "post_analytic", label: "Post-analytic" },
  { value: "pt_material", label: "PT material" },
  { value: "interpretation_technical", label: "Interpretation Error/Technical Error" },
  { value: "unexplained", label: "Unexplained" },
  { value: "other", label: "Other" },
] as const;

/** The three sign-offs, in the order they are signed. */
export const PT_INV_ROLES = ["investigator", "administrative_director", "medical_director"] as const;
export type PtInvRole = (typeof PT_INV_ROLES)[number];
export const PT_INV_ROLE_LABEL: Record<PtInvRole, string> = {
  investigator: "TC/GS performing investigation",
  administrative_director: "Laboratory administrative director",
  medical_director: "Laboratory medical director or designee",
};
/** Each sign-off inside a sentence ("the next sign-off is the ..."). */
export const PT_INV_ROLE_WORDS: Record<PtInvRole, string> = {
  investigator: "TC/GS performing the investigation",
  administrative_director: "laboratory administrative director",
  medical_director: "laboratory medical director or designee",
};
/** The signature purpose each sign-off is checked under (server/eSignature.ts verifySigner). */
export const PT_INV_PURPOSE: Record<PtInvRole, "pt_investigation_investigator" | "pt_investigation_admin_director" | "pt_investigation_medical_director"> = {
  investigator: "pt_investigation_investigator",
  administrative_director: "pt_investigation_admin_director",
  medical_director: "pt_investigation_medical_director",
};

export type YesNoNa = "yes" | "no" | "na" | "";
export type YesNo = "yes" | "no" | "";

export interface PtInvSample {
  sample: string;
  analyte: string;
  reported: string;
  intended: string;
  acceptable_range: string;
  tech_employee_id: number | null;
  tech_name: string;
  repeat_result: string;
  repeat_acceptable: YesNo;
  repeat_tech_employee_id: number | null;
  repeat_tech_name: string;
  comments: string;
}

export interface PtInvContent {
  survey_year: string;
  category: string;
  category_other: string;
  instrument_method: string;
  event_number: string;
  vendor: string;
  vendor_other: string;
  assessment: string[];
  samples: PtInvSample[];
  grid: Record<string, YesNoNa>;
  cal_interval: string;
  last_cal_date: string;
  last_cal_ver: string;
  findings: string;
  root_causes: string[];
  root_cause_other: string;
  action: string;
  retraining_required: YesNo;
  retraining_employee_id: number | null;
  retraining_name: string;
  retraining_date: string;
  retraining_documentation: string;
  patient_impact: YesNo;
  patient_impact_how: string;
  patient_impact_process: string;
}

export const PT_INV_MAX_SAMPLES = 50;
const SHORT = 200;
const LONG = 4000;

const str = (v: unknown, max: number): string => String(v ?? "").replace(/\s+$/g, "").replace(/^\s+/g, "").slice(0, max);
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], blank: T): T => (allowed.includes(String(v ?? "") as T) ? (String(v) as T) : blank);
const idOrNull = (v: unknown): number | null => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
const day = (v: unknown): string => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? "")) ? String(v) : "");

export const emptyPtInvSample = (): PtInvSample => ({
  sample: "", analyte: "", reported: "", intended: "", acceptable_range: "", tech_employee_id: null, tech_name: "",
  repeat_result: "", repeat_acceptable: "", repeat_tech_employee_id: null, repeat_tech_name: "", comments: "",
});

export function emptyPtInvContent(): PtInvContent {
  return {
    survey_year: "", category: "", category_other: "", instrument_method: "", event_number: "", vendor: "", vendor_other: "",
    assessment: [], samples: [], grid: {}, cal_interval: "", last_cal_date: "", last_cal_ver: "",
    findings: "", root_causes: [], root_cause_other: "", action: "",
    retraining_required: "", retraining_employee_id: null, retraining_name: "", retraining_date: "", retraining_documentation: "",
    patient_impact: "", patient_impact_how: "", patient_impact_process: "",
  };
}

/** The record as stored: every field present, every choice one the form offers, text trimmed and capped. Unknown keys are dropped. */
export function cleanPtInvContent(raw: any): PtInvContent {
  const r = raw && typeof raw === "object" ? raw : {};
  const categories = PT_INV_CATEGORIES.map((c) => c.value);
  const assessments = PT_INV_ASSESSMENTS.map((a) => a.value as string);
  const causes = PT_INV_ROOT_CAUSES.map((c) => c.value as string);
  const grid: Record<string, YesNoNa> = {};
  for (const k of PT_INV_GRID_KEYS) {
    const v = oneOf(r.grid?.[k], ["yes", "no", "na"] as const, "" as any) as YesNoNa;
    if (v) grid[k] = v;
  }
  const samples = (Array.isArray(r.samples) ? r.samples : []).slice(0, PT_INV_MAX_SAMPLES).map((s: any) => ({
    sample: str(s?.sample, SHORT), analyte: str(s?.analyte, SHORT), reported: str(s?.reported, SHORT), intended: str(s?.intended, SHORT),
    acceptable_range: str(s?.acceptable_range, SHORT), tech_employee_id: idOrNull(s?.tech_employee_id), tech_name: str(s?.tech_name, SHORT),
    repeat_result: str(s?.repeat_result, SHORT), repeat_acceptable: oneOf(s?.repeat_acceptable, ["yes", "no"] as const, "" as any) as YesNo,
    repeat_tech_employee_id: idOrNull(s?.repeat_tech_employee_id), repeat_tech_name: str(s?.repeat_tech_name, SHORT), comments: str(s?.comments, 1000),
  })).filter((s: PtInvSample) => Object.entries(s).some(([k, v]) => k !== "repeat_acceptable" && v !== "" && v !== null) || s.repeat_acceptable);
  const uniq = (list: unknown, allowed: string[]) => Array.from(new Set((Array.isArray(list) ? list : []).map(String).filter((v) => allowed.includes(v))));
  return {
    survey_year: /^\d{4}$/.test(String(r.survey_year ?? "")) ? String(r.survey_year) : "",
    category: oneOf(r.category, categories as any, "" as any), category_other: str(r.category_other, SHORT),
    instrument_method: str(r.instrument_method, SHORT),
    event_number: oneOf(r.event_number, PT_INV_EVENT_NUMBERS as any, "" as any),
    vendor: oneOf(r.vendor, PT_INV_VENDORS as any, "" as any), vendor_other: str(r.vendor_other, SHORT),
    assessment: uniq(r.assessment, assessments), samples, grid,
    cal_interval: str(r.cal_interval, SHORT), last_cal_date: day(r.last_cal_date), last_cal_ver: day(r.last_cal_ver),
    findings: str(r.findings, LONG), root_causes: uniq(r.root_causes, causes), root_cause_other: str(r.root_cause_other, SHORT),
    action: str(r.action, LONG),
    retraining_required: oneOf(r.retraining_required, ["yes", "no"] as const, "" as any) as YesNo,
    retraining_employee_id: idOrNull(r.retraining_employee_id), retraining_name: str(r.retraining_name, SHORT),
    retraining_date: day(r.retraining_date), retraining_documentation: str(r.retraining_documentation, 1000),
    patient_impact: oneOf(r.patient_impact, ["yes", "no"] as const, "" as any) as YesNo,
    patient_impact_how: str(r.patient_impact_how, LONG), patient_impact_process: str(r.patient_impact_process, LONG),
  };
}

/** Every piece of free text on the record, for the patient information check. */
export function ptInvTexts(c: PtInvContent): string[] {
  return [
    c.category_other, c.instrument_method, c.vendor_other, c.cal_interval, c.findings, c.root_cause_other, c.action,
    c.retraining_name, c.retraining_documentation, c.patient_impact_how, c.patient_impact_process,
    ...c.samples.flatMap((s) => [s.sample, s.analyte, s.reported, s.intended, s.acceptable_range, s.tech_name, s.repeat_result, s.repeat_tech_name, s.comments]),
  ].filter(Boolean);
}

/** What still has to be filled before the investigation can be signed, in the form's order. Empty when it is complete. */
export function ptInvMissing(c: PtInvContent): string[] {
  const out: string[] = [];
  if (!c.category) out.push("Event: the PT category");
  if (c.category === "other" && !c.category_other) out.push("Event: name the other category");
  if (!c.vendor) out.push("Survey vendor");
  if (c.vendor === "Other" && !c.vendor_other) out.push("Survey vendor: name the other vendor");
  if (!c.assessment.length) out.push("Result / initial assessment");
  if (!c.samples.some((s) => s.analyte)) out.push("At least one sample with its analyte");
  const unanswered = PT_INV_GRID_KEYS.filter((k) => !c.grid[k]).length;
  if (unanswered) out.push(`Investigation grid: ${unanswered} line${unanswered === 1 ? "" : "s"} not answered`);
  if (!c.findings) out.push("Investigation findings / probable cause");
  if (!c.root_causes.length) out.push("Root cause classification");
  if (c.root_causes.includes("other") && !c.root_cause_other) out.push("Root cause: explain Other");
  if (!c.action) out.push("Corrective / preventive action and effectiveness check");
  if (!c.retraining_required) out.push("Is retraining/competency required?");
  if (c.retraining_required === "yes" && !c.retraining_employee_id && !c.retraining_documentation) out.push("Retraining: the person, or where the documentation is");
  if (!c.patient_impact) out.push("Were patient results impacted?");
  if (c.patient_impact && !c.patient_impact_how) out.push("Patient impact: how this was determined");
  if (c.patient_impact === "yes" && !c.patient_impact_process) out.push("Patient impact: the notification / correction process");
  return out;
}

type PtInvResult = Pick<PtResult, "status" | "ungraded_reason" | "sdi"> & { evaluations?: ReadonlyArray<{ conclusion: string }> };

/** An ungraded result the laboratory has evaluated as acceptable (its newest evaluation; evaluations come newest first) is settled:
 *  it no longer calls for an investigation (Michael 2026-12-23: "Sometimes we compare to the referee, see it within range, then
 *  just move on"). No evaluation, or an unacceptable newest one, still does. */
export const ptUngradedSettled = (r: PtInvResult): boolean => r.status === "ungraded" && r.evaluations?.[0]?.conclusion === "pass";

/** The form's initial assessment, as the event's results read it. */
export function ptInvAssessmentOf(results: PtInvResult[]): string[] {
  const out: string[] = [];
  const open = results.filter((r) => !ptUngradedSettled(r));
  if (results.some((r) => r.status === "unacceptable")) out.push("unacceptable");
  if (open.some((r) => r.status === "ungraded" && r.ungraded_reason !== "educational")) out.push("ungraded");
  if (open.some((r) => r.status === "ungraded" && r.ungraded_reason === "educational")) out.push("educational");
  const graded = results.filter((r) => r.status === "acceptable" || r.status === "unacceptable");
  if (graded.some((r) => r.status === "unacceptable")) out.push("below_100");
  const withSdi = results.filter((r) => r.sdi != null && Number.isFinite(Number(r.sdi)));
  if (withSdi.length > 0 && withSdi.every((r) => Math.abs(Number(r.sdi)) > 2)) out.push("sdi_over_2");
  return out;
}

/** Whether an event calls for an investigation (any line of the form's initial assessment). One can always be opened by hand. */
export const ptInvCalledFor = (results: PtInvResult[]): boolean => ptInvAssessmentOf(results).length > 0;

const fmt = (v: unknown): string => (v == null || v === "" ? "" : String(v));

/** A new investigation, filled from what the event already holds: its year, vendor, assessment and the results that need looking at. */
export function ptInvPrefill(e: { event_date: string; program: string; results: PtResult[] }): PtInvContent {
  const c = emptyPtInvContent();
  c.survey_year = /^\d{4}/.test(e.event_date) ? e.event_date.slice(0, 4) : "";
  // An event code "Event 1/2/3" (an imported API event, shared/ptApiImport.ts) is the form's event number.
  const eventNo = /^event\s*([123])$/i.exec(String(e.results.find((r) => r.event_id)?.event_id ?? "").trim())?.[1];
  if (eventNo) c.event_number = eventNo;
  const vendor = String(e.program || "").trim().split(/\s+/)[0]?.toUpperCase() ?? "";
  if ((PT_INV_VENDORS as readonly string[]).includes(vendor) && vendor !== "OTHER") c.vendor = vendor;
  c.assessment = ptInvAssessmentOf(e.results);
  const needs = e.results.filter((r) => r.status === "unacceptable" || (r.status === "ungraded" && !ptUngradedSettled(r)));
  const rows = needs.length ? needs : e.results;
  c.samples = rows.slice(0, PT_INV_MAX_SAMPLES).map((r) => ({
    ...emptyPtInvSample(),
    // A provider's file carries its own words: the result as reported, and the expected answer when there is no peer mean.
    sample: r.sample ?? "", analyte: r.analyte, reported: r.result_text ?? fmt(r.your_result),
    intended: r.peer_mean != null ? fmt(r.peer_mean) : r.expected_text ?? "",
    acceptable_range: r.acceptable_low != null || r.acceptable_high != null ? `${fmt(r.acceptable_low)} - ${fmt(r.acceptable_high)}` : "",
    tech_employee_id: r.tested_by_employee_id ?? null, tech_name: r.tested_by ?? "",
    comments: r.status === "ungraded" ? `Ungraded${r.ungraded_reason ? ` (${r.ungraded_reason.replace(/_/g, " ")})` : ""}` : "",
  }));
  c.instrument_method = Array.from(new Set(rows.map((r) => r.your_method).filter(Boolean) as string[])).join(", ").slice(0, SHORT);
  return c;
}

/** Where an investigation stands: drafting, waiting on a sign-off, or locked once the medical director or designee has signed. */
export type PtInvState = "drafting" | "awaiting_administrative_director" | "awaiting_medical_director" | "locked";
export const PT_INV_STATE_LABEL: Record<PtInvState, string> = {
  drafting: "In progress",
  awaiting_administrative_director: "Waiting for the administrative director",
  awaiting_medical_director: "Waiting for the medical director or designee",
  locked: "Signed and locked",
};
export function ptInvState(signed: Partial<Record<PtInvRole, unknown>>): PtInvState {
  if (signed.medical_director) return "locked";
  if (signed.administrative_director) return "awaiting_medical_director";
  if (signed.investigator) return "awaiting_administrative_director";
  return "drafting";
}
/** The sign-off that comes next, or null when all three are on file. */
export function ptInvNextRole(signed: Partial<Record<PtInvRole, unknown>>): PtInvRole | null {
  return PT_INV_ROLES.find((r) => !signed[r]) ?? null;
}
