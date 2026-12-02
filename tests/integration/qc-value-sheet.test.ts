// tests/integration/qc-value-sheet.test.ts
//
// STANDING integration test for QCVS (owner decision 2026-12-02, option 1; server/qcLotValueSheet.ts, shared/qcValueSheet.ts): a
// VeritaQC lot records which manufacturer value sheet its numbers came from, and the lab corrects them itself.
//   1. A new lot (and a changeover) without a value sheet is refused (400 VALUE_SHEET_REQUIRED) and with one is stored; a lot saved
//      before reads as not recorded. The old gap: the lab's only lot route that changes anything (PATCH) takes a status and nothing else.
//   2. A correction by a VeritaQC editor changes the values, writes one audit row per lot with before, after and the reason, and can put
//      the same values on the lab's other active lots with the same lot number and level in the same step. The other-lots list holds
//      exactly those.
//   3. A run entered after it is judged on the new range; a run stored before keeps its flags (a lot judged on the manufacturer's range
//      while it has fewer than establish_n runs: a value inside the new range and outside the old one).
//   4. Who may: another lab's lot 404, a view-only seat 403, a Staff login 403, Veritas support refused; a missing reason 400, a retired
//      lot 409, another control's lot 409; nothing is written by a refusal.
//   5. The admin route takes an optional mfrValueSource and keeps the stored one when it is left out.
//   6. The monthly review PDF prints the value sheet beside the manufacturer values and the correction with its date, who and why.
//
// Boots the REAL routes against a throwaway SQLite DB (made-up rows only). Run:
//   env DB_PATH=.tmp-qcvs.db JWT_SECRET=test-jwt-secret ADMIN_SECRET=test-admin-secret STRIPE_SECRET_KEY=sk_test_dummy STRIPE_WEBHOOK_SECRET=whsec_dummy npx tsx tests/integration/qc-value-sheet.test.ts

import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
import { registerRoutes } from "../../server/routes";
import { db } from "../../server/db";
import { buildMonthlyReviewPayload } from "../../server/qcMonthlyReviewPayload";
import { buildMonthlyReviewHTML } from "../../server/pdfQCMonthly";
import { CORRECTION_ENTITY } from "../../server/qcLotValueSheet";
import { CORRECTION_EFFECT } from "../../shared/qcValueSheet";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail: unknown = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  :: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
  if (!cond) failures++;
}

async function main() {
  const app = express();
  app.use(express.json());
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET!;
  const PW = ["Qc", "sheet", "41!"].join("-");
  const now = new Date().toISOString();
  const call = async (method: string, p: string, body?: unknown, token?: string) => {
    const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  const mkLab = async (tag: string) => {
    const email = `qcvs-${tag}-${Date.now()}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name: `Owner ${tag}`, hipaa_acknowledged: true });
    const prov = await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: `QC Value Sheet Lab ${tag}`, plan: "hospital", isWarehouse: true });
    return { email, token: reg.body.token as string, labId: prov.body.labId as number, userId: Number(reg.body.user?.id ?? reg.body.id) };
  };
  const addPerson = async (lab: { labId: number; userId: number }, tag: string, kind: "editor" | "staff" | "viewer", name: string) => {
    const email = `qcvs-${tag}-${Date.now()}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?,?, 'staff','active',1,?,?,?)").run(lab.labId, userId, now, now, now);
    sqlite.prepare("UPDATE users SET lab_id = ? WHERE id = ?").run(lab.labId, userId);
    if (kind === "staff") {
      const sl = Number(sqlite.prepare("INSERT INTO staff_labs (user_id, lab_name, clia_number, tier2_lab_id, created_at, updated_at) VALUES (?, 'Made-up', '99D0000000', ?, ?, ?)").run(lab.userId, lab.labId, now, now).lastInsertRowid);
      const emp = Number(sqlite.prepare("INSERT INTO staff_employees (lab_id, tier2_lab_id, user_id, last_name, first_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'Made', 'active', ?, ?)").run(sl, lab.labId, lab.userId, tag, now, now).lastInsertRowid);
      sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, status, seat_type, lab_id, staff_employee_id, permissions, invited_at, accepted_at) VALUES (?, ?, ?, 'active', 'staff_portal', ?, ?, '{"mode":"view_all"}', ?, ?)`).run(lab.userId, email, userId, lab.labId, emp, now, now);
    } else {
      sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, 'active')`)
        .run(lab.userId, email, userId, now, now, kind === "editor" ? '{"mode":"edit_all"}' : '{"mode":"view_all"}', `qcvs-${tag}-${Date.now()}`, lab.labId);
    }
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
    return { email, userId, name, token: (await call("POST", "/api/auth/login", { email, password: PW })).body.token as string };
  };
  const one = (sql: string, ...a: unknown[]) => sqlite.prepare(sql).get(...a) as any;
  const all = (sql: string, ...a: unknown[]) => sqlite.prepare(sql).all(...a) as any[];
  const valuesOf = (id: number) => one("SELECT mfr_mean, mfr_sd, mfr_sd_interval, mfr_range_low, mfr_range_high, mfr_value_source, updated_at FROM qc_control_lots WHERE id = ?", id);
  const audits = (id?: number) => id === undefined
    ? Number(one("SELECT COUNT(*) AS n FROM audit_log WHERE entity_type = ?", CORRECTION_ENTITY).n)
    : all("SELECT * FROM audit_log WHERE entity_type = ? AND entity_id = ? ORDER BY id", CORRECTION_ENTITY, String(id));

  try {
    const A = await mkLab("a"), X = await mkLab("x");
    sqlite.prepare("UPDATE labs SET is_demo = 0 WHERE id IN (?, ?)").run(A.labId, X.labId);
    const editor = await addPerson(A, "editor", "editor", "Edie Editor");
    const viewer = await addPerson(A, "viewer", "viewer", "Vic Viewer");
    const staff = await addPerson(A, "staff", "staff", "Stan Stafford");
    const L = `/api/labs/${A.labId}`;
    // While a lot has fewer than establish_n runs, the lab judges it on the manufacturer's range alone.
    const rs = await call("POST", "/api/admin/qc/rule-settings", { secret: ADMIN, labId: A.labId, establishingRules: "range" });
    check("0. setup: the lab judges a lot on the manufacturer's range while it establishes its own", rs.status === 200 && rs.body.after?.establishing_rules === "range", rs.body);

    // ── 1. A new lot asks for its value sheet ──
    const SHEET_MARCH = "NOVA-ONE REV 03.12.2026", SHEET_JUNE = "NOVA-ONE REV 06.24.2026";
    const lotBody = (over: any = {}) => ({ analyte: "Glucose (Analyzer A)", level: "Level 1", lot_number: "GL-4471", manufacturer: "Made-up Controls", mfr_mean: 100, mfr_sd: 2.5, mfr_range_low: 95, mfr_range_high: 105, ...over });
    const lotsBefore = Number(one("SELECT COUNT(*) AS n FROM qc_control_lots WHERE lab_id = ?", A.labId).n);
    const noSheet = await call("POST", `${L}/qc/control-lots`, lotBody(), A.token);
    const blankSheet = await call("POST", `${L}/qc/control-lots`, lotBody({ mfr_value_source: "   " }), A.token);
    const phiSheet = await call("POST", `${L}/qc/control-lots`, lotBody({ mfr_value_source: "MRN: 12345678" }), A.token);
    check("1. a new lot without a value sheet is refused, and nothing is stored", noSheet.status === 400 && noSheet.body.code === "VALUE_SHEET_REQUIRED" && blankSheet.body.code === "VALUE_SHEET_REQUIRED"
      && Number(one("SELECT COUNT(*) AS n FROM qc_control_lots WHERE lab_id = ?", A.labId).n) === lotsBefore, [noSheet, blankSheet.status]);
    check("1. ... and one that looks like patient information too", phiSheet.status === 400 && phiSheet.body.code === "PHI_REFUSED", phiSheet);
    const made = await call("POST", `${L}/qc/control-lots`, lotBody({ mfr_value_source: `  ${SHEET_MARCH} ` }), editor.token);
    const lotA = Number(made.body.lot?.id);
    check("1. with one it is stored as typed (trimmed) and the answer carries it", made.status === 200 && made.body.lot?.mfr_value_source === SHEET_MARCH && valuesOf(lotA).mfr_value_source === SHEET_MARCH, made.body);
    const listed = (await call("GET", `${L}/qc/lots`, undefined, staff.token)).body.lots as any[];
    check("1. the lot list carries it, read by any member", listed.find((l) => l.id === lotA)?.mfr_value_source === SHEET_MARCH);
    // The lab's other lots: the same control on a second analyzer, and lots that are not the same control.
    const mk = async (over: any) => Number((await call("POST", `${L}/qc/control-lots`, lotBody({ mfr_value_source: SHEET_MARCH, ...over }), A.token)).body.lot?.id);
    const lotB = await mk({ analyte: "Glucose (Analyzer B)" });
    const otherLevel = await mk({ analyte: "Glucose (Analyzer E)", level: "Level 2", mfr_mean: 300, mfr_sd: 8, mfr_range_low: 280, mfr_range_high: 320 });
    const otherLot = await mk({ analyte: "Glucose (Analyzer C)", lot_number: "GL-9000" });
    const retiredTwin = await mk({ analyte: "Glucose (Analyzer D)" });
    sqlite.prepare("UPDATE qc_control_lots SET status = 'retired', out_of_use_date = '2026-06-01' WHERE id = ?").run(retiredTwin);
    const elsewhere = Number((await call("POST", `/api/labs/${X.labId}/qc/control-lots`, lotBody({ mfr_value_source: SHEET_MARCH }), X.token)).body.lot?.id);
    // A lot saved before this build has no value sheet.
    const oldLot = Number(sqlite.prepare("INSERT INTO qc_control_lots (lab_id, analyte, level, lot_number, mfr_mean, mfr_sd, status, created_at, updated_at) VALUES (?, 'Sodium', 'Level 1', 'NA-1', 140, 2, 'active', ?, ?)").run(A.labId, now, now).lastInsertRowid);
    check("1. setup: the second analyzer's lot, lots of other controls, a retired twin and another lab's twin", [lotB, otherLevel, otherLot, retiredTwin, elsewhere].every((n) => n > 0));
    const oldListed = ((await call("GET", `${L}/qc/lots`, undefined, A.token)).body.lots as any[]).find((l) => l.id === oldLot);
    check("1. a lot saved before reads as not recorded (empty)", oldListed && oldListed.mfr_value_source === null, oldListed);
    // Changeover: the new lot's value sheet is required too.
    const coNo = await call("POST", `${L}/qc/control-lots/${oldLot}/changeover`, { lot_number: "NA-2", mfr_mean: 141, mfr_sd: 2, retire_prior: false }, A.token);
    const coYes = await call("POST", `${L}/qc/control-lots/${oldLot}/changeover`, { lot_number: "NA-2", mfr_mean: 141, mfr_sd: 2, retire_prior: false, mfr_value_source: "Made-up insert, revised 2026-09" }, A.token);
    check("1. a changeover without a value sheet is refused and with one is stored", coNo.status === 400 && coNo.body.code === "VALUE_SHEET_REQUIRED" && coYes.status === 200 && coYes.body.lot?.mfr_value_source === "Made-up insert, revised 2026-09", [coNo, coYes.body]);
    // The old gap: the lab's PATCH on a lot takes a status and nothing else, so before this a lab could not fix a lot's values.
    const patch = await call("PATCH", `${L}/qc/control-lots/${lotA}`, { mfr_mean: 100, mfr_range_low: 92, mfr_range_high: 108 }, A.token);
    check("1. the old gap: the lab's PATCH refuses values (status only) and leaves them", patch.status === 400 && valuesOf(lotA).mfr_range_low === 95, patch);

    // ── 3 (before). A run inside the new range and outside the old one is flagged on the March numbers ──
    const day = sqlite.prepare("SELECT date('now', '-1 day') AS d").get().d as string; // a day already past in every US zone
    const runBefore = await call("POST", `${L}/qc/results`, { control_lot_id: lotA, result_value: 107, result_date: day, instrument: "Analyzer A" }, A.token);
    const beforeId = Number(runBefore.body.result_id);
    check("3. before: 107 on the March range (95 to 105) is a rejection while the lab establishes its own", runBefore.status === 200 && runBefore.body.basis?.source === "manufacturer"
      && runBefore.body.violations.some((v: any) => v.rule_code === "MFR-range" && v.severity === "rejection"), runBefore.body);
    const storedBefore = JSON.stringify({ run: one("SELECT result_value, result_date, basis_mean, basis_sd, basis_source, rule_version_id, accepted_for_reporting FROM qc_results WHERE id = ?", beforeId), v: all("SELECT id, rule_code, severity, detail, superseded_at FROM qc_rule_violations WHERE qc_result_id = ? ORDER BY id", beforeId) });

    // ── 2. The correction screen's read, and the other-lots list ──
    const read = await call("GET", `${L}/qc/control-lots/${lotA}/manufacturer-values`, undefined, editor.token);
    const ids = (read.body.other_lots as any[]).map((o) => o.id);
    check("2. the other-lots list holds exactly the lab's other active lots with the same lot number and level", read.status === 200 && JSON.stringify(ids) === JSON.stringify([lotB]), { ids, lotB, otherLevel, otherLot, retiredTwin, elsewhere });
    check("2. ... and says what a correction changes, and that this editor may make it", read.body.effect === CORRECTION_EFFECT && read.body.can_correct === true && read.body.lot.mfr_value_source === SHEET_MARCH);
    const viewerRead = await call("GET", `${L}/qc/control-lots/${lotA}/manufacturer-values`, undefined, viewer.token);
    check("2. a view-only seat reads it and may not correct", viewerRead.status === 200 && viewerRead.body.can_correct === false, viewerRead.body);
    const staffRead = await call("GET", `${L}/qc/control-lots/${lotA}/manufacturer-values`, undefined, staff.token);
    check("2. a Staff login's read names nobody", staffRead.status === 200 && !/Edie|Vic|Stan|Owner/.test(JSON.stringify(staffRead.body)), staffRead.body);

    // ── 4. Refusals, before the correction: none writes anything ──
    const good = (over: any = {}) => ({ mfr_mean: 100, mfr_sd: 3, mfr_sd_interval: 2, mfr_range_low: 92, mfr_range_high: 108, mfr_value_source: SHEET_JUNE, reason: "The insert in the box is the June 24 revision; the lot held the March 12 numbers.", ...over });
    const snapshot = () => JSON.stringify([lotA, lotB, otherLevel, retiredTwin, elsewhere].map(valuesOf));
    const snap = snapshot(), auditsBefore = audits() as number;
    const P = (lab: number, lot: number) => `/api/labs/${lab}/qc/control-lots/${lot}/manufacturer-values`;
    const r: Record<string, any> = {
      otherLabOwn: await call("POST", P(X.labId, lotA), good(), X.token),
      otherLabsLot: await call("POST", P(A.labId, elsewhere), good(), editor.token),
      otherLabsReach: await call("POST", P(A.labId, lotA), good(), X.token),
      viewOnly: await call("POST", P(A.labId, lotA), good(), viewer.token),
      staffLogin: await call("POST", P(A.labId, lotA), good(), staff.token),
      noReason: await call("POST", P(A.labId, lotA), good({ reason: "  " }), editor.token),
      longReason: await call("POST", P(A.labId, lotA), good({ reason: "x".repeat(501) }), editor.token),
      phiReason: await call("POST", P(A.labId, lotA), good({ reason: "Patient name: Jane Example called it in" }), editor.token),
      noSheet: await call("POST", P(A.labId, lotA), good({ mfr_value_source: "" }), editor.token),
      badSd: await call("POST", P(A.labId, lotA), good({ mfr_sd: 0 }), editor.token),
      badRange: await call("POST", P(A.labId, lotA), good({ mfr_range_low: 110 }), editor.token),
      retired: await call("POST", P(A.labId, retiredTwin), good(), editor.token),
      notSameControl: await call("POST", P(A.labId, lotA), good({ apply_to_lot_ids: [lotB, otherLevel] }), editor.token),
      retiredAsOther: await call("POST", P(A.labId, lotA), good({ apply_to_lot_ids: [retiredTwin] }), editor.token),
      foreignAsOther: await call("POST", P(A.labId, lotA), good({ apply_to_lot_ids: [elsewhere] }), editor.token),
      noChange: await call("POST", P(A.labId, lotA), good({ mfr_mean: 100, mfr_sd: 2.5, mfr_range_low: 95, mfr_range_high: 105, mfr_value_source: SHEET_MARCH }), editor.token),
    };
    check("4. another lab's lot answers 404 (from its own lab, and named in this lab)", r.otherLabOwn.status === 404 && r.otherLabsLot.status === 404, [r.otherLabOwn.status, r.otherLabsLot.status]);
    check("4. another lab's owner can't reach this lab at all", r.otherLabsReach.status === 403, r.otherLabsReach.status);
    check("4. a view-only seat 403, a Staff login 403", r.viewOnly.status === 403 && r.staffLogin.status === 403, [r.viewOnly, r.staffLogin]);
    check("4. a missing reason 400 REASON_REQUIRED, a long one 400, one with patient information 400", r.noReason.status === 400 && r.noReason.body.code === "REASON_REQUIRED"
      && r.longReason.body.code === "REASON_TOO_LONG" && r.phiReason.body.code === "PHI_REFUSED", [r.noReason.body, r.longReason.body, r.phiReason.body]);
    check("4. a missing value sheet 400, an SD of 0 400, a low above the high 400", r.noSheet.body.code === "VALUE_SHEET_REQUIRED" && r.badSd.status === 400 && r.badRange.body.code === "BAD_RANGE", [r.noSheet.body, r.badSd.body, r.badRange.body]);
    check("4. a retired lot can't be corrected (409)", r.retired.status === 409 && r.retired.body.code === "LOT_RETIRED", r.retired.body);
    check("4. another control's lot, a retired twin or another lab's twin can't take the values (409, named)", r.notSameControl.status === 409 && r.notSameControl.body.code === "NOT_SAME_CONTROL"
      && JSON.stringify(r.notSameControl.body.lot_ids) === JSON.stringify([otherLevel]) && r.retiredAsOther.status === 409 && r.foreignAsOther.status === 409, [r.notSameControl.body, r.retiredAsOther.status, r.foreignAsOther.status]);
    check("4. the values on file again: 400 NO_CHANGE", r.noChange.status === 400 && r.noChange.body.code === "NO_CHANGE", r.noChange.body);
    check("4. no refusal changed a lot or wrote an audit row", snapshot() === snap && audits() === auditsBefore);

    // Veritas support: sets the lab up (a lot, with its value sheet) but can't correct one.
    const support = await mkLab("support");
    sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id = ?").run(support.userId);
    sqlite.prepare("UPDATE labs SET vls_support_access = 1 WHERE id = ?").run(A.labId);
    const sLot = await call("POST", `${L}/qc/control-lots`, lotBody({ analyte: "Potassium", lot_number: "K-1", mfr_mean: 4, mfr_sd: 0.1, mfr_range_low: 3.8, mfr_range_high: 4.2, mfr_value_source: "Made-up insert REV 1" }), support.token);
    const sCorr = await call("POST", P(A.labId, lotA), good(), support.token);
    const sRead = await call("GET", P(A.labId, lotA), undefined, support.token);
    check("4. Veritas support adds a lot with its value sheet, reads the values, and is refused the correction", sLot.status === 200 && sRead.status === 200 && sRead.body.can_correct === false
      && sCorr.status === 403 && /veritas/i.test(String(sCorr.body.error)) && snapshot() === snap, [sLot.status, sRead.body.can_correct, sCorr]);

    // ── 2. The correction, put on the second analyzer's lot in the same step ──
    const corr = await call("POST", P(A.labId, lotA), good({ apply_to_lot_ids: [lotB] }), editor.token);
    const vA = valuesOf(lotA), vB = valuesOf(lotB);
    check("2. a VeritaQC editor corrects the values; the second analyzer's lot takes them in the same step", corr.status === 200 && corr.body.applied?.length === 1 && corr.body.applied[0].id === lotB
      && [vA, vB].every((v) => v.mfr_sd === 3 && v.mfr_range_low === 92 && v.mfr_range_high === 108 && v.mfr_value_source === SHEET_JUNE && v.mfr_mean === 100), { corr: corr.body, vA, vB });
    check("2. the answer lists the lab's other active lots with that lot number and level, and what a correction changes", JSON.stringify((corr.body.other_lots as any[]).map((o) => o.id)) === JSON.stringify([lotB]) && corr.body.effect === CORRECTION_EFFECT);
    check("2. lots that aren't the same control are untouched", valuesOf(otherLevel).mfr_value_source === SHEET_MARCH && valuesOf(elsewhere).mfr_range_low === 95 && valuesOf(retiredTwin).mfr_range_low === 95);
    const aA = audits(lotA) as any[], aB = audits(lotB) as any[];
    const parse = (row: any) => ({ before: JSON.parse(row.before_json), after: JSON.parse(row.after_json) });
    const pA = aA.length ? parse(aA[0]) : null, pB = aB.length ? parse(aB[0]) : null;
    check("2. one audit row per lot, by the editor, with before, after and the reason", aA.length === 1 && aB.length === 1 && aA[0].user_id === editor.userId && aA[0].module === "veritaqc"
      && pA!.before.mfr_range_low === 95 && pA!.before.mfr_value_source === SHEET_MARCH && pA!.after.mfr_range_low === 92 && pA!.after.mfr_value_source === SHEET_JUNE
      && pA!.after.reason === good().reason && pA!.after.applied_with_lot_id === null && pB!.after.applied_with_lot_id === lotA && pB!.after.reason === good().reason
      && /^\d{4}-\d{2}-\d{2}$/.test(String(pA!.after.lab_day)) && pA!.after.lab_id === A.labId, { aA, aB });

    // ── 3. What the correction changes ──
    const runAfter = await call("POST", `${L}/qc/results`, { control_lot_id: lotA, result_value: 107, result_date: day, instrument: "Analyzer A" }, A.token);
    check("3. a run entered after it is judged on the new range: 107 is inside 92 to 108, no flag", runAfter.status === 200 && runAfter.body.violations.length === 0 && runAfter.body.basis?.source === "manufacturer", runAfter.body);
    const runOutside = await call("POST", `${L}/qc/results`, { control_lot_id: lotA, result_value: 109, result_date: day, instrument: "Analyzer A" }, A.token);
    check("3. ... and outside the new range is still a rejection", runOutside.body.violations?.some((v: any) => v.rule_code === "MFR-range"), runOutside.body);
    const runB = await call("POST", `${L}/qc/results`, { control_lot_id: lotB, result_value: 107, result_date: day, instrument: "Analyzer B" }, A.token);
    check("3. the second analyzer's lot judges on the new range too", runB.status === 200 && runB.body.violations.length === 0, runB.body);
    const storedAfter = JSON.stringify({ run: one("SELECT result_value, result_date, basis_mean, basis_sd, basis_source, rule_version_id, accepted_for_reporting FROM qc_results WHERE id = ?", beforeId), v: all("SELECT id, rule_code, severity, detail, superseded_at FROM qc_rule_violations WHERE qc_result_id = ? ORDER BY id", beforeId) });
    check("3. the run stored before keeps its flag, its basis and its verdict, row for row", storedAfter === storedBefore, { storedBefore, storedAfter });
    const listedRuns = (await call("GET", `${L}/qc/results?control_lot_id=${lotA}&limit=50`, undefined, A.token)).body.results as any[];
    check("3. ... and the run list still shows it flagged", listedRuns.find((x) => x.id === beforeId)?.violations?.some((v: any) => v.rule_code === "MFR-range"), listedRuns.find((x) => x.id === beforeId));

    // ── 5. The admin route ──
    const adm = (extra: any) => call("POST", "/api/admin/qc/set-lot-mfr-values", { secret: ADMIN, labId: A.labId, lotNumber: "NA-1", analyteContains: "Sodium", level: "Level 1", mfrMean: 140, mfrSd: 2, ...extra });
    const a1 = await adm({});
    check("5. the admin route left without mfrValueSource keeps the stored one (none here)", a1.status === 200 && valuesOf(oldLot).mfr_value_source === null, a1.body);
    const a2 = await adm({ mfrValueSource: "Made-up insert REV 07.2026" });
    const a3 = await adm({ mfrMean: 141 });
    check("5. ... takes one when sent, and keeps it on the next call that leaves it out", a2.status === 200 && a2.body.after?.[0]?.mfr_value_source === "Made-up insert REV 07.2026"
      && a3.status === 200 && valuesOf(oldLot).mfr_value_source === "Made-up insert REV 07.2026" && valuesOf(oldLot).mfr_mean === 141, [a2.body, a3.body]);

    // ── 6. The monthly review PDF ──
    const labRow = one("SELECT id, lab_name, clia_number FROM labs WHERE id = ?", A.labId);
    const corrDay = String(pA!.after.lab_day);
    const [y, m] = corrDay.split("-").map(Number);
    const pay = buildMonthlyReviewPayload(sqlite, A.labId, one("SELECT * FROM qc_control_lots WHERE id = ?", lotA), labRow, y, m);
    const c = pay.valueCorrections ?? [];
    check("6. the month's payload carries the value sheet and the correction: its date, who and why", pay.lot.mfr_value_source === SHEET_JUNE && c.length === 1 && c[0].day === corrDay
      && c[0].by === "Edie Editor" && c[0].reason === good().reason && c[0].changes.join("; ") === `SD 2.5, now 3; Range 95 to 105, now 92 to 108; Value sheet ${SHEET_MARCH}, now ${SHEET_JUNE}`, pay.valueCorrections);
    const html = buildMonthlyReviewHTML(pay);
    check("6. the PDF prints the value sheet beside the manufacturer values, and the correction box", html.includes(`Value sheet: ${SHEET_JUNE}`) && html.includes("MANUFACTURER VALUES CORRECTED THIS MONTH")
      && html.includes("Edie Editor") && html.includes("The insert in the box is the June 24 revision") && html.includes("runs stored before it keep the flags they were given"));
    const ack = html.indexOf("MONTHLY REVIEW ATTESTATION"), box = html.indexOf("MANUFACTURER VALUES CORRECTED THIS MONTH"), chart = html.indexOf("Levey-Jennings Chart");
    check("6. the correction box sits above the attestation, which stays before the chart (page 1)", box > 0 && box < ack && ack < chart, { box, ack, chart });
    const otherMonth = buildMonthlyReviewPayload(sqlite, A.labId, one("SELECT * FROM qc_control_lots WHERE id = ?", lotA), labRow, m === 1 ? y - 1 : y, m === 1 ? 12 : m - 1);
    check("6. a month without a correction prints none", (otherMonth.valueCorrections ?? []).length === 0 && !buildMonthlyReviewHTML(otherMonth).includes("CORRECTED THIS MONTH"));
    const legacy = Number(sqlite.prepare("INSERT INTO qc_control_lots (lab_id, analyte, level, lot_number, mfr_mean, mfr_sd, status, created_at, updated_at) VALUES (?, 'Chloride', 'Level 1', 'CL-1', 100, 2, 'active', ?, ?)").run(A.labId, now, now).lastInsertRowid);
    const unrec = buildMonthlyReviewHTML(buildMonthlyReviewPayload(sqlite, A.labId, one("SELECT * FROM qc_control_lots WHERE id = ?", legacy), labRow, y, m));
    check("6. a lot saved before prints 'Value sheet: not recorded'", unrec.includes("Value sheet: not recorded") && !unrec.includes("CORRECTED THIS MONTH"));
    check("6. no em or en dash in what the PDF adds", !new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`).test(html.slice(html.indexOf("Manufacturer mean"), html.indexOf("MONTHLY REVIEW ATTESTATION"))));
  } finally {
    server.close();
  }
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
