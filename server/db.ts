import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "@shared/schema";
import { OWNER_EMAIL, OWNER_CLIA } from "./constants";
import { existsSync as _dbExistsSync } from "fs";
import { classifyExistingNoPhiAcknowledgments } from "./noPhiAcknowledgment";
import { seedLabsAlreadyWorkingTheOldWay } from "./policyReadSignSeed";
import { backfillPrimarySchedules } from "./equipmentScheduleData";
import { backfillApprovedVersions } from "./policyApprovedVersion";
import { ensureVeritaQaLabColumns } from "./veritaqaLabColumn";
import { alignBloodBankCompatibilityComplexity } from "./bloodBankComplexity";

// Use /data volume if available (Railway persistent volume), otherwise local
const DB_PATH = process.env.DB_PATH || (_dbExistsSync('/data') ? '/data/veritas.db' : 'veritas.db');
console.log(`[db] Using database at: ${DB_PATH}`);
const sqlite = new Database(DB_PATH);
// BUG-094 (2026-10-23): wait up to 20 seconds for a lock instead of better-sqlite3's default 5. Litestream (continuous
// backup, a second process on this file) holds the write lock while it checkpoints; a Lifepoint VeritaMap save hit
// "database is locked" after the 5-second wait, during a lock of about 10 seconds.
sqlite.pragma("busy_timeout = 20000");
export const db = drizzle(sqlite, { schema });

// Step 1: Create tables if they don't exist (safe on fresh or existing DB)
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    name TEXT NOT NULL,
    plan TEXT NOT NULL DEFAULT 'free',
    study_credits INTEGER NOT NULL DEFAULT 0,
    stripe_customer_id TEXT,
    stripe_subscription_id TEXT,
    created_at TEXT NOT NULL
  );



  CREATE TABLE IF NOT EXISTS studies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    created_by_user_id INTEGER,
    test_name TEXT NOT NULL,
    instrument TEXT NOT NULL,
    analyst TEXT NOT NULL,
    date TEXT NOT NULL,
    study_type TEXT NOT NULL,
    clia_allowable_error REAL NOT NULL,
    data_points TEXT NOT NULL,
    instruments TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'completed',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS contact_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS reset_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    token TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    used_at TEXT
  );

  CREATE TABLE IF NOT EXISTS invoice_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id),
    lab_name TEXT NOT NULL,
    clia_number TEXT,
    billing_contact_name TEXT NOT NULL,
    billing_contact_email TEXT NOT NULL,
    billing_address TEXT NOT NULL,
    ap_email TEXT,
    tax_id TEXT,
    tier TEXT NOT NULL,
    seats INTEGER NOT NULL DEFAULT 1,
    promo_code TEXT,
    discount_pct INTEGER NOT NULL DEFAULT 0,
    trial_days INTEGER NOT NULL DEFAULT 0,
    po_number TEXT,
    notes TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    paid_at TEXT,
    invoice_sent_at TEXT,
    stripe_invoice_id TEXT
  );

  CREATE TABLE IF NOT EXISTS discount_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT UNIQUE NOT NULL,
    partner_name TEXT NOT NULL,
    discount_pct INTEGER NOT NULL DEFAULT 10,
    applies_to TEXT NOT NULL DEFAULT 'annual',
    max_uses INTEGER,
    uses INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    trial_days INTEGER,
    expires_at TEXT
  );

  CREATE TABLE IF NOT EXISTS veritamap_instruments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    map_id INTEGER NOT NULL,
    instrument_name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'Primary',
    category TEXT NOT NULL DEFAULT 'Chemistry',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS veritamap_instrument_tests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    instrument_id INTEGER NOT NULL,
    map_id INTEGER NOT NULL,
    analyte TEXT NOT NULL,
    specialty TEXT NOT NULL,
    complexity TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    UNIQUE(instrument_id, analyte)
  );

  CREATE TABLE IF NOT EXISTS veritamap_maps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    instruments TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS veritamap_tests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    map_id INTEGER NOT NULL,
    analyte TEXT NOT NULL,
    specialty TEXT NOT NULL,
    complexity TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    instrument_source TEXT,
    last_cal_ver TEXT,
    last_method_comp TEXT,
    last_precision TEXT,
    last_sop_review TEXT,
    notes TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE(map_id, analyte)
  );

  CREATE TABLE IF NOT EXISTS veritamap_test_correlations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    test_a_id INTEGER NOT NULL,
    test_b_id INTEGER NOT NULL,
    correlation_group_id INTEGER,
    correlation_method TEXT,
    acceptable_criteria TEXT,
    actual_bias_or_sd TEXT,
    pass_fail TEXT,
    work_performed_date TEXT,
    signoff_date TEXT,
    signoff_by_user_id INTEGER,
    signoff_by_name TEXT,
    next_due TEXT,
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (test_a_id <= test_b_id)
  );
  CREATE INDEX IF NOT EXISTS idx_corr_test_a ON veritamap_test_correlations(test_a_id);
  CREATE INDEX IF NOT EXISTS idx_corr_test_b ON veritamap_test_correlations(test_b_id);
  CREATE INDEX IF NOT EXISTS idx_corr_next_due ON veritamap_test_correlations(next_due);
  CREATE INDEX IF NOT EXISTS idx_corr_group ON veritamap_test_correlations(correlation_group_id);
  CREATE INDEX IF NOT EXISTS idx_corr_signoff_date ON veritamap_test_correlations(signoff_date);

  -- IQCP Builder (VeritaQC sub-feature). CMS Individualized Quality Control
  -- Plan framework: a 3-question pre-screen gate, then Risk Assessment (5
  -- components x 3 phases), Quality Control Plan, and Quality Assessment.
  -- iqcp_plans is the parent (one per test system a lab builds an IQCP for)
  -- and carries lab_id directly; the worksheet child tables scope through
  -- plan_id. Mirrors CMS IQCP Workbook Appendix A (Risk Assessment),
  -- B (Quality Control Plan), and C (Quality Assessment).
  CREATE TABLE IF NOT EXISTS iqcp_plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    map_id INTEGER,
    instrument_id INTEGER,
    instrument_name TEXT NOT NULL,
    test_scope TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'screening',
    screen_nonwaived TEXT,
    screen_reduce_intent TEXT,
    screen_mfr_less_strict TEXT,
    screen_result TEXT,
    screen_notes TEXT,
    title TEXT,
    created_by_user_id INTEGER,
    approved_by_user_id INTEGER,
    approved_by_name TEXT,
    approved_at TEXT,
    document_id INTEGER,
    next_review TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_iqcp_plans_lab ON iqcp_plans(lab_id, id DESC);

  CREATE TABLE IF NOT EXISTS iqcp_risk_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id INTEGER NOT NULL,
    component TEXT NOT NULL,
    phase TEXT,
    source_of_error TEXT,
    reducible TEXT,
    mitigation TEXT,
    residual_risk TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_iqcp_risk_plan ON iqcp_risk_items(plan_id);

  CREATE TABLE IF NOT EXISTS iqcp_qcp_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id INTEGER NOT NULL,
    qc_type TEXT NOT NULL,
    frequency TEXT,
    acceptability_criteria TEXT,
    corrective_action TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_iqcp_qcp_plan ON iqcp_qcp_items(plan_id);

  CREATE TABLE IF NOT EXISTS iqcp_qa_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id INTEGER NOT NULL,
    activity TEXT NOT NULL,
    frequency TEXT,
    assessment_method TEXT,
    corrective_action TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_iqcp_qa_plan ON iqcp_qa_items(plan_id);

  CREATE TABLE IF NOT EXISTS veritascan_scans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS veritascan_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scan_id INTEGER NOT NULL,
    item_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'Not Assessed',
    notes TEXT,
    owner TEXT,
    due_date TEXT,
    completion_source TEXT DEFAULT 'manual',
    completion_link TEXT,
    completion_note TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE(scan_id, item_id)
  );

  -- VeritaScan Evidence Redesign Phase A (2026-06-02)
  -- URL pointers only. No file content ever lands on VeritaAssure.
  -- See project_veritascan_url_pointers_only memory for the architectural
  -- decision and VeritaScan_Evidence_Redesign_Design_v3.md for the build doc.
  CREATE TABLE IF NOT EXISTS lab_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    document_type TEXT NOT NULL,
    display_label TEXT,
    external_url TEXT NOT NULL,
    storage_provider TEXT,
    version TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    superseded_by_document_id INTEGER,
    effective_date TEXT,
    review_due_date TEXT,
    linked_at TEXT NOT NULL,
    linked_by_user_id INTEGER NOT NULL
  );

  -- Phase B (2026-06-02): the accreditor column from Phase A's first cut was
  -- wrong. Each VeritaScan SCAN_ITEMS row is a single numeric id that carries
  -- citations across all 5 accreditors (tjc, cap, cfr, aabb, cola) as fields
  -- on the row. Accreditor is a property of the item's citation, not of the
  -- link. Schema migration below drops the prior table if it has the old
  -- accreditor column (safe because Phase A landed the table empty).
  CREATE TABLE IF NOT EXISTS document_checklist_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL,
    checklist_item_id INTEGER NOT NULL,
    notes TEXT,
    linked_by_user_id INTEGER NOT NULL,
    linked_at TEXT NOT NULL,
    UNIQUE(document_id, checklist_item_id)
  );

  CREATE TABLE IF NOT EXISTS lab_document_type_defaults (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    document_type TEXT NOT NULL,
    default_review_days INTEGER,
    UNIQUE(lab_id, document_type)
  );

  -- Wave A1.5 (2026-06-06): Cross-link slots so other VeritaAssure
  -- modules can attach a VeritaScan document as evidence. The existing
  -- document_checklist_links table targets the static SCAN_ITEMS
  -- checklist; this table targets module records (VeritaPolicy policy,
  -- VeritaComp program / assessment, VeritaCheck study,
  -- VeritaResponse citation, etc.). One row per
  -- (document, target_module, target_entity_id); the UNIQUE constraint
  -- below prevents duplicate links to the same target. lab_id is
  -- denormalized for fast lab-scoped queries (matches the lab_documents
  -- pattern).
  CREATE TABLE IF NOT EXISTS lab_document_cross_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    document_id INTEGER NOT NULL,
    target_module TEXT NOT NULL,
    target_entity_id INTEGER NOT NULL,
    target_entity_label TEXT,
    notes TEXT,
    linked_at TEXT NOT NULL,
    linked_by_user_id INTEGER NOT NULL,
    UNIQUE(document_id, target_module, target_entity_id)
  );

  CREATE INDEX IF NOT EXISTS idx_lab_documents_lab_status ON lab_documents(lab_id, status);
  CREATE INDEX IF NOT EXISTS idx_lab_documents_lab_type   ON lab_documents(lab_id, document_type);
  CREATE INDEX IF NOT EXISTS idx_doc_links_item            ON document_checklist_links(checklist_item_id);
  CREATE INDEX IF NOT EXISTS idx_doc_links_doc             ON document_checklist_links(document_id);
  -- Wave A1.5 (2026-06-06): cross-link indexes for the by-document
  -- and by-target lookups (the two read paths the endpoints serve).
  CREATE INDEX IF NOT EXISTS idx_doc_xlinks_doc            ON lab_document_cross_links(document_id);
  CREATE INDEX IF NOT EXISTS idx_doc_xlinks_target         ON lab_document_cross_links(target_module, target_entity_id);
  CREATE INDEX IF NOT EXISTS idx_doc_xlinks_lab            ON lab_document_cross_links(lab_id);

  CREATE TABLE IF NOT EXISTS newsletter_subscribers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    name TEXT,
    source TEXT NOT NULL DEFAULT 'website',
    subscribed_at TEXT NOT NULL,
    unsubscribed_at TEXT,
    active INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS backup_integrity_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_at TEXT NOT NULL DEFAULT (datetime('now')),
    file_size_bytes INTEGER,
    sqlite_integrity_check TEXT,
    user_count INTEGER,
    study_count INTEGER,
    table_count INTEGER,
    all_ok INTEGER NOT NULL,
    details_json TEXT
  );

  CREATE TABLE IF NOT EXISTS cumsum_trackers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    instrument_name TEXT NOT NULL,
    analyte TEXT NOT NULL DEFAULT 'PTT',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cumsum_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tracker_id INTEGER NOT NULL,
    year INTEGER NOT NULL,
    lot_label TEXT NOT NULL,
    old_lot_number TEXT,
    new_lot_number TEXT,
    old_lot_geomean REAL,
    new_lot_geomean REAL,
    difference REAL,
    cumsum REAL,
    verdict TEXT,
    specimen_data TEXT,
    notes TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (tracker_id) REFERENCES cumsum_trackers(id)
  );

  CREATE TABLE IF NOT EXISTS competency_programs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    department TEXT NOT NULL DEFAULT 'Chemistry',
    type TEXT NOT NULL DEFAULT 'technical',
    map_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS competency_method_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    program_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    instruments TEXT NOT NULL DEFAULT '[]',
    analytes TEXT NOT NULL DEFAULT '[]',
    notes TEXT,
    FOREIGN KEY (program_id) REFERENCES competency_programs(id)
  );

  CREATE TABLE IF NOT EXISTS competency_employees (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    hire_date TEXT,
    lis_initials TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS competency_assessments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    program_id INTEGER NOT NULL,
    employee_id INTEGER NOT NULL,
    assessment_type TEXT NOT NULL DEFAULT 'initial',
    assessment_date TEXT NOT NULL,
    evaluator_name TEXT,
    evaluator_title TEXT,
    evaluator_initials TEXT,
    competency_type TEXT NOT NULL DEFAULT 'technical',
    status TEXT NOT NULL DEFAULT 'pass',
    remediation_plan TEXT,
    employee_acknowledged INTEGER NOT NULL DEFAULT 0,
    supervisor_acknowledged INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    FOREIGN KEY (program_id) REFERENCES competency_programs(id),
    FOREIGN KEY (employee_id) REFERENCES competency_employees(id)
  );

  CREATE TABLE IF NOT EXISTS competency_assessment_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    assessment_id INTEGER NOT NULL,
    method_number INTEGER,
    method_group_id INTEGER,
    item_label TEXT,
    item_description TEXT,
    evidence TEXT,
    date_met TEXT,
    employee_initials TEXT,
    supervisor_initials TEXT,
    passed INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (assessment_id) REFERENCES competency_assessments(id)
  );

  CREATE TABLE IF NOT EXISTS competency_checklist_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    program_id INTEGER NOT NULL,
    label TEXT NOT NULL,
    description TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    stage TEXT,
    FOREIGN KEY (program_id) REFERENCES competency_programs(id)
  );

  CREATE TABLE IF NOT EXISTS staff_labs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    lab_name TEXT NOT NULL,
    clia_number TEXT NOT NULL,
    lab_address_street TEXT,
    lab_address_city TEXT,
    lab_address_state TEXT,
    lab_address_zip TEXT,
    lab_phone TEXT,
    certificate_type TEXT NOT NULL DEFAULT 'compliance',
    accreditation_body TEXT NOT NULL DEFAULT 'CLIA_ONLY',
    accreditation_body_other TEXT,
    includes_nys INTEGER NOT NULL DEFAULT 0,
    complexity TEXT NOT NULL DEFAULT 'high',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS staff_employees (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    last_name TEXT NOT NULL,
    first_name TEXT NOT NULL,
    middle_initial TEXT,
    title TEXT,
    hire_date TEXT,
    qualifications_text TEXT,
    highest_complexity TEXT NOT NULL DEFAULT 'H',
    performs_testing INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'active',
    can_adjust_inventory INTEGER NOT NULL DEFAULT 0,
    can_view_audit INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (lab_id) REFERENCES staff_labs(id)
  );

  CREATE TABLE IF NOT EXISTS staff_roles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    role TEXT NOT NULL,
    specialty_number INTEGER,
    all_specialties INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (employee_id) REFERENCES staff_employees(id),
    FOREIGN KEY (lab_id) REFERENCES staff_labs(id)
  );

  -- CMS-209 Part B: the director-set list of CMS specialty numbers (1-17) a
  -- lab performs. An "entire lab" TC/TS (staff_roles.all_specialties = 1)
  -- expands to one 209 row per entry here at generation time. Blank list =
  -- nothing to expand to (the entire-lab role then surfaces as needs-review).
  CREATE TABLE IF NOT EXISTS staff_lab_specialties (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    tier2_lab_id INTEGER,
    specialty_number INTEGER NOT NULL,
    created_at TEXT,
    UNIQUE(lab_id, specialty_number),
    FOREIGN KEY (lab_id) REFERENCES staff_labs(id)
  );

  CREATE TABLE IF NOT EXISTS staff_position_descriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    role TEXT NOT NULL,
    title TEXT,
    description TEXT,
    updated_at TEXT NOT NULL,
    updated_by_user_id INTEGER,
    UNIQUE(lab_id, role),
    FOREIGN KEY (lab_id) REFERENCES labs(id)
  );

  CREATE TABLE IF NOT EXISTS staff_duty_change_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    employee_id INTEGER NOT NULL,
    instrument_id INTEGER NOT NULL,
    detected_at TEXT NOT NULL,
    resolved_at TEXT,
    resolved_assessment_id INTEGER,
    FOREIGN KEY (lab_id) REFERENCES labs(id),
    FOREIGN KEY (employee_id) REFERENCES staff_employees(id),
    FOREIGN KEY (instrument_id) REFERENCES veritamap_instruments(id)
  );

  CREATE TABLE IF NOT EXISTS lab_certificates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    cert_type TEXT NOT NULL DEFAULT 'other',
    cert_name TEXT NOT NULL,
    cert_number TEXT,
    issuing_body TEXT,
    issued_date TEXT,
    expiration_date TEXT,
    lab_director TEXT,
    notes TEXT,
    is_auto_populated INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS lab_certificate_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    certificate_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    filename TEXT NOT NULL,
    original_filename TEXT NOT NULL,
    file_size INTEGER NOT NULL DEFAULT 0,
    mime_type TEXT,
    file_data BLOB,
    uploaded_at TEXT NOT NULL,
    FOREIGN KEY (certificate_id) REFERENCES lab_certificates(id),
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS lab_certificate_reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    certificate_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    reminder_type TEXT NOT NULL,
    scheduled_date TEXT NOT NULL,
    sent_at TEXT,
    is_sent INTEGER NOT NULL DEFAULT 0,
    skipped_at TEXT,
    skip_reason TEXT,
    FOREIGN KEY (certificate_id) REFERENCES lab_certificates(id),
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS staff_competency_schedules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    initial_completed_at TEXT,
    initial_signed_by TEXT,
    six_month_due_at TEXT,
    six_month_completed_at TEXT,
    six_month_signed_by TEXT,
    first_annual_due_at TEXT,
    first_annual_completed_at TEXT,
    first_annual_signed_by TEXT,
    annual_due_at TEXT,
    last_annual_completed_at TEXT,
    last_annual_signed_by TEXT,
    nys_six_month_due_at TEXT,
    notes TEXT,
    FOREIGN KEY (employee_id) REFERENCES staff_employees(id),
    FOREIGN KEY (lab_id) REFERENCES staff_labs(id)
  );

  CREATE TABLE IF NOT EXISTS pt_enrollments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    analyte TEXT NOT NULL,
    specialty TEXT NOT NULL,
    pt_provider TEXT NOT NULL,
    program_code TEXT,
    enrollment_year INTEGER NOT NULL,
    enrollment_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS pt_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    enrollment_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    event_id TEXT,
    event_name TEXT,
    event_date TEXT NOT NULL,
    analyte TEXT NOT NULL,
    your_result REAL,
    your_method TEXT,
    peer_mean REAL,
    peer_sd REAL,
    peer_n INTEGER,
    acceptable_low REAL,
    acceptable_high REAL,
    sdi REAL,
    pass_fail TEXT NOT NULL DEFAULT 'pending',
    notes TEXT,
    submission_due_date TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS pt_corrective_actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    root_cause TEXT,
    corrective_action TEXT NOT NULL,
    preventive_action TEXT,
    responsible_person TEXT,
    date_initiated TEXT NOT NULL,
    date_completed TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    verified_by TEXT,
    verified_date TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS pt_enrollments_v2 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    vendor TEXT NOT NULL CHECK(vendor IN ('CAP', 'API', 'WSLH', 'Other')),
    program_name TEXT NOT NULL,
    pt_category TEXT NOT NULL,
    year_enrolled INTEGER NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS aa_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    analyte TEXT NOT NULL,
    method TEXT NOT NULL CHECK(method IN (
      'split_sample_external','split_sample_internal','blind_replicate',
      'calibration_verif_material','peer_group','manufacturer_material',
      'clinical_correlation','other'
    )),
    method_notes TEXT,
    frequency_per_year INTEGER NOT NULL DEFAULT 2 CHECK(frequency_per_year >= 2),
    last_performed_date TEXT,
    next_due_date TEXT,
    acceptance_criteria TEXT,
    last_result_summary TEXT,
    last_pass_fail TEXT CHECK(last_pass_fail IN ('pass','fail','pending') OR last_pass_fail IS NULL),
    corrective_action_notes TEXT,
    director_reviewed_at TEXT,
    director_id INTEGER,
    retention_through_date TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );
`);

// aa_records migration block (idempotent). Per New DB Table Rule (CLAUDE.md
// Section 8): every new CREATE TABLE ships with a PRAGMA-guarded ALTER block
// so columns added in later versions can be applied to live DBs that already
// have the table. v1 ships with the full column list above; this block exists
// so future column additions follow the established pattern. Parking-lot #18
// Phase 2.
{
  try {
    const aaCols = sqlite.prepare("PRAGMA table_info(aa_records)").all() as { name: string }[];
    const aaColNames = aaCols.map((c) => c.name);
    if (aaColNames.length > 0) {
      // #18 Phase 3 (2026-06-13): back-reference to the VeritaResponse finding an
      // escalated AAA failure spawned, stamped "VeritaResponse#<id>". Mirrors
      // qc_corrective_actions.nce_reference (Wave A7). Makes the escalation
      // idempotent and lets the AAA UI render a "linked finding" chip.
      if (!aaColNames.includes("response_finding_ref")) {
        sqlite.exec("ALTER TABLE aa_records ADD COLUMN response_finding_ref TEXT");
      }
    }
  } catch {
    // table doesn't exist yet (fresh DB); the CREATE above handled it
  }
}

// pt_vendor_programs — the PT vendor program CATALOG (what programs each vendor
// offers and the analytes each includes). Drives the enrollment modal's Program
// Name dropdown so a lab picks a real vendor program instead of free text. Rows
// are loaded by POST /api/admin/veritapt/vendor-programs from vendor-sourced,
// operator-VERIFIED data only (never fabricated); the `source` column records
// provenance per the DATA PROVENANCE RULE. One pt_category per program row (the
// common case); the program's specific tests live in analytes_json (a JSON array).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS pt_vendor_programs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    vendor TEXT NOT NULL,
    program_code TEXT,
    program_name TEXT NOT NULL,
    pt_category TEXT NOT NULL,
    analytes_json TEXT NOT NULL DEFAULT '[]',
    source TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(vendor, program_name)
  );
`);
{
  const pvpCols = (sqlite.prepare("PRAGMA table_info(pt_vendor_programs)").all() as any[]).map((c: any) => c.name);
  const ensurePvp = (col: string, sql: string) => { if (!pvpCols.includes(col)) { try { sqlite.exec(sql); pvpCols.push(col); } catch {} } };
  ensurePvp("vendor",        "ALTER TABLE pt_vendor_programs ADD COLUMN vendor TEXT");
  ensurePvp("program_code",  "ALTER TABLE pt_vendor_programs ADD COLUMN program_code TEXT");
  ensurePvp("program_name",  "ALTER TABLE pt_vendor_programs ADD COLUMN program_name TEXT");
  ensurePvp("pt_category",   "ALTER TABLE pt_vendor_programs ADD COLUMN pt_category TEXT");
  ensurePvp("analytes_json", "ALTER TABLE pt_vendor_programs ADD COLUMN analytes_json TEXT NOT NULL DEFAULT '[]'");
  ensurePvp("source",        "ALTER TABLE pt_vendor_programs ADD COLUMN source TEXT");
  ensurePvp("active",        "ALTER TABLE pt_vendor_programs ADD COLUMN active INTEGER NOT NULL DEFAULT 1");
  ensurePvp("created_at",    "ALTER TABLE pt_vendor_programs ADD COLUMN created_at TEXT");
  ensurePvp("updated_at",    "ALTER TABLE pt_vendor_programs ADD COLUMN updated_at TEXT");
}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_pt_vendor_programs ON pt_vendor_programs(vendor, active)`); } catch {}

// pt_enrollments_v2 vendor-CHECK migration (idempotent).
// SQLite cannot ALTER an existing CHECK constraint in place — the column
// must be rebuilt. This block reads the live table definition from
// sqlite_master and rebuilds the table if the constraint does not yet
// include 'WSLH'. Existing rows are preserved. Parking-lot #15.
{
  try {
    const row = sqlite.prepare(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='pt_enrollments_v2'"
    ).get() as { sql?: string } | undefined;
    const existingSql = row?.sql || "";
    if (existingSql && !existingSql.includes("'WSLH'")) {
      sqlite.exec(`
        BEGIN TRANSACTION;
        CREATE TABLE pt_enrollments_v2_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          vendor TEXT NOT NULL CHECK(vendor IN ('CAP', 'API', 'WSLH', 'Other')),
          program_name TEXT NOT NULL,
          pt_category TEXT NOT NULL,
          year_enrolled INTEGER NOT NULL,
          created_at TEXT DEFAULT (datetime('now'))
        );
        INSERT INTO pt_enrollments_v2_new (id, user_id, vendor, program_name, pt_category, year_enrolled, created_at)
          SELECT id, user_id, vendor, program_name, pt_category, year_enrolled, created_at FROM pt_enrollments_v2;
        DROP TABLE pt_enrollments_v2;
        ALTER TABLE pt_enrollments_v2_new RENAME TO pt_enrollments_v2;
        COMMIT;
      `);
      console.log("[migration] pt_enrollments_v2 vendor CHECK rebuilt to include 'WSLH'");
    }
  } catch (e) {
    console.warn("[migration] pt_enrollments_v2 WSLH CHECK rebuild failed:", e);
  }
}

// Add serial_number column to veritamap_instruments if upgrading
{
  const instrCols = sqlite.prepare("PRAGMA table_info(veritamap_instruments)").all() as { name: string }[];
  const instrColNames = instrCols.map((c) => c.name);
  if (!instrColNames.includes("serial_number")) {
    try { sqlite.exec("ALTER TABLE veritamap_instruments ADD COLUMN serial_number TEXT"); } catch {}
  }
  if (!instrColNames.includes("nickname")) {
    try { sqlite.exec("ALTER TABLE veritamap_instruments ADD COLUMN nickname TEXT"); } catch {}
  }
}

// staff_competency_schedules: add nys_six_month_due_at to any DB that predates the
// NYS CLEP work. The column was added to the CREATE TABLE block only (db.ts ~528),
// so on existing prod DBs `CREATE TABLE IF NOT EXISTS` is a no-op and the column
// was never created; the VeritaStaff competency-schedule save/read paths that write
// it (routes.ts, 7 sites) then threw "no such column: nys_six_month_due_at" -> 500.
// Per the New DB Table Rule, ship the guarded, idempotent ALTER.
{
  const scsCols = sqlite.prepare("PRAGMA table_info(staff_competency_schedules)").all() as { name: string }[];
  const scsColNames = scsCols.map((c) => c.name);
  if (!scsColNames.includes("nys_six_month_due_at")) {
    try { sqlite.exec("ALTER TABLE staff_competency_schedules ADD COLUMN nys_six_month_due_at TEXT"); } catch {}
  }
  // 2026-10-11 (Michael Q74): competency documentation. recorded_as = 'new_hire' | 'existing'
  // (NULL on older rows reads as a new hire); orientation/training completion date, who
  // documented it, and a link to the training record (URL only; files stay in the lab's storage).
  for (const col of ["recorded_as", "training_completed_at", "training_documented_by", "training_record_url"]) {
    if (scsColNames.length > 0 && !scsColNames.includes(col)) {
      try { sqlite.exec(`ALTER TABLE staff_competency_schedules ADD COLUMN ${col} TEXT`); } catch {}
    }
  }
}

// veritamap_test_correlations migration block (idempotent)
// Per New DB Table Rule: every new CREATE TABLE ships with a PRAGMA-guarded ALTER block.
// Adds sign-off audit columns to any DB that has an earlier version of the table.
//
// 2026-05-03 reshape: a correlation is one record about ONE analyte that has
// 2+ methods on it. The original v1 schema modeled it as test_a_id <-> test_b_id
// with CHECK(a<b) + UNIQUE(a,b). That was wrong: it can't represent the most
// common kind of correlation — Pri vs Backup running the same analyte on the
// same map (one test row, multiple instruments listed in instrument_source).
//
// Reshape: test_b_id becomes optional. NULL means "single-row multi-method
// correlation on this analyte." Non-NULL preserves cross-row pairing for any
// future cross-map use. CHECK and UNIQUE constraints removed because (a) self-
// referencing rows are valid, and (b) a single test row may carry multiple
// distinct studies (different group_ids).
{
  const corrCols = sqlite.prepare("PRAGMA table_info(veritamap_test_correlations)").all() as { name: string }[];
  const corrColNames = corrCols.map((c) => c.name);
  if (!corrColNames.includes("work_performed_date")) {
    try { sqlite.exec("ALTER TABLE veritamap_test_correlations ADD COLUMN work_performed_date TEXT"); } catch {}
  }
  if (!corrColNames.includes("signoff_date")) {
    try { sqlite.exec("ALTER TABLE veritamap_test_correlations ADD COLUMN signoff_date TEXT"); } catch {}
  }
  if (!corrColNames.includes("signoff_by_user_id")) {
    try { sqlite.exec("ALTER TABLE veritamap_test_correlations ADD COLUMN signoff_by_user_id INTEGER"); } catch {}
  }
  if (!corrColNames.includes("signoff_by_name")) {
    try { sqlite.exec("ALTER TABLE veritamap_test_correlations ADD COLUMN signoff_by_name TEXT"); } catch {}
  }

  // Detect legacy v1 shape (CHECK constraint or UNIQUE on test_b_id) by
  // querying sqlite_master and rebuilding the table if found. SQLite cannot
  // drop a CHECK constraint or change a UNIQUE in place; the safe path is
  // CREATE new + COPY + DROP old + RENAME, all inside a single transaction.
  const corrTblSql = (sqlite.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='veritamap_test_correlations'"
  ).get() as { sql?: string } | undefined)?.sql ?? "";
  const hasLegacyCheck = /CHECK\s*\(\s*test_a_id\s*<\s*test_b_id\s*\)/i.test(corrTblSql);
  const hasLegacyUnique = /UNIQUE\s*\(\s*test_a_id\s*,\s*test_b_id\s*\)/i.test(corrTblSql);
  // Legacy: CHECK(a<b) blocks self-pairs (intra-row Pri↔Backup correlations).
  // Legacy: UNIQUE(a,b) blocks multiple distinct studies on the same test row.
  // New shape relaxes both: CHECK(a<=b) so test_a_id == test_b_id is allowed,
  // no UNIQUE so a single test row can carry multiple studies (group_ids).
  const hasOldCheckLT = /CHECK\s*\(\s*test_a_id\s*<\s*test_b_id\s*\)/i.test(corrTblSql);
  const needsReshape = hasOldCheckLT || hasLegacyUnique;
  if (needsReshape) {
    try {
      sqlite.exec("BEGIN");
      sqlite.exec(`
        CREATE TABLE veritamap_test_correlations_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          test_a_id INTEGER NOT NULL,
          test_b_id INTEGER NOT NULL,
          correlation_group_id INTEGER,
          correlation_method TEXT,
          acceptable_criteria TEXT,
          actual_bias_or_sd TEXT,
          pass_fail TEXT,
          work_performed_date TEXT,
          signoff_date TEXT,
          signoff_by_user_id INTEGER,
          signoff_by_name TEXT,
          next_due TEXT,
          notes TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          CHECK (test_a_id <= test_b_id)
        )
      `);
      sqlite.exec(`
        INSERT INTO veritamap_test_correlations_new
          (id, test_a_id, test_b_id, correlation_group_id, correlation_method,
           acceptable_criteria, actual_bias_or_sd, pass_fail,
           work_performed_date, signoff_date, signoff_by_user_id, signoff_by_name,
           next_due, notes, created_at, updated_at)
        SELECT id, test_a_id, test_b_id, correlation_group_id, correlation_method,
           acceptable_criteria, actual_bias_or_sd, pass_fail,
           work_performed_date, signoff_date, signoff_by_user_id, signoff_by_name,
           next_due, notes, created_at, updated_at
        FROM veritamap_test_correlations
      `);
      sqlite.exec("DROP TABLE veritamap_test_correlations");
      sqlite.exec("ALTER TABLE veritamap_test_correlations_new RENAME TO veritamap_test_correlations");
      sqlite.exec("COMMIT");
      console.log("[migration] veritamap_test_correlations reshaped: CHECK relaxed to a<=b, UNIQUE(a,b) removed");
    } catch (err) {
      try { sqlite.exec("ROLLBACK"); } catch {}
      console.error("[migration] veritamap_test_correlations reshape failed:", err);
    }
  }

  // Defensive: ensure indexes exist even on DBs upgraded from a partial schema
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_corr_test_a ON veritamap_test_correlations(test_a_id)"); } catch {}
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_corr_test_b ON veritamap_test_correlations(test_b_id)"); } catch {}
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_corr_next_due ON veritamap_test_correlations(next_due)"); } catch {}
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_corr_group ON veritamap_test_correlations(correlation_group_id)"); } catch {}
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_corr_signoff_date ON veritamap_test_correlations(signoff_date)"); } catch {}
}

// Seed VeritaStaff demo data for Sample Regional (user_id = 1)
{
  const existingStaffLab = sqlite.prepare("SELECT id FROM staff_labs WHERE clia_number = '05D2187634'").get() as any;
  if (!existingStaffLab) {
    const now = new Date().toISOString();
    const labResult = sqlite.prepare(
      "INSERT INTO staff_labs (user_id, lab_name, clia_number, lab_address_street, lab_address_city, lab_address_state, lab_address_zip, lab_phone, certificate_type, accreditation_body, includes_nys, complexity, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(1, 'Sample Regional Medical Center', '05D2187634', '1 Sample Drive', 'Sampletown', 'CA', '00000', '', 'accreditation', 'TJC', 0, 'high', now, now);
    const labId = labResult.lastInsertRowid;

    // Employee 1: Laboratory Director
    const emp1 = sqlite.prepare(
      "INSERT INTO staff_employees (lab_id, user_id, last_name, first_name, middle_initial, title, hire_date, qualifications_text, highest_complexity, performs_testing, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(labId, 1, 'Director', 'Laboratory', null, 'MD', '2010-01-01', 'Board certified CP and AP', 'H', 1, 'active', now, now);
    const emp1Id = emp1.lastInsertRowid;
    sqlite.prepare("INSERT INTO staff_roles (employee_id, lab_id, role, specialty_number) VALUES (?, ?, ?, ?)").run(emp1Id, labId, 'LD', null);
    sqlite.prepare("INSERT INTO staff_roles (employee_id, lab_id, role, specialty_number) VALUES (?, ?, ?, ?)").run(emp1Id, labId, 'TP', null);
    sqlite.prepare(
      "INSERT INTO staff_competency_schedules (employee_id, lab_id, initial_completed_at, initial_signed_by, six_month_due_at, six_month_completed_at, six_month_signed_by, first_annual_due_at, annual_due_at, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(emp1Id, labId, '2010-01-15', 'Lab Director', '2010-07-15', '2010-07-10', 'Lab Director', '2011-01-10', '2026-07-10', null);

    // Employee 2: Michael Veri — TS (specialties 1,7,8,9) + GS + TP
    const emp2 = sqlite.prepare(
      "INSERT INTO staff_employees (lab_id, user_id, last_name, first_name, middle_initial, title, hire_date, qualifications_text, highest_complexity, performs_testing, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(labId, 1, 'Veri', 'Michael', null, 'MLS(ASCP)', '2015-06-01', 'MS Chem, 20 years exp', 'H', 1, 'active', now, now);
    const emp2Id = emp2.lastInsertRowid;
    sqlite.prepare("INSERT INTO staff_roles (employee_id, lab_id, role, specialty_number) VALUES (?, ?, ?, ?)").run(emp2Id, labId, 'TS', 1);
    sqlite.prepare("INSERT INTO staff_roles (employee_id, lab_id, role, specialty_number) VALUES (?, ?, ?, ?)").run(emp2Id, labId, 'TS', 7);
    sqlite.prepare("INSERT INTO staff_roles (employee_id, lab_id, role, specialty_number) VALUES (?, ?, ?, ?)").run(emp2Id, labId, 'TS', 8);
    sqlite.prepare("INSERT INTO staff_roles (employee_id, lab_id, role, specialty_number) VALUES (?, ?, ?, ?)").run(emp2Id, labId, 'TS', 9);
    sqlite.prepare("INSERT INTO staff_roles (employee_id, lab_id, role, specialty_number) VALUES (?, ?, ?, ?)").run(emp2Id, labId, 'GS', null);
    sqlite.prepare("INSERT INTO staff_roles (employee_id, lab_id, role, specialty_number) VALUES (?, ?, ?, ?)").run(emp2Id, labId, 'TP', null);
    sqlite.prepare(
      "INSERT INTO staff_competency_schedules (employee_id, lab_id, initial_completed_at, initial_signed_by, six_month_due_at, six_month_completed_at, six_month_signed_by, first_annual_due_at, annual_due_at, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(emp2Id, labId, '2015-06-05', 'Lab Director', '2015-12-05', '2015-12-01', 'Lab Director', '2016-06-01', '2026-06-01', null);

    // Employee 3: Staff Member — TP only
    const emp3 = sqlite.prepare(
      "INSERT INTO staff_employees (lab_id, user_id, last_name, first_name, middle_initial, title, hire_date, qualifications_text, highest_complexity, performs_testing, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(labId, 1, 'Member', 'Staff', null, 'MLT(ASCP)', '2022-03-15', 'A.S. Clin Lab Science (NAACLS)', 'H', 1, 'active', now, now);
    const emp3Id = emp3.lastInsertRowid;
    sqlite.prepare("INSERT INTO staff_roles (employee_id, lab_id, role, specialty_number) VALUES (?, ?, ?, ?)").run(emp3Id, labId, 'TP', null);
    sqlite.prepare(
      "INSERT INTO staff_competency_schedules (employee_id, lab_id, initial_completed_at, initial_signed_by, six_month_due_at, six_month_completed_at, six_month_signed_by, first_annual_due_at, annual_due_at, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(emp3Id, labId, '2022-03-20', 'Lab Director', '2022-09-20', '2022-09-15', 'Lab Director', '2023-03-15', '2026-03-15', null);

    console.log('[seed] VeritaStaff demo data seeded for Sample Regional');
  }
}

// Seed discount codes (safe — INSERT OR IGNORE won't duplicate)
sqlite.exec(`
  INSERT OR IGNORE INTO discount_codes (code, partner_name, discount_pct, applies_to, max_uses, uses, active, created_at)
  VALUES ('MEDLAB10', 'Medical Lab Management', 10, 'annual', NULL, 0, 1, '${new Date().toISOString()}');
  INSERT OR IGNORE INTO discount_codes (code, partner_name, discount_pct, applies_to, max_uses, uses, active, created_at)
  VALUES ('DARK10', 'Dark Report', 10, 'annual', NULL, 0, 1, '${new Date().toISOString()}');
  INSERT OR IGNORE INTO discount_codes (code, partner_name, discount_pct, applies_to, max_uses, uses, active, created_at)
  VALUES ('BETA2026', 'VeritaAssure Beta', 100, 'all', 10, 0, 1, '${new Date().toISOString()}');
  INSERT OR IGNORE INTO discount_codes (code, partner_name, discount_pct, applies_to, max_uses, uses, active, created_at)
  VALUES ('DEMO2026', 'VeritaAssure Demo', 100, 'all', NULL, 0, 1, '${new Date().toISOString()}');
  INSERT OR IGNORE INTO discount_codes (code, partner_name, discount_pct, applies_to, max_uses, uses, active, created_at)
  VALUES ('TdFkdMWg', 'Community Hospital 1yr Free (10 users)', 100, 'all', NULL, 0, 1, '${new Date().toISOString()}');
`);

// Migrate discount_codes schema BEFORE seeding conference codes (which reference these columns).
// On production volumes the table already exists from a prior boot without these columns,
// so the create-if-not-exists statement above becomes a no-op and we must ALTER first.
const dcCols = (sqlite.prepare("PRAGMA table_info(discount_codes)").all() as { name: string }[]).map(c => c.name);
if (!dcCols.includes("expires_at")) {
  sqlite.exec("ALTER TABLE discount_codes ADD COLUMN expires_at TEXT");
  // Backfill existing conference codes (year embedded in code) with end-of-year expiry
  sqlite.exec(`UPDATE discount_codes SET expires_at = '2026-12-31T23:59:59Z' WHERE expires_at IS NULL AND (code LIKE '%2026' OR code LIKE 'COLA%' OR code LIKE 'SUMMIT%' OR code LIKE 'MAYO%' OR code LIKE 'NELC%')`);
}
if (!dcCols.includes("trial_days")) {
  sqlite.exec("ALTER TABLE discount_codes ADD COLUMN trial_days INTEGER");
}

// Seed conference codes (10% off + 60-day trial; expire at end of conference year)
// All four follow the same shape per standing handoff: COLA2026 is the template.
sqlite.exec(`
  INSERT OR IGNORE INTO discount_codes (code, partner_name, discount_pct, applies_to, max_uses, uses, active, created_at, trial_days, expires_at)
  VALUES ('COLA2026',   'COLA Lab Enrichment Forum 2026',                  10, 'annual', NULL, 0, 1, '${new Date().toISOString()}', 60, '2026-12-31T23:59:59Z');
  INSERT OR IGNORE INTO discount_codes (code, partner_name, discount_pct, applies_to, max_uses, uses, active, created_at, trial_days, expires_at)
  VALUES ('SUMMIT2026', 'ACLA Annual Summit 2026',                          10, 'annual', NULL, 0, 1, '${new Date().toISOString()}', 60, '2026-12-31T23:59:59Z');
  INSERT OR IGNORE INTO discount_codes (code, partner_name, discount_pct, applies_to, max_uses, uses, active, created_at, trial_days, expires_at)
  VALUES ('MAYO2026',   'Mayo Clinic Laboratory Symposium 2026',            10, 'annual', NULL, 0, 1, '${new Date().toISOString()}', 60, '2026-12-31T23:59:59Z');
  INSERT OR IGNORE INTO discount_codes (code, partner_name, discount_pct, applies_to, max_uses, uses, active, created_at, trial_days, expires_at)
  VALUES ('NELC2026',   'Northeast Laboratory Conference 2026',             10, 'annual', NULL, 0, 1, '${new Date().toISOString()}', 60, '2026-12-31T23:59:59Z');
`);

// Step 2: Add columns if upgrading from older schema (safe migration)
const existingCols = sqlite.prepare("PRAGMA table_info(users)").all() as { name: string }[];
const colNames = existingCols.map((c) => c.name);
if (!colNames.includes("stripe_customer_id")) sqlite.exec("ALTER TABLE users ADD COLUMN stripe_customer_id TEXT");
if (!colNames.includes("stripe_subscription_id")) sqlite.exec("ALTER TABLE users ADD COLUMN stripe_subscription_id TEXT");
if (!colNames.includes("has_completed_onboarding")) {
  sqlite.exec("ALTER TABLE users ADD COLUMN has_completed_onboarding INTEGER NOT NULL DEFAULT 0");
  // Migrate existing users: set has_completed_onboarding = 1 (don't show wizard to pre-existing accounts)
  sqlite.exec("UPDATE users SET has_completed_onboarding = 1 WHERE has_completed_onboarding = 0");
}
if (!colNames.includes("subscription_expires_at")) sqlite.exec("ALTER TABLE users ADD COLUMN subscription_expires_at TEXT");
if (!colNames.includes("subscription_status")) {
  sqlite.exec("ALTER TABLE users ADD COLUMN subscription_status TEXT NOT NULL DEFAULT 'free'");
  // Migrate existing paid users: set subscription_status = 'active' for users with an active plan
  sqlite.exec("UPDATE users SET subscription_status = 'active' WHERE plan IN ('starter', 'professional', 'lab', 'complete', 'annual')");
}

// ── Freemium-cap loophole fix (May 2026) ──────────────────────────────────────
// Pre-existing accounts (granted free for 1 year, seat invitees, internal
// testers) must not be retroactively capped. New signups going forward who pick
// a paid plan label without paying must hit the 4-instrument / 10-analyte cap.
// `grandfathered` is set ONCE at migration time on every account that exists
// at that moment. Any user created after this migration runs starts with
// grandfathered = 0 and is subject to the cap unless their owner has
// subscription_status='active' or grandfathered=1.
if (!colNames.includes("grandfathered")) {
  sqlite.exec("ALTER TABLE users ADD COLUMN grandfathered INTEGER NOT NULL DEFAULT 0");
  // Backfill: every existing user gets grandfathered = 1 EXCEPT id = 28
  // (drsmohsin@yahoo.com — Sheher Mohsin, signed up Apr 30, never returned;
  // serves as the canonical "new freemium signup" test case).
  sqlite.exec("UPDATE users SET grandfathered = 1 WHERE id != 28");
}

// Invoice requests table — ALTER migrations for upgrades from older schemas
const invoiceCols = sqlite.prepare("PRAGMA table_info(invoice_requests)").all() as { name: string }[];
const invoiceColNames = invoiceCols.map((c) => c.name);
const invoiceMigrations: [string, string][] = [
  ["user_id", "INTEGER"],
  ["clia_number", "TEXT"],
  ["ap_email", "TEXT"],
  ["tax_id", "TEXT"],
  ["promo_code", "TEXT"],
  ["discount_pct", "INTEGER NOT NULL DEFAULT 0"],
  ["trial_days", "INTEGER NOT NULL DEFAULT 0"],
  ["po_number", "TEXT"],
  ["notes", "TEXT"],
  ["paid_at", "TEXT"],
  ["invoice_sent_at", "TEXT"],
  ["stripe_invoice_id", "TEXT"],
];
for (const [col, colType] of invoiceMigrations) {
  if (!invoiceColNames.includes(col)) {
    try { sqlite.exec(`ALTER TABLE invoice_requests ADD COLUMN ${col} ${colType}`); } catch {}
  }
}

// Add CLIA and seat/session columns to users table
const cliaUserCols: [string, string][] = [
  ["clia_number", "TEXT"],
  ["clia_lab_name", "TEXT"],
  ["clia_address", "TEXT"],
  ["clia_director", "TEXT"],
  ["clia_specialty_count", "INTEGER"],
  ["clia_certificate_type", "TEXT"],
  ["clia_tier", "TEXT"],
  ["clia_verified_at", "TEXT"],
  ["seat_count", "INTEGER DEFAULT 1"],
  ["plan_expires_at", "TEXT"],
  // The paid tier a self-service signup PICKED, recorded as interest, not
  // entitlement. The account's `plan` is always gated (free/per_study) at signup;
  // this captures "which plan fits their lab" for sales. See server/signupPlan.ts.
  // Additive only, no backfill: existing accounts keep NULL.
  ["signup_selected_tier", "TEXT"],
];
for (const [col, colType] of cliaUserCols) {
  if (!colNames.includes(col)) {
    try { sqlite.exec(`ALTER TABLE users ADD COLUMN ${col} ${colType}`); } catch {}
  }
}

// Create user_seats table for named seat management
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS user_seats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_user_id INTEGER NOT NULL,
    seat_email TEXT NOT NULL,
    seat_user_id INTEGER,
    invited_at TEXT,
    accepted_at TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    FOREIGN KEY (owner_user_id) REFERENCES users(id)
  );
`);

// Create user_sessions table for session limiting
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS user_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    session_token TEXT UNIQUE NOT NULL,
    device_info TEXT,
    created_at TEXT NOT NULL,
    last_active TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );
`);

// Founding Lab Program applications. Prospects submit this form via the public
// /founding-lab/apply page. No auth gate, no PHI. Triages into the sales
// pipeline (Michael reviews + responds out of band). See
// project_cola_pricing_grandfather_policy.md for the program structure.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS founding_lab_applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
    lab_name TEXT NOT NULL,
    clia_number TEXT,
    contact_name TEXT NOT NULL,
    contact_title TEXT,
    contact_email TEXT NOT NULL,
    contact_phone TEXT,
    lab_type TEXT,
    tier_of_interest TEXT,
    approximate_seat_count INTEGER,
    why_founder TEXT,
    marketing_logo_approval INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'new',
    notes TEXT,
    ip_address TEXT,
    user_agent TEXT
  );
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_founder_apps_submitted_at ON founding_lab_applications(submitted_at DESC)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_founder_apps_status ON founding_lab_applications(status)`); } catch {}

// Owner account - permanent free access (never downgrade from a higher plan).
// Email sourced from OWNER_EMAIL env (default preserves prior hardcoded value).
const ownerRow = sqlite.prepare("SELECT plan FROM users WHERE email = ?").get(OWNER_EMAIL) as any;
const PLAN_RANK: Record<string, number> = { free: 0, per_study: 1, veritacheck_only: 2, community: 3, lab: 4, hospital: 5, large_hospital: 6, enterprise: 7, waived: 7 };
const ownerCurrentRank = PLAN_RANK[ownerRow?.plan] ?? 0;
const ownerTargetRank = PLAN_RANK["enterprise"] ?? 7;
if (!ownerRow || ownerCurrentRank <= ownerTargetRank) {
  sqlite.prepare(
    "UPDATE users SET plan = 'enterprise', study_credits = 99999, subscription_status = 'active', subscription_expires_at = '2099-12-31T00:00:00.000Z', plan_expires_at = '2099-12-31T00:00:00.000Z' WHERE email = ?"
  ).run(OWNER_EMAIL);
}

// Set test accounts (userId 1-11) to active with subscription_expires_at = 2 years from now
const twoYearsFromNow = new Date();
twoYearsFromNow.setFullYear(twoYearsFromNow.getFullYear() + 2);
const twoYearsISO = twoYearsFromNow.toISOString();
sqlite.exec(`UPDATE users SET subscription_status = 'active', subscription_expires_at = '${twoYearsISO}' WHERE id <= 11 AND plan = 'lab'`);

// Add onboarding_seen column for Getting Started page tracking
if (!colNames.includes("onboarding_seen")) {
  sqlite.exec("ALTER TABLE users ADD COLUMN onboarding_seen INTEGER DEFAULT 0");
}

// Add HIPAA acknowledgment columns
if (!colNames.includes("hipaa_acknowledged")) {
  try { sqlite.exec("ALTER TABLE users ADD COLUMN hipaa_acknowledged INTEGER DEFAULT 0"); } catch {}
}
if (!colNames.includes("hipaa_acknowledged_at")) {
  try { sqlite.exec("ALTER TABLE users ADD COLUMN hipaa_acknowledged_at TEXT"); } catch {}
}

// Add preferred_standards column for lab-level accreditation selector
if (!colNames.includes("preferred_standards")) {
  try { sqlite.exec("ALTER TABLE users ADD COLUMN preferred_standards TEXT DEFAULT NULL"); } catch {}
}

// Add preferred PT vendor column for VeritaPT(TM) vendor preference
if (!colNames.includes("preferred_pt_vendor")) {
  try { sqlite.exec("ALTER TABLE users ADD COLUMN preferred_pt_vendor TEXT DEFAULT 'none'"); } catch {}
}

// UI preferences (JSON) — per-user front-end settings that need persistence
// across sessions and devices. First consumer: VeritaStock column visibility
// (Pfizer demo follow-up 2026-05-19). Stored as JSON text rather than
// individual columns so new preference keys can land without a schema bump.
// Shape: { veritastock_hidden_columns?: string[], ... }
if (!colNames.includes("ui_preferences")) {
  try { sqlite.exec("ALTER TABLE users ADD COLUMN ui_preferences TEXT DEFAULT '{}'"); } catch {}
}

// Add permissions column to user_seats for per-module view/edit permissions
try {
  sqlite.prepare(`ALTER TABLE user_seats ADD COLUMN permissions TEXT DEFAULT '{}'`).run();
} catch {}

// Add invite_token column to user_seats for token-based invitation flow
try {
  sqlite.prepare(`ALTER TABLE user_seats ADD COLUMN invite_token TEXT`).run();
} catch {}

// Add lab_id column to user_seats for proper multi-lab scoping.
// Before this, user_seats was owner-pooled (owner_user_id only), which meant
// a multi-lab owner saw pending invites for all of their labs on every lab's
// Members view. With lab_id populated, we can scope pending invites per-lab.
// Retroactive populate runs once: for active seats, set lab_id from the
// (single) matching lab_members row; for ambiguous cases (multi-lab owner
// with shared invitee), leave NULL so the legacy owner-pooled fallback applies.
{
  const usCols = (sqlite.prepare("PRAGMA table_info(user_seats)").all() as { name: string }[]).map((c) => c.name);
  if (!usCols.includes("lab_id")) {
    try { sqlite.exec("ALTER TABLE user_seats ADD COLUMN lab_id INTEGER"); } catch {}
    // Retroactive populate: active seats with exactly one matching lab_members row.
    try {
      sqlite.exec(`
        UPDATE user_seats
        SET lab_id = (
          SELECT lm.lab_id FROM lab_members lm
          WHERE lm.user_id = user_seats.seat_user_id AND lm.status = 'active'
          LIMIT 1
        )
        WHERE lab_id IS NULL
          AND status = 'active'
          AND seat_user_id IS NOT NULL
          AND (
            SELECT COUNT(*) FROM lab_members lm2
            WHERE lm2.user_id = user_seats.seat_user_id AND lm2.status = 'active'
          ) = 1
      `);
    } catch (e: any) {
      console.warn("[user_seats lab_id retro-populate] failed:", e?.message);
    }
  }
  // Index for the per-lab pending-invite query.
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_user_seats_lab_owner_status ON user_seats(lab_id, owner_user_id, status)"); } catch {}

  // Seat-type split (parking-lot #33 PR 1 foundation). Defaults every
  // existing row to 'active' so behavior is unchanged for current
  // customers. The counting gate (only active seats counted against
  // the tier cap, view-only seats capped per tier with a $99/yr add-on
  // for extras) ships in a later PR; this commit only adds the column
  // so the invite flow and counting logic can reference it cleanly.
  if (!usCols.includes("seat_type")) {
    try { sqlite.exec("ALTER TABLE user_seats ADD COLUMN seat_type TEXT NOT NULL DEFAULT 'active'"); } catch {}
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_user_seats_owner_type_status ON user_seats(owner_user_id, seat_type, status)"); } catch {}
}

// Add VeritaScan item columns if upgrading
const scanItemCols = sqlite.prepare("PRAGMA table_info(veritascan_items)").all() as { name: string }[];
const scanColNames = scanItemCols.map((c) => c.name);
if (!scanColNames.includes("completion_source")) sqlite.exec("ALTER TABLE veritascan_items ADD COLUMN completion_source TEXT DEFAULT 'manual'");
if (!scanColNames.includes("completion_link")) sqlite.exec("ALTER TABLE veritascan_items ADD COLUMN completion_link TEXT");
if (!scanColNames.includes("completion_note")) sqlite.exec("ALTER TABLE veritascan_items ADD COLUMN completion_note TEXT");
// VeritaScan teaching mode (Build #7): per-item instructional note surfaced in
// the read-only Teaching View. Distinct from `notes` (the assessment finding).
if (!scanColNames.includes("teaching_note")) sqlite.exec("ALTER TABLE veritascan_items ADD COLUMN teaching_note TEXT");
// An item assigned to a person on the lab (B6, 2026-11-24; server/inspectionAssign.ts). `owner` stays the
// text every screen and export reads: the typed name on older rows, the person's name while owner_user_id is set.
if (!scanColNames.includes("owner_user_id")) sqlite.exec("ALTER TABLE veritascan_items ADD COLUMN owner_user_id INTEGER");
if (!scanColNames.includes("owner_assigned_at")) sqlite.exec("ALTER TABLE veritascan_items ADD COLUMN owner_assigned_at TEXT");
if (!scanColNames.includes("owner_assigned_by_user_id")) sqlite.exec("ALTER TABLE veritascan_items ADD COLUMN owner_assigned_by_user_id INTEGER");
try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_veritascan_items_owner ON veritascan_items(owner_user_id)"); } catch {}
// A carried answer (B7, 2026-11-24; server/veritascanCarry.ts): the answer copied from an earlier scan waits in
// carried_status while `status` stays Not Assessed, so nothing that reads `status` counts it, until someone reviews it.
for (const [col, type] of [
  ["carried_status", "TEXT"], ["carried_from_scan_id", "INTEGER"], ["carried_from_name", "TEXT"], ["carried_from_date", "TEXT"],
  ["carried_at", "TEXT"], ["carried_by_user_id", "INTEGER"], ["carried_reviewed_at", "TEXT"], ["carried_reviewed_by_user_id", "INTEGER"],
] as const) {
  if (!scanColNames.includes(col)) sqlite.exec(`ALTER TABLE veritascan_items ADD COLUMN ${col} ${type}`);
}

// VeritaScan teaching mode (Build #7): scan-level flags. is_teaching marks a
// scan as a guided teaching example (excluded from nothing; purely additive);
// teaching_intro holds its learning objectives / overview text.
const scanTableCols = (sqlite.prepare("PRAGMA table_info(veritascan_scans)").all() as { name: string }[]).map((c) => c.name);
if (!scanTableCols.includes("is_teaching")) sqlite.exec("ALTER TABLE veritascan_scans ADD COLUMN is_teaching INTEGER NOT NULL DEFAULT 0");
if (!scanTableCols.includes("teaching_intro")) sqlite.exec("ALTER TABLE veritascan_scans ADD COLUMN teaching_intro TEXT");

// VeritaScan Evidence Phase A migration safety net (2026-06-02)
// The three new tables (lab_documents, document_checklist_links,
// lab_document_type_defaults) are created via CREATE TABLE IF NOT EXISTS
// above. The PRAGMA blocks below catch the case where an older Railway
// volume already has the table from a prior deploy but is missing a
// column added later. Per NEW DB TABLE RULE (CLAUDE.md §8).
const labDocCols = (sqlite.prepare("PRAGMA table_info(lab_documents)").all() as { name: string }[]).map(c => c.name);
const labDocColumnDefs: [string, string][] = [
  ["display_label", "TEXT"],
  ["storage_provider", "TEXT"],
  ["version", "TEXT"],
  ["superseded_by_document_id", "INTEGER"],
  ["effective_date", "TEXT"],
  ["review_due_date", "TEXT"],
  ["description", "TEXT"],
  // Wave A1.3 (2026-06-06): per-link owner attestation. Surveyor-
  // defensibility move 2 — the artifact needs to say WHO inside the lab
  // attests that this URL points to the authoritative document, and
  // WHEN they last attested. owner_name is captured at attestation time
  // so future user-record name changes don't rewrite history.
  ["owner_user_id", "INTEGER"],
  ["owner_name", "TEXT"],
  ["owner_attested_at", "TEXT"],
];

// Wave A1.5 (2026-06-06): migration safety net for the new
// lab_document_cross_links table. Per CLAUDE.md §8 NEW DB TABLE RULE.
// The earlier table-create statement lands the full shape on a fresh
// volume; this PRAGMA block fills in any column that was missing on an
// older volume if a prior deploy created the table with a subset.
const labDocXlinkCols = (sqlite.prepare("PRAGMA table_info(lab_document_cross_links)").all() as { name: string }[]).map(c => c.name);
const labDocXlinkColumnDefs: [string, string][] = [
  ["lab_id", "INTEGER NOT NULL DEFAULT 0"],
  ["document_id", "INTEGER NOT NULL DEFAULT 0"],
  ["target_module", "TEXT NOT NULL DEFAULT ''"],
  ["target_entity_id", "INTEGER NOT NULL DEFAULT 0"],
  ["target_entity_label", "TEXT"],
  ["notes", "TEXT"],
  ["linked_at", "TEXT NOT NULL DEFAULT ''"],
  ["linked_by_user_id", "INTEGER NOT NULL DEFAULT 0"],
];
for (const [col, colType] of labDocXlinkColumnDefs) {
  if (!labDocXlinkCols.includes(col)) {
    try { sqlite.exec(`ALTER TABLE lab_document_cross_links ADD COLUMN ${col} ${colType}`); } catch {}
  }
}
for (const [col, type] of labDocColumnDefs) {
  if (!labDocCols.includes(col)) sqlite.exec(`ALTER TABLE lab_documents ADD COLUMN ${col} ${type}`);
}

// Phase B (2026-06-02) schema fix: drop the prior table if it carries the
// pre-Phase-B accreditor column, because the new shape removed accreditor.
// Safe because Phase A landed an empty table in prod that nothing yet
// references. The CREATE TABLE above re-creates the correct shape on this
// same boot pass.
const docLinkColsRaw = sqlite.prepare("PRAGMA table_info(document_checklist_links)").all() as { name: string }[];
const docLinkCols = docLinkColsRaw.map(c => c.name);
if (docLinkCols.includes("accreditor")) {
  sqlite.exec("DROP TABLE document_checklist_links");
  // Re-create with the new shape so we do not need a second boot pass.
  sqlite.exec(`CREATE TABLE document_checklist_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL,
    checklist_item_id INTEGER NOT NULL,
    notes TEXT,
    linked_by_user_id INTEGER NOT NULL,
    linked_at TEXT NOT NULL,
    UNIQUE(document_id, checklist_item_id)
  )`);
}
const docLinkColsFinal = (sqlite.prepare("PRAGMA table_info(document_checklist_links)").all() as { name: string }[]).map(c => c.name);
if (!docLinkColsFinal.includes("notes")) sqlite.exec("ALTER TABLE document_checklist_links ADD COLUMN notes TEXT");

const docDefaultsCols = (sqlite.prepare("PRAGMA table_info(lab_document_type_defaults)").all() as { name: string }[]).map(c => c.name);
if (!docDefaultsCols.includes("default_review_days")) sqlite.exec("ALTER TABLE lab_document_type_defaults ADD COLUMN default_review_days INTEGER");

// ── VeritaShift Scheduler (Phase 1: shift-level coverage; competency OFF) ──
// Brand-new tables, keyed by the main labs.id (labScopeMiddleware scope).
// `department` is nullable now; it is only populated when a lab turns on the
// future competency-specific-scheduling toggle. schedule_assignments.staff_employee_id
// is a plain integer (VeritaStaff staff_employees.id) resolved via
// owner -> staff_labs -> staff_employees; no hard FK across the two lab models.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS schedule_shift_defs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    min_staff INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS schedule_periods (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    published_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS schedule_assignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    period_id INTEGER NOT NULL,
    staff_employee_id INTEGER NOT NULL,
    shift_def_id INTEGER NOT NULL,
    work_date TEXT NOT NULL,
    department TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sched_shiftdefs_lab ON schedule_shift_defs(lab_id);
  CREATE INDEX IF NOT EXISTS idx_sched_periods_lab ON schedule_periods(lab_id);
  CREATE INDEX IF NOT EXISTS idx_sched_assign_period ON schedule_assignments(period_id);
  CREATE INDEX IF NOT EXISTS idx_sched_assign_lab ON schedule_assignments(lab_id);
  -- Phase 3 (department/bench-level coverage). Per-lab opt-in; OFF by default so
  -- the shipped shift-level scheduler is unchanged. When on, a shift can require
  -- a minimum number of staff PER department, and coverage gaps are computed per
  -- (date, shift, department) using schedule_assignments.department.
  CREATE TABLE IF NOT EXISTS schedule_settings (
    lab_id INTEGER PRIMARY KEY,
    department_coverage INTEGER NOT NULL DEFAULT 0,
    competency_aware_coverage INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT
  );
  CREATE TABLE IF NOT EXISTS schedule_shift_dept_requirements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    shift_def_id INTEGER NOT NULL,
    department TEXT NOT NULL,
    min_staff INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sched_deptreq_lab ON schedule_shift_dept_requirements(lab_id);
  CREATE INDEX IF NOT EXISTS idx_sched_deptreq_shift ON schedule_shift_dept_requirements(shift_def_id);
`);
// Column guards (NEW DB TABLE RULE): literal per-table so the migration audit
// sees them, and so an older partial table on the live volume gets its columns.
const schedShiftCols = (sqlite.prepare("PRAGMA table_info(schedule_shift_defs)").all() as { name: string }[]).map(c => c.name);
if (!schedShiftCols.includes("min_staff")) sqlite.exec("ALTER TABLE schedule_shift_defs ADD COLUMN min_staff INTEGER NOT NULL DEFAULT 1");
if (!schedShiftCols.includes("sort_order")) sqlite.exec("ALTER TABLE schedule_shift_defs ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0");
if (!schedShiftCols.includes("active")) sqlite.exec("ALTER TABLE schedule_shift_defs ADD COLUMN active INTEGER NOT NULL DEFAULT 1");
const schedPeriodCols = (sqlite.prepare("PRAGMA table_info(schedule_periods)").all() as { name: string }[]).map(c => c.name);
if (!schedPeriodCols.includes("status")) sqlite.exec("ALTER TABLE schedule_periods ADD COLUMN status TEXT NOT NULL DEFAULT 'draft'");
if (!schedPeriodCols.includes("published_at")) sqlite.exec("ALTER TABLE schedule_periods ADD COLUMN published_at TEXT");
const schedAssignCols = (sqlite.prepare("PRAGMA table_info(schedule_assignments)").all() as { name: string }[]).map(c => c.name);
if (!schedAssignCols.includes("department")) sqlite.exec("ALTER TABLE schedule_assignments ADD COLUMN department TEXT");
const schedSettingsCols = (sqlite.prepare("PRAGMA table_info(schedule_settings)").all() as { name: string }[]).map(c => c.name);
if (!schedSettingsCols.includes("department_coverage")) sqlite.exec("ALTER TABLE schedule_settings ADD COLUMN department_coverage INTEGER NOT NULL DEFAULT 0");
if (!schedSettingsCols.includes("competency_aware_coverage")) sqlite.exec("ALTER TABLE schedule_settings ADD COLUMN competency_aware_coverage INTEGER NOT NULL DEFAULT 0");
const schedDeptReqCols = (sqlite.prepare("PRAGMA table_info(schedule_shift_dept_requirements)").all() as { name: string }[]).map(c => c.name);
if (!schedDeptReqCols.includes("min_staff")) sqlite.exec("ALTER TABLE schedule_shift_dept_requirements ADD COLUMN min_staff INTEGER NOT NULL DEFAULT 1");

// Add specimen_info column to competency_assessment_items if upgrading
const compItemCols = sqlite.prepare("PRAGMA table_info(competency_assessment_items)").all() as { name: string }[];
const compItemColNames = compItemCols.map((c) => c.name);
if (!compItemColNames.includes("specimen_info")) sqlite.exec("ALTER TABLE competency_assessment_items ADD COLUMN specimen_info TEXT");

// Add new element-specific columns to competency_assessment_items (VeritaComp redesign)
const newCompItemCols: [string, string][] = [
  ["element_number", "INTEGER"],
  ["method_group_name", "TEXT"],
  ["el1_specimen_id", "TEXT"],
  ["el1_observer_initials", "TEXT"],
  ["el2_evidence", "TEXT"],
  ["el2_date", "TEXT"],
  ["el3_qc_date", "TEXT"],
  ["el4_date_observed", "TEXT"],
  ["el4_observer_initials", "TEXT"],
  ["el5_sample_type", "TEXT"],
  ["el5_sample_id", "TEXT"],
  ["el5_acceptable", "INTEGER"],
  ["el6_quiz_id", "TEXT"],
  ["el6_score", "INTEGER"],
  ["el6_date_taken", "TEXT"],
  ["waived_instrument", "TEXT"],
  ["waived_test", "TEXT"],
  ["waived_method_number", "INTEGER"],
  ["waived_evidence", "TEXT"],
  ["waived_date", "TEXT"],
  ["waived_initials", "TEXT"],
  ["waived_specimens_json", "TEXT"],
  ["nt_item_label", "TEXT"],
  ["nt_item_description", "TEXT"],
  ["nt_date_met", "TEXT"],
  ["nt_employee_initials", "TEXT"],
  ["nt_supervisor_initials", "TEXT"],
  // Per-element N/A toggle + required justification (VeritaComp N/A support)
  ["el1_na", "INTEGER"],
  ["el1_na_justification", "TEXT"],
  ["el2_na", "INTEGER"],
  ["el2_na_justification", "TEXT"],
  ["el3_na", "INTEGER"],
  ["el3_na_justification", "TEXT"],
  ["el4_na", "INTEGER"],
  ["el4_na_justification", "TEXT"],
  ["el5_na", "INTEGER"],
  ["el5_na_justification", "TEXT"],
  ["el6_na", "INTEGER"],
  ["el6_na_justification", "TEXT"],
  // NYS CLEP 8-element competency (10 NYCRR 58-1.2(d), HR S8). Elements 7 and 8
  // are appended only for labs with primary_regime='NYS-CLEP'; on CLIA labs
  // these columns stay null. El7 = Safe Work Practices (HR S8(d), observer +
  // date, mirrors el4). El8 = Delegated Supervisory Functions (HR S8(i)).
  ["el7_date_observed", "TEXT"],
  ["el7_observer_initials", "TEXT"],
  ["el7_na", "INTEGER"],
  ["el7_na_justification", "TEXT"],
  ["el8_function_assessed", "TEXT"],
  ["el8_date", "TEXT"],
  ["el8_na", "INTEGER"],
  ["el8_na_justification", "TEXT"],
  // Employee-centric competency (2026-09-27): items on employee-per-cycle records
  // key by the TEST SYSTEM = VeritaMap instrument, not a hand-built method group.
  // Nullable; legacy program-based items leave it null (they use method_group_id).
  ["instrument_id", "INTEGER"],
  // Per-method sign-off (2026-10-13, Michael Q158 = 1): the items a method was signed on point at that sign-off and are
  // frozen. NULL = the working set still being entered for the method's next competency.
  ["signoff_id", "INTEGER"],
  // Element 5 with more than one blind / PT sample (2026-10-30, Michael Q71 = 1): the full list as JSON when there is
  // more than one; sample 1 also stays in el5_sample_type / el5_sample_id / el5_acceptable (shared/competencyEl5Samples.ts).
  ["el5_samples_json", "TEXT"],
  // B5 (signatures mock 2, 2026-11-27; shared/competencyObservation.ts): the observer signs Elements 1 and 4. Element 1 gets
  // its own date observed; observer_sign_required is 1 on an entry made after this went live (NULL on every row before, which
  // stays as recorded, Q2 = 1); observer_signature_id names the observer's signature (competency_observation_signatures).
  ["el1_date_observed", "TEXT"],
  ["observer_sign_required", "INTEGER"],
  ["observer_signature_id", "INTEGER"],
];
for (const [col, colType] of newCompItemCols) {
  if (!compItemColNames.includes(col)) {
    try { sqlite.exec(`ALTER TABLE competency_assessment_items ADD COLUMN ${col} ${colType}`); } catch {}
  }
}

// Employee-centric competency (2026-09-27): a per-lab implicit "Competency"
// program holds employee-per-cycle records (auto-created, hidden from the program
// list). Flag it so it is excluded from the program picker and can be resolved.
try { sqlite.exec("ALTER TABLE competency_programs ADD COLUMN is_implicit INTEGER NOT NULL DEFAULT 0"); } catch {}

// New-hire evaluations (2026-10-16, Sampson REQ-076): a non-technical program marked record_kind 'evaluation' is a
// 30/60/90-day evaluation titled Evaluation, not Competency (shared/competencyEvaluation.ts). Every existing program
// is a competency.
{
  const cols = (sqlite.prepare("PRAGMA table_info(competency_programs)").all() as Array<{ name: string }>).map((c) => c.name);
  if (!cols.includes("record_kind")) {
    try { sqlite.exec("ALTER TABLE competency_programs ADD COLUMN record_kind TEXT NOT NULL DEFAULT 'competency'"); } catch {}
  }
}

// Evaluation stages (2026-10-19, Sampson REQ-076): an evaluation checklist item may belong to the 30, 60 or 90-day
// evaluation only (shared/competencyChecklist.ts checklistItemsForType). NULL = every stage, which is what every
// existing item means.
{
  const cols = (sqlite.prepare("PRAGMA table_info(competency_checklist_items)").all() as Array<{ name: string }>).map((c) => c.name);
  if (!cols.includes("stage")) {
    try { sqlite.exec("ALTER TABLE competency_checklist_items ADD COLUMN stage TEXT"); } catch {}
  }
}

// Checklist item pictures (2026-10-28, BUG-114, RFGH Brandy Morgan: Gram stain slides on a MediaLab checklist). One
// picture per item, stored once per lab by its SHA-256 (server/competencyChecklistImages.ts) and referenced by id, so
// the assessments that snapshot an item (competency_assessment_items.nt_item_image_id) share it rather than copy it.
// A stored picture is never changed or deleted while referenced; a new picture is a new row.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS competency_checklist_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    data_url TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (lab_id, sha256)
  )
`);
{
  const imgCols = (sqlite.prepare("PRAGMA table_info(competency_checklist_images)").all() as Array<{ name: string }>).map((c) => c.name);
  for (const [col, colType] of [["lab_id", "INTEGER"], ["sha256", "TEXT"], ["data_url", "TEXT"], ["created_at", "TEXT"]] as const) {
    if (!imgCols.includes(col)) {
      try { sqlite.exec(`ALTER TABLE competency_checklist_images ADD COLUMN ${col} ${colType}`); } catch {}
    }
  }
  const itemCols = (sqlite.prepare("PRAGMA table_info(competency_checklist_items)").all() as Array<{ name: string }>).map((c) => c.name);
  if (!itemCols.includes("image_id")) {
    try { sqlite.exec("ALTER TABLE competency_checklist_items ADD COLUMN image_id INTEGER"); } catch {}
  }
  const aiCols = (sqlite.prepare("PRAGMA table_info(competency_assessment_items)").all() as Array<{ name: string }>).map((c) => c.name);
  if (!aiCols.includes("nt_item_image_id")) {
    try { sqlite.exec("ALTER TABLE competency_assessment_items ADD COLUMN nt_item_image_id INTEGER"); } catch {}
  }
}

// Not applicable on one program (2026-10-28, BUG-115, RFGH Brandy Morgan: "To mark an employee N/A for something they
// do not perform ... how do I do so without inactivating them mistakenly?"). Every program lists every active person in
// the lab; a row here takes one person off ONE program (no "Not assessed", not offered for a new assessment) without
// touching competency_employees.status or VeritaStaff. Deleting the row makes the program apply to them again.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS competency_program_not_applicable (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    program_id INTEGER NOT NULL,
    employee_id INTEGER NOT NULL,
    reason TEXT,
    marked_by_user_id INTEGER,
    marked_at TEXT NOT NULL,
    UNIQUE (program_id, employee_id)
  )
`);
{
  const naCols = (sqlite.prepare("PRAGMA table_info(competency_program_not_applicable)").all() as Array<{ name: string }>).map((c) => c.name);
  for (const [col, colType] of [["program_id", "INTEGER"], ["employee_id", "INTEGER"], ["reason", "TEXT"], ["marked_by_user_id", "INTEGER"], ["marked_at", "TEXT"]] as const) {
    if (!naCols.includes(col)) {
      try { sqlite.exec(`ALTER TABLE competency_program_not_applicable ADD COLUMN ${col} ${colType}`); } catch {}
    }
  }
}

// Per-method competency sign-off (2026-10-13, Michael Q156/Q158): one row per person, per method (instrument), per
// competency (initial, 6-month, first annual, annual). Signing freezes that method's items (items.signoff_id); the
// person's other methods stay open. revoked_at reopens the method (Unlock). The signer is a VeritaStaff person whose
// role qualifies for the method's complexity (shared/competencySignoff.ts); name and role are kept as signed.
sqlite.exec(`CREATE TABLE IF NOT EXISTS competency_method_signoffs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lab_id INTEGER NOT NULL,
  staff_employee_id INTEGER NOT NULL,
  instrument_id INTEGER NOT NULL,
  assessment_id INTEGER,
  milestone TEXT NOT NULL,
  signed_date TEXT NOT NULL,
  signer_staff_employee_id INTEGER,
  signer_name TEXT NOT NULL,
  signer_role TEXT NOT NULL,
  signer_initials TEXT,
  complexity TEXT,
  documentation TEXT,
  signed_by_user_id INTEGER,
  revoked_at TEXT,
  revoked_by_user_id INTEGER,
  created_at TEXT NOT NULL
)`);
{
  const cmsCols = (sqlite.prepare("PRAGMA table_info(competency_method_signoffs)").all() as any[]).map((c: any) => c.name);
  const cmsGuard = (name: string, decl: string) => { if (!cmsCols.includes(name)) { try { sqlite.exec(`ALTER TABLE competency_method_signoffs ADD COLUMN ${decl}`); } catch {} } };
  cmsGuard("assessment_id", "assessment_id INTEGER");
  cmsGuard("signer_staff_employee_id", "signer_staff_employee_id INTEGER");
  cmsGuard("signer_initials", "signer_initials TEXT");
  cmsGuard("complexity", "complexity TEXT");
  cmsGuard("documentation", "documentation TEXT");
  cmsGuard("signed_by_user_id", "signed_by_user_id INTEGER");
  cmsGuard("revoked_at", "revoked_at TEXT");
  cmsGuard("revoked_by_user_id", "revoked_by_user_id INTEGER");
  // BUG-051 (2026-10-14): the Overall Determination the whole-record form had. NULL on rows signed before this
  // reads as pass (they could only be signed with every element complete). Fail / remediation carry an action plan.
  cmsGuard("determination", "determination TEXT");
  cmsGuard("remediation_plan", "remediation_plan TEXT");
  cmsGuard("remediation_target_date", "remediation_target_date TEXT");
  // B5 (signatures mock 2, 2026-11-27): the evaluator signs as themselves (server/eSignature.ts verifySigner), so the row keeps the
  // typed name, how it was signed and when; or it is a sign-off from paper entered later by someone else (Q1 = 1), with where the
  // paper is and who recorded it (recorded_by_user_id, created_at). record_fingerprint is the server's SHA-256 of the frozen entries.
  // Unlock keeps its reason. A row with none of these was recorded before this build and prints so.
  cmsGuard("typed_name", "typed_name TEXT");
  cmsGuard("signed_with", "signed_with TEXT");
  cmsGuard("signed_with_provider", "signed_with_provider TEXT");
  cmsGuard("signed_at", "signed_at TEXT");
  cmsGuard("from_paper", "from_paper INTEGER");
  cmsGuard("paper_location", "paper_location TEXT");
  cmsGuard("recorded_by_user_id", "recorded_by_user_id INTEGER");
  cmsGuard("record_fingerprint", "record_fingerprint TEXT");
  cmsGuard("revoke_reason", "revoke_reason TEXT");
  // B22 (owner decision 2026-12-02, option 1): a method's linked VeritaDC procedures the person hadn't signed at their current version
  // when the method was signed off (JSON list), and who acknowledged that warning and when. NULL when there was nothing to acknowledge.
  cmsGuard("sop_unsigned_json", "sop_unsigned_json TEXT");
  cmsGuard("sop_ack_by_user_id", "sop_ack_by_user_id INTEGER");
  cmsGuard("sop_ack_at", "sop_ack_at TEXT");
  // B16a: an initial sign-off made while the person's training checklist for the method wasn't complete (JSON: where the training
  // stood), and who acknowledged that warning and when. NULL when there was nothing to acknowledge.
  cmsGuard("training_unfinished_json", "training_unfinished_json TEXT");
  cmsGuard("training_ack_by_user_id", "training_ack_by_user_id INTEGER");
  cmsGuard("training_ack_at", "training_ack_at TEXT");
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_cms_lab_emp_inst ON competency_method_signoffs(lab_id, staff_employee_id, instrument_id)"); } catch {}
}
// B16a: a training checklist for each method, written by a VeritaComp editor as ordered items (server/competencyTraining.ts).
// Versioned the way VeritaMaintain's checklists are (equipment_checklist_versions / _steps): saving makes a new version and never
// changes an old one, so a training already under way keeps the version it started on. instrument_id is the method's lead analyzer
// when the version was written and instrument_ids every analyzer of the method then ("12,13"), so a lab-chosen group's checklist
// stays on each analyzer if the group is split.
sqlite.exec(`CREATE TABLE IF NOT EXISTS competency_training_checklist_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lab_id INTEGER NOT NULL,
  instrument_id INTEGER NOT NULL,
  instrument_ids TEXT,
  version_no INTEGER NOT NULL,
  change_note TEXT,
  created_by_user_id INTEGER,
  created_by_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
sqlite.exec(`CREATE TABLE IF NOT EXISTS competency_training_checklist_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lab_id INTEGER NOT NULL,
  version_id INTEGER NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  item_text TEXT NOT NULL
)`);
// A person's training on a method: the checklist version it started on, each item marked done (competency_training_item_marks: the
// date and who trained), then the trainer and the trainee each sign as themselves (server/eSignature.ts verifySigner, purposes
// competency_training_trainer and competency_training_trainee). Once either has signed the marks can't change.
sqlite.exec(`CREATE TABLE IF NOT EXISTS competency_trainings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lab_id INTEGER NOT NULL,
  staff_employee_id INTEGER NOT NULL,
  instrument_id INTEGER NOT NULL,
  instrument_ids TEXT,
  version_id INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  started_by_user_id INTEGER,
  trainer_staff_employee_id INTEGER,
  trainer_name TEXT,
  trainer_role TEXT,
  trainer_typed_name TEXT,
  trainer_user_id INTEGER,
  trainer_signed_with TEXT,
  trainer_signed_with_provider TEXT,
  trainer_signed_at TEXT,
  trainee_name TEXT,
  trainee_typed_name TEXT,
  trainee_user_id INTEGER,
  trainee_signed_with TEXT,
  trainee_signed_with_provider TEXT,
  trainee_signed_at TEXT,
  completed_at TEXT
)`);
sqlite.exec(`CREATE TABLE IF NOT EXISTS competency_training_item_marks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lab_id INTEGER NOT NULL,
  training_id INTEGER NOT NULL,
  item_id INTEGER NOT NULL,
  done_on TEXT NOT NULL,
  trainer_staff_employee_id INTEGER,
  trainer_name TEXT,
  marked_by_user_id INTEGER,
  marked_at TEXT NOT NULL
)`);
{
  // Columns added to these tables after their first version join here, guarded, so a database made before them gains them.
  const guardFor = (table: string, cols: string[]) =>
    (name: string, decl: string) => { if (!cols.includes(name)) { try { sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${decl}`); } catch { /* already there */ } } };
  const colsOf = (rows: any[]) => rows.map((c: any) => c.name as string);
  const ctvGuard = guardFor("competency_training_checklist_versions", colsOf(sqlite.prepare("PRAGMA table_info(competency_training_checklist_versions)").all() as any[]));
  ctvGuard("instrument_ids", "instrument_ids TEXT");
  ctvGuard("change_note", "change_note TEXT");
  ctvGuard("created_by_user_id", "created_by_user_id INTEGER");
  ctvGuard("created_by_name", "created_by_name TEXT");
  ctvGuard("created_at", "created_at TEXT");
  const ctiGuard = guardFor("competency_training_checklist_items", colsOf(sqlite.prepare("PRAGMA table_info(competency_training_checklist_items)").all() as any[]));
  ctiGuard("position", "position INTEGER NOT NULL DEFAULT 0");
  const ctGuard = guardFor("competency_trainings", colsOf(sqlite.prepare("PRAGMA table_info(competency_trainings)").all() as any[]));
  for (const [name, decl] of [
    ["instrument_ids", "TEXT"], ["started_by_user_id", "INTEGER"],
    ["trainer_staff_employee_id", "INTEGER"], ["trainer_name", "TEXT"], ["trainer_role", "TEXT"], ["trainer_typed_name", "TEXT"], ["trainer_user_id", "INTEGER"],
    ["trainer_signed_with", "TEXT"], ["trainer_signed_with_provider", "TEXT"], ["trainer_signed_at", "TEXT"],
    ["trainee_name", "TEXT"], ["trainee_typed_name", "TEXT"], ["trainee_user_id", "INTEGER"],
    ["trainee_signed_with", "TEXT"], ["trainee_signed_with_provider", "TEXT"], ["trainee_signed_at", "TEXT"], ["completed_at", "TEXT"],
  ]) ctGuard(name, `${name} ${decl}`);
  const ctmGuard = guardFor("competency_training_item_marks", colsOf(sqlite.prepare("PRAGMA table_info(competency_training_item_marks)").all() as any[]));
  ctmGuard("trainer_staff_employee_id", "trainer_staff_employee_id INTEGER");
  ctmGuard("trainer_name", "trainer_name TEXT");
  ctmGuard("marked_by_user_id", "marked_by_user_id INTEGER");
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_ctv_lab_inst ON competency_training_checklist_versions(lab_id, instrument_id)"); } catch {}
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_cti_version ON competency_training_checklist_items(version_id, position)"); } catch {}
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_ct_lab_emp ON competency_trainings(lab_id, staff_employee_id)"); } catch {}
  try { sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_ct_lab_emp_inst ON competency_trainings(lab_id, staff_employee_id, instrument_id)"); } catch {}
  try { sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_ctm_training_item ON competency_training_item_marks(training_id, item_id)"); } catch {}
}
// B22 (owner decision 2026-12-02, option 1): the VeritaDC documents behind a method's competency (server/competencyMethodDocuments.ts).
// One row per analyzer, as a group sign-off is, so a group's link stays on each analyzer if the group is split. Unlinking sets
// removed_at and keeps the row; it never touches a read-and-sign signature. The people who hold the method's competency owe the
// documents through VeritaDC's own read-and-sign rule (policy_read_sign_assignments, target_type 'competency').
sqlite.exec(`CREATE TABLE IF NOT EXISTS competency_method_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lab_id INTEGER NOT NULL,
  instrument_id INTEGER NOT NULL,
  document_id INTEGER NOT NULL,
  linked_by_user_id INTEGER,
  linked_at TEXT NOT NULL DEFAULT (datetime('now')),
  removed_at TEXT,
  removed_by_user_id INTEGER
)`);
{
  const cmdCols = (sqlite.prepare("PRAGMA table_info(competency_method_documents)").all() as any[]).map((c: any) => c.name);
  const cmdGuard = (name: string, decl: string) => { if (!cmdCols.includes(name)) { try { sqlite.exec(`ALTER TABLE competency_method_documents ADD COLUMN ${decl}`); } catch {} } };
  cmdGuard("linked_by_user_id", "linked_by_user_id INTEGER");
  cmdGuard("linked_at", "linked_at TEXT");
  cmdGuard("removed_at", "removed_at TEXT");
  cmdGuard("removed_by_user_id", "removed_by_user_id INTEGER");
  try { sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_cmd_active ON competency_method_documents(lab_id, instrument_id, document_id) WHERE removed_at IS NULL"); } catch {}
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_cmd_lab_doc ON competency_method_documents(lab_id, document_id)"); } catch {}
}
// B5 (signatures mock 2, 2026-11-27): the observer's signature on Element 1 or Element 4, one row per observation, signed as
// themselves (several at once under one signature, each its own row and audit row). signed_content is what was signed
// (shared/competencyObservation.ts observationContent); the item points at its row through observer_signature_id, and a change
// to the entry after signing leaves the row on file and no longer holding, so the observer signs again.
sqlite.exec(`CREATE TABLE IF NOT EXISTS competency_observation_signatures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lab_id INTEGER NOT NULL,
  staff_employee_id INTEGER NOT NULL,
  instrument_id INTEGER NOT NULL,
  assessment_id INTEGER,
  item_id INTEGER,
  element_number INTEGER NOT NULL,
  signed_content TEXT NOT NULL,
  watched TEXT,
  date_observed TEXT NOT NULL,
  result TEXT NOT NULL,
  observer_staff_employee_id INTEGER NOT NULL,
  observer_name TEXT NOT NULL,
  observer_role TEXT,
  typed_name TEXT NOT NULL,
  signed_by_user_id INTEGER NOT NULL,
  signed_at TEXT NOT NULL,
  signed_with TEXT,
  signed_with_provider TEXT,
  created_at TEXT NOT NULL
)`);
{
  // Columns added to the table after its first version join here, guarded, so a database made before them gains them.
  const cosCols = (sqlite.prepare("PRAGMA table_info(competency_observation_signatures)").all() as any[]).map((c: any) => c.name);
  const cosGuard = (name: string, decl: string) => { if (!cosCols.includes(name)) { try { sqlite.exec(`ALTER TABLE competency_observation_signatures ADD COLUMN ${decl}`); } catch { /* already there */ } } };
  cosGuard("signed_with", "signed_with TEXT");
  cosGuard("signed_with_provider", "signed_with_provider TEXT");
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_cos_lab_emp ON competency_observation_signatures(lab_id, staff_employee_id)"); } catch {}
}
// B20 (owner decision 2026-12-02, option 1): competency assessors assigned to an employee (staff_employee_id), one row per assessor
// and scope: instrument_id NULL = every method of the person's, otherwise one method (any analyzer of a lab-chosen group names the
// group). With rows for a method, only an assigned assessor or the laboratory director or designee signs that person's direct
// observations and method sign-off for it (shared/competencyAssessors.ts); with none, today's rule stands. A change replaces the
// person's set and writes one audit_log row (entity_type competency_assessors) with the set before and after.
sqlite.exec(`CREATE TABLE IF NOT EXISTS competency_assessor_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lab_id INTEGER NOT NULL,
  staff_employee_id INTEGER NOT NULL,
  assessor_staff_employee_id INTEGER NOT NULL,
  instrument_id INTEGER,
  assigned_by_user_id INTEGER,
  created_at TEXT NOT NULL
)`);
{
  // Columns added to the table after its first version join here, guarded, so a database made before them gains them.
  const caaCols = (sqlite.prepare("PRAGMA table_info(competency_assessor_assignments)").all() as any[]).map((c: any) => c.name);
  const caaGuard = (name: string, decl: string) => { if (!caaCols.includes(name)) { try { sqlite.exec(`ALTER TABLE competency_assessor_assignments ADD COLUMN ${decl}`); } catch { /* already there */ } } };
  caaGuard("assigned_by_user_id", "assigned_by_user_id INTEGER");
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_caa_lab_emp ON competency_assessor_assignments(lab_id, staff_employee_id)"); } catch {}
}
// NYS CLEP PR 3 (Michael 2026-12-17, Q59 = 1): New York certificates of qualification (10 NYCRR Subpart 58-6) held by people on a
// NYS-CLEP lab's VeritaStaff roster. One row per certificate: LD (laboratory director, 58-6.2) or TD (technical director, 58-6.4,
// with its categories as a JSON array of 58-6.4(f) paragraph numbers). Dates are the certificate's own, typed by the lab. A row is
// never deleted: removing one keeps it with who, when and why (removed_*). Status is worked out when read (shared/nysCq.ts).
sqlite.exec(`CREATE TABLE IF NOT EXISTS nys_cq_certificates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lab_id INTEGER NOT NULL,
  staff_employee_id INTEGER NOT NULL,
  cq_type TEXT NOT NULL,
  certificate_number TEXT,
  issued_date TEXT,
  expiration_date TEXT NOT NULL,
  categories_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  created_by_user_id INTEGER,
  created_at TEXT NOT NULL,
  updated_by_user_id INTEGER,
  updated_at TEXT,
  removed_at TEXT,
  removed_by_user_id INTEGER,
  removed_reason TEXT
)`);
{
  // Columns added after the table's first version join here, guarded, so a database made before them gains them.
  const nysCqCols = (sqlite.prepare("PRAGMA table_info(nys_cq_certificates)").all() as any[]).map((c: any) => c.name);
  const nysCqGuard = (name: string, decl: string) => { if (!nysCqCols.includes(name)) { try { sqlite.exec(`ALTER TABLE nys_cq_certificates ADD COLUMN ${decl}`); } catch { /* already there */ } } };
  nysCqGuard("certificate_number", "certificate_number TEXT");
  nysCqGuard("issued_date", "issued_date TEXT");
  nysCqGuard("categories_json", "categories_json TEXT NOT NULL DEFAULT '[]'");
  nysCqGuard("notes", "notes TEXT");
  nysCqGuard("created_by_user_id", "created_by_user_id INTEGER");
  nysCqGuard("updated_by_user_id", "updated_by_user_id INTEGER");
  nysCqGuard("updated_at", "updated_at TEXT");
  nysCqGuard("removed_at", "removed_at TEXT");
  nysCqGuard("removed_by_user_id", "removed_by_user_id INTEGER");
  nysCqGuard("removed_reason", "removed_reason TEXT");
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_nys_cq_lab ON nys_cq_certificates(lab_id, staff_employee_id)"); } catch {}
}
// NYS CLEP PR 4 (Michael 2026-12-18, Q78 = 1): what a NYS-CLEP lab enters for each person on New York's Facility Personnel Form
// (DOH 709), beyond what VeritaStaff already holds. One row per roster person (staff_employee_id). Coded values are NYS's own
// codes (shared/nysFpf.ts). supervisory and department NULL mean "use the default" (CLIA roles; assigned analyzers' categories).
// The six shifts are 0/1. server/nysFpf.ts writes it; the form is filled in place by server/nysFpfWorkbook.ts.
sqlite.exec(`CREATE TABLE IF NOT EXISTS staff_nys_fpf (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lab_id INTEGER NOT NULL,
  staff_employee_id INTEGER NOT NULL,
  degree TEXT,
  major TEXT,
  degree_year INTEGER,
  education_location TEXT,
  years_experience TEXT,
  fpf_job_title TEXT,
  supervisory TEXT,
  department TEXT,
  shift_wd_day INTEGER NOT NULL DEFAULT 0,
  shift_wd_evening INTEGER NOT NULL DEFAULT 0,
  shift_wd_night INTEGER NOT NULL DEFAULT 0,
  shift_we_day INTEGER NOT NULL DEFAULT 0,
  shift_we_evening INTEGER NOT NULL DEFAULT 0,
  shift_we_night INTEGER NOT NULL DEFAULT 0,
  employment_hours TEXT,
  nys_license_type TEXT,
  nys_license_number TEXT,
  updated_by_user_id INTEGER,
  updated_at TEXT
)`);
{
  // Columns added after the table's first version join here, guarded, so a database made before them gains them.
  const fpfCols = (sqlite.prepare("PRAGMA table_info(staff_nys_fpf)").all() as any[]).map((c: any) => c.name);
  const fpfGuard = (name: string, decl: string) => { if (!fpfCols.includes(name)) { try { sqlite.exec(`ALTER TABLE staff_nys_fpf ADD COLUMN ${decl}`); } catch { /* already there */ } } };
  fpfGuard("degree", "degree TEXT");
  fpfGuard("major", "major TEXT");
  fpfGuard("degree_year", "degree_year INTEGER");
  fpfGuard("education_location", "education_location TEXT");
  fpfGuard("years_experience", "years_experience TEXT");
  fpfGuard("fpf_job_title", "fpf_job_title TEXT");
  fpfGuard("supervisory", "supervisory TEXT");
  fpfGuard("department", "department TEXT");
  fpfGuard("shift_wd_day", "shift_wd_day INTEGER NOT NULL DEFAULT 0");
  fpfGuard("shift_wd_evening", "shift_wd_evening INTEGER NOT NULL DEFAULT 0");
  fpfGuard("shift_wd_night", "shift_wd_night INTEGER NOT NULL DEFAULT 0");
  fpfGuard("shift_we_day", "shift_we_day INTEGER NOT NULL DEFAULT 0");
  fpfGuard("shift_we_evening", "shift_we_evening INTEGER NOT NULL DEFAULT 0");
  fpfGuard("shift_we_night", "shift_we_night INTEGER NOT NULL DEFAULT 0");
  fpfGuard("employment_hours", "employment_hours TEXT");
  fpfGuard("nys_license_type", "nys_license_type TEXT");
  fpfGuard("nys_license_number", "nys_license_number TEXT");
  fpfGuard("updated_by_user_id", "updated_by_user_id INTEGER");
  fpfGuard("updated_at", "updated_at TEXT");
  try { sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_nys_fpf_emp ON staff_nys_fpf(staff_employee_id)"); } catch {}
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_staff_nys_fpf_lab ON staff_nys_fpf(lab_id)"); } catch {}
}
// Past competency dates loaded from a lab's own records (Michael 2026-11-04, Q164 = 1): a person, a method, a date and who evaluated it.
// Read as imported history (loadImportedHistory): a live per-method sign-off always wins. One row per analyzer in a method group; the others
// point at the first through group_history_id. Removed rows are kept and marked, so the record of what was loaded stays.
sqlite.exec(`CREATE TABLE IF NOT EXISTS competency_method_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lab_id INTEGER NOT NULL,
  staff_employee_id INTEGER NOT NULL,
  instrument_id INTEGER NOT NULL,
  milestone TEXT NOT NULL,
  completed_date TEXT NOT NULL,
  evaluator_name TEXT,
  source TEXT NOT NULL DEFAULT 'bulk_import',
  group_history_id INTEGER,
  created_by_user_id INTEGER,
  created_at TEXT NOT NULL,
  removed_at TEXT,
  removed_by_user_id INTEGER
)`);
{
  const cmhCols = (sqlite.prepare("PRAGMA table_info(competency_method_history)").all() as any[]).map((c: any) => c.name);
  const cmhGuard = (name: string, decl: string) => { if (!cmhCols.includes(name)) { try { sqlite.exec(`ALTER TABLE competency_method_history ADD COLUMN ${decl}`); } catch { /* already there */ } } };
  cmhGuard("evaluator_name", "evaluator_name TEXT");
  cmhGuard("source", "source TEXT NOT NULL DEFAULT 'bulk_import'");
  cmhGuard("group_history_id", "group_history_id INTEGER");
  cmhGuard("created_by_user_id", "created_by_user_id INTEGER");
  cmhGuard("removed_at", "removed_at TEXT");
  cmhGuard("removed_by_user_id", "removed_by_user_id INTEGER");
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_cmh_lab_emp_inst ON competency_method_history(lab_id, staff_employee_id, instrument_id)"); } catch { /* already there */ }
}
// Lab-chosen method grouping (2026-10-14, Michael Q166/Q168 = 1): analyzers the lab says need no new or unique skills
// share one competency and one sign-off. An analyzer is in at most one group (UNIQUE lab_id, instrument_id). A group
// sign-off writes one competency_method_signoffs row per analyzer: the lead row (lowest instrument id) holds the frozen
// items, the others point at it through group_signoff_id, so splitting a group keeps every analyzer's history. Pairs the
// lab chose to keep separate are remembered so they are not suggested again.
sqlite.exec(`CREATE TABLE IF NOT EXISTS competency_instrument_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lab_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  created_by_user_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
sqlite.exec(`CREATE TABLE IF NOT EXISTS competency_instrument_group_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL,
  lab_id INTEGER NOT NULL,
  instrument_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(lab_id, instrument_id)
)`);
sqlite.exec(`CREATE TABLE IF NOT EXISTS competency_group_dismissals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lab_id INTEGER NOT NULL,
  member_key TEXT NOT NULL,
  created_by_user_id INTEGER,
  created_at TEXT NOT NULL,
  UNIQUE(lab_id, member_key)
)`);
{
  const gCols = (sqlite.prepare("PRAGMA table_info(competency_instrument_groups)").all() as any[]).map((c: any) => c.name);
  if (!gCols.includes("created_by_user_id")) { try { sqlite.exec("ALTER TABLE competency_instrument_groups ADD COLUMN created_by_user_id INTEGER"); } catch {} }
  if (!gCols.includes("updated_at")) { try { sqlite.exec("ALTER TABLE competency_instrument_groups ADD COLUMN updated_at TEXT"); } catch {} }
  const mCols = (sqlite.prepare("PRAGMA table_info(competency_instrument_group_members)").all() as any[]).map((c: any) => c.name);
  if (!mCols.includes("created_at")) { try { sqlite.exec("ALTER TABLE competency_instrument_group_members ADD COLUMN created_at TEXT"); } catch {} }
  const dCols = (sqlite.prepare("PRAGMA table_info(competency_group_dismissals)").all() as any[]).map((c: any) => c.name);
  if (!dCols.includes("created_by_user_id")) { try { sqlite.exec("ALTER TABLE competency_group_dismissals ADD COLUMN created_by_user_id INTEGER"); } catch {} }
  const sCols = (sqlite.prepare("PRAGMA table_info(competency_method_signoffs)").all() as any[]).map((c: any) => c.name);
  if (!sCols.includes("group_id")) { try { sqlite.exec("ALTER TABLE competency_method_signoffs ADD COLUMN group_id INTEGER"); } catch {} }
  if (!sCols.includes("group_signoff_id")) { try { sqlite.exec("ALTER TABLE competency_method_signoffs ADD COLUMN group_signoff_id INTEGER"); } catch {} }
}
// Lab annual competency month (2026-10-13, Michael Q157 = 1; Sampson REQ-057): 1-12, NULL = off. Repeat annuals move
// earlier into this month (shared/competencySignoff.ts alignAnnualToMonth), never later.
{
  const slCols = (sqlite.prepare("PRAGMA table_info(staff_labs)").all() as any[]).map((c: any) => c.name);
  if (!slCols.includes("competency_annual_month")) { try { sqlite.exec("ALTER TABLE staff_labs ADD COLUMN competency_annual_month INTEGER"); } catch {} }
}

// VeritaCheck outside records (2026-10-24, Michael Q16 = 1; Lifepoint Georgetown REQ-103): a calibration verification /
// linearity or correlation / method comparison the lab performed OUTSIDE VeritaCheck (before it joined, or on paper),
// recorded by date with where the records are kept and who reviewed them. Coverage credits it until 6 months after
// performed_on, exactly like a signed passing study (server/veritacheckCoverage.ts). Keyed by instrument + analyte, not
// by the VeritaMap test row id, because a menu save re-creates those rows. Voided, never deleted.
sqlite.exec(`CREATE TABLE IF NOT EXISTS veritacheck_outside_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lab_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  instrument_id INTEGER,
  analyte TEXT NOT NULL,
  performed_on TEXT NOT NULL,
  records_location TEXT NOT NULL,
  reviewed_by TEXT NOT NULL,
  notes TEXT,
  created_by_user_id INTEGER,
  created_at TEXT NOT NULL,
  voided_at TEXT,
  voided_by_user_id INTEGER,
  void_reason TEXT
)`);
sqlite.exec("CREATE INDEX IF NOT EXISTS idx_vc_outside_records_lab ON veritacheck_outside_records(lab_id)");
{
  const vorCols = (sqlite.prepare("PRAGMA table_info(veritacheck_outside_records)").all() as any[]).map((c: any) => c.name);
  const vorGuard = (name: string, decl: string) => { if (!vorCols.includes(name)) { try { sqlite.exec(`ALTER TABLE veritacheck_outside_records ADD COLUMN ${decl}`); } catch {} } };
  vorGuard("instrument_id", "instrument_id INTEGER");
  vorGuard("notes", "notes TEXT");
  vorGuard("created_by_user_id", "created_by_user_id INTEGER");
  vorGuard("voided_at", "voided_at TEXT");
  vorGuard("voided_by_user_id", "voided_by_user_id INTEGER");
  vorGuard("void_reason", "void_reason TEXT");
}

// VeritaComp Customer-Blockers Wave (2026-06-05): completion sign-off and
// review-period columns on competency_assessments. Customer report from
// San Carlos: no way to mark an assessment as "fully signed off and done"
// (so they can't close out the 2026 cycle), and no place to record the
// review period that the competency covers. Adds:
//   - completion_date: stamped when a supervisor clicks "Sign & Complete"
//   - final_signed_by_user_id: user_id that clicked Sign & Complete (audit)
//   - locked: 1 once signed-off; PUT handler refuses edits while locked.
//     Owner/admin can flip back to 0 via a separate Unlock endpoint.
//   - review_period_start / review_period_end: the time window the
//     competency covers (e.g., "calendar year 2026"). Default end is the
//     assessment_date; default start is end minus 365 days.
const compAsmtCols = (sqlite.prepare("PRAGMA table_info(competency_assessments)").all() as { name: string }[]).map(c => c.name);
const newCompAsmtCols: [string, string][] = [
  ["completion_date", "TEXT"],
  ["final_signed_by_user_id", "INTEGER"],
  ["locked", "INTEGER NOT NULL DEFAULT 0"],
  ["review_period_start", "TEXT"],
  ["review_period_end", "TEXT"],
  // PR A of the VeritaComp customer-blockers wave (2026-06-05, item #1):
  // free-text folder for organizing assessments. Null/empty = "No folder".
  // No DB constraint on values; the UI does autocomplete via a distinct-
  // values query so a lab settles into ~5-10 stable folder names organically.
  ["folder", "TEXT"],
  // Prior approval (2026-07-06): a competency signed on paper on an earlier
  // date and entered into the system later. signed_on_paper_date holds the
  // historical paper date; completion_date stays the true in-system entry
  // timestamp, so the audit trail keeps both. prior_approval_note is the
  // written documentation required whenever the paper date is not today.
  ["signed_on_paper_date", "TEXT"],
  ["prior_approval_note", "TEXT"],
];
for (const [col, colType] of newCompAsmtCols) {
  if (!compAsmtCols.includes(col)) {
    try { sqlite.exec(`ALTER TABLE competency_assessments ADD COLUMN ${col} ${colType}`); } catch {}
  }
}

// PR C of the VeritaComp customer-blockers wave (2026-06-05, items #2 + #7):
// per-element document links on assessments + per-employee credential links
// on staff_employees. URL-pointer architecture only (locked memory: VeritaScan
// 2026-06-02): the lab keeps the file in their own SharePoint/Drive/OneDrive
// and we store metadata + URL. This hard-keeps VeritaAssure's no-PHI promise.
//
// The two tables share a near-identical shape because they share a single
// DocumentLinkDialog component on the client; the only divergence is the
// parent-row foreign key (assessment+element vs employee).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS competency_element_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    assessment_id INTEGER NOT NULL,
    element_number INTEGER NOT NULL,
    doc_type TEXT NOT NULL,
    title TEXT,
    url TEXT NOT NULL,
    storage_provider TEXT,
    expiration_date TEXT,
    created_at TEXT NOT NULL,
    created_by_user_id INTEGER,
    FOREIGN KEY (assessment_id) REFERENCES competency_assessments(id)
  );
`);
const compDocCols = (sqlite.prepare("PRAGMA table_info(competency_element_documents)").all() as { name: string }[]).map(c => c.name);
const newCompDocCols: [string, string][] = [
  ["doc_type", "TEXT"],
  ["title", "TEXT"],
  ["storage_provider", "TEXT"],
  ["expiration_date", "TEXT"],
  ["created_by_user_id", "INTEGER"],
];
for (const [col, colType] of newCompDocCols) {
  if (!compDocCols.includes(col)) {
    try { sqlite.exec(`ALTER TABLE competency_element_documents ADD COLUMN ${col} ${colType}`); } catch {}
  }
}

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS staff_employee_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL,
    doc_type TEXT NOT NULL,
    title TEXT,
    url TEXT NOT NULL,
    storage_provider TEXT,
    expiration_date TEXT,
    created_at TEXT NOT NULL,
    created_by_user_id INTEGER,
    FOREIGN KEY (employee_id) REFERENCES staff_employees(id)
  );
`);
const staffDocCols = (sqlite.prepare("PRAGMA table_info(staff_employee_documents)").all() as { name: string }[]).map(c => c.name);
const newStaffDocCols: [string, string][] = [
  ["doc_type", "TEXT"],
  ["title", "TEXT"],
  ["storage_provider", "TEXT"],
  ["expiration_date", "TEXT"],
  ["created_by_user_id", "INTEGER"],
  // VeritaCEU: on doc_type='ce_credit' rows, the continuing-education credits
  // earned and the activity date, so the cycle meter can total them.
  ["credits", "REAL"],
  ["activity_date", "TEXT"],
  // B16b outside training (server/outsideTraining.ts): the course's provider, and the file import a record came from (row number
  // as the file shows it). NULL on typed records and on rows from before.
  ["course_provider", "TEXT"],
  ["import_id", "INTEGER"],
  ["import_row", "INTEGER"],
];
for (const [col, colType] of newStaffDocCols) {
  if (!staffDocCols.includes(col)) {
    try { sqlite.exec(`ALTER TABLE staff_employee_documents ADD COLUMN ${col} ${colType}`); } catch {}
  }
}

// PR D of the VeritaComp customer-blockers wave (2026-06-05, item #8):
// many-to-many join between staff_employees and veritamap_instruments. Lets
// a lab director assign which instruments an employee actually runs so the
// supervisor sees that context when authoring a competency. The autoload of
// the assessment dialog's method-group tabs from this assignment is a
// follow-up PR (separate mock-first design).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS staff_employee_instruments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL,
    instrument_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    created_by_user_id INTEGER,
    UNIQUE (employee_id, instrument_id),
    FOREIGN KEY (employee_id) REFERENCES staff_employees(id),
    FOREIGN KEY (instrument_id) REFERENCES veritamap_instruments(id)
  );
`);
const empInstrCols = (sqlite.prepare("PRAGMA table_info(staff_employee_instruments)").all() as { name: string }[]).map(c => c.name);
const newEmpInstrCols: [string, string][] = [
  ["created_by_user_id", "INTEGER"],
];
for (const [col, colType] of newEmpInstrCols) {
  if (!empInstrCols.includes(col)) {
    try { sqlite.exec(`ALTER TABLE staff_employee_instruments ADD COLUMN ${col} ${colType}`); } catch {}
  }
}

// Create competency_quizzes table
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS competency_quizzes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL DEFAULT 0,
    program_id INTEGER,
    method_group_id INTEGER,
    method_group_name TEXT,
    questions TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  );
`);

// Phase 4 (quiz builder) columns: title for human-readable quiz name,
// method_group_ids for a quiz that covers multiple method groups in the
// same program (Element 6 picker matches mgId against this array).
// lab_id was added in Phase 3.5 multi-lab migration via dual-write from
// the owning user's record (see routes.ts POST handler).
const compQuizCols = sqlite.prepare("PRAGMA table_info(competency_quizzes)").all() as { name: string }[];
const compQuizColNames = compQuizCols.map((c) => c.name);
const compQuizNewCols: [string, string][] = [
  ["title", "TEXT"],
  ["method_group_ids", "TEXT"],
  ["lab_id", "INTEGER"],
  ["created_by_user_id", "INTEGER"],
  // 2026-06-09: question order randomization for tech-take view. When set,
  // GET /api/veritacomp/quizzes/:id (without ?withAnswers) returns the
  // questions shuffled per request. Builder/preview always sees stored order.
  ["randomize_questions", "INTEGER DEFAULT 0"],
  // 2026-11-18 (Redington, Michael Q3 = 1; shared/quizAutoRetake.ts): a failed attempt on a staff login opens the next attempt
  // at once, and that attempt's review leaves out the correct answers. Off by default.
  ["auto_retake", "INTEGER DEFAULT 0"],
  // 2026-12-07 (B34; shared/quizQuestionTypes.ts): "Shuffle answer choices". Each take shows the choices of multiple choice and
  // select-all questions in a new order, sent as option_order so every choice keeps its letter. Off by default.
  ["randomize_options", "INTEGER DEFAULT 0"],
  // 2026-06-09: signal that the `questions[].question` field may contain
  // HTML (sanitized client-side via DOMPurify). Lets the player render
  // inline tables (e.g., ABO/Rh forward/reverse reaction grids) instead of
  // a flat string description. Per-quiz flag so legacy plain-text quizzes
  // keep rendering as plain text.
  ["question_format", "TEXT DEFAULT 'plain'"],
  // 2026-11-28 (Michael, option 1; shared/quizPassScore.ts): the passing score the laboratory typed, a whole percent 1-100.
  // NULL on a quiz made before, which grades at 100 as it always did. No default: the create routes refuse a quiz without one.
  ["pass_score", "INTEGER"],
];
for (const [col, colType] of compQuizNewCols) {
  if (!compQuizColNames.includes(col)) {
    try { sqlite.exec(`ALTER TABLE competency_quizzes ADD COLUMN ${col} ${colType}`); } catch {}
  }
}

// Create competency_quiz_results table
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS competency_quiz_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    assessment_id INTEGER,
    quiz_id INTEGER NOT NULL,
    employee_id INTEGER NOT NULL,
    answers TEXT NOT NULL DEFAULT '[]',
    score INTEGER NOT NULL DEFAULT 0,
    passed INTEGER NOT NULL DEFAULT 0,
    date_taken TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (quiz_id) REFERENCES competency_quizzes(id)
  );
`);

// 2026-06-09 PR2: source-tracking columns on competency_quiz_results.
// 'source' distinguishes Staff Portal attempts (CLIA+PIN self-administered)
// from supervisor-driven inline-assessment attempts. 'staff_employee_id'
// captures the universal-roster id (staff_employees.id) so the result
// can be linked back to a Staff Portal assignment even when the bridge
// to competency_employees was auto-created at submit time. Both nullable
// so existing rows keep validating.
const compQuizResultsCols = sqlite.prepare("PRAGMA table_info(competency_quiz_results)").all() as { name: string }[];
const compQuizResultsColNames = compQuizResultsCols.map((c) => c.name);
const compQuizResultsNewCols: [string, string][] = [
  ["source", "TEXT DEFAULT 'inline_assessment'"],
  ["staff_employee_id", "INTEGER"],
  ["typed_signature", "TEXT"],
  // 2026-11-18 (Redington, Michael Q2 = 1; server/quizAttemptVoid.ts): a scored attempt can be voided with a reason. The row
  // stays; it stops counting as a Pass or Fail. Never cleared once set.
  ["voided_at", "TEXT"],
  ["voided_by_user_id", "INTEGER"],
  ["void_reason", "TEXT"],
  // 2026-11-28 (shared/quizPassScore.ts): the passing score this attempt was graded against, so a later change to the quiz
  // never re-judges it. NULL on an attempt from before, which was graded at 100.
  ["pass_score", "INTEGER"],
];
for (const [col, colType] of compQuizResultsNewCols) {
  if (!compQuizResultsColNames.includes(col)) {
    try { sqlite.exec(`ALTER TABLE competency_quiz_results ADD COLUMN ${col} ${colType}`); } catch {}
  }
}

// 2026-06-09 PR2: per-tech quiz assignments. Created by the director
// from the Assign dialog on a quiz card; consumed by Staff Portal to
// show the tech "Your assigned quizzes" on their tile. One assignment
// per (quiz, staff_employee, attempt_no); status flips from 'assigned' to
// 'completed' when the attempt POSTs, and a completed assignment is never
// reopened. A retake after a failed attempt is a NEW assignment with the
// next attempt_no (POST /api/veritacomp/quizzes/:id/retake, 2026-11-11).
// Director can DELETE only while status='assigned'.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS competency_quiz_assignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    quiz_id INTEGER NOT NULL,
    staff_employee_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    assigned_by_user_id INTEGER NOT NULL,
    assigned_at TEXT NOT NULL,
    due_date TEXT,
    status TEXT NOT NULL DEFAULT 'assigned',
    completed_result_id INTEGER,
    completed_at TEXT,
    FOREIGN KEY (quiz_id) REFERENCES competency_quizzes(id),
    FOREIGN KEY (staff_employee_id) REFERENCES staff_employees(id)
  );
`);
try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_quiz_assign_quiz ON competency_quiz_assignments(quiz_id)"); } catch {}
try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_quiz_assign_staff_emp ON competency_quiz_assignments(staff_employee_id)"); } catch {}
try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_quiz_assign_lab ON competency_quiz_assignments(lab_id)"); } catch {}

// 2026-06-09 PR2: defensive ALTER block for competency_quiz_assignments.
// Per CLAUDE.md §8 NEW DB TABLE RULE every CREATE TABLE must ship with a
// PRAGMA table_info migration block in the same commit so future column
// additions don't strand on tables that already exist live.
// 2026-11-11 (Redington, quiz retakes): attempt_no. Each assignment is one attempt; "Assign a retake" after a failed attempt adds
// a new row with the next number, and the failed attempt and its result stay as they are. Rows already on file are attempt 1.
const compQuizAssignCols = sqlite.prepare("PRAGMA table_info(competency_quiz_assignments)").all() as { name: string }[];
const compQuizAssignColNames = compQuizAssignCols.map((c) => c.name);
const compQuizAssignNewCols: [string, string][] = [
  ["attempt_no", "INTEGER NOT NULL DEFAULT 1"],
];
for (const [col, colType] of compQuizAssignNewCols) {
  if (!compQuizAssignColNames.includes(col)) {
    try { sqlite.exec(`ALTER TABLE competency_quiz_assignments ADD COLUMN ${col} ${colType}`); } catch {}
  }
}
// One row per person per quiz per attempt. The old index, one row per person per quiz, made a retake impossible; it is dropped
// and the attempt-numbered one made in its place, both on every boot so it runs once on the live database and is a no-op after.
try { sqlite.exec("DROP INDEX IF EXISTS idx_quiz_assign_unique"); } catch {}
try {
  sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_quiz_assign_attempt_unique ON competency_quiz_assignments(quiz_id, staff_employee_id, attempt_no)");
} catch (err: any) {
  console.error("[db] idx_quiz_assign_attempt_unique not created:", err?.message);
}

// Seed default VITROS 5600 quiz if not present
{
  const existingQuiz = sqlite.prepare(
    "SELECT id FROM competency_quizzes WHERE user_id = 0 AND method_group_name LIKE '%VITROS 5600%'"
  ).get();
  if (!existingQuiz) {
    const quizQuestions = JSON.stringify([
      {
        id: "q1",
        question: "Which of the following would cause a falsely elevated sodium result on the VITROS 5600?",
        type: "multiple_choice",
        options: ["A. Hemolyzed specimen", "B. Lipemic specimen", "C. Prolonged tourniquet time", "D. Icteric specimen"],
        correct_answer: "B",
        explanation: "Lipemia causes optical/ISE interference on the VITROS 5600, which can falsely elevate sodium values."
      },
      {
        id: "q2",
        question: "A potassium result of 6.8 mEq/L is reported. The patient has no clinical symptoms consistent with hyperkalemia. What is the MOST likely pre-analytical cause?",
        type: "multiple_choice",
        options: ["A. Dilutional error", "B. Reagent degradation", "C. Hemolysis from traumatic venipuncture", "D. Calibration drift"],
        correct_answer: "C",
        explanation: "Hemolysis releases intracellular potassium, causing falsely elevated results. This is the most common pre-analytical cause of spurious hyperkalemia."
      }
    ]);
    sqlite.prepare(
      "INSERT INTO competency_quizzes (user_id, program_id, method_group_id, method_group_name, questions, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(0, null, null, "Chemistry (VITROS 5600)", quizQuestions, new Date().toISOString());
    console.log("[seed] VeritaComp default VITROS 5600 quiz seeded");
  }
}

// Add bed_count, hospital_name, hospital_state columns for hospital lookup signup
const bedCols: [string, string][] = [
  ["bed_count", "INTEGER"],
  ["hospital_name", "TEXT"],
  ["hospital_state", "TEXT"],
];
for (const [col, colType] of bedCols) {
  if (!colNames.includes(col)) {
    try { sqlite.exec(`ALTER TABLE users ADD COLUMN ${col} ${colType}`); } catch {}
  }
}

// Add result column to studies table (stores pass/fail so frontend does not recompute)
try { sqlite.exec("ALTER TABLE studies ADD COLUMN result TEXT"); } catch {}

// Add tea_is_percentage and tea_unit columns to studies table (absolute vs percentage TEa)
try { sqlite.exec("ALTER TABLE studies ADD COLUMN tea_is_percentage INTEGER DEFAULT 1"); } catch {}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN tea_unit TEXT DEFAULT '%'"); } catch {}

// Add clia_absolute_floor and clia_absolute_unit columns for §493 dual-criterion TEa rule
try { sqlite.exec("ALTER TABLE studies ADD COLUMN clia_absolute_floor REAL"); } catch {}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN clia_absolute_unit TEXT"); } catch {}

// Add clia_preset_label to make TEa adjacency-slip mistakes visible on the report.
// Customer report 2026-06-04: picked the pCO2 row (8% / 5 mm Hg) thinking it was
// Carbon Dioxide / Serum CO2 / Bicarbonate (20%). The two rows are adjacent in the
// dropdown and the report only printed the TEa VALUE, not the preset NAME, so the
// crosswire was invisible after the fact. Persist the picked preset label
// (frozen at study-create time) so the report can show
// "CLIA TEa: 8% or 5 mm Hg (pCO2, Blood Gas Analyzer)" and any future slip is
// caught at report-review time. NULL on legacy rows -> render the old way.
try { sqlite.exec("ALTER TABLE studies ADD COLUMN clia_preset_label TEXT"); } catch {}

// Add instrument_meta column for VeritaMap-linked instrument data (JSON)
try { sqlite.exec("ALTER TABLE studies ADD COLUMN instrument_meta TEXT"); } catch {}

// Add created_by_user_id column for seat-aware study attribution.
// user_id remains the lab/owner id (so lab continuity is preserved when
// seats churn). created_by_user_id records who actually clicked Create so
// the Admin Report Studies column attributes credit to the actual analyst,
// not just the primary seat holder. Legacy rows have NULL here and fall
// back to user_id in the report SQL.
try { sqlite.exec("ALTER TABLE studies ADD COLUMN created_by_user_id INTEGER"); } catch {}

// Phase 1 simple-precision parity (2026-05-20): optional inputs that mirror
// other evaluation tools's User's Specifications panel. Vendor SD drives an alternate
// three-state verdict (Pass/Fail/Uncertain) on the precision study; target
// mean drives the optional bias/%bias surface. All four are nullable and do
// not affect the primary CLIA TEa verdict when unset.
try { sqlite.exec("ALTER TABLE studies ADD COLUMN vendor_sd REAL"); } catch {}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN vendor_sd_concentration REAL"); } catch {}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN target_mean REAL"); } catch {}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN target_cv REAL"); } catch {}

// EE Day 2 QC traceability fields (2026-05-20): universal CLIA lot-tracking
// columns surfaced in the Supporting Data panel when populated. All four are
// nullable; legacy studies carry NULL.
try { sqlite.exec("ALTER TABLE studies ADD COLUMN control_lot TEXT"); } catch {}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN reagent_lot TEXT"); } catch {}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN comment TEXT"); } catch {}

// 2026-06-09 Michael L feedback: draft / finalize lifecycle so the
// signed PDF, not the row, is the surveyor artifact. lifecycle_state
// defaults to 'draft' for every existing row (the historical 'status'
// column means something different -- it carries pass/fail-shaped
// values like 'completed'/'fail'/'draft'/etc. that the eval pipeline
// owns). lifecycle_state is the user-visible workflow gate.
//
// Transitions: 'draft' -> 'finalized' via the explicit Sign+Lock
// action that captures finalized_at + finalized_by_user_id +
// finalized_signature. No reverse transition; amendments create a
// new row linked via amends_study_id.
try { sqlite.exec("ALTER TABLE studies ADD COLUMN lifecycle_state TEXT NOT NULL DEFAULT 'draft'"); } catch {}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN finalized_at TEXT"); } catch {}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN finalized_by_user_id INTEGER"); } catch {}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN finalized_signature TEXT"); } catch {}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN amends_study_id INTEGER"); } catch {}
// 2026-06-15: archive (VeritaCheck Sign-Off / Amendment / Archive, Phase 1).
// A superseded original auto-archives when its amendment is signed off; any
// study can also be manually archived with a reason. Archived studies drop
// off the active list but are retained and surveyor-visible. Additive +
// idempotent (the try/catch no-ops if the column already exists).
try { sqlite.exec("ALTER TABLE studies ADD COLUMN archived_at TEXT"); } catch {}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN archived_by_user_id INTEGER"); } catch {}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN archive_reason TEXT"); } catch {}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN result_units TEXT"); } catch {}
// 2026-07-07: VeritaCheck Coverage "Align" (Phase 2). When a study's name does
// not match any VeritaMap analyte, the director can explicitly align it to the
// analyte it satisfies. This stores that map analyte string; Coverage then
// credits the study to that analyte without renaming it (the study keeps its own
// title on its report). NULL/'' = not aligned. Additive + idempotent.
try { sqlite.exec("ALTER TABLE studies ADD COLUMN coverage_analyte TEXT"); } catch {}
// 2026-10-15: Calibration Verification + Correlation (cal_ver_correlation) names the known-value material it used
// on the report ("not patient specimens"). Free text, NULL = the report's default wording. Additive + idempotent.
try { sqlite.exec("ALTER TABLE studies ADD COLUMN material TEXT"); } catch {}
// 2026-10-26: correlation run details (reagent/calibrator lot and date run per analyzer, specimen type), JSON text.
// Shown on the results page and in the report's Supporting Data; part of the study record. Additive + idempotent.
try { sqlite.exec("ALTER TABLE studies ADD COLUMN run_details TEXT"); } catch {}
// B14e (2026-12-01): the regression line a Correlation / Method Comparison study (and Calibration Verification +
// Correlation) reports: ols, deming, weighted_deming or passing_bablok (shared/regressionModel.ts). NULL = saved before
// the choice existed, read as Deming, so its numbers never change. Part of the study record: it locks with sign-off.
if (!(sqlite.prepare("PRAGMA table_info(studies)").all() as any[]).some((c) => c.name === "regression_model")) {
  sqlite.exec("ALTER TABLE studies ADD COLUMN regression_model TEXT");
}

// 2026-06-15: VeritaCheck Phase 2 (close the orphan-creation hole). Excluding a
// data point now recomputes and persists the verdict in place, so a documented
// correction updates the original study instead of being worked around by
// creating a duplicate. When an exclusion flips the verdict FAIL -> PASS, the
// director must record a justification; the pre-exclusion FAIL is retained here
// so the decision stays visible in the audit trail. Additive + idempotent.
try { sqlite.exec("ALTER TABLE studies ADD COLUMN verdict_override_justification TEXT"); } catch {}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN verdict_override_at TEXT"); } catch {}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN verdict_override_by_user_id INTEGER"); } catch {}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN verdict_before_override TEXT"); } catch {}

// 2026-06-09 (Michael L feedback): optional Analytical Measurement Range
// (AMR) per study, so Linearity / Reportable Range renderers can report
// edge-coverage (how close the lowest and highest tested points get to
// the claimed AMR). Blank values disable the check entirely so this is
// strictly additive. amr_units defaults to the study's existing result
// units when not supplied at write time.
try { sqlite.exec("ALTER TABLE studies ADD COLUMN amr_low REAL"); } catch {}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN amr_high REAL"); } catch {}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN amr_units TEXT"); } catch {}

// 2026-06-09 (overnight session 8/11): Q1 Censoring Level 2.
// Per-study policy for handling censored (< or >) results in stat
// math. One of: 'exclude' (skip from regression/SD; default),
// 'substitute_lld' (use the censor threshold), 'substitute_lld_half'
// (use threshold/2 per Helsel; common in clinical chem and
// environmental work). Blank censored points behave as before;
// legacy data with no censored=true flag is unaffected.
try { sqlite.exec("ALTER TABLE studies ADD COLUMN censoring_policy TEXT NOT NULL DEFAULT 'exclude'"); } catch {}

// 2026-07-05: VeritaCheck Sign-off Groups (Phase 1). A named group that draft
// studies are assigned to as they become ready, then signed together in one
// action. The group is an organizing wrapper only; every study keeps its own
// per-study finalized signature + audit record (see applyStudyFinalize /
// finalizeStudyRowInPlace). New table plus a guarded ALTER for the study->group
// association. CREATE TABLE alone is a no-op on the existing production DB, so
// the studies column needs its own ALTER.
try {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS study_signoff_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lab_id INTEGER,
      name TEXT NOT NULL,
      due_date TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      created_by_user_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      signed_at TEXT,
      signed_by_user_id INTEGER
    )
  `);
} catch {}
// Guarded ALTERs so a live DB that already has an older/partial version of the
// table backfills any missing column (New DB Table Rule: CREATE TABLE alone is a
// no-op on an existing table). On a fresh install every column already exists, so
// these no-op. id is the PRIMARY KEY and always present.
{
  const sgCols = (sqlite.prepare("PRAGMA table_info(study_signoff_groups)").all() as any[]).map((c: any) => c.name);
  if (!sgCols.includes("lab_id")) { try { sqlite.exec("ALTER TABLE study_signoff_groups ADD COLUMN lab_id INTEGER"); } catch {} }
  if (!sgCols.includes("name")) { try { sqlite.exec("ALTER TABLE study_signoff_groups ADD COLUMN name TEXT"); } catch {} }
  if (!sgCols.includes("due_date")) { try { sqlite.exec("ALTER TABLE study_signoff_groups ADD COLUMN due_date TEXT"); } catch {} }
  if (!sgCols.includes("status")) { try { sqlite.exec("ALTER TABLE study_signoff_groups ADD COLUMN status TEXT DEFAULT 'open'"); } catch {} }
  if (!sgCols.includes("created_by_user_id")) { try { sqlite.exec("ALTER TABLE study_signoff_groups ADD COLUMN created_by_user_id INTEGER"); } catch {} }
  if (!sgCols.includes("created_at")) { try { sqlite.exec("ALTER TABLE study_signoff_groups ADD COLUMN created_at TEXT"); } catch {} }
  if (!sgCols.includes("signed_at")) { try { sqlite.exec("ALTER TABLE study_signoff_groups ADD COLUMN signed_at TEXT"); } catch {} }
  if (!sgCols.includes("signed_by_user_id")) { try { sqlite.exec("ALTER TABLE study_signoff_groups ADD COLUMN signed_by_user_id INTEGER"); } catch {} }
}
try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_signoff_groups_lab ON study_signoff_groups(lab_id)"); } catch {}
// B4 (2026-11-27; server/verificationSignatures.ts): a study, a package analyte and a sign-off group are signed with name,
// password, role and Accepted or Not accepted. signed_with / signed_with_provider say how (S0's columns: 'password', or 'sso'
// and the hospital's name). A row signed before keeps what it holds and has no signed_with, so its PDF says it was typed.
// Additive, guarded by PRAGMA table_info.
{
  const add = (table: string, cols: Array<[string, string]>) => {
    const have = (sqlite.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c: any) => c.name);
    for (const [name, decl] of cols) if (!have.includes(name)) { try { sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${decl}`); } catch {} }
  };
  const signed: Array<[string, string]> = [
    ["finalized_decision", "TEXT"], ["signed_with", "TEXT"], ["signed_with_provider", "TEXT"], ["finalized_capacity", "TEXT"],
    ["finalized_capacity_label", "TEXT"], ["finalized_title", "TEXT"], ["finalized_delegation_id", "INTEGER"],
  ];
  add("studies", signed);
  // M5 (Michael 2026-12-23): the reason a FAIL study was signed Accepted (shared/acceptDespiteFail.ts); empty on every other row.
  add("studies", [["finalized_accept_reason", "TEXT"]]);
  add("study_signoff_groups", [["signed_signature", "TEXT"], ["signed_decision", "TEXT"], ["signed_with", "TEXT"], ["signed_with_provider", "TEXT"], ["signed_capacity_label", "TEXT"]]);
}
try { sqlite.exec("ALTER TABLE studies ADD COLUMN signoff_group_id INTEGER"); } catch {}
try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_studies_signoff_group ON studies(signoff_group_id)"); } catch {}

// ─────────────────────────────────────────────────────────────────────────────────
// Labs table — normalized lab identity (CLIA, name, accreditation flags)
// Migrated from per-user columns to shared lab entity so seats inherit and
// fields can be locked once reports are generated.
//
// MOVED 2026-05-16: this block (and the Phase 0 + Phase 1 blocks below)
// previously lived AFTER the per-module Phase 3 backfills. That meant
// Phase 3 backfills referencing `u.lab_id` (added at line 1212 of the old
// layout) crashed at build time on a fresh container DB because the
// column did not exist yet in source order. Moved up so users.lab_id +
// labs table exist before any Phase 3+ backfill runs. See PR #163 fix.
// ─────────────────────────────────────────────────────────────────────────────────
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS labs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    clia_number TEXT UNIQUE,
    lab_name TEXT,
    accreditation_cap INTEGER NOT NULL DEFAULT 0,
    accreditation_tjc INTEGER NOT NULL DEFAULT 0,
    accreditation_cola INTEGER NOT NULL DEFAULT 0,
    accreditation_aabb INTEGER NOT NULL DEFAULT 0,
    clia_locked INTEGER NOT NULL DEFAULT 0,
    lab_name_locked INTEGER NOT NULL DEFAULT 0,
    is_demo INTEGER NOT NULL DEFAULT 0,
    owner_user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (owner_user_id) REFERENCES users(id)
  )
`);
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_labs_clia ON labs(clia_number) WHERE clia_number IS NOT NULL`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_labs_owner ON labs(owner_user_id)`); } catch {}

// Lab audit log — tracks every change to CLIA number, lab name, or accreditation
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS lab_audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    changed_by_user_id INTEGER NOT NULL,
    field_name TEXT NOT NULL,
    old_value TEXT,
    new_value TEXT,
    changed_at TEXT NOT NULL DEFAULT (datetime('now')),
    change_reason TEXT,
    FOREIGN KEY (lab_id) REFERENCES labs(id),
    FOREIGN KEY (changed_by_user_id) REFERENCES users(id)
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_lab_audit_lab ON lab_audit_log(lab_id, changed_at DESC)`); } catch {}

// Add lab_id FK column to users table (nullable — backfilled below)
if (!colNames.includes("lab_id")) {
  try { sqlite.exec("ALTER TABLE users ADD COLUMN lab_id INTEGER REFERENCES labs(id)"); } catch {}
}

// ── Backfill: migrate existing user-level lab data into labs rows ──────────────
// For every user who has a populated clia_number or clia_lab_name on their user
// row AND does not already have a lab_id, create a labs row and link it.
// Then, for seat users whose owner now has a lab_id, inherit the same lab_id.
// 2026-10-14 (Michael, Q195 = 1): labs are created only by Veritas staff. This one-time migration of legacy
// user-level lab data now covers only accounts created before 2026-10-14 3:00 PM ET; without the cutoff, a new signup who
// confirmed a CLIA (POST /api/clia/confirm writes users.clia_*) would get a lab on the next restart.
{
  const usersWithLabData = sqlite.prepare(
    "SELECT id, clia_number, clia_lab_name, preferred_standards FROM users WHERE (clia_number IS NOT NULL OR clia_lab_name IS NOT NULL) AND lab_id IS NULL AND created_at < '2026-10-14T19:00:00.000Z'"
  ).all() as any[];

  // Pre-compute which user ids are active seats. A user that is somebody else's
  // seat must NEVER have its own lab created from stale clia_* fields on its
  // user row — it must inherit the owner's lab. (Seat-accept may have copied
  // CLIA values onto the seat user historically.)
  const activeSeatUserIds = new Set<number>(
    (sqlite.prepare("SELECT seat_user_id FROM user_seats WHERE status = 'active' AND seat_user_id IS NOT NULL").all() as any[])
      .map(r => Number(r.seat_user_id))
  );

  let labsMigrated = 0;
  for (const u of usersWithLabData) {
    if (activeSeatUserIds.has(Number(u.id))) {
      // Skip: this user is a seat under another owner. Lab inheritance is
      // handled by the seat-fixup loop below.
      continue;
    }
    // Parse preferred_standards JSON to set accreditation flags
    let accCap = 0, accTjc = 0, accCola = 0, accAabb = 0;
    if (u.preferred_standards) {
      try {
        const standards: string[] = JSON.parse(u.preferred_standards);
        accCap = standards.includes("CAP") ? 1 : 0;
        accTjc = standards.includes("TJC") ? 1 : 0;
        accCola = standards.includes("COLA") ? 1 : 0;
        accAabb = standards.includes("AABB") ? 1 : 0;
      } catch {}
    }

    // Check if a lab with this CLIA already exists (avoid unique constraint violation)
    const existingLab = u.clia_number
      ? sqlite.prepare("SELECT id FROM labs WHERE clia_number = ?").get(u.clia_number) as any
      : null;

    let labId: number;
    if (existingLab) {
      labId = existingLab.id;
    } else {
      const now = new Date().toISOString();
      const result = sqlite.prepare(
        "INSERT INTO labs (clia_number, lab_name, accreditation_cap, accreditation_tjc, accreditation_cola, accreditation_aabb, owner_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).run(u.clia_number || null, u.clia_lab_name || null, accCap, accTjc, accCola, accAabb, u.id, now, now);
      labId = Number(result.lastInsertRowid);
      // The user this lab was just created for is its owner and must be an
      // active member, or labScopeMiddleware locks them out of it (parking
      // lot #83). One-shot, not a cascade: it only touches the lab created on
      // this line, and users.lab_id is set below so the user is never selected
      // again. Labs matched by an existing CLIA (the branch above) get no row.
      // lab_members is created further down this file; on an existing database
      // it is already there, on a fresh one there are no users to backfill.
      if (sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'lab_members'").get()) {
        sqlite.prepare(
          `INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at)
           SELECT ?, ?, 'owner', '{}', 'active', 1, ?, ?, ?
           WHERE NOT EXISTS (SELECT 1 FROM lab_members WHERE lab_id = ? AND user_id = ?)`
        ).run(labId, u.id, now, now, now, labId, u.id);
      }
    }

    sqlite.prepare("UPDATE users SET lab_id = ? WHERE id = ?").run(labId, u.id);
    labsMigrated++;
  }

  // DISABLED 2026-05-24: this seat backfill overwrote each active seat
  // user's users.lab_id with the owner's CURRENT users.lab_id on every boot.
  // Combined with the Phase 1 lab_members backfill below, this produced
  // spurious lab_members rows whenever an owner's users.lab_id changed
  // between deploys (the cascade dropped the same seat list onto every
  // lab the owner ever touched). The 4 phantom Milford rows on 2026-05-24
  // 20:57:34 were created by this exact mechanism — see PR adding this
  // comment for full forensic trace.
  //
  // Going forward, lab_members is the authoritative source of "who can see
  // which lab"; users.lab_id is the legacy single-lab field and must not
  // be mass-overwritten by any boot migration. New seat invites populate
  // lab_members explicitly via /api/account/seats POST and
  // /api/labs/:labId/members POST.
  // const seatsMigrated_DISABLED = 0;
  if (labsMigrated > 0) {
    console.log(`[migration] Labs backfill: ${labsMigrated} lab(s) created from user records (seat-cascade disabled 2026-05-24)`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────────
// Multi-Lab Tier 2 — Phase 0: schema only
// Doc: docs/scoping-multi-lab-tier2.md (merged PR #133, 2026-05-15).
// This block creates the lab_members join table and adds the columns that
// will later carry plan / subscription / Stripe state from users to labs.
// No backfill, no reader/writer changes — those are Phase 1 and beyond.
// Idempotent: re-runs safely.
// ─────────────────────────────────────────────────────────────────────────────────

// lab_members — many-to-many between users and labs. The single source of
// truth for "who can access which lab" once Tier 2 phases land. Today's
// users.lab_id + user_seats remain authoritative through Phase 1; this
// table is created empty in Phase 0 and backfilled in Phase 1.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS lab_members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    role TEXT NOT NULL DEFAULT 'staff',
    permissions_json TEXT DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'active',
    is_primary_lab INTEGER NOT NULL DEFAULT 0,
    invited_at TEXT,
    accepted_at TEXT,
    last_active_at TEXT,
    invite_token TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (lab_id) REFERENCES labs(id),
    FOREIGN KEY (user_id) REFERENCES users(id),
    UNIQUE(lab_id, user_id)
  )
`);

// Defensive ALTER blocks for lab_members. If the table was created in a
// past deploy with fewer columns (e.g., a partial Phase 0 ship), each
// missing column is added without error. Mirrors the users-table pattern
// elsewhere in this file. CLAUDE.md NEW DB TABLE RULE: every CREATE
// TABLE must ship with PRAGMA-checked ALTERs in the same commit.
{
  const memberCols = (sqlite.prepare("PRAGMA table_info(lab_members)").all() as any[]).map(c => c.name);
  const ensure = (col: string, sql: string) => {
    if (!memberCols.includes(col)) { try { sqlite.exec(sql); memberCols.push(col); } catch {} }
  };
  ensure("role",             "ALTER TABLE lab_members ADD COLUMN role TEXT NOT NULL DEFAULT 'staff'");
  ensure("permissions_json", "ALTER TABLE lab_members ADD COLUMN permissions_json TEXT DEFAULT '{}'");
  ensure("status",           "ALTER TABLE lab_members ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
  ensure("is_primary_lab",   "ALTER TABLE lab_members ADD COLUMN is_primary_lab INTEGER NOT NULL DEFAULT 0");
  // A membership in a system's practice lab that VeritaAssure keeps in step with the person's real labs (server/practiceLab.ts).
  ensure("practice_auto",    "ALTER TABLE lab_members ADD COLUMN practice_auto INTEGER NOT NULL DEFAULT 0");
  ensure("invited_at",       "ALTER TABLE lab_members ADD COLUMN invited_at TEXT");
  ensure("accepted_at",      "ALTER TABLE lab_members ADD COLUMN accepted_at TEXT");
  ensure("last_active_at",   "ALTER TABLE lab_members ADD COLUMN last_active_at TEXT");
  ensure("invite_token",     "ALTER TABLE lab_members ADD COLUMN invite_token TEXT");
  // B17 (2026-12-01): the person's role name in this lab, a label only (shared/roleName.ts). NULL on every row from before.
  ensure("role_name",        "ALTER TABLE lab_members ADD COLUMN role_name TEXT");
}

try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_lab_members_user ON lab_members(user_id, status)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_lab_members_lab  ON lab_members(lab_id, status)`); } catch {}
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_lab_members_token ON lab_members(invite_token) WHERE invite_token IS NOT NULL`); } catch {}

// labs — add the columns that will carry plan / subscription / Stripe
// state once Phase 4 moves billing identity from users to labs. Nullable
// throughout so the column add is non-destructive on existing rows.
{
  const labCols = (sqlite.prepare("PRAGMA table_info(labs)").all() as any[]).map(c => c.name);
  const ensure = (col: string, sql: string) => {
    if (!labCols.includes(col)) { try { sqlite.exec(sql); labCols.push(col); } catch {} }
  };
  // VeritaDC minor revisions (Michael 2026-11-03, Q154 = 1): 1 = a staff signature or completed attestation on a version
  // still counts after a MINOR revision of it (same major number), and staff are told of the change; NULL/0 = everyone
  // signs again on every new version (the behavior before this setting, and the default). Never across a major revision.
  ensure("dc_minor_revision_carry_forward", "ALTER TABLE labs ADD COLUMN dc_minor_revision_carry_forward INTEGER");
  // VeritaDC email notices (B13; server/policyNotices.ts). NULL/0 = off, which is every lab until its owner or an admin turns one on:
  // dc_notify_approvers mails an approval step's signers when a document reaches them, dc_notify_overdue_signs mails people whose
  // read-and-sign is overdue. dc_overdue_sign_days is how long after someone first owes a document it counts as overdue when it
  // carries no due date; NULL = the default there.
  ensure("dc_notify_approvers", "ALTER TABLE labs ADD COLUMN dc_notify_approvers INTEGER");
  ensure("dc_notify_overdue_signs", "ALTER TABLE labs ADD COLUMN dc_notify_overdue_signs INTEGER");
  ensure("dc_overdue_sign_days", "ALTER TABLE labs ADD COLUMN dc_overdue_sign_days INTEGER");
  // VeritaComp non-technical competency frequency (Michael 2026-11-04, go Q216 = 1, 2026-11-06): the site's choice of how many
  // months a non-technical competency stays current (shared/competencyNontechnicalFrequency.ts). NULL = not set: non-technical
  // records have no due date, which is what every lab has today. Due dates are worked out when read, so no record is rewritten.
  ensure("competency_nontechnical_months", "ALTER TABLE labs ADD COLUMN competency_nontechnical_months INTEGER");
  // VeritaComp: each person emailed their own competency due dates (B16c, owner go 2026-12-03; shared/competencyEmployeeDueEmails.ts).
  // NULL/0 = off, which is every lab until its owner or an admin turns it on. competency_employee_lead_days is how far ahead the first
  // notice goes, 30, 60 or 90 days; NULL = 30.
  ensure("competency_employee_emails", "ALTER TABLE labs ADD COLUMN competency_employee_emails INTEGER");
  ensure("competency_employee_lead_days", "ALTER TABLE labs ADD COLUMN competency_employee_lead_days INTEGER");
  // VeritaComp: what staff see after a quiz attempt (BUG-207, owner decision 2026-12-07; shared/quizKeyVisibility.ts).
  // 'while_retake_remains', 'never' or 'always'; NULL reads as 'while_retake_remains', the default for every lab, existing ones too.
  ensure("quiz_key_visibility", "ALTER TABLE labs ADD COLUMN quiz_key_visibility TEXT");
  // VeritaStock tissue record retention (Michael 2026-11-22, Decision 11 = 1, parking lot #115): the lab's own period in whole years
  // after a unit's final disposition, set once on the Tissue page (shared/tissueRules.ts tissueRetention). NULL = not set, which is
  // every lab until it sets one; VeritaStock never supplies a number (21 CFR 1271.15(d)). Keep-until dates are worked out when read.
  ensure("tissue_retention_years", "ALTER TABLE labs ADD COLUMN tissue_retention_years INTEGER");
  // Corrective-action due window override (days from the anchor date). NULL =
  // the accreditor default in dueDateForFinding (CAP 30, TJC 60, CMS 10, AABB
  // 45, COLA 30). Set per lab, or per organization (organizations.finding_due_days)
  // for a network like Lifepoint that runs every site on one clock. 2026-10-07.
  // ISO 15189 accreditation (2026-10-26, Michael, parking lot #108): an ADD-ON to the lab's CLIA accreditation
  // choice (a lab accredited to ISO 15189 still holds its CLIA certificate through CAP, TJC, COLA, AABB or CMS).
  // It lets the lab file VeritaResponse findings under "ISO 15189" and name it in VeritaStaff; no ISO citations yet.
  ensure("accreditation_iso",          "ALTER TABLE labs ADD COLUMN accreditation_iso INTEGER NOT NULL DEFAULT 0");
  // Per-lab time zone (Michael 2026-10-26, option 1). NULL = derived from the CLIA state (shared/labTimeZone.ts).
  ensure("time_zone",                  "ALTER TABLE labs ADD COLUMN time_zone TEXT");
  ensure("finding_due_days",           "ALTER TABLE labs ADD COLUMN finding_due_days INTEGER");
  ensure("plan",                       "ALTER TABLE labs ADD COLUMN plan TEXT");
  ensure("subscription_status",        "ALTER TABLE labs ADD COLUMN subscription_status TEXT");
  ensure("subscription_expires_at",    "ALTER TABLE labs ADD COLUMN subscription_expires_at TEXT");
  ensure("plan_expires_at",            "ALTER TABLE labs ADD COLUMN plan_expires_at TEXT");
  ensure("stripe_customer_id",         "ALTER TABLE labs ADD COLUMN stripe_customer_id TEXT");
  ensure("stripe_subscription_id",     "ALTER TABLE labs ADD COLUMN stripe_subscription_id TEXT");
  ensure("study_credits",              "ALTER TABLE labs ADD COLUMN study_credits INTEGER DEFAULT 0");
  ensure("has_completed_onboarding",   "ALTER TABLE labs ADD COLUMN has_completed_onboarding INTEGER DEFAULT 0");
  // 2026-08-25 (MedStar/Hiltunen): may a front-line Staff Portal tech add an
  // append-only note to a saved QC point, or is that limited to a console
  // writer (Technical Consultant / supervisor). Default 1 = open to the front
  // line, per Mike's decision. Set 0 per site to restrict. See qc_result_notes.
  ensure("qc_note_frontline_can_add",  "ALTER TABLE labs ADD COLUMN qc_note_frontline_can_add INTEGER NOT NULL DEFAULT 1");
  // 2026-07-15: card-less trial hard-lock. A trial lab (is_trial=1) is fully
  // blocked at its subscription_expires_at (reads AND writes) via
  // labScopeMiddleware, instead of falling into the 2-year read-only retention
  // that is meant for lapsed PAYING customers. Default 0 so every existing and
  // paid/comped lab is untouched (pure ALTER+DEFAULT, no cascading writes); the
  // specific trial labs are marked via POST /api/admin/set-lab-trial.
  ensure("is_trial",                   "ALTER TABLE labs ADD COLUMN is_trial INTEGER NOT NULL DEFAULT 0");
  ensure("is_demo",                    "ALTER TABLE labs ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0"); // representative/sample-data tenant -> UI banner + export stamp (USON demo labs)
  ensure("is_practice",                "ALTER TABLE labs ADD COLUMN is_practice INTEGER NOT NULL DEFAULT 0"); // a system's practice lab, fenced off (server/practiceLab.ts, Michael Q107 = 1)
  ensure("is_leadership",              "ALTER TABLE labs ADD COLUMN is_leadership INTEGER NOT NULL DEFAULT 0"); // a system's leadership location, never a laboratory record (server/leadershipLocation.ts, Michael 2026-12-23)
  ensure("qa_core_set_at",             "ALTER TABLE labs ADD COLUMN qa_core_set_at TEXT"); // when VeritaQA's core quality set was added to the lab (server/qualityCoreSetStore.ts)
  ensure("is_repository",              "ALTER TABLE labs ADD COLUMN is_repository INTEGER NOT NULL DEFAULT 0"); // shared document/policy library lab -> excluded from the readiness roll-up; not a compliance site
  ensure("preferred_pt_vendor",        "ALTER TABLE labs ADD COLUMN preferred_pt_vendor TEXT");
  // NYS CLEP Phase-0 (2026-07-10): per-lab jurisdiction regime. NY is a
  // CLIA-exempt state; a NY lab is DUAL — NYS DOH/CLEP for state jurisdiction
  // PLUS a national accreditor (the existing accreditation_* booleans). These
  // columns carry ONLY the NYS half; the accreditor overlay is unchanged.
  // Default CLIA/none so every existing lab is untouched (pure ALTER+DEFAULT,
  // no cascading writes). Director-attested via nys_confirmed_by/_at.
  ensure("primary_regime",   "ALTER TABLE labs ADD COLUMN primary_regime TEXT NOT NULL DEFAULT 'CLIA'");   // CLIA | NYS-CLEP
  ensure("nys_permit_type",  "ALTER TABLE labs ADD COLUMN nys_permit_type TEXT NOT NULL DEFAULT 'none'");  // none | in-state | out-of-state
  ensure("nys_confirmed_by", "ALTER TABLE labs ADD COLUMN nys_confirmed_by INTEGER");
  ensure("nys_confirmed_at", "ALTER TABLE labs ADD COLUMN nys_confirmed_at TEXT");
  // NYS CLEP PR 3 (2026-12-17): the technical director permit categories on the lab's NYS permit, as the lab enters them
  // (JSON array of 10 NYCRR 58-6.4(f) paragraph numbers, shared/nysCq.ts). Blank until entered; never defaulted.
  ensure("nys_permit_categories", "ALTER TABLE labs ADD COLUMN nys_permit_categories TEXT");
  // 2026-09-30 — Inventory kiosk (CLIA+PIN) RETIRED. Its login/session endpoints
  // and the InventoryKioskPage are gone; the shared-PIN columns are dead. Drop
  // them (guarded: existence-checked, try/catch so a failure logs instead of
  // crashing boot). The Staff Portal's Adjust Inventory module (individual login)
  // is unaffected.
  for (const col of [
    "inventory_pin_hash",
    "inventory_pin_salt",
    "inventory_pin_updated_at",
    "inventory_pin_locked_until",
    "inventory_pin_failed_attempts",
  ]) {
    try {
      const cols = (sqlite.prepare("PRAGMA table_info(labs)").all() as { name: string }[]).map((c) => c.name);
      if (cols.includes(col)) sqlite.exec(`ALTER TABLE labs DROP COLUMN ${col}`);
    } catch (e: any) {
      console.warn(`[migration] could not drop labs.${col}:`, e?.message || e);
    }
  }

  // 2026-09-30 — Staff Portal CLIA+PIN kiosk RETIRED. The Staff Portal now uses
  // real email+password accounts (auth-unification), so the shared-PIN columns are
  // dead. Drop them. Guarded: only drops a column that still exists, and a failure
  // is logged rather than allowed to crash boot. (The separate inventory kiosk PIN
  // columns above are untouched; they are retired in their own cleanup.)
  for (const col of [
    "staff_portal_pin_hash",
    "staff_portal_pin_salt",
    "staff_portal_pin_updated_at",
    "staff_portal_pin_locked_until",
    "staff_portal_pin_failed_attempts",
  ]) {
    try {
      const cols = (sqlite.prepare("PRAGMA table_info(labs)").all() as { name: string }[]).map((c) => c.name);
      if (cols.includes(col)) sqlite.exec(`ALTER TABLE labs DROP COLUMN ${col}`);
    } catch (e: any) {
      console.warn(`[migration] could not drop labs.${col}:`, e?.message || e);
    }
  }

  // Enterprise inventory (VeritaStock multi-location). Nullable self-FK:
  // null means this lab is standalone or a warehouse; a set value means
  // this lab is a stockroom location reporting to that warehouse lab. One
  // column models the whole warehouse/location hierarchy and is fully
  // reversible. No backfill, no cascading writes (the lab_members incident
  // rule): the column is added empty and only ever set by an explicit
  // PATCH from an owner/admin.
  ensure("parent_warehouse_lab_id", "ALTER TABLE labs ADD COLUMN parent_warehouse_lab_id INTEGER");

  // 2026-07-31 — Laboratory Medical Director designation. Records WHO the
  // lab's medical director is so (a) the Lab Members page can label them and
  // (b) VeritaPolicy approval steps whose required_role = 'medical_director'
  // route to that person instead of collapsing to "any member" (the prior
  // Phase-2 fallback in server/veritapolicyApproval.ts). Stored by EMAIL, not
  // user_id, so it can be set for someone who is still a PENDING invite (they
  // have no user account yet); the approval engine resolves the email to an
  // ACTIVE member at check time and, until that member exists, keeps the
  // permissive fallback so no lab is ever locked out of policy approvals.
  // Nullable, no backfill, set only by an explicit owner/admin (or admin
  // endpoint) write — same non-destructive ALTER+DEFAULT discipline as above.
  ensure("medical_director_email", "ALTER TABLE labs ADD COLUMN medical_director_email TEXT");
  ensure("medical_director_name",  "ALTER TABLE labs ADD COLUMN medical_director_name TEXT");
  // 2026-09-30 — System/Organization entity (Phase 1, docs/SYSTEM_ENTITY_DESIGN.md).
  // Nullable link to organizations.id: NULL = standalone lab (behaves exactly as
  // today; this is the entire backward-compat guarantee), non-null = member of
  // that system. Added empty with no backfill here (the admin backfill endpoint
  // links the existing implicit systems). Plain INTEGER, not a REFERENCES clause,
  // because organizations is created just below this block (same pattern as
  // parent_warehouse_lab_id). Pure grouping in Phase 1; no seat/role/billing read
  // from it yet, so the column is inert and fully reversible until consumed.
  ensure("organization_id",        "ALTER TABLE labs ADD COLUMN organization_id INTEGER");
  // Bug 4 (2026-10-09): the lab's Staff Portal band ('small' 25 / 'medium' 100 /
  // 'large' 250 staff, server/stripe.ts STAFF_PORTAL_BANDS). NULL = not set. Set
  // by POST /api/admin/set-lab-staff-portal-band; the Members page shows staff
  // used of the band (server/labSeats.ts).
  ensure("staff_portal_band",      "ALTER TABLE labs ADD COLUMN staff_portal_band TEXT");
}

// ── Organizations (System entity) — Phase 1 of docs/SYSTEM_ENTITY_DESIGN.md ──
// A first-class "system": one customer that owns multiple labs. Introduced as a
// PURE GROUPING. labs.organization_id links a lab to its system; the readiness
// roll-up and lab switcher will group by it (PR C). Seats, roles, and billing
// are NOT read from these tables yet (Phase 2/3). They exist now so the admin
// backfill (PR B) can link the already-live implicit systems (labs sharing one
// owner_user_id) with zero behavior change. Fully reversible: inert until
// consumed. Every column is in the CREATE below so a fresh boot is complete;
// the PRAGMA-checked ALTERs guard an earlier partial ship (CLAUDE.md NEW DB
// TABLE RULE).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS organizations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    billing_owner_user_id INTEGER,
    plan TEXT,
    active_seat_pool INTEGER,
    staff_seat_band TEXT,
    subscription_status TEXT,
    subscription_expires_at TEXT,
    stripe_customer_id TEXT,
    stripe_subscription_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (billing_owner_user_id) REFERENCES users(id)
  );
  CREATE TABLE IF NOT EXISTS organization_members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    organization_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    org_role TEXT NOT NULL DEFAULT 'org_admin',
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (organization_id) REFERENCES organizations(id),
    FOREIGN KEY (user_id) REFERENCES users(id),
    UNIQUE(organization_id, user_id)
  );
`);
// Defensive ALTERs: no-ops on the fresh CREATE above; add any column missing
// from an earlier partial ship. created_at/updated_at fall back to plain TEXT
// because SQLite cannot ALTER ADD a column with a non-constant default.
{
  const orgCols = (sqlite.prepare("PRAGMA table_info(organizations)").all() as any[]).map((c: any) => c.name);
  const ensureOrg = (col: string, sql: string) => { if (!orgCols.includes(col)) { try { sqlite.exec(sql); orgCols.push(col); } catch {} } };
  ensureOrg("name",                    "ALTER TABLE organizations ADD COLUMN name TEXT");
  ensureOrg("billing_owner_user_id",   "ALTER TABLE organizations ADD COLUMN billing_owner_user_id INTEGER");
  ensureOrg("plan",                    "ALTER TABLE organizations ADD COLUMN plan TEXT");
  ensureOrg("active_seat_pool",        "ALTER TABLE organizations ADD COLUMN active_seat_pool INTEGER");
  ensureOrg("staff_seat_band",         "ALTER TABLE organizations ADD COLUMN staff_seat_band TEXT");
  ensureOrg("subscription_status",     "ALTER TABLE organizations ADD COLUMN subscription_status TEXT");
  ensureOrg("subscription_expires_at", "ALTER TABLE organizations ADD COLUMN subscription_expires_at TEXT");
  ensureOrg("stripe_customer_id",      "ALTER TABLE organizations ADD COLUMN stripe_customer_id TEXT");
  ensureOrg("stripe_subscription_id",  "ALTER TABLE organizations ADD COLUMN stripe_subscription_id TEXT");
  ensureOrg("created_at",              "ALTER TABLE organizations ADD COLUMN created_at TEXT");
  ensureOrg("updated_at",              "ALTER TABLE organizations ADD COLUMN updated_at TEXT");
  ensureOrg("finding_due_days",        "ALTER TABLE organizations ADD COLUMN finding_due_days INTEGER");
  // VeritaLab certificate reminder schedule (2026-12-23; server/certificateReminderSchedule.ts): JSON list of point keys, NULL = default.
  ensureOrg("cert_reminder_points",    "ALTER TABLE organizations ADD COLUMN cert_reminder_points TEXT");
  // CMS 209 layout (2026-12-24; shared/cms209Layout.ts, server/cms209Layout.ts): 'per_position', or NULL = per person (the default).
  ensureOrg("cms209_layout",           "ALTER TABLE organizations ADD COLUMN cms209_layout TEXT");
  // VeritaDC prior system's name (2026-12-30; server/priorSystemName.ts): 1 = a PolicyStat record reads "the prior system", NULL = names PolicyStat (the default).
  ensureOrg("hide_prior_system_name",  "ALTER TABLE organizations ADD COLUMN hide_prior_system_name INTEGER");

  const omCols = (sqlite.prepare("PRAGMA table_info(organization_members)").all() as any[]).map((c: any) => c.name);
  const ensureOm = (col: string, sql: string) => { if (!omCols.includes(col)) { try { sqlite.exec(sql); omCols.push(col); } catch {} } };
  ensureOm("org_role",   "ALTER TABLE organization_members ADD COLUMN org_role TEXT NOT NULL DEFAULT 'org_admin'");
  ensureOm("status",     "ALTER TABLE organization_members ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
  ensureOm("created_at", "ALTER TABLE organization_members ADD COLUMN created_at TEXT");
  ensureOm("updated_at", "ALTER TABLE organization_members ADD COLUMN updated_at TEXT");
}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_org_members_org  ON organization_members(organization_id, status)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_org_members_user ON organization_members(user_id, status)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_labs_org ON labs(organization_id) WHERE organization_id IS NOT NULL`); } catch {}

// Roll-up groups (Michael 2026-11-16: "Could her consultants get a roll up of their labs with a bigger system roll up for
// angie? ... This would fit many larger systems regional director roll ups."; Phase 1, server/rollupGroups.ts). A named
// group of labs (a region, a consultant's labs) the readiness command center can be broken out by. Exactly one scope:
// organization_id (a system's groups, edited by its org_owner or org_admin) or owner_user_id (one person's own network,
// holding only labs they are a member of). Presentation only: a group never grants anyone access to a lab. Not the
// lab_groups table (people inside one lab). NEW DB TABLE RULE: CREATE + PRAGMA-checked ALTERs below.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS rollup_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'other',
    organization_id INTEGER,
    owner_user_id INTEGER,
    created_by_user_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (organization_id) REFERENCES organizations(id),
    FOREIGN KEY (owner_user_id) REFERENCES users(id)
  );
  CREATE TABLE IF NOT EXISTS rollup_group_labs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (group_id) REFERENCES rollup_groups(id),
    FOREIGN KEY (lab_id) REFERENCES labs(id),
    UNIQUE(group_id, lab_id)
  );
`);
{
  const rgCols = (sqlite.prepare("PRAGMA table_info(rollup_groups)").all() as any[]).map((c: any) => c.name);
  const ensureRg = (col: string, sql: string) => { if (!rgCols.includes(col)) { try { sqlite.exec(sql); rgCols.push(col); } catch {} } };
  ensureRg("name",               "ALTER TABLE rollup_groups ADD COLUMN name TEXT NOT NULL DEFAULT ''");
  ensureRg("kind",               "ALTER TABLE rollup_groups ADD COLUMN kind TEXT NOT NULL DEFAULT 'other'");
  ensureRg("organization_id",    "ALTER TABLE rollup_groups ADD COLUMN organization_id INTEGER");
  ensureRg("owner_user_id",      "ALTER TABLE rollup_groups ADD COLUMN owner_user_id INTEGER");
  ensureRg("created_by_user_id", "ALTER TABLE rollup_groups ADD COLUMN created_by_user_id INTEGER");
  ensureRg("created_at",         "ALTER TABLE rollup_groups ADD COLUMN created_at TEXT");
  ensureRg("updated_at",         "ALTER TABLE rollup_groups ADD COLUMN updated_at TEXT");
  const rglCols = (sqlite.prepare("PRAGMA table_info(rollup_group_labs)").all() as any[]).map((c: any) => c.name);
  const ensureRgl = (col: string, sql: string) => { if (!rglCols.includes(col)) { try { sqlite.exec(sql); rglCols.push(col); } catch {} } };
  ensureRgl("group_id",   "ALTER TABLE rollup_group_labs ADD COLUMN group_id INTEGER NOT NULL DEFAULT 0");
  ensureRgl("lab_id",     "ALTER TABLE rollup_group_labs ADD COLUMN lab_id INTEGER NOT NULL DEFAULT 0");
  ensureRgl("created_at", "ALTER TABLE rollup_group_labs ADD COLUMN created_at TEXT");
}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_rollup_groups_org   ON rollup_groups(organization_id) WHERE organization_id IS NOT NULL`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_rollup_groups_owner ON rollup_groups(owner_user_id) WHERE owner_user_id IS NOT NULL`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_rollup_group_labs_lab ON rollup_group_labs(lab_id)`); } catch {}

// Phase 3b (docs/SYSTEM_ENTITY_DESIGN.md): org-level billing, Option 1 =
// ONE subscription/renewal on the organization with PER-LAB line items (one
// invoice to the system, each lab a line item for the customer's own cost
// allocation). The org's own subscription fields (plan, subscription_status,
// subscription_expires_at, stripe_customer_id, stripe_subscription_id) already
// exist on the organizations table; this table holds the per-lab line items.
// System tier is custom-quoted, so annual_amount_cents is a negotiated input,
// not a computed rate. NEW DB TABLE RULE: CREATE + PRAGMA-checked ALTERs below.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS organization_billing_line_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    organization_id INTEGER NOT NULL,
    lab_id INTEGER,
    description TEXT,
    annual_amount_cents INTEGER NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'usd',
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (organization_id) REFERENCES organizations(id),
    FOREIGN KEY (lab_id) REFERENCES labs(id)
  );
`);
{
  const bliCols = (sqlite.prepare("PRAGMA table_info(organization_billing_line_items)").all() as any[]).map((c: any) => c.name);
  const ensureBli = (col: string, sql: string) => { if (!bliCols.includes(col)) { try { sqlite.exec(sql); bliCols.push(col); } catch {} } };
  ensureBli("organization_id",     "ALTER TABLE organization_billing_line_items ADD COLUMN organization_id INTEGER");
  ensureBli("lab_id",              "ALTER TABLE organization_billing_line_items ADD COLUMN lab_id INTEGER");
  ensureBli("description",         "ALTER TABLE organization_billing_line_items ADD COLUMN description TEXT");
  ensureBli("annual_amount_cents", "ALTER TABLE organization_billing_line_items ADD COLUMN annual_amount_cents INTEGER NOT NULL DEFAULT 0");
  ensureBli("currency",            "ALTER TABLE organization_billing_line_items ADD COLUMN currency TEXT NOT NULL DEFAULT 'usd'");
  ensureBli("status",              "ALTER TABLE organization_billing_line_items ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
  ensureBli("created_at",          "ALTER TABLE organization_billing_line_items ADD COLUMN created_at TEXT");
  ensureBli("updated_at",          "ALTER TABLE organization_billing_line_items ADD COLUMN updated_at TEXT");
}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_org_billing_items_org ON organization_billing_line_items(organization_id, status)`); } catch {}

// System repository: a shared document space for a system/organization, housed on
// the org's repository lab and keyed to organization_id so every lab in the system
// sees the same shared documents. URL-pointer model (consistent with VeritaScan,
// HIPAA-free): rows hold links to documents the system hosts elsewhere, never files.
// NEW DB TABLE RULE: CREATE + PRAGMA-checked ALTERs below.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS system_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    organization_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    category TEXT,
    url TEXT,
    doc_kind TEXT NOT NULL DEFAULT 'link',
    file_name TEXT,
    file_type TEXT,
    file_size INTEGER,
    file_data BLOB,
    hipaa_acknowledged INTEGER NOT NULL DEFAULT 0,
    hipaa_ack_at TEXT,
    added_by_user_id INTEGER,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (organization_id) REFERENCES organizations(id),
    FOREIGN KEY (added_by_user_id) REFERENCES users(id)
  );
`);
{
  const sysDocCols = (sqlite.prepare("PRAGMA table_info(system_documents)").all() as any[]).map((c: any) => c.name);
  const ensureSysDoc = (col: string, sql: string) => { if (!sysDocCols.includes(col)) { try { sqlite.exec(sql); sysDocCols.push(col); } catch {} } };
  ensureSysDoc("organization_id",  "ALTER TABLE system_documents ADD COLUMN organization_id INTEGER");
  ensureSysDoc("title",            "ALTER TABLE system_documents ADD COLUMN title TEXT");
  ensureSysDoc("description",      "ALTER TABLE system_documents ADD COLUMN description TEXT");
  ensureSysDoc("category",         "ALTER TABLE system_documents ADD COLUMN category TEXT");
  ensureSysDoc("url",              "ALTER TABLE system_documents ADD COLUMN url TEXT");
  ensureSysDoc("added_by_user_id", "ALTER TABLE system_documents ADD COLUMN added_by_user_id INTEGER");
  ensureSysDoc("status",           "ALTER TABLE system_documents ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
  ensureSysDoc("created_at",       "ALTER TABLE system_documents ADD COLUMN created_at TEXT");
  ensureSysDoc("updated_at",       "ALTER TABLE system_documents ADD COLUMN updated_at TEXT");
  // File uploads (coexist with URL-pointer links): doc_kind 'link' | 'file'.
  // Files are stored as BLOBs in the DB (same pattern as docx_blob/file_data
  // elsewhere), so they ARE included in the /api/admin/backup-db download, unlike
  // volume files. Each file upload requires a HIPAA acknowledgment.
  ensureSysDoc("doc_kind",           "ALTER TABLE system_documents ADD COLUMN doc_kind TEXT NOT NULL DEFAULT 'link'");
  ensureSysDoc("file_name",          "ALTER TABLE system_documents ADD COLUMN file_name TEXT");
  ensureSysDoc("file_type",          "ALTER TABLE system_documents ADD COLUMN file_type TEXT");
  ensureSysDoc("file_size",          "ALTER TABLE system_documents ADD COLUMN file_size INTEGER");
  ensureSysDoc("file_data",          "ALTER TABLE system_documents ADD COLUMN file_data BLOB");
  ensureSysDoc("hipaa_acknowledged", "ALTER TABLE system_documents ADD COLUMN hipaa_acknowledged INTEGER NOT NULL DEFAULT 0");
  ensureSysDoc("hipaa_ack_at",       "ALTER TABLE system_documents ADD COLUMN hipaa_ack_at TEXT");
}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_system_documents_org ON system_documents(organization_id, status)`); } catch {}

// ── VeritaScan custom questions (parking-lot #55) ──────────────────────────
// Labs author their own scan items alongside the curated 173-item master set
// (client/src/lib/veritaScanData.ts). Custom items are stored per-lab here and
// get their OWN per-scan status table so they can never collide with the master
// id space (veritascan_items.UNIQUE(scan_id, item_id)) and are scored in a
// SEPARATE section that does not count toward the standardized readiness %.
try {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS veritascan_custom_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lab_id INTEGER NOT NULL,
      domain TEXT,
      question TEXT NOT NULL,
      tjc TEXT, cap TEXT, cfr TEXT, aabb TEXT, cola TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      retired_at TEXT,
      created_by_user_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (lab_id) REFERENCES labs(id),
      FOREIGN KEY (created_by_user_id) REFERENCES users(id)
    );
    CREATE TABLE IF NOT EXISTS veritascan_custom_item_status (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scan_id INTEGER NOT NULL,
      custom_item_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'Not Assessed',
      notes TEXT,
      owner TEXT,
      due_date TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(scan_id, custom_item_id),
      FOREIGN KEY (scan_id) REFERENCES veritascan_scans(id),
      FOREIGN KEY (custom_item_id) REFERENCES veritascan_custom_items(id)
    );
  `);
} catch {}
{
  const vsCustCols = (sqlite.prepare("PRAGMA table_info(veritascan_custom_items)").all() as any[]).map((c: any) => c.name);
  const ensureCust = (col: string, sql: string) => { if (!vsCustCols.includes(col)) { try { sqlite.exec(sql); vsCustCols.push(col); } catch {} } };
  ensureCust("lab_id",             "ALTER TABLE veritascan_custom_items ADD COLUMN lab_id INTEGER");
  ensureCust("domain",             "ALTER TABLE veritascan_custom_items ADD COLUMN domain TEXT");
  ensureCust("question",           "ALTER TABLE veritascan_custom_items ADD COLUMN question TEXT");
  ensureCust("tjc",                "ALTER TABLE veritascan_custom_items ADD COLUMN tjc TEXT");
  ensureCust("cap",                "ALTER TABLE veritascan_custom_items ADD COLUMN cap TEXT");
  ensureCust("cfr",                "ALTER TABLE veritascan_custom_items ADD COLUMN cfr TEXT");
  ensureCust("aabb",               "ALTER TABLE veritascan_custom_items ADD COLUMN aabb TEXT");
  ensureCust("cola",               "ALTER TABLE veritascan_custom_items ADD COLUMN cola TEXT");
  ensureCust("status",             "ALTER TABLE veritascan_custom_items ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
  ensureCust("retired_at",         "ALTER TABLE veritascan_custom_items ADD COLUMN retired_at TEXT");
  ensureCust("created_by_user_id", "ALTER TABLE veritascan_custom_items ADD COLUMN created_by_user_id INTEGER");
  ensureCust("created_at",         "ALTER TABLE veritascan_custom_items ADD COLUMN created_at TEXT");
  ensureCust("updated_at",         "ALTER TABLE veritascan_custom_items ADD COLUMN updated_at TEXT");

  const vsStatCols = (sqlite.prepare("PRAGMA table_info(veritascan_custom_item_status)").all() as any[]).map((c: any) => c.name);
  const ensureStat = (col: string, sql: string) => { if (!vsStatCols.includes(col)) { try { sqlite.exec(sql); vsStatCols.push(col); } catch {} } };
  ensureStat("scan_id",        "ALTER TABLE veritascan_custom_item_status ADD COLUMN scan_id INTEGER");
  ensureStat("custom_item_id", "ALTER TABLE veritascan_custom_item_status ADD COLUMN custom_item_id INTEGER");
  ensureStat("status",         "ALTER TABLE veritascan_custom_item_status ADD COLUMN status TEXT NOT NULL DEFAULT 'Not Assessed'");
  ensureStat("notes",          "ALTER TABLE veritascan_custom_item_status ADD COLUMN notes TEXT");
  ensureStat("owner",          "ALTER TABLE veritascan_custom_item_status ADD COLUMN owner TEXT");
  ensureStat("due_date",       "ALTER TABLE veritascan_custom_item_status ADD COLUMN due_date TEXT");
  ensureStat("updated_at",     "ALTER TABLE veritascan_custom_item_status ADD COLUMN updated_at TEXT");
}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_vs_custom_items_lab ON veritascan_custom_items(lab_id, status)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_vs_custom_status_scan ON veritascan_custom_item_status(scan_id)`); } catch {}

// users.default_lab_id — bare-route redirect target (per doc Section 4).
// Updated on every authenticated page hit in Phase 2; not the source of
// truth for scope. URL is. Nullable; FK to labs is informational only
// (sqlite ALTER doesn't add real FK constraints post-hoc, matches the
// pattern used for users.lab_id above).
if (!colNames.includes("default_lab_id")) {
  try { sqlite.exec("ALTER TABLE users ADD COLUMN default_lab_id INTEGER REFERENCES labs(id)"); } catch {}
}

// ─────────────────────────────────────────────────────────────────────────────────
// Multi-Lab Tier 2 — Phase 1: backfill
// Doc: docs/scoping-multi-lab-tier2.md, Section 5 Phase 1.
// Populate lab_members from existing users + user_seats. Copy plan and
// subscription state from each owner's users row to their primary labs
// row. Set users.default_lab_id to each user's primary lab.
// Idempotent: every step is skip-if-present. No reader/writer changes.
// ─────────────────────────────────────────────────────────────────────────────────
{
  // Step 1: DISABLED 2026-05-24. This step previously created a
  // lab_members row for every user with users.lab_id IS NOT NULL. It was
  // intended as a one-time backfill for Phase 1 rollout, but ran on every
  // server boot. Combined with the now-disabled seat backfill above
  // (db.ts:1266) which overwrote seat users' users.lab_id on every boot,
  // this cascade produced spurious lab_members rows whenever an owner's
  // users.lab_id changed between deploys. The 4 phantom Milford rows on
  // 2026-05-24 20:57:34 (Daniela Rivera, Jeff Moore, David McCormick,
  // lisa.j.veri) were created by exactly this mechanism.
  //
  // Going forward, lab_members rows are created ONLY by the explicit
  // invite endpoints (/api/account/seats POST, /api/labs/:labId/members
  // POST, /api/labs/me/add, /api/admin/add-lab-membership,
  // /api/admin/provision-comp-lab). Each insert is audit_log'd so any
  // future spurious row has a traceable source.
  const memberInserted = 0;

  // Step 2: copy plan / subscription / Stripe state from each owner's
  // users row to their primary labs row, only if the labs column is
  // currently NULL. This is a one-shot snapshot; Phase 4 will make
  // labs the authoritative writer. Avoid overwriting in case a later
  // Phase has already populated the labs row.
  let subsCopied = 0;
  const ownerUsers = sqlite.prepare(`
    SELECT id AS user_id, plan, subscription_status, subscription_expires_at, plan_expires_at,
           stripe_customer_id, stripe_subscription_id, study_credits, has_completed_onboarding,
           preferred_pt_vendor
    FROM users WHERE id IN (SELECT DISTINCT owner_user_id FROM labs)
  `).all() as any[];

  for (const u of ownerUsers) {
    const primaryLab = sqlite.prepare(
      "SELECT * FROM labs WHERE owner_user_id = ? ORDER BY id ASC LIMIT 1"
    ).get(u.user_id) as any;
    if (!primaryLab) continue;

    const updates: string[] = [];
    const values: any[] = [];
    const maybe = (col: string, val: any) => {
      if (primaryLab[col] == null && val != null) {
        updates.push(`${col} = ?`);
        values.push(val);
      }
    };
    maybe("plan", u.plan);
    maybe("subscription_status", u.subscription_status);
    maybe("subscription_expires_at", u.subscription_expires_at);
    maybe("plan_expires_at", u.plan_expires_at);
    maybe("stripe_customer_id", u.stripe_customer_id);
    maybe("stripe_subscription_id", u.stripe_subscription_id);
    maybe("study_credits", u.study_credits);
    maybe("has_completed_onboarding", u.has_completed_onboarding);
    maybe("preferred_pt_vendor", u.preferred_pt_vendor);

    if (updates.length) {
      values.push(primaryLab.id);
      sqlite.prepare(`UPDATE labs SET ${updates.join(", ")}, updated_at = (datetime('now')) WHERE id = ?`).run(...values);
      subsCopied++;
    }
  }

  // Step 3: set users.default_lab_id from each user's primary
  // membership (or first active membership) if currently NULL. This
  // is the bare-/dashboard redirect target per doc Section 4.
  let defaultsSet = 0;
  const usersNeedingDefault = sqlite.prepare(
    "SELECT id FROM users WHERE default_lab_id IS NULL"
  ).all() as any[];
  for (const u of usersNeedingDefault) {
    const m = sqlite.prepare(
      "SELECT lab_id FROM lab_members WHERE user_id = ? AND status = 'active' ORDER BY is_primary_lab DESC, id ASC LIMIT 1"
    ).get(u.id) as any;
    if (m) {
      sqlite.prepare("UPDATE users SET default_lab_id = ? WHERE id = ?").run(m.lab_id, u.id);
      defaultsSet++;
    }
  }

  if (memberInserted > 0 || subsCopied > 0 || defaultsSet > 0) {
    console.log(`[migration] Multi-lab Phase 1: ${memberInserted} member(s) inserted, ${subsCopied} primary lab(s) had subscription state copied, ${defaultsSet} user(s) got default_lab_id`);
  }
}

// Multi-Lab Tier 2 — Phase 3 (VeritaCheck / studies module):
// lab_id is the data-routing key going forward (doc: scoping-multi-lab-tier2.md
// Section 5 Phase 3). user_id stays as the audit-trail "creator" column.
// Idempotent backfill below maps each studies row to its user's lab.
{
  const studyCols = (sqlite.prepare("PRAGMA table_info(studies)").all() as any[]).map(c => c.name);
  if (!studyCols.includes("lab_id")) {
    try { sqlite.exec("ALTER TABLE studies ADD COLUMN lab_id INTEGER REFERENCES labs(id)"); } catch {}
  }
}
try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_studies_lab_id ON studies(lab_id, id DESC)"); } catch {}

// Backfill: studies.lab_id = the user's lab_id. Skip rows that already
// have lab_id set (subsequent runs are no-ops). Studies created by seat
// users inherit the owner's lab through users.lab_id, which the Tier 1
// backfill (db.ts:1188-1260) already aligned.
{
  const backfilled = sqlite.prepare(`
    UPDATE studies
    SET lab_id = (SELECT u.lab_id FROM users u WHERE u.id = studies.user_id)
    WHERE lab_id IS NULL
      AND user_id IS NOT NULL
      AND (SELECT u.lab_id FROM users u WHERE u.id = studies.user_id) IS NOT NULL
  `).run();
  if (backfilled.changes > 0) {
    console.log(`[migration] Multi-lab Phase 3 (studies): backfilled lab_id on ${backfilled.changes} row(s)`);
  }
}

// Plan/tier definitions: seat limits, pricing, bed ranges
export const PLAN_SEATS: Record<string, number> = {
  clinic: 2,
  community: 5,
  hospital: 15,
  enterprise: 25,
  free: 1,
  per_study: 1,
  waived: 1,
  veritacheck_only: 1,
  large_hospital: 25,
  lab: 25,
};

// parking-lot #33 view-only seat caps per CLAUDE.md sec 10. Clinic 1,
// Community 2, Hospital 3, with a $99/yr add-on rate for extras. Older
// plans (waived, per_study, free, veritacheck_only) get 1 to cover the
// medical director or designee role. Enterprise / large_hospital / lab
// get 5 since they cover system-scale labs with multiple reviewer roles.
export const PLAN_VIEW_ONLY_SEATS: Record<string, number> = {
  clinic: 1,
  community: 2,
  hospital: 3,
  enterprise: 5,
  large_hospital: 5,
  lab: 5,
  waived: 1,
  veritacheck_only: 1,
  per_study: 1,
  free: 0,
};

export const PLAN_BED_RANGES: Record<string, [number, number]> = {
  clinic: [0, 25],
  community: [26, 100],
  hospital: [101, 300],
  enterprise: [301, Infinity],
};

// Tier and seats only: the price shown with a suggestion is the list in force (shared/pricing.ts), added by the route.
// (PLAN_PRICES, the retired 2025 list this used to return, had no other reader and was removed 2026-12-23.)
export function suggestTierFromBeds(beds: number): { tier: string; label: string; seats: number } {
  if (beds <= 25) return { tier: 'clinic', label: 'Clinic', seats: 2 };
  if (beds <= 100) return { tier: 'community', label: 'Community', seats: 5 };
  if (beds <= 300) return { tier: 'hospital', label: 'Hospital', seats: 15 };
  return { tier: 'enterprise', label: 'System', seats: 25 };
}

// ─────────────────────────────────────────────────────────────────────────────────
// Audit log table - records before/after state for all destructive operations
// ─────────────────────────────────────────────────────────────────────────────────
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    owner_user_id INTEGER,
    module TEXT NOT NULL,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    entity_label TEXT,
    before_json TEXT,
    after_json TEXT,
    ip_address TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

// Nightly snapshots table - full data dump per user, kept 30 days
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS nightly_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    snapshot_date TEXT NOT NULL,
    modules_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, snapshot_date)
  )
`);

// Index for fast audit log queries
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_audit_log_user ON audit_log(owner_user_id, created_at DESC)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_audit_log_module ON audit_log(module, entity_type, entity_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_snapshots_user ON nightly_snapshots(user_id, snapshot_date DESC)`); } catch {}

// (Labs schema + Phase 0/1 backfill blocks moved up in source order to
// before the Phase 3.1 studies.lab_id backfill so a fresh build-container
// DB does not crash on `no such column: u.lab_id`. See top of file.)

// Multi-Lab Tier 2 — Phase 4.4: operator's lab gets permanent enterprise.
// Mirrors the user-row update at db.ts:866 but on the LAB row. After Phase
// 4.x ships, lab.plan is the authoritative source for subscription gates
// (Phase 4.3a/b/c), so this UPDATE is what actually keeps the operator on
// enterprise. The line 866 user update stays for the dual-write window.
//
// Identity is by CLIA (OWNER_CLIA constant from server/constants.ts), not
// email. Reason: feedback_target_lab_not_email.md — emails are auth
// identity, CLIA is data identity. Per parking-lot #11 once multi-lab
// activates the operator email may own more than one lab; only the one
// matching OWNER_CLIA gets the permanent-enterprise force-upgrade.
try {
  const opLabRow = sqlite.prepare("SELECT id, plan FROM labs WHERE clia_number = ? LIMIT 1").get(OWNER_CLIA) as any;
  if (opLabRow) {
    const PLAN_RANK_FOR_OP: Record<string, number> = { free: 0, per_study: 1, veritacheck_only: 2, community: 3, lab: 4, hospital: 5, large_hospital: 6, enterprise: 7, waived: 7 };
    const currentRank = PLAN_RANK_FOR_OP[opLabRow?.plan] ?? 0;
    const targetRank = PLAN_RANK_FOR_OP["enterprise"] ?? 7;
    if (currentRank <= targetRank) {
      sqlite.prepare(
        "UPDATE labs SET plan = 'enterprise', subscription_status = 'active', subscription_expires_at = '2099-12-31T00:00:00.000Z', plan_expires_at = '2099-12-31T00:00:00.000Z', study_credits = 99999, updated_at = ? WHERE id = ?"
      ).run(new Date().toISOString(), opLabRow.id);
    }
  }
} catch (err: any) {
  console.warn("[multi-lab] Phase 4.4 operator-lab permanent-enterprise force-upgrade failed:", err?.message);
}

// VeritaPolicy tables
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritapolicy_settings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE,
    has_blood_bank INTEGER NOT NULL DEFAULT 1, -- deprecated: no longer used in UI or auto-N/A logic; safe to drop in a future migration
    has_transplant INTEGER NOT NULL DEFAULT 0, -- deprecated: no longer used in UI or auto-N/A logic; safe to drop in a future migration
    has_microbiology INTEGER NOT NULL DEFAULT 1, -- deprecated: no longer used in UI or auto-N/A logic; safe to drop in a future migration
    has_maternal_serum INTEGER NOT NULL DEFAULT 0, -- deprecated: no longer used in UI or auto-N/A logic; safe to drop in a future migration
    is_independent INTEGER NOT NULL DEFAULT 0,
    waived_only INTEGER NOT NULL DEFAULT 0, -- deprecated: no longer used in UI or auto-N/A logic; safe to drop in a future migration
    setup_complete INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritapolicy_lab_policies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    policy_number TEXT,
    policy_name TEXT NOT NULL,
    owner TEXT,
    status TEXT NOT NULL DEFAULT 'not_started',
    last_reviewed TEXT,
    next_review TEXT,
    document_name TEXT,
    document_path TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritapolicy_requirement_status (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    requirement_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'not_started',
    is_na INTEGER NOT NULL DEFAULT 0,
    na_reason TEXT,
    lab_policy_id INTEGER,
    notes TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, requirement_id)
  )
`);

try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_veritapolicy_req_user ON veritapolicy_requirement_status(user_id, requirement_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_veritapolicy_policies_user ON veritapolicy_lab_policies(user_id)`); } catch {}
// Add policy_name column to requirement_status (stores free-text policy name entered by user)
try { sqlite.exec(`ALTER TABLE veritapolicy_requirement_status ADD COLUMN policy_name TEXT`); } catch {}
// Add accreditation_body to settings (tjc | cap | both)
try { sqlite.exec(`ALTER TABLE veritapolicy_settings ADD COLUMN accreditation_body TEXT NOT NULL DEFAULT 'tjc'`); } catch {}

// VeritaPolicy Master List status -- per-user state for the 96 polished policies
// (keyed by string policy_id from VERITAPOLICY_MASTER_LIST). Mirrors the
// in-app tracker against the same dataset the Excel export uses.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritapolicy_master_status (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    policy_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'not_started',
    is_na INTEGER NOT NULL DEFAULT 0,
    na_reason TEXT,
    our_policy_name TEXT,
    notes TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, policy_id)
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_veritapolicy_master_user ON veritapolicy_master_status(user_id, policy_id)`); } catch {}

// Per-lab CUSTOM policy entries. The built-in expected-policy catalog
// (server/veritapolicyMasterList.ts) is static code, so a lab cannot add a
// required policy that is not on it (e.g. a Chemical Hygiene Plan CAP requires).
// These rows are appended to the lab's master-list response and reuse
// veritapolicy_master_status (keyed by policy_id "custom-<id>") for per-lab
// status / our-policy-name / N/A, exactly like a built-in row.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritapolicy_custom_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    policy_name TEXT NOT NULL,
    section TEXT NOT NULL DEFAULT 'Custom',
    service_line TEXT NOT NULL DEFAULT 'all',
    description TEXT,
    cfr_citations TEXT,
    tjc_citations TEXT,
    cap_citations TEXT,
    cola_citations TEXT,
    aabb_citations TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_veritapolicy_custom_lab ON veritapolicy_custom_entries(lab_id)`); } catch {}
// Defensive column ensure (new-table migration rule): add any column missing on
// a pre-existing table so a live DB is never short a column.
try {
  const vceCols = (sqlite.prepare("PRAGMA table_info(veritapolicy_custom_entries)").all() as { name: string }[]).map(c => c.name);
  const vceEnsure: [string, string][] = [
    ["section", "ALTER TABLE veritapolicy_custom_entries ADD COLUMN section TEXT NOT NULL DEFAULT 'Custom'"],
    ["service_line", "ALTER TABLE veritapolicy_custom_entries ADD COLUMN service_line TEXT NOT NULL DEFAULT 'all'"],
    ["description", "ALTER TABLE veritapolicy_custom_entries ADD COLUMN description TEXT"],
    ["cfr_citations", "ALTER TABLE veritapolicy_custom_entries ADD COLUMN cfr_citations TEXT"],
    ["tjc_citations", "ALTER TABLE veritapolicy_custom_entries ADD COLUMN tjc_citations TEXT"],
    ["cap_citations", "ALTER TABLE veritapolicy_custom_entries ADD COLUMN cap_citations TEXT"],
    ["cola_citations", "ALTER TABLE veritapolicy_custom_entries ADD COLUMN cola_citations TEXT"],
    ["aabb_citations", "ALTER TABLE veritapolicy_custom_entries ADD COLUMN aabb_citations TEXT"],
    ["notes", "ALTER TABLE veritapolicy_custom_entries ADD COLUMN notes TEXT"],
  ];
  for (const [c, sql] of vceEnsure) if (!vceCols.includes(c)) { try { sqlite.exec(sql); } catch {} }
} catch {}

// Per-lab artifact storage: when a lab uploads custom-formatted DOCX policy
// files (e.g. SCAHC's facility template), they're stored here as BLOBs keyed
// by (lab_id, policy_id). The DOCX download routes check this table first
// before falling back to the generic VeritaAssure-branded generator.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritapolicy_lab_artifacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    policy_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    docx_blob BLOB NOT NULL,
    source TEXT NOT NULL DEFAULT 'admin_upload',
    uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
    uploaded_by INTEGER,
    UNIQUE(lab_id, policy_id)
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_veritapolicy_lab_artifacts_lab ON veritapolicy_lab_artifacts(lab_id)`); } catch {}

// In-app Getting Started manual ticks (parking lot #72, 2026-10-07): the only
// stored state of the checklist. Every other step is derived live from the
// lab's tables (server/gettingStarted.ts). Keys: the two Phase-5 manual steps
// and 'card.dismissed'.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS lab_onboarding_checks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    step_key TEXT NOT NULL,
    checked INTEGER NOT NULL DEFAULT 1,
    checked_by_user_id INTEGER,
    checked_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(lab_id, step_key)
  )
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(lab_onboarding_checks)").all() as { name: string }[]).map((c) => c.name);
  // Future columns added via ALTER TABLE go here, gated on !cols.includes("colname").
  void cols;
}

// Per-lab house policy numbers for house DOCX formats (parking lot #71,
// 2026-10-07): the client's own numbering ("Gen 31") and revision tag per
// catalog policy_id. Entered by us or the lab through the admin endpoint,
// never generated. Read by the DOCX download routes when the lab's
// veritapolicy_settings.docx_format is a house format.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritapolicy_house_numbers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    policy_id TEXT NOT NULL,
    house_number TEXT,
    revision TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(lab_id, policy_id)
  )
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(veritapolicy_house_numbers)").all() as { name: string }[]).map((c) => c.name);
  // Future columns added via ALTER TABLE go here, gated on !cols.includes("colname").
  void cols;
}

// Migration sentinel for veritapolicy_lab_artifacts (no schema changes yet
// but keeps the pattern in place for future ALTER TABLE additions).
{
  const cols = (sqlite.prepare("PRAGMA table_info(veritapolicy_lab_artifacts)").all() as { name: string }[]).map((c) => c.name);
  // Future columns added via ALTER TABLE go here, gated on !cols.includes("colname").
  void cols;
}

// ALTER TABLE migration for veritapolicy_master_status
{
  const vmsCols = sqlite.prepare("PRAGMA table_info(veritapolicy_master_status)").all() as { name: string }[];
  const vmsColNames = vmsCols.map((c) => c.name);
  if (vmsCols.length > 0) {
    if (!vmsColNames.includes("is_na")) {
      try { sqlite.exec("ALTER TABLE veritapolicy_master_status ADD COLUMN is_na INTEGER NOT NULL DEFAULT 0"); } catch {}
    }
    if (!vmsColNames.includes("na_reason")) {
      try { sqlite.exec("ALTER TABLE veritapolicy_master_status ADD COLUMN na_reason TEXT"); } catch {}
    }
    if (!vmsColNames.includes("our_policy_name")) {
      try { sqlite.exec("ALTER TABLE veritapolicy_master_status ADD COLUMN our_policy_name TEXT"); } catch {}
    }
    if (!vmsColNames.includes("notes")) {
      try { sqlite.exec("ALTER TABLE veritapolicy_master_status ADD COLUMN notes TEXT"); } catch {}
    }
  }
}

// Phase 3 Cluster 1 (Transfusion) — one-shot migration: forward existing
// per-source-policy status entries (IDs 41-65) onto the combined-policy
// IDs (97-102). Idempotent: gated by the existence of any source row in
// the status table. Migration rule per the plan: lowest-completion wins.
// N/A only if ALL absorbed source rows for a given (user, combined) were
// N/A. our_policy_name and notes are concatenated (deduped, "; "-joined)
// so the lab does not lose context they entered against source rows.
{
  const SOURCE_TO_COMBINED: Record<string, string> = {
    "41": "97",
    "49": "98", "50": "98", "51": "98",
    "42": "99", "44": "99", "45": "99", "46": "99", "47": "99",
    "48": "99", "55": "99", "56": "99", "57": "99",
    "52": "100", "53": "100", "54": "100", "58": "100", "59": "100", "60": "100",
    "61": "101", "62": "101",
    "43": "102", "63": "102", "64": "102", "65": "102",
  };
  const STATUS_RANK: Record<string, number> = {
    "not_started": 0,
    "in_progress": 1,
    "complete": 2,
  };
  const STATUS_FROM_RANK = ["not_started", "in_progress", "complete"];

  try {
    const sourceIds = Object.keys(SOURCE_TO_COMBINED);
    const placeholders = sourceIds.map(() => "?").join(",");
    const stale = sqlite.prepare(
      `SELECT user_id, policy_id, status, is_na, na_reason, our_policy_name, notes
       FROM veritapolicy_master_status WHERE policy_id IN (${placeholders})`
    ).all(...sourceIds) as Array<{
      user_id: number; policy_id: string; status: string; is_na: number;
      na_reason: string | null; our_policy_name: string | null; notes: string | null;
    }>;

    if (stale.length > 0) {
      // Group by (user_id, combined_id)
      const byUserCombined = new Map<string, typeof stale>();
      for (const row of stale) {
        const combinedId = SOURCE_TO_COMBINED[row.policy_id];
        const k = `${row.user_id}|${combinedId}`;
        if (!byUserCombined.has(k)) byUserCombined.set(k, []);
        byUserCombined.get(k)!.push(row);
      }

      const upsert = sqlite.prepare(
        `INSERT INTO veritapolicy_master_status
           (user_id, policy_id, status, is_na, na_reason, our_policy_name, notes, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(user_id, policy_id) DO UPDATE SET
           status = excluded.status,
           is_na = excluded.is_na,
           na_reason = excluded.na_reason,
           our_policy_name = excluded.our_policy_name,
           notes = excluded.notes,
           updated_at = datetime('now')`
      );
      const dedupeJoin = (vals: Array<string | null>) => {
        const seen: string[] = [];
        for (const v of vals) {
          for (const part of (v || "").split(/;\s*/)) {
            const t = part.trim();
            if (t && !seen.includes(t)) seen.push(t);
          }
        }
        return seen.join("; ") || null;
      };

      let migratedCount = 0;
      for (const [k, rows] of Array.from(byUserCombined)) {
        const [userIdStr, combinedId] = k.split("|");
        const userId = Number(userIdStr);
        const allNa = rows.every(r => r.is_na === 1);
        let combinedStatus: string;
        let combinedIsNa: number;
        if (allNa) {
          combinedStatus = "not_started";
          combinedIsNa = 1;
        } else {
          // Lowest-completion wins among non-N/A rows
          const ranks = rows.filter(r => r.is_na !== 1).map(r => STATUS_RANK[r.status] ?? 0);
          const minRank = Math.min(...ranks);
          combinedStatus = STATUS_FROM_RANK[minRank];
          combinedIsNa = 0;
        }
        upsert.run(
          userId,
          combinedId,
          combinedStatus,
          combinedIsNa,
          dedupeJoin(rows.map(r => r.na_reason)),
          dedupeJoin(rows.map(r => r.our_policy_name)),
          dedupeJoin(rows.map(r => r.notes)),
        );
        migratedCount += 1;
      }

      // Delete the original source-id rows now that they've been folded into
      // the combined-policy rows. Safe because UNIQUE(user_id, policy_id)
      // guarantees the upsert created the new rows.
      const delStmt = sqlite.prepare(
        `DELETE FROM veritapolicy_master_status WHERE policy_id IN (${placeholders})`
      );
      const delResult = delStmt.run(...sourceIds);
      console.log(
        `[migration] VeritaPolicy Phase 3 Cluster 1: folded ${stale.length} ` +
        `source-id status rows into ${migratedCount} combined-policy rows ` +
        `(deleted ${delResult.changes} source rows).`
      );
    }
  } catch (err: any) {
    console.error("[migration] VeritaPolicy Phase 3 Cluster 1 failed:", err.message);
  }
}

// Phase 3 Cluster 2 (Personnel) — same shape as Cluster 1 migration,
// different source-to-combined mapping. Folds 9 Personnel source-ID status
// rows (17-21, 91-94) into 3 combined IDs (103-105). Idempotent.
{
  const SOURCE_TO_COMBINED: Record<string, string> = {
    "17": "103", "91": "103", "92": "103", "93": "103", "94": "103",
    "18": "104", "19": "104", "20": "104",
    "21": "105",
  };
  const STATUS_RANK: Record<string, number> = {
    "not_started": 0, "in_progress": 1, "complete": 2,
  };
  const STATUS_FROM_RANK = ["not_started", "in_progress", "complete"];
  try {
    const sourceIds = Object.keys(SOURCE_TO_COMBINED);
    const placeholders = sourceIds.map(() => "?").join(",");
    const stale = sqlite.prepare(
      `SELECT user_id, policy_id, status, is_na, na_reason, our_policy_name, notes
       FROM veritapolicy_master_status WHERE policy_id IN (${placeholders})`
    ).all(...sourceIds) as Array<{
      user_id: number; policy_id: string; status: string; is_na: number;
      na_reason: string | null; our_policy_name: string | null; notes: string | null;
    }>;
    if (stale.length > 0) {
      const byUserCombined = new Map<string, typeof stale>();
      for (const row of stale) {
        const combinedId = SOURCE_TO_COMBINED[row.policy_id];
        const k = `${row.user_id}|${combinedId}`;
        if (!byUserCombined.has(k)) byUserCombined.set(k, []);
        byUserCombined.get(k)!.push(row);
      }
      const upsert = sqlite.prepare(
        `INSERT INTO veritapolicy_master_status
           (user_id, policy_id, status, is_na, na_reason, our_policy_name, notes, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(user_id, policy_id) DO UPDATE SET
           status = excluded.status, is_na = excluded.is_na,
           na_reason = excluded.na_reason, our_policy_name = excluded.our_policy_name,
           notes = excluded.notes, updated_at = datetime('now')`
      );
      const dedupeJoin = (vals: Array<string | null>) => {
        const seen: string[] = [];
        for (const v of vals) {
          for (const part of (v || "").split(/;\s*/)) {
            const t = part.trim();
            if (t && !seen.includes(t)) seen.push(t);
          }
        }
        return seen.join("; ") || null;
      };
      let migratedCount = 0;
      for (const [k, rows] of Array.from(byUserCombined)) {
        const [userIdStr, combinedId] = k.split("|");
        const userId = Number(userIdStr);
        const allNa = rows.every(r => r.is_na === 1);
        let combinedStatus: string;
        let combinedIsNa: number;
        if (allNa) {
          combinedStatus = "not_started";
          combinedIsNa = 1;
        } else {
          const ranks = rows.filter(r => r.is_na !== 1).map(r => STATUS_RANK[r.status] ?? 0);
          const minRank = Math.min(...ranks);
          combinedStatus = STATUS_FROM_RANK[minRank];
          combinedIsNa = 0;
        }
        upsert.run(
          userId, combinedId, combinedStatus, combinedIsNa,
          dedupeJoin(rows.map(r => r.na_reason)),
          dedupeJoin(rows.map(r => r.our_policy_name)),
          dedupeJoin(rows.map(r => r.notes)),
        );
        migratedCount += 1;
      }
      const delResult = sqlite.prepare(
        `DELETE FROM veritapolicy_master_status WHERE policy_id IN (${placeholders})`
      ).run(...sourceIds);
      console.log(
        `[migration] VeritaPolicy Phase 3 Cluster 2: folded ${stale.length} ` +
        `source-id status rows into ${migratedCount} combined-policy rows ` +
        `(deleted ${delResult.changes} source rows).`
      );
    }
  } catch (err: any) {
    console.error("[migration] VeritaPolicy Phase 3 Cluster 2 failed:", err.message);
  }
}

// Phase 3 Clusters 3-8 (batched) — same shape as Clusters 1 and 2.
// Folds 19 source-ID status rows into 6 combined IDs (106-111). One block
// covers six clusters (Waived/POCT, Molecular, Health Info Mgmt true-merge,
// Leadership Governance, Infection Prevention, HCT/P). Idempotent.
{
  const SOURCE_TO_COMBINED: Record<string, string> = {
    "85": "106", "86": "106", "87": "106", "88": "106",
    "75": "107", "76": "107", "77": "107",
    "25": "108", "26": "108", "27": "108",
    "29": "109", "30": "109", "31": "109", "32": "109",
    "22": "110", "23": "110",
    "82": "111", "83": "111", "84": "111",
  };
  const STATUS_RANK: Record<string, number> = {
    "not_started": 0, "in_progress": 1, "complete": 2,
  };
  const STATUS_FROM_RANK = ["not_started", "in_progress", "complete"];
  try {
    const sourceIds = Object.keys(SOURCE_TO_COMBINED);
    const placeholders = sourceIds.map(() => "?").join(",");
    const stale = sqlite.prepare(
      `SELECT user_id, policy_id, status, is_na, na_reason, our_policy_name, notes
       FROM veritapolicy_master_status WHERE policy_id IN (${placeholders})`
    ).all(...sourceIds) as Array<{
      user_id: number; policy_id: string; status: string; is_na: number;
      na_reason: string | null; our_policy_name: string | null; notes: string | null;
    }>;
    if (stale.length > 0) {
      const byUserCombined = new Map<string, typeof stale>();
      for (const row of stale) {
        const combinedId = SOURCE_TO_COMBINED[row.policy_id];
        const k = `${row.user_id}|${combinedId}`;
        if (!byUserCombined.has(k)) byUserCombined.set(k, []);
        byUserCombined.get(k)!.push(row);
      }
      const upsert = sqlite.prepare(
        `INSERT INTO veritapolicy_master_status
           (user_id, policy_id, status, is_na, na_reason, our_policy_name, notes, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(user_id, policy_id) DO UPDATE SET
           status = excluded.status, is_na = excluded.is_na,
           na_reason = excluded.na_reason, our_policy_name = excluded.our_policy_name,
           notes = excluded.notes, updated_at = datetime('now')`
      );
      const dedupeJoin = (vals: Array<string | null>) => {
        const seen: string[] = [];
        for (const v of vals) {
          for (const part of (v || "").split(/;\s*/)) {
            const t = part.trim();
            if (t && !seen.includes(t)) seen.push(t);
          }
        }
        return seen.join("; ") || null;
      };
      let migratedCount = 0;
      for (const [k, rows] of Array.from(byUserCombined)) {
        const [userIdStr, combinedId] = k.split("|");
        const userId = Number(userIdStr);
        const allNa = rows.every(r => r.is_na === 1);
        let combinedStatus: string;
        let combinedIsNa: number;
        if (allNa) {
          combinedStatus = "not_started";
          combinedIsNa = 1;
        } else {
          const ranks = rows.filter(r => r.is_na !== 1).map(r => STATUS_RANK[r.status] ?? 0);
          const minRank = Math.min(...ranks);
          combinedStatus = STATUS_FROM_RANK[minRank];
          combinedIsNa = 0;
        }
        upsert.run(
          userId, combinedId, combinedStatus, combinedIsNa,
          dedupeJoin(rows.map(r => r.na_reason)),
          dedupeJoin(rows.map(r => r.our_policy_name)),
          dedupeJoin(rows.map(r => r.notes)),
        );
        migratedCount += 1;
      }
      const delResult = sqlite.prepare(
        `DELETE FROM veritapolicy_master_status WHERE policy_id IN (${placeholders})`
      ).run(...sourceIds);
      console.log(
        `[migration] VeritaPolicy Phase 3 Clusters 3-8: folded ${stale.length} ` +
        `source-id status rows into ${migratedCount} combined-policy rows ` +
        `(deleted ${delResult.changes} source rows).`
      );
    }
  } catch (err: any) {
    console.error("[migration] VeritaPolicy Phase 3 Clusters 3-8 failed:", err.message);
  }
}

// Multi-Lab Tier 2 — Phase 3.2 (VeritaPolicy module):
// Add lab_id to all four veritapolicy_* tables and backfill from each row's
// user_id → users.lab_id. user_id columns stay (with their UNIQUE constraints)
// as audit-trail + transitional uniqueness; lab_id becomes the routing key
// for reads/writes. When multi-lab actually activates (parking-lot #11/#12),
// a follow-up will recreate these tables with UNIQUE(lab_id, ...) constraints.
{
  const tables = [
    "veritapolicy_settings",
    "veritapolicy_lab_policies",
    "veritapolicy_requirement_status",
    "veritapolicy_master_status",
  ];
  for (const t of tables) {
    const cols = (sqlite.prepare(`PRAGMA table_info(${t})`).all() as any[]).map(c => c.name);
    if (!cols.includes("lab_id")) {
      try { sqlite.exec(`ALTER TABLE ${t} ADD COLUMN lab_id INTEGER REFERENCES labs(id)`); } catch {}
    }
    try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_${t}_lab ON ${t}(lab_id)`); } catch {}
    const backfilled = sqlite.prepare(`
      UPDATE ${t}
      SET lab_id = (SELECT u.lab_id FROM users u WHERE u.id = ${t}.user_id)
      WHERE lab_id IS NULL
        AND user_id IS NOT NULL
        AND (SELECT u.lab_id FROM users u WHERE u.id = ${t}.user_id) IS NOT NULL
    `).run();
    if (backfilled.changes > 0) {
      console.log(`[migration] Multi-lab Phase 3.2 (${t}): backfilled lab_id on ${backfilled.changes} row(s)`);
    }
  }
}

// Multi-Lab Tier 2 — Phase 3.3 (VeritaPolicy): re-key veritapolicy_master_status
// and veritapolicy_settings from user_id to lab_id. Phase 3.2 added the lab_id
// column + backfill; this recreates the two legacy tables so the UNIQUE routing
// key is lab-scoped. The prior UNIQUE(user_id, policy_id) / UNIQUE(user_id)
// forced ONE shared row per OWNER across all their labs, so a multi-lab owner
// marking a policy in one lab silently overwrote and re-attributed the other
// lab's row (cross-lab data loss). Verified against a prod snapshot: 12 master +
// 3 settings rows, 0 lab_id-key collisions, copy is lossless. Idempotent: each
// table rebuilds only while its old user_id UNIQUE index is still present, and
// each rebuild is transaction- and catch-wrapped so it can never crash boot.
// The three consolidation blocks above are stale-guarded no-ops post-consolidation
// and catch-wrapped, so their legacy ON CONFLICT(user_id, policy_id) is never
// reached; the startup seat backfill (removed 2026-10-13, BUG-045) used UPDATE/DELETE only. See the
// project_site_module_audit memory (VeritaPolicy HIGH #1/#2).
{
  const uniqueIndexOn = (table: string, cols: string[]): string | null => {
    try {
      const idxList = sqlite.prepare(`PRAGMA index_list(${table})`).all() as any[];
      for (const idx of idxList) {
        if (!idx.unique) continue;
        const info = sqlite.prepare(`PRAGMA index_info(${idx.name})`).all() as any[];
        const names = info.map((x: any) => x.name);
        if (names.length === cols.length && cols.every((c, k) => names[k] === c)) return idx.name;
      }
    } catch {}
    return null;
  };

  // veritapolicy_master_status -> UNIQUE(lab_id, policy_id)
  try {
    if (uniqueIndexOn("veritapolicy_master_status", ["user_id", "policy_id"])) {
      sqlite.exec("BEGIN");
      sqlite.exec(`
        CREATE TABLE veritapolicy_master_status_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          lab_id INTEGER REFERENCES labs(id),
          policy_id TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'not_started',
          is_na INTEGER NOT NULL DEFAULT 0,
          na_reason TEXT,
          our_policy_name TEXT,
          notes TEXT,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(lab_id, policy_id)
        )
      `);
      // Copy every column; most-recent-wins on any (lab_id, policy_id) collision.
      // Rows with NULL lab_id (no home lab) are preserved (NULLs never collide).
      sqlite.exec(`
        INSERT OR IGNORE INTO veritapolicy_master_status_new
          (user_id, lab_id, policy_id, status, is_na, na_reason, our_policy_name, notes, updated_at)
        SELECT user_id, lab_id, policy_id, status, is_na, na_reason, our_policy_name, notes, updated_at
        FROM veritapolicy_master_status ORDER BY updated_at DESC
      `);
      sqlite.exec("DROP TABLE veritapolicy_master_status");
      sqlite.exec("ALTER TABLE veritapolicy_master_status_new RENAME TO veritapolicy_master_status");
      sqlite.exec("CREATE INDEX IF NOT EXISTS idx_veritapolicy_master_status_lab ON veritapolicy_master_status(lab_id)");
      sqlite.exec("CREATE INDEX IF NOT EXISTS idx_veritapolicy_master_user ON veritapolicy_master_status(user_id, policy_id)");
      sqlite.exec("COMMIT");
      console.log("[migration] Phase 3.3: rebuilt veritapolicy_master_status with UNIQUE(lab_id, policy_id)");
    }
  } catch (err: any) {
    try { sqlite.exec("ROLLBACK"); } catch {}
    console.warn("[migration] Phase 3.3 master_status rebuild failed (non-fatal):", err?.message);
  }

  // veritapolicy_settings -> UNIQUE(lab_id)
  try {
    if (uniqueIndexOn("veritapolicy_settings", ["user_id"])) {
      sqlite.exec("BEGIN");
      sqlite.exec(`
        CREATE TABLE veritapolicy_settings_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          lab_id INTEGER REFERENCES labs(id),
          has_blood_bank INTEGER NOT NULL DEFAULT 1,
          has_transplant INTEGER NOT NULL DEFAULT 0,
          has_microbiology INTEGER NOT NULL DEFAULT 1,
          has_maternal_serum INTEGER NOT NULL DEFAULT 0,
          is_independent INTEGER NOT NULL DEFAULT 0,
          waived_only INTEGER NOT NULL DEFAULT 0,
          setup_complete INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          accreditation_body TEXT NOT NULL DEFAULT 'tjc',
          UNIQUE(lab_id)
        )
      `);
      sqlite.exec(`
        INSERT OR IGNORE INTO veritapolicy_settings_new
          (user_id, lab_id, has_blood_bank, has_transplant, has_microbiology, has_maternal_serum,
           is_independent, waived_only, setup_complete, created_at, updated_at, accreditation_body)
        SELECT user_id, lab_id, has_blood_bank, has_transplant, has_microbiology, has_maternal_serum,
           is_independent, waived_only, setup_complete, created_at, updated_at, accreditation_body
        FROM veritapolicy_settings ORDER BY updated_at DESC
      `);
      sqlite.exec("DROP TABLE veritapolicy_settings");
      sqlite.exec("ALTER TABLE veritapolicy_settings_new RENAME TO veritapolicy_settings");
      sqlite.exec("CREATE INDEX IF NOT EXISTS idx_veritapolicy_settings_lab ON veritapolicy_settings(lab_id)");
      sqlite.exec("COMMIT");
      console.log("[migration] Phase 3.3: rebuilt veritapolicy_settings with UNIQUE(lab_id)");
    }
  } catch (err: any) {
    try { sqlite.exec("ROLLBACK"); } catch {}
    console.warn("[migration] Phase 3.3 settings rebuild failed (non-fatal):", err?.message);
  }

  // House DOCX format per lab (parking lot #71, 2026-10-07). Placed AFTER the
  // Phase 3.3 rebuild on purpose: that rebuild copies an explicit column list
  // into a new table, so columns added before it would be dropped on a legacy DB.
  // 'veritadc' (default) or a client house format we render ('umass_milford').
  // Set by us via POST /api/admin/veritapolicy/set-house-format; no customer picker.
  {
    const cols = (sqlite.prepare("PRAGMA table_info(veritapolicy_settings)").all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes("docx_format")) sqlite.exec("ALTER TABLE veritapolicy_settings ADD COLUMN docx_format TEXT NOT NULL DEFAULT 'veritadc'");
    if (!cols.includes("house_facility_path")) sqlite.exec("ALTER TABLE veritapolicy_settings ADD COLUMN house_facility_path TEXT");
    if (!cols.includes("house_safety_default")) sqlite.exec("ALTER TABLE veritapolicy_settings ADD COLUMN house_safety_default TEXT");
  }

  // veritapolicy_requirement_status -> UNIQUE(lab_id, requirement_id)
  // Phase 3.3 rebuilt master_status + settings but missed this table. The stale
  // UNIQUE(user_id, requirement_id) gave a multi-lab owner ONE row per requirement across
  // ALL their labs: the write stamped the HOME lab while reads filter by the ACTIVE lab, so
  // edits made in one lab vanished there and surfaced (or overwrote) in another.
  try {
    if (uniqueIndexOn("veritapolicy_requirement_status", ["user_id", "requirement_id"])) {
      sqlite.exec("BEGIN");
      sqlite.exec(`
        CREATE TABLE veritapolicy_requirement_status_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          lab_id INTEGER REFERENCES labs(id),
          requirement_id INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'not_started',
          is_na INTEGER NOT NULL DEFAULT 0,
          na_reason TEXT,
          lab_policy_id INTEGER,
          policy_name TEXT,
          notes TEXT,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(lab_id, requirement_id)
        )
      `);
      // Most-recent-wins on any (lab_id, requirement_id) collision; NULL lab_id preserved.
      sqlite.exec(`
        INSERT OR IGNORE INTO veritapolicy_requirement_status_new
          (user_id, lab_id, requirement_id, status, is_na, na_reason, lab_policy_id, policy_name, notes, updated_at)
        SELECT user_id, lab_id, requirement_id, status, is_na, na_reason, lab_policy_id, policy_name, notes, updated_at
        FROM veritapolicy_requirement_status ORDER BY updated_at DESC
      `);
      sqlite.exec("DROP TABLE veritapolicy_requirement_status");
      sqlite.exec("ALTER TABLE veritapolicy_requirement_status_new RENAME TO veritapolicy_requirement_status");
      sqlite.exec("CREATE INDEX IF NOT EXISTS idx_veritapolicy_req_lab ON veritapolicy_requirement_status(lab_id)");
      sqlite.exec("CREATE INDEX IF NOT EXISTS idx_veritapolicy_req_user ON veritapolicy_requirement_status(user_id, requirement_id)");
      sqlite.exec("COMMIT");
      console.log("[migration] Phase 3.3b: rebuilt veritapolicy_requirement_status with UNIQUE(lab_id, requirement_id)");
    }
  } catch (err: any) {
    try { sqlite.exec("ROLLBACK"); } catch {}
    console.warn("[migration] Phase 3.3b requirement_status rebuild failed (non-fatal):", err?.message);
  }
}

// VeritaTrack -- regulatory compliance calendar
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritatrack_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Other',
    instrument TEXT,
    owner TEXT,
    frequency TEXT NOT NULL DEFAULT 'Monthly',
    frequency_months INTEGER NOT NULL DEFAULT 1,
    map_analyte TEXT,
    map_field TEXT,
    notes TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS veritatrack_signoffs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    completed_date TEXT NOT NULL,
    initials TEXT,
    performed_by TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (task_id) REFERENCES veritatrack_tasks(id)
  );
`);

// Wave B3 (2026-06-12): VeritaTrack audit trail. The signoff rows are the
// completion record, but task edits, deactivations, and signoff DELETIONS
// left no trace -- a surveyor-defensibility gap (a vanished completion record
// or a silently shortened interval is exactly what an inspector probes). One
// append-only row per lifecycle event, lab-scoped, never mutated.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritatrack_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER,
    task_id INTEGER,
    signoff_id INTEGER,
    event TEXT NOT NULL,
    detail TEXT,
    by_user_id INTEGER,
    at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_vtrack_audit_task ON veritatrack_audit(task_id);
  CREATE INDEX IF NOT EXISTS idx_vtrack_audit_lab  ON veritatrack_audit(lab_id);

  -- 2026-07-26 VeritaTrack due-date reminders (Longstreth): per-lab config for
  -- the nightly reminder engine, and a send-log for dedup + surveyor audit.
  CREATE TABLE IF NOT EXISTS veritatrack_reminder_config (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL UNIQUE,
    enabled INTEGER NOT NULL DEFAULT 0,
    lead_days INTEGER NOT NULL DEFAULT 14,
    overdue_cadence_days INTEGER NOT NULL DEFAULT 2,
    recipients_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS veritatrack_reminder_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    reminder_kind TEXT NOT NULL,
    due_date TEXT,
    sent_on TEXT NOT NULL,
    recipient_email TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_vtrack_rem_log_task ON veritatrack_reminder_log(task_id, reminder_kind);
  CREATE INDEX IF NOT EXISTS idx_vtrack_rem_log_lab  ON veritatrack_reminder_log(lab_id);
`);
// PRAGMA migration block per the New DB Table Rule (CLAUDE.md §8).
{
  try {
    const cfgCols = (sqlite.prepare("PRAGMA table_info(veritatrack_reminder_config)").all() as { name: string }[]).map(c => c.name);
    // #51 (2026-09-28): owner-only reminder routing. When set, the nightly runner
    // emails each task's owner only their own tasks instead of one lab-wide digest.
    if (!cfgCols.includes("owner_only")) sqlite.exec("ALTER TABLE veritatrack_reminder_config ADD COLUMN owner_only INTEGER NOT NULL DEFAULT 0");
    const logCols = (sqlite.prepare("PRAGMA table_info(veritatrack_reminder_log)").all() as { name: string }[]).map(c => c.name);
    void logCols; // Future ALTER TABLE veritatrack_reminder_log ADD COLUMN ... blocks go here.
    // #51: per-task owner drawn from the VeritaStaff roster + the email reminders route to.
    const taskCols = (sqlite.prepare("PRAGMA table_info(veritatrack_tasks)").all() as { name: string }[]).map(c => c.name);
    if (!taskCols.includes("owner_employee_id")) sqlite.exec("ALTER TABLE veritatrack_tasks ADD COLUMN owner_employee_id INTEGER");
    if (!taskCols.includes("owner_email")) sqlite.exec("ALTER TABLE veritatrack_tasks ADD COLUMN owner_email TEXT");
    // #111 (Michael 2026-10-26): Weekly. Day-based interval; NULL for the month-based frequencies.
    if (!taskCols.includes("frequency_days")) sqlite.exec("ALTER TABLE veritatrack_tasks ADD COLUMN frequency_days INTEGER");
  } catch {
    // fresh DB: CREATE TABLE above handled it
  }
}

// #110 (Michael 2026-10-26): per-lab VeritaTrack categories. The built-in categories stay for every lab; a lab's
// owners and admins add their own here, rename them, or retire them (a retired category stays on the tasks that use
// it but is no longer offered for new ones).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritatrack_categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    retired INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(lab_id, name)
  );
  CREATE INDEX IF NOT EXISTS idx_vtrack_categories_lab ON veritatrack_categories(lab_id);
`);
// PRAGMA migration block per the New DB Table Rule (CLAUDE.md §8).
{
  try {
    const cols = (sqlite.prepare("PRAGMA table_info(veritatrack_categories)").all() as { name: string }[]).map(c => c.name);
    if (cols.length > 0) {
      if (!cols.includes("retired")) sqlite.exec("ALTER TABLE veritatrack_categories ADD COLUMN retired INTEGER NOT NULL DEFAULT 0");
      if (!cols.includes("created_by")) sqlite.exec("ALTER TABLE veritatrack_categories ADD COLUMN created_by INTEGER");
      if (!cols.includes("updated_at")) sqlite.exec("ALTER TABLE veritatrack_categories ADD COLUMN updated_at TEXT");
    }
  } catch {
    // fresh DB: CREATE TABLE above handled it
  }
}

// Michael 2026-11-04: a lab's named groups of people (leads, supervisors, etc.), server/labGroups.ts. A member is a
// VeritaStaff roster person (employee_id) or a typed address (email, name); a roster person with no login keeps the address
// the lab typed in email. VeritaTrack reminders use them first: a task can name one group (reminder_group_id) and the lab's
// reminder settings can add whole groups to the recipient list (recipient_group_ids_json).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS lab_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    retired INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(lab_id, name)
  );
  CREATE INDEX IF NOT EXISTS idx_lab_groups_lab ON lab_groups(lab_id);
  CREATE TABLE IF NOT EXISTS lab_group_members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    employee_id INTEGER,
    email TEXT,
    name TEXT,
    added_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_lab_group_members_group ON lab_group_members(group_id);
`);
// PRAGMA migration block per the New DB Table Rule (CLAUDE.md §8).
{
  try {
    const groupCols = (sqlite.prepare("PRAGMA table_info(lab_groups)").all() as { name: string }[]).map(c => c.name);
    if (groupCols.length > 0) {
      if (!groupCols.includes("retired")) sqlite.exec("ALTER TABLE lab_groups ADD COLUMN retired INTEGER NOT NULL DEFAULT 0");
      if (!groupCols.includes("created_by")) sqlite.exec("ALTER TABLE lab_groups ADD COLUMN created_by INTEGER");
      if (!groupCols.includes("updated_at")) sqlite.exec("ALTER TABLE lab_groups ADD COLUMN updated_at TEXT");
    }
    const memberCols = (sqlite.prepare("PRAGMA table_info(lab_group_members)").all() as { name: string }[]).map(c => c.name);
    if (memberCols.length > 0) {
      if (!memberCols.includes("employee_id")) sqlite.exec("ALTER TABLE lab_group_members ADD COLUMN employee_id INTEGER");
      if (!memberCols.includes("email")) sqlite.exec("ALTER TABLE lab_group_members ADD COLUMN email TEXT");
      if (!memberCols.includes("name")) sqlite.exec("ALTER TABLE lab_group_members ADD COLUMN name TEXT");
      if (!memberCols.includes("added_by")) sqlite.exec("ALTER TABLE lab_group_members ADD COLUMN added_by INTEGER");
    }
    const trackTaskCols = (sqlite.prepare("PRAGMA table_info(veritatrack_tasks)").all() as { name: string }[]).map(c => c.name);
    if (!trackTaskCols.includes("reminder_group_id")) sqlite.exec("ALTER TABLE veritatrack_tasks ADD COLUMN reminder_group_id INTEGER");
    const trackCfgCols = (sqlite.prepare("PRAGMA table_info(veritatrack_reminder_config)").all() as { name: string }[]).map(c => c.name);
    if (!trackCfgCols.includes("recipient_group_ids_json")) sqlite.exec("ALTER TABLE veritatrack_reminder_config ADD COLUMN recipient_group_ids_json TEXT NOT NULL DEFAULT '[]'");
  } catch {
    // fresh DB: CREATE TABLE above handled it
  }
}
// PRAGMA migration block per the New DB Table Rule (CLAUDE.md §8).
{
  try {
    const cols = (sqlite.prepare("PRAGMA table_info(veritatrack_audit)").all() as { name: string }[]).map(c => c.name);
    if (cols.length > 0) {
      // Future ALTER TABLE veritatrack_audit ADD COLUMN ... blocks go here.
    }
  } catch {
    // fresh DB: CREATE TABLE above handled it
  }
}
// Michael 2026-11-09: a VeritaTrack sign-off is never removed. A mistaken one is voided with a reason and stays on the
// Sign-off log; every read that picks a task's last sign-off skips a voided row (server/veritatrack.ts LIVE_SIGNOFF).
// PRAGMA migration block per the New DB Table Rule (CLAUDE.md section 8). Fresh and existing databases both get the columns here.
{
  try {
    const cols = (sqlite.prepare("PRAGMA table_info(veritatrack_signoffs)").all() as { name: string }[]).map(c => c.name);
    if (cols.length > 0) {
      if (!cols.includes("voided_at")) sqlite.exec("ALTER TABLE veritatrack_signoffs ADD COLUMN voided_at TEXT");
      if (!cols.includes("voided_by_user_id")) sqlite.exec("ALTER TABLE veritatrack_signoffs ADD COLUMN voided_by_user_id INTEGER");
      if (!cols.includes("void_reason")) sqlite.exec("ALTER TABLE veritatrack_signoffs ADD COLUMN void_reason TEXT");
    }
  } catch (err: any) {
    console.warn("[migration] veritatrack_signoffs void columns failed (non-fatal):", err?.message);
  }
}

// VeritaMap analyte values -- per lab, per analyte, per age/sex band.
// Real labs stratify reference ranges and critical values by age (peds vs
// adult) and sex, so the key is (map_id, analyte, age band, sex). The common
// case is a single "All ages / any sex" band, which reads exactly like the
// original one-row-per-analyte model.
//
// age_max_days is NOT NULL with an UNBOUNDED sentinel (999999) on purpose:
// SQLite treats NULLs as DISTINCT inside a UNIQUE index, so a nullable upper
// bound would let two identical "all ages" rows coexist and would silently
// defeat the constraint. sex: 'A' = any/all, otherwise 'F' or 'M'.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritamap_analyte_values (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    map_id INTEGER NOT NULL,
    analyte TEXT NOT NULL,
    age_min_days INTEGER NOT NULL DEFAULT 0,
    age_max_days INTEGER NOT NULL DEFAULT 999999,
    sex TEXT NOT NULL DEFAULT 'A',
    specimen_type TEXT NOT NULL DEFAULT '',
    condition_label TEXT NOT NULL DEFAULT '',
    band_label TEXT,
    ref_range_low TEXT,
    ref_range_high TEXT,
    critical_low TEXT,
    critical_high TEXT,
    units TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    mec_reviewed_at TEXT,
    mec_reviewed_by TEXT,
    ref_attested_at TEXT,
    ref_attested_by TEXT,
    ref_attested_title TEXT,
    ref_locked INTEGER NOT NULL DEFAULT 0,
    UNIQUE(map_id, analyte, age_min_days, age_max_days, sex, specimen_type, condition_label)
  );
`);

// VeritaMap AMR values -- per lab, per instrument, per analyte, per specimen type ('' = all specimen types), with the
// lab-entered reportable range and maximum dilution (2026-10-19, REQ-079 / REQ-080).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritamap_amr_values (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    map_id INTEGER NOT NULL,
    instrument_id INTEGER NOT NULL,
    analyte TEXT NOT NULL,
    specimen_type TEXT NOT NULL DEFAULT '',
    amr_low TEXT,
    amr_high TEXT,
    reportable_low TEXT,
    reportable_high TEXT,
    max_dilution TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    amr_attested_at TEXT,
    amr_attested_by TEXT,
    amr_attested_title TEXT,
    amr_locked INTEGER NOT NULL DEFAULT 0,
    UNIQUE(map_id, instrument_id, analyte, specimen_type)
  );
`);

// Wave A4 (2026-06-12): VeritaMap provenance columns.
// Critical values: record WHEN the Medical Executive Committee reviewed and
// adopted them (Mayo Clinic Laboratories values stay a STARTING POINT; the
// MEC owns the final values) and who recorded the adoption.
// Reference range + AMR: director-or-designee attestation per 42 CFR
// 493.1253 locks the lab-entered values; unlock is owner/admin with an
// audit_log entry. Idempotent PRAGMA-guarded ALTERs per the New DB Table Rule.
{
  const avCols = (sqlite.prepare("PRAGMA table_info(veritamap_analyte_values)").all() as { name: string }[]).map(c => c.name);
  for (const [col, ddl] of [
    ["mec_reviewed_at", "ALTER TABLE veritamap_analyte_values ADD COLUMN mec_reviewed_at TEXT"],
    ["mec_reviewed_by", "ALTER TABLE veritamap_analyte_values ADD COLUMN mec_reviewed_by TEXT"],
    ["ref_attested_at", "ALTER TABLE veritamap_analyte_values ADD COLUMN ref_attested_at TEXT"],
    ["ref_attested_by", "ALTER TABLE veritamap_analyte_values ADD COLUMN ref_attested_by TEXT"],
    ["ref_attested_title", "ALTER TABLE veritamap_analyte_values ADD COLUMN ref_attested_title TEXT"],
    ["ref_locked", "ALTER TABLE veritamap_analyte_values ADD COLUMN ref_locked INTEGER NOT NULL DEFAULT 0"],
  ] as const) {
    if (!avCols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
  }
  const amrCols = (sqlite.prepare("PRAGMA table_info(veritamap_amr_values)").all() as { name: string }[]).map(c => c.name);
  for (const [col, ddl] of [
    ["amr_attested_at", "ALTER TABLE veritamap_amr_values ADD COLUMN amr_attested_at TEXT"],
    ["amr_attested_by", "ALTER TABLE veritamap_amr_values ADD COLUMN amr_attested_by TEXT"],
    ["amr_attested_title", "ALTER TABLE veritamap_amr_values ADD COLUMN amr_attested_title TEXT"],
    ["amr_locked", "ALTER TABLE veritamap_amr_values ADD COLUMN amr_locked INTEGER NOT NULL DEFAULT 0"],
  ] as const) {
    if (!amrCols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
  }
}

// 2026-07-16: age/sex band rebuild for veritamap_analyte_values.
//
// The table was UNIQUE(map_id, analyte) -- exactly one row per analyte -- so an
// age-specific value (e.g. a pediatric creatinine critical that differs from the
// adult one) could not be represented at all; it would have to be flattened onto
// the adult row. SQLite cannot ALTER or DROP a UNIQUE constraint, so widening the
// key requires the standard create-copy-drop-rename rebuild.
//
// Guarded on age_min_days so it runs exactly once and is a no-op on a fresh DB
// (the CREATE above already ships the band columns). Every pre-existing row
// becomes the "All ages" / any-sex band, which is precisely what it meant before,
// so existing labs are semantically unchanged.
//
// The copy runs AFTER the Wave A4 provenance ALTERs above, so mec_reviewed_* and
// ref_attested_* / ref_locked are guaranteed to exist and are carried across.
// Losing them would silently destroy director attestations under 42 CFR 493.1253.
{
  const avCols = (sqlite.prepare("PRAGMA table_info(veritamap_analyte_values)").all() as { name: string }[]).map(c => c.name);
  if (avCols.length > 0 && !avCols.includes("age_min_days")) {
    const rebuildAnalyteValues = sqlite.transaction(() => {
      sqlite.exec("DROP TABLE IF EXISTS veritamap_analyte_values_rebuild");
      sqlite.exec(`
        CREATE TABLE veritamap_analyte_values_rebuild (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          map_id INTEGER NOT NULL,
          analyte TEXT NOT NULL,
          age_min_days INTEGER NOT NULL DEFAULT 0,
          age_max_days INTEGER NOT NULL DEFAULT 999999,
          sex TEXT NOT NULL DEFAULT 'A',
          band_label TEXT,
          ref_range_low TEXT,
          ref_range_high TEXT,
          critical_low TEXT,
          critical_high TEXT,
          units TEXT,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          mec_reviewed_at TEXT,
          mec_reviewed_by TEXT,
          ref_attested_at TEXT,
          ref_attested_by TEXT,
          ref_attested_title TEXT,
          ref_locked INTEGER NOT NULL DEFAULT 0,
          UNIQUE(map_id, analyte, age_min_days, age_max_days, sex)
        )
      `);
      sqlite.exec(`
        INSERT INTO veritamap_analyte_values_rebuild
          (id, map_id, analyte, age_min_days, age_max_days, sex, band_label,
           ref_range_low, ref_range_high, critical_low, critical_high, units, updated_at,
           mec_reviewed_at, mec_reviewed_by, ref_attested_at, ref_attested_by, ref_attested_title, ref_locked)
        SELECT
           id, map_id, analyte, 0, 999999, 'A', 'All ages',
           ref_range_low, ref_range_high, critical_low, critical_high, units, updated_at,
           mec_reviewed_at, mec_reviewed_by, ref_attested_at, ref_attested_by, ref_attested_title, ref_locked
        FROM veritamap_analyte_values
      `);
      sqlite.exec("DROP TABLE veritamap_analyte_values");
      sqlite.exec("ALTER TABLE veritamap_analyte_values_rebuild RENAME TO veritamap_analyte_values");
    });
    try {
      const before = (sqlite.prepare("SELECT COUNT(*) as n FROM veritamap_analyte_values").get() as { n: number }).n;
      rebuildAnalyteValues();
      const after = (sqlite.prepare("SELECT COUNT(*) as n FROM veritamap_analyte_values").get() as { n: number }).n;
      console.log(`[db] veritamap_analyte_values rebuilt with age/sex bands: ${before} -> ${after} rows`);
    } catch (err: any) {
      console.error("[db] veritamap_analyte_values band rebuild FAILED:", err.message);
      throw err;
    }
  }
}

// 2026-10-19: specimen type and reportable range (Lindsay Webber, Redington-Fairview, REQ-079 / REQ-080: "Take calcium
// for example. With a Vitros we run urine and serum/plasma using the same reagent. The fluid types have different
// reference ranges and AMRs ... could you make it so that you could add another fluid band?" and "add reportable range
// in addition to reference and AMR ... that incorporates the highest possible dilution factor").
//
// specimen_type joins both unique keys ('' = all specimen types, NOT NULL for the same reason age_max_days is: SQLite
// treats NULLs as DISTINCT in a UNIQUE constraint). SQLite cannot widen a UNIQUE constraint in place, so each table gets
// the create-copy-drop-rename rebuild, guarded on specimen_type so it runs once and is a no-op on a fresh DB. Every
// existing row becomes "all specimen types", which is exactly what it meant before, and every attestation and MEC
// review column is carried across (losing them would destroy 42 CFR 493.1253 attestations). The row count is checked
// inside the transaction, so a short copy rolls back and the server refuses to start rather than lose values.
{
  const avCols = (sqlite.prepare("PRAGMA table_info(veritamap_analyte_values)").all() as { name: string }[]).map(c => c.name);
  if (avCols.length > 0 && !avCols.includes("specimen_type")) {
    const rebuild = sqlite.transaction(() => {
      const before = (sqlite.prepare("SELECT COUNT(*) as n FROM veritamap_analyte_values").get() as { n: number }).n;
      sqlite.exec("DROP TABLE IF EXISTS veritamap_analyte_values_rebuild");
      sqlite.exec(`
        CREATE TABLE veritamap_analyte_values_rebuild (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          map_id INTEGER NOT NULL,
          analyte TEXT NOT NULL,
          age_min_days INTEGER NOT NULL DEFAULT 0,
          age_max_days INTEGER NOT NULL DEFAULT 999999,
          sex TEXT NOT NULL DEFAULT 'A',
          specimen_type TEXT NOT NULL DEFAULT '',
          band_label TEXT,
          ref_range_low TEXT,
          ref_range_high TEXT,
          critical_low TEXT,
          critical_high TEXT,
          units TEXT,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          mec_reviewed_at TEXT,
          mec_reviewed_by TEXT,
          ref_attested_at TEXT,
          ref_attested_by TEXT,
          ref_attested_title TEXT,
          ref_locked INTEGER NOT NULL DEFAULT 0,
          UNIQUE(map_id, analyte, age_min_days, age_max_days, sex, specimen_type)
        )
      `);
      sqlite.exec(`
        INSERT INTO veritamap_analyte_values_rebuild
          (id, map_id, analyte, age_min_days, age_max_days, sex, specimen_type, band_label,
           ref_range_low, ref_range_high, critical_low, critical_high, units, updated_at,
           mec_reviewed_at, mec_reviewed_by, ref_attested_at, ref_attested_by, ref_attested_title, ref_locked)
        SELECT id, map_id, analyte, age_min_days, age_max_days, sex, '', band_label,
           ref_range_low, ref_range_high, critical_low, critical_high, units, updated_at,
           mec_reviewed_at, mec_reviewed_by, ref_attested_at, ref_attested_by, ref_attested_title, ref_locked
        FROM veritamap_analyte_values
      `);
      sqlite.exec("DROP TABLE veritamap_analyte_values");
      sqlite.exec("ALTER TABLE veritamap_analyte_values_rebuild RENAME TO veritamap_analyte_values");
      const after = (sqlite.prepare("SELECT COUNT(*) as n FROM veritamap_analyte_values").get() as { n: number }).n;
      if (after !== before) throw new Error(`row count changed ${before} -> ${after}`);
      return [before, after];
    });
    try {
      const [b, a] = rebuild();
      console.log(`[db] veritamap_analyte_values rebuilt with specimen_type: ${b} -> ${a} rows`);
    } catch (err: any) {
      console.error("[db] veritamap_analyte_values specimen_type rebuild FAILED:", err.message);
      throw err;
    }
  }

  // 2026-12-22 (Michael Q115 = 1, Heywood: AM and PM cortisol; female hormone ranges by phase): condition_label joins the
  // band key, so one analyte holds bands that differ only by time of collection or phase ('' = no condition, NOT NULL for
  // the same reason as age_max_days and specimen_type). Same create-copy-drop-rename rebuild as specimen_type above: runs
  // once (guarded on condition_label), every existing row becomes the no-condition band it always was, every attestation,
  // MEC review and lock column is carried, and a short copy rolls back and stops the server.
  const avCols2 = (sqlite.prepare("PRAGMA table_info(veritamap_analyte_values)").all() as { name: string }[]).map(c => c.name);
  if (avCols2.length > 0 && avCols2.includes("specimen_type") && !avCols2.includes("condition_label")) {
    const rebuild = sqlite.transaction(() => {
      const before = (sqlite.prepare("SELECT COUNT(*) as n FROM veritamap_analyte_values").get() as { n: number }).n;
      sqlite.exec("DROP TABLE IF EXISTS veritamap_analyte_values_rebuild");
      sqlite.exec(`
        CREATE TABLE veritamap_analyte_values_rebuild (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          map_id INTEGER NOT NULL,
          analyte TEXT NOT NULL,
          age_min_days INTEGER NOT NULL DEFAULT 0,
          age_max_days INTEGER NOT NULL DEFAULT 999999,
          sex TEXT NOT NULL DEFAULT 'A',
          specimen_type TEXT NOT NULL DEFAULT '',
          condition_label TEXT NOT NULL DEFAULT '',
          band_label TEXT,
          ref_range_low TEXT,
          ref_range_high TEXT,
          critical_low TEXT,
          critical_high TEXT,
          units TEXT,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          mec_reviewed_at TEXT,
          mec_reviewed_by TEXT,
          ref_attested_at TEXT,
          ref_attested_by TEXT,
          ref_attested_title TEXT,
          ref_locked INTEGER NOT NULL DEFAULT 0,
          UNIQUE(map_id, analyte, age_min_days, age_max_days, sex, specimen_type, condition_label)
        )
      `);
      // Carry every column the old table has, whatever its order, so a column added since (by ALTER) is never dropped.
      const keep = avCols2.filter((c) => c !== "condition_label");
      const rebuiltCols = (sqlite.prepare("PRAGMA table_info(veritamap_analyte_values_rebuild)").all() as { name: string }[]).map(c => c.name);
      const missing = keep.filter((c) => !rebuiltCols.includes(c));
      for (const c of missing) sqlite.exec(`ALTER TABLE veritamap_analyte_values_rebuild ADD COLUMN "${c}"`);
      const cols = keep.map((c) => `"${c}"`).join(", ");
      sqlite.exec(`INSERT INTO veritamap_analyte_values_rebuild (${cols}, condition_label) SELECT ${cols}, '' FROM veritamap_analyte_values`);
      sqlite.exec("DROP TABLE veritamap_analyte_values");
      sqlite.exec("ALTER TABLE veritamap_analyte_values_rebuild RENAME TO veritamap_analyte_values");
      const after = (sqlite.prepare("SELECT COUNT(*) as n FROM veritamap_analyte_values").get() as { n: number }).n;
      if (after !== before) throw new Error(`row count changed ${before} -> ${after}`);
      return [before, after];
    });
    try {
      const [b, a] = rebuild();
      console.log(`[db] veritamap_analyte_values rebuilt with condition_label: ${b} -> ${a} rows`);
    } catch (err: any) {
      console.error("[db] veritamap_analyte_values condition_label rebuild FAILED:", err.message);
      throw err;
    }
  }

  const amrCols = (sqlite.prepare("PRAGMA table_info(veritamap_amr_values)").all() as { name: string }[]).map(c => c.name);
  if (amrCols.length > 0 && !amrCols.includes("specimen_type")) {
    const rebuild = sqlite.transaction(() => {
      const before = (sqlite.prepare("SELECT COUNT(*) as n FROM veritamap_amr_values").get() as { n: number }).n;
      sqlite.exec("DROP TABLE IF EXISTS veritamap_amr_values_rebuild");
      sqlite.exec(`
        CREATE TABLE veritamap_amr_values_rebuild (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          map_id INTEGER NOT NULL,
          instrument_id INTEGER NOT NULL,
          analyte TEXT NOT NULL,
          specimen_type TEXT NOT NULL DEFAULT '',
          amr_low TEXT,
          amr_high TEXT,
          reportable_low TEXT,
          reportable_high TEXT,
          max_dilution TEXT,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          amr_attested_at TEXT,
          amr_attested_by TEXT,
          amr_attested_title TEXT,
          amr_locked INTEGER NOT NULL DEFAULT 0,
          UNIQUE(map_id, instrument_id, analyte, specimen_type)
        )
      `);
      sqlite.exec(`
        INSERT INTO veritamap_amr_values_rebuild
          (id, map_id, instrument_id, analyte, specimen_type, amr_low, amr_high, updated_at,
           amr_attested_at, amr_attested_by, amr_attested_title, amr_locked)
        SELECT id, map_id, instrument_id, analyte, '', amr_low, amr_high, updated_at,
           amr_attested_at, amr_attested_by, amr_attested_title, amr_locked
        FROM veritamap_amr_values
      `);
      sqlite.exec("DROP TABLE veritamap_amr_values");
      sqlite.exec("ALTER TABLE veritamap_amr_values_rebuild RENAME TO veritamap_amr_values");
      const after = (sqlite.prepare("SELECT COUNT(*) as n FROM veritamap_amr_values").get() as { n: number }).n;
      if (after !== before) throw new Error(`row count changed ${before} -> ${after}`);
      return [before, after];
    });
    try {
      const [b, a] = rebuild();
      console.log(`[db] veritamap_amr_values rebuilt with specimen_type and reportable range: ${b} -> ${a} rows`);
    } catch (err: any) {
      console.error("[db] veritamap_amr_values specimen_type rebuild FAILED:", err.message);
      throw err;
    }
  }
}

// Multi-Lab Tier 2 — Phase 3.10 (VeritaResponse module):
// findings (user_id) is the parent; finding_attachments scopes through
// finding_id and inherits lab scope. Add lab_id to findings only.
//
// Wrapped in try-catch: `findings` is created later in db.ts (~line 2424).
// On a fresh build-container DB the table does not exist yet, so prepare()
// crashes. Production volume DB has the table, so on next boot the
// backfill runs idempotently. See PR #163 reorder for the same fix shape.
try {
  const cols = (sqlite.prepare(`PRAGMA table_info(findings)`).all() as any[]).map(c => c.name);
  if (!cols.includes("lab_id") && cols.length > 0) {
    try { sqlite.exec(`ALTER TABLE findings ADD COLUMN lab_id INTEGER REFERENCES labs(id)`); } catch {}
  }
  try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_findings_lab ON findings(lab_id, due_date)`); } catch {}
  const sb = sqlite.prepare(`
    UPDATE findings
    SET lab_id = (SELECT u.lab_id FROM users u WHERE u.id = findings.user_id)
    WHERE lab_id IS NULL AND user_id IS NOT NULL
      AND (SELECT u.lab_id FROM users u WHERE u.id = findings.user_id) IS NOT NULL
  `).run();
  if (sb.changes > 0) console.log(`[migration] Multi-lab Phase 3.10 (findings): backfilled lab_id on ${sb.changes} row(s)`);
} catch (err: any) {
  console.warn(`[migration] Phase 3.10 (findings) skipped (table not yet created on fresh DB):`, err?.message);
}

// Multi-Lab Tier 2 — Phase 3.11 (VeritaStock module):
// inventory_items uses account_id (which is the owner_user_id, named
// differently because operations modules predate the user/owner pattern).
// Backfill maps account_id → users.lab_id.
//
// Wrapped in try-catch: `inventory_items` is created later in db.ts
// (~line 2149). Same fresh-DB-build crash mode as Phase 3.10.
try {
  const cols = (sqlite.prepare(`PRAGMA table_info(inventory_items)`).all() as any[]).map(c => c.name);
  if (!cols.includes("lab_id") && cols.length > 0) {
    try { sqlite.exec(`ALTER TABLE inventory_items ADD COLUMN lab_id INTEGER REFERENCES labs(id)`); } catch {}
  }
  try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_inventory_items_lab ON inventory_items(lab_id)`); } catch {}
  const sb = sqlite.prepare(`
    UPDATE inventory_items
    SET lab_id = (SELECT u.lab_id FROM users u WHERE u.id = inventory_items.account_id)
    WHERE lab_id IS NULL AND account_id IS NOT NULL
      AND (SELECT u.lab_id FROM users u WHERE u.id = inventory_items.account_id) IS NOT NULL
  `).run();
  if (sb.changes > 0) console.log(`[migration] Multi-lab Phase 3.11 (inventory_items): backfilled lab_id on ${sb.changes} row(s)`);
} catch (err: any) {
  console.warn(`[migration] Phase 3.11 (inventory_items) skipped (table not yet created on fresh DB):`, err?.message);
}

// One-shot barcode_value backfill (2026-06-04). Previously the print-labels
// endpoint synthesized VLS-<padded id> at render time without persisting,
// which left the canonical barcode at the mercy of any future change to the
// synthesis algorithm. This backfill locks in the current synthesized value
// as a stored column so labels printed once stay valid forever. Gated by
// WHERE barcode_value IS NULL OR = '' so subsequent boots are no-ops (per
// the boot-migration-no-cascading-writes rule).
try {
  const sb = sqlite.prepare(`
    UPDATE inventory_items
    SET barcode_value = 'VLS-' || printf('%08d', id)
    WHERE barcode_value IS NULL OR barcode_value = ''
  `).run();
  if (sb.changes > 0) console.log(`[migration] Inventory barcode persistence: backfilled barcode_value on ${sb.changes} row(s)`);
} catch (err: any) {
  console.warn(`[migration] Inventory barcode backfill skipped (table or column not yet ready):`, err?.message);
}

// Multi-Lab Tier 2 — Phase 3.9 (VeritaStaff module):
// staff_labs / staff_employees / staff_roles already carry a lab_id column
// but it references staff_labs(id), NOT the new multi-lab labs(id). Add a
// separate tier2_lab_id column on all three tables to point at the right
// labs row without renaming or repurposing the existing column. Backfill
// from users.lab_id via staff_labs.user_id (the staff_labs row is the
// parent identity for the staff employees/roles).
{
  const cols = (sqlite.prepare(`PRAGMA table_info(staff_labs)`).all() as any[]).map(c => c.name);
  if (!cols.includes("tier2_lab_id")) {
    try { sqlite.exec(`ALTER TABLE staff_labs ADD COLUMN tier2_lab_id INTEGER REFERENCES labs(id)`); } catch {}
  }
  try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_staff_labs_tier2_lab ON staff_labs(tier2_lab_id)`); } catch {}
  const sb = sqlite.prepare(`
    UPDATE staff_labs
    SET tier2_lab_id = (SELECT u.lab_id FROM users u WHERE u.id = staff_labs.user_id)
    WHERE tier2_lab_id IS NULL
      AND user_id IS NOT NULL
      AND (SELECT u.lab_id FROM users u WHERE u.id = staff_labs.user_id) IS NOT NULL
  `).run();
  if (sb.changes > 0) {
    console.log(`[migration] Multi-lab Phase 3.9 (staff_labs): backfilled tier2_lab_id on ${sb.changes} row(s)`);
  }
}
for (const t of ["staff_employees", "staff_roles"]) {
  const cols = (sqlite.prepare(`PRAGMA table_info(${t})`).all() as any[]).map(c => c.name);
  if (!cols.includes("tier2_lab_id")) {
    try { sqlite.exec(`ALTER TABLE ${t} ADD COLUMN tier2_lab_id INTEGER REFERENCES labs(id)`); } catch {}
  }
  try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_${t}_tier2_lab ON ${t}(tier2_lab_id)`); } catch {}
  const sb = sqlite.prepare(`
    UPDATE ${t}
    SET tier2_lab_id = (SELECT sl.tier2_lab_id FROM staff_labs sl WHERE sl.id = ${t}.lab_id)
    WHERE tier2_lab_id IS NULL
      AND lab_id IS NOT NULL
      AND (SELECT sl.tier2_lab_id FROM staff_labs sl WHERE sl.id = ${t}.lab_id) IS NOT NULL
  `).run();
  if (sb.changes > 0) {
    console.log(`[migration] Multi-lab Phase 3.9 (${t}): backfilled tier2_lab_id on ${sb.changes} row(s)`);
  }
}

// CMS-209 Part B migrations. staff_roles predates the "entire lab" TC/TS
// concept, so the all_specialties flag must be added by ALTER on upgraded
// schemas. staff_lab_specialties is a fresh table, but per the NEW DB TABLE
// RULE it still gets a PRAGMA-guarded column check so a future column add on
// the live server cannot leave the table short.
{
  const roleCols = (sqlite.prepare(`PRAGMA table_info(staff_roles)`).all() as any[]).map(c => c.name);
  if (!roleCols.includes("all_specialties")) {
    try { sqlite.exec(`ALTER TABLE staff_roles ADD COLUMN all_specialties INTEGER NOT NULL DEFAULT 0`); } catch {}
  }
  const labSpecMigrations: [string, string][] = [
    ["tier2_lab_id", "INTEGER"],
    ["created_at", "TEXT"],
  ];
  const labSpecCols = (sqlite.prepare(`PRAGMA table_info(staff_lab_specialties)`).all() as any[]).map(c => c.name);
  for (const [col, colType] of labSpecMigrations) {
    if (!labSpecCols.includes(col)) {
      try { sqlite.exec(`ALTER TABLE staff_lab_specialties ADD COLUMN ${col} ${colType}`); } catch {}
    }
  }
  try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_staff_lab_specialties_lab ON staff_lab_specialties(lab_id)`); } catch {}
}

// BUG-021 (2026-10-10): certificate reminders that were superseded by a later notice are marked skipped (never
// emailed) instead of sent; server/certificateReminders.ts filters on skipped_at IS NULL.
{
  const cols = (sqlite.prepare("PRAGMA table_info(lab_certificate_reminders)").all() as any[]).map(c => c.name);
  if (!cols.includes("skipped_at")) { try { sqlite.exec("ALTER TABLE lab_certificate_reminders ADD COLUMN skipped_at TEXT"); } catch {} }
  if (!cols.includes("skip_reason")) { try { sqlite.exec("ALTER TABLE lab_certificate_reminders ADD COLUMN skip_reason TEXT"); } catch {} }
}

// Multi-Lab Tier 2 — Phase 3.8 (VeritaLab module):
// Three user_id tables: lab_certificates (parent), lab_certificate_documents
// and lab_certificate_reminders (children, both carry user_id for audit).
// All get lab_id directly to keep query paths flat.
{
  const tables = ["lab_certificates", "lab_certificate_documents", "lab_certificate_reminders"];
  for (const t of tables) {
    const cols = (sqlite.prepare(`PRAGMA table_info(${t})`).all() as any[]).map(c => c.name);
    if (!cols.includes("lab_id")) {
      try { sqlite.exec(`ALTER TABLE ${t} ADD COLUMN lab_id INTEGER REFERENCES labs(id)`); } catch {}
    }
    try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_${t}_lab ON ${t}(lab_id)`); } catch {}
    const backfilled = sqlite.prepare(`
      UPDATE ${t}
      SET lab_id = (SELECT u.lab_id FROM users u WHERE u.id = ${t}.user_id)
      WHERE lab_id IS NULL
        AND user_id IS NOT NULL
        AND (SELECT u.lab_id FROM users u WHERE u.id = ${t}.user_id) IS NOT NULL
    `).run();
    if (backfilled.changes > 0) {
      console.log(`[migration] Multi-lab Phase 3.8 (${t}): backfilled lab_id on ${backfilled.changes} row(s)`);
    }
  }
}

// PR 6 of vendor management (2026-06-07): cross-link lab_certificates
// to stock_vendors. A cert with cert_type='vendor_agreement' may point
// at the vendor record it documents, so the VeritaStock vendor detail
// page can render a "Contract" panel pulled from this lab_certificates
// row. Nullable: agreements without a linked vendor (e.g. a free-text
// agreement before the directory was populated) still work fine.
{
  const cols = (sqlite.prepare("PRAGMA table_info(lab_certificates)").all() as any[]).map((c) => c.name);
  if (cols.length > 0 && !cols.includes("vendor_id")) {
    try { sqlite.exec("ALTER TABLE lab_certificates ADD COLUMN vendor_id INTEGER REFERENCES stock_vendors(id)"); } catch {}
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_lab_certificates_vendor ON lab_certificates(vendor_id)"); } catch {}
}

// Multi-Lab Tier 2 — Phase 3.7 (VeritaTrack module):
// Two user_id tables: veritatrack_tasks (parent), veritatrack_signoffs
// (child but also carries user_id for audit). Both get lab_id directly.
{
  const tables = ["veritatrack_tasks", "veritatrack_signoffs"];
  for (const t of tables) {
    const cols = (sqlite.prepare(`PRAGMA table_info(${t})`).all() as any[]).map(c => c.name);
    if (!cols.includes("lab_id")) {
      try { sqlite.exec(`ALTER TABLE ${t} ADD COLUMN lab_id INTEGER REFERENCES labs(id)`); } catch {}
    }
    try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_${t}_lab ON ${t}(lab_id)`); } catch {}
    const backfilled = sqlite.prepare(`
      UPDATE ${t}
      SET lab_id = (SELECT u.lab_id FROM users u WHERE u.id = ${t}.user_id)
      WHERE lab_id IS NULL
        AND user_id IS NOT NULL
        AND (SELECT u.lab_id FROM users u WHERE u.id = ${t}.user_id) IS NOT NULL
    `).run();
    if (backfilled.changes > 0) {
      console.log(`[migration] Multi-lab Phase 3.7 (${t}): backfilled lab_id on ${backfilled.changes} row(s)`);
    }
  }
}

// Multi-Lab Tier 2 — Phase 3.6 (VeritaPT module):
// Five user_id tables: pt_enrollments, pt_events, pt_corrective_actions,
// pt_enrollments_v2, aa_records. Some are denormalized children that
// carry user_id alongside their parent FK; all get lab_id directly for
// query speed and to keep the dual-write simple.
{
  const tables = ["pt_enrollments", "pt_events", "pt_corrective_actions", "pt_enrollments_v2", "aa_records"];
  for (const t of tables) {
    const cols = (sqlite.prepare(`PRAGMA table_info(${t})`).all() as any[]).map(c => c.name);
    if (!cols.includes("lab_id")) {
      try { sqlite.exec(`ALTER TABLE ${t} ADD COLUMN lab_id INTEGER REFERENCES labs(id)`); } catch {}
    }
    try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_${t}_lab ON ${t}(lab_id)`); } catch {}
    const backfilled = sqlite.prepare(`
      UPDATE ${t}
      SET lab_id = (SELECT u.lab_id FROM users u WHERE u.id = ${t}.user_id)
      WHERE lab_id IS NULL
        AND user_id IS NOT NULL
        AND (SELECT u.lab_id FROM users u WHERE u.id = ${t}.user_id) IS NOT NULL
    `).run();
    if (backfilled.changes > 0) {
      console.log(`[migration] Multi-lab Phase 3.6 (${t}): backfilled lab_id on ${backfilled.changes} row(s)`);
    }
  }
}

// A5-ext (2026-06-07, per Q1.a): tested_by_employee_id on pt_events
// so the new PT event entry UI can attribute each event to the tech
// who ran it. Nullable FK to staff_employees so importer-loaded rows
// (which today have no analyst attribution) don't break.
{
  const cols = (sqlite.prepare("PRAGMA table_info(pt_events)").all() as any[]).map(c => c.name);
  if (!cols.includes("tested_by_employee_id")) {
    try { sqlite.exec("ALTER TABLE pt_events ADD COLUMN tested_by_employee_id INTEGER REFERENCES staff_employees(id)"); } catch {}
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_pt_events_tested_by ON pt_events(tested_by_employee_id)"); } catch {}
}

// MLC-2 (2026-08-11): PT submission-deadline tracking. Its OWN guard on
// submission_due_date, NOT nested in the tested_by_employee_id block above, so
// it runs on every DB that already has tested_by_employee_id but not this column.
{
  const cols = (sqlite.prepare("PRAGMA table_info(pt_events)").all() as any[]).map(c => c.name);
  if (!cols.includes("submission_due_date")) {
    try { sqlite.exec("ALTER TABLE pt_events ADD COLUMN submission_due_date TEXT"); } catch {}
  }
}

// B11 (2026-11-24): the day results went to the program, so an event can read on time or late (server/ptEvents.ts). Blank on
// every row from before; a blank is never read as late.
{
  const cols = (sqlite.prepare("PRAGMA table_info(pt_events)").all() as any[]).map(c => c.name);
  if (!cols.includes("submitted_date")) {
    try { sqlite.exec("ALTER TABLE pt_events ADD COLUMN submitted_date TEXT"); } catch {}
  }
}

// B11 (2026-11-24): why a program didn't grade a result, and the laboratory's own evaluation of it (server/ptEvaluations.ts).
// event_id carries no declared reference: a result holding an evaluation can't be deleted by the routes, and the account delete
// clears them with the results.
{
  const cols = (sqlite.prepare("PRAGMA table_info(pt_events)").all() as any[]).map(c => c.name);
  for (const col of ["ungraded_reason", "ungraded_reason_text"]) {
    if (!cols.includes(col)) { try { sqlite.exec(`ALTER TABLE pt_events ADD COLUMN ${col} TEXT`); } catch {} }
  }
}
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS pt_event_evaluations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    event_id INTEGER NOT NULL,
    method TEXT NOT NULL,
    method_notes TEXT,
    acceptance_criteria TEXT NOT NULL,
    result_summary TEXT,
    conclusion TEXT NOT NULL,
    performed_date TEXT NOT NULL,
    recorded_by_user_id INTEGER NOT NULL,
    recorded_by_name TEXT,
    recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(pt_event_evaluations)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [["lab_id", "INTEGER"], ["event_id", "INTEGER"], ["method", "TEXT"], ["method_notes", "TEXT"], ["acceptance_criteria", "TEXT"], ["result_summary", "TEXT"], ["conclusion", "TEXT"], ["performed_date", "TEXT"], ["recorded_by_user_id", "INTEGER"], ["recorded_by_name", "TEXT"], ["recorded_at", "TEXT"]] as const) {
    if (!cols.includes(col)) sqlite.exec(`ALTER TABLE pt_event_evaluations ADD COLUMN ${col} ${ddl}`);
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_pt_event_evaluations_event ON pt_event_evaluations(lab_id, event_id)"); } catch {}
}

// B11 (2026-11-24): the laboratory's review of a whole VeritaPT event (server/ptReviews.ts). An event is worked out from its
// results, so a review keeps the ids and what it saw of them. director_reviewed_at and director_id are the alternative assessment
// record's columns for the laboratory director or designee review.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS pt_event_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    result_ids_json TEXT NOT NULL DEFAULT '[]',
    results_json TEXT NOT NULL DEFAULT '[]',
    event_label TEXT,
    program_label TEXT,
    notes TEXT,
    corrective_action_ids_json TEXT NOT NULL DEFAULT '[]',
    finding_ids_json TEXT NOT NULL DEFAULT '[]',
    reviewed_by_user_id INTEGER NOT NULL,
    reviewed_by_name TEXT,
    reviewed_at TEXT NOT NULL DEFAULT (datetime('now')),
    director_reviewed_at TEXT,
    director_id INTEGER,
    director_name TEXT
  );
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(pt_event_reviews)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [["lab_id", "INTEGER"], ["result_ids_json", "TEXT"], ["results_json", "TEXT"], ["event_label", "TEXT"], ["program_label", "TEXT"], ["notes", "TEXT"], ["corrective_action_ids_json", "TEXT"], ["finding_ids_json", "TEXT"], ["reviewed_by_user_id", "INTEGER"], ["reviewed_by_name", "TEXT"], ["reviewed_at", "TEXT"], ["director_reviewed_at", "TEXT"], ["director_id", "INTEGER"], ["director_name", "TEXT"]] as const) {
    if (!cols.includes(col)) sqlite.exec(`ALTER TABLE pt_event_reviews ADD COLUMN ${col} ${ddl}`);
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_pt_event_reviews_lab ON pt_event_reviews(lab_id)"); } catch {}
}

// Q116 (2026-12-22): a proficiency testing investigation and corrective action record (Lifepoint Health's form; server/ptInvestigations.ts,
// shared/ptInvestigation.ts). It keeps its event's result ids, as a review does, and the form as JSON; its three sign-offs are rows of
// their own, never deleted: unlocking marks them revoked. A review can link investigations as its corrective action.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS pt_investigations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    result_ids_json TEXT NOT NULL DEFAULT '[]',
    event_label TEXT,
    program_label TEXT,
    content_json TEXT NOT NULL DEFAULT '{}',
    created_by_user_id INTEGER NOT NULL,
    created_by_name TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_by_user_id INTEGER,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    locked_at TEXT
  );
  CREATE TABLE IF NOT EXISTS pt_investigation_signatures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    investigation_id INTEGER NOT NULL,
    role TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    typed_name TEXT NOT NULL,
    signer_via TEXT,
    signed_at TEXT NOT NULL,
    signed_with TEXT,
    signed_with_provider TEXT,
    content_sha TEXT,
    revoked_at TEXT,
    revoked_by_user_id INTEGER,
    revoke_reason TEXT
  );
`);
{
  const invCols = (sqlite.prepare("PRAGMA table_info(pt_investigations)").all() as { name: string }[]).map((c) => c.name);
  // 2026-12-24 (Michael: one investigation per failing analyte, grouped when one cause explains several; server/ptInvestigations.ts):
  // analyte = the analyte a per-analyte investigation was opened for (NULL: the whole event, as every one before); a grouped
  // investigation lists its investigations in group_member_ids_json and each of them points to it in grouped_into_id until it is
  // ungrouped; ended_at / ended_reason ('ungrouped' on a grouped one taken apart, 'split' on an imported one replaced by one per
  // analyte) keep a row that is no longer live; split_from_id names the imported investigation a per-analyte one replaced.
  for (const [col, ddl] of [["lab_id", "INTEGER"], ["result_ids_json", "TEXT"], ["event_label", "TEXT"], ["program_label", "TEXT"], ["content_json", "TEXT"], ["created_by_user_id", "INTEGER"], ["created_by_name", "TEXT"], ["created_at", "TEXT"], ["updated_by_user_id", "INTEGER"], ["updated_at", "TEXT"], ["locked_at", "TEXT"],
    ["analyte", "TEXT"], ["group_member_ids_json", "TEXT"], ["grouped_into_id", "INTEGER"], ["ended_at", "TEXT"], ["ended_reason", "TEXT"], ["ended_by_user_id", "INTEGER"], ["split_from_id", "INTEGER"],
    // 2026-12-29 (Michael, REQ-208, "PT investigation wording (Changes: every lab): 1"): the patient impact question a row asks.
    // 'could' = "Could patient results be impacted?", written when a row is opened from then on; NULL (every row from before,
    // which this ALTER leaves NULL) = the original "Were patient results impacted?". shared/ptInvestigation.ts ptInvImpactQuestion.
    ["patient_impact_wording", "TEXT"]] as const) {
    if (!invCols.includes(col)) sqlite.exec(`ALTER TABLE pt_investigations ADD COLUMN ${col} ${ddl}`);
  }
  const sigCols = (sqlite.prepare("PRAGMA table_info(pt_investigation_signatures)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [["lab_id", "INTEGER"], ["investigation_id", "INTEGER"], ["role", "TEXT"], ["user_id", "INTEGER"], ["typed_name", "TEXT"], ["signer_via", "TEXT"], ["signed_at", "TEXT"], ["signed_with", "TEXT"], ["signed_with_provider", "TEXT"], ["content_sha", "TEXT"], ["revoked_at", "TEXT"], ["revoked_by_user_id", "INTEGER"], ["revoke_reason", "TEXT"]] as const) {
    if (!sigCols.includes(col)) sqlite.exec(`ALTER TABLE pt_investigation_signatures ADD COLUMN ${col} ${ddl}`);
  }
  const revCols = (sqlite.prepare("PRAGMA table_info(pt_event_reviews)").all() as { name: string }[]).map((c) => c.name);
  if (!revCols.includes("investigation_ids_json")) sqlite.exec("ALTER TABLE pt_event_reviews ADD COLUMN investigation_ids_json TEXT NOT NULL DEFAULT '[]'");
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_pt_investigations_lab ON pt_investigations(lab_id)"); } catch {}
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_pt_investigation_signatures_inv ON pt_investigation_signatures(investigation_id)"); } catch {}
}

// API AnalyteDetail imports into VeritaPT (Michael 2026-12-23, option 1, Lifepoint's 2026 test; server/ptApiImport.ts,
// shared/ptApiImport.ts). One batch per import, for one organization; every row it makes carries its id so the batch can be
// undone as one. A test batch's results, events and investigations are labeled and never send reminders or count anywhere.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS pt_import_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    organization_id INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'api_analyte_detail',
    label TEXT NOT NULL,
    is_test INTEGER NOT NULL DEFAULT 0,
    note TEXT,
    files_json TEXT NOT NULL DEFAULT '[]',
    counts_json TEXT NOT NULL DEFAULT '{}',
    created_by_user_id INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    undone_at TEXT,
    undone_by_user_id INTEGER,
    undo_json TEXT
  );
`);
{
  const bCols = (sqlite.prepare("PRAGMA table_info(pt_import_batches)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [["organization_id", "INTEGER"], ["source", "TEXT"], ["label", "TEXT"], ["is_test", "INTEGER NOT NULL DEFAULT 0"], ["note", "TEXT"], ["files_json", "TEXT"], ["counts_json", "TEXT"], ["created_by_user_id", "INTEGER"], ["created_at", "TEXT"], ["undone_at", "TEXT"], ["undone_by_user_id", "INTEGER"], ["undo_json", "TEXT"]] as const) {
    if (!bCols.includes(col)) sqlite.exec(`ALTER TABLE pt_import_batches ADD COLUMN ${col} ${ddl}`);
  }
  const eCols = (sqlite.prepare("PRAGMA table_info(pt_events)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [["import_batch_id", "INTEGER"], ["import_key", "TEXT"], ["pt_sample", "TEXT"], ["result_text", "TEXT"], ["expected_text", "TEXT"], ["pt_kit", "TEXT"], ["sub_specialty", "TEXT"]] as const) {
    if (!eCols.includes(col)) sqlite.exec(`ALTER TABLE pt_events ADD COLUMN ${col} ${ddl}`);
  }
  for (const t of ["pt_enrollments_v2", "pt_investigations"]) {
    const cols = (sqlite.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes("import_batch_id")) sqlite.exec(`ALTER TABLE ${t} ADD COLUMN import_batch_id INTEGER`);
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_pt_events_import ON pt_events(lab_id, import_key)"); } catch {}
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_pt_events_batch ON pt_events(import_batch_id)"); } catch {}
}

// B11 (2026-11-24): the program's own report attached to a VeritaPT event, its bytes in the row as lab_certificate_documents has
// them (server/ptDocuments.ts).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS pt_event_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    result_ids_json TEXT NOT NULL DEFAULT '[]',
    user_id INTEGER NOT NULL,
    original_filename TEXT NOT NULL,
    file_size INTEGER NOT NULL DEFAULT 0,
    mime_type TEXT NOT NULL,
    file_data BLOB,
    uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(pt_event_documents)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [["lab_id", "INTEGER"], ["result_ids_json", "TEXT"], ["user_id", "INTEGER"], ["original_filename", "TEXT"], ["file_size", "INTEGER"], ["mime_type", "TEXT"], ["file_data", "BLOB"], ["uploaded_at", "TEXT"]] as const) {
    if (!cols.includes(col)) sqlite.exec(`ALTER TABLE pt_event_documents ADD COLUMN ${col} ${ddl}`);
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_pt_event_documents_lab ON pt_event_documents(lab_id)"); } catch {}
}

// MLC-2b (2026-08-11): VeritaPT submission-deadline reminders. Per-lab config +
// a dedup/audit send-log, mirroring veritatrack_reminder_config / _log. Both are
// CREATE TABLE IF NOT EXISTS (idempotent, safe on every boot).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS pt_reminder_config (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL UNIQUE,
    enabled INTEGER NOT NULL DEFAULT 0,
    lead_days INTEGER NOT NULL DEFAULT 14,
    overdue_cadence_days INTEGER NOT NULL DEFAULT 2,
    recipients_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS pt_reminder_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    reminder_kind TEXT NOT NULL,
    due_date TEXT,
    sent_on TEXT NOT NULL,
    recipient_email TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_pt_rem_log_event ON pt_reminder_log(event_id, reminder_kind);
  CREATE INDEX IF NOT EXISTS idx_pt_rem_log_lab ON pt_reminder_log(lab_id);
`);
// PRAGMA migration block per the New DB Table Rule (CLAUDE.md §8).
{
  try {
    const cfgCols = (sqlite.prepare("PRAGMA table_info(pt_reminder_config)").all() as { name: string }[]).map(c => c.name);
    void cfgCols; // Future ALTER TABLE pt_reminder_config ADD COLUMN ... blocks go here.
    const logCols = (sqlite.prepare("PRAGMA table_info(pt_reminder_log)").all() as { name: string }[]).map(c => c.name);
    void logCols; // Future ALTER TABLE pt_reminder_log ADD COLUMN ... blocks go here.
  } catch {}
}

// MLC-1 (2026-08-11): Equipment / instrument maintenance module. Per-instrument
// records with a next-due date, and an append-only maintenance-event log
// (calibration / preventive maintenance / service / repair / function check).
// Maps to CLIA competency Element 4 and the VeritaScan Equipment & Maintenance
// domain. Instrument names can mirror the VeritaMap instrument menu.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS lab_equipment (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    instrument_name TEXT NOT NULL,
    manufacturer TEXT,
    model TEXT,
    serial_number TEXT,
    location TEXT,
    pm_interval_days INTEGER,
    next_due_date TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS equipment_maintenance_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    equipment_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    event_type TEXT NOT NULL,
    event_date TEXT NOT NULL,
    performed_by TEXT,
    next_due_date TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_lab_equipment_lab ON lab_equipment(lab_id);
  CREATE INDEX IF NOT EXISTS idx_equip_events_equip ON equipment_maintenance_events(equipment_id);
  CREATE INDEX IF NOT EXISTS idx_equip_events_lab ON equipment_maintenance_events(lab_id);
`);
// PRAGMA migration block per the New DB Table Rule (CLAUDE.md §8).
{
  try {
    const eqCols = (sqlite.prepare("PRAGMA table_info(lab_equipment)").all() as { name: string }[]).map(c => c.name);
    // 2026-10-08: link an equipment record to the analyzer on the VeritaMap test
    // menu, so its calibration and maintenance join that analyzer's QC trail.
    if (!eqCols.includes("map_instrument_id")) sqlite.exec("ALTER TABLE lab_equipment ADD COLUMN map_instrument_id INTEGER");
    // B9 (2026-11-24): the equipment record. Dates in and out of service, who retired it and why, vendor and contract, the IFU,
    // and, when an instrument moved between two labs of one organization, where it came from and where it went.
    for (const [c, t] of [["placed_in_service_date", "TEXT"], ["removed_from_service_date", "TEXT"], ["removed_from_service_reason", "TEXT"],
      ["retired_at", "TEXT"], ["retired_by_user_id", "INTEGER"], ["retired_by_name", "TEXT"],
      ["vendor_name", "TEXT"], ["service_contract", "TEXT"], ["ifu_url", "TEXT"], ["ifu_document_id", "INTEGER"],
      ["moved_from_lab_id", "INTEGER"], ["moved_from_lab_name", "TEXT"], ["moved_from_equipment_id", "INTEGER"], ["moved_in_at", "TEXT"],
      ["moved_to_lab_id", "INTEGER"], ["moved_to_lab_name", "TEXT"], ["moved_to_equipment_id", "INTEGER"], ["moved_out_at", "TEXT"], ["move_note", "TEXT"]] as const) {
      if (!eqCols.includes(c)) { try { sqlite.exec(`ALTER TABLE lab_equipment ADD COLUMN ${c} ${t}`); } catch {} }
    }
    const evCols = (sqlite.prepare("PRAGMA table_info(equipment_maintenance_events)").all() as { name: string }[]).map(c => c.name);
    // B9: who was signed in, whether it completed PM and what that did to the due date, the vendor, the cost, and the append-only
    // correction: a corrected event keeps its original row (superseded_by_event_id), a void keeps the row with its reason.
    // completes_pm is empty on an entry from before this, when the type alone decided. carried_from_* marks a moved instrument's history.
    for (const [c, t] of [["logged_by_user_id", "INTEGER"], ["logged_by_name", "TEXT"],
      ["completes_pm", "INTEGER"], ["pm_complete", "INTEGER"], ["pm_completed_at", "TEXT"], ["due_before", "TEXT"], ["pm_typed_due", "TEXT"], ["pm_allow_earlier", "INTEGER"],
      ["cost", "REAL"], ["by_vendor", "INTEGER"], ["vendor_company", "TEXT"], ["vendor_technician", "TEXT"], ["vendor_report_attached", "INTEGER"],
      ["root_event_id", "INTEGER"], ["corrects_event_id", "INTEGER"], ["superseded_by_event_id", "INTEGER"],
      ["correction_reason", "TEXT"], ["corrected_by_user_id", "INTEGER"], ["corrected_by_name", "TEXT"], ["corrected_at", "TEXT"],
      ["voided_at", "TEXT"], ["voided_by_user_id", "INTEGER"], ["voided_by_name", "TEXT"], ["void_reason", "TEXT"],
      ["carried_from_lab_id", "INTEGER"], ["carried_from_lab_name", "TEXT"], ["carried_from_event_id", "INTEGER"]] as const) {
      if (!evCols.includes(c)) { try { sqlite.exec(`ALTER TABLE equipment_maintenance_events ADD COLUMN ${c} ${t}`); } catch {} }
    }
  } catch {}
}

// B9 (2026-11-24; server/equipment.ts): files on an instrument or one of its events (bytes in the row, like VeritaLab's certificate
// documents), the periods an instrument was out of service, and the lab's VeritaMaintain settings. A removed file keeps its row and
// loses its bytes, so a file holding patient information can be taken out and the record still says it was there.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS equipment_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    equipment_id INTEGER NOT NULL,
    event_id INTEGER,
    kind TEXT NOT NULL DEFAULT 'other',
    original_filename TEXT NOT NULL,
    mime_type TEXT,
    file_size INTEGER,
    file_data BLOB,
    uploaded_by_user_id INTEGER,
    uploaded_by_name TEXT,
    uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
    removed_at TEXT,
    removed_by_user_id INTEGER,
    removed_by_name TEXT,
    removal_reason TEXT,
    carried_from_lab_id INTEGER,
    carried_from_lab_name TEXT
  );
  CREATE TABLE IF NOT EXISTS equipment_downtime (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    equipment_id INTEGER NOT NULL,
    down_from TEXT NOT NULL,
    down_until TEXT,
    reason TEXT NOT NULL,
    return_note TEXT,
    started_by_user_id INTEGER,
    started_by_name TEXT,
    ended_by_user_id INTEGER,
    ended_by_name TEXT,
    carried_from_lab_id INTEGER,
    carried_from_lab_name TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS maintain_settings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL UNIQUE,
    require_vendor_report INTEGER NOT NULL DEFAULT 0,
    updated_by_user_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_equipment_files_equip ON equipment_files(lab_id, equipment_id);
  CREATE INDEX IF NOT EXISTS idx_equipment_files_event ON equipment_files(event_id);
  CREATE INDEX IF NOT EXISTS idx_equipment_downtime_equip ON equipment_downtime(lab_id, equipment_id);
`);
{
  // NEW DB TABLE RULE: an older live copy gets any missing columns.
  const names = (rows: unknown[]) => (rows as { name: string }[]).map((c) => c.name);
  try {
    const fileCols = names(sqlite.prepare("PRAGMA table_info(equipment_files)").all());
    for (const [c, t] of [["event_id", "INTEGER"], ["kind", "TEXT NOT NULL DEFAULT 'other'"], ["mime_type", "TEXT"], ["file_size", "INTEGER"], ["file_data", "BLOB"],
      ["uploaded_by_user_id", "INTEGER"], ["uploaded_by_name", "TEXT"], ["removed_at", "TEXT"], ["removed_by_user_id", "INTEGER"], ["removed_by_name", "TEXT"], ["removal_reason", "TEXT"],
      ["carried_from_lab_id", "INTEGER"], ["carried_from_lab_name", "TEXT"]] as const) {
      if (!fileCols.includes(c)) { try { sqlite.exec(`ALTER TABLE equipment_files ADD COLUMN ${c} ${t}`); } catch {} }
    }
    const downCols = names(sqlite.prepare("PRAGMA table_info(equipment_downtime)").all());
    for (const [c, t] of [["down_until", "TEXT"], ["return_note", "TEXT"], ["started_by_user_id", "INTEGER"], ["started_by_name", "TEXT"], ["ended_by_user_id", "INTEGER"],
      ["ended_by_name", "TEXT"], ["carried_from_lab_id", "INTEGER"], ["carried_from_lab_name", "TEXT"]] as const) {
      if (!downCols.includes(c)) { try { sqlite.exec(`ALTER TABLE equipment_downtime ADD COLUMN ${c} ${t}`); } catch {} }
    }
    const setCols = names(sqlite.prepare("PRAGMA table_info(maintain_settings)").all());
    for (const [c, t] of [["require_vendor_report", "INTEGER NOT NULL DEFAULT 0"], ["updated_by_user_id", "INTEGER"]] as const) {
      if (!setCols.includes(c)) { try { sqlite.exec(`ALTER TABLE maintain_settings ADD COLUMN ${c} ${t}`); } catch {} }
    }
  } catch {}
}

// B28 (2026-12-04; server/vendorPmSigning.ts): a vendor's technician signs a maintenance entry through a one-time link, without a
// login, and the laboratory accepts it. A link keeps only its token's SHA-256 (token_hash, never exported); it works once, for 7
// days, until withdrawn. event_id is the entry's root id, as files use, so a correction keeps both. The signature keeps what the
// page showed (content_json) and its hash, so a later correction shows as changed after the vendor signed. The lab's acceptance
// is on the same row, signed with the person's own password or hospital sign-in (server/eSignature.ts).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS equipment_vendor_sign_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    equipment_id INTEGER NOT NULL,
    event_id INTEGER NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    technician_name TEXT NOT NULL,
    technician_email TEXT NOT NULL,
    company TEXT,
    emailed_at TEXT,
    email_error TEXT,
    created_by_user_id INTEGER,
    created_by_name TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    first_opened_at TEXT,
    last_opened_at TEXT,
    open_count INTEGER NOT NULL DEFAULT 0,
    spent_at TEXT,
    revoked_at TEXT,
    revoked_by_user_id INTEGER,
    revoked_by_name TEXT,
    expiry_noted_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_vendor_sign_links_event ON equipment_vendor_sign_links(lab_id, event_id);
  CREATE TABLE IF NOT EXISTS equipment_vendor_signatures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    equipment_id INTEGER NOT NULL,
    event_id INTEGER NOT NULL,
    signed_event_id INTEGER NOT NULL,
    link_id INTEGER,
    typed_name TEXT NOT NULL,
    company TEXT NOT NULL,
    link_email TEXT NOT NULL,
    link_emailed INTEGER NOT NULL DEFAULT 0,
    attestation_text TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    content_json TEXT NOT NULL,
    report_file_id INTEGER,
    ip_address TEXT,
    user_agent TEXT,
    signed_at TEXT NOT NULL,
    phi_flags TEXT,
    accepted_at TEXT,
    accepted_by_user_id INTEGER,
    accepted_by_name TEXT,
    accepted_typed_name TEXT,
    accepted_content_hash TEXT,
    accepted_signed_with TEXT,
    accepted_signed_with_provider TEXT,
    accepted_ip TEXT,
    accepted_user_agent TEXT,
    accepted_by_link_maker INTEGER,
    carried_from_lab_id INTEGER,
    carried_from_lab_name TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_vendor_signatures_event ON equipment_vendor_signatures(lab_id, event_id);
`);
{
  // NEW DB TABLE RULE: an older live copy gets any missing columns, and the lab's new setting.
  const names = (rows: unknown[]) => (rows as { name: string }[]).map((c) => c.name);
  try {
    const linkCols = names(sqlite.prepare("PRAGMA table_info(equipment_vendor_sign_links)").all());
    for (const [c, t] of [["company", "TEXT"], ["emailed_at", "TEXT"], ["email_error", "TEXT"], ["created_by_user_id", "INTEGER"], ["created_by_name", "TEXT"],
      ["first_opened_at", "TEXT"], ["last_opened_at", "TEXT"], ["open_count", "INTEGER NOT NULL DEFAULT 0"], ["spent_at", "TEXT"], ["revoked_at", "TEXT"],
      ["revoked_by_user_id", "INTEGER"], ["revoked_by_name", "TEXT"], ["expiry_noted_at", "TEXT"]] as const) {
      if (!linkCols.includes(c)) { try { sqlite.exec(`ALTER TABLE equipment_vendor_sign_links ADD COLUMN ${c} ${t}`); } catch {} }
    }
    const sigCols = names(sqlite.prepare("PRAGMA table_info(equipment_vendor_signatures)").all());
    for (const [c, t] of [["link_id", "INTEGER"], ["link_emailed", "INTEGER NOT NULL DEFAULT 0"], ["report_file_id", "INTEGER"], ["ip_address", "TEXT"], ["user_agent", "TEXT"],
      ["phi_flags", "TEXT"], ["accepted_at", "TEXT"], ["accepted_by_user_id", "INTEGER"], ["accepted_by_name", "TEXT"], ["accepted_typed_name", "TEXT"],
      ["accepted_content_hash", "TEXT"], ["accepted_signed_with", "TEXT"], ["accepted_signed_with_provider", "TEXT"], ["accepted_ip", "TEXT"], ["accepted_user_agent", "TEXT"],
      ["accepted_by_link_maker", "INTEGER"], ["carried_from_lab_id", "INTEGER"], ["carried_from_lab_name", "TEXT"]] as const) {
      if (!sigCols.includes(c)) { try { sqlite.exec(`ALTER TABLE equipment_vendor_signatures ADD COLUMN ${c} ${t}`); } catch {} }
    }
    // Off by default: "Require the vendor's signature before a vendor PM counts as complete".
    if (!names(sqlite.prepare("PRAGMA table_info(maintain_settings)").all()).includes("require_vendor_signature")) {
      try { sqlite.exec("ALTER TABLE maintain_settings ADD COLUMN require_vendor_signature INTEGER NOT NULL DEFAULT 0"); } catch {}
    }
  } catch {}
}

// B10 (2026-11-24; server/equipmentSchedules.ts, server/equipmentScheduleData.ts): an instrument's schedules, their checklists by version,
// and each completion with its steps as they were. The first schedule (is_primary) is the single PM interval instruments had before;
// lab_equipment keeps its columns as that schedule's mirror. Editing a checklist adds a version; a completion's rows are never rewritten.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS equipment_schedules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    equipment_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    schedule_type TEXT NOT NULL DEFAULT 'preventive_maintenance',
    frequency TEXT NOT NULL DEFAULT 'manual',
    interval_days INTEGER,
    days_of_week TEXT,
    days_history TEXT,
    past_spans TEXT,
    next_due_date TEXT,
    recipients_json TEXT NOT NULL DEFAULT '[]',
    sop_document_id INTEGER,
    is_primary INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    starts_on TEXT,
    ended_on TEXT,
    ended_at TEXT,
    ended_by_user_id INTEGER,
    ended_by_name TEXT,
    end_reason TEXT,
    created_by_user_id INTEGER,
    created_by_name TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS equipment_checklist_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    equipment_id INTEGER NOT NULL,
    schedule_id INTEGER NOT NULL,
    version_no INTEGER NOT NULL,
    change_note TEXT,
    created_by_user_id INTEGER,
    created_by_name TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS equipment_checklist_steps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    version_id INTEGER NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    step_text TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'check',
    unit TEXT,
    min_value REAL,
    max_value REAL
  );
  CREATE TABLE IF NOT EXISTS equipment_schedule_completions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    equipment_id INTEGER NOT NULL,
    schedule_id INTEGER NOT NULL,
    event_id INTEGER NOT NULL,
    checklist_version_id INTEGER,
    checklist_version_no INTEGER,
    done_on TEXT NOT NULL,
    completed_by_user_id INTEGER,
    completed_by_name TEXT,
    step_count INTEGER NOT NULL DEFAULT 0,
    failed_steps INTEGER NOT NULL DEFAULT 0,
    counts INTEGER NOT NULL DEFAULT 1,
    counted_at TEXT,
    due_before TEXT,
    due_set TEXT,
    typed_due TEXT,
    allow_earlier INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    voided_at TEXT,
    voided_by_user_id INTEGER,
    voided_by_name TEXT,
    void_reason TEXT,
    carried_from_lab_id INTEGER,
    carried_from_lab_name TEXT
  );
  CREATE TABLE IF NOT EXISTS equipment_checklist_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    completion_id INTEGER NOT NULL,
    step_id INTEGER,
    position INTEGER NOT NULL DEFAULT 0,
    step_text TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'check',
    unit TEXT,
    min_value REAL,
    max_value REAL,
    result TEXT NOT NULL,
    value REAL,
    corrective_action TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_equip_schedules_equip ON equipment_schedules(lab_id, equipment_id);
  CREATE INDEX IF NOT EXISTS idx_equip_checklist_versions ON equipment_checklist_versions(schedule_id, version_no);
  CREATE INDEX IF NOT EXISTS idx_equip_checklist_steps ON equipment_checklist_steps(version_id, position);
  CREATE INDEX IF NOT EXISTS idx_equip_completions_schedule ON equipment_schedule_completions(lab_id, schedule_id);
  CREATE INDEX IF NOT EXISTS idx_equip_completions_event ON equipment_schedule_completions(event_id);
  CREATE INDEX IF NOT EXISTS idx_equip_checklist_results ON equipment_checklist_results(completion_id, position);
`);
{
  // NEW DB TABLE RULE: an older live copy gets any missing columns.
  const names = (rows: unknown[]) => (rows as { name: string }[]).map((c) => c.name);
  try {
    const sc = names(sqlite.prepare("PRAGMA table_info(equipment_schedules)").all());
    // days_of_week: the days a daily schedule is due, "1,2,3,4,5" (0 = Sunday); empty is every day. days_history: a small JSON list on the row,
    // [{"from": day, "days": "..."}], written only when the days change, so the days before a change are judged by what was in force then. It
    // is on the row rather than a table of its own because it belongs to one schedule, is read with it, and goes wherever the row goes.
    for (const [c, t] of [["days_of_week", "TEXT"], ["days_history", "TEXT"], ["past_spans", "TEXT"], ["recipients_json", "TEXT NOT NULL DEFAULT '[]'"], ["sop_document_id", "INTEGER"], ["is_primary", "INTEGER NOT NULL DEFAULT 0"], ["active", "INTEGER NOT NULL DEFAULT 1"], ["starts_on", "TEXT"],
      ["ended_on", "TEXT"], ["ended_at", "TEXT"], ["ended_by_user_id", "INTEGER"], ["ended_by_name", "TEXT"], ["end_reason", "TEXT"], ["created_by_user_id", "INTEGER"], ["created_by_name", "TEXT"]] as const) {
      if (!sc.includes(c)) { try { sqlite.exec(`ALTER TABLE equipment_schedules ADD COLUMN ${c} ${t}`); } catch {} }
    }
    const cv = names(sqlite.prepare("PRAGMA table_info(equipment_checklist_versions)").all());
    for (const [c, t] of [["change_note", "TEXT"], ["created_by_user_id", "INTEGER"], ["created_by_name", "TEXT"]] as const) {
      if (!cv.includes(c)) { try { sqlite.exec(`ALTER TABLE equipment_checklist_versions ADD COLUMN ${c} ${t}`); } catch {} }
    }
    const cs = names(sqlite.prepare("PRAGMA table_info(equipment_checklist_steps)").all());
    for (const [c, t] of [["kind", "TEXT NOT NULL DEFAULT 'check'"], ["unit", "TEXT"], ["min_value", "REAL"], ["max_value", "REAL"]] as const) {
      if (!cs.includes(c)) { try { sqlite.exec(`ALTER TABLE equipment_checklist_steps ADD COLUMN ${c} ${t}`); } catch {} }
    }
    const cc = names(sqlite.prepare("PRAGMA table_info(equipment_schedule_completions)").all());
    for (const [c, t] of [["checklist_version_id", "INTEGER"], ["checklist_version_no", "INTEGER"], ["step_count", "INTEGER NOT NULL DEFAULT 0"], ["failed_steps", "INTEGER NOT NULL DEFAULT 0"], ["counts", "INTEGER NOT NULL DEFAULT 1"],
      ["counted_at", "TEXT"], ["due_before", "TEXT"], ["due_set", "TEXT"], ["typed_due", "TEXT"], ["allow_earlier", "INTEGER NOT NULL DEFAULT 0"], ["voided_at", "TEXT"], ["voided_by_user_id", "INTEGER"], ["voided_by_name", "TEXT"],
      ["void_reason", "TEXT"], ["carried_from_lab_id", "INTEGER"], ["carried_from_lab_name", "TEXT"]] as const) {
      if (!cc.includes(c)) { try { sqlite.exec(`ALTER TABLE equipment_schedule_completions ADD COLUMN ${c} ${t}`); } catch {} }
    }
    const cr = names(sqlite.prepare("PRAGMA table_info(equipment_checklist_results)").all());
    for (const [c, t] of [["kind", "TEXT NOT NULL DEFAULT 'check'"], ["unit", "TEXT"], ["min_value", "REAL"], ["max_value", "REAL"], ["value", "REAL"], ["corrective_action", "TEXT"]] as const) {
      if (!cr.includes(c)) { try { sqlite.exec(`ALTER TABLE equipment_checklist_results ADD COLUMN ${c} ${t}`); } catch {} }
    }
    // The email when last month's review isn't signed by the 5th (server/maintainReviewDue.ts): off until a lab turns it on.
    const ms = names(sqlite.prepare("PRAGMA table_info(maintain_settings)").all());
    for (const [c, t] of [["review_due_email", "INTEGER NOT NULL DEFAULT 0"], ["review_due_last_period", "TEXT"]] as const) {
      if (!ms.includes(c)) { try { sqlite.exec(`ALTER TABLE maintain_settings ADD COLUMN ${c} ${t}`); } catch {} }
    }
    // Each instrument's single PM interval becomes its first schedule. No due date moves.
    const made = backfillPrimarySchedules(sqlite);
    if (made) console.log(`[equipment-schedules] gave ${made} instrument(s) their first schedule from the PM interval they had`);
  } catch (err: any) {
    console.error("[equipment-schedules] migration failed:", err?.message || err);
  }
}

// 2026-10-14 VeritaMaintain temperature logs (St. Charles REQ-068; server/temperatureLogs.ts). Storage units
// carry the lab's own acceptable range (never defaulted) and readings-per-day; readings carry initials, the
// person signed in, and the corrective action required when a reading is out of range (42 CFR 493.1252(b)).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS temp_log_units (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    unit_type TEXT NOT NULL DEFAULT 'refrigerator',
    location TEXT,
    min_value REAL,
    max_value REAL,
    scale TEXT NOT NULL DEFAULT 'C',
    readings_per_day INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS temp_log_readings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    unit_id INTEGER NOT NULL,
    reading_date TEXT NOT NULL,
    reading_time TEXT,
    value REAL NOT NULL,
    in_range INTEGER NOT NULL DEFAULT 1,
    initials TEXT,
    recorded_by_user_id INTEGER,
    recorded_by_name TEXT,
    corrective_action TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_temp_units_lab ON temp_log_units(lab_id, active);
  CREATE INDEX IF NOT EXISTS idx_temp_readings_unit ON temp_log_readings(unit_id, reading_date);
  CREATE INDEX IF NOT EXISTS idx_temp_readings_lab ON temp_log_readings(lab_id, reading_date);

  -- Monthly review of VeritaMaintain records (Michael 2026-11-04, Q161 = 1; server/maintainRecordReview.ts). One signed row per
  -- instrument or temperature unit per month. It keeps what the reviewer saw, so a later entry can't quietly change what was signed.
  CREATE TABLE IF NOT EXISTS maintain_record_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    period TEXT NOT NULL,
    item_type TEXT NOT NULL,
    item_id INTEGER NOT NULL,
    item_name TEXT NOT NULL,
    summary_json TEXT NOT NULL DEFAULT '{}',
    problems_json TEXT NOT NULL DEFAULT '[]',
    corrective_action TEXT,
    reviewed_by_user_id INTEGER NOT NULL,
    typed_signature TEXT NOT NULL,
    capacity TEXT NOT NULL,
    capacity_label TEXT NOT NULL,
    delegation_id INTEGER,
    ip_address TEXT,
    user_agent TEXT,
    signed_at TEXT NOT NULL,
    UNIQUE(lab_id, period, item_type, item_id)
  );
  CREATE INDEX IF NOT EXISTS idx_maintain_reviews_lab ON maintain_record_reviews(lab_id, period);

  -- B29 (2026-12-07; server/maintainReviewDue.ts): each time a month's review summary went out by email, the lab's monthly email on the
  -- 5th (source 'monthly', no sender) or someone with VeritaMaintain edit sending it for sign-off (source 'manual'). Written before
  -- anything is sent, so a lab's month goes out at most once an hour; removed again when not one email went. Counts only, no addresses.
  CREATE TABLE IF NOT EXISTS maintain_review_sends (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    period TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'manual',
    sent_by_user_id INTEGER,
    recipients INTEGER NOT NULL DEFAULT 0,
    sent INTEGER NOT NULL DEFAULT 0,
    failed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_maintain_review_sends_lab ON maintain_review_sends(lab_id, period, created_at);
`);
{
  // NEW DB TABLE RULE: an older live copy gets any missing columns.
  try {
    const cols = (sqlite.prepare("PRAGMA table_info(maintain_record_reviews)").all() as { name: string }[]).map((c) => c.name);
    for (const [c, t] of [["lab_id", "INTEGER"], ["period", "TEXT"], ["item_type", "TEXT"], ["item_id", "INTEGER"], ["item_name", "TEXT"], ["summary_json", "TEXT"],
      ["problems_json", "TEXT"], ["corrective_action", "TEXT"], ["reviewed_by_user_id", "INTEGER"], ["typed_signature", "TEXT"], ["capacity", "TEXT"], ["capacity_label", "TEXT"],
      ["delegation_id", "INTEGER"], ["ip_address", "TEXT"], ["user_agent", "TEXT"], ["signed_at", "TEXT"]] as const) {
      if (!cols.includes(c)) { try { sqlite.exec(`ALTER TABLE maintain_record_reviews ADD COLUMN ${c} ${t}`); } catch {} }
    }
    const sendCols = (sqlite.prepare("PRAGMA table_info(maintain_review_sends)").all() as { name: string }[]).map((c) => c.name);
    for (const [c, t] of [["lab_id", "INTEGER"], ["period", "TEXT"], ["source", "TEXT NOT NULL DEFAULT 'manual'"], ["sent_by_user_id", "INTEGER"], ["recipients", "INTEGER NOT NULL DEFAULT 0"],
      ["sent", "INTEGER NOT NULL DEFAULT 0"], ["failed", "INTEGER NOT NULL DEFAULT 0"], ["created_at", "TEXT"], ["finished_at", "TEXT"]] as const) {
      if (!sendCols.includes(c)) { try { sqlite.exec(`ALTER TABLE maintain_review_sends ADD COLUMN ${c} ${t}`); } catch {} }
    }
  } catch {}
}
{
  // NEW DB TABLE RULE: an older live copy gets any missing columns.
  try {
    const unitCols = (sqlite.prepare("PRAGMA table_info(temp_log_units)").all() as { name: string }[]).map((c) => c.name);
    for (const [c, t] of [["lab_id", "INTEGER"], ["name", "TEXT"], ["unit_type", "TEXT"], ["location", "TEXT"], ["min_value", "REAL"], ["max_value", "REAL"],
      ["scale", "TEXT"], ["readings_per_day", "INTEGER"], ["active", "INTEGER"], ["created_at", "TEXT"], ["updated_at", "TEXT"]] as Array<[string, string]>) {
      if (!unitCols.includes(c)) { try { sqlite.exec(`ALTER TABLE temp_log_units ADD COLUMN ${c} ${t}`); } catch {} }
    }
    const readingCols = (sqlite.prepare("PRAGMA table_info(temp_log_readings)").all() as { name: string }[]).map((c) => c.name);
    for (const [c, t] of [["lab_id", "INTEGER"], ["unit_id", "INTEGER"], ["reading_date", "TEXT"], ["reading_time", "TEXT"], ["value", "REAL"], ["in_range", "INTEGER"],
      ["initials", "TEXT"], ["recorded_by_user_id", "INTEGER"], ["recorded_by_name", "TEXT"], ["corrective_action", "TEXT"], ["created_at", "TEXT"]] as Array<[string, string]>) {
      if (!readingCols.includes(c)) { try { sqlite.exec(`ALTER TABLE temp_log_readings ADD COLUMN ${c} ${t}`); } catch {} }
    }
  } catch {}
}

// 2026-11-06 VeritaMaintain stain log (Michael Q178 = 1; server/stainLog.ts, shared/stainLogRules.ts). The lab's own rows on an instrument,
// a month of coded entries on them, and a list-style manual log. Entries are never edited: a mistake is voided with a reason and stays. No
// table here has a patient or specimen number field, by the standing no-PHI rule.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS stain_log_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    equipment_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    row_kind TEXT NOT NULL DEFAULT 'stain',
    frequency TEXT NOT NULL DEFAULT 'as_needed',
    required_code TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    retired_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS stain_log_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    equipment_id INTEGER NOT NULL,
    row_id INTEGER NOT NULL,
    log_date TEXT NOT NULL,
    code TEXT NOT NULL,
    lot_number TEXT,
    expiration_date TEXT,
    lot_expired INTEGER NOT NULL DEFAULT 0,
    initials TEXT NOT NULL,
    corrective_action TEXT,
    recorded_by_user_id INTEGER,
    recorded_by_name TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    voided_at TEXT,
    voided_by_user_id INTEGER,
    voided_by_name TEXT,
    void_reason TEXT
  );
  CREATE TABLE IF NOT EXISTS stain_manual_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    log_date TEXT NOT NULL,
    specimen_type TEXT NOT NULL,
    result TEXT NOT NULL,
    test_slide INTEGER NOT NULL DEFAULT 0,
    initials TEXT NOT NULL,
    comments TEXT,
    recorded_by_user_id INTEGER,
    recorded_by_name TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    voided_at TEXT,
    voided_by_user_id INTEGER,
    voided_by_name TEXT,
    void_reason TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_stain_rows_instrument ON stain_log_rows(lab_id, equipment_id, sort_order);
  CREATE INDEX IF NOT EXISTS idx_stain_entries_month ON stain_log_entries(lab_id, equipment_id, log_date);
  CREATE INDEX IF NOT EXISTS idx_stain_entries_row ON stain_log_entries(row_id, log_date);
  CREATE INDEX IF NOT EXISTS idx_stain_manual_month ON stain_manual_entries(lab_id, log_date);
`);
{
  // NEW DB TABLE RULE: an older live copy gets any missing columns.
  try {
    const rowCols = (sqlite.prepare("PRAGMA table_info(stain_log_rows)").all() as { name: string }[]).map((c) => c.name);
    for (const [c, t] of [["lab_id", "INTEGER"], ["equipment_id", "INTEGER"], ["name", "TEXT"], ["row_kind", "TEXT"], ["frequency", "TEXT"], ["required_code", "TEXT"],
      ["sort_order", "INTEGER"], ["active", "INTEGER"], ["retired_at", "TEXT"], ["created_at", "TEXT"], ["updated_at", "TEXT"]] as Array<[string, string]>) {
      if (!rowCols.includes(c)) { try { sqlite.exec(`ALTER TABLE stain_log_rows ADD COLUMN ${c} ${t}`); } catch {} }
    }
    const entryCols = (sqlite.prepare("PRAGMA table_info(stain_log_entries)").all() as { name: string }[]).map((c) => c.name);
    for (const [c, t] of [["lab_id", "INTEGER"], ["equipment_id", "INTEGER"], ["row_id", "INTEGER"], ["log_date", "TEXT"], ["code", "TEXT"], ["lot_number", "TEXT"], ["expiration_date", "TEXT"],
      ["lot_expired", "INTEGER"], ["initials", "TEXT"], ["corrective_action", "TEXT"], ["recorded_by_user_id", "INTEGER"], ["recorded_by_name", "TEXT"], ["created_at", "TEXT"],
      ["voided_at", "TEXT"], ["voided_by_user_id", "INTEGER"], ["voided_by_name", "TEXT"], ["void_reason", "TEXT"]] as Array<[string, string]>) {
      if (!entryCols.includes(c)) { try { sqlite.exec(`ALTER TABLE stain_log_entries ADD COLUMN ${c} ${t}`); } catch {} }
    }
    const manualCols = (sqlite.prepare("PRAGMA table_info(stain_manual_entries)").all() as { name: string }[]).map((c) => c.name);
    for (const [c, t] of [["lab_id", "INTEGER"], ["log_date", "TEXT"], ["specimen_type", "TEXT"], ["result", "TEXT"], ["test_slide", "INTEGER"], ["initials", "TEXT"], ["comments", "TEXT"],
      ["recorded_by_user_id", "INTEGER"], ["recorded_by_name", "TEXT"], ["created_at", "TEXT"], ["voided_at", "TEXT"], ["voided_by_user_id", "INTEGER"], ["voided_by_name", "TEXT"], ["void_reason", "TEXT"]] as Array<[string, string]>) {
      if (!manualCols.includes(c)) { try { sqlite.exec(`ALTER TABLE stain_manual_entries ADD COLUMN ${c} ${t}`); } catch {} }
    }
  } catch {}
}

// 2026-10-14 VeritaLab CLIA site registry (St. Charles REQ-072, Tracy Tuzzolino: 33 CLIAs on a spreadsheet;
// server/veritalabRegistry.ts). Per site (lab): points of contact, a dated lab director history with the date
// CMS was notified, CLIA fee payments, and a test menu change log with the date CMS was notified. Certificate
// links and the CLIA certificate type live on lab_certificates (link_url, clia_certificate_type).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS lab_site_contacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    role TEXT,
    phone TEXT,
    email TEXT,
    is_primary INTEGER NOT NULL DEFAULT 0,
    notes TEXT,
    created_by_user_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS lab_director_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    director_name TEXT NOT NULL,
    credentials TEXT,
    start_date TEXT NOT NULL,
    end_date TEXT,
    cms_notified_date TEXT,
    notes TEXT,
    created_by_user_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS clia_fee_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    fee_type TEXT NOT NULL DEFAULT 'certificate',
    reference TEXT,
    amount REAL,
    invoice_date TEXT,
    due_date TEXT NOT NULL,
    paid_date TEXT,
    confirmation TEXT,
    notes TEXT,
    created_by_user_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS lab_test_menu_changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    change_type TEXT NOT NULL DEFAULT 'test_added',
    description TEXT NOT NULL,
    change_date TEXT NOT NULL,
    cms_notified_date TEXT,
    notes TEXT,
    created_by_user_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_site_contacts_lab ON lab_site_contacts(lab_id);
  CREATE INDEX IF NOT EXISTS idx_director_history_lab ON lab_director_history(lab_id, start_date);
  CREATE INDEX IF NOT EXISTS idx_clia_fees_lab ON clia_fee_payments(lab_id, due_date);
  CREATE INDEX IF NOT EXISTS idx_menu_changes_lab ON lab_test_menu_changes(lab_id, change_date);
`);
{
  // NEW DB TABLE RULE: an older live copy gets any missing columns.
  try {
    const contactCols = (sqlite.prepare("PRAGMA table_info(lab_site_contacts)").all() as { name: string }[]).map((c) => c.name);
    for (const [c, t] of [["lab_id", "INTEGER"], ["name", "TEXT"], ["role", "TEXT"], ["phone", "TEXT"], ["email", "TEXT"], ["is_primary", "INTEGER"],
      ["notes", "TEXT"], ["created_by_user_id", "INTEGER"], ["created_at", "TEXT"], ["updated_at", "TEXT"]] as Array<[string, string]>) {
      if (!contactCols.includes(c)) { try { sqlite.exec(`ALTER TABLE lab_site_contacts ADD COLUMN ${c} ${t}`); } catch {} }
    }
    const directorCols = (sqlite.prepare("PRAGMA table_info(lab_director_history)").all() as { name: string }[]).map((c) => c.name);
    for (const [c, t] of [["lab_id", "INTEGER"], ["director_name", "TEXT"], ["credentials", "TEXT"], ["start_date", "TEXT"], ["end_date", "TEXT"],
      ["cms_notified_date", "TEXT"], ["notes", "TEXT"], ["created_by_user_id", "INTEGER"], ["created_at", "TEXT"], ["updated_at", "TEXT"]] as Array<[string, string]>) {
      if (!directorCols.includes(c)) { try { sqlite.exec(`ALTER TABLE lab_director_history ADD COLUMN ${c} ${t}`); } catch {} }
    }
    const feeCols = (sqlite.prepare("PRAGMA table_info(clia_fee_payments)").all() as { name: string }[]).map((c) => c.name);
    for (const [c, t] of [["lab_id", "INTEGER"], ["fee_type", "TEXT"], ["reference", "TEXT"], ["amount", "REAL"], ["invoice_date", "TEXT"], ["due_date", "TEXT"],
      ["paid_date", "TEXT"], ["confirmation", "TEXT"], ["notes", "TEXT"], ["created_by_user_id", "INTEGER"], ["created_at", "TEXT"], ["updated_at", "TEXT"]] as Array<[string, string]>) {
      if (!feeCols.includes(c)) { try { sqlite.exec(`ALTER TABLE clia_fee_payments ADD COLUMN ${c} ${t}`); } catch {} }
    }
    const menuCols = (sqlite.prepare("PRAGMA table_info(lab_test_menu_changes)").all() as { name: string }[]).map((c) => c.name);
    for (const [c, t] of [["lab_id", "INTEGER"], ["change_type", "TEXT"], ["description", "TEXT"], ["change_date", "TEXT"], ["cms_notified_date", "TEXT"],
      ["notes", "TEXT"], ["created_by_user_id", "INTEGER"], ["created_at", "TEXT"], ["updated_at", "TEXT"]] as Array<[string, string]>) {
      if (!menuCols.includes(c)) { try { sqlite.exec(`ALTER TABLE lab_test_menu_changes ADD COLUMN ${c} ${t}`); } catch {} }
    }
    // Certificate link (where the lab keeps the certificate, e.g. a SharePoint or CMS page) and the CLIA
    // certificate type (waiver / PPM / compliance / accreditation / registration) on lab_certificates.
    const certCols = (sqlite.prepare("PRAGMA table_info(lab_certificates)").all() as { name: string }[]).map((c) => c.name);
    if (certCols.length > 0 && !certCols.includes("link_url")) { try { sqlite.exec("ALTER TABLE lab_certificates ADD COLUMN link_url TEXT"); } catch {} }
    if (certCols.length > 0 && !certCols.includes("clia_certificate_type")) { try { sqlite.exec("ALTER TABLE lab_certificates ADD COLUMN clia_certificate_type TEXT"); } catch {} }
  } catch {}
}

// 2026-10-08 Competency reminders and escalation (St. Charles; Michael: weekly
// supervisor digest, escalate to the director the day a competency goes
// overdue then weekly, plus a monthly 90/60/30 report). Per-lab settings and a
// send log (dedupe + history). Engine: server/competencyReminders.ts.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS competency_reminder_config (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL UNIQUE,
    enabled INTEGER NOT NULL DEFAULT 0,
    lead_days INTEGER NOT NULL DEFAULT 30,
    cadence_days INTEGER NOT NULL DEFAULT 7,
    monthly_report INTEGER NOT NULL DEFAULT 1,
    supervisor_recipients_json TEXT NOT NULL DEFAULT '[]',
    escalation_recipients_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS competency_reminder_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    item_key TEXT,
    period_key TEXT,
    sent_on TEXT NOT NULL,
    recipient_emails TEXT,
    item_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_comp_rem_log_lab ON competency_reminder_log(lab_id, kind, sent_on);
`);
// PRAGMA migration block per the New DB Table Rule (CLAUDE.md §8).
{
  try {
    const cols = (t: string) => (sqlite.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map(c => c.name);
    const cfg = cols("competency_reminder_config");
    if (!cfg.includes("lead_days")) sqlite.exec("ALTER TABLE competency_reminder_config ADD COLUMN lead_days INTEGER NOT NULL DEFAULT 30");
    if (!cfg.includes("cadence_days")) sqlite.exec("ALTER TABLE competency_reminder_config ADD COLUMN cadence_days INTEGER NOT NULL DEFAULT 7");
    if (!cfg.includes("monthly_report")) sqlite.exec("ALTER TABLE competency_reminder_config ADD COLUMN monthly_report INTEGER NOT NULL DEFAULT 1");
    if (!cfg.includes("supervisor_recipients_json")) sqlite.exec("ALTER TABLE competency_reminder_config ADD COLUMN supervisor_recipients_json TEXT NOT NULL DEFAULT '[]'");
    if (!cfg.includes("escalation_recipients_json")) sqlite.exec("ALTER TABLE competency_reminder_config ADD COLUMN escalation_recipients_json TEXT NOT NULL DEFAULT '[]'");
    const log = cols("competency_reminder_log");
    if (!log.includes("item_key")) sqlite.exec("ALTER TABLE competency_reminder_log ADD COLUMN item_key TEXT");
    if (!log.includes("period_key")) sqlite.exec("ALTER TABLE competency_reminder_log ADD COLUMN period_key TEXT");
    if (!log.includes("recipient_emails")) sqlite.exec("ALTER TABLE competency_reminder_log ADD COLUMN recipient_emails TEXT");
    if (!log.includes("item_count")) sqlite.exec("ALTER TABLE competency_reminder_log ADD COLUMN item_count INTEGER NOT NULL DEFAULT 0");
  } catch {
    // fresh DB: CREATE TABLE above handled it
  }
}

// MLC-1 Phase 2: equipment maintenance-due reminders. Per-lab config + dedup/
// audit send-log, mirroring pt_reminder_config / veritatrack_reminder_config.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS equipment_reminder_config (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL UNIQUE,
    enabled INTEGER NOT NULL DEFAULT 0,
    lead_days INTEGER NOT NULL DEFAULT 14,
    overdue_cadence_days INTEGER NOT NULL DEFAULT 7,
    recipients_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS equipment_reminder_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    equipment_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    reminder_kind TEXT NOT NULL,
    due_date TEXT,
    sent_on TEXT NOT NULL,
    recipient_email TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_equip_rem_log_equip ON equipment_reminder_log(equipment_id, reminder_kind);
  CREATE INDEX IF NOT EXISTS idx_equip_rem_log_lab ON equipment_reminder_log(lab_id);
`);
// PRAGMA migration block per the New DB Table Rule (CLAUDE.md §8).
{
  try {
    const cfgCols = (sqlite.prepare("PRAGMA table_info(equipment_reminder_config)").all() as { name: string }[]).map(c => c.name);
    void cfgCols; // Future ALTER TABLE equipment_reminder_config ADD COLUMN ... blocks go here.
    const logCols = (sqlite.prepare("PRAGMA table_info(equipment_reminder_log)").all() as { name: string }[]).map(c => c.name);
    // B10: which schedule a reminder was for. Rows from before are the instrument's first schedule.
    if (!logCols.includes("schedule_id")) sqlite.exec("ALTER TABLE equipment_reminder_log ADD COLUMN schedule_id INTEGER");
  } catch {}
}

// Multi-Lab Tier 2 — Phase 3.5 (VeritaComp module):
// Three top-level user_id tables: competency_programs, competency_employees,
// competency_quizzes. All other competency_* tables scope through one of
// these via program_id / employee_id / assessment_id / quiz_id and are
// transitively lab-scoped via their parents. staff_competency_schedules
// already carries lab_id (added earlier). Add lab_id to the three roots,
// idempotent backfill from users.lab_id.
{
  const tables = ["competency_programs", "competency_employees", "competency_quizzes"];
  for (const t of tables) {
    const cols = (sqlite.prepare(`PRAGMA table_info(${t})`).all() as any[]).map(c => c.name);
    if (!cols.includes("lab_id")) {
      try { sqlite.exec(`ALTER TABLE ${t} ADD COLUMN lab_id INTEGER REFERENCES labs(id)`); } catch {}
    }
    try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_${t}_lab ON ${t}(lab_id)`); } catch {}
    const backfilled = sqlite.prepare(`
      UPDATE ${t}
      SET lab_id = (SELECT u.lab_id FROM users u WHERE u.id = ${t}.user_id)
      WHERE lab_id IS NULL
        AND user_id IS NOT NULL
        AND (SELECT u.lab_id FROM users u WHERE u.id = ${t}.user_id) IS NOT NULL
    `).run();
    if (backfilled.changes > 0) {
      console.log(`[migration] Multi-lab Phase 3.5 (${t}): backfilled lab_id on ${backfilled.changes} row(s)`);
    }
  }
}

// PR D+ of the VeritaComp customer-blockers wave (2026-06-05):
// staff_employee_id foreign-key column on competency_employees so the
// assessment dialog can resolve a competency employee to their VeritaStaff
// record and pull assigned instruments for the suggested-method-groups
// hint. Idempotent additive ALTER; the backfill normalizes "First Last",
// "Last, First", and "Last First" forms case-insensitively to bridge the
// existing legacy data. Rows that do not match fall back to live name
// matching in the suggested-method-groups endpoint.
{
  const cols = (sqlite.prepare("PRAGMA table_info(competency_employees)").all() as any[]).map(c => c.name);
  if (!cols.includes("staff_employee_id")) {
    try { sqlite.exec("ALTER TABLE competency_employees ADD COLUMN staff_employee_id INTEGER REFERENCES staff_employees(id)"); } catch {}
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_competency_employees_staff_id ON competency_employees(staff_employee_id)"); } catch {}
  // BUG-048 (2026-10-14): this backfill runs on every boot and must never take the server down. On 10/13 a lab re-added
  // 19 people as new, unlinked competency_employees rows while their earlier rows (already linked to the same VeritaStaff
  // person) were set inactive. The old single UPDATE tried to link each new row to a person another row already held,
  // hit idx_competency_employees_staff_lab_unique, and threw at boot. Now: link a row only when no other row in that lab
  // holds the person, one row at a time; anything left unlinked falls back to live name matching, as before.
  try {
    const matchStaff = sqlite.prepare(`
      SELECT se.id
      FROM staff_employees se
      WHERE se.tier2_lab_id = ?
        AND (
          LOWER(TRIM(se.first_name || ' ' || se.last_name)) = LOWER(TRIM(?))
          OR LOWER(TRIM(se.last_name || ', ' || se.first_name)) = LOWER(TRIM(?))
          OR LOWER(TRIM(se.last_name || ' ' || se.first_name)) = LOWER(TRIM(?))
        )
      LIMIT 1
    `);
    const heldInLab = sqlite.prepare("SELECT 1 FROM competency_employees WHERE lab_id = ? AND staff_employee_id = ? LIMIT 1");
    const linkRow = sqlite.prepare("UPDATE competency_employees SET staff_employee_id = ? WHERE id = ? AND staff_employee_id IS NULL");
    const unlinked = sqlite.prepare(`
      SELECT id, lab_id, name FROM competency_employees
      WHERE staff_employee_id IS NULL AND lab_id IS NOT NULL AND name IS NOT NULL
    `).all() as Array<{ id: number; lab_id: number; name: string }>;
    let linked = 0, alreadyHeld = 0;
    for (const row of unlinked) {
      const match = matchStaff.get(row.lab_id, row.name, row.name, row.name) as { id: number } | undefined;
      if (!match) continue;
      if (heldInLab.get(row.lab_id, match.id)) { alreadyHeld++; continue; }
      try { linked += linkRow.run(match.id, row.id).changes; } catch { alreadyHeld++; }
    }
    if (linked > 0) {
      console.log(`[migration] PR D+ competency_employees.staff_employee_id backfilled on ${linked} row(s)`);
    }
    if (alreadyHeld > 0) {
      console.warn(`[migration] PR D+ backfill: ${alreadyHeld} competency_employees row(s) left unlinked because another row in the same lab already holds that VeritaStaff person`);
    }
  } catch (err: any) {
    console.warn(`[migration] PR D+ competency_employees backfill error (boot continues): ${err?.message || err}`);
  }

  // Phase B2 of the unification (2026-06-06): partial UNIQUE index on
  // (staff_employee_id, lab_id). Prevents the Phase B1 shim INSERT path
  // from creating two competency_employees rows pointing at the same
  // staff record under a race. Partial index (WHERE staff_employee_id
  // IS NOT NULL) so legacy unbridged rows still pass.
  //
  // Boot order safety: the index can fail to create if pre-existing
  // duplicates exist. Probe first; if duplicates are found, log a loud
  // warning and skip the index. The audit script in scripts/ surfaces
  // them for manual cleanup. On a clean DB the CREATE succeeds.
  try {
    const dupCount = (sqlite.prepare(`
      SELECT COUNT(*) AS n FROM (
        SELECT staff_employee_id, lab_id
        FROM competency_employees
        WHERE staff_employee_id IS NOT NULL
        GROUP BY staff_employee_id, lab_id
        HAVING COUNT(*) > 1
      )
    `).get() as { n: number }).n;
    if (dupCount > 0) {
      console.warn(`[migration] Phase B2: ${dupCount} duplicate (staff_employee_id, lab_id) pair(s) on competency_employees. UNIQUE index skipped; run scripts/audit-comp-employee-unmatched.js then resolve manually.`);
    } else {
      sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_competency_employees_staff_lab_unique ON competency_employees(staff_employee_id, lab_id) WHERE staff_employee_id IS NOT NULL");
    }
  } catch (err: any) {
    console.warn(`[migration] Phase B2 UNIQUE index probe error: ${err?.message || err}`);
  }
}

// Multi-Lab Tier 2 — Phase 3.4 (VeritaScan module):
// veritascan_scans carries user_id; veritascan_items scopes through scan_id
// and is transitively lab-scoped via the parent. Add lab_id to scans only.
{
  const cols = (sqlite.prepare("PRAGMA table_info(veritascan_scans)").all() as any[]).map(c => c.name);
  if (!cols.includes("lab_id")) {
    try { sqlite.exec("ALTER TABLE veritascan_scans ADD COLUMN lab_id INTEGER REFERENCES labs(id)"); } catch {}
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_veritascan_scans_lab ON veritascan_scans(lab_id, id DESC)"); } catch {}
  const backfilled = sqlite.prepare(`
    UPDATE veritascan_scans
    SET lab_id = (SELECT u.lab_id FROM users u WHERE u.id = veritascan_scans.user_id)
    WHERE lab_id IS NULL
      AND user_id IS NOT NULL
      AND (SELECT u.lab_id FROM users u WHERE u.id = veritascan_scans.user_id) IS NOT NULL
  `).run();
  if (backfilled.changes > 0) {
    console.log(`[migration] Multi-lab Phase 3.4 (veritascan_scans): backfilled lab_id on ${backfilled.changes} row(s)`);
  }
}

// Multi-Lab Tier 2 — Phase 3.3 (VeritaMap module):
// Only veritamap_maps carries user_id directly; all child tables
// (veritamap_instruments, _tests, _instrument_tests, _test_correlations,
// _analyte_values, _amr_values) scope through map_id, so they are
// transitively lab-scoped once veritamap_maps is. Add lab_id to maps,
// idempotent backfill, index for the dashboard list query.
{
  const cols = (sqlite.prepare("PRAGMA table_info(veritamap_maps)").all() as any[]).map(c => c.name);
  if (!cols.includes("lab_id")) {
    try { sqlite.exec("ALTER TABLE veritamap_maps ADD COLUMN lab_id INTEGER REFERENCES labs(id)"); } catch {}
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_veritamap_maps_lab ON veritamap_maps(lab_id, id DESC)"); } catch {}
  // Coverage reads one lab's test rows by map; without this it scanned every lab's rows for each lab of the readiness roll-up (B2, 2026-11-24).
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_veritamap_instrument_tests_map ON veritamap_instrument_tests(map_id)"); } catch {}
  const backfilled = sqlite.prepare(`
    UPDATE veritamap_maps
    SET lab_id = (SELECT u.lab_id FROM users u WHERE u.id = veritamap_maps.user_id)
    WHERE lab_id IS NULL
      AND user_id IS NOT NULL
      AND (SELECT u.lab_id FROM users u WHERE u.id = veritamap_maps.user_id) IS NOT NULL
  `).run();
  if (backfilled.changes > 0) {
    console.log(`[migration] Multi-lab Phase 3.3 (veritamap_maps): backfilled lab_id on ${backfilled.changes} row(s)`);
  }
}

// IQCP Builder (VeritaQC): NEW DB TABLE RULE. Fresh installs get the full
// schema from the CREATE TABLE block above; these PRAGMA-guarded ALTERs add
// any column missing on a DB whose IQCP tables predate that column, so the
// live server never runs against a partial schema.
{
  const addMissing = (table: string, have: Set<string>, wanted: Record<string, string>) => {
    for (const [col, decl] of Object.entries(wanted)) {
      if (!have.has(col)) {
        try { sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${decl}`); } catch {}
      }
    }
  };
  {
    const have = new Set((sqlite.prepare("PRAGMA table_info(iqcp_plans)").all() as { name: string }[]).map((c) => c.name));
    addMissing("iqcp_plans", have, {
      map_id: "INTEGER", instrument_id: "INTEGER", instrument_name: "TEXT",
      test_scope: "TEXT NOT NULL DEFAULT '[]'", status: "TEXT NOT NULL DEFAULT 'screening'",
      screen_nonwaived: "TEXT", screen_reduce_intent: "TEXT", screen_mfr_less_strict: "TEXT",
      screen_result: "TEXT", screen_notes: "TEXT", title: "TEXT",
      created_by_user_id: "INTEGER", approved_by_user_id: "INTEGER",
      approved_by_name: "TEXT", approved_at: "TEXT",
      document_id: "INTEGER", next_review: "TEXT",
    });
  }
  {
    const have = new Set((sqlite.prepare("PRAGMA table_info(iqcp_risk_items)").all() as { name: string }[]).map((c) => c.name));
    addMissing("iqcp_risk_items", have, {
      phase: "TEXT", source_of_error: "TEXT", reducible: "TEXT", mitigation: "TEXT",
      residual_risk: "TEXT", sort_order: "INTEGER NOT NULL DEFAULT 0",
    });
  }
  {
    const have = new Set((sqlite.prepare("PRAGMA table_info(iqcp_qcp_items)").all() as { name: string }[]).map((c) => c.name));
    addMissing("iqcp_qcp_items", have, {
      frequency: "TEXT", acceptability_criteria: "TEXT", corrective_action: "TEXT",
      sort_order: "INTEGER NOT NULL DEFAULT 0",
    });
  }
  {
    const have = new Set((sqlite.prepare("PRAGMA table_info(iqcp_qa_items)").all() as { name: string }[]).map((c) => c.name));
    addMissing("iqcp_qa_items", have, {
      frequency: "TEXT", assessment_method: "TEXT", corrective_action: "TEXT",
      sort_order: "INTEGER NOT NULL DEFAULT 0",
    });
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_iqcp_plans_lab ON iqcp_plans(lab_id, id DESC)"); } catch {}
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_iqcp_risk_plan ON iqcp_risk_items(plan_id)"); } catch {}
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_iqcp_qcp_plan ON iqcp_qcp_items(plan_id)"); } catch {}
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_iqcp_qa_plan ON iqcp_qa_items(plan_id)"); } catch {}
}

// Multi-Lab Tier 2 — Phase 3.12 (CUMSUM, sub-feature of VeritaCheck):
// cumsum_trackers carries user_id; cumsum_entries scopes through tracker_id
// (FOREIGN KEY) and is transitively lab-scoped via the parent. Add lab_id
// to trackers only. Final remaining table from the original multi-lab sweep.
{
  const cols = (sqlite.prepare("PRAGMA table_info(cumsum_trackers)").all() as any[]).map(c => c.name);
  if (!cols.includes("lab_id")) {
    try { sqlite.exec("ALTER TABLE cumsum_trackers ADD COLUMN lab_id INTEGER REFERENCES labs(id)"); } catch {}
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_cumsum_trackers_lab ON cumsum_trackers(lab_id)"); } catch {}
  const backfilled = sqlite.prepare(`
    UPDATE cumsum_trackers
    SET lab_id = (SELECT u.lab_id FROM users u WHERE u.id = cumsum_trackers.user_id)
    WHERE lab_id IS NULL
      AND user_id IS NOT NULL
      AND (SELECT u.lab_id FROM users u WHERE u.id = cumsum_trackers.user_id) IS NOT NULL
  `).run();
  if (backfilled.changes > 0) {
    console.log(`[migration] Multi-lab Phase 3.12 (cumsum_trackers): backfilled lab_id on ${backfilled.changes} row(s)`);
  }
}

// VeritaCheck Instrument Verification packages
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritacheck_verifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    instrument_name TEXT NOT NULL,
    manufacturer TEXT,
    trigger_type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'in_progress',
    map_instrument_id INTEGER,
    elements TEXT NOT NULL DEFAULT '["accuracy","precision","reportable_range","reference_interval"]',
    element_reasons TEXT NOT NULL DEFAULT '{}',
    clsi_notes TEXT NOT NULL DEFAULT '{}',
    director_name TEXT,
    director_title TEXT,
    approved_date TEXT,
    remediation_notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Serial numbers / units per verification (multi-instrument support)
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritacheck_verification_instruments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    verification_id INTEGER NOT NULL,
    serial_number TEXT NOT NULL,
    model TEXT,
    location TEXT,
    director_name TEXT,
    director_title TEXT,
    approved_date TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (verification_id) REFERENCES veritacheck_verifications(id)
  );
`);

// Study assignments per element per verification
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritacheck_verification_studies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    verification_id INTEGER NOT NULL,
    element TEXT NOT NULL,
    study_id INTEGER,
    analyte TEXT,
    sample_count INTEGER,
    clsi_protocol TEXT,
    design_rationale TEXT,
    result_summary TEXT,
    passed INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (verification_id) REFERENCES veritacheck_verifications(id),
    FOREIGN KEY (study_id) REFERENCES studies(id)
  );
`);

// ── Migrations: veritacheck_verifications columns ───────────────────────────
try {
  const vcvCols = (sqlite.prepare("PRAGMA table_info(veritacheck_verifications)").all() as any[]).map((c: any) => c.name);
  if (!vcvCols.includes("elements"))         sqlite.exec(`ALTER TABLE veritacheck_verifications ADD COLUMN elements TEXT NOT NULL DEFAULT '["accuracy","precision","reportable_range","reference_interval"]'`);
  if (!vcvCols.includes("element_reasons"))  sqlite.exec("ALTER TABLE veritacheck_verifications ADD COLUMN element_reasons TEXT NOT NULL DEFAULT '{}'");
  if (!vcvCols.includes("clsi_notes"))        sqlite.exec("ALTER TABLE veritacheck_verifications ADD COLUMN clsi_notes TEXT NOT NULL DEFAULT '{}'");
  if (!vcvCols.includes("director_name"))    sqlite.exec("ALTER TABLE veritacheck_verifications ADD COLUMN director_name TEXT");
  if (!vcvCols.includes("director_title"))   sqlite.exec("ALTER TABLE veritacheck_verifications ADD COLUMN director_title TEXT");
  if (!vcvCols.includes("approved_date"))    sqlite.exec("ALTER TABLE veritacheck_verifications ADD COLUMN approved_date TEXT");
  if (!vcvCols.includes("remediation_notes")) sqlite.exec("ALTER TABLE veritacheck_verifications ADD COLUMN remediation_notes TEXT");
  if (!vcvCols.includes("map_instrument_id")) sqlite.exec("ALTER TABLE veritacheck_verifications ADD COLUMN map_instrument_id INTEGER");
  if (!vcvCols.includes("manufacturer"))     sqlite.exec("ALTER TABLE veritacheck_verifications ADD COLUMN manufacturer TEXT");
  // Cross-lab leak fix 2026-05-20: lab_id needed so the verification list
  // can be scoped by the active lab instead of user_id (which leaks across
  // every lab the owner is a member of).
  if (!vcvCols.includes("lab_id")) {
    sqlite.exec("ALTER TABLE veritacheck_verifications ADD COLUMN lab_id INTEGER REFERENCES labs(id)");
    sqlite.exec("CREATE INDEX IF NOT EXISTS idx_veritacheck_verifications_lab ON veritacheck_verifications(lab_id)");
    try {
      const backfilled = sqlite.prepare(
        "UPDATE veritacheck_verifications SET lab_id = (SELECT lab_id FROM users WHERE id = veritacheck_verifications.user_id) WHERE lab_id IS NULL"
      ).run();
      console.log(`[migration] veritacheck_verifications: backfilled lab_id on ${backfilled.changes} row(s)`);
    } catch (err: any) {
      console.warn("[migration] veritacheck_verifications lab_id backfill:", err.message);
    }
  }
} catch (e) { console.warn("veritacheck_verifications migration:", e); }

try {
  const vciCols = (sqlite.prepare("PRAGMA table_info(veritacheck_verification_instruments)").all() as any[]).map((c: any) => c.name);
  if (!vciCols.includes("model"))          sqlite.exec("ALTER TABLE veritacheck_verification_instruments ADD COLUMN model TEXT");
  if (!vciCols.includes("location"))       sqlite.exec("ALTER TABLE veritacheck_verification_instruments ADD COLUMN location TEXT");
  if (!vciCols.includes("director_name"))  sqlite.exec("ALTER TABLE veritacheck_verification_instruments ADD COLUMN director_name TEXT");
  if (!vciCols.includes("director_title")) sqlite.exec("ALTER TABLE veritacheck_verification_instruments ADD COLUMN director_title TEXT");
  if (!vciCols.includes("approved_date"))  sqlite.exec("ALTER TABLE veritacheck_verification_instruments ADD COLUMN approved_date TEXT");
} catch (e) { console.warn("veritacheck_verification_instruments migration:", e); }

try {
  const vcsCols = (sqlite.prepare("PRAGMA table_info(veritacheck_verification_studies)").all() as any[]).map((c: any) => c.name);
  if (!vcsCols.includes("analyte"))           sqlite.exec("ALTER TABLE veritacheck_verification_studies ADD COLUMN analyte TEXT");
  if (!vcsCols.includes("sample_count"))      sqlite.exec("ALTER TABLE veritacheck_verification_studies ADD COLUMN sample_count INTEGER");
  if (!vcsCols.includes("clsi_protocol"))     sqlite.exec("ALTER TABLE veritacheck_verification_studies ADD COLUMN clsi_protocol TEXT");
  if (!vcsCols.includes("design_rationale"))  sqlite.exec("ALTER TABLE veritacheck_verification_studies ADD COLUMN design_rationale TEXT");
  if (!vcsCols.includes("result_summary"))    sqlite.exec("ALTER TABLE veritacheck_verification_studies ADD COLUMN result_summary TEXT");
  if (!vcsCols.includes("passed"))            sqlite.exec("ALTER TABLE veritacheck_verification_studies ADD COLUMN passed INTEGER");
  if (!vcsCols.includes("updated_at"))        sqlite.exec("ALTER TABLE veritacheck_verification_studies ADD COLUMN updated_at TEXT");
  if (!vcsCols.includes("study_id"))          sqlite.exec("ALTER TABLE veritacheck_verification_studies ADD COLUMN study_id INTEGER");
  // 2026-06-09 multi-analyte verification packages (Michael feedback).
  // analyte_id FK to veritacheck_verification_analytes; NULL on legacy
  // rows until the backfill block below runs. scope='analyte' is the
  // default; 'instrument' marks a carryover study that applies to
  // every analyte on the package (EP10 is sample-path-based, not
  // analyte-specific).
  if (!vcsCols.includes("analyte_id"))        sqlite.exec("ALTER TABLE veritacheck_verification_studies ADD COLUMN analyte_id INTEGER");
  if (!vcsCols.includes("scope"))             sqlite.exec("ALTER TABLE veritacheck_verification_studies ADD COLUMN scope TEXT NOT NULL DEFAULT 'analyte'");
  // 2026-07-24 manual-method attestation (Longstreth): a director can attest an
  // element was completed by a manual/offline method and passed, with a note and
  // an evidence URL pointer (no PHI), instead of running a computed study.
  if (!vcsCols.includes("manual_method"))       sqlite.exec("ALTER TABLE veritacheck_verification_studies ADD COLUMN manual_method INTEGER NOT NULL DEFAULT 0");
  if (!vcsCols.includes("manual_note"))         sqlite.exec("ALTER TABLE veritacheck_verification_studies ADD COLUMN manual_note TEXT");
  if (!vcsCols.includes("manual_evidence_url")) sqlite.exec("ALTER TABLE veritacheck_verification_studies ADD COLUMN manual_evidence_url TEXT");
  // 2026-07-24 per-analyte study slots: one slot per (element, analyte). Partial
  // unique index (analyte_id NOT NULL) so per-analyte seeding stays idempotent
  // and can't create duplicate slots, while leaving legacy/carryover NULL slots
  // untouched (SQLite treats NULLs as distinct in unique indexes).
  sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_vcs_verif_element_analyte ON veritacheck_verification_studies(verification_id, element, analyte_id) WHERE analyte_id IS NOT NULL");
} catch (e) { console.warn("veritacheck_verification_studies migration:", e); }

// ── 2026-06-09 Multi-analyte verification packages (Michael feedback) ──
//
// A Verification Package historically modeled one instrument + one
// analyte. Real labs onboard chemistry analyzers with 25+ analytes, so
// the per-analyte click-through was painful. This table is the
// container for N analytes per package; veritacheck_verification_studies
// gains analyte_id pointing here.
//
// Per-analyte lifecycle (draft / finalized) so the director can sign
// off on analyte A while analyte B is still in progress. Carryover
// scope='instrument' on the studies row means one EP10 study covers
// every analyte (the default for new packages; existing packages keep
// scope='analyte' so behavior does not change for surveyors who have
// already received a PDF).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritacheck_verification_analytes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    verification_id INTEGER NOT NULL,
    analyte_name TEXT NOT NULL,
    tea_value REAL,
    tea_units TEXT,
    tea_is_percentage INTEGER DEFAULT 1,
    mdls_json TEXT,
    amr_low REAL,
    amr_high REAL,
    amr_units TEXT,
    lifecycle_state TEXT NOT NULL DEFAULT 'draft',
    finalized_at TEXT,
    finalized_by_user_id INTEGER,
    finalized_signature TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (verification_id) REFERENCES veritacheck_verifications(id)
  )
`);
sqlite.exec("CREATE INDEX IF NOT EXISTS idx_vc_verification_analytes_verification ON veritacheck_verification_analytes(verification_id)");

// Migration block for veritacheck_verification_analytes (paired with
// the CREATE above per the NEW DB TABLE RULE). The columns below are
// all in the CREATE, so this block is a no-op today; it exists so
// future ALTERs land in the right place.
try {
  const vcaCols = (sqlite.prepare("PRAGMA table_info(veritacheck_verification_analytes)").all() as any[]).map((c: any) => c.name);
  if (!vcaCols.includes("analyte_name"))         sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN analyte_name TEXT");
  if (!vcaCols.includes("tea_value"))            sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN tea_value REAL");
  if (!vcaCols.includes("tea_units"))            sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN tea_units TEXT");
  if (!vcaCols.includes("tea_is_percentage"))    sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN tea_is_percentage INTEGER DEFAULT 1");
  if (!vcaCols.includes("mdls_json"))            sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN mdls_json TEXT");
  if (!vcaCols.includes("amr_low"))              sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN amr_low REAL");
  if (!vcaCols.includes("amr_high"))             sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN amr_high REAL");
  if (!vcaCols.includes("amr_units"))            sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN amr_units TEXT");
  if (!vcaCols.includes("lifecycle_state"))      sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN lifecycle_state TEXT NOT NULL DEFAULT 'draft'");
  if (!vcaCols.includes("finalized_at"))         sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN finalized_at TEXT");
  if (!vcaCols.includes("finalized_by_user_id")) sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN finalized_by_user_id INTEGER");
  if (!vcaCols.includes("finalized_signature"))  sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN finalized_signature TEXT");
  if (!vcaCols.includes("sort_order"))           sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0");
  // 2026-06-09 (overnight session 6/11): analyte amendment workflow.
  // Mirrors amends_study_id on studies (PR #693).
  if (!vcaCols.includes("amends_analyte_id"))    sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN amends_analyte_id INTEGER");
  // B4 (2026-11-27): the analyte's signature as a study's (server/verificationSignatures.ts signatureColumns).
  if (!vcaCols.includes("finalized_decision"))       sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN finalized_decision TEXT");
  if (!vcaCols.includes("signed_with"))              sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN signed_with TEXT");
  if (!vcaCols.includes("signed_with_provider"))     sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN signed_with_provider TEXT");
  if (!vcaCols.includes("finalized_capacity"))       sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN finalized_capacity TEXT");
  if (!vcaCols.includes("finalized_capacity_label")) sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN finalized_capacity_label TEXT");
  if (!vcaCols.includes("finalized_title"))          sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN finalized_title TEXT");
  if (!vcaCols.includes("finalized_delegation_id"))  sqlite.exec("ALTER TABLE veritacheck_verification_analytes ADD COLUMN finalized_delegation_id INTEGER");
} catch (e) { console.warn("veritacheck_verification_analytes migration:", e); }

// B4 (2026-11-27; server/verificationSignatures.ts). A verification package's plan, one row per version: the medical director or
// a designee signs it before testing, and a change after signing is a new version (the signed one stays). And each signature of
// the finished package, with what it covered (parts_json, covers_json) and the page 1 it was signed on (page_html); a newer one
// replaces it (replaces_signature_id) and nothing is overwritten.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritacheck_verification_plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    verification_id INTEGER NOT NULL,
    lab_id INTEGER,
    version INTEGER NOT NULL DEFAULT 1,
    rows_json TEXT NOT NULL DEFAULT '[]',
    written_by_user_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    signed_at TEXT,
    signed_by_user_id INTEGER,
    typed_signature TEXT,
    capacity TEXT,
    capacity_label TEXT,
    delegation_id INTEGER,
    signed_with TEXT,
    signed_with_provider TEXT,
    rows_hash TEXT,
    superseded_at TEXT,
    FOREIGN KEY (verification_id) REFERENCES veritacheck_verifications(id)
  )
`);
sqlite.exec("CREATE INDEX IF NOT EXISTS idx_vc_verification_plans_verification ON veritacheck_verification_plans(verification_id)");
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritacheck_verification_signatures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    verification_id INTEGER NOT NULL,
    lab_id INTEGER,
    signed_at TEXT NOT NULL,
    signed_by_user_id INTEGER NOT NULL,
    typed_signature TEXT NOT NULL,
    title TEXT,
    capacity TEXT NOT NULL,
    capacity_label TEXT NOT NULL,
    delegation_id INTEGER,
    decision TEXT NOT NULL,
    signed_with TEXT NOT NULL,
    signed_with_provider TEXT,
    fingerprint TEXT NOT NULL,
    parts_json TEXT NOT NULL DEFAULT '[]',
    covers_json TEXT NOT NULL DEFAULT '{}',
    page_html TEXT,
    replaces_signature_id INTEGER,
    ip_address TEXT,
    user_agent TEXT,
    FOREIGN KEY (verification_id) REFERENCES veritacheck_verifications(id)
  )
`);
sqlite.exec("CREATE INDEX IF NOT EXISTS idx_vc_verification_signatures_verification ON veritacheck_verification_signatures(verification_id)");
// Migration blocks paired with the two CREATEs (NEW DB TABLE RULE). Every column is in the CREATE, so these no-op today.
try {
  const vpCols = (sqlite.prepare("PRAGMA table_info(veritacheck_verification_plans)").all() as any[]).map((c: any) => c.name);
  for (const [name, decl] of [
    ["lab_id", "INTEGER"], ["version", "INTEGER NOT NULL DEFAULT 1"], ["rows_json", "TEXT NOT NULL DEFAULT '[]'"], ["written_by_user_id", "INTEGER"],
    ["updated_at", "TEXT"], ["signed_at", "TEXT"], ["signed_by_user_id", "INTEGER"], ["typed_signature", "TEXT"], ["capacity", "TEXT"],
    ["capacity_label", "TEXT"], ["delegation_id", "INTEGER"], ["signed_with", "TEXT"], ["signed_with_provider", "TEXT"], ["rows_hash", "TEXT"], ["superseded_at", "TEXT"],
  ]) if (!vpCols.includes(name)) sqlite.exec(`ALTER TABLE veritacheck_verification_plans ADD COLUMN ${name} ${decl}`);
  const vsCols = (sqlite.prepare("PRAGMA table_info(veritacheck_verification_signatures)").all() as any[]).map((c: any) => c.name);
  for (const [name, decl] of [
    ["lab_id", "INTEGER"], ["title", "TEXT"], ["delegation_id", "INTEGER"], ["signed_with_provider", "TEXT"], ["parts_json", "TEXT NOT NULL DEFAULT '[]'"],
    ["covers_json", "TEXT NOT NULL DEFAULT '{}'"], ["page_html", "TEXT"], ["replaces_signature_id", "INTEGER"], ["ip_address", "TEXT"], ["user_agent", "TEXT"],
  ]) if (!vsCols.includes(name)) sqlite.exec(`ALTER TABLE veritacheck_verification_signatures ADD COLUMN ${name} ${decl}`);
} catch (e) { console.warn("veritacheck verification plans/signatures migration:", e); }

// Idempotent backfill: every legacy verification gets a one-analyte
// degenerate-case row so the new renderer + endpoints can rely on
// veritacheck_verification_analytes always being non-empty. The
// analyte name comes from the first study's analyte field, or
// "Analyte not specified" if there are no studies.
//
// Per the "no cascading writes" boot-migration rule (lab_members
// 2026-05-24 incident): the loop only INSERTs new rows and SETs
// analyte_id on studies that currently have NULL. No reads from
// mutable state, no re-derive of already-set values.
try {
  const verifsNeedingAnalyte = sqlite.prepare(`
    SELECT v.id, v.user_id
    FROM veritacheck_verifications v
    WHERE NOT EXISTS (
      SELECT 1 FROM veritacheck_verification_analytes a WHERE a.verification_id = v.id
    )
  `).all() as any[];
  let inserted = 0;
  let linkedStudies = 0;
  const insertAnalyte = sqlite.prepare(
    "INSERT INTO veritacheck_verification_analytes (verification_id, analyte_name, sort_order) VALUES (?, ?, 0)"
  );
  const linkStudies = sqlite.prepare(
    "UPDATE veritacheck_verification_studies SET analyte_id = ? WHERE verification_id = ? AND analyte_id IS NULL"
  );
  for (const v of verifsNeedingAnalyte) {
    const firstStudyAnalyte = (sqlite.prepare(
      "SELECT analyte FROM veritacheck_verification_studies WHERE verification_id = ? AND analyte IS NOT NULL AND analyte <> '' ORDER BY id LIMIT 1"
    ).get(v.id) as any)?.analyte;
    const analyteName = firstStudyAnalyte || "Analyte not specified";
    const result = insertAnalyte.run(v.id, analyteName);
    inserted++;
    const linked = linkStudies.run(result.lastInsertRowid, v.id);
    linkedStudies += linked.changes;
  }
  if (inserted > 0 || linkedStudies > 0) {
    console.log(`[migration] veritacheck_verification_analytes: created ${inserted} degenerate analyte row(s); linked ${linkedStudies} study row(s)`);
  }
} catch (err: any) {
  console.warn("[migration] veritacheck_verification_analytes backfill:", err.message);
}

// ── VeritaBench: Productivity Months ────────────────────────────────────────────
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS productivity_months (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL,
    year INTEGER NOT NULL,
    month INTEGER NOT NULL,
    billable_tests INTEGER,
    productive_hours REAL,
    non_productive_hours REAL,
    overtime_hours REAL,
    total_ftes REAL,
    facility_type TEXT DEFAULT 'community',
    notes TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    UNIQUE(account_id, year, month)
  )
`);

// ALTER TABLE migration for productivity_months
{
  const pmCols = sqlite.prepare("PRAGMA table_info(productivity_months)").all() as { name: string }[];
  const pmColNames = pmCols.map((c) => c.name);
  if (pmCols.length > 0) {
    if (!pmColNames.includes("non_productive_hours")) {
      try { sqlite.exec("ALTER TABLE productivity_months ADD COLUMN non_productive_hours REAL"); } catch {}
    }
    if (!pmColNames.includes("overtime_hours")) {
      try { sqlite.exec("ALTER TABLE productivity_months ADD COLUMN overtime_hours REAL"); } catch {}
    }
    if (!pmColNames.includes("total_ftes")) {
      try { sqlite.exec("ALTER TABLE productivity_months ADD COLUMN total_ftes REAL"); } catch {}
    }
    if (!pmColNames.includes("facility_type")) {
      try { sqlite.exec("ALTER TABLE productivity_months ADD COLUMN facility_type TEXT DEFAULT 'community'"); } catch {}
    }
    if (!pmColNames.includes("notes")) {
      try { sqlite.exec("ALTER TABLE productivity_months ADD COLUMN notes TEXT"); } catch {}
    }
  }
}

// ── VeritaBench: Staffing Studies ───────────────────────────────────────────────
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS staffing_studies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    department TEXT DEFAULT 'Core Lab',
    start_date TEXT,
    status TEXT DEFAULT 'active',
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )
`);

// ALTER TABLE migration for staffing_studies
{
  const ssCols = sqlite.prepare("PRAGMA table_info(staffing_studies)").all() as { name: string }[];
  const ssColNames = ssCols.map((c) => c.name);
  if (ssCols.length > 0) {
    if (!ssColNames.includes("department")) {
      try { sqlite.exec("ALTER TABLE staffing_studies ADD COLUMN department TEXT DEFAULT 'Core Lab'"); } catch {}
    }
    if (!ssColNames.includes("start_date")) {
      try { sqlite.exec("ALTER TABLE staffing_studies ADD COLUMN start_date TEXT"); } catch {}
    }
    if (!ssColNames.includes("status")) {
      try { sqlite.exec("ALTER TABLE staffing_studies ADD COLUMN status TEXT DEFAULT 'active'"); } catch {}
    }
    // Wave D3 (2026-06-12): VeritaShift staffing defensibility. The hour-by-hour
    // workload analysis shows where capacity matches demand, but a surveyor
    // wants the laboratory director's determination that staffing is ADEQUATE
    // for the volume and complexity (42 CFR 493.1445(e)(5): the director must
    // ensure sufficient qualified personnel). These fields capture that signed
    // adequacy determination on top of the analysis.
    if (!ssColNames.includes("adequacy_determination")) {
      try { sqlite.exec("ALTER TABLE staffing_studies ADD COLUMN adequacy_determination TEXT"); } catch {}
    }
    if (!ssColNames.includes("adequacy_note")) {
      try { sqlite.exec("ALTER TABLE staffing_studies ADD COLUMN adequacy_note TEXT"); } catch {}
    }
    if (!ssColNames.includes("adequacy_attested_at")) {
      try { sqlite.exec("ALTER TABLE staffing_studies ADD COLUMN adequacy_attested_at TEXT"); } catch {}
    }
    if (!ssColNames.includes("adequacy_attested_by")) {
      try { sqlite.exec("ALTER TABLE staffing_studies ADD COLUMN adequacy_attested_by TEXT"); } catch {}
    }
    if (!ssColNames.includes("adequacy_attested_title")) {
      try { sqlite.exec("ALTER TABLE staffing_studies ADD COLUMN adequacy_attested_title TEXT"); } catch {}
    }
  }
}

// ── VeritaBench: Staffing Hourly Data ──────────────────────────────────────────
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS staffing_hourly_data (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    study_id INTEGER NOT NULL,
    week_number INTEGER NOT NULL,
    day_of_week INTEGER NOT NULL,
    hour_slot INTEGER NOT NULL,
    metric_type TEXT NOT NULL,
    value REAL DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    UNIQUE(study_id, week_number, day_of_week, hour_slot, metric_type),
    FOREIGN KEY (study_id) REFERENCES staffing_studies(id) ON DELETE CASCADE
  )
`);

// ALTER TABLE migration for staffing_hourly_data
{
  const shdCols = sqlite.prepare("PRAGMA table_info(staffing_hourly_data)").all() as { name: string }[];
  const shdColNames = shdCols.map((c) => c.name);
  if (shdCols.length > 0) {
    if (!shdColNames.includes("metric_type")) {
      try { sqlite.exec("ALTER TABLE staffing_hourly_data ADD COLUMN metric_type TEXT NOT NULL DEFAULT 'received'"); } catch {}
    }
    if (!shdColNames.includes("value")) {
      try { sqlite.exec("ALTER TABLE staffing_hourly_data ADD COLUMN value REAL DEFAULT 0"); } catch {}
    }
  }
}

// ── VeritaBench lab-scoping (operations leverage chain, Phase 1) ───────────────
// productivity_months and staffing_studies were account-scoped. To let a System
// owner hold isolated operations data per lab (and to tie a lab's productivity
// month to its staffing study), add lab_id and scope reads/writes on it.
//
// productivity_months carries a table-level UNIQUE(account_id, year, month) that
// would collide the instant one owner enters the same month for two labs. SQLite
// cannot drop a table-level constraint, so rebuild the table ONCE (guarded on the
// absence of lab_id) and replace the constraint with two PARTIAL unique indexes:
// legacy null-lab rows keep (account, year, month) uniqueness; lab-tagged rows are
// unique on (account, lab_id, year, month). No boot backfill (writes claim a
// legacy row lazily; see veritabench.ts upsert).
{
  const pmCols2 = sqlite.prepare("PRAGMA table_info(productivity_months)").all() as { name: string }[];
  if (pmCols2.length > 0 && !pmCols2.some((c) => c.name === "lab_id")) {
    try {
      sqlite.exec("BEGIN");
      sqlite.exec(`
        CREATE TABLE productivity_months_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id INTEGER NOT NULL,
          lab_id INTEGER,
          year INTEGER NOT NULL,
          month INTEGER NOT NULL,
          billable_tests INTEGER,
          productive_hours REAL,
          non_productive_hours REAL,
          overtime_hours REAL,
          total_ftes REAL,
          facility_type TEXT DEFAULT 'community',
          notes TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        )
      `);
      sqlite.exec(`
        INSERT INTO productivity_months_new
          (id, account_id, lab_id, year, month, billable_tests, productive_hours,
           non_productive_hours, overtime_hours, total_ftes, facility_type, notes,
           created_at, updated_at)
        SELECT id, account_id, NULL, year, month, billable_tests, productive_hours,
               non_productive_hours, overtime_hours, total_ftes, facility_type, notes,
               created_at, updated_at
        FROM productivity_months
      `);
      const oldN = (sqlite.prepare("SELECT COUNT(*) AS n FROM productivity_months").get() as { n: number }).n;
      const newN = (sqlite.prepare("SELECT COUNT(*) AS n FROM productivity_months_new").get() as { n: number }).n;
      if (oldN !== newN) throw new Error(`productivity_months rebuild row mismatch ${oldN} != ${newN}`);
      sqlite.exec("DROP TABLE productivity_months");
      sqlite.exec("ALTER TABLE productivity_months_new RENAME TO productivity_months");
      sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_productivity_months_legacy ON productivity_months(account_id, year, month) WHERE lab_id IS NULL");
      sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_productivity_months_lab ON productivity_months(account_id, lab_id, year, month) WHERE lab_id IS NOT NULL");
      sqlite.exec("COMMIT");
      console.log(`[migration] productivity_months rebuilt for lab-scoping (${newN} rows preserved)`);
    } catch (e: any) {
      try { sqlite.exec("ROLLBACK"); } catch {}
      console.error("[migration] productivity_months lab-scope rebuild failed:", e.message);
    }
  }
}
{
  const ssCols2 = sqlite.prepare("PRAGMA table_info(staffing_studies)").all() as { name: string }[];
  if (ssCols2.length > 0 && !ssCols2.some((c) => c.name === "lab_id")) {
    try { sqlite.exec("ALTER TABLE staffing_studies ADD COLUMN lab_id INTEGER"); } catch {}
  }
}
try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_productivity_months_lab ON productivity_months(lab_id, year, month)"); } catch {}
try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_staffing_studies_lab ON staffing_studies(lab_id)"); } catch {}

// ── VeritaPace: Productivity Forecasts (leverage chain, Phase 2) ────────────────
// One forecast row per lab: a productivity goal + a volume forecast drive the hour
// allowance and FTE budget (forecastFromGoal). staffing_model_fte is hand-entered in
// Phase 2 and will be computed from the staffing grid in Phase 3.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS productivity_forecasts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL,
    lab_id INTEGER,
    goal_ratio REAL,
    forecast_annual_volume INTEGER,
    hours_per_fte INTEGER DEFAULT 2080,
    staffing_model_fte REAL,
    notes TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )
`);
{
  const pfCols = sqlite.prepare("PRAGMA table_info(productivity_forecasts)").all() as { name: string }[];
  const have = pfCols.map((c) => c.name);
  if (pfCols.length > 0) {
    if (!have.includes("hours_per_fte")) { try { sqlite.exec("ALTER TABLE productivity_forecasts ADD COLUMN hours_per_fte INTEGER DEFAULT 2080"); } catch {} }
    if (!have.includes("staffing_model_fte")) { try { sqlite.exec("ALTER TABLE productivity_forecasts ADD COLUMN staffing_model_fte REAL"); } catch {} }
    if (!have.includes("notes")) { try { sqlite.exec("ALTER TABLE productivity_forecasts ADD COLUMN notes TEXT"); } catch {} }
  }
}
try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_productivity_forecasts_lab ON productivity_forecasts(account_id, lab_id)"); } catch {}

// ── VeritaShift: Staffing Grid lines (leverage chain, Phase 3) ──────────────────
// Lab-scoped shift grid (mirrors the LTSHealth Staff Management Tool "Staffing Grid"
// sheet). Each line: hours_per_shift x days_per_week = weekly hours; the sum /
// (hours_per_fte / 52) is the staffing-model FTE need fed into the forecast gap.
// over_under is a RETIRED column (removed from the UI/formula 2026-08-20); kept as an
// inert legacy field (DEFAULT 0, no longer read or written) to avoid a boot-time DROP.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS staffing_grid_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL,
    lab_id INTEGER,
    label TEXT,
    role TEXT,
    hours_per_shift REAL,
    days_per_week REAL,
    over_under REAL DEFAULT 0,
    sort_order INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )
`);
{
  const sglCols = sqlite.prepare("PRAGMA table_info(staffing_grid_lines)").all() as { name: string }[];
  const have = sglCols.map((c) => c.name);
  if (sglCols.length > 0) {
    if (!have.includes("role")) { try { sqlite.exec("ALTER TABLE staffing_grid_lines ADD COLUMN role TEXT"); } catch {} }
    if (!have.includes("over_under")) { try { sqlite.exec("ALTER TABLE staffing_grid_lines ADD COLUMN over_under REAL DEFAULT 0"); } catch {} }
    if (!have.includes("sort_order")) { try { sqlite.exec("ALTER TABLE staffing_grid_lines ADD COLUMN sort_order INTEGER DEFAULT 0"); } catch {} }
  }
}
try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_staffing_grid_lines_lab ON staffing_grid_lines(account_id, lab_id)"); } catch {}

// ── VeritaBench: Inventory Items ───────────────────────────────────────────────
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS inventory_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL,
    item_name TEXT NOT NULL,
    catalog_number TEXT,
    lot_number TEXT,
    department TEXT DEFAULT 'Core Lab',
    category TEXT DEFAULT 'Reagent',
    quantity_on_hand INTEGER DEFAULT 0,
    reorder_point INTEGER DEFAULT 5,
    unit TEXT DEFAULT 'each',
    expiration_date TEXT,
    vendor TEXT,
    storage_location TEXT,
    storage_temp TEXT,
    storage_temp_threshold TEXT,
    notes TEXT,
    status TEXT DEFAULT 'active',
    burn_rate REAL DEFAULT 0,
    order_unit TEXT DEFAULT 'each',
    usage_unit TEXT DEFAULT 'each',
    units_per_order_unit INTEGER DEFAULT 1,
    count_unit TEXT DEFAULT 'each',
    units_per_count_unit INTEGER DEFAULT 1,
    lead_time_days INTEGER DEFAULT 5,
    safety_stock_days INTEGER DEFAULT 3,
    desired_days_of_stock INTEGER DEFAULT 30,
    standing_order INTEGER DEFAULT 0,
    standing_order_review_date TEXT,
    unit_cost REAL DEFAULT 0,
    on_order_qty REAL DEFAULT 0,
    on_order_expected_date TEXT,
    on_order_placed_date TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    lab_id INTEGER REFERENCES labs(id)
  );
  CREATE INDEX IF NOT EXISTS idx_inventory_items_lab ON inventory_items(lab_id);
`);

// Lot-level inventory (Phase 1 of nested-lot tracking). A product (inventory_items
// row) has many lots, each with its own quantity + expiration. In Phase 2 the
// item's quantity_on_hand becomes SUM(lots.quantity) with oldest-first (FEFO)
// depletion; Phase 1 only establishes the table, a one-lot-per-item backfill, and
// exposes lots in reads. No mutation or behavior change yet, so nothing can drift.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS inventory_lots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL,
    lab_id INTEGER,
    account_id INTEGER,
    lot_number TEXT,
    expiration_date TEXT,
    quantity REAL DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )
`);
// ALTER TABLE migration for inventory_lots (NEW DB TABLE RULE: an older live copy
// gets any missing columns via the PRAGMA table_info pattern).
{
  const lotCols = sqlite.prepare("PRAGMA table_info(inventory_lots)").all() as { name: string }[];
  const lotColNames = lotCols.map((c) => c.name);
  if (lotCols.length > 0) {
    const need: Array<[string, string]> = [
      ["item_id", "INTEGER"],
      ["lab_id", "INTEGER"],
      ["account_id", "INTEGER"],
      ["lot_number", "TEXT"],
      ["expiration_date", "TEXT"],
      ["quantity", "REAL DEFAULT 0"],
      ["created_at", "TEXT"],
      ["updated_at", "TEXT"],
    ];
    for (const [col, type] of need) {
      if (!lotColNames.includes(col)) { try { sqlite.exec(`ALTER TABLE inventory_lots ADD COLUMN ${col} ${type}`); } catch {} }
    }
  }
}
try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_inv_lots_item ON inventory_lots(item_id)"); } catch {}
try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_inv_lots_lab_exp ON inventory_lots(lab_id, expiration_date)"); } catch {}
// 2026-10-14 (St. Charles REQ-067): when each lot was put in use and taken out of use. A separate log,
// not columns on inventory_lots, because a lot row is deleted once its quantity reaches zero
// (inventoryLots.reconcileLots) and the in-use history must outlive the stock. Keyed by item + lot number.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS inventory_lot_use (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    item_id INTEGER NOT NULL,
    lot_number TEXT,
    expiration_date TEXT,
    in_use_date TEXT NOT NULL,
    in_use_by_user_id INTEGER,
    in_use_by_name TEXT,
    out_of_use_date TEXT,
    out_of_use_by_user_id INTEGER,
    out_of_use_by_name TEXT,
    out_of_use_reason TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
{
  // NEW DB TABLE RULE: an older live copy gets any missing columns.
  const cols = (sqlite.prepare("PRAGMA table_info(inventory_lot_use)").all() as { name: string }[]).map((c) => c.name);
  const need: Array<[string, string]> = [
    ["lab_id", "INTEGER"], ["item_id", "INTEGER"], ["lot_number", "TEXT"], ["expiration_date", "TEXT"],
    ["in_use_date", "TEXT"], ["in_use_by_user_id", "INTEGER"], ["in_use_by_name", "TEXT"],
    ["out_of_use_date", "TEXT"], ["out_of_use_by_user_id", "INTEGER"], ["out_of_use_by_name", "TEXT"],
    ["out_of_use_reason", "TEXT"], ["created_at", "TEXT"], ["updated_at", "TEXT"],
  ];
  for (const [c, t] of need) if (!cols.includes(c)) { try { sqlite.exec(`ALTER TABLE inventory_lot_use ADD COLUMN ${c} ${t}`); } catch {} }
}
try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_inv_lot_use_item ON inventory_lot_use(item_id)"); } catch {}
try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_inv_lot_use_lab ON inventory_lot_use(lab_id, in_use_date)"); } catch {}
// One-shot backfill: seed one lot per item that has stock but no lot row yet,
// mirroring its current (lot_number, expiration_date, quantity_on_hand). Gated on
// NOT EXISTS so subsequent boots are no-ops (boot-migration-no-cascading-writes
// rule: it runs once and never re-derives from the mutable quantity afterwards).
try {
  const seeded = sqlite.prepare(`
    INSERT INTO inventory_lots (item_id, lab_id, account_id, lot_number, expiration_date, quantity, created_at, updated_at)
    SELECT ii.id, ii.lab_id, ii.account_id, ii.lot_number, ii.expiration_date, ii.quantity_on_hand, datetime('now'), datetime('now')
      FROM inventory_items ii
     WHERE COALESCE(ii.quantity_on_hand, 0) > 0
       AND NOT EXISTS (SELECT 1 FROM inventory_lots l WHERE l.item_id = ii.id)
  `).run();
  if (seeded.changes > 0) console.log(`[migration] inventory_lots backfill: seeded ${seeded.changes} lot(s)`);
} catch (err: any) { console.warn("[migration] inventory_lots backfill skipped:", err?.message); }

// Monthly inventory valuation history per location. Powers the Valuation Trends
// view: average value on hand per location per month, plus dollars written off
// to expiry (waste) in that month. Recorded history, not derived from a movement
// ledger. One row per (lab_id, year_month). year_month is "YYYY-MM".
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS inventory_monthly_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    year_month TEXT NOT NULL,
    avg_value_on_hand REAL DEFAULT 0,
    opening_value REAL DEFAULT 0,
    closing_value REAL DEFAULT 0,
    waste_value REAL DEFAULT 0,
    waste_note TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )
`);
try { sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_inv_snapshots_lab_month ON inventory_monthly_snapshots(lab_id, year_month)"); } catch {}

// ALTER TABLE migration for inventory_monthly_snapshots. New table, but the
// migration block is required so an older copy of the table on a live DB gets
// any missing columns (PRAGMA table_info pattern, matching inventory_items).
{
  const snapCols = sqlite.prepare("PRAGMA table_info(inventory_monthly_snapshots)").all() as { name: string }[];
  const snapColNames = snapCols.map((c) => c.name);
  if (snapCols.length > 0) {
    if (!snapColNames.includes("avg_value_on_hand")) {
      try { sqlite.exec("ALTER TABLE inventory_monthly_snapshots ADD COLUMN avg_value_on_hand REAL DEFAULT 0"); } catch {}
    }
    if (!snapColNames.includes("opening_value")) {
      try { sqlite.exec("ALTER TABLE inventory_monthly_snapshots ADD COLUMN opening_value REAL DEFAULT 0"); } catch {}
    }
    if (!snapColNames.includes("closing_value")) {
      try { sqlite.exec("ALTER TABLE inventory_monthly_snapshots ADD COLUMN closing_value REAL DEFAULT 0"); } catch {}
    }
    if (!snapColNames.includes("waste_value")) {
      try { sqlite.exec("ALTER TABLE inventory_monthly_snapshots ADD COLUMN waste_value REAL DEFAULT 0"); } catch {}
    }
    if (!snapColNames.includes("waste_note")) {
      try { sqlite.exec("ALTER TABLE inventory_monthly_snapshots ADD COLUMN waste_note TEXT"); } catch {}
    }
  }
}

// Itemized waste / write-off ledger. One row per disposal event: what, how much,
// the dollar value lost, the reason, the date, and who did it. The monthly
// snapshot's waste_value is the rollup of these. Audit-trailed so the waste
// number on the trend is defensible, not hand-entered.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS inventory_waste_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    item_id INTEGER,
    item_name TEXT,
    qty REAL DEFAULT 0,
    unit_cost REAL DEFAULT 0,
    waste_value REAL DEFAULT 0,
    reason_code TEXT,
    note TEXT,
    event_date TEXT,
    created_by INTEGER,
    created_at TEXT DEFAULT (datetime('now'))
  )
`);
try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_inv_waste_lab_date ON inventory_waste_events(lab_id, event_date)"); } catch {}

// Permanent receipt history: one row per receive event against an open PO.
// Records when the order was placed and when it was received so the facility
// can verify programmed lead times. actual_lead_time_days = received - placed
// (null when no placed date was on file); programmed_lead_time_days is the
// item's lead_time_days snapshot at receipt for an apples-to-apples comparison.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS inventory_receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER,
    item_id INTEGER NOT NULL,
    account_id INTEGER,
    item_name TEXT,
    vendor TEXT,
    qty_received REAL DEFAULT 0,
    usage_unit TEXT,
    order_placed_date TEXT,
    expected_date TEXT,
    received_date TEXT,
    programmed_lead_time_days INTEGER,
    actual_lead_time_days INTEGER,
    received_by INTEGER,
    document_url TEXT,
    document_label TEXT,
    received_lot_number TEXT,
    received_expiration_date TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )
`);
try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_inv_receipts_item ON inventory_receipts(item_id)"); } catch {}
// Optional free-text note on a receipt: partial shipment, damaged, out-of-temp, etc. (John, San Carlos demo).
try {
  const rcptCols = (sqlite.prepare("PRAGMA table_info(inventory_receipts)").all() as { name: string }[]).map((c) => c.name);
  if (!rcptCols.includes("note")) sqlite.exec("ALTER TABLE inventory_receipts ADD COLUMN note TEXT");
} catch {}
try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_inv_receipts_lab ON inventory_receipts(lab_id, received_date)"); } catch {}

// ALTER TABLE migration for inventory_receipts (NEW DB TABLE RULE: older live DB
// gets any missing columns via the PRAGMA table_info pattern).
{
  const rcCols = sqlite.prepare("PRAGMA table_info(inventory_receipts)").all() as { name: string }[];
  const rcColNames = rcCols.map((c) => c.name);
  if (rcCols.length > 0) {
    const need: Array<[string, string]> = [
      ["lab_id", "INTEGER"],
      ["account_id", "INTEGER"],
      ["item_name", "TEXT"],
      ["vendor", "TEXT"],
      ["qty_received", "REAL DEFAULT 0"],
      ["usage_unit", "TEXT"],
      ["order_placed_date", "TEXT"],
      ["expected_date", "TEXT"],
      ["received_date", "TEXT"],
      ["programmed_lead_time_days", "INTEGER"],
      ["actual_lead_time_days", "INTEGER"],
      ["received_by", "INTEGER"],
      // Document attachment on receiving (URL pointer only, no binary upload):
      // a link to the PO, packing slip, or invoice plus a short display label.
      ["document_url", "TEXT"],
      ["document_label", "TEXT"],
      // Lot + expiry of the stock that arrived in this receipt (multi-lot support).
      ["received_lot_number", "TEXT"],
      ["received_expiration_date", "TEXT"],
    ];
    for (const [col, type] of need) {
      if (!rcColNames.includes(col)) { try { sqlite.exec(`ALTER TABLE inventory_receipts ADD COLUMN ${col} ${type}`); } catch {} }
    }
  }
}

// ALTER TABLE migration for inventory_waste_events (required for new tables so
// an older copy on a live DB gets any missing columns; PRAGMA table_info pattern).
{
  const weCols = sqlite.prepare("PRAGMA table_info(inventory_waste_events)").all() as { name: string }[];
  const weColNames = weCols.map((c) => c.name);
  if (weCols.length > 0) {
    if (!weColNames.includes("item_id")) { try { sqlite.exec("ALTER TABLE inventory_waste_events ADD COLUMN item_id INTEGER"); } catch {} }
    if (!weColNames.includes("item_name")) { try { sqlite.exec("ALTER TABLE inventory_waste_events ADD COLUMN item_name TEXT"); } catch {} }
    if (!weColNames.includes("qty")) { try { sqlite.exec("ALTER TABLE inventory_waste_events ADD COLUMN qty REAL DEFAULT 0"); } catch {} }
    if (!weColNames.includes("unit_cost")) { try { sqlite.exec("ALTER TABLE inventory_waste_events ADD COLUMN unit_cost REAL DEFAULT 0"); } catch {} }
    if (!weColNames.includes("waste_value")) { try { sqlite.exec("ALTER TABLE inventory_waste_events ADD COLUMN waste_value REAL DEFAULT 0"); } catch {} }
    if (!weColNames.includes("reason_code")) { try { sqlite.exec("ALTER TABLE inventory_waste_events ADD COLUMN reason_code TEXT"); } catch {} }
    if (!weColNames.includes("note")) { try { sqlite.exec("ALTER TABLE inventory_waste_events ADD COLUMN note TEXT"); } catch {} }
    if (!weColNames.includes("event_date")) { try { sqlite.exec("ALTER TABLE inventory_waste_events ADD COLUMN event_date TEXT"); } catch {} }
    if (!weColNames.includes("created_by")) { try { sqlite.exec("ALTER TABLE inventory_waste_events ADD COLUMN created_by INTEGER"); } catch {} }
  }
}

// ALTER TABLE migration for inventory_items
{
  const iiCols = sqlite.prepare("PRAGMA table_info(inventory_items)").all() as { name: string }[];
  const iiColNames = iiCols.map((c) => c.name);
  if (iiCols.length > 0) {
    if (!iiColNames.includes("catalog_number")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN catalog_number TEXT"); } catch {}
    }
    // Bug 1 (2026-10-09): the hospital's own item number (materials management /
    // ERP item master), separate from the vendor catalog number.
    if (!iiColNames.includes("internal_item_number")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN internal_item_number TEXT"); } catch {}
    }
    if (!iiColNames.includes("lot_number")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN lot_number TEXT"); } catch {}
    }
    if (!iiColNames.includes("department")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN department TEXT DEFAULT 'Core Lab'"); } catch {}
    }
    if (!iiColNames.includes("category")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN category TEXT DEFAULT 'Reagent'"); } catch {}
    }
    if (!iiColNames.includes("quantity_on_hand")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN quantity_on_hand INTEGER DEFAULT 0"); } catch {}
    }
    if (!iiColNames.includes("reorder_point")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN reorder_point INTEGER DEFAULT 5"); } catch {}
    }
    if (!iiColNames.includes("unit")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN unit TEXT DEFAULT 'each'"); } catch {}
    }
    if (!iiColNames.includes("expiration_date")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN expiration_date TEXT"); } catch {}
    }
    if (!iiColNames.includes("vendor")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN vendor TEXT"); } catch {}
    }
    if (!iiColNames.includes("storage_location")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN storage_location TEXT"); } catch {}
    }
    if (!iiColNames.includes("notes")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN notes TEXT"); } catch {}
    }
    if (!iiColNames.includes("status")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN status TEXT DEFAULT 'active'"); } catch {}
    }
    if (!iiColNames.includes("burn_rate")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN burn_rate REAL DEFAULT 0"); } catch {}
    }
    if (!iiColNames.includes("order_unit")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN order_unit TEXT DEFAULT 'each'"); } catch {}
    }
    if (!iiColNames.includes("usage_unit")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN usage_unit TEXT DEFAULT 'each'"); } catch {}
    }
    if (!iiColNames.includes("units_per_order_unit")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN units_per_order_unit INTEGER DEFAULT 1"); } catch {}
    }
    if (!iiColNames.includes("lead_time_days")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN lead_time_days INTEGER DEFAULT 5"); } catch {}
    }
    if (!iiColNames.includes("safety_stock_days")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN safety_stock_days INTEGER DEFAULT 3"); } catch {}
    }
    if (!iiColNames.includes("desired_days_of_stock")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN desired_days_of_stock INTEGER DEFAULT 30"); } catch {}
    }
    if (!iiColNames.includes("standing_order")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN standing_order INTEGER DEFAULT 0"); } catch {}
    }
    if (!iiColNames.includes("standing_order_review_date")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN standing_order_review_date TEXT"); } catch {}
    }
    if (!iiColNames.includes("unit_cost")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN unit_cost REAL DEFAULT 0"); } catch {}
    }
    // On-order / in-transit tracking. on_order_qty is the quantity (in usage
    // units) already on a purchase order but not yet received; expected_date is
    // the promised arrival. Inventory position (on_hand + on_order) drives the
    // reorder decision so an item already on a truck stops flagging Reorder Now.
    if (!iiColNames.includes("on_order_qty")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN on_order_qty REAL DEFAULT 0"); } catch {}
    }
    if (!iiColNames.includes("on_order_expected_date")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN on_order_expected_date TEXT"); } catch {}
    }
    // Order-placed date for the current open PO. With expected_date it lets the
    // lab see when an order was placed and when to expect it; on receipt the pair
    // (placed, received) is logged to inventory_receipts to verify lead times.
    if (!iiColNames.includes("on_order_placed_date")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN on_order_placed_date TEXT"); } catch {}
    }
    // parking-lot #29 Phase 0: barcode_value for scan flow. Nullable so
    // existing rows do not break; uniqueness enforced per-account via
    // idx_inventory_barcode below.
    if (!iiColNames.includes("barcode_value")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN barcode_value TEXT"); } catch {}
    }
    // 2026-06-09 count_unit + units_per_count_unit. Decouples "what you
    // physically count" from "what you buy" (order_unit) and "what you
    // consume per test" (usage_unit). For most labs all three are the
    // same ("each"). For reagent-kit shops, the lab can count by box
    // while internal storage stays in usage_unit so burn_rate /
    // days_left math doesn't change semantics. Stored qty stays in
    // usage_unit; the kiosk multiplies entered count * units_per_count_unit
    // before write. Defaults preserve current "count by each" behavior.
    if (!iiColNames.includes("count_unit")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN count_unit TEXT DEFAULT 'each'"); } catch {}
    }
    if (!iiColNames.includes("units_per_count_unit")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN units_per_count_unit INTEGER DEFAULT 1"); } catch {}
    }
    // Sage Intacct hand-off (optional): the customer's Intacct Item ID, only
    // used when they carry inventory items in Intacct. Null = account-based
    // line in the Intacct CSV export (uses the mapped GL account + item name).
    if (!iiColNames.includes("intacct_item_id")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN intacct_item_id TEXT"); } catch {}
    }
    // Storage temperature requirement (Pfizer demo item 2): the controlled
    // storage class for the item (room / refrigerated / frozen / deep_frozen)
    // plus a free-text threshold used only for deep_frozen (e.g. "-70 C").
    if (!iiColNames.includes("storage_temp")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN storage_temp TEXT"); } catch {}
    }
    if (!iiColNames.includes("storage_temp_threshold")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN storage_temp_threshold TEXT"); } catch {}
    }
    // B18: a typed minimum and maximum (whole usage units) for the item at its location. Both empty (NULL) = the
    // calculated par, exactly as before; both set = they drive the reorder signal (shared/stockLevels.ts).
    if (!iiColNames.includes("min_level")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN min_level INTEGER"); } catch {}
    }
    if (!iiColNames.includes("max_level")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN max_level INTEGER"); } catch {}
    }
    // B18: the manufacturer's GTIN (14 digits, check digit verified; shared/gs1.ts), so a scan of the box's GS1 barcode
    // finds the item. Nullable; one item per GTIN within a location (checked where it is set).
    if (!iiColNames.includes("gtin")) {
      try { sqlite.exec("ALTER TABLE inventory_items ADD COLUMN gtin TEXT"); } catch {}
    }
  }
}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_inventory_items_lab_gtin ON inventory_items(lab_id, gtin)`); } catch {}

try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_inventory_items_account ON inventory_items(account_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_inventory_items_expiration ON inventory_items(account_id, expiration_date)`); } catch {}
// parking-lot #29 Phase 0: barcode_value lookup index. NOT UNIQUE here
// because legacy rows without a barcode share NULL; the application layer
// rejects duplicate barcode inserts via a per-account uniqueness check.
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_inventory_barcode ON inventory_items(account_id, barcode_value)`); } catch {}

// intacct_export_config — per-location (lab) Sage Intacct CSV export mapping.
// One row per lab_id. config_json holds the whole tenant-specific config so a
// template-version change (new header, extra dimension) is a config edit, not a
// code change: { transaction_definition, gl_account, date_format,
// dimensions: {location_id, department_id, ...},
// template_columns: [{ header, source, placement }] }.
// Absent row = the lab has not configured the Intacct export (button shows the
// "set up" empty state). Lab-scoped to match stock_vendors / inventory_items.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS intacct_export_config (
    lab_id INTEGER PRIMARY KEY,
    config_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (lab_id) REFERENCES labs(id)
  );
`);
// Migration block per NEW DB TABLE RULE: idempotent ALTER guards for any column
// missing from an older boot.
{
  const cols = (sqlite.prepare("PRAGMA table_info(intacct_export_config)").all() as { name: string }[]).map((c) => c.name);
  if (cols.length > 0) {
    if (!cols.includes("config_json")) { try { sqlite.exec("ALTER TABLE intacct_export_config ADD COLUMN config_json TEXT NOT NULL DEFAULT '{}'"); } catch {} }
    if (!cols.includes("updated_at")) { try { sqlite.exec("ALTER TABLE intacct_export_config ADD COLUMN updated_at TEXT"); } catch {} }
  }
}

// inventory_consumption_events — append-only ledger of stock DEPLETIONS (the
// Keystone Layer-2 usage ledger). One row per depletion: write-offs, finalized
// outbound transfers (transfer_out, source side), and downward cycle-count
// adjustments (adjust_down). Receive / transfer-in are replenishment and are
// NOT logged here. Makes per-location burn / turns / days-on-hand learnable from
// ACTUAL draw-down instead of entered estimates.
//   INVARIANT: this table NEVER drives inventory_items.quantity_on_hand —
//   on_hand stays the single source of truth; events are a side-effect record.
//   HIPAA-free: qty + cost snapshot + reason + timestamps only (no patient /
//   order / test identifiers). unit_cost_at_event snapshots cost at event time
//   so historical consumption value is stable if unit_cost later changes.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS inventory_consumption_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    account_id INTEGER,
    qty REAL NOT NULL,
    unit_cost_at_event REAL,
    reason TEXT NOT NULL,
    source_event_ref TEXT,
    occurred_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_consumption_lab_time ON inventory_consumption_events(lab_id, occurred_at)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_consumption_item_time ON inventory_consumption_events(item_id, occurred_at)`); } catch {}
// Migration block per NEW DB TABLE RULE: idempotent ALTER guards.
{
  const cols = (sqlite.prepare("PRAGMA table_info(inventory_consumption_events)").all() as { name: string }[]).map((c) => c.name);
  if (cols.length > 0) {
    const required: Array<[string, string]> = [
      ["item_id", "INTEGER"], ["lab_id", "INTEGER"], ["account_id", "INTEGER"],
      ["qty", "REAL"], ["unit_cost_at_event", "REAL"], ["reason", "TEXT"],
      ["source_event_ref", "TEXT"], ["occurred_at", "TEXT"], ["created_at", "TEXT"],
    ];
    for (const [c, t] of required) {
      if (!cols.includes(c)) { try { sqlite.exec(`ALTER TABLE inventory_consumption_events ADD COLUMN ${c} ${t}`); } catch {} }
    }
  }
}

// inventory_count_events — append-only history of PHYSICAL COUNTS. One row every
// time an item's on-hand is SET by a human counting it (kiosk count-workflow or
// staff-portal adjust). Unlike inventory_consumption_events (depletions only,
// positive qty), a count records the ABSOLUTE counted quantity plus the prior
// value and delta, up OR down. This is what a "prior counts and dates" report
// and a physical-recount-reconciled true burn rate read from.
//   INVARIANT (same as the consumption ledger): NEVER drives
//   inventory_items.quantity_on_hand; on_hand stays the single source of truth.
//   HIPAA-free: quantities + who + timestamps only. counted_by is initials or a
//   staff name label, never a patient/order/test identifier.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS inventory_count_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    account_id INTEGER,
    counted_qty REAL NOT NULL,
    previous_qty REAL,
    delta REAL,
    counted_by TEXT,
    source TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_count_lab_time ON inventory_count_events(lab_id, occurred_at)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_count_item_time ON inventory_count_events(item_id, occurred_at)`); } catch {}
// Migration block per NEW DB TABLE RULE: idempotent ALTER guards.
{
  const cols = (sqlite.prepare("PRAGMA table_info(inventory_count_events)").all() as { name: string }[]).map((c) => c.name);
  if (cols.length > 0) {
    const required: Array<[string, string]> = [
      ["item_id", "INTEGER"], ["lab_id", "INTEGER"], ["account_id", "INTEGER"],
      ["counted_qty", "REAL"], ["previous_qty", "REAL"], ["delta", "REAL"],
      ["counted_by", "TEXT"], ["source", "TEXT"], ["occurred_at", "TEXT"], ["created_at", "TEXT"],
    ];
    for (const [c, t] of required) {
      if (!cols.includes(c)) { try { sqlite.exec(`ALTER TABLE inventory_count_events ADD COLUMN ${c} ${t}`); } catch {} }
    }
  }
}

// inventory_transfers — ledger of stock moved between two labs (locations)
// in the same enterprise. One row per completed transfer. qty_usage_units
// is the canonical amount moved (usage_units); display_qty/display_unit
// record what the user actually typed (e.g. 4 boxes) for the slip and
// audit readability. status defaults 'completed' for the one-step MVP; a
// later phase adds 'pending'/'in_transit' for request-then-receive. Both
// from_item_id and to_item_id are nullable because the destination row may
// be auto-created during the transfer and a source row could later be
// archived; the catalog_number/item_name copy keeps the ledger readable
// regardless.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS inventory_transfers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_user_id INTEGER NOT NULL,
    from_lab_id INTEGER NOT NULL,
    to_lab_id INTEGER NOT NULL,
    from_item_id INTEGER,
    to_item_id INTEGER,
    catalog_number TEXT,
    item_name TEXT NOT NULL,
    qty_usage_units INTEGER NOT NULL,
    display_qty INTEGER,
    display_unit TEXT,
    status TEXT NOT NULL DEFAULT 'completed',
    initiated_by_user_id INTEGER NOT NULL,
    initiated_by_name TEXT,
    notes TEXT,
    batch_id TEXT,
    accepted_by_user_id INTEGER,
    accepted_by_name TEXT,
    accepted_at TEXT,
    decision_notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
// ALTER TABLE migration for inventory_transfers (PRAGMA table_info pattern,
// per the NEW DB TABLE RULE: ship the table with its own additive migration
// so a pre-existing table on the live volume gains any later column).
{
  const itCols = sqlite.prepare("PRAGMA table_info(inventory_transfers)").all() as { name: string }[];
  const itColNames = itCols.map((c) => c.name);
  if (itCols.length > 0) {
    const ensureIt = (col: string, sql: string) => {
      if (!itColNames.includes(col)) { try { sqlite.exec(sql); itColNames.push(col); } catch {} }
    };
    ensureIt("from_item_id", "ALTER TABLE inventory_transfers ADD COLUMN from_item_id INTEGER");
    ensureIt("to_item_id", "ALTER TABLE inventory_transfers ADD COLUMN to_item_id INTEGER");
    ensureIt("catalog_number", "ALTER TABLE inventory_transfers ADD COLUMN catalog_number TEXT");
    ensureIt("display_qty", "ALTER TABLE inventory_transfers ADD COLUMN display_qty INTEGER");
    ensureIt("display_unit", "ALTER TABLE inventory_transfers ADD COLUMN display_unit TEXT");
    ensureIt("status", "ALTER TABLE inventory_transfers ADD COLUMN status TEXT NOT NULL DEFAULT 'completed'");
    ensureIt("initiated_by_name", "ALTER TABLE inventory_transfers ADD COLUMN initiated_by_name TEXT");
    ensureIt("notes", "ALTER TABLE inventory_transfers ADD COLUMN notes TEXT");
    // Two-phase ship->accept lifecycle (John, San Carlos 2026-06-23). A transfer
    // is sent as 'pending' (stock leaves the source, in transit) and the
    // destination Accepts (stock lands) or Rejects (stock returns to source).
    // batch_id groups a multi-item shipment so it is accepted/rejected as a
    // unit. Legacy rows keep status 'completed' and are unaffected.
    ensureIt("batch_id", "ALTER TABLE inventory_transfers ADD COLUMN batch_id TEXT");
    ensureIt("accepted_by_user_id", "ALTER TABLE inventory_transfers ADD COLUMN accepted_by_user_id INTEGER");
    ensureIt("accepted_by_name", "ALTER TABLE inventory_transfers ADD COLUMN accepted_by_name TEXT");
    ensureIt("accepted_at", "ALTER TABLE inventory_transfers ADD COLUMN accepted_at TEXT");
    ensureIt("decision_notes", "ALTER TABLE inventory_transfers ADD COLUMN decision_notes TEXT");
  }
}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_inv_transfers_batch ON inventory_transfers(batch_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_inv_transfers_from ON inventory_transfers(from_lab_id, created_at DESC)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_inv_transfers_to ON inventory_transfers(to_lab_id, created_at DESC)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_inv_transfers_owner ON inventory_transfers(owner_user_id, created_at DESC)`); } catch {}

// VeritaCheck Coverage (2026-07-06): per-analyte-x-instrument linearity exemption
// flags. A method calibrated with 3+ levels spanning the AMR verifies linearity
// through the calibration itself, and an analyzer that cannot be operator-
// calibrated (e.g. the GEM Premier 5000 blood-gas analyzer) has no linearity to
// verify; either case drops Cal Ver / Linearity from the required set in the
// 2026-10-07 (parking lot #77 part B): per-test "calibration verification not
// applicable" on veritamap_tests, with a required reason and who/when, for
// tests that carry no instrument-level exemption flag (qualitative methods,
// devices with no user calibration). Read by the map page, the labwide page,
// the Excel export and the VeritaCheck coverage engine.
{
  const vtCols = (sqlite.prepare("PRAGMA table_info(veritamap_tests)").all() as { name: string }[]).map((c) => c.name);
  if (vtCols.length > 0) {
    const ensureVt = (col: string, sql: string) => {
      if (!vtCols.includes(col)) { try { sqlite.exec(sql); vtCols.push(col); } catch {} }
    };
    ensureVt("cal_ver_na", "ALTER TABLE veritamap_tests ADD COLUMN cal_ver_na INTEGER NOT NULL DEFAULT 0");
    // Parking lot #93 (Michael Q86 = 1): the test's SOP links to a VeritaDC policy (server/veritamapSopLink.ts).
    ensureVt("sop_document_id", "ALTER TABLE veritamap_tests ADD COLUMN sop_document_id INTEGER");
    ensureVt("cal_ver_na_reason", "ALTER TABLE veritamap_tests ADD COLUMN cal_ver_na_reason TEXT");
    ensureVt("cal_ver_na_set_by", "ALTER TABLE veritamap_tests ADD COLUMN cal_ver_na_set_by INTEGER");
    ensureVt("cal_ver_na_set_at", "ALTER TABLE veritamap_tests ADD COLUMN cal_ver_na_set_at TEXT");
    // BUG-015 (2026-10-10, Michael Q65): per-test "correlation / method comparison not applicable", same shape as
    // cal_ver_na. For tests that share only a generic CMS analyte name (ANTIMICROBIAL across panels that cover
    // different organism groups; a fern test under Body Fluid Microscopic Elements). Read by labWideCorrelation.
    ensureVt("method_comp_na", "ALTER TABLE veritamap_tests ADD COLUMN method_comp_na INTEGER NOT NULL DEFAULT 0");
    ensureVt("method_comp_na_reason", "ALTER TABLE veritamap_tests ADD COLUMN method_comp_na_reason TEXT");
    ensureVt("method_comp_na_set_by", "ALTER TABLE veritamap_tests ADD COLUMN method_comp_na_set_by INTEGER");
    ensureVt("method_comp_na_set_at", "ALTER TABLE veritamap_tests ADD COLUMN method_comp_na_set_at TEXT");
  }
}

// Coverage view. PRAGMA table_info + guarded ALTER per the NEW DB TABLE RULE.
{
  const vitCols = (sqlite.prepare("PRAGMA table_info(veritamap_instrument_tests)").all() as { name: string }[]).map((c) => c.name);
  if (vitCols.length > 0) {
    const ensureVit = (col: string, sql: string) => {
      if (!vitCols.includes(col)) { try { sqlite.exec(sql); vitCols.push(col); } catch {} }
    };
    ensureVit("linearity_exempt_multical", "ALTER TABLE veritamap_instrument_tests ADD COLUMN linearity_exempt_multical INTEGER NOT NULL DEFAULT 0");
    ensureVit("linearity_exempt_noncal", "ALTER TABLE veritamap_instrument_tests ADD COLUMN linearity_exempt_noncal INTEGER NOT NULL DEFAULT 0");
    // 2026-07-08: two more Cal Ver / Linearity exemption paths on the Coverage
    // table. "Waived (not required)" for CLIA-waived / qualitative analytes that
    // have no linearity to verify (ID NOW, blood culture, BD MAX, blood bank),
    // and a free-text "Other" reason so any non-standard exemption is documented
    // for a surveyor. Any of the four exemptions drops the combo from required.
    ensureVit("linearity_exempt_waived", "ALTER TABLE veritamap_instrument_tests ADD COLUMN linearity_exempt_waived INTEGER NOT NULL DEFAULT 0");
    ensureVit("linearity_exempt_other", "ALTER TABLE veritamap_instrument_tests ADD COLUMN linearity_exempt_other TEXT");
    // 2026-09-25: IFU (instructions for use / package insert) link per analyte on
    // an instrument. Lab-enterable exact assay-IFU URL; when blank the UI derives
    // a manufacturer eIFU-portal link from the instrument name (shared/ifu.ts).
    ensureVit("ifu_url", "ALTER TABLE veritamap_instrument_tests ADD COLUMN ifu_url TEXT");
    // 2026-11-11 (Michael, Q281 = 1, the compliance digest's "New tests added"): when this test became active on this
    // instrument. Set by every path that adds or switches on a test (server/veritamapActiveSince.ts); cleared when it is
    // switched off; carried over when a save rewrites a row that was already active. Rows that exist when this ships
    // stay NULL, so they never read as new: nobody knows when they were added.
    ensureVit("active_since", "ALTER TABLE veritamap_instrument_tests ADD COLUMN active_since TEXT");
  }
}

// VeritaStock vendor management (2026-06-07): the lab's vendor directory.
// One row per (lab, vendor) — each lab has its own account numbers,
// PO numbers, sales reps, and contracted ordering pattern, so the table
// is lab-scoped from the start (not user-scoped). The lab manager sees
// this in the new VeritaStock Vendors page; the Order PDF generator
// auto-fills its cover page from these rows when a vendor record exists.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS stock_vendors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    account_number TEXT,
    po_number TEXT,
    ordering_pattern TEXT,
    ordering_email TEXT,
    ordering_phone TEXT,
    ordering_fax TEXT,
    ordering_portal_url TEXT,
    order_tracking_url TEXT,
    notes TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (lab_id) REFERENCES labs(id),
    UNIQUE (lab_id, name)
  );
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_stock_vendors_lab ON stock_vendors(lab_id)`); } catch {}

// Migration block per NEW DB TABLE RULE (Section 8). Adds any column
// that may be missing from an older boot. Idempotent.
{
  const cols = (sqlite.prepare("PRAGMA table_info(stock_vendors)").all() as { name: string }[]).map((c) => c.name);
  if (cols.length > 0) {
    const required: Array<[string, string]> = [
      ["account_number", "TEXT"],
      ["po_number", "TEXT"],
      ["ordering_pattern", "TEXT"],
      ["ordering_email", "TEXT"],
      ["ordering_phone", "TEXT"],
      ["ordering_fax", "TEXT"],
      ["ordering_portal_url", "TEXT"],
      ["order_tracking_url", "TEXT"],
      ["notes", "TEXT"],
      ["status", "TEXT NOT NULL DEFAULT 'active'"],
      // Sage Intacct hand-off: the customer's EXACT Intacct Vendor ID (case-
      // sensitive), distinct from VeritaStock's own account_number label. Used
      // only by the "Export for Sage Intacct" CSV; null until the customer sets it.
      ["intacct_vendor_id", "TEXT"],
    ];
    for (const [c, t] of required) {
      if (!cols.includes(c)) {
        try { sqlite.exec(`ALTER TABLE stock_vendors ADD COLUMN ${c} ${t}`); } catch {}
      }
    }
  }
}

// VeritaStock vendor contacts (2026-06-07): one vendor typically has
// multiple contact paths (sales rep + customer service + tech support +
// dedicated orders inbox), as documented in the San Carlos directory
// (e.g. Werfen has 3 distinct contact tracks). Modeled as a child of
// stock_vendors so the lab manager can capture all of them without
// flattening the relationship.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS stock_vendor_contacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    vendor_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    contact_name TEXT NOT NULL,
    contact_role TEXT,
    title TEXT,
    phone TEXT,
    mobile TEXT,
    email TEXT,
    region TEXT,
    notes TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (vendor_id) REFERENCES stock_vendors(id),
    FOREIGN KEY (lab_id) REFERENCES labs(id)
  );
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_stock_vendor_contacts_vendor ON stock_vendor_contacts(vendor_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_stock_vendor_contacts_lab ON stock_vendor_contacts(lab_id)`); } catch {}

{
  const cols = (sqlite.prepare("PRAGMA table_info(stock_vendor_contacts)").all() as { name: string }[]).map((c) => c.name);
  if (cols.length > 0) {
    const required: Array<[string, string]> = [
      ["contact_role", "TEXT"],
      ["title", "TEXT"],
      ["phone", "TEXT"],
      ["mobile", "TEXT"],
      ["email", "TEXT"],
      ["region", "TEXT"],
      ["notes", "TEXT"],
      ["sort_order", "INTEGER NOT NULL DEFAULT 0"],
    ];
    for (const [c, t] of required) {
      if (!cols.includes(c)) {
        try { sqlite.exec(`ALTER TABLE stock_vendor_contacts ADD COLUMN ${c} ${t}`); } catch {}
      }
    }
  }
}

// VeritaStock recall tracker (2026-10-08). One stock_recalls row per vendor
// recall / product notification / device correction, lab-scoped. Lot numbers
// are a JSON array (matched against inventory_lots + inventory_items across the
// user's locations at read time, never cached). Closeout checklist fields live
// on the row; server/stockRecallLogic.ts decides when it may close.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS stock_recalls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    notice_type TEXT NOT NULL DEFAULT 'recall',
    notice_date TEXT,
    vendor TEXT NOT NULL,
    product TEXT NOT NULL,
    recall_number TEXT,
    lot_numbers_json TEXT NOT NULL DEFAULT '[]',
    details TEXT,
    assigned_user_id INTEGER,
    opened_on TEXT NOT NULL,
    due_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    affected_summary TEXT,
    corrective_action TEXT,
    vendor_response_sent_on TEXT,
    vendor_response_not_required INTEGER NOT NULL DEFAULT 0,
    intake_notified_at TEXT,
    closeout_notified_at TEXT,
    signoff_user_id INTEGER,
    signoff_name TEXT,
    signoff_at TEXT,
    closed_at TEXT,
    created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (lab_id) REFERENCES labs(id)
  );
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_stock_recalls_lab ON stock_recalls(lab_id, status)`); } catch {}
{
  const cols = (sqlite.prepare("PRAGMA table_info(stock_recalls)").all() as { name: string }[]).map((c) => c.name);
  if (cols.length > 0) {
    const required: Array<[string, string]> = [
      ["notice_type", "TEXT NOT NULL DEFAULT 'recall'"],
      ["notice_date", "TEXT"],
      ["recall_number", "TEXT"],
      ["lot_numbers_json", "TEXT NOT NULL DEFAULT '[]'"],
      ["details", "TEXT"],
      ["assigned_user_id", "INTEGER"],
      ["status", "TEXT NOT NULL DEFAULT 'open'"],
      ["affected_summary", "TEXT"],
      ["corrective_action", "TEXT"],
      ["vendor_response_sent_on", "TEXT"],
      ["vendor_response_not_required", "INTEGER NOT NULL DEFAULT 0"],
      ["intake_notified_at", "TEXT"],
      ["closeout_notified_at", "TEXT"],
      ["signoff_user_id", "INTEGER"],
      ["signoff_name", "TEXT"],
      ["signoff_at", "TEXT"],
      ["closed_at", "TEXT"],
      ["created_by", "INTEGER"],
    ];
    for (const [c, t] of required) {
      if (!cols.includes(c)) {
        try { sqlite.exec(`ALTER TABLE stock_recalls ADD COLUMN ${c} ${t}`); } catch {}
      }
    }
  }
}

// Files on a recall case: the vendor's notice and the vendor paperwork sent
// back. Stored as BLOBs like lab_certificate_documents (no PHI: vendor notices).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS stock_recall_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recall_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'notice',
    original_filename TEXT NOT NULL,
    mime_type TEXT,
    file_size INTEGER,
    file_data BLOB,
    uploaded_by INTEGER,
    uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (recall_id) REFERENCES stock_recalls(id)
  );
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_stock_recall_documents_recall ON stock_recall_documents(recall_id)`); } catch {}
{
  const cols = (sqlite.prepare("PRAGMA table_info(stock_recall_documents)").all() as { name: string }[]).map((c) => c.name);
  if (cols.length > 0) {
    const required: Array<[string, string]> = [
      ["kind", "TEXT NOT NULL DEFAULT 'notice'"],
      ["mime_type", "TEXT"],
      ["file_size", "INTEGER"],
      ["file_data", "BLOB"],
      ["uploaded_by", "INTEGER"],
    ];
    for (const [c, t] of required) {
      if (!cols.includes(c)) {
        try { sqlite.exec(`ALTER TABLE stock_recall_documents ADD COLUMN ${c} ${t}`); } catch {}
      }
    }
  }
}

// Who gets told about recalls, set up per lab (each customer names its own
// people; nothing role-specific is built in).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS stock_recall_recipients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    name TEXT,
    email TEXT NOT NULL,
    role TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (lab_id) REFERENCES labs(id)
  );
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_stock_recall_recipients_lab ON stock_recall_recipients(lab_id)`); } catch {}
{
  const cols = (sqlite.prepare("PRAGMA table_info(stock_recall_recipients)").all() as { name: string }[]).map((c) => c.name);
  if (cols.length > 0) {
    const required: Array<[string, string]> = [
      ["name", "TEXT"],
      ["role", "TEXT"],
      ["active", "INTEGER NOT NULL DEFAULT 1"],
    ];
    for (const [c, t] of required) {
      if (!cols.includes(c)) {
        try { sqlite.exec(`ALTER TABLE stock_recall_recipients ADD COLUMN ${c} ${t}`); } catch {}
      }
    }
  }
}

// Case history: every edit, file, email, stock removal and sign-off, in order.
// Overdue reminders log here too (action = 'overdue_reminder') for the cadence.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS stock_recall_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recall_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    user_id INTEGER,
    action TEXT NOT NULL,
    detail TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (recall_id) REFERENCES stock_recalls(id)
  );
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_stock_recall_events_recall ON stock_recall_events(recall_id)`); } catch {}
{
  const cols = (sqlite.prepare("PRAGMA table_info(stock_recall_events)").all() as { name: string }[]).map((c) => c.name);
  if (cols.length > 0) {
    const required: Array<[string, string]> = [
      ["user_id", "INTEGER"],
      ["detail", "TEXT"],
    ];
    for (const [c, t] of required) {
      if (!cols.includes(c)) {
        try { sqlite.exec(`ALTER TABLE stock_recall_events ADD COLUMN ${c} ${t}`); } catch {}
      }
    }
  }
}

// VeritaStock tissue sub-module (Heywood, parking lot #105, REQ-106; Michael Q152 = 1: NO PHI). One row per graft, keyed on
// the supplier's distinct identification code. inventory_lots holds quantities and is deleted at zero, so a graft can't live
// there. There is no recipient column on any of these tables, on purpose: the patient link stays in the hospital's chart.
//   tissue_catalog      the lab's own list of tissue types and suppliers. vendor_id is a stock_vendors row.
//   tissue_units        one per graft. tissue_type and supplier_name are what was on the record the day it was received.
//   tissue_unit_events  append-only history: who, when and the yes/no checks of every step.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS tissue_catalog (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    tissue_type TEXT NOT NULL,
    vendor_id INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (lab_id) REFERENCES labs(id),
    UNIQUE (lab_id, tissue_type COLLATE NOCASE, vendor_id)
  );
  CREATE TABLE IF NOT EXISTS tissue_units (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    catalog_id INTEGER NOT NULL,
    vendor_id INTEGER NOT NULL,
    tissue_type TEXT NOT NULL,
    supplier_name TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_id_key TEXT NOT NULL,
    quantity_or_size TEXT,
    expiration_date TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'received_mm',
    received_mm_date TEXT,
    received_mm_time TEXT,
    received_mm_by TEXT,
    received_bb_date TEXT,
    received_bb_time TEXT,
    received_bb_by TEXT,
    transport_temp_ok INTEGER,
    transport_action TEXT,
    package_ok INTEGER,
    storage_unit_id INTEGER,
    storage_location TEXT,
    issued_date TEXT,
    issued_time TEXT,
    requesting_physician TEXT,
    issued_to TEXT,
    issued_by_tech TEXT,
    delivered_to TEXT,
    readback_id_ok INTEGER,
    readback_expiration_ok INTEGER,
    readback_integrity_ok INTEGER,
    implanted_date TEXT,
    implanted_time TEXT,
    implanted_by TEXT,
    reconstituted_time TEXT,
    reconstituted_by TEXT,
    reconstitution_solution TEXT,
    reconstitution_lot TEXT,
    reconstitution_expiration TEXT,
    reconstitution_expired_note TEXT,
    usage_card_returned INTEGER,
    usage_card_returned_on TEXT,
    disposition_date TEXT,
    disposition_time TEXT,
    disposition_description TEXT,
    disposition_by TEXT,
    notes TEXT,
    created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (lab_id) REFERENCES labs(id),
    UNIQUE (lab_id, vendor_id, source_id_key)
  );
  CREATE TABLE IF NOT EXISTS tissue_unit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    unit_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    event_type TEXT NOT NULL,
    event_date TEXT,
    event_time TEXT,
    performed_by TEXT,
    checks_json TEXT,
    detail_json TEXT,
    recorded_by_user_id INTEGER,
    recorded_by_name TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (unit_id) REFERENCES tissue_units(id),
    FOREIGN KEY (lab_id) REFERENCES labs(id)
  );
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_tissue_catalog_lab ON tissue_catalog(lab_id, active)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_tissue_units_lab ON tissue_units(lab_id, state)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_tissue_units_key ON tissue_units(source_id_key)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_tissue_unit_events_unit ON tissue_unit_events(unit_id)`); } catch {}
// ALTER TABLE migrations (NEW DB TABLE RULE, PRAGMA table_info pattern): an older live copy gets any missing column.
{
  const addMissing = (have: { name: string }[], alter: (col: string, type: string) => string, need: Array<[string, string]>) => {
    if (have.length === 0) return;
    const names = have.map((c) => c.name);
    for (const [c, t] of need) {
      if (!names.includes(c)) {
        try { sqlite.exec(alter(c, t)); } catch {}
      }
    }
  };
  addMissing(sqlite.prepare("PRAGMA table_info(tissue_catalog)").all() as { name: string }[], (c, t) => `ALTER TABLE tissue_catalog ADD COLUMN ${c} ${t}`,
    [["active", "INTEGER NOT NULL DEFAULT 1"], ["created_by", "INTEGER"], ["updated_at", "TEXT"]]);
  addMissing(sqlite.prepare("PRAGMA table_info(tissue_units)").all() as { name: string }[], (c, t) => `ALTER TABLE tissue_units ADD COLUMN ${c} ${t}`,
    [
      ["quantity_or_size", "TEXT"], ["state", "TEXT NOT NULL DEFAULT 'received_mm'"],
      ["received_mm_date", "TEXT"], ["received_mm_time", "TEXT"], ["received_mm_by", "TEXT"],
      ["received_bb_date", "TEXT"], ["received_bb_time", "TEXT"], ["received_bb_by", "TEXT"],
      ["transport_temp_ok", "INTEGER"], ["transport_action", "TEXT"], ["package_ok", "INTEGER"],
      ["storage_unit_id", "INTEGER"], ["storage_location", "TEXT"],
      ["issued_date", "TEXT"], ["issued_time", "TEXT"], ["requesting_physician", "TEXT"], ["issued_to", "TEXT"], ["issued_by_tech", "TEXT"], ["delivered_to", "TEXT"],
      ["readback_id_ok", "INTEGER"], ["readback_expiration_ok", "INTEGER"], ["readback_integrity_ok", "INTEGER"],
      ["implanted_date", "TEXT"], ["implanted_time", "TEXT"], ["implanted_by", "TEXT"],
      ["reconstituted_time", "TEXT"], ["reconstituted_by", "TEXT"], ["reconstitution_solution", "TEXT"], ["reconstitution_lot", "TEXT"], ["reconstitution_expiration", "TEXT"],
      // Michael 2026-11-15, Q335 = 1: what was done when the reconstituting solution was past its expiration at implant.
      ["reconstitution_expired_note", "TEXT"],
      ["usage_card_returned", "INTEGER"], ["usage_card_returned_on", "TEXT"],
      ["disposition_date", "TEXT"], ["disposition_time", "TEXT"], ["disposition_description", "TEXT"], ["disposition_by", "TEXT"],
      ["notes", "TEXT"], ["created_by", "INTEGER"], ["updated_at", "TEXT"],
    ]);
  addMissing(sqlite.prepare("PRAGMA table_info(tissue_unit_events)").all() as { name: string }[], (c, t) => `ALTER TABLE tissue_unit_events ADD COLUMN ${c} ${t}`,
    [["event_date", "TEXT"], ["event_time", "TEXT"], ["performed_by", "TEXT"], ["checks_json", "TEXT"], ["detail_json", "TEXT"], ["recorded_by_user_id", "INTEGER"], ["recorded_by_name", "TEXT"]]);
}

// parking-lot #29 Phase 0: scan_events audit table. Every barcode scan
// (whether it changes quantity or not) writes one row so the lab has a
// complete who/what/when timeline. account_id matches inventory_items.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS scan_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL,
    -- Nullable: a scan against an unknown barcode still writes a row
    -- with the raw barcode_value captured so the user can later assign
    -- it to an item without losing the audit trail.
    inventory_item_id INTEGER,
    user_id INTEGER NOT NULL,
    -- 'decrement' (consume stock), 'increment' (receive stock),
    -- 'lookup_only' (scan to identify, no quantity change),
    -- 'correction' (admin fix mis-scan), 'unknown_barcode' (scan failed
    -- to resolve to an item).
    action TEXT NOT NULL,
    -- Signed delta. NULL for lookup_only / unknown_barcode.
    quantity_delta INTEGER,
    -- Snapshots so a future audit can prove the delta without
    -- re-fetching the item (which may have moved on by then).
    quantity_before INTEGER,
    quantity_after INTEGER,
    -- The raw barcode_value scanned. Stored even if it matches the
    -- item's current barcode_value so a label re-print does not
    -- invalidate the trail.
    barcode_value TEXT,
    notes TEXT,
    ip_address TEXT,
    user_agent TEXT,
    scanned_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_scan_events_account ON scan_events(account_id, scanned_at)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_scan_events_item ON scan_events(inventory_item_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_scan_events_user ON scan_events(user_id)`); } catch {}

// Migration sentinel block for the new Phase 0 table, per the
// CLAUDE.md NEW DB TABLE RULE.
{
  const scanCols = (sqlite.prepare("PRAGMA table_info(scan_events)").all() as { name: string }[]).map((c) => c.name);
  void scanCols;
}

// VeritaOps: cost-per-reportable-test (CPRT) studies. PARKING_LOT #10.
// Layered cost model per CLSI GP11-A "Basic Cost Accounting for Clinical
// Services" conceptual basis:
//   L1 = reagents + amortized calibrators + amortized QC + other supplies
//   L2 = L1 + (tech minutes per test / 60) × loaded hourly rate
//   L3 = L2 + (instrument depreciation / annual volume) + (annual maintenance / annual volume)
//   L4 = L3 (or L2 if !include_capital) + overhead (flat per-test OR % markup)
// L1 and L2 default on (most lab directors know reagent + labor; labor is
// the biggest blind spot). L3 and L4 opt-in via the include_* toggles.
// Lab-scoped via lab_id; account_id retained for legacy single-lab routes.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritaops_test_cost_studies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL,
    lab_id INTEGER,
    test_name TEXT NOT NULL,
    loinc TEXT,
    department TEXT DEFAULT 'Core Lab',
    annual_volume INTEGER DEFAULT 0,
    reagent_cost_per_test REAL DEFAULT 0,
    calibrator_kit_cost REAL DEFAULT 0,
    cals_per_year INTEGER DEFAULT 0,
    qc_cost_per_run REAL DEFAULT 0,
    qc_runs_per_year INTEGER DEFAULT 0,
    other_supplies_per_test REAL DEFAULT 0,
    tech_minutes_per_test REAL DEFAULT 0,
    tech_loaded_hourly_rate REAL DEFAULT 0,
    include_capital INTEGER DEFAULT 0,
    instrument_purchase_cost REAL DEFAULT 0,
    instrument_useful_life_years INTEGER DEFAULT 7,
    annual_maintenance_cost REAL DEFAULT 0,
    include_overhead INTEGER DEFAULT 0,
    overhead_method TEXT DEFAULT 'flat',
    overhead_value REAL DEFAULT 0,
    cprt_l1 REAL DEFAULT 0,
    cprt_l2 REAL DEFAULT 0,
    cprt_l3 REAL DEFAULT 0,
    cprt_l4 REAL DEFAULT 0,
    notes TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )
`);

// ALTER TABLE migration for veritaops_test_cost_studies. Adding new fields
// in future PRs (e.g. semi-variable handling, charge-master comparison)
// goes here as additional ensure() lines so production DBs pick them up
// without manual migration. Per CLAUDE.md NEW DB TABLE RULE.
{
  const vopsCols = sqlite.prepare("PRAGMA table_info(veritaops_test_cost_studies)").all() as { name: string }[];
  const vopsColNames = vopsCols.map((c) => c.name);
  const vopsEnsure = (name: string, alter: string) => {
    if (vopsCols.length > 0 && !vopsColNames.includes(name)) {
      try { sqlite.exec(alter); } catch {}
    }
  };
  vopsEnsure("lab_id",                       "ALTER TABLE veritaops_test_cost_studies ADD COLUMN lab_id INTEGER");
  vopsEnsure("loinc",                        "ALTER TABLE veritaops_test_cost_studies ADD COLUMN loinc TEXT");
  vopsEnsure("department",                   "ALTER TABLE veritaops_test_cost_studies ADD COLUMN department TEXT DEFAULT 'Core Lab'");
  vopsEnsure("annual_volume",                "ALTER TABLE veritaops_test_cost_studies ADD COLUMN annual_volume INTEGER DEFAULT 0");
  vopsEnsure("reagent_cost_per_test",        "ALTER TABLE veritaops_test_cost_studies ADD COLUMN reagent_cost_per_test REAL DEFAULT 0");
  vopsEnsure("calibrator_kit_cost",          "ALTER TABLE veritaops_test_cost_studies ADD COLUMN calibrator_kit_cost REAL DEFAULT 0");
  vopsEnsure("cals_per_year",                "ALTER TABLE veritaops_test_cost_studies ADD COLUMN cals_per_year INTEGER DEFAULT 0");
  vopsEnsure("qc_cost_per_run",              "ALTER TABLE veritaops_test_cost_studies ADD COLUMN qc_cost_per_run REAL DEFAULT 0");
  vopsEnsure("qc_runs_per_year",             "ALTER TABLE veritaops_test_cost_studies ADD COLUMN qc_runs_per_year INTEGER DEFAULT 0");
  vopsEnsure("other_supplies_per_test",      "ALTER TABLE veritaops_test_cost_studies ADD COLUMN other_supplies_per_test REAL DEFAULT 0");
  vopsEnsure("tech_minutes_per_test",        "ALTER TABLE veritaops_test_cost_studies ADD COLUMN tech_minutes_per_test REAL DEFAULT 0");
  vopsEnsure("tech_loaded_hourly_rate",      "ALTER TABLE veritaops_test_cost_studies ADD COLUMN tech_loaded_hourly_rate REAL DEFAULT 0");
  vopsEnsure("include_capital",              "ALTER TABLE veritaops_test_cost_studies ADD COLUMN include_capital INTEGER DEFAULT 0");
  vopsEnsure("instrument_purchase_cost",     "ALTER TABLE veritaops_test_cost_studies ADD COLUMN instrument_purchase_cost REAL DEFAULT 0");
  vopsEnsure("instrument_useful_life_years", "ALTER TABLE veritaops_test_cost_studies ADD COLUMN instrument_useful_life_years INTEGER DEFAULT 7");
  vopsEnsure("annual_maintenance_cost",      "ALTER TABLE veritaops_test_cost_studies ADD COLUMN annual_maintenance_cost REAL DEFAULT 0");
  vopsEnsure("include_overhead",             "ALTER TABLE veritaops_test_cost_studies ADD COLUMN include_overhead INTEGER DEFAULT 0");
  vopsEnsure("overhead_method",              "ALTER TABLE veritaops_test_cost_studies ADD COLUMN overhead_method TEXT DEFAULT 'flat'");
  vopsEnsure("overhead_value",               "ALTER TABLE veritaops_test_cost_studies ADD COLUMN overhead_value REAL DEFAULT 0");
  vopsEnsure("cprt_l1",                      "ALTER TABLE veritaops_test_cost_studies ADD COLUMN cprt_l1 REAL DEFAULT 0");
  vopsEnsure("cprt_l2",                      "ALTER TABLE veritaops_test_cost_studies ADD COLUMN cprt_l2 REAL DEFAULT 0");
  vopsEnsure("cprt_l3",                      "ALTER TABLE veritaops_test_cost_studies ADD COLUMN cprt_l3 REAL DEFAULT 0");
  vopsEnsure("cprt_l4",                      "ALTER TABLE veritaops_test_cost_studies ADD COLUMN cprt_l4 REAL DEFAULT 0");
  vopsEnsure("notes",                        "ALTER TABLE veritaops_test_cost_studies ADD COLUMN notes TEXT");
}

try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_veritaops_studies_account ON veritaops_test_cost_studies(account_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_veritaops_studies_lab ON veritaops_test_cost_studies(lab_id)`); } catch {}

// VeritaMap instrument-add requests. Customers submit when their instrument
// isn't in the picker; an email fires to info@veritaslabservices.com so
// review is timely. Status: pending / approved / rejected with reviewer
// notes. lab_id is nullable for legacy single-lab users.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritamap_instrument_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    lab_id INTEGER,
    instrument_name TEXT NOT NULL,
    vendor TEXT,
    category_suggestion TEXT,
    example_analytes TEXT,
    notes TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    reviewer_notes TEXT,
    resolved_by_user_id INTEGER,
    resolved_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_veritamap_instrument_requests_status ON veritamap_instrument_requests(status, created_at)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_veritamap_instrument_requests_user ON veritamap_instrument_requests(user_id, created_at)`); } catch {}
// Migration sentinel per CLAUDE.md §8 NEW DB TABLE RULE. All columns for
// veritamap_instrument_requests are in the CREATE TABLE above; no columns
// have been added post-merge. If new columns are added later, guard them
// with the ensure() pattern used by the qc_* tables below.
try { (sqlite.prepare(`PRAGMA table_info(veritamap_instrument_requests)`).all() as any[]); } catch {}

// Backfill on every boot: blood bank compatibility tests are HIGH complexity per 42 CFR 493.17 (transfusion services). Pre-2026-05-22
// fdaInstrumentData classed ABO, Rh, antibody screen, crossmatch, DAT etc. as MODERATE. Idempotent: only MODERATE rows whose analyte
// matches the compatibility patterns and whose specialty is Blood Bank or Immunohematology. It moves veritamap_instrument_tests AND
// veritamap_tests together (server/bloodBankComplexity.ts); bumping only the instrument rows re-created a divergence for the nightly
// VeritaMap consistency check on every deploy (labs 43/44 in Oct 2026, demo lab 24 map 194 in Dec 2026).
try {
  const bumped = alignBloodBankCompatibilityComplexity(sqlite);
  if (bumped.instrumentTests > 0 || bumped.mapTests > 0) {
    console.log(`[migration] Blood bank compatibility tests: bumped ${bumped.instrumentTests} instrument row(s) and ${bumped.mapTests} map row(s) MODERATE -> HIGH per 42 CFR 493.17`);
  }
} catch (err: any) {
  console.warn('[migration] Blood bank backfill failed (table may not yet exist):', err?.message);
}

try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_productivity_months_account ON productivity_months(account_id, year, month)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_staffing_studies_account ON staffing_studies(account_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_staffing_hourly_study ON staffing_hourly_data(study_id, week_number, day_of_week)`); } catch {}

// -- VeritaBench: PI Dashboard tables ----------------------------------------
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS pi_departments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    sort_order INTEGER DEFAULT 0,
    active INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now'))
  )
`);

// ALTER TABLE migration for pi_departments
{
  const pdCols = sqlite.prepare("PRAGMA table_info(pi_departments)").all() as { name: string }[];
  const pdColNames = pdCols.map((c) => c.name);
  if (pdCols.length > 0) {
    if (!pdColNames.includes("sort_order")) {
      try { sqlite.exec("ALTER TABLE pi_departments ADD COLUMN sort_order INTEGER DEFAULT 0"); } catch {}
    }
    if (!pdColNames.includes("active")) {
      try { sqlite.exec("ALTER TABLE pi_departments ADD COLUMN active INTEGER DEFAULT 1"); } catch {}
    }
  }
}

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS pi_metrics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    department_id INTEGER NOT NULL,
    account_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    unit TEXT DEFAULT '%',
    direction TEXT DEFAULT 'lower_is_better',
    benchmark_green REAL,
    benchmark_yellow REAL,
    benchmark_red REAL,
    sort_order INTEGER DEFAULT 0,
    active INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (department_id) REFERENCES pi_departments(id) ON DELETE CASCADE
  )
`);

// ALTER TABLE migration for pi_metrics
{
  const pmtCols = sqlite.prepare("PRAGMA table_info(pi_metrics)").all() as { name: string }[];
  const pmtColNames = pmtCols.map((c) => c.name);
  if (pmtCols.length > 0) {
    if (!pmtColNames.includes("unit")) {
      try { sqlite.exec("ALTER TABLE pi_metrics ADD COLUMN unit TEXT DEFAULT '%'"); } catch {}
    }
    if (!pmtColNames.includes("direction")) {
      try { sqlite.exec("ALTER TABLE pi_metrics ADD COLUMN direction TEXT DEFAULT 'lower_is_better'"); } catch {}
    }
    if (!pmtColNames.includes("benchmark_green")) {
      try { sqlite.exec("ALTER TABLE pi_metrics ADD COLUMN benchmark_green REAL"); } catch {}
    }
    if (!pmtColNames.includes("benchmark_yellow")) {
      try { sqlite.exec("ALTER TABLE pi_metrics ADD COLUMN benchmark_yellow REAL"); } catch {}
    }
    if (!pmtColNames.includes("benchmark_red")) {
      try { sqlite.exec("ALTER TABLE pi_metrics ADD COLUMN benchmark_red REAL"); } catch {}
    }
    if (!pmtColNames.includes("sort_order")) {
      try { sqlite.exec("ALTER TABLE pi_metrics ADD COLUMN sort_order INTEGER DEFAULT 0"); } catch {}
    }
    if (!pmtColNames.includes("active")) {
      try { sqlite.exec("ALTER TABLE pi_metrics ADD COLUMN active INTEGER DEFAULT 1"); } catch {}
    }
    // Wave D2 (2026-06-12): VeritaPace TAT defensibility. A turnaround-time
    // indicator is only defensible if the lab documents HOW it is measured:
    // the start event (collection / receipt / order / registration), the end
    // event (result verified / reported), the threshold, and the data source.
    // CLIA has no single TAT definition, so the lab's documented methodology
    // IS the standard a surveyor reviews. Free-text methodology plus the
    // structured start/end/threshold that a TAT metric needs.
    if (!pmtColNames.includes("measurement_methodology")) {
      try { sqlite.exec("ALTER TABLE pi_metrics ADD COLUMN measurement_methodology TEXT"); } catch {}
    }
    if (!pmtColNames.includes("is_tat")) {
      try { sqlite.exec("ALTER TABLE pi_metrics ADD COLUMN is_tat INTEGER DEFAULT 0"); } catch {}
    }
    if (!pmtColNames.includes("tat_start_event")) {
      try { sqlite.exec("ALTER TABLE pi_metrics ADD COLUMN tat_start_event TEXT"); } catch {}
    }
    if (!pmtColNames.includes("tat_end_event")) {
      try { sqlite.exec("ALTER TABLE pi_metrics ADD COLUMN tat_end_event TEXT"); } catch {}
    }
    if (!pmtColNames.includes("tat_threshold_minutes")) {
      try { sqlite.exec("ALTER TABLE pi_metrics ADD COLUMN tat_threshold_minutes REAL"); } catch {}
    }
    // VeritaQA core quality set (Michael 2026-12-22, Q117 = 1; shared/qualityCoreSet.ts): the core indicator a laboratory's copy is.
    if (!pmtColNames.includes("core_key")) {
      try { sqlite.exec("ALTER TABLE pi_metrics ADD COLUMN core_key TEXT"); } catch {}
    }
  }
}

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS pi_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    metric_id INTEGER NOT NULL,
    account_id INTEGER NOT NULL,
    year INTEGER NOT NULL,
    month INTEGER NOT NULL,
    value REAL,
    volume INTEGER,
    notes TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    UNIQUE(metric_id, year, month),
    FOREIGN KEY (metric_id) REFERENCES pi_metrics(id) ON DELETE CASCADE
  )
`);

// ALTER TABLE migration for pi_entries
{
  const peCols = sqlite.prepare("PRAGMA table_info(pi_entries)").all() as { name: string }[];
  const peColNames = peCols.map((c) => c.name);
  if (peCols.length > 0) {
    if (!peColNames.includes("volume")) {
      try { sqlite.exec("ALTER TABLE pi_entries ADD COLUMN volume INTEGER"); } catch {}
    }
    if (!peColNames.includes("notes")) {
      try { sqlite.exec("ALTER TABLE pi_entries ADD COLUMN notes TEXT"); } catch {}
    }
    if (!peColNames.includes("updated_at")) {
      try { sqlite.exec("ALTER TABLE pi_entries ADD COLUMN updated_at TEXT DEFAULT (datetime('now'))"); } catch {}
    }
    // Wave D4 (2026-06-12): VeritaQA root-cause documentation. When a quality
    // indicator misses its benchmark (a red month), the QA loop expects the
    // lab to document the root cause and the corrective action, not just the
    // number. These fields hold that period-level RCA so the monthly QA review
    // is defensible. Separate from `notes` (an operational free-text field) so
    // an RCA can never be silently overwritten by a value edit.
    if (!peColNames.includes("root_cause")) {
      try { sqlite.exec("ALTER TABLE pi_entries ADD COLUMN root_cause TEXT"); } catch {}
    }
    if (!peColNames.includes("corrective_action")) {
      try { sqlite.exec("ALTER TABLE pi_entries ADD COLUMN corrective_action TEXT"); } catch {}
    }
    if (!peColNames.includes("rca_reviewed_by")) {
      try { sqlite.exec("ALTER TABLE pi_entries ADD COLUMN rca_reviewed_by TEXT"); } catch {}
    }
    if (!peColNames.includes("rca_reviewed_at")) {
      try { sqlite.exec("ALTER TABLE pi_entries ADD COLUMN rca_reviewed_at TEXT"); } catch {}
    }
  }
}

try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_pi_departments_account ON pi_departments(account_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_pi_metrics_dept ON pi_metrics(department_id, account_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_pi_entries_metric ON pi_entries(metric_id, year, month)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_pi_entries_account ON pi_entries(account_id, year)`); } catch {}

// ── VeritaQA Phase 1 (2026-07-31): PI Plan + annual leadership review ─────────
// Closes TJC PI.02.01.01, a Documentation standard the metric tracker did not
// cover. The lab-level written performance-improvement plan (one active plan
// per account) carries the standing PI methodology narratives (EP1: measure /
// analyze / remediate / monitor-sustain), a list of improvement PRIORITIES
// (each a process needing improvement with its stakeholder requirements, goal,
// and activities), and a LEADERSHIP REVIEW log (EP2: leaders review >= annually
// and update). next_review_due is stamped review_date + 12 months so overdue
// is visible, not silent.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS pi_plan (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL,
    title TEXT,
    effective_year INTEGER,
    status TEXT DEFAULT 'active',
    program_scope TEXT,
    measurement_methods TEXT,
    analysis_methods TEXT,
    remediation_methods TEXT,
    monitor_sustain_methods TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(pi_plan)").all() as { name: string }[]).map((c) => c.name);
  if (cols.length > 0) {
    for (const [col, ddl] of [
      ["title", "ALTER TABLE pi_plan ADD COLUMN title TEXT"],
      ["effective_year", "ALTER TABLE pi_plan ADD COLUMN effective_year INTEGER"],
      ["status", "ALTER TABLE pi_plan ADD COLUMN status TEXT DEFAULT 'active'"],
      ["program_scope", "ALTER TABLE pi_plan ADD COLUMN program_scope TEXT"],
      ["measurement_methods", "ALTER TABLE pi_plan ADD COLUMN measurement_methods TEXT"],
      ["analysis_methods", "ALTER TABLE pi_plan ADD COLUMN analysis_methods TEXT"],
      ["remediation_methods", "ALTER TABLE pi_plan ADD COLUMN remediation_methods TEXT"],
      ["monitor_sustain_methods", "ALTER TABLE pi_plan ADD COLUMN monitor_sustain_methods TEXT"],
      ["updated_at", "ALTER TABLE pi_plan ADD COLUMN updated_at TEXT"],
    ] as [string, string][]) {
      if (!cols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
    }
  }
}

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS pi_plan_priority (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id INTEGER NOT NULL,
    account_id INTEGER NOT NULL,
    process_name TEXT NOT NULL,
    stakeholder_requirements TEXT,
    goal TEXT,
    improvement_activities TEXT,
    linked_metric_id INTEGER,
    linked_department_id INTEGER,
    sort_order INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (plan_id) REFERENCES pi_plan(id) ON DELETE CASCADE
  )
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(pi_plan_priority)").all() as { name: string }[]).map((c) => c.name);
  if (cols.length > 0) {
    for (const [col, ddl] of [
      ["stakeholder_requirements", "ALTER TABLE pi_plan_priority ADD COLUMN stakeholder_requirements TEXT"],
      ["goal", "ALTER TABLE pi_plan_priority ADD COLUMN goal TEXT"],
      ["improvement_activities", "ALTER TABLE pi_plan_priority ADD COLUMN improvement_activities TEXT"],
      ["linked_metric_id", "ALTER TABLE pi_plan_priority ADD COLUMN linked_metric_id INTEGER"],
      ["linked_department_id", "ALTER TABLE pi_plan_priority ADD COLUMN linked_department_id INTEGER"],
      ["sort_order", "ALTER TABLE pi_plan_priority ADD COLUMN sort_order INTEGER DEFAULT 0"],
    ] as [string, string][]) {
      if (!cols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
    }
  }
}

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS pi_plan_review (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id INTEGER NOT NULL,
    account_id INTEGER NOT NULL,
    reviewed_by TEXT NOT NULL,
    reviewer_title TEXT,
    review_date TEXT NOT NULL,
    changes_summary TEXT,
    next_review_due TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (plan_id) REFERENCES pi_plan(id) ON DELETE CASCADE
  )
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(pi_plan_review)").all() as { name: string }[]).map((c) => c.name);
  if (cols.length > 0) {
    for (const [col, ddl] of [
      ["reviewer_title", "ALTER TABLE pi_plan_review ADD COLUMN reviewer_title TEXT"],
      ["changes_summary", "ALTER TABLE pi_plan_review ADD COLUMN changes_summary TEXT"],
      ["next_review_due", "ALTER TABLE pi_plan_review ADD COLUMN next_review_due TEXT"],
    ] as [string, string][]) {
      if (!cols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
    }
  }
}

try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_pi_plan_account ON pi_plan(account_id, status)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_pi_plan_priority_plan ON pi_plan_priority(plan_id, account_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_pi_plan_review_plan ON pi_plan_review(plan_id, account_id)`); } catch {}

// ── VeritaQA Stewardship tab (parking lot #81; Michael 2026-11-23, Decision 14 = 2) ─────────────────────────────────────
// Lab-scoped (lab_id = labs.id), unlike the account-scoped PI tables above: an antibiogram is one laboratory's, under its CLIA.
// Aggregate LIS totals only (organism x antimicrobial counts); no patient field exists in any of these tables.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS stewardship_settings (
    lab_id INTEGER PRIMARY KEY,
    isolate_threshold INTEGER NOT NULL DEFAULT 30,
    below_threshold TEXT NOT NULL DEFAULT 'suppress',
    period_months INTEGER NOT NULL DEFAULT 12,
    first_isolate_note TEXT,
    updated_by INTEGER,
    updated_at TEXT DEFAULT (datetime('now'))
  )
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(stewardship_settings)").all() as { name: string }[]).map((c) => c.name);
  if (cols.length > 0) {
    for (const [col, ddl] of [
      ["below_threshold", "ALTER TABLE stewardship_settings ADD COLUMN below_threshold TEXT NOT NULL DEFAULT 'suppress'"],
      ["period_months", "ALTER TABLE stewardship_settings ADD COLUMN period_months INTEGER NOT NULL DEFAULT 12"],
      ["first_isolate_note", "ALTER TABLE stewardship_settings ADD COLUMN first_isolate_note TEXT"],
      ["updated_by", "ALTER TABLE stewardship_settings ADD COLUMN updated_by INTEGER"],
      ["updated_at", "ALTER TABLE stewardship_settings ADD COLUMN updated_at TEXT"],
    ] as [string, string][]) {
      if (!cols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
    }
  }
}

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS stewardship_antibiograms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    period_start TEXT NOT NULL,
    period_end TEXT NOT NULL,
    source_filter TEXT,
    data_source TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    version INTEGER NOT NULL DEFAULT 1,
    previous_id INTEGER,
    threshold_used INTEGER,
    below_threshold_used TEXT,
    first_isolate_note_used TEXT,
    released_by_name TEXT,
    released_by_title TEXT,
    released_by_user_id INTEGER,
    released_at TEXT,
    created_by INTEGER,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(stewardship_antibiograms)").all() as { name: string }[]).map((c) => c.name);
  if (cols.length > 0) {
    for (const [col, ddl] of [
      ["source_filter", "ALTER TABLE stewardship_antibiograms ADD COLUMN source_filter TEXT"],
      ["data_source", "ALTER TABLE stewardship_antibiograms ADD COLUMN data_source TEXT"],
      ["version", "ALTER TABLE stewardship_antibiograms ADD COLUMN version INTEGER NOT NULL DEFAULT 1"],
      ["previous_id", "ALTER TABLE stewardship_antibiograms ADD COLUMN previous_id INTEGER"],
      ["threshold_used", "ALTER TABLE stewardship_antibiograms ADD COLUMN threshold_used INTEGER"],
      ["below_threshold_used", "ALTER TABLE stewardship_antibiograms ADD COLUMN below_threshold_used TEXT"],
      ["first_isolate_note_used", "ALTER TABLE stewardship_antibiograms ADD COLUMN first_isolate_note_used TEXT"],
      ["released_by_name", "ALTER TABLE stewardship_antibiograms ADD COLUMN released_by_name TEXT"],
      ["released_by_title", "ALTER TABLE stewardship_antibiograms ADD COLUMN released_by_title TEXT"],
      ["released_by_user_id", "ALTER TABLE stewardship_antibiograms ADD COLUMN released_by_user_id INTEGER"],
      ["released_at", "ALTER TABLE stewardship_antibiograms ADD COLUMN released_at TEXT"],
      ["created_by", "ALTER TABLE stewardship_antibiograms ADD COLUMN created_by INTEGER"],
      ["updated_at", "ALTER TABLE stewardship_antibiograms ADD COLUMN updated_at TEXT"],
    ] as [string, string][]) {
      if (!cols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
    }
  }
}

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS stewardship_antibiogram_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    antibiogram_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    organism TEXT NOT NULL,
    organism_group TEXT NOT NULL DEFAULT 'other',
    antimicrobial TEXT NOT NULL,
    tested INTEGER NOT NULL,
    susceptible INTEGER NOT NULL,
    intermediate INTEGER,
    resistant INTEGER,
    FOREIGN KEY (antibiogram_id) REFERENCES stewardship_antibiograms(id) ON DELETE CASCADE
  )
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(stewardship_antibiogram_rows)").all() as { name: string }[]).map((c) => c.name);
  if (cols.length > 0) {
    for (const [col, ddl] of [
      ["sort_order", "ALTER TABLE stewardship_antibiogram_rows ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0"],
      ["organism_group", "ALTER TABLE stewardship_antibiogram_rows ADD COLUMN organism_group TEXT NOT NULL DEFAULT 'other'"],
      ["intermediate", "ALTER TABLE stewardship_antibiogram_rows ADD COLUMN intermediate INTEGER"],
      ["resistant", "ALTER TABLE stewardship_antibiogram_rows ADD COLUMN resistant INTEGER"],
    ] as [string, string][]) {
      if (!cols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
    }
  }
}

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS stewardship_meetings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    meeting_date TEXT NOT NULL,
    lab_representative TEXT NOT NULL,
    minutes_link TEXT,
    notes TEXT,
    created_by INTEGER,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(stewardship_meetings)").all() as { name: string }[]).map((c) => c.name);
  if (cols.length > 0) {
    for (const [col, ddl] of [
      ["minutes_link", "ALTER TABLE stewardship_meetings ADD COLUMN minutes_link TEXT"],
      ["notes", "ALTER TABLE stewardship_meetings ADD COLUMN notes TEXT"],
      ["created_by", "ALTER TABLE stewardship_meetings ADD COLUMN created_by INTEGER"],
      ["updated_at", "ALTER TABLE stewardship_meetings ADD COLUMN updated_at TEXT"],
    ] as [string, string][]) {
      if (!cols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
    }
  }
}

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS stewardship_actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    meeting_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    action TEXT NOT NULL,
    owner TEXT,
    due_date TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    completed_on TEXT,
    created_by INTEGER,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (meeting_id) REFERENCES stewardship_meetings(id) ON DELETE CASCADE
  )
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(stewardship_actions)").all() as { name: string }[]).map((c) => c.name);
  if (cols.length > 0) {
    for (const [col, ddl] of [
      ["owner", "ALTER TABLE stewardship_actions ADD COLUMN owner TEXT"],
      ["due_date", "ALTER TABLE stewardship_actions ADD COLUMN due_date TEXT"],
      ["status", "ALTER TABLE stewardship_actions ADD COLUMN status TEXT NOT NULL DEFAULT 'open'"],
      ["completed_on", "ALTER TABLE stewardship_actions ADD COLUMN completed_on TEXT"],
      ["created_by", "ALTER TABLE stewardship_actions ADD COLUMN created_by INTEGER"],
    ] as [string, string][]) {
      if (!cols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
    }
  }
}

try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_stewardship_abg_lab ON stewardship_antibiograms(lab_id, status)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_stewardship_abg_rows ON stewardship_antibiogram_rows(antibiogram_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_stewardship_meetings_lab ON stewardship_meetings(lab_id, meeting_date)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_stewardship_actions_meeting ON stewardship_actions(meeting_id)`); } catch {}

// ── One-shot reconciliation: purge orphan veritamap_tests rows ───────────────
// Background: prior to the fix in routes.ts, rebuildMapTests used
// INSERT OR IGNORE only — it never deleted rows when an analyte was toggled
// off, an instrument was deleted, or a wrong test menu was imported and then
// the offending instrument was removed. Result: the Excel export pulled stale
// analytes (e.g. cortisol on a chemistry-only lab) with empty Instruments and
// Serial Number columns. This block reconciles every existing map on boot
// once, so labs in the field don't have to wait for a re-toggle to clean up.
try {
  const tablesExist = sqlite.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('veritamap_tests','veritamap_instrument_tests','veritamap_analyte_values','veritamap_amr_values')"
  ).all() as { name: string }[];
  const have = new Set(tablesExist.map((t) => t.name));
  if (have.has('veritamap_tests') && have.has('veritamap_instrument_tests')) {
    const orphans = sqlite.prepare(`
      SELECT vt.map_id, vt.analyte
      FROM veritamap_tests vt
      WHERE NOT EXISTS (
        SELECT 1
        FROM veritamap_instrument_tests it
        WHERE it.map_id = vt.map_id
          AND it.analyte = vt.analyte
          AND it.active = 1
      )
    `).all() as { map_id: number; analyte: string }[];

    if (orphans.length > 0) {
      const delTest = sqlite.prepare("DELETE FROM veritamap_tests WHERE map_id = ? AND analyte = ?");
      const delAnalyteVal = have.has('veritamap_analyte_values')
        ? sqlite.prepare("DELETE FROM veritamap_analyte_values WHERE map_id = ? AND analyte = ?")
        : null;
      const delAmrVal = have.has('veritamap_amr_values')
        ? sqlite.prepare("DELETE FROM veritamap_amr_values WHERE map_id = ? AND analyte = ?")
        : null;
      const tx = sqlite.transaction((rows: { map_id: number; analyte: string }[]) => {
        for (const r of rows) {
          delTest.run(r.map_id, r.analyte);
          if (delAnalyteVal) delAnalyteVal.run(r.map_id, r.analyte);
          if (delAmrVal) delAmrVal.run(r.map_id, r.analyte);
        }
      });
      tx(orphans);
      const affectedMaps = new Set(orphans.map((o) => o.map_id)).size;
      console.log(`[veritamap-reconcile] Removed ${orphans.length} orphan analyte row(s) across ${affectedMaps} map(s).`);
    }
  }
} catch (err) {
  console.error('[veritamap-reconcile] Failed:', err);
}

// ─── VeritaResponse (parking-lot #17) ─────────────────────────────────────────
// Post-survey deficiency response. One normalized findings table with
// per-accreditor renderers added in later phases. Schema follows the common
// spine documented in docs/scoping-veritaresponse.md §6.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS findings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    accreditor TEXT NOT NULL CHECK(accreditor IN ('CAP','TJC','COLA','CMS','AABB','ISO','Other')),
    inspection_id TEXT,
    finding_number TEXT,
    standard_ref TEXT,
    phase_or_severity TEXT,
    description TEXT,
    surveyor_notes TEXT,
    anchor_date TEXT,
    due_date TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','drafting','submitted','accepted','rejected_resubmit','closed')),
    immediate_action TEXT,
    containment TEXT,
    root_cause TEXT,
    corrective_action TEXT,
    preventive_action TEXT,
    monitoring_plan TEXT,
    completion_date TEXT,
    signed_by TEXT,
    signed_at TEXT,
    external_submission_ref TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    lab_id INTEGER REFERENCES labs(id)
  );

  CREATE INDEX IF NOT EXISTS idx_findings_lab ON findings(lab_id, due_date);

  CREATE TABLE IF NOT EXISTS finding_attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    finding_id INTEGER NOT NULL,
    file_name TEXT NOT NULL,
    file_type TEXT,
    file_bytes BLOB,
    note TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS finding_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    finding_id INTEGER NOT NULL,
    event TEXT NOT NULL,
    by_user_id INTEGER,
    at TEXT DEFAULT (datetime('now')),
    payload TEXT
  );

  CREATE TABLE IF NOT EXISTS finding_extension_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    finding_id INTEGER NOT NULL,
    requested_until TEXT NOT NULL,
    reason TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','granted','denied','withdrawn')),
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- Due-date email reminder dispatch log. Last Tier-1 gap from
  -- docs/scoping-veritaresponse.md. One row per (finding, reminder window
  -- T-14 / T-7 / T-3 / T-1) actually sent. UNIQUE constraint protects
  -- against double-fires across server restarts and across the manual
  -- admin trigger + scheduled nightly job. COLA findings are skipped
  -- upstream (no hard deadline per scoping doc) so no rows appear for
  -- them here.
  CREATE TABLE IF NOT EXISTS finding_reminder_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    finding_id INTEGER NOT NULL,
    reminder_type TEXT NOT NULL,
    sent_at TEXT NOT NULL DEFAULT (datetime('now')),
    recipient_email TEXT,
    UNIQUE(finding_id, reminder_type),
    FOREIGN KEY (finding_id) REFERENCES findings(id)
  );
`);

try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_finding_reminder_log_finding ON finding_reminder_log(finding_id)`); } catch {}

// Wave C3 (2026-06-12): VeritaResponse effectiveness monitoring. A corrective
// action plan is not done when it is signed; CLIA/CAP expect the lab to verify
// the corrective action was EFFECTIVE over time (the monitoring-plan element of
// a plan of correction). This table holds the 30/60/90-day effectiveness
// checkpoints anchored on a finding's completion date. Each checkpoint is
// surfaced in the VeritaTrack worklist while pending and resolved as effective
// or not-effective (the latter reopens the finding).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS finding_effectiveness_checks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    finding_id INTEGER NOT NULL,
    lab_id INTEGER,
    interval_days INTEGER NOT NULL,
    due_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','effective','not_effective')),
    outcome_note TEXT,
    verified_at TEXT,
    verified_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(finding_id, interval_days),
    FOREIGN KEY (finding_id) REFERENCES findings(id)
  );
  CREATE INDEX IF NOT EXISTS idx_finding_eff_finding ON finding_effectiveness_checks(finding_id);
  CREATE INDEX IF NOT EXISTS idx_finding_eff_lab     ON finding_effectiveness_checks(lab_id, status);
`);
// PRAGMA migration block per the New DB Table Rule (CLAUDE.md §8).
{
  try {
    const cols = (sqlite.prepare("PRAGMA table_info(finding_effectiveness_checks)").all() as { name: string }[]).map(c => c.name);
    if (cols.length > 0) {
      // Measured monitoring (Lifepoint ask, Michael 2026-11-19; shared/effectivenessMeasure.ts): how many items the lab
      // audited at this checkpoint and how many were compliant. NULL on checkpoints recorded before, and on any recorded
      // as plain effective / not effective.
      if (!cols.includes("audited_count")) sqlite.exec("ALTER TABLE finding_effectiveness_checks ADD COLUMN audited_count INTEGER");
      if (!cols.includes("compliant_count")) sqlite.exec("ALTER TABLE finding_effectiveness_checks ADD COLUMN compliant_count INTEGER");
    }
  } catch {
    // fresh DB: CREATE TABLE above handled it
  }
}

// VeritaResponse migration blocks (idempotent). Per New DB Table Rule
// (CLAUDE.md §8): every new CREATE TABLE ships with a PRAGMA-guarded ALTER
// block so future column additions can be applied to live DBs that already
// have the tables. One block per table; the audit script enforces this.
{
  try {
    const cols = sqlite.prepare("PRAGMA table_info(findings)").all() as { name: string }[];
    if (cols.length > 0) {
      const have = new Set(cols.map((c) => c.name));
      // PT-failure investigation (VeritaResponse element). A finding can be an
      // inspection deficiency (default) or a proficiency-testing failure
      // investigation. PT rows reuse the whole CAPA tail (root_cause ->
      // corrective/preventive -> monitoring -> sign-off -> status workflow) and
      // add a PT-specific head. All nullable / defaulted so existing inspection
      // findings are untouched. source_type is a plain TEXT column validated in
      // the route (SQLite cannot ALTER a CHECK onto an existing table).
      if (!have.has("source_type")) sqlite.exec("ALTER TABLE findings ADD COLUMN source_type TEXT NOT NULL DEFAULT 'inspection'");
      if (!have.has("pt_program")) sqlite.exec("ALTER TABLE findings ADD COLUMN pt_program TEXT");
      if (!have.has("pt_event")) sqlite.exec("ALTER TABLE findings ADD COLUMN pt_event TEXT");
      if (!have.has("pt_analyte")) sqlite.exec("ALTER TABLE findings ADD COLUMN pt_analyte TEXT");
      if (!have.has("pt_score")) sqlite.exec("ALTER TABLE findings ADD COLUMN pt_score TEXT");
      if (!have.has("pt_result_summary")) sqlite.exec("ALTER TABLE findings ADD COLUMN pt_result_summary TEXT");
      if (!have.has("root_cause_category")) sqlite.exec("ALTER TABLE findings ADD COLUMN root_cause_category TEXT");
      // #36 internal NCE (2026-09-29): a lab-found non-conforming event, a third
      // source_type alongside 'inspection' and 'pt_failure'. event_date is when the
      // event occurred or was discovered; discovered_by is who found it; signoff_role
      // records whether the medical director or an owner/admin signed the write-up.
      if (!have.has("event_date")) sqlite.exec("ALTER TABLE findings ADD COLUMN event_date TEXT");
      if (!have.has("discovered_by")) sqlite.exec("ALTER TABLE findings ADD COLUMN discovered_by TEXT");
      if (!have.has("signoff_role")) sqlite.exec("ALTER TABLE findings ADD COLUMN signoff_role TEXT");
      // FDA product deviation (2026-10-14, St. Charles REQ-065): source_type 'fda_deviation'. The three
      // 21 CFR 606.171(b) criteria are stored as the lab answered them (1/0/NULL); fda_info_date is the date
      // the lab acquired information reasonably suggesting a reportable event (606.171(c)); fda_report_due is
      // that date + 45 calendar days when all three criteria are met; the submission date and the FDA
      // confirmation number record the Form FDA 3486 filing.
      if (!have.has("fda_product_type")) sqlite.exec("ALTER TABLE findings ADD COLUMN fda_product_type TEXT");
      if (!have.has("fda_product_id")) sqlite.exec("ALTER TABLE findings ADD COLUMN fda_product_id TEXT");
      if (!have.has("fda_event_kind")) sqlite.exec("ALTER TABLE findings ADD COLUMN fda_event_kind TEXT");
      if (!have.has("fda_affects_product")) sqlite.exec("ALTER TABLE findings ADD COLUMN fda_affects_product INTEGER");
      if (!have.has("fda_in_facility")) sqlite.exec("ALTER TABLE findings ADD COLUMN fda_in_facility INTEGER");
      if (!have.has("fda_distributed")) sqlite.exec("ALTER TABLE findings ADD COLUMN fda_distributed INTEGER");
      if (!have.has("fda_info_date")) sqlite.exec("ALTER TABLE findings ADD COLUMN fda_info_date TEXT");
      if (!have.has("fda_report_due")) sqlite.exec("ALTER TABLE findings ADD COLUMN fda_report_due TEXT");
      if (!have.has("fda_submitted_date")) sqlite.exec("ALTER TABLE findings ADD COLUMN fda_submitted_date TEXT");
      if (!have.has("fda_confirmation_number")) sqlite.exec("ALTER TABLE findings ADD COLUMN fda_confirmation_number TEXT");
      // Parking lot #100 (2026-10-26): set when the QC run behind a VeritaQC-escalated finding is voided after work on the
      // finding had started, so the finding shows "run voided, review and close" instead of being closed automatically.
      if (!have.has("qc_run_voided_note")) sqlite.exec("ALTER TABLE findings ADD COLUMN qc_run_voided_note TEXT");
      // Entry-type templates (Michael 2026-10-26, mock D1-D7): the type-specific answers (PT checklist, NCE phase and
      // category, QC look-back, alternative-assessment verification, FDA disposition) as JSON, sanitized against
      // shared/findingTypes.ts before every write.
      if (!have.has("type_details")) sqlite.exec("ALTER TABLE findings ADD COLUMN type_details TEXT");
      // Measured monitoring plan (Lifepoint ask, Michael 2026-11-19): what the lab audits, its target compliance rate
      // (1-100) and how many it audits at each checkpoint. All optional; NULL keeps the plain effective / not effective flow.
      if (!have.has("monitor_measure")) sqlite.exec("ALTER TABLE findings ADD COLUMN monitor_measure TEXT");
      if (!have.has("monitor_target_pct")) sqlite.exec("ALTER TABLE findings ADD COLUMN monitor_target_pct INTEGER");
      if (!have.has("monitor_sample")) sqlite.exec("ALTER TABLE findings ADD COLUMN monitor_sample INTEGER");
      // Assigned to a person on the lab, and the failed VeritaCheck study the finding was opened from (B6,
      // 2026-11-24; server/inspectionAssign.ts). All nullable; a finding saved before has neither.
      if (!have.has("assignee_user_id")) sqlite.exec("ALTER TABLE findings ADD COLUMN assignee_user_id INTEGER");
      if (!have.has("assigned_at")) sqlite.exec("ALTER TABLE findings ADD COLUMN assigned_at TEXT");
      if (!have.has("assigned_by_user_id")) sqlite.exec("ALTER TABLE findings ADD COLUMN assigned_by_user_id INTEGER");
      if (!have.has("study_id")) sqlite.exec("ALTER TABLE findings ADD COLUMN study_id INTEGER");
      // How the sign-off was made (BUG-205; S0's columns: 'password', or 'sso' and the hospital's name). A sign-off from before
      // has neither, and stays as it was.
      if (!have.has("signed_with")) sqlite.exec("ALTER TABLE findings ADD COLUMN signed_with TEXT");
      if (!have.has("signed_with_provider")) sqlite.exec("ALTER TABLE findings ADD COLUMN signed_with_provider TEXT");
    }
  } catch {
    // fresh DB: CREATE TABLE above handled it
  }
}
// ISO 15189 findings (2026-10-26, parking lot #108). findings.accreditor carries a CHECK of the allowed bodies and
// SQLite cannot alter a CHECK, so an existing table is rebuilt once: the new table is created from the live table's
// OWN stored definition with 'ISO' added (so every column added by ALTER above carries over, in order), rows are
// copied, the old table dropped and the new one renamed, and the indexes are recreated from their stored SQL.
// Foreign keys are switched off for the copy (finding_reminder_log and finding_effectiveness_checks reference
// findings(id); with enforcement on, DROP TABLE would refuse) and restored after, then checked. Runs only while the
// stored CHECK lacks 'ISO'; a fresh DB gets 'ISO' from the CREATE above and skips it.
{
  const stored = (sqlite.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'findings'").get() as { sql: string } | undefined)?.sql || "";
  const oldCheck = "'CMS','AABB','Other')";
  if (stored.includes(oldCheck) && !stored.includes("'ISO'")) {
    const indexSql = (sqlite.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'findings' AND sql IS NOT NULL").all() as { sql: string }[]).map((r) => r.sql);
    const createNew = stored
      .replace(/^CREATE TABLE\s+"?findings"?/i, "CREATE TABLE findings_iso_rebuild")
      .replace(oldCheck, "'CMS','AABB','ISO','Other')");
    const fkWasOn = sqlite.pragma("foreign_keys", { simple: true }) === 1;
    try {
      if (fkWasOn) sqlite.pragma("foreign_keys = OFF");
      const before = (sqlite.prepare("SELECT COUNT(*) AS n FROM findings").get() as { n: number }).n;
      sqlite.transaction(() => {
        sqlite.exec("DROP TABLE IF EXISTS findings_iso_rebuild");
        sqlite.exec(createNew);
        sqlite.exec("INSERT INTO findings_iso_rebuild SELECT * FROM findings");
        sqlite.exec("DROP TABLE findings");
        sqlite.exec("ALTER TABLE findings_iso_rebuild RENAME TO findings");
        for (const sql of indexSql) sqlite.exec(sql);
      })();
      const after = (sqlite.prepare("SELECT COUNT(*) AS n FROM findings").get() as { n: number }).n;
      console.log(`[db] findings rebuilt to accept ISO 15189: ${before} -> ${after} rows, ${indexSql.length} index(es) recreated`);
    } catch (err: any) {
      console.error("[db] findings ISO rebuild FAILED (table left as it was):", err.message);
    } finally {
      if (fkWasOn) sqlite.pragma("foreign_keys = ON");
    }
    try {
      const orphans = sqlite.prepare("PRAGMA foreign_key_check").all() as any[];
      const ours = orphans.filter((o) => o.parent === "findings");
      if (ours.length) console.error(`[db] findings ISO rebuild: ${ours.length} child row(s) point at a missing finding`, ours.slice(0, 5));
    } catch {}
  }
}
{
  try {
    const cols = sqlite.prepare("PRAGMA table_info(finding_attachments)").all() as { name: string }[];
    if (cols.length > 0) {
      // Future ALTER TABLE finding_attachments ADD COLUMN ... blocks go here.
    }
  } catch {}
}
{
  try {
    const cols = sqlite.prepare("PRAGMA table_info(finding_history)").all() as { name: string }[];
    if (cols.length > 0) {
      // Future ALTER TABLE finding_history ADD COLUMN ... blocks go here.
    }
  } catch {}
}
{
  try {
    const cols = sqlite.prepare("PRAGMA table_info(finding_extension_requests)").all() as { name: string }[];
    if (cols.length > 0) {
      // Future ALTER TABLE finding_extension_requests ADD COLUMN ... blocks go here.
    }
  } catch {}
}
{
  try {
    const cols = sqlite.prepare("PRAGMA table_info(finding_reminder_log)").all() as { name: string }[];
    if (cols.length > 0) {
      // Future ALTER TABLE finding_reminder_log ADD COLUMN ... blocks go here.
    }
  } catch {}
}

try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_findings_user ON findings(user_id, status)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_findings_due ON findings(user_id, due_date)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_findings_study ON findings(study_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_finding_attachments_finding ON finding_attachments(finding_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_finding_history_finding ON finding_history(finding_id, at)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_finding_extension_finding ON finding_extension_requests(finding_id, status)`); } catch {}

// Step 3: Seed plan from env var (for testing — SEED_USER_PLAN=email:plan:credits)
if (process.env.SEED_USER_PLAN) {
  const [seedEmail, seedPlan, seedCredits] = process.env.SEED_USER_PLAN.split(":");
  if (seedEmail && seedPlan) {
    const credits = parseInt(seedCredits || "0");
    // Never downgrade an existing paid plan on deploy
    const PAID_PLANS = ["annual","professional","lab","complete","clinic","waived","community","hospital","large_hospital","enterprise","veritacheck_only"];
    const existing = sqlite.prepare("SELECT plan FROM users WHERE email = ?").get(seedEmail.toLowerCase()) as any;
    if (existing && PAID_PLANS.includes(existing.plan) && !PAID_PLANS.includes(seedPlan)) {
      console.log(`[seed] Skipped: ${seedEmail} already on paid plan '${existing.plan}', not overwriting with '${seedPlan}'`);
    } else {
      sqlite.prepare("UPDATE users SET plan = ?, study_credits = ? WHERE email = ?").run(seedPlan, credits, seedEmail.toLowerCase());
      console.log(`[seed] Set ${seedEmail} to plan=${seedPlan} credits=${credits}`);
    }
  }
}

// ─── VeritaQC Phase 0: schema only (parking-lot #20) ─────────────────────────
// Live QC engine: Levey-Jennings + Westgard. Six tables. No customer-facing
// surface in Phase 0; the entry endpoints, evaluator, and monthly review PDF
// land in Phase 1.
//
// Tables:
//   qc_control_lots        — per-lab control material; manufacturer mean/SD,
//                            stored SD interval (1/2/3) so derived SD is
//                            never assumed (operator's prior Excel bug).
//   qc_results             — daily QC readings, one row per run; accepted_for_
//                            reporting toggles via Phase 1 corrective-action gate.
//   qc_rule_violations     — Westgard rule events tied to qc_results.
//   qc_corrective_actions  — in-the-moment action documentation; nce_reference
//                            free-text hook for future VeritaResponse FK.
//   qc_period_reviews      — monthly review attestation (NOT accept/reject).
//   qc_rule_settings       — per-lab (with optional per-analyte override)
//                            configurable bias_consecutive_count, trend_count,
//                            and enabled-rules list per CLSI C24 guidance.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS qc_control_lots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    analyte TEXT NOT NULL,
    level TEXT NOT NULL DEFAULT 'mid',
    lot_number TEXT NOT NULL,
    manufacturer TEXT,
    mfr_mean REAL NOT NULL,
    mfr_sd REAL NOT NULL,
    mfr_sd_interval INTEGER NOT NULL DEFAULT 2,
    mfr_range_low REAL,
    mfr_range_high REAL,
    expiration_date TEXT,
    opened_date TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    prior_lot_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (lab_id) REFERENCES labs(id),
    FOREIGN KEY (prior_lot_id) REFERENCES qc_control_lots(id),
    UNIQUE(lab_id, analyte, lot_number)
  );

  CREATE TABLE IF NOT EXISTS qc_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    control_lot_id INTEGER NOT NULL,
    instrument TEXT,
    result_value REAL NOT NULL,
    result_date TEXT NOT NULL,
    run_time TEXT,
    operator_user_id INTEGER,
    operator_staff_employee_id INTEGER,
    comment TEXT,
    accepted_for_reporting INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (lab_id) REFERENCES labs(id),
    FOREIGN KEY (control_lot_id) REFERENCES qc_control_lots(id)
  );

  CREATE TABLE IF NOT EXISTS qc_rule_violations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    qc_result_id INTEGER NOT NULL,
    rule_code TEXT NOT NULL,
    severity TEXT NOT NULL,
    detail TEXT,
    related_result_ids TEXT,
    evaluated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (qc_result_id) REFERENCES qc_results(id)
  );

  CREATE TABLE IF NOT EXISTS qc_corrective_actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    qc_result_id INTEGER NOT NULL,
    qc_rule_violation_id INTEGER,
    action_taken TEXT NOT NULL,
    taken_by_user_id INTEGER NOT NULL,
    taken_at TEXT NOT NULL DEFAULT (datetime('now')),
    status TEXT NOT NULL DEFAULT 'open',
    follow_up_notes TEXT,
    nce_reference TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (lab_id) REFERENCES labs(id),
    FOREIGN KEY (qc_result_id) REFERENCES qc_results(id),
    FOREIGN KEY (qc_rule_violation_id) REFERENCES qc_rule_violations(id)
  );

  -- qc_result_notes: APPEND-ONLY investigation notes on a saved QC point
  -- (2026-08-25, MedStar/Hiltunen request). A front-line tech (or a console
  -- writer) can add a note after the point is recorded, e.g. the troubleshooting
  -- for a Westgard violation or a "this run was a rerun" pointer. The original
  -- qc_results row and its comment/timestamp are NEVER touched; each note is a
  -- new row stamped with its author (user OR staff employee) and the time, so the
  -- point tells its own story to a surveyor. There is intentionally no update or
  -- delete path -- author_name is a SNAPSHOT so the trail survives a later rename
  -- or removal of the employee. Who may add via the Staff Portal front line is
  -- gated by labs.qc_note_frontline_can_add.
  CREATE TABLE IF NOT EXISTS qc_result_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    qc_result_id INTEGER NOT NULL,
    note TEXT NOT NULL,
    author_user_id INTEGER,
    author_staff_employee_id INTEGER,
    author_name TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'console',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (lab_id) REFERENCES labs(id),
    FOREIGN KEY (qc_result_id) REFERENCES qc_results(id)
  );
  CREATE INDEX IF NOT EXISTS idx_qc_result_notes_result ON qc_result_notes(qc_result_id, id);

  CREATE TABLE IF NOT EXISTS qc_period_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    control_lot_id INTEGER NOT NULL,
    period_month INTEGER NOT NULL,
    period_year INTEGER NOT NULL,
    reviewed_by_user_id INTEGER NOT NULL,
    reviewed_at TEXT NOT NULL DEFAULT (datetime('now')),
    attestation_acknowledged INTEGER NOT NULL DEFAULT 0,
    review_notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (lab_id) REFERENCES labs(id),
    FOREIGN KEY (control_lot_id) REFERENCES qc_control_lots(id),
    UNIQUE(lab_id, control_lot_id, period_year, period_month)
  );

  CREATE TABLE IF NOT EXISTS qc_rule_settings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    analyte TEXT,
    bias_consecutive_count INTEGER NOT NULL DEFAULT 10,
    trend_consecutive_count INTEGER NOT NULL DEFAULT 7,
    enabled_rules_json TEXT NOT NULL DEFAULT '["1-2s","1-3s","2-2s","R-4s","4-1s","N-x","N-T"]',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (lab_id) REFERENCES labs(id),
    UNIQUE(lab_id, analyte)
  );

  -- VeritaQC -> VeritaCheck import: sticky per-(lab, analyte) level-name
  -- mapping. When a tech runs VeritaQC -> Precision Verification import for
  -- (lab 3, analyte "Glucose"), VeritaQC's control_lot.level "Bio-Rad
  -- Multiqual L1" is mapped to the verification study's level_name "QC Low".
  -- Mapping is sticky so the next import on the same (lab, analyte) reuses
  -- it. Tech can edit + re-save to override. Per design doc v2 decision #3.
  CREATE TABLE IF NOT EXISTS veritaqc_import_mappings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    analyte TEXT NOT NULL,
    qc_level TEXT NOT NULL,
    study_level_name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (lab_id) REFERENCES labs(id),
    UNIQUE(lab_id, analyte, qc_level)
  );

  -- PDF download tokens. Browser claims a token via GET /api/pdf/:token after
  -- a server-side POST mints it; the GET delivers the PDF buffer and deletes
  -- the row (one-time use). Persisted to SQLite (not an in-memory Map) so the
  -- token survives deploys, OOM-restarts, and multi-replica load balancing.
  -- See server/pdfTokens.ts for the storePdfToken / claimPdfToken API.
  CREATE TABLE IF NOT EXISTS pdf_tokens (
    token TEXT PRIMARY KEY,
    buffer BLOB NOT NULL,
    filename TEXT NOT NULL,
    expires INTEGER NOT NULL
  );
`);

// Opportunistic index for the prune sweep done on every mint. Cheap insert
// on a few-row table but worth having so prune stays O(matched) not O(table).
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_pdf_tokens_expires ON pdf_tokens(expires)`); } catch {}
// Migration sentinel per CLAUDE.md §8 NEW DB TABLE RULE. pdf_tokens is brand
// new in PR #385; all four columns are in the CREATE TABLE above. If columns
// are added later (e.g., user_id for audit, content_type for non-PDF blobs),
// guard them with the ensure() pattern used by the qc_* tables below.
try { (sqlite.prepare(`PRAGMA table_info(pdf_tokens)`).all() as any[]); } catch {}

// Migration sentinels for two more post-grandfathered tables that shipped
// without their own ensure() blocks. All current columns are defined in the
// CREATE TABLE above; this anchor lets the audit script see migration was
// considered. Add ensure() rows here if new columns are introduced.
// backup_integrity_log.real_user_count: count of real (non-internal) users so
// QA/Playwright account churn (qa-*@veritaslabservices.com) does not false-trip
// the userCount integrity check. Legacy rows keep NULL, which backup.ts treats
// as "no real-user baseline yet" (no false alarm on the first post-deploy run).
try {
  const biCols = (sqlite.prepare(`PRAGMA table_info(backup_integrity_log)`).all() as any[]).map((c: any) => c.name);
  if (!biCols.includes("real_user_count")) {
    sqlite.exec(`ALTER TABLE backup_integrity_log ADD COLUMN real_user_count INTEGER`);
  }
  // backup_integrity_log.real_user_emails (2026-10-07, #70): JSON array of the
  // real-user emails at each run, so a decrease can NAME the account(s) that
  // disappeared and be matched against admin deletions in audit_log. Legacy
  // rows keep NULL (no names available for the first post-deploy comparison).
  if (!biCols.includes("real_user_emails")) {
    sqlite.exec(`ALTER TABLE backup_integrity_log ADD COLUMN real_user_emails TEXT`);
  }
} catch {}

// Off-site backup of the stored documents (Michael 2026-11-17, Leads Q10 = 2; server/fileBackup.ts). backup_files: each
// distinct file content uploaded to the bucket (files/sha256/<hex>), when it went up and the last run that saw it, which
// retention reads. backup_file_runs: one row per backup run or restore test, counts only.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS backup_files (
    sha256 TEXT PRIMARY KEY,
    size_bytes INTEGER NOT NULL,
    first_uploaded_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS backup_file_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    ok INTEGER NOT NULL DEFAULT 0,
    files INTEGER,
    bytes INTEGER,
    uploaded INTEGER,
    uploaded_bytes INTEGER,
    pruned INTEGER,
    manifest_key TEXT,
    detail_json TEXT,
    error TEXT
  );
`);
try {
  const bfCols = (sqlite.prepare(`PRAGMA table_info(backup_files)`).all() as any[]).map((c: any) => c.name);
  for (const [col, type] of [["size_bytes", "INTEGER NOT NULL DEFAULT 0"], ["first_uploaded_at", "TEXT NOT NULL DEFAULT ''"], ["last_seen_at", "TEXT NOT NULL DEFAULT ''"]] as const) {
    if (!bfCols.includes(col)) sqlite.exec(`ALTER TABLE backup_files ADD COLUMN ${col} ${type}`);
  }
  const brCols = (sqlite.prepare(`PRAGMA table_info(backup_file_runs)`).all() as any[]).map((c: any) => c.name);
  for (const [col, type] of [["finished_at", "TEXT"], ["files", "INTEGER"], ["bytes", "INTEGER"], ["uploaded", "INTEGER"], ["uploaded_bytes", "INTEGER"],
    ["pruned", "INTEGER"], ["manifest_key", "TEXT"], ["detail_json", "TEXT"], ["error", "TEXT"]] as const) {
    if (!brCols.includes(col)) sqlite.exec(`ALTER TABLE backup_file_runs ADD COLUMN ${col} ${type}`);
  }
} catch {}
try { (sqlite.prepare(`PRAGMA table_info(founding_lab_applications)`).all() as any[]); } catch {}

// VeritaQC PRAGMA-guarded ALTER migration blocks per CLAUDE.md §8 NEW DB TABLE
// RULE. Each block re-reads the live table's columns and adds anything that
// was introduced after a prior partial deploy. Pattern mirrors lab_members.
{
  const ensure = (tableName: string, col: string, sql: string) => {
    try {
      const cols = (sqlite.prepare(`PRAGMA table_info(${tableName})`).all() as any[]).map(c => c.name);
      if (!cols.includes(col)) { try { sqlite.exec(sql); } catch {} }
    } catch {}
  };
  ensure("qc_control_lots", "level",              "ALTER TABLE qc_control_lots ADD COLUMN level TEXT NOT NULL DEFAULT 'mid'");
  ensure("qc_control_lots", "manufacturer",       "ALTER TABLE qc_control_lots ADD COLUMN manufacturer TEXT");
  ensure("qc_control_lots", "mfr_sd_interval",    "ALTER TABLE qc_control_lots ADD COLUMN mfr_sd_interval INTEGER NOT NULL DEFAULT 2");
  ensure("qc_control_lots", "mfr_range_low",      "ALTER TABLE qc_control_lots ADD COLUMN mfr_range_low REAL");
  ensure("qc_control_lots", "mfr_range_high",     "ALTER TABLE qc_control_lots ADD COLUMN mfr_range_high REAL");
  ensure("qc_control_lots", "expiration_date",    "ALTER TABLE qc_control_lots ADD COLUMN expiration_date TEXT");
  ensure("qc_control_lots", "opened_date",        "ALTER TABLE qc_control_lots ADD COLUMN opened_date TEXT");
  // 2026-10-14 (St. Charles REQ-067): the date a control lot was taken out of use. opened_date is its
  // in-use date; out_of_use_date is stamped when the lot is retired (or replaced by a changeover).
  ensure("qc_control_lots", "out_of_use_date",    "ALTER TABLE qc_control_lots ADD COLUMN out_of_use_date TEXT");
  // The lab's day the lot was put on hold, while it is on hold (B12; server/qcRuns.ts lotNotInUse). Empty on a lot held before this.
  ensure("qc_control_lots", "held_date",          "ALTER TABLE qc_control_lots ADD COLUMN held_date TEXT");
  ensure("qc_control_lots", "status",             "ALTER TABLE qc_control_lots ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
  // prior_lot_id links a replacement lot to the lot it succeeds, forming a
  // per-(analyte, level) changeover chain. NULL = the first lot of a line.
  // SQLite cannot add a FK via ALTER; the column carries the reference and the
  // FK is declared in the CREATE TABLE for fresh boots.
  ensure("qc_control_lots", "prior_lot_id",        "ALTER TABLE qc_control_lots ADD COLUMN prior_lot_id INTEGER");
  // The manufacturer value sheet the mfr_* numbers came from, as printed on the insert (QCVS, 2026-12-02; server/qcLotValueSheet.ts).
  // A maker can revise the assigned values for the same lot; empty on a lot saved before reads "not recorded".
  ensure("qc_control_lots", "mfr_value_source",    "ALTER TABLE qc_control_lots ADD COLUMN mfr_value_source TEXT");

  ensure("qc_results", "instrument",              "ALTER TABLE qc_results ADD COLUMN instrument TEXT");
  ensure("qc_results", "run_time",                "ALTER TABLE qc_results ADD COLUMN run_time TEXT");
  ensure("qc_results", "operator_user_id",        "ALTER TABLE qc_results ADD COLUMN operator_user_id INTEGER");
  ensure("qc_results", "comment",                 "ALTER TABLE qc_results ADD COLUMN comment TEXT");
  ensure("qc_results", "accepted_for_reporting",  "ALTER TABLE qc_results ADD COLUMN accepted_for_reporting INTEGER NOT NULL DEFAULT 1");
  ensure("qc_results", "operator_staff_employee_id", "ALTER TABLE qc_results ADD COLUMN operator_staff_employee_id INTEGER");

  ensure("qc_rule_violations", "detail",              "ALTER TABLE qc_rule_violations ADD COLUMN detail TEXT");
  ensure("qc_rule_violations", "related_result_ids",  "ALTER TABLE qc_rule_violations ADD COLUMN related_result_ids TEXT");

  ensure("qc_corrective_actions", "qc_rule_violation_id", "ALTER TABLE qc_corrective_actions ADD COLUMN qc_rule_violation_id INTEGER");
  ensure("qc_corrective_actions", "status",                "ALTER TABLE qc_corrective_actions ADD COLUMN status TEXT NOT NULL DEFAULT 'open'");
  ensure("qc_corrective_actions", "follow_up_notes",       "ALTER TABLE qc_corrective_actions ADD COLUMN follow_up_notes TEXT");
  ensure("qc_corrective_actions", "nce_reference",         "ALTER TABLE qc_corrective_actions ADD COLUMN nce_reference TEXT");

  // Soft-delete (void) a QC result: wrong lot, wrong level, mis-keyed run. The
  // row stays for the audit trail but drops out of the chart, stats, Westgard
  // history, and the monthly review. voided_at != NULL means voided.
  ensure("qc_results", "voided_at",         "ALTER TABLE qc_results ADD COLUMN voided_at TEXT");
  ensure("qc_results", "voided_by_user_id", "ALTER TABLE qc_results ADD COLUMN voided_by_user_id INTEGER");
  ensure("qc_results", "void_reason",       "ALTER TABLE qc_results ADD COLUMN void_reason TEXT");

  // qc_result_notes is created complete above; these self-heal a partial table
  // and satisfy the "every CREATE TABLE has a matching ALTER migration" rule.
  ensure("qc_result_notes", "author_user_id",           "ALTER TABLE qc_result_notes ADD COLUMN author_user_id INTEGER");
  ensure("qc_result_notes", "author_staff_employee_id",  "ALTER TABLE qc_result_notes ADD COLUMN author_staff_employee_id INTEGER");
  ensure("qc_result_notes", "source",                    "ALTER TABLE qc_result_notes ADD COLUMN source TEXT NOT NULL DEFAULT 'console'");

  ensure("qc_period_reviews", "attestation_acknowledged", "ALTER TABLE qc_period_reviews ADD COLUMN attestation_acknowledged INTEGER NOT NULL DEFAULT 0");
  ensure("qc_period_reviews", "review_notes",             "ALTER TABLE qc_period_reviews ADD COLUMN review_notes TEXT");
  // Two-signature monthly QC review (MedStar): after the reviewer/technical
  // consultant files the attestation, the designated Medical Director co-signs.
  // Per-lab opt-in on labs.qc_md_cosign_required; the MD signoff lands here.
  ensure("qc_period_reviews", "md_signed_at",         "ALTER TABLE qc_period_reviews ADD COLUMN md_signed_at TEXT");
  ensure("qc_period_reviews", "md_signed_by_user_id", "ALTER TABLE qc_period_reviews ADD COLUMN md_signed_by_user_id INTEGER");
  ensure("qc_period_reviews", "md_signed_name",       "ALTER TABLE qc_period_reviews ADD COLUMN md_signed_name TEXT");
  // BUG-205: how the co-signature was made (S0's columns: 'password', or 'sso' and the hospital's name). A co-signature from
  // before has neither, and stays as it was.
  ensure("qc_period_reviews", "md_signed_with",          "ALTER TABLE qc_period_reviews ADD COLUMN md_signed_with TEXT");
  ensure("qc_period_reviews", "md_signed_with_provider", "ALTER TABLE qc_period_reviews ADD COLUMN md_signed_with_provider TEXT");
  ensure("labs", "qc_md_cosign_required",             "ALTER TABLE labs ADD COLUMN qc_md_cosign_required INTEGER NOT NULL DEFAULT 0");

  ensure("qc_rule_settings", "analyte",                    "ALTER TABLE qc_rule_settings ADD COLUMN analyte TEXT");

  // veritaqc_import_mappings: new in VeritaQC Import Phase A. All five
  // columns are in the CREATE TABLE above; ensure() block is the migration
  // anchor per CLAUDE.md §8.
  ensure("veritaqc_import_mappings", "study_level_name",
         "ALTER TABLE veritaqc_import_mappings ADD COLUMN study_level_name TEXT NOT NULL DEFAULT ''");
  ensure("veritaqc_import_mappings", "updated_at",
         "ALTER TABLE veritaqc_import_mappings ADD COLUMN updated_at TEXT NOT NULL DEFAULT (datetime('now'))");
  ensure("qc_rule_settings", "bias_consecutive_count",     "ALTER TABLE qc_rule_settings ADD COLUMN bias_consecutive_count INTEGER NOT NULL DEFAULT 10");
  ensure("qc_rule_settings", "trend_consecutive_count",    "ALTER TABLE qc_rule_settings ADD COLUMN trend_consecutive_count INTEGER NOT NULL DEFAULT 7");
  ensure("qc_rule_settings", "enabled_rules_json",         "ALTER TABLE qc_rule_settings ADD COLUMN enabled_rules_json TEXT NOT NULL DEFAULT '[\"1-2s\",\"1-3s\",\"2-2s\",\"R-4s\",\"4-1s\",\"N-x\",\"N-T\"]'");

  // Lab-established evaluation basis (2026-10-08, MedStar; server/qcBasis.ts).
  // The lab's own mean/SD for a lot, locked from its first establish_n accepted
  // runs or re-established by an owner/admin. The mfr_* columns keep the
  // manufacturer's published values as the reference and outer range.
  ensure("qc_control_lots", "lab_mean",                 "ALTER TABLE qc_control_lots ADD COLUMN lab_mean REAL");
  ensure("qc_control_lots", "lab_sd",                   "ALTER TABLE qc_control_lots ADD COLUMN lab_sd REAL");
  ensure("qc_control_lots", "lab_basis_n",              "ALTER TABLE qc_control_lots ADD COLUMN lab_basis_n INTEGER");
  ensure("qc_control_lots", "lab_basis_locked_at",      "ALTER TABLE qc_control_lots ADD COLUMN lab_basis_locked_at TEXT");
  ensure("qc_control_lots", "lab_basis_source",         "ALTER TABLE qc_control_lots ADD COLUMN lab_basis_source TEXT");
  ensure("qc_control_lots", "lab_basis_set_by_user_id", "ALTER TABLE qc_control_lots ADD COLUMN lab_basis_set_by_user_id INTEGER");
  // The numbers that judged each run, stored with the run for the audit trail.
  ensure("qc_results", "basis_mean",   "ALTER TABLE qc_results ADD COLUMN basis_mean REAL");
  ensure("qc_results", "basis_sd",     "ALTER TABLE qc_results ADD COLUMN basis_sd REAL");
  ensure("qc_results", "basis_source", "ALTER TABLE qc_results ADD COLUMN basis_source TEXT");
  // A re-score never deletes a flag (a corrective action may point at it); the
  // old row is marked superseded and every reader filters superseded_at IS NULL.
  ensure("qc_rule_violations", "superseded_at",     "ALTER TABLE qc_rule_violations ADD COLUMN superseded_at TEXT");
  ensure("qc_rule_violations", "superseded_reason", "ALTER TABLE qc_rule_violations ADD COLUMN superseded_reason TEXT");
  // Accepted runs a lot needs before the lab's own mean/SD replaces the
  // manufacturer's (per lab, optional per analyte).
  ensure("qc_rule_settings", "establish_n", "ALTER TABLE qc_rule_settings ADD COLUMN establish_n INTEGER NOT NULL DEFAULT 20");
  // How a lot is judged while it is still on the manufacturer's values:
  //   'westgard' = full Westgard rules against the manufacturer mean/SD
  //   'range'    = pass/fail on the manufacturer's published range only
  ensure("qc_rule_settings", "establishing_rules", "ALTER TABLE qc_rule_settings ADD COLUMN establishing_rules TEXT NOT NULL DEFAULT 'westgard'");
  // Per-analyzer QC trail (2026-10-08, St. Charles: "trace a QC failure,
  // corrective action, and resolution for a specific analyzer"). A run points at
  // its analyzer through the VeritaMap instrument id (the test-system id IQCP,
  // competency and verification already use); qc_results.instrument stays as
  // the display snapshot and the fallback for runs recorded before this.
  ensure("qc_results", "map_instrument_id", "ALTER TABLE qc_results ADD COLUMN map_instrument_id INTEGER");
  // Runs read from a file (B12, 2026-11-24; server/qcFileImport.ts): which import, the file's row (and, in a wide file,
  // its column), and the operator the file names, as text. operator_user_id stays empty: whoever imported didn't run it.
  ensure("qc_results", "import_id",       "ALTER TABLE qc_results ADD COLUMN import_id INTEGER");
  ensure("qc_results", "import_row",      "ALTER TABLE qc_results ADD COLUMN import_row INTEGER");
  ensure("qc_results", "import_column",   "ALTER TABLE qc_results ADD COLUMN import_column TEXT");
  ensure("qc_results", "import_operator", "ALTER TABLE qc_results ADD COLUMN import_operator TEXT");
  // 'import_undo' when the run was voided by taking its import back; empty when a person voided this run.
  ensure("qc_results", "void_source",     "ALTER TABLE qc_results ADD COLUMN void_source TEXT");
  // Close-out of a corrective action: what fixed it, who closed it, when.
  // Recorded once and never edited (it is part of the QC record).
  ensure("qc_corrective_actions", "resolution_notes",    "ALTER TABLE qc_corrective_actions ADD COLUMN resolution_notes TEXT");
  ensure("qc_corrective_actions", "resolved_by_user_id", "ALTER TABLE qc_corrective_actions ADD COLUMN resolved_by_user_id INTEGER");
  ensure("qc_corrective_actions", "resolved_by_name",    "ALTER TABLE qc_corrective_actions ADD COLUMN resolved_by_name TEXT");
  ensure("qc_corrective_actions", "resolved_at",         "ALTER TABLE qc_corrective_actions ADD COLUMN resolved_at TEXT");
}

// VeritaQC file import and sigma metric (B12, 2026-11-24; server/qcFileImport.ts, server/qcSigma.ts). The file itself is never
// kept: an import row holds its name, its SHA-256 and the row numbers that were left out.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS qc_file_imports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    file_name TEXT NOT NULL,
    file_sha256 TEXT NOT NULL,
    mapping_name TEXT,
    mapping_json TEXT NOT NULL,
    imported_by_user_id INTEGER NOT NULL,
    imported_by_name TEXT NOT NULL,
    imported_at TEXT NOT NULL,
    run_count INTEGER NOT NULL DEFAULT 0,
    duplicate_count INTEGER NOT NULL DEFAULT 0,
    unplaced_count INTEGER NOT NULL DEFAULT 0,
    duplicate_rows_json TEXT,
    unplaced_rows_json TEXT,
    undone_at TEXT,
    undone_by_user_id INTEGER,
    undone_by_name TEXT,
    undo_reason TEXT,
    undone_count INTEGER,
    FOREIGN KEY (lab_id) REFERENCES labs(id)
  );
  CREATE TABLE IF NOT EXISTS qc_import_mappings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    config_json TEXT NOT NULL,
    created_by_user_id INTEGER,
    updated_by_user_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (lab_id) REFERENCES labs(id)
  );
  CREATE TABLE IF NOT EXISTS qc_import_names (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    file_text TEXT NOT NULL,
    file_key TEXT NOT NULL,
    context_key TEXT NOT NULL DEFAULT '',
    context_label TEXT,
    target TEXT NOT NULL,
    map_instrument_id INTEGER,
    chosen_by_user_id INTEGER,
    chosen_by_name TEXT,
    chosen_at TEXT NOT NULL,
    FOREIGN KEY (lab_id) REFERENCES labs(id),
    UNIQUE(lab_id, kind, file_key, context_key)
  );
  CREATE TABLE IF NOT EXISTS qc_allowable_errors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    analyte TEXT NOT NULL,
    preset_label TEXT,
    percent REAL,
    units_value REAL,
    unit TEXT,
    set_by_user_id INTEGER,
    set_by_name TEXT,
    set_at TEXT NOT NULL,
    FOREIGN KEY (lab_id) REFERENCES labs(id),
    UNIQUE(lab_id, analyte)
  );
  CREATE TABLE IF NOT EXISTS qc_peer_means (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    control_lot_id INTEGER NOT NULL,
    peer_mean REAL NOT NULL,
    source_note TEXT,
    set_by_user_id INTEGER,
    set_by_name TEXT,
    set_at TEXT NOT NULL,
    FOREIGN KEY (lab_id) REFERENCES labs(id),
    FOREIGN KEY (control_lot_id) REFERENCES qc_control_lots(id),
    UNIQUE(lab_id, control_lot_id)
  );
`);
{
  const ensure = (table: string, have: any[], cols: ReadonlyArray<readonly [string, string]>) => {
    for (const [col, type] of cols) { try { if (!have.some((c) => c.name === col)) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`); } catch {} }
  };
  ensure("qc_file_imports", sqlite.prepare("PRAGMA table_info(qc_file_imports)").all() as any[], [["mapping_name", "TEXT"], ["duplicate_count", "INTEGER NOT NULL DEFAULT 0"],
    ["unplaced_count", "INTEGER NOT NULL DEFAULT 0"], ["duplicate_rows_json", "TEXT"], ["unplaced_rows_json", "TEXT"], ["undone_at", "TEXT"], ["undone_by_user_id", "INTEGER"],
    ["undone_by_name", "TEXT"], ["undo_reason", "TEXT"], ["undone_count", "INTEGER"]]);
  ensure("qc_import_mappings", sqlite.prepare("PRAGMA table_info(qc_import_mappings)").all() as any[], [["created_by_user_id", "INTEGER"], ["updated_by_user_id", "INTEGER"]]);
  ensure("qc_import_names", sqlite.prepare("PRAGMA table_info(qc_import_names)").all() as any[], [["context_key", "TEXT NOT NULL DEFAULT ''"], ["context_label", "TEXT"],
    ["map_instrument_id", "INTEGER"], ["chosen_by_user_id", "INTEGER"], ["chosen_by_name", "TEXT"]]);
  ensure("qc_allowable_errors", sqlite.prepare("PRAGMA table_info(qc_allowable_errors)").all() as any[], [["preset_label", "TEXT"], ["percent", "REAL"], ["units_value", "REAL"],
    ["unit", "TEXT"], ["set_by_user_id", "INTEGER"], ["set_by_name", "TEXT"]]);
  ensure("qc_peer_means", sqlite.prepare("PRAGMA table_info(qc_peer_means)").all() as any[], [["source_note", "TEXT"], ["set_by_user_id", "INTEGER"], ["set_by_name", "TEXT"]]);
}
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_qc_import_mappings_name ON qc_import_mappings(lab_id, name COLLATE NOCASE)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_qc_file_imports_lab ON qc_file_imports(lab_id, id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_qc_results_import ON qc_results(import_id)`); } catch {}

// VeritaQC indexes for the read paths Phase 1 will hit hardest.
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_qc_control_lots_lab ON qc_control_lots(lab_id, status)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_qc_results_lot_date ON qc_results(control_lot_id, result_date)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_qc_results_map_instrument ON qc_results(map_instrument_id, result_date)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_qc_results_lab_date ON qc_results(lab_id, result_date DESC)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_qc_rule_violations_result ON qc_rule_violations(qc_result_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_qc_corrective_actions_result ON qc_corrective_actions(qc_result_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_qc_period_reviews_lot_period ON qc_period_reviews(lab_id, control_lot_id, period_year, period_month)`); } catch {}

// ── VeritaQC rule settings (B12 part 2; server/qcRuleSets.ts, shared/qcRuleSets.ts) ──
//   qc_rule_versions     every set of QC rules a lab (analyte NULL) or one analyte has had: the rules, the day they apply from,
//                        why, who, and how they signed. Never updated or deleted; a change is a new row. kind 'start' is
//                        today's behaviour (every lab's first), 'change' a change, 'own' an analyte taking its own set,
//                        'lab' an analyte going back to the laboratory's (uses_lab = 1, no rules).
//   qc_rule_lock_events  the lock on a lab's QC rules, on and off, each signed by the director or a designee. The newest row is
//                        the state; none means unlocked. Signed rows of both keep how they were signed (signed_with 'password' or
//                        'sso', signed_with_provider), as S0's signature rows do.
//   qc_results.rule_version_id  the version whose rules judged the run (NULL: judged before rule settings). Never re-set.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS qc_rule_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    analyte TEXT,
    kind TEXT NOT NULL,
    uses_lab INTEGER NOT NULL DEFAULT 0,
    rules_json TEXT,
    changes_json TEXT NOT NULL DEFAULT '[]',
    effective_from TEXT NOT NULL,
    reason TEXT,
    note TEXT,
    changed_by_user_id INTEGER,
    changed_by_name TEXT,
    capacity TEXT,
    capacity_label TEXT,
    signed INTEGER NOT NULL DEFAULT 0,
    typed_signature TEXT,
    signed_with TEXT,
    signed_with_provider TEXT,
    delegation_id INTEGER,
    ip_address TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_qc_rule_versions_scope ON qc_rule_versions(lab_id, analyte, effective_from);

  CREATE TABLE IF NOT EXISTS qc_rule_lock_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    locked INTEGER NOT NULL,
    reason TEXT NOT NULL,
    changed_by_user_id INTEGER NOT NULL,
    changed_by_name TEXT,
    capacity TEXT NOT NULL,
    capacity_label TEXT NOT NULL,
    typed_signature TEXT NOT NULL,
    signed_with TEXT,
    signed_with_provider TEXT,
    delegation_id INTEGER,
    ip_address TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_qc_rule_lock_events_lab ON qc_rule_lock_events(lab_id, id);
`);
// One starting set per scope, so two first judgments at once can't make two (INSERT OR IGNORE in server/qcRuleSets.ts).
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_qc_rule_versions_start ON qc_rule_versions(lab_id, COALESCE(analyte, '')) WHERE kind = 'start'`); } catch {}
{
  // NEW DB TABLE RULE: an older live copy gets any missing columns.
  try {
    const have = (t: string) => (sqlite.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    const v = have("qc_rule_versions");
    for (const [c, t] of [["lab_id", "INTEGER"], ["analyte", "TEXT"], ["kind", "TEXT"], ["uses_lab", "INTEGER NOT NULL DEFAULT 0"], ["rules_json", "TEXT"],
      ["changes_json", "TEXT NOT NULL DEFAULT '[]'"], ["effective_from", "TEXT"], ["reason", "TEXT"], ["note", "TEXT"], ["changed_by_user_id", "INTEGER"],
      ["changed_by_name", "TEXT"], ["capacity", "TEXT"], ["capacity_label", "TEXT"], ["signed", "INTEGER NOT NULL DEFAULT 0"], ["typed_signature", "TEXT"],
      ["signed_with", "TEXT"], ["signed_with_provider", "TEXT"], ["delegation_id", "INTEGER"], ["ip_address", "TEXT"], ["created_at", "TEXT"]] as const) {
      if (!v.includes(c)) { try { sqlite.exec(`ALTER TABLE qc_rule_versions ADD COLUMN ${c} ${t}`); } catch {} }
    }
    const l = have("qc_rule_lock_events");
    for (const [c, t] of [["lab_id", "INTEGER"], ["locked", "INTEGER"], ["reason", "TEXT"], ["changed_by_user_id", "INTEGER"], ["changed_by_name", "TEXT"],
      ["capacity", "TEXT"], ["capacity_label", "TEXT"], ["typed_signature", "TEXT"], ["signed_with", "TEXT"], ["signed_with_provider", "TEXT"], ["delegation_id", "INTEGER"],
      ["ip_address", "TEXT"], ["created_at", "TEXT"]] as const) {
      if (!l.includes(c)) { try { sqlite.exec(`ALTER TABLE qc_rule_lock_events ADD COLUMN ${c} ${t}`); } catch {} }
    }
    if (!have("qc_results").includes("rule_version_id")) { try { sqlite.exec("ALTER TABLE qc_results ADD COLUMN rule_version_id INTEGER"); } catch {} }
  } catch {}
}

// ── VeritaLab extension: CMS-116 application drafts + state licensure registry ──
//
// Parking-lot #22 Phase 1 scaffolding. Two surfaces land alongside the
// existing certificate tracker:
//
//   1. cms116_drafts: per-lab draft of the federal CLIA application
//      (CMS Form 116). One draft per lab; updates overwrite the prior
//      draft. PDF generation is a follow-on phase; this table just
//      stores the field values so the lab can resume editing.
//
//   2. state_lab_licensure_registry: static reference table of per-state
//      (and DC) laboratory licensure authorities. Seeded read-only from
//      a follow-on data-author pass. Empty in this scaffold commit.
//      Rows describe the agency, the form URL, the fee, the renewal
//      cadence, and any notes. Lab-agnostic; one row per jurisdiction.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS cms116_drafts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    -- Form sections stored as JSON for forward-compat as CMS revises
    -- the form. Field naming follows the CMS-116 OMB section labels.
    section_i_json TEXT,        -- General Information
    section_ii_json TEXT,       -- Type of Certificate Requested
    section_iii_json TEXT,      -- Type of Laboratory
    section_iv_json TEXT,       -- Hours of Lab Testing
    section_v_json TEXT,        -- Multiple Sites
    section_vi_json TEXT,       -- Waived Testing
    section_vii_json TEXT,      -- PPM Procedures
    section_viii_json TEXT,     -- Non-Waived Testing
    section_ix_json TEXT,       -- Test Volume Estimate
    section_x_json TEXT,        -- Director Information
    director_signature_name TEXT,
    director_signature_date TEXT,
    status TEXT NOT NULL DEFAULT 'draft',  -- draft | submitted | issued
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(lab_id)
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_cms116_drafts_lab ON cms116_drafts(lab_id)`); } catch {}

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS state_lab_licensure_registry (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    -- USPS two-letter postal code (CA, NY, DC). Unique so each
    -- jurisdiction has at most one canonical row.
    state_code TEXT NOT NULL,
    state_name TEXT NOT NULL,
    -- "yes" if the state requires its own laboratory license beyond
    -- CLIA; "no" if CLIA alone is sufficient; "exempt" if the state is
    -- a CLIA-exempt state (NY, WA) where the state license substitutes
    -- for CLIA entirely.
    licensure_required TEXT NOT NULL DEFAULT 'no',
    authority_name TEXT,
    authority_url TEXT,
    application_form_name TEXT,
    application_form_url TEXT,
    fee_description TEXT,
    renewal_cadence TEXT,        -- annual | biennial | triennial | other
    notes TEXT,
    source_citation TEXT,        -- URL the row was sourced from
    last_verified TEXT,          -- YYYY-MM-DD; reauthor pass updates
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(state_code)
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_state_registry_code ON state_lab_licensure_registry(state_code)`); } catch {}

// Migration sentinels (no schema changes yet, but keeps the pattern in
// place per CLAUDE.md NEW DB TABLE RULE so the next ALTER lands cleanly).
{
  const cms116Cols = (sqlite.prepare("PRAGMA table_info(cms116_drafts)").all() as { name: string }[]).map((c) => c.name);
  void cms116Cols;
  const stateCols = (sqlite.prepare("PRAGMA table_info(state_lab_licensure_registry)").all() as { name: string }[]).map((c) => c.name);
  void stateCols;
}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_qc_rule_settings_lab ON qc_rule_settings(lab_id)`); } catch {}

// ── VeritaPolicy approval workflow extension (parking-lot policy-approval Phase 0) ──
// Functional mirror of MediaLab Document Control: upload, multi-step approval,
// 21 CFR Part 11 audit trail, employee read-and-attest, periodic reviews,
// version control. Nine new tables; this PR is schema only. UI, upload, and
// workflow engine ship in Phases 1+ as separate PRs.
//
// Lab scoping: tables that carry org-level state (manuals, documents,
// workflows, audit log) include lab_id. Per-document tables (versions,
// signoffs, attestations, review_reminders) are lab-scoped transitively
// through document_id -> policy_documents.lab_id.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_manuals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    -- e.g., "Chemistry", "Hematology", "Safety", "QA". Per-lab configurable.
    name TEXT NOT NULL,
    description TEXT,
    display_order INTEGER NOT NULL DEFAULT 0,
    archived_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    -- Sub-manuals: the manual this one sits inside (same lab), NULL = top level.
    parent_id INTEGER
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_manuals_lab ON policy_manuals(lab_id)`); } catch {}

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    -- Nullable so a freshly-uploaded policy can land in "unassigned"
    -- until the lab admin sorts it into a manual.
    manual_id INTEGER,
    title TEXT NOT NULL,
    description TEXT,
    -- FK to policy_versions.id; null on row creation, set after first
    -- version uploads. Avoids a circular foreign key dependency.
    current_version_id INTEGER,
    -- Lifecycle state machine: draft -> in_review -> approved -> expired -> archived.
    -- Rejection from review returns to draft with comment recorded in
    -- policy_signoffs.action='rejected'.
    status TEXT NOT NULL DEFAULT 'draft',
    -- The lab user who uploaded / owns the policy. Distinct from
    -- approvers in policy_signoffs.
    owner_user_id INTEGER NOT NULL,
    effective_date TEXT,
    next_review_date TEXT,
    review_interval_months INTEGER NOT NULL DEFAULT 24, -- biennial floor; the upload route overrides to 12 for annual-review states (MA). See server/policyReviewInterval.ts.
    -- FK to policy_approval_workflows.id; null means no workflow
    -- assigned yet (document sits in draft until workflow chosen).
    workflow_id INTEGER,
    archived_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_documents_lab ON policy_documents(lab_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_documents_manual ON policy_documents(manual_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_documents_status ON policy_documents(status)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_documents_next_review ON policy_documents(next_review_date)`); } catch {}

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL,
    -- Monotonically increasing per document. Server computes max+1 on upload.
    version_number INTEGER NOT NULL,
    -- Relative path under /data/policies/. Server resolves at I/O time so
    -- the volume mount path can change without rewriting rows.
    -- Format: <lab_id>/<document_id>/v<version_number>/document.<ext>
    file_path TEXT NOT NULL,
    file_format TEXT NOT NULL, -- 'docx' | 'pdf' | 'html'
    file_size_bytes INTEGER NOT NULL,
    -- SHA-256 of the file content at upload time. Used for tamper detection
    -- on download and for the signed_document_hash captured at signature.
    file_hash_sha256 TEXT NOT NULL,
    change_summary TEXT,
    -- 1 = major revision: its approval is restricted to the lab's designated
    -- Medical Director only (no owner/admin "or designee" fallback). 0 = normal.
    is_major_revision INTEGER NOT NULL DEFAULT 0,
    uploaded_by INTEGER NOT NULL,
    uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_versions_doc ON policy_versions(document_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_versions_hash ON policy_versions(file_hash_sha256)`); } catch {}

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_approval_workflows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    -- e.g., "Single LD approval", "TC then LD", "Author->TC->LD".
    name TEXT NOT NULL,
    description TEXT,
    -- One workflow per lab can be marked default; new documents auto-assign to it.
    is_default INTEGER NOT NULL DEFAULT 0,
    archived_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_workflows_lab ON policy_approval_workflows(lab_id)`); } catch {}

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_approval_steps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workflow_id INTEGER NOT NULL,
    -- 1-indexed ordering. Steps execute in order; each must be approved
    -- before the next becomes actionable.
    step_order INTEGER NOT NULL,
    step_name TEXT NOT NULL,
    -- Role-based routing: 'medical_director', 'technical_consultant',
    -- 'technical_supervisor', 'general_supervisor', 'any_view_only_seat',
    -- 'any_active_seat', 'specific_user'. When 'specific_user', the
    -- specific_user_id column is populated.
    required_role TEXT NOT NULL,
    specific_user_id INTEGER,
    -- If 0, the workflow blocks self-approval (owner cannot approve their
    -- own document). Most CLIA workflows want this.
    allow_self_approval INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_steps_workflow ON policy_approval_steps(workflow_id)`); } catch {}
// Michael 2026-11-04 (parity plan Phase 1 item 3): a step can go to "any one member of" a lab group (required_role 'group',
// approver_group_id in lab_groups). archived_at keeps a step someone already signed: approval history reads its name, so a
// changed or removed step that has signatures is retired, not overwritten or deleted.
for (const alterSql of [
  "ALTER TABLE policy_approval_steps ADD COLUMN approver_group_id INTEGER",
  "ALTER TABLE policy_approval_steps ADD COLUMN archived_at TEXT",
]) {
  try { sqlite.exec(alterSql); } catch {}
}

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_signoffs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL,
    version_id INTEGER NOT NULL,
    -- Nullable: out-of-band signoffs (e.g., a director signing without
    -- a workflow step assigned) still get recorded.
    workflow_step_id INTEGER,
    user_id INTEGER NOT NULL,
    -- 'approved' | 'rejected' | 'recused'. Recused means the assigned
    -- user has a conflict and the step needs reassignment.
    action TEXT NOT NULL,
    comment TEXT,
    -- The typed full name per 21 CFR Part 11 electronic signature
    -- (FDA Compliance Policy Guide 7153.17). Combined with password
    -- re-auth at signing time, this is the minimum CLIA-lab signature.
    typed_signature TEXT NOT NULL,
    -- SHA-256 of the document version at the moment of signing. Used
    -- to detect tampering after signature.
    signed_document_hash TEXT NOT NULL,
    ip_address TEXT,
    user_agent TEXT,
    signed_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_signoffs_doc ON policy_signoffs(document_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_signoffs_user ON policy_signoffs(user_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_signoffs_step ON policy_signoffs(workflow_step_id)`); } catch {}

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_attestations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL,
    -- The specific version the user attested to. Lets compliance reports
    -- show "Sarah attested to v3; current is v5 since 2026-04-10".
    version_id INTEGER NOT NULL,
    assigned_to_user_id INTEGER NOT NULL,
    assigned_by INTEGER NOT NULL,
    assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
    due_date TEXT,
    completed_at TEXT,
    -- SHA-256 at attest time. Mirror of policy_signoffs hash logic for
    -- non-repudiation: "I attested to this exact content."
    attested_document_hash TEXT,
    typed_signature TEXT,
    ip_address TEXT,
    user_agent TEXT,
    quiz_score INTEGER, -- 0-100 if attached quiz used; null otherwise
    quiz_total_questions INTEGER
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_attest_doc ON policy_attestations(document_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_attest_user ON policy_attestations(assigned_to_user_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_attest_pending ON policy_attestations(completed_at, due_date)`); } catch {}

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_review_reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL,
    -- The date the reminder should fire. Cron job (existing infra) reads
    -- rows where sent_at IS NULL and reminder_date <= today.
    reminder_date TEXT NOT NULL,
    sent_at TEXT,
    -- '30_day_warning' (30d before next_review_date), 'overdue' (past
    -- next_review_date), 'final' (60d past next_review_date).
    reminder_type TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_reminders_doc ON policy_review_reminders(document_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_reminders_pending ON policy_review_reminders(sent_at, reminder_date)`); } catch {}

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    -- Nullable: lab-level actions (e.g., "manual created") have no
    -- document. Document-level actions populate this FK.
    document_id INTEGER,
    user_id INTEGER NOT NULL,
    -- 'uploaded', 'viewed', 'edited', 'workflow_assigned', 'approved',
    -- 'rejected', 'attestation_assigned', 'attestation_completed',
    -- 'archived', 'restored', 'manual_created', 'manual_edited',
    -- 'workflow_created', 'workflow_edited'.
    action TEXT NOT NULL,
    -- JSON object with action-specific metadata (e.g., for 'approved':
    -- {workflow_step_id, comment}). Shape validated at write time.
    details TEXT,
    ip_address TEXT,
    user_agent TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_audit_lab ON policy_audit_log(lab_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_audit_doc ON policy_audit_log(document_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_audit_user ON policy_audit_log(user_id)`); } catch {}

// Per-policy discussion notes (2026-08-17). Free-form back-and-forth on a
// policy document among writer lab members, distinct from the formal
// approve/reject reason captured in policy_signoffs.comment. Notes are
// soft-deleted (deleted_at) so a removed note leaves a "note removed"
// tombstone and the record stays intact for the audit trail. Author is a
// lab member (users.id); Staff Portal participation is a later phase.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_document_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    document_id INTEGER NOT NULL,
    author_user_id INTEGER NOT NULL,
    -- Snapshot of the author's display name at post time, so the thread
    -- reads correctly even if the user is later renamed or removed.
    author_name TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    deleted_at TEXT,
    deleted_by_user_id INTEGER
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_notes_doc ON policy_document_notes(document_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_notes_lab ON policy_document_notes(lab_id)`); } catch {}
// New DB Table rule: ALTER migrations so a table that predates this block
// (partial deploy) still gains every column on the live server. A duplicate
// column on a fresh table throws and is swallowed, matching the file idiom.
for (const alterSql of [
  "ALTER TABLE policy_document_notes ADD COLUMN author_name TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE policy_document_notes ADD COLUMN created_at TEXT",
  "ALTER TABLE policy_document_notes ADD COLUMN deleted_at TEXT",
  "ALTER TABLE policy_document_notes ADD COLUMN deleted_by_user_id INTEGER",
]) {
  try { sqlite.exec(alterSql); } catch {}
}

// Per-study notes (2026-10-26, Michael: "a notes section where users can input their own notes to refer back to
// later"). Free-text working notes on a VeritaCheck study for the lab's own reference, same shape as
// policy_document_notes. Not part of the study record: never printed on the report, and adding one does not amend
// a signed study. Soft-deleted (deleted_at) so a removed note leaves a "note removed" tombstone.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS study_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    study_id INTEGER NOT NULL,
    author_user_id INTEGER NOT NULL,
    author_name TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    deleted_at TEXT,
    deleted_by_user_id INTEGER
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_study_notes_study ON study_notes(study_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_study_notes_lab ON study_notes(lab_id)`); } catch {}
for (const alterSql of [
  "ALTER TABLE study_notes ADD COLUMN author_name TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE study_notes ADD COLUMN created_at TEXT",
  "ALTER TABLE study_notes ADD COLUMN deleted_at TEXT",
  "ALTER TABLE study_notes ADD COLUMN deleted_by_user_id INTEGER",
]) {
  try { sqlite.exec(alterSql); } catch {}
}

// VeritaCheck file import (B14c, 2026-12-01; server/studyFileImport.ts). A laboratory's last column mapping for each import
// kind, and on the study the record of each file imported into it (name, kind, row counts, who and when; never the file).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritacheck_import_mappings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    import_kind TEXT NOT NULL,
    mapping_json TEXT NOT NULL,
    updated_by_user_id INTEGER,
    updated_by_name TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (lab_id) REFERENCES labs(id),
    UNIQUE(lab_id, import_kind)
  )
`);
{
  const have = (table: string) => (sqlite.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c) => c.name);
  const mappingCols = have("veritacheck_import_mappings");
  for (const [col, type] of [["updated_by_user_id", "INTEGER"], ["updated_by_name", "TEXT"]] as const) {
    if (!mappingCols.includes(col)) { try { sqlite.exec(`ALTER TABLE veritacheck_import_mappings ADD COLUMN ${col} ${type}`); } catch {} }
  }
  if (!have("studies").includes("file_imports")) { try { sqlite.exec("ALTER TABLE studies ADD COLUMN file_imports TEXT"); } catch {} }
}

// ── VeritaCheck laboratory acceptance criteria (B14a; server/labAcceptanceCriteria.ts, shared/labAcceptanceCriteria.ts) ──
//   lab_acceptance_criteria          one row per analyte a laboratory changed or added; an analyte with no row is its CLIA default.
//                                    The limits in the shapes studies already use (tea_* the dual criterion: tea_value a fraction
//                                    when tea_is_percentage, else the number in tea_unit; precision CV or SD; bias percent or units;
//                                    LoQ CV %; agreement %), and the source the lab names.
//   lab_acceptance_criteria_history  every change, back to default, removal, lock and unlock (before and after as JSON with text).
//   labs.acceptance_criteria_locked  the lock; studies.criterion_override_* a study saved under the lock with another value, and
//   studies.lab_criterion_analyte the list analyte it was checked against.
//   study_protocol_deviations        (part 3) protocol deviations recorded on a study (server/studyProtocolDeviations.ts).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS lab_acceptance_criteria (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    analyte TEXT NOT NULL,
    analyte_key TEXT NOT NULL,
    preset_label TEXT,
    tea_value REAL,
    tea_is_percentage INTEGER,
    tea_unit TEXT,
    tea_abs_floor REAL,
    tea_abs_unit TEXT,
    precision_kind TEXT,
    precision_value REAL,
    precision_unit TEXT,
    bias_value REAL,
    bias_is_percentage INTEGER,
    bias_unit TEXT,
    loq_cv_pct REAL,
    agreement_pct REAL,
    semiquant_within_one_pct REAL,
    source TEXT,
    updated_by_user_id INTEGER,
    updated_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (lab_id) REFERENCES labs(id)
  );
  CREATE TABLE IF NOT EXISTS lab_acceptance_criteria_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    analyte TEXT,
    action TEXT NOT NULL,
    before_json TEXT,
    after_json TEXT,
    changed_by_user_id INTEGER,
    changed_by_name TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (lab_id) REFERENCES labs(id)
  );
  CREATE INDEX IF NOT EXISTS idx_lab_acceptance_criteria_history_lab ON lab_acceptance_criteria_history(lab_id, id);

  -- B14a part 3 (server/studyProtocolDeviations.ts): a protocol deviation recorded on a study. A record only; no verdict reads
  -- it. carried_from_id names the original study's row an amendment copied it from.
  CREATE TABLE IF NOT EXISTS study_protocol_deviations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    study_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    kind_other TEXT,
    done_instead TEXT NOT NULL,
    justification TEXT NOT NULL,
    recorded_by_user_id INTEGER,
    recorded_by_name TEXT,
    recorded_at TEXT NOT NULL,
    carried_from_id INTEGER,
    FOREIGN KEY (lab_id) REFERENCES labs(id)
  );
  CREATE INDEX IF NOT EXISTS idx_study_protocol_deviations_study ON study_protocol_deviations(study_id);
`);
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_lab_acceptance_criteria_key ON lab_acceptance_criteria(lab_id, analyte_key)`); } catch {}
{
  // NEW DB TABLE RULE: an older live copy gets any missing columns.
  try {
    const add = (t: string, info: { name: string }[], cols: Array<[string, string]>) => {
      const got = info.map((c) => c.name);
      for (const [c, ddl] of cols) if (!got.includes(c)) { try { sqlite.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${ddl}`); } catch {} }
    };
    add("lab_acceptance_criteria", sqlite.prepare("PRAGMA table_info(lab_acceptance_criteria)").all() as { name: string }[], [["lab_id", "INTEGER"], ["analyte", "TEXT"], ["analyte_key", "TEXT"], ["preset_label", "TEXT"], ["tea_value", "REAL"],
      ["tea_is_percentage", "INTEGER"], ["tea_unit", "TEXT"], ["tea_abs_floor", "REAL"], ["tea_abs_unit", "TEXT"], ["precision_kind", "TEXT"],
      ["precision_value", "REAL"], ["precision_unit", "TEXT"], ["bias_value", "REAL"], ["bias_is_percentage", "INTEGER"], ["bias_unit", "TEXT"],
      ["loq_cv_pct", "REAL"], ["agreement_pct", "REAL"], ["semiquant_within_one_pct", "REAL"], ["source", "TEXT"], ["updated_by_user_id", "INTEGER"], ["updated_at", "TEXT"], ["created_at", "TEXT"]]);
    add("lab_acceptance_criteria_history", sqlite.prepare("PRAGMA table_info(lab_acceptance_criteria_history)").all() as { name: string }[], [["lab_id", "INTEGER"], ["analyte", "TEXT"], ["action", "TEXT"], ["before_json", "TEXT"], ["after_json", "TEXT"],
      ["changed_by_user_id", "INTEGER"], ["changed_by_name", "TEXT"], ["created_at", "TEXT"]]);
    add("labs", sqlite.prepare("PRAGMA table_info(labs)").all() as { name: string }[], [["acceptance_criteria_locked", "INTEGER NOT NULL DEFAULT 0"], ["acceptance_criteria_locked_at", "TEXT"], ["acceptance_criteria_locked_by_user_id", "INTEGER"]]);
    add("study_protocol_deviations", sqlite.prepare("PRAGMA table_info(study_protocol_deviations)").all() as { name: string }[], [["lab_id", "INTEGER"], ["study_id", "INTEGER"],
      ["kind", "TEXT"], ["kind_other", "TEXT"], ["done_instead", "TEXT"], ["justification", "TEXT"], ["recorded_by_user_id", "INTEGER"], ["recorded_by_name", "TEXT"],
      ["recorded_at", "TEXT"], ["carried_from_id", "INTEGER"]]);
    add("studies", sqlite.prepare("PRAGMA table_info(studies)").all() as { name: string }[], [["lab_criterion_analyte", "TEXT"], ["lab_criterion_used", "TEXT"], ["criterion_override_reason", "TEXT"], ["criterion_override_at", "TEXT"],
      ["criterion_override_by_user_id", "INTEGER"], ["criterion_override_by_name", "TEXT"], ["criterion_override_lab_value", "TEXT"]]);
  } catch {}
}

// ── VeritaCheck laboratory acceptance rules (B26; server/labAcceptanceRules.ts, shared/labAcceptanceRules.ts) ──
//   lab_acceptance_rules    a rule a laboratory adds to its acceptance criteria: study type, analyte (NULL = every analyte of the
//                           type), a statistic the study type already calculates (param: the level or decision point it needs),
//                           comparison (at_most, at_least, between) with low and high, name, source. removed_at when taken off the
//                           list; the row stays. Changes go in lab_acceptance_criteria_history (B14a) and the VeritaCheck audit row.
//   studies.lab_rules_json  the rules in force when the study was last saved, with any set aside for it (NULL: none, which is every
//                           study saved before rules existed; those read exactly as before).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS lab_acceptance_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    study_type TEXT NOT NULL,
    analyte TEXT,
    analyte_key TEXT,
    statistic TEXT NOT NULL,
    param REAL,
    comparison TEXT NOT NULL,
    low REAL,
    high REAL,
    name TEXT NOT NULL,
    source TEXT,
    created_by_user_id INTEGER,
    created_at TEXT NOT NULL,
    updated_by_user_id INTEGER,
    updated_at TEXT,
    removed_at TEXT,
    removed_by_user_id INTEGER,
    FOREIGN KEY (lab_id) REFERENCES labs(id)
  );
  CREATE INDEX IF NOT EXISTS idx_lab_acceptance_rules_lab ON lab_acceptance_rules(lab_id, study_type);
`);
{
  // NEW DB TABLE RULE: an older live copy gets any missing columns.
  try {
    const have = (t: string) => (sqlite.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    const cols: Array<[string, string]> = [["lab_id", "INTEGER"], ["study_type", "TEXT"], ["analyte", "TEXT"], ["analyte_key", "TEXT"], ["statistic", "TEXT"],
      ["param", "REAL"], ["comparison", "TEXT"], ["low", "REAL"], ["high", "REAL"], ["name", "TEXT"], ["source", "TEXT"], ["created_by_user_id", "INTEGER"],
      ["created_at", "TEXT"], ["updated_by_user_id", "INTEGER"], ["updated_at", "TEXT"], ["removed_at", "TEXT"], ["removed_by_user_id", "INTEGER"]];
    const got = have("lab_acceptance_rules");
    for (const [c, ddl] of cols) if (!got.includes(c)) { try { sqlite.exec(`ALTER TABLE lab_acceptance_rules ADD COLUMN ${c} ${ddl}`); } catch {} }
    if (!have("studies").includes("lab_rules_json")) { try { sqlite.exec("ALTER TABLE studies ADD COLUMN lab_rules_json TEXT"); } catch {} }
  } catch {}
}

// ── VeritaCheck edit history (B33, 2026-12-07; server/studyEditHistory.ts) ──
//   From this release on, each save of a study before signing writes one audit_log row (entity_type 'study_edit') listing every
//   field and data point it changed, before and after. studies.edits_listed_from is the moment that began for a study saved
//   before it: stamped once, on every row there is when the column is added (the release reaching this database), and never on a
//   study made later (NULL: every edit since it was made is listed). The change history prints "Edits before <date> were not
//   recorded one by one." for a stamped study.
{
  try {
    const cols = (sqlite.prepare("PRAGMA table_info(studies)").all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes("edits_listed_from")) {
      sqlite.exec("ALTER TABLE studies ADD COLUMN edits_listed_from TEXT");
      sqlite.prepare("UPDATE studies SET edits_listed_from = ?").run(new Date().toISOString());
    }
  } catch {}
}

// Per-manual (department) approver mapping (#39 MediaLab parity). Lets a lab
// say "only the Microbiology lab director approves Microbiology policies": when
// a document in a given manual reaches a workflow step requiring a role, and
// this table holds any approver(s) for (manual_id, required_role), eligibility
// NARROWS to exactly those users for that manual. With no mapping, the workflow
// step's generic role rule applies unchanged. One row per (manual, role, user);
// several users may share a (manual, role).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_manual_approvers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    manual_id INTEGER NOT NULL,
    -- One of the workflow-step role tokens: medical_director,
    -- technical_consultant, technical_supervisor, general_supervisor,
    -- clinical_consultant, any_active_seat. (specific_user steps are already
    -- user-scoped and are not overridden here.)
    required_role TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_policy_manual_approvers ON policy_manual_approvers(lab_id, manual_id, required_role, user_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_manual_approvers_lookup ON policy_manual_approvers(manual_id, required_role)`); } catch {}
// New DB Table rule: ALTER migrations for a table predating this block.
for (const alterSql of [
  "ALTER TABLE policy_manual_approvers ADD COLUMN created_by INTEGER",
  "ALTER TABLE policy_manual_approvers ADD COLUMN created_at TEXT",
]) {
  try { sqlite.exec(alterSql); } catch {}
}

// Cross-policy links (#39 MediaLab parity). One policy document references
// another so a surveyor can click through related SOPs (e.g. a bench SOP that
// points to the specimen-rejection policy). Directed: from_document_id ->
// to_document_id; the viewer shows both outgoing ("References") and incoming
// ("Referenced by"). Both docs live in the same lab.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_document_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    from_document_id INTEGER NOT NULL,
    to_document_id INTEGER NOT NULL,
    note TEXT,
    created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_policy_document_links ON policy_document_links(lab_id, from_document_id, to_document_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_document_links_from ON policy_document_links(from_document_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_document_links_to ON policy_document_links(to_document_id)`); } catch {}
for (const alterSql of [
  "ALTER TABLE policy_document_links ADD COLUMN note TEXT",
  "ALTER TABLE policy_document_links ADD COLUMN created_by INTEGER",
  "ALTER TABLE policy_document_links ADD COLUMN created_at TEXT",
]) {
  try { sqlite.exec(alterSql); } catch {}
}

// Customizable review-reminder email templates (#39 MediaLab parity). One row
// per (lab, reminder_type); absent = use the built-in default. reminder_type is
// one of '30_day_warning' | 'overdue' | 'final'.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_email_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    reminder_type TEXT NOT NULL,
    subject TEXT NOT NULL,
    body_html TEXT NOT NULL,
    updated_by INTEGER,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_policy_email_templates ON policy_email_templates(lab_id, reminder_type)`); } catch {}
for (const alterSql of [
  "ALTER TABLE policy_email_templates ADD COLUMN updated_by INTEGER",
  "ALTER TABLE policy_email_templates ADD COLUMN updated_at TEXT",
]) {
  try { sqlite.exec(alterSql); } catch {}
}

// Approval-workflow delegation (#39 MediaLab parity). When a reviewer is out,
// they (or an owner/admin) name a temporary designate who INHERITS the
// reviewer's approval eligibility for a date window. The delegate never gains a
// role the delegator lacks; eligibility is resolved by re-running the delegator
// through canUserApproveStep (see canUserApproveStepDelegated / delegatorsFor in
// veritapolicyApproval.ts). required_role NULL = every role the delegator holds;
// manual_id NULL = every manual. Dates are lab-local YYYY-MM-DD, window
// inclusive. revoked_at set = delegation no longer in force.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_approval_delegations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    from_user_id INTEGER NOT NULL,
    to_user_id INTEGER NOT NULL,
    required_role TEXT,
    manual_id INTEGER,
    starts_on TEXT NOT NULL,
    ends_on TEXT NOT NULL,
    note TEXT,
    created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    revoked_at TEXT
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_approval_delegations_to ON policy_approval_delegations(lab_id, to_user_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_approval_delegations_from ON policy_approval_delegations(lab_id, from_user_id)`); } catch {}
// New DB Table rule: ALTER migrations so a prod DB that predates this block
// gains the columns (table created above on fresh boots; ALTERs no-op there).
for (const alterSql of [
  "ALTER TABLE policy_approval_delegations ADD COLUMN required_role TEXT",
  "ALTER TABLE policy_approval_delegations ADD COLUMN manual_id INTEGER",
  "ALTER TABLE policy_approval_delegations ADD COLUMN note TEXT",
  "ALTER TABLE policy_approval_delegations ADD COLUMN created_by INTEGER",
  "ALTER TABLE policy_approval_delegations ADD COLUMN created_at TEXT",
  "ALTER TABLE policy_approval_delegations ADD COLUMN revoked_at TEXT",
]) {
  try { sqlite.exec(alterSql); } catch {}
}

// Phase 8 — surveyor public-link table. Lab owner generates a signed
// URL a surveyor can use to browse approved policies without an
// account. Auto-expires; lab admin can revoke at any time.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_surveyor_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    -- Random UUID stored as canonical text. The token is what appears
    -- in the public URL; non-guessable.
    token TEXT NOT NULL UNIQUE,
    -- Optional human label so the admin can keep multiple links
    -- straight (e.g., "CAP visit Q3 2026").
    label TEXT,
    created_by INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    -- Audit metrics for "did the surveyor actually use it?" reporting.
    use_count INTEGER NOT NULL DEFAULT 0,
    last_used_at TEXT
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_surveyor_links_lab ON policy_surveyor_links(lab_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_surveyor_links_token ON policy_surveyor_links(token)`); } catch {}

// VeritaDC documents linked to a VeritaScan checklist item and to a VeritaResponse finding (B8, 2026-11-24;
// server/inspectionLinks.ts). A link names the document, never a version. document_id carries no declared reference, as
// policy_share_links and the document's other children don't: deleting a document clears its links in the route, and every
// read joins the document, so a link to one that is gone shows nothing.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritascan_item_policy_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    checklist_item_id INTEGER NOT NULL,
    document_id INTEGER NOT NULL,
    linked_by_user_id INTEGER,
    linked_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(lab_id, checklist_item_id, document_id)
  );
  CREATE TABLE IF NOT EXISTS finding_policy_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    finding_id INTEGER NOT NULL,
    document_id INTEGER NOT NULL,
    linked_by_user_id INTEGER,
    linked_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(finding_id, document_id),
    FOREIGN KEY (finding_id) REFERENCES findings(id)
  );
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(veritascan_item_policy_links)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [["lab_id", "INTEGER"], ["checklist_item_id", "INTEGER"], ["document_id", "INTEGER"], ["linked_by_user_id", "INTEGER"], ["linked_at", "TEXT"]] as const) {
    if (!cols.includes(col)) sqlite.exec(`ALTER TABLE veritascan_item_policy_links ADD COLUMN ${col} ${ddl}`);
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_veritascan_item_policy_links_document ON veritascan_item_policy_links(lab_id, document_id)"); } catch {}
}
{
  const cols = (sqlite.prepare("PRAGMA table_info(finding_policy_links)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [["lab_id", "INTEGER"], ["finding_id", "INTEGER"], ["document_id", "INTEGER"], ["linked_by_user_id", "INTEGER"], ["linked_at", "TEXT"]] as const) {
    if (!cols.includes(col)) sqlite.exec(`ALTER TABLE finding_policy_links ADD COLUMN ${col} ${ddl}`);
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_finding_policy_links_document ON finding_policy_links(lab_id, document_id)"); } catch {}
}

// Files attached directly to a VeritaScan checklist item (B21, Michael 2026-12-02 option 1; server/veritascanItemFiles.ts). Stored
// as VeritaMaintain keeps a service report (equipment_files): the bytes in the row, so the database copies carry them and "Download
// all of this lab's records" writes them to Files/. Like a linked document it belongs to the lab's checklist item, so every scan of
// the lab shows it. hipaa_acknowledged / hipaa_ack_at are the uploader's no-patient-information confirmation, as on the system
// repository's upload. A removed file keeps its row and loses its bytes. lab_id carries no declared reference, as
// veritascan_item_policy_links and equipment_files don't.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritascan_item_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    checklist_item_id INTEGER NOT NULL,
    original_filename TEXT NOT NULL,
    mime_type TEXT,
    file_size INTEGER,
    file_data BLOB,
    hipaa_acknowledged INTEGER NOT NULL DEFAULT 0,
    hipaa_ack_at TEXT,
    uploaded_by_user_id INTEGER,
    uploaded_by_name TEXT,
    uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
    removed_at TEXT,
    removed_by_user_id INTEGER,
    removed_by_name TEXT,
    removal_reason TEXT
  );
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(veritascan_item_files)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [["checklist_item_id", "INTEGER"], ["original_filename", "TEXT"], ["mime_type", "TEXT"], ["file_size", "INTEGER"], ["file_data", "BLOB"],
    ["hipaa_acknowledged", "INTEGER NOT NULL DEFAULT 0"], ["hipaa_ack_at", "TEXT"], ["uploaded_by_user_id", "INTEGER"], ["uploaded_by_name", "TEXT"], ["uploaded_at", "TEXT"],
    ["removed_at", "TEXT"], ["removed_by_user_id", "INTEGER"], ["removed_by_name", "TEXT"], ["removal_reason", "TEXT"]] as const) {
    if (!cols.includes(col)) sqlite.exec(`ALTER TABLE veritascan_item_files ADD COLUMN ${col} ${ddl}`);
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_veritascan_item_files_item ON veritascan_item_files(lab_id, checklist_item_id)"); } catch {}
}

// Shared files in a health system's leadership location (Michael 2026-12-23; server/leadershipLocation.ts): what the system's
// leadership hands Veritas, such as a PT provider's download for every facility. Bytes in the row, as equipment_files and
// veritascan_item_files keep them; a removal keeps the row with who, when and why and drops the bytes. lab_id carries no declared
// reference, as veritascan_item_files doesn't; the orphan-lab purge clears it by name.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS lab_shared_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    original_filename TEXT NOT NULL,
    file_format TEXT,
    mime_type TEXT,
    file_size INTEGER,
    sha256 TEXT,
    file_data BLOB,
    note TEXT,
    hipaa_acknowledged INTEGER NOT NULL DEFAULT 0,
    hipaa_ack_at TEXT,
    uploaded_by_user_id INTEGER,
    uploaded_by_name TEXT,
    uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
    removed_at TEXT,
    removed_by_user_id INTEGER,
    removed_by_name TEXT,
    removal_reason TEXT
  );
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(lab_shared_files)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [["original_filename", "TEXT"], ["file_format", "TEXT"], ["mime_type", "TEXT"], ["file_size", "INTEGER"], ["sha256", "TEXT"],
    ["file_data", "BLOB"], ["note", "TEXT"], ["hipaa_acknowledged", "INTEGER NOT NULL DEFAULT 0"], ["hipaa_ack_at", "TEXT"], ["uploaded_by_user_id", "INTEGER"],
    ["uploaded_by_name", "TEXT"], ["uploaded_at", "TEXT"], ["removed_at", "TEXT"], ["removed_by_user_id", "INTEGER"], ["removed_by_name", "TEXT"],
    ["removal_reason", "TEXT"]] as const) {
    if (!cols.includes(col)) sqlite.exec(`ALTER TABLE lab_shared_files ADD COLUMN ${col} ${ddl}`);
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_lab_shared_files_lab ON lab_shared_files(lab_id, id)"); } catch {}
}

// A lab's reviewed marks on our changes to built-in VeritaScan items (B32, owner direction 2026-12-07; shared/
// veritaScanItemChanges.ts, server/veritascanItemChanges.ts): one row per lab and change, with who marked it and when. The
// change itself ships with the build; only the lab's review is stored. lab_id carries no declared reference, as
// veritascan_item_files doesn't; the orphan-lab purge clears it by name.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS veritascan_item_change_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    change_id TEXT NOT NULL,
    item_id INTEGER NOT NULL,
    reviewed_by_user_id INTEGER,
    reviewed_by_name TEXT,
    reviewed_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(veritascan_item_change_reviews)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [["change_id", "TEXT"], ["item_id", "INTEGER"], ["reviewed_by_user_id", "INTEGER"], ["reviewed_by_name", "TEXT"], ["reviewed_at", "TEXT"]] as const) {
    if (!cols.includes(col)) sqlite.exec(`ALTER TABLE veritascan_item_change_reviews ADD COLUMN ${col} ${ddl}`);
  }
  try { sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_veritascan_item_change_reviews_lab ON veritascan_item_change_reviews(lab_id, change_id)"); } catch {}
}

// VeritaDC share link for ONE document (Michael 2026-11-09; server/policyShareLinks.ts): anyone with the token reads that
// document's current approved version without signing in, for example nursing reading the specimen collection manual.
// The row never names a version: every read looks up the document's current version. Revoking keeps the row.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_share_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    document_id INTEGER NOT NULL,
    token TEXT NOT NULL UNIQUE,
    label TEXT,
    created_by INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    revoked_at TEXT,
    revoked_by INTEGER,
    view_count INTEGER NOT NULL DEFAULT 0,
    last_viewed_at TEXT
  )
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(policy_share_links)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [
    ["lab_id", "INTEGER"],
    ["document_id", "INTEGER"],
    ["token", "TEXT"],
    ["label", "TEXT"],
    ["created_by", "INTEGER"],
    ["created_at", "TEXT"],
    ["revoked_at", "TEXT"],
    ["revoked_by", "INTEGER"],
    ["view_count", "INTEGER NOT NULL DEFAULT 0"],
    ["last_viewed_at", "TEXT"],
  ] as const) {
    if (!cols.includes(col)) sqlite.exec(`ALTER TABLE policy_share_links ADD COLUMN ${col} ${ddl}`);
  }
}
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_policy_share_links_token ON policy_share_links(token)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_share_links_doc ON policy_share_links(lab_id, document_id)`); } catch {}

// VeritaDC change requests (B31, 2026-12-07; server/policyChangeRequests.ts, shared/policyChangeRequests.ts). Anyone who can read an
// approved document asks for a change; an editor accepts or declines it (decision_note holds the reason); a new version records
// the requests it answers (answered_by_version_id), and approving that version makes them done. `number` counts within the lab.
// requested_by and the document carry no declared reference, as policy_share_links don't: deleting a document clears its requests
// in the route, and every read joins the document.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_change_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    document_id INTEGER NOT NULL,
    number INTEGER NOT NULL,
    version_id INTEGER,
    section TEXT,
    what TEXT NOT NULL,
    why TEXT NOT NULL,
    requested_by INTEGER NOT NULL,
    requester_name TEXT,
    via_staff_login INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'open',
    decided_by INTEGER,
    decided_at TEXT,
    decision_note TEXT,
    answered_by_version_id INTEGER,
    answered_at TEXT,
    answered_by INTEGER,
    done_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(policy_change_requests)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [
    ["lab_id", "INTEGER"],
    ["document_id", "INTEGER"],
    ["number", "INTEGER"],
    ["version_id", "INTEGER"],
    ["section", "TEXT"],
    ["what", "TEXT"],
    ["why", "TEXT"],
    ["requested_by", "INTEGER"],
    ["requester_name", "TEXT"],
    ["via_staff_login", "INTEGER NOT NULL DEFAULT 0"],
    ["status", "TEXT NOT NULL DEFAULT 'open'"],
    ["decided_by", "INTEGER"],
    ["decided_at", "TEXT"],
    ["decision_note", "TEXT"],
    ["answered_by_version_id", "INTEGER"],
    ["answered_at", "TEXT"],
    ["answered_by", "INTEGER"],
    ["done_at", "TEXT"],
    ["created_at", "TEXT"],
    ["updated_at", "TEXT"],
  ] as const) {
    if (!cols.includes(col)) sqlite.exec(`ALTER TABLE policy_change_requests ADD COLUMN ${col} ${ddl}`);
  }
}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_change_requests_doc ON policy_change_requests(lab_id, document_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_change_requests_status ON policy_change_requests(lab_id, status)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_change_requests_version ON policy_change_requests(answered_by_version_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_change_requests_person ON policy_change_requests(requested_by, created_at)`); } catch {}

// VeritaDC email notices (B13; server/policyNotices.ts). policy_approval_notices: one row per person told that a document's
// approval step is theirs, once per submission per step (submission_id is the submit's policy_audit_log id; for_user_id is the
// reviewer a delegate stands in for). policy_sign_notices: one row per lab on each weekly read-and-sign email; a person's newest
// row in any lab holds the 7 days. Both are written before the email goes, so a failed send never becomes a second email.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_approval_notices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    document_id INTEGER NOT NULL,
    version_id INTEGER,
    step_id INTEGER NOT NULL,
    submission_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    for_user_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    sent_at TEXT,
    error TEXT
  )
`);
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_sign_notices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    owed_documents INTEGER NOT NULL DEFAULT 0,
    owned_documents INTEGER NOT NULL DEFAULT 0,
    claimed_at TEXT,
    sent_at TEXT,
    error TEXT
  )
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(policy_approval_notices)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [
    ["lab_id", "INTEGER"], ["document_id", "INTEGER"], ["version_id", "INTEGER"], ["step_id", "INTEGER"], ["submission_id", "INTEGER"],
    ["user_id", "INTEGER"], ["for_user_id", "INTEGER"], ["created_at", "TEXT"], ["sent_at", "TEXT"], ["error", "TEXT"],
  ] as const) {
    if (!cols.includes(col)) sqlite.exec(`ALTER TABLE policy_approval_notices ADD COLUMN ${col} ${ddl}`);
  }
}
{
  const cols = (sqlite.prepare("PRAGMA table_info(policy_sign_notices)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [
    ["lab_id", "INTEGER"], ["user_id", "INTEGER"], ["owed_documents", "INTEGER NOT NULL DEFAULT 0"], ["owned_documents", "INTEGER NOT NULL DEFAULT 0"],
    ["claimed_at", "TEXT"], ["sent_at", "TEXT"], ["error", "TEXT"],
  ] as const) {
    if (!cols.includes(col)) sqlite.exec(`ALTER TABLE policy_sign_notices ADD COLUMN ${col} ${ddl}`);
  }
}
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_policy_approval_notices ON policy_approval_notices(document_id, submission_id, step_id, user_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_approval_notices_lab ON policy_approval_notices(lab_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_sign_notices_user ON policy_sign_notices(user_id, claimed_at)`); } catch {}

// One controlled procedure for several laboratories (B1; server/policySharedDocuments.ts). The master is an ordinary VeritaDC
// document in the organization's repository lab. policy_shared_copies: one row per laboratory it was sent to, pointing at that
// laboratory's own VeritaDC document (document_id is NULL once the laboratory deletes it). policy_shared_versions: which of that
// document's versions came from which master version. policy_addenda: a laboratory's own addendum, itself a VeritaDC document.
// Nothing here holds an approval or a signature: those stay in policy_signoffs, on each laboratory's own document.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_shared_copies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    organization_id INTEGER NOT NULL,
    master_lab_id INTEGER NOT NULL,
    master_document_id INTEGER NOT NULL,
    -- As they read when last received, so a laboratory's record still says where it came from when the master is gone.
    master_title TEXT,
    master_doc_number TEXT,
    lab_id INTEGER NOT NULL,
    document_id INTEGER,
    -- 'following' | 'declined' | 'own_copy'
    status TEXT NOT NULL DEFAULT 'following',
    sent_by INTEGER NOT NULL,
    sent_at TEXT NOT NULL DEFAULT (datetime('now')),
    -- A newer approved master version that hasn't become a draft here yet, because one is already open.
    waiting_master_version_id INTEGER,
    waiting_master_label TEXT,
    waiting_since TEXT,
    declined_master_version_id INTEGER,
    declined_label TEXT,
    declined_reason TEXT,
    declined_by INTEGER,
    declined_at TEXT,
    detached_by INTEGER,
    detached_at TEXT,
    updated_at TEXT
  )
`);
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_shared_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    copy_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    document_id INTEGER NOT NULL,
    version_id INTEGER NOT NULL,
    master_version_id INTEGER NOT NULL,
    master_label TEXT,
    -- 'sent' | 'new_version' | 'linked' | 'taken' | 'resumed'
    how TEXT,
    received_by INTEGER,
    received_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_addenda (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    document_id INTEGER NOT NULL,
    addendum_document_id INTEGER NOT NULL,
    created_by INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    removed_by INTEGER,
    removed_at TEXT
  )
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(policy_shared_copies)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [
    ["organization_id", "INTEGER"], ["master_lab_id", "INTEGER"], ["master_document_id", "INTEGER"], ["master_title", "TEXT"], ["master_doc_number", "TEXT"],
    ["lab_id", "INTEGER"], ["document_id", "INTEGER"], ["status", "TEXT NOT NULL DEFAULT 'following'"], ["sent_by", "INTEGER"], ["sent_at", "TEXT"],
    ["waiting_master_version_id", "INTEGER"], ["waiting_master_label", "TEXT"], ["waiting_since", "TEXT"],
    ["declined_master_version_id", "INTEGER"], ["declined_label", "TEXT"], ["declined_reason", "TEXT"], ["declined_by", "INTEGER"], ["declined_at", "TEXT"],
    ["detached_by", "INTEGER"], ["detached_at", "TEXT"], ["updated_at", "TEXT"],
  ] as const) {
    if (!cols.includes(col)) sqlite.exec(`ALTER TABLE policy_shared_copies ADD COLUMN ${col} ${ddl}`);
  }
}
{
  const cols = (sqlite.prepare("PRAGMA table_info(policy_shared_versions)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [
    ["copy_id", "INTEGER"], ["lab_id", "INTEGER"], ["document_id", "INTEGER"], ["version_id", "INTEGER"], ["master_version_id", "INTEGER"],
    ["master_label", "TEXT"], ["how", "TEXT"], ["received_by", "INTEGER"], ["received_at", "TEXT"],
  ] as const) {
    if (!cols.includes(col)) sqlite.exec(`ALTER TABLE policy_shared_versions ADD COLUMN ${col} ${ddl}`);
  }
}
{
  const cols = (sqlite.prepare("PRAGMA table_info(policy_addenda)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [
    ["lab_id", "INTEGER"], ["document_id", "INTEGER"], ["addendum_document_id", "INTEGER"], ["created_by", "INTEGER"], ["created_at", "TEXT"],
    ["removed_by", "INTEGER"], ["removed_at", "TEXT"],
  ] as const) {
    if (!cols.includes(col)) sqlite.exec(`ALTER TABLE policy_addenda ADD COLUMN ${col} ${ddl}`);
  }
}
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_policy_shared_copies ON policy_shared_copies(master_document_id, lab_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_shared_copies_lab ON policy_shared_copies(lab_id, document_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_shared_copies_org ON policy_shared_copies(organization_id)`); } catch {}
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_policy_shared_versions_version ON policy_shared_versions(version_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_shared_versions_copy ON policy_shared_versions(copy_id, master_version_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_shared_versions_doc ON policy_shared_versions(lab_id, document_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_addenda_doc ON policy_addenda(lab_id, document_id)`); } catch {}
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_policy_addenda_addendum ON policy_addenda(addendum_document_id) WHERE removed_at IS NULL`); } catch {}

// The plain text of each VeritaDC version (B30, 2026-12-07; server/policyVersionText.ts): read from a Word or text file when the
// version is stored, or once in the background for versions stored before. One row per version, in the document's lab, with the day
// it was read and the fingerprint of the file it was read from. status: ok (text holds it), no_text (a PDF, picture or spreadsheet),
// too_large, too_long, unreadable, file_missing, file_mismatch. Used for comparing two versions and for matching a finding to the
// words inside a document. lab_id and document_id carry no declared reference, as policy_share_links don't: deleting a document
// clears its rows in the route, and the lab purge clears them by lab_id.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_version_texts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    document_id INTEGER NOT NULL,
    version_id INTEGER NOT NULL UNIQUE,
    status TEXT NOT NULL,
    text TEXT,
    char_count INTEGER,
    file_hash_sha256 TEXT,
    read_by TEXT,
    extracted_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
{
  const cols = (sqlite.prepare("PRAGMA table_info(policy_version_texts)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [
    ["lab_id", "INTEGER"], ["document_id", "INTEGER"], ["version_id", "INTEGER"], ["status", "TEXT"], ["text", "TEXT"], ["char_count", "INTEGER"],
    ["file_hash_sha256", "TEXT"], ["read_by", "TEXT"], ["extracted_at", "TEXT"],
  ] as const) {
    if (!cols.includes(col)) sqlite.exec(`ALTER TABLE policy_version_texts ADD COLUMN ${col} ${ddl}`);
  }
}
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_policy_version_texts_version ON policy_version_texts(version_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_version_texts_doc ON policy_version_texts(lab_id, document_id)`); } catch {}

// Migration sentinel block. Pure read of PRAGMA table_info so the next
// ALTER TABLE for these tables lands without re-checking column presence.
// Per CLAUDE.md feedback: NO writes, NO derived-state cascades.
{
  const manualsCols = (sqlite.prepare("PRAGMA table_info(policy_manuals)").all() as { name: string }[]).map((c) => c.name);
  // Sub-manuals (2026-11-03, Q151 = 1): a manual may sit inside another manual of the same lab, to any depth
  // (shared/manualTree.ts). NULL = top level, which is every manual that existed before this column.
  if (!manualsCols.includes("parent_id")) sqlite.exec("ALTER TABLE policy_manuals ADD COLUMN parent_id INTEGER");
  try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_manuals_parent ON policy_manuals(parent_id)`); } catch {}
  const docsCols = (sqlite.prepare("PRAGMA table_info(policy_documents)").all() as { name: string }[]).map((c) => c.name);
  // MediaLab parity #39 item 2 (gate): the lab decides whether a passing quiz
  // score is required to complete an attestation, and sets the threshold. No
  // product default; both columns stay null until the lab configures them.
  // quiz_requires_pass: 1 = gate completion, 0 = record-only, null = not set.
  // quiz_pass_threshold: integer percent 1-100; null when not gating.
  if (!docsCols.includes("quiz_requires_pass")) sqlite.exec("ALTER TABLE policy_documents ADD COLUMN quiz_requires_pass INTEGER");
  if (!docsCols.includes("quiz_pass_threshold")) sqlite.exec("ALTER TABLE policy_documents ADD COLUMN quiz_pass_threshold INTEGER");
  const versionsCols = (sqlite.prepare("PRAGMA table_info(policy_versions)").all() as { name: string }[]).map((c) => c.name);
  if (!versionsCols.includes("is_major_revision")) sqlite.exec("ALTER TABLE policy_versions ADD COLUMN is_major_revision INTEGER NOT NULL DEFAULT 0");
  // Document numbers and major.minor versions (2026-11-03, Q154; shared/policyVersion.ts). All nullable: a document
  // without a number shows none, and a version saved before these columns reads as "<version_number>.0". Nothing is
  // back-filled here (no derived writes at boot).
  if (!docsCols.includes("doc_number")) sqlite.exec("ALTER TABLE policy_documents ADD COLUMN doc_number TEXT");
  try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_documents_doc_number ON policy_documents(lab_id, doc_number)`); } catch {}
  if (!versionsCols.includes("version_major")) sqlite.exec("ALTER TABLE policy_versions ADD COLUMN version_major INTEGER");
  if (!versionsCols.includes("version_minor")) sqlite.exec("ALTER TABLE policy_versions ADD COLUMN version_minor INTEGER");
  // Clerical corrections (B13 part 2, 2026-11-28; server/policyClerical.ts). NULL on every other version, which is every version
  // from before: the version it corrects, what was fixed, and 'pending' | 'approved' | 'declined' | 'withdrawn'.
  if (!versionsCols.includes("clerical_of_version_id")) sqlite.exec("ALTER TABLE policy_versions ADD COLUMN clerical_of_version_id INTEGER");
  if (!versionsCols.includes("clerical_note")) sqlite.exec("ALTER TABLE policy_versions ADD COLUMN clerical_note TEXT");
  if (!versionsCols.includes("clerical_status")) sqlite.exec("ALTER TABLE policy_versions ADD COLUMN clerical_status TEXT");
  // A version made current with no approval because its document type needs none in its lab (Michael 2026-12-23, option 1;
  // shared/policyDocTypes.ts typeMaySkipApproval). Who loaded it and when; NULL on every approved version and every version from
  // before. No approver or signature is ever written for these.
  if (!versionsCols.includes("no_approval_at")) sqlite.exec("ALTER TABLE policy_versions ADD COLUMN no_approval_at TEXT");
  if (!versionsCols.includes("no_approval_by")) sqlite.exec("ALTER TABLE policy_versions ADD COLUMN no_approval_by INTEGER");
  // Document types (2026-11-03; shared/policyDocTypes.ts): NULL = no type, which behaves as before.
  if (!docsCols.includes("doc_type")) sqlite.exec("ALTER TABLE policy_documents ADD COLUMN doc_type TEXT");
  // BUG-151 (2026-11-09; server/policyApprovedVersion.ts): which version is the approved one, so a limited Staff login and a
  // share link keep reading it while a newer revision is a draft or in review. NULL = none recorded, which reads as before.
  // Backfilled ONCE, in the same step that adds the column, so a later boot never re-derives it: a document approved or
  // review-overdue right now records its current version; one in draft or review is only counted.
  if (!docsCols.includes("approved_version_id")) {
    try {
      sqlite.transaction(() => {
        sqlite.exec("ALTER TABLE policy_documents ADD COLUMN approved_version_id INTEGER");
        const r = backfillApprovedVersions(sqlite);
        console.log(`[migration] VeritaDC approved_version_id added: ${r.recorded} approved or review-overdue document(s) recorded their current version; ${r.inRevision} in draft or review left unrecorded (${r.withEarlierVersion} of them with an earlier version)`);
      })();
    } catch (e: any) {
      // Rolled back whole, so the next boot adds the column and backfills again.
      console.error("[migration] policy_documents.approved_version_id:", e?.message || e);
    }
  }
  const workflowsCols = (sqlite.prepare("PRAGMA table_info(policy_approval_workflows)").all() as { name: string }[]).map((c) => c.name);
  void workflowsCols;
  const stepsCols = (sqlite.prepare("PRAGMA table_info(policy_approval_steps)").all() as { name: string }[]).map((c) => c.name);
  void stepsCols;
  const signoffsCols = (sqlite.prepare("PRAGMA table_info(policy_signoffs)").all() as { name: string }[]).map((c) => c.name);
  void signoffsCols;
  const attestCols = (sqlite.prepare("PRAGMA table_info(policy_attestations)").all() as { name: string }[]).map((c) => c.name);
  void attestCols;
  const remindersCols = (sqlite.prepare("PRAGMA table_info(policy_review_reminders)").all() as { name: string }[]).map((c) => c.name);
  void remindersCols;
  const surveyorCols = (sqlite.prepare("PRAGMA table_info(policy_surveyor_links)").all() as { name: string }[]).map((c) => c.name);
  void surveyorCols;
  const auditCols = (sqlite.prepare("PRAGMA table_info(policy_audit_log)").all() as { name: string }[]).map((c) => c.name);
  void auditCols;
}

// Per-lab rule for each document type (2026-11-03; shared/policyDocTypes.ts): whether a type needs periodic review,
// whether staff read and sign it, and its default review interval. No row = today's behavior (both on, the lab's usual
// interval). One row per lab and type.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_doc_type_settings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    doc_type TEXT NOT NULL,
    requires_periodic_review INTEGER,
    requires_read_and_sign INTEGER,
    default_review_months INTEGER,
    updated_by INTEGER,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_policy_doc_type_settings ON policy_doc_type_settings(lab_id, doc_type)`); } catch {}
{
  const cols = (sqlite.prepare("PRAGMA table_info(policy_doc_type_settings)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [
    ["requires_periodic_review", "INTEGER"],
    ["requires_read_and_sign", "INTEGER"],
    ["default_review_months", "INTEGER"],
    // 0 = this type needs no approval in this lab (only for a type typeMaySkipApproval allows); NULL or 1 = approval needed.
    ["requires_approval", "INTEGER"],
    ["updated_by", "INTEGER"],
    ["updated_at", "TEXT"],
  ] as const) {
    if (!cols.includes(col)) sqlite.exec(`ALTER TABLE policy_doc_type_settings ADD COLUMN ${col} ${ddl}`);
  }
}

// Documents carried over from a lab's prior system (Heywood's move out of MediaLab, 2026-11-06; server/veritadcBulkLoad.ts).
// One row per loaded document: the number, version and dates as they stood in the prior system, where the signature face
// page and the original file are kept (under the document's folder in /data/policies), and which version they belong to.
// These people signed in the prior system, so nothing here is ever written to policy_signoffs. reminders_start_on holds
// the review reminders until that lab-local date, so a load never emails anyone.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_carried_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    document_id INTEGER NOT NULL,
    version_id INTEGER NOT NULL,
    source_system TEXT NOT NULL,
    source_number TEXT NOT NULL,
    source_status TEXT,
    source_version TEXT,
    title_as_exported TEXT,
    effective_date TEXT,
    last_approval_or_review TEXT,
    next_review_due TEXT,
    author TEXT,
    approval_rows INTEGER,
    review_rows INTEGER,
    version_count INTEGER,
    source_manual TEXT,
    also_filed_in TEXT,
    face_page_path TEXT,
    face_page_bytes INTEGER,
    face_page_sha256 TEXT,
    original_path TEXT,
    original_filename TEXT,
    original_bytes INTEGER,
    original_sha256 TEXT,
    converted_from TEXT,
    reminders_start_on TEXT,
    batch TEXT,
    loaded_by TEXT,
    signatures_in_document INTEGER,
    dates_month_only INTEGER,
    loaded_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_policy_carried_document ON policy_carried_records(document_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_carried_lab_number ON policy_carried_records(lab_id, source_number)`); } catch {}
{
  // New DB Table rule: a table that predates this block still gains every column on the live server.
  const cols = (sqlite.prepare("PRAGMA table_info(policy_carried_records)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [
    ["source_status", "TEXT"],
    ["source_version", "TEXT"],
    ["title_as_exported", "TEXT"],
    ["effective_date", "TEXT"],
    ["last_approval_or_review", "TEXT"],
    ["next_review_due", "TEXT"],
    ["author", "TEXT"],
    ["approval_rows", "INTEGER"],
    ["review_rows", "INTEGER"],
    ["version_count", "INTEGER"],
    ["source_manual", "TEXT"],
    ["also_filed_in", "TEXT"],
    ["face_page_path", "TEXT"],
    ["face_page_bytes", "INTEGER"],
    ["face_page_sha256", "TEXT"],
    ["original_path", "TEXT"],
    ["original_filename", "TEXT"],
    ["original_bytes", "INTEGER"],
    ["original_sha256", "TEXT"],
    ["converted_from", "TEXT"],
    ["reminders_start_on", "TEXT"],
    ["batch", "TEXT"],
    ["loaded_by", "TEXT"],
    // PolicyStat (Michael 2026-12-28, option 1): 1 when the document's own Approval Signatures table is its signature record,
    // and when its dates were month and year only (kept as the 1st). NULL on every MediaLab row.
    ["signatures_in_document", "INTEGER"],
    ["dates_month_only", "INTEGER"],
  ] as const) {
    if (!cols.includes(col)) sqlite.exec(`ALTER TABLE policy_carried_records ADD COLUMN ${col} ${ddl}`);
  }
}

// MediaLab parity #39 item 2 (2026-06-07): quiz questions on policy
// attestations. quiz_score + quiz_total_questions columns already exist
// on policy_attestations (since Phase 4); this table is what those
// columns reference. Five to ten multiple-choice questions per policy
// per the MediaLab pattern; questions are versioned per-document, not
// per-version, so a policy revision doesn't invalidate the question
// bank unless the lab edits it.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_quiz_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    question_text TEXT NOT NULL,
    choices_json TEXT NOT NULL,
    correct_index INTEGER NOT NULL,
    display_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (document_id) REFERENCES policy_documents(id),
    FOREIGN KEY (lab_id) REFERENCES labs(id)
  );
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_quiz_doc ON policy_quiz_questions(document_id, display_order)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_policy_quiz_lab ON policy_quiz_questions(lab_id)`); } catch {}

// Migration safety: if an older db ever omitted any of the columns
// declared above, ALTER TABLE to add them so prod boot doesn't crash.
// (No real migration needed today; this block exists to satisfy the
// audit's NEW-table-needs-ALTER-block rule and to future-proof the
// schema against an inadvertent column rename.)
{
  const quizCols = (sqlite.prepare("PRAGMA table_info(policy_quiz_questions)").all() as { name: string }[]).map((c) => c.name);
  if (!quizCols.includes("display_order")) {
    try { sqlite.exec("ALTER TABLE policy_quiz_questions ADD COLUMN display_order INTEGER NOT NULL DEFAULT 0"); } catch {}
  }
}

// ─── Staff Portal policy signatures (Wave K5, 2026-06-08) ────────────────
//
// Mirror of policy_attestations for the Staff Portal kiosk surface at
// /staff-access. policy_attestations is keyed on assigned_to_user_id
// (a real users.id), but Staff Portal sign-ins are not real user
// accounts — they're staff_employees rows accessed via a synthetic
// staff-portal JWT (kind="staff_portal" with the lab_id, no user_id).
//
// Surveyor-defensibility model: typed name + document SHA-256 +
// IP + UA + timestamp at sign time. Same non-repudiation pattern the
// real user-account flow uses (typed_signature + attested_document_hash
// on policy_attestations). Lab director vouches for the typed name via
// the VeritaStaff roster + the per-employee picker on /staff-access.
//
// Scope: each row represents one staff member signing one version of
// one policy. A re-sign after a policy revision is a new row; the
// (document_id, staff_employee_id, version_id) uniqueness gives us
// "did this employee sign this exact version" without join chains.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS staff_portal_policy_signatures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    document_id INTEGER NOT NULL,
    -- The specific policy_versions.id the staff member saw at sign time
    version_id INTEGER NOT NULL,
    staff_employee_id INTEGER NOT NULL,
    signed_at TEXT NOT NULL DEFAULT (datetime('now')),
    -- SHA-256 of the version content the staff member acknowledged.
    -- Mirrors policy_attestations.attested_document_hash.
    signed_document_hash TEXT,
    -- What the staff member typed when signing. The picker provides
    -- the default value; they can edit before submit (e.g., to add a
    -- middle initial). Stored as typed.
    typed_signature TEXT,
    ip_address TEXT,
    user_agent TEXT
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_spps_lab ON staff_portal_policy_signatures(lab_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_spps_doc ON staff_portal_policy_signatures(document_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_spps_employee ON staff_portal_policy_signatures(staff_employee_id)`); } catch {}
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_spps_doc_version_employee ON staff_portal_policy_signatures(document_id, version_id, staff_employee_id)`); } catch {}

// Migration sentinel for staff_portal_policy_signatures. Pure read of
// PRAGMA table_info — no cascading writes per the boot-migration rule.
// BUG-188 (2026-11-27; server/policyStaffSign.ts): how a Staff login's signature was made, as on the other signature tables (S0):
// signed_with 'password' or 'sso' and signed_with_provider (the hospital's name); signed_together, how many documents one signature
// signed when it was more than one. Rows from before stay empty: a typed name with no password, and a hash the browser sent.
{
  const sppsCols = (sqlite.prepare("PRAGMA table_info(staff_portal_policy_signatures)").all() as { name: string }[]).map((c) => c.name);
  for (const [c, d] of [["signed_with", "TEXT"], ["signed_with_provider", "TEXT"], ["signed_together", "INTEGER"]]) {
    if (!sppsCols.includes(c)) { try { sqlite.exec(`ALTER TABLE staff_portal_policy_signatures ADD COLUMN ${c} ${d}`); } catch {} }
  }
}

// ─── VeritaDC signatures carried over from a prior system (Q207, 2026-11-06) ──
//
// A read-and-sign that happened in the lab's prior system (server/veritadcHistoryLoad.ts). Not a staff_portal_policy_signatures row on
// purpose: nobody signed in VeritaAssure, so there is no typed name, password, IP address or file hash, only the date in the prior system's
// report. version_id is the loaded version it counts as signed for (null: an earlier major, history only). staff_employee_id is null for
// someone not on this lab's active roster: kept as history, owing nothing. source_name is the name as the report gave it.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS policy_prior_signatures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    document_id INTEGER NOT NULL,
    version_id INTEGER,
    staff_employee_id INTEGER,
    person_state TEXT NOT NULL,
    source_system TEXT NOT NULL,
    source_name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    source_credentials TEXT,
    source_number TEXT NOT NULL,
    source_version TEXT NOT NULL,
    source_type TEXT,
    assigned_on TEXT,
    signed_on TEXT NOT NULL,
    batch TEXT NOT NULL,
    loaded_by TEXT NOT NULL,
    loaded_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
{
  // New DB Table rule: a table that predates this block still gains every column on the live server.
  const cols = (sqlite.prepare("PRAGMA table_info(policy_prior_signatures)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [
    ["version_id", "INTEGER"],
    ["staff_employee_id", "INTEGER"],
    ["source_credentials", "TEXT"],
    ["source_type", "TEXT"],
    ["assigned_on", "TEXT"],
    ["loaded_at", "TEXT"],
  ] as const) {
    if (!cols.includes(col)) sqlite.exec(`ALTER TABLE policy_prior_signatures ADD COLUMN ${col} ${ddl}`);
  }
}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_prior_sig_person ON policy_prior_signatures(lab_id, staff_employee_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_prior_sig_document ON policy_prior_signatures(document_id)`); } catch {}
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_prior_sig_row ON policy_prior_signatures(lab_id, document_id, name_key, source_version, signed_on, COALESCE(assigned_on, ''))`); } catch {}

// ─── VeritaDC read-and-sign assignments (Step D, 2026-11-06) ─────────────
//
// Who a document, a manual (with its sub-manuals) or the whole lab goes to for read-and-sign: a lab group (lab_groups, there is
// no second group table), a roster person, or everyone in the lab. A rule, not a row per person per document: server/policyReadSign.ts
// works out who owes what when it is read, so a new document in the manual and a new member of the group are covered on their own.
// removed_at keeps the history of an assignment taken off. Assigning sends no email.
{
  const existed = !!sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'policy_read_sign_assignments'").get();
  try {
    sqlite.transaction(() => {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS policy_read_sign_assignments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          lab_id INTEGER NOT NULL,
          scope_type TEXT NOT NULL,   -- 'document', 'manual' or 'lab'
          document_id INTEGER,
          manual_id INTEGER,
          target_type TEXT NOT NULL,  -- 'group', 'person' or 'everyone'
          group_id INTEGER,
          employee_id INTEGER,
          assigned_by INTEGER,
          assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
          origin TEXT NOT NULL DEFAULT 'editor',  -- 'editor', or 'kept_as_it_was' for the one-time seed below
          removed_at TEXT,
          removed_by INTEGER
        )
      `);
      // New DB Table rule: a table that predates this block still gains every column on the live server.
      const cols = (sqlite.prepare("PRAGMA table_info(policy_read_sign_assignments)").all() as { name: string }[]).map((c) => c.name);
      for (const [col, ddl] of [
        ["document_id", "INTEGER"],
        ["manual_id", "INTEGER"],
        ["group_id", "INTEGER"],
        ["employee_id", "INTEGER"],
        ["assigned_by", "INTEGER"],
        ["assigned_at", "TEXT"],
        ["origin", "TEXT NOT NULL DEFAULT 'editor'"],
        ["removed_at", "TEXT"],
        ["removed_by", "INTEGER"],
      ] as const) {
        if (!cols.includes(col)) sqlite.exec(`ALTER TABLE policy_read_sign_assignments ADD COLUMN ${col} ${ddl}`);
      }
      sqlite.exec(`
        CREATE INDEX IF NOT EXISTS idx_prs_lab ON policy_read_sign_assignments(lab_id, removed_at);
        CREATE INDEX IF NOT EXISTS idx_prs_document ON policy_read_sign_assignments(document_id);
        CREATE UNIQUE INDEX IF NOT EXISTS uq_prs_active ON policy_read_sign_assignments(
          lab_id, scope_type, COALESCE(document_id, 0), COALESCE(manual_id, 0), target_type, COALESCE(group_id, 0), COALESCE(employee_id, 0)
        ) WHERE removed_at IS NULL;
      `);
      // Once only: the boot that creates the table. A lab whose staff already work from every approved document keeps that.
      if (!existed) {
        const kept = seedLabsAlreadyWorkingTheOldWay(sqlite);
        if (kept) console.log(`[migration] VeritaDC read-and-sign: ${kept} lab(s) kept as they were (everyone in the lab, all documents)`);
      }
    })();
  } catch (err: any) {
    // Rolled back whole, so the next boot tries the table and the seed again.
    console.error("[migration] policy_read_sign_assignments failed:", err?.message || err);
  }
}

// ─── Staff Portal competency sign-offs (Wave K8, 2026-06-08) ─────────────
//
// Mirror of staff_portal_policy_signatures but for competency assessments.
// Bridge column competency_employees.staff_employee_id (added PR D+ on
// 2026-06-05) is the connector — Wave K8 uses it to find the
// competency_employee for an active staff portal employee, then lists
// pending assessments and captures the staff member's acknowledgement
// signature.
//
// Surveyor-defensibility: typed name + assessment SHA-256 + IP + UA +
// timestamp at sign time. Same non-repudiation pattern as the policy
// signing flow. Re-sign after an evaluator amends an assessment is a
// new row; the (assessment_id, staff_employee_id) uniqueness keeps
// idempotency clean.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS staff_portal_competency_signoffs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    assessment_id INTEGER NOT NULL,
    staff_employee_id INTEGER NOT NULL,
    signed_at TEXT NOT NULL DEFAULT (datetime('now')),
    -- SHA-256 of a deterministic JSON of the assessment fields the
    -- staff member acknowledged (verdict, evaluator, date, etc.).
    signed_document_hash TEXT,
    typed_signature TEXT,
    ip_address TEXT,
    user_agent TEXT
  )
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_spcs_lab ON staff_portal_competency_signoffs(lab_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_spcs_assessment ON staff_portal_competency_signoffs(assessment_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_spcs_employee ON staff_portal_competency_signoffs(staff_employee_id)`); } catch {}
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_spcs_assessment_employee ON staff_portal_competency_signoffs(assessment_id, staff_employee_id)`); } catch {}

// Migration sentinel for staff_portal_competency_signoffs. Pure read.
{
  const spcsCols = (sqlite.prepare("PRAGMA table_info(staff_portal_competency_signoffs)").all() as { name: string }[]).map((c) => c.name);
  void spcsCols;
}

// ─── Scheduling (Phase 1) ────────────────────────────────────────────────
// Self-hosted booking system for the consulting scoping call CTA on
// /services. Phase 1 covers the booking flow with manual rule + blackout
// management. Phase 2 adds Google Calendar OAuth so busy times subtract
// from availability and bookings push to the operator's calendar.
//
// Single calendar owner: the operator (Michael). Single timezone of
// record: America/Phoenix per CLAUDE.md §0. UI renders in the booker's
// browser tz; storage is operator-tz to avoid DST drift across rules.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS schedule_event_types (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    duration_minutes INTEGER NOT NULL DEFAULT 30,
    description TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS schedule_availability_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type_id INTEGER NOT NULL,
    -- 0 = Sunday, 6 = Saturday in operator local tz
    day_of_week INTEGER NOT NULL,
    -- "HH:MM" in 24h operator local tz
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS schedule_blackouts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    -- One-off blocks. Date format: YYYY-MM-DD in operator tz.
    blackout_date TEXT NOT NULL,
    -- Optional time range. NULL start/end means the whole day is blocked.
    start_time TEXT,
    end_time TEXT,
    reason TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS schedule_bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type_id INTEGER NOT NULL,
    -- Slot in operator tz
    slot_date TEXT NOT NULL,
    slot_start TEXT NOT NULL,
    slot_end TEXT NOT NULL,
    -- Booker tz captured for the confirmation email so the booker sees
    -- their own time, not operator tz
    booker_tz TEXT,
    booker_name TEXT NOT NULL,
    booker_email TEXT NOT NULL,
    booker_phone TEXT,
    lab_name TEXT,
    role TEXT,
    topic TEXT,
    message TEXT,
    status TEXT NOT NULL DEFAULT 'confirmed',
    confirmation_token TEXT NOT NULL UNIQUE,
    -- Phase 2 wires this to the Google Calendar event id. NULL until then.
    google_event_id TEXT,
    ip_address TEXT,
    user_agent TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    cancelled_at TEXT
  );
`);
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_schedule_avail_event ON schedule_availability_rules(event_type_id, day_of_week)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_schedule_blackouts_date ON schedule_blackouts(blackout_date)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_schedule_bookings_slot ON schedule_bookings(slot_date, slot_start)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_schedule_bookings_token ON schedule_bookings(confirmation_token)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_schedule_bookings_email ON schedule_bookings(booker_email)`); } catch {}

// Seed the scoping-call event type if missing.
try {
  const existing = sqlite.prepare("SELECT id FROM schedule_event_types WHERE slug = ?").get("scoping-call") as any;
  if (!existing) {
    sqlite.prepare(`INSERT INTO schedule_event_types (slug, title, duration_minutes, description, active) VALUES (?, ?, ?, ?, 1)`).run(
      "scoping-call",
      "50-Minute Consulting Scoping Call",
      50,
      "No-cost, no-obligation 50-minute call to confirm whether the engagement fits, identify the right scope, and give a clear price before any paper changes hands."
    );
  }
} catch {}

// Migration sentinel block per CLAUDE.md NEW DB TABLE RULE.
{
  const eventCols = (sqlite.prepare("PRAGMA table_info(schedule_event_types)").all() as { name: string }[]).map((c) => c.name);
  // Slot cadence (start-to-start interval) can differ from session length, and a
  // fixed number of daily holds can be reserved off the public calendar. Both
  // are event-type config, added per the NEW DB TABLE RULE.
  if (!eventCols.includes("slot_interval_minutes")) {
    sqlite.prepare("ALTER TABLE schedule_event_types ADD COLUMN slot_interval_minutes INTEGER").run();
  }
  if (!eventCols.includes("synthetic_holds_per_day")) {
    sqlite.prepare("ALTER TABLE schedule_event_types ADD COLUMN synthetic_holds_per_day INTEGER NOT NULL DEFAULT 0").run();
  }
  // One-time config for the scoping call: 50-minute sessions on a 60-minute
  // cadence (10-min gap), holding up to 3 slots/day. Guarded on
  // slot_interval_minutes IS NULL so it runs exactly once and never clobbers a
  // later manual edit. Writes only config columns (no cascade from mutable data).
  try {
    sqlite.prepare(
      "UPDATE schedule_event_types SET duration_minutes = 50, slot_interval_minutes = 60, synthetic_holds_per_day = 3, title = ?, description = ? WHERE slug = 'scoping-call' AND slot_interval_minutes IS NULL"
    ).run(
      "50-Minute Consulting Scoping Call",
      "No-cost, no-obligation 50-minute call to confirm whether the engagement fits, identify the right scope, and give a clear price before any paper changes hands."
    );
  } catch {}
  const ruleCols = (sqlite.prepare("PRAGMA table_info(schedule_availability_rules)").all() as { name: string }[]).map((c) => c.name);
  void ruleCols;
  const blackoutCols = (sqlite.prepare("PRAGMA table_info(schedule_blackouts)").all() as { name: string }[]).map((c) => c.name);
  void blackoutCols;
  const bookingCols = (sqlite.prepare("PRAGMA table_info(schedule_bookings)").all() as { name: string }[]).map((c) => c.name);
  void bookingCols;
}

// Wave F PR F2 (2026-06-06). Controlled-vocabulary `title_code` column on
// staff_employees. Free-text `title` stays for display; `title_code`
// codifies the credential family so roster queries and audit views see
// stable identity. Backfill is keyword-driven and shaped by the shared
// inferStaffTitleCode() helper so client and server cannot drift.
//
// CMS-209 is unaffected: that personnel report renders from
// qualifications_text, not title.
//
// "Boot migrations: no cascading writes" rule respected — this UPDATE
// only reads/writes the title_code column it just created. It does not
// derive from a mutable downstream column.
{
  const cols = (sqlite.prepare("PRAGMA table_info(staff_employees)").all() as any[]).map(c => c.name);
  if (!cols.includes("title_code")) {
    try { sqlite.exec("ALTER TABLE staff_employees ADD COLUMN title_code TEXT"); } catch {}
  }

  // Inline keyword backfill. Mirror of inferStaffTitleCode() — kept in SQL
  // for the one-shot boot pass so we do not have to load every row into
  // Node. Order matches the priority in shared/staffTitles.ts: specialists
  // before generalists, ASCP before AMT.
  const backfill = sqlite.prepare(`
    UPDATE staff_employees
    SET title_code = CASE
      WHEN LOWER(title) LIKE '%sbb(ascp)%' OR LOWER(title) LIKE '%sbb (ascp)%' OR LOWER(title) LIKE '%sbb ascp%' THEN 'SBB_ASCP'
      WHEN LOWER(title) LIKE '%sc(ascp)%'  OR LOWER(title) LIKE '%sc (ascp)%'  OR LOWER(title) LIKE '%sc ascp%'  THEN 'SC_ASCP'
      WHEN LOWER(title) LIKE '%sh(ascp)%'  OR LOWER(title) LIKE '%sh (ascp)%'  OR LOWER(title) LIKE '%sh ascp%'  THEN 'SH_ASCP'
      WHEN LOWER(title) LIKE '%sm(ascp)%'  OR LOWER(title) LIKE '%sm (ascp)%'  OR LOWER(title) LIKE '%sm ascp%'  THEN 'SM_ASCP'
      WHEN LOWER(title) LIKE '%mb(ascp)%'  OR LOWER(title) LIKE '%mb (ascp)%'  OR LOWER(title) LIKE '%mb ascp%'  THEN 'MB_ASCP'
      WHEN LOWER(title) LIKE '%htl(ascp)%' OR LOWER(title) LIKE '%htl (ascp)%' OR LOWER(title) LIKE '%htl ascp%' OR LOWER(title) LIKE '%histotechnologist%' THEN 'HTL_ASCP'
      WHEN LOWER(title) LIKE '%ht(ascp)%'  OR LOWER(title) LIKE '%ht (ascp)%'  OR LOWER(title) LIKE '%ht ascp%'  OR LOWER(title) LIKE '%histotechnician%' THEN 'HT_ASCP'
      WHEN LOWER(title) LIKE '%ct(ascp)%'  OR LOWER(title) LIKE '%ct (ascp)%'  OR LOWER(title) LIKE '%ct ascp%'  OR LOWER(title) LIKE '%cytotechnologist%' THEN 'CT_ASCP'
      WHEN LOWER(title) LIKE '%mls(ascp)%' OR LOWER(title) LIKE '%mls (ascp)%' OR LOWER(title) LIKE '%mls ascp%' OR LOWER(title) LIKE '%medical laboratory scientist%' THEN 'MLS_ASCP'
      WHEN LOWER(title) LIKE '%mlt(ascp)%' OR LOWER(title) LIKE '%mlt (ascp)%' OR LOWER(title) LIKE '%mlt ascp%' OR LOWER(title) LIKE '%medical laboratory technician%' THEN 'MLT_ASCP'
      WHEN LOWER(title) LIKE '%mt(ascp)%'  OR LOWER(title) LIKE '%mt (ascp)%'  OR LOWER(title) LIKE '%mt ascp%'  OR LOWER(title) LIKE '%medical technologist%' THEN 'MT_ASCP'
      WHEN LOWER(title) LIKE '%mt(amt)%'   OR LOWER(title) LIKE '%mt (amt)%'   OR LOWER(title) LIKE '%mt amt%'   THEN 'MT_AMT'
      WHEN LOWER(title) LIKE '%mlt(amt)%'  OR LOWER(title) LIKE '%mlt (amt)%'  OR LOWER(title) LIKE '%mlt amt%'  THEN 'MLT_AMT'
      WHEN LOWER(title) LIKE '%ph.d.%'  OR LOWER(title) LIKE '%phd%'         THEN 'PhD'
      WHEN LOWER(title) LIKE '%m.d.%'   OR title = 'MD' OR title LIKE 'MD %' OR title LIKE '% MD%' THEN 'MD'
      WHEN LOWER(title) LIKE '%d.o.%'   OR title = 'DO' OR title LIKE 'DO %' OR title LIKE '% DO%' THEN 'DO'
      WHEN LOWER(title) LIKE '%m.s.%'   OR LOWER(title) LIKE '%master of science%' THEN 'MS'
      WHEN LOWER(title) LIKE '%b.s.%'   OR LOWER(title) LIKE '%b.a.%' OR LOWER(title) LIKE '%bachelor%' THEN 'BS_BA'
      WHEN LOWER(title) LIKE '%a.s.%'   OR LOWER(title) LIKE '%associate%' THEN 'AS'
      WHEN LOWER(title) LIKE '%high school%' OR LOWER(title) LIKE '%ged%' THEN 'HS_GED'
      ELSE title_code
    END
    WHERE title_code IS NULL AND title IS NOT NULL AND TRIM(title) <> ''
  `).run();
  if (backfill.changes > 0) {
    console.log(`[migration] Wave F PR F2 staff_employees.title_code backfilled on ${backfill.changes} row(s)`);
  }
}

// Wave H PR H1 (2026-06-06). Soft-delete columns on staff_employees:
// terminated_at + termination_reason. Replaces hard-DELETE so that the
// employee row, their roles, their competency schedule, their assessment
// PDFs, and their linked credential URLs all survive past the day the
// lab director hits Terminate. CMS records retention (42 CFR §493.1105)
// requires personnel records to be retained for at least 2 years after
// the employee leaves the lab; TJC HR.01.07.01 mirrors. Hard delete
// loses the surveyor trail.
//
// "Boot migrations: no cascading writes" rule respected — this only
// adds columns; no UPDATE walks rows.
{
  const cols = (sqlite.prepare("PRAGMA table_info(staff_employees)").all() as any[]).map(c => c.name);
  if (!cols.includes("terminated_at")) {
    try { sqlite.exec("ALTER TABLE staff_employees ADD COLUMN terminated_at TEXT"); } catch {}
  }
  if (!cols.includes("termination_reason")) {
    try { sqlite.exec("ALTER TABLE staff_employees ADD COLUMN termination_reason TEXT"); } catch {}
  }
}

// Item 5 (2026-10-03). Medical Director Letter of Delegation.
// director_delegations: one signed letter per delegate. The designated Medical
// Director toggles the delegable responsibilities (server/directorDelegation.ts
// catalog) and e-signs; the signed letter is the surveyor artifact and, in
// Phase 2, the record the QC co-sign / finding-closure gates read.
// NEW DB TABLE RULE: created here via CREATE TABLE IF NOT EXISTS (runs on every
// boot, fresh and live) with per-column guards for forward-compat.
// "Boot migrations: no cascading writes" respected - CREATE + ALTER only.
{
  sqlite.exec(`CREATE TABLE IF NOT EXISTS director_delegations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    delegate_user_id INTEGER,
    delegate_staff_employee_id INTEGER,
    delegate_name TEXT NOT NULL,
    position TEXT NOT NULL,
    complexity_scope TEXT NOT NULL DEFAULT 'high',
    responsibilities_json TEXT NOT NULL DEFAULT '{}',
    signed_by_user_id INTEGER,
    signed_name TEXT,
    signed_at TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    supersedes_id INTEGER,
    revoked_at TEXT,
    revoked_by_user_id INTEGER,
    created_by_user_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  const ddCols = (sqlite.prepare("PRAGMA table_info(director_delegations)").all() as any[]).map((c: any) => c.name);
  const ddGuard = (name: string, decl: string) => { if (!ddCols.includes(name)) { try { sqlite.exec(`ALTER TABLE director_delegations ADD COLUMN ${decl}`); } catch {} } };
  ddGuard("delegate_staff_employee_id", "delegate_staff_employee_id INTEGER");
  ddGuard("complexity_scope", "complexity_scope TEXT NOT NULL DEFAULT 'high'");
  ddGuard("supersedes_id", "supersedes_id INTEGER");
  ddGuard("revoked_at", "revoked_at TEXT");
  ddGuard("revoked_by_user_id", "revoked_by_user_id INTEGER");
  // A letter the medical director signed on paper (REQ-201, Michael Q106 = 1, 2026-12-22; server/delegationPaperSignature.ts).
  // signed_with: 'electronic' when the director signed in VeritaAssure, 'paper' when the owner or an admin recorded the paper
  // signature; empty on letters signed before 2026-12-22 (electronic).
  ddGuard("signed_with", "signed_with TEXT");
  ddGuard("paper_signed_date", "paper_signed_date TEXT");
  ddGuard("paper_location", "paper_location TEXT");
  ddGuard("paper_entered_by_user_id", "paper_entered_by_user_id INTEGER");
  ddGuard("paper_entered_by_name", "paper_entered_by_name TEXT");
  ddGuard("paper_entered_at", "paper_entered_at TEXT");
  // The medical director's competency attestation (Michael Q111 = 1, 2026-12-22; shared/delegationCompetencyAttestation.ts): when,
  // and the sentence as attested. Empty on letters signed before it existed, and on a paper letter whose director didn't check it.
  ddGuard("competency_attested_at", "competency_attested_at TEXT");
  ddGuard("competency_attestation", "competency_attestation TEXT");
  // The scan of a paper-signed letter, bytes in the row (the equipment_files pattern). NEW DB TABLE RULE: guards below.
  sqlite.exec(`CREATE TABLE IF NOT EXISTS director_delegation_paper_scans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    delegation_id INTEGER NOT NULL,
    original_filename TEXT,
    mime_type TEXT,
    file_size INTEGER,
    file_data BLOB,
    uploaded_by_user_id INTEGER,
    uploaded_at TEXT NOT NULL
  )`);
  const dpsCols = (sqlite.prepare("PRAGMA table_info(director_delegation_paper_scans)").all() as any[]).map((c: any) => c.name);
  const dpsGuard = (name: string, decl: string) => { if (!dpsCols.includes(name)) { try { sqlite.exec(`ALTER TABLE director_delegation_paper_scans ADD COLUMN ${decl}`); } catch {} } };
  dpsGuard("original_filename", "original_filename TEXT");
  dpsGuard("mime_type", "mime_type TEXT");
  dpsGuard("file_size", "file_size INTEGER");
  dpsGuard("file_data", "file_data BLOB");
  dpsGuard("uploaded_by_user_id", "uploaded_by_user_id INTEGER");
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_dd_paper_scans_letter ON director_delegation_paper_scans(lab_id, delegation_id)"); } catch {}
}

// Wave H PR H4 (2026-06-06). NEW DB TABLE RULE sentinel for
// staff_duty_change_events (CREATE above with the other staff_* tables).
// Captures one row per added instrument when an employee's assignment
// list grows. Resolved when a competency_assessment with
// assessment_type='duty_change' for the same employee_id lands with
// assessment_date >= detected_at. Lazy-evaluated on GET to avoid
// wiring a trigger on every assessment insert.
//
// Reg anchor (corrected 2026-10-11, BUG-024): 42 CFR §493.1451(b)(9) (high complexity) and §493.1413(b)(9)
// (moderate): reevaluation before reporting when test methodology or instrumentation changes. TJC HR.01.06.01.
// §493.1235 is only the written-policy standard.
//
// BUG-024: resolution_type ('assessment' | 'not_a_change' | 'setup'), resolution_reason and resolved_by_user_id
// record WHY an event closed, so a close-out without a duty-change assessment is documented, not silent.
{
  const cols = (sqlite.prepare("PRAGMA table_info(staff_duty_change_events)").all() as any[]).map(c => c.name);
  if (!cols.includes("resolution_type")) { try { sqlite.exec("ALTER TABLE staff_duty_change_events ADD COLUMN resolution_type TEXT"); } catch {} }
  if (!cols.includes("resolution_reason")) { try { sqlite.exec("ALTER TABLE staff_duty_change_events ADD COLUMN resolution_reason TEXT"); } catch {} }
  if (!cols.includes("resolved_by_user_id")) { try { sqlite.exec("ALTER TABLE staff_duty_change_events ADD COLUMN resolved_by_user_id INTEGER"); } catch {} }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_staff_duty_change_events_lab_open ON staff_duty_change_events(lab_id, resolved_at)"); } catch {}
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_staff_duty_change_events_emp ON staff_duty_change_events(employee_id, resolved_at)"); } catch {}
}

// BUG-024 (2026-10-11): staff_employees.duties_baseline_at = when this person's test systems were first recorded.
// Set once by the assignment routes and never reset (the per-employee save used to delete and re-insert every
// assignment, so assignment created_at could not tell first-recorded duties from later additions). Additions within
// 24 hours of the baseline are the setup session: existing duties, or a new hire's first duties covered by training
// and the initial competency before patient testing, not a duty change. ALTER only; existing rows are left NULL and
// read through a fallback (earliest assignment / earliest event), and are filled only by the admin close-setup route.
{
  const cols = (sqlite.prepare("PRAGMA table_info(staff_employees)").all() as any[]).map(c => c.name);
  if (cols.length > 0 && !cols.includes("duties_baseline_at")) { try { sqlite.exec("ALTER TABLE staff_employees ADD COLUMN duties_baseline_at TEXT"); } catch {} }
}

// Wave H PR H3 (2026-06-06). NEW DB TABLE RULE sentinel for
// staff_position_descriptions (CREATE statement above with the other
// staff_* tables). One row per (lab_id, role). The UNIQUE constraint
// is encoded in the CREATE; this sentinel exists so the PRAGMA
// table_info path doesn't blow up on labs upgrading from before the
// columns were added (future-proof for columns we layer on later).
{
  const cols = (sqlite.prepare("PRAGMA table_info(staff_position_descriptions)").all() as any[]).map(c => c.name);
  void cols;
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_staff_position_descriptions_lab ON staff_position_descriptions(lab_id)"); } catch {}
}

// Wave H PR H2 (2026-06-06). Structured qualifications-verification
// metadata on staff_employees. Two columns, both nullable, both free-text.
// Surveyor's first question on a personnel file is "who verified this
// employee's qualifications, and when". The existing qualifications_text
// column is the narrative; these two are the verification act.
//
// License document metadata (URL, expiration, state) intentionally NOT
// added here. That belongs in staff_employee_documents (PR #558) so the
// lab can attach a real PDF / SharePoint link with its own
// expiration_date. Adding parallel license columns would create drift.
{
  const cols = (sqlite.prepare("PRAGMA table_info(staff_employees)").all() as any[]).map(c => c.name);
  if (!cols.includes("qualifications_verified_at")) {
    try { sqlite.exec("ALTER TABLE staff_employees ADD COLUMN qualifications_verified_at TEXT"); } catch {}
  }
  if (!cols.includes("qualifications_verified_by")) {
    try { sqlite.exec("ALTER TABLE staff_employees ADD COLUMN qualifications_verified_by TEXT"); } catch {}
  }
}

// 2026-06-08 — Staff Portal access toggles. Defaults: every employee can sign
// policies and competencies (no flag needed for those, universal). Toggles:
// can_adjust_inventory (default off) gates VeritaStock kiosk decrement /
// increment / set-qty actions; can_view_audit (default off) gates the audit
// trail / status grids. Only paid active writer seats can flip these.
// Per Michael 2026-06-08 locked design.
{
  const cols = (sqlite.prepare("PRAGMA table_info(staff_employees)").all() as any[]).map(c => c.name);
  if (!cols.includes("can_adjust_inventory")) {
    try { sqlite.exec("ALTER TABLE staff_employees ADD COLUMN can_adjust_inventory INTEGER NOT NULL DEFAULT 0"); } catch {}
  }
  if (!cols.includes("can_view_audit")) {
    try { sqlite.exec("ALTER TABLE staff_employees ADD COLUMN can_view_audit INTEGER NOT NULL DEFAULT 0"); } catch {}
  }
  // 2026-06-09 Auth unification: link a staff_employees row to the user
  // account the tech logs in with. Populated on Staff Portal invite
  // accept; null while invite is pending or never sent. UNIQUE so a
  // user account can't be claimed by two staff_employees rows.
  if (!cols.includes("user_id")) {
    try { sqlite.exec("ALTER TABLE staff_employees ADD COLUMN user_id INTEGER REFERENCES users(id)"); } catch {}
  }
  // VeritaCEU phase 4: the CE requirement profile this employee is assigned.
  // Nullable; null means "use the lab's default profile", and if the lab has no
  // default the ASCP CMP 36/3yr fallback applies. No backfill write.
  if (!cols.includes("ceu_profile_id")) {
    try { sqlite.exec("ALTER TABLE staff_employees ADD COLUMN ceu_profile_id INTEGER"); } catch {}
  }
}
// (Removed 2026-10-08, parking lot #90: a CREATE UNIQUE INDEX on staff_employees(user_id) sat here. user_id holds
// the account OWNER id on every roster row and the boot seed puts three rows under one owner first, so the
// CREATE always failed inside its try/catch and the index never existed anywhere. The roster-to-login link is
// staff_employees.login_user_id. DROP keeps any database that somehow has it in step.)
try { sqlite.exec("DROP INDEX IF EXISTS idx_staff_employees_user_id_unique"); } catch {}

// 2026-10-08 VeritaStaff roster prompt (Michael, Q2 option 1). login_user_id ties
// a roster row to the person's OWN login (users.id), so VeritaStaff can list lab
// members who are not on the roster yet. Nullable: most rows predate it and a
// person need not have a login. NOT the same as staff_employees.user_id, which
// is NOT NULL and holds the account owner id. staff_roster_prompt_hidden records
// members the director marked "not lab personnel" so the prompt stops listing
// them (lab_id = labs.id).
{
  const cols = (sqlite.prepare("PRAGMA table_info(staff_employees)").all() as any[]).map(c => c.name);
  if (!cols.includes("login_user_id")) {
    try { sqlite.exec("ALTER TABLE staff_employees ADD COLUMN login_user_id INTEGER REFERENCES users(id)"); } catch {}
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_staff_employees_login_user ON staff_employees(tier2_lab_id, login_user_id)"); } catch {}
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS staff_roster_prompt_hidden (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lab_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      hidden_by_user_id INTEGER,
      hidden_at TEXT NOT NULL
    )
  `);
  const hcols = (sqlite.prepare("PRAGMA table_info(staff_roster_prompt_hidden)").all() as any[]).map(c => c.name);
  for (const [name, ddl] of [
    ["lab_id", "INTEGER"],
    ["user_id", "INTEGER"],
    ["hidden_by_user_id", "INTEGER"],
    ["hidden_at", "TEXT"],
  ] as const) {
    if (!hcols.includes(name)) {
      try { sqlite.exec(`ALTER TABLE staff_roster_prompt_hidden ADD COLUMN ${name} ${ddl}`); } catch {}
    }
  }
  try { sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_roster_prompt_hidden ON staff_roster_prompt_hidden(lab_id, user_id)"); } catch {}
}

// VeritaCEU phase 4 (parking-lot #55): per-lab CE requirement profiles. A named
// requirement (credits + cycle months), e.g. "ASCP CMP" 36/36, "NY State License",
// "None". One profile per lab may be the default; employees reference one via
// staff_employees.ceu_profile_id. The dashboard and per-employee summary score each
// person against their profile (-> lab default -> ASCP 36/36 fallback).
try {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS veritaceu_requirement_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lab_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      required_credits REAL NOT NULL DEFAULT 36,
      cycle_months INTEGER NOT NULL DEFAULT 36,
      is_default INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (lab_id) REFERENCES labs(id)
    );
  `);
} catch {}
{
  const ceuProfCols = (sqlite.prepare("PRAGMA table_info(veritaceu_requirement_profiles)").all() as any[]).map((c: any) => c.name);
  const ensureProf = (col: string, sql: string) => { if (!ceuProfCols.includes(col)) { try { sqlite.exec(sql); ceuProfCols.push(col); } catch {} } };
  ensureProf("lab_id",           "ALTER TABLE veritaceu_requirement_profiles ADD COLUMN lab_id INTEGER");
  ensureProf("name",             "ALTER TABLE veritaceu_requirement_profiles ADD COLUMN name TEXT");
  ensureProf("required_credits", "ALTER TABLE veritaceu_requirement_profiles ADD COLUMN required_credits REAL NOT NULL DEFAULT 36");
  ensureProf("cycle_months",     "ALTER TABLE veritaceu_requirement_profiles ADD COLUMN cycle_months INTEGER NOT NULL DEFAULT 36");
  ensureProf("is_default",       "ALTER TABLE veritaceu_requirement_profiles ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0");
  ensureProf("status",           "ALTER TABLE veritaceu_requirement_profiles ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
  ensureProf("created_at",       "ALTER TABLE veritaceu_requirement_profiles ADD COLUMN created_at TEXT");
  ensureProf("updated_at",       "ALTER TABLE veritaceu_requirement_profiles ADD COLUMN updated_at TEXT");
}
try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_veritaceu_profiles_lab ON veritaceu_requirement_profiles(lab_id, status)"); } catch {}

// Outside training records (B16b, 2026-12-03; server/outsideTraining.ts, shared/outsideTraining.ts). An outside training record is a
// continuing-education entry on staff_employee_documents (doc_type 'ce_credit'); these three tables add to it:
//   - outside_training_files: the record's certificate or completion file, stored as VeritaMaintain keeps a service report
//     (equipment_files): the bytes in the row, so the database copies carry them and "Download all of this lab's records" writes
//     them to Files/. hipaa_acknowledged / hipaa_ack_at are the uploader's no-patient-information confirmation. A removed file keeps
//     its row (who, when, why) and loses its bytes. employee_id and document_id carry no declared reference, so deleting a record
//     never trips on its removed files.
//   - outside_training_imports: one row per file loaded from a learning system or a course provider: its name and SHA-256, the
//     mapping and the people chosen, the counts and the row numbers left out, and who took it back, when and why. The file is
//     never kept. Each record it made carries import_id and import_row on staff_employee_documents.
//   - outside_training_import_mappings: the lab's remembered column mapping, one per lab.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS outside_training_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    employee_id INTEGER NOT NULL,
    document_id INTEGER NOT NULL,
    original_filename TEXT NOT NULL,
    mime_type TEXT,
    file_size INTEGER,
    file_data BLOB,
    hipaa_acknowledged INTEGER NOT NULL DEFAULT 0,
    hipaa_ack_at TEXT,
    uploaded_by_user_id INTEGER,
    uploaded_by_name TEXT,
    uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
    removed_at TEXT,
    removed_by_user_id INTEGER,
    removed_by_name TEXT,
    removal_reason TEXT,
    FOREIGN KEY (lab_id) REFERENCES labs(id)
  );
  CREATE TABLE IF NOT EXISTS outside_training_imports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    file_name TEXT NOT NULL,
    file_sha256 TEXT NOT NULL,
    mapping_json TEXT NOT NULL,
    people_json TEXT,
    imported_by_user_id INTEGER NOT NULL,
    imported_by_name TEXT NOT NULL,
    imported_at TEXT NOT NULL,
    record_count INTEGER NOT NULL DEFAULT 0,
    duplicate_count INTEGER NOT NULL DEFAULT 0,
    unplaced_count INTEGER NOT NULL DEFAULT 0,
    duplicate_rows_json TEXT,
    unplaced_rows_json TEXT,
    undone_at TEXT,
    undone_by_user_id INTEGER,
    undone_by_name TEXT,
    undo_reason TEXT,
    undone_count INTEGER,
    FOREIGN KEY (lab_id) REFERENCES labs(id)
  );
  CREATE TABLE IF NOT EXISTS outside_training_import_mappings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL UNIQUE,
    mapping_json TEXT NOT NULL,
    updated_by_user_id INTEGER,
    updated_by_name TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (lab_id) REFERENCES labs(id)
  );
`);
{
  const fileCols = (sqlite.prepare("PRAGMA table_info(outside_training_files)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [["employee_id", "INTEGER"], ["document_id", "INTEGER"], ["original_filename", "TEXT"], ["mime_type", "TEXT"], ["file_size", "INTEGER"],
    ["file_data", "BLOB"], ["hipaa_acknowledged", "INTEGER NOT NULL DEFAULT 0"], ["hipaa_ack_at", "TEXT"], ["uploaded_by_user_id", "INTEGER"], ["uploaded_by_name", "TEXT"],
    ["uploaded_at", "TEXT"], ["removed_at", "TEXT"], ["removed_by_user_id", "INTEGER"], ["removed_by_name", "TEXT"], ["removal_reason", "TEXT"]] as const) {
    if (!fileCols.includes(col)) { try { sqlite.exec(`ALTER TABLE outside_training_files ADD COLUMN ${col} ${ddl}`); } catch {} }
  }
  const importCols = (sqlite.prepare("PRAGMA table_info(outside_training_imports)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [["file_name", "TEXT"], ["file_sha256", "TEXT"], ["mapping_json", "TEXT"], ["people_json", "TEXT"], ["imported_by_user_id", "INTEGER"],
    ["imported_by_name", "TEXT"], ["imported_at", "TEXT"], ["record_count", "INTEGER NOT NULL DEFAULT 0"], ["duplicate_count", "INTEGER NOT NULL DEFAULT 0"],
    ["unplaced_count", "INTEGER NOT NULL DEFAULT 0"], ["duplicate_rows_json", "TEXT"], ["unplaced_rows_json", "TEXT"], ["undone_at", "TEXT"], ["undone_by_user_id", "INTEGER"],
    ["undone_by_name", "TEXT"], ["undo_reason", "TEXT"], ["undone_count", "INTEGER"]] as const) {
    if (!importCols.includes(col)) { try { sqlite.exec(`ALTER TABLE outside_training_imports ADD COLUMN ${col} ${ddl}`); } catch {} }
  }
  const mappingCols = (sqlite.prepare("PRAGMA table_info(outside_training_import_mappings)").all() as { name: string }[]).map((c) => c.name);
  for (const [col, ddl] of [["mapping_json", "TEXT"], ["updated_by_user_id", "INTEGER"], ["updated_by_name", "TEXT"], ["created_at", "TEXT"], ["updated_at", "TEXT"]] as const) {
    if (!mappingCols.includes(col)) { try { sqlite.exec(`ALTER TABLE outside_training_import_mappings ADD COLUMN ${col} ${ddl}`); } catch {} }
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_outside_training_files_doc ON outside_training_files(lab_id, employee_id, document_id)"); } catch {}
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_outside_training_imports_lab ON outside_training_imports(lab_id)"); } catch {}
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_staff_employee_documents_import ON staff_employee_documents(import_id)"); } catch {}
}

// 2026-06-09 Auth unification: link a Staff Portal seat invite to the
// specific VeritaStaff row it was created for. On accept, the new
// users.id is written to staff_employees.user_id (via the seat
// invite's staff_employee_id pointer here).
{
  const cols = (sqlite.prepare("PRAGMA table_info(user_seats)").all() as any[]).map((c: any) => c.name);
  if (!cols.includes("staff_employee_id")) {
    try { sqlite.exec("ALTER TABLE user_seats ADD COLUMN staff_employee_id INTEGER REFERENCES staff_employees(id)"); } catch {}
  }
  // Bug 2 (2026-10-09): the name the inviter typed, for EVERY role. Shown on the
  // pending-invite row and pre-filled on the join page; the invitee's own
  // signup name still wins once they create their account.
  if (!cols.includes("invitee_name")) {
    try { sqlite.exec("ALTER TABLE user_seats ADD COLUMN invitee_name TEXT"); } catch {}
  }
  // 2026-10-22 (Michael: "when I invite someone to an admin seat, after they accept they are falling into a staff
  // seat"): the role chosen at invite ('admin' | 'staff'), applied when a person with no account yet accepts. Before
  // this column the role lived only in the invite email, and sign-up hard-coded 'staff'. NULL = staff (older invites).
  if (!cols.includes("invite_role")) {
    try { sqlite.exec("ALTER TABLE user_seats ADD COLUMN invite_role TEXT"); } catch {}
  }
}

// Veritas support access (2026-10-08, docs/design/VLS_Support_Access_Design.docx).
// users.vls_support marks a Veritas Lab Services person (set only by an
// admin-secret endpoint); labs.vls_support_access is the lab owner's on/off
// switch (default on); audit_log.acting_as stamps rows written through that
// access; vls_support_activity records every change a Veritas user makes in a
// lab, so the owner's activity list is complete even where a route writes no
// audit row. CREATE + ALTER blocks together per the NEW DB TABLE RULE.
{
  const addCol = (table: string, col: string, ddl: string) => {
    const cols = (sqlite.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c: any) => c.name);
    if (!cols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
  };
  addCol("users", "vls_support", "ALTER TABLE users ADD COLUMN vls_support INTEGER NOT NULL DEFAULT 0");
  addCol("labs", "vls_support_access", "ALTER TABLE labs ADD COLUMN vls_support_access INTEGER NOT NULL DEFAULT 1");
  // Retired (2026-10-12, Michael Q102 = 1): a lab Veritas no longer services (an abandoned sign-up such as lab 20
  // "ery"). Set and cleared only by POST /api/admin/labs/:labId/retire. A retired lab drops out of Veritas support
  // access and the Client labs list; its owner and members keep their access. Nothing is deleted.
  addCol("labs", "retired_at", "ALTER TABLE labs ADD COLUMN retired_at TEXT");
  addCol("labs", "retired_reason", "ALTER TABLE labs ADD COLUMN retired_reason TEXT");
  addCol("audit_log", "acting_as", "ALTER TABLE audit_log ADD COLUMN acting_as TEXT");
  try {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS vls_support_activity (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lab_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      method TEXT NOT NULL,
      path TEXT NOT NULL,
      status INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
  } catch {}
  addCol("vls_support_activity", "status", "ALTER TABLE vls_support_activity ADD COLUMN status INTEGER");
  addCol("vls_support_activity", "note", "ALTER TABLE vls_support_activity ADD COLUMN note TEXT");
  addCol("vls_support_activity", "created_at", "ALTER TABLE vls_support_activity ADD COLUMN created_at TEXT NOT NULL DEFAULT (datetime('now'))");
  try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_vls_support_activity_lab ON vls_support_activity(lab_id, created_at DESC)`); } catch {}
}

// Sign-in sessions (two-factor sign-in Stage 1, Michael Q170 = 1, 2026-10-14; server/sessionAuth.ts).
// Every request now checks its user_sessions row, so the row carries what the Signed-in devices list
// and the audit trail need: where it signed in from, which second step it passed (Stage 2), and when
// and why it ended (sign_out, signed_in_elsewhere, password_change, password_reset, ...).
{
  const addCol = (table: string, col: string, ddl: string) => {
    const cols = (sqlite.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c: any) => c.name);
    if (!cols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
  };
  addCol("user_sessions", "ip_address", "ALTER TABLE user_sessions ADD COLUMN ip_address TEXT");
  addCol("user_sessions", "mfa_method", "ALTER TABLE user_sessions ADD COLUMN mfa_method TEXT");
  addCol("user_sessions", "ended_at", "ALTER TABLE user_sessions ADD COLUMN ended_at TEXT");
  addCol("user_sessions", "ended_reason", "ALTER TABLE user_sessions ADD COLUMN ended_reason TEXT");
  try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_user_sessions_user_active ON user_sessions(user_id, is_active)`); } catch {}
}

// Two-factor sign-in Stage 2 (Michael Q170 = 1, mock Q171 = 1; server/twoFactor.ts). user_mfa holds the
// person's method and the sealed authenticator key (AES-256-GCM); recovery codes, emailed codes and
// remembered computers are stored only as SHA-256 hashes. labs.mfa_required is the lab owner's
// "require it for everyone" switch; labs.mfa_allow_remember is the shared-computer switch.
// CREATE + ALTER blocks together per the NEW DB TABLE RULE.
{
  const addCol = (table: string, col: string, ddl: string) => {
    const cols = (sqlite.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c: any) => c.name);
    if (!cols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
  };
  try {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS user_mfa (
      user_id INTEGER PRIMARY KEY,
      method TEXT,
      totp_secret_enc TEXT,
      pending_secret_enc TEXT,
      pending_created_at TEXT,
      enabled_at TEXT,
      last_totp_step INTEGER,
      updated_at TEXT
    )`);
  } catch {}
  for (const [c, d] of [["method", "TEXT"], ["totp_secret_enc", "TEXT"], ["pending_secret_enc", "TEXT"], ["pending_created_at", "TEXT"], ["enabled_at", "TEXT"], ["last_totp_step", "INTEGER"], ["updated_at", "TEXT"]]) {
    addCol("user_mfa", c, `ALTER TABLE user_mfa ADD COLUMN ${c} ${d}`);
  }
  try {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS user_mfa_recovery_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      code_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      used_at TEXT
    )`);
  } catch {}
  addCol("user_mfa_recovery_codes", "used_at", "ALTER TABLE user_mfa_recovery_codes ADD COLUMN used_at TEXT");
  try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_mfa_recovery_user ON user_mfa_recovery_codes(user_id, used_at)`); } catch {}
  try {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS mfa_email_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      purpose TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    )`);
  } catch {}
  addCol("mfa_email_codes", "used_at", "ALTER TABLE mfa_email_codes ADD COLUMN used_at TEXT");
  try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_mfa_email_codes_user ON mfa_email_codes(user_id, purpose, used_at)`); } catch {}
  try {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS mfa_trusted_devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token_hash TEXT NOT NULL,
      user_agent TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT
    )`);
  } catch {}
  addCol("mfa_trusted_devices", "user_agent", "ALTER TABLE mfa_trusted_devices ADD COLUMN user_agent TEXT");
  addCol("mfa_trusted_devices", "revoked_at", "ALTER TABLE mfa_trusted_devices ADD COLUMN revoked_at TEXT");
  try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_mfa_trusted_user ON mfa_trusted_devices(user_id, token_hash)`); } catch {}
  addCol("labs", "mfa_required", "ALTER TABLE labs ADD COLUMN mfa_required INTEGER NOT NULL DEFAULT 0");
  addCol("labs", "mfa_required_at", "ALTER TABLE labs ADD COLUMN mfa_required_at TEXT");
  addCol("labs", "mfa_required_by", "ALTER TABLE labs ADD COLUMN mfa_required_by INTEGER");
  addCol("labs", "mfa_allow_remember", "ALTER TABLE labs ADD COLUMN mfa_allow_remember INTEGER NOT NULL DEFAULT 1");
  // The owner's whole-system switch (Michael 2026-10-15, recording 1: "if you turn it on as the lab owner,
  // you are turning it on for your entire system"). Covers every lab the person owns and every lab in an
  // organization they are billing owner of, including labs added later.
  addCol("users", "mfa_system_required", "ALTER TABLE users ADD COLUMN mfa_system_required INTEGER NOT NULL DEFAULT 0");
  addCol("users", "mfa_system_required_at", "ALTER TABLE users ADD COLUMN mfa_system_required_at TEXT");
}

// System security settings (Michael Q27 = 1, 2026-10-25; Lifepoint TRB questionnaire Q53, Q55-Q57, Q59,
// Q65 and IPS III.1(k); server/securityPolicy.ts). One row per system owner; it covers every lab they own
// and every lab in an organization they are billing owner of, the same reach as the two-factor system
// switch. Every setting is off (NULL or 0) until the owner turns it on. password_history keeps the hashes
// of past passwords so reuse can be refused; the users columns carry the per-person state the rules read.
// CREATE + ALTER blocks together per the NEW DB TABLE RULE.
{
  const addCol = (table: string, col: string, ddl: string) => {
    const cols = (sqlite.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c: any) => c.name);
    if (!cols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
  };
  try {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS system_security_settings (
      owner_user_id INTEGER PRIMARY KEY,
      idle_minutes INTEGER,
      password_expiry_days INTEGER,
      password_history INTEGER,
      lockout_attempts INTEGER,
      inactive_days INTEGER,
      require_symbol INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT,
      updated_by_user_id INTEGER
    )`);
  } catch {}
  for (const [c, d] of [["idle_minutes", "INTEGER"], ["password_expiry_days", "INTEGER"], ["password_history", "INTEGER"], ["lockout_attempts", "INTEGER"], ["inactive_days", "INTEGER"], ["require_symbol", "INTEGER NOT NULL DEFAULT 0"], ["updated_at", "TEXT"], ["updated_by_user_id", "INTEGER"]]) {
    addCol("system_security_settings", c, `ALTER TABLE system_security_settings ADD COLUMN ${c} ${d}`);
  }
  try {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS password_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`);
  } catch {}
  addCol("password_history", "created_at", "ALTER TABLE password_history ADD COLUMN created_at TEXT");
  try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_password_history_user ON password_history(user_id, id)`); } catch {}
  addCol("users", "password_changed_at", "ALTER TABLE users ADD COLUMN password_changed_at TEXT");
  addCol("users", "failed_login_count", "ALTER TABLE users ADD COLUMN failed_login_count INTEGER NOT NULL DEFAULT 0");
  addCol("users", "locked_at", "ALTER TABLE users ADD COLUMN locked_at TEXT");
  addCol("users", "last_sign_in_at", "ALTER TABLE users ADD COLUMN last_sign_in_at TEXT");
  addCol("users", "reenabled_at", "ALTER TABLE users ADD COLUMN reenabled_at TEXT");
  // Email verification at sign-up (server/emailVerification.ts). 0 for every account that exists today.
  addCol("users", "email_verification_pending", "ALTER TABLE users ADD COLUMN email_verification_pending INTEGER NOT NULL DEFAULT 0");
  addCol("users", "email_verification_token_hash", "ALTER TABLE users ADD COLUMN email_verification_token_hash TEXT");
  addCol("users", "email_verification_expires_at", "ALTER TABLE users ADD COLUMN email_verification_expires_at TEXT");
  addCol("users", "email_verification_sent_at", "ALTER TABLE users ADD COLUMN email_verification_sent_at TEXT");
}

// Record-view logging (Lifepoint IPS III.1(i), committed for 2026-10-31; server/recordViews.ts): who opened which
// records in a lab, once per person per address per 10 minutes, kept two years. CREATE + ALTER per the NEW DB TABLE RULE.
{
  const addCol = (table: string, col: string, ddl: string) => {
    const cols = (sqlite.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c: any) => c.name);
    if (!cols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
  };
  try {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS record_views (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lab_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      path TEXT NOT NULL,
      module TEXT,
      entity_id TEXT,
      ip_address TEXT,
      vls_support INTEGER NOT NULL DEFAULT 0,
      viewed_at TEXT NOT NULL
    )`);
  } catch {}
  for (const [c, d] of [["module", "TEXT"], ["entity_id", "TEXT"], ["ip_address", "TEXT"], ["vls_support", "INTEGER NOT NULL DEFAULT 0"]]) {
    addCol("record_views", c, `ALTER TABLE record_views ADD COLUMN ${c} ${d}`);
  }
  try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_record_views_lab_time ON record_views(lab_id, viewed_at)`); } catch {}
  try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_record_views_user ON record_views(user_id, viewed_at)`); } catch {}
}

// Terms of Use and Confidentiality Agreement (Michael 2026-11-03, Q141 = 1; server/termsOfUse.ts, shared/termsOfUse.ts).
// terms_acceptances: one row per person per version, with the typed name, time, IP, browser and a hash of the exact
// text, and for a lab owner the labs and organizations accepted for. terms_activations: which version is being asked
// (none until an admin activates one). CREATE + ALTER blocks together per the NEW DB TABLE RULE.
{
  const addCol = (table: string, col: string, ddl: string) => {
    const cols = (sqlite.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c: any) => c.name);
    if (!cols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
  };
  try {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS terms_acceptances (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      terms_version TEXT NOT NULL,
      text_sha256 TEXT NOT NULL,
      signed_name TEXT NOT NULL,
      account_name TEXT,
      account_email TEXT,
      accepted_at TEXT NOT NULL,
      ip_address TEXT,
      user_agent TEXT,
      accepted_for_organization INTEGER NOT NULL DEFAULT 0,
      organization_lab_ids TEXT,
      organization_ids TEXT,
      organization_names TEXT
    )`);
  } catch {}
  for (const [c, d] of [["text_sha256", "TEXT"], ["account_name", "TEXT"], ["account_email", "TEXT"], ["ip_address", "TEXT"], ["user_agent", "TEXT"],
    ["accepted_for_organization", "INTEGER NOT NULL DEFAULT 0"], ["organization_lab_ids", "TEXT"], ["organization_ids", "TEXT"], ["organization_names", "TEXT"]]) {
    addCol("terms_acceptances", c, `ALTER TABLE terms_acceptances ADD COLUMN ${c} ${d}`);
  }
  try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_terms_acceptances_user_version ON terms_acceptances(user_id, terms_version)`); } catch {}
  try {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS terms_activations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      terms_version TEXT NOT NULL,
      text_sha256 TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      activated_at TEXT NOT NULL,
      activated_by TEXT,
      deactivated_at TEXT
    )`);
  } catch {}
  for (const [c, d] of [["text_sha256", "TEXT"], ["active", "INTEGER NOT NULL DEFAULT 1"], ["activated_by", "TEXT"], ["deactivated_at", "TEXT"]]) {
    addCol("terms_activations", c, `ALTER TABLE terms_activations ADD COLUMN ${c} ${d}`);
  }
}

// Single sign-on (Michael 2026-10-15, Q39 = 1; server/sso.ts, server/ssoRoutes.ts). OpenID Connect,
// Microsoft Entra first. sso_configs: one per customer identity provider, routed by email domain,
// optional or required; a client secret (when the provider uses one) is sealed like the two-factor
// keys. sso_login_states: the single-use state/nonce/PKCE record for one sign-in round trip (state
// stored only as a SHA-256 hash). sso_handoffs: the single-use 60-second code that carries a finished
// sign-in from the callback redirect to the sign-in page, so no session token ever rides in a URL.
// CREATE + ALTER blocks together per the NEW DB TABLE RULE.
{
  const addCol = (table: string, col: string, ddl: string) => {
    const cols = (sqlite.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c: any) => c.name);
    if (!cols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
  };
  try {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS sso_configs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER,
      name TEXT NOT NULL,
      issuer TEXT NOT NULL,
      client_id TEXT NOT NULL,
      client_secret_enc TEXT,
      email_domains TEXT NOT NULL DEFAULT '[]',
      required INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
  } catch {}
  addCol("sso_configs", "organization_id", "ALTER TABLE sso_configs ADD COLUMN organization_id INTEGER");
  addCol("sso_configs", "client_secret_enc", "ALTER TABLE sso_configs ADD COLUMN client_secret_enc TEXT");
  addCol("sso_configs", "email_domains", "ALTER TABLE sso_configs ADD COLUMN email_domains TEXT NOT NULL DEFAULT '[]'");
  addCol("sso_configs", "required", "ALTER TABLE sso_configs ADD COLUMN required INTEGER NOT NULL DEFAULT 0");
  addCol("sso_configs", "enabled", "ALTER TABLE sso_configs ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1");
  addCol("sso_configs", "updated_at", "ALTER TABLE sso_configs ADD COLUMN updated_at TEXT");
  try {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS sso_login_states (
      state_hash TEXT PRIMARY KEY,
      config_id INTEGER NOT NULL,
      nonce TEXT NOT NULL,
      code_verifier TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,
      email_hint TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT
    )`);
  } catch {}
  addCol("sso_login_states", "email_hint", "ALTER TABLE sso_login_states ADD COLUMN email_hint TEXT");
  addCol("sso_login_states", "used_at", "ALTER TABLE sso_login_states ADD COLUMN used_at TEXT");
  try {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS sso_handoffs (
      code_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      config_id INTEGER,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT
    )`);
  } catch {}
  addCol("sso_handoffs", "config_id", "ALTER TABLE sso_handoffs ADD COLUMN config_id INTEGER");
  addCol("sso_handoffs", "used_at", "ALTER TABLE sso_handoffs ADD COLUMN used_at TEXT");
}

// Signing with the hospital's single sign-on (S0, 2026-11-27; server/eSignature.ts, server/ssoRoutes.ts). signature_sso_requests:
// one signature's round trip to the hospital's sign-in (who, for what purpose, through which configuration), the single-use
// 60-second handoff code the provider's return carries back, and the single-use proof (120 seconds) the signer's own session trades
// it for; codes stored only as SHA-256 hashes, rows kept a day. sso_login_states.sign_request_id marks a provider round trip as a
// signature's. signed_with ('password' or 'sso') and signed_with_provider (the hospital's name) on each signature table say how a
// signature was made; rows from before are empty. CREATE + ALTER blocks together per the NEW DB TABLE RULE.
{
  const addCol = (table: string, col: string, ddl: string) => {
    const cols = (sqlite.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c: any) => c.name);
    if (!cols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
  };
  try {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS signature_sso_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      purpose TEXT NOT NULL,
      config_id INTEGER NOT NULL,
      waiter TEXT,
      created_at TEXT NOT NULL,
      provider_name TEXT,
      signed_in_at TEXT,
      handoff_hash TEXT,
      handoff_expires_at TEXT,
      handed_at TEXT,
      proof_hash TEXT,
      proof_expires_at TEXT,
      used_at TEXT
    )`);
  } catch {}
  for (const [c, d] of [["waiter", "TEXT"], ["provider_name", "TEXT"], ["signed_in_at", "TEXT"], ["handoff_hash", "TEXT"], ["handoff_expires_at", "TEXT"],
    ["handed_at", "TEXT"], ["proof_hash", "TEXT"], ["proof_expires_at", "TEXT"], ["used_at", "TEXT"]]) {
    addCol("signature_sso_requests", c, `ALTER TABLE signature_sso_requests ADD COLUMN ${c} ${d}`);
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_signature_sso_requests_handoff ON signature_sso_requests(handoff_hash)"); } catch {}
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_signature_sso_requests_proof ON signature_sso_requests(proof_hash)"); } catch {}
  addCol("sso_login_states", "sign_request_id", "ALTER TABLE sso_login_states ADD COLUMN sign_request_id INTEGER");
  for (const t of ["policy_signoffs", "policy_attestations", "maintain_record_reviews"]) {
    addCol(t, "signed_with", `ALTER TABLE ${t} ADD COLUMN signed_with TEXT`);
    addCol(t, "signed_with_provider", `ALTER TABLE ${t} ADD COLUMN signed_with_provider TEXT`);
  }
}

// Content-Security-Policy violation reports (2026-10-16, Q47 = 1; server/securityHeaders.ts). The CSP
// ships as Report-Only first; browsers POST what would have been blocked to /api/csp-report. One row
// per (directive, blocked origin, page path) with a running count, so the enforce decision rests on
// real traffic. No query strings, users or IPs are stored. CREATE + ALTER blocks per the NEW DB TABLE RULE.
{
  const addCol = (table: string, col: string, ddl: string) => {
    const cols = (sqlite.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c: any) => c.name);
    if (!cols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
  };
  try {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS csp_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      directive TEXT NOT NULL,
      blocked TEXT NOT NULL,
      page TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 1,
      first_seen TEXT NOT NULL,
      last_seen TEXT NOT NULL,
      UNIQUE(directive, blocked, page)
    )`);
  } catch {}
  addCol("csp_reports", "count", "ALTER TABLE csp_reports ADD COLUMN count INTEGER NOT NULL DEFAULT 1");
  addCol("csp_reports", "first_seen", "ALTER TABLE csp_reports ADD COLUMN first_seen TEXT");
  addCol("csp_reports", "last_seen", "ALTER TABLE csp_reports ADD COLUMN last_seen TEXT");
}

// Nightly PHI scan log (Q56 item 4, 2026-10-16): one row per nightly run of server/phiScan.ts (counts only, never
// the matched text), the evidence a customer's IT review can be shown. CREATE + ALTER per the NEW DB TABLE RULE.
{
  const addCol = (table: string, col: string, ddl: string) => {
    const cols = (sqlite.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c: any) => c.name);
    if (!cols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
  };
  try {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS phi_scan_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scanned_at TEXT NOT NULL,
      tables_scanned INTEGER NOT NULL DEFAULT 0,
      columns_scanned INTEGER NOT NULL DEFAULT 0,
      rows_scanned INTEGER NOT NULL DEFAULT 0,
      finding_count INTEGER NOT NULL DEFAULT 0,
      by_detector_json TEXT
    )`);
  } catch {}
  addCol("phi_scan_log", "tables_scanned", "ALTER TABLE phi_scan_log ADD COLUMN tables_scanned INTEGER NOT NULL DEFAULT 0");
  addCol("phi_scan_log", "columns_scanned", "ALTER TABLE phi_scan_log ADD COLUMN columns_scanned INTEGER NOT NULL DEFAULT 0");
  addCol("phi_scan_log", "rows_scanned", "ALTER TABLE phi_scan_log ADD COLUMN rows_scanned INTEGER NOT NULL DEFAULT 0");
  addCol("phi_scan_log", "finding_count", "ALTER TABLE phi_scan_log ADD COLUMN finding_count INTEGER NOT NULL DEFAULT 0");
  addCol("phi_scan_log", "by_detector_json", "ALTER TABLE phi_scan_log ADD COLUMN by_detector_json TEXT");
}

// Continuous-backup restore probes (2026-10-16): server/continuousBackup.ts writes one timestamped row before each
// restore self-test and checks the restored copy contains it, which measures the real data-loss window. No lab data.
{
  const addCol = (table: string, col: string, ddl: string) => {
    const cols = (sqlite.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c: any) => c.name);
    if (!cols.includes(col)) { try { sqlite.exec(ddl); } catch {} }
  };
  try {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS continuous_backup_probe (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      written_at TEXT NOT NULL,
      note TEXT
    )`);
  } catch {}
  addCol("continuous_backup_probe", "written_at", "ALTER TABLE continuous_backup_probe ADD COLUMN written_at TEXT");
  addCol("continuous_backup_probe", "note", "ALTER TABLE continuous_backup_probe ADD COLUMN note TEXT");
  // Continuous-backup watchdog results (2026-10-27, Michael Q17, server/continuousBackupWatchdog.ts): the hourly
  // shipping check and the daily restore test. No lab data.
  try {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS continuous_backup_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      verdict TEXT NOT NULL,
      checked_at TEXT NOT NULL,
      details_json TEXT
    )`);
  } catch {}
  addCol("continuous_backup_checks", "kind", "ALTER TABLE continuous_backup_checks ADD COLUMN kind TEXT");
  addCol("continuous_backup_checks", "verdict", "ALTER TABLE continuous_backup_checks ADD COLUMN verdict TEXT");
  addCol("continuous_backup_checks", "checked_at", "ALTER TABLE continuous_backup_checks ADD COLUMN checked_at TEXT");
  addCol("continuous_backup_checks", "details_json", "ALTER TABLE continuous_backup_checks ADD COLUMN details_json TEXT");
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS idx_continuous_backup_checks_at ON continuous_backup_checks(kind, checked_at)"); } catch {}
}

// Weekly copy of all records (2026-10-16, server/exportAll.ts runWeeklyExports): opt-in per lab, owner only.
{
  const cols = (sqlite.prepare("PRAGMA table_info(labs)").all() as any[]).map((c: any) => c.name);
  if (!cols.includes("weekly_export_enabled")) { try { sqlite.exec("ALTER TABLE labs ADD COLUMN weekly_export_enabled INTEGER NOT NULL DEFAULT 0"); } catch {} }
}

// No-PHI acknowledgment source (BUG-083, Michael Q66 = 1, 2026-10-28; server/noPhiAcknowledgment.ts). Existing rows are
// classified ONCE, in the same step that adds the column, so a later boot never re-derives them.
{
  const cols = (sqlite.prepare("PRAGMA table_info(users)").all() as any[]).map((c: any) => c.name);
  if (!cols.includes("hipaa_ack_source")) {
    try {
      sqlite.exec("ALTER TABLE users ADD COLUMN hipaa_ack_source TEXT");
      const r = classifyExistingNoPhiAcknowledgments(sqlite);
      console.log(`[migration] hipaa_ack_source added: ${r.onBehalf} set up by Veritas (asked at next sign-in), ${r.signup} from the sign-up form`);
    } catch (e: any) { console.error("[migration] hipaa_ack_source:", e?.message); }
  }
}

// Compliance digest issue builder (Michael 2026-11-10, Q281 = 1; PR 3 of 5; server/digestIssues.ts). One settings row
// per lab, the issues (a draft shows live counts; publish freezes counts_json so each issue stays a dated record), and
// who has read and acknowledged each one. counts_json holds counts only, never a person's name, email or id.
// "One non-withdrawn issue per lab and period" is enforced in code, not by an index. review_box (Michael Q284 = 1,
// 2026-11-11): the PDF's optional "Reviewed by the medical director or designee" box, off by default, copied onto each
// issue when it is drafted so a published issue keeps what it had (PR 5 prints it). notice_sent_at, notice_sent_count and
// notice_sent_by_user_id (PR 5, 2026-11-11): the issue's one notice email, when it went out, to how many people and who sent it;
// set once by POST .../issues/:id/notice, so a second notice is refused (409 NOTICE_SENT). created_by_job (2026-11-11): 1 when
// the daily draft job drafted the issue (runDigestAutoDrafts; the list's "Drafted automatically on <date>"), 0 by hand.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS digest_settings (
    lab_id INTEGER PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 0,
    frequency TEXT NOT NULL DEFAULT 'monthly',
    sections TEXT,
    audience TEXT NOT NULL DEFAULT 'leadership',
    audience_group_ids TEXT NOT NULL DEFAULT '[]',
    ack_default INTEGER NOT NULL DEFAULT 0,
    review_box INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT,
    updated_by_user_id INTEGER
  );
  CREATE TABLE IF NOT EXISTS digest_issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    period_start TEXT NOT NULL,
    period_end TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    note TEXT,
    sections TEXT NOT NULL DEFAULT '[]',
    audience TEXT NOT NULL DEFAULT 'leadership',
    audience_group_ids TEXT NOT NULL DEFAULT '[]',
    ack_requested INTEGER NOT NULL DEFAULT 0,
    review_box INTEGER NOT NULL DEFAULT 0,
    counts_json TEXT,
    counts_as_of TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by_user_id INTEGER,
    published_at TEXT,
    published_by_user_id INTEGER,
    withdrawn_at TEXT,
    withdrawn_reason TEXT,
    notice_sent_at TEXT,
    notice_sent_count INTEGER,
    notice_sent_by_user_id INTEGER,
    created_by_job INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_digest_issues_lab_period ON digest_issues(lab_id, period_start, period_end);
  CREATE TABLE IF NOT EXISTS digest_issue_acks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    read_at TEXT,
    acknowledged_at TEXT,
    UNIQUE(issue_id, user_id)
  );
`);
// PRAGMA migration block per the New DB Table Rule (CLAUDE.md §8).
{
  const addMissing = (table: string, cols: string[], required: Array<[string, string]>) => {
    if (cols.length === 0) return; // fresh DB: CREATE TABLE above handled it
    for (const [c, t] of required) {
      if (!cols.includes(c)) { try { sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${c} ${t}`); } catch {} }
    }
  };
  const colsOf = (rows: { name: string }[]) => rows.map((c) => c.name);
  addMissing("digest_settings", colsOf(sqlite.prepare("PRAGMA table_info(digest_settings)").all() as { name: string }[]), [
    ["enabled", "INTEGER NOT NULL DEFAULT 0"],
    ["frequency", "TEXT NOT NULL DEFAULT 'monthly'"],
    ["sections", "TEXT"],
    ["audience", "TEXT NOT NULL DEFAULT 'leadership'"],
    ["audience_group_ids", "TEXT NOT NULL DEFAULT '[]'"],
    ["ack_default", "INTEGER NOT NULL DEFAULT 0"],
    ["review_box", "INTEGER NOT NULL DEFAULT 0"],
    ["updated_at", "TEXT"],
    ["updated_by_user_id", "INTEGER"],
  ]);
  addMissing("digest_issues", colsOf(sqlite.prepare("PRAGMA table_info(digest_issues)").all() as { name: string }[]), [
    ["status", "TEXT NOT NULL DEFAULT 'draft'"],
    ["note", "TEXT"],
    ["sections", "TEXT NOT NULL DEFAULT '[]'"],
    ["audience", "TEXT NOT NULL DEFAULT 'leadership'"],
    ["audience_group_ids", "TEXT NOT NULL DEFAULT '[]'"],
    ["ack_requested", "INTEGER NOT NULL DEFAULT 0"],
    ["review_box", "INTEGER NOT NULL DEFAULT 0"],
    ["counts_json", "TEXT"],
    ["counts_as_of", "TEXT"],
    ["created_by_user_id", "INTEGER"],
    ["published_at", "TEXT"],
    ["published_by_user_id", "INTEGER"],
    ["withdrawn_at", "TEXT"],
    ["withdrawn_reason", "TEXT"],
    ["notice_sent_at", "TEXT"],
    ["notice_sent_count", "INTEGER"],
    ["notice_sent_by_user_id", "INTEGER"],
    ["created_by_job", "INTEGER NOT NULL DEFAULT 0"],
  ]);
  addMissing("digest_issue_acks", colsOf(sqlite.prepare("PRAGMA table_info(digest_issue_acks)").all() as { name: string }[]), [
    ["read_at", "TEXT"],
    ["acknowledged_at", "TEXT"],
  ]);
}

// VeritaQA by laboratory (B15; server/veritaqaLabColumn.ts): lab_id on the PI tables and the one-time assignment.
ensureVeritaQaLabColumns(sqlite);

// An organization's own quality indicators (B15; server/orgQuality.ts): defined once, every change kept as a version that says
// the month it starts in, and turned on for chosen laboratories of that organization. A laboratory's numbers stay in its own
// pi_metrics row (org_indicator_id) and pi_entries rows. pi_finding_links: a VeritaResponse entry linked to an indicator's month.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS org_quality_indicators (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    organization_id INTEGER NOT NULL,
    created_by_user_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS org_quality_indicator_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    indicator_id INTEGER NOT NULL,
    version INTEGER NOT NULL,
    effective_from TEXT NOT NULL,
    name TEXT NOT NULL,
    definition TEXT,
    numerator_text TEXT,
    denominator_text TEXT,
    kind TEXT NOT NULL DEFAULT 'percent',
    unit TEXT,
    target REAL,
    direction TEXT NOT NULL DEFAULT 'lower_is_better',
    frequency TEXT NOT NULL DEFAULT 'monthly',
    department TEXT NOT NULL DEFAULT '',
    changed_by_user_id INTEGER,
    changed_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(indicator_id, version)
  );
  CREATE TABLE IF NOT EXISTS org_quality_indicator_labs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    indicator_id INTEGER NOT NULL,
    organization_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    metric_id INTEGER NOT NULL,
    turned_on_at TEXT NOT NULL DEFAULT (datetime('now')),
    turned_on_by_user_id INTEGER,
    turned_off_at TEXT,
    turned_off_by_user_id INTEGER,
    UNIQUE(indicator_id, lab_id)
  );
  CREATE TABLE IF NOT EXISTS pi_finding_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    metric_id INTEGER NOT NULL,
    entry_id INTEGER NOT NULL,
    finding_id INTEGER NOT NULL,
    linked_by_user_id INTEGER,
    linked_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(entry_id, finding_id)
  );
  CREATE INDEX IF NOT EXISTS idx_org_quality_indicators_org ON org_quality_indicators(organization_id);
  CREATE INDEX IF NOT EXISTS idx_org_quality_indicator_labs_lab ON org_quality_indicator_labs(lab_id);
  CREATE INDEX IF NOT EXISTS idx_pi_finding_links_finding ON pi_finding_links(finding_id);
`);
// PRAGMA migration block per the New DB Table Rule (CLAUDE.md §8).
{
  const addMissing = (table: string, rows: { name: string }[], required: Array<[string, string]>) => {
    const have = rows.map((c) => c.name);
    for (const [c, ddl] of required) if (!have.includes(c)) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${c} ${ddl}`);
  };
  addMissing("org_quality_indicators", sqlite.prepare("PRAGMA table_info(org_quality_indicators)").all() as { name: string }[], [["created_by_user_id", "INTEGER"], ["created_at", "TEXT"]]);
  addMissing("org_quality_indicator_versions", sqlite.prepare("PRAGMA table_info(org_quality_indicator_versions)").all() as { name: string }[], [
    ["effective_from", "TEXT"], ["definition", "TEXT"], ["numerator_text", "TEXT"], ["denominator_text", "TEXT"], ["kind", "TEXT NOT NULL DEFAULT 'percent'"], ["unit", "TEXT"],
    ["target", "REAL"], ["direction", "TEXT NOT NULL DEFAULT 'lower_is_better'"], ["frequency", "TEXT NOT NULL DEFAULT 'monthly'"], ["department", "TEXT NOT NULL DEFAULT ''"],
    ["changed_by_user_id", "INTEGER"], ["changed_at", "TEXT"],
    // The organization's yellow (watch) band beside its target (Michael 2026-12-22, Q117 = 1; shared/qualityIndicators.ts bandOf).
    ["target_yellow", "REAL"],
    // Laboratories may enter the value itself instead of counts (Johnson 2026-12-23; shared/qualityIndicators.ts directEntryAllowed).
    ["direct_entry", "INTEGER NOT NULL DEFAULT 0"],
  ]);
  // An entry of the value itself ('direct') or of counts ('counts'; NULL on rows from before, which are counts).
  addMissing("pi_entries", sqlite.prepare("PRAGMA table_info(pi_entries)").all() as { name: string }[], [["target_yellow", "REAL"], ["entry_mode", "TEXT"]]);
  addMissing("org_quality_indicator_labs", sqlite.prepare("PRAGMA table_info(org_quality_indicator_labs)").all() as { name: string }[], [
    ["turned_on_at", "TEXT"], ["turned_on_by_user_id", "INTEGER"], ["turned_off_at", "TEXT"], ["turned_off_by_user_id", "INTEGER"],
  ]);
  addMissing("pi_finding_links", sqlite.prepare("PRAGMA table_info(pi_finding_links)").all() as { name: string }[], [["linked_by_user_id", "INTEGER"], ["linked_at", "TEXT"]]);
}

// B25 (2026-12-03): the weekly check of the built-in CLIA presets against the live eCFR (server/ecfrCliaCheck.ts). One row per run in
// ecfr_clia_checks (the comparison, public regulatory text only; the study picker reads the newest), one row per change emailed to
// info@ in ecfr_clia_alerts (one change per row; change_key is unique, so a change is sent once). No lab data. CREATE + ALTER per the
// New DB Table Rule.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS ecfr_clia_checks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    checked_at TEXT NOT NULL,
    ran_by TEXT NOT NULL DEFAULT 'weekly',
    ok INTEGER NOT NULL DEFAULT 0,
    ecfr_as_of TEXT,
    presets INTEGER NOT NULL DEFAULT 0,
    same_count INTEGER NOT NULL DEFAULT 0,
    different_count INTEGER NOT NULL DEFAULT 0,
    not_found_count INTEGER NOT NULL DEFAULT 0,
    unreadable_count INTEGER NOT NULL DEFAULT 0,
    not_in_list_count INTEGER NOT NULL DEFAULT 0,
    result_json TEXT,
    error TEXT
  );
  CREATE TABLE IF NOT EXISTS ecfr_clia_alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    change_key TEXT NOT NULL UNIQUE,
    check_id INTEGER,
    ecfr_as_of TEXT,
    item TEXT,
    subject TEXT,
    sent_to TEXT,
    sent_at TEXT NOT NULL
  );
`);
{
  const addMissing = (table: string, rows: { name: string }[], required: Array<[string, string]>) => {
    const have = rows.map((c) => c.name);
    for (const [c, ddl] of required) if (!have.includes(c)) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${c} ${ddl}`);
  };
  addMissing("ecfr_clia_checks", sqlite.prepare("PRAGMA table_info(ecfr_clia_checks)").all() as { name: string }[], [
    ["ran_by", "TEXT NOT NULL DEFAULT 'weekly'"], ["ok", "INTEGER NOT NULL DEFAULT 0"], ["ecfr_as_of", "TEXT"], ["presets", "INTEGER NOT NULL DEFAULT 0"],
    ["same_count", "INTEGER NOT NULL DEFAULT 0"], ["different_count", "INTEGER NOT NULL DEFAULT 0"], ["not_found_count", "INTEGER NOT NULL DEFAULT 0"],
    ["unreadable_count", "INTEGER NOT NULL DEFAULT 0"], ["not_in_list_count", "INTEGER NOT NULL DEFAULT 0"], ["result_json", "TEXT"], ["error", "TEXT"],
  ]);
  addMissing("ecfr_clia_alerts", sqlite.prepare("PRAGMA table_info(ecfr_clia_alerts)").all() as { name: string }[], [["check_id", "INTEGER"], ["ecfr_as_of", "TEXT"], ["item", "TEXT"], ["subject", "TEXT"], ["sent_to", "TEXT"]]);
}

// The read-only API for a health system's own systems (B19, 2026-12-04; server/apiKeys.ts, server/apiV1.ts). An organization's
// owner makes an API key; it reads the organization's laboratories (all of them, or the ones chosen in api_key_labs) under
// /api/v1/ and nothing else. The key itself is shown once and never stored: key_hash is its SHA-256, key_prefix its first
// characters for the list. created_signed_with / revoked_signed_with say how the owner's password (or hospital sign-in) was asked
// again. api_key_uses is the use log: one row per request a known key makes (key id, route, laboratory, answer, time). No foreign
// keys, as with B16a's tables; the lab purge and the customer purge clear these rows by literal statements. NEW DB TABLE RULE:
// CREATE + PRAGMA-checked ALTERs below.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS api_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    organization_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    key_prefix TEXT NOT NULL,
    key_hash TEXT NOT NULL,
    lab_scope TEXT NOT NULL DEFAULT 'all',
    created_by_user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    created_signed_with TEXT,
    expires_at TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at TEXT,
    revoked_by_user_id INTEGER,
    revoked_signed_with TEXT
  );
  CREATE TABLE IF NOT EXISTS api_key_labs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    api_key_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    UNIQUE(api_key_id, lab_id)
  );
  CREATE TABLE IF NOT EXISTS api_key_uses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    api_key_id INTEGER NOT NULL,
    organization_id INTEGER,
    lab_id INTEGER,
    method TEXT NOT NULL,
    route TEXT NOT NULL,
    status INTEGER NOT NULL,
    ip_address TEXT,
    used_at TEXT NOT NULL
  );
`);
{
  const addMissing = (table: string, rows: { name: string }[], required: Array<[string, string]>) => {
    const have = rows.map((c) => c.name);
    for (const [c, ddl] of required) if (!have.includes(c)) { try { sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${c} ${ddl}`); } catch {} }
  };
  addMissing("api_keys", sqlite.prepare("PRAGMA table_info(api_keys)").all() as { name: string }[], [
    ["organization_id", "INTEGER NOT NULL DEFAULT 0"], ["name", "TEXT NOT NULL DEFAULT ''"], ["key_prefix", "TEXT NOT NULL DEFAULT ''"],
    ["key_hash", "TEXT NOT NULL DEFAULT ''"], ["lab_scope", "TEXT NOT NULL DEFAULT 'all'"], ["created_by_user_id", "INTEGER NOT NULL DEFAULT 0"],
    ["created_at", "TEXT"], ["created_signed_with", "TEXT"], ["expires_at", "TEXT"], ["last_used_at", "TEXT"], ["revoked_at", "TEXT"],
    ["revoked_by_user_id", "INTEGER"], ["revoked_signed_with", "TEXT"],
  ]);
  addMissing("api_key_labs", sqlite.prepare("PRAGMA table_info(api_key_labs)").all() as { name: string }[], [["api_key_id", "INTEGER NOT NULL DEFAULT 0"], ["lab_id", "INTEGER NOT NULL DEFAULT 0"]]);
  addMissing("api_key_uses", sqlite.prepare("PRAGMA table_info(api_key_uses)").all() as { name: string }[], [
    ["api_key_id", "INTEGER NOT NULL DEFAULT 0"], ["organization_id", "INTEGER"], ["lab_id", "INTEGER"], ["method", "TEXT NOT NULL DEFAULT ''"],
    ["route", "TEXT NOT NULL DEFAULT ''"], ["status", "INTEGER NOT NULL DEFAULT 0"], ["ip_address", "TEXT"], ["used_at", "TEXT"],
  ]);
}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_api_keys_org ON api_keys(organization_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_api_keys_prefix ON api_keys(key_prefix)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_api_key_labs_lab ON api_key_labs(lab_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_api_key_uses_key ON api_key_uses(api_key_id, used_at)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_api_key_uses_lab ON api_key_uses(lab_id)`); } catch {}

// QC results through the API (B27, 2026-12-04; server/apiQcResults.ts). api_keys.kind: 'read' (B19's, every key made before) or
// 'qc_results' (sends control results to VeritaQC only). qc_api_submissions: one row per request a QC results key makes to a
// laboratory, with the key's name kept as it was (a run says "Received through the API" and that name, not a person) and the
// counts it was answered with; taking one back is recorded on it. qc_api_results: one row per result in it, as sent (the sender's
// result id, test, level, lot, analyzer, unit, value and time, and the time on the lab's own clock), its status (stored, duplicate,
// waiting, refused, dropped, taken_back), why, and the run it became. A result id is taken in a laboratory once it is stored,
// waiting or taken back (the unique index), so a resend is a duplicate, never a second run. qc_results.api_submission_id marks
// a run that came this way. No foreign keys, as with B19's tables; the lab purge and the customer purge clear these rows by
// literal statements and the export's lab scope. NEW DB TABLE RULE: CREATE + PRAGMA-checked ALTERs below.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS qc_api_submissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lab_id INTEGER NOT NULL,
    organization_id INTEGER,
    api_key_id INTEGER NOT NULL,
    api_key_name TEXT NOT NULL,
    received_at TEXT NOT NULL,
    result_count INTEGER NOT NULL DEFAULT 0,
    stored_count INTEGER NOT NULL DEFAULT 0,
    duplicate_count INTEGER NOT NULL DEFAULT 0,
    waiting_count INTEGER NOT NULL DEFAULT 0,
    refused_count INTEGER NOT NULL DEFAULT 0,
    taken_back_at TEXT,
    taken_back_by_user_id INTEGER,
    taken_back_by_name TEXT,
    take_back_reason TEXT,
    taken_back_count INTEGER
  );
  CREATE TABLE IF NOT EXISTS qc_api_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    submission_id INTEGER NOT NULL,
    lab_id INTEGER NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    sender_id TEXT,
    test_text TEXT,
    level_text TEXT,
    lot_text TEXT,
    instrument_text TEXT,
    unit TEXT,
    result_value REAL,
    result_time TEXT,
    run_date TEXT,
    run_time TEXT,
    status TEXT NOT NULL,
    reason TEXT,
    notes_json TEXT,
    qc_result_id INTEGER,
    received_at TEXT NOT NULL,
    settled_at TEXT,
    settled_by_user_id INTEGER,
    settled_by_name TEXT,
    payload_sha256 TEXT,
    resent_count INTEGER NOT NULL DEFAULT 0,
    last_resent_at TEXT
  );
`);
{
  const addMissing = (table: string, rows: { name: string }[], required: Array<[string, string]>) => {
    const have = rows.map((c) => c.name);
    for (const [c, ddl] of required) if (!have.includes(c)) { try { sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${c} ${ddl}`); } catch {} }
  };
  addMissing("api_keys", sqlite.prepare("PRAGMA table_info(api_keys)").all() as { name: string }[], [["kind", "TEXT NOT NULL DEFAULT 'read'"]]);
  addMissing("qc_results", sqlite.prepare("PRAGMA table_info(qc_results)").all() as { name: string }[], [["api_submission_id", "INTEGER"]]);
  addMissing("qc_api_submissions", sqlite.prepare("PRAGMA table_info(qc_api_submissions)").all() as { name: string }[], [
    ["lab_id", "INTEGER NOT NULL DEFAULT 0"], ["organization_id", "INTEGER"], ["api_key_id", "INTEGER NOT NULL DEFAULT 0"], ["api_key_name", "TEXT NOT NULL DEFAULT ''"],
    ["received_at", "TEXT"], ["result_count", "INTEGER NOT NULL DEFAULT 0"], ["stored_count", "INTEGER NOT NULL DEFAULT 0"], ["duplicate_count", "INTEGER NOT NULL DEFAULT 0"],
    ["waiting_count", "INTEGER NOT NULL DEFAULT 0"], ["refused_count", "INTEGER NOT NULL DEFAULT 0"], ["taken_back_at", "TEXT"], ["taken_back_by_user_id", "INTEGER"],
    ["taken_back_by_name", "TEXT"], ["take_back_reason", "TEXT"], ["taken_back_count", "INTEGER"],
  ]);
  addMissing("qc_api_results", sqlite.prepare("PRAGMA table_info(qc_api_results)").all() as { name: string }[], [
    ["submission_id", "INTEGER NOT NULL DEFAULT 0"], ["lab_id", "INTEGER NOT NULL DEFAULT 0"], ["position", "INTEGER NOT NULL DEFAULT 0"], ["sender_id", "TEXT"],
    ["test_text", "TEXT"], ["level_text", "TEXT"], ["lot_text", "TEXT"], ["instrument_text", "TEXT"], ["unit", "TEXT"], ["result_value", "REAL"], ["result_time", "TEXT"],
    ["run_date", "TEXT"], ["run_time", "TEXT"], ["status", "TEXT NOT NULL DEFAULT 'refused'"], ["reason", "TEXT"], ["notes_json", "TEXT"], ["qc_result_id", "INTEGER"], ["received_at", "TEXT"],
    ["settled_at", "TEXT"], ["settled_by_user_id", "INTEGER"], ["settled_by_name", "TEXT"],
    // Security review: a result sent again by the same key with the same content gets its first answer back and writes no row; the
    // content's SHA-256 says it is the same, and resent_count / last_resent_at count the resends.
    ["payload_sha256", "TEXT"], ["resent_count", "INTEGER NOT NULL DEFAULT 0"], ["last_resent_at", "TEXT"],
  ]);
}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_qc_results_api_submission ON qc_results(api_submission_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_qc_api_submissions_lab ON qc_api_submissions(lab_id, id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_qc_api_results_submission ON qc_api_results(submission_id, position)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_qc_api_results_lab_status ON qc_api_results(lab_id, status, received_at)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_qc_api_results_run ON qc_api_results(qc_result_id)`); } catch {}
try { sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_qc_api_results_sender ON qc_api_results(lab_id, sender_id)`); } catch {}
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_qc_api_results_sender ON qc_api_results(lab_id, sender_id) WHERE sender_id IS NOT NULL AND status IN ('stored', 'waiting', 'taken_back')`); } catch {}
// The narrated training videos (TV1, 2026-12-06; server/trainingVideos.ts). One row per video; the file itself is on the volume
// in TRAINING_VIDEO_ROOT (default /data/training-videos), never in the database or the repo, and no off-site copy takes it (it
// is uploaded again from OneDrive). Veritas's own content, not any lab's: no lab_id, no person. NEW DB TABLE RULE: CREATE +
// PRAGMA-checked ALTERs below.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS training_videos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    description TEXT,
    module_key TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    duration_seconds REAL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    sha256 TEXT NOT NULL DEFAULT '',
    file_name TEXT NOT NULL DEFAULT '',
    poster_file TEXT,
    poster_sha256 TEXT,
    poster_type TEXT,
    uploaded_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);
{
  const have = (sqlite.prepare("PRAGMA table_info(training_videos)").all() as { name: string }[]).map((c) => c.name);
  const required: Array<[string, string]> = [
    ["title", "TEXT NOT NULL DEFAULT ''"], ["description", "TEXT"], ["module_key", "TEXT"], ["sort_order", "INTEGER NOT NULL DEFAULT 0"],
    ["duration_seconds", "REAL"], ["size_bytes", "INTEGER NOT NULL DEFAULT 0"], ["sha256", "TEXT NOT NULL DEFAULT ''"],
    ["file_name", "TEXT NOT NULL DEFAULT ''"], ["poster_file", "TEXT"], ["poster_sha256", "TEXT"], ["poster_type", "TEXT"], ["uploaded_at", "TEXT"],
    ["created_at", "TEXT"],
  ];
  for (const [c, ddl] of required) if (!have.includes(c)) { try { sqlite.exec(`ALTER TABLE training_videos ADD COLUMN ${c} ${ddl}`); } catch {} }
}
try { sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_training_videos_slug ON training_videos(slug)`); } catch {}
