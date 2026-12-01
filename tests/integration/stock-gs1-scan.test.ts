// tests/integration/stock-gs1-scan.test.ts
//
// B18 part 2: manufacturers' GS1 barcodes (GS1 DataMatrix, GS1-128) find an item by its GTIN, and give the lot and expiry
// for receiving. Scratch DB, made-up people and items. The element strings are GS1 General Specifications Release 24.0
// examples (figure 5.1-8, figure 5.11.2-2, 3.4.7); scripts/verify-gs1-parser.mts pins the parser against them by section.
// Pins:
//   0. the gap: a scan of the box's barcode found nothing, because no item knew its GTIN; it still matches nothing until a
//      person says which item it is (an unknown GTIN is never matched for them)
//   1. attaching the GTIN: an editor may, once per location, checked (7.9.1 check digit, 8/12/13/14 digits), audited
//   2. a Staff login, another location, a Veritas support login can't attach; nothing changes and nothing is audited
//   3. after attaching, the scan routes and the count lookup find the item; lot and expiry come back for receiving
//   4. a variable-length lot followed by <GS> reads right; the same string with the separator missing is refused, not guessed
//   5. an expiry with day 00 is the month's last day
//   6. the item form's edit carries the GTIN (left out = kept, "" removes, taken = 409)
// Run: npm run test:stock-gs1-scan
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}
const GS = "\u001d";
// Figure 5.1-8: (01)04012345678901(17)050101(10)ABC123, sent as GS1 DataMatrix (]d2; (01) and (17) predefined, lot last).
const BOX_A = "]d2" + "0104012345678901" + "17050101" + "10ABC123";
// Figure 5.11.2-2: (01)03812345678908(10)ABCD123456(410)3898765432108, sent as GS1-128 with <GS> after the lot (7.8.6.2).
const BOX_B = "]C1" + "0103812345678908" + "10ABCD123456" + GS + "4103898765432108";
const BOX_B_NO_GS = "]C1" + "0103812345678908" + "10ABCD123456" + "4103898765432108";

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
    const email = `gs1-${tag.toLowerCase()}-${stamp}@example.com`;
    const reg = await (await fetch(base + "/api/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "Testpass123", name: `GS1 ${tag}`, hipaa_acknowledged: true }) })).json();
    const id = Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email) as any)?.id);
    return { email, id, token: reg.token as string };
  };
  const provision = async (ownerEmail: string, labName: string) =>
    Number((await (await fetch(base + "/api/admin/provision-demo-lab", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, ownerEmail, labName, plan: "hospital" }) })).json()).labId);

  try {
    const OWNER = await register("Owner"), EDITOR = await register("Editor"), STAFF = await register("Staff"), OUTSIDER = await register("Outsider"), VLS = await register("Vls");
    const labId = await provision(OWNER.email, "GS1 Location");
    const otherLab = await provision(OUTSIDER.email, "GS1 Other Location");
    await fetch(base + "/api/admin/vls-support/user", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, email: VLS.email, enabled: true }) });
    const member = (userId: number, role: string) => sqlite.prepare(
      `INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at)
       SELECT ?, ?, ?, '{}', 'active', 0, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM lab_members WHERE lab_id = ? AND user_id = ?)`
    ).run(labId, userId, role, now, now, now, labId, userId);
    const seat = (u: { id: number; email: string }, type: string, perms: string) => sqlite.prepare(
      `INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`
    ).run(OWNER.id, u.email, u.id, now, now, perms, `gs1-${u.id}-${stamp}`, labId, type);
    member(EDITOR.id, "editor"); seat(EDITOR, "active", '{"mode":"edit_all"}');
    member(STAFF.id, "staff"); seat(STAFF, "staff_portal", '{"mode":"view_all"}');

    const add = async (who: { token: string }, lab: number, body: any) => (await call("POST", `/api/labs/${lab}/inventory`, body, who.token, lab));
    const A = Number((await add(OWNER, labId, { item_name: "Made-up immunoassay kit", vendor: "Made-up vendor", quantity_on_hand: 20, usage_unit: "kit", on_order_qty: 10 })).j.id);
    const B = Number((await add(OWNER, labId, { item_name: "Made-up control set", vendor: "Made-up vendor", quantity_on_hand: 4, usage_unit: "set" })).j.id);
    check("setup: two locations, an editor seat, a Staff login, a Veritas support login, two items", labId > 0 && otherLab > 0 && A > 0 && B > 0, JSON.stringify({ labId, otherLab, A, B }));
    const item = (id: number) => sqlite.prepare("SELECT gtin, quantity_on_hand FROM inventory_items WHERE id = ?").get(id) as any;
    const gtinAudits = (id: number) => sqlite.prepare("SELECT user_id, before_json, after_json, entity_label FROM audit_log WHERE module = 'veritastock' AND entity_type = 'inventory_item' AND entity_id = ? AND after_json LIKE '%gtin%' ORDER BY id").all(String(id)) as any[];
    const scan = (code: string, action = "lookup_only", who = OWNER) => call("POST", `/api/labs/${labId}/inventory/scan`, { barcode_value: code, action }, who.token, labId);
    const attach = (who: { token: string }, id: number, gtin: unknown, lab = labId) => call("POST", `/api/labs/${lab}/inventory/${id}/gtin`, { gtin }, who.token, lab);

    // 0. the gap: no item knows the GTIN, so the box's barcode matches nothing, and nothing is matched for the person
    const before = await scan(BOX_A, "decrement");
    check("0a. before a GTIN is attached the box's barcode is an unknown scan (404) and no stock moves", before.s === 404 && item(A).quantity_on_hand === 20, `${before.s} qty=${item(A).quantity_on_hand}`);
    // 050101 is YYMMDD (3.4.7) placed in this century (7.12): 2005-01-01.
    check("0b. the unknown scan still reads the barcode: GTIN 04012345678901, lot ABC123, expiry 050101 (figure 5.1-8)",
      before.j.gs1?.gtin === "04012345678901" && before.j.gs1?.lot === "ABC123" && before.j.gs1?.expiryRaw === "050101" && before.j.gs1?.expiry === "2005-01-01",
      JSON.stringify(before.j.gs1));

    // 1. an editor attaches it
    const bad = await attach(EDITOR, A, "04012345678902");
    check("1a. a GTIN with the wrong check digit is refused (400 BAD_GTIN, 7.9.1)", bad.s === 400 && bad.j.code === "BAD_GTIN" && item(A).gtin == null, `${bad.s}/${bad.j.code}`);
    const ok = await attach(EDITOR, A, "04012345678901");
    check("1b. the editor attaches GTIN 04012345678901 to the item they chose", ok.s === 200 && item(A).gtin === "04012345678901" && ok.j.item?.gtin === "04012345678901", `${ok.s} ${JSON.stringify(ok.j).slice(0, 160)}`);
    const a1 = gtinAudits(A);
    check("1c. one veritastock audit row: the editor, GTIN before (none) and after", a1.length === 1 && a1[0].user_id === EDITOR.id && JSON.parse(a1[0].before_json).gtin === null && JSON.parse(a1[0].after_json).gtin === "04012345678901", JSON.stringify(a1));
    const taken = await attach(EDITOR, B, "4012345678901");
    check("1d. the same GTIN typed as a GTIN-13 on another item at this location is refused (409 GTIN_TAKEN)", taken.s === 409 && taken.j.code === "GTIN_TAKEN" && item(B).gtin == null, `${taken.s}/${taken.j.code}`);
    const elsewhere = await add(OUTSIDER, otherLab, { item_name: "Made-up immunoassay kit", quantity_on_hand: 3, gtin: "04012345678901" });
    check("1e. another location may hold the same product's GTIN on its own item", elsewhere.s === 200 && elsewhere.j.gtin === "04012345678901", `${elsewhere.s} ${JSON.stringify(elsewhere.j).slice(0, 120)}`);

    // 2. who can't
    const byStaff = await attach(STAFF, B, "03812345678908");
    const byOutsider = await attach(OUTSIDER, B, "03812345678908");
    const crossLab = await attach(OUTSIDER, B, "03812345678908", otherLab);
    const byVls = await attach(VLS, B, "03812345678908");
    check("2a. a Staff login can't attach a GTIN (403)", byStaff.s === 403, `${byStaff.s}`);
    check("2b. another location's owner can't, through this location (403) or theirs (404)", byOutsider.s === 403 && crossLab.s === 404, `${byOutsider.s}/${crossLab.s}`);
    check("2c. a Veritas support login can't (403 VLS_SUPPORT_CANNOT_SIGN)", byVls.s === 403 && byVls.j.code === "VLS_SUPPORT_CANNOT_SIGN", `${byVls.s}/${byVls.j.code}`);
    check("2d. nothing changed and nothing was audited", item(B).gtin == null && gtinAudits(B).length === 0, JSON.stringify(item(B)));

    // 3. the scans find it
    const look = await scan(BOX_A);
    check("3a. the box's barcode now finds the item, with lot ABC123 and expiry 2005-01-01 for receiving",
      look.s === 200 && look.j.item?.id === A && look.j.gs1?.lot === "ABC123" && look.j.gs1?.expiry === "2005-01-01", `${look.s} ${JSON.stringify(look.j.gs1)}`);
    const dec = await scan(BOX_A, "decrement");
    check("3b. a decrement by the box's barcode takes one from this location's item (20 to 19), not the other location's",
      dec.s === 200 && item(A).quantity_on_hand === 19 && (sqlite.prepare("SELECT quantity_on_hand AS q FROM inventory_items WHERE id = ?").get(Number(elsewhere.j.id)) as any).q === 3, `${dec.s} ${item(A).quantity_on_hand}`);
    const legacy = await call("POST", `/api/inventory/scan`, { barcode_value: BOX_A, action: "lookup_only" }, OWNER.token, labId);
    check("3c. the older scan route finds it in the location being worked in", legacy.s === 200 && legacy.j.item?.id === A, `${legacy.s} ${JSON.stringify(legacy.j).slice(0, 120)}`);
    const count = await call("GET", `/api/inventory/items/by-barcode?barcode=${encodeURIComponent(BOX_A)}`, undefined, OWNER.token, labId);
    check("3d. the Scan to count lookup finds it too", count.s === 200 && count.j.item?.id === A, `${count.s}`);
    const staffLook = await scan(BOX_A, "lookup_only", STAFF);
    check("3e. a Staff login's scan finds it (a lookup is everyday work)", staffLook.s === 200 && staffLook.j.item?.id === A, `${staffLook.s}`);
    const rec = await call("POST", `/api/inventory/${A}/receive`, { received_qty: 5, received_lot_number: look.j.gs1.lot, received_expiration_date: look.j.gs1.expiry }, OWNER.token, labId);
    check("3f. receiving with the scanned lot and expiry records lot ABC123, expiry 2005-01-01",
      rec.s === 200 && rec.j.receipt?.received_lot_number === "ABC123" && rec.j.receipt?.received_expiration_date === "2005-01-01", `${rec.s} ${JSON.stringify(rec.j.receipt)}`);
    const unknown = await scan("]d20110012345678902");
    check("3g. a GTIN no item has (5.6.3.3's 10012345678902) stays unknown: 404, read but not matched", unknown.s === 404 && unknown.j.gs1?.gtin === "10012345678902", `${unknown.s}`);

    // 4. variable-length lot followed by <GS>; the separator missing
    await attach(OWNER, B, "03812345678908");
    const withGs = await scan(BOX_B);
    check("4a. figure 5.11.2-2 with <GS> after the lot: item found, lot ABCD123456 (not swallowing AI 410)",
      withGs.s === 200 && withGs.j.item?.id === B && withGs.j.gs1?.lot === "ABCD123456", `${withGs.s} ${JSON.stringify(withGs.j.gs1)}`);
    const noGs = await scan(BOX_B_NO_GS, "decrement");
    check("4b. the same string with the separator missing is refused with a reason (gs1_error), no item, no stock moved",
      noGs.s === 404 && typeof noGs.j.gs1_error === "string" && !noGs.j.gs1 && item(B).quantity_on_hand === 4, `${noGs.s} ${JSON.stringify(noGs.j)}`);

    // 5. day 00 (3.4.7: "130200" is 2013 February 28, "160200" is 2016 February 29)
    const d00a = await scan("]d2" + "0103812345678908" + "17130200");
    const d00b = await scan("]d2" + "0103812345678908" + "17160200");
    check("5. an expiry with day 00 is the month's last day: 2013-02-28 and 2016-02-29", d00a.j.gs1?.expiry === "2013-02-28" && d00b.j.gs1?.expiry === "2016-02-29", `${d00a.j.gs1?.expiry} ${d00b.j.gs1?.expiry}`);

    // 6. the item form's edit
    const full = (id: number) => sqlite.prepare("SELECT * FROM inventory_items WHERE id = ?").get(id) as any;
    const { gtin: _g, ...withoutGtin } = full(B);
    const keep = await call("PUT", `/api/inventory/${B}`, { ...withoutGtin, notes: "moved shelf" }, OWNER.token, labId);
    check("6a. an edit that leaves the GTIN out keeps it", keep.s === 200 && item(B).gtin === "03812345678908", `${keep.s} ${item(B).gtin}`);
    const clash = await call("PUT", `/api/inventory/${B}`, { ...full(B), gtin: "04012345678901" }, OWNER.token, labId);
    check("6b. an edit to a GTIN another item here holds is refused (409)", clash.s === 409 && item(B).gtin === "03812345678908", `${clash.s}`);
    const cleared = await call("PUT", `/api/inventory/${B}`, { ...full(B), gtin: "" }, OWNER.token, labId);
    const lastB = gtinAudits(B).at(-1);
    check("6c. an edit with the GTIN blank removes it, audited", cleared.s === 200 && item(B).gtin == null && JSON.parse(lastB?.after_json || "{}").gtin === null && /removed/.test(lastB?.entity_label || ""), `${cleared.s} ${JSON.stringify(lastB)}`);
    const byForm = await call("PUT", `/api/inventory/${B}`, { ...full(B), gtin: BOX_B }, OWNER.token, labId);
    check("6d. a whole scanned barcode in the GTIN box is saved as its GTIN", byForm.s === 200 && item(B).gtin === "03812345678908", `${byForm.s} ${item(B).gtin}`);
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
