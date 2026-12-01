// server/studyRecordPdf.ts
//
// B14a: what a VeritaCheck study PDF prints about the laboratory's acceptance criteria. It rides the continuation page after the
// director's review block (pdfReport.ts excludedAndDeterminationHTML), so page 1 and its signature are unchanged, and it adds no
// signature line. Values come from the study's own row (server/labAcceptanceCriteria.ts attachCriterionOverrideForPdf); a study
// with none of it prints exactly as before.

import { labLocalDate } from "./dateLocal";

const esc = (s: unknown) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const HEAD = "font-size:9pt;font-weight:700;color:#01696F;text-transform:uppercase;letter-spacing:0.04em;margin-bottom:4px;";
const PARA = "font-size:7.5pt;color:#28251D;line-height:1.4;margin:0 0 12px 0;";

/** A value chosen instead of the laboratory's locked criterion, with the reason. "" when there is none. */
function overrideHTML(study: any): string {
  const o = study?._criterionOverride;
  if (!o?.reason) return "";
  const day = o.at ? labLocalDate(o.at) : "";
  return `
    <div style="${HEAD}">Acceptance Criterion</div>
    <p style="${PARA}">The laboratory's acceptance criteria were locked when this study was saved. It was saved with a value other than the laboratory's${o.labValue ? ` (${esc(o.labValue)})` : ""}, chosen by ${esc(o.byName || "the lab's owner or an admin")}${day ? ` on ${esc(day)}` : ""}. Reason: "${esc(o.reason)}"</p>`;
}

/** The sections, and the page title when nothing else is on the continuation page. */
export function studyRecordSections(study: any): { html: string; title: string } | null {
  const ov = overrideHTML(study);
  if (!ov) return null;
  return { html: ov, title: "Acceptance Criterion" };
}
