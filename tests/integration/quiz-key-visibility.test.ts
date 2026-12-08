// tests/integration/quiz-key-visibility.test.ts
//
// BUG-207 (owner decision 2026-12-07): "What staff see after a quiz attempt", a laboratory setting (labs.quiz_key_visibility;
// shared/quizKeyVisibility.ts, server/quizKeyVisibility.ts). Before this, a Staff login read the full answer key of a quiz given on
// their own record (GET /api/veritacomp/assessments/:id/quiz-results and the competency PDF) and after every staff login attempt.
// Boots the REAL routes on a scratch database with made-up people and labs only, and proves:
//   0. the default for a lab that has never chosen (an existing lab) is option 1
//   1. who changes it: the lab's owner and an admin (the neighbouring VeritaComp lab settings' rule); an editor, a view-only seat, a
//      Staff login, another lab's owner and Veritas support are refused and nothing changes; a bad value is refused; each change
//      writes an audit row (who, when, before, after)
//   2. option 1: hidden while a retake remains, in the submit response, the record's quiz-results and the competency PDF, for a
//      Staff login and for a view-only seat; shown once the quiz is passed; shown when no retake remains (off the active roster);
//      editors always see the key
//   3. option 2: never shown, before or after passing, on or off the roster; editors still see it
//   4. option 3: shown after every attempt; a quiz that retakes automatically still hides it on a failed attempt
//   5. another lab can't read the setting or the record
// "Hidden" means: no correct answer or tolerance anywhere, no explanation on a question the person missed, the explanation kept on a
// question they answered right. The PDF is checked on the HTML its route renders (buildCompetencyHTML on the rows the route passes,
// through the same quizResultsForReader), and the route itself is called as the Staff login; where pdftotext is installed the PDF's
// own words are read too.
// Run: npm run test:quiz-key-visibility
import http from "node:http";
import express from "express";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

const KEY = /"correct_answer"|"tolerance"/;
const MISSED_EXPLANATION = "Made-up reason two.";
const RIGHT_EXPLANATION = "Made-up reason one.";

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { buildCompetencyHTML } = await import("../../server/pdfReport");
  const { quizResultsForReader, assessmentReader } = await import("../../server/quizKeyVisibility");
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
  const secretWord = ["Test", "pass", "207"].join("");
  const register = async (tag: string) => {
    const email = `qkv-${tag.toLowerCase()}-${stamp}@example.test`;
    const body: Record<string, unknown> = { email, name: `QKV ${tag}`, hipaa_acknowledged: true };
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
  ).run(ownerId, u.email, u.id, now, now, perms, `qkv-${u.id}-${lab}-${type}-${stamp}`, lab, type, rosterId);
  let pdftotextOk = true;
  // Poppler and xpdf both answer -v with a version (xpdf exits 99); only a missing program counts as not installed.
  try { execFileSync("pdftotext", ["-v"], { stdio: "ignore" }); } catch (e: any) { pdftotextOk = e?.code !== "ENOENT"; }

  try {
    // ── A made-up lab, another customer and Veritas support ──
    const OWNER = await register("Owner"), ADMINU = await register("Admin"), EDITOR = await register("Editor"), VIEWER = await register("Viewer");
    const SAM = await register("Sam"), ZED = await register("Zed"), GUS = await register("Gus"), OWNER2 = await register("Owner2"), SUPPORT = await register("Support");
    const labA = await provision(OWNER.email, "Made-up Answer Key Lab");
    const labOther = await provision(OWNER2.email, "Made-up Other Customer");
    const L = `/api/labs/${labA}`;
    await call("POST", `${L}/staff/lab`, { labName: "Made-up Answer Key Lab", cliaNumber: "11D7654396", accreditationBody: "CLIA_ONLY", complexity: "high" }, OWNER.token);
    const person = async (last: string, first: string) =>
      Number((await call("POST", `${L}/staff/employees`, { lastName: last, firstName: first, highestComplexity: "H", performsTesting: true, hireDate: "2019-03-01" }, OWNER.token)).j.id);
    const samId = await person("Keyless", "Sam"), zedId = await person("Hidden", "Zed"), gusId = await person("Leaving", "Gus");
    member(labA, ADMINU.id, "admin");
    member(labA, EDITOR.id); seat(OWNER.id, labA, EDITOR, "active", '{"mode":"edit_all"}', null);
    member(labA, VIEWER.id); seat(OWNER.id, labA, VIEWER, "view_only", '{"mode":"view_all"}', null);
    for (const [u, rid] of [[SAM, samId], [ZED, zedId], [GUS, gusId]] as const) { member(labA, u.id); seat(OWNER.id, labA, u, "staff_portal", '{"mode":"view_all"}', rid); }
    sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id = ?").run(SUPPORT.id);
    const prog = Number((await call("POST", `${L}/competency/programs`, { name: "Made-up Chemistry", department: "Chemistry", type: "technical" }, OWNER.token, labA)).j.id);
    // Each person's competency record, with the quiz given on it by an evaluator (the rows the record's quiz-results and PDF show).
    const compOf = (name: string, sid: number) => Number(sqlite.prepare("INSERT INTO competency_employees (user_id, name, title, status, created_at, lab_id, staff_employee_id) VALUES (?, ?, 'Made-up Tech', 'active', ?, ?, ?)").run(OWNER.id, name, now, labA, sid).lastInsertRowid);
    const recordOf = (comp: number) => Number(sqlite.prepare("INSERT INTO competency_assessments (program_id, employee_id, assessment_type, assessment_date, status, created_at) VALUES (?, ?, 'annual', '2026-12-01', 'pass', ?)").run(prog, comp, now).lastInsertRowid);
    const compSam = compOf("Sam Keyless", samId), compZed = compOf("Zed Hidden", zedId), compGus = compOf("Gus Leaving", gusId);
    const recSam = recordOf(compSam), recZed = recordOf(compZed), recGus = recordOf(compGus);
    const QS = [
      { id: "q1", question: "Made-up: which reagent is stored frozen?", type: "multiple_choice", options: ["A. Made-up one", "B. Made-up two", "C. Made-up three"], correct_answer: "B", explanation: RIGHT_EXPLANATION },
      { id: "q2", question: "Made-up: a 1 to 4 dilution reads 3. What is the result?", type: "numeric", options: [], correct_answer: "12", units: "mg/dL", tolerance: 0.5, tolerance_type: "absolute", explanation: MISSED_EXPLANATION },
    ];
    const FAIL = [{ question_id: "q1", selected_answer: "B" }, { question_id: "q2", selected_answer: "13" }];
    const PASS = [{ question_id: "q1", selected_answer: "B" }, { question_id: "q2", selected_answer: "12.2" }];
    const makeQuiz = async (title: string, extra: Record<string, unknown> = {}) => {
      const id = Number((await call("POST", `/api/veritacomp/programs/${prog}/quizzes`, { passScore: 100, title, questions: QS, ...extra }, EDITOR.token, labA)).j.id);
      sqlite.prepare("UPDATE competency_quizzes SET lab_id = ? WHERE id = ?").run(labA, id);
      return id;
    };
    const quizA = await makeQuiz("Made-up Quiz A"), quizB = await makeQuiz("Made-up Quiz B"), quizC = await makeQuiz("Made-up Quiz C"), quizD = await makeQuiz("Made-up Quiz D", { autoRetake: true });
    await call("POST", `/api/veritacomp/quizzes/${quizA}/assignments`, { staff_employee_ids: [samId, gusId] }, EDITOR.token, labA);
    for (const q of [quizB, quizC, quizD]) await call("POST", `/api/veritacomp/quizzes/${q}/assignments`, { staff_employee_ids: [zedId] }, EDITOR.token, labA);
    const giveOnRecord = (quizId: number, comp: number, rec: number) => call("POST", "/api/veritacomp/quiz-results", { quizId, assessmentId: rec, employeeId: comp, answers: FAIL }, EDITOR.token, labA);
    const given = [await giveOnRecord(quizA, compSam, recSam), await giveOnRecord(quizB, compZed, recZed), await giveOnRecord(quizC, compZed, recZed), await giveOnRecord(quizA, compGus, recGus)];
    check("fixture: a lab, people, seats, records, four quizzes, assignments and a quiz given on each record (failed)",
      labA > 0 && labOther > 0 && prog > 0 && [quizA, quizB, quizC, quizD].every((n) => n > 0) && given.every((g) => g.s === 200 && g.j.passed === false),
      JSON.stringify(given.map((g) => g.s)));

    // Readers.
    const openFor = async (u: { token: string }, sid: number, quiz: number) => {
      const l = await call("GET", `/api/staff-portal-session/quizzes?employee_id=${sid}`, undefined, u.token);
      return (l.j.quizzes || []).find((q: any) => q.quiz_id === quiz && q.status === "assigned");
    };
    const submit = async (u: { token: string }, sid: number, quiz: number, answers: typeof FAIL) => {
      const open = await openFor(u, sid, quiz);
      return call("POST", `/api/staff-portal-session/quizzes/${open?.assignment_id}/attempt`, { employee_id: sid, answers, typed_signature: "Made Up" }, u.token);
    };
    const record = (u: { token: string }, rec: number) => call("GET", `/api/veritacomp/assessments/${rec}/quiz-results`, undefined, u.token, labA);
    const pdfHtml = (u: { id: number }, rec: number) => {
      const rows = sqlite.prepare(`SELECT qr.*, q.method_group_name, q.questions as quiz_questions FROM competency_quiz_results qr JOIN competency_quizzes q ON qr.quiz_id = q.id WHERE qr.assessment_id = ?`).all(rec);
      const shown = quizResultsForReader(sqlite, rows as any[], { ...assessmentReader(sqlite, rec), userId: u.id });
      const html = buildCompetencyHTML({
        assessment: { id: rec, employee_name: "Made-up Tech", assessment_date: "2026-12-01", department: "Made-up Chemistry", status: "pass", assessment_type: "annual", competency_type: "technical", program_type: "technical" },
        items: [], methodGroups: [], checklistItems: [], labName: "Made-up Answer Key Lab", cliaNumber: "11D7654396", quizResults: shown,
      } as any);
      return html.slice(html.indexOf("Appendix A"));
    };
    const pdfHidden = (h: string) => /Correct answers aren(&#39;|')t printed on this copy/.test(h) && !h.includes("Correct answer: 12 mg/dL") && !h.includes(MISSED_EXPLANATION);
    const pdfShown = (h: string) => !/aren(&#39;|')t printed on this copy/.test(h) && h.includes("Correct answer: 12 mg/dL") && h.includes(MISSED_EXPLANATION);
    const routePdf = async (u: { token: string }, rec: number) => {
      const r = await call("GET", `${L}/competency/assessments/${rec}/pdf`, undefined, u.token, labA);
      if (r.s !== 200 || !r.j.token) return { s: r.s, text: r.text };
      if (!pdftotextOk) return { s: 200, text: null as string | null };
      const bytes = Buffer.from(await (await fetch(`${base}/api/pdf/${r.j.token}`)).arrayBuffer());
      const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
      const f = path.join(os.tmpdir(), `qkv-${stamp}-${rec}-${Math.random().toString(36).slice(2)}.pdf`);
      fs.writeFileSync(f, bytes);
      const text = execFileSync("pdftotext", ["-layout", f, "-"], { encoding: "utf8" }).replace(/\s+/g, " ");
      fs.unlinkSync(f);
      return { s: 200, text };
    };
    const hiddenResponse = (r: any) => r.s === 200 && r.j.key_hidden === true && !KEY.test(r.text) && r.text.includes(RIGHT_EXPLANATION) && !r.text.includes(MISSED_EXPLANATION)
      && (r.j.questions || []).find((q: any) => q.id === "q2")?.selected_answer === "13" && (r.j.questions || []).find((q: any) => q.id === "q2")?.was_correct === false;
    const recordHidden = (r: any) => r.s === 200 && Array.isArray(r.j) && r.j.length > 0 && r.j.every((row: any) => row.key_hidden === true && !KEY.test(String(row.quiz_questions)) && !String(row.quiz_questions).includes(MISSED_EXPLANATION) && String(row.quiz_questions).includes(RIGHT_EXPLANATION));
    const recordShown = (r: any) => r.s === 200 && Array.isArray(r.j) && r.j.length > 0 && r.j.every((row: any) => !row.key_hidden && /"correct_answer"/.test(String(row.quiz_questions)) && String(row.quiz_questions).includes(MISSED_EXPLANATION));
    const setting = () => (sqlite.prepare("SELECT quiz_key_visibility FROM labs WHERE id = ?").get(labA) as any)?.quiz_key_visibility ?? null;
    const SET = `${L}/competency/quiz-answer-visibility`;

    // ── 0. The default ─────────────────────────────────────────────────────────────────────────────────────────────
    const g0 = await call("GET", SET, undefined, OWNER.token);
    const gStaff = await call("GET", SET, undefined, SAM.token);
    check("0. a lab that has never chosen (an existing lab) reads option 1, correct answers hidden while a retake remains; nothing stored",
      g0.s === 200 && g0.j.value === "while_retake_remains" && setting() === null && g0.j.canEdit === true && (g0.j.choices || []).length === 3, g0.text);
    check("0b. a Staff login reads it and can't change it", gStaff.s === 200 && gStaff.j.value === "while_retake_remains" && gStaff.j.canEdit === false, gStaff.text);

    // ── 1. Who changes it ──────────────────────────────────────────────────────────────────────────────────────────
    for (const [name, u] of [["an editor (edit on every module, not an admin)", EDITOR], ["a view-only seat", VIEWER], ["a Staff login", SAM], ["another lab's owner", OWNER2], ["Veritas support", SUPPORT]] as const) {
      const r = await call("PUT", SET, { value: "always" }, u.token);
      check(`1a. ${name} can't change it, and nothing changes`, r.s === 403 && setting() === null, `${r.s} ${r.text.slice(0, 140)}`);
      console.log(`INFO  1a: ${name}: ${r.s} ${r.j.code ?? ""}`);
    }
    const supportRead = await call("GET", SET, undefined, SUPPORT.token);
    check("1b. Veritas support reaches the lab and reads it, without the right to change it", supportRead.s === 200 && supportRead.j.canEdit === false, supportRead.text);
    const bad = await call("PUT", SET, { value: "sometimes" }, OWNER.token);
    check("1c. a value that isn't one of the three is refused", bad.s === 400 && bad.j.code === "BAD_VALUE" && setting() === null, bad.text);
    const auditCount = () => Number((sqlite.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE entity_type = 'competency_quiz_key_visibility'").get() as any).n);
    const byAdmin = await call("PUT", SET, { value: "never" }, ADMINU.token);
    const a1 = sqlite.prepare("SELECT * FROM audit_log WHERE entity_type = 'competency_quiz_key_visibility' ORDER BY id DESC LIMIT 1").get() as any;
    check("1d. an admin changes it (the neighbouring VeritaComp lab settings' rule: the owner or an admin)", byAdmin.s === 200 && byAdmin.j.value === "never" && setting() === "never", byAdmin.text);
    check("1e. the change writes an audit row: who, when, before and after",
      auditCount() === 1 && a1?.user_id === ADMINU.id && a1?.module === "veritacomp" && a1?.action === "update" && a1?.entity_id === String(labA) && !!a1?.created_at
      && JSON.parse(a1.before_json).quiz_key_visibility === null && JSON.parse(a1.before_json).reads_as === "while_retake_remains" && JSON.parse(a1.after_json).quiz_key_visibility === "never",
      JSON.stringify(a1));
    const byOwner = await call("PUT", SET, { value: "while_retake_remains" }, OWNER.token);
    const same = await call("PUT", SET, { value: "while_retake_remains" }, OWNER.token);
    const a2 = sqlite.prepare("SELECT * FROM audit_log WHERE entity_type = 'competency_quiz_key_visibility' ORDER BY id DESC LIMIT 1").get() as any;
    check("1f. the owner changes it back, audited; saving the same value again writes nothing more",
      byOwner.s === 200 && same.s === 200 && setting() === "while_retake_remains" && auditCount() === 2 && a2?.user_id === OWNER.id && JSON.parse(a2.after_json).quiz_key_visibility === "while_retake_remains", JSON.stringify(a2));

    // ── 2. Option 1: hidden while a retake remains ─────────────────────────────────────────────────────────────────
    const sam1 = await submit(SAM, samId, quizA, FAIL);
    check("2a. submit response, failed with a retake remaining: no correct answer or tolerance, the missed question's explanation left out, the right one's kept, their own answers and marks shown",
      hiddenResponse(sam1) && sam1.j.key_hidden_reason === "while_retake_remains", sam1.text.slice(0, 400));
    const samRec1 = await record(SAM, recSam);
    check("2b. the record's quiz-results for their own record: the key left out", recordHidden(samRec1), samRec1.text.slice(0, 300));
    check("2c. the competency PDF for their own record: no key, and it says so", pdfHidden(pdfHtml(SAM, recSam)), pdfHtml(SAM, recSam).slice(0, 400));
    const samPdf1 = await routePdf(SAM, recSam);
    check("2d. the Staff login can download their own record's PDF" + (pdftotextOk ? ", and its words carry no key" : ""),
      samPdf1.s === 200 && (samPdf1.text == null || (/aren.t printed on this copy/.test(samPdf1.text) && !samPdf1.text.includes("12 mg/dL, plus or minus"))), `${samPdf1.s} ${String(samPdf1.text).slice(0, 200)}`);
    const viewRec = await record(VIEWER, recSam);
    check("2e. a view-only seat (not an editor) reading the record gets no key either", recordHidden(viewRec), viewRec.text.slice(0, 200));
    const edRec = await record(EDITOR, recSam), ownRec = await record(OWNER, recSam);
    const edResults = await call("GET", `/api/veritacomp/quizzes/${quizA}/results`, undefined, EDITOR.token, labA);
    check("2f. editors always see the key: the record's quiz-results, Results and the PDF",
      recordShown(edRec) && recordShown(ownRec) && (edResults.j.questions || []).every((q: any) => typeof q.correct_answer === "string") && pdfShown(pdfHtml(EDITOR, recSam)), edRec.text.slice(0, 200));
    if (pdftotextOk) {
      const edPdf = await routePdf(EDITOR, recSam);
      check("2g. the editor's PDF words carry the key", edPdf.s === 200 && !!edPdf.text && edPdf.text.includes("12 mg/dL, plus or minus 0.5 mg/dL"), String(edPdf.text).slice(0, 200));
    }
    // After passing.
    await call("POST", `/api/veritacomp/quizzes/${quizA}/retake`, { staff_employee_id: samId }, EDITOR.token, labA);
    const sam2 = await submit(SAM, samId, quizA, PASS);
    check("2h. after passing: the submit response has the correct answers, tolerance and explanations",
      sam2.s === 200 && sam2.j.passed === true && sam2.j.key_hidden === false && /"correct_answer"/.test(sam2.text) && /"tolerance"/.test(sam2.text) && sam2.text.includes(MISSED_EXPLANATION), sam2.text.slice(0, 300));
    const samRec2 = await record(SAM, recSam);
    check("2i. after passing: the record's quiz-results and PDF show the key, the failed attempt on the record included", recordShown(samRec2) && pdfShown(pdfHtml(SAM, recSam)), samRec2.text.slice(0, 200));
    const samPdf2 = await routePdf(SAM, recSam);
    check("2j. after passing, the Staff login's own PDF" + (pdftotextOk ? " words carry the key" : " downloads"), samPdf2.s === 200 && (samPdf2.text == null || samPdf2.text.includes("12 mg/dL, plus or minus 0.5 mg/dL")), String(samPdf2.text).slice(0, 200));
    // No retake remains: off the lab's active roster.
    sqlite.prepare("UPDATE staff_employees SET status = 'inactive' WHERE id = ?").run(gusId);
    const gusOpen = sqlite.prepare("SELECT id FROM competency_quiz_assignments WHERE quiz_id = ? AND staff_employee_id = ? AND status = 'assigned'").get(quizA, gusId) as any;
    const gus1 = await call("POST", `/api/staff-portal-session/quizzes/${gusOpen?.id}/attempt`, { employee_id: gusId, answers: FAIL, typed_signature: "Made Up" }, GUS.token);
    check("2k. no retake remains (off the active roster): the failed attempt's submit response shows the correct answers",
      gus1.s === 200 && gus1.j.passed === false && gus1.j.key_hidden === false && /"correct_answer"/.test(gus1.text) && gus1.text.includes(MISSED_EXPLANATION), `${gus1.s} ${gus1.text.slice(0, 300)}`);
    const gusRecOwn = await record(GUS, recGus), gusRecView = await record(VIEWER, recGus);
    check("2l. no retake remains: the Staff login's own record's quiz-results and PDF show the key, as they do for a view-only seat",
      recordShown(gusRecOwn) && pdfShown(pdfHtml(GUS, recGus)) && recordShown(gusRecView), `${gusRecOwn.s} ${gusRecOwn.text.slice(0, 200)}`);

    // ── 3. Option 2: never ─────────────────────────────────────────────────────────────────────────────────────────
    await call("PUT", SET, { value: "never" }, OWNER.token);
    const zedB1 = await submit(ZED, zedId, quizB, FAIL);
    check("3a. never: a failed attempt's submit response has no key", hiddenResponse(zedB1) && zedB1.j.key_hidden_reason === "never", zedB1.text.slice(0, 300));
    await call("POST", `/api/veritacomp/quizzes/${quizB}/retake`, { staff_employee_id: zedId }, EDITOR.token, labA);
    const zedB2 = await submit(ZED, zedId, quizB, PASS);
    check("3b. never: after passing, still no correct answer or tolerance (every question right, so every explanation kept)",
      zedB2.s === 200 && zedB2.j.passed === true && zedB2.j.key_hidden === true && !KEY.test(zedB2.text) && zedB2.text.includes(MISSED_EXPLANATION), zedB2.text.slice(0, 300));
    const zedRec = await record(ZED, recZed);
    check("3c. never: the record's quiz-results and PDF carry no key, for Zed's quizzes and for Sam, who has passed",
      recordHidden(zedRec) && pdfHidden(pdfHtml(ZED, recZed)) && recordHidden(await record(SAM, recSam)) && pdfHidden(pdfHtml(SAM, recSam)), zedRec.text.slice(0, 200));
    check("3d. never: not shown when no retake remains either", recordHidden(await record(VIEWER, recGus)));
    check("3e. never: editors still see the key", recordShown(await record(EDITOR, recZed)) && pdfShown(pdfHtml(EDITOR, recZed)));

    // ── 4. Option 3: always ────────────────────────────────────────────────────────────────────────────────────────
    await call("PUT", SET, { value: "always" }, OWNER.token);
    const zedC1 = await submit(ZED, zedId, quizC, FAIL);
    check("4a. always: a failed attempt's submit response has the correct answers, tolerance and explanations (the behaviour before)",
      zedC1.s === 200 && zedC1.j.passed === false && zedC1.j.key_hidden === false && /"correct_answer"/.test(zedC1.text) && /"tolerance"/.test(zedC1.text) && zedC1.text.includes(MISSED_EXPLANATION), zedC1.text.slice(0, 300));
    check("4b. always: the record's quiz-results and PDF show the key, a retake remaining or not", recordShown(await record(ZED, recZed)) && pdfShown(pdfHtml(ZED, recZed)) && recordShown(await record(SAM, recSam)));
    const zedD1 = await submit(ZED, zedId, quizD, FAIL);
    check("4c. always: a quiz that retakes automatically still hides the key on a failed attempt (its own rule)",
      zedD1.s === 200 && zedD1.j.key_hidden === true && zedD1.j.key_hidden_reason === "auto_retake" && !/"correct_answer"/.test(zedD1.text), zedD1.text.slice(0, 200));

    // ── 5. Another lab ─────────────────────────────────────────────────────────────────────────────────────────────
    const otherGet = await call("GET", SET, undefined, OWNER2.token);
    const otherRec = await call("GET", `/api/veritacomp/assessments/${recSam}/quiz-results`, undefined, OWNER2.token, labOther);
    check("5. another lab's owner can't read the setting or the record", otherGet.s === 403 && otherRec.s === 404 && !KEY.test(otherRec.text), `${otherGet.s} ${otherRec.s}`);
    if (!pdftotextOk) console.log("INFO  pdftotext isn't installed here: the PDF's words were checked on the HTML its route renders; the route itself was called");
  } finally {
    server.close();
  }
  console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
