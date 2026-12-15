// scripts/verify-rfgh-veritacomp-requests-ui.mjs
//
// Browser receipt (Gate 3 step 8) for Redington's four VeritaComp asks (Brandy Morgan, 2026-12-14; REQ-183 to REQ-186, BUG-208).
// LOCAL production build + scratch DB only; made-up laboratory, people and quizzes, written through the app's own routes.
//   R1. BUG-208 / REQ-183, in ONE page session with no reload: VeritaComp's page shows nothing to sign; on Sam's page the evaluator
//       names herself as the observer on Elements 1 and 4 and saves; "Observations to sign" appears right under Save; back on the
//       VeritaComp page (in-app link) the list holds the two new observations; on Sam's page again she signs both under Save, and the
//       page reads "Observer signed" on both, still without a reload. (On main, the VeritaComp page kept showing nothing.)
//   R2. REQ-184 / REQ-185: the Employees list's name search and department filter cut the cards and say how many are shown
//   R3. REQ-186: Quiz scores lists the quizzes not taken yet (Due date, Not taken badge); Result: Not taken and the department
//       filter cut it; a person's page shows their open quiz
//   R4. dark mode at 390 px: no sideways scroll, the Not taken badge reads at 4.5:1 or better
// Screenshots go to OUT.
// Run: PW_BASE=http://localhost:5293 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-rfgh-veritacomp-requests-ui.mjs
import fs from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT, DB = process.env.SCRATCH_DB;
const PW = ["Rfgh", "comp", "ui", "7q!"].join("-");
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const call = async (method, path, body, token, lab) => {
  const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  try { return { status: r.status, body: await r.json() }; } catch { return { status: r.status, body: {} }; }
};
const db = (fn) => { const d = new Database(DB); try { return fn(d); } finally { d.close(); } };
const now = new Date().toISOString();
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const daysAhead = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
fs.mkdirSync(OUT, { recursive: true });
const stamp = Date.now();

// ── Setup: a lab; Sam Rivera (Chemistry), Pat Lowe (Microbiology); Morgan Chen, TS, on an editor seat linked to her roster row ──
const ownerEmail = `rfgh-ui-owner-${stamp}@owner.test`;
const owner = (await call("POST", "/api/auth/register", { email: ownerEmail, password: PW, name: "Jordan Ellis", hipaa_acknowledged: true })).body;
const lab = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail, labName: "Example Hospital Laboratory", plan: "hospital" })).body?.labId;
const L = `/api/labs/${lab}`;
await call("POST", `${L}/staff/lab`, { labName: "Example Hospital Laboratory", cliaNumber: "00D0000000", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, owner.token);
const mapId = (await call("POST", `${L}/veritamap/maps`, { name: "Core" }, owner.token)).body.id;
await call("POST", `/api/admin/veritamap/seed-map?secret=${ADMIN}`, { mapId, defaultActive: 1, instruments: [
  { name: "CH-500 Chemistry", category: "Chemistry", tests: [{ analyte: "Made-up Sodium", specialty: "Chemistry", complexity: "MODERATE", active: 1 }] },
  { name: "MB-200 Microbiology", category: "Microbiology", tests: [{ analyte: "Made-up Culture", specialty: "Bacteriology", complexity: "MODERATE", active: 1 }] },
] });
const instOf = (name) => db((d) => d.prepare("SELECT id FROM veritamap_instruments WHERE instrument_name = ? AND map_id = ?").get(name, mapId).id);
const CHEM = instOf("CH-500 Chemistry"), MICRO = instOf("MB-200 Microbiology");
const person = async (last, first, roles = []) => (await call("POST", `${L}/staff/employees`, { lastName: last, firstName: first, title: roles.length ? "" : "MLS", highestComplexity: "M", performsTesting: true, hireDate: "2019-03-01", roles }, owner.token)).body.id;
const sam = await person("Rivera", "Sam");
const pat = await person("Lowe", "Pat");
const morgan = await person("Chen", "Morgan", [{ role: "TS", specialtyNumber: 7 }]);
db((d) => {
  d.prepare("INSERT INTO staff_employee_instruments (employee_id, instrument_id, created_at) VALUES (?, ?, ?)").run(sam, CHEM, now);
  d.prepare("INSERT INTO staff_employee_instruments (employee_id, instrument_id, created_at) VALUES (?, ?, ?)").run(pat, MICRO, now);
});
const morganEmail = `rfgh-ui-morgan-${stamp}@example.test`;
const reg = (await call("POST", "/api/auth/register", { email: morganEmail, password: PW, name: "Morgan Chen", hipaa_acknowledged: true })).body;
db((d) => {
  d.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?,?,?,'active',1,?,?,?)").run(lab, reg.user.id, "staff", now, now, now);
  d.prepare("UPDATE users SET lab_id = ?, has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?").run(lab, reg.user.id);
  d.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id)
    VALUES (?, ?, ?, ?, ?, 'active', '{"mode":"edit_all"}', ?, ?, 'active', NULL)`).run(owner.user.id, morganEmail, reg.user.id, now, now, `rfgh-ui-morgan-${stamp}`, lab);
  d.prepare("UPDATE staff_employees SET login_user_id = ? WHERE id = ?").run(reg.user.id, morgan);
  d.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(reg.user.id);
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?").run(owner.user.id);
  d.prepare("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?").run(lab);
});
const morganLogin = (await call("POST", "/api/auth/login", { email: morganEmail, password: PW })).body;
const MORGAN = { token: morganLogin.token, user: morganLogin.user };
const OWNER = { token: owner.token, user: owner.user };
// Sam's Chemistry entries, saved with no observer yet (the evaluator names one on screen in R1).
const day = daysAgo(8);
const saved = await call("PUT", `${L}/competency/employee/${sam}/test-system/${CHEM}`, { elements: [
  { num: 1, specimenId: "QA-1042", passed: true },
  { num: 2, evidence: "Result review", date: day, passed: true },
  { num: 3, qcDate: day, passed: true },
  { num: 4, dateObserved: day, passed: true },
  { num: 5, samples: [{ sampleType: "PT", sampleId: "PT-2026-1", acceptable: true }], passed: true },
  { num: 6, quizId: "Q-CH-1", score: 100, dateTaken: day, passed: true },
] }, owner.token);
// Two programs with a quiz each: Sam takes nothing yet on Chemistry; Pat has Microbiology open.
const QUESTIONS = [{ id: "q1", question: "Made-up question one?", options: ["A. first", "B. second"], correct_answer: "A", explanation: "Made-up reason." }];
const program = async (name, department) => (await call("POST", `${L}/competency/programs`, { name, department, type: "technical" }, owner.token, lab)).body.id;
const quiz = async (prog, title) => {
  const id = Number((await call("POST", `/api/veritacomp/programs/${prog}/quizzes`, { passScore: 80, title, questions: QUESTIONS }, owner.token, lab)).body.id);
  db((d) => d.prepare("UPDATE competency_quizzes SET lab_id = ? WHERE id = ?").run(lab, id));
  return id;
};
const chemQuiz = await quiz(await program("Made-up Chemistry", "Chemistry"), "Made-up Chemistry Quiz");
const microQuiz = await quiz(await program("Made-up Microbiology", "Microbiology"), "Made-up Micro Quiz");
const as1 = await call("POST", `/api/veritacomp/quizzes/${chemQuiz}/assignments`, { staff_employee_ids: [sam], due_date: daysAhead(10) }, owner.token, lab);
const as2 = await call("POST", `/api/veritacomp/quizzes/${microQuiz}/assignments`, { staff_employee_ids: [pat], due_date: daysAhead(20) }, owner.token, lab);
check("0. setup: a lab, Sam's Chemistry entries with no observer, Morgan (TS) on an editor seat linked to her roster row, two open quizzes",
  !!lab && saved.status === 200 && !!MORGAN.token && as1.status === 200 && as2.status === 200, JSON.stringify({ saved: saved.status, m: !!MORGAN.token, as1: as1.status, as2: as2.status }));

let browser;
try { browser = await chromium.launch(); } catch { browser = await chromium.launch({ channel: "chrome" }); }
const open = async (who, scheme, width, path) => {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  await page.evaluate(([t, u, l]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify({ ...u, hasCompletedOnboarding: true, onboardingSeen: true })); localStorage.setItem("veritas_active_lab_id", String(l)); }, [who.token, who.user, lab]);
  await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
  return { ctx, page };
};
const noSideways = async (page, width) => (await page.evaluate(() => document.documentElement.scrollWidth)) <= width + 1;
const contrast = async (page, locator) => page.evaluate((el) => {
  const rgb = (s) => (s.match(/\d+(\.\d+)?/g) || []).slice(0, 4).map(Number);
  const lum = ([r, g, b]) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const fg = rgb(getComputedStyle(el).color);
  let n = el, bg = null;
  while (n) { const c = rgb(getComputedStyle(n).backgroundColor); if (c.length >= 3 && (c[3] === undefined || c[3] > 0.5)) { bg = c; break; } n = n.parentElement; }
  bg = bg || [255, 255, 255];
  const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}, await locator.elementHandle());

try {
  // ── R1. BUG-208 and the observer signing under Save, one page session, no reload ──
  {
    const { ctx, page } = await open(MORGAN, "light", 1280, `/labs/${lab}/veritacomp-app`);
    let fullLoads = 0;
    page.on("load", () => { fullLoads++; });
    await page.getByTestId("employee-roster-row").first().waitFor({ timeout: 20000 });
    check("R1a. the VeritaComp page has nothing waiting for Morgan's signature", (await page.getByTestId("observations-to-sign").count()) === 0);
    await page.getByTestId("employee-roster-row").filter({ hasText: "Sam Rivera" }).click();
    await page.getByTestId("element-1").waitFor({ timeout: 20000 });
    for (const el of [1, 4]) {
      await page.getByTestId(`element-${el}-observerInitials`).click();
      await page.getByRole("option", { name: /Chen, Morgan/ }).click(); // the picker lists "MC : Chen, Morgan (TS)"
    }
    await page.getByTestId("save-test-system").click();
    await page.getByTestId("observations-to-sign-here").waitFor({ timeout: 15000 });
    check("R1b. after Save, 'Observations to sign' appears right under Save on Sam's page, with both entries",
      (await page.locator('[data-testid="observations-to-sign-here"] [data-testid="observation-row"]').count()) === 2
        && (await page.getByTestId("observations-statement").innerText()).includes("I watched Sam Rivera"));
    await page.screenshot({ path: `${OUT}/r1-1-sign-under-save-light.png`, fullPage: true });
    await page.getByRole("link", { name: /All employees/ }).click();
    await page.getByTestId("observations-to-sign").waitFor({ timeout: 15000 });
    check("R1c. back on the VeritaComp page (in-app, no reload) the list now holds the two new observations (BUG-208)",
      (await page.locator('[data-testid="observations-to-sign"] [data-testid="observation-row"]').count()) === 2 && fullLoads === 0, `loads ${fullLoads}`);
    await page.screenshot({ path: `${OUT}/r1-2-veritacomp-list-light.png`, fullPage: true });
    await page.getByTestId("employee-roster-row").filter({ hasText: "Sam Rivera" }).click();
    await page.getByTestId("observations-to-sign-here").waitFor({ timeout: 15000 });
    const here = page.getByTestId("observations-to-sign-here");
    for (const d of await here.getByTestId("observation-date").all()) await d.fill(daysAgo(3));
    for (const b of await here.getByTestId("observation-pass").all()) await b.click();
    await here.getByTestId("observations-sign-name").fill("Morgan Chen");
    await here.getByTestId("observations-sign-password").fill(PW);
    await here.getByTestId("observations-sign").click();
    await page.getByTestId("observations-to-sign-here").waitFor({ state: "detached", timeout: 15000 });
    await page.getByTestId("observer-signed-chip").first().waitFor({ timeout: 15000 });
    const sigs = db((d) => d.prepare("SELECT * FROM competency_observation_signatures WHERE staff_employee_id = ?").all(sam));
    check("R1d. signed on Sam's page: two signature rows as Morgan, and both elements read Observer signed, with no reload",
      sigs.length === 2 && sigs.every((s) => s.observer_staff_employee_id === morgan && s.typed_name === "Morgan Chen" && s.signed_with === "password")
        && (await page.getByTestId("observer-signed-chip").count()) === 2 && fullLoads === 0,
      JSON.stringify({ sigs: sigs.length, chips: await page.getByTestId("observer-signed-chip").count(), fullLoads }));
    await page.screenshot({ path: `${OUT}/r1-3-observer-signed-light.png`, fullPage: true });
    await page.getByRole("link", { name: /All employees/ }).click();
    await page.getByTestId("employee-roster-row").first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(800);
    check("R1e. and the VeritaComp page no longer lists them", (await page.getByTestId("observations-to-sign").count()) === 0 && fullLoads === 0);
    await ctx.close();
  }

  // ── R2. Employees list search and department ──
  {
    const { ctx, page } = await open(OWNER, "light", 1280, `/labs/${lab}/veritacomp-app`);
    await page.getByTestId("roster-search").waitFor({ timeout: 20000 });
    const cards = () => page.getByTestId("employee-roster-row").allInnerTexts();
    const all = await cards();
    await page.getByTestId("roster-search").fill("RIV");
    const bySearch = await cards();
    check("R2a. the name search finds Sam alone, case aside, and says how many are shown",
      bySearch.length === 1 && /Sam Rivera/.test(bySearch[0]) && /Showing 1 of/.test(await page.getByTestId("roster-shown-count").innerText()), `${all.length} ${bySearch.length}`);
    await page.getByTestId("roster-search").fill("");
    await page.getByTestId("roster-dept").selectOption("Microbiology");
    const byDept = await cards();
    check("R2b. the department filter shows the Microbiology person only", byDept.length === 1 && /Pat Lowe/.test(byDept[0]), byDept.join(" | "));
    await page.screenshot({ path: `${OUT}/r2-roster-department-light.png`, fullPage: true });
    await page.getByTestId("roster-search").fill("zzz");
    check("R2c. no match says so", await page.getByTestId("roster-no-match").isVisible() && (await cards()).length === 0);
    await ctx.close();
  }

  // ── R3. Quiz scores: not taken, Result filter, department filter, the person page ──
  {
    const { ctx, page } = await open(OWNER, "light", 1280, `/labs/${lab}/veritacomp-app/quiz-scores`);
    await page.getByTestId("quiz-score-row").first().waitFor({ timeout: 20000 });
    const openRows = page.locator('[data-testid="quiz-score-row"][data-result="not_taken"]');
    check("R3a. both open quizzes are listed as Not taken with their due dates", (await openRows.count()) === 2
      && (await openRows.first().getByTestId("quiz-score-result").innerText()).trim() === "Not taken" && /Due /.test(await openRows.first().getByTestId("quiz-score-date").innerText()));
    check("R3b. the count names them", /2 not taken/.test(await page.getByTestId("quiz-scores-count").innerText()), await page.getByTestId("quiz-scores-count").innerText());
    await page.getByTestId("quiz-scores-dept").selectOption("Microbiology");
    const microRows = await page.getByTestId("quiz-score-row").allInnerTexts();
    check("R3c. Department: Microbiology leaves Pat's open quiz only", microRows.length === 1 && /Made-up Micro Quiz/.test(microRows[0]) && /Pat Lowe/.test(microRows[0]), microRows.join(" | "));
    await page.getByTestId("quiz-scores-dept").selectOption("");
    await page.getByTestId("quiz-scores-result").selectOption("not_taken");
    check("R3d. Result: Not taken shows every open quiz", (await page.getByTestId("quiz-score-row").count()) === 2);
    await page.screenshot({ path: `${OUT}/r3-1-quiz-not-taken-light.png`, fullPage: true });
    await ctx.close();
    const pp = await open(OWNER, "light", 1280, `/labs/${lab}/veritacomp-app/employee/${pat}`);
    await pp.page.locator('[data-testid="person-quiz-scores"] [data-testid="quiz-score-row"]').first().waitFor({ timeout: 20000 });
    check("R3e. Pat's page shows his open quiz", /Not taken/.test(await pp.page.getByTestId("person-quiz-scores").innerText()));
    await pp.page.getByTestId("person-quiz-scores").scrollIntoViewIfNeeded();
    await pp.page.screenshot({ path: `${OUT}/r3-2-person-open-quiz-light.png`, fullPage: true });
    await pp.ctx.close();
  }

  // ── R4. Dark mode at 390 px ──
  {
    const { ctx, page } = await open(OWNER, "dark", 390, `/labs/${lab}/veritacomp-app/quiz-scores`);
    await page.getByTestId("quiz-score-row").first().waitFor({ timeout: 20000 });
    const badge = page.locator('[data-testid="quiz-score-row"][data-result="not_taken"] [data-testid="quiz-score-result"]').first();
    const c = await contrast(page, badge);
    check("R4a. dark, 390 px: the Not taken badge reads at 4.5:1 or better and nothing scrolls sideways", c >= 4.5 && await noSideways(page, 390), `${c.toFixed(2)}`);
    await page.screenshot({ path: `${OUT}/r4-1-quiz-not-taken-dark-390.png`, fullPage: true });
    await page.goto(`${BASE}/labs/${lab}/veritacomp-app`, { waitUntil: "networkidle" });
    await page.getByTestId("roster-search").waitFor({ timeout: 20000 });
    check("R4b. dark, 390 px: the Employees filters fit with no sideways scroll", await noSideways(page, 390));
    await page.screenshot({ path: `${OUT}/r4-2-roster-dark-390.png`, fullPage: true });
    await ctx.close();
  }
} catch (e) {
  failures++;
  console.log("FAIL  threw: " + (e?.stack || e));
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} FAILED (${passes} passed)` : `\nALL PASS (${passes})`);
process.exit(failures ? 1 : 0);
