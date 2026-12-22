// tests/integration/competency-observer-role.test.ts
//
// BUG-075 (Michael Q35 = 1, 2026-10-27): the Element 1 / 4 observer must be one of the lab's Laboratory Director,
// Technical Consultant or Technical Supervisor people in VeritaStaff, and every save path refuses anyone else on a new
// or changed value; a value already saved on the record is left alone (records moved over from paper keep their
// history). Scratch DB, made-up people.
// This pins:
//   1. the observer list: LD/TC/TS only (a GS is not on it), people who have left listed last with active false
//   2. the person page save (per-method PUT): a GS refused with nothing written; a TC (any case or punctuation), a
//      person who has left, and first + last initials of someone with a middle initial all save; N/A skips the check
//   3. an unmatched value saved before the check re-saves unchanged, and changing it to another unmatched value is refused
//   4. the program-assessment routes (lab-scoped POST / PUT and the legacy POST / PUT) follow the same rule
//   5. REQ-201 (Redington, Michael Q97 = 1, 2026-12-21): a GS whose active Letter of Delegation covers competency is an
//      observer on a high complexity method and signs there; never on a moderate one, on the program form, with a draft or
//      other-duty delegation, or once it is revoked (a signature already made stays)
//   6. REQ-201 mixed methods (Michael Q98 = 1, 2026-12-21): on a method that also runs a moderate test, or a test with no
//      complexity set, the delegated GS is not an observer (save, person page, to-sign list, signature); a waived test on
//      an all-high method doesn't change it; a group reads as one method
//   7. the method sign-off on a mixed method (Michael Q101 = 1, 2026-12-21): a delegated GS signs it only with TC or TS for
//      its specialty, electronically, from paper and as an assigned assessor; the all-high method still takes them
// Run: npm run test:competency-observer-role

import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
import { registerRoutes } from "../../server/routes";
import { db } from "../../server/db";
import { observerProblem, observersForMethod, methodObserverKind } from "../../server/competencyObserver";
import { matchObserver } from "../../shared/competencyObserver";
import { labLocalDate, labTimeZoneById } from "../../server/dateLocal";
import { signerOptionFor, MIXED_METHOD_SIGNER } from "../../shared/competencySignoff";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}

async function main() {
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";
  const app = express(); app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app); await registerRoutes(server, app);
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address(); const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const call = async (method: string, p: string, body?: unknown, token?: string, labId?: number) => {
    const r = await fetch(base + p, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(labId ? { "X-Active-Lab-Id": String(labId) } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let j: any = {}; try { j = await r.json(); } catch { /* not JSON */ }
    return { s: r.status, j };
  };

  try {
    // 0. pure rule
    const obs = [{ employeeId: 1, name: "Chen, Morgan Q.", initials: "MQC", roles: ["LD"], active: true }];
    check("0. pure rule: full and first + last initials pass, others refused, kept values pass",
      observerProblem(obs, [{ element: 1, value: "m.q.c." }, { element: 4, value: "mc" }]) === null
      && /Element 4 observer "ZZ"/.test(observerProblem(obs, [{ element: 4, value: "ZZ" }]) || "")
      && observerProblem(obs, [{ element: 1, value: "ZZ" }], ["zz"]) === null
      && observerProblem(obs, [{ element: 1, value: "" }, { element: 1, value: null }]) === null);

    const email = `it-observer-${Date.now()}@example.com`;
    const owner = (await call("POST", "/api/auth/register", { email, password: ["Zq", "obs", "7x!"].join("-"), name: "IT Observer", hipaa_acknowledged: true })).j;
    const tk = owner.token;
    const labId = Number((await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Observer Lab", plan: "hospital" })).j.labId);
    const L = `/api/labs/${labId}`;
    await call("POST", `${L}/staff/lab`, { labName: "Observer Lab", cliaNumber: "11D7654375", accreditationBody: "CLIA_ONLY", complexity: "high" }, tk, labId);
    const mapId = (await call("POST", `${L}/veritamap/maps`, { name: "Core" }, tk, labId)).j.id;
    await call("POST", `/api/admin/veritamap/seed-map?secret=${ADMIN}`, { mapId, defaultActive: 1, instruments: [
      { name: "Mini i-Sed", category: "Hematology", tests: [{ analyte: "Sed Rate", specialty: "Hematology", complexity: "MODERATE", active: 1 }] },
    ] });
    const SED = Number((sqlite.prepare("SELECT id FROM veritamap_instruments WHERE instrument_name = 'Mini i-Sed' AND map_id = ?").get(mapId) as any)?.id);
    // The lab's own day: the UTC date is already tomorrow after about 7 PM Eastern, and an observation dated then is refused.
    const now = new Date().toISOString(); const today = labLocalDate(now, false, labTimeZoneById(sqlite, labId));
    const mk = async (body: any) => Number((await call("POST", `${L}/staff/employees`, body, tk, labId)).j.id);
    const tech = await mk({ lastName: "Reyes", firstName: "Ana", highestComplexity: "M", performsTesting: true, hireDate: "2020-01-06" });
    sqlite.prepare("INSERT INTO staff_employee_instruments (employee_id, instrument_id, created_at) VALUES (?, ?, ?)").run(tech, SED, now);
    const tc = await mk({ lastName: "Tate", firstName: "Casey", highestComplexity: "H", roles: [{ role: "TC", specialtyNumber: 8 }] });
    const gs = await mk({ lastName: "Ellis", firstName: "Jordan", highestComplexity: "H", roles: [{ role: "GS" }] });
    const ld = await mk({ lastName: "Chen", firstName: "Morgan", middleInitial: "Q", highestComplexity: "H", roles: [{ role: "LD" }] });
    const former = await mk({ lastName: "Brooks", firstName: "Taylor", highestComplexity: "H", roles: [{ role: "TS", specialtyNumber: 8 }] });
    sqlite.prepare("UPDATE staff_employees SET status = 'terminated', terminated_at = ? WHERE id = ?").run(now, former);
    check("0b. fixture: one moderate system, a tech, a TC, a GS, an LD with a middle initial, a TS who has left",
      SED > 0 && [tech, tc, gs, ld, former].every((x) => x > 0));

    // 1. observer list
    const list = (await call("GET", `${L}/staff/qualified-observers`, undefined, tk, labId)).j as any[];
    const ini = (list || []).map((o) => `${o.initials}${o.active ? "" : "*"}`).join(",");
    check("1. observer list: LD/TC/TS only, the person who left listed last as not active", ini === "MQC,CT,TB*", ini);

    // 2. person page save
    const els = (o1: any, o4: any, extra: any = {}) => [
      { num: 1, specimenId: "S-100", observerInitials: o1, passed: true, ...(extra[1] || {}) },
      { num: 2, evidence: "LIS result review", date: today, passed: true },
      { num: 3, qcDate: today, passed: true },
      { num: 4, dateObserved: today, observerInitials: o4, passed: true, ...(extra[4] || {}) },
      { num: 5, sampleType: "PT", sampleId: "PT-1", acceptable: true, passed: true },
      { num: 6, quizId: "Q-1", score: 100, dateTaken: today, passed: true },
    ];
    const put = (elements: any[]) => call("PUT", `${L}/competency/employee/${tech}/test-system/${SED}`, { elements }, tk, labId);
    const itemsBefore = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM competency_assessment_items").get() as any).n);
    const r2a = await put(els("JE", "CT"));
    const itemsAfter = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM competency_assessment_items").get() as any).n);
    check("2a. a GS as the Element 1 observer is refused, nothing written",
      r2a.s === 400 && /Element 1 observer "JE" is not a Laboratory Director, Technical Consultant or Technical Supervisor in VeritaStaff/.test(r2a.j.error || "") && itemsAfter === itemsBefore,
      `${r2a.s} ${r2a.j.error} items ${itemsBefore}->${itemsAfter}`);
    const r2b = await put(els("c.t.", "TB"));
    check("2b. a TC (lower case, dots) and a TS who has left both save", r2b.s === 200, `${r2b.s} ${r2b.j.error || ""}`);
    const r2c = await put(els("MC", "MQC"));
    check("2c. the LD saves under first + last and under full initials", r2c.s === 200, `${r2c.s} ${r2c.j.error || ""}`);
    const r2d = await put(els("CT", "JE", { 4: { na: true, naJustification: "No maintenance on this system" } }));
    check("2d. an N/A element is not checked", r2d.s === 200, `${r2d.s} ${r2d.j.error || ""}`);

    // 3. a value saved before the check (made-up "ZZ", as a moved-over record would carry) stays; changing it is checked
    sqlite.prepare(
      "UPDATE competency_assessment_items SET el1_observer_initials = 'ZZ' WHERE instrument_id = ? AND element_number = 1 AND signoff_id IS NULL"
    ).run(SED);
    const r3a = await put(els("ZZ", "CT", { 1: { specimenId: "S-101" } }));
    check("3a. an observer already on the record re-saves unchanged while other fields change", r3a.s === 200, `${r3a.s} ${r3a.j.error || ""}`);
    const r3b = await put(els("YY", "CT"));
    check("3b. changing it to another unmatched observer is refused", r3b.s === 400 && /"YY"/.test(r3b.j.error || ""), `${r3b.s} ${r3b.j.error}`);

    // 4. program-assessment routes
    const programId = Number((await call("POST", `${L}/competency/programs`, { name: "Hematology", department: "Hematology", type: "technical" }, tk, labId)).j.id);
    const item = (o1: string, o4: string) => [{ methodNumber: 1, elementNumber: 1, itemLabel: "Mini i-Sed", el1SpecimenId: "S-1", el1ObserverInitials: o1, el4DateObserved: today, el4ObserverInitials: o4, passed: true }];
    const aBefore = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM competency_assessments").get() as any).n);
    const r4a = await call("POST", `${L}/competency/assessments`, { programId, staffEmployeeId: tech, assessmentType: "initial", assessmentDate: today, items: item("CT", "JE") }, tk, labId);
    const aAfter = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM competency_assessments").get() as any).n);
    check("4a. lab POST: a GS as the Element 4 observer is refused, no record created",
      r4a.s === 400 && /Element 4 observer "JE"/.test(r4a.j.error || "") && aAfter === aBefore, `${r4a.s} ${r4a.j.error} ${aBefore}->${aAfter}`);
    const r4b = await call("POST", `${L}/competency/assessments`, { programId, staffEmployeeId: tech, assessmentType: "initial", assessmentDate: today, items: item("CT", "MQC") }, tk, labId);
    const aid = Number(r4b.j.id);
    check("4b. lab POST: qualified observers save", (r4b.s === 200 || r4b.s === 201) && aid > 0, `${r4b.s} ${r4b.j.error || ""}`);
    const r4c = await call("PUT", `${L}/competency/assessments/${aid}`, { items: item("JE", "MQC") }, tk, labId);
    check("4c. lab PUT: changing an observer to a GS is refused", r4c.s === 400 && /"JE"/.test(r4c.j.error || ""), `${r4c.s} ${r4c.j.error}`);
    sqlite.prepare("UPDATE competency_assessment_items SET el1_observer_initials = 'ZZ' WHERE assessment_id = ?").run(aid);
    const r4d = await call("PUT", `${L}/competency/assessments/${aid}`, { items: item("ZZ", "MQC") }, tk, labId);
    check("4d. lab PUT: an observer already on the record re-saves unchanged", r4d.s === 200, `${r4d.s} ${r4d.j.error || ""}`);

    // Legacy (no active lab) routes: the program's lab is used.
    const compEmp = Number((sqlite.prepare("SELECT id FROM competency_employees WHERE staff_employee_id = ? AND lab_id = ?").get(tech, labId) as any)?.id);
    const r4e = await call("POST", `/api/competency/assessments`, { programId, employeeId: compEmp, assessmentType: "initial", assessmentDate: today, items: item("JE", "CT") }, tk);
    check("4e. legacy POST: a GS is refused", r4e.s === 400 && /"JE"/.test(r4e.j.error || ""), `${r4e.s} ${r4e.j.error}`);
    const r4f = await call("POST", `/api/competency/assessments`, { programId, employeeId: compEmp, assessmentType: "initial", assessmentDate: today, items: item("CT", "TB") }, tk);
    const lid = Number(r4f.j.id);
    check("4f. legacy POST: qualified observers save", (r4f.s === 200 || r4f.s === 201) && lid > 0, `${r4f.s} ${r4f.j.error || ""}`);
    const r4g = await call("PUT", `/api/competency/assessments/${lid}`, { items: item("CT", "YY") }, tk);
    check("4g. legacy PUT: changing an observer to an unmatched value is refused", r4g.s === 400 && /"YY"/.test(r4g.j.error || ""), `${r4g.s} ${r4g.j.error}`);
    const r4h = await call("PUT", `/api/competency/assessments/${lid}`, { items: item("MC", "TB") }, tk);
    check("4h. legacy PUT: qualified observers save", r4h.s === 200, `${r4h.s} ${r4h.j.error || ""}`);

    // 5. a general supervisor delegated for competency, on a method whose tests are all high complexity (and one waived)
    await call("POST", `/api/admin/veritamap/seed-map?secret=${ADMIN}`, { mapId, defaultActive: 1, instruments: [
      { name: "Smear Bench", category: "Hematology", tests: [{ analyte: "Manual Smear Review", specialty: "Hematology", complexity: "HIGH", active: 1 }, { analyte: "Body Fluid Cell Count", specialty: "Hematology", complexity: "HIGH", active: 1 }, { analyte: "Fecal Occult Blood", specialty: "General Chemistry", complexity: "WAIVED", active: 1 }] },
      { name: "XN-1000", category: "Hematology", tests: [{ analyte: "Hemoglobin", specialty: "Hematology", complexity: "MODERATE", active: 1 }, { analyte: "Manual Smear Review", specialty: "Hematology", complexity: "HIGH", active: 1 }] },
    ] });
    const BENCH = Number((sqlite.prepare("SELECT id FROM veritamap_instruments WHERE instrument_name = 'Smear Bench' AND map_id = ?").get(mapId) as any)?.id);
    const XN = Number((sqlite.prepare("SELECT id FROM veritamap_instruments WHERE instrument_name = 'XN-1000' AND map_id = ?").get(mapId) as any)?.id);
    for (const inst of [BENCH, XN]) sqlite.prepare("INSERT INTO staff_employee_instruments (employee_id, instrument_id, created_at) VALUES (?, ?, ?)").run(tech, inst, now);
    const putXn = (elements: any[]) => call("PUT", `${L}/competency/employee/${tech}/test-system/${BENCH}`, { elements }, tk, labId);
    const putMixed = (elements: any[]) => call("PUT", `${L}/competency/employee/${tech}/test-system/${XN}`, { elements }, tk, labId);
    const r5a = await putXn(els("JE", "CT"));
    check("5a. no delegation: a GS is refused on a high complexity method, and the message says what would allow it",
      r5a.s === 400 && /Element 1 observer "JE" is not a Laboratory Director/.test(r5a.j.error || "") && /signed Letter of Delegation/.test(r5a.j.error || ""), `${r5a.s} ${r5a.j.error}`);
    const delegate = (status: string, duties: any) => Number(sqlite.prepare(
      "INSERT INTO director_delegations (lab_id, delegate_staff_employee_id, delegate_name, position, complexity_scope, responsibilities_json, status, created_at, updated_at) VALUES (?, ?, 'Jordan Ellis', 'general_supervisor', 'high', ?, ?, ?, ?)"
    ).run(labId, gs, JSON.stringify(duties), status, now, now).lastInsertRowid);
    delegate("draft", { gs_orientation_training: true });
    delegate("active", { gs_orientation_training: false });
    const r5b = await putXn(els("JE", "CT"));
    check("5b. a draft letter, or an active one without competency, doesn't count", r5b.s === 400, `${r5b.s} ${r5b.j.error || ""}`);
    const letter = delegate("active", { gs_orientation_training: true });
    const list5 = (await call("GET", `${L}/staff/qualified-observers`, undefined, tk, labId)).j as any[];
    check("5c. with the letter the GS is listed last and marked; the others aren't marked",
      list5.map((o) => `${o.initials}${o.active ? "" : "*"}${o.delegatedGs ? "+gs" : ""}`).join(",") === "MQC,CT,TB*,JE+gs", JSON.stringify(list5.map((o) => [o.initials, o.roles, o.delegatedGs])));
    const r5d = await put(els("JE", "CT"));
    check("5d. a moderate method still refuses them, and says why", r5d.s === 400 && /covers high complexity methods only/.test(r5d.j.error || "") && /isn't high complexity/.test(r5d.j.error || ""), `${r5d.s} ${r5d.j.error}`);
    const r5e = await call("POST", `${L}/competency/assessments`, { programId, staffEmployeeId: tech, assessmentType: "initial", assessmentDate: today, items: item("CT", "JE") }, tk, labId);
    check("5e. the program form still takes LD, TC or TS only", r5e.s === 400 && /This form takes a Laboratory Director/.test(r5e.j.error || ""), `${r5e.s} ${r5e.j.error}`);
    const r5f = await putXn(els("JE", "je"));
    check("5f. the high complexity method saves with the GS on Elements 1 and 4", r5f.s === 200, `${r5f.s} ${r5f.j.error || ""}`);
    const seen = async (inst: number, n: number) => ((((await call("GET", `${L}/competency/employee/${tech}`, undefined, tk, labId)).j.testSystems || []) as any[]).find((t) => t.instrumentId === inst)?.elements || []).find((e: any) => e.num === n);
    check("5g. the record names the GS as the observer still to sign", (await seen(BENCH, 1))?.observer?.observerName === "Jordan Ellis" && !(await seen(BENCH, 1))?.observer?.signed);

    // The GS signs as themselves: the test's own sign-in is linked to their VeritaStaff entry.
    const ownerId = Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email) as any).id);
    sqlite.prepare("UPDATE staff_employees SET login_user_id = ? WHERE id = ?").run(ownerId, gs);
    // A moderate entry carrying their initials from before (never saved by these routes) isn't theirs to sign.
    sqlite.prepare("UPDATE competency_assessment_items SET el1_observer_initials = 'JE' WHERE instrument_id = ? AND element_number = 1 AND signoff_id IS NULL").run(SED);
    const toSign = (await call("GET", `${L}/competency/to-sign`, undefined, tk, labId)).j;
    const mine = (toSign.observations || []) as any[];
    check("5h. their list holds the two high complexity observations and not the moderate one", toSign.me?.observer === true && mine.length === 2 && mine.every((o) => o.instrumentId === BENCH), JSON.stringify(mine.map((o) => [o.instrumentId, o.element])));
    const sign = (items: any[]) => call("POST", `${L}/competency/observations/sign`, { typedName: "Jordan Ellis", password: ["Zq", "obs", "7x!"].join("-"), items }, tk, labId);
    const sedItem = Number((sqlite.prepare("SELECT id FROM competency_assessment_items WHERE instrument_id = ? AND element_number = 1 AND signoff_id IS NULL ORDER BY id DESC").get(SED) as any).id);
    const r5i = await sign([{ itemId: mine.find((o) => o.element === 1)?.itemId, dateObserved: today, result: "pass" }, { itemId: sedItem, dateObserved: today, result: "pass" }]);
    const sigRow = sqlite.prepare("SELECT observer_role, observer_name, typed_name FROM competency_observation_signatures WHERE staff_employee_id = ? AND instrument_id = ?").all(tech, BENCH) as any[];
    check("5i. they sign the high complexity one as GS; the moderate one is refused with the reason",
      r5i.s === 200 && r5i.j.signed === 1 && r5i.j.results?.[1]?.code === "NOT_HIGH_COMPLEXITY" && sigRow.length === 1 && sigRow[0].observer_role === "GS", `${r5i.s} ${JSON.stringify(r5i.j)} ${JSON.stringify(sigRow)}`);
    sqlite.prepare("UPDATE director_delegations SET status = 'revoked', revoked_at = ? WHERE id = ?").run(now, letter);
    const r5j = await sign([{ itemId: mine.find((o) => o.element === 4)?.itemId, dateObserved: today, result: "pass" }]);
    const after = await seen(BENCH, 1);
    check("5j. once the letter is revoked they can't sign; the signature they made stays", r5j.s === 403 && r5j.j.code === "NOT_AN_OBSERVER" && after?.observer?.signed?.name === "Jordan Ellis" && after?.observer?.signed?.role === "GS", `${r5j.s} ${r5j.j.code} ${JSON.stringify(after?.observer)}`);

    // Same initials: the LD/TC/TS is still the one matched, on every method.
    const two = [{ employeeId: 1, name: "Ekman, Jo", firstName: "Jo", lastName: "Ekman", initials: "JE", roles: ["TC"], active: true }, { employeeId: 2, name: "Ellis, Jordan", firstName: "Jordan", lastName: "Ellis", initials: "JE", roles: ["GS"], active: true, delegatedGs: true }];
    check("5k. a TC and a delegated GS with the same initials: the TC is matched", matchObserver(observersForMethod(two, "high"), "JE")?.employeeId === 1 && matchObserver(observersForMethod(two, "other"), "JE")?.employeeId === 1);

    // 6. a method that also runs moderate tests (Michael Q98 = 1): the delegated GS isn't its observer.
    delegate("active", { gs_orientation_training: true });
    const kindOf = methodObserverKind(sqlite, labId);
    check("6a. the rule: the all-high bench (a waived test too) reads high, XN-1000 (moderate + high) mixed, the Sed Rate analyzer other",
      kindOf(BENCH) === "high" && kindOf(XN) === "mixed" && kindOf(SED) === "other", `${kindOf(BENCH)} ${kindOf(XN)} ${kindOf(SED)}`);
    const viewTs = (((await call("GET", `${L}/competency/employee/${tech}`, undefined, tk, labId)).j.testSystems || []) as any[]);
    const kindSeen = (inst: number) => viewTs.find((t) => t.instrumentId === inst)?.observerKind;
    check("6b. the person page carries each method's standing (XN-1000 still reads HIGH as its complexity)",
      kindSeen(BENCH) === "high" && kindSeen(XN) === "mixed" && kindSeen(SED) === "other" && viewTs.find((t) => t.instrumentId === XN)?.complexity === "HIGH",
      JSON.stringify(viewTs.map((t) => [t.instrumentId, t.complexity, t.observerKind])));
    const mixedBefore = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM competency_assessment_items WHERE instrument_id = ?").get(XN) as any).n);
    const r6c = await putMixed(els("JE", "CT"));
    const mixedAfter = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM competency_assessment_items WHERE instrument_id = ?").get(XN) as any).n);
    check("6c. saving the delegated GS as the observer on XN-1000 is refused with the reason, nothing written",
      r6c.s === 400 && /covers high complexity methods only/.test(r6c.j.error || "") && /also runs moderate complexity tests/.test(r6c.j.error || "") && /493\.1413\(b\)\(8\)/.test(r6c.j.error || "") && mixedAfter === mixedBefore,
      `${r6c.s} ${r6c.j.error} items ${mixedBefore}->${mixedAfter}`);
    const r6d = await putMixed(els("CT", "MQC"));
    check("6d. a TC and the LD save on XN-1000", r6d.s === 200, `${r6d.s} ${r6d.j.error || ""}`);
    // An XN-1000 entry carrying the GS's initials from before (never saved by these routes) isn't theirs to sign.
    sqlite.prepare("UPDATE competency_assessment_items SET el1_observer_initials = 'JE' WHERE instrument_id = ? AND element_number = 1 AND signoff_id IS NULL").run(XN);
    const mine6 = (((await call("GET", `${L}/competency/to-sign`, undefined, tk, labId)).j.observations || []) as any[]);
    const xnItem = Number((sqlite.prepare("SELECT id FROM competency_assessment_items WHERE instrument_id = ? AND element_number = 1 AND signoff_id IS NULL ORDER BY id DESC").get(XN) as any).id);
    const r6e = await sign([{ itemId: xnItem, dateObserved: today, result: "pass" }]);
    const xnSigs = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM competency_observation_signatures WHERE instrument_id = ?").get(XN) as any).n);
    check("6e. it isn't on their to-sign list, and signing it is refused as MIXED_COMPLEXITY with nothing signed",
      mine6.every((o) => o.instrumentId !== XN) && r6e.s === 200 && r6e.j.signed === 0 && r6e.j.results?.[0]?.code === "MIXED_COMPLEXITY" && /also runs moderate complexity tests/.test(r6e.j.results?.[0]?.message || "") && xnSigs === 0,
      `${JSON.stringify(mine6.map((o) => o.instrumentId))} ${r6e.s} ${JSON.stringify(r6e.j)} sigs ${xnSigs}`);
    const xnView = (((await call("GET", `${L}/competency/employee/${tech}`, undefined, tk, labId)).j.testSystems || []) as any[]).find((t) => t.instrumentId === XN);
    const xnObs = (xnView?.elements || []).find((e: any) => e.num === 1)?.observer;
    check("6f. the person page doesn't name the GS as XN-1000's observer", !xnObs?.observerName || xnObs.observerName !== "Jordan Ellis", JSON.stringify(xnObs));
    // A test with no complexity set counts as not high.
    sqlite.prepare("UPDATE veritamap_instrument_tests SET complexity = '' WHERE instrument_id = ? AND analyte = 'Body Fluid Cell Count'").run(BENCH);
    const blankKind = methodObserverKind(sqlite, labId)(BENCH);
    sqlite.prepare("UPDATE veritamap_instrument_tests SET complexity = 'HIGH' WHERE instrument_id = ? AND analyte = 'Body Fluid Cell Count'").run(BENCH);
    check("6g. a test with no complexity set makes the bench mixed", blankKind === "mixed", blankKind);
    // A group is one method: the all-high bench grouped with XN-1000 reads mixed through either member.
    const gid = Number(sqlite.prepare("INSERT INTO competency_instrument_groups (lab_id, name, created_at, updated_at) VALUES (?, 'Hematology bench', ?, ?)").run(labId, now, now).lastInsertRowid);
    for (const inst of [BENCH, XN]) sqlite.prepare("INSERT INTO competency_instrument_group_members (group_id, lab_id, instrument_id, created_at) VALUES (?, ?, ?, ?)").run(gid, labId, inst, now);
    const grouped = methodObserverKind(sqlite, labId);
    check("6h. grouped with XN-1000, the bench reads mixed through either member", grouped(BENCH) === "mixed" && grouped(XN) === "mixed", `${grouped(BENCH)} ${grouped(XN)}`);
    sqlite.prepare("DELETE FROM competency_instrument_group_members WHERE group_id = ?").run(gid);
    sqlite.prepare("DELETE FROM competency_instrument_groups WHERE id = ?").run(gid);
    const gsOnly = [{ employeeId: 9, name: "Ellis, Jordan", firstName: "Jordan", lastName: "Ellis", initials: "JE", roles: ["GS"], active: true, delegatedGs: true }];
    check("6i. the pure rule refuses the GS on a mixed method with the same words, and takes them on an all-high one",
      /also runs moderate complexity tests/.test(observerProblem(gsOnly, [{ element: 1, value: "JE" }], [], "mixed") || "")
      && observerProblem(gsOnly, [{ element: 1, value: "JE" }], [], "high") === null);

    // 7. the method sign-off on a mixed method (Q101 = 1)
    const cand = (roles: any[], delegated = true) => ({ staffEmployeeId: 9, name: "Ellis, Jordan", roles, gsCompetencyDelegated: delegated });
    const opt = (roles: any[], mixed: boolean, dept = "Hematology") => signerOptionFor(cand(roles), "HIGH", dept, mixed);
    const gsOnlyMixed = opt([{ role: "GS" }], true);
    check("7a. the rule: a delegated GS alone signs an all-high method, not a mixed one, and says why",
      opt([{ role: "GS" }], false)?.eligible === true && opt([{ role: "GS" }], false)?.role === "GS"
      && gsOnlyMixed?.eligible === false && gsOnlyMixed?.reason === MIXED_METHOD_SIGNER, JSON.stringify(gsOnlyMixed));
    check("7b. the rule: with TC for the specialty they sign the mixed method; TC for another specialty doesn't; a TS for it and the LD still sign",
      opt([{ role: "GS" }, { role: "TC", specialty_number: 8 }], true)?.eligible === true
      && opt([{ role: "GS" }, { role: "TC", specialty_number: 7 }], true)?.eligible === false
      && opt([{ role: "TS", specialty_number: 8 }], true)?.eligible === true
      && signerOptionFor({ staffEmployeeId: 3, name: "Chen, Morgan", roles: [{ role: "LD" }] }, "HIGH", "Hematology", true)?.eligible === true);
    const view7 = (((await call("GET", `${L}/competency/employee/${tech}`, undefined, tk, labId)).j.testSystems || []) as any[]);
    const signerOf = (inst: number, name: RegExp) => ((view7.find((t) => t.instrumentId === inst)?.signers || []) as any[]).find((o) => name.test(o.name || ""));
    const jxn = signerOf(XN, /Ellis/), jbench = signerOf(BENCH, /Ellis/), mxn = signerOf(XN, /Chen/);
    check("7c. the person page's Signed by list: on XN-1000 the delegated GS is greyed with the reason, the LD signs; on the all-high bench the GS signs",
      jxn?.eligible === false && /also runs moderate complexity tests/.test(jxn?.reason || "") && mxn?.eligible === true && jbench?.eligible === true && jbench?.role === "GS",
      JSON.stringify([jxn, mxn, jbench]));
    const signoffsBefore = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM competency_method_signoffs WHERE instrument_id = ?").get(XN) as any).n);
    const r7d = await call("POST", `${L}/competency/employee/${tech}/test-system/${XN}/sign`, { typedName: "Jordan Ellis", password: ["Zq", "obs", "7x!"].join("-"), determination: "pass" }, tk, labId);
    const r7e = await call("POST", `${L}/competency/employee/${tech}/test-system/${XN}/sign`, { fromPaper: true, paperLocation: "Made-up binder", signerStaffEmployeeId: gs, milestone: "initial", signedDate: today, documentation: "Paper record" }, tk, labId);
    const signoffsAfter = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM competency_method_signoffs WHERE instrument_id = ?").get(XN) as any).n);
    check("7d. signing XN-1000 as the delegated GS is refused, electronically and from paper, nothing written",
      r7d.s === 403 && r7d.j.code === "NOT_ELIGIBLE" && /also runs moderate complexity tests/.test(r7d.j.error || "")
      && r7e.s === 403 && r7e.j.code === "NOT_ELIGIBLE" && signoffsAfter === signoffsBefore,
      `${r7d.s} ${r7d.j.code} ${r7d.j.error} | ${r7e.s} ${r7e.j.code} | ${signoffsBefore}->${signoffsAfter}`);
    const assign = (methods: any) => call("PUT", `${L}/competency/employee/${tech}/assessors`, { assessors: [{ staffEmployeeId: gs, methods }] }, tk, labId);
    const r7f = await assign([XN]);
    const r7g = await assign([BENCH]);
    await call("PUT", `${L}/competency/employee/${tech}/assessors`, { assessors: [] }, tk, labId);
    check("7e. as an assessor the delegated GS can't be assigned to XN-1000, and can be to the all-high bench",
      r7f.s >= 400 && r7f.j.code === "NOT_QUALIFIED" && r7g.s === 200, `${r7f.s} ${r7f.j.code} ${r7f.j.error} | ${r7g.s} ${r7g.j.error || ""}`);
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
