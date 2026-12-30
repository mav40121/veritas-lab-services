// server/policyComplianceCounts.ts
//
// Two reads behind the VeritaDC compliance page (GET /api/labs/:labId/veritapolicy/compliance) and its xlsx export,
// moved out of routes.ts (2026-11-11) so both routes and the compliance digest (server/digestCounts.ts) run the same
// SQL. The routes' answers are unchanged.
//   - the headline: documents by status (approved, in review, draft, expired) and the total, archived ones left out;
//   - the overdue list: approved documents whose next review date has passed. The nightly job
//     (server/veritapolicyReminders.ts) moves an approved document more than 60 days past review to 'expired', so
//     "past review" on the page is this list plus the expired count.

import { priorHiddenMark, priorSystemNameHidden } from "./priorSystemName";

export function policyComplianceHeadline(sqlite: any, labId: number): any {
  return sqlite
    .prepare(
      `SELECT
          SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved_total,
          SUM(CASE WHEN status = 'in_review' THEN 1 ELSE 0 END) AS in_review_total,
          SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) AS draft_total,
          SUM(CASE WHEN status = 'expired' THEN 1 ELSE 0 END) AS expired_total,
          COUNT(id) AS doc_total
         FROM policy_documents
        WHERE lab_id = ? AND archived_at IS NULL`
    )
    .get(labId) as any;
}

/** Every approved document past its next review date (today = the lab's calendar day), oldest due first. */
export function policyOverdueDocuments(sqlite: any, labId: number, today: string): any[] {
  return sqlite
    .prepare(
      `SELECT d.id, d.title, d.next_review_date, d.manual_id,
              m.name AS manual_name,
              (SELECT c.source_system FROM policy_carried_records c WHERE c.document_id = d.id AND c.dates_month_only = 1 LIMIT 1) AS month_only_from
         FROM policy_documents d
         LEFT JOIN policy_manuals m ON m.id = d.manual_id
        WHERE d.lab_id = ? AND d.archived_at IS NULL
          AND d.status = 'approved'
          AND d.next_review_date IS NOT NULL
          AND date(d.next_review_date) < date(@today)
        ORDER BY d.next_review_date ASC`
    )
    .all(labId, { today }).map(withoutEmptyMonthOnly(priorSystemNameHidden(sqlite, labId))) as any[];
}

/** Every approved document whose next review date is today or within the next 30 days, soonest first (the page's Due soon list). */
export function policyDueSoonDocuments(sqlite: any, labId: number, today: string): any[] {
  return sqlite
    .prepare(
      `SELECT d.id, d.title, d.next_review_date, d.manual_id,
              m.name AS manual_name,
              (SELECT c.source_system FROM policy_carried_records c WHERE c.document_id = d.id AND c.dates_month_only = 1 LIMIT 1) AS month_only_from
         FROM policy_documents d
         LEFT JOIN policy_manuals m ON m.id = d.manual_id
        WHERE d.lab_id = ? AND d.archived_at IS NULL
          AND d.status = 'approved'
          AND d.next_review_date IS NOT NULL
          AND date(d.next_review_date) >= date(@today)
          AND date(d.next_review_date) <= date(@today, '+30 days')
        ORDER BY d.next_review_date ASC`
    )
    .all(labId, { today }).map(withoutEmptyMonthOnly(priorSystemNameHidden(sqlite, labId))) as any[];
}

// month_only_from is on a PolicyStat document's row only (its dates are month and year), so every other row keeps the keys it always had.
// In a lab whose organization hides the prior system's name, that row also carries prior_system_hidden (server/priorSystemName.ts).
const withoutEmptyMonthOnly = (hidePrior: boolean) => (row: any): any => {
  if (row.month_only_from == null) delete row.month_only_from;
  else Object.assign(row, priorHiddenMark(row.month_only_from, hidePrior));
  return row;
};
