// tests/integration/competency-employee-due-emails.test.ts
//
// B16c (owner go 2026-12-03): each person emailed their own competency due dates. Before this, the competency emails went to the
// supervisors, the director and the owner, and a person learned their own dates only by signing in. Boots the REAL routes on a
// scratch database with made-up people, and runs the nightly job against the test email sink (employeeDueMailer swapped, as the
// equipment reminder tests swap equipmentMailer; RESEND_API_KEY is removed, so nothing can reach Resend). Proves:
//   - off by default, and off sends nothing;
//   - on: a person gets one email with exactly their own items in the window (per method, plus non-technical), with dates and a link;
//   - the first notice, the due date, and the weekly repeat while overdue; a rerun the same day sends nothing;
//   - no sign-in, no email (no login, a pending invite, a deactivated seat, an unconfirmed address);
//   - a coworker's name or item never appears in another person's email;
//   - the supervisor digest, escalation and monthly report read exactly as before;
//   - only the owner or an admin changes the setting; Veritas support can't; another lab is refused.
// Run: npm run test:competency-employee-due-emails
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

// Every date is fixed; the job takes the day it runs as todayIso.
const PINNED = "2026-06-15";
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

async function main() {
  delete process.env.RESEND_API_KEY;
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { planCompetencyReminders, readCompetencyReminderConfig, computeCompetencyDue } = await import("../../server/competencyReminders");
  const { employeeDueMailer, planEmployeeDueEmails, runEmployeeDueEmails } = await import("../../server/competencyEmployeeDueEmails");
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
  const call = async (method: string, path: string, body: unknown, token?: string) => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let j: any = {}; try { j = JSON.parse(text); } catch { /* not JSON */ }
    return { s: r.status, j, text };
  };
  const register = async (tag: string) => {
    const email = `ede-${tag}-${stamp}@example.test`;
    const reg = (await call("POST", "/api/auth/register", { email, password: "Testpass123", name: `Made Up ${tag}`, hipaa_acknowledged: true })).j;
    return { email, token: reg.token as string, id: Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email) as any).id) };
  };

  // The test email sink: every message the job would send lands here.
  const sink: Array<{ to: string; subject: string; text: string; html: string }> = [];
  const realReady = employeeDueMailer.ready, realSend = employeeDueMailer.send;
  employeeDueMailer.ready = () => true;
  employeeDueMailer.send = async (m) => { sink.push(m); };
  const run = async (today: string) => { const before = sink.length; const r = await runEmployeeDueEmails({ labId, todayIso: today }); return { r, mail: sink.slice(before) }; };
  let labId = 0;

  try {
    const OWNER = await register("owner"), OTHER = await register("other"), ADMINUSER = await register("admin"), SUPPORT = await register("support");
    const EDITOR = await register("editor"), VIEWER = await register("viewer"), COMPEDIT = await register("compedit");
    const ANN = await register("annika"), ZED = await register("zebulon"), LOU = await register("lou"), QUINN = await register("quinn"), UMA = await register("uma");
    const provision = async (email: string, labName: string) => Number((await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName, plan: "hospital" })).j.labId);
    labId = await provision(OWNER.email, "Made-up Due Email Lab");
    const sister = await provision(OWNER.email, "Made-up Sister Lab"), lab2 = await provision(OTHER.email, "Made-up Other Lab");
    const L = `/api/labs/${labId}`, LS = `/api/labs/${sister}`, L2 = `/api/labs/${lab2}`;
    const SET = `${L}/competency/employee-due-emails`;
    await call("POST", `${L}/staff/lab`, { labName: "Made-up Due Email Lab", cliaNumber: "11D7654391", accreditationBody: "CLIA_ONLY", complexity: "high" }, OWNER.token);
    const person = async (last: string, first: string) => Number((await call("POST", `${L}/staff/employees`, { lastName: last, firstName: first, title: "Made-up Tech", highestComplexity: "H", performsTesting: true, hireDate: "2019-03-01" }, OWNER.token)).j.id);
    const member = (lab: number, userId: number, role = "staff") => sqlite.prepare(`INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, '{}', 'active', 1, ?, ?, ?)`).run(lab, userId, role, now, now, now);
    const seat = (lab: number, u: { id: number | null; email: string }, type: string, perms: string, rosterId: number | null, status = "active") => sqlite.prepare(
      `INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(OWNER.id, u.email, u.id, now, u.id ? now : null, status, perms, `ede-${u.email}-${lab}-${stamp}`, lab, type, rosterId);
    const schedule = (emp: number, sixMonthDue: string) => sqlite.prepare(
      "INSERT INTO staff_competency_schedules (employee_id, lab_id, initial_completed_at, six_month_due_at) VALUES (?, (SELECT lab_id FROM staff_employees WHERE id = ?), '2025-12-01', ?)"
    ).run(emp, emp, sixMonthDue);
    const setting = () => sqlite.prepare("SELECT competency_employee_emails AS e, competency_employee_lead_days AS d FROM labs WHERE id = ?").get(labId) as any;

    // People. Annika and Zebulon are Staff logins; Lou's editor login is linked to his roster row; the rest can't sign in.
    const annStaff = await person("Self", "Annika"), zedStaff = await person("Coworker", "Zebulon"), louStaff = await person("Linked", "Lou");
    const niaStaff = await person("Nosign", "Nia"), pamStaff = await person("Pending", "Pam"), quinnStaff = await person("Deactivated", "Quinn"), umaStaff = await person("Unconfirmed", "Uma");
    member(labId, ANN.id); seat(labId, ANN, "staff_portal", '{"mode":"view_all"}', annStaff);
    member(labId, ZED.id); seat(labId, ZED, "staff_portal", '{"mode":"view_all"}', zedStaff);
    member(labId, LOU.id); seat(labId, LOU, "active", '{"mode":"edit_all"}', null);
    sqlite.prepare("UPDATE staff_employees SET login_user_id = ? WHERE id = ?").run(LOU.id, louStaff);
    seat(labId, { id: null, email: `ede-pam-${stamp}@example.test` }, "staff_portal", '{"mode":"view_all"}', pamStaff, "pending");
    member(labId, QUINN.id); seat(labId, QUINN, "staff_portal", '{"mode":"view_all"}', quinnStaff, "deactivated");
    member(labId, UMA.id); seat(labId, UMA, "staff_portal", '{"mode":"view_all"}', umaStaff);
    sqlite.prepare("UPDATE users SET email_verification_pending = 1 WHERE id = ?").run(UMA.id);
    member(labId, ADMINUSER.id, "admin");
    member(labId, EDITOR.id); seat(labId, EDITOR, "active", '{"mode":"edit_all"}', null);
    member(labId, VIEWER.id); seat(labId, VIEWER, "view_only", '{"mode":"view_all"}', null);
    member(labId, COMPEDIT.id); seat(labId, COMPEDIT, "staff_portal", '{"mode":"view_all","overrides":{"veritacomp":"edit"}}', null);

    // Technical: Annika on two methods (one due in 30 days, one 10 days overdue), Zebulon on a third (14 days overdue).
    const mapId = (await call("POST", `${L}/veritamap/maps`, { name: "Core" }, OWNER.token)).j.id;
    await call("POST", `/api/admin/veritamap/seed-map?secret=${ADMIN}`, { mapId, defaultActive: 1, instruments: [
      { name: "Made-up Analyzer One", category: "Chemistry", tests: [{ analyte: "Sodium", specialty: "Routine Chemistry", complexity: "MODERATE", active: 1 }] },
      { name: "Made-up Analyzer Two", category: "Hematology", tests: [{ analyte: "Sed Rate", specialty: "Hematology", complexity: "MODERATE", active: 1 }] },
      { name: "Made-up Analyzer Three", category: "Coagulation", tests: [{ analyte: "PT", specialty: "Hematology", complexity: "MODERATE", active: 1 }] },
    ] });
    const inst = (n: string) => (sqlite.prepare("SELECT id FROM veritamap_instruments WHERE instrument_name = ? AND map_id = ?").get(n, mapId) as any).id as number;
    const ONE = inst("Made-up Analyzer One"), TWO = inst("Made-up Analyzer Two"), THREE = inst("Made-up Analyzer Three");
    const assign = (emp: number, i: number) => sqlite.prepare("INSERT INTO staff_employee_instruments (employee_id, instrument_id, created_at) VALUES (?, ?, ?)").run(emp, i, now);
    const signInitial = (emp: number, i: number, date: string) => sqlite.prepare(
      `INSERT INTO competency_method_signoffs (lab_id, staff_employee_id, instrument_id, milestone, signed_date, signer_name, signer_role, complexity, determination, created_at) VALUES (?, ?, ?, 'initial', ?, 'Casey Tate', 'TC', 'MODERATE', 'pass', ?)`
    ).run(labId, emp, i, date, now);
    assign(annStaff, ONE); assign(annStaff, TWO); assign(zedStaff, THREE);
    signInitial(annStaff, ONE, "2026-01-15"); signInitial(annStaff, TWO, "2025-12-05"); signInitial(zedStaff, THREE, "2025-12-01");
    // Record-level dates: Lou 45 days out; the four who can't sign in, all overdue.
    schedule(louStaff, addDays(PINNED, 45));
    for (const e of [niaStaff, pamStaff, quinnStaff, umaStaff]) schedule(e, "2026-06-01");

    // Non-technical, every 12 months: Annika due in 20 days, Zebulon in 5.
    sqlite.prepare("UPDATE labs SET competency_nontechnical_months = 12 WHERE id = ?").run(labId);
    const safety = Number((await call("POST", `${L}/competency/programs`, { name: "Made-up Safety", department: "Core", type: "nontechnical", checklistItems: [{ description: "Made-up item" }] }, OWNER.token)).j.id);
    const comp = (staffId: number, name: string) => Number(sqlite.prepare("INSERT INTO competency_employees (user_id, lab_id, name, title, hire_date, status, staff_employee_id, created_at) VALUES (?, ?, ?, 'Made-up Tech', '2019-03-01', 'active', ?, ?)").run(OWNER.id, labId, name, staffId, now).lastInsertRowid);
    const record = (programId: number, employeeId: number, date: string) => sqlite.prepare(
      `INSERT INTO competency_assessments (program_id, employee_id, assessment_type, assessment_date, evaluator_name, status, locked, completion_date, competency_type, created_at) VALUES (?, ?, 'annual', ?, 'Made Up Evaluator', 'pass', 1, ?, 'nontechnical', ?)`
    ).run(programId, employeeId, date, date, now);
    record(safety, comp(annStaff, "Annika Self"), "2025-07-05");
    record(safety, comp(zedStaff, "Zebulon Coworker"), "2025-06-20");
    check("0. setup: a lab, people, methods, a non-technical program", [labId, sister, lab2, mapId, ONE, TWO, THREE, safety].every((n) => Number(n) > 0));

    const supervisorPlan = () => JSON.stringify(planCompetencyReminders(sqlite, labId, { ...readCompetencyReminderConfig(sqlite, labId), enabled: true, supervisor_recipients: [{ email: "made-up-supervisor@example.test" }], escalation_recipients: [{ email: "made-up-director@example.test" }] }, PINNED));
    const supervisorBefore = supervisorPlan();
    const digestBefore = JSON.stringify(computeCompetencyDue(sqlite, labId, PINNED));

    // ── 1. Off by default; the gap before this ──────────────────────────────
    const cols = (sqlite.prepare("PRAGMA table_info(labs)").all() as any[]).map((c) => c.name);
    check("1a. two columns on labs, empty on a new lab", cols.includes("competency_employee_emails") && cols.includes("competency_employee_lead_days") && setting().e === null && setting().d === null);
    const first = await call("GET", SET, undefined, OWNER.token);
    check("1b. the owner reads off, first notice 30 days, and may change it", first.s === 200 && first.j.enabled === false && first.j.leadDays === 30 && first.j.canEdit === true && first.j.leadChoices.join() === "30,60,90", first.text);
    check("1c. the owner sees who can be emailed, as counts", first.j.reach?.people === 7 && first.j.reach?.withSignIn === 3 && first.j.reach?.noSignIn === 4, JSON.stringify(first.j.reach));
    const offRun = await run(PINNED);
    check("1d. off: the job sends nothing and logs nothing", offRun.mail.length === 0 && offRun.r.labs === 0 && Number((sqlite.prepare("SELECT COUNT(*) AS n FROM competency_reminder_log WHERE kind = 'employee'").get() as any).n) === 0, JSON.stringify(offRun.r));
    const allPlanned = JSON.parse(supervisorBefore) as any[];
    check("1e. the gap: before this, the competency emails went to supervisors, the director and the owner, never to Annika",
      allPlanned.length === 3 && allPlanned.every((p) => !p.recipients.some((r: any) => r.email === ANN.email)) && allPlanned[0].items.some((i: any) => i.employeeId === annStaff), JSON.stringify(allPlanned.map((p) => p.recipients)));

    // ── 2. Who may change it ─────────────────────────────────────────────────
    for (const [name, u] of [["an editor with edit on everything", EDITOR], ["a view-only seat", VIEWER], ["a Staff login", ANN], ["a Staff seat with edit on VeritaComp", COMPEDIT]] as const) {
      const r = await call("PUT", SET, { enabled: true }, u.token);
      check(`2a. ${name} can't change it, and nothing changes`, r.s === 403 && setting().e === null, `${r.s} ${r.text.slice(0, 120)}`);
    }
    const refused = await call("PUT", SET, { enabled: true }, EDITOR.token);
    check("2b. the refusal names the rule in plain words", refused.j.code === "OWNER_OR_ADMIN_ONLY" && /owner or an admin/.test(refused.j.error), refused.text);
    sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id = ?").run(SUPPORT.id);
    const supportRead = await call("GET", SET, undefined, SUPPORT.token);
    const supportSave = await call("PUT", SET, { enabled: true }, SUPPORT.token);
    check("2c. Veritas support reaches the lab and reads it, but can't change it", supportRead.s === 200 && supportRead.j.canEdit === false && supportSave.s === 403 && supportSave.j.code === "OWNER_OR_ADMIN_ONLY" && setting().e === null, `${supportRead.s} ${supportSave.s} ${supportSave.text}`);
    const staffRead = await call("GET", SET, undefined, ANN.token);
    check("2d. a Staff login reads the setting only: no counts, no names", staffRead.s === 200 && Object.keys(staffRead.j).sort().join() === "canEdit,enabled,leadChoices,leadDays", staffRead.text);
    const otherOwner = await Promise.all([call("GET", SET, undefined, OTHER.token), call("PUT", SET, { enabled: true }, OTHER.token)]);
    check("2e. another lab's owner is refused, read and write, and nothing changes (the lab scope check every lab route uses answers 403)", otherOwner.every((r) => r.s === 403) && setting().e === null, otherOwner.map((r) => r.s).join());
    const wrongLab = await call("PUT", `${L2}/competency/employee-due-emails`, { enabled: true }, OWNER.token);
    check("2f. this lab's owner is refused on another owner's lab", wrongLab.s === 403 && Number((sqlite.prepare("SELECT COALESCE(competency_employee_emails, 0) AS e FROM labs WHERE id = ?").get(lab2) as any).e) === 0, `${wrongLab.s}`);
    check("2g. signed out: refused", (await call("PUT", SET, { enabled: true }, undefined)).s === 401 && setting().e === null);
    for (const bad of [{ enabled: "yes" }, { enabled: 1 }, { leadDays: 45 }, { leadDays: "30" }, { leadDays: 0 }, { enabled: true, leadDays: 120 }]) {
      const r = await call("PUT", SET, bad, OWNER.token);
      check(`2h. ${JSON.stringify(bad)} is refused`, r.s === 400 && r.j.code === "BAD_VALUE" && setting().e === null, `${r.s} ${r.text.slice(0, 100)}`);
    }
    const adminSave = await call("PUT", SET, { enabled: false, leadDays: 60 }, ADMINUSER.token);
    check("2i. a lab admin can change it", adminSave.s === 200 && adminSave.j.leadDays === 60 && setting().d === 60, adminSave.text);
    const ownerOn = await call("PUT", SET, { enabled: true, leadDays: 30 }, OWNER.token);
    check("2j. the owner turns it on, first notice 30 days", ownerOn.s === 200 && ownerOn.j.enabled === true && ownerOn.j.leadDays === 30 && setting().e === 1 && setting().d === 30, ownerOn.text);
    const audit = sqlite.prepare("SELECT * FROM audit_log WHERE entity_type = 'competency_employee_due_emails' ORDER BY id DESC LIMIT 1").get() as any;
    check("2k. each change is audited, who, before and after", !!audit && audit.user_id === OWNER.id && JSON.parse(audit.before_json || "{}").enabled === false && JSON.parse(audit.after_json || "{}").enabled === true && /on, first notice 30 days before/.test(audit.entity_label), JSON.stringify(audit));
    check("2l. the owner's sister lab stays off", Number((sqlite.prepare("SELECT COALESCE(competency_employee_emails, 0) AS e FROM labs WHERE id = ?").get(sister) as any).e) === 0 && (await call("GET", `${LS}/competency/employee-due-emails`, undefined, OWNER.token)).j.enabled === false);
    const sisterAdmin = await call("PUT", `${LS}/competency/employee-due-emails`, { enabled: true }, ADMINUSER.token);
    check("2m. an admin of this lab isn't an admin of the sister lab", sisterAdmin.s === 403, `${sisterAdmin.s}`);

    // ── 3. On: each person their own ─────────────────────────────────────────
    const day1 = await run(PINNED);
    const annMail = day1.mail.filter((m) => m.to === ANN.email), zedMail = day1.mail.filter((m) => m.to === ZED.email);
    check("3a. one email each to the two people with a sign-in and something due, nobody else", day1.mail.length === 2 && annMail.length === 1 && zedMail.length === 1, day1.mail.map((m) => m.to).join());
    const a = annMail[0];
    check("3b. Annika's email lists exactly her three items: both methods and her non-technical program",
      !!a && /6-month competency due \(Made-up Analyzer Two\): overdue by 10 days \(was due 6\/5\/2026\)/.test(a.text)
      && /Non-technical competency due \(Made-up Safety\): due in 20 days \(7\/5\/2026\)/.test(a.text)
      && /6-month competency due \(Made-up Analyzer One\): due in 30 days \(7\/15\/2026\)/.test(a.text)
      && (a.text.match(/^- /gm) || []).length === 3, a?.text);
    check("3c. overdue first, then what's coming, with her own name and a link to her own record",
      /Overdue \(1\):[^]*Coming due in the next 30 days \(2\):/.test(a.text) && /^Hello Annika,/.test(a.text) && a.html.includes(`/labs/${labId}/veritacomp-app/employee/${annStaff}`) && a.subject === "Your competency due dates at Made-up Due Email Lab", a.text.slice(0, 300));
    check("3d. a coworker's name or item never appears in Annika's email", !/Zebulon|Coworker|Analyzer Three|Lou|Nia|Pam|Quinn|Uma/.test(a.text + a.html), a.text);
    const z = zedMail[0];
    check("3e. Zebulon's email is his own: his method and his program, nothing of Annika's",
      !!z && /Made-up Analyzer Three\): overdue by 14 days/.test(z.text) && /Made-up Safety\): due in 5 days/.test(z.text) && !/Annika|Self|Analyzer One|Analyzer Two/.test(z.text + z.html), z?.text);
    check("3f. Lou, linked by login, has nothing inside 30 days, so no email", !day1.mail.some((m) => m.to === LOU.email));
    check("3g. no sign-in, no email: no login, a pending invite, a deactivated seat, an unconfirmed address",
      day1.r.noSignIn === 4 && !day1.mail.some((m) => [QUINN.email, UMA.email, `ede-pam-${stamp}@example.test`].includes(m.to)), JSON.stringify(day1.r));
    const plan1 = planEmployeeDueEmails(sqlite, labId, PINNED);
    check("3h. the plan names the four without a sign-in by roster row only", [niaStaff, pamStaff, quinnStaff, umaStaff].every((id) => plan1.noSignIn.includes(id)) && plan1.noSignIn.length === 4, JSON.stringify(plan1.noSignIn));
    const logged = sqlite.prepare("SELECT item_key, period_key, sent_on, recipient_emails FROM competency_reminder_log WHERE lab_id = ? AND kind = 'employee' ORDER BY id").all(labId) as any[];
    check("3i. every line sent is logged for that person, with its notice and the day", logged.length === 5 && logged.filter((r) => r.recipient_emails === ANN.email).length === 3 && logged.every((r) => r.sent_on === PINNED)
      && logged.some((r) => r.item_key === `${annStaff}|m${TWO}|2026-06-05` && r.period_key === "overdue") && logged.some((r) => r.item_key === `${annStaff}|m${ONE}|2026-07-15` && r.period_key === "before"), JSON.stringify(logged));

    // ── 4. The first notice is the lab's choice ──────────────────────────────
    check("4a. at 30 days, Lou's 45-day item isn't due a notice", !planEmployeeDueEmails(sqlite, labId, PINNED).plans.some((p) => p.staffEmployeeId === louStaff));
    await call("PUT", SET, { leadDays: 60 }, OWNER.token);
    const sixty = await run(PINNED);
    const lou = sixty.mail.find((m) => m.to === LOU.email);
    check("4b. at 60 days, Lou gets his own, through the login linked to his roster row", !!lou && /6-month competency due: due in 45 days \(7\/30\/2026\)/.test(lou.text) && /Coming due in the next 60 days \(1\)/.test(lou.text) && !/Annika|Zebulon/.test(lou.text + lou.html), lou?.text);
    check("4c. Annika and Zebulon, already emailed today, get nothing more", sixty.mail.length === 1, sixty.mail.map((m) => m.to).join());
    await call("PUT", SET, { leadDays: 30 }, OWNER.token);

    // ── 5. When ─────────────────────────────────────────────────────────────
    const again = await run(PINNED);
    check("5a. a rerun the same day sends nothing", again.mail.length === 0 && again.r.emailsSent === 0, JSON.stringify(again.r));
    // Every night for two weeks, who got an email.
    const who = (to: string) => (to === ANN.email ? "Annika" : to === ZED.email ? "Zebulon" : to === LOU.email ? "Lou" : to);
    const nights: Record<string, string[]> = {};
    const mailOn: Record<string, typeof sink> = {};
    for (let n = 1; n <= 14; n++) {
      const d = addDays(PINNED, n);
      const r = await run(d);
      nights[d] = r.mail.map((m) => who(m.to)).sort();
      mailOn[d] = r.mail;
    }
    const expected: Record<string, string[]> = {
      "2026-06-16": [], "2026-06-17": [], "2026-06-18": [], "2026-06-19": [], "2026-06-20": ["Zebulon"], "2026-06-21": [], "2026-06-22": ["Annika"],
      "2026-06-23": [], "2026-06-24": [], "2026-06-25": [], "2026-06-26": [], "2026-06-27": ["Zebulon"], "2026-06-28": [], "2026-06-29": ["Annika"],
    };
    check("5b. two weeks of nights: the due date, then once a week while overdue, and nothing in between", JSON.stringify(nights) === JSON.stringify(expected), JSON.stringify(nights));
    const zedDue = mailOn["2026-06-20"]?.[0];
    check("5c. on its due date Zebulon is told it's due today", !!zedDue && /Made-up Safety\): due today \(6\/20\/2026\)/.test(zedDue.text), zedDue?.text);
    const annWeek = mailOn["2026-06-22"]?.[0];
    check("5d. a week after Annika's first email, her overdue method repeats, in one email with what's still coming",
      !!annWeek && /Made-up Analyzer Two\): overdue by 17 days/.test(annWeek.text) && /Made-up Safety\): due in 13 days/.test(annWeek.text) && /Made-up Analyzer One\): due in 23 days/.test(annWeek.text), annWeek?.text);
    const zedWeek = mailOn["2026-06-27"]?.[0];
    check("5e. a week after its due date, Zebulon's program comes as overdue", !!zedWeek && /Made-up Safety\): overdue by 7 days/.test(zedWeek.text), zedWeek?.text);
    const dueDay = await run("2026-07-05");
    const annDue = dueDay.mail.find((m) => m.to === ANN.email);
    check("5f. Lou's first notice went once: 25 days out, back on a 30-day window, he gets nothing new", !Object.values(nights).some((l) => l.includes("Lou")) && !dueDay.mail.some((m) => m.to === LOU.email), dueDay.mail.map((m) => m.to).join());
    check("5g. on Annika's program's due date, a notice says due today", !!annDue && /Made-up Safety\): due today \(7\/5\/2026\)/.test(annDue.text), annDue?.text);
    check("5h. still one email per person per run", dueDay.mail.length === new Set(dueDay.mail.map((m) => m.to)).size);

    // A send that fails is taken back, so the next run tries again; a run at the same moment can't send twice.
    employeeDueMailer.send = async () => { throw new Error("made-up refusal"); };
    const failed = await run("2026-07-15");
    const loggedFail = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM competency_reminder_log WHERE lab_id = ? AND kind = 'employee' AND sent_on = '2026-07-15'").get(labId) as any).n);
    check("5i. a refused send counts as an error and leaves nothing logged", failed.r.errors >= 1 && failed.r.emailsSent === 0 && loggedFail === 0, `${JSON.stringify(failed.r)} logged=${loggedFail}`);
    employeeDueMailer.send = async (m) => { sink.push(m); };
    const retried = await run("2026-07-15");
    const annRetry = retried.mail.find((m) => m.to === ANN.email);
    check("5j. the same day's next run sends it, and Analyzer One's due date reads due today", !!annRetry && /Made-up Analyzer One\): due today \(7\/15\/2026\)/.test(annRetry.text), annRetry?.text);

    // ── 6. Turned off again; the supervisor emails never moved ───────────────
    await call("PUT", SET, { enabled: false }, OWNER.token);
    const offAgain = await run(addDays(PINNED, 60));
    check("6a. turned off: nothing goes", offAgain.mail.length === 0 && offAgain.r.labs === 0, JSON.stringify(offAgain.r));
    check("6b. the supervisor digest, escalation and monthly report read exactly as before", supervisorPlan() === supervisorBefore, "plan changed");
    check("6c. the digest's one line per person reads the same", JSON.stringify(computeCompetencyDue(sqlite, labId, PINNED)) === digestBefore);
    const lab2Run = await runEmployeeDueEmails({ todayIso: PINNED });
    check("6d. a run over every lab finds none turned on and sends nothing", lab2Run.labs === 0 && lab2Run.emailsSent === 0, JSON.stringify(lab2Run));
  } finally {
    employeeDueMailer.ready = realReady; employeeDueMailer.send = realSend;
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
