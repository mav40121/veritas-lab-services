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
//   4. who may change it: an editor, another lab's owner and Veritas support are refused; nobody hides their own modules and the
//      owner's can't be hidden (an admin's are set by the owner only: tests/integration/admin-module-access.test.ts); a bad
//      value is refused; nothing is stored by a refusal
//   5. hidden never edits, through the older unscoped route too (resolveSeatPermission reads Hidden as View)
//   6. a Staff login with VeritaComp and VeritaDC hidden keeps its own competency records and read-and-sign list in My sign-offs
//   7. the sweep: every lab route is classified, every module's lab-scoped reads are refused when hidden (all 15 at once), the
//      kept reads exist; the older routes with no lab in their path, and the lab routes without labScopeMiddleware, are judged
//      in authMiddleware: every one of their module reads is refused, a write too, by the lab the request works in, while the
//      bell, My sign-offs and export-all are not; only five known routes skip authMiddleware (BYPASS_OUT=<file> lists them);
//      with VeritaMap hidden, VeritaCheck verification's and VeritaComp's analyzer pickers still fill (KEPT_READS and their
//      older twins, KEPT_OLDER_READS, same fields) while VeritaMap's own reads stay refused; /api/studies (its own sign-in
//      check) asks the same check in its handlers
//   8. the shared rules read every stored shape; an existing seat with nothing hidden reads exactly as before
//   Part 2, VeritaDC edit limited to chosen manuals (shared/dcManualLimit.ts, server/dcManualLimit.ts), checked in requireModuleEdit:
//   9. the old gap (an editor changes any manual's document), then the owner limits an editor to Chemistry (audit row written)
//  10. outside Chemistry and its sub-manual: a new document, a rename, a move, a version, submit, approve, retire, a manual, a
//      read-and-sign assignment, a bulk approval and a lab-wide change are refused; inside, they go through
//  11. reads are as before; an editor with no limit and the owner are not limited
//  12. approving through My sign-offs is held to the same manuals
//  13. only this lab's manuals, only with Edit on VeritaDC, never by an admin on their own seat; an editor and Veritas support can't set it
//  14. the sweep: every VeritaDC and IQCP write carrying requireModuleEdit, aimed outside the chosen manuals, is refused
//  15. the shared rules
//   Part 3, laboratory role names (shared/roleName.ts, lab_members.role_name), a label only:
//  16. role names, the powerful-sounding ones included, change no answer to any request (read only, edit, hidden, manual limit,
//      managing members); the role stays; each change writes an audit row; the Members list shows them
//  17. an editor, another lab's owner and Veritas support can't give one; an admin can; too long or not text is refused; blank
//      clears; another lab's route can't reach the member
//  18. the access report, on screen and in the workbook, carries the role name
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
    const hideAdmin = await call("PATCH", `${L}/members/${adminMember}/permissions`, { permissions: { mode: "edit_all", overrides: { veritamap: "hidden" } } }, ADMIN_M.token);
    const hideOwner = await call("PATCH", `${L}/members/${ownerMember}/permissions`, { permissions: { mode: "edit_all", overrides: { veritamap: "hidden" } } }, ADMIN_M.token);
    check("4d. an admin can't hide their own modules (403 OWN_MODULE_ACCESS), nor the owner's (403 OWNER_NEVER_LIMITED)",
      hideAdmin.s === 403 && hideAdmin.j?.code === "OWN_MODULE_ACCESS" && hideOwner.s === 403 && hideOwner.j?.code === "OWNER_NEVER_LIMITED", `${hideAdmin.s} ${JSON.stringify(hideAdmin.j)} / ${hideOwner.s}`);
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
    check("7d. the lab routes that skip labScopeMiddleware are only the known ones (authMiddleware judges cms116-draft and worklist; export-all and jurisdiction are no module's)", surprise.length === 0, surprise.join(", "));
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
    // The older routes with no lab in their path, and the lab routes without labScopeMiddleware: authMiddleware judges them over
    // every lab the request could land in (server/moduleVisibility.ts hiddenModuleForOtherRoute).
    const otherRoutes: Array<{ method: string; path: string; auth: boolean }> = [];
    for (const layer of stack) {
      if (!layer.route || typeof layer.route.path !== "string" || !layer.route.path.startsWith("/api/")) continue;
      const names = layer.route.stack.map((s: any) => s.handle?.name);
      if (names.includes("labScopeMiddleware")) continue;
      for (const m of Object.keys(layer.route.methods)) otherRoutes.push({ method: m.toUpperCase(), path: layer.route.path, auth: names.includes("authMiddleware") });
    }
    const moduleOther = otherRoutes.filter((r) => vis.routeModule(r.path, r.method));
    const KNOWN_NO_AUTH = ["GET /api/studies", "GET /api/studies/:id", "POST /api/studies", "GET /api/staff/specialties", "POST /api/veritalab/check-reminders"];
    const noAuth = [...new Set(moduleOther.filter((r) => !r.auth).map((r) => `${r.method} ${r.path}`))];
    check("7j. every older module route runs authMiddleware, where it is judged, but the known few that check sign-in themselves or are public",
      noAuth.every((k) => KNOWN_NO_AUTH.includes(k)), noAuth.filter((k) => !KNOWN_NO_AUTH.includes(k)).join(", "));
    const HA = { "X-Active-Lab-Id": String(labId) };
    const otherReads = moduleOther.filter((r) => r.auth && r.method === "GET");
    const notRefusedOther: string[] = [];
    const byModuleOther: Record<string, number> = {};
    for (const r of otherReads) {
      const url = r.path.replace(":labId", String(labId)).replace(/:[A-Za-z_]+/g, "999999");
      const res = await call("GET", url, undefined, ALLHID.token, HA);
      const mod = vis.routeModule(r.path, "GET")!;
      if (!(res.s === 403 && res.j?.code === "MODULE_HIDDEN" && res.j?.module === mod)) notRefusedOther.push(`${r.path} ${res.s} ${res.j?.code || ""}`);
      else byModuleOther[mod] = (byModuleOther[mod] || 0) + 1;
    }
    check(`7k. every older module read is refused when hidden, cms116-draft and worklist included (${otherReads.length} routes)`,
      notRefusedOther.length === 0 && otherReads.length > 100 && otherReads.some((r) => r.path.endsWith("/veritatrack/worklist")) && otherReads.some((r) => r.path.endsWith("/cms116-draft")), notRefusedOther.slice(0, 12).join(" | "));
    check("7l. ... covering every module that has older routes", Object.keys(byModuleOther).length >= 12, JSON.stringify(byModuleOther));
    const oldWrite = await call("POST", "/api/veritamap/maps", { name: "Made-up older write" }, ALLHID.token, HA);
    const oldNoHeader = await call("GET", `/api/veritamap/maps/${mapId}`, undefined, ALLHID.token);
    check("7m. an older write is refused as hidden, and so is a read with no lab header (the default lab)", oldWrite.j?.code === "MODULE_HIDDEN" && oldNoHeader.j?.code === "MODULE_HIDDEN", `${oldWrite.s} ${oldNoHeader.s}`);
    const oldLab1 = await call("GET", `/api/veritamap/maps/${mapId}`, undefined, HIDER.token, H1);
    const oldLab2 = await call("GET", `/api/veritamap/maps/${map2Id}`, undefined, HIDER.token, { "X-Active-Lab-Id": String(lab2) });
    check("7n. an older route is judged by the lab it works in: refused where VeritaMap is hidden, answered in the other lab",
      oldLab1.j?.code === "MODULE_HIDDEN" && oldLab2.s === 200, `${oldLab1.s} ${oldLab1.j?.code} / ${oldLab2.s} ${oldLab2.j?.code}`);
    const peerOld = await call("GET", "/api/veritamap/maps", undefined, PEER.token, H1);
    const ownerOld = await call("GET", "/api/veritamap/maps", undefined, OWNER.token, H1);
    check("7o. others in the lab, and the owner, are answered on the older route", peerOld.s === 200 && ownerOld.s === 200, `${peerOld.s} ${ownerOld.s}`);
    const bell = await call("GET", `/api/me/pending-staff-portal-items?lab_id=${labId}`, undefined, STAFF.token, H1);
    const ownAgain = await call("GET", `/api/staff-portal-session/competencies?employee_id=${staffRoster}`, undefined, STAFF.token, H1);
    check("7p. the bell and My sign-offs are no module's routes: a Staff login with VeritaComp and VeritaDC hidden still reads them", bell.s === 200 && ownAgain.s === 200, `${bell.s} ${ownAgain.s}`);
    const exportAll = await call("GET", `${L}/export-all`, undefined, ALLHID.token);
    check("7q. export-all (the owner's own full download) and jurisdiction are no module's: refused to a non-owner as before, never as hidden", exportAll.s === 403 && exportAll.j?.code !== "MODULE_HIDDEN", `${exportAll.s} ${JSON.stringify(exportAll.j)}`);
    // VeritaMap hidden: VeritaCheck verification's and VeritaComp's analyzer pickers still fill; VeritaMap's own reads stay refused.
    const PICK = await register("PickerUser");
    const pickMember = member(labId, PICK.id); seat(OWNER.id, labId, PICK, "active", { mode: "edit_all" });
    const pickHide = await call("PATCH", `${L}/members/${pickMember}/permissions`, { permissions: { mode: "edit_all", overrides: { veritamap: "hidden" } } }, OWNER.token);
    sqlite.prepare("INSERT INTO veritamap_instruments (map_id, instrument_name, role, category, created_at) VALUES (?, 'Made-up Chemistry Analyzer', 'Primary', 'Chemistry', ?)").run(mapId, now);
    const instrNames = (r: { j: any }) => (Array.isArray(r.j) ? r.j : []).map((i: any) => i.instrument_name);
    const vcMaps = await call("GET", `${L}/veritamap/maps`, undefined, PICK.token);
    const vcInstr = await call("GET", `${L}/veritamap/maps/${mapId}/instruments`, undefined, PICK.token);
    const vcOldMaps = await call("GET", "/api/veritamap/maps", undefined, PICK.token, HA);
    const vcOldInstr = await call("GET", `/api/veritamap/maps/${mapId}/instruments`, undefined, PICK.token, HA);
    check("7r. VeritaMap hidden: VeritaCheck verification's analyzer picker still fills, from the lab routes and from the older ones it falls back to",
      pickHide.s === 200 && vcMaps.s === 200 && (vcMaps.j as any[]).some((m) => m.id === mapId) && instrNames(vcInstr).includes("Made-up Chemistry Analyzer")
      && vcOldMaps.s === 200 && (vcOldMaps.j as any[]).some((m) => m.id === mapId) && instrNames(vcOldInstr).includes("Made-up Chemistry Analyzer"),
      `${pickHide.s} ${vcMaps.s} ${vcInstr.s} ${vcOldMaps.s} ${vcOldInstr.s} ${JSON.stringify(vcOldMaps.j).slice(0, 120)}`);
    const keysOf = (o: any) => JSON.stringify(Object.keys(o || {}).sort());
    check("7s. the older reads give exactly the fields the lab routes beside them give",
      keysOf((vcOldMaps.j as any[]).find((m) => m.id === mapId)) === keysOf((vcMaps.j as any[]).find((m) => m.id === mapId)) && keysOf((vcOldInstr.j as any[])[0]) === keysOf((vcInstr.j as any[])[0]),
      `${keysOf((vcOldMaps.j as any[])[0])} / ${keysOf((vcMaps.j as any[])[0])}`);
    const compInstr = await call("GET", `/api/competency/map-instruments/${mapId}`, undefined, PICK.token, HA);
    check("7t. ... and VeritaComp's program builder picker fills (the lab's maps, then its own map-instruments read)",
      compInstr.s === 200 && JSON.stringify(compInstr.j).includes("Made-up Chemistry Analyzer"), `${compInstr.s} ${JSON.stringify(compInstr.j).slice(0, 160)}`);
    const vmRefused = [
      await call("GET", `${L}/veritamap/maps/${mapId}`, undefined, PICK.token),
      await call("GET", `${L}/veritamap/labwide`, undefined, PICK.token),
      await call("GET", `/api/veritamap/maps/${mapId}`, undefined, PICK.token, HA),
      await call("GET", "/api/veritamap/labwide", undefined, PICK.token, HA),
      await call("POST", "/api/veritamap/maps", { name: "Made-up picker write" }, PICK.token, HA),
      await call("POST", `/api/veritamap/maps/${mapId}/instruments`, { instrument_name: "Made-up" }, PICK.token, HA),
    ];
    const pickMe = ((await call("GET", "/api/labs/me", undefined, PICK.token)).j as any[]).find((m) => m.labId === labId);
    check("7u. ... while VeritaMap's own reads (a map, the lab-wide menu, on lab routes and older ones) and writes to the kept paths stay refused, and its screens stay hidden",
      vmRefused.every((r) => r.s === 403 && r.j?.code === "MODULE_HIDDEN") && JSON.stringify(pickMe?.hiddenModules) === '["veritamap"]', vmRefused.map((r) => `${r.s} ${r.j?.code}`).join(", "));
    // /api/studies checks sign-in itself (no authMiddleware); its handlers ask the same check.
    const VCH = await register("VcHidden");
    const vchMember = member(labId, VCH.id); seat(OWNER.id, labId, VCH, "active", { mode: "edit_all" });
    const studyId = Number((sqlite.prepare("INSERT INTO studies (user_id, lab_id, test_name, instrument, analyst, date, study_type, clia_allowable_error, data_points, instruments, status, created_at) VALUES (?, ?, 'Made-up Sodium', 'Made-up Analyzer', 'Made-up Analyst', '2026-11-30', 'precision', 0.05, '[]', '[]', 'pass', ?)").run(OWNER.id, labId, now)).lastInsertRowid);
    const listBefore = await call("GET", "/api/studies", undefined, VCH.token, HA);
    const oneBefore = await call("GET", `/api/studies/${studyId}`, undefined, VCH.token, HA);
    await call("PATCH", `${L}/members/${vchMember}/permissions`, { permissions: { mode: "edit_all", overrides: { veritacheck: "hidden" } } }, OWNER.token);
    const listAfter = await call("GET", "/api/studies", undefined, VCH.token, HA);
    const oneAfter = await call("GET", `/api/studies/${studyId}`, undefined, VCH.token, HA);
    const saveAfter = await call("POST", "/api/studies", { testName: "Made-up hidden save", studyType: "precision", status: "draft" }, VCH.token, HA);
    const savedHidden = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM studies WHERE test_name = 'Made-up hidden save'").get() as any).n);
    check("7v. /api/studies: before, the list and a study answer; with VeritaCheck hidden the list, the study and a save are refused (403 MODULE_HIDDEN), nothing saved",
      listBefore.s === 200 && oneBefore.s === 200 && [listAfter, oneAfter, saveAfter].every((r) => r.s === 403 && r.j?.code === "MODULE_HIDDEN") && savedHidden === 0,
      `${listBefore.s} ${oneBefore.s} / ${listAfter.s} ${oneAfter.s} ${saveAfter.s} ${savedHidden}`);
    const peerList = await call("GET", "/api/studies", undefined, PEER.token, HA);
    const peerOne = await call("GET", `/api/studies/${studyId}`, undefined, PEER.token, HA);
    const outOne = await call("GET", `/api/studies/${studyId}`, undefined, null);
    const outSave = await call("POST", "/api/studies", { testName: "Made-up signed out", studyType: "precision", status: "draft" }, null);
    check("7w. ... others are answered as before, and signed out is answered as before (403 open, 401 save)",
      peerList.s === 200 && peerOne.s === 200 && outOne.s === 403 && outOne.j?.code !== "MODULE_HIDDEN" && outSave.s === 401, `${peerList.s} ${peerOne.s} ${outOne.s} ${outSave.s}`);
    if (process.env.BYPASS_OUT) {
      fs.writeFileSync(process.env.BYPASS_OUT, ["# lab routes without labScopeMiddleware", ...unscoped, "", "# older module routes without authMiddleware", ...noAuth].join("\n"));
      console.log(`(wrote ${unscoped.length} + ${noAuth.length} routes outside the hidden check to ${process.env.BYPASS_OUT})`);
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

    // ══ Part 2: VeritaDC edit limited to chosen manuals ══
    const dcl = await import("../../shared/dcManualLimit");
    const P = `${L}/veritapolicy`;
    const DC_ED = await register("DcEditor"), DC_ALL = await register("DcEditorAll");
    const dcMember = member(labId, DC_ED.id); const dcSeat = seat(OWNER.id, labId, DC_ED, "active", { mode: "edit_all" });
    member(labId, DC_ALL.id); seat(OWNER.id, labId, DC_ALL, "active", { mode: "edit_all" });
    const mkManual = async (name: string, parentId?: number) => Number((await call("POST", `${P}/manuals`, { name, ...(parentId ? { parentId } : {}) }, OWNER.token)).j.id);
    const chem = await mkManual("Made-up Chemistry"), chemSub = await mkManual("Made-up Chemistry Analyzers", chem), hem = await mkManual("Made-up Hematology");
    const upload = async (token: string, fields: Record<string, string>, p = `${P}/documents`) => {
      const fd = new FormData();
      fd.append("file", new Blob([Buffer.from(`Made-up procedure text ${Math.random()}\n`)], { type: "text/plain" }), "made-up.txt");
      for (const [k, v] of Object.entries(fields)) fd.append(k, v);
      const r = await fetch(base + p, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: fd });
      return { s: r.status, j: (await r.json().catch(() => ({}))) as any };
    };
    const chemDoc = Number((await upload(OWNER.token, { title: "Made-up Glucose procedure", manual_id: String(chem) })).j.id);
    const hemDoc = Number((await upload(OWNER.token, { title: "Made-up CBC procedure", manual_id: String(hem) })).j.id);
    const hemDoc2 = Number((await upload(OWNER.token, { title: "Made-up Smear procedure", manual_id: String(hem) })).j.id);
    check("setup: three manuals (one a sub-manual of Chemistry) and documents in Chemistry and Hematology", chem > 0 && chemSub > 0 && hem > 0 && chemDoc > 0 && hemDoc > 0 && hemDoc2 > 0, JSON.stringify({ chem, chemSub, hem, chemDoc, hemDoc }));

    // 9. Before: an editor changes a Hematology document (the gap); then the owner limits them to Chemistry.
    const gap = await call("PATCH", `${P}/documents/${hemDoc2}`, { title: "Made-up Smear procedure, renamed" }, DC_ED.token);
    check("9a. before: an editor with VeritaDC edit renames a Hematology document (editing covered the whole lab)", gap.s === 200, `${gap.s} ${JSON.stringify(gap.j)}`);
    const limitBody = { permissions: { mode: "edit_all", dcManuals: [chem] } };
    const lim = await call("PATCH", `${L}/members/${dcMember}/permissions`, limitBody, OWNER.token);
    check("9b. the owner limits the editor's VeritaDC editing to the Chemistry manual (200)", lim.s === 200, `${lim.s} ${JSON.stringify(lim.j)}`);
    const dcAudit = auditRows(DC_ED.id);
    check("9c. the change wrote the permissions audit row with before and after", dcAudit.length === 1 && JSON.parse(dcAudit[0].after_json).dcManuals?.[0] === chem && dcAudit[0].user_id === OWNER.id, JSON.stringify(dcAudit));

    // 10. Outside the manuals: refused on the routes a person actually uses.
    const notAllowed = (r: { s: number; j: any }) => r.s === 403 && r.j?.code === "MANUAL_NOT_ALLOWED";
    const upHem = await upload(DC_ED.token, { title: "Made-up new Hematology procedure", manual_id: String(hem) });
    const upNone = await upload(DC_ED.token, { title: "Made-up procedure with no manual" });
    const upChem = await upload(DC_ED.token, { title: "Made-up new Chemistry procedure", manual_id: String(chem) });
    const upSub = await upload(DC_ED.token, { title: "Made-up new analyzer procedure", manual_id: String(chemSub) });
    check("10a. a new document in Hematology is refused (403 MANUAL_NOT_ALLOWED, the chosen manual named)", notAllowed(upHem) && /Made-up Chemistry/.test(upHem.j?.error || ""), `${upHem.s} ${JSON.stringify(upHem.j)}`);
    check("10b. ... and one with no manual", notAllowed(upNone), `${upNone.s} ${JSON.stringify(upNone.j)}`);
    check("10c. a new document in Chemistry, and in its sub-manual, is made", upChem.s === 201 && upSub.s === 201, `${upChem.s} ${upSub.s} ${JSON.stringify(upSub.j)}`);
    const made2 = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM policy_documents WHERE title IN ('Made-up new Hematology procedure', 'Made-up procedure with no manual')").get() as any).n);
    check("10d. the refused uploads stored nothing", made2 === 0, String(made2));
    const ren = await call("PATCH", `${P}/documents/${hemDoc}`, { title: "Made-up renamed" }, DC_ED.token);
    const renIn = await call("PATCH", `${P}/documents/${chemDoc}`, { title: "Made-up Glucose procedure, revised title" }, DC_ED.token);
    const moveOut = await call("PATCH", `${P}/documents/${chemDoc}`, { manualId: hem }, DC_ED.token);
    check("10e. renaming a Hematology document is refused; a Chemistry one is renamed; moving it to Hematology is refused",
      notAllowed(ren) && renIn.s === 200 && notAllowed(moveOut), `${ren.s} ${renIn.s} ${moveOut.s}`);
    const ver = await upload(DC_ED.token, {}, `${P}/documents/${hemDoc}/versions`);
    const verIn = await upload(DC_ED.token, {}, `${P}/documents/${chemDoc}/versions`);
    check("10f. a new version of a Hematology document is refused; of a Chemistry one, made", notAllowed(ver) && verIn.s >= 200 && verIn.s < 300, `${ver.s} ${verIn.s} ${JSON.stringify(verIn.j).slice(0, 120)}`);
    const sub = await call("POST", `${P}/documents/${hemDoc}/submit`, {}, DC_ED.token);
    const arc = await call("POST", `${P}/documents/${hemDoc}/archive`, { reason: "Made-up" }, DC_ED.token);
    const appr = await call("POST", `${P}/documents/${hemDoc}/approve`, { typedSignature: "Made-up DcEditor", password: "Testpass123" }, DC_ED.token);
    check("10g. submitting, approving and retiring a Hematology document are refused", notAllowed(sub) && notAllowed(arc) && notAllowed(appr), `${sub.s} ${arc.s} ${appr.s}`);
    const newTop = await call("POST", `${P}/manuals`, { name: "Made-up new top manual" }, DC_ED.token);
    const newUnder = await call("POST", `${P}/manuals`, { name: "Made-up new Chemistry sub-manual", parentId: chem }, DC_ED.token);
    const renHem = await call("PUT", `${P}/manuals/${hem}`, { name: "Made-up Heme" }, DC_ED.token);
    const moveSub = await call("PUT", `${P}/manuals/${chemSub}`, { parentId: hem }, DC_ED.token);
    check("10h. a new top-level manual, renaming Hematology and moving a sub-manual under it are refused; a new Chemistry sub-manual is made",
      notAllowed(newTop) && notAllowed(renHem) && notAllowed(moveSub) && newUnder.s === 201, `${newTop.s} ${renHem.s} ${moveSub.s} ${newUnder.s}`);
    const rsLab = await call("POST", `${P}/read-sign`, { scope: "lab", everyone: true }, DC_ED.token);
    const rsHem = await call("POST", `${P}/read-sign`, { scope: "manual", id: hem, everyone: true }, DC_ED.token);
    const rsHemDoc = await call("POST", `${P}/read-sign`, { scope: "document", id: hemDoc, everyone: true }, DC_ED.token);
    const rsChem = await call("POST", `${P}/read-sign`, { scope: "manual", id: chem, everyone: true }, DC_ED.token);
    check("10i. read-and-sign for the whole lab, the Hematology manual or a Hematology document is refused; for Chemistry it is assigned",
      notAllowed(rsLab) && notAllowed(rsHem) && notAllowed(rsHemDoc) && rsChem.s === 201, `${rsLab.s} ${rsHem.s} ${rsHemDoc.s} ${rsChem.s}`);
    const ownerAssign = Number((await call("POST", `${P}/read-sign`, { scope: "manual", id: hem, everyone: true }, OWNER.token)).j.added ? (sqlite.prepare("SELECT id FROM policy_read_sign_assignments WHERE manual_id = ? AND removed_at IS NULL ORDER BY id DESC LIMIT 1").get(hem) as any)?.id : 0);
    const unassign = await call("DELETE", `${P}/read-sign/${ownerAssign}`, undefined, DC_ED.token);
    check("10j. taking off a Hematology read-and-sign assignment is refused", ownerAssign > 0 && notAllowed(unassign), `${ownerAssign} ${unassign.s}`);
    const wf = await call("POST", `${P}/workflows`, { name: "Made-up route" }, DC_ED.token);
    const settings = await call("PUT", `${P}/settings/email-notices`, { approvalEmails: false }, DC_ED.token);
    const iqcp = await call("POST", `${L}/iqcp/plans`, { name: "Made-up IQCP" }, DC_ED.token);
    check("10k. a change that covers the whole laboratory (an approval route, email notices, an IQCP plan) is refused", notAllowed(wf) && notAllowed(settings) && notAllowed(iqcp), `${wf.s} ${settings.s} ${iqcp.s}`);
    const bulk = await call("POST", `${P}/approvals/bulk`, { typedSignature: "Made-up DcEditor", password: "Testpass123", items: [{ documentId: hemDoc, versionId: 1, stepId: 1 }] }, DC_ED.token);
    check("10l. a bulk approval naming a Hematology document is refused", notAllowed(bulk), `${bulk.s} ${JSON.stringify(bulk.j)}`);

    // 11. Reads are as before, and the limit is only theirs.
    const readHem = await call("GET", `${P}/documents/${hemDoc}`, undefined, DC_ED.token);
    const list = await call("GET", `${P}/documents`, undefined, DC_ED.token);
    check("11a. the limited editor still reads Hematology documents and the whole list", readHem.s === 200 && list.s === 200 && (list.j.documents || []).some((d: any) => d.id === hemDoc), `${readHem.s} ${list.s}`);
    const otherEd = await call("PATCH", `${P}/documents/${hemDoc}`, { title: "Made-up CBC procedure, renamed by another editor" }, DC_ALL.token);
    const ownerEd = await call("PATCH", `${P}/documents/${hemDoc}`, { title: "Made-up CBC procedure" }, OWNER.token);
    check("11b. an editor with no limit, and the owner, still change a Hematology document", otherEd.s === 200 && ownerEd.s === 200, `${otherEd.s} ${ownerEd.s}`);

    // 12. Approving through My sign-offs is held to the same manuals.
    const route = Number((await call("POST", `${P}/workflows`, { name: "Made-up one-step route" }, OWNER.token)).j.id);
    const step = await call("POST", `${P}/workflows/${route}/steps`, { stepName: "Made-up review", requiredRole: "specific_user", specificUserId: DC_ED.id }, OWNER.token);
    const dcRoster = Number((await call("POST", `${L}/staff/employees`, { lastName: "DcEditor", firstName: "Made-up", highestComplexity: "M", performsTesting: true, hireDate: "2020-01-01" }, OWNER.token)).j.id);
    sqlite.prepare("UPDATE staff_employees SET login_user_id = ? WHERE id = ?").run(DC_ED.id, dcRoster);
    const submitted = await call("POST", `${P}/documents/${hemDoc}/submit`, { workflowId: route }, OWNER.token);
    check("12. setup: a one-step approval route naming the limited editor", route > 0 && step.s >= 200 && step.s < 300, `${route} ${step.s} ${JSON.stringify(step.j)}`);
    const queue = await call("GET", "/api/staff-portal-session/approvals", undefined, DC_ED.token, H1);
    const queued = (queue.j.approvals || []).find((a: any) => a.document_id === hemDoc);
    check("12a. setup: the submitted Hematology document waits for the limited editor in their My sign-offs",
      submitted.s === 200 && !!queued, `${submitted.s} ${JSON.stringify(submitted.j).slice(0, 160)} / ${queue.s} ${JSON.stringify(queue.j).slice(0, 200)}`);
    if (queued) {
      const viaPortal = await call("POST", `/api/staff-portal-session/approvals/${hemDoc}/approve`, { typed_signature: "Made-up DcEditor", password: "Testpass123", version_id: queued.version_id }, DC_ED.token, H1);
      const status = (sqlite.prepare("SELECT status FROM policy_documents WHERE id = ?").get(hemDoc) as any)?.status;
      check("12b. ... and approving it there is refused (403 MANUAL_NOT_ALLOWED); the document stays in review", notAllowed(viaPortal) && status === "in_review", `${viaPortal.s} ${JSON.stringify(viaPortal.j)} ${status}`);
    }

    // 13. Who may set it, and what it takes.
    const before13 = JSON.stringify(permsOf(dcSeat));
    const empty = await call("PATCH", `${L}/members/${dcMember}/permissions`, { permissions: { mode: "edit_all", dcManuals: [] } }, OWNER.token);
    const foreign = await call("PATCH", `${L}/members/${dcMember}/permissions`, { permissions: { mode: "edit_all", dcManuals: [999999] } }, OWNER.token);
    const noEdit = await call("PATCH", `${L}/members/${dcMember}/permissions`, { permissions: { mode: "custom", overrides: { veritapolicy: "view" }, dcManuals: [chem] } }, OWNER.token);
    const onAdmin = await call("PATCH", `${L}/members/${adminMember}/permissions`, { permissions: { mode: "edit_all", dcManuals: [chem] } }, ADMIN_M.token);
    const bySup = await call("PATCH", `${L}/members/${dcMember}/permissions`, { permissions: { mode: "edit_all" } }, SUPPORT.token);
    const byEd = await call("PATCH", `${L}/members/${dcMember}/permissions`, { permissions: { mode: "edit_all" } }, EDITOR.token);
    check("13a. no manual, another lab's manual and manuals without Edit on VeritaDC are refused (400); an admin can't set their own (403)",
      empty.s === 400 && empty.j?.code === "BAD_MANUALS" && foreign.s === 400 && foreign.j?.code === "BAD_MANUALS" && noEdit.s === 400 && noEdit.j?.code === "BAD_MANUALS" && onAdmin.s === 403 && onAdmin.j?.code === "OWN_MODULE_ACCESS",
      `${empty.s} ${foreign.s} ${noEdit.s} ${onAdmin.s} ${JSON.stringify(noEdit.j)}`);
    check("13b. Veritas support and an editor can't change it", bySup.s === 403 && byEd.s === 403, `${bySup.s} ${byEd.s}`);
    check("13c. nothing refused was stored", JSON.stringify(permsOf(dcSeat)) === before13, JSON.stringify(permsOf(dcSeat)));
    const meDc = await call("GET", `${L}/members`, undefined, OWNER.token);
    check("13d. the Members page reads the limit back", JSON.stringify((meDc.j.members as any[]).find((m) => m.user_id === DC_ED.id)?.seat_permissions?.dcManuals) === JSON.stringify([chem]));
    const myLimit = ((await call("GET", "/api/labs/me", undefined, DC_ED.token)).j as any[]).find((m) => m.labId === labId)?.dcManualLimit;
    const ownerLimit = ((await call("GET", "/api/labs/me", undefined, OWNER.token)).j as any[]).find((m) => m.labId === labId)?.dcManualLimit;
    check("13e. GET /api/labs/me gives the VeritaDC screens the manuals the editor may change (sub-manuals included); null for the owner",
      Array.isArray(myLimit) && myLimit.includes(chem) && myLimit.includes(chemSub) && !myLimit.includes(hem) && ownerLimit === null, JSON.stringify({ myLimit, ownerLimit }));

    // 14. The sweep: every VeritaDC write that needs edit, aimed outside the chosen manuals, is refused.
    const fill = (p: string) => p.replace(":labId", String(labId))
      .replace(/\/documents\/:id/, `/documents/${hemDoc2}`).replace(/\/masters\/:id/, `/masters/${hemDoc2}`)
      .replace(/\/manuals\/:(id|manualId)/, `/manuals/${hem}`).replace(":assignmentId", String(ownerAssign)).replace(/:[A-Za-z_]+/g, "999999");
    const editWrites: string[] = [];
    for (const layer of stack) {
      if (!layer.route || typeof layer.route.path !== "string") continue;
      const p: string = layer.route.path;
      if (!/^\/api\/labs\/:labId\/(veritapolicy|iqcp)\//.test(p)) continue;
      if (!layer.route.stack.some((s: any) => String(s.handle).includes("moduleEditChecked"))) continue;
      for (const m of Object.keys(layer.route.methods)) if (!["get", "head"].includes(m)) editWrites.push(`${m.toUpperCase()} ${p}`);
    }
    const outsideBody = { name: "Made-up", title: "Made-up", parentId: hem, manualId: hem, scope: "manual", id: hem, everyone: true, items: [{ documentId: hemDoc2, versionId: 1, stepId: 1 }] };
    const leaked: string[] = [];
    for (const key of editWrites) {
      const [method, path] = key.split(" ");
      const r = path.endsWith("/veritapolicy/documents") && method === "POST"
        ? await upload(DC_ED.token, { manual_id: String(hem) }, fill(path).replace(`/api/labs/${labId}`, L))
        : await call(method, fill(path), outsideBody, DC_ED.token);
      if (!notAllowed(r)) leaked.push(`${key} -> ${r.s} ${r.j?.code || ""}`);
    }
    check(`14a. every VeritaDC write that needs edit (${editWrites.length} routes: documents, versions, manuals, approvals, read-and-sign, settings) is refused outside the chosen manuals`,
      leaked.length === 0 && editWrites.length > 60, leaked.slice(0, 10).join(" | "));

    // 15. The shared rules.
    check("15a. seatManualLimit reads only a list on the mode shape; nothing stored means every manual",
      JSON.stringify(dcl.seatManualLimit({ mode: "edit_all", dcManuals: [3, 3, "4", -1] })) === "[3,4]" && dcl.seatManualLimit({ mode: "edit_all" }) === null
      && dcl.seatManualLimit({ veritapolicy: "edit", dcManuals: [3] }) === null && dcl.seatManualLimit(null) === null && dcl.seatManualLimit("{bad") === null);
    const under = dcl.manualsUnder([{ id: 1, parent_id: null }, { id: 2, parent_id: 1 }, { id: 3, parent_id: 2 }, { id: 4, parent_id: null }], [1]);
    check("15b. a chosen manual brings every sub-manual under it, and nothing beside it", [...under].sort().join(",") === "1,2,3", [...under].join(","));

    // ══ Part 3: laboratory role names, a label only ══
    const VIEWER = await register("Viewer");
    const viewerMember = member(labId, VIEWER.id); seat(OWNER.id, labId, VIEWER, "active", { mode: "view_all" });
    const editorMember = Number((sqlite.prepare("SELECT id FROM lab_members WHERE lab_id = ? AND user_id = ?").get(labId, EDITOR.id) as any).id);
    const roleNameOf = (mid: number) => (sqlite.prepare("SELECT role_name FROM lab_members WHERE id = ?").get(mid) as any)?.role_name ?? null;
    const roleAudit = (uid: number) => sqlite.prepare("SELECT before_json, after_json, user_id FROM audit_log WHERE entity_type = 'lab_member.role_name' AND entity_id = ? ORDER BY id").all(String(uid)) as any[];
    const setRole = (mid: number, roleName: unknown, token: string) => call("PATCH", `${L}/members/${mid}/role-name`, { roleName }, token);
    // What each person can do, asked the same way before and after role names are given.
    const rights = async () => {
      const meV = ((await call("GET", "/api/labs/me", undefined, VIEWER.token)).j as any[]).find((m) => m.labId === labId);
      return JSON.stringify({
        viewerWrite: (await call("POST", `${L}/veritascan/scans`, { name: "Made-up viewer scan" }, VIEWER.token)).s,
        viewerRead: (await call("GET", `${L}/veritascan/scans`, undefined, VIEWER.token)).s,
        viewerManage: (await call("PATCH", `${L}/members/${editorMember}/name`, { name: "Made-up Editor" }, VIEWER.token)).s,
        viewerMe: { role: meV?.role, seatType: meV?.seatType, hidden: meV?.hiddenModules },
        editorWrite: (await call("POST", `${L}/veritascan/scans`, { name: "Made-up editor scan" }, EDITOR.token)).s,
        editorManage: (await call("PATCH", `${L}/members/${viewerMember}/name`, { name: "Made-up Viewer" }, EDITOR.token)).s,
        hiderMap: (await call("GET", `${L}/veritamap/maps/${mapId}`, undefined, HIDER.token)).j?.code ?? "",
        dcUpload: (await upload(DC_ED.token, { title: "Made-up role check", manual_id: String(hem) })).j?.code ?? "",
      });
    };
    const rightsBefore = await rights();
    const g1 = await setRole(viewerMember, "Laboratory Director", OWNER.token);
    const g2 = await setRole(editorMember, "Quality Manager", OWNER.token);
    const g3 = await setRole(hiderMember, "Section Lead", OWNER.token);
    const g4 = await setRole(dcMember, "Owner", OWNER.token);
    check("16a. the owner gives four people role names, the powerful-sounding ones included (200)",
      [g1, g2, g3, g4].every((r) => r.s === 200) && roleNameOf(viewerMember) === "Laboratory Director" && roleNameOf(editorMember) === "Quality Manager", [g1, g2, g3, g4].map((r) => `${r.s} ${JSON.stringify(r.j)}`).join(" | "));
    const rightsAfter = await rights();
    check("16b. a role name never changes a right: every answer is the same as before, read only stays read only, hidden stays hidden, a manual limit stays", rightsAfter === rightsBefore, `${rightsBefore} vs ${rightsAfter}`);
    const roleCol = (sqlite.prepare("SELECT role FROM lab_members WHERE id = ?").get(viewerMember) as any)?.role;
    check("16c. the person's role stays staff; nothing but the label changed", roleCol === "staff" && JSON.parse(rightsAfter).viewerMe.role === "staff", String(roleCol));
    const ra = roleAudit(EDITOR.id);
    check("16d. each change wrote an audit row: who, the person, before and after",
      ra.length === 1 && ra[0].user_id === OWNER.id && JSON.parse(ra[0].before_json).role_name === null && JSON.parse(ra[0].after_json).role_name === "Quality Manager", JSON.stringify(ra));
    const memR = await call("GET", `${L}/members`, undefined, PEER.token);
    check("16e. the Members list shows each person's role name beside their role",
      (memR.j.members as any[]).some((m) => m.user_id === EDITOR.id && m.role_name === "Quality Manager" && m.role === "staff"), JSON.stringify((memR.j.members as any[]).map((m) => [m.user_id, m.role, m.role_name])));

    // 17. Who may give one, and what it takes.
    const byEd17 = await setRole(viewerMember, "Made-up", EDITOR.token);
    const byOther17 = await setRole(viewerMember, "Made-up", OWNER2.token);
    const bySup17 = await setRole(viewerMember, "Made-up", SUPPORT.token);
    check("17a. an editor, another lab's owner and Veritas support can't (403; support VLS_SUPPORT_CANNOT_SIGN)",
      byEd17.s === 403 && byOther17.s === 403 && bySup17.s === 403 && bySup17.j?.code === "VLS_SUPPORT_CANNOT_SIGN", `${byEd17.s} ${byOther17.s} ${bySup17.s} ${JSON.stringify(bySup17.j)}`);
    const byAdmin17 = await setRole(viewerMember, "Bench Lead", ADMIN_M.token);
    check("17b. a lab admin can (the same people who manage members)", byAdmin17.s === 200 && roleNameOf(viewerMember) === "Bench Lead", `${byAdmin17.s}`);
    const tooLong = await setRole(viewerMember, "x".repeat(61), OWNER.token);
    const notText = await setRole(viewerMember, 42, OWNER.token);
    check("17c. more than 60 characters, or not text, is refused (400 BAD_ROLE_NAME) and nothing changes",
      tooLong.s === 400 && tooLong.j?.code === "BAD_ROLE_NAME" && notText.s === 400 && roleNameOf(viewerMember) === "Bench Lead", `${tooLong.s} ${notText.s}`);
    const cleared = await setRole(viewerMember, "   ", OWNER.token);
    check("17d. a blank role name clears it", cleared.s === 200 && roleNameOf(viewerMember) === null, `${cleared.s} ${roleNameOf(viewerMember)}`);
    const wrongLab = await call("PATCH", `${L2}/members/${viewerMember}/role-name`, { roleName: "Made-up" }, OWNER2.token);
    check("17e. a member of another lab can't be named through that lab's route (404)", wrongLab.s === 404, String(wrongLab.s));

    // 18. Reports: the access report names the role.
    await call("GET", `${L}/veritamap/maps/${mapId}`, undefined, EDITOR.token);
    const rep = await call("GET", `${L}/access-report?days=1&userId=${EDITOR.id}`, undefined, OWNER.token);
    check("18a. the access report's rows carry the person's role name", rep.s === 200 && (rep.j.rows as any[]).length > 0 && (rep.j.rows as any[]).every((r) => r.roleName === "Quality Manager"), `${rep.s} ${JSON.stringify(rep.j.rows?.[0])}`);
    const xr = await fetch(`${base}${L}/access-report.xlsx?days=1&userId=${EDITOR.id}`, { headers: { Authorization: `Bearer ${OWNER.token}` } });
    const { default: ExcelJS } = await import("exceljs");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await xr.arrayBuffer()) as any);
    const log = wb.getWorksheet("Access Log");
    const header = (log?.getRow(1).values as any[] || []).map(String);
    const roleCol18 = header.indexOf("Role name");
    check("18b. the downloaded access report has a Role name column holding it", xr.status === 200 && roleCol18 > 0 && String(log?.getRow(2).getCell(roleCol18).value) === "Quality Manager", `${xr.status} ${JSON.stringify(header)}`);
  } finally {
    server.close();
  }
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
