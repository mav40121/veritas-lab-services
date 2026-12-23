// server/studyPdf.ts
//
// One VeritaCheck study report PDF, built on the server (2026-10-16) for "Download all records" (export-all version 2).
// It runs the same steps as POST /api/generate-pdf:
//   - the study is shaped by studyRowToClient (moved here from routes.ts; the study routes use it too)
//   - its results come from client/src/lib/studyResults.ts, the same function the results page uses
//   - the lab name, CLIA number, accreditation standards and license band come from the lab
//   - VeritaMap-linked instruments are resolved by resolveInstrumentDisplay (shared with the route)
// So a PDF in the export shows exactly what the director sees on screen. Unlike the route, it never sets the lab's
// reporting locks: exporting records is not printing a report.

import { generatePDFBuffer } from "./pdfReport";
import { computeStudyResults, notEvaluableReason } from "../client/src/lib/studyResults";
import { labLocalDate } from "./dateLocal";
import { ownMapInstrument } from "./verificationLinks";
import { attachCriterionOverrideForPdf } from "./labAcceptanceCriteria";
import { attachDeviationsForPdf } from "./studyProtocolDeviations";
import { attachChangeHistoryForPdf } from "./studyChangeHistory";
import { attachLabRulesForPdf } from "./labAcceptanceRules";

export function studyRowToClient(row: any): any {
  if (!row) return row;
  return {
    id: row.id,
    userId: row.user_id,
    createdByUserId: row.created_by_user_id,
    testName: row.test_name,
    instrument: row.instrument,
    analyst: row.analyst,
    date: row.date,
    studyType: row.study_type,
    cliaAllowableError: row.clia_allowable_error,
    dataPoints: row.data_points,
    instruments: row.instruments,
    status: row.status,
    teaIsPercentage: row.tea_is_percentage,
    teaUnit: row.tea_unit,
    cliaAbsoluteFloor: row.clia_absolute_floor,
    cliaAbsoluteUnit: row.clia_absolute_unit,
    // Frozen at write time. NULL on legacy rows = render the old
    // value-only TEa line (no parenthetical).
    cliaPresetLabel: row.clia_preset_label,
    // Director's explicit Coverage attribution (Phase 1/2 allocation work).
    coverageAnalyte: row.coverage_analyte,
    instrumentMeta: row.instrument_meta,
    // Phase 1 simple-precision parity fields (added 2026-05-20). Mapped
    // from snake_case DB columns to camelCase so the client + PDF
    // builder see them on lab-scoped GETs (which use raw SQL rather
    // than drizzle's auto-mapped Study type).
    vendorSd: row.vendor_sd,
    vendorSdConcentration: row.vendor_sd_concentration,
    targetMean: row.target_mean,
    targetCv: row.target_cv,
    // EE Day 2 QC traceability fields (2026-05-20).
    controlLot: row.control_lot,
    reagentLot: row.reagent_lot,
    comment: row.comment,
    resultUnits: row.result_units,
    material: row.material,
    runDetails: row.run_details,
    regressionModel: row.regression_model, // B14e: NULL = saved before the choice existed (Deming)
    // 2026-06-09 (Michael L feedback): optional per-study AMR.
    // Blank values disable the coverage analysis; renderer
    // short-circuits via shouldRenderAmrCoverage.
    amrLow: row.amr_low,
    amrHigh: row.amr_high,
    amrUnits: row.amr_units,
    censoringPolicy: row.censoring_policy,
    lifecycle_state: row.lifecycle_state,
    // 2026-07-31 (San Carlos): the sign-off identity fields were added to the
    // studies table + written by the finalize handler, but never mapped here,
    // so every lab-scoped GET dropped them. Result: the study page rendered
    // "Signed Off by [blank] on [blank]" and the PDF director-review block had
    // no signer to print, even though the DB held finalized_signature.
    finalized_at: row.finalized_at,
    finalized_by_user_id: row.finalized_by_user_id,
    finalized_signature: row.finalized_signature,
    // B4 (2026-11-27; server/verificationSignatures.ts): how the signature was recorded, and what it chose. Empty on a study
    // signed before name-and-password signing, so the PDF says it was typed.
    finalized_decision: row.finalized_decision,
    finalized_accept_reason: row.finalized_accept_reason, // M5: the reason a FAIL was signed Accepted
    signed_with: row.signed_with,
    signed_with_provider: row.signed_with_provider,
    finalized_capacity: row.finalized_capacity,
    finalized_capacity_label: row.finalized_capacity_label,
    finalized_title: row.finalized_title,
    amends_study_id: row.amends_study_id,
    archived_at: row.archived_at,
    archived_by_user_id: row.archived_by_user_id,
    archive_reason: row.archive_reason,
    verdict_override_justification: row.verdict_override_justification,
    verdict_override_at: row.verdict_override_at,
    verdict_override_by_user_id: row.verdict_override_by_user_id,
    verdict_before_override: row.verdict_before_override,
    // B14a: under a locked list of the lab's acceptance criteria, the analyte the criterion was checked against, and a value the
    // lab's owner or an admin chose instead, with the reason (server/labAcceptanceCriteria.ts). Empty on every other study.
    lab_criterion_analyte: row.lab_criterion_analyte ?? null,
    lab_criterion_used: row.lab_criterion_used ?? null,
    criterion_override_reason: row.criterion_override_reason ?? null,
    criterion_override_at: row.criterion_override_at ?? null,
    criterion_override_by_name: row.criterion_override_by_name ?? null,
    criterion_override_lab_value: row.criterion_override_lab_value ?? null,
    // B26: the laboratory acceptance rules in force when the study was saved, with any set aside (server/labAcceptanceRules.ts).
    // NULL on every study saved without one, which reads exactly as before.
    labRules: row.lab_rules_json ?? null,
    // Sign-off group membership. Needed by the My Studies list so a study
    // already assigned to a VeritaCheck sign-off group shows its group at a
    // glance (was previously dropped here, so the client's "In group" cue
    // never rendered even after a study was added).
    signoff_group_id: row.signoff_group_id,
    // B14c: each file imported into the study (shared/studyFileImport.ts); the PDF prints them.
    fileImports: row.file_imports,
    createdAt: row.created_at,
    lab_id: row.lab_id,
  };
}

/** Analyzers as the laboratory's own VeritaMap names them now; one that isn't there prints as it was saved with the study (server/verificationLinks.ts). */
export function resolveInstrumentDisplay(sqlite: any, instrumentMeta: any, of: { lab_id?: unknown; user_id?: unknown }): Record<string, { model: string; nickname: string | null; serial_number: string | null }> | null {
  try {
    const meta = typeof instrumentMeta === "string" ? JSON.parse(instrumentMeta) : instrumentMeta;
    const resolved: Record<string, { model: string; nickname: string | null; serial_number: string | null }> = {};
    for (const [idx, entry] of Object.entries(meta || {}) as [string, any][]) {
      if (entry?.instrument_id) {
        const row = ownMapInstrument(sqlite, of, entry.instrument_id);
        if (row) {
          resolved[idx] = { model: row.instrument_name, nickname: row.nickname || null, serial_number: row.serial_number || null };
        } else {
          resolved[idx] = { model: entry.model, nickname: entry.nickname, serial_number: entry.serial_number };
        }
      }
    }
    return resolved;
  } catch {
    return null;
  }
}

const TYPE_LABEL: Record<string, string> = { cal_ver: "CalVer", cal_ver_correlation: "CalVerCorrelation", precision: "Precision", method_comparison: "MethodComp", lot_to_lot: "LotToLot", pt_coag: "PTCoag", qc_range: "QCRange", multi_analyte_coag: "MultiAnalyteCoag", ref_interval: "RefInterval", sensitivity: "Sensitivity", carryover: "Carryover", accuracy_bias: "AccuracyBias", linearity: "Linearity", reportable_range: "ReportableRange", manual_diff: "ManualDiff", heparin_range: "HeparinRange" };

export function studyPdfFilename(study: { studyType: string; testName: string; date: string }): string {
  return `VeritaCheck_${TYPE_LABEL[study.studyType] || "Study"}_${String(study.testName || "Study").replace(/\s+/g, "_")}_${study.date}.pdf`;
}

// lab: the labs row; owner: the lab owner's users row (for the license band).
export async function buildStudyPdf(sqlite: any, row: any, lab: any, owner: any): Promise<{ buffer: Buffer; filename: string }> {
  const study = studyRowToClient(row);
  const results = computeStudyResults(study);
  // BUG-085: a study whose listed analyzers have no values in its data has no verdict; the records export lists it as
  // not included with this reason instead of printing a FAIL.
  const notEvaluable = notEvaluableReason(results);
  if (notEvaluable) throw new Error(notEvaluable);
  if (lab?.lab_name) study._labName = lab.lab_name;
  attachCriterionOverrideForPdf(sqlite, study, row?.lab_id ?? null);
  attachDeviationsForPdf(sqlite, study, row?.lab_id ?? null);
  attachChangeHistoryForPdf(sqlite, study, row?.lab_id ?? null); // B14d part 3
  attachLabRulesForPdf(sqlite, study, row?.lab_id ?? null, results); // B26
  if (study.instrumentMeta) {
    const resolved = resolveInstrumentDisplay(sqlite, study.instrumentMeta, row);
    if (resolved) study._instrumentDisplay = resolved;
  }
  const standards: string[] = [];
  if (lab?.accreditation_cap) standards.push("CAP");
  if (lab?.accreditation_tjc) standards.push("TJC");
  if (lab?.accreditation_cola) standards.push("COLA");
  if (lab?.accreditation_aabb) standards.push("AABB");
  const licenseCtx = owner?.email
    ? { licensee: lab?.lab_name || owner.name || owner.email, email: owner.email, plan: owner.plan, issueDate: labLocalDate(new Date().toISOString()), isDemo: !!lab?.is_demo }
    : null;
  const buffer = await generatePDFBuffer(study, results, lab?.clia_number || undefined, (standards.length ? standards : undefined) as any, licenseCtx);
  return { buffer, filename: studyPdfFilename(study) };
}
