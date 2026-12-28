// scripts/verify-leadership-location-ui.mjs
//
// Browser receipt for a health system's leadership location (Michael 2026-12-23, option 1; server/leadershipLocation.ts,
// client/src/pages/LeadershipSharedFilesPage.tsx, client/src/components/LeadershipLocation.tsx). On a LOCAL production build
// with a scratch DB, made-up system, people and files only:
//   L1. the lab switcher lists it first (Michael 2026-12-28), marked Leadership, with "Shared files, not a laboratory" where a CLIA would be
//   L2. a module page in it shows the notice instead (no module runs there), with a way to Shared files; every page shows the band
//   L3. Shared files: upload a CSV after the no-PHI confirmation, it's listed, Download gives the same bytes
//   L4. Remove asks for a reason; the file leaves the list and shows under Removed with the reason
//   L5. dark mode, and the page at phone width doesn't scroll sideways
// Usage: PW_BASE=http://localhost:5349 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-leadership-location-ui.mjs
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");

const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
fs.mkdirSync(OUT, { recursive: true });
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail && !cond ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, p, body, token, extra = {}) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const withDb = (fn) => { const db = new Database(process.env.SCRATCH_DB); db.pragma("foreign_keys = OFF"); try { return fn(db); } finally { db.close(); } };
const sql = (q, ...a) => withDb((db) => (/^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid));
const pw = ["Lead", "Loc", "77!"].join("-");
const stamp = Date.now();
const register = async (tag, name) => {
  const email = `leadloc-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'enterprise' WHERE email = ?", email);
  return { email, name, token: r.body.token, id: sql("SELECT id FROM users WHERE email = ?", email).id };
};

// Made-up system: one laboratory and its leadership location (scratch DB only)
const owner = await register("owner", "Avery Owner");
const A = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: "Alder Creek Lab", plan: "enterprise" })).body.labId;
sql("UPDATE labs SET has_completed_onboarding = 1, clia_number = ?, is_demo = 0, plan = 'enterprise', subscription_status = 'active' WHERE id = ?", `22D${String(stamp).slice(-7)}`, A);
const ORG = sql("INSERT INTO organizations (name, billing_owner_user_id, plan, created_at) VALUES ('Made-up Health System', ?, 'enterprise', ?)", owner.id, new Date().toISOString());
sql("UPDATE labs SET organization_id = ? WHERE id = ?", ORG, A);
const made = await call("POST", `/api/admin/organizations/${ORG}/leadership-location`, { ownerUserId: owner.id, timeZone: "America/Chicago", dryRun: false }, null, { "x-admin-secret": ADMIN });
const L = made.body.labId;
sql("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?", L);
check("fixture: a made-up system with a laboratory and its leadership location", !!A && !!L && made.status === 200, JSON.stringify(made.body).slice(0, 200));

const browser = await chromium.launch();
const tid = (id) => `[data-testid="${id}"]`;
const text = async (page, s) => (await page.locator(s).first().innerText()).replace(/\s+/g, " ").trim();
const until = async (fn, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await fn()) return true; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 150)); } return false; };
const shot = async (page, name, sel) => { if (sel) await page.locator(sel).first().scrollIntoViewIfNeeded(); await page.waitForTimeout(400); await page.screenshot({ path: path.join(OUT, `leadership_${name}.png`) }); };
const open = async (who, url, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1440, height: 1000 }, colorScheme: opts.colorScheme || "light", acceptDownloads: true });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => check("no page error", false, String(e)));
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, who.token]);
  await page.evaluate(([t, u, l, dark]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u.user || u)); localStorage.setItem("veritas_active_lab_id", String(l)); localStorage.setItem("theme", dark ? "dark" : "light"); localStorage.setItem(`onboarding_dismissed_${(u.user || u).id}`, "1"); }, [who.token, me, opts.lab ?? L, opts.colorScheme === "dark"]);
  await page.goto(`${BASE}${url}`, { waitUntil: "networkidle" });
  if (opts.colorScheme === "dark") await page.evaluate(() => document.documentElement.classList.add("dark"));
  return page;
};

// ── L1. The lab switcher ─────────────────────────────────────────────────────
let page = await open(owner, `/labs/${A}/dashboard`, { lab: A });
const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/labs/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, owner.token]);
const list = Array.isArray(me) ? me : me.labs || [];
// Michael 2026-12-28, option 1: listed first, ahead of the practice lab and every facility lab.
check("L1. the lab list marks the leadership location and lists it first", list[0]?.labId === L && list[0]?.isLeadership === true && list.find((m) => m.labId === A)?.isLeadership === false, JSON.stringify(list.map((m) => [m.labId, m.isLeadership])));
const switcher = page.locator('[data-testid="lab-switcher-trigger"], [data-testid="lab-switcher"]').first();
if (await switcher.count()) {
  await switcher.click();
  const badge = await until(async () => (await page.locator(tid("lab-leadership-badge")).count()) > 0, 8000);
  check("L1. the switcher shows the Leadership badge and no CLIA line for it", badge && (await page.getByText("Shared files, not a laboratory").count()) > 0);
  const items = (await page.getByRole("menuitem").allInnerTexts()).map((s) => s.replace(/\s+/g, " ").trim());
  const labRows = items.filter((s) => s !== "Network overview" && s !== "Shared documents");
  check("L1. in the switcher it is the first lab, above the laboratory", /not a laboratory record|Shared files, not a laboratory/.test(labRows[0] || ""), JSON.stringify(labRows.slice(0, 3)));
  await shot(page, "switcher");
  await page.keyboard.press("Escape");
} else {
  check("L1. the lab switcher is on the page", false, "no switcher trigger found");
}
await page.context().close();

// ── L2. A module page in it shows the notice ─────────────────────────────────
page = await open(owner, `/labs/${L}/veritapt/app`);
check("L2. a module page shows the notice instead", await until(async () => (await page.locator(tid("leadership-notice")).count()) === 1), await page.locator("main").innerText().catch(() => ""));
check("L2. the band says what this is, with links to Shared files and Members", /Leadership location for Made-up Health System/.test(await text(page, tid("leadership-location-banner"))) && (await page.locator(tid("leadership-banner-files")).count()) === 1);
await shot(page, "notice");
await page.getByRole("link", { name: "Open Shared files" }).click();
check("L2. and Open Shared files goes there", await until(async () => page.url().endsWith(`/labs/${L}/shared-files`) && (await page.locator(tid("leadership-shared-files")).count()) === 1));

// ── L3. Upload, list, download ───────────────────────────────────────────────
await page.waitForSelector(tid("leadership-upload"));
check("L3. empty to start", (await page.locator(tid("leadership-files-empty")).count()) === 1);
const csvPath = path.join(OUT, "made-up-api-pt-download.csv");
const csv = "Facility,Event,Analyte,Result,Grade\nMade-up Hospital,CHEM-A,Potassium,5.3,Unacceptable\nMade-up Hospital,CHEM-A,Sodium,140,Acceptable\n";
fs.writeFileSync(csvPath, csv);
await page.setInputFiles(tid("leadership-file-input"), csvPath);
await page.fill(tid("leadership-file-note"), "API PT download, all facilities, made up");
await page.click(tid("leadership-file-upload"));
check("L3. without the no-PHI confirmation nothing is uploaded", !(await until(async () => (await page.locator(tid("leadership-files-table")).count()) > 0, 2500)));
await page.click(tid("leadership-file-ack"));
await page.click(tid("leadership-file-upload"));
check("L3. after confirming, the file is listed with its note and who", await until(async () => /made-up-api-pt-download\.csv/.test(await text(page, tid("leadership-files-table"))) && /Avery Owner/.test(await text(page, tid("leadership-files-table")))));
const fileId = sql("SELECT id FROM lab_shared_files WHERE lab_id = ? ORDER BY id DESC LIMIT 1", L).id;
await shot(page, "listed", tid("leadership-files-table"));
const [dl] = await Promise.all([page.waitForEvent("download"), page.click(tid(`leadership-file-download-${fileId}`))]);
const dlPath = path.join(OUT, `downloaded-${fileId}.csv`);
await dl.saveAs(dlPath);
check("L3. Download gives the same bytes", fs.readFileSync(dlPath, "utf8") === csv && dl.suggestedFilename() === "made-up-api-pt-download.csv", dl.suggestedFilename());

// ── L4. Remove with a reason ─────────────────────────────────────────────────
await page.click(tid(`leadership-file-remove-${fileId}`));
await page.waitForSelector(tid("leadership-remove-dialog"));
await shot(page, "remove_dialog", tid("leadership-remove-dialog"));
await page.locator(`${tid("leadership-remove-dialog")} textarea, ${tid("leadership-remove-dialog")} input`).first().fill("Sent the wrong quarter");
await page.locator(tid("leadership-remove-dialog")).getByRole("button", { name: "Remove" }).click();
check("L4. the file leaves the list and shows under Removed with the reason", await until(async () => (await page.locator(tid(`leadership-file-${fileId}`)).count()) === 0 && /Sent the wrong quarter/.test(await text(page, tid("leadership-files-removed")))));
const row = sql("SELECT removed_at, file_data, removal_reason FROM lab_shared_files WHERE id = ?", fileId);
check("L4. stored: the row stays, the bytes are gone", !!row?.removed_at && row.file_data == null && row.removal_reason === "Sent the wrong quarter");
await shot(page, "removed", tid("leadership-files-removed"));
await page.context().close();

// ── L5. Dark mode and phone width ────────────────────────────────────────────
page = await open(owner, `/labs/${L}/shared-files`, { colorScheme: "dark" });
await page.waitForSelector(tid("leadership-shared-files"));
await shot(page, "dark");
check("L5. dark mode renders the page", (await page.locator(tid("leadership-upload")).count()) === 1);
await page.context().close();
page = await open(owner, `/labs/${L}/shared-files`, { viewport: { width: 390, height: 844 } });
await page.waitForSelector(tid("leadership-shared-files"));
const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
check("L5. at 390 px the page doesn't scroll sideways", !wide);
await shot(page, "390");
await browser.close();

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
