// server/studyExports.ts
//
// B14d (2026-12-01): a VeritaCheck study as an Excel report (server/studyWorkbook.ts) and as an editable Word copy of its
// report (server/studyDocx.ts, part 2). Read from the stored study in the
// request's own laboratory, never from a request body, with the results worked out by computeStudyResults (the function
// the results page and the PDF use). The access check is the study's own read (GET /api/labs/:labId/studies/:id): anyone
// who can open the study can export it, as anyone who can open it can print its PDF; that includes Veritas support,
// which may print a study's PDF and never signs anything here. Nothing is written: an export is not a report printing,
// so it sets none of the lab's reporting locks.

import type { Express } from "express";
import { db } from "./db";
import { studyRowToClient, resolveInstrumentDisplay } from "./studyPdf";
import { attachCriterionOverrideForPdf } from "./labAcceptanceCriteria";
import { attachDeviationsForPdf } from "./studyProtocolDeviations";
import { attachChangeHistoryForPdf } from "./studyChangeHistory";
import { attachLabRulesForPdf } from "./labAcceptanceRules";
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
  attachLabRulesForPdf(sqliteOf(), study, req.scope.labId, results); // B26: the Excel and Word reports carry the PDF's rule rows
  return { ok: true, row, study, results, lab, meta: studyExportMeta(row.id, lab, labTimeZoneOf(lab)) };
}

export function registerStudyExportRoutes(app: Express, deps: { authMiddleware: any; labScopeMiddleware: any; licenseCtxFromReq: (req: any, productName?: string) => any }) {
  const { authMiddleware, labScopeMiddleware, licenseCtxFromReq } = deps;

  app.get("/api/labs/:labId/studies/:id/export.xlsx", authMiddleware, labScopeMiddleware, async (req: any, res: any) => {
    const got = loadStudyForExport(req);
    if (!got.ok) return res.status(got.status).json(got.body);
    attachChangeHistoryForPdf(sqliteOf(), got.study, got.row?.lab_id ?? null); // B33: the PDF's change history, on its own sheet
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

  // B14d part 2: the report as an editable Word copy, built from the PDF's own HTML (server/studyDocx.ts).
  app.get("/api/labs/:labId/studies/:id/export.docx", authMiddleware, labScopeMiddleware, async (req: any, res: any) => {
    const got = loadStudyForExport(req);
    if (!got.ok) return res.status(got.status).json(got.body);
    try {
      const { preferredStandards } = prepareStudyAsPrinted(got.study, got.row, got.lab);
      const { buildStudyDocx } = await import("./studyDocx");
      const { buffer } = await buildStudyDocx(got.study, got.results, { cliaNumber: got.lab?.clia_number || undefined, preferredStandards, licenseCtx: licenseCtxFromReq(req), meta: got.meta });
      const filename = studyExportFilename(got.study, got.meta, "docx");
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
      res.setHeader("Cache-Control", "no-store");
      res.send(buffer);
    } catch (err: any) {
      console.error("[study-export] Word report failed:", err?.message || err);
      res.status(500).json({ error: "The Word report could not be built." });
    }
  });
}

/** What the PDF route attaches before printing (server/studyPdf.ts buildStudyPdf does the same), read from the study's own row. */
export function prepareStudyAsPrinted(study: any, row: any, lab: any): { preferredStandards: string[] | undefined } {
  const sqlite = sqliteOf();
  attachCriterionOverrideForPdf(sqlite, study, row?.lab_id ?? null);
  attachDeviationsForPdf(sqlite, study, row?.lab_id ?? null);
  attachChangeHistoryForPdf(sqlite, study, row?.lab_id ?? null); // part 3: the PDF's change history appendix
  if (study.instrumentMeta) {
    const resolved = resolveInstrumentDisplay(sqlite, study.instrumentMeta, row);
    if (resolved) study._instrumentDisplay = resolved;
  }
  const full = sqlite.prepare("SELECT accreditation_cap, accreditation_tjc, accreditation_cola, accreditation_aabb FROM labs WHERE id = ?").get(lab?.id) as any;
  const standards: string[] = [];
  if (full?.accreditation_cap) standards.push("CAP");
  if (full?.accreditation_tjc) standards.push("TJC");
  if (full?.accreditation_cola) standards.push("COLA");
  if (full?.accreditation_aabb) standards.push("AABB");
  return { preferredStandards: standards.length ? standards : undefined };
}
