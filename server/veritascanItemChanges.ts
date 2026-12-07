// server/veritascanItemChanges.ts
//
// What a laboratory sees when we change a built-in VeritaScan® item (B32, owner direction 2026-12-07). The changes ship with
// the build (shared/veritaScanItemChanges.ts). A lab sees every change dated on or after the day the lab was created (its own
// calendar day), so a new lab starts with nothing to review; each changed item carries an "Updated" mark on the lab's scans
// until someone with VeritaScan edit marks the change reviewed. A mark is kept per lab and change, with who and when
// (veritascan_item_change_reviews), and written to the audit trail. Nothing here reads or writes a scan or an answer.
//
//   GET  /api/labs/:labId/veritascan/item-changes          anyone who reads the lab's VeritaScan; a limited Staff login sees
//                                                          who marked a change only when it was themself
//   POST /api/labs/:labId/veritascan/item-changes/review   VeritaScan edit, never Veritas support; body { change_ids }
// tests/integration/veritascan-item-changes.test.ts pins it.
import type { Express } from "express";
import { SCAN_ITEMS } from "../client/src/lib/veritaScanData";
import { scanItemChangesFor, wordingChange, type ScanItemChange } from "../shared/veritaScanItemChanges";
import { logAudit } from "./audit";
import { staffOwnScope } from "./competencySelfEntry";
import { labLocalDate, labTimeZoneById } from "./dateLocal";
import { exportAllPlanBypass } from "./exportAllContext";

interface Deps {
  sqlite: () => any;
  authMiddleware: any;
  labScopeMiddleware: any;
  requireWriteAccess: any;
  requireModuleEdit: (module: string) => any;
  hasModuleEditAccess: (labId: number, userId: number, module: string) => boolean;
  hasScanAccess: (user: any, lab?: any) => boolean;
}

/** A stored moment (ISO with a Z, or SQLite's "YYYY-MM-DD HH:MM:SS", which is UTC) as a calendar day in the zone given. */
export function dayOfStored(stamp: string | null | undefined, tz: string): string {
  const s = String(stamp ?? "").trim();
  if (!s || /^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return labLocalDate(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s) ? `${s.replace(" ", "T")}Z` : s, false, tz);
}

/** The day a lab's reviews start from: the day it was created, in the lab's own zone. */
export function labChangeBaseline(sqlite: any, labId: number): string {
  const lab = sqlite.prepare("SELECT created_at FROM labs WHERE id = ?").get(labId) as any;
  return dayOfStored(lab?.created_at, labTimeZoneById(sqlite, labId));
}

const itemById = new Map((SCAN_ITEMS as any[]).map((i) => [Number(i.id), i]));

export function registerVeritaScanItemChangeRoutes(app: Express, deps: Deps) {
  const { sqlite, authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit, hasModuleEditAccess, hasScanAccess } = deps;
  const scanPlan = (req: any, res: any) => {
    if (exportAllPlanBypass(req.scope?.lab) || hasScanAccess(req.user, req.scope?.lab)) return true;
    res.status(403).json({ error: "VeritaScan® subscription required" });
    return false;
  };
  const userName = (userId: number): string | null => {
    const u = sqlite().prepare("SELECT name, email FROM users WHERE id = ?").get(userId) as any;
    return u ? (u.name || u.email || null) : null;
  };
  const changesFor = (labId: number): ScanItemChange[] => scanItemChangesFor(labChangeBaseline(sqlite(), labId));

  app.get("/api/labs/:labId/veritascan/item-changes", authMiddleware, labScopeMiddleware, (req: any, res: any) => {
    if (!scanPlan(req, res)) return;
    const db = sqlite();
    const labId = Number(req.scope.labId);
    const baseline = labChangeBaseline(db, labId);
    const marks = new Map((db.prepare("SELECT change_id, reviewed_by_user_id, reviewed_by_name, reviewed_at FROM veritascan_item_change_reviews WHERE lab_id = ?").all(labId) as any[])
      .map((r) => [String(r.change_id), r]));
    // A limited Staff login reads its own name on a mark and nobody else's, as on a file attached to an item.
    const limited = !!staffOwnScope(db, req.userId, labId, "veritascan");
    const changes = scanItemChangesFor(baseline)
      .map((c) => {
        const item = itemById.get(c.itemId);
        const m = marks.get(c.id);
        return {
          id: c.id, itemId: c.itemId, date: c.date, summary: c.summary, kind: c.kind ?? "changed",
          question: item?.question ?? c.before?.question ?? null, domain: item?.domain ?? c.before?.domain ?? null,
          wording: wordingChange(c),
          reviewed: m ? { at: m.reviewed_at, by: limited && Number(m.reviewed_by_user_id) !== Number(req.userId) ? null : m.reviewed_by_name ?? null } : null,
        };
      })
      .sort((a, b) => (a.date === b.date ? a.itemId - b.itemId : a.date < b.date ? 1 : -1));
    const open = changes.filter((c) => !c.reviewed);
    res.json({
      baseline,
      canMark: !req.scope.viaVlsSupport && hasModuleEditAccess(labId, req.userId, "veritascan"),
      total: changes.length,
      unreviewed: open.length,
      unreviewedItems: new Set(open.map((c) => c.itemId)).size,
      since: open.length ? open.reduce((d, c) => (c.date < d ? c.date : d), open[0].date) : null,
      changes,
    });
  });

  // Mark one or more changes reviewed. The body names them; "all" is the list the screen shows. Already-marked ones are kept as
  // they were (who and when stay the first person's).
  app.post("/api/labs/:labId/veritascan/item-changes/review", authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit("veritascan"), (req: any, res: any) => {
    if (!scanPlan(req, res)) return;
    if (req.scope.viaVlsSupport) {
      return res.status(403).json({ error: "Veritas support cannot mark an update reviewed. That belongs to the lab's own staff.", code: "VLS_SUPPORT_CANNOT_SIGN" });
    }
    const raw = req.body?.change_ids;
    if (!Array.isArray(raw) || raw.length === 0) return res.status(400).json({ error: "Pick at least one update to mark reviewed.", code: "NO_CHANGES" });
    const db = sqlite();
    const labId = Number(req.scope.labId);
    const visible = new Map(changesFor(labId).map((c) => [c.id, c]));
    const ids = [...new Set((raw as unknown[]).map((v) => String(v)))];
    const unknown = ids.filter((id) => !visible.has(id));
    if (unknown.length) {
      return res.status(400).json({ error: "Some of those updates aren't this lab's to review. Reload the list and try again.", code: "CHANGE_UNKNOWN", change_ids: unknown.slice(0, 20) });
    }
    const had = new Set((db.prepare("SELECT change_id FROM veritascan_item_change_reviews WHERE lab_id = ?").all(labId) as any[]).map((r) => String(r.change_id)));
    const fresh = ids.filter((id) => !had.has(id));
    const now = new Date().toISOString();
    if (fresh.length) {
      const name = userName(req.userId);
      const items = [...new Set(fresh.map((id) => visible.get(id)!.itemId))].sort((a, b) => a - b);
      db.transaction(() => {
        const ins = db.prepare(
          `INSERT INTO veritascan_item_change_reviews (lab_id, change_id, item_id, reviewed_by_user_id, reviewed_by_name, reviewed_at)
           VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(lab_id, change_id) DO NOTHING`);
        for (const id of fresh) ins.run(labId, id, visible.get(id)!.itemId, req.userId, name, now);
        logAudit({
          userId: req.userId, ownerUserId: req.scope?.lab?.owner_user_id ?? req.ownerUserId ?? req.userId, module: "veritascan", action: "update",
          entityType: "scan_item_change_review", entityId: labId,
          entityLabel: `${fresh.length} checklist item update${fresh.length === 1 ? "" : "s"} marked reviewed (item${items.length === 1 ? "" : "s"} ${items.slice(0, 12).join(", ")}${items.length > 12 ? ", ..." : ""})`,
          before: { change_ids: fresh, reviewed: false },
          after: { lab_id: labId, change_ids: fresh, item_ids: items, reviewed: true, reviewed_by: name, reviewed_at: now },
          ipAddress: req.ip,
        });
      })();
    }
    res.json({ ok: true, reviewed: fresh.length, already: ids.length - fresh.length, reviewed_at: now });
  });
}
