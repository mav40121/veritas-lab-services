// tests/integration/veritascan-clep-refs.test.ts
//
// NYS PR 1 (Michael 2026-12-17, Q55 = 1; Catholic Health). VeritaScan's built-in items carry a `clep` reference (the
// Wadsworth CLEP standard IDs) shown only to a laboratory whose jurisdiction is NYS DOH / CLEP, labeled "pending review"
// until Michael signs the set off (shared/clepRefs.ts). The references come from his reviewed workbook through
// scripts/apply-veritascan-clep-refs.py; until then no item carries one. This test gives three items made-up references
// in memory (the server shares the module) and checks:
//   1. The rule: regime, reference cleaning, when the column shows, the pending-review label and note.
//   2. The committed data: every reference on file is IDs only, and the set is not signed off.
//   3. A CLIA laboratory: its Excel and PDF are the same with or without references on file (no CLEP column, no note).
//   4. A NYS-CLEP laboratory: the Excel gets "NYS CLEP Standard (pending review)", each item's own IDs, a blank cell where
//      none, the About sentence; every other column is the CLIA laboratory's. The PDF prints a CLEP column and the note.
//   5. A NYS-CLEP laboratory with no reference on file: no column, the same workbook as a CLIA laboratory.
//   6. A request can't put a CLEP reference in: the column comes only from the server's own data.
//   7. The apply script on a copy of the data file: adds, a rerun changes nothing, clears, refuses a bad ID, touches only
//      the listed lines; --check reports.
//
// Boots the REAL routes against a throwaway SQLite DB (made-up rows only). Run: npm run test:veritascan-clep-refs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { inspectionWorld } from "./inspectionFixture";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..");
const SCRIPT = path.join(ROOT, "scripts", "apply-veritascan-clep-refs.py");
const DATA_FILE = path.join(ROOT, "client", "src", "lib", "veritaScanData.ts");

async function main() {
  const w = await inspectionWorld("cleprefs");
  const { A, call, check, sqlite } = w;
  const { EDITOR } = w;
  const { SCAN_ITEMS } = await import("../../client/src/lib/veritaScanData");
  const clep = await import("../../shared/clepRefs");
  const { default: ExcelJS } = await import("exceljs");
  const items = SCAN_ITEMS as any[];
  const item = (id: number) => items.find((i) => i.id === id);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "cleprefs-"));
  const pdfText = (buf: Buffer, name: string): string => {
    const file = path.join(work, name);
    fs.writeFileSync(file, buf);
    const pages: string[] = JSON.parse(execFileSync("python", ["-E", "-c", "import sys, json, fitz\nsys.stdout.reconfigure(encoding='utf-8')\nprint(json.dumps([p.get_text() for p in fitz.open(sys.argv[1])]))", file]).toString("utf-8"));
    return pages.join("\n").replace(/-\n/g, "-").replace(/\s+/g, " ");
  };
  const cellText = (v: any): string => v == null ? "" : typeof v === "object" ? (v.richText ? v.richText.map((t: any) => t.text).join("") : v.text ?? v.result ?? String(v)) : String(v);
  const sheetRows = (ws: any): string[][] => { const rows: string[][] = []; ws.eachRow({ includeEmpty: false }, (row: any) => { rows.push((row.values as any[]).slice(1).map(cellText)); }); return rows; };
  const PENDING_HEAD = "NYS CLEP Standard (pending review)";

  // ── 1. The rule ─────────────────────────────────────────────────────────────────────────────────────────────────────
  check("1a. NYS-CLEP is the NYS regime, in any case and spacing; CLIA, blank and null are not",
    clep.isNysClepRegime("NYS-CLEP") && clep.isNysClepRegime(" nys-clep ") && !clep.isNysClepRegime("CLIA") && !clep.isNysClepRegime("") && !clep.isNysClepRegime(null));
  check("1b. a reference reads as written; blank and N/A read as none", clep.clepRef(" QC S3 ") === "QC S3" && clep.clepRef("N/A") === "" && clep.clepRef("") === "" && clep.clepRef(undefined) === "");
  const withRef = [{ clep: "" }, { clep: "QC S3" }], noRef = [{ clep: "" }, {}];
  check("1c. the column shows only for a NYS-CLEP laboratory with a reference on file",
    clep.clepShownFor("NYS-CLEP", withRef) && !clep.clepShownFor("CLIA", withRef) && !clep.clepShownFor(null, withRef) && !clep.clepShownFor("NYS-CLEP", noRef));
  check("1d. not signed off: the heading and the note say pending review",
    clep.CLEP_REFS_SIGNED_OFF === false && clep.clepColumnLabel() === PENDING_HEAD && /pending review/.test(clep.clepNote()) && !/—/.test(clep.clepNote() + clep.clepColumnLabel()));

  // ── 2. The committed data ─────────────────────────────────────────────────────────────────────────────────────────────
  const onFile = items.filter((i) => typeof i.clep === "string");
  const CLEP_ID = "[A-Z]{1,6} (?:S\\d{1,3}[a-z]?|FS)"; // a standard ("QC S3") or a section's Fundamental Standard ("QMS FS")
  const IDS_ONLY = new RegExp(`^${CLEP_ID}(, ${CLEP_ID})*$`);
  check("2a. every CLEP reference on file is standard IDs only (\"QC S3, QMS FS\")", onFile.every((i) => IDS_ONLY.test(i.clep)), JSON.stringify(onFile.filter((i) => !IDS_ONLY.test(i.clep)).map((i) => i.id)));
  console.log(`      (${onFile.length} of ${items.length} items carry a CLEP reference on file)`);

  // Made-up references for the run, held in memory only; restored at the end.
  const saved = new Map(items.map((i) => [i.id, i.clep]));
  const MADE_UP: Record<number, string> = { 1: "QC S3, QC S5", 2: "QC S3", 21: "QC S9" };
  const setRefs = (on: boolean) => items.forEach((i) => { if (on && MADE_UP[i.id]) i.clep = MADE_UP[i.id]; else delete i.clep; });

  sqlite.prepare("UPDATE labs SET accreditation_tjc = 1, accreditation_cap = 1, accreditation_cola = 0, accreditation_aabb = 0 WHERE id = ?").run(A);
  const scan = await w.newScan(EDITOR, A, "Made-up NYS readiness");
  const ref = items.map((i) => ({ id: i.id, domain: i.domain, question: i.question, tjc: i.tjc, cap: i.cap, cfr: i.cfr, aabb: "", cola: "" }));
  const excel = async (body: any = { referenceItems: ref }) => {
    const r = await call(EDITOR, "POST", `/api/labs/${A}/veritascan/excel/${scan}`, body);
    const wb = new ExcelJS.Workbook(); if (r.s === 200) await wb.xlsx.load(r.buf as any);
    return { s: r.s, main: r.s === 200 ? sheetRows(wb.getWorksheet("VeritaScan")!) : [[]], about: r.s === 200 ? sheetRows(wb.getWorksheet("About")!).flat().join("\n") : "" };
  };
  const pdf = async (name: string) => {
    const tk = await call(EDITOR, "POST", `/api/labs/${A}/veritascan/pdf/${scan}/full`, { referenceItems: ref });
    const f = tk.s === 200 ? await call(EDITOR, "GET", `/api/pdf/${tk.j?.token}`) : { s: tk.s, buf: Buffer.alloc(0) };
    return f.s === 200 ? pdfText(f.buf as Buffer, name) : "";
  };
  const regime = (r: string) => sqlite.prepare("UPDATE labs SET primary_regime = ? WHERE id = ?").run(r, A);

  // ── 3. A CLIA laboratory ──────────────────────────────────────────────────────────────────────────────────────────────
  regime("CLIA");
  setRefs(false);
  const cliaNone = await excel(); const cliaNonePdf = await pdf("clia-none.pdf");
  setRefs(true);
  const cliaRefs = await excel(); const cliaRefsPdf = await pdf("clia-refs.pdf");
  check("3a. CLIA laboratory: the workbook answers", cliaNone.s === 200 && cliaRefs.s === 200, `${cliaNone.s} ${cliaRefs.s}`);
  check("3b. CLIA laboratory: no CLEP column, with or without references on file", !cliaNone.main[0].some((h) => /CLEP/.test(h)) && !cliaRefs.main[0].some((h) => /CLEP/.test(h)), cliaRefs.main[0].join("|"));
  check("3c. CLIA laboratory: the data sheet is identical with or without references on file", JSON.stringify(cliaNone.main) === JSON.stringify(cliaRefs.main));
  check("3d. CLIA laboratory: the About sheet is identical and never mentions CLEP", cliaNone.about === cliaRefs.about && !/CLEP/.test(cliaRefs.about));
  check("3e. CLIA laboratory: the PDF renders and never mentions CLEP", cliaNonePdf.length > 1000 && !/CLEP/.test(cliaNonePdf) && !/CLEP/.test(cliaRefsPdf));

  // ── 4. A NYS-CLEP laboratory with references on file ─────────────────────────────────────────────────────────────────
  regime("NYS-CLEP");
  const nys = await excel();
  const head = nys.main[0], body = nys.main.slice(1);
  const ci = head.indexOf(PENDING_HEAD);
  const rowOf = (id: number) => body.find((r) => r[0] === String(id)) || [];
  check("4a. NYS laboratory: the workbook has a \"NYS CLEP Standard (pending review)\" column", nys.s === 200 && ci >= 0, head.join("|"));
  check("4b. NYS laboratory: each item's own IDs, blank where none", rowOf(1)[ci] === "QC S3, QC S5" && rowOf(2)[ci] === "QC S3" && rowOf(21)[ci] === "QC S9" && rowOf(3)[ci] === "" && body.filter((r) => r[ci]).length === 3, `${rowOf(1)[ci]} | ${rowOf(2)[ci]} | ${rowOf(21)[ci]} | ${rowOf(3)[ci]}`);
  const without = (rows: string[][], c: number) => rows.map((r) => r.filter((_, j) => j !== c));
  check("4c. NYS laboratory: every other column is the CLIA laboratory's", JSON.stringify(without(nys.main, ci)) === JSON.stringify(cliaRefs.main));
  check("4d. NYS laboratory: the About sheet names the jurisdiction and says pending review, and still lists only accreditation bodies as such",
    /New York State \(NYS DOH \/ CLEP\)/.test(nys.about) && /pending review/.test(nys.about) && /accreditation bodies on file for this lab: TJC, CAP\./.test(nys.about) && !/—/.test(nys.about), nys.about.slice(0, 600));
  const nysPdf = await pdf("nys-refs.pdf");
  const at = (id: number) => { const a = nysPdf.indexOf(item(id).question.replace(/\s+/g, " ")); return a < 0 ? "" : nysPdf.slice(a, a + 500); };
  check("4e. NYS laboratory: the PDF says the jurisdiction and that CLEP references are pending review", /Jurisdiction: New York State \(NYS DOH \/ CLEP\)/.test(nysPdf) && /pending review/.test(nysPdf), nysPdf.slice(0, 400));
  check("4f. NYS laboratory: the PDF prints a CLEP column and item 1's IDs on its row", /\bCLEP\b/.test(nysPdf) && at(1).includes("QC S3, QC S5") && at(21).includes("QC S9"), at(1).slice(0, 300));

  // ── 5. A NYS-CLEP laboratory with no reference on file ──────────────────────────────────────────────────────────────
  setRefs(false);
  const nysNone = await excel(); const nysNonePdf = await pdf("nys-none.pdf");
  check("5a. NYS laboratory, nothing on file: no CLEP column, the same data sheet as a CLIA laboratory", JSON.stringify(nysNone.main) === JSON.stringify(cliaNone.main));
  check("5b. NYS laboratory, nothing on file: the About sheet and PDF don't mention CLEP", !/CLEP/.test(nysNone.about) && !/CLEP/.test(nysNonePdf));

  // ── 6. A request can't put a CLEP reference in ─────────────────────────────────────────────────────────────────────
  setRefs(true);
  const injected = await excel({ referenceItems: ref.map((r) => ({ ...r, clep: "FAKE S99" })) });
  check("6a. a clep sent with the request is ignored: the cells are the server's own data", JSON.stringify(injected.main) === JSON.stringify(nys.main) && !injected.main.flat().includes("FAKE S99"));

  // Put the data back as it was on file.
  items.forEach((i) => { const v = saved.get(i.id); if (v === undefined) delete i.clep; else i.clep = v; });

  // ── 7. The apply script, on a copy of the data file ──────────────────────────────────────────────────────────────────
  const copy = path.join(work, "veritaScanData.ts");
  // The script is tested on a copy with every clep taken off, so these checks hold whatever references are loaded (the High
  // rows went in 2026-12-18, Q82 = 2).
  fs.writeFileSync(copy, fs.readFileSync(DATA_FILE, "utf-8").replace(/,\s*clep:\s*"(?:[^"\\]|\\.)*"/g, ""));
  const json = (name: string, v: any) => { const f = path.join(work, name); fs.writeFileSync(f, JSON.stringify(v)); return f; };
  const run = (...args: string[]) => spawnSync("python", [SCRIPT, ...args, "--data", copy], { encoding: "utf-8" });
  const before = fs.readFileSync(copy, "utf-8");
  const a1 = run("--json", json("add.json", { 1: "QC S3; QC S5", 21: "QC S9" }));
  const afterAdd = fs.readFileSync(copy, "utf-8");
  check("7a. adds each listed item's IDs after its COLA value", a1.status === 0 && /cola: "[^"]*", clep: "QC S3, QC S5" \},/.test(afterAdd) && /changed: 2/.test(a1.stdout), a1.stdout + a1.stderr);
  const lineDiff = (x: string, y: string) => { const xs = x.split("\n"), ys = y.split("\n"); return xs.filter((l, k) => l !== ys[k]).length; };
  check("7b. touches only the listed lines", lineDiff(before, afterAdd) === 2 && before.split("\n").length === afterAdd.split("\n").length);
  const a2 = run("--json", json("add.json", { 1: "QC S3; QC S5", 21: "QC S9" }));
  check("7c. a second run changes nothing", a2.status === 0 && /changed: 0/.test(a2.stdout) && fs.readFileSync(copy, "utf-8") === afterAdd, a2.stdout);
  const chk = run("--json", json("other.json", { 1: "QC S4" }), "--check");
  check("7d. --check reports a difference and writes nothing", chk.status === 1 && fs.readFileSync(copy, "utf-8") === afterAdd, `${chk.status}`);
  const a3 = run("--json", json("clear.json", { 1: "", 21: "" }));
  check("7e. clearing removes the field, back to the file as it was", a3.status === 0 && fs.readFileSync(copy, "utf-8") === before, a3.stdout);
  const bad = run("--json", json("bad.json", { 5: "not an id" }));
  check("7f. a value that isn't a CLEP standard ID stops the run and writes nothing", bad.status !== 0 && /not a CLEP standard ID/.test(bad.stderr + bad.stdout) && fs.readFileSync(copy, "utf-8") === before, bad.stderr);
  const fs1 = run("--json", json("fs.json", { 3: "QMS FS; QC S3" }));
  check("7g. a section's Fundamental Standard (\"QMS FS\") is a CLEP standard ID", fs1.status === 0 && /clep: "QMS FS, QC S3" \},/.test(fs.readFileSync(copy, "utf-8")), fs1.stdout + fs1.stderr);

  w.finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
