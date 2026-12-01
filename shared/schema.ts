import { sqliteTable, text, integer, real } from "drizzle-orm/sqlite-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

// Users table
export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  name: text("name").notNull(),
  plan: text("plan").notNull().default("free"), // "free" | "per_study" | "annual"
  studyCredits: integer("study_credits").notNull().default(0),
  stripeCustomerId: text("stripe_customer_id"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  hasCompletedOnboarding: integer("has_completed_onboarding").notNull().default(0),
  subscriptionExpiresAt: text("subscription_expires_at"),
  subscriptionStatus: text("subscription_status").notNull().default("free"),
  createdAt: text("created_at").notNull(),
});

export const insertUserSchema = createInsertSchema(users).omit({ id: true, passwordHash: true, createdAt: true, plan: true, studyCredits: true, hasCompletedOnboarding: true });
export const loginSchema = z.object({ email: z.string().email(), password: z.string().min(6) });
export const registerSchema = z.object({ email: z.string().email(), password: z.string().min(6), name: z.string().min(1), hipaa_acknowledged: z.boolean().optional() });
export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof users.$inferSelect;

// Studies table
export const studies = sqliteTable("studies", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id"),
  createdByUserId: integer("created_by_user_id"),
  testName: text("test_name").notNull(),
  instrument: text("instrument").notNull(),
  analyst: text("analyst").notNull(),
  date: text("date").notNull(),
  studyType: text("study_type").notNull(),
  cliaAllowableError: real("clia_allowable_error").notNull(),
  dataPoints: text("data_points").notNull(),
  instruments: text("instruments").notNull(),
  status: text("status").notNull().default("completed"),
  teaIsPercentage: integer("tea_is_percentage").default(1),
  teaUnit: text("tea_unit").default("%"),
  cliaAbsoluteFloor: real("clia_absolute_floor"),
  cliaAbsoluteUnit: text("clia_absolute_unit"),
  // The CLIA TEa preset label the user picked at study-create time, e.g.
  // "pCO2, Blood Gas Analyzer (±8% or ±5 mm Hg)". Surfaced on the report so a
  // preset crosswire (e.g. picking pCO2 thinking it is Serum CO2) is visible
  // at review time. NULL for legacy studies and for the "Use custom TEa"
  // branch (those show "Lab-defined" instead). Frozen at write time so
  // renaming the preset list later does not retroactively change historical
  // reports.
  cliaPresetLabel: text("clia_preset_label"),
  instrumentMeta: text("instrument_meta"),
  // Phase 1 parity (2026-05-20): optional inputs for the simple precision
  // study that mirror other evaluation tools's "User's Specifications" panel. Vendor
  // SD drives the optional three-state verdict; target mean drives the
  // optional bias / %bias surface; concentration + target CV are echoed in
  // the Supporting Data panel only.
  vendorSd: real("vendor_sd"),
  vendorSdConcentration: real("vendor_sd_concentration"),
  targetMean: real("target_mean"),
  targetCv: real("target_cv"),
  // EE Day 2 QC traceability fields (2026-05-20). Universal CLIA lot-
  // tracking fields surfaced in the Supporting Data panel when set.
  // All four are nullable; legacy studies carry NULL and the rows hide.
  controlLot: text("control_lot"),
  reagentLot: text("reagent_lot"),
  comment: text("comment"),
  resultUnits: text("result_units"),
  // Calibration Verification + Correlation: the known-value material named on the report (NULL = default wording).
  material: text("material"),
  // Correlation run details (2026-10-26): JSON {specimenType, instruments: {<analyzer>: {reagentLot, calibratorLot, dateRun}}}
  // for Correlation / Method Comparison and Calibration Verification + Correlation. NULL = none entered. See shared/studyRunDetails.ts.
  runDetails: text("run_details"),
  // B14e (2026-12-01): the regression model the study reports (shared/regressionModel.ts). NULL = saved before the
  // choice existed, read as Deming.
  regressionModel: text("regression_model"),
  createdAt: text("created_at").notNull(),
});

export const insertStudySchema = createInsertSchema(studies).omit({ id: true });
export type InsertStudy = z.infer<typeof insertStudySchema>;
export type Study = typeof studies.$inferSelect;

// Contact messages
export const contactMessages = sqliteTable("contact_messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  email: text("email").notNull(),
  message: text("message").notNull(),
  createdAt: text("created_at").notNull(),
});

export const insertContactSchema = createInsertSchema(contactMessages).omit({ id: true, createdAt: true });
export type InsertContact = z.infer<typeof insertContactSchema>;

// Labs table — normalized lab identity shared across owner + seats
export const labs = sqliteTable("labs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  cliaNumber: text("clia_number").unique(),
  labName: text("lab_name"),
  accreditationCap: integer("accreditation_cap").notNull().default(0),
  accreditationTjc: integer("accreditation_tjc").notNull().default(0),
  accreditationCola: integer("accreditation_cola").notNull().default(0),
  accreditationAabb: integer("accreditation_aabb").notNull().default(0),
  accreditationIso: integer("accreditation_iso").notNull().default(0),
  timeZone: text("time_zone"), // per-lab time zone; NULL = from the CLIA state (shared/labTimeZone.ts)
  cliaLocked: integer("clia_locked").notNull().default(0),
  labNameLocked: integer("lab_name_locked").notNull().default(0),
  ownerUserId: integer("owner_user_id").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export type Lab = typeof labs.$inferSelect;

// Lab audit log — tracks changes to lab identity fields
export const labAuditLog = sqliteTable("lab_audit_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  labId: integer("lab_id").notNull(),
  changedByUserId: integer("changed_by_user_id").notNull(),
  fieldName: text("field_name").notNull(),
  oldValue: text("old_value"),
  newValue: text("new_value"),
  changedAt: text("changed_at").notNull(),
  changeReason: text("change_reason"),
});

export type LabAuditEntry = typeof labAuditLog.$inferSelect;

// Password reset tokens
export const resetTokens = sqliteTable("reset_tokens", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  token: text("token").notNull().unique(),
  expiresAt: text("expires_at").notNull(),
  usedAt: text("used_at"),
});

// VeritaMap instrument-add requests. Customers fill a short form when the
// instrument they need is not in the picker; submissions email
// info@veritaslabservices.com and queue for review. Status: pending /
// approved (instrument added to fdaInstrumentData.json) / rejected (with
// reviewer notes). Available on every tier so the feedback channel is
// never gated.
export const veritamapInstrumentRequests = sqliteTable("veritamap_instrument_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  labId: integer("lab_id"),
  instrumentName: text("instrument_name").notNull(),
  vendor: text("vendor"),
  categorySuggestion: text("category_suggestion"),
  exampleAnalytes: text("example_analytes"),
  notes: text("notes"),
  status: text("status").notNull().default("pending"),
  reviewerNotes: text("reviewer_notes"),
  resolvedByUserId: integer("resolved_by_user_id"),
  resolvedAt: text("resolved_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// DataPoint shape (JSON)
export interface DataPoint {
  level: number;
  expectedValue: number | null;
  instrumentValues: { [key: string]: number | null };
  // Qualitative / semi-quantitative categorical fields (used INSTEAD of numeric fields)
  expectedCategory?: string | null;
  instrumentCategories?: { [key: string]: string | null };
}

// ── Seat permissions (shared between client + server) ──────────────────────
// Single source of truth for which module keys participate in seat-level
// view/edit gating. Used by:
//   * client useIsReadOnly resolver (SubscriptionBanner.tsx)
//   * server requireModuleEdit middleware (routes.ts)
//   * AccountSettingsPage MODULE_LIST (its labels come from SEAT_MODULE_LABELS below)
// New per-module gated modules MUST be added here AND given a label in
// SEAT_MODULE_LABELS, or seat permissions silently miss them and
// existing seats with universally-edit access break on the new page.
export const SEAT_MODULE_KEYS = [
  'veritacheck',
  'veritamap',
  'veritascan',
  'veritacomp',
  'veritastaff',
  'veritapt',
  'veritapolicy',
  'veritalab',
  'veritatrack',
  'veritabench',  // covers VeritaPace, VeritaShift, VeritaQA (all under /veritabench/*)
  'veritastock',  // VeritaStock inventory manager
  'veritaresponse',  // VeritaResponse post-survey deficiency response (parking-lot #17)
  'veritaops',  // VeritaOps CPRT/leverage: write routes are gated by requireModuleEdit('veritaops'),
                // so it MUST be grantable here or custom-permission seats are locked out of all VeritaOps edits.
  'veritamaintain',  // VeritaMaintain equipment maintenance (route /equipment-app): write routes gated by
                     // requireModuleEdit('veritamaintain') so view-only seats cannot edit equipment.
  'veritaqc',  // VeritaQC: QC entry stays open to every lab member; supervisor actions (void a run,
               // exclude from baseline, monthly review) are gated by requireModuleEdit('veritaqc') (#84).
] as const;

export type SeatModuleKey = typeof SEAT_MODULE_KEYS[number];

// The name a person reads for each module key: the Team Members permission list (AccountSettingsPage MODULE_LIST) and
// requireModuleEdit's view-only refusal, which named the module by its key ("view-only access to veritamap", BUG-168).
// VeritaCheck, VeritaMap and VeritaScan are registered (®); every other module carries ™ (CLAUDE.md section 3).
export const SEAT_MODULE_LABELS: Record<SeatModuleKey, string> = {
  veritacheck: 'VeritaCheck®',
  veritamap: 'VeritaMap®',
  veritascan: 'VeritaScan®',
  veritacomp: 'VeritaComp™',
  veritastaff: 'VeritaStaff™',
  veritapt: 'VeritaPT™',
  veritapolicy: 'VeritaDC™',
  veritalab: 'VeritaLab™',
  veritatrack: 'VeritaTrack™',
  veritabench: 'VeritaQA™ Suite', // VeritaPace, VeritaShift, VeritaQA
  veritastock: 'VeritaStock™',
  veritaresponse: 'VeritaResponse™',
  veritaops: 'VeritaOps™',
  veritamaintain: 'VeritaMaintain™',
  veritaqc: 'VeritaQC™',
};

/** A module key's display name, or the key itself when it is not a seat module. */
export const seatModuleLabel = (key: string): string => (SEAT_MODULE_LABELS as Record<string, string>)[key] ?? key;

// Stored shape on disk (user_seats.permissions JSON column). Two shapes are
// accepted on read for backward compatibility:
//   1. Legacy flat map: { veritacheck: 'edit', veritamap: 'view', ... }
//   2. New mode shape:  { mode: 'edit_all'|'view_all'|'custom', overrides?: { ... } }
// All new writes use the mode shape. Auto-upgrade: if the legacy flat map has
// every SEAT_MODULE_KEYS entry set to 'edit', the resolver treats it as mode:
// 'edit_all' so future modules are inherited (this is what David's seat hits).
export type SeatPermLevel = 'view' | 'edit';
export type SeatPermMode = 'edit_all' | 'view_all' | 'custom';
// B17 (2026-12-01): a module can also be Hidden for a seat (shared/moduleVisibility.ts). For every edit check Hidden reads as
// 'view' (resolveSeatPermission below), so a hidden module never edits; the read refusal is labScopeMiddleware's.
export type SeatModuleSetting = SeatPermLevel | 'hidden';

export type SeatPermissionsLegacy = Record<string, SeatPermLevel>;
export interface SeatPermissionsModeShape {
  mode: SeatPermMode;
  overrides?: Record<string, SeatModuleSetting>;
  /** B17: VeritaDC edit limited to these manuals and their sub-manuals; absent means every manual (shared/dcManualLimit.ts). */
  dcManuals?: number[];
}
export type SeatPermissions = SeatPermissionsLegacy | SeatPermissionsModeShape | null;

// Resolver: returns the effective view/edit for a given module under any shape.
//
// Auto-upgrade rule (this is the David fix): a legacy flat map where every
// PRESENT key is 'edit' is treated as mode:'edit_all' so the seat inherits
// modules that didn't exist when the seat was granted. Concretely: David's
// seat was granted when MODULE_LIST had 9 keys, all set to 'edit'. Now
// MODULE_LIST has 11 keys (veritabench + veritastock added). Without this
// rule, the resolver would return 'view' for veritabench (the page he hit)
// because the key isn't in his stored map. With this rule, since every key
// HE has is 'edit', we infer the owner intended universal edit and return
// 'edit' for any module key, including ones added later.
//
// Guard: an empty flat map ({}) does NOT auto-upgrade -- it falls through
// to the literal lookup which returns 'view'. A flat map with mixed
// view/edit values is read literally; missing keys default to 'view'.
export function resolveSeatPermission(
  perms: SeatPermissions,
  moduleKey: string
): SeatPermLevel {
  if (!perms) return 'view';
  // New shape
  if (typeof (perms as any).mode === 'string') {
    const m = perms as SeatPermissionsModeShape;
    // A module set to Hidden (B17) reads as view: it never edits.
    const set = m.overrides?.[moduleKey];
    const o: SeatPermLevel | undefined = set === 'hidden' ? 'view' : set;
    if (m.mode === 'edit_all') return o ?? 'edit';
    if (m.mode === 'view_all') return o ?? 'view';
    // custom
    return (o ?? 'view') as SeatPermLevel;
  }
  // Legacy flat map -- check for auto-upgrade signal first.
  // Auto-upgrade fires iff: at least one key present AND every present key
  // has value 'edit'. (An empty object would otherwise vacuously satisfy
  // "every" and incorrectly upgrade.)
  const flat = perms as SeatPermissionsLegacy;
  const presentKeys = Object.keys(flat);
  if (presentKeys.length > 0 && presentKeys.every(k => flat[k] === 'edit')) {
    return 'edit';
  }
  return (flat[moduleKey] === 'edit' ? 'edit' : 'view');
}

