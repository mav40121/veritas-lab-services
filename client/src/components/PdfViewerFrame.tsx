// client/src/components/PdfViewerFrame.tsx
//
// Every VeritaDC PDF shown inside the app (Michael 2026-12-28, option 1). A browser whose PDF settings or an add-on take PDFs
// over (Adobe Acrobat's add-on, or Chrome's "Download PDFs") shows "This content is blocked" where the PDF should be. Above the
// PDF a bar says so and offers the same file in a tab of its own or as a download, which those browsers still open.
// A marked view (a watermark, or the tamper warning) shows the line alone: the file carries no mark, so it isn't handed out.
// The rules are in shared/pdfViewer.ts.

import type { CSSProperties, ReactNode } from "react";
import { Download, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PDF_BLOCKED_NOTE, pdfBarButtons, pdfDownloadName } from "@shared/pdfViewer";

export function PdfViewerFrame({ url, title, frameClassName, frameStyle, frameTestId, marked = false, download = true, element = "iframe", fallback }: {
  /** The PDF's blob: URL. */
  url: string;
  /** The document's title: the frame's title and the download's file name. */
  title: string;
  frameClassName?: string;
  frameStyle?: CSSProperties;
  frameTestId?: string;
  /** The view carries a watermark or a tamper warning: the bar shows the line and no buttons. */
  marked?: boolean;
  /** False where the page already has its own Download beside the document. */
  download?: boolean;
  /** "object" where the surface has always shown the PDF in an <object> (the Staff portal). */
  element?: "iframe" | "object";
  /** Inside an <object>, what shows when the browser can't. */
  fallback?: ReactNode;
}) {
  const buttons = pdfBarButtons({ marked, download });
  return (
    <div className="space-y-1.5 min-w-0" data-testid="pdf-viewer">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border bg-muted/40 px-3 py-1.5 text-xs" data-testid="pdf-viewer-bar">
        <span className="min-w-0 flex-1 basis-64 text-foreground" data-testid="pdf-viewer-note">{PDF_BLOCKED_NOTE}</span>
        {(buttons.openTab || buttons.download) && (
          <span className="flex flex-wrap gap-2">
            {buttons.openTab && (
              <Button asChild size="sm" variant="outline" className="h-7">
                <a href={url} target="_blank" rel="noopener" data-testid="pdf-open-tab">
                  <ExternalLink size={12} className="mr-1" /> Open in new tab
                </a>
              </Button>
            )}
            {buttons.download && (
              <Button asChild size="sm" variant="outline" className="h-7">
                <a href={url} download={pdfDownloadName(title)} data-testid="pdf-download">
                  <Download size={12} className="mr-1" /> Download
                </a>
              </Button>
            )}
          </span>
        )}
      </div>
      {element === "object" ? (
        <object data={url} type="application/pdf" className={frameClassName} style={frameStyle} data-testid={frameTestId}>
          {fallback}
        </object>
      ) : (
        <iframe src={url} title={title} className={frameClassName} style={frameStyle} data-testid={frameTestId} />
      )}
    </div>
  );
}
