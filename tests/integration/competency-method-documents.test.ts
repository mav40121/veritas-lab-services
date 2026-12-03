// tests/integration/competency-method-documents.test.ts
//
// B22 (owner decision 2026-12-02, option 1): SOP read-and-sign linked to competency (server/competencyMethodDocuments.ts,
// server/competencyReadSign.ts, shared/competencyMethodDocuments.ts). Boots the REAL routes on a scratch DB with made-up people and
// documents and proves:
//   1. the old gap: a method's competency and VeritaDC read-and-sign knew nothing of each other
//   2. link: a VeritaComp editor links the lab's approved documents to a method (a group's link goes on each analyzer), with the
//      audit row; a draft, a no-read-and-sign type, a repeat, another lab's document or analyzer are refused
//   3. assign: the method's people owe the documents through VeritaDC's own read-and-sign rule, so its assignment list, tracker,
//      notice and the Staff login's My sign-offs show them, and someone assigned to the method later owes them at once; VeritaDC
//      can't take that rule off on its own
//   4. show: the person's record lists each linked document as signed at the current version (signed through My sign-offs, which
//      works unchanged), signed an older version, or not signed; a Staff login reads its own record only
//   5. sign-off: with a linked document not signed at its current version the sign-off asks for the evaluator's acknowledgement
//      (before the password is checked) and keeps it with the sign-off and its audit row; it doesn't block; with nothing unsigned
//      nothing is asked
//   6. unlink: the rule goes with the last link, every signature stays, and the audit row is written
//   7. refused for linking: a view-only seat, a Staff login, Veritas support, and the wrong lab (404)
//   8. the new table is in the lab's export and the customer purge
// Run: npm run test:competency-method-documents (on Windows: env DB_PATH=... POLICY_STORAGE_ROOT=... JWT_SECRET=... ADMIN_SECRET=... npx tsx <this file>)
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { issueSession } = await import("../../server/sessionAuth");
  const { EXPORT_TABLES } = await import("../../server/exportAllTables");
  const { purgeRule } = await import("../../server/customerPurge");
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const stamp = Date.now();
  const now = new Date().toISOString();
  const PW = ["Made", "up", "Pass", "22!"].join("-");
  const day = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
  const call = async (method: string, path: string, body: unknown, token: string) => {
    const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
    let j: any = {}; try { j = await r.json(); } catch { /* not JSON */ }
    return { s: r.status, j };
  };
  const register = async (tag: string, name = `B22 ${tag}`) => {
    const email = `b22-${tag.toLowerCase()}-${stamp}@example.com`;
    const reg = await (await fetch(base + "/api/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: PW, name, hipaa_acknowledged: true }) })).json();
    return { email, name, token: reg.token as string, id: Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email) as any)?.id) };
  };
  const provision = async (email: string, labName: string) => Number((await (await fetch(base + "/api/admin/provision-demo-lab", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, ownerEmail: email, labName, plan: "hospital" }) })).json()).labId);

  try {
    const OWNER = await register("Owner"), OWNER2 = await register("Owner2"), MORGAN = await register("Morgan", "Morgan Chen"), VIEWER = await register("Viewer"), SUPPORT = await register("Support");
    const SAMU = await register("Sam", "Sam Rivera"), PATU = await register("Pat", "Pat Lowe");
    const labId = await provision(OWNER.email, "Example Procedures Lab");
    const lab2 = await provision(OWNER2.email, "Example Other Lab");
    const L = `/api/labs/${labId}`, L2 = `/api/labs/${lab2}`, P = `${L}/veritapolicy`, P2 = `${L2}/veritapolicy`;
    await call("POST", `${L}/staff/lab`, { labName: "Example Procedures Lab", cliaNumber: "11D7654322", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, OWNER.token);
    await call("POST", `${L2}/staff/lab`, { labName: "Example Other Lab", cliaNumber: "11D7654323", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, OWNER2.token);
    const mapId = (await call("POST", `${L}/veritamap/maps`, { name: "Core" }, OWNER.token)).j.id;
    const map2 = (await call("POST", `${L2}/veritamap/maps`, { name: "Core" }, OWNER2.token)).j.id;
    const t = (analyte: string) => ({ analyte, specialty: "Chemistry", complexity: "MODERATE", active: 1 });
    const names = ["CH-700 Made-up", "CH-701 Made-up", "CH-710 Made-up", "CH-711 Made-up"];
    await fetch(`${base}/api/admin/veritamap/seed-map?secret=${ADMIN}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mapId, defaultActive: 1, instruments: names.map((name, i) => ({ name, category: "Chemistry", tests: [t(`Made-up B${i}`)] })) }) });
    await fetch(`${base}/api/admin/veritamap/seed-map?secret=${ADMIN}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mapId: map2, defaultActive: 1, instruments: [{ name: "CH-900 Other", category: "Chemistry", tests: [t("Made-up Z")] }] }) });
    const instOf = (name: string) => Number((sqlite.prepare("SELECT i.id FROM veritamap_instruments i JOIN veritamap_maps m ON m.id = i.map_id WHERE i.instrument_name = ? AND m.lab_id IN (?, ?)").get(name, labId, lab2) as any)?.id);
    const [CHEM, CHEM2, G1, G2] = names.map(instOf);
    const OTHER = instOf("CH-900 Other");
    const grouped = await call("POST", `${L}/competency/method-groups`, { name: "CH-71x Made-up pair", instrumentIds: [G1, G2] }, OWNER.token);

    const person = async (labPath: string, token: string, last: string, first: string, roles: any[] = []) =>
      Number((await call("POST", `${labPath}/staff/employees`, { lastName: last, firstName: first, highestComplexity: "H", performsTesting: true, hireDate: "2019-03-01", roles }, token)).j.id);
    const sam = await person(L, OWNER.token, "Rivera", "Sam");
    const pat = await person(L, OWNER.token, "Lowe", "Pat");
    const casey = await person(L, OWNER.token, "Tate", "Casey", [{ role: "TC", specialtyNumber: 7 }]);
    const morgan = await person(L, OWNER.token, "Chen", "Morgan", [{ role: "TS", specialtyNumber: 7 }]);
    const viewerRow = await person(L, OWNER.token, "Reviewer", "Vera");
    const zed = await person(L2, OWNER2.token, "Lab", "Zed");
    const assign = (emp: number, list: number[]) => list.forEach((i) => sqlite.prepare("INSERT INTO staff_employee_instruments (employee_id, instrument_id, created_at) VALUES (?, ?, ?)").run(emp, i, now));
    assign(sam, [CHEM, CHEM2, G2]);
    assign(zed, [OTHER]);
    const member = (lab: number, userId: number) => sqlite.prepare(
      `INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', '{}', 'active', 0, ?, ?, ?)`
    ).run(lab, userId, now, now, now);
    const seat = (u: { id: number; email: string }, type: string, perms: string, rosterId: number | null) => sqlite.prepare(
      `INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`
    ).run(OWNER.id, u.email, u.id, now, now, perms, `b22-${u.id}-${type}-${stamp}`, labId, type, rosterId);
    // Staff logins (read and sign) for Sam and Pat, issued fresh after the seat, as My sign-offs reads them.
    const staffLogin = (u: { id: number; email: string }, rosterId: number) => {
      member(labId, u.id); seat(u, "staff_portal", '{"mode":"view_all"}', rosterId);
      sqlite.prepare("UPDATE users SET lab_id = ? WHERE id = ?").run(labId, u.id);
      sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(u.id);
      return issueSession(sqlite, u.id, { headers: { "user-agent": "b22-test" }, ip: "127.0.0.1" }).token as string;
    };
    const SAM = { ...SAMU, token: staffLogin(SAMU, sam) };
    const PAT = { ...PATU, token: staffLogin(PATU, pat) };
    member(labId, MORGAN.id); seat(MORGAN, "active", '{"mode":"edit_all"}', null);
    sqlite.prepare("UPDATE staff_employees SET login_user_id = ? WHERE id = ?").run(MORGAN.id, morgan);
    member(labId, VIEWER.id); seat(VIEWER, "view_only", '{"mode":"view_all"}', viewerRow);
    await (await fetch(base + "/api/admin/vls-support/user", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, email: SUPPORT.email, enabled: true }) })).json();

    // Made-up VeritaDC documents.
    const upload = async (path: string, token: string, title: string, extra: Record<string, string> = {}) => {
      const fd = new FormData();
      fd.append("file", new Blob([Buffer.from(`Made-up procedure text ${title} ${Math.random()}\n`)], { type: "text/plain" }), "made-up.txt");
      if (title) fd.append("title", title);
      for (const [k, v] of Object.entries(extra)) fd.append(k, v);
      const r = await fetch(base + path, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: fd });
      return (await r.json().catch(() => ({}))) as any;
    };
    const approve = (id: number) => sqlite.prepare("UPDATE policy_documents SET status = 'approved' WHERE id = ?").run(id);
    const mkDoc = async (title: string, path = `${P}/documents`, token = OWNER.token) => { const d = await upload(path, token, title); approve(Number(d.id)); return Number(d.id); };
    const DOC_A = await mkDoc("Made-up Glucose Procedure");
    const DOC_B = await mkDoc("Made-up Pair Procedure");
    const DOC_C = await mkDoc("Made-up Calibration Procedure");
    const DRAFT = Number((await upload(`${P}/documents`, OWNER.token, "Made-up Draft Procedure")).id);
    const FORM = await mkDoc("Made-up Log Form");
    sqlite.prepare("UPDATE policy_documents SET doc_type = 'form' WHERE id = ?").run(FORM);
    sqlite.prepare("INSERT INTO policy_doc_type_settings (lab_id, doc_type, requires_read_and_sign) VALUES (?, 'form', 0)").run(labId);
    const FOREIGN = await mkDoc("Made-up Other Lab Procedure", `${P2}/documents`, OWNER2.token);
    const versionOf = (id: number) => Number((sqlite.prepare("SELECT current_version_id AS v FROM policy_documents WHERE id = ?").get(id) as any).v);
    check("0. fixture: two labs, a method group, people, logins and made-up documents", labId > 0 && lab2 > 0 && grouped.s === 200 && [CHEM, CHEM2, G1, G2, OTHER].every((x) => x > 0)
      && [sam, pat, casey, morgan, zed].every((x) => x > 0) && [DOC_A, DOC_B, DOC_C, DRAFT, FORM, FOREIGN].every((x) => x > 0), JSON.stringify(grouped.j));

    const view = async (emp: number, token = OWNER.token) => (await call("GET", `${L}/competency/employee/${emp}`, undefined, token)).j;
    const tsOf = (v: any, id: number) => (v?.testSystems || []).find((x: any) => x.instrumentId === id) || {};
    const docsOf = (ts: any) => (ts.linkedDocuments || []) as any[];
    const myList = async (who: { token: string }, emp: number) => ((await call("GET", `/api/staff-portal-session/policies?employee_id=${emp}`, undefined, who.token)).j.policies || []) as any[];
    const owesDoc = async (who: { token: string }, emp: number, doc: number) => (await myList(who, emp)).some((p: any) => p.document_id === doc && p.assigned !== false);
    const methodDocs = (inst: number, token = OWNER.token, path = L) => call("GET", `${path}/competency/methods/${inst}/documents`, undefined, token);
    const link = (inst: number, documentId: number, token = OWNER.token, path = L) => call("POST", `${path}/competency/methods/${inst}/documents`, { documentId }, token);
    const unlink = (inst: number, documentId: number, token = OWNER.token, path = L) => call("DELETE", `${path}/competency/methods/${inst}/documents/${documentId}`, undefined, token);
    const links = (doc: number) => sqlite.prepare("SELECT * FROM competency_method_documents WHERE lab_id = ? AND document_id = ? ORDER BY id").all(labId, doc) as any[];
    const rule = (doc: number) => sqlite.prepare("SELECT * FROM policy_read_sign_assignments WHERE lab_id = ? AND document_id = ? AND target_type = 'competency' ORDER BY id DESC LIMIT 1").get(labId, doc) as any;
    const audits = (type: string) => sqlite.prepare("SELECT * FROM audit_log WHERE entity_type = ? ORDER BY id").all(type) as any[];
    const dcAudits = (doc: number, action: string) => sqlite.prepare("SELECT * FROM policy_audit_log WHERE lab_id = ? AND document_id = ? AND action = ? ORDER BY id").all(labId, doc, action) as any[];

    // ── 1. The old gap ─────────────────────────────────────────────────────────
    const v0 = await view(sam);
    check("1a. before: a method's competency lists no documents", docsOf(tsOf(v0, CHEM)).length === 0 && Array.isArray(tsOf(v0, CHEM).linkedDocuments), JSON.stringify(tsOf(v0, CHEM).linkedDocuments));
    check("1b. before: Sam, who holds the method's competency, owes none of the procedures, since nobody assigned them", !(await owesDoc(SAM, sam, DOC_A)) && !(await owesDoc(SAM, sam, DOC_C)));

    // ── 2. Link ────────────────────────────────────────────────────────────────
    const choices = await call("GET", `${L}/competency/methods/${CHEM}/document-choices`, undefined, OWNER.token);
    const offered = new Set((choices.j.documents || []).map((d: any) => d.documentId));
    check("2a. the editor picks from the lab's approved documents that go to staff: no draft, no form type, nothing from another lab", choices.s === 200 && offered.has(DOC_A) && offered.has(DOC_C) && !offered.has(DRAFT) && !offered.has(FORM) && !offered.has(FOREIGN), JSON.stringify(choices.j).slice(0, 300));
    const auditsBefore = audits("competency_method_document").length;
    const la = await link(CHEM, DOC_A);
    check("2b. the owner links a document to the method", la.s === 201 && la.j.documents?.some((d: any) => d.documentId === DOC_A && d.versionLabel === "1.0") && la.j.people === 1 && la.j.canEdit === true, JSON.stringify(la.j));
    const a1 = audits("competency_method_document").slice(auditsBefore);
    check("2c. the link writes VeritaComp's audit row: who, when, before and after", a1.length === 1 && a1[0].action === "create" && a1[0].user_id === OWNER.id && !!a1[0].created_at
      && JSON.parse(a1[0].before_json).document_ids.length === 0 && JSON.parse(a1[0].after_json).document_ids.includes(DOC_A), JSON.stringify(a1));
    const lc = await link(CHEM, DOC_C, MORGAN.token);
    check("2d. a VeritaComp editor (an editor seat) links too", lc.s === 201 && links(DOC_C).length === 1 && links(DOC_C)[0].linked_by_user_id === MORGAN.id, JSON.stringify(lc.j));
    const lb = await link(G2, DOC_B);
    const bRows = links(DOC_B);
    check("2e. linking through a group puts the link on each analyzer in it, and the method page reads the group", lb.s === 201 && bRows.length === 2 && new Set(bRows.map((r) => r.instrument_id)).size === 2 && [G1, G2].every((g) => bRows.some((r) => r.instrument_id === g)) && lb.j.method?.name === "CH-71x Made-up pair", JSON.stringify(lb.j.method));
    const again = await link(CHEM, DOC_A);
    check("2f. the same link twice is refused", again.s === 409 && again.j.code === "ALREADY_LINKED" && links(DOC_A).length === 1, JSON.stringify(again.j));
    const draft = await link(CHEM, DRAFT);
    check("2g. a draft can't be linked", draft.s === 409 && draft.j.code === "NOT_APPROVED" && links(DRAFT).length === 0, JSON.stringify(draft.j));
    const form = await link(CHEM, FORM);
    check("2h. a document type the lab doesn't send for read-and-sign can't be linked", form.s === 409 && form.j.code === "TYPE_NO_READ_AND_SIGN" && links(FORM).length === 0, JSON.stringify(form.j));
    const read = await methodDocs(CHEM);
    check("2i. the method lists its documents with the version in force", read.s === 200 && read.j.documents?.map((d: any) => d.documentId).join(",") === `${DOC_A},${DOC_C}` && read.j.documents.every((d: any) => d.available === true), JSON.stringify(read.j));

    // ── 3. Assign through VeritaDC's read-and-sign ─────────────────────────────
    const rA = rule(DOC_A);
    check("3a. the link makes one read-and-sign rule for the document, VeritaDC's own table, with its trail row", !!rA && rA.scope_type === "document" && rA.origin === "competency" && rA.removed_at == null && dcAudits(DOC_A, "read_sign_assigned").length === 1, JSON.stringify(rA));
    const dcView = await call("GET", `${P}/read-sign?scope=document&id=${DOC_A}`, undefined, OWNER.token);
    const dcRow = (dcView.j.rows || []).find((r: any) => r.target_type === "competency");
    check("3b. VeritaDC's assignment list for the document shows who it goes to", dcView.s === 200 && dcRow?.label === "Competency on CH-700 Made-up" && dcRow?.people === 1 && dcRow?.origin === "competency", JSON.stringify(dcView.j.rows));
    const tracker = await call("GET", `${P}/read-sign/tracker?scope=document&id=${DOC_A}`, undefined, OWNER.token);
    const samRow = (tracker.j.people || []).find((p: any) => p.employee_id === sam);
    check("3c. the tracker shows Sam owing it, and Pat (no method) not at all", tracker.s === 200 && samRow?.owes === 1 && !(tracker.j.people || []).some((p: any) => p.employee_id === pat) && tracker.j.unassigned_documents === 0, JSON.stringify(tracker.j).slice(0, 400));
    check("3d. Sam's My sign-offs (a Staff login) lists the linked documents, the group's too; Pat's doesn't", (await owesDoc(SAM, sam, DOC_A)) && (await owesDoc(SAM, sam, DOC_B)) && (await owesDoc(SAM, sam, DOC_C)) && !(await owesDoc(PAT, pat, DOC_A)));
    const notice = await call("GET", `${P}/read-sign/notice?scope=document&id=${DOC_A}`, undefined, OWNER.token);
    check("3e. the notice VeritaDC sends on purpose counts Sam as someone who owes it and can sign in", notice.s === 200 && notice.j.recipients === 1, JSON.stringify(notice.j));
    const dcTakeOff = await call("DELETE", `${P}/read-sign/${rA.id}`, undefined, OWNER.token);
    check("3f. VeritaDC can't take the rule off by itself; it says to unlink in VeritaComp", dcTakeOff.s === 409 && dcTakeOff.j.code === "FROM_COMPETENCY" && rule(DOC_A).removed_at == null, JSON.stringify(dcTakeOff.j));
    assign(pat, [CHEM]);
    check("3g. someone assigned to the method later owes its documents at once", await owesDoc(PAT, pat, DOC_A));
    sqlite.prepare("DELETE FROM staff_employee_instruments WHERE employee_id = ? AND instrument_id = ?").run(pat, CHEM);
    check("3h. and taken off the method, stops owing them", !(await owesDoc(PAT, pat, DOC_A)));

    // ── 4. The three states on the record ──────────────────────────────────────
    // Sam signs Made-up Glucose Procedure through My sign-offs, unchanged: open it, then sign with name and password.
    await call("GET", `/api/staff-portal-session/policies/${DOC_A}/render`, undefined, SAM.token);
    const signedA = await call("POST", `/api/staff-portal-session/policies/${DOC_A}/sign`, { employee_id: sam, version_id: versionOf(DOC_A), typed_signature: SAM.name, password: PW }, SAM.token);
    // Sam signed version 1.0 of the calibration procedure; version 2.0 is approved since.
    await call("GET", `/api/staff-portal-session/policies/${DOC_C}/render`, undefined, SAM.token);
    const cV1 = versionOf(DOC_C);
    const signedC = await call("POST", `/api/staff-portal-session/policies/${DOC_C}/sign`, { employee_id: sam, version_id: cV1, typed_signature: SAM.name, password: PW }, SAM.token);
    const v2 = await upload(`${P}/documents/${DOC_C}/versions`, OWNER.token, "", { is_major_revision: "true" });
    approve(DOC_C);
    check("4a. Sam signed two linked documents through My sign-offs, as before; one has a new major version since", signedA.s === 200 && signedC.s === 200 && versionOf(DOC_C) !== cV1, `${signedA.s} ${JSON.stringify(signedA.j).slice(0, 200)} ${signedC.s} ${JSON.stringify(v2).slice(0, 200)}`);
    let v = await view(sam);
    const chemDocs = docsOf(tsOf(v, CHEM));
    const dA = chemDocs.find((d) => d.documentId === DOC_A), dC = chemDocs.find((d) => d.documentId === DOC_C);
    const dB = docsOf(tsOf(v, G1)).find((d) => d.documentId === DOC_B);
    check("4b. signed at the current version: Signed version 1.0, with the date", dA?.state === "signed" && dA?.signedVersionLabel === "1.0" && !!dA?.signedAt && dA?.currentVersionLabel === "1.0", JSON.stringify(dA));
    check("4c. signed an older version: 1.0 signed, 2.0 current", dC?.state === "older_version" && dC?.signedVersionLabel === "1.0" && dC?.currentVersionLabel === "2.0", JSON.stringify(dC));
    check("4d. not signed: the group's procedure, on the group's method (Sam runs one analyzer of the pair)", dB?.state === "not_signed" && dB?.signedAt == null, JSON.stringify(docsOf(tsOf(v, G1))));
    check("4e. a method with nothing linked lists nothing", docsOf(tsOf(v, CHEM2)).length === 0);
    const ownView = await view(sam, SAM.token);
    check("4f. Sam's Staff login reads the same states on its own record", docsOf(tsOf(ownView, CHEM)).map((d) => d.state).join(",") === "signed,older_version", JSON.stringify(docsOf(tsOf(ownView, CHEM))));
    const otherView = await call("GET", `${L}/competency/employee/${pat}`, undefined, SAM.token);
    check("4g. and no one else's", otherView.s === 403 && otherView.j.code === "STAFF_OWN_ONLY", `${otherView.s}`);
    const { linkedDocumentStateText } = await import("../../shared/competencyMethodDocuments");
    const fmt = (s: string) => s.slice(0, 10);
    check("4h. the words: Signed version 1.0 on <date>, Signed an older version, Not signed",
      linkedDocumentStateText(dA, fmt).startsWith("Signed version 1.0 on 20") && linkedDocumentStateText(dC, fmt).startsWith("Signed an older version") && linkedDocumentStateText(dB, fmt) === "Not signed",
      [linkedDocumentStateText(dA, fmt), linkedDocumentStateText(dC, fmt), linkedDocumentStateText(dB, fmt)].join(" | "));

    // ── 5. The warning at sign-off ─────────────────────────────────────────────
    const entries = [
      { num: 1, specimenId: "QA-2201", observerInitials: "CT", dateObserved: day, passed: true },
      { num: 2, evidence: "Result review", date: day, passed: true },
      { num: 3, qcDate: day, passed: true },
      { num: 4, dateObserved: day, observerInitials: "CT", passed: true },
      { num: 5, samples: [{ sampleType: "PT", sampleId: "PT-22", acceptable: true }], passed: true },
      { num: 6, quizId: "Q-22", score: 100, dateTaken: day, passed: true },
    ];
    // Entries made before the observer's own signature went live wait for nobody (as competency-signatures.test.ts 2c), so only this warning is in play.
    const ready = async (inst: number) => {
      await call("PUT", `${L}/competency/employee/${sam}/test-system/${inst}`, { elements: entries }, OWNER.token);
      sqlite.prepare("UPDATE competency_assessment_items SET observer_sign_required = NULL WHERE instrument_id = ?").run(inst);
    };
    const signoffs = (inst: number) => sqlite.prepare("SELECT * FROM competency_method_signoffs WHERE staff_employee_id = ? AND instrument_id = ? ORDER BY id").all(sam, inst) as any[];
    const failedCount = () => Number((sqlite.prepare("SELECT COALESCE(failed_login_count, 0) AS n FROM users WHERE id = ?").get(MORGAN.id) as any).n);
    await ready(CHEM);
    const fails = failedCount();
    const warned = await call("POST", `${L}/competency/employee/${sam}/test-system/${CHEM}/sign`, { typedName: "Morgan Chen", password: "not-the-password", determination: "pass" }, MORGAN.token);
    check("5a. a sign-off with a linked document not signed at its current version asks for the acknowledgement, naming it, before any password is checked",
      warned.s === 409 && warned.j.code === "SOP_NOT_SIGNED" && warned.j.documents?.length === 1 && warned.j.documents[0].documentId === DOC_C && /Sam hasn't signed the current version/.test(warned.j.error || "")
      && signoffs(CHEM).length === 0 && failedCount() === fails, JSON.stringify(warned.j));
    const signAudits = audits("employee_competency").length;
    const acked = await call("POST", `${L}/competency/employee/${sam}/test-system/${CHEM}/sign`, { typedName: "Morgan Chen", password: PW, determination: "pass", acknowledgeUnsignedDocuments: true }, MORGAN.token);
    const row = signoffs(CHEM)[0];
    const kept = row?.sop_unsigned_json ? JSON.parse(row.sop_unsigned_json) : [];
    check("5b. it doesn't block: acknowledged, Morgan signs the Pass", acked.s === 200 && row?.determination === "pass" && row?.signer_staff_employee_id === morgan, JSON.stringify(acked.j));
    check("5c. the acknowledgement is kept with the sign-off: the document, its state, who and when", kept.length === 1 && kept[0].documentId === DOC_C && kept[0].state === "older_version" && kept[0].currentVersionLabel === "2.0"
      && row.sop_ack_by_user_id === MORGAN.id && !!row.sop_ack_at, JSON.stringify(row));
    const signAudit = audits("employee_competency").slice(signAudits).pop();
    check("5d. and on the sign-off's audit row", !!signAudit && JSON.parse(signAudit.after_json).sop_unsigned_acknowledged?.[0]?.documentId === DOC_C, signAudit?.after_json);
    v = await view(sam);
    const last = tsOf(v, CHEM).lastSignoff;
    check("5e. the record shows it with the sign-off", last?.sopAcknowledged?.documents?.length === 1 && last.sopAcknowledged.byName === "Morgan Chen" && !!last.sopAcknowledged.at, JSON.stringify(last?.sopAcknowledged));
    await link(CHEM2, DOC_A);
    await ready(CHEM2);
    const plain = await call("POST", `${L}/competency/employee/${sam}/test-system/${CHEM2}/sign`, { typedName: "Morgan Chen", password: PW, determination: "pass" }, MORGAN.token);
    check("5f. every linked document signed at its current version: nothing is asked and nothing is kept", plain.s === 200 && signoffs(CHEM2)[0]?.sop_unsigned_json == null && signoffs(CHEM2)[0]?.sop_ack_by_user_id == null, JSON.stringify(plain.j));
    await ready(G2);
    const groupSign = await call("POST", `${L}/competency/employee/${sam}/test-system/${G2}/sign`, { typedName: "Morgan Chen", password: PW, determination: "remediation", remediationPlan: "Read the pair procedure and observe again", acknowledgeUnsignedDocuments: true }, MORGAN.token);
    const gRows = sqlite.prepare("SELECT * FROM competency_method_signoffs WHERE staff_employee_id = ? AND instrument_id IN (?, ?)").all(sam, G1, G2) as any[];
    check("5g. a group's sign-off keeps it on each analyzer's row", groupSign.s === 200 && gRows.length === 2 && gRows.every((r) => JSON.parse(r.sop_unsigned_json || "[]")[0]?.documentId === DOC_B), JSON.stringify(groupSign.j));

    // ── 6. Unlink ──────────────────────────────────────────────────────────────
    const sigCount = () => Number((sqlite.prepare("SELECT COUNT(*) AS n FROM staff_portal_policy_signatures WHERE staff_employee_id = ?").get(sam) as any).n);
    const sigsBefore = sigCount();
    const delAudits = audits("competency_method_document").length;
    const u1 = await unlink(CHEM, DOC_A);
    check("6a. unlinking from one method keeps the rule while another method still links the document", u1.s === 200 && !u1.j.documents.some((d: any) => d.documentId === DOC_A) && rule(DOC_A)?.removed_at == null && (await owesDoc(SAM, sam, DOC_A)), JSON.stringify(u1.j));
    const u2 = await unlink(CHEM2, DOC_A);
    check("6b. unlinking the last takes the rule off, with VeritaDC's trail row", u2.s === 200 && rule(DOC_A)?.removed_at != null && dcAudits(DOC_A, "read_sign_unassigned").length === 1, JSON.stringify(rule(DOC_A)));
    check("6c. every signature already made stays", sigCount() === sigsBefore && sigsBefore >= 2);
    check("6d. nobody owes it through competency any more", !(await owesDoc(SAM, sam, DOC_A)));
    const uA = audits("competency_method_document").slice(delAudits);
    check("6e. each unlink writes VeritaComp's audit row with before and after", uA.length === 2 && uA.every((a) => a.action === "delete" && JSON.parse(a.before_json).document_ids.includes(DOC_A) && !JSON.parse(a.after_json).document_ids.includes(DOC_A)), JSON.stringify(uA.map((a) => a.entity_label)));
    const notLinked = await unlink(CHEM, DOC_A);
    check("6f. unlinking what isn't linked is 404", notLinked.s === 404);
    check("6g. a link's row is kept with when it was taken off", links(DOC_A).every((r) => r.removed_at != null && r.removed_by_user_id === OWNER.id) && links(DOC_A).length === 2);

    // ── 7. Refused for linking ─────────────────────────────────────────────────
    const before7 = sqlite.prepare("SELECT COUNT(*) AS n FROM competency_method_documents").get().n;
    const viewer = await link(CHEM, DOC_A, VIEWER.token);
    const viewerDel = await unlink(CHEM, DOC_C, VIEWER.token);
    check("7a. a view-only seat can't link or unlink", viewer.s === 403 && viewerDel.s === 403, `${viewer.s} ${viewerDel.s} ${JSON.stringify(viewer.j)}`);
    const staff = await link(CHEM, DOC_A, SAM.token);
    const staffDel = await unlink(CHEM, DOC_C, SAM.token);
    const staffRead = await methodDocs(CHEM, SAM.token);
    const staffChoices = await call("GET", `${L}/competency/methods/${CHEM}/document-choices`, undefined, SAM.token);
    check("7b. a Staff login can't link, unlink, or read the method's list or the choices", staff.s === 403 && staffDel.s === 403 && staffRead.s === 403 && staffChoices.s === 403, `${staff.s} ${staffDel.s} ${staffRead.s} ${staffChoices.s}`);
    const sup = await link(CHEM, DOC_A, SUPPORT.token);
    const supDel = await unlink(CHEM, DOC_C, SUPPORT.token);
    check("7c. Veritas support can't link or unlink", sup.s === 403 && supDel.s === 403 && /veritas/i.test(String(sup.j.error || "")), `${sup.s} ${supDel.s} ${JSON.stringify(sup.j)}`);
    const otherInst = await link(OTHER, DOC_A);
    const otherInstRead = await methodDocs(OTHER);
    const otherDoc = await link(CHEM, FOREIGN);
    check("7d. wrong lab: another lab's analyzer or document is 404 here", otherInst.s === 404 && otherInstRead.s === 404 && otherDoc.s === 404, `${otherInst.s} ${otherInstRead.s} ${otherDoc.s}`);
    const outsider = await link(CHEM, DOC_A, OWNER2.token);
    check("7e. another lab's owner can't reach this lab at all", outsider.s === 403 || outsider.s === 404, `${outsider.s}`);
    check("7f. nothing refused was saved", sqlite.prepare("SELECT COUNT(*) AS n FROM competency_method_documents").get().n === before7 && links(FOREIGN).length === 0);

    // ── 8. Export and purge ────────────────────────────────────────────────────
    const rulePurge: any = purgeRule("competency_method_documents");
    check("8. the table is in the lab's export (by lab) and the customer purge deletes the lab's rows", (EXPORT_TABLES as any).competency_method_documents?.scope?.kind === "lab" && rulePurge?.kind === "delete" && /lab_id/.test(rulePurge.where), JSON.stringify(rulePurge));
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
