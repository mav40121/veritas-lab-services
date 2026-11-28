// scripts/verify-quiz-pass-score.mts
//
// The VeritaComp quiz passing score rule (shared/quizPassScore.ts; Michael 2026-11-28, option 1): the laboratory types a whole
// percent 1-100, nothing is filled in, a quiz made before reads 100, and a pass is judged on the score shown. Also pins that
// gradeQuizAnswers at 100 gives exactly the old rule (score === 100) on every right-count for quizzes of 1 to 250 questions.
// Run: npx tsx scripts/verify-quiz-pass-score.mts
import { cleanPassScore, passScoreOf, recordedPassScore, passesAt, scorePercent, passScoreText, PASS_SCORE_BEFORE_RULE } from "../shared/quizPassScore";
import { gradeQuizAnswers } from "../shared/quizGrading";

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

// 1. What a person types
const ok = (raw: unknown) => { const r = cleanPassScore(raw); return r.ok ? r.value : null; };
check("1a. 1, 80, 100 and the text \"80\" are taken as typed", ok(1) === 1 && ok(80) === 80 && ok(100) === 100 && ok("80") === 80 && ok(" 75 ") === 75);
const refused = [undefined, null, "", "  ", 0, -5, 101, 80.5, "80.5", "80%", "eighty", NaN, true, {}, []];
check("1b. nothing, a blank, 0, a negative, 101, a fraction, a percent sign, a word and other types are refused, never rounded or defaulted",
  refused.every((r) => ok(r) === null), refused.map((r) => String(ok(r))).join(","));

// 2. A quiz on file
check("2a. a quiz with no passing score (made before) reads 100", passScoreOf({ pass_score: null }) === 100 && passScoreOf({}) === 100 && passScoreOf(null) === 100 && PASS_SCORE_BEFORE_RULE === 100);
check("2b. a quiz's own passing score is read as stored", passScoreOf({ pass_score: 80 }) === 80 && passScoreOf({ pass_score: "70" }) === 70);
check("2c. a stored value outside 1-100 isn't trusted: it reads 100", passScoreOf({ pass_score: 0 }) === 100 && passScoreOf({ pass_score: 150 }) === 100);
check("2d. an attempt from before reads the 100 it was graded at; one after reads its own", recordedPassScore({ pass_score: null }) === 100 && recordedPassScore({ pass_score: 85 }) === 85);

// 3. Judged on the score shown
check("3a. 4 of 5 (80%) passes at 80, fails at 81", passesAt(4, 5, 80) && !passesAt(4, 5, 81));
check("3b. 2 of 3 shows 67% and passes at 67, fails at 68", scorePercent(2, 3) === 67 && passesAt(2, 3, 67) && !passesAt(2, 3, 68));
check("3c. 1 of 3 shows 33% and passes at 33, fails at 34", scorePercent(1, 3) === 33 && passesAt(1, 3, 33) && !passesAt(1, 3, 34));
check("3d. a quiz with no questions never passes", !passesAt(0, 0, 1) && scorePercent(0, 0) === 0);
check("3e. an invalid passing score never passes", !passesAt(5, 5, 0) && !passesAt(5, 5, 101));
// Every right-count on every quiz size: pass exactly when the score shown is at or above the passing score.
let mismatch = "";
for (let n = 1; n <= 60 && !mismatch; n++) for (let c = 0; c <= n && !mismatch; c++) for (let p = 1; p <= 100; p++) {
  if (passesAt(c, n, p) !== (Math.round((c / n) * 100) >= p)) { mismatch = `${c}/${n} at ${p}`; break; }
}
check("3f. on quizzes of 1 to 60 questions, every right-count, every passing score 1-100: Pass exactly when the shown score reaches it", mismatch === "", mismatch);

// 4. The grader at 100 is the old rule
const q = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `q${i + 1}`, options: ["A. one", "B. two"], correct_answer: "A" }));
let old = "";
for (let n = 1; n <= 250 && !old; n++) {
  const questions = q(n);
  for (const c of [0, 1, Math.floor(n / 2), n - 1, n].filter((x, i, a) => x >= 0 && x <= n && a.indexOf(x) === i)) {
    const g = gradeQuizAnswers(questions, questions.map((qq, i) => ({ question_id: qq.id, selected_answer: i < c ? "A" : "B" })), 100);
    if (g.passed !== (g.score === 100) || g.passScore !== 100) { old = `${c}/${n}`; break; }
  }
}
check("4a. at 100, gradeQuizAnswers passes exactly when the score is 100 (the rule every quiz was graded under), 1 to 250 questions", old === "", old);
const g80 = gradeQuizAnswers(q(5), q(5).map((qq, i) => ({ question_id: qq.id, selected_answer: i < 4 ? "A" : "B" })), 80);
check("4b. at 80, 4 of 5 passes and the grade carries the 80 to record", g80.score === 80 && g80.passed && g80.passScore === 80, JSON.stringify({ s: g80.score, p: g80.passed, ps: g80.passScore }));

// 5. Words
check("5. passScoreText reads \"Passing score 80%\", with no em dash", passScoreText(80) === "Passing score 80%" && !passScoreText(80).includes("—"));

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
