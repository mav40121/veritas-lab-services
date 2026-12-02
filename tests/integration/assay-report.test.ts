// tests/integration/assay-report.test.ts
//
// STANDING integration test for B14f part 2: one VeritaCheck report for one assay (server/veritacheckAssayReport.ts,
// /api/labs/:labId/veritacheck/assay-report/*). Boots the REAL routes on a throwaway SQLite DB (made-up labs, people and values only)
// and proves:
//   1. The laboratory's analytes and an analyte's studies across its instruments: only this lab's, only studies with a result (a
//      draft or archived study isn't listed), each with its result worked out as its own report works it out and signed or not; a
//      study that can't be evaluated is listed with its reason.
//   2. The PDF holds exactly the chosen studies: a summary (study type, test, instrument, date, result, signed or not) and then each
//      chosen study's own report, page for page as "Download all records" builds it; an unchosen study is nowhere in it. No new
//      signature line: the review blocks are the reports' own, and the summary has none.
//   3. Refusals: a study of another laboratory (404, nothing printed), a draft or archived study, a study of another analyte, one
//      that can't be evaluated, no studies, too many, no analyte.
//   4. Reach is the study PDF's: for an editor, a view-only seat, a Staff login, Veritas support (lab allows it, and lab turned it
//      off), another lab's owner and nobody signed in, the assay report answers as GET /api/labs/:labId/studies/:id does. It writes
//      no study and no audit row.
// PDF words are read with PyMuPDF (python -E). PDF_OUT=<dir> keeps the sample report.
// Run: npm run test:assay-report

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}
const flat = (s: string) => s.replace(/\s+/g, " ").trim();

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { buildStudyPdf, studyRowToClient } = await import("../../server/studyPdf");
  const { computeStudyResults } = await import("../../client/src/lib/studyResults");
  const { ASSAY_REPORT_MAX } = await import("../../server/veritacheckAssayReport");
  const sqlite = (db as any).$client;

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "assay-report-"));
  const keep = process.env.PDF_OUT || "";
  if (keep) fs.mkdirSync(keep, { recursive: true });
  const pdfPages = (buf: Buffer | Uint8Array, name: string, sample = false): string[] => {
    const file = path.join(work, name);
    fs.writeFileSync(file, buf);
    if (keep && sample) fs.copyFileSync(file, path.join(keep, name));
    const out = execFileSync("python", ["-E", "-c",
      "import sys, json, fitz\nsys.stdout.reconfigure(encoding='utf-8')\nprint(json.dumps([p.get_text() for p in fitz.open(sys.argv[1])]))", file], { maxBuffer: 64 * 1024 * 1024 }).toString("utf-8");
    return (JSON.parse(out) as string[]).map(flat);
  };

  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const ADMIN = process.env.ADMIN_SECRET!;
  const PW = ["Ass", "ay", "77!"].join("-");
  const now = new Date().toISOString();
  const stamp = Date.now();
  const call = async (method: string, p: string, body?: unknown, token?: string, lab?: number) => {
    const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const buf = Buffer.from(await r.arrayBuffer());
    let json: any = {};
    try { json = JSON.parse(buf.toString("utf-8")); } catch { /* a PDF */ }
    return { status: r.status, type: r.headers.get("content-type") || "", disposition: r.headers.get("content-disposition") || "", buf, body: json };
  };
  const mkLab = async (tag: string) => {
    const email = `ar-${tag}-${stamp}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name: `Owner ${tag.toUpperCase()}`, hipaa_acknowledged: true });
    const prov = await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: `Assay Lab ${tag.toUpperCase()}`, plan: "hospital" });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
    return { email, token: (await call("POST", "/api/auth/login", { email, password: PW })).body.token as string, labId: prov.body.labId as number, userId };
  };
  const addPerson = async (lab: { labId: number; userId: number }, tag: string, kind: "editor" | "viewer" | "staff" | "member", name: string) => {
    const email = `ar-${tag}-${stamp}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', 'active', 1, ?, ?, ?)").run(lab.labId, userId, now, now, now);
    sqlite.prepare("UPDATE users SET lab_id = ? WHERE id = ?").run(lab.labId, userId);
    if (kind === "staff") {
      const sl = Number(sqlite.prepare("INSERT INTO staff_labs (user_id, lab_name, clia_number, tier2_lab_id, created_at, updated_at) VALUES (?, 'Made-up', '99D0000002', ?, ?, ?)").run(lab.userId, lab.labId, now, now).lastInsertRowid);
      const emp = Number(sqlite.prepare("INSERT INTO staff_employees (lab_id, tier2_lab_id, user_id, last_name, first_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'Made', 'active', ?, ?)").run(sl, lab.labId, lab.userId, tag, now, now).lastInsertRowid);
      sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, status, seat_type, lab_id, staff_employee_id, permissions, invited_at, accepted_at) VALUES (?, ?, ?, 'active', 'staff_portal', ?, ?, '{"mode":"view_all"}', ?, ?)`).run(lab.userId, email, userId, lab.labId, emp, now, now);
    } else if (kind === "editor" || kind === "viewer") {
      sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`)
        .run(lab.userId, email, userId, now, now, kind === "editor" ? '{"mode":"edit_all"}' : '{"mode":"view_all"}', `ar-${tag}-${stamp}`, lab.labId, kind === "editor" ? "active" : "view_only");
    }
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
    return { userId, name, token: (await call("POST", "/api/auth/login", { email, password: PW })).body.token as string };
  };
  // Made-up calibration verification and correlation studies.
  const calVer = (testName: string, analyzer: string, date: string, pairs: Array<[number, number]>, extra: any = {}) => ({
    testName, instrument: analyzer, analyst: "Made Up", date, studyType: "cal_ver", instruments: JSON.stringify([analyzer]),
    cliaAllowableError: 0.1, teaIsPercentage: 1, teaUnit: "%", cliaAbsoluteFloor: null, cliaAbsoluteUnit: null, cliaPresetLabel: "Lab-defined",
    dataPoints: JSON.stringify(pairs.map(([e, v], i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [analyzer]: v } }))), status: "pass", createdAt: now, ...extra,
  });
  const corr = (testName: string, a: string, b: string, date: string) => ({
    testName, instrument: `${a}, ${b}`, analyst: "Made Up", date, studyType: "method_comparison", instruments: JSON.stringify([a, b]),
    cliaAllowableError: 0.1, teaIsPercentage: 1, teaUnit: "%", cliaPresetLabel: "Lab-defined",
    dataPoints: JSON.stringify([[70, 71], [95, 94], [130, 132], [180, 178], [250, 252], [320, 318]].map(([x, y], i) => ({ level: i + 1, expectedValue: null, instrumentValues: { [a]: x, [b]: y } }))), status: "pass", createdAt: now,
  });
  const save = async (lab: { labId: number; token: string }, body: any) => {
    const r = await call("POST", `/api/labs/${lab.labId}/studies`, body, lab.token, lab.labId);
    return Number(r.body.id);
  };

  try {
    const A = await mkLab("a"), B = await mkLab("b");
    sqlite.prepare("UPDATE labs SET is_demo = 0, clia_number = ? WHERE id = ?").run("99D7700002", A.labId);
    sqlite.prepare("UPDATE labs SET is_demo = 0 WHERE id = ?").run(B.labId);
    const editor = await addPerson(A, "editor", "editor", "Edie Editor");
    const viewer = await addPerson(A, "viewer", "viewer", "Vic Viewer");
    const staff = await addPerson(A, "staff", "staff", "Stan Stafford");
    const support = await addPerson(B, "support", "member", "Sam Support");
    sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id = ?").run(support.userId);

    const g1 = await save(A, calVer("Glucose", "Analyzer One", "2026-11-02", [[50, 51], [150, 149], [400, 404]]));
    const g2 = await save(A, calVer("Glucose", "Analyzer Two", "2026-11-10", [[50, 62], [150, 175], [400, 470]]));
    const g3 = await save(A, corr("Glucose", "Analyzer One", "Analyzer Two", "2026-11-20"));
    const gDraft = await save(A, calVer("Glucose", "Analyzer One", "2026-11-25", [[50, 51]], { status: "draft" }));
    const gArch = await save(A, calVer("Glucose", "Analyzer One", "2026-10-01", [[50, 51], [150, 150], [400, 401]]));
    const gBad = await save(A, corr("Glucose", "Analyzer Nine", "Analyzer Ten", "2026-11-26"));
    const na = await save(A, calVer("Sodium", "Analyzer One", "2026-11-03", [[120, 121], [140, 140], [160, 161]]));
    const bG = await save(B, calVer("Glucose", "Analyzer B1", "2026-11-04", [[50, 50], [150, 151], [400, 399]]));
    check("0. made-up studies saved: three Glucose with a result on two analyzers, a draft, an archived one, Sodium, and Glucose in another lab",
      [g1, g2, g3, gDraft, gArch, gBad, na, bG].every((n) => n > 0), JSON.stringify([g1, g2, g3, gDraft, gArch, gBad, na, bG]));
    sqlite.prepare("UPDATE studies SET archived_at = ?, archive_reason = 'Made-up superseded' WHERE id = ?").run(now, gArch);
    // gBad's analyzer list no longer matches its data (BUG-085): no verdict.
    sqlite.prepare("UPDATE studies SET instruments = ?, instrument = 'Analyzer Eleven, Analyzer Twelve' WHERE id = ?").run(JSON.stringify(["Analyzer Eleven", "Analyzer Twelve"]), gBad);
    // g1 signed (a made-up signature on the scratch database).
    sqlite.prepare("UPDATE studies SET lifecycle_state = 'finalized', finalized_at = '2026-11-03T15:00:00.000Z', finalized_signature = 'Made Up Director', finalized_by_user_id = ?, finalized_decision = 'accepted', signed_with = 'password' WHERE id = ?").run(A.userId, g1);
    const row = (id: number) => sqlite.prepare("SELECT * FROM studies WHERE id = ?").get(id);
    const results = (id: number) => computeStudyResults(studyRowToClient(row(id))) as any;
    const L = `/api/labs/${A.labId}/veritacheck/assay-report`;
    const before = { studies: (sqlite.prepare("SELECT COUNT(*) AS n FROM studies").get() as any).n, audit: (sqlite.prepare("SELECT COUNT(*) AS n FROM audit_log").get() as any).n, rows: JSON.stringify([g1, g2, g3].map(row)) };

    // ── 1. Analytes and studies ──
    const an = await call("GET", `${L}/analytes`, undefined, A.token);
    const glu = an.body.analytes?.find((x: any) => x.analyte === "Glucose"), sod = an.body.analytes?.find((x: any) => x.analyte === "Sodium");
    check("1. the lab's analytes: Glucose with its 4 listed studies on 4 analyzers (One, Two, Eleven, Twelve), Sodium with 1 on 1; another lab's not counted",
      an.status === 200 && glu?.studies === 4 && glu?.instruments === 4 && sod?.studies === 1 && sod?.instruments === 1 && an.body.analytes.length === 2, JSON.stringify(an.body));
    const st = await call("GET", `${L}/studies?analyte=Glucose`, undefined, A.token);
    const ids = (st.body.studies || []).map((s: any) => s.id);
    check("1. Glucose's studies across its analyzers, oldest first; not the draft, the archived one, Sodium or the other lab's", st.status === 200 && JSON.stringify(ids) === JSON.stringify([g1, g2, g3, gBad]), JSON.stringify(ids));
    const line = (id: number) => st.body.studies.find((s: any) => s.id === id);
    check("1. each result is the one its own report works out (PASS, FAIL, PASS)", line(g1).result === (results(g1).overallPass ? "PASS" : "FAIL") && line(g2).result === (results(g2).overallPass ? "PASS" : "FAIL")
      && line(g3).result === (results(g3).overallPass ? "PASS" : "FAIL") && line(g1).result === "PASS" && line(g2).result === "FAIL", JSON.stringify(st.body.studies));
    check("1. signed or not: g1 signed 11/03/2026, the rest not", line(g1).signed === true && line(g1).signedDay === "11/03/2026" && !line(g2).signed && !line(g3).signed);
    check("1. study type, test and instrument as saved", line(g1).typeName === "Calibration Verification / Linearity" && line(g3).typeName === "Correlation / Method Comparison" && line(g3).instrument === "Analyzer One, Analyzer Two" && line(g2).instrument === "Analyzer Two");
    check("1. a study that can't be evaluated is listed with its reason and no result", line(gBad).result === null && /Not evaluable/.test(line(gBad).notEvaluable || ""));
    const noAn = await call("GET", `${L}/studies`, undefined, A.token);
    check("1. no analyte named: 400", noAn.status === 400 && noAn.body.code === "ANALYTE_REQUIRED");

    // ── 2. The PDF holds exactly the chosen studies ──
    const pdf = await call("GET", `${L}/pdf?analyte=Glucose&studyIds=${g3},${g1}`, undefined, A.token);
    check("2. 200, a PDF named for the analyte", pdf.status === 200 && /application\/pdf/.test(pdf.type) && /VeritaCheck_Assay_Report_Glucose_\d{4}-\d{2}-\d{2}\.pdf/.test(pdf.disposition), `${pdf.status} ${pdf.disposition} ${pdf.buf.toString("utf-8").slice(0, 200)}`);
    const pages = pdfPages(pdf.buf, "B14f_Assay_Report_Glucose.pdf", true);
    const own1 = pdfPages((await buildStudyPdf(sqlite, row(g1), sqlite.prepare("SELECT * FROM labs WHERE id = ?").get(A.labId), sqlite.prepare("SELECT * FROM users WHERE id = ?").get(A.userId))).buffer, "own1.pdf");
    const own3 = pdfPages((await buildStudyPdf(sqlite, row(g3), sqlite.prepare("SELECT * FROM labs WHERE id = ?").get(A.labId), sqlite.prepare("SELECT * FROM users WHERE id = ?").get(A.userId))).buffer, "own3.pdf");
    const summaryPages = pages.length - own1.length - own3.length;
    const summary = pages.slice(0, summaryPages).join(" ");
    check("2. the summary, then the two chosen studies' reports page for page, oldest first (g1, then g3)", summaryPages === 1
      && JSON.stringify(pages.slice(1, 1 + own1.length)) === JSON.stringify(own1) && JSON.stringify(pages.slice(1 + own1.length)) === JSON.stringify(own3),
      `pages ${pages.length}, own ${own1.length}+${own3.length}`);
    check("2. the summary: lab name and CLIA, the analyte, 2 studies on 2 instruments", summary.includes("Assay Lab A") && summary.includes("CLIA: 99D7700002") && summary.includes("Assay report: Glucose") && summary.includes("2 studies") && summary.includes("2 instruments"), summary.slice(0, 500));
    check("2. ... one row per chosen study: type, test, instrument, date, result, signed or not",
      /1 Calibration Verification \/ Linearity Glucose Analyzer One 11\/02\/2026 PASS Signed 11\/03\/2026/.test(summary)
      && /2 Correlation \/ Method Comparison Glucose Analyzer One, Analyzer Two 11\/20\/2026 PASS Not signed/.test(summary), summary);
    check("2. the unchosen Glucose study (11/10/2026, Analyzer Two's FAIL) is nowhere in the file", !pages.join(" ").includes("11/10/2026") && !pages.join(" ").includes("2026-11-10"));
    const rev = (ps: string[]) => (ps.join(" ").match(/LABORATORY DIRECTOR OR DESIGNEE REVIEW/g) || []).length;
    check("2. no new signature line: the review blocks are the reports' own, and the summary has none", rev(pages) === rev(own1) + rev(own3) && rev(own1) >= 1 && !/LABORATORY DIRECTOR OR DESIGNEE REVIEW|Signature|Print Name|Accepted/.test(summary), `${rev(pages)} vs ${rev(own1)}+${rev(own3)}`);
    check("2. the summary says it adds no signature, and carries the footer", summary.includes("this summary repeats them and adds no signature") && summary.includes("VeritaAssure® | VeritaCheck® | Confidential, For Internal Lab Use Only"));
    check(`2. the summary's footer counts the whole file: "Page 1 of ${pages.length}", not the summary alone ("Page 1 of 1")`,
      summary.includes(`Page 1 of ${pages.length}`) && !summary.includes("Page 1 of 1 ") && !/Page 1 of 1$/.test(summary), summary.slice(-200));
    check("2. ... and each study's report keeps its own page numbers, as VeritaCheck prints it", pages[1].includes(`Page 1 of ${own1.length}`), pages[1].slice(-200));
    const meta = execFileSync("python", ["-E", "-c", "import sys, fitz\nprint(fitz.open(sys.argv[1]).metadata.get('author'))", path.join(work, "B14f_Assay_Report_Glucose.pdf")]).toString("utf-8").trim();
    check("2. author metadata Perplexity Computer", meta === "Perplexity Computer", meta);
    const one = await call("GET", `${L}/pdf?analyte=Glucose&studyIds=${g2}`, undefined, A.token);
    const onePages = pdfPages(one.buf, "one.pdf");
    check("2. one study: its summary says 1 study and FAIL, then only its report", one.status === 200 && onePages[0].includes("1 study") && /Analyzer Two 11\/10\/2026 FAIL Not signed/.test(onePages[0]) && !onePages.join(" ").includes("11/02/2026"));
    check(`2. one study: the summary's footer reads "Page 1 of ${onePages.length}"`, onePages[0].includes(`Page 1 of ${onePages.length}`), onePages[0].slice(-200));

    // ── 3. Refusals ──
    const cross = await call("GET", `${L}/pdf?analyte=Glucose&studyIds=${g1},${bG}`, undefined, A.token);
    const crossGet = await call("GET", `/api/labs/${A.labId}/studies/${bG}`, undefined, A.token);
    check("3. a study of another laboratory: 404 naming it, nothing printed (as GET .../studies/:id answers 404)", cross.status === 404 && cross.body.code === "STUDY_NOT_FOUND" && JSON.stringify(cross.body.studyIds) === JSON.stringify([bG]) && crossGet.status === 404 && !/pdf/.test(cross.type));
    const bOwnLab = await call("GET", `/api/labs/${B.labId}/veritacheck/assay-report/pdf?analyte=Glucose&studyIds=${g1}`, undefined, B.token);
    check("3. another lab's owner asking for this lab's study through their own lab: 404", bOwnLab.status === 404 && bOwnLab.body.code === "STUDY_NOT_FOUND");
    const refusals: Array<[string, string, number, string]> = [
      ["a draft", `analyte=Glucose&studyIds=${gDraft}`, 409, "NOT_REPORTABLE"],
      ["an archived study", `analyte=Glucose&studyIds=${gArch}`, 409, "NOT_REPORTABLE"],
      ["a study of another analyte", `analyte=Glucose&studyIds=${g1},${na}`, 400, "NOT_THIS_ANALYTE"],
      ["a study that can't be evaluated", `analyte=Glucose&studyIds=${gBad}`, 409, "NOT_EVALUABLE"],
      ["no studies", `analyte=Glucose&studyIds=`, 400, "NO_STUDIES"],
      ["a bad id", `analyte=Glucose&studyIds=${g1},abc`, 400, "BAD_STUDY_ID"],
      [`more than ${ASSAY_REPORT_MAX}`, `analyte=Glucose&studyIds=${Array.from({ length: ASSAY_REPORT_MAX + 1 }, (_, i) => i + 1).join(",")}`, 400, "TOO_MANY_STUDIES"],
      ["no analyte", `studyIds=${g1}`, 400, "ANALYTE_REQUIRED"],
    ];
    for (const [what, q, code, err] of refusals) {
      const r = await call("GET", `${L}/pdf?${q}`, undefined, A.token);
      check(`3. refused: ${what} (${code} ${err})`, r.status === code && r.body.code === err, `${r.status} ${JSON.stringify(r.body)}`);
    }

    // ── 4. Reach is the study PDF's ──
    const reach = async (label: string, token: string | undefined) => {
      const studyGet = await call("GET", `/api/labs/${A.labId}/studies/${g1}`, undefined, token);
      const report = await call("GET", `${L}/pdf?analyte=Glucose&studyIds=${g1}`, undefined, token);
      const list = await call("GET", `${L}/studies?analyte=Glucose`, undefined, token);
      return { label, studyGet: studyGet.status, report: report.status, list: list.status };
    };
    const rows: any[] = [];
    rows.push(await reach("editor", editor.token), await reach("view-only seat", viewer.token), await reach("Staff login", staff.token), await reach("Veritas support, lab allows it", support.token));
    sqlite.prepare("UPDATE labs SET vls_support_access = 0 WHERE id = ?").run(A.labId);
    rows.push(await reach("Veritas support, lab turned it off", support.token));
    sqlite.prepare("UPDATE labs SET vls_support_access = 1 WHERE id = ?").run(A.labId);
    rows.push(await reach("another lab's owner", B.token), await reach("signed out", undefined));
    for (const r of rows) check(`4. ${r.label}: the assay report answers as the study does (study ${r.studyGet}, report ${r.report}, list ${r.list})`, r.studyGet === r.report && r.report === r.list);
    const byLabel = Object.fromEntries(rows.map((r) => [r.label, r.report]));
    check("4. members and support (while allowed) get it; support with access off, another lab and signed out are refused",
      byLabel["editor"] === 200 && byLabel["view-only seat"] === 200 && byLabel["Staff login"] === 200 && byLabel["Veritas support, lab allows it"] === 200
      && byLabel["Veritas support, lab turned it off"] === 403 && byLabel["another lab's owner"] === 403 && byLabel["signed out"] === 401, JSON.stringify(byLabel));
    const after = { studies: (sqlite.prepare("SELECT COUNT(*) AS n FROM studies").get() as any).n, audit: (sqlite.prepare("SELECT COUNT(*) AS n FROM audit_log").get() as any).n, rows: JSON.stringify([g1, g2, g3].map(row)) };
    check("4. building reports wrote no study, no audit row, and changed no study", after.studies === before.studies && after.audit === before.audit && after.rows === before.rows);
  } finally {
    server.close();
    try { const { getBrowser } = await import("../../server/pdfReport"); await (await getBrowser()).close(); } catch { /* none open */ }
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
