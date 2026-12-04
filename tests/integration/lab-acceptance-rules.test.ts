// tests/integration/lab-acceptance-rules.test.ts
//
// STANDING integration test for B26: acceptance rules a laboratory adds to its VeritaCheck acceptance criteria on statistics the
// study types already calculate (server/labAcceptanceRules.ts, shared/labAcceptanceRules.ts). Boots the REAL routes on a throwaway
// SQLite DB (made-up labs, people and values only) and proves:
//   1. Before any rule: studies save (a method comparison with slope 1.07, precision with a 3.3% CV, linearity at 105% recovery,
//      a draft, the regression fixtures); the old gap: each passes on the CLIA criterion and nothing a laboratory sets holds the
//      slope, the CV or the recovery.
//   2. The rules: the owner and an admin add a slope rule (method comparison, Glucose), a CV rule (precision, every analyte) and a
//      recovery rule (linearity, every analyte); each writes the list's history and the VeritaCheck audit row; bad rules, a formula
//      comparison, an analyte not on the list and patient information are refused.
//   3. Refusals: an editor, a view-only seat, a Staff login, Veritas support and another lab's owner can't add, change or remove a
//      rule; another lab's rule id is 404 here; a Staff login reads the rules (no names).
//   4. Evaluated (unlocked): each rule met and not met on a new study; the overall result is the CLIA criterion AND every rule
//      (the owner's default): CLIA PASS with a rule not met is stored FAIL; a rule for one analyte leaves another alone; unlocked, an
//      editor sets a rule aside for one study (audited) and that study is judged without it.
//   5. Locked (B14a's lock): an editor's set-aside is refused (403 RULES_LOCKED), on the older route too; the owner sets one aside
//      only with a reason (stored, printed, no patient information); Veritas support can't; a set-aside made before is kept on a
//      re-save by an editor.
//   6. Frozen: a signed study keeps the rules it was signed with when the list changes, can't be saved again, and the boot recompute
//      leaves it; an unsigned saved study keeps its snapshot until it is saved again; an amendment carries the snapshot; a point
//      exclusion is judged with the rules too.
//   7. Stored verdicts: every study saved before rules (the regression fixtures among them) reads back exactly as saved, and the
//      boot recompute changes no verdict; its results are the main fixture's, number for number.
//   8. The PDF prints the rules table after the review block and the sentence in the page-1 narrative; the Excel and Word reports
//      carry the same rows; the new table is in the lab's export, the customer purge and the orphan-lab purge.
// Run: npm run test:lab-acceptance-rules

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

const A1 = "Made-up Analyzer A", B1 = "Made-up Analyzer B";
const XS = [60, 80, 100, 120, 140, 160, 180, 200, 220, 240];
// Method comparison pairs (Analyzer A primary). GOOD: slope about 1.01. STEEP: slope about 1.07, every pair within ±8% (CLIA PASS).
const mcPoints = (f: (x: number, i: number) => number) => JSON.stringify(XS.map((x, i) => ({ level: i + 1, expectedValue: null, instrumentValues: { [A1]: x, [B1]: Math.round(f(x, i) * 100) / 100 } })));
const MC_GOOD = mcPoints((x, i) => x * 1.01 + (i % 2 ? 0.4 : -0.4));
const MC_STEEP = mcPoints((x, i) => x * 1.07 - 3 + (i % 2 ? 0.3 : -0.3));
// Precision: CV about 1.4% and 3.3% at level 1 (both within the CLIA ±8%).
const PREC_LOW = JSON.stringify([{ level: 1, levelName: "Level 1", values: [98, 100, 102, 99, 101, 100, 98, 102, 100, 100] }, { level: 2, levelName: "Level 2", values: [245, 250, 255, 248, 252, 250, 246, 254, 250, 250] }]);
const PREC_HIGH = JSON.stringify([{ level: 1, levelName: "Level 1", values: [96, 100, 104, 97, 103, 100, 95, 105, 100, 100] }, { level: 2, levelName: "Level 2", values: [245, 250, 255, 248, 252, 250, 246, 254, 250, 250] }]);
// Linearity: recovery 100% and 105% at every level (|slope - 1| = 5% is within the CLIA ±8%).
const linData = (k: number) => JSON.stringify({ analyte: "Glucose", units: "mg/dL", levels: [50, 100, 200, 300, 400].map((a, i) => ({ name: `L${i + 1}`, assigned_value: a, replicates: [a * k - 0.5, a * k, a * k + 0.5] })) });
const LIN_GOOD = linData(1), LIN_HIGH = linData(1.05);

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes, recomputeAllStudyStatuses, computeStudyStatus } = await import("../../server/routes");
  const { EXPORT_TABLES } = await import("../../server/exportAllTables");
  const { unclassifiedTables } = await import("../../server/exportAll");
  const { purgeRule, unruledTables } = await import("../../server/customerPurge");
  const { studyRowToClient } = await import("../../server/studyPdf");
  const { studyReportHtml } = await import("../../server/pdfReport");
  const { attachLabRulesForPdf } = await import("../../server/labAcceptanceRules");
  const { computeStudyResults } = await import("../../client/src/lib/studyResults");
  const { CLIA_PRESETS } = await import("../../shared/cliaPresets");
  const { LEGACY_STUDIES } = await import("./regressionModelRows");
  const { MAIN_E71A8BFA_RESULTS } = await import("./regressionModelFixture");
  const ExcelJS = (await import("exceljs")).default as any;
  const JSZip = (await import("jszip")).default as any;
  const sqlite = (db as any).$client;
  const SAMPLES = process.env.B26_SAMPLES || "";

  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const ADMIN = process.env.ADMIN_SECRET!;
  const PW = ["Ru", "les", "26!"].join("-");
  const now = new Date().toISOString();
  const stamp = Date.now();
  const call = async (method: string, p: string, body?: unknown, token?: string, lab?: number) => {
    const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  const download = async (p: string, token?: string, lab?: number) => {
    const r = await fetch(base + p, { headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) } });
    return { status: r.status, buf: Buffer.from(await r.arrayBuffer()), disposition: r.headers.get("content-disposition") || "" };
  };
  const mkLab = async (tag: string) => {
    const email = `lar-${tag}-${stamp}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name: `Owner ${tag.toUpperCase()}`, hipaa_acknowledged: true });
    const prov = await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: `Made-up Rules Lab ${tag.toUpperCase()}`, plan: "hospital" });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
    const token = (await call("POST", "/api/auth/login", { email, password: PW })).body.token as string;
    return { email, token, labId: prov.body.labId as number, userId };
  };
  const addPerson = async (lab: { labId: number; userId: number }, tag: string, kind: "admin" | "editor" | "viewer" | "staff" | "member", name: string) => {
    const email = `lar-${tag}-${stamp}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, 'active', 1, ?, ?, ?)")
      .run(lab.labId, userId, kind === "admin" ? "admin" : "staff", now, now, now);
    sqlite.prepare("UPDATE users SET lab_id = ? WHERE id = ?").run(lab.labId, userId);
    if (kind === "staff") {
      const sl = (sqlite.prepare("SELECT id FROM staff_labs WHERE tier2_lab_id = ?").get(lab.labId) as any)?.id
        ?? Number(sqlite.prepare("INSERT INTO staff_labs (user_id, lab_name, clia_number, tier2_lab_id, created_at, updated_at) VALUES (?, 'Made-up', '99D0000026', ?, ?, ?)").run(lab.userId, lab.labId, now, now).lastInsertRowid);
      const emp = Number(sqlite.prepare("INSERT INTO staff_employees (lab_id, tier2_lab_id, user_id, last_name, first_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'Made', 'active', ?, ?)").run(sl, lab.labId, lab.userId, tag, now, now).lastInsertRowid);
      sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, status, seat_type, lab_id, staff_employee_id, permissions, invited_at, accepted_at) VALUES (?, ?, ?, 'active', 'staff_portal', ?, ?, '{"mode":"view_all"}', ?, ?)`).run(lab.userId, email, userId, lab.labId, emp, now, now);
    } else if (kind === "editor" || kind === "viewer") {
      sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, 'active')`)
        .run(lab.userId, email, userId, now, now, kind === "editor" ? '{"mode":"edit_all"}' : '{"mode":"view_all"}', `lar-${tag}-${stamp}`, lab.labId);
    }
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
    const token = (await call("POST", "/api/auth/login", { email, password: PW })).body.token as string;
    return { email, userId, token, name };
  };
  const GLU = CLIA_PRESETS.find((p: any) => p.label.startsWith("Glucose (")) as any;
  // The body VeritaCheck's form sends: the Glucose CLIA criterion (the laboratory's value under the lock) plus the study.
  const studyBody = (o: { studyType: string; dataPoints: string; testName?: string; draft?: boolean; extra?: Record<string, unknown> }) => ({
    testName: o.testName ?? "Glucose", instrument: A1, analyst: "Made Up", date: "2026-12-03", studyType: o.studyType,
    instruments: JSON.stringify(o.studyType === "method_comparison" ? [A1, B1] : [A1]),
    cliaAllowableError: GLU.value, teaIsPercentage: 1, teaUnit: "%", cliaAbsoluteFloor: GLU.absoluteFloor, cliaAbsoluteUnit: GLU.absoluteUnit, cliaPresetLabel: GLU.label,
    dataPoints: o.dataPoints, status: o.draft ? "draft" : "pass", createdAt: new Date().toISOString(), ...(o.extra ?? {}),
  });
  const COLS = "id, test_name, study_type, clia_allowable_error, tea_is_percentage, clia_absolute_floor, clia_preset_label, data_points, instruments, status, result, lifecycle_state, lab_rules_json, lab_criterion_analyte";
  const rowOf = (id: number) => sqlite.prepare(`SELECT ${COLS} FROM studies WHERE id = ?`).get(id) as any;
  const snapOf = (id: number) => { const j = rowOf(id)?.lab_rules_json; return j ? JSON.parse(j) : null; };

  try {
    const A = await mkLab("a");
    const B = await mkLab("b"); // another customer
    sqlite.prepare("UPDATE labs SET is_demo = 0 WHERE id IN (?, ?)").run(A.labId, B.labId);
    const L = `/api/labs/${A.labId}`;
    const R = `${L}/veritacheck/acceptance-rules`;
    const C = `${L}/veritacheck/acceptance-criteria`;
    const admin = await addPerson(A, "admin", "admin", "Ada Admin");
    const editor = await addPerson(A, "editor", "editor", "Edie Editor");
    const viewer = await addPerson(A, "viewer", "viewer", "Vic Viewer");
    const staff = await addPerson(A, "staff", "staff", "Stan Stafford");
    const support = await addPerson(B, "support", "member", "Sam Support");
    sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id = ?").run(support.userId);
    check("0. two labs and five people", A.labId > 0 && B.labId > 0 && [admin, editor, viewer, staff, support].every((p) => !!p.token));
    const save = (token: string, body: any, id?: number) => call(id ? "PUT" : "POST", id ? `${L}/studies/${id}` : `${L}/studies`, body, token, A.labId);

    // ── 1. Before any rule ──
    const pre = {
      mcGood: await save(editor.token, studyBody({ studyType: "method_comparison", dataPoints: MC_GOOD })),
      mcSteep: await save(editor.token, studyBody({ studyType: "method_comparison", dataPoints: MC_STEEP })),
      precHigh: await save(editor.token, studyBody({ studyType: "precision", dataPoints: PREC_HIGH })),
      linHigh: await save(editor.token, studyBody({ studyType: "linearity", dataPoints: LIN_HIGH })),
      draft: await save(editor.token, studyBody({ studyType: "method_comparison", dataPoints: MC_STEEP, draft: true })),
    };
    const preIds = Object.values(pre).map((r) => Number(r.body?.id));
    check("1. studies save before any rule (method comparison, precision, linearity, a draft)", preIds.every((n) => n > 0), JSON.stringify(Object.values(pre).map((r) => r.status)));
    check("1. the old gap: slope 1.07, CV 3.3% and recovery 105% all PASS on the CLIA criterion, and nothing holds them",
      rowOf(pre.mcSteep.body.id).status === "pass" && rowOf(pre.precHigh.body.id).status === "pass" && rowOf(pre.linHigh.body.id).status === "pass" && rowOf(pre.draft.body.id).status === "draft",
      JSON.stringify(preIds.map((id) => rowOf(id).status)));
    // The regression fixtures (made-up method comparisons, saved before the model choice), stored as a save stores them.
    const fixtureIds: number[] = [];
    for (const [key, s] of Object.entries(LEGACY_STUDIES) as Array<[string, any]>) {
      const status = computeStudyStatus(s.studyType, s.dataPoints, s.instruments, s.cliaAllowableError, s.teaIsPercentage !== 0, s.cliaAbsoluteFloor ?? null, "exclude");
      fixtureIds.push(Number(sqlite.prepare(`INSERT INTO studies (user_id, lab_id, test_name, instrument, analyst, date, study_type, clia_allowable_error, tea_is_percentage, tea_unit, clia_absolute_floor, clia_absolute_unit, data_points, instruments, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(A.userId, A.labId, s.testName, s.instrument, s.analyst, s.date, s.studyType, s.cliaAllowableError, s.teaIsPercentage, s.teaUnit, s.cliaAbsoluteFloor, s.cliaAbsoluteUnit, s.dataPoints, s.instruments, status, now).lastInsertRowid));
      void key;
    }
    const savedBefore = [...preIds, ...fixtureIds];
    const before = new Map(savedBefore.map((id) => [id, JSON.stringify(rowOf(id))]));
    check("1. every study saved before rules has none on it", savedBefore.every((id) => rowOf(id).lab_rules_json == null));

    // ── 2. The rules ──
    const slopeRule = { name: "Slope goal", studyType: "method_comparison", analyte: "Glucose", statistic: "mc_slope", comparison: "between", low: 0.95, high: 1.05, source: "CLSI EP09 and laboratory policy QA-26" };
    const addSlope = await call("POST", R, slopeRule, A.token, A.labId);
    const addCv = await call("POST", R, { name: "CV goal", studyType: "precision", statistic: "prec_cv", comparison: "at_most", high: 3, source: "Laboratory policy QA-27" }, admin.token, A.labId);
    const addRec = await call("POST", R, { name: "Recovery goal", studyType: "linearity", statistic: "lin_recovery", comparison: "between", low: 97, high: 103, source: "CLSI EP06" }, A.token, A.labId);
    const ruleIds = { slope: Number(addSlope.body.rule?.id), cv: Number(addCv.body.rule?.id), rec: Number(addRec.body.rule?.id) };
    check("2. the owner adds a slope rule for Glucose and a recovery rule; an admin adds a CV rule",
      addSlope.status === 200 && addCv.status === 200 && addRec.status === 200 && Object.values(ruleIds).every((n) => n > 0) && addRec.body.list?.rules?.length === 3,
      JSON.stringify([addSlope.body, addCv.status, addRec.status]).slice(0, 300));
    check("2. ... each reads back with its wording (Slope from 0.95 to 1.05, CV (%), every level at most 3%)",
      addSlope.body.rule.analyte === "Glucose" && addSlope.body.rule.statistic_text === "Slope" && addSlope.body.rule.rule_text === "from 0.95 to 1.05"
      && addCv.body.rule.statistic_text === "CV (%), every level" && addCv.body.rule.rule_text === "at most 3%" && addCv.body.rule.analyte === null, JSON.stringify(addCv.body.rule));
    const bad = await Promise.all([
      call("POST", R, { ...slopeRule, statistic: "prec_cv" }, A.token, A.labId),
      call("POST", R, { ...slopeRule, comparison: "slope * 2 < 3" }, A.token, A.labId),
      call("POST", R, { ...slopeRule, statistic: "mc_bias_at_point" }, A.token, A.labId),
      call("POST", R, { ...slopeRule, analyte: "Made-up Unlisted Analyte" }, A.token, A.labId),
      call("POST", R, { ...slopeRule, source: "Patient MRN 12345678 chart" }, A.token, A.labId),
      call("POST", R, { ...slopeRule, studyType: "lot_to_lot" }, A.token, A.labId),
      call("POST", R, { ...slopeRule, formula: "x/y", statistic: "custom" }, A.token, A.labId),
    ]);
    check("2. refused: another type's statistic, a formula as the comparison, a decision point missing, an analyte not on the list, patient information, an unsupported type, a typed statistic",
      bad.every((b) => b.status === 400) && bad[0].body.code === "BAD_STATISTIC" && bad[1].body.code === "BAD_COMPARISON" && bad[2].body.code === "DECISION_POINT_REQUIRED"
      && bad[3].body.code === "ANALYTE_NOT_ON_LIST" && bad[4].body.code === "PHI_REFUSED" && bad[5].body.code === "BAD_STUDY_TYPE" && bad[6].body.code === "BAD_STATISTIC", JSON.stringify(bad.map((b) => `${b.status} ${b.body.code}`)));
    const hist = (await call("GET", C, undefined, A.token, A.labId)).body.history.filter((h: any) => String(h.action).startsWith("rule_"));
    const audits = sqlite.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE entity_type = 'lab_acceptance_rule'").get() as any;
    check("2. each change is in the list's history (who, after) and writes the VeritaCheck audit row", hist.length === 3 && hist.every((h: any) => h.action === "rule_add" && h.after && h.who)
      && hist.some((h: any) => h.who === "Ada Admin" && h.after.includes("CV goal")) && audits.n === 3, `${hist.length} ${audits.n} ${JSON.stringify(hist[0])}`);

    // ── 3. Refusals ──
    const tryAdd = (token: string) => call("POST", R, { ...slopeRule, name: "Refused" }, token, A.labId);
    const tryPut = (token: string) => call("PUT", `${R}/${ruleIds.slope}`, { ...slopeRule, high: 1.2 }, token, A.labId);
    const tryDel = (token: string) => call("DELETE", `${R}/${ruleIds.slope}`, undefined, token, A.labId);
    const who = [editor, viewer, staff, support, { token: B.token, name: "Owner B" }];
    const adds = await Promise.all(who.map((p) => tryAdd(p.token))), puts = await Promise.all(who.map((p) => tryPut(p.token))), dels = await Promise.all(who.map((p) => tryDel(p.token)));
    check("3. an editor, a view-only seat, a Staff login, Veritas support and another lab's owner can't add, change or remove a rule",
      [...adds, ...puts, ...dels].every((r) => r.status === 403) && adds[0].body.code === "OWNER_OR_ADMIN_ONLY" && /veritas/i.test(String(adds[3].body.error)),
      [...adds, ...puts, ...dels].map((r) => r.status).join(" "));
    const bRule = await call("POST", `/api/labs/${B.labId}/veritacheck/acceptance-rules`, { ...slopeRule, analyte: null, name: "Lab B rule" }, B.token, B.labId);
    const crossPut = await call("PUT", `${R}/${bRule.body.rule?.id}`, { ...slopeRule, name: "Taken over" }, A.token, A.labId);
    const crossDel = await call("DELETE", `${R}/${bRule.body.rule?.id}`, undefined, A.token, A.labId);
    check("3. another lab's rule id is 404 here, and it is untouched", bRule.status === 200 && crossPut.status === 404 && crossDel.status === 404
      && (sqlite.prepare("SELECT name, removed_at FROM lab_acceptance_rules WHERE id = ?").get(bRule.body.rule.id) as any).name === "Lab B rule", `${crossPut.status} ${crossDel.status}`);
    const stRead = await call("GET", R, undefined, staff.token, A.labId), otherRead = await call("GET", R, undefined, B.token, A.labId);
    check("3. a Staff login reads the rules (no names, can't edit); another lab can't", stRead.status === 200 && stRead.body.rules.length === 3 && stRead.body.can_edit === false
      && !JSON.stringify(stRead.body).includes("Ada Admin") && otherRead.status === 403, `${stRead.status} ${otherRead.status}`);
    check("3. Lab A's rules are unchanged by all of it", (await call("GET", R, undefined, A.token, A.labId)).body.rules.map((r: any) => `${r.name}:${r.high}`).join(",") === "Slope goal:1.05,CV goal:3,Recovery goal:103");

    // ── 4. Evaluated (unlocked) ──
    const forStudy = await call("GET", `${R}/for-study?${new URLSearchParams({ studyType: "method_comparison", testName: "Glucose", presetLabel: GLU.label, assayType: "quantitative" })}`, undefined, editor.token, A.labId);
    check("4. the form asks which rules are in force: the slope rule for a Glucose method comparison", forStudy.status === 200 && forStudy.body.analyte === "Glucose" && forStudy.body.rules.length === 1 && forStudy.body.rules[0].id === ruleIds.slope && forStudy.body.locked === false);
    const s = {
      mcGood: await save(editor.token, studyBody({ studyType: "method_comparison", dataPoints: MC_GOOD })),
      mcSteep: await save(editor.token, studyBody({ studyType: "method_comparison", dataPoints: MC_STEEP })),
      precLow: await save(editor.token, studyBody({ studyType: "precision", dataPoints: PREC_LOW })),
      precHigh: await save(editor.token, studyBody({ studyType: "precision", dataPoints: PREC_HIGH })),
      linGood: await save(editor.token, studyBody({ studyType: "linearity", dataPoints: LIN_GOOD })),
      linHigh: await save(editor.token, studyBody({ studyType: "linearity", dataPoints: LIN_HIGH })),
      sodium: await save(editor.token, studyBody({ studyType: "method_comparison", dataPoints: MC_STEEP, testName: "Sodium", extra: { cliaPresetLabel: "Lab-defined" } })),
    };
    const id = Object.fromEntries(Object.entries(s).map(([k, v]) => [k, Number(v.body?.id)])) as Record<keyof typeof s, number>;
    check("4. seven new studies save", Object.values(s).every((r) => r.status === 200), JSON.stringify(Object.values(s).map((r) => [r.status, r.body?.error])));
    const ev = (sid: number) => { const st = studyRowToClient(sqlite.prepare("SELECT * FROM studies WHERE id = ?").get(sid)); const res = computeStudyResults(st) as any; attachLabRulesForPdf(sqlite, st, A.labId, res); return { st, res, ev: st._labRules }; };
    const g = ev(id.mcGood), st = ev(id.mcSteep);
    check("4. slope rule on method comparison: met at 1.01 (stored PASS), not met at 1.07 (CLIA PASS, stored FAIL)",
      g.ev?.outcomes[0].met === true && rowOf(id.mcGood).status === "pass" && st.res.overallPass === true && st.ev?.outcomes[0].met === false && rowOf(id.mcSteep).status === "fail"
      && s.mcSteep.body.status === "fail", `${g.ev?.outcomes[0].valueText} ${st.ev?.outcomes[0].valueText} ${rowOf(id.mcSteep).status}`);
    check("4. ... the snapshot holds the rule, the analyte and the source", snapOf(id.mcSteep)?.analyte === "Glucose" && snapOf(id.mcSteep)?.rules?.[0]?.source === "CLSI EP09 and laboratory policy QA-26");
    const pl = ev(id.precLow), ph = ev(id.precHigh);
    check("4. CV rule on precision: met at 1.41% (PASS), not met at 3.33% (CLIA PASS, stored FAIL)",
      pl.ev?.outcomes[0].met === true && rowOf(id.precLow).status === "pass" && ph.res.overallPass === true && ph.ev?.outcomes[0].met === false && rowOf(id.precHigh).status === "fail",
      `${pl.ev?.outcomes[0].valueText} | ${ph.ev?.outcomes[0].valueText}`);
    const lg = ev(id.linGood), lh = ev(id.linHigh);
    check("4. recovery rule on linearity: met at 100% (PASS), not met at 105% (CLIA PASS, stored FAIL)",
      lg.ev?.outcomes[0].met === true && rowOf(id.linGood).status === "pass" && lh.res.overallPass === true && lh.ev?.outcomes[0].met === false && rowOf(id.linHigh).status === "fail",
      `${lg.ev?.outcomes[0].valueText} | ${lh.ev?.outcomes[0].valueText}`);
    check("4. a rule for Glucose leaves a Sodium method comparison alone (no rules, CLIA PASS)", rowOf(id.sodium).lab_rules_json == null && rowOf(id.sodium).status === "pass");
    const viaApi = await call("GET", `${L}/studies/${id.mcSteep}`, undefined, viewer.token, A.labId);
    check("4. the study route gives the screen its rules (labRules) and the stored FAIL", viaApi.status === 200 && JSON.parse(viaApi.body.labRules).rules[0].id === ruleIds.slope && viaApi.body.status === "fail");
    const asideUnlocked = await save(editor.token, studyBody({ studyType: "method_comparison", dataPoints: MC_STEEP, extra: { labRulesSetAside: [{ ruleId: ruleIds.slope }] } }));
    const au = Number(asideUnlocked.body?.id);
    const auSnap = snapOf(au);
    check("4. unlocked, an editor sets the slope rule aside for one study: saved, not judged, CLIA PASS stands",
      asideUnlocked.status === 200 && auSnap?.rules[0].setAside?.byName === "Edie Editor" && auSnap.rules[0].setAside.locked === false && rowOf(au).status === "pass", JSON.stringify(auSnap));
    const asideAudit = sqlite.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE entity_type = 'study_rule_set_aside' AND entity_id = ?").get(String(au)) as any;
    check("4. ... with the VeritaCheck audit row", asideAudit.n === 1, String(asideAudit.n));

    // ── 5. Locked ──
    const lock = await call("POST", `${C}/lock`, { locked: true }, A.token, A.labId);
    check("5. the owner locks the list (B14a's lock)", lock.status === 200);
    const edAside = await save(editor.token, studyBody({ studyType: "method_comparison", dataPoints: MC_STEEP, extra: { labRulesSetAside: [{ ruleId: ruleIds.slope, reason: "Made-up reason" }] } }));
    check("5. locked: an editor can't set a rule aside (403 RULES_LOCKED)", edAside.status === 403 && edAside.body.code === "RULES_LOCKED", JSON.stringify(edAside.body));
    const legacy = await call("PUT", `/api/studies/${id.mcSteep}`, studyBody({ studyType: "method_comparison", dataPoints: MC_STEEP, extra: { labRulesSetAside: [{ ruleId: ruleIds.slope, reason: "Made-up reason" }] } }), A.token, A.labId);
    check("5. ... nor anyone through the older route", legacy.status === 403 && legacy.body.code === "RULES_LOCKED", JSON.stringify(legacy.body).slice(0, 200));
    const noReason = await save(A.token, studyBody({ studyType: "method_comparison", dataPoints: MC_STEEP, extra: { labRulesSetAside: [{ ruleId: ruleIds.slope }] } }));
    const phiReason = await save(A.token, studyBody({ studyType: "method_comparison", dataPoints: MC_STEEP, extra: { labRulesSetAside: [{ ruleId: ruleIds.slope, reason: "Patient MRN 12345678 chart" }] } }));
    check("5. the owner needs a reason, without patient information", noReason.status === 400 && noReason.body.code === "RULE_REASON_REQUIRED" && phiReason.status === 400 && phiReason.body.code === "PHI_REFUSED");
    const REASON = "Made-up reason: a new reagent formulation, slope reviewed by the director";
    const ownerAside = await save(A.token, studyBody({ studyType: "method_comparison", dataPoints: MC_STEEP, extra: { labRulesSetAside: [{ ruleId: ruleIds.slope, reason: REASON }] } }));
    const oa = Number(ownerAside.body?.id);
    check("5. the owner sets it aside with a reason: stored with who and the lock, study judged on CLIA alone", ownerAside.status === 200 && snapOf(oa)?.rules[0].setAside?.reason === REASON
      && snapOf(oa).rules[0].setAside.locked === true && snapOf(oa).rules[0].setAside.byName === "Owner A" && rowOf(oa).status === "pass", JSON.stringify(snapOf(oa)));
    const spAside = await call("PUT", `${L}/studies/${id.mcSteep}`, studyBody({ studyType: "method_comparison", dataPoints: MC_STEEP, extra: { labRulesSetAside: [{ ruleId: ruleIds.slope, reason: "x" }] } }), support.token, A.labId);
    check("5. Veritas support can't set a rule aside", spAside.status === 403 && /veritas/i.test(String(spAside.body.error)), JSON.stringify(spAside.body));
    const keepAside = await save(editor.token, studyBody({ studyType: "method_comparison", dataPoints: MC_STEEP, extra: { labRulesSetAside: [{ ruleId: ruleIds.slope }] } }), oa);
    check("5. an editor re-saves the owner's study with the set-aside it has: kept as it was made", keepAside.status === 200 && snapOf(oa)?.rules[0].setAside?.reason === REASON && rowOf(oa).status === "pass", JSON.stringify(keepAside.body).slice(0, 200));
    const noBody = await save(editor.token, studyBody({ studyType: "method_comparison", dataPoints: MC_STEEP }), oa);
    check("5. ... and a save that says nothing about set-asides keeps it too", noBody.status === 200 && snapOf(oa)?.rules[0].setAside?.reason === REASON);
    const edLocked = await save(editor.token, studyBody({ studyType: "precision", dataPoints: PREC_HIGH }));
    check("5. locked, an editor's study takes every rule (CV not met: FAIL)", edLocked.status === 200 && rowOf(edLocked.body.id).status === "fail");

    // ── 6. Frozen ──
    sqlite.prepare("UPDATE studies SET lifecycle_state = 'finalized', finalized_at = ?, finalized_signature = 'Made-up Director' WHERE id IN (?, ?)").run(now, id.mcSteep, id.precHigh);
    const signedSnap = rowOf(id.mcSteep).lab_rules_json, signedCv = rowOf(id.precHigh).lab_rules_json, unsignedSnap = rowOf(id.mcGood).lab_rules_json;
    const change = await call("PUT", `${R}/${ruleIds.slope}`, { ...slopeRule, low: 1.06, high: 1.1 }, A.token, A.labId);
    const remove = await call("DELETE", `${R}/${ruleIds.cv}`, undefined, admin.token, A.labId);
    check("6. the owner changes the slope rule to 1.06 to 1.10; an admin removes the CV rule (both in the history)", change.status === 200 && remove.status === 200
      && (await call("GET", C, undefined, A.token, A.labId)).body.history.filter((h: any) => h.action === "rule_change" || h.action === "rule_remove").length === 2);
    check("6. the signed studies keep the rules they were signed with, and their verdicts", rowOf(id.mcSteep).lab_rules_json === signedSnap && rowOf(id.precHigh).lab_rules_json === signedCv
      && rowOf(id.mcSteep).status === "fail" && rowOf(id.precHigh).status === "fail");
    const signedPut = await save(editor.token, studyBody({ studyType: "method_comparison", dataPoints: MC_STEEP }), id.mcSteep);
    check("6. a signed study can't be saved again (amendment workflow, as before)", signedPut.status === 409);
    check("6. an unsigned study keeps its snapshot until it is saved again", rowOf(id.mcGood).lab_rules_json === unsignedSnap && rowOf(id.mcGood).status === "pass");
    const resave = await save(editor.token, studyBody({ studyType: "method_comparison", dataPoints: MC_GOOD }), id.mcGood);
    check("6. ... saved again, it takes the changed rule (slope 1.01 is now outside 1.06 to 1.10: FAIL)", resave.status === 200 && snapOf(id.mcGood)?.rules[0].low === 1.06 && rowOf(id.mcGood).status === "fail");
    const amend = await call("POST", `${L}/studies/${id.mcSteep}/amend`, {}, A.token, A.labId);
    check("6. an amendment of the signed study carries the rules it was judged on", amend.status === 200 && rowOf(amend.body.id).lab_rules_json === signedSnap, `${amend.status}`);
    // A point exclusion is judged with the rules the study was saved with (routes.ts applyPointExclusion).
    const good2 = await save(editor.token, studyBody({ studyType: "method_comparison", dataPoints: MC_GOOD })); // slope 1.01, outside 1.06 to 1.10 now
    const mcExcl = await call("POST", `${L}/studies/${good2.body.id}/points/9/exclude`, { reason: "Made-up clot" }, editor.token, A.labId);
    check("6. a point excluded from a method comparison whose slope rule isn't met: still FAIL, no FAIL to PASS prompt", good2.body.status === "fail" && mcExcl.status === 200 && rowOf(good2.body.id).status === "fail", `${good2.body.status} ${mcExcl.status} ${rowOf(good2.body.id)?.status}`);
    const lvlExcl = await call("POST", `${L}/studies/${edLocked.body.id}/points/0/exclude`, { reason: "Made-up retest mismatch" }, editor.token, A.labId);
    check("6. excluding the precision level whose CV breaks the rule turns FAIL to PASS, so the director's justification is asked for (422)", lvlExcl.status === 422 && lvlExcl.body.requiresVerdictJustification === true && rowOf(edLocked.body.id).status === "fail", `${lvlExcl.status}`);
    const lvlJust = await call("POST", `${L}/studies/${edLocked.body.id}/points/0/exclude`, { reason: "Made-up retest mismatch", justification: "Made-up justification" }, A.token, A.labId);
    check("6. ... with it, the study passes: the rule is met on the level left", lvlJust.status === 200 && rowOf(edLocked.body.id).status === "pass", `${lvlJust.status} ${rowOf(edLocked.body.id).status}`);

    // ── 7. Stored verdicts ──
    const statusesBefore = new Map((sqlite.prepare("SELECT id, status FROM studies").all() as any[]).map((r) => [r.id, r.status]));
    const boot = recomputeAllStudyStatuses();
    const changed = (sqlite.prepare("SELECT id, status FROM studies").all() as any[]).filter((r) => statusesBefore.get(r.id) !== r.status);
    check("7. the boot recompute changes no stored verdict (with and without rules)", boot.fixed === 0 && changed.length === 0, `${JSON.stringify(boot)} ${JSON.stringify(changed)}`);
    check("7. every study saved before rules (the regression fixtures among them) reads back exactly as saved", savedBefore.every((sid) => JSON.stringify(rowOf(sid)) === before.get(sid)),
      JSON.stringify(savedBefore.filter((sid) => JSON.stringify(rowOf(sid)) !== before.get(sid))));
    const fixtureSame = (Object.keys(LEGACY_STUDIES) as string[]).every((k, i) => JSON.stringify(computeStudyResults(studyRowToClient(sqlite.prepare("SELECT * FROM studies WHERE id = ?").get(fixtureIds[i])) as any)) === JSON.stringify(MAIN_E71A8BFA_RESULTS[k]));
    check("7. ... and their results are the main fixture's, number for number", fixtureSame);
    const preApi = await call("GET", `${L}/studies/${pre.mcSteep.body.id}`, undefined, editor.token, A.labId);
    check("7. a study saved before rules has none on the screen (labRules null) and its PASS", preApi.status === 200 && preApi.body.labRules === null && preApi.body.status === "pass");

    // ── 8. The PDF, Excel and Word, export and purge ──
    const html = (sid: number) => { const x = ev(sid); return studyReportHtml(x.st, x.res); };
    const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/&quot;/g, "\"").replace(/&amp;/g, "&").replace(/\s+/g, " ");
    const steepT = text(html(id.mcSteep)), reviewAt = steepT.indexOf("Laboratory Director or Designee Review");
    check("8. PDF: the rules sentence is in the page-1 narrative, before the review block; the bold CLIA sentence still says every specimen passed",
      steepT.indexOf("The laboratory's own acceptance rules: Slope goal (Slope from 0.95 to 1.05): not met") > 0 && steepT.indexOf("The laboratory's own acceptance rules") < reviewAt
      && steepT.includes("All paired specimens satisfied this criterion.") && steepT.includes("overall result is FAIL. Final approval"), steepT.slice(0, 200));
    check("8. PDF: the rules table after the review block: name, statistic, rule, value, result, source", steepT.lastIndexOf("Laboratory Acceptance Rules") > reviewAt
      && /Slope goal Glucose Slope from 0\.95 to 1\.05 1\.0\d\d Not met CLSI EP09 and laboratory policy QA-26/.test(steepT), steepT.slice(steepT.lastIndexOf("Laboratory Acceptance Rules"), steepT.lastIndexOf("Laboratory Acceptance Rules") + 400));
    const count = (t: string, s: string) => t.split(s).length - 1;
    check("8. PDF: the rules page has one heading (the page title), not a second section label", count(steepT, "Laboratory Acceptance Rules") === 1, String(count(steepT, "Laboratory Acceptance Rules")));
    const withDev = ev(id.mcSteep); withDev.st._protocolDeviations = [{ id: 1, kind: "other", kind_other: "Made-up", done_instead: "Made-up", justification: "Made-up", recorded_by_name: "Made Up", recorded_at: now, carried_from_id: null }];
    const devT = text(studyReportHtml(withDev.st, withDev.res));
    check("8. PDF: with a protocol deviation on the page too, the title names both and each section keeps its own label",
      devT.includes("Protocol Deviations and Acceptance Rules") && count(devT, "Laboratory Acceptance Rules") === 1 && devT.includes("Protocol Deviations Recorded deviations"), devT.slice(devT.indexOf("Protocol Deviations and"), devT.indexOf("Protocol Deviations and") + 200));
    const oaT = text(html(oa));
    check("8. PDF: a rule set aside prints as set aside, with who, the lock and the reason", oaT.includes("Set aside") && oaT.includes(`Slope goal was set aside for this study by Owner A`) && oaT.includes(REASON) && oaT.includes("with the laboratory's acceptance criteria locked"));
    check("8. PDF: a study saved before rules prints no rules", !text(html(pre.mcSteep.body.id)).includes("acceptance rules") && !text(html(pre.mcSteep.body.id)).includes("Acceptance Rules"));
    const xl = await download(`${L}/studies/${id.precHigh}/export.xlsx`, A.token, A.labId);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(xl.buf);
    const cells: string[] = []; wb.getWorksheet("Summary").eachRow((row: any) => row.eachCell((c: any) => cells.push(String(c.value?.result ?? c.value ?? ""))));
    check("8. Excel: the Summary carries the rules (name, statistic, rule, value, result, source) and the overall FAIL",
      xl.status === 200 && cells.includes("Laboratory acceptance rules") && cells.includes("CV goal") && cells.includes("CV (%), every level") && cells.includes("at most 3%") && cells.includes("Not met")
      && cells.some((c) => c.startsWith("Laboratory policy QA-27")) && cells.includes("FAIL") && cells.includes("Result on the acceptance criterion"), cells.slice(0, 40).join(" | "));
    const dx = await download(`${L}/studies/${id.mcSteep}/export.docx`, A.token, A.labId);
    const docXml = await (await JSZip.loadAsync(dx.buf)).file("word/document.xml").async("string");
    const docT = Array.from(docXml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)).map((m: any) => m[1]).join(" ").replace(/&apos;/g, "'").replace(/\s+/g, " ");
    check("8. Word: the same sentence and rows", dx.status === 200 && docT.includes("Laboratory Acceptance Rules") && docT.includes("Slope goal") && docT.includes("Not met") && docT.includes("own acceptance rules"), docT.slice(0, 300));
    if (SAMPLES) {
      fs.mkdirSync(SAMPLES, { recursive: true });
      fs.writeFileSync(path.join(SAMPLES, "B26_precision_rules.xlsx"), xl.buf);
      fs.writeFileSync(path.join(SAMPLES, "B26_method_comparison_rules.docx"), dx.buf);
    }
    const orphan = Number(sqlite.prepare("INSERT INTO labs (lab_name, owner_user_id, created_at) VALUES ('Made-up Orphan Lab', ?, ?)").run(B.userId, now).lastInsertRowid);
    sqlite.prepare("INSERT INTO lab_acceptance_rules (lab_id, study_type, statistic, comparison, high, name, created_at) VALUES (?, 'precision', 'prec_cv', 'at_most', 5, 'Made-up', ?)").run(orphan, now);
    const purgeHeld = await call("POST", "/api/admin/purge-orphan-lab", { secret: ADMIN, labId: orphan, confirm: true });
    sqlite.prepare("DELETE FROM lab_acceptance_rules WHERE lab_id = ?").run(orphan);
    const purged = await call("POST", "/api/admin/purge-orphan-lab", { secret: ADMIN, labId: orphan, confirm: true });
    check("8. the orphan-lab purge counts a lab's rules as data, and purges the lab once it holds none", purgeHeld.status === 409 && purgeHeld.body.blockers?.["lab_acceptance_rules.lab_id"] === 1
      && purged.status === 200 && !sqlite.prepare("SELECT 1 FROM labs WHERE id = ?").get(orphan), `${purgeHeld.status} ${JSON.stringify(purgeHeld.body.blockers)} ${purged.status}`);
    check("8. the new table is in the lab's export and the customer purge", EXPORT_TABLES.lab_acceptance_rules?.scope.kind === "lab"
      && !unclassifiedTables(sqlite).includes("lab_acceptance_rules") && !unruledTables(sqlite).includes("lab_acceptance_rules") && purgeRule("lab_acceptance_rules")?.kind === "delete");
  } catch (err: any) {
    console.error(err);
    failures++;
  }
  server.close();
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
