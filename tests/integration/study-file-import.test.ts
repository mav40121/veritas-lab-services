// tests/integration/study-file-import.test.ts
//
// B14c (2026-12-01): VeritaCheck file import for every study type. Boots the REAL routes on a throwaway SQLite DB with made-up
// values and proves:
//   R. every import kind's template round trip, as CSV and as Excel: download the template, fill it with a typed study's values
//      (the example row left in), import it; the saved data the form then builds equals the typed form's, and the results the
//      results page computes from it are identical (client/src/lib/studyImport.ts, studyFormPayload.ts, studyResults.ts)
//   X. rows that can't be used are left out with their row number and reason: comma decimals, thousands commas, units after
//      the number, text, a missing value, a censored result where the cell takes plain numbers, an unknown level, category,
//      cohort, material or analyte, a fourth precision level, a repeated replicate or sequence, an assigned value that changes;
//      the example row is left out and listed; patient-looking ids warn and never block
//   L. the three imports from before (calibration verification, its + correlation form, quantitative method comparison) read,
//      map, check and fill exactly as main's code did (copied below from VeritaCheckPage.tsx at e71a8bfa)
//   S. the server: a laboratory's last mapping per kind is kept and read back; a save carrying fileImports records the file,
//      the counts, and who imported it from the session (a name in the body is ignored), with an audit row; a later save adds
//      to the records and a save without any keeps them; bad claims are refused with nothing saved; another lab, a view-only
//      seat and a Veritas support login are refused; the record prints in the study PDF's HTML for every study type
//
// Run: rm -f .tmp-studyimport.db && DB_PATH=.tmp-studyimport.db JWT_SECRET=test-jwt-secret ADMIN_SECRET=test-admin-secret STRIPE_SECRET_KEY=sk_test_dummy STRIPE_WEBHOOK_SECRET=whsec_dummy npx tsx tests/integration/study-file-import.test.ts
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail && !cond ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}
// Key order aside: the form builds objects in its own order.
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
const firstDiff = (a: unknown, b: unknown) => { const x = canon(a), y = canon(b); let i = 0; while (i < x.length && x[i] === y[i]) i++; return `at ${i}: typed ...${x.slice(Math.max(0, i - 60), i + 60)} | imported ...${y.slice(Math.max(0, i - 60), i + 60)}`; };
const C = (v: number, dir: "below" | "above" = "below") => ({ censored: true as const, censor_direction: dir, censor_value: v });

// ── main's import code (VeritaCheckPage.tsx at e71a8bfa), as pure functions, to compare the older imports against ──────────
function mainAutoMap(studyType: string, headers: string[]) {
  const autoMap: Record<string, string> = {};
  const lowerHeaders = headers.map(h => h.toLowerCase());
  if (studyType === "method_comparison") {
    const primaryKeys = ["primary", "instrument 1", "method 1", "result 1", "reference"];
    const compKeys = ["comparison", "instrument 2", "method 2", "result 2", "test"];
    const sampleKeys = ["sample", "specimen", "id", "sample id", "specimen id"];
    for (let i = 0; i < lowerHeaders.length; i++) {
      const h = lowerHeaders[i];
      if (!autoMap.primary && primaryKeys.some(k => h.includes(k))) autoMap.primary = headers[i];
      if (!autoMap.comparison && compKeys.some(k => h.includes(k))) autoMap.comparison = headers[i];
      if (!autoMap.sampleId && sampleKeys.some(k => h.includes(k))) autoMap.sampleId = headers[i];
    }
    if (!autoMap.primary || !autoMap.comparison) {
      const resultCols = headers.filter((_, i) => lowerHeaders[i].includes("result") || lowerHeaders[i].includes("value"));
      if (resultCols.length >= 2) { if (!autoMap.primary) autoMap.primary = resultCols[0]; if (!autoMap.comparison) autoMap.comparison = resultCols[1]; }
    }
  } else {
    const assignedKeys = ["assigned", "expected", "target", "nominal", "known"];
    const measuredKeys = ["measured", "instrument", "result", "observed", "actual"];
    const levelKeys = ["level", "concentration", "tier"];
    for (let i = 0; i < lowerHeaders.length; i++) {
      const h = lowerHeaders[i];
      if (!autoMap.assigned && assignedKeys.some(k => h.includes(k))) autoMap.assigned = headers[i];
      if (!autoMap.measured && measuredKeys.some(k => h.includes(k))) autoMap.measured = headers[i];
      if (!autoMap.levelLabel && levelKeys.some(k => h.includes(k))) autoMap.levelLabel = headers[i];
    }
  }
  return autoMap;
}
function mainCsv(text: string) {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  let delimiter = ",";
  const commaCount = (lines[0].match(/,/g) || []).length;
  if (commaCount === 0) { const tabCount = (lines[0].match(/\t/g) || []).length; if (tabCount > 0) delimiter = "\t"; }
  const parseLine = (line: string) => {
    const cells: string[] = []; let current = ""; let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQuotes) { if (ch === '"' && line[i + 1] === '"') { current += '"'; i++; } else if (ch === '"') { inQuotes = false; } else { current += ch; } }
      else { if (ch === '"') { inQuotes = true; } else if (ch === delimiter) { cells.push(current.trim()); current = ""; } else { current += ch; } }
    }
    cells.push(current.trim()); return cells;
  };
  return { headers: parseLine(lines[0]), rows: lines.slice(1).map(parseLine).filter(r => r.some(c => c.trim())) };
}
function mainValidateAndImport(studyType: string, csvHeaders: string[], csvRows: string[][], csvMapping: Record<string, string>, instrumentNames: string[]) {
  const errors: string[] = []; const warnings: string[] = [];
  const primaryCol = studyType === "method_comparison" ? csvMapping.primary : csvMapping.assigned;
  const secondCol = studyType === "method_comparison" ? csvMapping.comparison : csvMapping.measured;
  const priIdx = csvHeaders.indexOf(primaryCol!); const secIdx = csvHeaders.indexOf(secondCol!);
  let validRows = 0;
  csvRows.forEach((row, rowNum) => {
    const priVal = row[priIdx]?.trim(); const secVal = row[secIdx]?.trim();
    if (!priVal && !secVal) return;
    if (!priVal) errors.push(`Row ${rowNum + 2}: Missing ${studyType === "method_comparison" ? "Primary" : "Assigned"} value.`);
    else if (isNaN(parseFloat(priVal))) errors.push(`Row ${rowNum + 2}: "${priVal}" is not a valid number.`);
    else if (parseFloat(priVal) < 0) warnings.push(`Row ${rowNum + 2}: Negative value (${priVal}) in ${studyType === "method_comparison" ? "Primary" : "Assigned"} column.`);
    if (!secVal) errors.push(`Row ${rowNum + 2}: Missing ${studyType === "method_comparison" ? "Comparison" : "Measured"} value.`);
    else if (isNaN(parseFloat(secVal))) errors.push(`Row ${rowNum + 2}: "${secVal}" is not a valid number.`);
    else if (parseFloat(secVal) < 0) warnings.push(`Row ${rowNum + 2}: Negative value (${secVal}) in ${studyType === "method_comparison" ? "Comparison" : "Measured"} column.`);
    if (priVal && secVal && !isNaN(parseFloat(priVal)) && !isNaN(parseFloat(secVal))) validRows++;
  });
  const validData = csvRows.filter(row => { const p = row[priIdx]?.trim(); const s = row[secIdx]?.trim(); return p && s && !isNaN(parseFloat(p)) && !isNaN(parseFloat(s)); });
  let newPoints: any[];
  if (studyType === "method_comparison") {
    const inst1 = instrumentNames[0] || "Instrument 1"; const inst2 = instrumentNames[1] || "Instrument 2";
    newPoints = validData.map((row, i) => ({ level: i + 1, expectedValue: null, instrumentValues: { [inst1]: parseFloat(row[priIdx]), [inst2]: parseFloat(row[secIdx]), ...Object.fromEntries(instrumentNames.slice(2).map(n => [n, null])) } }));
  } else {
    const inst1 = instrumentNames[0] || "Instrument 1";
    newPoints = validData.map((row, i) => ({ level: i + 1, expectedValue: parseFloat(row[priIdx]), instrumentValues: { [inst1]: parseFloat(row[secIdx]), ...Object.fromEntries(instrumentNames.slice(1).map(n => [n, null])) } }));
  }
  while (newPoints.length < 3) newPoints.push({ level: newPoints.length + 1, expectedValue: null, instrumentValues: Object.fromEntries(instrumentNames.map(n => [n, null])) });
  return { ok: errors.length === 0 && validRows > 0, errors, warnings: warnings.slice(0, 5), validRows, points: newPoints };
}

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const lib = await import("../../client/src/lib/studyImport");
  const pay = await import("../../client/src/lib/studyFormPayload");
  const { buildPtCoagPayload } = await import("../../client/src/lib/ptCoagPayload");
  const { computeStudyResults } = await import("../../client/src/lib/studyResults");
  const { calculateSensitivity } = await import("../../client/src/lib/calculations");
  const { fileImportLines, cleanImportMapping } = await import("../../shared/studyFileImport");
  const pdf = await import("../../server/pdfReport");
  const { studyRowToClient } = await import("../../server/studyPdf");
  const ExcelJS = (await import("exceljs")).default as any;
  const sqlite = (db as any).$client;

  const ctxBase = {
    studyType: "", instrumentNames: ["Made-up Analyzer A", "Made-up Analyzer B"], assayType: "quantitative" as const, categories: [] as string[],
    precisionMode: "simple" as const, lotSampleType: "normal" as const, ptInstruments: ["Made-up Coag 1"], ptInstrument2: "Made-up Coag 2",
    qc: { analytes: [] as string[], levels: [] as string[], analyzers: [] as string[], numRuns: 15 },
  };
  type Ctx = typeof ctxBase & Record<string, any>;
  const studyOf = (studyType: string, dataPoints: unknown, instruments: string[], extra: Record<string, unknown> = {}) => ({
    studyType, dataPoints: JSON.stringify(dataPoints), instruments: JSON.stringify(instruments), cliaAllowableError: 0.1,
    teaIsPercentage: 1, teaUnit: "%", cliaAbsoluteFloor: null, cliaAbsoluteUnit: null, censoringPolicy: "exclude", ...extra,
  }) as any;

  // ── Files ────────────────────────────────────────────────────────────────────────────────────────────────────────
  const csvFile = (spec: any, rows: Array<Array<string | number>>) => lib.templateCsv(spec) + rows.map((r) => r.map((c) => {
    const s = String(c ?? ""); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(",")).join("\r\n");
  const xlsxSheet = async (spec: any, rows: Array<Array<string | number>>) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await lib.templateWorkbook(ExcelJS, spec));
    const ws = wb.getWorksheet("Data");
    for (const r of rows) ws.addRow(r.map((c) => (typeof c === "string" && c === "" ? null : c)));
    const back = new ExcelJS.Workbook();
    await back.xlsx.load(await wb.xlsx.writeBuffer());
    return lib.isLegacyKind(spec.kind) ? lib.legacyWorkbookSheet(back) : lib.workbookSheet(back);
  };
  const importAll = async (kind: any, ctx: Ctx, rows: Array<Array<string | number>>, current: any) => {
    const spec = lib.importSpec(kind, ctx as any);
    const out: Record<string, any> = {};
    for (const how of ["csv", "xlsx"] as const) {
      const sheet = how === "csv" ? (lib.isLegacyKind(kind) ? lib.legacyCsvSheet(csvFile(spec, rows)) : lib.csvSheet(csvFile(spec, rows))) : await xlsxSheet(spec, rows);
      if ("error" in sheet) { out[how] = { error: sheet.error }; continue; }
      const { mapping } = lib.startingMapping(spec, sheet.headers, null);
      const problems = lib.mappingProblems(spec, sheet.headers, mapping);
      out[how] = { spec, sheet, mapping, problems, preview: lib.previewImport(spec, ctx as any, sheet, mapping, current, "made-up-results.csv") };
    }
    return out;
  };

  // ── R. Template round trips ──────────────────────────────────────────────────────────────────────────────────────
  type RCase = { kind: string; ctx: Partial<Ctx>; typed: unknown; current: any; rows: Array<Array<string | number>>; save: (imported: any, which: "typed" | "imported") => any };
  const prec = (over: any = {}) => ({
    mode: "simple", levels: 2, levelNames: ["Made-up Low", "Made-up High", "Level 3 (Mid)"], values: [[], [], []], reps: 20, days: 5, runsPerDay: 1, replicatesPerRun: 2,
    advancedData: [[], [], []], vendorSd: "0.12", vendorSdConc: "5", targetMean: "5.05", targetCv: "", controlLot: "CTL-MU-1", reagentLot: "RGT-MU-2", comment: "", resultUnits: "mg/dL",
    importSource: null, ...over,
  });
  const lowVals = [5.1, 5.0, 5.2, 5.1, 4.9, C(4.5), 5.0, 5.3];
  const highVals = [20.1, 20.4, 19.9, 20.0, 20.2, 20.3, 19.8, 20.1, 20.0, 20.2, 20.1, 19.9];
  const nested = [[[5.0, 5.1, 5.2, 5.0], [5.2, 5.0, 4.9, 5.1], [4.9, 5.0, 5.1, 5.2]], [[20.0, 20.2, 20.1, 19.9], [20.3, 20.0, 20.1, 20.2], [19.8, 20.0, 20.1, 20.2]]];
  const lotPairs: Array<[number, number]> = [[300, 305], [280, 284], [310, 300], [295, 297], [301, 299]];
  const lotAbn: Array<[number, number]> = [[120, 118], [110, 113], [130, 128], [125, 126]];
  const lotTyped = () => ({
    sampleType: "both", currentLotNum: "CUR-MU", currentLotExp: "2027-01-31", newLotNum: "NEW-MU", newLotExp: "2027-06-30", analyte: "Made-up Fibrinogen", units: "mg/dL", numSpecimens: 5,
    data: lotPairs.map(([c, n], i) => ({ specimenId: `S${String(i + 1).padStart(3, "0")}`, currentLot: c, newLot: n, cohort: "Normal" })),
    dataAbnormal: [...lotAbn.map(([c, n], i) => ({ specimenId: `S${String(i + 1).padStart(3, "0")}`, currentLot: c, newLot: n, cohort: "Abnormal" })), { specimenId: "S005", currentLot: null, newLot: null, cohort: "Abnormal" }],
  });
  const QK = (a: string, l: string, z: string) => `${a}|${l}|${z}`;
  const qcTyped = () => ({
    analytes: ["Made-up Glucose"], analyzers: ["Made-up Analyzer A", "Made-up Analyzer B"], levels: ["Normal", "Abnormal"], dateStart: "2026-10-01", dateEnd: "2026-10-20",
    runData: { [QK("Made-up Glucose", "Normal", "Made-up Analyzer A")]: [100, 101, 99, 102, 100, 98, 101, 100, 99, 101], [QK("Made-up Glucose", "Abnormal", "Made-up Analyzer B")]: [250, 252, 248, 251, 249, 250] } as Record<string, number[]>,
    oldLotData: {}, priorLotRuns: { [QK("Made-up Glucose", "Normal", "Made-up Analyzer A")]: [100, 99, 101, 100, 102] } as Record<string, number[]>,
    vendorValues: { "Made-up Glucose|Normal": { mean: 100, sd: 3 } }, showPriorLot: true, showVendor: true, numRuns: 15, importSource: null,
  });
  const maTyped = () => {
    const rows = Array.from({ length: 24 }, (_, i) => pay.maRow(i + 1));
    [[12.1, 12], [12.6, 12.4], [11.9, 12.2], [13, 12.8], [12.4, 12.5]].forEach(([n, o], i) => { rows[i].ptNew = String(n); rows[i].ptOld = String(o); });
    rows[5].ptNew = "13.1"; rows[6].apttNew = "30.2"; rows[6].apttOld = "29.8"; rows[7].fibNew = "301"; rows[7].fibOld = "296";
    return { instrument: "Made-up Coag", newLotPT: "PT-N", oldLotPT: "PT-O", newLotAPTT: "", oldLotAPTT: "", newLotFib: "", oldLotFib: "", isi: 1.02, normalMeanPT: 12.3, sampleType: "normal", teaPT: 0.2, teaAPTT: 0.15, teaFib: 0.2, specimens: rows };
  };
  const refTyped = () => {
    const data = Array.from({ length: 21 }, (_, i) => ({ specimenId: `S${String(i + 1).padStart(3, "0")}`, value: (136 + (i % 9)) as any }));
    data[20].value = C(150, "above");
    return { analyte: "Made-up Sodium", units: "mmol/L", low: 135, high: 145, numSpecimens: 21, data };
  };
  const sensTyped = () => ({
    mode: "verification", analyteName: "Made-up Troponin", units: "ng/L",
    blanksText: "0.1\n0\n0.2,LOT-A\n0.1\n0", lowLevelText: "1.1,,S1\n0.9,,S1\n1.3,,S2\n1,,S2\n1.2,LOT-A,S3\n0.8,LOT-A,S3",
    loqLevels: [{ expectedConcentration: "5", repsText: "5.1\n4.8\n5.3\n5\n4.9" }], cvThreshold: 20, biasThreshold: 25, mfgLob: "0.3", mfgLod: "0.8", mfgLoq: "",
  });
  const PATTERN: ("L" | "H")[] = ["L", "L", "H", "H", "L", "L", "H", "L", "H", "H", "L", "L", "L", "L", "H", "H", "L", "L", "H", "L", "L"];
  const coTyped = () => ({ units: "mg/dL", data: PATTERN.map((t, i) => ({ sequence: i + 1, sample_type: t, value: t === "L" ? +(10 + (i % 3) * 0.1).toFixed(1) : 500 + i })) });
  const levelsTyped = (names: Array<[string, number]>, reps: number[][], over: any = {}) => ({
    analyte: "Made-up ALT", units: "U/L", levels: names.map(([name, assignedValue]) => ({ name, assignedValue })),
    replicatesPerLevel: 10, runData: Object.fromEntries(names.map(([n], i) => [n, reps[i]])), claimedLow: "", claimedHigh: "", importSource: null, ...over,
  });
  const levelsRows = (f: any) => f.levels.flatMap((lv: any) => f.runData[lv.name].map((v: number) => [lv.name, lv.assignedValue, v]));
  const blankOf = (f: any, over: any) => ({ ...f, ...over });
  const ptForm = (over: any = {}) => ({
    instrument1: { name: "Made-up Coag 1", reagentLot: "LOT-NEW", reagentExp: "2027-06-30", isi: 0.97, ptRILow: 10, ptRIHigh: 14, inrRILow: 0.9, inrRIHigh: 1.2, ptValues: Array(20).fill(null) as (number | null)[] },
    addlInstruments: [] as any[], instrument2Name: "Made-up Coag 2", module2Rows: Array.from({ length: 20 }, (_, i) => ({ id: `S${String(i + 1).padStart(5, "0")}`, x: null as number | null, y: null as number | null })),
    module2TEa: 0.2, skipModule3: true, module3Rows: Array.from({ length: 20 }, (_, i) => ({ id: `S${String(i + 1).padStart(5, "0")}`, x: null as number | null, y: null as number | null })),
    module3TEa: 0.15, oldLotNum: "LOT-OLD", oldLotExp: "2026-12-31", ...over,
  });
  const NORMALS = [11.4, 11.8, 12.1, 11.9, 12.3, 11.6, 12, 11.7, 12.2, 11.5, 12.4, 11.8, 12, 11.9, 12.1, 11.7, 12.2, 11.6, 12.3, 11.8];
  const numsOnly = (cells: any[]) => cells.map((v) => (typeof v === "number" ? v : null));
  const ptPairs = (f: number) => Array.from({ length: 20 }, (_, i) => ({ id: `S${String(i + 1).padStart(5, "0")}`, x: +(11 + i * 0.6).toFixed(1), y: +((11 + i * 0.6) * f).toFixed(2) }));
  const mdRowsTyped = [["Neutrophils", 58, 60.2], ["Lymphocytes", 30, 28.1], ["Monocytes", 7, 6.9], ["Eosinophils", 4, 3.6], ["Basophils", 1, 1.2]] as Array<[string, number, number]>;
  const mdSave = (rows: Array<{ name: string; manualCount: string; referencePct: string }>) => ({
    cellsCounted: 100, referenceSource: "Made-up XN", classes: rows.filter((r) => r.name.trim() && r.manualCount !== "" && r.referencePct !== "").map((r) => ({ name: r.name.trim(), manualCount: Number(r.manualCount) || 0, referencePct: Number(r.referencePct) || 0 })),
  });
  const hepTyped = Array.from({ length: 22 }, (_, i) => ({ patientCode: `P${String((i % 11) + 1).padStart(2, "0")}`, antiXa: +(0.1 + i * 0.04).toFixed(2), aptt: +(40 + i * 4.1).toFixed(1), inr: i % 5 === 0 ? "" : +(1 + (i % 4) * 0.1).toFixed(1), plasma: i % 3 === 0 ? "Frozen" : "Fresh" }));
  const hepSave = (rows: Array<{ patientCode: string; antiXa: string; aptt: string; inr: string; plasma: string }>) => {
    const samples = rows.map((r, i) => ({ id: `S-${String(i + 1).padStart(2, "0")}`, patientCode: r.patientCode.trim(), antiXa: r.antiXa === "" ? null : Number(r.antiXa), aptt: r.aptt === "" ? null : Number(r.aptt), inr: r.inr === "" ? null : Number(r.inr), plasma: r.plasma, exclude: false, excludeReason: "" }));
    return { reagentLot: "APTT-MU", reagentExp: "", antiXaMethod: "Made-up anti-Xa", antiXaLot: "", targetLow: 0.3, targetHigh: 0.7, priorLot: "", priorLow: null, priorHigh: null, samples: samples.filter((s) => s.antiXa !== null || s.aptt !== null || s.patientCode).map((s, i) => ({ ...s, id: `S-${String(i + 1).padStart(2, "0")}` })) };
  };
  const catNames = ["Made-up Reference", "Made-up Candidate"];
  const catTyped = [["Q1", "Reactive", "Reactive"], ["Q2", "Nonreactive", "Nonreactive"], ["Q3", "Reactive", "Nonreactive"], ["Q4", "Nonreactive", "Nonreactive"], ["Q5", "Reactive", "Reactive"]];
  const gridPoints = (rows: Array<[number, number]>, names: string[], kind: "cal" | "mc") => rows.map(([a, b], i) => ({
    level: i + 1, expectedValue: kind === "cal" ? a : null,
    instrumentValues: kind === "cal" ? { [names[0]]: b, ...Object.fromEntries(names.slice(1).map((n) => [n, null])) } : { [names[0]]: a, [names[1]]: b },
  }));
  const calRows: Array<[number, number]> = [[50, 51.2], [100, 99.4], [200, 203.1], [300, 297.8], [400, 405]];
  const mcRows: Array<[number, number]> = [[102.5, 101.8], [88, 89.1], [140.2, 139.7], [65.3, 66], [210, 207.4]];
  // Calibration verification + correlation: all three analyzers filled, the level label kept, a less-than result where the
  // grid takes one.
  const cvcNames = ["Made-up Analyzer A", "Made-up Analyzer B", "Made-up Analyzer C"];
  const cvcRows: Array<[string, number, number, number | ReturnType<typeof C>, number]> = [["Cal 1", 5, 5.2, C(5), 4.9], ["Cal 2", 50, 51.1, 49.6, 50.4], ["Cal 3", 150, 148.9, 151.2, 150.8], ["Cal 4", 300, 303.5, 297.7, 301.2], ["Cal 5", 450, 446.2, 455.1, 452.3]];

  const cases: RCase[] = [
    { kind: "cal_ver", ctx: { studyType: "cal_ver" }, typed: gridPoints(calRows, ctxBase.instrumentNames, "cal"), current: {}, rows: calRows.map(([a, b], i) => [`L${i + 1}`, a, b]),
      save: (r) => studyOf("cal_ver", r, ctxBase.instrumentNames) },
    { kind: "cal_ver_correlation", ctx: { studyType: "cal_ver_correlation", instrumentNames: cvcNames },
      typed: cvcRows.map(([label, a, x, y, z], i) => ({ level: i + 1, expectedValue: a, instrumentValues: { [cvcNames[0]]: x, [cvcNames[1]]: y, [cvcNames[2]]: z }, customLabel: label })),
      current: {}, rows: cvcRows.map(([label, a, x, y, z]) => [label, a, x, typeof y === "number" ? y : `<${(y as any).censor_value}`, z]),
      save: (r) => studyOf("cal_ver_correlation", r, cvcNames, { material: "Made-up calibrator" }) },
    { kind: "method_comparison", ctx: { studyType: "method_comparison" }, typed: gridPoints(mcRows, ctxBase.instrumentNames, "mc"), current: {}, rows: mcRows.map(([a, b], i) => [`S${i + 1}`, a, b]),
      save: (r) => studyOf("method_comparison", r, ctxBase.instrumentNames) },
    { kind: "qualitative", ctx: { studyType: "method_comparison", assayType: "qualitative", categories: ["Reactive", "Nonreactive"], instrumentNames: catNames },
      typed: catTyped.map(([s, e, c], i) => ({ level: i + 1, expectedValue: null, instrumentValues: { [catNames[0]]: null, [catNames[1]]: null }, expectedCategory: e, instrumentCategories: { [catNames[1]]: c }, customLabel: s })),
      current: {}, rows: catTyped.map(([s, e, c]) => [s, e.toUpperCase(), c]),
      save: (pts) => studyOf("method_comparison", pay.methodComparisonDataPoints({ points: pts, assayType: "qualitative", qualCategories: ["Reactive", "Nonreactive"], qualPassThreshold: 0.9, gradePreset: "plus", customGrades: [], semiQuantPassThreshold: 0.8 }), catNames) },
    { kind: "precision", ctx: { studyType: "precision" }, typed: prec({ values: [lowVals, highVals, []] }), current: { precision: prec() },
      rows: [...lowVals.map((v: any) => ["Made-up Low", typeof v === "number" ? v : `<${v.censor_value}`]), ...highVals.map((v) => ["Made-up High", v])],
      save: (f) => { const p = pay.buildPrecisionPayload(f); return studyOf("precision", p.dataPoints, ["Made-up Analyzer A"], p.columns); } },
    { kind: "precision_nested", ctx: { studyType: "precision", precisionMode: "advanced" },
      typed: prec({ mode: "advanced", days: 3, runsPerDay: 2, replicatesPerRun: 2, advancedData: [...nested, []] }), current: { precision: prec({ mode: "advanced" }) },
      rows: nested.flatMap((lv, li) => lv.flatMap((day, di) => day.map((v, ci) => [li === 0 ? "Made-up Low" : "Made-up High", `Day ${di + 1}`, `Run ${Math.floor(ci / 2) + 1}`, (ci % 2) + 1, v]))),
      save: (f) => { const p = pay.buildPrecisionPayload(f); return studyOf("precision", p.dataPoints, ["Made-up Analyzer A"], p.columns); } },
    { kind: "lot_to_lot", ctx: { studyType: "lot_to_lot", lotSampleType: "both" }, typed: lotTyped(), current: { lot_to_lot: blankOf(lotTyped(), { numSpecimens: 20, data: pay.lotRows(20, "Normal"), dataAbnormal: pay.lotRows(20, "Abnormal") }) },
      rows: [...lotPairs.map(([c, n], i) => [`S${String(i + 1).padStart(3, "0")}`, "normal", c, n]), ...lotAbn.map(([c, n], i) => [`S${String(i + 1).padStart(3, "0")}`, "ABNORMAL", c, n])],
      save: (f) => studyOf("lot_to_lot", pay.buildLotToLotPayload(f).dataPoints, ["Made-up Analyzer A"]) },
    { kind: "pt_normals", ctx: { studyType: "pt_coag" }, typed: ptForm({ instrument1: { ...ptForm().instrument1, ptValues: [...NORMALS] } }), current: {},
      rows: NORMALS.map((v) => [v]), save: (f) => studyOf("pt_coag", buildPtCoagPayload(f).dataPoints, ["Made-up Coag 1", "Made-up Coag 2"]) },
    { kind: "pt_two_instrument", ctx: { studyType: "pt_coag" }, typed: ptForm({ instrument1: { ...ptForm().instrument1, ptValues: [...NORMALS] }, module2Rows: ptPairs(1.02) }), current: {},
      rows: ptPairs(1.02).map((p) => [p.x, p.y]), save: (f) => studyOf("pt_coag", buildPtCoagPayload(f).dataPoints, ["Made-up Coag 1", "Made-up Coag 2"]) },
    { kind: "pt_lot_change", ctx: { studyType: "pt_coag" }, typed: ptForm({ instrument1: { ...ptForm().instrument1, ptValues: [...NORMALS] }, skipModule3: false, module3Rows: ptPairs(1.03) }), current: {},
      rows: ptPairs(1.03).map((p) => [p.x, p.y]), save: (f) => studyOf("pt_coag", buildPtCoagPayload(f).dataPoints, ["Made-up Coag 1", "Made-up Coag 2"]) },
    { kind: "qc_range", ctx: { studyType: "qc_range", qc: { analytes: ["Made-up Glucose"], levels: ["Normal", "Abnormal"], analyzers: ["Made-up Analyzer A", "Made-up Analyzer B"], numRuns: 15 } },
      typed: qcTyped(), current: { qc_range: blankOf(qcTyped(), { runData: {}, priorLotRuns: {}, showPriorLot: false }) },
      rows: [
        ...[100, 101, 99, 102, 100, 98, 101, 100, 99, 101].map((v) => ["Made-up Glucose", "normal", "Made-up Analyzer A", "", v]),
        ...[250, 252, 248, 251, 249, 250].map((v) => ["made-up glucose", "Abnormal", "Made-up Analyzer B", "New", v]),
        ...[100, 99, 101, 100, 102].map((v) => ["Made-up Glucose", "Normal", "Made-up Analyzer A", "Prior lot", v]),
      ],
      save: (f) => studyOf("qc_range", pay.buildQcRangePayload(f).dataPoints, f.analyzers) },
    { kind: "multi_analyte_coag", ctx: { studyType: "multi_analyte_coag" }, typed: maTyped(), current: { multi_analyte_coag: blankOf(maTyped(), { specimens: Array.from({ length: 24 }, (_, i) => pay.maRow(i + 1)) }) },
      rows: maTyped().specimens.slice(0, 8).map((s) => [s.id, s.ptNew, s.ptOld, s.apttNew, s.apttOld, s.fibNew, s.fibOld].map((c, i) => (i > 0 && c !== "" ? Number(c) : c))),
      save: (f) => studyOf("multi_analyte_coag", pay.buildMultiAnalyteCoagPayload(f).dataPoints, [f.instrument], { cliaAllowableError: f.teaPT }) },
    { kind: "ref_interval", ctx: { studyType: "ref_interval" }, typed: refTyped(), current: { ref_interval: blankOf(refTyped(), { numSpecimens: 20, data: [] }) },
      rows: refTyped().data.map((d: any) => [d.specimenId, typeof d.value === "number" ? d.value : `>${d.value.censor_value}`]),
      save: (f) => studyOf("ref_interval", pay.buildRefIntervalPayload(f).dataPoints, ["Made-up Analyzer A"]) },
    { kind: "sensitivity", ctx: { studyType: "sensitivity" }, typed: sensTyped(), current: { sensitivity: blankOf(sensTyped(), { blanksText: "", lowLevelText: "", loqLevels: [] }) },
      rows: [
        ...["0.1", "0", "0.2,LOT-A", "0.1", "0"].map((l) => { const [v, lot] = l.split(","); return ["Blank", "", "", lot ?? "", Number(v)]; }),
        ...["1.1,,S1", "0.9,,S1", "1.3,,S2", "1,,S2", "1.2,LOT-A,S3", "0.8,LOT-A,S3"].map((l) => { const [v, lot, s] = l.split(","); return ["LoD", "", s, lot, Number(v)]; }),
        ...[5.1, 4.8, 5.3, 5, 4.9].map((v) => ["LoQ", 5, "", "", v]),
      ],
      save: (f) => { const input = pay.buildSensitivityInput(f); return studyOf("sensitivity", { input, results: calculateSensitivity(input) }, ["Made-up Analyzer A"], { cliaAllowableError: 0, teaIsPercentage: 0 }); } },
    { kind: "carryover", ctx: { studyType: "carryover" }, typed: coTyped(), current: { carryover: { units: "mg/dL", data: [] } },
      rows: coTyped().data.map((d) => [d.sequence, d.sample_type === "H" ? "High" : "l", d.value]),
      save: (f) => studyOf("carryover", pay.buildCarryoverPayload(f).dataPoints, ["Made-up Analyzer A"], { cliaAllowableError: 0.01 }) },
    ...(["accuracy_bias", "linearity", "reportable_range"] as const).map((kind): RCase => {
      const typed = kind === "accuracy_bias"
        ? levelsTyped([["QC Low", 40], ["QC High", 200]], [[40, 41, 39, 40, 42, 38, 40, 41, 39, 40], [200, 198, 202, 201, 199, 200, 203, 197, 200, 201]])
        : kind === "linearity"
        ? levelsTyped([["Level 1", 20], ["Level 2", 120], ["Level 3", 250], ["Level 4", 450]], [[20, 21, 19], [120, 119, 121], [250, 252, 248], [450, 447, 453]], { replicatesPerLevel: 3, claimedLow: 10, claimedHigh: 500 })
        : levelsTyped([["Low end", 5.2], ["Mid", 9.8], ["High end", 14.6]], [[5.2, 5.3], [9.8, 9.7], [14.6, 14.5]], { replicatesPerLevel: 2, claimedLow: 5, claimedHigh: 15 });
      return { kind, ctx: { studyType: kind }, typed, current: { [kind]: blankOf(typed, { levels: [], runData: {} }) }, rows: levelsRows(typed),
        save: (f) => studyOf(kind, pay.buildLevelsPayload(kind, f).dataPoints, ["Made-up Analyzer A"]) };
    }),
    { kind: "manual_diff", ctx: { studyType: "manual_diff" }, typed: mdRowsTyped.map(([name, c, p]) => ({ name, manualCount: String(c), referencePct: String(p) })), current: {},
      rows: mdRowsTyped.map((r) => [...r]), save: (rows) => studyOf("manual_diff", mdSave(rows), ["Made-up XN"], { cliaAllowableError: 0 }) },
    { kind: "heparin_range", ctx: { studyType: "heparin_range" }, typed: hepTyped.map((r) => ({ patientCode: r.patientCode, antiXa: String(r.antiXa), aptt: String(r.aptt), inr: String(r.inr), plasma: r.plasma.toLowerCase() })),
      current: {}, rows: hepTyped.map((r) => [r.patientCode, r.antiXa, r.aptt, r.inr, r.plasma]), save: (rows) => studyOf("heparin_range", hepSave(rows), ["Made-up Coag"], { cliaAllowableError: 0, teaIsPercentage: 0 }) },
  ];
  // What the page holds after the import, as the form the save builds from.
  const formAfter = (c: RCase, r: any): any => {
    switch (c.kind) {
      case "cal_ver": case "cal_ver_correlation": case "method_comparison": case "qualitative": return r.forms.grid.points;
      case "pt_normals": { const f = ptForm(); for (const b of r.pt.module1) if (b.index === 0) f.instrument1.ptValues = numsOnly(b.values); return f; }
      case "pt_two_instrument": return { ...ptForm(), instrument1: { ...ptForm().instrument1, ptValues: [...NORMALS] }, module2Rows: r.pt.module2 };
      case "pt_lot_change": return { ...ptForm(), instrument1: { ...ptForm().instrument1, ptValues: [...NORMALS] }, module3Rows: r.pt.module3, skipModule3: false };
      case "manual_diff": return r.manualDiff;
      case "heparin_range": return r.heparin;
      case "precision_nested": return r.forms.precision;
      default: return r.forms[c.kind];
    }
  };
  for (const c of cases) {
    const ctx = { ...ctxBase, ...c.ctx } as Ctx;
    const typedStudy = c.save(c.typed, "typed");
    const typedResults = computeStudyResults(typedStudy);
    check(`R ${c.kind}: the typed study is one the results page can evaluate`, !(typedResults as any)?.notEvaluable, canon(typedResults).slice(0, 200));
    const got = await importAll(c.kind, ctx, c.rows, c.current);
    for (const how of ["csv", "xlsx"] as const) {
      const g = got[how];
      if (g.error) { check(`R ${c.kind} ${how}: the file reads`, false, g.error); continue; }
      const spec = g.spec;
      const t = lib.templateOf(spec);
      check(`R ${c.kind} ${how}: the template has one heading row, the form's columns, and an example row marked and left out`,
        canon(g.sheet.headers) === canon(t.headers) && g.preview.exampleRows.length === 1 && g.preview.exampleRows[0] === 2, `${canon(g.sheet.headers)} example ${g.preview.exampleRows}`);
      check(`R ${c.kind} ${how}: every template column maps on its own`, g.problems.length === 0 && Object.keys(g.mapping).length === t.headers.length, `${g.problems.join(" ")} ${canon(g.mapping)}`);
      check(`R ${c.kind} ${how}: the mapping is one the server keeps as sent`, canon(cleanImportMapping(g.mapping).mapping) === canon(g.mapping), canon(cleanImportMapping(g.mapping)));
      check(`R ${c.kind} ${how}: every row imports, none left out`, g.preview.rejected.length === 0 && g.preview.used.length === c.rows.length && g.preview.rowsRead === c.rows.length,
        `${g.preview.used.length}/${c.rows.length} ${canon(g.preview.rejected.slice(0, 3))}`);
      const importedStudy = c.save(formAfter(c, g.preview.result), "imported");
      check(`R ${c.kind} ${how}: the saved data equals the typed study's`, canon(JSON.parse(importedStudy.dataPoints)) === canon(JSON.parse(typedStudy.dataPoints)), firstDiff(JSON.parse(typedStudy.dataPoints), JSON.parse(importedStudy.dataPoints)));
      check(`R ${c.kind} ${how}: the calculated results are identical`, canon(computeStudyResults(importedStudy)) === canon(typedResults), firstDiff(typedResults, computeStudyResults(importedStudy)));
    }
  }
  // Every kind VeritaCheck offers has a round trip above, and every study type in the picker offers one.
  const PICKER = ["cal_ver", "method_comparison", "cal_ver_correlation", "precision", "lot_to_lot", "pt_coag", "qc_range", "multi_analyte_coag", "ref_interval", "sensitivity", "carryover", "accuracy_bias", "linearity", "reportable_range", "manual_diff", "heparin_range"];
  const { STUDY_IMPORT_KINDS } = await import("../../shared/studyFileImport");
  check("R. every import kind has a round trip here", STUDY_IMPORT_KINDS.every((k) => cases.some((c) => c.kind === k)), STUDY_IMPORT_KINDS.filter((k) => !cases.some((c) => c.kind === k)).join(","));
  check("R. every study type in the picker offers an import", PICKER.every((t) => lib.importKindsFor({ studyType: t, assayType: "quantitative", precisionMode: "simple" }).length > 0));

  // A second PT/INR instrument: rows go to the instrument named on them.
  {
    const ctx = { ...ctxBase, studyType: "pt_coag", ptInstruments: ["Made-up Coag 1", "Made-up Coag 1B"] } as Ctx;
    const g = (await importAll("pt_normals", ctx, [["Made-up Coag 1", 11.8], ["made-up coag 1b", 12.0], ["Made-up Coag 1", "<9"], ["Made-up Coag 9", 12]], {})).csv;
    const m1 = g.preview.result.pt.module1;
    check("R pt_normals: rows go to the instrument they name, a censored PT kept as typed, an unknown instrument left out",
      m1.length === 2 && m1[0].values[0] === 11.8 && m1[0].values[1]?.censor_direction === "below" && m1[1].index === 1 && m1[1].values[0] === 12
      && g.preview.rejected.length === 1 && /Instrument "Made-up Coag 9" is not one this study has/.test(g.preview.rejected[0].reason), canon(g.preview));
  }

  // ── X. Rows left out, with the row number and the reason ──────────────────────────────────────────────────────────────
  {
    const ctx = { ...ctxBase, studyType: "ref_interval" } as Ctx;
    const g = (await importAll("ref_interval", ctx, [
      ["S001", 140], ["S002", "1,5"], ["S003", "1,250"], ["S004", "140 mmol/L"], ["S005", "high"], ["S006", ""], ["MRN 1234567", 141], ["S008", "<135"], ["S009", " 139.5 "],
    ], { ref_interval: refTyped() })).csv;
    const why = (row: number) => g.preview.rejected.find((r: any) => r.row === row)?.reason ?? "";
    check("X1. a comma decimal is refused with its reason, not read as 1", /uses a comma as the decimal mark; write it with a point \(1\.5\)/.test(why(4)), why(4));
    check("X2. a thousands comma is refused", /has a comma; write numbers with no thousands separator/.test(why(5)), why(5));
    check("X3. a units suffix is refused", /has units or text after the number/.test(why(6)), why(6));
    check("X4. text is refused as not a number", /"high" is not a number/.test(why(7)), why(7));
    check("X5. a missing value is refused", /Result value is missing/.test(why(8)), why(8));
    check("X6. rows around them import; a censored result where typing takes one; spaces trimmed", g.preview.used.map((r: any) => r.row).join(",") === "3,9,10,11"
      && g.preview.result.forms.ref_interval.data[2].value?.censor_direction === "below" && g.preview.result.forms.ref_interval.data[3].value === 139.5, g.preview.used.map((r: any) => r.row).join(","));
    check("X7. a patient-looking specimen id warns, and imports", g.preview.warnings.some((w: string) => /Row 9, Specimen ID: looks like a medical record number/.test(w)) && g.preview.used.some((r: any) => r.row === 9), canon(g.preview.warnings));
    check("X8. counts: rows read, imported, left out", g.preview.rowsRead === 9 && g.preview.used.length === 4 && lib.importClaim(g.preview, "x.csv").rowsLeftOut === 5);
    check("X9. the minimum is shown against what was imported (4 of 20 specimens)", g.preview.have === 4 && g.preview.need === 20 && g.preview.unit === "specimen");
  }
  {
    const ctx = { ...ctxBase, studyType: "accuracy_bias" } as Ctx;
    const g = (await importAll("accuracy_bias", ctx, [["QC Low", 40, 40.1], ["QC Low", 41, 40.3], ["QC Low", 40, "<5"], ["QC High", 200, 201], ["L3", 1, 1], ["L4", 2, 2], ["L5", 3, 3]], {})).csv;
    const r = g.preview.rejected.map((x: any) => `${x.row}:${x.reason}`).join(" | ");
    check("X10. an assigned value that changes within a level is refused, naming the level's first row", /4:Assigned value 41 differs from 40 on row 3/.test(r), r);
    check("X11. a censored result where the cell takes plain numbers is refused", /5:Replicate value "<5" is a less-than or greater-than result/.test(r), r);
    check("X12. a fifth accuracy level is refused (the form takes 4)", /9:The form takes up to 4 levels; "L5" would be one more/.test(r), r);
  }
  {
    const ctx = { ...ctxBase, studyType: "precision" } as Ctx;
    const g = (await importAll("precision", ctx, [["A", 1], ["B", 2], ["C", 3], ["D", 4]], { precision: prec() })).csv;
    check("X13. a fourth precision level is refused", g.preview.rejected.length === 1 && /The form takes up to 3 levels; "D" would be a fourth/.test(g.preview.rejected[0].reason));
    const n = (await importAll("precision_nested", { ...ctx, precisionMode: "advanced" } as Ctx, [["A", "1", "1", 1, 5], ["A", "1", "1", 1, 5.1], ["A", "1", "1", 9, 5.2]], { precision: prec() })).csv;
    const r = n.preview.rejected.map((x: any) => `${x.row}:${x.reason}`).join(" | ");
    check("X14. a repeated replicate and one past 5 are refused", /4:A second value for A, day 1, run 1, replicate 1/.test(r) && /5:The form takes replicates 1 to 5 in a run/.test(r), r);
  }
  {
    const ctx = { ...ctxBase, studyType: "qc_range", qc: { analytes: ["Made-up Glucose"], levels: ["Normal"], analyzers: ["Made-up Analyzer A"], numRuns: 15 } } as Ctx;
    const g = (await importAll("qc_range", ctx, [["Made-up Glucose", "Normal", "Made-up Analyzer A", "", 100], ["Made-up Glucose", "Level 3", "Made-up Analyzer A", "", 101], ["Made-up Sodium", "Normal", "Made-up Analyzer A", "", 140]], { qc_range: qcTyped() })).csv;
    const r = g.preview.rejected.map((x: any) => `${x.row}:${x.reason}`).join(" | ");
    check("X15. an unknown level and an analyte not on the form are refused, naming what the form has", /4:Level "Level 3" is not one this study has \(Normal\)/.test(r) && /5:Analyte "Made-up Sodium" is not one this study has/.test(r), r);
    const empty = (await importAll("qc_range", { ...ctx, qc: { analytes: [], levels: ["Normal"], analyzers: ["A"], numRuns: 15 } } as Ctx, [["Made-up Glucose", "Normal", "A", "", 100]], {})).csv;
    check("X16. with no analyte on the form, the row says to add it there first", /not on the form; add the study's analyte names on the form first/.test(empty.preview.rejected[0]?.reason ?? ""), canon(empty.preview.rejected));
  }
  {
    const s = (await importAll("sensitivity", { ...ctxBase, studyType: "sensitivity" } as Ctx, [["Blank", "", "", "", 0.1], ["Spike", "", "", "", 1], ["LoQ", "", "", "", 5], ["Low", "", "S,1", "", 1]], {})).csv;
    const r = s.preview.rejected.map((x: any) => `${x.row}:${x.reason}`).join(" | ");
    check("X17. sensitivity: an unknown material, an LoQ row with no expected concentration, a sample with a comma", /4:Material \(Blank, Low or LoQ\) "Spike" is not one this study has/.test(r) && /5:LoQ expected concentration is missing/.test(r) && /6:A lot or sample can't contain a comma/.test(r), r);
    const co = (await importAll("carryover", { ...ctxBase, studyType: "carryover" } as Ctx, [[1, "Low", 10], [1, "High", 500], [2, "Mid", 300]], {})).csv;
    const r2 = co.preview.rejected.map((x: any) => `${x.row}:${x.reason}`).join(" | ");
    check("X18. carryover: a repeated sequence and an unknown material are refused", /4:Sequence 1 is on row 3 too/.test(r2) && /5:Material \(High or Low\) "Mid" is not one this study has/.test(r2), r2);
    const q = (await importAll("qualitative", { ...ctxBase, studyType: "method_comparison", assayType: "qualitative", categories: ["Positive", "Negative"] } as Ctx, [["S1", "Positive", "Equivocal"], ["S2", "Positive", ""]], {})).csv;
    const r3 = q.preview.rejected.map((x: any) => `${x.row}:${x.reason}`).join(" | ");
    check("X19. qualitative: a result that isn't one of the study's categories, and a row with no comparison result", /3:Made-up Analyzer B result "Equivocal" is not one this study has \(Positive, Negative\)/.test(r3) && /4:Made-up Analyzer B result is missing/.test(r3), r3);
    const pq = (await importAll("precision", { ...ctxBase, studyType: "precision" } as Ctx, [["Level A", 1], ["level  a", 2], ["LEVEL A", 3]], { precision: prec() })).csv;
    check("X19b. a level written with other case or spacing is the same level, named as the file first wrote it", pq.preview.result.forms.precision.levels === 1 && pq.preview.result.forms.precision.levelNames[0] === "Level A" && pq.preview.result.forms.precision.values[0].length === 3);
    const lt = (await importAll("lot_to_lot", { ...ctxBase, studyType: "lot_to_lot", lotSampleType: "both" } as Ctx, [["S1", "Borderline", 1, 2]], {})).csv;
    check("X20. lot-to-lot: an unknown cohort is refused", /Cohort "Borderline" is not one this study has \(Normal, Abnormal\)/.test(lt.preview.rejected[0]?.reason ?? ""));
    const h = (await importAll("heparin_range", { ...ctxBase, studyType: "heparin_range" } as Ctx, [["DOB 01/02/1960", 0.4, 70, "", "Fresh"]], {})).csv;
    check("X21. heparin: a patient code that looks like a date of birth warns and still imports", h.preview.used.length === 1 && h.preview.warnings.some((w: string) => /date of birth/i.test(w)));
    const hd = lib.importSpec("ref_interval", ctx0());
    const sheet = lib.csvSheet("Patient Name,Value\r\nS1,140\r\n") as any;
    const p = lib.previewImport(hd, ctx0(), sheet, { specimen: "Patient Name", value: "Value" }, {}, "MRN 4455667 results.csv");
    check("X22. a column headed like patient information and a file name that looks like one both warn", p.warnings.some((w) => /"Patient Name", chosen for Specimen ID, is headed like patient information/.test(w)) && p.warnings.some((w) => /file's name looks like/.test(w)) && p.used.length === 1, canon(p.warnings));
    const ex = lib.csvSheet(`Specimen ID,Value\r\nS1,140,${lib.EXAMPLE_NOTE}\r\nS2,141\r\n`) as any;
    const pe = lib.previewImport(hd, ctx0(), ex, { specimen: "Specimen ID", value: "Value" }, {}, "x.csv");
    check("X23. a row still carrying the template's example note is left out and listed, the rest import", pe.exampleRows.join() === "2" && pe.used.length === 1 && pe.used[0].row === 3);
    const map = lib.mappingProblems(hd, ["Specimen ID", "Value"], { specimen: "Value", value: "Value" });
    check("X24. a column chosen for two fields is refused before any row is read", map.some((m) => /"Value" is chosen for both Specimen ID and Result value/.test(m)), canon(map));
  }
  function ctx0() { return { ...ctxBase, studyType: "ref_interval" } as any; }

  // ── L. The older imports against main's code: the same reading, columns and fill for good files; values read strictly ──
  {
    const files: Array<[string, string, string[], Record<string, string>?]> = [
      ["cal_ver", "Level,Expected,Run 1\r\n1,0.3,0.31\r\n2,7.0,7.37\r\n\r\n3,13.8,14.25\r\n", ["Made-up Analyzer A", "Made-up Analyzer B"]],
      ["cal_ver", "Level,Expected,Run 1\r\n1,0.3,0.31\r\n2,7.0,7.37\r\n\r\n3,13.8,14.25\r\n", ["Made-up Analyzer A", "Made-up Analyzer B"], { assigned: "Expected", measured: "Run 1", levelLabel: "Level" }],
      ["cal_ver", "Lvl\tTarget\tObserved\n1\t50\t51\n2\t-1\t3\n3\t1,5\t5 mg/dL\n", ["Made-up Analyzer A"]],
      ["cal_ver", "Assigned,Measured\n10,abc\n,20\n30,31\n", ["Made-up Analyzer A"]],
      ["method_comparison", "Sample ID,Primary Result,Comparison Result\nS1,102.5,101.8\nS2,88,89.1\nS3,-4,5\n", ["Made-up Analyzer A", "Made-up Analyzer B", "Made-up Analyzer C"]],
      ["method_comparison", "Specimen,Value A,Value B\n\"S,1\",1,2\nS2,3,4\n", ["Made-up Analyzer A", "Made-up Analyzer B"]],
      ["method_comparison", "id,x,y\n1,2,3\n", ["Made-up Analyzer A", "Made-up Analyzer B"]],
      ["method_comparison", "Sample ID,Primary Result,Comparison Result\nS1,98.6 mg/dL,99.1\nS2,\"1,250\",1240\nS3,12.5,12.4\n", ["Made-up Analyzer A", "Made-up Analyzer B"]],
    ];
    const rowsIn = (errors: string[]) => [...new Set(errors.map((e) => Number(/^Row (\d+):/.exec(e)?.[1])))].sort((a, b) => a - b);
    files.forEach(([studyType, text, names, chosen], i) => {
      const kind = studyType as "cal_ver" | "method_comparison";
      const spec = lib.importSpec(kind, { ...ctxBase, studyType, instrumentNames: names } as any);
      const was = mainCsv(text);
      const sheet = lib.legacyCsvSheet(text) as any;
      check(`L${i + 1}a. ${studyType}: the file reads as main read it`, canon(sheet.headers) === canon(was.headers) && canon(sheet.rows.map((r: any) => r.cells)) === canon(was.rows));
      const auto = lib.startingMapping(spec, sheet.headers, null).mapping;
      check(`L${i + 1}b. ${studyType}: columns chosen as main chose them`, canon(auto) === canon(mainAutoMap(studyType, was.headers)), `${canon(auto)} vs ${canon(mainAutoMap(studyType, was.headers))}`);
      const mapping = chosen ?? auto;
      const old = mainValidateAndImport(studyType, was.headers, was.rows, chosen ?? mainAutoMap(studyType, was.headers), names);
      const mp = lib.mappingProblems(spec, sheet.headers, mapping);
      if (mp.length) { check(`L${i + 1}c. ${studyType}: the same mapping problem stops it`, !old.ok, mp.join(" ")); return; }
      const p = lib.previewImport(spec, { ...ctxBase, studyType, instrumentNames: names } as any, sheet, mapping, {}, "x.csv");
      const ours = p.rejected.filter((r) => !r.reason.startsWith("No values"));
      const ourRows = [...new Set(ours.map((r) => r.row))];
      check(`L${i + 1}c. ${studyType}: every row main refused is still refused`, rowsIn(old.errors).every((r) => ourRows.includes(r)), `${canon(ourRows)} vs ${canon(rowsIn(old.errors))}`);
      if (!ours.length) {
        check(`L${i + 1}d. ${studyType}: a good file: the same warnings`, canon(p.warnings) === canon(old.warnings), `${canon(p.warnings)} vs ${canon(old.warnings)}`);
        check(`L${i + 1}e. ${studyType}: a good file: the grid filled exactly as main filled it`, canon(p.result.forms.grid!.points) === canon(old.points), firstDiff(old.points, p.result.forms.grid!.points));
      } else {
        check(`L${i + 1}d. ${studyType}: a row that can't be used still stops the import`, p.blocking && old.errors.length + ours.length > 0);
      }
    });

    // The old behaviour is gone: main read "1,5" as 1, "5 mg/dL" as 5, "98.6 mg/dL" as 98.6 and "1,250" as 1, and imported them.
    const [, tabText, tabNames] = files[2];
    const tabOld = mainValidateAndImport("cal_ver", mainCsv(tabText).headers, mainCsv(tabText).rows, mainAutoMap("cal_ver", mainCsv(tabText).headers), tabNames);
    check("L9a. main's import took \"1,5\" as 1 and \"5 mg/dL\" as 5 with no error", tabOld.ok && tabOld.points[2].expectedValue === 1 && tabOld.points[2].instrumentValues["Made-up Analyzer A"] === 5, canon(tabOld.points[2]));
    const tabSpec = lib.importSpec("cal_ver", { ...ctxBase, studyType: "cal_ver", instrumentNames: tabNames } as any);
    const tabSheet = lib.legacyCsvSheet(tabText) as any;
    const tabNew = lib.previewImport(tabSpec, { ...ctxBase, studyType: "cal_ver", instrumentNames: tabNames } as any, tabSheet, lib.startingMapping(tabSpec, tabSheet.headers, null).mapping, {}, "x.csv");
    const tabWhy = tabNew.rejected.filter((r) => r.row === 4).map((r) => r.reason).join(" | ");
    check("L9b. now both are refused on row 4 with the reasons every kind gives, and the file can't be imported", tabNew.blocking
      && /Assigned\/Expected value "1,5" uses a comma as the decimal mark; write it with a point \(1\.5\)\./.test(tabWhy)
      && /Measured\/Instrument result "5 mg\/dL" has units or text after the number; put only the number in the cell\./.test(tabWhy), tabWhy);
    const [, mcText, mcNames] = files[7];
    const mcOld = mainValidateAndImport("method_comparison", mainCsv(mcText).headers, mainCsv(mcText).rows, mainAutoMap("method_comparison", mainCsv(mcText).headers), mcNames);
    check("L9c. main's method comparison import took \"98.6 mg/dL\" as 98.6 and \"1,250\" as 1 with no error", mcOld.ok && mcOld.points[0].instrumentValues["Made-up Analyzer A"] === 98.6 && mcOld.points[1].instrumentValues["Made-up Analyzer A"] === 1, canon(mcOld.points.slice(0, 2)));
    const mcSpec = lib.importSpec("method_comparison", { ...ctxBase, studyType: "method_comparison", instrumentNames: mcNames } as any);
    const mcSheet = lib.legacyCsvSheet(mcText) as any;
    const mcNew = lib.previewImport(mcSpec, { ...ctxBase, studyType: "method_comparison", instrumentNames: mcNames } as any, mcSheet, lib.startingMapping(mcSpec, mcSheet.headers, null).mapping, {}, "x.csv");
    const mcWhy = mcNew.rejected.map((r) => `${r.row}:${r.reason}`).join(" | ");
    check("L9d. now both are refused with their reasons, and the file can't be imported", mcNew.blocking
      && /2:Primary instrument result "98\.6 mg\/dL" has units or text after the number/.test(mcWhy) && /3:Primary instrument result "1,250" has a comma; write numbers with no thousands separator/.test(mcWhy), mcWhy);
    const cen = lib.previewImport(tabSpec, { ...ctxBase, studyType: "cal_ver", instrumentNames: tabNames } as any, lib.legacyCsvSheet("Lvl\tTarget\tObserved\n1\t5\t<5\n2\t50\t51\n3\t100\t>99\n") as any, { assigned: "Target", measured: "Observed" }, {}, "x.csv");
    check("L9e. a less-than or greater-than result goes in as the grid takes it typed", !cen.blocking && (cen.result.forms.grid!.points[0].instrumentValues["Made-up Analyzer A"] as any)?.censor_direction === "below" && (cen.result.forms.grid!.points[2].instrumentValues["Made-up Analyzer A"] as any)?.censor_direction === "above");
  }

  // ── S. The server ──────────────────────────────────────────────────────────────────────────────────────────────────
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";
  const PW = ["Imp", "ort", "7x!"].join("-");
  const call = async (method: string, p: string, body?: unknown, token?: string, labId?: number) => {
    const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(labId ? { "X-Active-Lab-Id": String(labId) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    let json: any = {}; try { json = await r.json(); } catch {}
    return { status: r.status, body: json };
  };
  const stamp = Date.now();
  const register = async (tag: string) => {
    const email = `it-import-${tag}-${stamp}@example.com`;
    const r = await call("POST", "/api/auth/register", { email, password: PW, name: `IT Import ${tag}`, hipaa_acknowledged: true });
    return { email, id: Number(r.body?.user?.id), token: r.body?.token as string };
  };
  const signIn = async (u: { id: number; email: string }) => {
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(u.id);
    return (await call("POST", "/api/auth/login", { email: u.email, password: PW })).body?.token as string;
  };
  try {
    const O = await register("owner"), V = await register("viewer"), X = await register("other"), S = await register("support");
    const lab = Number((await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: O.email, labName: "IT Import Lab", plan: "hospital" })).body?.labId);
    const other = Number((await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: X.email, labName: "IT Other Customer", plan: "hospital" })).body?.labId);
    await call("POST", "/api/admin/create-lab-invite", { secret: ADMIN, labId: lab, email: V.email, role: "staff" });
    const sup = await call("POST", "/api/admin/vls-support/user", { secret: ADMIN, email: S.email, enabled: true });
    // The support login keeps its registration session (a Veritas login signs in again through its own checks).
    const oTok = await signIn(O), vTok = await signIn(V), xTok = await signIn(X), sTok = S.token;
    check("S0. labs, a view-only seat and a support login", lab > 0 && other > 0 && sup.status === 200 && !!oTok && !!vTok && !!xTok && !!sTok);
    const M = `/api/labs/${lab}/veritacheck/import-mappings`;

    // Remembered mapping
    const put = await call("PUT", `${M}/precision`, { mapping: { level: "Control Level", value: "Result" } }, oTok, lab);
    const got = await call("GET", M, undefined, vTok, lab);
    check("S1. the owner saves the lab's columns for an import kind; a view-only member reads them back", put.status === 200 && got.status === 200 && canon(got.body?.mappings?.precision?.mapping) === canon({ level: "Control Level", value: "Result" }) && got.body.mappings.precision.updated_by_name === "IT Import owner", canon(got.body));
    const again = await call("PUT", `${M}/precision`, { mapping: { level: "Lvl", value: "Value" } }, oTok, lab);
    check("S2. the next save replaces it (one per kind)", again.status === 200 && (sqlite.prepare("SELECT COUNT(*) n FROM veritacheck_import_mappings WHERE lab_id = ? AND import_kind = 'precision'").get(lab) as any).n === 1);
    const spec = lib.importSpec("precision", { ...ctxBase, studyType: "precision" } as any);
    const start = lib.startingMapping(spec, ["Value", "Lvl", "Other"], (await call("GET", M, undefined, oTok, lab)).body.mappings.precision.mapping);
    check("S3. the remembered columns map the next file of that kind", start.fromRemembered === 2 && start.mapping.level === "Lvl" && start.mapping.value === "Value");
    check("S4. an unknown kind and a bad mapping are refused", (await call("PUT", `${M}/not_a_kind`, { mapping: {} }, oTok, lab)).status === 400 && (await call("PUT", `${M}/precision`, { mapping: { "bad key!": "x" } }, oTok, lab)).status === 400);
    check("S5. a view-only seat can't save columns", (await call("PUT", `${M}/precision`, { mapping: { value: "x" } }, vTok, lab)).status === 403);
    const xRead = await call("GET", M, undefined, xTok, lab), xPut = await call("PUT", `${M}/precision`, { mapping: { value: "x" } }, xTok, lab);
    check("S6. another customer reads and saves nothing in this lab", xRead.status === 403 && xPut.status === 403, `${xRead.status} ${xPut.status}`);
    const sPut = await call("PUT", `${M}/precision`, { mapping: { value: "x" } }, sTok, lab);
    check("S7. a Veritas support login can't save import columns", sPut.status === 403 && /veritas/i.test(String(sPut.body?.error ?? "")), `${sPut.status} ${canon(sPut.body)}`);
    check("S7b. nothing they sent was kept", (await call("GET", M, undefined, oTok, lab)).body.mappings.precision.mapping.level === "Lvl");

    // A study saved with a file import
    const c = cases.find((x) => x.kind === "precision")!;
    const imp = (await importAll("precision", { ...ctxBase, studyType: "precision" } as Ctx, c.rows, c.current)).csv;
    const form = imp.preview.result.forms.precision;
    const built = pay.buildPrecisionPayload(form);
    const claim = { ...lib.importClaim(imp.preview, "C:\\fakepath\\made-up-precision.xlsx"), importedByName: "Someone Else", importedByUserId: 999 };
    const body = {
      testName: "Made-up Glucose", instrument: "Made-up Analyzer A", analyst: "IT", date: "2026-12-01", studyType: "precision", cliaAllowableError: 0.1,
      teaIsPercentage: 1, teaUnit: "%", cliaAbsoluteFloor: null, cliaAbsoluteUnit: null, cliaPresetLabel: "Lab-defined",
      dataPoints: JSON.stringify(built.dataPoints), instruments: JSON.stringify(["Made-up Analyzer A"]), status: "pass", createdAt: new Date().toISOString(), ...built.columns,
    };
    const count = () => (sqlite.prepare("SELECT COUNT(*) n FROM studies WHERE lab_id = ?").get(lab) as any).n as number;
    const before = count();
    const bad = await call("POST", `/api/labs/${lab}/studies`, { ...body, fileImports: [{ ...claim, rowsLeftOut: 7 }] }, oTok, lab);
    check("S8. a claim whose counts don't add up is refused, nothing saved", bad.status === 400 && bad.body?.code === "BAD_FILE_IMPORTS" && count() === before, `${bad.status} ${canon(bad.body)} ${before}/${count()}`);
    const made = await call("POST", `/api/labs/${lab}/studies`, { ...body, fileImports: [claim] }, oTok, lab);
    const id = Number(made.body?.id);
    const row = sqlite.prepare("SELECT * FROM studies WHERE id = ?").get(id) as any;
    const rec = JSON.parse(row?.file_imports || "[]");
    check("S9. the study keeps the import: file name (no folders), kind and counts", made.status === 200 && rec.length === 1 && rec[0].fileName === "made-up-precision.xlsx" && rec[0].importKind === "precision" && rec[0].rowsRead === c.rows.length && rec[0].rowsImported === c.rows.length && rec[0].rowsLeftOut === 0, canon(rec));
    check("S10. who imported it comes from the session, never the body", rec[0].importedByUserId === O.id && rec[0].importedByName === "IT Import owner" && /^\d{4}-\d{2}-\d{2}$/.test(rec[0].importedOn), canon(rec[0]));
    const audit = sqlite.prepare("SELECT * FROM audit_log WHERE entity_type = 'study_file_import' AND entity_id = ?").all(String(id)) as any[];
    check("S11. one audit row for the import, by the importer", audit.length === 1 && audit[0].user_id === O.id && audit[0].module === "veritacheck" && JSON.parse(audit[0].after_json).fileName === "made-up-precision.xlsx");
    check("S12. the import changed nothing else: the stored verdict is the typed study's", row.status === "pass" && canon(JSON.parse(row.data_points)) === canon(JSON.parse(c.save(c.typed, "typed").dataPoints)));
    const read = await call("GET", `/api/labs/${lab}/studies/${id}`, undefined, oTok, lab);
    const lines = fileImportLines(read.body);
    check("S13. the study as the results page reads it carries the record, and its line reads plainly", lines.length === 1 && lines[0] === `Imported from file "made-up-precision.xlsx" (Precision: ${c.rows.length} rows imported) by IT Import owner on ${rec[0].importedOn}.`, canon(lines));
    const putDraft = await call("PUT", `/api/labs/${lab}/studies/${id}`, { ...body, status: "draft" }, oTok, lab);
    check("S14. a later save with no import keeps the record", putDraft.status === 200 && JSON.parse((sqlite.prepare("SELECT file_imports FROM studies WHERE id = ?").get(id) as any).file_imports).length === 1);
    const second = { fileName: "made-up-more.csv", importKind: "precision", rowsRead: 5, rowsImported: 4, rowsLeftOut: 1 };
    const put2 = await call("PUT", `/api/labs/${lab}/studies/${id}`, { ...body, fileImports: [second] }, oTok, lab);
    const rec2 = JSON.parse((sqlite.prepare("SELECT file_imports FROM studies WHERE id = ?").get(id) as any).file_imports);
    check("S15. a later import is added to the records", put2.status === 200 && rec2.length === 2 && rec2[1].fileName === "made-up-more.csv" && fileImportLines({ fileImports: rec2 })[1].includes("4 rows imported, 1 left out of 5 read"), canon(rec2));
    const vPut = await call("PUT", `/api/labs/${lab}/studies/${id}`, { ...body, fileImports: [second] }, vTok, lab);
    const xPutS = await call("PUT", `/api/labs/${other}/studies/${id}`, { ...body, fileImports: [second] }, xTok, other);
    const sPutS = await call("PUT", `/api/labs/${lab}/studies/${id}`, { ...body, status: "draft", fileImports: [second] }, sTok, lab);
    const sPutPlain = await call("PUT", `/api/labs/${lab}/studies/${id}`, { ...body, status: "draft" }, sTok, lab);
    const rec3 = JSON.parse((sqlite.prepare("SELECT file_imports FROM studies WHERE id = ?").get(id) as any).file_imports);
    check("S16. a view-only seat can't save an import into a study", vPut.status === 403, String(vPut.status));
    check("S17. another customer can't reach the study through their own lab", xPutS.status === 404, String(xPutS.status));
    check("S18. a Veritas support login can't import into a study (the same save without an import goes through)", sPutS.status === 403 && /veritas/i.test(String(sPutS.body?.error ?? "")) && sPutPlain.status === 200, `${sPutS.status} ${canon(sPutS.body)} plain=${sPutPlain.status}`);
    check("S19. none of the refused saves added a record", rec3.length === 2);
    check("S20. a claim of a kind VeritaCheck doesn't offer is refused", (await call("PUT", `/api/labs/${lab}/studies/${id}`, { ...body, fileImports: [{ ...second, importKind: "nope" }] }, oTok, lab)).status === 400);
    // An amendment carries the data it was given, so it carries where that data came from.
    const signedCopy = Number(sqlite.prepare("INSERT INTO studies (user_id, lab_id, test_name, instrument, analyst, date, study_type, clia_allowable_error, data_points, instruments, status, created_at, file_imports, lifecycle_state) SELECT user_id, lab_id, test_name, instrument, analyst, date, study_type, clia_allowable_error, data_points, instruments, 'pass', created_at, file_imports, 'finalized' FROM studies WHERE id = ?").run(id).lastInsertRowid);
    const amend = await call("POST", `/api/labs/${lab}/studies/${signedCopy}/amend`, {}, oTok, lab);
    const amended = sqlite.prepare("SELECT file_imports, amends_study_id FROM studies WHERE id = ?").get(Number(amend.body?.id)) as any;
    check("S20b. an amendment of an imported study keeps its import records", amend.status === 200 && amended?.amends_study_id === signedCopy && JSON.parse(amended.file_imports || "[]").length === 2, `${amend.status} ${canon(amend.body).slice(0, 200)}`);

    // The PDF: the record prints after everything else, for every study type; a study with none is unchanged.
    const st = studyRowToClient(sqlite.prepare("SELECT * FROM studies WHERE id = ?").get(id));
    const html = pdf.buildPrecisionHTML(st, computeStudyResults(st));
    const withRec = pdf.withFileImportRecord(html, st);
    check("S21. the PDF's HTML gains the import lines just before </body>", withRec.includes("Data imported from a file") && withRec.indexOf("made-up-precision.xlsx") > html.lastIndexOf("LABORATORY DIRECTOR OR DESIGNEE") && withRec.endsWith(html.slice(html.lastIndexOf("</body>"))));
    check("S22. a study with no import prints exactly as before", pdf.withFileImportRecord(html, { ...st, fileImports: null }) === html);
    check("S23. text in the record is escaped", pdf.withFileImportRecord("<body></body>", { fileImports: JSON.stringify([{ ...rec[0], fileName: "<b>x</b>.csv" }]) }).includes("&lt;b&gt;x&lt;/b&gt;.csv"));
    const bodies = ["buildCalVerHTML", "buildMethodCompHTML", "buildLotToLotHTML", "buildPTCoagHTML", "buildQCRangeHTML", "buildMultiAnalyteCoagHTML", "buildRefIntervalHTML", "buildLinearityHTML"].filter((n) => typeof (pdf as any)[n] === "function");
    check("S24. every exported study builder ends its HTML with </body>, where the record goes", bodies.length >= 6 && /<\/body>\s*<\/html>\s*$/.test(html));
  } finally {
    server.close();
  }
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
