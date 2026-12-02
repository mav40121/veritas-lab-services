// server/studyDocx.ts
//
// B14d (2026-12-01): a VeritaCheck study report as an editable Word document, with the same content as the PDF. It is
// built from the PDF's own HTML (pdfReport.ts studyReportHtml, license band and appendix included): the page is laid
// out in the same headless browser at the PDF's text width, and its blocks, tables and runs are read off the rendered
// page into a .docx (the "docx" library the repo already uses for VeritaPolicy). Charts are drawn into the document as
// pictures of the rendered chart. Every page is headed "Exported copy. The signed record is the PDF in VeritaCheck."
// with the study id and export time; the PDF's running footer is the document's footer. The Word file carries no
// signature line of its own: the review block it shows is the PDF's, as printed.

import {
  AlignmentType, BorderStyle, Document, Footer, Header, ImageRun, Packer, PageBreak, PageNumber, Paragraph, ShadingType,
  Table, TableCell, TableRow, TextRun, VerticalAlign, WidthType,
} from "docx";
import { applyLicenseToPuppeteer, getBrowser, studyReportHtml, STUDY_PDF_FOOTER_TEMPLATE } from "./pdfReport";
import { setPdfContent } from "./pdfContent";
import { EXPORTED_COPY_LINE, exportStampText, type StudyExportMeta } from "./studyWorkbook";

// The PDF's page: US Letter, margins 14 mm top, 15 mm sides, 20 mm bottom. Text width 185.9 mm, about 703 CSS px.
const MM = 56.6929; // twips per millimetre
const PAGE_W_PX = 703;
const PX_TWIP = 15;  // 1 CSS px = 0.75 pt = 15 twips

interface Run { text?: string; br?: boolean; img?: number; w?: number; h?: number; b?: boolean; i?: boolean; u?: boolean; s?: boolean; color?: string | null; size?: number; font?: string | null; sup?: boolean }
interface Para { t: "p"; runs: Run[]; align?: string; shade?: string | null; keepNext?: boolean }
interface Cell { blocks: Block[]; colspan: number; rowspan: number; bg: string | null; w: number; vAlign: string; borders: { top: string | null; bottom: string | null; left: string | null; right: string | null } }
interface TableBlock { t: "table"; rows: { cells: Cell[] }[]; w: number; layout?: boolean }
type Block = Para | TableBlock | { t: "hr" } | { t: "pagebreak" };

// Runs in the page. Plain JavaScript (no TypeScript helpers), returned to Node as data.
const EXTRACT = String.raw`(() => {
  let imgN = 0;
  const cs = (el) => getComputedStyle(el);
  const hidden = (el) => { const s = cs(el); return s.display === "none" || s.visibility === "hidden" || s.position === "fixed"; };
  const hex = (c) => { const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/.exec(c || ""); if (!m) return null; if (m[4] !== undefined && Number(m[4]) < 0.15) return null; return [m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, "0")).join("").toUpperCase(); };
  const BLOCK = ["block", "flex", "grid", "table", "list-item", "flow-root", "table-row-group", "table-header-group", "table-footer-group", "table-caption"];
  const isImage = (el) => ["svg", "img", "canvas"].includes(el.tagName.toLowerCase());
  const bigImage = (el) => { const r = el.getBoundingClientRect(); return r.width >= 18 || r.height >= 18; };
  const isBlock = (el) => BLOCK.includes(cs(el).display) || el.tagName === "TABLE" || el.tagName === "HR" || (isImage(el) && bigImage(el) && cs(el).display === "block");
  const glyph = (el) => { const d = (el.querySelector("path") || {}).getAttribute ? el.querySelector("path").getAttribute("d") || "" : ""; return /^M3 8\.5/.test(d) ? "✓" : /^M4 4/.test(d) ? "✗" : ""; };
  const fontOf = (s) => { const f = (s.fontFamily || "").split(",")[0].replace(/["']/g, "").trim(); return /script|brush|comic/i.test(f) ? f : null; };
  const runStyle = (el) => { const s = cs(el); const deco = s.textDecorationLine || ""; return { b: Number(s.fontWeight) >= 600, i: s.fontStyle === "italic", s: deco.includes("line-through"), u: deco.includes("underline"), color: hex(s.color), size: parseFloat(s.fontSize) || 12, font: fontOf(s), upper: s.textTransform === "uppercase", sup: s.verticalAlign === "super" }; };
  const bgOf = (el) => { for (let e = el; e && e !== document.body; e = e.parentElement) { const c = hex(cs(e).backgroundColor); if (c) return c; if (e.tagName === "TD" || e.tagName === "TH") break; } return null; };
  const inline = (node, runs) => {
    for (const ch of node.childNodes) {
      if (ch.nodeType === 3) {
        let t = ch.textContent.replace(/\s+/g, " ");
        if (!t) continue;
        const st = runStyle(ch.parentElement);
        if (st.upper) t = t.toUpperCase();
        delete st.upper;
        runs.push(Object.assign({ text: t }, st));
      } else if (ch.nodeType === 1) {
        if (hidden(ch)) continue;
        const tag = ch.tagName.toLowerCase();
        if (tag === "style" || tag === "script") continue;
        if (tag === "br") { runs.push({ br: true }); continue; }
        if (isImage(ch)) {
          if (!bigImage(ch)) { const g = glyph(ch); if (g) runs.push(Object.assign({ text: g }, runStyle(ch.parentElement), { upper: undefined })); continue; }
          const r = ch.getBoundingClientRect();
          ch.setAttribute("data-docx-img", String(imgN));
          runs.push({ img: imgN++, w: r.width, h: r.height });
          continue;
        }
        if (isBlock(ch) && runs.length && !runs[runs.length - 1].br) runs.push({ br: true });
        inline(ch, runs);
      }
    }
  };
  const tidy = (runs) => {
    while (runs.length && runs[0].text !== undefined && !runs[0].text.trim()) runs.shift();
    while (runs.length && (runs[runs.length - 1].br || (runs[runs.length - 1].text !== undefined && !runs[runs.length - 1].text.trim()))) runs.pop();
    if (runs.length && runs[0].text !== undefined) runs[0].text = runs[0].text.replace(/^\s+/, "");
    if (runs.length && runs[runs.length - 1].text !== undefined) runs[runs.length - 1].text = runs[runs.length - 1].text.replace(/\s+$/, "");
    return runs;
  };
  const para = (el, runs) => ({ t: "p", runs: tidy(runs), align: cs(el).textAlign, shade: bgOf(el) });
  const breakBefore = (el) => { const s = cs(el); return s.breakBefore === "page" || s.pageBreakBefore === "always"; };
  const hasBlockChildren = (el) => Array.from(el.children).some((ch) => !hidden(ch) && (isBlock(ch) || (isImage(ch) && bigImage(ch))));
  const borderOf = (s, side) => { const w = parseFloat(s["border" + side + "Width"]); const st = s["border" + side + "Style"]; return w > 0 && st !== "none" && st !== "hidden" ? (hex(s["border" + side + "Color"]) || "D0D0D0") : null; };
  const table = (tb) => {
    const rows = [];
    for (const tr of Array.from(tb.rows)) {
      if (hidden(tr)) continue;
      const cells = [];
      for (const td of Array.from(tr.cells)) {
        if (hidden(td)) continue;
        const content = [];
        walk(td, content);
        const s = cs(td);
        cells.push({ blocks: content, colspan: td.colSpan || 1, rowspan: td.rowSpan || 1, bg: hex(s.backgroundColor) || hex(cs(tr).backgroundColor), w: td.getBoundingClientRect().width, vAlign: s.verticalAlign,
          borders: { top: borderOf(s, "Top"), bottom: borderOf(s, "Bottom"), left: borderOf(s, "Left"), right: borderOf(s, "Right") } });
      }
      if (cells.length) rows.push({ cells });
    }
    return { t: "table", rows, w: tb.getBoundingClientRect().width };
  };
  // A flex or grid row of 2 to 4 boxes laid out side by side (a label and its value, the signature and date lines, the
  // report header's two halves) becomes one borderless table row, so the boxes stay side by side with their own lines.
  const sideBySide = (el) => {
    if (!/flex|grid/.test(cs(el).display)) return null;
    const kids = Array.from(el.children).filter((c) => !hidden(c) && !["STYLE", "SCRIPT"].includes(c.tagName));
    if (kids.length < 2 || kids.length > 4 || kids.every((k) => isImage(k))) return null;
    const rs = kids.map((k) => k.getBoundingClientRect());
    if (rs.some((r) => r.width < 1 || r.height < 1)) return null;
    for (let i = 1; i < rs.length; i++) if (!(rs[i].left >= rs[i - 1].right - 2 && rs[i].top < rs[i - 1].bottom && rs[i].bottom > rs[i - 1].top)) return null;
    const cells = kids.map((k, i) => {
      const content = [];
      if (isImage(k)) { const runs = []; inline({ childNodes: [k] }, runs); content.push(para(el, runs)); }
      else if (k.tagName === "TABLE") content.push(table(k));
      else if (hasBlockChildren(k)) walk(k, content);
      else { const runs = []; inline(k, runs); const p = para(k, runs); if (p.runs.length) content.push(p); }
      const s = cs(k);
      return { blocks: content, colspan: 1, rowspan: 1, bg: hex(s.backgroundColor), w: rs[i].width, vAlign: "top", borders: { top: borderOf(s, "Top"), bottom: borderOf(s, "Bottom"), left: borderOf(s, "Left"), right: borderOf(s, "Right") } };
    });
    return { t: "table", layout: true, rows: [{ cells }], w: el.getBoundingClientRect().width };
  };
  function walk(el, out) {
    let pending = [];
    const flush = () => {
      if (!pending.length) return;
      const runs = [];
      const holder = { childNodes: pending };
      inline(holder, runs);
      const p = para(el, runs);
      if (p.runs.some((r) => r.img !== undefined || (r.text && r.text.trim()))) out.push(p);
      pending = [];
    };
    for (const ch of Array.from(el.childNodes)) {
      if (ch.nodeType === 3) { if (ch.textContent.trim() || pending.length) pending.push(ch); continue; }
      if (ch.nodeType !== 1 || hidden(ch)) continue;
      const tag = ch.tagName.toLowerCase();
      if (tag === "style" || tag === "script") continue;
      if (tag === "table") { flush(); if (breakBefore(ch)) out.push({ t: "pagebreak" }); out.push(table(ch)); continue; }
      if (tag === "hr") { flush(); out.push({ t: "hr" }); continue; }
      // A chart is a picture in the paragraph; charts side by side stay side by side.
      if (isImage(ch)) { pending.push(ch); continue; }
      if (isBlock(ch)) {
        flush();
        if (breakBefore(ch)) out.push({ t: "pagebreak" });
        const row = sideBySide(ch);
        if (row) out.push(row);
        else if (hasBlockChildren(ch)) walk(ch, out);
        else { const runs = []; inline(ch, runs); const p = para(ch, runs); if (p.runs.some((r) => r.img !== undefined || (r.text && r.text.trim()))) out.push(p); }
        continue;
      }
      pending.push(ch);
    }
    flush();
  }
  const out = [];
  walk(document.body, out);
  return { blocks: out, images: imgN, text: document.body.innerText };
})()`;

const ALIGN: Record<string, (typeof AlignmentType)[keyof typeof AlignmentType]> = { center: AlignmentType.CENTER, right: AlignmentType.RIGHT, end: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED };

function runsToDocx(runs: Run[], images: Buffer[], maxWidthPx: number): (TextRun | ImageRun)[] {
  const out: (TextRun | ImageRun)[] = [];
  for (const r of runs) {
    if (r.br) { out.push(new TextRun({ break: 1 })); continue; }
    if (r.img !== undefined) {
      const data = images[r.img];
      if (!data) continue;
      const scale = Math.min(1, maxWidthPx / Math.max(1, r.w || 1));
      out.push(new ImageRun({ type: "png", data, transformation: { width: Math.round((r.w || 1) * scale), height: Math.round((r.h || 1) * scale) } }));
      continue;
    }
    out.push(new TextRun({
      text: r.text || "", bold: r.b, italics: r.i, underline: r.u ? {} : undefined, strike: r.s, superScript: r.sup || undefined,
      color: r.color || undefined, size: Math.max(8, Math.round((r.size || 12) * 1.5)), font: r.font || "Arial",
    }));
  }
  return out;
}

function paragraphOf(p: Para, images: Buffer[], maxWidthPx: number): Paragraph {
  return new Paragraph({
    children: runsToDocx(p.runs, images, maxWidthPx),
    alignment: ALIGN[p.align || ""] ?? AlignmentType.LEFT,
    shading: p.shade && p.shade !== "FFFFFF" ? { type: ShadingType.CLEAR, color: "auto", fill: p.shade } : undefined,
    spacing: { before: 0, after: 60 },
  });
}

function tableOf(tb: TableBlock, images: Buffer[], maxWidthPx: number): Table {
  const scale = Math.min(1, maxWidthPx / Math.max(1, tb.w));
  const side = (c: string | null) => (c ? { style: BorderStyle.SINGLE, size: 4, color: c } : { style: BorderStyle.NONE, size: 0, color: "FFFFFF" });
  return new Table({
    width: { size: Math.round(tb.w * scale * PX_TWIP), type: WidthType.DXA },
    rows: tb.rows.map((row) => new TableRow({
      children: row.cells.map((c) => {
        const kids: (Paragraph | Table)[] = [];
        for (const b of c.blocks) {
          if (b.t === "p") kids.push(paragraphOf(b, images, c.w * scale));
          else if (b.t === "table") kids.push(tableOf(b, images, c.w * scale));
        }
        // Word wants every cell to end with a paragraph.
        if (!kids.length || !(kids[kids.length - 1] instanceof Paragraph)) kids.push(new Paragraph({ children: [] }));
        return new TableCell({
          children: kids, columnSpan: c.colspan > 1 ? c.colspan : undefined, rowSpan: c.rowspan > 1 ? c.rowspan : undefined,
          width: { size: Math.max(200, Math.round(c.w * scale * PX_TWIP)), type: WidthType.DXA },
          shading: c.bg && c.bg !== "FFFFFF" ? { type: ShadingType.CLEAR, color: "auto", fill: c.bg } : undefined,
          verticalAlign: c.vAlign === "middle" ? VerticalAlign.CENTER : c.vAlign === "bottom" ? VerticalAlign.BOTTOM : VerticalAlign.TOP,
          margins: { top: 30, bottom: 30, left: 60, right: 60 },
          borders: { top: side(c.borders.top), bottom: side(c.borders.bottom), left: side(c.borders.left), right: side(c.borders.right) },
        });
      }),
    })),
  });
}

/** The PDF footer's lines as text: page numbers are marked \u0001 (this page) and \u0002 (pages). */
export function footerLines(template: string): string[] {
  const t = template.replace(/<span class="pageNumber"><\/span>/g, "\u0001").replace(/<span class="totalPages"><\/span>/g, "\u0002");
  const lines: string[] = [];
  for (const m of Array.from(t.matchAll(/<div[^>]*>([^<]*(?:<(?!\/?div)[^>]*>[^<]*)*)<\/div>/g))) {
    const text = m[1].replace(/<[^>]+>/g, " ").replace(/&reg;/g, "®").replace(/&trade;/g, "™").replace(/&amp;/g, "&").replace(/&middot;/g, "·").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
    if (text) lines.push(text);
  }
  return lines;
}

export interface BuiltDocx { buffer: Buffer; htmlText: string; images: number }

/** The Word copy. results come from computeStudyResults, as the PDF's do. */
export async function buildStudyDocx(study: any, results: any, opts: { cliaNumber?: string; preferredStandards?: any; licenseCtx?: any; meta: StudyExportMeta }): Promise<BuiltDocx> {
  const html = studyReportHtml(study, results, opts.cliaNumber, opts.preferredStandards);
  const stamped = applyLicenseToPuppeteer(html, STUDY_PDF_FOOTER_TEMPLATE, opts.licenseCtx);
  const browser = await getBrowser();
  const page = await browser.newPage();
  let blocks: Block[] = [], text = "";
  const images: Buffer[] = [];
  try {
    await page.setViewport({ width: PAGE_W_PX, height: 1000, deviceScaleFactor: 2 });
    await page.emulateMediaType("print");
    await setPdfContent(page, stamped.html);
    const got = (await page.evaluate(EXTRACT)) as { blocks: Block[]; images: number; text: string };
    blocks = got.blocks; text = got.text;
    for (let i = 0; i < got.images; i++) {
      const el = await page.$(`[data-docx-img="${i}"]`);
      images.push(el ? Buffer.from(await el.screenshot({ type: "png", omitBackground: false })) : Buffer.alloc(0));
    }
  } finally {
    await page.close();
  }

  const children: (Paragraph | Table)[] = [
    new Paragraph({ children: [new TextRun({ text: EXPORTED_COPY_LINE, bold: true, color: "0A3A3D", size: 20, font: "Arial" })], spacing: { after: 40 } }),
    new Paragraph({ children: [new TextRun({ text: exportStampText(opts.meta), color: "28251D", size: 16, font: "Arial" })], spacing: { after: 160 } }),
  ];
  for (const b of blocks) {
    if (b.t === "p") children.push(paragraphOf(b, images, PAGE_W_PX));
    else if (b.t === "table") { children.push(tableOf(b, images, PAGE_W_PX)); if (!b.layout) children.push(new Paragraph({ children: [], spacing: { after: 60 } })); }
    else if (b.t === "hr") children.push(new Paragraph({ children: [], border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "D2D7DC", space: 1 } }, spacing: { after: 80 } }));
    else if (b.t === "pagebreak") children.push(new Paragraph({ children: [new PageBreak()] }));
  }

  const draft = String(study.lifecycle_state || study.lifecycleState || "") === "draft";
  const header = new Header({ children: [
    new Paragraph({ children: [new TextRun({ text: `${EXPORTED_COPY_LINE}${draft ? " DRAFT, not signed." : ""}`, bold: true, color: "0A3A3D", size: 16, font: "Arial" })] }),
    new Paragraph({ children: [new TextRun({ text: exportStampText(opts.meta), color: "646E78", size: 14, font: "Arial" })], border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: "D2D7DC", space: 1 } } }),
  ] });
  const footer = new Footer({ children: footerLines(stamped.footerTemplate).map((line) => new Paragraph({ children: line.split(/(\u0001|\u0002)/).filter(Boolean).map((part) =>
    part === "\u0001" ? new TextRun({ children: [PageNumber.CURRENT], size: 13, color: "646E78", font: "Arial" })
      : part === "\u0002" ? new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 13, color: "646E78", font: "Arial" })
      : new TextRun({ text: part, size: 13, color: "646E78", font: "Arial" })) })) });

  const doc = new Document({
    creator: "VeritaAssure", title: `VeritaCheck study ${opts.meta.studyId}: ${study.testName}`, description: `${EXPORTED_COPY_LINE} ${exportStampText(opts.meta)}`,
    styles: { default: { document: { run: { font: "Arial", size: 18 } } } },
    sections: [{
      properties: { page: { size: { width: 12240, height: 15840 }, margin: { top: Math.round(14 * MM) + 500, right: Math.round(15 * MM), bottom: Math.round(20 * MM), left: Math.round(15 * MM), header: 360, footer: 360 } } },
      headers: { default: header },
      footers: { default: footer },
      children,
    }],
  });
  return { buffer: Buffer.from(await Packer.toBuffer(doc)), htmlText: text, images: images.length };
}
