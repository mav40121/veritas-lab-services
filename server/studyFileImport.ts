// server/studyFileImport.ts
//
// VeritaCheck file import, the server's part (B14c, 2026-12-01; shared/studyFileImport.ts, client/src/lib/studyImport.ts).
// The import runs on the entry form and fills it; the file never reaches the server. Two things are kept here:
//   - each laboratory's last column mapping for an import kind (GET and PUT /api/labs/:labId/veritacheck/import-mappings),
//     so the next file of that kind maps itself. Reading needs only membership; saving needs VeritaCheck edit, and Veritas
//     support can't (server/vlsSupport.ts), since it is part of importing.
//   - with a study save that carries `fileImports`, one record per file on studies.file_imports (file name, kind, rows read,
//     imported and left out, and who imported it and when, from this session, never from the body) and one audit_log row
//     each. The record prints on the study PDF (pdfReport.ts, fileImportLines). A save with none leaves the records alone.

import type { Express } from "express";
import { db } from "./db";
import { logAudit } from "./audit";
import { labTimeZoneById, labToday } from "./dateLocal";
import {
  cleanFileImportClaims, cleanImportMapping, isStudyImportKind, readFileImports, STUDY_IMPORT_KIND_LABEL,
  type FileImportClaim, type FileImportRecord,
} from "../shared/studyFileImport";

type Sqlite = any;
const sqlite = (): Sqlite => (db as any).$client;

function userName(userId: number): string {
  const u = sqlite().prepare("SELECT name, email FROM users WHERE id = ?").get(userId) as any;
  return (u?.name && String(u.name).trim()) || u?.email || `user ${userId}`;
}

/** The file imports a study save carries, checked; `error` means refuse the save (400). */
export function fileImportClaimsOf(body: any): { claims: FileImportClaim[]; error?: string } {
  return cleanFileImportClaims(body?.fileImports);
}

/** Adds a save's file imports to the study's records and writes an audit row for each. */
export function recordStudyFileImports(req: any, studyId: number, labId: number, claims: FileImportClaim[]): FileImportRecord[] {
  if (!claims.length) return [];
  const row = sqlite().prepare("SELECT file_imports, test_name, study_type FROM studies WHERE id = ? AND lab_id = ?").get(studyId, labId) as any;
  if (!row) return [];
  const name = userName(req.userId);
  const at = new Date().toISOString();
  const on = labToday(labTimeZoneById(sqlite(), labId));
  const added: FileImportRecord[] = claims.map((c) => ({ ...c, importedByUserId: req.userId, importedByName: name, importedAt: at, importedOn: on }));
  const all = [...readFileImports(row.file_imports), ...added];
  sqlite().prepare("UPDATE studies SET file_imports = ? WHERE id = ?").run(JSON.stringify(all), studyId);
  for (const r of added) {
    logAudit({
      userId: req.userId, ownerUserId: req.ownerUserId ?? req.scope?.lab?.owner_user_id ?? req.userId, module: "veritacheck", action: "create",
      entityType: "study_file_import", entityId: studyId,
      entityLabel: `${r.fileName} imported into ${row.test_name} (${STUDY_IMPORT_KIND_LABEL[r.importKind]}, ${r.rowsImported} of ${r.rowsRead} rows)`,
      before: null, after: { ...r, lab_id: labId, study_id: studyId }, ipAddress: req.ip,
    });
  }
  return added;
}

export function registerStudyImportRoutes(app: Express, deps: { authMiddleware: any; labScopeMiddleware: any; requireWriteAccess: any; requireModuleEdit: (mod: string) => any }) {
  const { authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit } = deps;
  // Paths written out literally (not from a constant) so scripts/audit-labscoped-write-routes.mjs can match the client's PUT.
  app.get("/api/labs/:labId/veritacheck/import-mappings", authMiddleware, labScopeMiddleware, (req: any, res) => {
    const rows = sqlite().prepare(
      "SELECT import_kind, mapping_json, updated_at, updated_by_name FROM veritacheck_import_mappings WHERE lab_id = ? ORDER BY import_kind"
    ).all(req.scope.labId) as any[];
    const mappings: Record<string, { mapping: Record<string, string>; updated_at: string; updated_by_name: string | null }> = {};
    for (const r of rows) {
      if (!isStudyImportKind(r.import_kind)) continue;
      let mapping: Record<string, string> = {};
      try { mapping = cleanImportMapping(JSON.parse(r.mapping_json)).mapping ?? {}; } catch { mapping = {}; }
      mappings[r.import_kind] = { mapping, updated_at: r.updated_at, updated_by_name: r.updated_by_name ?? null };
    }
    res.json({ mappings });
  });

  app.put("/api/labs/:labId/veritacheck/import-mappings/:kind", authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit("veritacheck"), (req: any, res) => {
    if (req.scope?.viaVlsSupport) return res.status(403).json({ error: "Veritas support can't import a laboratory's results.", code: "VLS_SUPPORT_CANNOT_SIGN" });
    const kind = String(req.params.kind);
    if (!isStudyImportKind(kind)) return res.status(400).json({ error: "VeritaCheck has no import of that kind.", code: "BAD_IMPORT_KIND" });
    const { mapping, error } = cleanImportMapping(req.body?.mapping);
    if (!mapping) return res.status(400).json({ error, code: "BAD_MAPPING" });
    const labId = req.scope.labId;
    const before = sqlite().prepare("SELECT mapping_json FROM veritacheck_import_mappings WHERE lab_id = ? AND import_kind = ?").get(labId, kind) as any;
    const name = userName(req.userId);
    const now = new Date().toISOString();
    sqlite().prepare(`
      INSERT INTO veritacheck_import_mappings (lab_id, import_kind, mapping_json, updated_by_user_id, updated_by_name, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(lab_id, import_kind) DO UPDATE SET mapping_json = excluded.mapping_json, updated_by_user_id = excluded.updated_by_user_id,
        updated_by_name = excluded.updated_by_name, updated_at = excluded.updated_at
    `).run(labId, kind, JSON.stringify(mapping), req.userId, name, now, now);
    logAudit({
      userId: req.userId, ownerUserId: req.ownerUserId ?? req.scope?.lab?.owner_user_id ?? req.userId, module: "veritacheck", action: before ? "update" : "create",
      entityType: "study_import_mapping", entityId: kind, entityLabel: `Import columns for ${STUDY_IMPORT_KIND_LABEL[kind]}`,
      before: before ? { mapping: JSON.parse(before.mapping_json) } : null, after: { mapping, lab_id: labId }, ipAddress: req.ip,
    });
    res.json({ kind, mapping, updated_at: now, updated_by_name: name });
  });
}
