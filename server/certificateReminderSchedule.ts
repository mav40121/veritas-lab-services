// VeritaLab certificate reminder schedule per organization (Michael 2026-12-23, option 1; shared/certificateReminderSchedule.ts
// holds the points and the date math).
//
// organizations.cert_reminder_points holds an organization's own schedule (JSON list of point keys); NULL is the default
// (9 months, 6 months, 3 months, 30 days), so a lab with no organization or an organization that chose nothing keeps the
// schedule every lab had. The expiration notice always stays. Set by the organization's active owners and admins (the
// people who carry its system reach, server/twoFactor.ts ORG_MANAGERS_OF) and its billing owner; never by Veritas support
// (who may read it) or by an admin of one lab.
//
// Reminder rows (lab_certificate_reminders) are written ahead of time. rescheduleCertificate is the one writer:
//   - rows already sent or skipped stay as history, and a notice is never written again for a date it was sent or skipped on,
//     so editing a certificate (a note, a link) no longer sends its last notice again (before, every edit deleted every row,
//     sent ones too, and wrote them all back unsent, so the newest past one went out a second time);
//   - a waiting row the schedule still wants stays as it is; one it no longer wants is removed;
//   - a point whose date has passed is written as skipped, never sent late, when a notice dated on or after it was already
//     sent, or when the schedule itself changed (mode "scheduleChange"), so a schedule change never sends a burst or a stale
//     notice; on a new certificate the sender's own rule still applies (only the newest due notice goes, older ones skipped).
import { logAudit } from "./audit";
import { ORG_MANAGERS_OF } from "./twoFactor";
import { isVlsSupportUser } from "./vlsSupport";
import {
  cleanReminderPoints, effectivePoints, nextNotice, planCertificateRows, reminderKey as key, scheduleSummary, storedReminderPoints, REMINDER_POINTS,
  type ReminderPointKey, type ReminderRow, type RescheduleMode,
} from "@shared/certificateReminderSchedule";
export { planCertificateRows, nextNotice, SKIP_LATER_SENT, SKIP_SCHEDULE_CHANGED, type RescheduleMode, type ReminderRow } from "@shared/certificateReminderSchedule";

type Sqlite = any;
/** The schedule a lab's certificates follow: its organization's, or the default. */
export function labReminderSchedule(sqlite: Sqlite, labId: number | null | undefined): { points: ReminderPointKey[] | null; organization: { id: number; name: string } | null } {
  if (!labId) return { points: null, organization: null };
  const row = sqlite.prepare(
    "SELECT o.id, o.name, o.cert_reminder_points FROM labs l JOIN organizations o ON o.id = l.organization_id WHERE l.id = ?"
  ).get(labId) as any;
  if (!row) return { points: null, organization: null };
  return { points: storedReminderPoints(row.cert_reminder_points), organization: { id: Number(row.id), name: String(row.name || "") } };
}

const rowsOf = (sqlite: Sqlite, certId: number): ReminderRow[] =>
  sqlite.prepare("SELECT id, reminder_type, scheduled_date, is_sent, skipped_at FROM lab_certificate_reminders WHERE certificate_id = ? ORDER BY id").all(certId) as ReminderRow[];

function applyPlan(sqlite: Sqlite, certId: number, userId: number, plan: ReturnType<typeof planCertificateRows>, now: string) {
  const del = sqlite.prepare("DELETE FROM lab_certificate_reminders WHERE id = ? AND is_sent = 0 AND skipped_at IS NULL");
  const ins = sqlite.prepare("INSERT INTO lab_certificate_reminders (certificate_id, user_id, reminder_type, scheduled_date, is_sent, skipped_at, skip_reason) VALUES (?, ?, ?, ?, 0, ?, ?)");
  for (const r of plan.remove) del.run(r.id);
  for (const r of plan.insert) ins.run(certId, userId, r.type, r.date, r.skipReason ? now : null, r.skipReason);
}

/**
 * Rewrites one certificate's waiting reminders for its expiration date and its lab's schedule (routes.ts scheduleReminders
 * calls this on every create and edit). One transaction, so a failed insert never leaves a certificate with none.
 */
export function rescheduleCertificate(sqlite: Sqlite, certId: number, userId: number, expirationDate: string | null | undefined, opts: { mode?: RescheduleMode; today?: string } = {}) {
  const cert = sqlite.prepare("SELECT id, lab_id FROM lab_certificates WHERE id = ?").get(certId) as any;
  const { points } = labReminderSchedule(sqlite, cert?.lab_id ?? null);
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const now = new Date().toISOString();
  let plan: ReturnType<typeof planCertificateRows> | null = null;
  sqlite.transaction(() => {
    plan = planCertificateRows(rowsOf(sqlite, certId), expirationDate, points, opts.mode ?? "edit", today);
    applyPlan(sqlite, certId, userId, plan, now);
  })();
  return plan!;
}

export interface OrgReschedulePlan {
  organizationId: number; organizationName: string; today: string;
  before: ReminderPointKey[] | null; after: ReminderPointKey[] | null;
  labs: number; certificates: number; certificatesWithDate: number;
  rowsRemoved: number; rowsInserted: number; rowsInsertedSkipped: number; total: number;
  nextBefore: Record<string, number>; nextAfter: Record<string, number>;
  dueNowBefore: number; dueNowAfter: number;
  /** Certificates whose next notice after would repeat a notice already sent on that date (must be 0). */
  repeats: number;
  /** Certificates with more than one notice due at the next run (the sender sends only the newest; must not grow). */
  multiDueBefore: number; multiDueAfter: number;
  byLab: { labId: number; certificates: number; rowsChanged: number }[];
}

/** Every active certificate in the organization's labs under a new schedule, worked out without writing. */
export function planOrganizationReschedule(sqlite: Sqlite, orgId: number, points: ReminderPointKey[] | null, today: string) {
  const org = sqlite.prepare("SELECT id, name, cert_reminder_points FROM organizations WHERE id = ?").get(orgId) as any;
  if (!org) return null;
  const certs = sqlite.prepare(
    `SELECT c.id, c.user_id, c.lab_id, c.expiration_date FROM lab_certificates c JOIN labs l ON l.id = c.lab_id
      WHERE l.organization_id = ? AND c.is_active = 1 ORDER BY c.lab_id, c.id`
  ).all(orgId) as any[];
  const labCount = (sqlite.prepare("SELECT COUNT(*) AS n FROM labs WHERE organization_id = ?").get(orgId) as any).n;
  const out: OrgReschedulePlan = {
    organizationId: orgId, organizationName: String(org.name || ""), today,
    before: storedReminderPoints(org.cert_reminder_points), after: points,
    labs: Number(labCount), certificates: certs.length, certificatesWithDate: 0,
    rowsRemoved: 0, rowsInserted: 0, rowsInsertedSkipped: 0, total: 0,
    nextBefore: {}, nextAfter: {}, dueNowBefore: 0, dueNowAfter: 0, repeats: 0, multiDueBefore: 0, multiDueAfter: 0, byLab: [],
  };
  const perCert: { cert: any; plan: ReturnType<typeof planCertificateRows> }[] = [];
  const byLab = new Map<number, { certificates: number; rowsChanged: number }>();
  const tally = (m: Record<string, number>, n: ReturnType<typeof nextNotice>) => { const k = n ? n.stage : "none"; m[k] = (m[k] ?? 0) + 1; };
  const dueCount = (rows: ReminderRow[]) => rows.filter((r) => Number(r.is_sent) !== 1 && r.skipped_at == null && String(r.scheduled_date).slice(0, 10) <= today).length;
  for (const c of certs) {
    if (c.expiration_date) out.certificatesWithDate++;
    const existing = rowsOf(sqlite, c.id);
    const plan = planCertificateRows(existing, c.expiration_date, points, "scheduleChange", today);
    const removed = new Set(plan.remove.map((r) => r.id));
    const after: ReminderRow[] = [
      ...existing.filter((r) => !removed.has(r.id)),
      ...plan.insert.map((r) => ({ reminder_type: r.type, scheduled_date: r.date, is_sent: 0, skipped_at: r.skipReason ? "now" : null })),
    ];
    const nb = nextNotice(existing, today), na = nextNotice(after, today);
    tally(out.nextBefore, nb); tally(out.nextAfter, na);
    if (nb?.dueNow) out.dueNowBefore++;
    if (na?.dueNow) out.dueNowAfter++;
    if (dueCount(existing) > 1) out.multiDueBefore++;
    if (dueCount(after) > 1) out.multiDueAfter++;
    if (na && existing.some((r) => Number(r.is_sent) === 1 && key(r.reminder_type, r.scheduled_date) === key(na.stage, na.date))) out.repeats++;
    out.rowsRemoved += plan.remove.length;
    out.rowsInserted += plan.insert.length;
    out.rowsInsertedSkipped += plan.insert.filter((r) => r.skipReason).length;
    const b = byLab.get(c.lab_id) ?? { certificates: 0, rowsChanged: 0 };
    b.certificates++; b.rowsChanged += plan.remove.length + plan.insert.length;
    byLab.set(c.lab_id, b);
    perCert.push({ cert: c, plan });
  }
  out.total = out.rowsRemoved + out.rowsInserted;
  out.byLab = [...byLab.entries()].map(([labId, v]) => ({ labId: Number(labId), ...v }));
  return { summary: out, perCert };
}

/** Saves the organization's schedule and moves its certificates' waiting reminders to it, in one transaction, with one audit row. */
export function setOrganizationSchedule(sqlite: Sqlite, orgId: number, points: ReminderPointKey[] | null, actor: { userId: number; ip?: string | null }, today: string) {
  let summary: OrgReschedulePlan | null = null;
  const now = new Date().toISOString();
  sqlite.transaction(() => {
    const planned = planOrganizationReschedule(sqlite, orgId, points, today);
    if (!planned) return;
    summary = planned.summary;
    sqlite.prepare("UPDATE organizations SET cert_reminder_points = ?, updated_at = ? WHERE id = ?").run(points == null ? null : JSON.stringify(points), now, orgId);
    for (const { cert, plan } of planned.perCert) applyPlan(sqlite, cert.id, cert.user_id, plan, now);
  })();
  if (!summary) return null;
  const s = summary as OrgReschedulePlan;
  const billing = (sqlite.prepare("SELECT billing_owner_user_id FROM organizations WHERE id = ?").get(orgId) as any)?.billing_owner_user_id ?? null;
  logAudit({
    userId: actor.userId, ownerUserId: billing ?? actor.userId, module: "veritalab", action: "update",
    entityType: "certificate_reminder_schedule", entityId: orgId,
    entityLabel: `${s.organizationName}: ${scheduleSummary(s.before)} -> ${scheduleSummary(s.after)}`,
    before: { points: s.before, effective: effectivePoints(s.before) },
    after: {
      points: s.after, effective: effectivePoints(s.after), certificates: s.certificates, rows_removed: s.rowsRemoved,
      rows_inserted: s.rowsInserted, rows_inserted_skipped: s.rowsInsertedSkipped, next_before: s.nextBefore, next_after: s.nextAfter,
    },
    ipAddress: actor.ip ?? undefined,
  });
  return s;
}

/** Who may change an organization's schedule: its active owners and admins (not Veritas support) and its billing owner. */
export function managesOrganization(sqlite: Sqlite, userId: number, orgId: number): boolean {
  if (!userId || !orgId || isVlsSupportUser(sqlite, userId)) return false;
  const row = sqlite.prepare(
    `SELECT 1 FROM organizations o WHERE o.id = ? AND (? IN (${ORG_MANAGERS_OF("o.id")}) OR o.billing_owner_user_id = ?)`
  ).get(orgId, userId, userId);
  return !!row;
}

export function managedOrganizations(sqlite: Sqlite, userId: number): { id: number; name: string; cert_reminder_points: string | null }[] {
  if (!userId || isVlsSupportUser(sqlite, userId)) return [];
  return sqlite.prepare(
    `SELECT o.id, o.name, o.cert_reminder_points FROM organizations o
      WHERE ? IN (${ORG_MANAGERS_OF("o.id")}) OR o.billing_owner_user_id = ?
      ORDER BY o.name COLLATE NOCASE, o.id`
  ).all(userId, userId) as any[];
}

function scheduleView(sqlite: Sqlite, org: { id: number; name: string; cert_reminder_points: string | null }) {
  const points = storedReminderPoints(org.cert_reminder_points);
  const labs = (sqlite.prepare("SELECT COUNT(*) AS n FROM labs WHERE organization_id = ? AND COALESCE(is_practice, 0) = 0").get(org.id) as any).n;
  return { id: Number(org.id), name: String(org.name || ""), points, isDefault: points == null, effective: effectivePoints(points), summary: scheduleSummary(points), labs: Number(labs) };
}

const OPTIONS = REMINDER_POINTS.map((p) => ({ key: p.key, label: p.short }));

export function registerCertificateReminderScheduleRoutes(app: any, deps: { sqlite: () => Sqlite; authMiddleware: any; labScopeMiddleware: any; adminSecret: () => string | undefined }) {
  const { authMiddleware, labScopeMiddleware } = deps;
  const today = () => new Date().toISOString().slice(0, 10);
  const adminOk = (req: any) => { const s = deps.adminSecret(); const got = req.headers["x-admin-secret"]; return !!s && typeof got === "string" && got === s; };

  // The organizations this person manages, each with its schedule (the Account settings card). Nobody else gets a list.
  app.get("/api/organizations/certificate-reminder-schedules", authMiddleware, (req: any, res: any) => {
    const sqlite = deps.sqlite();
    const orgs = req.isDemo ? [] : managedOrganizations(sqlite, Number(req.userId));
    res.setHeader("Cache-Control", "no-store");
    res.json({ organizations: orgs.map((o) => scheduleView(sqlite, o)), options: OPTIONS });
  });

  // One organization's schedule: its managers, and Veritas support (read only).
  app.get("/api/organizations/:orgId/certificate-reminder-schedule", authMiddleware, (req: any, res: any) => {
    const sqlite = deps.sqlite();
    const orgId = Number(req.params.orgId);
    const uid = Number(req.userId);
    if (!managesOrganization(sqlite, uid, orgId) && !isVlsSupportUser(sqlite, uid)) return res.status(403).json({ error: "Only an organization's owners and admins can see its reminder schedule.", code: "ORG_ADMIN_ONLY" });
    const org = sqlite.prepare("SELECT id, name, cert_reminder_points FROM organizations WHERE id = ?").get(orgId) as any;
    if (!org) return res.status(404).json({ error: "Organization not found." });
    res.json({ ...scheduleView(sqlite, org), options: OPTIONS, canChange: managesOrganization(sqlite, uid, orgId) });
  });

  app.put("/api/organizations/:orgId/certificate-reminder-schedule", authMiddleware, (req: any, res: any) => {
    const sqlite = deps.sqlite();
    if (req.isDemo) return res.status(403).json({ error: "This action is disabled in the live demo.", code: "DEMO_RESTRICTED" });
    const orgId = Number(req.params.orgId);
    const uid = Number(req.userId);
    if (isVlsSupportUser(sqlite, uid)) return res.status(403).json({ error: "Veritas support can see an organization's reminder schedule but not change it.", code: "VLS_SUPPORT_READ_ONLY" });
    if (!managesOrganization(sqlite, uid, orgId)) return res.status(403).json({ error: "Only an organization's owners and admins can change its reminder schedule.", code: "ORG_ADMIN_ONLY" });
    const clean = cleanReminderPoints(req.body?.points);
    if (!clean.ok) return res.status(400).json({ error: clean.error, code: "POINTS_INVALID" });
    const s = setOrganizationSchedule(sqlite, orgId, clean.points, { userId: uid, ip: req.ip }, today());
    if (!s) return res.status(404).json({ error: "Organization not found." });
    const org = sqlite.prepare("SELECT id, name, cert_reminder_points FROM organizations WHERE id = ?").get(orgId) as any;
    res.json({ ...scheduleView(sqlite, org), moved: { certificates: s.certificates, rowsRemoved: s.rowsRemoved, rowsInserted: s.rowsInserted, rowsInsertedSkipped: s.rowsInsertedSkipped } });
  });

  // Which schedule a lab's certificates follow (the VeritaLab screen says so). Any member of the lab.
  app.get("/api/labs/:labId/veritalab/reminder-schedule", authMiddleware, labScopeMiddleware, (req: any, res: any) => {
    const sqlite = deps.sqlite();
    const s = labReminderSchedule(sqlite, Number(req.scope?.labId ?? req.params.labId));
    res.json({
      source: s.points == null ? "default" : "organization", organizationName: s.points == null ? null : s.organization?.name ?? null,
      points: effectivePoints(s.points), summary: scheduleSummary(s.points),
    });
  });

  // Admin (header x-admin-secret only). A dry run unless dryRun is false with expectedTotal = the dry run's total
  // (rows removed + rows inserted); counts and lab ids only, no names or certificate numbers.
  app.post("/api/admin/veritalab/organizations/:orgId/reminder-schedule", (req: any, res: any) => {
    if (!adminOk(req)) return res.status(403).json({ error: "Forbidden" });
    const sqlite = deps.sqlite();
    const orgId = Number(req.params.orgId);
    const clean = cleanReminderPoints(req.body?.points);
    if (!clean.ok) return res.status(400).json({ error: clean.error, code: "POINTS_INVALID" });
    const planned = planOrganizationReschedule(sqlite, orgId, clean.points, today());
    if (!planned) return res.status(404).json({ error: "Organization not found." });
    if (req.body?.dryRun !== false) return res.json({ dryRun: true, ...planned.summary });
    if (Number(req.body?.expectedTotal) !== planned.summary.total) return res.status(409).json({ error: "The count changed since the dry run; run it again.", code: "COUNT_CHANGED", total: planned.summary.total });
    const s = setOrganizationSchedule(sqlite, orgId, clean.points, { userId: 0, ip: req.ip }, today());
    res.json({ dryRun: false, ...s });
  });

  // Admin read (header x-admin-secret only): an organization's schedule and, per certificate, whether its waiting rows are
  // exactly what the schedule wants and none repeats a notice already sent. Counts and lab ids only.
  app.get("/api/admin/veritalab/organizations/:orgId/reminder-schedule-check", (req: any, res: any) => {
    if (!adminOk(req)) return res.status(403).json({ error: "Forbidden" });
    const sqlite = deps.sqlite();
    const orgId = Number(req.params.orgId);
    const org = sqlite.prepare("SELECT id, name, cert_reminder_points FROM organizations WHERE id = ?").get(orgId) as any;
    if (!org) return res.status(404).json({ error: "Organization not found." });
    const points = storedReminderPoints(org.cert_reminder_points);
    const planned = planOrganizationReschedule(sqlite, orgId, points, today())!;
    const next: Record<string, number> = {};
    let pendingNotOnSchedule = 0, pendingRepeatingSent = 0;
    const allowed = new Set<string>([...effectivePoints(points), "expired"]);
    for (const { cert } of planned.perCert) {
      const rows = rowsOf(sqlite, cert.id);
      const sent = new Set(rows.filter((r) => Number(r.is_sent) === 1).map((r) => key(r.reminder_type, r.scheduled_date)));
      for (const r of rows) {
        if (Number(r.is_sent) === 1 || r.skipped_at != null) continue;
        if (!allowed.has(r.reminder_type)) pendingNotOnSchedule++;
        if (sent.has(key(r.reminder_type, r.scheduled_date))) pendingRepeatingSent++;
      }
      const n = nextNotice(rows, today());
      next[n ? n.stage : "none"] = (next[n ? n.stage : "none"] ?? 0) + 1;
    }
    res.json({
      organizationId: orgId, points: effectivePoints(points), isDefault: points == null, summary: scheduleSummary(points),
      certificates: planned.summary.certificates, certificatesWithDate: planned.summary.certificatesWithDate,
      rowsARescheduleWouldChange: planned.summary.total, nextNotice: next, pendingNotOnSchedule, pendingRepeatingSent,
      multiDueNow: planned.summary.multiDueBefore,
    });
  });
}
