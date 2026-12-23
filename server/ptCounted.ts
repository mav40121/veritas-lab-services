// server/ptCounted.ts
//
// Which VeritaPT results count (2026-12-23, Michael option 1 for Lifepoint's 2026 test; server/ptApiImport.ts). A result that came
// in a TEST import batch (pt_import_batches.is_test = 1) is real data a laboratory already handled on paper, loaded so the
// laboratory can see the workflow: it shows on every screen with its label, and it never sends a reminder, never reads as overdue
// and never counts in a pass rate, a trend flag, readiness, the digest or a compliance score. Every reader that counts or notifies
// takes this condition; a reader that only shows the results doesn't. Undoing a batch deletes its rows, so an undone batch needs
// no test here.

/** SQL: true for a pt_events row that counts. Pass the table alias when the query has one ("e." for "pt_events e"). */
export const PT_COUNTED = (alias = ""): string =>
  `(${alias}import_batch_id IS NULL OR ${alias}import_batch_id NOT IN (SELECT id FROM pt_import_batches WHERE is_test = 1))`;
