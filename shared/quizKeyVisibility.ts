// shared/quizKeyVisibility.ts
//
// What staff see after a quiz attempt (BUG-207, owner decision 2026-12-07). A laboratory setting the owner or an admin chooses
// (labs.quiz_key_visibility), for anyone who is not an editor or evaluator of the quiz: a Staff login, or anyone reading their own
// record. Editors and evaluators (edit on VeritaComp in the lab) always see the full key.
//   1. "while_retake_remains" (the default, and what every lab reads until its owner or an admin chooses): the correct answers stay
//      hidden while a retake remains. Staff see their score, which questions they missed and their own answers; once the quiz is
//      passed or no retake remains, they see the correct answers.
//   2. "never": the correct answers are never shown to staff.
//   3. "always": the correct answers are shown after every attempt (the behaviour before this setting).
// Hidden means: no correct answer on any question, no tolerance on a numeric question (the correct value and how far off an answer
// may be are both the key), and no explanation on a question the person missed (an explanation can't be read for whether it gives
// the answer away, so a missed question's is treated as if it does). A question answered right keeps its explanation.
// A quiz set to retake automatically still hides the key on a failed attempt whatever this says (shared/quizAutoRetake.ts).
//
// "A retake remains" comes from the existing retake rule (shared/quizRetake.ts quizRetakeDecision), on the person's latest attempt
// at the quiz on their staff login:
//   - an attempt is open (assigned, not yet taken; RETAKE_OPEN), or the latest attempt failed or was voided and a retake can be
//     assigned: a retake remains;
//   - the latest attempt passed (RETAKE_PASSED), has no score on file (RETAKE_NO_SCORE), or the person is not on the lab's active
//     roster (NOT_ON_ROSTER): no retake remains.
// VeritaComp sets no cap on retakes (the lab's policy), so for someone still on the active roster this means the key shows once they
// pass. A person who has only taken the quiz on a competency record (no staff login attempt) is judged on their latest scored attempt
// there: passed, or off the roster, shows the key; failed or voided while on the roster hides it, since an evaluator can give the
// quiz again on the record.
import { quizRetakeDecision, type LatestQuizAttempt } from "./quizRetake";
import { shownType } from "./quizQuestionTypes";

export type QuizKeyVisibility = "while_retake_remains" | "never" | "always";

export const QUIZ_KEY_VISIBILITY_DEFAULT: QuizKeyVisibility = "while_retake_remains";
export const QUIZ_KEY_VISIBILITY_TITLE = "What staff see after a quiz attempt";

export const QUIZ_KEY_VISIBILITY_CHOICES: ReadonlyArray<{ value: QuizKeyVisibility; label: string; help: string }> = [
  {
    value: "while_retake_remains",
    label: "Correct answers stay hidden while a retake remains",
    help: "Staff see their score, which questions they missed and their own answers. Once they pass the quiz, or no retake remains, they see the correct answers.",
  },
  {
    value: "never",
    label: "Correct answers are never shown to staff",
    help: "Staff see their score, which questions they missed and their own answers, never the correct answers.",
  },
  {
    value: "always",
    label: "Correct answers are shown after every attempt",
    help: "Staff see the correct answers and explanations after each attempt, passed or not.",
  },
];

const VALUES = new Set<string>(QUIZ_KEY_VISIBILITY_CHOICES.map((c) => c.value));

/** The lab's stored value as a setting: empty or anything unknown reads as the default (option 1). */
export function readQuizKeyVisibility(raw: unknown): QuizKeyVisibility {
  return typeof raw === "string" && VALUES.has(raw) ? (raw as QuizKeyVisibility) : QUIZ_KEY_VISIBILITY_DEFAULT;
}

/** A value sent to change it: one of the three, nothing else. */
export function parseQuizKeyVisibility(raw: unknown): { ok: true; value: QuizKeyVisibility } | { ok: false; error: string } {
  return typeof raw === "string" && VALUES.has(raw)
    ? { ok: true, value: raw as QuizKeyVisibility }
    : { ok: false, error: "Choose one of the three settings for what staff see after a quiz attempt." };
}

export function quizKeyVisibilityLabel(v: QuizKeyVisibility): string {
  return QUIZ_KEY_VISIBILITY_CHOICES.find((c) => c.value === v)?.label ?? QUIZ_KEY_VISIBILITY_CHOICES[0].label;
}

/** Does a retake remain for this person on this quiz? `latestAssigned` is their latest attempt on a staff login (null when none);
 *  `latestOnRecord` their latest scored attempt on a competency record, read only when there is no staff login attempt. */
export function retakeRemains(latestAssigned: LatestQuizAttempt | null, latestOnRecord: { passed: number | boolean | null; voided?: boolean } | null, onRoster: boolean): boolean {
  if (latestAssigned) {
    const d = quizRetakeDecision(latestAssigned, onRoster);
    return d.ok || d.code === "RETAKE_OPEN";
  }
  if (!onRoster) return false;
  if (!latestOnRecord) return false;
  return !!latestOnRecord.voided || Number(latestOnRecord.passed) !== 1;
}

/** Are the correct answers shown to someone who isn't an editor or evaluator, under the lab's setting? */
export function keyShownToStaff(setting: QuizKeyVisibility, remains: boolean): boolean {
  if (setting === "always") return true;
  if (setting === "never") return false;
  return !remains;
}

/** The questions with the key taken out: no correct answer or tolerance anywhere, and no explanation on a question the person
 *  missed. `answers` are the attempt's graded answers ({question_id, correct}). */
export function questionsWithoutKey<T>(questions: readonly T[], answers: ReadonlyArray<{ question_id?: unknown; correct?: unknown }>): T[] {
  const right = new Set(answers.filter((a) => a && a.correct === true).map((a) => String(a.question_id)));
  return questions.map((q) => {
    const { correct_answer: _k, tolerance: _t, tolerance_type: _tt, explanation, ...rest } = (q ?? {}) as any;
    const out: any = { ...rest, type: shownType(q) };
    if (out.type === undefined) delete out.type;
    if (right.has(String((q as any)?.id)) && explanation != null) out.explanation = explanation;
    return out as T;
  });
}

/** Why the correct answers aren't shown, in the words a staff member reads. */
export function keyHiddenLine(reason: QuizKeyVisibility | "auto_retake" | null | undefined): string {
  if (reason === "auto_retake") return "The questions you missed are marked. The correct answers aren't shown, because this quiz gives you another attempt right away.";
  if (reason === "never") return "The questions you missed are marked. Your laboratory doesn't show staff the correct answers.";
  return "The questions you missed are marked. Your laboratory shows the correct answers once you pass this quiz or no retake remains.";
}

/** The note on a competency PDF printed without the key. */
export function keyHiddenPdfNote(reason: QuizKeyVisibility | null | undefined): string {
  return reason === "never"
    ? "Correct answers aren't printed on this copy: the laboratory doesn't show staff the correct answers."
    : "Correct answers aren't printed on this copy: the laboratory shows them once the quiz is passed or no retake remains.";
}
