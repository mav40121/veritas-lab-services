// tests/integration/veritadc-carried-correction.test.ts
//
// Correcting carried-over documents' approval counts and cut-off titles (Michael 2026-12-28, option 1, after the Claude
// reading trial found the first PolicyStat load counted each page footer's date and kept file names the export cut off).
// Boots the REAL routes on a scratch DB. Every lab, person and document here is made up; no customer file is read.
//   A. GET /api/admin/veritadc/bulk-load/carried: admin only, the lab's carried documents with title and approval count
//   B. POST /api/admin/veritadc/bulk-load/correct refuses: no secret, a bad body, the wrong lab name, a document in another
//      lab, a document the lab added itself, the wrong number, values changed since they were read, an unreadable title;
//      each refusal changes nothing
//   C. a correction: count and title in one transaction, title_as_exported and updated_at kept, one audit row with before
//      and after; the document's screen data (the Carried over panel's count) reads the new values; a repeat is no_change
//   D. the load script against this server (needs pdftotext): its dry run reads the table's rows and the footer's whole
//      title; --correct dry run lists what it would change and writes nothing; --correct --apply corrects; a title the lab
//      changed since is left alone (its count still corrected); a rerun has nothing left to correct
// Run: bash run_repo_test_file.sh <worktree> tests/integration/veritadc-carried-correction.test.ts <log>

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import express from "express";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);

process.env.POLICY_STORAGE_ROOT ||= fs.mkdtempSync(path.join(os.tmpdir(), "vdc-correct-files-"));

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}

async function madeUpPdf(pages: string[][]): Promise<Buffer> {
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    const page = pdf.addPage([612, 792]);
    lines.forEach((t, i) => page.drawText(t, { x: 30, y: 750 - i * 16, size: 8, font }));
  }
  return Buffer.from(await pdf.save());
}

async function main() {
  const { registerRoutes } = await import("../../server/routes");
  const { db } = await import("../../server/db");

  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET!;
  const call = async (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json: any = {};
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, body: json };
  };
  const admin = { "x-admin-secret": ADMIN };

  const makeLab = async (labName: string) => {
    const email = `correct-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: "Testpass123", name: "Made Up Director", hipaa_acknowledged: true });
    const prov = await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName, plan: "hospital", isWarehouse: true });
    const labId = Number(prov.body.labId);
    const ownerId = Number((sqlite.prepare("SELECT owner_user_id AS o FROM labs WHERE id = ?").get(labId) as any)?.o);
    return { labId, ownerId, token: reg.body.token as string, labName };
  };
  const A = await makeLab("Made Up Regional Lab");
  const B = await makeLab("Made Up Sister Lab");
  check("setup: two made-up labs", A.labId > 0 && B.labId > 0 && A.ownerId > 0);

  const FULL = "Made-up Specimen Rejection and Recollection Procedure for the Core Laboratory";
  const CUT = FULL.slice(0, 51);
  const meta = (lab: typeof A, over: Record<string, unknown> = {}) => ({
    labId: lab.labId, expectedLabName: lab.labName, ownerUserId: lab.ownerId, batch: "made-up-batch", loadedBy: "Made Up Loader",
    sourceSystem: "PolicyStat", sourceKind: "policystat", sourceStatus: "Active", docNumber: "90000001", title: CUT,
    titleAsExported: CUT, version: null, effectiveDate: "2026-11-01", lastApprovalOrReview: "2026-11-01",
    nextReviewDue: "2028-11-01", reviewIntervalMonths: 24, remindersStartOn: "2027-01-15", author: null, approvalRows: 5, reviewRows: 0,
    versionCount: 0, manualPath: ["Laboratory - Made-up Chemistry"], alsoFiledIn: [], convertedFrom: null, originalFilename: null,
    ...over,
  });
  const footer = (p: number, of: number, id: string, title = FULL) => `${title}. Retrieved 12/2026. Official copy at https://made-up.policystat.com/policy/${id}/. Page ${p} of ${of}`;
  const pages = (id: string, title: string) => [
    ["Made-up Health", `Current Status: Active      PolicyStat ID: ${id}`, "Origination: 03/2019", "Effective: 11/2026", "Approved: 11/2026", "Next Review: 11/2028",
      "Applicability", "Made-up procedure text.", footer(1, 2, id, title)],
    ["Approval Signatures", "Step Description     Approver                          Date",
      "Medical Director     Made Up Approver: Medical Director    11/2026",
      "Lab Director         Made Up Second: Lab Director          10/2026",
      "Manager              Made Up Third: Manager                10/2026",
      "                     Made Up Fourth: Supervisor            09/2026", footer(2, 2, id, title)],
  ];
  const send = async (m: Record<string, unknown>, doc: Buffer) => {
    const fd = new FormData();
    fd.append("meta", JSON.stringify(m));
    fd.append("document", new Blob([doc]), "document.pdf");
    const r = await fetch(`${base}/api/admin/veritadc/bulk-load/document`, { method: "POST", headers: admin, body: fd });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  // What the first load stored: the footer's date counted (5) and the cut-off file name as the title.
  const pdf1 = await madeUpPdf(pages("90000001", FULL));
  const d1 = await send(meta(A), pdf1);
  const d1Id = Number(d1.body.documentId);
  const bDoc = await send(meta(B, { docNumber: "90000009" }), await madeUpPdf(pages("90000009", FULL)));
  const bId = Number(bDoc.body.documentId);
  // A document the lab added itself: no carried record.
  const own = Number(sqlite.prepare("INSERT INTO policy_documents (lab_id, title, status, owner_user_id, doc_number, created_at, updated_at) VALUES (?, 'Made-up Lab Policy', 'draft', ?, 'LAB 1', datetime('now'), datetime('now'))").run(A.labId, A.ownerId).lastInsertRowid);
  check("setup: two carried documents loaded as the first load stored them", d1.status === 201 && bDoc.status === 201 && own > 0, JSON.stringify(d1.body).slice(0, 160));
  const docRow = (id: number) => sqlite.prepare("SELECT d.title, d.updated_at, c.approval_rows, c.title_as_exported FROM policy_documents d LEFT JOIN policy_carried_records c ON c.document_id = d.id WHERE d.id = ?").get(id) as any;
  const audits = (id: number) => sqlite.prepare("SELECT details FROM policy_audit_log WHERE document_id = ? AND action = 'carried_corrected' ORDER BY id").all(id) as any[];
  const before1 = docRow(d1Id);

  // ── A. the read ──
  const noSecret = await call("GET", `/api/admin/veritadc/bulk-load/carried?labId=${A.labId}`);
  check("A1. the carried list needs the admin secret", noSecret.status === 403);
  const list = await call("GET", `/api/admin/veritadc/bulk-load/carried?labId=${A.labId}`, undefined, admin);
  const item = (list.body.documents || []).find((d: any) => d.documentId === d1Id);
  check("A2. it lists the lab's carried document with its title and count", list.status === 200 && item?.title === CUT && item?.approvalRows === 5 && item?.docNumber === "90000001" && item?.signaturesInDocument === true, JSON.stringify(item));
  check("A3. only this lab's carried documents (not the sister lab's, not the lab's own)", (list.body.documents || []).every((d: any) => d.documentId !== bId && d.documentId !== own));
  check("A4. a lab that doesn't exist is 404", (await call("GET", "/api/admin/veritadc/bulk-load/carried?labId=999999", undefined, admin)).status === 404);

  // ── B. refusals ──
  const good = (over: Record<string, unknown> = {}) => ({
    labId: A.labId, expectedLabName: A.labName, documentId: d1Id, docNumber: "90000001",
    expect: { approvalRows: 5, title: CUT, titleAsExported: CUT }, set: { approvalRows: 4, title: FULL, titleAsExported: FULL },
    correctedBy: "Made Up Corrector", go: "made-up go for the test", batch: "made-up-batch", ...over,
  });
  const post = (b: unknown, h = admin) => call("POST", "/api/admin/veritadc/bulk-load/correct", b, h);
  const unchanged = () => { const r = docRow(d1Id); return r.title === CUT && r.approval_rows === 5 && audits(d1Id).length === 0; };
  check("B1. no secret: 403", (await post(good(), {} as any)).status === 403 && unchanged());
  const noSet = await post(good({ set: {} }));
  check("B2. nothing to set: 400", noSet.status === 400 && noSet.body.code === "BAD_REQUEST" && unchanged(), JSON.stringify(noSet.body));
  const noGo = await post(good({ go: "" }));
  check("B3. no go recorded: 400", noGo.status === 400 && (noGo.body.problems || []).includes("go") && unchanged());
  const wrongName = await post(good({ expectedLabName: "Some Other Lab" }));
  check("B4. the wrong lab name: 409 LAB_MISMATCH", wrongName.status === 409 && wrongName.body.code === "LAB_MISMATCH" && unchanged());
  const otherLab = await post(good({ documentId: bId, docNumber: "90000009" }));
  check("B5. a document in another lab: 409 WRONG_LAB, and it is unchanged", otherLab.status === 409 && otherLab.body.code === "WRONG_LAB" && docRow(bId).approval_rows === 5);
  const notCarried = await post(good({ documentId: own, docNumber: "LAB 1", expect: { approvalRows: 0, title: "Made-up Lab Policy", titleAsExported: "" } }));
  check("B6. a document the lab added itself: 409 NOT_CARRIED", notCarried.status === 409 && notCarried.body.code === "NOT_CARRIED" && docRow(own).title === "Made-up Lab Policy");
  const wrongNumber = await post(good({ docNumber: "90000002" }));
  check("B7. the wrong number: 409 NUMBER_MISMATCH", wrongNumber.status === 409 && wrongNumber.body.code === "NUMBER_MISMATCH" && unchanged());
  const changed = await post(good({ expect: { approvalRows: 5, title: "A title the lab typed", titleAsExported: CUT } }));
  check("B8. values changed since they were read: 409 CHANGED_SINCE, nothing written", changed.status === 409 && changed.body.code === "CHANGED_SINCE" && unchanged());
  const badTitle = await post(good({ set: { title: "Made-up Assay\uFFFD Panel" } }));
  check("B9. a title with an unreadable character is refused", badTitle.status === 400 && (badTitle.body.problems || []).includes("set.title") && unchanged());
  const tooMany = await post(good({ set: { approvalRows: -1 } }));
  check("B10. a negative count is refused", tooMany.status === 400 && unchanged());
  const noExpectExported = await post(good({ expect: { approvalRows: 5, title: CUT } }));
  check("B11. title_as_exported without the value as read is refused", noExpectExported.status === 400 && (noExpectExported.body.problems || []).includes("expect.titleAsExported as read") && unchanged());
  const exportedChanged = await post(good({ expect: { approvalRows: 5, title: CUT, titleAsExported: "something else" } }));
  check("B12. title_as_exported changed since read: CHANGED_SINCE", exportedChanged.status === 409 && exportedChanged.body.code === "CHANGED_SINCE" && unchanged());

  // ── C. the correction ──
  const ok = await post(good());
  const after1 = docRow(d1Id);
  check("C1. corrected: count and title", ok.status === 200 && ok.body.result === "corrected" && after1.approval_rows === 4 && after1.title === FULL, JSON.stringify(ok.body));
  check("C2. updated_at is kept; title_as_exported (the panel's Title in PolicyStat) is PolicyStat's own title now", after1.title_as_exported === FULL && after1.updated_at === before1.updated_at, JSON.stringify({ a: after1.updated_at, b: before1.updated_at, e: after1.title_as_exported }));
  const au = audits(d1Id).map((r) => JSON.parse(r.details));
  check("C3. one audit row with who, the go, before and after", au.length === 1 && au[0].corrected_by === "Made Up Corrector" && au[0].go === "made-up go for the test" &&
    au[0].before?.approval_rows === 5 && au[0].after?.approval_rows === 4 && au[0].before?.title === CUT && au[0].after?.title === FULL &&
    au[0].before?.title_as_exported === CUT && au[0].after?.title_as_exported === FULL, JSON.stringify(au));
  const detail = await call("GET", `/api/labs/${A.labId}/veritapolicy/documents/${d1Id}`, undefined, { Authorization: `Bearer ${A.token}` });
  check("C4. the document's screen data reads the corrected count (the Carried over panel) and title", detail.status === 200 && detail.body.carried?.approval_rows === 4 && (detail.body.title === FULL || detail.body.document?.title === FULL), JSON.stringify({ c: detail.body.carried?.approval_rows, t: detail.body.title ?? detail.body.document?.title }));
  const again = await post(good({ expect: { approvalRows: 4, title: FULL, titleAsExported: FULL } }));
  check("C5. the same correction again changes nothing (no_change, no second audit row)", again.status === 200 && again.body.result === "no_change" && audits(d1Id).length === 1);
  const stale = await post(good());
  check("C6. a correction read before it is refused (CHANGED_SINCE)", stale.status === 409 && stale.body.code === "CHANGED_SINCE");
  const countOnly = await post(good({ documentId: bId, labId: B.labId, expectedLabName: B.labName, docNumber: "90000009", expect: { approvalRows: 5, title: CUT }, set: { approvalRows: 4 } }));
  check("C7. a count-only correction leaves the title and title_as_exported", countOnly.body.result === "corrected" && docRow(bId).approval_rows === 4 && docRow(bId).title === CUT && docRow(bId).title_as_exported === CUT);

  // ── D. the load script against this server ──
  const hasPdftotext = spawnSync("pdftotext", ["-v"]).status === 0 || (spawnSync("pdftotext", ["-v"]).stderr || "").toString().includes("pdftotext");
  check("D0. pdftotext is installed (the script reads PDFs with it)", hasPdftotext);
  if (hasPdftotext) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vdc-correct-script-"));
    const exportRoot = path.join(tmp, "export");
    const work = path.join(tmp, "work");
    const manual = path.join(exportRoot, "Laboratory - Made-up Chemistry");
    fs.mkdirSync(manual, { recursive: true });
    // Two documents as the first load left them: one with its cut-off file-name title, one the lab has since renamed.
    const T2 = "Made-up Quality Control Review and Corrective Action Procedure for Analyzers";
    const C2 = T2.slice(0, 50);
    const T3 = "Made-up Short Title";
    fs.writeFileSync(path.join(manual, `${CUT}.pdf`), pdf1);
    fs.writeFileSync(path.join(manual, `${C2}.pdf`), await madeUpPdf(pages("90000002", T2)));
    fs.writeFileSync(path.join(manual, `${T3}.pdf`), await madeUpPdf(pages("90000003", T3)));
    const d2 = await send(meta(A, { docNumber: "90000002", title: C2, titleAsExported: C2 }), await madeUpPdf(pages("90000002", T2)));
    const d3 = await send(meta(A, { docNumber: "90000003", title: T3, titleAsExported: T3 }), await madeUpPdf(pages("90000003", T3)));
    // The lab renamed document 2 after the load.
    sqlite.prepare("UPDATE policy_documents SET title = 'The lab typed this title' WHERE id = ?").run(d2.body.documentId);
    // Document 1 is set back to how the first load stored it, so the script finds it to correct.
    sqlite.prepare("UPDATE policy_documents SET title = ? WHERE id = ?").run(CUT, d1Id);
    sqlite.prepare("UPDATE policy_carried_records SET approval_rows = 5, title_as_exported = ? WHERE document_id = ?").run(CUT, d1Id);
    const run = (args: string[]) =>
      new Promise<{ code: number | null; out: string }>((resolve) => {
        const child = spawn(process.execPath, ["node_modules/tsx/dist/cli.mjs", path.resolve("scripts/veritadc-policystat-load.mts"),
          "--export-root", exportRoot, "--work-dir", work, "--lab-id", String(A.labId), "--lab-name", A.labName, "--owner-user-id", String(A.ownerId),
          "--base-url", base, "--pause-ms", "0", ...args], { env: { ...process.env, ADMIN_SECRET: ADMIN, DB_PATH: path.join(tmp, "never-used.db") } });
        let out = "";
        child.stdout.on("data", (x) => (out += x));
        child.stderr.on("data", (x) => (out += x));
        child.on("close", (code) => resolve({ code, out }));
      });
    const csvRows = (prefix: string) => {
      const f = fs.readdirSync(work).filter((x) => x.startsWith(prefix)).sort().pop();
      if (!f) return [] as Record<string, string>[];
      const lines = fs.readFileSync(path.join(work, f), "utf8").replace(/^\ufeff/, "").trim().split("\n");
      const split = (l: string) => { const out: string[] = []; let cur = "", q = false; for (let i = 0; i < l.length; i++) { const c = l[i]; if (q) { if (c === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; } else if (c === '"') q = true; else if (c === ",") { out.push(cur); cur = ""; } else cur += c; } out.push(cur); return out; };
      const head = split(lines[0]);
      return lines.slice(1).map((l) => Object.fromEntries(split(l).map((v, i) => [head[i], v])));
    };
    const dry = await run([]);
    const dryRows = csvRows("policystat_dryrun_results_");
    const r1 = dryRows.find((r) => r.policystat_id === "90000001");
    check("D1. the script's dry run reads 4 approval rows (not 5) and the footer's whole title", dry.code === 0 && r1?.approval_rows === "4" && r1?.title === FULL, `${dry.out.slice(-300)} ${JSON.stringify(r1)}`);
    check("D2. a title that isn't cut off stays the file's", dryRows.find((r) => r.policystat_id === "90000003")?.title === T3);
    const cDry = await run(["--correct"]);
    const cRows = csvRows("policystat_correct_dryrun_");
    const by = (id: string) => cRows.find((r) => r.policystat_id === id);
    check("D3. --correct dry run: document 1 would get its count and title", cDry.code === 0 && by("90000001")?.result === "would_correct" && by("90000001")?.detail === "approvalRows+title+titleAsExported", `${cDry.out.slice(-300)} ${JSON.stringify(by("90000001"))}`);
    check("D4. document 2 (renamed by the lab) would get its count only, the title left alone", by("90000002")?.result === "would_correct" && by("90000002")?.detail.startsWith("approvalRows;") && by("90000002")?.detail.includes("title left alone"), JSON.stringify(by("90000002")));
    check("D5. document 3 would get its count only (its title isn't cut off)", by("90000003")?.result === "would_correct" && by("90000003")?.detail === "approvalRows", JSON.stringify(by("90000003")));
    check("D6. the dry run wrote nothing", docRow(d1Id).approval_rows === 5 && docRow(d1Id).title === CUT && docRow(Number(d2.body.documentId)).approval_rows === 5);
    const cApply = await run(["--correct", "--apply"]);
    check("D7. --correct --apply: document 1 corrected (count, title, and PolicyStat's own title on the panel)", cApply.code === 0 && docRow(d1Id).approval_rows === 4 && docRow(d1Id).title === FULL && docRow(d1Id).title_as_exported === FULL, cApply.out.slice(-400));
    check("D8. document 2: count corrected, the lab's title kept", docRow(Number(d2.body.documentId)).approval_rows === 4 && docRow(Number(d2.body.documentId)).title === "The lab typed this title");
    check("D9. document 3: count corrected, title unchanged", docRow(Number(d3.body.documentId)).approval_rows === 4 && docRow(Number(d3.body.documentId)).title === T3);
    const cAgain = await run(["--correct"]);
    const againRows = csvRows("policystat_correct_dryrun_");
    check("D10. a rerun has nothing left to correct", cAgain.code === 0 && againRows.every((r) => r.result !== "would_correct"), JSON.stringify(againRows.map((r) => r.result)));
    check("D11. the script printed no title", ![FULL, T2, C2, "The lab typed this title"].some((t) => dry.out.includes(t) || cDry.out.includes(t) || cApply.out.includes(t)));
    // A new load with the rule: a fourth document, cut off in the export, not loaded before.
    const T4 = "Made-up Instrument Downtime and Backup Testing Procedure for the Night Shift";
    const C4 = T4.slice(0, 50);
    fs.writeFileSync(path.join(manual, `${C4}.pdf`), await madeUpPdf(pages("90000004", T4)));
    const load = await run(["--apply"]);
    const d4 = sqlite.prepare("SELECT d.id, d.title, c.approval_rows, c.title_as_exported FROM policy_documents d JOIN policy_carried_records c ON c.document_id = d.id WHERE d.lab_id = ? AND c.source_number = '90000004'").get(A.labId) as any;
    check("D12. a new load stores the table's 4 rows, the footer's whole title, and that title as PolicyStat's own", load.code === 0 && d4?.approval_rows === 4 && d4?.title === T4 && d4?.title_as_exported === T4, `${load.out.slice(-300)} ${JSON.stringify(d4)}`);
    check("D13. the load left the three already loaded alone", docRow(d1Id).title === FULL && docRow(Number(d2.body.documentId)).title === "The lab typed this title");
  }

  server.close();
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
