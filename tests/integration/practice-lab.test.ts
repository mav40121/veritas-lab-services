// tests/integration/practice-lab.test.ts
//
// The practice lab (Michael Q107 = 1, 2026-12-22; server/practiceLab.ts): a training lab inside a system's organization,
// fenced off from everything that reaches past it. Scratch DB, made-up lab names and people.
// This pins:
//   1. GET /api/labs/me lists the practice lab first and marks it; the real labs aren't marked
//   2. the system overview (/api/readiness/rollup) and the API's organization labs leave it out
//   3. invitations into it are refused (PRACTICE_LAB); the same invitation on a real lab isn't refused for that reason
//   4. an email sent while a practice lab's request is running is held, never sent
//   5. a nightly job: a certificate reminder due in the practice lab isn't planned, the real lab's is
//   6. every nightly job server/index.ts starts is known here, and each one that emails reads the practice filter, so a new
//      job can't send from a practice lab unnoticed
//   7. people in the system's real labs reach the practice lab with no invitation: an admin as admin, anyone else with full
//      edit; someone outside the system doesn't; leaving the real labs takes it away; a row made by hand is left alone; the
//      practice lab adds nobody to the seat count
//   8. the account-level seat invite (not lab-scoped, sends through Resend directly) and the reissue route refuse it
// Run: npx tsx tests/integration/practice-lab.test.ts (scratch DB_PATH)

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import { createRequire } from "node:module";
import { Resend } from "resend";
import { registerRoutes } from "../../server/routes";
import { db } from "../../server/db";
import { practiceContext, practiceEmailsHeld } from "../../server/practiceLab";
import { organizationApiLabs } from "../../server/apiKeys";
import { runCertificateReminders } from "../../server/certificateReminders";
import { pooledAdminsWithoutSeat, seatCountGaps } from "../../server/labSeats";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}

// Every module server/index.ts loads for a scheduled job. One that sends email must read the practice filter (NOT_PRACTICE),
// unless it is listed here: alerts that go only to info@, or a module whose emails are sent only from a request (those run
// in practiceContext, so the hold covers them; its scheduled part sends nothing).
const INTERNAL_OR_REQUEST_ONLY: Record<string, string> = {
  backup: "backup alerts to info@",
  certMonitor: "TLS certificate alerts to info@",
  ecfrCliaCheck: "eCFR change alerts to info@",
  phiNightly: "PHI scan alerts to info@",
  veritamapConsistency: "VeritaMap consistency alerts to info@",
  veritamapExemptionGuard: "VeritaMap exemption alerts to info@",
  digestIssues: "the scheduled part only drafts digests; notices are sent from a request",
  routes: "request routes",
};
const SENDS = /emails\.send|readSignMailer|getMailer|Mailer\(\)/;

async function main() {
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";
  const app = express(); app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app); await registerRoutes(server, app);
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address(); const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const call = async (method: string, p: string, body?: unknown, token?: string, labId?: number, admin = false) => {
    const r = await fetch(base + p, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(labId ? { "X-Active-Lab-Id": String(labId) } : {}), ...(admin ? { "x-admin-secret": ADMIN } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let j: any = {}; try { j = await r.json(); } catch { /* not JSON */ }
    return { s: r.status, j };
  };

  try {
    const email = `it-practice-${Date.now()}@example.com`;
    const owner = (await call("POST", "/api/auth/register", { email, password: ["Zq", "prc", "7x!"].join("-"), name: "Morgan Chen", hipaa_acknowledged: true })).j;
    const tk = owner.token;
    const ownerId = Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email) as any).id);
    const prov = await call("POST", "/api/admin/organizations/provision-system", { secret: ADMIN, dryRun: false,
      organization: { name: "Practice Test System", billingOwnerUserId: ownerId, plan: "enterprise", activeSeatPool: 1000, newOrganization: true },
      labs: [{ labName: "Alpha Hospital Lab", cliaNumber: "11D7654381" }, { labName: "Beta Hospital Lab", cliaNumber: "11D7654382" }, { labName: "Practice Lab (not a laboratory record)", cliaNumber: "11D7654383" }] }, undefined, undefined, true);
    const orgId = Number(prov.j.organization?.id);
    const ids = Object.fromEntries((prov.j.labs || []).map((l: any) => [l.cliaNumber, Number(l.labId)]));
    const A = ids["11D7654381"], P = ids["11D7654383"];
    if (!sqlite.prepare("SELECT 1 FROM organization_members WHERE organization_id = ? AND user_id = ? AND status = 'active'").get(orgId, ownerId)) {
      sqlite.prepare("INSERT INTO organization_members (organization_id, user_id, org_role, status, created_at) VALUES (?, ?, 'org_owner', 'active', ?)").run(orgId, ownerId, new Date().toISOString());
    }
    const mark = await call("POST", "/api/admin/update-lab", { secret: ADMIN, labId: P, isPractice: true });
    check("0. fixture: a system of three labs, one marked practice", prov.s === 200 && orgId > 0 && A > 0 && P > 0 && mark.s === 200 && Number((sqlite.prepare("SELECT is_practice FROM labs WHERE id = ?").get(P) as any).is_practice) === 1, `${prov.s} ${JSON.stringify(prov.j).slice(0, 200)} | ${mark.s}`);

    // 1. the lab list
    const me = (await call("GET", "/api/labs/me", undefined, tk)).j;
    const list = (Array.isArray(me) ? me : me.labs || []) as any[];
    check("1. the practice lab is listed first and marked; the real labs aren't", list[0]?.labId === P && list[0]?.isPractice === true && list.filter((m) => m.labId !== P).every((m) => m.isPractice === false),
      JSON.stringify(list.map((m) => [m.labId, m.isPractice])));

    // 2. system views
    const roll = (await call("GET", "/api/readiness/rollup", undefined, tk, A)).j;
    const rollIds = ((Array.isArray(roll) ? roll : roll.labs || []) as any[]).map((r) => Number(r.lab_id));
    const apiIds = organizationApiLabs(sqlite, orgId, () => true).map((l: any) => Number(l.id));
    check("2. the system overview and the API's organization labs leave the practice lab out", rollIds.includes(A) && !rollIds.includes(P) && apiIds.includes(A) && !apiIds.includes(P),
      `rollup ${JSON.stringify(rollIds)} api ${JSON.stringify(apiIds)}`);

    // 3. invitations
    const inv = await call("POST", `/api/labs/${P}/members`, { email: "someone@example.com", role: "editor" }, tk, P);
    const portal = await call("POST", `/api/labs/${P}/staff-portal-invites`, { email: "staff@example.com" }, tk, P);
    const real = await call("POST", `/api/labs/${A}/members`, { email: "someone@example.com", role: "editor" }, tk, A);
    check("3. invitations into the practice lab are refused; the real lab's isn't refused for that reason",
      inv.s === 403 && inv.j.code === "PRACTICE_LAB" && portal.s === 403 && portal.j.code === "PRACTICE_LAB" && real.j.code !== "PRACTICE_LAB",
      `${inv.s}:${inv.j.code} ${portal.s}:${portal.j.code} real ${real.s}:${real.j.code || ""}`);

    // 4. the email hold
    const before = practiceEmailsHeld();
    const heldResult: any = await practiceContext.run({ labId: P }, () => new Resend("re_test_key").emails.send({ from: "x@example.com", to: "y@example.com", subject: "s", html: "<p>h</p>" } as any));
    check("4. an email sent inside a practice lab's request is held and not sent", heldResult?.data?.heldInPracticeLab === true && practiceEmailsHeld() === before + 1, JSON.stringify(heldResult));

    // 5. a nightly job
    const now = new Date().toISOString();
    for (const lab of [A, P]) {
      const cert = Number(sqlite.prepare("INSERT INTO lab_certificates (user_id, lab_id, cert_type, cert_name, cert_number, issuing_body, expiration_date, is_active, created_at, updated_at) VALUES (?, ?, 'clia', 'CLIA Certificate', ?, 'CMS', '2026-01-01', 1, ?, ?)")
        .run(ownerId, lab, `11D76543${lab % 100}`, now, now).lastInsertRowid);
      sqlite.prepare("INSERT INTO lab_certificate_reminders (certificate_id, user_id, reminder_type, scheduled_date, is_sent) VALUES (?, ?, 'expired', '2026-01-01', 0)").run(cert, ownerId);
    }
    const plan = await runCertificateReminders({ today: "2026-12-22", dryRun: true });
    const planned = (plan.toSend || []).map((r: any) => Number(r.lab_id ?? r.labId));
    check("5. a certificate reminder due in the practice lab isn't planned; the real lab's is", planned.includes(A) && !planned.includes(P), JSON.stringify(plan.toSend?.map((r: any) => [r.lab_id ?? r.labId, r.stage ?? r.reminder_type])));

    // 6. every scheduled module that sends email leaves practice labs out
    const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "../..");
    const indexText = fs.readFileSync(path.join(root, "server/index.ts"), "utf8");
    const modules = Array.from(new Set(Array.from(indexText.matchAll(/import\("\.\/(\w+)"\)/g)).map((m) => m[1])));
    const unfenced = modules.filter((m) => {
      const f = path.join(root, "server", `${m}.ts`);
      if (!fs.existsSync(f)) return false;
      const text = fs.readFileSync(f, "utf8");
      return SENDS.test(text) && !/NOT_PRACTICE/.test(text) && !INTERNAL_OR_REQUEST_ONLY[m];
    });
    const fenced = modules.filter((m) => fs.existsSync(path.join(root, "server", `${m}.ts`)) && /NOT_PRACTICE/.test(fs.readFileSync(path.join(root, "server", `${m}.ts`), "utf8")));
    check("6. every scheduled module that sends email leaves practice labs out, or only alerts info@", unfenced.length === 0 && fenced.length >= 13,
      `unfenced ${JSON.stringify(unfenced)} fenced ${fenced.length}`);

    // 7. people in the system's real labs
    const mkUser = async (tag: string) => {
      const em = `it-practice-${tag}-${Date.now()}@example.com`;
      const u = (await call("POST", "/api/auth/register", { email: em, password: ["Zq", "prc", "7x!"].join("-"), name: `Made Up ${tag}`, hipaa_acknowledged: true })).j;
      return { token: u.token, id: Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(em) as any).id) };
    };
    const B = ids["11D7654382"];
    const addMember = (lab: number, user: number, role: string) => sqlite.prepare(
      "INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, '{}', 'active', 0, ?, ?, ?)"
    ).run(lab, user, role, now, now, now);
    const D = await mkUser("dir"), E = await mkUser("tech"), F = await mkUser("outside");
    addMember(A, D.id, "admin");
    addMember(B, E.id, "staff");
    const ownerRowBefore = sqlite.prepare("SELECT role, status, practice_auto FROM lab_members WHERE lab_id = ? AND user_id = ?").get(P, ownerId) as any;
    const listOf = async (tok: string) => { const j = (await call("GET", "/api/labs/me", undefined, tok)).j; return (Array.isArray(j) ? j : j.labs || []) as any[]; };
    const dList = await listOf(D.token);
    const dRow = sqlite.prepare("SELECT role, status, practice_auto, permissions_json FROM lab_members WHERE lab_id = ? AND user_id = ?").get(P, D.id) as any;
    check("7a. a real lab's admin reaches the practice lab with no invitation: listed first, admin, full edit",
      dList[0]?.labId === P && dList[0]?.isPractice === true && dRow?.role === "admin" && dRow?.status === "active" && Number(dRow?.practice_auto) === 1 && /edit_all/.test(dRow?.permissions_json || ""),
      `${JSON.stringify(dList.map((m) => m.labId))} ${JSON.stringify(dRow)}`);
    const opened = await call("GET", `/api/labs/${P}/director-delegations`, undefined, D.token, P);
    check("7b. they can open it", opened.s === 200, `${opened.s}`);
    await listOf(E.token);
    const eRow = sqlite.prepare("SELECT role, practice_auto FROM lab_members WHERE lab_id = ? AND user_id = ?").get(P, E.id) as any;
    await listOf(F.token);
    const fRow = sqlite.prepare("SELECT 1 FROM lab_members WHERE lab_id = ? AND user_id = ?").get(P, F.id);
    check("7c. a member who isn't an admin gets full edit; someone outside the system gets nothing", eRow?.role === "staff" && Number(eRow?.practice_auto) === 1 && !fRow, `${JSON.stringify(eRow)} outside ${!!fRow}`);
    sqlite.prepare("UPDATE lab_members SET status = 'removed' WHERE lab_id = ? AND user_id = ?").run(A, D.id);
    const dList2 = await listOf(D.token);
    const dRow2 = sqlite.prepare("SELECT status FROM lab_members WHERE lab_id = ? AND user_id = ?").get(P, D.id) as any;
    check("7d. leaving the system's real labs takes the practice lab away", dRow2?.status === "removed" && !dList2.some((m) => m.labId === P), `${dRow2?.status} ${JSON.stringify(dList2.map((m) => m.labId))}`);
    const ownerRowAfter = sqlite.prepare("SELECT role, status, practice_auto FROM lab_members WHERE lab_id = ? AND user_id = ?").get(P, ownerId) as any;
    check("7e. a row made by hand (the owner's) is left alone", JSON.stringify(ownerRowAfter) === JSON.stringify(ownerRowBefore), `${JSON.stringify(ownerRowBefore)} -> ${JSON.stringify(ownerRowAfter)}`);
    const G = await mkUser("practiceonly");
    addMember(P, G.id, "admin");
    const counted = pooledAdminsWithoutSeat(sqlite, ownerId, orgId);
    check("7f. an admin only in the practice lab isn't counted for a seat", !counted.has(G.id) && counted.has(E.id) === false, `${JSON.stringify(Array.from(counted.keys()))}`);
    const gaps = seatCountGaps(sqlite);
    check("7g. the seat-gap report leaves the practice lab out", !gaps.labs.some((r) => r.labId === P), `${JSON.stringify(gaps.labs.map((r) => r.labId))}`);

    // 8. the account-level seat invite, viewing the practice lab, and the reissue route are refused; no seat is made
    const seatsBefore = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM user_seats WHERE lab_id = ?").get(P) as any).n);
    const acct = await call("POST", "/api/account/seats", { email: `it-practice-acct-${Date.now()}@example.com`, seatType: "active" }, tk, P);
    const reissue = await call("POST", `/api/labs/${P}/seat-invites/999999/reissue`, {}, tk, P);
    const seatsAfter = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM user_seats WHERE lab_id = ?").get(P) as any).n);
    check("8. the account seat invite and the reissue route refuse the practice lab, and no seat is made",
      acct.s === 403 && acct.j.code === "PRACTICE_LAB" && reissue.s === 403 && reissue.j.code === "PRACTICE_LAB" && seatsAfter === seatsBefore,
      `${acct.s} ${acct.j.code} | ${reissue.s} ${reissue.j.code} | seats ${seatsBefore} -> ${seatsAfter}`);
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
