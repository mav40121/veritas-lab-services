// scripts/verify-stock-levels-gs1-ui.mjs
// Gate 3 browser receipt for B18 (VeritaStock typed minimum / maximum, and manufacturers' GS1 barcodes). Run against a LOCAL
// production build on a scratch database with made-up people and items (it registers a person and provisions a location, so it
// refuses any other host). Usage:
//   PW_BASE=http://localhost:5199 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-stock-levels-gs1-ui.mjs
// Set PW_STOCK=1 when the server runs as the VeritaStock deployment (STOCK_DEPLOYMENT=true): the same flows, plus the
// de-lab rule on the new text.
// In a real browser: the item form takes a minimum and maximum (refusing a bad pair), the list then shows them with the
// calculated par beside them; on Receiving a keyboard-style scanner's GS1 string (Ctrl+] as the separator, Enter at the end)
// with an unknown GTIN asks which item it is, attaches it and fills lot and expiry; a GS1 DataMatrix photographed through the
// scanner's camera-capture path is decoded by the repo's own barcode library and fills them too; on the inventory page an
// unknown GTIN can start a new item with GTIN, lot and expiry filled in. Light, dark and phone.
// The element strings are GS1 General Specifications Release 24.0 examples (figure 5.1-8, figure 5.11.2-2).
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const ZX = require("@zxing/library");
const BASE = process.env.PW_BASE || "http://localhost:5199", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
const STOCK = process.env.PW_STOCK === "1";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required.");
const PW = ["Levels", "scan", "made", "up", "77!"].join("-");
const GS = "\u001d";
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, p, body, token, lab) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not JSON */ }
  return { s: r.status, j };
};
const scratch = (fn) => { const d = new Database(process.env.SCRATCH_DB); try { return fn(d); } finally { d.close(); } };
const tag = STOCK ? "stock" : "suite";
const shots = [];
const shot = async (page, name, locator) => {
  const file = path.join(OUT, `b18-${tag}-${name}.png`);
  if (locator) await locator.screenshot({ path: file, animations: "disabled" }); else await page.screenshot({ path: file, animations: "disabled" });
  shots.push(file);
};

// ── A made-up location with three made-up items ──────────────────────────────
const stamp = Date.now();
const email = `b18-ui-${tag}-${stamp}@example.test`;
const u = (await call("POST", "/api/auth/register", { email, password: PW, name: "Made Up Buyer", hipaa_acknowledged: true })).j;
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up Location", plan: "hospital" })).j.labId;
scratch((d) => {
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email = ?").run(email);
  d.prepare("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?").run(labId);
});
const T = u.token;
const mk = async (body) => (await call("POST", `/api/labs/${labId}/inventory`, body, T, labId)).j;
const reagent = await mk({ item_name: "Made-up reagent pack", vendor: "Made-up vendor", quantity_on_hand: 20, usage_unit: "test", burn_rate: 2, lead_time_days: 5, safety_stock_days: 3, desired_days_of_stock: 30, category: STOCK ? "Supply" : "Reagent", department: STOCK ? "Materials Management" : "Core Lab" });
const kit = await mk({ item_name: "Made-up assay kit", vendor: "Made-up vendor", quantity_on_hand: 6, usage_unit: "kit", on_order_qty: 10, category: STOCK ? "Supply" : "Reagent", department: STOCK ? "Materials Management" : "Core Lab" });
const ctl = await mk({ item_name: "Made-up control set", vendor: "Made-up vendor", quantity_on_hand: 2, usage_unit: "set", on_order_qty: 4, gtin: "03812345678908", category: STOCK ? "Supply" : "Reagent", department: STOCK ? "Materials Management" : "Core Lab" });
check("setup: a made-up location with three made-up items (one already carrying GTIN 03812345678908)", !!labId && reagent.id && kit.id && ctl.gtin === "03812345678908", JSON.stringify({ labId, r: reagent.id, k: kit.id, c: ctl.gtin }));

// ── A GS1 DataMatrix image, made with the repo's own barcode library (no new library) ───────────────────────────
// Figure 5.11.2-2's element strings as a manufacturer prints them: FNC1 first, FNC1 as the separator after the variable-length
// lot (5.6.3.2). The library's GS1 encoder fails under Node (its charset table), so the ECC 200 ASCII codewords are written
// here (digit pair = 130 + value, other character = ASCII + 1, FNC1 = 232, pad 129 then the 253-state pads) and the library
// adds the error correction and places the modules.
const dmCodewords = (() => {
  const cw = [232];
  const ascii = (s) => { for (let i = 0; i < s.length;) { if (/\d\d/.test(s.slice(i, i + 2))) { cw.push(130 + Number(s.slice(i, i + 2))); i += 2; } else { cw.push(s.charCodeAt(i) + 1); i += 1; } } };
  ascii("0103812345678908" + "10ABCD123456"); cw.push(232); ascii("4103898765432108");
  return cw;
})();
const dmInfo = ZX.DataMatrixSymbolInfo.lookup(dmCodewords.length, 1 /* square */, null, null, true);
const padded = [...dmCodewords];
if (padded.length < dmInfo.getDataCapacity()) padded.push(129);
while (padded.length < dmInfo.getDataCapacity()) { const pos = padded.length + 1, t = 129 + ((149 * pos) % 253) + 1; padded.push(t <= 254 ? t : t - 254); }
const dmPlacement = new ZX.DataMatrixDefaultPlacement(ZX.DataMatrixErrorCorrection.encodeECC200(String.fromCharCode(...padded), dmInfo), dmInfo.getSymbolDataWidth(), dmInfo.getSymbolDataHeight());
dmPlacement.place();
const matrix = new ZX.DataMatrixWriter().encodeLowLevel(dmPlacement, dmInfo, 0, 0);
const cells = []; for (let y = 0; y < matrix.getHeight(); y++) { const row = []; for (let x = 0; x < matrix.getWidth(); x++) row.push(matrix.get(x, y) ? 1 : 0); cells.push(row); }
// The repo's own decoder reads it back as GS1 (the camera path in the page uses the same library through html5-qrcode).
{
  const { DataMatrixDecodedBitStreamParser } = ZX;
  const back = DataMatrixDecodedBitStreamParser.decode(new Uint8Array(dmCodewords)).getText();
  check("the DataMatrix carries FNC1 first and FNC1 after the lot (decoded as <GS>)", back === GS + "0103812345678908" + "10ABCD123456" + GS + "4103898765432108", JSON.stringify(back));
}

const browser = await chromium.launch();
const errors = [];
const renderDataMatrix = async () => {
  const p = await browser.newPage();
  const m = 10, q = 4 * m, n = cells.length;
  await p.setContent(`<canvas id="c" width="${n * m + 2 * q}" height="${n * m + 2 * q}"></canvas><script>
    const cells = ${JSON.stringify(cells)}; const c = document.getElementById("c").getContext("2d");
    c.fillStyle = "#fff"; c.fillRect(0, 0, ${n * m + 2 * q}, ${n * m + 2 * q}); c.fillStyle = "#000";
    cells.forEach((r, y) => r.forEach((v, x) => { if (v) c.fillRect(${q} + x * ${m}, ${q} + y * ${m}, ${m}, ${m}); }));
  </script>`);
  const png = await p.locator("#c").screenshot();
  await p.close();
  return png;
};
const dmPng = await renderDataMatrix();
check("a GS1 DataMatrix image was made for the camera path", dmPng.length > 500, String(dmPng.length));

const open = async (route, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 950 }, colorScheme: opts.colorScheme || "light" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${BASE}/`);
  const me = (await call("GET", "/api/auth/me", undefined, T)).j;
  await page.evaluate(([tk, usr, scheme]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(usr)); localStorage.setItem(`onboarding_dismissed_${usr.id}`, "1"); localStorage.setItem("theme", scheme); }, [T, me, opts.colorScheme || "light"]);
  await page.goto(`${BASE}${route}`, { waitUntil: "networkidle" });
  return page;
};
const noSideways = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const STOCK_URL = `/labs/${labId}/veritastock`;
const RECEIVE_URL = `/labs/${labId}/veritastock/receiving`;
const deLab = async (locator, what) => { if (!STOCK) return; const t = (await locator.innerText()).toLowerCase(); check(`stock deployment: ${what} says no "lab" or "laboratory"`, !/\blab(oratory)?s?\b/.test(t), t.slice(0, 200)); };

// ── 1. Minimum and maximum on the item form ──────────────────────────────────
const page = await open(STOCK_URL);
const openEdit = async (p, name) => {
  await p.getByText(name, { exact: true }).first().click();
  await p.getByTestId("min-level-input").waitFor({ timeout: 15000 });
};
await openEdit(page, "Made-up reagent pack");
check("1a. empty minimum and maximum: the preview is the calculated par (16)", /Par Level:\s*16/.test(await page.getByTestId("levels-preview").innerText()), await page.getByTestId("levels-preview").innerText());
await page.getByTestId("min-level-input").fill("80");
await page.getByTestId("max-level-input").fill("25");
check("1b. a minimum above the maximum is refused before saving", (await page.getByTestId("levels-error").innerText()).includes("below the maximum") && await page.getByRole("button", { name: "Save Changes" }).isDisabled());
await page.getByTestId("min-level-input").fill("25");
await page.getByTestId("max-level-input").fill("80");
const prev = await page.getByTestId("levels-preview").innerText();
check("1c. typed 25 / 80: the preview reorders at 25, orders up to 80, and shows the calculated par for comparison", /at or below:\s*25/.test(prev) && /Order up to:\s*80/.test(prev) && /par 16/.test(prev), prev);
const dialog = page.getByRole("dialog");
await page.getByTestId("levels-preview").scrollIntoViewIfNeeded();
await shot(page, "levels-form");
await deLab(page.getByTestId("levels-preview"), "the levels preview");
await page.getByRole("button", { name: "Save Changes" }).click();
await page.getByText("Item updated").first().waitFor({ timeout: 10000 }).catch(() => {});
const saved = scratch((d) => d.prepare("SELECT min_level, max_level FROM inventory_items WHERE id = ?").get(reagent.id));
check("1d. saved: minimum 25, maximum 80", saved?.min_level === 25 && saved?.max_level === 80, JSON.stringify(saved));
await page.waitForTimeout(600);
const cell = page.getByTestId(`par-cell-${reagent.id}`);
await cell.waitFor({ timeout: 10000 });
const cellText = await cell.innerText();
check("1e. the list shows 25 / 80 as min / max with the calculated 16 under it", /25\s*\/\s*80/.test(cellText) && /Min \/ max/i.test(cellText) && /Calculated 16/.test(cellText), cellText);
const row = page.locator("tr", { has: cell });
check("1f. 20 on hand at a minimum of 25 is Reorder Now", (await row.innerText()).includes("Reorder Now"));
await shot(page, "levels-table", row);

// ── 2. Receiving: a keyboard-style scanner sends figure 5.1-8 with an unknown GTIN ──────────
const recv = await open(RECEIVE_URL);
const search = recv.getByTestId("receiving-search");
await search.click();
// ]d2 (figure 5.1.3-2), then (01)04012345678901 (17)050101 (10)ABC123; Ctrl+] is how a scanner types <GS>, sent here
// after the lot to show it is taken in (7.8.6.3 tolerates one), then Enter.
await recv.keyboard.type("]d20104012345678901" + "17050101" + "10ABC123");
await recv.keyboard.press("Control+BracketRight");
await recv.keyboard.press("Enter");
const unknown = recv.getByTestId("receiving-unknown-gtin");
await unknown.waitFor({ timeout: 10000 });
check("2a. an unknown GTIN asks the person to choose the item, nothing matched for them", (await unknown.innerText()).includes("No item has GTIN 04012345678901"), await unknown.innerText());
check("2b. no order is shown as matched before the person chooses", (await recv.getByTestId("receiving-scan-match").count()) === 0);
await shot(recv, "receiving-unknown-gtin");
await deLab(unknown, "the unknown-GTIN panel");
await recv.getByTestId(`receiving-choose-${kit.id}`).click();
const match = recv.getByTestId("receiving-scan-match");
await match.waitFor({ timeout: 10000 });
const kitGtin = scratch((d) => d.prepare("SELECT gtin FROM inventory_items WHERE id = ?").get(kit.id))?.gtin;
check("2c. choosing the item attaches GTIN 04012345678901 to it", kitGtin === "04012345678901", String(kitGtin));
check("2d. its open order is shown with lot ABC123 and expiry 2005-01-01 filled in from the barcode",
  (await recv.getByTestId(`receiving-lot-${kit.id}`).inputValue()) === "ABC123" && (await recv.getByTestId(`receiving-exp-${kit.id}`).inputValue()) === "2005-01-01"
    && (await recv.locator("[data-testid^='receiving-row-']").count()) === 1);
await shot(recv, "receiving-scan-match");
await deLab(match, "the scan banner");

// ── 3. The camera path: a GS1 DataMatrix photo through the scanner's capture input ──────────
await recv.getByTestId("receiving-scan-clear").click();
await recv.getByTestId("receiving-scan-button").click();
await recv.getByTestId("scan-capture-input").setInputFiles({ name: "box.png", mimeType: "image/png", buffer: dmPng });
await recv.getByTestId(`receiving-lot-${ctl.id}`).waitFor({ timeout: 20000 }).catch(() => {});
await recv.waitForFunction((id) => document.querySelectorAll("[data-testid^='receiving-row-']").length === 1 && !!document.querySelector(`[data-testid='receiving-row-${id}']`), ctl.id, { timeout: 20000 }).catch(() => {});
const ctlLot = await recv.getByTestId(`receiving-lot-${ctl.id}`).inputValue().catch(() => "");
check("3. the DataMatrix photo is decoded by the repo's own library and finds the item by GTIN 03812345678908, lot ABCD123456 (not swallowing AI 410)",
  ctlLot === "ABCD123456", `lot=${JSON.stringify(ctlLot)}`);
await shot(recv, "receiving-datamatrix-photo");

// ── 4. Inventory page scanner: an unknown GTIN can start a new item ──────────
const inv = await open(STOCK_URL);
await inv.getByTestId("open-scanner-button").click();
const typed = inv.getByTestId("scan-typed-input");
await typed.waitFor({ timeout: 10000 });
await typed.click();
await inv.keyboard.type("]d20110012345678902" + "17160200");
await inv.keyboard.press("Enter");
const unk = inv.getByTestId("scan-unknown-gtin");
await unk.waitFor({ timeout: 10000 });
check("4a. the scanner shows an unknown GTIN (5.6.3.3's 10012345678902) and matches nothing", (await unk.innerText()).includes("10012345678902"), await unk.innerText());
await shot(inv, "scanner-unknown-gtin");
await inv.getByTestId("scan-add-item-from-gtin").click();
await inv.getByTestId("gtin-input").waitFor({ timeout: 10000 });
check("4b. Add as a new item opens the form with GTIN 10012345678902 and expiry 2016-02-29 (day 00, 3.4.7) filled in",
  (await inv.getByTestId("gtin-input").inputValue()) === "10012345678902" && (await inv.locator("input[type=date]").first().inputValue()) === "2016-02-29",
  `${await inv.getByTestId("gtin-input").inputValue()} ${await inv.locator("input[type=date]").first().inputValue()}`);
await inv.keyboard.press("Escape");

// ── 5. Dark and phone ─────────────────────────────────────────────────────────
const dark = await open(STOCK_URL, { colorScheme: "dark" });
check("5a. dark: the page is dark", await dark.evaluate(() => document.documentElement.classList.contains("dark")));
const darkCell = dark.getByTestId(`par-cell-${reagent.id}`);
await darkCell.waitFor({ timeout: 10000 });
await shot(dark, "levels-table-dark", dark.locator("tr", { has: darkCell }));
await openEdit(dark, "Made-up reagent pack");
await dark.getByTestId("levels-preview").scrollIntoViewIfNeeded();
await shot(dark, "levels-form-dark");
const darkRecv = await open(RECEIVE_URL, { colorScheme: "dark" });
await darkRecv.getByTestId("receiving-search").click();
await darkRecv.keyboard.type("]d20104012345678901" + "17050101" + "10ABC123");
await darkRecv.keyboard.press("Enter");
await darkRecv.getByTestId("receiving-scan-match").waitFor({ timeout: 10000 });
check("5b. dark: the attached GTIN now matches straight away", (await darkRecv.getByTestId(`receiving-lot-${kit.id}`).inputValue()) === "ABC123");
await shot(darkRecv, "receiving-scan-match-dark");

const phone = await open(RECEIVE_URL, { viewport: { width: 390, height: 844 } });
await phone.getByTestId("receiving-search").click();
await phone.keyboard.type("]d20104012345678901" + "17050101" + "10ABC123");
await phone.keyboard.press("Enter");
await phone.getByTestId("receiving-scan-match").waitFor({ timeout: 10000 });
check("5c. phone: the scan banner fits with no sideways scroll", await noSideways(phone));
await shot(phone, "receiving-phone");
const phoneInv = await open(STOCK_URL, { viewport: { width: 390, height: 844 } });
await openEdit(phoneInv, "Made-up reagent pack");
await phoneInv.getByTestId("min-level-input").scrollIntoViewIfNeeded();
check("5d. phone: the item form's minimum and maximum fit with no sideways scroll", await noSideways(phoneInv));
await shot(phoneInv, "levels-form-phone");

check("no page errors", errors.length === 0, errors.join(" | ").slice(0, 400));
await browser.close();
console.log(`screenshots: ${shots.length}`);
for (const s of shots) console.log(`  ${s}`);
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
