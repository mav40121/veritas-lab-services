// server/veritascanItemFiles.ts
//
// Files attached directly to a VeritaScan checklist item (B21, Michael 2026-12-02 option 1: "Are we able to upload external
// evidence of compliance?" was Partly, since a file went into VeritaDC, VeritaLab or the lab's own storage and was only linked).
//
//   Stored the way VeritaMaintain keeps a service report or a calibration certificate (server/equipment.ts): the same types and
//   20 MB limit (shared/equipmentPm.ts), the type read from the file's own bytes, the bytes in the row. The database copies
//   (Litestream, hourly, nightly off-site) carry them, "Download all of this lab's records" writes them to Files/VeritaScan/,
//   and the customer purge deletes the rows with the lab (server/exportAllTables.ts, server/customerPurge.ts).
//   A file belongs to the lab's checklist item, as a linked VeritaDC document does (server/inspectionLinks.ts), so every scan of
//   the lab shows it, later ones included, and Inspection Proof counts it as evidence (shared/scanItemFiles.ts proofStatus).
//
//   Attach: someone who can edit VeritaScan, one file a request, after confirming it holds no patient information (the system
//   repository's HIPAA acknowledgment, hipaaAcknowledged in the form; refused without it). The content is still read for patient
//   identifiers and the uploader warned (server/phiUploadCheck.ts), as every other upload does.
//   Read: anyone who reads the lab's VeritaScan lists and opens the files. A limited Staff login sees who added a file only when
//   it was them (the rule server/equipment.ts follows for a coworker's sign-in name).
//   Remove: an editor, with a reason (refused when it reads like patient information). The row stays with who, when and why; the
//   bytes go, so a file holding patient information can be taken out. A removed file stops showing. Both write an audit row.
//   A view-only reviewer and a Staff login are refused by requireWriteAccess and requireModuleEdit; Veritas support by
//   server/vlsSupport.ts, since the upload carries an attestation.
import type { Express } from "express";
import { logAudit } from "./audit";
import { exportAllPlanBypass } from "./exportAllContext";
import { scanItem } from "./inspectionAssign";
import { staffOwnScope } from "./competencySelfEntry";
import { checkUploadedFileForPhi } from "./phiUploadCheck";
import { canonicalFormatFromMimeAndName, DOC_MIME } from "./veritapolicyApproval";
import { vlsContext } from "./vlsSupport";
import { detectPhi } from "@shared/phiPatterns";
import { SCAN_FILE_MAX_MB, SCAN_FILE_TYPES } from "@shared/scanItemFiles";

interface Deps {
  sqlite: () => any;
  authMiddleware: any;
  labScopeMiddleware: any;
  requireWriteAccess: any;
  requireModuleEdit: (module: string) => any;
  hasScanAccess: (user: any, lab?: any) => boolean;
}

const LIST_COLS = "id, lab_id, checklist_item_id, original_filename, mime_type, file_size, uploaded_by_user_id, uploaded_by_name, uploaded_at";
const ACK = new Set(["true", "1", "on", "yes"]);

export function registerScanItemFileRoutes(app: Express, deps: Deps) {
  const { sqlite, authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit, hasScanAccess } = deps;
  const multer = require("multer"); // same CJS load as the VeritaMaintain upload route
  const uploadOne = multer({ storage: multer.memoryStorage(), limits: { fileSize: SCAN_FILE_MAX_MB * 1024 * 1024, files: 1 } }).single("file");
  // The upload finishes outside the context labScopeMiddleware opened, so a Veritas support request re-enters it (BUG-014).
  const upload = (req: any, res: any, next: any) => uploadOne(req, res, (err: any) => {
    if (err) return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? `The file is too large (the limit is ${SCAN_FILE_MAX_MB} MB).` : "Upload failed.", code: err.code === "LIMIT_FILE_SIZE" ? "TOO_LARGE" : "UPLOAD_FAILED" });
    if (req.scope?.viaVlsSupport) return vlsContext.run({ actingAs: "vls_support", labId: req.scope.labId, userId: req.userId }, () => next());
    next();
  });
  const read = [authMiddleware, labScopeMiddleware];
  const edit = [authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit("veritascan")];
  const scanPlan = (req: any, res: any) => {
    if (exportAllPlanBypass(req.scope?.lab) || hasScanAccess(req.user, req.scope?.lab)) return true;
    res.status(403).json({ error: "VeritaScan® subscription required" });
    return false;
  };
  const ownerOf = (req: any) => req.scope?.lab?.owner_user_id ?? req.ownerUserId ?? req.userId;
  const userName = (userId: number): string | null => {
    const u = sqlite().prepare("SELECT name, email FROM users WHERE id = ?").get(userId) as any;
    return u ? (u.name || u.email || null) : null;
  };
  // A limited Staff login reads its own name on a file and nobody else's.
  const namesFor = (req: any) => {
    const limited = !!staffOwnScope(sqlite(), req.userId, req.scope.labId, "veritascan");
    return (row: any) => (limited && row.uploaded_by_user_id !== req.userId ? { ...row, uploaded_by_name: null } : row);
  };
  const itemOf = (req: any, res: any) => {
    const item = scanItem(req.params.itemId);
    if (!item) res.status(404).json({ error: "Item not found" });
    return item;
  };
  const fileIn = (req: any, itemId: number): any => {
    const id = Number(req.params.fileId);
    return Number.isInteger(id) && id > 0
      ? sqlite().prepare("SELECT * FROM veritascan_item_files WHERE id = ? AND lab_id = ? AND checklist_item_id = ?").get(id, req.scope.labId, itemId) ?? null
      : null;
  };
  const audit = (req: any, action: "create" | "update", id: number, label: string, before: any, after: any) => logAudit({
    userId: req.userId, ownerUserId: ownerOf(req), module: "veritascan", action, entityType: "scan_item_file", entityId: id, entityLabel: label,
    before: before ?? undefined, after: { ...after, lab_id: req.scope.labId }, ipAddress: req.ip,
  });

  // Every file standing on this lab's checklist items, for the scan screen and Inspection Proof. Never the bytes.
  app.get("/api/labs/:labId/veritascan/item-files", ...read, (req: any, res: any) => {
    if (!scanPlan(req, res)) return;
    const named = namesFor(req);
    const rows = sqlite().prepare(`SELECT ${LIST_COLS} FROM veritascan_item_files WHERE lab_id = ? AND removed_at IS NULL ORDER BY checklist_item_id, id`).all(req.scope.labId) as any[];
    res.json(rows.map(named));
  });

  // Attach one file. The form carries `file` and `hipaaAcknowledged`.
  app.post("/api/labs/:labId/veritascan/checklist/items/:itemId/files", ...edit, upload, async (req: any, res: any) => {
    if (!scanPlan(req, res)) return;
    const item = itemOf(req, res);
    if (!item) return;
    if (!ACK.has(String(req.body?.hipaaAcknowledged ?? "").toLowerCase())) {
      return res.status(400).json({ error: "Confirm the file contains no patient information before it is uploaded.", code: "HIPAA_ACK_REQUIRED" });
    }
    if (!req.file?.buffer?.length) return res.status(400).json({ error: "Choose a file", code: "NO_FILE" });
    const format = canonicalFormatFromMimeAndName(String(req.file.mimetype || ""), String(req.file.originalname || ""), req.file.buffer);
    if (!format || format === "html") return res.status(400).json({ error: `That file type isn't accepted. Use ${SCAN_FILE_TYPES}.`, code: "BAD_TYPE" });
    const now = new Date().toISOString();
    const name = String(req.file.originalname || "file").replace(/[\r\n"]/g, "").slice(0, 200) || "file";
    const id = Number(sqlite().prepare(
      `INSERT INTO veritascan_item_files (lab_id, checklist_item_id, original_filename, mime_type, file_size, file_data, hipaa_acknowledged, hipaa_ack_at, uploaded_by_user_id, uploaded_by_name, uploaded_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
    ).run(req.scope.labId, item.id, name, DOC_MIME[format], req.file.buffer.length, req.file.buffer, now, req.userId, userName(req.userId), now).lastInsertRowid);
    audit(req, "create", id, `Item ${item.id}: attached ${name}`, null, { checklist_item_id: item.id, filename: name, size: req.file.buffer.length, hipaa_acknowledged: true });
    // PHI guard (Q56 item 4): warn, never block. server/phiUploadCheck.ts
    const phiWarning = (await checkUploadedFileForPhi(req.file)).message;
    res.status(201).json({ ...(sqlite().prepare(`SELECT ${LIST_COLS} FROM veritascan_item_files WHERE id = ?`).get(id) as any), phiWarning });
  });

  // Open one: anyone who reads the lab's VeritaScan.
  app.get("/api/labs/:labId/veritascan/checklist/items/:itemId/files/:fileId", ...read, (req: any, res: any) => {
    if (!scanPlan(req, res)) return;
    const item = itemOf(req, res);
    if (!item) return;
    const f = fileIn(req, item.id);
    if (!f) return res.status(404).json({ error: "File not found" });
    if (f.removed_at || !f.file_data) return res.status(410).json({ error: "That file was removed", code: "FILE_REMOVED" });
    res.setHeader("Content-Type", f.mime_type || "application/octet-stream");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Disposition", `attachment; filename="${String(f.original_filename).replace(/[^\w.\- ]+/g, "_")}"`);
    res.send(Buffer.from(f.file_data));
  });

  // Remove one, with a reason. The row stays; the bytes go.
  app.post("/api/labs/:labId/veritascan/checklist/items/:itemId/files/:fileId/remove", ...edit, (req: any, res: any) => {
    if (!scanPlan(req, res)) return;
    const item = itemOf(req, res);
    if (!item) return;
    const f = fileIn(req, item.id);
    if (!f) return res.status(404).json({ error: "File not found" });
    if (f.removed_at) return res.status(409).json({ error: "That file was already removed", code: "ALREADY_REMOVED" });
    const reason = String(req.body?.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 1000);
    if (!reason) return res.status(400).json({ error: "Enter why this file is being removed", code: "REASON_REQUIRED" });
    const phi = detectPhi(reason);
    if (phi.length) return res.status(400).json({ error: "That reason looks like patient information. Give it without that.", code: "PHI_REFUSED", matched: phi });
    const now = new Date().toISOString();
    sqlite().prepare("UPDATE veritascan_item_files SET file_data = NULL, removed_at = ?, removed_by_user_id = ?, removed_by_name = ?, removal_reason = ? WHERE id = ?")
      .run(now, req.userId, userName(req.userId), reason, f.id);
    audit(req, "update", f.id, `Item ${item.id}: removed ${f.original_filename}`,
      { checklist_item_id: item.id, filename: f.original_filename, size: f.file_size, uploaded_by_user_id: f.uploaded_by_user_id, uploaded_at: f.uploaded_at },
      { removed: true, reason });
    res.json({ ok: true, id: f.id, removed_at: now });
  });
}
