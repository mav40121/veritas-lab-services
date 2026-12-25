// The CMS 209 layout an organization's labs print (shared/cms209Layout.ts; Michael 2026-12-24, "match their 209 to the
// email layout", for Lifepoint Health). organizations.cms209_layout holds it; NULL is the default (per_person), so a lab with
// no organization, or in an organization that chose nothing, prints exactly what every lab printed before.
//
// cms209LayoutForLab is the one reader: both CMS 209 PDF routes call it with the lab's id. The readiness routes list gaps,
// not lines, so the layout doesn't change them; the public demo's fictional lab has no organization and keeps the default.
// There is no customer-facing switch: Veritas sets it through the admin route below (header x-admin-secret only), a dry
// run unless dryRun is false, audited as user 0.
import { logAudit } from "./audit";
import { cleanCms209Layout, storedCms209Layout, type Cms209Layout } from "@shared/cms209Layout";

type Sqlite = any;

/** The layout a lab's CMS 209 prints: its organization's, or the default. */
export function cms209LayoutForLab(sqlite: Sqlite, labId: number | null | undefined): Cms209Layout {
  if (!labId) return storedCms209Layout(null);
  const row = sqlite.prepare(
    "SELECT o.cms209_layout FROM labs l JOIN organizations o ON o.id = l.organization_id WHERE l.id = ?"
  ).get(labId) as any;
  return storedCms209Layout(row?.cms209_layout ?? null);
}

function orgView(sqlite: Sqlite, orgId: number) {
  const org = sqlite.prepare("SELECT id, name, cms209_layout, billing_owner_user_id FROM organizations WHERE id = ?").get(orgId) as any;
  if (!org) return null;
  const labs = (sqlite.prepare("SELECT COUNT(*) AS n FROM labs WHERE organization_id = ?").get(orgId) as any).n as number;
  return { org, labs };
}

export function registerCms209LayoutRoutes(app: any, deps: { sqlite: () => Sqlite; adminSecret: () => string | undefined }) {
  const adminOk = (req: any) => { const s = deps.adminSecret(); const got = req.headers["x-admin-secret"]; return !!s && typeof got === "string" && got === s; };

  // Read (header x-admin-secret only): an organization's stored layout, the layout its labs print, and its lab count.
  app.get("/api/admin/organizations/:orgId/cms209-layout", (req: any, res: any) => {
    if (!adminOk(req)) return res.status(403).json({ error: "Forbidden" });
    const v = orgView(deps.sqlite(), Number(req.params.orgId));
    if (!v) return res.status(404).json({ error: "Organization not found." });
    res.json({ organizationId: v.org.id, name: v.org.name, stored: v.org.cms209_layout ?? null, layout: storedCms209Layout(v.org.cms209_layout), labs: v.labs });
  });

  // Set (header x-admin-secret only): body { layout: "per_position" | "per_person" | null, dryRun? }. A dry run unless
  // dryRun is false with expectedLabs = the dry run's lab count (409 COUNT_CHANGED otherwise). One audit row, user 0.
  app.post("/api/admin/organizations/:orgId/cms209-layout", (req: any, res: any) => {
    if (!adminOk(req)) return res.status(403).json({ error: "Forbidden" });
    const sqlite = deps.sqlite();
    const orgId = Number(req.params.orgId);
    const clean = cleanCms209Layout(req.body?.layout === undefined ? Symbol("missing") : req.body.layout);
    if (!clean.ok) return res.status(400).json({ error: clean.error, code: "LAYOUT_INVALID" });
    const v = orgView(sqlite, orgId);
    if (!v) return res.status(404).json({ error: "Organization not found." });
    // per_person is the default, so it is stored as NULL: the organization then reads exactly as one that chose nothing.
    const store = clean.layout === "per_position" ? "per_position" : null;
    const before = { stored: v.org.cms209_layout ?? null, layout: storedCms209Layout(v.org.cms209_layout) };
    const after = { stored: store, layout: storedCms209Layout(store) };
    const summary = { organizationId: v.org.id, name: v.org.name, labs: v.labs, before, after, changes: before.stored !== after.stored };
    if (req.body?.dryRun !== false) return res.json({ dryRun: true, ...summary });
    if (Number(req.body?.expectedLabs) !== v.labs) return res.status(409).json({ error: "The lab count changed since the dry run; run it again.", code: "COUNT_CHANGED", labs: v.labs });
    sqlite.prepare("UPDATE organizations SET cms209_layout = ?, updated_at = ? WHERE id = ?").run(store, new Date().toISOString(), orgId);
    logAudit({
      userId: 0, ownerUserId: v.org.billing_owner_user_id ?? 0, module: "veritastaff", action: "update",
      entityType: "cms209_layout", entityId: orgId, entityLabel: `${v.org.name}: ${before.layout} -> ${after.layout}`,
      before, after: { ...after, labs: v.labs }, ipAddress: req.ip ?? undefined,
    });
    const read = sqlite.prepare("SELECT cms209_layout FROM organizations WHERE id = ?").get(orgId) as any;
    res.json({ dryRun: false, ...summary, readBack: { stored: read?.cms209_layout ?? null, layout: storedCms209Layout(read?.cms209_layout) } });
  });
}
