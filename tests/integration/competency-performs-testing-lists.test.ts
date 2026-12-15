// tests/integration/competency-performs-testing-lists.test.ts
//
// Redington 2026-12-14 (Lindsay Webber): respiratory therapists and CT staff go on the VeritaStaff roster so they appear on the
// CMS 209 as testing personnel, but their competency is kept outside VeritaComp. With "Performs patient testing" unchecked and the
// TP role kept, they must be out of every VeritaComp list. Boots the REAL routes on a scratch DB with made-up people and proves:
//   1. GET .../competency/owed (the Employees list) leaves out someone with performs_testing = 0, assigned instruments or not
//   2. GET .../competency/by-instrument does too: their analyzer shows no people (it counted them before this change)
//   3. GET .../competency/instrument/:id (one analyzer's people) leaves them out
//   4. someone who performs testing on the same analyzer is still listed in all three
//   5. the person keeps their TP role on the roster (what the 209 reads)
// Run: npm run test:competency-performs-testing-lists
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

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
  const call = async (method: string, path: string, body: unknown, token: string, lab?: number) => {
    const headers: Record<string, string> = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
    if (lab) headers["X-Active-Lab-Id"] = String(lab);
    const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let j: any = {}; try { j = await r.json(); } catch { /* not JSON */ }
    return { s: r.status, j };
  };

  try {
    const email = `cptl-owner-${stamp}@example.test`;
    const reg = await (await fetch(base + "/api/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "Testpass123", name: "CPTL Owner", hipaa_acknowledged: true }) })).json();
    const token = reg.token as string;
    const lab = Number((await (await fetch(base + "/api/admin/provision-demo-lab", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, ownerEmail: email, labName: "Made-up Blood Gas Lab", plan: "hospital" }) })).json()).labId);
    sqlite.prepare("UPDATE labs SET plan = 'hospital', subscription_status = 'active' WHERE id = ?").run(lab);
    const L = `/api/labs/${lab}`;
    await call("POST", `${L}/staff/lab`, { labName: "Made-up Blood Gas Lab", cliaNumber: "11D7654395", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, token);
    const mapId = (await call("POST", `${L}/veritamap/maps`, { name: "Core" }, token)).j.id;
    await call("POST", `/api/admin/veritamap/seed-map?secret=${ADMIN}`, { mapId, defaultActive: 1, instruments: [
      { name: "Made-up Blood Gas Analyzer", category: "Blood Gas", tests: [{ analyte: "Made-up pH", specialty: "Chemistry", complexity: "MODERATE", active: 1 }] },
    ] }, token);
    const BG = Number((sqlite.prepare("SELECT id FROM veritamap_instruments WHERE instrument_name = ? AND map_id = ?").get("Made-up Blood Gas Analyzer", mapId) as any)?.id);
    const person = async (last: string, first: string, performsTesting: boolean) =>
      Number((await call("POST", `${L}/staff/employees`, { lastName: last, firstName: first, highestComplexity: "M", performsTesting, hireDate: "2019-03-01", roles: [{ role: "TP" }] }, token)).j.id);
    const labTech = await person("Benchwork", "Lee", true);
    const resp = await person("Breather", "Rae", false);
    for (const id of [labTech, resp]) sqlite.prepare("INSERT INTO staff_employee_instruments (employee_id, instrument_id, created_at) VALUES (?, ?, ?)").run(id, BG, now);
    const respRow = sqlite.prepare("SELECT performs_testing FROM staff_employees WHERE id = ?").get(resp) as any;
    const respRoles = (sqlite.prepare("SELECT role FROM staff_roles WHERE employee_id = ?").all(resp) as any[]).map((r) => r.role);
    check("0. fixture: a lab tech and a respiratory therapist, both TP, both on the blood gas analyzer; the therapist doesn't perform testing here",
      lab > 0 && BG > 0 && labTech > 0 && resp > 0 && Number(respRow?.performs_testing) === 0, JSON.stringify(respRow));

    const owed = await call("GET", `${L}/competency/owed`, undefined, token, lab);
    const owedIds = (owed.j.employees || []).map((e: any) => e.employeeId);
    check("1. the Employees list holds the lab tech and not the therapist", owed.s === 200 && owedIds.includes(labTech) && !owedIds.includes(resp), JSON.stringify(owedIds));

    const byInst = await call("GET", `${L}/competency/by-instrument`, undefined, token, lab);
    const row = (byInst.j.instruments || []).find((i: any) => i.instrumentId === BG);
    check("2. By instrument counts one person on the blood gas analyzer, not two", byInst.s === 200 && row?.people === 1, JSON.stringify(row));

    const one = await call("GET", `${L}/competency/instrument/${BG}`, undefined, token, lab);
    const names = JSON.stringify(one.j);
    check("3. the analyzer's own page lists the lab tech and not the therapist", one.s === 200 && names.includes("Benchwork") && !names.includes("Breather"), `${one.s} ${names.slice(0, 200)}`);

    check("4. the therapist keeps the TP role on the roster, which the CMS 209 reads", respRoles.includes("TP"), JSON.stringify(respRoles));
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
