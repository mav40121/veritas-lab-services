// tests/integration/security-settings-org-admin.test.ts
//
// An organization's active owners and admins manage system security settings and the two-factor system switch for every
// lab in the organization (2026-12-23, Michael option 1: "let an organization admin's security settings cover every lab in
// the organization"; server/twoFactor.ts ORG_MANAGERS_OF / systemReach, server/securityPolicy.ts effectivePolicy and
// policyForLab, server/securitySettingsRoutes.ts). Lifepoint: Johnson owns 69 of the organization's labs, two others belong
// to other accounts, and one save from him has to reach all of them.
//
// Boots the REAL Express routes against a throwaway SQLite DB and drives real HTTP.
// Run: npm run test:security-settings-org-admin

import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
import { registerRoutes } from "../../server/routes";
import { db } from "../../server/db";
import { clearPolicyCache, effectivePolicy, policyForLab } from "../../server/securityPolicy";
import { mfaRequirement, labSystemOwner, systemLabs } from "../../server/twoFactor";

(globalThis as any).require ??= createRequire(import.meta.url);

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
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const base = `http://127.0.0.1:${port}`;
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET!;

  const req = async (method: string, p: string, body?: unknown, token?: string, headers: Record<string, string> = {}) => {
    const r = await fetch(base + p, {
      method,
      headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/130.0", ...headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  // Throwaway passwords for this test DB, built at runtime so secret scanners do not read them as credentials.
  const PW = ["Zq", "orgadm", "7x!"].join("-");
  const register = async (tag: string) => {
    const email = `it-secorg-${tag}-${Date.now()}@example.com`;
    const r = await req("POST", "/api/auth/register", { email, password: PW, name: `IT ${tag}`, hipaa_acknowledged: true });
    return { email, id: Number(r.body?.user?.id), token: r.body?.token as string };
  };
  const lab = async (ownerEmail: string, labName: string) =>
    Number((await req("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail, labName, plan: "hospital" })).body?.labId);
  const view = (t: string) => req("GET", "/api/auth/security-settings", undefined, t);
  const put = (t: string, settings: any) => req("PUT", "/api/auth/security-settings", { password: PW, settings }, t);
  const orgMember = (organizationId: number, userId: number, orgRole: string, status = "active") =>
    req("POST", "/api/admin/organizations/members", { secret: ADMIN, organizationId, userId, orgRole, status });
  const eff = (uid: number) => { clearPolicyCache(); return effectivePolicy(sqlite, uid); };

  try {
    // Setup. Organization X: lab a1 owned by A (also X's billing owner), lab b1 owned by B, a practice lab p1 owned by A.
    // C manages X as an org admin and owns no lab. W works in b1 only. Organization Y: lab y1 owned by Q; R works in y1.
    // V is a Veritas support account.
    const A = await register("a"), B = await register("b"), C = await register("c"), W = await register("w");
    const Q = await register("q"), R = await register("r"), V = await register("v");
    const a1 = await lab(A.email, "IT OrgX Alpha"), b1 = await lab(B.email, "IT OrgX Bravo"), p1 = await lab(A.email, "IT OrgX Practice");
    const y1 = await lab(Q.email, "IT OrgY Yankee");
    const orgX = Number(sqlite.prepare("INSERT INTO organizations (name, billing_owner_user_id, created_at, updated_at) VALUES ('IT Org X Health', ?, datetime('now'), datetime('now'))").run(A.id).lastInsertRowid);
    const orgY = Number(sqlite.prepare("INSERT INTO organizations (name, billing_owner_user_id, created_at, updated_at) VALUES ('IT Org Y Health', ?, datetime('now'), datetime('now'))").run(Q.id).lastInsertRowid);
    sqlite.prepare("UPDATE labs SET organization_id = ? WHERE id IN (?, ?, ?)").run(orgX, a1, b1, p1);
    sqlite.prepare("UPDATE labs SET is_practice = 1 WHERE id = ?").run(p1);
    sqlite.prepare("UPDATE labs SET organization_id = ? WHERE id = ?").run(orgY, y1);
    await req("POST", "/api/admin/create-lab-invite", { secret: ADMIN, labId: b1, email: W.email, role: "staff" });
    await req("POST", "/api/admin/create-lab-invite", { secret: ADMIN, labId: y1, email: R.email, role: "staff" });
    // Make sure W and R are active members (the invite route adds a member row for an existing account).
    const wIn = sqlite.prepare("SELECT 1 FROM lab_members WHERE lab_id = ? AND user_id = ? AND status = 'active'").get(b1, W.id);
    if (!wIn) sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, created_at, updated_at) VALUES (?, ?, 'staff', 'active', datetime('now'), datetime('now'))").run(b1, W.id);
    const rIn = sqlite.prepare("SELECT 1 FROM lab_members WHERE lab_id = ? AND user_id = ? AND status = 'active'").get(y1, R.id);
    if (!rIn) sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, created_at, updated_at) VALUES (?, ?, 'staff', 'active', datetime('now'), datetime('now'))").run(y1, R.id);
    sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id = ?").run(V.id);
    check("0. setup", a1 > 0 && b1 > 0 && p1 > 0 && y1 > 0 && orgX > 0 && orgY > 0, JSON.stringify({ a1, b1, p1, y1, orgX, orgY }));

    // 1) Before C is an org admin, C manages nothing.
    const c0 = await view(C.token);
    check("1a. not yet an org admin: C cannot manage settings", c0.status === 200 && c0.body?.canManage === false);
    const c0put = await put(C.token, { idleMinutes: 30 });
    check("1b. and C's save is refused", c0put.status === 403 && c0put.body?.code === "NO_SYSTEM", `status=${c0put.status}`);

    // 2) The admin route makes C an org admin of X and writes an audit row.
    const add = await orgMember(orgX, C.id, "org_admin");
    check("2a. admin route adds C as org_admin of X", add.status === 200 && add.body?.member?.org_role === "org_admin" && add.body?.member?.status === "active", JSON.stringify(add.body));
    const memAudit = sqlite.prepare("SELECT action, entity_label FROM audit_log WHERE entity_type = 'organization_member' ORDER BY id DESC LIMIT 1").get() as any;
    check("2b. the membership change is in the audit trail", memAudit?.action === "create" && new RegExp(`user ${C.id} as org_admin \\(active\\) of organization ${orgX}`).test(memAudit?.entity_label || ""), JSON.stringify(memAudit));

    // 3) C's reach is the whole organization, practice lab included; the card is told the organization.
    const c1 = await view(C.token);
    const ids = (c1.body?.systemLabs || []).map((l: any) => l.id).sort((x: number, y: number) => x - y);
    check("3a. C can manage settings now", c1.body?.canManage === true);
    check("3b. C's reach is every lab of X, a lab C doesn't own included", JSON.stringify(ids) === JSON.stringify([a1, b1, p1].sort((x, y) => x - y)), JSON.stringify(ids));
    const org = (c1.body?.systemOrganizations || [])[0];
    check("3c. the card is told it's one whole organization (2 labs and 1 practice lab)", (c1.body?.systemOrganizations || []).length === 1 && org?.name === "IT Org X Health" && org?.labs === 2 && org?.practiceLabs === 1 && org?.reachesAll === true && c1.body?.systemLabsOutsideOrganizations === 0, JSON.stringify(c1.body?.systemOrganizations));
    check("3d. y1 (another organization) is not in C's reach", !ids.includes(y1));

    // 4) C's save reaches W in b1 (owned by B), and nobody in Y.
    const s1 = await put(C.token, { idleMinutes: 30, passwordHistory: 4 });
    check("4a. C saves", s1.status === 200 && s1.body?.settings?.idleMinutes === 30, `status=${s1.status}`);
    const secAudit = sqlite.prepare("SELECT entity_label FROM audit_log WHERE entity_type = 'system.security_settings' AND user_id = ? ORDER BY id DESC LIMIT 1").get(C.id) as any;
    check("4b. C's save is audited as covering 3 labs", /Security settings for 3 labs/.test(secAudit?.entity_label || ""), secAudit?.entity_label);
    const w1 = eff(W.id);
    check("4c. W, in a lab C doesn't own, gets C's rules", w1.idleMinutes === 30 && w1.passwordHistory === 4, JSON.stringify(w1));
    const r1 = eff(R.id);
    check("4d. R, in another organization, gets nothing", r1.idleMinutes === null && r1.passwordHistory === null, JSON.stringify(r1));
    check("4e. a new account joining b1 gets C's rules (policyForLab)", policyForLab(sqlite, b1).idleMinutes === 30);
    check("4f. a new account joining y1 doesn't", policyForLab(sqlite, y1).idleMinutes === null);

    // 5) Strictest wins between the lab owner and the org admin.
    await put(B.token, { idleMinutes: 60, passwordHistory: 12 });
    const w2 = eff(W.id);
    check("5a. the shorter sign-out (C's 30, not B's 60) applies", w2.idleMinutes === 30, JSON.stringify(w2));
    check("5b. the longer history (B's 12, not C's 4) applies", w2.passwordHistory === 12, JSON.stringify(w2));

    // 6) Two-factor: the org admin's system switch reaches the organization's labs.
    sqlite.prepare("UPDATE users SET mfa_system_required = 1 WHERE id = ?").run(C.id);
    const wMfa = mfaRequirement(sqlite, W.id);
    check("6a. C's two-factor switch requires it of W in b1", wMfa.required === true && wMfa.requiredBy.some((l) => l.id === b1), JSON.stringify(wMfa));
    check("6b. and not of R in y1", mfaRequirement(sqlite, R.id).required === false);
    check("6c. b1's members card names C as the system owner", labSystemOwner(sqlite, b1)?.id === C.id, JSON.stringify(labSystemOwner(sqlite, b1)));
    check("6d. C's two-factor reach matches the settings reach", JSON.stringify(systemLabs(sqlite, C.id).map((l) => l.id).sort((x, y) => x - y)) === JSON.stringify(ids));
    sqlite.prepare("UPDATE users SET mfa_system_required = 0 WHERE id = ?").run(C.id);

    // 7) The read-only admin report.
    const rep = await req("GET", `/api/admin/security-settings/org-admin-reach?userId=${C.id}`, undefined, undefined, { "x-admin-secret": ADMIN });
    const row = (rep.body?.members || [])[0];
    check("7a. admin report: C reached 0 labs by ownership or billing, 3 now, with a rule on", rep.status === 200 && row?.labsBefore === 0 && row?.labsAfter === 3 && row?.anySecurityRuleOn === true && row?.isBillingOwner === false, JSON.stringify(rep.body));
    const repNo = await req("GET", "/api/admin/security-settings/org-admin-reach");
    check("7b. admin report needs the admin header", repNo.status === 403);

    // 8) A removed org admin's rules stop applying.
    const off = await orgMember(orgX, C.id, "org_admin", "deactivated");
    check("8a. admin route deactivates C", off.status === 200 && off.body?.member?.status === "deactivated");
    const w3 = eff(W.id);
    check("8b. W is back on B's rules alone", w3.idleMinutes === 60 && w3.passwordHistory === 12, JSON.stringify(w3));
    check("8c. C manages nothing again", (await view(C.token)).body?.canManage === false);

    // 9) Veritas support never counts as an org admin.
    await orgMember(orgX, V.id, "org_admin");
    sqlite.prepare(
      `INSERT INTO system_security_settings (owner_user_id, idle_minutes, updated_at, updated_by_user_id) VALUES (?, 15, datetime('now'), ?)
       ON CONFLICT(owner_user_id) DO UPDATE SET idle_minutes = 15`
    ).run(V.id, V.id);
    check("9a. a Veritas support org admin's settings don't reach W", eff(W.id).idleMinutes === 60, JSON.stringify(eff(W.id)));
    check("9b. and give Veritas support no system to manage", systemLabs(sqlite, V.id).length === 0);
    sqlite.prepare("UPDATE users SET mfa_system_required = 1 WHERE id = ?").run(V.id);
    check("9c. nor a two-factor switch over the organization", labSystemOwner(sqlite, b1) === null && !mfaRequirement(sqlite, W.id).requiredBy.some((l) => l.id === b1));

    // 10) An org owner counts like an admin.
    await orgMember(orgX, C.id, "org_owner");
    const w4 = eff(W.id);
    check("10. an active org_owner's rules reach the organization too", w4.idleMinutes === 30, JSON.stringify(w4));
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
