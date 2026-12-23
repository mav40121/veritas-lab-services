// server/ptApiImport.ts
//
// API AnalyteDetail exports into VeritaPT, for a whole organization at once (Michael 2026-12-23, option 1, Lifepoint Health:
// "preload all corrective action NCE's, all educational acknowledgements, etc. We are testing with a data set the labs did on
// paper in 2026, to see if we want to go live with this in 2027"). shared/ptApiImport.ts reads the files.
//
// Rows go to the organization's laboratory whose CLIA number they carry (never a practice lab or a leadership location); a CLIA
// number no laboratory of the organization holds, or two hold, is reported and never loaded. Every row becomes one VeritaPT
// result under the program "API <discipline> <year>" (created when the laboratory has none, marked as the import's) and the
// event code "Event <n>", so the results of one discipline and event read as one event. A rerun of the same file adds nothing
// (pt_events.import_key, per laboratory).
//
// What an import opens: for each event with an unacceptable result and no investigation yet, a PT investigation prefilled
// exactly as "Open an investigation" does (shared/ptInvestigation.ts ptInvPrefill), in progress and unsigned, opened by
// "API import (<label>)", never a person. Educational and other ungraded results stay open for the laboratory's own evaluation,
// as an entered one does (the one-click Acceptable records it). Nothing is emailed.
//
// A batch (pt_import_batches) is every row an import made. A test batch (is_test) is labeled on every screen and printout and
// counts nowhere (server/ptCounted.ts). Undo deletes everything the batch made in one transaction and is refused, with the list,
// when anyone has acted on it since: a signature, a saved change to an investigation, an evaluation, a review, an attached
// report, a changed result, or an investigation opened by hand on its results. The batch row and the audit trail stay.
//
// Admin only (header x-admin-secret): preview, import (with the preview's total), undo (a dry run unless dryRun is false), report.
import type { Express } from "express";
import { createHash } from "node:crypto";
import { logAudit } from "./audit";
import { ptEventsOfLab } from "./ptEvents";
import { ptEventHolding } from "./ptReviews";
import { ptInvPrefill } from "@shared/ptInvestigation";
import { parseApiAnalyteDetail, ptApiProgramName, ptApiResultColumns, ptApiRowKeys, type PtApiRow } from "@shared/ptApiImport";

export interface PtApiFile { name: string; text: string }

const parseIds = (s: unknown): number[] => { try { return (JSON.parse(String(s || "[]")) as any[]).map(Number).filter((n) => Number.isInteger(n) && n > 0); } catch { return []; } };
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const eventOf = (r: Pick<PtApiRow, "discipline" | "year" | "event">) => `${r.discipline}|${r.year}|${r.event}`;

/** The organization's laboratories by CLIA number: never a practice lab, a leadership location or a retired lab. */
function orgLabs(sqlite: any, organizationId: number) {
  const labs = sqlite.prepare(
    `SELECT id, lab_name, clia_number, owner_user_id FROM labs
      WHERE organization_id = ? AND retired_at IS NULL AND COALESCE(is_practice, 0) = 0 AND COALESCE(is_leadership, 0) = 0`
  ).all(organizationId) as any[];
  const byClia = new Map<string, any[]>();
  for (const l of labs) {
    const c = String(l.clia_number || "").trim().toUpperCase();
    if (c) byClia.set(c, [...(byClia.get(c) ?? []), l]);
  }
  return { labs, byClia };
}

interface LabPlan {
  lab: { id: number; lab_name: string; clia: string; owner_user_id: number };
  rows: Array<{ row: PtApiRow; key: string }>;
  already: number;
  counts: { results: number; acceptable: number; unacceptable: number; ungraded: number; educational: number; other_ungraded: number };
  events: string[];
  /** Events (discipline|year|event) with an unacceptable result to add. */
  eventsWithUnacceptable: string[];
  eventsWithEducational: string[];
  enrollmentsToCreate: string[];
}

/** What an import of these files would do in this organization. Writes nothing. */
export function planPtApiImport(sqlite: any, organizationId: number, files: PtApiFile[]) {
  const org = sqlite.prepare("SELECT id, name FROM organizations WHERE id = ?").get(organizationId) as any;
  if (!org) return { ok: false as const, status: 404, error: "Organization not found", code: "NO_ORGANIZATION" };
  const problems: string[] = [];
  const fileInfo: Array<{ name: string; sha256: string; rows: number; problems: number }> = [];
  const all: PtApiRow[] = [];
  for (const f of files) {
    const parsed = parseApiAnalyteDetail(f.text, f.name);
    problems.push(...parsed.problems);
    fileInfo.push({ name: f.name, sha256: sha(f.text), rows: parsed.rows.length, problems: parsed.problems.length });
    all.push(...parsed.rows);
  }
  const keys = ptApiRowKeys(all);
  const { byClia } = orgLabs(sqlite, organizationId);
  const unmatched = new Map<string, { clia: string; lab_name: string; rows: number; reason: string }>();
  const plans = new Map<number, LabPlan>();
  const existing = new Map<number, Set<string>>();
  const keysOf = (labId: number) => {
    if (!existing.has(labId)) existing.set(labId, new Set((sqlite.prepare("SELECT import_key FROM pt_events WHERE lab_id = ? AND import_key IS NOT NULL").all(labId) as any[]).map((r) => String(r.import_key))));
    return existing.get(labId)!;
  };
  all.forEach((row, i) => {
    const hits = byClia.get(row.clia) ?? [];
    if (hits.length !== 1) {
      const u = unmatched.get(row.clia) ?? { clia: row.clia, lab_name: row.lab_name, rows: 0, reason: hits.length ? "more than one laboratory of the organization holds this CLIA number" : "no laboratory of the organization holds this CLIA number" };
      u.rows++; unmatched.set(row.clia, u); return;
    }
    const lab = hits[0];
    if (!ptApiResultColumns(row)) { problems.push(`${row.file} line ${row.line}: Performance "${row.performance}" is not Acceptable, Unacceptable or Not Graded.`); return; }
    const p = plans.get(lab.id) ?? {
      lab: { id: Number(lab.id), lab_name: String(lab.lab_name || ""), clia: row.clia, owner_user_id: Number(lab.owner_user_id) },
      rows: [], already: 0, counts: { results: 0, acceptable: 0, unacceptable: 0, ungraded: 0, educational: 0, other_ungraded: 0 },
      events: [], eventsWithUnacceptable: [], eventsWithEducational: [], enrollmentsToCreate: [],
    };
    plans.set(lab.id, p);
    if (keysOf(lab.id).has(keys[i])) { p.already++; return; }
    p.rows.push({ row, key: keys[i] });
  });
  for (const p of plans.values()) {
    const ev = new Set<string>(), unacc = new Set<string>(), edu = new Set<string>(), progs = new Set<string>();
    for (const { row } of p.rows) {
      const c = ptApiResultColumns(row)!;
      p.counts.results++;
      if (c.pass_fail === "pass") p.counts.acceptable++;
      else if (c.pass_fail === "fail") { p.counts.unacceptable++; unacc.add(eventOf(row)); }
      else { p.counts.ungraded++; if (c.ungraded_reason === "educational") { p.counts.educational++; edu.add(eventOf(row)); } else p.counts.other_ungraded++; }
      ev.add(eventOf(row));
      progs.add(`${ptApiProgramName(row)}|${row.year}`);
    }
    p.events = Array.from(ev).sort(); p.eventsWithUnacceptable = Array.from(unacc).sort(); p.eventsWithEducational = Array.from(edu).sort();
    p.enrollmentsToCreate = Array.from(progs).filter((k) => {
      const [name, year] = k.split("|");
      return !sqlite.prepare("SELECT 1 FROM pt_enrollments_v2 WHERE lab_id = ? AND vendor = 'API' AND lower(trim(program_name)) = lower(?) AND year_enrolled = ?").get(p.lab.id, name, Number(year));
    }).sort();
  }
  const labs = Array.from(plans.values()).sort((a, b) => a.lab.lab_name.localeCompare(b.lab.lab_name));
  const sum = (f: (p: LabPlan) => number) => labs.reduce((n, p) => n + f(p), 0);
  const totals = {
    rows_read: all.length, results_to_add: sum((p) => p.counts.results), already_loaded: sum((p) => p.already),
    acceptable: sum((p) => p.counts.acceptable), unacceptable: sum((p) => p.counts.unacceptable), ungraded: sum((p) => p.counts.ungraded),
    educational: sum((p) => p.counts.educational), other_ungraded: sum((p) => p.counts.other_ungraded),
    labs: labs.length, events: sum((p) => p.events.length), events_with_unacceptable: sum((p) => p.eventsWithUnacceptable.length),
    events_with_educational: sum((p) => p.eventsWithEducational.length), enrollments_to_create: sum((p) => p.enrollmentsToCreate.length),
    unmatched_clias: unmatched.size, unmatched_rows: Array.from(unmatched.values()).reduce((n, u) => n + u.rows, 0), problems: problems.length,
  };
  return {
    ok: true as const, organization: { id: Number(org.id), name: org.name }, files: fileInfo, totals,
    labs: labs.map((p) => ({ lab_id: p.lab.id, lab_name: p.lab.lab_name, clia: p.lab.clia, ...p.counts, already_loaded: p.already, events: p.events.length, events_with_unacceptable: p.eventsWithUnacceptable.length, events_with_educational: p.eventsWithEducational.length, enrollments_to_create: p.enrollmentsToCreate })),
    unmatched: Array.from(unmatched.values()).sort((a, b) => a.clia.localeCompare(b.clia)),
    problems: problems.slice(0, 200),
    plans: labs,
  };
}

/** Run the import as one batch. The caller has checked the preview's total. */
export function applyPtApiImport(sqlite: any, organizationId: number, files: PtApiFile[], meta: { label: string; isTest: boolean; note: string | null; userId: number }) {
  const plan = planPtApiImport(sqlite, organizationId, files);
  if (!plan.ok) return plan;
  const now = new Date().toISOString();
  const opener = `API import (${meta.label})`;
  const made = { results: 0, enrollments: 0, investigations: 0, labs: 0 };
  const perLab: Array<{ lab_id: number; results: number; investigations: number; enrollments: number }> = [];
  let batchId = 0;
  sqlite.transaction(() => {
    batchId = Number(sqlite.prepare(
      "INSERT INTO pt_import_batches (organization_id, source, label, is_test, note, files_json, counts_json, created_by_user_id, created_at) VALUES (?, 'api_analyte_detail', ?, ?, ?, ?, '{}', ?, ?)"
    ).run(organizationId, meta.label, meta.isTest ? 1 : 0, meta.note, JSON.stringify(plan.files), meta.userId, now).lastInsertRowid);
    const insertResult = sqlite.prepare(
      `INSERT INTO pt_events (enrollment_id, user_id, lab_id, event_id, event_name, event_date, analyte, your_result, your_method, peer_mean, peer_sd, peer_n,
         acceptable_low, acceptable_high, sdi, pass_fail, ungraded_reason, ungraded_reason_text, pt_sample, result_text, expected_text, pt_kit, sub_specialty,
         import_batch_id, import_key, created_at, updated_at)
       VALUES (@enrollment_id, @user_id, @lab_id, @event_id, @event_name, @event_date, @analyte, @your_result, @your_method, @peer_mean, @peer_sd, @peer_n,
         @acceptable_low, @acceptable_high, @sdi, @pass_fail, @ungraded_reason, @ungraded_reason_text, @pt_sample, @result_text, @expected_text, @pt_kit, @sub_specialty,
         @import_batch_id, @import_key, @created_at, @updated_at)`
    );
    for (const p of plan.plans) {
      if (!p.rows.length) continue;
      const lab = p.lab;
      const enrollment = new Map<string, number>();
      let enrollmentsMade = 0;
      const enrollmentFor = (row: PtApiRow): number => {
        const k = `${ptApiProgramName(row)}|${row.year}`;
        if (enrollment.has(k)) return enrollment.get(k)!;
        const found = sqlite.prepare("SELECT id FROM pt_enrollments_v2 WHERE lab_id = ? AND vendor = 'API' AND lower(trim(program_name)) = lower(?) AND year_enrolled = ? ORDER BY id LIMIT 1")
          .get(lab.id, ptApiProgramName(row), Number(row.year)) as any;
        const id = found ? Number(found.id) : Number(sqlite.prepare(
          "INSERT INTO pt_enrollments_v2 (user_id, lab_id, vendor, program_name, pt_category, year_enrolled, import_batch_id) VALUES (?, ?, 'API', ?, ?, ?, ?)"
        ).run(lab.owner_user_id, lab.id, ptApiProgramName(row), row.discipline, Number(row.year), batchId).lastInsertRowid);
        if (!found) enrollmentsMade++;
        enrollment.set(k, id);
        return id;
      };
      for (const { row, key } of p.rows) {
        const c = ptApiResultColumns(row)!;
        insertResult.run({ ...c, enrollment_id: enrollmentFor(row), user_id: lab.owner_user_id, lab_id: lab.id, import_batch_id: batchId, import_key: key, created_at: now, updated_at: now });
      }
      // One investigation per event of this batch with an unacceptable result, unless one already holds the event.
      const events = ptEventsOfLab(sqlite, lab.id);
      const held = new Set((sqlite.prepare("SELECT result_ids_json FROM pt_investigations WHERE lab_id = ?").all(lab.id) as any[])
        .map((r) => ptEventHolding(events, parseIds(r.result_ids_json))?.key).filter(Boolean) as string[]);
      let invMade = 0;
      for (const e of events) {
        if (!e.results.some((r) => r.imported?.batch_id === batchId) || !e.results.some((r) => r.status === "unacceptable") || held.has(e.key)) continue;
        const content = ptInvPrefill(e);
        sqlite.prepare(
          `INSERT INTO pt_investigations (lab_id, result_ids_json, event_label, program_label, content_json, created_by_user_id, created_by_name, created_at, updated_by_user_id, updated_at, import_batch_id)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?, 0, ?, ?)`
        ).run(lab.id, JSON.stringify(e.results.map((r) => r.id).sort((a, b) => a - b)), e.name, e.program, JSON.stringify(content), opener, now, now, batchId);
        invMade++;
      }
      made.results += p.rows.length; made.enrollments += enrollmentsMade; made.investigations += invMade; made.labs++;
      perLab.push({ lab_id: lab.id, results: p.rows.length, investigations: invMade, enrollments: enrollmentsMade });
    }
    const counts = { ...plan.totals, made, per_lab: perLab };
    sqlite.prepare("UPDATE pt_import_batches SET counts_json = ? WHERE id = ?").run(JSON.stringify(counts), batchId);
  })();
  logAudit({
    userId: meta.userId, ownerUserId: meta.userId, module: "veritapt", action: "create", entityType: "pt_import_batch", entityId: batchId,
    entityLabel: `API import "${meta.label}"${meta.isTest ? " (test batch)" : ""}: ${made.results} results in ${made.labs} labs, ${made.investigations} investigations opened`,
    after: { organization_id: organizationId, label: meta.label, is_test: meta.isTest, files: plan.files, made },
  });
  return { ok: true as const, batch_id: batchId, ...ptApiBatchReport(sqlite, batchId) };
}

/** What a batch holds now, by laboratory. */
export function ptApiBatchReport(sqlite: any, batchId: number) {
  const b = sqlite.prepare("SELECT * FROM pt_import_batches WHERE id = ?").get(batchId) as any;
  if (!b) return { batch: null };
  const labs = sqlite.prepare(
    `SELECT e.lab_id, l.lab_name, COUNT(*) AS results, SUM(e.pass_fail = 'pass') AS acceptable, SUM(e.pass_fail = 'fail') AS unacceptable,
            SUM(e.pass_fail = 'ungraded') AS ungraded, SUM(e.pass_fail = 'ungraded' AND e.ungraded_reason = 'educational') AS educational
       FROM pt_events e LEFT JOIN labs l ON l.id = e.lab_id WHERE e.import_batch_id = ? GROUP BY e.lab_id ORDER BY l.lab_name`
  ).all(batchId) as any[];
  const inv = new Map((sqlite.prepare("SELECT lab_id, COUNT(*) AS n FROM pt_investigations WHERE import_batch_id = ? GROUP BY lab_id").all(batchId) as any[]).map((r) => [Number(r.lab_id), Number(r.n)]));
  const n = (v: unknown) => Number(v || 0);
  const per = labs.map((l) => ({ lab_id: Number(l.lab_id), lab_name: l.lab_name, results: n(l.results), acceptable: n(l.acceptable), unacceptable: n(l.unacceptable), ungraded: n(l.ungraded), educational: n(l.educational), investigations: inv.get(Number(l.lab_id)) ?? 0 }));
  const sum = (k: keyof (typeof per)[number]) => per.reduce((t, p) => t + (Number(p[k]) || 0), 0);
  return {
    batch: { id: Number(b.id), organization_id: Number(b.organization_id), label: b.label, is_test: Number(b.is_test) === 1, note: b.note, created_at: b.created_at, undone_at: b.undone_at ?? null, files: JSON.parse(b.files_json || "[]") },
    totals: { labs: per.length, results: sum("results"), acceptable: sum("acceptable"), unacceptable: sum("unacceptable"), ungraded: sum("ungraded"), educational: sum("educational"), investigations: sum("investigations") },
    labs: per,
  };
}

/** Why a batch can't be undone (anyone has acted on it), or an empty list. */
export function ptApiUndoBlockers(sqlite: any, batchId: number): string[] {
  const out: string[] = [];
  const signed = sqlite.prepare(
    "SELECT i.id, i.lab_id FROM pt_investigations i WHERE i.import_batch_id = ? AND EXISTS (SELECT 1 FROM pt_investigation_signatures s WHERE s.investigation_id = i.id)"
  ).all(batchId) as any[];
  for (const r of signed) out.push(`lab ${r.lab_id}: investigation ${r.id} has a signature (standing or revoked)`);
  const changed = sqlite.prepare("SELECT id, lab_id FROM pt_investigations WHERE import_batch_id = ? AND (COALESCE(updated_by_user_id, 0) <> 0 OR updated_at <> created_at)").all(batchId) as any[];
  for (const r of changed) out.push(`lab ${r.lab_id}: investigation ${r.id} was changed after the import`);
  const results = sqlite.prepare("SELECT id, lab_id, created_at, updated_at FROM pt_events WHERE import_batch_id = ?").all(batchId) as any[];
  const ids = new Set(results.map((r) => Number(r.id)));
  for (const r of results) if (r.updated_at !== r.created_at) out.push(`lab ${r.lab_id}: result ${r.id} was changed after the import`);
  const evaluated = sqlite.prepare("SELECT v.id, v.lab_id, v.event_id FROM pt_event_evaluations v JOIN pt_events e ON e.id = v.event_id WHERE e.import_batch_id = ?").all(batchId) as any[];
  for (const r of evaluated) out.push(`lab ${r.lab_id}: result ${r.event_id} has the laboratory's evaluation (${r.id})`);
  const labs = Array.from(new Set(results.map((r) => Number(r.lab_id))));
  for (const labId of labs) {
    for (const r of sqlite.prepare("SELECT id FROM pt_event_reviews WHERE lab_id = ?").all(labId) as any[]) {
      const row = sqlite.prepare("SELECT result_ids_json FROM pt_event_reviews WHERE id = ?").get(r.id) as any;
      if (parseIds(row?.result_ids_json).some((id) => ids.has(id))) out.push(`lab ${labId}: event review ${r.id} covers imported results`);
    }
    for (const r of sqlite.prepare("SELECT id, result_ids_json FROM pt_event_documents WHERE lab_id = ?").all(labId) as any[]) {
      if (parseIds(r.result_ids_json).some((id) => ids.has(id))) out.push(`lab ${labId}: a program report (${r.id}) is attached to an imported event`);
    }
    for (const r of sqlite.prepare("SELECT id, result_ids_json FROM pt_investigations WHERE lab_id = ? AND (import_batch_id IS NULL OR import_batch_id <> ?)").all(labId, batchId) as any[]) {
      if (parseIds(r.result_ids_json).some((id) => ids.has(id))) out.push(`lab ${labId}: investigation ${r.id} was opened by hand on imported results`);
    }
  }
  return out;
}

/** Delete everything a batch made, in one transaction. Refused while ptApiUndoBlockers lists anything. */
export function undoPtApiImport(sqlite: any, batchId: number, userId: number, dryRun: boolean) {
  const b = sqlite.prepare("SELECT * FROM pt_import_batches WHERE id = ?").get(batchId) as any;
  if (!b) return { ok: false as const, status: 404, error: "Batch not found", code: "NO_BATCH" };
  if (b.undone_at) return { ok: false as const, status: 409, error: "This batch was already undone.", code: "ALREADY_UNDONE" };
  const blockers = ptApiUndoBlockers(sqlite, batchId);
  const report = ptApiBatchReport(sqlite, batchId);
  const enrollments = (sqlite.prepare("SELECT id FROM pt_enrollments_v2 WHERE import_batch_id = ?").all(batchId) as any[]).map((r) => Number(r.id));
  const would = { results: report.totals?.results ?? 0, investigations: report.totals?.investigations ?? 0, enrollments: enrollments.length };
  if (blockers.length) return { ok: false as const, status: 409, error: "Someone has acted on this batch since it was imported, so it can't be undone as one.", code: "BATCH_IN_USE", blockers, would };
  if (dryRun) return { ok: true as const, dryRun: true, would };
  const now = new Date().toISOString();
  const done = { results: 0, investigations: 0, enrollments: 0 };
  sqlite.transaction(() => {
    done.investigations = sqlite.prepare("DELETE FROM pt_investigations WHERE import_batch_id = ?").run(batchId).changes;
    done.results = sqlite.prepare("DELETE FROM pt_events WHERE import_batch_id = ?").run(batchId).changes;
    for (const id of enrollments) {
      const used = sqlite.prepare("SELECT 1 FROM pt_events WHERE enrollment_id = ? AND lab_id = (SELECT lab_id FROM pt_enrollments_v2 WHERE id = ?) LIMIT 1").get(id, id);
      if (!used) done.enrollments += sqlite.prepare("DELETE FROM pt_enrollments_v2 WHERE id = ? AND import_batch_id = ?").run(id, batchId).changes;
    }
    sqlite.prepare("UPDATE pt_import_batches SET undone_at = ?, undone_by_user_id = ?, undo_json = ? WHERE id = ?").run(now, userId, JSON.stringify(done), batchId);
  })();
  logAudit({
    userId, ownerUserId: userId, module: "veritapt", action: "delete", entityType: "pt_import_batch", entityId: batchId,
    entityLabel: `API import "${b.label}" undone: ${done.results} results, ${done.investigations} investigations, ${done.enrollments} programs removed`,
    before: { counts: JSON.parse(b.counts_json || "{}") }, after: { undone_at: now, removed: done },
  });
  return { ok: true as const, dryRun: false, removed: done };
}

export function registerPtApiImportRoutes(app: Express, deps: { sqlite: () => any; adminSecret: () => string | undefined }) {
  const upload = require("multer")({ storage: require("multer").memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 12 } });
  const adminOnly = (req: any, res: any, next: any) => {
    const secret = req.headers["x-admin-secret"] as string | undefined;
    const want = deps.adminSecret();
    if (!want || !secret || secret !== want) return res.status(403).json({ error: "Forbidden" });
    next();
  };
  const filesOf = (req: any): PtApiFile[] => ((req.files as any[]) || []).map((f) => ({ name: String(f.originalname || "file.csv"), text: Buffer.from(f.buffer).toString("utf8") }));
  const orgOf = (req: any) => Number(req.body?.organizationId);
  const slim = (plan: any) => { const { plans, ...rest } = plan; return rest; };

  // POST /api/admin/pt/api-import/preview  multipart: organizationId, files (one or more AnalyteDetail CSVs). Writes nothing.
  app.post("/api/admin/pt/api-import/preview", adminOnly, upload.array("files", 12), (req: any, res: any) => {
    const files = filesOf(req);
    if (!Number.isInteger(orgOf(req)) || orgOf(req) <= 0) return res.status(400).json({ error: "organizationId required", code: "ORGANIZATION_REQUIRED" });
    if (!files.length) return res.status(400).json({ error: "Attach at least one AnalyteDetail file.", code: "NO_FILES" });
    const plan = planPtApiImport(deps.sqlite(), orgOf(req), files);
    if (!plan.ok) return res.status(plan.status).json(plan);
    res.json(slim(plan));
  });

  // POST /api/admin/pt/api-import  multipart: organizationId, label, isTest ("1"/"true"), note, expectedTotal (the preview's
  // totals.results_to_add), files. 409 COUNT_CHANGED when the files no longer give that total.
  app.post("/api/admin/pt/api-import", adminOnly, upload.array("files", 12), (req: any, res: any) => {
    const files = filesOf(req), orgId = orgOf(req);
    const label = String(req.body?.label ?? "").trim().slice(0, 120);
    if (!Number.isInteger(orgId) || orgId <= 0) return res.status(400).json({ error: "organizationId required", code: "ORGANIZATION_REQUIRED" });
    if (!files.length) return res.status(400).json({ error: "Attach at least one AnalyteDetail file.", code: "NO_FILES" });
    if (!label) return res.status(400).json({ error: "Give the batch a label.", code: "LABEL_REQUIRED" });
    const plan = planPtApiImport(deps.sqlite(), orgId, files);
    if (!plan.ok) return res.status(plan.status).json(plan);
    const expected = Number(req.body?.expectedTotal);
    if (!Number.isInteger(expected) || expected !== plan.totals.results_to_add) {
      return res.status(409).json({ error: "The files don't give the preview's total; preview again.", code: "COUNT_CHANGED", results_to_add: plan.totals.results_to_add });
    }
    if (!plan.totals.results_to_add) return res.status(409).json({ error: "Nothing to add: every row is already loaded or unmatched.", code: "NOTHING_TO_ADD" });
    const isTest = ["1", "true", "yes"].includes(String(req.body?.isTest ?? "").toLowerCase());
    const out = applyPtApiImport(deps.sqlite(), orgId, files, { label, isTest, note: String(req.body?.note ?? "").trim().slice(0, 1000) || null, userId: 0 });
    if (!out.ok) return res.status((out as any).status || 400).json(out);
    res.status(201).json(out);
  });

  // GET /api/admin/pt/api-imports?organizationId=  the batches of an organization, newest first.
  app.get("/api/admin/pt/api-imports", adminOnly, (req: any, res: any) => {
    const orgId = Number(req.query.organizationId);
    const rows = deps.sqlite().prepare("SELECT id, label, is_test, created_at, undone_at, counts_json FROM pt_import_batches WHERE (? IS NULL OR organization_id = ?) ORDER BY id DESC").all(Number.isInteger(orgId) ? orgId : null, Number.isInteger(orgId) ? orgId : null) as any[];
    res.json({ batches: rows.map((r) => ({ id: Number(r.id), label: r.label, is_test: Number(r.is_test) === 1, created_at: r.created_at, undone_at: r.undone_at ?? null, made: JSON.parse(r.counts_json || "{}").made ?? null })) });
  });

  // GET /api/admin/pt/api-import/:batchId  what the batch holds now, by laboratory.
  app.get("/api/admin/pt/api-import/:batchId", adminOnly, (req: any, res: any) => {
    const r = ptApiBatchReport(deps.sqlite(), Number(req.params.batchId));
    if (!r.batch) return res.status(404).json({ error: "Batch not found", code: "NO_BATCH" });
    res.json(r);
  });

  // POST /api/admin/pt/api-import/:batchId/undo  { dryRun?: boolean } (a dry run unless dryRun is false).
  app.post("/api/admin/pt/api-import/:batchId/undo", adminOnly, (req: any, res: any) => {
    const out = undoPtApiImport(deps.sqlite(), Number(req.params.batchId), 0, req.body?.dryRun !== false);
    if (!out.ok) return res.status(out.status).json(out);
    res.json(out);
  });
}
