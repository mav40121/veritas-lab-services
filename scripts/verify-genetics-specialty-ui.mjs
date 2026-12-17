// scripts/verify-genetics-specialty-ui.mjs
//
// Browser receipt (Gate 3 step 8) for Genetics on VeritaMap's Add Custom Test specialty list (Michael 2026-12-16, Q39 = 1;
// Saint Francis demo 39:01: "David, remind me to add genetics to specialty"). On a local production build with a scratch DB
// and a made-up lab, never production:
//   S1. the VeritaMap page shows a Genetics test with no PT citation (blank, as Histopathology), never chemistry's §493.931
//   S2. on the build page, Add Custom Test on a Genetics instrument opens with Specialty "Genetics" already picked, and the
//       specialty list offers Genetics
// Screenshots go to OUT.
// Run: PW_BASE=http://localhost:5197 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-genetics-specialty-ui.mjs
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
const pw = ["Gene", "Spec", "39!"].join("-");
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

const email = `genetics-spec-owner-${stamp}@example.com`;
const reg = await call("POST", "/api/auth/register", { email, password: pw, name: "Made-up Owner Spec", hipaa_acknowledged: true });
const OWNER = { email, token: reg.body.token, id: Number(sql("SELECT id FROM users WHERE email = ?", email)?.id) };
sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", OWNER.id);
LAB = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: OWNER.email, labName: "Made-up Genetics Specialty Lab", plan: "hospital" })).body.labId;
sql("UPDATE labs SET has_completed_onboarding = 1, clia_number = '22D7790039', time_zone = 'America/New_York' WHERE id = ?", LAB);
const mapId = (await call("POST", `/api/labs/${LAB}/veritamap/maps`, { name: "Made-up Genetics Map" }, OWNER.token)).body.id;
const seed = await call("POST", `/api/admin/veritamap/seed-map?secret=${ADMIN}`, { mapId, defaultActive: 1, instruments: [
  { name: "Made-up Genetics Analyzer", category: "Genetics", tests: [{ analyte: "Made-up FISH Panel", specialty: "Genetics", complexity: "HIGH", active: 1 }] },
] }, OWNER.token);
check("setup: a made-up lab, a map with a Genetics instrument and one Genetics test", LAB > 0 && Number(mapId) > 0 && seed.status === 200, JSON.stringify({ LAB, mapId, seed: seed.status }));

let browser;
try { browser = await chromium.launch(); } catch (e) { browser = await chromium.launch({ channel: "chrome" }); }
const openAs = async (p) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, tk]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${tk}` } })).json(), [BASE, OWNER.token]);
  await page.evaluate(([tk, usr, l]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(usr.user || usr)); localStorage.setItem("veritas_active_lab_id", String(l)); }, [OWNER.token, me, LAB]);
  await page.goto(`${BASE}${p}`, { waitUntil: "networkidle" });
  return page;
};

try {
  // S1. Map page: the Genetics test's citation cell is blank.
  const map = await openAs(`/labs/${LAB}/veritamap-app/${mapId}`);
  const row = map.locator("tr", { hasText: "Made-up FISH Panel" }).first();
  await row.waitFor({ timeout: 30000 });
  const cells = (await row.locator("td").allInnerTexts()).map((s) => s.trim());
  await row.scrollIntoViewIfNeeded();
  await map.screenshot({ path: path.join(OUT, "s1-map-genetics-no-citation.png") });
  // Columns: analyte, instruments, specialty, complexity, CFR (the PT section), correlation, calibration verification, ...
  // The calibration verification cell cites §493.1255 for every test; only the CFR cell is the PT section.
  const spec = cells.indexOf("Genetics");
  check("S1 the map lists the Genetics test with a blank PT citation (the CFR cell after complexity), and no §493.931 in its row",
    spec > 0 && cells[spec + 1] === "HIGH" && cells[spec + 2] === "" && !cells.some((c) => c.includes("§493.931")), JSON.stringify(cells.slice(0, 7)));

  // S2. Build page: Add Custom Test on the Genetics instrument opens on Genetics.
  const build = await openAs(`/labs/${LAB}/veritamap-app/${mapId}/build`);
  await build.getByText("Made-up Genetics Analyzer").first().waitFor({ timeout: 30000 });
  // Step 1 lists instruments; the test cards (with Add Custom Test) are on step 2.
  await build.getByRole("button", { name: /Next: Select Tests/ }).first().click();
  const addBtn = build.getByRole("button", { name: /Add Custom Test/ }).first();
  await addBtn.waitFor({ timeout: 30000 });
  await addBtn.click();
  const dialog = build.getByRole("dialog");
  await dialog.waitFor({ timeout: 10000 });
  const specTrigger = dialog.locator('label:has-text("Specialty") + button[role="combobox"]').first();
  const picked = (await specTrigger.innerText()).trim();
  await build.screenshot({ path: path.join(OUT, "s2-add-custom-test-genetics.png") });
  check("S2 Add Custom Test on a Genetics instrument opens with Specialty Genetics", picked === "Genetics", picked);
  await specTrigger.click();
  const opts = (await build.locator('[role="option"]').allInnerTexts()).map((s) => s.trim());
  await build.screenshot({ path: path.join(OUT, "s2-specialty-list.png") });
  check("S2 the specialty list offers Genetics, after Histopathology and before Other",
    opts.indexOf("Genetics") === opts.indexOf("Histopathology") + 1 && opts[opts.length - 1] === "Other", JSON.stringify(opts));
} finally {
  await browser.close();
}
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
