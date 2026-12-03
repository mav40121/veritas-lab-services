// tests/integration/competency-assessors.test.ts
//
// B20 (owner decision 2026-12-02, option 1; shared/competencyAssessors.ts, server/competencyAssessors.ts): competency assessors
// assigned to an employee. Boots the REAL routes on a scratch DB with made-up people and proves:
//   1. the picker offers only people who qualify today for the person's methods, never the person; an assignment refuses the person,
//      someone unqualified for a method in scope, a method that isn't theirs and someone from another lab; each change writes one
//      audit row with the set before and after, and saving the same set again writes nothing
//   2. the old gap (with no assignment any qualified person signs) and the new rule: once assigned, a qualified person who isn't
//      assigned is refused with the names of who is, only on the methods that have an assignment; the assigned assessor, the
//      laboratory director and a designee sign; a sign-off entered from paper follows the assignment too
//   3. direct observations (Elements 1 and 4): an observer who isn't assigned is refused, isn't on their list, and the record says so
//   4. "Assigned to me" on the list a signer uses
//   5. an assigned assessor whose delegation ended, or who left the laboratory, reads inactive and can't sign
//   6. who may assign: the owner, an admin, the director, a designee; an editor, a view-only seat, a Staff login and Veritas support
//      are refused; another lab's employee is 404 and another lab's URL refuses
//   7. a change of assessors never touches a signature on file, and a Staff login's own record names nobody new
// Run (Git Bash): env DB_PATH=.tmp-compassessors.db JWT_SECRET=test-jwt-secret ADMIN_SECRET=test-admin-secret STRIPE_SECRET_KEY=sk_test_dummy
//   STRIPE_WEBHOOK_SECRET=whsec_dummy npx tsx tests/integration/competency-assessors.test.ts
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const stamp = Date.now();
  const now = new Date().toISOString();
  const PW = ["Made", "up", "Pass", "7!"].join("-");
  const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  const day = daysAgo(10), observed = daysAgo(3);
  const call = async (method: string, path: string, body: unknown, token: string) => {
    const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let j: any = {}; try { j = JSON.parse(text); } catch { /* not JSON */ }
    return { s: r.status, j, text };
  };
  const register = async (tag: string) => {
    const email = `b20-${tag.toLowerCase()}-${stamp}@example.com`;
    const reg = await (await fetch(base + "/api/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: PW, name: `B20 ${tag}`, hipaa_acknowledged: true }) })).json();
    return { email, token: reg.token as string, id: Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email) as any)?.id) };
  };
  const provision = async (email: string, labName: string) => Number((await (await fetch(base + "/api/admin/provision-demo-lab", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, ownerEmail: email, labName, plan: "hospital" }) })).json()).labId);

  try {
    const OWNER = await register("Owner"), OWNER2 = await register("Owner2");
    const CASEY = await register("Casey"), MORGAN = await register("Morgan"), DANA = await register("Dana"), PAT = await register("Pat"), RILEY = await register("Riley");
    const JO = await register("Jo"), ADMINU = await register("Admin"), VIEWER = await register("Viewer"), SUPPORT = await register("Support");
    const labId = await provision(OWNER.email, "Example Assessor Lab");
    const lab2 = await provision(OWNER2.email, "Example Other Lab");
    const L = `/api/labs/${labId}`, L2 = `/api/labs/${lab2}`;
    await call("POST", `${L}/staff/lab`, { labName: "Example Assessor Lab", cliaNumber: "11D7654381", accreditationBody: "CLIA_ONLY", complexity: "high" }, OWNER.token);
    await call("POST", `${L2}/staff/lab`, { labName: "Example Other Lab", cliaNumber: "11D7654382", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, OWNER2.token);
    const mapId = (await call("POST", `${L}/veritamap/maps`, { name: "Core" }, OWNER.token)).j.id;
    const map2 = (await call("POST", `${L2}/veritamap/maps`, { name: "Core" }, OWNER2.token)).j.id;
    const t = (analyte: string, specialty = "Chemistry", complexity = "MODERATE") => ({ analyte, specialty, complexity, active: 1 });
    const names = ["CH-600 Made-up", "CH-601 Made-up", "CH-602 Made-up", "CH-603 Made-up", "CH-604 Made-up", "CH-605 Made-up"];
    const seedMap = (id: number, instruments: any[]) => fetch(`${base}/api/admin/veritamap/seed-map?secret=${ADMIN}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mapId: id, defaultActive: 1, instruments }) });
    await seedMap(mapId, [...names.map((name, i) => ({ name, category: "Chemistry", tests: [t(`Made-up A${i}`)] })), { name: "HE-700 Made-up", category: "Hematology", tests: [t("Made-up H", "Hematology", "HIGH")] }]);
    await seedMap(map2, [{ name: "CH-900 Other", category: "Chemistry", tests: [t("Made-up Z")] }]);
    const instOf = (name: string) => Number((sqlite.prepare("SELECT i.id FROM veritamap_instruments i JOIN veritamap_maps m ON m.id = i.map_id WHERE i.instrument_name = ? AND m.lab_id IN (?, ?)").get(name, labId, lab2) as any)?.id);
    const [CHEM, CHEM2, CHEM3, CHEM4, CHEM5, CHEM6] = names.map(instOf);
    const HEMA = instOf("HE-700 Made-up"), OTHER = instOf("CH-900 Other");
    const assignInst = (emp: number, list: number[]) => list.forEach((i) => sqlite.prepare("INSERT INTO staff_employee_instruments (employee_id, instrument_id, created_at) VALUES (?, ?, ?)").run(emp, i, now));
    const person = async (labPath: string, token: string, last: string, first: string, roles: any[] = []) =>
      Number((await call("POST", `${labPath}/staff/employees`, { lastName: last, firstName: first, highestComplexity: "H", performsTesting: true, hireDate: "2019-03-01", roles }, token)).j.id);
    const sam = await person(L, OWNER.token, "Rivera", "Sam");
    const kim = await person(L, OWNER.token, "Lund", "Kim");
    const casey = await person(L, OWNER.token, "Tate", "Casey", [{ role: "TC", specialtyNumber: 7 }]);
    const morgan = await person(L, OWNER.token, "Chen", "Morgan", [{ role: "TS", specialtyNumber: 7 }]);
    const dana = await person(L, OWNER.token, "Lowe", "Dana", [{ role: "LD" }]);
    const pat = await person(L, OWNER.token, "Quinn", "Pat", [{ role: "TC", specialtyNumber: 7 }]);
    const riley = await person(L, OWNER.token, "Park", "Riley", [{ role: "GS" }]);
    const jo = await person(L, OWNER.token, "Fox", "Jo", [{ role: "TS", specialtyNumber: 7 }]);
    const lee = await person(L2, OWNER2.token, "Ward", "Lee", [{ role: "TC", specialtyNumber: 7 }]);
    const zed = await person(L2, OWNER2.token, "Lab", "Zed");
    assignInst(sam, [CHEM, CHEM2, CHEM3, CHEM4, CHEM5, CHEM6, HEMA]);
    assignInst(kim, [CHEM]);
    assignInst(jo, [CHEM]);
    assignInst(zed, [OTHER]);
    const member = (lab: number, userId: number, role = "staff") => sqlite.prepare(
      `INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, '{}', 'active', 0, ?, ?, ?)`
    ).run(lab, userId, role, now, now, now);
    const seat = (u: { id: number; email: string }, type: string, perms: string, rosterId: number | null) => sqlite.prepare(
      `INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`
    ).run(OWNER.id, u.email, u.id, now, now, perms, `b20-${u.id}-${type}-${stamp}`, labId, type, rosterId);
    // Editors linked to their own roster rows; Jo signs in as Staff; an admin; a view-only reviewer; Veritas support.
    for (const [u, r] of [[CASEY, casey], [MORGAN, morgan], [DANA, dana], [PAT, pat], [RILEY, riley]] as const) {
      member(labId, u.id); seat(u, "active", '{"mode":"edit_all"}', null);
      sqlite.prepare("UPDATE staff_employees SET login_user_id = ? WHERE id = ?").run(u.id, r);
    }
    member(labId, JO.id); seat(JO, "staff_portal", '{"mode":"view_all"}', jo);
    member(labId, ADMINU.id, "admin");
    member(labId, VIEWER.id); seat(VIEWER, "view_only", '{"mode":"view_all"}', null);
    await (await fetch(base + "/api/admin/vls-support/user", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, email: SUPPORT.email, enabled: true }) })).json();
    // Letters of Delegation: Pat (a technical consultant) for personnel competency, the director's designee; Riley (a general
    // supervisor) for evaluating competency, which is also what lets a GS sign high complexity (493.1463(b)(4)).
    const letter = (u: { id: number }, staffId: number, name: string, position: string, duties: Record<string, boolean>) => Number(sqlite.prepare(
      `INSERT INTO director_delegations (lab_id, delegate_user_id, delegate_staff_employee_id, delegate_name, position, complexity_scope, responsibilities_json, signed_name, signed_at, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Dana Lowe', ?, 'active', ?, ?)`
    ).run(labId, u.id, staffId, name, position, position === "general_supervisor" ? "high" : "moderate", JSON.stringify(duties), now, now, now).lastInsertRowid);
    letter(PAT, pat, "Pat Quinn", "technical_consultant", { personnel_competency: true });
    const rileyLetter = letter(RILEY, riley, "Riley Park", "general_supervisor", { gs_orientation_training: true });
    check("0. fixture: two labs, seven methods (one high complexity), the people and their logins",
      labId > 0 && lab2 > 0 && [CHEM, CHEM2, CHEM3, CHEM4, CHEM5, CHEM6, HEMA, OTHER].every((x) => x > 0) && [sam, kim, casey, morgan, dana, pat, riley, jo, lee, zed].every((x) => x > 0));

    const entries = (obs: string) => [
      { num: 1, specimenId: "QA-2042", observerInitials: obs, dateObserved: "", passed: true },
      { num: 2, evidence: "Result review", date: day, passed: true },
      { num: 3, qcDate: day, passed: true },
      { num: 4, dateObserved: day, observerInitials: obs, passed: true },
      { num: 5, samples: [{ sampleType: "PT", sampleId: "PT-1", acceptable: true }], passed: true },
      { num: 6, quizId: "Q-1", score: 100, dateTaken: day, passed: true },
    ];
    const put = (emp: number, inst: number, obs: string) => call("PUT", `${L}/competency/employee/${emp}/test-system/${inst}`, { elements: entries(obs) }, OWNER.token);
    const view = async (emp: number, token = OWNER.token) => (await call("GET", `${L}/competency/employee/${emp}`, undefined, token)).j;
    const tsOf = (v: any, id: number) => (v?.testSystems || []).find((x: any) => x.instrumentId === id) || {};
    const opt = (ts: any, id: number) => (ts.signers || []).find((o: any) => o.staffEmployeeId === id);
    const el = (ts: any, n: number) => (ts.elements || []).find((e: any) => e.num === n) || {};
    const toSign = async (token: string) => (await call("GET", `${L}/competency/to-sign`, undefined, token)).j;
    const getAssessors = (emp: number, token = OWNER.token, path = L) => call("GET", `${path}/competency/employee/${emp}/assessors`, undefined, token);
    const setAssessors = (emp: number, assessors: any[], token = OWNER.token, path = L) => call("PUT", `${path}/competency/employee/${emp}/assessors`, { assessors }, token);
    const signMethod = (inst: number, token: string, typedName: string, extra: any = {}) => call("POST", `${L}/competency/employee/${sam}/test-system/${inst}/sign`, { typedName, password: PW, determination: "pass", ...extra }, token);
    const signObs = (token: string, typedName: string, items: any[]) => call("POST", `${L}/competency/observations/sign`, { typedName, password: PW, items }, token);
    const myObs = async (token: string, inst: number) => ((await toSign(token)).observations || []).filter((o: any) => o.employeeId === sam && o.instrumentId === inst);
    const asItems = (rows: any[]) => rows.map((o: any) => ({ itemId: o.itemId, dateObserved: observed, result: "pass" }));
    const rowCount = (emp: number) => Number((sqlite.prepare("SELECT COUNT(*) AS n FROM competency_assessor_assignments WHERE staff_employee_id = ?").get(emp) as any).n);
    const audits = () => sqlite.prepare("SELECT * FROM audit_log WHERE entity_type = 'competency_assessors' ORDER BY id").all() as any[];
    const signoffs = (inst: number) => sqlite.prepare("SELECT * FROM competency_method_signoffs WHERE staff_employee_id = ? AND instrument_id = ? ORDER BY id").all(sam, inst) as any[];
    const obsSigCount = () => Number((sqlite.prepare("SELECT COUNT(*) AS n FROM competency_observation_signatures WHERE staff_employee_id = ?").get(sam) as any).n);
    const failed = (userId: number) => Number((sqlite.prepare("SELECT COALESCE(failed_login_count, 0) AS n FROM users WHERE id = ?").get(userId) as any).n);

    // Sam's entries, each method naming its observer: Casey (CT), Morgan (MC), Dana (DL) or Pat (PQ).
    for (const [inst, obs] of [[CHEM, "CT"], [CHEM2, "MC"], [CHEM3, "DL"], [CHEM4, "PQ"], [CHEM5, "CT"], [CHEM6, "MC"], [HEMA, "DL"]] as const) await put(sam, inst, obs);

    // ── 1. The picker and the assignment ─────────────────────────────────────────
    const first = await getAssessors(sam);
    const candNames = (first.j.candidates || []).map((c: any) => c.name);
    const cand = (id: number) => (first.j.candidates || []).find((c: any) => c.staffEmployeeId === id);
    check("1a. no assessor yet: the record reads Any qualified assessor, and the owner may assign", first.s === 200 && first.j.line === "Assessors: Any qualified assessor" && first.j.canAssign === true && (first.j.assessors || []).length === 0, JSON.stringify(first.j).slice(0, 300));
    check("1b. the picker offers only people who qualify today, never Sam: not Kim (no role), not Lee (another lab)",
      ["Casey Tate", "Dana Lowe", "Jo Fox", "Morgan Chen", "Pat Quinn", "Riley Park"].every((n) => candNames.includes(n)) && !candNames.includes("Sam Rivera") && !candNames.includes("Kim Lund") && !candNames.includes("Lee Ward"), candNames.join(", "));
    check("1c. each for the methods they qualify for: Riley (a delegated GS) high complexity hematology only, Casey (a TC) the chemistry only, Dana (LD) all seven",
      JSON.stringify(cand(riley)?.qualifies) === JSON.stringify([HEMA]) && cand(casey)?.qualifies.length === 6 && !cand(casey)?.qualifies.includes(HEMA) && cand(dana)?.qualifies.length === 7, JSON.stringify([cand(riley), cand(casey)]));
    const own = await setAssessors(sam, [{ staffEmployeeId: sam, methods: "all" }]);
    check("1d. Sam can't be Sam's own assessor", own.s === 400 && own.j.code === "OWN_COMPETENCY", JSON.stringify(own.j));
    const caseyAll = await setAssessors(sam, [{ staffEmployeeId: casey, methods: "all" }]);
    check("1e. Casey for all of Sam's methods is refused: a technical consultant doesn't qualify for the high complexity one, and it says so",
      caseyAll.s === 400 && caseyAll.j.code === "NOT_QUALIFIED" && /Casey Tate can't assess Sam Rivera on HE-700 Made-up \(Technical consultant: high complexity needs a technical supervisor\)/.test(caseyAll.j.error || ""), JSON.stringify(caseyAll.j));
    const rileyChem = await setAssessors(sam, [{ staffEmployeeId: riley, methods: [CHEM] }]);
    check("1f. Riley for a moderate complexity method is refused (a general supervisor doesn't qualify)", rileyChem.s === 400 && rileyChem.j.code === "NOT_QUALIFIED" && /general supervisor/i.test(rileyChem.j.error || ""), JSON.stringify(rileyChem.j));
    const otherMethod = await setAssessors(sam, [{ staffEmployeeId: casey, methods: [OTHER] }]);
    const otherLabPerson = await setAssessors(sam, [{ staffEmployeeId: lee, methods: [CHEM] }]);
    check("1g. a method that isn't Sam's, and a person from another lab, are refused", otherMethod.s === 400 && otherMethod.j.code === "BAD_METHOD" && otherLabPerson.s === 400 && otherLabPerson.j.code === "NOT_ON_ROSTER", `${JSON.stringify(otherMethod.j)} ${JSON.stringify(otherLabPerson.j)}`);
    check("1h. nothing refused was stored or audited", rowCount(sam) === 0 && audits().length === 0);
    // The old gap: with nobody assigned, any qualified person signs. Morgan's list offers Sam's CH-600.
    const morganBefore = await toSign(MORGAN.token);
    check("1i. the old gap: before any assignment Morgan (a qualified TS) is offered Sam's CH-600 to sign",
      (morganBefore.methods || []).some((m: any) => m.employee.id === sam && m.testSystem.instrumentId === CHEM), JSON.stringify((morganBefore.methods || []).map((m: any) => m.testSystem.instrumentName)));
    const chosen = [{ staffEmployeeId: casey, methods: [CHEM, CHEM3, CHEM4, CHEM5, CHEM6] }, { staffEmployeeId: riley, methods: [HEMA] }];
    const saved = await setAssessors(sam, chosen);
    const a1 = audits();
    const after1 = JSON.parse(a1[0]?.after_json || "{}"), before1 = JSON.parse(a1[0]?.before_json || "{}");
    check("1j. the owner assigns Casey for five chemistry methods and Riley for hematology: one row per assessor and method", saved.s === 200 && saved.j.changed === true && rowCount(sam) === 6, JSON.stringify(saved.j));
    check("1k. one audit row: who, when, the set before (none) and after, as the owner",
      a1.length === 1 && a1[0].user_id === OWNER.id && a1[0].module === "veritacomp" && a1[0].entity_id === String(sam) && !!a1[0].created_at
        && Array.isArray(before1.assessors) && before1.assessors.length === 0 && after1.assessors?.length === 2 && after1.assigned_as === "owner"
        && after1.assessors.find((x: any) => x.staff_employee_id === casey)?.methods.length === 5 && /Sam Rivera: assessors .*Casey Tate \(CH-600 Made-up/.test(a1[0].entity_label || ""), JSON.stringify(a1[0]));
    const got = await getAssessors(sam);
    check("1l. the record reads Assessors: Riley Park and Casey Tate, both active, with their methods",
      got.j.line === "Assessors: Riley Park and Casey Tate" && got.j.assessors.every((a: any) => a.active) && got.j.assessors.find((a: any) => a.staffEmployeeId === casey)?.methodNames.length === 5, JSON.stringify(got.j.assessors));
    const again = await setAssessors(sam, chosen);
    check("1m. saving the same set again changes nothing and writes no audit row", again.s === 200 && again.j.changed === false && audits().length === 1);

    // ── 2. Method sign-off ───────────────────────────────────────────────────────
    const morganFails = failed(MORGAN.id);
    const refused = await signMethod(CHEM, MORGAN.token, "Morgan Chen");
    check("2a. Morgan, qualified but not assigned, is refused on CH-600 with who is assigned, before any password is checked",
      refused.s === 403 && refused.j.code === "NOT_ASSIGNED" && refused.j.error === "Morgan Chen isn't assigned to assess Sam Rivera on CH-600 Made-up. The assessor assigned is Casey Tate; the laboratory director or designee can also sign."
        && signoffs(CHEM).length === 0 && failed(MORGAN.id) === morganFails, JSON.stringify(refused.j));
    let v = await view(sam);
    const chemTs = tsOf(v, CHEM), chem2Ts = tsOf(v, CHEM2);
    check("2b. CH-600's Signed by list: Morgan not eligible (not assigned, names Casey), Casey assigned, the director and the designee eligible",
      opt(chemTs, morgan)?.eligible === false && opt(chemTs, morgan)?.notAssigned === true && opt(chemTs, morgan)?.reason === "Not an assigned assessor; assigned: Casey Tate"
        && opt(chemTs, casey)?.eligible === true && opt(chemTs, casey)?.assigned === true && opt(chemTs, dana)?.eligible === true && opt(chemTs, pat)?.eligible === true
        && chemTs.assessors?.length === 1 && chemTs.assessors[0].name === "Casey Tate" && chemTs.assessors[0].active === true, JSON.stringify(chemTs.signers));
    check("2c. CH-601 has no assignment: today's rule, Morgan eligible and nothing assigned", opt(chem2Ts, morgan)?.eligible === true && chem2Ts.assessors === null, JSON.stringify(chem2Ts.signers));
    const morganAfter = await toSign(MORGAN.token);
    check("2d. Morgan's list no longer offers CH-600, and still offers CH-601 (not assigned to anyone)",
      !(morganAfter.methods || []).some((m: any) => m.employee.id === sam && m.testSystem.instrumentId === CHEM) && (morganAfter.observations || []).some((o: any) => o.employeeId === sam && o.instrumentId === CHEM2 && o.assignedToMe === false));
    // Casey, the assigned assessor, signs the observations and the method.
    const caseyObs = await myObs(CASEY.token, CHEM);
    check("4a. Casey's list has CH-600's two observations, marked Assigned to me", caseyObs.length === 2 && caseyObs.every((o: any) => o.assignedToMe === true), JSON.stringify(caseyObs));
    const caseyObsSigned = await signObs(CASEY.token, "Casey Tate", asItems(caseyObs));
    check("3a. Casey, the assigned assessor, signs CH-600's direct observations", caseyObsSigned.s === 200 && caseyObsSigned.j.signed === 2, JSON.stringify(caseyObsSigned.j));
    const caseyList = await toSign(CASEY.token);
    const caseyChem = (caseyList.methods || []).find((m: any) => m.employee.id === sam && m.testSystem.instrumentId === CHEM);
    const caseyChem2 = (caseyList.methods || []).find((m: any) => m.employee.id === sam && m.testSystem.instrumentId === CHEM2);
    check("4b. Casey's methods list: CH-600 Assigned to me; CH-601 (no assignment) listed but not assigned to her; no assessor names are sent",
      caseyChem?.assignedToMe === true && caseyChem2?.assignedToMe === false && caseyChem.testSystem.assessors === null, JSON.stringify((caseyList.methods || []).map((m: any) => [m.testSystem.instrumentName, m.assignedToMe])));
    const caseySigned = await signMethod(CHEM, CASEY.token, "Casey Tate");
    check("2e. the assigned assessor signs CH-600", caseySigned.s === 200 && signoffs(CHEM)[0]?.signer_staff_employee_id === casey, JSON.stringify(caseySigned.j));
    // The laboratory director, not assigned, signs CH-602; the designee, not assigned, signs CH-603.
    const danaObs = await signObs(DANA.token, "Dana Lowe", asItems(await myObs(DANA.token, CHEM3)));
    const danaSigned = await signMethod(CHEM3, DANA.token, "Dana Lowe");
    check("2f. the laboratory director, not assigned, signs CH-602's observations and method", danaObs.j.signed === 2 && danaSigned.s === 200 && signoffs(CHEM3)[0]?.signer_role === "LD", `${JSON.stringify(danaObs.j)} ${JSON.stringify(danaSigned.j)}`);
    const patObs = await signObs(PAT.token, "Pat Quinn", asItems(await myObs(PAT.token, CHEM4)));
    const patSigned = await signMethod(CHEM4, PAT.token, "Pat Quinn");
    check("2g. a designee (Letter of Delegation for personnel competency), not assigned, signs CH-603's observations and method", patObs.j.signed === 2 && patSigned.s === 200 && signoffs(CHEM4)[0]?.signer_staff_employee_id === pat, `${JSON.stringify(patObs.j)} ${JSON.stringify(patSigned.j)}`);
    const morganObs2 = await signObs(MORGAN.token, "Morgan Chen", asItems(await myObs(MORGAN.token, CHEM2)));
    const morganSigned2 = await signMethod(CHEM2, MORGAN.token, "Morgan Chen");
    check("2h. where nothing is assigned (CH-601) today's rule stands: Morgan signs the observations and the method", morganObs2.j.signed === 2 && morganSigned2.s === 200, `${JSON.stringify(morganObs2.j)} ${JSON.stringify(morganSigned2.j)}`);
    // A sign-off entered from paper (coordinator 2026-12-02): dated before the method's assessors were assigned it is history from
    // before them and follows today's qualification rule; dated that day or after, the assignment. Casey's CH-604 row is set to read
    // as made 30 days ago; the date that counts is the lab's own.
    const assignedAt = `${daysAgo(30)}T16:00:00.000Z`;
    sqlite.prepare("UPDATE competency_assessor_assignments SET created_at = ? WHERE staff_employee_id = ? AND assessor_staff_employee_id = ? AND instrument_id = ?").run(assignedAt, sam, casey, CHEM5);
    check("2i. CH-604 reads assigned since that day, in the lab's own time zone", tsOf(await view(sam), CHEM5).assessorsSince === daysAgo(30), JSON.stringify(tsOf(await view(sam), CHEM5).assessorsSince));
    const paperAudits = () => (sqlite.prepare("SELECT * FROM audit_log WHERE entity_type = 'employee_competency' AND entity_id = ? AND entity_label LIKE '%CH-604 Made-up%from paper%' ORDER BY id").all(String(sam)) as any[]);
    const paper = (signedDate: string, signerStaffEmployeeId: number) => call("POST", `${L}/competency/employee/${sam}/test-system/${CHEM5}/sign`,
      { fromPaper: true, paperLocation: "Binder C-4", signedDate, determination: "pass", signerStaffEmployeeId }, OWNER.token);
    const sameDay = await paper(daysAgo(30), morgan);
    const after = await paper(daysAgo(10), morgan);
    check("2j. a paper sign-off by Morgan (qualified, not assigned) dated the day of the assignment or after is refused, naming Casey and the date",
      sameDay.s === 403 && sameDay.j.code === "NOT_ASSIGNED" && after.s === 403 && after.j.code === "NOT_ASSIGNED" && /The assessor assigned is Casey Tate/.test(after.j.error || "")
        && after.j.assessorsSince === daysAgo(30) && after.j.error.includes(`assigned for this method on ${daysAgo(30)}`), JSON.stringify(after.j));
    check("2k. and nothing is recorded for it: no sign-off row and no sign-off audit row, as for any refusal today", signoffs(CHEM5).length === 0 && paperAudits().length === 0);
    const before = await paper(daysAgo(40), morgan);
    const paperRow = signoffs(CHEM5)[0];
    const paperAudit = paperAudits();
    check("2l. the same paper sign-off dated before the assignment is accepted on today's qualification rule: from paper, by Morgan, on its own date",
      before.s === 200 && signoffs(CHEM5).length === 1 && paperRow?.signer_staff_employee_id === morgan && Number(paperRow?.from_paper) === 1 && paperRow?.signed_date === daysAgo(40) && paperRow?.recorded_by_user_id === OWNER.id, JSON.stringify(before.j));
    check("2m. with its audit row, as any sign-off entered from paper: who entered it, the signer, the date and where the paper is",
      paperAudit.length === 1 && paperAudit[0].user_id === OWNER.id && JSON.parse(paperAudit[0].after_json).from_paper === true && JSON.parse(paperAudit[0].after_json).signed_date === daysAgo(40)
        && JSON.parse(paperAudit[0].after_json).signer === "Morgan Chen" && JSON.parse(paperAudit[0].after_json).paper_location === "Binder C-4", JSON.stringify(paperAudit));

    // ── 3. Direct observations naming someone who isn't assigned (CH-605 names Morgan; Casey is assigned) ──
    v = await view(sam);
    const c6 = tsOf(v, CHEM6);
    check("3b. Sam's record says CH-605's observer Morgan isn't assigned (Elements 1 and 4)", el(c6, 1).observer?.notAssigned === true && el(c6, 4).observer?.notAssigned === true && el(c6, 1).observer?.observerName === "Morgan Chen", JSON.stringify(el(c6, 1).observer));
    check("3c. and the entries on methods with an assigned or director observer carry no such note", !el(tsOf(v, CHEM2), 1).observer?.notAssigned && !el(tsOf(v, HEMA), 1).observer?.notAssigned);
    check("3d. CH-605's observations aren't on Morgan's list", (await myObs(MORGAN.token, CHEM6)).length === 0);
    const c6Items = (sqlite.prepare(
      `SELECT i.id FROM competency_assessment_items i JOIN competency_assessments a ON a.id = i.assessment_id JOIN competency_employees ce ON ce.id = a.employee_id
        WHERE ce.staff_employee_id = ? AND i.instrument_id = ? AND i.element_number IN (1, 4) AND i.signoff_id IS NULL ORDER BY i.id`).all(sam, CHEM6) as any[]).map((r) => ({ itemId: r.id, dateObserved: observed, result: "pass" }));
    const sigsBefore = obsSigCount();
    const obsRefused = await signObs(MORGAN.token, "Morgan Chen", c6Items);
    check("3e. Morgan signing them anyway is refused on each, naming Casey, and nothing is recorded",
      obsRefused.s === 200 && obsRefused.j.refused === 2 && obsRefused.j.results.every((r: any) => r.code === "NOT_ASSIGNED" && /The assessor assigned is Casey Tate/.test(r.message)) && obsSigCount() === sigsBefore, JSON.stringify(obsRefused.j));
    // A later change keeps the rows it doesn't touch, so their dates (and the paper rule above) stand.
    const added = await setAssessors(sam, [...chosen, { staffEmployeeId: dana, methods: [CHEM2] }]);
    const caseyC5 = sqlite.prepare("SELECT created_at FROM competency_assessor_assignments WHERE staff_employee_id = ? AND assessor_staff_employee_id = ? AND instrument_id = ?").get(sam, casey, CHEM5) as any;
    check("2n. adding Dana for CH-601 leaves Casey's CH-604 row as it was made (same date), adds one row and one audit row",
      added.s === 200 && added.j.changed === true && caseyC5?.created_at === assignedAt && rowCount(sam) === 7 && audits().length === 2 && tsOf(await view(sam), CHEM5).assessorsSince === daysAgo(30), JSON.stringify(caseyC5));

    // ── 6. Who may assign ────────────────────────────────────────────────────────
    const editor = await setAssessors(kim, [{ staffEmployeeId: casey, methods: "all" }], MORGAN.token);
    check("6a. an editor who isn't the owner, an admin, or the director or designee is refused", editor.s === 403 && editor.j.code === "ASSIGN_NOT_ALLOWED", JSON.stringify(editor.j));
    const viewer = await setAssessors(kim, [{ staffEmployeeId: casey, methods: "all" }], VIEWER.token);
    const viewerRead = await getAssessors(sam, VIEWER.token);
    check("6b. a view-only seat is refused, and reads the record without the picker", viewer.s === 403 && viewer.j.error === "view_only_seat" && viewerRead.s === 200 && viewerRead.j.canAssign === false && viewerRead.j.candidates.length === 0, `${JSON.stringify(viewer.j)} ${viewerRead.s}`);
    const staffPut = await setAssessors(kim, [{ staffEmployeeId: casey, methods: "all" }], JO.token);
    const staffGet = await getAssessors(sam, JO.token);
    check("6c. a Staff login can't assign, and can't read who assesses a coworker", staffPut.s === 403 && staffPut.j.code === "STAFF_LOGIN_CANNOT_ASSIGN" && staffGet.s === 403 && staffGet.j.code === "STAFF_OWN_ONLY", `${JSON.stringify(staffPut.j)} ${JSON.stringify(staffGet.j)}`);
    const support = await setAssessors(kim, [{ staffEmployeeId: casey, methods: "all" }], SUPPORT.token);
    check("6d. Veritas support can't assign", support.s === 403 && support.j.code === "VLS_SUPPORT_CANNOT_SIGN", JSON.stringify(support.j));
    const wrongEmp = await setAssessors(zed, [{ staffEmployeeId: casey, methods: "all" }]);
    const wrongEmpGet = await getAssessors(zed);
    const wrongLab = await setAssessors(sam, [], OWNER2.token);
    const wrongLab2 = await setAssessors(zed, [], OWNER.token, L2);
    check("6e. another lab's employee is 404; another lab's URL refuses (membership); nothing changed",
      wrongEmp.s === 404 && wrongEmpGet.s === 404 && wrongLab.s === 403 && wrongLab2.s === 403 && rowCount(zed) === 0 && rowCount(sam) === 7 && rowCount(kim) === 0, `${wrongEmp.s} ${wrongEmpGet.s} ${wrongLab.s} ${wrongLab2.s}`);
    check("6f. none of the refusals wrote an audit row", audits().length === 2);
    const byDirector = await setAssessors(kim, [{ staffEmployeeId: casey, methods: "all" }], DANA.token);
    const byDesignee = await setAssessors(kim, [{ staffEmployeeId: casey, methods: "all" }, { staffEmployeeId: morgan, methods: [CHEM] }], PAT.token);
    const byAdmin = await setAssessors(kim, [], ADMINU.token);
    const a6 = audits();
    check("6g. the laboratory director, a designee and an admin each assign; each change is its own audit row with who and before and after",
      byDirector.s === 200 && byDesignee.s === 200 && byAdmin.s === 200 && a6.length === 5
        && a6[2].user_id === DANA.id && JSON.parse(a6[2].after_json).assigned_as === "director_or_designee"
        && a6[3].user_id === PAT.id && JSON.parse(a6[3].before_json).assessors.length === 1 && JSON.parse(a6[3].after_json).assessors.length === 2
        && a6[4].user_id === ADMINU.id && JSON.parse(a6[4].after_json).assessors.length === 0 && JSON.parse(a6[4].after_json).assigned_as === "admin", JSON.stringify(a6.map((a) => [a.user_id, a.after_json])));
    check("6h. an empty set goes back to any qualified assessor", rowCount(kim) === 0 && (await getAssessors(kim)).j.line === "Assessors: Any qualified assessor");

    // ── 5. An assessor whose delegation ended, or who left the laboratory ────────────
    let hema = tsOf(await view(sam), HEMA);
    check("5a. Riley, a general supervisor with a signed delegation, is assigned and may sign the high complexity method", opt(hema, riley)?.eligible === true && opt(hema, riley)?.assigned === true && hema.assessors?.[0]?.active === true, JSON.stringify(hema.signers));
    sqlite.prepare("UPDATE director_delegations SET status = 'revoked', revoked_at = ? WHERE id = ?").run(now, rileyLetter);
    const afterRevoke = await getAssessors(sam);
    const rileyRow = afterRevoke.j.assessors.find((a: any) => a.staffEmployeeId === riley);
    hema = tsOf(await view(sam), HEMA);
    check("5b. once the delegation ends Riley reads inactive on Sam's record, with the reason",
      rileyRow?.active === false && /without a signed delegation for competency/.test(rileyRow?.inactive?.[0]?.reason || "") && hema.assessors?.[0]?.active === false, JSON.stringify(rileyRow));
    const rileySign = await signMethod(HEMA, RILEY.token, "Riley Park");
    check("5c. and can't sign", rileySign.s === 403 && rileySign.j.code === "NOT_ELIGIBLE" && signoffs(HEMA).length === 0, JSON.stringify(rileySign.j));

    // ── 7. A change of assessors never touches a signature on file ──────────────
    const signedBefore = JSON.stringify(sqlite.prepare("SELECT * FROM competency_method_signoffs WHERE staff_employee_id = ? ORDER BY id").all(sam));
    const obsBefore = JSON.stringify(sqlite.prepare("SELECT * FROM competency_observation_signatures WHERE staff_employee_id = ? ORDER BY id").all(sam));
    const swapped = await setAssessors(sam, [{ staffEmployeeId: morgan, methods: [CHEM, CHEM6] }, { staffEmployeeId: dana, methods: [HEMA] }]);
    v = await view(sam);
    check("7a. the owner swaps Casey out: every sign-off and observer signature on file is exactly as it was, and CH-600 still reads signed by Casey",
      swapped.s === 200 && signedBefore === JSON.stringify(sqlite.prepare("SELECT * FROM competency_method_signoffs WHERE staff_employee_id = ? ORDER BY id").all(sam))
        && obsBefore === JSON.stringify(sqlite.prepare("SELECT * FROM competency_observation_signatures WHERE staff_employee_id = ? ORDER BY id").all(sam))
        && tsOf(v, CHEM).lastSignoff?.signerName === "Casey Tate" && tsOf(v, CHEM).lastSignoff?.fingerprintHolds === true, JSON.stringify(tsOf(v, CHEM).lastSignoff));
    check("7b. and now Morgan is the one CH-605's observations wait for: the note is gone and they are on Morgan's list",
      !el(tsOf(v, CHEM6), 1).observer?.notAssigned && (await myObs(MORGAN.token, CHEM6)).every((o: any) => o.assignedToMe === true) && (await myObs(MORGAN.token, CHEM6)).length === 2);
    // Jo (a Staff login) has an assessor; Jo's own record names nobody new.
    const joSet = await setAssessors(jo, [{ staffEmployeeId: morgan, methods: "all" }]);
    const joView = await call("GET", `${L}/competency/employee/${jo}`, undefined, JO.token);
    check("7c. a Staff login's own record leaves out who is assigned to assess them (and the signer list, as before)",
      joSet.s === 200 && joView.s === 200 && (joView.j.testSystems || []).length === 1 && joView.j.testSystems.every((t: any) => t.assessors === null && t.signers.length === 0) && !/Morgan|Chen/.test(joView.text), joView.text.slice(0, 200));

    // ── 5d. An assessor who left the laboratory ──────────────────────────────────
    sqlite.prepare("UPDATE staff_employees SET status = 'terminated', terminated_at = ? WHERE id = ?").run(now, morgan);
    const left = await getAssessors(sam);
    const morganRow = left.j.assessors.find((a: any) => a.staffEmployeeId === morgan);
    check("5d. Morgan leaves the laboratory: inactive on Sam's record", morganRow?.active === false && /No longer active/.test(morganRow?.inactive?.[0]?.reason || ""), JSON.stringify(morganRow));
    const leftSign = await signMethod(CHEM6, MORGAN.token, "Morgan Chen");
    check("5e. and can't sign (no active roster row in this lab)", leftSign.s === 403 && leftSign.j.code === "NOT_ON_ROSTER", JSON.stringify(leftSign.j));
    const caseyNow = await signMethod(CHEM6, CASEY.token, "Casey Tate", { determination: "fail", remediationPlan: "Observe again" });
    check("5f. Casey, qualified but no longer assigned, is told no assigned assessor can sign now", caseyNow.s === 403 && caseyNow.j.code === "NOT_ASSIGNED" && /No assigned assessor can sign it now/.test(caseyNow.j.error || ""), JSON.stringify(caseyNow.j));
    const directorNow = await signMethod(CHEM6, DANA.token, "Dana Lowe", { determination: "fail", remediationPlan: "Observe again" });
    check("5g. the laboratory director still signs it", directorNow.s === 200 && signoffs(CHEM6)[0]?.signer_role === "LD", JSON.stringify(directorNow.j));

    const total = audits();
    check("8. every change wrote exactly one audit row (seven changes), each with before and after", total.length === 7 && total.every((a) => a.before_json && a.after_json && a.module === "veritacomp"), `${total.length}`);
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
