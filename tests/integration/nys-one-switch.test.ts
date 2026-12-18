// tests/integration/nys-one-switch.test.ts
//
// NYS build PR 0 (Michael Q53 = 1, 2026-12-17): VeritaStaff and the competency schedule follow the lab's Laboratory
// Jurisdiction (labs.primary_regime = 'NYS-CLEP'), the setting VeritaComp already follows, as well as VeritaStaff's own
// "Also operates under New York State requirements" box (staff_labs.includes_nys). Boots the REAL routes on a scratch DB
// with made-up labs and people (no real lab, no real data) and proves:
//   1. staffLabIsNys / nysFromJurisdiction: box only, jurisdiction only, neither, and a row with no lab link
//   2. the VeritaStaff lab record carries nys_from_jurisdiction (true only for the NYS-CLEP lab)
//   3. a new person who performs testing gets the NYS hire-anchored seed in the jurisdiction-NYS lab and in the box lab,
//      and the CLIA lab's seed is exactly the engine's national-only answer (the CLIA regression check)
//   4. recording an initial competency: the NYS labs get nys_six_month_due_at; the CLIA lab's stored dates equal
//      competencyDueColumns with nys false (unchanged behavior)
//   5. saving Lab Setup with the box unticked never writes the box on: the jurisdiction lab keeps includes_nys 0, and
//      once its jurisdiction goes back to CLIA it reads CLIA again
// Run: npm run test:nys-one-switch
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { staffLabIsNys, nysFromJurisdiction } = await import("../../server/nysRegime");
  const { competencySeedAtCreate, competencyDueColumns } = await import("../../server/competencySchedule");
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
  const call = async (method: string, path: string, body: unknown, token?: string, headers: Record<string, string> = {}) => {
    const h: Record<string, string> = { "Content-Type": "application/json", ...headers };
    if (token) h.Authorization = `Bearer ${token}`;
    const r = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let j: any = {}; try { j = JSON.parse(text); } catch { /* not JSON */ }
    return { s: r.status, j, text };
  };
  const mail = `nys1-owner-${stamp}@example.test`;

  try {
    const reg = await call("POST", "/api/auth/register", { email: mail, password: "Testpass123", name: "Made Owner", hipaa_acknowledged: true });
    const token = reg.j.token as string;
    const provision = async (labName: string) =>
      Number((await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: mail, labName, plan: "hospital" })).j.labId);
    const NYSJ = await provision("Made-up NYS Jurisdiction Lab");
    const BOX = await provision("Made-up NYS Box Lab");
    const CLIA = await provision("Made-up CLIA Lab");
    check("setup: three labs", [NYSJ, BOX, CLIA].every((n) => Number.isInteger(n) && n > 0), JSON.stringify({ NYSJ, BOX, CLIA }));
    const as = (lab: number) => ({ "X-Active-Lab-Id": String(lab) });

    // The jurisdiction route takes NYS-CLEP only for a lab that claims a national accreditor (a NY lab is dual).
    sqlite.prepare("UPDATE labs SET accreditation_tjc = 1 WHERE id = ?").run(NYSJ);
    const j1 = await call("POST", `/api/labs/${NYSJ}/jurisdiction`, { regime: "NYS-CLEP" }, token, as(NYSJ));
    check("setup: jurisdiction set to NYS-CLEP through the real route", j1.s === 200, `${j1.s} ${j1.text.slice(0, 160)}`);

    // VeritaStaff lab records (the GET seeds one from the account when none exists).
    const getLab = async (lab: number) => (await call("GET", `/api/labs/${lab}/staff/lab`, undefined, token, as(lab))).j;
    const nysjLab = await getLab(NYSJ);
    const boxLab0 = await getLab(BOX);
    const cliaLab = await getLab(CLIA);
    const setupBody = (row: any, includesNys: boolean) => ({
      labName: row.lab_name, cliaNumber: row.clia_number, street: row.lab_address_street, city: row.lab_address_city,
      state: row.lab_address_state, zip: row.lab_address_zip, phone: row.lab_phone, certificateType: row.certificate_type,
      accreditationBody: row.accreditation_body, accreditationBodyOther: row.accreditation_body_other, includesNys, complexity: row.complexity,
    });
    const boxSave = await call("POST", `/api/labs/${BOX}/staff/lab`, setupBody(boxLab0, true), token, as(BOX));
    check("setup: the box lab ticks its own NYS box", boxSave.s === 200 && Number(boxSave.j.includes_nys) === 1, `${boxSave.s} ${boxSave.text.slice(0, 160)}`);
    const boxLab = await getLab(BOX);

    // 1. the helper
    check("1a. box ticked, jurisdiction CLIA: NYS", staffLabIsNys(sqlite, boxLab) === true && nysFromJurisdiction(sqlite, BOX) === false);
    check("1b. jurisdiction NYS-CLEP, box unticked: NYS", Number(nysjLab.includes_nys) === 0 && staffLabIsNys(sqlite, nysjLab) === true);
    check("1c. neither: not NYS", staffLabIsNys(sqlite, cliaLab) === false);
    check("1d. a row with no lab link reads only its box", staffLabIsNys(sqlite, { includes_nys: 0, tier2_lab_id: null }) === false
      && staffLabIsNys(sqlite, { includes_nys: 1, tier2_lab_id: null }) === true && staffLabIsNys(sqlite, null) === false);

    // 2. the record the page reads
    check("2a. NYS-CLEP lab: nys_from_jurisdiction true", nysjLab.nys_from_jurisdiction === true, JSON.stringify({ n: nysjLab.nys_from_jurisdiction }));
    check("2b. box lab and CLIA lab: nys_from_jurisdiction false", boxLab.nys_from_jurisdiction === false && cliaLab.nys_from_jurisdiction === false);
    check("2c. the save response carries it too", boxSave.j.nys_from_jurisdiction === false);

    // 3. the seed at create
    const HIRE = "2026-01-15";
    const addPerson = async (lab: number, last: string) => {
      const r = await call("POST", `/api/labs/${lab}/staff/employees`, { lastName: last, firstName: "Made", hireDate: HIRE, performsTesting: true, highestComplexity: "H", roles: [] }, token, as(lab));
      const id = Number(r.j?.id ?? r.j?.employee?.id);
      const sched = sqlite.prepare("SELECT * FROM staff_competency_schedules WHERE employee_id = ?").get(id) as any;
      return { r, id, sched };
    };
    const pN = await addPerson(NYSJ, "Jurisdiction");
    const pB = await addPerson(BOX, "Box");
    const pC = await addPerson(CLIA, "Clia");
    check("3. setup: three people created", [pN, pB, pC].every((p) => p.r.s === 200 && p.id > 0 && p.sched), [pN, pB, pC].map((p) => `${p.r.s}:${p.id}`).join(","));
    const nysSeed = competencySeedAtCreate({ accreditor: "TJC", nys: true, highestComplexity: "H", hireDate: HIRE, annualMonth: null });
    check("3a. jurisdiction lab: NYS hire-anchored seed (hire + 6)", pN.sched?.nys_six_month_due_at === nysSeed.nys_six_month_due_at && pN.sched?.six_month_due_at === nysSeed.six_month_due_at,
      JSON.stringify({ got: pN.sched?.nys_six_month_due_at, want: nysSeed.nys_six_month_due_at }));
    check("3b. box lab: the same NYS seed, as before", pB.sched?.nys_six_month_due_at === nysSeed.nys_six_month_due_at);
    const cliaSeed = competencySeedAtCreate({ accreditor: cliaLab.accreditation_body, nys: false, highestComplexity: "H", hireDate: HIRE, annualMonth: cliaLab.competency_annual_month ?? null });
    const cols = ["six_month_due_at", "first_annual_due_at", "annual_due_at", "nys_six_month_due_at"] as const;
    check("3c. CLIA lab: seed equals the engine's national-only answer (unchanged)", cols.every((c) => (pC.sched?.[c] ?? null) === ((cliaSeed as any)[c] ?? null)),
      JSON.stringify(cols.map((c) => [c, pC.sched?.[c] ?? null])));

    // 4. recording an initial competency
    const INITIAL = "2026-02-02";
    const record = async (lab: number, id: number) => {
      const r = await call("PUT", `/api/labs/${lab}/staff/competency/${id}`, { recordedAs: "new_hire", trainingCompletedAt: "2026-01-20", initialCompletedAt: INITIAL }, token, as(lab));
      return { r, row: sqlite.prepare("SELECT * FROM staff_competency_schedules WHERE employee_id = ?").get(id) as any };
    };
    const rN = await record(NYSJ, pN.id);
    const rC = await record(CLIA, pC.id);
    check("4. setup: both saves answered 200", rN.r.s === 200 && rC.r.s === 200, `${rN.r.s} ${rN.r.text.slice(0, 120)} | ${rC.r.s} ${rC.r.text.slice(0, 120)}`);
    const nysCols = competencyDueColumns({ accreditor: nysjLab.accreditation_body, nys: true, highestComplexity: "H", hireDate: HIRE, annualMonth: null }, { initialCompletedAt: INITIAL });
    check("4a. jurisdiction lab: NYS due columns (nys_six_month_due_at set)", !!rN.row?.nys_six_month_due_at && rN.row.nys_six_month_due_at === nysCols.nys_six_month_due_at,
      JSON.stringify({ got: rN.row?.nys_six_month_due_at, want: nysCols.nys_six_month_due_at }));
    const cliaCols = competencyDueColumns({ accreditor: cliaLab.accreditation_body, nys: false, highestComplexity: "H", hireDate: HIRE, annualMonth: cliaLab.competency_annual_month ?? null }, { initialCompletedAt: INITIAL });
    check("4b. CLIA lab: stored due dates equal the national-only answer (unchanged)", cols.every((c) => (rC.row?.[c] ?? null) === ((cliaCols as any)[c] ?? null)),
      JSON.stringify(cols.map((c) => [c, rC.row?.[c] ?? null, (cliaCols as any)[c] ?? null])));

    // 5. the box is never written on, and switching back to CLIA reads CLIA
    const save5 = await call("POST", `/api/labs/${NYSJ}/staff/lab`, setupBody(nysjLab, false), token, as(NYSJ));
    const stored5 = sqlite.prepare("SELECT includes_nys FROM staff_labs WHERE tier2_lab_id = ?").get(NYSJ) as any;
    check("5a. Lab Setup save on the jurisdiction lab leaves the box at 0", save5.s === 200 && Number(stored5?.includes_nys) === 0, `${save5.s} ${JSON.stringify(stored5)}`);
    check("5b. and it still reads NYS through its jurisdiction", save5.j.nys_from_jurisdiction === true && staffLabIsNys(sqlite, save5.j) === true);
    const j2 = await call("POST", `/api/labs/${NYSJ}/jurisdiction`, { regime: "CLIA" }, token, as(NYSJ));
    const after = await getLab(NYSJ);
    check("5c. jurisdiction back to CLIA: not NYS any more", j2.s === 200 && after.nys_from_jurisdiction === false && staffLabIsNys(sqlite, after) === false, `${j2.s}`);
    const pN2 = await addPerson(NYSJ, "AfterRevert");
    check("5d. a new person there gets the national-only seed", pN2.sched && pN2.sched.nys_six_month_due_at === null, JSON.stringify(pN2.sched?.nys_six_month_due_at));
  } finally {
    server.close();
  }
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAIL`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
