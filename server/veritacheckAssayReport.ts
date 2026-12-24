// server/veritacheckAssayReport.ts
//
// B14f part 2: one VeritaCheck report for one assay. The person chooses an analyte and any of its studies across the laboratory's
// instruments; the PDF opens with a summary table (study type, test, instrument, date, result, signed or not) and then carries
// each chosen study's own report, built exactly as "Download all records" builds it (server/studyPdf.ts buildStudyPdf, the same
// steps as the results page's PDF). Before this, reports combined studies only by instrument (the verification package and the
// survey bundle).
//
// Reach is the study PDF's: the PDF prints a study the person opened through GET /api/labs/:labId/studies/:id, which is
// authMiddleware + labScopeMiddleware and the study's own lab. So every route here is lab-scoped the same way, every chosen study
// must be in this laboratory (one that isn't answers 404, as that GET does, and nothing is printed), and Veritas support reaches
// it exactly where it reaches the study (while the lab allows support). It writes nothing and adds no signature line: the summary
// says each study's own report carries its review block.
//
// Which studies belong to an analyte is Coverage's rule (server/veritacheckCoverage.ts): the director's alignment
// (coverage_analyte) or the study's name matching the analyte. A draft or archived study has no reportable result and isn't
// listed; a study that can't be evaluated is listed with its reason and can't be chosen.

import type { Express } from "express";
import { PDFDocument } from "pdf-lib";
import { db } from "./db";
import { getBrowser } from "./pdfReport";
import { stampPdfAuthor } from "./pdfMeta";
import { setPdfContent } from "./pdfContent";
import { labToday, labLocalDate, labTimeZoneById } from "./dateLocal";
import { isoDayUs } from "./verificationSignatures";
import { analyteMatch } from "./veritacheckCoverage";
import { buildStudyPdf, studyRowToClient } from "./studyPdf";
import { computeStudyResults, notEvaluableReason } from "../client/src/lib/studyResults";
import { CAL_VER_CORRELATION_NAME } from "@shared/studyTypeNames";

type Sqlite = any;
const sqliteOf = (): Sqlite => (db as any).$client;
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** The most studies one report takes: each is a full report of its own. */
export const ASSAY_REPORT_MAX = 50;
export const ASSAY_REPORT_CLIA_MISSING = "CLIA: Not on file. Enter it in account settings.";
/**
 * The summary's footer. The summary is the file's first pages, so its page number is the file's; the "of" is the whole file's
 * page count (summary plus every study's report), which the summary can't count on its own, so it is passed in. Each study's
 * report that follows keeps its own "Page X of Y", as VeritaCheck prints it. With no count (the first render, which only
 * measures the summary) it falls back to the summary's own total.
 */
export function assayFooterTemplate(filePages?: number): string {
  const of = Number.isInteger(filePages) && (filePages as number) > 0 ? String(filePages) : `<span class="totalPages"></span>`;
  return `<div style="width:100%;font-family:Calibri,Arial,sans-serif;font-size:7.5pt;color:#7A7974;padding:0 0.6in;display:flex;justify-content:space-between;"><span>VeritaAssure&reg; | VeritaCheck&reg; | Confidential, For Internal Lab Use Only</span><span>Page <span class="pageNumber"></span> of ${of}</span></div>`;
}
const TEAL = "#01696F";

/** The name each study type goes by in the summary (the form's names, without the document each cites). */
export const ASSAY_STUDY_TYPE_NAME: Record<string, string> = {
  cal_ver: "Calibration Verification / Linearity",
  cal_ver_correlation: CAL_VER_CORRELATION_NAME,
  method_comparison: "Correlation / Method Comparison",
  precision: "Precision Verification",
  lot_to_lot: "Reagent Lot Verification",
  pt_coag: "PT/INR Geometric Mean Calculator",
  qc_range: "QC Lot Verification",
  multi_analyte_coag: "Multi-Analyte Lot Comparison, Coag",
  ref_interval: "Reference Range Verification",
  sensitivity: "Sensitivity Verification",
  carryover: "Carryover Verification",
  accuracy_bias: "Accuracy / Bias",
  linearity: "Linearity",
  reportable_range: "Reportable Range / AMR Verification",
  manual_diff: "Manual Differential",
  heparin_range: "Heparin Therapeutic Range",
};

/** The analyte a study names: the director's alignment when there is one, else its test name. */
export const studyAnalyte = (row: { coverage_analyte?: string | null; test_name?: string | null }) => String(row.coverage_analyte || row.test_name || "").trim();
/** A study belongs to the analyte by Coverage's rule, or names it exactly. */
export function studyIsOfAnalyte(row: { coverage_analyte?: string | null; test_name?: string | null }, analyte: string): boolean {
  const a = analyte.trim();
  if (!a) return false;
  return (!!row.coverage_analyte && row.coverage_analyte === a) || studyAnalyte(row).toLowerCase() === a.toLowerCase() || analyteMatch(String(row.test_name || ""), a);
}
/** Listed and reportable: saved with a result, not archived. */
const reportable = (row: any) => row.status !== "draft" && !row.archived_at;

export interface AssayStudyLine {
  id: number; testName: string; studyType: string; typeName: string; instrument: string; analyzers: string[]; date: string;
  result: "PASS" | "FAIL" | null; notEvaluable: string | null; signed: boolean; signedDay: string | null;
}

/** The analyzers a study names, as it saved them: its list when it has more than one, else its instrument. */
function analyzersOf(row: any): string[] {
  try {
    const list = JSON.parse(row.instruments || "[]");
    if (Array.isArray(list) && list.length > 1) return list.map((x: any) => String(x).trim()).filter(Boolean);
  } catch { /* not a list */ }
  const one = String(row.instrument || "").trim();
  return one ? [one] : [];
}
const instrumentText = (row: any) => analyzersOf(row).join(", ");
/** How many different analyzers a set of studies names. */
const analyzerCount = (lists: string[][]) => new Set(lists.flat().map((a) => a.toLowerCase())).size;

/** One study's summary line, its result worked out as its own report works it out. */
export function assayStudyLine(sqlite: Sqlite, row: any): AssayStudyLine {
  let result: "PASS" | "FAIL" | null = null;
  let notEvaluable: string | null = null;
  try {
    const results: any = computeStudyResults(studyRowToClient(row));
    notEvaluable = notEvaluableReason(results);
    if (!notEvaluable) result = typeof results?.overallPass === "boolean" ? (results.overallPass ? "PASS" : "FAIL") : row.status === "pass" ? "PASS" : row.status === "fail" ? "FAIL" : null;
  } catch (e: any) {
    notEvaluable = "This study's saved data can't be read to work out its result.";
  }
  const signed = row.lifecycle_state === "finalized";
  const signedDay = signed && row.finalized_at ? isoDayUs(labLocalDate(row.finalized_at, false, labTimeZoneById(sqlite, row.lab_id))) : null;
  return {
    id: Number(row.id), testName: String(row.test_name || ""), studyType: String(row.study_type || ""),
    typeName: ASSAY_STUDY_TYPE_NAME[row.study_type] || "VeritaCheck study", instrument: instrumentText(row), analyzers: analyzersOf(row), date: String(row.date || ""),
    result, notEvaluable, signed, signedDay,
  };
}

const byDate = (a: { date: string; id: number }, b: { date: string; id: number }) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id);

/** The laboratory's analytes: one per name its reportable studies carry (case aside), with how many studies and analyzers. */
export function assayAnalytes(sqlite: Sqlite, labId: number): Array<{ analyte: string; studies: number; instruments: number }> {
  const rows = sqlite.prepare("SELECT id, test_name, coverage_analyte, instrument, instruments, status, archived_at FROM studies WHERE lab_id = ?").all(labId) as any[];
  const live = rows.filter(reportable);
  const names = new Map<string, string>();
  for (const r of live) { const a = studyAnalyte(r); if (a && !names.has(a.toLowerCase())) names.set(a.toLowerCase(), a); }
  return [...names.values()].sort((x, y) => x.localeCompare(y)).map((analyte) => {
    const mine = live.filter((r) => studyIsOfAnalyte(r, analyte));
    return { analyte, studies: mine.length, instruments: analyzerCount(mine.map(analyzersOf)) };
  });
}

/** An analyte's reportable studies in this laboratory, oldest first. */
export function assayStudies(sqlite: Sqlite, labId: number, analyte: string): AssayStudyLine[] {
  const rows = sqlite.prepare("SELECT * FROM studies WHERE lab_id = ?").all(labId) as any[];
  return rows.filter((r) => reportable(r) && studyIsOfAnalyte(r, analyte)).map((r) => assayStudyLine(sqlite, r)).sort(byDate);
}

export interface AssaySummaryContext { analyte: string; labName: string | null; cliaNumber: string | null; printedDay: string }

export function buildAssaySummaryHtml(lines: AssayStudyLine[], ctx: AssaySummaryContext): string {
  const clia = ctx.cliaNumber ? `CLIA: ${esc(ctx.cliaNumber)}` : ASSAY_REPORT_CLIA_MISSING;
  const instruments = analyzerCount(lines.map((l) => l.analyzers));
  const rows = lines.map((l, i) => `<tr${i % 2 ? ' class="alt"' : ""}>
      <td class="num">${i + 1}</td><td>${esc(l.typeName)}</td><td>${esc(l.testName)}</td><td>${esc(l.instrument)}</td><td>${esc(isoDayUs(l.date))}</td>
      <td class="${l.result === "PASS" ? "pass" : l.result === "FAIL" ? "fail" : ""}">${l.result ?? ""}</td><td>${l.signed ? `Signed${l.signedDay ? ` ${esc(l.signedDay)}` : ""}` : "Not signed"}</td>
    </tr>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Assay report</title><style>
    body { font-family: Calibri, Arial, sans-serif; color: #28251D; font-size: 10pt; margin: 0; }
    .band { background: ${TEAL}; color: #fff; padding: 10px 14px; border-radius: 4px; }
    .band .kicker { font-size: 8pt; letter-spacing: 0.06em; text-transform: uppercase; opacity: 0.85; }
    .band .lab { font-size: 13pt; font-weight: 700; margin-top: 2px; }
    .band .clia { font-size: 9pt; opacity: 0.95; }
    h1 { font-size: 16pt; margin: 14px 0 2px; color: #0A3A3D; }
    .meta { color: #4A4943; font-size: 9pt; margin-bottom: 12px; }
    h2 { font-size: 10pt; text-transform: uppercase; letter-spacing: 0.04em; color: ${TEAL}; margin: 14px 0 6px; break-after: avoid; page-break-after: avoid; }
    table { border-collapse: collapse; width: 100%; }
    th { background: ${TEAL}; color: #fff; text-align: left; font-weight: 700; padding: 4px 6px; font-size: 8.5pt; }
    td { padding: 4px 6px; border-bottom: 1px solid #D0D0D0; font-size: 8.5pt; vertical-align: top; }
    td.num, th.num { text-align: right; }
    tr.alt td { background: #EBF3F8; }
    thead { display: table-header-group; }
    tr { page-break-inside: avoid; }
    .pass { color: #437A22; font-weight: 700; }
    .fail { color: #A12C7B; font-weight: 700; }
    .note { font-size: 8.5pt; color: #4A4943; margin-top: 12px; line-height: 1.45; }
  </style></head><body>
    <div class="band"><div class="kicker">VeritaCheck&reg; assay report</div><div class="lab">${esc(ctx.labName || "Laboratory")}</div><div class="clia">${clia}</div></div>
    <h1>Assay report: ${esc(ctx.analyte)}</h1>
    <div class="meta">Printed ${esc(isoDayUs(ctx.printedDay))} &nbsp;|&nbsp; ${lines.length} ${lines.length === 1 ? "study" : "studies"} &nbsp;|&nbsp; ${instruments} ${instruments === 1 ? "instrument" : "instruments"}</div>
    <h2>Studies in this report</h2>
    <table><thead><tr><th class="num" style="width:4%">#</th><th>Study type</th><th>Test</th><th>Instrument</th><th style="width:11%">Date</th><th style="width:8%">Result</th><th style="width:15%">Signed</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="note">Each study's own report follows, in the order above, as VeritaCheck&reg; prints it. A report's result and its laboratory director or designee review are its own; this summary repeats them and adds no signature. "Not signed" means the study has not been signed in VeritaCheck&reg;.</div>
  </body></html>`;
}

async function renderSummary(html: string, filePages?: number): Promise<Uint8Array> {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await setPdfContent(page, html);
    return await page.pdf({
      format: "Letter", printBackground: true, displayHeaderFooter: true, headerTemplate: "<span></span>", footerTemplate: assayFooterTemplate(filePages),
      margin: { top: "0.55in", right: "0.6in", bottom: "0.7in", left: "0.6in" },
    });
  } finally {
    await page.close();
  }
}

/** The summary, then each study's own report, in one file. */
export async function buildAssayReportPdf(sqlite: Sqlite, labId: number, analyte: string, rows: any[]): Promise<{ buffer: Buffer; filename: string; lines: AssayStudyLine[]; studyPages: number[] }> {
  const lab = sqlite.prepare("SELECT * FROM labs WHERE id = ?").get(labId) as any;
  const owner = lab?.owner_user_id ? sqlite.prepare("SELECT id, email, name, plan FROM users WHERE id = ?").get(lab.owner_user_id) : null;
  const ordered = rows.map((r) => ({ row: r, line: assayStudyLine(sqlite, r) })).sort((a, b) => byDate(a.line, b.line));
  const day = labToday();
  // The study reports first, so the summary's footer can count the whole file.
  const studyDocs: PDFDocument[] = [];
  const studyPages: number[] = [];
  for (const { row } of ordered) {
    const { buffer } = await buildStudyPdf(sqlite, row, lab, owner);
    const doc = await PDFDocument.load(buffer);
    studyDocs.push(doc);
    studyPages.push(doc.getPageCount());
  }
  const studyTotal = studyPages.reduce((a, b) => a + b, 0);
  const html = buildAssaySummaryHtml(ordered.map((o) => o.line), { analyte, labName: lab?.lab_name || null, cliaNumber: lab?.clia_number || null, printedDay: day });
  // Measure the summary, then print it with the file's page count; print again in the unlikely case the count's own width moved a page.
  let summaryCount = (await PDFDocument.load(await renderSummary(html))).getPageCount();
  let summary = await PDFDocument.load(await renderSummary(html, summaryCount + studyTotal));
  if (summary.getPageCount() !== summaryCount) {
    summaryCount = summary.getPageCount();
    summary = await PDFDocument.load(await renderSummary(html, summaryCount + studyTotal));
  }
  const out = await PDFDocument.create();
  for (const p of await out.copyPages(summary, summary.getPageIndices())) out.addPage(p);
  for (const doc of studyDocs) for (const p of await out.copyPages(doc, doc.getPageIndices())) out.addPage(p);
  out.setTitle(`Assay report: ${analyte}`);
  const buffer = await stampPdfAuthor(await out.save());
  const safe = analyte.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "Assay";
  return { buffer, filename: `VeritaCheck_Assay_Report_${safe}_${day}.pdf`, lines: ordered.map((o) => o.line), studyPages };
}

/** The chosen ids, or the reason they can't be printed. */
export function checkAssayChoice(sqlite: Sqlite, labId: number, analyte: string, rawIds: unknown): { status: number; body: any } | { rows: any[] } {
  if (!analyte.trim()) return { status: 400, body: { error: "Choose an analyte.", code: "ANALYTE_REQUIRED" } };
  const ids = [...new Set(String(rawIds ?? "").split(",").map((s) => s.trim()).filter(Boolean).map(Number))];
  if (ids.some((n) => !Number.isInteger(n) || n <= 0)) return { status: 400, body: { error: "Study ids must be whole numbers.", code: "BAD_STUDY_ID" } };
  if (!ids.length) return { status: 400, body: { error: "Choose at least one study.", code: "NO_STUDIES" } };
  if (ids.length > ASSAY_REPORT_MAX) return { status: 400, body: { error: `Choose ${ASSAY_REPORT_MAX} or fewer studies for one report.`, code: "TOO_MANY_STUDIES" } };
  const rows = ids.map((id) => sqlite.prepare("SELECT * FROM studies WHERE id = ? AND lab_id = ?").get(id, labId)).filter(Boolean) as any[];
  // A study of another laboratory, or none at all: the same answer GET /api/labs/:labId/studies/:id gives, and nothing printed.
  const missing = ids.filter((id) => !rows.some((r) => Number(r.id) === id));
  if (missing.length) return { status: 404, body: { error: "Study not found in this laboratory.", code: "STUDY_NOT_FOUND", studyIds: missing } };
  const notReportable = rows.filter((r) => !reportable(r)).map((r) => Number(r.id));
  if (notReportable.length) return { status: 409, body: { error: "A draft or archived study has no result to report.", code: "NOT_REPORTABLE", studyIds: notReportable } };
  const other = rows.filter((r) => !studyIsOfAnalyte(r, analyte)).map((r) => Number(r.id));
  if (other.length) return { status: 400, body: { error: `A chosen study isn't a study of ${analyte}.`, code: "NOT_THIS_ANALYTE", studyIds: other } };
  const cannot = rows.map((r) => assayStudyLine(sqlite, r)).filter((l) => l.notEvaluable);
  if (cannot.length) return { status: 409, body: { error: cannot[0].notEvaluable, code: "NOT_EVALUABLE", studyIds: cannot.map((l) => l.id) } };
  return { rows };
}

export function registerAssayReportRoutes(app: Express, authMiddleware: any) {
  const labScopeMiddleware = (app as any).locals?.labScopeMiddleware;
  if (!labScopeMiddleware) throw new Error("registerAssayReportRoutes: labScopeMiddleware not registered");

  app.get("/api/labs/:labId/veritacheck/assay-report/analytes", authMiddleware, labScopeMiddleware, (req: any, res: any) => {
    res.json({ analytes: assayAnalytes(sqliteOf(), Number(req.scope.labId)), max: ASSAY_REPORT_MAX });
  });

  app.get("/api/labs/:labId/veritacheck/assay-report/studies", authMiddleware, labScopeMiddleware, (req: any, res: any) => {
    const analyte = typeof req.query.analyte === "string" ? req.query.analyte.trim() : "";
    if (!analyte) return res.status(400).json({ error: "Choose an analyte.", code: "ANALYTE_REQUIRED" });
    res.json({ analyte, studies: assayStudies(sqliteOf(), Number(req.scope.labId), analyte), max: ASSAY_REPORT_MAX });
  });

  app.get("/api/labs/:labId/veritacheck/assay-report/pdf", authMiddleware, labScopeMiddleware, async (req: any, res: any) => {
    const sqlite = sqliteOf();
    const labId = Number(req.scope.labId);
    const analyte = typeof req.query.analyte === "string" ? req.query.analyte.trim().slice(0, 120) : "";
    const choice = checkAssayChoice(sqlite, labId, analyte, req.query.studyIds);
    if ("status" in choice) return res.status(choice.status).json(choice.body);
    try {
      const { buffer, filename } = await buildAssayReportPdf(sqlite, labId, analyte, choice.rows);
      res.set({ "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" });
      res.send(buffer);
    } catch (err: any) {
      console.error(`[assay report pdf] ${err?.message || err}`);
      res.status(500).json({ error: "The assay report couldn't be built." });
    }
  });
}
