// shared/quizPassScore.ts
//
// A VeritaComp quiz's passing score is the laboratory's (Michael 2026-11-28, option 1). CLIA sets no passing score for a
// competency quiz, so the product picks no number: whoever makes a quiz types its passing score, a whole percent from 1 to
// 100, and nothing is filled in for them (New Quiz starts empty; the create routes refuse a quiz without one). This is the
// rule VeritaDC's attestation quizzes already follow (policy_documents.quiz_pass_threshold).
//   - A quiz made before this rule has no passing score on file (competency_quizzes.pass_score NULL) and reads 100%, the
//     rule it was made under. Edit Quiz shows it as 100 and an edit that leaves it out keeps it.
//   - An attempt passes when its score, the whole percent shown on every screen, is at least the passing score. At 100 that is
//     the rule every quiz was graded under before (score === 100).
//   - Each scored attempt records the passing score it was graded against (competency_quiz_results.pass_score; NULL on rows
//     from before, which were graded at 100). A later change to the quiz never re-judges an attempt on file.

/** The passing score a quiz made before this rule was graded at, and still is. */
export const PASS_SCORE_BEFORE_RULE = 100;

export const PASS_SCORE_LABEL = "Passing score (%)";
export const PASS_SCORE_HELP = "The lowest score that passes this quiz, as a whole percent from 1 to 100. Your laboratory sets it; VeritaComp™ doesn't suggest one.";
export const PASS_SCORE_REQUIRED_MESSAGE = "Enter the passing score, a whole percent from 1 to 100.";

const isValid = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 100;

/** Read what a person typed or a request sent. Empty, a fraction, 0 or above 100 is refused, never rounded or defaulted. */
export function cleanPassScore(raw: unknown): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === null || raw === undefined) return { ok: false, error: PASS_SCORE_REQUIRED_MESSAGE };
  const text = typeof raw === "string" ? raw.trim() : raw;
  if (text === "") return { ok: false, error: PASS_SCORE_REQUIRED_MESSAGE };
  const n = typeof text === "number" ? text : /^\d+$/.test(String(text)) ? Number(text) : NaN;
  return isValid(n) ? { ok: true, value: n } : { ok: false, error: PASS_SCORE_REQUIRED_MESSAGE };
}

/** The passing score a quiz grades at now: its own, or 100 for a quiz made before this rule. */
export function passScoreOf(quiz: { pass_score?: unknown } | null | undefined): number {
  const n = quiz?.pass_score == null ? NaN : Number(quiz.pass_score);
  return isValid(n) ? n : PASS_SCORE_BEFORE_RULE;
}

/** The passing score an attempt on file was graded against: the one it recorded, or 100 for an attempt from before. */
export function recordedPassScore(result: { pass_score?: unknown } | null | undefined): number {
  return passScoreOf(result);
}

/** The whole percent of questions answered right, the score every screen shows and the result stores. */
export function scorePercent(correct: number, total: number): number {
  return total > 0 ? Math.round((correct / total) * 100) : 0;
}

/** Does `correct` of `total` reach the passing score? Judged on the score shown (scorePercent), so 2 of 3 reads 67% and passes
 *  at 67, and at 100 it is exactly the rule quizzes were graded under before. */
export function passesAt(correct: number, total: number, passScore: number): boolean {
  if (!(total > 0) || !isValid(passScore)) return false;
  return scorePercent(correct, total) >= passScore;
}

/** "Passing score 80%", for the quiz card, the Take a Quiz screen, Results and the competency PDF. */
export function passScoreText(passScore: number): string {
  return `Passing score ${passScore}%`;
}
