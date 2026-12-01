// server/studyExports.ts
//
// B14d (2026-12-01): a VeritaCheck study as an Excel report (server/studyWorkbook.ts). Read from the stored study in the
// request's own laboratory, never from a request body, with the results worked out by computeStudyResults (the function
// the results page and the PDF use). The access check is the study's own read (GET /api/labs/:labId/studies/:id): anyone
// who can open the study can export it, as anyone who can open it can print its PDF; that includes Veritas support,
// which may print a study's PDF and never signs anything here. Nothing is written: an export is not a report printing,
// so it sets none of the lab's reporting locks.

import type { Express } from "express";
import { db } from "./db";
import { studyRowToClient } from "./studyPdf";
import { computeStudyResults, notEvaluableReason } from "../client/src/lib/studyResults";
import { buildStudyWorkbook, studyExportFilename, studyExportMeta } from "./studyWorkbook";
import { labTimeZoneOf } from "./dateLocal";

const sqliteOf = () => (db as any).$client;

/** The study in the request's laboratory with its results and export stamp, or the response to send instead. */
export function loadStudyForExport(req: any): { ok: true; row: any; study: any; results: any; lab: any; meta: ReturnType<typeof studyExportMeta> } | { ok: false; status: number; body: any } {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return { ok: false, status: 404, body: { error: "Study not found" } };
  const row = sqliteOf().prepare("SELECT * FROM studies WHERE id = ? AND lab_id = ?").get(id, req.scope.labId) as any;
  if (!row) return { ok: false, status: 404, body: { error: "Study not found" } };
  const study = studyRowToClient(row);
  let results: any;
  try { results = computeStudyResults(study); }
  catch (err: any) { return { ok: false, status: 400, body: { error: "This study's data can't be worked out, so it can't be exported.", detail: String(err?.message || err) } }; }
  const notEvaluable = notEvaluableReason(results);
  if (notEvaluable) return { ok: false, status: 400, body: { error: notEvaluable } };
  const lab = sqliteOf().prepare("SELECT id, lab_name, clia_number, time_zone, is_demo FROM labs WHERE id = ?").get(req.scope.labId) as any;
  if (lab?.lab_name) study._labName = lab.lab_name;
  return { ok: true, row, study, results, lab, meta: studyExportMeta(row.id, lab, labTimeZoneOf(lab)) };
}

export function registerStudyExportRoutes(app: Express, deps: { authMiddleware: any; labScopeMiddleware: any; licenseCtxFromReq: (req: any, productName?: string) => any }) {
  const { authMiddleware, labScopeMiddleware, licenseCtxFromReq } = deps;

  app.get("/api/labs/:labId/studies/:id/export.xlsx", authMiddleware, labScopeMiddleware, async (req: any, res: any) => {
    const got = loadStudyForExport(req);
    if (!got.ok) return res.status(got.status).json(got.body);
    try {
      const { buffer } = await buildStudyWorkbook(got.study, got.results, got.meta, licenseCtxFromReq(req, "VeritaCheck®"));
      const filename = studyExportFilename(got.study, got.meta, "xlsx");
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
      res.setHeader("Cache-Control", "no-store");
      res.send(buffer);
    } catch (err: any) {
      console.error("[study-export] Excel report failed:", err?.message || err);
      res.status(500).json({ error: "The Excel report could not be built." });
    }
  });
}
