// tests/integration/veritaqa-core-set.test.ts
//
// VeritaQA's core quality set in a laboratory (Michael 2026-12-22, Q117 = 1; shared/qualityCoreSet.ts,
// server/qualityCoreSetStore.ts). Boots the REAL routes against a throwaway SQLite DB (made-up labs and numbers only):
//   1. a laboratory created before the set existed doesn't get it on its own; the status says all ten are missing
//   2. "Add the core set" adds the ten in a Core quality indicators department, with their definitions, turnaround start
//      and end, and only the cited targets (contamination 1/3, C:T 2/2.5); one audit row; a second click adds nothing
//   3. a laboratory created since then gets the set the first time someone who may edit opens VeritaQA, once; a viewer
//      opening it adds nothing; a demo fixture never gets it
//   4. entries are what was counted: whole numbers, a percent's numerator no larger than its denominator, a count one
//      number; the stored value is worked out; an ordinary indicator still takes a typed value
//   5. the dashboard adds a core indicator's numerators and denominators for a quarter and the year (never an average of
//      percents), and judges it against the laboratory's own thresholds
//   6. a deleted core indicator isn't put back by reopening VeritaQA; the button puts back only what is missing
// Run: npx tsx tests/integration/veritaqa-core-set.test.ts (scratch DB_PATH)

import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);

import { registerRoutes } from "../../server/routes";
import { db } from "../../server/db";
import { CORE_SET } from "../../shared/qualityCoreSet";

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}

async function main() {
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";
  const PW = ["Qa", "Core", "77!"].join("-");
  const stamp = Date.now();
  const call = async (method: string, p: string, body: unknown, token: string, lab: number) => {
    const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, "X-Active-Lab-Id": String(lab) }, body: body === undefined ? undefined : JSON.stringify(body) });
    let j: any = {}; try { j = await r.json(); } catch { /* not json */ }
    return { s: r.status, j };
  };
  const one = (sql: string, ...a: unknown[]) => sqlite.prepare(sql).get(...a) as any;
  const register = async (tag: string) => {
    const email = `qacore-${tag}-${stamp}@example.com`;
    const r = await fetch(base + "/api/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: PW, name: `Made Up ${tag}`, hipaa_acknowledged: true }) }).then((x) => x.json());
    return { email, id: Number(r.user?.id), token: r.token as string };
  };
  const provision = async (ownerEmail: string, labName: string) => Number((await fetch(base + "/api/admin/provision-demo-lab", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, ownerEmail, labName, plan: "hospital", isWarehouse: true }) }).then((x) => x.json())).labId);
  const PI = (lab: number) => `/api/labs/${lab}/veritaqa/pi`;

  try {
    // 1. an older laboratory
    const owner = await register("owner");
    const OLD = await provision(owner.email, "Made-up Old Lab");
    sqlite.prepare("UPDATE labs SET created_at = '2026-12-01T12:00:00.000Z' WHERE id = ?").run(OLD);
    const depts0 = await call("GET", `${PI(OLD)}/departments`, undefined, owner.token, OLD);
    const st0 = await call("GET", `${PI(OLD)}/core-set`, undefined, owner.token, OLD);
    check("1. an older laboratory doesn't get the set on its own; all ten read missing",
      depts0.s === 200 && !depts0.j.some((d: any) => d.name === "Core quality indicators") && st0.j.missing?.length === 10 && st0.j.present?.length === 0, `${depts0.s} ${JSON.stringify(st0.j)}`);

    // 2. the button
    const auditBefore = Number(one("SELECT COUNT(*) AS n FROM audit_log WHERE entity_type = 'pi_core_set'").n);
    const add = await call("POST", `${PI(OLD)}/core-set`, {}, owner.token, OLD);
    const rows = sqlite.prepare("SELECT m.*, d.name AS dept FROM pi_metrics m JOIN pi_departments d ON d.id = m.department_id WHERE m.lab_id = ? AND m.core_key IS NOT NULL ORDER BY m.sort_order").all(OLD) as any[];
    const byKey = Object.fromEntries(rows.map((r) => [r.core_key, r]));
    check("2a. the button adds the ten in a Core quality indicators department of this laboratory",
      add.s === 200 && add.j.added?.length === 10 && rows.length === 10 && rows.every((r) => r.dept === "Core quality indicators" && r.lab_id === OLD), `${add.s} ${JSON.stringify(add.j).slice(0, 200)}`);
    check("2b. each keeps its definition; the turnarounds their start and end and no threshold",
      rows.every((r) => (r.measurement_methodology || "").length > 40) && ["tat_troponin", "tat_lactate", "tat_pt_inr", "tat_cbc"].every((k) => byKey[k].is_tat === 1 && byKey[k].tat_start_event === "Received in the laboratory" && byKey[k].tat_end_event === "Result verified" && byKey[k].tat_threshold_minutes == null));
    check("2c. only the cited targets are filled in",
      byKey.bcc_rate.benchmark_green === 1 && byKey.bcc_rate.benchmark_yellow === 3 && byKey.ct_ratio.benchmark_green === 2 && byKey.ct_ratio.benchmark_yellow === 2.5
      && rows.filter((r) => r.benchmark_green != null || r.benchmark_yellow != null).length === 2);
    const again = await call("POST", `${PI(OLD)}/core-set`, {}, owner.token, OLD);
    const auditAfter = Number(one("SELECT COUNT(*) AS n FROM audit_log WHERE entity_type = 'pi_core_set'").n);
    check("2d. one audit row; a second click adds nothing", auditAfter === auditBefore + 1 && again.s === 200 && again.j.added?.length === 0 && Number(one("SELECT COUNT(*) AS n FROM pi_metrics WHERE lab_id = ? AND core_key IS NOT NULL", OLD).n) === 10, `${auditBefore}->${auditAfter} ${JSON.stringify(again.j.added)}`);

    // 3. a new laboratory
    const owner2 = await register("owner2");
    const NEW = await provision(owner2.email, "Made-up New Lab");
    const viewer = await register("viewer");
    sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', ?, 'active', 0, datetime('now'), datetime('now'), datetime('now'))").run(NEW, viewer.id, JSON.stringify({ mode: "view_all" }));
    await call("GET", `${PI(NEW)}/departments`, undefined, viewer.token, NEW);
    const afterViewer = Number(one("SELECT COUNT(*) AS n FROM pi_metrics WHERE lab_id = ? AND core_key IS NOT NULL", NEW).n);
    const d1 = await call("GET", `${PI(NEW)}/departments`, undefined, owner2.token, NEW);
    const afterOwner = Number(one("SELECT COUNT(*) AS n FROM pi_metrics WHERE lab_id = ? AND core_key IS NOT NULL", NEW).n);
    await call("GET", `${PI(NEW)}/departments`, undefined, owner2.token, NEW);
    const afterTwice = Number(one("SELECT COUNT(*) AS n FROM pi_metrics WHERE lab_id = ? AND core_key IS NOT NULL", NEW).n);
    check("3a. a new laboratory gets the set when someone who may edit opens VeritaQA, once; a viewer adds nothing",
      afterViewer === 0 && afterOwner === 10 && afterTwice === 10 && d1.j.some((d: any) => d.name === "Core quality indicators") && !!one("SELECT qa_core_set_at FROM labs WHERE id = ?", NEW).qa_core_set_at, `${afterViewer} ${afterOwner} ${afterTwice}`);
    const owner3 = await register("owner3");
    const DEMO = await provision(owner3.email, "Made-up Demo Lab");
    sqlite.prepare("UPDATE labs SET is_demo = 1 WHERE id = ?").run(DEMO);
    await call("GET", `${PI(DEMO)}/departments`, undefined, owner3.token, DEMO);
    check("3b. a demo fixture never gets it on its own", Number(one("SELECT COUNT(*) AS n FROM pi_metrics WHERE lab_id = ? AND core_key IS NOT NULL", DEMO).n) === 0);

    // 4. entries
    const post = (metric: number, month: number, b: any) => call("POST", `${PI(OLD)}/entries`, { metric_id: metric, year: 2026, month, ...b }, owner.token, OLD);
    const bcc = byKey.bcc_rate.id, ct = byKey.ct_ratio.id, tx = byKey.prbc_transfusions.id;
    const e1 = await post(bcc, 1, { numerator: 3, denominator: 150 });
    const bad = [await post(bcc, 2, { numerator: 151, denominator: 150 }), await post(bcc, 2, { numerator: 2.5, denominator: 150 }), await post(bcc, 2, { numerator: 3 }), await post(bcc, 2, { value: 2 })];
    check("4a. a percent is entered as what was counted; the value is worked out", e1.s === 200 && e1.j.numerator === 3 && e1.j.denominator === 150 && Math.abs(e1.j.value - 2) < 1e-9 && e1.j.entry_kind === "percent", JSON.stringify(e1.j));
    check("4b. too large, a fraction, no denominator and a typed value alone are refused, nothing stored",
      bad.map((r) => r.j.code).join(",") === "NUMERATOR_TOO_LARGE,WHOLE_NUMBER,DENOMINATOR_REQUIRED,NUMERATOR_REQUIRED" && !one("SELECT 1 AS x FROM pi_entries WHERE metric_id = ? AND month = 2", bcc), bad.map((r) => `${r.s}:${r.j.code}`).join(" "));
    const e2 = await post(ct, 1, { numerator: 50, denominator: 25 });
    const e3 = await post(tx, 1, { numerator: 42 });
    check("4c. a ratio may exceed 1; a count is one number", e2.j.value === 2 && e3.j.value === 42 && e3.j.denominator == null && e3.j.entry_kind === "count", `${e2.j.value} ${e3.j.value}`);
    const dept = Number(byKey.bcc_rate.department_id);
    const plain = await call("POST", `${PI(OLD)}/metrics`, { department_id: dept, name: "Made-up plain indicator", unit: "%" }, owner.token, OLD);
    const e4 = await post(plain.j.id, 1, { value: 7.5 });
    check("4d. an ordinary indicator still takes a typed value", e4.s === 200 && e4.j.value === 7.5 && e4.j.numerator == null);

    // 5. the dashboard adds numerators and denominators
    await post(bcc, 2, { numerator: 1, denominator: 50 }); // Feb 2% ... Q1 = (3 + 1) / (150 + 50) = 2%, not the average of 2% and 2%
    await post(bcc, 3, { numerator: 6, denominator: 100 }); // Mar 6%: Q1 = 10 / 300 = 3.33%, the average of percents would be 3.33 too, so use Apr
    await post(bcc, 4, { numerator: 1, denominator: 400 }); // Apr 0.25%
    const dash = await call("GET", `${PI(OLD)}/dashboard?year=2026&department_id=${dept}`, undefined, owner.token, OLD);
    const dm = (dash.j.metrics || []).find((x: any) => x.metric.id === bcc);
    // Q1: (3+1+6)/(150+50+100) = 10/300 = 3.333%; Q2: 1/400 = 0.25%; year: 11/700 = 1.571% (the average of the four months' percents would be 2.5625%)
    check("5a. a quarter adds numerators and denominators", Math.abs(dm?.quarters?.Q1 - 10 / 300 * 100) < 1e-9 && Math.abs(dm?.quarters?.Q2 - 0.25) < 1e-9, JSON.stringify(dm?.quarters));
    check("5b. the year does too, never an average of percents, judged against the laboratory's thresholds",
      Math.abs(dm?.ytdAvg - 11 / 700 * 100) < 1e-9 && dm?.ytdStatus === "yellow", `${dm?.ytdAvg} ${dm?.ytdStatus}`);

    // 5c. the laboratory's own report adds a core indicator's quarter the same way
    const rep = await call("GET", `${PI(OLD)}/report?period=quarter&year=2026&quarter=1`, undefined, owner.token, OLD);
    const rrow = (rep.j.sections || []).flatMap((s: any) => s.departments).flatMap((d: any) => d.rows).find((r: any) => r.metric_id === bcc);
    check("5c. the laboratory's report: Q1 is 10 of 300 (3.33%), Missed against 1 and 3 (past the band), never an average of the months",
      rep.s === 200 && Math.abs(rrow?.period?.value - 10 / 300 * 100) < 1e-9 && rrow?.period?.numerator === 10 && rrow?.period?.denominator === 300 && rrow?.period_text === "3.33%" && rrow?.result_text === "Missed",
      JSON.stringify({ s: rep.s, value: rrow?.period?.value, text: rrow?.period_text, result: rrow?.result_text }));

    // 6. a deleted core indicator
    await call("DELETE", `${PI(NEW)}/metrics/${one("SELECT id FROM pi_metrics WHERE lab_id = ? AND core_key = 'tat_cbc'", NEW).id}`, undefined, owner2.token, NEW);
    await call("GET", `${PI(NEW)}/departments`, undefined, owner2.token, NEW);
    const afterDelete = Number(one("SELECT COUNT(*) AS n FROM pi_metrics WHERE lab_id = ? AND core_key IS NOT NULL", NEW).n);
    const putBack = await call("POST", `${PI(NEW)}/core-set`, {}, owner2.token, NEW);
    check("6. reopening doesn't put a deleted one back; the button puts back only what is missing",
      afterDelete === 9 && putBack.j.added?.join(",") === "tat_cbc" && Number(one("SELECT COUNT(*) AS n FROM pi_metrics WHERE lab_id = ? AND core_key IS NOT NULL", NEW).n) === 10, `${afterDelete} ${JSON.stringify(putBack.j.added)}`);
    check("0. the shared set is ten", CORE_SET.length === 10);
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
