// server/ptReviewPdf.ts
//
// A VeritaPT event review printed for the laboratory or a surveyor (Michael 2026-12-23: "build and easy way to print the
// documented review or provide it to a surveyor"). One review is one page set: the event, every result as the review saw it
// with the laboratory's evaluation it saw, who recorded the review and when, what it links to, and the laboratory director or
// designee review, all on page 1 for an event of ordinary size. A packet prints many, each starting its own page, under one
// cover line. The lab's name and CLIA number are in the header and the VeritaPT footer is on every page. Every text from the lab
// is escaped. No em dashes: this is a customer-facing PDF.
import { PT_CONCLUSION_LABEL, PT_STATUS_LABEL, PT_SUBMISSION_LABEL, ptMethodLabel, ptUngradedReasonText, type PtEventReview, type PtStatus, type PtSubmission } from "@shared/ptEvents";
import { ptLinkedInvestigationText } from "@shared/ptInvestigation";
import { setPdfContent } from "./pdfContent";
import { stampPdfAuthor } from "./pdfMeta";
import { applyLicenseToPuppeteer, getBrowser } from "./pdfReport";
import { PT_REPORT_FOOTER } from "./ptReportPdf";
import { ptImportedLabel } from "@shared/ptEvents";

const TEAL = "#01696F";
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export const PT_REVIEW_CFR = '42 CFR §493.1236(a): "The laboratory must review and evaluate the results obtained on proficiency testing performed as specified in subpart H of this part."';

/** A result as the review saw it, with the evaluation it saw. */
export interface PtReviewPrintResult {
  analyte: string;
  status: PtStatus;
  ungraded_reason: string | null;
  ungraded_reason_text: string | null;
  your_result: number | string | null;
  peer_mean: number | string | null;
  peer_sd: number | string | null;
  acceptable_low: number | string | null;
  acceptable_high: number | string | null;
  /** From a provider's file: the sample, and the result and expected answer as the program printed them (server/ptApiImport.ts). */
  sample?: string | null;
  result_text?: string | null;
  expected_text?: string | null;
  evaluation: { conclusion: "pass" | "fail"; method: string; method_notes: string | null; acceptance_criteria: string; result_summary: string | null; performed_date: string; recorded_by_name: string | null } | null;
  /** The live PT investigation holding this result now (2026-12-24: one per failing analyte, or a grouped one), or null. */
  investigation_id?: number | null;
}


/** One review, ready to print. Dates are the lab's own days (and times), already worked out. */
export interface PtReviewPrintable {
  review_id: number;
  program_label: string | null;
  event_label: string | null;
  event_date: string | null;
  due_date: string | null;
  submitted_date: string | null;
  submission: PtSubmission | null;
  results: PtReviewPrintResult[];
  review: PtEventReview;
  reviewed_when: string;
  director_when: string | null;
  /** The import batch the event's results came in, when they did (shared/ptEvents.ts ptImportedLabel). */
  imported?: { batch_id: number; label: string; is_test: boolean } | null;
  /** Where this review stands now: the event's newest and still current, changed since, or an earlier review. */
  standing: "current" | "changed" | "earlier" | "event_gone";
}

/** A lab's own words, ending as a sentence so the next one doesn't run into it. */
const sentence = (s: string): string => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);
const num = (v: unknown): string => (v == null || v === "" ? "" : String(v));
const range = (lo: unknown, hi: unknown): string => (num(lo) && num(hi) ? `${num(lo)} - ${num(hi)}` : num(lo) ? `${num(lo)} or more` : num(hi) ? `up to ${num(hi)}` : "");
const peer = (m: unknown, sd: unknown): string => (num(m) ? `${num(m)}${num(sd) ? ` (SD ${num(sd)})` : ""}` : "");

const STANDING_TEXT: Record<PtReviewPrintable["standing"], string> = {
  current: "This is the event's current review: no result was added, changed or evaluated after it.",
  changed: "A result of this event was added, changed or evaluated after this review was recorded.",
  earlier: "A later review of this event is on file.",
  event_gone: "The results this review saw are no longer on file.",
};

function reviewHTML(v: PtReviewPrintable, lab: { labName: string | null; clia: string | null }, first: boolean, cover: string | null): string {
  const clia = lab.clia ? esc(lab.clia) : "Not on file - enter in account settings";
  const r = v.review;
  const rows = v.results.map((x) => {
    const ev = x.evaluation;
    const evText = ev
      ? `<b>${esc(PT_CONCLUSION_LABEL[ev.conclusion])}</b>, ${esc(ev.performed_date)}. ${esc(ptMethodLabel(ev.method))}${ev.method_notes ? ` (${esc(ev.method_notes)})` : ""}; ${esc(ev.acceptance_criteria)}.${ev.result_summary ? ` ${esc(sentence(ev.result_summary))}` : ""} Recorded by ${esc(ev.recorded_by_name || "name not on file")}.`
      : x.status === "ungraded" ? "None on file when reviewed" : "";
    const reason = x.status === "ungraded" ? ptUngradedReasonText(x.ungraded_reason, x.ungraded_reason_text) : "";
    return `<tr><td>${esc(x.analyte)}${x.sample ? `<div class="sm">Sample ${esc(x.sample)}</div>` : ""}${x.investigation_id != null ? `<div class="sm">In investigation #${x.investigation_id}</div>` : ""}</td><td class="st st-${x.status}">${esc(PT_STATUS_LABEL[x.status] ?? x.status)}</td><td>${esc(x.result_text ?? num(x.your_result))}</td><td>${esc(x.peer_mean == null && x.expected_text && x.acceptable_low == null && x.acceptable_high == null ? x.expected_text : peer(x.peer_mean, x.peer_sd))}</td><td>${esc(range(x.acceptable_low, x.acceptable_high))}</td><td>${esc(reason)}</td><td>${evText}</td></tr>`;
  }).join("");
  const links = [
    ...(r.investigations ?? []).map((i) => esc(ptLinkedInvestigationText(i))),
    ...r.corrective_actions.map((c) => c.corrective_action ? `Corrective action: ${c.analyte ? `${esc(c.analyte)}: ` : ""}${esc(c.corrective_action)}${c.status ? ` (${esc(c.status)})` : ""}${c.date_initiated ? `, initiated ${esc(c.date_initiated)}` : ""}` : `Corrective action #${c.id} (no longer on file)`),
    ...r.findings.map((f) => f.status ? `VeritaResponse&trade; finding ${esc(f.finding_number || `#${f.id}`)}${f.pt_analyte ? `, ${esc(f.pt_analyte)}` : ""}${f.pt_event ? ` ${esc(f.pt_event)}` : ""} (${esc(f.status.replace(/_/g, " "))})` : `VeritaResponse&trade; finding #${f.id} (no longer on file)`),
  ];
  const submitted = v.submitted_date ? `${esc(v.submitted_date)}${v.submission === "late" ? " (late)" : ""}` : v.submission ? esc(PT_SUBMISSION_LABEL[v.submission]) : "";
  return `<section class="rev${first ? "" : " next"}">
  ${cover ? `<div class="cover">${esc(cover)}</div>` : ""}
  <div class="head">
    <div class="fac">Facility: <b>${esc(lab.labName || "Laboratory")}</b></div>
    <div class="lab">VeritaAssure&reg; | VeritaPT&trade;<br>CLIA: ${clia}</div>
  </div>
  <div class="title">PROFICIENCY TESTING EVENT REVIEW</div>
  <table class="facts"><tr>
    <td><span class="k">Program</span>${esc(v.program_label || "")}</td>
    <td><span class="k">Event</span>${esc(v.event_label || "")}</td>
    <td><span class="k">Event date</span>${esc(v.event_date || "")}</td>
    <td><span class="k">Due</span>${esc(v.due_date || "")}</td>
    <td><span class="k">Submitted</span>${submitted}</td>
  </tr></table>
  ${v.imported ? `<div class="imp">${esc(ptImportedLabel(v.imported) || "")}.</div>` : ""}
  <h2>RESULTS AS REVIEWED</h2>
  <table class="res"><thead><tr><th>Analyte</th><th>Status</th><th>Result</th><th>Peer mean / intended</th><th>Acceptable range</th><th>Why not graded</th><th>Laboratory's evaluation</th></tr></thead><tbody>${rows || `<tr><td colspan="7">No results.</td></tr>`}</tbody></table>
  <h2>REVIEW</h2>
  <div class="box"><div><b>Reviewed by ${esc(r.reviewed_by_name || "name not on file")}</b> on ${esc(v.reviewed_when)}.</div>
    ${r.notes ? `<div class="notes"><span class="k">Notes</span>${esc(r.notes)}</div>` : ""}
    <div class="lk"><span class="k">Linked corrective action and investigation</span>${links.length ? links.map((l) => `<div>${l}</div>`).join("") : "<div>None linked.</div>"}</div>
  </div>
  <h2>LABORATORY DIRECTOR OR DESIGNEE REVIEW</h2>
  <div class="box dir">${v.director_when
    ? `<div><b>Recorded by ${esc(r.director_name || "name not on file")}</b> on ${esc(v.director_when)}.</div><div class="how">Recorded in VeritaPT&trade; under this person's own sign-in. Not an electronic signature.</div>`
    : `<div><b>Not yet recorded.</b></div>`}</div>
  <div class="cfr">${esc(PT_REVIEW_CFR)}</div>
  <div class="status">${esc(STANDING_TEXT[v.standing])} Final approval and clinical determination must be made by the laboratory medical director or designee.</div>
  </section>`;
}

export function buildPtReviewHTML(reviews: PtReviewPrintable[], lab: { labName: string | null; clia: string | null }, cover: string | null = null): string {
  const body = reviews.length
    ? reviews.map((v, i) => reviewHTML(v, lab, i === 0, i === 0 ? cover : null)).join("")
    : `<section class="rev">${cover ? `<div class="cover">${esc(cover)}</div>` : ""}<div class="head"><div class="fac">Facility: <b>${esc(lab.labName || "Laboratory")}</b></div><div class="lab">VeritaAssure&reg; | VeritaPT&trade;<br>CLIA: ${lab.clia ? esc(lab.clia) : "Not on file - enter in account settings"}</div></div><div class="title">PROFICIENCY TESTING EVENT REVIEWS</div><p>No event reviews match.</p></section>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>VeritaPT Event Review</title><style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; font-size: 8.6pt; color: #1a1a1a; }
    .rev.next { break-before: page; page-break-before: always; }
    .cover { background: #eaf5f4; border: 1px solid #bcdedb; border-radius: 4px; padding: 4px 8px; margin-bottom: 6px; font-size: 8.4pt; font-weight: 700; color: #0A3A3D; }
    .head { border-bottom: 3px solid ${TEAL}; padding-bottom: 4px; margin-bottom: 4px; display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; }
    .fac { font-size: 9.5pt; } .fac b { font-size: 10.5pt; }
    .lab { text-align: right; font-size: 7.6pt; color: #555; line-height: 1.4; }
    .title { text-align: center; font-size: 11.5pt; font-weight: 800; letter-spacing: .3px; margin: 4px 0 6px; }
    table { width: 100%; border-collapse: collapse; }
    .facts td { border: 1px solid #c9d0d6; padding: 3px 5px; vertical-align: top; font-size: 8.2pt; }
    .k { display: block; font-size: 6.8pt; font-weight: 700; color: #555; text-transform: uppercase; letter-spacing: .3px; margin-bottom: 1px; }
    h2 { font-size: 8.8pt; font-weight: 800; color: ${TEAL}; margin: 8px 0 3px; letter-spacing: .3px; break-after: avoid; page-break-after: avoid; }
    .res th, .res td { border: 1px solid #9aa3ab; padding: 2px 4px; font-size: 7.6pt; vertical-align: top; text-align: left; }
    .res th { background: #f2f4f5; font-weight: 700; }
    .res tr { page-break-inside: avoid; }
    .st-unacceptable { color: #A12C7B; font-weight: 700; } .st-acceptable { color: #437A22; font-weight: 700; } .st-ungraded { color: #964219; font-weight: 700; }
    .sm{font-size:7pt;color:#555}.imp{margin:6px 0;padding:4px 6px;border:1px solid #d9a441;background:#fff8e6;font-size:8pt}.box { border: 1px solid #9aa3ab; border-radius: 4px; padding: 4px 7px; page-break-inside: avoid; }
    .box .notes, .box .lk { margin-top: 4px; white-space: pre-wrap; }
    .dir { border: 1.4px solid #1a1a1a; }
    .how { color: #555; font-size: 7.2pt; margin-top: 2px; }
    .cfr { margin-top: 8px; font-size: 7.4pt; color: #333; }
    .status { margin-top: 4px; font-size: 7.4pt; color: #555; }
  </style></head><body>${body}</body></html>`;
}

export async function generatePtReviewPDF(reviews: PtReviewPrintable[], lab: { labName: string | null; clia: string | null }, cover: string | null, licenseCtx?: any): Promise<Buffer> {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const stamped = applyLicenseToPuppeteer(buildPtReviewHTML(reviews, lab, cover), PT_REPORT_FOOTER, licenseCtx);
    await setPdfContent(page, stamped.html);
    const pdf = await page.pdf({
      format: "Letter", printBackground: true, displayHeaderFooter: true, headerTemplate: "<span></span>", footerTemplate: stamped.footerTemplate,
      margin: { top: "10mm", right: "12mm", bottom: "18mm", left: "12mm" },
    });
    return stampPdfAuthor(pdf);
  } finally {
    await page.close();
  }
}
