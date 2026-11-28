// tests/integration/quiz-pass-score.test.ts
//
// Michael 2026-11-28, option 1: a VeritaComp quiz's passing score is the laboratory's. Whoever makes a quiz types it, a whole
// percent 1-100, and nothing is filled in; a quiz on file stays at 100%; every attempt already scored keeps its Pass or Fail.
// Boots the REAL routes on a scratch DB with made-up people and proves:
//   1. competency_quizzes.pass_score and competency_quiz_results.pass_score exist with no default
//   2. create refuses a quiz with no passing score, a blank, 0, 101 and a fraction (400 PASS_SCORE_REQUIRED, nothing stored),
//      and stores a typed one; the program's list carries it
//   3. edit keeps it when the body leaves it out, refuses a bad one and changes it when sent
//   4. a staff attempt is graded at the quiz's own score (4 of 5 passes at 80, 3 of 5 fails), records it, and every staff read
//      (the list, the quiz to take, the result) names it
//   5. pass is judged on the score shown: 2 of 3 reads 67% and passes at 67, fails at 68
//   6. a quiz made before (pass_score NULL) still grades at 100 and records 100
//   7. a change to the passing score never re-judges an attempt on file: Results, Quiz scores and the workbook keep 80 on it
//   8. an automatic retake opens after a fail at the lab's score and not after a pass
//   9. the evaluator's quiz on a record is graded at the quiz's score and records it
//  10. the admin upload needs a passing score; the admin edit keeps it when left out
//  11. the letter audit judges an attempt at the passing score it was graded at
// Run: npm run test:quiz-pass-score
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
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
  const call = async (method: string, path: string, body: unknown, token?: string, labHeader?: number, extraHeaders: Record<string, string> = {}) => {
    const headers: Record<string, string> = { "Content-Type": "application/json", ...extraHeaders };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (labHeader) headers["X-Active-Lab-Id"] = String(labHeader);
    const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const buf = Buffer.from(await r.arrayBuffer());
    let j: any = {}; try { j = JSON.parse(buf.toString("utf8")); } catch { /* not JSON */ }
    return { s: r.status, j, buf };
  };
  const register = async (tag: string) => {
    const email = `qps-${tag.toLowerCase()}-${stamp}@example.test`;
    const reg = await (await fetch(base + "/api/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "Testpass123", name: `QPS ${tag}`, hipaa_acknowledged: true }) })).json();
    const id = Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email) as any)?.id);
    return { email, id, token: reg.token as string };
  };
  const member = (lab: number, userId: number, role = "staff") => sqlite.prepare(
    `INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, '{}', 'active', 0, ?, ?, ?)`
  ).run(lab, userId, role, now, now, now);
  const seat = (ownerId: number, lab: number, u: { id: number; email: string }, type: string, perms: string, rosterId: number | null) => sqlite.prepare(
    `INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`
  ).run(ownerId, u.email, u.id, now, now, perms, `qps-${u.id}-${lab}-${type}-${stamp}`, lab, type, rosterId);

  try {
    const OWNER = await register("Owner"), EDITOR = await register("Editor"), ANN = await register("Ann"), BOB = await register("Bob"), CAL = await register("Cal");
    const labA = Number((await (await fetch(base + "/api/admin/provision-demo-lab", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, ownerEmail: OWNER.email, labName: "Made-up Passing Score Lab", plan: "hospital" }) })).json()).labId);
    const L = `/api/labs/${labA}`;
    await call("POST", `${L}/staff/lab`, { labName: "Made-up Passing Score Lab", cliaNumber: "11D7654394", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, OWNER.token);
    const person = async (last: string, first: string) =>
      Number((await call("POST", `${L}/staff/employees`, { lastName: last, firstName: first, highestComplexity: "M", performsTesting: true, hireDate: "2019-03-01" }, OWNER.token)).j.id);
    const annId = await person("Passer", "Ann"), bobId = await person("Fewer", "Bob"), calId = await person("Older", "Cal");
    member(labA, EDITOR.id); seat(OWNER.id, labA, EDITOR, "active", '{"mode":"edit_all"}', null);
    for (const [u, rid] of [[ANN, annId], [BOB, bobId], [CAL, calId]] as const) { member(labA, u.id); seat(OWNER.id, labA, u, "staff_portal", '{"mode":"view_all"}', rid); }
    const prog = (await call("POST", `${L}/competency/programs`, { name: "Made-up Chemistry", department: "Chemistry", type: "technical" }, OWNER.token, labA)).j.id;

    const FIVE = [1, 2, 3, 4, 5].map((n) => ({ id: `q${n}`, question: `Made-up question ${n}?`, options: ["A. one", "B. two"], correct_answer: "A", explanation: "" }));
    const THREE = FIVE.slice(0, 3);
    const quizCount = () => Number((sqlite.prepare("SELECT COUNT(*) AS n FROM competency_quizzes WHERE program_id = ?").get(prog) as any).n);
    const make = (body: Record<string, unknown>) => call("POST", `/api/veritacomp/programs/${prog}/quizzes`, { title: "Made-up Quiz", questions: FIVE, ...body }, EDITOR.token, labA);
    const stored = (id: number) => (sqlite.prepare("SELECT pass_score FROM competency_quizzes WHERE id = ?").get(id) as any)?.pass_score ?? null;

    // 1.
    const qc = (sqlite.prepare("PRAGMA table_info(competency_quizzes)").all() as any[]).find((c) => c.name === "pass_score");
    const rc = (sqlite.prepare("PRAGMA table_info(competency_quiz_results)").all() as any[]).find((c) => c.name === "pass_score");
    check("1. pass_score on competency_quizzes and competency_quiz_results, INTEGER, no default", qc?.type === "INTEGER" && qc?.dflt_value == null && rc?.type === "INTEGER" && rc?.dflt_value == null, JSON.stringify({ qc, rc }));

    // 2.
    const before = quizCount();
    const refusals = await Promise.all([{}, { passScore: "" }, { passScore: null }, { passScore: 0 }, { passScore: 101 }, { passScore: 80.5 }, { passScore: "eighty" }].map((b) => make(b)));
    check("2a. no passing score, a blank, null, 0, 101, 80.5 and a word are each refused 400 PASS_SCORE_REQUIRED, nothing stored",
      refusals.every((r) => r.s === 400 && r.j.code === "PASS_SCORE_REQUIRED") && quizCount() === before, refusals.map((r) => `${r.s}/${r.j.code}`).join(" "));
    const q80 = await make({ title: "Made-up 80 Quiz", passScore: 80 });
    const q80Id = Number(q80.j.id);
    const list = await call("GET", `/api/veritacomp/programs/${prog}/quizzes`, undefined, EDITOR.token, labA);
    check("2b. a typed 80 is stored, answered and on the program's list", q80.s === 200 && q80.j.pass_score === 80 && stored(q80Id) === 80
      && (list.j || []).find((q: any) => q.id === q80Id)?.pass_score === 80, JSON.stringify(q80.j));
    const q80s = await make({ title: "Made-up String Quiz", passScore: "75" });
    check("2c. a typed \"75\" from a form field is read as 75", q80s.s === 200 && stored(Number(q80s.j.id)) === 75, `${q80s.s} ${stored(Number(q80s.j.id))}`);

    // 3.
    const put = (id: number, extra: Record<string, unknown>) => call("PUT", `/api/veritacomp/quizzes/${id}`, { title: "Made-up 80 Quiz", questions: FIVE, ...extra }, EDITOR.token, labA);
    const kept = await put(q80Id, {});
    const bad = await put(q80Id, { passScore: 0 });
    const afterBad = stored(q80Id);
    const to90 = await put(q80Id, { passScore: 90 });
    const at90 = stored(q80Id);
    await put(q80Id, { passScore: 80 });
    check("3. edit keeps 80 when left out, refuses 0 (still 80), and changes it to 90 and back when sent",
      kept.s === 200 && kept.j.pass_score === 80 && bad.s === 400 && bad.j.code === "PASS_SCORE_REQUIRED" && afterBad === 80 && to90.j.pass_score === 90 && at90 === 90 && stored(q80Id) === 80,
      JSON.stringify({ kept: kept.j.pass_score, bad: bad.s, afterBad, at90, end: stored(q80Id) }));

    // 4.
    sqlite.prepare("UPDATE competency_quizzes SET lab_id = ? WHERE program_id = ?").run(labA, prog);
    await call("POST", `/api/veritacomp/quizzes/${q80Id}/assignments`, { staff_employee_ids: [annId, bobId] }, EDITOR.token, labA);
    const openFor = async (u: { token: string }, quiz: number, sid: number) => {
      const l = await call("GET", `/api/staff-portal-session/quizzes?employee_id=${sid}`, undefined, u.token);
      return { list: l, open: (l.j.quizzes || []).find((q: any) => q.quiz_id === quiz && q.status === "assigned") };
    };
    const take = async (u: { token: string }, quiz: number, sid: number, questions: any[], right: number) => {
      const { open } = await openFor(u, quiz, sid);
      const toTake = await call("GET", `/api/staff-portal-session/quizzes/${open?.assignment_id}?employee_id=${sid}`, undefined, u.token);
      const answers = questions.map((q, i) => ({ question_id: q.id, selected_answer: i < right ? "A" : "B" }));
      const r = await call("POST", `/api/staff-portal-session/quizzes/${open?.assignment_id}/attempt`, { employee_id: sid, answers, typed_signature: "Made Up" }, u.token);
      return { ...r, toTake, listed: open, assignmentId: open?.assignment_id };
    };
    const ann = await take(ANN, q80Id, annId, FIVE, 4);
    const annRow = sqlite.prepare("SELECT score, passed, pass_score FROM competency_quiz_results WHERE id = ?").get(ann.j.id) as any;
    check("4a. the open attempt on the list and the quiz to take both name 80", ann.listed?.pass_score === 80 && ann.toTake.j.pass_score === 80, JSON.stringify({ l: ann.listed?.pass_score, t: ann.toTake.j.pass_score }));
    check("4b. 4 of 5 at 80: score 80, Pass, and 80 recorded on the result and in the answer", ann.s === 200 && ann.j.score === 80 && ann.j.passed === true && ann.j.pass_score === 80
      && annRow?.score === 80 && annRow?.passed === 1 && annRow?.pass_score === 80, JSON.stringify({ j: { s: ann.j.score, p: ann.j.passed, ps: ann.j.pass_score }, annRow }));
    const bob = await take(BOB, q80Id, bobId, FIVE, 3);
    check("4c. 3 of 5 at 80: score 60, not passed, 80 recorded", bob.j.score === 60 && bob.j.passed === false && bob.j.pass_score === 80, JSON.stringify(bob.j).slice(0, 200));
    const done = (await openFor(ANN, q80Id, annId)).list.j.quizzes.find((q: any) => q.quiz_id === q80Id && q.status === "completed");
    check("4d. the completed attempt on the staff list names the 80 it was graded at", done?.pass_score === 80 && done?.passed === 1, JSON.stringify(done));
    const again = await call("POST", `/api/staff-portal-session/quizzes/${ann.assignmentId}/attempt`, { employee_id: annId, answers: [], typed_signature: "Made Up" }, ANN.token);
    check("4e. submitting again returns the attempt on record with its 80", again.j.already_completed === true && again.j.pass_score === 80, JSON.stringify(again.j));

    // 5.
    const q67 = Number((await call("POST", `/api/veritacomp/programs/${prog}/quizzes`, { title: "Made-up 67 Quiz", questions: THREE, passScore: 67 }, EDITOR.token, labA)).j.id);
    const q68 = Number((await call("POST", `/api/veritacomp/programs/${prog}/quizzes`, { title: "Made-up 68 Quiz", questions: THREE, passScore: 68 }, EDITOR.token, labA)).j.id);
    sqlite.prepare("UPDATE competency_quizzes SET lab_id = ? WHERE id IN (?, ?)").run(labA, q67, q68);
    await call("POST", `/api/veritacomp/quizzes/${q67}/assignments`, { staff_employee_ids: [annId] }, EDITOR.token, labA);
    await call("POST", `/api/veritacomp/quizzes/${q68}/assignments`, { staff_employee_ids: [annId] }, EDITOR.token, labA);
    const at67 = await take(ANN, q67, annId, THREE, 2), at68 = await take(ANN, q68, annId, THREE, 2);
    check("5. 2 of 3 reads 67%: Pass at a passing score of 67, not passed at 68", at67.j.score === 67 && at67.j.passed === true && at68.j.score === 67 && at68.j.passed === false,
      JSON.stringify({ a: [at67.j.score, at67.j.passed], b: [at68.j.score, at68.j.passed] }));

    // 6.
    const qOld = Number((await call("POST", `/api/veritacomp/programs/${prog}/quizzes`, { title: "Made-up Older Quiz", questions: FIVE, passScore: 50 }, EDITOR.token, labA)).j.id);
    sqlite.prepare("UPDATE competency_quizzes SET lab_id = ?, pass_score = NULL WHERE id = ?").run(labA, qOld); // as a quiz made before this rule
    await call("POST", `/api/veritacomp/quizzes/${qOld}/assignments`, { staff_employee_ids: [calId, annId] }, EDITOR.token, labA);
    const calTake = await take(CAL, qOld, calId, FIVE, 4), annOld = await take(ANN, qOld, annId, FIVE, 5);
    const calRow = sqlite.prepare("SELECT passed, pass_score FROM competency_quiz_results WHERE id = ?").get(calTake.j.id) as any;
    const oldList = await call("GET", `/api/veritacomp/programs/${prog}/quizzes`, undefined, EDITOR.token, labA);
    check("6a. a quiz made before reads 100 to the person taking it, and its list row holds no passing score",
      calTake.toTake.j.pass_score === 100 && (oldList.j || []).find((q: any) => q.id === qOld)?.pass_score === null, `${calTake.toTake.j.pass_score}`);
    check("6b. on it 4 of 5 (80%) is not passed and 5 of 5 passes, each recording 100", calTake.j.passed === false && calTake.j.pass_score === 100 && calRow?.pass_score === 100
      && annOld.j.passed === true && annOld.j.pass_score === 100, JSON.stringify({ cal: calTake.j.passed, calRow, ann: annOld.j.passed }));
    const oldEdit = await call("PUT", `/api/veritacomp/quizzes/${qOld}`, { title: "Made-up Older Quiz", questions: FIVE }, EDITOR.token, labA);
    check("6c. an edit that leaves the passing score out leaves an older quiz as it was (none stored, reads 100)", oldEdit.j.pass_score === 100 && stored(qOld) === null, `${oldEdit.j.pass_score} ${stored(qOld)}`);

    // 7.
    await put(q80Id, { passScore: 90 });
    const results = await call("GET", `/api/veritacomp/quizzes/${q80Id}/results`, undefined, EDITOR.token, labA);
    const annAttempt = (results.j.people || []).find((p: any) => p.staff_employee_id === annId)?.attempts?.[0];
    const annRowAfter = sqlite.prepare("SELECT passed, pass_score FROM competency_quiz_results WHERE id = ?").get(ann.j.id) as any;
    check("7a. after the quiz moves to 90, Ann's 80% stays Pass, recorded at 80, and Results names the quiz's 90 and her 80",
      annRowAfter?.passed === 1 && annRowAfter?.pass_score === 80 && results.j.quiz?.pass_score === 90 && annAttempt?.passed === true && annAttempt?.pass_score === 80,
      JSON.stringify({ annRowAfter, q: results.j.quiz, a: annAttempt && { p: annAttempt.passed, ps: annAttempt.pass_score } }));
    const scores = await call("GET", `${L}/competency/quiz-scores`, undefined, EDITOR.token, labA);
    const scoreRows = scores.j.rows || scores.j || [];
    const annScore = (Array.isArray(scoreRows) ? scoreRows : []).find((r: any) => r.key === `r${ann.j.id}`);
    check("7b. Quiz scores keeps Pass and 80 on Ann's attempt", annScore?.result === "pass" && annScore?.pass_score === 80, JSON.stringify(annScore));
    const { default: ExcelJS } = await import("exceljs");
    const x = await call("GET", `${L}/competency/quiz-scores/export.xlsx`, undefined, EDITOR.token, labA);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.buf);
    const ws = wb.getWorksheet("Quiz Scores");
    const head = (ws.getRow(1).values as any[]).slice(1);
    const rowsX = ws.getSheetValues().slice(2).filter(Boolean) as any[];
    const annX = rowsX.find((r) => r[2] === "Ann Passer" && r[4] === "Made-up 80 Quiz");
    check("7c. the workbook's last column is Passing Score (%), and Ann's row reads 80, Pass", head[head.length - 1] === "Passing Score (%)" && head[7] === "Result" && annX?.[10] === 80 && annX?.[8] === "Pass",
      JSON.stringify({ head, annX }));
    await call("POST", `/api/veritacomp/quizzes/${q80Id}/retake`, { staff_employee_id: bobId }, EDITOR.token, labA);
    const bob2 = await take(BOB, q80Id, bobId, FIVE, 4);
    check("7d. Bob's retake now: 4 of 5 is not passed at 90, recorded at 90", bob2.j.score === 80 && bob2.j.passed === false && bob2.j.pass_score === 90, JSON.stringify({ s: bob2.s, j: bob2.j }).slice(0, 200));
    await put(q80Id, { passScore: 80 });

    // 8.
    const qAuto = Number((await call("POST", `/api/veritacomp/programs/${prog}/quizzes`, { title: "Made-up Auto 60 Quiz", questions: FIVE, passScore: 60, autoRetake: true }, EDITOR.token, labA)).j.id);
    sqlite.prepare("UPDATE competency_quizzes SET lab_id = ? WHERE id = ?").run(labA, qAuto);
    await call("POST", `/api/veritacomp/quizzes/${qAuto}/assignments`, { staff_employee_ids: [bobId] }, EDITOR.token, labA);
    const autoFail = await take(BOB, qAuto, bobId, FIVE, 2);
    const autoPass = await take(BOB, qAuto, bobId, FIVE, 3);
    const autoRows = sqlite.prepare("SELECT attempt_no, status FROM competency_quiz_assignments WHERE quiz_id = ? AND staff_employee_id = ? ORDER BY attempt_no").all(qAuto, bobId) as any[];
    check("8. on an automatic-retake quiz at 60: 40% opens attempt 2, and 60% passes it with no attempt 3",
      autoFail.j.passed === false && autoFail.j.next_attempt?.attempt_no === 2 && autoPass.j.passed === true && autoPass.j.next_attempt == null && autoRows.length === 2,
      JSON.stringify({ f: autoFail.j.next_attempt, p: autoPass.j.passed, rows: autoRows }));

    // 9.
    const compEmp = Number(sqlite.prepare("INSERT INTO competency_employees (user_id, name, title, status, created_at, lab_id, staff_employee_id) VALUES (?, 'Ann Passer', 'Made-up Tech', 'active', ?, ?, ?)")
      .run(OWNER.id, now, labA, annId).lastInsertRowid);
    const onRecord = await call("POST", "/api/veritacomp/quiz-results", { quizId: q80Id, employeeId: compEmp, answers: FIVE.map((q, i) => ({ question_id: q.id, selected_answer: i < 4 ? "A" : "B" })) }, EDITOR.token, labA);
    const recRow = sqlite.prepare("SELECT passed, pass_score FROM competency_quiz_results WHERE id = ?").get(onRecord.j.id) as any;
    check("9. the evaluator's quiz on a record: 4 of 5 passes at 80 and records 80", onRecord.s === 200 && onRecord.j.passed === true && onRecord.j.pass_score === 80 && recRow?.passed === 1 && recRow?.pass_score === 80,
      JSON.stringify({ s: onRecord.s, j: onRecord.j.passed, recRow }));

    // 10.
    const upNone = await call("POST", "/api/admin/competency-quizzes/upload", { secret: ADMIN, programId: prog, title: "Made-up Loaded Quiz", questions: FIVE });
    const upOk = await call("POST", "/api/admin/competency-quizzes/upload", { secret: ADMIN, programId: prog, title: "Made-up Loaded Quiz", questions: FIVE, passScore: 70 });
    const upId = Number(upOk.j.id);
    const adminKeep = await call("PUT", `/api/admin/competency-quizzes/${upId}`, { secret: ADMIN, title: "Made-up Loaded Quiz", questions: FIVE });
    const keptAdmin = stored(upId);
    await call("PUT", `/api/admin/competency-quizzes/${upId}`, { secret: ADMIN, title: "Made-up Loaded Quiz", questions: FIVE, passScore: 75 });
    check("10. the admin upload refuses a quiz with no passing score and stores a typed 70; the admin edit keeps it when left out and changes it when sent",
      upNone.s === 400 && upNone.j.code === "PASS_SCORE_REQUIRED" && upOk.s === 200 && adminKeep.s === 200 && keptAdmin === 70 && stored(upId) === 75,
      JSON.stringify({ none: upNone.s, ok: upOk.s, keptAdmin, end: stored(upId) }));

    // 11. The audit lists a quiz whose option text doesn't start with its letter ("True" is A), as the old screens misread.
    const TF = [1, 2].map((n) => ({ id: `t${n}`, question: `Made-up true or false ${n}?`, options: ["True", "False"], correct_answer: "A", explanation: "" }));
    const qTF = Number((await call("POST", `/api/veritacomp/programs/${prog}/quizzes`, { title: "Made-up True False Quiz", questions: TF, passScore: 50 }, EDITOR.token, labA)).j.id);
    sqlite.prepare("UPDATE competency_quizzes SET lab_id = ? WHERE id = ?").run(labA, qTF);
    await call("POST", `/api/veritacomp/quizzes/${qTF}/assignments`, { staff_employee_ids: [annId] }, EDITOR.token, labA);
    const tf = await take(ANN, qTF, annId, TF, 1);
    const audit = await call("GET", `/api/admin/veritacomp/quiz-letter-audit?before=${encodeURIComponent(new Date(Date.now() + 3600_000).toISOString())}`, undefined, undefined, undefined, { "x-admin-secret": ADMIN });
    const att = (audit.j.quizzes || []).find((q: any) => q.quizId === qTF)?.attempts?.find((a: any) => a.resultId === Number(tf.j.id));
    check("11. the letter audit reads a 50% attempt on a quiz set to 50 as a pass at the 50 it was graded at (the old 100 rule read it as a fail)",
      tf.j.passed === true && tf.j.pass_score === 50 && att?.scoreByPosition === 50 && att?.passedByPosition === true, JSON.stringify({ tf: [tf.j.score, tf.j.passed], att }));
  } finally {
    server.close();
  }
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAIL`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
