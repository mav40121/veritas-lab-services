// tests/integration/shared-values-note.test.ts
//
// Receipt for M7 (Michael 2026-12-23, option 1): a saved VeritaCheck study whose analyzer columns shared one set of values (a
// repeated column name that is a single value key, the shape of studies 619 and 2142) shows a plain note on the results page
// and on page 1 of the PDF, above the narrative; one that repeats a name but kept its values apart (the 7 lab 2 studies) doesn't.
// Worked out when read: nothing stored changes. Boots the REAL routes on a throwaway DB with made-up rows inserted as the old
// grid saved them (the save routes refuse a repeated name since #2078).
//
// Run: rm -f .tmp-svn.db && DB_PATH=.tmp-svn.db JWT_SECRET=test-jwt-secret ADMIN_SECRET=test-admin-secret STRIPE_SECRET_KEY=sk_test_dummy STRIPE_WEBHOOK_SECRET=whsec_dummy npx tsx tests/integration/shared-values-note.test.ts
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { studyReportHtml } = await import("../../server/pdfReport");
  const { studyRowToClient } = await import("../../server/studyPdf");
  const { computeStudyResults } = await import("../../client/src/lib/studyResults");
  const { sharedValueColumns, SHARED_VALUES_NOTE } = await import("../../shared/studyInstrumentNames");
  const sqlite = (db as any).$client;

  // The shape of 619: cal_ver, three columns, two of them one name and one value key.
  const M = "Abbott Alinity c", R = "Roche cobas c 503";
  const shared = { type: "cal_ver", names: [M, M, R], dp: [120, 130, 140].map((e, i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [M]: e + 1, [R]: e - 1 } })) };
  // The shape of the lab 2 studies: method comparison, the name repeated (a trailing space apart), each with its own values.
  const apart = { type: "method_comparison", names: ["Made-up Analyzer", "Made-up Analyzer "], dp: [10, 20, 30, 40, 50].map((e, i) => ({ level: i + 1, expectedValue: e, instrumentValues: { "Made-up Analyzer": e, "Made-up Analyzer ": e + 0.5 } })) };
  const distinct = { type: "cal_ver", names: [`${M} (S/N 1)`, `${M} (S/N 2)`], dp: [120, 130, 140].map((e, i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [`${M} (S/N 1)`]: e, [`${M} (S/N 2)`]: e + 1 } })) };

  check("1. the test: a repeated name that is one value key qualifies (619's shape)", sharedValueColumns(JSON.stringify(shared.names), JSON.stringify(shared.dp)) === true);
  check("1. a repeated name whose values were kept apart doesn't (the lab 2 shape)", sharedValueColumns(apart.names, apart.dp) === false);
  check("1. distinct names don't; unreadable data doesn't", sharedValueColumns(distinct.names, distinct.dp) === false && sharedValueColumns("[1", "[]") === false && sharedValueColumns([M, M], "{}") === false);

  const ins = sqlite.prepare(
    `INSERT INTO studies (user_id, lab_id, test_name, instrument, analyst, date, study_type, clia_allowable_error, tea_is_percentage, tea_unit, data_points, instruments, status, lifecycle_state, created_at, clia_preset_label)
     VALUES (1, ?, 'Sodium', ?, 'made-up', '2025-02-06', ?, 4, 0, 'mmol/L', ?, ?, ?, 'draft', '2025-02-06T00:00:00Z', 'Sodium (±4 mmol/L)')`
  );
  sqlite.pragma("foreign_keys = OFF");
  const idShared = Number(ins.run(971, shared.names.join(", "), shared.type, JSON.stringify(shared.dp), JSON.stringify(shared.names), "pass").lastInsertRowid);
  const idApart = Number(ins.run(972, apart.names.join(", "), apart.type, JSON.stringify(apart.dp), JSON.stringify(apart.names), "pass").lastInsertRowid);
  sqlite.pragma("foreign_keys = ON");
  const before = sqlite.prepare("SELECT status, data_points, instruments, lifecycle_state FROM studies WHERE id = ?").get(idShared) as any;

  const page1 = (id: number) => {
    const st = studyRowToClient(sqlite.prepare("SELECT * FROM studies WHERE id = ?").get(id));
    const html = studyReportHtml(st, computeStudyResults(st), "99D9999990");
    return html.split("Continued from page 1")[0].replace(/&#39;/g, "'");
  };
  const p1 = page1(idShared);
  const noteAt = p1.indexOf(SHARED_VALUES_NOTE), narrAt = p1.indexOf("Study Narrative Summary"), reviewAt = p1.indexOf("Laboratory Director or Designee Review");
  check("2. 619's shape: page 1 prints the note, above the narrative, the review block after it", noteAt > 0 && noteAt < narrAt && narrAt < reviewAt, JSON.stringify({ noteAt, narrAt, reviewAt }));
  check("2. the lab 2 shape: no note", !page1(idApart).includes(SHARED_VALUES_NOTE));
  const after = sqlite.prepare("SELECT status, data_points, instruments, lifecycle_state FROM studies WHERE id = ?").get(idShared) as any;
  check("2. nothing stored changes", JSON.stringify(before) === JSON.stringify(after));

  // 3. The admin count reads the same test.
  const app = express();
  app.use(express.json());
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const j: any = await (await fetch(`${base}/api/admin/veritacheck/duplicate-instrument-names`, { headers: { "x-admin-secret": process.env.ADMIN_SECRET! } })).json();
  const rowShared = (j.rows || []).find((r: any) => r.id === idShared), rowApart = (j.rows || []).find((r: any) => r.id === idApart);
  check("3. the admin count marks 619's shape sharedKey and the lab 2 shape not", rowShared?.sharedKey === true && rowApart?.sharedKey === false, JSON.stringify({ rowShared, rowApart }));
  server.close();

  console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
