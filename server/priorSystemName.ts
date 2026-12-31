// The prior system's name, per organization (Michael 2026-12-30, option chosen verbatim: "adds a Lifepoint organization setting so
// Lifepoint's labs read the proposed wording on every screen and printout. Every other lab keeps "PolicyStat"."; REQ-209).
//
// organizations.hide_prior_system_name: 1 = this organization's labs read "the prior system" wherever a PolicyStat record would
// name PolicyStat (the carried-over notice, month-only dates, "No version (carried over)", prior-system signatures, printouts and
// exports). NULL is today's wording, so a lab with no organization, or in an organization that chose nothing, reads exactly as
// before. Only PolicyStat records change (shared/policyCarriedOver.ts hidesPriorSystemName checks the source); a MediaLab record
// reads the same in every lab. Decided when read: source_system stays "PolicyStat", the version stays stored as major 0, and the
// loaded PDFs are untouched.
//
// priorSystemNameHidden is the one reader. The client never sends the setting: each response that carries a PolicyStat record's
// name marks the record with prior_system_hidden (priorHiddenMark), and version labels and server-made sentences arrive already
// worded. Text the load stored on a PolicyStat record (loaded_by, the load's audit rows) is worded at read by the one rule,
// shared/policyCarriedOver.ts shownPriorText ("PolicyStat export load" reads "prior system export load", "PolicyStat load
// correction" "prior system load correction", the batch "policystat-<lab>-<date>" "prior-system-<lab>-<date>", source_kind
// "policystat" "prior-system", any other "PolicyStat" "the prior system"); the stored text is never changed.
// There is no customer-facing switch: Veritas sets it through the admin route below (header x-admin-secret only), a dry
// run unless dryRun is false, one audit row (user 0) on a real change, answering ids and counts only.
// No module-level import of ./audit (it opens the database): the readers here are imported by small helpers and receipts.
import { hidesPriorSystemName, shownPriorSystem, shownPriorValue } from "../shared/policyCarriedOver";
import { shownVersionLabel, versionLabel, type VersionRow } from "../shared/policyVersion";

type Sqlite = any;

/** True when the lab's organization hides its prior system's name. False for a lab with no organization, or NULL. */
export function priorSystemNameHidden(sqlite: Sqlite, labId: number | null | undefined): boolean {
  if (!labId) return false;
  const row = sqlite.prepare(
    "SELECT o.hide_prior_system_name AS h FROM labs l JOIN organizations o ON o.id = l.organization_id WHERE l.id = ?"
  ).get(labId) as any;
  return Number(row?.h) === 1;
}

/** The version label for a lab: "No version (carried over)" for an unstated version when the lab hides the name. */
export function versionLabelFor(sqlite: Sqlite, labId: number | null | undefined): (v: VersionRow | null | undefined) => string | null {
  const hide = priorSystemNameHidden(sqlite, labId);
  return (v) => versionLabel(v, hide);
}

/**
 * { prior_system_hidden: true } for a PolicyStat record in a lab that hides the name, else nothing, so every other record answers
 * with the keys it always had. The client passes it to the shared wording functions.
 */
export function priorHiddenMark(sourceSystem: string | null | undefined, hide: boolean): { prior_system_hidden?: true } {
  return hidesPriorSystemName(sourceSystem, hide) ? { prior_system_hidden: true } : {};
}

/**
 * The audit rows the load itself wrote on a document (server/veritadcBulkLoad.ts carried_over and carried_corrected,
 * server/veritadcHistoryLoad.ts prior_signatures_carried_over). Their details are Veritas's words about the load (loaded_by,
 * corrected_by, the batch label), so with the name hidden every text in them reads by shownPriorText. Rows a person's action
 * wrote later keep their words as typed. A new load action that stores text belongs here.
 */
export const LOAD_AUDIT_ACTIONS: readonly string[] = ["carried_over", "carried_corrected", "prior_signatures_carried_over"];

/**
 * An audit row's details as a screen shows them (the document's audit trail): with the name hidden, a PolicyStat source_system
 * reads "the prior system" and a stored "No version (PolicyStat import)" reads "No version (carried over)"; on a PolicyStat
 * record (record.sourceSystem, the document's carried-over source), a load row's every text reads by shownPriorText
 * ("Veritas Lab Services (prior system export load)", batch "prior-system-<lab>-<date>"). The row on file is never changed; any other details come back as they are.
 */
export function shownAuditDetails(details: unknown, hide: boolean, record: { sourceSystem?: string | null; action?: string | null } = {}): unknown {
  if (!hide || !details || typeof details !== "object" || Array.isArray(details)) return details;
  const d = details as Record<string, unknown>;
  let out: Record<string, unknown> | null = null;
  for (const [k, v] of Object.entries(d)) {
    let shown = v;
    if (k === "source_system" && typeof v === "string") shown = shownPriorSystem(v, hide);
    else if (typeof v === "string" && /(^|_)version(_label)?$/.test(k)) shown = shownVersionLabel(v, hide);
    if (shown !== v) (out ??= { ...d })[k] = shown;
  }
  const mapped = out ?? details;
  return record.action && LOAD_AUDIT_ACTIONS.includes(record.action) ? shownPriorValue(mapped, record.sourceSystem, hide) : mapped;
}

function orgView(sqlite: Sqlite, orgId: number) {
  const org = sqlite.prepare("SELECT id, hide_prior_system_name, billing_owner_user_id FROM organizations WHERE id = ?").get(orgId) as any;
  if (!org) return null;
  const labIds = (sqlite.prepare("SELECT id FROM labs WHERE organization_id = ? ORDER BY id").all(orgId) as any[]).map((r) => Number(r.id));
  // PolicyStat documents the wording reaches, by lab: carried-over records whose source is PolicyStat.
  const byLab = sqlite.prepare(
    `SELECT c.lab_id AS labId, COUNT(*) AS n FROM policy_carried_records c JOIN labs l ON l.id = c.lab_id
      WHERE l.organization_id = ? AND LOWER(TRIM(c.source_system)) = 'policystat' GROUP BY c.lab_id ORDER BY c.lab_id`
  ).all(orgId) as { labId: number; n: number }[];
  const priorSignatures = Number((sqlite.prepare(
    `SELECT COUNT(*) AS n FROM policy_prior_signatures p JOIN labs l ON l.id = p.lab_id
      WHERE l.organization_id = ? AND LOWER(TRIM(p.source_system)) = 'policystat'`
  ).get(orgId) as any)?.n ?? 0);
  return {
    org,
    labIds,
    policyStatDocuments: byLab.reduce((s, r) => s + Number(r.n), 0),
    policyStatDocumentsByLab: byLab.map((r) => ({ labId: Number(r.labId), documents: Number(r.n) })),
    policyStatPriorSignatures: priorSignatures,
  };
}

const stateOf = (stored: unknown) => ({ stored: stored == null ? null : Number(stored), hidden: Number(stored) === 1 });

export function registerPriorSystemNameRoutes(app: any, deps: { sqlite: () => Sqlite; adminSecret: () => string | undefined }) {
  const adminOk = (req: any) => { const s = deps.adminSecret(); const got = req.headers["x-admin-secret"]; return !!s && typeof got === "string" && got === s; };
  const answer = (v: NonNullable<ReturnType<typeof orgView>>) => ({
    organizationId: Number(v.org.id), labs: v.labIds.length, labIds: v.labIds,
    policyStatDocuments: v.policyStatDocuments, policyStatDocumentsByLab: v.policyStatDocumentsByLab, policyStatPriorSignatures: v.policyStatPriorSignatures,
  });

  // Read (header x-admin-secret only): whether the organization hides the name, and what it reaches. Writes nothing.
  app.get("/api/admin/organizations/:orgId/prior-system-name", (req: any, res: any) => {
    if (!adminOk(req)) return res.status(403).json({ error: "Forbidden" });
    const v = orgView(deps.sqlite(), Number(req.params.orgId));
    if (!v) return res.status(404).json({ error: "Organization not found." });
    res.json({ ...answer(v), ...stateOf(v.org.hide_prior_system_name) });
  });

  // Set (header x-admin-secret only): body { hide: true | false, dryRun?, expectedLabs? }. A dry run unless dryRun is false.
  // hide false stores NULL, so the organization reads exactly as one that chose nothing. expectedLabs, when sent, must be the
  // dry run's lab count (409 COUNT_CHANGED). One audit row (user 0) when the stored value changes, none when it is already so.
  app.post("/api/admin/organizations/:orgId/prior-system-name", async (req: any, res: any) => {
    if (!adminOk(req)) return res.status(403).json({ error: "Forbidden" });
    const sqlite = deps.sqlite();
    const orgId = Number(req.params.orgId);
    const hide = req.body?.hide;
    if (hide !== true && hide !== false) return res.status(400).json({ error: "Send hide: true or false.", code: "HIDE_INVALID" });
    const v = orgView(sqlite, orgId);
    if (!v) return res.status(404).json({ error: "Organization not found." });
    const store = hide ? 1 : null;
    const before = stateOf(v.org.hide_prior_system_name);
    const after = stateOf(store);
    const summary = { ...answer(v), before, after, changes: before.stored !== after.stored };
    if (req.body?.dryRun !== false) return res.json({ dryRun: true, ...summary });
    if (req.body?.expectedLabs !== undefined && Number(req.body.expectedLabs) !== v.labIds.length) {
      return res.status(409).json({ error: "The lab count changed since the dry run; run it again.", code: "COUNT_CHANGED", labs: v.labIds.length });
    }
    let auditId: number | null = null;
    if (summary.changes) {
      const { logAudit } = await import("./audit");
      sqlite.prepare("UPDATE organizations SET hide_prior_system_name = ?, updated_at = ? WHERE id = ?").run(store, new Date().toISOString(), orgId);
      auditId = logAudit({
        userId: 0, ownerUserId: v.org.billing_owner_user_id ?? 0, module: "admin", action: "update",
        entityType: "prior_system_name", entityId: orgId,
        entityLabel: `Organization ${orgId}: prior system name ${before.hidden ? "hidden" : "shown"} -> ${after.hidden ? "hidden" : "shown"}`,
        before, after: { ...after, labs: v.labIds.length, policy_stat_documents: v.policyStatDocuments }, ipAddress: req.ip ?? undefined,
      });
    }
    const read = sqlite.prepare("SELECT hide_prior_system_name FROM organizations WHERE id = ?").get(orgId) as any;
    res.json({ dryRun: false, ...summary, auditId, readBack: stateOf(read?.hide_prior_system_name) });
  });
}
