// scripts/verify-competency-method-documents-ui.mjs
//
// Browser receipt for B22 (owner decision 2026-12-02, option 1): SOP read-and-sign linked to competency. LOCAL production build +
// scratch DB only; a made-up laboratory, people and procedures. Proves on screen:
//   1. the method page lists the procedures behind the competency, and an editor links them from the lab's approved documents
//   2. the person's record lists each linked procedure: Signed version X on <date>, Signed an older version, Not signed
//   3. the method sign-off warns about the procedures not signed at their current version, holds Sign until the evaluator ticks the
//      acknowledgement, and the signed record then says it was acknowledged, by whom and when (it doesn't block)
//   4. a Staff login reads the same list on its own record
//   5. light and dark, 1280 and 390 px wide, with no sideways scroll and no Content-Security-Policy violations
// Run: PW_BASE=http://localhost:<port> SCRATCH_DB=<db> OUT=<dir> node scripts/verify-competency-method-documents-ui.mjs
import fs from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT, DB = process.env.SCRATCH_DB;
const PW = ["Sop", "link", "ui", "22!"].join("-");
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

// ── Setup: a lab, Sam Rivera (tested, Staff login), Casey Tate (TC), Morgan Chen (TS, editor), three made-up procedures ──
const owner = (await call("POST", "/api/auth/register", { email: "b22-ui-owner@owner.test", password: PW, name: "Jordan Ellis", hipaa_acknowledged: true })).body;
const lab = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: "b22-ui-owner@owner.test", labName: "Example Hospital Laboratory", plan: "hospital" })).body?.labId;
const L = `/api/labs/${lab}`, P = `${L}/veritapolicy`;
await call("POST", `${L}/staff/lab`, { labName: "Example Hospital Laboratory", cliaNumber: "00D0000000", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, owner.token);
const mapId = (await call("POST", `${L}/veritamap/maps`, { name: "Core" }, owner.token)).body.id;
await call("POST", `/api/admin/veritamap/seed-map?secret=${ADMIN}`, { mapId, defaultActive: 1, instruments: [{ name: "CH-500 Chemistry", category: "Chemistry", tests: [{ analyte: "Made-up Glucose", specialty: "Chemistry", complexity: "MODERATE", active: 1 }] }] });
const CHEM = db((d) => d.prepare("SELECT id FROM veritamap_instruments WHERE instrument_name = 'CH-500 Chemistry' AND map_id = ?").get(mapId).id);
const person = async (last, first, roles = []) => (await call("POST", `${L}/staff/employees`, { lastName: last, firstName: first, title: roles.length ? "" : "MLS", highestComplexity: "M", performsTesting: true, hireDate: "2019-03-01", roles }, owner.token)).body.id;
const sam = await person("Rivera", "Sam");
await person("Tate", "Casey", [{ role: "TC", specialtyNumber: 7 }]);
const morgan = await person("Chen", "Morgan", [{ role: "TS", specialtyNumber: 7 }]);
db((d) => d.prepare("INSERT INTO staff_employee_instruments (employee_id, instrument_id, created_at) VALUES (?, ?, ?)").run(sam, CHEM, now));
const people = {};
for (const [tag, email, name, rosterId, seatType] of [["sam", "sam@example.test", "Sam Rivera", sam, "staff_portal"], ["morgan", "morgan@example.test", "Morgan Chen", morgan, "active"]]) {
  const reg = (await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true })).body;
  db((d) => {
    d.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?,?,?,'active',1,?,?,?)").run(lab, reg.user.id, "staff", now, now, now);
    d.prepare("UPDATE users SET lab_id = ?, has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?").run(lab, reg.user.id);
    d.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id)
      VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`).run(owner.user.id, email, reg.user.id, now, now, seatType === "active" ? '{"mode":"edit_all"}' : '{"mode":"view_all"}', `b22-ui-${tag}-${Date.now()}`, lab, seatType, seatType === "staff_portal" ? rosterId : null);
    if (seatType === "active") d.prepare("UPDATE staff_employees SET login_user_id = ? WHERE id = ?").run(reg.user.id, rosterId);
    d.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(reg.user.id);
  });
  const login = (await call("POST", "/api/auth/login", { email, password: PW })).body;
  people[tag] = { email, name, id: reg.user.id, token: login.token, user: login.user };
}
db((d) => { d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?").run(owner.user.id); d.prepare("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?").run(lab); });
const upload = async (path, title, extra = {}) => {
  const fd = new FormData();
  fd.append("file", new Blob([Buffer.from(`Made-up procedure text for ${title || "a revision"}.\n`)], { type: "text/plain" }), "procedure.txt");
  if (title) fd.append("title", title);
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  const r = await fetch(BASE + path, { method: "POST", headers: { Authorization: `Bearer ${owner.token}` }, body: fd });
  return r.json().catch(() => ({}));
};
const docs = {};
for (const [key, title, num] of [["glucose", "Glucose Testing on the CH-500", "SOP-CH-101"], ["calibration", "CH-500 Calibration", "SOP-CH-102"], ["maintenance", "CH-500 Daily Maintenance", "SOP-CH-103"]]) {
  const d = await upload(`${P}/documents`, title);
  docs[key] = Number(d.id);
  db((x) => x.prepare("UPDATE policy_documents SET status = 'approved', doc_number = ? WHERE id = ?").run(num, docs[key]));
}
const day = daysAgo(8);
const saved = await call("PUT", `${L}/competency/employee/${sam}/test-system/${CHEM}`, { elements: [
  { num: 1, specimenId: "QA-2201", observerInitials: "CT", dateObserved: day, passed: true },
  { num: 2, evidence: "Result review", date: day, passed: true },
  { num: 3, qcDate: day, passed: true },
  { num: 4, dateObserved: day, observerInitials: "CT", passed: true },
  { num: 5, samples: [{ sampleType: "PT", sampleId: "PT-2026-1", acceptable: true }], passed: true },
  { num: 6, quizId: "Q-CH-1", score: 100, dateTaken: day, passed: true },
] }, owner.token);
// Entries made before the observer's own signature went live wait for nobody, so the only thing in play at sign-off is this warning.
db((d) => d.prepare("UPDATE competency_assessment_items SET observer_sign_required = NULL WHERE instrument_id = ?").run(CHEM));
check("0. a lab, Sam's CH-500 Chemistry entries, Sam on a Staff login, Morgan on an editor seat, three approved procedures", !!lab && saved.status === 200 && !!people.sam.token && !!people.morgan.token && Object.values(docs).every((x) => x > 0), JSON.stringify(saved.body));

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
const personPath = `/labs/${lab}/veritacomp-app/employee/${sam}?method=${CHEM}`;

// 1. Morgan links the three procedures to the method from the lab's approved documents.
{
  const { ctx, page } = await open(people.morgan, "light", 1280, methodPath);
  await page.getByTestId("method-documents").waitFor({ timeout: 20000 });
  check("1. light: the method page has Procedures behind this competency, empty to start", (await page.getByTestId("method-documents-none").count()) === 1);
  await page.getByTestId("method-documents-link").click();
  await page.getByTestId("method-documents-picker").waitFor({ timeout: 10000 });
  await page.getByTestId("method-documents-choice").first().waitFor({ timeout: 10000 });
  check("1. light: the picker offers the lab's three approved procedures", (await page.getByTestId("method-documents-choice").count()) === 3);
  await page.getByTestId("method-documents-search").fill("CH-500");
  await page.screenshot({ path: `${OUT}/1-link-picker-light.png`, fullPage: true });
  for (let i = 0; i < 3; i++) {
    await page.getByTestId("method-documents-choose").first().click();
    await page.waitForTimeout(900);
  }
  await page.keyboard.press("Escape");
  await page.getByTestId("method-document").nth(2).waitFor({ timeout: 10000 });
  const listed = await page.getByTestId("method-documents-list").innerText();
  check("1. light: three procedures linked, each with its version", (await page.getByTestId("method-document").count()) === 3 && (listed.match(/Version 1\.0/g) || []).length === 3, listed);
  const rows = db((d) => d.prepare("SELECT COUNT(*) AS n FROM competency_method_documents WHERE lab_id = ? AND removed_at IS NULL").get(lab).n);
  const rules = db((d) => d.prepare("SELECT COUNT(*) AS n FROM policy_read_sign_assignments WHERE lab_id = ? AND target_type = 'competency' AND removed_at IS NULL").get(lab).n);
  check("1. three links, and three VeritaDC read-and-sign rules for the method's people", rows === 3 && rules === 3, `${rows} ${rules}`);
  await page.screenshot({ path: `${OUT}/1-method-documents-light.png`, fullPage: true });
  await ctx.close();
}
{
  const { ctx, page } = await open(people.morgan, "dark", 390, methodPath);
  await page.getByTestId("method-document").first().waitFor({ timeout: 20000 });
  check("1. dark 390: the list reads on a phone with no sideways scroll", await noSideways(page, 390));
  await page.screenshot({ path: `${OUT}/1-method-documents-dark-390.png`, fullPage: true });
  await ctx.close();
}

// Sam signs two of them through My sign-offs (open, then name and password), as before; the calibration procedure then gets version 2.0.
const version = (id) => db((d) => d.prepare("SELECT current_version_id AS v FROM policy_documents WHERE id = ?").get(id).v);
for (const id of [docs.glucose, docs.calibration]) {
  await call("GET", `/api/staff-portal-session/policies/${id}/render`, undefined, people.sam.token);
  const s = await call("POST", `/api/staff-portal-session/policies/${id}/sign`, { employee_id: sam, version_id: version(id), typed_signature: "Sam Rivera", password: PW }, people.sam.token);
  check(`2. Sam signs document ${id} through My sign-offs, assigned by the link`, s.status === 200, JSON.stringify(s.body));
}
await upload(`${P}/documents/${docs.calibration}/versions`, "", { is_major_revision: "true" });
db((d) => d.prepare("UPDATE policy_documents SET status = 'approved' WHERE id = ?").run(docs.calibration));

// 2 and 3. The person's record: the three states, then the sign-off warning. The phone pass looks only; the light pass signs.
for (const [scheme, width, tag] of [["dark", 390, "dark-390"], ["light", 1280, "light"]]) {
  const { ctx, page } = await open(people.morgan, scheme, width, personPath);
  await page.getByTestId("linked-docs").waitFor({ timeout: 20000 });
  const text = await page.getByTestId("linked-docs").innerText();
  check(`2. ${tag}: the record lists each procedure as signed, signed an older version, or not signed`,
    (await page.getByTestId("linked-doc-state-signed").count()) === 1 && (await page.getByTestId("linked-doc-state-older_version").count()) === 1 && (await page.getByTestId("linked-doc-state-not_signed").count()) === 1
    && /Signed version 1\.0 on \d\d\/\d\d\/\d{4}/.test(text) && /Signed an older version \(1\.0\); the current version is 2\.0/.test(text) && /Not signed/.test(text), text);
  await page.screenshot({ path: `${OUT}/2-person-record-${tag}.png`, fullPage: true });
  await page.getByTestId("determination-select").selectOption("pass");
  await page.getByTestId("method-sign-name").fill("Morgan Chen");
  await page.getByTestId("method-sign-password").fill(PW);
  const warn = await page.getByTestId("sop-warning").innerText();
  check(`3. ${tag}: the sign form names the two procedures Sam hasn't signed at their current version, and says it can still be signed`, /Sam hasn't signed the current version of 2 procedures/.test(warn) && /SOP-CH-102/.test(warn) && /SOP-CH-103/.test(warn) && !/SOP-CH-101/.test(warn) && /You can still sign/.test(warn), warn);
  check(`3. ${tag}: Sign waits for the acknowledgement`, await page.getByTestId("sign-method").isDisabled());
  await page.getByTestId("sop-ack").check();
  check(`3. ${tag}: ticked, Sign is open`, await page.getByTestId("sign-method").isEnabled());
  check(`3. ${tag}: no sideways scroll`, await noSideways(page, width));
  await page.getByTestId("sop-warning").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/3-signoff-warning-${tag}.png`, fullPage: true });
  if (tag === "light") {
    await page.getByTestId("sign-method").click();
    await page.getByTestId("method-sop-acknowledged").waitFor({ timeout: 15000 });
    const ack = await page.getByTestId("method-sop-acknowledged").innerText();
    const row = db((d) => d.prepare("SELECT * FROM competency_method_signoffs WHERE staff_employee_id = ? AND instrument_id = ?").get(sam, CHEM));
    check("3. signed: the record says it was acknowledged, by Morgan Chen, and the row keeps it", /Acknowledged by Morgan Chen on \d\d\/\d\d\/\d{4}/.test(ack) && JSON.parse(row?.sop_unsigned_json || "[]").length === 2 && row?.determination === "pass", `${ack} ${JSON.stringify(row)}`);
    await page.screenshot({ path: `${OUT}/3-signed-acknowledged-light.png`, fullPage: true });
  }
  await ctx.close();
}

// 4. Sam's own record on the Staff login.
{
  const { ctx, page } = await open(people.sam, "dark", 390, `/labs/${lab}/veritacomp-app/employee/${sam}`);
  await page.getByTestId("linked-docs").waitFor({ timeout: 20000 });
  const own = await page.getByTestId("linked-docs").innerText();
  check("4. dark 390: Sam's Staff login sees the same three states and where to sign", (await page.getByTestId("linked-doc").count()) === 3 && /Read and sign them under My sign-offs/.test(own) && (await page.getByTestId("linked-docs-manage").count()) === 0, own);
  check("4. dark 390: no sideways scroll", await noSideways(page, 390));
  await page.screenshot({ path: `${OUT}/4-own-record-dark-390.png`, fullPage: true });
  await ctx.close();
}
check("5. no Content-Security-Policy violations", csp.length === 0, csp.slice(0, 2).join(" | "));
await browser.close();
console.log(failures ? `${failures} FAIL` : "ALL PASS");
process.exit(failures ? 1 : 0);
