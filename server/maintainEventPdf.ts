// server/maintainEventPdf.ts
//
// One VeritaMaintain maintenance entry as a PDF (B28, 2026-12-04): the instrument, the entry as it stands, its checklist answers and
// files, the vendor technician's signature through a one-time link (server/vendorPmSigning.ts) and the laboratory's review of it.
// Laid out as the other module reports (server/ptReportPdf.ts): the lab's name and CLIA on the header, the module's footer on every
// page, the license band, author metadata. An internal record, not a director's verdict: the two signatures are the record's own.
// Every text from the lab or the vendor is escaped.
import { setPdfContent } from "./pdfContent";
import { stampPdfAuthor } from "./pdfMeta";
import { applyLicenseToPuppeteer, getBrowser } from "./pdfReport";
import { limitsLabel } from "../shared/equipmentSchedules";
import { EQUIP_EVENT_LABEL, EQUIP_FILE_KIND_LABEL } from "../shared/equipmentPm";
import { signedWithText } from "../shared/eSignature";
import { SAME_PERSON_COPIED_AND_ACCEPTED, STEP_RESULT_WORD, stepValue } from "../shared/vendorPmSign";

const TEAL = "#01696F";
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export const MAINTAIN_EVENT_FOOTER = `
<div style="width:100%;padding:0 15mm;box-sizing:border-box;font-family:Helvetica,Arial,sans-serif">
  <div style="border-top:1px solid #d2d7dc;padding-top:3px">
    <div style="display:flex;justify-content:space-between;font-size:7px;color:#646e78">
      <span>VeritaAssure&reg; | VeritaMaintain&trade; | Confidential - For Internal Lab Use Only</span>
      <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
    </div>
  </div>
</div>`;

export interface MaintainEventRecord {
  lab: { name: string | null; clia: string | null };
  made: string;
  equipment: { instrument_name: string; manufacturer?: string | null; model?: string | null; serial_number?: string | null; location?: string | null };
  entry: any;
  checklists: { name: string; version: number | null; steps: any[] }[];
  files: { kind: string; original_filename: string; uploaded_by_name: string | null; uploaded_at: string; removed_at: string | null }[];
  /** server/vendorPmSigning.ts publicShape, names already hidden where they must be. */
  signature: any | null;
  /** A moment as the lab's own date and time. */
  when: (iso: string | null | undefined) => string;
}

const facts = (rows: [string, unknown][]) =>
  `<table class="facts">${rows.filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}</table>`;

export function buildMaintainEventHTML(r: MaintainEventRecord): string {
  const e = r.entry;
  const label = EQUIP_EVENT_LABEL[e.event_type] || e.event_type;
  const pm = e.completes_pm === 1 ? (e.pm_complete === 0 ? "Not yet: waiting for the vendor" : "Yes") : "No";
  const s = r.signature;
  const checklistHtml = r.checklists.length ? r.checklists.map((c) => `
    <div class="sub">${esc(c.name)}${c.version ? `, checklist version ${esc(c.version)}` : ""}</div>
    <table><thead><tr><th>Step</th><th>Result</th><th>Value</th><th>Limits</th><th>Corrective action</th></tr></thead><tbody>
      ${c.steps.map((st) => `<tr><td>${esc(st.step_text)}</td><td>${esc(STEP_RESULT_WORD[st.result] || st.result || "")}</td><td>${esc(stepValue(st))}</td><td>${esc(limitsLabel(st))}</td><td>${esc(st.corrective_action || "")}</td></tr>`).join("")}
    </tbody></table>`).join("") : `<p class="none">No checklist on this entry.</p>`;
  const filesHtml = r.files.length
    ? `<table><thead><tr><th>File</th><th>Kind</th><th>Added</th></tr></thead><tbody>${r.files.map((f) => `<tr><td>${esc(f.original_filename)}${f.removed_at ? " (removed)" : ""}</td><td>${esc(EQUIP_FILE_KIND_LABEL[f.kind] || f.kind)}</td><td>${esc([r.when(f.uploaded_at), f.uploaded_by_name].filter(Boolean).join(", "))}</td></tr>`).join("")}</tbody></table>`
    : `<p class="none">No files.</p>`;
  const vendorHtml = s ? `
    <div class="sig">
      ${facts([["Signed by", s.typed_name], ["Company", s.company], ["Signed", r.when(s.signed_at)], ["How", s.signed_through], ["From", [s.ip_address, s.user_agent].filter(Boolean).join(", ")]])}
      <p class="attest">"${esc(s.attestation_text)}"</p>
      <p class="hash">Record signed: SHA-256 ${esc(s.content_hash)}</p>
      ${s.changed_after_signing ? `<p class="warn">This entry was corrected after the vendor signed. The vendor signed it as it stood on ${esc(r.when(s.signed_at))}.</p>` : ""}
    </div>` : `<p class="none">The vendor has not signed this entry through VeritaAssure&reg;.</p>`;
  const labHtml = s?.accepted_at ? `
    <div class="sig">
      ${facts([["Vendor PM reviewed by", s.accepted_typed_name || "A laboratory reviewer"], ["Signed", r.when(s.accepted_at)], ["How", signedWithText(s.accepted_signed_with, s.accepted_signed_with_provider)]])}
      ${s.copied_and_accepted_by_same_person ? `<p class="warn">${esc(SAME_PERSON_COPIED_AND_ACCEPTED)}.</p>` : ""}
      ${s.changed_after_acceptance ? `<p class="warn">This entry was corrected after the laboratory's review.</p>` : ""}
    </div>` : s ? `<p class="none">Not yet reviewed by the laboratory.</p>` : `<p class="none">Nothing to review.</p>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>VeritaMaintain™ Maintenance Entry</title><style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; font-size: 9.5pt; color: #1a1a1a; background: white; }
    .head { border-bottom: 3px solid ${TEAL}; padding-bottom: 8px; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; }
    .title { font-size: 15pt; font-weight: 700; color: ${TEAL}; }
    .subtitle { font-size: 9pt; color: #555; margin-top: 2px; }
    .lab { text-align: right; font-size: 8pt; color: #555; line-height: 1.4; }
    .lab strong { color: #1a1a1a; }
    h2 { font-size: 11pt; font-weight: 700; color: ${TEAL}; margin: 13px 0 6px; border-bottom: 1px solid #e5e7eb; padding-bottom: 3px; break-after: avoid; page-break-after: avoid; }
    .sub { font-weight: 600; font-size: 9pt; margin: 6px 0 3px; }
    table { width: 100%; border-collapse: collapse; font-size: 8.5pt; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; page-break-inside: avoid; }
    th { background: ${TEAL}; color: white; padding: 4px 7px; text-align: left; font-weight: 600; font-size: 8pt; }
    td { padding: 4px 7px; border-bottom: 1px solid #e5e7eb; vertical-align: top; }
    table.facts th { background: none; color: #555; width: 28%; font-weight: 600; border-bottom: 1px solid #e5e7eb; }
    .notes { white-space: pre-wrap; margin-top: 4px; }
    .none { font-size: 8.5pt; color: #6b7280; }
    .sig { border: 1px solid #e5e7eb; border-radius: 4px; padding: 6px 8px; break-inside: avoid; }
    .attest { margin-top: 6px; font-style: italic; }
    .hash { margin-top: 4px; font-size: 7pt; color: #6b7280; word-break: break-all; }
    .warn { margin-top: 6px; color: #92400e; font-weight: 600; }
  </style></head><body>
    <div class="head">
      <div><div class="title">VeritaMaintain™ Maintenance Entry</div><div class="subtitle">${esc(r.equipment.instrument_name)}: ${esc(label)}, ${esc(e.event_date)}</div></div>
      <div class="lab"><strong>${esc(r.lab.name || "Laboratory Name Not Configured")}</strong><br>CLIA: ${esc(r.lab.clia || "Not on file - enter in account settings")}<br>Made ${esc(r.made)}</div>
    </div>
    <h2>Instrument</h2>
    ${facts([["Instrument", r.equipment.instrument_name], ["Manufacturer", r.equipment.manufacturer], ["Model", r.equipment.model], ["Serial number", r.equipment.serial_number], ["Location", r.equipment.location]])}
    <h2>Entry</h2>
    ${facts([
      ["Date", e.event_date], ["Type", label], ["Performed by", e.performed_by], ["Vendor", e.by_vendor ? [e.vendor_company, e.vendor_technician].filter(Boolean).join(", ") || "Yes" : null],
      ["Completes PM", pm], ["Logged by", [e.logged_by_name, r.when(e.created_at)].filter(Boolean).join(", ")],
      ["Corrected", e.corrected_at ? `${r.when(e.corrected_at)}${e.corrected_by_name ? ` by ${e.corrected_by_name}` : ""}: ${e.correction_reason ?? ""}` : null],
      ["Voided", e.voided_at ? `${r.when(e.voided_at)}${e.voided_by_name ? ` by ${e.voided_by_name}` : ""}: ${e.void_reason ?? ""}` : null],
    ])}
    ${e.notes ? `<div class="notes">${esc(e.notes)}</div>` : ""}
    <h2>Checklist</h2>
    ${checklistHtml}
    <h2>Files</h2>
    ${filesHtml}
    <h2>Vendor signature</h2>
    ${vendorHtml}
    <h2>Laboratory review</h2>
    ${labHtml}
  </body></html>`;
}

export async function generateMaintainEventPDF(r: MaintainEventRecord, licenseCtx?: any): Promise<Buffer> {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const stamped = applyLicenseToPuppeteer(buildMaintainEventHTML(r), MAINTAIN_EVENT_FOOTER, licenseCtx);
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
