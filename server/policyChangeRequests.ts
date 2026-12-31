// server/policyChangeRequests.ts
//
// VeritaDC change requests (B31, owner direction 2026-12-07). The answer to "Describe the system's change control process for
// documents" ended "There is no separate change request form." Now anyone who reads a document can ask for a change, and the
// request is tracked to the version that closes it:
//
//   1. Ask. On an approved document (approved or review-overdue, or a revision in progress over a recorded approved version: the
//      version a Staff login reads, server/policyApprovedVersion.ts), any member of the lab who can read it asks: what should
//      change and why, optionally the section. A Staff login and a reviewer on a view-only seat included (authMiddleware lets this
//      one write through its view-only gate). Text that looks like patient information is refused (shared/phiPatterns.ts
//      detectPhi, 400 PHI_REFUSED), as VeritaDC's other free text is. One person makes at most CHANGE_REQUESTS_PER_DAY in any 24
//      hours. The document's owner and the editors who can edit that document (VeritaDC edit, and an editor limited to chosen
//      manuals only when the document is in them) are emailed, each with an active login in the lab (policyNotices.ts
//      activeLogin, never a Veritas support account), the person who asked left out.
//   2. Work it. An editor who can edit the document accepts or declines it (a reason is required to decline). A new version can
//      say which requests it answers (the version upload's `answers_requests`); an open one it answers is accepted by that. When
//      that version is approved (recordApprovalDecision's last step in routes.ts calls closeRequestsAnsweredBy) the requests it
//      answers are Done. The person who asked is emailed when their request is accepted, declined or done.
//   3. Who sees what. A Staff login, a view-only seat and any other reader without VeritaDC edit sees only their own requests,
//      without the name of whoever decided. An editor sees every request on the documents they can edit, and their own; an
//      editor limited to chosen manuals sees those manuals' requests. Veritas support reads every request and can't ask or act
//      (vlsSupport.ts refuses the writes, and each write here refuses too).
//   4. Every change writes VeritaDC's own audit row on the document (policy_audit_log, who, when, before and after), so the
//      document's audit trail shows the request, the decision, the version that answers it and its close.
//
// Emails go through readSignMailer (server/policyReadSign.ts), VeritaDC's one Resend sender, after the request has answered, and a
// failed send never fails the request. Tests swap changeRequestMailer.send and await changeRequestMailIdle().

import { detectPhi } from "@shared/phiPatterns";
import {
  CHANGE_REQUEST_CODES as CODES, CHANGE_REQUEST_MESSAGES as MSG, CHANGE_REQUEST_REASON_MAX, CHANGE_REQUEST_REASON_MIN,
  CHANGE_REQUEST_SECTION_MAX, CHANGE_REQUEST_WHAT_MAX, CHANGE_REQUEST_WHY_MAX, CHANGE_REQUESTS_PER_DAY, isChangeRequestStatus,
  parseAnswerIds, type ChangeRequestStatus,
} from "@shared/policyChangeRequests";
import { manualsUnder } from "@shared/dcManualLimit";
import { versionLabel } from "@shared/policyVersion";
import { priorSystemNameHidden } from "./priorSystemName";
import { approvedReadVersionId } from "./policyApprovedVersion";
import { writeAuditLog } from "./veritapolicyApproval";
import { readSignMailer } from "./policyReadSign";
import { activeLogin } from "./policyNotices";
import { staffOwnScope } from "./competencySelfEntry";
import { dcManualLimitFor, inLimit, type ManualLimit } from "./dcManualLimit";
import { moduleEditInLab } from "./labAccessGuard";
import { labTimeZoneById, labToday } from "./dateLocal";

type Sqlite = any;

// ── Mail ─────────────────────────────────────────────────────────────────────

export interface ChangeRequestMessage { to: string; subject: string; html: string }

/** The sender. Swapped by the integration test, which reads what would go out. */
export const changeRequestMailer = {
  pauseMs: 600,
  send: (message: ChangeRequestMessage): Promise<void> => readSignMailer.send(message),
};

let mailQueue: Promise<void> = Promise.resolve();
/** Resolves once every email queued so far has been tried. */
export function changeRequestMailIdle(): Promise<void> {
  return mailQueue;
}

function sendLater(sqlite: Sqlite, audit: { labId: number; documentId: number; userId: number; requestNumber: number; to: "editors" | "requester" }, messages: ChangeRequestMessage[]): void {
  if (!messages.length) return;
  mailQueue = mailQueue.then(async () => {
    let sent = 0, failed = 0;
    for (let i = 0; i < messages.length; i++) {
      if (i > 0 && changeRequestMailer.pauseMs) await new Promise((done) => setTimeout(done, changeRequestMailer.pauseMs));
      try {
        await changeRequestMailer.send(messages[i]);
        sent += 1;
      } catch (err: any) {
        failed += 1;
        console.error("[dc change request] email not sent:", err?.message || err);
      }
    }
    writeAuditLog(sqlite, { labId: audit.labId, documentId: audit.documentId, userId: audit.userId, action: "change_request_emailed", details: { request_number: audit.requestNumber, to: audit.to, sent, failed } });
  }).catch((err: any) => console.error("[dc change request] mail queue:", err?.message || err));
}

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const paragraph = (s: unknown) => esc(s).replace(/\n/g, "<br>");
const oneLine = (s: unknown, max = 160) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > max ? `${t.slice(0, max - 3).trimEnd()}...` : t; };
const baseUrl = () => process.env.FRONTEND_URL || "https://www.veritaslabservices.com";
const listLink = (labId: number) => `${baseUrl()}/labs/${labId}/veritapolicy-app/change-requests`;
const docName = (d: { doc_number?: string | null; title: string }) => `${d.doc_number ? `${d.doc_number} ` : ""}${d.title}`;
const usDay = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split("-").map(Number); return `${m}/${d}/${y}`; };
const labNameOf = (sqlite: Sqlite, labId: number) => ((sqlite.prepare("SELECT lab_name FROM labs WHERE id = ?").get(labId) as any)?.lab_name as string) || "Your lab";

// ── Who is reading ───────────────────────────────────────────────────────────

export interface Viewer {
  userId: number;
  labId: number;
  /** Veritas support: reads every request, asks and acts on none. */
  support: boolean;
  /** A Staff login limited to their own (staffOwnScope). */
  staff: boolean;
  /** VeritaDC edit in this lab. */
  edits: boolean;
  /** An editor limited to chosen manuals (B17), or null. */
  limit: ManualLimit | null;
  /** The lab's organization hides a PolicyStat record's prior system name (server/priorSystemName.ts). */
  hidePrior?: boolean;
}

export function viewerFor(sqlite: Sqlite, req: any): Viewer {
  const labId = Number(req.scope.labId), userId = Number(req.userId);
  const support = !!req.scope?.viaVlsSupport;
  const staff = !support && !!staffOwnScope(sqlite, userId, labId, "veritapolicy");
  const edits = !support && !staff && moduleEditInLab(sqlite, labId, userId, "veritapolicy");
  return { userId, labId, support, staff, edits, limit: edits ? dcManualLimitFor(sqlite, userId, labId) : null, hidePrior: priorSystemNameHidden(sqlite, labId) };
}

/** Whether this person works requests on a document in this manual: VeritaDC edit, inside their manuals when limited. */
export const worksOn = (v: Viewer, manualId: number | null | undefined): boolean => v.edits && (!v.limit || inLimit(v.limit, manualId));
/** Whether this person reads everyone's requests on a document in this manual. */
const seesAllOn = (v: Viewer, manualId: number | null | undefined): boolean => v.support || worksOn(v, manualId);

// ── The rows ─────────────────────────────────────────────────────────────────

const ROW_SQL = `
  SELECT r.id, r.number, r.document_id, r.version_id, r.section, r.what, r.why, r.requested_by, r.requester_name, r.via_staff_login,
         r.status, r.decided_by, r.decided_at, r.decision_note, r.answered_by_version_id, r.answered_at, r.done_at, r.created_at,
         d.title, d.doc_number, d.manual_id, d.status AS doc_status, d.archived_at AS doc_archived_at, d.current_version_id,
         d.approved_version_id, m.name AS manual_name,
         av.version_number AS av_number, av.version_major AS av_major, av.version_minor AS av_minor,
         rv.version_number AS rv_number, rv.version_major AS rv_major, rv.version_minor AS rv_minor,
         du.name AS decider_name, du.email AS decider_email
    FROM policy_change_requests r
    JOIN policy_documents d ON d.id = r.document_id AND d.lab_id = r.lab_id
    LEFT JOIN policy_manuals m ON m.id = d.manual_id
    LEFT JOIN policy_versions av ON av.id = r.answered_by_version_id AND av.document_id = r.document_id
    LEFT JOIN policy_versions rv ON rv.id = r.version_id AND rv.document_id = r.document_id
    LEFT JOIN users du ON du.id = r.decided_by`;

type AnswerState = "draft" | "in_review" | "approved" | "replaced";

/** Where the version that answers a request stands: still a draft or in review, approved, or replaced by a later version first. */
function answerState(r: any): AnswerState {
  if (r.status === "done") return "approved";
  const vid = r.answered_by_version_id;
  if (vid === r.current_version_id && (r.doc_status === "draft" || r.doc_status === "in_review")) return r.doc_status;
  if (vid === r.current_version_id || vid === r.approved_version_id) return "approved";
  return "replaced";
}

function itemFor(v: Viewer, r: any) {
  const all = seesAllOn(v, r.manual_id);
  const mine = r.requested_by === v.userId;
  return {
    id: r.id,
    number: r.number,
    document: {
      id: r.document_id, title: r.title, doc_number: r.doc_number ?? null, manual_id: r.manual_id ?? null, manual_name: r.manual_name ?? null,
      archived: !!r.doc_archived_at, status: r.doc_status,
    },
    section: r.section ?? null,
    what: r.what,
    why: r.why,
    status: r.status as ChangeRequestStatus,
    mine,
    requester_name: all || mine ? r.requester_name ?? null : null,
    via_staff_login: r.via_staff_login === 1,
    asked_on_version: r.rv_number != null ? versionLabel({ version_number: r.rv_number, version_major: r.rv_major, version_minor: r.rv_minor }, !!v.hidePrior) : null,
    created_at: r.created_at,
    decided_at: r.decided_at ?? null,
    decision_note: r.decision_note ?? null,
    // Who decided is a coworker's name: only for those who read everyone's requests on the document.
    decided_by_name: all && r.decided_by != null ? r.decider_name || r.decider_email || null : null,
    answer: r.answered_by_version_id != null && r.av_number != null
      ? { version_id: r.answered_by_version_id, version_label: versionLabel({ version_number: r.av_number, version_major: r.av_major, version_minor: r.av_minor }, !!v.hidePrior), state: answerState(r), answered_at: r.answered_at ?? null }
      : null,
    done_at: r.done_at ?? null,
    can_act: worksOn(v, r.manual_id) && !r.doc_archived_at && (r.status === "open" || r.status === "accepted"),
  };
}

export type ChangeRequestItem = ReturnType<typeof itemFor>;

/**
 * The requests this person may read in this lab, newest first, with counts by status before the status filter. Filters: a status,
 * a manual (and its sub-manuals), a document.
 */
export function listFor(sqlite: Sqlite, v: Viewer, filters: { status?: unknown; manualId?: unknown; documentId?: unknown }) {
  const where = ["r.lab_id = ?"], args: unknown[] = [v.labId];
  const docId = Number(filters.documentId);
  if (filters.documentId != null && filters.documentId !== "" && Number.isInteger(docId) && docId > 0) { where.push("r.document_id = ?"); args.push(docId); }
  const rows = (sqlite.prepare(`${ROW_SQL} WHERE ${where.join(" AND ")} ORDER BY r.id DESC LIMIT 5000`).all(...args) as any[])
    .filter((r) => r.requested_by === v.userId || seesAllOn(v, r.manual_id));
  let shown = rows;
  const manualId = Number(filters.manualId);
  if (filters.manualId != null && filters.manualId !== "" && Number.isInteger(manualId) && manualId > 0) {
    const manuals = sqlite.prepare("SELECT id, parent_id FROM policy_manuals WHERE lab_id = ?").all(v.labId) as Array<{ id: number; parent_id: number | null }>;
    const under = manualsUnder(manuals, [manualId]);
    shown = shown.filter((r) => r.manual_id != null && under.has(r.manual_id));
  }
  const counts: Record<ChangeRequestStatus, number> = { open: 0, accepted: 0, declined: 0, done: 0 };
  for (const r of shown) if (isChangeRequestStatus(r.status)) counts[r.status as ChangeRequestStatus] += 1;
  if (isChangeRequestStatus(filters.status)) shown = shown.filter((r) => r.status === filters.status);
  // What the filters can offer: the manuals and documents of the requests this person reads.
  const manualsSeen = new Map<number, string>(), docsSeen = new Map<number, string>();
  for (const r of rows) {
    if (r.manual_id != null && r.manual_name) manualsSeen.set(r.manual_id, r.manual_name);
    docsSeen.set(r.document_id, docName(r));
  }
  return {
    requests: shown.map((r) => itemFor(v, r)),
    counts,
    manuals: [...manualsSeen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
    documents: [...docsSeen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** What a document's own panel needs: whether this person may ask, and whether they work its requests. Null for a document they can't read. */
export function documentFor(sqlite: Sqlite, v: Viewer, documentId: unknown) {
  const id = Number(documentId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const d = sqlite.prepare(
    "SELECT id, title, doc_number, manual_id, status, archived_at, current_version_id, approved_version_id FROM policy_documents WHERE id = ? AND lab_id = ?"
  ).get(id, v.labId) as any;
  if (!d) return null;
  const readVersion = approvedReadVersionId(d);
  const works = worksOn(v, d.manual_id);
  // Someone who reads only approved procedures doesn't learn about a draft or retired document here.
  if (readVersion == null && !works && !v.support) return null;
  const rv = readVersion != null ? sqlite.prepare("SELECT version_number, version_major, version_minor FROM policy_versions WHERE id = ?").get(readVersion) as any : null;
  return {
    id: d.id,
    title: d.title,
    doc_number: d.doc_number ?? null,
    status: d.status,
    can_ask: readVersion != null && !v.support,
    ask_refusal: v.support ? MSG.supportCannotAct : readVersion == null ? MSG.notApproved : null,
    approved_version: rv ? versionLabel(rv, !!v.hidePrior) : null,
    can_work: works && !d.archived_at,
  };
}

// ── Asking ───────────────────────────────────────────────────────────────────

type Refusal = { status: number; body: { error: string; code?: string; matched?: string[] } };

/** Free text as stored: Windows line ends made plain, control characters but newline and tab dropped, at most one blank line. */
function cleanText(raw: unknown): string {
  return String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
const cleanLine = (raw: unknown): string => String(raw ?? "").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();

export function cleanAsk(body: any): { what: string; why: string; section: string | null } | Refusal {
  const what = cleanText(body?.what), why = cleanText(body?.why), section = cleanLine(body?.section);
  if (!what) return { status: 400, body: { error: MSG.whatRequired, code: CODES.whatRequired } };
  if (!why) return { status: 400, body: { error: MSG.whyRequired, code: CODES.whyRequired } };
  if (what.length > CHANGE_REQUEST_WHAT_MAX) return { status: 400, body: { error: `Keep what should change to ${CHANGE_REQUEST_WHAT_MAX} characters.`, code: CODES.tooLong } };
  if (why.length > CHANGE_REQUEST_WHY_MAX) return { status: 400, body: { error: `Keep why to ${CHANGE_REQUEST_WHY_MAX} characters.`, code: CODES.tooLong } };
  if (section.length > CHANGE_REQUEST_SECTION_MAX) return { status: 400, body: { error: `Keep the section to ${CHANGE_REQUEST_SECTION_MAX} characters.`, code: CODES.tooLong } };
  const phi = detectPhi(`${what}\n${why}\n${section}`);
  if (phi.length) return { status: 400, body: { error: MSG.phi, code: CODES.phi, matched: phi } };
  return { what, why, section: section || null };
}

/** The document's owner and everyone who can edit it, with an active login in the lab, the person who asked left out. */
export function editorRecipients(sqlite: Sqlite, labId: number, doc: { owner_user_id: number | null; manual_id: number | null }, askerId: number) {
  const ids = (sqlite.prepare(
    `SELECT owner_user_id AS id FROM labs WHERE id = @lab
     UNION SELECT user_id FROM lab_members WHERE lab_id = @lab AND status = 'active'
     UNION SELECT seat_user_id FROM user_seats WHERE lab_id = @lab AND status = 'active' AND seat_user_id IS NOT NULL`
  ).all({ lab: labId }) as any[]).map((r) => Number(r.id)).filter((n) => Number.isInteger(n) && n > 0);
  const editsIt = (userId: number) => {
    if (!moduleEditInLab(sqlite, labId, userId, "veritapolicy")) return false;
    const limit = dcManualLimitFor(sqlite, userId, labId);
    return !limit || inLimit(limit, doc.manual_id);
  };
  const out = new Map<string, { userId: number; email: string; name: string | null }>();
  const add = (userId: number | null | undefined) => {
    if (userId == null || userId === askerId) return;
    const who = activeLogin(sqlite, labId, userId);
    if (who && !out.has(who.email.toLowerCase())) out.set(who.email.toLowerCase(), who);
  };
  add(doc.owner_user_id);
  for (const id of ids) if (editsIt(id)) add(id);
  return [...out.values()];
}

export function submitRequest(sqlite: Sqlite, req: any): { status: number; body: any } {
  if (req.scope?.viaVlsSupport) return { status: 403, body: { error: MSG.supportCannotAct, code: CODES.supportCannotAct } };
  const labId = Number(req.scope.labId), userId = Number(req.userId);
  const doc = sqlite.prepare(
    "SELECT id, title, doc_number, manual_id, owner_user_id, status, archived_at, current_version_id, approved_version_id FROM policy_documents WHERE id = ? AND lab_id = ?"
  ).get(Number(req.params.id), labId) as any;
  if (!doc) return { status: 404, body: { error: "Not found" } };
  const readVersion = approvedReadVersionId(doc);
  if (readVersion == null) return { status: 409, body: { error: MSG.notApproved, code: CODES.notApproved } };
  const ask = cleanAsk(req.body);
  if ("status" in ask) return ask;
  const recent = (sqlite.prepare("SELECT COUNT(*) AS n FROM policy_change_requests WHERE requested_by = ? AND created_at > datetime('now', '-1 day')").get(userId) as any).n;
  if (Number(recent) >= CHANGE_REQUESTS_PER_DAY) return { status: 429, body: { error: MSG.rateLimited, code: CODES.rateLimited } };
  const me = sqlite.prepare("SELECT name, email FROM users WHERE id = ?").get(userId) as any;
  const requesterName = (me?.name && String(me.name).trim()) || me?.email || `User ${userId}`;
  const viaStaff = staffOwnScope(sqlite, userId, labId, "veritapolicy") ? 1 : 0;
  const made = sqlite.transaction(() => {
    const number = Number((sqlite.prepare("SELECT COALESCE(MAX(number), 0) + 1 AS n FROM policy_change_requests WHERE lab_id = ?").get(labId) as any).n);
    const id = Number(sqlite.prepare(
      `INSERT INTO policy_change_requests (lab_id, document_id, number, version_id, section, what, why, requested_by, requester_name, via_staff_login, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')`
    ).run(labId, doc.id, number, readVersion, ask.section, ask.what, ask.why, userId, requesterName, viaStaff).lastInsertRowid);
    writeAuditLog(sqlite, {
      labId, documentId: doc.id, userId, action: "change_request_submitted",
      details: { request_number: number, request_id: id, section: ask.section, before: null, after: { status: "open", what: ask.what, why: ask.why, section: ask.section, version_id: readVersion }, via_staff_login: viaStaff === 1 },
      ipAddress: req.ip, userAgent: req.headers?.["user-agent"],
    });
    return { id, number };
  })();
  const labName = labNameOf(sqlite, labId);
  const messages = editorRecipients(sqlite, labId, doc, userId).map((r) => ({
    to: r.email,
    subject: `${labName}: change request ${made.number} on ${oneLine(docName(doc), 120)}`,
    html: `<div>${esc(requesterName)} asked for a change to ${esc(docName(doc))}${ask.section ? `, ${esc(ask.section)}` : ""}.</div><div><br></div>`
      + `<div><b>What should change</b></div><div>${paragraph(ask.what)}</div><div><br></div>`
      + `<div><b>Why</b></div><div>${paragraph(ask.why)}</div><div><br></div>`
      + `<div><a href="${listLink(labId)}">Open the change requests in VeritaDC&trade;</a></div><div><br></div>`
      + `<div>You get this email because you own this document or can edit it in VeritaDC&trade;.</div>`,
  }));
  sendLater(sqlite, { labId, documentId: doc.id, userId, requestNumber: made.number, to: "editors" }, messages);
  return { status: 201, body: { id: made.id, number: made.number, status: "open", emailed: messages.length } };
}

// ── Deciding ─────────────────────────────────────────────────────────────────

const REQUEST_SQL = `SELECT r.*, d.title, d.doc_number, d.manual_id, d.archived_at AS doc_archived_at
  FROM policy_change_requests r JOIN policy_documents d ON d.id = r.document_id AND d.lab_id = r.lab_id
  WHERE r.id = ? AND r.document_id = ? AND r.lab_id = ?`;

function requestOf(sqlite: Sqlite, req: any): any {
  return sqlite.prepare(REQUEST_SQL).get(Number(req.params.requestId), Number(req.params.id), Number(req.scope.labId));
}

function tellRequester(sqlite: Sqlite, r: any, actorId: number, subjectEnd: string, lines: string[]): void {
  if (r.requested_by === actorId) return; // deciding on your own request: nothing to tell
  const who = activeLogin(sqlite, r.lab_id, r.requested_by);
  if (!who) return;
  const labName = labNameOf(sqlite, r.lab_id);
  sendLater(sqlite, { labId: r.lab_id, documentId: r.document_id, userId: actorId, requestNumber: r.number, to: "requester" }, [{
    to: who.email,
    subject: `${labName}: your change request on ${oneLine(docName(r), 120)} ${subjectEnd}`,
    html: lines.map((l) => `<div>${l}</div><div><br></div>`).join("")
      + `<div>You asked: ${esc(oneLine(r.what))}</div><div><br></div>`
      + `<div><a href="${listLink(r.lab_id)}">See your change requests in VeritaDC&trade;</a></div>`,
  }]);
}

const decidedRefusal = (r: any): Refusal => ({
  status: 409,
  body: { error: `Change request ${r.number} is ${r.status === "done" ? "done" : r.status} already. Reload to see where it stands.`, code: CODES.moved },
});

export function acceptRequest(sqlite: Sqlite, req: any): { status: number; body: any } {
  if (req.scope?.viaVlsSupport) return { status: 403, body: { error: MSG.supportCannotAct, code: CODES.supportCannotAct } };
  const r = requestOf(sqlite, req);
  if (!r) return { status: 404, body: { error: "That change request isn't in this lab." } };
  if (r.doc_archived_at) return { status: 409, body: { error: "This document is archived.", code: CODES.moved } };
  if (r.status !== "open") return decidedRefusal(r);
  const note = cleanText(req.body?.note);
  if (note.length > CHANGE_REQUEST_REASON_MAX) return { status: 400, body: { error: `Keep the note to ${CHANGE_REQUEST_REASON_MAX} characters.`, code: CODES.tooLong } };
  const phi = detectPhi(note);
  if (phi.length) return { status: 400, body: { error: MSG.phi, code: CODES.phi, matched: phi } };
  const userId = Number(req.userId);
  const changed = sqlite.prepare(
    "UPDATE policy_change_requests SET status = 'accepted', decided_by = ?, decided_at = datetime('now'), decision_note = ?, updated_at = datetime('now') WHERE id = ? AND status = 'open'"
  ).run(userId, note || null, r.id).changes;
  if (!changed) return decidedRefusal({ ...r, status: "decided" });
  writeAuditLog(sqlite, {
    labId: r.lab_id, documentId: r.document_id, userId, action: "change_request_accepted",
    details: { request_number: r.number, request_id: r.id, note: note || null, before: { status: "open" }, after: { status: "accepted", note: note || null } },
    ipAddress: req.ip, userAgent: req.headers?.["user-agent"],
  });
  tellRequester(sqlite, r, userId, "was accepted", [
    `Your change request ${r.number} on ${esc(docName(r))} was accepted.`,
    ...(note ? [`Note: ${paragraph(note)}`] : []),
    "You will get another email when the version that answers it is approved.",
  ]);
  return { status: 200, body: { ok: true, status: "accepted" } };
}

export function declineRequest(sqlite: Sqlite, req: any): { status: number; body: any } {
  if (req.scope?.viaVlsSupport) return { status: 403, body: { error: MSG.supportCannotAct, code: CODES.supportCannotAct } };
  const r = requestOf(sqlite, req);
  if (!r) return { status: 404, body: { error: "That change request isn't in this lab." } };
  if (r.status !== "open" && r.status !== "accepted") return decidedRefusal(r);
  const reason = cleanText(req.body?.reason);
  if (reason.length < CHANGE_REQUEST_REASON_MIN) return { status: 400, body: { error: MSG.reasonRequired, code: CODES.reasonRequired } };
  if (reason.length > CHANGE_REQUEST_REASON_MAX) return { status: 400, body: { error: `Keep the reason to ${CHANGE_REQUEST_REASON_MAX} characters.`, code: CODES.tooLong } };
  const phi = detectPhi(reason);
  if (phi.length) return { status: 400, body: { error: MSG.phi, code: CODES.phi, matched: phi } };
  const userId = Number(req.userId);
  const changed = sqlite.prepare(
    `UPDATE policy_change_requests SET status = 'declined', decided_by = ?, decided_at = datetime('now'), decision_note = ?,
            answered_by_version_id = NULL, answered_at = NULL, answered_by = NULL, updated_at = datetime('now')
      WHERE id = ? AND status = ?`
  ).run(userId, reason, r.id, r.status).changes;
  if (!changed) return decidedRefusal({ ...r, status: "decided" });
  writeAuditLog(sqlite, {
    labId: r.lab_id, documentId: r.document_id, userId, action: "change_request_declined",
    details: { request_number: r.number, request_id: r.id, reason, before: { status: r.status, answered_by_version_id: r.answered_by_version_id ?? null }, after: { status: "declined", reason } },
    ipAddress: req.ip, userAgent: req.headers?.["user-agent"],
  });
  tellRequester(sqlite, r, userId, "was declined", [
    `Your change request ${r.number} on ${esc(docName(r))} was declined.`,
    `Reason: ${paragraph(reason)}`,
  ]);
  return { status: 200, body: { ok: true, status: "declined" } };
}

// ── A version answers requests ───────────────────────────────────────────────

/**
 * The requests a version upload says it answers (multipart `answers_requests`: a JSON array or a comma list of request ids),
 * checked before anything is written: each one must be this document's, open or accepted.
 */
export function answersFor(sqlite: Sqlite, labId: number, documentId: number, raw: unknown): { ids: number[] } | Refusal {
  const ids = parseAnswerIds(raw);
  if (ids === null) return { status: 400, body: { error: "The change requests this version answers aren't readable. Pick them again.", code: CODES.badAnswers } };
  for (const id of ids) {
    const r = sqlite.prepare("SELECT number, status FROM policy_change_requests WHERE id = ? AND document_id = ? AND lab_id = ?").get(id, documentId, labId) as any;
    if (!r) return { status: 400, body: { error: "One of the change requests isn't on this document.", code: CODES.badAnswers } };
    if (r.status !== "open" && r.status !== "accepted") return { status: 409, body: { error: `Change request ${r.number} is ${r.status} already, so a new version can't answer it. Reload and pick again.`, code: CODES.badAnswers } };
  }
  return { ids };
}

/** Record that a new version answers these requests. An open one is accepted by it, and its asker is told. */
export function answerWithVersion(sqlite: Sqlite, o: { labId: number; documentId: number; versionId: number; versionLabel: string; userId: number; ids: number[]; ip?: string | null; userAgent?: string | null }): number {
  let n = 0;
  for (const id of o.ids) {
    const r = sqlite.prepare(`${REQUEST_SQL}`).get(id, o.documentId, o.labId) as any;
    if (!r || (r.status !== "open" && r.status !== "accepted")) continue;
    const accepting = r.status === "open";
    sqlite.prepare(
      `UPDATE policy_change_requests SET status = 'accepted',
              decided_by = CASE WHEN status = 'open' THEN @user ELSE decided_by END,
              decided_at = CASE WHEN status = 'open' THEN datetime('now') ELSE decided_at END,
              answered_by_version_id = @version, answered_at = datetime('now'), answered_by = @user, updated_at = datetime('now')
        WHERE id = @id`
    ).run({ user: o.userId, version: o.versionId, id: r.id });
    writeAuditLog(sqlite, {
      labId: o.labId, documentId: o.documentId, userId: o.userId, action: "change_request_answered",
      details: {
        request_number: r.number, request_id: r.id, version_label: o.versionLabel,
        before: { status: r.status, answered_by_version_id: r.answered_by_version_id ?? null },
        after: { status: "accepted", answered_by_version_id: o.versionId },
      },
      ipAddress: o.ip ?? undefined, userAgent: o.userAgent ?? undefined,
    });
    if (accepting) tellRequester(sqlite, r, o.userId, "was accepted", [
      `Your change request ${r.number} on ${esc(docName(r))} was accepted. Version ${esc(o.versionLabel)} is being written to answer it.`,
      "You will get another email when that version is approved.",
    ]);
    n += 1;
  }
  return n;
}

/**
 * A version was approved: the requests it answers are done, and each asker is told. Called by recordApprovalDecision (routes.ts)
 * after the document is approved; it never fails the approval.
 */
export function closeRequestsAnsweredBy(sqlite: Sqlite, o: { labId: number; documentId: number; versionId: number | null; userId: number; ip?: string | null; userAgent?: string | null }): number {
  if (o.versionId == null) return 0;
  try {
    const rows = sqlite.prepare(
      `SELECT r.*, d.title, d.doc_number FROM policy_change_requests r JOIN policy_documents d ON d.id = r.document_id
        WHERE r.lab_id = ? AND r.document_id = ? AND r.answered_by_version_id = ? AND r.status = 'accepted' ORDER BY r.number`
    ).all(o.labId, o.documentId, o.versionId) as any[];
    if (!rows.length) return 0;
    const v = sqlite.prepare("SELECT version_number, version_major, version_minor FROM policy_versions WHERE id = ?").get(o.versionId) as any;
    const label = versionLabel(v) ?? "";
    const day = usDay(labToday(labTimeZoneById(sqlite, o.labId)));
    for (const r of rows) {
      sqlite.prepare("UPDATE policy_change_requests SET status = 'done', done_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND status = 'accepted'").run(r.id);
      writeAuditLog(sqlite, {
        labId: o.labId, documentId: o.documentId, userId: o.userId, action: "change_request_done",
        details: { request_number: r.number, request_id: r.id, version_label: label, before: { status: "accepted" }, after: { status: "done", answered_by_version_id: o.versionId } },
        ipAddress: o.ip ?? undefined, userAgent: o.userAgent ?? undefined,
      });
      tellRequester(sqlite, r, o.userId, "is done", [
        `Version ${esc(label)} of ${esc(docName(r))} was approved on ${day}. It answers your change request ${r.number}.`,
      ]);
    }
    return rows.length;
  } catch (err: any) {
    console.error("[dc change request] closing on approval:", err?.message || err);
    return 0;
  }
}

// ── Routes ───────────────────────────────────────────────────────────────────

export function registerChangeRequestRoutes(app: any, deps: {
  sqlite: () => Sqlite;
  authMiddleware: any;
  labScopeMiddleware: any;
  requireWriteAccess: any;
  requireModuleEdit: (module: string) => any;
}) {
  const { sqlite, authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit } = deps;
  const send = (res: any, out: { status: number; body: any }) => res.status(out.status).json(out.body);

  // The requests this person may read, with the filters' choices. ?document_id= also answers what the document's panel needs.
  app.get("/api/labs/:labId/veritapolicy/change-requests", authMiddleware, labScopeMiddleware, (req: any, res: any) => {
    const db = sqlite();
    const v = viewerFor(db, req);
    const list = listFor(db, v, { status: req.query.status, manualId: req.query.manual_id, documentId: req.query.document_id });
    const document = req.query.document_id != null && req.query.document_id !== "" ? documentFor(db, v, req.query.document_id) : undefined;
    res.json({
      ...list,
      ...(document !== undefined ? { document } : {}),
      viewer: { works: v.edits, limited: !!v.limit, own_only: !v.support && !v.edits, support: v.support },
    });
  });

  // Ask for a change. Any reader of the approved document (not Veritas support); no module edit check by design.
  app.post("/api/labs/:labId/veritapolicy/documents/:id/change-requests", authMiddleware, labScopeMiddleware, requireWriteAccess, (req: any, res: any) => {
    send(res, submitRequest(sqlite(), req));
  });

  // Accept or decline. VeritaDC edit on the document (requireModuleEdit, inside the editor's manuals by the document's id).
  app.post("/api/labs/:labId/veritapolicy/documents/:id/change-requests/:requestId/accept", authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit("veritapolicy"), (req: any, res: any) => {
    send(res, acceptRequest(sqlite(), req));
  });
  app.post("/api/labs/:labId/veritapolicy/documents/:id/change-requests/:requestId/decline", authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit("veritapolicy"), (req: any, res: any) => {
    send(res, declineRequest(sqlite(), req));
  });
}
