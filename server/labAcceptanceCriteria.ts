// server/labAcceptanceCriteria.ts
//
// B14a: VeritaCheck acceptance criteria a laboratory sets and locks. The rules and shapes are in shared/labAcceptanceCriteria.ts;
// this file keeps them, answers the routes and guards a study's save. Protocol deviations are server/studyProtocolDeviations.ts.
//
//   lab_acceptance_criteria          one row per analyte the laboratory changed or added (an analyte with no row is its CLIA
//                                    default). Edited only by the lab's owner or an admin; never by Veritas support.
//   lab_acceptance_criteria_history  every change, back to default, removal, lock and unlock: who, when, before and after. The
//                                    Acceptance criteria page lists it; each also writes the VeritaCheck audit row.
//   labs.acceptance_criteria_locked  the lock (owner or admin).
//   studies.criterion_override_*     a study saved under the lock with another value than the laboratory's: the reason, who,
//                                    when and the laboratory value it set aside. Printed on the study's PDF.
//   studies.lab_criterion_analyte    under the lock, the list analyte the study's criterion was checked against.
//
// A study saved before the list, or before the lock, keeps exactly the criterion and verdict it has: the guard below only looks
// at a save, and a save that leaves the stored criterion as it is always passes. Nothing here recomputes a verdict.

import type { Express } from "express";
import { db } from "./db";
import { logAudit } from "./audit";
import { analyteMatch } from "./veritacheckCoverage";
import { staffOwnScope } from "./competencySelfEntry";
import { detectPhi } from "@shared/phiPatterns";
import {
  CLIA_DEFAULT_ROWS, LIMIT_NAME, REASON_MAX, ANALYTE_MAX, analyteKey, fieldsAreEmpty, fieldsSummary, labValueFor, limitKindFor,
  normalizeCriterionInput, sameAsLabValue, studyAssayType, studyValueFor, submittedText, teaIsCliaDefault, effectiveTea, teaText, sameCriterion,
  type LabCriterionFields, type LabValue, type ListRow,
} from "@shared/labAcceptanceCriteria";

type Sqlite = any;
const sqliteOf = (): Sqlite => (db as any).$client;

// ── The list ────────────────────────────────────────────────────────────────────────────────────────────────────────

function rowToFields(r: any): LabCriterionFields {
  const n = (v: any) => (v == null ? null : Number(v));
  return {
    tea: r.tea_value == null ? null : {
      value: Number(r.tea_value), isPercentage: Number(r.tea_is_percentage) !== 0, unit: r.tea_unit ?? null,
      absoluteFloor: n(r.tea_abs_floor), absoluteUnit: r.tea_abs_unit ?? null,
    },
    precision: r.precision_value == null ? null : { kind: r.precision_kind === "sd" ? "sd" : "cv", value: Number(r.precision_value), unit: r.precision_unit ?? null },
    bias: r.bias_value == null ? null : { value: Number(r.bias_value), isPercentage: Number(r.bias_is_percentage) !== 0, unit: r.bias_unit ?? null },
    loqCvPct: n(r.loq_cv_pct),
    agreementPct: n(r.agreement_pct),
    source: r.source ?? null,
  };
}

/** The laboratory's list: every CLIA analyte in the picker's order with what the lab stored for it, then the analytes it added. */
export function labCriteriaRows(sqlite: Sqlite, labId: number): ListRow[] {
  const stored = sqlite.prepare("SELECT * FROM lab_acceptance_criteria WHERE lab_id = ? ORDER BY analyte COLLATE NOCASE").all(labId) as any[];
  const byKey = new Map(stored.map((r) => [String(r.analyte_key), r]));
  const out: ListRow[] = CLIA_DEFAULT_ROWS.map((d) => {
    const r = byKey.get(analyteKey(d.analyte));
    if (r) byKey.delete(analyteKey(d.analyte));
    return { analyte: d.analyte, presetLabel: d.presetLabel, cfr: d.cfr, cliaTea: d.tea, stored: r ? rowToFields(r) : null };
  });
  for (const r of byKey.values()) out.push({ analyte: String(r.analyte), presetLabel: r.preset_label ?? null, cfr: "", cliaTea: null, stored: rowToFields(r) });
  return out;
}

export function criteriaLock(sqlite: Sqlite, labId: number): { locked: boolean; at: string | null; byUserId: number | null } {
  const r = sqlite.prepare("SELECT acceptance_criteria_locked AS l, acceptance_criteria_locked_at AS at, acceptance_criteria_locked_by_user_id AS by FROM labs WHERE id = ?").get(labId) as any;
  return { locked: Number(r?.l) === 1, at: r?.at ?? null, byUserId: r?.by ?? null };
}

/**
 * The list analyte a study's criterion is checked against. VeritaCheck's own matching: the analyte the study was already checked
 * against, else its test name through the Coverage matcher (analyteMatch), with the preset label the form picked deciding between
 * several and standing in when the name matches nothing.
 */
export function resolveListRow(rows: ListRow[], o: { testName?: string | null; presetLabel?: string | null; analyte?: string | null }): ListRow | null {
  if (o.analyte) {
    const k = analyteKey(o.analyte);
    const hit = rows.find((r) => analyteKey(r.analyte) === k);
    if (hit) return hit;
  }
  const byPreset = o.presetLabel ? rows.find((r) => r.presetLabel === o.presetLabel) ?? null : null;
  const name = String(o.testName ?? "").trim();
  const byName = name ? rows.filter((r) => analyteMatch(name, r.analyte)) : [];
  if (byPreset && (byName.length === 0 || byName.includes(byPreset))) return byPreset;
  if (byName.length === 1) return byName[0];
  const exact = byName.filter((r) => analyteKey(r.analyte) === analyteKey(name));
  if (exact.length === 1) return exact[0];
  return byPreset;
}

// ── The guard on a study's save ─────────────────────────────────────────────────────────────────────────────────────

export type GateWrite = { labAnalyte: string | null; override: { reason: string; labValue: string; submitted: string } | null; clearOverride: boolean };
export type GateResult = { ok: true; write: GateWrite | null } | { ok: false; status: number; body: any };

/**
 * Decides whether a study may be saved with the criterion it carries. Unlocked: always (today's behaviour). Locked: a save that
 * keeps the study's stored criterion passes (a study never moves); one that carries the laboratory's value passes; any other value
 * needs the lab's owner or an admin (never Veritas support) and a reason. `existing` is the stored row on an edit, null on a create.
 */
export function criterionGate(sqlite: Sqlite, o: { labId: number | null; canOverride: boolean; viaSupport: boolean; body: any; existing: any | null }): GateResult {
  if (!o.labId) return { ok: true, write: null };
  if (!criteriaLock(sqlite, o.labId).locked) return { ok: true, write: null };
  const body = o.body || {};
  const ex = o.existing;
  const studyType = String(body.studyType ?? ex?.study_type ?? "");
  const assayType = studyAssayType(body.dataPoints !== undefined ? body : ex);
  const limit = limitKindFor(studyType, assayType);
  if (!limit) return { ok: true, write: null };
  const pick = (k: string, col: string) => (body[k] !== undefined ? body[k] : ex?.[col]);
  const row = resolveListRow(labCriteriaRows(sqlite, o.labId), {
    testName: pick("testName", "test_name"),
    presetLabel: typeof body.cliaPresetLabel === "string" ? body.cliaPresetLabel : ex?.clia_preset_label,
    analyte: typeof body.labCriterionAnalyte === "string" && body.labCriterionAnalyte.trim() ? body.labCriterionAnalyte : ex?.lab_criterion_analyte,
  });
  const lab = row ? labValueFor(row, limit) : null;
  if (!row || !lab) return { ok: true, write: null };
  const merged = limit === "loq" || limit === "agreement"
    ? (body.dataPoints !== undefined ? body : ex)
    : (body.cliaAllowableError !== undefined ? body : ex);
  const submitted = studyValueFor(limit, merged);
  if (ex) {
    const stored = studyValueFor(limit, ex);
    const unchanged = submitted && stored && submitted.kind === stored.kind
      && (submitted.kind === "criterion" ? sameCriterion(submitted.criterion, (stored as any).criterion) : Math.abs(submitted.fraction - (stored as any).fraction) < 1e-9);
    if (unchanged) return { ok: true, write: null };
  }
  if (sameAsLabValue(lab, submitted)) return { ok: true, write: { labAnalyte: row.analyte, override: null, clearOverride: true } };
  const what = `${LIMIT_NAME[limit]} for ${row.analyte}`;
  if (o.viaSupport) return { ok: false, status: 403, body: { error: "Veritas support can't choose a study's acceptance criterion.", code: "VLS_SUPPORT_CANNOT_SIGN" } };
  if (!o.canOverride) {
    return { ok: false, status: 403, body: {
      error: `The laboratory's acceptance criteria are locked. This study takes the laboratory's ${what}: ${lab.text}. Only the lab's owner or an admin can choose a different value.`,
      code: "CRITERIA_LOCKED", analyte: row.analyte, labValue: lab.text,
    } };
  }
  const reason = typeof body.criterionOverrideReason === "string" ? body.criterionOverrideReason.replace(/\s+/g, " ").trim() : "";
  if (!reason) {
    return { ok: false, status: 400, body: {
      error: `This study's value differs from the laboratory's locked ${what} (${lab.text}). Give the reason; it is printed on the study's PDF.`,
      code: "OVERRIDE_REASON_REQUIRED", analyte: row.analyte, labValue: lab.text,
    } };
  }
  if (reason.length > REASON_MAX) return { ok: false, status: 400, body: { error: `Keep the reason to ${REASON_MAX} characters.`, code: "REASON_TOO_LONG" } };
  const phi = detectPhi(reason);
  if (phi.length) return { ok: false, status: 400, body: { error: "That reason looks like patient information. Give it without that.", code: "PHI_REFUSED", matched: phi } };
  return { ok: true, write: { labAnalyte: row.analyte, override: { reason, labValue: `${LIMIT_NAME[limit].charAt(0).toUpperCase()}${LIMIT_NAME[limit].slice(1)} for ${row.analyte}: ${lab.text}`, submitted: submittedText(submitted, limit) }, clearOverride: false } };
}

/** Writes what the guard decided onto the saved study, and the audit row for an override. */
export function applyCriterionGateWrite(sqlite: Sqlite, studyId: number, write: GateWrite | null, who: { userId: number; ownerUserId: number; ip?: string }) {
  if (!write) return;
  if (write.override) {
    const name = (sqlite.prepare("SELECT name FROM users WHERE id = ?").get(who.userId) as any)?.name || null;
    const at = new Date().toISOString();
    sqlite.prepare(`UPDATE studies SET lab_criterion_analyte = ?, criterion_override_reason = ?, criterion_override_at = ?, criterion_override_by_user_id = ?,
      criterion_override_by_name = ?, criterion_override_lab_value = ? WHERE id = ?`)
      .run(write.labAnalyte, write.override.reason, at, who.userId, name, write.override.labValue, studyId);
    const s = sqlite.prepare("SELECT test_name, study_type, date FROM studies WHERE id = ?").get(studyId) as any;
    logAudit({
      userId: who.userId, ownerUserId: who.ownerUserId, module: "veritacheck", action: "update", entityType: "study_criterion_override", entityId: studyId,
      entityLabel: `${s?.test_name ?? "Study"} - ${s?.study_type ?? ""} (${s?.date ?? ""})`,
      before: { laboratory_value: write.override.labValue }, after: { study_value: write.override.submitted, reason: write.override.reason, analyte: write.labAnalyte },
      ipAddress: who.ip,
    });
    return;
  }
  sqlite.prepare(`UPDATE studies SET lab_criterion_analyte = ?${write.clearOverride ? ", criterion_override_reason = NULL, criterion_override_at = NULL, criterion_override_by_user_id = NULL, criterion_override_by_name = NULL, criterion_override_lab_value = NULL" : ""} WHERE id = ?`)
    .run(write.labAnalyte, studyId);
}

/**
 * The guard as the study routes call it. A lab-scoped route (labId left out) judges in req.scope's lab, where the lab's owner or
 * an admin may set the lock aside; an older route with no lab in its path passes the study's lab and never may.
 */
export function studySaveGate(req: any, existing: any | null, labId?: number | null): GateResult {
  const scoped = labId === undefined;
  return criterionGate(sqliteOf(), {
    labId: scoped ? (Number(req.scope?.labId) || null) : (labId == null ? null : Number(labId)),
    canOverride: scoped && (req.scope?.role === "owner" || req.scope?.role === "admin") && !req.scope?.viaVlsSupport,
    viaSupport: !!req.scope?.viaVlsSupport,
    body: req.body,
    existing,
  });
}
export function afterStudySave(gate: GateResult, studyId: number, who: { userId: number; ownerUserId: number; ip?: string }) {
  if (gate.ok) applyCriterionGateWrite(sqliteOf(), studyId, gate.write, who);
}

/** An amendment starts as a copy of the signed study: it keeps the override record. */
export function carryCriterionOverrideToAmendment(sqlite: Sqlite, fromId: number, toId: number) {
  sqlite.prepare(`UPDATE studies SET (lab_criterion_analyte, criterion_override_reason, criterion_override_at, criterion_override_by_user_id, criterion_override_by_name, criterion_override_lab_value)
    = (SELECT lab_criterion_analyte, criterion_override_reason, criterion_override_at, criterion_override_by_user_id, criterion_override_by_name, criterion_override_lab_value FROM studies WHERE id = ?)
    WHERE id = ?`).run(fromId, toId);
}

// ── The PDF ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The override record the study PDF prints, read from the database for the study in this lab (never from the request). */
export function attachCriterionOverrideForPdf(sqlite: Sqlite, study: any, labId: number | null) {
  if (!study || typeof study !== "object") return;
  const id = Number(study.id);
  const r = Number.isInteger(id) && id > 0 && labId
    ? sqlite.prepare("SELECT criterion_override_reason, criterion_override_at, criterion_override_by_name, criterion_override_lab_value FROM studies WHERE id = ? AND lab_id = ?").get(id, labId) as any
    : null;
  study._criterionOverride = r?.criterion_override_reason
    ? { reason: r.criterion_override_reason, at: r.criterion_override_at, byName: r.criterion_override_by_name, labValue: r.criterion_override_lab_value }
    : null;
}

// ── Routes ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export function registerLabAcceptanceCriteriaRoutes(app: Express, authMiddleware: any, requireWriteAccess: any) {
  const labScopeMiddleware = (app as any).locals?.labScopeMiddleware;
  if (!labScopeMiddleware) throw new Error("registerLabAcceptanceCriteriaRoutes: labScopeMiddleware not registered");
  const ownerOrAdmin = (req: any) => (req.scope?.role === "owner" || req.scope?.role === "admin") && !req.scope?.viaVlsSupport;
  const nameOf = (userId: number) => ((sqliteOf().prepare("SELECT name FROM users WHERE id = ?").get(userId) as any)?.name || null);
  const ownerOf = (req: any) => req.scope?.lab?.owner_user_id ?? req.userId;
  const refuseEdit = (req: any, res: any): boolean => {
    if (req.scope?.viaVlsSupport) { res.status(403).json({ error: "Veritas support can't change a lab's acceptance criteria.", code: "VLS_SUPPORT_CANNOT_SIGN" }); return true; }
    if (!ownerOrAdmin(req)) { res.status(403).json({ error: "Only the lab's owner or an admin can change the acceptance criteria.", code: "OWNER_OR_ADMIN_ONLY" }); return true; }
    return false;
  };
  const history = (sqlite: Sqlite, labId: number, userId: number, analyte: string | null, action: string, before: unknown, after: unknown) => sqlite.prepare(
    `INSERT INTO lab_acceptance_criteria_history (lab_id, analyte, action, before_json, after_json, changed_by_user_id, changed_by_name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(labId, analyte, action, before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after), userId, nameOf(userId), new Date().toISOString());

  const rowView = (r: ListRow) => ({
    analyte: r.analyte, preset_label: r.presetLabel, cfr: r.cfr, clia_tea: r.cliaTea, stored: r.stored,
    tea: effectiveTea(r), tea_text: teaText(effectiveTea(r)), tea_is_clia_default: teaIsCliaDefault(r),
    status: r.stored ? "laboratory" : r.cliaTea ? "clia_default" : "no_clia_limit",
    added_by_lab: !r.cliaTea && !CLIA_DEFAULT_ROWS.some((d) => analyteKey(d.analyte) === analyteKey(r.analyte)),
  });
  const settingsView = (sqlite: Sqlite, req: any) => {
    const labId = Number(req.scope.labId);
    const lock = criteriaLock(sqlite, labId);
    const hideNames = !!staffOwnScope(sqlite, req.userId, labId, "veritacheck");
    const hist = sqlite.prepare("SELECT * FROM lab_acceptance_criteria_history WHERE lab_id = ? ORDER BY id DESC LIMIT 500").all(labId) as any[];
    return {
      locked: lock.locked, locked_at: lock.at, locked_by: hideNames || !lock.byUserId ? null : nameOf(lock.byUserId),
      can_edit: ownerOrAdmin(req),
      rows: labCriteriaRows(sqlite, labId).map(rowView),
      history: hist.map((h) => {
        const parse = (s: any) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
        const b = parse(h.before_json), a = parse(h.after_json);
        return {
          id: h.id, at: h.created_at, action: h.action, analyte: h.analyte, who: hideNames ? null : h.changed_by_name,
          before: b?.text ?? null, after: a?.text ?? null,
        };
      }),
    };
  };

  // Any member reads the list; a limited Staff login sees no names.
  app.get("/api/labs/:labId/veritacheck/acceptance-criteria", authMiddleware, labScopeMiddleware, (req: any, res: any) => {
    res.json(settingsView(sqliteOf(), req));
  });

  // The laboratory's value for a study the form is building: ?testName, ?presetLabel, ?studyType, ?assayType, ?analyte.
  app.get("/api/labs/:labId/veritacheck/acceptance-criteria/for-study", authMiddleware, labScopeMiddleware, (req: any, res: any) => {
    const sqlite = sqliteOf();
    const labId = Number(req.scope.labId);
    const q = req.query || {};
    const str = (v: any) => (typeof v === "string" ? v : null);
    const limit = limitKindFor(String(q.studyType || ""), str(q.assayType));
    const lock = criteriaLock(sqlite, labId);
    const base = { locked: lock.locked, can_override: ownerOrAdmin(req), limit, limit_name: limit ? LIMIT_NAME[limit] : null };
    if (!limit) return res.json({ ...base, analyte: null, value: null });
    const row = resolveListRow(labCriteriaRows(sqlite, labId), { testName: str(q.testName), presetLabel: str(q.presetLabel), analyte: str(q.analyte) });
    const value: LabValue | null = row ? labValueFor(row, limit) : null;
    res.json({ ...base, analyte: row?.analyte ?? null, preset_label: row?.presetLabel ?? null, from_laboratory: !!row?.stored, value });
  });

  // Set one analyte's limits. Body { analyte, presetLabel?, ...CriterionInput }. A row equal to its CLIA default goes back to it.
  app.put("/api/labs/:labId/veritacheck/acceptance-criteria", authMiddleware, labScopeMiddleware, requireWriteAccess, (req: any, res: any) => {
    if (refuseEdit(req, res)) return;
    const sqlite = sqliteOf();
    const labId = Number(req.scope.labId);
    const body = req.body || {};
    const analyte = typeof body.analyte === "string" ? body.analyte.replace(/\s+/g, " ").trim() : "";
    if (!analyte) return res.status(400).json({ error: "Name the analyte.", code: "ANALYTE_REQUIRED" });
    if (analyte.length > ANALYTE_MAX) return res.status(400).json({ error: `Keep the analyte name to ${ANALYTE_MAX} characters.`, code: "ANALYTE_TOO_LONG" });
    const rows = labCriteriaRows(sqlite, labId);
    const existing = rows.find((r) => analyteKey(r.analyte) === analyteKey(analyte)) ?? null;
    if (!existing && body.add !== true) return res.status(404).json({ error: "That analyte isn't on the list. Add it first.", code: "NO_SUCH_ANALYTE" });
    if (existing && body.add === true) return res.status(409).json({ error: `${existing.analyte} is already on the list.`, code: "ALREADY_ON_LIST" });
    const norm = normalizeCriterionInput(body, existing?.cliaTea ?? null);
    if (!norm.ok) return res.status(400).json({ error: norm.error, code: norm.code, field: norm.field });
    const phi = detectPhi(`${analyte} ${norm.fields.source ?? ""} ${[norm.fields.tea?.unit, norm.fields.tea?.absoluteUnit, norm.fields.precision?.unit, norm.fields.bias?.unit].filter(Boolean).join(" ")}`);
    if (phi.length) return res.status(400).json({ error: "That looks like patient information. Enter it without that.", code: "PHI_REFUSED", matched: phi });
    const f = norm.fields;
    const cliaTea = existing?.cliaTea ?? null;
    const before = existing?.stored ?? null;
    const isClia = !!existing && CLIA_DEFAULT_ROWS.some((d) => analyteKey(d.analyte) === analyteKey(existing.analyte));
    if (!isClia && fieldsAreEmpty(f)) return res.status(400).json({ error: "Give at least one limit for this analyte.", code: "LIMIT_REQUIRED" });
    const name = existing?.analyte ?? analyte;
    const now = new Date().toISOString();
    if (isClia && fieldsAreEmpty(f)) {
      if (!before) return res.status(400).json({ error: "Nothing changed.", code: "NO_CHANGE" });
      sqlite.prepare("DELETE FROM lab_acceptance_criteria WHERE lab_id = ? AND analyte_key = ?").run(labId, analyteKey(name));
    } else {
      if (before && JSON.stringify(before) === JSON.stringify(f)) return res.status(400).json({ error: "Nothing changed.", code: "NO_CHANGE" });
      sqlite.prepare(`
        INSERT INTO lab_acceptance_criteria (lab_id, analyte, analyte_key, preset_label, tea_value, tea_is_percentage, tea_unit, tea_abs_floor, tea_abs_unit,
          precision_kind, precision_value, precision_unit, bias_value, bias_is_percentage, bias_unit, loq_cv_pct, agreement_pct, source,
          updated_by_user_id, updated_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(lab_id, analyte_key) DO UPDATE SET tea_value = excluded.tea_value, tea_is_percentage = excluded.tea_is_percentage, tea_unit = excluded.tea_unit,
          tea_abs_floor = excluded.tea_abs_floor, tea_abs_unit = excluded.tea_abs_unit, precision_kind = excluded.precision_kind, precision_value = excluded.precision_value,
          precision_unit = excluded.precision_unit, bias_value = excluded.bias_value, bias_is_percentage = excluded.bias_is_percentage, bias_unit = excluded.bias_unit,
          loq_cv_pct = excluded.loq_cv_pct, agreement_pct = excluded.agreement_pct, source = excluded.source, updated_by_user_id = excluded.updated_by_user_id,
          updated_at = excluded.updated_at
      `).run(
        labId, name, analyteKey(name), existing?.presetLabel ?? null,
        f.tea?.value ?? null, f.tea ? (f.tea.isPercentage ? 1 : 0) : null, f.tea?.unit ?? null, f.tea?.absoluteFloor ?? null, f.tea?.absoluteUnit ?? null,
        f.precision?.kind ?? null, f.precision?.value ?? null, f.precision?.unit ?? null,
        f.bias?.value ?? null, f.bias ? (f.bias.isPercentage ? 1 : 0) : null, f.bias?.unit ?? null,
        f.loqCvPct, f.agreementPct, f.source, req.userId, now, now,
      );
    }
    const after = isClia && fieldsAreEmpty(f) ? null : f;
    const action = !existing ? "add" : after ? "change" : "reset";
    const beforeSnap = existing ? { fields: before, text: fieldsSummary(before, cliaTea) } : null;
    const afterSnap = { fields: after, text: fieldsSummary(after, cliaTea) };
    history(sqlite, labId, req.userId, name, action, beforeSnap, afterSnap);
    logAudit({
      userId: req.userId, ownerUserId: ownerOf(req), module: "veritacheck", action: existing ? "update" : "create", entityType: "lab_acceptance_criterion",
      entityId: labId, entityLabel: `Acceptance criteria: ${name}`, before: beforeSnap, after: { ...afterSnap, lab_id: labId }, ipAddress: req.ip,
    });
    res.json({ ok: true, settings: settingsView(sqlite, req) });
  });

  // Take a lab-added analyte off the list, or put a CLIA analyte back to its default. Body { analyte }.
  app.post("/api/labs/:labId/veritacheck/acceptance-criteria/reset", authMiddleware, labScopeMiddleware, requireWriteAccess, (req: any, res: any) => {
    if (refuseEdit(req, res)) return;
    const sqlite = sqliteOf();
    const labId = Number(req.scope.labId);
    const analyte = typeof req.body?.analyte === "string" ? req.body.analyte : "";
    const row = labCriteriaRows(sqlite, labId).find((r) => analyteKey(r.analyte) === analyteKey(analyte));
    if (!row || !row.stored) return res.status(404).json({ error: "The laboratory has nothing stored for that analyte.", code: "NOTHING_STORED" });
    sqlite.prepare("DELETE FROM lab_acceptance_criteria WHERE lab_id = ? AND analyte_key = ?").run(labId, analyteKey(row.analyte));
    const action = row.cliaTea || CLIA_DEFAULT_ROWS.some((d) => analyteKey(d.analyte) === analyteKey(row.analyte)) ? "reset" : "remove";
    const beforeSnap = { fields: row.stored, text: fieldsSummary(row.stored, row.cliaTea) };
    const afterSnap = action === "reset" ? { fields: null, text: fieldsSummary(null, row.cliaTea) } : { fields: null, text: "Taken off the list" };
    history(sqlite, labId, req.userId, row.analyte, action, beforeSnap, afterSnap);
    logAudit({
      userId: req.userId, ownerUserId: ownerOf(req), module: "veritacheck", action: "delete", entityType: "lab_acceptance_criterion",
      entityId: labId, entityLabel: `Acceptance criteria: ${row.analyte}`, before: beforeSnap, after: { ...afterSnap, lab_id: labId }, ipAddress: req.ip,
    });
    res.json({ ok: true, settings: settingsView(sqlite, req) });
  });

  // Lock or unlock the list. Body { locked }.
  app.post("/api/labs/:labId/veritacheck/acceptance-criteria/lock", authMiddleware, labScopeMiddleware, requireWriteAccess, (req: any, res: any) => {
    if (refuseEdit(req, res)) return;
    const sqlite = sqliteOf();
    const labId = Number(req.scope.labId);
    const want = req.body?.locked === true ? true : req.body?.locked === false ? false : null;
    if (want === null) return res.status(400).json({ error: "Say whether to lock or unlock.", code: "LOCKED_REQUIRED" });
    const lock = criteriaLock(sqlite, labId);
    if (lock.locked === want) return res.status(409).json({ error: want ? "The acceptance criteria are already locked." : "The acceptance criteria aren't locked.", code: want ? "ALREADY_LOCKED" : "NOT_LOCKED" });
    const now = new Date().toISOString();
    sqlite.prepare("UPDATE labs SET acceptance_criteria_locked = ?, acceptance_criteria_locked_at = ?, acceptance_criteria_locked_by_user_id = ? WHERE id = ?")
      .run(want ? 1 : 0, now, req.userId, labId);
    history(sqlite, labId, req.userId, null, want ? "lock" : "unlock", { text: lock.locked ? "Locked" : "Unlocked" }, { text: want ? "Locked" : "Unlocked" });
    logAudit({
      userId: req.userId, ownerUserId: ownerOf(req), module: "veritacheck", action: "update", entityType: "lab_acceptance_criteria_lock",
      entityId: labId, entityLabel: `Acceptance criteria ${want ? "locked" : "unlocked"}`, before: { locked: lock.locked }, after: { locked: want, lab_id: labId }, ipAddress: req.ip,
    });
    res.json({ ok: true, settings: settingsView(sqlite, req) });
  });
}
