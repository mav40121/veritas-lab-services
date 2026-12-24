// tests/integration/pt-investigations.test.ts
//
// The proficiency testing investigation and corrective action record (Michael 2026-12-22, Q116 = 1; Lifepoint Health's form;
// server/ptInvestigations.ts, shared/ptInvestigation.ts). Boots the REAL routes on a scratch SQLite file with made-up labs, people
// and PT results only. It pins:
//   1. opening one on an event: prefilled from the event (year, vendor, assessment, the results needing a look, the tester); listed
//      by event; another lab's result isn't found; a view-only seat can't open one; a Staff login and another customer read none
//   2. saving the form: choices kept to the form's, text that looks like patient information refused with nothing saved
//   3. signing, in order: an out-of-order or incomplete sign-off is refused; the TC/GS must be on the roster with TC, TS, GS or LD;
//      a wrong password signs nothing; once signed the form can't change; the administrative director is the owner or an admin;
//      the medical director on a view-only seat signs and locks it; nothing signs after that
//   4. a designee whose Letter of Delegation holds the PT responsibility signs as the medical director or designee; a view-only seat
//      without it is refused by the route itself
//   5. unlocking needs a reason and the owner, an admin or the director or designee; every signature is revoked and kept
//   6. Veritas support can't sign or unlock
//   7. a review of the event links the investigation as its corrective action; another event's investigation is refused
//   8. the gate, the view-only allow-list, the signature purposes and the export and purge rules know the new pieces
//   9. an ungraded or educational result the laboratory evaluated as acceptable (one click: the referee results or intended
//      response) no longer calls for an investigation; an unacceptable newest evaluation, or none, still does; the referee method
//      is an evaluation's only, never an alternative assessment record's (Michael 2026-12-23 with Lifepoint)
// Run: npx tsx tests/integration/pt-investigations.test.ts (scratch DB_PATH)
import { inspectionWorld, type Login } from "./inspectionFixture";

const PW = ["In", "spect", "7x!"].join("-"); // the fixture's made-up password

async function main() {
  const w = await inspectionWorld("ptinv");
  const { A, B, X, call, check, one, all, seed, sqlite, member, seat, login, finish, now } = w;
  const { OWNER, OTHER, EDITOR, VIEWER, STAFF, SUPPORT, ADMIN_A } = w;
  const P = (rest: string, lab = A) => `/api/labs/${lab}/pt/${rest}`;
  const staffLabId = Number(one("SELECT id FROM staff_labs WHERE tier2_lab_id = ?", A).id);

  // Programs and results (made up)
  const prog = seed("pt_enrollments_v2", { user_id: OWNER.id, lab_id: A, vendor: "CAP", program_name: "Chemistry Core", pt_category: "General Chemistry", year_enrolled: 2026 });
  const xProg = seed("pt_enrollments_v2", { user_id: OTHER.id, lab_id: X, vendor: "API", program_name: "Lab X Program", pt_category: "General Chemistry", year_enrolled: 2026 });
  const tess = w.roster("Tess", "Tester");
  const rec = (body: any, lab = A, who: Login = EDITOR) => call(who, "POST", P("results", lab), { enrollment_id: prog, event_date: "2026-03-02", ...body });
  const glu = (await rec({ event_id: "2026-B", analyte: "Glucose", your_result: 130, peer_mean: 100, peer_sd: 5, acceptable_low: 90, acceptable_high: 110, pass_fail: "fail", tested_by_employee_id: tess, your_method: "Hexokinase" })).j.id;
  const na = (await rec({ event_id: "2026-B", analyte: "Sodium", your_result: 140, peer_mean: 139, peer_sd: 2, pass_fail: "pass" })).j.id;
  const other = (await rec({ event_id: "2026-C", analyte: "Potassium", your_result: 4.1, pass_fail: "pass" })).j.id;
  const xRes = (await call(OTHER, "POST", P("results", X), { enrollment_id: xProg, event_date: "2026-03-02", event_id: "X-1", analyte: "Glucose", pass_fail: "fail" })).j.id;

  // People: the investigator (TC on the roster), a roster member with no supervisory role, the medical director and a designee
  const roleRow = (emp: number, role: string) => seed("staff_roles", { employee_id: emp, lab_id: staffLabId, role });
  const INV = await login("inv", "Ina Investigator"); member(A, INV); seat(OWNER.id, INV, A);
  const invEmp = w.roster("Ina", "Investigator"); sqlite.prepare("UPDATE staff_employees SET login_user_id = ? WHERE id = ?").run(INV.id, invEmp); roleRow(invEmp, "TC");
  const TPONLY = await login("tponly", "Tim Testing"); member(A, TPONLY); seat(OWNER.id, TPONLY, A);
  const tpEmp = w.roster("Tim", "Testing"); sqlite.prepare("UPDATE staff_employees SET login_user_id = ? WHERE id = ?").run(TPONLY.id, tpEmp); roleRow(tpEmp, "TP");
  const MD = await login("md", "Dr Mara Director"); member(A, MD); seat(OWNER.id, MD, A, { type: "view_only", perms: { mode: "view_all" } });
  sqlite.prepare("UPDATE labs SET medical_director_email = ? WHERE id = ?").run(MD.email, A);
  const DES = await login("des", "Dee Designee"); member(A, DES); seat(OWNER.id, DES, A, { type: "view_only", perms: { mode: "view_all" } });
  seed("director_delegations", { lab_id: A, delegate_user_id: DES.id, delegate_name: "Dee Designee", position: "technical_supervisor", complexity_scope: "high", responsibilities_json: JSON.stringify({ pt_program: true }), status: "active", created_by_user_id: OWNER.id, signed_at: now, created_at: now, updated_at: now });

  const open = (resultId: number, who: Login = EDITOR) => call(who, "POST", P("investigations"), { result_id: resultId });
  const get = (id: number, who: Login = EDITOR) => call(who, "GET", P(`investigations/${id}`));
  const save = (id: number, content: any, who: Login = EDITOR) => call(who, "PUT", P(`investigations/${id}`), { content });
  const sign = (id: number, who: Login, role: string, password = PW) => call(who, "POST", P(`investigations/${id}/sign`), { role, typed_name: who.name, password });
  const unlock = (id: number, who: Login, reason?: string) => call(who, "POST", P(`investigations/${id}/unlock`), reason === undefined ? {} : { reason });

  // ── 1. Opening one ─────────────────────────────────────────────────────────
  const o = await open(glu);
  const c0 = o.j?.content;
  check("1a. opened on the event, prefilled from it", o.s === 201 && o.j.state === "drafting" && o.j.next_role === "investigator" && c0.survey_year === "2026" && c0.vendor === "CAP"
    && c0.assessment.includes("unacceptable") && c0.assessment.includes("below_100") && c0.samples.length === 1 && c0.samples[0].analyte === "Glucose"
    && c0.samples[0].reported === "130" && c0.samples[0].intended === "100" && c0.samples[0].acceptable_range === "90 - 110" && c0.samples[0].tech_name === "Tess Tester" && c0.instrument_method === "Hexokinase",
    `${o.s} ${o.text.slice(0, 300)}`);
  const inv1 = Number(o.j.id);
  const byEvent = (await call(EDITOR, "GET", `${P("investigations")}?result_id=${na}`)).j;
  const byOther = (await call(EDITOR, "GET", `${P("investigations")}?result_id=${other}`)).j;
  check("1b. listed under its event (by any of its results), not under another event", Array.isArray(byEvent) && byEvent.length === 1 && byEvent[0].id === inv1 && Array.isArray(byOther) && byOther.length === 0);
  check("1c. another laboratory's result isn't found from here", (await open(xRes)).s === 404 && (await call(EDITOR, "GET", `${P("investigations")}?result_id=${xRes}`)).s === 404);
  const before1 = one("SELECT COUNT(*) AS n FROM pt_investigations").n;
  check("1d. a view-only seat can't open one; a Staff login and another customer read none", (await open(glu, VIEWER)).s === 403 && (await get(inv1, STAFF)).j?.code === "STAFF_OWN_ONLY"
    && (await call(OTHER, "GET", P(`investigations/${inv1}`))).s === 403 && one("SELECT COUNT(*) AS n FROM pt_investigations").n === before1);
  check("1e. the view-only reviewer reads it", (await get(inv1, VIEWER)).s === 200);
  check("1f. an audit row records the opening", w.audits("pt_investigation", inv1).some((a: any) => a.action === "create" && a.module === "veritapt"));

  // ── 2. Saving ──────────────────────────────────────────────────────────────
  const { PT_INV_GRID_KEYS } = await import("../../shared/ptInvestigation");
  const complete = {
    ...c0, category: "chem_core", event_number: "1", vendor: "CAP",
    grid: Object.fromEntries(PT_INV_GRID_KEYS.map((k, i) => [k, i === 0 ? "yes" : "no"])), cal_interval: "6 months", last_cal_date: "2026-02-20", last_cal_ver: "2026-01-15",
    findings: "Calibration drift on the analyzer the day of testing; repeat after recalibration within range.", root_causes: ["analytic"], action: "Recalibrated; repeat acceptable; QC reviewed for the period with no shift found.",
    retraining_required: "no", patient_impact: "no", patient_impact_how: "QC in range before and after; patient results reviewed for the run showed no shift.",
  };
  const sv = await save(inv1, { ...complete, vendor: "Somebody", category: "made_up" });
  check("2a. choices outside the form are dropped", sv.s === 200 && sv.j.content.vendor === "" && sv.j.content.category === "", `${sv.s} ${sv.text.slice(0, 200)}`);
  const ok2 = await save(inv1, complete);
  check("2b. a complete form saves and reads complete", ok2.s === 200 && ok2.j.missing.length === 0 && ok2.j.content.grid.acceptable_condition === "yes", JSON.stringify(ok2.j?.missing));
  const phi = await save(inv1, { ...complete, findings: "Repeat on MRN 12345678 was fine" });
  check("2c. text that looks like patient information is refused and nothing changes", phi.s === 400 && phi.j.code === "PHI_REFUSED" && (await get(inv1)).j.content.findings === complete.findings);
  check("2d. a view-only seat can't save", (await save(inv1, complete, VIEWER)).s === 403);

  // ── 3. Signing in order ────────────────────────────────────────────────────
  // Since 2026-12-24 a second "Open" on an event whose failing analyte has one is refused (ALL_HELD, pinned in
  // pt-investigations-by-analyte.test.ts); one of the whole event still opens.
  const inc = Number((await call(EDITOR, "POST", P("investigations"), { result_id: na, whole_event: true })).j.id);
  const incS = await sign(inc, INV, "investigator");
  check("3a. an incomplete investigation isn't signed; it says what's missing", incS.s === 409 && incS.j.code === "INCOMPLETE" && Array.isArray(incS.j.missing) && incS.j.missing.length > 0);
  const wo = await sign(inv1, MD, "medical_director");
  check("3b. out of order is refused, naming the next sign-off", wo.j?.code === "WRONG_ORDER" && wo.j.error === "The next sign-off is the TC/GS performing the investigation." && (await sign(inv1, ADMIN_A, "administrative_director")).j?.code === "WRONG_ORDER", wo.j?.error);
  check("3c. the TC/GS must be on the roster, with TC, TS, GS or LD", (await sign(inv1, EDITOR, "investigator")).j?.code === "NOT_ON_ROSTER" && (await sign(inv1, TPONLY, "investigator")).j?.code === "NOT_QUALIFIED");
  const bad = await sign(inv1, INV, "investigator", "wrong-password");
  check("3d. a wrong password signs nothing", bad.s === 401 && one("SELECT COUNT(*) AS n FROM pt_investigation_signatures WHERE investigation_id = ?", inv1).n === 0);
  const s1 = await sign(inv1, INV, "investigator");
  const sig1 = one("SELECT * FROM pt_investigation_signatures WHERE investigation_id = ? AND role = 'investigator'", inv1);
  check("3e. the investigator signs; the signature keeps how and a hash of what was signed", s1.s === 200 && s1.j.state === "awaiting_administrative_director" && sig1.signed_with === "password" && /^[0-9a-f]{64}$/.test(sig1.content_sha) && sig1.signer_via === "TC", `${s1.s} ${s1.text.slice(0, 200)}`);
  const locked1 = await save(inv1, { ...complete, action: "changed" });
  check("3f. once signed the form can't change", locked1.s === 409 && locked1.j.code === "SIGNED" && (await get(inv1)).j.content.action === complete.action);
  check("3g. the administrative director is the owner or an admin", (await sign(inv1, EDITOR, "administrative_director")).s === 403);
  const s2 = await sign(inv1, ADMIN_A, "administrative_director");
  check("3h. an admin signs as the administrative director", s2.s === 200 && s2.j.state === "awaiting_medical_director");
  const s3 = await sign(inv1, MD, "medical_director");
  check("3i. the medical director, on a view-only seat, signs and the record locks", s3.s === 200 && s3.j.state === "locked" && !!one("SELECT locked_at FROM pt_investigations WHERE id = ?", inv1).locked_at, `${s3.s} ${s3.text.slice(0, 200)}`);
  const { labToday, labTimeZoneById } = await import("../../server/dateLocal");
  check("3l. a signature's day is the lab's own, not the UTC date", s3.j.signatures.every((x: any) => x.signature?.signed_day === labToday(labTimeZoneById(sqlite, A))), JSON.stringify(s3.j.signatures.map((x: any) => x.signature?.signed_day)));
  check("3j. nothing signs after that", (await sign(inv1, MD, "medical_director")).j?.code === "LOCKED");
  check("3k. each signature has an audit row", w.audits("pt_investigation", inv1).filter((a: any) => /signed by/.test(a.entity_label || "")).length === 3);

  // ── 4. A designee ──────────────────────────────────────────────────────────
  await save(inc, { ...complete, samples: [{ ...complete.samples[0], analyte: "Sodium" }] });
  await sign(inc, INV, "investigator"); await sign(inc, OWNER, "administrative_director");
  const vw = await sign(inc, VIEWER, "medical_director");
  check("4a. a view-only seat with no director role or PT duty is refused by the route itself", vw.s === 403 && vw.j?.code === "NOT_QUALIFIED", `${vw.s} ${vw.text.slice(0, 160)}`);
  const ds = await sign(inc, DES, "medical_director");
  check("4b. a designee whose letter holds the PT responsibility signs as the medical director or designee", ds.s === 200 && ds.j.state === "locked" && /designee/.test(one("SELECT signer_via FROM pt_investigation_signatures WHERE investigation_id = ? AND role = 'medical_director'", inc).signer_via));

  // ── 5. Unlocking ───────────────────────────────────────────────────────────
  check("5a. an editor can't unlock, and a reason is required", (await unlock(inv1, EDITOR, "fix a typo")).s === 403 && (await unlock(inv1, ADMIN_A)).j?.code === "REASON_REQUIRED");
  const ul = await unlock(inv1, ADMIN_A, "Corrected the calibration date");
  const revoked = all("SELECT * FROM pt_investigation_signatures WHERE investigation_id = ?", inv1);
  check("5b. unlocking revokes every signature and keeps them, with the reason", ul.s === 200 && ul.j.state === "drafting" && revoked.length === 3 && revoked.every((s: any) => s.revoked_at && s.revoke_reason === "Corrected the calibration date")
    && ul.j.history.length === 3 && !one("SELECT locked_at FROM pt_investigations WHERE id = ?", inv1).locked_at);
  check("5c. the form can change again, and an audit row records the unlock", (await save(inv1, { ...complete, action: complete.action + " Retrained the evening shift." })).s === 200 && w.audits("pt_investigation", inv1).some((a: any) => /unlocked/.test(a.entity_label || "")));
  const desUnlock = await unlock(inc, DES, "Second look");
  check("5d. unlocking isn't a signature: a designee on a view-only seat is refused by the view-only gate; the owner unlocks; with nothing signed there's nothing to unlock",
    desUnlock.s === 403 && desUnlock.j?.error === "view_only_seat" && (await unlock(inc, OWNER, "Second look")).s === 200 && (await unlock(inc, OWNER, "Again")).j?.code === "NOT_SIGNED", `${desUnlock.s} ${desUnlock.text.slice(0, 120)}`);

  // ── 6. Veritas support ─────────────────────────────────────────────────────
  const sp = await sign(inv1, SUPPORT, "investigator"), su = await unlock(inv1, SUPPORT, "x");
  check("6a. Veritas support can't sign or unlock", sp.s === 403 && sp.j?.code === "VLS_SUPPORT_CANNOT_SIGN" && su.s === 403 && su.j?.code === "VLS_SUPPORT_CANNOT_SIGN", `${sp.s} ${sp.j?.code} ${su.s} ${su.j?.code}`);

  // ── 7. The review links it ─────────────────────────────────────────────────
  const invOther = Number((await open(other)).j.id);
  const d = (await call(EDITOR, "GET", P(`events/${glu}`))).j;
  check("7a. the review offers this event's investigations and not another event's", d.options?.investigations?.some((v: any) => v.id === inv1) && d.options.investigations.some((v: any) => v.id === inc) && !d.options.investigations.some((v: any) => v.id === invOther), JSON.stringify(d.options?.investigations));
  const noLink = await call(EDITOR, "POST", P("event-reviews"), { result_id: glu, review_token: d.review_token, corrective_action_ids: [], finding_ids: [] });
  const wrong = await call(EDITOR, "POST", P("event-reviews"), { result_id: glu, review_token: d.review_token, corrective_action_ids: [], finding_ids: [], investigation_ids: [invOther] });
  const rv = await call(EDITOR, "POST", P("event-reviews"), { result_id: glu, review_token: d.review_token, corrective_action_ids: [], finding_ids: [], investigation_ids: [inv1] });
  const d2 = (await call(EDITOR, "GET", P(`events/${glu}`))).j;
  check("7b. an unacceptable event still needs a link; another event's investigation is refused; this one satisfies it", noLink.j?.code === "LINK_REQUIRED" && wrong.s === 400 && rv.s === 201
    && d2.reviews?.[0]?.investigations?.[0]?.id === inv1 && d2.reviews[0].investigations[0].state === "drafting", `${noLink.s} ${wrong.s} ${rv.s} ${JSON.stringify(d2.reviews?.[0]?.investigations)}`);

  // ── 8. The pieces around it ────────────────────────────────────────────────
  const { itemForGate } = await import("../../server/directorDelegation");
  const { isQualifiedSigningRequest } = await import("../../server/qualifiedSigning");
  const { isSignaturePurpose } = await import("../../shared/eSignature");
  const { EXPORT_TABLES } = await import("../../server/exportAllTables");
  check("8a. the PT responsibility is a gate", itemForGate("pt_program" as any)?.key === "pt_program");
  check("8b. only the sign route passes the view-only gate", isQualifiedSigningRequest("POST", `/api/labs/${A}/pt/investigations/${inv1}/sign`) && !isQualifiedSigningRequest("POST", `/api/labs/${A}/pt/investigations/${inv1}/unlock`) && !isQualifiedSigningRequest("PUT", `/api/labs/${A}/pt/investigations/${inv1}`));
  check("8c. three signature purposes", ["pt_investigation_investigator", "pt_investigation_admin_director", "pt_investigation_medical_director"].every((p) => isSignaturePurpose(p)));
  check("8d. Download all records takes both tables", !!(EXPORT_TABLES as any).pt_investigations && !!(EXPORT_TABLES as any).pt_investigation_signatures);
  check("8e. a sister lab sees none of them", (await call(EDITOR, "GET", P("investigations", B))).s !== 200 || ((await call(EDITOR, "GET", P("investigations", B))).j || []).length === 0);

  // ── 9. One-click acceptable on an ungraded result ─────────────────────────
  const { ptInvAssessmentOf } = await import("../../shared/ptInvestigation");
  const { PT_REFEREE_CRITERIA } = await import("../../shared/ptEvents");
  const edu = (await rec({ event_id: "2026-E", analyte: "Cell ID", pass_fail: "ungraded", ungraded_reason: "educational" })).j.id;
  const cons = (await rec({ event_id: "2026-E", analyte: "WBC", your_result: 7.1, pass_fail: "ungraded", ungraded_reason: "no_consensus" })).j.id;
  const eventOf = async (id: number) => (await call(EDITOR, "GET", P(`events/${id}`))).j.event;
  const a0 = ptInvAssessmentOf((await eventOf(edu)).results);
  check("9a. before any evaluation, the educational and ungraded results call for an investigation", a0.includes("educational") && a0.includes("ungraded"), a0.join());
  const QUICK = { method: "referee", method_notes: "", acceptance_criteria: PT_REFEREE_CRITERIA, result_summary: "", conclusion: "pass", performed_date: "2026-03-05" };
  const q1 = await call(EDITOR, "POST", P(`results/${edu}/evaluations`), QUICK);
  const e1 = await eventOf(edu);
  const r1 = e1.results.find((r: any) => r.id === edu);
  check("9b. the one-click evaluation is taken: compared against the referee results, acceptable, who and when", q1.s === 201 && r1.evaluation_open === false && r1.evaluations[0].method === "referee"
    && r1.evaluations[0].conclusion === "pass" && r1.evaluations[0].acceptance_criteria === PT_REFEREE_CRITERIA && r1.evaluations[0].recorded_by_name === "Ed Editor" && r1.status === "ungraded", `${q1.s} ${q1.text.slice(0, 160)}`);
  const a1 = ptInvAssessmentOf(e1.results);
  check("9c. the educational result evaluated acceptable no longer calls for an investigation; the other ungraded one still does", !a1.includes("educational") && a1.includes("ungraded"), a1.join());
  await call(EDITOR, "POST", P(`results/${cons}/evaluations`), { ...QUICK, conclusion: "fail" });
  const a2 = ptInvAssessmentOf((await eventOf(cons)).results);
  check("9d. an ungraded result whose newest evaluation is unacceptable still calls for one", a2.includes("ungraded") && !a2.includes("educational"), a2.join());
  await call(EDITOR, "POST", P(`results/${cons}/evaluations`), QUICK);
  const e3 = await eventOf(cons);
  check("9e. a newer acceptable evaluation settles it, and the event calls for none", ptInvAssessmentOf(e3.results).length === 0, ptInvAssessmentOf(e3.results).join());
  const byHand = await open(edu);
  check("9f. one can still be opened by hand; it doesn't list the settled results as samples needing a look", byHand.s === 201 && byHand.j.content.assessment.length === 0
    && byHand.j.content.samples.length === 2, `${byHand.s} ${JSON.stringify(byHand.j?.content?.samples?.map((x: any) => x.analyte))}`);
  const aaRef = await call(EDITOR, "POST", "/api/pt/aa-records", { analyte: "Lipase", method: "referee", frequency_per_year: 2 }, A);
  const aaOk = await call(EDITOR, "POST", "/api/pt/aa-records", { analyte: "Lipase", method: "peer_group", frequency_per_year: 2 }, A);
  check("9g. the referee method is an evaluation's only: an alternative assessment record refuses it and keeps its own list", aaRef.s === 400 && aaOk.s < 300, `${aaRef.s} ${aaOk.s}`);
  check("9h. a view-only seat can't record the one-click evaluation", (await call(VIEWER, "POST", P(`results/${cons}/evaluations`), QUICK)).s === 403);
  finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
