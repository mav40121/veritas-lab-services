// server/crossLabMenuExcel.ts
//
// The two reads of server/crossLabMenu.ts as workbooks (B23): the test menu across laboratories and the missing verification
// studies across laboratories. CLAUDE.md section 6: ExcelJS, About first and active, who it is prepared for in three places
// (the About row, every sheet's header and footer; a cross-laboratory workbook names the organization and how many
// laboratories, as the quality report across laboratories does, and every data row carries its laboratory and CLIA), teal
// headings, alternating rows, thin borders, frozen headings and laboratory columns (C2, as VeritaMap's), a filter on every
// column, status colors, blank cells for nothing, and every sheet protected with the server's password. Nothing on these
// sheets is for typing in, so every cell is locked. The About copy is written for each workbook.
import type { CrossLabGaps, CrossLabMenu, CrossLabFilter, CrossLabGroup, CrossLabLab } from "./crossLabMenu";
import { GAP_REQUIREMENT_LABEL, GAP_STATUS_LABEL } from "./crossLabMenu";

const TEAL = "FF01696F", TINT = "FFE6F2F2", ALT = "FFEBF3F8", TEXT = "FF28251D", DARK = "FF0A3A3D", RED = "FFA12C7B", AMBER = "FF964219", GRAY = "FF7A7974";
const thin: any = { style: "thin", color: { argb: "FFD0D0D0" } };
const border: any = { top: thin, bottom: thin, left: thin, right: thin };
const PROTECT = { selectLockedCells: true, selectUnlockedCells: true, formatCells: false, formatColumns: false, formatRows: false, insertRows: false, insertColumns: false, deleteRows: false, deleteColumns: false, sort: false, autoFilter: true };
const COVERAGE_GAPS = "If a column, a filter or a layout you need is missing, please email info@veritaslabservices.com so it can be evaluated for a future revision.";

type Cell = string | number | null;
interface Sheet { name: string; columns: { header: string; width: number; align?: "right" | "center" }[]; rows: Cell[][]; statusColumn?: number }

/** Overdue and missing in bold red, to review in bold amber, nothing owed in muted gray (CLAUDE.md section 6 status colors). */
function statusColor(v: string): string | null {
  if (v === GAP_STATUS_LABEL.overdue || v === GAP_STATUS_LABEL.missing) return RED;
  if (v === GAP_STATUS_LABEL.review) return AMBER;
  if (v === "No VeritaMap yet" || v === "Nothing owed") return GRAY;
  return null;
}

async function workbook(o: { product: string; identity: string; about: [string, string][]; sheets: Sheet[] }): Promise<Buffer> {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = "VeritaAssure"; wb.lastModifiedBy = "VeritaAssure"; wb.created = new Date(); wb.modified = new Date();
  const pwd = process.env.EXCEL_PROTECT_PASSWORD || "veritaassure-export";
  const amp = (s: string) => s.replace(/&/g, "&&");
  const header = `&L&"Calibri,Regular"&10${amp(o.product)}&R&"Calibri,Regular"&10${amp(o.identity)}`;
  const footer = `&L&"Calibri,Regular"&9${amp(o.identity)}&C&"Calibri,Regular"&9&P of &N&R&"Calibri,Regular"&9VeritaAssure`;

  const about = wb.addWorksheet("About");
  about.getColumn(1).width = 110;
  const title = about.getCell("A1");
  title.value = o.product;
  title.font = { name: "Calibri", bold: true, size: 14, color: { argb: "FFFFFFFF" } };
  title.fill = { type: "pattern", pattern: "solid", fgColor: { argb: TEAL } };
  title.alignment = { vertical: "middle", indent: 1 };
  about.getRow(1).height = 30;
  const id = about.getCell("A2");
  id.value = `Prepared for: ${o.identity}`;
  id.font = { name: "Calibri", bold: true, size: 11, color: { argb: DARK } };
  id.fill = { type: "pattern", pattern: "solid", fgColor: { argb: TINT } };
  id.alignment = { vertical: "top", wrapText: true, indent: 1 };
  id.border = border;
  let row = 3;
  for (const [head, body] of o.about) {
    const h = about.getCell(`A${row++}`);
    h.value = head; h.font = { name: "Calibri", bold: true, size: 12, color: { argb: DARK } }; h.fill = { type: "pattern", pattern: "solid", fgColor: { argb: TINT } }; h.alignment = { wrapText: true, indent: 1 }; h.border = border;
    const b = about.getCell(`A${row}`);
    b.value = body; b.font = { name: "Calibri", size: 11, color: { argb: TEXT } }; b.alignment = { vertical: "top", wrapText: true, indent: 1 }; b.border = border;
    // Excel wraps a 110-wide Calibri 11 cell at about 80 characters of prose; a row sized for 88 cut the last line off.
    about.getRow(row++).height = Math.max(1, Math.ceil(body.length / 80)) * 15 + 10;
  }
  about.headerFooter.oddHeader = header; about.headerFooter.oddFooter = footer;
  await about.protect(pwd, { ...PROTECT, autoFilter: false });

  for (const s of o.sheets) {
    const ws = wb.addWorksheet(s.name);
    ws.columns = s.columns.map((c) => ({ header: c.header, width: c.width }));
    for (const r of s.rows) ws.addRow(r.map((v) => (v === "" ? null : v)));
    const th = ws.getRow(1);
    th.height = 20;
    th.eachCell((c: any) => { c.font = { name: "Calibri", bold: true, size: 11, color: { argb: "FFFFFFFF" } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: TEAL } }; c.alignment = { horizontal: "center", vertical: "middle", wrapText: true }; c.border = border; });
    for (let i = 2; i <= ws.rowCount; i++) {
      const bg = i % 2 === 0 ? "FFFFFFFF" : ALT;
      ws.getRow(i).eachCell({ includeEmpty: true }, (c: any, col: number) => {
        c.font = { name: "Calibri", size: 10, color: { argb: TEXT } };
        c.alignment = { vertical: "middle", wrapText: true, horizontal: s.columns[col - 1]?.align ?? "left" };
        c.border = border; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: bg } }; c.protection = { locked: true };
      });
      if (s.statusColumn) {
        const c = ws.getRow(i).getCell(s.statusColumn);
        const color = statusColor(String(c.value ?? ""));
        if (color) c.font = { name: "Calibri", size: 10, bold: color !== GRAY, color: { argb: color } };
      }
    }
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: s.columns.length } };
    ws.views = [{ state: "frozen", xSplit: 2, ySplit: 1 }];
    ws.headerFooter.oddHeader = header; ws.headerFooter.oddFooter = footer;
    ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } as any;
    await ws.protect(pwd, PROTECT);
  }
  wb.views = [{ x: 0, y: 0, width: 10000, height: 20000, firstSheet: 0, activeTab: 0, visibility: "visible" }] as any;
  return Buffer.from(await wb.xlsx.writeBuffer()) as Buffer;
}

/** The filters in words, for the About sheet. */
export function filterText(f: CrossLabFilter, labs: CrossLabLab[], groups: CrossLabGroup[]): string {
  const g = typeof f.group === "number" ? groups.find((x) => x.id === f.group) : null;
  const lab = f.labId != null ? labs.find((l) => l.lab_id === f.labId) : null;
  return [
    g ? `Group: ${g.name}.` : f.group === "none" ? "Laboratories not in a group." : "All laboratories.",
    lab ? `Laboratory: ${lab.lab_name}.` : "",
    f.analyzer ? `Analyzer name contains "${f.analyzer}".` : "",
    f.test ? `Test name contains "${f.test}".` : "",
  ].filter(Boolean).join(" ");
}

const groupCell = (g: string[]) => (g.length ? g.join("; ") : null);
const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "Laboratories";

export const crossLabMenuFilename = (m: CrossLabMenu) => `VeritaMap_Test_Menu_Across_Laboratories_${safe(m.prepared_for.replace(/, \d+ laborator(y|ies)$/, ""))}_${m.generated}.xlsx`;
export const crossLabGapsFilename = (g: CrossLabGaps) => `VeritaCheck_Missing_Studies_Across_Laboratories_${safe(g.prepared_for.replace(/, \d+ laborator(y|ies)$/, ""))}_${g.generated}.xlsx`;

export function crossLabMenuExcel(m: CrossLabMenu): Promise<Buffer> {
  return workbook({
    product: "VeritaMap® Test Menu Across Laboratories", identity: m.prepared_for,
    about: [
      ["Disclaimer", "A management view of each laboratory's own VeritaMap® at the moment it was exported. Each laboratory's map is its record; the laboratory director or designee of each laboratory keeps it current."],
      ["This workbook", `${filterText(m.filter, m.labs, m.groups)} ${m.totals.tests} ${m.totals.tests === 1 ? "test" : "tests"} on ${m.totals.analyzers} ${m.totals.analyzers === 1 ? "analyzer" : "analyzers"} in ${m.totals.labs} ${m.totals.labs === 1 ? "laboratory" : "laboratories"}. Generated ${m.generated}.`],
      ["How to use it", "Test menu holds one row for each test on each analyzer in each laboratory. By test says how many laboratories run each test and on which analyzer models. By laboratory holds one row for each laboratory, with how many analyzers and tests it lists; a laboratory with no test on its VeritaMap® says so. Filter any column with the arrows in its heading."],
      ["Source", "Each laboratory's active VeritaMap® tests, by analyzer, named as the laboratory's own map names them. A group or region is one of your organization's laboratory groups in the Inspection Readiness view; a group never changes which laboratories you can see. Tests are counted together when their names match, ignoring capital letters and spacing."],
      ["Coverage gaps", COVERAGE_GAPS],
    ],
    sheets: [
      {
        name: "Test menu",
        columns: [{ header: "Laboratory", width: 30 }, { header: "CLIA", width: 14 }, { header: "Group or region", width: 22 }, { header: "Analyzer", width: 30 }, { header: "Test", width: 30 }, { header: "Specialty", width: 22 }, { header: "Complexity", width: 13, align: "center" }],
        rows: m.rows.map((r) => [r.lab_name, r.clia_number ?? "Not on file", groupCell(r.groups), r.analyzer, r.test, r.specialty, r.complexity]),
      },
      {
        name: "By test",
        columns: [{ header: "Test", width: 30 }, { header: "Laboratories", width: 13, align: "center" }, { header: "Analyzers", width: 11, align: "center" }, { header: "On which analyzers", width: 70 }],
        rows: m.by_test.map((t) => [t.test, t.labs, t.analyzers, t.models.map((x) => `${x.analyzer_model}: ${x.labs} ${x.labs === 1 ? "laboratory" : "laboratories"}, ${x.analyzers} ${x.analyzers === 1 ? "analyzer" : "analyzers"}`).join("; ")]),
      },
      {
        name: "By laboratory", statusColumn: 6,
        columns: [{ header: "Laboratory", width: 30 }, { header: "CLIA", width: 14 }, { header: "Group or region", width: 22 }, { header: "Analyzers", width: 11, align: "center" }, { header: "Tests", width: 10, align: "center" }, { header: "Note", width: 24 }],
        rows: m.by_lab.map((l) => [l.lab_name, l.clia_number ?? "Not on file", groupCell(l.groups), l.analyzers, l.tests, l.has_menu ? null : "No VeritaMap yet"]),
      },
    ],
  });
}

export function crossLabGapsExcel(g: CrossLabGaps): Promise<Buffer> {
  return workbook({
    product: "VeritaCheck® Missing Verification Studies Across Laboratories", identity: g.prepared_for,
    about: [
      ["Disclaimer", "A management view of each laboratory's own VeritaCheck® Coverage at the moment it was exported. The live Coverage page of each laboratory is its record; the laboratory director or designee of each laboratory decides what each item needs."],
      ["This workbook", `${filterText(g.filter, g.labs, g.groups)} ${g.totals.missing} missing, ${g.totals.overdue} overdue and ${g.totals.review} to review in ${g.totals.labs} ${g.totals.labs === 1 ? "laboratory" : "laboratories"}. Generated ${g.generated}.`],
      ["How to use it", "Missing and overdue holds one row for each verification requirement a laboratory still owes: the laboratory, the analyzer (both analyzers for a method comparison), the test, what is missing or overdue, and the date it was due. By laboratory holds the counts for each laboratory; with no analyzer or test filter they are that laboratory's own Coverage page counts. Filter any column with the arrows in its heading."],
      ["Source", "Each laboratory's VeritaMap® and its VeritaCheck® studies, on the laboratory's own calendar day. Calibration verification or linearity is owed every six months on each analyzer and test that isn't exempt (42 CFR 493.1255); a method comparison every six months for a test run on two or more nonwaived analyzers (42 CFR 493.1281). Overdue: the last signed study's next due date has passed. Missing: nothing on file, the latest study failed, or it is not signed. To review: a study for the test is on file for another analyzer, so this analyzer has none credited."],
      ["Coverage gaps", COVERAGE_GAPS],
    ],
    sheets: [
      {
        name: "Missing and overdue", statusColumn: 8,
        columns: [{ header: "Laboratory", width: 30 }, { header: "CLIA", width: 14 }, { header: "Group or region", width: 22 }, { header: "Analyzer", width: 32 }, { header: "Test", width: 26 }, { header: "Specialty", width: 20 }, { header: "Verification study", width: 22 }, { header: "Status", width: 12, align: "center" }, { header: "What is missing or overdue", width: 36 }, { header: "Was due", width: 12, align: "center" }],
        rows: g.rows.map((r) => [r.lab_name, r.clia_number ?? "Not on file", groupCell(r.groups), r.analyzer, r.test, r.specialty, GAP_REQUIREMENT_LABEL[r.requirement], GAP_STATUS_LABEL[r.status], r.reason, r.due_on]),
      },
      {
        name: "By laboratory", statusColumn: 8,
        columns: [{ header: "Laboratory", width: 30 }, { header: "CLIA", width: 14 }, { header: "Group or region", width: 22 }, { header: "Missing", width: 10, align: "center" }, { header: "Overdue", width: 10, align: "center" }, { header: "Missing and overdue", width: 12, align: "center" }, { header: "To review", width: 10, align: "center" }, { header: "Note", width: 20 }],
        rows: g.by_lab.map((l) => [l.lab_name, l.clia_number ?? "Not on file", groupCell(l.groups), l.missing, l.overdue, l.missing + l.overdue, l.review, !l.has_map ? "No VeritaMap yet" : !g.filter.analyzer && !g.filter.test && l.missing + l.overdue + l.review === 0 ? "Nothing owed" : null]),
      },
    ],
  });
}
