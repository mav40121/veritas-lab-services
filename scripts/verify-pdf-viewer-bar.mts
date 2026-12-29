// scripts/verify-pdf-viewer-bar.mts
//
// The rules of the bar above every VeritaDC PDF (Michael 2026-12-28, option 1; shared/pdfViewer.ts), and the sweep that every PDF
// the app shows inline goes through client/src/components/PdfViewerFrame.tsx, so no viewer is left without the bar.
//   npx tsx scripts/verify-pdf-viewer-bar.mts
import fs from "node:fs";
import path from "node:path";
import { PDF_BLOCKED_NOTE, pdfBarButtons, pdfDownloadName } from "../shared/pdfViewer";

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const eq = (name: string, got: unknown, want: unknown) => check(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

// The line, as Michael's option 1 gave it; no em dash.
eq("N1. the line", PDF_BLOCKED_NOTE, "If the document doesn't show below, your browser's PDF settings or an add-on (such as Adobe Acrobat) may be blocking it.");
check("N2. no em dash", !PDF_BLOCKED_NOTE.includes("\u2014"));

// File names.
eq("F1. a plain title", pdfDownloadName("Made-up Glucose Procedure"), "Made-up_Glucose_Procedure.pdf");
eq("F2. punctuation and slashes become _", pdfDownloadName("ABO/Rh: Tube Method (v2)"), "ABO_Rh_Tube_Method_v2.pdf");
eq("F3. no leading or trailing _", pdfDownloadName("  [Draft] Made-up  "), "Draft_Made-up.pdf");
eq("F4. an empty title", pdfDownloadName(""), "document.pdf");
eq("F5. null", pdfDownloadName(null), "document.pdf");
eq("F6. only punctuation", pdfDownloadName("///"), "document.pdf");
check("F7. a long title is cut to 120 characters before .pdf", pdfDownloadName("A".repeat(300)) === "A".repeat(120) + ".pdf");
check("F8. no path characters can reach the name", !/[\\/:*?"<>|]/.test(pdfDownloadName('a\\b/c:d*e?f"g<h>i|j')));

// Buttons.
eq("B1. an unmarked view: both", pdfBarButtons({ marked: false }), { openTab: true, download: true });
eq("B2. a marked view (watermark or tamper warning): none", pdfBarButtons({ marked: true }), { openTab: false, download: false });
eq("B3. a page with its own Download: the tab only", pdfBarButtons({ marked: false, download: false }), { openTab: true, download: false });
eq("B4. a marked view with its own Download: still none", pdfBarButtons({ marked: true, download: false }), { openTab: false, download: false });

// The sweep: an inline PDF frame (<iframe src=...> or <object data=...>) appears nowhere in the client but PdfViewerFrame.tsx.
// srcDoc frames (a document's own HTML, sandboxed) are not PDFs and stay as they are.
const root = path.resolve(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "../client/src");
const files: string[] = [];
const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx$/.test(e.name)) files.push(p); } };
walk(root);
const offenders: string[] = [];
for (const f of files) {
  if (f.endsWith(`${path.sep}PdfViewerFrame.tsx`)) continue;
  const src = fs.readFileSync(f, "utf8").replace(/\/\/.*$/gm, "");
  for (const m of src.matchAll(/<(iframe|object)\b([^>]*)>/gs)) {
    const attrs = m[2];
    if (m[1] === "iframe" && /\bsrcDoc=/.test(attrs)) continue;
    if (/\bsrc=|\bdata=/.test(attrs)) offenders.push(`${path.relative(root, f)}: <${m[1]} ${attrs.trim().slice(0, 60)}`);
  }
}
check("S1. no inline PDF frame outside PdfViewerFrame.tsx", offenders.length === 0, offenders.join(" | "));
const surfaces = ["pages/VeritaPolicyMyPoliciesPage.tsx", "components/LinkedDcDocument.tsx", "pages/PolicySharePage.tsx", "pages/SurveyorViewPage.tsx",
  "pages/StaffPortalPage.tsx", "components/StaffApprovalsView.tsx", "components/AddendaView.tsx", "components/equipment/ApprovedDocumentDialog.tsx"];
for (const s of surfaces) {
  const src = fs.readFileSync(path.join(root, s), "utf8");
  check(`S2. ${s} shows its PDF through PdfViewerFrame, with marked set`, src.includes('from "@/components/PdfViewerFrame"') && /<PdfViewerFrame[\s\S]*?marked=/.test(src));
}
const my = fs.readFileSync(path.join(root, "pages/VeritaPolicyMyPoliciesPage.tsx"), "utf8");
check("S3. My Documents marks the bar with the watermark and the tamper flag", my.includes("marked={!!watermarkFor(viewVersion, viewArchived) || viewTampered}"));

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
