// scripts/verify-calver-correlation-pdf-names.mts
//
// 2026-12-23 walk of the Calibration Verification + Correlation study (Lifepoint: two Abbott Alinity c analyzers, levels
// 120/130/140). Two printed-report defects:
//   1. the page header "Instruments: Abbott Alinity c" collapsed two same-model analyzers with serial numbers and no
//      nicknames into one model name (instrumentDisplayInline kept nicknames only);
//   2. a chart legend ran past the chart's right edge ("Abbott Alinity c (S/N MU-AC10002" cut off), because it was one row
//      whatever the names' length.
// Checks, on the report HTML the PDF is printed from (buildCalVerCorrelationHTML, buildCalVerHTML) and on the chart builders:
//   1. two same-model analyzers with serials print both serials; nicknames still print as before; a mix prints the
//      nickname or serial each has and counts the rest; none at all prints the count; one analyzer prints as before
//   2. a legend that fits stays one row with the plot where it was; one that doesn't wraps, every name starts inside the
//      chart, and the plot moves down one row per extra row (scatter, Bland-Altman, recovery)
// Usage: npx tsx scripts/verify-calver-correlation-pdf-names.mts
import { buildCalVerCorrelationHTML, buildCalVerHTML, scatterSeriesSVG, blandAltmanSeriesSVG, recoverySeriesSVG } from "../server/pdfReport";
import { calculateCalVerCorrelation, calculateCalVer, type DataPoint } from "../client/src/lib/calculations";

let fails = 0;
const check = (label: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : `  :: ${detail}`}`); if (!ok) fails++; };
type Disp = { model: string; nickname: string | null; serial_number: string | null };

const A = "Abbott Alinity c (S/N MU-AC10001)", B = "Abbott Alinity c (S/N MU-AC10002)";
const rows = [[120, 119, 121], [130, 131, 136], [140, 140, 141]];
function study(names: string[], display: Disp[] | null, type = "cal_ver_correlation"): any {
  const dp: DataPoint[] = rows.map((r, i) => ({ level: i + 1, expectedValue: r[0], instrumentValues: Object.fromEntries(names.map((n, k) => [n, r[1 + (k % 2)]])) } as any));
  const s: any = { testName: "Sodium", studyType: type, instrument: names.join(", "), instruments: JSON.stringify(names), analyst: "MU", date: "2026-12-23",
    cliaAllowableError: 4, teaIsPercentage: 0, tea_is_percentage: 0, teaUnit: "mmol/L", tea_unit: "mmol/L", cliaAbsoluteFloor: null, dataPoints: JSON.stringify(dp), status: "fail" };
  if (display) s._instrumentDisplay = Object.fromEntries(display.map((d, i) => [String(i), d]));
  return { s, dp };
}
const header = (h: string) => (h.match(/Instruments?: ([^<]*)<\/div>/) || [])[1] || "";
function combined(names: string[], display: Disp[] | null) {
  const { s, dp } = study(names, display);
  return header(buildCalVerCorrelationHTML(s, calculateCalVerCorrelation(dp, names, 4, false, null) as any));
}

// 1. The page header.
const twoSerials = combined([A, B], [{ model: "Abbott Alinity c", nickname: null, serial_number: "MU-AC10001" }, { model: "Abbott Alinity c", nickname: null, serial_number: "MU-AC10002" }]);
check("1. two Alinity c analyzers with serials: both serials in the header", twoSerials === "Abbott Alinity c (S/N MU-AC10001, S/N MU-AC10002)", twoSerials);
const nicks = combined(["Fred, Roche cobas 8000 (c702 module)", "Barney, Roche cobas 8000 (c702 module)", "Wilma, Roche cobas 8000 (c702 module)"],
  ["Fred", "Barney", "Wilma"].map((n) => ({ model: "Roche cobas 8000 (c702 module)", nickname: n, serial_number: "X" })));
check("1. nicknames print as before (BUG-056's Fred, Barney, Wilma)", nicks === "Roche cobas 8000 (c702 module) (Fred, Barney, Wilma)", nicks);
const mixed = combined(["Stat Alinity, Abbott Alinity c", B, "Abbott Alinity c #3"],
  [{ model: "Abbott Alinity c", nickname: "Stat Alinity", serial_number: "MU-AC10003" }, { model: "Abbott Alinity c", nickname: null, serial_number: "MU-AC10002" }, { model: "Abbott Alinity c", nickname: null, serial_number: null }]);
check("1. a mix: the nickname, else the serial, and the rest counted", mixed === "Abbott Alinity c (Stat Alinity, S/N MU-AC10002 and 1 more)", mixed);
const none = combined(["Abbott Alinity c", "Abbott Alinity c #2"], [{ model: "Abbott Alinity c", nickname: null, serial_number: null }, { model: "Abbott Alinity c", nickname: null, serial_number: null }]);
check("1. neither nickname nor serial: the count, never one model name for two", none === "Abbott Alinity c (2 analyzers)", none);
const twoModels = combined([A, "Roche cobas c 503"], [{ model: "Abbott Alinity c", nickname: null, serial_number: "MU-AC10001" }, { model: "Roche cobas c 503", nickname: null, serial_number: "RC1" }]);
check("1. two models, one of each: each model as before (no serial when it is the only one)", twoModels === "Abbott Alinity c; Roche cobas c 503", twoModels);
{
  const { s, dp } = study([A], [{ model: "Abbott Alinity c", nickname: "Stat Alinity", serial_number: "MU-AC10001" }], "cal_ver");
  const one = header(buildCalVerHTML(s, calculateCalVer(dp, [A], 4, false, null) as any));
  check("1. one analyzer: unchanged, the nickname beside the model", one === "Abbott Alinity c (Stat Alinity)", one);
}
{
  const { s, dp } = study([A, B], null);
  const typed = header(buildCalVerCorrelationHTML(s, calculateCalVerCorrelation(dp, [A, B], 4, false, null) as any));
  // M6 (2026-12-23): a list of analyzers joins with "; ", so a name holding a comma never reads as two.
  check("1. no analyzer links (typed names): the study's names as saved, \"; \" between", typed === `${A}; ${B}`, typed);
}

// 2. Legends.
const texts = (svg: string) => Array.from(svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)" font-size="7.5"[^>]*>([^<]*)<\/text>/g)).map((m) => ({ x: Number(m[1]), y: Number(m[2]), t: m[3] }));
const plotTop = (svg: string) => Number((svg.match(/<rect x="48" y="([\d.]+)"/) || [])[1]);
const long = [{ name: A, x: [120, 130, 140], y: [119, 131, 140] }, { name: B, x: [120, 130, 140], y: [121, 136, 141] }];
const short = [{ name: "Fred", x: [120, 130, 140], y: [119, 131, 140] }, { name: "Barney", x: [120, 130, 140], y: [121, 136, 141] }];
for (const [what, build] of [
  ["scatter", (s: any) => scatterSeriesSVG(s, "Assigned Value", "Accuracy: Measured vs. Assigned", 320, 140, "Measured")],
  ["Bland-Altman", (s: any) => blandAltmanSeriesSVG(s, 4, true, "mmol/L", 320, 140, 1)],
  ["recovery", (s: any) => recoverySeriesSVG(s, 4, true, "mmol/L", 320, 150)],
] as Array<[string, (s: any) => string]>) {
  const fit = build(short), lt = texts(fit);
  check(`2. ${what}: short names stay on one row, plot where it was`, lt.length === 2 && lt.every((t) => t.y === 29) && plotTop(fit) === 38, JSON.stringify({ lt, top: plotTop(fit) }));
  const wrap = build(long), wt = texts(wrap);
  const ends = wt.map((t) => t.x + t.t.length * 4.6);
  check(`2. ${what}: long names wrap, each starts and ends inside the chart, plot one row lower`,
    wt.length === 2 && wt[0].y === 29 && wt[1].y === 38 && wt.every((t) => t.x >= 48) && ends.every((e) => e <= 320) && plotTop(wrap) === 47,
    JSON.stringify({ wt, ends, top: plotTop(wrap) }));
}

console.log(fails === 0 ? "ALL PASS" : `${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
