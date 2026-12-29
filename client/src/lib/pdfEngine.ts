// client/src/lib/pdfEngine.ts
//
// pdf.js for the site's own PDF reader (components/PdfReader.tsx; Michael 2026-12-28, option 2). Loaded only when a PDF is
// opened (PdfReader imports this module dynamically), so pdf.js stays out of the main bundle.
// Everything it needs comes from this site, under the CSP as it stands:
//   - the worker is a bundled same-origin asset (worker-src 'self'),
//   - pdf.js 6 runs no eval or new Function (isEvalSupported no longer exists upstream),
//   - WebAssembly is off (useWasm: false; script-src has no 'wasm-unsafe-eval'), so JPEG 2000 and JBIG2 images use pdf.js's
//     JavaScript decoders, served with the standard fonts from /pdfjs/<version>/ (vite.config.ts copies them at build).

import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import "./pdfReader.css";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const ASSETS = `/pdfjs/${pdfjs.version}/`;

export type { PDFDocumentProxy, PDFPageProxy };

/** Opens the PDF's bytes. Rejects on a file pdf.js can't open (not a PDF, damaged, password-protected). */
export async function openPdf(data: Uint8Array): Promise<PDFDocumentProxy> {
  const task = pdfjs.getDocument({
    data,
    useWasm: false,
    wasmUrl: `${ASSETS}wasm/`,
    standardFontDataUrl: `${ASSETS}standard_fonts/`,
    enableXfa: false,
  });
  // A password-protected file isn't asked for here: the reader falls back to the browser's own viewer, which asks.
  task.onPassword = () => { void task.destroy(); };
  return task.promise;
}

export interface RenderedPage {
  cancel: () => void;
  done: Promise<void>;
}

/** Draws one page into its canvas at `scale` CSS pixels per PDF point, and its selectable text into `textDiv`. */
export function renderPage(page: PDFPageProxy, canvas: HTMLCanvasElement, textDiv: HTMLDivElement, scale: number, ratio: number): RenderedPage {
  const viewport = page.getViewport({ scale });
  const cssW = Math.floor(viewport.width), cssH = Math.floor(viewport.height);
  canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
  canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  let task: RenderTask | null = page.render({ canvas, viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined });
  textDiv.replaceChildren();
  textDiv.style.setProperty("--total-scale-factor", String(scale));
  textDiv.style.setProperty("--scale-round-x", "1px");
  textDiv.style.setProperty("--scale-round-y", "1px");
  const text = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: textDiv, viewport });
  // The text layer is a help (select, Ctrl+F); a page whose text can't be read still shows.
  const textDone = text.render().catch(() => {});
  const done = task.promise.then(() => textDone).finally(() => { task = null; });
  return {
    cancel: () => { task?.cancel(); text.cancel(); },
    done,
  };
}

/** Frees a drawn page's pixels. */
export function clearPage(canvas: HTMLCanvasElement, textDiv: HTMLDivElement): void {
  canvas.width = 0;
  canvas.height = 0;
  textDiv.replaceChildren();
}
