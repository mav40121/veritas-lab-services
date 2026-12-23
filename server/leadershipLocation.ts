// server/leadershipLocation.ts
//
// A health system's leadership location (Michael 2026-12-23, option 1): "another location for lifepoint leadership as designated
// by MJ to upload documents for me to have access to, but not the individual labs. He wants to give me a mass PT download from
// API for example of all facilities."
//
// It is a lab row in the system's organization with labs.is_leadership = 1 (a flag beside is_practice, is_demo and
// is_repository, the way every other special lab is marked, rather than a new "kind" column that would mean rewriting those).
// It is never a laboratory record:
//   - every system-wide reader and nightly job leaves it out with the practice lab (server/practiceLab.ts NOT_PRACTICE now
//     covers both), so it is in no roll-up, count, readiness view, quality indicator, CLIA registry or site list;
//   - no module runs in it: a lab route of any module is refused here (LEADERSHIP_LOCATION), and the screens show only Shared
//     files and Members (shared/leadershipLocation.ts leadershipScreenAllowed);
//   - unlike the practice lab, nobody is added automatically (syncPracticeMemberships never touches it, and a membership in it
//     doesn't reach the practice lab), and invitations work, so its owner and admins choose exactly who is in it, on the
//     organization's seat pool like any lab; nobody in a facility lab reaches it without one.
//
// Shared files (lab_shared_files): upload (100 MB; PDF, CSV, XLSX, XLS, DOCX, ZIP, text, PNG, JPG, the type read from the file's
// own bytes; web pages and scripts refused) after confirming the file holds no patient information, list, download, and remove
// with a reason (the row stays with who, when and why; the bytes go). Every upload, download and removal writes one audit row.
// Reach: the location's members, and Veritas support with access on, who read and download but don't upload or remove. A
// view-only seat reads and downloads. Anyone else may remove only a file they uploaded; the owner and admins remove any.

import type { Express } from "express";
import { createHash } from "node:crypto";
import { logAudit } from "./audit";
import { checkUploadForPhi } from "./phiUploadCheck";
import { editSeatInLab, managesLab } from "./seatContext";
import { vlsContext } from "./vlsSupport";
import { detectPhi } from "@shared/phiPatterns";
import { labRouteModule, routeModule } from "@shared/moduleVisibility";
import { LEADERSHIP_FILE_MAX_MB, LEADERSHIP_FILE_TYPES, LEADERSHIP_NOT_A_LAB } from "@shared/leadershipLocation";

export function isLeadershipLab(sqlite: any, labId: number | null | undefined): boolean {
  if (labId == null || !Number.isFinite(Number(labId))) return false;
  try {
    return Number((sqlite.prepare("SELECT COALESCE(is_leadership, 0) AS f FROM labs WHERE id = ?").get(Number(labId)) as any)?.f || 0) === 1;
  } catch { return false; }
}

/** A lab route of a module asked inside a leadership location: the module, else null (labScopeMiddleware answers 403). */
export function leadershipModuleRefused(sqlite: any, labId: number, req: any): string | null {
  if (!isLeadershipLab(sqlite, labId)) return null;
  const routePath = typeof req.route?.path === "string" ? req.route.path : String(req.originalUrl || req.url || "");
  return labRouteModule(routePath, req.method) ?? null;
}

/**
 * An older module route with no lab in its path (/api/studies, /api/veritamap/...) whose active-lab header names a leadership
 * location: the module, else null. A route that runs labScopeMiddleware is judged there.
 */
export function leadershipModuleRefusedOtherRoute(sqlite: any, req: any): string | null {
  const stack = req.route?.stack;
  if (Array.isArray(stack) && stack.some((s: any) => s.handle?.name === "labScopeMiddleware")) return null;
  const hdr = Number(req.headers?.["x-active-lab-id"]);
  if (!Number.isInteger(hdr) || hdr <= 0) return null;
  const routePath = typeof req.route?.path === "string" ? req.route.path : String(req.originalUrl || req.url || "");
  const module = routeModule(routePath, req.method);
  if (!module) return null;
  return isLeadershipLab(sqlite, hdr) ? module : null;
}

export const leadershipRefusalBody = (module: string) => ({ error: LEADERSHIP_NOT_A_LAB, code: "LEADERSHIP_LOCATION", module });

/** The file's format from its own bytes and name; null for anything not taken (web pages, scripts, programs, unknown). */
export function sharedFileFormat(buffer: Buffer, name: string): { format: string; mime: string } | null {
  const ext = ((String(name || "").toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1]) || "";
  const starts = (bytes: number[]) => bytes.every((b, i) => buffer[i] === b);
  if (!buffer?.length) return null;
  if (starts([0x25, 0x50, 0x44, 0x46, 0x2d])) return { format: "pdf", mime: "application/pdf" };
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { format: "png", mime: "image/png" };
  if (starts([0xff, 0xd8, 0xff])) return { format: "jpg", mime: "image/jpeg" };
  if (starts([0x50, 0x4b, 0x03, 0x04]) || starts([0x50, 0x4b, 0x05, 0x06])) {
    const head = buffer.subarray(0, Math.min(buffer.length, 2 * 1024 * 1024)).toString("latin1");
    if (head.includes("word/")) return { format: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
    if (head.includes("xl/")) return { format: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
    return { format: "zip", mime: "application/zip" };
  }
  if (starts([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return ext === "xls" ? { format: "xls", mime: "application/vnd.ms-excel" } : null;
  // Text: CSV, TSV or plain text only, with no zero bytes, and never a web page or a script whatever its name says.
  if (!["csv", "tsv", "txt"].includes(ext)) return null;
  const sample = buffer.subarray(0, Math.min(buffer.length, 1024 * 1024));
  if (sample.includes(0)) return null;
  const lead = sample.toString("latin1").replace(/^\uFEFF/, "").trimStart().slice(0, 200).toLowerCase();
  if (/^<(!doctype|html|script|svg|\?xml)/.test(lead) || lead.startsWith("<")) return null;
  return ext === "txt" ? { format: "txt", mime: "text/plain; charset=utf-8" } : { format: ext, mime: ext === "tsv" ? "text/tab-separated-values" : "text/csv" };
}

const ACK = new Set(["true", "1", "on", "yes"]);
const LIST_COLS = "id, lab_id, original_filename, file_format, file_size, sha256, note, uploaded_by_user_id, uploaded_by_name, uploaded_at, removed_at, removed_by_name, removal_reason";
const PHI_READ_MAX = 20 * 1024 * 1024;

export function registerLeadershipLocationRoutes(app: Express, deps: { sqlite: () => any; authMiddleware: any; labScopeMiddleware: any; requireWriteAccess: any; adminSecret: () => string | undefined }) {
  const { sqlite, authMiddleware, labScopeMiddleware, requireWriteAccess } = deps;
  const multer = require("multer"); // same CJS load as the other upload routes
  const uploadOne = multer({ storage: multer.memoryStorage(), limits: { fileSize: LEADERSHIP_FILE_MAX_MB * 1024 * 1024, files: 1 } }).single("file");
  const upload = (req: any, res: any, next: any) => uploadOne(req, res, (err: any) => {
    if (err) return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? `The file is too large (the limit is ${LEADERSHIP_FILE_MAX_MB} MB).` : "Upload failed.", code: err.code === "LIMIT_FILE_SIZE" ? "TOO_LARGE" : "UPLOAD_FAILED" });
    if (req.scope?.viaVlsSupport) return vlsContext.run({ actingAs: "vls_support", labId: req.scope.labId, userId: req.userId }, () => next());
    next();
  });
  const userName = (userId: number): string | null => {
    const u = sqlite().prepare("SELECT name, email FROM users WHERE id = ?").get(userId) as any;
    return u ? (u.name || u.email || null) : null;
  };
  /** Only a leadership location holds shared files; anywhere else this is answered as a page that doesn't exist. */
  const here = (req: any, res: any): boolean => {
    if (isLeadershipLab(sqlite(), req.scope?.labId)) return true;
    res.status(404).json({ error: "Shared files are only in a leadership location.", code: "NOT_LEADERSHIP_LOCATION" });
    return false;
  };
  const seatType = (req: any): string | null => (editSeatInLab(sqlite(), req.userId, req.scope.labId, "seat_type") as any)?.seat_type ?? null;
  const manages = (req: any) => !req.scope?.viaVlsSupport && managesLab(sqlite(), req.userId, req.scope.labId);
  const mayUpload = (req: any) => !req.scope?.viaVlsSupport && (manages(req) || seatType(req) !== "view_only");
  const audit = (req: any, action: "create" | "update" | "download", id: number, label: string, before: any, after: any) => logAudit({
    userId: req.userId, ownerUserId: req.scope?.lab?.owner_user_id ?? req.userId, module: "account", action, entityType: "lab_shared_file",
    entityId: id, entityLabel: label, before: before ?? undefined, after: { ...after, lab_id: req.scope.labId }, ipAddress: req.ip,
  });
  const fileIn = (req: any): any => {
    const id = Number(req.params.fileId);
    return Number.isInteger(id) && id > 0 ? sqlite().prepare("SELECT * FROM lab_shared_files WHERE id = ? AND lab_id = ?").get(id, req.scope.labId) ?? null : null;
  };

  app.get("/api/labs/:labId/shared-files", authMiddleware, labScopeMiddleware, (req: any, res: any) => {
    if (!here(req, res)) return;
    const rows = sqlite().prepare(`SELECT ${LIST_COLS} FROM lab_shared_files WHERE lab_id = ? ORDER BY id DESC`).all(req.scope.labId) as any[];
    const canRemoveAll = manages(req);
    res.json({
      files: rows.map((r) => ({ ...r, can_remove: !r.removed_at && !req.scope?.viaVlsSupport && (canRemoveAll || r.uploaded_by_user_id === req.userId) })),
      canUpload: mayUpload(req), maxMb: LEADERSHIP_FILE_MAX_MB, types: LEADERSHIP_FILE_TYPES,
    });
  });

  // Upload one file. The form carries `file`, `hipaaAcknowledged` and an optional `note`.
  app.post("/api/labs/:labId/shared-files", authMiddleware, labScopeMiddleware, requireWriteAccess, upload, async (req: any, res: any) => {
    if (!here(req, res)) return;
    if (req.scope?.viaVlsSupport) return res.status(403).json({ error: "Veritas support reads and downloads shared files but doesn't upload them.", code: "VLS_SUPPORT_READ_ONLY" });
    if (!mayUpload(req)) return res.status(403).json({ error: "A view-only seat reads and downloads shared files but doesn't upload them.", code: "VIEW_ONLY" });
    if (!ACK.has(String(req.body?.hipaaAcknowledged ?? "").toLowerCase())) {
      return res.status(400).json({ error: "Confirm the file contains no patient information before it is uploaded.", code: "HIPAA_ACK_REQUIRED" });
    }
    if (!req.file?.buffer?.length) return res.status(400).json({ error: "Choose a file", code: "NO_FILE" });
    const name = String(req.file.originalname || "file").replace(/[\r\n"\\/]/g, "").slice(0, 200) || "file";
    const kind = sharedFileFormat(req.file.buffer, name);
    if (!kind) return res.status(400).json({ error: `That file type isn't accepted. Use ${LEADERSHIP_FILE_TYPES}.`, code: "BAD_TYPE" });
    const note = String(req.body?.note ?? "").trim().slice(0, 500);
    if (note && detectPhi(note).length) return res.status(400).json({ error: "That note looks like patient information. Give it without that.", code: "PHI_REFUSED" });
    const now = new Date().toISOString();
    const sha = createHash("sha256").update(req.file.buffer).digest("hex");
    const id = Number(sqlite().prepare(
      `INSERT INTO lab_shared_files (lab_id, original_filename, file_format, mime_type, file_size, sha256, file_data, note, hipaa_acknowledged, hipaa_ack_at, uploaded_by_user_id, uploaded_by_name, uploaded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
    ).run(req.scope.labId, name, kind.format, kind.mime, req.file.buffer.length, sha, req.file.buffer, note || null, now, req.userId, userName(req.userId), now).lastInsertRowid);
    audit(req, "create", id, `Shared file uploaded: ${name}`, null, { filename: name, format: kind.format, size: req.file.buffer.length, sha256: sha, hipaa_acknowledged: true });
    // PHI guard (Q56 item 4): warn, never block. Word, Excel and text files are read up to 20 MB; PDFs, images and ZIPs aren't.
    let phiWarning: string | null = null;
    const readable = ["docx", "xlsx", "txt", "csv", "tsv"].includes(kind.format);
    if (readable && req.file.buffer.length <= PHI_READ_MAX) {
      phiWarning = (await checkUploadForPhi(req.file.buffer, ["csv", "tsv"].includes(kind.format) ? "txt" : kind.format)).message;
    } else if (readable) {
      phiWarning = "This file is too large for VeritaAssure to read for patient information. Check it before you share it.";
    }
    res.status(201).json({ ...(sqlite().prepare(`SELECT ${LIST_COLS} FROM lab_shared_files WHERE id = ?`).get(id) as any), phiWarning });
  });

  app.get("/api/labs/:labId/shared-files/:fileId/download", authMiddleware, labScopeMiddleware, (req: any, res: any) => {
    if (!here(req, res)) return;
    const f = fileIn(req);
    if (!f) return res.status(404).json({ error: "File not found" });
    if (f.removed_at || !f.file_data) return res.status(410).json({ error: "That file was removed", code: "FILE_REMOVED" });
    audit(req, "download", f.id, `Shared file downloaded: ${f.original_filename}`, null, { filename: f.original_filename, size: f.file_size });
    res.setHeader("Content-Type", f.mime_type || "application/octet-stream");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Disposition", `attachment; filename="${String(f.original_filename).replace(/[^\w.\- ]+/g, "_")}"`);
    res.send(Buffer.from(f.file_data));
  });

  app.post("/api/labs/:labId/shared-files/:fileId/remove", authMiddleware, labScopeMiddleware, requireWriteAccess, (req: any, res: any) => {
    if (!here(req, res)) return;
    if (req.scope?.viaVlsSupport) return res.status(403).json({ error: "Veritas support doesn't remove shared files.", code: "VLS_SUPPORT_READ_ONLY" });
    const f = fileIn(req);
    if (!f) return res.status(404).json({ error: "File not found" });
    if (f.removed_at) return res.status(409).json({ error: "That file was already removed", code: "ALREADY_REMOVED" });
    if (!manages(req) && f.uploaded_by_user_id !== req.userId) {
      return res.status(403).json({ error: "Only the person who uploaded it, the owner or an admin removes a shared file.", code: "NOT_YOUR_FILE" });
    }
    const reason = String(req.body?.reason ?? "").trim().slice(0, 1000);
    if (!reason) return res.status(400).json({ error: "Enter why this file is being removed", code: "REASON_REQUIRED" });
    if (detectPhi(reason).length) return res.status(400).json({ error: "That reason looks like patient information. Give it without that.", code: "PHI_REFUSED" });
    const now = new Date().toISOString();
    sqlite().prepare("UPDATE lab_shared_files SET file_data = NULL, removed_at = ?, removed_by_user_id = ?, removed_by_name = ?, removal_reason = ? WHERE id = ? AND removed_at IS NULL")
      .run(now, req.userId, userName(req.userId), reason, f.id);
    audit(req, "update", f.id, `Shared file removed: ${f.original_filename}`, { filename: f.original_filename, size: f.file_size }, { removed: true, reason });
    res.json(sqlite().prepare(`SELECT ${LIST_COLS} FROM lab_shared_files WHERE id = ?`).get(f.id));
  });

  // POST /api/admin/organizations/:orgId/leadership-location (header x-admin-secret only). Makes an organization's one
  // leadership location: a lab with no CLIA number, is_leadership 1, the organization's plan, owned by ownerUserId, with
  // adminUserIds as admins. A dry run unless dryRun is false. Refuses an organization that already has one, and sends nothing.
  app.post("/api/admin/organizations/:orgId/leadership-location", (req: any, res: any) => {
    const secret = deps.adminSecret();
    if (!secret || req.headers["x-admin-secret"] !== secret) return res.status(403).json({ error: "forbidden" });
    const db = sqlite();
    const orgId = Number(req.params.orgId);
    const b = req.body || {};
    const org = db.prepare("SELECT id, name FROM organizations WHERE id = ?").get(orgId) as any;
    if (!org) return res.status(404).json({ error: "organization not found" });
    const existing = db.prepare("SELECT id, lab_name FROM labs WHERE organization_id = ? AND COALESCE(is_leadership, 0) = 1 AND retired_at IS NULL").get(orgId) as any;
    if (existing) return res.status(409).json({ error: "This organization already has a leadership location.", code: "ALREADY_HAS_ONE", labId: existing.id, labName: existing.lab_name });
    const ownerId = Number(b.ownerUserId);
    const owner = Number.isInteger(ownerId) && ownerId > 0 ? db.prepare("SELECT id, name, email FROM users WHERE id = ?").get(ownerId) as any : null;
    if (!owner) return res.status(400).json({ error: "ownerUserId must be an existing user", code: "BAD_OWNER" });
    const adminIds: number[] = Array.from(new Set((Array.isArray(b.adminUserIds) ? b.adminUserIds : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0 && n !== ownerId)));
    const missing = adminIds.filter((id) => !db.prepare("SELECT 1 FROM users WHERE id = ?").get(id));
    if (missing.length) return res.status(400).json({ error: "Every admin must be an existing user", code: "BAD_ADMIN", missing });
    const labName = String(b.labName || `${org.name} Leadership (not a laboratory record)`).trim().slice(0, 200);
    const timeZone = String(b.timeZone || "America/New_York").trim();
    try { new Intl.DateTimeFormat("en-US", { timeZone }); } catch { return res.status(400).json({ error: "timeZone must be an IANA zone", code: "BAD_TIME_ZONE" }); }
    // The organization's plan, read from its labs, so the location's gates read as theirs do.
    const plan = (db.prepare("SELECT plan, COUNT(*) AS n FROM labs WHERE organization_id = ? AND retired_at IS NULL AND COALESCE(is_leadership, 0) = 0 GROUP BY plan ORDER BY n DESC LIMIT 1").get(orgId) as any)?.plan || "enterprise";
    const planOut = { organizationId: orgId, organizationName: org.name, labName, ownerUserId: ownerId, ownerName: owner.name, adminUserIds: adminIds, plan, timeZone };
    if (b.dryRun !== false) return res.json({ dryRun: true, plan: planOut });
    const now = new Date().toISOString(), far = "2099-12-31T00:00:00.000Z";
    let labId = 0;
    db.transaction(() => {
      labId = Number(db.prepare(
        `INSERT INTO labs (clia_number, lab_name, owner_user_id, accreditation_cap, accreditation_tjc, accreditation_cola, accreditation_aabb,
           clia_locked, lab_name_locked, plan, subscription_status, subscription_expires_at, plan_expires_at, stripe_customer_id, stripe_subscription_id,
           parent_warehouse_lab_id, organization_id, is_leadership, time_zone, created_at, updated_at)
         VALUES (NULL, ?, ?, 0, 0, 0, 0, 0, 0, ?, 'active', ?, ?, NULL, NULL, NULL, ?, 1, ?, ?, ?)`
      ).run(labName, ownerId, plan, far, far, orgId, timeZone, now, now).lastInsertRowid);
      db.prepare(`INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at)
                  VALUES (?, ?, 'owner', '{}', 'active', 0, ?, ?, ?)`).run(labId, ownerId, now, now, now);
      for (const a of adminIds) {
        db.prepare(`INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at)
                    VALUES (?, ?, 'admin', '{}', 'active', 0, ?, ?, ?)`).run(labId, a, now, now, now);
      }
    })();
    logAudit({ userId: 0, ownerUserId: ownerId, module: "admin", action: "create", entityType: "leadership_location", entityId: labId,
      entityLabel: `Leadership location for ${org.name}: ${labName}`, after: { ...planOut, labId }, ipAddress: req.ip });
    console.log(`[ADMIN] leadership-location org=${orgId} lab=${labId} owner=${ownerId} admins=${adminIds.join(",")} at=${now}`);
    res.json({ ok: true, labId, plan: planOut });
  });
}
