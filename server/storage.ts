import { db } from "./db";
import { parseRunDetails, serializeRunDetails } from "@shared/studyRunDetails";
import { regressionModelToStore } from "@shared/regressionModel";
import { users, studies, contactMessages } from "@shared/schema";
import type { User, InsertStudy, Study, InsertContact } from "@shared/schema";
import { eq, desc, sql } from "drizzle-orm";
import {
  resolveCanonicalAnalyte,
  teaByAnalyte,
  floorByAnalyte,
} from "./backfillAbsoluteFloor";

/**
 * Write-side canonical TEa guard.
 *
 * Re-resolves test_name -> canonical analyte and overrides clia_allowable_error,
 * tea_is_percentage, tea_unit, clia_absolute_floor, clia_absolute_unit on every
 * study insert. Prevents stored TEa from drifting away from the 42 CFR §493
 * canonical list between server startups (the backfill self-heal also runs at
 * startup, but a guard at the write boundary closes the window where buggy UI
 * code or a stale demo button could persist non-canonical values, even briefly).
 *
 * If test_name does not resolve to a canonical analyte (e.g. a non-CFR analyte
 * like Lipase), the input values are preserved unchanged.
 */
export function enforceCanonicalTea<T extends Partial<InsertStudy> & { testName: string }>(study: T): T {
  // Trust an explicit preset selection. When the user picks a CLIA TEa preset in
  // the dropdown, cliaAllowableError already carries that preset's exact,
  // authoritative value (and a "Lab-defined" preset carries the lab's own
  // value). Re-deriving the TEa from the free-text testName here is what let a
  // plain "Hemoglobin" study substring-collapse into "Hemoglobin A1c" and
  // overwrite the selected 4% with 8% (Troy Regional, 2026-08-14). A chosen
  // preset is the source of truth; the guard below is only for legacy/free-text
  // rows that carry no preset label.
  const presetLabel = (study as any).cliaPresetLabel;
  if (presetLabel != null && String(presetLabel).trim() !== "") return study;

  const canonical = resolveCanonicalAnalyte(study.testName);
  if (!canonical) return study;
  const tea = teaByAnalyte.get(canonical);
  if (!tea) return study;

  const out: any = { ...study };
  if (tea.mode === "percent") {
    out.cliaAllowableError = tea.value; // fractional
    out.teaIsPercentage = 1;
    out.teaUnit = "%";
    const floor = floorByAnalyte.get(canonical);
    if (floor) {
      out.cliaAbsoluteFloor = floor.value;
      out.cliaAbsoluteUnit = floor.unit;
    } else {
      out.cliaAbsoluteFloor = null;
      out.cliaAbsoluteUnit = null;
    }
  } else {
    out.cliaAllowableError = tea.value;
    out.teaIsPercentage = 0;
    out.teaUnit = tea.unit;
    out.cliaAbsoluteFloor = null;
    out.cliaAbsoluteUnit = null;
  }
  return out as T;
}

export interface IStorage {
  // Users
  createUser(email: string, passwordHash: string, name: string): User;
  getUserByEmail(email: string): User | undefined;
  getUserById(id: number): User | undefined;
  updateUserPlan(id: number, plan: string, credits: number): void;
  updateUserStripe(id: number, data: { stripeCustomerId?: string; stripeSubscriptionId?: string | null; plan?: string }): void;
  getUserByStripeCustomerId(customerId: string): User | undefined;
  // Multi-Lab Tier 2 Phase 4.1: lab-keyed Stripe lookup. labs is not in the
  // drizzle schema, so this returns the raw row shape.
  getLabByStripeCustomerId(customerId: string): any;
  addStudyCredits(id: number, credits: number): void;
  deleteUser(id: number): void;
  // Studies
  createStudy(study: InsertStudy): Study;
  getStudy(id: number): Study | undefined;
  getStudiesByUser(userId: number): Study[];
  getStudiesByLab(labId: number): Study[];
  getStudiesByLabForUser(labId: number, userId: number): Study[];
  getAllStudies(): Study[];
  updateStudyStatus(id: number, status: string): void;
  deleteStudy(id: number): void;
  // Contact
  createContactMessage(msg: InsertContact): void;
}

class DatabaseStorage implements IStorage {
  createUser(email: string, passwordHash: string, name: string): User {
    // New accounts get 2 free study credits (the standing VeritaCheck trial).
    // See server/studyCredits.ts (STUDY_CREDIT_FREE_GRANT). Subscription plans
    // are uncapped; free/per_study consume credits per study created.
    return db.insert(users).values({
      email, passwordHash, name, plan: "free", studyCredits: 2,
      createdAt: new Date().toISOString()
    }).returning().get();
  }
  getUserByEmail(email: string): User | undefined {
    return db.select().from(users).where(eq(users.email, email.toLowerCase())).get();
  }
  getUserById(id: number): User | undefined {
    return db.select().from(users).where(eq(users.id, id)).get();
  }
  updateUserPlan(id: number, plan: string, credits: number): void {
    db.update(users).set({ plan, studyCredits: credits }).where(eq(users.id, id)).run();
  }
  updateUserStripe(id: number, data: { stripeCustomerId?: string; stripeSubscriptionId?: string | null; plan?: string }): void {
    const updateData: Record<string, any> = {};
    if (data.stripeCustomerId !== undefined) updateData.stripeCustomerId = data.stripeCustomerId;
    if (data.stripeSubscriptionId !== undefined) updateData.stripeSubscriptionId = data.stripeSubscriptionId;
    if (data.plan !== undefined) updateData.plan = data.plan;
    if (Object.keys(updateData).length > 0) {
      db.update(users).set(updateData).where(eq(users.id, id)).run();
    }
  }
  getUserByStripeCustomerId(customerId: string): User | undefined {
    return db.select().from(users).where(eq(users.stripeCustomerId, customerId)).get();
  }
  getLabByStripeCustomerId(customerId: string): any {
    return (db as any).$client.prepare("SELECT * FROM labs WHERE stripe_customer_id = ?").get(customerId);
  }
  addStudyCredits(id: number, credits: number): void {
    const user = this.getUserById(id);
    if (!user) return;
    db.update(users).set({
      plan: "per_study",
      studyCredits: (user.studyCredits || 0) + credits,
    }).where(eq(users.id, id)).run();
  }
  deleteUser(id: number): void {
    const sqlite = (db as any).$client;
    const del = (table: string, col = "user_id") =>
      sqlite.prepare(`DELETE FROM ${table} WHERE ${col} = ?`).run(id);
    sqlite.transaction(() => {
      // Indirect children (grandchild tables first)
      sqlite.prepare("DELETE FROM veritacheck_verification_studies WHERE verification_id IN (SELECT id FROM veritacheck_verifications WHERE user_id = ?)").run(id);
      sqlite.prepare("DELETE FROM veritacheck_verification_instruments WHERE verification_id IN (SELECT id FROM veritacheck_verifications WHERE user_id = ?)").run(id);
      sqlite.prepare("DELETE FROM competency_quiz_results WHERE quiz_id IN (SELECT id FROM competency_quizzes WHERE user_id = ?)").run(id);
      sqlite.prepare("DELETE FROM competency_assessment_items WHERE assessment_id IN (SELECT a.id FROM competency_assessments a JOIN competency_programs p ON a.program_id = p.id WHERE p.user_id = ?)").run(id);
      sqlite.prepare("DELETE FROM competency_assessments WHERE program_id IN (SELECT id FROM competency_programs WHERE user_id = ?)").run(id);
      sqlite.prepare("DELETE FROM competency_method_groups WHERE program_id IN (SELECT id FROM competency_programs WHERE user_id = ?)").run(id);
      sqlite.prepare("DELETE FROM competency_checklist_items WHERE program_id IN (SELECT id FROM competency_programs WHERE user_id = ?)").run(id);
      sqlite.prepare("DELETE FROM competency_program_not_applicable WHERE program_id IN (SELECT id FROM competency_programs WHERE user_id = ?)").run(id);
      sqlite.prepare("DELETE FROM veritascan_items WHERE scan_id IN (SELECT id FROM veritascan_scans WHERE user_id = ?)").run(id);
      sqlite.prepare("DELETE FROM cumsum_entries WHERE tracker_id IN (SELECT id FROM cumsum_trackers WHERE user_id = ?)").run(id);
      sqlite.prepare("DELETE FROM veritamap_amr_values WHERE map_id IN (SELECT id FROM veritamap_maps WHERE user_id = ?)").run(id);
      sqlite.prepare("DELETE FROM veritamap_analyte_values WHERE map_id IN (SELECT id FROM veritamap_maps WHERE user_id = ?)").run(id);
      sqlite.prepare("DELETE FROM veritamap_instrument_tests WHERE instrument_id IN (SELECT i.id FROM veritamap_instruments i JOIN veritamap_maps m ON i.map_id = m.id WHERE m.user_id = ?)").run(id);
      // VeritaStaff rows that point at this account's instruments (FK; see server/veritamapDelete.ts)
      sqlite.prepare("DELETE FROM staff_duty_change_events WHERE instrument_id IN (SELECT i.id FROM veritamap_instruments i JOIN veritamap_maps m ON i.map_id = m.id WHERE m.user_id = ?)").run(id);
      sqlite.prepare("DELETE FROM staff_employee_instruments WHERE instrument_id IN (SELECT i.id FROM veritamap_instruments i JOIN veritamap_maps m ON i.map_id = m.id WHERE m.user_id = ?)").run(id);
      sqlite.prepare("DELETE FROM veritamap_instruments WHERE map_id IN (SELECT id FROM veritamap_maps WHERE user_id = ?)").run(id);
      sqlite.prepare("DELETE FROM veritamap_tests WHERE map_id IN (SELECT id FROM veritamap_maps WHERE user_id = ?)").run(id);
      sqlite.prepare("DELETE FROM staff_competency_schedules WHERE employee_id IN (SELECT id FROM staff_employees WHERE user_id = ?)").run(id);
      sqlite.prepare("DELETE FROM staff_roles WHERE employee_id IN (SELECT id FROM staff_employees WHERE user_id = ?)").run(id);
      sqlite.prepare("DELETE FROM pt_corrective_actions WHERE user_id = ?").run(id);
      sqlite.prepare("DELETE FROM pt_event_evaluations WHERE event_id IN (SELECT id FROM pt_events WHERE user_id = ?)").run(id);
      sqlite.prepare("DELETE FROM pt_events WHERE user_id = ?").run(id);
      sqlite.prepare("DELETE FROM staffing_hourly_data WHERE study_id IN (SELECT id FROM staffing_studies WHERE account_id = ?)").run(id);
      // VeritaQA: this account's departments, with what hangs on them, except those of a laboratory someone else owns now.
      const qaDepts = "SELECT id FROM pi_departments WHERE account_id = ? AND (lab_id IS NULL OR lab_id NOT IN (SELECT id FROM labs WHERE owner_user_id <> ?))";
      sqlite.prepare(`DELETE FROM pi_finding_links WHERE metric_id IN (SELECT id FROM pi_metrics WHERE department_id IN (${qaDepts}))`).run(id, id);
      sqlite.prepare(`DELETE FROM org_quality_indicator_labs WHERE metric_id IN (SELECT id FROM pi_metrics WHERE department_id IN (${qaDepts}))`).run(id, id);
      sqlite.prepare(`DELETE FROM pi_entries WHERE metric_id IN (SELECT id FROM pi_metrics WHERE department_id IN (${qaDepts}))`).run(id, id);
      sqlite.prepare(`DELETE FROM pi_metrics WHERE department_id IN (${qaDepts})`).run(id, id);
      sqlite.prepare(`DELETE FROM pi_departments WHERE id IN (${qaDepts})`).run(id, id);
      // Roll-up groups (server/rollupGroups.ts): this person's own network groups and their lab rows.
      sqlite.prepare("DELETE FROM rollup_group_labs WHERE group_id IN (SELECT id FROM rollup_groups WHERE owner_user_id = ?)").run(id);
      // Direct children
      del("rollup_groups", "owner_user_id");
      del("user_sessions");
      del("user_seats", "owner_user_id");
      del("lab_members"); // a user's lab memberships die with the user (FK -> users)
      del("reset_tokens");
      del("studies");
      del("invoice_requests");
      del("veritamap_maps");
      del("veritascan_scans");
      del("cumsum_trackers");
      del("competency_programs");
      del("competency_employees");
      del("competency_quizzes");
      del("staff_employees");
      del("staff_labs");
      del("lab_certificate_reminders");
      del("lab_certificate_documents");
      del("lab_certificates");
      del("pt_enrollments");
      del("pt_enrollments_v2");
      del("veritacheck_verifications");
      del("veritapolicy_requirement_status");
      del("veritapolicy_lab_policies");
      del("veritapolicy_settings");
      del("veritatrack_signoffs");
      del("veritatrack_tasks");
      del("nightly_snapshots");
      del("audit_log");
      del("productivity_months", "account_id");
      del("staffing_studies", "account_id");
      del("inventory_items", "account_id");
      // Finally delete the user
      del("users", "id");
    })();
  }
  createStudy(study: InsertStudy): Study {
    // Correlation run details are stored only in their normalized shape (shared/studyRunDetails.ts), whatever was sent.
    if ((study as any).runDetails !== undefined) (study as any).runDetails = serializeRunDetails(parseRunDetails((study as any).runDetails));
    // B14e: a known model on a study type that has one, else nothing (shared/regressionModel.ts).
    (study as any).regressionModel = regressionModelToStore(study.studyType, (study as any).regressionModel);
    const guarded = enforceCanonicalTea(study);
    return db.insert(studies).values(guarded).returning().get();
  }
  getStudy(id: number): Study | undefined {
    return db.select().from(studies).where(eq(studies.id, id)).get();
  }
  getStudiesByUser(userId: number): Study[] {
    return db.select().from(studies).where(eq(studies.userId, userId)).orderBy(desc(studies.id)).all();
  }
  getStudiesByLab(labId: number): Study[] {
    // studies.lab_id is a DB column not modeled in the Drizzle `studies` schema,
    // so scope with a raw SQL predicate inside the same select (identical Study
    // shape to getStudiesByUser).
    return db.select().from(studies).where(sql`lab_id = ${labId}`).orderBy(desc(studies.id)).all();
  }
  getStudiesByLabForUser(labId: number, userId: number): Study[] {
    // Active-lab rows PLUS the caller's OWN studies that predate lab stamping
    // (lab_id IS NULL). Those pre-backfill orphans have no lab to leak across, so
    // surfacing them to their own author is leak-safe, and it prevents a legacy
    // no-lab study from vanishing once its author resolves to a lab (2026-08-25
    // review Finding 2). Never returns another lab's rows or another user's rows.
    return db.select().from(studies)
      .where(sql`(lab_id = ${labId} OR (lab_id IS NULL AND user_id = ${userId}))`)
      .orderBy(desc(studies.id)).all();
  }
  getAllStudies(): Study[] {
    return db.select().from(studies).orderBy(desc(studies.id)).all();
  }
  updateStudyStatus(id: number, status: string): void {
    db.update(studies).set({ status }).where(eq(studies.id, id)).run();
  }
  deleteStudy(id: number): void {
    // The study's own notes go with it (the study delete itself is recorded in the audit trail).
    (db as any).$client.prepare("DELETE FROM study_notes WHERE study_id = ?").run(id);
    (db as any).$client.prepare("DELETE FROM study_protocol_deviations WHERE study_id = ?").run(id); // B14a: and its deviations
    db.delete(studies).where(eq(studies.id, id)).run();
  }
  createContactMessage(msg: InsertContact): void {
    db.insert(contactMessages).values({ ...msg, createdAt: new Date().toISOString() }).run();
  }
}

export const storage = new DatabaseStorage();
