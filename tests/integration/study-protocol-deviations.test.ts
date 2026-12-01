// tests/integration/study-protocol-deviations.test.ts
//
// STANDING integration test for B14a part 3: protocol deviations recorded on a VeritaCheck study (server/studyProtocolDeviations.ts,
// routes /api/labs/:labId/studies/:id/deviations). Boots the REAL routes on a throwaway SQLite DB (made-up labs, people and values
// only) and proves:
//   1. Before: a study has no deviation record (the old gap: a deviation could only be typed into a free comment or a note, which
//      never prints).
//   2. Anyone who can edit the study records one: kind, what was done instead, justification, who and when; "Other" needs its text;
//      blanks and patient information are refused; each add and take-back writes the VeritaCheck audit row.
//   3. It never changes pass or fail or the study's data: a passing and a failing study read back the same, a body carrying study
//      fields changes nothing, a re-run recomputes the same verdict from the data, and the minimum count is still the form's.
//   4. Refusals: a view-only seat, a Staff login, Veritas support and another lab can't record one; a limited Staff login reads them
//      without names; a study of another lab is not found.
//   5. After signing: recording or taking one back is refused the way an edit is (409, amendment workflow); the amendment carries
//      the original's deviations and takes new ones; the signed original is unchanged.
//   6. The study PDF prints them in their own short section after the review block, with no new signature line, and escaped; the
//      verification package prints them under the linked study. The table is in the lab's export and the customer purge.
// Run: npm run test:study-protocol-deviations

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

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes, computeStudyStatus } = await import("../../server/routes");
  const { EXPORT_TABLES } = await import("../../server/exportAllTables");
  const { unclassifiedTables } = await import("../../server/exportAll");
  const { purgeRule, unruledTables } = await import("../../server/customerPurge");
  const { studyRowToClient } = await import("../../server/studyPdf");
  const { buildCalVerHTML } = await import("../../server/pdfReport");
  const { attachDeviationsForPdf } = await import("../../server/studyProtocolDeviations");
  const { buildVerificationBlockHtml } = await import("../../server/veritacheck_verification");
  const { verificationSlots } = await import("../../server/verificationLinks");
  const { computeStudyResults } = await import("../../client/src/lib/studyResults");
  const { minFilledFor } = await import("../../client/src/lib/studyMinimums");
  const sqlite = (db as any).$client;

  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const ADMIN = process.env.ADMIN_SECRET!;
  const PW = ["Devi", "ation", "77!"].join("-");
  const now = new Date().toISOString();
  const stamp = Date.now();
  const call = async (method: string, p: string, body?: unknown, token?: string, lab?: number) => {
    const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  const mkLab = async (tag: string) => {
    const email = `spd-${tag}-${stamp}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name: `Owner ${tag.toUpperCase()}`, hipaa_acknowledged: true });
    const prov = await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: `Deviation Lab ${tag}`, plan: "hospital" });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
    return { email, token: (await call("POST", "/api/auth/login", { email, password: PW })).body.token as string, labId: prov.body.labId as number, userId };
  };
  const addPerson = async (lab: { labId: number; userId: number }, tag: string, kind: "editor" | "viewer" | "staff" | "member", name: string) => {
    const email = `spd-${tag}-${stamp}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', 'active', 1, ?, ?, ?)").run(lab.labId, userId, now, now, now);
    sqlite.prepare("UPDATE users SET lab_id = ? WHERE id = ?").run(lab.labId, userId);
    if (kind === "staff") {
      const sl = Number(sqlite.prepare("INSERT INTO staff_labs (user_id, lab_name, clia_number, tier2_lab_id, created_at, updated_at) VALUES (?, 'Made-up', '99D0000002', ?, ?, ?)").run(lab.userId, lab.labId, now, now).lastInsertRowid);
      const emp = Number(sqlite.prepare("INSERT INTO staff_employees (lab_id, tier2_lab_id, user_id, last_name, first_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'Made', 'active', ?, ?)").run(sl, lab.labId, lab.userId, tag, now, now).lastInsertRowid);
      sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, status, seat_type, lab_id, staff_employee_id, permissions, invited_at, accepted_at) VALUES (?, ?, ?, 'active', 'staff_portal', ?, ?, '{"mode":"view_all"}', ?, ?)`).run(lab.userId, email, userId, lab.labId, emp, now, now);
    } else if (kind === "editor" || kind === "viewer") {
      sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, 'active')`)
        .run(lab.userId, email, userId, now, now, kind === "editor" ? '{"mode":"edit_all"}' : '{"mode":"view_all"}', `spd-${tag}-${stamp}`, lab.labId);
    }
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
    return { userId, name, token: (await call("POST", "/api/auth/login", { email, password: PW })).body.token as string };
  };
  const studyBody = (testName: string, dataPoints: string, draft = false) => ({
    testName, instrument: AN, analyst: "Made Up", date: "2026-11-30", studyType: "cal_ver", instruments: JSON.stringify([AN]),
    cliaAllowableError: 0.1, teaIsPercentage: 1, teaUnit: "%", cliaAbsoluteFloor: 0.2, cliaAbsoluteUnit: "mg/dL", cliaPresetLabel: "Creatinine (±10% or ±0.2 mg/dL)",
    dataPoints, status: draft ? "draft" : "pass", createdAt: new Date().toISOString(),
  });
  const STUDY = (id: number) => sqlite.prepare("SELECT clia_allowable_error, data_points, status, lifecycle_state FROM studies WHERE id = ?").get(id) as any;

  try {
    const A = await mkLab("a"), B = await mkLab("b");
    sqlite.prepare("UPDATE labs SET is_demo = 0 WHERE id IN (?, ?)").run(A.labId, B.labId);
    const L = `/api/labs/${A.labId}`;
    const editor = await addPerson(A, "editor", "editor", "Edie Editor");
    const viewer = await addPerson(A, "viewer", "viewer", "Vic Viewer");
    const staff = await addPerson(A, "staff", "staff", "Stan Stafford");
    const support = await addPerson(B, "support", "member", "Sam Support");
    sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id = ?").run(support.userId);
    const pass = await call("POST", `${L}/studies`, studyBody("Creatinine", grid([[0.8, 0.85], [2.0, 2.1], [6.0, 6.2]])), editor.token, A.labId);
    const fail = await call("POST", `${L}/studies`, studyBody("Creatinine", grid([[0.8, 1.4], [2.0, 2.9], [6.0, 7.6]])), editor.token, A.labId);
    const bStudy = await call("POST", `/api/labs/${B.labId}/studies`, studyBody("Creatinine", grid([[1, 1], [2, 2], [3, 3]])), B.token, B.labId);
    const P = Number(pass.body.id), F = Number(fail.body.id);
    check("0. a passing and a failing study, and one in another lab", P > 0 && F > 0 && STUDY(P).status === "pass" && STUDY(F).status === "fail" && Number(bStudy.body.id) > 0);
    const dev = (id: number) => `${L}/studies/${id}/deviations`;

    const min0 = minFilledFor("cal_ver");
    // ── 1. Before ──
    const none = await call("GET", dev(P), undefined, editor.token, A.labId);
    check("1. a study starts with no deviation record", none.status === 200 && none.body.deviations.length === 0 && none.body.signed === false && !!none.body.kinds?.fewer_days);

    // ── 2. Recording ──
    const p0 = STUDY(P), f0 = STUDY(F);
    const d1 = await call("POST", dev(P), { kind: "fewer_replicates", doneInstead: "Two replicates per level instead of three; the third aliquot was lost.", justification: "Reagent pack expired; the director accepted two replicates for this verification." }, editor.token, A.labId);
    const row1 = d1.body.deviations?.[0];
    check("2. an editor records a deviation: kind, what was done instead, justification, who and when", d1.status === 201 && row1?.kind_text === "Fewer replicates or runs than the protocol" && row1?.recorded_by_name === "Edie Editor"
      && !!row1?.recorded_at && /Two replicates/.test(row1?.done_instead) && /director accepted/.test(row1?.justification), JSON.stringify(d1.body).slice(0, 300));
    const dOwner = await call("POST", dev(P), { kind: "other", kindOther: "Analyzer moved between runs", doneInstead: "Runs 2 and 3 on the backup module.", justification: "Primary module under service." }, A.token, A.labId);
    check("2. the owner records an Other deviation with its text", dOwner.status === 201 && dOwner.body.deviations.some((d: any) => d.kind_text === "Other: Analyzer moved between runs"));
    const bad = await Promise.all([
      call("POST", dev(P), { kind: "whatever", doneInstead: "x", justification: "y" }, editor.token, A.labId),
      call("POST", dev(P), { kind: "other", doneInstead: "x", justification: "y" }, editor.token, A.labId),
      call("POST", dev(P), { kind: "fewer_days", doneInstead: "  ", justification: "y" }, editor.token, A.labId),
      call("POST", dev(P), { kind: "fewer_days", doneInstead: "x" }, editor.token, A.labId),
      call("POST", dev(P), { kind: "specimen_substituted", doneInstead: "Used the sample from MRN 12345678", justification: "y" }, editor.token, A.labId),
    ]);
    check("2. refused: an unknown kind, Other with no text, blank what-instead, no justification", bad.slice(0, 4).every((r) => r.status === 400), bad.map((r) => `${r.status} ${r.body.code}`).join(" | "));
    check("2. ... and patient information", bad[4].status === 400 && bad[4].body.code === "PHI_REFUSED");
    const auditAdds = sqlite.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE module = 'veritacheck' AND entity_type = 'study_protocol_deviation' AND action = 'create'").get() as any;
    check("2. each recorded deviation writes the VeritaCheck audit row", auditAdds.n === 2, String(auditAdds.n));

    // ── 3. It never changes pass or fail ──
    const dF = await call("POST", dev(F), { kind: "fewer_days", doneInstead: "Three days instead of five.", justification: "Analyzer downtime.", status: "pass", dataPoints: grid([[1, 1]]), cliaAllowableError: 0.5 }, editor.token, A.labId);
    check("3. a deviation on a failing study (with study fields in the body) leaves it FAIL with its data and criterion", dF.status === 201 && JSON.stringify(STUDY(F)) === JSON.stringify(f0), JSON.stringify(STUDY(F)));
    check("3. ... and the passing study is as it was", JSON.stringify(STUDY(P)) === JSON.stringify(p0));
    const rerun = await call("PUT", `${L}/studies/${F}`, studyBody("Creatinine", f0.data_points), editor.token, A.labId);
    const want = computeStudyStatus("cal_ver", f0.data_points, JSON.stringify([AN]), 0.1, true, 0.2, "exclude");
    check("3. a re-run recomputes the verdict from the data alone (still FAIL)", rerun.status === 200 && STUDY(F).status === "fail" && want === "fail", `${rerun.status} ${STUDY(F).status}`);
    check("3. the minimum count before Run Study is unchanged by a deviation (studyMinimums reads the study type only)", minFilledFor("cal_ver") === min0 && minFilledFor("ref_interval") === 20, `${min0} ${minFilledFor("cal_ver")}`);

    // ── 4. Refusals ──
    const body = { kind: "run_order_changed", doneInstead: "Levels run high to low.", justification: "Carryover check." };
    const vw = await call("POST", dev(P), body, viewer.token, A.labId), st = await call("POST", dev(P), body, staff.token, A.labId);
    const sp = await call("POST", dev(P), body, support.token, A.labId), other = await call("POST", dev(P), body, B.token, A.labId);
    const crossLab = await call("POST", dev(Number(bStudy.body.id)), body, editor.token, A.labId);
    check("4. a view-only seat and a Staff login can't record one", vw.status === 403 && st.status === 403, `${vw.status} ${st.status}`);
    check("4. ... nor Veritas support, nor another lab's owner", sp.status === 403 && /veritas/i.test(String(sp.body.error)) && other.status === 403, `${sp.status} ${other.status}`);
    check("4. another lab's study is not found through this lab", crossLab.status === 404);
    const stRead = await call("GET", dev(P), undefined, staff.token, A.labId), vwRead = await call("GET", dev(P), undefined, viewer.token, A.labId);
    check("4. everyone in the lab reads them; a limited Staff login without names", stRead.status === 200 && stRead.body.deviations.length === 2 && stRead.body.deviations.every((d: any) => d.recorded_by_name == null)
      && vwRead.body.deviations.some((d: any) => d.recorded_by_name === "Edie Editor"));
    check("4. none of the refused calls wrote anything", (sqlite.prepare("SELECT COUNT(*) AS n FROM study_protocol_deviations").get() as any).n === 3);

    // ── 5. Taking back, signing, amending ──
    const toDrop = Number(dOwner.body.id);
    const drop = await call("DELETE", `${dev(P)}/${toDrop}`, undefined, editor.token, A.labId);
    check("5. an editor takes one back while the study is unsigned (audited)", drop.status === 200 && drop.body.deviations.length === 1
      && (sqlite.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE entity_type = 'study_protocol_deviation' AND action = 'delete'").get() as any).n === 1);
    sqlite.prepare("UPDATE studies SET lifecycle_state = 'finalized', finalized_at = ?, finalized_signature = 'Made-up Director' WHERE id = ?").run(now, P);
    const signedAdd = await call("POST", dev(P), body, editor.token, A.labId);
    const signedDrop = await call("DELETE", `${dev(P)}/${row1.id}`, undefined, editor.token, A.labId);
    const signedEdit = await call("PUT", `${L}/studies/${P}`, studyBody("Creatinine", p0.data_points), editor.token, A.labId);
    check("5. signed: recording or taking one back is refused as an edit is (409, the amendment workflow)", signedAdd.status === 409 && signedDrop.status === 409 && signedEdit.status === 409
      && /amend/.test(signedAdd.body.replacement) && signedAdd.body.error === signedEdit.body.error, `${signedAdd.status} ${signedDrop.status} ${signedEdit.status}`);
    const amend = await call("POST", `${L}/studies/${P}/amend`, {}, editor.token, A.labId);
    const AM = Number(amend.body.id);
    const carried = await call("GET", dev(AM), undefined, editor.token, A.labId);
    check("5. the amendment carries the original's deviation, naming the row it came from", amend.status === 200 && carried.body.deviations.length === 1 && carried.body.deviations[0].carried_from_id === row1.id
      && carried.body.deviations[0].recorded_by_name === "Edie Editor" && carried.body.deviations[0].recorded_at === row1.recorded_at, JSON.stringify(carried.body).slice(0, 300));
    const onAmend = await call("POST", dev(AM), { kind: "specimen_substituted", doneInstead: "Level 3 from a second pooled sample.", justification: "The first pool ran out." }, editor.token, A.labId);
    const orig = await call("GET", dev(P), undefined, editor.token, A.labId);
    check("5. a deviation is recorded on the amendment; the signed original keeps exactly its own", onAmend.status === 201 && onAmend.body.deviations.length === 2 && orig.body.deviations.length === 1 && orig.body.signed === true);

    // ── 6. The PDF, the package, export and purge ──
    const pdfStudy = (id: number) => { const s = studyRowToClient(sqlite.prepare("SELECT * FROM studies WHERE id = ?").get(id)); attachDeviationsForPdf(sqlite, s, A.labId); return s; };
    sqlite.prepare("UPDATE study_protocol_deviations SET justification = ? WHERE study_id = ? AND kind = 'specimen_substituted'").run("The first pool ran out <b>early</b> & was replaced.", AM);
    const amStudy = pdfStudy(AM);
    const html = buildCalVerHTML(amStudy, computeStudyResults(amStudy) as any);
    const plain = pdfStudy(F);
    const plainHtml = buildCalVerHTML(plain, computeStudyResults(plain) as any);
    const reviewAt = html.indexOf("Laboratory Director or Designee Review"), devAt = html.indexOf(">Protocol Deviations</div>");
    check("6. the study PDF prints its deviations in their own section after the review block", reviewAt > 0 && devAt > reviewAt && html.includes("Fewer replicates or runs than the protocol")
      && html.includes("Specimen substituted") && html.includes("Level 3 from a second pooled sample.") && html.includes("Edie Editor"), `${reviewAt} ${devAt}`);
    check("6. ... escaped", html.includes("&lt;b&gt;early&lt;/b&gt; &amp; was replaced") && !html.includes("<b>early</b>"));
    const count = (s: string, re: RegExp) => (s.match(re) || []).length;
    check("6. ... with no new signature line (the same review block, once)", count(html, /Laboratory Director or Designee Review/g) === 1 && count(html, /Signature/g) === count(buildCalVerHTML({ ...amStudy, _protocolDeviations: [] }, computeStudyResults(amStudy) as any), /Signature/g));
    check("6. a study's deviations print with its own (a failing study's one), and a study with none prints no section", plainHtml.includes("Fewer days than the protocol") && !buildCalVerHTML({ ...plain, _protocolDeviations: [] }, computeStudyResults(plain) as any).includes(">Protocol Deviations</div>"));
    const notMine = studyRowToClient(sqlite.prepare("SELECT * FROM studies WHERE id = ?").get(AM)); attachDeviationsForPdf(sqlite, notMine, B.labId);
    check("6. ... read only in the study's own lab", Array.isArray(notMine._protocolDeviations) && notMine._protocolDeviations.length === 0);
    const vId = Number(sqlite.prepare("INSERT INTO veritacheck_verifications (user_id, lab_id, instrument_name, trigger_type, elements) VALUES (?, ?, 'Made-up Analyzer', 'new_instrument', '[\"calibration_verification\",\"accuracy\"]')").run(A.userId, A.labId).lastInsertRowid);
    sqlite.prepare("INSERT INTO veritacheck_verification_studies (verification_id, element, study_id, passed) VALUES (?, 'accuracy', ?, 1)").run(vId, AM);
    const cols = "s.test_name AS testName, s.study_type AS studyType, s.data_points AS studyDataPoints, s.instrument AS studyInstrument, s.analyst AS studyAnalyst";
    const pkg = buildVerificationBlockHtml(sqlite.prepare("SELECT * FROM veritacheck_verifications WHERE id = ?").get(vId), [], verificationSlots(sqlite, vId, cols));
    check("6. the verification package prints the linked study's deviations", pkg.includes("Protocol Deviations") && pkg.includes("Level 3 from a second pooled sample.") && pkg.includes("&lt;b&gt;early"), String(pkg.includes("Protocol Deviations")));
    check("6. the table is in the lab's export and the customer purge", EXPORT_TABLES.study_protocol_deviations?.scope.kind === "lab" && !unclassifiedTables(sqlite).includes("study_protocol_deviations")
      && !unruledTables(sqlite).includes("study_protocol_deviations") && purgeRule("study_protocol_deviations")?.kind === "delete");
    const delStudy = await call("DELETE", `${L}/studies/${F}`, undefined, editor.token, A.labId);
    check("6. deleting a study deletes its deviations", delStudy.status === 200 && (sqlite.prepare("SELECT COUNT(*) AS n FROM study_protocol_deviations WHERE study_id = ?").get(F) as any).n === 0);
  } catch (err: any) {
    console.error(err);
    failures++;
  }
  server.close();
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
