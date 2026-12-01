// tests/integration/study-exports.test.ts
//
// STANDING integration test for B14d: a VeritaCheck study's Excel report with a live-formula calculation sheet
// (server/studyWorkbook.ts, server/studyWorkbookCalc.ts, GET /api/labs/:labId/studies/:id/export.xlsx). Boots the REAL
// routes on a throwaway SQLite DB (made-up labs, people and values only) and proves:
//   1. Before: a study's own read gives its data and no worked statistics (the CSV export, built on the page, is the
//      data alone), so nothing showed how a number on the report was calculated.
//   2. One study of every type (and every regression model) exports a workbook: About first and active, Summary, Data,
//      Calculations; lab name and CLIA from the live labs row on About and in every header and footer; every sheet
//      protected; the study id and export time in the file name and every footer; no em or en dash anywhere.
//   3. Every formula cell, evaluated from the cells it refers to (tests/integration/excelFormulaEval.ts, written from
//      Excel's rules), equals the product's own value from computeStudyResults to the decimals the report prints; every
//      statistic the model writes as a formula is a formula in the file; Summary's links agree with Calculations.
//   4. No fake formulas: weighted Deming and Passing-Bablok lines and the nested ANOVA components are VeritaCheck's
//      values, written as values, with a note naming the method.
//   5. Access follows the study's own read, as the PDF does: signed out 401, another lab's owner 403, another lab's
//      study 404, a view-only seat, a Staff login and Veritas support may export (support may print the PDF); a study
//      that can't be evaluated is refused as its PDF is.
//   6. Part 2, the Word report (server/studyDocx.ts, GET .../export.docx), for every study: headed "Exported copy. The
//      signed record is the PDF in VeritaCheck." on the first line and every page, with the study id and export time;
//      the same content as the PDF: every line of the PDF's own HTML, as the browser lays it out, is in the document, in
//      order within the line; charts are pictures; no signature line beyond the PDF's own; the same access as the PDF.
// Run: npm run test:study-exports (Git Bash on Windows: env DB_PATH=... npx tsx tests/integration/study-exports.test.ts).
// STUDY_EXPORT_SAMPLES=<folder> also saves each downloaded file there for the owner's review.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { computeStudyResults } = await import("../../client/src/lib/studyResults");
  const { buildCalcModel } = await import("../../server/studyWorkbookCalc");
  const { Evaluator, formulaCells } = await import("./excelFormulaEval");
  const { studyFixtures } = await import("./studyExportFixtures");
  const ExcelJS = (await import("exceljs")).default as any;
  const JSZip = (await import("jszip")).default as any;
  const sqlite = (db as any).$client;
  const SAMPLES = process.env.STUDY_EXPORT_SAMPLES || "";
  if (SAMPLES) fs.mkdirSync(SAMPLES, { recursive: true });

  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const ADMIN = process.env.ADMIN_SECRET!;
  const PW = ["Expo", "rts", "88!"].join("-");
  const now = new Date().toISOString();
  const stamp = Date.now();
  const call = async (method: string, p: string, body?: unknown, token?: string, lab?: number) => {
    const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  const download = async (p: string, token?: string, lab?: number) => {
    const r = await fetch(base + p, { headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) } });
    const buf = Buffer.from(await r.arrayBuffer());
    return { status: r.status, type: r.headers.get("content-type") || "", disposition: r.headers.get("content-disposition") || "", buf };
  };
  const mkLab = async (tag: string) => {
    const email = `sx-${tag}-${stamp}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name: `Owner ${tag.toUpperCase()}`, hipaa_acknowledged: true });
    const prov = await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: `Made-up Export Lab ${tag.toUpperCase()}`, plan: "hospital" });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
    return { email, token: (await call("POST", "/api/auth/login", { email, password: PW })).body.token as string, labId: prov.body.labId as number, userId };
  };
  const addPerson = async (lab: { labId: number; userId: number }, tag: string, kind: "viewer" | "staff" | "member", name: string) => {
    const email = `sx-${tag}-${stamp}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', 'active', 1, ?, ?, ?)").run(lab.labId, userId, now, now, now);
    sqlite.prepare("UPDATE users SET lab_id = ? WHERE id = ?").run(lab.labId, userId);
    if (kind === "staff") {
      const sl = Number(sqlite.prepare("INSERT INTO staff_labs (user_id, lab_name, clia_number, tier2_lab_id, created_at, updated_at) VALUES (?, 'Made-up', '99D0000002', ?, ?, ?)").run(lab.userId, lab.labId, now, now).lastInsertRowid);
      const emp = Number(sqlite.prepare("INSERT INTO staff_employees (lab_id, tier2_lab_id, user_id, last_name, first_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'Made', 'active', ?, ?)").run(sl, lab.labId, lab.userId, tag, now, now).lastInsertRowid);
      sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, status, seat_type, lab_id, staff_employee_id, permissions, invited_at, accepted_at) VALUES (?, ?, ?, 'active', 'staff_portal', ?, ?, '{"mode":"view_all"}', ?, ?)`).run(lab.userId, email, userId, lab.labId, emp, now, now);
    } else if (kind === "viewer") {
      sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, 'active')`)
        .run(lab.userId, email, userId, now, now, '{"mode":"view_all"}', `sx-${tag}-${stamp}`, lab.labId);
    }
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
    return { userId, name, token: (await call("POST", "/api/auth/login", { email, password: PW })).body.token as string };
  };
  const sheetXml = async (buf: Buffer) => {
    const zip = await JSZip.loadAsync(buf);
    const files = Object.keys(zip.files).filter((f) => /^xl\/(worksheets\/sheet\d+|sharedStrings|workbook)\.xml$/.test(f));
    const out: Record<string, string> = {};
    for (const f of files) out[f] = await zip.file(f).async("string");
    return out;
  };

  try {
    const A = await mkLab("a"), B = await mkLab("b");
    sqlite.prepare("UPDATE labs SET is_demo = 0, clia_number = ? WHERE id = ?").run("99D0000001", A.labId);
    sqlite.prepare("UPDATE labs SET is_demo = 0, clia_number = ? WHERE id = ?").run("99D0000009", B.labId);
    const LAB = sqlite.prepare("SELECT lab_name, clia_number FROM labs WHERE id = ?").get(A.labId) as any;
    const L = `/api/labs/${A.labId}`;
    const viewer = await addPerson(A, "viewer", "viewer", "Vic Viewer");
    const staff = await addPerson(A, "staff", "staff", "Stan Stafford");
    const support = await addPerson(B, "support", "member", "Sam Support");
    sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id = ?").run(support.userId);

    const fixtures = studyFixtures();
    const ids: Record<string, number> = {};
    for (const f of fixtures) {
      const r = await call("POST", `${L}/studies`, f.body, A.token, A.labId);
      ids[f.key] = Number(r.body.id);
      if (!(ids[f.key] > 0)) check(`0. ${f.key} saved`, false, `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    }
    check(`0. one made-up study of every type saved (${fixtures.length})`, Object.values(ids).every((v) => v > 0));

    // ── 1. Before ──
    const plain = await call("GET", `${L}/studies/${ids.cal_ver}`, undefined, A.token, A.labId);
    check("1. before: the study's own read is its data and no worked statistic (nothing showed how a number was calculated)",
      plain.status === 200 && typeof plain.body.dataPoints === "string" && !("results" in plain.body) && !("formulas" in plain.body));

    // ── 2-4. Every type ──
    const typesSeen = new Set<string>();
    let totalFormulas = 0;
    for (const f of fixtures) {
      const id = ids[f.key];
      if (!id) continue;
      const got = await download(`${L}/studies/${id}/export.xlsx`, A.token, A.labId);
      const okHead = got.status === 200 && /spreadsheetml/.test(got.type) && new RegExp(`study${id}_exported_\\d{8}-\\d{4}\\.xlsx`).test(got.disposition);
      check(`2. ${f.key}: the owner downloads the Excel report, named with the study id and export time`, okHead, `${got.status} ${got.type} ${got.disposition}`);
      if (!okHead) continue;
      if (SAMPLES) fs.writeFileSync(path.join(SAMPLES, (/filename="([^"]+)"/.exec(got.disposition) || [])[1] || `${f.key}.xlsx`), got.buf);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(got.buf);
      const names = wb.worksheets.map((w: any) => w.name);
      const xml = await sheetXml(got.buf);
      const allXml = Object.values(xml).join("\n");
      const sheetFiles = Object.keys(xml).filter((k) => /worksheets\/sheet\d+\.xml$/.test(k));
      const about = wb.getWorksheet("About");
      let identityRow = "";
      about.eachRow((row: any) => { const v = String(row.getCell(1).value ?? ""); if (v.startsWith("Prepared for:")) identityRow = v; });
      const wbXml = xml["xl/workbook.xml"] || "";
      check(`2. ${f.key}: About first and active, then Summary, Data, Calculations`,
        names.slice(0, 4).join(",") === "About,Summary,Data,Calculations" && !/activeTab="[1-9]/.test(wbXml), names.join(","));
      check(`2. ${f.key}: the lab name and CLIA from the labs row on About and in every sheet's header and footer`,
        identityRow.includes(LAB.lab_name) && identityRow.includes(LAB.clia_number)
          && sheetFiles.every((s) => { const x = xml[s]; const h = /<oddHeader>([\s\S]*?)<\/oddHeader>/.exec(x)?.[1] || "", ft = /<oddFooter>([\s\S]*?)<\/oddFooter>/.exec(x)?.[1] || ""; return h.includes(LAB.clia_number) && ft.includes(LAB.clia_number) && h.includes("Made-up Export Lab A") && ft.includes(`Study ${id}`); }),
        identityRow);
      check(`2. ${f.key}: every sheet is protected with a password`, sheetFiles.length >= 4 && sheetFiles.every((s) => /<sheetProtection[^>]*(password|hashValue)=/.test(xml[s])));
      check(`2. ${f.key}: no em or en dash anywhere in the workbook`, !/[\u2013\u2014]/.test(allXml));
      check(`2. ${f.key}: About says it is an exported copy, the study id and the export time`,
        (() => { let t = ""; about.eachRow((row: any) => { t += String(row.getCell(1).value ?? "") + "\n"; }); return t.includes("Exported copy. The signed record is the PDF in VeritaCheck.") && t.includes(`Study ${id}. Exported `); })());

      // The product's own values: the stored study through computeStudyResults, laid out by the model.
      const study = (await call("GET", `${L}/studies/${id}`, undefined, A.token, A.labId)).body;
      const results = computeStudyResults(study);
      const model = buildCalcModel(study, results);
      const ev = new Evaluator(wb);
      const cells = formulaCells(wb);
      const bad: string[] = [];
      let checked = 0;
      for (const c of cells) {
        let expected: unknown, dp: number | undefined;
        if (c.sheet === "Calculations") { const m = model.sheet.cells.get(c.addr); expected = m?.exp; dp = m?.dp; }
        else if (c.sheet === "Summary") { const ref = /^Calculations!([A-Z]+\d+)$/.exec(c.formula)?.[1]; const m = ref ? model.sheet.cells.get(ref) : undefined; expected = m?.kind === "calc" ? m.exp : m?.v; dp = m?.dp; }
        if (expected === undefined) { bad.push(`${c.sheet}!${c.addr} has no product value (${c.formula})`); continue; }
        let v: unknown;
        try { v = ev.cellValue(c.sheet, c.addr); } catch (e: any) { bad.push(`${c.sheet}!${c.addr} ${e.message}`); continue; }
        const ok = typeof expected === "number"
          ? typeof v === "number" && Math.abs(v - expected) <= (dp !== undefined ? 0.5 * 10 ** -dp : 1e-9 * Math.max(1, Math.abs(expected)))
          : String(v) === String(expected);
        if (!ok) bad.push(`${c.sheet}!${c.addr} ${JSON.stringify(v)} vs ${JSON.stringify(expected)} :: ${c.formula}`);
        checked++;
      }
      const modelFormulas = Array.from(model.sheet.cells.entries()).filter(([, c]) => c.kind === "calc");
      const inFile = new Set(cells.filter((c) => c.sheet === "Calculations").map((c) => c.addr));
      const missing = modelFormulas.filter(([a]) => !inFile.has(a)).map(([a]) => a);
      check(`3. ${f.key}: all ${checked} formulas equal VeritaCheck's values to the report's precision`, bad.length === 0 && checked > 0, bad.slice(0, 6).join(" | "));
      check(`3. ${f.key}: every statistic the model works out is a live formula in the file (${modelFormulas.length})`, missing.length === 0 && modelFormulas.length > 0, missing.slice(0, 8).join(","));
      totalFormulas += checked;
      typesSeen.add(String(study.studyType));

      // 4. No fake formulas
      const calcWs = wb.getWorksheet("Calculations");
      const textOf = () => { let t = ""; calcWs.eachRow((row: any) => row.eachCell((cell: any) => { t += String(typeof cell.value === "object" && cell.value && "formula" in cell.value ? "" : cell.value ?? "") + "\n"; })); return t; };
      const lineCell = (label: string, col: string) => { let at = ""; calcWs.eachRow((row: any) => { if (String(row.getCell(1).value ?? "").includes(label)) at = `${col}${row.number}`; }); return at ? calcWs.getCell(at).value : undefined; };
      if (f.key === "mc_weighted_deming" || f.key === "mc_passing_bablok") {
        const label = f.key === "mc_weighted_deming" ? "(Weighted Deming)" : "(Passing-Bablok)";
        const slope = lineCell(label, "C"), lo = lineCell(label, "J"), ols = lineCell("(OLS)", "C");
        const row = (results as any).regression?.[`Made-up Analyzer B vs. Primary ${label}`];
        check(`4. ${f.key}: the line's slope and interval are VeritaCheck's values, not formulas; the OLS line beside it is a formula`,
          typeof slope === "number" && Math.abs((slope as number) - row.slope) < 1e-12 && typeof lo === "number" && !!ols && typeof ols === "object" && "formula" in (ols as any));
        check(`4. ${f.key}: a note names the method and says it has no closed-form formula`, new RegExp(`${label.slice(1, -1)} has no closed-form Excel formula`).test(textOf()));
      }
      if (f.key === "precision_advanced") {
        const t = textOf();
        let componentFormulas = 0;
        calcWs.eachRow((row: any) => { if (row.number > 0) row.eachCell((cell: any) => { if (cell.value && typeof cell.value === "object" && "formula" in cell.value && /Within-run|Between/.test(String(calcWs.getCell(`A${row.number}`).value))) componentFormulas++; }); });
        check("4. precision_advanced: the nested ANOVA components are values with the method named, never formulas",
          /nested analysis of variance/.test(t) && componentFormulas === 0 && results.levelResults.every((l: any) => Number.isFinite(l.withinRunSD)));
      }
    }
    const allTypes = ["cal_ver", "cal_ver_correlation", "method_comparison", "precision", "lot_to_lot", "pt_coag", "qc_range", "multi_analyte_coag", "ref_interval", "sensitivity", "carryover", "accuracy_bias", "linearity", "reportable_range", "manual_diff", "heparin_range"];
    check(`3. every study type was exported and checked (${typesSeen.size} types, ${totalFormulas} formulas)`, allTypes.every((t) => typesSeen.has(t)), allTypes.filter((t) => !typesSeen.has(t)).join(","));

    // ── 6. The Word report ──
    const { studyReportHtml, getBrowser } = await import("../../server/pdfReport");
    const { prepareStudyAsPrinted } = await import("../../server/studyExports");
    const { setPdfContent } = await import("../../server/pdfContent");
    const squash = (t: string) => t.replace(/\s+/g, "");
    const docxText = (xml: string) => Array.from(xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>/g)).map((m) => (m[1] ?? " ")).join("")
      .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
    const browser = await getBrowser();
    for (const f of fixtures) {
      const id = ids[f.key];
      if (!id) continue;
      const got = await download(`${L}/studies/${id}/export.docx`, A.token, A.labId);
      const okHead = got.status === 200 && /wordprocessingml/.test(got.type) && new RegExp(`study${id}_exported_\\d{8}-\\d{4}\\.docx`).test(got.disposition);
      check(`6. ${f.key}: the owner downloads the Word report, named with the study id and export time`, okHead, `${got.status} ${got.type} ${got.disposition} ${got.buf.toString().slice(0, 200)}`);
      if (!okHead) continue;
      if (SAMPLES) fs.writeFileSync(path.join(SAMPLES, (/filename="([^"]+)"/.exec(got.disposition) || [])[1] || `${f.key}.docx`), got.buf);
      const zip = await JSZip.loadAsync(got.buf);
      const docXml = await zip.file("word/document.xml").async("string");
      const headers = await Promise.all(Object.keys(zip.files).filter((n) => /^word\/header\d*\.xml$/.test(n)).map((n) => zip.file(n).async("string")));
      const body = docxText(docXml), head = headers.map(docxText).join("\n");
      const firstPara = docxText((/<w:body>([\s\S]*?)<\/w:p>/.exec(docXml) || [])[1] || "");
      check(`6. ${f.key}: headed "Exported copy. The signed record is the PDF in VeritaCheck." on the first line and on every page, with the study id and export time`,
        firstPara.startsWith("Exported copy. The signed record is the PDF in VeritaCheck.") && head.includes("Exported copy. The signed record is the PDF in VeritaCheck.")
          && new RegExp(`Study ${id}\\. Exported \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}`).test(head) && new RegExp(`Study ${id}\\. Exported`).test(body), `${firstPara.slice(0, 80)} | ${head.slice(0, 160)}`);
      // The PDF's own HTML for this study, as the PDF route prepares it, laid out by the same browser.
      const study = (await call("GET", `${L}/studies/${id}`, undefined, A.token, A.labId)).body;
      const results = computeStudyResults(study);
      study._labName = LAB.lab_name;
      const { preferredStandards } = prepareStudyAsPrinted(study, { lab_id: A.labId, user_id: A.userId }, { id: A.labId });
      const html = studyReportHtml(study, results, LAB.clia_number, preferredStandards as any);
      const page = await browser.newPage();
      let pdfText = "", charts = 0;
      try {
        await page.setViewport({ width: 703, height: 1000 });
        await page.emulateMediaType("print");
        await setPdfContent(page, html);
        charts = await page.evaluate(() => Array.from(document.querySelectorAll("svg")).filter((s) => { const r = s.getBoundingClientRect(); return r.width >= 18 && getComputedStyle(s).display !== "none"; }).length);
        // A chart's axis words are part of its picture, so the text compared is the page's text outside the charts.
        pdfText = await page.evaluate(() => { document.querySelectorAll("svg").forEach((s) => { if (s.getBoundingClientRect().width >= 18) (s as any).style.display = "none"; }); return document.body.innerText; });
      } finally { await page.close(); }
      // The PDF's DRAFT watermark is the Word copy's page header ("DRAFT, not signed."); the PDF's small check and cross
      // icons (drawn, so not in the page's text) are the characters ✓ and ✗ in the Word copy.
      const flat = squash((body + head).replace(/[✓✗]/g, ""));
      const lines = pdfText.split("\n").map((l) => l.trim()).filter((l) => squash(l).length > 0);
      const missingLines = lines.filter((l) => !flat.includes(squash(l)));
      check(`6. ${f.key}: the same content as the PDF: all ${lines.length} lines of the PDF's text are in the Word copy`, lines.length > 10 && missingLines.length === 0, missingLines.slice(0, 5).join(" | "));
      const media = Object.keys(zip.files).filter((n) => /^word\/media\//.test(n)).length;
      check(`6. ${f.key}: each chart the PDF draws is a picture in the Word copy (${charts} charts, ${media} pictures)`, media >= charts, `${media} pictures for ${charts} charts`);
      const sigLines = (t: string) => (t.match(/Signature/g) || []).length;
      check(`6. ${f.key}: no new signature line: "Signature" appears as often as in the PDF`, sigLines(body) === sigLines(pdfText), `${sigLines(body)} vs ${sigLines(pdfText)}`);
    }
    const dAnon = await download(`${L}/studies/${ids.cal_ver}/export.docx`);
    const dOther = await download(`${L}/studies/${ids.cal_ver}/export.docx`, B.token, B.labId);
    const dSupport = await download(`${L}/studies/${ids.cal_ver}/export.docx`, support.token, A.labId);
    check("6. the Word report has the PDF's access: signed out 401, another lab's owner 403, Veritas support 200", dAnon.status === 401 && dOther.status === 403 && dSupport.status === 200, `${dAnon.status} ${dOther.status} ${dSupport.status}`);

    // ── 5. Access ──
    const p = `${L}/studies/${ids.cal_ver}/export.xlsx`;
    const anon = await download(p);
    const otherOwner = await download(p, B.token, B.labId);
    const bStudy = await call("POST", `/api/labs/${B.labId}/studies`, fixtures[0].body, B.token, B.labId);
    const crossId = await download(`${L}/studies/${bStudy.body.id}/export.xlsx`, A.token, A.labId);
    check("5. signed out 401, another lab's owner 403, another lab's study under this lab 404", anon.status === 401 && otherOwner.status === 403 && crossId.status === 404,
      `${anon.status} ${otherOwner.status} ${crossId.status}`);
    const asViewer = await download(p, viewer.token, A.labId), asStaff = await download(p, staff.token, A.labId);
    check("5. a view-only seat and a Staff login, who can open the study and print its PDF, can export it", asViewer.status === 200 && asStaff.status === 200, `${asViewer.status} ${asStaff.status}`);
    const actBefore = (sqlite.prepare("SELECT COUNT(*) AS n FROM vls_support_activity").get() as any)?.n ?? 0;
    const asSupport = await download(p, support.token, A.labId);
    const actAfter = (sqlite.prepare("SELECT COUNT(*) AS n FROM vls_support_activity").get() as any)?.n ?? 0;
    check("5. Veritas support follows the PDF's rule: it may export (read only; nothing is written)", asSupport.status === 200 && actAfter === actBefore, `${asSupport.status} ${actBefore}->${actAfter}`);
    sqlite.prepare("UPDATE labs SET vls_support_access = 0 WHERE id = ?").run(A.labId);
    const supportOff = await download(p, support.token, A.labId);
    sqlite.prepare("UPDATE labs SET vls_support_access = 1 WHERE id = ?").run(A.labId);
    check("5. ... and not once the lab turns Veritas support access off", supportOff.status === 403, String(supportOff.status));
    const notEval = await call("POST", `${L}/studies`, { ...fixtures.find((x) => x.key === "mc_ols")!.body, testName: "Made-up mismatch", instruments: JSON.stringify(["Made-up Other X", "Made-up Other Y"]) }, A.token, A.labId);
    const ne = await download(`${L}/studies/${notEval.body.id}/export.xlsx`, A.token, A.labId);
    check("5. a study whose analyzers have no values in its data is refused, as its PDF is", ne.status === 400 && /Not evaluable/.test(ne.buf.toString()), `${ne.status} ${ne.buf.toString().slice(0, 160)}`);
  } catch (err: any) {
    check("unexpected error", false, err?.stack || String(err));
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
}

main();
