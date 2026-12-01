// tests/integration/excelFormulaEval.ts
//
// B14d: a small Excel formula evaluator for the study workbook test (tests/integration/study-exports.test.ts). It reads
// a workbook loaded by ExcelJS and works out any formula cell from the cells it refers to, following Excel's own rules
// for the functions the workbook uses: aggregates skip text, logical values and empty cells in a range; the paired
// functions (SLOPE, INTERCEPT, RSQ, CORREL, STEYX) skip a pair when either value isn't a number; SUMPRODUCT works its
// arguments as arrays (with Excel's column-by-row expansion); comparisons of text ignore case; unary minus binds tighter
// than ^. It is written from Excel's documented behaviour, not from the product's code, so a formula that disagrees
// with VeritaCheck's value fails the test. The real-Excel receipt (scripts/verify-study-workbook-excel.py) recalculates
// the same files in Microsoft Excel.

type Scalar = number | string | boolean | null | { err: string };
interface Matrix { rows: number; cols: number; data: Scalar[][] }
type Val = Scalar | Matrix;

const isMat = (v: Val): v is Matrix => !!v && typeof v === "object" && "data" in (v as any);
const isErr = (v: Val): v is { err: string } => !!v && typeof v === "object" && "err" in (v as any);
const ERR = (e: string) => ({ err: e });

function colNum(s: string): number { let n = 0; for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }

// ─── Tokens ──────────────────────────────────────────────────────────────────
type Tok = { t: "num"; v: number } | { t: "str"; v: string } | { t: "ref"; sheet: string | null; a: string; b: string | null } | { t: "fn"; v: string } | { t: "op"; v: string } | { t: "(" } | { t: ")" } | { t: "," } | { t: "bool"; v: boolean };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const cellRe = /^\$?([A-Z]{1,3})\$?(\d+)/;
  while (i < src.length) {
    const ch = src[i];
    if (ch === " ") { i++; continue; }
    if (ch === '"') { let j = i + 1, s = ""; while (j < src.length) { if (src[j] === '"') { if (src[j + 1] === '"') { s += '"'; j += 2; continue; } break; } s += src[j++]; } out.push({ t: "str", v: s }); i = j + 1; continue; }
    if (/[0-9.]/.test(ch)) { const m = /^(\d+\.?\d*|\.\d+)(E[+-]?\d+)?/i.exec(src.slice(i))!; out.push({ t: "num", v: Number(m[0]) }); i += m[0].length; continue; }
    if (ch === "(") { out.push({ t: "(" }); i++; continue; }
    if (ch === ")") { out.push({ t: ")" }); i++; continue; }
    if (ch === ",") { out.push({ t: "," }); i++; continue; }
    const two = src.slice(i, i + 2);
    if (two === "<=" || two === ">=" || two === "<>") { out.push({ t: "op", v: two }); i += 2; continue; }
    if ("+-*/^=<>&".includes(ch)) { out.push({ t: "op", v: ch }); i++; continue; }
    // A reference, optionally on another sheet ('Name'!A1 or Name!A1), optionally a range.
    let sheet: string | null = null, rest = src.slice(i);
    const q = /^'([^']+)'!/.exec(rest) || /^([A-Za-z_][A-Za-z0-9_]*)!/.exec(rest);
    if (q) { sheet = q[1]; rest = rest.slice(q[0].length); }
    const c1 = cellRe.exec(rest);
    if (c1) {
      const a = c1[1] + c1[2];
      let used = (q ? q[0].length : 0) + c1[0].length;
      let b: string | null = null;
      const after = rest.slice(c1[0].length);
      if (after[0] === ":") { const c2 = cellRe.exec(after.slice(1)); if (c2) { b = c2[1] + c2[2]; used += 1 + c2[0].length; } }
      // A name like LOG10( matches the cell pattern; a following "(" makes it a function.
      if (b || src[i + used] !== "(") { out.push({ t: "ref", sheet, a, b }); i += used; continue; }
    }
    const fm = /^([A-Z][A-Z0-9.]*)\s*\(/i.exec(src.slice(i));
    if (fm) { out.push({ t: "fn", v: fm[1].toUpperCase() }); i += fm[1].length; continue; }
    const bm = /^(TRUE|FALSE)\b/i.exec(src.slice(i));
    if (bm) { out.push({ t: "bool", v: bm[1].toUpperCase() === "TRUE" }); i += bm[1].length; continue; }
    throw new Error(`Cannot read formula at "${src.slice(i, i + 20)}" in ${src}`);
  }
  return out;
}

// ─── Parser to an AST ────────────────────────────────────────────────────────
type Node = { k: "num"; v: number } | { k: "str"; v: string } | { k: "bool"; v: boolean } | { k: "ref"; sheet: string | null; a: string; b: string | null } | { k: "call"; fn: string; args: Node[] } | { k: "bin"; op: string; l: Node; r: Node } | { k: "neg"; e: Node };

function parse(src: string): Node {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const eat = () => toks[p++];
  const prec: Record<string, number> = { "=": 1, "<>": 1, "<": 1, ">": 1, "<=": 1, ">=": 1, "&": 2, "+": 3, "-": 3, "*": 4, "/": 4, "^": 5 };
  function primary(): Node {
    const t = eat();
    if (!t) throw new Error(`Unexpected end in ${src}`);
    if (t.t === "num") return { k: "num", v: t.v };
    if (t.t === "str") return { k: "str", v: t.v };
    if (t.t === "bool") return { k: "bool", v: t.v };
    if (t.t === "ref") return { k: "ref", sheet: t.sheet, a: t.a, b: t.b };
    if (t.t === "op" && t.v === "-") return { k: "neg", e: primary() };   // Excel: negation before ^
    if (t.t === "op" && t.v === "+") return primary();
    if (t.t === "(") { const e = expr(0); if (eat()?.t !== ")") throw new Error(`Missing ) in ${src}`); return e; }
    if (t.t === "fn") {
      if (eat()?.t !== "(") throw new Error(`Missing ( after ${t.v}`);
      const args: Node[] = [];
      if (peek()?.t !== ")") { for (;;) { args.push(expr(0)); if (peek()?.t === ",") { eat(); continue; } break; } }
      if (eat()?.t !== ")") throw new Error(`Missing ) after ${t.v} args in ${src}`);
      return { k: "call", fn: t.v, args };
    }
    throw new Error(`Unexpected token ${JSON.stringify(t)} in ${src}`);
  }
  function expr(min: number): Node {
    let l = primary();
    for (;;) {
      const t = peek();
      if (!t || t.t !== "op" || prec[t.v] === undefined || prec[t.v] < min) break;
      eat();
      const q = prec[t.v];
      const r = expr(t.v === "^" ? q + 1 : q + 1);
      l = { k: "bin", op: t.v, l, r };
    }
    return l;
  }
  const out = expr(0);
  if (p !== toks.length) throw new Error(`Trailing input in ${src}`);
  return out;
}

// ─── Numerics Excel's functions need ─────────────────────────────────────────
function logGamma(z: number): number {
  const g = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  z -= 1; let a = g[0]; const t = z + 7.5;
  for (let i = 1; i < 9; i++) a += g[i] / (z + i);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}
function betacf(a: number, b: number, x: number): number {
  const tiny = 1e-300; let c = 1, d = 1 - ((a + b) * x) / (a + 1); if (Math.abs(d) < tiny) d = tiny; d = 1 / d; let h = d;
  for (let m = 1; m <= 1000; m++) {
    const m2 = 2 * m; let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny; c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny; d = 1 / d; h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny; c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny; d = 1 / d;
    const del = d * c; h *= del; if (Math.abs(del - 1) < 1e-16) break;
  }
  return h;
}
function ibeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (front * betacf(a, b, x)) / a : 1 - (front * betacf(b, a, 1 - x)) / b;
}
function betainv(p: number, a: number, b: number): number {
  let lo = 0, hi = 1;
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (ibeta(mid, a, b) < p) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}
// The regularized lower incomplete gamma P(a, x), series and continued fraction (accurate to ~1e-15).
function gammaP(a: number, x: number): number {
  if (x <= 0) return 0;
  if (x < a + 1) { let sum = 1 / a, del = sum; for (let n = 1; n < 1000; n++) { del *= x / (a + n); sum += del; if (Math.abs(del) < Math.abs(sum) * 1e-17) break; } return sum * Math.exp(-x + a * Math.log(x) - logGamma(a)); }
  let b = x + 1 - a, c = 1 / 1e-300, d = 1 / b, h = d;
  for (let i = 1; i < 1000; i++) { const an = -i * (i - a); b += 2; d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300; c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300; d = 1 / d; const del = d * c; h *= del; if (Math.abs(del - 1) < 1e-17) break; }
  return 1 - Math.exp(-x + a * Math.log(x) - logGamma(a)) * h;
}
const normCdf = (z: number) => (z >= 0 ? 0.5 + 0.5 * gammaP(0.5, (z * z) / 2) : 0.5 - 0.5 * gammaP(0.5, (z * z) / 2));
function normsinv(p: number): number {
  // A starting point by bisection, then Newton steps on the exact normal distribution function.
  let lo = -40, hi = 40;
  for (let i = 0; i < 80; i++) { const mid = (lo + hi) / 2; if (normCdf(mid) < p) lo = mid; else hi = mid; }
  let z = (lo + hi) / 2;
  for (let i = 0; i < 3; i++) { const f = normCdf(z) - p; z -= f / (Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI)); }
  return z;
}

// ─── Evaluation ──────────────────────────────────────────────────────────────
export interface CellSource { sheet(name: string): { cell(addr: string): any } | undefined }

export class Evaluator {
  private memo = new Map<string, Val>();
  constructor(private wb: any) {}

  private rawCell(sheet: string, addr: string): any {
    const ws = this.wb.getWorksheet(sheet);
    if (!ws) throw new Error(`No sheet ${sheet}`);
    return ws.getCell(addr).value;
  }
  /** The value of one cell, working out its formula when it has one. */
  cellValue(sheet: string, addr: string): Scalar {
    const key = `${sheet}!${addr}`;
    if (this.memo.has(key)) return this.memo.get(key) as Scalar;
    const raw = this.rawCell(sheet, addr);
    let v: Val;
    if (raw && typeof raw === "object" && "formula" in raw) v = this.evaluate(String(raw.formula), sheet);
    else if (raw && typeof raw === "object" && "richText" in raw) v = (raw.richText as any[]).map((t) => t.text).join("");
    else if (raw === undefined || raw === null || raw === "") v = null;
    else v = raw as Scalar;
    if (isMat(v)) v = v.data[0][0];
    this.memo.set(key, v);
    return v as Scalar;
  }
  evaluate(formula: string, sheet: string): Val {
    return this.ev(parse(formula.replace(/^=/, "")), sheet);
  }
  private range(sheet: string, a: string, b: string): Matrix {
    const [, c1, r1] = /^([A-Z]+)(\d+)$/.exec(a)!; const [, c2, r2] = /^([A-Z]+)(\d+)$/.exec(b)!;
    const rows: Scalar[][] = [];
    for (let r = Math.min(+r1, +r2); r <= Math.max(+r1, +r2); r++) {
      const row: Scalar[] = [];
      for (let c = Math.min(colNum(c1), colNum(c2)); c <= Math.max(colNum(c1), colNum(c2)); c++) {
        let s = ""; let n = c; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
        row.push(this.cellValue(sheet, `${s}${r}`));
      }
      rows.push(row);
    }
    return { rows: rows.length, cols: rows[0]?.length ?? 0, data: rows };
  }
  private ev(n: Node, sheet: string): Val {
    switch (n.k) {
      case "num": return n.v;
      case "str": return n.v;
      case "bool": return n.v;
      case "ref": { const s = n.sheet || sheet; return n.b ? this.range(s, n.a, n.b) : this.cellValue(s, n.a); }
      case "neg": return mapUnary(this.ev(n.e, sheet), (x) => -x);
      case "bin": return binary(n.op, this.ev(n.l, sheet), this.ev(n.r, sheet));
      case "call": return this.call(n.fn, n.args, sheet);
    }
  }
  private call(fn: string, args: Node[], sheet: string): Val {
    const A = () => args.map((a) => this.ev(a, sheet));
    switch (fn) {
      case "IF": { const c = this.ev(args[0], sheet); if (isErr(c)) return c; return truthy(c) ? this.ev(args[1], sheet) : args[2] ? this.ev(args[2], sheet) : false; }
      case "IFERROR": { const v = this.ev(args[0], sheet); return isErr(v) || (typeof v === "number" && !Number.isFinite(v)) ? this.ev(args[1], sheet) : v; }
      case "AND": return A().flatMap(flat).filter((x) => x !== null && typeof x !== "string").every(truthy);
      case "OR": return A().flatMap(flat).filter((x) => x !== null && typeof x !== "string").some(truthy);
      case "NOT": return !truthy(this.ev(args[0], sheet));
      case "ISNUMBER": { const v = this.ev(args[0], sheet); return typeof v === "number" && Number.isFinite(v); }
      case "SUM": return sum(nums(A()));
      case "COUNT": return nums(A()).length;
      case "COUNTA": return A().flatMap(flat).filter((x) => x !== null && x !== "").length;
      case "AVERAGE": { const v = nums(A()); return v.length ? sum(v) / v.length : ERR("#DIV/0!"); }
      case "MIN": { const v = nums(A()); return v.length ? Math.min(...v) : 0; }
      case "MAX": { const v = nums(A()); return v.length ? Math.max(...v) : 0; }
      case "STDEV": { const v = nums(A()); return v.length < 2 ? ERR("#DIV/0!") : Math.sqrt(devsq(v) / (v.length - 1)); }
      case "VAR": { const v = nums(A()); return v.length < 2 ? ERR("#DIV/0!") : devsq(v) / (v.length - 1); }
      case "DEVSQ": return devsq(nums(A()));
      case "SUMSQ": return sum(nums(A()).map((x) => x * x));
      case "GEOMEAN": { const v = nums(A()); return Math.exp(sum(v.map(Math.log)) / v.length); }
      case "MEDIAN": { const v = nums(A()).sort((a, b) => a - b); const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; }
      case "PERCENTILE": { const v = nums([A()[0]]).sort((a, b) => a - b); const p = num(this.ev(args[1], sheet)); const idx = p * (v.length - 1); const lo = Math.floor(idx), hi = Math.ceil(idx); return v[lo] + (idx - lo) * (v[hi] - v[lo]); }
      case "SQRT": return mapUnary(this.ev(args[0], sheet), (x) => (x < 0 ? NaN : Math.sqrt(x)));
      case "ABS": return mapUnary(this.ev(args[0], sheet), Math.abs);
      case "LN": return mapUnary(this.ev(args[0], sheet), Math.log);
      case "EXP": return mapUnary(this.ev(args[0], sheet), Math.exp);
      case "INT": return mapUnary(this.ev(args[0], sheet), Math.floor);
      case "SIGN": return mapUnary(this.ev(args[0], sheet), Math.sign);
      case "POWER": return binary("^", this.ev(args[0], sheet), this.ev(args[1], sheet));
      case "ROUND": { const x = num(this.ev(args[0], sheet)), d = num(this.ev(args[1], sheet)); const f = 10 ** d; return Math.sign(x) * Math.round(Math.abs(x) * f + 1e-9) / f; }
      case "NORMSINV": return normsinv(num(this.ev(args[0], sheet)));
      case "BETAINV": return betainv(num(this.ev(args[0], sheet)), num(this.ev(args[1], sheet)), num(this.ev(args[2], sheet)));
      case "SLOPE": case "INTERCEPT": case "RSQ": case "CORREL": case "STEYX": {
        const [ya, xa] = fn === "CORREL" ? [this.ev(args[1], sheet), this.ev(args[0], sheet)] : [this.ev(args[0], sheet), this.ev(args[1], sheet)];
        const ys = flat(ya), xs = flat(xa);
        if (ys.length !== xs.length) return ERR("#N/A");
        const P = ys.map((y, i) => [xs[i], y]).filter(([x, y]) => typeof x === "number" && typeof y === "number") as [number, number][];
        const n = P.length, mx = sum(P.map((q) => q[0])) / n, my = sum(P.map((q) => q[1])) / n;
        const sxx = sum(P.map(([x]) => (x - mx) ** 2)), syy = sum(P.map(([, y]) => (y - my) ** 2)), sxy = sum(P.map(([x, y]) => (x - mx) * (y - my)));
        if (fn === "SLOPE") return sxy / sxx;
        if (fn === "INTERCEPT") return my - (sxy / sxx) * mx;
        if (fn === "RSQ") return (sxy * sxy) / (sxx * syy);
        if (fn === "CORREL") return sxy / Math.sqrt(sxx * syy);
        return Math.sqrt((syy - (sxy * sxy) / sxx) / (n - 2));
      }
      case "SUMPRODUCT": {
        const arrs = A().map(toMat);
        let acc = arrs[0];
        for (const m of arrs.slice(1)) acc = toMat(binary("*", acc, m));
        return sum(flat(acc).map((x) => (typeof x === "number" ? x : typeof x === "boolean" ? 0 : 0)));
      }
      case "COUNTIF": { const [r, c] = A(); const test = criterion(c); return flat(r).filter(test).length; }
      case "AVERAGEIF": { const [r, c, avg] = A(); const test = criterion(c); const rs = flat(r), vs = flat(avg ?? r); const v = rs.map((x, i) => (test(x) ? vs[i] : null)).filter((x) => typeof x === "number") as number[]; return v.length ? sum(v) / v.length : ERR("#DIV/0!"); }
      case "MATCH": { const [v, r] = A(); const list = flat(r); const i = list.findIndex((x) => eq(x, isMat(v) ? v.data[0][0] : v)); return i < 0 ? ERR("#N/A") : i + 1; }
      case "INDEX": { const [r, i, j] = A(); const m = toMat(r); const ri = num(i as Val), ci = j === undefined ? 1 : num(j); if (m.cols === 1) return m.data[ri - 1]?.[0] ?? ERR("#REF!"); if (m.rows === 1) return m.data[0][ri - 1] ?? ERR("#REF!"); return m.data[ri - 1]?.[ci - 1] ?? ERR("#REF!"); }
      default: throw new Error(`The test's evaluator has no ${fn}`);
    }
  }
}

function flat(v: Val): Scalar[] { return isMat(v) ? v.data.flat() : [v as Scalar]; }
function toMat(v: Val): Matrix { return isMat(v) ? v : { rows: 1, cols: 1, data: [[v as Scalar]] }; }
function num(v: Val): number { const s = isMat(v) ? v.data[0][0] : v; if (typeof s === "number") return s; if (typeof s === "boolean") return s ? 1 : 0; if (s === null) return 0; return NaN; }
/** Numbers for an aggregate: from a range only numbers count; a number typed as an argument counts. */
function nums(args: Val[]): number[] {
  const out: number[] = [];
  for (const a of args) {
    if (isMat(a)) { for (const x of a.data.flat()) if (typeof x === "number" && Number.isFinite(x)) out.push(x); }
    else if (typeof a === "number") out.push(a);
    else if (typeof a === "boolean") out.push(a ? 1 : 0);
  }
  return out;
}
const sum = (v: number[]) => v.reduce((s, x) => s + x, 0);
function devsq(v: number[]) { const m = sum(v) / v.length; return sum(v.map((x) => (x - m) ** 2)); }
function truthy(v: Val): boolean { const s = isMat(v) ? v.data[0][0] : v; return typeof s === "number" ? s !== 0 : typeof s === "boolean" ? s : typeof s === "string" ? s.toUpperCase() === "TRUE" : false; }
function eq(a: Scalar, b: Scalar): boolean {
  if (a === null) a = typeof b === "string" ? "" : 0;
  if (b === null) b = typeof a === "string" ? "" : 0;
  if (typeof a === "string" && typeof b === "string") return a.toLowerCase() === b.toLowerCase();
  return a === b;
}
function cmp(op: string, a: Scalar, b: Scalar): boolean | { err: string } {
  if (isErr(a as Val)) return a as any; if (isErr(b as Val)) return b as any;
  if (op === "=") return eq(a, b);
  if (op === "<>") return !eq(a, b);
  const x = a === null ? 0 : a, y = b === null ? 0 : b;
  if (typeof x === "string" || typeof y === "string") { const s = String(x).toLowerCase(), t = String(y).toLowerCase(); return op === "<" ? s < t : op === ">" ? s > t : op === "<=" ? s <= t : s >= t; }
  const p = Number(x), q = Number(y);
  return op === "<" ? p < q : op === ">" ? p > q : op === "<=" ? p <= q : p >= q;
}
function arith(op: string, a: Scalar, b: Scalar): Scalar {
  if (isErr(a as Val)) return a; if (isErr(b as Val)) return b;
  if (op === "&") return `${a ?? ""}${b ?? ""}`;
  if (["=", "<>", "<", ">", "<=", ">="].includes(op)) return cmp(op, a, b) as Scalar;
  const x = num(a as Val), y = num(b as Val);
  if (Number.isNaN(x) || Number.isNaN(y)) return ERR("#VALUE!");
  switch (op) { case "+": return x + y; case "-": return x - y; case "*": return x * y; case "/": return y === 0 ? ERR("#DIV/0!") : x / y; case "^": return Math.pow(x, y); }
  throw new Error(op);
}
function binary(op: string, l: Val, r: Val): Val {
  if (!isMat(l) && !isMat(r)) return arith(op, l as Scalar, r as Scalar);
  const L = toMat(l), R = toMat(r);
  const rows = Math.max(L.rows, R.rows), cols = Math.max(L.cols, R.cols);
  const at = (m: Matrix, i: number, j: number) => m.data[m.rows === 1 ? 0 : i]?.[m.cols === 1 ? 0 : j] ?? ERR("#N/A");
  const data: Scalar[][] = [];
  for (let i = 0; i < rows; i++) { const row: Scalar[] = []; for (let j = 0; j < cols; j++) row.push(arith(op, at(L, i, j), at(R, i, j))); data.push(row); }
  return { rows, cols, data };
}
function mapUnary(v: Val, f: (x: number) => number): Val {
  if (isMat(v)) return { rows: v.rows, cols: v.cols, data: v.data.map((row) => row.map((x) => (typeof x === "number" ? f(x) : x === null ? f(0) : x))) };
  if (isErr(v)) return v;
  const x = num(v); return Number.isNaN(x) ? ERR("#VALUE!") : f(x);
}
/** COUNTIF's criterion: "<=1", ">1.5", "Pass" (any case) or a number. */
function criterion(c: Val): (x: Scalar) => boolean {
  const s = isMat(c) ? c.data[0][0] : c;
  if (typeof s === "number") return (x) => x === s;
  const m = /^(<=|>=|<>|<|>|=)?(.*)$/.exec(String(s ?? ""))!;
  const op = m[1] || "=", rhs = m[2];
  const n = rhs.trim() !== "" && !Number.isNaN(Number(rhs)) ? Number(rhs) : null;
  return (x) => {
    if (n !== null) { if (typeof x !== "number") return op === "<>"; return cmp(op, x, n) === true; }
    if (typeof x !== "string") return op === "<>" ? true : (rhs === "" && x === null);
    return cmp(op, x, rhs) === true;
  };
}

/** Every formula cell of a workbook: sheet, address, formula and saved result. */
export function formulaCells(wb: any): Array<{ sheet: string; addr: string; formula: string; result: unknown }> {
  const out: Array<{ sheet: string; addr: string; formula: string; result: unknown }> = [];
  wb.eachSheet((ws: any) => ws.eachRow({ includeEmpty: false }, (row: any) => row.eachCell({ includeEmpty: false }, (cell: any) => {
    const v = cell.value;
    if (v && typeof v === "object" && "formula" in v) out.push({ sheet: ws.name, addr: cell.address, formula: String(v.formula), result: v.result });
  })));
  return out;
}
