// server/outsideTraining.ts
//
// Outside training records (B16b, owner go 2026-12-03). An outside training record is a continuing-education entry on a person's
// VeritaStaff record (staff_employee_documents, doc_type 'ce_credit'): the course, its provider, the date completed, the credits,
// an expiration and a certificate link. Its credits count toward the person's CE requirement wherever a typed entry's do (the
// ceu-summary, the VeritaCEU roster and the transcript read the same rows). This file adds two things to it:
//
//   1. A certificate or completion file on the record, stored as VeritaMaintain keeps a service report (server/equipment.ts): a PDF,
//      Word file or picture, up to 20 MB, its type read from its own bytes (a web page is refused), the bytes in the row, who added
//      it and when, and the uploader's word that it holds no patient information; the content is still read for patient
//      identifiers and the uploader warned (server/phiUploadCheck.ts). Opening one follows the record's own read rule (the person's
//      documents: anyone who reads VeritaStaff in the lab, a limited Staff login only their own). Removing one needs a reason (not
//      patient information); the row stays with who, when and why, and the bytes go. Each writes an audit row (module veritastaff).
//
//   2. A bulk import from a CSV or Excel export of a learning system or a course provider, the QC import's pattern (server/qcFileImport.ts):
//      inspect the file, map its columns once (remembered for the lab after an import), match each person to the lab's active roster
//      by email, else exact name (shared/outsideTraining.ts), list anyone not matched for a person to choose, preview every row as
//      ready, duplicate or can't be placed with its reason, then import with the counts and the file's hash the preview showed (the
//      server works them out again and refuses when they changed). Nothing is stored before the import and the file is never kept:
//      its name, its SHA-256, the people chosen and the row numbers left out are. Text that looks like patient information refuses
//      the file. A whole import is taken back with a reason; a record someone has since attached a certificate to stays, named.
//
// Who: the lab's owner, an admin, or anyone with edit on VeritaStaff adds, attaches, removes and imports. A Staff login (a
// staff_portal seat without VeritaStaff edit) adds outside training records and certificates to their OWN roster row only, sees
// only their own, and removes only a file they added; the import is refused to them, to a view-only seat and to Veritas support
// (server/vlsSupport.ts, as the upload carries an attestation and an import is the lab's own record).

import crypto from "crypto";
import type { Express } from "express";
import { logAudit } from "./audit";
import { labTimeZoneById, labToday } from "./dateLocal";
import { staffOwnScope, staffSelfSeat } from "./competencySelfEntry";
import { checkUploadedFileForPhi } from "./phiUploadCheck";
import { readFileGrid } from "./qcFileImport";
import { canonicalFormatFromMimeAndName, DOC_MIME } from "./veritapolicyApproval";
import { vlsContext } from "./vlsSupport";
import { detectPhi } from "@shared/phiPatterns";
import { cellText, dataRowCount, headerLabels, likelyHeaderRow } from "@shared/qcImportRules";
import {
  missingOtColumns, planOtImport, readOtChoices, readOtMapping, readOtRows, trainingPatientColumn,
  OT_FILE_FORMATS, OT_FILE_MAX_MB, OT_FILE_TYPES, OT_IMPORT_MAX_HEADER_ROW, OT_IMPORT_MAX_MB, OT_IMPORT_MAX_ROWS,
  type OtCounts, type OtMapping, type OtOutcome, type OtRawRow, type OtRosterPerson,
} from "@shared/outsideTraining";

type Sqlite = any;
const ACK = new Set(["true", "1", "on", "yes"]);
const FILE_COLS = "id, lab_id, employee_id, document_id, original_filename, mime_type, file_size, uploaded_by_user_id, uploaded_by_name, uploaded_at";
const STAFF_OWN = { error: "A staff login can only open or add to their own record.", code: "STAFF_OWN_ONLY" };

class Refused extends Error {
  constructor(message: string, public code: string, public status = 400, public extra: Record<string, any> = {}) { super(message); }
}

interface Deps {
  sqlite: () => Sqlite;
  authMiddleware: any;
  labScopeMiddleware: any;
  requireWriteAccess: any;
  requireModuleEdit: (module: string) => any;
  hasModuleEditAccess: (labId: number, userId: number, module: string) => boolean;
  hasStaffAccess: (user: any, lab?: any) => boolean;
}

/**
 * The write rule for a person's outside training: an editor (owner, admin, VeritaStaff edit) through requireModuleEdit, or a Staff
 * login on their own roster row. A Staff login never passes requireModuleEdit (2026-11-11), so their own row is decided here from
 * the session's seat, never the body; `req.ownTraining` tells the route it is that case.
 */
export function ownTrainingOrEdit(deps: Pick<Deps, "sqlite" | "requireModuleEdit" | "hasModuleEditAccess">) {
  const edit = deps.requireModuleEdit("veritastaff");
  return (req: any, res: any, next: any) => {
    const labId = req.scope?.labId;
    const seat = labId ? staffSelfSeat(deps.sqlite(), req.userId, labId) : null;
    if (seat && !deps.hasModuleEditAccess(labId, req.userId, "veritastaff")) {
      if (seat.staff_employee_id !== Number(req.params.id)) return res.status(403).json(STAFF_OWN);
      req.ownTraining = true;
      return next();
    }
    return edit(req, res, next);
  };
}

/** A limited Staff login's own roster row in this lab (VeritaStaff's read rule, rosterOwnIn in server/routes.ts), else null. */
function rosterOwn(sqlite: Sqlite, req: any): { employeeId: number | null } | null {
  return staffOwnScope(sqlite, req.userId, req.scope?.labId, "veritastaff") && staffOwnScope(sqlite, req.userId, req.scope?.labId);
}

export function registerOutsideTrainingRoutes(app: Express, deps: Deps) {
  const { sqlite, authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit, hasModuleEditAccess, hasStaffAccess } = deps;
  const multer = require("multer"); // same CJS load as the VeritaMaintain upload route
  const withSupport = (mw: any) => (req: any, res: any, next: any) => mw(req, res, (err: any) => {
    if (err) {
      const big = err.code === "LIMIT_FILE_SIZE";
      return res.status(400).json({ error: big ? `The file is too large (the limit is ${req.uploadLimitMb} MB).` : "Upload failed.", code: big ? "TOO_LARGE" : "UPLOAD_FAILED" });
    }
    // The upload finishes outside the context labScopeMiddleware opened, so a Veritas support request re-enters it (BUG-014).
    if (req.scope?.viaVlsSupport) return vlsContext.run({ actingAs: "vls_support", labId: req.scope.labId, userId: req.userId }, () => next());
    next();
  });
  const certUpload = (req: any, res: any, next: any) => { req.uploadLimitMb = OT_FILE_MAX_MB; next(); };
  const certOne = withSupport(multer({ storage: multer.memoryStorage(), limits: { fileSize: OT_FILE_MAX_MB * 1024 * 1024, files: 1 } }).single("file"));
  const importLimit = (req: any, res: any, next: any) => { req.uploadLimitMb = OT_IMPORT_MAX_MB; next(); };
  const importOne = withSupport(multer({ storage: multer.memoryStorage(), limits: { fileSize: OT_IMPORT_MAX_MB * 1024 * 1024, files: 1, fields: 20, fieldSize: 512 * 1024 } }).single("file"));

  const writer = ownTrainingOrEdit(deps);
  const staffPlan = (req: any, res: any) => {
    if (hasStaffAccess(req.user, req.scope?.lab)) return true;
    res.status(403).json({ error: "VeritaStaff™ subscription required" });
    return false;
  };
  const ownerOf = (req: any) => req.scope?.lab?.owner_user_id ?? req.ownerUserId ?? req.userId;
  const userName = (userId: number): string => {
    const u = sqlite().prepare("SELECT name, email FROM users WHERE id = ?").get(userId) as any;
    return (u?.name && String(u.name).trim()) || u?.email || `user ${userId}`;
  };
  const audit = (req: any, action: "create" | "update" | "delete", entityType: string, id: number, label: string, before: any, after: any) => logAudit({
    userId: req.userId, ownerUserId: ownerOf(req), module: "veritastaff", action, entityType, entityId: id, entityLabel: label,
    before: before ?? undefined, after: after == null ? undefined : { ...after, lab_id: req.scope.labId }, ipAddress: req.ip,
  });
  /** This lab's person named in the URL, else 404 (a person in another lab is answered as one that doesn't exist). */
  const personIn = (req: any, res: any): any => {
    const emp = sqlite().prepare("SELECT id, first_name, last_name FROM staff_employees WHERE id = ? AND tier2_lab_id = ?").get(Number(req.params.id), req.scope.labId);
    if (!emp) res.status(404).json({ error: "Employee not found" });
    return emp;
  };
  /** The person's outside training record named in the URL, else 404. */
  const recordIn = (req: any, res: any): any => {
    const doc = sqlite().prepare(
      `SELECT d.id, d.employee_id, d.doc_type, d.title FROM staff_employee_documents d JOIN staff_employees e ON e.id = d.employee_id
        WHERE d.id = ? AND d.employee_id = ? AND e.tier2_lab_id = ?`
    ).get(Number(req.params.docId), Number(req.params.id), req.scope.labId) as any;
    if (!doc) { res.status(404).json({ error: "Record not found" }); return null; }
    if (doc.doc_type !== "ce_credit") { res.status(400).json({ error: "A certificate file goes on an outside training record.", code: "NOT_OUTSIDE_TRAINING" }); return null; }
    return doc;
  };
  const fileIn = (req: any, docId: number): any => {
    const id = Number(req.params.fileId);
    return Number.isInteger(id) && id > 0
      ? sqlite().prepare("SELECT * FROM outside_training_files WHERE id = ? AND lab_id = ? AND document_id = ? AND employee_id = ?").get(id, req.scope.labId, docId, Number(req.params.id)) ?? null
      : null;
  };
  // VeritaStaff's read rule for one person's record: a limited Staff login reads only their own.
  const readsPerson = (req: any, res: any): boolean => {
    const own = rosterOwn(sqlite(), req);
    if (own && own.employeeId !== Number(req.params.id)) { res.status(403).json(STAFF_OWN); return false; }
    return true;
  };

  // ── Certificate files ──────────────────────────────────────────────────────────────────────────────────────────────

  // The files standing on a person's outside training records (never the bytes). A limited Staff login sees who added one only when it was them.
  app.get("/api/labs/:labId/staff/employees/:id/training-files", authMiddleware, labScopeMiddleware, (req: any, res: any) => {
    if (!staffPlan(req, res) || !readsPerson(req, res) || !personIn(req, res)) return;
    const limited = !!rosterOwn(sqlite(), req);
    const rows = sqlite().prepare(`SELECT ${FILE_COLS} FROM outside_training_files WHERE lab_id = ? AND employee_id = ? AND removed_at IS NULL ORDER BY document_id, id`)
      .all(req.scope.labId, Number(req.params.id)) as any[];
    res.json(rows.map((r) => (limited && r.uploaded_by_user_id !== req.userId ? { ...r, uploaded_by_name: null } : r)));
  });

  // Attach one file to a record. The form carries `file` and `hipaaAcknowledged`.
  app.post("/api/labs/:labId/staff/employees/:id/documents/:docId/files", authMiddleware, labScopeMiddleware, requireWriteAccess, writer, certUpload, certOne, async (req: any, res: any) => {
    if (!staffPlan(req, res)) return;
    const doc = recordIn(req, res);
    if (!doc) return;
    if (!ACK.has(String(req.body?.hipaaAcknowledged ?? "").toLowerCase())) {
      return res.status(400).json({ error: "Confirm the file contains no patient information before it is uploaded.", code: "HIPAA_ACK_REQUIRED" });
    }
    if (!req.file?.buffer?.length) return res.status(400).json({ error: "Choose a file", code: "NO_FILE" });
    const format = canonicalFormatFromMimeAndName(String(req.file.mimetype || ""), String(req.file.originalname || ""), req.file.buffer);
    if (!format || !(OT_FILE_FORMATS as readonly string[]).includes(format)) {
      return res.status(400).json({ error: `That file type isn't accepted. Use a ${OT_FILE_TYPES}.`, code: "BAD_TYPE" });
    }
    const now = new Date().toISOString();
    const name = String(req.file.originalname || "file").replace(/[\r\n"]/g, "").slice(0, 200) || "file";
    const id = Number(sqlite().prepare(
      `INSERT INTO outside_training_files (lab_id, employee_id, document_id, original_filename, mime_type, file_size, file_data, hipaa_acknowledged, hipaa_ack_at, uploaded_by_user_id, uploaded_by_name, uploaded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
    ).run(req.scope.labId, doc.employee_id, doc.id, name, DOC_MIME[format], req.file.buffer.length, req.file.buffer, now, req.userId, userName(req.userId), now).lastInsertRowid);
    audit(req, "create", "outside_training_file", id, `Certificate attached to "${doc.title || "outside training"}": ${name}`, null,
      { employee_id: doc.employee_id, document_id: doc.id, filename: name, size: req.file.buffer.length, hipaa_acknowledged: true, own_record: !!req.ownTraining });
    // PHI guard (Q56 item 4): warn, never block. server/phiUploadCheck.ts
    const phiWarning = (await checkUploadedFileForPhi(req.file)).message;
    res.status(201).json({ ...(sqlite().prepare(`SELECT ${FILE_COLS} FROM outside_training_files WHERE id = ?`).get(id) as any), phiWarning });
  });

  // Open one: the record's own read rule.
  app.get("/api/labs/:labId/staff/employees/:id/documents/:docId/files/:fileId", authMiddleware, labScopeMiddleware, (req: any, res: any) => {
    if (!staffPlan(req, res) || !readsPerson(req, res)) return;
    const doc = recordIn(req, res);
    if (!doc) return;
    const f = fileIn(req, doc.id);
    if (!f) return res.status(404).json({ error: "File not found" });
    if (f.removed_at || !f.file_data) return res.status(410).json({ error: "That file was removed", code: "FILE_REMOVED" });
    res.setHeader("Content-Type", f.mime_type || "application/octet-stream");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Disposition", `attachment; filename="${String(f.original_filename).replace(/[^\w.\- ]+/g, "_")}"`);
    res.send(Buffer.from(f.file_data));
  });

  // Remove one, with a reason. The row stays; the bytes go. A Staff login removes only a file they added to their own record.
  app.post("/api/labs/:labId/staff/employees/:id/documents/:docId/files/:fileId/remove", authMiddleware, labScopeMiddleware, requireWriteAccess, writer, (req: any, res: any) => {
    if (!staffPlan(req, res)) return;
    const doc = recordIn(req, res);
    if (!doc) return;
    const f = fileIn(req, doc.id);
    if (!f) return res.status(404).json({ error: "File not found" });
    if (req.ownTraining && f.uploaded_by_user_id !== req.userId) return res.status(403).json({ error: "A staff login can remove only a file they added. Ask your lab director or supervisor.", code: "NOT_YOUR_FILE" });
    if (f.removed_at) return res.status(409).json({ error: "That file was already removed", code: "ALREADY_REMOVED" });
    const reason = String(req.body?.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 1000);
    if (!reason) return res.status(400).json({ error: "Enter why this file is being removed", code: "REASON_REQUIRED" });
    const phi = detectPhi(reason);
    if (phi.length) return res.status(400).json({ error: "That reason looks like patient information. Give it without that.", code: "PHI_REFUSED", matched: phi });
    const now = new Date().toISOString();
    sqlite().prepare("UPDATE outside_training_files SET file_data = NULL, removed_at = ?, removed_by_user_id = ?, removed_by_name = ?, removal_reason = ? WHERE id = ?")
      .run(now, req.userId, userName(req.userId), reason, f.id);
    audit(req, "update", "outside_training_file", f.id, `Certificate removed from "${doc.title || "outside training"}": ${f.original_filename}`,
      { employee_id: f.employee_id, document_id: f.document_id, filename: f.original_filename, size: f.file_size, uploaded_by_user_id: f.uploaded_by_user_id, uploaded_at: f.uploaded_at },
      { removed: true, reason });
    res.json({ ok: true, id: f.id, removed_at: now });
  });

  // ── The import ─────────────────────────────────────────────────────────────────────────────────────────────────────

  const canImport = (req: any): boolean => !req.scope?.viaVlsSupport && hasModuleEditAccess(req.scope.labId, req.userId, "veritastaff");
  const refusing = (fn: (req: any, res: any) => Promise<any> | any) => async (req: any, res: any) => {
    try { if (staffPlan(req, res)) await fn(req, res); } catch (e: any) {
      if (e instanceof Refused || (e && typeof e.code === "string" && typeof e.status === "number")) return res.status(e.status).json({ error: e.message, code: e.code, ...(e.extra ?? {}) });
      console.error("[veritaceu/imports]", e?.message);
      if (!res.headersSent) res.status(500).json({ error: "The file couldn't be read." });
    }
  };
  const fileOf = (req: any): { buffer: Buffer; name: string; sha256: string } => {
    if (!req.file?.buffer) throw new Refused("Choose a CSV or Excel file.", "NO_FILE");
    const raw = String(req.file.originalname ?? "file");
    const utf8 = Buffer.from(raw, "latin1").toString("utf8"); // multer reads the name as latin1; a browser sends UTF-8
    const name = (utf8.includes(String.fromCharCode(0xfffd)) ? raw : utf8).replace(/[\u0000-\u001f]/g, "").trim().slice(0, 200) || "file";
    const phi = detectPhi(name);
    if (phi.length) throw new Refused("The file's name looks like patient information. Rename it and upload again.", "PHI_REFUSED", 400, { field: "file name", labels: phi });
    return { buffer: req.file.buffer, name, sha256: crypto.createHash("sha256").update(req.file.buffer).digest("hex") };
  };
  const mappingOf = (req: any): OtMapping => {
    let raw: any = null;
    try { raw = JSON.parse(String(req.body?.mapping ?? "")); } catch { raw = null; }
    const { mapping, error } = readOtMapping(raw);
    if (!mapping) throw new Refused(error!, "BAD_MAPPING");
    if (detectPhi(JSON.stringify(mapping)).length) throw new Refused("The mapping holds text that looks like patient information. Remove it.", "PHI_REFUSED", 400, { field: "mapping" });
    return mapping;
  };
  const choicesOf = (req: any): Record<string, number> => {
    let raw: any = null;
    try { raw = req.body?.people ? JSON.parse(String(req.body.people)) : null; } catch { throw new Refused("The people chosen can't be read.", "BAD_CHOICES"); }
    const { choices, error } = readOtChoices(raw);
    if (!choices) throw new Refused(error!, "BAD_CHOICES");
    return choices;
  };
  /** The header labels, after the checks that refuse a file: a blank header row, patient information anywhere, too many rows. */
  const checkedHeaders = (grid: any[][], headerRow: number): string[] => {
    const row = grid[headerRow - 1] ?? [];
    if (!row.some((c: any) => cellText(c))) throw new Refused(`Row ${headerRow} is blank, so it can't be the header row.`, "BAD_HEADER_ROW");
    if (dataRowCount(grid, headerRow) > OT_IMPORT_MAX_ROWS) throw new Refused(`The file has more than ${OT_IMPORT_MAX_ROWS.toLocaleString("en-US")} rows. Split it and import each part.`, "TOO_MANY_ROWS");
    let width = 0;
    for (const r of grid) if (r && r.length > width) width = r.length;
    const labels = headerLabels(row, width);
    const column = trainingPatientColumn(labels);
    if (column) throw new Refused(`The column "${column}" looks like patient information. A training file holds no patient's details. Remove that column and upload again.`, "PHI_COLUMN", 400, { column });
    for (let r = 0; r < grid.length; r++) {
      const cells = grid[r];
      if (!cells) continue;
      for (let c = 0; c < cells.length; c++) {
        if (typeof cells[c] !== "string" || (cells[c] as string).length < 8) continue; // nothing the detectors match is shorter
        const found = detectPhi(cells[c] as string);
        if (found.length) {
          const what = found.map((l) => l.toLowerCase().replace("labeled ", "")).join(" and ");
          const field = `line ${r + 1}, ${r < headerRow ? `column ${c + 1}` : labels[c]}`;
          throw new Refused(`${field[0].toUpperCase()}${field.slice(1)} looks like patient information (${what}). Remove it and upload again.`, "PHI_REFUSED", 400, { field, labels: found });
        }
      }
    }
    return labels;
  };
  const rowsFor = async (buffer: Buffer, mapping: OtMapping): Promise<OtRawRow[]> => {
    const file = await readFileGrid(buffer, mapping.sheet);
    const headers = checkedHeaders(file.grid, mapping.headerRow);
    const missing = missingOtColumns(mapping, headers);
    if (missing.length) throw new Refused(`The file has no column named ${missing.map((m) => `"${m}"`).join(", ")}. Choose the columns again.`, "COLUMNS_MISSING", 400, { columns: missing, headers });
    const rows = readOtRows(file.grid, headers, mapping);
    if (rows.length > OT_IMPORT_MAX_ROWS) throw new Refused(`The file has more than ${OT_IMPORT_MAX_ROWS.toLocaleString("en-US")} rows. Split it and import each part.`, "TOO_MANY_ROWS");
    if (!rows.length) throw new Refused("The file has no rows under that header row.", "NO_ROWS");
    return rows;
  };
  /** The lab's active roster with every email the lab holds for each person: their Staff invitation or seat, and their own sign-in. */
  const rosterOf = (labId: number): OtRosterPerson[] => {
    const people = sqlite().prepare(
      "SELECT id, first_name, middle_initial, last_name FROM staff_employees WHERE tier2_lab_id = ? AND status = 'active' ORDER BY last_name, first_name, id"
    ).all(labId) as any[];
    const emails = new Map<number, string[]>();
    const rows = sqlite().prepare(
      `SELECT s.staff_employee_id AS id, s.seat_email AS email, u.email AS user_email FROM user_seats s
         JOIN staff_employees e ON e.id = s.staff_employee_id LEFT JOIN users u ON u.id = s.seat_user_id
        WHERE e.tier2_lab_id = ? AND e.status = 'active' AND s.seat_type = 'staff_portal' AND s.status IN ('active', 'pending')
       UNION ALL
       SELECT e.id, u.email, NULL FROM staff_employees e JOIN users u ON u.id = e.login_user_id WHERE e.tier2_lab_id = ? AND e.status = 'active'`
    ).all(labId, labId) as any[];
    for (const r of rows) for (const e of [r.email, r.user_email]) if (e) (emails.get(r.id) ?? emails.set(r.id, []).get(r.id)!).push(String(e));
    return people.map((p) => ({
      id: p.id, first: p.first_name ?? "", middle: p.middle_initial ?? null, last: p.last_name ?? "",
      name: [p.first_name, p.middle_initial, p.last_name].filter(Boolean).join(" ").trim() || `Employee #${p.id}`, emails: emails.get(p.id) ?? [],
    }));
  };
  const existingOf = (labId: number) => sqlite().prepare(
    `SELECT d.id, d.employee_id, d.title, d.activity_date FROM staff_employee_documents d JOIN staff_employees e ON e.id = d.employee_id
      WHERE e.tier2_lab_id = ? AND d.doc_type = 'ce_credit'`
  ).all(labId) as any[];
  const planFor = (labId: number, rows: OtRawRow[], choices: Record<string, number>) =>
    planOtImport(rows, rosterOf(labId), existingOf(labId), choices, labToday(labTimeZoneById(sqlite(), labId)));
  const mappingSaved = (labId: number) => {
    const m = sqlite().prepare("SELECT mapping_json, updated_by_name, updated_at FROM outside_training_import_mappings WHERE lab_id = ?").get(labId) as any;
    return m ? { mapping: JSON.parse(m.mapping_json), updated_by_name: m.updated_by_name, updated_at: m.updated_at } : null;
  };
  const importIn = (req: any): any => {
    const id = Number(req.params.id);
    return Number.isInteger(id) && id > 0 ? sqlite().prepare("SELECT * FROM outside_training_imports WHERE id = ? AND lab_id = ?").get(id, req.scope.labId) ?? null : null;
  };
  const importView = (i: any) => ({
    id: i.id, file_name: i.file_name, file_sha256: i.file_sha256, imported_by_name: i.imported_by_name, imported_at: i.imported_at,
    record_count: i.record_count, duplicate_count: i.duplicate_count, unplaced_count: i.unplaced_count,
    undone_at: i.undone_at, undone_by_name: i.undone_by_name, undo_reason: i.undo_reason, undone_count: i.undone_count,
  });
  /** The import's records still on file: which an undo takes off, and which stay and why. */
  const undoPlan = (importId: number) => {
    const rows = sqlite().prepare(
      `SELECT d.id, d.employee_id, d.title, d.course_provider, d.activity_date, d.credits, d.expiration_date, d.import_row,
              TRIM(COALESCE(e.first_name, '') || ' ' || COALESCE(e.last_name, '')) AS employee_name,
              EXISTS (SELECT 1 FROM outside_training_files f WHERE f.document_id = d.id AND f.removed_at IS NULL) AS has_file
         FROM staff_employee_documents d LEFT JOIN staff_employees e ON e.id = d.employee_id
        WHERE d.import_id = ? ORDER BY d.import_row, d.id`
    ).all(importId) as any[];
    const goes: any[] = [], stays: any[] = [];
    for (const { has_file, ...r } of rows) {
      if (has_file) stays.push({ ...r, why: "A certificate file was attached to it after the import. Remove the file first, or keep the record." });
      else goes.push(r);
    }
    return { goes, stays };
  };
  const readImports = (req: any, res: any): boolean => {
    if (rosterOwn(sqlite(), req)) { res.status(403).json(STAFF_OWN); return false; }
    return true;
  };
  const edit = [authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit("veritastaff")];

  // Setup: the remembered mapping and the roster to choose people from.
  app.get("/api/labs/:labId/veritaceu/imports/setup", authMiddleware, labScopeMiddleware, requireModuleEdit("veritastaff"), refusing((req, res) => {
    res.json({
      mapping: mappingSaved(req.scope.labId), roster: rosterOf(req.scope.labId).map((p) => ({ id: p.id, name: p.name })),
      can_import: canImport(req), max_rows: OT_IMPORT_MAX_ROWS, max_mb: OT_IMPORT_MAX_MB, time_zone: labTimeZoneById(sqlite(), req.scope.labId),
    });
  }));

  // The file: its sheets, columns and a few rows. Nothing is kept.
  app.post("/api/labs/:labId/veritaceu/imports/inspect", ...edit, importLimit, importOne, refusing(async (req, res) => {
    const f = fileOf(req);
    const file = await readFileGrid(f.buffer, req.body?.sheet ? String(req.body.sheet) : null);
    const asked = Number(req.body?.headerRow);
    const headerRow = Number.isInteger(asked) && asked >= 1 && asked <= OT_IMPORT_MAX_HEADER_ROW ? asked : likelyHeaderRow(file.grid);
    const headers = checkedHeaders(file.grid, headerRow);
    const sample: Array<{ row: number; cells: string[] }> = [];
    for (let r = headerRow; r < file.grid.length && sample.length < 6; r++) {
      const cells = file.grid[r];
      if (!cells || !cells.some((c: any) => cellText(c))) continue;
      sample.push({ row: r + 1, cells: headers.map((_h, i) => cellText(cells[i]).slice(0, 60)) });
    }
    res.json({ file_name: f.name, file_sha256: f.sha256, kind: file.kind, sheets: file.sheets, sheet: file.sheet, header_row: headerRow, headers, sample, data_rows: dataRowCount(file.grid, headerRow) });
  }));

  // Preview: every row's outcome and reason, and the people to choose. Nothing is stored.
  app.post("/api/labs/:labId/veritaceu/imports/preview", ...edit, importLimit, importOne, refusing(async (req, res) => {
    const f = fileOf(req);
    const mapping = mappingOf(req);
    const choices = choicesOf(req);
    const plan = planFor(req.scope.labId, await rowsFor(f.buffer, mapping), choices);
    res.json({ file_name: f.name, file_sha256: f.sha256, can_import: canImport(req), ...plan });
  }));

  // Import: the same file, mapping and choices the preview showed, with its counts and hash.
  app.post("/api/labs/:labId/veritaceu/imports", ...edit, importLimit, importOne, refusing(async (req, res) => {
    const f = fileOf(req);
    const mapping = mappingOf(req);
    const choices = choicesOf(req);
    let expected: any = null;
    try { expected = JSON.parse(String(req.body?.expected ?? "")); } catch { expected = null; }
    if (!expected || ["ready", "duplicate", "unplaced"].some((k) => !Number.isInteger(expected[k])) || typeof expected.file_sha256 !== "string") throw new Refused("Look at the preview before importing.", "PREVIEW_FIRST");
    if (expected.file_sha256 !== f.sha256) throw new Refused("This isn't the file the preview showed. Look at the preview again.", "FILE_CHANGED", 409);
    const labId: number = req.scope.labId;
    const rows = await rowsFor(f.buffer, mapping);
    const at = new Date().toISOString(), who = userName(req.userId), client = sqlite();
    const result = client.transaction(() => {
      const plan = planFor(labId, rows, choices);
      if ((["ready", "duplicate", "unplaced"] as const).some((k) => plan.counts[k] !== expected[k])) {
        throw new Refused("The counts have changed since the preview. Look at it again.", "COUNT_CHANGED", 409, { counts: plan.counts });
      }
      if (!plan.counts.ready) throw new Refused("There is nothing to import: no row is ready.", "NOTHING_READY");
      const rowNumbers = (o: OtOutcome) => JSON.stringify(plan.rows.filter((r) => r.outcome === o).map((r) => r.row));
      const people = plan.people.filter((p) => p.chosen !== null).map((p) => ({ key: p.key, chosen: p.chosen }));
      const importId = Number(client.prepare(
        `INSERT INTO outside_training_imports (lab_id, file_name, file_sha256, mapping_json, people_json, imported_by_user_id, imported_by_name, imported_at,
           record_count, duplicate_count, unplaced_count, duplicate_rows_json, unplaced_rows_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(labId, f.name, f.sha256, JSON.stringify(mapping), JSON.stringify(people), req.userId, who, at, plan.counts.ready, plan.counts.duplicate, plan.counts.unplaced,
        rowNumbers("duplicate"), rowNumbers("unplaced")).lastInsertRowid);
      // The same row a typed entry makes (POST .../documents with docType ce_credit), so its credits count the same way.
      const put = client.prepare(
        `INSERT INTO staff_employee_documents (employee_id, doc_type, title, url, storage_provider, expiration_date, created_at, created_by_user_id, credits, activity_date, course_provider, import_id, import_row)
         VALUES (?, 'ce_credit', ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of plan.rows) {
        if (r.outcome !== "ready") continue;
        put.run(r.employee_id, r.course, r.link ?? "", r.expiration, at, req.userId, r.credits, r.completed, r.provider, importId, r.row);
      }
      const saved = JSON.stringify(mapping);
      client.prepare(
        `INSERT INTO outside_training_import_mappings (lab_id, mapping_json, updated_by_user_id, updated_by_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(lab_id) DO UPDATE SET mapping_json = excluded.mapping_json, updated_by_user_id = excluded.updated_by_user_id, updated_by_name = excluded.updated_by_name, updated_at = excluded.updated_at`
      ).run(labId, saved, req.userId, who, at, at);
      const peopleCount = new Set(plan.rows.filter((r) => r.outcome === "ready").map((r) => r.employee_id)).size;
      return { importId, counts: plan.counts as OtCounts, people: peopleCount, chosen: people.length };
    })();
    audit(req, "create", "outside_training_import", result.importId, `Outside training imported from ${f.name}: ${result.counts.ready} records for ${result.people} people`, null,
      { file_name: f.name, file_sha256: f.sha256, ...result.counts, people: result.people, people_chosen: result.chosen, mapping });
    res.json({ ok: true, import_id: result.importId, counts: result.counts, people: result.people });
  }));

  // Imports on file: anyone who reads VeritaStaff in the lab, except a limited Staff login (it names coworkers).
  app.get("/api/labs/:labId/veritaceu/imports", authMiddleware, labScopeMiddleware, refusing((req, res) => {
    if (!readImports(req, res)) return;
    const rows = sqlite().prepare("SELECT * FROM outside_training_imports WHERE lab_id = ? ORDER BY id DESC LIMIT 200").all(req.scope.labId) as any[];
    const live = new Map<number, number>((sqlite().prepare(
      "SELECT import_id AS id, COUNT(*) AS n FROM staff_employee_documents WHERE import_id IN (SELECT id FROM outside_training_imports WHERE lab_id = ?) GROUP BY import_id"
    ).all(req.scope.labId) as any[]).map((r) => [r.id, r.n]));
    res.json({ imports: rows.map((i) => ({ ...importView(i), records_on_file: live.get(i.id) ?? 0 })), can_import: canImport(req) });
  }));

  app.get("/api/labs/:labId/veritaceu/imports/:id", authMiddleware, labScopeMiddleware, refusing((req, res) => {
    if (!readImports(req, res)) return;
    const imp = importIn(req);
    if (!imp) return res.status(404).json({ error: "That import isn't in this lab." });
    const plan = undoPlan(imp.id);
    res.json({
      import: { ...importView(imp), duplicate_rows: JSON.parse(imp.duplicate_rows_json || "[]"), unplaced_rows: JSON.parse(imp.unplaced_rows_json || "[]") },
      records: [...plan.goes, ...plan.stays].sort((a, b) => (a.import_row ?? 0) - (b.import_row ?? 0) || a.id - b.id),
      undo: { will_remove: plan.goes.length, stays: plan.stays }, can_import: canImport(req),
    });
  }));

  // Take a whole import back, with a reason. Its records go; one with a certificate attached since stays, named.
  app.post("/api/labs/:labId/veritaceu/imports/:id/undo", ...edit, refusing((req, res) => {
    const imp = importIn(req);
    if (!imp) throw new Refused("That import isn't in this lab.", "NOT_FOUND", 404);
    const reason = String(req.body?.reason ?? "").replace(/\s+/g, " ").trim();
    if (!reason || reason.length > 500) throw new Refused("Say why the import is taken back, in 500 characters or fewer.", "REASON_REQUIRED");
    if (detectPhi(reason).length) throw new Refused("That reason looks like patient information. Give it without that.", "PHI_REFUSED");
    if (imp.undone_at) throw new Refused("This import was already taken back.", "ALREADY_TAKEN_BACK", 409);
    const at = new Date().toISOString(), who = userName(req.userId), client = sqlite();
    const plan = client.transaction(() => {
      const p = undoPlan(imp.id);
      if (req.body?.expected_remove !== undefined && Number(req.body.expected_remove) !== p.goes.length) {
        throw new Refused("What would be taken back has changed. Look at it again.", "COUNT_CHANGED", 409, { will_remove: p.goes.length });
      }
      if (!p.goes.length) throw new Refused("No record of this import can be taken back.", "NOTHING_TO_TAKE_BACK", 409, { stays: p.stays });
      const del = client.prepare("DELETE FROM staff_employee_documents WHERE id = ? AND import_id = ?");
      for (const r of p.goes) del.run(r.id, imp.id);
      client.prepare("UPDATE outside_training_imports SET undone_at = ?, undone_by_user_id = ?, undone_by_name = ?, undo_reason = ?, undone_count = ? WHERE id = ? AND lab_id = ?")
        .run(at, req.userId, who, reason, p.goes.length, imp.id, req.scope.labId);
      return p;
    })();
    audit(req, "update", "outside_training_import.undo", imp.id, `Outside training import #${imp.id} (${imp.file_name}) taken back: ${plan.goes.length} records removed, ${plan.stays.length} stay`,
      { record_count: imp.record_count, records: plan.goes.slice(0, 500).map((r: any) => ({ id: r.id, employee_id: r.employee_id, course: r.title, completed: r.activity_date, credits: r.credits })) },
      { removed: plan.goes.length, stay: plan.stays.length, stay_record_ids: plan.stays.map((s: any) => s.id).slice(0, 500), reason });
    res.json({ ok: true, removed: plan.goes.length, stays: plan.stays });
  }));
}
