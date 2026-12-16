// tests/integration/support-flag-own-lab.test.ts
//
// Q40 = 1 (Michael 2026-12-16): on the Saint Francis demo Michael couldn't sign a VeritaCheck study or be linked to his
// own roster entry in his own lab 3, because his login carries the Veritas support flag and a set of checks read the flag
// alone. The flag now counts only where support access is how the person reaches the lab. Boots the REAL routes on a
// scratch DB with made-up people and proves:
//   1. actsAsVlsSupportIn: false in a lab the Veritas account owns or belongs to, true in a lab it only reaches through
//      support, true when no lab is known; never true for an account without the flag
//   2. labOwnedByVlsSupport: true only for a lab a Veritas account owns
//   3. VeritaCheck's signer: in its own lab the Veritas account is judged by the lab's rules (refused as "not director or
//      designee" until named medical director, then signs); in a client lab it doesn't belong to, the support refusal stands
//   4. the roster: in its own lab the Veritas account is listed on the "not on the roster" prompt and can be linked (the
//      real link-login route answers 200 and the row holds its sign-in); in a client lab where it keeps an admin seat it is
//      neither listed nor linkable
// Run: npm run test:support-flag-own-lab
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const SUPPORT_TEXT = "Veritas support sets a laboratory up and never signs for it.";

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { actsAsVlsSupportIn, labOwnedByVlsSupport } = await import("../../server/vlsSupport");
  const { signAs } = await import("../../server/verificationSignatures");
  const { membersNotOnRoster, rosterLinkProblem } = await import("../../server/rosterMembers");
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
  const call = async (method: string, path: string, body: unknown, token?: string, headers: Record<string, string> = {}) => {
    const h: Record<string, string> = { "Content-Type": "application/json", ...headers };
    if (token) h.Authorization = `Bearer ${token}`;
    const r = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let j: any = {}; try { j = JSON.parse(text); } catch { /* not JSON */ }
    return { s: r.status, j, text };
  };
  const mail = (tag: string) => `sfo-${tag}-${stamp}@example.test`;
  const register = async (tag: string, name: string) => {
    const r = await call("POST", "/api/auth/register", { email: mail(tag), password: "Testpass123", name, hipaa_acknowledged: true });
    const id = Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(mail(tag)) as any)?.id);
    return { token: r.j.token as string, id, email: mail(tag) };
  };

  try {
    const VLS = await register("vls", "Made Veritas");
    const CLIENT = await register("client", "Made Clientowner");
    const PLAIN = await register("plain", "Made Plain");
    const provision = async (ownerTag: string, labName: string) =>
      Number((await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: mail(ownerTag), labName, plan: "hospital" })).j.labId);
    const OWN = await provision("vls", "Made-up Veritas Own Lab");
    const CLIENT_MEMBER = await provision("client", "Made-up Client Lab With Veritas Seat");
    const CLIENT_ONLY = await provision("client", "Made-up Client Lab Support Only");
    check("setup: three labs", [OWN, CLIENT_MEMBER, CLIENT_ONLY].every((n) => Number.isInteger(n) && n > 0), JSON.stringify({ OWN, CLIENT_MEMBER, CLIENT_ONLY }));
    sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id = ?").run(VLS.id);
    sqlite.prepare(
      "INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'admin', '{\"mode\":\"edit_all\"}', 'active', 0, ?, ?, ?)"
    ).run(CLIENT_MEMBER, VLS.id, now, now, now);
    sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'admin', '{\"mode\":\"edit_all\"}', 'active', 0, ?, ?, ?)")
      .run(OWN, PLAIN.id, now, now, now);

    // 1. actsAsVlsSupportIn
    check("1a. own lab: the Veritas account acts as itself", actsAsVlsSupportIn(sqlite, VLS.id, OWN) === false);
    check("1b. client lab where it holds a seat: acts as a member (the middleware's line)", actsAsVlsSupportIn(sqlite, VLS.id, CLIENT_MEMBER) === false);
    check("1c. client lab it only reaches through support: support", actsAsVlsSupportIn(sqlite, VLS.id, CLIENT_ONLY) === true);
    check("1d. no lab known: support, as before", actsAsVlsSupportIn(sqlite, VLS.id, null) === true);
    check("1e. an account without the flag is never support", actsAsVlsSupportIn(sqlite, CLIENT.id, CLIENT_ONLY) === false && actsAsVlsSupportIn(sqlite, PLAIN.id, null) === false);

    // 2. labOwnedByVlsSupport
    check("2. only the lab a Veritas account owns counts as its own", labOwnedByVlsSupport(sqlite, OWN) === true && labOwnedByVlsSupport(sqlite, CLIENT_MEMBER) === false && labOwnedByVlsSupport(sqlite, CLIENT_ONLY) === false);

    // 3. VeritaCheck signer
    const own0 = signAs(sqlite, OWN, VLS.id, "moderate" as any);
    check("3a. own lab, not named director: refused by the lab's rule, not as support", own0.canSign === false && own0.reason !== SUPPORT_TEXT, JSON.stringify(own0));
    sqlite.prepare("UPDATE labs SET medical_director_email = ? WHERE id = ?").run(VLS.email, OWN);
    const own1 = signAs(sqlite, OWN, VLS.id, "moderate" as any);
    check("3b. own lab, named medical director: signs as Medical director", own1.canSign === true && own1.label === "Medical director", JSON.stringify(own1));
    const cli = signAs(sqlite, CLIENT_ONLY, VLS.id, "moderate" as any);
    check("3c. client lab reached only through support: the support refusal stands", cli.canSign === false && cli.reason === SUPPORT_TEXT, JSON.stringify(cli));

    // 4. roster prompt and link
    const promptOwn = membersNotOnRoster(sqlite, OWN);
    const promptClient = membersNotOnRoster(sqlite, CLIENT_MEMBER);
    check("4a. own lab: the Veritas account is on the 'not on the roster' prompt", promptOwn.members.some((m: any) => m.userId === VLS.id), JSON.stringify(promptOwn.members.map((m: any) => m.userId)));
    check("4b. client lab where it keeps a seat: not on the prompt", !promptClient.members.some((m: any) => m.userId === VLS.id) && !promptClient.hidden.some((m: any) => m.userId === VLS.id));
    check("4c. own lab: linkable", rosterLinkProblem(sqlite, OWN, VLS.id) === null, JSON.stringify(rosterLinkProblem(sqlite, OWN, VLS.id)));
    check("4d. client lab: not linkable (VLS_SUPPORT_NOT_ROSTER)", rosterLinkProblem(sqlite, CLIENT_MEMBER, VLS.id)?.code === "VLS_SUPPORT_NOT_ROSTER");

    // 4e. the real route: the Veritas owner links their own sign-in to their roster entry in their own lab.
    const H = { "X-Active-Lab-Id": String(OWN) };
    const L = `/api/labs/${OWN}`;
    const labSetup = await call("POST", `${L}/staff/lab`, { labName: "Made-up Veritas Own Lab", cliaNumber: "22D0000412", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, VLS.token, H);
    const emp = await call("POST", `${L}/staff/employees`, { lastName: "Veritas", firstName: "Made", title: "Technical Supervisor", highestComplexity: "M", performsTesting: false, hireDate: "2020-01-01" }, VLS.token, H);
    const empId = Number(emp.j.id);
    const link = await call("POST", `${L}/staff/employees/${empId}/link-login`, { userId: VLS.id }, VLS.token, H);
    const row = sqlite.prepare("SELECT login_user_id FROM staff_employees WHERE id = ?").get(empId) as any;
    check("4e. route: link-login in its own lab answers 200 and the entry holds its sign-in",
      link.s === 200 && Number(row?.login_user_id) === VLS.id, JSON.stringify({ lab: labSetup.s, emp: emp.s, link: link.s, body: link.j, login_user_id: row?.login_user_id }));
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
