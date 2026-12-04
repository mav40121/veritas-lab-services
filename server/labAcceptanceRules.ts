// server/labAcceptanceRules.ts
//
// B26: acceptance rules a laboratory adds to its VeritaCheck acceptance criteria (B14a). The catalogue of statistics, the wording and
// the evaluation live in shared/labAcceptanceRules.ts; this file keeps the rules, answers the routes, copies the rules in force onto a
// study when it is saved, and folds them into the study's stored verdict.
//
//   lab_acceptance_rules   one row per rule: study type, analyte (blank = every analyte of the type), statistic (and the level or
//                          decision point it needs), comparison and value(s), name, source. Removing a rule sets removed_at; the row
//                          stays. Changed only by the lab's owner or an admin, never by Veritas support. Every change is kept in the
//                          list's history (lab_acceptance_criteria_history) and writes the VeritaCheck audit row.
//   studies.lab_rules_json the rules in force when the study was last saved (the snapshot), each with any set-aside for that study.
//                          NULL on every study saved before rules existed, and on any study with no rule in force; those read
//                          exactly as before. The stored verdict (studies.status) is the CLIA verdict and, when the snapshot holds
//                          rules, every rule met (foldRulesIntoStatus): a pass becomes a fail, never the other way.
//
// The lock is B14a's (labs.acceptance_criteria_locked). Unlocked, anyone who can edit the study may set a rule aside for it. Locked,
// only the lab's owner or an admin may, with a reason that is stored on the study and printed on its PDF. Veritas support sets none
// aside. A rule set aside before (kept on a re-save) stays as it was made.

import type { Express } from "express";
import { db } from "./db";
import { logAudit } from "./audit";
import { detectPhi } from "@shared/phiPatterns";
import { computeStudyResults } from "../client/src/lib/studyResults";
import { criteriaLock, labCriteriaRows, resolveListRow } from "./labAcceptanceCriteria";
import { analyteKey, studyAssayType } from "@shared/labAcceptanceCriteria";
import {
  RULE_REASON_MAX, evaluateLabRules, foldRulesIntoStatus, normalizeRuleInput, parseSnapshot, ruleStatisticText, ruleSummary, ruleText,
  statisticDef, statisticFitsStudy, type LabRule, type RuleSetAside, type RulesEvaluation, type RulesSnapshot, type SnapshotRule,
} from "@shared/labAcceptanceRules";

type Sqlite = any;
const sqliteOf = (): Sqlite => (db as any).$client;
const nameOf = (sqlite: Sqlite, userId: number | null | undefined): string | null =>
  userId ? ((sqlite.prepare("SELECT name FROM users WHERE id = ?").get(userId) as any)?.name || null) : null;

// ── The list ────────────────────────────────────────────────────────────────────────────────────────────────────────

function rowToRule(r: any): LabRule {
  const n = (v: any) => (v == null ? null : Number(v));
  return {
    id: Number(r.id), name: String(r.name), studyType: String(r.study_type), analyte: r.analyte ?? null, statistic: String(r.statistic),
    param: n(r.param), comparison: r.comparison, low: n(r.low), high: n(r.high), source: r.source ?? null,
  };
}

/** The laboratory's rules in force (not removed), in the order they were added. */
export function activeRules(sqlite: Sqlite, labId: number): LabRule[] {
  return (sqlite.prepare("SELECT * FROM lab_acceptance_rules WHERE lab_id = ? AND removed_at IS NULL ORDER BY id").all(labId) as any[]).map(rowToRule);
}

/** A rule as the page lists it: the rule and its wording, no names. */
export function ruleView(r: LabRule) {
  return { ...r, statistic_text: ruleStatisticText(r), rule_text: ruleText(r), how: statisticDef(r.statistic)?.how ?? null };
}
export function labRulesForSettings(sqlite: Sqlite, labId: number) {
  return activeRules(sqlite, labId).map(ruleView);
}

/**
 * The rules in force for a study: its study type, the kind of comparison its statistics belong to, and its analyte (VeritaCheck's
 * own matching, B14a's resolveListRow on the test name, the saved list analyte, the picked preset). A rule for every analyte of the
 * type always applies; a rule for one analyte applies when the study is that analyte on the laboratory's list.
 */
export function rulesInForce(sqlite: Sqlite, labId: number, o: { studyType: string; assayType: string | null; testName: string | null; presetLabel: string | null; analyte: string | null }): { rules: LabRule[]; analyte: string | null } {
  const fits = activeRules(sqlite, labId).filter((r) => r.studyType === o.studyType && statisticFitsStudy(r.statistic, o.studyType, o.assayType));
  if (!fits.length) return { rules: [], analyte: null };
  const { row } = resolveListRow(labCriteriaRows(sqlite, labId), { testName: o.testName, presetLabel: o.presetLabel, analyte: o.analyte });
  const analyte = row?.analyte ?? null;
  return { rules: fits.filter((r) => r.analyte == null || (analyte != null && analyteKey(r.analyte) === analyteKey(analyte))), analyte };
}

// ── A study's snapshot and verdict ──────────────────────────────────────────────────────────────────────────────────

/** A studies row in the shape computeStudyResults reads (the fields server/studyPdf.ts studyRowToClient maps for it). */
export function rowForResults(row: any): any {
  return {
    id: row.id, testName: row.test_name, instrument: row.instrument, studyType: row.study_type, dataPoints: row.data_points, instruments: row.instruments,
    cliaAllowableError: row.clia_allowable_error, teaIsPercentage: row.tea_is_percentage, teaUnit: row.tea_unit,
    cliaAbsoluteFloor: row.clia_absolute_floor, cliaAbsoluteUnit: row.clia_absolute_unit, cliaPresetLabel: row.clia_preset_label,
    vendorSd: row.vendor_sd, vendorSdConcentration: row.vendor_sd_concentration, targetMean: row.target_mean, targetCv: row.target_cv,
    regressionModel: row.regression_model, censoringPolicy: row.censoring_policy,
  };
}

/** The laboratory rules of a stored study judged on its results, or null when it has none. error: its results couldn't be worked out. */
export function rulesVerdictForRow(row: any): { ev: RulesEvaluation | null; error: boolean } {
  const snap = parseSnapshot(row?.lab_rules_json);
  if (!snap) return { ev: null, error: false };
  try { return { ev: evaluateLabRules(snap, computeStudyResults(rowForResults(row))), error: false }; }
  catch { return { ev: null, error: true }; }
}

/**
 * A stored verdict with the study's own rules folded in (the boot recompute, a point exclusion, signing a draft). A study with no
 * snapshot keeps the CLIA verdict exactly. When the results can't be worked out and a rule applies, a pass is not kept (fail-safe);
 * the boot recompute checks `error` first and leaves such a row alone.
 */
export function foldRulesForRow(cliaStatus: string, row: any): { status: string; error: boolean } {
  const { ev, error } = rulesVerdictForRow(row);
  if (error) {
    const snap = parseSnapshot(row?.lab_rules_json);
    const applies = !!snap && snap.rules.some((r) => !r.setAside);
    return { status: cliaStatus === "pass" && applies ? "fail" : cliaStatus, error: true };
  }
  return { status: foldRulesIntoStatus(cliaStatus, ev), error: false };
}

// ── The guard on a study's save ─────────────────────────────────────────────────────────────────────────────────────

/** setAside null: the body says nothing about set-asides, so a re-save keeps the ones the study has. */
export type RulesGate = { ok: true; setAside: Map<number, RuleSetAside> | null } | { ok: false; status: number; body: any };

/**
 * Decides whether the rules the save sets aside (body.labRulesSetAside: [{ ruleId, reason? }]) may be set aside. A lab-scoped route
 * (labId left out) judges in req.scope's lab, where the lab's owner or an admin may set a rule aside under the lock; an older route
 * with no lab in its path passes the study's lab and never may under the lock (B14a's rule).
 */
export function labRulesSaveGate(req: any, existing: any | null, labId?: number | null): RulesGate {
  const body = req.body || {};
  if (body.labRulesSetAside === undefined) return { ok: true, setAside: null };
  if (!Array.isArray(body.labRulesSetAside)) return { ok: false, status: 400, body: { error: "labRulesSetAside is a list of { ruleId, reason }.", code: "BAD_RULE_SET_ASIDE" } };
  const sqlite = sqliteOf();
  const scoped = labId === undefined;
  const lab = scoped ? (Number(req.scope?.labId) || null) : (labId == null ? null : Number(labId));
  const out = new Map<number, RuleSetAside>();
  if (!lab) return { ok: true, setAside: out };
  const locked = criteriaLock(sqlite, lab).locked;
  const canOverride = scoped && (req.scope?.role === "owner" || req.scope?.role === "admin") && !req.scope?.viaVlsSupport;
  const prev = parseSnapshot(existing?.lab_rules_json);
  const before = new Map((prev?.rules ?? []).filter((r) => r.setAside).map((r) => [r.id, r.setAside as RuleSetAside]));
  const at = new Date().toISOString();
  for (const item of body.labRulesSetAside) {
    const ruleId = Number(item?.ruleId);
    if (!Number.isInteger(ruleId) || ruleId <= 0) return { ok: false, status: 400, body: { error: "Each rule set aside names its ruleId.", code: "BAD_RULE_SET_ASIDE" } };
    if (before.has(ruleId)) { out.set(ruleId, before.get(ruleId)!); continue; } // set aside before: kept as it was made
    if (req.scope?.viaVlsSupport) return { ok: false, status: 403, body: { error: "Veritas support can't set aside a laboratory's acceptance rule.", code: "VLS_SUPPORT_CANNOT_SIGN" } };
    if (locked && !canOverride) {
      return { ok: false, status: 403, body: { error: "The laboratory's acceptance criteria are locked, so every laboratory rule applies to this study. Only the lab's owner or an admin can set one aside.", code: "RULES_LOCKED", ruleId } };
    }
    const reason = typeof item?.reason === "string" ? item.reason.replace(/\s+/g, " ").trim() : "";
    if (locked && !reason) return { ok: false, status: 400, body: { error: "The laboratory's acceptance criteria are locked. Give the reason for setting this rule aside; it is printed on the study's PDF.", code: "RULE_REASON_REQUIRED", ruleId } };
    if (reason.length > RULE_REASON_MAX) return { ok: false, status: 400, body: { error: `Keep the reason to ${RULE_REASON_MAX} characters.`, code: "REASON_TOO_LONG" } };
    if (reason && detectPhi(reason).length) return { ok: false, status: 400, body: { error: "That reason looks like patient information. Give it without that.", code: "PHI_REFUSED" } };
    out.set(ruleId, { reason: reason || null, byUserId: Number(req.userId) || null, byName: nameOf(sqlite, req.userId), at, locked });
  }
  return { ok: true, setAside: out };
}

/**
 * After a save: copies the rules in force onto the study (with the set-asides the gate allowed, or the ones it had), writes the
 * VeritaCheck audit row for each new set-aside, and folds the rules into a pass or fail verdict. Returns the stored status.
 */
export function applyLabRulesOnSave(sqlite: Sqlite, studyId: number, gate: RulesGate, who: { userId: number; ownerUserId: number; ip?: string }): string | null {
  const row = sqlite.prepare("SELECT * FROM studies WHERE id = ?").get(studyId) as any;
  if (!row) return null;
  const prev = parseSnapshot(row.lab_rules_json);
  const setAside = gate.ok ? gate.setAside : null;
  const inForce = row.lab_id
    ? rulesInForce(sqlite, Number(row.lab_id), { studyType: row.study_type, assayType: studyAssayType(row), testName: row.test_name, presetLabel: row.clia_preset_label ?? null, analyte: row.lab_criterion_analyte ?? null })
    : { rules: [], analyte: null };
  const rules: SnapshotRule[] = inForce.rules.map((r) => ({
    ...r, setAside: setAside ? (setAside.get(r.id) ?? null) : (prev?.rules.find((p) => p.id === r.id)?.setAside ?? null),
  }));
  const snap: RulesSnapshot | null = rules.length ? { v: 1, at: new Date().toISOString(), analyte: inForce.analyte, rules } : null;
  const json = snap ? JSON.stringify(snap) : null;
  if (json !== (row.lab_rules_json ?? null)) sqlite.prepare("UPDATE studies SET lab_rules_json = ? WHERE id = ?").run(json, studyId);
  for (const r of rules) {
    if (!r.setAside || prev?.rules.some((p) => p.id === r.id && p.setAside)) continue;
    logAudit({
      userId: who.userId, ownerUserId: who.ownerUserId, module: "veritacheck", action: "update", entityType: "study_rule_set_aside", entityId: studyId,
      entityLabel: `${row.test_name ?? "Study"} - ${row.study_type ?? ""} (${row.date ?? ""})`,
      before: { rule: ruleSummary(r), applies: true }, after: { rule_id: r.id, set_aside: true, reason: r.setAside.reason, locked: r.setAside.locked, lab_id: row.lab_id }, ipAddress: who.ip,
    });
  }
  let status = String(row.status ?? "");
  if (snap && (status === "pass" || status === "fail")) {
    const next = foldRulesForRow(status, { ...row, lab_rules_json: json }).status;
    if (next !== status) { sqlite.prepare("UPDATE studies SET status = ?, result = ? WHERE id = ?").run(next, next, studyId); status = next; }
  }
  return status;
}

/** An amendment starts as a copy of the signed study: it keeps the rules that study was judged on until it is saved again. */
export function carryLabRulesToAmendment(sqlite: Sqlite, fromId: number, toId: number) {
  sqlite.prepare("UPDATE studies SET lab_rules_json = (SELECT lab_rules_json FROM studies WHERE id = ?) WHERE id = ?").run(fromId, toId);
}

/** What the study PDF, Word and Excel reports print: the rules on the study's own row in this lab, judged on the printed results. */
export function attachLabRulesForPdf(sqlite: Sqlite, study: any, labId: number | null, results: any) {
  if (!study || typeof study !== "object") return;
  const id = Number(study.id);
  const r = Number.isInteger(id) && id > 0 && labId
    ? sqlite.prepare("SELECT lab_rules_json FROM studies WHERE id = ? AND lab_id = ?").get(id, labId) as any
    : null;
  let ev: RulesEvaluation | null = null;
  try { ev = r?.lab_rules_json ? evaluateLabRules(r.lab_rules_json, results) : null; } catch { ev = null; }
  study._labRules = ev;
}

// ── Routes ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export function registerLabAcceptanceRulesRoutes(app: Express, authMiddleware: any, requireWriteAccess: any) {
  const labScopeMiddleware = (app as any).locals?.labScopeMiddleware;
  if (!labScopeMiddleware) throw new Error("registerLabAcceptanceRulesRoutes: labScopeMiddleware not registered");
  const ownerOrAdmin = (req: any) => (req.scope?.role === "owner" || req.scope?.role === "admin") && !req.scope?.viaVlsSupport;
  const ownerOf = (req: any) => req.scope?.lab?.owner_user_id ?? req.userId;
  const refuseEdit = (req: any, res: any): boolean => {
    if (req.scope?.viaVlsSupport) { res.status(403).json({ error: "Veritas support can't change a lab's acceptance rules.", code: "VLS_SUPPORT_CANNOT_SIGN" }); return true; }
    if (!ownerOrAdmin(req)) { res.status(403).json({ error: "Only the lab's owner or an admin can change the acceptance rules.", code: "OWNER_OR_ADMIN_ONLY" }); return true; }
    return false;
  };
  const record = (sqlite: Sqlite, req: any, labId: number, action: string, before: LabRule | null, after: LabRule | null, ruleId: number) => {
    const at = new Date().toISOString();
    const snap = (r: LabRule | null) => (r ? { rule: r, text: ruleSummary(r) } : null);
    sqlite.prepare(`INSERT INTO lab_acceptance_criteria_history (lab_id, analyte, action, before_json, after_json, changed_by_user_id, changed_by_name, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(labId, (after ?? before)?.analyte ?? null, action, before ? JSON.stringify(snap(before)) : null,
      after ? JSON.stringify(snap(after)) : JSON.stringify({ text: "Removed" }), req.userId, nameOf(sqlite, req.userId), at);
    logAudit({
      userId: req.userId, ownerUserId: ownerOf(req), module: "veritacheck", action: action === "rule_add" ? "create" : action === "rule_remove" ? "delete" : "update",
      entityType: "lab_acceptance_rule", entityId: ruleId, entityLabel: `Acceptance rule: ${(after ?? before)?.name ?? ""}`,
      before: snap(before), after: { ...(snap(after) ?? { text: "Removed" }), lab_id: labId }, ipAddress: req.ip,
    });
  };
  /** Checks a rule the page sent: the shape, the analyte on the laboratory's list, no patient information. */
  const readRule = (sqlite: Sqlite, labId: number, body: any): { ok: true; rule: Omit<LabRule, "id"> } | { ok: false; status: number; body: any } => {
    const norm = normalizeRuleInput(body || {});
    if (!norm.ok) return { ok: false, status: 400, body: { error: norm.error, code: norm.code, field: norm.field } };
    const rule = { ...norm.rule };
    if (rule.analyte) {
      const hit = labCriteriaRows(sqlite, labId).find((r) => analyteKey(r.analyte) === analyteKey(rule.analyte!));
      if (!hit) return { ok: false, status: 400, body: { error: `${rule.analyte} isn't on the laboratory's acceptance criteria list. Add it there first, or leave the analyte blank for every analyte.`, code: "ANALYTE_NOT_ON_LIST", field: "analyte" } };
      rule.analyte = hit.analyte;
    }
    if (detectPhi(`${rule.name} ${rule.source ?? ""}`).length) return { ok: false, status: 400, body: { error: "That looks like patient information. Enter it without that.", code: "PHI_REFUSED" } };
    return { ok: true, rule };
  };
  const listView = (req: any) => {
    const sqlite = sqliteOf();
    const labId = Number(req.scope.labId);
    return { locked: criteriaLock(sqlite, labId).locked, can_edit: ownerOrAdmin(req), rules: labRulesForSettings(sqlite, labId) };
  };
  const done = (req: any, res: any, rule: LabRule | null) => res.json({ ok: true, rule: rule ? ruleView(rule) : null, list: listView(req) });

  // The laboratory's rules. Any member reads them; they carry no names.
  app.get("/api/labs/:labId/veritacheck/acceptance-rules", authMiddleware, labScopeMiddleware, (req: any, res: any) => {
    res.json(listView(req));
  });

  // The rules in force for a study the form is building: ?studyType, ?assayType, ?testName, ?presetLabel, ?analyte. No names.
  app.get("/api/labs/:labId/veritacheck/acceptance-rules/for-study", authMiddleware, labScopeMiddleware, (req: any, res: any) => {
    const sqlite = sqliteOf();
    const labId = Number(req.scope.labId);
    const q = req.query || {};
    const str = (v: any) => (typeof v === "string" && v ? v : null);
    const { rules, analyte } = rulesInForce(sqlite, labId, { studyType: String(q.studyType || ""), assayType: str(q.assayType), testName: str(q.testName), presetLabel: str(q.presetLabel), analyte: str(q.analyte) });
    const lock = criteriaLock(sqlite, labId);
    res.json({ locked: lock.locked, can_override: ownerOrAdmin(req), analyte, rules: rules.map(ruleView) });
  });

  // Add a rule. Body { name, studyType, analyte?, statistic, param?, comparison, low?, high?, source? }.
  app.post("/api/labs/:labId/veritacheck/acceptance-rules", authMiddleware, labScopeMiddleware, requireWriteAccess, (req: any, res: any) => {
    if (refuseEdit(req, res)) return;
    const sqlite = sqliteOf();
    const labId = Number(req.scope.labId);
    const got = readRule(sqlite, labId, req.body);
    if (!got.ok) return res.status(got.status).json(got.body);
    const r = got.rule;
    const now = new Date().toISOString();
    const id = Number(sqlite.prepare(`INSERT INTO lab_acceptance_rules (lab_id, study_type, analyte, analyte_key, statistic, param, comparison, low, high, name, source,
      created_by_user_id, created_at, updated_by_user_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(labId, r.studyType, r.analyte, r.analyte ? analyteKey(r.analyte) : null, r.statistic, r.param, r.comparison, r.low, r.high, r.name, r.source,
        req.userId, now, req.userId, now).lastInsertRowid);
    const rule: LabRule = { id, ...r };
    record(sqlite, req, labId, "rule_add", null, rule, id);
    done(req, res, rule);
  });

  // Change a rule. The same body as adding one. A study already saved keeps the rule as it was copied onto it.
  app.put("/api/labs/:labId/veritacheck/acceptance-rules/:ruleId", authMiddleware, labScopeMiddleware, requireWriteAccess, (req: any, res: any) => {
    if (refuseEdit(req, res)) return;
    const sqlite = sqliteOf();
    const labId = Number(req.scope.labId);
    const row = sqlite.prepare("SELECT * FROM lab_acceptance_rules WHERE id = ? AND lab_id = ? AND removed_at IS NULL").get(Number(req.params.ruleId), labId) as any;
    if (!row) return res.status(404).json({ error: "Rule not found", code: "NO_SUCH_RULE" });
    const got = readRule(sqlite, labId, req.body);
    if (!got.ok) return res.status(got.status).json(got.body);
    const before = rowToRule(row);
    const after: LabRule = { id: before.id, ...got.rule };
    if (JSON.stringify(before) === JSON.stringify(after)) return res.status(400).json({ error: "Nothing changed.", code: "NO_CHANGE" });
    sqlite.prepare(`UPDATE lab_acceptance_rules SET study_type = ?, analyte = ?, analyte_key = ?, statistic = ?, param = ?, comparison = ?, low = ?, high = ?, name = ?, source = ?,
      updated_by_user_id = ?, updated_at = ? WHERE id = ? AND lab_id = ?`)
      .run(after.studyType, after.analyte, after.analyte ? analyteKey(after.analyte) : null, after.statistic, after.param, after.comparison, after.low, after.high,
        after.name, after.source, req.userId, new Date().toISOString(), before.id, labId);
    record(sqlite, req, labId, "rule_change", before, after, before.id);
    done(req, res, after);
  });

  // Remove a rule from the list (the row stays, with when and who). Studies already saved keep it in their own snapshot.
  app.delete("/api/labs/:labId/veritacheck/acceptance-rules/:ruleId", authMiddleware, labScopeMiddleware, requireWriteAccess, (req: any, res: any) => {
    if (refuseEdit(req, res)) return;
    const sqlite = sqliteOf();
    const labId = Number(req.scope.labId);
    const row = sqlite.prepare("SELECT * FROM lab_acceptance_rules WHERE id = ? AND lab_id = ? AND removed_at IS NULL").get(Number(req.params.ruleId), labId) as any;
    if (!row) return res.status(404).json({ error: "Rule not found", code: "NO_SUCH_RULE" });
    sqlite.prepare("UPDATE lab_acceptance_rules SET removed_at = ?, removed_by_user_id = ? WHERE id = ? AND lab_id = ?").run(new Date().toISOString(), req.userId, row.id, labId);
    const before = rowToRule(row);
    record(sqlite, req, labId, "rule_remove", before, null, before.id);
    done(req, res, null);
  });
}
