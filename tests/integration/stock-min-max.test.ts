// tests/integration/stock-min-max.test.ts
//
// B18 part 1: a typed minimum and maximum per item (per location: an item row is one location's stock). Scratch DB, made-up
// people and a made-up item. Pins:
//   0. the old gap: with no typed levels the item follows the calculated par only (burn 2/day x (5 + 3) days = 16, order-to
//      2 x 30 = 60), so 20 on hand is "fine" even when the location wants a floor of 25
//   1. typed 25 / 80: the reorder signal, the suggested order (up to 80, in whole packs), the reorder list and a scan read
//      them, the calculated par stays beside them, and one veritastock audit row holds the pair before and after
//   2. minimum below maximum, whole numbers, both or neither: refused with nothing changed and no audit row
//   3. a save that leaves the pair out keeps it (older screens, partial saves)
//   4. an editor seat may change it; a Staff login, an outsider and a Veritas support login may not
//   5. clearing both puts back exactly the calculated behaviour
//   6. the enterprise roll-up's "low" reads the same level as everything else (owner's call 2026-12-01): a typed minimum, or
//      without one the calculated par, never the stored reorder_point column (default 5, written by no screen)
// Run: npm run test:stock-min-max
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}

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
  const call = async (method: string, path: string, body: unknown, token: string, labHeader?: number) => {
    const r = await fetch(base + path, {
      method,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(labHeader ? { "X-Active-Lab-Id": String(labHeader) } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let j: any = {}; try { j = await r.json(); } catch { /* not JSON */ }
    return { s: r.status, j };
  };
  const register = async (tag: string) => {
    const email = `smm-${tag.toLowerCase()}-${stamp}@example.com`;
    const reg = await (await fetch(base + "/api/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "Testpass123", name: `SMM ${tag}`, hipaa_acknowledged: true }) })).json();
    const id = Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email) as any)?.id);
    return { email, id, token: reg.token as string };
  };
  const provision = async (ownerEmail: string, labName: string) =>
    Number((await (await fetch(base + "/api/admin/provision-demo-lab", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, ownerEmail, labName, plan: "hospital" }) })).json()).labId);

  try {
    const OWNER = await register("Owner"), EDITOR = await register("Editor"), STAFF = await register("Staff"), OUTSIDER = await register("Outsider"), VLS = await register("Vls");
    const labId = await provision(OWNER.email, "SMM Location");
    const otherLab = await provision(OUTSIDER.email, "SMM Other Location");
    await fetch(base + "/api/admin/vls-support/user", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, email: VLS.email, enabled: true }) });
    const member = (userId: number, role: string) => sqlite.prepare(
      `INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at)
       SELECT ?, ?, ?, '{}', 'active', 0, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM lab_members WHERE lab_id = ? AND user_id = ?)`
    ).run(labId, userId, role, now, now, now, labId, userId);
    const seat = (u: { id: number; email: string }, type: string, perms: string) => sqlite.prepare(
      `INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`
    ).run(OWNER.id, u.email, u.id, now, now, perms, `smm-${u.id}-${stamp}`, labId, type);
    member(EDITOR.id, "editor"); seat(EDITOR, "active", '{"mode":"edit_all"}');
    member(STAFF.id, "staff"); seat(STAFF, "staff_portal", '{"mode":"view_all"}');

    const created = await call("POST", `/api/labs/${labId}/inventory`, {
      item_name: "Made-up chemistry reagent pack", vendor: "Made-up vendor", quantity_on_hand: 20, usage_unit: "test", order_unit: "box",
      units_per_order_unit: 10, burn_rate: 2, lead_time_days: 5, safety_stock_days: 3, desired_days_of_stock: 30, unit_cost: 1,
    }, OWNER.token, labId);
    const itemId = Number(created.j.id);
    // A second item that never gets typed levels: calculated par 16 (2/day x (5 + 3) days), 10 on hand.
    const plainId = Number((await call("POST", `/api/labs/${labId}/inventory`, {
      item_name: "Made-up hematology diluent", vendor: "Made-up vendor", quantity_on_hand: 10, usage_unit: "test",
      burn_rate: 2, lead_time_days: 5, safety_stock_days: 3, desired_days_of_stock: 30,
    }, OWNER.token, labId)).j.id);
    check("setup: two locations, an editor seat, a Staff login, a Veritas support login, an item with 20 on hand and one with 10",
      labId > 0 && otherLab > 0 && itemId > 0 && plainId > 0, JSON.stringify({ labId, otherLab, itemId, plainId, s: created.s }));

    const listedById = async (id: number) => ((await call("GET", `/api/labs/${labId}/inventory`, undefined, OWNER.token, labId)).j as any[]).find((i) => i.id === id);
    const listed = () => listedById(itemId);
    const stored = () => sqlite.prepare("SELECT min_level, max_level FROM inventory_items WHERE id = ?").get(itemId) as any;
    const audits = () => sqlite.prepare("SELECT user_id, action, entity_label, before_json, after_json FROM audit_log WHERE module = 'veritastock' AND entity_type = 'inventory_item' AND entity_id = ? AND after_json LIKE '%min_level%' ORDER BY id").all(String(itemId)) as any[];
    const put = (body: any, who: { token: string }, lab = labId) => call("PUT", `/api/inventory/${itemId}`, body, who.token, lab);
    const full = async () => { const it = await listed(); return { ...it }; };

    // 0. today's rule, and the gap
    const before = await listed();
    check("0a. no typed levels: par is calculated, 2/day x (5 + 3) days = 16, order-to 2 x 30 = 60",
      before.reorder_point === 16 && before.order_to_qty === 60 && before.level_source === "calculated" && before.calculated_reorder_point === 16 && before.min_level == null,
      JSON.stringify({ rp: before.reorder_point, ot: before.order_to_qty, src: before.level_source }));
    check("0b. the gap: 20 on hand is above the calculated par, so nothing asks for a reorder at a floor of 25", before.needs_reorder === false);

    // 1. typed 25 / 80
    const set = await put({ ...(await full()), min_level: 25, max_level: 80 }, OWNER);
    const typed = await listed();
    check("1a. the owner types minimum 25, maximum 80", set.s === 200 && stored().min_level === 25 && stored().max_level === 80, `${set.s} ${JSON.stringify(set.j).slice(0, 200)}`);
    check("1b. the minimum drives the reorder signal: 20 is at or below 25, Reorder Now", typed.needs_reorder === true && typed.reorder_point === 25 && typed.level_source === "typed", JSON.stringify({ rp: typed.reorder_point, nr: typed.needs_reorder }));
    check("1c. the suggested order fills up to the maximum: 80 - 20 = 60 tests, 6 boxes of 10, ending at 80",
      typed.order_to_qty === 80 && typed.suggested_order_packs === 6 && typed.delivered_qty === 60 && typed.ending_qty === 80,
      JSON.stringify({ ot: typed.order_to_qty, packs: typed.suggested_order_packs, del: typed.delivered_qty, end: typed.ending_qty }));
    check("1d. the calculated par stays visible beside them as advice (16, order-to 60)", typed.calculated_reorder_point === 16 && typed.calculated_order_to_qty === 60);
    const rl = await call("GET", `/api/labs/${labId}/inventory/reorder-list`, undefined, OWNER.token, labId);
    const onList = (rl.j.items || []).find((i: any) => i.id === itemId);
    check("1e. the reorder list carries it with the typed levels", !!onList && onList.reorder_point === 25 && onList.order_to_qty === 80, JSON.stringify(onList ?? rl.j).slice(0, 200));
    const scan = await call("POST", `/api/labs/${labId}/inventory/scan`, { barcode_value: created.j.barcode_value, action: "lookup_only" }, OWNER.token, labId);
    check("1f. a scan reads the same levels (par 25, reorder)", scan.s === 200 && scan.j.reorder_point === 25 && scan.j.needs_reorder === true, `${scan.s} ${JSON.stringify(scan.j).slice(0, 200)}`);
    const a1 = audits();
    check("1g. one veritastock audit row: who, the pair before (empty) and after (25, 80)",
      a1.length === 1 && a1[0].user_id === OWNER.id && a1[0].action === "update" && JSON.parse(a1[0].before_json).min_level === null && JSON.parse(a1[0].after_json).max_level === 80,
      JSON.stringify(a1));

    // 2. refusals: nothing changes, no audit row
    const r1 = await put({ ...(await full()), min_level: 80, max_level: 25 }, OWNER);
    const r2 = await put({ ...(await full()), min_level: 2.5, max_level: 80 }, OWNER);
    const r3 = await put({ ...(await full()), min_level: 30, max_level: "" }, OWNER);
    const r4 = await put({ ...(await full()), min_level: -1, max_level: 80 }, OWNER);
    const r5 = await put({ ...(await full()), min_level: 40, max_level: 40 }, OWNER);
    check("2a. minimum above or equal to maximum is refused (LEVELS_ORDER)", r1.s === 400 && r1.j.code === "LEVELS_ORDER" && r5.s === 400 && r5.j.code === "LEVELS_ORDER", `${r1.s}/${r1.j.code} ${r5.s}/${r5.j.code}`);
    check("2b. a fraction or a negative is refused (LEVELS_NOT_WHOLE)", r2.s === 400 && r2.j.code === "LEVELS_NOT_WHOLE" && r4.s === 400 && r4.j.code === "LEVELS_NOT_WHOLE", `${r2.s}/${r2.j.code} ${r4.s}/${r4.j.code}`);
    check("2c. one without the other is refused (LEVELS_INCOMPLETE)", r3.s === 400 && r3.j.code === "LEVELS_INCOMPLETE", `${r3.s}/${r3.j.code}`);
    check("2d. nothing changed and no audit row was written", stored().min_level === 25 && stored().max_level === 80 && audits().length === 1, JSON.stringify(stored()));

    // 3. a save that leaves the pair out keeps it
    const { min_level: _a, max_level: _b, ...withoutLevels } = await full();
    const keep = await put({ ...withoutLevels, notes: "renamed shelf" }, OWNER);
    check("3. an edit that leaves the pair out keeps 25 / 80 and writes no level audit row", keep.s === 200 && stored().min_level === 25 && stored().max_level === 80 && audits().length === 1, `${keep.s} ${JSON.stringify(stored())}`);

    // 4. who may change it
    const byEditor = await put({ ...(await full()), min_level: 30, max_level: 90 }, EDITOR);
    check("4a. an editor seat changes it to 30 / 90, audited as the editor", byEditor.s === 200 && stored().min_level === 30 && audits().length === 2 && audits()[1].user_id === EDITOR.id, `${byEditor.s} ${JSON.stringify(byEditor.j).slice(0, 160)}`);
    const byStaff = await put({ ...(await full()), min_level: 1, max_level: 2 }, STAFF);
    check("4b. a Staff login is refused (403) and nothing changes", byStaff.s === 403 && stored().min_level === 30, `${byStaff.s} ${JSON.stringify(byStaff.j).slice(0, 160)}`);
    const byOutsider = await put({ ...(await full()), min_level: 1, max_level: 2 }, OUTSIDER, otherLab);
    check("4c. the owner of another location is refused and nothing changes", [403, 404].includes(byOutsider.s) && stored().min_level === 30, `${byOutsider.s}`);
    const byVlsPut = await put({ ...(await full()), min_level: 1, max_level: 2 }, VLS, labId);
    // The edit route has no location in its path, so it doesn't reach a support login at all (403 before the levels rule);
    // the location-scoped create in 4e is the route support can use, and there the levels rule refuses it.
    check("4d. a Veritas support login can't change an item's levels", [403, 404].includes(byVlsPut.s) && stored().min_level === 30, `${byVlsPut.s} ${JSON.stringify(byVlsPut.j).slice(0, 160)}`);
    const vlsAdd = await call("POST", `/api/labs/${labId}/inventory`, { item_name: "Made-up support item", min_level: 5, max_level: 10 }, VLS.token, labId);
    const vlsAddPlain = await call("POST", `/api/labs/${labId}/inventory`, { item_name: "Made-up support item without levels" }, VLS.token, labId);
    check("4e. support may add an item but not with typed levels (403 VLS_SUPPORT_CANNOT_SIGN); nothing saved with levels",
      vlsAdd.s === 403 && vlsAdd.j.code === "VLS_SUPPORT_CANNOT_SIGN" && vlsAddPlain.s === 200
        && !sqlite.prepare("SELECT 1 FROM inventory_items WHERE item_name = 'Made-up support item'").get(),
      `${vlsAdd.s}/${vlsAdd.j.code} plain ${vlsAddPlain.s}`);
    check("4f. refused attempts wrote no audit row", audits().length === 2, String(audits().length));

    // 6. enterprise roll-up (before clearing)
    const roll = await call("GET", `/api/labs/${labId}/veritastock/enterprise/rollup`, undefined, OWNER.token, labId);
    const rollCell = (r: any, id: number) => (r.j.rows || []).map((x: any) => x.by_location?.[labId]).find((c: any) => c?.item_id === id);
    const cell = rollCell(roll, itemId);
    check("6a. the enterprise roll-up reads the typed minimum: 20 on hand at a minimum of 30 is low", roll.s === 200 && cell?.reorder_point === 30 && cell?.low === true, `${roll.s} ${JSON.stringify(cell)}`);
    const plainCell = rollCell(roll, plainId);
    const storedColumn = (sqlite.prepare("SELECT reorder_point AS rp FROM inventory_items WHERE id = ?").get(plainId) as any).rp;
    check("6b. the old gap: the stored reorder_point column the roll-up read is 5 (its default; no screen writes it), so 10 on hand was not low",
      storedColumn === 5 && !(10 < storedColumn), String(storedColumn));
    check("6c. an item with no typed levels is now flagged by its calculated par: 10 on hand at par 16 is low, as on the item list",
      plainCell?.reorder_point === 16 && plainCell?.low === true && (await listedById(plainId)).needs_reorder === true, JSON.stringify(plainCell));

    // 5. clear both: exactly the calculated behaviour again
    const cleared = await put({ ...(await full()), min_level: null, max_level: null }, OWNER);
    const after = await listed();
    check("5a. clearing both returns to the calculated par (16 / 60, not a reorder at 20 on hand)",
      cleared.s === 200 && after.reorder_point === 16 && after.order_to_qty === 60 && after.level_source === "calculated" && after.needs_reorder === false
        && after.suggested_order_packs === before.suggested_order_packs && after.delivered_qty === before.delivered_qty,
      JSON.stringify({ s: cleared.s, rp: after.reorder_point, ot: after.order_to_qty, nr: after.needs_reorder }));
    const a3 = audits();
    check("5b. the clear is audited (after: both empty)", a3.length === 3 && JSON.parse(a3[2].after_json).min_level === null && /cleared/.test(a3[2].entity_label), JSON.stringify(a3[2]));
    const rollAfter = await call("GET", `/api/labs/${labId}/veritastock/enterprise/rollup`, undefined, OWNER.token, labId);
    const afterCell = (rollAfter.j.rows || []).map((x: any) => x.by_location?.[labId]).find((c: any) => c?.item_id === itemId);
    check("5c. cleared, the roll-up reads its calculated par too: 20 on hand above par 16 is not low", afterCell?.reorder_point === 16 && afterCell?.low === false, JSON.stringify(afterCell));
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
