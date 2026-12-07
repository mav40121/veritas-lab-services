// tests/integration/veritadc-redline-text.test.ts
//
// STANDING integration test for B30 (2026-12-07): the text of a VeritaDC version, comparing two versions, and a finding's suggested
// SOPs found inside a document's text (server/policyVersionText.ts, server/policyComparePdf.ts, shared/textDiff.ts, shared/sopSuggest.ts).
//   0. The table: classified for "Download all of this lab's records" and the per-customer delete; the lab purge clears it.
//   1. Text on upload: a new document (Word), a new version, a clerical correction; a PDF has none. In the background for versions
//      no upload read: capped per run, counts only in the log, a file that doesn't match its fingerprint isn't read.
//   2. Compare two Word versions made here with the docx package: by default the version in review against the approved one; the
//      exact words removed and added, paragraph by paragraph, with the counts; any two versions; an audit row each time.
//   3. A PDF version: "Comparison is available for Word and text files", and no PDF.
//   4. Who: an editor, the owner and the approver on the document's route compare; a view-only reviewer off the route, a Staff login,
//      another lab, Veritas support and no sign-in are refused, the PDF too.
//   5. The PDF: the document, both versions and their dates, who made it and when; author metadata; saved as a sample when asked.
//   6. A finding's suggested SOPs: a word found only inside a document's text, with about 20 words around it, after the suggestions
//      made before; the old gap (the text not yet read) shown first; never a draft's text, an archived document or another lab's.
//   7. My sign-offs (coordinator 2026-12-07): a Staff login approving a document sees exactly the pair they are deciding (approved
//      against in review), its PDF and the same audit row; any other pair, a Staff login off the route, another lab, and the same
//      person once their step is decided are refused; a first version says there is none approved to compare with.
//
// Boots the REAL routes against a throwaway SQLite DB (made-up rows and files only). Run: npm run test:veritadc-redline
// SAMPLES_DIR=<folder> also writes the comparison PDF there.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

process.env.POLICY_STORAGE_ROOT ||= ".tmp-redline-policies";
process.env.CUSTOMER_PURGE_ENABLED = "1";
import { inspectionWorld, type Login } from "./inspectionFixture";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

async function main() {
  const w = await inspectionWorld("redline");
  const { A, X, call, check, one, all, seed, sqlite, base } = w;
  const { OWNER, OTHER, EDITOR, VIEWER, STAFF, SUPPORT } = w;
  const { Document, Packer, Paragraph, TextRun } = await import("docx");
  const { EXPORT_TABLES } = await import("../../server/exportAllTables");
  const { purgeRule } = await import("../../server/customerPurge");
  const { backfillVersionTexts, runVersionTextBackfill, htmlToText } = await import("../../server/policyVersionText");
  const { buildCompareHTML } = await import("../../server/policyComparePdf");
  const { suggestDocuments } = await import("../../shared/sopSuggest");
  const { PDFDocument } = await import("pdf-lib");
  const ROOT = process.env.POLICY_STORAGE_ROOT!;
  const P = `/api/labs/${A}/veritapolicy`;

  const docx = async (paras: string[]) => Buffer.from(await Packer.toBuffer(new Document({ sections: [{ children: paras.map((p) => new Paragraph({ children: [new TextRun(p)] })) }] })));
  const upload = async (who: Login, url: string, file: { buffer: Buffer; name: string; type: string }, fields: Record<string, string> = {}) => {
    const fd = new FormData();
    fd.append("file", new Blob([file.buffer], { type: file.type }), file.name);
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    const r = await fetch(base + url, { method: "POST", headers: { Authorization: `Bearer ${who.token}` }, body: fd });
    const text = await r.text();
    let j: any = null; try { j = JSON.parse(text); } catch { /* not JSON */ }
    return { s: r.status, j, text };
  };
  const textRow = (versionId: number) => one("SELECT * FROM policy_version_texts WHERE version_id = ?", versionId);
  const doc = (lab: number, title: string, status: string, extra: any = {}) => seed("policy_documents", { lab_id: lab, title, status, owner_user_id: OWNER.id, ...extra });
  // A version stored the way other paths store one (no upload read it): the file on disk, no text row.
  const storedVersion = (docId: number, n: number, format: string, content: string | Buffer, hashOverride?: string) => {
    const rel = `b30/${docId}/v${n}/document.${format}`, abs = path.join(ROOT, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
    fs.writeFileSync(abs, buf);
    return seed("policy_versions", { document_id: docId, version_number: n, version_major: 1, version_minor: n - 1, file_path: rel, file_format: format, file_size_bytes: buf.length, file_hash_sha256: hashOverride ?? createHash("sha256").update(buf).digest("hex"), uploaded_by: OWNER.id });
  };
  const point = (docId: number, current: number, approved: number | null, status: string) => sqlite.prepare("UPDATE policy_documents SET current_version_id = ?, approved_version_id = ?, status = ? WHERE id = ?").run(current, approved, status, docId);

  // ── 0. The table ──────────────────────────────────────────────────────────
  const cols = all("PRAGMA table_info(policy_version_texts)").map((c: any) => c.name);
  check("0a. the table holds each version's text in its lab, with the day it was read", ["lab_id", "document_id", "version_id", "status", "text", "char_count", "file_hash_sha256", "read_by", "extracted_at"].every((c) => cols.includes(c)), cols.join());
  check("0b. left out of the lab's export (the files themselves are in it) and deleted with the customer", EXPORT_TABLES.policy_version_texts?.scope.kind === "exclude" && purgeRule("policy_version_texts")?.kind === "delete");
  const routesSrc = fs.readFileSync(path.join(process.cwd(), "server/routes.ts"), "utf8");
  check("0c. the lab purge clears it by a literal statement, and a document's delete clears its rows", routesSrc.includes('sqlite.prepare("DELETE FROM policy_version_texts WHERE lab_id = ?").run(id);') && /"policy_version_texts", \/\/ B30/.test(routesSrc));

  // ── 1. Text when a version is stored ──────────────────────────────────────
  const V1 = ["Glucose Meter Quality Control", "Run two levels of control each day before patient testing.", "Record the results in the quality control log.", "Discard test strips 30 days after opening."];
  const V2 = ["Glucose Meter Quality Control", "Run two levels of control each day and after every new lot before patient testing.", "Record the results in the quality control log.", "Discard test strips 90 days after opening.", "Notify the point of care coordinator of any failure."];
  const up1 = await upload(EDITOR, `${P}/documents`, { buffer: await docx(V1), name: "made-up-glucose-qc.docx", type: DOCX_MIME }, { title: "Glucose Meter QC", doc_number: "POC-7" });
  const D = Number(up1.j?.id), d1 = Number(up1.j?.version_id);
  const t1 = textRow(d1);
  check("1a. a new Word document: its text is kept when it is stored, in its lab, with the day it was read", up1.s === 201 && t1?.status === "ok" && t1.read_by === "upload" && t1.lab_id === A && t1.document_id === D
    && V1.every((p) => t1.text.includes(p)) && t1.char_count === t1.text.length && !!t1.extracted_at && t1.file_hash_sha256 === one("SELECT file_hash_sha256 AS h FROM policy_versions WHERE id = ?", d1).h, `${up1.s} ${JSON.stringify(t1)?.slice(0, 200)}`);
  // Approved at 1.0, then 2.0 sent to a route with an approver who isn't an editor.
  point(D, d1, d1, "approved");
  const up2 = await upload(EDITOR, `${P}/documents/${D}/versions`, { buffer: await docx(V2), name: "made-up-glucose-qc-2.docx", type: DOCX_MIME }, { is_major_revision: "true" });
  const d2 = Number(up2.j?.version_id);
  check("1b. a new version: its text is kept too", up2.s === 201 && textRow(d2)?.status === "ok" && textRow(d2)?.read_by === "upload" && textRow(d2).text.includes("Notify the point of care coordinator"), up2.text.slice(0, 200));
  const pTxt = await upload(EDITOR, `${P}/documents`, { buffer: Buffer.from("Made-up printer procedure.\nStep one.\n"), name: "printer.txt", type: "text/plain" }, { title: "Label Printer" });
  const PD = Number(pTxt.j?.id);
  const pdfBytes = Buffer.from(await (await PDFDocument.create()).save());
  const pUp = await upload(EDITOR, `${P}/documents/${PD}/versions`, { buffer: pdfBytes, name: "printer.pdf", type: "application/pdf" });
  const pdfV = Number(pUp.j?.version_id);
  check("1c. a PDF version: recorded with no text (no PDF text is read)", pUp.s === 201 && textRow(pdfV)?.status === "no_text" && textRow(pdfV)?.text == null && textRow(Number(pTxt.j?.version_id))?.status === "ok", `${pUp.s} ${JSON.stringify(textRow(pdfV))}`);
  // A clerical correction of an approved text document.
  const cUp = await upload(EDITOR, `${P}/documents`, { buffer: Buffer.from("Specimen labels carry two identifers.\nCheck them at the bedside.\n"), name: "labels.txt", type: "text/plain" }, { title: "Specimen Labels" });
  const C = Number(cUp.j?.id), c1 = Number(cUp.j?.version_id);
  point(C, c1, c1, "approved");
  const cFix = await upload(EDITOR, `${P}/documents/${C}/clerical-correction`, { buffer: Buffer.from("Specimen labels carry two identifiers.\nCheck them at the bedside.\n"), name: "labels.txt", type: "text/plain" }, { what_was_fixed: "Spelling of identifiers." });
  const c2 = Number(cFix.j?.version_id);
  check("1d. a clerical correction: its text is kept", cFix.s === 201 && textRow(c2)?.status === "ok" && textRow(c2).text.includes("identifiers"), cFix.text.slice(0, 200));

  // In the background: versions stored by other paths, or before.
  const G = doc(A, "Point of Care Oversight", "approved", { next_review_date: "2099-01-01" });
  const GLUCO = "Section 4. Each testing site keeps its own log. The operator wipes the glucometer with an approved disinfectant wipe after each use and lets it dry for two minutes before the next test. Section 5. The coordinator reviews the logs monthly.";
  const g1 = storedVersion(G, 1, "txt", GLUCO);
  point(G, g1, g1, "approved");
  const H = doc(A, "Made-up Web Procedure", "draft");
  const h1 = storedVersion(H, 1, "html", "<html><head><title>x</title><style>p{}</style></head><body><h1>Lab &amp; Site</h1><p>Lab: <<LAB_NAME>></p><p>Keep at 2&ndash;8 &#176;C.</p><table><tr><td>A</td><td>B</td></tr></table></body></html>");
  point(H, h1, null, "draft");
  const bad = doc(A, "Made-up Changed File", "draft");
  const bad1 = storedVersion(bad, 1, "txt", "This file was changed on disk.", "0".repeat(64));
  point(bad, bad1, null, "draft");
  check("1e. not read yet: no text rows for versions no upload read", !textRow(g1) && !textRow(h1) && !textRow(bad1));
  const logged: string[] = [];
  const keep = { log: console.log, error: console.error };
  console.log = (...a: any[]) => { logged.push(a.join(" ")); };
  console.error = (...a: any[]) => { logged.push(a.join(" ")); };
  const leftBefore = Number(one(`SELECT COUNT(*) AS n FROM policy_versions v WHERE NOT EXISTS (SELECT 1 FROM policy_version_texts t WHERE t.version_id = v.id)`).n);
  const run1 = await backfillVersionTexts(sqlite, 2);
  const runAll = await runVersionTextBackfill(sqlite);
  const quiet = await runVersionTextBackfill(sqlite);
  console.log = keep.log; console.error = keep.error;
  check("1f. the background run is capped per run and says what is left", run1.looked === 2 && run1.left === leftBefore - 2, JSON.stringify(run1));
  check("1g. the next run reads the rest; one with nothing left says nothing", !!runAll && runAll.left === 0 && quiet?.looked === 0 && logged.length === 1 && /^\[dc-version-text\] read \d+, no text \(PDF, picture or spreadsheet\) \d+, not read \d+, left 0$/.test(logged[0]), logged.join(" | "));
  check("1h. the log holds counts only: no title, name or text", !logged.some((l) => /glucometer|Oversight|Point of Care|Made-up|Avery|Owner/i.test(l)), logged.join(" | "));
  check("1i. a background read is kept like an upload's, in its lab", textRow(g1)?.status === "ok" && textRow(g1).read_by === "background" && textRow(g1).text === GLUCO && textRow(g1).lab_id === A && textRow(g1).document_id === G);
  check("1j. a web file: tags, styles and comments out, our <<TOKENS>> and entities kept as text", textRow(h1)?.status === "ok" && textRow(h1).text.split("\n").map((l: string) => l.trim()).filter(Boolean).join("|") === `Lab & Site|Lab: <<LAB_NAME>>|Keep at 2${String.fromCharCode(0x2013)}8 ${String.fromCharCode(0xb0)}C.|A  B`, JSON.stringify(textRow(h1)?.text));
  check("1k. a file that doesn't match its fingerprint isn't read", textRow(bad1)?.status === "file_mismatch" && textRow(bad1)?.text == null);
  check("1l. htmlToText keeps a token inside a tag's text", htmlToText("<p><<CLIA_NUMBER>> &lt;b&gt;</p>").trim() === "<<CLIA_NUMBER>> <b>");

  // ── 2. Compare two Word versions ──────────────────────────────────────────
  // The route: one step for a reviewer on the roster who also holds a view-only seat (an approver, not an editor).
  const APPROVER = await w.login("approver", "Ari Approver");
  w.member(A, APPROVER);
  const apEmp = w.roster("Ari", "Approver");
  w.seat(OWNER.id, APPROVER, A, { type: "staff_portal", roster: apEmp, perms: {} });
  w.seat(OWNER.id, APPROVER, A, { type: "view_only", perms: { mode: "view_all" } });
  const wf = await call(OWNER, "POST", `${P}/workflows`, { name: "Made-up one step" });
  const st = await call(OWNER, "POST", `${P}/workflows/${wf.j?.id}/steps`, { stepName: "Approver review", requiredRole: "specific_user", specificUserId: APPROVER.id });
  const sub = await call(OWNER, "POST", `${P}/documents/${D}/submit`, { workflowId: wf.j?.id });
  check("2a. setup: 1.0 approved, 2.0 in review on a route naming the approver", wf.s === 201 && st.s === 201 && sub.s === 200 && one("SELECT status FROM policy_documents WHERE id = ?", D).status === "in_review", `${wf.s} ${st.s} ${sub.s} ${sub.text.slice(0, 120)}`);
  const cmp = await call(EDITOR, "GET", `${P}/documents/${D}/compare`);
  const v = cmp.j;
  const show = (p: any) => p.parts.map((x: any) => (x.op === "equal" ? x.text : x.op === "delete" ? `[-${x.text}-]` : `{+${x.text}+}`)).join("");
  check("2b. by default the version in review against the approved one", cmp.s === 200 && v.from.id === d1 && v.to.id === d2 && v.from.label === "1.0" && v.to.label === "2.0" && v.from.standing === "in_effect" && v.to.standing === "current" && v.available === true, cmp.text.slice(0, 300));
  check("2c. paragraph by paragraph: same, changed, same, changed, added", v.paragraphs?.map((p: any) => p.kind).join() === "same,changed,same,changed,added", JSON.stringify(v.paragraphs?.map((p: any) => p.kind)));
  check("2d. the exact words added", show(v.paragraphs[1]) === "Run two levels of control each day {+and after every new lot +}before patient testing.", show(v.paragraphs[1]));
  check("2e. the exact words removed and added", show(v.paragraphs[3]) === "Discard test strips [-30-]{+90+} days after opening.", show(v.paragraphs[3]));
  check("2f. an added paragraph whole, unchanged text plain", show(v.paragraphs[4]) === "{+Notify the point of care coordinator of any failure.+}" && v.paragraphs[0].parts.length === 1 && v.paragraphs[0].parts[0].op === "equal" && v.paragraphs[2].parts[0].text === V1[2]);
  check("2g. the counts: 3 changes, 15 words added, 1 removed; 2 paragraphs changed, 1 added, 2 unchanged",
    v.counts?.changes === 3 && v.counts.wordsAdded === 5 + 1 + 9 && v.counts.wordsDeleted === 1 && v.counts.paragraphsChanged === 2 && v.counts.paragraphsAdded === 1 && v.counts.paragraphsDeleted === 0 && v.counts.paragraphsSame === 2, JSON.stringify(v.counts));
  check("2h. it says who made it and when, and lists every version to pick from", v.made_by === EDITOR.name && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(v.made_at) && v.versions.map((x: any) => x.id).join() === `${d1},${d2}` && /^\d{4}-\d{2}-\d{2}$/.test(v.from.uploaded_on));
  const back = await call(EDITOR, "GET", `${P}/documents/${D}/compare?from=${d2}&to=${d1}`);
  check("2i. any two versions, either way round", back.s === 200 && show(back.j.paragraphs[3]) === "Discard test strips [-90-]{+30+} days after opening." && back.j.paragraphs[4].kind === "deleted");
  check("2j. the same version twice, or another document's version: refused", (await call(EDITOR, "GET", `${P}/documents/${D}/compare?from=${d1}&to=${d1}`)).j?.code === "SAME_VERSION" && (await call(EDITOR, "GET", `${P}/documents/${D}/compare?from=${g1}&to=${d2}`)).s === 404);
  const compared = all("SELECT * FROM policy_audit_log WHERE document_id = ? AND action = 'versions_compared' ORDER BY id", D);
  check("2k. each comparison is on the document's audit trail: who, which versions", compared.length === 2 && compared[0].user_id === EDITOR.id && JSON.parse(compared[0].details).from_version_id === d1 && JSON.parse(compared[0].details).to_version_id === d2 && JSON.parse(compared[0].details).form === "screen");
  check("2l. comparing changes nothing", one("SELECT status, current_version_id, approved_version_id FROM policy_documents WHERE id = ?", D).current_version_id === d2 && one("SELECT approved_version_id AS a FROM policy_documents WHERE id = ?", D).a === d1);
  const cc = await call(EDITOR, "GET", `/api/labs/${A}/veritapolicy/documents/${C}/compare`);
  check("2m. a clerical correction against the version it corrects", cc.s === 200 && cc.j.from.id === c1 && cc.j.to.id === c2 && show(cc.j.paragraphs[0]) === "Specimen labels carry two [-identifers-]{+identifiers+}.", cc.text.slice(0, 200));

  // ── 3. A PDF version ──────────────────────────────────────────────────────
  const pc = await call(EDITOR, "GET", `${P}/documents/${PD}/compare`);
  check("3a. a PDF version: the comparison says it is available for Word and text files", pc.s === 200 && pc.j.available === false && pc.j.reason === "NOT_TEXT" && pc.j.message.startsWith("Comparison is available for Word and text files (DOCX, TXT, HTML).") && pc.j.message.includes("Version 1.1 is a PDF file") && !pc.j.paragraphs, pc.text.slice(0, 300));
  const pcPdf = await call(EDITOR, "GET", `${P}/documents/${PD}/compare.pdf`);
  check("3b. and no PDF of it", pcPdf.s === 409 && pcPdf.j?.code === "NOT_TEXT");
  check("3c. a document with one version: nothing to compare", (await call(EDITOR, "GET", `${P}/documents/${G}/compare`)).j?.code === "ONE_VERSION");
  // Patient information (main 3e33fc45 failed the PHI guard's nightly scan: a document's text kept in a text column). A version whose
  // text the upload check's document rule flags keeps no text; an empty "Patient Name: ____" template line is not patient information.
  const phiUp = await upload(EDITOR, `${P}/documents`, { buffer: Buffer.from("Made-up courier slip.\nSSN 987-65-4321 written on the bag.\n"), name: "slip.txt", type: "text/plain" }, { title: "Made-up Courier Slip" });
  const phiV = Number(phiUp.j?.version_id), PH = Number(phiUp.j?.id);
  check("3d. a version whose text holds patient information: recorded as patient_info, and no text is kept", phiUp.s === 201 && textRow(phiV)?.status === "patient_info" && textRow(phiV)?.text == null && textRow(phiV)?.char_count == null, JSON.stringify(textRow(phiV)));
  const phiV2 = Number((await upload(EDITOR, `${P}/documents/${PH}/versions`, { buffer: Buffer.from("Made-up courier slip.\nNo identifiers on the bag.\n"), name: "slip.txt", type: "text/plain" })).j?.version_id);
  const phiCmp = await call(EDITOR, "GET", `${P}/documents/${PH}/compare?from=${phiV}&to=${phiV2}`);
  check("3e. comparing it says why, with no redline", phiCmp.s === 200 && phiCmp.j.available === false && phiCmp.j.reason === "PATIENT_INFO" && /looks like it holds patient information/.test(phiCmp.j.message) && !phiCmp.j.paragraphs, phiCmp.text.slice(0, 300));
  const tmplUp = await upload(EDITOR, `${P}/documents`, { buffer: Buffer.from("Made-up requisition form.\nPatient Name: ____________\nTest ordered: ________\n"), name: "form.txt", type: "text/plain" }, { title: "Made-up Requisition Form" });
  check("3f. a form template with an empty Patient Name line keeps its text", tmplUp.s === 201 && textRow(Number(tmplUp.j?.version_id))?.status === "ok", JSON.stringify(textRow(Number(tmplUp.j?.version_id)))?.slice(0, 200));
  const { scanPhi } = await import("../../server/phiScan");
  const docTextFindings = scanPhi(sqlite).findings.filter((f: any) => f.table === "policy_version_texts");
  check("3g. the nightly scan finds nothing in kept document text (the template line is read with the document rule)", docTextFindings.length === 0, JSON.stringify(docTextFindings.map((f: any) => f.detector)));

  // ── 4. Who ────────────────────────────────────────────────────────────────
  const asWho = async (who: Login | null, lab = A, id = D) => {
    const j = await call(who, "GET", `/api/labs/${lab}/veritapolicy/documents/${id}/compare`);
    const p = await call(who, "GET", `/api/labs/${lab}/veritapolicy/documents/${id}/compare.pdf`);
    return { s: j.s, code: j.j?.code, pdf: p.s, leak: /Discard|Notify/.test(j.text + p.text) };
  };
  const ap = await asWho(APPROVER);
  check("4a. the approver on the document's route compares", ap.s === 200, JSON.stringify(ap));
  const own = await asWho(OWNER);
  check("4b. the lab's owner compares", own.s === 200, JSON.stringify(own));
  for (const [what, who, lab, id, want, code] of [
    ["a view-only reviewer off the route", VIEWER, A, D, 403, "COMPARE_NOT_ALLOWED"],
    ["a Staff login", STAFF, A, D, 403, "STAFF_OWN_ONLY"],
    ["another lab's owner, through lab A", OTHER, A, D, 403, undefined],
    ["another lab's owner, through their own lab", OTHER, X, D, 404, undefined],
    ["Veritas support", SUPPORT, A, D, 403, "VLS_SUPPORT"],
    ["no sign-in", null, A, D, 401, undefined],
  ] as const) {
    const r = await asWho(who as Login | null, lab, id);
    check(`4c. ${what}: refused, the PDF too, and nothing of the text shown`, r.s === want && r.pdf === want && !r.leak && (code === undefined || r.code === code), JSON.stringify(r));
  }
  const staffDoc = await call(STAFF, "GET", `${P}/documents/${D}`);
  check("4d. a Staff login is never told it may compare", staffDoc.s === 200 && staffDoc.j.can_open_versions === undefined && staffDoc.j.versions.length === 1);

  // ── 5. The PDF ────────────────────────────────────────────────────────────
  const pdf = await fetch(`${base}${P}/documents/${D}/compare.pdf`, { headers: { Authorization: `Bearer ${EDITOR.token}` } });
  const pdfBuf = Buffer.from(await pdf.arrayBuffer());
  const parsed = pdf.status === 200 ? await PDFDocument.load(pdfBuf) : null;
  check("5a. the comparison as a PDF, with the author metadata", pdf.status === 200 && pdf.headers.get("content-type") === "application/pdf" && pdfBuf.subarray(0, 5).toString() === "%PDF-" && parsed!.getPageCount() >= 1 && parsed!.getAuthor() === "Perplexity Computer", `${pdf.status} ${pdf.headers.get("content-type")}`);
  check("5b. it is on the audit trail as a PDF", JSON.parse(all("SELECT details FROM policy_audit_log WHERE document_id = ? AND action = 'versions_compared' ORDER BY id DESC LIMIT 1", D)[0].details).form === "pdf");
  const html = buildCompareHTML({ view: v, lab: { name: "Made-up Lab A", clia: "22D0999999" } });
  check("5c. its header: the document, both versions and their dates, who made it and when, the lab and CLIA",
    html.includes("VeritaDC&trade; Version Comparison") && html.includes("POC-7 Glucose Meter QC") && html.includes(`1.0, uploaded ${v.from.uploaded_on} (Approved version in effect)`)
      && html.includes(`2.0, uploaded ${v.to.uploaded_on} (Current)`) && html.includes(`Made ${v.made_at} by ${EDITOR.name}`) && html.includes("CLIA: 22D0999999")
      && html.includes("<del>30</del><ins>90</ins>") && /h2 \{[^}]*break-after: avoid; page-break-after: avoid;/.test(html) && !html.includes(String.fromCharCode(0x2014)));
  if (process.env.SAMPLES_DIR && pdf.status === 200) {
    fs.mkdirSync(process.env.SAMPLES_DIR, { recursive: true });
    fs.writeFileSync(path.join(process.env.SAMPLES_DIR, "veritadc-comparison-sample.pdf"), pdfBuf);
  }

  // ── 6. A finding's suggested SOPs, inside the text ────────────────────────
  // Documents someone could think of, each with "glucometer" only where it must not be found.
  const draftOnly = doc(A, "Secret Draft Procedure", "draft");
  const dd1 = storedVersion(draftOnly, 1, "txt", "Draft text: the glucometer is cleaned weekly.");
  point(draftOnly, dd1, null, "draft");
  const rev = doc(A, "Meter Storage", "draft", { next_review_date: "2099-01-01" });
  const rv1 = storedVersion(rev, 1, "txt", "Store the meters in the cabinet."), rv2 = storedVersion(rev, 2, "txt", "Store the glucometer in the cabinet. NEWDRAFTWORDS.");
  point(rev, rv2, rv1, "draft");
  const gone = doc(A, "Old Meter Procedure", "approved", { archived_at: w.now });
  const gone1 = storedVersion(gone, 1, "txt", "Archived: the glucometer goes back to the box.");
  point(gone, gone1, gone1, "approved");
  const xDoc = doc(X, "Lab X Meter Procedure", "approved");
  const x1 = storedVersion(xDoc, 1, "txt", "Lab X: the glucometer is checked daily.");
  point(xDoc, x1, x1, "approved");
  // The old gap: a finding whose word is only inside a document's text, before that text is read.
  const G2 = doc(A, "Testing Site Checklist", "approved", { next_review_date: "2099-01-01" });
  const g2v = storedVersion(G2, 1, "txt", "The site keeps the glucometer case closed between rounds.");
  point(G2, g2v, g2v, "approved");
  const f = Number((await call(EDITOR, "POST", `/api/labs/${A}/findings`, { accreditor: "CMS", anchor_date: "2026-11-01", standard_ref: "42 CFR 493.1252", finding_number: "D5413", description: "Made-up: glucometer cleaning between patients was not documented" })).j?.id);
  const titled = doc(A, "Glucometer Cleaning Log", "approved", { next_review_date: "2099-01-01" });
  const named = doc(A, "Specimen Integrity", "approved", { doc_number: "493.1252", next_review_date: "2099-01-01" });
  const opts = async () => (await call(EDITOR, "GET", `/api/labs/${A}/findings/${f}/document-options`)).j;
  let o = await opts();
  check("6a. the old gap: a word only inside a document's text isn't found until the text is read", !o.suggested.some((s: any) => s.document_id === G2), JSON.stringify(o.suggested.map((s: any) => s.title)));
  await runVersionTextBackfill(sqlite);
  o = await opts();
  const g = o.suggested.find((s: any) => s.document_id === G);
  check("6b. found inside the text, with its reason", g?.reasons?.join() === "Found in the text: glucometer", JSON.stringify(g));
  check("6c. with about 20 words around it", g?.snippet === "... testing site keeps its own log. The operator wipes the glucometer with an approved disinfectant wipe after each use and ..." && g.snippet.replace(/\.\.\. | \.\.\./g, "").split(" ").length === 20, g?.snippet);
  check("6d. the read backfill's text is found too (the old gap closed)", o.suggested.find((s: any) => s.document_id === G2)?.snippet === "The site keeps the glucometer case closed between rounds.");
  const order = o.suggested.map((s: any) => s.document_id);
  check("6e. existing reasons and order kept: the standard first, the title next, then what was found only in the text",
    order[0] === named && o.suggested[0].reasons[0] === "Names 493.1252" && order[1] === titled && o.suggested[1].reasons.join() === "Title shares: glucometer, cleaning"
      && order.indexOf(G) > order.indexOf(titled) && order.indexOf(G2) > order.indexOf(titled), JSON.stringify(o.suggested.map((s: any) => [s.title, s.reasons])));
  check("6f. never a draft's text, an archived document or another lab's", !order.some((id: number) => [draftOnly, rev, gone, xDoc].includes(id)) && !JSON.stringify(o).includes("NEWDRAFTWORDS") && !JSON.stringify(o).includes("Draft text"), JSON.stringify(o.suggested.map((s: any) => s.title)));
  for (const [what, who, want] of [["a view-only reviewer", VIEWER, 403], ["a Staff login", STAFF, 403], ["another lab's owner", OTHER, 403]] as const) {
    const r = await call(who, "GET", `/api/labs/${A}/findings/${f}/document-options`);
    check(`6g. ${what} gets no suggestions or text`, r.s === want && !/glucometer with an approved/.test(r.text), `${r.s}`);
  }
  // A word most of the lab's documents hold tells nothing apart.
  const many = suggestDocuments({ description: "Made-up: the refrigerator temperature was high" }, [1, 2, 3, 4].map((id) => ({ id, title: `Doc ${id}`, text: id === 4 ? "The refrigerator temperature is logged." : "Each temperature is logged." })), []);
  check("6h. a word in more than half the documents isn't counted; a rarer one is", many.length === 1 && many[0].id === 4 && many[0].reasons.join() === "Found in the text: refrigerator", JSON.stringify(many));

  // ── 7. My sign-offs: an approver on a Staff login sees the pair they are deciding (coordinator 2026-12-07) ──
  const SPW = ["In", "spect", "7x!"].join("-"); // inspectionFixture's made-up sign-in, built from parts
  const STAFF2 = await w.login("staff2", "Sol Staffer");
  w.member(A, STAFF2);
  w.seat(OWNER.id, STAFF2, A, { type: "staff_portal", roster: w.roster("Sol", "Staffer"), perms: {} });
  const rs = await call(OWNER, "POST", `${P}/workflows`, { name: "Made-up staff review" });
  await call(OWNER, "POST", `${P}/workflows/${rs.j?.id}/steps`, { stepName: "Bench review", requiredRole: "specific_user", specificUserId: STAFF.id });
  const S1 = ["Centrifuge Maintenance", "Wipe the rotor weekly.", "Check the lid seal monthly."];
  const S2 = ["Centrifuge Maintenance", "Wipe the rotor weekly with disinfectant.", "Check the lid seal monthly."];
  const S3v = ["Centrifuge Maintenance", "Wipe the rotor daily with disinfectant.", "Check the lid seal monthly.", "Record each check in the log."];
  const s1 = await upload(EDITOR, `${P}/documents`, { buffer: await docx(S1), name: "centrifuge.docx", type: DOCX_MIME }, { title: "Made-up Centrifuge SOP" });
  const SD = Number(s1.j?.id), sv1 = Number(s1.j?.version_id);
  point(SD, sv1, sv1, "approved");
  const sv2 = Number((await upload(EDITOR, `${P}/documents/${SD}/versions`, { buffer: await docx(S2), name: "centrifuge2.docx", type: DOCX_MIME })).j?.version_id);
  point(SD, sv2, sv2, "approved");
  const sv3 = Number((await upload(EDITOR, `${P}/documents/${SD}/versions`, { buffer: await docx(S3v), name: "centrifuge3.docx", type: DOCX_MIME })).j?.version_id);
  const ssub = await call(OWNER, "POST", `${P}/documents/${SD}/submit`, { workflowId: rs.j?.id });
  const first = await upload(EDITOR, `${P}/documents`, { buffer: Buffer.from("Made-up first procedure.\nOne step.\n"), name: "first.txt", type: "text/plain" }, { title: "Made-up First Procedure" });
  const FD = Number(first.j?.id);
  await call(OWNER, "POST", `${P}/documents/${FD}/submit`, { workflowId: rs.j?.id });
  const SQ = (id: number, rest = "") => `/api/staff-portal-session/approvals/${id}/compare${rest}`;
  const queue = (await call(STAFF, "GET", "/api/staff-portal-session/approvals")).j?.approvals ?? [];
  check("7a. setup: 1.0 and 1.1 stored, 1.1 approved, 1.2 waiting on the Staff login's step; a first version waiting too", ssub.s === 200 && queue.some((q: any) => q.document_id === SD && q.version_id === sv3) && queue.some((q: any) => q.document_id === FD), JSON.stringify(queue));
  const mine = await call(STAFF, "GET", SQ(SD));
  check("7b. from My sign-offs, the Staff login sees exactly the pair they are deciding: approved 1.1 against 1.2",
    mine.s === 200 && mine.j.from.id === sv2 && mine.j.to.id === sv3 && mine.j.available === true && mine.j.versions.map((x: any) => x.id).join() === `${sv2},${sv3}`
      && show(mine.j.paragraphs[1]) === "Wipe the rotor [-weekly-]{+daily+} with disinfectant." && show(mine.j.paragraphs[3]) === "{+Record each check in the log.+}"
      && !mine.text.includes("Wipe the rotor weekly.\""), mine.text.slice(0, 300));
  for (const [what, rest] of [["an earlier version", `?from=${sv1}`], ["the pair the other way round", `?from=${sv3}&to=${sv2}`], ["1.0 to 1.2", `?from=${sv1}&to=${sv3}`], ["another document's version", `?to=${d2}`]] as const) {
    const r = await call(STAFF, "GET", SQ(SD, rest)), rp = await call(STAFF, "GET", `/api/staff-portal-session/approvals/${SD}/compare.pdf${rest}`);
    check(`7c. any other pair is refused (${what}), the PDF too, and nothing of it shown`, r.s === 403 && r.j?.code === "ONLY_THIS_PAIR" && rp.s === 403 && !/Wipe the rotor/.test(r.text + rp.text), `${r.s} ${rp.s}`);
  }
  check("7d. VeritaDC's own comparison stays closed to the Staff login", (await call(STAFF, "GET", `${P}/documents/${SD}/compare`)).j?.code === "STAFF_OWN_ONLY");
  const spdf = await fetch(`${base}${SQ(SD, ".pdf")}`, { headers: { Authorization: `Bearer ${STAFF.token}` } });
  const spdfBuf = Buffer.from(await spdf.arrayBuffer());
  const viaRows = all("SELECT user_id, details FROM policy_audit_log WHERE document_id = ? AND action = 'versions_compared' ORDER BY id", SD).map((r: any) => ({ user: r.user_id, ...JSON.parse(r.details) }));
  check("7e. the same PDF for that pair, and the same audit row, saying it came from My sign-offs",
    spdf.status === 200 && spdfBuf.subarray(0, 5).toString() === "%PDF-" && viaRows.some((r) => r.user === STAFF.id && r.form === "pdf" && r.via === "my_signoffs" && r.from_version_id === sv2 && r.to_version_id === sv3)
      && viaRows.some((r) => r.user === STAFF.id && r.form === "screen" && r.via === "my_signoffs"), `${spdf.status} ${JSON.stringify(viaRows)}`);
  const fv = await call(STAFF, "GET", SQ(FD));
  check("7f. a first version: says there is no approved version to compare with, and no PDF", fv.s === 200 && fv.j.available === false && fv.j.reason === "FIRST_VERSION" && fv.j.message.includes("first version to be approved") && (await call(STAFF, "GET", SQ(FD, ".pdf"))).s === 409, fv.text.slice(0, 200));
  for (const [what, who] of [["a Staff login not on the route", STAFF2], ["the view-only reviewer", VIEWER], ["another lab's owner", OTHER]] as const) {
    const r = await call(who, "GET", SQ(SD)), rp = await call(who, "GET", `/api/staff-portal-session/approvals/${SD}/compare.pdf`);
    check(`7g. ${what}: refused, the PDF too`, (r.s === 404 || r.s === 401) && (rp.s === 404 || rp.s === 401) && !/Wipe the rotor/.test(r.text + rp.text), `${r.s} ${rp.s}`);
  }
  const decided = await call(STAFF, "POST", `/api/staff-portal-session/approvals/${SD}/approve`, { typed_signature: STAFF.name, password: SPW, version_id: sv3 });
  const after = await call(STAFF, "GET", SQ(SD)), afterPdf = await call(STAFF, "GET", `/api/staff-portal-session/approvals/${SD}/compare.pdf`);
  check("7h. once their step is decided, refused", decided.s === 200 && after.s === 404 && afterPdf.s === 404 && !/Wipe the rotor/.test(after.text), `${decided.s} ${decided.text.slice(0, 120)} ${after.s}`);

  // ── 0d. The lab purge clears the rows by lab ──────────────────────────────
  const empty = seed("labs", { lab_name: "Made-up Empty Lab", owner_user_id: OTHER.id, created_at: w.now, updated_at: w.now });
  seed("policy_version_texts", { lab_id: empty, document_id: 999999, version_id: 999999, status: "ok", text: "made up", extracted_at: w.now });
  const purged = await call(null, "POST", "/api/admin/purge-orphan-lab", { secret: w.ADMIN, labId: empty, confirm: true });
  check("0d. purging an empty lab clears its version text rows", purged.s === 200 && !one("SELECT 1 AS x FROM policy_version_texts WHERE lab_id = ?", empty), `${purged.s} ${purged.text.slice(0, 160)}`);

  // Deleting a document clears its text rows.
  const del = await call(OWNER, "DELETE", `${P}/documents/${PD}`);
  check("0e. deleting a document clears its version text rows", del.s === 200 && all("SELECT id FROM policy_version_texts WHERE document_id = ?", PD).length === 0, `${del.s} ${del.text.slice(0, 120)}`);

  w.finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
