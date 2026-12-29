// tests/integration/veritadc-lab-settings-admin-only.test.ts
//
// VeritaDC lab-wide setup is the owner's or an admin's (Michael 2026-12-29, "VeritaDC approver and revision settings (Changes:
// every lab)" = 1; shared/dcLabSettings.ts). A manual's designated approvers and the lab's minor-revision rule used to need only
// Edit on VeritaDC, so a Staff-role writer could change who approves a manual's policies. Boots the REAL routes on a scratch DB
// with made-up people and labs only, and pins:
//   1. a Staff-role writer with Edit on VeritaDC is refused adding an approver, removing one and changing the minor-revision
//      rule (403 DC_LAB_SETTING_ADMIN_ONLY, the shared words), and nothing is stored or audited by a refusal
//   2. that writer still reads both, and each read says can_edit false
//   3. a lab admin and the owner add and remove approvers and change the rule, and their reads say can_edit true
//   4. VeritaDC Edit still applies: a Staff-role member whose seat is View on VeritaDC is refused by the module check first,
//      and another lab's owner can't reach this lab at all
//   5. the sweep: every write route on a manual's approvers or the minor-revision setting carries requireDcLabSettingsRole
//      after labScopeMiddleware, so a new one can't be added without it
//   6. GET /api/admin/veritapolicy/lab-settings-by-role (header x-admin-secret only, read-only) counts what is on file by the
//      setter's standing in the lab today, with lab ids and no names
// Run: npm run test:veritadc-lab-settings-admin-only
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { DC_LAB_SETTING_ADMIN_ONLY, DC_LAB_SETTING_ADMIN_ONLY_MESSAGE, canChangeDcLabSettings } = await import("../../shared/dcLabSettings");
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const stamp = Date.now();
  const now = new Date().toISOString();
  const call = async (method: string, path: string, body: unknown, token: string | null) => {
    const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    let j: any = {}; try { j = await r.json(); } catch { /* not JSON */ }
    return { s: r.status, j };
  };
  const register = async (tag: string) => {
    const email = `dcset-${tag.toLowerCase()}-${stamp}@example.test`;
    const reg = await (await fetch(base + "/api/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "Testpass123", name: `Made-up ${tag}`, hipaa_acknowledged: true }) })).json();
    const id = Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email) as any)?.id);
    return { email, id, token: reg.token as string };
  };
  const provision = async (email: string, labName: string) => Number((await (await fetch(base + "/api/admin/provision-demo-lab", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, ownerEmail: email, labName, plan: "hospital" }) })).json()).labId);
  const member = (lab: number, userId: number, role: string) => sqlite.prepare(
    `INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, '{}', 'active', 0, ?, ?, ?)`
  ).run(lab, userId, role, now, now, now);
  const seat = (ownerId: number, lab: number, u: { id: number; email: string }, perms: unknown) => sqlite.prepare(
    `INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, 'active')`
  ).run(ownerId, u.email, u.id, now, now, JSON.stringify(perms), `dcset-${u.email}-${lab}`, lab);
  const approverCount = (lab: number, manual: number) => Number((sqlite.prepare("SELECT COUNT(*) AS n FROM policy_manual_approvers WHERE lab_id = ? AND manual_id = ?").get(lab, manual) as any).n);
  const carry = (lab: number) => (sqlite.prepare("SELECT dc_minor_revision_carry_forward AS c FROM labs WHERE id = ?").get(lab) as any)?.c;
  const auditCount = (lab: number) => Number((sqlite.prepare("SELECT COUNT(*) AS n FROM policy_audit_log WHERE lab_id = ? AND action IN ('manual_edited', 'minor_revision_rule_changed')").get(lab) as any).n);
  const refused = (r: { s: number; j: any }) => r.s === 403 && r.j?.code === DC_LAB_SETTING_ADMIN_ONLY && r.j?.error === DC_LAB_SETTING_ADMIN_ONLY_MESSAGE;

  try {
    const OWNER = await register("Owner"), OTHER = await register("OtherOwner");
    const LADMIN = await register("LabAdmin"), WRITER = await register("StaffWriter"), VIEWER = await register("StaffViewer");
    const labId = await provision(OWNER.email, "Made-up Settings Lab");
    const lab2 = await provision(OTHER.email, "Made-up Other Lab");
    sqlite.prepare("UPDATE users SET plan = 'hospital', seat_count = 40 WHERE id IN (?, ?)").run(OWNER.id, OTHER.id);
    member(labId, LADMIN.id, "admin"); seat(OWNER.id, labId, LADMIN, { mode: "edit_all" });
    member(labId, WRITER.id, "staff"); seat(OWNER.id, labId, WRITER, { mode: "edit_all" });
    member(labId, VIEWER.id, "staff"); seat(OWNER.id, labId, VIEWER, { mode: "edit_all", overrides: { veritapolicy: "view" } });
    const P = `/api/labs/${labId}/veritapolicy`;
    const manuals = await call("GET", `${P}/manuals`, undefined, OWNER.token);
    const manualId = Number(manuals.j?.manuals?.[0]?.id);
    check("setup: two made-up labs, an admin, a Staff-role writer with Edit on VeritaDC, a Staff-role member with View, a manual",
      labId > 0 && lab2 > 0 && manualId > 0, JSON.stringify({ labId, lab2, manualId, s: manuals.s }));
    check("setup: the shared rule lets the owner and an admin, and nobody else", canChangeDcLabSettings("owner") && canChangeDcLabSettings("admin")
      && !canChangeDcLabSettings("staff") && !canChangeDcLabSettings(null) && !canChangeDcLabSettings(undefined) && !canChangeDcLabSettings(""));

    // The owner names an approver, so there is one to try to remove.
    const ownerAdd = await call("POST", `${P}/manuals/${manualId}/approvers`, { requiredRole: "medical_director", userId: LADMIN.id }, OWNER.token);
    const ownerRowId = Number(ownerAdd.j?.id);
    check("setup: the owner names an approver (201)", ownerAdd.s === 201 && ownerRowId > 0, `${ownerAdd.s} ${JSON.stringify(ownerAdd.j)}`);

    // ── 1. The Staff-role writer is refused every change ──
    const auditBefore = auditCount(labId), approversBefore = approverCount(labId, manualId), carryBefore = carry(labId);
    const wAdd = await call("POST", `${P}/manuals/${manualId}/approvers`, { requiredRole: "technical_supervisor", userId: WRITER.id }, WRITER.token);
    check("1a. a Staff-role writer can't add an approver (403, the shared words)", refused(wAdd), `${wAdd.s} ${JSON.stringify(wAdd.j)}`);
    const wDel = await call("DELETE", `${P}/manuals/${manualId}/approvers/${ownerRowId}`, undefined, WRITER.token);
    check("1b. a Staff-role writer can't remove one (403, the shared words)", refused(wDel), `${wDel.s} ${JSON.stringify(wDel.j)}`);
    const wSet = await call("PUT", `${P}/settings/minor-revisions`, { carryForward: true }, WRITER.token);
    check("1c. a Staff-role writer can't change the minor-revision rule (403, the shared words)", refused(wSet), `${wSet.s} ${JSON.stringify(wSet.j)}`);
    check("1d. nothing is stored or audited by a refusal", approverCount(labId, manualId) === approversBefore && carry(labId) === carryBefore && auditCount(labId) === auditBefore,
      JSON.stringify({ a: [approversBefore, approverCount(labId, manualId)], c: [carryBefore, carry(labId)], audit: [auditBefore, auditCount(labId)] }));

    // ── 2. The writer still reads both ──
    const wReadA = await call("GET", `${P}/manuals/${manualId}/approvers`, undefined, WRITER.token);
    check("2a. the writer reads the manual's approvers, and can_edit is false", wReadA.s === 200 && wReadA.j?.can_edit === false
      && (wReadA.j?.approvers || []).some((a: any) => a.id === ownerRowId), `${wReadA.s} ${JSON.stringify(wReadA.j?.can_edit)}`);
    const wReadS = await call("GET", `${P}/settings/minor-revisions`, undefined, WRITER.token);
    check("2b. the writer reads the minor-revision rule, and can_edit is false", wReadS.s === 200 && wReadS.j?.can_edit === false && wReadS.j?.carryForward === false, JSON.stringify(wReadS.j));

    // ── 3. A lab admin and the owner change them ──
    for (const [who, tok, uid] of [["a lab admin", LADMIN.token, WRITER.id], ["the owner", OWNER.token, VIEWER.id]] as const) {
      const rA = await call("GET", `${P}/manuals/${manualId}/approvers`, undefined, tok);
      const rS = await call("GET", `${P}/settings/minor-revisions`, undefined, tok);
      check(`3. ${who}: both reads say can_edit true`, rA.j?.can_edit === true && rS.j?.can_edit === true, `${rA.s} ${rS.s}`);
      const add = await call("POST", `${P}/manuals/${manualId}/approvers`, { requiredRole: "technical_supervisor", userId: uid }, tok);
      const newId = Number(add.j?.id);
      check(`3. ${who} adds an approver (201)`, add.s === 201 && newId > 0, `${add.s} ${JSON.stringify(add.j)}`);
      const del = await call("DELETE", `${P}/manuals/${manualId}/approvers/${newId}`, undefined, tok);
      check(`3. ${who} removes it (200)`, del.s === 200 && !sqlite.prepare("SELECT 1 FROM policy_manual_approvers WHERE id = ?").get(newId), `${del.s}`);
      const on = await call("PUT", `${P}/settings/minor-revisions`, { carryForward: true }, tok);
      const off = await call("PUT", `${P}/settings/minor-revisions`, { carryForward: false }, tok);
      check(`3. ${who} changes the minor-revision rule and back (200, 200)`, on.s === 200 && off.s === 200 && carry(labId) === 0, `${on.s} ${off.s} ${carry(labId)}`);
    }
    check("3. the owner's approver is still there", !!sqlite.prepare("SELECT 1 FROM policy_manual_approvers WHERE id = ?").get(ownerRowId));

    // ── 4. VeritaDC Edit still applies, and another lab can't reach this one ──
    const vAdd = await call("POST", `${P}/manuals/${manualId}/approvers`, { requiredRole: "technical_supervisor", userId: VIEWER.id }, VIEWER.token);
    check("4a. a Staff-role member with View on VeritaDC is refused by the module check (403, not the new code)", vAdd.s === 403 && vAdd.j?.code !== DC_LAB_SETTING_ADMIN_ONLY, `${vAdd.s} ${JSON.stringify(vAdd.j)}`);
    const oSet = await call("PUT", `${P}/settings/minor-revisions`, { carryForward: true }, OTHER.token);
    const oAdd = await call("POST", `${P}/manuals/${manualId}/approvers`, { requiredRole: "technical_supervisor", userId: OTHER.id }, OTHER.token);
    check("4b. another lab's owner can't change this lab's rule or approvers", oSet.s === 403 && oAdd.s === 403 && carry(labId) === 0, `${oSet.s} ${oAdd.s}`);

    // ── 5. The sweep ──
    const stack: any[] = (app as any)._router?.stack || (app as any).router?.stack || [];
    const writes = stack.filter((l) => l.route && /\/veritapolicy\/(manuals\/:manualId\/approvers|settings\/minor-revisions)/.test(String(l.route.path)))
      .flatMap((l) => Object.keys(l.route.methods).filter((m) => m !== "get").map((m) => ({ m, path: String(l.route.path), names: (l.route.stack || []).map((s: any) => s.name || s.handle?.name || "") })));
    // requireDcLabSettingsRole must come after labScopeMiddleware (it reads req.scope) and before the handler (the last layer).
    const missing = writes.filter((w) => {
      const gate = w.names.indexOf("requireDcLabSettingsRole");
      return gate < 0 || gate < w.names.indexOf("labScopeMiddleware") || gate === w.names.length - 1;
    });
    check("5a. the sweep finds the three write routes", writes.length === 3, JSON.stringify(writes.map((w) => `${w.m} ${w.path}`)));
    check("5b. every one carries requireDcLabSettingsRole", missing.length === 0, JSON.stringify(missing.map((w) => `${w.m} ${w.path} ${w.names.join(",")}`)));

    // ── 6. The read-only count of what was on file, by the setter's standing today ──
    // Made-up rows as a Staff-role writer could have left them before this change: one approver, and the last rule change.
    sqlite.prepare("INSERT INTO policy_manual_approvers (lab_id, manual_id, required_role, user_id, created_by) VALUES (?, ?, 'general_supervisor', ?, ?)").run(labId, manualId, WRITER.id, WRITER.id);
    sqlite.prepare("INSERT INTO policy_audit_log (lab_id, document_id, user_id, action, details) VALUES (?, NULL, ?, 'minor_revision_rule_changed', ?)").run(labId, WRITER.id, JSON.stringify({ from: "re_sign", to: "carry_forward" }));
    const noKey = await call("GET", "/api/admin/veritapolicy/lab-settings-by-role", undefined, OWNER.token);
    const rc = await fetch(base + "/api/admin/veritapolicy/lab-settings-by-role", { headers: { "x-admin-secret": ADMIN } });
    const counts: any = await rc.json().catch(() => ({}));
    check("6a. the count needs the admin header (an owner's sign-in is refused)", noKey.s === 403, String(noKey.s));
    check("6b. approvers by the creator's standing today: the owner's, the writer's (staff), and the lab it is in",
      rc.status === 200 && counts.approvers?.by_creator_standing_today?.owner >= 1 && counts.approvers?.by_creator_standing_today?.staff === 1
        && JSON.stringify(counts.approvers?.labs_with_one_set_by_neither_owner_nor_admin) === JSON.stringify([labId]), JSON.stringify(counts.approvers));
    check("6c. the minor-revision rule's last change per lab, by the setter's standing today: this lab, last set by staff",
      counts.minor_revision_rule?.last_change_by_standing_today?.staff === 1 && JSON.stringify(counts.minor_revision_rule?.labs_last_set_by_neither_owner_nor_admin) === JSON.stringify([labId]),
      JSON.stringify(counts.minor_revision_rule));
    check("6d. no names in the answer", !JSON.stringify(counts).includes("Made-up") && !JSON.stringify(counts).includes("@example.test"));
  } finally {
    server.close();
  }
  console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
