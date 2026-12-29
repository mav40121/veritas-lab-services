// client/src/components/PdfReader.tsx
//
// The site's own PDF reader (Michael 2026-12-28, option 2). pdf.js draws each page into a canvas inside the page, with its text
// selectable over it, so a browser setting or add-on that takes PDFs over (Adobe Acrobat's add-on, "Download PDFs") can't leave
// "This content is blocked" where the document should be. Pages are drawn as they come near the view and let go when far from it,
// so a long document doesn't draw every page up front. Fit to width, zoom, and the page count.
// PdfViewerFrame shows the browser's own frame instead whenever this can't (onFail): no bytes for the URL, pdf.js won't load,
// the file won't open (damaged, password-protected), or its first page won't draw. A document is never harder to see than before.
// The rules (zoom steps, scale, canvas size, labels) are in shared/pdfViewer.ts.

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Loader2, Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { blobForUrl } from "@/lib/pdfBlobs";
import { pdfCanvasRatio, pdfPageCountLabel, pdfPageScale, pdfZoomLabel, pdfZoomStep, PDF_ZOOM_STEPS } from "@shared/pdfViewer";
import type { PDFDocumentProxy } from "pdfjs-dist";

type Engine = typeof import("@/lib/pdfEngine");
type Size = { w: number; h: number };
const PAD = 16; // the scroll box's padding, left and right together

export function PdfReader({ url, title, className, style, testId, onFail }: {
  url: string;
  title: string;
  className?: string;
  style?: CSSProperties;
  testId?: string;
  onFail: (why: string) => void;
}) {
  const failRef = useRef(onFail);
  failRef.current = onFail;
  const [engine, setEngine] = useState<Engine | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [first, setFirst] = useState<Size | null>(null);
  const [width, setWidth] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [current, setCurrent] = useState(1);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Open the file from the Blob behind its URL (the page's CSP doesn't let it fetch a blob: URL).
  useEffect(() => {
    let alive = true;
    let opened: PDFDocumentProxy | null = null;
    const blob = blobForUrl(url);
    if (!blob) { failRef.current("no-bytes"); return; }
    (async () => {
      try {
        const eng = await import("@/lib/pdfEngine");
        const data = new Uint8Array(await blob.arrayBuffer());
        const d = await eng.openPdf(data);
        opened = d;
        if (!alive) return;
        const p1 = await d.getPage(1);
        const vp = p1.getViewport({ scale: 1 });
        if (!alive) return;
        setEngine(eng);
        setDoc(d);
        setFirst({ w: vp.width, h: vp.height });
      } catch {
        if (alive) failRef.current("open");
      }
    })();
    // Closing the loading task frees the document and its share of the worker.
    return () => { alive = false; void opened?.loadingTask.destroy(); };
  }, [url]);

  // The width pages fit to follows the box.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const read = () => setWidth(Math.max(0, el.clientWidth - PAD));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The page at the top third of the box is the current one.
  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const mark = el.scrollTop + el.clientHeight / 3;
    let n = 1;
    for (const child of Array.from(el.querySelectorAll<HTMLElement>("[data-pdf-page]"))) {
      if (child.offsetTop <= mark) n = Number(child.dataset.pdfPage) || n; else break;
    }
    setCurrent(n);
  }, []);

  const firstFail = useCallback(() => failRef.current("render"), []);
  const total = doc?.numPages ?? 0;
  const ready = !!(engine && doc && first && width > 0);
  const atMin = zoom <= PDF_ZOOM_STEPS[0], atMax = zoom >= PDF_ZOOM_STEPS[PDF_ZOOM_STEPS.length - 1];

  return (
    <div className="min-w-0 space-y-1" data-testid="pdf-reader" data-pdf-ready={ready ? "1" : "0"} data-pdf-pages={total || undefined}>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-testid="pdf-reader-toolbar">
        <span data-testid="pdf-reader-page-count">{total ? pdfPageCountLabel(current, total) : "Opening the document..."}</span>
        <span className="ml-auto flex items-center gap-1">
          <Button type="button" size="sm" variant="outline" className="h-7 w-7 p-0" onClick={() => setZoom((z) => pdfZoomStep(z, -1))} disabled={!ready || atMin} aria-label="Zoom out" data-testid="pdf-zoom-out">
            <Minus size={12} />
          </Button>
          <Button type="button" size="sm" variant="outline" className="h-7 px-2" onClick={() => setZoom(1)} disabled={!ready} data-testid="pdf-zoom-fit">
            {pdfZoomLabel(zoom)}
          </Button>
          <Button type="button" size="sm" variant="outline" className="h-7 w-7 p-0" onClick={() => setZoom((z) => pdfZoomStep(z, 1))} disabled={!ready || atMax} aria-label="Zoom in" data-testid="pdf-zoom-in">
            <Plus size={12} />
          </Button>
        </span>
      </div>
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className={cn(className, "relative overflow-auto bg-muted px-2 py-2")}
        style={style}
        data-testid={testId}
        role="document"
        aria-label={title}
        tabIndex={0}
      >
        {!ready && (
          <div className="flex h-full min-h-32 items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 size={14} className="animate-spin" /> Opening the document...
          </div>
        )}
        {ready && engine && doc && first &&
          Array.from({ length: total }, (_, i) => (
            <PdfPage key={i + 1} engine={engine} doc={doc} n={i + 1} guess={first} width={width} zoom={zoom} root={scrollRef} onFirstFail={firstFail} />
          ))}
      </div>
    </div>
  );
}

function PdfPage({ engine, doc, n, guess, width, zoom, root, onFirstFail }: {
  engine: Engine;
  doc: PDFDocumentProxy;
  n: number;
  guess: Size;
  width: number;
  zoom: number;
  root: React.RefObject<HTMLDivElement | null>;
  onFirstFail: () => void;
}) {
  const [size, setSize] = useState<Size>(guess);
  const [near, setNear] = useState(n === 1);
  const [drawn, setDrawn] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const scale = pdfPageScale(width, size.w, zoom);

  // Near the view (a screen and a half either way): draw. Far from it: let the pixels go.
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => setNear(entries.some((e) => e.isIntersecting)), { root: root.current, rootMargin: "150% 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);

  useEffect(() => {
    const canvas = canvasRef.current, text = textRef.current;
    if (!canvas || !text) return;
    if (!near) { engine.clearPage(canvas, text); setDrawn(false); return; }
    let cancelled = false;
    let job: { cancel: () => void } | null = null;
    doc.getPage(n).then((page) => {
      if (cancelled) return;
      const vp = page.getViewport({ scale: 1 });
      if (Math.abs(vp.width - size.w) > 0.5 || Math.abs(vp.height - size.h) > 0.5) { setSize({ w: vp.width, h: vp.height }); return; }
      const s = pdfPageScale(width, vp.width, zoom);
      const ratio = pdfCanvasRatio(vp.width * s, vp.height * s, window.devicePixelRatio || 1);
      const r = engine.renderPage(page, canvas, text, s, ratio);
      job = r;
      r.done.then(() => { if (!cancelled) setDrawn(true); }).catch((err: unknown) => {
        const name = (err as { name?: string })?.name;
        if (!cancelled && name !== "RenderingCancelledException" && n === 1) onFirstFail();
      });
    }).catch(() => { if (!cancelled && n === 1) onFirstFail(); });
    return () => { cancelled = true; job?.cancel(); };
  }, [near, width, zoom, size.w, size.h, doc, engine, n, onFirstFail]);

  return (
    <div
      ref={boxRef}
      className="vls-pdf-page relative mx-auto mb-2 bg-white shadow-sm"
      style={{ width: Math.floor(size.w * scale), height: Math.floor(size.h * scale) }}
      data-pdf-page={n}
      data-pdf-drawn={drawn ? "1" : "0"}
    >
      <canvas ref={canvasRef} className="absolute left-0 top-0 block" data-testid="pdf-reader-canvas" />
      <div ref={textRef} className="textLayer" />
    </div>
  );
}
