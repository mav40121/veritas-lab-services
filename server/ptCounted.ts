// server/ptCounted.ts
//
// Which VeritaPT results count (2026-12-23, Michael option 1 for Lifepoint's 2026 test; server/ptApiImport.ts). A result that came
// in a TEST import batch (pt_import_batches.is_test = 1) is real data a laboratory already handled on paper, loaded so the
// laboratory can see the workflow. It shows, with its label, in the event itself (results, evaluations, review, report, its
// investigation and their own prints) and on the events list that opens it. Everywhere else it is left out: it never sends a
// reminder or reads as overdue, and no count, rate, tally, trend, bias chart, coverage, enrollment list, recommendation,
// readiness, getting-started step, digest, period report, events workbook, reviews bundle PDF, legacy PT PDF or competency PT
// pick reads it. Readers by SQL take PT_COUNTED (it fits pt_events and pt_enrollments_v2, which both carry import_batch_id);
// readers of built events take ptCountedEventsOfLab (server/ptEvents.ts). Download all records keeps every row, each with its
// batch id. Undoing a batch deletes its rows, so an undone batch needs no test here.

/** SQL: true for a pt_events or pt_enrollments_v2 row that counts. Pass the table alias when the query has one ("e." for "pt_events e"). */
export const PT_COUNTED = (alias = ""): string =>
  `(${alias}import_batch_id IS NULL OR ${alias}import_batch_id NOT IN (SELECT id FROM pt_import_batches WHERE is_test = 1))`;
