// server/coverageReport.ts
//
// LHF-2: one surveyor-ready Coverage Report from the whole-lab menu. Fuses three
// existing data sources, joined per analyte + instrument:
//   1. the whole-lab test menu (analyte / specialty / complexity / instrument /
//      last cal-ver / method-comp / precision dates)  -- buildLabwideData
//   2. VeritaCheck verification coverage (linearity covered/review/missing/exempt
//      and whether a method comparison is done)        -- computeCoverageForLab
//   3. PT-enrollment status per analyte                -- computePTCoverage
//
// The pure join (buildCoverageReportRows) is unit-tested by
// scripts/verify-coverage-report.js. The Excel builder follows the customer-facing
// workbook standard in CLAUDE.md (About sheet first, lab identity, brand colors,
// protection).

import { aboutRowHeight } from "./excelAboutRow";

export interface CoverageReportRow {
  analyte: string;
  specialty: string;
  complexity: string;
  department: string;
  instrument: string;
  lastCalVer: string;
  lastMethodComp: string;
  lastPrecision: string;
  linearityStatus: string;   // Covered / Review / Missing / Not required
  methodCompStatus: string;  // Current / Overdue / Failed / Completed, unsigned / Needed / Not applicable
  ptStatus: string;          // Enrolled / Gap / Waived / Alt. assessment / Not regulated
  calVerNextDue: string;     // recurrence next-due (signed + 6mo), "" if none
  methodCompNextDue: string; // recurrence next-due (signed + 6mo), "" if none
}

type LabwideAnalyte = {
  analyte: string; specialty?: string | null; complexity?: string | null;
  department?: string | null; instrument?: string | null;
  last_cal_ver?: string | null; last_method_comp?: string | null; last_precision?: string | null;
};
type CovRow = { analyte: string; instrument: string; linearityStatus: string; nextDueOn?: string | null; overdue?: boolean };
type MethodCompRow = { analyte: string; hasStudy: boolean; status?: "missing" | "failed" | "completed_unsigned"; nextDueOn?: string | null; overdue?: boolean };
type PtRow = { analyteName: string; menuTests?: string[]; status?: string | null };

const norm = (s: string | null | undefined) => String(s || "").toLowerCase().replace(/\([^)]*\)/g, "").replace(/[^a-z0-9]+/g, " ").trim();

const LINEARITY_LABEL: Record<string, string> = {
  covered: "Covered", review: "Review", missing: "Missing", exempt: "Not required",
};
const PT_LABEL: Record<string, string> = {
  enrolled: "Enrolled", covered: "Enrolled", gap: "Gap", missing: "Gap",
  waived: "Waived", aaa_covered: "Alt. assessment", unregulated: "Not regulated",
  // Bug 6 (2026-10-09): a name the matcher cannot place is NOT known to be
  // unregulated; the lab confirms it against 42 CFR 493 Subpart I.
  unmatched: "Confirm PT requirement", recommended: "Not regulated (verify accuracy 2x/yr)",
  recommended_gap: "Gap (recommended)",
};

export function buildCoverageReportRows(input: {
  analytes: LabwideAnalyte[];
  coverageRows: CovRow[];
  methodComparisons: MethodCompRow[];
  ptCoverage: PtRow[];
}): CoverageReportRow[] {
  const { analytes, coverageRows, methodComparisons, ptCoverage } = input;

  // Linearity status by analyte + instrument, then by analyte alone (fallback
  // when the menu instrument name and the study instrument name differ).
  const linByAnalyteInstr = new Map<string, CovRow>();
  const linByAnalyte = new Map<string, CovRow>();
  for (const r of coverageRows || []) {
    if (r.analyte && r.instrument) linByAnalyteInstr.set(`${norm(r.analyte)}|${norm(r.instrument)}`, r);
    if (r.analyte && !linByAnalyte.has(norm(r.analyte))) linByAnalyte.set(norm(r.analyte), r);
  }
  const nextDueStr = (nd?: string | null, overdue?: boolean) => (nd ? (overdue ? `${nd} (overdue)` : nd) : "");
  const mcByAnalyte = new Map<string, MethodCompRow>();
  for (const m of methodComparisons || []) {
    if (m.analyte) mcByAnalyte.set(norm(m.analyte), m);
  }
  const ptByAnalyte = new Map<string, string>();
  // A PT row is one reference analyte; menuTests lists the lab's own test names
  // that map to it (ABO forward grouping, ABO reverse grouping -> ABO Group), so
  // every one of them gets the row's status.
  for (const p of ptCoverage || []) {
    for (const name of [p.analyteName, ...(p.menuTests || [])]) {
      if (name && !ptByAnalyte.has(norm(name))) ptByAnalyte.set(norm(name), String(p.status || ""));
    }
  }

  return (analytes || []).map((a) => {
    const na = norm(a.analyte);
    const ni = norm(a.instrument);
    const lin = linByAnalyteInstr.get(`${na}|${ni}`) ?? linByAnalyte.get(na);
    const linearityStatus = lin ? (LINEARITY_LABEL[lin.linearityStatus] || lin.linearityStatus) : "Missing";
    const mcRow = mcByAnalyte.get(na);
    // Recurrence-aware (§493.1281, 6-month): "Done" means satisfied THIS cycle
    // (signed + next-due in the future), not "a study ever existed". Rows without
    // the new status fields fall back to the legacy existence label.
    let methodCompStatus: string;
    if (mcRow === undefined) {
      methodCompStatus = "Not applicable";
    } else if (mcRow.status === undefined) {
      methodCompStatus = mcRow.hasStudy ? "Done" : "Needed"; // back-compat callers
    } else if (mcRow.status === "failed") {
      methodCompStatus = "Failed";
    } else if (mcRow.status === "completed_unsigned") {
      methodCompStatus = "Completed, unsigned";
    } else if (mcRow.status === "missing" && !!mcRow.nextDueOn && !mcRow.overdue) {
      methodCompStatus = "Current"; // signed, next comparison not yet due
    } else if (mcRow.overdue) {
      methodCompStatus = "Overdue";
    } else {
      methodCompStatus = "Needed"; // never done
    }
    const ptRaw = ptByAnalyte.get(na);
    const ptStatus = ptRaw ? (PT_LABEL[ptRaw] || ptRaw) : "Not enrolled";
    return {
      analyte: a.analyte || "",
      specialty: a.specialty || "",
      complexity: a.complexity || "",
      department: a.department || "",
      instrument: a.instrument || "",
      lastCalVer: a.last_cal_ver || "",
      lastMethodComp: a.last_method_comp || "",
      lastPrecision: a.last_precision || "",
      linearityStatus,
      methodCompStatus,
      ptStatus,
      calVerNextDue: nextDueStr(lin?.nextDueOn, lin?.overdue),
      methodCompNextDue: nextDueStr(mcRow?.nextDueOn, mcRow?.overdue),
    };
  });
}

export async function generateCoverageReportExcel(
  rows: CoverageReportRow[],
  identity: { labName: string; cliaNumber: string },
): Promise<Buffer> {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = "Veritas Lab Services";
  wb.created = new Date();

  const teal = "FF01696F", tealLight = "FFE6F2F2", accent = "FF0A3A3D", ink = "FF28251D";
  const labName = identity.labName || "Laboratory";
  const cliaNumber = identity.cliaNumber || "Not on file";
  const exportPwd = process.env.EXCEL_PROTECT_PASSWORD || "veritaassure-export";

  // About sheet (sheet 1)
  const about = wb.addWorksheet("About");
  about.getColumn(1).width = 110;
  const t = about.getCell("A1");
  t.value = "VeritaMap Coverage Report";
  t.font = { name: "Calibri", bold: true, size: 14, color: { argb: "FFFFFFFF" } };
  t.fill = { type: "pattern", pattern: "solid", fgColor: { argb: teal } };
  t.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  about.getRow(1).height = 30;
  const idc = about.getCell("A2");
  idc.value = `Prepared for: ${labName}    CLIA: ${cliaNumber}`;
  idc.font = { name: "Calibri", bold: true, size: 11, color: { argb: accent } };
  idc.fill = { type: "pattern", pattern: "solid", fgColor: { argb: tealLight } };
  idc.alignment = { vertical: "top", horizontal: "left", wrapText: true, indent: 1 };
  about.getRow(2).height = 24;
  let r = 3;
  const section = (text: string) => {
    const c = about.getCell(`A${r}`);
    c.value = text;
    c.font = { name: "Calibri", bold: true, size: 12, color: { argb: accent } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: tealLight } };
    c.alignment = { vertical: "top", horizontal: "left", wrapText: true, indent: 1 };
    about.getRow(r).height = 22; r += 1;
  };
  const body = (text: string) => {
    const c = about.getCell(`A${r}`);
    c.value = text;
    c.font = { name: "Calibri", size: 11, color: { argb: ink } };
    c.alignment = { vertical: "top", horizontal: "left", wrapText: true, indent: 1 };
    about.getRow(r).height = aboutRowHeight(text, 2); r += 1;
  };
  const blank = () => { about.getRow(r).height = 8; r += 1; };
  section("About this report");
  body("This report lists every reportable analyte and instrument on the lab's test menu and shows, for each, its CLIA complexity, the dates of the last calibration verification, method comparison, and precision study, the current verification coverage status, and the proficiency testing status. It is a point-in-time snapshot the lab director can hand to a surveyor.");
  blank();
  section("How to read the coverage columns");
  body("Linearity and method comparison recur every six months under CLIA (calibration verification at least every 6 months per 42 CFR 493.1255; instrument comparison at least twice a year per 42 CFR 493.1281). Covered or Current means a signed study satisfies the requirement for this cycle; the Next Due columns show when it comes due again, marked overdue when past. Review means a study exists but needs attention; Missing means none is on file or the requirement has reopened; Not required means the combination is exempt (three or more calibrators, not calibratable, CLIA-waived, or a documented reason). PT status: Enrolled, Gap, Waived, Alt. assessment, or Not regulated. Statuses come from the live VeritaMap, VeritaCheck, and VeritaPT data at export time.");
  blank();
  section("Disclaimer");
  body("This is a snapshot, not an authoritative record. The live VeritaAssure modules are the audit-grade record. The lab director or designee is responsible for the disposition of any gap and for keeping the underlying data current.");
  blank();
  section("Coverage gaps and questions");
  body("Questions about this report: info@veritaslabservices.com.");
  await about.protect(exportPwd, {
    selectLockedCells: false, selectUnlockedCells: false, formatCells: false,
    formatColumns: false, formatRows: false, insertRows: false, insertColumns: false,
    insertHyperlinks: false, deleteRows: false, deleteColumns: false,
    sort: false, autoFilter: false, pivotTables: false,
  });

  // Coverage Report data sheet
  const sheet = wb.addWorksheet("Coverage Report", {
    headerFooter: {
      oddHeader: `&R${labName}    CLIA: ${cliaNumber}`,
      oddFooter: `&L${labName}    CLIA: ${cliaNumber}`,
    },
  });
  const headers = ["Analyte", "Specialty", "Complexity", "Department", "Instrument", "Last Cal Ver", "Last Method Comp", "Last Precision", "Linearity", "Method Comparison", "PT Status", "Cal Ver Next Due", "Method Comp Next Due"];
  sheet.addRow(headers);
  const hr = sheet.getRow(1);
  hr.font = { name: "Calibri", bold: true, color: { argb: "FFFFFFFF" } };
  hr.fill = { type: "pattern", pattern: "solid", fgColor: { argb: teal } };
  hr.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  hr.height = 22;
  for (const row of rows) {
    sheet.addRow([
      row.analyte, row.specialty, row.complexity, row.department, row.instrument,
      row.lastCalVer, row.lastMethodComp, row.lastPrecision,
      row.linearityStatus, row.methodCompStatus, row.ptStatus,
      row.calVerNextDue, row.methodCompNextDue,
    ]);
  }
  const widths = [30, 20, 12, 16, 24, 14, 16, 14, 12, 18, 16, 16, 18];
  widths.forEach((w, i) => { sheet.getColumn(i + 1).width = w; });
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headers.length } };

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}
