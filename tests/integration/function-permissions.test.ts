// tests/integration/function-permissions.test.ts
//
// B24 (2026-12-03): three switches per editing seat across every module, below the module's View, Edit or Hidden (B17):
// Export and download records, Import from files, and Delete, retire or void records (shared/functionPermissions.ts,
// server/functionPermissions.ts). All on by default; the lab's owner or an admin turns one off on the Members page, saved
// through PATCH /api/labs/:labId/members/:memberId/permissions (its existing audit row). labScopeMiddleware judges every
// /api/labs/:labId route and authMiddleware every other one, by the route Express matched (routeFunction); a refusal is 403
// with EXPORT_NOT_ALLOWED, IMPORT_NOT_ALLOWED or DELETE_NOT_ALLOWED and the X-Function-Refused header.
// Boots the real routes on a fresh database with made-up users and labs only. Sections:
//   1. defaults: every seat behaves as before (the old gap: an editor exports, imports and deletes and nothing could stop it);
//      nothing on the qualified signing list is one of these functions, so a director's or designee's signing is unchanged
//   2. export off (audit row): refused in VeritaStaff and VeritaMap, on an older route, the study PDF and My Studies export;
//      import, delete, reads and edits still work; the owner, an admin and a peer still export; the same person in another lab
//      is not limited
//   3. import off: refused in VeritaCheck (mapping, a study save carrying a file import, nothing saved), VeritaStaff and VeritaQC;
//      a save without an import goes through; export and delete work again
//   4. delete off: refused in VeritaMap (lab route and older route) and VeritaMaintain (a retire by the body); a rename of the
//      same unit goes through; export and import work
//   5. who may change it: an editor, Veritas support and another lab's owner (404) can't; an admin can; never off for an
//      admin, a view-only seat or a Staff login; bad values refused; nothing stored by a refusal; a save without the switches
//      (the Members page's modules, Account Settings) keeps them; all on takes the key away
//   6. never limited: someone who manages the lab (stored values ignored), Veritas support; a view-only seat and a Staff login
//      keep today's rules
//   7. the sweep: reads Express's routes; every route whose path words say export, import or delete is guarded or listed with
//      its reason; every guarded route is refused for someone with all three off and never for someone with none; the sweep
//      catches an unguarded route
// Run: rm -f <db> && DB_PATH=<db> JWT_SECRET=test-jwt-secret ADMIN_SECRET=test-admin-secret STRIPE_SECRET_KEY=sk_test_dummy STRIPE_WEBHOOK_SECRET=whsec_dummy npx tsx tests/integration/function-permissions.test.ts
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

// The sweep's own words, wider than the server's rule, so a route the rule misses has to be listed with a reason.
const EXPORT_WORDS = /export|download|xlsx|excel|csv|pdf|docx|zip|print|bundle|template|transcript|cms209|report|labels/i;
const IMPORT_WORDS = /import|upload|bulk|ingest/i;
const DELETE_WORDS = /archive|retire|void|remove|delete|withdraw|deactivate|discontinue|purge|dispose|revoke|trash|discard|destroy/i;

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const fp = await import("../../shared/functionPermissions");
  const { QUALIFIED_SIGNING_ROUTES } = await import("../../server/qualifiedSigning");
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
    const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000) });
    const h = r.headers.get("x-function-refused");
    const type = r.headers.get("content-type") || "";
    let j: any = {};
    if (type.includes("json")) { try { j = await r.json(); } catch { /* empty */ } } else { await r.arrayBuffer().catch(() => null); }
    return { s: r.status, j, h, type };
  };
  const register = async (tag: string) => {
    const email = `b24-${tag.toLowerCase()}-${stamp}@example.test`;
    const reg = await (await fetch(base + "/api/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "Testpass123", name: `Made-up ${tag}`, hipaa_acknowledged: true }) })).json();
    const id = Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email) as any)?.id);
    return { email, id, token: reg.token as string };
  };
  const provision = async (email: string, labName: string) => Number((await (await fetch(base + "/api/admin/provision-demo-lab", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, ownerEmail: email, labName, plan: "hospital" }) })).json()).labId);
  const member = (lab: number, userId: number, role = "staff") => Number(sqlite.prepare(
    `INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, '{}', 'active', 0, ?, ?, ?)`
  ).run(lab, userId, role, now, now, now).lastInsertRowid);
  const seat = (ownerId: number, lab: number, u: { id: number; email: string }, type: string, perms: unknown, rosterId: number | null = null) => Number(sqlite.prepare(
    `INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`
  ).run(ownerId, u.email, u.id, now, now, JSON.stringify(perms), `b24-${u.email}-${type}-${lab}`, lab, type, rosterId).lastInsertRowid);
  const permsOf = (seatId: number) => JSON.parse((sqlite.prepare("SELECT permissions FROM user_seats WHERE id = ?").get(seatId) as any)?.permissions || "null");
  const auditRows = (userId: number) => sqlite.prepare("SELECT before_json, after_json, user_id FROM audit_log WHERE entity_type = 'lab_member.permissions' AND entity_id = ? ORDER BY id").all(String(userId)) as any[];
  const CODES = Object.values(fp.FUNCTION_CODES);
  const refused = (r: { s: number; j: any; h: string | null }, fn: "export" | "import" | "delete") =>
    r.s === 403 && r.j?.code === fp.FUNCTION_CODES[fn] && r.j?.error === fp.functionRefusedMessage(fn) && r.j?.function === fn && r.h === fn;
  const notRefused = (r: { j: any; h: string | null }) => !CODES.includes(r.j?.code) && !r.h;
  const show = (r: { s: number; j: any }) => `${r.s} ${JSON.stringify(r.j).slice(0, 140)}`;

  try {
    const OWNER = await register("Owner"), OWNER2 = await register("OtherOwner");
    const EDITOR = await register("Editor"), PEER = await register("Peer"), ADMIN_M = await register("LabAdmin");
    const STAFF = await register("StaffLogin"), VIEWER = await register("ViewOnly"), SUPPORT = await register("Support"), ALLOFF = await register("AllOff");
    const labId = await provision(OWNER.email, "Made-up Functions Lab");
    const lab2 = await provision(OWNER2.email, "Made-up Second Lab");
    const L = `/api/labs/${labId}`, L2 = `/api/labs/${lab2}`;
    const H1 = { "X-Active-Lab-Id": String(labId) }, H2 = { "X-Active-Lab-Id": String(lab2) };
    sqlite.prepare("UPDATE users SET plan = 'hospital', seat_count = 40 WHERE id IN (?, ?)").run(OWNER.id, OWNER2.id);
    await call("POST", "/api/admin/vls-support/user", { secret: ADMIN, email: SUPPORT.email, enabled: true }, null);

    await call("POST", `${L}/staff/lab`, { labName: "Made-up Functions Lab", cliaNumber: "11D7654392", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, OWNER.token);
    await call("POST", `${L2}/staff/lab`, { labName: "Made-up Second Lab", cliaNumber: "11D7654393", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, OWNER2.token);
    const staffRoster = Number((await call("POST", `${L}/staff/employees`, { lastName: "Login", firstName: "Made-up", highestComplexity: "M", performsTesting: true, hireDate: "2020-01-01" }, OWNER.token)).j.id);

    const editorMember = member(labId, EDITOR.id); const editorSeat = seat(OWNER.id, labId, EDITOR, "active", { mode: "edit_all" });
    const peerMember = member(labId, PEER.id); seat(OWNER.id, labId, PEER, "active", { mode: "edit_all" });
    const adminMember = member(labId, ADMIN_M.id, "admin"); const adminSeat = seat(OWNER.id, labId, ADMIN_M, "active", { mode: "edit_all" });
    const staffMember = member(labId, STAFF.id); const staffSeat = seat(OWNER.id, labId, STAFF, "staff_portal", { mode: "view_all" }, staffRoster);
    const viewerMember = member(labId, VIEWER.id); const viewerSeat = seat(OWNER.id, labId, VIEWER, "view_only", { mode: "view_all" });
    const allOffMember = member(labId, ALLOFF.id); seat(OWNER.id, labId, ALLOFF, "active", { mode: "edit_all" });
    member(lab2, EDITOR.id); seat(OWNER2.id, lab2, EDITOR, "active", { mode: "edit_all" });
    check("setup: two made-up labs; an editor (also in the second lab), a peer, an admin, a Staff login, a view-only seat, support",
      labId > 0 && lab2 > 0 && staffRoster > 0 && editorSeat > 0 && adminSeat > 0 && staffSeat > 0 && viewerSeat > 0);

    const mkMap = async (path: string, name: string, token: string) => Number((await call("POST", `${path}/veritamap/maps`, { name }, token)).j.id);
    const mapA = await mkMap(L, "Made-up Chemistry Map", OWNER.token), mapB = await mkMap(L, "Made-up Spare Map", OWNER.token);
    const mapC = await mkMap(L, "Made-up Old Map", OWNER.token), mapL2 = await mkMap(L2, "Made-up Second Lab Map", OWNER2.token);
    const unit = await call("POST", `${L}/temp-logs/units`, { name: "Made-up Reagent Fridge", min_value: 2, max_value: 8 }, OWNER.token);
    const unitId = Number(unit.j?.id);
    check("setup: maps in each lab and a temperature log unit", mapA > 0 && mapB > 0 && mapC > 0 && mapL2 > 0 && unitId > 0, `${mapA} ${mapB} ${mapC} ${mapL2} ${show(unit)}`);
    const mapExists = (id: number) => !!sqlite.prepare("SELECT 1 FROM veritamap_maps WHERE id = ?").get(id);
    const unitActive = () => Number((sqlite.prepare("SELECT active FROM temp_log_units WHERE id = ?").get(unitId) as any)?.active);
    const setFns = (memberId: number, functions: unknown, token = OWNER.token, mode = "edit_all") => call("PATCH", `${L}/members/${memberId}/permissions`, { permissions: { mode, functions } }, token);
    const labsMe = async (token: string, lab: number) => ((await call("GET", "/api/labs/me", undefined, token)).j as any[]).find((m) => m.labId === lab);

    // The calls each section makes as the editor.
    const staffExport = () => call("GET", `${L}/staff/employees/export.xlsx`, undefined, EDITOR.token);
    const mapExcel = () => call("POST", `${L}/veritamap/maps/${mapA}/excel`, {}, EDITOR.token);
    const oldMapExcel = () => call("POST", `/api/veritamap/maps/${mapA}/excel`, {}, EDITOR.token, H1);
    const studyPdf = () => call("POST", "/api/generate-pdf", { study: { testName: "Made-up Sodium", studyType: "precision", instrument: "Made-up Analyzer", analyst: "IT", date: "2026-12-01", dataPoints: "[]", instruments: "[]" }, results: { summary: "made-up" } }, EDITOR.token, H1);
    const myStudies = () => call("GET", "/api/my-studies/export", undefined, EDITOR.token, H1);
    const importMapping = () => call("PUT", `${L}/veritacheck/import-mappings/precision`, { mapping: { value: "Value" } }, EDITOR.token);
    const staffBulk = () => call("POST", `${L}/staff/employees/bulk-preview`, {}, EDITOR.token);
    const qcPreview = () => call("POST", `${L}/qc/file-imports/preview`, {}, EDITOR.token);
    const claim = { fileName: "made-up-precision.csv", importKind: "precision", rowsRead: 3, rowsImported: 3, rowsLeftOut: 0 };
    const studyDraft = (testName: string, withImport: boolean) => call("POST", `${L}/studies`, { testName, studyType: "precision", status: "draft", ...(withImport ? { fileImports: [claim] } : {}) }, EDITOR.token);
    const studyCount = (testName: string) => Number((sqlite.prepare("SELECT COUNT(*) AS n FROM studies WHERE test_name = ?").get(testName) as any).n);

    // ── 1. Defaults ──
    const seatsWithFns = Number((sqlite.prepare(`SELECT COUNT(*) AS n FROM user_seats WHERE permissions LIKE '%"functions"%'`).get() as any).n);
    const meAll = await Promise.all([EDITOR, PEER, STAFF, VIEWER].map((u) => labsMe(u.token, labId)));
    check("1a. no seat on file holds the switches, and GET /api/labs/me gives an empty functionsOff to every seat",
      seatsWithFns === 0 && meAll.every((m) => Array.isArray(m?.functionsOff) && m.functionsOff.length === 0), `${seatsWithFns} ${JSON.stringify(meAll.map((m) => m?.functionsOff))}`);
    const gapExport = await staffExport(), gapImport = await importMapping(), gapDelete = await call("DELETE", `${L}/veritamap/maps/${mapB}`, undefined, EDITOR.token);
    check("1b. the old gap: an editor downloads the staff list, saves an import mapping and deletes a map, and nothing could stop that",
      gapExport.s === 200 && gapExport.type.includes("spreadsheetml") && gapImport.s === 200 && gapDelete.s === 200 && !mapExists(mapB),
      `${show(gapExport)} / ${show(gapImport)} / ${show(gapDelete)}`);
    const signing = QUALIFIED_SIGNING_ROUTES.filter((p) => fp.routeFunction(p, "POST") !== null);
    check("1c. no route a director or designee signs through is an export, import or delete (signing unchanged)", signing.length === 0, signing.join(", "));

    // ── 2. Export off ──
    const off1 = await setFns(editorMember, { export: false, import: true, delete: true });
    check("2a. the owner turns export off for the editor (200); stored as functions { export: false } on the seat in this lab",
      off1.s === 200 && JSON.stringify(permsOf(editorSeat)) === JSON.stringify({ mode: "edit_all", functions: { export: false } }), `${show(off1)} ${JSON.stringify(permsOf(editorSeat))}`);
    const audit1 = auditRows(EDITOR.id);
    check("2b. the change wrote the existing permissions audit row: who, before and after",
      audit1.length === 1 && audit1[0].user_id === OWNER.id && !JSON.parse(audit1[0].before_json).functions && JSON.parse(audit1[0].after_json).functions?.export === false, JSON.stringify(audit1));
    const ex = [await staffExport(), await mapExcel(), await oldMapExcel(), await studyPdf(), await myStudies()];
    check("2c. export is refused in VeritaStaff (staff list) and VeritaMap (map workbook), on the older map route, the study PDF and My Studies export (403 EXPORT_NOT_ALLOWED, plain words, header)",
      ex.every((r) => refused(r, "export")), ex.map(show).join(" | "));
    const stillImport = await importMapping(), stillDelete = await call("DELETE", `${L}/veritamap/maps/${mapC}`, undefined, EDITOR.token);
    const read = await call("GET", `${L}/veritamap/maps/${mapA}`, undefined, EDITOR.token);
    const edit = await call("POST", `${L}/veritamap/maps`, { name: "Made-up Editor Map" }, EDITOR.token);
    check("2d. the editor still imports, deletes, reads and edits", stillImport.s === 200 && stillDelete.s === 200 && read.s === 200 && edit.s === 200,
      `${show(stillImport)} / ${show(stillDelete)} / ${show(read)} / ${show(edit)}`);
    const others = [await call("GET", `${L}/staff/employees/export.xlsx`, undefined, OWNER.token), await call("GET", `${L}/staff/employees/export.xlsx`, undefined, ADMIN_M.token), await call("GET", `${L}/staff/employees/export.xlsx`, undefined, PEER.token)];
    check("2e. the owner, an admin and a peer in the same lab still download the staff list", others.every((r) => r.s === 200), others.map(show).join(" | "));
    const inLab2 = await call("GET", `${L2}/staff/employees/export.xlsx`, undefined, EDITOR.token);
    const oldLab2 = await call("POST", `/api/veritamap/maps/${mapL2}/excel`, {}, EDITOR.token, H2);
    check("2f. the same editor in the other lab is not limited (lab route and older route working there)", inLab2.s === 200 && notRefused(oldLab2), `${show(inLab2)} / ${show(oldLab2)}`);
    const me2 = await labsMe(EDITOR.token, labId), me2b = await labsMe(EDITOR.token, lab2);
    check("2g. GET /api/labs/me tells the screens: export off in this lab, nothing off in the other", JSON.stringify(me2?.functionsOff) === '["export"]' && JSON.stringify(me2b?.functionsOff) === "[]",
      `${JSON.stringify(me2?.functionsOff)} ${JSON.stringify(me2b?.functionsOff)}`);

    // ── 3. Import off ──
    const off2 = await setFns(editorMember, { export: true, import: false, delete: true });
    check("3a. the owner turns export back on and import off (200)", off2.s === 200 && JSON.stringify(permsOf(editorSeat).functions) === '{"import":false}', `${show(off2)} ${JSON.stringify(permsOf(editorSeat))}`);
    const im = [await importMapping(), await staffBulk(), await qcPreview()];
    const savedWith = await studyDraft("Made-up imported draft", true);
    check("3b. import is refused in VeritaCheck (import mapping), VeritaStaff (roster import) and VeritaQC (file import), and a study save carrying a file import, with nothing saved",
      im.every((r) => refused(r, "import")) && refused(savedWith, "import") && studyCount("Made-up imported draft") === 0, `${im.map(show).join(" | ")} / ${show(savedWith)}`);
    const savedWithout = await studyDraft("Made-up typed draft", false);
    check("3c. the same save without a file import goes through", savedWithout.s === 200 && studyCount("Made-up typed draft") === 1, show(savedWithout));
    const ex3 = await staffExport(), del3 = await call("PUT", `${L}/temp-logs/units/${unitId}`, { name: "Made-up Reagent Fridge A" }, EDITOR.token);
    check("3d. export works again, and edits go through", ex3.s === 200 && del3.s === 200, `${show(ex3)} / ${show(del3)}`);

    // ── 4. Delete off ──
    const off3 = await setFns(editorMember, { export: true, import: true, delete: false });
    const mapD = await mkMap(L, "Made-up Map To Keep", OWNER.token);
    const dl = [await call("DELETE", `${L}/veritamap/maps/${mapD}`, undefined, EDITOR.token), await call("DELETE", `/api/veritamap/maps/${mapD}`, undefined, EDITOR.token, H1),
      await call("PUT", `${L}/temp-logs/units/${unitId}`, { active: false }, EDITOR.token)];
    check("4a. delete is refused in VeritaMap (lab route and older route) and VeritaMaintain (retiring a temperature log unit); the map and the unit stay",
      off3.s === 200 && dl.every((r) => refused(r, "delete")) && mapExists(mapD) && unitActive() === 1, `${show(off3)} / ${dl.map(show).join(" | ")} / ${mapExists(mapD)} ${unitActive()}`);
    const rename = await call("PUT", `${L}/temp-logs/units/${unitId}`, { name: "Made-up Reagent Fridge B" }, EDITOR.token);
    check("4b. a rename of the same unit goes through (only a retiring body is a delete)", rename.s === 200, show(rename));
    const ex4 = await staffExport(), im4 = await importMapping();
    check("4c. export and import work", ex4.s === 200 && im4.s === 200, `${show(ex4)} / ${show(im4)}`);
    const delPeer = await call("DELETE", `${L}/veritamap/maps/${mapD}`, undefined, PEER.token);
    check("4d. a peer still deletes", delPeer.s === 200 && !mapExists(mapD), show(delPeer));

    // ── 5. Who may change it ──
    const before5 = JSON.stringify(permsOf(editorSeat));
    const byPeer = await setFns(editorMember, { delete: true }, PEER.token);
    const bySupport = await setFns(editorMember, { delete: true }, SUPPORT.token);
    const byOther = await call("PATCH", `${L2}/members/${editorMember}/permissions`, { permissions: { mode: "edit_all", functions: { delete: true } } }, OWNER2.token);
    check("5a. an editor (403), Veritas support (403) and another lab's owner through their own lab (404) can't change the switches; nothing stored",
      byPeer.s === 403 && bySupport.s === 403 && byOther.s === 404 && JSON.stringify(permsOf(editorSeat)) === before5, `${show(byPeer)} / ${show(bySupport)} / ${show(byOther)}`);
    const byAdmin = await setFns(editorMember, { export: true, import: true, delete: false }, ADMIN_M.token);
    check("5b. an admin can (200)", byAdmin.s === 200, show(byAdmin));
    const onAdmin = await setFns(adminMember, { export: false }, ADMIN_M.token);
    const onOwner = await setFns(Number((sqlite.prepare("SELECT id FROM lab_members WHERE lab_id = ? AND user_id = ?").get(labId, OWNER.id) as any)?.id), { export: false }, ADMIN_M.token);
    const onViewer = await setFns(viewerMember, { export: false }, OWNER.token, "view_all");
    const onStaff = await setFns(staffMember, { export: false }, OWNER.token, "view_all");
    check("5c. an admin can't turn off their own (403 OWN_MODULE_ACCESS) nor the owner's (403 OWNER_NEVER_LIMITED), nor on a view-only seat or a Staff login (400 FUNCTIONS_WRITER_SEAT_ONLY); nothing stored",
      onAdmin.s === 403 && onAdmin.j?.code === "OWN_MODULE_ACCESS" && onOwner.s === 403 && onOwner.j?.code === "OWNER_NEVER_LIMITED" && onViewer.s === 400 && onViewer.j?.code === fp.FUNCTIONS_WRITER_SEAT_ONLY
      && onStaff.s === 400 && onStaff.j?.code === fp.FUNCTIONS_WRITER_SEAT_ONLY && !permsOf(adminSeat).functions && !permsOf(viewerSeat).functions && !permsOf(staffSeat).functions,
      `${show(onAdmin)} / ${show(onOwner)} / ${show(onViewer)} / ${show(onStaff)}`);
    const bad = [await setFns(editorMember, { print: false }), await setFns(editorMember, { export: "off" }), await setFns(editorMember, ["export"]),
      await call("PATCH", `${L}/members/${editorMember}/permissions`, { permissions: { veritamap: "edit", functions: { export: false } } }, OWNER.token)];
    check("5d. an unknown switch, a value that isn't on or off, a list (400 BAD_FUNCTION_SETTING), and switches on a legacy flat map (400, its module check first) are refused; nothing stored",
      bad.slice(0, 3).every((r) => r.s === 400 && r.j?.code === fp.BAD_FUNCTION_SETTING) && bad[3].s === 400 && ["BAD_FUNCTION_SETTING", "BAD_MODULE_SETTING"].includes(bad[3].j?.code)
      && JSON.stringify(permsOf(editorSeat).functions) === '{"delete":false}', bad.map(show).join(" | "));
    const modulesOnly = await call("PATCH", `${L}/members/${editorMember}/permissions`, { permissions: { mode: "edit_all", overrides: { veritapt: "hidden" } } }, OWNER.token);
    const keptA = permsOf(editorSeat);
    const acct = await call("PATCH", `/api/account/seats/${editorSeat}/permissions`, { permissions: { mode: "view_all" } }, OWNER.token);
    const keptB = permsOf(editorSeat);
    check("5e. a save that doesn't name the switches keeps them: the Members page's module settings, and Account Settings",
      modulesOnly.s === 200 && keptA.overrides?.veritapt === "hidden" && keptA.functions?.delete === false && acct.s === 200 && keptB.mode === "view_all" && keptB.functions?.delete === false,
      `${show(modulesOnly)} ${JSON.stringify(keptA)} / ${show(acct)} ${JSON.stringify(keptB)}`);
    const allOn = await setFns(editorMember, { export: true, import: true, delete: true });
    check("5f. all three on takes the key away: the seat reads exactly as before", allOn.s === 200 && permsOf(editorSeat).functions === undefined && JSON.stringify((await labsMe(EDITOR.token, labId))?.functionsOff) === "[]",
      `${show(allOn)} ${JSON.stringify(permsOf(editorSeat))}`);

    // ── 6. Never limited ──
    const adminStored = { mode: "edit_all", functions: { export: false, import: false, delete: false } };
    sqlite.prepare("UPDATE user_seats SET permissions = ? WHERE id = ?").run(JSON.stringify(adminStored), adminSeat);
    const adminEx = await call("GET", `${L}/staff/employees/export.xlsx`, undefined, ADMIN_M.token);
    const adminMe = await labsMe(ADMIN_M.token, labId);
    check("6a. someone who manages the lab is never limited: switches stored on an admin's seat (from before a promotion) are ignored",
      adminEx.s === 200 && JSON.stringify(adminMe?.functionsOff) === "[]", `${show(adminEx)} ${JSON.stringify(adminMe?.functionsOff)}`);
    const supEx = await call("GET", `${L}/staff/employees/export.xlsx`, undefined, SUPPORT.token);
    check("6b. Veritas support follows its existing rule: it downloads as an admin does, and it can't change the switches (5a)", supEx.s === 200, show(supEx));
    const viewEx = await call("GET", `${L}/staff/employees/export.xlsx`, undefined, VIEWER.token);
    const viewDel = await call("DELETE", `${L}/veritamap/maps/${mapA}`, undefined, VIEWER.token);
    check("6c. a view-only seat keeps today's rules: it downloads the staff list and is refused a delete as view-only, not by a switch",
      viewEx.s === 200 && viewDel.s === 403 && viewDel.j?.error === "view_only_seat" && notRefused(viewDel), `${show(viewEx)} / ${show(viewDel)}`);
    const staffEx = await call("GET", `${L}/staff/employees/export.xlsx`, undefined, STAFF.token);
    const staffOwn = await call("GET", `/api/staff-portal-session/competencies?employee_id=${staffRoster}`, undefined, STAFF.token, H1);
    check("6d. a Staff login keeps today's rules: refused the staff list as before (not by a switch), its own records under My sign-offs open",
      staffEx.s === 403 && notRefused(staffEx) && staffOwn.s === 200, `${show(staffEx)} / ${show(staffOwn)}`);

    // ── 7. The sweep ──
    type Route = { method: string; path: string; names: string[]; source: string };
    const readRoutes = (): Route[] => {
      const out: Route[] = [];
      for (const layer of ((app as any)._router?.stack ?? (app as any).router?.stack ?? []) as any[]) {
        if (!layer.route || typeof layer.route.path !== "string" || !layer.route.path.startsWith("/api/")) continue;
        const names = layer.route.stack.map((s: any) => s.handle?.name || "");
        const source = layer.route.stack.map((s: any) => String(s.handle)).join("\n");
        for (const m of Object.keys(layer.route.methods)) out.push({ method: m.toUpperCase(), path: layer.route.path, names, source });
      }
      return out;
    };
    const RETIRING = { status: "retired", retired: true, active: false };
    const excepted = new Set(fp.FUNCTION_ROUTE_EXCEPTIONS.map((e) => e.route));
    const sweep = (routes: Route[]) => {
      const unreviewed: string[] = [], unguarded: string[] = [];
      for (const r of routes) {
        if (fp.FUNCTION_PREFIX_EXCEPTIONS.some((e) => r.path.startsWith(e.prefix))) continue;
        const segs = r.path.split("/").filter((s) => s && !s.startsWith(":"));
        const write = r.method !== "GET" && r.method !== "HEAD";
        const words = r.method === "DELETE" || segs.some((s) => EXPORT_WORDS.test(s)) || (write && segs.some((s) => IMPORT_WORDS.test(s))) || (write && DELETE_WORDS.test(segs[segs.length - 1] ?? ""));
        const fn = fp.routeFunction(r.path, r.method, RETIRING);
        const key = `${r.method} ${r.path}`;
        if (words && !fn && !excepted.has(key)) unreviewed.push(key);
        const guarded = r.names.includes("authMiddleware") || r.names.includes("labScopeMiddleware") || r.source.includes("requireFunction(");
        if (fn && !guarded) unguarded.push(key);
      }
      return { unreviewed, unguarded };
    };
    const routes = readRoutes();
    const keys = new Set(routes.map((r) => `${r.method} ${r.path}`));
    check("7a. Express's routes were read", routes.length > 1000, String(routes.length));
    const first = sweep(routes);
    check("7b. every route whose path words say export, import or delete is guarded, or listed in FUNCTION_ROUTE_EXCEPTIONS with its reason", first.unreviewed.length === 0, first.unreviewed.join(", "));
    check("7c. every guarded route runs the check: authMiddleware, labScopeMiddleware, or requireFunction in its handler", first.unguarded.length === 0, first.unguarded.join(", "));
    const listed = [...fp.FUNCTION_ROUTE_EXCEPTIONS.map((e) => e.route), ...fp.FUNCTION_ROUTES_NAMED.map((e) => e.route), ...fp.RETIRE_BY_BODY.map((e) => e.route)];
    const stale = listed.filter((k) => !keys.has(k));
    check("7d. every listed route (exceptions, named, retired by the body) is a real route", stale.length === 0, stale.join(", "));
    const guardedRoutes = routes.filter((r) => fp.routeFunction(r.path, r.method, RETIRING) && (r.names.includes("authMiddleware") || r.names.includes("labScopeMiddleware")));
    const byFn: Record<string, number> = { export: 0, import: 0, delete: 0 };
    for (const r of guardedRoutes) byFn[fp.routeFunction(r.path, r.method, RETIRING)!]++;
    check("7e. the guarded routes cover all three functions", byFn.export > 80 && byFn.import > 12 && byFn.delete > 100, JSON.stringify(byFn));
    const offAll = await setFns(allOffMember, { export: false, import: false, delete: false });
    const urlOf = (p: string) => p.replace(":labId", String(labId)).replace(/:[A-Za-z_]+/g, "999999");
    const missed: string[] = [];
    for (const r of guardedRoutes) {
      const fn = fp.routeFunction(r.path, r.method, RETIRING)!;
      const res = await call(r.method, urlOf(r.path), r.method === "GET" ? undefined : RETIRING, ALLOFF.token, H1);
      if (!refused(res, fn)) missed.push(`${r.method} ${r.path} ${res.s} ${res.j?.code || ""}`);
    }
    check(`7f. with all three off, every guarded route is refused with its own code (${guardedRoutes.length} routes, older ones included)`, offAll.s === 200 && missed.length === 0, missed.slice(0, 12).join(" | "));
    const pdfOff = await call("POST", "/api/generate-pdf", { study: { testName: "Made-up", studyType: "precision" }, results: { summary: "made-up" } }, ALLOFF.token, H1);
    const myOff = await call("GET", "/api/my-studies/export", undefined, ALLOFF.token, H1);
    check("7g. ... and the two routes that check sign-in themselves ask requireFunction in their handlers", refused(pdfOff, "export") && refused(myOff, "export"), `${show(pdfOff)} / ${show(myOff)}`);
    const wrongly: string[] = [];
    for (const r of guardedRoutes) {
      const res = await call(r.method, urlOf(r.path), r.method === "GET" ? undefined : {}, PEER.token, H1);
      if (!notRefused(res)) wrongly.push(`${r.method} ${r.path} ${res.s} ${res.j?.code}`);
    }
    check(`7h. for a seat with nothing off, no route answers with a function refusal (${guardedRoutes.length} routes): defaults leave every route as before`, wrongly.length === 0, wrongly.slice(0, 12).join(" | "));
    // The sweep bites: a made-up export route with no guard, and a made-up import route nobody classified or listed.
    app.get("/api/labs/:labId/made-up-records/export.xlsx", (_req: any, res: any) => res.json({ made: "up" }));
    app.post("/api/labs/:labId/made-up-records/bulk-upload", (_req: any, res: any) => res.json({ made: "up" }));
    const bitten = sweep(readRoutes());
    check("7i. the sweep catches an unguarded export route and an import route that is neither guarded nor listed",
      JSON.stringify(bitten.unguarded) === '["GET /api/labs/:labId/made-up-records/export.xlsx"]' && JSON.stringify(bitten.unreviewed) === '["POST /api/labs/:labId/made-up-records/bulk-upload"]',
      JSON.stringify(bitten));
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
