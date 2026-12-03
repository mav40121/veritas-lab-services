// ExcelJS-only license stamp helpers. Imported by both server/licenseStamp.ts
// and client/src/lib/licenseStamp.ts so the same band/About-sheet treatment
// is applied wherever a workbook is built.

import type ExcelJS from "exceljs";
import {
  AUTHOR_META,
  COPYRIGHT_BLOCK,
  LICENSE_TERMS_BLOCK,
  SAMPLE_DATA_BANNER,
  SAMPLE_DATA_FOOTER,
  normalizeLicenseContext,
  type LicenseContext,
} from "./licenseText";

const STAMP_FLAG_KEY = "__veritasLicenseStamped";
const TEAL_DARK_ARGB = "FF004F4F";
const AMBER_FILL_ARGB = "FFFFF7E0";
const AMBER_TEXT_ARGB = "FF6E4A00";
const BODY_DARK_ARGB = "FF1A1A1A";
const NOTE_GREY_ARGB = "FF777777";
// USON bake-off: sample-data band colors (teal on light-teal) for is_demo labs.
const DEMO_FILL_ARGB = "FFD7EFEF";
const DEMO_TEXT_ARGB = "FF004F4F";

// Excel's width for a column the sheet never sized, in character units.
const DEFAULT_COLUMN_WIDTH = 8.43;
// A band at least this wide (character units) is a page across: an About sheet's one column is 110.
const BAND_PAGE_WIDTH = 100;

/**
 * The columns the license band is merged across and their width together. A sheet whose own columns already make a band a
 * page across (an About sheet: one column 110 wide) keeps the band on them. Any other sheet keeps the band across at least
 * 8 columns, as before. Before 2026-12-03 every band took at least 8: on an About sheet that ran 7 columns past the page,
 * Excel wrapped the text across all 8, and the band's last words ("...no derivative works, no resale.") printed on another page.
 */
export function licenseBandSpan(ws: ExcelJS.Worksheet): { cols: number; width: number } {
  const own = Math.max(ws.columnCount || 0, 1);
  const widthOf = (n: number) => Number(ws.getColumn(n).width) || DEFAULT_COLUMN_WIDTH;
  const across = (cols: number) => { let w = 0; for (let c = 1; c <= cols; c++) w += widthOf(c); return w; };
  if (across(own) >= BAND_PAGE_WIDTH) return { cols: own, width: across(own) };
  const cols = Math.max(own, 8);
  return { cols, width: across(cols) };
}

/**
 * The band's height in points, from the width it is merged across. Excel fits about 1.07 characters of the band's 9-point
 * bold italic to a width unit; this counts 80/110 of 11/9 of a unit (0.89, the share server/excelAboutRow.ts counts for
 * 11-point prose), so a line is never undercounted. 15 points a line plus 8: on a display scaled to 125% Excel draws a set
 * height at 0.8 while the 9-point lines keep about 12 points. Never under the 30 points the band always had.
 */
export function licenseBandHeight(text: string, width: number): number {
  const perLine = Math.max(20, Math.floor(width * (11 / 9) * (80 / 110)));
  const lines = String(text || "").split(/\r?\n/).reduce((n, seg) => n + Math.max(1, Math.ceil(seg.length / perLine)), 0);
  return Math.max(30, lines * 15 + 8);
}

/**
 * Estimate a safe wrapped-cell row height in points for Calibri 11 at the
 * About-sheet column width (~110). Counts explicit newlines and floors
 * char-per-line conservatively to avoid mid-word cutoffs.
 */
function estimateWrappedHeight(
  text: string,
  charsPerLine: number = 88,
  pxPerLine: number = 16,
  minLines: number = 2,
): number {
  const segments = String(text || "").split(/\r?\n/);
  let lines = 0;
  for (const seg of segments) {
    if (seg.length === 0) {
      lines += 1;
      continue;
    }
    lines += Math.ceil(seg.length / charsPerLine);
  }
  return Math.max(minLines, lines) * pxPerLine + 4;
}

function shiftFreezePane(ws: ExcelJS.Worksheet): void {
  const views = ws.views;
  if (!Array.isArray(views) || views.length === 0) return;
  for (const v of views) {
    if (!v) continue;
    if (v.state === "frozen") {
      if (typeof v.ySplit === "number" && v.ySplit > 0) v.ySplit += 1;
      if (typeof v.topLeftCell === "string") {
        const m = v.topLeftCell.match(/^([A-Z]+)(\d+)$/);
        if (m) v.topLeftCell = `${m[1]}${parseInt(m[2], 10) + 1}`;
      }
    }
  }
}

function insertLicenseBand(ws: ExcelJS.Worksheet, ctx: LicenseContext): void {
  const { cols, width: bandWidth } = licenseBandSpan(ws);
  // USON bake-off: an is_demo lab gets a sample-data band as row 1 and the
  // license band as row 2. Insert BOTH blank rows in one splice, then fill and
  // merge each exactly once. A second spliceRows after a merge does not shift
  // the prior merge in ExcelJS, so merging row 1 twice throws "Cannot merge
  // already merged cells" -- inserting both rows up front avoids that.
  const rowsToInsert: any[] = ctx.isDemo ? [[], []] : [[]];
  ws.spliceRows(1, 0, ...rowsToInsert);

  const licenseRowIdx = ctx.isDemo ? 2 : 1;
  const licenseCell = ws.getCell(licenseRowIdx, 1);
  const bandText =
    `\u00A9 2026 Veritas Lab Services, LLC. ${ctx.productName}. All rights reserved. ` +
    `Licensed to: ${ctx.licensee} (${ctx.email}) \u00B7 Issued ${ctx.issueDate} \u00B7 ` +
    `Single-facility internal use only. No redistribution, no derivative works, no resale.`;
  licenseCell.value = bandText;
  licenseCell.font = { name: "Calibri", size: 9, italic: true, bold: true, color: { argb: AMBER_TEXT_ARGB } };
  licenseCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: AMBER_FILL_ARGB } };
  licenseCell.alignment = { wrapText: true, vertical: "middle", horizontal: "left" };
  if (cols > 1) ws.mergeCells(licenseRowIdx, 1, licenseRowIdx, cols); // a one-column band is its own cell, never a one-cell merge
  // Sized from the width the band is merged across (it guessed 16 characters a column before, too few on a narrow sheet).
  ws.getRow(licenseRowIdx).height = licenseBandHeight(bandText, bandWidth);

  if (ctx.isDemo) {
    const demoCell = ws.getCell(1, 1);
    demoCell.value = SAMPLE_DATA_BANNER;
    demoCell.font = { name: "Calibri", size: 11, bold: true, color: { argb: DEMO_TEXT_ARGB } };
    demoCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: DEMO_FILL_ARGB } };
    demoCell.alignment = { wrapText: true, vertical: "middle", horizontal: "center" };
    if (cols > 1) ws.mergeCells(1, 1, 1, cols);
    ws.getRow(1).height = 24;
  }

  // Shift the freeze pane down once per inserted row so the frozen header still
  // sits below the bands.
  shiftFreezePane(ws);
  if (ctx.isDemo) shiftFreezePane(ws);
}

/**
 * Split an Excel header/footer string into its &L / &C / &R sections.
 *
 * Excel puts every header/footer into three sections marked by &L, &C and &R.
 * Everything else (&P page number, &N page count, &"font,style", &10 size, &D)
 * is formatting INSIDE a section and must be carried through untouched.
 *
 * Two things make a naive split wrong:
 *   1. `&&` is an escaped literal ampersand. In "A && L", scanning for /&[LCR]/
 *      would match the second & followed by L and invent a section break.
 *   2. `&"Calibri,Regular"` starts with &" not &C, so the C inside the font name
 *      must not be read as a section marker.
 * Walking the string two characters at a time handles both: an `&&` consumes
 * both characters, so the second & is never examined as a marker.
 *
 * Text before any marker is Excel's center section, which is where a bare
 * string with no markers lands.
 */
function splitHeaderFooter(s: string | null | undefined): { L: string; C: string; R: string } {
  const out = { L: "", C: "", R: "" };
  const str = String(s || "");
  let section: "L" | "C" | "R" = "C";
  let i = 0;
  while (i < str.length) {
    if (str[i] === "&" && i + 1 < str.length) {
      const next = str[i + 1];
      if (next === "&") { out[section] += "&&"; i += 2; continue; }   // escaped literal &
      if (next === "L" || next === "C" || next === "R") { section = next; i += 2; continue; }
    }
    out[section] += str[i];
    i += 1;
  }
  return out;
}

function joinHeaderFooter(p: { L: string; C: string; R: string }): string {
  let s = "";
  if (p.L) s += `&L${p.L}`;
  if (p.C) s += `&C${p.C}`;
  if (p.R) s += `&R${p.R}`;
  return s;
}

/**
 * Stamp the license into a sheet's header/footer WITHOUT destroying whatever is
 * already there.
 *
 * Parking-lot #43: this used to assign `oddHeader`/`oddFooter` outright. Every
 * customer-facing export sets its own header/footer first, carrying the lab
 * name and CLIA per CLAUDE.md §6 rule 3 so identity survives cell-level
 * copy-paste. Those lines were being silently overwritten twenty lines later,
 * which meant the CLIA appeared in no header or footer of any shipped workbook
 * and the name shown was the licensee rather than the "Prepared for" lab.
 *
 * Rules, in priority order:
 *   - Sheet already has a header  -> leave it alone. It carries §6 identity, and
 *     the licensee is already stated in the row-1 band, the About sheet and the
 *     footer. Three statements is plenty; a fourth is not worth clobbering the
 *     CLIA for.
 *   - Sheet has no header         -> set the license header (prior behavior, so
 *     exports that never set one keep their band).
 *   - Sheet already has a footer  -> append the copyright line UNDER the
 *     existing left section rather than over it, and leave &C/&R (page numbers,
 *     product mark) untouched.
 *   - Sheet has no footer         -> set the license footer including page
 *     numbers (prior behavior).
 */
// Excel opens a workbook whose header or footer is longer than 255 characters (codes included) only in repair mode,
// and the repair drops it (2026-11-13: the staff list download's footer plus the appended license line came to 282
// characters with an ordinary lab name and email). Every header and footer this file writes stays within it.
export const HEADER_FOOTER_MAX = 255;

// In a header or footer, & starts a code; a literal & is written &&.
const hfText = (s: unknown) => String(s ?? "").replace(/&/g, "&&");

function setHeaderFooter(ws: ExcelJS.Worksheet, ctx: LicenseContext): void {
  ws.headerFooter = ws.headerFooter || ({} as any);
  const licensee = hfText(ctx.licensee), email = hfText(ctx.email), issued = hfText(ctx.issueDate);
  // USON bake-off: a demo lab prefixes the sample-data mark onto the left footer
  // so it rides every printed page whether or not the sheet already set a footer.
  const demoFooterPrefix = ctx.isDemo ? `${SAMPLE_DATA_FOOTER}\n` : "";
  // The license line, longest first: the first that keeps the footer within 255 characters is used. The full
  // statement (licensee and email) is always on the row-1 band and the About sheet.
  const footerLines = [
    `© 2026 Veritas Lab Services, LLC | Licensed to: ${licensee} (${email}) | Issued ${issued} | Do not redistribute`,
    `© 2026 Veritas Lab Services, LLC | Licensed to: ${licensee} | Issued ${issued} | Do not redistribute`,
    `© 2026 Veritas Lab Services, LLC | Licensed to: ${licensee}`,
    `© 2026 Veritas Lab Services, LLC`,
  ].map((line) => demoFooterPrefix + line);
  // A demo lab's sample-data mark is the one line that must ride every page, so it is the last thing to go.
  if (ctx.isDemo) footerLines.push(SAMPLE_DATA_FOOTER);
  const fits = (s: string) => s.length <= HEADER_FOOTER_MAX;

  const existingHeader = String(ws.headerFooter.oddHeader || "");
  if (!existingHeader.trim()) {
    const header = ctx.isDemo ? `&C${SAMPLE_DATA_FOOTER}&RLicensed: ${licensee}` : `&RLicensed: ${licensee}`;
    ws.headerFooter.oddHeader = fits(header) ? header : (ctx.isDemo ? `&C${SAMPLE_DATA_FOOTER}` : "&RLicensed");
  }

  const existingFooter = String(ws.headerFooter.oddFooter || "");
  if (!existingFooter.trim()) {
    const footer = footerLines.map((line) => `&L${line}&RPage &P of &N`).find(fits);
    if (footer) ws.headerFooter.oddFooter = footer;
  } else {
    const parts = splitHeaderFooter(existingFooter);
    // Newline inside a section is a real line break in Excel. Any font/size code
    // already opening the section keeps applying to the appended line. When even the
    // shortest line won't fit, the sheet's own footer (its lab identity) stays as it is.
    const footer = footerLines
      .map((line) => joinHeaderFooter({ ...parts, L: parts.L ? `${parts.L}\n${line}` : line }))
      .find(fits);
    if (footer) ws.headerFooter.oddFooter = footer;
  }

  ws.headerFooter.evenHeader = ws.headerFooter.oddHeader;
  ws.headerFooter.evenFooter = ws.headerFooter.oddFooter;
}

function ensureAboutSheet(workbook: ExcelJS.Workbook, ctx: LicenseContext): void {
  let about = workbook.getWorksheet("About");
  let startRow: number;
  if (!about) {
    about = workbook.addWorksheet("About");
    about.getColumn(1).width = 110;
    const titleCell = about.getCell(1, 1);
    titleCell.value = (workbook.properties as any)?.title || "About this workbook";
    titleCell.font = { name: "Calibri", size: 14, bold: true, color: { argb: TEAL_DARK_ARGB } };
    startRow = 3;
  } else {
    startRow = (about.rowCount || 0) + 2;
  }

  const subFont: Partial<ExcelJS.Font> = { name: "Calibri", size: 11, bold: true, color: { argb: TEAL_DARK_ARGB } };
  const bodyFont: Partial<ExcelJS.Font> = { name: "Calibri", size: 10, color: { argb: BODY_DARK_ARGB } };
  const noteFont: Partial<ExcelJS.Font> = { name: "Calibri", size: 9, italic: true, color: { argb: NOTE_GREY_ARGB } };
  const wrap: Partial<ExcelJS.Alignment> = { wrapText: true, vertical: "top", horizontal: "left" };

  const put = (rowIdx: number, value: string, font: Partial<ExcelJS.Font>, height: number) => {
    const c = about!.getCell(rowIdx, 1);
    c.value = value;
    c.font = font;
    c.alignment = wrap;
    about!.getRow(rowIdx).height = height;
  };

  // USON bake-off: a demo lab leads the About sheet with the sample-data notice
  // so anyone opening the workbook sees it before the license blocks. Shift the
  // rest of the content down two rows so the fixed offsets below stay intact.
  if (ctx.isDemo) {
    const demoCell = about!.getCell(startRow, 1);
    demoCell.value = SAMPLE_DATA_BANNER;
    demoCell.font = { name: "Calibri", size: 12, bold: true, color: { argb: DEMO_TEXT_ARGB } };
    demoCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: DEMO_FILL_ARGB } };
    demoCell.alignment = wrap;
    about!.getRow(startRow).height = 24;
    startRow += 2;
  }

  // Column 1 is width 110 in Excel column-units \u2248 ~88 chars of Calibri 11
  // before wrap. Use estimateWrappedHeight() so blocks never clip on long text.
  const licensedTo =
    `${ctx.licensee} | ${ctx.email}` +
    (ctx.plan ? ` | Plan: ${ctx.plan}` : "") +
    ` | Issued ${ctx.issueDate}`;
  const generated =
    `Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} \u00B7 ` +
    `Veritas Lab Services, LLC`;

  put(startRow,     "Copyright and license", subFont, 22);
  put(startRow + 1, COPYRIGHT_BLOCK,         bodyFont, estimateWrappedHeight(COPYRIGHT_BLOCK, 88, 16, 4));
  put(startRow + 3, "License terms",         subFont, 22);
  put(startRow + 4, LICENSE_TERMS_BLOCK,     bodyFont, estimateWrappedHeight(LICENSE_TERMS_BLOCK, 88, 16, 4));
  put(startRow + 6, "Licensed to",           subFont, 22);
  put(startRow + 7, licensedTo,              bodyFont, estimateWrappedHeight(licensedTo, 88, 16, 1));
  put(startRow + 9, generated,               noteFont, estimateWrappedHeight(generated, 88, 14, 1));
}

export function applyLicenseToExcelJSWorkbook(
  workbook: ExcelJS.Workbook,
  ctx: Partial<LicenseContext> | null | undefined,
): void {
  if (!workbook) return;
  if ((workbook as any)[STAMP_FLAG_KEY]) return;
  const norm = normalizeLicenseContext(ctx);

  const sheets = workbook.worksheets || [];
  if (sheets.length > 0) {
    // insertLicenseBand adds the sample-data band as row 1 itself when isDemo.
    insertLicenseBand(sheets[0], norm);
  }
  for (const ws of sheets) {
    setHeaderFooter(ws, norm);
  }

  ensureAboutSheet(workbook, norm);

  workbook.creator = AUTHOR_META;
  workbook.lastModifiedBy = AUTHOR_META;
  workbook.modified = new Date();

  (workbook as any)[STAMP_FLAG_KEY] = true;
}
