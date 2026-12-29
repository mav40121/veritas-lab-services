// server/ptInvestigationPdf.ts
//
// The printed PT investigation (Q116, 2026-12-22), laid out like Lifepoint Health's paper form "LPNT PT Investigation 1.1": the
// event and survey lines, the initial assessment, the samples table (at least five rows, as the form has), the investigation grid
// with each line's Yes / No / N/A, findings / root cause / corrective action side by side, retraining, patient impact, and the three
// review and approval signatures. The lab's name and CLIA number are in the header; the standard VeritaPT footer is on every page.
// No em dashes: this is a customer-facing PDF.
import { PT_INV_ASSESSMENTS, PT_INV_CATEGORIES, PT_INV_GRID, PT_INV_ROLES, PT_INV_ROLE_LABEL, PT_INV_ROOT_CAUSES, PT_INV_STATE_LABEL, PT_INV_VENDORS, ptInvImpactQuestionPdf, type PtInvContent, type PtInvImpactWording, type PtInvRole, type PtInvState } from "@shared/ptInvestigation";
import { signedWithText } from "@shared/eSignature";
import { ptImportedLabel } from "@shared/ptEvents";
import { setPdfContent } from "./pdfContent";
import { stampPdfAuthor } from "./pdfMeta";
import { applyLicenseToPuppeteer, getBrowser } from "./pdfReport";
import { PT_REPORT_FOOTER } from "./ptReportPdf";

const TEAL = "#01696F";
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const box = (on: boolean) => `<span class="box">${on ? "X" : ""}</span>`;
const pick = (on: boolean, label: string) => `<span class="pick">${box(on)} ${esc(label)}</span>`;
/** A lab day (YYYY-MM-DD, already in the lab's own time zone) in words. */
const longDate = (day: string | null | undefined): string => {
  const d = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00Z`) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }) : "";
};

export interface PtInvPrintable {
  content: PtInvContent;
  state: PtInvState;
  event_label: string | null;
  program_label: string | null;
  imported?: { batch_id: number; label: string; is_test: boolean } | null;
  signatures: Array<{ role: PtInvRole; signature: { typed_name: string; signed_at: string; signed_day: string | null; signed_with: string | null; signed_with_provider: string | null } | null }>;
  /** What it holds (2026-12-24): one analyte, several grouped under one cause, or the whole event. */
  scope?: "analyte" | "event" | "group";
  analytes?: string[];
  members?: Array<{ id: number; analytes: string[] }> | null;
  /** The patient impact question the investigation asks (REQ-208, 2026-12-29): "could" from then on; missing or "were" is the
   *  original, as every investigation from before prints. */
  impact_wording?: PtInvImpactWording | null;
}

/** The printed line saying which analytes the investigation covers (one sign-off covers every analyte of a grouped one). */
export function ptInvAnalytesLine(v: Pick<PtInvPrintable, "scope" | "analytes" | "members">): string {
  const list = (v.analytes ?? []).join(", ");
  if (v.scope === "group") return `Analytes: ${list}. One investigation for ${(v.analytes ?? []).length} analytes with one cause, grouped from investigations ${(v.members ?? []).map((m) => `#${m.id}`).join(", ")}; its sign-offs cover every analyte listed.`;
  if (v.scope === "event") return list ? `Analytes: ${list} (the whole event).` : "";
  return list ? `Analyte: ${list}.` : "";
}

export function buildPtInvestigationHTML(v: PtInvPrintable, lab: { labName: string | null; clia: string | null }): string {
  const c = v.content;
  const clia = lab.clia ? esc(lab.clia) : "Not on file - enter in account settings";
  const samples = [...c.samples];
  while (samples.length < 5) samples.push(null as any);
  const yn = (v2: string) => (v2 === "yes" ? "Yes" : v2 === "no" ? "No" : "");
  const sampleRows = samples.map((s, i) => s
    ? `<tr><td>${esc(s.sample)}</td><td>${esc(s.analyte)}</td><td>${esc(s.reported)}</td><td>${esc(s.intended)}</td><td>${esc(s.acceptable_range)}</td><td>${esc(s.tech_name)}</td><td>${esc(s.repeat_result)}</td><td>${yn(s.repeat_acceptable)}</td><td>${esc(s.repeat_tech_name)}</td><td>${esc(s.comments)}</td></tr>`
    : `<tr class="blank">${"<td></td>".repeat(10)}</tr>`).join("");
  const gridSection = (sec: (typeof PT_INV_GRID)[number]) => `<div class="sec"><div class="sech">${esc(sec.section.toUpperCase())}</div>${sec.items.map((it) => {
    const a = c.grid[it.key] ?? "";
    const cal = it.key === "calibration" ? `<div class="calline"><span>Cal Interval <u>${esc(c.cal_interval) || "&nbsp;".repeat(14)}</u></span> <span>Last Cal Date <u>${esc(c.last_cal_date) || "&nbsp;".repeat(14)}</u></span> <span>Last Cal Ver <u>${esc(c.last_cal_ver) || "&nbsp;".repeat(14)}</u></span></div>` : "";
    return `<div class="gl"><span class="opts">${pick(a === "yes", "Yes")}${pick(a === "no", "No")}${pick(a === "na", "N/A")}</span><span class="gt">${esc(it.label)}</span></div>${cal}`;
  }).join("")}</div>`;
  const half = Math.ceil(PT_INV_GRID.length / 2);
  const sig = (r: PtInvRole) => {
    const s = v.signatures.find((x) => x.role === r)?.signature;
    return `<td><div class="sl">${esc(PT_INV_ROLE_LABEL[r].replace(/^Laboratory medical director or designee$/, "Laboratory Medical Director or Designee").replace(/^Laboratory administrative director$/, "Laboratory Administrative Director").replace(/^TC\/GS performing investigation$/, "TC/GS Performing Investigation"))} / Date</div>
      <div class="sv">Signature: ${s ? `<b>${esc(s.typed_name)}</b><div class="how">Electronically signed. ${esc(signedWithText(s.signed_with, s.signed_with_provider))}.</div>` : "<u>" + "&nbsp;".repeat(40) + "</u>"}</div>
      <div class="sv">Date: ${s ? `<b>${esc(longDate(s.signed_day))}</b>` : "<u>" + "&nbsp;".repeat(24) + "</u>"}</div></td>`;
  };
  return `<!doctype html><html><head><meta charset="utf-8"><title>PT Investigation</title><style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; font-size: 7.8pt; color: #1a1a1a; }
    .head { border-bottom: 3px solid ${TEAL}; padding-bottom: 4px; margin-bottom: 4px; display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; }
    .fac { font-size: 9pt; } .fac b { font-size: 10pt; }
    .lab { text-align: right; font-size: 7.6pt; color: #555; line-height: 1.4; }
    .title { text-align: center; font-size: 11pt; font-weight: 800; letter-spacing: .3px; margin: 3px 0 4px; }
    .row { margin: 2px 0; } .pick { white-space: nowrap; margin-right: 8px; }
    .box { display: inline-block; width: 10px; height: 10px; border: 1.2px solid #1a1a1a; text-align: center; line-height: 9px; font-size: 8pt; font-weight: 700; vertical-align: -1px; }
    .band { background: #eaf5f4; border: 1px solid #bcdedb; border-radius: 4px; padding: 3px 7px; margin: 4px 0; }
    table { width: 100%; border-collapse: collapse; }
    .samples th, .samples td { border: 1px solid #9aa3ab; padding: 2px 3px; font-size: 7.1pt; vertical-align: top; text-align: left; }
    .samples th { background: #f2f4f5; font-weight: 700; }
    .samples tr.blank td { height: 12px; }
    h2 { font-size: 9pt; font-weight: 800; color: ${TEAL}; margin: 6px 0 3px; letter-spacing: .3px; break-after: avoid; page-break-after: avoid; }
    .grid { display: flex; gap: 10px; } .grid .col { flex: 1; min-width: 0; }
    .sec { border: 1px solid #c9d0d6; border-radius: 4px; padding: 3px 5px; margin-bottom: 4px; page-break-inside: avoid; }
    .sech { font-weight: 800; font-size: 7.4pt; color: ${TEAL}; margin-bottom: 1px; }
    .gl { display: flex; gap: 4px; margin: 1px 0; font-size: 7pt; line-height: 1.25; } .gl .opts { flex: none; white-space: nowrap; } .gl .pick { margin-right: 3px; } .gt { flex: 1; min-width: 0; }
    .calline { margin: 0 0 2px 106px; font-size: 6.9pt; color: #333; } .calline span { white-space: nowrap; margin-right: 6px; }
    .three td { border: 1px solid #9aa3ab; padding: 3px 5px; vertical-align: top; width: 33.3%; font-size: 7.2pt; }
    .three .lbl, .rp .lbl { font-weight: 800; font-size: 7.4pt; margin-bottom: 2px; }
    .txt { white-space: pre-wrap; }
    .rp { display: flex; gap: 10px; page-break-inside: avoid; font-size: 7.2pt; } .rp > div { flex: 1; border: 1px solid #9aa3ab; padding: 3px 5px; }
    .sigs td { border: 1px solid #1a1a1a; padding: 4px 5px; vertical-align: top; width: 33.3%; }
    .sigs { page-break-inside: avoid; margin-top: 4px; }
    .sl { font-weight: 800; font-size: 7.4pt; margin-bottom: 3px; } .sv { margin: 2px 0; font-size: 7.4pt; } .how { color: #555; font-size: 6.6pt; }
    .status { margin-top: 4px; font-size: 7pt; color: #555; }
    u { text-decoration: none; border-bottom: 1px solid #555; }
  </style></head><body>
  <div class="head">
    <div class="fac">Facility: <b>${esc(lab.labName || "Laboratory")}</b><div style="font-size:7.6pt;color:#555;margin-top:2px">${esc(v.program_label || "")}${v.event_label ? `, ${esc(v.event_label)}` : ""}</div></div>
    <div class="lab">VeritaAssure&reg; | VeritaPT&trade;<br>CLIA: ${clia}</div>
  </div>
  <div class="title">PROFICIENCY TESTING CORRECTIVE ACTION / INVESTIGATION FORM</div>
  <div class="row">Survey Year: <b>${esc(c.survey_year) || "20__"}</b>&nbsp;&nbsp;&nbsp; Event: ${PT_INV_CATEGORIES.map((x) => pick(c.category === x.value, x.value === "other" && c.category_other ? `Other: ${c.category_other}` : x.label)).join(" ")}</div>
  <div class="row">Instrument / Method: <b>${esc(c.instrument_method)}</b></div>
  ${ptInvAnalytesLine(v) ? `<div class="row" data-analytes>${esc(ptInvAnalytesLine(v))}</div>` : ""}
  <div class="row">Event: ${["1", "2", "3"].map((n) => pick(c.event_number === n, n)).join(" ")}&nbsp;&nbsp;&nbsp; Survey Vendor: ${PT_INV_VENDORS.map((x) => pick(c.vendor === x, x === "Other" && c.vendor_other ? `Other: ${c.vendor_other}` : x)).join(" ")}</div>
  <div class="band"><b>RESULT / INITIAL ASSESSMENT</b>&nbsp;&nbsp; ${PT_INV_ASSESSMENTS.map((a) => pick(c.assessment.includes(a.value), a.label)).join(" ")}</div>
  <table class="samples"><thead><tr><th>Sample #</th><th>Analyte</th><th>Reported Result</th><th>Peer Mean / Intended Result</th><th>Acceptable Range</th><th>Performing Tech</th><th>Repeat Result</th><th>Repeat Result Acceptable?</th><th>Repeat Performing Tech</th><th>Comments</th></tr></thead><tbody>${sampleRows}</tbody></table>
  <h2>ERROR TYPE / INVESTIGATION GRID</h2>
  <div class="grid"><div class="col">${PT_INV_GRID.slice(0, half).map(gridSection).join("")}</div><div class="col">${PT_INV_GRID.slice(half).map(gridSection).join("")}</div></div>
  <h2>FINDINGS, ROOT CAUSE AND CORRECTIVE ACTION</h2>
  <table class="three"><tr>
    <td><div class="lbl">Investigation Findings / Probable Cause</div><div class="txt">${esc(c.findings)}</div></td>
    <td><div class="lbl">Root Cause Classification</div>${PT_INV_ROOT_CAUSES.map((r) => `<div>${pick(c.root_causes.includes(r.value), r.value === "other" && c.root_cause_other ? `Other: ${c.root_cause_other}` : r.label)}</div>`).join("")}</td>
    <td><div class="lbl">Corrective / Preventive Action and Effectiveness Check</div><div class="txt">${esc(c.action)}</div></td>
  </tr></table>
  <div class="rp" style="margin-top:5px">
    <div><div class="lbl">Retraining / Competency</div>
      <div class="sv">Performing Tech: <b>${esc(c.retraining_name)}</b>&nbsp;&nbsp; Date: <b>${esc(c.retraining_date)}</b></div>
      <div class="sv">Is Retraining/Competency required? ${pick(c.retraining_required === "yes", "Yes")} ${pick(c.retraining_required === "no", "No")}</div>
      <div class="sv">If Y, documentation: <span class="txt">${esc(c.retraining_documentation) || (c.retraining_required === "yes" ? "in the personnel file" : "")}</span></div></div>
    <div><div class="lbl">Patient Impact</div>
      <div class="sv">${esc(ptInvImpactQuestionPdf(v.impact_wording))}: ${pick(c.patient_impact === "yes", "Yes")} ${pick(c.patient_impact === "no", "No")}</div>
      <div class="sv">How was this determined: <span class="txt">${esc(c.patient_impact_how)}</span></div>
      <div class="sv">If Y, notification / correction process for affected patient results: <span class="txt">${esc(c.patient_impact_process)}</span></div></div>
  </div>
  <h2>REVIEW AND APPROVAL</h2>
  <table class="sigs"><tr>${PT_INV_ROLES.map(sig).join("")}</tr></table>
  ${v.imported ? `<div class="status">${esc(ptImportedLabel(v.imported) || "")}. Opened by the import, not by a person.</div>` : ""}
  <div class="status">Status: ${esc(PT_INV_STATE_LABEL[v.state])}. Final approval and clinical determination must be made by the laboratory medical director or designee.</div>
  </body></html>`;
}

export async function generatePtInvestigationPDF(v: PtInvPrintable, lab: { labName: string | null; clia: string | null }, licenseCtx?: any): Promise<Buffer> {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const stamped = applyLicenseToPuppeteer(buildPtInvestigationHTML(v, lab), PT_REPORT_FOOTER, licenseCtx);
    await setPdfContent(page, stamped.html);
    const pdf = await page.pdf({
      format: "Letter", printBackground: true, displayHeaderFooter: true, headerTemplate: "<span></span>", footerTemplate: stamped.footerTemplate,
      margin: { top: "9mm", right: "11mm", bottom: "17mm", left: "11mm" },
    });
    return stampPdfAuthor(pdf);
  } finally {
    await page.close();
  }
}
