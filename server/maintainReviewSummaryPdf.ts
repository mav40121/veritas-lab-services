// server/maintainReviewSummaryPdf.ts
//
// The monthly maintenance review summary as a PDF (B29, 2026-12-07), attached to the email that goes to the people who can sign it
// (server/maintainReviewDue.ts). The summary itself is server/maintainReviewSummary.ts, the same one the review page shows. Laid out as
// the other VeritaMaintain printouts (server/maintainEventPdf.ts): the lab's name and CLIA on the header, the module's footer on every
// page, author metadata. Like the compliance digest's PDF, it goes by email to the lab's own people and carries no license band.
// It is a copy for review, not a signature: the medical director or designee signs each record in VeritaMaintain. Every name is escaped.
import { setPdfContent } from "./pdfContent";
import { stampPdfAuthor } from "./pdfMeta";
import { getBrowser } from "./pdfReport";
import type { ReviewSummary, SummaryItem, SummaryLine } from "./maintainReviewSummary";

const TEAL = "#01696F";
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export const REVIEW_SUMMARY_FOOTER = `
<div style="width:100%;padding:0 15mm;box-sizing:border-box;font-family:Helvetica,Arial,sans-serif">
  <div style="border-top:1px solid #d2d7dc;padding-top:3px">
    <div style="display:flex;justify-content:space-between;font-size:7px;color:#646e78">
      <span>VeritaAssure&reg; | VeritaMaintain&trade; | Confidential - For Internal Lab Use Only</span>
      <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
    </div>
  </div>
</div>`;

export const reviewSummaryFilename = (month: string) => `VeritaMaintain_Review_Summary_${month}.pdf`;

const lines = (rows: SummaryLine[]) => `<table class="facts">${rows.map((l) => `<tr><th>${esc(l.label)}</th><td${l.open ? ' class="open"' : ""}>${esc(l.value)}</td></tr>`).join("")}</table>`;

const itemHtml = (i: SummaryItem) => `<div class="item">
    <div class="name">${esc(i.name)}<span class="kind">${esc([i.kind, i.location, i.retired ? "retired" : ""].filter(Boolean).join(", "))}</span></div>
    ${lines(i.lines)}
  </div>`;

export function buildReviewSummaryHTML(s: ReviewSummary): string {
  const groups: [string, SummaryItem[]][] = [
    ["Instruments", s.items.filter((i) => i.type === "equipment")],
    ["Temperature and humidity logs", s.items.filter((i) => i.type === "temp_unit")],
    ["Stain logs", s.items.filter((i) => i.type !== "equipment" && i.type !== "temp_unit")],
  ];
  return `<!doctype html><html><head><meta charset="utf-8"><title>VeritaMaintain™ Monthly Review Summary</title><style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; font-size: 9.5pt; color: #1a1a1a; background: white; }
    .head { border-bottom: 3px solid ${TEAL}; padding-bottom: 8px; margin-bottom: 10px; display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; }
    .title { font-size: 15pt; font-weight: 700; color: ${TEAL}; }
    .subtitle { font-size: 9pt; color: #555; margin-top: 2px; }
    .lab { text-align: right; font-size: 8pt; color: #555; line-height: 1.4; }
    .lab strong { color: #1a1a1a; }
    .headline { font-size: 10.5pt; font-weight: 600; margin-bottom: 4px; }
    .note { font-size: 8.5pt; color: #444; margin-bottom: 4px; }
    h2 { font-size: 11pt; font-weight: 700; color: ${TEAL}; margin: 13px 0 6px; border-bottom: 1px solid #e5e7eb; padding-bottom: 3px; break-after: avoid; page-break-after: avoid; }
    .sub { font-weight: 600; font-size: 8.5pt; margin: 6px 0 3px; }
    table { width: 100%; border-collapse: collapse; font-size: 8.5pt; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; page-break-inside: avoid; }
    th { background: ${TEAL}; color: white; padding: 4px 7px; text-align: left; font-weight: 600; font-size: 8pt; }
    td { padding: 4px 7px; border-bottom: 1px solid #e5e7eb; vertical-align: top; }
    table.facts th { background: none; color: #555; width: 30%; font-weight: 600; border-bottom: 1px solid #e5e7eb; }
    td.open { color: #A12C7B; font-weight: 700; }
    .item { border: 1px solid #e5e7eb; border-radius: 4px; padding: 6px 8px; margin-bottom: 8px; break-inside: avoid; page-break-inside: avoid; }
    .name { font-weight: 700; font-size: 10pt; margin-bottom: 4px; }
    .kind { font-weight: 400; color: #6b7280; font-size: 8.5pt; margin-left: 6px; }
    .none { font-size: 8.5pt; color: #6b7280; }
  </style></head><body>
    <div class="head">
      <div><div class="title">VeritaMaintain™ Monthly Review Summary</div><div class="subtitle">${esc(s.month_label)}: instruments, temperature and humidity logs, stain logs</div></div>
      <div class="lab"><strong>${esc(s.lab.name || "Laboratory Name Not Configured")}</strong><br>CLIA: ${esc(s.lab.clia || "Not on file - enter in account settings")}<br>Made ${esc(s.made)}</div>
    </div>
    <p class="headline">${esc(s.headline)}</p>
    <p class="note">The medical director or designee reviews each record at least monthly and records corrective action for any problem found. Signing is done in VeritaMaintain&trade;, record by record. This summary is a copy for review, not a signature.</p>
    <h2>Totals</h2>
    ${lines(s.total_lines)}
    ${groups.filter(([, items]) => items.length).map(([title, items]) => `<h2>${esc(title)}</h2>${items.map(itemHtml).join("")}`).join("")}
    ${s.items.length ? "" : `<p class="none">No instrument, temperature or stain log records for this month.</p>`}
  </body></html>`;
}

export async function generateReviewSummaryPDF(s: ReviewSummary): Promise<Buffer> {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await setPdfContent(page, buildReviewSummaryHTML(s));
    const pdf = await page.pdf({
      format: "Letter", printBackground: true, displayHeaderFooter: true, headerTemplate: "<span></span>", footerTemplate: REVIEW_SUMMARY_FOOTER,
      margin: { top: "14mm", right: "15mm", bottom: "20mm", left: "15mm" },
    });
    return stampPdfAuthor(pdf);
  } finally {
    await page.close();
  }
}
