// tests/integration/clerical-correction.test.ts
//
// STANDING integration test for VeritaDC clerical corrections (B13 part 2, Michael 2026-11-28, option 1; server/policyClerical.ts).
// A typo fix to an approved document becomes the next minor version, signed once by the medical director or designee before use,
// with no full approval route, and every read-and-sign on the version it corrects carries over in every lab. Pins:
//   0.  boot adds policy_versions.clerical_of_version_id, clerical_note and clerical_status.
//   1.  Refusals: no description of the fix, a document not approved, the same file again, a view-only seat, a Staff login and
//       another lab; nothing is stored by any of them.
//   2.  An editor's correction: 1.1, correcting 1.0, in review on one step "Clerical correction"; the version row, change summary
//       and audit row say what was fixed. No route list shows that step.
//   3.  While it waits: a Staff login still reads and is signed on 1.0. The pending step names the fix and its version; the
//       designated director can sign it and is queued for it, an editor who isn't the director or an admin can't, and the
//       document's owner can't sign their own document.
//   4.  A wrong password stores nothing. The director's signature: approved at 1.1, recorded as the approved version, the review
//       date unchanged, one approved sign-off on the clerical step made with the password, an audit row with what was fixed.
//   5.  In a lab that makes staff sign every new version: the 1.0 signature counts on 1.1 in the Staff list (which says what was
//       fixed), the roster status, the read-and-sign tracker, and the owner's attestation on 1.0 is not stale.
//   6.  A normal minor revision after it (1.2) still asks everyone again in that lab.
//   7.  Rejected by the director: back to draft, 'declined', and a later approval of that version carries nothing.
//   8.  Recalled by its owner: draft, 'withdrawn'.
//   9.  A correction of a correction: a 1.0 signature counts on 1.2, and both fixes are listed, newest first.
//
// Boots the REAL routes against a throwaway SQLite DB (made-up rows only). Run: npm run test:clerical-correction

import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);
import { registerRoutes } from "../../server/routes";
import { db } from "../../server/db";
import { issueSession } from "../../server/sessionAuth";

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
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
  const PW = ["Clerical", "fix", "131!"].join("-");
  const now = new Date().toISOString();
  const stamp = Date.now();
  const one = (sql: string, ...a: any[]) => sqlite.prepare(sql).get(...a) as any;
  const all = (sql: string, ...a: any[]) => sqlite.prepare(sql).all(...a) as any[];
  const run = (sql: string, ...a: any[]) => sqlite.prepare(sql).run(...a);

  const call = async (method: string, p: string, body?: unknown, token?: string) => {
    const r = await fetch(base + p, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  type Lab = { email: string; token: string; labId: number; userId: number; P: string; name: string };
  type Person = { email: string; userId: number; token: string; emp: number | null; name: string };
  const mkLab = async (tag: string): Promise<Lab> => {
    const email = `clerical-${tag}-${stamp}@example.com`;
    const name = `Owner ${tag.toUpperCase()}`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true });
    const prov = await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: `Clerical Lab ${tag.toUpperCase()}`, plan: "hospital", isWarehouse: true });
    return { email, token: reg.body.token, labId: prov.body.labId, userId: Number(reg.body.user?.id ?? reg.body.id), P: `/api/labs/${prov.body.labId}/veritapolicy`, name };
  };
  const roster = (L: Lab, first: string, last: string) => {
    const staffLab = one("SELECT id FROM staff_labs WHERE tier2_lab_id = ?", L.labId)?.id
      ?? Number(run("INSERT INTO staff_labs (user_id, lab_name, clia_number, tier2_lab_id, created_at, updated_at) VALUES (?, 'Clerical Lab', ?, ?, ?, ?)", L.userId, `22D00131${L.labId}`, L.labId, now, now).lastInsertRowid);
    return Number(run("INSERT INTO staff_employees (lab_id, tier2_lab_id, user_id, last_name, first_name, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'Medical Technologist', 'active', ?, ?)",
      staffLab, L.labId, L.userId, last, first, now, now).lastInsertRowid);
  };
  // seat: 'active' (VeritaDC edit), 'view_only' (a reviewer), 'staff_portal' (a limited Staff login on the roster).
  const person = async (L: Lab, tag: string, name: string, seat: "active" | "view_only" | "staff_portal", role = "staff"): Promise<Person> => {
    const email = `clerical-${tag}-${stamp}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    run("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?,?,?,'active',1,?,?,?)", L.labId, userId, role, now, now, now);
    run("UPDATE users SET lab_id = ? WHERE id = ?", L.labId, userId);
    const [first, last] = name.split(" ");
    const emp = seat === "staff_portal" ? roster(L, first, last) : null;
    run("INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, seat_type, lab_id, staff_employee_id, permissions) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)",
      L.userId, email, userId, now, now, seat, L.labId, emp, seat === "active" ? '{"mode":"edit_all"}' : '{"mode":"view_all"}');
    run("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?", userId);
    return { email, userId, token: issueSession(sqlite, userId, { headers: { "user-agent": "clerical-correction-test" }, ip: "127.0.0.1" }).token as string, emp, name };
  };
  const file = async (path: string, fields: Record<string, string>, text: string, token: string) => {
    const fd = new FormData();
    fd.append("file", new Blob([Buffer.from(text)], { type: "text/plain" }), "made-up.txt");
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    const r = await fetch(`${base}${path}`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: fd });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  // A made-up document at 1.0, approved and recorded as the approved version, with a review date.
  const approvedDoc = async (L: Lab, title: string) => {
    const id = Number((await file(`${L.P}/documents`, { title }, `Made-up text for ${title}. Recieve the specimen.`, L.token)).body.id);
    run("UPDATE policy_documents SET status = 'approved', approved_version_id = current_version_id, effective_date = '2026-01-05', next_review_date = '2027-01-05' WHERE id = ?", id);
    return id;
  };
  const docRow = (id: number) => one("SELECT * FROM policy_documents WHERE id = ?", id);
  const versionRow = (id: number) => one("SELECT * FROM policy_versions WHERE id = ?", id);
  const clerical = (L: Lab, id: number, fields: Record<string, string>, text: string, token: string) => file(`${L.P}/documents/${id}/clerical-correction`, fields, text, token);
  const sign = (L: Lab, id: number, who: { token: string; name: string }, verb = "approve", password = PW, comment?: string) =>
    call("POST", `${L.P}/documents/${id}/${verb}`, { typedSignature: who.name, password, ...(comment ? { comment } : {}) }, who.token);

  try {
    // 0. The columns
    const cols = all("PRAGMA table_info(policy_versions)").map((c) => c.name);
    check("0. boot adds clerical_of_version_id, clerical_note and clerical_status",
      ["clerical_of_version_id", "clerical_note", "clerical_status"].every((c) => cols.includes(c)), cols.filter((c) => c.startsWith("clerical")).join(","));

    const A = await mkLab("a");
    const B = await mkLab("b");
    const md = await person(A, "md", "Morgan Director", "active");
    run("UPDATE labs SET medical_director_email = ? WHERE id = ?", md.email, A.labId);
    const editor = await person(A, "editor", "Emery Editor", "active");
    const viewer = await person(A, "viewer", "Vale Viewer", "view_only");
    const tech = await person(A, "tech", "Rowan Quillby", "staff_portal");
    // Everything goes to everyone, so the Staff login's list is the document's whole story.
    await call("POST", `${A.P}/read-sign`, { scope: "lab", everyone: true }, A.token);
    check("setup: the lab makes staff sign every new version (the default)", one("SELECT dc_minor_revision_carry_forward AS c FROM labs WHERE id = ?", A.labId)?.c !== 1);

    const id = await approvedDoc(A, "Made-up specimen receiving procedure");
    const D = `${A.P}/documents/${id}`;
    const v10 = docRow(id).current_version_id as number;
    const staffRow = async () => ((await call("GET", `/api/staff-portal-session/policies?employee_id=${tech.emp}`, undefined, tech.token)).body.policies || []).find((p: any) => p.document_id === id);
    await call("GET", `/api/staff-portal-session/policies/${id}/render`, undefined, tech.token);
    const signed10 = await call("POST", `/api/staff-portal-session/policies/${id}/sign`, { employee_id: tech.emp, version_id: v10, typed_signature: tech.name, password: PW }, tech.token);
    const attest = await call("POST", `${D}/attestations`, { assignedToUserIds: [A.userId] }, A.token);
    const aId = one("SELECT id FROM policy_attestations WHERE document_id = ? AND assigned_to_user_id = ?", id, A.userId)?.id;
    const attested = await call("POST", `${A.P}/attestations/${aId}/complete`, { typedSignature: A.name, password: PW }, A.token);
    check("setup: the tech signed 1.0 and the owner attested to 1.0", signed10.status < 300 && attest.status < 300 && attested.status < 300 && (await staffRow())?.signed === true,
      `${signed10.status} ${attest.status} ${attested.status}`);

    // 1. Refusals
    const versionsBefore = all("SELECT id FROM policy_versions WHERE document_id = ?", id).length;
    const noNote = await clerical(A, id, {}, "Made-up text. Receive the specimen.", editor.token);
    const blankNote = await clerical(A, id, { what_was_fixed: "   " }, "Made-up text. Receive the specimen.", editor.token);
    const longNote = await clerical(A, id, { what_was_fixed: "x".repeat(501) }, "Made-up text. Receive the specimen.", editor.token);
    const sameFile = await clerical(A, id, { what_was_fixed: "Nothing" }, "Made-up text for Made-up specimen receiving procedure. Recieve the specimen.", editor.token);
    const byViewer = await clerical(A, id, { what_was_fixed: "Spelling" }, "Made-up text. Receive the specimen.", viewer.token);
    const byTech = await clerical(A, id, { what_was_fixed: "Spelling" }, "Made-up text. Receive the specimen.", tech.token);
    const otherLab = await file(`/api/labs/${B.labId}/veritapolicy/documents/${id}/clerical-correction`, { what_was_fixed: "Spelling" }, "Made-up text. Receive the specimen.", B.token);
    check("1. no description of the fix, a blank one or one over 500 characters: 400 WHAT_WAS_FIXED",
      [noNote, blankNote, longNote].every((r) => r.status === 400 && r.body.code === "WHAT_WAS_FIXED"), `${noNote.status} ${blankNote.status} ${longNote.status}`);
    check("1. the same file as the approved version: 400 SAME_FILE", sameFile.status === 400 && sameFile.body.code === "SAME_FILE", `${sameFile.status} ${sameFile.body.code}`);
    check("1. a view-only seat, a Staff login and another lab are refused", byViewer.status === 403 && byTech.status >= 403 && otherLab.status >= 403,
      `${byViewer.status} ${byTech.status} ${otherLab.status}`);
    const draftId = Number((await file(`${A.P}/documents`, { title: "Made-up draft only" }, "Made-up draft text", A.token)).body.id);
    const onDraft = await clerical(A, draftId, { what_was_fixed: "Spelling" }, "Made-up draft text, fixed", editor.token);
    check("1. a document that isn't approved: 409 NOT_APPROVED", onDraft.status === 409 && onDraft.body.code === "NOT_APPROVED", `${onDraft.status} ${onDraft.body.code}`);
    check("1. nothing was stored by any refusal", all("SELECT id FROM policy_versions WHERE document_id = ?", id).length === versionsBefore && docRow(id).status === "approved");

    // 2. The editor's correction
    const made = await clerical(A, id, { what_was_fixed: "Corrected the spelling of 'receive' in step 3." }, "Made-up text for Made-up specimen receiving procedure. Receive the specimen.", editor.token);
    const v11 = made.body.version_id as number;
    const vr = versionRow(v11);
    const docNow = docRow(id);
    check("2. 201: version 1.1 correcting 1.0, in review on the step 'Clerical correction'",
      made.status === 201 && made.body.version_label === "1.1" && made.body.corrects_version_label === "1.0" && made.body.status === "in_review" && made.body.step_name === "Clerical correction",
      JSON.stringify(made.body));
    check("2. the version row: corrects 1.0, says what was fixed, pending, minor, uploaded by the editor",
      vr?.clerical_of_version_id === v10 && vr?.clerical_note === "Corrected the spelling of 'receive' in step 3." && vr?.clerical_status === "pending" && vr?.is_major_revision === 0
        && vr?.change_summary === "Clerical correction: Corrected the spelling of 'receive' in step 3." && vr?.uploaded_by === editor.userId,
      JSON.stringify(vr && { of: vr.clerical_of_version_id, s: vr.clerical_status, sum: vr.change_summary }));
    check("2. the document: current 1.1, in review, the approved version still 1.0", docNow.current_version_id === v11 && docNow.status === "in_review" && docNow.approved_version_id === v10);
    const upAudit = one("SELECT details FROM policy_audit_log WHERE document_id = ? AND action = 'clerical_correction_uploaded' ORDER BY id DESC LIMIT 1", id);
    const upd = JSON.parse(upAudit?.details || "{}");
    check("2. an audit row says what was fixed and which version it corrects", upd.what_was_fixed === "Corrected the spelling of 'receive' in step 3." && upd.corrects_version_id === v10 && upd.version_label === "1.1", upAudit?.details);
    const workflows = await call("GET", `${A.P}/workflows`, undefined, A.token);
    const wfText = JSON.stringify(workflows.body);
    check("2. no route list shows the clerical step", workflows.status === 200 && !wfText.includes("Clerical correction"), `${workflows.status}`);
    const again = await clerical(A, id, { what_was_fixed: "Another" }, "Made-up text, another fix", editor.token);
    check("2. a second correction while one waits: 409 NOT_APPROVED", again.status === 409 && again.body.code === "NOT_APPROVED", `${again.status}`);

    // 3. While it waits
    // As for any revision in review (BUG-151): off My sign-offs, and the document reads at its approved version.
    const waiting = await staffRow();
    const techReads = await call("GET", D, undefined, tech.token);
    check("3. the Staff login reads 1.0 while it waits, marked a revision in progress, with nothing new to sign",
      waiting === undefined && techReads.status === 200 && techReads.body.document?.current_version_id === v10 && techReads.body.document?.revision_in_progress === true,
      JSON.stringify({ listed: !!waiting, s: techReads.status, v: techReads.body.document?.current_version_id, rip: techReads.body.document?.revision_in_progress }));
    const stepMd = await call("GET", `${D}/pending-step`, undefined, md.token);
    check("3. the pending step: 'Clerical correction', 1 step, the director may sign, and it names the fix and the version",
      stepMd.body.step?.step_name === "Clerical correction" && stepMd.body.totalSteps === 1 && stepMd.body.canCurrentUserApprove === true
        && stepMd.body.clerical?.note === "Corrected the spelling of 'receive' in step 3." && stepMd.body.clerical?.of_version_label === "1.0" && stepMd.body.clerical?.of_version_id === v10,
      JSON.stringify(stepMd.body));
    const queue = await call("GET", `${A.P}/pending-reviews`, undefined, md.token);
    check("3. the director's queue lists it", (queue.body.pending || []).some((p: any) => p.document_id === id && p.step_name === "Clerical correction"), JSON.stringify(queue.body.pending));
    const stepEditor = await call("GET", `${D}/pending-step`, undefined, editor.token);
    const editorSigns = await sign(A, id, editor);
    check("3. an editor who isn't the director or an admin can't sign it", stepEditor.body.canCurrentUserApprove === false && editorSigns.status === 403, `${stepEditor.body.canCurrentUserApprove} ${editorSigns.status}`);
    const ownerSigns = await sign(A, id, A);
    check("3. the document's owner can't sign their own document's correction", ownerSigns.status === 403 && docRow(id).status === "in_review", `${ownerSigns.status}`);
    const earlier = await call("GET", `${D}/versions/${v10}/render`, undefined, md.token);
    check("3. the director can open 1.0 to compare", earlier.status === 200, `${earlier.status}`);

    // 4. The signature
    const wrong = await sign(A, id, md, "approve", "not-the-password");
    check("4. a wrong password stores nothing", wrong.status >= 400 && docRow(id).status === "in_review" && !one("SELECT 1 FROM policy_signoffs WHERE document_id = ? AND version_id = ?", id, v11), `${wrong.status}`);
    const signed = await sign(A, id, md);
    const after = docRow(id);
    check("4. the director signs once: approved at 1.1, recorded as the approved version", signed.status === 200 && signed.body.status === "approved" && signed.body.clerical_correction === true
      && after.status === "approved" && after.approved_version_id === v11 && after.current_version_id === v11, JSON.stringify(signed.body));
    check("4. the review date and effective date don't move", after.next_review_date === "2027-01-05" && after.effective_date === "2026-01-05", `${after.next_review_date} ${after.effective_date}`);
    check("4. the version reads 'approved'", versionRow(v11).clerical_status === "approved");
    const so = all("SELECT s.*, st.step_name FROM policy_signoffs s LEFT JOIN policy_approval_steps st ON st.id = s.workflow_step_id WHERE s.document_id = ? AND s.version_id = ?", id, v11);
    check("4. one approved sign-off, on the clerical step, made with the password", so.length === 1 && so[0].action === "approved" && so[0].step_name === "Clerical correction" && so[0].signed_with === "password" && so[0].user_id === md.userId,
      JSON.stringify(so.map((s) => ({ a: s.action, n: s.step_name, w: s.signed_with }))));
    const apAudit = JSON.parse(one("SELECT details FROM policy_audit_log WHERE document_id = ? AND action = 'clerical_correction_approved' ORDER BY id DESC LIMIT 1", id)?.details || "{}");
    check("4. an audit row says what was fixed and what it corrects", apAudit.what_was_fixed === "Corrected the spelling of 'receive' in step 3." && apAudit.corrects_version_label === "1.0" && apAudit.version_label === "1.1", JSON.stringify(apAudit));

    // 5. The carry-over, in a lab that re-signs every new version
    const carried = await staffRow();
    check("5. the Staff list: 1.1, signed, carried from 1.0, and it says what was fixed",
      carried?.version_label === "1.1" && carried?.signed === true && carried?.carried_forward === true && carried?.signed_version_label === "1.0"
        && carried?.clerical_changes?.length === 1 && carried.clerical_changes[0].note === "Corrected the spelling of 'receive' in step 3." && carried.clerical_changes[0].version_label === "1.1"
        && carried.clerical_changes[0].line === "Clerical correction of 1.0: Corrected the spelling of 'receive' in step 3.",
      JSON.stringify(carried && { v: carried.version_label, s: carried.signed, c: carried.carried_forward, from: carried.signed_version_label, ch: carried.clerical_changes }));
    const status = await call("GET", `${D}/signature-status`, undefined, A.token);
    const techStatus = (status.body.people || []).find((p: any) => p.employee_id === tech.emp);
    check("5. the roster status: signed, carried forward", techStatus?.status === "signed" && techStatus?.carried_forward === true, JSON.stringify(techStatus && { s: techStatus.status, c: techStatus.carried_forward }));
    const tracker = await call("GET", `${A.P}/read-sign/tracker?scope=document&id=${id}`, undefined, A.token);
    const techTracked = (tracker.body.people || []).find((p: any) => p.employee_id === tech.emp);
    check("5. the read-and-sign tracker counts them signed, owing nothing", techTracked?.signed === 1 && techTracked?.owes === 0, JSON.stringify(techTracked));
    const att = ((await call("GET", `${D}/attestations`, undefined, A.token)).body.attestations || []).find((a: any) => a.assigned_to_user_id === A.userId);
    check("5. the owner's attestation on 1.0 isn't stale on 1.1", att?.is_stale_version === false, JSON.stringify(att && { stale: att.is_stale_version }));
    const versions = await call("GET", D, undefined, A.token);
    const listed11 = (versions.body.versions || []).find((v: any) => v.id === v11);
    check("5. the version history says 1.1 is a clerical correction of 1.0 and what was fixed",
      listed11?.clerical?.of_version_label === "1.0" && listed11?.clerical?.status === "approved" && listed11?.clerical?.line === "Clerical correction of 1.0: Corrected the spelling of 'receive' in step 3.",
      JSON.stringify(listed11?.clerical));

    // 6. A normal minor revision still asks again in this lab
    const v12 = (await file(`${D}/versions`, {}, "Made-up text. Receive the specimen. A new step 4.", A.token)).body.version_id;
    run("UPDATE policy_documents SET status = 'approved', approved_version_id = current_version_id WHERE id = ?", id);
    const afterMinor = await staffRow();
    check("6. a normal 1.2 asks the tech again", afterMinor?.version_label === "1.2" && afterMinor?.signed === false && afterMinor?.clerical_changes?.length === 0 && !!v12,
      JSON.stringify(afterMinor && { v: afterMinor.version_label, s: afterMinor.signed }));

    // 7. Rejected: not clerical
    const id2 = await approvedDoc(A, "Made-up centrifuge procedure");
    const v2a = docRow(id2).current_version_id as number;
    await call("GET", `/api/staff-portal-session/policies/${id2}/render`, undefined, tech.token);
    await call("POST", `/api/staff-portal-session/policies/${id2}/sign`, { employee_id: tech.emp, version_id: v2a, typed_signature: tech.name, password: PW }, tech.token);
    const c2 = await clerical(A, id2, { what_was_fixed: "Changed the spin time from 10 to 15 minutes." }, "Made-up centrifuge text, 15 minutes", editor.token);
    const rejected = await sign(A, id2, md, "reject", PW, "Not clerical: the spin time changed.");
    const v2b = c2.body.version_id as number;
    check("7. rejected by the director: draft, 'declined'", rejected.status === 200 && rejected.body.status === "draft" && docRow(id2).status === "draft" && versionRow(v2b).clerical_status === "declined",
      `${rejected.status} ${docRow(id2).status} ${versionRow(v2b).clerical_status}`);
    const stepAfterReject = await call("GET", `${A.P}/documents/${id2}/pending-step`, undefined, md.token);
    check("7. it no longer waits on the clerical step", !stepAfterReject.body.step, JSON.stringify(stepAfterReject.body.step));
    run("UPDATE policy_documents SET status = 'approved', approved_version_id = current_version_id WHERE id = ?", id2);
    const row2 = ((await call("GET", `/api/staff-portal-session/policies?employee_id=${tech.emp}`, undefined, tech.token)).body.policies || []).find((p: any) => p.document_id === id2);
    check("7. approved later some other way, that version carries nothing over", row2?.version_label === "1.1" && row2?.signed === false, JSON.stringify(row2 && { v: row2.version_label, s: row2.signed }));

    // 8. Recalled by its owner
    const id3 = await approvedDoc(A, "Made-up label printer procedure");
    const c3 = await clerical(A, id3, { what_was_fixed: "Fixed a broken page reference." }, "Made-up label text, fixed reference", A.token);
    const recalled = await call("POST", `${A.P}/documents/${id3}/recall`, {}, A.token);
    check("8. recalled by its owner: draft, 'withdrawn'", c3.status === 201 && recalled.status === 200 && docRow(id3).status === "draft" && versionRow(c3.body.version_id).clerical_status === "withdrawn",
      `${c3.status} ${recalled.status} ${versionRow(c3.body.version_id)?.clerical_status}`);

    // 9. A correction of a correction
    const id4 = await approvedDoc(A, "Made-up aliquot procedure");
    const v4a = docRow(id4).current_version_id as number;
    await call("GET", `/api/staff-portal-session/policies/${id4}/render`, undefined, tech.token);
    await call("POST", `/api/staff-portal-session/policies/${id4}/sign`, { employee_id: tech.emp, version_id: v4a, typed_signature: tech.name, password: PW }, tech.token);
    await clerical(A, id4, { what_was_fixed: "Fixed a typo in the title." }, "Made-up aliquot text, title fixed", editor.token);
    const first = await sign(A, id4, md);
    await clerical(A, id4, { what_was_fixed: "Fixed the table formatting." }, "Made-up aliquot text, title and table fixed", editor.token);
    const second = await sign(A, id4, md);
    const row4 = ((await call("GET", `/api/staff-portal-session/policies?employee_id=${tech.emp}`, undefined, tech.token)).body.policies || []).find((p: any) => p.document_id === id4);
    check("9. a 1.0 signature counts on 1.2 after two corrections, both listed newest first",
      first.status === 200 && second.status === 200 && row4?.version_label === "1.2" && row4?.signed === true && row4?.signed_version_label === "1.0"
        && row4?.clerical_changes?.map((c: any) => c.note).join(" | ") === "Fixed the table formatting. | Fixed a typo in the title.",
      JSON.stringify(row4 && { v: row4.version_label, s: row4.signed, ch: row4.clerical_changes?.map((c: any) => c.note) }));
  } finally {
    server.close();
  }
  console.log(failures ? `${failures} FAIL` : "ALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
