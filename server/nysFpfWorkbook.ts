// server/nysFpfWorkbook.ts
//
// Fills New York's own Facility Personnel Form workbook in place (NYS CLEP PR 4, Michael 2026-12-18, Q78 = 1). NYS rejects an FPF
// whose format was altered ("Do not alter the form (e.g., format, font, etc.)"), and the form's dropdowns are 8 x14 data
// validations that ExcelJS and openpyxl drop when they save a workbook. So this never loads or saves the workbook through a
// spreadsheet library: it opens NYS's original (server/data/NYSFPF02102023.xlsx, as downloaded from wadsworth.org 2026-12-18)
// with jszip, keeps every zip part as it is (jszip reuses an unchanged part's compressed bytes), and rewrites only
// xl/worksheets/sheet6.xml, the "FPF" sheet. In that sheet it replaces the empty value of the existing styled cells
// (<c r="A16" s="8"/>) with an inline string or a number, keeping each cell's s= style. The working reference for this technique
// is Lab\Regulatory\NYS\FPF\build_fpf_sample.py, whose sample Excel opens cleanly.
//
// Rows 16 to 34 are NYS's pre-styled entry rows. For more people, row 34's <row> element is copied (same styles) for rows 35 on,
// its r attributes renumbered, and the sheet's <dimension> updated; the validations' ranges already run to row 1048576.
// Columns U to W are the grey CLEP Review cells, for the surveyor only, and are never written. The header gets the lab's name
// (A3) and "CLIA <number>" (A4); the PFI, consultant and survey date are left for the lab.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fpfExcelSerial, fpfYearsCell, cleanFpfText } from "@shared/nysFpf";

export const NYS_FPF_TEMPLATE_NAME = "NYSFPF02102023.xlsx";
/** SHA-256 of NYS's original as bundled; the builder refuses any other file so a swapped template can't go out as NYS's form. */
export const NYS_FPF_TEMPLATE_SHA256 = "36f2c6e077fcd28e565d298ca0ef5e29fff27daeed60b0b8411e6e824c23bc38";
export const NYS_FPF_SHEET_PART = "xl/worksheets/sheet6.xml";
export const NYS_FPF_FIRST_ROW = 16;
export const NYS_FPF_LAST_STYLED_ROW = 34;
/** The columns a row fills, A to T. U, V and W (CLEP Review) are the surveyor's. */
export const NYS_FPF_WRITABLE_COLUMNS = "ABCDEFGHIJKLMNOPQRST".split("");

/** One person's row as it goes on the form, already ordered and defaulted. */
export interface NysFpfCells {
  last_name: string;
  first_name: string;
  degree: string | null;
  major: string | null;
  degree_year: number | null;
  education_location: string | null;
  years_experience: string | null;
  fpf_job_title: string | null;
  department: string;
  supervisory: string;
  shift_wd_day: 0 | 1;
  shift_wd_evening: 0 | 1;
  shift_wd_night: 0 | 1;
  shift_we_day: 0 | 1;
  shift_we_evening: 0 | 1;
  shift_we_night: 0 | 1;
  employment_hours: string | null;
  hire_date: string | null;
  nys_license_number: string;
  nys_license_type: string;
}

/** Where NYS's original sits: next to the built server (dist/data) or in the repo (server/data). */
export function nysFpfTemplatePath(): string {
  const found = [
    path.resolve(process.cwd(), "dist", "data", NYS_FPF_TEMPLATE_NAME),
    path.resolve(process.cwd(), "server", "data", NYS_FPF_TEMPLATE_NAME),
  ].find((p) => fs.existsSync(p));
  if (!found) throw new Error(`NYS FPF template not found (server/data/${NYS_FPF_TEMPLATE_NAME})`);
  return found;
}

export function readNysFpfTemplate(): Buffer {
  const bytes = fs.readFileSync(nysFpfTemplatePath());
  const sha = createHash("sha256").update(bytes).digest("hex");
  if (sha !== NYS_FPF_TEMPLATE_SHA256) throw new Error(`NYS FPF template is not NYS's original (sha256 ${sha})`);
  return bytes;
}

/** XML 1.0 text: escaped, with characters XML can't hold dropped (Excel opens such a file only in repair mode). */
export function xmlText(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

const DATE_CODE = /(^|[^"\\])[dmy]/i;

/** For each cellXfs index, whether its number format shows a date (built-in 14 to 22, or a custom code with d, m or y). */
export function dateStyles(stylesXml: string): boolean[] {
  const custom = new Map<number, string>();
  for (const m of stylesXml.matchAll(/<numFmt numFmtId="(\d+)" formatCode="([^"]*)"/g)) custom.set(Number(m[1]), m[2]);
  const cellXfs = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)?.[1] ?? "";
  return Array.from(cellXfs.matchAll(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g)).map((m) => {
    const id = Number(/numFmtId="(\d+)"/.exec(m[0])?.[1] ?? 0);
    if (id >= 14 && id <= 22) return true;
    const code = custom.get(id);
    return !!code && DATE_CODE.test(code.replace(/\[[^\]]*\]/g, ""));
  });
}

/** Copies row 34 for rows 35 to lastRow, renumbered, inserted right after it; and sets the sheet's dimension. */
export function extendFpfRows(xml: string, lastRow: number): string {
  let out = xml;
  if (lastRow > NYS_FPF_LAST_STYLED_ROW) {
    const re = new RegExp(`<row r="${NYS_FPF_LAST_STYLED_ROW}"[^>]*>[\\s\\S]*?</row>`);
    const m = re.exec(out);
    if (!m) throw new Error(`FPF sheet has no row ${NYS_FPF_LAST_STYLED_ROW} to copy`);
    const template = m[0];
    const copies: string[] = [];
    for (let r = NYS_FPF_LAST_STYLED_ROW + 1; r <= lastRow; r++) {
      copies.push(template
        .replace(`<row r="${NYS_FPF_LAST_STYLED_ROW}"`, `<row r="${r}"`)
        .replace(new RegExp(`(<c r="[A-Z]+)${NYS_FPF_LAST_STYLED_ROW}"`, "g"), `$1${r}"`));
    }
    out = out.slice(0, m.index + template.length) + copies.join("") + out.slice(m.index + template.length);
  }
  const dimRow = Math.max(lastRow, NYS_FPF_LAST_STYLED_ROW);
  out = out.replace(/<dimension ref="A1:W\d+"\/>/, `<dimension ref="A1:W${dimRow}"/>`);
  if (!out.includes(`<dimension ref="A1:W${dimRow}"/>`)) throw new Error("FPF sheet's dimension isn't where NYS's form has it");
  return out;
}

/** Puts a value in the existing empty styled cell, keeping its style. Refuses a cell that isn't there or isn't empty. */
function putCell(xml: string, ref: string, value: string | number, dateStyle?: (style: number) => boolean): string {
  const m = new RegExp(`<c r="${ref}"( s="(\\d+)")?\\s*/>`).exec(xml);
  if (!m) throw new Error(`FPF sheet has no empty cell ${ref} to fill`);
  const style = m[1] ?? "";
  let cell: string;
  if (typeof value === "number") {
    if (dateStyle && !dateStyle(Number(m[2]))) throw new Error(`FPF cell ${ref} isn't date-formatted`);
    cell = `<c r="${ref}"${style}><v>${value}</v></c>`;
  } else {
    cell = `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
  }
  return xml.slice(0, m.index) + cell + xml.slice(m.index + m[0].length);
}

/** The FPF sheet with the header and every row filled. Exported for the tests. */
export function fillFpfSheet(sheetXml: string, stylesXml: string, input: { labName: string; clia: string; rows: NysFpfCells[] }): string {
  const dates = dateStyles(stylesXml);
  const isDate = (s: number) => !!dates[s];
  const lastRow = NYS_FPF_FIRST_ROW + input.rows.length - 1;
  let xml = extendFpfRows(sheetXml, lastRow);
  const put = (ref: string, v: string | number | null | undefined, date = false) => {
    if (v === null || v === undefined || v === "") return;
    if (!NYS_FPF_WRITABLE_COLUMNS.includes(ref.replace(/\d+$/, "")) && !/^A[34]$/.test(ref)) throw new Error(`FPF cell ${ref} is not the lab's to fill`);
    xml = putCell(xml, ref, v, date ? isDate : undefined);
  };
  put("A3", cleanFpfText(input.labName));
  const clia = cleanFpfText(input.clia);
  if (clia) put("A4", `CLIA ${clia}`);
  input.rows.forEach((p, i) => {
    const r = NYS_FPF_FIRST_ROW + i;
    put(`A${r}`, cleanFpfText(p.last_name));
    put(`B${r}`, cleanFpfText(p.first_name));
    put(`C${r}`, p.degree);
    put(`D${r}`, p.major);
    put(`E${r}`, p.degree_year);
    put(`F${r}`, p.education_location);
    put(`G${r}`, fpfYearsCell(p.years_experience));
    put(`H${r}`, p.fpf_job_title);
    put(`I${r}`, p.department);
    put(`J${r}`, p.supervisory);
    put(`K${r}`, p.shift_wd_day ? "X" : null);
    put(`L${r}`, p.shift_wd_evening ? "X" : null);
    put(`M${r}`, p.shift_wd_night ? "X" : null);
    put(`N${r}`, p.shift_we_day ? "X" : null);
    put(`O${r}`, p.shift_we_evening ? "X" : null);
    put(`P${r}`, p.shift_we_night ? "X" : null);
    put(`Q${r}`, p.employment_hours);
    const serial = fpfExcelSerial(p.hire_date);
    if (serial !== null) put(`R${r}`, serial, true);
    else put(`R${r}`, p.hire_date ? cleanFpfText(p.hire_date) : null);
    put(`S${r}`, p.nys_license_number);
    put(`T${r}`, p.nys_license_type);
  });
  return xml;
}

/**
 * NYS's workbook with the FPF sheet filled. Every other zip part goes out exactly as NYS made it, in the same order. The
 * workbook must still name "FPF" as the sheet at xl/worksheets/sheet6.xml, or this refuses.
 */
export async function buildNysFpfWorkbook(input: { labName: string; clia: string; rows: NysFpfCells[] }, template: Buffer = readNysFpfTemplate()): Promise<Buffer> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(template);
  const workbook = await zip.file("xl/workbook.xml")?.async("string");
  const rels = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
  const rid = workbook ? /<sheet name="FPF" sheetId="\d+" r:id="(rId\d+)"\/>/.exec(workbook)?.[1] : null;
  const target = rid && rels ? new RegExp(`<Relationship Id="${rid}" Type="[^"]+/worksheet" Target="([^"]+)"/>`).exec(rels)?.[1] : null;
  if (target !== "worksheets/sheet6.xml") throw new Error("NYS FPF template: the FPF sheet isn't xl/worksheets/sheet6.xml");
  const entry = zip.file(NYS_FPF_SHEET_PART)!;
  const sheet = await entry.async("string");
  const styles = await zip.file("xl/styles.xml")!.async("string");
  // Replaced where it stands, with its own date and attributes; createFolders false, or jszip adds "xl/" and "xl/worksheets/"
  // entries NYS's file doesn't have.
  zip.file(NYS_FPF_SHEET_PART, fillFpfSheet(sheet, styles, input), {
    createFolders: false, date: entry.date, dosPermissions: (entry as any).dosPermissions ?? null, unixPermissions: (entry as any).unixPermissions ?? null,
  });
  const names = Object.keys(zip.files);
  if (names.some((n) => zip.files[n].dir)) throw new Error("NYS FPF: the workbook gained a folder entry");
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
}
