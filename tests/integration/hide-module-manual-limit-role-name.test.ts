// tests/integration/hide-module-manual-limit-role-name.test.ts
//
// B17 (2026-12-01): per-person permissions in a laboratory.
//   Part 1, a module Hidden for one person (shared/moduleVisibility.ts, server/moduleVisibility.ts): besides View and Edit, a module
//   can be Hidden. labScopeMiddleware, the check every /api/labs/:labId route goes through, refuses that module's routes for that
//   person (403 MODULE_HIDDEN), except the few lookups other modules' screens make (KEPT_READS). The lab's owner, its admins and
//   Veritas support are never hidden; a person's own records (My sign-offs) stay theirs; a seat with nothing hidden is as before.
// Boots the real routes on a fresh database with made-up users and labs only. Sections:
//   1. the old gap, then the owner hides two modules through PATCH .../members/:memberId/permissions (audit row written)
//   2. the hidden person is refused that module's reads and writes (plain message), keeps the kept lookups and every other module;
//      others in the lab, the owner and an admin are not refused; the same person in another lab is not refused
//   3. GET /api/labs/me carries hiddenModules per lab; GET members carries each person's settings for a manager
//   4. who may change it: an editor, another lab's owner and Veritas support are refused; an owner or admin can't be hidden; a bad
//      value is refused; nothing is stored by a refusal
//   5. hidden never edits, through the older unscoped route too (resolveSeatPermission reads Hidden as View)
//   6. a Staff login with VeritaComp and VeritaDC hidden keeps its own competency records and read-and-sign list in My sign-offs
//   7. the sweep: every lab route is classified, every module's lab-scoped reads are refused when hidden (all 15 at once), the
//      kept reads exist, and the lab routes that skip labScopeMiddleware are the known ones (BYPASS_OUT=<file> lists the older
//      unscoped module routes too)
//   8. the shared rules read every stored shape; an existing seat with nothing hidden reads exactly as before
// Run: rm -f <db> && DB_PATH=<db> JWT_SECRET=test-jwt-secret ADMIN_SECRET=test-admin-secret STRIPE_SECRET_KEY=sk_test_dummy STRIPE_WEBHOOK_SECRET=whsec_dummy npx tsx tests/integration/hide-module-manual-limit-role-name.test.ts
import http from "node:http";
import fs from "node:fs";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const vis = await import("../../shared/moduleVisibility");
  const { resolveSeatPermission, SEAT_MODULE_KEYS } = await import("../../shared/schema");
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const stamp = Date.now();
  const now = new Date().toISOString();
  const call = async (method: string, path: string, body: unknown, token: string | null, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    let j: any = {}; try { j = await r.json(); } catch { /* not JSON */ }
    return { s: r.status, j };
  };
  const register = async (tag: string) => {
    const email = `b17-${tag.toLowerCase()}-${stamp}@example.test`;
    const reg = await (await fetch(base + "/api/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "Testpass123", name: `Made-up ${tag}`, hipaa_acknowledged: true }) })).json();
    const id = Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email) as any)?.id);
    return { email, id, token: reg.token as string };
  };
  const provision = async (email: string, labName: string) => Number((await (await fetch(base + "/api/admin/provision-demo-lab", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, ownerEmail: email, labName, plan: "hospital" }) })).json()).labId);
  const member = (lab: number, userId: number, role = "staff") => Number(sqlite.prepare(
    `INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, '{}', 'active', 0, ?, ?, ?)`
  ).run(lab, userId, role, now, now, now).lastInsertRowid);
  const seat = (ownerId: number, lab: number | null, u: { id: number | null; email: string }, type: string, perms: unknown, rosterId: number | null = null) => Number(sqlite.prepare(
    `INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`
  ).run(ownerId, u.email, u.id, now, now, JSON.stringify(perms), `b17-${u.email}-${type}-${lab}`, lab, type, rosterId).lastInsertRowid);
  const permsOf = (seatId: number) => JSON.parse((sqlite.prepare("SELECT permissions FROM user_seats WHERE id = ?").get(seatId) as any)?.permissions || "null");
  const auditRows = (entityId: number) => sqlite.prepare("SELECT before_json, after_json, user_id FROM audit_log WHERE entity_type = 'lab_member.permissions' AND entity_id = ? ORDER BY id").all(String(entityId)) as any[];
  const hiddenRefusal = (r: { s: number; j: any }, label: string) => r.s === 403 && r.j?.code === "MODULE_HIDDEN"
    && r.j?.error === `${label} is hidden for you in this laboratory. Ask the account owner or an admin if you need it.`;

  try {
    const OWNER = await register("Owner"), OWNER2 = await register("OtherOwner");
    const HIDER = await register("Hider"), PEER = await register("Peer"), EDITOR = await register("Editor"), ADMIN_M = await register("LabAdmin");
    const STAFF = await register("StaffLogin"), ALLHID = await register("AllHidden"), SUPPORT = await register("Support");
    const labId = await provision(OWNER.email, "Made-up Permissions Lab");
    const lab2 = await provision(OWNER2.email, "Made-up Sister Lab");
    const L = `/api/labs/${labId}`, L2 = `/api/labs/${lab2}`;
    const H1 = { "X-Active-Lab-Id": String(labId) };
    sqlite.prepare("UPDATE users SET plan = 'hospital', seat_count = 40 WHERE id IN (?, ?)").run(OWNER.id, OWNER2.id);
    await call("POST", "/api/admin/vls-support/user", { secret: ADMIN, email: SUPPORT.email, enabled: true }, null);

    // Roster rows so a Staff login has its own records (section 6).
    await call("POST", `${L}/staff/lab`, { labName: "Made-up Permissions Lab", cliaNumber: "11D7654391", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, OWNER.token);
    const staffRoster = Number((await call("POST", `${L}/staff/employees`, { lastName: "Login", firstName: "Made-up", highestComplexity: "M", performsTesting: true, hireDate: "2020-01-01" }, OWNER.token)).j.id);

    const hiderMember = member(labId, HIDER.id); const hiderSeat = seat(OWNER.id, labId, HIDER, "active", { mode: "edit_all" });
    member(labId, PEER.id); seat(OWNER.id, labId, PEER, "active", { mode: "edit_all" });
    member(labId, EDITOR.id); seat(OWNER.id, labId, EDITOR, "active", { mode: "edit_all" });
    const adminMember = member(labId, ADMIN_M.id, "admin"); const adminSeat = seat(OWNER.id, labId, ADMIN_M, "active", { mode: "edit_all" });
    const staffMember = member(labId, STAFF.id); const staffSeat = seat(OWNER.id, labId, STAFF, "staff_portal", { mode: "view_all" }, staffRoster);
    const allMember = member(labId, ALLHID.id); seat(OWNER.id, labId, ALLHID, "active", { mode: "edit_all" });
    // The same Hider also works in a second lab, with nothing hidden there.
    member(lab2, HIDER.id); seat(OWNER2.id, lab2, HIDER, "active", { mode: "edit_all" });
    const ownerMember = Number((sqlite.prepare("SELECT id FROM lab_members WHERE lab_id = ? AND user_id = ?").get(labId, OWNER.id) as any)?.id);
    check("setup: two made-up labs, a writer to hide, a peer, an editor, an admin, a Staff login with a roster row, support",
      labId > 0 && lab2 > 0 && staffRoster > 0 && hiderSeat > 0 && ownerMember > 0, JSON.stringify({ labId, lab2, staffRoster, ownerMember }));

    const map1 = await call("POST", `${L}/veritamap/maps`, { name: "Made-up Chemistry Map" }, OWNER.token);
    const map2 = await call("POST", `${L2}/veritamap/maps`, { name: "Made-up Sister Map" }, OWNER2.token);
    const mapId = Number(map1.j.id), map2Id = Number(map2.j.id);
    check("setup: a map in each lab", mapId > 0 && map2Id > 0, `${map1.s} ${map2.s}`);

    // ── 1. The old gap, then hiding ──
    const before = await call("GET", `${L}/veritamap/maps/${mapId}`, undefined, HIDER.token);
    check("1a. before: the writer reads a VeritaMap map in the lab (nothing could hide it)", before.s === 200, String(before.s));
    const hideBody = { permissions: { mode: "edit_all", overrides: { veritamap: "hidden", veritacomp: "hidden" } } };
    const hide = await call("PATCH", `${L}/members/${hiderMember}/permissions`, hideBody, OWNER.token);
    check("1b. the owner hides VeritaMap and VeritaComp for the writer (200)", hide.s === 200, `${hide.s} ${JSON.stringify(hide.j)}`);
    check("1c. it is stored on the writer's seat in this lab", JSON.stringify(permsOf(hiderSeat)) === JSON.stringify(hideBody.permissions), JSON.stringify(permsOf(hiderSeat)));
    const audit = auditRows(HIDER.id);
    check("1d. the change wrote the existing permissions audit row: who, the person, before and after",
      audit.length === 1 && audit[0].user_id === OWNER.id && JSON.parse(audit[0].before_json).mode === "edit_all" && JSON.parse(audit[0].after_json).overrides?.veritamap === "hidden",
      JSON.stringify(audit));

    // ── 2. Refused for that person, nobody else ──
    const r1 = await call("GET", `${L}/veritamap/maps/${mapId}`, undefined, HIDER.token);
    check("2a. the hidden person is refused the map (403 MODULE_HIDDEN, plain words)", hiddenRefusal(r1, "VeritaMap®"), `${r1.s} ${JSON.stringify(r1.j)}`);
    const r2 = await call("GET", `${L}/competency/programs`, undefined, HIDER.token);
    check("2b. ... and VeritaComp's programs", hiddenRefusal(r2, "VeritaComp™"), `${r2.s} ${JSON.stringify(r2.j)}`);
    const w1 = await call("POST", `${L}/veritamap/maps`, { name: "Made-up hidden write" }, HIDER.token);
    check("2c. ... and a write to the hidden module, though the seat is Edit all", hiddenRefusal(w1, "VeritaMap®"), `${w1.s} ${JSON.stringify(w1.j)}`);
    const kept = await call("GET", `${L}/veritamap/maps`, undefined, HIDER.token);
    check("2d. the kept lookup (the lab's maps, which VeritaCheck verification picks analyzers from) still answers", kept.s === 200, String(kept.s));
    const other = await call("GET", `${L}/veritascan/scans`, undefined, HIDER.token);
    check("2e. a module not hidden still answers for the same person", other.s === 200, String(other.s));
    for (const [who, u] of [["a peer in the same lab", PEER], ["the owner", OWNER], ["an admin", ADMIN_M], ["Veritas support", SUPPORT]] as const) {
      const r = await call("GET", `${L}/veritamap/maps/${mapId}`, undefined, u.token);
      check(`2f. ${who} still reads the map`, r.s === 200, `${r.s} ${JSON.stringify(r.j).slice(0, 120)}`);
    }
    const inLab2 = await call("GET", `${L2}/veritamap/maps/${map2Id}`, undefined, HIDER.token);
    check("2g. the same person reads VeritaMap in the other lab, where nothing is hidden (hidden is per lab)", inLab2.s === 200, String(inLab2.s));

    // ── 3. What the screens read ──
    const meH = await call("GET", "/api/labs/me", undefined, HIDER.token);
    const h1 = (meH.j as any[]).find((m) => m.labId === labId), h2 = (meH.j as any[]).find((m) => m.labId === lab2);
    check("3a. GET /api/labs/me names the hidden modules in this lab and none in the other",
      JSON.stringify(h1?.hiddenModules) === JSON.stringify(["veritamap", "veritacomp"]) && JSON.stringify(h2?.hiddenModules) === "[]", JSON.stringify([h1?.hiddenModules, h2?.hiddenModules]));
    const meO = await call("GET", "/api/labs/me", undefined, OWNER.token);
    check("3b. the owner's list hides nothing", JSON.stringify((meO.j as any[]).find((m) => m.labId === labId)?.hiddenModules) === "[]");
    const mem = await call("GET", `${L}/members`, undefined, OWNER.token);
    const hRow = (mem.j.members as any[]).find((m) => m.user_id === HIDER.id), oRow = (mem.j.members as any[]).find((m) => m.user_id === OWNER.id);
    const aRow = (mem.j.members as any[]).find((m) => m.user_id === ADMIN_M.id);
    check("3c. GET members gives the manager each person's settings and whether they manage the lab",
      hRow?.has_seat === true && hRow?.seat_permissions?.overrides?.veritamap === "hidden" && hRow?.manages_lab === false && oRow?.manages_lab === true && aRow?.manages_lab === true,
      JSON.stringify({ hRow, oRow: oRow?.manages_lab, aRow: aRow?.manages_lab }));
    const memP = await call("GET", `${L}/members`, undefined, PEER.token);
    check("3d. someone who doesn't manage members doesn't get anyone's settings", (memP.j.members as any[] || []).every((m) => m.seat_permissions === undefined), JSON.stringify(memP.j.members?.[0]));

    // ── 4. Who may change it ──
    const stored = JSON.stringify(permsOf(hiderSeat));
    const byEditor = await call("PATCH", `${L}/members/${hiderMember}/permissions`, { permissions: { mode: "edit_all" } }, EDITOR.token);
    check("4a. an editor (not the owner or an admin) is refused (403)", byEditor.s === 403, `${byEditor.s} ${JSON.stringify(byEditor.j)}`);
    const byOther = await call("PATCH", `${L}/members/${hiderMember}/permissions`, { permissions: { mode: "edit_all" } }, OWNER2.token);
    check("4b. another lab's owner is refused (403)", byOther.s === 403, `${byOther.s} ${JSON.stringify(byOther.j)}`);
    const bySupport = await call("PATCH", `${L}/members/${hiderMember}/permissions`, { permissions: { mode: "edit_all" } }, SUPPORT.token);
    check("4c. Veritas support is refused (403 VLS_SUPPORT_CANNOT_SIGN)", bySupport.s === 403 && bySupport.j?.code === "VLS_SUPPORT_CANNOT_SIGN", `${bySupport.s} ${JSON.stringify(bySupport.j)}`);
    const hideAdmin = await call("PATCH", `${L}/members/${adminMember}/permissions`, { permissions: { mode: "edit_all", overrides: { veritamap: "hidden" } } }, OWNER.token);
    const hideOwner = await call("PATCH", `${L}/members/${ownerMember}/permissions`, { permissions: { mode: "edit_all", overrides: { veritamap: "hidden" } } }, ADMIN_M.token);
    check("4d. an admin can't be hidden from anything (400 MANAGER_SEES_ALL), nor can the owner",
      hideAdmin.s === 400 && hideAdmin.j?.code === "MANAGER_SEES_ALL" && hideOwner.s !== 200, `${hideAdmin.s} ${JSON.stringify(hideAdmin.j)} / ${hideOwner.s}`);
    check("4e. nothing was stored on the admin's seat", JSON.stringify(permsOf(adminSeat)) === JSON.stringify({ mode: "edit_all" }), JSON.stringify(permsOf(adminSeat)));
    // Even if a hidden value reached an admin's seat some other way, the admin still reads the module.
    sqlite.prepare("UPDATE user_seats SET permissions = ? WHERE id = ?").run(JSON.stringify({ mode: "edit_all", overrides: { veritamap: "hidden" } }), adminSeat);
    const adminReads = await call("GET", `${L}/veritamap/maps/${mapId}`, undefined, ADMIN_M.token);
    check("4f. an admin with Hidden on their seat is still not refused", adminReads.s === 200, String(adminReads.s));
    sqlite.prepare("UPDATE user_seats SET permissions = ? WHERE id = ?").run(JSON.stringify({ mode: "edit_all" }), adminSeat);
    const bad = await call("PATCH", `${L}/members/${hiderMember}/permissions`, { permissions: { mode: "custom", overrides: { veritamap: "invisible" } } }, OWNER.token);
    check("4g. a value other than View, Edit or Hidden is refused (400 BAD_MODULE_SETTING)", bad.s === 400 && bad.j?.code === "BAD_MODULE_SETTING", `${bad.s} ${JSON.stringify(bad.j)}`);
    check("4h. no refused change stored anything or wrote an audit row", JSON.stringify(permsOf(hiderSeat)) === stored && auditRows(HIDER.id).length === 1, JSON.stringify(permsOf(hiderSeat)));

    // ── 5. Hidden never edits ──
    check("5a. resolveSeatPermission reads Hidden as View under Edit all", resolveSeatPermission({ mode: "edit_all", overrides: { veritamap: "hidden" } } as any, "veritamap") === "view");
    const legacyWrite = await call("POST", "/api/veritamap/maps", { name: "Made-up unscoped write" }, HIDER.token, H1);
    check("5b. the older unscoped create route refuses the hidden module too (403, view-only)", legacyWrite.s === 403, `${legacyWrite.s} ${JSON.stringify(legacyWrite.j)}`);
    const made = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM veritamap_maps WHERE name LIKE 'Made-up %write'").get() as any).n);
    check("5c. no map was made by the hidden person", made === 0, String(made));

    // ── 6. A Staff login keeps its own records ──
    const staffHide = await call("PATCH", `${L}/members/${staffMember}/permissions`, { permissions: { mode: "view_all", overrides: { veritacomp: "hidden", veritapolicy: "hidden" } } }, OWNER.token);
    check("6a. the owner hides VeritaComp and VeritaDC for a Staff login (Hidden is not edit, so a Staff seat takes it)", staffHide.s === 200, `${staffHide.s} ${JSON.stringify(staffHide.j)}`);
    const HS = { "X-Active-Lab-Id": String(labId) };
    const compMod = await call("GET", `${L}/competency/programs`, undefined, STAFF.token);
    const dcMod = await call("GET", `${L}/veritapolicy/manuals`, undefined, STAFF.token);
    check("6b. the Staff login is refused VeritaComp and VeritaDC's lab routes", hiddenRefusal(compMod, "VeritaComp™") && hiddenRefusal(dcMod, "VeritaDC™"), `${compMod.s} ${JSON.stringify(compMod.j)} / ${dcMod.s} ${JSON.stringify(dcMod.j)}`);
    const own = await call("GET", `/api/staff-portal-session/competencies?employee_id=${staffRoster}`, undefined, STAFF.token, HS);
    const ownDocs = await call("GET", `/api/staff-portal-session/policies?employee_id=${staffRoster}`, undefined, STAFF.token, HS);
    const ownQuiz = await call("GET", `/api/staff-portal-session/quizzes?employee_id=${staffRoster}`, undefined, STAFF.token, HS);
    check("6c. ... and still opens its own competency records, documents to read and sign, and quizzes in My sign-offs",
      own.s === 200 && ownDocs.s === 200 && ownQuiz.s === 200, `${own.s} ${ownDocs.s} ${ownQuiz.s} ${JSON.stringify(own.j).slice(0, 120)}`);
    const meS = await call("GET", "/api/labs/me", undefined, STAFF.token);
    check("6d. GET /api/labs/me tells the Staff login's screens the same", JSON.stringify((meS.j as any[]).find((m) => m.labId === labId)?.hiddenModules) === JSON.stringify(["veritacomp", "veritapolicy"]));

    // ── 7. The sweep ──
    const stack: any[] = (app as any)._router?.stack ?? (app as any).router?.stack ?? [];
    const labRoutes: Array<{ method: string; path: string; scoped: boolean }> = [];
    for (const layer of stack) {
      if (!layer.route || typeof layer.route.path !== "string" || !layer.route.path.startsWith("/api/labs/:labId")) continue;
      const scoped = layer.route.stack.some((s: any) => s.handle?.name === "labScopeMiddleware");
      for (const m of Object.keys(layer.route.methods)) labRoutes.push({ method: m.toUpperCase(), path: layer.route.path, scoped });
    }
    check("7a. Express's lab routes were read", labRoutes.length > 600, String(labRoutes.length));
    const segOf = (p: string) => p.replace(/^\/api\/labs\/:labId\/?/, "").split("/")[0];
    const unclassified = [...new Set(labRoutes.map((r) => segOf(r.path)).filter((s) => !(s in vis.LAB_SEGMENT_MODULE) && !vis.LAB_SEGMENTS_NOT_A_MODULE.includes(s)))];
    check("7b. every lab route's segment is a module's or listed as no one module's (add a new one to shared/moduleVisibility.ts)", unclassified.length === 0, unclassified.join(", "));
    const keptMissing = vis.KEPT_READS.filter((k) => !labRoutes.some((r) => r.method === "GET" && r.path === `/api/labs/:labId${k.path}`));
    check("7c. every kept read is a real GET route", keptMissing.length === 0, keptMissing.map((k) => k.path).join(", "));
    const KNOWN_UNSCOPED = ["export-all", "jurisdiction", "veritalab/cms116-draft", "veritatrack/worklist"];
    const unscoped = [...new Set(labRoutes.filter((r) => !r.scoped).map((r) => r.path.replace(/^\/api\/labs\/:labId\//, "")))];
    const surprise = unscoped.filter((p) => !KNOWN_UNSCOPED.some((k) => p === k || p.startsWith(k + "/")));
    check("7d. the lab routes that skip labScopeMiddleware (and so the hidden check) are only the known ones", surprise.length === 0, surprise.join(", "));
    // Hide every module for one person: every lab-scoped read of every module is refused, with no handler reached.
    const allHidden = Object.fromEntries(SEAT_MODULE_KEYS.map((k) => [k, "hidden"]));
    const hideAll = await call("PATCH", `${L}/members/${allMember}/permissions`, { permissions: { mode: "edit_all", overrides: allHidden } }, OWNER.token);
    check("7e. the owner hides all fifteen modules for one person", hideAll.s === 200, String(hideAll.s));
    const reads = labRoutes.filter((r) => r.scoped && r.method === "GET" && vis.labRouteModule(r.path, "GET"));
    const notRefused: string[] = [];
    const byModule: Record<string, number> = {};
    for (const r of reads) {
      const url = r.path.replace(":labId", String(labId)).replace(/:[A-Za-z_]+/g, "999999");
      const res = await call("GET", url, undefined, ALLHID.token);
      const mod = vis.labRouteModule(r.path, "GET")!;
      if (!(res.s === 403 && res.j?.code === "MODULE_HIDDEN" && res.j?.module === mod)) notRefused.push(`${r.path} ${res.s} ${res.j?.code || ""}`);
      else byModule[mod] = (byModule[mod] || 0) + 1;
    }
    check(`7f. every module's lab-scoped reads are refused when hidden (${reads.length} routes)`, notRefused.length === 0 && reads.length > 200, notRefused.slice(0, 12).join(" | "));
    check("7g. ... and that covers all fifteen modules", SEAT_MODULE_KEYS.every((k) => (byModule[k] || 0) > 0), JSON.stringify(byModule));
    const keptForAll = await Promise.all(vis.KEPT_READS.filter((k) => !k.path.includes(":")).map((k) => call("GET", `${L}${k.path}`, undefined, ALLHID.token)));
    check("7h. the kept lookups still answer for someone with everything hidden", keptForAll.every((r) => r.j?.code !== "MODULE_HIDDEN"), keptForAll.map((r) => r.s).join(","));
    const nonModule = await call("GET", `${L}/members`, undefined, ALLHID.token);
    const readiness = await call("GET", `${L}/readiness`, undefined, ALLHID.token);
    check("7i. routes that are no one module's (members, Inspection Readiness) are never refused as hidden", nonModule.j?.code !== "MODULE_HIDDEN" && readiness.j?.code !== "MODULE_HIDDEN", `${nonModule.s} ${readiness.s}`);
    if (process.env.BYPASS_OUT) {
      const LEGACY = /^\/api\/(veritacheck|studies|veritamap|inventory|findings|veritatrack|veritacomp|competency|staff|pi|veritapolicy|veritapt|pt|veritalab|veritascan|staffing-studies|productivity|veritaops|scheduling|staffing-grid|iqcp|system-documents)(\/|$)/;
      const older: string[] = [];
      for (const layer of stack) if (layer.route && typeof layer.route.path === "string" && LEGACY.test(layer.route.path)) for (const m of Object.keys(layer.route.methods)) older.push(`${m.toUpperCase()} ${layer.route.path}`);
      fs.writeFileSync(process.env.BYPASS_OUT, ["# lab routes without labScopeMiddleware", ...unscoped, "", "# older unscoped module routes", ...older].join("\n"));
      console.log(`(wrote ${unscoped.length} + ${older.length} bypassing routes to ${process.env.BYPASS_OUT})`);
    }

    // ── 8. The shared rules ──
    check("8a. seatHiddenModules reads the mode shape, a JSON string, a legacy flat map, and gives none for anything else",
      JSON.stringify(vis.seatHiddenModules({ mode: "custom", overrides: { veritaqc: "hidden", veritamap: "edit" } })) === '["veritaqc"]'
      && JSON.stringify(vis.seatHiddenModules(JSON.stringify({ mode: "view_all", overrides: { veritapt: "hidden" } }))) === '["veritapt"]'
      && JSON.stringify(vis.seatHiddenModules({ veritastock: "hidden", veritamap: "edit" })) === '["veritastock"]'
      && [null, undefined, "", "{bad", [], { mode: "edit_all" }, { veritamap: "edit" }].every((p) => vis.seatHiddenModules(p).length === 0));
    const peerMe = await call("GET", "/api/labs/me", undefined, PEER.token);
    check("8b. a seat with nothing hidden (every seat on file today) hides nothing and reads every module as before",
      JSON.stringify((peerMe.j as any[]).find((m) => m.labId === labId)?.hiddenModules) === "[]"
      && SEAT_MODULE_KEYS.every((k) => resolveSeatPermission({ mode: "edit_all" } as any, k) === "edit" && resolveSeatPermission({ mode: "view_all" } as any, k) === "view"));
    const keptMode = vis.permissionsWithSettings({ mode: "edit_all", overrides: { veritaops: "view" } }, { veritamap: "hidden" });
    check("8c. permissionsWithSettings keeps Edit all (so a module added later still edits) and writes only what differs",
      JSON.stringify(keptMode) === JSON.stringify({ mode: "edit_all", overrides: { veritamap: "hidden", veritaops: "view" } }), JSON.stringify(keptMode));
    const staffKept = vis.permissionsWithSettings({ mode: "edit_all" }, { veritacomp: "hidden" }, "staff_portal");
    check("8d. a Staff seat is written View all with only its hidden modules (never edit)", JSON.stringify(staffKept) === JSON.stringify({ mode: "view_all", overrides: { veritacomp: "hidden" } }), JSON.stringify(staffKept));
    check("8e. screenPathModule names the module of an app page and a menu link, and nothing else",
      vis.screenPathModule("/labs/4/veritamap-app/12/build") === "veritamap" && vis.screenPathModule("/veritadc") === "veritapolicy" && vis.screenPathModule("/labs/4/equipment-app/stain-log") === "veritamaintain"
      && vis.screenPathModule("/calculator") === "veritabench" && vis.screenPathModule("/labs/4/members") === null && vis.screenPathModule("/labs/4/dashboard") === null && vis.screenPathModule("/digest") === null);
    void staffSeat;
  } finally {
    server.close();
  }
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
