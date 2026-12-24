// tests/integration/cms209-roster.test.ts
//
// CMS 209 lines (Michael 2026-12-23: "make sure our 209s are filled out that way", after a Lifepoint director sent the way
// surveyors expect the form filled). FORM CMS-209 (09/2025) item 4: "List below all personnel with responsibilities for
// testing in the last two years", "Use a separate line for personnel holding more than one CLIA position", "Only one person
// may be listed as the laboratory director". Boots the REAL routes on a scratch DB with made-up people and proves:
//   1. who the 209 lists (server/cms209Roster.ts, the one read both PDF routes and both readiness routes use): active people,
//      people who left in the last two years, not people who left before that; someone who left with no date isn't listed
//   2. the readiness routes (lab-scoped and legacy) name a second laboratory director and someone who left with no date,
//      each with its kind, beside the TC/TS specialty gaps; a lab with neither shows only the TC/TS kind
//   3. both PDF routes still build the form (200, a token, a PDF the token opens); with one position per line the form needs
//      more lines, so this roster takes two sheets plus the specialty page
//   4. a Staff login's readiness still shows only their own item
// Run: npm run test:cms209-roster
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { cms209Roster } = await import("../../server/cms209Roster");
  const { labToday, addLabDays } = await import("../../server/dateLocal");
  const { PDFDocument } = await import("pdf-lib");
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

  try {
    const email = `c209-owner-${stamp}@example.test`;
    const token = (await call("POST", "/api/auth/register", { email, password: "Testpass123", name: "Made Up Owner", hipaa_acknowledged: true })).j.token as string;
    const labId = Number((await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up 209 Lab", plan: "hospital" })).j.labId);
    const L = `/api/labs/${labId}`;
    const H = { "X-Active-Lab-Id": String(labId) };
    await call("POST", `${L}/staff/lab`, { labName: "Made-up 209 Lab", cliaNumber: "11D7654321", accreditationBody: "CLIA_ONLY", complexity: "high" }, token);
    const staffLab = sqlite.prepare("SELECT id FROM staff_labs WHERE tier2_lab_id = ?").get(labId) as any;
    const person = { title: "Made-up Tech", highestComplexity: "H", performsTesting: true, hireDate: "2019-03-01" };
    const add = async (last: string, roles: { role: string; specialtyNumber?: number | null }[]) => {
      const r = await call("POST", `${L}/staff/employees`, { ...person, lastName: last, firstName: "Made", roles: roles.map((x) => ({ specialtyNumber: null, ...x })) }, token);
      return Number(r.j.id);
    };
    const today = labToday();
    const left = (id: number, day: string | null) => sqlite.prepare("UPDATE staff_employees SET status = 'terminated', terminated_at = ? WHERE id = ?").run(day, id);

    const director = await add("Director", [{ role: "LD" }, { role: "TS", specialtyNumber: 7 }]);
    const second = await add("Seconded", [{ role: "LD" }, { role: "TP" }]);
    const tech = await add("Tech", [{ role: "TC", specialtyNumber: 7 }, { role: "TC", specialtyNumber: 8 }, { role: "TS", specialtyNumber: 8 }, { role: "GS" }, { role: "TP" }]);
    const recent = await add("Recent", [{ role: "TP" }]);
    const edge = await add("Edge", [{ role: "TP" }]);
    const old = await add("Old", [{ role: "TP" }]);
    const nodate = await add("Nodate", [{ role: "GS" }, { role: "TP" }]);
    const blankTc = await add("Blanktc", [{ role: "TC" }]);
    for (const n of ["A", "B", "C", "D", "E", "F"]) await add(`Bench${n}`, [{ role: "TP" }]);
    left(recent, addLabDays(today, -30));
    left(edge, addLabDays(today, 0, -24));
    left(old, addLabDays(today, -1, -24));
    left(nodate, null);
    sqlite.prepare("UPDATE labs SET medical_director_name = ? WHERE id = ?").run("Made Director", labId);

    // 1. who is listed
    const roster = cms209Roster(sqlite, "tier2_lab_id", labId);
    const ids = new Set(roster.listed.map((e: any) => e.id));
    check("1a. active people are listed", [director, second, tech, blankTc].every((id) => ids.has(id)));
    check("1b. someone who left 30 days ago is listed", ids.has(recent));
    check("1c. someone who left exactly two years ago today is listed", ids.has(edge));
    check("1d. someone who left two years and a day ago is not listed", !ids.has(old));
    check("1e. someone who left with no date on file is not listed, and comes back for the gaps", !ids.has(nodate) && roster.leftNoDate.some((e: any) => e.id === nodate));
    const legacyRoster = cms209Roster(sqlite, "lab_id", staffLab.id);
    check("1f. the legacy read (by staff lab) lists the same people", legacyRoster.listed.map((e: any) => e.id).sort().join() === roster.listed.map((e: any) => e.id).sort().join());

    // 2. readiness names the new items
    for (const [label, url, headers] of [["lab-scoped", `${L}/staff/cms209-readiness`, {}], ["legacy", "/api/staff/cms209-readiness", H]] as const) {
      const r = await call("GET", url, undefined, token, headers);
      const gaps: any[] = r.j.gaps || [];
      const dir = gaps.filter((g) => g.kind === "director");
      const nod = gaps.filter((g) => g.kind === "left_no_date");
      check(`2a. ${label}: the second laboratory director is named, not the designated one`, r.s === 200 && dir.length === 1 && dir[0].employeeId === second && dir[0].role === "LD", JSON.stringify(dir));
      check(`2b. ${label}: someone who left with no date is named with their positions`, nod.length === 1 && nod[0].employeeId === nodate && nod[0].role === "GS, TP", JSON.stringify(nod));
      check(`2c. ${label}: the TC with no specialty is still a specialty gap`, gaps.some((g) => g.employeeId === blankTc && g.kind === "specialty"), JSON.stringify(gaps));
      check(`2d. ${label}: nobody listed or gone for over two years gets another item`, !gaps.some((g) => [recent, edge, old, director, tech].includes(g.employeeId)), JSON.stringify(gaps));
    }

    // 3. both PDF routes build the form
    for (const [label, url, headers] of [["lab-scoped", `${L}/staff/cms209`, {}], ["legacy", "/api/staff/cms209", H]] as const) {
      const r = await call("POST", url, {}, token, headers);
      const pdf = r.j.token ? await fetch(`${base}/api/pdf/${r.j.token}`) : null;
      const bytes = pdf && pdf.ok ? Buffer.from(await pdf.arrayBuffer()) : null;
      const pages = bytes ? (await PDFDocument.load(bytes)).getPageCount() : 0;
      // Lines: Director LD+TS7 (2), Seconded TP (1, LD left off), Tech 5, Recent 1, Edge 1, Blanktc 1, Bench A-F 6 = 17 > 14.
      check(`3. ${label}: 200, a token, and a PDF of two form sheets plus the specialty page`, r.s === 200 && !!bytes && bytes.subarray(0, 5).toString() === "%PDF-" && pages === 3, `${r.s} pages=${pages}`);
    }

    // 2e. a lab with neither item shows only TC/TS kinds
    sqlite.prepare("DELETE FROM staff_roles WHERE employee_id = ? AND role = 'LD'").run(second);
    sqlite.prepare("UPDATE staff_employees SET terminated_at = ? WHERE id = ?").run(addLabDays(today, -5, -30), nodate);
    const clean = await call("GET", `${L}/staff/cms209-readiness`, undefined, token);
    check("2e. with one director and every date on file, only the TC/TS kind remains", clean.s === 200 && (clean.j.gaps || []).every((g: any) => g.kind === "specialty"), JSON.stringify(clean.j.gaps));

    // 4. a Staff login sees only their own item
    sqlite.prepare("INSERT INTO staff_roles (employee_id, lab_id, role, specialty_number) VALUES (?, ?, 'LD', NULL)").run(second, staffLab.id);
    const staffEmail = `c209-staff-${stamp}@example.test`;
    const staffToken = (await call("POST", "/api/auth/register", { email: staffEmail, password: "Testpass123", name: "Made Seconded", hipaa_acknowledged: true })).j.token as string;
    const staffUser = sqlite.prepare("SELECT id FROM users WHERE email = ?").get(staffEmail) as any;
    const owner = sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email) as any;
    const now = new Date().toISOString();
    sqlite.prepare(
      `INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', '{}', 'active', 0, ?, ?, ?)`,
    ).run(labId, staffUser.id, now, now, now);
    sqlite.prepare(
      `INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, 'staff_portal', ?)`,
    ).run(owner.id, staffEmail, staffUser.id, now, now, '{"mode":"view_all"}', `c209-${staffUser.id}-${stamp}`, labId, second);
    const own = await call("GET", `${L}/staff/cms209-readiness`, undefined, staffToken);
    check("4. a Staff login's readiness shows only their own director item", own.s === 200 && own.j.ownOnly === true && (own.j.gaps || []).length === 1 && own.j.gaps[0].employeeId === second && own.j.gaps[0].kind === "director", `${own.s} ${own.text.slice(0, 240)}`);
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
