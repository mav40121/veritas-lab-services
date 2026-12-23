// tests/integration/pt-api-import.test.ts
//
// API AnalyteDetail exports into VeritaPT for a whole organization (Michael 2026-12-23, option 1, Lifepoint's 2026 test;
// server/ptApiImport.ts, shared/ptApiImport.ts, server/ptCounted.ts). Boots the REAL routes on a scratch SQLite file with made-up
// labs and made-up rows shaped like API's columns. It pins:
//   1. the parser: columns checked, quoted fields, dates, numbers, ranges, statuses and API's reasons mapped with its words kept
//   2. preview: rows go to the organization's lab with their CLIA number; an unknown CLIA is reported and never loaded; nothing
//      is written; admin only
//   3. import: one batch; results with their sample and printed words; one investigation per event with an unacceptable result,
//      prefilled and opened by "API import (<label>)", never a person; educational results open for evaluation; the label on the
//      event; the preview's total required (409 COUNT_CHANGED)
//   4. a rerun of the same files adds nothing
//   5. a test batch counts nowhere (summary, period counts, trends, readiness); the same rows count once it isn't a test. Beside
//      a real event, the period report's tables, open reviews and open evaluations, the events workbook, bias, the enrollment
//      list, the competency PT picker and getting started read only the real one; the events list keeps the batch, labeled
//   6. undo: a dry run says what would go; refused while anyone has acted on the batch (an evaluation, a signature); then removes
//      everything it made in one step and keeps the batch row and the audit trail
// Run: npx tsx tests/integration/pt-api-import.test.ts (scratch DB_PATH)
import { inspectionWorld } from "./inspectionFixture";
import { parseApiAnalyteDetail, parseCsv, ptApiRange, ptApiStatus, ptApiNumber, PT_API_COLUMNS } from "../../shared/ptApiImport";

const HEAD = PT_API_COLUMNS.map((c) => `"${c}"`).join(",");
const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
// Made-up rows: API Cust #, CLIA #, Lab Name, City, State, Year, Event, Kit, Evaluation Date, Discipline, Sub-specialty, Sample,
// Analyte, Result, Expected Result, Mean, SDI, Performance, Method, Reason Not Graded
const row = (clia: string, lab: string, disc: string, sub: string, sample: string, analyte: string, result: string, expected: string, mean: string, sdi: string, perf: string, method: string, reason = "", date = "09/29/2026") =>
  ["10001", clia, lab, "Testville", "TN", "2026", "3", "1", date, disc, sub, sample, analyte, result, expected, mean, sdi, perf, method, reason].map(q).join(",");

async function main() {
  const w = await inspectionWorld("ptapi");
  const { A, B, X, ORG, call, check, one, all, sqlite, base, ADMIN, EDITOR, finish } = w;
  sqlite.prepare("UPDATE labs SET organization_id = ?, clia_number = ? WHERE id = ?").run(ORG, "99D0000001", A);
  sqlite.prepare("UPDATE labs SET organization_id = ?, clia_number = ? WHERE id = ?").run(ORG, "99D0000002", B);
  sqlite.prepare("UPDATE labs SET clia_number = ? WHERE id = ?").run("99D0000003", X); // another customer's lab: never matched

  const chem = [HEAD,
    row("99D0000001", "Lab A", "Chemistry", "Routine Chemistry", "CH-11", "GLUCOSE", "104", "90 - 110", "100", "0.5", "Acceptable", "Made-up analyzer"),
    row("99D0000001", "Lab A", "Chemistry", "Routine Chemistry", "CH-12", "POTASSIUM", "6.1", "4.1 - 5.1", "4.6", "3.4", "Unacceptable", "Made-up analyzer"),
    row("99D0000001", "Lab A", "Chemistry", "Routine Chemistry", "CH-13", "SODIUM", "141", "", "", "", "Not Graded", "Made-up analyzer", "1 - < 10 Participants"),
    row("99D0000002", "Lab B", "Chemistry", "Routine Chemistry", "CH-11", "GLUCOSE", "99", "90 - 110", "100", "-0.1", "Acceptable", "Other analyzer"),
    row("99D0000003", "Lab X", "Chemistry", "Routine Chemistry", "CH-11", "GLUCOSE", "99", "90 - 110", "100", "-0.1", "Acceptable", "Other analyzer"),
    row("99D0000099", "Not ours", "Chemistry", "Routine Chemistry", "CH-11", "GLUCOSE", "99", "90 - 110", "100", "-0.1", "Acceptable", "Other analyzer"),
  ].join("\r\n");
  const heme = [HEAD,
    row("99D0000001", "Lab A", "Hematology", "Hematology", "XE-11", "BLOOD CELL IDENTIFICATION", "Atypical lymphocyte, reactive", "Atypical lymphocyte, reactive", "", "", "Not Graded", "", "6 - Educational Sample", "12/08/2026"),
    row("99D0000001", "Lab A", "Hematology", "Microscopy", "UA-05", "MOLECULAR PANEL", "Not Detected", "Not Detected", "", "", "Acceptable", "Made-up panel", "", "12/08/2026"),
    row("99D0000001", "Lab A", "Hematology", "Microscopy", "UA-05", "MOLECULAR PANEL", "Detected", "Detected", "", "", "Acceptable", "Made-up panel", "", "12/08/2026"),
    row("99D0000001", "Lab A", "Hematology", "Hematology", "XE-12", "WBC", "7.1", "6.0 - 8.0", "7.0", "0.2", "Not Graded", "Made-up counter", "", "not a date"),
  ].join("\n");

  // ── 1. The parser ──────────────────────────────────────────────────────────
  const pc = parseApiAnalyteDetail(chem, "chem.csv"), ph = parseApiAnalyteDetail(heme, "heme.csv");
  check("1a. a quoted field with a comma stays one field", parseCsv(`"a","b, c","d"\n`)[0].length === 3 && parseCsv(`"a","b, c","d"\n`)[0][1] === "b, c");
  check("1b. every row read; a row with a bad date is a problem, never guessed", pc.rows.length === 6 && ph.rows.length === 3 && ph.problems.length === 1 && /not a date/.test(ph.problems[0]), JSON.stringify(ph.problems));
  check("1c. a file without API's columns is refused", parseApiAnalyteDetail(`"a","b"\n"1","2"`, "x.csv").problems[0]?.includes("not an API AnalyteDetail export"));
  check("1d. dates read as MM/DD/YYYY", pc.rows[0].evaluation_date === "2026-09-29" && ph.rows[0].evaluation_date === "2026-12-08");
  const s6 = ptApiStatus("Not Graded", "6 - Educational Sample"), s1 = ptApiStatus("Not Graded", "1 - < 10 Participants"), s3 = ptApiStatus("Not Graded", "3 - See Data Summary"), sb = ptApiStatus("Not Graded", "");
  check("1e. grades and API's reasons map, with API's words kept", ptApiStatus("Acceptable", "")?.pass_fail === "pass" && ptApiStatus("Unacceptable", "")?.pass_fail === "fail"
    && s6?.ungraded_reason === "educational" && s6?.ungraded_reason_text === "6 - Educational Sample" && s1?.ungraded_reason === "insufficient_peers" && s3?.ungraded_reason === "see_data_summary"
    && sb?.ungraded_reason === "not_given" && sb?.ungraded_reason_text === null && ptApiStatus("Maybe", "") === null);
  check("1f. numbers and ranges only from plain text", ptApiNumber("4.0") === 4 && ptApiNumber("Negative") === null && ptApiNumber("< 0.5") === null && ptApiRange("2.9 - 3.6")?.low === 2.9 && ptApiRange("Moderate (30-40 mg/dL)") === null);

  // Admin multipart helpers
  const form = (fields: Record<string, string>, files: Array<[string, string]>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.append(k, v);
    for (const [name, text] of files) f.append("files", new Blob([text], { type: "text/csv" }), name);
    return f;
  };
  const admin = async (path: string, fields: Record<string, string>, files: Array<[string, string]>, secret: string | null = ADMIN) => {
    const r = await fetch(base + path, { method: "POST", headers: secret ? { "x-admin-secret": secret } : {}, body: form(fields, files) });
    return { s: r.status, j: await r.json().catch(() => null) as any };
  };
  const FILES: Array<[string, string]> = [["AnalyteDetail Chemistry.csv", chem], ["AnalyteDetail Hematology.csv", heme]];
  const count = (t: string) => Number(one(`SELECT COUNT(*) AS n FROM ${t}`).n);

  // ── 2. Preview ─────────────────────────────────────────────────────────────
  const before = { results: count("pt_events"), inv: count("pt_investigations"), batches: count("pt_import_batches") };
  check("2a. admin only", (await admin("/api/admin/pt/api-import/preview", { organizationId: String(ORG) }, FILES, null)).s === 403 && (await admin("/api/admin/pt/api-import/preview", { organizationId: String(ORG) }, FILES, "wrong")).s === 403);
  const pv = await admin("/api/admin/pt/api-import/preview", { organizationId: String(ORG) }, FILES);
  const t = pv.j?.totals ?? {};
  const pa = (pv.j?.labs ?? []).find((l: any) => l.lab_id === A), pb = (pv.j?.labs ?? []).find((l: any) => l.lab_id === B);
  check("2b. rows go to their CLIA's lab: A gets 6, B gets 1", pv.s === 200 && pa?.results === 6 && pb?.results === 1 && pa.unacceptable === 1 && pa.educational === 1 && pa.events === 2 && pa.events_with_unacceptable === 1 && pa.events_with_educational === 1, JSON.stringify(pv.j?.labs));
  check("2c. a CLIA number of another customer, or of nobody, is reported and not loaded", t.unmatched_clias === 2 && (pv.j.unmatched ?? []).some((u: any) => u.clia === "99D0000003") && (pv.j.unmatched ?? []).some((u: any) => u.clia === "99D0000099") && t.results_to_add === 7, JSON.stringify(t));
  check("2d. the bad-date row is listed as a problem", t.problems === 1 && /not a date/.test(pv.j.problems?.[0] ?? ""));
  check("2e. the preview wrote nothing", count("pt_events") === before.results && count("pt_investigations") === before.inv && count("pt_import_batches") === before.batches);
  check("2f. programs to create are named", JSON.stringify(pa?.enrollments_to_create) === JSON.stringify(["Chemistry|2026", "Hematology|2026"]));

  // ── 3. Import ──────────────────────────────────────────────────────────────
  const LABEL = "2026 Event 3 test (made-up rows)";
  const wrong = await admin("/api/admin/pt/api-import", { organizationId: String(ORG), label: LABEL, isTest: "1", expectedTotal: "6" }, FILES);
  check("3a. the preview's total is required", wrong.s === 409 && wrong.j?.code === "COUNT_CHANGED" && count("pt_import_batches") === before.batches);
  check("3b. a label is required", (await admin("/api/admin/pt/api-import", { organizationId: String(ORG), expectedTotal: "7" }, FILES)).j?.code === "LABEL_REQUIRED");
  const im = await admin("/api/admin/pt/api-import", { organizationId: String(ORG), label: LABEL, isTest: "1", note: "made-up", expectedTotal: "7" }, FILES);
  const batchId = Number(im.j?.batch_id);
  check("3c. imported as one test batch", im.s === 201 && batchId > 0 && im.j.batch.is_test === true && im.j.totals.results === 7 && im.j.totals.investigations === 1, `${im.s} ${JSON.stringify(im.j).slice(0, 300)}`);
  const rowsA = all("SELECT * FROM pt_events WHERE import_batch_id = ? AND lab_id = ? ORDER BY id", batchId, A);
  const k = rowsA.find((r: any) => r.analyte === "POTASSIUM"), bci = rowsA.find((r: any) => r.analyte === "BLOOD CELL IDENTIFICATION");
  check("3d. a result keeps its sample, its printed words, its numbers and API's reason", k?.pt_sample === "CH-12" && k?.result_text === "6.1" && k?.your_result === 6.1 && k?.acceptable_low === 4.1 && k?.acceptable_high === 5.1 && k?.peer_mean === 4.6 && k?.sdi === 3.4 && k?.pass_fail === "fail"
    && bci?.result_text === "Atypical lymphocyte, reactive" && bci?.your_result === null && bci?.ungraded_reason === "educational" && bci?.ungraded_reason_text === "6 - Educational Sample" && bci?.event_id === "Event 3");
  const panel = rowsA.filter((r: any) => r.analyte === "MOLECULAR PANEL");
  check("3e. two lines for one sample and analyte are two results", panel.length === 2 && new Set(panel.map((r: any) => r.import_key)).size === 2);
  const inv = one("SELECT * FROM pt_investigations WHERE import_batch_id = ?", batchId);
  const content = JSON.parse(inv?.content_json || "{}");
  check("3f. one investigation, on A's Chemistry event, opened by the import and never a person", inv?.lab_id === A && inv.created_by_user_id === 0 && inv.created_by_name === `API import (${LABEL})` && inv.program_label === "API Chemistry 2026" && inv.event_label === "Event 3", JSON.stringify(inv));
  const kSample = (content.samples ?? []).find((s: any) => s.analyte === "POTASSIUM");
  check("3g. prefilled as Open an investigation does: vendor, year, event number, the unacceptable sample in API's words", content.vendor === "API" && content.survey_year === "2026" && content.event_number === "3"
    && content.assessment.includes("unacceptable") && kSample?.sample === "CH-12" && kSample?.reported === "6.1" && kSample?.intended === "4.6" && kSample?.acceptable_range === "4.1 - 5.1", JSON.stringify(content).slice(0, 400));
  const ev = await call(EDITOR, "GET", `/api/labs/${A}/pt/events`);
  const hemeEvent = (ev.j?.events ?? []).find((e: any) => e.program === "API Hematology 2026");
  const chemEvent = (ev.j?.events ?? []).find((e: any) => e.program === "API Chemistry 2026");
  check("3h. the events read with the label; the educational result is open for the laboratory's evaluation", ev.s === 200 && chemEvent?.imported?.label === LABEL && chemEvent?.imported?.is_test === true
    && hemeEvent?.results.find((r: any) => r.analyte === "BLOOD CELL IDENTIFICATION")?.evaluation_open === true && hemeEvent?.open_evaluations === 1, JSON.stringify(hemeEvent ?? {}).slice(0, 300));
  check("3i. B got its result and no investigation; X got nothing", Number(one("SELECT COUNT(*) AS n FROM pt_events WHERE import_batch_id = ? AND lab_id = ?", batchId, B).n) === 1
    && Number(one("SELECT COUNT(*) AS n FROM pt_investigations WHERE lab_id = ? AND import_batch_id = ?", B, batchId).n) === 0 && Number(one("SELECT COUNT(*) AS n FROM pt_events WHERE lab_id = ? AND import_batch_id IS NOT NULL", X).n) === 0);
  check("3j. the programs were made and marked as the import's", Number(one("SELECT COUNT(*) AS n FROM pt_enrollments_v2 WHERE import_batch_id = ?", batchId).n) === 3);
  check("3k. one audit row for the import", w.audits("pt_import_batch", batchId).some((a: any) => a.action === "create" && a.module === "veritapt"));

  // ── 4. Rerun ───────────────────────────────────────────────────────────────
  const pv2 = await admin("/api/admin/pt/api-import/preview", { organizationId: String(ORG) }, FILES);
  check("4a. a rerun of the same files adds nothing", pv2.j?.totals?.results_to_add === 0 && pv2.j?.totals?.already_loaded === 7, JSON.stringify(pv2.j?.totals));
  const im2 = await admin("/api/admin/pt/api-import", { organizationId: String(ORG), label: "again", isTest: "1", expectedTotal: "0" }, FILES);
  check("4b. and an import of them is refused as nothing to add", im2.s === 409 && im2.j?.code === "NOTHING_TO_ADD" && count("pt_events") === before.results + 7);

  // ── 5. A test batch counts nowhere ─────────────────────────────────────────
  const { ptSummaryForLab, ptResultCounts } = await import("../../server/ptSummary");
  const { ptTrendsForLab } = await import("../../server/ptTrends");
  const sumT = ptSummaryForLab(sqlite, A), cntT = ptResultCounts(sqlite, A, "2026-01-01", "2026-12-31"), trT = ptTrendsForLab(sqlite, A);
  check("5a. a test batch is in no summary, period count or trend", sumT.eventsThisYear === 0 && cntT.unacceptable === 0 && cntT.acceptable === 0 && cntT.ungraded === 0 && !trT.trends.some((x: any) => x.analyte === "POTASSIUM"), JSON.stringify({ sumT, cntT }));
  sqlite.prepare("UPDATE pt_import_batches SET is_test = 0 WHERE id = ?").run(batchId);
  const cntL = ptResultCounts(sqlite, A, "2026-01-01", "2026-12-31"), trL = ptTrendsForLab(sqlite, A);
  check("5b. the same rows count once the batch isn't a test", cntL.unacceptable === 1 && cntL.acceptable === 3 && cntL.ungraded === 2 && trL.trends.some((x: any) => x.analyte === "POTASSIUM"), JSON.stringify(cntL));
  sqlite.prepare("UPDATE pt_import_batches SET is_test = 1 WHERE id = ?").run(batchId);

  // A real event beside the test batch, entered on the screen's route: one unacceptable result and one educational result.
  const realProg = Number(sqlite.prepare("INSERT INTO pt_enrollments_v2 (user_id, lab_id, vendor, program_name, pt_category, year_enrolled) VALUES (?, ?, 'CAP', 'Made-up real program', 'General Chemistry', 2026)").run(w.OWNER.id, A).lastInsertRowid);
  const rr = (body: any) => call(EDITOR, "POST", `/api/labs/${A}/pt/results`, { enrollment_id: realProg, event_id: "2026-R", event_date: "2026-10-01", ...body });
  const real1 = await rr({ analyte: "CHLORIDE", your_result: 120, peer_mean: 104, peer_sd: 2, acceptable_low: 99, acceptable_high: 109, pass_fail: "fail" });
  const real2 = await rr({ analyte: "MADE-UP CELL ID", pass_fail: "ungraded", ungraded_reason: "educational" });
  const realIds = [real1.j?.id, real2.j?.id].map(Number);
  check("5c. a real event recorded beside the test batch", real1.s === 201 && real2.s === 201 && realIds.every((n) => n > 0), JSON.stringify([real1.s, real1.j, real2.s]));
  const rep = (await call(EDITOR, "GET", `/api/labs/${A}/pt/report?period=2026`)).j;
  const names = (rows: any[]) => (rows ?? []).map((r: any) => r.name).sort();
  const sum = (rows: any[], k: string) => (rows ?? []).reduce((n: number, r: any) => n + Number(r[k] || 0), 0);
  check("5d. the period report's table by analyte lists only the real event's results", JSON.stringify(names(rep?.by_analyte)) === JSON.stringify(["CHLORIDE", "MADE-UP CELL ID"]), JSON.stringify(rep?.by_analyte));
  check("5e. and its table by department counts only them", sum(rep?.by_department, "unacceptable") === 1 && sum(rep?.by_department, "ungraded") === 1, JSON.stringify(rep?.by_department));
  check("5f. its open reviews and open evaluations are the real event's alone", (rep?.open_reviews ?? []).length === 1 && rep.open_reviews[0].event === "2026-R" && rep?.open_evaluations === 1, JSON.stringify({ r: rep?.open_reviews, e: rep?.open_evaluations }));
  check("5g. its headline counts agree", rep?.results?.unacceptable === 1 && rep?.results?.ungraded === 1 && rep?.results?.acceptable === 0, JSON.stringify(rep?.results));
  const listed = (await call(EDITOR, "GET", `/api/labs/${A}/pt/events`)).j?.events ?? [];
  check("5h. the events list still opens the batch's events, labeled, beside the real one", listed.filter((e: any) => e.imported?.is_test === true).length === 2 && listed.some((e: any) => e.name === "2026-R" && !e.imported), JSON.stringify(listed.map((e: any) => [e.name, e.imported?.is_test ?? null])));
  const { default: ExcelJS } = await import("exceljs");
  const xl = await call(EDITOR, "GET", `/api/labs/${A}/pt/events/export.xlsx`);
  const wbk = new ExcelJS.Workbook(); await wbk.xlsx.load(xl.buf as any);
  const cells: string[] = []; wbk.eachSheet((ws) => ws.eachRow((r) => r.eachCell((c) => { cells.push(String(c.value ?? "")); })));
  check("5i. the events workbook holds the real event and none of the batch", xl.s === 200 && cells.includes("CHLORIDE") && !cells.includes("POTASSIUM") && !cells.includes("BLOOD CELL IDENTIFICATION"), `${xl.s}`);
  const bias = (await call(EDITOR, "GET", `/api/labs/${A}/pt/bias`)).j;
  const biasNames = (bias?.analytes ?? []).map((a: any) => a.analyte);
  check("5j. bias and trend chart only the real event", biasNames.includes("CHLORIDE") && !biasNames.includes("POTASSIUM") && !biasNames.includes("GLUCOSE"), JSON.stringify(biasNames));
  const enr = (await call(EDITOR, "GET", `/api/labs/${A}/pt/enrollments`)).j ?? [];
  check("5k. the programs the batch made aren't listed as enrollments", enr.length === 1 && enr[0].program_name === "Made-up real program", JSON.stringify(enr.map((e: any) => e.program_name)));
  const { ptSamplePicks } = await import("../../server/ptSamples");
  const picks = ptSamplePicks(sqlite, { labId: A, analytes: [], person: null }).map((p: any) => Number(p.id));
  check("5l. the competency PT picker offers the real results and none of the batch", picks.length === 2 && picks.every((n: number) => realIds.includes(n)), JSON.stringify(picks));
  sqlite.prepare("UPDATE pt_import_batches SET is_test = 0 WHERE id = ?").run(batchId);
  const repL = (await call(EDITOR, "GET", `/api/labs/${A}/pt/report?period=2026`)).j;
  check("5m. once the batch isn't a test, its results are in the report's tables too", names(repL?.by_analyte).includes("POTASSIUM") && (repL?.open_reviews ?? []).length === 3, JSON.stringify({ a: names(repL?.by_analyte), r: (repL?.open_reviews ?? []).length }));
  sqlite.prepare("UPDATE pt_import_batches SET is_test = 1 WHERE id = ?").run(batchId);
  // The real event goes again, so section 6 counts only what the batch made.
  sqlite.prepare(`DELETE FROM pt_events WHERE id IN (${realIds.map(() => "?").join(", ")})`).run(...realIds);
  sqlite.prepare("DELETE FROM pt_enrollments_v2 WHERE id = ?").run(realProg);

  // ── 6. Undo ────────────────────────────────────────────────────────────────
  const undo = async (body: any) => { const r = await fetch(`${base}/api/admin/pt/api-import/${batchId}/undo`, { method: "POST", headers: { "x-admin-secret": ADMIN, "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { s: r.status, j: await r.json().catch(() => null) as any }; };
  const dry = await undo({});
  check("6a. undo is a dry run unless told otherwise", dry.s === 200 && dry.j?.dryRun === true && dry.j.would.results === 7 && dry.j.would.investigations === 1 && count("pt_events") === before.results + 7);
  const evalRes = await call(EDITOR, "POST", `/api/labs/${A}/pt/results/${bci.id}/evaluations`, { method: "referee", acceptance_criteria: "Within the referee range or matches the intended response", conclusion: "pass", performed_date: "2026-12-20" });
  const blocked = await undo({ dryRun: false });
  check("6b. refused once the laboratory has evaluated an imported result, naming it", evalRes.s === 201 && blocked.s === 409 && blocked.j?.code === "BATCH_IN_USE" && (blocked.j.blockers ?? []).some((b: string) => b.includes(`result ${bci.id}`)), JSON.stringify(blocked.j));
  sqlite.prepare("DELETE FROM pt_event_evaluations WHERE event_id = ?").run(bci.id);
  sqlite.prepare("INSERT INTO pt_investigation_signatures (lab_id, investigation_id, role, user_id, typed_name, signed_at) VALUES (?, ?, 'investigator', ?, 'Made Up', ?)").run(A, inv.id, EDITOR.id, new Date().toISOString());
  const blocked2 = await undo({ dryRun: false });
  check("6c. refused once an investigation it opened has a signature", blocked2.s === 409 && (blocked2.j.blockers ?? []).some((b: string) => b.includes(`investigation ${inv.id} has a signature`)));
  sqlite.prepare("DELETE FROM pt_investigation_signatures WHERE investigation_id = ?").run(inv.id);
  const done = await undo({ dryRun: false });
  check("6d. then removes everything it made in one step", done.s === 200 && done.j?.removed?.results === 7 && done.j.removed.investigations === 1 && done.j.removed.enrollments === 3
    && Number(one("SELECT COUNT(*) AS n FROM pt_events WHERE import_batch_id = ?", batchId).n) === 0 && count("pt_events") === before.results && count("pt_investigations") === before.inv, JSON.stringify(done.j));
  const b = one("SELECT * FROM pt_import_batches WHERE id = ?", batchId);
  check("6e. the batch row stays, marked undone, and the audit trail keeps both", !!b?.undone_at && w.audits("pt_import_batch", batchId).some((a: any) => a.action === "delete"));
  check("6f. a second undo is refused", (await undo({ dryRun: false })).j?.code === "ALREADY_UNDONE");

  finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
