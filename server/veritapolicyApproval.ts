// server/veritapolicyApproval.ts
//
// Shared helpers for the VeritaPolicy approval workflow extension
// (parking-lot policy-approval, scoped 2026-05-29). Phase 1 surfaces:
// default-manuals seeding, file path resolution under /data/policies,
// SHA-256 hashing for tamper detection, DOCX -> HTML rendering via
// mammoth, and per-lab audit log writes.
//
// Storage layout on the Railway volume:
//   /data/policies/<lab_id>/<document_id>/v<version_number>/document.<ext>
// File path stored in policy_versions.file_path is RELATIVE to /data/policies
// (form: "<lab_id>/<document_id>/v<n>/document.<ext>") so the volume mount
// path can change without rewriting rows.

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { labGroupSignerIds } from "./labGroups";
import { seatTypeInLabSql } from "./seatContext";
import { versionLabel } from "../shared/policyVersion";
import { clericalPendingStep } from "./policyClerical";
import { priorSystemNameHidden } from "./priorSystemName";

export const POLICY_STORAGE_ROOT =
  process.env.POLICY_STORAGE_ROOT || "/data/policies";

// First-use defaults: seeded the first time a lab interacts with manuals.
// Matches CLIA-lab departmental organization most labs already use.
export const DEFAULT_MANUALS: { name: string; description: string }[] = [
  { name: "Chemistry", description: "Routine chemistry, immunochemistry, drug testing." },
  { name: "Hematology", description: "CBC, differentials, coagulation auxiliary tests." },
  { name: "Coagulation", description: "PT, PTT, fibrinogen, D-dimer, factor assays." },
  { name: "Microbiology", description: "Culture, identification, susceptibility, molecular." },
  { name: "Urinalysis", description: "Macroscopic, dipstick, microscopic." },
  { name: "Blood Bank / Transfusion Services", description: "Type and screen, crossmatch, antibody work." },
  { name: "Point of Care", description: "Glucose, blood gas, hCG, lactate, troponin POC." },
  { name: "Specimen Handling", description: "Collection, transport, processing, storage, rejection criteria." },
  { name: "Quality Assurance", description: "QC, PT, validation, verification, performance monitoring." },
  { name: "Safety and Compliance", description: "Chemical hygiene, biosafety, exposure control, OSHA." },
];

export function seedDefaultManualsIfEmpty(sqlite: any, labId: number): void {
  const existing = sqlite
    .prepare("SELECT COUNT(*) as cnt FROM policy_manuals WHERE lab_id = ? AND archived_at IS NULL")
    .get(labId) as { cnt: number };
  if (existing && existing.cnt > 0) return;
  const insert = sqlite.prepare(
    "INSERT INTO policy_manuals (lab_id, name, description, display_order) VALUES (?, ?, ?, ?)"
  );
  DEFAULT_MANUALS.forEach((m, idx) => {
    try {
      insert.run(labId, m.name, m.description, idx);
    } catch (err: any) {
      console.error(`[veritapolicyApproval seedDefaultManuals] insert failed:`, err.message);
    }
  });
}

// Build absolute filesystem path for a stored policy version.
export function resolveVersionFilePath(relativePath: string): string {
  return path.join(POLICY_STORAGE_ROOT, relativePath);
}

// Build the relative path that goes into policy_versions.file_path.
export function buildVersionRelativePath(
  labId: number,
  documentId: number,
  versionNumber: number,
  ext: string
): string {
  return path
    .join(String(labId), String(documentId), `v${versionNumber}`, `document.${ext}`)
    .replace(/\\/g, "/");
}

// Ensure parent directory exists, then write the buffer atomically (write
// to tmp, rename) so a crashed write does not leave a half-file in the
// version tree.
export function writeVersionBuffer(relativePath: string, buffer: Buffer): void {
  const abs = resolveVersionFilePath(relativePath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = abs + ".tmp";
  fs.writeFileSync(tmp, buffer);
  fs.renameSync(tmp, abs);
}

// SHA-256 of a file content buffer. Used for tamper-detection at signature
// time (policy_signoffs.signed_document_hash) and at attestation
// (policy_attestations.attested_document_hash).
export function hashBuffer(buffer: Buffer): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

// Read file content from the volume given the relative path.
export function readVersionBuffer(relativePath: string): Buffer {
  return fs.readFileSync(resolveVersionFilePath(relativePath));
}

// Map an uploaded MIME type to the canonical file extension we store.
// Accepted document formats (2026-10-16, Q47 = 1: "we accept fewer document file types"). DOCX, PDF and
// HTML as before, plus Excel (.xlsx; legacy .xls is stored and downloadable but not previewed, since ExcelJS
// cannot read it and SheetJS is not used), PNG/JPG images, and plain text.
export type DocFormat = "docx" | "pdf" | "html" | "xlsx" | "xls" | "png" | "jpg" | "txt";
export const ACCEPTED_DOC_DESCRIPTION = "Word (DOCX), PDF, HTML, Excel (XLSX or XLS), image (PNG or JPG) or text (TXT)";

const startsWith = (b: Buffer | undefined, sig: number[]) => !!b && b.length >= sig.length && sig.every((v, i) => b[i] === v);

// The format, decided from the file's own bytes where the format has a signature, so a renamed or
// mislabelled file is never stored as the wrong type (DOCX and XLSX are both ZIP files; the part names
// inside tell them apart). HTML and text have no signature, so their name or MIME type decides, and text
// must be valid UTF-8 with no NUL bytes. Without a buffer (legacy callers) the name/MIME rules apply.
export function canonicalFormatFromMimeAndName(
  mimetype: string,
  originalName: string,
  buffer?: Buffer
): DocFormat | null {
  const lowerName = originalName.toLowerCase();
  const ext = (lowerName.match(/\.([a-z0-9]+)$/) || [])[1] || "";
  if (buffer) {
    if (startsWith(buffer, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "pdf"; // %PDF-
    if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
    if (startsWith(buffer, [0xff, 0xd8, 0xff])) return "jpg";
    if (startsWith(buffer, [0x50, 0x4b, 0x03, 0x04])) {
      // ZIP: OOXML part names are stored uncompressed in the local headers.
      const head = buffer.subarray(0, Math.min(buffer.length, 2 * 1024 * 1024)).toString("latin1");
      if (head.includes("word/")) return "docx";
      if (head.includes("xl/")) return "xlsx";
      return null;
    }
    if (startsWith(buffer, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return ext === "xls" ? "xls" : null; // OLE: legacy Excel only
    if (buffer.includes(0)) return null;
    if (ext === "html" || ext === "htm" || mimetype === "text/html") return "html";
    if (ext === "txt" || mimetype === "text/plain") {
      try { new TextDecoder("utf-8", { fatal: true }).decode(buffer); return "txt"; } catch { return null; }
    }
    return null;
  }
  if (mimetype === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || ext === "docx") return "docx";
  if (mimetype === "application/pdf" || ext === "pdf") return "pdf";
  if (mimetype === "text/html" || ext === "html" || ext === "htm") return "html";
  if (mimetype === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" || ext === "xlsx") return "xlsx";
  if (mimetype === "application/vnd.ms-excel" || ext === "xls") return "xls";
  if (mimetype === "image/png" || ext === "png") return "png";
  if (mimetype === "image/jpeg" || ext === "jpg" || ext === "jpeg") return "jpg";
  if (mimetype === "text/plain" || ext === "txt") return "txt";
  return null;
}

// Download Content-Type for each stored format.
export const DOC_MIME: Record<DocFormat, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
  html: "text/html; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
  png: "image/png",
  jpg: "image/jpeg",
  txt: "text/plain; charset=utf-8",
};

// Formats the render routes send as the raw file (the viewer shows them in a frame or an image tag).
export function inlineDocContentType(format: string): string | null {
  return format === "pdf" ? "application/pdf" : format === "png" ? "image/png" : format === "jpg" ? "image/jpeg" : null;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// The HTML preview for every format the render routes return as JSON, other than DOCX (mammoth, above):
// HTML as stored; text escaped in a <pre>; XLSX as one escaped table per sheet (capped); XLS a download note.
export async function htmlForStoredFormat(buffer: Buffer, format: string): Promise<string> {
  if (format === "txt") return `<pre style="white-space:pre-wrap;font-family:inherit">${escapeHtml(buffer.toString("utf-8"))}</pre>`;
  if (format === "xls") return "<p>This is an older Excel file (.xls). Use Download to open it in Excel.</p>";
  if (format === "xlsx") {
    const { default: ExcelJS } = await import("exceljs");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as any);
    const MAX_ROWS = 2000, MAX_COLS = 60;
    const parts: string[] = [];
    wb.eachSheet((ws: any) => {
      parts.push(`<h3>${escapeHtml(String(ws.name || "Sheet"))}</h3>`);
      const rows: string[] = [];
      let n = 0;
      ws.eachRow({ includeEmpty: false }, (row: any) => {
        if (n++ >= MAX_ROWS) return;
        const cells: string[] = [];
        const count = Math.min(row.cellCount || 0, MAX_COLS);
        for (let c = 1; c <= count; c++) cells.push(`<td>${escapeHtml(String(row.getCell(c).text ?? ""))}</td>`);
        rows.push(`<tr>${cells.join("")}</tr>`);
      });
      parts.push(rows.length ? `<table border="1" cellpadding="4" style="border-collapse:collapse">${rows.join("")}</table>` : "<p>(empty sheet)</p>");
      if (n > MAX_ROWS) parts.push(`<p>Showing the first ${MAX_ROWS} rows. Use Download for the full workbook.</p>`);
    });
    return parts.join("") || "<p>(no sheets)</p>";
  }
  return buffer.toString("utf-8");
}

// Try to extract a clean title from the file. DOCX: pull from core
// properties via mammoth's docPropertiesReader if available, else strip
// the extension off the original filename. PDF / HTML: just use the
// filename. The lab user can rename afterward.
export async function extractTitle(
  buffer: Buffer,
  format: DocFormat,
  originalName: string
): Promise<string> {
  const fallback = originalName.replace(/\.[^/.]+$/, "").trim();
  if (format !== "docx") return fallback || "Untitled Policy";
  try {
    const mammoth: any = require("mammoth");
    // mammoth has no direct core-properties reader; convert to text
    // and use the first non-empty line as the title heuristic.
    const result = await mammoth.extractRawText({ buffer });
    const text = String(result?.value || "").trim();
    if (text) {
      const firstLine = text.split(/\r?\n/).find((line: string) => line.trim().length > 0);
      if (firstLine) {
        const trimmed = firstLine.trim().slice(0, 200);
        if (trimmed.length >= 3) return trimmed;
      }
    }
  } catch (err: any) {
    console.error("[veritapolicyApproval extractTitle docx]", err.message);
  }
  return fallback || "Untitled Policy";
}

// Render DOCX content to HTML for inline preview. Returns the HTML
// fragment plus any conversion messages (footnotes, unrecognized styles).
export async function renderDocxToHtml(
  buffer: Buffer
): Promise<{ html: string; messages: { type: string; message: string }[] }> {
  const mammoth: any = require("mammoth");
  const result = await mammoth.convertToHtml({ buffer });
  return {
    html: String(result.value || ""),
    messages: Array.isArray(result.messages) ? result.messages : [],
  };
}

// ── Phase 2: workflow engine ────────────────────────────────────────────
//
// State machine:
//
//     draft ───── submit-for-review ─────> in_review
//     in_review ─ approve (final step) ──> approved
//     in_review ─ reject ────────────────> draft
//     approved ── periodic review trigger > expired (Phase 5)
//     any state ─ archive ───────────────> archived
//
// Self-approval rule: blocked unless step.allow_self_approval = 1.
// Owner of the document cannot approve a step assigned to them unless the
// workflow step explicitly allows it.
//
// required_role values accepted in Phase 2:
//   'specific_user'         -> only step.specific_user_id can approve
//   'any_active_seat'       -> owner, admin, or any user with active seat
//   'any_view_only_seat'    -> any user with a view-only seat
//   'medical_director'      -> Phase 3 will tag specific users with this
//                              CLIA role; in Phase 2 it falls back to
//                              "any view-only seat".
//   'technical_consultant'  -> same fallback as medical_director.
//   'technical_supervisor'  -> same fallback as medical_director.
//
// Default workflow library seeded the first time a lab queries workflows.
export const DEFAULT_WORKFLOWS: {
  name: string;
  description: string;
  steps: { name: string; required_role: string }[];
}[] = [
  {
    name: "Lab Director approval (1 step)",
    description: "Single-step approval by the medical director or designee.",
    steps: [
      {
        name: "Medical Director or Designee Approval",
        required_role: "medical_director",
      },
    ],
  },
  {
    name: "TC review then LD approval (2 steps)",
    description:
      "Technical Consultant reviews technical accuracy, then Medical Director or Designee approves.",
    steps: [
      { name: "Technical Consultant Review", required_role: "technical_consultant" },
      { name: "Medical Director or Designee Approval", required_role: "medical_director" },
    ],
  },
];

export function seedDefaultWorkflowsIfEmpty(sqlite: any, labId: number): void {
  const existing = sqlite
    .prepare(
      "SELECT COUNT(*) as cnt FROM policy_approval_workflows WHERE lab_id = ? AND archived_at IS NULL"
    )
    .get(labId) as { cnt: number };
  if (existing && existing.cnt > 0) return;
  DEFAULT_WORKFLOWS.forEach((wf, idx) => {
    try {
      const result = sqlite
        .prepare(
          "INSERT INTO policy_approval_workflows (lab_id, name, description, is_default) VALUES (?, ?, ?, ?)"
        )
        .run(labId, wf.name, wf.description, idx === 0 ? 1 : 0);
      const workflowId = Number(result.lastInsertRowid);
      wf.steps.forEach((step, stepIdx) => {
        sqlite
          .prepare(
            "INSERT INTO policy_approval_steps (workflow_id, step_order, step_name, required_role) VALUES (?, ?, ?, ?)"
          )
          .run(workflowId, stepIdx + 1, step.name, step.required_role);
      });
    } catch (err: any) {
      console.error("[veritapolicyApproval seedDefaultWorkflows]", err.message);
    }
  });
}

// Resolve the ACTIVE member who is this lab's designated Medical Director, if
// any. The designation lives on labs.medical_director_email and may name a
// person who is still a PENDING invite (no user account yet). We only treat a
// director as "designated" for routing once that email matches an ACTIVE
// lab_members row — i.e. the director has accepted and has a login. Until then
// this returns null and callers keep the permissive fallback, so a lab is
// never locked out of policy approvals while its director invite is pending.
// Returns the director's user_id, or null when unset / not-yet-active.
export function resolveActiveMedicalDirectorUserId(
  sqlite: any,
  labId: number
): number | null {
  try {
    const lab = sqlite
      .prepare("SELECT medical_director_email FROM labs WHERE id = ?")
      .get(labId) as { medical_director_email?: string | null } | undefined;
    const email = String(lab?.medical_director_email || "").trim().toLowerCase();
    if (!email) return null;
    const row = sqlite
      .prepare(
        `SELECT lm.user_id
           FROM lab_members lm
           JOIN users u ON u.id = lm.user_id
          WHERE lm.lab_id = ? AND lm.status = 'active'
            AND lower(u.email) = ?
          LIMIT 1`
      )
      .get(labId, email) as { user_id?: number } | undefined;
    return row && row.user_id != null ? Number(row.user_id) : null;
  } catch {
    return null;
  }
}

// True when a policy version is flagged as a MAJOR revision. A major revision's
// medical_director step is restricted to the actual designated Medical Director
// with the owner/admin "or designee" fallback removed (per the lab's policy that
// substantive changes require the director personally). Set at upload time.
export function isVersionMajorRevision(
  sqlite: any,
  versionId: number | null | undefined
): boolean {
  if (versionId == null) return false;
  try {
    const row = sqlite
      .prepare("SELECT is_major_revision FROM policy_versions WHERE id = ?")
      .get(versionId) as { is_major_revision?: number } | undefined;
    return !!(row && Number(row.is_major_revision) === 1);
  } catch {
    return false;
  }
}

// Resolve whether a user can approve a given workflow step. Returns
// { ok: true } or { ok: false, reason } so callers can return a useful
// 403 message to the client.
// Per-manual approver override (#39 MediaLab parity). Returns the user_ids a
// manual designates for a given workflow-step role, or null when the manual has
// no mapping for that role (callers then fall back to the generic role rule).
// specific_user steps are already user-scoped and are never overridden.
export function manualApproverUserIds(
  sqlite: any,
  labId: number,
  manualId: number | null | undefined,
  requiredRole: string
): number[] | null {
  if (manualId == null || requiredRole === "specific_user") return null;
  const rows = sqlite
    .prepare(
      `SELECT user_id FROM policy_manual_approvers
        WHERE lab_id = ? AND manual_id = ? AND required_role = ?`
    )
    .all(labId, manualId, requiredRole) as { user_id: number }[];
  return rows.length ? rows.map((r) => r.user_id) : null;
}

// Is this user blocked from approving a step because they uploaded the document? Blocked unless the step allows
// the author to approve it (per-step switch, Q187 = 2), or the step is the Medical Director step and the user is the
// lab's designated, active Medical Director (Michael 2026-10-14, Q188 = 1; CLIA 493.1251(d): the laboratory director
// approves, signs and dates procedures). The director exception does not extend to owner/admin designees.
export function authorBlockedFromStep(
  sqlite: any,
  labId: number,
  userId: number,
  documentOwnerId: number,
  stepRow: { required_role: string; allow_self_approval: number }
): boolean {
  if (userId !== documentOwnerId || stepRow.allow_self_approval) return false;
  if (stepRow.required_role === "medical_director" && resolveActiveMedicalDirectorUserId(sqlite, labId) === userId) return false;
  return true;
}

// Whose own work the version in front of the approvers is, for the author rule above. It's the document's owner, as always, except
// for a version received from the organization's system document (server/policySharedDocuments.ts): nobody in this laboratory
// wrote that one, so it's the person who wrote it, and the laboratory's document owner may sign like anyone else on the route.
export function versionAuthorId(sqlite: any, doc: { owner_user_id: number; current_version_id?: number | null }): number {
  if (doc.current_version_id == null) return doc.owner_user_id;
  try {
    const received = sqlite.prepare(
      "SELECT v.uploaded_by FROM policy_shared_versions sv JOIN policy_versions v ON v.id = sv.version_id WHERE sv.version_id = ?"
    ).get(doc.current_version_id) as { uploaded_by: number } | undefined;
    return received ? received.uploaded_by : doc.owner_user_id;
  } catch {
    return doc.owner_user_id;
  }
}

export function canUserApproveStep(
  sqlite: any,
  args: {
    userId: number;
    labId: number;
    documentOwnerId: number;
    stepRow: {
      required_role: string;
      specific_user_id: number | null;
      approver_group_id?: number | null;
      allow_self_approval: number;
    };
    // When true, a medical_director step is restricted to the designated
    // Medical Director only (no owner/admin designee, no permissive fallback).
    isMajorRevision?: boolean;
    // The document's manual (department). When set and the manual designates
    // approver(s) for this step's role, eligibility narrows to exactly them.
    manualId?: number | null;
  }
): { ok: true } | { ok: false; reason: string } {
  const { userId, labId, documentOwnerId, stepRow } = args;
  // Self-approval guard first: blocks regardless of role match unless
  // allow_self_approval is explicitly enabled on the step.
  if (authorBlockedFromStep(sqlite, labId, userId, documentOwnerId, stepRow)) {
    return {
      ok: false,
      reason: "Self-approval is blocked on this workflow step. Ask a different reviewer.",
    };
  }
  const role = stepRow.required_role;
  // A group step goes to whichever member signs first (Michael 2026-11-04). The group already names the people, so a
  // manual's approvers and the role rules below don't apply, the same as a step for one named person.
  if (role === "group") {
    if (stepRow.approver_group_id == null) return { ok: false, reason: "Step misconfigured: group not set" };
    return labGroupSignerIds(sqlite, labId, stepRow.approver_group_id).includes(userId)
      ? { ok: true }
      : { ok: false, reason: "This step goes to a group you are not in." };
  }
  // Per-manual approver override takes precedence over the generic role rule
  // (and over the designated-MD routing): if the document's manual names
  // approver(s) for this role, only they may approve. Self-approval already
  // guarded above, so an owner who is also a mapped approver is still blocked
  // from self-approval unless the step opts in.
  const mappedApprovers = manualApproverUserIds(sqlite, labId, args.manualId, role);
  if (mappedApprovers && mappedApprovers.length > 0) {
    if (!mappedApprovers.includes(userId)) {
      return {
        ok: false,
        reason:
          "This manual routes this step to its designated approver(s); you are not one of them.",
      };
    }
    const stillMember = sqlite
      .prepare(`SELECT 1 FROM lab_members WHERE user_id = ? AND lab_id = ? AND status = 'active' LIMIT 1`)
      .get(userId, labId);
    return stillMember ? { ok: true } : { ok: false, reason: "Not an active member of this lab" };
  }
  if (role === "specific_user") {
    if (stepRow.specific_user_id == null)
      return { ok: false, reason: "Step misconfigured: specific user not set" };
    return userId === stepRow.specific_user_id
      ? { ok: true }
      : { ok: false, reason: "This step is assigned to a specific user other than you." };
  }
  // For everything else, check the user's relationship to this lab.
  // The member's one seat in this lab, as requireModuleEdit reads it (server/seatContext.ts seatTypeInLabSql): tied to the lab
  // before a seat with no lab under the lab's owner (Q287 = 1), a writer seat before a Staff seat. No seat reads as active.
  const member = sqlite
    .prepare(
      `SELECT lm.role, COALESCE(${seatTypeInLabSql("lm.user_id", "lm.lab_id")}, 'active') AS seat_type
         FROM lab_members lm
        WHERE lm.user_id = ? AND lm.lab_id = ? AND lm.status = 'active'
        LIMIT 1`
    )
    .get(userId, labId) as { role?: string; seat_type?: string } | undefined;
  if (!member) return { ok: false, reason: "Not a member of this lab" };
  if (role === "any_active_seat") {
    if (member.seat_type === "active" || member.role === "owner" || member.role === "admin") {
      return { ok: true };
    }
    return { ok: false, reason: "This step requires an active (writer) seat." };
  }
  // Designated Medical Director routing (tightens the Phase-2 collapse below
  // for 'medical_director' steps). If this lab has named a medical director
  // (labs.medical_director_email) AND that person is an ACTIVE member, the
  // step routes strictly to them, with the lab owner or an admin allowed to
  // sign as "or designee" (the CLIA "medical director or designee" standard;
  // also prevents lock-out when the director is unavailable). If no active
  // director is designated, fall through to the permissive rule below —
  // unchanged behavior for every lab that has not set a director, and for a
  // lab whose director is still a pending invite. Self-approval already guarded.
  if (role === "medical_director") {
    const mdUserId = resolveActiveMedicalDirectorUserId(sqlite, labId);
    // Major revision: strictly the designated Medical Director, no designee,
    // no permissive fall-through. If none is designated, no one can approve.
    if (args.isMajorRevision) {
      if (mdUserId == null) {
        return {
          ok: false,
          reason:
            "This is a major revision. It requires the lab's designated Medical Director to approve, but no active Medical Director is designated. Set one in policy settings.",
        };
      }
      return userId === mdUserId
        ? { ok: true }
        : {
            ok: false,
            reason:
              "This is a major revision. Only the lab's designated Medical Director may approve it (no designee).",
          };
    }
    if (mdUserId != null) {
      if (userId === mdUserId) return { ok: true };
      if (member.role === "owner" || member.role === "admin") return { ok: true };
      return {
        ok: false,
        reason:
          "This step routes to the lab's designated Medical Director or an owner/admin designee.",
      };
    }
    // No active designated director: fall through to the permissive rule.
  }
  // any_view_only_seat, medical_director, technical_consultant,
  // technical_supervisor all collapse to "any view-only seat" in Phase 2.
  // Phase 3 will tag specific users with CLIA roles and tighten this.
  if (
    role === "any_view_only_seat" ||
    role === "medical_director" ||
    role === "technical_consultant" ||
    role === "technical_supervisor" ||
    role === "general_supervisor"
  ) {
    if (
      member.seat_type === "view_only" ||
      member.seat_type === "active" ||
      member.role === "owner" ||
      member.role === "admin"
    ) {
      return { ok: true };
    }
    return { ok: false, reason: "This step requires a reviewer seat." };
  }
  return { ok: false, reason: `Unknown required_role: ${role}` };
}

// Approval delegation (#39). Return the distinct delegator user ids whose
// eligibility `delegateUserId` currently inherits for a step of `role` on a
// document in `manualId`: an active, non-revoked delegation row whose window
// covers `todayStr`, scoped by role (NULL = any role) and manual (NULL = any
// manual; a manual-scoped row never applies to a doc with no manual, since
// `manual_id = NULL` is never true in SQL).
export function delegatorsFor(
  sqlite: any,
  labId: number,
  delegateUserId: number,
  role: string,
  manualId: number | null | undefined,
  todayStr: string
): number[] {
  const rows = sqlite
    .prepare(
      `SELECT DISTINCT from_user_id
         FROM policy_approval_delegations
        WHERE lab_id = ? AND to_user_id = ? AND revoked_at IS NULL
          AND starts_on <= ? AND ends_on >= ?
          AND (required_role IS NULL OR required_role = ?)
          AND (manual_id IS NULL OR manual_id = ?)`
    )
    .all(labId, delegateUserId, todayStr, todayStr, role, manualId ?? null) as {
    from_user_id: number;
  }[];
  return rows.map((r) => r.from_user_id);
}

// canUserApproveStep + delegation. First the direct check; if it passes, done.
// Otherwise, if the user is standing in for a delegator who WOULD pass, allow it
// and report the delegator for audit attribution. Two laundering guards:
//   1) The document owner is never rescued by delegation when self-approval is
//      off (a delegate who is the owner stays blocked).
//   2) The delegator is re-run through canUserApproveStep with userId = the
//      delegator, so if the delegator is the owner under a self-approval block,
//      their own check fails and the delegate inherits nothing.
export function canUserApproveStepDelegated(
  sqlite: any,
  args: Parameters<typeof canUserApproveStep>[1],
  todayStr: string
): { ok: true; viaDelegation?: { delegatorId: number } } | { ok: false; reason: string } {
  const direct = canUserApproveStep(sqlite, args);
  if (direct.ok) return { ok: true };
  // Guard 1: an owner blocked by the self-approval rule cannot be rescued by
  // being someone's delegate.
  if (authorBlockedFromStep(sqlite, args.labId, args.userId, args.documentOwnerId, args.stepRow)) {
    return direct;
  }
  const role = args.stepRow.required_role;
  const delegators = delegatorsFor(sqlite, args.labId, args.userId, role, args.manualId ?? null, todayStr);
  for (const delegatorId of delegators) {
    // Guard 2: re-run the DELEGATOR through the plain check (userId = delegator).
    const asDelegator = canUserApproveStep(sqlite, { ...args, userId: delegatorId });
    if (asDelegator.ok) return { ok: true, viaDelegation: { delegatorId } };
  }
  return direct;
}

// ── Approval routes (Michael 2026-11-04; parity plan Phase 1 item 3) ──
// A route is a workflow and its steps. A step goes to a role, one named person, or any one member of a lab group.
export const APPROVAL_STEP_ROLES: readonly string[] = [
  "medical_director", "technical_consultant", "technical_supervisor", "general_supervisor",
  "any_active_seat", "any_view_only_seat", "specific_user", "group",
];
const ROLE_WORDS: Record<string, string> = {
  medical_director: "Medical director or designee",
  technical_consultant: "Technical consultant",
  technical_supervisor: "Technical supervisor",
  general_supervisor: "General supervisor",
  any_active_seat: "Anyone with an editing seat",
  any_view_only_seat: "Any reviewer",
};

// Who signs a step, in words, for the route screen and the document's submit preview.
export function stepWhoLabel(sqlite: any, labId: number, step: { required_role: string; specific_user_id?: number | null; approver_group_id?: number | null }): string {
  if (step.required_role === "group") {
    const g = sqlite.prepare("SELECT name FROM lab_groups WHERE id = ? AND lab_id = ?").get(step.approver_group_id ?? 0, labId) as any;
    return g ? `Any one member of ${g.name}` : "A group that no longer exists";
  }
  if (step.required_role === "specific_user") {
    const u = sqlite.prepare("SELECT name, email FROM users WHERE id = ?").get(step.specific_user_id ?? 0) as any;
    return u?.name || u?.email || "A person who no longer exists";
  }
  return ROLE_WORDS[step.required_role] || step.required_role.replace(/_/g, " ");
}

// The people a step can name: the lab's active members and its staff logins. A staff login signs without an editing seat.
export function routePeople(sqlite: any, labId: number): { user_id: number; name: string; email: string; staff_login: boolean }[] {
  const rows = sqlite.prepare(
    `SELECT u.id AS user_id, u.name, u.email,
            EXISTS (SELECT 1 FROM user_seats us WHERE us.seat_user_id = u.id AND us.lab_id = ? AND us.status = 'active' AND us.seat_type = 'staff_portal') AS staff_login
       FROM users u
      WHERE COALESCE(u.vls_support, 0) = 0
        AND (EXISTS (SELECT 1 FROM lab_members lm WHERE lm.user_id = u.id AND lm.lab_id = ? AND lm.status = 'active')
          OR EXISTS (SELECT 1 FROM user_seats us WHERE us.seat_user_id = u.id AND us.lab_id = ? AND us.status = 'active' AND us.seat_type = 'staff_portal'))
      ORDER BY COALESCE(u.name, u.email) COLLATE NOCASE`
  ).all(labId, labId, labId) as any[];
  return rows.map((r) => ({ user_id: r.user_id, name: r.name || r.email, email: r.email, staff_login: !!r.staff_login }));
}

// Why a step can't go to who was picked, or null when it can.
export function stepAssigneeProblem(sqlite: any, labId: number, requiredRole: unknown, specificUserId: unknown, approverGroupId: unknown): string | null {
  if (typeof requiredRole !== "string" || !APPROVAL_STEP_ROLES.includes(requiredRole)) return "Pick who signs this step.";
  if (requiredRole === "specific_user") {
    const id = Number(specificUserId);
    if (!Number.isInteger(id) || !routePeople(sqlite, labId).some((p) => p.user_id === id)) return "That person isn't a member or staff login of this lab.";
  }
  if (requiredRole === "group") {
    const g = sqlite.prepare("SELECT retired FROM lab_groups WHERE id = ? AND lab_id = ?").get(Number(approverGroupId), labId) as any;
    if (!g) return "That group isn't one of this lab's groups.";
    if (g.retired) return "That group has been retired. Pick another one.";
  }
  return null;
}

// A route with documents in review is locked: its steps are the ones those documents are moving through.
export function routeLockProblem(sqlite: any, workflowId: number): string | null {
  const n = Number((sqlite.prepare(
    "SELECT COUNT(*) AS n FROM policy_documents WHERE workflow_id = ? AND status = 'in_review' AND archived_at IS NULL"
  ).get(workflowId) as any).n);
  if (n === 0) return null;
  return n === 1
    ? "1 document is in review on this route. Finish or recall it before changing the route."
    : `${n} documents are in review on this route. Finish or recall them before changing the route.`;
}

// Put a route's live steps in the order given (ids), numbered from 1.
export function renumberRouteSteps(sqlite: any, orderedStepIds: number[]): void {
  const update = sqlite.prepare("UPDATE policy_approval_steps SET step_order = ? WHERE id = ?");
  orderedStepIds.forEach((id, i) => update.run(i + 1, id));
}

export function liveRouteStepIds(sqlite: any, workflowId: number): number[] {
  return (sqlite.prepare(
    "SELECT id FROM policy_approval_steps WHERE workflow_id = ? AND archived_at IS NULL ORDER BY step_order ASC"
  ).all(workflowId) as any[]).map((s) => Number(s.id));
}

export function stepHasSignatures(sqlite: any, stepId: number): boolean {
  return !!sqlite.prepare("SELECT 1 FROM policy_signoffs WHERE workflow_step_id = ? LIMIT 1").get(stepId);
}

const userLabel = (sqlite: any, userId: number): string | null => {
  const u = sqlite.prepare("SELECT name, email FROM users WHERE id = ?").get(userId) as any;
  return u?.name || u?.email || null;
};

// Everything waiting for this person to sign in a lab: documents in review whose pending step they can sign today.
// `detail` adds what the editor's bulk approval list shows: the version's label, and whom a delegate would sign for.
export function approvalQueueFor(sqlite: any, labId: number, userId: number, todayStr: string, detail = false) {
  const docs = sqlite.prepare(
    `SELECT id, title, doc_number, owner_user_id, manual_id, current_version_id, updated_at
       FROM policy_documents
      WHERE lab_id = ? AND status = 'in_review' AND archived_at IS NULL`
  ).all(labId) as any[];
  const queue: any[] = [];
  for (const d of docs) {
    const p = getCurrentPendingStep(sqlite, d.id);
    if (!p.step) continue;
    const isMajorRevision = isVersionMajorRevision(sqlite, d.current_version_id);
    const check = canUserApproveStepDelegated(sqlite, {
      userId,
      labId,
      documentOwnerId: versionAuthorId(sqlite, d),
      stepRow: p.step,
      isMajorRevision,
      manualId: d.manual_id ?? null,
    }, todayStr);
    if (!check.ok) continue;
    queue.push({
      document_id: d.id,
      title: d.title,
      doc_number: d.doc_number ?? null,
      manual_id: d.manual_id,
      version_id: d.current_version_id,
      is_major_revision: isMajorRevision,
      updated_at: d.updated_at,
      step_id: p.step.id,
      step_name: p.step.step_name,
      step_order: p.step.step_order,
      total_steps: p.totalSteps,
      ...(detail ? {
        // In a lab whose organization hides the prior system's name, a PolicyStat import's 0.0 reads "No version (carried over)".
        version_label: versionLabel(sqlite.prepare("SELECT version_number, version_major, version_minor FROM policy_versions WHERE id = ?").get(d.current_version_id) as any, priorSystemNameHidden(sqlite, labId)),
        delegator_name: check.viaDelegation ? userLabel(sqlite, check.viaDelegation.delegatorId) : null,
      } : {}),
    });
  }
  return queue;
}

// Does a live route in this lab name this person, directly or through a group? The staff login shows its approvals tile only then.
export function isNamedOnRoute(sqlite: any, labId: number, userId: number): boolean {
  const steps = sqlite.prepare(
    `SELECT s.required_role, s.specific_user_id, s.approver_group_id
       FROM policy_approval_steps s JOIN policy_approval_workflows w ON w.id = s.workflow_id
      WHERE w.lab_id = ? AND w.archived_at IS NULL AND s.archived_at IS NULL
        AND s.required_role IN ('specific_user', 'group')`
  ).all(labId) as any[];
  return steps.some((s) => s.required_role === "specific_user"
    ? s.specific_user_id === userId
    : s.approver_group_id != null && labGroupSignerIds(sqlite, labId, s.approver_group_id).includes(userId));
}

// Resolve the current pending step for a document. Returns the step row
// or null if no step pending (document not in_review, or all steps
// already approved).
export function getCurrentPendingStep(
  sqlite: any,
  documentId: number
): {
  step: {
    id: number;
    workflow_id: number;
    step_order: number;
    step_name: string;
    required_role: string;
    specific_user_id: number | null;
    approver_group_id: number | null;
    allow_self_approval: number;
  } | null;
  totalSteps: number;
  completedSteps: number;
} {
  const doc = sqlite
    .prepare(
      "SELECT id, workflow_id, status, current_version_id FROM policy_documents WHERE id = ?"
    )
    .get(documentId) as any;
  // A clerical correction not yet signed waits on its one step, whatever route the document sits on (server/policyClerical.ts).
  const clerical = doc && doc.status === "in_review" ? clericalPendingStep(sqlite, doc.current_version_id) : null;
  if (!doc || doc.status !== "in_review" || (!doc.workflow_id && !clerical)) {
    return { step: null, totalSteps: 0, completedSteps: 0 };
  }
  const steps = clerical ? [clerical] : sqlite
    .prepare(
      `SELECT id, workflow_id, step_order, step_name, required_role,
              specific_user_id, approver_group_id, allow_self_approval
         FROM policy_approval_steps
        WHERE workflow_id = ? AND archived_at IS NULL
        ORDER BY step_order ASC`
    )
    .all(doc.workflow_id) as any[];
  if (steps.length === 0) {
    return { step: null, totalSteps: 0, completedSteps: 0 };
  }
  // Find first step that has no 'approved' signoff for the current version.
  for (const s of steps) {
    const signoff = sqlite
      .prepare(
        `SELECT 1 FROM policy_signoffs
          WHERE document_id = ?
            AND version_id = ?
            AND workflow_step_id = ?
            AND action = 'approved'
          LIMIT 1`
      )
      .get(documentId, doc.current_version_id, s.id);
    if (!signoff) {
      return {
        step: s,
        totalSteps: steps.length,
        completedSteps: steps.findIndex((x) => x.id === s.id),
      };
    }
  }
  // All steps approved for this version: the caller (approve handler)
  // should flip the document to status='approved'.
  return { step: null, totalSteps: steps.length, completedSteps: steps.length };
}

// Count eligible reviewers for a single workflow step, excluding the
// document owner (because self-approval is blocked unless step
// explicitly opts in). Phase 2.1: lets the client warn the owner at
// submit time if a step has zero eligible approvers, which would leave
// the document stuck in_review forever.
export function countEligibleReviewersForStep(
  sqlite: any,
  args: {
    labId: number;
    documentOwnerId: number;
    stepRow: {
      required_role: string;
      specific_user_id: number | null;
      approver_group_id?: number | null;
      allow_self_approval: number;
    };
    // Mirror canUserApproveStep: a major revision's medical_director step only
    // counts the designated Medical Director (no owner/admin designee).
    isMajorRevision?: boolean;
    // The document's manual (department). When set and mapped, eligibility
    // narrows to the manual's designated approver(s) for this step's role.
    manualId?: number | null;
  }
): number {
  return eligibleReviewerIdsForStep(sqlite, args).size;
}

// The SET of user ids directly eligible to approve a step (owner excluded unless
// the step opts into self-approval). Extracted from countEligibleReviewersForStep
// so delegation can expand it (see countEligibleReviewersForStepDelegated). Pure
// direct eligibility; no delegation.
export function eligibleReviewerIdsForStep(
  sqlite: any,
  args: {
    labId: number;
    documentOwnerId: number;
    stepRow: {
      required_role: string;
      specific_user_id: number | null;
      approver_group_id?: number | null;
      allow_self_approval: number;
    };
    isMajorRevision?: boolean;
    manualId?: number | null;
  }
): Set<number> {
  const { labId, documentOwnerId, stepRow } = args;
  const eligible = new Set<number>();
  const ownerBlocked = (uid: number) => authorBlockedFromStep(sqlite, labId, uid, documentOwnerId, stepRow);
  const isActiveMember = (uid: number) =>
    !!sqlite
      .prepare(`SELECT 1 FROM lab_members WHERE user_id = ? AND lab_id = ? AND status = 'active' LIMIT 1`)
      .get(uid, labId);

  if (stepRow.required_role === "specific_user") {
    if (
      stepRow.specific_user_id != null &&
      !ownerBlocked(stepRow.specific_user_id) &&
      isActiveMember(stepRow.specific_user_id)
    ) {
      eligible.add(stepRow.specific_user_id);
    }
    return eligible;
  }
  if (stepRow.required_role === "group") {
    if (stepRow.approver_group_id != null) {
      for (const uid of labGroupSignerIds(sqlite, labId, stepRow.approver_group_id)) {
        if (!ownerBlocked(uid)) eligible.add(uid);
      }
    }
    return eligible;
  }
  // Per-manual approver override (#39): when the manual designates approver(s)
  // for this role, only those active members are eligible (owner excluded unless
  // the step opts into self-approval). Mirrors canUserApproveStep.
  const mappedApprovers = manualApproverUserIds(sqlite, labId, args.manualId, stepRow.required_role);
  if (mappedApprovers && mappedApprovers.length > 0) {
    for (const uid of mappedApprovers) {
      if (ownerBlocked(uid)) continue;
      if (isActiveMember(uid)) eligible.add(uid);
    }
    return eligible;
  }
  // Pull all active members on the lab with their seat_type, exclude
  // owner unless allow_self_approval=1, then filter by role.
  // Each member's one seat in this lab, as canUserApproveStep reads it (seatTypeInLabSql; one row per member, Q287 = 1).
  const members = sqlite
    .prepare(
      `SELECT lm.user_id, lm.role, COALESCE(${seatTypeInLabSql("lm.user_id", "lm.lab_id")}, 'active') AS seat_type
         FROM lab_members lm
        WHERE lm.lab_id = ? AND lm.status = 'active'`
    )
    .all(labId) as { user_id: number; role: string; seat_type: string }[];
  // Mirror the strict Medical Director routing used by canUserApproveStep so
  // the submit-time "zero eligible approvers" warning is accurate: when a
  // designated director is active, only the director plus owner/admin
  // designees count. Otherwise the medical_director step collapses to the
  // permissive reviewer rule, same as before.
  const mdUserId =
    stepRow.required_role === "medical_director"
      ? resolveActiveMedicalDirectorUserId(sqlite, labId)
      : null;
  for (const m of members) {
    if (ownerBlocked(m.user_id)) continue;
    if (stepRow.required_role === "any_active_seat") {
      if (m.seat_type === "active" || m.role === "owner" || m.role === "admin") eligible.add(m.user_id);
    } else if (stepRow.required_role === "medical_director" && args.isMajorRevision) {
      // Major revision: only the designated Medical Director counts. If none is
      // designated (mdUserId null), no one is eligible.
      if (mdUserId != null && m.user_id === mdUserId) eligible.add(m.user_id);
    } else if (stepRow.required_role === "medical_director" && mdUserId != null) {
      if (m.user_id === mdUserId || m.role === "owner" || m.role === "admin") eligible.add(m.user_id);
    } else {
      // any_view_only_seat + CLIA role aliases (incl. a medical_director step
      // with no active designated director) accept view_only OR active OR
      // owner OR admin in Phase 2.
      if (
        m.seat_type === "view_only" ||
        m.seat_type === "active" ||
        m.role === "owner" ||
        m.role === "admin"
      ) {
        eligible.add(m.user_id);
      }
    }
  }
  return eligible;
}

// Reviewer count that also honors approval delegation (#39): the direct eligible
// set, plus every active delegate of a directly-eligible reviewer whose
// delegation window/role/manual scope matches. Deduped. Used at submit time so
// the "zero eligible approvers" warning matches the approve path, which honors
// delegation. The owner is still excluded unless the step opts into
// self-approval (a delegate who is the owner does not count).
export function countEligibleReviewersForStepDelegated(
  sqlite: any,
  args: Parameters<typeof eligibleReviewerIdsForStep>[1],
  todayStr: string
): number {
  const eligible = eligibleReviewerIdsForStep(sqlite, args);
  if (eligible.size === 0) return 0;
  const role = args.stepRow.required_role;
  const ownerBlocked = (uid: number) =>
    authorBlockedFromStep(sqlite, args.labId, uid, args.documentOwnerId, args.stepRow);
  for (const fromId of [...eligible]) {
    const rows = sqlite
      .prepare(
        `SELECT DISTINCT to_user_id
           FROM policy_approval_delegations
          WHERE lab_id = ? AND from_user_id = ? AND revoked_at IS NULL
            AND starts_on <= ? AND ends_on >= ?
            AND (required_role IS NULL OR required_role = ?)
            AND (manual_id IS NULL OR manual_id = ?)`
      )
      .all(args.labId, fromId, todayStr, todayStr, role, args.manualId ?? null) as {
      to_user_id: number;
    }[];
    for (const r of rows) {
      if (ownerBlocked(r.to_user_id)) continue;
      const active = sqlite
        .prepare(`SELECT 1 FROM lab_members WHERE user_id = ? AND lab_id = ? AND status = 'active' LIMIT 1`)
        .get(r.to_user_id, args.labId);
      if (active) eligible.add(r.to_user_id);
    }
  }
  return eligible.size;
}

// Edit-lock helper for status='expired' policies. Used by every write
// path that should refuse to mutate a doc whose state machine has
// already terminated. The recovery path (uploading a new version) is
// NOT routed through this guard; that operation creates a fresh
// policy_versions row and re-enters the workflow.
//
// Returns 409 Conflict with a body that the client can show as a
// recovery hint. The 409 status (not 403) reflects that the failure
// is a state-machine condition, not a permission denial.
export function isPolicyExpired(sqlite: any, documentId: number): boolean {
  const row = sqlite
    .prepare("SELECT status FROM policy_documents WHERE id = ?")
    .get(documentId) as { status: string } | undefined;
  return row?.status === "expired";
}

export const POLICY_EXPIRED_RESPONSE = {
  error: "Policy is expired",
  message:
    "This policy is expired and cannot be edited or further actioned. To revise it, upload a new version, which restarts the approval workflow.",
  code: "POLICY_EXPIRED",
};

// Per-lab audit log writer. Used by every Phase 1+ mutation so the
// audit trail is uniform and 21 CFR Part 11 reviewable.
export function writeAuditLog(
  sqlite: any,
  args: {
    labId: number;
    documentId?: number | null;
    userId: number;
    action: string;
    details?: Record<string, unknown>;
    ipAddress?: string | null;
    userAgent?: string | null;
  }
): void {
  try {
    sqlite
      .prepare(
        `INSERT INTO policy_audit_log
           (lab_id, document_id, user_id, action, details, ip_address, user_agent)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        args.labId,
        args.documentId ?? null,
        args.userId,
        args.action,
        args.details ? JSON.stringify(args.details) : null,
        args.ipAddress ?? null,
        args.userAgent ?? null
      );
  } catch (err: any) {
    console.error("[veritapolicyApproval writeAuditLog]", err.message);
  }
}
