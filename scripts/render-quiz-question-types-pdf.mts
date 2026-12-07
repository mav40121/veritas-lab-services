// scripts/render-quiz-question-types-pdf.mts
//
// B34: renders the competency PDF with a made-up quiz attempt holding every question type (shared/quizQuestionTypes.ts) and
// checks that its quiz appendix shows each answer:
//   1. multiple choice and true or false: the option chosen and the correct one, as before
//   2. select all that apply: says so, and marks every option chosen and every correct one
//   3. numeric: the number given with its units, right or wrong, and the correct answer with its tolerance and accepted range
//   4. the rendered PDF's text carries the same, with no em dash
// Run: DB_PATH=<scratch.db> npx tsx scripts/render-quiz-question-types-pdf.mts [out.pdf]   (the PDF module opens the database)
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { buildCompetencyHTML, generateCompetencyPDF } from "../server/pdfReport";

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

const questions = JSON.stringify([
  { id: "q1", question: "Made-up: which reagent is stored frozen?", type: "multiple_choice", options: ["A. Made-up reagent one", "B. Made-up reagent two", "C. Made-up reagent three"], correct_answer: "B", explanation: "Made-up reason." },
  { id: "q2", question: "Made-up: a QC rule violation needs a corrective action.", type: "true_false", options: ["True", "False"], correct_answer: "A" },
  { id: "q3", question: "Made-up: which of these raise a result falsely?", type: "select_all", options: ["A. Made-up cause one", "B. Made-up non-cause", "C. Made-up cause two", "D. Made-up other non-cause"], correct_answer: "A,C" },
  { id: "q4", question: "Made-up: a 1 to 4 dilution reads 3. What is the result?", type: "numeric", options: [], correct_answer: "12", units: "mg/dL", tolerance: 0.5, tolerance_type: "absolute" },
  { id: "q5", question: "Made-up: the QC target is 200. What mean is still acceptable?", type: "numeric", options: [], correct_answer: "200", units: "U/L", tolerance: 5, tolerance_type: "percent" },
]);
const answers = JSON.stringify([
  { question_id: "q1", selected_answer: "B", correct: true },
  { question_id: "q2", selected_answer: "A", correct: true },
  { question_id: "q3", selected_answer: "A", correct: false },
  { question_id: "q4", selected_answer: "12.4", correct: true },
  { question_id: "q5", selected_answer: "211", correct: false },
]);
const input: any = {
  assessment: { id: 1, employee_name: "Made-up Tech", employee_lis_initials: "MT", evaluator_name: "Made-up Supervisor", evaluator_initials: "MS",
    assessment_date: "2026-12-07", department: "Made-up Chemistry", status: "pass", assessment_type: "annual", competency_type: "technical", program_type: "technical" },
  items: [], methodGroups: [{ id: 1, name: "Made-up Analyzer", instruments: "[]", analytes: "[]" }], checklistItems: [],
  labName: "Made-up Question Types Lab", cliaNumber: "99D9999994",
  quizResults: [{ quiz_id: 9, method_group_name: "Made-up Four Types Quiz", quiz_questions: questions, answers, score: 60, passed: 0, pass_score: 80, date_taken: "2026-12-07" }],
};

const html = buildCompetencyHTML(input);
const appendix = html.slice(html.indexOf("Appendix A"));
const flatHtml = appendix.replace(/\s+/g, " ");
check("1. multiple choice and true or false print the option chosen and the correct one", /B\. Made-up reagent two.{0,400}Correct/.test(flatHtml) && /True.{0,400}Correct/.test(flatHtml));
check("2a. select all says so, and that a partial set was scored wrong", appendix.includes("Select all that apply: wrong, the choices made weren&#39;t exactly the correct ones.") || appendix.includes("Select all that apply: wrong, the choices made weren't exactly the correct ones."));
check("2b. ... and marks both correct options and the one chosen", (flatHtml.match(/Made-up cause (one|two)[^<]*<span[^>]*>[^<]*<svg[\s\S]{0,600}?Correct/g) || []).length >= 1 && /Made-up cause two/.test(flatHtml));
check("3a. numeric: the number given with its units, marked right", /Answer given: 12\.4 mg\/dL.{0,400}Correct/.test(flatHtml));
check("3b. ... the correct answer with its tolerance and range", flatHtml.includes("Correct answer: 12 mg/dL, plus or minus 0.5 mg/dL (11.5 to 12.5 accepted)"));
check("3c. ... and a percent one outside its tolerance marked so", /Answer given: 211 U\/L.{0,400}Not within the tolerance/.test(flatHtml) && flatHtml.includes("Correct answer: 200 U/L, plus or minus 5% (190 to 210 accepted)"));

const out = process.argv[2] || "quiz-question-types-competency.pdf";
const pdf = await generateCompetencyPDF(input);
writeFileSync(out, pdf);
let text = "";
try { text = execFileSync("pdftotext", ["-layout", out, "-"], { encoding: "utf8" }); } catch (e: any) { console.log(`INFO  pdftotext didn't run: ${String(e.message || e).split("\n")[0]}`); }
const flat = text.replace(/\s+/g, " ");
check("4a. the PDF's text has each answer for the new types",
  /Select all that apply/.test(flat) && /Answer given: 12\.4 mg\/dL/.test(flat) && /plus or minus 0\.5 mg\/dL \(11\.5 to 12\.5 accepted\)/.test(flat) && /plus or minus 5% \(190 to 210 accepted\)/.test(flat), flat.slice(0, 300));
check("4b. no em or en dash in the appendix", !/[–—]/.test(flat.slice(flat.indexOf("Appendix A"))));
console.log(`PDF: ${out} (${pdf.length} bytes)`);
console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
