// tests/integration/veritascan-cola-refs.test.ts
//
// STANDING integration test for the checked COLA criteria on VeritaScan's built-in items (owner pick 2026-12-03, after
// BUG-191). The owner-reviewed workbook checked each item's COLA reference against the COLA criteria;
// scripts/apply-veritascan-cola-refs.py wrote the result into client/src/lib/veritaScanData.ts (`cola`), and
// shared/accreditorRefs.ts SCAN_ITEM_REFS lets VeritaScan's item references show COLA while every other COLA number we
// supplied (the CFR crosswalk, the VeritaDC master list, the VeritaCheck reference box) and every AABB number still read
// "Being verified".
//   1. The data: the three named items carry their checked codes, the empty ones carry none, every value is codes only.
//   2. The switch: COLA shows for VeritaScan items only; without the set (the old gap) it reads Being verified.
//   3. VeritaScan Excel: the COLA column is the checked data for all 173 items, though the request sends stale numbers;
//      an empty item's cell is blank; AABB reads Being verified; the About note names AABB only; a custom question keeps
//      its own COLA text.
//   4. VeritaScan PDF (full report): item 3, 10 and 73 print their codes on their own rows, item 33 prints none, AABB reads
//      Being verified, the custom question prints its own COLA text.
//   5. The CFR crosswalk and the VeritaDC master list still hide COLA.
//   6. Who: another customer and another lab's address are refused; a Staff login, a view-only reviewer and Veritas
//      support are refused or get only what the lab's own users get.
//   7. The script: its rules on made-up rows, and a rewrite run twice changes nothing the second time; with the workbook
//      (COLA_WORKBOOK) it reproduces the committed data exactly, and a second run changes nothing.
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

  // ── 1. The data ───────────────────────────────────────────────────────────────────────────────────────────────────────
  const cola = (SCAN_ITEMS as any[]).map((i) => String(i.cola));
  const given = cola.filter(Boolean), empty = cola.filter((c) => !c), ranged = given.filter((c) => /\d-\d/.test(c));
  check("1a. item 3 leads with QC 16, item 10 with QC 28, item 73 with LDR 1.1", item(3).cola.startsWith("QC 16") && item(10).cola.startsWith("QC 28") && item(73).cola.startsWith("LDR 1.1"), `${item(3).cola} | ${item(10).cola} | ${item(73).cola}`);
  check("1b. items with no COLA criterion (33) or a Low-confidence one (35) carry no code", item(33).cola === "" && item(35).cola === "");
  check("1c. every value is criterion codes only, joined with \", \" (no text, no N/A)", given.every((c) => CODES.test(c)), given.filter((c) => !CODES.test(c)).slice(0, 5).join(" | "));
  check("1d. a run is written as a range: item 60 reads PER 5.8, PER 5.1-5.6", item(60).cola === "PER 5.8, PER 5.1-5.6", item(60).cola);
  check("1e. counts: 154 items given codes (43 with a range), 19 left empty", given.length === 154 && ranged.length === 43 && empty.length === 19, `${given.length} ${ranged.length} ${empty.length}`);

  // ── 2. The switch ─────────────────────────────────────────────────────────────────────────────────────────────────────
  check("2a. COLA is still an unchecked source; the VeritaScan item set checks COLA only", JSON.stringify(refs.UNVERIFIED_REF_SOURCES) === JSON.stringify(["COLA", "AABB"]) && refs.refSourceVerified("COLA", refs.SCAN_ITEM_REFS) && !refs.refSourceVerified("AABB", refs.SCAN_ITEM_REFS) && !refs.refSourceVerified("COLA"));
  check("2b. the gap: without the set (every other caller, and every VeritaScan caller before) COLA reads Being verified", refs.displayRef("COLA", item(3).cola) === BV && refs.displayRef("COLA", item(3).cola, refs.SCAN_ITEM_REFS) === item(3).cola);
  check("2c. with the set: an empty value stays empty, AABB still reads Being verified, TJC passes through", refs.displayRef("COLA", "", refs.SCAN_ITEM_REFS) === "" && refs.displayRef("AABB", "AABB 5.1.1", refs.SCAN_ITEM_REFS) === BV && refs.displayRef("TJC", "QSA.02.01.01 EP1", refs.SCAN_ITEM_REFS) === "QSA.02.01.01 EP1");
  check("2d. the note for a VeritaScan document names AABB only; elsewhere COLA and AABB", refs.unverifiedRefNote(["COLA", "AABB"], refs.SCAN_ITEM_REFS) === `AABB references read "${BV}" until they are checked against the source standards.` && refs.unverifiedRefNote(["COLA"], refs.SCAN_ITEM_REFS) === "" && /^COLA and AABB/.test(refs.unverifiedRefNote(["COLA", "AABB"])));
  check("2e. the list form (CFR crosswalk, VeritaCheck box) still hides COLA", JSON.stringify(refs.displayRefList("COLA", ["LAB.022"])) === JSON.stringify([BV]));

  // Lab A: a COLA and AABB laboratory; its own custom question carries its own COLA text.
  sqlite.prepare("UPDATE labs SET accreditation_tjc = 0, accreditation_cap = 0, accreditation_cola = 1, accreditation_aabb = 1 WHERE id IN (?, ?)").run(A, X);
  const LAB_COLA = "COLA LAB-TYPED 42 (made up)";
  seed("veritascan_custom_items", { lab_id: A, question: "Made-up custom: courier log reviewed", status: "active", domain: "Quality Systems & QC", cola: LAB_COLA, aabb: "AABB 99.1 (made up)" });
  const scan = await w.newScan(EDITOR, A, "Made-up Readiness 2027");
  // What older browser bundles send: unchecked numbers (before BUG-191) or "Being verified" (after it).
  const stale = (SCAN_ITEMS as any[]).map((i) => ({ id: i.id, domain: i.domain, question: i.question, tjc: i.tjc, cap: i.cap, cfr: i.cfr, aabb: i.aabb, cola: `OLD ${i.id}` }));
  const staleBv = stale.map((r) => ({ ...r, aabb: BV, cola: BV }));

  // ── 3. VeritaScan Excel ───────────────────────────────────────────────────────────────────────────────────────────────
  const xl = await call(EDITOR, "POST", `/api/labs/${A}/veritascan/excel/${scan}`, { referenceItems: stale });
  const wb = new ExcelJS.Workbook(); if (xl.s === 200) await wb.xlsx.load(xl.buf as any);
  const main = xl.s === 200 ? sheetRows(wb.getWorksheet("VeritaScan")!) : [[]];
  const head = main[0], body = main.slice(1);
  const col = (h: string) => head.indexOf(h);
  const rowOf = (id: number) => body.find((r) => r[0] === String(id)) || [];
  check("3a. the export answers with a COLA and an AABB column for all 173 items", xl.s === 200 && col("COLA Criterion") >= 0 && col("AABB Standard") >= 0 && body.length === SCAN_ITEMS.length, `${xl.s} ${head.join("|")}`);
  check("3b. items 3, 10 and 73 show their checked codes", rowOf(3)[col("COLA Criterion")] === item(3).cola && rowOf(10)[col("COLA Criterion")] === item(10).cola && rowOf(73)[col("COLA Criterion")] === item(73).cola, `${rowOf(3)[col("COLA Criterion")]} | ${rowOf(10)[col("COLA Criterion")]} | ${rowOf(73)[col("COLA Criterion")]}`);
  check("3c. every COLA cell is the checked data, though the request sent stale numbers; none reads OLD or Being verified", body.every((r) => r[col("COLA Criterion")] === (byId(r[0])?.cola ?? "")) && !body.some((r) => /^OLD |Being verified/.test(r[col("COLA Criterion")])));
  check("3d. item 33's COLA cell is blank", rowOf(33)[col("COLA Criterion")] === "", JSON.stringify(rowOf(33)[col("COLA Criterion")]));
  check("3e. every AABB cell still reads Being verified", body.every((r) => r[col("AABB Standard")] === BV));
  const about = sheetRows(wb.getWorksheet("About")!).flat().join("\n");
  check("3f. the About sheet says AABB references read Being verified, and no longer says it of COLA", about.includes(`AABB references read "${BV}" until they are checked against the source standards.`) && !about.includes(`COLA and AABB references read`), about.slice(0, 200));
  const custom = wb.getWorksheet("Custom Questions") ? sheetRows(wb.getWorksheet("Custom Questions")!) : [[]];
  const cRow = custom.find((r) => r.includes("Made-up custom: courier log reviewed")) || [];
  check("3g. the lab's own custom question keeps its own COLA text", cRow[custom[0].indexOf("COLA Criterion")] === LAB_COLA, JSON.stringify(cRow));
  const xl2 = await call(EDITOR, "POST", `/api/labs/${A}/veritascan/excel/${scan}`, { referenceItems: staleBv });
  const wb2 = new ExcelJS.Workbook(); if (xl2.s === 200) await wb2.xlsx.load(xl2.buf as any);
  check("3h. a request carrying \"Being verified\" (a BUG-191 bundle) gives the same sheet", xl2.s === 200 && JSON.stringify(sheetRows(wb2.getWorksheet("VeritaScan")!)) === JSON.stringify(main));

  // ── 4. VeritaScan PDF (full report) ───────────────────────────────────────────────────────────────────────────────────
  const tk = await call(EDITOR, "POST", `/api/labs/${A}/veritascan/pdf/${scan}/full`, { referenceItems: stale });
  const pdf = tk.s === 200 ? await call(EDITOR, "GET", `/api/pdf/${tk.j?.token}`) : { s: tk.s, buf: Buffer.alloc(0) };
  const pages = pdf.s === 200 ? pdfText(pdf.buf as Buffer, "veritascan-full-cola.pdf") : [];
  // The table wraps cells across lines (and breaks at hyphens), so read it as one line of words.
  const flat = pages.join("\n").replace(/-\n/g, "-").replace(/\s+/g, " ");
  const norm = (s: string) => s.replace(/\s+/g, " ");
  // An item's row: from its question to the next item's question.
  const rowText = (id: number) => { const a = flat.indexOf(norm(item(id).question)); const b = flat.indexOf(norm(item(id + 1).question), a + 1); return a < 0 ? "" : flat.slice(a, b > a ? b : a + 600); };
  check("4a. the full report renders", pages.length > 1, `${tk.s} ${pdf.s}`);
  check("4b. item 3's row prints QC 16 (its checked codes)", rowText(3).includes(item(3).cola), rowText(3).slice(0, 260));
  check("4c. item 10's row prints QC 28 (its checked codes)", rowText(10).includes(item(10).cola), rowText(10).slice(0, 260));
  check("4d. item 73's row prints LDR 1.1 (its checked codes)", rowText(73).includes(item(73).cola), rowText(73).slice(0, 260));
  check("4e. item 33's row prints no COLA code, and Being verified only once (its AABB cell)", rowText(33).length > 0 && !/\b[A-Z]{2,5} \d/.test(rowText(33).replace(item(33).question, "")) && (rowText(33).match(/Being verified/g) || []).length === 1, rowText(33).slice(0, 300));
  check("4f. no stale number from the request prints", !/\bOLD \d/.test(flat));
  const bvCount = (flat.match(/Being verified/g) || []).length;
  check("4g. AABB still reads Being verified on every item, and the page says so for AABB only", bvCount >= SCAN_ITEMS.length && flat.includes(`AABB references read "${BV}" until they are checked`) && !flat.includes(`COLA and AABB references read`), String(bvCount));
  check("4h. the lab's own custom question prints its own COLA text", flat.includes(LAB_COLA));

  // ── 5. The CFR crosswalk and the VeritaDC master list still hide COLA ───────────────────────────────────────────────
  const rq = await call(EDITOR, "GET", "/api/veritapolicy/requirements", undefined, A);
  const cfrRows = (rq.j || []).filter((r: any) => r.source === "cfr" && Array.isArray(r.cola_ids));
  check("5a. the CFR crosswalk API: every COLA list reads Being verified", rq.s === 200 && cfrRows.length > 50 && cfrRows.every((r: any) => JSON.stringify(r.cola_ids) === JSON.stringify([BV])), `${rq.s} ${cfrRows.length}`);
  const tr = await call(EDITOR, "GET", `/api/labs/${A}/veritapolicy/master-list`);
  const ao = (r: any, label: string) => (r?.ao_citations || []).find((a: any) => a.label === label)?.value;
  const master = (tr.j?.rows || []).filter((r: any) => !r.is_custom);
  check("5b. the VeritaDC master list: every COLA citation reads Being verified", tr.s === 200 && master.length === VERITAPOLICY_MASTER_LIST.length && master.every((r: any) => ao(r, "COLA") === BV), `${tr.s} ${master.length}`);
  const mx = await call(EDITOR, "GET", `/api/labs/${A}/veritapolicy/master-list/excel`);
  const mwb = new ExcelJS.Workbook(); if (mx.s === 200) await mwb.xlsx.load(mx.buf as any);
  const mws = mwb.worksheets.find((s: any) => s.name !== "About");
  const mrows = mws ? sheetRows(mws) : [], mh = mrows.findIndex((r) => r.includes("COLA Citations"));
  check("5c. the master list workbook's COLA column reads Being verified on every row", mx.s === 200 && mh >= 0 && mrows.slice(mh + 1).every((r) => r[mrows[mh].indexOf("COLA Citations")] === BV), String(mx.s));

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

  // ── 7. The script ─────────────────────────────────────────────────────────────────────────────────────────────────────
  const committed = fs.readFileSync(DATA_FILE).toString("utf8");
  // The file as it was: every cola field replaced, nothing else.
  const old = committed.replace(/(\{\s*id:\s*(\d+),[^\n]*\bcola:\s*")([^"]*)(")/g, (_m, a, id, _v, b) => `${a}OLD ${id}${b}`);
  const oldFile = path.join(work, "veritaScanData.old.ts");
  fs.writeFileSync(oldFile, old);
  const values = Object.fromEntries((SCAN_ITEMS as any[]).map((i) => [String(i.id), i.cola]));
  const rows = [
    ["High", "QC 16; QC 28; QC 25", "made up"], ["Medium", "PER 3; PER 2", ""], ["High", "PRE 4; PRE 5; PRE 6", ""],
    ["High", "PER 5.8; PER 5.1; PER 5.6", "PER 5.1-5.6 made up"], ["High", "PER 5.8; PER 5.1; PER 5.6", ""], ["Low", "CA 2", ""],
    ["Medium", "No COLA criterion", ""], ["High", "LDR 1.1; LDR 1", ""], ["High", "FAC 14; FAC 14.1", ""], ["High", "CA 2; CA 6; CA 3", ""],
  ];
  const expect = ["QC 16, QC 28, QC 25", "PER 2-3", "PRE 4-6", "PER 5.8, PER 5.1-5.6", "PER 5.8, PER 5.1, PER 5.6", "", "", "LDR 1.1, LDR 1", "FAC 14, FAC 14.1", "CA 2-3, CA 6"];
  const job = path.join(work, "job.json");
  fs.writeFileSync(job, JSON.stringify({ rows, old: oldFile, values }));
  const PY = [
    "import sys, json, importlib.util",
    "sys.stdout.reconfigure(encoding='utf-8')",
    "spec = importlib.util.spec_from_file_location('apply_cola', sys.argv[1]); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)",
    "job = json.load(open(sys.argv[2], encoding='utf-8'))",
    "values = {int(k): v for k, v in job['values'].items()}",
    "old = open(job['old'], 'rb').read().decode('utf-8')",
    "one, c1, f1 = m.rewrite(old, values)",
    "two, c2, f2 = m.rewrite(one, values)",
    "print(json.dumps({'vals': [m.cola_value(*r) for r in job['rows']], 'one': one, 'c1': len(c1), 'c2': len(c2), 'found': len(f1)}))",
  ].join("\n");
  const pure = JSON.parse(execFileSync("python", ["-E", "-B", "-c", PY, SCRIPT, job]).toString("utf8")); // -B: no __pycache__ beside the script
  check("7a. the rules on made-up rows: best first, ranges, Low and No COLA criterion empty, a Reason-named run whole", JSON.stringify(pure.vals) === JSON.stringify(expect), JSON.stringify(pure.vals));
  check("7b. rewriting the old file gives the committed file exactly (only cola fields, line endings kept)", pure.one === committed && pure.found === SCAN_ITEMS.length && pure.c1 === SCAN_ITEMS.length, `${pure.c1} ${pure.found}`);
  check("7c. rewriting again changes nothing", pure.c2 === 0);
  const book = process.env.COLA_WORKBOOK || "";
  if (book && fs.existsSync(book)) {
    const run = (file: string, extra: string[] = []) => spawnSync("python", ["-E", SCRIPT, book, "--data", file, ...extra], { encoding: "utf8" });
    const first = run(oldFile);
    const afterFirst = fs.readFileSync(oldFile).toString("utf8");
    const second = run(oldFile);
    check("7d. with the workbook: the script rewrites the old file into the committed file exactly", first.status === 0 && afterFirst === committed && /changed: 173/.test(first.stdout), `${first.status} ${first.stdout} ${first.stderr.slice(0, 300)}`);
    check("7e. run a second time it changes nothing", second.status === 0 && /changed: 0/.test(second.stdout) && fs.readFileSync(oldFile).toString("utf8") === committed, second.stdout);
    const chk = run(DATA_FILE, ["--check"]);
    check("7f. --check on the committed data file: nothing to change", chk.status === 0 && /changed: 0/.test(chk.stdout), `${chk.status} ${chk.stdout}`);
    console.log(`INFO  workbook counts: ${first.stdout.split(/\r?\n/).filter((l) => /^(items|given|left)/.test(l)).join("; ")}`);
  } else {
    console.log("SKIP  7d-7f need the owner's workbook (set COLA_WORKBOOK); it is not in the repo");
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
    && scanSurface("server/routes.ts", "const cwCola = displayRef('COLA', masterRow?.cola_citations, SCAN_ITEM_REFS);").length === 1
    && scanSurface("server/routes.ts", "const cwCola = displayRef('COLA', masterRow?.cola_citations);").length === 0);

  w.finish();

  function byId(id: string) { return (SCAN_ITEMS as any[]).find((i) => String(i.id) === id); }
}

main().catch((e) => { console.error(e); process.exit(1); });
