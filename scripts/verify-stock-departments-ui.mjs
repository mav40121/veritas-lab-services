// scripts/verify-stock-departments-ui.mjs
// Gate 3 receipt for REQ-198 (Heywood, Jasmin Santiago 2026-12-21: "can I add another department for the stock portion? so
// we also order things for the outpatient draw room."). Run against a LOCAL production build on a scratch database with
// made-up labs (it registers a person and provisions labs, so it refuses any other host). Usage:
//   PW_BASE=http://localhost:5199 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-stock-departments-ui.mjs
// In a real browser: "Add a department" on the item form takes a typed name; the item saves under it; the Department
// filter, "Working in" and the next item's list all offer it; an existing name in other capitals is reused; a blank name
// can't be saved; an item moves to it on Edit; "Working in" remembers it after a reload; the order list follows it; a
// second lab isn't offered it. Light, dark and phone. On main there is no "Add a department", so check 1 fails there.
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5199", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required.");
const PW = ["Stock", "department", "made", "up", "42!"].join("-");
const BUILT_IN = ["Core Lab", "Chemistry", "Hematology", "Blood Bank", "Microbiology", "Urinalysis", "Point of Care", "Genetics"];
const DRAW = "Outpatient Draw Room", ADD = "Add a department...";
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not JSON */ }
  return { s: r.status, j };
};
const scratch = (fn) => { const d = new Database(process.env.SCRATCH_DB); try { return fn(d); } finally { d.close(); } };
const shots = [];
const shot = async (page, name) => { const file = path.join(OUT, `stock-departments-${name}.png`); await page.screenshot({ path: file, animations: "disabled" }); shots.push(file); };

// ── Two made-up labs with made-up items ──────────────────────────────────────
const lab = async (tag) => {
  const email = `stock-dept-${tag}-${Date.now()}@example.test`;
  const u = (await call("POST", "/api/auth/register", { email, password: PW, name: "Made Up Buyer", hipaa_acknowledged: true })).j;
  const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: `Made-up Department Lab ${tag}`, plan: "hospital" })).j.labId;
  scratch((d) => {
    d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email = ?").run(email);
    d.prepare("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?").run(labId);
  });
  const posted = [];
  for (const it of [
    { item_name: "Made-up Troponin Reagent Kit", department: "Core Lab", category: "Reagent" },
    { item_name: "Made-up Gram Stain Set", department: "Microbiology", category: "Reagent" },
    { item_name: "Made-up Tourniquet", department: "Core Lab", category: "Supply" },
  ]) posted.push(await call("POST", `/api/labs/${labId}/inventory`, { ...it, quantity_on_hand: 0, burn_rate: 2, vendor: "Made-up Supply" }, u.token));
  check(`setup: lab ${tag} has three made-up items`, posted.every((r) => r.s === 200 || r.s === 201), JSON.stringify(posted.map((r) => r.s)));
  return { token: u.token, labId };
};
const A = await lab("A"), Z = await lab("Z");
const stored = (labId) => scratch((d) => d.prepare("SELECT item_name, department FROM inventory_items WHERE lab_id = ? ORDER BY id").all(labId));
const deptOf = (labId, name) => stored(labId).find((r) => r.item_name === name)?.department;

const browser = await chromium.launch();
const errors = [];
const open = async (who, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 950 }, colorScheme: opts.colorScheme || "light" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${BASE}/`);
  const me = (await call("GET", "/api/auth/me", undefined, who.token)).j;
  await page.evaluate(([tk, usr, scheme]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(usr)); localStorage.setItem(`onboarding_dismissed_${usr.id}`, "1"); localStorage.setItem("theme", scheme); }, [who.token, me, opts.colorScheme || "light"]);
  await page.goto(`${BASE}/labs/${who.labId}/veritastock`, { waitUntil: "networkidle" });
  await page.getByTestId("filter-dept-select").waitFor({ timeout: 20000 });
  return page;
};
const names = (page) => page.locator('[data-testid^="edit-name-"]').allInnerTexts().then((a) => a.map((s) => s.trim()).sort());
const options = async (page, testid) => { // open a dropdown, read it, close it
  await page.getByTestId(testid).click();
  const list = (await page.getByRole("option").allInnerTexts()).map((s) => s.trim());
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  return list;
};
const choose = async (page, testid, name) => { await page.getByTestId(testid).click(); await page.getByRole("option", { name, exact: true }).click(); await page.waitForTimeout(250); };
const dialog = (page) => page.getByRole("dialog");
const nameBox = (page) => dialog(page).locator("input").first();
const openAdd = async (page) => { await page.getByRole("button", { name: /^Add Item$/ }).first().click(); await dialog(page).waitFor(); };
const save = async (page) => { await dialog(page).getByRole("button", { name: /^(Add Item|Save Changes)$/ }).click(); await dialog(page).waitFor({ state: "hidden", timeout: 10000 }); await page.waitForTimeout(700); };

const page = await open(A);
check("1a. Working in offers the built-in departments only, before one is added", same(await options(page, "veritastock-scope-selector"), ["All departments", ...BUILT_IN]));
await openAdd(page);
const before = await options(page, "item-department-select");
check("1b. the item form offers the built-in departments, then Add a department", same(before, [...BUILT_IN, ADD]), JSON.stringify(before));

// Add one.
await choose(page, "item-department-select", ADD);
const box = page.getByTestId("item-new-department");
check("2a. choosing it opens a box to type the name", (await box.count()) === 1);
check("2b. the box is ready to type in", await box.evaluate((e) => e === document.activeElement));
await nameBox(page).fill("Made-up Butterfly Needle");
const saveBtn = dialog(page).getByRole("button", { name: /^Add Item$/ });
check("2c. a blank department name can't be saved", await saveBtn.isDisabled());
await box.fill("   ");
check("2d. spaces only can't be saved", await saveBtn.isDisabled());
await box.fill("  Outpatient   Draw Room ");
await box.scrollIntoViewIfNeeded();
await shot(page, "typing");
await save(page);
check("2e. the item is stored under the new department, spaces tidied", deptOf(A.labId, "Made-up Butterfly Needle") === DRAW, String(deptOf(A.labId, "Made-up Butterfly Needle")));

// Offered everywhere in this lab.
const filter = await options(page, "filter-dept-select");
check("3a. the Department filter offers it", filter.includes(DRAW), JSON.stringify(filter));
const working = await options(page, "veritastock-scope-selector");
check("3b. Working in offers it after the built-in ones", same(working, ["All departments", ...BUILT_IN, DRAW]), JSON.stringify(working));
await openAdd(page);
const next = await options(page, "item-department-select");
check("3c. the next item's list offers it", same(next, [...BUILT_IN, DRAW, ADD]), JSON.stringify(next));

// Typing a name already offered reuses it.
await choose(page, "item-department-select", ADD);
await nameBox(page).fill("Made-up Gauze Pad");
await page.getByTestId("item-new-department").fill("outpatient draw room");
await save(page);
check("4a. the same name in other capitals is the same department", deptOf(A.labId, "Made-up Gauze Pad") === DRAW, String(deptOf(A.labId, "Made-up Gauze Pad")));
await openAdd(page);
await choose(page, "item-department-select", ADD);
await page.getByTestId("item-department-back").click();
check("4b. Pick from the list goes back to the dropdown, unchanged", (await page.getByTestId("item-department-select").innerText()).trim() === "Core Lab");
await dialog(page).getByRole("button", { name: "Cancel" }).click();
await dialog(page).waitFor({ state: "hidden" });

// Move an existing item to it.
await page.locator('[data-testid^="edit-name-"]', { hasText: "Made-up Tourniquet" }).click();
await dialog(page).waitFor();
await choose(page, "item-department-select", DRAW);
await save(page);
check("5a. an existing item moves to it on Edit", deptOf(A.labId, "Made-up Tourniquet") === DRAW, String(deptOf(A.labId, "Made-up Tourniquet")));

// Working in it: the list, a new item's default, the reload.
await choose(page, "veritastock-scope-selector", DRAW);
const inDraw = ["Made-up Butterfly Needle", "Made-up Gauze Pad", "Made-up Tourniquet"];
check("6a. Working in it lists its items only", same(await names(page), inDraw), JSON.stringify(await names(page)));
await shot(page, "working-in");
await openAdd(page);
check("6b. a new item starts in it", (await page.getByTestId("item-department-select").innerText()).trim() === DRAW);
await dialog(page).getByRole("button", { name: "Cancel" }).click();
await dialog(page).waitFor({ state: "hidden" });
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(800);
check("6c. after a reload it is still the one worked in", (await page.getByTestId("veritastock-scope-selector").innerText()).trim() === DRAW && same(await names(page), inDraw), JSON.stringify(await names(page)));

// The order list for it.
const order = await fetch(`${BASE}/api/labs/${A.labId}/inventory/reorder-list/excel?department=${encodeURIComponent(DRAW)}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${A.token}` }, body: "{}" });
let orderText = "";
if (order.ok) {
  const ExcelJS = require("exceljs");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await order.arrayBuffer()));
  wb.eachSheet((ws) => ws.eachRow((r) => { orderText += ` ${JSON.stringify(r.values)}`; }));
}
check("7. the order list for it holds its items and not the core lab's", order.ok && orderText.includes("Made-up Tourniquet") && !orderText.includes("Made-up Troponin Reagent Kit") && !orderText.includes("Made-up Gram Stain Set"), `status ${order.status}`);

// Another lab isn't offered it.
const other = await open(Z);
check("8a. a second lab's Working in has the built-in ones only", same(await options(other, "veritastock-scope-selector"), ["All departments", ...BUILT_IN]));
await openAdd(other);
check("8b. a second lab's item form too", same(await options(other, "item-department-select"), [...BUILT_IN, ADD]));

// Dark and phone.
const dark = await open(A, { colorScheme: "dark" });
await openAdd(dark);
await choose(dark, "item-department-select", ADD);
await dark.getByTestId("item-new-department").fill("Phlebotomy");
await shot(dark, "typing-dark");
check("9a. dark: the page is dark and the box takes a name", await dark.evaluate(() => document.documentElement.classList.contains("dark")) && (await dark.getByTestId("item-new-department").inputValue()) === "Phlebotomy");
const phone = await open(A, { viewport: { width: 390, height: 844 } });
await openAdd(phone);
await choose(phone, "item-department-select", ADD);
await phone.getByTestId("item-new-department").scrollIntoViewIfNeeded();
await phone.getByTestId("item-new-department").fill("Phlebotomy");
await shot(phone, "typing-phone");
check("9b. phone: no sideways scroll", await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));

check("10. no page errors", errors.length === 0, errors.join(" | ").slice(0, 400));
await browser.close();
console.log(`screenshots: ${shots.length}`);
for (const s of shots) console.log(`  ${s}`);
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
