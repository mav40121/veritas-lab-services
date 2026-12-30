// server/policyVersionText.ts
//
// The plain text of each VeritaDC version, and comparing two versions (B30, 2026-12-07; shared/policyCompare.ts, shared/textDiff.ts).
//
// Text of a version (table policy_version_texts, one row per version, in the document's lab):
//   - Read from a Word (DOCX, through mammoth), text or web (HTML, tags taken out) file when a version is uploaded (new document, new
//     version, clerical correction), and in the background for every other version: the ones stored before this, and the ones other
//     paths store (a system document's copy, the bulk load, a completed IQCP). The background run takes at most BACKFILL_PER_RUN
//     versions, logs counts only (never a title, a name or any text), and stops when none is left.
//   - A PDF, picture or spreadsheet is recorded as no_text: no PDF text is read (no library for it). A file over FILE_MAX_BYTES or a
//     text over TEXT_MAX_CHARS is recorded and not kept. A file that doesn't match the fingerprint recorded when it was stored is not
//     read (file_mismatch); a missing file is tried again when someone compares.
//   - Reading a version changes nothing about it: the row only carries the text, the day it was read and the file's fingerprint.
//
// Comparing (GET .../documents/:id/compare and .../compare.pdf): the people who may open a document's earlier versions
// (mayOpenEarlierVersions: VeritaDC editors and the approvers on its route), never a limited Staff login (veritaDcStaffGuard refuses
// every document read it doesn't list) and never Veritas support. Each comparison writes a policy_audit_log row (versions_compared,
// which versions, screen or PDF). The PDF names the document, both versions and their dates, who made it and when.
//
// A finding's suggested SOPs (server/inspectionLinks.ts) read approvedVersionTexts: the text of each document's current approved
// version only (approvedReadVersionId), never a draft's.

import { readVersionBuffer, hashBuffer, writeAuditLog } from "./veritapolicyApproval";
import { mayOpenEarlierVersions } from "./policyDocumentControl";
import { versionStandings } from "./policyVersionStanding";
import { approvedReadVersionId } from "./policyApprovedVersion";
import { labLocalDate, labTimeZoneById } from "./dateLocal";
import { versionLabel, vLabel } from "../shared/policyVersion";
import { priorSystemNameHidden } from "./priorSystemName";
import { redline } from "../shared/textDiff";
import { detectPhiInDocumentText } from "../shared/phiPatterns";
import {
  COMPARE_FORMATS, COMPARE_ONLY_THIS_PAIR, COMPARE_SUPPORT, COMPARE_WHO, notComparableMessage, type CompareReason, type CompareVersion, type CompareView,
} from "../shared/policyCompare";

export const FILE_MAX_BYTES = 25 * 1024 * 1024; // the upload limit
export const TEXT_MAX_CHARS = 400_000; // about 60,000 words
export const BACKFILL_PER_RUN = 200;

// patient_info: the text looks like it holds patient information (shared/phiPatterns.ts detectPhiInDocumentText, the upload check's
// rule for documents), so it is not kept: no comparison, no finding suggestion from it, and nothing for the nightly scan to find.
export type TextStatus = "ok" | "no_text" | "too_large" | "too_long" | "unreadable" | "file_missing" | "file_mismatch" | "patient_info";
export type ReadBy = "upload" | "background" | "on_open";

// ── Reading the text ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const NUL = String.fromCharCode(0);
const ch = (n: number) => String.fromCharCode(n);
const ENTITY: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: ch(0x2013), mdash: ch(0x2014), hellip: ch(0x2026), lsquo: ch(0x2018),
  rsquo: ch(0x2019), ldquo: ch(0x201c), rdquo: ch(0x201d), deg: ch(0xb0), copy: ch(0xa9), reg: ch(0xae), trade: ch(0x2122), times: ch(0xd7),
  middot: ch(0xb7), bull: ch(0x2022), plusmn: ch(0xb1), micro: ch(0xb5), le: ch(0x2264), ge: ch(0x2265),
};
const BLOCK = /<\/?(?:br|p|div|li|ul|ol|h[1-6]|tr|table|thead|tbody|blockquote|pre|section|article|header|footer|hr)\b[^>]*>/gi;

/** The text of a web (HTML) file: blocks on their own lines, cells apart, tags and comments out, our own <<TOKENS>> kept. */
export function htmlToText(html: string): string {
  const kept: string[] = [];
  let s = String(html ?? "").replace(/<<([A-Z][A-Z0-9_]*)>>/g, (_m, k) => { kept.push(k); return `${NUL}${kept.length - 1}${NUL}`; });
  s = s.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|head|title)\b[\s\S]*?<\/\1\s*>/gi, " ");
  s = s.replace(BLOCK, "\n").replace(/<\/?(?:td|th)\b[^>]*>/gi, " ").replace(/<[^>]*>/g, "");
  s = s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITY[e.toLowerCase()] ?? m;
  });
  return s.replace(new RegExp(`${NUL}(\\d+)${NUL}`, "g"), (_m, i) => `<<${kept[Number(i)]}>>`);
}

/** The plain text of a stored file, or why there is none. Nothing is logged. */
export async function readPlainText(buffer: Buffer, format: string): Promise<{ status: TextStatus; text: string | null }> {
  if (!COMPARE_FORMATS.includes(format)) return { status: "no_text", text: null };
  if (buffer.length > FILE_MAX_BYTES) return { status: "too_large", text: null };
  let text: string;
  try {
    if (format === "docx") {
      const mammoth: any = require("mammoth");
      text = String((await mammoth.extractRawText({ buffer }))?.value ?? "");
    } else {
      const raw = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
      text = format === "html" ? htmlToText(raw) : raw;
    }
  } catch {
    return { status: "unreadable", text: null };
  }
  text = text.replace(/\r\n?/g, "\n");
  if (text.length > TEXT_MAX_CHARS) return { status: "too_long", text: null };
  if (detectPhiInDocumentText(text).length) return { status: "patient_info", text: null };
  return { status: "ok", text };
}

interface VersionRow { id: number; document_id: number; lab_id: number; file_path: string | null; file_format: string; file_hash_sha256: string | null }

function saveText(sqlite: any, v: VersionRow, status: TextStatus, text: string | null, hash: string | null, readBy: ReadBy): void {
  sqlite.prepare(
    `INSERT INTO policy_version_texts (lab_id, document_id, version_id, status, text, char_count, file_hash_sha256, read_by, extracted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(version_id) DO UPDATE SET lab_id = excluded.lab_id, document_id = excluded.document_id, status = excluded.status, text = excluded.text,
       char_count = excluded.char_count, file_hash_sha256 = excluded.file_hash_sha256, read_by = excluded.read_by, extracted_at = excluded.extracted_at`
  ).run(v.lab_id, v.document_id, v.id, status, text, text == null ? null : text.length, hash, readBy, new Date().toISOString());
}

/** Read one stored version's file and keep its text. A format with no text is recorded without opening the file. */
async function readStoredVersion(sqlite: any, v: VersionRow, readBy: ReadBy): Promise<TextStatus> {
  if (!COMPARE_FORMATS.includes(v.file_format)) { saveText(sqlite, v, "no_text", null, v.file_hash_sha256, readBy); return "no_text"; }
  let buffer: Buffer;
  try {
    if (!v.file_path) throw new Error("no path");
    buffer = readVersionBuffer(v.file_path);
  } catch {
    saveText(sqlite, v, "file_missing", null, null, readBy);
    return "file_missing";
  }
  const hash = hashBuffer(buffer);
  if (v.file_hash_sha256 && hash !== v.file_hash_sha256) { saveText(sqlite, v, "file_mismatch", null, hash, readBy); return "file_mismatch"; }
  const r = await readPlainText(buffer, v.file_format);
  saveText(sqlite, v, r.status, r.text, hash, readBy);
  return r.status;
}

/**
 * When an upload stores a version: keep its text, read from the bytes just stored. Never fails the upload; a problem is logged with
 * the version's number only.
 */
export async function noteUploadedVersionText(sqlite: any, o: { labId: number; documentId: number; versionId: number; format: string; buffer: Buffer }): Promise<void> {
  try {
    const r = await readPlainText(o.buffer, o.format);
    saveText(sqlite, { id: o.versionId, document_id: o.documentId, lab_id: o.labId, file_path: null, file_format: o.format, file_hash_sha256: null }, r.status, r.text, hashBuffer(o.buffer), "upload");
  } catch {
    console.error(`[dc-version-text] version ${o.versionId}: the text wasn't kept; the background run reads it later`);
  }
}

const VERSION_COLUMNS = "v.id, v.document_id, d.lab_id, v.file_path, v.file_format, v.file_hash_sha256";
const NOT_READ = "NOT EXISTS (SELECT 1 FROM policy_version_texts t WHERE t.version_id = v.id)";

export interface BackfillCounts { looked: number; read: number; noText: number; notRead: number; left: number }

/** One background run: the oldest versions with no text row yet, at most `limit` of them. Counts only. */
export async function backfillVersionTexts(sqlite: any, limit = BACKFILL_PER_RUN): Promise<BackfillCounts> {
  const rows = sqlite.prepare(
    `SELECT ${VERSION_COLUMNS} FROM policy_versions v JOIN policy_documents d ON d.id = v.document_id WHERE ${NOT_READ} ORDER BY v.id LIMIT ?`
  ).all(limit) as VersionRow[];
  const counts: BackfillCounts = { looked: rows.length, read: 0, noText: 0, notRead: 0, left: 0 };
  for (const v of rows) {
    let status: TextStatus;
    try { status = await readStoredVersion(sqlite, v, "background"); } catch { status = "unreadable"; }
    if (status === "ok") counts.read++;
    else if (status === "no_text") counts.noText++;
    else counts.notRead++;
    await new Promise((r) => setImmediate(r)); // let requests through between files
  }
  counts.left = Number((sqlite.prepare(`SELECT COUNT(*) AS n FROM policy_versions v JOIN policy_documents d ON d.id = v.document_id WHERE ${NOT_READ}`).get() as any).n);
  return counts;
}

let running = false;
/** The scheduled run (server/index.ts): one at a time; says nothing when there was nothing to read. */
export async function runVersionTextBackfill(sqlite: any): Promise<BackfillCounts | null> {
  if (running) return null;
  running = true;
  try {
    const c = await backfillVersionTexts(sqlite);
    if (c.looked) console.log(`[dc-version-text] read ${c.read}, no text (PDF, picture or spreadsheet) ${c.noText}, not read ${c.notRead}, left ${c.left}`);
    return c;
  } catch (err: any) {
    console.error("[dc-version-text] run failed:", err?.code || err?.name || "error");
    return null;
  } finally {
    running = false;
  }
}

/** A version's text for a comparison: the stored row, or read now when there is none yet (or its file was missing). */
async function textForComparison(sqlite: any, v: VersionRow): Promise<{ status: TextStatus; text: string | null }> {
  const row = sqlite.prepare("SELECT status, text FROM policy_version_texts WHERE version_id = ?").get(v.id) as { status: TextStatus; text: string | null } | undefined;
  if (row && row.status !== "file_missing") return row;
  await readStoredVersion(sqlite, v, "on_open");
  return sqlite.prepare("SELECT status, text FROM policy_version_texts WHERE version_id = ?").get(v.id) as { status: TextStatus; text: string | null };
}

/** The text of each given document's current approved version, by document id. Only this lab's rows, only text that was read. */
export function approvedVersionTexts(sqlite: any, labId: number, docs: Array<{ document_id: number; status: string; archived_at?: string | null; current_version_id: number | null; approved_version_id?: number | null }>): Map<number, string> {
  const byVersion = new Map<number, number>();
  for (const d of docs) {
    const vid = approvedReadVersionId(d);
    if (vid != null) byVersion.set(Number(vid), Number(d.document_id));
  }
  const out = new Map<number, string>();
  if (!byVersion.size) return out;
  const rows = sqlite.prepare(
    `SELECT version_id, document_id, text FROM policy_version_texts
      WHERE lab_id = ? AND status = 'ok' AND text IS NOT NULL AND version_id IN (SELECT value FROM json_each(?))`
  ).all(labId, JSON.stringify([...byVersion.keys()])) as Array<{ version_id: number; document_id: number; text: string }>;
  for (const r of rows) if (byVersion.get(Number(r.version_id)) === Number(r.document_id)) out.set(Number(r.document_id), r.text);
  return out;
}

// ── Comparing two versions ──────────────────────────────────────────────────────────────────────────────────────────────────────

const REASON: Partial<Record<TextStatus, CompareReason>> = {
  no_text: "NOT_TEXT", too_large: "TOO_LONG", too_long: "TOO_LONG", unreadable: "UNREADABLE", file_missing: "FILE_MISSING", file_mismatch: "FILE_MISMATCH",
  patient_info: "PATIENT_INFO",
};

// SQLite's datetime('now') ("2026-12-07 14:03:00") is UTC with no zone written; an ISO instant is read as it is.
const utcInstant = (s: string | null): string | null => (!s ? null : /[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(" ", "T")}Z`);

type Refusal = { status: number; body: { error: string; code: string } };
const refuse = (status: number, error: string, code: string): Refusal => ({ status, body: { error, code } });

/** Who may compare, which two versions, and the redline. A refusal, or the view. */
export async function compareVersions(sqlite: any, req: any, hasModuleEditAccess: (labId: number, userId: number, module: string) => boolean): Promise<Refusal | { view: CompareView }> {
  const labId = Number(req.scope.labId), userId = Number(req.userId);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return refuse(400, "Bad id", "BAD_ID");
  const doc = sqlite.prepare("SELECT id, lab_id, title, doc_number, status, archived_at, current_version_id, approved_version_id FROM policy_documents WHERE id = ? AND lab_id = ?").get(id, labId) as any;
  if (!doc) return refuse(404, "Not found", "NOT_FOUND");
  if (req.dcStaff) return refuse(403, COMPARE_WHO, "COMPARE_NOT_ALLOWED"); // veritaDcStaffGuard answers first; kept so this never depends on it
  if (req.scope?.viaVlsSupport) return refuse(403, COMPARE_SUPPORT, "VLS_SUPPORT");
  if (!mayOpenEarlierVersions(sqlite, labId, id, userId, hasModuleEditAccess)) return refuse(403, COMPARE_WHO, "COMPARE_NOT_ALLOWED");

  const rows = versionsOf(sqlite, id);
  if (rows.length < 2) return refuse(409, "This document has one version. There is nothing earlier to compare it with.", "ONE_VERSION");
  const pick = (raw: unknown) => {
    if (raw === undefined || raw === null || raw === "") return undefined;
    const n = Number(raw);
    return rows.find((v) => v.id === n) ?? null;
  };
  const toPick = pick(req.query?.to), fromPick = pick(req.query?.from);
  if (toPick === null || fromPick === null) return refuse(404, "That version isn't one of this document's.", "NO_SUCH_VERSION");
  const to = toPick ?? rows.find((v) => v.id === doc.current_version_id) ?? rows[rows.length - 1];
  const before = rows.filter((v) => v.version_number < to.version_number);
  const approved = rows.find((v) => v.id === doc.approved_version_id && v.id !== to.id);
  const from = fromPick ?? approved ?? before[before.length - 1] ?? rows.find((v) => v.id !== to.id)!;
  if (from.id === to.id) return refuse(400, "Pick two different versions.", "SAME_VERSION");

  return { view: await buildComparison(sqlite, labId, userId, doc, from, to, rows) };
}

type VersionFull = VersionRow & { version_number: number; version_major: number | null; version_minor: number | null; uploaded_at: string | null };

const versionsOf = (sqlite: any, documentId: number): VersionFull[] => sqlite.prepare(
  `SELECT ${VERSION_COLUMNS}, v.version_number, v.version_major, v.version_minor, v.uploaded_at
     FROM policy_versions v JOIN policy_documents d ON d.id = v.document_id WHERE v.document_id = ? ORDER BY v.version_number`
).all(documentId) as VersionFull[];

/** The comparison of two versions, once who may see it and which two are settled. `listed` is what the pickers may offer. */
async function buildComparison(sqlite: any, labId: number, userId: number, doc: any, from: VersionFull, to: VersionFull, listed: VersionFull[]): Promise<CompareView> {
  const tz = labTimeZoneById(sqlite, labId);
  // A PolicyStat import's 0.0 version reads "No version (carried over)" when the lab's organization hides the name (server/priorSystemName.ts).
  const hidePrior = priorSystemNameHidden(sqlite, labId);
  const standings = versionStandings(sqlite, doc, hidePrior);
  const describe = (v: VersionFull): CompareVersion => ({
    id: v.id, label: versionLabel(v, hidePrior) ?? String(v.version_number), uploaded_on: labLocalDate(utcInstant(v.uploaded_at), false, tz),
    standing: standings.get(v.id)?.standing ?? "superseded", file_format: v.file_format, comparable: COMPARE_FORMATS.includes(v.file_format),
  });
  const who = sqlite.prepare("SELECT name, email FROM users WHERE id = ?").get(userId) as any;
  const view: CompareView = {
    document: { id: doc.id, title: doc.title, doc_number: doc.doc_number ?? null },
    from: describe(from), to: describe(to), versions: listed.map(describe), available: false,
    made_by: String(who?.name || who?.email || `User ${userId}`), made_at: labLocalDate(new Date().toISOString(), true, tz),
  };
  if (from.id === to.id) return { ...view, reason: "FIRST_VERSION", message: notComparableMessage(view.to.label, to.file_format, "FIRST_VERSION") };
  const texts: string[] = [];
  for (const v of [from, to]) {
    const t = await textForComparison(sqlite, v);
    if (t.status !== "ok" || t.text == null) {
      const reason = REASON[t.status] ?? "UNREADABLE";
      return { ...view, reason, message: notComparableMessage(describe(v).label, v.file_format, reason) };
    }
    texts.push(t.text);
  }
  const r = redline(texts[0], texts[1]);
  if (!r.ok) return { ...view, reason: r.reason, message: notComparableMessage("", "", r.reason) };
  return { ...view, available: true, paragraphs: r.paragraphs, counts: r.counts };
}

/**
 * From My sign-offs (staffApprovalItem in routes.ts has already found this document waiting on this person's own step): exactly the
 * pair they are deciding, the version in review against the approved version. No other pair; nothing once their step is decided.
 * With no approved version, the view says this is the first version.
 */
export async function compareForApproval(sqlite: any, req: any): Promise<Refusal | { view: CompareView }> {
  const labId = Number(req.staffPortalLabId), userId = Number(req.staffPortalUserId);
  const item = req.approvalItem;
  const doc = sqlite.prepare("SELECT id, lab_id, title, doc_number, status, archived_at, current_version_id, approved_version_id FROM policy_documents WHERE id = ? AND lab_id = ?").get(item.document_id, labId) as any;
  if (!doc) return refuse(404, "Not found", "NOT_FOUND");
  const rows = versionsOf(sqlite, doc.id);
  const to = rows.find((v) => v.id === Number(item.version_id));
  if (!to) return refuse(404, "Not found", "NOT_FOUND");
  const from = rows.find((v) => v.id === doc.approved_version_id && v.id !== to.id) ?? to;
  const asked = (raw: unknown) => raw !== undefined && raw !== null && raw !== "";
  if ((asked(req.query?.from) && Number(req.query.from) !== from.id) || (asked(req.query?.to) && Number(req.query.to) !== to.id)) {
    return refuse(403, COMPARE_ONLY_THIS_PAIR, "ONLY_THIS_PAIR");
  }
  return { view: await buildComparison(sqlite, labId, userId, doc, from, to, from.id === to.id ? [to] : [from, to]) };
}

export function registerPolicyCompareRoutes(app: any, deps: {
  sqlite: () => any;
  authMiddleware: any;
  labScopeMiddleware: any;
  hasModuleEditAccess: (labId: number, userId: number, module: string) => boolean;
  licenseCtxFromReq: (req: any, productName?: string) => any;
  // My sign-offs (routes.ts): the session's own roster row, and the document only while its pending step is this person's.
  staffPortalAuthMiddleware: any;
  staffApprovalItem: any;
}) {
  const { sqlite, authMiddleware, labScopeMiddleware, hasModuleEditAccess, licenseCtxFromReq, staffPortalAuthMiddleware, staffApprovalItem } = deps;
  const audit = (req: any, labId: number, userId: number, view: CompareView, form: "screen" | "pdf", via?: "my_signoffs") => writeAuditLog(sqlite(), {
    labId, documentId: view.document.id, userId, action: "versions_compared",
    details: { from_version_id: view.from.id, to_version_id: view.to.id, form, shown: view.available, ...(via ? { via } : {}) },
    ipAddress: req.ip, userAgent: req.headers["user-agent"] as string | undefined,
  });
  const sendPdf = async (req: any, res: any, labId: number, view: CompareView, done: () => void) => {
    if (!view.available) return res.status(409).json({ error: view.message, code: view.reason });
    const lab = sqlite().prepare("SELECT lab_name, clia_number FROM labs WHERE id = ?").get(labId) as any;
    try {
      const { generateComparePdf } = await import("./policyComparePdf");
      const pdf = await generateComparePdf({ view, lab: { name: lab?.lab_name ?? null, clia: lab?.clia_number ?? null } }, licenseCtxFromReq(req, "VeritaDC\u2122"));
      done();
      // vLabel: an unversioned PolicyStat import reads "No version (PolicyStat import)", or "No version (carried over)" where the
      // lab hides the prior system's name, never "v1.0" (shared/policyVersion.ts).
      const safeLabel = (l: string) => vLabel(l).replace(/[^A-Za-z0-9._-]+/g, "_");
      const name = `${String(view.document.doc_number || view.document.title).replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 60)}_${safeLabel(view.from.label)}_to_${safeLabel(view.to.label)}`;
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="Comparison_${name}.pdf"`);
      res.send(pdf);
    } catch (err: any) {
      console.error("[dc compare pdf]", err?.message || err);
      res.status(500).json({ error: "The comparison PDF couldn't be made. Try again." });
    }
  };

  // ?from=<version id>&to=<version id>, both optional: by default the current version against the approved one.
  app.get("/api/labs/:labId/veritapolicy/documents/:id/compare", authMiddleware, labScopeMiddleware, async (req: any, res: any) => {
    const r = await compareVersions(sqlite(), req, hasModuleEditAccess);
    if (!("view" in r)) return res.status(r.status).json(r.body);
    audit(req, req.scope.labId, req.userId, r.view, "screen");
    res.json(r.view);
  });

  // The same comparison as a PDF: the document, both versions and their dates, who made it and when, then the redline.
  app.get("/api/labs/:labId/veritapolicy/documents/:id/compare.pdf", authMiddleware, labScopeMiddleware, async (req: any, res: any) => {
    const r = await compareVersions(sqlite(), req, hasModuleEditAccess);
    if (!("view" in r)) return res.status(r.status).json(r.body);
    await sendPdf(req, res, req.scope.labId, r.view, () => audit(req, req.scope.labId, req.userId, r.view, "pdf"));
  });

  // From My sign-offs, for a Staff login or anyone else approving there: only the pair they are deciding, only while the
  // document waits on their step (staffApprovalItem answers 404 otherwise, as for the document itself).
  app.get("/api/staff-portal-session/approvals/:documentId/compare", staffPortalAuthMiddleware, staffApprovalItem, async (req: any, res: any) => {
    const r = await compareForApproval(sqlite(), req);
    if (!("view" in r)) return res.status(r.status).json(r.body);
    audit(req, req.staffPortalLabId, req.staffPortalUserId, r.view, "screen", "my_signoffs");
    res.json(r.view);
  });

  app.get("/api/staff-portal-session/approvals/:documentId/compare.pdf", staffPortalAuthMiddleware, staffApprovalItem, async (req: any, res: any) => {
    const r = await compareForApproval(sqlite(), req);
    if (!("view" in r)) return res.status(r.status).json(r.body);
    // The license band names the lab and person the way a lab route's would.
    req.userId = req.staffPortalUserId;
    req.scope = { labId: req.staffPortalLabId, lab: sqlite().prepare("SELECT * FROM labs WHERE id = ?").get(req.staffPortalLabId) };
    await sendPdf(req, res, req.staffPortalLabId, r.view, () => audit(req, req.staffPortalLabId, req.staffPortalUserId, r.view, "pdf", "my_signoffs"));
  });
}
