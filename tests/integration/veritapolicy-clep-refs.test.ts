// tests/integration/veritapolicy-clep-refs.test.ts
//
// NYS PR 2 (Michael 2026-12-17, Q57; Catholic Health). VeritaPolicy's master-list policies carry `clep_citations` (the
// Wadsworth CLEP standard IDs each addresses), shown only to a laboratory whose jurisdiction is NYS DOH / CLEP and labeled
// "pending review" until Michael signs the set off (shared/clepRefs.ts, server/veritapolicyTracker.ts). The values come
// from his reviewed workbook through scripts/apply-veritapolicy-clep-refs.py; until then no policy carries one. This test
// gives two policies made-up citations in memory (the server shares the module) and checks:
//   1. The rule: the label and column heading say pending review; the column shows for a NYS-CLEP lab with citations only.
//   2. The committed data: every citation on file is standard IDs only.
//   3. A CLIA laboratory: the master list (rows, columns, summary), its workbook and its readiness PDF are the same with or
//      without citations on file.
//   4. A NYS-CLEP laboratory: each row's chips gain "NYS CLEP (pending review)" with its own IDs (blank where none); the
//      accrediting bodies' label and the readiness score are the CLIA lab's; the workbook adds the column and the About
//      sentence, every other column the CLIA lab's; the readiness PDF prints the chip. A custom policy is unaffected.
//   5. A NYS-CLEP laboratory with nothing on file: the CLIA lab's list, workbook and PDF.
//   6. The apply script on a copy of the data file: adds, a rerun changes nothing, --check, clears, refuses a bad ID.
//
// Boots the REAL routes against a throwaway SQLite DB (made-up rows only). Run: npm run test:veritapolicy-clep-refs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { inspectionWorld } from "./inspectionFixture";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..");
const SCRIPT = path.join(ROOT, "scripts", "apply-veritapolicy-clep-refs.py");
const DATA_FILE = path.join(ROOT, "server", "veritapolicyMasterList.ts");

async function main() {
  const w = await inspectionWorld("polclep");
  const { A, call, check, sqlite } = w;
  const { OWNER } = w;
  const { VERITAPOLICY_MASTER_LIST } = await import("../../server/veritapolicyMasterList");
  const tracker = await import("../../server/veritapolicyTracker");
  const { default: ExcelJS } = await import("exceljs");
  const rows = VERITAPOLICY_MASTER_LIST as any[];
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "polclep-"));
  const pdfText = (buf: Buffer, name: string): string => {
    const file = path.join(work, name);
    fs.writeFileSync(file, buf);
    const pages: string[] = JSON.parse(execFileSync("python", ["-E", "-c", "import sys, json, fitz\nsys.stdout.reconfigure(encoding='utf-8')\nprint(json.dumps([p.get_text() for p in fitz.open(sys.argv[1])]))", file]).toString("utf-8"));
    return pages.join("\n").replace(/-\n/g, "-").replace(/\s+/g, " ");
  };
  const cellText = (v: any): string => v == null ? "" : typeof v === "object" ? (v.richText ? v.richText.map((t: any) => t.text).join("") : v.text ?? v.result ?? String(v)) : String(v);
  const sheetRows = (ws: any): string[][] => { const out: string[][] = []; ws.eachRow({ includeEmpty: false }, (row: any) => { out.push((row.values as any[]).slice(1).map(cellText)); }); return out; };
  const LABEL = "NYS CLEP (pending review)", COLUMN = "NYS CLEP Citations (pending review)";

  // ── 1. The rule ─────────────────────────────────────────────────────────────────────────────────────────────────────
  check("1a. not signed off: the chip label and the column heading say pending review", tracker.CLEP_CITATION_LABEL === LABEL && tracker.CLEP_CITATION_COLUMN === COLUMN);
  const MADE_UP: Record<string, string> = { "1": "DR S3, QMS FS", "2": "QMS S5" };
  const saved = new Map(rows.map((r) => [r.policy_id, r.clep_citations]));
  const setRefs = (on: boolean) => rows.forEach((r) => { if (on && MADE_UP[r.policy_id]) r.clep_citations = MADE_UP[r.policy_id]; else delete r.clep_citations; });
  setRefs(false);
  check("1b. nothing on file: not shown even to a NYS-CLEP lab", !tracker.policyClepShown({ primary_regime: "NYS-CLEP" }));
  setRefs(true);
  check("1c. citations on file: shown to a NYS-CLEP lab only", tracker.policyClepShown({ primary_regime: "NYS-CLEP" }) && !tracker.policyClepShown({ primary_regime: "CLIA" }) && !tracker.policyClepShown(null));
  setRefs(false);

  // ── 2. The committed data ─────────────────────────────────────────────────────────────────────────────────────────────
  const onFile = [...saved.entries()].filter(([, v]) => typeof v === "string");
  const CLEP_ID = "[A-Z]{1,6} (?:S\\d{1,3}[a-z]?|FS)";
  const IDS_ONLY = new RegExp(`^${CLEP_ID}(, ${CLEP_ID})*$`);
  check("2a. every CLEP citation on file is standard IDs only", onFile.every(([, v]) => IDS_ONLY.test(String(v))), JSON.stringify(onFile.filter(([, v]) => !IDS_ONLY.test(String(v))).map(([k]) => k)));
  console.log(`      (${onFile.length} of ${rows.length} policies carry CLEP citations on file)`);

  // Lab A: TJC and CAP, one custom policy of its own.
  sqlite.prepare("UPDATE labs SET accreditation_tjc = 1, accreditation_cap = 1, accreditation_cola = 0, accreditation_aabb = 0 WHERE id = ?").run(A);
  const custom = await call(OWNER, "POST", `/api/labs/${A}/veritapolicy/custom-entries`, { policy_name: "Made-up Courier Policy", tjc_citations: "MADE.UP.1" });
  const regime = (r: string) => sqlite.prepare("UPDATE labs SET primary_regime = ? WHERE id = ?").run(r, A);
  const list = async () => (await call(OWNER, "GET", `/api/labs/${A}/veritapolicy/master-list`)).j;
  const summary = async () => (await call(OWNER, "GET", `/api/labs/${A}/veritapolicy/master-list/summary`)).j;
  const excel = async () => {
    const r = await call(OWNER, "GET", `/api/labs/${A}/veritapolicy/master-list/excel`);
    const wb = new ExcelJS.Workbook(); if (r.s === 200) await wb.xlsx.load(r.buf as any);
    const data = r.s === 200 ? wb.worksheets.find((s: any) => s.name !== "About") : null;
    return { s: r.s, main: data ? sheetRows(data) : [[]], about: r.s === 200 && wb.getWorksheet("About") ? sheetRows(wb.getWorksheet("About")!).flat().join("\n") : "" };
  };
  const pdf = async (name: string) => { const r = await call(OWNER, "POST", `/api/labs/${A}/veritapolicy/pdf`, {}); return r.s === 200 ? pdfText(r.buf as Buffer, name) : `HTTP ${r.s}`; };
  check("setup: a custom policy of the lab's own", custom.s === 200, `${custom.s}`);

  // ── 3. A CLIA laboratory ──────────────────────────────────────────────────────────────────────────────────────────────
  regime("CLIA");
  setRefs(false);
  const cNone = { list: await list(), sum: await summary(), xl: await excel(), pdf: await pdf("clia-none.pdf") };
  setRefs(true);
  const cRefs = { list: await list(), sum: await summary(), xl: await excel(), pdf: await pdf("clia-refs.pdf") };
  check("3a. CLIA lab: the master list answers with every policy and the custom one", Array.isArray(cNone.list?.rows) && cNone.list.rows.length === rows.length + 1, `${cNone.list?.rows?.length}`);
  check("3b. CLIA lab: the list, its columns and its label are identical with or without citations on file", JSON.stringify(cNone.list) === JSON.stringify(cRefs.list) && !JSON.stringify(cRefs.list).includes("CLEP"));
  check("3c. CLIA lab: the summary is identical", JSON.stringify(cNone.sum) === JSON.stringify(cRefs.sum));
  check("3d. CLIA lab: the workbook's data sheet and About are identical and never say CLEP", cNone.xl.s === 200 && JSON.stringify(cNone.xl.main) === JSON.stringify(cRefs.xl.main) && cNone.xl.about === cRefs.xl.about && !/CLEP/.test(cRefs.xl.about + JSON.stringify(cRefs.xl.main)), `${cNone.xl.s}`);
  check("3e. CLIA lab: the readiness PDF renders and never says CLEP", cNone.pdf.length > 500 && !/CLEP/.test(cNone.pdf) && !/CLEP/.test(cRefs.pdf), cNone.pdf.slice(0, 120));

  // ── 4. A NYS-CLEP laboratory with citations on file ─────────────────────────────────────────────────────────────────
  regime("NYS-CLEP");
  const n = { list: await list(), sum: await summary(), xl: await excel(), pdf: await pdf("nys-refs.pdf") };
  const rowOf = (l: any, id: string) => (l?.rows || []).find((r: any) => r.policy_id === id) || {};
  const chip = (l: any, id: string) => (rowOf(l, id).ao_citations || []).find((a: any) => a.label === LABEL);
  check("4a. NYS lab: policy 1 gains \"NYS CLEP (pending review)\" with its own IDs, after the accrediting bodies'", chip(n.list, "1")?.value === "DR S3, QMS FS" && rowOf(n.list, "1").ao_citations.map((a: any) => a.label).join("|") === "TJC|CAP|" + LABEL, JSON.stringify(rowOf(n.list, "1").ao_citations));
  check("4b. NYS lab: a policy with none has an empty CLEP value; the custom policy has no CLEP chip", chip(n.list, "3")?.value === "" && !chip(n.list, `custom-${custom.j?.id}`), JSON.stringify(rowOf(n.list, "3").ao_citations));
  check("4c. NYS lab: the accrediting bodies' label is unchanged; the column list adds CLEP", n.list.ao_label === cRefs.list.ao_label && JSON.stringify(n.list.ao_columns) === JSON.stringify([...cRefs.list.ao_columns, LABEL]), `${n.list.ao_label} | ${JSON.stringify(n.list.ao_columns)}`);
  const stripClep = (l: any) => ({ ...l, ao_columns: (l.ao_columns || []).filter((c: string) => c !== LABEL), rows: (l.rows || []).map((r: any) => ({ ...r, ao_citations: (r.ao_citations || []).filter((a: any) => a.label !== LABEL) })) });
  check("4d. NYS lab: without the CLEP chips, the list is the CLIA lab's exactly", JSON.stringify(stripClep(n.list)) === JSON.stringify(cRefs.list));
  check("4e. NYS lab: the readiness summary and score are the CLIA lab's", JSON.stringify(n.sum) === JSON.stringify(cRefs.sum), JSON.stringify(n.sum));
  const head = n.xl.main[0], ci = head.indexOf(COLUMN);
  const xrow = (id: string) => n.xl.main.slice(1).find((r) => r[0] === id) || [];
  check("4f. NYS lab: the workbook adds the \"NYS CLEP Citations (pending review)\" column with each policy's own IDs", ci >= 0 && xrow("1")[ci] === "DR S3, QMS FS" && xrow("2")[ci] === "QMS S5" && xrow("3")[ci] === "", `${head.join("|")}`);
  check("4g. NYS lab: every other workbook column is the CLIA lab's", JSON.stringify(n.xl.main.map((r) => r.filter((_, j) => j !== ci))) === JSON.stringify(cRefs.xl.main));
  check("4h. NYS lab: the About sheet names the jurisdiction and says pending review", /New York State \(NYS DOH \/ CLEP\)/.test(n.xl.about) && /pending review/.test(n.xl.about) && !/—/.test(n.xl.about), n.xl.about.slice(0, 300));
  check("4i. NYS lab: the readiness PDF prints the CLEP chip with policy 1's IDs", /NYS CLEP \(pending review\)/.test(n.pdf) && n.pdf.includes("DR S3, QMS FS"), n.pdf.slice(0, 200));

  // ── 5. A NYS-CLEP laboratory with nothing on file ─────────────────────────────────────────────────────────────────
  setRefs(false);
  const nNone = { list: await list(), xl: await excel(), pdf: await pdf("nys-none.pdf") };
  check("5a. NYS lab, nothing on file: the CLIA lab's list and workbook exactly", JSON.stringify(nNone.list) === JSON.stringify(cNone.list) && JSON.stringify(nNone.xl.main) === JSON.stringify(cNone.xl.main));
  check("5b. NYS lab, nothing on file: the About sheet and PDF don't say CLEP", !/CLEP/.test(nNone.xl.about) && !/CLEP/.test(nNone.pdf));

  rows.forEach((r) => { const v = saved.get(r.policy_id); if (v === undefined) delete r.clep_citations; else r.clep_citations = v; });

  // ── 6. The apply script, on a copy of the data file ──────────────────────────────────────────────────────────────────
  const copy = path.join(work, "veritapolicyMasterList.ts");
  // The script is tested on a copy with every clep_citations line taken off, so these checks hold whatever citations are
  // loaded (the High rows went in 2026-12-18, Q82 = 2).
  fs.writeFileSync(copy, fs.readFileSync(DATA_FILE, "utf-8").replace(/^[ \t]*"clep_citations": [^\r\n]*\r?\n/gm, ""));
  const json = (name: string, v: any) => { const f = path.join(work, name); fs.writeFileSync(f, JSON.stringify(v)); return f; };
  const run = (...args: string[]) => spawnSync("python", [SCRIPT, ...args, "--data", copy], { encoding: "utf-8" });
  const before = fs.readFileSync(copy, "utf-8");
  const a1 = run("--json", json("add.json", { 1: "DR S3; QMS FS", 2: "QMS S5" }));
  const afterAdd = fs.readFileSync(copy, "utf-8");
  check("6a. adds each listed policy's IDs on its own line after aabb_citations", a1.status === 0 && /"aabb_citations": "[^"]*",\r?\n\s*"clep_citations": "DR S3, QMS FS",/.test(afterAdd) && /changed: 2/.test(a1.stdout), a1.stdout + a1.stderr);
  check("6b. adds exactly two lines and nothing else", afterAdd.split("\n").length === before.split("\n").length + 2 && afterAdd.replace(/^[ \t]*"clep_citations": [^\r\n]*\r?\n/gm, "") === before); // [ \t], not \s: in multiline mode ^ also matches after a \r
  const a2 = run("--json", json("add.json", { 1: "DR S3; QMS FS", 2: "QMS S5" }));
  check("6c. a second run changes nothing", a2.status === 0 && /changed: 0/.test(a2.stdout) && fs.readFileSync(copy, "utf-8") === afterAdd, a2.stdout);
  const chk = run("--json", json("other.json", { 1: "QC S4" }), "--check");
  check("6d. --check reports a difference and writes nothing", chk.status === 1 && fs.readFileSync(copy, "utf-8") === afterAdd, `${chk.status}`);
  const a3 = run("--json", json("clear.json", { 1: "", 2: "" }));
  check("6e. clearing removes the lines, back to the file as it was", a3.status === 0 && fs.readFileSync(copy, "utf-8") === before, a3.stdout);
  const bad = run("--json", json("bad.json", { 5: "not an id" }));
  check("6f. a value that isn't a CLEP standard ID stops the run and writes nothing", bad.status !== 0 && /not a CLEP standard ID/.test(bad.stderr + bad.stdout) && fs.readFileSync(copy, "utf-8") === before, bad.stderr);

  w.finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
