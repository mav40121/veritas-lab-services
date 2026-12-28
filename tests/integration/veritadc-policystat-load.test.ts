// tests/integration/veritadc-policystat-load.test.ts
//
// VeritaDC bulk load of a PolicyStat export (Michael 2026-12-28, option 1, for Southern TN - Lawrenceburg). Boots the REAL
// routes on a scratch DB. Every lab, person and document here is made up; no customer file is read.
//   A. a MediaLab load is unchanged: it still needs its face page and a major.minor version, keeps both, and its carried row
//      and audit row carry none of the PolicyStat marks
//   B. the route refuses a PolicyStat record with a version, the wrong source name, a date that isn't the 1st, a face page,
//      or a file that isn't a PDF, and each refusal leaves nothing behind
//   C. a PolicyStat document goes in with no version ("No version (PolicyStat import)", never "1.0"), no face page, the PDF
//      as its signature record, month-only dates kept as the 1st, under the owner named in the load
//   D. the screens' data: the list and the document carry the month-only source and the unstated label; the first version
//      made in VeritaDC is 1.0; the shared wording
//   E. no notice: no review reminder row and no read-and-sign assignment at load; a rerun is recognized
// Run: bash run_repo_test_file.sh <worktree> tests/integration/veritadc-policystat-load.test.ts <log>

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);

process.env.POLICY_STORAGE_ROOT ||= fs.mkdtempSync(path.join(os.tmpdir(), "vdc-policystat-files-"));

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}

async function madeUpPdf(lines: string[]): Promise<Buffer> {
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  lines.forEach((t, i) => page.drawText(t, { x: 50, y: 740 - i * 18, size: 11, font }));
  return Buffer.from(await pdf.save());
}

async function main() {
  const { registerRoutes } = await import("../../server/routes");
  const { db } = await import("../../server/db");
  const { UNSTATED_VERSION_LABEL, versionLabel, vLabel, nextVersionParts } = await import("../../shared/policyVersion");
  const { monthOnlyDate, carriedOverNotice, monthYearToIso } = await import("../../shared/policyCarriedOver");

  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET!;

  const call = async (method: string, p: string, body?: unknown, token?: string) => {
    const r = await fetch(base + p, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json: any = {};
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, body: json, text };
  };
  const email = `policystat-${Date.now()}@example.com`;
  const reg = await call("POST", "/api/auth/register", { email, password: "Testpass123", name: "Made Up Director", hipaa_acknowledged: true });
  const prov = await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made Up Regional Lab", plan: "hospital", isWarehouse: true });
  const labId = Number(prov.body.labId);
  const token = reg.body.token as string;
  const ownerId = Number((sqlite.prepare("SELECT owner_user_id AS o FROM labs WHERE id = ?").get(labId) as any).o);
  check("setup: a made-up lab", labId > 0 && ownerId > 0, JSON.stringify(prov.body).slice(0, 200));

  const reminders = "2027-01-15";
  const meta = (over: Record<string, unknown> = {}) => ({
    labId, expectedLabName: "Made Up Regional Lab", ownerUserId: ownerId, batch: "made-up-batch", loadedBy: "Made Up Loader",
    sourceSystem: "PolicyStat", sourceKind: "policystat", sourceStatus: "Active", docNumber: "90000001", title: "Made-up Glucose Procedure",
    titleAsExported: "Made-up Glucose Procedure", version: null, effectiveDate: "2024-05-01", lastApprovalOrReview: "2024-05-01",
    nextReviewDue: "2028-05-01", reviewIntervalMonths: 24, remindersStartOn: reminders, author: null, approvalRows: 2, reviewRows: 0,
    versionCount: 0, manualPath: ["Laboratory - Made-up Chemistry"], alsoFiledIn: [], convertedFrom: null, originalFilename: null,
    ...over,
  });
  const pdf = await madeUpPdf(["Made-up Glucose Procedure", "Current Status: Active    PolicyStat ID: 90000001", "Approval Signatures", "Made Up Approver   05/2024"]);
  const face = Buffer.from("<html><body><p>Made-up signature face page.</p></body></html>");
  const send = async (m: Record<string, unknown>, files: { doc?: Buffer; docName?: string; face?: Buffer }) => {
    const fd = new FormData();
    fd.append("meta", JSON.stringify(m));
    if (files.doc) fd.append("document", new Blob([files.doc]), files.docName || "document.pdf");
    if (files.face) fd.append("face_page", new Blob([files.face], { type: "text/html" }), "face-page.html");
    const r = await fetch(`${base}/api/admin/veritadc/bulk-load/document`, { method: "POST", headers: { "x-admin-secret": ADMIN }, body: fd });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  const docCount = () => Number((sqlite.prepare("SELECT COUNT(*) AS n FROM policy_documents WHERE lab_id = ?").get(labId) as any).n);

  // ── A. MediaLab is unchanged ──
  const ml = (over: Record<string, unknown> = {}) => meta({ sourceSystem: "MediaLab", sourceKind: undefined, docNumber: "ML 7", title: "Made-up MediaLab Procedure", version: "2.1", effectiveDate: "2024-03-19", lastApprovalOrReview: "2025-03-19", nextReviewDue: "2026-03-19", reviewIntervalMonths: 12, manualPath: ["Made-up General"], ...over });
  const mlNoFace = await send(ml(), { doc: pdf });
  check("A1. MediaLab without a face page is refused as before (NO_FACE_PAGE), nothing written", mlNoFace.status === 400 && mlNoFace.body.code === "NO_FACE_PAGE" && docCount() === 0, JSON.stringify(mlNoFace.body));
  const mlNoVersion = await send(ml({ version: null }), { doc: pdf, face });
  check("A2. MediaLab without a version is refused as before (BAD_META version)", mlNoVersion.status === 400 && (mlNoVersion.body.problems || []).includes("version"), JSON.stringify(mlNoVersion.body));
  const mlOk = await send(ml(), { doc: pdf, face });
  check("A3. a MediaLab document loads", mlOk.status === 201 && mlOk.body.result === "loaded", JSON.stringify(mlOk.body));
  const mlCarried = sqlite.prepare("SELECT * FROM policy_carried_records WHERE document_id = ?").get(mlOk.body.documentId) as any;
  const mlVersion = sqlite.prepare("SELECT version_number, version_major, version_minor, change_summary FROM policy_versions WHERE document_id = ?").get(mlOk.body.documentId) as any;
  check("A4. its version is kept (2.1) and its face page stored", mlCarried?.source_version === "2.1" && !!mlCarried?.face_page_path && mlVersion?.version_major === 2 && mlVersion?.version_minor === 1 && versionLabel(mlVersion) === "2.1");
  check("A5. its carried row has none of the PolicyStat marks (both NULL)", mlCarried?.signatures_in_document === null && mlCarried?.dates_month_only === null, JSON.stringify({ s: mlCarried?.signatures_in_document, d: mlCarried?.dates_month_only }));
  check("A6. its day-precise dates are kept", mlCarried?.effective_date === "2024-03-19" && mlCarried?.next_review_due === "2026-03-19");
  check("A7. its change summary reads as before", mlVersion?.change_summary === "Carried over from MediaLab, version 2.1", mlVersion?.change_summary);
  const mlAudit = JSON.parse((sqlite.prepare("SELECT details FROM policy_audit_log WHERE document_id = ? AND action = 'carried_over'").get(mlOk.body.documentId) as any)?.details || "{}");
  check("A8. its audit row has no PolicyStat keys", mlAudit.source_version === "2.1" && !("source_kind" in mlAudit) && !("dates_month_only" in mlAudit), JSON.stringify(mlAudit).slice(0, 200));

  // ── B. PolicyStat refusals ──
  const before = docCount();
  const withVersion = await send(meta({ version: "1.0" }), { doc: pdf });
  check("B1. a PolicyStat record with a version is refused (none is stored, never a made-up 1.0)", withVersion.status === 400 && (withVersion.body.problems || []).some((p: string) => p.startsWith("version")), JSON.stringify(withVersion.body));
  const wrongName = await send(meta({ sourceSystem: "OldSystem" }), { doc: pdf });
  check("B2. a PolicyStat record must name PolicyStat", wrongName.status === 400 && (wrongName.body.problems || []).some((p: string) => p.startsWith("sourceSystem")), JSON.stringify(wrongName.body));
  const midMonth = await send(meta({ effectiveDate: "2024-05-15" }), { doc: pdf });
  check("B3. a month-only date must be stored as the 1st", midMonth.status === 400 && (midMonth.body.problems || []).some((p: string) => p.startsWith("effectiveDate")), JSON.stringify(midMonth.body));
  const withFace = await send(meta(), { doc: pdf, face });
  check("B4. a PolicyStat document with a face page is refused (FACE_PAGE_NOT_EXPECTED)", withFace.status === 400 && withFace.body.code === "FACE_PAGE_NOT_EXPECTED", JSON.stringify(withFace.body));
  const notPdf = await send(meta(), { doc: Buffer.from("Made-up procedure text\n"), docName: "document.txt" });
  check("B5. a PolicyStat document that isn't a PDF is refused", notPdf.status === 400 && ["NOT_A_PDF", "BAD_FORMAT"].includes(notPdf.body.code), JSON.stringify(notPdf.body));
  check("B6. no refusal left anything behind", docCount() === before);

  // ── C. a PolicyStat document goes in as it is ──
  const ps = await send(meta(), { doc: pdf });
  check("C1. a PolicyStat document loads", ps.status === 201 && ps.body.result === "loaded", JSON.stringify(ps.body));
  const psDocId = Number(ps.body.documentId);
  const psDoc = sqlite.prepare("SELECT * FROM policy_documents WHERE id = ?").get(psDocId) as any;
  const psCarried = sqlite.prepare("SELECT * FROM policy_carried_records WHERE document_id = ?").get(psDocId) as any;
  const psVersion = sqlite.prepare("SELECT version_number, version_major, version_minor, change_summary FROM policy_versions WHERE document_id = ?").get(psDocId) as any;
  check("C2. no version is stored: source version empty, the version reads the unstated label", psCarried?.source_version === null && psVersion?.version_major === 0 && psVersion?.version_minor === 0 && versionLabel(psVersion) === UNSTATED_VERSION_LABEL, JSON.stringify({ sv: psCarried?.source_version, maj: psVersion?.version_major }));
  check("C3. never \"1.0\": the label isn't a number", versionLabel(psVersion) !== "1.0" && !/^\d+\.\d+$/.test(String(versionLabel(psVersion))));
  check("C4. no face page; the PDF is the signature record", psCarried?.face_page_path === null && psCarried?.signatures_in_document === 1 && psCarried?.approval_rows === 2);
  check("C5. month-only dates kept as the 1st and marked", psCarried?.dates_month_only === 1 && psDoc?.effective_date === "2024-05-01" && psDoc?.next_review_date === "2028-05-01");
  check("C6. owned by the owner named in the load, approved, in its manual", psDoc?.owner_user_id === ownerId && psDoc?.status === "approved" && !!sqlite.prepare("SELECT 1 FROM policy_manuals WHERE id = ? AND name = ?").get(psDoc?.manual_id, "Laboratory - Made-up Chemistry"));
  check("C7. its change summary says PolicyStat gave no version", psVersion?.change_summary === "Carried over from PolicyStat, which gives no version number", psVersion?.change_summary);
  const psAudit = JSON.parse((sqlite.prepare("SELECT details FROM policy_audit_log WHERE document_id = ? AND action = 'carried_over'").get(psDocId) as any)?.details || "{}");
  check("C8. its audit row says PolicyStat, month only, signatures in the document", psAudit.source_kind === "policystat" && psAudit.dates_month_only === true && psAudit.signatures_in_document === true && psAudit.source_version === null);

  // ── D. what the screens read ──
  const list = await call("GET", `/api/labs/${labId}/veritapolicy/documents`, undefined, token);
  const rows: any[] = Array.isArray(list.body) ? list.body : list.body.documents || [];
  const psRow = rows.find((r) => r.id === psDocId);
  const mlRow = rows.find((r) => r.id === mlOk.body.documentId);
  check("D1. the list marks the PolicyStat document month only, from PolicyStat", list.status === 200 && psRow?.month_only_from === "PolicyStat", JSON.stringify(psRow ? { m: psRow.month_only_from, l: psRow.current_version_label } : list.body).slice(0, 200));
  check("D2. the list shows its version as the unstated label, the MediaLab one as 2.1 and not month only", psRow?.current_version_label === UNSTATED_VERSION_LABEL && mlRow?.current_version_label === "2.1" && !mlRow?.month_only_from);
  const detail = await call("GET", `/api/labs/${labId}/veritapolicy/documents/${psDocId}`, undefined, token);
  const carried = detail.body.carried;
  check("D3. the document's carried record says the signatures are in the document and the dates are month only", detail.status === 200 && carried?.signatures_in_document === true && carried?.dates_month_only === true && carried?.has_face_page === false && carried?.source_version === null, JSON.stringify(carried).slice(0, 240));
  const mlDetail = await call("GET", `/api/labs/${labId}/veritapolicy/documents/${mlOk.body.documentId}`, undefined, token);
  check("D4. the MediaLab document's record is as before", mlDetail.body.carried?.signatures_in_document === false && mlDetail.body.carried?.dates_month_only === false && mlDetail.body.carried?.has_face_page === true);
  check("D5. nothing about the PolicyStat document reads \"1.0\"", !JSON.stringify(psRow).includes('"1.0"') && !JSON.stringify(detail.body).includes('"1.0"'));
  check("D6. the first version made in VeritaDC after it is 1.0 (major or minor)", JSON.stringify(nextVersionParts([psVersion], true)) === '{"major":1,"minor":0}' && JSON.stringify(nextVersionParts([psVersion], false)) === '{"major":1,"minor":0}');
  check("D7. a real version still counts up as before", JSON.stringify(nextVersionParts([mlVersion], false)) === '{"major":2,"minor":2}' && JSON.stringify(nextVersionParts([mlVersion], true)) === '{"major":3,"minor":0}');
  check("D8. month-only wording", monthOnlyDate("2024-05-01", "PolicyStat") === "05/2024 (month only, from PolicyStat)" && monthYearToIso("05/2024") === "2024-05-01" && monthYearToIso("13/2024") === null);
  check("D9. version wording: v2.1, and the unstated label with no v", vLabel("2.1") === "v2.1" && vLabel(UNSTATED_VERSION_LABEL) === UNSTATED_VERSION_LABEL && vLabel(null) === "");
  check("D10. the notice names the document's own Approval Signatures table, and the MediaLab one is unchanged",
    carriedOverNotice("PolicyStat", true).includes("Approval Signatures table") && carriedOverNotice("MediaLab").includes("signature face page"));

  // ── E. no notice, and a rerun ──
  const reminderRows = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM policy_review_reminders WHERE document_id IN (?, ?)").get(psDocId, mlOk.body.documentId) as any).n);
  check("E1. no review reminder row at load", reminderRows === 0, String(reminderRows));
  check("E2. reminders held to the load's start date", psCarried?.reminders_start_on === reminders);
  const assigned = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM policy_read_sign_assignments WHERE document_id = ?").get(psDocId) as any)?.n ?? 0);
  check("E3. no read-and-sign assignment", assigned === 0, String(assigned));
  const again = await send(meta(), { doc: pdf });
  check("E4. a rerun is recognized and adds nothing", again.status === 200 && again.body.result === "already_loaded" && Number(again.body.documentId) === psDocId, JSON.stringify(again.body));

  server.close();
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
