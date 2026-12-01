// tests/integration/lab-acceptance-criteria.test.ts
//
// STANDING integration test for B14a: VeritaCheck acceptance criteria a laboratory sets and locks (server/labAcceptanceCriteria.ts,
// shared/labAcceptanceCriteria.ts). Boots the REAL routes on a throwaway SQLite DB (made-up labs, people and values only) and proves:
//   1. Before the list exists: studies are saved (a passing and a failing study, a draft, a signed one, a precision study); the old
//      gap: anyone with edit saves any criterion, and nothing a laboratory sets holds a study to its value.
//   2. The list: every CLIA analyte reads "CLIA default"; the owner and an admin change one, add one, put one back; each change
//      writes the history (before and after) and the VeritaCheck audit row; bad values and patient information are refused.
//   3. Refusals: an editor, a view-only seat, a Staff login, Veritas support and another lab's owner can't change the list or the
//      lock; a limited Staff login reads it without names.
//   4. Unlocked: a new study starts from the laboratory's value (the form asks for-study) and anyone with edit saves another one,
//      as today; nothing is written on the study.
//   5. Locked: a new study must carry the laboratory's value for its test's analyte; an editor's other value is refused (403
//      CRITERIA_LOCKED), on the older route too; the owner or an admin sets it aside only with a reason (stored, audited, no patient
//      information); precision, LoQ and agreement limits hold their study types. Never held to nothing (owner 2026-12-01): a test
//      on no analyte of the list, another analyte's preset, or a limit the list doesn't hold is refused to an editor and saved by
//      the owner or an admin only with a reason. The study records which limit it used (precision CV, SD as 2 SD, the allowable
//      total error standing in for a bias limit).
//   6. Existing studies don't move: every study saved before the list and the lock reads back exactly as saved, criterion and
//      verdict; an edit that keeps a stored criterion saves; an amendment keeps the override record.
//   7. The study PDF prints the override and its reason after the review block; a study without one prints as before. Both new
//      tables are in the lab's export and the customer purge.
// Run: npm run test:lab-acceptance-criteria

import http from "node:http";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}

const AN = "Made-up Analyzer";
const grid = (pairs: Array<[number, number]>) => JSON.stringify(pairs.map(([e, v], i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [AN]: v } })));
// Creatinine within 10% (and the 0.2 mg/dL floor) at every level: PASS on the CLIA default; 9% high at 2.0 fails the lab's 8%.
const CREAT_PASS = grid([[0.8, 0.85], [2.0, 2.18], [6.0, 6.3]]);
const CREAT_FAIL = grid([[0.8, 1.3], [2.0, 2.9], [6.0, 7.5]]);

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { EXPORT_TABLES } = await import("../../server/exportAllTables");
  const { unclassifiedTables } = await import("../../server/exportAll");
  const { purgeRule, unruledTables } = await import("../../server/customerPurge");
  const { studyRowToClient } = await import("../../server/studyPdf");
  const { buildCalVerHTML } = await import("../../server/pdfReport");
  const { attachCriterionOverrideForPdf } = await import("../../server/labAcceptanceCriteria");
  const { computeStudyResults } = await import("../../client/src/lib/studyResults");
  const { CLIA_PRESETS } = await import("../../shared/cliaPresets");
  const sqlite = (db as any).$client;

  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const ADMIN = process.env.ADMIN_SECRET!;
  const PW = ["Crit", "eria", "77!"].join("-");
  const now = new Date().toISOString();
  const stamp = Date.now();
  const call = async (method: string, p: string, body?: unknown, token?: string, lab?: number) => {
    const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  const mkLab = async (tag: string) => {
    const email = `lac-${tag}-${stamp}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name: `Owner ${tag.toUpperCase()}`, hipaa_acknowledged: true });
    const prov = await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: `Criteria Lab ${tag}`, plan: "hospital" });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
    const token = (await call("POST", "/api/auth/login", { email, password: PW })).body.token as string;
    return { email, token, labId: prov.body.labId as number, userId };
  };
  const addPerson = async (lab: { labId: number; userId: number }, tag: string, kind: "admin" | "editor" | "viewer" | "staff" | "member", name: string) => {
    const email = `lac-${tag}-${stamp}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, 'active', 1, ?, ?, ?)")
      .run(lab.labId, userId, kind === "admin" ? "admin" : "staff", now, now, now);
    sqlite.prepare("UPDATE users SET lab_id = ? WHERE id = ?").run(lab.labId, userId);
    if (kind === "staff") {
      const sl = (sqlite.prepare("SELECT id FROM staff_labs WHERE tier2_lab_id = ?").get(lab.labId) as any)?.id
        ?? Number(sqlite.prepare("INSERT INTO staff_labs (user_id, lab_name, clia_number, tier2_lab_id, created_at, updated_at) VALUES (?, 'Made-up', '99D0000001', ?, ?, ?)").run(lab.userId, lab.labId, now, now).lastInsertRowid);
      const emp = Number(sqlite.prepare("INSERT INTO staff_employees (lab_id, tier2_lab_id, user_id, last_name, first_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'Made', 'active', ?, ?)").run(sl, lab.labId, lab.userId, tag, now, now).lastInsertRowid);
      sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, status, seat_type, lab_id, staff_employee_id, permissions, invited_at, accepted_at) VALUES (?, ?, ?, 'active', 'staff_portal', ?, ?, '{"mode":"view_all"}', ?, ?)`).run(lab.userId, email, userId, lab.labId, emp, now, now);
    } else if (kind === "editor" || kind === "viewer") {
      sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, 'active')`)
        .run(lab.userId, email, userId, now, now, kind === "editor" ? '{"mode":"edit_all"}' : '{"mode":"view_all"}', `lac-${tag}-${stamp}`, lab.labId);
    }
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
    const token = (await call("POST", "/api/auth/login", { email, password: PW })).body.token as string;
    return { email, userId, token, name };
  };
  const presetOf = (analyte: string) => CLIA_PRESETS.find((p: any) => p.label.split(" (")[0] === analyte) as any;
  // The body VeritaCheck's form sends (handleSubmit / Save Draft): the criterion from the picker plus the study.
  const studyBody = (o: { testName: string; studyType?: string; value: number; pct?: boolean; floor?: number | null; floorUnit?: string | null; unit?: string; label?: string | null; dataPoints?: string; draft?: boolean; extra?: Record<string, unknown> }) => ({
    testName: o.testName, instrument: AN, analyst: "Made Up", date: "2026-11-30", studyType: o.studyType ?? "cal_ver", instruments: JSON.stringify([AN]),
    cliaAllowableError: o.value, teaIsPercentage: o.pct === false ? 0 : 1, teaUnit: o.unit ?? (o.pct === false ? "mg/dL" : "%"),
    cliaAbsoluteFloor: o.floor ?? null, cliaAbsoluteUnit: o.floorUnit ?? null, cliaPresetLabel: o.label ?? null,
    dataPoints: o.dataPoints ?? CREAT_PASS, status: o.draft ? "draft" : "pass", createdAt: new Date().toISOString(), ...(o.extra ?? {}),
  });
  const CREAT = presetOf("Creatinine");
  const creatClia = { value: CREAT.value, floor: CREAT.absoluteFloor, floorUnit: CREAT.absoluteUnit, label: CREAT.label };
  const STUDY_COLS = "id, test_name, study_type, clia_allowable_error, tea_is_percentage, tea_unit, clia_absolute_floor, clia_absolute_unit, clia_preset_label, data_points, status, lifecycle_state, lab_criterion_analyte, criterion_override_reason";
  const rowOf = (id: number) => sqlite.prepare(`SELECT ${STUDY_COLS} FROM studies WHERE id = ?`).get(id) as any;

  try {
    const A = await mkLab("a");
    const B = await mkLab("b"); // another customer
    sqlite.prepare("UPDATE labs SET is_demo = 0 WHERE id IN (?, ?)").run(A.labId, B.labId);
    const L = `/api/labs/${A.labId}`;
    const C = `${L}/veritacheck/acceptance-criteria`;
    const admin = await addPerson(A, "admin", "admin", "Ada Admin");
    const editor = await addPerson(A, "editor", "editor", "Edie Editor");
    const viewer = await addPerson(A, "viewer", "viewer", "Vic Viewer");
    const staff = await addPerson(A, "staff", "staff", "Stan Stafford");
    const support = await addPerson(B, "support", "member", "Sam Support");
    sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id = ?").run(support.userId);
    check("0. two labs and five people", A.labId > 0 && B.labId > 0 && !!admin.token && !!editor.token && !!viewer.token && !!staff.token && !!support.token);

    // ── 1. Before the list exists ──
    const save = (token: string, body: any, id?: number) => call(id ? "PUT" : "POST", id ? `${L}/studies/${id}` : `${L}/studies`, body, token, A.labId);
    const s1 = await save(editor.token, studyBody({ testName: "Creatinine", ...creatClia }));
    const s2 = await save(editor.token, studyBody({ testName: "Creatinine", ...creatClia, dataPoints: CREAT_FAIL }));
    const s3 = await save(editor.token, studyBody({ testName: "Creatinine", ...creatClia, draft: true }));
    const s4 = await save(editor.token, studyBody({ testName: "Creatinine", ...creatClia }));
    const s5 = await save(editor.token, studyBody({ testName: "Glucose", value: 0.05, label: "Lab-defined" }));
    const ids = [s1, s2, s3, s4, s5].map((r) => Number(r.body?.id));
    check("1. studies save before the list exists (pass, fail, draft, to sign, lab-defined)", ids.every((n) => n > 0), JSON.stringify([s1, s2, s3, s4, s5].map((r) => r.status)));
    sqlite.prepare("UPDATE studies SET lifecycle_state = 'finalized', finalized_at = ?, finalized_signature = 'Made-up Director' WHERE id = ?").run(now, ids[3]);
    const before = new Map(ids.map((id) => [id, rowOf(id)]));
    check("1. ... their verdicts are the ones the data gives", before.get(ids[0]).status === "pass" && before.get(ids[1]).status === "fail" && before.get(ids[2]).status === "draft");
    const gap = await save(editor.token, studyBody({ testName: "Creatinine", value: 0.3, label: "Lab-defined" }));
    check("1. the old gap: an editor saves Creatinine at ±30%, and nothing the lab sets holds it", gap.status === 200 && rowOf(gap.body.id).clia_allowable_error === 0.3, String(gap.status));

    // ── 2. The list ──
    const read0 = await call("GET", C, undefined, A.token, A.labId);
    const creat0 = read0.body.rows?.find((r: any) => r.analyte === "Creatinine");
    check("2. every CLIA analyte is on the list as its CLIA default, unlocked, and the owner can edit", read0.status === 200 && read0.body.locked === false && read0.body.can_edit === true
      && read0.body.rows.length >= 80 && read0.body.rows.filter((r: any) => r.status === "clia_default").length >= 75 && creat0?.status === "clia_default" && creat0?.tea_text === "±10% or ±0.2 mg/dL (greater)", JSON.stringify(creat0));
    check("2. ... the lab-set analytes with no CLIA limit are on it too", read0.body.rows.some((r: any) => r.analyte === "Lipase" && r.status === "no_clia_limit"));
    const setCreat = await call("PUT", C, { analyte: "Creatinine", teaPercent: 8, teaUnits: 0.2, teaUnit: "mg/dL", precisionKind: "cv", precisionValue: 4, source: "CLSI EP15-A3 and laboratory policy QA-12" }, A.token, A.labId);
    const creat1 = setCreat.body.settings?.rows?.find((r: any) => r.analyte === "Creatinine");
    check("2. the owner sets Creatinine to ±8% or ±0.2 mg/dL, CV 4%, with a source", setCreat.status === 200 && creat1?.status === "laboratory" && creat1?.tea_text === "±8% or ±0.2 mg/dL (greater)"
      && creat1?.stored?.precision?.value === 4 && creat1?.stored?.source === "CLSI EP15-A3 and laboratory policy QA-12", JSON.stringify(setCreat.body).slice(0, 300));
    const byAdmin = await call("PUT", C, { analyte: "Creatinine", teaPercent: 8, teaUnits: 0.2, teaUnit: "mg/dL", precisionKind: "cv", precisionValue: 5, biasPercent: 6, source: "CLSI EP15-A3 and laboratory policy QA-12" }, admin.token, A.labId);
    check("2. an admin changes it too (precision CV 5%, bias 6%)", byAdmin.status === 200 && byAdmin.body.settings.rows.find((r: any) => r.analyte === "Creatinine").stored.bias.value === 0.06, JSON.stringify(byAdmin.body).slice(0, 200));
    const same = await call("PUT", C, { analyte: "Creatinine", teaPercent: 8, teaUnits: 0.2, teaUnit: "mg/dL", precisionKind: "cv", precisionValue: 5, biasPercent: 6, source: "CLSI EP15-A3 and laboratory policy QA-12" }, admin.token, A.labId);
    check("2. saving the same values again changes nothing", same.status === 400 && same.body.code === "NO_CHANGE");
    const addAmm = await call("PUT", C, { analyte: "Ammonia", add: true, teaPercent: 15, source: "Laboratory policy" }, A.token, A.labId);
    const addAgain = await call("PUT", C, { analyte: "ammonia", add: true, teaPercent: 12 }, A.token, A.labId);
    const addEmpty = await call("PUT", C, { analyte: "Lactate", add: true }, A.token, A.labId);
    check("2. the owner adds an analyte the list doesn't carry; not twice, and not with no limit", addAmm.status === 200 && addAmm.body.settings.rows.some((r: any) => r.analyte === "Ammonia" && r.added_by_lab)
      && addAgain.status === 409 && addEmpty.status === 400 && addEmpty.body.code === "LIMIT_REQUIRED", `${addAmm.status} ${addAgain.status} ${addEmpty.status}`);
    const noSuch = await call("PUT", C, { analyte: "Unobtainium", teaPercent: 5 }, A.token, A.labId);
    check("2. an analyte not on the list isn't changed without adding it", noSuch.status === 404 && noSuch.body.code === "NO_SUCH_ANALYTE");
    const bads = await Promise.all([
      call("PUT", C, { analyte: "Sodium", teaUnits: 3 }, A.token, A.labId),
      call("PUT", C, { analyte: "Sodium", teaPercent: 120 }, A.token, A.labId),
      call("PUT", C, { analyte: "Sodium", biasPercent: 2, biasUnits: 1, biasUnit: "mmol/L" }, A.token, A.labId),
      call("PUT", C, { analyte: "Sodium", precisionKind: "sd", precisionValue: 1 }, A.token, A.labId),
      call("PUT", C, { analyte: "Sodium", teaUnits: 3, teaUnit: "mmol/L", source: "Patient name: Made Up, MRN 12345678" }, A.token, A.labId),
    ]);
    check("2. bad values are refused: units with no unit, a percent over 100, bias both ways, an SD with no unit", bads.slice(0, 4).every((r) => r.status === 400), bads.map((r) => `${r.status} ${r.body.code}`).join(" | "));
    check("2. ... and patient information in the source", bads[4].status === 400 && bads[4].body.code === "PHI_REFUSED", JSON.stringify(bads[4].body));
    await call("PUT", C, { analyte: "Sodium", teaUnits: 3, teaUnit: "mmol/L" }, A.token, A.labId);
    const backNa = await call("POST", `${C}/reset`, { analyte: "Sodium" }, A.token, A.labId);
    const na = backNa.body.settings?.rows?.find((r: any) => r.analyte === "Sodium");
    check("2. Sodium set to ±3 mmol/L and put back to its CLIA default", backNa.status === 200 && na?.status === "clia_default" && na?.tea_text === "±4 mmol/L", JSON.stringify(na));
    const sameAsClia = await call("PUT", C, { analyte: "Potassium", teaUnits: 0.3, teaUnit: "mmol/L" }, A.token, A.labId);
    check("2. a value equal to the CLIA default is the CLIA default (nothing to store)", sameAsClia.status === 400 && sameAsClia.body.code === "NO_CHANGE");
    const hist = (await call("GET", C, undefined, A.token, A.labId)).body.history as any[];
    const naHist = hist.filter((h) => h.analyte === "Sodium");
    check("2. the history keeps the earlier values: who, when, before and after", hist.length >= 5 && naHist.some((h) => h.action === "reset" && /±3 mmol\/L/.test(h.before) && /CLIA default ±4 mmol\/L/.test(h.after))
      && hist.some((h) => h.analyte === "Creatinine" && h.action === "change" && /CV 4%/.test(h.before) && /CV 5%/.test(h.after) && h.who === "Ada Admin") && hist.every((h) => !!h.at), JSON.stringify(hist.slice(0, 3)));
    const audits = sqlite.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE module = 'veritacheck' AND entity_type = 'lab_acceptance_criterion'").get() as any;
    check("2. each change writes the VeritaCheck audit row", audits.n === hist.filter((h) => h.analyte).length, `${audits.n} audit rows, ${hist.length} history rows`);

    // ── 3. Refusals ──
    const tryPut = (token: string, lab = A.labId) => call("PUT", `/api/labs/${lab}/veritacheck/acceptance-criteria`, { analyte: "Albumin", teaPercent: 7 }, token, lab);
    const tryLock = (token: string) => call("POST", `${C}/lock`, { locked: true }, token, A.labId);
    const ed = await tryPut(editor.token), vw = await tryPut(viewer.token), st = await tryPut(staff.token), sp = await tryPut(support.token), other = await tryPut(B.token);
    check("3. an editor can't change the list (owner or admin only)", ed.status === 403 && ed.body.code === "OWNER_OR_ADMIN_ONLY", JSON.stringify(ed.body));
    check("3. ... nor a view-only seat, a Staff login, Veritas support or another lab's owner", vw.status === 403 && st.status === 403 && sp.status === 403 && /veritas/i.test(String(sp.body.error)) && other.status === 403,
      `${vw.status} ${st.status} ${sp.status} ${other.status}`);
    const lk = await Promise.all([tryLock(editor.token), tryLock(viewer.token), tryLock(staff.token), tryLock(support.token)]);
    check("3. none of them can lock it", lk.every((r) => r.status === 403), lk.map((r) => r.status).join(" "));
    const stRead = await call("GET", C, undefined, staff.token, A.labId), vwRead = await call("GET", C, undefined, viewer.token, A.labId), otherRead = await call("GET", C, undefined, B.token, A.labId);
    check("3. everyone in the lab reads the list; a Staff login sees no names; another lab can't read it", stRead.status === 200 && stRead.body.can_edit === false && stRead.body.history.every((h: any) => h.who == null)
      && vwRead.status === 200 && vwRead.body.history.some((h: any) => h.who) && otherRead.status === 403, `${stRead.status} ${vwRead.status} ${otherRead.status}`);
    check("3. Albumin is unchanged by all of it", (await call("GET", C, undefined, A.token, A.labId)).body.rows.find((r: any) => r.analyte === "Albumin").status === "clia_default");

    // ── 4. Unlocked ──
    const forStudy = (token: string, q: Record<string, string>) => call("GET", `${C}/for-study?${new URLSearchParams(q)}`, undefined, token, A.labId);
    const fs1 = await forStudy(editor.token, { testName: "GC1 Creatinine", presetLabel: "", studyType: "cal_ver" });
    check("4. the form asks: Creatinine by test name, the laboratory's value, unlocked", fs1.status === 200 && fs1.body.analyte === "Creatinine" && fs1.body.locked === false && fs1.body.from_laboratory === true
      && fs1.body.value?.text === "±8% or ±0.2 mg/dL (greater)" && fs1.body.can_override === false, JSON.stringify(fs1.body));
    const fsPrec = await forStudy(editor.token, { testName: "Creatinine", studyType: "precision" });
    const fsBias = await forStudy(editor.token, { testName: "Creatinine", studyType: "accuracy_bias" });
    const fsPt = await forStudy(editor.token, { testName: "Creatinine", studyType: "pt_coag" });
    check("4. ... a precision study gets the CV limit, accuracy/bias the bias limit, PT/INR nothing", fsPrec.body.value?.text === "CV 5%" && fsBias.body.value?.text === "±6%" && fsPt.body.limit === null && fsPt.body.value === null,
      `${fsPrec.body.value?.text} ${fsBias.body.value?.text} ${fsPt.body.limit}`);
    const fsPreset = await forStudy(editor.token, { testName: "Made-up chem panel line 7", presetLabel: CREAT.label, studyType: "method_comparison" });
    check("4. ... a test name that matches nothing is on nothing: the preset doesn't stand in for it (owner 2026-12-01)", fsPreset.body.analyte === null && fsPreset.body.problem === "not_on_list" && fsPreset.body.value === null, JSON.stringify(fsPreset.body));
    const fsOther = await forStudy(editor.token, { testName: "Creatinine", presetLabel: presetOf("ALT/SGPT").label, studyType: "cal_ver" });
    check("4. ... and another analyte's preset on a Creatinine test is named", fsOther.body.analyte === "Creatinine" && fsOther.body.problem === "other_preset" && fsOther.body.other_preset_analyte === "ALT/SGPT", JSON.stringify(fsOther.body));
    const unl = await save(editor.token, studyBody({ testName: "Creatinine", value: 0.25, label: "Lab-defined" }));
    check("4. unlocked, an editor still saves another value (today's behaviour), and nothing is written on the study", unl.status === 200 && rowOf(unl.body.id).lab_criterion_analyte == null && rowOf(unl.body.id).criterion_override_reason == null, String(unl.status));
    const unlLab = await save(editor.token, studyBody({ testName: "Creatinine", value: 0.08, floor: 0.2, floorUnit: "mg/dL", label: "Lab-defined" }));
    check("4. unlocked, a study saved with the laboratory's own value records which limit it is", unlLab.status === 200
      && sqlite.prepare("SELECT lab_criterion_used FROM studies WHERE id = ?").get(unlLab.body.id).lab_criterion_used === "The laboratory's allowable total error for Creatinine: ±8% or ±0.2 mg/dL (greater).");

    // ── 5. Locked ──
    const locked = await tryLock(A.token);
    const again = await tryLock(admin.token);
    check("5. the owner locks the list; locking again says so", locked.status === 200 && locked.body.settings.locked === true && again.status === 409, `${locked.status} ${again.status}`);
    const fsL = await forStudy(editor.token, { testName: "Creatinine", studyType: "cal_ver" });
    const fsLadmin = await forStudy(admin.token, { testName: "Creatinine", studyType: "cal_ver" });
    check("5. the form sees the lock: an editor can't set it aside, an admin can", fsL.body.locked === true && fsL.body.can_override === false && fsLadmin.body.can_override === true);
    const labVal = { value: 0.08, floor: 0.2, floorUnit: "mg/dL", label: "Lab-defined" };
    const okLab = await save(editor.token, studyBody({ testName: "Creatinine", ...labVal }));
    check("5. an editor's new study with the laboratory's value saves, and records the list analyte", okLab.status === 200 && rowOf(okLab.body.id).lab_criterion_analyte === "Creatinine" && rowOf(okLab.body.id).criterion_override_reason == null, JSON.stringify(okLab.body).slice(0, 200));
    const edClia = await save(editor.token, studyBody({ testName: "Creatinine", ...creatClia }));
    check("5. the gap closed: an editor's ±10% Creatinine study is refused (CRITERIA_LOCKED, naming the lab's value)", edClia.status === 403 && edClia.body.code === "CRITERIA_LOCKED" && /±8% or ±0.2 mg\/dL/.test(edClia.body.error), JSON.stringify(edClia.body));
    const edDraft = await save(editor.token, studyBody({ testName: "Creatinine", value: 0.3, label: "Lab-defined", draft: true }));
    const edPreset = await save(editor.token, studyBody({ testName: "Made-up line 7", ...creatClia }));
    const alt = presetOf("ALT/SGPT");
    const edOtherPreset = await save(editor.token, studyBody({ testName: "Creatinine", value: alt.value, floor: alt.absoluteFloor, floorUnit: alt.absoluteUnit, label: alt.label }));
    check("5. ... a draft too", edDraft.status === 403 && edDraft.body.code === "CRITERIA_LOCKED", `${edDraft.status}`);
    check("5. an editor's test that matches nothing is refused even with a preset, telling them to have the analyte added", edPreset.status === 403 && edPreset.body.code === "CRITERIA_NOT_ON_LIST"
      && /Ask an owner or admin to add this analyte to the lab's acceptance criteria/.test(edPreset.body.error), JSON.stringify(edPreset.body));
    check("5. an editor's Creatinine test saved on another analyte's preset (ALT/SGPT) is refused", edOtherPreset.status === 403 && edOtherPreset.body.code === "PRESET_OTHER_ANALYTE" && /ALT\/SGPT/.test(edOtherPreset.body.error), JSON.stringify(edOtherPreset.body));
    const legacy = await call("POST", "/api/studies", studyBody({ testName: "Creatinine", ...creatClia }), A.token, A.labId);
    check("5. the older route with no lab in its path refuses it too, even for the owner", legacy.status === 403 && legacy.body.code === "CRITERIA_LOCKED", JSON.stringify(legacy.body).slice(0, 200));
    const noReason = await save(admin.token, studyBody({ testName: "Creatinine", value: 0.12, label: "Lab-defined" }));
    check("5. an admin's other value needs a reason", noReason.status === 400 && noReason.body.code === "OVERRIDE_REASON_REQUIRED", JSON.stringify(noReason.body));
    const phiReason = await save(admin.token, studyBody({ testName: "Creatinine", value: 0.12, label: "Lab-defined", extra: { criterionOverrideReason: "Patient name: Made Up, DOB 01/02/1960" } }));
    check("5. ... with no patient information in it", phiReason.status === 400 && phiReason.body.code === "PHI_REFUSED");
    const reason = "Manufacturer's claim for this reagent lot is wider; the director approved 12% for this verification.";
    const ovr = await save(admin.token, studyBody({ testName: "Creatinine", value: 0.12, label: "Lab-defined", extra: { criterionOverrideReason: reason } }));
    const ovrRow = sqlite.prepare("SELECT * FROM studies WHERE id = ?").get(ovr.body.id) as any;
    check("5. with the reason it saves: the reason, who, when and the laboratory value it set aside are stored", ovr.status === 200 && ovrRow.criterion_override_reason === reason && ovrRow.criterion_override_by_name === "Ada Admin"
      && !!ovrRow.criterion_override_at && ovrRow.criterion_override_lab_value === "It was saved with ±12% instead of the laboratory's allowable total error for Creatinine: ±8% or ±0.2 mg/dL (greater)."
      && ovrRow.clia_allowable_error === 0.12, JSON.stringify(ovrRow.criterion_override_lab_value));
    const ovrAudit = sqlite.prepare("SELECT before_json, after_json FROM audit_log WHERE entity_type = 'study_criterion_override' AND entity_id = ?").get(String(ovr.body.id)) as any;
    check("5. ... and the VeritaCheck audit row (before: the lab's value; after: the study's, with the reason)", !!ovrAudit && /±8%/.test(ovrAudit.before_json) && /±12%/.test(ovrAudit.after_json) && ovrAudit.after_json.includes("reagent lot"));
    const ownerOvr = await save(A.token, studyBody({ testName: "Creatinine", value: 0.1, floor: 0.2, floorUnit: "mg/dL", label: CREAT.label, extra: { criterionOverrideReason: "Comparison with the reference laboratory at the CLIA limit." } }));
    check("5. the owner sets it aside with a reason too", ownerOvr.status === 200 && !!rowOf(ownerOvr.body.id).criterion_override_reason);
    const precOk = await save(editor.token, studyBody({ testName: "Creatinine", studyType: "precision", value: 0.05, label: "Lab-defined", draft: true }));
    const precBad = await save(editor.token, studyBody({ testName: "Creatinine", studyType: "precision", value: 0.08, floor: 0.2, floorUnit: "mg/dL", label: "Lab-defined", draft: true }));
    check("5. a precision study takes the CV limit: 5% saves, the total error refused", precOk.status === 200 && precBad.status === 403, `${precOk.status} ${precBad.status}`);
    await call("PUT", C, { analyte: "Troponin I", teaPercent: 30, teaUnits: 0.9, teaUnit: "ng/mL", loqCvPct: 20 }, A.token, A.labId);
    await call("PUT", C, { analyte: "HBsAg", add: true, agreementPct: 95 }, A.token, A.labId);
    const sens = (cv: number) => save(editor.token, { ...studyBody({ testName: "Troponin I", studyType: "sensitivity", value: 0, label: "Set by study type", draft: true }), dataPoints: JSON.stringify({ input: { mode: "establishment", blanks: [], lowLevel: [], cvThreshold: cv, biasThreshold: 0.25 }, form: {} }) });
    const qual = (t: number) => save(editor.token, { ...studyBody({ testName: "HBsAg", studyType: "method_comparison", value: 0.1, label: "Lab-defined", draft: true }), dataPoints: JSON.stringify({ assayType: "qualitative", categories: ["Positive", "Negative"], passThreshold: t, points: [] }) });
    const [sOk, sBad, qOk, qBad] = [await sens(0.2), await sens(0.25), await qual(0.95), await qual(0.9)];
    check("5. the LoQ limit holds a sensitivity study (CV 20% saves, 25% refused)", sOk.status === 200 && sBad.status === 403 && /LoQ/.test(sBad.body.error), `${sOk.status} ${sBad.status}`);
    check("5. the agreement threshold holds a qualitative comparison (95% saves, 90% refused)", qOk.status === 200 && qBad.status === 403, `${qOk.status} ${qBad.status}`);
    // Never held to nothing (owner 2026-12-01): a test on no analyte of the list, and another analyte's preset.
    const esoteric = (token: string, reason?: string) => save(token, studyBody({ testName: "Made-up esoteric test", value: 0.33, label: "Lab-defined", extra: reason ? { criterionOverrideReason: reason } : {} }));
    const freeEd = await esoteric(editor.token, "The editor gives a reason too.");
    check("5. no match: an editor is refused, reason or not (ask an owner or admin to add the analyte)", freeEd.status === 403 && freeEd.body.code === "CRITERIA_NOT_ON_LIST" && /add this analyte/.test(freeEd.body.error), JSON.stringify(freeEd.body));
    const freeOwnerNo = await esoteric(A.token);
    const freeOwner = await esoteric(A.token, "Send-out test with no entry on the list yet; the director set 33% from the manufacturer's insert.");
    const freeRow = sqlite.prepare("SELECT * FROM studies WHERE id = ?").get(freeOwner.body.id) as any;
    check("5. no match: the owner needs a reason, and with one saves it, recorded as set aside", freeOwnerNo.status === 400 && freeOwnerNo.body.code === "OVERRIDE_REASON_REQUIRED" && freeOwnerNo.body.problem === "CRITERIA_NOT_ON_LIST"
      && freeOwner.status === 200 && freeRow.criterion_override_reason?.startsWith("Send-out test") && freeRow.lab_criterion_analyte == null
      && freeRow.criterion_override_lab_value === "It was saved with ±33%; its test, Made-up esoteric test, matches no analyte on the laboratory's list.", JSON.stringify([freeOwnerNo.body, freeRow.criterion_override_lab_value]));
    const altBody = (reason?: string) => studyBody({ testName: "Creatinine", value: alt.value, floor: alt.absoluteFloor, floorUnit: alt.absoluteUnit, label: alt.label, extra: reason ? { criterionOverrideReason: reason } : {} });
    const otherOwnerNo = await save(A.token, altBody());
    const otherOwner = await save(A.token, altBody("Comparison run against the ALT/SGPT limit by the director's instruction."));
    const otherRow = sqlite.prepare("SELECT * FROM studies WHERE id = ?").get(otherOwner.body.id) as any;
    check("5. another analyte's preset: the owner needs a reason, and with one saves it, recorded as set aside", otherOwnerNo.status === 400 && otherOwnerNo.body.problem === "PRESET_OTHER_ANALYTE"
      && otherOwner.status === 200 && otherRow.lab_criterion_analyte === "Creatinine" && /from the preset for ALT\/SGPT, though its test is Creatinine on the laboratory's list/.test(otherRow.criterion_override_lab_value),
      JSON.stringify([otherOwnerNo.body, otherRow.criterion_override_lab_value]));
    const otherAdmin = await save(admin.token, altBody("An admin's reason."));
    check("5. ... an admin too", otherAdmin.status === 200 && !!rowOf(otherAdmin.body.id).criterion_override_reason);
    const precLimitless = await save(editor.token, studyBody({ testName: "HBsAg", studyType: "precision", value: 0.05, label: "Lab-defined", draft: true }));
    check("5. a limit the list doesn't hold for the analyte (HBsAg has only an agreement threshold) is refused to an editor", precLimitless.status === 403 && precLimitless.body.code === "CRITERIA_LIMIT_NOT_SET", JSON.stringify(precLimitless.body));
    const usedOf = (id: number) => (sqlite.prepare("SELECT lab_criterion_used FROM studies WHERE id = ?").get(id) as any).lab_criterion_used;
    check("5. the study records which limit it used: Creatinine's CV limit for a precision study", usedOf(precOk.body.id) === "The laboratory's precision limit for Creatinine: CV 5%.", String(usedOf(precOk.body.id)));
    await call("PUT", C, { analyte: "Sodium", precisionKind: "sd", precisionValue: 1, precisionUnit: "mmol/L" }, A.token, A.labId);
    const naSd = await save(editor.token, studyBody({ testName: "Sodium", studyType: "precision", value: 2, pct: false, unit: "mmol/L", label: "Lab-defined", draft: true }));
    check("5. ... an SD limit, applied as the units rule (2 SD within ±2 mmol/L)", naSd.status === 200 && usedOf(naSd.body.id) === "The laboratory's precision limit for Sodium: SD 1 mmol/L, applied as 2 SD within ±2 mmol/L.", `${naSd.status} ${usedOf(naSd.body.id)}`);
    const ammBias = await save(editor.token, studyBody({ testName: "Ammonia", studyType: "accuracy_bias", value: 0.15, label: "Lab-defined", draft: true }));
    check("5. ... and the allowable total error standing in for a bias limit the list doesn't hold", ammBias.status === 200
      && usedOf(ammBias.body.id) === "The laboratory's allowable total error for Ammonia: ±15%, used because the laboratory has no bias limit for Ammonia.", `${ammBias.status} ${usedOf(ammBias.body.id)}`);
    const spPut = await call("PUT", `${L}/studies/${okLab.body.id}`, studyBody({ testName: "Creatinine", value: 0.12, label: "Lab-defined", extra: { criterionOverrideReason: "x" } }), support.token, A.labId);
    check("5. Veritas support can't set the lock aside", spPut.status === 403 && /veritas/i.test(String(spPut.body.error)), JSON.stringify(spPut.body));

    // ── 6. Existing studies don't move ──
    const after = ids.map((id) => rowOf(id));
    check("6. every study saved before the list and the lock reads back exactly as saved (criterion, verdict, data, state)", after.every((r) => JSON.stringify(r) === JSON.stringify(before.get(r.id))),
      JSON.stringify(after.filter((r) => JSON.stringify(r) !== JSON.stringify(before.get(r.id)))));
    const viaApi = await Promise.all(ids.map((id) => call("GET", `${L}/studies/${id}`, undefined, editor.token, A.labId)));
    check("6. ... through the study route too", viaApi.every((r, i) => r.status === 200 && r.body.cliaAllowableError === before.get(ids[i]).clia_allowable_error && r.body.status === before.get(ids[i]).status && r.body.cliaAbsoluteFloor === before.get(ids[i]).clia_absolute_floor));
    const keep = await save(editor.token, studyBody({ testName: "Creatinine", ...creatClia, draft: true }), ids[2]);
    check("6. an editor re-saves the old draft with the criterion it has (±10%): it doesn't move", keep.status === 200 && rowOf(ids[2]).clia_allowable_error === CREAT.value && rowOf(ids[2]).lab_criterion_analyte == null, `${keep.status} ${JSON.stringify({ ...rowOf(ids[2]), data_points: undefined })}`);
    const move = await save(editor.token, studyBody({ testName: "Creatinine", value: 0.3, label: "Lab-defined", draft: true }), ids[2]);
    const toLab = await save(editor.token, studyBody({ testName: "Creatinine", ...labVal, draft: true }), ids[2]);
    check("6. ... changing it is held to the lock: ±30% refused, the laboratory's value saves", move.status === 403 && toLab.status === 200 && rowOf(ids[2]).clia_allowable_error === 0.08, `${move.status} ${toLab.status}`);
    const signedPut = await save(editor.token, studyBody({ testName: "Creatinine", ...labVal }), ids[3]);
    check("6. a signed study can't be changed at all (amendment workflow, as before)", signedPut.status === 409);
    sqlite.prepare("UPDATE studies SET lifecycle_state = 'finalized', finalized_at = ?, finalized_signature = 'Made-up Director' WHERE id = ?").run(now, ovr.body.id);
    const amend = await call("POST", `${L}/studies/${ovr.body.id}/amend`, {}, A.token, A.labId);
    const amendRow = sqlite.prepare("SELECT clia_allowable_error, criterion_override_reason, criterion_override_by_name, lab_criterion_analyte FROM studies WHERE id = ?").get(amend.body.id) as any;
    check("6. an amendment of a study saved with a reason keeps its criterion and the override record", amend.status === 200 && amendRow.clia_allowable_error === 0.12 && amendRow.criterion_override_reason === reason && amendRow.lab_criterion_analyte === "Creatinine", JSON.stringify(amendRow));
    const amendKeep = await save(editor.token, studyBody({ testName: "Creatinine", value: 0.12, label: "Lab-defined", draft: true }), amend.body.id);
    check("6. ... and an editor can save that amendment as it is", amendKeep.status === 200, JSON.stringify(amendKeep.body).slice(0, 200));
    const unlocked = await call("POST", `${C}/lock`, { locked: false }, admin.token, A.labId);
    const freeAgain = await save(editor.token, studyBody({ testName: "Creatinine", value: 0.25, label: "Lab-defined" }));
    check("6. unlocked again (by an admin), an editor saves another value again", unlocked.status === 200 && freeAgain.status === 200, `${unlocked.status} ${freeAgain.status}`);
    const lockHist = (await call("GET", C, undefined, A.token, A.labId)).body.history.filter((h: any) => h.action === "lock" || h.action === "unlock");
    check("6. the lock and unlock are in the history with who", lockHist.length === 2 && lockHist.some((h: any) => h.action === "lock" && h.who === "Owner A") && lockHist.some((h: any) => h.action === "unlock" && h.who === "Ada Admin"), JSON.stringify(lockHist));

    // ── 7. The PDF, export and purge ──
    const pdfStudy = (id: number) => { const s = studyRowToClient(sqlite.prepare("SELECT * FROM studies WHERE id = ?").get(id)); attachCriterionOverrideForPdf(sqlite, s, A.labId); return s; };
    const ovrStudy = pdfStudy(ovr.body.id);
    const ovrHtml = buildCalVerHTML(ovrStudy, computeStudyResults(ovrStudy) as any);
    const plainStudy = pdfStudy(ids[0]);
    const plainHtml = buildCalVerHTML(plainStudy, computeStudyResults(plainStudy) as any);
    const reviewAt = ovrHtml.indexOf("Laboratory Director or Designee Review"), ovrAt = ovrHtml.indexOf("Acceptance Criterion</div>");
    check("7. the study PDF prints the reason, who, and the laboratory value set aside, after the review block", reviewAt > 0 && ovrAt > reviewAt && ovrHtml.includes("reagent lot is wider") && ovrHtml.includes("Ada Admin")
      && ovrHtml.includes("instead of the laboratory's allowable total error for Creatinine: ±8% or ±0.2 mg/dL (greater)."), `${reviewAt} ${ovrAt}`);
    const freeHtml = (() => { const s = pdfStudy(freeOwner.body.id); return buildCalVerHTML(s, computeStudyResults(s) as any); })();
    check("7. ... a test on no analyte of the list prints that, with the owner's reason", freeHtml.includes("matches no analyte on the laboratory&#39;s list") || freeHtml.includes("matches no analyte on the laboratory's list"));
    const labHtml = (() => { const s = pdfStudy(okLab.body.id); return buildCalVerHTML(s, computeStudyResults(s) as any); })();
    check("7. a study saved with the laboratory's own value prints which limit it used", labHtml.includes("The laboratory's allowable total error for Creatinine: ±8% or ±0.2 mg/dL (greater).") && labHtml.includes("Acceptance Criterion</div>"));
    check("7. ... and a study with no override prints no such section", !plainHtml.includes("Acceptance Criterion</div>") && !plainHtml.includes("laboratory's acceptance criteria were locked"));
    const otherLab = studyRowToClient(sqlite.prepare("SELECT * FROM studies WHERE id = ?").get(ovr.body.id)); attachCriterionOverrideForPdf(sqlite, otherLab, B.labId);
    check("7. ... read only for the study's own lab", otherLab._criterionOverride === null);
    // The admin's orphan-lab purge: a lab holding acceptance criteria isn't empty (the tables reference labs), and an empty one purges.
    const orphan = Number(sqlite.prepare("INSERT INTO labs (lab_name, owner_user_id, created_at) VALUES ('Made-up Orphan Lab', ?, ?)").run(B.userId, now).lastInsertRowid);
    sqlite.prepare("INSERT INTO lab_acceptance_criteria (lab_id, analyte, analyte_key, tea_value, tea_is_percentage, tea_unit, updated_at, created_at) VALUES (?, 'Made-up', 'made up', 0.1, 1, '%', ?, ?)").run(orphan, now, now);
    const purgeHeld = await call("POST", "/api/admin/purge-orphan-lab", { secret: ADMIN, labId: orphan, confirm: true });
    sqlite.prepare("DELETE FROM lab_acceptance_criteria WHERE lab_id = ?").run(orphan);
    const purged = await call("POST", "/api/admin/purge-orphan-lab", { secret: ADMIN, labId: orphan, confirm: true });
    check("7. the orphan-lab purge counts a lab's acceptance criteria as data, and purges the lab once it holds none", purgeHeld.status === 409 && purgeHeld.body.blockers?.["lab_acceptance_criteria.lab_id"] === 1
      && purged.status === 200 && !sqlite.prepare("SELECT 1 FROM labs WHERE id = ?").get(orphan), `${purgeHeld.status} ${JSON.stringify(purgeHeld.body.blockers)} ${purged.status}`);
    check("7. both new tables are in the lab's export and the customer purge", EXPORT_TABLES.lab_acceptance_criteria?.scope.kind === "lab" && EXPORT_TABLES.lab_acceptance_criteria_history?.scope.kind === "lab"
      && !unclassifiedTables(sqlite).some((t: string) => t.startsWith("lab_acceptance")) && !unruledTables(sqlite).some((t: string) => t.startsWith("lab_acceptance"))
      && purgeRule("lab_acceptance_criteria")?.kind === "delete" && purgeRule("lab_acceptance_criteria_history")?.kind === "delete");
  } catch (err: any) {
    console.error(err);
    failures++;
  }
  server.close();
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
