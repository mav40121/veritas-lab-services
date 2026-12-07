// tests/integration/veritadc-change-requests.test.ts
//
// STANDING integration test for VeritaDC change requests (B31, owner direction 2026-12-07; server/policyChangeRequests.ts):
//   0.  The table and its migration columns; Download all records, the customer purge, the orphan-lab purge, a document's delete
//       and Veritas support's refused writes all name it.
//   1.  Asking: a Staff login, an editor and a reviewer on a view-only seat each ask on an approved document; the document's owner
//       and the editors who can edit it are emailed (the mailer stub), never the asker, a Staff login, a view-only seat, an editor
//       limited to other manuals or Veritas support. A draft is refused, patient information is refused, what and why are
//       required. Veritas support, another lab's owner (by its URL and by ours) are refused and nothing is stored.
//   2.  Who sees what: a Staff login lists only its own requests, with no other asker's name or words and no decider's name; an
//       editor limited to chosen manuals sees those manuals' requests and its own; an editor sees all; support reads all.
//   3.  Deciding: a Staff login, a view-only seat, support, a limited editor outside its manuals and another lab are refused;
//       declining needs a reason (and no patient information); the asker is emailed on accept and decline; a decision is once.
//   4.  A version answers requests: the upload's answers_requests links them (an open one is accepted by it), refuses a declined
//       one or another document's before anything is written; approving that version makes them Done and emails each asker.
//   5.  The document's audit trail shows the request, the decision, the version that answers it and its close, with before
//       and after.
//   6.  One person asks at most 10 times in 24 hours.
//   7.  Deleting the document removes its requests.
//
// Boots the REAL routes against a throwaway SQLite DB (made-up rows only). Run: npm run test:veritadc-change-requests

import http from "node:http";
import fs from "node:fs";
import express from "express";
import { createRequire } from "node:module";
import { registerRoutes } from "../../server/routes";
import { db } from "../../server/db";
import { issueSession } from "../../server/sessionAuth";
import { changeRequestMailer, changeRequestMailIdle } from "../../server/policyChangeRequests";
import { EXPORT_TABLES } from "../../server/exportAllTables";
import { purgeRule } from "../../server/customerPurge";
import { vlsSupportBlocked } from "../../server/vlsSupport";
import { changeSummaryFrom, parseAnswerIds } from "../../shared/policyChangeRequests";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}

// A small made-up PDF with one line of text per entry.
function madeUpPdf(lines: string[]): Buffer {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const stream = `BT /F1 16 Tf 72 720 Td 22 TL ${lines.map((l) => `(${esc(l)}) Tj T*`).join(" ")} ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

async function main() {
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET!;
  const PW = ["Change", "request", "31!"].join("-");
  const now = new Date().toISOString();
  const stamp = Date.now();

  // The mailer stub: every email that would go out.
  const sent: Array<{ to: string; subject: string; html: string }> = [];
  changeRequestMailer.pauseMs = 0;
  changeRequestMailer.send = async (m) => { sent.push(m); };
  const mailSince = async (n: number) => { await changeRequestMailIdle(); return sent.slice(n); };

  const call = async (method: string, p: string, body?: unknown, token?: string) => {
    const r = await fetch(base + p, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json: any = {};
    try { json = JSON.parse(text); } catch {}
    return { status: r.status, body: json, text };
  };
  const mkLab = async (tag: string) => {
    const email = `chgreq-${tag}-${stamp}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name: `Owner ${tag.toUpperCase()}`, hipaa_acknowledged: true });
    const prov = await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: `Change Request Lab ${tag}`, plan: "hospital", isWarehouse: true });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    sqlite.prepare("UPDATE users SET email_verification_pending = 0 WHERE id = ?").run(userId);
    return { email, token: reg.body.token as string, labId: prov.body.labId as number, userId };
  };
  // A made-up person in the lab with a seat of the given kind.
  const addSeat = async (L: { labId: number; userId: number }, tag: string, seatType: string, permissions: string, name: string) => {
    const email = `chgreq-${tag}-${stamp}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?,?, 'staff','active',1,?,?,?)").run(L.labId, userId, now, now, now);
    sqlite.prepare("UPDATE users SET lab_id = ?, email_verification_pending = 0 WHERE id = ?").run(L.labId, userId);
    let emp: number | null = null;
    if (seatType === "staff_portal") {
      const staffLab = (sqlite.prepare("SELECT id FROM staff_labs WHERE tier2_lab_id = ?").get(L.labId) as any)?.id
        ?? Number(sqlite.prepare("INSERT INTO staff_labs (user_id, lab_name, clia_number, tier2_lab_id, created_at, updated_at) VALUES (?, 'Change Request Lab', '22D0000931', ?, ?, ?)").run(L.userId, L.labId, now, now).lastInsertRowid);
      const [last, first] = name.split(" ").reverse();
      emp = Number(sqlite.prepare("INSERT INTO staff_employees (lab_id, tier2_lab_id, user_id, last_name, first_name, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'Medical Technologist', 'active', ?, ?)").run(staffLab, L.labId, L.userId, last, first, now, now).lastInsertRowid);
    }
    sqlite.prepare("INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, seat_type, lab_id, staff_employee_id, permissions) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)")
      .run(L.userId, email, userId, now, now, seatType, L.labId, emp, permissions);
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
    const token = issueSession(sqlite, userId, { headers: { "user-agent": "change-request-test" }, ip: "127.0.0.1" }).token as string;
    return { email, userId, token, name };
  };
  const upload = async (L: { token: string; labId: number }, title: string, docNumber: string, manualId: number | null) => {
    const fd = new FormData();
    fd.append("file", new Blob([madeUpPdf([title, "MADEUP-V1"])], { type: "application/pdf" }), "made-up.pdf");
    fd.append("title", title);
    fd.append("doc_number", docNumber);
    if (manualId != null) fd.append("manual_id", String(manualId));
    const r = await fetch(`${base}/api/labs/${L.labId}/veritapolicy/documents`, { method: "POST", headers: { Authorization: `Bearer ${L.token}` }, body: fd });
    return (await r.json().catch(() => ({}))) as any;
  };
  const newVersion = async (labId: number, token: string, docId: number, answers: string | null, summary: string) => {
    const fd = new FormData();
    fd.append("file", new Blob([madeUpPdf(["Made-up revision", String(Date.now())])], { type: "application/pdf" }), "made-up-v2.pdf");
    fd.append("is_major_revision", "0");
    fd.append("change_summary", summary);
    if (answers != null) fd.append("answers_requests", answers);
    const r = await fetch(`${base}/api/labs/${labId}/veritapolicy/documents/${docId}/versions`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: fd });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  const one = (q: string, ...a: unknown[]) => sqlite.prepare(q).get(...a) as any;
  const count = (q: string, ...a: unknown[]) => Number((sqlite.prepare(q).get(...a) as any).n);

  try {
    // ── 0. The table and where it is named ──
    const cols = (sqlite.prepare("PRAGMA table_info(policy_change_requests)").all() as any[]).map((c) => c.name);
    const want = ["id", "lab_id", "document_id", "number", "version_id", "section", "what", "why", "requested_by", "requester_name", "via_staff_login", "status", "decided_by", "decided_at", "decision_note", "answered_by_version_id", "answered_at", "answered_by", "done_at", "created_at", "updated_at"];
    check("0. policy_change_requests has every column", want.every((c) => cols.includes(c)), cols.join(","));
    check("0. Download all records takes it with the lab's VeritaDC records", EXPORT_TABLES.policy_change_requests?.scope.kind === "lab" && EXPORT_TABLES.policy_change_requests?.module === "VeritaDC");
    const rule = purgeRule("policy_change_requests");
    check("0. the customer purge deletes the lab's requests", rule?.kind === "delete" && /lab_id/.test((rule as any).where));
    const routesSrc = fs.readFileSync(new URL("../../server/routes.ts", import.meta.url), "utf8");
    check("0. the orphan-lab purge deletes them by a literal statement", routesSrc.includes(`sqlite.prepare("DELETE FROM policy_change_requests WHERE lab_id = ?").run(id);`));
    check("0. Veritas support is refused all three writes", ["POST /api/labs/:labId/veritapolicy/documents/:id/change-requests", "POST /api/labs/:labId/veritapolicy/documents/:id/change-requests/:requestId/accept", "POST /api/labs/:labId/veritapolicy/documents/:id/change-requests/:requestId/decline"].every((k) => {
      const [m, p] = k.split(" ");
      return !!vlsSupportBlocked(m, p, {});
    }));
    check("0. a change summary starts from the requests", changeSummaryFrom([{ number: 3, section: "4.2 Rejection", what: "Add hemolysis" }, { number: 5, what: "Fix the phone number" }]) === "Change request 3 (4.2 Rejection): Add hemolysis; Change request 5: Fix the phone number");
    check("0. the answers field reads a comma list or a JSON array, and refuses anything else", JSON.stringify(parseAnswerIds("3, 5,3")) === "[3,5]" && JSON.stringify(parseAnswerIds("[7]")) === "[7]" && parseAnswerIds("x") === null && JSON.stringify(parseAnswerIds("")) === "[]");

    const A = await mkLab("a");
    const B = await mkLab("b");
    const P = `/api/labs/${A.labId}/veritapolicy`;
    const chem = (await call("POST", `${P}/manuals`, { name: "Made-up Chemistry" }, A.token)).body.id as number;
    const heme = (await call("POST", `${P}/manuals`, { name: "Made-up Hematology" }, A.token)).body.id as number;
    const editor = await addSeat(A, "editor", "active", '{"mode":"edit_all"}', "Edna Editor");
    const signer = await addSeat(A, "signer", "active", '{"mode":"edit_all"}', "Sig Signer");
    const hemeOnly = await addSeat(A, "hemeonly", "active", JSON.stringify({ mode: "edit_all", dcManuals: [heme] }), "Hank Hemeonly");
    const viewer = await addSeat(A, "viewer", "view_only", '{"mode":"view_all"}', "Vera Viewer");
    const staff1 = await addSeat(A, "staff1", "staff_portal", '{"mode":"view_all"}', "Quinn Zorblatt");
    const staff2 = await addSeat(A, "staff2", "staff_portal", '{"mode":"view_all"}', "Xavi Coworker");
    const supportReg = await call("POST", "/api/auth/register", { email: `chgreq-support-${stamp}@example.com`, password: PW, name: "Vee Support", hipaa_acknowledged: true });
    const support = { userId: Number(supportReg.body.user?.id ?? supportReg.body.id), token: supportReg.body.token as string };
    sqlite.prepare("UPDATE users SET vls_support = 1, email_verification_pending = 0 WHERE id = ?").run(support.userId);

    const wf = await call("POST", `${P}/workflows`, { name: "Made-up change route" }, A.token);
    await call("POST", `${P}/workflows/${wf.body.id}/steps`, { stepName: "Made-up approval", requiredRole: "specific_user", specificUserId: signer.userId }, A.token);
    const approve = async (docId: number) => {
      const sub = await call("POST", `${P}/documents/${docId}/submit`, { workflowId: wf.body.id }, A.token);
      const ok = await call("POST", `${P}/documents/${docId}/approve`, { typedSignature: "Sig Signer", password: PW }, signer.token);
      return { sub: sub.status, ok: ok.status, status: ok.body.status };
    };
    const docA = (await upload(A, "Made-up Specimen Rejection Procedure", "CH 1", chem)).id as number;
    const docH = (await upload(A, "Made-up CBC Procedure", "HE 1", heme)).id as number;
    const draftOnly = (await upload(A, "Made-up Draft Procedure", "CH 2", chem)).id as number;
    check("setup. both documents approved through the real route", (await approve(docA)).status === "approved" && (await approve(docH)).status === "approved");

    // ── 1. Asking ──
    let mark = sent.length;
    const askStaff = await call("POST", `${P}/documents/${docA}/change-requests`, { section: "4.2 Specimen rejection", what: "Add hemolyzed potassium to the rejection list.\nKeep the rest.", why: "The analyzer flags hemolysis now." }, staff1.token);
    check("1a. a Staff login asks on an approved document: 201 with its number", askStaff.status === 201 && askStaff.body.number === 1 && askStaff.body.status === "open", `${askStaff.status} ${askStaff.text}`);
    const staffMail = await mailSince(mark);
    const to = (m: Array<{ to: string }>) => m.map((x) => x.to).sort();
    check("1b. the document's owner and every editor who can edit it are emailed", JSON.stringify(to(staffMail)) === JSON.stringify([A.email, editor.email, signer.email].sort()), JSON.stringify(to(staffMail)));
    check("1c. never the asker, another Staff login, a view-only seat, an editor limited to other manuals or support", !to(staffMail).some((e) => [staff1.email, staff2.email, viewer.email, hemeOnly.email].includes(e)));
    check("1d. the email says who asked, what, why and the section, and links to the list", staffMail.every((m) => /Quinn Zorblatt/.test(m.html) && /hemolyzed potassium/.test(m.html) && /analyzer flags hemolysis/.test(m.html) && /4\.2 Specimen rejection/.test(m.html) && m.html.includes(`/labs/${A.labId}/veritapolicy-app/change-requests`) && /change request 1 on CH 1/.test(m.subject)));
    const row1 = one("SELECT * FROM policy_change_requests WHERE id = ?", askStaff.body.id);
    check("1e. stored with the version read, the asker, via a Staff login, open", row1.lab_id === A.labId && row1.document_id === docA && row1.version_id === one("SELECT approved_version_id AS v FROM policy_documents WHERE id = ?", docA).v && row1.requested_by === staff1.userId && row1.via_staff_login === 1 && row1.status === "open" && row1.what.includes("\n"));

    mark = sent.length;
    const askEditor = await call("POST", `${P}/documents/${docA}/change-requests`, { what: "Name the CLIA section in the scope.", why: "Surveyors ask." }, editor.token);
    const editorMail = await mailSince(mark);
    check("1f. an editor asks too, and isn't emailed about their own request", askEditor.status === 201 && askEditor.body.number === 2 && !to(editorMail).includes(editor.email) && to(editorMail).includes(A.email) && to(editorMail).includes(signer.email), `${askEditor.status} ${JSON.stringify(to(editorMail))}`);
    const askViewer = await call("POST", `${P}/documents/${docH}/change-requests`, { what: "Add the reticulocyte range.", why: "It is missing." }, viewer.token);
    check("1g. a reviewer on a view-only seat asks (the one write its seat lets through here)", askViewer.status === 201, `${askViewer.status} ${askViewer.text}`);
    mark = sent.length;
    const askStaff2 = await call("POST", `${P}/documents/${docH}/change-requests`, { what: "COWORKER-SECRET wording on the smear review.", why: "COWORKER-SECRET reason." }, staff2.token);
    const hemeMail = await mailSince(mark);
    check("1h. a hematology document's request reaches the editor limited to hematology", askStaff2.status === 201 && to(hemeMail).includes(hemeOnly.email), JSON.stringify(to(hemeMail)));

    const before = count("SELECT COUNT(*) AS n FROM policy_change_requests");
    const draftAsk = await call("POST", `${P}/documents/${draftOnly}/change-requests`, { what: "x", why: "y" }, staff1.token);
    check("1i. a draft document is refused: 409 NOT_APPROVED", draftAsk.status === 409 && draftAsk.body.code === "NOT_APPROVED", `${draftAsk.status} ${draftAsk.text}`);
    const phiAsk = await call("POST", `${P}/documents/${docA}/change-requests`, { what: "Patient name: Made Up, MRN 123456 was rejected", why: "example" }, staff1.token);
    check("1j. patient information is refused: 400 PHI_REFUSED", phiAsk.status === 400 && phiAsk.body.code === "PHI_REFUSED", `${phiAsk.status} ${phiAsk.text}`);
    const noWhy = await call("POST", `${P}/documents/${docA}/change-requests`, { what: "Something" }, staff1.token);
    const noWhat = await call("POST", `${P}/documents/${docA}/change-requests`, { why: "Something" }, staff1.token);
    check("1k. what and why are required", noWhy.status === 400 && noWhy.body.code === "WHY_REQUIRED" && noWhat.status === 400 && noWhat.body.code === "WHAT_REQUIRED");
    const supportAsk = await call("POST", `${P}/documents/${docA}/change-requests`, { what: "x", why: "y" }, support.token);
    check("1l. Veritas support can't ask: 403", supportAsk.status === 403, `${supportAsk.status} ${supportAsk.text}`);
    const otherLabUrl = await call("POST", `${P}/documents/${docA}/change-requests`, { what: "x", why: "y" }, B.token);
    const otherLabOwnUrl = await call("POST", `/api/labs/${B.labId}/veritapolicy/documents/${docA}/change-requests`, { what: "x", why: "y" }, B.token);
    check("1m. another lab's owner is refused by our URL (403) and by theirs (404)", otherLabUrl.status === 403 && otherLabOwnUrl.status === 404, `${otherLabUrl.status} ${otherLabOwnUrl.status}`);
    check("1n. none of those refusals stored anything", count("SELECT COUNT(*) AS n FROM policy_change_requests") === before);

    // ── 2. Who sees what ──
    const L = `${P}/change-requests`;
    const staffList = await call("GET", L, undefined, staff1.token);
    check("2a. a Staff login lists only its own request", staffList.status === 200 && staffList.body.requests.length === 1 && staffList.body.requests[0].id === askStaff.body.id && staffList.body.viewer.own_only === true, `${staffList.status} ${staffList.text.slice(0, 200)}`);
    check("2b. ... with none of a coworker's words or name", !/COWORKER-SECRET|Xavi|Coworker|Name the CLIA|Edna|Vera/.test(staffList.text), staffList.text.slice(0, 300));
    const staffDocList = await call("GET", `${L}?document_id=${docH}`, undefined, staff1.token);
    check("2c. on a document another person asked about, a Staff login reads none of it but may ask", staffDocList.status === 200 && staffDocList.body.requests.length === 0 && staffDocList.body.document?.can_ask === true && staffDocList.body.document?.can_work === false && !/COWORKER-SECRET/.test(staffDocList.text));
    const staffDraft = await call("GET", `${L}?document_id=${draftOnly}`, undefined, staff1.token);
    check("2d. a draft document isn't described to a Staff login", staffDraft.status === 200 && staffDraft.body.document === null);
    const viewerList = await call("GET", L, undefined, viewer.token);
    check("2e. a view-only seat lists only its own", viewerList.status === 200 && viewerList.body.requests.length === 1 && viewerList.body.requests[0].id === askViewer.body.id);
    const editorList = await call("GET", L, undefined, editor.token);
    check("2f. an editor lists every request in the lab, with who asked", editorList.status === 200 && editorList.body.requests.length === 4 && editorList.body.requests.some((r: any) => r.requester_name === "Quinn Zorblatt") && editorList.body.requests.every((r: any) => r.can_act));
    const hemeList = await call("GET", L, undefined, hemeOnly.token);
    const hemeIds = (hemeList.body.requests || []).map((r: any) => r.id).sort();
    check("2g. an editor limited to hematology sees hematology's requests only", hemeList.status === 200 && JSON.stringify(hemeIds) === JSON.stringify([askViewer.body.id, askStaff2.body.id].sort()) && !/hemolyzed potassium/.test(hemeList.text), `${hemeList.status} ${JSON.stringify(hemeIds)}`);
    const supportList = await call("GET", L, undefined, support.token);
    check("2h. Veritas support reads every request and can act on none", supportList.status === 200 && supportList.body.requests.length === 4 && supportList.body.requests.every((r: any) => !r.can_act) && supportList.body.viewer.support === true);
    const otherLabList = await call("GET", L, undefined, B.token);
    check("2i. another lab's owner reads nothing here", otherLabList.status === 403 && !/hemolyzed/.test(otherLabList.text));
    const filtered = await call("GET", `${L}?status=open&manual_id=${chem}`, undefined, editor.token);
    check("2j. filters by status and manual", filtered.status === 200 && filtered.body.requests.length === 2 && filtered.body.requests.every((r: any) => r.document.id === docA) && filtered.body.counts.open === 2);

    // ── 3. Deciding ──
    const ACCEPT = (doc: number, id: number) => `${P}/documents/${doc}/change-requests/${id}/accept`;
    const DECLINE = (doc: number, id: number) => `${P}/documents/${doc}/change-requests/${id}/decline`;
    const staffAccept = await call("POST", ACCEPT(docA, askStaff.body.id), {}, staff1.token);
    const viewerAccept = await call("POST", ACCEPT(docA, askStaff.body.id), {}, viewer.token);
    const supportAccept = await call("POST", ACCEPT(docA, askStaff.body.id), {}, support.token);
    const hemeAccept = await call("POST", ACCEPT(docA, askStaff.body.id), {}, hemeOnly.token);
    const otherAccept = await call("POST", `/api/labs/${B.labId}/veritapolicy/documents/${docA}/change-requests/${askStaff.body.id}/accept`, {}, B.token);
    check("3a. a Staff login, a view-only seat and support are refused (403)", staffAccept.status === 403 && viewerAccept.status === 403 && supportAccept.status === 403, `${staffAccept.status} ${viewerAccept.status} ${supportAccept.status}`);
    check("3b. an editor limited to hematology is refused on chemistry: MANUAL_NOT_ALLOWED", hemeAccept.status === 403 && hemeAccept.body.code === "MANUAL_NOT_ALLOWED", `${hemeAccept.status} ${hemeAccept.text}`);
    check("3c. another lab can't reach it by its own URL: 404", otherAccept.status === 404, `${otherAccept.status}`);
    check("3d. the request is still open", one("SELECT status FROM policy_change_requests WHERE id = ?", askStaff.body.id).status === "open");

    const noReason = await call("POST", DECLINE(docH, askViewer.body.id), { reason: "  " }, editor.token);
    const phiReason = await call("POST", DECLINE(docH, askViewer.body.id), { reason: "See MRN 1234567 for the case" }, editor.token);
    check("3e. declining needs a reason (400 REASON_REQUIRED) without patient information (400 PHI_REFUSED)", noReason.status === 400 && noReason.body.code === "REASON_REQUIRED" && phiReason.status === 400 && phiReason.body.code === "PHI_REFUSED");
    mark = sent.length;
    const declined = await call("POST", DECLINE(docH, askViewer.body.id), { reason: "The range is in the reference range table instead." }, hemeOnly.token);
    const declineMail = await mailSince(mark);
    check("3f. the hematology editor declines with a reason", declined.status === 200 && declined.body.status === "declined" && one("SELECT decision_note FROM policy_change_requests WHERE id = ?", askViewer.body.id).decision_note === "The range is in the reference range table instead.");
    check("3g. the asker is emailed the decline and its reason", declineMail.length === 1 && declineMail[0].to === viewer.email && /declined/.test(declineMail[0].subject) && /reference range table instead/.test(declineMail[0].html));
    const again = await call("POST", DECLINE(docH, askViewer.body.id), { reason: "Again" }, editor.token);
    const acceptDeclined = await call("POST", ACCEPT(docH, askViewer.body.id), {}, editor.token);
    check("3h. a decision is made once: 409", again.status === 409 && acceptDeclined.status === 409);
    const viewerSees = await call("GET", L, undefined, viewer.token);
    check("3i. the asker reads the decline and reason, without the coworker who decided", viewerSees.body.requests[0].status === "declined" && /reference range table/.test(viewerSees.body.requests[0].decision_note) && viewerSees.body.requests[0].decided_by_name === null && !/Hank/.test(viewerSees.text));

    mark = sent.length;
    const accepted = await call("POST", ACCEPT(docA, askStaff.body.id), {}, editor.token);
    const acceptMail = await mailSince(mark);
    check("3j. the editor accepts the Staff login's request", accepted.status === 200 && accepted.body.status === "accepted" && one("SELECT status, decided_by FROM policy_change_requests WHERE id = ?", askStaff.body.id).decided_by === editor.userId);
    check("3k. the Staff login is emailed that it was accepted", acceptMail.length === 1 && acceptMail[0].to === staff1.email && /accepted/.test(acceptMail[0].subject));

    // ── 4. A version answers requests ──
    const versionsOf = (doc: number) => count("SELECT COUNT(*) AS n FROM policy_versions WHERE document_id = ?", doc);
    const v0 = versionsOf(docA);
    const badDeclined = await newVersion(A.labId, editor.token, docH, String(askViewer.body.id), "x");
    const badOtherDoc = await newVersion(A.labId, editor.token, docA, String(askStaff2.body.id), "x");
    const badShape = await newVersion(A.labId, editor.token, docA, "one,two", "x");
    check("4a. a declined request, another document's request or an unreadable list is refused, and no version is written", badDeclined.status === 409 && badDeclined.body.code === "BAD_ANSWERS" && badOtherDoc.status === 400 && badShape.status === 400 && versionsOf(docA) === v0 && versionsOf(docH) === 1, `${badDeclined.status} ${badOtherDoc.status} ${badShape.status}`);
    const hemeVersion = await newVersion(A.labId, hemeOnly.token, docA, String(askStaff.body.id), "x");
    check("4b. an editor limited to hematology can't start a chemistry version", hemeVersion.status === 403 && versionsOf(docA) === v0);
    mark = sent.length;
    const summary = "Change request 1 (4.2 Specimen rejection): Add hemolyzed potassium; Change request 2: Name the CLIA section";
    const v2 = await newVersion(A.labId, editor.token, docA, `${askStaff.body.id},${askEditor.body.id}`, summary);
    const answerMail = await mailSince(mark);
    const r1 = one("SELECT * FROM policy_change_requests WHERE id = ?", askStaff.body.id), r2 = one("SELECT * FROM policy_change_requests WHERE id = ?", askEditor.body.id);
    check("4c. the new version is a draft that records the requests it answers", v2.status === 201 && r1.answered_by_version_id === v2.body.version_id && r2.answered_by_version_id === v2.body.version_id && one("SELECT status FROM policy_documents WHERE id = ?", docA).status === "draft", `${v2.status} ${JSON.stringify(v2.body)}`);
    check("4d. its change summary is the one prefilled from them", one("SELECT change_summary FROM policy_versions WHERE id = ?", v2.body.version_id).change_summary === summary);
    check("4e. the open request it answers is accepted by it; the editor who asked isn't emailed about their own", r2.status === "accepted" && r2.decided_by === editor.userId && answerMail.length === 0);
    const editorView = await call("GET", `${L}?document_id=${docA}`, undefined, editor.token);
    check("4f. the list says which version answers them and that it is a draft", editorView.body.requests.filter((r: any) => r.answer?.version_label === v2.body.version_label && r.answer?.state === "draft").length === 2 && editorView.body.document.can_work === true);
    const staffWhileDraft = await call("GET", `${L}?document_id=${docA}`, undefined, staff1.token);
    check("4g. while the revision is a draft a Staff login still reads the approved version and can still ask", staffWhileDraft.body.document?.can_ask === true && staffWhileDraft.body.document?.approved_version === "1.0");

    mark = sent.length;
    const done = await approve(docA);
    const doneMail = await mailSince(mark);
    const d1 = one("SELECT status, done_at FROM policy_change_requests WHERE id = ?", askStaff.body.id), d2 = one("SELECT status FROM policy_change_requests WHERE id = ?", askEditor.body.id);
    check("4h. approving that version makes the requests it answers Done", done.status === "approved" && d1.status === "done" && !!d1.done_at && d2.status === "done", `${JSON.stringify(done)} ${d1.status} ${d2.status}`);
    check("4i. each asker (the Staff login and the editor) is emailed that it is done, naming the version", [staff1.email, editor.email].every((e) => doneMail.some((m) => m.to === e && /is done/.test(m.subject) && m.html.includes(`Version ${v2.body.version_label}`))) && doneMail.length === 2, JSON.stringify(doneMail.map((m) => [m.to, m.subject])));
    const staffDone = await call("GET", L, undefined, staff1.token);
    check("4j. the Staff login reads Done and the version that closed it", staffDone.body.requests[0].status === "done" && staffDone.body.requests[0].answer?.state === "approved" && staffDone.body.requests[0].answer?.version_label === v2.body.version_label);
    const doneAgain = await call("POST", DECLINE(docA, askStaff.body.id), { reason: "Too late" }, editor.token);
    check("4k. a done request can't be declined", doneAgain.status === 409);
    // A version with no answers leaves every request alone, as before.
    const plain = await newVersion(A.labId, A.token, docH, null, "Made-up plain revision");
    check("4l. a version upload with no answers works as before and links nothing", plain.status === 201 && count("SELECT COUNT(*) AS n FROM policy_change_requests WHERE answered_by_version_id = ?", plain.body.version_id) === 0 && one("SELECT status FROM policy_change_requests WHERE id = ?", askStaff2.body.id).status === "open");

    // ── 5. The document's audit trail ──
    const trail = await call("GET", `${P}/documents/${docA}/audit-trail`, undefined, editor.token);
    const actions = (trail.body.events || []).filter((e: any) => e.kind === "audit_log").map((e: any) => e.action);
    check("5a. the audit trail shows the request, the decision, the version that answers it and its close", ["change_request_submitted", "change_request_accepted", "change_request_answered", "change_request_done", "change_request_emailed"].every((a) => actions.includes(a)), actions.join(","));
    const det = (action: string, id: number) => JSON.parse(one("SELECT details FROM policy_audit_log WHERE action = ? AND json_extract(details, '$.request_id') = ? ORDER BY id LIMIT 1", action, id)?.details || "{}");
    const decl = det("change_request_declined", askViewer.body.id);
    const ans = det("change_request_answered", askEditor.body.id);
    const fin = det("change_request_done", askStaff.body.id);
    check("5b. each holds who (the row), before and after", decl.before?.status === "open" && decl.after?.status === "declined" && decl.after?.reason && ans.before?.status === "open" && ans.after?.answered_by_version_id === v2.body.version_id && fin.before?.status === "accepted" && fin.after?.status === "done" && fin.version_label === v2.body.version_label);
    const staffTrail = await call("GET", `${P}/documents/${docA}/audit-trail`, undefined, staff1.token);
    check("5c. a Staff login still can't read the audit trail", staffTrail.status === 403);

    // ── 6. The rate limit ──
    const fill = sqlite.prepare("INSERT INTO policy_change_requests (lab_id, document_id, number, what, why, requested_by, requester_name, status) VALUES (?, ?, ?, 'Made-up filler', 'Made-up', ?, 'Xavi Coworker', 'open')");
    const have = count("SELECT COUNT(*) AS n FROM policy_change_requests WHERE requested_by = ?", staff2.userId);
    for (let i = have; i < 10; i++) fill.run(A.labId, docH, 100 + i, staff2.userId);
    const eleventh = await call("POST", `${P}/documents/${docH}/change-requests`, { what: "One more", why: "Made-up" }, staff2.token);
    check("6a. the 11th request in 24 hours is refused: 429 RATE_LIMITED", eleventh.status === 429 && eleventh.body.code === "RATE_LIMITED", `${eleventh.status} ${eleventh.text}`);
    sqlite.prepare("UPDATE policy_change_requests SET created_at = datetime('now', '-2 days') WHERE requested_by = ?").run(staff2.userId);
    const later = await call("POST", `${P}/documents/${docH}/change-requests`, { what: "One more", why: "Made-up" }, staff2.token);
    check("6b. a day later they can ask again", later.status === 201);

    // ── 7. Deleting a document removes its requests ──
    const throwaway = (await upload(A, "Made-up Throwaway", "CH 9", chem)).id as number;
    await approve(throwaway);
    await call("POST", `${P}/documents/${throwaway}/change-requests`, { what: "Made-up", why: "Made-up" }, staff1.token);
    const del = await call("DELETE", `${P}/documents/${throwaway}`, undefined, A.token);
    check("7. deleting the document removes its requests", del.status === 200 && count("SELECT COUNT(*) AS n FROM policy_change_requests WHERE document_id = ?", throwaway) === 0, `${del.status}`);
  } finally {
    await changeRequestMailIdle();
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
