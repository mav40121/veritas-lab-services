// server/quizKeyVisibility.ts
//
// What staff see after a quiz attempt (BUG-207; the rule and its words are in shared/quizKeyVisibility.ts). Reads the lab's setting
// (labs.quiz_key_visibility, empty = option 1) and the person's attempts, and takes the key out of what a reader who isn't an editor
// or evaluator of the quiz gets: the staff login's submit response, GET /api/veritacomp/assessments/:id/quiz-results and the
// competency PDFs a Staff login can download for their own record.
import { moduleEditInLab } from "./labAccessGuard";
import {
  keyShownToStaff, questionsWithoutKey, readQuizKeyVisibility, retakeRemains, type QuizKeyVisibility,
} from "@shared/quizKeyVisibility";

export function labQuizKeyVisibility(sqlite: any, labId: number | null | undefined): QuizKeyVisibility {
  if (!(Number(labId) > 0)) return readQuizKeyVisibility(null);
  const row = sqlite.prepare("SELECT quiz_key_visibility FROM labs WHERE id = ?").get(Number(labId)) as any;
  return readQuizKeyVisibility(row?.quiz_key_visibility);
}

/** Someone who sees the full key everywhere: edit on VeritaComp in the lab (the lab's owner or an admin, or an editing seat). */
export function seesFullQuizKey(sqlite: any, labId: number | null | undefined, userId: number | null | undefined): boolean {
  return Number(labId) > 0 && Number(userId) > 0 && moduleEditInLab(sqlite, Number(labId), Number(userId), "veritacomp");
}

/** Whether a person who isn't an editor sees this quiz's key now, and why not. */
export function quizKeyShownToPerson(sqlite: any, labId: number | null | undefined, quizId: number, staffEmployeeId: number | null | undefined): { shown: boolean; setting: QuizKeyVisibility; retakeRemains: boolean } {
  const setting = labQuizKeyVisibility(sqlite, labId);
  const sid = Number(staffEmployeeId);
  const hasPerson = Number.isInteger(sid) && sid > 0;
  const onRoster = hasPerson && Number(labId) > 0
    && !!sqlite.prepare("SELECT 1 FROM staff_employees WHERE id = ? AND tier2_lab_id = ? AND status = 'active'").get(sid, Number(labId));
  const assigned = hasPerson ? sqlite.prepare(
    `SELECT qa.attempt_no, qa.status, cqr.passed, cqr.voided_at
       FROM competency_quiz_assignments qa LEFT JOIN competency_quiz_results cqr ON cqr.id = qa.completed_result_id
      WHERE qa.quiz_id = ? AND qa.staff_employee_id = ? ORDER BY qa.attempt_no DESC, qa.id DESC LIMIT 1`
  ).get(quizId, sid) as any : null;
  const onRecord = hasPerson && !assigned ? sqlite.prepare(
    `SELECT qr.passed, qr.voided_at FROM competency_quiz_results qr LEFT JOIN competency_employees ce ON ce.id = qr.employee_id
      WHERE qr.quiz_id = ? AND (qr.staff_employee_id = ? OR ce.staff_employee_id = ?) ORDER BY qr.id DESC LIMIT 1`
  ).get(quizId, sid, sid) as any : null;
  const remains = retakeRemains(
    assigned ? { attemptNo: Number(assigned.attempt_no ?? 1), status: String(assigned.status), passed: assigned.passed == null ? null : Number(assigned.passed), voided: !!assigned.voided_at } : null,
    onRecord ? { passed: onRecord.passed, voided: !!onRecord.voided_at } : null,
    onRoster,
  );
  return { shown: keyShownToStaff(setting, remains), setting, retakeRemains: remains };
}

const parseList = (raw: unknown): any[] => {
  if (Array.isArray(raw)) return raw;
  try { const v = JSON.parse(String(raw ?? "[]")); return Array.isArray(v) ? v : []; } catch { return []; }
};

/** Quiz results rows (each with quiz_id, quiz_questions and answers, as the record's quiz-results read and the PDFs load them) as a
 *  reader gets them: unchanged for an editor; otherwise, where the lab's setting hides the key, quiz_questions without it and
 *  key_hidden / key_hidden_reason set. `staffEmployeeId` is the record's person. */
export function quizResultsForReader<T extends { quiz_id: number; quiz_questions?: unknown; answers?: unknown }>(
  sqlite: any, rows: T[], opts: { labId: number | null | undefined; userId: number | null | undefined; staffEmployeeId: number | null | undefined },
): Array<T & { key_hidden?: boolean; key_hidden_reason?: QuizKeyVisibility }> {
  if (seesFullQuizKey(sqlite, opts.labId, opts.userId)) return rows;
  const byQuiz = new Map<number, ReturnType<typeof quizKeyShownToPerson>>();
  return rows.map((r) => {
    const quizId = Number(r.quiz_id);
    if (!byQuiz.has(quizId)) byQuiz.set(quizId, quizKeyShownToPerson(sqlite, opts.labId, quizId, opts.staffEmployeeId));
    const k = byQuiz.get(quizId)!;
    if (k.shown) return r;
    const stripped = questionsWithoutKey(parseList(r.quiz_questions), parseList(r.answers));
    return { ...r, quiz_questions: JSON.stringify(stripped), key_hidden: true, key_hidden_reason: k.setting };
  });
}

/** The lab and person of a competency record, for quizResultsForReader. */
export function assessmentReader(sqlite: any, assessmentId: number | string): { labId: number | null; staffEmployeeId: number | null } {
  const row = sqlite.prepare(
    `SELECT p.lab_id, ce.staff_employee_id FROM competency_assessments a
       JOIN competency_programs p ON p.id = a.program_id
       LEFT JOIN competency_employees ce ON ce.id = a.employee_id WHERE a.id = ?`
  ).get(assessmentId) as any;
  return { labId: row?.lab_id ?? null, staffEmployeeId: row?.staff_employee_id ?? null };
}
