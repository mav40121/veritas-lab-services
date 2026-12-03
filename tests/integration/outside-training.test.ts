// tests/integration/outside-training.test.ts
//
// STANDING integration test for outside training records with certificate files and the bulk import (B16b; server/outsideTraining.ts,
// shared/outsideTraining.ts).
//   0. The old gap: an outside training record was a link only; nothing held a file and nothing loaded many people at once.
//   1. A certificate file on a record: attach (with the no-patient-information confirmation), list, open; who and when; audit rows.
//   2. Refused uploads: no confirmation, a refused type, over 20 MB, no file, a record that isn't outside training, another person's
//      record. A file that reads like patient information is stored with a warning.
//   3. The Staff-own rule: a Staff login adds an outside training record and a certificate to their own row only, sees only their
//      own, and removes only a file they added.
//   4. Refusals: a view-only seat, Veritas support and another customer; another lab's records and files are not found.
//   5. Remove with a reason: the row stays with who, when and why, the bytes go; a record holding a file can't be deleted.
//   6. The import: inspect, preview (ready, duplicate, can't be placed, with reasons, and the people to choose), nothing stored before
//      the import, the counts and hash re-checked, the mapping remembered, patient information refuses the file, the wrong people refused.
//   7. Credits on the CE requirement: a typed record and an imported one count the same.
//   8. Undo for the whole file, keeping a record that has since had a certificate attached.
//   9. The records export and the per-customer delete classify the new tables.
//
// Boots the REAL routes against a throwaway SQLite DB (made-up people, courses and files only). Run: npm run test:outside-training
import { createRequire } from "node:module";

process.env.POLICY_STORAGE_ROOT ||= ".tmp-outsidetraining-policies";
process.env.EXPORT_ALL_DIR ||= ".tmp-outsidetraining-exports";
import { inspectionWorld, type Login } from "./inspectionFixture";

const JSZip = createRequire(import.meta.url)("jszip");

async function main() {
  const w = await inspectionWorld("otrain");
  const { A, X, call, check, one, all, sqlite, base, seat, member, login, roster } = w;
  const { OWNER, OTHER, EDITOR, VIEWER, STAFF, ADMIN_A, SUPPORT } = w;
  const { EXPORT_TABLES } = await import("../../server/exportAllTables");
  const { unclassifiedTables } = await import("../../server/exportAll");
  const { purgeRule, unruledTables } = await import("../../server/customerPurge");
  const { default: ExcelJS } = await import("exceljs");

  // The roster of lab A: Stef Staff (the Staff login, from the fixture), a coworker with a Staff invitation, two people with one name.
  const STEF = w.staffEmp;
  const CORA = roster("Cora", "Coworker");
  const CORA_LOGIN = await login("cora", "Cora Coworker"); member(A, CORA_LOGIN); seat(OWNER.id, CORA_LOGIN, A, { type: "staff_portal", roster: CORA, perms: {} });
  const DANA1 = roster("Dana", "Dup"), DANA2 = roster("Dana", "Dup");
  const TYPED = roster("Tia", "Typed"), IMPORTED = roster("Ivo", "Imported");
  const XEMP = Number(sqlite.prepare("INSERT INTO staff_employees (lab_id, user_id, tier2_lab_id, first_name, last_name, status, created_at, updated_at) VALUES (?, ?, ?, 'Xena', 'Other', 'active', ?, ?)")
    .run(w.staffLabId, OTHER.id, X, w.now, w.now).lastInsertRowid);

  const L = (lab = A) => `/api/labs/${lab}`;
  const docsUrl = (emp: number, lab = A) => `${L(lab)}/staff/employees/${emp}/documents`;
  const filesUrl = (emp: number, doc: number, file?: number, lab = A, rest = "") => `${docsUrl(emp, lab)}/${doc}/files${file ? `/${file}` : ""}${rest}`;
  type F = { name: string; type: string; bytes: Buffer };
  const PDF: F = { name: "made-up-certificate.pdf", type: "application/pdf", bytes: Buffer.from("%PDF-1.4 made-up certificate of completion") };
  const PNG: F = { name: "made-up-certificate.png", type: "image/png", bytes: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("made-up")]) };
  const docx = async (text: string): Promise<Buffer> => {
    const z = new JSZip();
    z.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
    z.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
    z.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`);
    return z.generateAsync({ type: "nodebuffer" });
  };
  const form = async (who: Login, path: string, fields: Record<string, string>, file: F | null) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    if (file) fd.append("file", new Blob([new Uint8Array(file.bytes)], { type: file.type }), file.name);
    const r = await fetch(base + path, { method: "POST", headers: { Authorization: `Bearer ${who.token}` }, body: fd });
    const text = await r.text();
    let j: any = null; try { j = JSON.parse(text); } catch { /* not JSON */ }
    return { s: r.status, j, text };
  };
  const attach = (who: Login, emp: number, doc: number, file: F | null, ack: string | null = "true", lab = A) => form(who, filesUrl(emp, doc, undefined, lab), ack === null ? {} : { hipaaAcknowledged: ack }, file);
  const open = async (who: Login, emp: number, doc: number, file: number, lab = A) => {
    const r = await fetch(base + filesUrl(emp, doc, file, lab), { headers: { Authorization: `Bearer ${who.token}` } });
    return { s: r.status, buf: Buffer.from(await r.arrayBuffer()), cd: r.headers.get("content-disposition") || "", nosniff: r.headers.get("x-content-type-options") };
  };
  const listFiles = (who: Login, emp: number, lab = A) => call(who, "GET", `${L(lab)}/staff/employees/${emp}/training-files`);
  const addRecord = (who: Login, emp: number, body: any, lab = A) => call(who, "POST", docsUrl(emp, lab), { docType: "ce_credit", ...body });
  const fileCount = () => one("SELECT COUNT(*) AS n FROM outside_training_files").n as number;
  const docCount = () => one("SELECT COUNT(*) AS n FROM staff_employee_documents").n as number;

  // ── 0. The old gap ────────────────────────────────────────────────────────
  check("0a. before this, a person's documents held a link and no file", !(sqlite.prepare("PRAGMA table_info(staff_employee_documents)").all() as any[]).some((c) => /file_data|blob/i.test(c.name)));
  const noLinkLicense = await call(EDITOR, "POST", docsUrl(STEF), { docType: "license", title: "Made-up license" });
  check("0b. a license still needs its link", noLinkLicense.s === 400 && /url/.test(noLinkLicense.j?.error || ""), noLinkLicense.text);

  // ── 1. A certificate file on a record ─────────────────────────────────────
  const r1 = await addRecord(EDITOR, STEF, { title: "Made-up Hematology Case Studies", provider: "Made-up CE Provider", credits: 2, activityDate: "2026-06-01", expirationDate: "2028-06-01" });
  const rec1 = r1.j?.id ? one("SELECT * FROM staff_employee_documents WHERE id = ?", r1.j.id) : null;
  check("1a. an editor adds an outside training record with no link, its provider and expiration", r1.s === 200 && rec1?.url === "" && rec1?.course_provider === "Made-up CE Provider" && rec1?.credits === 2 && rec1?.expiration_date === "2028-06-01", r1.text);
  const a1 = await attach(EDITOR, STEF, r1.j.id, PDF);
  const f1 = a1.j?.id ? one("SELECT * FROM outside_training_files WHERE id = ?", a1.j.id) : null;
  check("1b. and attaches its certificate: name, type, size, who and when, the confirmation, never the bytes in the answer", a1.s === 201 && a1.j.document_id === r1.j.id && a1.j.original_filename === PDF.name && a1.j.mime_type === "application/pdf" && a1.j.file_size === PDF.bytes.length && a1.j.uploaded_by_name === "Ed Editor" && !("file_data" in a1.j) && a1.j.phiWarning === null, a1.text);
  check("1c. stored in this lab, on this person and record, with its bytes", f1?.lab_id === A && f1?.employee_id === STEF && Buffer.from(f1.file_data).equals(PDF.bytes) && f1.hipaa_acknowledged === 1 && !!f1.hipaa_ack_at && f1.removed_at === null);
  const lv = await listFiles(VIEWER, STEF);
  check("1d. a view-only reviewer lists the person's files and opens one", lv.s === 200 && lv.j.length === 1 && lv.j[0].uploaded_by_name === "Ed Editor" && !/file_data|hipaa/.test(lv.text) && (await open(VIEWER, STEF, r1.j.id, a1.j.id)).buf.equals(PDF.bytes), lv.text);
  const o1 = await open(EDITOR, STEF, r1.j.id, a1.j.id);
  check("1e. it opens as an attachment, never sniffed", o1.s === 200 && /attachment/.test(o1.cd) && o1.nosniff === "nosniff");
  const auditsAttach = w.audits("outside_training_file").filter((a) => a.action === "create");
  check("1f. the record and the attach each write an audit row in the lab owner's trail", w.audits("staff_employee_document", r1.j.id).some((a) => a.action === "create" && a.module === "veritastaff") && auditsAttach.length === 1 && auditsAttach[0].owner_user_id === OWNER.id && JSON.parse(auditsAttach[0].after_json).hipaa_acknowledged === true);
  const summary1 = await call(EDITOR, "GET", `${L()}/staff/employees/${STEF}/ceu-summary`);
  const e1 = summary1.j?.entries?.find((e: any) => e.id === r1.j.id);
  check("1g. the CE summary carries the provider and expiration", e1?.provider === "Made-up CE Provider" && e1?.expirationDate === "2028-06-01" && e1?.importId === null, JSON.stringify(e1));

  // ── 2. Refused uploads ────────────────────────────────────────────────────
  const n0 = fileCount();
  check("2a. without the confirmation: refused", (await attach(EDITOR, STEF, r1.j.id, PDF, null)).j?.code === "HIPAA_ACK_REQUIRED" && (await attach(EDITOR, STEF, r1.j.id, PDF, "false")).j?.code === "HIPAA_ACK_REQUIRED");
  const exe = await attach(EDITOR, STEF, r1.j.id, { name: "cert.pdf", type: "application/pdf", bytes: Buffer.from([0x4d, 0x5a, 0x90, 0x00, 1, 2, 3]) });
  const html = await attach(EDITOR, STEF, r1.j.id, { name: "cert.html", type: "text/html", bytes: Buffer.from("<script>alert(1)</script>") });
  const wb = new ExcelJS.Workbook(); wb.addWorksheet("x").addRow(["made-up"]);
  const xlsx = await attach(EDITOR, STEF, r1.j.id, { name: "cert.xlsx", type: "application/octet-stream", bytes: Buffer.from(await wb.xlsx.writeBuffer()) });
  const txt = await attach(EDITOR, STEF, r1.j.id, { name: "cert.txt", type: "text/plain", bytes: Buffer.from("made-up") });
  check("2b. a program named as a PDF, a web page, a workbook and a text file: refused by their bytes, naming the types", [exe, html, xlsx, txt].every((x) => x.s === 400 && x.j?.code === "BAD_TYPE") && /PDF, Word/.test(exe.j?.error || ""), [exe, html, xlsx, txt].map((x) => x.text).join(" | "));
  const big = await attach(EDITOR, STEF, r1.j.id, { ...PDF, bytes: Buffer.concat([PDF.bytes, Buffer.alloc(20 * 1024 * 1024 + 1)]) });
  check("2c. over the 20 MB limit: refused", big.s === 400 && big.j?.code === "TOO_LARGE" && /20 MB/.test(big.j?.error || ""), big.text);
  check("2d. no file: refused", (await attach(EDITOR, STEF, r1.j.id, null)).j?.code === "NO_FILE");
  const lic = await call(EDITOR, "POST", docsUrl(STEF), { docType: "license", title: "Made-up license", url: "https://example.test/license" });
  check("2e. a record that isn't outside training: refused", (await attach(EDITOR, STEF, lic.j.id, PDF)).j?.code === "NOT_OUTSIDE_TRAINING");
  check("2f. a record through another person: not found", (await attach(EDITOR, CORA, r1.j.id, PDF)).s === 404);
  check("2g. nothing was stored by any of those", fileCount() === n0, `${n0} ${fileCount()}`);
  const phiDoc = await attach(EDITOR, STEF, r1.j.id, { name: "made-up-notes.docx", type: "application/octet-stream", bytes: await docx("Certificate of completion. MRN: 12345678") });
  check("2h. a Word file that reads like patient information is stored, with a warning to the person", phiDoc.s === 201 && /patient information/.test(phiDoc.j?.phiWarning || "") && phiDoc.j?.mime_type?.includes("wordprocessingml"), phiDoc.text);
  const cleanDocx = await attach(EDITOR, STEF, r1.j.id, { name: "made-up-certificate.docx", type: "application/octet-stream", bytes: await docx("Certificate of completion") });
  check("2i. a Word file without it: no warning", cleanDocx.s === 201 && cleanDocx.j.phiWarning === null, cleanDocx.text);
  const phiTitle = await addRecord(EDITOR, STEF, { title: "Review for MRN: 12345678", credits: 1, activityDate: "2026-06-02" });
  check("2j. a record whose course reads like patient information: refused", phiTitle.s === 400 && phiTitle.j?.code === "PHI_REFUSED", phiTitle.text);

  // ── 3. The Staff-own rule ─────────────────────────────────────────────────
  const own = await addRecord(STAFF, STEF, { title: "Made-up Coagulation Webinar", credits: 1, activityDate: "2026-07-01", url: "https://example.test/stef-coag" });
  check("3a. a Staff login adds an outside training record to their own row", own.s === 200 && one("SELECT employee_id, created_by_user_id FROM staff_employee_documents WHERE id = ?", own.j?.id)?.created_by_user_id === STAFF.id, own.text);
  check("3b. it is marked as their own in the audit row", JSON.parse(w.audits("staff_employee_document", own.j.id)[0]?.after_json || "{}").own_record === true);
  const staffLicense = await call(STAFF, "POST", docsUrl(STEF), { docType: "license", title: "Made-up license", url: "https://example.test/l" });
  check("3c. but not another kind of credential", staffLicense.s === 403 && staffLicense.j?.code === "STAFF_OUTSIDE_TRAINING_ONLY", staffLicense.text);
  const forCoworker = await addRecord(STAFF, CORA, { title: "Made-up course", credits: 1, activityDate: "2026-07-01" });
  check("3d. nor for a coworker", forCoworker.s === 403 && forCoworker.j?.code === "STAFF_OWN_ONLY", forCoworker.text);
  const sa = await attach(STAFF, STEF, own.j.id, PNG);
  check("3e. a Staff login attaches a certificate to their own record", sa.s === 201 && sa.j.uploaded_by_name === "Stef Staff", sa.text);
  check("3f. and to the record the lab entered for them", (await attach(STAFF, STEF, r1.j.id, PNG)).s === 201);
  const coraRec = await addRecord(EDITOR, CORA, { title: "Made-up Cora Course", credits: 3, activityDate: "2026-05-01" });
  const coraFile = await attach(EDITOR, CORA, coraRec.j.id, PDF);
  check("3g. not to a coworker's record", (await attach(STAFF, CORA, coraRec.j.id, PNG)).j?.code === "STAFF_OWN_ONLY");
  const ls = await listFiles(STAFF, STEF);
  check("3h. their own list: their name on their own uploads, nobody else's name", ls.s === 200 && ls.j.length >= 4 && ls.j.filter((f: any) => f.uploaded_by_user_id === STAFF.id).every((f: any) => f.uploaded_by_name === "Stef Staff") && ls.j.filter((f: any) => f.uploaded_by_user_id !== STAFF.id).every((f: any) => f.uploaded_by_name === null) && !/Ed Editor/.test(ls.text), ls.text.slice(0, 300));
  check("3i. a coworker's files: refused to list and to open", (await listFiles(STAFF, CORA)).j?.code === "STAFF_OWN_ONLY" && (await open(STAFF, CORA, coraRec.j.id, coraFile.j.id)).s === 403);
  check("3j. their own opens", (await open(STAFF, STEF, own.j.id, sa.j.id)).buf.equals(PNG.bytes));
  const notMine = await call(STAFF, "POST", filesUrl(STEF, r1.j.id, a1.j.id, A, "/remove"), { reason: "Made-up: not mine" });
  check("3k. a Staff login can't remove a file the lab added", notMine.s === 403 && notMine.j?.code === "NOT_YOUR_FILE", notMine.text);
  const mine = await call(STAFF, "POST", filesUrl(STEF, own.j.id, sa.j.id, A, "/remove"), { reason: "Made-up: the wrong certificate" });
  check("3l. and removes one they added, with a reason", mine.s === 200 && one("SELECT removed_by_user_id FROM outside_training_files WHERE id = ?", sa.j.id).removed_by_user_id === STAFF.id, mine.text);
  check("3m. a Staff login can't delete a record", (await call(STAFF, "DELETE", `${L()}/staff/employee-documents/${own.j.id}`)).s === 403);
  const sumStaff = await call(STAFF, "GET", `${L()}/staff/employees/${STEF}/ceu-summary`);
  check("3n. their CE summary counts their own entry", sumStaff.s === 200 && sumStaff.j.entries.some((e: any) => e.id === own.j.id), sumStaff.text.slice(0, 200));

  // ── 4. Refusals ───────────────────────────────────────────────────────────
  const n1 = fileCount(), d1 = docCount();
  for (const [who, u] of [["a view-only reviewer", VIEWER], ["Veritas support", SUPPORT], ["another customer", OTHER]] as const) {
    const up = await attach(u, STEF, r1.j.id, PDF);
    const rm = await call(u, "POST", filesUrl(STEF, r1.j.id, a1.j.id, A, "/remove"), { reason: "Made-up reason" });
    check(`4a. ${who} can't attach or remove`, up.s === 403 && rm.s === 403, `${up.s} ${rm.s} ${up.text.slice(0, 120)}`);
  }
  check("4b. support is refused as signing for the lab", (await attach(SUPPORT, STEF, r1.j.id, PDF)).j?.code === "VLS_SUPPORT_CANNOT_SIGN");
  check("4c. a view-only reviewer can't add a record", (await addRecord(VIEWER, STEF, { title: "Made-up", credits: 1, activityDate: "2026-07-01" })).s === 403);
  check("4d. another customer reads none of it", (await listFiles(OTHER, STEF)).s === 403 && (await open(OTHER, STEF, r1.j.id, a1.j.id)).s === 403);
  const xr = await addRecord(OTHER, XEMP, { title: "Made-up X course", credits: 1, activityDate: "2026-07-01" }, X);
  const xf = await attach(OTHER, XEMP, xr.j?.id, PDF, "true", X);
  check("4e. the other customer works in their own lab", xr.s === 200 && xf.s === 201 && one("SELECT lab_id FROM outside_training_files WHERE id = ?", xf.j?.id)?.lab_id === X, `${xr.text} ${xf.text}`);
  check("4f. another lab's person, record and file aren't found through this lab", (await attach(EDITOR, XEMP, xr.j.id, PDF)).s === 404 && (await open(EDITOR, XEMP, xr.j.id, xf.j.id)).s === 404 && (await listFiles(EDITOR, XEMP)).s === 404);
  check("4g. nor this lab's through the other lab", (await open(OTHER, STEF, r1.j.id, a1.j.id, X)).s === 404 && (await call(OTHER, "POST", filesUrl(STEF, r1.j.id, a1.j.id, X, "/remove"), { reason: "Made-up" })).s === 404 && (await listFiles(OTHER, STEF, X)).s === 404);
  check("4h. a file isn't found through another record", (await open(EDITOR, STEF, own.j.id, a1.j.id)).s === 404);
  check("4i. nothing was written by any refusal", fileCount() === n1 + 1 && docCount() === d1 + 1);

  // ── 5. Remove with a reason ───────────────────────────────────────────────
  const RM = filesUrl(STEF, r1.j.id, a1.j.id, A, "/remove");
  check("5a. a reason is required", (await call(EDITOR, "POST", RM, {})).j?.code === "REASON_REQUIRED" && (await call(EDITOR, "POST", RM, { reason: "  " })).j?.code === "REASON_REQUIRED");
  check("5b. a reason that reads like patient information is refused", (await call(EDITOR, "POST", RM, { reason: "Wrong file, MRN 12345678" })).j?.code === "PHI_REFUSED");
  const delHeld = await call(EDITOR, "DELETE", `${L()}/staff/employee-documents/${r1.j.id}`);
  check("5c. a record holding a certificate file can't be deleted", delHeld.s === 409 && delHeld.j?.code === "HAS_CERTIFICATE_FILE", delHeld.text);
  const rm = await call(ADMIN_A, "POST", RM, { reason: "Made-up: the certificate for another course" });
  const after = one("SELECT * FROM outside_training_files WHERE id = ?", a1.j.id);
  check("5d. an admin removes it: the row stays with who, when and why, the bytes go", rm.s === 200 && !!after.removed_at && after.removed_by_user_id === ADMIN_A.id && after.removal_reason === "Made-up: the certificate for another course" && after.file_data === null && after.original_filename === PDF.name, rm.text);
  check("5e. it stops showing and no longer opens", !(await listFiles(EDITOR, STEF)).j.some((f: any) => f.id === a1.j.id) && (await open(EDITOR, STEF, r1.j.id, a1.j.id)).s === 410);
  const ra = w.audits("outside_training_file", a1.j.id).find((a) => a.action === "update");
  check("5f. the removal writes the audit row, with what it was and why", !!ra && ra.user_id === ADMIN_A.id && JSON.parse(ra.before_json).filename === PDF.name && JSON.parse(ra.after_json).reason === "Made-up: the certificate for another course");
  check("5g. removing it again: refused", (await call(EDITOR, "POST", RM, { reason: "Again" })).j?.code === "ALREADY_REMOVED");

  // ── 6. The import ─────────────────────────────────────────────────────────
  const IMP = `${L()}/veritaceu/imports`;
  const today = new Date().toISOString().slice(0, 10);
  const header = "Learner Email,Learner Name,Course Title,Provider,Completed On,CEUs,Expires,Certificate URL";
  const csvRows = [
    `${STAFF.email.toUpperCase()},Someone Else,Made-up Chemistry Update,Made-up Provider,03/01/2026,1.5,,https://example.test/c/1`, // 2: by email
    `,"Coworker, Cora",Made-up Safety Annual,Made-up Provider,03/02/2026,1,03/02/2027,`,                                            // 3: by exact name
    `,Dana Dup,Made-up Micro Review,Made-up Provider,03/03/2026,2,,`,                                                                    // 4: two people
    `pat.unknown@example.test,Pat Unknown,Made-up Micro Review,Made-up Provider,03/03/2026,2,,`,                                       // 5: nobody
    `,Stef Staff,Made-up Hematology Case Studies,Made-up CE Provider,06/01/2026,2,,`,                                                  // 6: on file already
    `,"Coworker, Cora",Made-up Safety Annual,Made-up Provider,03/02/2026,1,03/02/2027,`,                                            // 7: twin of 3
    `,Cora Coworker,Made-up Lab Math,Made-up Provider,31/12/2026,1,,`,                                                                 // 8: bad date
    `,Ivo Imported,Made-up Equal Credits,Made-up Provider,04/01/2026,2.25,,`,                                                          // 9: for section 7
  ];
  const csv = (rows: string[], h = header) => Buffer.from([h, ...rows].join("\r\n") + "\r\n");
  const CSV: F = { name: "made-up-lms-export.csv", type: "text/csv", bytes: csv(csvRows) };
  const mapping = { sheet: null, headerRow: 1, dateOrder: "mdy", columns: { email: "Learner Email", name: "Learner Name", course: "Course Title", provider: "Provider", completed: "Completed On", credits: "CEUs", expiration: "Expires", link: "Certificate URL" } };
  const fields = (extra: Record<string, unknown> = {}) => Object.fromEntries(Object.entries({ mapping, ...extra }).map(([k, v]) => [k, JSON.stringify(v)]));

  const setup0 = await call(EDITOR, "GET", `${IMP}/setup`);
  check("6a. setup: no mapping remembered yet, the roster to choose from, the limits", setup0.s === 200 && setup0.j.mapping === null && setup0.j.roster.some((p: any) => p.id === DANA2) && setup0.j.can_import === true && setup0.j.max_mb === 10, setup0.text.slice(0, 200));
  const ins = await form(EDITOR, `${IMP}/inspect`, {}, CSV);
  check("6b. inspect: the columns, a few rows and the file's hash", ins.s === 200 && ins.j.headers.join("|") === header.replace(/,/g, "|") && ins.j.data_rows === csvRows.length && ins.j.sample.length === 6 && /^[0-9a-f]{64}$/.test(ins.j.file_sha256), ins.text.slice(0, 300));
  const xwb = new ExcelJS.Workbook(); const ws = xwb.addWorksheet("Completions");
  ws.addRow(["Made-up LMS completions"]); ws.addRow(["Email", "Course", "Completed"]); ws.addRow([STAFF.email, "Made-up Excel Course", new Date(Date.UTC(2026, 2, 5))]);
  const XL: F = { name: "made-up-lms.xlsx", type: "application/octet-stream", bytes: Buffer.from(await xwb.xlsx.writeBuffer()) };
  const insX = await form(EDITOR, `${IMP}/inspect`, {}, XL);
  check("6c. an Excel export reads too, its header row found", insX.s === 200 && insX.j.header_row === 2 && insX.j.headers.join("|") === "Email|Course|Completed" && insX.j.sheets[0] === "Completions", insX.text.slice(0, 300));

  const d0 = docCount();
  const pv = await form(EDITOR, `${IMP}/preview`, fields(), CSV);
  const pr = (n: number) => pv.j?.rows?.find((r: any) => r.row === n);
  check("6d. preview: counts", pv.s === 200 && JSON.stringify(pv.j.counts) === JSON.stringify({ ready: 3, duplicate: 2, unplaced: 3 }), JSON.stringify(pv.j?.counts ?? pv.text));
  check("6e. preview: matched by email, whatever the name says", pr(2)?.outcome === "ready" && pr(2)?.employee_id === STEF && pr(2)?.matched_by === "email");
  check("6f. preview: matched by exact name, Last, First", pr(3)?.outcome === "ready" && pr(3)?.employee_id === CORA && pr(3)?.matched_by === "name");
  check("6g. preview: a name two people have is listed to choose, never guessed", pr(4)?.outcome === "unplaced" && pr(4)?.employee_id === null && /matches 2 people/.test(pr(4)?.reason));
  check("6h. preview: someone not on the roster is listed to choose", pr(5)?.outcome === "unplaced" && /isn't matched/.test(pr(5)?.reason));
  check("6i. preview: a record on file already is a duplicate", pr(6)?.outcome === "duplicate" && /already has/.test(pr(6)?.reason), JSON.stringify(pr(6)));
  check("6j. preview: twice in the file is a duplicate", pr(7)?.outcome === "duplicate" && /row 3/.test(pr(7)?.reason));
  check("6k. preview: a date that can't be read, with the reason", pr(8)?.outcome === "unplaced" && /can't be read as month, day, year/.test(pr(8)?.reason), JSON.stringify(pr(8)));
  const unmatchedKeys = (pv.j?.people ?? []).map((p: any) => p.key).sort();
  check("6l. preview: the people to choose", JSON.stringify(unmatchedKeys) === JSON.stringify(["e:pat.unknown@example.test", "n:dana dup"]) && pv.j.people.find((p: any) => p.key === "n:dana dup").candidates.length === 2, JSON.stringify(pv.j?.people));
  check("6m. nothing was stored by inspect or preview", docCount() === d0 && one("SELECT COUNT(*) AS n FROM outside_training_imports").n === 0 && one("SELECT COUNT(*) AS n FROM outside_training_import_mappings").n === 0);

  const people = { "n:dana dup": DANA2, "e:pat.unknown@example.test": 0 };
  const pv2 = await form(EDITOR, `${IMP}/preview`, fields({ people }), CSV);
  check("6n. with the choices: Dana is the one chosen, Pat is left out with the reason", pv2.j?.rows?.find((r: any) => r.row === 4)?.employee_id === DANA2 && /left out/.test(pv2.j?.rows?.find((r: any) => r.row === 5)?.reason) && JSON.stringify(pv2.j?.counts) === JSON.stringify({ ready: 4, duplicate: 2, unplaced: 2 }), JSON.stringify(pv2.j?.counts));
  const expected = { ...pv2.j.counts, file_sha256: pv2.j.file_sha256 };
  check("6o. import without the preview's counts: refused", (await form(EDITOR, IMP, fields({ people }), CSV)).j?.code === "PREVIEW_FIRST");
  check("6p. import with other counts: refused", (await form(EDITOR, IMP, fields({ people, expected: { ...expected, ready: 9 } }), CSV)).j?.code === "COUNT_CHANGED");
  check("6q. import of another file than the preview's: refused", (await form(EDITOR, IMP, fields({ people, expected }), { ...CSV, bytes: csv(csvRows.slice(0, 3)) })).j?.code === "FILE_CHANGED");
  check("6r. import with other choices than the preview's: refused by the counts", (await form(EDITOR, IMP, fields({ expected }), CSV)).j?.code === "COUNT_CHANGED");
  // The wrong people
  for (const [who, u, code] of [["a view-only reviewer", VIEWER, null], ["a Staff login", STAFF, null], ["another customer", OTHER, null]] as const) {
    const r = await form(u, IMP, fields({ people, expected }), CSV);
    const p = await form(u, `${IMP}/preview`, fields({ people }), CSV);
    check(`6s. ${who} can't preview or import`, r.s === 403 && p.s === 403 && (code === null || r.j?.code === code), `${r.s} ${p.s}`);
  }
  const supPv = await form(SUPPORT, `${IMP}/preview`, fields({ people }), CSV);
  const supIm = await form(SUPPORT, IMP, fields({ people, expected }), CSV);
  check("6t. Veritas support previews (it helps set up) but can't import", supPv.s === 200 && supPv.j.can_import === false && supIm.s === 403 && supIm.j?.code === "VLS_SUPPORT_CANNOT_SIGN", `${supPv.s} ${supIm.text.slice(0, 120)}`);
  check("6u. nothing was stored by any of those", docCount() === d0 && one("SELECT COUNT(*) AS n FROM outside_training_imports").n === 0);

  const im = await form(EDITOR, IMP, fields({ people, expected }), CSV);
  const impRow = im.j?.import_id ? one("SELECT * FROM outside_training_imports WHERE id = ?", im.j.import_id) : null;
  const made = all("SELECT * FROM staff_employee_documents WHERE import_id = ? ORDER BY import_row", im.j?.import_id ?? -1);
  check("6v. import: the ready rows become outside training records, each with its row number", im.s === 200 && made.length === 4 && made.map((d) => d.import_row).join() === "2,3,4,9" && made.every((d) => d.doc_type === "ce_credit" && d.created_by_user_id === EDITOR.id), im.text);
  check("6w. each record as the file has it", made[0].employee_id === STEF && made[0].title === "Made-up Chemistry Update" && made[0].credits === 1.5 && made[0].activity_date === "2026-03-01" && made[0].url === "https://example.test/c/1" && made[0].course_provider === "Made-up Provider"
    && made[1].employee_id === CORA && made[1].expiration_date === "2027-03-02" && made[1].url === "" && made[2].employee_id === DANA2);
  check("6x. the import keeps the file's name and hash, the people chosen and the rows left out, never the file", impRow?.file_name === CSV.name && impRow?.file_sha256 === expected.file_sha256 && impRow?.record_count === 4 && JSON.parse(impRow?.unplaced_rows_json).join() === "5,8" && JSON.parse(impRow?.duplicate_rows_json).join() === "6,7" && JSON.parse(impRow?.people_json).length === 2 && !(sqlite.prepare("PRAGMA table_info(outside_training_imports)").all() as any[]).some((c) => /data|blob|content/i.test(c.name)));
  const ia = w.audits("outside_training_import", im.j.import_id)[0];
  check("6y. one audit row, with the counts", !!ia && ia.module === "veritastaff" && JSON.parse(ia.after_json).ready === 4 && JSON.parse(ia.after_json).people === 4);
  const setup1 = await call(EDITOR, "GET", `${IMP}/setup`);
  check("6z. the mapping is remembered for the lab", setup1.j?.mapping?.mapping?.columns?.course === "Course Title" && setup1.j.mapping.updated_by_name === "Ed Editor");
  const again = await form(EDITOR, `${IMP}/preview`, fields({ people }), CSV);
  check("6z1. the same file again: every row it imported is now a duplicate", again.j?.counts?.ready === 0 && again.j?.counts?.duplicate === 6, JSON.stringify(again.j?.counts));
  const sumCora = await call(EDITOR, "GET", `${L()}/staff/employees/${CORA}/ceu-summary`);
  const ce = sumCora.j?.entries?.find((e: any) => e.importId === im.j.import_id);
  check("6z2. the person's CE card names the file and row it came from", ce?.importFile === CSV.name && ce?.importRow === 3 && ce?.provider === "Made-up Provider", JSON.stringify(ce));
  // Patient information refuses the file
  const phiCol = await form(EDITOR, `${IMP}/inspect`, {}, { ...CSV, bytes: csv([`a@example.test,A B,Made-up,P,03/01/2026,1,,,Made-up`], `${header},Patient Name`) });
  check("6z3. a column that looks like patient information refuses the file, naming it", phiCol.s === 400 && phiCol.j?.code === "PHI_COLUMN" && phiCol.j?.column === "Patient Name", phiCol.text);
  const phiCell = await form(EDITOR, `${IMP}/preview`, fields(), { ...CSV, bytes: csv([`,Cora Coworker,Made-up review of MRN: 12345678,P,03/01/2026,1,,`]) });
  check("6z4. a cell that looks like patient information refuses the file, naming the line and column", phiCell.s === 400 && phiCell.j?.code === "PHI_REFUSED" && /^Line 2, Course Title looks like patient information/.test(phiCell.j?.error), phiCell.text);
  check("6z5. a file name that looks like patient information is refused", (await form(EDITOR, `${IMP}/inspect`, {}, { ...CSV, name: "MRN 12345678 training.csv" })).j?.code === "PHI_REFUSED");
  check("6z6. the staff member's own name and email columns are not patient information", ins.s === 200);
  // Reading the imports
  const lsV = await call(VIEWER, "GET", IMP), lsS = await call(STAFF, "GET", IMP);
  check("6z7. a view-only reviewer reads the imports on file; a Staff login can't (it names coworkers)", lsV.s === 200 && lsV.j.imports[0].id === im.j.import_id && lsV.j.imports[0].records_on_file === 4 && lsS.s === 403 && lsS.j?.code === "STAFF_OWN_ONLY", `${lsV.text.slice(0, 200)} ${lsS.text}`);
  check("6z8. another lab doesn't find this lab's import", (await call(OTHER, "GET", `${L(X)}/veritaceu/imports/${im.j.import_id}`)).s === 404 && (await call(OTHER, "POST", `${L(X)}/veritaceu/imports/${im.j.import_id}/undo`, { reason: "Made-up" })).s === 404 && (await call(OTHER, "GET", `${L(X)}/veritaceu/imports`)).j?.imports?.length === 0);
  check("6z9. a Staff login and a view-only seat can't read the setup (it lists the roster)", (await call(STAFF, "GET", `${IMP}/setup`)).s === 403 && (await call(VIEWER, "GET", `${IMP}/setup`)).s === 403);

  // ── 7. Credits on the CE requirement: typed and imported count the same ──
  const typed = await addRecord(EDITOR, TYPED, { title: "Made-up Equal Credits", provider: "Made-up Provider", credits: 2.25, activityDate: "2026-04-01" });
  const sT = (await call(EDITOR, "GET", `${L()}/staff/employees/${TYPED}/ceu-summary`)).j, sI = (await call(EDITOR, "GET", `${L()}/staff/employees/${IMPORTED}/ceu-summary`)).j;
  const pick = (s: any) => ({ required: s.required, cycleMonths: s.cycleMonths, earned: s.earned, remaining: s.remaining, pct: s.pct, met: s.met, inCycleCount: s.inCycleCount, credits: s.entries.map((e: any) => [e.credits, e.activityDate, e.inCycle]) });
  check("7a. a typed record and an imported one with the same credits and date read the same on the CE requirement", typed.s === 200 && JSON.stringify(pick(sT)) === JSON.stringify(pick(sI)) && sI.earned === 2.25, JSON.stringify([pick(sT), pick(sI)]));
  const team = (await call(EDITOR, "GET", `${L()}/veritaceu/roster-summary`)).j.roster;
  const rT = team.find((r: any) => r.employeeId === TYPED), rI = team.find((r: any) => r.employeeId === IMPORTED);
  check("7b. and on the team's CE status", ["earned", "required", "remaining", "pct", "met", "inCycleCount", "lastActivityDate"].every((k) => rT[k] === rI[k]), JSON.stringify([rT, rI]));
  void today;

  // ── 8. Undo for the whole file ────────────────────────────────────────────
  const coraImported = made[1];
  const held = await attach(EDITOR, CORA, coraImported.id, PDF);
  const detail = await call(VIEWER, "GET", `${IMP}/${im.j.import_id}`);
  check("8a. the import's records and what an undo would do", detail.s === 200 && detail.j.records.length === 4 && detail.j.undo.will_remove === 3 && detail.j.undo.stays.length === 1 && detail.j.undo.stays[0].id === coraImported.id && /certificate file/.test(detail.j.undo.stays[0].why), detail.text.slice(0, 300));
  check("8b. a reason is required", (await call(EDITOR, "POST", `${IMP}/${im.j.import_id}/undo`, {})).j?.code === "REASON_REQUIRED");
  check("8c. the wrong people can't take it back", (await call(VIEWER, "POST", `${IMP}/${im.j.import_id}/undo`, { reason: "Made-up" })).s === 403 && (await call(STAFF, "POST", `${IMP}/${im.j.import_id}/undo`, { reason: "Made-up" })).s === 403 && (await call(SUPPORT, "POST", `${IMP}/${im.j.import_id}/undo`, { reason: "Made-up" })).j?.code === "VLS_SUPPORT_CANNOT_SIGN");
  check("8d. a count that changed since it was shown: refused", (await call(EDITOR, "POST", `${IMP}/${im.j.import_id}/undo`, { reason: "Made-up", expected_remove: 4 })).j?.code === "COUNT_CHANGED");
  const undo = await call(EDITOR, "POST", `${IMP}/${im.j.import_id}/undo`, { reason: "Made-up: loaded the wrong quarter", expected_remove: 3 });
  const left = all("SELECT id FROM staff_employee_documents WHERE import_id = ?", im.j.import_id).map((r) => r.id);
  check("8e. undo takes the import's records off, and keeps the one with a certificate, named", undo.s === 200 && undo.j.removed === 3 && undo.j.stays.length === 1 && left.join() === String(coraImported.id) && held.s === 201, undo.text);
  const impAfter = one("SELECT * FROM outside_training_imports WHERE id = ?", im.j.import_id);
  check("8f. the import says who took it back, when and why", impAfter.undone_by_user_id === EDITOR.id && impAfter.undo_reason === "Made-up: loaded the wrong quarter" && impAfter.undone_count === 3 && !!impAfter.undone_at);
  check("8g. the credits come off the CE requirement", (await call(EDITOR, "GET", `${L()}/staff/employees/${IMPORTED}/ceu-summary`)).j.earned === 0 && !(await call(EDITOR, "GET", `${L()}/staff/employees/${STEF}/ceu-summary`)).j.entries.some((e: any) => e.importId === im.j.import_id));
  const ua = w.audits("outside_training_import.undo", im.j.import_id)[0];
  check("8h. one audit row, with the records removed and the reason", !!ua && JSON.parse(ua.before_json).records.length === 3 && JSON.parse(ua.after_json).reason === "Made-up: loaded the wrong quarter");
  check("8i. taking it back again: refused", (await call(EDITOR, "POST", `${IMP}/${im.j.import_id}/undo`, { reason: "Again" })).j?.code === "ALREADY_TAKEN_BACK");

  // ── 9. The records export and the per-customer delete ─────────────────────
  check("9a. the new tables are in the export by lab and have purge rules", ["outside_training_files", "outside_training_imports", "outside_training_import_mappings"].every((t) => (EXPORT_TABLES as any)[t]?.scope.kind === "lab" && purgeRule(t)?.kind === "delete") && unclassifiedTables(sqlite).length === 0 && unruledTables(sqlite).length === 0, [...unclassifiedTables(sqlite), ...unruledTables(sqlite)].join(", "));

  w.finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
