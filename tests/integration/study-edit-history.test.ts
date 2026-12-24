// tests/integration/study-edit-history.test.ts
//
// STANDING integration test for B33 (2026-12-07): every edit to a VeritaCheck study before signing listed one by one, and
// semi-quantitative agreement limits under the laboratory's acceptance criteria lock (server/studyEditHistory.ts,
// server/studyChangeHistory.ts, server/labAcceptanceCriteria.ts, shared/labAcceptanceCriteria.ts). Boots the REAL routes on a
// throwaway SQLite DB (made-up labs, people and values only) and proves:
//   1. Before: a study saved before this release carries the release moment (studies.edits_listed_from) and its history says
//      "Edits before <date> were not recorded one by one."; a study made now carries none.
//   2. Each save before signing is one entry: every field and data point it changed (by row and column), old and new value, who
//      and when; a save that changes nothing writes nothing; the measuring range, the censoring policy and a point put back are
//      edits too; an exclusion is listed once, from the point itself.
//   3. A save that brings in a file import lists its data as one change ("imported 120 rows from file X"); a typed save of more
//      than 100 values is one change too.
//   4. The PDF (its HTML, and the PDF route for its own lab only), the Word copy and the Excel report carry the same list, and the
//      pre-release sentence.
//   5. A signed study refuses edits as before (409 on every edit route) and nothing more is recorded.
//   6. Semi-quantitative limits: every analyte is preloaded with the study's own 80% within ±1 grade; locked, a new study takes the
//      laboratory's value; only the owner or an admin sets another for a study, with a reason printed on the report; a laboratory
//      value of its own holds; criteria freeze at signing; an existing study's own value is kept on a re-save. View-only, Staff,
//      another lab and Veritas support are refused.
//   7. The study page's history read: members of the study's lab (as its PDF); not another lab, not signed out.
// Run: npm run test:study-edit-history (Git Bash on Windows: env DB_PATH=... npx tsx tests/integration/study-edit-history.test.ts).
// STUDY_EDIT_HISTORY_SAMPLES=<folder> also saves a PDF, Word and Excel report with the edit list there.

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

const AN = "Made-up Analyzer";
const A2 = "Made-up Analyzer B";
const grid = (pairs: Array<[number, number]>, extra: (i: number) => Record<string, unknown> = () => ({})) =>
  pairs.map(([e, v], i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [AN]: v }, ...extra(i) }));
const semi = (threshold: number | null, pairs: Array<[string, string]> = [["Negative", "Negative"], ["Trace", "Trace"], ["1+", "1+"], ["2+", "2+"], ["3+", "3+"], ["1+", "2+"], ["Trace", "Negative"], ["2+", "2+"], ["Negative", "Negative"], ["3+", "2+"]]) => JSON.stringify({
  assayType: "semi_quantitative", gradeScale: ["Negative", "Trace", "1+", "2+", "3+"], ...(threshold == null ? {} : { passThreshold: threshold }),
  points: pairs.map(([e, c], i) => ({ level: i + 1, expectedValue: null, instrumentValues: {}, expectedCategory: e, instrumentCategories: { [A2]: c } })),
});

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { computeStudyResults } = await import("../../client/src/lib/studyResults");
  const { studyReportHtml } = await import("../../server/pdfReport");
  const { prepareStudyAsPrinted } = await import("../../server/studyExports");
  const { CLIA_PRESETS } = await import("../../shared/cliaPresets");
  const ExcelJS = (await import("exceljs")).default as any;
  const JSZip = (await import("jszip")).default as any;
  const { PDFDocument } = await import("pdf-lib");
  const sqlite = (db as any).$client;
  const SAMPLES = process.env.STUDY_EDIT_HISTORY_SAMPLES || "";
  if (SAMPLES) fs.mkdirSync(SAMPLES, { recursive: true });

  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const ADMIN = process.env.ADMIN_SECRET!;
  const PW = ["Hist", "ory", "33!"].join("-");
  const now = new Date().toISOString();
  const stamp = Date.now();
  const call = async (method: string, p: string, body?: unknown, token?: string, lab?: number) => {
    const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  const download = async (p: string, token?: string, lab?: number) => {
    const r = await fetch(base + p, { headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) } });
    return { status: r.status, buf: Buffer.from(await r.arrayBuffer()) };
  };
  const mkLab = async (tag: string) => {
    const email = `seh-${tag}-${stamp}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name: `Owner ${tag.toUpperCase()}`, hipaa_acknowledged: true });
    const prov = await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: `Made-up History Lab ${tag.toUpperCase()}`, plan: "hospital" });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
    return { email, token: (await call("POST", "/api/auth/login", { email, password: PW })).body.token as string, labId: prov.body.labId as number, userId };
  };
  const addPerson = async (lab: { labId: number; userId: number }, tag: string, kind: "admin" | "editor" | "viewer" | "staff" | "member", name: string) => {
    const email = `seh-${tag}-${stamp}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, 'active', 1, ?, ?, ?)")
      .run(lab.labId, userId, kind === "admin" ? "admin" : "staff", now, now, now);
    sqlite.prepare("UPDATE users SET lab_id = ? WHERE id = ?").run(lab.labId, userId);
    if (kind === "staff") {
      const sl = (sqlite.prepare("SELECT id FROM staff_labs WHERE tier2_lab_id = ?").get(lab.labId) as any)?.id
        ?? Number(sqlite.prepare("INSERT INTO staff_labs (user_id, lab_name, clia_number, tier2_lab_id, created_at, updated_at) VALUES (?, 'Made-up', '99D0000003', ?, ?, ?)").run(lab.userId, lab.labId, now, now).lastInsertRowid);
      const emp = Number(sqlite.prepare("INSERT INTO staff_employees (lab_id, tier2_lab_id, user_id, last_name, first_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'Made', 'active', ?, ?)").run(sl, lab.labId, lab.userId, tag, now, now).lastInsertRowid);
      sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, status, seat_type, lab_id, staff_employee_id, permissions, invited_at, accepted_at) VALUES (?, ?, ?, 'active', 'staff_portal', ?, ?, '{"mode":"view_all"}', ?, ?)`).run(lab.userId, email, userId, lab.labId, emp, now, now);
    } else if (kind === "editor" || kind === "viewer") {
      sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, 'active')`)
        .run(lab.userId, email, userId, now, now, kind === "editor" ? '{"mode":"edit_all"}' : '{"mode":"view_all"}', `seh-${tag}-${stamp}`, lab.labId);
    }
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
    return { email, userId, name, token: (await call("POST", "/api/auth/login", { email, password: PW })).body.token as string };
  };
  const CREAT = CLIA_PRESETS.find((p: any) => p.label.split(" (")[0] === "Creatinine") as any;
  const calVerBody = (o: { testName?: string; dataPoints?: unknown; draft?: boolean; value?: number; label?: string | null; extra?: Record<string, unknown> } = {}) => ({
    testName: o.testName ?? "Creatinine", instrument: AN, analyst: "Made Up", date: "2026-11-30", studyType: "cal_ver", instruments: JSON.stringify([AN]),
    cliaAllowableError: o.value ?? CREAT.value, teaIsPercentage: 1, teaUnit: "%", cliaAbsoluteFloor: CREAT.absoluteFloor, cliaAbsoluteUnit: CREAT.absoluteUnit,
    cliaPresetLabel: o.label === undefined ? CREAT.label : o.label,
    dataPoints: JSON.stringify(o.dataPoints ?? grid([[0.8, 0.85], [2.0, 2.18], [6.0, 6.3]])), status: o.draft ? "draft" : "pass", createdAt: new Date().toISOString(), ...(o.extra ?? {}),
  });
  const semiBody = (testName: string, threshold: number | null, extra: Record<string, unknown> = {}) => ({
    testName, instrument: A2, analyst: "Made Up", date: "2026-11-30", studyType: "method_comparison", instruments: JSON.stringify([AN, A2]),
    cliaAllowableError: 0.1, teaIsPercentage: 1, teaUnit: "%", cliaAbsoluteFloor: null, cliaAbsoluteUnit: null, cliaPresetLabel: "Lab-defined",
    dataPoints: semi(threshold), status: "pass", createdAt: new Date().toISOString(), ...extra,
  });
  const editRows = (id: number) => sqlite.prepare("SELECT * FROM audit_log WHERE entity_type = 'study_edit' AND entity_id = ? ORDER BY id").all(String(id)) as any[];
  const changesOf = (a: any) => (JSON.parse(a.after_json || "{}").changes || []) as Array<{ what: string; before: string; after: string }>;
  const has = (list: Array<{ what: string; before: string; after: string }>, what: string, before: string | RegExp, after: string | RegExp) =>
    list.some((c) => c.what === what && (typeof before === "string" ? c.before === before : before.test(c.before)) && (typeof after === "string" ? c.after === after : after.test(c.after)));
  const docxText = (xml: string) => Array.from(xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>/g)).map((m) => (m[1] ?? " ")).join("")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  const reportHtml = (study: any, labId: number) => { const s = { ...study }; prepareStudyAsPrinted(s, { lab_id: labId }, { id: labId }); return studyReportHtml(s, computeStudyResults(s), "99D0000001"); };

  try {
    const A = await mkLab("a"), B = await mkLab("b");
    sqlite.prepare("UPDATE labs SET is_demo = 0, clia_number = ? WHERE id = ?").run("99D0000001", A.labId);
    sqlite.prepare("UPDATE labs SET is_demo = 0, clia_number = ? WHERE id = ?").run("99D0000009", B.labId);
    sqlite.prepare("UPDATE labs SET medical_director_email = ?, medical_director_name = 'Owner A' WHERE id = ?").run(A.email, A.labId);
    const L = `/api/labs/${A.labId}`;
    const admin = await addPerson(A, "admin", "admin", "Ada Admin");
    const editor = await addPerson(A, "editor", "editor", "Edie Editor");
    const viewer = await addPerson(A, "viewer", "viewer", "Vic Viewer");
    const staff = await addPerson(A, "staff", "staff", "Stan Stafford");
    const support = await addPerson(B, "support", "member", "Sam Support");
    sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id = ?").run(support.userId);
    check("0. two made-up labs and six people", A.labId > 0 && B.labId > 0 && [admin, editor, viewer, staff, support].every((p) => !!p.token));

    // ── 1. Before ──
    const cols = (sqlite.prepare("PRAGMA table_info(studies)").all() as any[]).map((c) => c.name);
    const P = Number((await call("POST", `${L}/studies`, calVerBody({ testName: "Creatinine", draft: true }), A.token, A.labId)).body.id);
    check("1. the release stamp column exists, and a study made now carries none (every edit since it was made is listed)",
      cols.includes("edits_listed_from") && (sqlite.prepare("SELECT edits_listed_from FROM studies WHERE id = ?").get(P) as any).edits_listed_from == null);
    // A study saved before this release: the migration stamped every existing row with the moment the column was added.
    sqlite.prepare("UPDATE studies SET edits_listed_from = '2026-12-01T15:00:00.000Z' WHERE id = ?").run(P);
    const pHist = await call("GET", `${L}/studies/${P}/history`, undefined, A.token, A.labId);
    check("1. before: a study saved before this release lists no edit, and says edits before the release were not recorded one by one",
      pHist.status === 200 && pHist.body.not_listed_before === "Edits before 2026-12-01 were not recorded one by one." && !pHist.body.entries.some((e: any) => /^Edited before signing/.test(e.what)),
      JSON.stringify(pHist.body).slice(0, 400));

    // ── 2. Each save before signing, one by one ──
    const S = Number((await call("POST", `${L}/studies`, calVerBody({ draft: true }), editor.token, A.labId)).body.id);
    check("2. (setup) the editor saves a draft", S > 0 && editRows(S).length === 0, `${S}`);
    const edited = grid([[0.8, 0.85], [2.0, 2.25], [6.0, 6.3]], (i) => (i === 2 ? { excluded: true, exclusion_reason: "Made-up: short sample" } : {}));
    const put1 = await call("PUT", `${L}/studies/${S}`, calVerBody({ draft: true, dataPoints: edited, value: 0.08, label: "Lab-defined", extra: { analyst: "Made Up Two", date: "2026-12-01" } }), editor.token, A.labId);
    const r1 = editRows(S);
    const c1 = r1.length ? changesOf(r1[0]) : [];
    check("2. one save is one entry (one audit row)", put1.status === 200 && r1.length === 1, `${put1.status} ${r1.length} ${JSON.stringify(put1.body).slice(0, 200)}`);
    check("2. a data point by row and column, old and new value", has(c1, `Row 2, ${AN}`, "2.18", "2.25"), JSON.stringify(c1));
    check("2. an exclusion in the save, with its reason", has(c1, "Row 3, Excluded", "(blank)", "Yes") && has(c1, "Row 3, Exclusion reason", "(blank)", "Made-up: short sample"), JSON.stringify(c1));
    check("2. the criterion, the analyst and the date", has(c1, "Acceptance criterion", /^±10% or ±0\.2 mg\/dL \(greater\) \(Creatinine/, /^±8% or ±0\.2 mg\/dL \(greater\) \(Lab-defined\)$/) && has(c1, "Analyst", "Made Up", "Made Up Two") && has(c1, "Study date", "2026-11-30", "2026-12-01"), JSON.stringify(c1));
    check("2. nothing that didn't change is listed", !c1.some((c) => /^Row 1|^Test name|^Analyzer|^Result$/.test(c.what)), JSON.stringify(c1));
    const audit1 = r1[0];
    check("2. the audit row: who (the person, not the account owner), when, before and after", audit1?.user_id === editor.userId && audit1?.module === "veritacheck" && audit1?.action === "update" && !!audit1?.created_at);
    const put2 = await call("PUT", `${L}/studies/${S}`, calVerBody({ draft: true, dataPoints: edited, value: 0.08, label: "Lab-defined", extra: { analyst: "Made Up Two", date: "2026-12-01" } }), editor.token, A.labId);
    check("2. a save that changes nothing writes nothing", put2.status === 200 && editRows(S).length === 1, `${put2.status} ${editRows(S).length}`);
    const run = await call("PUT", `${L}/studies/${S}`, calVerBody({ dataPoints: edited, value: 0.08, label: "Lab-defined", extra: { analyst: "Made Up Two", date: "2026-12-01" } }), A.token, A.labId);
    const c2 = changesOf(editRows(S)[1] ?? {});
    check("2. Run Study: the result it left, by the owner", run.status === 200 && has(c2, "Result", "Draft", /^(PASS|FAIL)$/) && editRows(S)[1]?.user_id === A.userId, JSON.stringify(c2));
    const amr = await call("POST", `${L}/studies/${S}/amr`, { amr_low: 0.5, amr_high: 7, amr_units: "mg/dL" }, editor.token, A.labId);
    const cen = await call("POST", `${L}/studies/${S}/censoring-policy`, { policy: "substitute_lld" }, editor.token, A.labId);
    const rAll = editRows(S);
    check("2. the measuring range and the censoring policy are edits, one entry each", amr.status === 200 && cen.status === 200 && rAll.length === 4
      && has(changesOf(rAll[2]), "AMR low", "(blank)", "0.5") && has(changesOf(rAll[2]), "AMR high", "(blank)", "7") && has(changesOf(rAll[3]), "Censoring policy", "Exclude", "Substitute LLD"),
      JSON.stringify(rAll.map(changesOf)));
    let ex = await call("POST", `${L}/studies/${S}/points/0/exclude`, { reason: "Made-up: clotted" }, editor.token, A.labId);
    if (ex.status === 422) ex = await call("POST", `${L}/studies/${S}/points/0/exclude`, { reason: "Made-up: clotted", justification: "Made-up: accepted." }, editor.token, A.labId);
    const afterExclude = editRows(S).length;
    const inc = await call("POST", `${L}/studies/${S}/points/0/include`, {}, editor.token, A.labId);
    const cInc = changesOf(editRows(S)[afterExclude] ?? {});
    check("2. a point excluded is listed once (from the point); put back, it is an edit with the reason it had",
      ex.status === 200 && afterExclude === 4 && inc.status === 200 && editRows(S).length === 5 && has(cInc, "Row 1, Excluded", "Yes", "No") && has(cInc, "Row 1, Exclusion reason", "Made-up: clotted", "(blank)"),
      `${ex.status} ${afterExclude} ${inc.status} ${JSON.stringify(cInc)}`);
    const hist = await call("GET", `${L}/studies/${S}/history`, undefined, A.token, A.labId);
    const edits = (hist.body.entries || []).filter((e: any) => /^Edited before signing/.test(e.what));
    check("2. the history lists each save as one entry with its changes, who and when, oldest first",
      hist.status === 200 && edits.length === 5 && edits[0].who === "Edie Editor" && /^Edited before signing: \d+ changes$/.test(edits[0].what) && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} /.test(edits[0].when)
        && edits[1].who === "Owner A" && hist.body.entries[0].what === "Study created" && hist.body.not_listed_before === null
        && hist.body.entries.every((e: any, i: number, all: any[]) => i === 0 || all[i - 1].at <= e.at),
      JSON.stringify(hist.body.entries?.map((e: any) => `${e.what} | ${e.who}`)));

    // ── 3. An import is one entry ──
    const N = 120;
    const mcRows = (k: number) => Array.from({ length: N }, (_, i) => ({ level: i + 1, expectedValue: null, instrumentValues: { [AN]: 10 + i, [A2]: +(10 + i * k).toFixed(2) } }));
    const mcBody = (rows: unknown, extra: Record<string, unknown> = {}) => ({ ...calVerBody({ testName: "Made-up Glucose comparison", draft: true, dataPoints: rows, label: "Lab-defined", value: 0.1 }), studyType: "method_comparison", instruments: JSON.stringify([AN, A2]), ...extra });
    const M = Number((await call("POST", `${L}/studies`, mcBody([]), A.token, A.labId)).body.id);
    const imp = await call("PUT", `${L}/studies/${M}`, mcBody(mcRows(1.01), { fileImports: [{ fileName: "made-up-import.csv", importKind: "method_comparison", rowsRead: N, rowsImported: N, rowsLeftOut: 0 }] }), A.token, A.labId);
    const cImp = changesOf(editRows(M)[0] ?? {});
    check("3. a save with a file import is one entry, its data one change: imported 120 rows from file X",
      imp.status === 200 && editRows(M).length === 1 && cImp.filter((c) => c.what === "Data points").length === 1 && /^imported 120 rows from file "made-up-import\.csv"/.test(cImp.find((c) => c.what === "Data points")?.after || "") && !cImp.some((c) => /^Row \d/.test(c.what)),
      `${imp.status} ${JSON.stringify(cImp).slice(0, 400)}`);
    const typed = await call("PUT", `${L}/studies/${M}`, mcBody(mcRows(1.02)), A.token, A.labId);
    const cTyped = changesOf(editRows(M)[1] ?? {});
    check("3. a typed save of more than 100 values is one change, with the rows it is in",
      typed.status === 200 && cTyped.length === 1 && /^1\d\d values changed in rows \d+ to 120; a save of more than 100 values is listed as one change$/.test(cTyped[0]?.after || ""), JSON.stringify(cTyped));

    // ── 4. The PDF, the Word copy and the Excel report ──
    const sRead = (await call("GET", `${L}/studies/${S}`, undefined, A.token, A.labId)).body;
    const html = reportHtml(sRead, A.labId);
    const reviewAt = html.indexOf("Laboratory Director or Designee Review"), histAt = html.indexOf("Change History");
    check("4. the PDF's change history lists each save and its changes one by one, after the review block",
      reviewAt > 0 && histAt > reviewAt && /Edited before signing: \d+ changes/.test(html.slice(histAt)) && html.slice(histAt).includes(`Row 2, ${AN}</td>`) && /2\.18<\/td>[^]*?2\.25<\/td>/.test(html.slice(histAt)) && html.slice(histAt).includes("Edie Editor"));
    const pdfPages = async (study: any, token?: string, lab?: number) => {
      const r = await call("POST", "/api/generate-pdf", { study, results: computeStudyResults(study) }, token, lab);
      if (!r.body.token) return { pages: -1, buf: Buffer.alloc(0) };
      const pdf = await download(`/api/pdf/${r.body.token}`);
      return { pages: (await PDFDocument.load(pdf.buf)).getPageCount(), buf: pdf.buf };
    };
    const own = await pdfPages(sRead, A.token, A.labId), anon = await pdfPages(sRead), other = await pdfPages(sRead, B.token, B.labId);
    check("4. the PDF route prints it for the study's own lab, and not signed out or for another lab", own.pages > anon.pages && anon.pages > 0 && other.pages === anon.pages, `${own.pages} ${anon.pages} ${other.pages}`);
    const docx = await download(`${L}/studies/${S}/export.docx`, A.token, A.labId);
    const dText = docxText(await (await JSZip.loadAsync(docx.buf)).file("word/document.xml").async("string"));
    check("4. the Word copy carries the same list", docx.status === 200 && /Edited before signing: \d+ changes/.test(dText) && dText.includes(`Row 2, ${AN}`) && dText.includes("Made-up: short sample") && dText.includes("Substitute LLD"));
    const xlsx = await download(`${L}/studies/${S}/export.xlsx`, A.token, A.labId);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(xlsx.buf);
    const hs = wb.getWorksheet("Change history");
    const cells: string[] = [];
    hs?.eachRow((row: any) => row.eachCell((c: any) => cells.push(String(c.value ?? ""))));
    check("4. the Excel report has a Change history sheet with the same list, protected, About still first",
      xlsx.status === 200 && !!hs && wb.worksheets[0].name === "About" && cells.some((v) => /^Edited before signing: \d+ changes$/.test(v)) && cells.some((v) => v.trim() === `Row 2, ${AN}`) && cells.includes("2.18") && cells.includes("2.25") && !!(hs as any).sheetProtection,
      cells.slice(0, 12).join(" | "));
    const pRead = (await call("GET", `${L}/studies/${P}`, undefined, A.token, A.labId)).body;
    const pXlsx = await download(`${L}/studies/${P}/export.xlsx`, A.token, A.labId);
    const pWb = new ExcelJS.Workbook(); await pWb.xlsx.load(pXlsx.buf);
    const pCells: string[] = []; pWb.getWorksheet("Change history")?.eachRow((row: any) => row.eachCell((c: any) => pCells.push(String(c.value ?? ""))));
    check("4. a study saved before this release says so on the PDF and the Excel report",
      reportHtml(pRead, A.labId).includes("Edits before 2026-12-01 were not recorded one by one.") && pCells.includes("Edits before 2026-12-01 were not recorded one by one."));
    if (SAMPLES) {
      fs.writeFileSync(path.join(SAMPLES, `VeritaCheck_CalVer_study${S}_edit_history.pdf`), own.buf);
      fs.writeFileSync(path.join(SAMPLES, `VeritaCheck_CalVer_study${S}_edit_history.docx`), docx.buf);
      fs.writeFileSync(path.join(SAMPLES, `VeritaCheck_CalVer_study${S}_edit_history.xlsx`), xlsx.buf);
    }

    // ── 5. A signed study refuses edits as before ──
    const signS = await call("POST", `${L}/studies/${S}/finalize`, { signature: "Owner A", password: PW, decision: "accepted", acceptReason: "Made-up reason for the test: the director reviewed it." }, A.token, A.labId);
    const before5 = editRows(S).length;
    const refused = [
      await call("PUT", `${L}/studies/${S}`, calVerBody({ dataPoints: grid([[0.8, 0.9], [2.0, 2.25], [6.0, 6.3]]) }), A.token, A.labId),
      await call("POST", `${L}/studies/${S}/amr`, { amr_low: 1, amr_high: 9 }, A.token, A.labId),
      await call("POST", `${L}/studies/${S}/censoring-policy`, { policy: "exclude" }, A.token, A.labId),
      await call("POST", `${L}/studies/${S}/points/1/exclude`, { reason: "Made-up" }, A.token, A.labId),
      await call("POST", `${L}/studies/${S}/points/2/include`, {}, A.token, A.labId),
      await call("PUT", `/api/studies/${S}`, calVerBody({ dataPoints: grid([[0.8, 0.9], [2.0, 2.25], [6.0, 6.3]]) }), A.token, A.labId),
    ];
    const sHist = await call("GET", `${L}/studies/${S}/history`, undefined, A.token, A.labId);
    check("5. signed: every edit route refuses (409, the amendment path) and nothing more is recorded",
      signS.status === 200 && refused.every((r) => r.status === 409) && editRows(S).length === before5 && sHist.body.signed === true && sHist.body.entries.some((e: any) => e.what === "Signed"),
      `${signS.status} ${refused.map((r) => r.status).join(",")} ${before5}->${editRows(S).length}`);
    const amend = await call("POST", `${L}/studies/${S}/amend`, {}, A.token, A.labId);
    const AM = Number(amend.body.id);
    const amPut = await call("PUT", `${L}/studies/${AM}`, calVerBody({ draft: true, dataPoints: grid([[0.8, 0.86], [2.0, 2.25], [6.0, 6.3]], (i) => (i === 2 ? { excluded: true, exclusion_reason: "Made-up: short sample" } : {})), value: 0.08, label: "Lab-defined", extra: { analyst: "Made Up Two", date: "2026-12-01" } }), A.token, A.labId);
    check("5. an amendment keeps its path: its own edits before its signature are listed on it, not on the signed original",
      amend.status === 200 && amPut.status === 200 && has(changesOf(editRows(AM)[0] ?? {}), `Row 1, ${AN}`, "0.85", "0.86") && editRows(S).length === before5, `${amend.status} ${amPut.status} ${JSON.stringify(editRows(AM).map(changesOf))}`);

    // ── 6. Semi-quantitative limits under the lock ──
    const C = `${L}/veritacheck/acceptance-criteria`;
    const list = await call("GET", C, undefined, editor.token, A.labId);
    const forStudy = (testName: string, token = editor.token) => call("GET", `${C}/for-study?${new URLSearchParams({ testName, studyType: "method_comparison", assayType: "semi_quantitative" })}`, undefined, token, A.labId);
    const fsGlu = await forStudy("Glucose");
    check("6. preloaded: every analyte holds the study's own 80% within ±1 grade until the laboratory sets one",
      list.status === 200 && list.body.rows.every((r: any) => r.stored == null || r.stored.semiQuantWithinOnePct == null)
        && fsGlu.body.limit === "semiquant" && fsGlu.body.analyte === "Glucose" && fsGlu.body.value?.text === "80% within ±1 grade" && fsGlu.body.value?.studyDefault === true && Math.abs(fsGlu.body.value?.fraction - 0.8) < 1e-9,
      JSON.stringify(fsGlu.body));
    const OLD = Number((await call("POST", `${L}/studies`, semiBody("Glucose", 0.95), editor.token, A.labId)).body.id);
    const lock = await call("POST", `${C}/lock`, { locked: true }, A.token, A.labId);
    const okDefault = await call("POST", `${L}/studies`, semiBody("Glucose", 0.8), editor.token, A.labId);
    const okRow = sqlite.prepare("SELECT lab_criterion_analyte, criterion_override_reason FROM studies WHERE id = ?").get(okDefault.body.id) as any;
    check("6. locked: a new semi-quantitative study takes the laboratory's value (the default here) and saves", lock.status === 200 && okDefault.status === 200 && okRow?.lab_criterion_analyte === "Glucose" && !okRow?.criterion_override_reason, `${lock.status} ${okDefault.status} ${JSON.stringify(okRow)}`);
    const edOther = await call("POST", `${L}/studies`, semiBody("Glucose", 0.9), editor.token, A.labId);
    check("6. locked: an editor's other value is refused, naming the laboratory's", edOther.status === 403 && edOther.body.code === "CRITERIA_LOCKED" && /semi-quantitative agreement limit for Glucose: 80% within ±1 grade/.test(edOther.body.error), JSON.stringify(edOther.body));
    const noReason = await call("POST", `${L}/studies`, semiBody("Glucose", 0.9), A.token, A.labId);
    const withReason = await call("POST", `${L}/studies`, semiBody("Glucose", 0.9, { criterionOverrideReason: "Made-up: the manufacturer's claim is 90% within one grade." }), A.token, A.labId);
    const byAdmin = await call("POST", `${L}/studies`, semiBody("Glucose", 0.95, { criterionOverrideReason: "Made-up: a tighter internal goal." }), admin.token, A.labId);
    const ovr = sqlite.prepare("SELECT criterion_override_reason, criterion_override_lab_value, criterion_override_by_name FROM studies WHERE id = ?").get(withReason.body.id) as any;
    check("6. only the owner or an admin sets another value, and only with a reason (stored with who)",
      noReason.status === 400 && noReason.body.code === "OVERRIDE_REASON_REQUIRED" && withReason.status === 200 && byAdmin.status === 200
        && ovr?.criterion_override_reason === "Made-up: the manufacturer's claim is 90% within one grade." && /90% within ±1 grade instead of the laboratory's semi-quantitative agreement limit for Glucose: 80% within ±1 grade/.test(ovr?.criterion_override_lab_value) && ovr?.criterion_override_by_name === "Owner A",
      `${noReason.status} ${withReason.status} ${byAdmin.status} ${JSON.stringify(ovr)}`);
    const ovrHtml = reportHtml((await call("GET", `${L}/studies/${withReason.body.id}`, undefined, A.token, A.labId)).body, A.labId);
    check("6. the reason is printed on the report", ovrHtml.includes(`Reason: "Made-up: the manufacturer's claim is 90% within one grade."`) && ovrHtml.includes("90% within ±1 grade instead of the laboratory"), ovrHtml.slice(ovrHtml.indexOf("Acceptance Criterion"), ovrHtml.indexOf("Acceptance Criterion") + 400));
    const phi = await call("POST", `${L}/studies`, semiBody("Glucose", 0.9, { criterionOverrideReason: "Patient name: Made Up, DOB 01/02/1960" }), A.token, A.labId);
    check("6. a reason that looks like patient information is refused", phi.status === 400 && phi.body.code === "PHI_REFUSED", JSON.stringify(phi.body));
    // Refused: view-only, Staff, another lab, Veritas support.
    const vSave = await call("POST", `${L}/studies`, semiBody("Glucose", 0.8), viewer.token, A.labId);
    const stSave = await call("POST", `${L}/studies`, semiBody("Glucose", 0.8), staff.token, A.labId);
    const bSave = await call("PUT", `${L}/studies/${okDefault.body.id}`, semiBody("Glucose", 0.9), B.token, B.labId);
    const supSave = await call("PUT", `${L}/studies/${okDefault.body.id}`, semiBody("Glucose", 0.9, { criterionOverrideReason: "Made-up" }), support.token, A.labId);
    check("6. view-only, Staff, another lab's owner and Veritas support can't save a semi-quantitative study's other value",
      vSave.status === 403 && stSave.status === 403 && bSave.status === 403 && supSave.status === 403, `${vSave.status} ${stSave.status} ${bSave.status} ${supSave.status} ${JSON.stringify(supSave.body)}`);
    const setBy = async (token: string, lab = A.labId) => call("PUT", `/api/labs/${lab}/veritacheck/acceptance-criteria`, { analyte: "Glucose", semiQuantWithinOnePct: 90 }, token, lab);
    const listRefusals = [await setBy(editor.token), await setBy(viewer.token), await setBy(staff.token), await setBy(support.token), await call("PUT", C, { analyte: "Glucose", semiQuantWithinOnePct: 90 }, B.token, B.labId)];
    check("6. an editor, view-only, Staff, Veritas support and another lab's owner can't change the list's semi-quantitative limit",
      listRefusals.every((r) => r.status === 403), listRefusals.map((r) => `${r.status} ${r.body.code ?? ""}`).join(", "));
    const bad = await Promise.all([0, 101, "lots"].map((v) => call("PUT", C, { analyte: "Glucose", semiQuantWithinOnePct: v }, A.token, A.labId)));
    check("6. a semi-quantitative limit above 0 and at most 100 only", bad.every((r) => r.status === 400 && r.body.field === "semiQuantWithinOnePct"), bad.map((r) => r.status).join(","));
    // A laboratory value of its own, on an analyte the laboratory added for its urinalysis.
    const add = await call("PUT", C, { analyte: "Urine Ketones", add: true, semiQuantWithinOnePct: 90, source: "Made-up urinalysis procedure" }, admin.token, A.labId);
    const ket = add.body.settings?.rows?.find((r: any) => r.analyte === "Urine Ketones");
    const histRow = (add.body.settings?.history || []).find((h: any) => h.analyte === "Urine Ketones");
    const fsKet = await forStudy("Urine Ketones");
    check("6. an admin adds an analyte with its own limit; the list and its history show it", add.status === 200 && ket?.stored?.semiQuantWithinOnePct === 90 && /semi-quantitative 90% within ±1 grade/.test(histRow?.after || "")
      && fsKet.body.value?.text === "90% within ±1 grade" && fsKet.body.value?.studyDefault === false, JSON.stringify({ ket, histRow, v: fsKet.body.value }));
    const k90 = await call("POST", `${L}/studies`, semiBody("Urine Ketones", 0.9), editor.token, A.labId);
    const k80 = await call("POST", `${L}/studies`, semiBody("Urine Ketones", 0.8), editor.token, A.labId);
    const kNone = await call("POST", `${L}/studies`, semiBody("Urine Ketones", null), editor.token, A.labId);
    const used = (sqlite.prepare("SELECT lab_criterion_used FROM studies WHERE id = ?").get(k90.body.id) as any)?.lab_criterion_used;
    check("6. the laboratory's own value holds: 90% saves and records which limit it is; 80%, and no threshold (judged at 80%), are refused",
      k90.status === 200 && used === "The laboratory's semi-quantitative agreement limit for Urine Ketones: 90% within ±1 grade." && k80.status === 403 && kNone.status === 403, `${k90.status} ${used} ${k80.status} ${kNone.status}`);
    const kHtml = reportHtml((await call("GET", `${L}/studies/${k90.body.id}`, undefined, A.token, A.labId)).body, A.labId);
    check("6. the report states the limit the study used", kHtml.includes("The laboratory&#39;s semi-quantitative agreement limit for Urine Ketones: 90% within ±1 grade.") || kHtml.includes("The laboratory's semi-quantitative agreement limit for Urine Ketones: 90% within ±1 grade."));
    const keep = await call("PUT", `${L}/studies/${OLD}`, semiBody("Glucose", 0.95, { analyst: "Made Up Three" }), editor.token, A.labId);
    const oldRow = sqlite.prepare("SELECT data_points FROM studies WHERE id = ?").get(OLD) as any;
    check("6. a study saved before the lock keeps its own value on a re-save (studies never move)", keep.status === 200 && JSON.parse(oldRow.data_points).passThreshold === 0.95, `${keep.status} ${JSON.stringify(keep.body).slice(0, 200)}`);
    // Frozen at signing.
    const kId = Number(k90.body.id);
    const kBefore = sqlite.prepare("SELECT data_points, status FROM studies WHERE id = ?").get(kId) as any;
    const kSign = await call("POST", `${L}/studies/${kId}/finalize`, { signature: "Owner A", password: PW, decision: "accepted", acceptReason: "Made-up reason for the test: the director reviewed it." }, A.token, A.labId);
    const change = await call("PUT", C, { analyte: "Urine Ketones", semiQuantWithinOnePct: 95, source: "Made-up urinalysis procedure" }, A.token, A.labId);
    const kAfter = sqlite.prepare("SELECT data_points, status, lifecycle_state FROM studies WHERE id = ?").get(kId) as any;
    const kPut = await call("PUT", `${L}/studies/${kId}`, semiBody("Urine Ketones", 0.95), A.token, A.labId);
    check("6. criteria freeze at signing: the lab's later change leaves the signed study as signed, and it can't be edited",
      kSign.status === 200 && change.status === 200 && kAfter.lifecycle_state === "finalized" && kAfter.data_points === kBefore.data_points && kAfter.status === kBefore.status && kPut.status === 409,
      `${kSign.status} ${change.status} ${kPut.status}`);

    // ── 7. Who reads a study's history ──
    const hv = await call("GET", `${L}/studies/${S}/history`, undefined, viewer.token, A.labId);
    const hs2 = await call("GET", `${L}/studies/${S}/history`, undefined, staff.token, A.labId);
    const hb = await call("GET", `${L}/studies/${S}/history`, undefined, B.token, B.labId);
    const hbOwn = await call("GET", `/api/labs/${B.labId}/studies/${S}/history`, undefined, B.token, B.labId);
    const hAnon = await call("GET", `${L}/studies/${S}/history`);
    check("7. the history reads as the study and its PDF do: view-only and Staff 200; another lab 403 or 404; signed out 401",
      hv.status === 200 && hs2.status === 200 && hb.status === 403 && hbOwn.status === 404 && hAnon.status === 401, `${hv.status} ${hs2.status} ${hb.status} ${hbOwn.status} ${hAnon.status}`);
  } catch (err: any) {
    check("unexpected error", false, err?.stack || String(err));
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
}

main();
