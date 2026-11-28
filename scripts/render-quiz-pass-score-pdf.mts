// scripts/render-quiz-pass-score-pdf.mts
//
// Renders the competency PDF with two made-up quiz results, one graded at a passing score of 80 and one from before passing
// scores could be set (pass_score NULL, graded at 100), and checks the words (shared/quizPassScore.ts):
//   1. the Element 6 note says the quiz passes at the passing score the laboratory set, not "Score must be 100% to pass"
//   2. the quiz appendix prints each attempt's own passing score: 80% on the new one, 100% on the one from before
//   3. the rendered PDF's text carries the same, with no em dash in the new words
// Run: npx tsx scripts/render-quiz-pass-score-pdf.mts [out.pdf]
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { buildCompetencyHTML, generateCompetencyPDF } from "../server/pdfReport";

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

const questions = JSON.stringify([1, 2, 3, 4, 5].map((n) => ({ id: `q${n}`, question: `Made-up question ${n}?`, options: ["A. right", "B. wrong"], correct_answer: "A", explanation: "" })));
const answers = (right: number) => JSON.stringify([1, 2, 3, 4, 5].map((n) => ({ question_id: `q${n}`, selected_answer: n <= right ? "A" : "B", correct: n <= right })));
const input: any = {
  assessment: { id: 1, employee_name: "Made-up Tech", employee_lis_initials: "MT", evaluator_name: "Made-up Supervisor", evaluator_initials: "MS",
    assessment_date: "2026-11-28", department: "Made-up Chemistry", status: "pass", assessment_type: "annual", competency_type: "technical", program_type: "technical" },
  items: [], methodGroups: [{ id: 1, name: "Made-up Analyzer", instruments: "[]", analytes: "[]" }], checklistItems: [],
  labName: "Made-up Passing Score Lab", cliaNumber: "99D9999993",
  quizResults: [
    { quiz_id: 7, method_group_name: "Made-up Analyzer", quiz_questions: questions, answers: answers(4), score: 80, passed: 1, pass_score: 80, date_taken: "2026-11-28" },
    { quiz_id: 3, method_group_name: "Made-up Older Quiz", quiz_questions: questions, answers: answers(5), score: 100, passed: 1, pass_score: null, date_taken: "2026-10-02" },
  ],
};

const html = buildCompetencyHTML(input);
check("1. the Element 6 note names the laboratory's passing score and no longer says 100%",
  html.includes("It passes at the passing score the laboratory set for the quiz.") && !html.includes("Score must be 100% to pass"));
check("2a. the appendix prints Passing score 80% on the attempt graded at 80", /Score: 80% \| Passing score 80% \|/.test(html));
check("2b. ... and Passing score 100% on the attempt from before", /Score: 100% \| Passing score 100% \|/.test(html));

const out = process.argv[2] || "quiz-pass-score-competency.pdf";
const pdf = await generateCompetencyPDF(input);
writeFileSync(out, pdf);
let text = "";
try { text = execFileSync("pdftotext", ["-layout", out, "-"], { encoding: "utf8" }); } catch (e: any) { text = ""; console.log(`INFO  pdftotext didn't run: ${String(e.message || e).split("\n")[0]}`); }
const flat = text.replace(/\s+/g, " ");
check("3a. the PDF's text has both attempts' passing scores and the new note",
  /Passing score 80%/.test(flat) && /Passing score 100%/.test(flat) && /passes at the passing score the laboratory set for the quiz/.test(flat), flat.slice(0, 200));
check("3b. no em dash in the new words", !/Passing score[^|]*—/.test(flat) && !html.includes("Passing score 80%—"));
console.log(`PDF: ${out} (${pdf.length} bytes)`);
console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
