// client/src/components/QuizTakenPicker.tsx
//
// Element 6's "Fill from a quiz taken" on the person page (REQ-188, Redington 2026-12-15: "Could the quizzes be linked under
// element 6 so we can click which one applies instead of having to hand type the name and score and date?"). It lists the
// quizzes this person took in VeritaComp, from the same read as the page's Quiz scores section (useQuizScores), and picking one
// hands back the quiz's title, score and date for Element 6. Like Fill from VeritaPT on Element 5, it fills the element's own
// fields only: it never marks Pass, and nothing is saved until Save.
import { useQuizScores } from "@/components/QuizScoresList";
import { fmtDate } from "@/lib/competencyElements";
import { passScoreText } from "@shared/quizPassScore";
import { element6FromAttempt, quizAttemptsToFill, RESULT_LABEL, type QuizScoreRow } from "@shared/quizScores";

const attemptLabel = (r: QuizScoreRow): string =>
  `${r.quiz_title}${r.attempt_no != null ? `, attempt ${r.attempt_no}` : ""}: ${r.score}% ${RESULT_LABEL[r.result]}`
  + `${r.pass_score != null ? ` (${passScoreText(r.pass_score).toLowerCase()})` : ""}, ${fmtDate(r.date_taken)}`;

export function QuizTakenPicker({ labId, staffEmployeeId, onPick }: {
  labId: number;
  staffEmployeeId: number;
  onPick: (filled: { quizId: string; score: string; dateTaken: string }, label: string) => void;
}) {
  const { data, isLoading, error } = useQuizScores(labId, staffEmployeeId);
  // A reader the Quiz scores rule refuses sees no list here either; the typed fields stay.
  if (error) return null;
  const attempts = quizAttemptsToFill(data?.rows || []);
  return (
    <div className="mb-2" data-testid="element-6-fill-quiz">
      {isLoading ? (
        <p className="text-[11px] text-muted-foreground">Loading quizzes taken...</p>
      ) : attempts.length === 0 ? (
        <p className="text-[11px] text-muted-foreground" data-testid="element-6-fill-quiz-none">
          No quizzes taken in VeritaComp&trade; yet. Type a quiz taken elsewhere below.
        </p>
      ) : (
        <label className="block">
          <span className="text-[10px] text-muted-foreground">Fill from a quiz taken</span>
          <select className="block w-full h-8 text-xs rounded-md border bg-background px-2" value=""
            onChange={(e) => {
              const r = attempts.find((a) => a.key === e.target.value);
              if (r) onPick(element6FromAttempt(r), attemptLabel(r));
            }}
            aria-label="Fill from a quiz taken" data-testid="element-6-fill-quiz-select">
            <option value="">Pick the quiz that applies...</option>
            {attempts.map((r) => <option key={r.key} value={r.key}>{attemptLabel(r)}</option>)}
          </select>
        </label>
      )}
    </div>
  );
}
