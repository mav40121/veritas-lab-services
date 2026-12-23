// scripts/verify-pt-api-import-ui.mjs
//
// Browser receipt for API AnalyteDetail imports into VeritaPT (Michael 2026-12-23, option 1, Lifepoint's 2026 test;
// server/ptApiImport.ts). On a LOCAL production build with a scratch DB, a made-up organization, lab and made-up rows only:
//   I1. the admin preview and import load a made-up Chemistry and Hematology file as one TEST batch
//   I2. the events list labels both events "Imported from API, test batch: <label>"
//   I3. the Chemistry event shows the banner, each result's sample and API's printed words, and the investigation the import
//       opened ("opened ... by API import (<label>)")
//   I4. that investigation opens with the import's banner and the unacceptable sample prefilled
//   I5. the Hematology event's educational result is open for the laboratory's evaluation, with the one-click Acceptable
//   I6. dark mode, and phone width doesn't scroll sideways
//   I7. undo removes the batch: the events list is empty again
// Usage: PW_BASE=http://localhost:5352 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-pt-api-import-ui.mjs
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
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const withDb = (fn) => { const db = new Database(process.env.SCRATCH_DB); db.pragma("foreign_keys = OFF"); try { return fn(db); } finally { db.close(); } };
const sql = (q, ...a) => withDb((db) => (/^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid));
const pw = ["Pt", "Import", "77!"].join("-");
const stamp = Date.now();
const register = async (tag, name) => {
  const email = `ptapi-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital' WHERE email = ?", email);
  return { email, name, token: r.body.token, id: sql("SELECT id FROM users WHERE email = ?", email).id };
};

// Made-up owner, organization and lab (scratch DB only)
const owner = await register("owner", "Avery Owner");
const A = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: "Alder Creek Lab", plan: "hospital" })).body.labId;
const CLIA = `22D${String(stamp).slice(-7)}`;
const ORG = Number(sql("INSERT INTO organizations (name, billing_owner_user_id, plan) VALUES ('Made-Up Health System', ?, 'enterprise')", owner.id));
sql("UPDATE labs SET has_completed_onboarding = 1, lab_name = 'Alder Creek Lab', clia_number = ?, is_demo = 0, plan = 'hospital', subscription_status = 'active', organization_id = ? WHERE id = ?", CLIA, ORG, A);

const cols = ["API Cust #", "CLIA #", "Lab Name", "City", "State", "Year", "Event", "Kit", "Evaluation Date", "Discipline", "Sub-specialty", "Sample", "Analyte", "Result", "Expected Result", "Mean", "SDI", "Performance", "Method", "Reason Not Graded"];
const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
const line = (vals) => vals.map(q).join(",");
const r = (disc, sub, sample, analyte, result, expected, mean, sdi, perf, method, reason, date) => line(["10001", CLIA, "Alder Creek Lab", "Testville", "TN", "2026", "3", "1", date, disc, sub, sample, analyte, result, expected, mean, sdi, perf, method, reason]);
const chem = [line(cols),
  r("Chemistry", "Routine Chemistry", "CH-11", "GLUCOSE", "104", "90 - 110", "100", "0.5", "Acceptable", "Made-up analyzer", "", "09/29/2026"),
  r("Chemistry", "Routine Chemistry", "CH-12", "POTASSIUM", "6.1", "4.1 - 5.1", "4.6", "3.4", "Unacceptable", "Made-up analyzer", "", "09/29/2026")].join("\r\n");
const heme = [line(cols),
  r("Hematology", "Hematology", "XE-11", "BLOOD CELL IDENTIFICATION", "Atypical lymphocyte, reactive", "Atypical lymphocyte, reactive", "", "", "Not Graded", "", "6 - Educational Sample", "12/08/2026"),
  r("Hematology", "Microscopy", "UA-05", "MOLECULAR PANEL", "Not Detected", "Not Detected", "", "", "Acceptable", "Made-up panel", "", "12/08/2026")].join("\r\n");
const upload = async (p, fields) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  f.append("files", new Blob([chem], { type: "text/csv" }), "AnalyteDetail Chemistry (made up).csv");
  f.append("files", new Blob([heme], { type: "text/csv" }), "AnalyteDetail Hematology (made up).csv");
  const res = await fetch(BASE + p, { method: "POST", headers: { "x-admin-secret": ADMIN }, body: f });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

// ── I1. Preview and import ────────────────────────────────────────────────────
const LABEL = "2026 Event 3 test (made-up rows)";
const pv = await upload("/api/admin/pt/api-import/preview", { organizationId: String(ORG) });
check("I1. the preview finds 4 results for the lab, 1 unacceptable, 1 educational", pv.status === 200 && pv.body.totals?.results_to_add === 4 && pv.body.totals?.unacceptable === 1 && pv.body.totals?.educational === 1, JSON.stringify(pv.body).slice(0, 300));
const im = await upload("/api/admin/pt/api-import", { organizationId: String(ORG), label: LABEL, isTest: "1", expectedTotal: String(pv.body.totals?.results_to_add) });
check("I1. imported as one test batch with one investigation", im.status === 201 && im.body.batch?.is_test === true && im.body.totals?.results === 4 && im.body.totals?.investigations === 1, JSON.stringify(im.body).slice(0, 300));
const batchId = im.body.batch_id;
const kId = sql("SELECT id FROM pt_events WHERE lab_id = ? AND analyte = 'POTASSIUM'", A)?.id;
const cellId = sql("SELECT id FROM pt_events WHERE lab_id = ? AND analyte = 'BLOOD CELL IDENTIFICATION'", A)?.id;

const browser = await chromium.launch();
const tid = (id) => `[data-testid="${id}"]`;
const text = async (page, s) => (await page.locator(s).first().innerText()).replace(/\s+/g, " ").trim();
const shot = async (page, name, sel) => { if (sel) await page.locator(sel).first().scrollIntoViewIfNeeded(); await page.waitForTimeout(400); await page.screenshot({ path: path.join(OUT, `ptapi_${name}.png`) }); };
const openList = async (opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1440, height: 1000 }, colorScheme: opts.colorScheme || "light" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => check("no page error", false, String(e)));
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, owner.token]);
  await page.evaluate(([t, u, l, dark]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u.user || u)); localStorage.setItem("veritas_active_lab_id", String(l)); localStorage.setItem("theme", dark ? "dark" : "light"); localStorage.setItem(`onboarding_dismissed_${(u.user || u).id}`, "1"); }, [owner.token, me, A, opts.colorScheme === "dark"]);
  await page.goto(`${BASE}/labs/${A}/veritapt/app`, { waitUntil: "networkidle" });
  if (opts.colorScheme === "dark") await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.waitForSelector(tid("pt-tabs"), { timeout: 30000 });
  await page.click(tid("pt-tab-events"));
  return page;
};
const openEvent = async (page, program) => {
  await page.locator(tid("pt-event-row"), { hasText: program }).locator("button").first().click();
  await page.waitForSelector(tid("pt-event-dialog"));
  await page.waitForSelector(tid("pt-investigations"));
};

// ── I2. The list ──────────────────────────────────────────────────────────────
let page = await openList();
await page.waitForSelector(tid("pt-event-row"));
const labels = await page.locator(tid("pt-event-imported")).allInnerTexts();
check("I2. both events carry the test batch label", labels.length === 2 && labels.every((l) => l.includes(`Imported from API, test batch: ${LABEL}`)), JSON.stringify(labels));
await shot(page, "list");

// ── I3. The Chemistry event ───────────────────────────────────────────────────
await openEvent(page, "API Chemistry 2026");
const banner = await text(page, tid("pt-imported-banner"));
check("I3. the event's banner names the batch and says a test batch counts nowhere", banner.includes(LABEL) && /sends no reminders and counts in no rate, trend, readiness or digest/.test(banner), banner);
const kRow = await text(page, tid(`pt-result-row-${kId}`));
check("I3. a result shows its sample and API's printed result", /POTASSIUM/.test(kRow) && /Sample CH-12/.test(kRow) && /6\.1/.test(kRow) && /Unacceptable/.test(kRow), kRow);
const invRow = await text(page, tid("pt-investigations"));
check("I3. the investigation the import opened is listed, opened by the import", new RegExp(`by API import \\(${LABEL.replace(/[()]/g, "\\$&")}\\)`).test(invRow), invRow);
await shot(page, "chem_event", tid("pt-imported-banner"));
await shot(page, "chem_investigation_row", tid("pt-investigations"));

// ── I4. The investigation ─────────────────────────────────────────────────────
await page.locator(tid("pt-investigations")).locator('button:has-text("Open")').first().click();
await page.waitForSelector(tid("pt-investigation-imported"));
const invBanner = await text(page, tid("pt-investigation-imported"));
const dialogText = (await page.locator('[role="dialog"]').last().innerText()).replace(/\s+/g, " ");
check("I4. the investigation says it was opened by the import, and the unacceptable sample is prefilled", invBanner.includes(LABEL) && /Opened by the import, not by a person/.test(invBanner) && /CH-12/.test(await page.locator('[role="dialog"]').last().innerHTML()), invBanner);
await shot(page, "investigation", tid("pt-investigation-imported"));
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

// ── I5. The Hematology event ──────────────────────────────────────────────────
page = await openList();
await page.waitForSelector(tid("pt-event-row"));
await openEvent(page, "API Hematology 2026");
check("I5. the educational result is open for evaluation, with the one-click Acceptable", (await page.locator(tid(`pt-quick-accept-${cellId}`)).count()) === 1 && /Evaluation open/.test(await text(page, tid(`pt-ungraded-${cellId}`))) && /Atypical lymphocyte, reactive/.test(await text(page, tid(`pt-result-row-${cellId}`))));
await shot(page, "heme_event", tid(`pt-ungraded-${cellId}`));

// ── I6. Dark and phone ────────────────────────────────────────────────────────
page = await openList({ colorScheme: "dark" });
await page.waitForSelector(tid("pt-event-row"));
await openEvent(page, "API Chemistry 2026");
check("I6. dark mode shows the banner", (await page.locator(tid("pt-imported-banner")).count()) === 1);
await shot(page, "chem_event_dark", tid("pt-imported-banner"));
page = await openList({ viewport: { width: 390, height: 844 } });
await page.waitForSelector(tid("pt-event-row"));
const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check("I6. the events list at phone width doesn't scroll sideways", wide <= 1, `overflow ${wide}px`);
await shot(page, "list_390", tid("pt-event-imported"));

// ── I7. Undo ──────────────────────────────────────────────────────────────────
const und = await fetch(`${BASE}/api/admin/pt/api-import/${batchId}/undo`, { method: "POST", headers: { "x-admin-secret": ADMIN, "Content-Type": "application/json" }, body: JSON.stringify({ dryRun: false }) });
const uj = await und.json().catch(() => ({}));
// With the batch gone the lab has no programs, so VeritaPT opens on its getting-started screen; the events read is the check.
const evAfter = await call("GET", `/api/labs/${A}/pt/events`, undefined, owner.token);
check("I7. undo removes the batch: the lab's events read empty again", und.status === 200 && uj.removed?.results === 4 && evAfter.status === 200 && (evAfter.body.events ?? []).length === 0, JSON.stringify({ uj, n: (evAfter.body.events ?? []).length }));

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
