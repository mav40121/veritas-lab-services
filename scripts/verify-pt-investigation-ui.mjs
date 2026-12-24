// scripts/verify-pt-investigation-ui.mjs
//
// Browser receipt for the PT investigation and corrective action record (Q116, 2026-12-22; Lifepoint Health's form;
// server/ptInvestigations.ts, client/src/components/veritapt/PtInvestigation.tsx). On a LOCAL production build with a scratch DB,
// made-up lab, people and PT results only:
//   I1. an event with an unacceptable result says it calls for an investigation; Open an investigation opens it prefilled
//   I2. text that looks like patient information is refused; the form is filled and saved
//   I3. the TC on the roster signs; the owner signs as the administrative director; the medical director on a view-only seat
//       signs and the record locks (nothing editable)
//   I4. Print (PDF) downloads the printout with the CLIA number, the form's title and the three signatures
//   I5. the owner unlocks with a reason; the signatures move to Earlier signatures and the form opens for changes
//   I6. a review of the event links the investigation as its corrective action
//   I7. dark mode, and the screen at phone width doesn't scroll sideways
// Usage: PW_BASE=http://localhost:5340 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-pt-investigation-ui.mjs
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
const insert = (table, values) => withDb((db) => {
  const row = { ...values };
  for (const c of db.prepare(`PRAGMA table_info(${table})`).all()) if (c.notnull && c.dflt_value == null && !(c.name in row) && c.name !== "id") row[c.name] = /_at$|date/i.test(c.name) ? "2026-11-10T00:00:00Z" : /INT|REAL/i.test(c.type) ? 0 : "x";
  const keys = Object.keys(row);
  return Number(db.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map((k) => "@" + k).join(",")})`).run(row).lastInsertRowid);
});
const pw = ["Pt", "Inv", "77!"].join("-");
const stamp = Date.now();
const register = async (tag, name) => {
  const email = `ptinv-${tag}-${stamp}@example.com`;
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
const tess = person("Tess", "Tester", { title: "MLS" }), mo = person("Mo", "Member", { title: "MLT" });
const inaRow = person("Ina", "Investigator", { title: "Technical Consultant", login_user_id: inv.id });
insert("staff_roles", { employee_id: inaRow, lab_id: staffLab, role: "TC" });
const seat = (u, type, perms) => insert("user_seats", { owner_user_id: owner.id, seat_email: u.email, seat_user_id: u.id, status: "active", permissions: JSON.stringify(perms), invite_token: `ptinv-${stamp}-${u.id}`, lab_id: A, seat_type: type, accepted_at: new Date().toISOString() });
seat(inv, "active", { mode: "edit_all" }); seat(md, "view_only", { mode: "view_all" });
const prog = (await call("POST", `/api/labs/${A}/pt/enrollments`, { vendor: "CAP", program_name: "Chemistry Core", pt_category: "General Chemistry", year_enrolled: 2026 }, inv.token)).body.id;
const rec = async (body) => (await call("POST", `/api/labs/${A}/pt/results`, { enrollment_id: prog, event_id: "2026-B", event_name: "Chemistry Core B", event_date: "2026-03-02", ...body }, inv.token)).body;
const glu = await rec({ analyte: "Glucose", your_result: 130, peer_mean: 100, peer_sd: 5, acceptable_low: 90, acceptable_high: 110, pass_fail: "fail", tested_by_employee_id: tess, your_method: "Hexokinase" });
await rec({ analyte: "Sodium", your_result: 140, peer_mean: 139, peer_sd: 1.5, acceptable_low: 135, acceptable_high: 143, pass_fail: "pass", tested_by_employee_id: tess });
check("fixture: a made-up event with an unacceptable glucose", !!glu?.id, JSON.stringify(glu).slice(0, 160));

const browser = await chromium.launch();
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
const tid = (id) => `[data-testid="${id}"]`;
const text = async (page, s) => (await page.locator(s).first().innerText()).replace(/\s+/g, " ").trim();
const until = async (fn, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await fn()) return true; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 150)); } return false; };
const shot = async (page, name, sel) => { if (sel) await page.locator(sel).first().scrollIntoViewIfNeeded(); await page.waitForTimeout(400); await page.screenshot({ path: path.join(OUT, `ptinv_${name}.png`) }); };
const openEvent = async (p) => { await p.locator(tid("pt-event-row"), { hasText: "2026-B" }).locator("button").first().click(); await p.waitForSelector(tid("pt-event-dialog")); await p.waitForSelector(tid("pt-investigations")); };
const openInvestigation = async (p, id) => { await p.click(tid(`pt-investigation-open-${id}`)); await p.waitForSelector(tid("pt-investigation-body"), { timeout: 20000 }); };
const state = (p) => text(p, tid("pt-investigation-state"));
const signAs = async (p, role, who) => {
  await p.waitForSelector(tid(`pt-investigation-sign-${role}`), { timeout: 15000 });
  await p.fill(tid(`ptinv-${role}-name`), who.name);
  await p.fill(tid(`ptinv-${role}-password`), pw);
  await p.click(tid(`pt-investigation-sign-${role}-submit`));
};

// ── I1. Opening one ──────────────────────────────────────────────────────────
let page = await openAs(inv);
await openEvent(page);
check("I1. the event says it calls for an investigation", /calls for an investigation: Unacceptable, <100%/.test(await text(page, tid("pt-investigation-called"))), await text(page, tid("pt-investigation-called")));
await shot(page, "event_section", tid("pt-investigations"));
await page.click(tid("pt-investigation-start"));
await page.waitForSelector(tid("pt-investigation-body"), { timeout: 20000 });
const invId = sql("SELECT id FROM pt_investigations WHERE lab_id = ? ORDER BY id DESC", A).id;
check("I1. it opens prefilled from the event: year, vendor, the unacceptable glucose and its tester",
  (await page.inputValue(tid("ptinv-survey_year"))) === "2026" && (await page.isChecked(tid("ptinv-vendor-CAP"))) && (await page.isChecked(tid("ptinv-assessment-unacceptable")))
  && (await page.inputValue(tid("ptinv-sample-0-analyte"))) === "Glucose" && (await page.inputValue(tid("ptinv-sample-0-reported"))) === "130"
  && /Tester, Tess/.test(await page.locator(`${tid("ptinv-sample-0-tech")} option:checked`).innerText()) && (await page.locator(tid("ptinv-sample-1-analyte")).count()) === 0);
check("I1. it says what is missing before it can be signed", /Investigation grid: 26 lines not answered/.test(await text(page, tid("pt-investigation-missing"))));
await shot(page, "opened", tid("pt-investigation-body"));

// ── I2. Filling it ───────────────────────────────────────────────────────────
await page.click(tid("ptinv-category-chem_core")); await page.click(tid("ptinv-event_number-1"));
await page.click(tid("ptinv-sample-add"));
await page.fill(tid("ptinv-sample-1-sample"), "CHM-04"); await page.fill(tid("ptinv-sample-1-analyte"), "Glucose"); await page.fill(tid("ptinv-sample-1-reported"), "62");
await page.selectOption(tid("ptinv-sample-0-repeat_tech"), String(mo)); await page.fill(tid("ptinv-sample-0-repeat_result"), "101"); await page.selectOption(tid("ptinv-sample-0-repeat_acceptable"), "yes");
for (const r of await page.locator('[data-testid^="ptinv-grid-"][data-testid$="-no"]').all()) await r.check();
await page.check(tid("ptinv-grid-acceptable_condition-yes")); await page.check(tid("ptinv-grid-calibration-yes"));
await page.fill(tid("ptinv-cal_interval"), "6 months"); await page.fill(tid("ptinv-last_cal_date"), "2026-02-20"); await page.fill(tid("ptinv-last_cal_ver"), "2026-01-15");
await page.fill(tid("ptinv-findings"), "Repeat on MRN 12345678 read 101");
await page.click(tid("ptinv-root-analytic"));
await page.fill(tid("ptinv-action"), "Recalibrated glucose with a new calibrator lot; repeat within range. Effectiveness check: next two events and 30 days of QC.");
await page.click(tid("ptinv-retraining-no")); await page.click(tid("ptinv-impact-no"));
await page.fill(tid("ptinv-patient_impact_how"), "QC in range before and after; the run's patient glucose results showed no shift on the delta check report.");
await page.click(tid("pt-investigation-save"));
check("I2. text that looks like patient information is refused", await until(async () => /looks like patient information/.test(await text(page, `${tid("pt-investigation-dialog")} ${tid("pt-error")}`))));
check("I2. and nothing was saved", !/MRN/.test(sql("SELECT content_json FROM pt_investigations WHERE id = ?", invId).content_json));
await page.fill(tid("ptinv-findings"), "Calibration drift the day of testing; the calibrator lot was near the end of its open stability. Repeat after recalibration within range.");
await page.click(tid("pt-investigation-save"));
check("I2. saved, complete, and the investigator's sign-off is offered", await until(async () => (await text(page, tid("pt-investigation-save"))) === "Saved" && (await page.locator(tid("pt-investigation-missing")).count()) === 0 && (await page.locator(tid("pt-investigation-sign-investigator")).count()) === 1));
const saved = JSON.parse(sql("SELECT content_json FROM pt_investigations WHERE id = ?", invId).content_json);
check("I2. two samples, the repeat tech from the roster, every grid line answered", saved.samples.length === 2 && saved.samples[0].repeat_tech_employee_id === mo && saved.samples[0].repeat_tech_name === "Mo Member" && Object.keys(saved.grid).length === 26 && saved.category === "chem_core");
await shot(page, "filled", tid("pt-investigation-signoffs"));

// ── I3. Three sign-offs ──────────────────────────────────────────────────────
await signAs(page, "investigator", inv);
check("I3. the TC signs; it waits for the administrative director and can't be changed", await until(async () => /Waiting for the administrative director/.test(await state(page))) && (await page.locator(tid("pt-investigation-save")).count()) === 0 && (await page.isDisabled(tid("ptinv-findings"))));
check("I3. the investigator can't sign the next one", /Waiting for the laboratory administrative director to sign/.test(await text(page, tid("pt-investigation-waiting"))));
await page.context().close();
page = await openAs(owner); await openEvent(page); await openInvestigation(page, invId);
await signAs(page, "administrative_director", owner);
check("I3. the owner signs as the administrative director", await until(async () => /Waiting for the medical director or designee/.test(await state(page))));
await page.context().close();
page = await openAs(md); await openEvent(page);
check("I3. a view-only director sees the investigation and no Open an investigation button", (await page.locator(tid("pt-investigation-start")).count()) === 0 && (await page.locator(tid(`pt-investigation-row-${invId}`)).count()) === 1);
await openInvestigation(page, invId);
await signAs(page, "medical_director", md);
check("I3. the medical director, on a view-only seat, signs and it locks", await until(async () => (await state(page)) === "Signed and locked") && /Dr Mara Director/.test(await text(page, tid("pt-investigation-signoff-medical_director"))));
check("I3. each sign-off says how it was signed", /Signed with name and password/.test(await text(page, tid("pt-investigation-signoff-investigator"))) && /Avery Owner/.test(await text(page, tid("pt-investigation-signoff-administrative_director"))));
await shot(page, "locked", tid("pt-investigation-signoffs"));

// ── I4. The printout ─────────────────────────────────────────────────────────
const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.click(tid("pt-investigation-pdf"))]);
const pdfPath = path.join(OUT, "ptinv_printout.pdf");
fs.writeFileSync(pdfPath, fs.readFileSync(await dl.path()));
const pdfText = execFileSync("pdftotext", ["-layout", pdfPath, "-"], { encoding: "utf8" }).replace(/\s+/g, " ");
const signedDay = (await call("GET", `/api/labs/${A}/pt/investigations/${invId}`, undefined, md.token, A)).body.signatures[2].signature.signed_day;
const signedWords = new Date(`${signedDay}T00:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
check("I4. the printout's signature dates are the lab's day the screen shows", (await text(page, tid("pt-investigation-signoff-medical_director"))).includes(signedDay) && (pdfText.match(new RegExp(signedWords, "g")) || []).length === 3, `${signedDay} ${signedWords}`);
check("I4. Print (PDF) downloads the form with the lab, its CLIA, the samples and the three signatures",
  dl.suggestedFilename() === `VeritaPT_Investigation_${invId}.pdf` && /PROFICIENCY TESTING CORRECTIVE ACTION \/ INVESTIGATION FORM/.test(pdfText) && pdfText.includes(`CLIA: ${CLIA}`) && /Alder Creek Lab/.test(pdfText)
  && /CHM-04/.test(pdfText) && /Ina Investigator/.test(pdfText) && /Avery Owner/.test(pdfText) && /Dr Mara Director/.test(pdfText) && /Confidential - For Internal Lab Use Only/.test(pdfText) && /Page 1 of/.test(pdfText) && !/\u2014/.test(pdfText),
  pdfText.slice(0, 300));
try { execFileSync("python", ["-c", "import sys,fitz; fitz.open(sys.argv[1])[0].get_pixmap(dpi=100).save(sys.argv[2])", pdfPath, path.join(OUT, "ptinv_printout_p1.png")]); } catch (e) { check("I4. page 1 rendered", false, String(e).slice(0, 160)); }
await page.context().close();

// ── I5. Unlocking ────────────────────────────────────────────────────────────
page = await openAs(owner); await openEvent(page); await openInvestigation(page, invId);
await page.fill(tid("pt-investigation-unlock-reason"), "Corrected the last calibration date");
await page.click(tid("pt-investigation-unlock-submit"));
check("I5. unlocked with a reason: in progress, editable, the three signatures under Earlier signatures",
  await until(async () => (await state(page)) === "In progress" && !(await page.isDisabled(tid("ptinv-findings"))) && /Corrected the last calibration date/.test(await text(page, tid("pt-investigation-history")))));
check("I5. each signature is kept, marked removed", sql("SELECT COUNT(*) AS n FROM pt_investigation_signatures WHERE investigation_id = ? AND revoked_at IS NOT NULL", invId).n === 3);
await shot(page, "unlocked", tid("pt-investigation-history"));
await page.keyboard.press("Escape");
await page.waitForSelector(tid("pt-investigation-dialog"), { state: "detached" });

// ── I6. The review links it ──────────────────────────────────────────────────
await page.click(tid("pt-review-start"));
await page.check(tid(`pt-review-investigation-${invId}`));
await page.click(tid("pt-review-save"));
check("I6. a review of the event links the investigation as its corrective action", await until(async () => /Investigation: PT investigation #\d+ of Glucose \(In progress\)/.test(await text(page, tid(`pt-review-linked-investigation-${invId}`)))));
await shot(page, "review_link", tid("pt-review"));
await page.context().close();

// ── I7. Dark mode, phone width ───────────────────────────────────────────────
page = await openAs(owner, { colorScheme: "dark" }); await openEvent(page); await openInvestigation(page, invId);
await shot(page, "dark", tid("pt-investigation-body"));
await page.context().close();
page = await openAs(owner, { viewport: { width: 390, height: 844 } }); await openEvent(page); await openInvestigation(page, invId);
const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check("I7. at phone width the page doesn't scroll sideways (the samples table scrolls in its own box)", sideways <= 0, String(sideways));
await shot(page, "phone");

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
