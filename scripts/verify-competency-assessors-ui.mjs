// scripts/verify-competency-assessors-ui.mjs
//
// Browser receipt for B20 (owner decision 2026-12-02, option 1): competency assessors assigned to an employee. LOCAL production
// build + scratch DB only; made-up laboratory, people and results. Proves on screen:
//   1. the owner opens Sam's record: "Assessors: Any qualified assessor", Assign assessors lists only people who qualify (never Sam,
//      never someone without a supervisory role), and saving Casey reads "Assessors: Casey Tate (all methods)", with one audit row;
//      a sign-off from paper dated before the assignment can name Morgan, one dated today can't
//   2. Morgan, qualified but not assigned, opens Sam's record on a phone in dark mode: the method names its assigned assessor, Morgan's
//      "You sign as" says why Morgan can't sign, Sign stays off, and the observation naming Morgan says it can't be signed by them;
//      the server refuses Morgan's signature with the names (NOT_ASSIGNED)
//   3. Casey's "Waiting for your signature" filters to "Assigned to me"
//   4. light and dark, 1280 and 390 px wide, no sideways scroll and no Content-Security-Policy violations
// Run: PW_BASE=http://localhost:<port> SCRATCH_DB=<db> OUT=<dir> node scripts/verify-competency-assessors-ui.mjs
import fs from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT, DB = process.env.SCRATCH_DB;
const PW = ["Assess", "ors", "ui", "20k!"].join("-");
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

// ── Setup: a lab, Sam (tested), Casey Tate (TC), Morgan Chen (TS), Dana Lowe (LD), Kim Lund (no supervisory role) ──
const owner = (await call("POST", "/api/auth/register", { email: "b20-ui-owner@owner.test", password: PW, name: "Jordan Ellis", hipaa_acknowledged: true })).body;
const lab = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: "b20-ui-owner@owner.test", labName: "Example Hospital Laboratory", plan: "hospital" })).body?.labId;
const L = `/api/labs/${lab}`;
await call("POST", `${L}/staff/lab`, { labName: "Example Hospital Laboratory", cliaNumber: "00D0000000", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, owner.token);
const mapId = (await call("POST", `${L}/veritamap/maps`, { name: "Core" }, owner.token)).body.id;
const chemTest = (analyte) => ({ analyte, specialty: "Chemistry", complexity: "MODERATE", active: 1 });
await call("POST", `/api/admin/veritamap/seed-map?secret=${ADMIN}`, { mapId, defaultActive: 1, instruments: [
  { name: "CH-500 Chemistry", category: "Chemistry", tests: [chemTest("Made-up Sodium")] },
  { name: "CH-510 Chemistry", category: "Chemistry", tests: [chemTest("Made-up Potassium")] },
] });
const instId = (name) => db((d) => d.prepare("SELECT id FROM veritamap_instruments WHERE instrument_name = ? AND map_id = ?").get(name, mapId).id);
const CHEM = instId("CH-500 Chemistry"), CHEM2 = instId("CH-510 Chemistry");
const person = async (last, first, roles = []) => (await call("POST", `${L}/staff/employees`, { lastName: last, firstName: first, title: roles.length ? "" : "MLS", highestComplexity: "M", performsTesting: true, hireDate: "2019-03-01", roles }, owner.token)).body.id;
const sam = await person("Rivera", "Sam");
const casey = await person("Tate", "Casey", [{ role: "TC", specialtyNumber: 7 }]);
const morgan = await person("Chen", "Morgan", [{ role: "TS", specialtyNumber: 7 }]);
await person("Lowe", "Dana", [{ role: "LD" }]);
await person("Lund", "Kim");
db((d) => { for (const i of [CHEM, CHEM2]) d.prepare("INSERT INTO staff_employee_instruments (employee_id, instrument_id, created_at) VALUES (?, ?, ?)").run(sam, i, now); });
const people = {};
for (const [tag, email, name, rosterId] of [["casey", "casey@example.test", "Casey Tate", casey], ["morgan", "morgan@example.test", "Morgan Chen", morgan]]) {
  const reg = (await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true })).body;
  db((d) => {
    d.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?,?,?,'active',1,?,?,?)").run(lab, reg.user.id, "staff", now, now, now);
    d.prepare("UPDATE users SET lab_id = ?, has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?").run(lab, reg.user.id);
    d.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id)
      VALUES (?, ?, ?, ?, ?, 'active', '{"mode":"edit_all"}', ?, ?, 'active', NULL)`).run(owner.user.id, email, reg.user.id, now, now, `b20-ui-${tag}-${Date.now()}`, lab);
    d.prepare("UPDATE staff_employees SET login_user_id = ? WHERE id = ?").run(reg.user.id, rosterId);
    d.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(reg.user.id);
  });
  const login = (await call("POST", "/api/auth/login", { email, password: PW })).body;
  people[tag] = { email, name, id: reg.user.id, token: login.token, user: login.user };
}
people.owner = { token: owner.token, user: owner.user };
db((d) => { d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?").run(owner.user.id); d.prepare("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?").run(lab); });
const day = daysAgo(8);
const entries = (obs) => [
  { num: 1, specimenId: "QA-1042", observerInitials: obs, passed: true },
  { num: 2, evidence: "Result review", date: day, passed: true },
  { num: 3, qcDate: day, passed: true },
  { num: 4, dateObserved: day, observerInitials: obs, passed: true },
  { num: 5, samples: [{ sampleType: "PT", sampleId: "PT-2026-1", acceptable: true }], passed: true },
  { num: 6, quizId: "Q-CH-1", score: 100, dateTaken: day, passed: true },
];
// CH-500 names Morgan as the observer; CH-510 names Casey.
const s1 = await call("PUT", `${L}/competency/employee/${sam}/test-system/${CHEM}`, { elements: entries("MC") }, owner.token);
const s2 = await call("PUT", `${L}/competency/employee/${sam}/test-system/${CHEM2}`, { elements: entries("CT") }, owner.token);
check("0. a lab, Sam's two chemistry methods with entries (CH-500 observed by Morgan Chen, CH-510 by Casey Tate), Casey and Morgan on editor seats",
  !!lab && s1.status === 200 && s2.status === 200 && !!people.casey.token && !!people.morgan.token, JSON.stringify([s1.body, s2.body]));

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
// One part of the page, cut from a full-page shot so the sticky header never lies over it on a phone.
const shotOf = async (page, testId, path) => {
  const clip = await page.getByTestId(testId).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height }; });
  await page.screenshot({ path, fullPage: true, clip });
};
const personPath = `/labs/${lab}/veritacomp-app/employee/${sam}?method=${CHEM}`;

// 1. The owner assigns Casey. The editor is opened in dark at 1280 first (screenshot only), then used in light.
{
  const { ctx, page } = await open(people.owner, "dark", 1280, personPath);
  await page.getByTestId("assessors-card").waitFor({ timeout: 20000 });
  await page.getByTestId("assessors-edit").click();
  await page.getByTestId("assessors-editor").waitFor({ timeout: 10000 });
  await shotOf(page, "assessors-card", `${OUT}/assign-editor-dark.png`);
  await ctx.close();
}
{
  const { ctx, page } = await open(people.owner, "light", 1280, personPath);
  await page.getByTestId("assessors-card").waitFor({ timeout: 20000 });
  const line = await page.getByTestId("assessors-line").innerText();
  check("1. light: the record reads Assessors: Any qualified assessor, with Assign assessors for the owner", line.trim() === "Assessors: Any qualified assessor" && await page.getByTestId("assessors-edit").isVisible(), line);
  await page.getByTestId("assessors-edit").click();
  await page.getByTestId("assessors-editor").waitFor({ timeout: 10000 });
  const offered = (await page.getByTestId("assessor-candidate").allInnerTexts()).join(" | ");
  check("1. the picker lists only people who qualify: Casey, Dana, Morgan; never Sam, never Kim (no supervisory role)",
    /Casey Tate/.test(offered) && /Dana Lowe/.test(offered) && /Morgan Chen/.test(offered) && !/Sam Rivera/.test(offered) && !/Kim Lund/.test(offered), offered);
  const caseyRow = page.getByTestId("assessor-candidate").filter({ hasText: "Casey Tate" });
  await caseyRow.getByTestId("assessor-pick").check();
  check("1. Casey qualifies for both methods, so All of Sam's methods is chosen", await caseyRow.getByTestId("assessor-scope-all").isChecked());
  check("1. no sideways scroll with the editor open", await noSideways(page, 1280));
  await page.screenshot({ path: `${OUT}/assign-editor-light.png`, fullPage: true });
  await page.getByTestId("assessors-save").click();
  await page.getByTestId("assessors-editor").waitFor({ state: "detached", timeout: 15000 });
  await page.waitForTimeout(800);
  const after = await page.getByTestId("assessors-line").innerText();
  check("1. saved: the record reads Assessors: Casey Tate (all methods)", /Assessors:\s*Casey Tate \(all methods\)/.test(after), after);
  await page.screenshot({ path: `${OUT}/record-assessors-light.png`, fullPage: true });
  await shotOf(page, "assessors-card", `${OUT}/record-assessors-card-light.png`);
  const rows = db((d) => d.prepare("SELECT * FROM competency_assessor_assignments WHERE staff_employee_id = ?").all(sam));
  const audit = db((d) => d.prepare("SELECT * FROM audit_log WHERE entity_type = 'competency_assessors' ORDER BY id").all());
  check("1. one assignment row (all methods) and one audit row with before and after, by the owner",
    rows.length === 1 && rows[0].assessor_staff_employee_id === casey && rows[0].instrument_id == null
      && audit.length === 1 && audit[0].user_id === owner.user.id && JSON.parse(audit[0].before_json).assessors.length === 0 && JSON.parse(audit[0].after_json).assessors[0].methods === "all", JSON.stringify(audit));
  // A sign-off entered from paper (coordinator 2026-12-02): dated before the assignment it can name Morgan; dated today it can't.
  await page.getByTestId("sign-mode-toggle").click();
  await page.getByTestId("paper-signer-select").waitFor({ timeout: 10000 });
  const morganOpt = page.locator(`[data-testid="paper-signer-select"] option[value="e${morgan}"]`);
  await page.getByTestId("signed-date").fill(daysAgo(3));
  const beforeOk = !(await morganOpt.evaluate((o) => o.disabled));
  const beforeText = (await morganOpt.textContent()) || "";
  await shotOf(page, "method-sign-form", `${OUT}/paper-before-assignment-light.png`);
  await page.getByTestId("signed-date").fill(new Date().toLocaleDateString("en-CA"));
  const todayBlocked = await morganOpt.evaluate((o) => o.disabled);
  const todayText = (await morganOpt.textContent()) || "";
  const sinceNote = await page.getByTestId("paper-assessors-since").innerText();
  check("1. paper: dated before the assignment Morgan can be named; dated today Morgan can't; the form says when the assessors were assigned",
    beforeOk && /dated before the assessors were assigned/.test(beforeText) && todayBlocked && /Not an assigned assessor; assigned: Casey Tate/.test(todayText) && /Assessors were assigned for this method on/.test(sinceNote), `${beforeText} / ${todayText} / ${sinceNote}`);
  await ctx.close();
}

// 2. Morgan, qualified but not assigned, on Sam's record: a phone in dark mode, then 1280 light.
for (const [scheme, width, tag] of [["dark", 390, "dark-390"], ["light", 1280, "light"]]) {
  const { ctx, page } = await open(people.morgan, scheme, width, personPath);
  await page.getByTestId("method-sign-form").waitFor({ timeout: 20000 });
  const line = await page.getByTestId("assessors-line").innerText();
  const assigned = await page.getByTestId("method-assessors").innerText();
  const signAs = await page.getByTestId("sign-as").innerText();
  check(`2. ${tag}: the record reads Assessors: Casey Tate, and the method names her as its assigned assessor`, /Casey Tate/.test(line) && /Assigned assessors for Sam on this method:\s*Casey Tate/.test(assigned), `${line} / ${assigned}`);
  check(`2. ${tag}: Morgan's "You sign as" says Morgan can't sign and who is assigned`, /Morgan Chen, Technical Supervisor.*can't sign: Not an assigned assessor; assigned: Casey Tate\)/.test(signAs), signAs);
  await page.getByTestId("determination-select").selectOption("fail");
  check(`2. ${tag}: Sign stays off for Morgan`, await page.getByTestId("sign-method").isDisabled());
  const note = await page.getByTestId("observer-not-assigned-note").first().innerText().catch(() => "");
  check(`2. ${tag}: the observation naming Morgan says Morgan can't sign it`, /Morgan Chen isn't an assigned assessor for this method/.test(note), note);
  check(`2. ${tag}: Assign assessors isn't offered to Morgan (an editor, not the director)`, (await page.getByTestId("assessors-edit").count()) === 0);
  check(`2. ${tag}: no sideways scroll`, await noSideways(page, width));
  await page.screenshot({ path: `${OUT}/refusal-${tag}.png`, fullPage: true });
  await shotOf(page, "method-sign-form", `${OUT}/refusal-form-${tag}.png`);
  await shotOf(page, "assessors-card", `${OUT}/refusal-record-card-${tag}.png`);
  await ctx.close();
}
const refused = await call("POST", `${L}/competency/employee/${sam}/test-system/${CHEM2}/sign`, { typedName: "Morgan Chen", password: PW, determination: "pass" }, people.morgan.token);
console.log(`INFO  the server's refusal: ${refused.status} ${JSON.stringify(refused.body)}`);
check("2. the server refuses Morgan's signature, naming Casey", refused.status === 403 && refused.body.code === "NOT_ASSIGNED" && /The assessor assigned is Casey Tate/.test(refused.body.error || ""), JSON.stringify(refused.body));

// 3. Casey's list, filtered to Assigned to me.
for (const [scheme, width, tag] of [["light", 390, "light-390"], ["dark", 1280, "dark"]]) {
  const { ctx, page } = await open(people.casey, scheme, width, `/labs/${lab}/veritacomp-app`);
  await page.getByTestId("competency-to-sign").waitFor({ timeout: 20000 });
  await page.getByTestId("to-sign-assigned-to-me").click();
  const rows = await page.getByTestId("observation-row").count();
  check(`3. ${tag}: Assigned to me shows CH-510's two observations for Sam`, rows === 2 && (await page.getByTestId("to-sign-assigned-to-me").getAttribute("aria-pressed")) === "true", `${rows}`);
  check(`3. ${tag}: no sideways scroll`, await noSideways(page, width));
  await page.screenshot({ path: `${OUT}/to-sign-assigned-${tag}.png`, fullPage: true });
  await ctx.close();
}

check("4. no Content-Security-Policy violations", csp.length === 0, csp.slice(0, 2).join(" | "));
await browser.close();
console.log(failures ? `${failures} FAIL` : "ALL PASS");
process.exit(failures ? 1 : 0);
