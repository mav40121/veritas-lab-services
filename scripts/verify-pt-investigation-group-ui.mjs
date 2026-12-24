// scripts/verify-pt-investigation-group-ui.mjs
//
// Browser receipt for one PT investigation per failing analyte, grouped when one cause explains several (Michael 2026-12-24:
// "many times failures across multiple analytes are for the same reason (if you swap samples 1 and 3, all analytes will fail for
// both). Give them a way to group them."; server/ptInvestigations.ts, client/src/components/veritapt/PtInvestigation.tsx).
// On a LOCAL production build with a scratch DB, made-up lab, people and PT results only (samples 1 and 3 swapped: Glucose and
// Sodium fail on both, Potassium passes):
//   G1. Open an investigation opens one for Glucose and one for Sodium; each row says what it covers; the picker offers Potassium
//       and marks the two that have one
//   G2. ticking both offers Group as one investigation; grouping opens the grouped one with all four samples and says what it
//       covers; the list then has one row with Ungroup
//   G3. Ungroup brings the two back
//   G4. grouped again, filled once and signed by the three sign-offs: locked, no checkbox and no Ungroup; Print (PDF) names both
//       analytes and says its sign-offs cover them
//   G5. a review links it; Print review says which investigation holds each result
//   G6. dark mode, and the screen at phone width doesn't scroll sideways
// Usage: PW_BASE=http://localhost:5341 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-pt-investigation-group-ui.mjs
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
const sql = (q, ...a) => withDb((db) => (/^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid));
const sqlAll = (q, ...a) => withDb((db) => db.prepare(q).all(...a));
const insert = (table, values) => withDb((db) => {
  const row = { ...values };
  for (const c of db.prepare(`PRAGMA table_info(${table})`).all()) if (c.notnull && c.dflt_value == null && !(c.name in row) && c.name !== "id") row[c.name] = /_at$|date/i.test(c.name) ? "2026-11-10T00:00:00Z" : /INT|REAL/i.test(c.type) ? 0 : "x";
  const keys = Object.keys(row);
  return Number(db.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map((k) => "@" + k).join(",")})`).run(row).lastInsertRowid);
});
const pw = ["Pt", "Grp", "77!"].join("-");
const stamp = Date.now();
const register = async (tag, name) => {
  const email = `ptgrp-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital' WHERE email = ?", email);
  return { email, name, token: r.body.token, id: sql("SELECT id FROM users WHERE email = ?", email).id };
};
const member = (lab, u, role = "staff") => sql("INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, '{}', 'active', 0, datetime('now'), datetime('now'), datetime('now'))", lab, u.id, role);

// Made-up people, lab and results (scratch DB only)
const owner = await register("owner", "Avery Owner"), inv = await register("inv", "Ina Investigator"), md = await register("md", "Dr Mara Director");
const A = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: "Alder Creek Lab", plan: "hospital" })).body.labId;
const CLIA = `22D${String(stamp).slice(-7)}`;
sql("UPDATE labs SET has_completed_onboarding = 1, lab_name = 'Alder Creek Lab', clia_number = ?, is_demo = 0, plan = 'hospital', subscription_status = 'active', medical_director_email = ? WHERE id = ?", CLIA, md.email, A);
member(A, inv); member(A, md);
const staffLab = sql("SELECT id FROM staff_labs WHERE tier2_lab_id = ?", A)?.id ?? insert("staff_labs", { user_id: owner.id, tier2_lab_id: A, lab_name: "Alder Creek Lab" });
const person = (first, last, x = {}) => insert("staff_employees", { user_id: owner.id, lab_id: staffLab, tier2_lab_id: A, first_name: first, last_name: last, status: "active", performs_testing: 1, ...x });
const tess = person("Tess", "Tester", { title: "MLS" });
const inaRow = person("Ina", "Investigator", { title: "Technical Consultant", login_user_id: inv.id });
insert("staff_roles", { employee_id: inaRow, lab_id: staffLab, role: "TC" });
const seat = (u, type, perms) => insert("user_seats", { owner_user_id: owner.id, seat_email: u.email, seat_user_id: u.id, status: "active", permissions: JSON.stringify(perms), invite_token: `ptgrp-${stamp}-${u.id}`, lab_id: A, seat_type: type, accepted_at: new Date().toISOString() });
seat(inv, "active", { mode: "edit_all" }); seat(md, "view_only", { mode: "view_all" });
const prog = (await call("POST", `/api/labs/${A}/pt/enrollments`, { vendor: "CAP", program_name: "Chemistry Core", pt_category: "General Chemistry", year_enrolled: 2026 }, inv.token)).body.id;
const rec = async (body) => (await call("POST", `/api/labs/${A}/pt/results`, { enrollment_id: prog, event_id: "2026-S", event_name: "Chemistry Core S", event_date: "2026-05-04", tested_by_employee_id: tess, ...body }, inv.token)).body;
const glu1 = await rec({ analyte: "Glucose", your_result: 60, peer_mean: 120, acceptable_low: 108, acceptable_high: 132, pass_fail: "fail", your_method: "Hexokinase" });
await rec({ analyte: "Glucose", your_result: 121, peer_mean: 61, acceptable_low: 55, acceptable_high: 67, pass_fail: "fail", your_method: "Hexokinase" });
await rec({ analyte: "Sodium", your_result: 128, peer_mean: 145, acceptable_low: 141, acceptable_high: 149, pass_fail: "fail", your_method: "ISE" });
await rec({ analyte: "Sodium", your_result: 146, peer_mean: 129, acceptable_low: 125, acceptable_high: 133, pass_fail: "fail", your_method: "ISE" });
await rec({ analyte: "Potassium", your_result: 4.1, peer_mean: 4.0, acceptable_low: 3.8, acceptable_high: 4.4, pass_fail: "pass" });
check("fixture: a made-up event with Glucose and Sodium failing on two samples each", !!glu1?.id, JSON.stringify(glu1).slice(0, 160));

const browser = await chromium.launch();
const tid = (id) => `[data-testid="${id}"]`;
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
const text = async (page, s) => (await page.locator(s).first().innerText()).replace(/\s+/g, " ").trim();
const until = async (fn, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await fn()) return true; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 150)); } return false; };
const shot = async (page, name, sel) => { if (sel) await page.locator(sel).first().scrollIntoViewIfNeeded(); await page.waitForTimeout(400); await page.screenshot({ path: path.join(OUT, `ptgrp_${name}.png`) }); };
const openEvent = async (p) => { await p.locator(tid("pt-event-row"), { hasText: "2026-S" }).locator("button").first().click(); await p.waitForSelector(tid("pt-event-dialog")); await p.waitForSelector(tid("pt-investigations")); };
const closeInvestigation = async (p) => { await p.keyboard.press("Escape"); await p.waitForSelector(tid("pt-investigation-dialog"), { state: "detached" }); };
const liveRows = () => sqlAll("SELECT * FROM pt_investigations WHERE lab_id = ? AND grouped_into_id IS NULL AND ended_at IS NULL ORDER BY id", A);
const signAs = async (p, role, who) => {
  await p.waitForSelector(tid(`pt-investigation-sign-${role}`), { timeout: 15000 });
  await p.fill(tid(`ptinv-${role}-name`), who.name);
  await p.fill(tid(`ptinv-${role}-password`), pw);
  await p.click(tid(`pt-investigation-sign-${role}-submit`));
};

// ── G1. One per failing analyte ──────────────────────────────────────────────
let page = await openAs(inv);
await openEvent(page);
check("G1. the picker opens for each failing analyte by default", /Each failing analyte without one \(Glucose, Sodium\)/.test(await page.locator(`${tid("pt-investigation-start-for")} option:checked`).innerText()));
await page.click(tid("pt-investigation-start"));
check("G1. Open an investigation opens one for Glucose and one for Sodium", await until(async () => liveRows().length === 2));
const [gId, nId] = liveRows().map((r) => Number(r.id));
await until(async () => (await page.locator(tid(`pt-investigation-row-${nId}`)).count()) === 1);
check("G1. each row says what it covers", (await text(page, tid(`pt-investigation-cover-${gId}`))) === "Glucose" && (await text(page, tid(`pt-investigation-cover-${nId}`))) === "Sodium");
const opts = await page.locator(`${tid("pt-investigation-start-for")} option`).allInnerTexts();
check("G1. the picker now offers Potassium and the whole event, and marks the two that have one", opts.includes("Potassium") && opts.includes("Glucose (has one)") && opts.includes("Sodium (has one)") && opts.includes("The whole event") && !opts.some((o) => /Each failing/.test(o)), opts.join(" | "));
await shot(page, "per_analyte", tid("pt-investigations"));

// ── G2. Grouping ─────────────────────────────────────────────────────────────
await page.check(tid(`pt-investigation-pick-${gId}`));
check("G2. one ticked offers nothing yet", (await page.locator(tid("pt-investigation-group-bar")).count()) === 0);
await page.check(tid(`pt-investigation-pick-${nId}`));
await page.waitForSelector(tid("pt-investigation-group-bar"));
await shot(page, "group_bar", tid("pt-investigation-group-bar"));
await page.click(tid("pt-investigation-group"));
await page.waitForSelector(tid("pt-investigation-body"), { timeout: 20000 });
const G = Number(liveRows()[0].id);
check("G2. grouping opens the grouped one: it says what it covers and holds all four samples", liveRows().length === 1 && liveRows()[0].group_member_ids_json
  && new RegExp(`Grouped: one cause for Glucose, Sodium \\(from investigations #${gId}, #${nId}\\)\\. Its sign-offs cover every analyte listed\\.`).test(await text(page, tid("pt-investigation-cover")))
  && (await page.locator('[data-testid^="ptinv-sample-"][data-testid$="-analyte"]').count()) === 4, await text(page, tid("pt-investigation-cover")));
await shot(page, "grouped_open", tid("pt-investigation-body"));
await closeInvestigation(page);
check("G2. the list has one row, the grouped one, with Ungroup", await until(async () => (await page.locator('[data-testid^="pt-investigation-row-"]').count()) === 1 && (await page.locator(tid(`pt-investigation-ungroup-${G}`)).count()) === 1));
await shot(page, "grouped_list", tid("pt-investigations"));

// ── G3. Ungroup ──────────────────────────────────────────────────────────────
await page.click(tid(`pt-investigation-ungroup-${G}`));
check("G3. Ungroup brings the two back", await until(async () => (await page.locator(tid(`pt-investigation-row-${gId}`)).count()) === 1 && (await page.locator(tid(`pt-investigation-row-${nId}`)).count()) === 1 && (await page.locator(tid(`pt-investigation-row-${G}`)).count()) === 0));
check("G3. the grouped one is kept, ended", sql("SELECT ended_reason FROM pt_investigations WHERE id = ?", G).ended_reason === "ungrouped");

// ── G4. Group again, fill once, three sign-offs ─────────────────────────────
await page.check(tid(`pt-investigation-pick-${gId}`)); await page.check(tid(`pt-investigation-pick-${nId}`));
await page.click(tid("pt-investigation-group"));
await page.waitForSelector(tid("pt-investigation-body"), { timeout: 20000 });
const G2 = Number(liveRows()[0].id);
await page.click(tid("ptinv-category-chem_core")); await page.click(tid("ptinv-event_number-1"));
for (const r of await page.locator('[data-testid^="ptinv-grid-"][data-testid$="-no"]').all()) await r.check();
await page.check(tid("ptinv-grid-acceptable_condition-yes")); await page.check(tid("ptinv-grid-mixup-yes"));
await page.fill(tid("ptinv-findings"), "Samples 1 and 3 were swapped at reconstitution; every analyte on both samples failed.");
await page.click(tid("ptinv-root-pre_analytic"));
await page.fill(tid("ptinv-action"), "Relabeled the reconstitution rack; a second person checks sample order; repeats on both samples within range.");
await page.click(tid("ptinv-retraining-no")); await page.click(tid("ptinv-impact-no"));
await page.fill(tid("ptinv-patient_impact_how"), "A proficiency testing handling error only; QC and patient runs that day showed no shift.");
await page.click(tid("pt-investigation-save"));
check("G4. the shared cause and corrective action save once for both analytes", await until(async () => (await text(page, tid("pt-investigation-save"))) === "Saved" && (await page.locator(tid("pt-investigation-sign-investigator")).count()) === 1));
await signAs(page, "investigator", inv);
await until(async () => /Waiting for the administrative director/.test(await text(page, tid("pt-investigation-state"))));
await page.context().close();
page = await openAs(owner); await openEvent(page);
await page.click(tid(`pt-investigation-open-${G2}`)); await page.waitForSelector(tid("pt-investigation-body"), { timeout: 20000 });
await signAs(page, "administrative_director", owner);
await until(async () => /Waiting for the medical director or designee/.test(await text(page, tid("pt-investigation-state"))));
await page.context().close();
page = await openAs(md); await openEvent(page);
await page.click(tid(`pt-investigation-open-${G2}`)); await page.waitForSelector(tid("pt-investigation-body"), { timeout: 20000 });
await signAs(page, "medical_director", md);
check("G4. one set of sign-offs locks the grouped investigation for both analytes", await until(async () => (await text(page, tid("pt-investigation-state"))) === "Signed and locked"));
const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.click(tid("pt-investigation-pdf"))]);
const pdfPath = path.join(OUT, "ptgrp_investigation.pdf");
fs.writeFileSync(pdfPath, fs.readFileSync(await dl.path()));
const pdfText = execFileSync("pdftotext", ["-layout", pdfPath, "-"], { encoding: "utf8" }).replace(/\s+/g, " ");
check("G4. Print (PDF) names both analytes and says its sign-offs cover them", /Analytes: Glucose, Sodium\. One investigation for 2 analytes with one cause, grouped from investigations/.test(pdfText) && /its sign-offs cover every analyte listed/.test(pdfText)
  && pdfText.includes(`CLIA: ${CLIA}`) && /Dr Mara Director/.test(pdfText) && !/\u2014/.test(pdfText), pdfText.slice(0, 400));
try { execFileSync("python", ["-E", "-P", "-c", "import sys,fitz; fitz.open(sys.argv[1])[0].get_pixmap(dpi=100).save(sys.argv[2])", pdfPath, path.join(OUT, "ptgrp_investigation_p1.png")]); } catch (e) { check("G4. page 1 rendered", false, String(e).slice(0, 160)); }
await closeInvestigation(page);
await page.context().close();
page = await openAs(inv); await openEvent(page);
check("G4. a signed grouped one has no checkbox and no Ungroup", (await page.locator(tid(`pt-investigation-pick-${G2}`)).count()) === 0 && (await page.locator(tid(`pt-investigation-ungroup-${G2}`)).count()) === 0);

// ── G5. The review, printed ──────────────────────────────────────────────────
await page.click(tid("pt-review-start"));
await page.check(tid(`pt-review-investigation-${G2}`));
await page.click(tid("pt-review-save"));
check("G5. the review links the grouped investigation with its analytes", await until(async () => new RegExp(`PT investigation #${G2} of Glucose, Sodium \\(Signed and locked\\)`).test(await text(page, tid(`pt-review-linked-investigation-${G2}`)))));
const reviewId = sql("SELECT id FROM pt_event_reviews WHERE lab_id = ? ORDER BY id DESC", A).id;
const [rdl] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.click(tid(`pt-review-print-${reviewId}`))]);
const rPath = path.join(OUT, "ptgrp_review.pdf");
fs.writeFileSync(rPath, fs.readFileSync(await rdl.path()));
const rText = execFileSync("pdftotext", ["-layout", rPath, "-"], { encoding: "utf8" }).replace(/\s+/g, " ");
check("G5. Print review says the grouped investigation holds each Glucose and Sodium result", (rText.match(new RegExp(`In investigation #${G2}\\b`, "g")) || []).length === 4 && !/\u2014/.test(rText), rText.slice(0, 400));
try { execFileSync("python", ["-E", "-P", "-c", "import sys,fitz; fitz.open(sys.argv[1])[0].get_pixmap(dpi=100).save(sys.argv[2])", rPath, path.join(OUT, "ptgrp_review_p1.png")]); } catch (e) { check("G5. review page 1 rendered", false, String(e).slice(0, 160)); }
await shot(page, "review", tid("pt-investigations"));
await page.context().close();

// ── G6. Dark mode, phone width ───────────────────────────────────────────────
page = await openAs(owner, { colorScheme: "dark" }); await openEvent(page);
await shot(page, "dark", tid("pt-investigations"));
await page.click(tid(`pt-investigation-open-${G2}`)); await page.waitForSelector(tid("pt-investigation-body"), { timeout: 20000 });
await shot(page, "dark_open", tid("pt-investigation-cover"));
await page.context().close();
page = await openAs(owner, { viewport: { width: 390, height: 844 } }); await openEvent(page);
const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check("G6. at phone width the page doesn't scroll sideways", sideways <= 0, String(sideways));
await shot(page, "phone", tid("pt-investigations"));

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
