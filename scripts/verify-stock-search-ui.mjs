// scripts/verify-stock-search-ui.mjs
// Gate 3 receipt for REQ-192 (Heywood, Jasmin Santiago 2026-12-17: "is there a search function that can be added?
// Scrolling up and down is kind of taking way too long looking for items."). Run against a LOCAL production build on a
// scratch database with a made-up lab (it registers a person and provisions a lab, so it refuses any other host). Usage:
//   PW_BASE=http://localhost:5199 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-stock-search-ui.mjs
// In a real browser: the VeritaStock list's search box narrows the table by name, catalog number, item number, vendor,
// lot and barcode; the count follows; it works with the Department filter; a search with no match says so and Show all
// items clears it; the X, Escape and Clear Filters clear it. Light, dark and phone. On main there is no search box, so
// the first check fails there.
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5199", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required.");
const PW = ["Stock", "search", "made", "up", "42!"].join("-");
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not JSON */ }
  return { s: r.status, j };
};
const scratch = (fn) => { const d = new Database(process.env.SCRATCH_DB); try { return fn(d); } finally { d.close(); } };
const shots = [];
const shot = async (page, name) => { const file = path.join(OUT, `stock-search-${name}.png`); await page.screenshot({ path: file, animations: "disabled" }); shots.push(file); };

// ── A made-up lab with made-up items ─────────────────────────────────────────
const stamp = Date.now();
const email = `stock-search-${stamp}@example.test`;
const u = (await call("POST", "/api/auth/register", { email, password: PW, name: "Made Up Buyer", hipaa_acknowledged: true })).j;
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up Search Lab", plan: "hospital" })).j.labId;
scratch((d) => {
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email = ?").run(email);
  d.prepare("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?").run(labId);
});
const who = { token: u.token, labId };
const ITEMS = [
  { item_name: "Made-up Troponin Reagent Kit", catalog_number: "MU-55501", vendor: "Made-up Diagnostics Inc", lot_number: "MULOT-7", department: "Core Lab", category: "Reagent" },
  { item_name: "Made-up Troponin Calibrator", catalog_number: "MU-55502", vendor: "Made-up Diagnostics Inc", lot_number: "MULOT-8", department: "Core Lab", category: "Calibrator" },
  { item_name: "Made-up Gram Stain Set", catalog_number: "MU-70010", vendor: "Made-up Micro Supply", lot_number: "MULOT-7", department: "Microbiology", category: "Reagent" },
  { item_name: "Made-up SST Tube 5 mL", catalog_number: "MU-36798", vendor: "Made-up Tube Company", lot_number: "MULOT-9", department: "Core Lab", category: "Supply" },
  { item_name: "Made-up Blood Culture Bottle", catalog_number: "MU-44210", vendor: "Made-up Micro Supply", lot_number: "MULOT-10", department: "Microbiology", category: "Supply" },
  { item_name: "Made-up Urine Cup", catalog_number: "MU-11111", vendor: "Made-up Tube Company", lot_number: "MULOT-11", department: "Core Lab", category: "Supply", barcode_value: "MU-BARCODE-0042" },
];
const posted = [];
for (const it of ITEMS) posted.push(await call("POST", `/api/labs/${labId}/inventory`, { ...it, quantity_on_hand: 5 }, who.token));
check("six made-up items saved", posted.every((r) => r.s === 200 || r.s === 201), JSON.stringify(posted.map((r) => r.s)));
const barcodeSaved = scratch((d) => d.prepare("SELECT barcode_value FROM inventory_items WHERE item_name = ?").get("Made-up Urine Cup"));
const hasBarcode = barcodeSaved?.barcode_value === "MU-BARCODE-0042";

const browser = await chromium.launch();
const errors = [];
const open = async (opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 950 }, colorScheme: opts.colorScheme || "light" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${BASE}/`);
  const me = (await call("GET", "/api/auth/me", undefined, who.token)).j;
  await page.evaluate(([tk, usr, scheme]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(usr)); localStorage.setItem(`onboarding_dismissed_${usr.id}`, "1"); localStorage.setItem("theme", scheme); }, [who.token, me, opts.colorScheme || "light"]);
  await page.goto(`${BASE}/labs/${labId}/veritastock`, { waitUntil: "networkidle" });
  await page.locator('[data-testid^="edit-name-"]').first().waitFor({ timeout: 20000 });
  return page;
};
const names = (page) => page.locator('[data-testid^="edit-name-"]').allInnerTexts().then((a) => a.map((s) => s.trim()).sort());
const countLine = (page) => page.getByText(/^Showing \d+ of \d+ items$/).first().innerText().catch(() => "");
const typeSearch = async (page, q) => { await page.getByTestId("stock-search").fill(q); await page.waitForTimeout(250); };
const noSideways = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const sameSet = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

const page = await open();
const box = page.getByTestId("stock-search");
check("1. the list has a search box", (await box.count()) === 1);
check("1b. its placeholder says what it searches", (await box.getAttribute("placeholder")) === "Search name, catalog #, vendor, lot, barcode", String(await box.getAttribute("placeholder")));
const all = await names(page);
check("1c. before a search, all six made-up items are listed", all.length === 6, `${all.length}`);
await shot(page, "before");

await typeSearch(page, "troponin");
check("2a. 'troponin' lists the two troponin items", sameSet(await names(page), ["Made-up Troponin Calibrator", "Made-up Troponin Reagent Kit"]), JSON.stringify(await names(page)));
check("2b. the count follows the search", (await countLine(page)) === "Showing 2 of 6 items", await countLine(page));
check("2c. Clear Filters shows while a search is typed", (await page.getByTestId("clear-filters").count()) === 1);
await shot(page, "troponin");

await typeSearch(page, "TROPONIN reagent");
check("3a. case doesn't matter and words can be in any order", sameSet(await names(page), ["Made-up Troponin Reagent Kit"]), JSON.stringify(await names(page)));
await typeSearch(page, "MU-36798");
check("3b. catalog number finds its item", sameSet(await names(page), ["Made-up SST Tube 5 mL"]), JSON.stringify(await names(page)));
await typeSearch(page, "micro supply");
check("3c. vendor finds its items", sameSet(await names(page), ["Made-up Gram Stain Set", "Made-up Blood Culture Bottle"]), JSON.stringify(await names(page)));
await typeSearch(page, "mulot-7");
check("3d. lot finds both items on that lot", sameSet(await names(page), ["Made-up Troponin Reagent Kit", "Made-up Gram Stain Set"]), JSON.stringify(await names(page)));
if (hasBarcode) {
  await typeSearch(page, "MU-BARCODE-0042");
  check("3e. barcode finds its item", sameSet(await names(page), ["Made-up Urine Cup"]), JSON.stringify(await names(page)));
} else {
  console.log("NOTE  3e. skipped: the inventory POST didn't store barcode_value on this build");
}

// With the Department filter.
await typeSearch(page, "mulot-7");
await page.getByTestId("filter-dept-select").click();
await page.getByRole("option", { name: "Microbiology" }).click();
await page.waitForTimeout(250);
check("4a. search and Department together narrow to one", sameSet(await names(page), ["Made-up Gram Stain Set"]), JSON.stringify(await names(page)));
await page.getByTestId("clear-filters").click();
await page.waitForTimeout(250);
check("4b. Clear Filters clears the search and the department", (await box.inputValue()) === "" && (await names(page)).length === 6, `box='${await box.inputValue()}' rows=${(await names(page)).length}`);

// No match.
await typeSearch(page, "zz-no-such-item");
const empty = await page.getByTestId("inventory-empty-message").innerText().catch(() => "");
check("5a. a search with no match says so and names the search", empty.includes('search ("zz-no-such-item")') && empty.includes("6 items are hidden"), empty);
await shot(page, "no-match");
await page.getByTestId("inventory-show-all").click();
await page.waitForTimeout(250);
check("5b. Show all items clears the search", (await box.inputValue()) === "" && (await names(page)).length === 6);

// The X and Escape.
await typeSearch(page, "troponin");
await page.getByTestId("stock-search-clear").click();
await page.waitForTimeout(250);
check("6a. the X clears the search", (await box.inputValue()) === "" && (await names(page)).length === 6);
await typeSearch(page, "troponin");
await box.press("Escape");
await page.waitForTimeout(250);
check("6b. Escape clears the search", (await box.inputValue()) === "" && (await names(page)).length === 6);
check("6c. with nothing typed, the X isn't shown", (await page.getByTestId("stock-search-clear").count()) === 0);
check("6d. one clear button only: the box is a text input, so the browser adds no clear button of its own", (await box.getAttribute("type")) === "text", String(await box.getAttribute("type")));

// Dark and phone.
const dark = await open({ colorScheme: "dark" });
await typeSearch(dark, "troponin");
check("7a. dark: the page is dark", await dark.evaluate(() => document.documentElement.classList.contains("dark")));
check("7b. dark: the search narrows the list", (await names(dark)).length === 2);
await shot(dark, "troponin-dark");
const phone = await open({ viewport: { width: 390, height: 844 } });
await phone.getByTestId("stock-search").scrollIntoViewIfNeeded();
await typeSearch(phone, "micro");
check("7c. phone: the search narrows the list", (await names(phone)).length === 2, `${(await names(phone)).length}`);
check("7d. phone: no sideways scroll", await noSideways(phone));
await shot(phone, "micro-phone");

check("8. no page errors", errors.length === 0, errors.join(" | ").slice(0, 400));
await browser.close();
console.log(`screenshots: ${shots.length}`);
for (const s of shots) console.log(`  ${s}`);
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
