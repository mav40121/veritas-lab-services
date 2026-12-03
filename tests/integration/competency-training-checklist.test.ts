// tests/integration/competency-training-checklist.test.ts
//
// B16a: an item-by-item training checklist for each method, signed by the trainer and the trainee (server/competencyTraining.ts,
// shared/competencyTraining.ts). Boots the REAL routes on a scratch DB with made-up people and proves:
//   1. the old gap: a method had no training checklist, and the initial sign-off asked nothing about training
//   2. checklist versions: an editor writes a method's checklist (a group's covers each analyzer), each save is a new version with
//      the audit row; an unchanged save, an empty one and one with patient information are refused
//   3. marking items: each item done with its date and who trained, over several days; the training keeps the version it started on
//      when the checklist changes; a mark can be changed or cleared before anyone signs; bad dates and self-training are refused
//   4. signatures: the trainer and the trainee each sign as themselves with their password; a wrong password is refused (and counts);
//      a role that can't evaluate the method, the trainee as their own trainer, someone else as the trainee, a second signature, and
//      changes after signing are refused; a Staff login signs only its own trainee signature
//   5. the warning at initial sign-off: asked before the password, doesn't block, and the acknowledgement is kept with the sign-off
//      and its audit row; a complete training or a method with no checklist asks nothing
//   6. refused for writes: a view-only seat, a Staff login, Veritas support; the wrong lab is 404
//   7. the new tables are in the lab's export, the customer purge and the analyzer references; the two signature purposes exist
// Run: npm run test:competency-training-checklist (on Windows: env DB_PATH=... JWT_SECRET=... ADMIN_SECRET=... npx tsx <this file>)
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
  const { INSTRUMENT_REFERENCES } = await import("../../server/instrumentReferences");
  const { isSignaturePurpose } = await import("../../shared/eSignature");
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
  const PW = ["Made", "up", "Pass", "16!"].join("-");
  const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  const call = async (method: string, path: string, body: unknown, token: string) => {
    const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
    let j: any = {}; try { j = await r.json(); } catch { /* not JSON */ }
    return { s: r.status, j };
  };
  const register = async (tag: string, name = `B16a ${tag}`) => {
    const email = `b16a-${tag.toLowerCase()}-${stamp}@example.com`;
    const reg = await (await fetch(base + "/api/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: PW, name, hipaa_acknowledged: true }) })).json();
    return { email, name, token: reg.token as string, id: Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email) as any)?.id) };
  };
  const provision = async (email: string, labName: string) => Number((await (await fetch(base + "/api/admin/provision-demo-lab", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, ownerEmail: email, labName, plan: "hospital" }) })).json()).labId);

  try {
    const OWNER = await register("Owner"), OWNER2 = await register("Owner2"), MORGAN = await register("Morgan", "Morgan Chen"), GUS = await register("Gus", "Gus Ward");
    const VIEWER = await register("Viewer"), SUPPORT = await register("Support");
    const SAMU = await register("Sam", "Sam Rivera"), PATU = await register("Pat", "Pat Lowe");
    const labId = await provision(OWNER.email, "Example Training Lab");
    const lab2 = await provision(OWNER2.email, "Example Other Lab");
    const L = `/api/labs/${labId}`, L2 = `/api/labs/${lab2}`;
    await call("POST", `${L}/staff/lab`, { labName: "Example Training Lab", cliaNumber: "11D7654331", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, OWNER.token);
    await call("POST", `${L2}/staff/lab`, { labName: "Example Other Lab", cliaNumber: "11D7654332", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, OWNER2.token);
    const mapId = (await call("POST", `${L}/veritamap/maps`, { name: "Core" }, OWNER.token)).j.id;
    const map2 = (await call("POST", `${L2}/veritamap/maps`, { name: "Core" }, OWNER2.token)).j.id;
    const t = (analyte: string) => ({ analyte, specialty: "Chemistry", complexity: "MODERATE", active: 1 });
    const names = ["CH-800 Made-up", "CH-801 Made-up", "CH-810 Made-up", "CH-811 Made-up"];
    await fetch(`${base}/api/admin/veritamap/seed-map?secret=${ADMIN}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mapId, defaultActive: 1, instruments: names.map((name, i) => ({ name, category: "Chemistry", tests: [t(`Made-up T${i}`)] })) }) });
    await fetch(`${base}/api/admin/veritamap/seed-map?secret=${ADMIN}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mapId: map2, defaultActive: 1, instruments: [{ name: "CH-990 Other", category: "Chemistry", tests: [t("Made-up Z")] }] }) });
    const instOf = (name: string) => Number((sqlite.prepare("SELECT i.id FROM veritamap_instruments i JOIN veritamap_maps m ON m.id = i.map_id WHERE i.instrument_name = ? AND m.lab_id IN (?, ?)").get(name, labId, lab2) as any)?.id);
    const [CHEM, CHEM2, G1, G2] = names.map(instOf);
    const OTHER = instOf("CH-990 Other");
    const grouped = await call("POST", `${L}/competency/method-groups`, { name: "CH-81x Made-up pair", instrumentIds: [G1, G2] }, OWNER.token);

    const person = async (labPath: string, token: string, last: string, first: string, roles: any[] = []) =>
      Number((await call("POST", `${labPath}/staff/employees`, { lastName: last, firstName: first, highestComplexity: "H", performsTesting: true, hireDate: "2019-03-01", roles }, token)).j.id);
    const sam = await person(L, OWNER.token, "Rivera", "Sam");
    const pat = await person(L, OWNER.token, "Lowe", "Pat");
    const casey = await person(L, OWNER.token, "Tate", "Casey", [{ role: "TC", specialtyNumber: 7 }]);
    const morgan = await person(L, OWNER.token, "Chen", "Morgan", [{ role: "TS", specialtyNumber: 7 }]);
    const gus = await person(L, OWNER.token, "Ward", "Gus", [{ role: "GS" }]);
    const viewerRow = await person(L, OWNER.token, "Reviewer", "Vera");
    const zed = await person(L2, OWNER2.token, "Lab", "Zed");
    const assign = (emp: number, list: number[]) => list.forEach((i) => sqlite.prepare("INSERT INTO staff_employee_instruments (employee_id, instrument_id, created_at) VALUES (?, ?, ?)").run(emp, i, now));
    assign(sam, [CHEM, CHEM2, G2]);
    assign(pat, [CHEM]);
    assign(morgan, [CHEM]);
    assign(zed, [OTHER]);
    const member = (lab: number, userId: number) => sqlite.prepare(
      `INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', '{}', 'active', 0, ?, ?, ?)`
    ).run(lab, userId, now, now, now);
    const seat = (u: { id: number; email: string }, type: string, perms: string, rosterId: number | null) => sqlite.prepare(
      `INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`
    ).run(OWNER.id, u.email, u.id, now, now, perms, `b16a-${u.id}-${type}-${stamp}`, labId, type, rosterId);
    const staffLogin = (u: { id: number; email: string }, rosterId: number) => {
      member(labId, u.id); seat(u, "staff_portal", '{"mode":"view_all"}', rosterId);
      sqlite.prepare("UPDATE users SET lab_id = ? WHERE id = ?").run(labId, u.id);
      sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(u.id);
      return issueSession(sqlite, u.id, { headers: { "user-agent": "b16a-test" }, ip: "127.0.0.1" }).token as string;
    };
    const SAM = { ...SAMU, token: staffLogin(SAMU, sam) };
    const PAT = { ...PATU, token: staffLogin(PATU, pat) };
    for (const [u, row] of [[MORGAN, morgan], [GUS, gus]] as const) {
      member(labId, u.id); seat(u, "active", '{"mode":"edit_all"}', null);
      sqlite.prepare("UPDATE staff_employees SET login_user_id = ? WHERE id = ?").run(u.id, row);
    }
    member(labId, VIEWER.id); seat(VIEWER, "view_only", '{"mode":"view_all"}', viewerRow);
    await (await fetch(base + "/api/admin/vls-support/user", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, email: SUPPORT.email, enabled: true }) })).json();
    check("0. fixture: two labs, a method group, people with roles, logins", labId > 0 && lab2 > 0 && grouped.s === 200 && [CHEM, CHEM2, G1, G2, OTHER].every((x) => x > 0)
      && [sam, pat, casey, morgan, gus, zed].every((x) => x > 0), JSON.stringify(grouped.j));

    const view = async (emp: number, token = OWNER.token) => (await call("GET", `${L}/competency/employee/${emp}`, undefined, token)).j;
    const tsOf = (v: any, id: number) => (v?.testSystems || []).find((x: any) => x.instrumentId === id) || {};
    const trainingOf = async (emp: number, inst: number, token = OWNER.token) => tsOf(await view(emp, token), inst).training;
    const checklist = (inst: number, token = OWNER.token, path = L) => call("GET", `${path}/competency/methods/${inst}/training-checklist`, undefined, token);
    const saveList = (inst: number, items: unknown, token = MORGAN.token, changeNote?: string, path = L) => call("PUT", `${path}/competency/methods/${inst}/training-checklist`, { items, changeNote }, token);
    const tpath = (emp: number, inst: number, path = L) => `${path}/competency/employee/${emp}/test-system/${inst}/training`;
    const mark = (emp: number, inst: number, itemId: number, doneOn: string, trainer: number, token = OWNER.token) => call("POST", `${tpath(emp, inst)}/items/${itemId}`, { doneOn, trainerStaffEmployeeId: trainer }, token);
    const clear = (emp: number, inst: number, itemId: number, token = OWNER.token) => call("DELETE", `${tpath(emp, inst)}/items/${itemId}`, undefined, token);
    const sign = (emp: number, inst: number, role: string, typedName: string, password: string, token: string) => call("POST", `${tpath(emp, inst)}/sign`, { role, typedName, password }, token);
    const audits = (type: string) => sqlite.prepare("SELECT * FROM audit_log WHERE entity_type = ? ORDER BY id").all(type) as any[];
    const failedCount = (uid: number) => Number((sqlite.prepare("SELECT COALESCE(failed_login_count, 0) AS n FROM users WHERE id = ?").get(uid) as any).n);
    const trainingRow = (emp: number) => sqlite.prepare("SELECT * FROM competency_trainings WHERE lab_id = ? AND staff_employee_id = ? ORDER BY id DESC LIMIT 1").get(labId, emp) as any;
    const rowCounts = () => ["competency_training_checklist_versions", "competency_training_checklist_items", "competency_trainings", "competency_training_item_marks"]
      .map((tb) => Number((sqlite.prepare(`SELECT COUNT(*) AS n FROM ${tb}`).get() as any).n)).join(",");

    // Competency entries for a method, so it can be signed (the observer's own signature isn't in play here, as competency-signatures 2c).
    const entries = (day: string) => [
      { num: 1, specimenId: "QA-1601", observerInitials: "CT", dateObserved: day, passed: true },
      { num: 2, evidence: "Result review", date: day, passed: true },
      { num: 3, qcDate: day, passed: true },
      { num: 4, dateObserved: day, observerInitials: "CT", passed: true },
      { num: 5, samples: [{ sampleType: "PT", sampleId: "PT-16", acceptable: true }], passed: true },
      { num: 6, quizId: "Q-16", score: 100, dateTaken: day, passed: true },
    ];
    const ready = async (emp: number, inst: number) => {
      await call("PUT", `${L}/competency/employee/${emp}/test-system/${inst}`, { elements: entries(daysAgo(3)) }, OWNER.token);
      sqlite.prepare("UPDATE competency_assessment_items SET observer_sign_required = NULL WHERE instrument_id = ?").run(inst);
    };
    const signoffs = (emp: number, inst: number) => sqlite.prepare("SELECT * FROM competency_method_signoffs WHERE staff_employee_id = ? AND instrument_id = ? ORDER BY id").all(emp, inst) as any[];

    // ── 1. The old gap ─────────────────────────────────────────────────────────
    const t0 = await trainingOf(sam, CHEM);
    const c0 = await checklist(CHEM);
    check("1a. before: the method has no training checklist, and the record says so", c0.s === 200 && c0.j.current === null && t0?.state === "no_checklist" && t0?.items?.length === 0, JSON.stringify({ c: c0.j, t0 }));
    await ready(sam, CHEM2);
    const plain0 = await call("POST", `${L}/competency/employee/${sam}/test-system/${CHEM2}/sign`, { typedName: "Morgan Chen", password: PW, determination: "pass" }, MORGAN.token);
    check("1b. before: an initial sign-off on a method with no checklist asks nothing about training and keeps nothing", plain0.s === 200 && signoffs(sam, CHEM2)[0]?.training_unfinished_json == null, JSON.stringify(plain0.j));

    // ── 2. Checklist versions ──────────────────────────────────────────────────
    const v1Items = ["Load reagents and check on-board stability", "Run and review calibration", "Run QC, both levels, and accept or reject the run"];
    const listAudits0 = audits("competency_training_checklist").length;
    const s1 = await saveList(CHEM, [...v1Items, "   "]);
    check("2a. an editor writes the method's checklist as ordered items: version 1, blank rows left out", s1.s === 201 && s1.j.current?.versionNo === 1 && s1.j.current.items.map((i: any) => i.text).join("|") === v1Items.join("|")
      && s1.j.current.items.map((i: any) => i.position).join(",") === "1,2,3" && s1.j.canEdit === true, JSON.stringify(s1.j));
    const la = audits("competency_training_checklist").slice(listAudits0);
    check("2b. the save writes VeritaComp's audit row: who, when, before (none) and after", la.length === 1 && la[0].action === "create" && la[0].user_id === MORGAN.id && !!la[0].created_at
      && la[0].before_json == null && JSON.parse(la[0].after_json).items.length === 3, JSON.stringify(la));
    const same = await saveList(CHEM, v1Items);
    check("2c. saving the same items again is refused, and no version is made", same.s === 409 && same.j.code === "CHECKLIST_UNCHANGED" && (await checklist(CHEM)).j.versions.length === 1, JSON.stringify(same.j));
    const empty = await saveList(CHEM, ["", " "]);
    const phi = await saveList(CHEM, ["Look up MRN 12345678 before the run"]);
    check("2d. an empty checklist and one with patient information are refused", empty.s === 400 && empty.j.code === "CHECKLIST_INVALID" && phi.s === 400 && phi.j.code === "PHI_REFUSED", `${empty.s} ${phi.s} ${JSON.stringify(phi.j)}`);
    const gs = await saveList(G2, ["Swap the reagent pack on either analyzer", "Run QC on both"]);
    const g1Read = await checklist(G1);
    const gRow = sqlite.prepare("SELECT * FROM competency_training_checklist_versions WHERE lab_id = ? AND instrument_id = ?").get(labId, Math.min(G1, G2)) as any;
    check("2e. a group's checklist is the group's: written through one analyzer, read through the other, kept on both", gs.s === 201 && g1Read.j.current?.versionNo === 1 && g1Read.j.current.items.length === 2
      && g1Read.j.method?.name === "CH-81x Made-up pair" && !!gRow && String(gRow.instrument_ids).split(",").map(Number).sort().join(",") === [G1, G2].sort((a, b) => a - b).join(","), JSON.stringify({ g: g1Read.j.method, row: gRow }));
    const tSam0 = await trainingOf(sam, CHEM);
    check("2f. the person's record shows the method's checklist, Not started", tSam0?.state === "not_started" && tSam0.total === 3 && tSam0.done === 0 && tSam0.currentVersionNo === 1 && tSam0.trainingId == null, JSON.stringify(tSam0));

    // ── 3. Marking items ──────────────────────────────────────────────────────
    const items1 = (s1.j.current.items as any[]).map((i) => Number(i.id));
    const trainAudits0 = audits("competency_training").length;
    const m1 = await mark(sam, CHEM, items1[0], daysAgo(9), casey);
    const r1 = trainingRow(sam);
    check("3a. the first mark starts Sam's training on version 1: the date and who trained", m1.s === 200 && m1.j.training?.state === "in_progress" && m1.j.training.done === 1 && m1.j.training.total === 3
      && m1.j.training.items[0].doneOn === daysAgo(9) && m1.j.training.items[0].trainerName === "Casey Tate" && !!r1 && r1.version_id === s1.j.current.versionId, JSON.stringify(m1.j));
    const ta = audits("competency_training").slice(trainAudits0);
    check("3b. and writes the audit row with before and after", ta.length === 1 && ta[0].user_id === OWNER.id && JSON.parse(ta[0].before_json).done_on == null && JSON.parse(ta[0].after_json).done_on === daysAgo(9) && JSON.parse(ta[0].after_json).started === true, JSON.stringify(ta));
    const s2 = await saveList(CHEM, [...v1Items, "Unload and store reagents"], MORGAN.token, "added the end-of-day step");
    const tSam1 = await trainingOf(sam, CHEM);
    const tPat1 = await trainingOf(pat, CHEM);
    check("3c. a new version doesn't change a training under way: Sam keeps version 1 (3 items), Pat's new one would use version 2 (4 items)",
      s2.s === 201 && s2.j.current.versionNo === 2 && tSam1.versionNo === 1 && tSam1.currentVersionNo === 2 && tSam1.total === 3 && tSam1.done === 1
      && tPat1.state === "not_started" && tPat1.versionNo === 2 && tPat1.total === 4, JSON.stringify({ tSam1, tPat1 }));
    const wrongVersion = await mark(sam, CHEM, Number(s2.j.current.items[3].id), daysAgo(1), casey);
    check("3d. an item of another version can't be marked on Sam's training", wrongVersion.s === 409 && wrongVersion.j.code === "CHECKLIST_CHANGED", JSON.stringify(wrongVersion.j));
    const future = await mark(sam, CHEM, items1[1], daysAgo(-2), casey);
    const self = await mark(sam, CHEM, items1[1], daysAgo(1), sam);
    const foreignTrainer = await mark(sam, CHEM, items1[1], daysAgo(1), zed);
    const noTrainer = await call("POST", `${tpath(sam, CHEM)}/items/${items1[1]}`, { doneOn: daysAgo(1) }, OWNER.token);
    check("3e. a date in the future, the trainee as their own trainer, another lab's person, or no trainer are refused", future.s === 400 && self.s === 400 && self.j.code === "OWN_TRAINER"
      && foreignTrainer.s === 400 && noTrainer.s === 400, `${future.s} ${self.s} ${foreignTrainer.s} ${noTrainer.s}`);
    const early = await sign(sam, CHEM, "trainer", "Morgan Chen", PW, MORGAN.token);
    check("3f. the training can't be signed before every item is done", early.s === 409 && early.j.code === "TRAINING_INCOMPLETE", JSON.stringify(early.j));
    const m2 = await mark(sam, CHEM, items1[1], daysAgo(6), morgan);
    const changed = await mark(sam, CHEM, items1[1], daysAgo(5), casey);
    const chAudit = audits("competency_training").pop();
    check("3g. a mark can be changed (another day, another trainer), with the audit row's before and after", m2.s === 200 && changed.s === 200 && changed.j.training.items[1].doneOn === daysAgo(5) && changed.j.training.items[1].trainerName === "Casey Tate"
      && JSON.parse(chAudit.before_json).done_on === daysAgo(6) && JSON.parse(chAudit.after_json).done_on === daysAgo(5), JSON.stringify(chAudit));
    const cl = await clear(sam, CHEM, items1[1]);
    const clAudit = audits("competency_training").pop();
    check("3h. a mark can be cleared before anyone signs, with the audit row", cl.s === 200 && cl.j.training.done === 1 && JSON.parse(clAudit.before_json).done_on === daysAgo(5) && JSON.parse(clAudit.after_json).done_on == null, JSON.stringify(cl.j.training));
    await mark(sam, CHEM, items1[1], daysAgo(4), casey);
    const m3 = await mark(sam, CHEM, items1[2], daysAgo(2), morgan);
    check("3i. done over several days: every item marked, the training waits for both signatures", m3.s === 200 && m3.j.training.state === "waiting" && m3.j.training.done === 3
      && new Set(m3.j.training.items.map((i: any) => i.doneOn)).size === 3, JSON.stringify(m3.j.training));
    const { trainingStateText } = await import("../../shared/competencyTraining");
    check("3j. the words: In progress (n of N items), Waiting for the trainer's and trainee's signatures", trainingStateText(tSam1) === "In progress (1 of 3 items)" && trainingStateText(m3.j.training) === "Waiting for the trainer's and trainee's signatures",
      `${trainingStateText(tSam1)} | ${trainingStateText(m3.j.training)}`);

    // ── 4. Signatures ─────────────────────────────────────────────────────────
    const mFails = failedCount(MORGAN.id);
    const badPw = await sign(sam, CHEM, "trainer", "Morgan Chen", "not-the-password", MORGAN.token);
    check("4a. the trainer's wrong password is refused, nothing is recorded, and it counts toward the lockout", badPw.s === 401 && trainingRow(sam).trainer_signed_at == null && failedCount(MORGAN.id) === mFails + 1, JSON.stringify(badPw.j));
    const gusFails = failedCount(GUS.id);
    const gusSign = await sign(sam, CHEM, "trainer", "Gus Ward", PW, GUS.token);
    check("4b. a general supervisor can't sign as trainer on a moderate method (the evaluator rule), before any password is checked", gusSign.s === 403 && gusSign.j.code === "NOT_A_TRAINER" && failedCount(GUS.id) === gusFails && trainingRow(sam).trainer_signed_at == null, JSON.stringify(gusSign.j));
    const ownerSign = await sign(sam, CHEM, "trainer", "Owner", PW, OWNER.token);
    check("4c. a sign-in with no VeritaStaff person can't sign", ownerSign.s === 403 && ownerSign.j.code === "NOT_ON_ROSTER", JSON.stringify(ownerSign.j));
    const signAudits0 = audits("competency_training").length;
    const trSign = await sign(sam, CHEM, "trainer", "Morgan Chen", PW, MORGAN.token);
    const rT = trainingRow(sam);
    check("4d. the trainer signs as themselves with their password: name, role, how and when", trSign.s === 200 && rT.trainer_staff_employee_id === morgan && rT.trainer_name === "Morgan Chen" && rT.trainer_role === "TS"
      && rT.trainer_signed_with === "password" && !!rT.trainer_signed_at && rT.trainer_user_id === MORGAN.id && rT.completed_at == null && trSign.j.training.state === "waiting"
      && trainingStateText(trSign.j.training) === "Waiting for the trainee's signature", JSON.stringify(trSign.j));
    const sa = audits("competency_training").slice(signAudits0);
    check("4e. the trainer's signature writes the audit row", sa.length === 1 && sa[0].user_id === MORGAN.id && JSON.parse(sa[0].before_json).trainer_signed === false && JSON.parse(sa[0].after_json).trainer_signed === true, JSON.stringify(sa));
    const lockedMark = await mark(sam, CHEM, items1[0], daysAgo(1), casey);
    const lockedClear = await clear(sam, CHEM, items1[0]);
    check("4f. once signed, the items can't be changed or cleared", lockedMark.s === 409 && lockedMark.j.code === "TRAINING_SIGNED" && lockedClear.s === 409, `${lockedMark.s} ${lockedClear.s}`);
    const again = await sign(sam, CHEM, "trainer", "Morgan Chen", PW, MORGAN.token);
    check("4g. the trainer can't sign twice", again.s === 409 && again.j.code === "ALREADY_SIGNED", JSON.stringify(again.j));
    const notTrainee = await sign(sam, CHEM, "trainee", "Morgan Chen", PW, MORGAN.token);
    check("4h. nobody else signs as the trainee", notTrainee.s === 403 && notTrainee.j.code === "NOT_THE_TRAINEE", JSON.stringify(notTrainee.j));
    const patOnSam = await sign(sam, CHEM, "trainee", "Pat Lowe", PW, PAT.token);
    const patReadsSam = await call("GET", `${L}/competency/employee/${sam}`, undefined, PAT.token);
    check("4i. a Staff login can't sign or read a coworker's training", patOnSam.s === 403 && patOnSam.j.code === "STAFF_OWN_ONLY" && patReadsSam.s === 403, `${patOnSam.s} ${patReadsSam.s}`);
    const samView = await trainingOf(sam, CHEM, SAM.token);
    check("4j. Sam's Staff login reads its own training, waiting for its signature, with no list of who may sign as trainer", samView?.state === "waiting" && samView.trainer?.name === "Morgan Chen" && Array.isArray(samView.trainerIds) && samView.trainerIds.length === 0, JSON.stringify(samView));
    const samBad = await sign(sam, CHEM, "trainee", "Sam Rivera", "wrong-one", SAM.token);
    check("4k. the trainee's wrong password is refused", samBad.s === 401 && trainingRow(sam).trainee_signed_at == null, JSON.stringify(samBad.j));
    const samTrainer = await sign(sam, CHEM, "trainer", "Sam Rivera", PW, SAM.token);
    check("4l. the trainee can't sign as their own trainer", samTrainer.s === 403 && samTrainer.j.code === "OWN_TRAINING", JSON.stringify(samTrainer.j));
    const samSign = await sign(sam, CHEM, "trainee", "Sam Rivera", PW, SAM.token);
    const rC = trainingRow(sam);
    check("4m. Sam signs as the trainee on their own Staff login: the training is Complete with both signatures and dates", samSign.s === 200 && rC.trainee_user_id === SAMU.id && rC.trainee_name === "Sam Rivera"
      && rC.trainee_signed_with === "password" && !!rC.trainee_signed_at && !!rC.completed_at && samSign.j.training.state === "complete" && samSign.j.training.trainerIds.length === 0, JSON.stringify(samSign.j));
    const tDone = await trainingOf(sam, CHEM);
    const { trainingSignedText } = await import("../../shared/competencyTraining");
    const txt = trainingSignedText(tDone, (s: string) => s.slice(0, 10));
    check("4n. the record shows Complete with both signatures and their dates", tDone.state === "complete" && trainingStateText(tDone) === "Complete" && /^Trainer Morgan Chen signed 20\d\d-\d\d-\d\d; trainee Sam Rivera signed 20\d\d-\d\d-\d\d$/.test(txt), txt);
    // Morgan, a technical supervisor, is in training on the same method: they can't sign it as their own trainer.
    const mItems = (await trainingOf(morgan, CHEM)).items as any[];
    for (const it of mItems) await mark(morgan, CHEM, it.itemId, daysAgo(1), casey);
    const mOwn = await sign(morgan, CHEM, "trainer", "Morgan Chen", PW, MORGAN.token);
    check("4o. a qualified trainer can't sign as trainer on their own training", mItems.length === 4 && mOwn.s === 403 && mOwn.j.code === "OWN_TRAINING", JSON.stringify(mOwn.j));

    // ── 5. The warning at initial sign-off ─────────────────────────────────────
    await ready(pat, CHEM);
    const pFails = failedCount(MORGAN.id);
    const warned = await call("POST", `${L}/competency/employee/${pat}/test-system/${CHEM}/sign`, { typedName: "Morgan Chen", password: "not-the-password", determination: "pass" }, MORGAN.token);
    check("5a. the initial sign-off with Pat's training not complete asks for the acknowledgement, saying where it stands, before any password is checked",
      warned.s === 409 && warned.j.code === "TRAINING_NOT_COMPLETE" && warned.j.training?.state === "not_started" && /Pat's training checklist for this method isn't complete \(Not started\)/.test(warned.j.error || "")
      && signoffs(pat, CHEM).length === 0 && failedCount(MORGAN.id) === pFails, JSON.stringify(warned.j));
    const signAudit0 = audits("employee_competency").length;
    const acked = await call("POST", `${L}/competency/employee/${pat}/test-system/${CHEM}/sign`, { typedName: "Morgan Chen", password: PW, determination: "pass", acknowledgeIncompleteTraining: true }, MORGAN.token);
    const pRow = signoffs(pat, CHEM)[0];
    const kept = pRow?.training_unfinished_json ? JSON.parse(pRow.training_unfinished_json) : null;
    check("5b. it doesn't block: acknowledged, Morgan signs the initial Pass", acked.s === 200 && pRow?.milestone === "initial" && pRow?.determination === "pass", JSON.stringify(acked.j));
    check("5c. the acknowledgement is kept with the sign-off: where the training stood, who and when", kept?.state === "not_started" && kept?.total === 4 && pRow.training_ack_by_user_id === MORGAN.id && !!pRow.training_ack_at, JSON.stringify(pRow));
    const pAudit = audits("employee_competency").slice(signAudit0).pop();
    check("5d. and on the sign-off's audit row", !!pAudit && JSON.parse(pAudit.after_json).training_incomplete_acknowledged?.state === "not_started", pAudit?.after_json);
    const lastP = tsOf(await view(pat), CHEM).lastSignoff;
    check("5e. the record shows it with the sign-off", lastP?.trainingAcknowledged?.training?.stateText === "Not started" && lastP.trainingAcknowledged.byName === "Morgan Chen" && !!lastP.trainingAcknowledged.at, JSON.stringify(lastP?.trainingAcknowledged));
    await ready(sam, CHEM);
    const samInitial = await call("POST", `${L}/competency/employee/${sam}/test-system/${CHEM}/sign`, { typedName: "Morgan Chen", password: PW, determination: "pass" }, MORGAN.token);
    check("5f. with the training complete nothing is asked and nothing is kept", samInitial.s === 200 && signoffs(sam, CHEM)[0]?.training_unfinished_json == null && signoffs(sam, CHEM)[0]?.training_ack_by_user_id == null, JSON.stringify(samInitial.j));
    await ready(pat, CHEM);
    const sixMonth = await call("POST", `${L}/competency/employee/${pat}/test-system/${CHEM}/sign`, { typedName: "Morgan Chen", password: PW, determination: "pass", milestone: "six_month" }, MORGAN.token);
    check("5g. only the initial asks: Pat's 6-month signs with the training still not complete", sixMonth.s === 200 && signoffs(pat, CHEM).length === 2 && signoffs(pat, CHEM)[1].training_unfinished_json == null, JSON.stringify(sixMonth.j));

    // ── 6. Refused for writes, and the wrong lab ───────────────────────────────
    const before6 = rowCounts();
    const patItems = (await trainingOf(pat, CHEM)).items as any[];
    const vList = await saveList(CHEM, ["Made-up viewer item"], VIEWER.token);
    const vMark = await mark(pat, CHEM, patItems[0].itemId, daysAgo(1), casey, VIEWER.token);
    const vSign = await sign(pat, CHEM, "trainer", "Vera Reviewer", PW, VIEWER.token);
    check("6a. a view-only seat can't write the checklist, mark an item or sign", vList.s === 403 && vMark.s === 403 && vSign.s === 403, `${vList.s} ${vMark.s} ${vSign.s}`);
    const sList = await saveList(CHEM, ["Made-up staff item"], SAM.token);
    const sMark = await mark(sam, CHEM2, 1, daysAgo(1), casey, SAM.token);
    const sRead = await checklist(CHEM, SAM.token);
    const sPeople = await call("GET", `${L}/competency/training-people`, undefined, SAM.token);
    check("6b. a Staff login can't write the checklist, mark items, or read the method's checklist or the trainer list", sList.s === 403 && sMark.s === 403 && sRead.s === 403 && sRead.j.code === "STAFF_OWN_ONLY" && sPeople.s === 403,
      `${sList.s} ${sMark.s} ${sRead.s} ${sPeople.s}`);
    const supList = await saveList(CHEM, ["Made-up support item"], SUPPORT.token);
    const supMark = await mark(pat, CHEM, patItems[0].itemId, daysAgo(1), casey, SUPPORT.token);
    const supSign = await sign(pat, CHEM, "trainer", "Support", PW, SUPPORT.token);
    check("6c. Veritas support can't write the checklist, mark an item or sign", supList.s === 403 && supMark.s === 403 && supSign.s === 403 && /veritas/i.test(String(supList.j.error || "")), `${supList.s} ${supMark.s} ${supSign.s} ${JSON.stringify(supList.j)}`);
    const otherList = await saveList(OTHER, ["Made-up item"], OWNER.token);
    const otherRead = await checklist(OTHER);
    const otherPerson = await mark(zed, CHEM, patItems[0].itemId, daysAgo(1), casey);
    const own2 = await saveList(OTHER, ["Made-up other lab item"], OWNER2.token, undefined, L2);
    const foreignItem = await mark(pat, CHEM, Number(own2.j.current?.items?.[0]?.id), daysAgo(1), casey);
    const before6b = rowCounts();
    check("6d. wrong lab: another lab's analyzer, person or checklist item is 404 here", otherList.s === 404 && otherRead.s === 404 && otherPerson.s === 404 && own2.s === 201 && foreignItem.s === 404,
      `${otherList.s} ${otherRead.s} ${otherPerson.s} ${own2.s} ${foreignItem.s}`);
    const outsider = await saveList(CHEM, ["Made-up outsider item"], OWNER2.token);
    const outsiderSign = await sign(sam, CHEM2, "trainer", "Owner2", PW, OWNER2.token);
    check("6e. another lab's owner can't reach this lab at all", [403, 404].includes(outsider.s) && [403, 404].includes(outsiderSign.s), `${outsider.s} ${outsiderSign.s}`);
    const [v6, i6, t6, m6] = before6.split(",").map(Number), after6 = before6b.split(",").map(Number);
    check("6f. nothing refused was saved (only the other lab's own checklist was)", after6[0] === v6 + 1 && after6[1] === i6 + 1 && after6[2] === t6 && after6[3] === m6 && rowCounts() === before6b, `${before6} -> ${before6b} -> ${rowCounts()}`);

    // ── 7. Export, purge, analyzer references, signature purposes ──────────────
    const tables = ["competency_training_checklist_versions", "competency_training_checklist_items", "competency_trainings", "competency_training_item_marks"];
    check("7a. the four tables are in the lab's export, by lab", tables.every((tb) => (EXPORT_TABLES as any)[tb]?.scope?.kind === "lab"), JSON.stringify(tables.map((tb) => (EXPORT_TABLES as any)[tb])));
    check("7b. the customer purge deletes the lab's rows in each", tables.every((tb) => { const r: any = purgeRule(tb); return r?.kind === "delete" && /lab_id/.test(r.where); }), JSON.stringify(tables.map((tb) => purgeRule(tb))));
    check("7c. the checklist versions and trainings are counted among an analyzer's references", ["competency_training_checklist_versions", "competency_trainings"].every((tb) => INSTRUMENT_REFERENCES.some((r: any) => r.table === tb && r.column === "instrument_id")));
    check("7d. the two signatures have their own purposes (a hospital sign-in proof for one can't sign the other)", isSignaturePurpose("competency_training_trainer") && isSignaturePurpose("competency_training_trainee"));
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
