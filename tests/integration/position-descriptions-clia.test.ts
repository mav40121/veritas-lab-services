// tests/integration/position-descriptions-clia.test.ts
//
// VeritaStaff position descriptions start from the CLIA text (Michael 2026-12-23: "prepopulate these with the clia definitions,
// but give the labs the ability to edit"; shared/cliaPositionDescriptions.ts). GET /api/labs/:labId/staff/position-descriptions
// carries, for each of the six roles, the CLIA starting text at the lab's level. Scratch DB, made-up people. This pins:
//   1. a lab with no VeritaMap tests gets every role's CLIA text at the high complexity level ("no_map"), and the read stores none of it
//   2. moderate tests only: the laboratory director, clinical consultant and testing personnel take the moderate sections;
//      the technical consultant stays moderate and the two supervisors stay high
//   3. one active HIGH test makes it high; an inactive one doesn't count
//   4. Save stores what was sent as the lab's own; the read returns the saved text, never the CLIA text in its place, and a later
//      read changes nothing; the compliance score counts only saved descriptions
// Run: npx tsx tests/integration/position-descriptions-clia.test.ts (scratch DB_PATH)
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
import { registerRoutes } from "../../server/routes";
import { db } from "../../server/db";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}

async function main() {
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";
  const app = express(); app.use(express.json());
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
    const PW = ["Zq", "pdc", "7x!"].join("-");
    const email = `it-pd-clia-${Date.now()}@example.com`;
    const tk = (await call("POST", "/api/auth/register", { email, password: PW, name: "Made Up Director", hipaa_acknowledged: true })).j.token;
    const labId = Number((await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Position Text Lab", plan: "hospital" })).j.labId);
    const ownerId = Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email) as any).id);
    const L = `/api/labs/${labId}/staff/position-descriptions`;
    const read = async () => { const r = await call("GET", L, undefined, tk, labId); return { s: r.s, by: new Map<string, any>((Array.isArray(r.j) ? r.j : []).map((x: any) => [x.role, x])) }; };
    const rows = () => Number((sqlite.prepare("SELECT COUNT(*) AS n FROM staff_position_descriptions WHERE lab_id = ?").get(labId) as any).n);
    check("0. fixture: a lab with no position descriptions", labId > 0 && rows() === 0);

    // 1
    const r1 = await read();
    const roles = ["LD", "CC", "TC", "TS", "GS", "TP"];
    check("1a. all six roles come back, none saved, each with CLIA text", r1.s === 200 && roles.every((x) => r1.by.get(x)?.description === null && typeof r1.by.get(x)?.clia?.description === "string" && r1.by.get(x).clia.description.length > 200), String(r1.s));
    check("1b. no VeritaMap tests: high complexity text, basis no_map, and the note says so",
      r1.by.get("LD").clia.sections.responsibilities === "493.1445" && r1.by.get("LD").clia.basis === "no_map" && /no VeritaMap® tests yet/.test(r1.by.get("LD").clia.note));
    // A lab-scoped GET also logs its record view and session (server/recordViews.ts); the CLIA text itself is never stored.
    check("1c. the read stores no position description", rows() === 0);
    check("1d. each role names its own sections", r1.by.get("TC").clia.sections.responsibilities === "493.1413" && r1.by.get("TS").clia.sections.qualifications === "493.1449"
      && r1.by.get("GS").clia.sections.responsibilities === "493.1463" && r1.by.get("TP").clia.sections.responsibilities === "493.1495" && r1.by.get("CC").clia.sections.responsibilities === "493.1457");

    // 2
    const now = new Date().toISOString();
    const mapId = Number(sqlite.prepare("INSERT INTO veritamap_maps (user_id, name, instruments, created_at, updated_at, lab_id) VALUES (?, 'Made-up map', '[]', ?, ?, ?)").run(ownerId, now, now, labId).lastInsertRowid);
    const addTest = sqlite.prepare("INSERT INTO veritamap_tests (map_id, analyte, specialty, complexity, active, updated_at) VALUES (?, ?, ?, ?, ?, ?)");
    addTest.run(mapId, "Made-up glucose", "Chemistry", "MODERATE", 1, now);
    addTest.run(mapId, "Made-up strep A", "Microbiology", "WAIVED", 1, now);
    addTest.run(mapId, "Made-up crossmatch", "Blood Bank", "HIGH", 0, now);
    const r2 = await read();
    check("2a. moderate and waived tests, an inactive HIGH one: LD, CC and TP take the moderate sections",
      r2.by.get("LD").clia.sections.responsibilities === "493.1407" && r2.by.get("LD").clia.sections.qualifications === "493.1405"
      && r2.by.get("CC").clia.sections.responsibilities === "493.1419" && r2.by.get("TP").clia.sections.responsibilities === "493.1425" && r2.by.get("LD").clia.basis === "map",
      `${r2.by.get("LD").clia.sections.responsibilities}`);
    check("2b. TC stays moderate, TS and GS stay high", r2.by.get("TC").clia.sections.responsibilities === "493.1413" && r2.by.get("TS").clia.sections.responsibilities === "493.1451" && r2.by.get("GS").clia.sections.responsibilities === "493.1463");
    check("2c. the moderate text says it is moderate complexity", /moderate complexity testing/.test(r2.by.get("LD").clia.description) && /moderate complexity text is shown because of this laboratory's VeritaMap® tests/.test(r2.by.get("LD").clia.note));

    // 3
    addTest.run(mapId, "Made-up antibody screen", "Blood Bank", "HIGH", 1, now);
    const r3 = await read();
    check("3. one active HIGH test makes LD, CC and TP high", r3.by.get("LD").clia.sections.responsibilities === "493.1445" && r3.by.get("CC").clia.sections.responsibilities === "493.1457" && r3.by.get("TP").clia.sections.responsibilities === "493.1495");

    // 4
    const edited = r3.by.get("LD").clia.description.replace("From CLIA", "Adopted by the made-up lab from CLIA");
    const put = await call("PUT", `${L}/LD`, { title: "Laboratory Director", description: edited }, tk, labId);
    check("4a. Save stores what was sent", put.s === 200 && put.j.description === edited && rows() === 1, String(put.s));
    const r4 = await read();
    check("4b. the read returns the saved text, not the CLIA text", r4.by.get("LD").description === edited && r4.by.get("LD").title === "Laboratory Director" && r4.by.get("CC").description === null);
    const stored = sqlite.prepare("SELECT title, description, updated_at FROM staff_position_descriptions WHERE lab_id = ? AND role = 'LD'").get(labId) as any;
    await read();
    const again = sqlite.prepare("SELECT title, description, updated_at FROM staff_position_descriptions WHERE lab_id = ? AND role = 'LD'").get(labId) as any;
    check("4c. a later read leaves the saved row exactly as it was", JSON.stringify(stored) === JSON.stringify(again) && rows() === 1);
    const score = await call("GET", `/api/labs/${labId}/compliance/score`, undefined, tk, labId);
    const pd = score.j?.counts?.positionDescriptionsOnFile ?? score.j?.positionDescriptionsOnFile;
    check("4d. the compliance score counts only the one saved description", score.s === 200 && pd === 1, `${score.s} ${JSON.stringify(score.j?.counts ?? {}).slice(0, 200)}`);
  } catch (e: any) {
    console.error(e);
    failures++;
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}
main();
