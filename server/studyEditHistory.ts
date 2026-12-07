// server/studyEditHistory.ts
//
// B33 (2026-12-07): every save of a VeritaCheck study before it is signed records what changed. One save is one entry: one
// VeritaCheck audit_log row (entity_type 'study_edit', entity_id the study) whose after_json holds the moment, the study's lab
// and the list of changes, each { what, before, after } (worked out by server/studyEditChanges.ts: each field and each data point
// by row and column; a file import, or more than 100 changed values, as one change). A save that changes nothing writes nothing.
// Who is the signed-in person (a Veritas support row says so, server/audit.ts); nothing here is read from the request body.
//
// The study's change history (server/studyChangeHistory.ts) lists these with the rest, on the PDF (so the Word copy too), the
// Excel report and the study page. A signed study refuses edits as before (409; changes go through an amendment), so nothing is
// recorded after a signature. A study saved before this release carries studies.edits_listed_from (server/db.ts): its history
// says "Edits before <date> were not recorded one by one."

import { logAudit } from "./audit";
import { labLocalDate, labTimeZoneById } from "./dateLocal";
import { studyEditChanges } from "./studyEditChanges";
import type { FileImportClaim } from "@shared/studyFileImport";

export { studyEditChanges, EDIT_LIST_MAX, BLANK, type EditChange } from "./studyEditChanges";

type Sqlite = any;

/**
 * Records one save of a study before signing: the study's row as it was (`before`, read by the route before it wrote) against
 * the row now. Never throws; an audit failure never stops a save (server/audit.ts).
 */
export function recordStudyEdit(sqlite: Sqlite, req: any, before: any, studyId: number, o: { fileImports?: FileImportClaim[] } = {}) {
  if (!before || !Number.isInteger(studyId) || studyId <= 0) return;
  try {
    const after = sqlite.prepare("SELECT * FROM studies WHERE id = ?").get(studyId) as any;
    if (!after) return;
    const changes = studyEditChanges(before, after, o);
    if (!changes.length) return;
    logAudit({
      userId: req.userId, ownerUserId: req.ownerUserId ?? req.userId, module: "veritacheck", action: "update", entityType: "study_edit", entityId: studyId,
      entityLabel: `${after.test_name ?? "Study"} - ${after.study_type ?? ""} (${after.date ?? ""})`,
      after: { at: new Date().toISOString(), lab_id: after.lab_id ?? null, changes }, ipAddress: req.ip,
    });
  } catch (err: any) {
    console.warn("[study-edit-history] not recorded:", err?.message);
  }
}

/** "Edits before 2026-12-09 were not recorded one by one." for a study saved before this release, else null. */
export function editsNotListedSentence(sqlite: Sqlite, row: any, labId: number | null): string | null {
  const from = row?.edits_listed_from;
  if (!from) return null;
  const day = labLocalDate(String(from), false, labTimeZoneById(sqlite, labId));
  return day ? `Edits before ${day} were not recorded one by one.` : null;
}
