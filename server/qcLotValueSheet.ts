// server/qcLotValueSheet.ts
//
// VeritaQC: which manufacturer value sheet a control lot's numbers came from, and the lab's own correction of them (QCVS, owner
// decision 2026-12-02, option 1; the words are shared/qcValueSheet.ts).
//
// Why: a client's control lots carried a superseded value sheet. The maker revised the assigned values for the same lot (a March 12
// sheet, then a June 24 revision with wider ranges); the lab's insert was the June one and the lot held the March numbers. While a lot
// has fewer than its establish_n runs and the lab's establishing_rules is 'range', the manufacturer's range decides pass or fail, so
// runs were flagged falsely. Nothing on the lot said which sheet the numbers came from, and only POST /api/admin/qc/set-lot-mfr-values
// could change them, so the lab had to email us.
//
//   qc_control_lots.mfr_value_source   the value sheet as printed on the insert. Required on a new lot and a changeover (400
//                                      VALUE_SHEET_REQUIRED); the admin seed and import may leave it empty. Empty reads "not recorded".
//   GET  /api/labs/:labId/qc/control-lots/:id/manufacturer-values   the lot's values and the lab's other active lots with the same lot
//                                      number and level (another analyzer running the same control), for the correction screen.
//   POST /api/labs/:labId/qc/control-lots/:id/manufacturer-values   the lab corrects them in place: mean, SD, SD interval, range, the
//                                      value sheet (required) and a reason (required, 500 characters), VeritaQC edit in the lot's own
//                                      lab; a retired lot can't be corrected (409); Veritas support is refused (server/vlsSupport.ts).
//                                      apply_to_lot_ids puts the same values on other lots from that list in the same step. One audit
//                                      row per lot (entity qc_control_lot.manufacturer_values) with before, after and the reason.
//
// What a correction changes: runs entered after it are judged on the new values (the rules read the lot as it is when a run is
// judged). Stored runs, their flags and verdicts never change; a re-score stays the Veritas admin step with a before-and-after first.
// The monthly review PDF prints the value sheet and each correction made in its month (lotValueCorrections).

import type { Express } from "express";
import { db } from "./db";
import { logAudit } from "./audit";
import { labToday } from "./dateLocal";
import { editRefusedInRecordLab } from "./labAccessGuard";
import { detectPhi } from "../shared/phiPatterns";
import {
  CORRECTION_EFFECT, CORRECTION_REASON_MAX, VALUE_SHEET_MAX, cleanValueSheet, correctionChanges, type MfrValues,
} from "../shared/qcValueSheet";
import type { MonthlyValueCorrection } from "./pdfQCMonthly";

type Sqlite = any;

/** The audit row's entity type for a correction; the monthly review PDF reads these rows back. */
export const CORRECTION_ENTITY = "qc_control_lot.manufacturer_values";

const LOT_COLS = "id, lab_id, analyte, level, lot_number, manufacturer, status, mfr_mean, mfr_sd, mfr_sd_interval, mfr_range_low, mfr_range_high, mfr_value_source";

type Refusal = { ok: false; status: number; body: { error: string; code: string; [k: string]: unknown } };

/** The value sheet typed for a new lot or a changeover: required, at most VALUE_SHEET_MAX characters, never patient information. */
export function valueSheetForNewLot(v: unknown): { ok: true; value: string } | Refusal {
  const s = cleanValueSheet(v);
  if (!s) return { ok: false, status: 400, body: { error: "Enter the value sheet: the revision or date printed on the insert.", code: "VALUE_SHEET_REQUIRED" } };
  if (s.length > VALUE_SHEET_MAX) return { ok: false, status: 400, body: { error: `The value sheet is too long (${VALUE_SHEET_MAX} characters at most).`, code: "VALUE_SHEET_TOO_LONG" } };
  const phi = detectPhi(s);
  if (phi.length) return { ok: false, status: 400, body: { error: "That looks like patient information. Enter the value sheet without it.", code: "PHI_REFUSED", matched: phi } };
  return { ok: true, value: s };
}

/** The lab's other active lots with exactly this lot number and level: another analyzer running the same control. */
export function otherLotsSameControl(sqlite: Sqlite, labId: number, lot: { id: number; lot_number: string; level: string }) {
  return sqlite.prepare(
    `SELECT id, analyte, level, lot_number, status, mfr_mean, mfr_sd, mfr_sd_interval, mfr_range_low, mfr_range_high, mfr_value_source
       FROM qc_control_lots WHERE lab_id = ? AND lot_number = ? AND level = ? AND status = 'active' AND id <> ? ORDER BY analyte COLLATE NOCASE, id`
  ).all(labId, lot.lot_number, lot.level, lot.id) as any[];
}

const valuesOf = (r: any): MfrValues => ({
  mfr_mean: r?.mfr_mean ?? null, mfr_sd: r?.mfr_sd ?? null, mfr_sd_interval: r?.mfr_sd_interval ?? null,
  mfr_range_low: r?.mfr_range_low ?? null, mfr_range_high: r?.mfr_range_high ?? null, mfr_value_source: r?.mfr_value_source ?? null,
});

/** The corrections of one lot's manufacturer values made on the lab's days from..to (inclusive), oldest first, for the monthly PDF. */
export function lotValueCorrections(sqlite: Sqlite, lotId: number, fromDay: string, toDay: string): MonthlyValueCorrection[] {
  const rows = sqlite.prepare(
    `SELECT a.before_json, a.after_json, a.user_id, u.name, u.email FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.entity_type = ? AND a.entity_id = ? ORDER BY a.id`
  ).all(CORRECTION_ENTITY, String(lotId)) as any[];
  const out: MonthlyValueCorrection[] = [];
  for (const r of rows) {
    let before: any = {}, after: any = {};
    try { before = JSON.parse(r.before_json || "{}"); after = JSON.parse(r.after_json || "{}"); } catch { continue; }
    const day = String(after.lab_day || "");
    if (!day || day < fromDay || day > toDay) continue;
    out.push({
      day, by: (r.name && String(r.name).trim()) || r.email || `user ${r.user_id}`,
      reason: String(after.reason || ""), changes: correctionChanges(valuesOf(before), valuesOf(after)),
    });
  }
  return out;
}

const numberOrNull = (v: unknown): number | null | "bad" => {
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : "bad";
};

export function registerQcLotValueSheetRoutes(app: Express, deps: {
  authMiddleware: any; labScopeMiddleware: any; requireWriteAccess: any; requireModuleEdit: (mod: string) => any;
  hasModuleEditAccess: (labId: number, userId: number, mod: string) => boolean;
}) {
  const { authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit, hasModuleEditAccess } = deps;
  const sqlite = (): Sqlite => (db as any).$client;
  const lotIn = (labId: number, id: number) => sqlite().prepare(`SELECT ${LOT_COLS} FROM qc_control_lots WHERE id = ? AND lab_id = ?`).get(id, labId) as any;
  const shape = (l: any) => ({ id: l.id, analyte: l.analyte, level: l.level, lot_number: l.lot_number, status: l.status, ...valuesOf(l) });

  // What the correction screen opens with: the lot's values and the other lots running the same control. No names.
  app.get("/api/labs/:labId/qc/control-lots/:id/manufacturer-values", authMiddleware, labScopeMiddleware, (req: any, res) => {
    const lot = lotIn(req.scope.labId, Number(req.params.id));
    if (!lot) return res.status(404).json({ error: "Control lot not found in this lab" });
    res.json({
      lot: shape(lot),
      other_lots: otherLotsSameControl(sqlite(), req.scope.labId, lot).map(shape),
      can_correct: !req.scope.viaVlsSupport && lot.status !== "retired" && hasModuleEditAccess(req.scope.labId, req.userId, "veritaqc"),
      effect: CORRECTION_EFFECT,
    });
  });

  // Body { mfr_mean, mfr_sd, mfr_sd_interval?, mfr_range_low?, mfr_range_high?, mfr_value_source, reason, apply_to_lot_ids? }.
  // The values are the full set from the sheet: a blank range means the sheet gives none. An SD interval left out keeps each lot's own.
  app.post("/api/labs/:labId/qc/control-lots/:id/manufacturer-values", authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit("veritaqc"), (req: any, res) => {
    const labId = req.scope.labId, b = req.body || {};
    const lot = lotIn(labId, Number(req.params.id));
    if (!lot) return res.status(404).json({ error: "Control lot not found in this lab" });
    // A change by id is decided in the record's own laboratory (BUG-196).
    if (editRefusedInRecordLab(sqlite(), req, lot.lab_id)) return res.status(404).json({ error: "Control lot not found in this lab" });
    if (lot.status === "retired") return res.status(409).json({ error: "This lot is retired. A retired lot's values stay as they were.", code: "LOT_RETIRED" });

    const reason = String(b.reason ?? "").trim();
    if (!reason) return res.status(400).json({ error: "Give the reason for the correction.", code: "REASON_REQUIRED" });
    if (reason.length > CORRECTION_REASON_MAX) return res.status(400).json({ error: `The reason is too long (${CORRECTION_REASON_MAX} characters at most).`, code: "REASON_TOO_LONG" });
    const sheet = valueSheetForNewLot(b.mfr_value_source);
    if (!sheet.ok) return res.status(sheet.status).json(sheet.body);
    const phi = detectPhi(reason);
    if (phi.length) return res.status(400).json({ error: "That reason looks like patient information. Give it without that.", code: "PHI_REFUSED", matched: phi });

    const mean = numberOrNull(b.mfr_mean), sd = numberOrNull(b.mfr_sd), low = numberOrNull(b.mfr_range_low), high = numberOrNull(b.mfr_range_high);
    if (mean === null || mean === "bad") return res.status(400).json({ error: "The manufacturer mean must be a number.", code: "BAD_VALUE" });
    if (sd === null || sd === "bad" || sd <= 0) return res.status(400).json({ error: "The manufacturer SD must be a number above 0.", code: "BAD_VALUE" });
    if (low === "bad" || high === "bad") return res.status(400).json({ error: "The range must be numbers, or left blank.", code: "BAD_VALUE" });
    if (low !== null && high !== null && low > high) return res.status(400).json({ error: "The range's low is above its high.", code: "BAD_RANGE" });
    const interval = b.mfr_sd_interval === undefined || b.mfr_sd_interval === null || b.mfr_sd_interval === "" ? null : Number(b.mfr_sd_interval);
    if (interval !== null && interval !== 2 && interval !== 3) return res.status(400).json({ error: "The SD interval is 2 or 3.", code: "BAD_VALUE" });

    // Other lots get the same values only from the list the screen showed: same lab, lot number and level, active.
    const others = otherLotsSameControl(sqlite(), labId, lot);
    const wanted = Array.isArray(b.apply_to_lot_ids) ? Array.from(new Set((b.apply_to_lot_ids as unknown[]).map(Number))) : [];
    const notSame = wanted.filter((id) => !others.some((o) => o.id === id));
    if (notSame.length) {
      return res.status(409).json({ error: "Only the lab's other active lots with the same lot number and level can take these values.", code: "NOT_SAME_CONTROL", lot_ids: notSame });
    }
    const next = (l: any): MfrValues => ({
      mfr_mean: mean, mfr_sd: sd, mfr_sd_interval: interval ?? l.mfr_sd_interval, mfr_range_low: low, mfr_range_high: high, mfr_value_source: sheet.value,
    });
    if (!correctionChanges(valuesOf(lot), next(lot)).length) {
      return res.status(400).json({ error: "These are the values on file. Nothing to correct.", code: "NO_CHANGE" });
    }

    const now = new Date().toISOString(), day = labToday();
    const targets = [lot, ...wanted.map((id) => others.find((o) => o.id === id))];
    try {
      sqlite().transaction(() => {
        for (const t of targets) {
          const before = valuesOf(lotIn(labId, t.id));
          const v = next(t);
          sqlite().prepare(
            "UPDATE qc_control_lots SET mfr_mean = ?, mfr_sd = ?, mfr_sd_interval = ?, mfr_range_low = ?, mfr_range_high = ?, mfr_value_source = ?, updated_at = ? WHERE id = ? AND lab_id = ?"
          ).run(v.mfr_mean, v.mfr_sd, v.mfr_sd_interval, v.mfr_range_low, v.mfr_range_high, v.mfr_value_source, now, t.id, labId);
          const auditId = logAudit({
            userId: req.userId, ownerUserId: req.scope.lab?.owner_user_id ?? req.userId, module: "veritaqc", action: "update",
            entityType: CORRECTION_ENTITY, entityId: t.id, entityLabel: `${t.analyte} ${t.level} lot ${t.lot_number}: manufacturer values corrected`,
            before: { ...before, lab_id: labId },
            after: { ...valuesOf(lotIn(labId, t.id)), reason, lab_day: day, applied_with_lot_id: t.id === lot.id ? null : lot.id, lab_id: labId },
            ipAddress: req.ip,
          });
          // The audit row is the correction's record (the monthly PDF reads it), so a correction without one isn't kept.
          if (!(auditId > 0)) throw new Error("audit row not written");
        }
      })();
    } catch (err: any) {
      console.error("[qc/manufacturer-values] failed:", err.message);
      return res.status(500).json({ error: "The correction wasn't saved. Try again." });
    }
    res.json({
      ok: true,
      lot: shape(lotIn(labId, lot.id)),
      applied: targets.slice(1).map((t) => shape(lotIn(labId, t.id))),
      other_lots: otherLotsSameControl(sqlite(), labId, lot).map(shape),
      effect: CORRECTION_EFFECT,
    });
  });
}
