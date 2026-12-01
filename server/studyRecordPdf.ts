// server/studyRecordPdf.ts
//
// B14a: what a VeritaCheck study PDF prints about the laboratory's acceptance criteria and the study's protocol deviations. It
// rides the continuation page after the director's review block (pdfReport.ts excludedAndDeterminationHTML), so page 1 and its
// signature are unchanged, and it adds no signature line. Values come from the database for the study in its own lab
// (server/labAcceptanceCriteria.ts attachCriterionOverrideForPdf, server/studyProtocolDeviations.ts attachDeviationsForPdf); a
// study with none of it prints exactly as before. The verification package prints the same deviations under each linked study
// (deviationsPackageHTML).

import { labLocalDate } from "./dateLocal";
import { deviationKindText, type DeviationRow } from "@shared/labAcceptanceCriteria";

const esc = (s: unknown) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const HEAD = "font-size:9pt;font-weight:700;color:#01696F;text-transform:uppercase;letter-spacing:0.04em;margin-bottom:4px;";
const PARA = "font-size:7.5pt;color:#28251D;line-height:1.4;margin:0 0 12px 0;";
const CELL = "padding:3px 8px;border-bottom:1px solid #E5E3DD;vertical-align:top;";
const DEVIATION_NOTE = "Recorded deviations from the study protocol. A deviation does not change the determination, and the study's minimum counts still apply.";

/**
 * Which of the laboratory's limits the study used (owner 2026-12-01: the PDF states it, so an SD limit printed as ±2 x S, or the
 * allowable total error standing in for a precision or bias limit, reads as what it is), or a value the lab's owner or an admin
 * chose under the lock, with the sentence saying what it set aside and the reason. "" when neither.
 */
function overrideHTML(study: any): string {
  const o = study?._criterionOverride;
  if (!o?.reason) {
    return study?._criterionUsed ? `
    <div style="${HEAD}">Acceptance Criterion</div>
    <p style="${PARA}">${esc(study._criterionUsed)}</p>` : "";
  }
  const day = o.at ? labLocalDate(o.at) : "";
  return `
    <div style="${HEAD}">Acceptance Criterion</div>
    <p style="${PARA}">The laboratory's acceptance criteria were locked when this study was saved. ${esc(o.labValue || "It was saved with a value other than the laboratory's.")} The value was chosen by ${esc(o.byName || "the lab's owner or an admin")}${day ? ` on ${esc(day)}` : ""}. Reason: "${esc(o.reason)}"</p>`;
}

function deviationRows(list: DeviationRow[]): string {
  return list.map((d) => `<tr>
        <td style="${CELL}font-weight:600;">${esc(deviationKindText(d))}</td>
        <td style="${CELL}">${esc(d.done_instead)}</td>
        <td style="${CELL}">${esc(d.justification)}</td>
        <td style="${CELL}white-space:nowrap;">${esc(d.recorded_by_name || "")}${d.recorded_at ? `<br>${esc(labLocalDate(d.recorded_at))}` : ""}</td>
      </tr>`).join("");
}

/** The study's protocol deviations as a short table. "" when it has none. */
function deviationsHTML(study: any): string {
  const list: DeviationRow[] = Array.isArray(study?._protocolDeviations) ? study._protocolDeviations : [];
  if (!list.length) return "";
  return `
    <div style="${HEAD}">Protocol Deviations</div>
    <p style="font-size:7.5pt;color:#28251D;line-height:1.4;margin:0 0 6px 0;">${DEVIATION_NOTE}</p>
    <table style="width:100%;border-collapse:collapse;font-size:7.5pt;color:#28251D;margin-bottom:12px;">
      <thead><tr style="background:#F0F2F5;">
        <th style="text-align:left;padding:3px 8px;">Deviation</th>
        <th style="text-align:left;padding:3px 8px;">What was done instead</th>
        <th style="text-align:left;padding:3px 8px;">Justification</th>
        <th style="text-align:left;padding:3px 8px;">Recorded</th>
      </tr></thead>
      <tbody>${deviationRows(list)}</tbody>
    </table>`;
}

/** The sections, and the page title when nothing else is on the continuation page. */
export function studyRecordSections(study: any): { html: string; title: string } | null {
  const dev = deviationsHTML(study);
  const ov = overrideHTML(study);
  if (!dev && !ov) return null;
  return { html: dev + ov, title: dev && ov ? "Protocol Deviations and Acceptance Criterion" : dev ? "Protocol Deviations" : "Acceptance Criterion" };
}

/** A linked study's deviations in the verification package (its own short section; no signature line). "" when none. */
export function deviationsPackageHTML(list: DeviationRow[], teal: string): string {
  if (!list.length) return "";
  const cell = "padding:4px 8px;border-bottom:1px solid #f0f0f0;vertical-align:top;";
  return `
    <div style="margin-top:10px;padding:12px;border:1px solid #e5e7eb;border-radius:4px">
      <div style="font-size:12px;font-weight:600;color:${teal};margin-bottom:4px">Protocol Deviations</div>
      <div style="font-size:10px;color:#6b7280;margin-bottom:6px">${DEVIATION_NOTE}</div>
      <table style="width:100%;border-collapse:collapse;font-size:11px">
        <thead><tr style="text-align:left;color:#374151"><th style="padding:4px 8px">Deviation</th><th style="padding:4px 8px">What was done instead</th><th style="padding:4px 8px">Justification</th><th style="padding:4px 8px">Recorded</th></tr></thead>
        <tbody>${list.map((d) => `<tr><td style="${cell}font-weight:600">${esc(deviationKindText(d))}</td><td style="${cell}">${esc(d.done_instead)}</td><td style="${cell}">${esc(d.justification)}</td><td style="${cell}white-space:nowrap">${esc(d.recorded_by_name || "")}${d.recorded_at ? `<br>${esc(labLocalDate(d.recorded_at))}` : ""}</td></tr>`).join("")}</tbody>
      </table>
    </div>`;
}
