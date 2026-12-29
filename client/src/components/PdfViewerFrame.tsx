// client/src/components/PdfViewerFrame.tsx
//
// Every VeritaDC PDF shown inside the app (Michael 2026-12-28, option 1). A browser whose PDF settings or an add-on take PDFs
// over (Adobe Acrobat's add-on, or Chrome's "Download PDFs") shows "This content is blocked" where the PDF should be. Above the
// PDF a bar says so and offers the same file in a tab of its own or as a download, which those browsers still open.
// A marked view (a watermark, or the tamper warning) shows the line alone: the file carries no mark, so it isn't handed out.
// The rules are in shared/pdfViewer.ts.
//
// Below the bar, the site's own reader (components/PdfReader.tsx; Michael 2026-12-28, option 2) draws the pages in the page itself,
// so those settings and add-ons no longer block the view. Where the reader can't open a file it says so (onFail) and the
// browser's own frame shows instead, exactly as before the reader. With no browser viewer there is no browser toolbar either, so a
// marked view now offers no download at all.
//
// The line shows only on that fallback frame (Michael 2026-12-29, option 1; pdfBarContent): while the reader opens or shows the
// file it is hidden, the buttons stay as they were, and a marked view the reader shows has no bar at all.

import { useState, type CSSProperties, type ReactNode } from "react";
import { Download, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PdfReader } from "@/components/PdfReader";
import { PDF_BLOCKED_NOTE, pdfBarContent, pdfDownloadName } from "@shared/pdfViewer";

export function PdfViewerFrame({ url, title, frameClassName, frameStyle, frameTestId, marked = false, download = true, element = "iframe", fallback }: {
  /** The PDF's blob: URL, made by lib/pdfBlobs.ts objectUrlFor so the reader can read its bytes (any other URL shows in the frame). */
  url: string;
  /** The document's title: the frame's title and the download's file name. */
  title: string;
  frameClassName?: string;
  frameStyle?: CSSProperties;
  frameTestId?: string;
  /** The view carries a watermark or a tamper warning: no buttons (the line still shows on the fallback frame). */
  marked?: boolean;
  /** False where the page already has its own Download beside the document. */
  download?: boolean;
  /** "object" where the surface has always shown the PDF in an <object> (the Staff portal). */
  element?: "iframe" | "object";
  /** Inside an <object>, what shows when the browser can't. */
  fallback?: ReactNode;
}) {
  // The URL the reader couldn't open: that one shows in the browser's frame. A new document gets the reader again.
  const [frameFor, setFrameFor] = useState<string | null>(null);
  const useFrame = frameFor === url;
  // The line only on the fallback frame (hidden while the reader opens or shows the file); the buttons as before; no bar with neither.
  const show = pdfBarContent({ marked, download, mode: useFrame ? "frame" : "reader" });
  return (
    <div className="space-y-1.5 min-w-0" data-testid="pdf-viewer" data-pdf-mode={useFrame ? "frame" : "reader"}>
      {show.bar && (
      <div className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border bg-muted/40 px-3 py-1.5 text-xs${show.note ? "" : " justify-end"}`} data-testid="pdf-viewer-bar">
        {show.note && <span className="min-w-0 flex-1 basis-64 text-foreground" data-testid="pdf-viewer-note">{PDF_BLOCKED_NOTE}</span>}
        {(show.openTab || show.download) && (
          <span className="flex flex-wrap gap-2">
            {show.openTab && (
              <Button asChild size="sm" variant="outline" className="h-7">
                <a href={url} target="_blank" rel="noopener" data-testid="pdf-open-tab">
                  <ExternalLink size={12} className="mr-1" /> Open in new tab
                </a>
              </Button>
            )}
            {show.download && (
              <Button asChild size="sm" variant="outline" className="h-7">
                <a href={url} download={pdfDownloadName(title)} data-testid="pdf-download">
                  <Download size={12} className="mr-1" /> Download
                </a>
              </Button>
            )}
          </span>
        )}
      </div>
      )}
      {!useFrame ? (
        <PdfReader key={url} url={url} title={title} className={frameClassName} style={frameStyle} testId={frameTestId} onFail={() => setFrameFor(url)} />
      ) : element === "object" ? (
        <object data={url} type="application/pdf" className={frameClassName} style={frameStyle} data-testid={frameTestId}>
          {fallback}
        </object>
      ) : (
        <iframe src={url} title={title} className={frameClassName} style={frameStyle} data-testid={frameTestId} />
      )}
    </div>
  );
}
