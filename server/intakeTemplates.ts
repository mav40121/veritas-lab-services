// Intake template downloads (Michael 2026-12-30, option 1). The workbooks a laboratory fills in and sends back so Veritas
// loads its data (definitions and the reasons for their shape: shared/intakeTemplates.ts).
//
//   GET /api/intake-templates                     the list (public)
//   GET /api/intake-templates/:key                one blank workbook (public; no laboratory named in it)
//   GET /api/labs/:labId/intake-templates/:key    the same workbook carrying the signed-in laboratory's own name and CLIA
//
// The signed-in download goes through labScopeMiddleware, so the only laboratory a file can name is one the caller is
// in; it reads lab_name and clia_number from that labs row and nothing else. Excel refuses a whole file whose validation
// title passes 32 characters or whose message passes 255 (two mocks did, 2026-12-30), so both are held under those here
// and tests/integration/intake-templates.test.ts checks every column.
import type { Express } from "express";
import { db } from "./db";
import { INTAKE_LISTS, INTAKE_TEMPLATES, intakeTemplateByKey, type IntakeTemplate, type IntakeColumn } from "../shared/intakeTemplates";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const teal = "FF01696F", tint = "FFE6F2F2", accent = "FF0A3A3D", ink = "FF28251D", alt = "FFEBF3F8", white = "FFFFFFFF", input = "FFFFF8E1", muted = "FF7A7974";
const thin: any = { style: "thin", color: { argb: "FFD0D0D0" } };
const border: any = { top: thin, bottom: thin, left: thin, right: thin };
const READ_ONLY = { selectLockedCells: false, selectUnlockedCells: false, formatCells: false, formatColumns: false, formatRows: false, insertRows: false, insertColumns: false, insertHyperlinks: false, deleteRows: false, deleteColumns: false, sort: false, autoFilter: false, pivotTables: false };
const INPUT_SHEET = { selectLockedCells: true, selectUnlockedCells: true, formatCells: false, formatColumns: true, formatRows: true, insertRows: false, insertColumns: false, insertHyperlinks: false, deleteRows: false, deleteColumns: false, sort: false, autoFilter: true, pivotTables: false };
export const EXCEL_TITLE_MAX = 32;
export const EXCEL_MESSAGE_MAX = 255;

const q = (sheet: string) => (/^[A-Za-z]+$/.test(sheet) ? sheet : `'${sheet}'`);
const colLetter = (n: number) => { let s = ""; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
const titleOf = (c: IntakeColumn) => c.h.replace(" *", "").slice(0, EXCEL_TITLE_MAX);
export function listMessage(name: string): string {
  const m = `Pick one of: ${INTAKE_LISTS[name].join(", ")}.`;
  return m.length <= EXCEL_MESSAGE_MAX ? m : "Pick from the list: click the arrow at the right of the cell.";
}

export interface IntakeIdentity { labName: string; clia: string | null }

/** Builds one intake workbook. identity null is the public copy: the laboratory types its name and CLIA on the Laboratory sheet. */
export async function buildIntakeWorkbook(t: IntakeTemplate, identity: IntakeIdentity | null): Promise<Buffer> {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = "VeritaAssure";
  const pwd = process.env.EXCEL_PROTECT_PASSWORD || "veritaassure-export";
  const labName = identity?.labName?.trim() || "";
  const clia = identity?.clia?.trim() || "";
  const idLine = identity ? `${labName || "Laboratory"}    CLIA: ${clia || "Not on file"}` : "Laboratory: see the Laboratory sheet    CLIA: see the Laboratory sheet";
  const headerFooter = { oddHeader: `&R${idLine}`, oddFooter: `&L${idLine}&RPage &P of &N` };

  // About (sheet 1, read-only)
  const about = wb.addWorksheet("About", { headerFooter, pageSetup: { orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } as any });
  about.getColumn(1).width = 110;
  let r = 1;
  const put = (text: string, kind: "title" | "id" | "h" | "p") => {
    const c = about.getCell(`A${r}`);
    c.value = text;
    c.alignment = { vertical: "top", horizontal: "left", wrapText: true, indent: 1 };
    if (kind === "title") { c.font = { name: "Calibri", bold: true, size: 14, color: { argb: white } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: teal } }; about.getRow(r).height = 30; }
    else if (kind === "id" || kind === "h") { c.font = { name: "Calibri", bold: true, size: kind === "id" ? 11 : 12, color: { argb: accent } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: tint } }; about.getRow(r).height = 22; }
    else { c.font = { name: "Calibri", size: 10, color: { argb: ink } }; about.getRow(r).height = Math.max(18, Math.ceil(text.length / 120) * 15); }
    r += 1;
  };
  put(t.title, "title");
  put(identity ? `Prepared for: ${labName || "Laboratory"}    CLIA: ${clia || "Not on file"}` : "Prepared for: ________________________    CLIA: __________", "id");
  put(t.about.intro, "p");
  put(`Usually filled in by: ${t.who}.`, "p");
  put("How to use it", "h");
  for (const s of t.about.steps) put(s, "p");
  put("Source", "h");
  put(t.about.source, "p");
  put("Coverage gaps", "h");
  put(t.about.gaps, "p");
  await about.protect(pwd, READ_ONLY);

  // Laboratory (sheet 2): name and CLIA from the laboratory's record when signed in (locked), typed otherwise.
  const lab = wb.addWorksheet("Laboratory", { headerFooter });
  lab.getColumn(1).width = 30; lab.getColumn(2).width = 50;
  lab.getRow(1).values = ["Item", "Your answer"];
  lab.getRow(1).eachCell((c) => { c.font = { name: "Calibri", bold: true, size: 11, color: { argb: white } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: teal } }; c.border = border; });
  lab.getRow(1).height = 20;
  const labRows: [string, string][] = [["Laboratory name", labName], ["CLIA number", clia], ["Contact name", ""], ["Contact email", ""], ["Contact phone", ""], ["Date sent", ""]];
  labRows.forEach(([k, v], i) => {
    const row = lab.getRow(i + 2);
    const stamped = !!v;
    row.getCell(1).value = k; row.getCell(2).value = v || null;
    row.getCell(1).font = { name: "Calibri", bold: true, size: 10, color: { argb: ink } };
    row.getCell(2).font = { name: "Calibri", size: 10, color: { argb: ink } };
    row.getCell(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: i % 2 ? alt : white } };
    row.getCell(2).fill = { type: "pattern", pattern: "solid", fgColor: { argb: stamped ? (i % 2 ? alt : white) : input } };
    row.getCell(1).border = border; row.getCell(2).border = border;
    row.getCell(2).protection = { locked: stamped };
    if (k === "Date sent") { row.getCell(2).numFmt = "mm/dd/yyyy"; row.getCell(2).dataValidation = { type: "date", operator: "greaterThan", allowBlank: true, formulae: [new Date("2000-01-01T00:00:00Z")] } as any; }
    row.height = 20;
  });
  await lab.protect(pwd, INPUT_SHEET);

  // Lists (very hidden): fixed choices, plus helper columns for two-column names (Last, First).
  const used = [...new Set(t.sheets.flatMap((s) => [...(s.cols || []).map((c) => c.list).filter(Boolean) as string[], ...(s.matrix ? ["mark"] : [])]))];
  const lists = wb.addWorksheet("Lists", { state: "veryHidden" });
  const listRef: Record<string, string> = {};
  used.forEach((name, i) => {
    const L = colLetter(i + 1);
    lists.getCell(`${L}1`).value = name;
    INTAKE_LISTS[name].forEach((v, j) => { lists.getCell(`${L}${j + 2}`).value = v; });
    listRef[name] = `Lists!$${L}$2:$${L}$${INTAKE_LISTS[name].length + 1}`;
  });
  let helperCol = used.length;
  const fromRef = (lf: NonNullable<IntakeColumn["listFrom"]>) => {
    const key = `${lf.sheet}|${lf.cols.join(",")}`;
    if (listRef[key]) return listRef[key];
    if (lf.cols.length === 1) return (listRef[key] = `${q(lf.sheet)}!$${lf.cols[0]}$2:$${lf.cols[0]}$${lf.rows + 1}`);
    helperCol += 1;
    const L = colLetter(helperCol);
    lists.getCell(`${L}1`).value = `${lf.sheet} names`;
    const [a, b] = lf.cols;
    for (let n = 2; n <= lf.rows + 1; n += 1) lists.getCell(`${L}${n}`).value = { formula: `IF(${q(lf.sheet)}!${a}${n}="","",${q(lf.sheet)}!${a}${n}&", "&${q(lf.sheet)}!${b}${n})`, result: "" } as any;
    return (listRef[key] = `Lists!$${L}$2:$${L}$${lf.rows + 1}`);
  };

  const guideRows: string[][] = [];
  for (const s of t.sheets) {
    const ws = wb.addWorksheet(s.name, { headerFooter, properties: { tabColor: { argb: s.optional ? muted : teal } } as any, views: [{ state: "frozen", xSplit: (s.freeze || { x: 1 }).x, ySplit: 1 }], pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } as any });
    const cols: (IntakeColumn & { rowLabel?: boolean })[] = [...(s.cols || [])];
    if (s.matrix?.rowLabelFrom) cols.unshift({ h: s.matrix.rowLabel || "Person", w: 30, rowLabel: true, guide: `Fills in from the ${s.matrix.rowLabelFrom.sheet} sheet.` });
    const matrixCount = s.matrix ? s.matrix.count : 0;
    const total = cols.length + matrixCount;
    ws.columns = [...cols.map((c) => ({ width: c.w })), ...Array.from({ length: matrixCount }, () => ({ width: 13 }))];
    const hr = ws.getRow(1);
    cols.forEach((c, i) => { hr.getCell(i + 1).value = c.h; });
    for (let m = 1; m <= matrixCount; m += 1) {
      const cell = hr.getCell(cols.length + m);
      if (s.matrix!.fromSheet) cell.value = { formula: `IF(${q(s.matrix!.fromSheet)}!${s.matrix!.fromCol}${m + 1}="","${s.matrix!.label} ${m}",${q(s.matrix!.fromSheet)}!${s.matrix!.fromCol}${m + 1})`, result: `${s.matrix!.label} ${m}` } as any;
      else cell.value = `${s.matrix!.headerHint} ${m}`;
    }
    hr.height = 46;
    for (let c = 1; c <= total; c += 1) {
      const cell = hr.getCell(c);
      const typed = !!(s.matrix?.typedHeader && c > cols.length);
      cell.font = { name: "Calibri", bold: true, size: 11, color: { argb: typed ? accent : white } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: typed ? input : teal } };
      cell.alignment = { vertical: "middle", horizontal: "left", wrapText: true };
      cell.border = border;
      cell.protection = { locked: !typed };
    }
    for (let i = 0; i < s.rows; i += 1) {
      const n = i + 2;
      const row = ws.getRow(n);
      for (let c = 1; c <= total; c += 1) {
        const cell = row.getCell(c);
        const def = cols[c - 1];
        const isLabel = !!def?.rowLabel;
        if (isLabel) {
          const lf = s.matrix!.rowLabelFrom!;
          const [a, b] = lf.cols;
          cell.value = { formula: `IF(${q(lf.sheet)}!${a}${n}="","",${q(lf.sheet)}!${a}${n}&", "&${q(lf.sheet)}!${b}${n})`, result: "" } as any;
        }
        cell.font = { name: "Calibri", size: 10, color: { argb: ink } };
        cell.alignment = { vertical: "middle", wrapText: true };
        cell.border = border;
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: i % 2 ? alt : white } };
        cell.protection = { locked: isLabel };
        if (def?.type === "date") cell.numFmt = "mm/dd/yyyy";
      }
      row.height = 20;
    }
    const last = s.rows + 1;
    const dv = (ws as any).dataValidations;
    cols.forEach((c, i) => {
      if (c.rowLabel) return;
      const L = colLetter(i + 1);
      const range = `${L}2:${L}${last}`;
      const title = titleOf(c);
      if (c.list) dv.add(range, { type: "list", allowBlank: true, formulae: [listRef[c.list]], showErrorMessage: true, errorStyle: "stop", errorTitle: title, error: listMessage(c.list) });
      else if (c.listFrom) dv.add(range, { type: "list", allowBlank: true, formulae: [fromRef(c.listFrom)], showErrorMessage: true, errorStyle: "stop", errorTitle: title, error: `Pick from the ${c.listFrom.sheet} sheet. Add it there first if it is missing.` });
      else if (c.type === "date") dv.add(range, { type: "date", operator: "greaterThan", allowBlank: true, formulae: [new Date("1950-01-01T00:00:00Z")], showErrorMessage: true, errorTitle: "Date", error: "Enter a date, for example 03/15/2027." });
      else if (c.type === "whole") dv.add(range, { type: "whole", operator: "greaterThanOrEqual", allowBlank: true, formulae: [0], showErrorMessage: true, errorTitle: "Whole number", error: "Enter a whole number." });
      else if (c.type === "number") dv.add(range, { type: "decimal", operator: "greaterThanOrEqual", allowBlank: true, formulae: [-1e9], showErrorMessage: true, errorTitle: "Number", error: "Enter a number." });
    });
    if (matrixCount) dv.add(`${colLetter(cols.length + 1)}2:${colLetter(total)}${last}`, { type: "list", allowBlank: true, formulae: [listRef.mark], showErrorMessage: true, errorTitle: "Mark", error: "Type X, or leave it blank." });
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: total } };
    await ws.protect(pwd, INPUT_SHEET);
    const sheetLabel = s.optional ? `${s.name} (optional)` : s.name;
    cols.forEach((c) => {
      if (c.rowLabel) return;
      const choices = c.list ? INTAKE_LISTS[c.list].join(", ") : c.listFrom ? `From the ${c.listFrom.sheet} sheet` : c.type === "date" ? "A date" : c.type === "whole" ? "A whole number" : c.type === "number" ? "A number" : "";
      guideRows.push([sheetLabel, c.h.replace(" *", ""), c.req ? "Yes" : "", c.guide, choices, c.example || ""]);
    });
    if (matrixCount) guideRows.push([sheetLabel, s.matrix!.fromSheet ? `${s.matrix!.label} columns` : "Instrument columns", "", s.matrix!.fromSheet ? `The column headings fill in from the ${s.matrix!.fromSheet} sheet. Mark X under each one that applies.` : "Type each instrument or method across the top row (the yellow cells), then mark X where the person tests on it.", "X", ""]);
  }

  // Column Guide (last, read-only): every column, whether it is needed, what to enter, its choices and an example.
  const g = wb.addWorksheet("Column Guide", { headerFooter, views: [{ state: "frozen", xSplit: 2, ySplit: 1 }], pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } as any });
  g.columns = [{ width: 24 }, { width: 30 }, { width: 9 }, { width: 60 }, { width: 40 }, { width: 26 }];
  g.getRow(1).values = ["Sheet", "Column", "Needed", "What to enter", "Choices", "Example"];
  g.getRow(1).eachCell((c) => { c.font = { name: "Calibri", bold: true, size: 11, color: { argb: white } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: teal } }; c.border = border; c.alignment = { vertical: "middle", wrapText: true }; });
  g.getRow(1).height = 20;
  guideRows.forEach((vals, i) => {
    const row = g.getRow(i + 2);
    row.values = vals;
    for (let n = 1; n <= 6; n += 1) {
      const c = row.getCell(n);
      c.font = { name: "Calibri", size: 10, color: { argb: ink }, bold: n === 3 && vals[2] === "Yes" };
      c.alignment = { vertical: "middle", wrapText: true };
      c.border = border;
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: i % 2 ? alt : white } };
    }
  });
  g.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 6 } };
  await g.protect(pwd, { ...READ_ONLY, selectLockedCells: true, autoFilter: true });

  wb.views = [{ activeTab: 0, firstSheet: 0 } as any];
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf as ArrayBuffer);
}

/** What the page lists: no About copy beyond the first paragraph. */
export function intakeTemplateList() {
  return INTAKE_TEMPLATES.map((t) => ({ key: t.key, title: t.title, file: t.file, who: t.who, intro: t.about.intro, sheets: t.sheets.map((s) => ({ name: s.name, optional: !!s.optional })) }));
}

export function registerIntakeTemplateRoutes(app: Express, deps: { authMiddleware: any }) {
  const labScopeMiddleware = (app as any).locals?.labScopeMiddleware;
  if (!labScopeMiddleware) throw new Error("registerIntakeTemplateRoutes: labScopeMiddleware not registered");
  const blank = new Map<string, Buffer>(); // the public copies never change between deploys, so each is built once
  const send = (res: any, t: IntakeTemplate, buf: Buffer) => {
    res.setHeader("Content-Type", XLSX);
    res.setHeader("Content-Disposition", `attachment; filename="${t.file}"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(buf);
  };

  app.get("/api/intake-templates", (_req, res) => res.json({ templates: intakeTemplateList() }));

  app.get("/api/intake-templates/:key", async (req, res) => {
    const t = intakeTemplateByKey(String(req.params.key || ""));
    if (!t) return res.status(404).json({ error: "No such template" });
    try {
      let buf = blank.get(t.key);
      if (!buf) { buf = await buildIntakeWorkbook(t, null); blank.set(t.key, buf); }
      send(res, t, buf);
    } catch (err: any) {
      console.error("[intake-templates] build failed:", t.key, err?.message);
      res.status(500).json({ error: "Could not build the template" });
    }
  });

  app.get("/api/labs/:labId/intake-templates/:key", deps.authMiddleware, labScopeMiddleware, async (req: any, res) => {
    const t = intakeTemplateByKey(String(req.params.key || ""));
    if (!t) return res.status(404).json({ error: "No such template" });
    try {
      const row = (db as any).$client.prepare("SELECT lab_name, clia_number FROM labs WHERE id = ?").get(req.scope.labId) as any;
      send(res, t, await buildIntakeWorkbook(t, { labName: String(row?.lab_name || ""), clia: row?.clia_number ? String(row.clia_number) : null }));
    } catch (err: any) {
      console.error("[intake-templates] build failed:", t.key, err?.message);
      res.status(500).json({ error: "Could not build the template" });
    }
  });
}
