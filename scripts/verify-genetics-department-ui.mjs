// scripts/verify-genetics-department-ui.mjs
//
// Browser receipt (Gate 3 step 8) for Genetics on every department list (Michael 2026-12-16: "add genetics every
// place we list all departments"). On a local production build with a scratch DB and a made-up lab, never production:
//   G1. VeritaStock "Working in" lists Genetics after Point of Care, and picking it is kept after a reload
//   G2. VeritaMap build page: the Department picker lists Genetics, and picking it opens the custom instrument
//       fields with "Genetics" filled in (as Histology does)
//   G3. the built client carries Genetics on all six lists (VeritaStock, VeritaOps, VeritaShift, VeritaComp,
//       onboarding, VeritaMap's two)
// Screenshots go to OUT.
// Run: PW_BASE=http://localhost:5197 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-genetics-department-ui.mjs
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
fs.mkdirSync(OUT, { recursive: true });
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid; } finally { db.close(); } };
const pw = ["Gene", "Dept", "41!"].join("-");
const stamp = Date.now();

let LAB = 0;
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(token && LAB ? { "X-Active-Lab-Id": String(LAB) } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};

// ── Fixture: a made-up lab with one VeritaMap map ──
const email = `genetics-ui-owner-${stamp}@example.com`;
const reg = await call("POST", "/api/auth/register", { email, password: pw, name: "Made-up Owner Gene", hipaa_acknowledged: true });
const OWNER = { email, token: reg.body.token, id: Number(sql("SELECT id FROM users WHERE email = ?", email)?.id) };
sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", OWNER.id);
LAB = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: OWNER.email, labName: "Made-up Genetics Lab", plan: "hospital" })).body.labId;
sql("UPDATE labs SET has_completed_onboarding = 1, clia_number = '22D7790041', time_zone = 'America/New_York' WHERE id = ?", LAB);
const mapId = (await call("POST", `/api/labs/${LAB}/veritamap/maps`, { name: "Made-up Core" }, OWNER.token)).body.id;
check("setup: a made-up lab and an empty VeritaMap map", LAB > 0 && Number(mapId) > 0, JSON.stringify({ LAB, mapId }));

let browser;
try { browser = await chromium.launch(); } catch (e) { console.log(`INFO  bundled Chromium didn't start (${String(e.message || e).split("\n")[0]}); using channel chrome`); browser = await chromium.launch({ channel: "chrome" }); }
const openAs = async (p) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, tk]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${tk}` } })).json(), [BASE, OWNER.token]);
  await page.evaluate(([tk, usr, l]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(usr.user || usr)); localStorage.setItem("veritas_active_lab_id", String(l)); }, [OWNER.token, me, LAB]);
  await page.goto(`${BASE}${p}`, { waitUntil: "networkidle" });
  return page;
};
const shot = (page, name) => page.screenshot({ path: path.join(OUT, name), fullPage: false });
const optionTexts = (page) => page.locator('[role="option"]').allInnerTexts();

try {
  // G1. VeritaStock "Working in"
  const stock = await openAs(`/labs/${LAB}/veritastock`);
  const scope = stock.locator('[data-testid="veritastock-scope-selector"]');
  await scope.waitFor({ timeout: 30000 });
  await scope.click();
  const stockOpts = (await optionTexts(stock)).map((s) => s.trim());
  await shot(stock, "g1-veritastock-working-in.png");
  check("G1 VeritaStock Working in lists Genetics after Point of Care",
    stockOpts.indexOf("Genetics") === stockOpts.indexOf("Point of Care") + 1 && stockOpts.indexOf("Genetics") > 0, JSON.stringify(stockOpts));
  await stock.locator('[role="option"]', { hasText: /^Genetics$/ }).click();
  await stock.waitForTimeout(1500);
  await stock.reload({ waitUntil: "networkidle" });
  await scope.waitFor({ timeout: 30000 });
  const kept = (await scope.innerText()).trim();
  await shot(stock, "g1-veritastock-genetics-kept.png");
  check("G1 picking Genetics is kept after a reload", kept === "Genetics", kept);

  // G2. VeritaMap build page Department picker
  const map = await openAs(`/labs/${LAB}/veritamap-app/${mapId}/build`);
  const deptTrigger = map.locator('label:has-text("Department") + button[role="combobox"]').first();
  await deptTrigger.waitFor({ timeout: 30000 });
  await deptTrigger.click();
  const mapOpts = (await optionTexts(map)).map((s) => s.trim());
  await shot(map, "g2-veritamap-department-list.png");
  check("G2 VeritaMap Department lists Genetics (after Histology, before Other)",
    mapOpts.includes("Genetics") && mapOpts.indexOf("Genetics") === mapOpts.indexOf("Histology") + 1 && mapOpts[mapOpts.length - 1] === "Other", JSON.stringify(mapOpts));
  await map.locator('[role="option"]', { hasText: /^Genetics$/ }).click();
  const custom = map.locator('input[placeholder="Type department name…"]');
  await custom.waitFor({ timeout: 10000 });
  const typed = await custom.inputValue();
  await shot(map, "g2-veritamap-genetics-custom.png");
  check("G2 picking Genetics opens the custom instrument fields with Genetics filled in", typed === "Genetics", typed);
} finally {
  await browser.close();
}

// G3. The built client carries Genetics on all six lists
const assets = path.join(process.cwd(), "dist", "public", "assets");
const js = fs.existsSync(assets) ? fs.readdirSync(assets).filter((f) => f.endsWith(".js")).map((f) => fs.readFileSync(path.join(assets, f), "utf8")).join("\n") : "";
const has = (re) => re.test(js);
const lists = {
  veritastock: /"Urinalysis","Point of Care","Genetics"\]/,
  veritaops: /"Point of Care","Molecular","Genetics"\]/,
  veritashift: /"AP","Phlebotomy","Genetics","Other"\]/,
  veritacomp: /"Flow Cytometry","Genetics","Manual Procedures","Other"\]/,
  onboarding: /"Microbiology","Genetics","Other"\]/,
  veritamapOrder: /"Manual Procedures","Histology","Genetics"\]/,
  veritamapNoLibrary: /\["Histology","Genetics"\]/,
};
const missing = Object.entries(lists).filter(([, re]) => !has(re)).map(([k]) => k);
check("G3 the built client carries Genetics on all six lists", js.length > 0 && missing.length === 0, `missing: ${missing.join(", ") || "(no bundle read)"}`);

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
