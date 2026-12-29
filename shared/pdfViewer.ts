// shared/pdfViewer.ts
//
// The bar above every VeritaDC PDF shown in the app (client/src/components/PdfViewerFrame.tsx; Michael 2026-12-28, option 1).
// A browser whose PDF settings or an add-on (Adobe Acrobat's, or "Download PDFs" turned on) take PDFs over shows "This content
// is blocked" in place of a PDF inside a page. The bar says so and offers the same file in a tab of its own or as a download.
// It never hands out a copy the viewer marks: a view under a watermark (superseded, not approved, archived) or a tamper warning
// shows the line alone, with no buttons, because the file itself carries no mark.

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
