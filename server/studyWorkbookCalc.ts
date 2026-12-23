// server/studyWorkbookCalc.ts
//
// B14d (2026-12-01): the Calculations sheet of a VeritaCheck study's Excel report. For every study type it lays out the
// values the report used (after the laboratory's exclusions and its censoring policy) and, under them, a live Excel
// formula for each statistic the report prints: means, SDs, CVs, recoveries, biases, regression lines with a closed form,
// counts and the pass or fail each rule gives. Each formula cell carries the product's own value as its saved result,
// so the workbook opens showing the report's numbers and Excel's recalculation can be compared with them
// (tests/integration/study-exports.test.ts evaluates every formula and compares it with computeStudyResults).
//
// A statistic with no closed-form Excel formula (weighted Deming, Passing-Bablok and their intervals, the nested ANOVA
// components of an advanced precision study, a table factor) is written as the product's value with a note naming the
// method; it is never dressed up as a formula. Pure: no ExcelJS here, so the test can rebuild the same model.

import { deepResolveCensored, criterionForm } from "../client/src/lib/studyResults";
import { olsTCritical } from "../client/src/lib/calculations";
import { lotCohortsFor, pairInCohort } from "@shared/lotToLotCohort";
import { lowLevelSamples, lodFactorMethodOf, LOD_FACTOR_FORMULA } from "@shared/lodFactor";
import { normalizeHeparinInput, HEPARIN_INR_LIMIT, HEPARIN_MIN_SAMPLES, HEPARIN_MAX_PATIENT_PCT } from "@shared/heparinRange";
import { REGRESSION_CI_METHOD, REGRESSION_ROW_TYPE, type RegressionModel } from "@shared/regressionModel";

export type CellKind = "section" | "head" | "label" | "text" | "input" | "calc" | "value" | "note";

export interface WCell {
  kind: CellKind;
  v?: string | number | null; // a value written as it is (an input, a label, or a value with no closed form)
  f?: string;                 // a live Excel formula, without the leading "="
  exp?: number | string;      // the product's own value: the formula's saved result
  dp?: number;                // decimals, as the report prints them
  status?: "pass" | "fail";   // a pass or fail colour
  wide?: boolean;             // a sentence that runs across the rest of the row
}

export interface KeyStat { label: string; ref: string; exp: number | string; dp?: number }

export const colLetter = (n: number): string => {
  let s = "";
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
};
export const A1 = (r: number, c: number) => `${colLetter(c)}${r}`;
const ABS = (r: number, c: number) => `$${colLetter(c)}$${r}`;
const RANGE = (r1: number, c1: number, r2: number, c2: number) => `${A1(r1, c1)}:${A1(r2, c2)}`;

const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const EPS = "0.000000001"; // the 1e-9 floating-point allowance the product's pass rules add

export class SheetModel {
  cells = new Map<string, WCell>();
  merges: string[] = [];
  widths = new Map<number, number>();
  /** Every table's heading row and its first and last column, for the auto-filter and row banding (CLAUDE.md section 6). */
  heads: Array<{ row: number; c0: number; c1: number }> = [];
  r = 1;
  maxCol = 1;
  constructor(public name: string, public span = 10) {}
  put(r: number, c: number, cell: WCell): string {
    this.cells.set(A1(r, c), cell);
    this.maxCol = Math.max(this.maxCol, c);
    return A1(r, c);
  }
  section(text: string) {
    if (this.r > 1) this.r++;
    this.put(this.r, 1, { kind: "section", v: text });
    this.merges.push(`${A1(this.r, 1)}:${A1(this.r, this.span)}`);
    this.r++;
  }
  note(text: string) {
    this.put(this.r, 1, { kind: "note", v: text });
    this.merges.push(`${A1(this.r, 1)}:${A1(this.r, this.span)}`);
    this.r++;
  }
  head(cols: string[], c0 = 1) {
    cols.forEach((h, i) => this.put(this.r, c0 + i, { kind: "head", v: h }));
    if (cols.length) this.heads.push({ row: this.r, c0, c1: c0 + cols.length - 1 });
    this.r++;
  }
  /** One statistic on its own row: label in A, the cell in B, how it is worked out in C. Skipped when cell is null. */
  stat(label: string, cell: WCell | null, how = ""): string | null {
    if (!cell) return null;
    this.put(this.r, 1, { kind: "label", v: label });
    const at = this.put(this.r, 2, cell);
    if (how) {
      this.put(this.r, 3, { kind: "text", v: how, wide: true });
      if (this.span > 3) this.merges.push(`${A1(this.r, 3)}:${A1(this.r, this.span)}`);
    }
    this.r++;
    return at;
  }
}

/** A live formula holding the product's value; null when the product reports no value (nothing to check it against). */
export function calc(f: string, exp: unknown, dp?: number, status?: "pass" | "fail"): WCell | null {
  if (typeof exp === "boolean") exp = exp ? "Yes" : "No";
  if (!(fin(exp) || typeof exp === "string")) return null;
  return { kind: "calc", f, exp: exp as number | string, dp, status };
}
const input = (v: unknown, dp?: number): WCell => ({ kind: "input", v: fin(v) ? v : (v == null ? null : String(v)), dp });
const text = (v: unknown): WCell => ({ kind: "text", v: v == null ? "" : String(v) });
/** A statistic with no closed-form Excel formula: the product's value, written as a value. */
const valueCell = (v: unknown, dp?: number): WCell | null => (fin(v) ? { kind: "value", v, dp } : null);
const pf = (pass: boolean) => (pass ? "Pass" : "Fail");
const PF = (pass: boolean) => (pass ? "PASS" : "FAIL");
const pfStatus = (s: unknown): "pass" | "fail" | undefined =>
  typeof s === "string" ? (/^pass|^yes/i.test(s) ? "pass" : /^fail|^no$/i.test(s) ? "fail" : undefined) : undefined;
const calcPF = (f: string, exp: string) => calc(f, exp, undefined, pfStatus(exp));

export interface CalcModel { sheet: SheetModel; keyStats: KeyStat[] }

// ─── Shared pieces ───────────────────────────────────────────────────────────

interface Crit { TEA: string; FLOOR: string | null; pct: boolean; unit: string | null }

function criterionBlock(g: SheetModel, study: any): Crit {
  const f = criterionForm(study);
  g.section("Acceptance criterion (from the study)");
  const tea = g.stat(f.teaIsPercentage ? "Total allowable error (TEa), as a fraction" : `Total allowable error (TEa)${f.unit ? `, ${f.unit}` : ""}`,
    input(study.cliaAllowableError), f.teaIsPercentage ? "0.10 is 10%. The allowance at a value is |value| x TEa." : "A limit in the result's units.")!;
  let floor: string | null = null;
  if (f.teaIsPercentage && fin(f.absoluteFloor) && f.absoluteFloor > 0) {
    floor = g.stat(`Absolute floor${f.unit ? `, ${f.unit}` : ""}`, input(f.absoluteFloor), "The allowance is the greater of the percent and this floor.");
  }
  const abs = (a: string) => a.replace(/([A-Z]+)(\d+)/, "$$$1$$$2");
  return { TEA: abs(tea), FLOOR: floor ? abs(floor) : null, pct: f.teaIsPercentage, unit: f.unit };
}

function allowance(a: string, c: Crit): string {
  if (!c.pct) return c.TEA;
  return c.FLOOR ? `MAX(ABS(${a})*${c.TEA},${c.FLOOR})` : `ABS(${a})*${c.TEA}`;
}

/** Values written down a column block: rows of [label, ...numbers]. Returns the first data row. */
function valueTable(g: SheetModel, headers: string[], rows: Array<Array<string | number | null>>, dp = 3): number {
  g.head(headers);
  const first = g.r;
  for (const row of rows) {
    row.forEach((v, i) => {
      if (v === null || v === undefined || v === "") return;
      g.put(g.r, i + 1, i === 0 ? text(v) : typeof v === "number" ? input(v, dp) : text(v));
    });
    g.r++;
  }
  return first;
}

interface RegRow {
  slope: number; intercept: number; proportionalBias: number; r2: number; n: number; see: number;
  slopeLo?: number; slopeHi?: number; interceptLo?: number; interceptHi?: number; regressionType?: string; cusumH?: number;
}

const REG_HEAD = ["Line", "N", "Slope", "Intercept", "Prop. bias (%)", "R", "R²", "SEE", "t (95%)", "Slope 95% CI low", "Slope 95% CI high", "Intercept 95% CI low", "Intercept 95% CI high"];

/**
 * One regression line on its own row, x and y as ranges of equal length holding only complete pairs. OLS and Deming are
 * closed forms; a weighted Deming or Passing-Bablok line is the product's values with the method named.
 */
function regressionRow(g: SheetModel, label: string, x: string, y: string, reg: RegRow, notes: string[]) {
  const r = g.r;
  const type = reg.regressionType || "OLS";
  g.put(r, 1, text(label));
  g.put(r, 2, calc(`COUNT(${x})`, reg.n, 0)!);
  const SX = `DEVSQ(${x})`, SY = `DEVSQ(${y})`, SXY = `SUMPRODUCT((${x}-AVERAGE(${x}))*(${y}-AVERAGE(${y})))`;
  const slopeAt = A1(r, 3), intAt = A1(r, 4);
  if (type === "OLS") {
    g.put(r, 3, calc(`SLOPE(${y},${x})`, reg.slope, 4)!);
    g.put(r, 4, calc(`INTERCEPT(${y},${x})`, reg.intercept, 4)!);
  } else if (type === "Deming") {
    g.put(r, 3, calc(`(${SY}-${SX}+SQRT((${SY}-${SX})^2+4*${SXY}^2))/(2*${SXY})`, reg.slope, 4)!);
    g.put(r, 4, calc(`AVERAGE(${y})-${slopeAt}*AVERAGE(${x})`, reg.intercept, 4)!);
  } else {
    g.put(r, 3, valueCell(reg.slope, 4)!);
    g.put(r, 4, valueCell(reg.intercept, 4)!);
  }
  g.put(r, 5, calc(`(${slopeAt}-1)*100`, reg.proportionalBias * 100, 2)!);
  g.put(r, 6, calc(`SQRT(RSQ(${y},${x}))`, Math.sqrt(reg.r2), 4)!);
  g.put(r, 7, calc(`RSQ(${y},${x})`, reg.r2, 4)!);
  if (reg.n >= 3) {
    g.put(r, 8, calc(type === "OLS" || type === "Deming" ? `STEYX(${y},${x})` : `SQRT(SUMPRODUCT((${y}-(${intAt}+${slopeAt}*${x}))^2)/(COUNT(${x})-2))`, reg.see, 4)!);
  }
  if (type === "OLS" && reg.n >= 3 && fin(reg.slopeLo)) {
    const tAt = g.put(r, 9, input(olsTCritical(reg.n - 2), 3));
    const seS = `STEYX(${y},${x})/SQRT(DEVSQ(${x}))`;
    const seI = `STEYX(${y},${x})*SQRT(SUMSQ(${x})/(COUNT(${x})*DEVSQ(${x})))`;
    g.put(r, 10, calc(`${slopeAt}-${tAt}*${seS}`, reg.slopeLo, 3)!);
    g.put(r, 11, calc(`${slopeAt}+${tAt}*${seS}`, reg.slopeHi, 3)!);
    g.put(r, 12, calc(`${intAt}-${tAt}*${seI}`, reg.interceptLo, 3)!);
    g.put(r, 13, calc(`${intAt}+${tAt}*${seI}`, reg.interceptHi, 3)!);
    notes.push("OLS intervals: slope ± t x SEE / sqrt(DEVSQ(x)); intercept ± t x SEE x sqrt(SUMSQ(x) / (N x DEVSQ(x))). t is VeritaCheck's two-sided 95% value for N - 2 degrees of freedom from its t table (three decimals, interpolated between table rows), entered as a value.");
  } else if (type === "Deming") {
    notes.push("Deming (error ratio 1): slope = (Syy - Sxx + sqrt((Syy - Sxx)^2 + 4 Sxy^2)) / (2 Sxy), from DEVSQ and the cross-products; intercept = mean(y) - slope x mean(x). SEE is the spread about the least-squares line, as the report prints it. " + REGRESSION_CI_METHOD.deming);
  } else if (type === "Weighted Deming" || type === "Passing-Bablok") {
    const lo = valueCell(reg.slopeLo, 3), hi = valueCell(reg.slopeHi, 3), ilo = valueCell(reg.interceptLo, 3), ihi = valueCell(reg.interceptHi, 3);
    if (lo) g.put(r, 10, lo); if (hi) g.put(r, 11, hi); if (ilo) g.put(r, 12, ilo); if (ihi) g.put(r, 13, ihi);
    const model: RegressionModel = type === "Weighted Deming" ? "weighted_deming" : "passing_bablok";
    notes.push(type === "Weighted Deming"
      ? `Weighted Deming has no closed-form Excel formula: the line is refitted until it settles (Linnet's weights), so its slope, intercept and intervals are VeritaCheck's values. ${REGRESSION_CI_METHOD[model]} N, the proportional bias, R and the spread about the line are formulas.`
      : `Passing-Bablok has no closed-form Excel formula: the slope is the shifted median of every pairwise slope, so its slope, intercept and intervals are VeritaCheck's values${fin(reg.cusumH) ? ` (cusum linearity statistic ${reg.cusumH.toFixed(3)})` : ""}. ${REGRESSION_CI_METHOD[model]} N, the proportional bias, R and the spread about the line are formulas.`);
  }
  g.r++;
}

/** x and y for one comparison: the two columns as they stand when every row has both, else a block of complete pairs. */
function pairsFor(g: SheetModel, label: string, xs: { r: number; c: number; v: number | null }[], ys: { r: number; c: number; v: number | null }[]): { x: string; y: string } {
  const complete = xs.every((p, i) => p.v !== null && ys[i].v !== null);
  if (complete && xs.length > 0) {
    return { x: RANGE(xs[0].r, xs[0].c, xs[xs.length - 1].r, xs[0].c), y: RANGE(ys[0].r, ys[0].c, ys[ys.length - 1].r, ys[0].c) };
  }
  const pairs = xs.map((p, i) => [p.v, ys[i].v] as [number | null, number | null]).filter(([a, b]) => a !== null && b !== null) as [number, number][];
  g.note(`Complete pairs used for ${label}`);
  g.head(["Pair", "x", "y"]);
  const first = g.r;
  pairs.forEach(([a, b], i) => { g.put(g.r, 1, text(i + 1)); g.put(g.r, 2, input(a)); g.put(g.r, 3, input(b)); g.r++; });
  return { x: RANGE(first, 2, first + pairs.length - 1, 2), y: RANGE(first, 3, first + pairs.length - 1, 3) };
}

function notesBlock(g: SheetModel, notes: string[]) {
  for (const n of Array.from(new Set(notes))) g.note(n);
}

// ─── Calibration verification ────────────────────────────────────────────────

function calVerBlock(g: SheetModel, study: any, res: any, names: string[], crit: Crit, keyStats: KeyStat[], heading: string) {
  const levels: any[] = res?.levelResults || [];
  g.section(heading);
  if (!levels.length) { g.note("No level holds an assigned value and a result, so nothing is calculated."); return null; }
  g.note("Values used: each level's assigned value and each analyzer's result, after any points the laboratory excluded.");
  const lvLabel = (l: any) => (l.customLabel ? String(l.customLabel) : `L${l.level}`);
  const vFirst = valueTable(g, ["Level", "Assigned", ...names], levels.map((l) => [lvLabel(l), l.assignedValue, ...names.map((n) => l.instruments?.[n]?.value ?? null)]));
  const nL = levels.length, vLast = vFirst + nL - 1;
  g.r++;
  // Per level: mean, recovery, observed error, pass or fail of the mean; each analyzer's error and pass or fail.
  g.head(["Level", "Mean", "% Recovery", "Obs. error (%)", "Mean pass?", ...names.map((n) => `${n} error (%)`), ...names.map((n) => `${n} pass?`)]);
  const sFirst = g.r;
  levels.forEach((l, i) => {
    const r = g.r, vr = vFirst + i;
    const assigned = A1(vr, 2), instRange = RANGE(vr, 3, vr, 2 + names.length);
    g.put(r, 1, text(lvLabel(l)));
    const mean = g.put(r, 2, calc(`AVERAGE(${instRange})`, l.mean, 3)!);
    g.put(r, 3, calc(`IF(${assigned}<>0,${mean}/${assigned}*100,100)`, l.pctRecovery, 1)!);
    g.put(r, 4, calc(`IF(${assigned}<>0,(${mean}-${assigned})/${assigned}*100,0)`, l.obsError * 100, 2)!);
    g.put(r, 5, calcPF(`IF(ABS(${mean}-${assigned})<=${allowance(assigned, crit)}+${EPS},"Pass","Fail")`, l.passFailMean)!);
    names.forEach((n, j) => {
      const iv = l.instruments?.[n];
      if (!iv) return;
      const val = A1(vr, 3 + j);
      g.put(r, 6 + j, calc(`IF(${assigned}<>0,(${val}-${assigned})/${assigned}*100,0)`, iv.obsError * 100, 2)!);
      g.put(r, 6 + names.length + j, calcPF(`IF(ABS(${val}-${assigned})<=${allowance(assigned, crit)}+${EPS},"Pass","Fail")`, iv.passFail)!);
    });
    g.r++;
  });
  const sLast = sFirst + nL - 1;
  const pfRange = RANGE(sFirst, 6 + names.length, sLast, 5 + 2 * names.length);
  g.r++;
  const passCount = g.stat("Results within TEa", calc(`COUNTIF(${pfRange},"Pass")`, res.passCount, 0), "Each analyzer's result at each level, against the allowance at the assigned value.");
  const total = g.stat("Results judged", calc(`COUNTIF(${pfRange},"Pass")+COUNTIF(${pfRange},"Fail")`, res.totalCount, 0));
  const maxRec = g.stat("Maximum % recovery", calc(`MAX(${RANGE(sFirst, 3, sLast, 3)})`, res.maxPctRecovery, 1));
  const minRec = g.stat("Minimum % recovery", calc(`MIN(${RANGE(sFirst, 3, sLast, 3)})`, res.minPctRecovery, 1));
  g.stat("Average |observed error| (%)", calc(`SUMPRODUCT(ABS(${RANGE(sFirst, 4, sLast, 4)}))/COUNT(${RANGE(sFirst, 4, sLast, 4)})`, res.avgObsError * 100, 2));
  const overall = g.stat("Calibration verification", calcPF(`IF(AND(${passCount}=${total},${total}>0),"PASS","FAIL")`, PF(!!res.overallPass)), "Every result within TEa.");
  // Regression of each analyzer (and the mean) on the assigned values.
  g.r++;
  g.head(REG_HEAD);
  const notes: string[] = [];
  const regs = res.regression || {};
  const xCol = levels.map((_, i) => ({ r: vFirst + i, c: 2, v: levels[i].assignedValue as number | null }));
  const meanKey = "Mean vs. Assigned";
  const pending: Array<() => void> = [];
  if (regs[meanKey]) regressionRow(g, meanKey, RANGE(vFirst, 2, vLast, 2), RANGE(sFirst, 2, sLast, 2), regs[meanKey], notes);
  names.forEach((n, j) => {
    const key = `${n} vs. Assigned`;
    if (!regs[key]) return;
    const yCol = levels.map((l, i) => ({ r: vFirst + i, c: 3 + j, v: (l.instruments?.[n]?.value ?? null) as number | null }));
    const complete = yCol.every((p) => p.v !== null);
    if (complete) regressionRow(g, key, RANGE(vFirst, 2, vLast, 2), RANGE(vFirst, 3 + j, vLast, 3 + j), regs[key], notes);
    else pending.push(() => { const p = pairsFor(g, key, xCol, yCol); g.head(REG_HEAD); regressionRow(g, key, p.x, p.y, regs[key], notes); });
  });
  pending.forEach((fn) => { g.r++; fn(); });
  notesBlock(g, notes);
  keyStats.push(
    { label: "Results within TEa", ref: passCount!, exp: res.passCount, dp: 0 },
    { label: "Maximum % recovery", ref: maxRec!, exp: res.maxPctRecovery, dp: 1 },
    { label: "Minimum % recovery", ref: minRec!, exp: res.minPctRecovery, dp: 1 },
    { label: "Calibration verification", ref: overall!, exp: PF(!!res.overallPass) },
  );
  return overall;
}

// ─── Correlation / Method Comparison (quantitative) ─────────────────────────

function methodCompBlock(g: SheetModel, study: any, res: any, comps: string[], primaryLabel: string, crit: Crit, keyStats: KeyStat[], heading: string) {
  const levels: any[] = res?.levelResults || [];
  g.section(heading);
  if (!levels.length) { g.note("No sample holds a primary result and a comparison result, so nothing is calculated."); return null; }
  g.note(`Values used: each sample's ${primaryLabel} result and each comparison analyzer's result, after any points the laboratory excluded.`);
  const label = (l: any) => (l.customLabel ? String(l.customLabel) : `S${l.level}`);
  const vFirst = valueTable(g, ["Sample", primaryLabel, ...comps], levels.map((l) => [label(l), l.referenceValue, ...comps.map((n) => l.instruments?.[n]?.value ?? null)]));
  const vLast = vFirst + levels.length - 1;
  g.r++;
  const k = comps.length;
  g.head(["Sample", ...comps.map((n) => `${n} difference`), ...comps.map((n) => `${n} % difference`), ...comps.map((n) => `${n} pass?`)]);
  const sFirst = g.r;
  levels.forEach((l, i) => {
    const r = g.r, vr = vFirst + i, ref = A1(vr, 2);
    g.put(r, 1, text(label(l)));
    comps.forEach((n, j) => {
      const iv = l.instruments?.[n];
      if (!iv) return;
      const val = A1(vr, 3 + j);
      const diff = g.put(r, 2 + j, calc(`${val}-${ref}`, iv.difference, 3)!);
      g.put(r, 2 + k + j, calc(`IF(${ref}<>0,${diff}/${ref}*100,0)`, iv.pctDifference, 2)!);
      g.put(r, 2 + 2 * k + j, calcPF(`IF(ABS(${diff})<=${allowance(ref, crit)}+${EPS},"Pass","Fail")`, iv.passFail)!);
    });
    g.r++;
  });
  const sLast = sFirst + levels.length - 1;
  const pfRange = RANGE(sFirst, 2 + 2 * k, sLast, 1 + 3 * k);
  g.r++;
  const passCount = g.stat("Results within TEa", calc(`COUNTIF(${pfRange},"Pass")`, res.passCount, 0), "Each comparison result against the allowance at the primary result.");
  const total = g.stat("Results judged", calc(`COUNTIF(${pfRange},"Pass")+COUNTIF(${pfRange},"Fail")`, res.totalCount, 0));
  const overall = g.stat("Correlation / Method Comparison", calcPF(`IF(AND(${passCount}=${total},${total}>0),"PASS","FAIL")`, PF(!!res.overallPass)), "Every comparison result within TEa.");
  g.stat(`${primaryLabel} lowest`, calc(`MIN(${RANGE(vFirst, 2, vLast, 2)})`, res.xRange?.min, 3));
  g.stat(`${primaryLabel} highest`, calc(`MAX(${RANGE(vFirst, 2, vLast, 2)})`, res.xRange?.max, 3));
  comps.forEach((n, j) => {
    g.stat(`${n} lowest`, calc(`MIN(${RANGE(vFirst, 3 + j, vLast, 3 + j)})`, res.yRange?.[n]?.min, 3));
    g.stat(`${n} highest`, calc(`MAX(${RANGE(vFirst, 3 + j, vLast, 3 + j)})`, res.yRange?.[n]?.max, 3));
  });
  // Bland-Altman
  const ba = res.blandAltman || {};
  if (comps.some((n) => ba[n])) {
    g.r++;
    g.head(["Bland-Altman", "Mean difference", "SD of differences", "Upper limit of agreement", "Lower limit of agreement", "Mean % difference"]);
    comps.forEach((n, j) => {
      const b = ba[n];
      if (!b) return;
      const r = g.r, d = RANGE(sFirst, 2 + j, sLast, 2 + j), p = RANGE(sFirst, 2 + k + j, sLast, 2 + k + j);
      g.put(r, 1, text(n));
      const md = g.put(r, 2, calc(`AVERAGE(${d})`, b.meanDiff, 4)!);
      const sd = g.put(r, 3, calc(`STDEV(${d})`, b.sdDiff, 4)!);
      g.put(r, 4, calc(`${md}+1.96*${sd}`, b.loa_upper, 4)!);
      g.put(r, 5, calc(`${md}-1.96*${sd}`, b.loa_lower, 4)!);
      g.put(r, 6, calc(`AVERAGE(${p})`, b.pctMeanDiff, 2)!);
      if (j === 0) keyStats.push({ label: `${n}: mean difference`, ref: md, exp: b.meanDiff, dp: 3 });
      g.r++;
    });
    g.note("Limits of agreement: mean difference ± 1.96 x SD of the differences.");
  }
  // Regression lines
  const regs = res.regression || {};
  const notes: string[] = [];
  const refusals = res.regressionRefusals || {};
  const xCol = levels.map((l, i) => ({ r: vFirst + i, c: 2, v: l.referenceValue as number | null }));
  g.r++;
  g.head(REG_HEAD);
  const pending: Array<() => void> = [];
  comps.forEach((n, j) => {
    const keys = Object.keys(regs).filter((key) => key.startsWith(`${n} vs. Primary (`));
    if (!keys.length) return;
    const yCol = levels.map((l, i) => ({ r: vFirst + i, c: 3 + j, v: (l.instruments?.[n]?.value ?? null) as number | null }));
    const write = (x: string, y: string) => keys.forEach((key) => regressionRow(g, key, x, y, regs[key], notes));
    if (yCol.every((p) => p.v !== null)) write(RANGE(vFirst, 2, vLast, 2), RANGE(vFirst, 3 + j, vLast, 3 + j));
    else pending.push(() => { const p = pairsFor(g, n, xCol, yCol); g.head(REG_HEAD); write(p.x, p.y); });
  });
  pending.forEach((fn) => { g.r++; fn(); });
  for (const [n, why] of Object.entries(refusals)) notes.push(`${n}: ${why}`);
  notesBlock(g, notes);
  const firstComp = comps[0];
  const chosen = firstComp ? Object.keys(regs).find((key) => key.startsWith(`${firstComp} vs. Primary (`)) : undefined;
  if (chosen) {
    // The first line's slope, found again by its label in column A.
    for (const [addr, cell] of Array.from(g.cells.entries())) {
      if (cell.kind === "text" && cell.v === chosen && /^A\d+$/.test(addr)) {
        const row = Number(addr.slice(1));
        const slope = g.cells.get(A1(row, 3));
        if (slope) keyStats.push({ label: `${chosen}: slope`, ref: A1(row, 3), exp: (slope.kind === "calc" ? slope.exp : slope.v) as number, dp: 4 });
        break;
      }
    }
  }
  keyStats.push({ label: "Results within TEa", ref: passCount!, exp: res.passCount, dp: 0 }, { label: "Correlation / Method Comparison", ref: overall!, exp: PF(!!res.overallPass) });
  return overall;
}

// ─── Qualitative and semi-quantitative method comparison ────────────────────

function qualitativeBlock(g: SheetModel, study: any, res: any, keyStats: KeyStat[]) {
  const names: string[] = JSON.parse(study.instruments || "[]");
  const compName = names.slice(1)[0];
  const raw = JSON.parse(study.dataPoints || "{}");
  const pts: any[] = (raw.points || []).filter((dp: any) => dp.expectedCategory && dp.instrumentCategories?.[compName]);
  const cats: string[] = res.categories || [];
  g.section("Qualitative method comparison");
  g.note(`Values used: each sample with a reference result and a ${compName || "comparison"} result.`);
  const vFirst = valueTable(g, ["Sample", "Reference", compName || "Comparison"], pts.map((p) => [`S${p.level}`, p.expectedCategory, p.instrumentCategories[compName]]));
  const vLast = vFirst + Math.max(pts.length, 1) - 1;
  const refR = RANGE(vFirst, 2, vLast, 2), compR = RANGE(vFirst, 3, vLast, 3);
  g.r++;
  g.note("Concordance: rows are the reference result, columns the comparison result.");
  g.head(["Reference \\ Comparison", ...cats, "Row total"]);
  const mFirst = g.r;
  cats.forEach((rc, i) => {
    g.put(g.r, 1, text(rc));
    cats.forEach((cc, j) => {
      g.put(g.r, 2 + j, calc(`SUMPRODUCT((${refR}=${JSON.stringify(rc)})*(${compR}=${JSON.stringify(cc)}))`, res.concordanceMatrix?.[rc]?.[cc] ?? 0, 0)!);
    });
    const rowTotal = cats.reduce((s, cc) => s + (res.concordanceMatrix?.[rc]?.[cc] || 0), 0);
    g.put(g.r, 2 + cats.length, calc(`SUM(${RANGE(g.r, 2, g.r, 1 + cats.length)})`, rowTotal, 0)!);
    g.r++;
  });
  const mLast = mFirst + cats.length - 1;
  g.put(g.r, 1, text("Column total"));
  cats.forEach((cc, j) => {
    const colTotal = cats.reduce((s, rc) => s + (res.concordanceMatrix?.[rc]?.[cc] || 0), 0);
    g.put(g.r, 2 + j, calc(`SUM(${RANGE(mFirst, 2 + j, mLast, 2 + j)})`, colTotal, 0)!);
  });
  const colTotRow = g.r;
  g.r += 2;
  const diag = cats.map((_, i) => A1(mFirst + i, 2 + i)).join("+") || "0";
  const n = g.stat("Samples", calc(`COUNTA(${refR})`, res.totalSamples, 0));
  const pct = g.stat("Overall agreement (%)", calc(`IF(${n}>0,(${diag})/${n}*100,0)`, res.percentAgreement, 1));
  const peSum = cats.map((_, i) => `${A1(mFirst + i, 2 + cats.length)}*${A1(colTotRow, 2 + i)}`).join("+") || "0";
  g.stat("Cohen's kappa", calc(`IF(${n}>0,((${diag})/${n}-(${peSum})/${n}^2)/(1-(${peSum})/${n}^2),0)`, res.cohensKappa, 3),
    "kappa = (Po - Pe) / (1 - Pe); Po = diagonal / N; Pe = sum of row total x column total / N^2.");
  if (cats.length === 2) {
    const tp = A1(mFirst, 2), fn = A1(mFirst, 3), fp = A1(mFirst + 1, 2), tn = A1(mFirst + 1, 3);
    g.stat("Sensitivity (%)", calc(`IF(${tp}+${fn}>0,${tp}/(${tp}+${fn})*100,0)`, res.sensitivity, 1), `${cats[0]} is the positive result.`);
    g.stat("Specificity (%)", calc(`IF(${tn}+${fp}>0,${tn}/(${tn}+${fp})*100,0)`, res.specificity, 1));
  }
  const thr = g.stat("Acceptance: agreement at least (fraction)", input(res.passThreshold));
  const overall = g.stat("Qualitative method comparison", calcPF(`IF(${pct}>=${thr}*100,"PASS","FAIL")`, PF(!!res.overallPass)));
  keyStats.push({ label: "Overall agreement (%)", ref: pct!, exp: res.percentAgreement, dp: 1 }, { label: "Qualitative method comparison", ref: overall!, exp: PF(!!res.overallPass) });
}

function semiQuantBlock(g: SheetModel, study: any, res: any, keyStats: KeyStat[]) {
  const scale: string[] = res.gradeScale || [];
  const det: any[] = res.sampleDetails || [];
  const kk = scale.length;
  g.section("Semi-quantitative method comparison");
  g.head(["Grade scale (in order)", ...scale]);
  const scaleRow = g.r - 1;
  // The scale itself is the header row above; MATCH reads it from there.
  const scaleR = `${ABS(scaleRow, 2)}:${ABS(scaleRow, 1 + kk)}`;
  g.r++;
  g.note("Values used: each sample's reference grade and comparison grade. A grade's position on the scale starts at 0.");
  g.head(["Sample", "Reference", "Comparison", "Reference position", "Comparison position", "Grade difference", "Within ±1 grade?"]);
  const first = g.r;
  det.forEach((d) => {
    const r = g.r;
    g.put(r, 1, text(`S${d.sample}`)); g.put(r, 2, text(d.reference)); g.put(r, 3, text(d.comparison));
    const ri = g.put(r, 4, calc(`IFERROR(MATCH(${A1(r, 2)},${scaleR},0)-1,0)`, Math.max(0, scale.indexOf(d.reference)), 0)!);
    const ci = g.put(r, 5, calc(`IFERROR(MATCH(${A1(r, 3)},${scaleR},0)-1,0)`, Math.max(0, scale.indexOf(d.comparison)), 0)!);
    const diff = g.put(r, 6, calc(`ABS(${ri}-${ci})`, d.gradeDiff, 0)!);
    g.put(r, 7, calcPF(`IF(${diff}<=1,"Pass","Fail")`, pf(!!d.pass))!);
    g.r++;
  });
  const last = first + Math.max(det.length, 1) - 1;
  const diffR = RANGE(first, 6, last, 6);
  g.r++;
  g.note("Concordance: rows are the reference grade, columns the comparison grade.");
  g.head(["Reference \\ Comparison", ...scale, "Row total"]);
  const mFirst = g.r;
  scale.forEach((rg, i) => {
    g.put(g.r, 1, text(rg));
    scale.forEach((cg, j) => g.put(g.r, 2 + j, calc(`SUMPRODUCT((${RANGE(first, 2, last, 2)}=${JSON.stringify(rg)})*(${RANGE(first, 3, last, 3)}=${JSON.stringify(cg)}))`, res.concordanceMatrix?.[rg]?.[cg] ?? 0, 0)!));
    g.put(g.r, 2 + kk, calc(`SUM(${RANGE(g.r, 2, g.r, 1 + kk)})`, scale.reduce((s, cg) => s + (res.concordanceMatrix?.[rg]?.[cg] || 0), 0), 0)!);
    g.r++;
  });
  const mLast = mFirst + kk - 1;
  g.put(g.r, 1, text("Column total"));
  scale.forEach((cg, j) => g.put(g.r, 2 + j, calc(`SUM(${RANGE(mFirst, 2 + j, mLast, 2 + j)})`, scale.reduce((s, rg) => s + (res.concordanceMatrix?.[rg]?.[cg] || 0), 0), 0)!));
  const colTotRow = g.r;
  g.r += 2;
  g.note("Linear agreement weights: 1 - |i - j| / (k - 1), with k grades.");
  g.head(["Weight", ...scale]);
  const wFirst = g.r;
  scale.forEach((rg, i) => {
    g.put(g.r, 1, text(rg));
    scale.forEach((_, j) => g.put(g.r, 2 + j, input(kk > 1 ? 1 - Math.abs(i - j) / (kk - 1) : 1, 4)));
    g.r++;
  });
  const W = RANGE(wFirst, 2, wFirst + kk - 1, 1 + kk), M = RANGE(mFirst, 2, mLast, 1 + kk);
  const rowTot = RANGE(mFirst, 2 + kk, mLast, 2 + kk), colTot = RANGE(colTotRow, 2, colTotRow, 1 + kk);
  g.r++;
  const n = g.stat("Samples", calc(`COUNT(${diffR})`, res.totalSamples, 0));
  g.stat("Exact agreement (%)", calc(`IF(${n}>0,COUNTIF(${diffR},0)/${n}*100,0)`, res.percentExactAgreement, 1));
  const within = g.stat("Within ±1 grade (%)", calc(`IF(${n}>0,COUNTIF(${diffR},"<=1")/${n}*100,0)`, res.percentWithinOneGrade, 1));
  g.stat("Weighted kappa", calc(`(SUMPRODUCT(${W}*${M})/${n}-SUMPRODUCT(${W}*(${rowTot}*${colTot}))/${n}^2)/(1-SUMPRODUCT(${W}*(${rowTot}*${colTot}))/${n}^2)`, res.weightedKappa, 3),
    "Po = sum of weight x count / N; Pe = sum of weight x row total x column total / N^2; kappa = (Po - Pe) / (1 - Pe).");
  g.stat("Largest discrepancy (grades)", calc(`MAX(${diffR})`, res.maxDiscrepancy, 0));
  const thr = g.stat("Acceptance: within ±1 grade at least (fraction)", input(res.passThreshold));
  const overall = g.stat("Semi-quantitative method comparison", calcPF(`IF(${within}>=${thr}*100,"PASS","FAIL")`, PF(!!res.overallPass)));
  keyStats.push({ label: "Within ±1 grade (%)", ref: within!, exp: res.percentWithinOneGrade, dp: 1 }, { label: "Semi-quantitative method comparison", ref: overall!, exp: PF(!!res.overallPass) });
}

// ─── Precision ───────────────────────────────────────────────────────────────

function precisionBlock(g: SheetModel, study: any, res: any, keyStats: KeyStat[]) {
  const crit = criterionBlock(g, study);
  const policy = (study.censoringPolicy || study.censoring_policy || "exclude") as any;
  const raw: any[] = (deepResolveCensored(JSON.parse(study.dataPoints || "[]"), policy) as any[]).filter((dp: any) => !(dp && dp.excluded));
  const levels: any[] = res.levelResults || [];
  const mode = res.mode as "simple" | "advanced";
  const valuesOf = (dp: any): number[] => (mode === "simple" ? (dp.values || []) : (dp.days || []).flat()).filter((v: any) => v !== null && !isNaN(v));
  const cols = raw.map(valuesOf);
  g.section(`Values used (${mode === "simple" ? "every replicate" : "every result, day by day, run by run"})`);
  g.note("One column per level, after any levels the laboratory excluded and the censoring policy.");
  const maxN = Math.max(0, ...cols.map((c) => c.length));
  g.head(["#", ...levels.map((l) => String(l.levelName))]);
  const vFirst = g.r;
  for (let i = 0; i < maxN; i++) {
    g.put(g.r, 1, text(i + 1));
    cols.forEach((c, j) => { if (i < c.length) g.put(g.r, 2 + j, input(c[i])); });
    g.r++;
  }
  const colRange = (j: number) => RANGE(vFirst, 2 + j, vFirst + Math.max(cols[j].length, 1) - 1, 2 + j);
  g.section("Per level");
  const hasTarget = levels.some((l) => fin(l.targetMean));
  const hasVendor = levels.some((l) => fin(l.vendorSD));
  g.head(["Level", "N", "Mean", "SD", "CV (%)", "Pass?", "chi-square 97.5%", "chi-square 2.5%", "SD 95% CI low", "SD 95% CI high", "t (n - 1 df)", "Mean 95% CI low", "Mean 95% CI high", "2 SD range low", "2 SD range high",
    ...(hasTarget ? ["Target mean", "Bias", "% Bias"] : []), ...(hasVendor ? ["Vendor SD", "Vendor SD verdict"] : [])]);
  const notes: string[] = [];
  const levelRow0 = g.r;
  levels.forEach((l, j) => {
    const r = g.r, rng = colRange(j);
    g.put(r, 1, text(l.levelName));
    if (!(l.n >= 2)) { g.put(r, 2, input(0, 0)); g.put(r, 6, { kind: "text", v: "Fail", status: "fail" }); g.put(r, 3, text("Fewer than 2 results")); g.r++; return; }
    const N = g.put(r, 2, calc(`COUNT(${rng})`, l.n, 0)!);
    const M = g.put(r, 3, calc(`AVERAGE(${rng})`, l.mean, 3)!);
    const S = g.put(r, 4, calc(`STDEV(${rng})`, l.sd, 3)!);
    const CV = g.put(r, 5, calc(`IF(${M}<>0,${S}/${M}*100,0)`, l.cv, 2)!);
    const rule = crit.pct
      ? (crit.FLOOR ? `OR(${CV}<=${crit.TEA}*100,${S}<=${crit.FLOOR}/2)` : `${CV}<=${crit.TEA}*100`)
      : `${S}<=${crit.TEA}/2`;
    g.put(r, 6, calcPF(`IF(${rule},"Pass","Fail")`, l.passFail)!);
    if (fin(l.sdCiLower)) {
      const df = `(${N}-1)`;
      const chi = (p: string) => `${df}*(1-2/(9*${df})+NORMSINV(${p})*SQRT(2/(9*${df})))^3`;
      const chiHi = g.put(r, 7, calc(chi("0.975"), (l.n - 1) / (l.sdCiLower / l.sd) ** 2, 4)!);
      const chiLo = g.put(r, 8, calc(chi("0.025"), (l.n - 1) / (l.sdCiUpper / l.sd) ** 2, 4)!);
      g.put(r, 9, calc(`${S}*SQRT(${df}/${chiHi})`, l.sdCiLower, 3)!);
      g.put(r, 10, calc(`${S}*SQRT(${df}/${chiLo})`, l.sdCiUpper, 3)!);
    }
    if (fin(l.meanCiLower)) {
      const df = `(${N}-1)`, z = "NORMSINV(0.975)";
      const hill = `IF(${df}>200,${z},${z}+(${z}^3+${z})/(4*${df})+(5*${z}^5+16*${z}^3+3*${z})/(96*${df}^2)+(3*${z}^7+19*${z}^5+17*${z}^3-15*${z})/(384*${df}^3))`;
      const T = g.put(r, 11, calc(hill, (l.meanCiUpper - l.mean) * Math.sqrt(l.n) / l.sd, 4)!);
      g.put(r, 12, calc(`${M}-${T}*${S}/SQRT(${N})`, l.meanCiLower, 3)!);
      g.put(r, 13, calc(`${M}+${T}*${S}/SQRT(${N})`, l.meanCiUpper, 3)!);
    }
    if (fin(l.twoSDRangeLower)) {
      g.put(r, 14, calc(`${M}-2*${S}`, l.twoSDRangeLower, 3)!);
      g.put(r, 15, calc(`${M}+2*${S}`, l.twoSDRangeUpper, 3)!);
    }
    let c = 16;
    if (hasTarget) {
      if (fin(l.targetMean)) {
        const T = g.put(r, c, input(l.targetMean, 3));
        const B = g.put(r, c + 1, calc(`${M}-${T}`, l.bias, 3)!);
        g.put(r, c + 2, calc(`${B}/${T}*100`, l.percentBias, 2)!);
      }
      c += 3;
    }
    if (hasVendor && fin(l.vendorSD)) {
      const V = g.put(r, c, input(l.vendorSD, 3));
      const up = fin(l.sdCiUpper) ? A1(r, 10) : S, lo = fin(l.sdCiLower) ? A1(r, 9) : S;
      g.put(r, c + 1, calc(`IF(${up}<=${V},"Pass",IF(${lo}<=${V},"Uncertain","Fail"))`, l.vendorVerdict, undefined, pfStatus(l.vendorVerdict))!);
    }
    if (j === 0) keyStats.push({ label: `${l.levelName}: mean`, ref: M, exp: l.mean, dp: 3 }, { label: `${l.levelName}: SD`, ref: S, exp: l.sd, dp: 3 }, { label: `${l.levelName}: CV (%)`, ref: CV, exp: l.cv, dp: 2 });
    g.r++;
  });
  notes.push(crit.pct
    ? `A level passes when its CV is within TEa x 100${crit.FLOOR ? ", or 2 SD is within the absolute floor" : ""}.`
    : "A level passes when 2 SD is within the limit (SD at most half the limit).");
  notes.push("SD interval: SD x sqrt((N - 1) / chi-square), with each chi-square quantile from the Wilson-Hilferty approximation, as VeritaCheck works it out. Mean interval: mean ± t x SD / sqrt(N), t from Hill's series in the normal quantile, as VeritaCheck works it out.");
  if (hasVendor) notes.push("Vendor SD verdict: Pass when the upper 95% limit of the SD is within the vendor SD, Uncertain when the vendor SD lies inside the interval, Fail when it is below the lower limit.");
  notesBlock(g, notes);
  if (mode === "advanced" && levels.some((l) => fin(l.withinRunSD))) {
    g.section("Variance components (nested ANOVA)");
    g.note("The within-run, between-run and between-day components come from the nested analysis of variance of each level's days, runs and replicates (mean squares, components floored at zero). They are VeritaCheck's values, not formulas.");
    g.head(["Level", "Within-run SD", "Within-run CV (%)", "Between-run SD", "Between-run CV (%)", "Between-day SD", "Between-day CV (%)", "Total SD", "Total CV (%)"]);
    levels.forEach((l) => {
      if (!fin(l.withinRunSD)) return;
      g.put(g.r, 1, text(l.levelName));
      [l.withinRunSD, l.withinRunCV, l.betweenRunSD, l.betweenRunCV, l.betweenDaySD, l.betweenDayCV, l.totalSD, l.totalCV].forEach((v, i) => {
        const cell = valueCell(v, i % 2 ? 2 : 3);
        if (cell) g.put(g.r, 2 + i, cell);
      });
      g.r++;
    });
  }
  g.r++;
  const pfR = RANGE(levelRow0, 6, levelRow0 + levels.length - 1, 6);
  const pass = g.stat("Levels meeting the criterion", calc(`COUNTIF(${pfR},"Pass")`, res.passCount, 0));
  const overall = g.stat("Precision study", calcPF(`IF(AND(${pass}=${levels.length},${levels.length}>0),"PASS","FAIL")`, PF(!!res.overallPass)), "Every level meets the criterion.");
  keyStats.push({ label: "Levels meeting the criterion", ref: pass!, exp: res.passCount, dp: 0 }, { label: "Precision study", ref: overall!, exp: PF(!!res.overallPass) });
}

// ─── Lot-to-lot ──────────────────────────────────────────────────────────────

function lotToLotBlock(g: SheetModel, study: any, res: any, keyStats: KeyStat[]) {
  const crit = criterionBlock(g, study);
  const passCells: string[] = [];
  for (const c of res.cohorts || []) {
    g.section(`${c.cohort} cohort`);
    const sp: any[] = c.specimens || [];
    if (!sp.length) { g.note("No complete pair in this cohort."); continue; }
    g.note("Values used: each complete pair of results on the current and the new lot.");
    g.head(["Specimen", "Current lot", "New lot", "% difference", "|% difference|", "Difference (new - current)", "Pass?"]);
    const first = g.r;
    sp.forEach((s) => {
      const r = g.r;
      g.put(r, 1, text(s.specimenId));
      const cur = g.put(r, 2, input(s.currentLot)), nw = g.put(r, 3, input(s.newLot));
      const pct = g.put(r, 4, calc(`IF(${cur}<>0,(${nw}-${cur})/${cur}*100,0)`, s.pctDifference, 2)!);
      g.put(r, 5, calc(`ABS(${pct})`, s.absPctDifference, 2)!);
      const d = g.put(r, 6, calc(`${nw}-${cur}`, s.difference, 3)!);
      const allow = crit.pct ? `MAX(ABS(${cur})*${crit.TEA},${crit.FLOOR ?? 0})` : crit.TEA;
      g.put(r, 7, calcPF(`IF(ABS(${d})<=${allow},"Pass","Fail")`, s.passFail)!);
      g.r++;
    });
    const last = first + sp.length - 1;
    const P = RANGE(first, 4, last, 4), AP = RANGE(first, 5, last, 5), D = RANGE(first, 6, last, 6), PFr = RANGE(first, 7, last, 7);
    g.r++;
    const n = g.stat("N", calc(`COUNT(${RANGE(first, 2, last, 2)})`, c.n, 0));
    g.stat("Mean % difference", calc(`AVERAGE(${P})`, c.meanPctDiff, 2));
    if (c.n > 1) g.stat("SD of % difference", calc(`STDEV(${P})`, c.sdPctDiff, 2));
    const map = g.stat("Mean |% difference|", calc(`AVERAGE(${AP})`, c.meanAbsPctDiff, 2));
    g.stat("Largest |% difference|", calc(`MAX(${AP})`, c.maxAbsPctDiff, 2));
    const mad = g.stat("Mean |difference|", calc(`SUMPRODUCT(ABS(${D}))/${n}`, c.meanAbsDiff, 3));
    g.stat("Largest |difference|", calc(`MAX(MAX(${D}),-MIN(${D}))`, c.maxAbsDiff, 3));
    const cov = g.stat("Coverage (% of pairs within TEa)", calc(`COUNTIF(${PFr},"Pass")/${n}*100`, c.coverage, 0));
    const rule = crit.pct ? `${map}<=${crit.TEA}*100` : `${mad}<=${crit.TEA}`;
    const pass = g.stat(`${c.cohort} cohort`, calcPF(`IF(AND(${rule},${cov}>=90),"Pass","Fail")`, pf(!!c.pass)),
      crit.pct ? "Mean |% difference| within TEa and at least 90% of pairs within TEa." : "Mean |difference| within TEa and at least 90% of pairs within TEa.");
    passCells.push(pass!);
    keyStats.push({ label: `${c.cohort}: mean |% difference|`, ref: map!, exp: c.meanAbsPctDiff, dp: 2 }, { label: `${c.cohort}: coverage (%)`, ref: cov!, exp: c.coverage, dp: 0 });
  }
  g.r++;
  const overall = passCells.length
    ? g.stat("Reagent lot verification", calcPF(`IF(AND(${passCells.map((p) => `${p}="Pass"`).join(",")}),"PASS","FAIL")`, PF(!!res.overallPass)), "Every cohort passes.")
    : null;
  if (overall) keyStats.push({ label: "Reagent lot verification", ref: overall, exp: PF(!!res.overallPass) });
}

// ─── PT/INR ──────────────────────────────────────────────────────────────────

function ptCoagBlock(g: SheetModel, study: any, res: any, keyStats: KeyStat[]) {
  const passCells: string[] = [];
  (res.module1s || []).forEach((m: any, mi: number) => {
    g.section(`Module 1: geometric mean and reference intervals${m.instrumentName ? `, ${m.instrumentName}` : ""}`);
    const isi = g.stat("ISI", input(m.isi ?? null, 3));
    const ptLo = g.stat("PT reference interval low (s)", input(m.ptRI?.low, 1)), ptHi = g.stat("PT reference interval high (s)", input(m.ptRI?.high, 1));
    const inLo = g.stat("INR reference interval low", input(m.inrRI?.low, 2)), inHi = g.stat("INR reference interval high", input(m.inrRI?.high, 2));
    g.r++;
    g.head(["Specimen", "PT (s)", "INR", "PT within interval?", "INR within interval?"]);
    const first = g.r, sp: any[] = m.specimens || [];
    const geoAt = A1(first + sp.length + 1, 2), geoAbs = ABS(first + sp.length + 1, 2);
    sp.forEach((s) => {
      const r = g.r;
      g.put(r, 1, text(s.id));
      const pt = g.put(r, 2, input(s.pt, 1));
      const inr = g.put(r, 3, calc(`(${pt}/${geoAbs})^${isi}`, s.inr, 2)!);
      g.put(r, 4, calcPF(`IF(AND(${pt}>=${ptLo},${pt}<=${ptHi}),"Yes","No")`, s.ptInRI ? "Yes" : "No")!);
      g.put(r, 5, calcPF(`IF(AND(${inr}>=${inLo},${inr}<=${inHi}),"Yes","No")`, s.inrInRI ? "Yes" : "No")!);
      g.r++;
    });
    const last = first + sp.length - 1;
    g.r++;
    const geo = g.stat("Geometric mean PT (s)", calc(`GEOMEAN(${RANGE(first, 2, last, 2)})`, m.geoMeanPT, 2), "The mean normal PT the INR divides by.");
    if (geo !== geoAt) throw new Error("PT geometric mean placed out of order");
    g.stat("Geometric mean INR", calc(`GEOMEAN(${RANGE(first, 3, last, 3)})`, m.geoMeanINR, 2));
    const n = g.stat("N", calc(`COUNT(${RANGE(first, 2, last, 2)})`, m.n, 0));
    const pOut = g.stat("PT outside the interval", calc(`COUNTIF(${RANGE(first, 4, last, 4)},"No")`, m.ptOutsideRI, 0));
    const iOut = g.stat("INR outside the interval", calc(`COUNTIF(${RANGE(first, 5, last, 5)},"No")`, m.inrOutsideRI, 0));
    const ptPass = g.stat("PT interval verified", calcPF(`IF(AND(${n}>0,${pOut}/${n}<=0.1),"Pass","Fail")`, pf(!!m.ptRIPass)), "At most 10% outside.");
    const inrPass = g.stat("INR interval verified", calcPF(`IF(AND(${n}>0,${iOut}/${n}<=0.1),"Pass","Fail")`, pf(!!m.inrRIPass)));
    const pass = g.stat("Module 1", calcPF(`IF(AND(${ptPass}="Pass",${inrPass}="Pass"),"Pass","Fail")`, pf(!!m.pass)));
    passCells.push(pass!);
    if (mi === 0) keyStats.push({ label: "Geometric mean PT (s)", ref: geo!, exp: m.geoMeanPT, dp: 2 }, { label: "Geometric mean INR", ref: A1(Number(geo!.slice(1)) + 1, 2), exp: m.geoMeanINR, dp: 2 });
  });
  const raw = deepResolveCensored(JSON.parse(study.dataPoints || "{}"), (study.censoringPolicy || "exclude") as any);
  const mod = (name: string, m: any, rawMod: any) => {
    if (!m) return;
    g.section(name);
    const pairs = ((rawMod?.data || []) as any[]).filter((d) => d.x !== null && d.y !== null);
    const tea = g.stat("TEa for this module (fraction)", input(m.tea));
    g.r++;
    g.head(["Specimen", "x", "y", "Error index", "|Error index| within 1?"]);
    const first = g.r;
    (m.errorIndexResults || []).forEach((e: any, i: number) => {
      const r = g.r;
      g.put(r, 1, text(e.specimenId ?? pairs[i]?.id ?? i + 1));
      const x = g.put(r, 2, input(e.x)), y = g.put(r, 3, input(e.y));
      const ei = g.put(r, 4, calc(`IF(AND(${tea}>0,${x}<>0),(${y}-${x})/(${tea}*${x}),0)`, e.errorIndex, 3)!);
      g.put(r, 5, calcPF(`IF(ABS(${ei})<=1,"Yes","No")`, e.pass ? "Yes" : "No")!);
      g.r++;
    });
    const last = first + (m.errorIndexResults || []).length - 1;
    const X = RANGE(first, 2, last, 2), Y = RANGE(first, 3, last, 3), EI = RANGE(first, 4, last, 4);
    g.r++;
    const n = g.stat("N", calc(`COUNT(${X})`, m.regression.n, 0));
    const SX = `DEVSQ(${X})`, SY = `DEVSQ(${Y})`, SXY = `SUMPRODUCT((${X}-AVERAGE(${X}))*(${Y}-AVERAGE(${Y})))`;
    const slope = g.stat("Deming slope", calc(`(${SY}-${SX}+SQRT((${SY}-${SX})^2+4*${SXY}^2))/(2*${SXY})`, m.regression.slope, 3), "Error ratio 1.");
    g.stat("Deming intercept", calc(`AVERAGE(${Y})-${slope}*AVERAGE(${X})`, m.regression.intercept, 3));
    const r = g.stat("r", calc(`CORREL(${X},${Y})`, m.regression.r, 4));
    g.stat("r²", calc(`${r}^2`, m.regression.r2, 4));
    if (m.regression.n >= 3) g.stat("SEE", calc(`STEYX(${Y},${X})`, m.regression.see, 4));
    g.stat("Average error index", calc(`AVERAGE(${EI})`, m.averageErrorIndex, 3), "Error index = (y - x) / (TEa x x).");
    g.stat("Lowest error index", calc(`MIN(${EI})`, m.errorIndexRange?.min, 3));
    g.stat("Highest error index", calc(`MAX(${EI})`, m.errorIndexRange?.max, 3));
    const cov = g.stat("Coverage (% with |error index| within 1)", calc(`COUNTIF(${RANGE(first, 5, last, 5)},"Yes")/${n}*100`, m.coverage, 0));
    const pass = g.stat(name.split(":")[0], calcPF(`IF(${cov}>=90,"Pass","Fail")`, pf(!!m.pass)), "At least 90% within.");
    passCells.push(pass!);
    keyStats.push({ label: `${name.split(":")[0]}: coverage (%)`, ref: cov!, exp: m.coverage, dp: 0 });
  };
  mod("Module 2: two-instrument comparison", res.module2, raw.module2);
  mod("Module 3: old lot against new lot", res.module3, raw.module3);
  g.r++;
  const overall = g.stat("PT/INR study", calcPF(`IF(AND(${passCells.map((p) => `${p}="Pass"`).join(",") || "FALSE"}),"PASS","FAIL")`, PF(!!res.overallPass)), "Every module that ran passes.");
  keyStats.push({ label: "PT/INR study", ref: overall!, exp: PF(!!res.overallPass) });
}

// ─── QC lot verification ─────────────────────────────────────────────────────

function qcRangeBlock(g: SheetModel, study: any, res: any, keyStats: KeyStat[]) {
  const raw = deepResolveCensored(JSON.parse(study.dataPoints || "{}"), (study.censoringPolicy || "exclude") as any);
  const dps: any[] = raw.dataPoints || [];
  const rows: any[] = res.levelResults || [];
  const valid = (a: any[]) => (a || []).filter((v) => v !== null && v !== undefined && !isNaN(v));
  const maxRuns = Math.max(1, ...dps.map((d) => valid(d.runs).length), ...dps.map((d) => valid(d.priorLotRuns || []).length));
  g.section("Values used: each control's runs on the new lot, and the prior lot where entered");
  g.head(["Analyte / level / analyzer", "Lot", ...Array.from({ length: maxRuns }, (_, i) => `Run ${i + 1}`)]);
  const runRanges: Array<{ cur: string | null; prior: string | null }> = [];
  dps.forEach((d) => {
    const cur = valid(d.runs), prior = valid(d.priorLotRuns || []);
    const name = `${d.analyte} / ${d.level} / ${d.analyzer}`;
    g.put(g.r, 1, text(name)); g.put(g.r, 2, text("New"));
    cur.forEach((v, i) => g.put(g.r, 3 + i, input(v)));
    const curR = cur.length ? RANGE(g.r, 3, g.r, 2 + cur.length) : null;
    g.r++;
    let priorR: string | null = null;
    if (prior.length) {
      g.put(g.r, 1, text(name)); g.put(g.r, 2, text("Prior"));
      prior.forEach((v, i) => g.put(g.r, 3 + i, input(v)));
      priorR = RANGE(g.r, 3, g.r, 2 + prior.length);
      g.r++;
    }
    runRanges.push({ cur: curR, prior: priorR });
  });
  g.section("New lot statistics and checks");
  g.head(["Analyte / level / analyzer", "N", "Mean", "SD", "CV (%)", "Prior N", "Prior mean", "Prior SD", "Prior CV (%)", "Pooled SD", "Mean difference", "% difference from prior", "SDI vs prior", "Bias check", "Vendor mean", "Vendor SD", "Vendor SDI", "Vendor check", "Shift over 10%?"]);
  const first = g.r;
  rows.forEach((l, i) => {
    const r = g.r, rr = runRanges[i] || { cur: null, prior: null };
    g.put(r, 1, text(`${l.analyte} / ${l.level} / ${l.analyzer}`));
    if (!rr.cur) { g.put(r, 2, input(0, 0)); g.r++; return; }
    const N = g.put(r, 2, calc(`COUNT(${rr.cur})`, l.n, 0)!);
    const M = g.put(r, 3, calc(`AVERAGE(${rr.cur})`, l.newMean, 3)!);
    const S = g.put(r, 4, calc(`IF(${N}>1,STDEV(${rr.cur}),0)`, l.newSD, 3)!);
    g.put(r, 5, calc(`IF(${M}<>0,${S}/${M}*100,0)`, l.cv, 2)!);
    let pct: string | null = null;
    if (l.priorLot && rr.prior) {
      const PN = g.put(r, 6, calc(`COUNT(${rr.prior})`, l.priorLot.n, 0)!);
      const PM = g.put(r, 7, calc(`AVERAGE(${rr.prior})`, l.priorLot.mean, 3)!);
      const PS = g.put(r, 8, calc(`STDEV(${rr.prior})`, l.priorLot.sd, 3)!);
      g.put(r, 9, calc(`IF(${PM}<>0,${PS}/${PM}*100,0)`, l.priorLot.cv, 2)!);
      if (l.biasCheck) {
        const pooled = g.put(r, 10, calc(`IF(${N}+${PN}-2<=0,MAX(${S},${PS}),SQRT((MAX(${N}-1,0)*${S}^2+MAX(${PN}-1,0)*${PS}^2)/(${N}+${PN}-2)))`, l.biasCheck.pooledSD, 3)!);
        const D = g.put(r, 11, calc(`${M}-${PM}`, l.biasCheck.deltaMean, 3)!);
        pct = g.put(r, 12, calc(`IF(${PM}<>0,${D}/${PM}*100,0)`, l.biasCheck.pctDiffFromPrior, 2)!);
        const sdi = g.put(r, 13, calc(`IF(${pooled}>0,ABS(${D})/${pooled},0)`, l.biasCheck.sdiVsPriorLot, 2)!);
        const cls = l.biasCheck.classification;
        g.put(r, 14, calc(`IF(${sdi}<1,"accept",IF(${sdi}<2,"caution","fail"))`, cls, undefined, cls === "accept" ? "pass" : cls === "fail" ? "fail" : undefined)!);
      }
    } else if (fin(l.pctDiffFromOld) && fin(l.oldMean)) {
      const PM = g.put(r, 7, input(l.oldMean, 3));
      if (fin(l.oldSD)) g.put(r, 8, input(l.oldSD, 3));
      pct = g.put(r, 12, calc(`IF(${PM}<>0,(${M}-${PM})/${PM}*100,0)`, l.pctDiffFromOld, 2)!);
    }
    if (l.vendorComparison) {
      const VM = g.put(r, 15, input(l.vendorComparison.vendorMean, 3)), VS = g.put(r, 16, input(l.vendorComparison.vendorSD, 3));
      const VSDI = g.put(r, 17, calc(`(${M}-${VM})/${VS}`, l.vendorComparison.sdi, 2)!);
      const vc = l.vendorComparison.classification;
      g.put(r, 18, calc(`IF(ABS(${VSDI})<1,"excellent",IF(ABS(${VSDI})<2,"acceptable",IF(ABS(${VSDI})<3,"investigate","unacceptable")))`, vc, undefined, vc === "excellent" || vc === "acceptable" ? "pass" : vc === "unacceptable" ? "fail" : undefined)!);
    }
    g.put(r, 19, pct ? calc(`IF(ABS(${pct})>10,"Yes","No")`, l.flagShift ? "Yes" : "No")! : text(l.flagShift ? "Yes" : "No"));
    if (i === 0) keyStats.push({ label: `${l.analyte} ${l.level}: mean`, ref: M, exp: l.newMean, dp: 3 }, { label: `${l.analyte} ${l.level}: SD`, ref: S, exp: l.newSD, dp: 3 });
    g.r++;
  });
  const last = first + rows.length - 1;
  g.note("Pooled SD = sqrt(((N - 1) SD^2 + (prior N - 1) prior SD^2) / (N + prior N - 2)). Bias check: SDI under 1 accept, under 2 caution, 2 or more fail. Vendor SDI = (mean - vendor mean) / vendor SD: under 1 excellent, under 2 acceptable, under 3 investigate.");
  g.r++;
  const withBias = rows.filter((l) => l.biasCheck).length;
  const overall = withBias > 0
    ? g.stat("QC lot verification", calcPF(`IF(COUNTIF(${RANGE(first, 14, last, 14)},"fail")=0,"PASS","FAIL")`, PF(!!res.overallPass)), "No bias check at 2 pooled SD or more.")
    : g.stat("QC lot verification", calcPF(`IF(COUNTIF(${RANGE(first, 19, last, 19)},"Yes")=0,"PASS","FAIL")`, PF(!!res.overallPass)), "No level shifted by more than 10% from the previous lot.");
  keyStats.push({ label: "QC lot verification", ref: overall!, exp: PF(!!res.overallPass) });
}

// ─── Multi-analyte coag lot comparison ───────────────────────────────────────

function multiAnalyteBlock(g: SheetModel, study: any, res: any, keyStats: KeyStat[]) {
  const raw = deepResolveCensored(JSON.parse(study.dataPoints || "{}"), (study.censoringPolicy || "exclude") as any);
  g.section("Inputs");
  const isi = g.stat("ISI", input(raw.isi, 3));
  const mnpt = g.stat("Mean normal PT (s)", input(raw.normalMeanPT, 2));
  const teaAt: Record<string, string> = {};
  teaAt.PT = g.stat("PT TEa (fraction)", input(raw.teas?.pt))!;
  teaAt.APTT = g.stat("APTT TEa (fraction)", input(raw.teas?.aptt))!;
  teaAt.Fibrinogen = g.stat("Fibrinogen TEa (fraction)", input(raw.teas?.fib))!;
  g.section("Values used: each specimen on the new and the old lot");
  g.head(["Specimen", "PT new", "PT old", "INR new", "INR old", "PT % diff", "APTT new", "APTT old", "APTT % diff", "Fib new", "Fib old", "Fib % diff"]);
  const first = g.r;
  const sp: any[] = res.specimens || [];
  sp.forEach((s) => {
    const r = g.r;
    g.put(r, 1, text(s.specimenId));
    const cols: Array<[number, any]> = [[2, s.ptNew], [3, s.ptOld], [7, s.apttNew], [8, s.apttOld], [10, s.fibNew], [11, s.fibOld]];
    cols.forEach(([c, v]) => { if (fin(v)) g.put(r, c, input(v)); });
    if (fin(s.ptNewINR)) g.put(r, 4, calc(`(${A1(r, 2)}/${mnpt})^${isi}`, s.ptNewINR, 2)!);
    if (fin(s.ptOldINR)) g.put(r, 5, calc(`(${A1(r, 3)}/${mnpt})^${isi}`, s.ptOldINR, 2)!);
    if (fin(s.ptPctDiff)) g.put(r, 6, calc(`(${A1(r, 2)}-${A1(r, 3)})/${A1(r, 3)}*100`, s.ptPctDiff, 1)!);
    if (fin(s.apttPctDiff)) g.put(r, 9, calc(`(${A1(r, 7)}-${A1(r, 8)})/${A1(r, 8)}*100`, s.apttPctDiff, 1)!);
    if (fin(s.fibPctDiff)) g.put(r, 12, calc(`(${A1(r, 10)}-${A1(r, 11)})/${A1(r, 11)}*100`, s.fibPctDiff, 1)!);
    g.r++;
  });
  const last = first + Math.max(sp.length, 1) - 1;
  const passCells: string[] = [];
  for (const a of res.analyteResults || []) {
    if (!(a.n > 0)) continue;
    g.section(`${a.analyte}: complete pairs`);
    g.head(["Specimen", "New lot", "Old lot", "% difference", "Over TEa?"]);
    const f = g.r;
    (a.specimens || []).forEach((s: any) => {
      const r = g.r;
      g.put(r, 1, text(s.specimenId));
      const nw = g.put(r, 2, input(s.newVal)), od = g.put(r, 3, input(s.oldVal));
      const p = g.put(r, 4, calc(`(${nw}-${od})/${od}*100`, s.pctDiff, 1)!);
      g.put(r, 5, calc(`IF(ABS(${p})>${teaAt[a.analyte]}*100,"Yes","No")`, s.flagged ? "Yes" : "No", undefined, s.flagged ? "fail" : undefined)!);
      g.r++;
    });
    const l = f + a.specimens.length - 1;
    const NEW = RANGE(f, 2, l, 2), OLD = RANGE(f, 3, l, 3), P = RANGE(f, 4, l, 4);
    g.r++;
    g.stat("N", calc(`COUNT(${NEW})`, a.n, 0));
    g.stat("Mean, new lot", calc(`AVERAGE(${NEW})`, a.meanNew, 2));
    g.stat("Mean, old lot", calc(`AVERAGE(${OLD})`, a.meanOld, 2));
    const mp = g.stat("Mean % difference", calc(`AVERAGE(${P})`, a.meanPctDiff, 1));
    if (a.n > 1) g.stat("SD of % difference", calc(`STDEV(${P})`, a.sdPctDiff, 1));
    if (a.n >= 2) g.stat("r (old against new)", calc(`CORREL(${OLD},${NEW})`, a.r, 4));
    const pass = g.stat(a.analyte, calcPF(`IF(ABS(${mp})<=${teaAt[a.analyte]}*100,"Pass","Fail")`, pf(!!a.pass)), "Mean % difference within TEa.");
    passCells.push(pass!);
    keyStats.push({ label: `${a.analyte}: mean % difference`, ref: mp!, exp: a.meanPctDiff, dp: 1 });
  }
  if (res.ptINRValidation) {
    g.section("PT INR check");
    g.stat("Mean INR, new lot", calc(`AVERAGE(${RANGE(first, 4, last, 4)})`, res.ptINRValidation.meanNewINR, 2));
    g.stat("Mean INR, old lot", calc(`AVERAGE(${RANGE(first, 5, last, 5)})`, res.ptINRValidation.meanOldINR, 2));
    const pt = (res.analyteResults || [])[0];
    const ptMeanRef = (() => { for (const [ad, c] of Array.from(g.cells.entries())) if (c.kind === "label" && c.v === "Mean, new lot") return A1(Number(ad.slice(1)), 2); return null; })();
    if (ptMeanRef && pt) {
      const ratio = g.stat("Ratio (mean new PT / mean normal PT)", calc(`${ptMeanRef}/${mnpt}`, pt.meanNew / raw.normalMeanPT, 3));
      g.stat("Expected INR (ratio ^ ISI)", calc(`${ratio}^${isi}`, Math.pow(pt.meanNew / raw.normalMeanPT, raw.isi), 2));
    }
    g.note(String(res.ptINRValidation.isiCheck || ""));
  }
  g.r++;
  const overall = g.stat("Multi-analyte lot comparison", calcPF(`IF(AND(${passCells.map((p) => `${p}="Pass"`).join(",") || "TRUE"}),"PASS","FAIL")`, PF(!!res.overallPass)), "Every analyte with results passes.");
  keyStats.push({ label: "Multi-analyte lot comparison", ref: overall!, exp: PF(!!res.overallPass) });
}

// ─── Reference range ─────────────────────────────────────────────────────────

function refIntervalBlock(g: SheetModel, study: any, res: any, keyStats: KeyStat[]) {
  g.section("Reference range");
  const lo = g.stat(`Low${res.units ? `, ${res.units}` : ""}`, input(res.refLow));
  const hi = g.stat(`High${res.units ? `, ${res.units}` : ""}`, input(res.refHigh));
  g.section("Values used: each specimen with a result, after any the laboratory excluded and the censoring policy");
  g.head(["Specimen", "Result", "Within the range?"]);
  const first = g.r;
  (res.specimens || []).forEach((s: any) => {
    const r = g.r;
    g.put(r, 1, text(s.specimenId));
    const v = g.put(r, 2, input(s.value));
    g.put(r, 3, calcPF(`IF(AND(${v}>=${lo},${v}<=${hi}),"Yes","No")`, s.inRange ? "Yes" : "No")!);
    g.r++;
  });
  const last = first + Math.max((res.specimens || []).length, 1) - 1;
  g.r++;
  const n = g.stat("N", calc(`COUNT(${RANGE(first, 2, last, 2)})`, res.n, 0));
  const out = g.stat("Outside the range", calc(`COUNTIF(${RANGE(first, 3, last, 3)},"No")`, res.outsideCount, 0));
  const pct = g.stat("Outside the range (%)", calc(`IF(${n}>0,${out}/${n}*100,0)`, res.outsidePct, 1));
  const overall = g.stat("Reference range verification", calcPF(`IF(AND(${n}>=20,${out}<=INT(${n}*0.1)),"PASS","FAIL")`, PF(!!res.overallPass)), "At least 20 results, and at most 10% outside (CLSI EP28-A3c).");
  keyStats.push({ label: "Outside the range (%)", ref: pct!, exp: res.outsidePct, dp: 1 }, { label: "Reference range verification", ref: overall!, exp: PF(!!res.overallPass) });
}

// ─── Analytical sensitivity ──────────────────────────────────────────────────

function sensitivityBlock(g: SheetModel, study: any, res: any, keyStats: KeyStat[]) {
  const inp = (JSON.parse(study.dataPoints || "{}") || {}).input || {};
  const blanks = (inp.blanks || []).filter((r: any) => r.value != null && !isNaN(r.value));
  g.section("Limit of blank");
  g.head(["#", "Blank result", "Lot"]);
  const bf = g.r;
  blanks.forEach((b: any, i: number) => { g.put(g.r, 1, text(i + 1)); g.put(g.r, 2, input(b.value, 4)); if (b.lot) g.put(g.r, 3, text(b.lot)); g.r++; });
  const bl = bf + Math.max(blanks.length, 1) - 1, BR = RANGE(bf, 2, bl, 2);
  g.r++;
  g.stat("N", calc(`COUNT(${BR})`, res.lob?.nBlank, 0));
  const mb = g.stat("Mean of blanks", calc(`AVERAGE(${BR})`, res.lob?.meanBlank, 4));
  const sb = g.stat("SD of blanks", calc(`STDEV(${BR})`, res.lob?.sdBlank, 4));
  const lob = g.stat("LoB, parametric", calc(`${mb}+1.645*${sb}`, res.lob?.parametric, 4), "mean + 1.645 x SD");
  g.stat("LoB, non-parametric", calc(`PERCENTILE(${BR},0.95)`, res.lob?.nonParametric, 4), "95th percentile, interpolated between ranks (Excel PERCENTILE).");
  const byLot = res.lob?.byLot || {};
  if (Object.keys(byLot).length) {
    g.r++;
    g.head(["Lot", "N", "Mean", "SD", "LoB, parametric", "LoB, non-parametric"]);
    for (const [lot, d] of Object.entries(byLot) as [string, any][]) {
      const r = g.r;
      g.put(r, 1, text(lot));
      // Each lot's blanks, chosen from the list above by the lot column.
      const L = RANGE(bf, 3, bl, 3), q = JSON.stringify(lot);
      g.put(r, 2, calc(`COUNTIF(${L},${q})`, d.n, 0)!);
      const m = g.put(r, 3, calc(`AVERAGEIF(${L},${q},${BR})`, d.mean, 4)!);
      const s = g.put(r, 4, calc(`IF(${A1(r, 2)}<2,0,SQRT(SUMPRODUCT((${L}=${q})*(${BR}-${m})^2)/(${A1(r, 2)}-1)))`, d.sd, 4)!);
      g.put(r, 5, calc(`${m}+1.645*${s}`, d.lobParametric, 4)!);
      g.put(r, 6, valueCell(d.lobNonParametric, 4)!);
      g.r++;
    }
    g.note("A lot's non-parametric LoB is the 95th percentile of that lot's blanks alone; Excel has no single-cell percentile of a filtered list without an array formula, so it is VeritaCheck's value.");
  }
  g.section("Limit of detection");
  const low = (inp.lowLevel || []).filter((r: any) => r.value != null && !isNaN(r.value));
  const formula = lodFactorMethodOf(inp) === LOD_FACTOR_FORMULA;
  const groups = lowLevelSamples(low);
  g.note(formula ? "Low-level results by sample, one column per sample. The SD is pooled within samples." : "Low-level results. This study was worked out with the superseded factor table, as it was saved.");
  const maxN = Math.max(1, ...groups.map((gr) => gr.values.length));
  g.head(["#", ...groups.map((gr) => gr.label || "Low-level sample")]);
  const lf = g.r;
  for (let i = 0; i < maxN; i++) { g.put(g.r, 1, text(i + 1)); groups.forEach((gr, j) => { if (i < gr.values.length) g.put(g.r, 2 + j, input(gr.values[i], 4)); }); g.r++; }
  const ranges = groups.map((gr, j) => RANGE(lf, 2 + j, lf + gr.values.length - 1, 2 + j));
  g.r++;
  const L = g.stat("L, low-level results", calc(ranges.map((r) => `COUNT(${r})`).join("+") || "0", res.lod?.nLowLevel, 0));
  let sd: string | null, cp: string | null;
  if (formula) {
    const K = g.stat("K, samples", input(groups.length, 0), "One column per sample above.");
    sd = g.stat("SD pooled within samples", calc(`SQRT((${ranges.map((r) => `DEVSQ(${r})`).join("+")})/(${L}-${K}))`, res.lod?.sdLowLevel, 4), "sqrt(sum of squared deviations from each sample's mean / (L - K))");
    cp = g.stat("cp", calc(`1.645/(1-1/(4*(${L}-${K})))`, res.lod?.cBeta, 3), "CLSI EP17-A2: cp = 1.645 / (1 - 1/(4 x (L - K)))");
  } else {
    sd = g.stat("SD of low-level results", calc(`STDEV(${ranges.join(",")})`, res.lod?.sdLowLevel, 4));
    cp = g.stat("Cβ (superseded table)", valueCell(res.lod?.cBeta, 3), "Read from the table this study was saved with (no closed form); kept so the saved result reproduces.");
  }
  const lod = cp && sd && lob ? g.stat("LoD", calc(`${lob}+${cp}*${sd}`, res.lod?.value, 4), "LoB (parametric) + cp x SD") : null;
  keyStats.push({ label: "LoB, parametric", ref: lob!, exp: res.lob?.parametric, dp: 4 }, { label: "LoD", ref: lod!, exp: res.lod?.value, dp: 4 });
  let loqCell: string | null = null;
  if (res.loq) {
    g.section("Limit of quantitation");
    const cvT = g.stat("CV limit (%)", input(res.loq.cvThreshold, 0)), biasT = g.stat("Bias limit (%)", input(res.loq.biasThreshold, 0));
    const levels = (inp.loqLevels || []).map((gr: any) => ({ exp: gr.expectedConcentration, vals: (gr.replicates || []).filter((r: any) => r.value != null && !isNaN(r.value)).map((r: any) => r.value) }))
      .sort((a: any, b: any) => a.exp - b.exp);
    const maxR = Math.max(1, ...levels.map((l: any) => l.vals.length));
    g.r++;
    g.head(["Expected", ...Array.from({ length: maxR }, (_, i) => `Rep ${i + 1}`), "Mean", "SD", "CV (%)", "Bias", "Bias (%)", "Meets both?"]);
    const qf = g.r;
    levels.forEach((l: any, i: number) => {
      const r = g.r, b = (res.loq.byLevel || [])[i] || {};
      const e = g.put(r, 1, input(l.exp, 4));
      l.vals.forEach((v: number, k: number) => g.put(r, 2 + k, input(v, 4)));
      const R = RANGE(r, 2, r, 1 + Math.max(l.vals.length, 1));
      const c0 = 2 + maxR;
      const m = g.put(r, c0, calc(`IF(COUNT(${R})>0,AVERAGE(${R}),0)`, b.meanObserved, 4)!);
      const s = g.put(r, c0 + 1, calc(`IF(COUNT(${R})>1,STDEV(${R}),0)`, b.sd, 4)!);
      const cv = g.put(r, c0 + 2, calc(`IF(${m}<>0,${s}/${m}*100,0)`, b.cv, 2)!);
      const bias = g.put(r, c0 + 3, calc(`${m}-${e}`, b.bias, 4)!);
      const bp = g.put(r, c0 + 4, calc(`IF(${e}<>0,${bias}/${e}*100,0)`, b.biasPct, 2)!);
      g.put(r, c0 + 5, calcPF(`IF(AND(${cv}<=${cvT},ABS(${bp})<=${biasT}),"Yes","No")`, b.meetsLoq ? "Yes" : "No")!);
      g.r++;
    });
    const ql = qf + levels.length - 1;
    g.r++;
    loqCell = g.stat("LoQ (lowest level meeting both)", calc(`IFERROR(INDEX(${RANGE(qf, 1, ql, 1)},MATCH("Yes",${RANGE(qf, 7 + maxR, ql, 7 + maxR)},0)),"Not identified")`, res.loq.value === null ? "Not identified" : res.loq.value, 4));
    if (loqCell) keyStats.push({ label: "LoQ", ref: loqCell, exp: res.loq.value === null ? "Not identified" : res.loq.value, dp: 4 });
  }
  g.r++;
  let overall: string | null;
  const claim = res.manufacturerClaim || {};
  if (res.mode === "verification" && inp.manufacturerClaim) {
    const parts: string[] = [];
    if (claim.lob !== undefined) { const c = g.stat("Manufacturer's LoB claim", input(claim.lob, 4)); parts.push(`${lob}<=${c}`); }
    if (claim.lod !== undefined) { const c = g.stat("Manufacturer's LoD claim", input(claim.lod, 4)); parts.push(`${lod}<=${c}`); }
    if (claim.loq !== undefined && res.loq && loqCell) { const c = g.stat("Manufacturer's LoQ claim", input(claim.loq, 4)); parts.push(`ISNUMBER(${loqCell})`, `IF(ISNUMBER(${loqCell}),${loqCell}<=${c},FALSE)`); }
    overall = g.stat("Analytical sensitivity", calcPF(`IF(AND(${parts.join(",") || "TRUE"}),"PASS","FAIL")`, PF(!!res.overallPass)), "Each observed limit at or below the manufacturer's claim.");
  } else {
    overall = g.stat("Analytical sensitivity", calcPF(`IF(AND(${lod}>${lob}${loqCell ? `,ISNUMBER(${loqCell})` : ""}),"PASS","FAIL")`, PF(!!res.overallPass)), "LoD above LoB, and an LoQ identified when LoQ levels were run.");
  }
  keyStats.push({ label: "Analytical sensitivity", ref: overall!, exp: PF(!!res.overallPass) });
}

// ─── Carryover ───────────────────────────────────────────────────────────────

function carryoverBlock(g: SheetModel, study: any, res: any, keyStats: KeyStat[]) {
  g.section("Values used: each specimen in the order tested");
  g.head(["Sequence", "Type (L or H)", "Result", "Classification"]);
  const f = g.r;
  (res.specimens || []).forEach((s: any, i: number) => {
    const r = g.r;
    g.put(r, 1, text(s.sequence)); g.put(r, 2, text(s.sample_type)); g.put(r, 3, input(s.value, 4));
    if (i === 0) g.put(r, 4, text(""));
    else g.put(r, 4, calc(`IF(${A1(r, 2)}="L",IF(${A1(r - 1, 2)}="L","L-after-L","L-after-H"),IF(${A1(r - 1, 2)}="H","H-after-H","H-after-L"))`, s.classification)!);
    g.r++;
  });
  const l = f + Math.max((res.specimens || []).length, 1) - 1;
  const T = RANGE(f, 2, l, 2), V = RANGE(f, 3, l, 3), C = RANGE(f, 4, l, 4);
  g.r++;
  const mL = g.stat("Mean of L", calc(`IFERROR(AVERAGEIF(${T},"L",${V}),0)`, res.mean_L, 4));
  const mH = g.stat("Mean of H", calc(`IFERROR(AVERAGEIF(${T},"H",${V}),0)`, res.mean_H, 4));
  const nLL = g.stat("N, L after L", calc(`COUNTIF(${C},"L-after-L")`, res.n_LL, 0));
  const nLH = g.stat("N, L after H", calc(`COUNTIF(${C},"L-after-H")`, res.n_LH, 0));
  const mLL = g.stat("Mean, L after L", calc(`IFERROR(AVERAGEIF(${C},"L-after-L",${V}),0)`, res.mean_LL, 4));
  const mLH = g.stat("Mean, L after H", calc(`IFERROR(AVERAGEIF(${C},"L-after-H",${V}),0)`, res.mean_LH, 4));
  const sLL = g.stat("SD, L after L", calc(`IF(${nLL}<2,0,SQRT(SUMPRODUCT((${C}="L-after-L")*(${V}-${mLL})^2)/(${nLL}-1)))`, res.sd_LL, 4));
  g.stat("SD, L after H", calc(`IF(${nLH}<2,0,SQRT(SUMPRODUCT((${C}="L-after-H")*(${V}-${mLH})^2)/(${nLH}-1)))`, res.sd_LH, 4));
  const co = g.stat("Carryover (absolute)", calc(`ABS(${mLH}-${mLL})`, res.carryover_absolute, 3), "|mean L after H - mean L after L|");
  if (fin(res.carryover_pct)) g.stat("Carryover (%)", calc(`(${mLH}-${mLL})/(${mH}-${mL})*100`, res.carryover_pct, 2), "(mean L after H - mean L after L) / (mean H - mean L) x 100");
  const el = g.stat("Error limit", calc(`3*${sLL}`, res.error_limit, 3), "3 x SD of the L after L results");
  const overall = g.stat("Carryover", calcPF(`IF(AND(${nLL}>=2,${nLH}>=1,${co}<=${el}),"PASS","FAIL")`, PF(!!res.overallPass)), "At least 2 L after L and 1 L after H, and carryover within the error limit.");
  keyStats.push({ label: "Carryover (absolute)", ref: co!, exp: res.carryover_absolute, dp: 3 }, { label: "Error limit", ref: el!, exp: res.error_limit, dp: 3 }, { label: "Carryover", ref: overall!, exp: PF(!!res.overallPass) });
}

// ─── Accuracy / bias, linearity, reportable range ────────────────────────────

function levelsBlock(g: SheetModel, study: any, res: any, keyStats: KeyStat[]) {
  const crit = criterionBlock(g, study);
  const raw = deepResolveCensored(JSON.parse(study.dataPoints || "{}"), (study.censoringPolicy || "exclude") as any);
  const inLevels: any[] = Array.isArray(raw.levels) ? raw.levels : [];
  const levels: any[] = res.levels || [];
  const reps = inLevels.map((lv) => (lv.replicates || []).filter((v: any) => v !== undefined && v !== null && !isNaN(v)) as number[]);
  const maxR = Math.max(1, ...reps.map((r) => r.length));
  const isLin = study.studyType === "linearity";
  g.section("Values used: each level's assigned value and replicates");
  g.head(["Level", "Assigned", ...Array.from({ length: maxR }, (_, i) => `Rep ${i + 1}`), "N", "Mean", "SD", "% Recovery", "|Bias|", ...(isLin ? [] : ["|Bias| (%)"]), "Allowance", "Verdict"]);
  const first = g.r;
  const c0 = 3 + maxR;
  const rowOf: number[] = [];
  levels.forEach((l, i) => {
    const r = g.r;
    rowOf.push(r);
    g.put(r, 1, text(l.name));
    const a = g.put(r, 2, input(l.assigned_value));
    (reps[i] || []).forEach((v, k) => g.put(r, 3 + k, input(v)));
    if (l.verdict === "incomplete") { g.put(r, c0, input(l.n, 0)); g.put(r, c0 + (isLin ? 6 : 7), text("incomplete")); g.r++; return; }
    const R = RANGE(r, 3, r, 2 + Math.max(reps[i].length, 1));
    g.put(r, c0, calc(`COUNT(${R})`, l.n, 0)!);
    const m = g.put(r, c0 + 1, calc(`AVERAGE(${R})`, l.mean, 3)!);
    g.put(r, c0 + 2, calc(`IF(COUNT(${R})>1,STDEV(${R}),0)`, l.sd, 4)!);
    g.put(r, c0 + 3, calc(`${m}/${a}*100`, l.pctRecovery, 2)!);
    const b = g.put(r, c0 + 4, calc(`ABS(${m}-${a})`, l.absBias, 3)!);
    let c = c0 + 5;
    if (!isLin) { g.put(r, c, calc(`${b}/ABS(${a})*100`, l.absBiasPct, 2)!); c++; }
    const al = g.put(r, c, calc(allowance(a, crit), l.allowance, 3)!);
    g.put(r, c + 1, calc(`IF(${b}<=${al}+${EPS},"pass","fail")`, l.verdict, undefined, pfStatus(l.verdict))!);
    g.r++;
  });
  const last = first + levels.length - 1;
  const verdictCol = c0 + (isLin ? 6 : 7);
  const V = RANGE(first, verdictCol, last, verdictCol);
  g.r++;
  if (!isLin) {
    const allPass = g.stat(study.studyType === "accuracy_bias" ? "Accuracy / bias" : "Reportable range", calcPF(`IF(AND(COUNTIF(${V},"pass")=${levels.length},${levels.length}>0),"PASS","FAIL")`, PF(!!res.overallPass)), "Every level's |mean - assigned| within the allowance.");
    if (study.studyType === "reportable_range") {
      if (fin(res.claimed_range_low)) g.stat("Claimed range low", input(res.claimed_range_low));
      if (fin(res.claimed_range_high)) g.stat("Claimed range high", input(res.claimed_range_high));
    }
    const recRange = RANGE(first, c0 + 3, last, c0 + 3);
    if (levels.some((l) => fin(l.pctRecovery))) {
      const rec = levels.filter((l) => fin(l.pctRecovery)).map((l) => l.pctRecovery);
      keyStats.push({ label: "Lowest % recovery", ref: g.stat("Lowest % recovery", calc(`MIN(${recRange})`, Math.min(...rec), 2))!, exp: Math.min(...rec), dp: 2 });
      keyStats.push({ label: "Highest % recovery", ref: g.stat("Highest % recovery", calc(`MAX(${recRange})`, Math.max(...rec), 2))!, exp: Math.max(...rec), dp: 2 });
    }
    keyStats.push({ label: study.studyType === "accuracy_bias" ? "Accuracy / bias" : "Reportable range", ref: allPass!, exp: PF(!!res.overallPass) });
    return;
  }
  // Linearity: OLS of each usable level's mean on its assigned value.
  const usable = levels.map((l, i) => ({ l, r: rowOf[i] })).filter(({ l }) => l.assigned_value !== null && l.assigned_value !== undefined && l.assigned_value !== 0 && l.mean !== null);
  let x: string, y: string;
  const contiguous = usable.length === levels.length;
  if (contiguous) { x = RANGE(first, 2, last, 2); y = RANGE(first, c0 + 1, last, c0 + 1); }
  else {
    g.note("Levels with an assigned value and a mean, used for the line:");
    g.head(["Level", "Assigned", "Mean"]);
    const pf0 = g.r;
    usable.forEach(({ l, r }) => { g.put(g.r, 1, text(l.name)); g.put(g.r, 2, calc(A1(r, 2), l.assigned_value, 3)!); g.put(g.r, 3, calc(A1(r, c0 + 1), l.mean, 3)!); g.r++; });
    x = RANGE(pf0, 2, pf0 + usable.length - 1, 2); y = RANGE(pf0, 3, pf0 + usable.length - 1, 3);
    g.r++;
  }
  let slope: string | null = null, r2: string | null = null, sb: string | null = null;
  if (usable.length >= 3) {
    slope = g.stat("Slope", calc(`SLOPE(${y},${x})`, res.slope, 4), "Ordinary least squares, mean on assigned.");
    g.stat("Intercept", calc(`INTERCEPT(${y},${x})`, res.intercept, 3));
    r2 = g.stat("r²", calc(`RSQ(${y},${x})`, res.r2, 4));
    sb = g.stat("|slope - 1| x 100 (%)", calc(`ABS(${slope}-1)*100`, res.slopeBiasPct, 2));
  }
  const failed = g.stat("Levels outside the allowance", calc(`COUNTIF(${V},"fail")`, res.levelsFailed, 0));
  const judged = levels.filter((l) => l.verdict === "pass" || l.verdict === "fail");
  if (judged.length) g.stat("Largest |mean - assigned|", calc(`MAX(${RANGE(first, c0 + 4, last, c0 + 4)})`, res.maxAbsBias, 3));
  if (slope && r2 && sb) {
    const slopeRule = crit.pct ? `${sb}<=${crit.TEA}*100+${EPS}` : `${failed}=0`;
    const overall = g.stat("Linearity", calcPF(`IF(AND(${slopeRule},${r2}>=0.95-${EPS}),"PASS","FAIL")`, PF(!!res.overallPass)),
      crit.pct ? "|slope - 1| x 100 within TEa x 100, and r² at least 0.95." : "Every level's mean within the limit of its assigned value, and r² at least 0.95.");
    keyStats.push({ label: "Slope", ref: slope, exp: res.slope, dp: 4 }, { label: "r²", ref: r2, exp: res.r2, dp: 4 }, { label: "Linearity", ref: overall!, exp: PF(!!res.overallPass) });
  } else {
    g.note("Fewer than 3 usable levels, so no line is fitted and the study does not pass.");
  }
}

// ─── Manual differential ─────────────────────────────────────────────────────

function manualDiffBlock(g: SheetModel, study: any, res: any, keyStats: KeyStat[]) {
  g.section("Manual differential against the reference");
  const N = g.stat("Cells counted (N)", input(res.cellsCounted, 0));
  g.r++;
  g.head(["Cell class", "Manual count", "Reference %", "Manual %", "95% limit low (%)", "95% limit high (%)", "Reference within limits?"]);
  const f = g.r;
  (res.classes || []).forEach((c: any) => {
    const r = g.r;
    g.put(r, 1, text(c.name));
    const x = g.put(r, 2, input(c.manualCount, 0)), ref = g.put(r, 3, input(c.referencePct, 1));
    g.put(r, 4, calc(`IF(${N}>0,${x}/${N}*100,0)`, c.manualPct, 1)!);
    const lo = g.put(r, 5, calc(`IF(${x}=0,0,BETAINV(0.025,${x},${N}-${x}+1))*100`, c.ciLoPct, 1)!);
    const hi = g.put(r, 6, calc(`IF(${x}=${N},1,BETAINV(0.975,${x}+1,${N}-${x}))*100`, c.ciHiPct, 1)!);
    g.put(r, 7, calcPF(`IF(AND(${ref}>=${lo}-${EPS},${ref}<=${hi}+${EPS}),"Yes","No")`, c.within ? "Yes" : "No")!);
    g.r++;
  });
  const l = f + Math.max((res.classes || []).length, 1) - 1;
  g.r++;
  g.note("Exact binomial (Clopper-Pearson, Rümke) 95% limits of the manual count: low = BETAINV(0.025, x, N - x + 1), high = BETAINV(0.975, x + 1, N - x).");
  g.stat("Sum of manual counts", calc(`SUM(${RANGE(f, 2, l, 2)})`, res.countSum, 0));
  const overall = g.stat("Manual differential", calcPF(`IF(AND(COUNTIF(${RANGE(f, 7, l, 7)},"Yes")=${(res.classes || []).length},${(res.classes || []).length}>0),"PASS","FAIL")`, PF(!!res.overallPass)), "Every class within its limits.");
  keyStats.push({ label: "Manual differential", ref: overall!, exp: PF(!!res.overallPass) });
}

// ─── Heparin therapeutic range ───────────────────────────────────────────────

function heparinBlock(g: SheetModel, study: any, res: any, keyStats: KeyStat[]) {
  const inp = normalizeHeparinInput(JSON.parse(study.dataPoints || "{}"));
  g.section("Targets");
  const tl = g.stat("Anti-Xa target low (IU/mL)", input(res.targetLow, 2)), th = g.stat("Anti-Xa target high (IU/mL)", input(res.targetHigh, 2));
  g.section("Values used: included samples with both results");
  g.head(["Sample", "Patient", "Anti-Xa (IU/mL)", "aPTT (s)", "INR", "Samples from this patient", "Residual (s)"]);
  const f = g.r;
  const inc = (res.rows || []).filter((s: any) => s.included);
  const slopeRow = f + inc.length + 1; // set below; residuals reference the slope and intercept cells
  const slopeAt = A1(slopeRow + 1, 2), intAt = A1(slopeRow + 2, 2);
  inc.forEach((s: any) => {
    const r = g.r;
    g.put(r, 1, text(s.id)); g.put(r, 2, text(s.patientCode.toUpperCase() || "(no patient code)"));
    const x = g.put(r, 3, input(s.antiXa, 2)), y = g.put(r, 4, input(s.aptt, 1));
    if (s.inr !== null) g.put(r, 5, input(s.inr, 2));
    g.put(r, 6, calc(`COUNTIF(${RANGE(f, 2, f + inc.length - 1, 2)},${A1(r, 2)})`, inc.filter((o: any) => (o.patientCode.toUpperCase() || "(no patient code)") === (s.patientCode.toUpperCase() || "(no patient code)")).length, 0)!);
    if (fin(s.residual)) g.put(r, 7, calc(`${y}-(${intAt}+${slopeAt}*${x})`, s.residual, 1)!);
    g.r++;
  });
  const l = f + Math.max(inc.length, 1) - 1;
  const X = RANGE(f, 3, l, 3), Y = RANGE(f, 4, l, 4);
  g.r++;
  const n = g.stat("N included", calc(`COUNT(${X})`, res.n, 0));
  if (fin(res.slope)) {
    const s = g.stat("Slope (s per IU/mL)", calc(`SLOPE(${Y},${X})`, res.slope, 2), "Ordinary least squares, aPTT on anti-Xa.");
    const i = g.stat("Intercept (s)", calc(`INTERCEPT(${Y},${X})`, res.intercept, 2));
    if (s !== slopeAt || i !== intAt) throw new Error("heparin line placed out of order");
    if (fin(res.r)) { const r = g.stat("r", calc(`CORREL(${X},${Y})`, res.r, 4)); g.stat("r²", calc(`${r}^2`, res.r2, 4)); }
    if (fin(res.see)) g.stat("SEE (s)", calc(`STEYX(${Y},${X})`, res.see, 2));
    const lo = g.stat("aPTT at the low target (s)", calc(`${i}+${s}*${tl}`, res.rangeLow, 2));
    const hi = g.stat("aPTT at the high target (s)", calc(`${i}+${s}*${th}`, res.rangeHigh, 2));
    const lr = g.stat("Therapeutic range low, as reported (s)", calc(`ROUND(${lo},0)`, res.rangeLowRounded, 0));
    const hr = g.stat("Therapeutic range high, as reported (s)", calc(`ROUND(${hi},0)`, res.rangeHighRounded, 0));
    keyStats.push({ label: "Therapeutic range low (s)", ref: lr!, exp: res.rangeLowRounded, dp: 0 }, { label: "Therapeutic range high (s)", ref: hr!, exp: res.rangeHighRounded, dp: 0 });
  }
  const mp = g.stat("Most samples from one patient", calc(`MAX(${RANGE(f, 6, l, 6)})`, res.maxPatientCount, 0));
  g.stat("Most samples from one patient (%)", calc(`IF(${n}>0,${mp}/${n}*100,0)`, res.maxPatientPct, 1), `Limit: under ${HEPARIN_MAX_PATIENT_PCT}%.`);
  g.stat(`Included samples with INR above ${HEPARIN_INR_LIMIT}`, calc(`COUNTIF(${RANGE(f, 5, l, 5)},">${HEPARIN_INR_LIMIT}")`, res.inrAboveLimit, 0));
  g.note(`The sample set meets the criteria when at least ${HEPARIN_MIN_SAMPLES} samples are included, under ${HEPARIN_MAX_PATIENT_PCT}% come from one patient, none has an INR above ${HEPARIN_INR_LIMIT}, every excluded sample has a reason, and aPTT rises with anti-Xa. Those checks are listed on the report; the overall result is "${res.meets ? "meets" : "does not meet"}".`);
  keyStats.push({ label: "N included", ref: n!, exp: res.n, dp: 0 });
  void inp;
}

// ─── Entry point ─────────────────────────────────────────────────────────────

export function buildCalcModel(study: any, results: any): CalcModel {
  const g = new SheetModel("Calculations", 12);
  g.put(1, 1, { kind: "section", v: `Calculations: ${study.testName ?? "study"}${study.id ? ` (study ${study.id})` : ""}` });
  g.merges.push(`A1:${colLetter(12)}1`);
  g.r = 2;
  g.note("Shaded cells are live Excel formulas over the values above them; each opens showing VeritaCheck's value. Italic cells are VeritaCheck's values for a method with no single Excel formula, with the method named.");
  const keyStats: KeyStat[] = [];
  const type = String(study.studyType);
  const names: string[] = (() => { try { return JSON.parse(study.instruments || "[]"); } catch { return []; } })();
  if (type === "cal_ver") {
    const crit = criterionBlock(g, study);
    calVerBlock(g, study, results, names.filter((n) => results.levelResults?.some((l: any) => l.instruments?.[n])), crit, keyStats, "Calibration verification");
  } else if (type === "cal_ver_correlation") {
    const crit = criterionBlock(g, study);
    calVerBlock(g, study, results.calVer, names, crit, keyStats, "Calibration verification: each analyzer against the assigned values");
    if (results.correlation) methodCompBlock(g, study, results.correlation, names.slice(1), results.primary || names[0], crit, keyStats, `Correlation: each analyzer against ${results.primary || names[0]}`);
    g.r++;
    g.stat("Overall", calc(`"${PF(!!results.overallPass)}"`, PF(!!results.overallPass), undefined, results.overallPass ? "pass" : "fail"), "Both halves must pass; see each half's own result above.");
  } else if (type === "method_comparison" && results.type === "qualitative") {
    qualitativeBlock(g, study, results, keyStats);
  } else if (type === "method_comparison" && results.type === "semi_quantitative") {
    semiQuantBlock(g, study, results, keyStats);
  } else if (type === "method_comparison") {
    const crit = criterionBlock(g, study);
    const levels: any[] = results.levelResults || [];
    const comps = names.filter((n) => levels.some((l) => l.instruments?.[n]));
    const raw: any[] = (() => { try { return JSON.parse(study.dataPoints || "[]"); } catch { return []; } })();
    const allIn = Array.isArray(raw) && raw.length > 0 && names.every((n) => n in (raw[0]?.instrumentValues || {}));
    const primary = allIn && names.length >= 2 ? names[0] : "Primary (expected value)";
    methodCompBlock(g, study, results, comps, primary, crit, keyStats, "Correlation / Method Comparison");
  } else if (type === "precision") precisionBlock(g, study, results, keyStats);
  else if (type === "lot_to_lot") lotToLotBlock(g, study, results, keyStats);
  else if (type === "pt_coag") ptCoagBlock(g, study, results, keyStats);
  else if (type === "qc_range") qcRangeBlock(g, study, results, keyStats);
  else if (type === "multi_analyte_coag") multiAnalyteBlock(g, study, results, keyStats);
  else if (type === "ref_interval") refIntervalBlock(g, study, results, keyStats);
  else if (type === "sensitivity") sensitivityBlock(g, study, results, keyStats);
  else if (type === "carryover") carryoverBlock(g, study, results, keyStats);
  else if (type === "accuracy_bias" || type === "linearity" || type === "reportable_range") levelsBlock(g, study, results, keyStats);
  else if (type === "manual_diff") manualDiffBlock(g, study, results, keyStats);
  else if (type === "heparin_range") heparinBlock(g, study, results, keyStats);
  else g.note("This study type has no calculation layout.");
  return { sheet: g, keyStats: keyStats.filter((k) => k.ref && (fin(k.exp) || typeof k.exp === "string")) };
}

// The study types whose model writes a regression row (for REGRESSION_ROW_TYPE checks).
export const MODEL_ROW_TYPES = REGRESSION_ROW_TYPE;
