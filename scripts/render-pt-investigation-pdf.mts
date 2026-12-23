// scripts/render-pt-investigation-pdf.mts
//
// Artifact receipt for the PT investigation printout (Q116, server/ptInvestigationPdf.ts): renders the real PDF builder for two
// made-up investigations so the page can be compared with Lifepoint Health's paper form "LPNT PT Investigation 1.1":
//   A. in progress: prefilled from an event, one sample, the grid partly answered, no signatures (blank rows and lines show)
//   B. complete and locked: seven samples (more than the form's five), every grid line answered, the calibration fields, retraining
//      Yes with its documentation, patient impact No, and all three sign-offs (one with a hospital sign-in)
// and a lab with no CLIA on file for A, to show the header's "Not on file" wording. Writes PTINV_A_in_progress.pdf and
// PTINV_B_signed.pdf to OUT. Made-up values only.
// Run: OUT=<dir> DB_PATH=<scratch db> JWT_SECRET=test-jwt-secret ADMIN_SECRET=test-admin-secret STRIPE_SECRET_KEY=sk_test_dummy STRIPE_WEBHOOK_SECRET=whsec_dummy npx tsx scripts/render-pt-investigation-pdf.mts
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);
const { generatePtInvestigationPDF } = await import("../server/ptInvestigationPdf");
const { PT_INV_GRID_KEYS, cleanPtInvContent, emptyPtInvSample } = await import("../shared/ptInvestigation");

const OUT = process.env.OUT || ".";
fs.mkdirSync(OUT, { recursive: true });

const a = cleanPtInvContent({
  survey_year: "2026", category: "chem_core", event_number: "2", vendor: "CAP", instrument_method: "Chemix 900, hexokinase",
  assessment: ["unacceptable", "below_100"],
  samples: [{ ...emptyPtInvSample(), sample: "CHM-03", analyte: "Glucose", reported: "130", intended: "100", acceptable_range: "90 - 110", tech_name: "Tess Tester" }],
  grid: Object.fromEntries(PT_INV_GRID_KEYS.slice(0, 6).map((k, i) => [k, i === 0 ? "yes" : "no"])),
});
const b = cleanPtInvContent({
  survey_year: "2026", category: "hem", event_number: "1", vendor: "API", instrument_method: "Hemix 40, impedance and flow",
  assessment: ["unacceptable", "below_100", "sdi_over_2"],
  samples: [
    ["HE-01", "WBC", "12.9", "9.8", "8.6 - 11.0", "Tess Tester", "9.9", "yes", "Mo Member", "Repeat after recalibration"],
    ["HE-02", "WBC", "4.9", "3.7", "3.2 - 4.2", "Tess Tester", "3.8", "yes", "Mo Member", ""],
    ["HE-03", "RBC", "4.61", "4.55", "4.33 - 4.77", "Tess Tester", "", "", "", "Acceptable as reported"],
    ["HE-04", "Hemoglobin", "13.8", "13.6", "12.9 - 14.3", "Tess Tester", "", "", "", ""],
    ["HE-05", "Platelets", "238", "231", "196 - 266", "Tess Tester", "", "", "", ""],
    ["HE-06", "MCV", "88.2", "88.0", "84.5 - 91.5", "Tess Tester", "", "", "", ""],
    ["HE-07", "WBC", "21.4", "16.2", "14.3 - 18.1", "Tess Tester", "16.4", "yes", "Mo Member", "Same shift as HE-01"],
  ].map(([sample, analyte, reported, intended, acceptable_range, tech_name, repeat_result, repeat_acceptable, repeat_tech_name, comments]) => ({ ...emptyPtInvSample(), sample, analyte, reported, intended, acceptable_range, tech_name, repeat_result, repeat_acceptable, repeat_tech_name, comments })),
  grid: Object.fromEntries(PT_INV_GRID_KEYS.map((k) => [k, k === "acceptable_condition" || k === "calibration" || k === "qc_trend" ? "yes" : k === "manufacturer" || k === "prior_interpretation" ? "na" : "no"])),
  cal_interval: "6 months", last_cal_date: "2026-02-20", last_cal_ver: "2026-01-15",
  findings: "WBC read high on three of five samples. QC showed an upward shift on the WBC level 3 control beginning two days before testing. Calibration on 2026-02-20 used a calibrator lot near the end of its open stability.",
  root_causes: ["analytic"],
  action: "Recalibrated WBC with a new calibrator lot; repeats on HE-01, HE-02 and HE-07 within range. QC reviewed for the period: no other analyte shifted. Effectiveness check: next two events and 30 days of QC reviewed by the supervisor.",
  retraining_required: "yes", retraining_name: "Tess Tester", retraining_date: "2026-03-20", retraining_documentation: "Calibrator open-stability training, personnel file",
  patient_impact: "no", patient_impact_how: "Patient WBC results for the two days before recalibration were compared with the delta check report; none moved a result across a decision point.",
});
const signed = (name: string, at: string, method = "password", provider: string | null = null) => ({ typed_name: name, signed_at: at, signed_day: at.slice(0, 10), signed_with: method, signed_with_provider: provider });

const files: Array<[string, any, any]> = [
  ["PTINV_A_in_progress.pdf", { content: a, state: "drafting", event_label: "2026-B", program_label: "CAP Chemistry Core 2026", signatures: [{ role: "investigator", signature: null }, { role: "administrative_director", signature: null }, { role: "medical_director", signature: null }] }, { labName: "Practice Lab (made-up results)", clia: null }],
  ["PTINV_B_signed.pdf", { content: b, state: "locked", event_label: "2026-A", program_label: "API Hematology Basic 2026", signatures: [
    { role: "investigator", signature: signed("Ina Investigator", "2026-03-21T14:05:00Z") },
    { role: "administrative_director", signature: signed("Addie Admin", "2026-03-22T15:30:00Z") },
    { role: "medical_director", signature: signed("Dr Mara Director", "2026-03-24T13:10:00Z", "sso", "Made-up Health") },
  ] }, { labName: "Sample Regional Medical Center", clia: "22D0999999" }],
];
for (const [name, v, lab] of files) {
  const pdf = await generatePtInvestigationPDF(v, lab);
  fs.writeFileSync(path.join(OUT, name), pdf);
  console.log(`wrote ${name} (${pdf.length} bytes)`);
}
process.exit(0);
