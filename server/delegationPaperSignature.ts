// server/delegationPaperSignature.ts
//
// Recording a medical director's paper signature on a Letter of Delegation (REQ-201, Redington 2026-12-22, Michael Q106 = 1;
// the rule and its wording: shared/delegationPaperSignature.ts).
//   POST /api/labs/:labId/director-delegations/:id/paper-signature (multipart: signedName, signedDate, paperLocation, and an
//     optional file, a PDF or image scan of the signed letter, up to 10 MB). The lab's owner or an admin, or the designated
//     medical director (the same people who prepare letters); never Veritas support (server/vlsSupport.ts). The letter must
//     be a draft. It becomes active: signed_name and signed_at are the director's and the paper's date, signed_by_user_id
//     stays empty because nobody signed in VeritaAssure, signed_with = 'paper', and who entered it and when are kept. One
//     lab_audit_log row. A scan is checked for patient information and warned on, never refused (server/phiUploadCheck.ts).
//   GET  /api/labs/:labId/director-delegations/:id/paper-scan: the scan, for anyone who can read the lab's letters.
// Every reader of a letter reads status = 'active' (delegationGate, verificationSignatures, competencyObserver), so a letter
// recorded from paper counts everywhere an electronically signed one does.

import { canonicalFormatFromMimeAndName, DOC_MIME } from "./veritapolicyApproval";
import { checkUploadedFileForPhi } from "./phiUploadCheck";
import { labLocalDate, labTimeZoneById, labToday } from "./dateLocal";
import { paperSignatureNote, paperSignatureProblem } from "@shared/delegationPaperSignature";
import { competencyAttestationText, attestedFlag } from "@shared/delegationCompetencyAttestation";

export const PAPER_SCAN_MAX_MB = 10;
const SCAN_FORMATS = new Set(["pdf", "png", "jpg"]);

/** The sentence for a letter recorded from paper, in the lab's own dates, or null for any other letter. */
export function paperNoteFor(sqlite: any, row: any): string | null {
  if (!row || row.signed_with !== "paper") return null;
  const tz = labTimeZoneById(sqlite, row.lab_id);
  return paperSignatureNote({
    signedName: String(row.signed_name || ""),
    signedDay: String(row.paper_signed_date || ""),
    location: String(row.paper_location || ""),
    enteredBy: String(row.paper_entered_by_name || "the laboratory"),
    enteredDay: labLocalDate(row.paper_entered_at, false, tz),
  });
}

/** The newest scan's id for each of a lab's letters. */
export function paperScanIds(sqlite: any, labId: number): Map<number, number> {
  const out = new Map<number, number>();
  for (const r of sqlite.prepare("SELECT delegation_id, MAX(id) AS id FROM director_delegation_paper_scans WHERE lab_id = ? GROUP BY delegation_id").all(labId) as any[]) {
    out.set(Number(r.delegation_id), Number(r.id));
  }
  return out;
}

type Deps = {
  authMiddleware: any;
  labScopeMiddleware: any;
  keepVlsContext: any;
  canPrepare: (req: any) => boolean;
  audit: (labId: number, userId: number, action: string, detail: string) => void;
};

export function registerDelegationPaperSignatureRoutes(app: any, db: any, deps: Deps) {
  const sqlite = () => (db as any).$client;
  const multer = require("multer");
  const uploadOne = multer({ storage: multer.memoryStorage(), limits: { fileSize: PAPER_SCAN_MAX_MB * 1024 * 1024, files: 1 } }).single("file");
  const upload = (req: any, res: any, next: any) => uploadOne(req, res, (err: any) => {
    if (err) return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? `The scan is larger than ${PAPER_SCAN_MAX_MB} MB.` : "The scan couldn't be read.", code: "BAD_FILE" });
    next();
  });

  app.post("/api/labs/:labId/director-delegations/:id/paper-signature", deps.authMiddleware, deps.labScopeMiddleware, upload, deps.keepVlsContext, async (req: any, res: any) => {
    if (!deps.canPrepare(req)) {
      return res.status(403).json({ error: "Only the lab's owner, an admin, or the medical director can record a paper signature on a letter of delegation.", code: "NOT_PREPARER" });
    }
    const labId = req.scope.labId;
    const row = sqlite().prepare("SELECT * FROM director_delegations WHERE id = ? AND lab_id = ?").get(Number(req.params.id), labId) as any;
    if (!row) return res.status(404).json({ error: "Letter not found." });
    if (row.status !== "draft") return res.status(409).json({ error: "Only a draft letter can be recorded as signed on paper.", code: "NOT_DRAFT" });
    const b = req.body || {};
    const problem = paperSignatureProblem(b, labToday(labTimeZoneById(sqlite(), labId)));
    if (problem) return res.status(400).json(problem);
    let format: string | null = null;
    if (req.file?.buffer?.length) {
      format = canonicalFormatFromMimeAndName(String(req.file.mimetype || ""), String(req.file.originalname || ""), req.file.buffer);
      if (!format || !SCAN_FORMATS.has(format)) return res.status(400).json({ error: "Attach the scan as a PDF, PNG or JPG.", code: "BAD_TYPE" });
    }
    const signedName = String(b.signedName).replace(/\s+/g, " ").trim();
    const signedDay = String(b.signedDate).trim();
    const location = String(b.paperLocation).replace(/\s+/g, " ").trim();
    // Q111 = 1: whether the director checked the competency attestation on the paper letter; optional, since letters signed on
    // paper before it existed have no box. Recorded as of the paper's date, with the sentence.
    const paperAttested = attestedFlag(b.competencyAttested);
    const me = sqlite().prepare("SELECT name, email FROM users WHERE id = ?").get(req.userId) as any;
    const enteredBy = String(me?.name || me?.email || "the laboratory").trim();
    const now = new Date().toISOString();
    let scanId: number | null = null;
    sqlite().transaction(() => {
      if (format) {
        scanId = Number(sqlite().prepare(
          "INSERT INTO director_delegation_paper_scans (lab_id, delegation_id, original_filename, mime_type, file_size, file_data, uploaded_by_user_id, uploaded_at) VALUES (?,?,?,?,?,?,?,?)"
        ).run(labId, row.id, String(req.file.originalname || "scan").replace(/[\r\n"]/g, "").slice(0, 200), (DOC_MIME as any)[format], req.file.buffer.length, req.file.buffer, req.userId, now).lastInsertRowid);
      }
      sqlite().prepare(
        `UPDATE director_delegations SET status = 'active', signed_by_user_id = NULL, signed_name = ?, signed_at = ?, signed_with = 'paper',
           paper_signed_date = ?, paper_location = ?, paper_entered_by_user_id = ?, paper_entered_by_name = ?, paper_entered_at = ?,
           competency_attested_at = ?, competency_attestation = ?, updated_at = ?
         WHERE id = ? AND lab_id = ? AND status = 'draft'`
      ).run(signedName, `${signedDay}T12:00:00.000Z`, signedDay, location, req.userId, enteredBy, now,
        paperAttested ? signedDay : null, paperAttested ? competencyAttestationText(String(row.delegate_name || "")) : null, now, row.id, labId);
    })();
    deps.audit(labId, req.userId, "sign_paper",
      `recorded the paper signature of ${signedName} dated ${signedDay} on letter #${row.id} for ${row.delegate_name}; original kept at ${location}; scan ${scanId ? `#${scanId}` : "none"}; competency attestation checked on the paper: ${paperAttested ? "yes" : "no"}`);
    const phiWarning = req.file?.buffer?.length ? (await checkUploadedFileForPhi(req.file)).message : null;
    const after = sqlite().prepare("SELECT * FROM director_delegations WHERE id = ?").get(row.id) as any;
    res.json({ ok: true, letter: { ...after, paper_note: paperNoteFor(sqlite(), after), paper_scan_id: scanId }, phiWarning });
  });

  app.get("/api/labs/:labId/director-delegations/:id/paper-scan", deps.authMiddleware, deps.labScopeMiddleware, (req: any, res: any) => {
    const f = sqlite().prepare(
      "SELECT * FROM director_delegation_paper_scans WHERE delegation_id = ? AND lab_id = ? ORDER BY id DESC LIMIT 1"
    ).get(Number(req.params.id), req.scope.labId) as any;
    if (!f || !f.file_data) return res.status(404).json({ error: "No scan on this letter." });
    res.setHeader("Content-Type", f.mime_type || "application/octet-stream");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Disposition", `attachment; filename="${String(f.original_filename || "scan").replace(/[^\w.\- ]+/g, "_")}"`);
    res.send(Buffer.from(f.file_data));
  });
}
