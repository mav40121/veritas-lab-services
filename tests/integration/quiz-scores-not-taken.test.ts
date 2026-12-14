// tests/integration/quiz-scores-not-taken.test.ts
//
// REQ-186 (Redington, Brandy Morgan 2026-12-14: "to find if a person has completed all of their quizzes, you have to search each
// quiz and look for the individual ... Can we have the option to filter by employee? Or filter all non-completed quizzes?" and
// "Can the Quizzes be sorted by department"). Boots the REAL routes on a scratch DB with made-up people and proves:
//   1. GET .../competency/quiz-scores without ?include is unchanged: no open assignment is listed
//   2. ?include=not_taken adds one row per assigned attempt still open, for people active on the roster: result not_taken, no
//      score, no date, its due date, its attempt number, the quiz's passing score, the quiz's program department
//   3. a completed attempt, someone who left, another lab's open assignment and another customer's are not listed
//   4. every row carries a department: a quiz's is its program's, an Element 6 score's is its instrument's VeritaMap category
//   5. reach is unchanged: ?staffEmployeeId gives one person's scores and open quizzes; a Staff login sees only their own;
//      a view-only seat is refused
//   6. the workbook keeps its columns (Passing Score (%) last); an open attempt's Result cell reads "Not taken, due <date>";
//      ?result=not_taken and ?dept cut it as the screen does
//   7. shared/quizScores.ts filters by department and Not taken, and offers the departments the rows hold
// Run: npm run test:quiz-scores-not-taken
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { filterQuizScores, quizScoreChoices } = await import("../../shared/quizScores");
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
  const call = async (method: string, path: string, body: unknown, token: string, labHeader?: number) => {
    const headers: Record<string, string> = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
    if (labHeader) headers["X-Active-Lab-Id"] = String(labHeader);
    const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const buf = Buffer.from(await r.arrayBuffer());
    const text = buf.toString("utf8");
    let j: any = {}; try { j = JSON.parse(text); } catch { /* not JSON */ }
    return { s: r.status, j, text, buf };
  };
  const register = async (tag: string) => {
    const email = `qsnt-${tag.toLowerCase()}-${stamp}@example.test`;
    const reg = await (await fetch(base + "/api/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "Testpass123", name: `QSNT ${tag}`, hipaa_acknowledged: true }) })).json();
    const id = Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email) as any)?.id);
    return { email, id, token: reg.token as string };
  };
  const provision = async (email: string, labName: string) => Number((await (await fetch(base + "/api/admin/provision-demo-lab", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, ownerEmail: email, labName, plan: "hospital" }) })).json()).labId);
  const member = (lab: number, userId: number, role = "staff") => sqlite.prepare(
    `INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, '{}', 'active', 0, ?, ?, ?)`
  ).run(lab, userId, role, now, now, now);
  const seat = (ownerId: number, lab: number, u: { id: number; email: string }, type: string, perms: string, rosterId: number | null) => sqlite.prepare(
    `INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`
  ).run(ownerId, u.email, u.id, now, now, perms, `qsnt-${u.id}-${lab}-${type}-${stamp}`, lab, type, rosterId);

  try {
    // ── Fixture ──
    const OWNER = await register("Owner"), VIEWER = await register("Viewer"), SAM = await register("Sam"), OWNER2 = await register("Owner2");
    const labA = await provision(OWNER.email, "Made-up Open Quiz Lab");
    const labOther = await provision(OWNER2.email, "Made-up Other Customer");
    sqlite.prepare("UPDATE labs SET plan = 'hospital', subscription_status = 'active', clia_number = '11D7654393' WHERE id = ?").run(labA);
    const L = `/api/labs/${labA}`;
    await call("POST", `${L}/staff/lab`, { labName: "Made-up Open Quiz Lab", cliaNumber: "11D7654393", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, OWNER.token);
    const person = async (last: string, first: string) =>
      Number((await call("POST", `${L}/staff/employees`, { lastName: last, firstName: first, highestComplexity: "M", performsTesting: true, hireDate: "2019-03-01" }, OWNER.token)).j.id);
    const samId = await person("Opener", "Sam"), zedId = await person("Finisher", "Zed"), noraId = await person("Typist", "Nora"), leftId = await person("Gone", "Lee");
    member(labA, VIEWER.id); seat(OWNER.id, labA, VIEWER, "view_only", '{"mode":"view_all"}', null);
    member(labA, SAM.id); seat(OWNER.id, labA, SAM, "staff_portal", '{"mode":"view_all"}', samId);

    const mapId = (await call("POST", `${L}/veritamap/maps`, { name: "Core" }, OWNER.token)).j.id;
    const t = (analyte: string, specialty: string) => ({ analyte, specialty, complexity: "MODERATE", active: 1 });
    await call("POST", `/api/admin/veritamap/seed-map?secret=${ADMIN}`, { mapId, defaultActive: 1, instruments: [
      { name: "Made-up Hematology Analyzer", category: "Hematology", tests: [t("Analyte H", "Hematology")] },
    ] }, OWNER.token);
    const H = Number((sqlite.prepare("SELECT id FROM veritamap_instruments WHERE instrument_name = ? AND map_id = ?").get("Made-up Hematology Analyzer", mapId) as any)?.id);
    sqlite.prepare("INSERT INTO staff_employee_instruments (employee_id, instrument_id, created_at) VALUES (?, ?, ?)").run(noraId, H, now);

    const QUESTIONS = [
      { id: "q1", question: "Made-up question one?", options: ["A. first", "B. second"], correct_answer: "A", explanation: "Made-up reason one." },
      { id: "q2", question: "Made-up question two?", options: ["A. first", "B. second"], correct_answer: "B", explanation: "Made-up reason two." },
    ];
    const program = async (name: string, department: string) => (await call("POST", `${L}/competency/programs`, { name, department, type: "technical" }, OWNER.token, labA)).j.id;
    const quiz = async (prog: number, title: string, passScore: number) => {
      const id = Number((await call("POST", `/api/veritacomp/programs/${prog}/quizzes`, { passScore, title, questions: QUESTIONS }, OWNER.token, labA)).j.id);
      sqlite.prepare("UPDATE competency_quizzes SET lab_id = ? WHERE id = ?").run(labA, id);
      return id;
    };
    const chem = await program("Made-up Chemistry", "Chemistry"), micro = await program("Made-up Microbiology", "Microbiology");
    const chemQuiz = await quiz(chem, "Made-up Chemistry Quiz", 80), microQuiz = await quiz(micro, "Made-up Micro Quiz", 100);
    const assign = (quizId: number, ids: number[], due?: string) => call("POST", `/api/veritacomp/quizzes/${quizId}/assignments`, { staff_employee_ids: ids, ...(due ? { due_date: due } : {}) }, OWNER.token, labA);
    const a1 = await assign(chemQuiz, [samId, zedId, leftId], "2026-12-31");
    const a2 = await assign(microQuiz, [samId], "2027-01-15");
    // Zed takes his (it's completed, so it isn't open); Lee leaves the lab with his still open.
    const zedAssign = Number((sqlite.prepare("SELECT id FROM competency_quiz_assignments WHERE quiz_id = ? AND staff_employee_id = ?").get(chemQuiz, zedId) as any)?.id);
    const zedComp = Number(sqlite.prepare("INSERT INTO competency_employees (user_id, lab_id, name, title, staff_employee_id, created_at) VALUES (?, ?, 'Zed Finisher', '', ?, ?)").run(OWNER.id, labA, zedId, now).lastInsertRowid);
    const zedResult = Number(sqlite.prepare("INSERT INTO competency_quiz_results (quiz_id, employee_id, staff_employee_id, answers, score, passed, pass_score, date_taken, source, created_at) VALUES (?, ?, ?, '[]', 100, 1, 80, '2026-12-10', 'staff_portal', ?)").run(chemQuiz, zedComp, zedId, now).lastInsertRowid);
    sqlite.prepare("UPDATE competency_quiz_assignments SET status = 'completed', completed_result_id = ?, completed_at = ? WHERE id = ?").run(zedResult, now, zedAssign);
    sqlite.prepare("UPDATE staff_employees SET status = 'inactive' WHERE id = ?").run(leftId);
    // Nora: a typed Element 6 score on the Hematology analyzer.
    const typed = await call("PUT", `${L}/competency/employee/${noraId}/test-system/${H}`, { elements: [{ num: 1, specimenId: "S-1" }, { num: 6, quizId: "Paper hematology quiz", score: 92, dateTaken: "2026-11-02", passed: true }] }, OWNER.token, labA);
    // Another customer's open assignment.
    const otherQuiz = Number(sqlite.prepare("INSERT INTO competency_quizzes (user_id, lab_id, title, questions, created_at) VALUES (?, ?, 'Elsewhere Quiz', '[]', ?)").run(OWNER2.id, labOther, now).lastInsertRowid);
    await call("POST", `/api/labs/${labOther}/staff/lab`, { labName: "Made-up Other Customer", cliaNumber: "11D7654394", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, OWNER2.token);
    const otherEmp = Number((await call("POST", `/api/labs/${labOther}/staff/employees`, { lastName: "Person", firstName: "Elsewhere", highestComplexity: "M", performsTesting: true, hireDate: "2019-03-01" }, OWNER2.token)).j.id);
    sqlite.prepare("INSERT INTO competency_quiz_assignments (quiz_id, staff_employee_id, lab_id, assigned_by_user_id, assigned_at, status) VALUES (?, ?, ?, ?, ?, 'assigned')").run(otherQuiz, otherEmp, labOther, OWNER2.id, now);
    check("0. fixture: two programs, two quizzes, four assignments (one completed, one for someone who left), a typed score",
      labA > 0 && chemQuiz > 0 && microQuiz > 0 && a1.s === 200 && a2.s === 200 && zedAssign > 0 && typed.s === 200,
      `${a1.s} ${JSON.stringify(a1.j).slice(0, 120)} ${a2.s} ${typed.s} ${typed.j.error ?? ""}`);

    // ── 1. Unchanged without ?include ──
    const url = `${L}/competency/quiz-scores`;
    const plain = await call("GET", url, undefined, OWNER.token, labA);
    const plainRows: any[] = plain.j.rows || [];
    check("1. without ?include no open assignment is listed (Zed's score and Nora's typed score only)",
      plain.s === 200 && plainRows.length === 2 && !plainRows.some((r) => r.result === "not_taken"), `${plain.s} ${plainRows.map((r) => r.result).join(",")}`);

    // ── 2-4. With ?include=not_taken ──
    const all = await call("GET", `${url}?include=not_taken`, undefined, OWNER.token, labA);
    const rows: any[] = all.j.rows || [];
    const open = rows.filter((r) => r.result === "not_taken");
    const samChem = open.find((r) => r.staff_employee_id === samId && r.quiz_id === chemQuiz);
    const samMicro = open.find((r) => r.staff_employee_id === samId && r.quiz_id === microQuiz);
    check("2a. two open attempts, both Sam's", all.s === 200 && open.length === 2 && open.every((r) => r.staff_employee_id === samId), `${open.length} ${JSON.stringify(open.map((r) => [r.staff_employee_id, r.quiz_id]))}`);
    check("2b. an open row has no score and no date, its due date, attempt 1, the quiz's passing score and Assigned quiz",
      !!samChem && samChem.score === null && samChem.date_taken === null && samChem.due_date === "2026-12-31" && samChem.attempt_no === 1
        && samChem.pass_score === 80 && samChem.source === "assigned" && samChem.person_name === "Sam Opener" && samChem.quiz_title === "Made-up Chemistry Quiz",
      JSON.stringify(samChem));
    check("2c. each open row carries its quiz's program department", samChem?.department === "Chemistry" && samMicro?.department === "Microbiology" && samMicro?.pass_score === 100, `${samChem?.department} ${samMicro?.department}`);
    check("3a. Zed's completed attempt is his score, not an open row", rows.filter((r) => r.staff_employee_id === zedId).length === 1 && rows.find((r) => r.staff_employee_id === zedId)?.result === "pass");
    check("3b. Lee, who left, isn't listed; nor is another customer's open assignment",
      !rows.some((r) => r.staff_employee_id === leftId) && !rows.some((r) => r.quiz_title === "Elsewhere Quiz") && rows.length === 4, `${rows.length}`);
    const zedRow = rows.find((r) => r.staff_employee_id === zedId), noraRow = rows.find((r) => r.source === "element6");
    check("4. a quiz's department is its program's; an Element 6 score's is its instrument's VeritaMap category",
      zedRow?.department === "Chemistry" && noraRow?.department === "Hematology", `${zedRow?.department} ${noraRow?.department}`);
    check("4b. open rows sort after the dated scores", rows.findIndex((r) => r.result === "not_taken") > rows.findIndex((r) => r.date_taken != null));

    // ── 5. Reach ──
    const one = await call("GET", `${url}?include=not_taken&staffEmployeeId=${samId}`, undefined, OWNER.token, labA);
    check("5a. ?staffEmployeeId gives one person's open quizzes (Sam: two, both open)", one.s === 200 && one.j.rows.length === 2 && one.j.rows.every((r: any) => r.result === "not_taken" && r.staff_employee_id === samId), `${one.s} ${one.j.rows?.length}`);
    const samOwn = await call("GET", `${url}?include=not_taken`, undefined, SAM.token, labA);
    check("5b. a Staff login sees only their own, open ones included", samOwn.s === 200 && samOwn.j.own_only === true && samOwn.j.rows.length === 2 && samOwn.j.rows.every((r: any) => r.staff_employee_id === samId), `${samOwn.s} ${samOwn.j.rows?.length}`);
    const viewer = await call("GET", `${url}?include=not_taken`, undefined, VIEWER.token, labA);
    check("5c. a view-only seat is still refused", viewer.s === 403 && viewer.j.code === "QUIZ_RESULTS_EDIT_ONLY", `${viewer.s} ${viewer.j.code}`);

    // ── 6. Workbook ──
    const ExcelJS = (await import("exceljs")).default;
    const sheet = async (qs: string) => {
      const x = await call("GET", `${url}/export.xlsx?${qs}`, undefined, OWNER.token, labA);
      const wb = new ExcelJS.Workbook();
      if (x.s === 200) await wb.xlsx.load(x.buf as any);
      const ws = wb.getWorksheet("Quiz Scores");
      const head = ws ? (ws.getRow(1).values as any[]).slice(1) : [];
      const data: any[][] = [];
      ws?.eachRow((row, n) => { if (n > 1) data.push(row.values as any[]); });
      const about = wb.getWorksheet("About");
      const aboutText: string[] = [];
      about?.eachRow((row) => aboutText.push(String(row.getCell(1).value ?? "")));
      return { s: x.s, head, data, about: aboutText.join(" | ") };
    };
    const wbAll = await sheet("include=not_taken");
    check("6a. the columns are unchanged: Passing Score (%) last, Result eighth", wbAll.s === 200 && wbAll.head[wbAll.head.length - 1] === "Passing Score (%)" && wbAll.head[7] === "Result" && wbAll.head.length === 10, JSON.stringify(wbAll.head));
    check("6b. an open attempt's Result cell reads 'Not taken, due <date>' with no score and no date", wbAll.data.some((r) => r[8] === "Not taken, due 2026-12-31" && (r[7] === "" || r[7] == null) && (r[1] === "" || r[1] == null) && r[10] === 80), JSON.stringify(wbAll.data.map((r) => r[8])));
    check("6c. the About sheet counts the open attempts", /2 Not taken/.test(wbAll.about), wbAll.about.slice(0, 400));
    const wbOpen = await sheet("include=not_taken&result=not_taken");
    check("6d. ?result=not_taken holds only the open attempts", wbOpen.s === 200 && wbOpen.data.length === 2 && wbOpen.data.every((r) => String(r[8]).startsWith("Not taken")), `${wbOpen.data.length}`);
    const wbMicro = await sheet("include=not_taken&dept=Microbiology");
    check("6e. ?dept=Microbiology holds only that department's rows", wbMicro.s === 200 && wbMicro.data.length === 1 && wbMicro.data[0][4] === "Made-up Micro Quiz", `${wbMicro.data.length} ${wbMicro.data[0]?.[4]}`);
    const wbPlain = await sheet("");
    check("6f. without ?include the workbook is as before (no open attempts)", wbPlain.s === 200 && wbPlain.data.length === 2 && !wbPlain.data.some((r) => String(r[8]).startsWith("Not taken")), `${wbPlain.data.length}`);

    // ── 7. Shared filters ──
    const choices = quizScoreChoices(rows as any);
    check("7a. the departments come from the rows, sorted", JSON.stringify(choices.departments) === JSON.stringify(["Chemistry", "Hematology", "Microbiology"]), JSON.stringify(choices.departments));
    check("7b. filters by department and by Not taken",
      filterQuizScores(rows as any, { dept: "Chemistry" }).length === 2
        && filterQuizScores(rows as any, { result: "not_taken" }).length === 2
        && filterQuizScores(rows as any, { dept: "Chemistry", result: "not_taken" }).length === 1
        && filterQuizScores(rows as any, { dept: "Other" }).length === 0);
    check("7c. a row with no department reads Other", filterQuizScores([{ ...rows[0], department: null }] as any, { dept: "Other" }).length === 1
      && JSON.stringify(quizScoreChoices([{ ...rows[0], department: null }, rows[1]] as any).departments.slice(-1)) === JSON.stringify(["Other"]));
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
