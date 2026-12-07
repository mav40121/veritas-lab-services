// server/policyComparePdf.ts
//
// A comparison of two VeritaDC versions as a PDF (B30, 2026-12-07; server/policyVersionText.ts makes the comparison). Laid out as the
// other module reports (server/maintainEventPdf.ts): the lab's name and CLIA on the header with the document, both versions and their
// dates, who made the comparison and when; the counts; then the redline paragraph by paragraph, removed words struck through in red,
// added words underlined in green. The module's footer on every page, the license band, author metadata. A reading aid for review,
// not a controlled copy of either version, and it says so. Every text from the documents is escaped.
import { setPdfContent } from "./pdfContent";
import { stampPdfAuthor } from "./pdfMeta";
import { applyLicenseToPuppeteer, getBrowser } from "./pdfReport";
import { COMPARE_LEGEND, COMPARE_NOT_CONTROLLED, countsLine, type CompareView } from "../shared/policyCompare";
import { STANDING_LABEL } from "../shared/policyVersionStanding";

const TEAL = "#01696F";
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export const COMPARE_FOOTER = `
<div style="width:100%;padding:0 15mm;box-sizing:border-box;font-family:Helvetica,Arial,sans-serif">
  <div style="border-top:1px solid #d2d7dc;padding-top:3px">
    <div style="display:flex;justify-content:space-between;font-size:7px;color:#646e78">
      <span>VeritaAssure&reg; | VeritaDC&trade; | Confidential - For Internal Lab Use Only</span>
      <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
    </div>
  </div>
</div>`;

export interface ComparePdfInput {
  view: CompareView;
  lab: { name: string | null; clia: string | null };
}

export function buildCompareHTML({ view, lab }: ComparePdfInput): string {
  const v = view;
  const docName = [v.document.doc_number, v.document.title].filter(Boolean).join(" ");
  const ver = (x: CompareView["from"]) => `${esc(x.label)}, uploaded ${esc(x.uploaded_on)} (${esc(STANDING_LABEL[x.standing] ?? x.standing)})`;
  const paragraphs = (v.paragraphs ?? []).map((p) => `<p class="para ${p.kind}">${p.parts.map((part) =>
    part.op === "delete" ? `<del>${esc(part.text)}</del>` : part.op === "insert" ? `<ins>${esc(part.text)}</ins>` : esc(part.text)).join("")}</p>`).join("\n");
  return `<!doctype html><html><head><meta charset="utf-8"><title>VeritaDC&trade; Version Comparison</title><style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; font-size: 9.5pt; color: #1a1a1a; background: white; }
    .head { border-bottom: 3px solid ${TEAL}; padding-bottom: 8px; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; }
    .title { font-size: 15pt; font-weight: 700; color: ${TEAL}; }
    .subtitle { font-size: 10pt; color: #333; margin-top: 2px; }
    .lab { text-align: right; font-size: 8pt; color: #555; line-height: 1.4; }
    .lab strong { color: #1a1a1a; }
    h2 { font-size: 11pt; font-weight: 700; color: ${TEAL}; margin: 13px 0 6px; border-bottom: 1px solid #e5e7eb; padding-bottom: 3px; break-after: avoid; page-break-after: avoid; }
    table.facts { width: 100%; border-collapse: collapse; font-size: 8.5pt; }
    table.facts th { color: #555; width: 24%; font-weight: 600; text-align: left; padding: 3px 7px 3px 0; border-bottom: 1px solid #e5e7eb; vertical-align: top; }
    table.facts td { padding: 3px 7px; border-bottom: 1px solid #e5e7eb; vertical-align: top; }
    .note { font-size: 8pt; color: #555; margin-top: 6px; }
    .para { margin: 0 0 6px; line-height: 1.5; orphans: 2; widows: 2; overflow-wrap: anywhere; }
    .para.added { border-left: 3px solid #15803d; padding-left: 6px; }
    .para.deleted { border-left: 3px solid #b91c1c; padding-left: 6px; }
    .para.changed { border-left: 3px solid #b45309; padding-left: 6px; }
    del { color: #b91c1c; text-decoration: line-through; text-decoration-color: #b91c1c; background: #fef2f2; }
    ins { color: #15803d; text-decoration: underline; text-decoration-color: #15803d; background: #f0fdf4; }
    del + ins { margin-left: 3px; }
  </style></head><body>
    <div class="head">
      <div><div class="title">VeritaDC&trade; Version Comparison</div><div class="subtitle">${esc(docName)}</div></div>
      <div class="lab"><strong>${esc(lab.name || "Laboratory Name Not Configured")}</strong><br>CLIA: ${esc(lab.clia || "Not on file - enter in account settings")}<br>Made ${esc(v.made_at)} by ${esc(v.made_by)}</div>
    </div>
    <table class="facts">
      <tr><th>Document</th><td>${esc(docName)}</td></tr>
      <tr><th>Compared from version</th><td>${ver(v.from)}</td></tr>
      <tr><th>To version</th><td>${ver(v.to)}</td></tr>
      <tr><th>Changes</th><td>${esc(v.counts ? countsLine(v.counts) : "")}</td></tr>
    </table>
    <p class="note">${esc(COMPARE_LEGEND)} ${esc(COMPARE_NOT_CONTROLLED)}</p>
    <h2>Redline, paragraph by paragraph</h2>
    ${paragraphs}
  </body></html>`;
}

export async function generateComparePdf(input: ComparePdfInput, licenseCtx?: any): Promise<Buffer> {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await page.setJavaScriptEnabled(false);
    const stamped = applyLicenseToPuppeteer(buildCompareHTML(input), COMPARE_FOOTER, licenseCtx);
    await setPdfContent(page, stamped.html);
    const pdf = await page.pdf({
      format: "Letter", printBackground: true, displayHeaderFooter: true, headerTemplate: "<span></span>", footerTemplate: stamped.footerTemplate,
      margin: { top: "14mm", right: "15mm", bottom: "20mm", left: "15mm" },
    });
    return stampPdfAuthor(pdf);
  } finally {
    await page.close();
  }
}
