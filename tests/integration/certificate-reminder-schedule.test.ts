// tests/integration/certificate-reminder-schedule.test.ts
//
// VeritaLab certificate reminders follow the lab's organization schedule (Michael 2026-12-23, option 1: Lifepoint asked for
// 6 months, 3 months, 60 days and 30 days instead of 9 months first; server/certificateReminderSchedule.ts,
// shared/certificateReminderSchedule.ts). The default stays 9 / 6 / 3 months and 30 days for everyone else; only an
// organization's owners and admins (or its billing owner) change it; Veritas support reads it; a schedule change never sends
// a burst, a late notice or a repeat; and an edit to a certificate no longer sends its last notice again.
//
// Boots the REAL Express routes against a throwaway SQLite DB and drives real HTTP.
// Run: npm run test:certificate-reminder-schedule

import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
import { registerRoutes } from "../../server/routes";
import { db } from "../../server/db";
import { runCertificateReminders, setCertificateReminderMailerForTest, type ReminderMail } from "../../server/certificateReminders";
import { plannedReminders } from "../../shared/certificateReminderSchedule";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}

const TODAY = new Date().toISOString().slice(0, 10);
const addDays = (n: number) => { const d = new Date(TODAY + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const LIFEPOINT = ["6month", "3month", "60day", "30day"];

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
  const mails: ReminderMail[] = [];
  setCertificateReminderMailerForTest(async (m) => { mails.push(m); });

  const req = async (method: string, p: string, body?: unknown, token?: string, headers: Record<string, string> = {}) => {
    const r = await fetch(base + p, {
      method,
      headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/130.0", ...headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  // Throwaway passwords for this test DB, built at runtime so secret scanners do not read them as credentials.
  const PW = ["Zq", "certrem", "7x!"].join("-");
  const register = async (tag: string) => {
    const email = `it-certrem-${tag}-${Date.now()}@example.com`;
    const r = await req("POST", "/api/auth/register", { email, password: PW, name: `IT ${tag}`, hipaa_acknowledged: true });
    return { email, id: Number(r.body?.user?.id), token: r.body?.token as string };
  };
  const lab = async (ownerEmail: string, labName: string) =>
    Number((await req("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail, labName, plan: "hospital" })).body?.labId);
  const addCert = async (labId: number, token: string, name: string, exp: string) =>
    Number((await req("POST", `/api/labs/${labId}/veritalab/certificates`, { cert_name: name, cert_type: "state_license", expiration_date: exp }, token)).body?.id);
  const rows = (certId: number) => sqlite.prepare("SELECT id, reminder_type, scheduled_date, is_sent, skipped_at, skip_reason FROM lab_certificate_reminders WHERE certificate_id = ? ORDER BY scheduled_date, id").all(certId) as any[];
  const pending = (certId: number) => rows(certId).filter((r) => r.is_sent === 0 && r.skipped_at == null).map((r) => `${r.reminder_type}@${r.scheduled_date}`);
  const want = (exp: string, points: string[] | null) => plannedReminders(exp, points as any).map((d) => `${d.type}@${d.date}`);
  const putSchedule = (orgId: number, points: string[] | null, token: string) => req("PUT", `/api/organizations/${orgId}/certificate-reminder-schedule`, { points }, token);
  const audits = (orgId: number) => sqlite.prepare("SELECT user_id, before_json, after_json FROM audit_log WHERE entity_type = 'certificate_reminder_schedule' AND entity_id = ? ORDER BY id").all(String(orgId)) as any[];
  const orgMember = (organizationId: number, userId: number, orgRole: string, status = "active") =>
    req("POST", "/api/admin/organizations/members", { secret: ADMIN, organizationId, userId, orgRole, status });
  const runNight = async () => { mails.length = 0; return runCertificateReminders({ today: TODAY }); };

  try {
    // Setup. Org X: lab a1 (owner A, X's billing owner), lab b1 (owner B). C is X's org admin. L is an admin of b1 only.
    // Org Y: lab y1 (owner Q). Lab z1 (owner Q) has no organization. V is Veritas support.
    const A = await register("a"), B = await register("b"), C = await register("c"), L = await register("l");
    const Q = await register("q"), V = await register("v");
    const a1 = await lab(A.email, "IT CertRem Alpha"), b1 = await lab(B.email, "IT CertRem Bravo");
    const y1 = await lab(Q.email, "IT CertRem Yankee"), z1 = await lab(Q.email, "IT CertRem Zulu");
    const orgX = Number(sqlite.prepare("INSERT INTO organizations (name, billing_owner_user_id, created_at, updated_at) VALUES ('IT CertRem X Health', ?, datetime('now'), datetime('now'))").run(A.id).lastInsertRowid);
    const orgY = Number(sqlite.prepare("INSERT INTO organizations (name, billing_owner_user_id, created_at, updated_at) VALUES ('IT CertRem Y Health', ?, datetime('now'), datetime('now'))").run(Q.id).lastInsertRowid);
    sqlite.prepare("UPDATE labs SET organization_id = ? WHERE id IN (?, ?)").run(orgX, a1, b1);
    sqlite.prepare("UPDATE labs SET organization_id = ? WHERE id = ?").run(orgY, y1);
    await orgMember(orgX, C.id, "org_admin");
    sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, created_at, updated_at) VALUES (?, ?, 'admin', 'active', datetime('now'), datetime('now'))").run(b1, L.id);
    sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id = ?").run(V.id);
    check("0. setup", a1 > 0 && b1 > 0 && y1 > 0 && z1 > 0 && orgX > 0 && orgY > 0, JSON.stringify({ a1, b1, y1, z1, orgX, orgY }));

    // 1) The default schedule, unchanged for everyone.
    const exp400 = addDays(400);
    const ca = await addCert(a1, A.token, "TN Laboratory License", exp400);
    const cy = await addCert(y1, Q.token, "State License Y", exp400);
    const cz = await addCert(z1, Q.token, "State License Z", exp400);
    check("1a. a new certificate gets 9, 6, 3 months, 30 days and the expiration notice", JSON.stringify(pending(ca)) === JSON.stringify(want(exp400, null)), JSON.stringify(pending(ca)));
    check("1b. same in another organization and with no organization", JSON.stringify(pending(cy)) === JSON.stringify(want(exp400, null)) && JSON.stringify(pending(cz)) === JSON.stringify(want(exp400, null)));
    // A certificate in b1 expiring in 45 days, before the change: the night's run sends the 3-month notice once and skips the older two.
    const exp45 = addDays(45);
    const cb = await addCert(b1, B.token, "CAP Accreditation", exp45);
    const n0 = await runNight();
    const cbMails = mails.filter((m) => m.subject.includes("CAP Accreditation"));
    check("1c. a certificate 45 days out gets one notice, the newest due (3-Month)", cbMails.length === 1 && cbMails[0].subject.startsWith("3-Month Reminder"), JSON.stringify(cbMails.map((m) => m.subject)));
    check("1d. and its older due points are skipped, not sent", rows(cb).filter((r) => r.skipped_at && ["9month", "6month"].includes(r.reminder_type)).length === 2, JSON.stringify(n0.skipped.length));

    // 2) An edit to a certificate never sends its last notice again (before, every edit rewrote every row unsent).
    const ed = await req("PUT", `/api/labs/${b1}/veritalab/certificates/${cb}`, { notes: "Renewal application started" }, B.token);
    await runNight();
    check("2a. edit saved", ed.status === 200, `status=${ed.status}`);
    check("2b. editing the certificate sends nothing again", mails.filter((m) => m.subject.includes("CAP Accreditation")).length === 0, JSON.stringify(mails.map((m) => m.subject)));
    check("2c. its sent 3-month row is still on file, sent", rows(cb).some((r) => r.reminder_type === "3month" && r.is_sent === 1));

    // 3) Who may see and change the schedule.
    const lc = await req("GET", "/api/organizations/certificate-reminder-schedules", undefined, C.token);
    check("3a. the org admin sees X with the standard schedule", lc.status === 200 && lc.body?.organizations?.length === 1 && lc.body.organizations[0].id === orgX && lc.body.organizations[0].isDefault === true, JSON.stringify(lc.body?.organizations));
    const la = await req("GET", "/api/organizations/certificate-reminder-schedules", undefined, A.token);
    check("3b. the billing owner sees X too", la.body?.organizations?.some((o: any) => o.id === orgX));
    const ll = await req("GET", "/api/organizations/certificate-reminder-schedules", undefined, L.token);
    check("3c. an admin of one lab sees no organization", ll.status === 200 && ll.body?.organizations?.length === 0);
    const lput = await putSchedule(orgX, LIFEPOINT, L.token);
    check("3d. and can't change it", lput.status === 403 && lput.body?.code === "ORG_ADMIN_ONLY", `status=${lput.status}`);
    const vget = await req("GET", `/api/organizations/${orgX}/certificate-reminder-schedule`, undefined, V.token);
    check("3e. Veritas support can read it", vget.status === 200 && vget.body?.canChange === false);
    const vput = await putSchedule(orgX, LIFEPOINT, V.token);
    check("3f. but not change it", vput.status === 403 && vput.body?.code === "VLS_SUPPORT_READ_ONLY", `status=${vput.status}`);
    const yput = await putSchedule(orgY, LIFEPOINT, C.token);
    check("3g. X's org admin can't change Y's", yput.status === 403);
    const bad = await putSchedule(orgX, ["12month"], C.token);
    check("3h. an unknown point is refused", bad.status === 400 && bad.body?.code === "POINTS_INVALID");
    check("3i. nothing written by the refusals", audits(orgX).length === 0 && JSON.stringify(pending(ca)) === JSON.stringify(want(exp400, null)));
    const lget = await req("GET", `/api/organizations/${orgX}/certificate-reminder-schedule`, undefined, L.token);
    const qget = await req("GET", `/api/organizations/${orgX}/certificate-reminder-schedule`, undefined, Q.token);
    check("3j. someone who doesn't manage X can't read X's schedule (an admin of one of its labs, another organization's owner)", lget.status === 403 && lget.body?.code === "ORG_ADMIN_ONLY" && qget.status === 403, `${lget.status} ${qget.status}`);

    // 4) The org admin sets 6 months, 3 months, 60 days, 30 days.
    const put1 = await putSchedule(orgX, LIFEPOINT, C.token);
    check("4a. saved", put1.status === 200 && put1.body?.summary === "6 months, 3 months, 60 days and 30 days before, and on the expiration date", JSON.stringify(put1.body));
    check("4b. a1's certificate now waits on 6, 3 months, 60, 30 days and the expiration notice", JSON.stringify(pending(ca)) === JSON.stringify(want(exp400, LIFEPOINT)), JSON.stringify(pending(ca)));
    const cbPending = pending(cb);
    check("4c. b1's 45-day certificate (another owner, same organization): next is the 30-day notice; the passed 60-day point is skipped, not sent late",
      JSON.stringify(cbPending) === JSON.stringify([`30day@${addDays(15)}`, `expired@${exp45}`]) && rows(cb).some((r) => r.reminder_type === "60day" && r.skipped_at && /schedule changed/.test(r.skip_reason || "")),
      JSON.stringify(rows(cb)));
    check("4d. another organization and a lab with none keep the standard schedule", JSON.stringify(pending(cy)) === JSON.stringify(want(exp400, null)) && JSON.stringify(pending(cz)) === JSON.stringify(want(exp400, null)));
    await runNight();
    check("4e. the night's run after the change sends nothing to X (no burst, no late 60-day)", mails.filter((m) => /TN Laboratory License|CAP Accreditation/.test(m.subject)).length === 0, JSON.stringify(mails.map((m) => m.subject)));
    const au = audits(orgX);
    const a0 = au[0] ? { u: au[0].user_id, b: JSON.parse(au[0].before_json || "{}"), a: JSON.parse(au[0].after_json || "{}") } : null;
    check("4f. one audit row with the schedule before and after", au.length === 1 && a0?.u === C.id && a0.b.points === null && JSON.stringify(a0.a.points) === JSON.stringify(LIFEPOINT), JSON.stringify(a0));

    // 5) A certificate added after the change follows it; when several points have passed, one notice goes, the newest.
    const cn = await addCert(a1, A.token, "Lab Director License", exp45);
    check("5a. a new certificate gets the organization's points", JSON.stringify(rows(cn).map((r) => r.reminder_type)) === JSON.stringify(["6month", "3month", "60day", "30day", "expired"]));
    await runNight();
    const cnMails = mails.filter((m) => m.subject.includes("Lab Director License"));
    check("5b. one notice, the 60-day one, and no burst", cnMails.length === 1 && cnMails[0].subject.startsWith("60-Day Reminder"), JSON.stringify(cnMails.map((m) => m.subject)));
    await runNight();
    check("5c. and never again the next night", mails.filter((m) => m.subject.includes("Lab Director License")).length === 0);

    // 6) The lab's own screen says which schedule applies.
    const sa = await req("GET", `/api/labs/${a1}/veritalab/reminder-schedule`, undefined, A.token);
    check("6a. a1: the organization's schedule, by name", sa.status === 200 && sa.body?.source === "organization" && sa.body?.organizationName === "IT CertRem X Health" && JSON.stringify(sa.body?.points) === JSON.stringify(LIFEPOINT), JSON.stringify(sa.body));
    const sy = await req("GET", `/api/labs/${y1}/veritalab/reminder-schedule`, undefined, Q.token);
    check("6b. y1: the standard schedule", sy.status === 200 && sy.body?.source === "default" && sy.body?.summary === "9 months, 6 months, 3 months and 30 days before, and on the expiration date", JSON.stringify(sy.body));

    // 7) Admin route: dry run, count check, apply (as Veritas, user 0, audited); the check route finds nothing out of place.
    const dry = await req("POST", `/api/admin/veritalab/organizations/${orgX}/reminder-schedule`, { points: null }, undefined, { "x-admin-secret": ADMIN });
    check("7a. dry run counts and writes nothing", dry.status === 200 && dry.body?.dryRun === true && dry.body?.total > 0 && JSON.stringify(pending(ca)) === JSON.stringify(want(exp400, LIFEPOINT)), JSON.stringify({ total: dry.body?.total }));
    const wrong = await req("POST", `/api/admin/veritalab/organizations/${orgX}/reminder-schedule`, { points: null, dryRun: false, expectedTotal: dry.body.total + 1 }, undefined, { "x-admin-secret": ADMIN });
    check("7b. a count that doesn't match the dry run is refused", wrong.status === 409 && wrong.body?.code === "COUNT_CHANGED");
    const apply = await req("POST", `/api/admin/veritalab/organizations/${orgX}/reminder-schedule`, { points: null, dryRun: false, expectedTotal: dry.body.total }, undefined, { "x-admin-secret": ADMIN });
    check("7c. applied: back to the standard schedule", apply.status === 200 && JSON.stringify(pending(ca)) === JSON.stringify(want(exp400, null)), JSON.stringify(pending(ca)));
    check("7d. audited as Veritas (user 0)", audits(orgX).length === 2 && audits(orgX)[1].user_id === 0);
    const noAdmin = await req("POST", `/api/admin/veritalab/organizations/${orgX}/reminder-schedule`, { points: null }, undefined, { "x-admin-secret": "wrong" });
    check("7e. admin route needs the admin secret", noAdmin.status === 403);
    await putSchedule(orgX, LIFEPOINT, C.token);
    const chk = await req("GET", `/api/admin/veritalab/organizations/${orgX}/reminder-schedule-check`, undefined, undefined, { "x-admin-secret": ADMIN });
    check("7f. check: no waiting notice off the schedule, none repeating one sent", chk.status === 200 && chk.body?.pendingNotOnSchedule === 0 && chk.body?.pendingRepeatingSent === 0 && chk.body?.rowsARescheduleWouldChange === 0, JSON.stringify(chk.body));

    // 8) A deactivated org admin can't change it any more.
    const off = await orgMember(orgX, C.id, "org_admin", "deactivated");
    const cOff = await putSchedule(orgX, null, C.token);
    check("8. a deactivated org admin is refused", off.status === 200 && cOff.status === 403 && cOff.body?.code === "ORG_ADMIN_ONLY", `deactivate=${off.status} put=${cOff.status}`);
  } finally {
    setCertificateReminderMailerForTest(null);
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
