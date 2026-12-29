// scripts/verify-pdf-viewer-bar.mts
//
// The rules of the bar above every VeritaDC PDF (Michael 2026-12-28, option 1; shared/pdfViewer.ts), and the sweep that every PDF
// the app shows inline goes through client/src/components/PdfViewerFrame.tsx, so no viewer is left without the bar.
//   npx tsx scripts/verify-pdf-viewer-bar.mts
import fs from "node:fs";
import path from "node:path";
import { PDF_BLOCKED_NOTE, pdfBarButtons, pdfBarContent, pdfDownloadName, PDF_ZOOM_STEPS, pdfZoomStep, pdfZoomLabel, pdfPageScale, pdfCanvasRatio, pdfPageCountLabel } from "../shared/pdfViewer";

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

// What the bar shows (Michael 2026-12-29, option 1): the line only on the fallback frame; the buttons as pdfBarButtons; no bar with neither.
eq("L1. reader mode: buttons, no line", pdfBarContent({ marked: false, mode: "reader" }), { note: false, openTab: true, download: true, bar: true });
eq("L2. fallback frame (a file the reader can't open): line and buttons", pdfBarContent({ marked: false, mode: "frame" }), { note: true, openTab: true, download: true, bar: true });
eq("L3. a marked view the reader shows: nothing (no bar)", pdfBarContent({ marked: true, mode: "reader" }), { note: false, openTab: false, download: false, bar: false });
eq("L4. a marked view on the fallback frame: the line, no buttons", pdfBarContent({ marked: true, mode: "frame" }), { note: true, openTab: false, download: false, bar: true });
eq("L5. reader mode on a page with its own Download: the tab only, no line", pdfBarContent({ marked: false, download: false, mode: "reader" }), { note: false, openTab: true, download: false, bar: true });
eq("L6. fallback on a page with its own Download: line and the tab", pdfBarContent({ marked: false, download: false, mode: "frame" }), { note: true, openTab: true, download: false, bar: true });
// Buttons never differ between the two modes (the line is the only change).
for (const marked of [false, true]) for (const download of [true, false]) {
  const r = pdfBarContent({ marked, download, mode: "reader" }), f = pdfBarContent({ marked, download, mode: "frame" }), b = pdfBarButtons({ marked, download });
  check(`L7. buttons unchanged by the mode (marked ${marked}, download ${download})`, r.openTab === b.openTab && f.openTab === b.openTab && r.download === b.download && f.download === b.download);
}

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

// ---- The site's own reader (Michael 2026-12-28, option 2; client/src/components/PdfReader.tsx) ----
// Zoom, scale, canvas size and labels.
eq("R1. zoom steps", [...PDF_ZOOM_STEPS], [0.5, 0.75, 1, 1.25, 1.5, 2, 3]);
eq("R2. zoom in from fit width", pdfZoomStep(1, 1), 1.25);
eq("R3. zoom out from fit width", pdfZoomStep(1, -1), 0.75);
eq("R4. zoom in stays at the top", pdfZoomStep(3, 1), 3);
eq("R5. zoom out stays at the bottom", pdfZoomStep(0.5, -1), 0.5);
eq("R6. zoom from between steps goes to the next one", [pdfZoomStep(1.1, 1), pdfZoomStep(1.1, -1)], [1.25, 1]);
eq("R7. zoom labels", [pdfZoomLabel(1), pdfZoomLabel(1.25), pdfZoomLabel(0.5)], ["Fit width", "125%", "50%"]);
eq("R8. fit width: a Letter page (612 pt) in 918 px", pdfPageScale(918, 612, 1), 1.5);
eq("R9. zoom multiplies fit width", pdfPageScale(918, 612, 2), 3);
eq("R10. no width yet, or no page width: scale 1", [pdfPageScale(0, 612, 1), pdfPageScale(900, 0, 1)], [1, 1]);
check("R11. a tiny box never gives scale 0", pdfPageScale(1, 612, 0.5) >= 0.1);
eq("R12. canvas ratio: a normal page keeps the screen's ratio", pdfCanvasRatio(918, 1188, 2), 2);
check("R13. canvas ratio: a huge page is held under 16 million pixels", (() => { const r = pdfCanvasRatio(2754, 3564, 2); return 2754 * 3564 * r * r <= 16_000_000 + 1 && r < 2; })());
eq("R14. canvas ratio: a missing screen ratio reads 1", pdfCanvasRatio(100, 100, 0), 1);
eq("R15. page count labels", [pdfPageCountLabel(1, 1), pdfPageCountLabel(3, 12), pdfPageCountLabel(0, 12), pdfPageCountLabel(40, 12)], ["1 page", "Page 3 of 12", "Page 1 of 12", "Page 12 of 12"]);

// The reader is used everywhere the bar is, and falls back to the frame.
const frameSrc = fs.readFileSync(path.join(root, "components/PdfViewerFrame.tsx"), "utf8");
check("R16. PdfViewerFrame draws the reader, keyed by the URL", /<PdfReader key=\{url\}/.test(frameSrc));
check("R17. PdfViewerFrame falls back to the frame (iframe and object) for a URL the reader couldn't open", /onFail=\{\(\) => setFrameFor\(url\)\}/.test(frameSrc) && /<iframe src=\{url\}/.test(frameSrc) && /<object data=\{url\}/.test(frameSrc));
check("R18. the bar's buttons and line come before the reader (unchanged rule)", frameSrc.indexOf("pdf-viewer-bar") < frameSrc.indexOf("<PdfReader"));
check("R18a. the bar reads pdfBarContent with the viewer's own mode", /pdfBarContent\(\{ marked, download, mode: useFrame \? "frame" : "reader" \}\)/.test(frameSrc));
check("R18b. the line is drawn only when pdfBarContent says so, and the bar only when it has something", /\{show\.note && <span[^>]*data-testid="pdf-viewer-note"/.test(frameSrc) && /\{show\.bar && \(/.test(frameSrc));
// Every surface makes its URL with objectUrlFor, so the reader can read the bytes (the page's CSP has no blob: in connect-src).
for (const s of surfaces) {
  const src = fs.readFileSync(path.join(root, s), "utf8");
  check(`R19. ${s} makes its PDF's URL with objectUrlFor`, src.includes('from "@/lib/pdfBlobs"') && /objectUrlFor\(/.test(src));
}
// pdf.js loads only when a PDF opens: nothing imports pdfjs-dist or the engine statically but the engine itself (types aside).
const walkTs = (d: string, out: string[] = []): string[] => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walkTs(p, out); else if (/\.ts$/.test(e.name) && !e.name.endsWith(".d.ts")) out.push(p); } return out; };
const staticPdfjs: string[] = [];
for (const f of [...files, ...walkTs(root)]) {
  if (f.endsWith(`${path.sep}pdfEngine.ts`)) continue;
  const src = fs.readFileSync(f, "utf8");
  for (const m of src.matchAll(/^\s*import\s+(?!type\b)[^;]*?from\s+["']([^"']+)["']/gm)) {
    if (/^pdfjs-dist/.test(m[1]) || /lib\/pdfEngine$/.test(m[1])) staticPdfjs.push(`${path.relative(root, f)}: ${m[1]}`);
  }
}
check("R20. pdf.js and the engine are imported statically nowhere but the engine", staticPdfjs.length === 0, staticPdfjs.join(" | "));
const reader = fs.readFileSync(path.join(root, "components/PdfReader.tsx"), "utf8");
check("R21. the reader loads the engine with a dynamic import", reader.includes('await import("@/lib/pdfEngine")'));
const engine = fs.readFileSync(path.join(root, "lib/pdfEngine.ts"), "utf8");
check("R22. WebAssembly off (the CSP has no 'wasm-unsafe-eval')", /useWasm:\s*false/.test(engine));
check("R23. the worker is a bundled same-origin asset", engine.includes('from "pdfjs-dist/build/pdf.worker.min.mjs?url"') && engine.includes("GlobalWorkerOptions.workerSrc = workerUrl"));
check("R24. no outside host in the engine (no CDN)", !/https?:\/\//.test(engine.replace(/\/\/.*$/gm, "")));
check("R25. the decoders and fonts come from this site's /pdfjs/<version>/", engine.includes("`/pdfjs/${pdfjs.version}/`"));
const pdfjsBuild = path.resolve(root, "../../node_modules/pdfjs-dist/build");
if (fs.existsSync(pdfjsBuild)) {
  const lib = fs.readFileSync(path.join(pdfjsBuild, "pdf.mjs"), "utf8"), worker = fs.readFileSync(path.join(pdfjsBuild, "pdf.worker.mjs"), "utf8");
  check("R26. pdf.js runs no eval or new Function (script-src has no 'unsafe-eval')", !/new Function\(|\beval\(/.test(lib) && !/new Function\(|\beval\(/.test(worker));
}

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
