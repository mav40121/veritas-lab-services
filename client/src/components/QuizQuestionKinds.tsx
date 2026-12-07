// client/src/components/QuizQuestionKinds.tsx
//
// The parts of a VeritaComp quiz screen that differ by question kind (B34, shared/quizQuestionTypes.ts): answering a select all
// that apply or numeric question, showing a numeric answer beside its key, and the builder's answer editor for every kind. A
// multiple choice or true or false question is answered with the screens' own radio buttons, as before.
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Plus } from "lucide-react";
import { optionLetter } from "@shared/quizOptions";
import {
  letterSet, NUMBER_HINT, numericAnswerText, numericKeyText, orderedChoices, parseQuizNumber, questionKind, QUIZ_QUESTION_TYPES,
  SELECT_ALL_PROMPT, selectAllKey, TRUE_FALSE_OPTIONS, UNITS_MAX_CHARS, type QuizQuestionType,
} from "@shared/quizQuestionTypes";

/** True for the kinds this file's answer input handles (select all, numeric); the others use the screen's radio buttons. */
export function usesKindInput(q: any): boolean {
  const k = questionKind(q);
  return k === "select_all" || k === "numeric";
}

/** Answering a select-all question (a checkbox per choice, in the order the server sent) or a numeric one (a number box with the
 * question's units). The value is what goes to the server: "A,C" for a set, the typed text for a number. */
export function QuizKindAnswerInput({
  q, value, onChange, testIdPrefix, compact = false,
}: {
  q: any;
  value: string | undefined;
  onChange: (v: string) => void;
  testIdPrefix: string;
  compact?: boolean;
}) {
  const kind = questionKind(q);
  const text = compact ? "text-xs" : "text-sm";
  if (kind === "numeric") {
    const typed = value ?? "";
    const bad = typed.trim() !== "" && parseQuizNumber(typed) === null;
    const units = typeof q?.units === "string" ? q.units.trim() : "";
    return (
      <div className="space-y-1" data-testid={`${testIdPrefix}-numeric`}>
        <label className={`block ${compact ? "text-[11px]" : "text-xs"} text-muted-foreground`} htmlFor={`${testIdPrefix}-number-${q.id}`}>
          Your answer{units ? ` (${units})` : ""}
        </label>
        <div className="flex items-center gap-2">
          <Input
            id={`${testIdPrefix}-number-${q.id}`}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={typed}
            onChange={(e) => onChange(e.target.value)}
            className={`${compact ? "h-8 text-xs" : "h-10 text-base"} w-40 max-w-full`}
            aria-invalid={bad}
            data-testid={`${testIdPrefix}-number`}
          />
          {units && <span className={`${text} text-muted-foreground`} data-testid={`${testIdPrefix}-units`}>{units}</span>}
        </div>
        {bad && <div className="text-[11px] text-red-700 dark:text-red-400" data-testid={`${testIdPrefix}-number-hint`}>{NUMBER_HINT}.</div>}
      </div>
    );
  }
  const picked = new Set(letterSet(value));
  const toggle = (letter: string) => {
    const next = new Set(picked);
    if (next.has(letter)) next.delete(letter); else next.add(letter);
    onChange(selectAllKey(next));
  };
  return (
    <div className="space-y-2" data-testid={`${testIdPrefix}-select-all`}>
      <div className={`${compact ? "text-[11px]" : "text-xs"} font-semibold text-foreground`} data-testid={`${testIdPrefix}-select-all-prompt`}>{SELECT_ALL_PROMPT}</div>
      {orderedChoices(q).map(({ text: opt, letter, index }) => {
        const checked = picked.has(letter);
        return (
          <label
            key={index}
            className={`flex items-center gap-2 ${text} cursor-pointer ${compact ? "p-1.5" : "p-2"} rounded border ${checked ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40"}`}
          >
            <input type="checkbox" checked={checked} onChange={() => toggle(letter)} data-testid={`${testIdPrefix}-option-${letter}`} />
            {opt}
          </label>
        );
      })}
    </div>
  );
}

/** A numeric question's answer beside its key: the number given (marked right or wrong) and, unless the key is held back, the
 * correct answer with its tolerance. */
export function QuizNumericReview({
  q, answer, correct, keyHidden = false, compact = false,
}: {
  q: any;
  answer: unknown;
  correct: boolean | null | undefined;
  keyHidden?: boolean;
  compact?: boolean;
}) {
  const size = compact ? "text-[10px]" : "text-xs";
  return (
    <div className={`space-y-0.5 ${size}`} data-testid="quiz-numeric-review">
      <div className={`px-1 py-0.5 rounded ${correct ? "bg-emerald-100 dark:bg-emerald-900/30" : "bg-red-100 dark:bg-red-900/30"}`}>
        Answer given: <span className="font-semibold" data-testid="quiz-numeric-given">{numericAnswerText(q, answer)}</span>
        {correct
          ? <span className="text-emerald-700 dark:text-emerald-400 font-semibold ml-1">{"✓"} within the tolerance</span>
          : <span className="text-red-700 dark:text-red-400 font-semibold ml-1">{"✗"} not within the tolerance</span>}
      </div>
      {!keyHidden && (
        <div className="px-1 py-0.5" data-testid="quiz-numeric-key">
          Correct answer: <span className="font-semibold">{numericKeyText(q)}</span>
        </div>
      )}
    </div>
  );
}

// ── The builder ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface EditableQuizQuestion {
  id: string;
  question: string;
  type?: string;
  options: string[];
  correct_answer: string;
  explanation?: string;
  units?: string | null;
  tolerance?: number | string | null;
  tolerance_type?: string | null;
  [k: string]: unknown;
}

const BLANK_CHOICES = ["A. ", "B. ", "C. ", "D. "];
const MAX_CHOICES = 8;

/** What changes on a question when its kind is changed in the builder. Multiple choice and select all keep their choices; true
 * or false takes "True" and "False"; numeric has none. A numeric question's fields are dropped from the others. */
export function changeQuestionType(q: EditableQuizQuestion, next: QuizQuestionType): Partial<EditableQuizQuestion> {
  const from = questionKind(q);
  const numericOff = { units: undefined, tolerance: undefined, tolerance_type: undefined };
  if (next === "true_false") return { ...numericOff, type: next, options: [...TRUE_FALSE_OPTIONS], correct_answer: "A" };
  if (next === "numeric") return { type: next, options: [], correct_answer: "", units: "", tolerance: "", tolerance_type: "absolute" };
  const keep = (from === "multiple_choice" || from === "select_all") && q.options.length >= 2;
  const options = keep ? q.options : [...BLANK_CHOICES];
  const first = letterSet(q.correct_answer)[0] ?? "A";
  return { ...numericOff, type: next, options, correct_answer: keep ? (next === "select_all" ? selectAllKey(letterSet(q.correct_answer)) || "A" : first) : "A" };
}

/** The builder's answer part of one question: its kind, then the choices and the correct one(s), or the number, units and
 * tolerance. `optionTestId` keeps the test ids the screens already had on a multiple choice option. */
export function QuizQuestionAnswerEditor({
  q, qIdx, radioName, onChange, onOptionChange, optionTestId, testIdPrefix,
}: {
  q: EditableQuizQuestion;
  qIdx: number;
  radioName: string;
  onChange: (patch: Partial<EditableQuizQuestion>) => void;
  onOptionChange: (oIdx: number, value: string) => void;
  optionTestId?: (oIdx: number) => string | undefined;
  testIdPrefix: string;
}) {
  const kind = questionKind({ ...q, correct_answer: q.type === "numeric" ? undefined : q.correct_answer });
  const keyLetters = new Set(letterSet(q.correct_answer));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-[11px] text-muted-foreground" htmlFor={`${testIdPrefix}-type-${qIdx}`}>Answer type</label>
        <select
          id={`${testIdPrefix}-type-${qIdx}`}
          value={kind}
          onChange={(e) => onChange(changeQuestionType(q, e.target.value as QuizQuestionType))}
          className="text-xs h-7 rounded-md border border-input bg-background px-2"
          data-testid={`${testIdPrefix}-type-${qIdx}`}
        >
          {QUIZ_QUESTION_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
      </div>

      {kind === "numeric" ? (
        <div className="space-y-1.5" data-testid={`${testIdPrefix}-numeric-${qIdx}`}>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
            <div>
              <label className="text-[11px] text-muted-foreground" htmlFor={`${testIdPrefix}-key-${qIdx}`}>Correct answer (a number)</label>
              <Input
                id={`${testIdPrefix}-key-${qIdx}`}
                inputMode="decimal"
                placeholder="e.g. 12.5"
                value={q.correct_answer}
                onChange={(e) => onChange({ correct_answer: e.target.value })}
                className="text-xs h-7"
                data-testid={`${testIdPrefix}-key-${qIdx}`}
              />
            </div>
            <div>
              <label className="text-[11px] text-muted-foreground" htmlFor={`${testIdPrefix}-units-${qIdx}`}>Units (shown with the answer box)</label>
              <Input
                id={`${testIdPrefix}-units-${qIdx}`}
                placeholder="e.g. mg/dL"
                maxLength={UNITS_MAX_CHARS}
                value={q.units ?? ""}
                onChange={(e) => onChange({ units: e.target.value })}
                className="text-xs h-7"
                data-testid={`${testIdPrefix}-units-${qIdx}`}
              />
            </div>
            <div>
              <label className="text-[11px] text-muted-foreground" htmlFor={`${testIdPrefix}-tolerance-${qIdx}`}>Tolerance, plus or minus</label>
              <div className="flex gap-1">
                <Input
                  id={`${testIdPrefix}-tolerance-${qIdx}`}
                  inputMode="decimal"
                  placeholder="0 = exact"
                  value={q.tolerance == null ? "" : String(q.tolerance)}
                  onChange={(e) => onChange({ tolerance: e.target.value })}
                  className="text-xs h-7 w-24"
                  data-testid={`${testIdPrefix}-tolerance-${qIdx}`}
                />
                <select
                  aria-label="Tolerance in units or percent"
                  value={q.tolerance_type === "percent" ? "percent" : "absolute"}
                  onChange={(e) => onChange({ tolerance_type: e.target.value })}
                  className="text-xs h-7 rounded-md border border-input bg-background px-1"
                  data-testid={`${testIdPrefix}-tolerance-type-${qIdx}`}
                >
                  <option value="absolute">{q.units?.trim() ? q.units.trim() : "units"}</option>
                  <option value="percent">%</option>
                </select>
              </div>
            </div>
          </div>
          <p className="text-[11px] text-muted-foreground" data-testid={`${testIdPrefix}-numeric-preview-${qIdx}`}>
            {parseQuizNumber(q.correct_answer) !== null && parseQuizNumber(q.tolerance) !== null
              ? `Graded right: ${numericKeyText({ ...q, type: "numeric" })}.`
              : "Type the correct number and how far off an answer may be. The limits count as right."}
          </p>
        </div>
      ) : kind === "true_false" ? (
        <div className="flex flex-wrap gap-3" data-testid={`${testIdPrefix}-tf-${qIdx}`}>
          {q.options.map((opt, oIdx) => {
            const letter = optionLetter(oIdx);
            return (
              <label key={oIdx} className="flex items-center gap-1.5 text-xs cursor-pointer">
                <input
                  type="radio"
                  name={radioName}
                  checked={q.correct_answer === letter}
                  onChange={() => onChange({ correct_answer: letter })}
                  className="h-3.5 w-3.5"
                  aria-label={`Correct answer ${opt}`}
                  data-testid={`${testIdPrefix}-tf-${qIdx}-${letter}`}
                />
                {opt}
              </label>
            );
          })}
          <span className="text-[11px] text-muted-foreground">Choose the correct one.</span>
        </div>
      ) : (
        <div className="space-y-1.5">
          {kind === "select_all" && (
            <p className="text-[11px] text-muted-foreground">Tick every correct choice (two or more). Staff see "{SELECT_ALL_PROMPT}"; the question is right only when exactly these are chosen.</p>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {q.options.map((opt, oIdx) => {
              const letter = optionLetter(oIdx);
              return (
                <div key={oIdx} className="flex items-center gap-1.5">
                  {kind === "select_all" ? (
                    <input
                      type="checkbox"
                      checked={keyLetters.has(letter)}
                      onChange={() => {
                        const next = new Set(keyLetters);
                        if (next.has(letter)) next.delete(letter); else next.add(letter);
                        onChange({ correct_answer: selectAllKey(next) });
                      }}
                      className="h-3.5 w-3.5"
                      aria-label={`Correct choice ${letter}`}
                      data-testid={`${testIdPrefix}-correct-${qIdx}-${letter}`}
                    />
                  ) : (
                    <input
                      type="radio"
                      name={radioName}
                      checked={q.correct_answer === letter}
                      onChange={() => onChange({ correct_answer: letter })}
                      className="h-3.5 w-3.5"
                      aria-label={`Correct answer ${letter}`}
                    />
                  )}
                  <Input
                    placeholder={`${letter}. option text`}
                    value={opt}
                    onChange={(e) => onOptionChange(oIdx, e.target.value)}
                    className="text-xs h-7"
                    data-testid={optionTestId?.(oIdx) ?? `${testIdPrefix}-option-${qIdx}-${oIdx}`}
                  />
                </div>
              );
            })}
          </div>
          {kind === "select_all" && q.options.length < MAX_CHOICES && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-xs"
              onClick={() => onChange({ options: [...q.options, `${optionLetter(q.options.length)}. `] })}
              data-testid={`${testIdPrefix}-add-choice-${qIdx}`}
            >
              <Plus className="h-3 w-3 mr-1" /> Add a choice
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
