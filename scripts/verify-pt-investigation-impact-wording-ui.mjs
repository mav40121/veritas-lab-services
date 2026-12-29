// scripts/verify-pt-investigation-impact-wording-ui.mjs
//
// Browser receipt for the PT investigation's patient impact question (Michael 2026-12-29, REQ-208: "PT investigation wording
// (Changes: every lab): 1"; shared/ptInvestigation.ts ptInvImpactQuestion, client/src/components/veritapt/PtInvestigation.tsx,
// server/ptInvestigationPdf.ts). On a LOCAL production build with a scratch DB, made-up lab, people and PT results only:
//   W1. an investigation opened now asks "Could patient results be impacted?" on screen and in "Before it can be signed"
//   W2. its Print (PDF) asks "Could Patient Results Be Impacted:"
//   W3. one already on file (no wording stored, as every investigation from before 12/29/2026) asks "Were patient results
//       impacted?" on screen, in what's missing and in its PDF, and its saved No stays No
//   W4. dark mode, and at phone width (390 px) the page doesn't scroll sideways
// On main (before the change) W1 and W2 fail: a new investigation still asks the original question.
// Usage: PW_BASE=http://localhost:5340 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-pt-investigation-impact-wording-ui.mjs
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");

const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
fs.mkdirSync(OUT, { recursive: true });
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail && !cond ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, p, body, token, lab) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const withDb = (fn) => { const db = new Database(process.env.SCRATCH_DB); db.pragma("foreign_keys = OFF"); try { return fn(db); } finally { db.close(); } };
const sql = (q, ...a) => withDb((db) => (/^\s*select|^\s*pragma/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid));
const insert = (table, values) => withDb((db) => {
  const row = { ...values };
  for (const c of db.prepare(`PRAGMA table_info(${table})`).all()) if (c.notnull && c.dflt_value == null && !(c.name in row) && c.name !== "id") row[c.name] = /_at$|date/i.test(c.name) ? "2026-11-10T00:00:00Z" : /INT|REAL/i.test(c.type) ? 0 : "x";
  const keys = Object.keys(row);
  return Number(db.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map((k) => "@" + k).join(",")})`).run(row).lastInsertRowid);
});
const pw = ["Pt", "Word", "77!"].join("-");
const stamp = Date.now();
const register = async (tag, name) => {
  const email = `ptword-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital' WHERE email = ?", email);
  return { email, name, token: r.body.token, id: sql("SELECT id FROM users WHERE email = ?", email).id };
};
const member = (lab, u, role = "staff") => sql("INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, '{}', 'active', 0, datetime('now'), datetime('now'), datetime('now'))", lab, u.id, role);
const pdfTextOf = (file) => {
  try { return execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" }).replace(/\s+/g, " "); }
  catch { return execFileSync("python", ["-I", "-c", "import sys,pypdf; print(' '.join((p.extract_text() or '') for p in pypdf.PdfReader(sys.argv[1]).pages))", file], { encoding: "utf8" }).replace(/\s+/g, " "); }
};

// Made-up people, lab and results (scratch DB only)
const owner = await register("owner", "Avery Owner"), inv = await register("inv", "Ina Investigator");
const A = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: "Alder Creek Lab", plan: "hospital" })).body.labId;
const CLIA = `22D${String(stamp).slice(-7)}`;
sql("UPDATE labs SET has_completed_onboarding = 1, lab_name = 'Alder Creek Lab', clia_number = ?, is_demo = 0, plan = 'hospital', subscription_status = 'active' WHERE id = ?", CLIA, A);
member(A, inv);
const seat = (u, type, perms) => insert("user_seats", { owner_user_id: owner.id, seat_email: u.email, seat_user_id: u.id, status: "active", permissions: JSON.stringify(perms), invite_token: `ptword-${stamp}-${u.id}`, lab_id: A, seat_type: type, accepted_at: new Date().toISOString() });
seat(inv, "active", { mode: "edit_all" });
const prog = (await call("POST", `/api/labs/${A}/pt/enrollments`, { vendor: "CAP", program_name: "Chemistry Core", pt_category: "General Chemistry", year_enrolled: 2026 }, inv.token)).body.id;
const rec = async (body) => (await call("POST", `/api/labs/${A}/pt/results`, { enrollment_id: prog, event_date: "2026-03-02", ...body }, inv.token)).body;
const glu = await rec({ event_id: "2026-B", event_name: "Chemistry Core B", analyte: "Glucose", your_result: 130, peer_mean: 100, peer_sd: 5, acceptable_low: 90, acceptable_high: 110, pass_fail: "fail" });
const pot = await rec({ event_id: "2026-C", event_name: "Chemistry Core C", analyte: "Potassium", your_result: 5.9, peer_mean: 4.1, peer_sd: 0.1, acceptable_low: 3.6, acceptable_high: 4.6, pass_fail: "fail" });
check("fixture: two made-up events, each with an unacceptable result", !!glu?.id && !!pot?.id, JSON.stringify({ glu, pot }).slice(0, 200));

// The one on file: opened through the route, then set to no stored wording and answered No, as an investigation from before
// 12/29/2026 reads (on main there is no wording column, so there's nothing to clear).
const oldOpen = await call("POST", `/api/labs/${A}/pt/investigations`, { result_id: pot.id }, inv.token, A);
const oldId = Number(oldOpen.body?.id);
const hasColumn = withDb((db) => db.prepare("PRAGMA table_info(pt_investigations)").all().some((c) => c.name === "patient_impact_wording"));
if (hasColumn) sql("UPDATE pt_investigations SET patient_impact_wording = NULL WHERE id = ?", oldId);
const oldContent = { ...oldOpen.body.content, patient_impact: "no", patient_impact_how: "QC in range before and after; the run's patient potassium results showed no shift." };
const oldSave = await call("PUT", `/api/labs/${A}/pt/investigations/${oldId}`, { content: oldContent }, inv.token, A);
check("fixture: one on file, answered No", oldOpen.status === 201 && oldSave.status === 200, `${oldOpen.status} ${oldSave.status}`);

const browser = await chromium.launch();
const tid = (id) => `[data-testid="${id}"]`;
const text = async (page, s) => (await page.locator(s).first().innerText()).replace(/\s+/g, " ").trim();
const shot = async (page, name, sel) => { if (sel) await page.locator(sel).first().scrollIntoViewIfNeeded(); await page.waitForTimeout(400); await page.screenshot({ path: path.join(OUT, `ptword_${name}.png`) }); };
const openAs = async (who, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1440, height: 1000 }, colorScheme: opts.colorScheme || "light", acceptDownloads: true });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => check("no page error", false, String(e)));
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, who.token]);
  await page.evaluate(([t, u, l, dark]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u.user || u)); localStorage.setItem("veritas_active_lab_id", String(l)); localStorage.setItem("theme", dark ? "dark" : "light"); localStorage.setItem(`onboarding_dismissed_${(u.user || u).id}`, "1"); }, [who.token, me, A, opts.colorScheme === "dark"]);
  await page.goto(`${BASE}/labs/${A}/veritapt/app`, { waitUntil: "networkidle" });
  if (opts.colorScheme === "dark") await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.waitForSelector(tid("pt-tabs"), { timeout: 30000 });
  await page.click(tid("pt-tab-events"));
  await page.waitForSelector(tid("pt-event-row"));
  return page;
};
const openEvent = async (p, eventId) => { await p.locator(tid("pt-event-row"), { hasText: eventId }).locator("button").first().click(); await p.waitForSelector(tid("pt-event-dialog")); await p.waitForSelector(tid("pt-investigations")); };
const openInvestigation = async (p, id) => { await p.click(tid(`pt-investigation-open-${id}`)); await p.waitForSelector(tid("pt-investigation-body"), { timeout: 20000 }); };
const NEW_Q = "Could patient results be impacted?", OLD_Q = "Were patient results impacted?";
const impactSection = async (p) => text(p, `${tid("pt-investigation-body")} :has(> h3:text-is("Patient impact"))`);
const missingText = async (p) => ((await p.locator(tid("pt-investigation-missing")).count()) ? text(p, tid("pt-investigation-missing")) : "");
const printOut = async (p, name) => {
  const [dl] = await Promise.all([p.waitForEvent("download", { timeout: 60000 }), p.click(tid("pt-investigation-pdf"))]);
  const file = path.join(OUT, `ptword_${name}.pdf`);
  fs.writeFileSync(file, fs.readFileSync(await dl.path()));
  return pdfTextOf(file);
};

// ── W1. A new investigation ──────────────────────────────────────────────────
let page = await openAs(inv);
await openEvent(page, "2026-B");
await page.click(tid("pt-investigation-start"));
await page.waitForSelector(tid("pt-investigation-body"), { timeout: 20000 });
const newSection = await impactSection(page), newMissing = await missingText(page);
check("W1. a new investigation asks the new question", newSection.includes(NEW_Q) && !newSection.includes(OLD_Q), newSection.slice(0, 160));
check("W1. 'Before it can be signed' names the new question", newMissing.includes(NEW_Q) && !newMissing.includes(OLD_Q), newMissing.slice(0, 300));
await shot(page, "new_light", `${tid("pt-investigation-body")} :has(> h3:text-is("Patient impact"))`);

// ── W2. Its printout ─────────────────────────────────────────────────────────
const newPdf = await printOut(page, "new");
check("W2. its Print (PDF) asks the new question", newPdf.includes("Could Patient Results Be Impacted") && !newPdf.includes("Were Patient Results Impacted"), newPdf.slice(0, 200));

// ── W3. One already on file ──────────────────────────────────────────────────
page = await openAs(inv);
await openEvent(page, "2026-C");
await openInvestigation(page, oldId);
const oldSection = await impactSection(page), oldMissing = await missingText(page);
check("W3. one already on file asks the original question, its No still chosen", oldSection.includes(OLD_Q) && !oldSection.includes(NEW_Q) && (await page.isChecked(tid("ptinv-impact-no"))), oldSection.slice(0, 160));
check("W3. what's missing doesn't list the question it answered, nor the new one", !oldMissing.includes(OLD_Q) && !oldMissing.includes(NEW_Q), oldMissing.slice(0, 300));
await shot(page, "old_light", `${tid("pt-investigation-body")} :has(> h3:text-is("Patient impact"))`);
const oldPdf = await printOut(page, "old");
check("W3. its Print (PDF) asks the original question", oldPdf.includes("Were Patient Results Impacted") && !oldPdf.includes("Could Patient Results Be Impacted"), oldPdf.slice(0, 200));

// ── W4. Dark mode, phone width ───────────────────────────────────────────────
const newId = Number(sql("SELECT MAX(id) AS id FROM pt_investigations WHERE lab_id = ?", A).id);
page = await openAs(inv, { colorScheme: "dark" }); await openEvent(page, "2026-B"); await openInvestigation(page, newId);
check("W4. dark mode shows the new question", (await impactSection(page)).includes(NEW_Q));
await shot(page, "new_dark", `${tid("pt-investigation-body")} :has(> h3:text-is("Patient impact"))`);
page = await openAs(inv, { colorScheme: "dark" }); await openEvent(page, "2026-C"); await openInvestigation(page, oldId);
check("W4. dark mode shows the original question on the one on file", (await impactSection(page)).includes(OLD_Q));
await shot(page, "old_dark", `${tid("pt-investigation-body")} :has(> h3:text-is("Patient impact"))`);
page = await openAs(inv, { viewport: { width: 390, height: 844 } }); await openEvent(page, "2026-B"); await openInvestigation(page, newId);
const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check("W4. at 390 px the page doesn't scroll sideways and the question shows", sideways <= 0 && (await impactSection(page)).includes(NEW_Q), String(sideways));
await shot(page, "new_phone", `${tid("pt-investigation-body")} :has(> h3:text-is("Patient impact"))`);

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
