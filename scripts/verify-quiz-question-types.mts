// scripts/verify-quiz-question-types.mts
//
// B34 (owner direction 2026-12-07): quizzes take true or false, select all that apply and numeric answers with a tolerance, as
// well as multiple choice. Pins the rules in shared/quizQuestionTypes.ts and the grader (shared/quizGrading.ts) on known inputs:
//   1. multiple choice is graded exactly as before: the answer equals the key (a made-up quiz's attempts graded by the old
//      expression and the new one agree on every answer, including blanks, lower case and a letter that isn't an option)
//   2. true or false: one right answer, graded the same way
//   3. select all: exactly the key's set is right; a partial set, an extra option, or nothing is wrong; order and spaces don't matter
//   4. numeric: absolute and percent tolerance, inside, at the limit (inside) and outside; a typed answer that isn't a plain
//      number is not an answer
//   5. what the take screens get carries no key of any kind, and shuffled choices keep their letters
//   6. saving: multiple choice keeps its rule and message word for word; each new kind's problems are named
// Run: npx tsx scripts/verify-quiz-question-types.mts
import {
  answerIsCorrect, isAnswerOf, letterSet, normalizeQuizQuestion, numericAccepts, numericKeyText, orderedChoices, parseQuizNumber,
  QUESTION_SHAPE_ERROR, questionKind, quizQuestionProblem, selectAllKey, storedAnswer, takeViewQuestion,
} from "../shared/quizQuestionTypes";
import { gradeQuizAnswers } from "../shared/quizGrading";

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

// ── 1. Multiple choice, unchanged ─────────────────────────────────────────────────────────────────────────────────────
const oldRule = (q: any, sel: unknown) => typeof sel === "string" && sel !== "" && sel === q?.correct_answer;
const mcQuestions = [
  { id: "q1", question: "Made-up one?", options: ["A. one", "B. two", "C. three", "D. four"], correct_answer: "B" },
  { id: "q2", question: "Made-up two?", type: "multiple_choice", options: ["True", "False"], correct_answer: "A" },
  { id: "q3", question: "Made-up three?", options: ["x", "", "z"], correct_answer: "C" },
  { id: "q4", question: "Made-up four?", type: "something_else", options: ["p", "q"], correct_answer: "T" },
];
const picks: unknown[] = ["A", "B", "C", "D", "", null, undefined, "b", "T", "AB", 1, ["B"]];
let agree = 0, total = 0;
for (const q of mcQuestions) for (const p of picks) { total++; if (answerIsCorrect(q, p) === oldRule(q, p)) agree++; }
check("1a. multiple choice: every answer graded the same as the rule before (the answer equals the key)", agree === total, `${agree}/${total}`);
check("1b. a question with no type, or a type this file doesn't know, is multiple choice", questionKind(mcQuestions[0]) === "multiple_choice" && questionKind(mcQuestions[3]) === "multiple_choice");
const g1 = gradeQuizAnswers(mcQuestions, [{ question_id: "q1", selected_answer: "B" }, { question_id: "q2", selected_answer: "B" }, { question_id: "q3", selected_answer: "C" }, { question_id: "q4", selected_answer: "q" }], 50);
check("1c. a multiple choice attempt: 2 of 4 right, 50%, passes at 50, answers stored as sent", g1.correct === 2 && g1.score === 50 && g1.passed && g1.graded.map((a) => a.selected_answer).join() === "B,B,C,q", JSON.stringify(g1.graded));
check("1d. a multiple choice answer that is a blank option's letter is still unanswered (isChoiceOf's rule)", !isAnswerOf(mcQuestions[2], "B") && isAnswerOf(mcQuestions[2], "C"));

// ── 2. True or false ─────────────────────────────────────────────────────────────────────────────────────────────────
const tf = { id: "t1", question: "Made-up statement.", type: "true_false", options: ["True", "False"], correct_answer: "B" };
check("2. true or false: False (B) is right, True (A) is wrong, nothing is unanswered", answerIsCorrect(tf, "B") && !answerIsCorrect(tf, "A") && !isAnswerOf(tf, "") && isAnswerOf(tf, "A"));

// ── 3. Select all that apply ─────────────────────────────────────────────────────────────────────────────────────────
const sa = { id: "s1", question: "Made-up: which apply?", type: "select_all", options: ["A. one", "B. two", "C. three", "D. four"], correct_answer: "A,C" };
check("3a. exactly the set is right, in any order or spacing", answerIsCorrect(sa, "A,C") && answerIsCorrect(sa, "C, A") && answerIsCorrect(sa, ["C", "A"]));
check("3b. a partial set is wrong", !answerIsCorrect(sa, "A") && !answerIsCorrect(sa, "C"));
check("3c. an extra option is wrong", !answerIsCorrect(sa, "A,B,C") && !answerIsCorrect(sa, "A,C,D"));
check("3d. nothing, or a letter that isn't an option, is not an answer", !isAnswerOf(sa, "") && !isAnswerOf(sa, "A,E") && !isAnswerOf(sa, "A,A") && isAnswerOf(sa, "B"));
check("3e. stored form: sorted letters joined by commas", storedAnswer(sa, "C, A") === "A,C" && selectAllKey(["D", "b", "B"]) === "B,D" && letterSet("c,a,c").join() === "A,C");

// ── 4. Numeric ───────────────────────────────────────────────────────────────────────────────────────────────────────
const abs = { id: "n1", question: "Made-up dilution?", type: "numeric", options: [], correct_answer: "12", units: "mg/dL", tolerance: 0.5, tolerance_type: "absolute" };
const pct = { id: "n2", question: "Made-up QC range?", type: "numeric", options: [], correct_answer: "200", units: "U/L", tolerance: 5, tolerance_type: "percent" };
const exact = { id: "n3", question: "Made-up count?", type: "numeric", options: [], correct_answer: "1.5", units: "", tolerance: 0, tolerance_type: "absolute" };
const decimal = { id: "n4", question: "Made-up ratio?", type: "numeric", options: [], correct_answer: "1.5", units: "", tolerance: 0.1, tolerance_type: "absolute" };
check("4a. absolute: 12 plus or minus 0.5 takes 11.5, 12.4 and 12.5; refuses 11.4 and 12.6",
  ["11.5", "12.4", "12.5", "12"].every((a) => numericAccepts(abs, a)) && !numericAccepts(abs, "11.4") && !numericAccepts(abs, "12.6"));
check("4b. percent: 200 plus or minus 5% takes 190 to 210; refuses 189.9 and 211",
  ["190", "205", "210"].every((a) => numericAccepts(pct, a)) && !numericAccepts(pct, "189.9") && !numericAccepts(pct, "211"));
check("4c. tolerance 0 means exactly the number (1.50 counts, 1.51 doesn't)", numericAccepts(exact, "1.50") && !numericAccepts(exact, "1.51"));
check("4d. the computer's rounding doesn't fail a limit: 1.5 plus or minus 0.1 takes 1.6 and 1.4", numericAccepts(decimal, "1.6") && numericAccepts(decimal, "1.4") && !numericAccepts(decimal, "1.61"));
check("4e. a typed answer that isn't a plain number is not an answer (units, commas, blank)",
  !isAnswerOf(abs, "12 mg/dL") && !isAnswerOf(abs, "1,2") && !isAnswerOf(abs, "") && isAnswerOf(abs, " -0.5e1 ") && parseQuizNumber("1,5") === null);
check("4f. the key in words", numericKeyText(abs) === "12 mg/dL, plus or minus 0.5 mg/dL (11.5 to 12.5 accepted)" && numericKeyText(pct) === "200 U/L, plus or minus 5% (190 to 210 accepted)" && numericKeyText(exact) === "1.5, exact match", `${numericKeyText(abs)} | ${numericKeyText(pct)} | ${numericKeyText(exact)}`);
const g4 = gradeQuizAnswers([abs, pct, sa, tf], [
  { question_id: "n1", selected_answer: " 12.4 " }, { question_id: "n2", selected_answer: "211" }, { question_id: "s1", selected_answer: "C,A" }, { question_id: "t1", selected_answer: "B" },
], 75);
check("4g. one attempt of every new kind: 3 of 4 right (75%), passes at 75, the number stored trimmed and the set in its stored form",
  g4.correct === 3 && g4.score === 75 && g4.passed && g4.graded[0].selected_answer === "12.4" && g4.graded[2].selected_answer === "A,C" && g4.graded[1].correct === false && g4.unanswered.length === 0,
  JSON.stringify(g4.graded));
const g4b = gradeQuizAnswers([abs, sa], [{ question_id: "n1", selected_answer: "12 mg/dL" }, { question_id: "s1", selected_answer: "" }], 100);
check("4h. an answer that isn't a number, or an empty set, is unanswered (the staff attempt refuses it)", g4b.unanswered.join() === "1,2", g4b.unanswered.join());

// ── 5. What a person taking the quiz gets ────────────────────────────────────────────────────────────────────────────
const views = [abs, pct, sa, tf, mcQuestions[0]].map((q) => takeViewQuestion({ ...q, explanation: "Made-up reason." }));
const text = JSON.stringify(views);
check("5a. no correct answer, explanation or tolerance in any kind", !/correct_answer|explanation|tolerance|Made-up reason/.test(text), text.slice(0, 200));
check("5b. a numeric question brings its units and no options", (views[0] as any).units === "mg/dL" && Array.isArray((views[0] as any).options) && (views[0] as any).options.length === 0 && (views[0] as any).type === "numeric");
let seed = 7;
const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const shuffledSa = takeViewQuestion(sa, rnd) as any, shuffledTf = takeViewQuestion(tf, rnd) as any, shuffledNum = takeViewQuestion(abs, rnd) as any;
const order = orderedChoices(shuffledSa);
check("5c. shuffled choices: select all and multiple choice get an option_order; true or false and numeric don't",
  Array.isArray(shuffledSa.option_order) && shuffledSa.option_order.slice().sort().join() === "0,1,2,3" && shuffledTf.option_order === undefined && shuffledNum.option_order === undefined && Array.isArray((takeViewQuestion(mcQuestions[0], rnd) as any).option_order));
check("5d. every shuffled choice keeps its own letter (the key names options by position)", order.every((o) => o.letter === String.fromCharCode(65 + o.index) && sa.options[o.index] === o.text), JSON.stringify(order));
check("5e. a numeric question with a letter for a key (none can be saved now) is read as multiple choice, the way it was graded before",
  questionKind({ type: "numeric", options: ["A. x", "B. y"], correct_answer: "B" }) === "multiple_choice" && (takeViewQuestion({ id: "x", type: "numeric", options: ["A. x", "B. y"], correct_answer: "B" }) as any).type === "multiple_choice");

// ── 6. Saving ────────────────────────────────────────────────────────────────────────────────────────────────────────
check("6a. multiple choice keeps its rule and message word for word",
  quizQuestionProblem({ id: "q1", question: "x", options: ["only one"], correct_answer: "A" }, 1) === QUESTION_SHAPE_ERROR
  && QUESTION_SHAPE_ERROR === "each question requires id, question, options[], correct_answer"
  && quizQuestionProblem(mcQuestions[0], 1) === null && quizQuestionProblem({ id: "q9", question: "x", options: ["a", "b"], correct_answer: "" }, 1) === null);
check("6b. the gap before: a numeric question (no options) under the old rule is refused with the old message",
  quizQuestionProblem({ ...abs, type: undefined }, 1) === QUESTION_SHAPE_ERROR && quizQuestionProblem(abs, 1) === null);
const probs = [
  quizQuestionProblem({ ...sa, correct_answer: "A" }, 3),
  quizQuestionProblem({ ...sa, correct_answer: "A,F" }, 3),
  quizQuestionProblem({ ...tf, correct_answer: "C" }, 2),
  quizQuestionProblem({ ...abs, correct_answer: "twelve" }, 4),
  quizQuestionProblem({ ...abs, tolerance: undefined }, 4),
  quizQuestionProblem({ ...pct, tolerance: 150 }, 5),
  quizQuestionProblem({ ...abs, units: "x".repeat(41) }, 4),
];
check("6c. each new kind's problems are named", probs.every((p) => typeof p === "string" && p.startsWith("Question ")), JSON.stringify(probs));
const stored = [normalizeQuizQuestion({ ...sa, correct_answer: "C, A" }), normalizeQuizQuestion({ ...abs, tolerance: "0.5", options: ["junk"], units: " mg/dL " }), normalizeQuizQuestion(mcQuestions[0])] as any[];
check("6d. stored forms: the set sorted, the tolerance a number, units trimmed, no options; multiple choice untouched (same object)",
  stored[0].correct_answer === "A,C" && stored[1].tolerance === 0.5 && stored[1].units === "mg/dL" && stored[1].options.length === 0 && stored[2] === mcQuestions[0]);

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
