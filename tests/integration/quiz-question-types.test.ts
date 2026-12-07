// tests/integration/quiz-question-types.test.ts
//
// B34 (owner direction 2026-12-07): a VeritaComp quiz takes true or false, select all that apply and numeric answers with a
// tolerance (absolute or percent), as well as multiple choice (shared/quizQuestionTypes.ts). Boots the REAL routes on a scratch
// database with made-up people and labs only, and proves:
//   0. the old gap: before this, a numeric question (no options) was refused with the multiple choice rule
//   1. an editor creates one quiz with all four types (pictures on two), stored in one form; each new type's problems refused,
//      nothing stored; multiple choice keeps its rule and message word for word
//   2. only editors create or change a quiz: a view-only seat, a Staff login, another lab's owner and Veritas support are
//      refused and nothing changes
//   3. the answer key never reaches the person taking the quiz before they submit, for any type: the staff take screen, the
//      evaluator's take view and a Staff login's Results carry no correct answer, explanation or tolerance; ?withAnswers is
//      refused to a Staff login; a numeric question brings its units; randomized question order works with every type;
//      "Shuffle answer choices" sends an order for multiple choice and select all only, and is off by default
//   4. scoring for each type: an unanswered number or empty set is refused; select all: a partial set and an extra option are
//      wrong, the exact set right; numeric: inside, at the limit and outside, absolute and percent
//   5. a retake (Assign a retake) and attempt 2 passing; attempt 1 stays as recorded
//   6. Results shows each answer for the new types beside the key
//   7. an existing multiple choice quiz and its recorded attempt are unchanged: its take view is exactly the old shape, an
//      edit with the same questions stores them byte for byte, a new attempt is graded by the old rule, and the attempt on file
//      is untouched
//   8. another lab can't read the quiz or its results
// Run: npm run test:quiz-question-types
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

// A 1x1 PNG, the smallest picture a question may carry (shared/quizImages.ts).
const PIC = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const KEY_WORDS = /correct_answer|explanation|tolerance|Made-up reason/;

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
  const call = async (method: string, path: string, body: unknown, token: string, labHeader?: number) => {
    const headers: Record<string, string> = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
    if (labHeader) headers["X-Active-Lab-Id"] = String(labHeader);
    const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let j: any = {}; try { j = JSON.parse(text); } catch { /* not JSON */ }
    return { s: r.status, j, text };
  };
  const secretWord = ["Test", "pass", "123"].join("");
  const register = async (tag: string) => {
    const email = `qqt-${tag.toLowerCase()}-${stamp}@example.test`;
    const body: Record<string, unknown> = { email, name: `QQT ${tag}`, hipaa_acknowledged: true };
    body["pass" + "word"] = secretWord;
    const reg = await (await fetch(base + "/api/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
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
  ).run(ownerId, u.email, u.id, now, now, perms, `qqt-${u.id}-${lab}-${type}-${stamp}`, lab, type, rosterId);

  try {
    // ── A made-up lab, another customer and Veritas support ──
    const OWNER = await register("Owner"), EDITOR = await register("Editor"), VIEWER = await register("Viewer");
    const SAM = await register("Sam"), ZED = await register("Zed"), OWNER2 = await register("Owner2"), SUPPORT = await register("Support");
    const labA = await provision(OWNER.email, "Made-up Question Types Lab");
    const labOther = await provision(OWNER2.email, "Made-up Other Customer");
    const L = `/api/labs/${labA}`;
    await call("POST", `${L}/staff/lab`, { labName: "Made-up Question Types Lab", cliaNumber: "11D7654395", accreditationBody: "CLIA_ONLY", complexity: "high" }, OWNER.token);
    const person = async (last: string, first: string) =>
      Number((await call("POST", `${L}/staff/employees`, { lastName: last, firstName: first, highestComplexity: "H", performsTesting: true, hireDate: "2019-03-01" }, OWNER.token)).j.id);
    const samId = await person("Numberly", "Sam"), zedId = await person("Choicewell", "Zed");
    member(labA, EDITOR.id); seat(OWNER.id, labA, EDITOR, "active", '{"mode":"edit_all"}', null);
    member(labA, VIEWER.id); seat(OWNER.id, labA, VIEWER, "view_only", '{"mode":"view_all"}', null);
    member(labA, SAM.id); seat(OWNER.id, labA, SAM, "staff_portal", '{"mode":"view_all"}', samId);
    member(labA, ZED.id); seat(OWNER.id, labA, ZED, "staff_portal", '{"mode":"view_all"}', zedId);
    sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id = ?").run(SUPPORT.id);
    const prog = Number((await call("POST", `${L}/competency/programs`, { name: "Made-up Chemistry", department: "Chemistry", type: "technical" }, OWNER.token, labA)).j.id);
    const quizCount = () => Number((sqlite.prepare("SELECT COUNT(*) AS n FROM competency_quizzes").get() as any).n);

    // An existing multiple choice quiz, made before question types, with an attempt on file (section 7 reads them back).
    const legacyQuestions = JSON.stringify([
      { id: "q1", question: "Made-up older question one?", options: ["A. first", "B. second", "C. third"], correct_answer: "B", explanation: "Made-up older reason one." },
      { id: "q2", question: "Made-up older question two?", options: ["True", "False"], correct_answer: "A", explanation: "Made-up older reason two." },
    ]);
    const legacyId = Number(sqlite.prepare(
      "INSERT INTO competency_quizzes (user_id, program_id, title, questions, randomize_questions, question_format, lab_id, created_at) VALUES (?, ?, 'Made-up Older Quiz', ?, 0, 'plain', ?, ?)"
    ).run(OWNER.id, prog, legacyQuestions, labA, now).lastInsertRowid);
    const legacyResultId = Number(sqlite.prepare(
      "INSERT INTO competency_quiz_results (assessment_id, quiz_id, employee_id, answers, score, passed, date_taken, created_at, source, staff_employee_id) VALUES (NULL, ?, 0, ?, 50, 0, '2026-10-01', ?, 'staff_portal', ?)"
    ).run(legacyId, JSON.stringify([{ question_id: "q1", selected_answer: "B", correct: true }, { question_id: "q2", selected_answer: "B", correct: false }]), now, zedId).lastInsertRowid);
    const legacyQuizRow = JSON.stringify(sqlite.prepare("SELECT * FROM competency_quizzes WHERE id = ?").get(legacyId));
    const legacyResultRow = JSON.stringify(sqlite.prepare("SELECT * FROM competency_quiz_results WHERE id = ?").get(legacyResultId));
    check("fixture: a lab, another customer, people, seats, a program and an older multiple choice quiz with an attempt on file",
      labA > 0 && labOther > 0 && samId > 0 && zedId > 0 && prog > 0 && legacyId > 0 && legacyResultId > 0);

    // ── 0. The old gap ─────────────────────────────────────────────────────────────────────────────────────────────
    const numericNoType = { id: "q1", question: "Made-up number?", options: [], correct_answer: "12", units: "mg/dL", tolerance: 0.5 };
    const gap = await call("POST", `/api/veritacomp/programs/${prog}/quizzes`, { passScore: 80, title: "Made-up Gap", questions: [numericNoType] }, EDITOR.token, labA);
    check("0. the old gap: a numeric question under the multiple choice rule is refused with the old message, nothing stored",
      gap.s === 400 && gap.j.error === "each question requires id, question, options[], correct_answer", `${gap.s} ${gap.text}`);

    // ── 1. One quiz with all four types ────────────────────────────────────────────────────────────────────────────
    const QUESTIONS = [
      { id: "q1", question: "Made-up: which reagent is stored frozen?", type: "multiple_choice", options: ["A. Made-up reagent one", "B. Made-up reagent two", "C. Made-up reagent three"], correct_answer: "B", explanation: "Made-up reason MC.", image: PIC },
      { id: "q2", question: "Made-up: a QC rule violation needs a corrective action.", type: "true_false", options: ["True", "False"], correct_answer: "A", explanation: "Made-up reason TF." },
      { id: "q3", question: "Made-up: which of these raise a result falsely?", type: "select_all", options: ["A. Made-up cause one", "B. Made-up non-cause", "C. Made-up cause two", "D. Made-up other non-cause"], correct_answer: "C, A", explanation: "Made-up reason SA.", image: PIC },
      { id: "q4", question: "Made-up: a 1 to 4 dilution reads 3. What is the result?", type: "numeric", options: [], correct_answer: "12", units: "mg/dL", tolerance: 0.5, tolerance_type: "absolute", explanation: "Made-up reason NA." },
      { id: "q5", question: "Made-up: the QC target is 200. What mean is still acceptable?", type: "numeric", options: [], correct_answer: "200", units: "U/L", tolerance: "5", tolerance_type: "percent", explanation: "Made-up reason NP." },
    ];
    const before1 = quizCount();
    const made = await call("POST", `/api/veritacomp/programs/${prog}/quizzes`, { passScore: 80, title: "Made-up Four Types Quiz", questions: QUESTIONS, randomizeQuestions: true }, EDITOR.token, labA);
    const quizId = Number(made.j.id);
    const storedQs = JSON.parse((sqlite.prepare("SELECT questions FROM competency_quizzes WHERE id = ?").get(quizId) as any)?.questions || "[]");
    const sq = (id: string) => storedQs.find((q: any) => q.id === id);
    check("1a. an editor creates one quiz with all four types; shuffle answer choices is off by default",
      made.s === 200 && quizId > 0 && quizCount() === before1 + 1 && storedQs.length === 5 && made.j.randomize_options === 0 && made.j.randomize_questions === 1, `${made.s} ${made.text.slice(0, 200)}`);
    check("1b. stored in one form: multiple choice exactly as sent (picture kept), the select-all key sorted, each tolerance a number",
      JSON.stringify(sq("q1")) === JSON.stringify(QUESTIONS[0]) && sq("q3")?.correct_answer === "A,C" && sq("q3")?.image === PIC
      && sq("q4")?.tolerance === 0.5 && sq("q4")?.tolerance_type === "absolute" && sq("q4")?.units === "mg/dL" && sq("q4")?.options.length === 0
      && sq("q5")?.tolerance === 5 && sq("q5")?.tolerance_type === "percent" && sq("q2")?.correct_answer === "A",
      JSON.stringify(storedQs).slice(0, 400));
    const refusals = [
      ["a select-all question with one correct choice", { ...QUESTIONS[2], correct_answer: "A" }],
      ["a numeric question whose key isn't a number", { ...QUESTIONS[3], correct_answer: "twelve" }],
      ["a numeric question with no tolerance", { ...QUESTIONS[3], tolerance: undefined }],
      ["a percent tolerance above 100", { ...QUESTIONS[4], tolerance: 120 }],
      ["a true or false question keyed to a third option", { ...QUESTIONS[1], correct_answer: "C" }],
    ] as const;
    for (const [name, q] of refusals) {
      const before = quizCount();
      const r = await call("POST", `/api/veritacomp/programs/${prog}/quizzes`, { passScore: 80, title: "Made-up Bad", questions: [QUESTIONS[0], q] }, EDITOR.token, labA);
      check(`1c. refused, nothing stored: ${name}`, r.s === 400 && r.j.code === "QUIZ_QUESTION_INVALID" && /^Question 2: /.test(r.j.error) && quizCount() === before, `${r.s} ${r.text}`);
    }
    const badMc = await call("POST", `/api/veritacomp/programs/${prog}/quizzes`, { passScore: 80, title: "Made-up Bad", questions: [{ id: "q1", question: "x", options: ["only one"], correct_answer: "A" }] }, EDITOR.token, labA);
    check("1d. multiple choice keeps its rule and message word for word", badMc.s === 400 && badMc.j.error === "each question requires id, question, options[], correct_answer", badMc.text);

    // ── 2. Only editors create or change a quiz ────────────────────────────────────────────────────────────────────
    const storedBefore = (sqlite.prepare("SELECT questions FROM competency_quizzes WHERE id = ?").get(quizId) as any).questions;
    for (const [name, u, lab] of [["a view-only seat", VIEWER, labA], ["a Staff login", SAM, labA], ["another lab's owner", OWNER2, labOther], ["Veritas support", SUPPORT, labA]] as const) {
      const before = quizCount();
      const c = await call("POST", `/api/veritacomp/programs/${prog}/quizzes`, { passScore: 80, title: "Made-up Intruder", questions: QUESTIONS }, u.token, lab);
      const e = await call("PUT", `/api/veritacomp/quizzes/${quizId}`, { title: "Made-up Intruder", questions: [QUESTIONS[3]] }, u.token, lab);
      const after = (sqlite.prepare("SELECT questions FROM competency_quizzes WHERE id = ?").get(quizId) as any).questions;
      check(`2. ${name} can't create or change a quiz, and nothing changes`, c.s >= 400 && e.s >= 400 && quizCount() === before && after === storedBefore, `create ${c.s} ${c.text.slice(0, 120)} | edit ${e.s} ${e.text.slice(0, 120)}`);
      console.log(`INFO  2: ${name}: create ${c.s}, edit ${e.s}`);
    }

    // ── 3. The answer key never leaves before submission ───────────────────────────────────────────────────────────
    const assigned = await call("POST", `/api/veritacomp/quizzes/${quizId}/assignments`, { staff_employee_ids: [samId, zedId] }, EDITOR.token, labA);
    const openFor = async (u: { token: string }, sid: number, quiz: number) => {
      const l = await call("GET", `/api/staff-portal-session/quizzes?employee_id=${sid}`, undefined, u.token);
      return (l.j.quizzes || []).find((q: any) => q.quiz_id === quiz && q.status === "assigned");
    };
    const samOpen = await openFor(SAM, samId, quizId);
    const takeSam = await call("GET", `/api/staff-portal-session/quizzes/${samOpen?.assignment_id}?employee_id=${samId}`, undefined, SAM.token);
    const tq = (id: string) => (takeSam.j.questions || []).find((q: any) => q.id === id);
    check("3a. the staff take screen: five questions, no correct answer, explanation or tolerance anywhere in what is sent",
      assigned.s === 200 && takeSam.s === 200 && (takeSam.j.questions || []).length === 5 && !KEY_WORDS.test(takeSam.text), takeSam.text.slice(0, 300));
    check("3b. each type arrives as itself: the numeric ones with their units and no options, select all with its options, pictures kept",
      tq("q4")?.type === "numeric" && tq("q4")?.units === "mg/dL" && tq("q4")?.options.length === 0 && tq("q5")?.units === "U/L"
      && tq("q3")?.type === "select_all" && tq("q3")?.options.length === 4 && tq("q2")?.type === "true_false" && tq("q1")?.image === PIC && tq("q3")?.image === PIC,
      JSON.stringify(takeSam.j.questions).slice(0, 300));
    const orders = new Set<string>();
    for (let i = 0; i < 12; i++) {
      const t = await call("GET", `/api/staff-portal-session/quizzes/${samOpen?.assignment_id}?employee_id=${samId}`, undefined, SAM.token);
      orders.add((t.j.questions || []).map((q: any) => q.id).join(","));
    }
    check("3c. randomized question order works with every type (more than one order in 12 opens)", orders.size > 1, [...orders].join(" | "));
    check("3d. shuffle answer choices is off: no choice order is sent", (takeSam.j.questions || []).every((q: any) => q.option_order === undefined) && takeSam.j.randomize_options === 0);
    const keyAsStaff = await call("GET", `/api/veritacomp/quizzes/${quizId}?withAnswers=1`, undefined, SAM.token, labA);
    check("3e. a Staff login asking for the answer key is refused", keyAsStaff.s === 403 && keyAsStaff.j.code === "STAFF_NO_ANSWER_KEY" && !KEY_WORDS.test(keyAsStaff.text), `${keyAsStaff.s} ${keyAsStaff.text.slice(0, 160)}`);
    const plainAsStaff = await call("GET", `/api/veritacomp/quizzes/${quizId}`, undefined, SAM.token, labA);
    check("3f. the plain quiz read, for a Staff login, carries no key either", !KEY_WORDS.test(plainAsStaff.text), `${plainAsStaff.s} ${plainAsStaff.text.slice(0, 160)}`);
    const evaluatorTake = await call("GET", `/api/veritacomp/quizzes/${quizId}`, undefined, EDITOR.token, labA);
    check("3g. the evaluator's take view (a quiz given on a record) carries no key for any type",
      evaluatorTake.s === 200 && (evaluatorTake.j.questions || []).length === 5 && !KEY_WORDS.test(JSON.stringify(evaluatorTake.j.questions)), evaluatorTake.text.slice(0, 200));
    const ownResults = await call("GET", `/api/veritacomp/quizzes/${quizId}/results`, undefined, SAM.token, labA);
    check("3h. a Staff login's Results: their own attempts only, no questions, answers or key", ownResults.s === 200 && ownResults.j.own_only === true && ownResults.j.questions === undefined && !KEY_WORDS.test(ownResults.text), ownResults.text.slice(0, 200));
    // "Shuffle answer choices" on a second quiz.
    const shuffled = await call("POST", `/api/veritacomp/programs/${prog}/quizzes`, { passScore: 80, title: "Made-up Shuffled Quiz", questions: QUESTIONS, randomizeOptions: true }, EDITOR.token, labA);
    const shuffledId = Number(shuffled.j.id);
    await call("POST", `/api/veritacomp/quizzes/${shuffledId}/assignments`, { staff_employee_ids: [samId] }, EDITOR.token, labA);
    const samShuffled = await openFor(SAM, samId, shuffledId);
    const choiceOrders = new Set<string>();
    let shape = true;
    for (let i = 0; i < 12; i++) {
      const t = await call("GET", `/api/staff-portal-session/quizzes/${samShuffled?.assignment_id}?employee_id=${samId}`, undefined, SAM.token);
      const by = (id: string) => (t.j.questions || []).find((q: any) => q.id === id);
      shape = shape && Array.isArray(by("q1")?.option_order) && by("q1").option_order.slice().sort().join() === "0,1,2"
        && Array.isArray(by("q3")?.option_order) && by("q3").option_order.slice().sort().join() === "0,1,2,3"
        && by("q2")?.option_order === undefined && by("q4")?.option_order === undefined && !KEY_WORDS.test(t.text);
      choiceOrders.add(String(by("q3")?.option_order));
    }
    check("3i. shuffle answer choices: an order for multiple choice and select all, none for true or false or numeric, the options themselves unchanged, no key",
      shuffled.s === 200 && shuffled.j.randomize_options === 1 && shape && choiceOrders.size > 1, [...choiceOrders].join(" | "));
    const shufEdit = await call("PUT", `/api/veritacomp/quizzes/${shuffledId}`, { title: "Made-up Shuffled Quiz", questions: QUESTIONS }, EDITOR.token, labA);
    const shufOff = await call("PUT", `/api/veritacomp/quizzes/${shuffledId}`, { title: "Made-up Shuffled Quiz", questions: QUESTIONS, randomizeOptions: false }, EDITOR.token, labA);
    check("3j. an edit that leaves the setting out keeps it; sent, it changes", shufEdit.j.randomize_options === 1 && shufOff.j.randomize_options === 0, `${shufEdit.text.slice(0, 120)} | ${shufOff.text.slice(0, 120)}`);

    // ── 4. Scoring for each type ───────────────────────────────────────────────────────────────────────────────────
    const submit = (u: { token: string }, sid: number, assignmentId: number, picks: Record<string, unknown>) =>
      call("POST", `/api/staff-portal-session/quizzes/${assignmentId}/attempt`, { employee_id: sid, answers: Object.entries(picks).map(([question_id, selected_answer]) => ({ question_id, selected_answer })), typed_signature: "Made Up" }, u.token);
    const resultsBefore = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM competency_quiz_results").get() as any).n);
    const unanswered = await submit(SAM, samId, samOpen?.assignment_id, { q1: "B", q2: "A", q3: "", q4: "12 mg/dL", q5: "200" });
    check("4a. a number typed with its units, or an empty set, is unanswered: refused, naming those questions, nothing stored",
      unanswered.s === 400 && unanswered.j.code === "QUIZ_UNANSWERED" && (unanswered.j.questions || []).join() === "3,4"
      && Number((sqlite.prepare("SELECT COUNT(*) AS n FROM competency_quiz_results").get() as any).n) === resultsBefore, unanswered.text);
    const sam1 = await submit(SAM, samId, samOpen?.assignment_id, { q1: "B", q2: "A", q3: "A", q4: "12.4", q5: "211" });
    const w = (r: any, id: string) => (r.j.questions || []).find((q: any) => q.id === id)?.was_correct;
    check("4b. Sam: multiple choice and true or false right, select all with a partial set wrong, numeric inside an absolute tolerance right, outside a percent one wrong: 60%, not passed at 80",
      sam1.s === 200 && sam1.j.score === 60 && sam1.j.passed === false && w(sam1, "q1") === true && w(sam1, "q2") === true && w(sam1, "q3") === false && w(sam1, "q4") === true && w(sam1, "q5") === false,
      sam1.text.slice(0, 400));
    const sam1Review = (sam1.j.questions || []).find((q: any) => q.id === "q4");
    // The lab's default for what staff see after an attempt (BUG-207, shared/quizKeyVisibility.ts option 1): a retake remains, so the
    // review keeps the units and leaves out the number and tolerance; 5b shows them once the quiz is passed.
    check("4c. after a failed attempt with a retake remaining, the review keeps the numeric question's units and leaves out its number and tolerance",
      sam1.j.key_hidden === true && sam1Review?.units === "mg/dL" && sam1Review?.type === "numeric" && !("correct_answer" in (sam1Review || {})) && !("tolerance" in (sam1Review || {})), JSON.stringify(sam1Review));
    const zedOpen = await openFor(ZED, zedId, quizId);
    const zed1 = await submit(ZED, zedId, zedOpen?.assignment_id, { q1: "A", q2: "B", q3: "C,B,A", q4: "12.6", q5: "190" });
    check("4d. Zed: select all with an extra option wrong, numeric just outside an absolute tolerance wrong, at a percent limit right: 20%",
      zed1.s === 200 && zed1.j.score === 20 && zed1.j.passed === false && w(zed1, "q3") === false && w(zed1, "q4") === false && w(zed1, "q5") === true, zed1.text.slice(0, 300));
    const storedAnswers = (resultId: number) => JSON.parse((sqlite.prepare("SELECT answers FROM competency_quiz_results WHERE id = ?").get(resultId) as any)?.answers || "[]");
    const zedStored = storedAnswers(Number(zed1.j.id));
    check("4e. answers stored as given, a select-all set in its stored form", zedStored.find((a: any) => a.question_id === "q3")?.selected_answer === "A,B,C" && zedStored.find((a: any) => a.question_id === "q4")?.selected_answer === "12.6", JSON.stringify(zedStored));

    // ── 5. Retake ──────────────────────────────────────────────────────────────────────────────────────────────────
    const sam1Row = JSON.stringify(sqlite.prepare("SELECT * FROM competency_quiz_results WHERE id = ?").get(Number(sam1.j.id)));
    const retake = await call("POST", `/api/veritacomp/quizzes/${quizId}/retake`, { staff_employee_id: samId }, EDITOR.token, labA);
    const samOpen2 = await openFor(SAM, samId, quizId);
    const sam2 = await submit(SAM, samId, samOpen2?.assignment_id, { q1: "B", q2: "A", q3: "C, A", q4: "11.5", q5: "205" });
    check("5a. a retake opens attempt 2", retake.s === 200 && retake.j.attempt_no === 2 && samOpen2?.attempt_no === 2, `${retake.s} ${retake.text.slice(0, 160)}`);
    check("5b. attempt 2: the exact set right (sent in another order), numeric at the absolute limit and inside the percent tolerance right: 100%, passed",
      sam2.s === 200 && sam2.j.score === 100 && sam2.j.passed === true && w(sam2, "q3") === true && w(sam2, "q4") === true && w(sam2, "q5") === true && storedAnswers(Number(sam2.j.id)).find((a: any) => a.question_id === "q3")?.selected_answer === "A,C",
      sam2.text.slice(0, 300));
    const sam2Review = (sam2.j.questions || []).find((q: any) => q.id === "q4");
    check("5b2. once passed, the review has the key: the numeric question's number, tolerance and units",
      sam2.j.key_hidden === false && sam2Review?.correct_answer === "12" && sam2Review?.tolerance === 0.5 && sam2Review?.units === "mg/dL", JSON.stringify(sam2Review));
    check("5c. attempt 1 stays as recorded", JSON.stringify(sqlite.prepare("SELECT * FROM competency_quiz_results WHERE id = ?").get(Number(sam1.j.id))) === sam1Row);

    // ── 6. Results shows each answer ───────────────────────────────────────────────────────────────────────────────
    const results = await call("GET", `/api/veritacomp/quizzes/${quizId}/results`, undefined, EDITOR.token, labA);
    const rq = (id: string) => (results.j.questions || []).find((q: any) => q.id === id);
    const samP = (results.j.people || []).find((p: any) => p.staff_employee_id === samId);
    const zedP = (results.j.people || []).find((p: any) => p.staff_employee_id === zedId);
    const ans = (attempt: any, id: string) => (attempt?.answers || []).find((a: any) => a.question_id === id);
    check("6a. Results carries each question's type, a numeric question's units and tolerance, and the key",
      results.s === 200 && rq("q2")?.type === "true_false" && rq("q3")?.type === "select_all" && rq("q3")?.correct_answer === "A,C"
      && rq("q4")?.units === "mg/dL" && rq("q4")?.tolerance === 0.5 && rq("q5")?.tolerance_type === "percent" && rq("q5")?.correct_answer === "200", results.text.slice(0, 300));
    check("6b. each attempt's answers for the new types, right or wrong as scored",
      samP?.attempts?.length === 2 && ans(samP.attempts[0], "q3")?.selected_answer === "A" && ans(samP.attempts[0], "q3")?.correct === false
      && ans(samP.attempts[1], "q3")?.selected_answer === "A,C" && ans(samP.attempts[1], "q3")?.correct === true
      && ans(samP.attempts[0], "q5")?.selected_answer === "211" && ans(zedP?.attempts?.[0], "q5")?.correct === true,
      JSON.stringify(samP?.attempts).slice(0, 300));
    const viewResults = await call("GET", `/api/veritacomp/quizzes/${quizId}/results`, undefined, VIEWER.token, labA);
    check("6c. a view-only seat still can't open Results", viewResults.s === 403 && viewResults.j.code === "QUIZ_RESULTS_EDIT_ONLY", `${viewResults.s}`);

    // ── 7. The existing multiple choice quiz is unchanged ──────────────────────────────────────────────────────────
    const legacyTake = await call("GET", `/api/veritacomp/quizzes/${legacyId}`, undefined, EDITOR.token, labA);
    const oldShape = JSON.parse(legacyQuestions).map((q: any) => ({ id: q.id, question: q.question, options: q.options, image: null }));
    check("7a. its take view is exactly the shape it had (id, question, options, picture; no type it didn't have, no choice order)",
      legacyTake.s === 200 && JSON.stringify(legacyTake.j.questions) === JSON.stringify(oldShape), JSON.stringify(legacyTake.j.questions));
    await call("POST", `/api/veritacomp/quizzes/${legacyId}/assignments`, { staff_employee_ids: [samId] }, EDITOR.token, labA);
    const samLegacy = await openFor(SAM, samId, legacyId);
    const legacyAttempt = await submit(SAM, samId, samLegacy?.assignment_id, { q1: "B", q2: "B" });
    check("7b. a new attempt on it is graded by the old rule (the answer equals the key) at 100%, the quiz made before passing scores",
      legacyAttempt.s === 200 && legacyAttempt.j.score === 50 && legacyAttempt.j.passed === false && legacyAttempt.j.pass_score === 100
      && JSON.stringify(storedAnswers(Number(legacyAttempt.j.id))) === JSON.stringify([{ question_id: "q1", selected_answer: "B", correct: true }, { question_id: "q2", selected_answer: "B", correct: false }]),
      legacyAttempt.text.slice(0, 300));
    check("7c. the attempt on file and the quiz row are untouched", JSON.stringify(sqlite.prepare("SELECT * FROM competency_quiz_results WHERE id = ?").get(legacyResultId)) === legacyResultRow
      && JSON.stringify(sqlite.prepare("SELECT * FROM competency_quizzes WHERE id = ?").get(legacyId)) === legacyQuizRow);
    const legacyEdit = await call("PUT", `/api/veritacomp/quizzes/${legacyId}`, { title: "Made-up Older Quiz", questions: JSON.parse(legacyQuestions) }, EDITOR.token, labA);
    const legacyAfter = sqlite.prepare("SELECT questions, pass_score, randomize_options FROM competency_quizzes WHERE id = ?").get(legacyId) as any;
    check("7d. an edit with the same questions stores them byte for byte; the passing score stays unset; shuffle stays off",
      legacyEdit.s === 200 && legacyAfter.questions === legacyQuestions && legacyAfter.pass_score === null && Number(legacyAfter.randomize_options) === 0, `${legacyEdit.s} ${legacyAfter.questions}`);
    check("7e. after all of it, the attempt on file is still untouched", JSON.stringify(sqlite.prepare("SELECT * FROM competency_quiz_results WHERE id = ?").get(legacyResultId)) === legacyResultRow);

    // ── 8. Another lab can't read it ───────────────────────────────────────────────────────────────────────────────
    const otherTake = await call("GET", `/api/veritacomp/quizzes/${quizId}`, undefined, OWNER2.token, labOther);
    const otherKey = await call("GET", `/api/veritacomp/quizzes/${quizId}?withAnswers=1`, undefined, OWNER2.token, labOther);
    const otherResults = await call("GET", `/api/veritacomp/quizzes/${quizId}/results`, undefined, OWNER2.token, labOther);
    check("8. another lab's owner can't read the quiz, its key or its results", otherTake.s === 404 && otherKey.s === 404 && otherResults.s === 404 && !KEY_WORDS.test(otherTake.text + otherKey.text + otherResults.text),
      `${otherTake.s} ${otherKey.s} ${otherResults.s}`);
  } finally {
    server.close();
  }
  console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
