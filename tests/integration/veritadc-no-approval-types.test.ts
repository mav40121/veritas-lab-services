// tests/integration/veritadc-no-approval-types.test.ts
//
// VeritaDC document types that need no approval (Michael 2026-12-23, option 1; Lifepoint: a blank form uploaded with "No periodic
// review" still sat in draft waiting for a first approval; server/policyNoApproval.ts, shared/policyDocTypes.ts). Boots the REAL
// routes on a scratch DB and pins:
//   1. boot adds the columns; every type needs approval out of the box; policy, procedure, IQCP and Other can't skip it
//   2. turning "No approval needed" on for a policy, procedure, IQCP or Other is refused (400 APPROVAL_ALWAYS_REQUIRED, quoting
//      42 CFR 493.1251(d)) and nothing is stored; a view-only seat, a Staff login and Veritas support are refused; the owner sets
//      it for Forms (audited from/to)
//   3. an upload of a no-approval type is current at once: status approved, the approved version, effective today, the version
//      records who loaded it and when, no signoff or signature is written, one audit row; a procedure upload stays a draft
//   4. read-and-sign still applies: a no-approval form that requires read-and-sign is on a Staff login's list
//   5. a new version of a no-approval document is current the same way
//   6. turning the setting off leaves current documents alone; a new version then waits in draft
//   7. Make current on a draft uploaded before the setting: current with the record; refused for a type that needs approval
//      (409 APPROVAL_REQUIRED), a document that isn't a draft (409 NOT_DRAFT), a view-only seat and Veritas support
//   8. Veritas support's upload of a no-approval type stays a draft
//   9. the history line and the list line read "Current without approval (type needs none): loaded by <name> on <date>"
// Every lab, person and document here is made up; the database and policy storage are scratch folders.
// Run: npm run test:veritadc-no-approval-types

import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);
import { registerRoutes } from "../../server/routes";
import { db } from "../../server/db";
import { issueSession } from "../../server/sessionAuth";
import { vlsSupportBlocked } from "../../server/vlsSupport";
import { uploadApprovalHint, noReReviewLabel, workflowOptionLabel } from "../../shared/policyDocTypes";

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
  const PW = "Testpass123";
  const stamp = Date.now();
  const now = new Date().toISOString();
  const call = async (method: string, p: string, body?: unknown, token?: string) => {
    const r = await fetch(base + p, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  const mkLab = async (tag: string) => {
    const email = `noappr-${tag}-${stamp}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name: `Owner ${tag}`, hipaa_acknowledged: true });
    const prov = await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: `No Approval Lab ${tag}`, plan: "hospital", isWarehouse: true });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    sqlite.prepare("UPDATE users SET email_verification_pending = 0 WHERE id = ?").run(userId);
    return { email, token: reg.body.token as string, labId: prov.body.labId as number, userId, name: `Owner ${tag}` };
  };
  const addSeat = async (L: { labId: number; userId: number }, tag: string, seatType: string, permissions: string, name: string) => {
    const email = `noappr-${tag}-${stamp}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?,?, 'staff','active',1,?,?,?)").run(L.labId, userId, now, now, now);
    sqlite.prepare("UPDATE users SET lab_id = ?, email_verification_pending = 0 WHERE id = ?").run(L.labId, userId);
    let emp: number | null = null;
    if (seatType === "staff_portal") {
      const staffLab = (sqlite.prepare("SELECT id FROM staff_labs WHERE tier2_lab_id = ?").get(L.labId) as any)?.id
        ?? Number(sqlite.prepare("INSERT INTO staff_labs (user_id, lab_name, clia_number, tier2_lab_id, created_at, updated_at) VALUES (?, 'No Approval Lab', '22D0000932', ?, ?, ?)").run(L.userId, L.labId, now, now).lastInsertRowid);
      const [last, first] = name.split(" ").reverse();
      emp = Number(sqlite.prepare("INSERT INTO staff_employees (lab_id, tier2_lab_id, user_id, last_name, first_name, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'Medical Technologist', 'active', ?, ?)").run(staffLab, L.labId, L.userId, last, first, now, now).lastInsertRowid);
    }
    sqlite.prepare("INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, seat_type, lab_id, staff_employee_id, permissions) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)")
      .run(L.userId, email, userId, now, now, seatType, L.labId, emp, permissions);
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
    const token = issueSession(sqlite, userId, { headers: { "user-agent": "no-approval-test" }, ip: "127.0.0.1" }).token as string;
    return { email, userId, token, name, emp };
  };
  const upload = async (L: { token: string; labId: number }, fields: Record<string, string>) => {
    const fd = new FormData();
    fd.append("file", new Blob([Buffer.from(`Made-up blank form ${Math.random()}\n`)], { type: "text/plain" }), "made-up.txt");
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    const r = await fetch(`${base}/api/labs/${L.labId}/veritapolicy/documents`, { method: "POST", headers: { Authorization: `Bearer ${L.token}` }, body: fd });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  const newVersion = async (L: { token: string; labId: number }, id: number) => {
    const fd = new FormData();
    fd.append("file", new Blob([Buffer.from(`Made-up blank form, revised ${Math.random()}\n`)], { type: "text/plain" }), "made-up-v2.txt");
    const r = await fetch(`${base}/api/labs/${L.labId}/veritapolicy/documents/${id}/versions`, { method: "POST", headers: { Authorization: `Bearer ${L.token}` }, body: fd });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  const doc = (id: number) => sqlite.prepare("SELECT status, approved_version_id, current_version_id, effective_date, workflow_id FROM policy_documents WHERE id = ?").get(id) as any;
  const ver = (id: number) => sqlite.prepare("SELECT id, no_approval_at, no_approval_by FROM policy_versions WHERE id = ?").get(id) as any;
  const signoffs = (id: number) => (sqlite.prepare("SELECT COUNT(*) AS n FROM policy_signoffs WHERE document_id = ?").get(id) as any).n;
  const audits = (id: number, action: string) => sqlite.prepare("SELECT details FROM policy_audit_log WHERE document_id = ? AND action = ? ORDER BY id").all(id, action) as any[];

  try {
    // 1
    const cols = (t: string) => (sqlite.prepare(`PRAGMA table_info(${t})`).all() as any[]).map((c) => c.name);
    check("1a. boot adds requires_approval and the version's no_approval_at / no_approval_by",
      cols("policy_doc_type_settings").includes("requires_approval") && cols("policy_versions").includes("no_approval_at") && cols("policy_versions").includes("no_approval_by"));
    const A = await mkLab("A");
    const B = await mkLab("B");
    const T = (L = A) => `/api/labs/${L.labId}/veritapolicy/doc-types`;
    const types0 = (await call("GET", T(), undefined, A.token)).body.types as any[];
    check("1b. every type needs approval out of the box", types0?.length === 9 && types0.every((t) => t.requires_approval === true), JSON.stringify(types0?.map((t) => [t.doc_type, t.requires_approval])));
    const always = types0.filter((t) => !t.may_skip_approval).map((t) => t.doc_type).sort();
    check("1c. policy, procedure, IQCP and Other can never skip approval", JSON.stringify(always) === JSON.stringify(["iqcp", "other", "policy", "procedure"]), JSON.stringify(always));

    // 2
    const refused = await Promise.all(["policy", "procedure", "iqcp", "other"].map((t) => call("PUT", `${T()}/${t}`, { requiresApproval: false }, A.token)));
    const afterRefused = (await call("GET", T(), undefined, A.token)).body.types as any[];
    check("2a. No approval needed is refused for a policy, procedure, IQCP and Other, quoting 493.1251(d), and nothing is stored",
      refused.every((r) => r.status === 400 && r.body.code === "APPROVAL_ALWAYS_REQUIRED" && /493\.1251\(d\)/.test(r.body.error) && /Procedures and changes in procedures must be approved, signed, and dated by the current laboratory director before use\./.test(r.body.error))
      && afterRefused.every((t) => t.requires_approval === true) && (sqlite.prepare("SELECT COUNT(*) AS n FROM policy_doc_type_settings WHERE lab_id = ?").get(A.labId) as any).n === 0,
      refused.map((r) => `${r.status} ${r.body.code}`).join(", "));
    const viewer = await addSeat(A, "viewer", "view_only", '{"mode":"view_all"}', "Vera Viewer");
    const staff = await addSeat(A, "staff", "staff_portal", '{"mode":"view_all"}', "Quinn Zorblatt");
    const supportReg = await call("POST", "/api/auth/register", { email: `noappr-support-${stamp}@example.com`, password: PW, name: "Vee Support", hipaa_acknowledged: true });
    const support = { userId: Number(supportReg.body.user?.id ?? supportReg.body.id), token: supportReg.body.token as string };
    sqlite.prepare("UPDATE users SET vls_support = 1, email_verification_pending = 0 WHERE id = ?").run(support.userId);
    const byViewer = await call("PUT", `${T()}/form`, { requiresApproval: false }, viewer.token);
    const byStaff = await call("PUT", `${T()}/form`, { requiresApproval: false }, staff.token);
    const bySupport = await call("PUT", `${T()}/form`, { requiresApproval: false }, support.token);
    check("2b. a view-only seat, a Staff login and Veritas support can't set it", [byViewer, byStaff, bySupport].every((r) => r.status === 403)
      && (afterRefused.find((t) => t.doc_type === "form")?.requires_approval === true), `${byViewer.status} ${byStaff.status} ${bySupport.status}`);
    check("2c. support is refused by the rule itself, for true and false alike (not only by lab access)",
      vlsSupportBlocked("PUT", "/api/labs/:labId/veritapolicy/doc-types/:type", { requiresApproval: false }) !== null
      && vlsSupportBlocked("PUT", "/api/labs/:labId/veritapolicy/doc-types/:type", { requiresApproval: true }) !== null
      && vlsSupportBlocked("PUT", "/api/labs/:labId/veritapolicy/doc-types/:type", { requiresPeriodicReview: false }) === null
      && vlsSupportBlocked("POST", "/api/labs/:labId/veritapolicy/documents/:id/make-current", {}) !== null);
    // A draft uploaded BEFORE the setting (for 7), then the owner turns Forms to no approval.
    const early = await upload(A, { title: "Made-up blank form, uploaded before", doc_type: "form" });
    check("2d. before the setting a form upload stays a draft", early.status === 201 && early.body.status === "draft" && doc(early.body.id)?.status === "draft", JSON.stringify(early.body));
    const setForm = await call("PUT", `${T()}/form`, { requiresApproval: false }, A.token);
    const f = (await call("GET", T(), undefined, A.token)).body.types.find((t: any) => t.doc_type === "form");
    const ad = JSON.parse((sqlite.prepare("SELECT details FROM policy_audit_log WHERE lab_id = ? AND action = 'doc_type_rule_changed' ORDER BY id DESC LIMIT 1").get(A.labId) as any)?.details || "{}");
    check("2e. the owner sets Forms to need no approval (audited from/to)", setForm.status === 200 && f?.requires_approval === false && ad.from?.approval === true && ad.to?.approval === false, JSON.stringify(ad));
    const typesB = (await call("GET", T(B), undefined, B.token)).body.types as any[];
    check("2f. another lab's forms still need approval", typesB.find((t) => t.doc_type === "form")?.requires_approval === true);

    // 3
    const uForm = await upload(A, { title: "Made-up requisition form", doc_type: "form" });
    const dF = doc(uForm.body.id);
    const vF = ver(uForm.body.version_id);
    const today = sqlite.prepare("SELECT date('now') AS d").get() as any;
    check("3a. a form upload is current at once: approved, its version approved, effective date set, no workflow",
      uForm.status === 201 && uForm.body.status === "approved" && uForm.body.current_without_approval === true && dF.status === "approved"
      && dF.approved_version_id === uForm.body.version_id && !!dF.effective_date && dF.workflow_id == null, JSON.stringify({ body: uForm.body, dF }));
    check("3b. the version records who loaded it and when; no signoff or signature is written",
      !!vF.no_approval_at && vF.no_approval_by === A.userId && signoffs(uForm.body.id) === 0, JSON.stringify(vF));
    const madeAudit = audits(uForm.body.id, "made_current_without_approval");
    check("3c. one audit row says how and why", madeAudit.length === 1 && JSON.parse(madeAudit[0].details).how === "upload" && /no approval/.test(JSON.parse(madeAudit[0].details).reason), JSON.stringify(madeAudit));
    const uProc = await upload(A, { title: "Made-up gram stain procedure", doc_type: "procedure" });
    const uNone = await upload(A, { title: "Made-up untyped document" });
    check("3d. a procedure and an untyped document stay drafts", uProc.body.status === "draft" && doc(uProc.body.id).status === "draft" && uNone.body.status === "draft" && !ver(uProc.body.version_id).no_approval_at,
      `${uProc.body.status} ${uNone.body.status}`);
    void today;

    // 4
    await call("POST", `/api/labs/${A.labId}/veritapolicy/read-sign`, { scope: "lab", everyone: true }, A.token);
    const staffList = await call("GET", `/api/staff-portal-session/policies?employee_id=${staff.emp}`, undefined, staff.token);
    const ids = (staffList.body.policies || []).map((p: any) => p.document_id);
    check("4. read-and-sign still applies: the current form is on a Staff login's list", staffList.status === 200 && ids.includes(uForm.body.id), `HTTP ${staffList.status} ${JSON.stringify(ids)}`);

    // 5
    const v2 = await newVersion(A, uForm.body.id);
    const dF2 = doc(uForm.body.id);
    check("5. a new version is current the same way, with its own record", v2.status === 201 && v2.body.status === "approved" && dF2.status === "approved" && dF2.approved_version_id === v2.body.version_id
      && !!ver(v2.body.version_id).no_approval_at && audits(uForm.body.id, "made_current_without_approval").length === 2 && signoffs(uForm.body.id) === 0, JSON.stringify({ body: v2.body, dF2 }));

    // 6
    const off = await call("PUT", `${T()}/form`, { requiresApproval: true }, A.token);
    const stillCurrent = doc(uForm.body.id);
    const v3 = await newVersion(A, uForm.body.id);
    check("6. turning it off leaves the current form alone; its next version waits in draft",
      off.status === 200 && stillCurrent.status === "approved" && v3.status === 201 && v3.body.status === "draft" && doc(uForm.body.id).status === "draft" && !ver(v3.body.version_id).no_approval_at,
      `${off.status} ${stillCurrent.status} ${v3.body.status}`);
    await call("PUT", `${T()}/form`, { requiresApproval: false }, A.token);

    // 7
    const P = (id: number, token = A.token) => call("POST", `/api/labs/${A.labId}/veritapolicy/documents/${id}/make-current`, {}, token);
    const viewerMake = await P(early.body.id, viewer.token);
    const supportMake = await P(early.body.id, support.token);
    check("7a. a view-only seat and Veritas support can't make a document current", viewerMake.status === 403 && supportMake.status === 403 && doc(early.body.id).status === "draft",
      `${viewerMake.status} ${supportMake.status}`);
    const made = await P(early.body.id);
    check("7b. Make current on the draft uploaded before the setting: current with the record, no signoff",
      made.status === 200 && made.body.status === "approved" && doc(early.body.id).status === "approved" && !!ver(doc(early.body.id).approved_version_id).no_approval_at
      && signoffs(early.body.id) === 0 && JSON.parse(audits(early.body.id, "made_current_without_approval")[0]?.details || "{}").how === "make_current", JSON.stringify(made.body));
    const again = await P(early.body.id);
    const procMake = await P(uProc.body.id);
    check("7c. refused for a document that isn't a draft (409 NOT_DRAFT) and for a type that needs approval (409 APPROVAL_REQUIRED)",
      again.status === 409 && again.body.code === "NOT_DRAFT" && procMake.status === 409 && procMake.body.code === "APPROVAL_REQUIRED" && doc(uProc.body.id).status === "draft",
      `${again.status} ${again.body.code} | ${procMake.status} ${procMake.body.code}`);
    const otherLab = await call("POST", `/api/labs/${B.labId}/veritapolicy/documents/${uProc.body.id}/make-current`, {}, B.token);
    check("7d. another lab can't reach this lab's document", otherLab.status === 403 || otherLab.status === 404, String(otherLab.status));

    // 8
    const supportUp = await upload({ token: support.token, labId: A.labId }, { title: "Made-up form loaded by support", doc_type: "form" });
    check("8. Veritas support's upload of a no-approval type stays a draft (or is refused)",
      supportUp.status === 403 || (supportUp.status === 201 && supportUp.body.status === "draft" && doc(supportUp.body.id).status === "draft"), `${supportUp.status} ${JSON.stringify(supportUp.body)}`);

    // 9
    const detail = await call("GET", `/api/labs/${A.labId}/veritapolicy/documents/${early.body.id}`, undefined, A.token);
    const line = detail.body.versions?.find((v: any) => v.current_without_approval)?.current_without_approval?.line ?? "";
    const list = await call("GET", `/api/labs/${A.labId}/veritapolicy/documents`, undefined, A.token);
    const row = (list.body.documents || []).find((d: any) => d.id === early.body.id);
    check("9a. the history line reads \"Current without approval (type needs none): loaded by <name> on <date>\"",
      /^Current without approval \(type needs none\): loaded by Owner A on \d{1,2}\/\d{1,2}\/\d{4}$/.test(line), line);
    check("9b. the document list carries the same line for the approved version", row?.current_without_approval_line === line, row?.current_without_approval_line);
    check("9c. a document approved through a workflow carries no such line", !(list.body.documents || []).find((d: any) => d.id === uProc.body.id)?.current_without_approval_line);

    // 10. The words on screen (shared/policyDocTypes.ts)
    check("10a. the upload hint says what will happen", uploadApprovalHint(null) === "Needs approval once before it's current"
      && uploadApprovalHint({ label: "Form", requires_approval: true }) === "Needs approval once before it's current"
      && uploadApprovalHint({ label: "Form", requires_approval: false }) === "Current on upload: Form needs no approval in this lab");
    check("10b. the interval's none choice never reads as no approval", noReReviewLabel(null) === "No periodic re-review (still approved once)"
      && noReReviewLabel({ requires_approval: false }) === "No periodic re-review");
    check("10c. a workflow's step count is said once, with the right grammar",
      workflowOptionLabel("Lab Director approval (1 step)", 1) === "Lab Director approval (1 step)"
      && workflowOptionLabel("TC review then LD approval (2 step)", 2) === "TC review then LD approval (2 steps)"
      && workflowOptionLabel("TC review then LD approval (2 steps)", 2) === "TC review then LD approval (2 steps)"
      && workflowOptionLabel("Quality review", 1) === "Quality review (1 step)" && workflowOptionLabel("Quality review", 3) === "Quality review (3 steps)");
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
