// scripts/verify-about-row-height.mts
//
// Receipt for server/excelAboutRow.ts aboutRowHeight (2026-12-03), the one rule for an About-sheet paragraph row's height.
// Every workbook builder used to size its About rows on its own guess of 88 to 100 characters a line in a 110-wide Calibri 11
// column, and Excel wraps that at about 80, so a paragraph's last line was cut off when the workbook was opened. Cases:
//   1. the helper's numbers on known texts: one line, a full line, one character over, typed line breaks, a two-line minimum
//   2. a row is never shorter than any builder's old guess made it (lengths 0 to 3000, divisors 88, 92, 95 and 100, minimum
//      one or two lines), and always has room for the lines Excel wraps the text into
//   3. no other code works out a row height from a text length (server, shared, client): a new builder uses the helper
//   4. each builder switched here still calls it
//   5. the license stamp's band (shared/licenseExceljs.ts): on an About sheet it stays on the sheet's own page-wide column,
//      so its last words print on the first page (it was merged across 8 columns and its tail printed on page 2); a data
//      sheet keeps a band across at least 8 columns; its height has room for every line it wraps into at 125% scaling
// Run: npx tsx scripts/verify-about-row-height.mts
import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { aboutRowHeight, ABOUT_CHARS_PER_LINE } from "../server/excelAboutRow";
import { applyLicenseToExcelJSWorkbook, licenseBandHeight, licenseBandSpan } from "../shared/licenseExceljs";

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const x = (n: number) => "x".repeat(n);

// 1
check("1. an empty or short paragraph is one line: 24 points", aboutRowHeight("") === 24 && aboutRowHeight("Short.") === 24 && aboutRowHeight(null) === 24);
check("1. 80 characters is one line, 81 is two (40), 161 is three (56)", aboutRowHeight(x(80)) === 24 && aboutRowHeight(x(81)) === 40 && aboutRowHeight(x(160)) === 40 && aboutRowHeight(x(161)) === 56);
check("1. a typed line break starts a line", aboutRowHeight("one\ntwo") === 40 && aboutRowHeight(`${x(81)}\r\nend`) === 56);
check("1. a two-line minimum holds for a short paragraph and gives way to a long one", aboutRowHeight("Short.", 2) === 40 && aboutRowHeight(x(300), 2) === 72);

// 2
let shorter = "", cramped = "";
for (let len = 0; len <= 3000; len++) {
  const text = x(len);
  for (const min of [1, 2]) {
    const now = aboutRowHeight(text, min);
    for (const d of [88, 92, 95, 100]) {
      const old = Math.max(min, Math.ceil(len / d)) * 16 + 4;
      if (now < old && !shorter) shorter = `length ${len}, /${d}, minimum ${min}: ${now} < ${old}`;
    }
    if (now < Math.max(min, Math.ceil(len / ABOUT_CHARS_PER_LINE)) * 16 && !cramped) cramped = `length ${len}: ${now} points`;
  }
}
check("2. never shorter than any builder's old guess (0 to 3000 characters, /88, /92, /95, /100, minimum 1 or 2)", !shorter, shorter);
check("2. always room for every line Excel wraps the text into, at 16 points a line", !cramped, cramped);

// 3
const ROOTS = ["server", "shared", "client/src"];
// Files that still hold their own sizing, each with who switches it and when. A line here that no longer matches fails too.
const PENDING: Record<string, string> = {
  "server/qualityReportFiles.ts": "B23 (feat/b23-crosslab-menu-coverage) carries its own copy of this fix; it switches to aboutRowHeight when it rebases on this and removes this line.",
};
const SIZE_FROM_LENGTH = /\.length\s*\/\s*\d+\s*\)\s*\)\s*\*\s*\d+/;
const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) { if (name !== "node_modules") walk(p, out); }
    else if (/\.(ts|tsx|mts|mjs|js)$/.test(name)) out.push(p.split(path.sep).join("/"));
  }
  return out;
};
const files = ROOTS.filter((r) => fs.existsSync(r)).flatMap((r) => walk(r));
const offenders: string[] = [], stale: string[] = [];
for (const f of files) {
  if (f === "server/excelAboutRow.ts") continue;
  const lines = fs.readFileSync(f, "utf8").split(/\r?\n/);
  const hits = lines.map((l, i) => (SIZE_FROM_LENGTH.test(l) ? `${f}:${i + 1}` : "")).filter(Boolean);
  if (hits.length && !PENDING[f]) offenders.push(...hits);
}
for (const f of Object.keys(PENDING)) if (!fs.existsSync(f) || !SIZE_FROM_LENGTH.test(fs.readFileSync(f, "utf8"))) stale.push(f);
check(`3. no row height worked out from a text length outside server/excelAboutRow.ts (${files.length} files)`, offenders.length === 0, `use aboutRowHeight: ${offenders.join(", ")}`);
check("3. every file still waiting to switch still holds its own sizing (take it off PENDING once it uses the helper)", stale.length === 0, stale.join(", "));
for (const [f, why] of Object.entries(PENDING)) if (!stale.includes(f)) console.log(`INFO  still to switch: ${f}: ${why}`);

// 4
const SWITCHED = ["countHistoryExcel", "coverageReport", "maintainReviewReport", "policySignatureReport", "recordViews", "stewardshipExport", "tissueLogExport", "wasteReport", "competencyRegisterExcel", "exportAll", "policySharedDocuments", "studyWorkbook"];
const notCalling = SWITCHED.filter((n) => !/aboutRowHeight\(/.test(fs.readFileSync(`server/${n}.ts`, "utf8")));
check(`4. the ${SWITCHED.length} builders switched on 2026-12-03 still call aboutRowHeight`, notCalling.length === 0, notCalling.join(", "));

// 5
const sheet = (widths: number[]) => { const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet("S"); widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; }); ws.getRow(1).getCell(widths.length).value = "x"; return { wb, ws }; };
const about = sheet([110]).ws, narrow = sheet([12, 12, 12]).ws, wide = sheet(Array(12).fill(15)).ws;
check("5. an About sheet's band stays on its one 110-wide column", JSON.stringify(licenseBandSpan(about)) === JSON.stringify({ cols: 1, width: 110 }), JSON.stringify(licenseBandSpan(about)));
check("5. a narrow data sheet keeps a band across 8 columns, as before", licenseBandSpan(narrow).cols === 8, JSON.stringify(licenseBandSpan(narrow)));
check("5. a wide data sheet keeps the band across all its columns, as before", licenseBandSpan(wide).cols === 12, JSON.stringify(licenseBandSpan(wide)));
// Excel fits about 1.07 characters of the band's 9-point bold italic to a width unit (measured: 118 to 132 in 110); a line
// is about 12 points, and a display scaled to 125% draws a set height at 0.8.
let tight = "";
for (let width = 60; width <= 300 && !tight; width += 5) for (let len = 150; len <= 600; len += 10) {
  const lines = Math.ceil(len / (width * 1.07));
  if (licenseBandHeight(x(len), width) * 0.8 < lines * 12 + 2) { tight = `width ${width}, ${len} characters`; break; }
}
check("5. the band's height has room for every line it wraps into at 125% (widths 60 to 300, 150 to 600 characters)", !tight, tight);
check("5. never under the 30 points the band always had", licenseBandHeight("short", 300) === 30);
const stamped = sheet([110]);
stamped.ws.name = "About";
applyLicenseToExcelJSWorkbook(stamped.wb, { licensee: "Made-up Lab", email: "made-up@example.test", issueDate: "2026-12-03", productName: "VeritaDC™" } as any);
const band = stamped.wb.getWorksheet("About")!;
const merges = Object.keys((band as any)._merges || {});
check("5. a stamped About sheet: the whole band in A1, no merge on row 1, sized for its lines",
  String(band.getCell("A1").value).endsWith("no derivative works, no resale.") && !merges.includes("A1") && Number(band.getRow(1).height) >= 38,
  `${merges.join(",")} ${band.getRow(1).height}`);

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
