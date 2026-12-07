// shared/quizQuestionTypes.ts
//
// The kinds of question a VeritaComp quiz can hold (B34, owner direction 2026-12-07). Before this, every question was multiple
// choice. A question's `type` says which kind it is; everything a quiz screen, a grader, the print or the competency PDF needs to
// know about a kind lives here, so they all read a question the same way.
//   - Multiple choice (type "multiple_choice", or no type on a question made before): one option is right. Its key
//     (correct_answer) is the option's position letter, A = first (shared/quizOptions.ts). Graded exactly as it always was: the
//     answer equals the key.
//   - True or false (type "true_false"): a multiple choice question with the two options "True" and "False", graded the same way.
//   - Select all that apply (type "select_all"): two or more options are right. The key holds every right option's letter, in
//     order, joined by commas ("A,C"); so does a submitted answer. It is right only when exactly that set is chosen: a partial set,
//     or one extra option, is wrong. The question tells staff "Select all that apply".
//   - Numeric (type "numeric"): a number typed in, with units text shown beside the box (`units`). The key is the number
//     (correct_answer, as text); `tolerance` and `tolerance_type` ("absolute", in the answer's units, or "percent", of the key)
//     say how far off an answer may be, plus or minus. The limits count as inside. No options.
// The key never reaches a person taking the quiz before they submit: takeViewQuestion is what the take screens get, and it
// carries no correct answer, explanation or tolerance. The units are part of the question, so they are shown.
import { optionIndexFor, optionLetter, shownOptions, type ShownOption } from "./quizOptions";

export type QuizQuestionType = "multiple_choice" | "true_false" | "select_all" | "numeric";
export type ToleranceType = "absolute" | "percent";

export const QUIZ_QUESTION_TYPES: ReadonlyArray<{ value: QuizQuestionType; label: string }> = [
  { value: "multiple_choice", label: "Multiple choice" },
  { value: "true_false", label: "True or false" },
  { value: "select_all", label: "Select all that apply" },
  { value: "numeric", label: "Numeric answer" },
];

export const TRUE_FALSE_OPTIONS: readonly string[] = ["True", "False"];
/** What a select-all question says to the person taking it. */
export const SELECT_ALL_PROMPT = "Select all that apply";
export const UNITS_MAX_CHARS = 40;
export const NUMBER_HINT = "Enter a number, for example 12.5";

/** The kind a question is graded and shown as. A question made before (no type) is multiple choice. A question that says it is
 * numeric but holds a key that isn't a number is read as multiple choice, the way it was graded before this file existed; one
 * with no key at all (what the take screens get) is read by its type. */
export function questionKind(q: any): QuizQuestionType {
  const t = q?.type;
  if (t === "true_false") return "true_false";
  if (t === "select_all") return "select_all";
  if (t === "numeric" && (q?.correct_answer === undefined || parseQuizNumber(q?.correct_answer) !== null)) return "numeric";
  return "multiple_choice";
}

/** The type to send with a question whose key is left out, so the screen reads it as the grader does. */
export function shownType(q: any): unknown {
  return q?.type === "numeric" && questionKind(q) !== "numeric" ? "multiple_choice" : q?.type;
}

/** True for the kinds answered by choosing one option (multiple choice, true or false). */
export function isSingleChoice(q: any): boolean {
  const k = questionKind(q);
  return k === "multiple_choice" || k === "true_false";
}

// ── Numbers ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const NUMBER_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/** A typed number: digits with an optional sign, decimal point and exponent. Commas, units or anything else make it not a
 * number (null), so "1,5" is never read as 15 or 1.5. */
export function parseQuizNumber(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!NUMBER_TEXT.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** A number for a person to read: no float noise (0.1 + 0.2 reads 0.3). */
export function formatQuizNumber(n: number): string {
  return String(Number(n.toPrecision(12)));
}

export function toleranceTypeOf(q: any): ToleranceType {
  return q?.tolerance_type === "percent" ? "percent" : "absolute";
}

/** The accepted range of a numeric question, or null when it isn't one. */
export function numericRange(q: any): { key: number; allowed: number; low: number; high: number; tolerance: number; type: ToleranceType } | null {
  if (questionKind(q) !== "numeric") return null;
  const key = parseQuizNumber(q.correct_answer);
  if (key === null) return null;
  const tol = parseQuizNumber(q.tolerance);
  const tolerance = tol !== null && tol >= 0 ? tol : 0;
  const type = toleranceTypeOf(q);
  const allowed = type === "percent" ? (Math.abs(key) * tolerance) / 100 : tolerance;
  return { key, allowed, low: key - allowed, high: key + allowed, tolerance, type };
}

/** Is the typed answer within the question's tolerance of its key? The limits are inside. A tiny allowance (a billionth) keeps a
 * limit like 1.5 plus or minus 0.1 from failing 1.6 on the computer's rounding. */
export function numericAccepts(q: any, answer: unknown): boolean {
  const range = numericRange(q);
  const given = parseQuizNumber(answer);
  if (!range || given === null) return false;
  const slack = 1e-9 * Math.max(1, Math.abs(range.key), Math.abs(given));
  return Math.abs(given - range.key) <= range.allowed + slack;
}

const unitsOf = (q: any): string => (typeof q?.units === "string" ? q.units.trim() : "");

/** "12.5 mg/dL": a typed answer with the question's units. */
export function numericAnswerText(q: any, answer: unknown): string {
  const n = parseQuizNumber(answer);
  const text = n === null ? String(answer ?? "").trim() : String(answer).trim();
  if (!text) return "No answer";
  const u = unitsOf(q);
  return u ? `${text} ${u}` : text;
}

/** "Plus or minus 0.5 mg/dL" or "plus or minus 5%": the tolerance in words. */
export function toleranceText(q: any): string {
  const range = numericRange(q);
  if (!range) return "";
  if (range.tolerance === 0) return "exact match";
  const u = unitsOf(q);
  return range.type === "percent"
    ? `plus or minus ${formatQuizNumber(range.tolerance)}%`
    : `plus or minus ${formatQuizNumber(range.tolerance)}${u ? ` ${u}` : ""}`;
}

/** "12 mg/dL, plus or minus 0.5 mg/dL (11.5 to 12.5 accepted)": the key of a numeric question, for the answer key and results. */
export function numericKeyText(q: any): string {
  const range = numericRange(q);
  if (!range) return "";
  const u = unitsOf(q);
  const key = `${String(q.correct_answer).trim()}${u ? ` ${u}` : ""}`;
  if (range.allowed === 0) return `${key}, exact match`;
  return `${key}, ${toleranceText(q)} (${formatQuizNumber(range.low)} to ${formatQuizNumber(range.high)} accepted)`;
}

// ── Select all that apply ──────────────────────────────────────────────────────────────────────────────────────────────

/** The letters in a select-all key or answer ("C, A" or ["C","A"]), each once, in order. Anything that isn't a single capital
 * letter is dropped. */
export function letterSet(raw: unknown): string[] {
  const parts = Array.isArray(raw) ? raw.map((x) => String(x ?? "")) : typeof raw === "string" ? raw.split(",") : [];
  const out = new Set<string>();
  for (const p of parts) {
    const s = p.trim().toUpperCase();
    if (/^[A-Z]$/.test(s)) out.add(s);
  }
  return Array.from(out).sort();
}

/** The stored form of a set of letters: "A,C". */
export function selectAllKey(letters: Iterable<string>): string {
  return letterSet(Array.from(letters)).join(",");
}

// ── Answering and grading ─────────────────────────────────────────────────────────────────────────────────────────────

/** Is `answer` an answer to this question: one of its shown choices, a set of them, or a number? Used to refuse an attempt with
 * a question left unanswered (QUIZ_UNANSWERED), the rule shared/quizGrading.ts isChoiceOf set for multiple choice. */
export function isAnswerOf(q: any, answer: unknown): boolean {
  const kind = questionKind(q);
  if (kind === "numeric") return parseQuizNumber(answer) !== null;
  const letters = new Set(shownOptions(q?.options).map((o) => o.letter));
  if (kind === "select_all") {
    const picked = letterSet(answer);
    const raw = Array.isArray(answer) ? answer.length : typeof answer === "string" ? answer.split(",").filter((s) => s.trim() !== "").length : 0;
    return picked.length > 0 && picked.length === raw && picked.every((l) => letters.has(l));
  }
  return typeof answer === "string" && answer !== "" && letters.has(answer);
}

/** Is this answer right? Multiple choice and true or false: the answer equals the key, exactly as before. Select all: exactly the
 * key's set. Numeric: within the tolerance. */
export function answerIsCorrect(q: any, answer: unknown): boolean {
  const kind = questionKind(q);
  if (kind === "numeric") return numericAccepts(q, answer);
  if (kind === "select_all") {
    const key = letterSet(q?.correct_answer);
    const given = letterSet(answer);
    return key.length > 0 && given.length === key.length && given.every((l, i) => l === key[i]);
  }
  return typeof answer === "string" && answer !== "" && answer === q?.correct_answer;
}

/** The answer as it is stored on the result: a select-all set in its stored form ("A,C"), a number as typed, anything else as
 * sent (multiple choice is stored as it always was). */
export function storedAnswer(q: any, answer: unknown): unknown {
  const kind = questionKind(q);
  if (kind === "select_all" && (Array.isArray(answer) || typeof answer === "string")) {
    const letters = letterSet(answer);
    return letters.length ? letters.join(",") : answer;
  }
  if (kind === "numeric" && typeof answer === "string") return answer.trim();
  return answer;
}

/** The line under a select-all question once it is scored, since every option can look right on its own when one is missing. */
export function selectAllVerdict(correct: boolean | null | undefined): string {
  return correct
    ? `${SELECT_ALL_PROMPT}: right, exactly the correct choices were chosen.`
    : `${SELECT_ALL_PROMPT}: wrong, the choices made weren't exactly the correct ones.`;
}

/** Was the option at `index` chosen in this answer? */
export function optionChosen(q: any, answer: unknown, index: number): boolean {
  if (questionKind(q) === "select_all") return letterSet(answer).includes(optionLetter(index));
  return optionIndexFor(q?.options, typeof answer === "string" ? answer : answer == null ? null : String(answer)) === index;
}

/** Is the option at `index` one the key names? */
export function optionIsKey(q: any, index: number): boolean {
  return optionChosen(q, q?.correct_answer, index);
}

// ── What the take screens get ──────────────────────────────────────────────────────────────────────────────────────────

/** Do this question's choices take part in "Shuffle answer choices"? Multiple choice and select all do; true or false keeps
 * True first, and a numeric question has no choices. */
export function shufflesChoices(q: any): boolean {
  const k = questionKind(q);
  return k === "multiple_choice" || k === "select_all";
}

/** One question as a person taking the quiz receives it: no correct answer, explanation or tolerance. `randomInt(n)` (0 to n-1)
 * is given when the quiz shuffles answer choices; the order then goes out as `option_order`, a list of option positions, so
 * every choice keeps its own letter (the key names options by position). */
export function takeViewQuestion(q: any, randomInt?: (n: number) => number): Record<string, unknown> {
  const out: Record<string, unknown> = { id: q?.id, question: q?.question, type: shownType(q), options: q?.options, image: q?.image ?? null };
  if (questionKind(q) === "numeric") {
    out.options = [];
    out.units = unitsOf(q);
  }
  if (randomInt && shufflesChoices(q)) {
    const order = shownOptions(q?.options).map((o) => o.index);
    for (let i = order.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [order[i], order[j]] = [order[j], order[i]];
    }
    out.option_order = order;
  }
  return out;
}

/** The choices of a question in the order to show them: `option_order` when the server sent one that names exactly the shown
 * options, else stored order. */
export function orderedChoices(q: any): ShownOption[] {
  const shown = shownOptions(q?.options);
  const order = Array.isArray(q?.option_order) ? q.option_order.map(Number) : null;
  if (!order || order.length !== shown.length) return shown;
  const byIndex = new Map(shown.map((o) => [o.index, o]));
  const out = order.map((i: number) => byIndex.get(i)).filter(Boolean) as ShownOption[];
  return out.length === shown.length && new Set(order).size === order.length ? out : shown;
}

// ── The quiz's "Shuffle answer choices" setting (competency_quizzes.randomize_options, off unless the lab turns it on) ──────

export const SHUFFLE_CHOICES_LABEL = "Shuffle answer choices";
export const SHUFFLE_CHOICES_HELP =
  "Each attempt shows the choices of multiple choice and select all that apply questions in a different order. True or false keeps True first. Leave it off when a choice points to another (All of the above, Both A and B) or the choices carry their own letters.";

export function isChoiceShuffle(quiz: { randomize_options?: unknown } | null | undefined): boolean {
  return Number(quiz?.randomize_options) === 1;
}

/** The stored flag from a create or edit body: left out, it keeps what's stored (BUG-055's rule for a quiz's settings). */
export function choiceShuffleFlag(bodyValue: unknown, stored: unknown = 0): 0 | 1 {
  if (bodyValue === undefined) return Number(stored) === 1 ? 1 : 0;
  return bodyValue === true || bodyValue === 1 || bodyValue === "1" ? 1 : 0;
}

// ── Saving a quiz ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the routes said for a malformed question before question types; kept word for word for multiple choice. */
export const QUESTION_SHAPE_ERROR = "each question requires id, question, options[], correct_answer";

/** Why one question can't be saved, or null. `n` is its 1-based position. Multiple choice keeps exactly the rule it had (an id, a
 * question, at least 2 options and a correct answer, all text), so no quiz that could be saved before is refused now. */
export function quizQuestionProblem(q: any, n: number): string | null {
  if (!q || typeof q.id !== "string" || typeof q.question !== "string") return QUESTION_SHAPE_ERROR;
  const t = q.type;
  if (t !== "true_false" && t !== "select_all" && t !== "numeric") {
    return Array.isArray(q.options) && q.options.length >= 2 && typeof q.correct_answer === "string" ? null : QUESTION_SHAPE_ERROR;
  }
  if (t === "numeric") {
    if (parseQuizNumber(q.correct_answer) === null) return `Question ${n}: the correct answer must be a number (${NUMBER_HINT.toLowerCase()})`;
    const tol = parseQuizNumber(q.tolerance);
    if (tol === null || tol < 0) return `Question ${n}: enter the tolerance, 0 or more (0 means the answer must match exactly)`;
    if (toleranceTypeOf(q) === "percent" && tol > 100) return `Question ${n}: a percent tolerance can't be more than 100%`;
    if (q.tolerance_type != null && q.tolerance_type !== "absolute" && q.tolerance_type !== "percent") return `Question ${n}: the tolerance is either in units or a percent`;
    if (q.units != null && typeof q.units !== "string") return `Question ${n}: the units must be text`;
    if (typeof q.units === "string" && q.units.trim().length > UNITS_MAX_CHARS) return `Question ${n}: the units can be up to ${UNITS_MAX_CHARS} characters`;
    return null;
  }
  if (!Array.isArray(q.options) || q.options.length < 2 || typeof q.correct_answer !== "string") return QUESTION_SHAPE_ERROR;
  const letters = new Set(shownOptions(q.options).map((o) => o.letter));
  if (t === "true_false") {
    return letters.has(q.correct_answer) ? null : `Question ${n}: choose True or False as the correct answer`;
  }
  const key = letterSet(q.correct_answer);
  if (key.length < 2) return `Question ${n}: a select all that apply question needs two or more correct choices`;
  if (!key.every((l) => letters.has(l))) return `Question ${n}: every correct choice must be one of the question's options`;
  return null;
}

/** The first problem in a quiz's questions, or null. */
export function quizQuestionsProblem(questions: readonly any[]): string | null {
  for (let i = 0; i < questions.length; i++) {
    const p = quizQuestionProblem(questions[i], i + 1);
    if (p) return p;
  }
  return null;
}

/** A question as it is stored: a select-all key in its stored form, a numeric question's tolerance as a number with its type,
 * its units trimmed and no options. Multiple choice and true or false are stored as sent. */
export function normalizeQuizQuestion<T>(q: T): T {
  const x = q as any;
  if (x?.type === "select_all") return { ...x, correct_answer: selectAllKey(letterSet(x.correct_answer)) };
  if (x?.type === "numeric") {
    const units = typeof x.units === "string" ? x.units.trim() : "";
    return {
      ...x,
      options: [],
      correct_answer: String(x.correct_answer).trim(),
      tolerance: parseQuizNumber(x.tolerance) ?? 0,
      tolerance_type: toleranceTypeOf(x),
      units,
    };
  }
  return q;
}
