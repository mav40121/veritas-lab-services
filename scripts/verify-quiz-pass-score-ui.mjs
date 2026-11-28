// scripts/verify-quiz-pass-score-ui.mjs
//
// Browser receipt (Gate 3 step 8) for the laboratory's quiz passing score (Michael 2026-11-28, option 1; shared/quizPassScore.ts).
// On a LOCAL production build with a scratch database and made-up people, lab and quizzes (it registers people and provisions a
// lab, so it refuses any other host):
//   B1. New Quiz has "Passing score (%)" empty; Save Quiz with it empty is refused and stores nothing
//   B2. typing 80 saves the quiz at 80, and its card says "passing score 80%"
//   B3. Edit Quiz opens on the quiz's 80; changing it to 90 and Save Changes stores 90
//   B4. the staff login sees "Passing score 80%" on the quiz card and the Take a Quiz screen; 4 of 5 right reads
//       "Score: 80%, PASS (passing score 80%)"
//   B5. the evaluator's Results shows the attempt at 80% Pass; once the quiz moves to 90 it says the attempt was graded at 80
//   B6. Quiz scores shows "Passing score 80%" on that attempt
//   plus dark mode and a phone width. Screenshots go to RECEIPT_DIR, or OUT when RECEIPT_DIR is unset. Run (from the repo):
//   PW_BASE=http://localhost:5351 SCRATCH_DB=<scratch db> OUT=<dir> RECEIPT_DIR=<dir> node scripts/verify-quiz-pass-score-ui.mjs
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5351", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";
const SHOTS = process.env.RECEIPT_DIR || process.env.OUT || ".";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required: this check adds made-up seats directly to a scratch database.");
mkdirSync(SHOTS, { recursive: true });
const PW = ["Quiz", "pass", "77!"].join("-");
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not JSON */ }
  return { s: r.status, j };
};
const scratch = (fn) => { const d = new Database(process.env.SCRATCH_DB); try { return fn(d); } finally { d.close(); } };
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `quiz-pass-score-${name}.png`), fullPage: false, animations: "disabled" });

// ── A made-up lab ────────────────────────────────────────────────────────────
const stamp = Date.now();
const emailOf = (tag) => `quizpass-${tag}-${stamp}@example.test`;
const reg = async (tag, name) => ({ ...(await call("POST", "/api/auth/register", { email: emailOf(tag), password: PW, name, hipaa_acknowledged: true })).j, email: emailOf(tag) });
const owner = await reg("owner", "Made Up Director"), ann = await reg("ann", "Ann Passer");
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: "Made-up Passing Score UI Lab", plan: "hospital" })).j.labId;
const L = `/api/labs/${labId}`;
await call("POST", `${L}/staff/lab`, { labName: "Made-up Passing Score UI Lab", cliaNumber: "99D9999993", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, owner.token);
const annId = (await call("POST", `${L}/staff/employees`, { lastName: "Passer", firstName: "Ann", title: "Made-up Tech", highestComplexity: "M", performsTesting: true, hireDate: "2019-03-01" }, owner.token)).j.id;
const now = new Date().toISOString();
scratch((d) => {
  const uid = (tag) => d.prepare("SELECT id FROM users WHERE email = ?").get(emailOf(tag)).id;
  d.prepare(`INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', '{}', 'active', 1, ?, ?, ?)`).run(labId, uid("ann"), now, now, now);
  d.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id) VALUES (?, ?, ?, ?, ?, 'active', '{"mode":"view_all"}', ?, ?, 'staff_portal', ?)`)
    .run(uid("owner"), emailOf("ann"), uid("ann"), now, now, `quizpass-ann-${stamp}`, labId, annId);
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email IN (?, ?)").run(emailOf("owner"), emailOf("ann"));
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, clia_number = '99D9999993' WHERE id = ?").run(labId);
});
const prog = (await call("POST", `${L}/competency/programs`, { name: "Made-up Chemistry", department: "Chemistry", type: "technical" }, owner.token)).j.id;
const FIVE = [1, 2, 3, 4, 5].map((n) => ({ id: `q${n}`, question: `Made-up question ${n}: which made-up answer is right?`, options: ["Made-up right answer", "Made-up wrong answer"], correct_answer: "A", explanation: `Made-up reason ${n}.` }));
const quizId = (await call("POST", `/api/veritacomp/programs/${prog}/quizzes`, { passScore: 80, title: "Made-up Five Question Quiz", questions: FIVE }, owner.token)).j.id;
scratch((d) => d.prepare("UPDATE competency_quizzes SET lab_id = ? WHERE id = ?").run(labId, quizId));
await call("POST", `/api/veritacomp/quizzes/${quizId}/assignments`, { staff_employee_ids: [annId] }, owner.token);
const storedPass = (id) => scratch((d) => d.prepare("SELECT pass_score FROM competency_quizzes WHERE id = ?").get(id)?.pass_score ?? null);
const quizCount = () => scratch((d) => d.prepare("SELECT COUNT(*) AS n FROM competency_quizzes WHERE program_id = ?").get(prog).n);
check("setup: a made-up lab, a five-question quiz at 80 assigned to one staff login", !!quizId && storedPass(quizId) === 80);

let browser;
try { browser = await chromium.launch(); } catch (e) { console.log(`INFO  bundled Chromium didn't start (${String(e.message || e).split("\n")[0]}); using channel chrome`); browser = await chromium.launch({ channel: "chrome" }); }
const errors = [];
const openAs = async (u, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 950 }, colorScheme: opts.colorScheme || "light" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${BASE}/`);
  const me = (await call("GET", "/api/auth/me", undefined, u.token)).j;
  await page.evaluate(([tk, usr, scheme, lab]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(usr)); localStorage.setItem(`onboarding_dismissed_${usr.id}`, "1"); localStorage.setItem("theme", scheme); localStorage.setItem("veritas_active_lab_id", String(lab)); }, [u.token, me.user ?? me, opts.colorScheme || "light", labId]);
  return page;
};
const quizzesUrl = `${BASE}/labs/${labId}/veritacomp-app/${prog}?tab=quizzes`;
const noSideways = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const fillNewQuiz = async (page, title) => {
  const dlg = page.getByRole("dialog").last();
  await dlg.locator("#quiz-title").fill(title);
  await dlg.getByPlaceholder("Question text").first().fill("Made-up question: which made-up answer is right?");
  await dlg.getByPlaceholder("A. option text").first().fill("Made-up right answer");
  await dlg.getByPlaceholder("B. option text").first().fill("Made-up wrong answer");
  await dlg.getByLabel("Correct answer A").first().check();
};

// B1. New Quiz starts empty and refuses to save without a passing score.
const page = await openAs(owner);
await page.goto(quizzesUrl, { waitUntil: "networkidle" });
await page.getByRole("button", { name: "New Quiz" }).first().click();
const field = page.getByTestId("quiz-new-pass-score");
await field.waitFor({ timeout: 15000 });
const dlgText = await page.getByRole("dialog").last().innerText();
check("B1a. New Quiz has Passing score (%), empty, with the help line that VeritaComp doesn't suggest one",
  (await field.inputValue()) === "" && /Passing score \(%\)/.test(dlgText) && /doesn.t suggest one/.test(dlgText), dlgText.slice(0, 300));
await fillNewQuiz(page, "Made-up Typed Score Quiz");
const before = quizCount();
await page.getByRole("button", { name: "Save Quiz" }).click();
await page.getByText("Enter the passing score, a whole percent from 1 to 100.").first().waitFor({ timeout: 10000 });
check("B1b. Save Quiz with it empty says to enter the passing score and stores nothing", quizCount() === before);
await shot(page, "new-quiz-empty-light-1280");

// B2. Type 80 and save.
await field.fill("80");
await page.getByRole("button", { name: "Save Quiz" }).click();
await page.getByText("Quiz created").first().waitFor({ timeout: 15000 });
const made = scratch((d) => d.prepare("SELECT id, pass_score FROM competency_quizzes WHERE program_id = ? AND title = ?").get(prog, "Made-up Typed Score Quiz"));
check("B2a. typing 80 saves the quiz at 80", made?.pass_score === 80, JSON.stringify(made));
await page.goto(quizzesUrl, { waitUntil: "networkidle" });
await page.getByText("Made-up Typed Score Quiz").first().waitFor({ timeout: 15000 });
check("B2b. the quiz cards say passing score 80%", (await page.locator("body").innerText()).split("passing score 80%").length - 1 >= 2);
await shot(page, "cards-light-1280");

// B3. Edit Quiz opens on 80; change to 90.
await page.getByText("Made-up Five Question Quiz").first().click();
await page.getByRole("button", { name: "Edit Quiz" }).click();
const editField = page.getByTestId("quiz-edit-pass-score");
await editField.waitFor({ timeout: 15000 });
check("B3a. Edit Quiz opens on the quiz's 80", (await editField.inputValue()) === "80");
await editField.fill("90");
await shot(page, "edit-light-1280");
await page.getByRole("button", { name: "Save Changes" }).click();
await page.waitForTimeout(1500);
check("B3b. Save Changes stores 90", storedPass(quizId) === 90, String(storedPass(quizId)));
await call("PUT", `/api/veritacomp/quizzes/${quizId}`, { title: "Made-up Five Question Quiz", questions: FIVE, passScore: 80 }, owner.token);

// B4. The staff login.
const staff = await openAs(ann, { viewport: { width: 390, height: 844 } });
await staff.goto(`${BASE}/labs/${labId}/my-signoffs`, { waitUntil: "networkidle" });
await staff.getByTestId("sp-tile-quizzes").click();
await staff.getByTestId("sp-quizzes-pending").waitFor({ timeout: 20000 });
check("B4a. the staff quiz card says Passing score 80%", /Passing score 80%/.test(await staff.getByTestId("sp-quiz-card-pass").first().innerText()));
await staff.getByTestId("sp-quizzes-pending").locator("[data-testid^='sp-quiz-card-']").first().click();
await staff.getByTestId("sp-quiz-question").waitFor({ timeout: 15000 });
check("B4b. the Take a Quiz screen says Passing score 80%", (await staff.getByTestId("sp-quiz-pass-score").innerText()).trim() === "Passing score 80%");
check("phone: the Take a Quiz screen fits with no sideways scroll", await noSideways(staff));
await shot(staff, "take-light-390");
for (let i = 0; i < FIVE.length; i++) {
  const text = await staff.getByTestId("sp-quiz-question").innerText();
  const q = FIVE.find((qq) => text.includes(qq.question));
  await staff.getByTestId(`sp-quiz-option-${q.id === "q5" ? "B" : "A"}`).check();
  if (i < FIVE.length - 1) await staff.getByTestId("sp-quiz-next").click();
}
await staff.getByTestId("sp-quiz-submit").click();
await staff.getByTestId("sp-quiz-result-line").waitFor({ timeout: 15000 });
const line = (await staff.getByTestId("sp-quiz-result-line").innerText()).trim();
check("B4c. 4 of 5 right reads Score: 80%, PASS (passing score 80%)", /^Score: 80%, PASS \(passing score 80%\)/.test(line), line);
await shot(staff, "result-light-390");

// B5. Results, before and after the quiz moves to 90.
await page.goto(quizzesUrl, { waitUntil: "networkidle" });
await page.getByTestId(`quiz-results-btn-${quizId}`).waitFor({ timeout: 20000 });
await page.getByTestId(`quiz-results-btn-${quizId}`).click();
await page.getByTestId("quiz-results-attempt").first().waitFor({ timeout: 15000 });
const r1 = await page.getByTestId("quiz-results-attempt").first().innerText();
const intro1 = await page.getByRole("dialog").last().innerText();
check("B5a. Results shows the attempt at 80% Pass and says a pass needs 80% or more", /80%/.test(r1) && /Pass/.test(r1) && /A pass needs 80% or more/.test(intro1), r1);
await call("PUT", `/api/veritacomp/quizzes/${quizId}`, { title: "Made-up Five Question Quiz", questions: FIVE, passScore: 90 }, owner.token);
await page.goto(quizzesUrl, { waitUntil: "networkidle" });
await page.getByTestId(`quiz-results-btn-${quizId}`).click();
await page.getByTestId("quiz-results-attempt-pass").first().waitFor({ timeout: 15000 });
const r2 = await page.getByTestId("quiz-results-attempt").first().innerText();
check("B5b. after the quiz moves to 90 the attempt still reads Pass and says it was graded at 80", /Pass/.test(r2) && /graded at a passing score of 80%/.test(r2) && /A pass needs 90% or more/.test(await page.getByRole("dialog").last().innerText()), r2);
await shot(page, "results-light-1280");

// B6. Quiz scores.
await page.goto(`${BASE}/labs/${labId}/veritacomp-app/quiz-scores`, { waitUntil: "networkidle" });
await page.getByTestId("quiz-score-row").first().waitFor({ timeout: 20000 });
const scoreRow = await page.getByTestId("quiz-score-row").first().innerText();
check("B6. Quiz scores shows Passing score 80% on Ann's attempt, Pass", /Passing score 80%/.test(scoreRow) && /Pass/.test(scoreRow), scoreRow);
await shot(page, "scores-light-1280");

// ── Dark ─────────────────────────────────────────────────────────────────────
const dark = await openAs(owner, { colorScheme: "dark", viewport: { width: 390, height: 844 } });
await dark.goto(quizzesUrl, { waitUntil: "networkidle" });
await dark.getByRole("button", { name: "New Quiz" }).first().click();
await dark.getByTestId("quiz-new-pass-score").waitFor({ timeout: 15000 });
check("dark: the page is in dark mode and New Quiz's passing score is empty", await dark.evaluate(() => document.documentElement.classList.contains("dark")) && (await dark.getByTestId("quiz-new-pass-score").inputValue()) === "");
check("phone: New Quiz fits with no sideways scroll", await noSideways(dark));
await shot(dark, "new-quiz-dark-390");
const darkStaff = await openAs(ann, { colorScheme: "dark", viewport: { width: 390, height: 844 } });
await darkStaff.goto(`${BASE}/labs/${labId}/my-signoffs`, { waitUntil: "networkidle" });
await darkStaff.getByTestId("sp-tile-quizzes").click();
await darkStaff.getByTestId("sp-quizzes-completed").waitFor({ timeout: 20000 });
check("dark: the staff list shows the completed attempt with its passing score", /passing score 80%/.test(await darkStaff.getByTestId("sp-quizzes-completed").innerText()));
await shot(darkStaff, "staff-list-dark-390");

check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
await browser.close();
console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nALL PASS (${passes})`);
process.exit(failures ? 1 : 0);
