// tests/integration/veritacheck-instrument-names.test.ts
//
// Receipt for the duplicate analyzer column (2026-12-23, Lifepoint): two "Abbott Alinity c" analyzers with no nicknames became two
// columns of one name. The grid keys every value by its column's name, so a study saved that way held one set of values for both
// analyzers. Boots the REAL routes against a throwaway SQLite DB with made-up values:
//   1. every save route refuses two columns of one name (case and spaces aside) with 400 DUPLICATE_INSTRUMENT_NAMES, and writes nothing
//   2. distinct names (the serial-number form the picker now gives) save, each analyzer's values under its own key
//   3. a draft PUT that sends no columns keeps the saved ones (a study saved before stays editable)
//   4. both PUTs write the analyzer links (instrument_meta) when the body carries them, and keep them when it doesn't
//
// Run: rm -f .tmp-vcnames.db && DB_PATH=.tmp-vcnames.db JWT_SECRET=test-jwt-secret ADMIN_SECRET=test-admin-secret STRIPE_SECRET_KEY=sk_test_dummy STRIPE_WEBHOOK_SECRET=whsec_dummy npx tsx tests/integration/veritacheck-instrument-names.test.ts
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail && !cond ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const sqlite = (db as any).$client;
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const PW = ["Names", "dup", "7x!"].join("-");
  const email = `it-vcnames-${Date.now()}@example.com`;
  const call = async (method: string, p: string, body?: unknown, token?: string, labId?: number) => {
    const r = await fetch(base + p, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(labId ? { "X-Active-Lab-Id": String(labId) } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json: any = {}; try { json = await r.json(); } catch {}
    return { status: r.status, body: json };
  };

  try {
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name: "IT Names", hipaa_acknowledged: true });
    const userId = Number(reg.body?.user?.id);
    const labId = Number((await call("POST", "/api/admin/provision-demo-lab", { secret: process.env.ADMIN_SECRET, ownerEmail: email, labName: "IT Names Lab", plan: "hospital" })).body?.labId);
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
    const token = (await call("POST", "/api/auth/login", { email, password: PW })).body?.token as string;
    check("0. lab made", labId > 0 && !!token);

    const DUP = ["Abbott Alinity c", "Abbott Alinity c"];
    const SN = ["Abbott Alinity c (S/N AC10001)", "Abbott Alinity c (S/N AC10002)"];
    const grid = (names: string[], a: number[], b: number[]) => [120, 130, 140].map((e, i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [names[0]]: a[i], [names[1]]: b[i] } }));
    const body = (names: string[], extra: Record<string, unknown> = {}) => ({
      testName: "IT names Creatinine", instrument: names[0], analyst: "-", date: "2026-12-23", studyType: "cal_ver", cliaAllowableError: 0.1,
      teaIsPercentage: 1, teaUnit: "%", cliaAbsoluteFloor: null, cliaAbsoluteUnit: null, cliaPresetLabel: "Lab-defined",
      instruments: JSON.stringify(names), dataPoints: JSON.stringify(grid(names, [119, 131, 140], [121, 129, 141])), status: "draft", ...extra,
    });
    const count = () => Number((sqlite.prepare("SELECT COUNT(*) AS n FROM studies WHERE lab_id = ?").get(labId) as any).n);

    // 1. Refusals.
    const before = count();
    const p1 = await call("POST", `/api/labs/${labId}/studies`, body(DUP), token, labId);
    check("1a. lab POST refuses two columns of one name", p1.status === 400 && p1.body?.code === "DUPLICATE_INSTRUMENT_NAMES", JSON.stringify(p1));
    const p2 = await call("POST", `/api/labs/${labId}/studies`, body(["Abbott Alinity c", " ABBOTT ALINITY C"]), token, labId);
    check("1b. ...case and surrounding spaces aside", p2.status === 400 && p2.body?.code === "DUPLICATE_INSTRUMENT_NAMES", JSON.stringify(p2));
    const p3 = await call("POST", `/api/labs/${labId}/studies`, { ...body(DUP), status: "pass" }, token, labId);
    check("1c. ...a finished (Run Study) save too", p3.status === 400 && p3.body?.code === "DUPLICATE_INSTRUMENT_NAMES", JSON.stringify(p3));
    const p4 = await call("POST", `/api/studies`, body(DUP), token);
    check("1d. legacy POST /api/studies refuses it", p4.status === 400 && p4.body?.code === "DUPLICATE_INSTRUMENT_NAMES", JSON.stringify(p4));
    check("1e. nothing was written", count() === before, `${before} -> ${count()}`);

    // 2. Distinct names save, each analyzer's values under its own key.
    const ok = await call("POST", `/api/labs/${labId}/studies`, body(SN, { instrumentMeta: JSON.stringify({ 0: { instrument_id: 9001, model: "Abbott Alinity c", nickname: null, serial_number: "AC10001" }, 1: { instrument_id: 9002, model: "Abbott Alinity c", nickname: null, serial_number: "AC10002" } }) }), token, labId);
    const id = Number(ok.body?.id);
    check("2a. distinct serial-number names save", ok.status === 200 || ok.status === 201, JSON.stringify(ok).slice(0, 300));
    const row = sqlite.prepare("SELECT instruments, data_points, instrument_meta FROM studies WHERE id = ?").get(id) as any;
    const dp = JSON.parse(row.data_points);
    check("2b. each analyzer's values kept under its own key", dp[0].instrumentValues[SN[0]] === 119 && dp[0].instrumentValues[SN[1]] === 121 && dp[1].instrumentValues[SN[1]] === 129, row.data_points);

    // 3. PUT refusals, and a draft PUT that sends no columns keeps the saved ones.
    const u1 = await call("PUT", `/api/labs/${labId}/studies/${id}`, body(DUP), token, labId);
    check("3a. lab PUT refuses two columns of one name", u1.status === 400 && u1.body?.code === "DUPLICATE_INSTRUMENT_NAMES", JSON.stringify(u1));
    const u2 = await call("PUT", `/api/studies/${id}`, body(DUP), token);
    check("3b. legacy PUT refuses it", u2.status === 400 && u2.body?.code === "DUPLICATE_INSTRUMENT_NAMES", JSON.stringify(u2));
    check("3c. the refused PUTs changed nothing", (sqlite.prepare("SELECT instruments FROM studies WHERE id = ?").get(id) as any).instruments === row.instruments);
    // A study saved before the rule with two columns of one name stays editable by a PUT that doesn't send its columns.
    sqlite.prepare("UPDATE studies SET instruments = ? WHERE id = ?").run(JSON.stringify(DUP), id);
    const noCols: any = body(SN); delete noCols.instruments;
    const u3 = await call("PUT", `/api/labs/${labId}/studies/${id}`, { ...noCols, testName: "IT names renamed" }, token, labId);
    check("3d. a draft PUT without columns still saves a study stored before the rule", u3.status === 200, JSON.stringify(u3).slice(0, 300));
    sqlite.prepare("UPDATE studies SET instruments = ? WHERE id = ?").run(row.instruments, id);

    // 4. instrument_meta on PUT.
    const meta2 = JSON.stringify({ 0: { instrument_id: 9003, model: "Abbott Alinity c", nickname: "Alinity East", serial_number: "AC10003" } });
    const u4 = await call("PUT", `/api/labs/${labId}/studies/${id}`, body(SN, { instrumentMeta: meta2 }), token, labId);
    const m4 = (sqlite.prepare("SELECT instrument_meta FROM studies WHERE id = ?").get(id) as any).instrument_meta;
    check("4a. lab PUT writes the analyzer links it is sent", u4.status === 200 && m4 === meta2, String(m4));
    const u5 = await call("PUT", `/api/labs/${labId}/studies/${id}`, body(SN), token, labId);
    const m5 = (sqlite.prepare("SELECT instrument_meta FROM studies WHERE id = ?").get(id) as any).instrument_meta;
    check("4b. ...and keeps them when the body carries none", u5.status === 200 && m5 === meta2, String(m5));
    const u6 = await call("PUT", `/api/studies/${id}`, body(SN, { instrumentMeta: null }), token);
    const m6 = (sqlite.prepare("SELECT instrument_meta FROM studies WHERE id = ?").get(id) as any).instrument_meta;
    check("4c. legacy PUT clears them when sent null (every column typed by hand)", u6.status === 200 && m6 === null, `${u6.status} ${String(m6)}`);

    // 5. The admin count of studies saved before the rule with a repeated name (read-only).
    const legacy = Number(sqlite.prepare("INSERT INTO studies (user_id, lab_id, test_name, instrument, analyst, date, study_type, clia_allowable_error, data_points, instruments, status, created_at) VALUES (?, ?, 'IT legacy dup', ?, '-', '2026-12-01', 'cal_ver', 0.1, ?, ?, 'pass', ?)")
      .run(userId, labId, DUP[0], JSON.stringify([{ level: 1, expectedValue: 120, instrumentValues: { [DUP[0]]: 119 } }]), JSON.stringify(DUP), new Date().toISOString()).lastInsertRowid);
    const denied = await call("GET", "/api/admin/veritacheck/duplicate-instrument-names");
    check("5a. the count route needs the admin header", denied.status === 403, JSON.stringify(denied));
    const r5 = await fetch(base + "/api/admin/veritacheck/duplicate-instrument-names", { headers: { "x-admin-secret": String(process.env.ADMIN_SECRET) } });
    const j5: any = await r5.json();
    const hit = (j5.rows || []).find((x: any) => x.id === legacy);
    check("5b. a study saved with a repeated name is counted, its values held under one key", r5.status === 200 && !!hit && hit.sharedKey === true && hit.columns === 2, JSON.stringify(j5).slice(0, 400));
    check("5c. a study with distinct names is not", !(j5.rows || []).some((x: any) => x.id === id));
    check("5d. no names in the answer", !JSON.stringify(j5).includes("Alinity") && !JSON.stringify(j5).includes("IT names"));
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
