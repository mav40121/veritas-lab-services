// scripts/verify-competency-training-checklist-ui.mjs
//
// Browser receipt for B16a: an item-by-item training checklist for each method, signed by the trainer and the trainee. LOCAL
// production build + scratch DB only; a made-up laboratory and people. Proves on screen:
//   1. an editor writes the method's training checklist on the method page (ordered items, saved as version 1)
//   2. the person's record shows the training item by item: Not started, then In progress (n of N items) as items are marked done
//      with their date and who trained
//   3. with every item done, the trainer signs as themselves (name and password) on the person's record
//   4. the trainee signs as themselves on their own Staff login, and the record reads Complete with both signatures and dates
//   5. another person's initial competency sign-off warns that their training isn't complete, holds Sign until the evaluator ticks
//      the acknowledgement, and the signed record says it was acknowledged, by whom and when (it doesn't block)
//   6. light and dark, 1280 and 390 px wide, with no sideways scroll and no Content-Security-Policy violations
// Run: PW_BASE=http://localhost:<port> SCRATCH_DB=<db> OUT=<dir> node scripts/verify-competency-training-checklist-ui.mjs
import fs from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT, DB = process.env.SCRATCH_DB;
const PW = ["Train", "list", "ui", "16!"].join("-");
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, path, body, token) => {
  const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  try { return { status: r.status, body: await r.json() }; } catch { return { status: r.status, body: {} }; }
};
const db = (fn) => { const d = new Database(DB); try { return fn(d); } finally { d.close(); } };
const now = new Date().toISOString();
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
fs.mkdirSync(OUT, { recursive: true });

// ── Setup: a lab, Sam Rivera (in training, Staff login), Pat Lowe (not trained yet), Casey Tate (TC), Morgan Chen (TS, editor) ──
const owner = (await call("POST", "/api/auth/register", { email: "b16a-ui-owner@owner.test", password: PW, name: "Jordan Ellis", hipaa_acknowledged: true })).body;
const lab = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: "b16a-ui-owner@owner.test", labName: "Example Hospital Laboratory", plan: "hospital" })).body?.labId;
const L = `/api/labs/${lab}`;
await call("POST", `${L}/staff/lab`, { labName: "Example Hospital Laboratory", cliaNumber: "00D0000000", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, owner.token);
const mapId = (await call("POST", `${L}/veritamap/maps`, { name: "Core" }, owner.token)).body.id;
await call("POST", `/api/admin/veritamap/seed-map?secret=${ADMIN}`, { mapId, defaultActive: 1, instruments: [{ name: "CH-500 Chemistry", category: "Chemistry", tests: [{ analyte: "Made-up Glucose", specialty: "Chemistry", complexity: "MODERATE", active: 1 }] }] });
const CHEM = db((d) => d.prepare("SELECT id FROM veritamap_instruments WHERE instrument_name = 'CH-500 Chemistry' AND map_id = ?").get(mapId).id);
const person = async (last, first, roles = []) => (await call("POST", `${L}/staff/employees`, { lastName: last, firstName: first, title: roles.length ? "" : "MLS", highestComplexity: "M", performsTesting: true, hireDate: "2019-03-01", roles }, owner.token)).body.id;
const sam = await person("Rivera", "Sam");
const pat = await person("Lowe", "Pat");
await person("Tate", "Casey", [{ role: "TC", specialtyNumber: 7 }]);
const morgan = await person("Chen", "Morgan", [{ role: "TS", specialtyNumber: 7 }]);
db((d) => { for (const e of [sam, pat]) d.prepare("INSERT INTO staff_employee_instruments (employee_id, instrument_id, created_at) VALUES (?, ?, ?)").run(e, CHEM, now); });
const people = {};
for (const [tag, email, name, rosterId, seatType] of [["sam", "sam@example.test", "Sam Rivera", sam, "staff_portal"], ["morgan", "morgan@example.test", "Morgan Chen", morgan, "active"]]) {
  const reg = (await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true })).body;
  db((d) => {
    d.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?,?,?,'active',1,?,?,?)").run(lab, reg.user.id, "staff", now, now, now);
    d.prepare("UPDATE users SET lab_id = ?, has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?").run(lab, reg.user.id);
    d.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id)
      VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`).run(owner.user.id, email, reg.user.id, now, now, seatType === "active" ? '{"mode":"edit_all"}' : '{"mode":"view_all"}', `b16a-ui-${tag}-${Date.now()}`, lab, seatType, seatType === "staff_portal" ? rosterId : null);
    if (seatType === "active") d.prepare("UPDATE staff_employees SET login_user_id = ? WHERE id = ?").run(reg.user.id, rosterId);
    d.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(reg.user.id);
  });
  const login = (await call("POST", "/api/auth/login", { email, password: PW })).body;
  people[tag] = { email, name, id: reg.user.id, token: login.token, user: login.user };
}
db((d) => { d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?").run(owner.user.id); d.prepare("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?").run(lab); });
// Pat's competency entries, so the initial can be signed; the observer's own signature isn't in play (made before it went live).
const day = daysAgo(3);
const saved = await call("PUT", `${L}/competency/employee/${pat}/test-system/${CHEM}`, { elements: [
  { num: 1, specimenId: "QA-1601", observerInitials: "CT", dateObserved: day, passed: true },
  { num: 2, evidence: "Result review", date: day, passed: true },
  { num: 3, qcDate: day, passed: true },
  { num: 4, dateObserved: day, observerInitials: "CT", passed: true },
  { num: 5, samples: [{ sampleType: "PT", sampleId: "PT-2026-1", acceptable: true }], passed: true },
  { num: 6, quizId: "Q-CH-1", score: 100, dateTaken: day, passed: true },
] }, owner.token);
db((d) => d.prepare("UPDATE competency_assessment_items SET observer_sign_required = NULL WHERE instrument_id = ?").run(CHEM));
check("0. a lab, the CH-500 Chemistry method, Sam on a Staff login, Morgan on an editor seat, Pat's entries", !!lab && saved.status === 200 && !!people.sam.token && !!people.morgan.token, JSON.stringify(saved.body));

const browser = await chromium.launch();
const csp = [];
const open = async (who, scheme, width, path) => {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme });
  ctx.on("page", (pg) => pg.on("console", (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) csp.push(m.text()); }));
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  await page.evaluate(([t, u, l]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify({ ...u, hasCompletedOnboarding: true, onboardingSeen: true })); localStorage.setItem("veritas_active_lab_id", String(l)); }, [who.token, who.user, lab]);
  await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
  return { ctx, page };
};
const noSideways = async (page, width) => (await page.evaluate(() => document.documentElement.scrollWidth)) <= width + 1;
const methodPath = `/labs/${lab}/veritacomp-app/instrument/${CHEM}`;
const personPath = (emp) => `/labs/${lab}/veritacomp-app/employee/${emp}?method=${CHEM}`;
const items = ["Load reagents and check on-board stability", "Run and review a calibration", "Run QC at both levels and accept or reject the run", "Unload, cap and store reagents at the end of the day"];

// 1. Morgan writes the method's training checklist on the method page.
{
  const { ctx, page } = await open(people.morgan, "light", 1280, methodPath);
  await page.getByTestId("training-checklist").waitFor({ timeout: 20000 });
  check("1. light: the method page has a Training checklist card, none written yet", /No checklist yet/.test(await page.getByTestId("training-checklist-summary").innerText()));
  await page.getByTestId("training-checklist-edit").click();
  for (let i = 0; i < items.length; i++) {
    if (i > 0) await page.getByTestId("training-checklist-add").click();
    await page.getByTestId("training-checklist-input").nth(i).fill(items[i]);
  }
  await page.getByTestId("training-checklist-note").fill("First version, from the bench training binder");
  await page.getByTestId("training-checklist-editor").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/1-write-checklist-light.png`, fullPage: true });
  await page.getByTestId("training-checklist-save").click();
  await page.getByTestId("training-checklist-items").waitFor({ timeout: 10000 });
  const listed = await page.getByTestId("training-checklist-item").allInnerTexts();
  const rows = db((d) => d.prepare("SELECT v.version_no, COUNT(i.id) AS n FROM competency_training_checklist_versions v JOIN competency_training_checklist_items i ON i.version_id = v.id WHERE v.lab_id = ? GROUP BY v.id").all(lab));
  check("1. light: saved as version 1 with the four items in order", listed.join("|") === items.join("|") && rows.length === 1 && rows[0].version_no === 1 && rows[0].n === 4
    && /Version 1, saved \d\d\/\d\d\/\d{4} by Morgan Chen/.test(await page.getByTestId("training-checklist-summary").innerText()), `${listed.join("|")} ${JSON.stringify(rows)}`);
  await page.screenshot({ path: `${OUT}/1-checklist-saved-light.png`, fullPage: true });
  await ctx.close();
}
{
  const { ctx, page } = await open(people.morgan, "dark", 390, methodPath);
  await page.getByTestId("training-checklist-items").waitFor({ timeout: 20000 });
  check("1. dark 390: the checklist reads on a phone with no sideways scroll", await noSideways(page, 390));
  await page.getByTestId("training-checklist").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/1-checklist-dark-390.png`, fullPage: true });
  await ctx.close();
}

// 2. Morgan marks Sam's items done over several days, each with who trained, on Sam's record.
const markItem = async (page, i, date, trainer) => {
  await page.getByTestId("training-item").nth(i).getByTestId("training-item-mark").click();
  await page.getByTestId("training-item-form").waitFor({ timeout: 10000 });
  await page.getByTestId("training-item-date").fill(date);
  await page.getByTestId("training-item-trainer").locator("option", { hasText: trainer }).first().waitFor({ state: "attached", timeout: 10000 });
  await page.getByTestId("training-item-trainer").selectOption({ label: trainer });
  await page.getByTestId("training-item-save").click();
  await page.getByTestId("training-item").nth(i).getByTestId("training-item-done").waitFor({ timeout: 10000 });
};
{
  const { ctx, page } = await open(people.morgan, "light", 1280, personPath(sam));
  await page.getByTestId("method-training").waitFor({ timeout: 20000 });
  check("2. light: Sam's record shows the method's checklist, Not started", (await page.getByTestId("training-state").innerText()).trim() === "Not started" && (await page.getByTestId("training-item").count()) === 4);
  await markItem(page, 0, daysAgo(6), "Casey Tate");
  await markItem(page, 1, daysAgo(4), "Morgan Chen");
  const state = (await page.getByTestId("training-state").innerText()).trim();
  const first = await page.getByTestId("training-item").nth(0).innerText();
  check("2. light: In progress (2 of 4 items), each done item with its date and who trained", state === "In progress (2 of 4 items)" && /Done \d\d\/\d\d\/\d{4}, trained by Casey Tate/.test(first), `${state} | ${first}`);
  check("2. light: the method list shows the training too", /Training: In progress \(2 of 4 items\)/.test(await page.getByTestId("test-system-list").innerText()));
  await page.getByTestId("method-training").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/2-training-in-progress-light.png`, fullPage: true });
  await ctx.close();
}
{
  const { ctx, page } = await open(people.morgan, "dark", 390, personPath(sam));
  await page.getByTestId("method-training").waitFor({ timeout: 20000 });
  check("2. dark 390: In progress reads on a phone with no sideways scroll", (await page.getByTestId("training-state").innerText()).trim() === "In progress (2 of 4 items)" && await noSideways(page, 390));
  await page.getByTestId("method-training").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/2-training-in-progress-dark-390.png`, fullPage: true });
  await ctx.close();
}

// 3. The last two items, then Morgan signs as the trainer.
{
  const { ctx, page } = await open(people.morgan, "light", 1280, personPath(sam));
  await page.getByTestId("method-training").waitFor({ timeout: 20000 });
  await markItem(page, 2, daysAgo(2), "Casey Tate");
  await markItem(page, 3, daysAgo(1), "Morgan Chen");
  check("3. light: every item done, the training waits for both signatures", (await page.getByTestId("training-state").innerText()).trim() === "Waiting for the trainer's and trainee's signatures");
  await page.getByTestId("training-sign-trainer").waitFor({ timeout: 10000 });
  check("3. light: Morgan, who may evaluate this method, gets the trainer's signature form; not the trainee's", (await page.getByTestId("training-sign-trainee").count()) === 0
    && /I trained Sam on each item of this checklist for CH-500 Chemistry/.test(await page.getByTestId("training-sign-trainer").innerText()));
  await page.getByTestId("training-trainer-name").fill("Morgan Chen");
  await page.getByTestId("training-trainer-password").fill(PW);
  await page.getByTestId("training-sign-trainer").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/3-trainer-signs-light.png`, fullPage: true });
  await page.getByTestId("training-sign-trainer-submit").click();
  await page.getByTestId("training-sign-trainer").waitFor({ state: "detached", timeout: 15000 });
  const tr = await page.getByTestId("training-trainer-signature").innerText();
  check("3. light: the trainer's signature: name, role, date and time, how it was signed", /Morgan Chen, Technical Supervisor, \d\d\/\d\d\/\d{4} \d{1,2}:\d\d (AM|PM)/.test(tr) && /Signed with name and password/.test(tr)
    && (await page.getByTestId("training-state").innerText()).trim() === "Waiting for the trainee's signature" && (await page.getByTestId("training-item-mark").count()) === 0, tr);
  await ctx.close();
}

// 4. Sam signs as the trainee on the Staff login, on a phone, in dark mode.
{
  const { ctx, page } = await open(people.sam, "dark", 390, `/labs/${lab}/veritacomp-app/employee/${sam}`);
  await page.getByTestId("method-training").waitFor({ timeout: 20000 });
  await page.getByTestId("training-sign-trainee").waitFor({ timeout: 10000 });
  check("4. dark 390: Sam's Staff login sees its own training, no Mark buttons and no trainer form", (await page.getByTestId("training-item-mark").count()) === 0 && (await page.getByTestId("training-sign-trainer").count()) === 0
    && /I was trained on each item of this checklist for CH-500 Chemistry/.test(await page.getByTestId("training-sign-trainee").innerText()));
  await page.getByTestId("training-trainee-name").fill("Sam Rivera");
  await page.getByTestId("training-trainee-password").fill(PW);
  check("4. dark 390: no sideways scroll", await noSideways(page, 390));
  await page.getByTestId("training-sign-trainee").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/4-trainee-signs-dark-390.png`, fullPage: true });
  await page.getByTestId("training-sign-trainee-submit").click();
  await page.getByTestId("training-complete").waitFor({ timeout: 15000 });
  const done = await page.getByTestId("training-complete").innerText();
  check("4. dark 390: Complete, with both signatures and their dates", (await page.getByTestId("training-state").innerText()).trim() === "Complete" && /Trainer Morgan Chen signed \d\d\/\d\d\/\d{4}; trainee Sam Rivera signed \d\d\/\d\d\/\d{4}/.test(done), done);
  await page.getByTestId("method-training").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/4-complete-own-dark-390.png`, fullPage: true });
  await ctx.close();
}
{
  const { ctx, page } = await open(people.morgan, "light", 1280, personPath(sam));
  await page.getByTestId("training-complete").waitFor({ timeout: 20000 });
  const row = db((d) => d.prepare("SELECT * FROM competency_trainings WHERE lab_id = ? AND staff_employee_id = ?").get(lab, sam));
  check("5. light: the record shows Complete with both signatures, and the row keeps both", (await page.getByTestId("training-state").innerText()).trim() === "Complete"
    && /Sam Rivera/.test(await page.getByTestId("training-trainee-signature").innerText()) && !!row?.trainer_signed_at && !!row?.trainee_signed_at && !!row?.completed_at, JSON.stringify(row));
  await page.getByTestId("method-training").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/5-record-complete-light.png`, fullPage: true });
  await ctx.close();
}

// 6. Pat's initial sign-off warns that Pat's training isn't complete. The phone pass looks only; the light pass signs.
for (const [scheme, width, tag] of [["dark", 390, "dark-390"], ["light", 1280, "light"]]) {
  const { ctx, page } = await open(people.morgan, scheme, width, personPath(pat));
  await page.getByTestId("method-sign-form").waitFor({ timeout: 20000 });
  await page.getByTestId("determination-select").selectOption("pass");
  await page.getByTestId("method-sign-name").fill("Morgan Chen");
  await page.getByTestId("method-sign-password").fill(PW);
  const warn = await page.getByTestId("training-warning").innerText();
  check(`6. ${tag}: the initial sign-off warns that Pat's training isn't complete, and says it can still be signed`, /Pat's training checklist for this method isn't complete \(Not started\)/.test(warn) && /You can still sign the initial competency/.test(warn), warn);
  check(`6. ${tag}: Sign waits for the acknowledgement`, await page.getByTestId("sign-method").isDisabled());
  await page.getByTestId("training-ack").check();
  check(`6. ${tag}: ticked, Sign is open`, await page.getByTestId("sign-method").isEnabled());
  check(`6. ${tag}: no sideways scroll`, await noSideways(page, width));
  await page.getByTestId("training-warning").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/6-signoff-warning-${tag}.png`, fullPage: true });
  if (tag === "light") {
    await page.getByTestId("sign-method").click();
    await page.getByTestId("method-training-acknowledged").waitFor({ timeout: 15000 });
    const ack = await page.getByTestId("method-training-acknowledged").innerText();
    const row = db((d) => d.prepare("SELECT * FROM competency_method_signoffs WHERE staff_employee_id = ? AND instrument_id = ?").get(pat, CHEM));
    check("6. signed: the record says it was acknowledged, by Morgan Chen, and the row keeps it", /Acknowledged by Morgan Chen on \d\d\/\d\d\/\d{4}/.test(ack) && JSON.parse(row?.training_unfinished_json || "{}").state === "not_started" && row?.determination === "pass", `${ack} ${JSON.stringify(row)}`);
    await page.getByTestId("method-training-acknowledged").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${OUT}/6-signed-acknowledged-light.png`, fullPage: true });
  }
  await ctx.close();
}
check("7. no Content-Security-Policy violations", csp.length === 0, csp.slice(0, 2).join(" | "));
await browser.close();
console.log(failures ? `${failures} FAIL` : "ALL PASS");
process.exit(failures ? 1 : 0);
