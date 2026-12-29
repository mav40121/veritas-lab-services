// tests/integration/admin-module-access.test.ts
//
// Module access for an admin (Michael 2026-12-29: "Module access on admin rows (Changes: every lab): 1, 2 or 3?", answered "1":
// "builds it so only the lab's owner sets an admin's module access, and the server holds admins to it"). shared/adminModuleLimits.ts,
// server/adminModuleLimits.ts. Boots the real routes on a fresh database with made-up users and one made-up lab only. Sections:
//   1. setup: an owner, two admins (one with a stale view_all seat, the way admins' seats were never read), a staff editor, a
//      Staff login, Veritas support, a map, a manual, a roster row
//   2. (b) before any limit: admins write everywhere whatever their stored seat says; GET /api/labs/me has nothing for them
//   3. (c) who may set it: an admin can't open or save another admin's or their own (403), nor the owner's; Veritas support can't;
//      the owner can't set their own; nothing is stored; the Members list gives the page what moduleAccessButtonFor needs
//   4. (a) the owner sets an admin's VeritaCheck to View, VeritaMap to Hidden and Export off: the marker is stored with an audit row;
//      that admin is refused a VeritaCheck write (view only), VeritaMap's reads and writes (hidden) and an export, and keeps every
//      other module; GET /api/labs/me carries the limits (adminModuleSettings, hiddenModules, functionsOff); the Members list
//      marks the row; the other admin is unchanged
//   5. VeritaDC manuals on a limited admin: a lab-wide VeritaDC change is refused, GET /api/labs/me names the manuals
//   6. (d) a limited admin still manages the lab: members list, role names, a staff member's Module access (never with the marker)
//   7. (e) a Staff-role editor is unchanged: their own seat decides, as before, with no adminModuleSettings
//   8. every module at Edit, every function on and every manual clears the marker: the admin writes and reads everything again
//   9. the other writers: Account Settings and the Veritas repair keep the marker as it is; an invite never stores one; a role
//      change clears it
//  10. never limited: the owner with a marker on a seat of their own, and an admin whose seat here is a Staff login
//  11. the shared rules
// Run: rm -f <db> && DB_PATH=<db> JWT_SECRET=test-jwt-secret ADMIN_SECRET=test-admin-secret STRIPE_SECRET_KEY=sk_test_dummy STRIPE_WEBHOOK_SECRET=whsec_dummy npx tsx tests/integration/admin-module-access.test.ts
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const rules = await import("../../shared/adminModuleLimits");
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
  const show = (r: { s: number; j: any }) => `${r.s} ${JSON.stringify(r.j).slice(0, 200)}`;
  const register = async (tag: string) => {
    const email = `adminacc-${tag.toLowerCase()}-${stamp}@example.test`;
    const reg = await (await fetch(base + "/api/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "Testpass123", name: `Made-up ${tag}`, hipaa_acknowledged: true }) })).json();
    const id = Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email) as any)?.id);
    return { email, id, token: reg.token as string };
  };
  const member = (lab: number, userId: number, role = "staff") => Number(sqlite.prepare(
    `INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, '{}', 'active', 0, ?, ?, ?)`
  ).run(lab, userId, role, now, now, now).lastInsertRowid);
  const seat = (ownerId: number, lab: number, u: { id: number; email: string }, type: string, perms: unknown) => Number(sqlite.prepare(
    `INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`
  ).run(ownerId, u.email, u.id, now, now, JSON.stringify(perms), `adminacc-${u.email}-${type}-${lab}-${Math.random()}`, lab, type).lastInsertRowid);
  const permsOf = (seatId: number) => JSON.parse((sqlite.prepare("SELECT permissions FROM user_seats WHERE id = ?").get(seatId) as any)?.permissions || "null");
  const setAccess = (memberId: number, permissions: unknown, token: string) => call("PATCH", `/api/labs/${labId}/members/${memberId}/permissions`, { permissions }, token);
  const labsMe = async (token: string) => ((await call("GET", "/api/labs/me", undefined, token)).j as any[]).find((m) => m.labId === labId);
  let labId = 0;

  try {
    // 1. Setup.
    const OWNER = await register("Owner"), ADM = await register("Admin"), ADM2 = await register("StaleAdmin"), ED = await register("Editor");
    const STAFFL = await register("StaffLogin"), SUPPORT = await register("Support"), ADM3 = await register("StaffSeatAdmin");
    labId = Number((await (await fetch(base + "/api/admin/provision-demo-lab", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, ownerEmail: OWNER.email, labName: "Made-up Admin Access Lab", plan: "hospital" }) })).json()).labId);
    const L = `/api/labs/${labId}`;
    sqlite.prepare("UPDATE users SET plan = 'hospital', seat_count = 40 WHERE id = ?").run(OWNER.id);
    await call("POST", "/api/admin/vls-support/user", { secret: ADMIN, email: SUPPORT.email, enabled: true }, null);
    await call("POST", `${L}/staff/lab`, { labName: "Made-up Admin Access Lab", cliaNumber: "11D7654398", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, OWNER.token);
    const roster = Number((await call("POST", `${L}/staff/employees`, { lastName: "Rowan", firstName: "Made-up", highestComplexity: "M", performsTesting: true, hireDate: "2020-01-01" }, OWNER.token)).j.id);
    const admMember = member(labId, ADM.id, "admin"); const admSeat = seat(OWNER.id, labId, ADM, "active", { mode: "edit_all" });
    const adm2Member = member(labId, ADM2.id, "admin"); const adm2Seat = seat(OWNER.id, labId, ADM2, "active", { mode: "view_all", overrides: { veritamap: "hidden" }, functions: { export: false } });
    const edMember = member(labId, ED.id); const edSeat = seat(OWNER.id, labId, ED, "active", { mode: "custom", overrides: { veritacheck: "edit", veritastaff: "edit" } });
    member(labId, STAFFL.id); seat(OWNER.id, labId, STAFFL, "staff_portal", { mode: "view_all" });
    const adm3Member = member(labId, ADM3.id, "admin"); const adm3Seat = seat(OWNER.id, labId, ADM3, "staff_portal", { mode: "view_all" });
    const ownerMember = Number((sqlite.prepare("SELECT id FROM lab_members WHERE lab_id = ? AND user_id = ?").get(labId, OWNER.id) as any)?.id);
    const mapId = Number((await call("POST", `${L}/veritamap/maps`, { name: "Made-up Chemistry Map" }, OWNER.token)).j.id);
    const chem = Number((await call("POST", `${L}/veritapolicy/manuals`, { name: "Made-up Chemistry" }, OWNER.token)).j.id);
    check("1. setup: a made-up lab, its owner, two admins, an editor, a Staff login, an admin on a Staff login, support, a roster row, a map, a manual",
      labId > 0 && roster > 0 && mapId > 0 && chem > 0 && ownerMember > 0 && admSeat > 0 && adm2Seat > 0 && adm3Seat > 0, JSON.stringify({ labId, roster, mapId, chem, ownerMember }));

    let n = 0;
    const draft = (token: string) => call("POST", `${L}/studies`, { testName: `Made-up draft ${++n}`, studyType: "precision", status: "draft" }, token);
    const newMap = (token: string) => call("POST", `${L}/veritamap/maps`, { name: `Made-up map ${++n}` }, token);
    const readMap = (token: string) => call("GET", `${L}/veritamap/maps/${mapId}`, undefined, token);
    const exportStaff = (token: string) => call("GET", `${L}/staff/employees/export.xlsx`, undefined, token);
    const newRoster = (token: string) => call("POST", `${L}/staff/employees`, { lastName: `Row${++n}`, firstName: "Made-up", highestComplexity: "M", performsTesting: true, hireDate: "2021-01-01" }, token);
    const ok = (r: { s: number }) => r.s >= 200 && r.s < 300;

    // 2. (b) Before any limit, admins write everywhere whatever their stored seat says.
    const b = { d: await draft(ADM2.token), m: await newMap(ADM2.token), r: await readMap(ADM2.token), e: await exportStaff(ADM2.token), a: await draft(ADM.token) };
    check("2a. an admin whose stale seat says View all, VeritaMap Hidden and Export off still writes VeritaCheck and VeritaMap, reads the map and exports; so does the other admin",
      ok(b.d) && ok(b.m) && ok(b.r) && ok(b.e) && ok(b.a), [b.d, b.m, b.r, b.e, b.a].map(show).join(" / "));
    const me2 = await labsMe(ADM2.token);
    check("2b. GET /api/labs/me gives that admin nothing to hold them: no settings, nothing hidden, no manual limit, nothing off",
      me2 && me2.adminModuleSettings === null && me2.hiddenModules.length === 0 && me2.dcManualLimit === null && me2.functionsOff.length === 0, JSON.stringify(me2 && { s: me2.adminModuleSettings, h: me2.hiddenModules, d: me2.dcManualLimit, f: me2.functionsOff }));

    // 3. (c) Who may set it.
    const beforeAdm = JSON.stringify(permsOf(admSeat)), beforeAdm2 = JSON.stringify(permsOf(adm2Seat));
    const limitBody = { mode: "edit_all", overrides: { veritacheck: "view", veritamap: "hidden" }, functions: { export: false, import: true, delete: true } };
    const byAdminOnAdmin = await setAccess(adm2Member, limitBody, ADM.token);
    const byAdminOnSelf = await setAccess(admMember, limitBody, ADM.token);
    const byAdminOnOwner = await setAccess(ownerMember, limitBody, ADM.token);
    const bySupport = await setAccess(admMember, limitBody, SUPPORT.token);
    const byOwnerOnSelf = await setAccess(ownerMember, limitBody, OWNER.token);
    check("3a. an admin can't save another admin's Module access (403 ADMIN_ACCESS_OWNER_ONLY)", byAdminOnAdmin.s === 403 && byAdminOnAdmin.j?.code === "ADMIN_ACCESS_OWNER_ONLY", show(byAdminOnAdmin));
    check("3b. nor their own (403 OWN_MODULE_ACCESS), nor the owner's (403 OWNER_NEVER_LIMITED)",
      byAdminOnSelf.s === 403 && byAdminOnSelf.j?.code === "OWN_MODULE_ACCESS" && byAdminOnOwner.s === 403 && byAdminOnOwner.j?.code === "OWNER_NEVER_LIMITED", `${show(byAdminOnSelf)} / ${show(byAdminOnOwner)}`);
    check("3c. Veritas support can't (403), and the owner can't set their own (403 OWN_MODULE_ACCESS)",
      bySupport.s === 403 && byOwnerOnSelf.s === 403 && byOwnerOnSelf.j?.code === "OWN_MODULE_ACCESS", `${show(bySupport)} / ${show(byOwnerOnSelf)}`);
    check("3d. nothing refused was stored", JSON.stringify(permsOf(admSeat)) === beforeAdm && JSON.stringify(permsOf(adm2Seat)) === beforeAdm2);
    const rowsByAdmin = ((await call("GET", `${L}/members`, undefined, ADM.token)).j.members as any[]);
    const rowsByOwner = ((await call("GET", `${L}/members`, undefined, OWNER.token)).j.members as any[]);
    const facts = (rows: any[], userId: number, viewer: { id: number; owner: boolean }) => {
      const m = rows.find((r) => r.user_id === userId);
      return rules.moduleAccessButtonFor({ viewerManages: true, viewerIsOwner: viewer.owner, isSelf: userId === viewer.id, targetIsOwner: m.role === "owner" || !!m.is_lab_owner, targetManages: !!m.manages_lab, targetHasSeat: !!m.has_seat, targetSeatType: m.seat_type_here });
    };
    check("3e. the Members list's facts give the button to the owner on admin rows and on the editor's row, never on the owner's or an admin on a Staff login",
      facts(rowsByOwner, ADM.id, { id: OWNER.id, owner: true }) && facts(rowsByOwner, ADM2.id, { id: OWNER.id, owner: true }) && facts(rowsByOwner, ED.id, { id: OWNER.id, owner: true })
      && !facts(rowsByOwner, OWNER.id, { id: OWNER.id, owner: true }) && !facts(rowsByOwner, ADM3.id, { id: OWNER.id, owner: true }),
      JSON.stringify(rowsByOwner.map((r) => ({ u: r.user_id, role: r.role, owner: r.is_lab_owner, seat: r.seat_type_here, lim: r.admin_limited }))));
    check("3f. ... and to an admin only on the editor's row: not another admin's, their own or the owner's",
      facts(rowsByAdmin, ED.id, { id: ADM.id, owner: false }) && !facts(rowsByAdmin, ADM2.id, { id: ADM.id, owner: false }) && !facts(rowsByAdmin, ADM.id, { id: ADM.id, owner: false }) && !facts(rowsByAdmin, OWNER.id, { id: ADM.id, owner: false }));

    // 4. (a) The owner limits an admin.
    const set = await setAccess(admMember, limitBody, OWNER.token);
    const stored = permsOf(admSeat);
    const audit = sqlite.prepare("SELECT user_id, after_json FROM audit_log WHERE entity_type = 'lab_member.permissions' AND entity_id = ? ORDER BY id DESC LIMIT 1").get(String(ADM.id)) as any;
    check("4a. the owner saves it (200): the seat holds the settings and adminLimits: true, and the audit row names the owner",
      set.s === 200 && stored.adminLimits === true && stored.overrides?.veritacheck === "view" && stored.overrides?.veritamap === "hidden" && stored.functions?.export === false
      && Number(audit?.user_id) === OWNER.id && JSON.parse(audit?.after_json || "{}").adminLimits === true, `${show(set)} ${JSON.stringify(stored)}`);
    const a = { d: await draft(ADM.token), r: await readMap(ADM.token), m: await newMap(ADM.token), e: await exportStaff(ADM.token), s: await newRoster(ADM.token) };
    check("4b. that admin is refused a VeritaCheck write: view only (403)", a.d.s === 403 && /view-only access to VeritaCheck/.test(a.d.j?.error || ""), show(a.d));
    check("4c. ... VeritaMap's reads and writes: hidden (403 MODULE_HIDDEN)", a.r.s === 403 && a.r.j?.code === "MODULE_HIDDEN" && a.m.s === 403 && a.m.j?.code === "MODULE_HIDDEN", `${show(a.r)} / ${show(a.m)}`);
    check("4d. ... and an export (403 EXPORT_NOT_ALLOWED)", a.e.s === 403 && a.e.j?.code === "EXPORT_NOT_ALLOWED", show(a.e));
    check("4e. ... and keeps every other module: a VeritaStaff write goes through", ok(a.s), show(a.s));
    const me1 = await labsMe(ADM.token);
    check("4f. GET /api/labs/me carries the limits: VeritaCheck View in adminModuleSettings, VeritaMap in hiddenModules, Export in functionsOff",
      me1?.adminModuleSettings?.veritacheck === "view" && me1?.adminModuleSettings?.veritastaff === "edit" && me1.hiddenModules.includes("veritamap") && me1.functionsOff.includes("export"),
      JSON.stringify(me1 && { s: me1.adminModuleSettings, h: me1.hiddenModules, f: me1.functionsOff }));
    const rows4 = ((await call("GET", `${L}/members`, undefined, OWNER.token)).j.members as any[]);
    check("4g. the Members list marks that admin limited, and only that admin", rows4.find((r) => r.user_id === ADM.id)?.admin_limited === true && rows4.find((r) => r.user_id === ADM2.id)?.admin_limited === false && rows4.find((r) => r.user_id === OWNER.id)?.admin_limited === false);
    const still2 = { d: await draft(ADM2.token), r: await readMap(ADM2.token) };
    check("4h. the other admin, with no marker, is unchanged", ok(still2.d) && ok(still2.r), `${show(still2.d)} / ${show(still2.r)}`);

    // 5. VeritaDC manuals on a limited admin.
    const dcSet = await setAccess(admMember, { mode: "edit_all", overrides: { veritacheck: "view", veritamap: "hidden" }, functions: { export: false, import: true, delete: true }, dcManuals: [chem] }, OWNER.token);
    const labWide = await call("PUT", `${L}/veritapolicy/settings/minor-revisions`, { carryForward: true }, ADM.token);
    const meDc = await labsMe(ADM.token);
    const ownerWide = await call("PUT", `${L}/veritapolicy/settings/minor-revisions`, { carryForward: false }, OWNER.token);
    check("5a. the owner limits the admin's VeritaDC edit to one manual (200): a change that covers the whole lab is refused (403 MANUAL_NOT_ALLOWED); the owner's goes through",
      dcSet.s === 200 && labWide.s === 403 && labWide.j?.code === "MANUAL_NOT_ALLOWED" && ok(ownerWide), `${show(dcSet)} / ${show(labWide)} / ${show(ownerWide)}`);
    check("5b. GET /api/labs/me names the manual for the VeritaDC screens", Array.isArray(meDc?.dcManualLimit) && meDc.dcManualLimit.includes(chem), JSON.stringify(meDc?.dcManualLimit));

    // 6. (d) A limited admin still manages the lab.
    const list = await call("GET", `${L}/members`, undefined, ADM.token);
    const roleName = await call("PATCH", `${L}/members/${edMember}/role-name`, { roleName: "Made-up Lead" }, ADM.token);
    const edAccess = await setAccess(edMember, { mode: "custom", overrides: { veritacheck: "edit", veritastaff: "edit", veritascan: "edit" }, adminLimits: true }, ADM.token);
    check("6a. the limited admin still reads the Members list as a manager and gives role names", list.s === 200 && Array.isArray(list.j.members) && list.j.members.some((m: any) => m.seat_permissions !== undefined) && roleName.s === 200, `${list.s} ${show(roleName)}`);
    check("6b. ... and sets a staff member's Module access (200), which never carries the marker", edAccess.s === 200 && permsOf(edSeat).overrides?.veritascan === "edit" && permsOf(edSeat).adminLimits === undefined, `${show(edAccess)} ${JSON.stringify(permsOf(edSeat))}`);

    // 7. (e) A Staff-role editor is unchanged.
    const e1 = await draft(ED.token), e2 = await newMap(ED.token), meEd = await labsMe(ED.token);
    check("7. the staff editor's own seat decides, as before: VeritaCheck writes, VeritaMap (View) refused as view only; no adminModuleSettings",
      ok(e1) && e2.s === 403 && /view-only access to VeritaMap/.test(e2.j?.error || "") && meEd?.adminModuleSettings === null, `${show(e1)} / ${show(e2)} / ${JSON.stringify(meEd?.adminModuleSettings)}`);

    // 8. Everything back on clears the marker.
    const clear = await setAccess(admMember, { mode: "edit_all", functions: { export: true, import: true, delete: true } }, OWNER.token);
    const cleared = permsOf(admSeat);
    const c = { d: await draft(ADM.token), r: await readMap(ADM.token), e: await exportStaff(ADM.token), w: await call("PUT", `${L}/veritapolicy/settings/minor-revisions`, { carryForward: false }, ADM.token) };
    const meC = await labsMe(ADM.token);
    check("8a. every module at Edit, every function on, every manual: saved without the marker", clear.s === 200 && cleared.adminLimits === undefined && cleared.mode === "edit_all" && !cleared.dcManuals, `${show(clear)} ${JSON.stringify(cleared)}`);
    check("8b. the admin writes VeritaCheck, reads the map, exports and changes VeritaDC's lab-wide setting again; GET /api/labs/me holds nothing",
      ok(c.d) && ok(c.r) && ok(c.e) && ok(c.w) && meC?.adminModuleSettings === null && meC.hiddenModules.length === 0, [c.d, c.r, c.e, c.w].map(show).join(" / "));

    // 9. The other writers.
    await setAccess(admMember, limitBody, OWNER.token);
    const viaAccount = await call("PATCH", `/api/account/seats/${admSeat}/permissions`, { permissions: { mode: "custom", overrides: { veritacheck: "edit", veritamap: "view" } } }, OWNER.token);
    const afterAccount = permsOf(admSeat);
    const afterAccountDraft = await draft(ADM.token), afterAccountMap = await newMap(ADM.token);
    check("9a. Account Settings (the owner's seat editor) keeps the marker; the admin is held to the new settings (VeritaCheck writes, VeritaMap View refused)",
      viaAccount.s === 200 && afterAccount.adminLimits === true && ok(afterAccountDraft) && afterAccountMap.s === 403, `${show(viaAccount)} ${JSON.stringify(afterAccount)} ${show(afterAccountMap)}`);
    const repair = await call("POST", "/api/admin/set-seat-permissions", { seatId: admSeat, permissions: { mode: "edit_all" } }, null, { "x-admin-secret": ADMIN });
    check("9b. the Veritas repair route keeps the marker as the seat holds it", repair.s === 200 && permsOf(admSeat).adminLimits === true, `${show(repair)} ${JSON.stringify(permsOf(admSeat))}`);
    const repairAdd = await call("POST", "/api/admin/set-seat-permissions", { seatId: adm2Seat, permissions: { mode: "view_all", adminLimits: true } }, null, { "x-admin-secret": ADMIN });
    check("9c. ... and can't add one where there was none", repairAdd.s === 200 && permsOf(adm2Seat).adminLimits === undefined, JSON.stringify(permsOf(adm2Seat)));
    const inviteEmail = `adminacc-invite-${stamp}@example.test`;
    const invite = await call("POST", `${L}/members`, { email: inviteEmail, role: "admin", permissions: { mode: "view_all", adminLimits: true } }, OWNER.token);
    const invitedSeat = sqlite.prepare("SELECT permissions FROM user_seats WHERE lower(seat_email) = ? AND lab_id = ?").get(inviteEmail, labId) as any;
    check("9d. an invite never stores the marker, even the owner's", ok(invite) && invitedSeat && JSON.parse(invitedSeat.permissions || "{}").adminLimits === undefined, `${show(invite)} ${invitedSeat?.permissions}`);
    await setAccess(admMember, limitBody, OWNER.token);
    const demote = await call("PATCH", `${L}/members/${admMember}`, { role: "staff" }, OWNER.token);
    const afterDemote = permsOf(admSeat);
    const promote = await call("PATCH", `${L}/members/${admMember}`, { role: "admin" }, OWNER.token);
    const afterPromote = { d: await draft(ADM.token), r: await readMap(ADM.token) };
    check("9e. a role change clears the marker (audit row written); promoted again, the admin works as every admin did before",
      demote.s === 200 && afterDemote.adminLimits === undefined && afterDemote.overrides?.veritamap === "hidden" && promote.s === 200 && ok(afterPromote.d) && ok(afterPromote.r)
      && !!sqlite.prepare("SELECT 1 FROM audit_log WHERE entity_type = 'lab_member.permissions' AND entity_id = ? AND entity_label LIKE 'Admin Module access limits cleared%'").get(String(ADM.id)),
      `${show(demote)} ${JSON.stringify(afterDemote)} ${show(promote)} ${show(afterPromote.d)} ${show(afterPromote.r)}`);

    // 10. Never limited.
    const ownSeat = seat(OWNER.id, labId, OWNER, "active", { mode: "view_all", overrides: { veritamap: "hidden" }, adminLimits: true });
    const o = { d: await draft(OWNER.token), r: await readMap(OWNER.token), me: await labsMe(OWNER.token) };
    check("10a. the owner, even with a marker on a seat of their own here, writes and reads everything; GET /api/labs/me holds nothing",
      ownSeat > 0 && ok(o.d) && ok(o.r) && o.me?.adminModuleSettings === null && o.me.hiddenModules.length === 0, `${show(o.d)} / ${show(o.r)}`);
    sqlite.prepare("UPDATE user_seats SET permissions = ? WHERE id = ?").run(JSON.stringify({ mode: "view_all", overrides: { veritamap: "hidden" }, adminLimits: true }), adm3Seat);
    const s3 = { d: await draft(ADM3.token), r: await readMap(ADM3.token) };
    const onStaffSeat = await setAccess(adm3Member, limitBody, OWNER.token);
    check("10b. an admin whose seat here is a Staff login isn't held to it, and the owner is told there is nothing to limit (400 ADMIN_LIMITS_WRITER_SEAT_ONLY)",
      ok(s3.d) && ok(s3.r) && onStaffSeat.s === 400 && onStaffSeat.j?.code === "ADMIN_LIMITS_WRITER_SEAT_ONLY", `${show(s3.d)} / ${show(s3.r)} / ${show(onStaffSeat)}`);

    // 11. The shared rules.
    const all = { mode: "edit_all" };
    check("11a. permissionsLimitNothing: Edit all with nothing off and no manuals limits nothing; one View, one Hidden, a function off or a manual limits",
      rules.permissionsLimitNothing(all) && !rules.permissionsLimitNothing({ mode: "edit_all", overrides: { veritacheck: "view" } })
      && !rules.permissionsLimitNothing({ mode: "edit_all", overrides: { veritamap: "hidden" } }) && !rules.permissionsLimitNothing({ mode: "edit_all", functions: { export: false } })
      && !rules.permissionsLimitNothing({ mode: "edit_all", dcManuals: [1] }) && !rules.permissionsLimitNothing({ mode: "view_all" }));
    check("11b. withAdminLimitsMarker sets the marker only when something is limited; withoutAdminLimits and stripAdminLimits drop it; withKeptAdminLimits keeps only a stored one",
      rules.withAdminLimitsMarker({ mode: "view_all" }).adminLimits === true && rules.withAdminLimitsMarker({ mode: "edit_all", adminLimits: true }).adminLimits === undefined
      && rules.withoutAdminLimits({ mode: "x", adminLimits: true }).adminLimits === undefined && (rules.stripAdminLimits({ adminLimits: true }) as any).adminLimits === undefined && rules.stripAdminLimits(null) === null
      && rules.withKeptAdminLimits({ mode: "edit_all", adminLimits: true }, { mode: "edit_all" }).adminLimits === undefined && rules.withKeptAdminLimits({ mode: "custom" }, JSON.stringify({ mode: "edit_all", adminLimits: true })).adminLimits === true);
    check("11c. seatHasAdminLimits reads the mode shape only; adminLimitsApply needs an editing seat",
      rules.seatHasAdminLimits('{"mode":"view_all","adminLimits":true}') && !rules.seatHasAdminLimits({ adminLimits: true }) && !rules.seatHasAdminLimits("not json")
      && rules.adminLimitsApply("active", { mode: "view_all", adminLimits: true }) && rules.adminLimitsApply(null, { mode: "view_all", adminLimits: true })
      && !rules.adminLimitsApply("staff_portal", { mode: "view_all", adminLimits: true }) && !rules.adminLimitsApply("view_only", { mode: "view_all", adminLimits: true }));
    const btn = (f: Partial<Parameters<typeof rules.moduleAccessButtonFor>[0]>) => rules.moduleAccessButtonFor({ viewerManages: true, viewerIsOwner: false, isSelf: false, targetIsOwner: false, targetManages: false, targetHasSeat: true, targetSeatType: "active", ...f });
    check("11d. moduleAccessButtonFor: a manager on an editor's row; an admin's row only for the owner on an editing seat; never the owner's row, one's own, a row with no seat, or for a non-manager",
      btn({}) && btn({ targetManages: true, viewerIsOwner: true }) && !btn({ targetManages: true }) && !btn({ targetManages: true, viewerIsOwner: true, targetSeatType: "staff_portal" })
      && !btn({ targetIsOwner: true, viewerIsOwner: true }) && !btn({ isSelf: true, viewerIsOwner: true }) && !btn({ targetHasSeat: false }) && !btn({ viewerManages: false }));
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
