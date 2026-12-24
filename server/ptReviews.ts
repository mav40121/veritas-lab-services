// server/ptReviews.ts
//
// The laboratory's review of a whole VeritaPT event (B11, 2026-11-24; 42 CFR §493.1236(a): the laboratory must review and
// evaluate the results obtained on proficiency testing). A review keeps what was seen: every result's status, numbers and newest
// evaluation. A result added, changed or evaluated afterwards shows the event as changed since its review, and a new review is
// added in front of the old one. A review is never edited or removed.
//
// Unacceptable results, and ungraded ones the laboratory hasn't evaluated or found unacceptable, need the corrective action or
// investigation the review links to: a VeritaPT corrective action of this event, or a VeritaResponse finding of this lab.
// Linking opens, changes and closes nothing; the record stays where it is.
//
// The laboratory director or designee review is the module's own record, director_reviewed_at and director_id, as on an
// alternative assessment record: recorded by someone with VeritaPT edit, never by Veritas support (server/vlsSupport.ts), and
// here only for the person signed in, once, at the server's time. It isn't an electronic signature.
import type { Express } from "express";
import { createHash } from "node:crypto";
import { PT_REVIEW_NONE, filterPtEvents, sortPtEvents, type PtEvent, type PtEventReview, type PtLinkedAction, type PtLinkedFinding, type PtLinkedInvestigation, type PtResult, type PtStatus } from "@shared/ptEvents";
import { ptInvState } from "@shared/ptInvestigation";
import { labLocalDate, labTimeZoneById } from "./dateLocal";
import { filtersOf, ptAudit, ptCountedEventsOfLab, ptEventOfResult, ptEventsOfLab, ptPrograms, ptStaffOwn, ptToday, type PtDeps } from "./ptEvents";
import type { PtReviewPrintable, PtReviewPrintResult } from "./ptReviewPdf";
import { PT_INV_LIVE, ptInvAnalytesOfRow, ptInvParseIds, ptInvScopeOf } from "./ptInvestigationRows";

const txt = (v: unknown, max = 4000): string => String(v ?? "").trim().slice(0, max);
const ids = (v: unknown): number[] => Array.from(new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n > 0)));
const parse = (s: unknown): number[] => { try { return ids(JSON.parse(String(s || "[]"))); } catch { return []; } };

/** What a reviewer sees of an event: one line per result, in id order. */
const seenOf = (results: PtResult[]): unknown[][] => results.slice().sort((a, b) => a.id - b.id)
  .map((r) => [r.id, r.analyte, r.status, r.ungraded_reason, r.your_result, r.peer_mean, r.peer_sd, r.acceptable_low, r.acceptable_high, r.evaluations[0]?.id ?? null]);
export const ptReviewToken = (results: PtResult[]): string => createHash("sha256").update(JSON.stringify(seenOf(results))).digest("hex").slice(0, 32);

/** Which event a stored list of results belongs to now: the one that holds most of them. */
export function ptEventHolding(events: PtEvent[], resultIds: number[]): PtEvent | null {
  let best: PtEvent | null = null, most = 0;
  for (const e of events) {
    const n = e.results.filter((r) => resultIds.includes(r.id)).length;
    if (n > most) { best = e; most = n; }
  }
  return best;
}

/** Why a review of these results needs a link, or none. */
export const ptNeedsLink = (results: PtResult[]): boolean => results.some((r) =>
  r.status === "unacceptable" || (r.status === "ungraded" && (r.evaluations.length === 0 || r.evaluations[0].conclusion === "fail")));

/** The events with their reviews: newest first, and where the newest stands against the results now. */
export function withPtReviews(sqlite: any, labId: number, events: PtEvent[]): PtEvent[] {
  const byKey = new Map<string, any[]>();
  for (const row of sqlite.prepare("SELECT * FROM pt_event_reviews WHERE lab_id = ? ORDER BY id DESC").all(labId) as any[]) {
    const e = ptEventHolding(events, parse(row.result_ids_json));
    if (e) byKey.set(e.key, [...(byKey.get(e.key) ?? []), row]);
  }
  return events.map((e) => {
    const rows = byKey.get(e.key) ?? [];
    if (!rows.length) return { ...e, review: PT_REVIEW_NONE };
    const now = JSON.stringify(seenOf(e.results)), r = rows[0];
    return { ...e, review: { id: Number(r.id), state: r.results_json === now ? "reviewed" as const : "changed" as const, reviewed_by_name: r.reviewed_by_name, reviewed_at: r.reviewed_at, director_reviewed_at: r.director_reviewed_at, director_name: r.director_name } };
  });
}

const actionsOf = (sqlite: any, labId: number, e: PtEvent): PtLinkedAction[] => (sqlite.prepare(
  `SELECT ca.id, ca.corrective_action, ca.status, ca.date_initiated, ev.analyte FROM pt_corrective_actions ca JOIN pt_events ev ON ev.id = ca.event_id AND ev.lab_id = ca.lab_id
    WHERE ca.lab_id = ? AND ca.event_id IN (${e.results.map(() => "?").join(",")}) ORDER BY ca.date_initiated DESC, ca.id DESC`
).all(labId, ...e.results.map((r) => r.id)) as any[]).map((c) => ({ id: Number(c.id), analyte: c.analyte, corrective_action: c.corrective_action, status: c.status, date_initiated: c.date_initiated }));

// Q116: a PT investigation of this event (server/ptInvestigations.ts) is a corrective action a review links to.
const invState = (sqlite: any, id: number): string => ptInvState(Object.fromEntries((sqlite.prepare("SELECT role FROM pt_investigation_signatures WHERE investigation_id = ? AND revoked_at IS NULL").all(id) as any[]).map((r) => [r.role, true])));
// Only live investigations are offered (one grouped into another, or ended, is not; server/ptInvestigationRows.ts), each with
// the analytes it holds (Michael 2026-12-24: one per failing analyte, or one grouped for several).
const investigationsOf = (sqlite: any, labId: number, e: PtEvent): PtLinkedInvestigation[] => {
  const events = ptEventsOfLab(sqlite, labId);
  return (sqlite.prepare(`SELECT id, result_ids_json, content_json, analyte, created_at FROM pt_investigations WHERE lab_id = ? AND ${PT_INV_LIVE} ORDER BY id DESC`).all(labId) as any[])
    .filter((r) => ptEventHolding(events, parse(r.result_ids_json))?.key === e.key)
    .map((r) => ({ id: Number(r.id), state: invState(sqlite, Number(r.id)), created_at: r.created_at ?? null, analytes: ptInvAnalytesOfRow(r, e) }));
};

/** The live investigation holding each result of the lab (Michael 2026-12-24: the surveyor's printout says which one holds each):
 *  one opened for its analyte, or a grouped one, before one of the whole event; the oldest of those. */
export function ptInvestigationOfResults(sqlite: any, labId: number): Map<number, number> {
  const out = new Map<number, { id: number; rank: number }>();
  for (const r of sqlite.prepare(`SELECT id, result_ids_json, analyte, group_member_ids_json FROM pt_investigations WHERE lab_id = ? AND ${PT_INV_LIVE} ORDER BY id`).all(labId) as any[]) {
    const rank = ptInvScopeOf(r) === "event" ? 1 : 0;
    for (const id of ptInvParseIds(r.result_ids_json)) { const had = out.get(id); if (!had || rank < had.rank) out.set(id, { id: Number(r.id), rank }); }
  }
  return new Map(Array.from(out.entries()).map(([k, v]) => [k, v.id]));
}

const FINDING = "id, finding_number, accreditor, source_type, standard_ref, description, status, pt_analyte, pt_event";
const findingView = (f: any): PtLinkedFinding => ({
  id: Number(f.id), finding_number: f.finding_number ?? null, accreditor: f.accreditor, source_type: f.source_type, standard_ref: f.standard_ref ?? null,
  description: txt(f.description, 300) || null, status: f.status, pt_analyte: f.pt_analyte ?? null, pt_event: f.pt_event ?? null,
});

/** Review rows as the screen and the printout read them, with what each links to (a record since removed says so). */
export function ptReviewsOfRows(sqlite: any, labId: number, rows: any[]): PtEventReview[] {
  const actions = new Map((sqlite.prepare("SELECT ca.id, ca.corrective_action, ca.status, ca.date_initiated, ev.analyte FROM pt_corrective_actions ca LEFT JOIN pt_events ev ON ev.id = ca.event_id WHERE ca.lab_id = ?").all(labId) as any[]).map((c) => [Number(c.id), c]));
  const findings = new Map((sqlite.prepare(`SELECT ${FINDING} FROM findings WHERE lab_id = ?`).all(labId) as any[]).map((f) => [Number(f.id), f]));
  const invs = new Map((sqlite.prepare("SELECT id, created_at, result_ids_json, content_json, analyte, grouped_into_id, ended_at, ended_reason FROM pt_investigations WHERE lab_id = ?").all(labId) as any[]).map((v) => [Number(v.id), v]));
  let events: PtEvent[] | null = null;
  // A linked investigation reads with the analytes it holds; one since grouped into another reads as that one's state, naming it;
  // one since ended says so.
  const linked = (id: number): PtLinkedInvestigation => {
    const v = invs.get(id);
    if (!v) return { id, state: null, created_at: null };
    events ??= ptEventsOfLab(sqlite, labId);
    const into = v.grouped_into_id != null ? Number(v.grouped_into_id) : null;
    return {
      id, state: invState(sqlite, into ?? id), created_at: v.created_at ?? null, grouped_into_id: into, ended: v.ended_at ? (v.ended_reason ?? "ended") : null,
      analytes: ptInvAnalytesOfRow(v, ptEventHolding(events, parse(v.result_ids_json))),
    };
  };
  const reviews: PtEventReview[] = rows.map((r) => ({
    id: Number(r.id), notes: r.notes ?? null, reviewed_by_name: r.reviewed_by_name ?? null, reviewed_at: r.reviewed_at, director_reviewed_at: r.director_reviewed_at ?? null, director_name: r.director_name ?? null,
    // A linked record since removed says so, rather than disappearing from the review.
    corrective_actions: parse(r.corrective_action_ids_json).map((id) => { const c = actions.get(id); return { id, analyte: c?.analyte ?? null, corrective_action: c?.corrective_action ?? null, status: c?.status ?? null, date_initiated: c?.date_initiated ?? null }; }),
    findings: parse(r.finding_ids_json).map((id) => (findings.has(id) ? findingView(findings.get(id)) : { id, finding_number: null, accreditor: null, source_type: null, standard_ref: null, description: null, status: null, pt_analyte: null, pt_event: null })),
    investigations: parse(r.investigation_ids_json).map(linked),
  }));
  return reviews;
}

/** One event's reviews with what each links to, and, for an editor, what can be linked. */
export function ptReviewDetail(sqlite: any, labId: number, e: PtEvent, canEdit: boolean) {
  const events = ptEventsOfLab(sqlite, labId);
  const rows = (sqlite.prepare("SELECT * FROM pt_event_reviews WHERE lab_id = ? ORDER BY id DESC").all(labId) as any[]).filter((r) => ptEventHolding(events, parse(r.result_ids_json))?.key === e.key);
  const reviews = ptReviewsOfRows(sqlite, labId, rows);
  const findings = new Map((sqlite.prepare(`SELECT ${FINDING} FROM findings WHERE lab_id = ?`).all(labId) as any[]).map((f) => [Number(f.id), f]));
  const analytes = new Set(e.analytes.map((a) => a.toLowerCase()));
  // A proficiency testing failure first, then one naming an analyte of this event, then the newest.
  const rank = (f: any) => (f.source_type === "pt_failure" ? 0 : 2) + (analytes.has(String(f.pt_analyte || "").toLowerCase()) ? 0 : 1);
  return {
    reviews, review_token: ptReviewToken(e.results), needs_link: ptNeedsLink(e.results),
    options: canEdit ? { corrective_actions: actionsOf(sqlite, labId, e), investigations: investigationsOf(sqlite, labId, e), findings: Array.from(findings.values()).sort((a, b) => rank(a) - rank(b) || b.id - a.id).slice(0, 200).map(findingView) } : null,
  };
}

/**
 * A review as printed (server/ptReviewPdf.ts): the results it saw, each with the evaluation it saw (by the id it kept), the event's
 * dates as they are now, and where the review stands. An ungraded reason's own words aren't in the review's copy, so they're read
 * from the result as it is now. Moments are shown as the lab's own day and time.
 */
export function ptReviewPrintable(sqlite: any, labId: number, row: any, events: PtEvent[], review?: PtEventReview): PtReviewPrintable {
  const tz = labTimeZoneById(sqlite, labId);
  const event = ptEventHolding(events, parse(row.result_ids_json));
  const r = review ?? ptReviewsOfRows(sqlite, labId, [row])[0];
  let seen: unknown[][] = [];
  try { const v = JSON.parse(row.results_json || "[]"); if (Array.isArray(v)) seen = v; } catch { /* nothing seen */ }
  const evalOf = sqlite.prepare("SELECT * FROM pt_event_evaluations WHERE id = ? AND lab_id = ?");
  const wordsOf = sqlite.prepare("SELECT ungraded_reason_text, pt_sample, result_text, expected_text FROM pt_events WHERE id = ? AND lab_id = ?");
  const heldBy = ptInvestigationOfResults(sqlite, labId);
  const results: PtReviewPrintResult[] = seen.map((x) => {
    const [id, analyte, status, reason, yours, mean, sd, lo, hi, evalId] = x as any[];
    const e = evalId != null ? evalOf.get(Number(evalId), labId) as any : null;
    const w = wordsOf.get(Number(id), labId) as any;
    return {
      analyte: String(analyte ?? ""), status: status as PtStatus, ungraded_reason: reason ?? null,
      ungraded_reason_text: status === "ungraded" ? (w?.ungraded_reason_text ?? null) : null,
      sample: w?.pt_sample ?? null, result_text: w?.result_text ?? null, expected_text: w?.expected_text ?? null,
      your_result: yours ?? null, peer_mean: mean ?? null, peer_sd: sd ?? null, acceptable_low: lo ?? null, acceptable_high: hi ?? null,
      evaluation: e ? { conclusion: e.conclusion, method: e.method, method_notes: e.method_notes ?? null, acceptance_criteria: e.acceptance_criteria, result_summary: e.result_summary ?? null, performed_date: e.performed_date, recorded_by_name: e.recorded_by_name ?? null } : null,
      // The live investigation holding this result now (one per failing analyte, or a grouped one), or null.
      investigation_id: heldBy.get(Number(id)) ?? null,
    };
  });
  const standing: PtReviewPrintable["standing"] = !event ? "event_gone" : event.review.id !== Number(row.id) ? "earlier" : event.review.state === "reviewed" ? "current" : "changed";
  return {
    review_id: Number(row.id), program_label: row.program_label ?? event?.program ?? null, event_label: row.event_label ?? event?.name ?? null,
    event_date: event?.event_date ?? null, due_date: event?.due_date ?? null, submitted_date: event?.submitted_date ?? null, submission: event?.submission ?? null,
    results, review: r, imported: event?.imported ?? null, reviewed_when: labLocalDate(row.reviewed_at, true, tz), director_when: row.director_reviewed_at ? labLocalDate(row.director_reviewed_at, true, tz) : null, standing,
  };
}

export function registerPtReviewRoutes(app: Express, deps: PtDeps) {
  const { sqlite, authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit, hasPTAccess } = deps;
  const edit = [authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit("veritapt")];
  const plan = (req: any, res: any) => {
    if (hasPTAccess(req.user, req.scope?.lab)) return true;
    res.status(403).json({ error: "VeritaPT™ subscription required" });
    return false;
  };
  const nameOf = (userId: number) => (sqlite().prepare("SELECT name FROM users WHERE id = ?").get(userId) as any)?.name ?? null;
  const CHANGED = { error: "A result of this event changed after you opened it. Read it again, then record the review.", code: "EVENT_CHANGED" };
  const read = [authMiddleware, labScopeMiddleware];
  const notStaff = (req: any, res: any) => {
    if (ptStaffOwn(sqlite(), req) === null) return true;
    res.status(403).json({ error: "A staff login can't print the laboratory's proficiency testing reviews.", code: "STAFF_OWN_ONLY" });
    return false;
  };
  const lab = (req: any) => ({ labName: req.scope.lab?.lab_name || null, clia: req.scope.lab?.clia_number || null });
  // The printout goes through the shared token store, as every PDF here (GET /api/pdf/:token).
  const printed = async (req: any, res: any, printables: PtReviewPrintable[], cover: string | null, filename: string) => {
    try {
      const { generatePtReviewPDF } = await import("./ptReviewPdf");
      const { storePdfToken } = await import("./pdfTokens");
      const pdf = await generatePtReviewPDF(printables, lab(req), cover, deps.licenseCtxFromReq(req, "VeritaPT™"));
      res.json({ token: storePdfToken(pdf, filename), filename, count: printables.length });
    } catch (err: any) {
      console.error("[pt/event-reviews/pdf] failed:", err?.message || err);
      res.status(500).json({ error: "PDF generation failed" });
    }
  };

  // Every review of the events the list's filters show (program, analyte, department, status, event dates), newest event first
  // and each event's reviews newest first, one page set each, for a surveyor.
  app.get("/api/labs/:labId/pt/event-reviews/pdf", ...read, async (req: any, res: any) => {
    if (!plan(req, res) || !notStaff(req, res)) return;
    const labId = req.scope.labId, f = filtersOf(req.query);
    // A test import batch's events aren't in the bundle (server/ptCounted.ts); one review still prints from its event.
    const events = ptCountedEventsOfLab(sqlite(), labId);
    const shown = sortPtEvents(filterPtEvents(events, f), "date", "desc");
    const rows = sqlite().prepare("SELECT * FROM pt_event_reviews WHERE lab_id = ? ORDER BY id DESC").all(labId) as any[];
    const byKey = new Map<string, any[]>();
    for (const r of rows) { const e = ptEventHolding(events, parse(r.result_ids_json)); if (e) byKey.set(e.key, [...(byKey.get(e.key) ?? []), r]); }
    const picked = shown.flatMap((e) => byKey.get(e.key) ?? []);
    const reviews = new Map(ptReviewsOfRows(sqlite(), labId, picked).map((v) => [v.id, v]));
    const printables = picked.map((r) => ptReviewPrintable(sqlite(), labId, r, events, reviews.get(Number(r.id))));
    const program = f.program ? (ptPrograms(sqlite(), labId).list.find((p) => p.key === f.program)?.label ?? f.program) : "all programs";
    const also = [f.analyte && `analyte ${f.analyte}`, f.department && `department ${f.department}`, f.status && `status ${f.status.replace(/_/g, " ")}`].filter(Boolean).join(", ");
    const nEvents = new Set(printables.map((p) => `${p.program_label}|${p.event_label}|${p.event_date}`)).size;
    const cover = `Proficiency testing event reviews: event dates ${f.from || "any"} to ${f.to || "any"}, ${program}${also ? `, ${also}` : ""}. ${printables.length} ${printables.length === 1 ? "review" : "reviews"} of ${nEvents} ${nEvents === 1 ? "event" : "events"}. Printed ${ptToday(sqlite(), labId)}.`;
    await printed(req, res, printables, cover, `VeritaPT_Event_Reviews_${ptToday(sqlite(), labId)}.pdf`);
  });

  // One review as recorded.
  app.get("/api/labs/:labId/pt/event-reviews/:id/pdf", ...read, async (req: any, res: any) => {
    if (!plan(req, res) || !notStaff(req, res)) return;
    const labId = req.scope.labId;
    const row = sqlite().prepare("SELECT * FROM pt_event_reviews WHERE id = ? AND lab_id = ?").get(Number(req.params.id), labId) as any;
    if (!row) return res.status(404).json({ error: "Review not found" });
    await printed(req, res, [ptReviewPrintable(sqlite(), labId, row, ptEventsOfLab(sqlite(), labId))], null, `VeritaPT_Event_Review_${row.id}.pdf`);
  });

  app.post("/api/labs/:labId/pt/event-reviews", ...edit, (req: any, res: any) => {
    if (!plan(req, res)) return;
    const labId = req.scope.labId, b = req.body ?? {};
    const event = ptEventOfResult(sqlite(), labId, b.result_id);
    if (!event) return res.status(404).json({ error: "Event not found" });
    if (event.counts.not_graded > 0) return res.status(409).json({ error: "Record the status of every result first: some are not yet graded.", code: "NOT_GRADED" });
    if (b.review_token !== ptReviewToken(event.results)) return res.status(409).json(CHANGED);
    const actions = ids(b.corrective_action_ids), findings = ids(b.finding_ids), investigations = ids(b.investigation_ids), offered = new Set(actionsOf(sqlite(), labId, event).map((c) => c.id));
    const offeredInv = new Set(investigationsOf(sqlite(), labId, event).map((v) => v.id));
    if (investigations.some((id) => !offeredInv.has(id))) return res.status(400).json({ error: "Link a PT investigation of this event." });
    if (actions.some((id) => !offered.has(id))) return res.status(400).json({ error: "Link a corrective action of this event." });
    if (findings.some((id) => !sqlite().prepare("SELECT 1 FROM findings WHERE id = ? AND lab_id = ?").get(id, labId))) return res.status(400).json({ error: "Link a VeritaResponse™ finding of this laboratory." });
    if (ptNeedsLink(event.results) && !actions.length && !findings.length && !investigations.length) {
      return res.status(400).json({ error: "This event has an unacceptable result, or an ungraded one without an acceptable evaluation. Link its corrective action or investigation.", code: "LINK_REQUIRED" });
    }
    const row = {
      lab_id: labId, result_ids_json: JSON.stringify(event.results.map((r) => r.id).sort((x, y) => x - y)), results_json: JSON.stringify(seenOf(event.results)),
      event_label: event.name, program_label: event.program, notes: txt(b.notes) || null, corrective_action_ids_json: JSON.stringify(actions), finding_ids_json: JSON.stringify(findings), investigation_ids_json: JSON.stringify(investigations),
      reviewed_by_user_id: req.userId, reviewed_by_name: nameOf(req.userId), reviewed_at: new Date().toISOString(),
    };
    const keys = Object.keys(row);
    const id = Number(sqlite().prepare(`INSERT INTO pt_event_reviews (${keys.join(", ")}) VALUES (${keys.map((k) => `@${k}`).join(", ")})`).run(row).lastInsertRowid);
    ptAudit(req, "create", "pt_event_review", id, `${event.program}, ${event.name}`, event.review.id ? { earlier_review_id: event.review.id, state: event.review.state } : null, row);
    res.status(201).json({ id });
  });

  app.post("/api/labs/:labId/pt/event-reviews/:id/director-review", ...edit, (req: any, res: any) => {
    if (!plan(req, res)) return;
    const labId = req.scope.labId;
    const row = sqlite().prepare("SELECT * FROM pt_event_reviews WHERE id = ? AND lab_id = ?").get(Number(req.params.id), labId) as any;
    if (!row) return res.status(404).json({ error: "Review not found" });
    if (row.director_reviewed_at) return res.status(409).json({ error: "The laboratory director or designee review is already recorded.", code: "ALREADY_REVIEWED" });
    const event = ptEventHolding(ptEventsOfLab(sqlite(), labId), parse(row.result_ids_json));
    if (!event || event.review.id !== Number(row.id) || event.review.state !== "reviewed") return res.status(409).json(CHANGED);
    const after = { director_reviewed_at: new Date().toISOString(), director_id: req.userId, director_name: nameOf(req.userId) };
    const n = sqlite().prepare("UPDATE pt_event_reviews SET director_reviewed_at = @director_reviewed_at, director_id = @director_id, director_name = @director_name WHERE id = @id AND director_reviewed_at IS NULL").run({ ...after, id: row.id }).changes;
    if (!n) return res.status(409).json({ error: "The laboratory director or designee review is already recorded.", code: "ALREADY_REVIEWED" });
    ptAudit(req, "update", "pt_event_review", row.id, `${row.program_label}, ${row.event_label}: laboratory director or designee review`, { director_reviewed_at: null, director_id: null }, after);
    res.json({ ok: true, ...after });
  });
}
