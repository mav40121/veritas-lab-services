// server/qualityCoreSetStore.ts
//
// Putting VeritaQA's core quality set (shared/qualityCoreSet.ts; Michael 2026-12-22, Q117 = 1) into a laboratory. A
// laboratory gets the ten indicators in its own "Core quality indicators" department, each a pi_metrics row of that
// laboratory carrying its core_key, its definition text, its turnaround start and end, and the target only where the shared
// definition cites one. Never twice: an indicator already there (by core_key) is left as it is, whatever the laboratory has
// changed on it since. Entries, results and the laboratory's own indicators are never touched.
//
//   New laboratories (created on or after CORE_SET_NEW_LABS_FROM, not a demo fixture or a repository) get the set the first
//   time VeritaQA is opened in them (ensureCoreSetForNewLab, from the laboratory routes' gate), once: labs.qa_core_set_at
//   records it, so a laboratory that later deletes an indicator doesn't get it back.
//   Existing laboratories add it with one click (POST /api/labs/:labId/veritaqa/pi/core-set), which adds only what is
//   missing. Each add writes one audit_log row (module veritaqa, entity pi_core_set).
import { CORE_SET, CORE_SET_DEPARTMENT, coreDefinitionText } from "@shared/qualityCoreSet";
import { labDepartmentNamed } from "./veritaqaPi";
import { logAudit } from "./audit";

/** Laboratories created on or after this day start with the core set; older ones add it with the button. */
export const CORE_SET_NEW_LABS_FROM = "2026-12-23";

export interface CoreSetStatus { present: string[]; missing: string[]; total: number; addedAt: string | null }

export function coreSetStatus(sqlite: any, labId: number): CoreSetStatus {
  const have = new Set((sqlite.prepare("SELECT core_key FROM pi_metrics WHERE lab_id = ? AND core_key IS NOT NULL").all(labId) as { core_key: string }[]).map((r) => r.core_key));
  const lab = sqlite.prepare("SELECT qa_core_set_at FROM labs WHERE id = ?").get(labId) as any;
  return {
    present: CORE_SET.filter((c) => have.has(c.key)).map((c) => c.key),
    missing: CORE_SET.filter((c) => !have.has(c.key)).map((c) => c.key),
    total: CORE_SET.length, addedAt: lab?.qa_core_set_at ?? null,
  };
}

/** Adds the core indicators the laboratory doesn't have yet. Returns the keys added. One audit row when anything is added. */
export function addCoreSetToLab(sqlite: any, labId: number, ctx: { userId: number; reason: "button" | "new_lab" | "admin"; ip?: string | null }): { added: string[]; alreadyThere: string[] } {
  const lab = sqlite.prepare("SELECT id, owner_user_id FROM labs WHERE id = ?").get(labId) as any;
  if (!lab) throw new Error(`lab ${labId} not found`);
  const ownerId = Number(lab.owner_user_id);
  const now = new Date().toISOString();
  let added: string[] = [], alreadyThere: string[] = [];
  sqlite.transaction(() => {
    const status = coreSetStatus(sqlite, labId);
    alreadyThere = status.present;
    const missing = CORE_SET.filter((c) => status.missing.includes(c.key));
    if (missing.length) {
      const maxSort = (sqlite.prepare("SELECT COALESCE(MAX(sort_order), -1) AS n FROM pi_departments WHERE lab_id = ?").get(labId) as any).n;
      const departmentId = labDepartmentNamed(sqlite, labId, ownerId, CORE_SET_DEPARTMENT, Number(maxSort) + 1);
      const insert = sqlite.prepare(
        `INSERT INTO pi_metrics (department_id, account_id, lab_id, name, unit, direction, benchmark_green, benchmark_yellow, benchmark_red, sort_order, active, created_at,
           measurement_methodology, is_tat, tat_start_event, tat_end_event, tat_threshold_minutes, core_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, ?, ?, ?, NULL, ?)`
      );
      for (const c of missing) {
        insert.run(departmentId, ownerId, labId, c.name, c.unit, c.direction, c.green, c.yellow, CORE_SET.indexOf(c), now,
          coreDefinitionText(c), c.tat ? 1 : 0, c.tat?.start ?? null, c.tat?.end ?? null, c.key);
        added.push(c.key);
      }
    }
    sqlite.prepare("UPDATE labs SET qa_core_set_at = COALESCE(qa_core_set_at, ?) WHERE id = ?").run(now, labId);
  })();
  if (added.length) {
    logAudit({
      userId: ctx.userId, ownerUserId: ownerId, module: "veritaqa", action: "create", entityType: "pi_core_set", entityId: labId,
      entityLabel: `Core quality set: ${added.length} indicator${added.length === 1 ? "" : "s"} added (${ctx.reason})`, before: { present: alreadyThere }, after: { added }, ipAddress: ctx.ip ?? undefined,
    });
  }
  return { added, alreadyThere };
}

/** A laboratory created on or after CORE_SET_NEW_LABS_FROM gets the set once, the first time VeritaQA is opened in it. */
export function ensureCoreSetForNewLab(sqlite: any, labId: number, userId: number): boolean {
  const lab = sqlite.prepare("SELECT created_at, qa_core_set_at, COALESCE(is_demo, 0) AS is_demo, COALESCE(is_repository, 0) AS is_repository FROM labs WHERE id = ?").get(labId) as any;
  if (!lab || lab.qa_core_set_at || Number(lab.is_demo) === 1 || Number(lab.is_repository) === 1) return false;
  if (!lab.created_at || String(lab.created_at) < CORE_SET_NEW_LABS_FROM) return false;
  addCoreSetToLab(sqlite, labId, { userId, reason: "new_lab" });
  return true;
}
