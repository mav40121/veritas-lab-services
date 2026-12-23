// server/exportAllTables.ts
//
// Which database rows belong to one lab, for "Download all of this lab's records" (server/exportAll.ts).
// EVERY table in the database is listed here, either with how its rows are scoped to a lab or with the
// reason it is left out. tests/integration/export-all.test.ts fails when a table exists that is not listed,
// so a new table cannot silently drop out of the export.
//
// Scopes:
//   lab         lab_id = the lab (labs.id)
//   labOrOwner  lab_id = the lab, plus rows saved before multi-lab support (lab_id NULL) under the owner's
//               account (ownerColumn = the owner's user id)
//   owner       ownerColumn = the owner's user id (account-level data with no lab_id)
//   staffLab    lab_id = the lab's VeritaStaff lab (staff_labs.id, NOT labs.id; resolved the same way
//               the app does, see staffLabByLabId in routes.ts)
//   child       column IN (ids of the parent table's rows for this lab)
//   sql         a hand-written WHERE clause (@labId, @ownerUserId, @staffLabId)
//   exclude     not exported, with the reason
// Checked against production (10/16): only staff_employees, staff_roles, staff_lab_specialties and
// staff_competency_schedules carry a staff_labs id in lab_id; every other lab_id is labs.id.

export type ExportScope =
  | { kind: "lab" }
  | { kind: "labOrOwner"; ownerColumn: string }
  | { kind: "owner"; ownerColumn: string }
  | { kind: "staffLab" }
  | { kind: "child"; column: string; parent: string }
  | { kind: "sql"; where: string; columns?: string[] }
  | { kind: "exclude"; reason: string };

export interface ExportTable {
  module: string;
  scope: ExportScope;
}

const lab = (module: string): ExportTable => ({ module, scope: { kind: "lab" } });
const labOrOwner = (module: string, ownerColumn = "user_id"): ExportTable => ({ module, scope: { kind: "labOrOwner", ownerColumn } });
const owner = (module: string, ownerColumn: string): ExportTable => ({ module, scope: { kind: "owner", ownerColumn } });
const staffLab = (module: string): ExportTable => ({ module, scope: { kind: "staffLab" } });
const child = (module: string, column: string, parent: string): ExportTable => ({ module, scope: { kind: "child", column, parent } });
const exclude = (reason: string): ExportTable => ({ module: "", scope: { kind: "exclude", reason } });

const SIGN_IN = "Sign-in secrets and sessions; never exported.";
const VLS_BUSINESS = "Veritas Lab Services business records, not the lab's records.";
const REFERENCE = "Reference data that is the same for every lab.";
const ORG = "Organization-level (system accounts); belongs to the organization, not one lab.";

// A row whose parent column can be empty must not be scoped as a child: the empty ones would belong to nobody and drop out
// (BUG-184: every quiz taken on a staff login, and every scan of an unknown barcode). tests/integration/export-all.test.ts
// (1b) fails on a child table whose column can be empty.
// A quiz attempt is the lab's when its competency record is, or by the Quiz Scores page's rule (server/quizScores.ts): its
// assignment's lab, else the competency employee's, else the quiz's; with none of those, the quiz owner's.
const QUIZ_RESULT_LAB = `COALESCE(
  (SELECT qa.lab_id FROM competency_quiz_assignments qa WHERE qa.completed_result_id = competency_quiz_results.id),
  (SELECT ce.lab_id FROM competency_employees ce WHERE ce.id = competency_quiz_results.employee_id),
  (SELECT q.lab_id FROM competency_quizzes q WHERE q.id = competency_quiz_results.quiz_id))`;
const QUIZ_RESULTS_WHERE = `${QUIZ_RESULT_LAB} = @labId
  OR (${QUIZ_RESULT_LAB} IS NULL AND quiz_id IN (SELECT id FROM competency_quizzes WHERE user_id = @ownerUserId))
  OR assessment_id IN (SELECT a.id FROM competency_assessments a JOIN competency_programs p ON p.id = a.program_id
    WHERE p.lab_id = @labId OR (p.lab_id IS NULL AND p.user_id = @ownerUserId))`;
// A scan of an unknown barcode has no item and no lab; it goes with the owner's account, as rows from before multi-lab do.
const SCAN_EVENTS_WHERE = `inventory_item_id IN (SELECT id FROM inventory_items WHERE lab_id = @labId OR (lab_id IS NULL AND account_id = @ownerUserId))
  OR (inventory_item_id IS NULL AND account_id = @ownerUserId)`;

export const EXPORT_TABLES: Record<string, ExportTable> = {
  // Lab and members
  labs: { module: "Lab and members", scope: { kind: "sql", where: "id = @labId" } },
  users: { module: "Lab and members", scope: { kind: "sql", where: "id IN (SELECT user_id FROM lab_members WHERE lab_id = @labId)", columns: ["id", "name", "email"] } },
  lab_members: lab("Lab and members"),
  user_seats: lab("Lab and members"),
  lab_onboarding_checks: lab("Lab and members"),
  lab_audit_log: lab("Audit trail"),
  audit_log: owner("Audit trail", "owner_user_id"),
  vls_support_activity: lab("Audit trail"),

  // VeritaCheck
  studies: labOrOwner("VeritaCheck"),
  study_signoff_groups: lab("VeritaCheck"),
  study_notes: lab("VeritaCheck"),
  veritacheck_import_mappings: lab("VeritaCheck"), // a lab's last column mapping per import kind (server/studyFileImport.ts)
  veritacheck_outside_records: lab("VeritaCheck"), // studies performed outside VeritaCheck, recorded on Coverage (Q16)
  // B14a: the laboratory's acceptance criteria and every change to them, lock included (server/labAcceptanceCriteria.ts).
  lab_acceptance_criteria: lab("VeritaCheck"),
  lab_acceptance_criteria_history: lab("VeritaCheck"),
  // B26: the laboratory's acceptance rules on calculated statistics, removed ones included (server/labAcceptanceRules.ts).
  lab_acceptance_rules: lab("VeritaCheck"),
  // B14a part 3: protocol deviations recorded on a study (server/studyProtocolDeviations.ts); lab_id is never empty.
  study_protocol_deviations: lab("VeritaCheck"),
  veritacheck_verifications: labOrOwner("VeritaCheck"),
  veritacheck_verification_analytes: child("VeritaCheck", "verification_id", "veritacheck_verifications"),
  veritacheck_verification_instruments: child("VeritaCheck", "verification_id", "veritacheck_verifications"),
  veritacheck_verification_studies: child("VeritaCheck", "verification_id", "veritacheck_verifications"),
  // B4: a package's plan versions and its signatures (verification_id is NOT NULL on both, so child is safe).
  veritacheck_verification_plans: child("VeritaCheck", "verification_id", "veritacheck_verifications"),
  veritacheck_verification_signatures: child("VeritaCheck", "verification_id", "veritacheck_verifications"),
  cumsum_trackers: labOrOwner("VeritaCheck"),
  cumsum_entries: child("VeritaCheck", "tracker_id", "cumsum_trackers"),

  // VeritaMap
  veritamap_maps: labOrOwner("VeritaMap"),
  veritamap_instruments: child("VeritaMap", "map_id", "veritamap_maps"),
  veritamap_tests: child("VeritaMap", "map_id", "veritamap_maps"),
  veritamap_instrument_tests: child("VeritaMap", "map_id", "veritamap_maps"),
  veritamap_analyte_values: child("VeritaMap", "map_id", "veritamap_maps"),
  veritamap_amr_values: child("VeritaMap", "map_id", "veritamap_maps"),
  veritamap_test_correlations: child("VeritaMap", "test_a_id", "veritamap_tests"),
  veritamap_instrument_requests: lab("VeritaMap"),

  // VeritaScan (and its document library)
  veritascan_scans: labOrOwner("VeritaScan"),
  veritascan_items: child("VeritaScan", "scan_id", "veritascan_scans"),
  veritascan_custom_items: lab("VeritaScan"),
  veritascan_custom_item_status: child("VeritaScan", "scan_id", "veritascan_scans"),
  lab_documents: lab("VeritaScan"),
  lab_document_cross_links: lab("VeritaScan"),
  lab_document_type_defaults: lab("VeritaScan"),
  document_checklist_links: child("VeritaScan", "document_id", "lab_documents"),
  veritascan_item_policy_links: lab("VeritaScan"), // VeritaDC documents linked to checklist items (server/inspectionLinks.ts)
  veritascan_item_files: lab("VeritaScan"), // files attached to checklist items, bytes in the row (server/veritascanItemFiles.ts)
  veritascan_item_change_reviews: lab("VeritaScan"), // the lab's reviewed marks on our changes to checklist items (server/veritascanItemChanges.ts)
  lab_shared_files: lab("Shared files"), // a leadership location's shared files, bytes in the row (server/leadershipLocation.ts)

  // VeritaComp
  competency_programs: labOrOwner("VeritaComp"),
  competency_assessments: child("VeritaComp", "program_id", "competency_programs"),
  competency_assessment_items: child("VeritaComp", "assessment_id", "competency_assessments"),
  competency_checklist_items: child("VeritaComp", "program_id", "competency_programs"),
  competency_checklist_images: lab("VeritaComp"),
  competency_element_documents: child("VeritaComp", "assessment_id", "competency_assessments"),
  competency_method_groups: child("VeritaComp", "program_id", "competency_programs"),
  competency_program_not_applicable: child("VeritaComp", "program_id", "competency_programs"),
  competency_quiz_results: { module: "VeritaComp", scope: { kind: "sql", where: QUIZ_RESULTS_WHERE } },
  competency_employees: labOrOwner("VeritaComp"),
  competency_quizzes: labOrOwner("VeritaComp"),
  competency_quiz_assignments: lab("VeritaComp"),
  competency_reminder_config: lab("VeritaComp"),
  competency_reminder_log: lab("VeritaComp"),
  competency_method_signoffs: lab("VeritaComp"),
  competency_observation_signatures: lab("VeritaComp"),
  competency_assessor_assignments: lab("VeritaComp"),
  competency_method_history: lab("VeritaComp"),
  competency_method_documents: lab("VeritaComp"), // the VeritaDC documents behind each method's competency (server/competencyMethodDocuments.ts)
  // B16a (server/competencyTraining.ts): each method's training checklist, every version and its items, and each person's training on it.
  competency_training_checklist_versions: lab("VeritaComp"),
  competency_training_checklist_items: lab("VeritaComp"),
  competency_trainings: lab("VeritaComp"),
  competency_training_item_marks: lab("VeritaComp"),
  competency_instrument_groups: lab("VeritaComp"),
  competency_instrument_group_members: lab("VeritaComp"),
  competency_group_dismissals: lab("VeritaComp"),
  director_delegations: lab("VeritaComp"),
  director_delegation_paper_scans: lab("VeritaComp"), // the scan of a letter the director signed on paper, bytes in the row (server/delegationPaperSignature.ts)

  // VeritaStaff
  staff_labs: { module: "VeritaStaff", scope: { kind: "sql", where: "id = @staffLabId" } },
  staff_employees: staffLab("VeritaStaff"),
  staff_roles: staffLab("VeritaStaff"),
  staff_lab_specialties: staffLab("VeritaStaff"),
  staff_competency_schedules: staffLab("VeritaStaff"),
  staff_employee_documents: child("VeritaStaff", "employee_id", "staff_employees"),
  staff_employee_instruments: child("VeritaStaff", "employee_id", "staff_employees"),
  staff_duty_change_events: lab("VeritaStaff"),
  staff_position_descriptions: lab("VeritaStaff"),
  staff_portal_competency_signoffs: lab("VeritaStaff"),
  staff_portal_policy_signatures: lab("VeritaStaff"),
  staff_roster_prompt_hidden: lab("VeritaStaff"),
  veritaceu_requirement_profiles: lab("VeritaStaff"),
  // B16b outside training (server/outsideTraining.ts): certificate files with their bytes, file imports (never the file) and the mapping.
  outside_training_files: lab("VeritaStaff"),
  outside_training_imports: lab("VeritaStaff"),
  outside_training_import_mappings: lab("VeritaStaff"),
  // NYS CLEP PR 3: a NYS lab's certificates of qualification (server/nysCq.ts); lab_id is labs.id.
  nys_cq_certificates: lab("VeritaStaff"),
  // NYS CLEP PR 4: what a NYS lab entered for New York's Facility Personnel Form (server/nysFpf.ts); lab_id is labs.id.
  staff_nys_fpf: lab("VeritaStaff"),

  // VeritaPolicy
  policy_manuals: lab("VeritaDC"),
  policy_documents: lab("VeritaDC"),
  policy_doc_type_settings: lab("VeritaDC"),
  policy_versions: child("VeritaDC", "document_id", "policy_documents"),
  policy_attestations: child("VeritaDC", "document_id", "policy_documents"),
  policy_signoffs: child("VeritaDC", "document_id", "policy_documents"),
  policy_review_reminders: child("VeritaDC", "document_id", "policy_documents"),
  policy_carried_records: lab("VeritaDC"),
  policy_prior_signatures: lab("VeritaDC"), // read-and-sign history carried over from the prior system (server/veritadcHistoryLoad.ts)
  policy_approval_workflows: lab("VeritaDC"),
  policy_approval_steps: child("VeritaDC", "workflow_id", "policy_approval_workflows"),
  policy_approval_delegations: lab("VeritaDC"),
  policy_audit_log: lab("VeritaDC"),
  policy_document_links: lab("VeritaDC"),
  policy_document_notes: lab("VeritaDC"),
  policy_email_templates: lab("VeritaDC"),
  policy_manual_approvers: lab("VeritaDC"),
  policy_read_sign_assignments: lab("VeritaDC"), // who each document or manual goes to for read-and-sign (server/policyReadSign.ts)
  policy_quiz_questions: lab("VeritaDC"),
  policy_surveyor_links: lab("VeritaDC"),
  policy_share_links: lab("VeritaDC"), // one document's share link (server/policyShareLinks.ts)
  policy_change_requests: lab("VeritaDC"), // B31: change requests on the lab's documents and the version that closed each (server/policyChangeRequests.ts)
  policy_approval_notices: lab("VeritaDC"), // who was emailed that an approval step is theirs (server/policyNotices.ts)
  policy_sign_notices: lab("VeritaDC"), // the weekly read-and-sign emails (server/policyNotices.ts)
  // System documents (server/policySharedDocuments.ts): lab_id is the receiving laboratory in all three.
  policy_shared_copies: lab("VeritaDC"), // which of the lab's documents came from a system document, and how it follows it
  policy_shared_versions: lab("VeritaDC"), // which of the document's versions came from which system version
  policy_addenda: lab("VeritaDC"), // the lab's own addenda to a system document (each one is a document of the lab)
  veritapolicy_lab_policies: labOrOwner("VeritaDC"),
  veritapolicy_master_status: labOrOwner("VeritaDC"),
  veritapolicy_requirement_status: labOrOwner("VeritaDC"),
  veritapolicy_settings: labOrOwner("VeritaDC"),
  veritapolicy_custom_entries: lab("VeritaDC"),
  veritapolicy_house_numbers: lab("VeritaDC"),
  veritapolicy_lab_artifacts: lab("VeritaDC"),

  // VeritaQC (and IQCP)
  qc_control_lots: lab("VeritaQC"),
  qc_results: lab("VeritaQC"),
  qc_result_notes: lab("VeritaQC"),
  qc_rule_violations: child("VeritaQC", "qc_result_id", "qc_results"),
  qc_corrective_actions: lab("VeritaQC"),
  qc_period_reviews: lab("VeritaQC"),
  qc_rule_settings: lab("VeritaQC"),
  qc_rule_versions: lab("VeritaQC"), // every set of QC rules the lab or an analyte has had, who changed it and why (server/qcRuleSets.ts)
  qc_rule_lock_events: lab("VeritaQC"), // the lock on the lab's QC rules, on and off, signed
  veritaqc_import_mappings: lab("VeritaQC"),
  qc_file_imports: lab("VeritaQC"), // runs read from a file: the file's name, hash and row numbers, never the file (server/qcFileImport.ts)
  qc_import_mappings: lab("VeritaQC"),
  qc_import_names: lab("VeritaQC"),
  // Runs received through the API (B27, server/apiQcResults.ts): each submission with the key's name (never the key or its hash),
  // and each result as sent with what became of it.
  qc_api_submissions: lab("VeritaQC"),
  qc_api_results: lab("VeritaQC"),
  qc_allowable_errors: lab("VeritaQC"), // the sigma metric's inputs (server/qcSigma.ts)
  qc_peer_means: lab("VeritaQC"),
  iqcp_plans: lab("VeritaQC"),
  iqcp_qa_items: child("VeritaQC", "plan_id", "iqcp_plans"),
  iqcp_qcp_items: child("VeritaQC", "plan_id", "iqcp_plans"),
  iqcp_risk_items: child("VeritaQC", "plan_id", "iqcp_plans"),

  // VeritaPT
  pt_enrollments: labOrOwner("VeritaPT"),
  pt_enrollments_v2: labOrOwner("VeritaPT"),
  pt_events: labOrOwner("VeritaPT"),
  pt_corrective_actions: labOrOwner("VeritaPT"),
  pt_event_documents: lab("VeritaPT"), // the program's report attached to an event (server/ptDocuments.ts)
  pt_event_reviews: lab("VeritaPT"), // the laboratory's review of a whole event (server/ptReviews.ts)
  pt_event_evaluations: lab("VeritaPT"), // the laboratory's own evaluation of an ungraded result (server/ptEvaluations.ts)
  pt_investigations: lab("VeritaPT"), // a PT investigation and corrective action record (server/ptInvestigations.ts)
  pt_investigation_signatures: lab("VeritaPT"), // its sign-offs, revoked ones kept
  pt_reminder_config: lab("VeritaPT"),
  pt_reminder_log: lab("VeritaPT"),
  aa_records: labOrOwner("VeritaPT"),

  // VeritaLab
  lab_certificates: labOrOwner("VeritaLab"),
  lab_certificate_documents: child("VeritaLab", "certificate_id", "lab_certificates"),
  lab_certificate_reminders: child("VeritaLab", "certificate_id", "lab_certificates"),
  cms116_drafts: lab("VeritaLab"),
  lab_director_history: lab("VeritaLab"),
  lab_site_contacts: lab("VeritaLab"),
  lab_test_menu_changes: lab("VeritaLab"),
  clia_fee_payments: lab("VeritaLab"),

  // VeritaTrack
  veritatrack_tasks: labOrOwner("VeritaTrack"),
  veritatrack_signoffs: lab("VeritaTrack"),
  veritatrack_audit: lab("VeritaTrack"),
  veritatrack_reminder_config: lab("VeritaTrack"),
  veritatrack_reminder_log: lab("VeritaTrack"),
  veritatrack_categories: lab("VeritaTrack"), // #110: the lab's own task categories
  lab_groups: lab("VeritaTrack"), // the lab's named groups of people (server/labGroups.ts)
  lab_group_members: lab("VeritaTrack"),

  // VeritaResponse
  findings: labOrOwner("VeritaResponse"),
  finding_attachments: child("VeritaResponse", "finding_id", "findings"),
  finding_extension_requests: child("VeritaResponse", "finding_id", "findings"),
  finding_history: child("VeritaResponse", "finding_id", "findings"),
  finding_reminder_log: child("VeritaResponse", "finding_id", "findings"),
  finding_effectiveness_checks: lab("VeritaResponse"),
  finding_policy_links: lab("VeritaResponse"), // VeritaDC documents linked to findings (server/inspectionLinks.ts)

  // VeritaMaintain (equipment and temperature logs)
  lab_equipment: lab("VeritaMaintain"),
  equipment_maintenance_events: lab("VeritaMaintain"),
  equipment_reminder_config: lab("VeritaMaintain"),
  equipment_reminder_log: lab("VeritaMaintain"),
  equipment_files: lab("VeritaMaintain"), // service reports, certificates and checklists, bytes in the row (server/equipment.ts)
  equipment_downtime: lab("VeritaMaintain"),
  maintain_settings: lab("VeritaMaintain"),
  // B28 (server/vendorPmSigning.ts): a vendor's signing links (who, when, state; the token's hash is a sign-in secret and never
  // exported, DROPPED_COLUMN token_hash) and the vendor's signatures with the lab's acceptance.
  equipment_vendor_sign_links: lab("VeritaMaintain"),
  equipment_vendor_signatures: lab("VeritaMaintain"),
  equipment_schedules: lab("VeritaMaintain"), // schedules, their checklists by version, and each completion (server/equipmentSchedules.ts)
  equipment_checklist_versions: lab("VeritaMaintain"),
  equipment_checklist_steps: lab("VeritaMaintain"),
  equipment_schedule_completions: lab("VeritaMaintain"),
  equipment_checklist_results: lab("VeritaMaintain"),
  temp_log_units: lab("VeritaMaintain"),
  temp_log_readings: lab("VeritaMaintain"),
  maintain_record_reviews: lab("VeritaMaintain"),
  maintain_review_sends: lab("VeritaMaintain"), // B29: each time a month's review summary went out for sign-off (counts, no addresses)
  stain_log_rows: lab("VeritaMaintain"),
  stain_log_entries: lab("VeritaMaintain"),
  stain_manual_entries: lab("VeritaMaintain"),

  // VeritaStock
  inventory_items: labOrOwner("VeritaStock", "account_id"),
  inventory_lots: labOrOwner("VeritaStock", "account_id"),
  inventory_consumption_events: labOrOwner("VeritaStock", "account_id"),
  inventory_count_events: labOrOwner("VeritaStock", "account_id"),
  inventory_receipts: labOrOwner("VeritaStock", "account_id"),
  inventory_waste_events: lab("VeritaStock"),
  inventory_monthly_snapshots: lab("VeritaStock"),
  inventory_lot_use: lab("VeritaStock"),
  inventory_transfers: { module: "VeritaStock", scope: { kind: "sql", where: "from_lab_id = @labId OR to_lab_id = @labId" } },
  scan_events: { module: "VeritaStock", scope: { kind: "sql", where: SCAN_EVENTS_WHERE } },
  stock_vendors: lab("VeritaStock"),
  stock_vendor_contacts: lab("VeritaStock"),
  stock_recalls: lab("VeritaStock"),
  stock_recall_documents: lab("VeritaStock"),
  stock_recall_events: lab("VeritaStock"),
  stock_recall_recipients: lab("VeritaStock"),
  tissue_catalog: lab("VeritaStock"),
  tissue_units: lab("VeritaStock"),
  tissue_unit_events: lab("VeritaStock"),
  intacct_export_config: lab("VeritaStock"),

  // VeritaBench, VeritaOps, VeritaQA, VeritaShift
  productivity_months: labOrOwner("VeritaBench", "account_id"),
  productivity_forecasts: labOrOwner("VeritaBench", "account_id"),
  staffing_studies: labOrOwner("VeritaBench", "account_id"),
  staffing_hourly_data: child("VeritaBench", "study_id", "staffing_studies"),
  staffing_grid_lines: labOrOwner("VeritaBench", "account_id"),
  veritaops_test_cost_studies: labOrOwner("VeritaOps", "account_id"),
  // A laboratory's own rows, plus the owner's account-wide ones (lab_id NULL; server/veritaqaLabColumn.ts).
  pi_departments: labOrOwner("VeritaQA", "account_id"),
  pi_metrics: labOrOwner("VeritaQA", "account_id"),
  pi_entries: labOrOwner("VeritaQA", "account_id"),
  pi_plan: labOrOwner("VeritaQA", "account_id"),
  pi_plan_priority: labOrOwner("VeritaQA", "account_id"),
  pi_plan_review: labOrOwner("VeritaQA", "account_id"),
  pi_finding_links: lab("VeritaQA"), // VeritaResponse findings linked to an indicator's month
  org_quality_indicator_labs: lab("VeritaQA"), // which of the organization's indicators this laboratory has had on
  // The Stewardship tab (parking lot #81) is one laboratory's, so its tables carry lab_id.
  stewardship_settings: lab("VeritaQA"),
  stewardship_antibiograms: lab("VeritaQA"),
  stewardship_antibiogram_rows: lab("VeritaQA"),
  stewardship_meetings: lab("VeritaQA"),
  stewardship_actions: lab("VeritaQA"),
  schedule_settings: lab("VeritaShift"),
  schedule_shift_defs: lab("VeritaShift"),
  schedule_shift_dept_requirements: lab("VeritaShift"),
  schedule_periods: lab("VeritaShift"),
  schedule_assignments: lab("VeritaShift"),

  // Left out
  user_sessions: exclude(SIGN_IN),
  pdf_tokens: exclude(SIGN_IN),
  reset_tokens: exclude(SIGN_IN),
  mfa_email_codes: exclude(SIGN_IN),
  mfa_trusted_devices: exclude(SIGN_IN),
  user_mfa: exclude(SIGN_IN),
  user_mfa_recovery_codes: exclude(SIGN_IN),
  sso_handoffs: exclude(SIGN_IN),
  sso_login_states: exclude(SIGN_IN),
  signature_sso_requests: exclude(SIGN_IN),
  password_history: exclude(SIGN_IN),
  // Terms of Use and Confidentiality Agreement (server/termsOfUse.ts): Veritas's record of who accepted which version.
  terms_acceptances: exclude(VLS_BUSINESS),
  terms_activations: exclude(VLS_BUSINESS),
  record_views: lab("Access log"),
  // Compliance digest (server/digestIssues.ts): the lab's settings, its issues with their frozen counts, and who read and
  // acknowledged each one.
  digest_settings: lab("Compliance digest"),
  digest_issues: lab("Compliance digest"),
  digest_issue_acks: child("Compliance digest", "issue_id", "digest_issues"),
  sso_configs: exclude(ORG),
  system_security_settings: exclude(ORG),
  organizations: exclude(ORG),
  organization_members: exclude(ORG),
  organization_billing_line_items: exclude(ORG),
  system_documents: exclude(ORG),
  org_quality_indicators: exclude(ORG),
  pt_import_batches: exclude(ORG), // an organization's API import batches; each lab's rows carry the batch id (server/ptApiImport.ts)
  org_quality_indicator_versions: exclude(ORG),
  // Roll-up groups (server/rollupGroups.ts): a system's or one person's grouping of labs for the readiness command center.
  // They belong to the organization or that person, not to any one lab, and hold no lab record.
  rollup_groups: exclude("A readiness roll-up grouping that belongs to an organization or one person's network, not to one lab."),
  rollup_group_labs: exclude("Which labs a roll-up grouping holds; the grouping belongs to an organization or one person, not to one lab."),
  // The read-only API (B19, server/apiKeys.ts): an organization's API keys hold a key's hash, a sign-in secret, and are never
  // exported; which labs a key reaches belongs to the organization's key. Each request a key made in this lab is the lab's
  // access log, beside record_views (no key, no hash: the key's id, route, answer, address and time).
  api_keys: exclude("An organization's API keys: each holds a key's hash, a sign-in secret. Never exported."),
  api_key_labs: exclude("Which labs an organization's API key reaches; the key belongs to the organization, not to one lab."),
  api_key_uses: lab("Access log"),
  contact_messages: exclude(VLS_BUSINESS),
  discount_codes: exclude(VLS_BUSINESS),
  founding_lab_applications: exclude(VLS_BUSINESS),
  invoice_requests: exclude(VLS_BUSINESS),
  newsletter_subscribers: exclude(VLS_BUSINESS),
  schedule_event_types: exclude("Veritas Lab Services demo-booking calendar, not the lab's records."),
  schedule_availability_rules: exclude("Veritas Lab Services demo-booking calendar, not the lab's records."),
  schedule_blackouts: exclude("Veritas Lab Services demo-booking calendar, not the lab's records."),
  schedule_bookings: exclude("Veritas Lab Services demo-booking calendar, not the lab's records."),
  backup_integrity_log: exclude("Veritas system monitoring."),
  csp_reports: exclude("Veritas system monitoring."),
  phi_scan_log: exclude("Veritas system monitoring (counts only)."),
  continuous_backup_probe: exclude("Veritas system monitoring (backup restore probes)."),
  continuous_backup_checks: exclude("Veritas system monitoring (backup watchdog results)."),
  backup_files: exclude("Veritas system monitoring (the document backup's content index: hashes and sizes, no names)."),
  backup_file_runs: exclude("Veritas system monitoring (document backup runs and restore tests, counts only)."),
  ecfr_clia_checks: exclude("Veritas system monitoring (the weekly check of the built-in CLIA limits against the public eCFR)."),
  ecfr_clia_alerts: exclude("Veritas system monitoring (which eCFR changes were emailed to Veritas)."),
  nightly_snapshots: exclude("Daily counts Veritas derives from the records; the records themselves are exported."),
  // B30 (server/policyVersionText.ts): read again from the files, which the export carries (Files/), so it isn't written twice.
  policy_version_texts: exclude("The plain text VeritaDC reads from each Word or text version, for comparing versions and matching findings; every version's file is exported."),
  pt_vendor_programs: exclude(REFERENCE),
  // TV1 (server/trainingVideos.ts): Veritas's narrated training videos, one row per video; no lab, no person.
  training_videos: exclude("Veritas Lab Services training content (the narrated videos), the same for every lab; not the lab's records."),
  state_lab_licensure_registry: exclude(REFERENCE),
};

// Temporary tables a migration creates and renames in the same boot (never present afterwards).
export const TRANSIENT_TABLE = /(_new|_rebuild)$/;

// Never written to the export, whatever the table: sign-in secrets, invite links, and billing-processor ids.
export const DROPPED_COLUMN = /(password|secret|(^|_)token($|_)|totp|recovery|code_hash|token_hash|_enc$|^stripe_|code_verifier|nonce)/i;
