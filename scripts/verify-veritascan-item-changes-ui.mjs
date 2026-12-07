// scripts/verify-veritascan-item-changes-ui.mjs
//
// Browser receipt for labs seeing our changes to VeritaScan items (B32, owner direction 2026-12-07; server/
// veritascanItemChanges.ts, client/src/components/ScanItemChanges.tsx). On a local server with a scratch DB: made-up people
// and labs only.
//   U1. VeritaScan: a lab created before the 2026-12-03 reference check reads "173 items were updated since Dec 3, 2026"
//   U2. the list: item, day and summary, the first 20 and then all; one marked reviewed from the list (stored, audited)
//   U3. a scan: a changed item carries "Updated Dec 3, 2026"; opened, it says what changed and that the answer is kept;
//       marked reviewed there, the mark goes; an item already reviewed has none; the recorded answers are unchanged
//   U4. a wording change shows before and after (the list's response altered in the browser: no wording change is on file)
//   U5. a Staff login and a view-only reviewer read the banner and the marks with no Mark button; no coworker's name
//   U6. dark mode and phone width: banner, list and mark; no sideways scroll of the page
//   U7. mark all, after a confirmation: nothing left to review, the banner becomes one line
//   U8. a lab created after the change shows no banner
// Screenshots b32_*.png. Run: PW_BASE=http://127.0.0.1:5232 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-veritascan-item-changes-ui.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail && !cond ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const withDb = (fn) => { const db = new Database(process.env.SCRATCH_DB); db.pragma("foreign_keys = OFF"); try { return fn(db); } finally { db.close(); } };
const sql = (q, ...a) => withDb((db) => (/^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid));
const insert = (table, values) => withDb((db) => {
  const row = { ...values };
  for (const c of db.prepare(`PRAGMA table_info(${table})`).all()) if (c.notnull && c.dflt_value == null && !(c.name in row) && c.name !== "id") row[c.name] = /_at$|date/i.test(c.name) ? "2026-11-10T00:00:00Z" : /INT|REAL/.test(c.type) ? 0 : "made-up";
  const keys = Object.keys(row);
  return Number(db.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map((k) => "@" + k).join(",")})`).run(row).lastInsertRowid);
});
const pw = ["Scan", "Changes", "32!"].join("-");
const stamp = Date.now();
const register = async (tag, name) => {
  const email = `b32-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital' WHERE email = ?", email);
  return { email, name, token: r.body.token, id: sql("SELECT id FROM users WHERE email = ?", email).id };
};
const member = (lab, u, role = "staff") => sql("INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, '{}', 'active', 0, datetime('now'), datetime('now'), datetime('now'))", lab, u.id, role);
const provision = async (owner, name) => {
  const lab = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: name, plan: "hospital" })).body.labId;
  sql("UPDATE labs SET has_completed_onboarding = 1, lab_name = ?, clia_number = ?, is_demo = 0, plan = 'hospital', subscription_status = 'active' WHERE id = ?", name, `22D${String((stamp + lab) % 10000000).padStart(7, "0")}`, lab);
  return lab;
};

// Made-up people and labs on the scratch DB only. Lab A began before the 2026-12-03 reference check; lab N began after it.
const owner = await register("owner", "Avery Owner"), editor = await register("editor", "Ed Editor"), staff = await register("staff", "Stef Staff"), reviewer = await register("reviewer", "Vic Viewer");
const newOwner = await register("newowner", "Nia Newlab");
const A = await provision(owner, "Made-up Lakeside Lab"), N = await provision(newOwner, "Made-up Newfield Lab");
sql("UPDATE labs SET created_at = '2026-11-01T14:00:00.000Z' WHERE id = ?", A);
member(A, editor); member(A, staff); member(A, reviewer);
const staffLab = sql("SELECT id FROM staff_labs WHERE tier2_lab_id = ?", A)?.id ?? insert("staff_labs", { user_id: owner.id, tier2_lab_id: A, lab_name: "Made-up Lakeside Lab" });
const emp = insert("staff_employees", { user_id: owner.id, lab_id: staffLab, tier2_lab_id: A, first_name: "Stef", last_name: "Staff", status: "active" });
const seat = (u, type, perms, roster = null) => insert("user_seats", { owner_user_id: owner.id, seat_email: u.email, seat_user_id: u.id, status: "active", permissions: JSON.stringify(perms), invite_token: `b32-${stamp}-${u.id}`, lab_id: A, seat_type: type, staff_employee_id: roster, invited_at: "2026-11-01", accepted_at: "2026-11-01" });
seat(editor, "active", { mode: "edit_all" }); seat(staff, "staff_portal", {}, emp); seat(reviewer, "view_only", { mode: "view_all" });
const scan = (await call("POST", `/api/labs/${A}/veritascan/scans`, { name: "Made-up Annual 2026" }, editor.token)).body.id;
await call("PUT", `/api/labs/${A}/veritascan/scans/${scan}/items`, { items: [{ itemId: 1, status: "Compliant", notes: "Made-up: QC policy binder" }, { itemId: 2, status: "Needs Attention", dueDate: "2027-01-15" }, { itemId: 3, status: "Compliant" }] }, editor.token);
const answers = () => JSON.stringify(withDb((db) => db.prepare("SELECT item_id, status, notes, owner, due_date, updated_at FROM veritascan_items WHERE scan_id = ? ORDER BY item_id").all(scan)));
const answers0 = answers();
const marks = (lab = A) => sql("SELECT COUNT(*) AS n FROM veritascan_item_change_reviews WHERE lab_id = ?", lab).n;

const browser = await chromium.launch();
const openAs = async (who, lab, p, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1440, height: 950 }, colorScheme: opts.colorScheme || "light" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => check("no page error", false, String(e)));
  if (opts.route) await page.route("**/veritascan/item-changes", opts.route);
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, who.token]);
  await page.evaluate(([t, u, l, dark]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u.user || u)); localStorage.setItem("veritas_active_lab_id", String(l)); if (dark) { localStorage.setItem("theme", "dark"); localStorage.setItem("vite-ui-theme", "dark"); localStorage.setItem("veritas-theme", "dark"); } }, [who.token, me, lab, opts.colorScheme === "dark"]);
  await page.goto(`${BASE}${p}`, { waitUntil: "networkidle" });
  if (opts.colorScheme === "dark") await page.evaluate(() => document.documentElement.classList.add("dark"));
  return page;
};
const tid = (id) => `[data-testid="${id}"]`;
const text = async (page, s) => (await page.locator(s).first().innerText()).replace(/\s+/g, " ").trim();
const until = async (fn, ms = 10000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 150)); } return false; };
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
// What sticks out past the right edge, for a failure's detail.
const wide = (page) => page.evaluate(() => { const vw = document.documentElement.clientWidth; return [...document.querySelectorAll("body *")].filter((el) => el.getBoundingClientRect().right > vw + 1).slice(-4).map((el) => `${el.tagName}[${el.getAttribute("data-testid") || String(el.className).slice(0, 40)}] ${(el.textContent || "").trim().slice(0, 30)}`).join(" | "); });
const HOME = `/labs/${A}/veritascan-app`, SCAN = `/labs/${A}/veritascan-app/${scan}`;
const shot = async (page, name, sel) => { if (sel) { await page.locator(sel).first().scrollIntoViewIfNeeded(); await page.evaluate(() => window.scrollBy(0, -90)); } await page.screenshot({ path: `${OUT}/${name}` }); };

// U1
let page = await openAs(editor, A, HOME);
await page.waitForSelector(tid("scan-changes-banner"), { timeout: 30000 });
check("U1. VeritaScan says how many items were updated and since when", (await text(page, tid("scan-changes-headline"))) === "173 items were updated since Dec 3, 2026", await text(page, tid("scan-changes-headline")));
check("U1. it says answers are kept and how to clear it", /Answers you recorded are kept as they were/.test(await text(page, tid("scan-changes-banner"))) && (await page.locator(tid("scan-changes-mark-all")).count()) === 1);
await shot(page, "b32_banner_light.png");

// U2
await page.click(tid("scan-changes-toggle"));
await page.waitForSelector(tid("scan-changes-list"));
const firstRows = await page.locator(`${tid("scan-changes-list")} li`).count();
check("U2. the list shows the first 20, each with the item, the day and the summary", firstRows === 20 && /Item 1 Written QC policy documented.*Dec 3, 2026: COLA reference updated; AABB reference updated/.test(await text(page, tid("change-2026-12-03-1"))), `${firstRows} ${await text(page, tid("change-2026-12-03-1"))}`);
await page.click(tid("scan-changes-show-all"));
check("U2. and all 173 on asking", await until(async () => (await page.locator(`${tid("scan-changes-list")} li`).count()) === 173));
await page.click(tid("scan-changes-show-all"));
await shot(page, "b32_list_light.png", tid("scan-changes-list"));
await page.click(tid("change-mark-2026-12-03-1"));
check("U2. one marked reviewed from the list: the count drops, stored under the editor, audited", await until(async () => (await text(page, tid("scan-changes-headline"))).startsWith("172 items"))
  && sql("SELECT reviewed_by_user_id AS u FROM veritascan_item_change_reviews WHERE lab_id = ? AND change_id = '2026-12-03-1'", A)?.u === editor.id
  && sql("SELECT COUNT(*) AS n FROM audit_log WHERE entity_type = 'scan_item_change_review' AND entity_id = ?", String(A)).n === 1);

// U3
page = await openAs(editor, A, SCAN);
await page.waitForSelector(tid("item-updated-2"), { timeout: 30000 });
check("U3. a changed item on a scan carries Updated with the day; the one already reviewed doesn't", (await text(page, tid("item-updated-toggle-2"))) === "Updated Dec 3, 2026" && (await page.locator(tid("item-updated-1")).count()) === 0);
check("U3. the scan shows the banner too", (await text(page, tid("scan-changes-headline"))) === "172 items were updated since Dec 3, 2026");
await page.click(tid("item-updated-toggle-2"));
await page.waitForSelector(tid("item-updated-detail-2"));
check("U3. opened, it says what changed and that the answer is kept", /Dec 3, 2026: COLA reference updated; AABB reference updated/.test(await text(page, tid("item-updated-detail-2"))) && /The answer recorded on this item is kept as it was/.test(await text(page, tid("item-updated-detail-2"))));
await shot(page, "b32_item_mark_light.png", tid("item-updated-2"));
await page.click(tid("item-updated-mark-2"));
check("U3. marked reviewed on the item: the mark goes, the banner counts one fewer", await until(async () => (await page.locator(tid("item-updated-2")).count()) === 0) && await until(async () => (await text(page, tid("scan-changes-headline"))).startsWith("171 items")) && marks() === 2);
check("U3. the answers recorded on the scan are exactly as they were", answers() === answers0);

// U4 (the response altered in the browser only: no wording change is on file yet)
const wordingRoute = async (route) => {
  const res = await route.fetch();
  const j = await res.json();
  const c = j.changes.find((x) => x.itemId === 4);
  if (c) { c.summary = "Wording clarified"; c.wording = { before: "Made-up earlier wording: corrective action documented when QC fails?", after: c.question }; }
  await route.fulfill({ response: res, json: j });
};
page = await openAs(editor, A, SCAN, { route: wordingRoute });
await page.waitForSelector(tid("item-updated-4"), { timeout: 30000 });
await page.click(tid("item-updated-toggle-4"));
check("U4. a wording change shows what it was and what it is now", /Was: Made-up earlier wording: corrective action documented when QC fails\? Now: Corrective action documented whenever QC results fall outside/.test(await text(page, tid("item-updated-detail-4"))), await text(page, tid("item-updated-detail-4")));
await shot(page, "b32_wording_light.png", tid("item-updated-4"));

// U5
for (const [who, u] of [["a Staff login", staff], ["a view-only reviewer", reviewer]]) {
  page = await openAs(u, A, SCAN);
  await page.waitForSelector(tid("item-updated-5"), { timeout: 30000 });
  await page.click(tid("item-updated-toggle-5"));
  await page.click(tid("scan-changes-toggle"));
  await page.click(tid("scan-changes-history-toggle"));
  const body = await page.locator("body").innerText();
  check(`U5. ${who} reads the banner and the marks with no Mark button`, (await page.locator(tid("item-updated-mark-5")).count()) === 0 && (await page.locator(tid("scan-changes-mark-all")).count()) === 0 && (await page.locator(tid("change-mark-2026-12-03-5")).count()) === 0);
  if (u === staff) check("U5. the Staff login sees who reviewed only as Reviewed, no coworker's name", !/Ed Editor/.test(body) && /Reviewed on Dec \d+, 20\d\d/.test(await text(page, tid("change-reviewed-2026-12-03-1"))), await text(page, tid("change-reviewed-2026-12-03-1")));
  else check("U5. the view-only reviewer sees who reviewed", /Reviewed by Ed Editor on/.test(await text(page, tid("change-reviewed-2026-12-03-1"))));
}

// U6
page = await openAs(editor, A, HOME, { colorScheme: "dark" });
await page.waitForSelector(tid("scan-changes-banner"), { timeout: 30000 });
await shot(page, "b32_banner_dark.png");
await page.click(tid("scan-changes-toggle"));
await shot(page, "b32_list_dark.png", tid("scan-changes-list"));
check("U6. dark mode: the banner is dark", await page.evaluate(() => document.documentElement.classList.contains("dark")) && await page.locator(tid("scan-changes-banner")).evaluate((el) => { const m = getComputedStyle(el).backgroundColor.match(/\d+/g).map(Number); return m[0] + m[1] + m[2] < 200; }));
page = await openAs(editor, A, SCAN, { colorScheme: "dark" });
await page.waitForSelector(tid("item-updated-5"), { timeout: 30000 });
await page.click(tid("item-updated-toggle-5"));
await shot(page, "b32_item_mark_dark.png", tid("item-updated-5"));
for (const scheme of ["light", "dark"]) {
  page = await openAs(editor, A, HOME, { viewport: { width: 390, height: 844 }, colorScheme: scheme });
  await page.waitForSelector(tid("scan-changes-banner"), { timeout: 30000 });
  await page.click(tid("scan-changes-toggle"));
  check(`U6. phone width (${scheme}): the banner and list fit, no sideways scroll`, (await sideways(page)) <= 0, `${await sideways(page)}px: ${await wide(page)}`);
  await shot(page, `b32_phone_list_${scheme}.png`, tid("scan-changes-banner"));
  page = await openAs(editor, A, SCAN, { viewport: { width: 390, height: 844 }, colorScheme: scheme });
  await page.waitForSelector(tid("item-updated-5"), { timeout: 30000 });
  await page.click(tid("item-updated-toggle-5"));
  check(`U6. phone width (${scheme}): an item's mark fits, no sideways scroll`, (await sideways(page)) <= 0, `${await sideways(page)}px`);
  await shot(page, `b32_phone_item_${scheme}.png`, tid("item-updated-5"));
}

// U7
page = await openAs(editor, A, HOME);
await page.waitForSelector(tid("scan-changes-banner"), { timeout: 30000 });
await page.click(tid("scan-changes-mark-all"));
check("U7. Mark all asks first, naming the count", /Mark all 171 reviewed under your name today\?/.test(await text(page, tid("scan-changes-confirm-all"))) && marks() === 2);
await shot(page, "b32_mark_all_confirm_light.png");
await page.click(tid("scan-changes-confirm-all-yes"));
check("U7. then every update is reviewed and the banner becomes one line", await until(async () => (await page.locator(tid("scan-changes-all-reviewed")).count()) === 1) && marks() === 173 && (await page.locator(tid("scan-changes-banner")).count()) === 0);
await page.click(tid("scan-changes-history-toggle"));
await shot(page, "b32_all_reviewed_light.png");
page = await openAs(editor, A, SCAN);
await page.waitForSelector(tid("scan-show"), { timeout: 30000 }).catch(() => {});
check("U7. no item of the scan is marked Updated any more", (await page.locator('[data-testid^="item-updated-"]').count()) === 0 && answers() === answers0);

// U8
page = await openAs(newOwner, N, `/labs/${N}/veritascan-app`);
await page.waitForSelector("h1", { timeout: 30000 });
await page.waitForTimeout(1500);
check("U8. a lab created after the change shows no banner", (await page.locator(tid("scan-changes-banner")).count()) === 0 && (await page.locator(tid("scan-changes-all-reviewed")).count()) === 0);

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
