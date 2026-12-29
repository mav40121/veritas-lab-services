// client/src/lib/pdfBlobs.ts
//
// The site's own PDF reader (components/PdfReader.tsx; Michael 2026-12-28, option 2) needs the file's bytes. A viewer hands
// PdfViewerFrame a blob: URL, and the page's CSP has no blob: in connect-src, so the reader can't fetch that URL back. Each
// viewer makes its blob: URL here instead of with URL.createObjectURL, and the reader looks the Blob up by its URL. A URL made
// any other way has no Blob here, and the reader then shows the browser's own frame, as before.
// The newest few are kept (a viewer revokes its URL when it closes; holding the Blob a little longer only costs memory).

const MAX_KEPT = 8;
const kept = new Map<string, Blob>();

/** URL.createObjectURL, and the Blob kept for the reader. */
export function objectUrlFor(blob: Blob): string {
  const url = URL.createObjectURL(blob);
  kept.set(url, blob);
  while (kept.size > MAX_KEPT) {
    const oldest = kept.keys().next().value;
    if (oldest === undefined) break;
    kept.delete(oldest);
  }
  return url;
}

/** The Blob behind a URL made by objectUrlFor, if it is still kept. */
export function blobForUrl(url: string): Blob | undefined {
  return kept.get(url);
}
