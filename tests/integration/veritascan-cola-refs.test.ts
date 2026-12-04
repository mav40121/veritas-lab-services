// tests/integration/veritascan-cola-refs.test.ts
//
// STANDING integration test for the checked COLA criteria and AABB standards on VeritaScan's built-in items (owner picks
// 2026-12-03, Q9 = 1 and Q10 = 1, after BUG-191). The owner-reviewed workbooks checked each item's COLA and AABB reference;
// scripts/apply-veritascan-cola-refs.py and scripts/apply-veritascan-aabb-refs.py wrote the results into
// client/src/lib/veritaScanData.ts (`cola`, `aabb`), and shared/accreditorRefs.ts SCAN_ITEM_REFS lets VeritaScan's item
// references show them while every other COLA and AABB number we supplied (the CFR crosswalk, the VeritaDC master list, the
// VeritaCheck reference box) still reads "Being verified".
//   1. The data: named items carry their checked values (COLA: items 3, 10, 73; AABB: High rows 2 and 9), hidden ones carry
//      none (AABB: Low, no standard, changed after the proposed edition, marked for checking), every value is codes only.
//   2. The switch: COLA and AABB show for VeritaScan items only; without the set (the old gap) they read Being verified.
//   3. VeritaScan Excel: the COLA and AABB columns are the checked data for all 173 items, though the request sends stale
//      numbers; a hidden item's cell is blank; no "Being verified" note; a custom question keeps its own COLA and AABB text.
//   4. VeritaScan PDF (full report): the named items print their values on their own rows, hidden rows print none, no
//      "Being verified", the custom question prints its own text.
//   5. The CFR crosswalk and the VeritaDC master list still hide COLA and AABB.
//   6. Who: another customer and another lab's address are refused; a Staff login, a view-only reviewer and Veritas
//      support are refused or get only what the lab's own users get.
//   7. The scripts: their rules on made-up rows, and a rewrite run twice changes nothing the second time; with the workbooks
//      (COLA_WORKBOOK, AABB_WORKBOOK) they reproduce the committed data exactly, and a second run changes nothing.
//   8. Source: every VeritaScan item surface names SCAN_ITEM_REFS, and no CFR crosswalk, VeritaDC or VeritaCheck line does.
//
// Boots the REAL routes against a throwaway SQLite DB (made-up rows only). Run: npm run test:veritascan-cola-refs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { inspectionWorld } from "./inspectionFixture";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..");
const SCRIPT = path.join(ROOT, "scripts", "apply-veritascan-cola-refs.py");
const AABB_SCRIPT = path.join(ROOT, "scripts", "apply-veritascan-aabb-refs.py");
const DATA_FILE = path.join(ROOT, "client", "src", "lib", "veritaScanData.ts");

// ── 8's scanner, defined first so section 8 can also prove it bites ───────────────────────────────────────────────────────
const HELPER_CALL = /\b(displayRef|displayRefList|refSourceVerified|unverifiedRefNote)\(/;
const SET = /\bSCAN_ITEM_REFS\b/;
// Files that show only VeritaScan item references: every helper call names the set.
const SCAN_ONLY_FILES = ["client/src/pages/VeritaScanScanPage.tsx", "client/src/pages/VeritaScanDocumentLibraryPage.tsx", "client/src/pages/VeritaScanInspectionProofPage.tsx", "client/src/pages/DemoLabPage.tsx", "server/exportAll.ts"];
// Files that show both: a helper call on a VeritaScan line names the set; one on a crosswalk, VeritaDC or VeritaCheck line doesn't.
const MIXED_FILES = ["server/routes.ts", "server/pdfReport.ts"];
const SCAN_LINE = /\bauthoritative\b|\bxlsxSelected\b|\bselectedAccreditors\b/;
const NOT_SCAN_LINE = /_ids\b|_citations\b|\baoCols\b|\brefs\.(cola|aabb)\b|\bcw(Cola|Aabb)\b|\bcrosswalk\b|\bmasterRow\b|\bcw\.|REGULATORY_REFS|\['COLA', 'AABB'\]/;
function scanSurface(file: string, text: string): string[] {
  const out: string[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const t = line.trim();
    if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*") || t.startsWith("import ")) return;
    const where = `${file}:${i + 1}: ${t.slice(0, 120)}`;
    if (SET.test(line) && NOT_SCAN_LINE.test(line)) { out.push(`names the set on a non-VeritaScan line  ${where}`); return; }
    if (!HELPER_CALL.test(line)) return;
    const mustName = SCAN_ONLY_FILES.includes(file) || (MIXED_FILES.includes(file) && SCAN_LINE.test(line));
    if (mustName && !SET.test(line)) out.push(`VeritaScan line without the set  ${where}`);
  });
  return out;
}

async function main() {
  const w = await inspectionWorld("colarefs");
  const { A, X, call, check, sqlite, seed } = w;
  const { OTHER, EDITOR, VIEWER, STAFF, SUPPORT } = w;
  const { SCAN_ITEMS } = await import("../../client/src/lib/veritaScanData");
  const { VERITAPOLICY_MASTER_LIST } = await import("../../server/veritapolicyMasterList");
  const refs = await import("../../shared/accreditorRefs");
  const { default: ExcelJS } = await import("exceljs");
  const BV = "Being verified";
  const item = (id: number) => (SCAN_ITEMS as any[]).find((i) => i.id === id);
  const byId = (id: string) => (SCAN_ITEMS as any[]).find((i) => String(i.id) === id);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "colarefs-"));
  const keep = process.env.PDF_OUT || "";
  if (keep) fs.mkdirSync(keep, { recursive: true });
  const pdfText = (buf: Buffer, name: string): string[] => {
    const file = path.join(work, name);
    fs.writeFileSync(file, buf);
    if (keep) fs.copyFileSync(file, path.join(keep, name));
    return JSON.parse(execFileSync("python", ["-E", "-c", "import sys, json, fitz\nsys.stdout.reconfigure(encoding='utf-8')\nprint(json.dumps([p.get_text() for p in fitz.open(sys.argv[1])]))", file]).toString("utf-8"));
  };
  const cellText = (v: any): string => v == null ? "" : typeof v === "object" ? (v.richText ? v.richText.map((t: any) => t.text).join("") : v.text ?? v.result ?? String(v)) : String(v);
  const sheetRows = (ws: any): string[][] => { const rows: string[][] = []; ws.eachRow({ includeEmpty: false }, (row: any) => { const vals = (row.values as any[]).slice(1).map(cellText); rows.push(vals); }); return rows; };
  const CODES = /^[A-Z]{1,5} \d+(\.\d+)?(-\d+(\.\d+)?)?(, [A-Z]{1,5} \d+(\.\d+)?(-\d+(\.\d+)?)?)*$/;
  const NUMBERS = /^\d+(\.\d+)*(-\d+(\.\d+)*)?(, \d+(\.\d+)*(-\d+(\.\d+)*)?)*$/;
  // The named rows (workbook "Items"): AABB High rows 2 and 9 shown; 122 (High, changed after the proposed edition),
  // 91 (High, marked for checking), 3 (Low) and 8 (no standard) hidden; 39 changed before the proposed edition, so kept.
  const AABB_SHOWN: Record<number, string> = { 2: "5.1.2, 5.14.6", 9: "5.1.2.2-5.1.2.3", 39: "5.1.10" };
  const AABB_HIDDEN = [122, 91, 3, 8];

  // ── 1. The data ───────────────────────────────────────────────────────────────────────────────────────────────────────
  const cola = (SCAN_ITEMS as any[]).map((i) => String(i.cola));
  const given = cola.filter(Boolean), empty = cola.filter((c) => !c), ranged = given.filter((c) => /\d-\d/.test(c));
  check("1a. COLA: item 3 leads with QC 16, item 10 with QC 28, item 73 with LDR 1.1", item(3).cola.startsWith("QC 16") && item(10).cola.startsWith("QC 28") && item(73).cola.startsWith("LDR 1.1"), `${item(3).cola} | ${item(10).cola} | ${item(73).cola}`);
  check("1b. COLA: items with no criterion (33) or a Low-confidence one (35) carry no code", item(33).cola === "" && item(35).cola === "");
  check("1c. COLA: every value is criterion codes only, joined with \", \" (no text, no N/A)", given.every((c) => CODES.test(c)), given.filter((c) => !CODES.test(c)).slice(0, 5).join(" | "));
  check("1d. COLA: a run is written as a range: item 60 reads PER 5.8, PER 5.1-5.6", item(60).cola === "PER 5.8, PER 5.1-5.6", item(60).cola);
  check("1e. COLA counts: 154 items given codes (43 with a range), 19 left empty", given.length === 154 && ranged.length === 43 && empty.length === 19, `${given.length} ${ranged.length} ${empty.length}`);
  const aabb = (SCAN_ITEMS as any[]).map((i) => String(i.aabb));
  const aGiven = aabb.filter(Boolean), aRanged = aGiven.filter((c) => /\d-\d/.test(c));
  check("1f. AABB: High rows 2 and 9 carry their checked standards (5.1.2, 5.14.6; 5.1.2.2-5.1.2.3); row 39, changed before the proposed edition, keeps 5.1.10", Object.entries(AABB_SHOWN).every(([id, v]) => item(Number(id)).aabb === v), Object.keys(AABB_SHOWN).map((id) => item(Number(id)).aabb).join(" | "));
  check("1g. AABB: rows 122 (changed after the proposed edition), 91 (marked for checking), 3 (Low) and 8 (no standard) carry none", AABB_HIDDEN.every((id) => item(id).aabb === ""), AABB_HIDDEN.map((id) => JSON.stringify(item(id).aabb)).join(" "));
  check("1h. AABB: every value is standard numbers only, joined with \", \" (no text, no \"AABB\", no N/A)", aGiven.every((c) => NUMBERS.test(c)), aGiven.filter((c) => !NUMBERS.test(c)).slice(0, 5).join(" | "));
  check("1i. AABB counts: 112 items given numbers (12 with a range), 61 left empty", aGiven.length === 112 && aRanged.length === 12 && aabb.length - aGiven.length === 61, `${aGiven.length} ${aRanged.length} ${aabb.length - aGiven.length}`);
  check("1j. AABB: a chapter heading (x.0) is dropped beside a standard in its chapter: item 160 reads 1.1, 1.2.1, item 107 10.2; no value holds one", item(160).aabb === "1.1, 1.2.1" && item(107).aabb === "10.2" && !aGiven.some((v) => /(^|, )\d+\.0(,|-|$)/.test(v)), `${item(160).aabb} | ${item(107).aabb}`);

  // ── 2. The switch ─────────────────────────────────────────────────────────────────────────────────────────────────────
  check("2a. COLA and AABB are still unchecked sources; the VeritaScan item set checks both", JSON.stringify(refs.UNVERIFIED_REF_SOURCES) === JSON.stringify(["COLA", "AABB"]) && refs.refSourceVerified("COLA", refs.SCAN_ITEM_REFS) && refs.refSourceVerified("AABB", refs.SCAN_ITEM_REFS) && !refs.refSourceVerified("COLA") && !refs.refSourceVerified("AABB"));
  check("2b. the gap: without the set (every other caller, and every VeritaScan caller before) both read Being verified", refs.displayRef("COLA", item(3).cola) === BV && refs.displayRef("AABB", item(2).aabb) === BV && refs.displayRef("COLA", item(3).cola, refs.SCAN_ITEM_REFS) === item(3).cola && refs.displayRef("AABB", item(2).aabb, refs.SCAN_ITEM_REFS) === item(2).aabb);
  check("2c. with the set: an empty value stays empty, TJC passes through", refs.displayRef("COLA", "", refs.SCAN_ITEM_REFS) === "" && refs.displayRef("AABB", "", refs.SCAN_ITEM_REFS) === "" && refs.displayRef("TJC", "QSA.02.01.01 EP1", refs.SCAN_ITEM_REFS) === "QSA.02.01.01 EP1");
  check("2d. a VeritaScan document has no being-verified note; elsewhere it names COLA and AABB", refs.unverifiedRefNote(["COLA", "AABB"], refs.SCAN_ITEM_REFS) === "" && /^COLA and AABB/.test(refs.unverifiedRefNote(["COLA", "AABB"])));
  check("2e. the list form (CFR crosswalk, VeritaCheck box) still hides both", JSON.stringify(refs.displayRefList("COLA", ["LAB.022"])) === JSON.stringify([BV]) && JSON.stringify(refs.displayRefList("AABB", ["5.7.1"])) === JSON.stringify([BV]));

  // Lab A: a COLA and AABB laboratory; its own custom question carries its own COLA and AABB text.
  sqlite.prepare("UPDATE labs SET accreditation_tjc = 0, accreditation_cap = 0, accreditation_cola = 1, accreditation_aabb = 1 WHERE id IN (?, ?)").run(A, X);
  const LAB_COLA = "COLA LAB-TYPED 42 (made up)", LAB_AABB = "AABB 99.1 (made up)";
  seed("veritascan_custom_items", { lab_id: A, question: "Made-up custom: courier log reviewed", status: "active", domain: "Quality Systems & QC", cola: LAB_COLA, aabb: LAB_AABB });
  const scan = await w.newScan(EDITOR, A, "Made-up Readiness 2027");
  // What older browser bundles send: unchecked numbers (before BUG-191) or "Being verified" (after it).
  const stale = (SCAN_ITEMS as any[]).map((i) => ({ id: i.id, domain: i.domain, question: i.question, tjc: i.tjc, cap: i.cap, cfr: i.cfr, aabb: `OLD 5.${i.id}`, cola: `OLD ${i.id}` }));
  const staleBv = stale.map((r) => ({ ...r, aabb: BV, cola: BV }));

  // ── 3. VeritaScan Excel ───────────────────────────────────────────────────────────────────────────────────────────────
  const xl = await call(EDITOR, "POST", `/api/labs/${A}/veritascan/excel/${scan}`, { referenceItems: stale });
  const wb = new ExcelJS.Workbook(); if (xl.s === 200) await wb.xlsx.load(xl.buf as any);
  const main = xl.s === 200 ? sheetRows(wb.getWorksheet("VeritaScan")!) : [[]];
  const head = main[0], body = main.slice(1);
  const col = (h: string) => head.indexOf(h);
  const rowOf = (id: number) => body.find((r) => r[0] === String(id)) || [];
  const C = "COLA Criterion", AB = "AABB Standard";
  check("3a. the export answers with a COLA and an AABB column for all 173 items", xl.s === 200 && col(C) >= 0 && col(AB) >= 0 && body.length === SCAN_ITEMS.length, `${xl.s} ${head.join("|")}`);
  check("3b. COLA: items 3, 10 and 73 show their checked codes", rowOf(3)[col(C)] === item(3).cola && rowOf(10)[col(C)] === item(10).cola && rowOf(73)[col(C)] === item(73).cola, `${rowOf(3)[col(C)]} | ${rowOf(10)[col(C)]} | ${rowOf(73)[col(C)]}`);
  check("3c. AABB: High rows 2 and 9 show their checked standards", rowOf(2)[col(AB)] === AABB_SHOWN[2] && rowOf(9)[col(AB)] === AABB_SHOWN[9], `${rowOf(2)[col(AB)]} | ${rowOf(9)[col(AB)]}`);
  check("3d. every COLA and AABB cell is the checked data, though the request sent stale numbers; none reads OLD or Being verified", body.every((r) => r[col(C)] === (byId(r[0])?.cola ?? "") && r[col(AB)] === (byId(r[0])?.aabb ?? "")) && !body.some((r) => /^OLD |Being verified/.test(`${r[col(C)]}|${r[col(AB)]}`)));
  check("3e. the hidden rows' cells are blank: COLA on item 33, AABB on items 122, 91, 3 and 8", rowOf(33)[col(C)] === "" && AABB_HIDDEN.every((id) => rowOf(id)[col(AB)] === ""), JSON.stringify(AABB_HIDDEN.map((id) => rowOf(id)[col(AB)])));
  const about = sheetRows(wb.getWorksheet("About")!).flat().join("\n");
  check("3f. the About sheet no longer says any reference reads Being verified", !about.includes(BV) && !about.includes("references read"), about.slice(0, 200));
  const custom = wb.getWorksheet("Custom Questions") ? sheetRows(wb.getWorksheet("Custom Questions")!) : [[]];
  const cRow = custom.find((r) => r.includes("Made-up custom: courier log reviewed")) || [];
  check("3g. the lab's own custom question keeps its own COLA and AABB text", cRow[custom[0].indexOf(C)] === LAB_COLA && cRow[custom[0].indexOf(AB)] === LAB_AABB, JSON.stringify(cRow));
  const xl2 = await call(EDITOR, "POST", `/api/labs/${A}/veritascan/excel/${scan}`, { referenceItems: staleBv });
  const wb2 = new ExcelJS.Workbook(); if (xl2.s === 200) await wb2.xlsx.load(xl2.buf as any);
  check("3h. a request carrying \"Being verified\" (a BUG-191 bundle) gives the same sheet", xl2.s === 200 && JSON.stringify(sheetRows(wb2.getWorksheet("VeritaScan")!)) === JSON.stringify(main));

  // ── 4. VeritaScan PDF (full report) ───────────────────────────────────────────────────────────────────────────────────
  const tk = await call(EDITOR, "POST", `/api/labs/${A}/veritascan/pdf/${scan}/full`, { referenceItems: stale });
  const pdf = tk.s === 200 ? await call(EDITOR, "GET", `/api/pdf/${tk.j?.token}`) : { s: tk.s, buf: Buffer.alloc(0) };
  const pages = pdf.s === 200 ? pdfText(pdf.buf as Buffer, "veritascan-full-cola-aabb.pdf") : [];
  // The table wraps cells across lines (and breaks at hyphens), so read it as one line of words.
  const flat = pages.join("\n").replace(/-\n/g, "-").replace(/\s+/g, " ");
  const norm = (s: string) => s.replace(/\s+/g, " ");
  // An item's row: from its question to the next item's question. Columns: CFR, AABB, COLA, status.
  const rowText = (id: number) => { const a = flat.indexOf(norm(item(id).question)); const b = flat.indexOf(norm(item(id + 1).question), a + 1); return a < 0 ? "" : flat.slice(a, b > a ? b : a + 600); };
  const afterCfr = (id: number) => { const r = rowText(id); const c = r.indexOf(item(id).cfr); return c < 0 ? "" : r.slice(c + item(id).cfr.length); };
  const AABB_NUM = /(^|[\s,])\d{1,2}\.\d+/;
  check("4a. the full report renders", pages.length > 1, `${tk.s} ${pdf.s}`);
  check("4b. COLA: items 3, 10 and 73 print their checked codes on their own rows", [3, 10, 73].every((id) => rowText(id).includes(item(id).cola)), [3, 10, 73].map((id) => rowText(id).slice(0, 160)).join(" || "));
  check("4c. AABB: rows 2 and 9 print their checked standards, ahead of their COLA codes", [2, 9].every((id) => afterCfr(id).includes(`${AABB_SHOWN[id]} ${item(id).cola}`)), [2, 9].map((id) => afterCfr(id).slice(0, 120)).join(" || "));
  check("4d. AABB: the hidden rows (122, 91, 3, 8) print no standard number in their AABB cell", AABB_HIDDEN.every((id) => afterCfr(id).length > 0 && !AABB_NUM.test(afterCfr(id).replace(item(id).cola, ""))), AABB_HIDDEN.map((id) => `${id}: ${afterCfr(id).slice(0, 80)}`).join(" || "));
  check("4e. COLA: item 33's row prints no COLA code", rowText(33).length > 0 && !/\b[A-Z]{2,5} \d/.test(rowText(33).replace(item(33).question, "")), rowText(33).slice(0, 300));
  check("4f. no stale number from the request prints", !/\bOLD \d/.test(flat));
  check("4g. no \"Being verified\" anywhere in the report, and no note saying so", !flat.includes(BV) && !flat.includes("references read"));
  check("4h. the lab's own custom question prints its own COLA and AABB text", flat.includes(LAB_COLA) && flat.includes(LAB_AABB));

  // ── 5. The CFR crosswalk and the VeritaDC master list still hide COLA and AABB ──────────────────────────────────────
  const rq = await call(EDITOR, "GET", "/api/veritapolicy/requirements", undefined, A);
  const cfrRows = (rq.j || []).filter((r: any) => r.source === "cfr" && Array.isArray(r.cola_ids) && Array.isArray(r.aabb_ids));
  check("5a. the CFR crosswalk API: every COLA and AABB list reads Being verified", rq.s === 200 && cfrRows.length > 50 && cfrRows.every((r: any) => JSON.stringify(r.cola_ids) === JSON.stringify([BV]) && JSON.stringify(r.aabb_ids) === JSON.stringify([BV])), `${rq.s} ${cfrRows.length}`);
  const tr = await call(EDITOR, "GET", `/api/labs/${A}/veritapolicy/master-list`);
  const ao = (r: any, label: string) => (r?.ao_citations || []).find((a: any) => a.label === label)?.value;
  const master = (tr.j?.rows || []).filter((r: any) => !r.is_custom);
  check("5b. the VeritaDC master list: every COLA and AABB citation reads Being verified", tr.s === 200 && master.length === VERITAPOLICY_MASTER_LIST.length && master.every((r: any) => ao(r, "COLA") === BV && ao(r, "AABB") === BV), `${tr.s} ${master.length}`);
  const mx = await call(EDITOR, "GET", `/api/labs/${A}/veritapolicy/master-list/excel`);
  const mwb = new ExcelJS.Workbook(); if (mx.s === 200) await mwb.xlsx.load(mx.buf as any);
  const mws = mwb.worksheets.find((s: any) => s.name !== "About");
  const mrows = mws ? sheetRows(mws) : [], mh = mrows.findIndex((r) => r.includes("COLA Citations"));
  check("5c. the master list workbook's COLA and AABB columns read Being verified on every row", mx.s === 200 && mh >= 0 && mrows.slice(mh + 1).every((r) => r[mrows[mh].indexOf("COLA Citations")] === BV && r[mrows[mh].indexOf("AABB Citations")] === BV), String(mx.s));

  // ── 6. Who ────────────────────────────────────────────────────────────────────────────────────────────────────────────
  const other = await call(OTHER, "POST", `/api/labs/${A}/veritascan/excel/${scan}`, { referenceItems: stale });
  check("6a. another customer can't export lab A's scan", other.s === 403 || other.s === 404, String(other.s));
  const viaX = await call(OTHER, "POST", `/api/labs/${X}/veritascan/excel/${scan}`, { referenceItems: stale });
  check("6b. nor through their own lab's address", viaX.s === 403 || viaX.s === 404, String(viaX.s));
  const otherPdf = await call(OTHER, "POST", `/api/labs/${A}/veritascan/pdf/${scan}/full`, { referenceItems: stale });
  check("6c. nor print its PDF", otherPdf.s === 403 || otherPdf.s === 404, String(otherPdf.s));
  for (const [who, u] of [["a Staff login", STAFF], ["a view-only reviewer", VIEWER], ["Veritas support", SUPPORT]] as const) {
    const r = await call(u, "POST", `/api/labs/${A}/veritascan/excel/${scan}`, { referenceItems: stale });
    let same = false;
    if (r.s === 200) { const b = new ExcelJS.Workbook(); await b.xlsx.load(r.buf as any); same = JSON.stringify(sheetRows(b.getWorksheet("VeritaScan")!)) === JSON.stringify(main); }
    check(`6d. ${who}: refused, or given exactly the workbook the lab's editor gets (${r.s})`, r.s === 403 || r.s === 404 || (r.s === 200 && same));
  }

  // ── 7. The scripts ────────────────────────────────────────────────────────────────────────────────────────────────────
  const committed = fs.readFileSync(DATA_FILE).toString("utf8");
  // The file as it was: every cola and aabb field replaced, nothing else.
  const old = committed
    .replace(/(\{\s*id:\s*(\d+),[^\n]*\bcola:\s*")([^"]*)(")/g, (_m, a, id, _v, b) => `${a}OLD ${id}${b}`)
    .replace(/(\{\s*id:\s*(\d+),[^\n]*\baabb:\s*")([^"]*)(")/g, (_m, a, id, _v, b) => `${a}AABB OLD ${id}${b}`);
  const oldFile = path.join(work, "veritaScanData.old.ts");
  fs.writeFileSync(oldFile, old);
  const colaValues = Object.fromEntries((SCAN_ITEMS as any[]).map((i) => [String(i.id), i.cola]));
  const aabbValues = Object.fromEntries((SCAN_ITEMS as any[]).map((i) => [String(i.id), i.aabb]));
  const colaRows = [
    ["High", "QC 16; QC 28; QC 25", "made up"], ["Medium", "PER 3; PER 2", ""], ["High", "PRE 4; PRE 5; PRE 6", ""],
    ["High", "PER 5.8; PER 5.1; PER 5.6", "PER 5.1-5.6 made up"], ["High", "PER 5.8; PER 5.1; PER 5.6", ""], ["Low", "CA 2", ""],
    ["Medium", "No COLA criterion", ""], ["High", "LDR 1.1; LDR 1", ""], ["High", "FAC 14; FAC 14.1", ""], ["High", "CA 2; CA 6; CA 3", ""],
  ];
  const colaExpect = ["QC 16, QC 28, QC 25", "PER 2-3", "PRE 4-6", "PER 5.8, PER 5.1-5.6", "PER 5.8, PER 5.1, PER 5.6", "", "", "LDR 1.1, LDR 1", "FAC 14, FAC 14.1", "CA 2-3, CA 6"];
  // (applies, proposed, confidence, reason, changed before final, change made after the draft)
  const aabbRows = [
    ["Yes", "5.1.2; 5.14.6", "High", "", "No", null], ["Yes", "5.1.2.2; 5.1.2.3", "High", "", "No", null], ["Yes", "8.3; 8.2", "High", "", "No", null],
    ["Yes", "5.27.6; 5.27.1", "High", "5.27.1-5.27.6 made up", "No", null], ["Yes", "5.27.6; 5.27.1", "High", "", "No", null],
    ["Yes", "5.16.1; 5.16.2; 5.16.1.1", "High", "", "No", null], ["Yes", "5.1.2.1", "Low", "", "No", null], ["No", null, "High", "", "No", null],
    ["Yes", "Should be none", "Medium", "", "No", null], ["Yes", "5.12", "High", "", "Yes", "Yes"], ["Yes", "6.2.9", "High", "", "Yes", "Check (made up)"],
    ["Yes", "5.1.10", "High", "", "Yes", "No (already in the draft)"],
    ["Yes", "1.1; 1.0; 1.2.1", "Medium", "", "No", null], ["Yes", "1.0; 2.1", "Medium", "", "No", null], ["Yes", "10.2; 10.0; 2.1.3", "Medium", "", "No", null],
  ];
  const aabbExpect = ["5.1.2, 5.14.6", "5.1.2.2-5.1.2.3", "8.2-8.3", "5.27.1-5.27.6", "5.27.6, 5.27.1", "5.16.1-5.16.2, 5.16.1.1", "", "", "", "", "", "5.1.10",
    "1.1, 1.2.1", "1.0, 2.1", "10.2, 2.1.3"];
  const job = path.join(work, "job.json");
  fs.writeFileSync(job, JSON.stringify({ colaRows, aabbRows, old: oldFile, colaValues, aabbValues }));
  const PY = [
    "import sys, json, importlib.util",
    "sys.stdout.reconfigure(encoding='utf-8')",
    "def load(name, p):",
    "    spec = importlib.util.spec_from_file_location(name, p); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m",
    "c = load('apply_cola', sys.argv[1]); a = load('apply_aabb', sys.argv[2])",
    "job = json.load(open(sys.argv[3], encoding='utf-8'))",
    "cv = {int(k): v for k, v in job['colaValues'].items()}; av = {int(k): v for k, v in job['aabbValues'].items()}",
    "old = open(job['old'], 'rb').read().decode('utf-8')",
    "one, c1, f1 = c.rewrite(old, cv)",
    "two, c2, f2 = c.rewrite(one, av, field='aabb')",
    "three, c3, f3 = c.rewrite(two, cv)",
    "four, c4, f4 = c.rewrite(three, av, field='aabb')",
    "print(json.dumps({'cola': [c.cola_value(*r) for r in job['colaRows']], 'aabb': [a.aabb_value(*r)[0] for r in job['aabbRows']],",
    "  'two': two, 'c1': len(c1), 'c2': len(c2), 'c3': len(c3), 'c4': len(c4), 'f1': len(f1), 'f2': len(f2)}))",
  ].join("\n");
  const pure = JSON.parse(execFileSync("python", ["-E", "-B", "-c", PY, SCRIPT, AABB_SCRIPT, job]).toString("utf8")); // -B: no __pycache__ beside the scripts
  check("7a. COLA rules on made-up rows: best first, ranges, Low and No COLA criterion empty, a Reason-named run whole", JSON.stringify(pure.cola) === JSON.stringify(colaExpect), JSON.stringify(pure.cola));
  check("7b. AABB rules on made-up rows: best first, sibling ranges, Low, none and changed-after (Yes or Check) empty, changed-before kept, a chapter heading dropped beside its chapter's standard and never ranged",JSON.stringify(pure.aabb) === JSON.stringify(aabbExpect), JSON.stringify(pure.aabb));
  check("7c. rewriting the old file's cola then aabb fields gives the committed file exactly (line endings kept)", pure.two === committed && pure.f1 === SCAN_ITEMS.length && pure.f2 === SCAN_ITEMS.length && pure.c1 === SCAN_ITEMS.length && pure.c2 === SCAN_ITEMS.length, `${pure.c1} ${pure.c2} ${pure.f1} ${pure.f2}`);
  check("7d. rewriting again changes nothing", pure.c3 === 0 && pure.c4 === 0);
  const books: Array<[string, string, string]> = [["COLA", SCRIPT, process.env.COLA_WORKBOOK || ""], ["AABB", AABB_SCRIPT, process.env.AABB_WORKBOOK || ""]];
  if (books.every(([, , b]) => b && fs.existsSync(b))) {
    const run = (script: string, book: string, file: string, extra: string[] = []) => spawnSync("python", ["-E", "-B", script, book, "--data", file, ...extra], { encoding: "utf8" });
    const firsts = books.map(([, s, b]) => run(s, b, oldFile));
    const afterFirst = fs.readFileSync(oldFile).toString("utf8");
    const seconds = books.map(([, s, b]) => run(s, b, oldFile));
    check("7e. with the workbooks: the two scripts rewrite the old file into the committed file exactly", firsts.every((r) => r.status === 0 && /changed: 173/.test(r.stdout)) && afterFirst === committed, firsts.map((r) => `${r.status} ${r.stdout.split(/\r?\n/).pop()} ${r.stderr.slice(0, 200)}`).join(" | "));
    check("7f. run a second time they change nothing", seconds.every((r) => r.status === 0 && /changed: 0/.test(r.stdout)) && fs.readFileSync(oldFile).toString("utf8") === committed, seconds.map((r) => r.stdout).join(" | "));
    const checks = books.map(([, s, b]) => run(s, b, DATA_FILE, ["--check"]));
    check("7g. --check on the committed data file: nothing to change for either", checks.every((r) => r.status === 0 && /changed: 0/.test(r.stdout)), checks.map((r) => `${r.status} ${r.stdout}`).join(" | "));
    books.forEach(([name], i) => console.log(`INFO  ${name} workbook counts: ${firsts[i].stdout.split(/\r?\n/).filter((l) => /^(items|given|left)/.test(l)).join("; ")}`));
  } else {
    console.log("SKIP  7e-7g need the owner's workbooks (set COLA_WORKBOOK and AABB_WORKBOOK); they are not in the repo");
  }

  // ── 8. Source ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  const files = execFileSync("git", ["-C", ROOT, "ls-files", "client/src", "server", "shared"]).toString("utf8").split(/\r?\n/).filter((f) => /\.(ts|tsx)$/.test(f));
  const found: string[] = [];
  for (const f of files) found.push(...scanSurface(f, fs.readFileSync(path.join(ROOT, f), "utf8")));
  check("8a. every VeritaScan item surface names SCAN_ITEM_REFS, and no crosswalk, VeritaDC or VeritaCheck line does", found.length === 0, `\n    ${found.join("\n    ")}`);
  check("8b. the files it checks exist", [...SCAN_ONLY_FILES, ...MIXED_FILES].every((f) => files.includes(f)));
  check("8c. the scan bites: a VeritaScan line without the set, and a VeritaDC line with it, are caught",
    scanSurface("client/src/pages/VeritaScanScanPage.tsx", "const c = displayRef(\"COLA\", item.cola);").length === 1
    && scanSurface("server/routes.ts", "const v = displayRef(a.source, ref[a.key] || authoritative[a.key]);").length === 1
    && scanSurface("server/routes.ts", "const cwAabb = displayRef('AABB', masterRow?.aabb_citations, SCAN_ITEM_REFS);").length === 1
    && scanSurface("server/routes.ts", "const cwCola = displayRef('COLA', masterRow?.cola_citations);").length === 0);

  w.finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
