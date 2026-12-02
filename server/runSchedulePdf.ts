// server/runSchedulePdf.ts
//
// B14f part 1: the printed VeritaCheck run schedule. GET /api/labs/:labId/veritacheck/run-schedule/pdf builds the schedule from
// the query's inputs through client/src/lib/runSchedule.ts, the same function the study form's panel uses, so the printout and
// the screen can't disagree; it never takes rows from the request. Any member of the lab can print one (it is a plan and writes
// nothing). The page carries the lab's name and CLIA from the live labs row, the inputs beside what the product recommends and
// what Run Study needs, the warnings, the day-by-day table (day, run, sample or level, how many), the notes and where each count
// comes from in the product's own words. No signature line. Footer on every page, author "Perplexity Computer".

import type { Express } from "express";
import { db } from "./db";
import { getBrowser } from "./pdfReport";
import { stampPdfAuthor } from "./pdfMeta";
import { setPdfContent } from "./pdfContent";
import { labToday } from "./dateLocal";
import { isoDayUs } from "./verificationSignatures";
import { buildRunSchedule, isScheduleKey, type RunSchedule } from "../client/src/lib/runSchedule";

const sqliteOf = (): any => (db as any).$client;
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export const RUN_SCHEDULE_CLIA_MISSING = "CLIA: Not on file. Enter it in account settings.";
export const RUN_SCHEDULE_FOOTER_TEXT = "VeritaAssure® | VeritaCheck® | Confidential, For Internal Lab Use Only";
const FOOTER_TEMPLATE = `<div style="width:100%;font-family:Calibri,Arial,sans-serif;font-size:7.5pt;color:#7A7974;padding:0 0.6in;display:flex;justify-content:space-between;"><span>VeritaAssure&reg; | VeritaCheck&reg; | Confidential, For Internal Lab Use Only</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`;
const TEAL = "#01696F";
const WARN_STYLE: Record<string, string> = {
  run_study: "border:1px solid #E7B4B4;background:#FBEDED;color:#8A1F1F",
  recommended: "border:1px solid #E9CF8F;background:#FCF5E3;color:#6B4A07",
  note: "border:1px solid #D0D0D0;background:#F5F5F3;color:#4A4943",
};

export interface RunSchedulePdfContext { labName: string | null; cliaNumber: string | null; testName: string | null; printedDay: string }

export function buildRunScheduleHtml(s: RunSchedule, ctx: RunSchedulePdfContext): string {
  const clia = ctx.cliaNumber ? `CLIA: ${esc(ctx.cliaNumber)}` : RUN_SCHEDULE_CLIA_MISSING;
  // Recommended is blank where the product names no number (the schedule starts at 1 there).
  const fieldRows = s.fields.map((f) => `<tr><td>${esc(f.label)}${f.computed ? ' <span class="muted">(worked out)</span>' : ""}</td><td class="num"><strong>${f.value}</strong></td><td class="num">${f.recommended ?? ""}</td><td class="num">${f.runStudy != null && f.runStudy > f.min ? f.runStudy : ""}</td></tr>`).join("");
  const warnings = s.warnings.map((w) => `<div class="warn" style="${WARN_STYLE[w.severity]}">${esc(w.text)}</div>`).join("");
  const itemHead = s.design === "spread_samples" ? "Samples" : "Level";
  const countHead = s.design === "spread_samples" ? "How many" : "Replicates";
  const rows = s.rows.map((r) => `<tr${r.day % 2 === 0 ? ' class="alt"' : ""}><td class="num">${r.day}</td><td class="num">${r.run}</td><td>${esc(r.item)}</td><td class="num">${r.count}</td></tr>`).join("");
  const sources = s.sources.map((x) => `<li>${esc(x.where)}: "${esc(x.text)}"</li>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Run schedule</title><style>
    body { font-family: Calibri, Arial, sans-serif; color: #28251D; font-size: 10pt; margin: 0; }
    .band { background: ${TEAL}; color: #fff; padding: 10px 14px; border-radius: 4px; }
    .band .kicker { font-size: 8pt; letter-spacing: 0.06em; text-transform: uppercase; opacity: 0.85; }
    .band .lab { font-size: 13pt; font-weight: 700; margin-top: 2px; }
    .band .clia { font-size: 9pt; opacity: 0.95; }
    h1 { font-size: 15pt; margin: 14px 0 2px; color: #0A3A3D; }
    .meta { color: #4A4943; font-size: 9pt; margin-bottom: 10px; }
    h2 { font-size: 10pt; text-transform: uppercase; letter-spacing: 0.04em; color: ${TEAL}; margin: 14px 0 6px; break-after: avoid; page-break-after: avoid; }
    table { border-collapse: collapse; width: 100%; }
    th { background: ${TEAL}; color: #fff; text-align: left; font-weight: 700; padding: 4px 8px; font-size: 9pt; }
    td { padding: 3px 8px; border-bottom: 1px solid #D0D0D0; font-size: 9pt; }
    td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
    tr.alt td { background: #EBF3F8; }
    thead { display: table-header-group; }
    tr { page-break-inside: avoid; }
    .design { width: auto; min-width: 60%; }
    .summary { font-weight: 700; margin: 10px 0 6px; }
    .warn { border-radius: 3px; padding: 5px 8px; margin: 4px 0; font-size: 9pt; }
    .notes { font-size: 8.5pt; color: #4A4943; }
    .muted { color: #7A7974; font-size: 8pt; }
    .blank-note { font-size: 8pt; color: #7A7974; margin-top: 3px; }
    .notes li { margin: 2px 0; }
  </style></head><body>
    <div class="band"><div class="kicker">VeritaCheck&reg; run schedule</div><div class="lab">${esc(ctx.labName || "Laboratory")}</div><div class="clia">${clia}</div></div>
    <h1>${esc(s.title)}</h1>
    <div class="meta">${ctx.testName ? `Test: ${esc(ctx.testName)} &nbsp;|&nbsp; ` : ""}Printed ${esc(isoDayUs(ctx.printedDay))}</div>
    <h2>Design</h2>
    <table class="design"><thead><tr><th></th><th class="num">This schedule</th><th class="num">Recommended</th><th class="num">Run Study needs</th></tr></thead><tbody>${fieldRows}</tbody></table>
    ${s.fields.some((f) => f.recommended == null) ? `<div class="blank-note">A blank Recommended means the product names no number for that line; the laboratory sets it.</div>` : ""}
    <div class="summary">${esc(s.summary)}</div>
    ${warnings}
    <h2>Day by day</h2>
    ${s.tooLarge ? `<p>This design is too large to list. Use fewer days, runs or counts.</p>` : `<table><thead><tr><th class="num" style="width:12%">Day</th><th class="num" style="width:12%">Run</th><th>${itemHead}</th><th class="num" style="width:18%">${countHead}</th></tr></thead><tbody>${rows}</tbody></table>`}
    <h2>Notes</h2>
    <ul class="notes">${s.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>
    ${sources ? `<h2>Where the counts come from</h2><ul class="notes">${sources}<li>Run Study's minimums are the VeritaCheck&reg; study form's own.</li></ul>` : `<h2>Where the counts come from</h2><ul class="notes"><li>Run Study's minimums are the VeritaCheck&reg; study form's own.</li></ul>`}
  </body></html>`;
}

export async function renderRunSchedulePdf(s: RunSchedule, ctx: RunSchedulePdfContext): Promise<Buffer> {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await setPdfContent(page, buildRunScheduleHtml(s, ctx));
    const pdf = await page.pdf({
      format: "Letter", printBackground: true, displayHeaderFooter: true, headerTemplate: "<span></span>", footerTemplate: FOOTER_TEMPLATE,
      margin: { top: "0.55in", right: "0.6in", bottom: "0.7in", left: "0.6in" },
    });
    return await stampPdfAuthor(pdf);
  } finally {
    await page.close();
  }
}

const fileSafe = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
export const runSchedulePdfFilename = (s: RunSchedule, testName: string | null, day: string) =>
  `VeritaCheck_Run_Schedule_${fileSafe(s.title)}${testName ? `_${fileSafe(testName)}` : ""}_${day}.pdf`;

export function registerRunScheduleRoutes(app: Express, authMiddleware: any) {
  const labScopeMiddleware = (app as any).locals?.labScopeMiddleware;
  if (!labScopeMiddleware) throw new Error("registerRunScheduleRoutes: labScopeMiddleware not registered");

  // Any member of the lab prints a schedule: it is a plan built only from the product's counts and the inputs, and it writes nothing.
  app.get("/api/labs/:labId/veritacheck/run-schedule/pdf", authMiddleware, labScopeMiddleware, async (req: any, res: any) => {
    const key = req.query.schedule;
    if (!isScheduleKey(key)) return res.status(400).json({ error: "Choose a study type that has a run schedule.", code: "NO_SCHEDULE" });
    const schedule = buildRunSchedule(key, { days: req.query.days, runsPerDay: req.query.runsPerDay, levels: req.query.levels, perRun: req.query.perRun, total: req.query.total });
    if (schedule.tooLarge) return res.status(400).json({ error: "This schedule is too large to print. Use fewer days, runs or counts.", code: "TOO_LARGE" });
    const lab = sqliteOf().prepare("SELECT lab_name, clia_number FROM labs WHERE id = ?").get(req.scope.labId) as any;
    const testName = typeof req.query.testName === "string" && req.query.testName.trim() ? req.query.testName.trim().slice(0, 120) : null;
    const day = labToday();
    try {
      const pdf = await renderRunSchedulePdf(schedule, { labName: lab?.lab_name || null, cliaNumber: lab?.clia_number || null, testName, printedDay: day });
      res.set({ "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${runSchedulePdfFilename(schedule, testName, day)}"`, "Cache-Control": "no-store" });
      res.send(pdf);
    } catch (err: any) {
      console.error(`[run-schedule pdf] ${err?.message || err}`);
      res.status(500).json({ error: "The schedule couldn't be printed." });
    }
  });
}
