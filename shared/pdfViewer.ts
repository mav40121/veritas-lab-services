// shared/pdfViewer.ts
//
// The bar above every VeritaDC PDF shown in the app (client/src/components/PdfViewerFrame.tsx; Michael 2026-12-28, option 1).
// A browser whose PDF settings or an add-on (Adobe Acrobat's, or "Download PDFs" turned on) take PDFs over shows "This content
// is blocked" in place of a PDF inside a page. The bar says so and offers the same file in a tab of its own or as a download.
// It never hands out a copy the viewer marks: a view under a watermark (superseded, not approved, archived) or a tamper warning
// shows the line alone, with no buttons, because the file itself carries no mark.
// Since the site's own reader (option 2), the line shows only when the viewer has fallen back to the browser's frame (pdfBarContent,
// Michael 2026-12-29, option 1): reader, buttons only; fallback, line and buttons; marked reader, no bar; marked fallback, the line.

export const PDF_BLOCKED_NOTE =
  "If the document doesn't show below, your browser's PDF settings or an add-on (such as Adobe Acrobat) may be blocking it.";

/** The download's file name: the document's title in letters, digits, "-" and "_", then .pdf. */
export function pdfDownloadName(title: string | null | undefined): string {
  const base = String(title ?? "")
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 120)
    .replace(/_+$/g, "");
  return `${base || "document"}.pdf`;
}

/** Which buttons the bar shows. A marked or tampered view shows none; a surface with its own Download shows only the tab. */
export function pdfBarButtons(opts: { marked: boolean; download?: boolean }): { openTab: boolean; download: boolean } {
  if (opts.marked) return { openTab: false, download: false };
  return { openTab: true, download: opts.download !== false };
}

/** How the viewer is showing the PDF: the site's own reader (also while it is still opening the file), or the browser's frame
 *  after the reader couldn't open it. */
export type PdfViewMode = "reader" | "frame";

/** What the bar shows (Michael 2026-12-29, option 1). The line is about the browser's own frame being blocked, so it shows only
 *  once the viewer has fallen back to that frame; while the reader opens or shows the file it is hidden, so it never flickers on
 *  and off (hidden, then shown at most once, on the fallback). The buttons follow pdfBarButtons, unchanged. With neither, no bar. */
export function pdfBarContent(opts: { marked: boolean; download?: boolean; mode: PdfViewMode }): { note: boolean; openTab: boolean; download: boolean; bar: boolean } {
  const b = pdfBarButtons(opts);
  const note = opts.mode === "frame";
  return { note, openTab: b.openTab, download: b.download, bar: note || b.openTab || b.download };
}

// ---- The site's own PDF reader (Michael 2026-12-28, option 2; client/src/components/PdfReader.tsx) ----
// pdf.js draws each page in the page itself, so no browser setting or add-on can take the PDF over. These are its plain rules.

/** Zoom steps, as a share of "fit to width" (1). */
export const PDF_ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;

/** The next zoom step in or out from the current one; stays at the ends. */
export function pdfZoomStep(current: number, dir: 1 | -1): number {
  const steps = PDF_ZOOM_STEPS as readonly number[];
  if (dir > 0) return steps.find((s) => s > current + 1e-9) ?? steps[steps.length - 1];
  return [...steps].reverse().find((s) => s < current - 1e-9) ?? steps[0];
}

/** What the zoom reads: "Fit width" at 1, else a percent of fit width. */
export function pdfZoomLabel(zoom: number): string {
  return Math.abs(zoom - 1) < 1e-9 ? "Fit width" : `${Math.round(zoom * 100)}%`;
}

/** CSS pixels per PDF point so the page fills the width it is given, times the zoom. Never 0 or negative. */
export function pdfPageScale(availableWidth: number, pageWidthPts: number, zoom: number): number {
  if (!(availableWidth > 0) || !(pageWidthPts > 0)) return 1;
  return Math.max(0.1, (availableWidth / pageWidthPts) * (zoom > 0 ? zoom : 1));
}

/** Device pixels per CSS pixel for a page's canvas, lowered so one canvas stays under maxPixels (browsers fail on huge canvases). */
export function pdfCanvasRatio(cssWidth: number, cssHeight: number, devicePixelRatio: number, maxPixels = 16_000_000): number {
  const dpr = devicePixelRatio > 0 ? devicePixelRatio : 1;
  const area = cssWidth * cssHeight * dpr * dpr;
  if (!(area > 0) || area <= maxPixels) return dpr;
  return Math.max(0.25, dpr * Math.sqrt(maxPixels / area));
}

/** "Page 3 of 12", or "1 page". */
export function pdfPageCountLabel(current: number, total: number): string {
  if (total <= 1) return "1 page";
  return `Page ${Math.min(Math.max(1, current), total)} of ${total}`;
}
