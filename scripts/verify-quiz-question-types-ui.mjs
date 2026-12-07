// scripts/verify-quiz-question-types-ui.mjs
//
// Browser receipt (Gate 3 step 8) for B34's quiz question types (shared/quizQuestionTypes.ts, client/src/components/
// QuizQuestionKinds.tsx). On a LOCAL server with a scratch database and made-up people, lab and quiz (it registers people and
// provisions a lab, so it refuses any other host):
//   E1. the editor adds each type on New Quiz: multiple choice, true or false, select all that apply (two correct), and a number
//       with units and a tolerance; Save Quiz stores all four as typed
//   E2. a select-all question with one correct choice is refused on Save with the reason, and nothing is stored
//   S1. a staff login at phone width (390), light: the take screen shows radio buttons, True and False, "Select all that apply"
//       with checkboxes, and a number box with its units; a number typed with letters is flagged; a partial select-all set is
//       scored wrong; the result says so and shows the number given, without the key while a retake remains (BUG-207 option 1)
//   S2. the same staff login in dark mode takes the retake and passes, and the review shows the key; no sideways scroll on either
//   R1. the editor's Results, View answers, shows each answer for the new types; the Answer Key view shows the select-all key
//       and the numeric key with its tolerance
// Screenshots go to OUT. Run (from the repo):
//   PW_BASE=http://127.0.0.1:5434 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-quiz-question-types-ui.mjs
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://127.0.0.1:5434", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";
const SHOTS = process.env.OUT || ".";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required: this check adds made-up seats directly to a scratch database.");
mkdirSync(SHOTS, { recursive: true });
const PW = ["Quiz", "types", "34!"].join("-");
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not JSON */ }
  return { s: r.status, j };
};
const scratch = (fn) => { const d = new Database(process.env.SCRATCH_DB); try { return fn(d); } finally { d.close(); } };
const shot = (page, name, fullPage = false) => page.screenshot({ path: path.join(SHOTS, `quiz-types-${name}.png`), fullPage, animations: "disabled" });

// ── A made-up lab ────────────────────────────────────────────────────────────
const stamp = Date.now();
const emailOf = (tag) => `quiztypes-${tag}-${stamp}@example.test`;
const reg = async (tag, name) => ({ ...(await call("POST", "/api/auth/register", { email: emailOf(tag), password: PW, name, hipaa_acknowledged: true })).j, email: emailOf(tag) });
const owner = await reg("owner", "Made Up Director"), ann = await reg("ann", "Ann Numbers");
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: "Made-up Question Types UI Lab", plan: "hospital" })).j.labId;
const L = `/api/labs/${labId}`;
await call("POST", `${L}/staff/lab`, { labName: "Made-up Question Types UI Lab", cliaNumber: "99D9999994", accreditationBody: "CLIA_ONLY", complexity: "high" }, owner.token);
const annId = (await call("POST", `${L}/staff/employees`, { lastName: "Numbers", firstName: "Ann", title: "Made-up Tech", highestComplexity: "H", performsTesting: true, hireDate: "2019-03-01" }, owner.token)).j.id;
const now = new Date().toISOString();
scratch((d) => {
  const uid = (tag) => d.prepare("SELECT id FROM users WHERE email = ?").get(emailOf(tag)).id;
  d.prepare(`INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', '{}', 'active', 1, ?, ?, ?)`).run(labId, uid("ann"), now, now, now);
  d.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id) VALUES (?, ?, ?, ?, ?, 'active', '{"mode":"view_all"}', ?, ?, 'staff_portal', ?)`)
    .run(uid("owner"), emailOf("ann"), uid("ann"), now, now, `quiztypes-ann-${stamp}`, labId, annId);
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email IN (?, ?)").run(emailOf("owner"), emailOf("ann"));
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, clia_number = '99D9999994' WHERE id = ?").run(labId);
});
const prog = (await call("POST", `${L}/competency/programs`, { name: "Made-up Chemistry", department: "Chemistry", type: "technical" }, owner.token)).j.id;
const quizCount = () => scratch((d) => d.prepare("SELECT COUNT(*) AS n FROM competency_quizzes WHERE program_id = ?").get(prog).n);
check("setup: a made-up lab, a program and one staff login", !!labId && !!prog && !!annId);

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

// ── E1. The editor adds each type ────────────────────────────────────────────
const page = await openAs(owner);
await page.goto(quizzesUrl, { waitUntil: "networkidle" });
await page.getByRole("button", { name: "New Quiz" }).first().click();
const dlg = page.getByRole("dialog").last();
await dlg.locator("#quiz-title").waitFor({ timeout: 15000 });
await dlg.locator("#quiz-title").fill("Made-up Four Types Quiz");
await page.getByTestId("quiz-new-pass-score").fill("100");
const addQ = () => dlg.getByRole("button", { name: "Add Question" }).click();
const qText = (i) => dlg.getByPlaceholder("Question text").nth(i);
// Q1 multiple choice
await qText(0).fill("Made-up: which reagent is stored frozen?");
await dlg.getByTestId("quiz-new-option-0-0").fill("Made-up reagent one");
await dlg.getByTestId("quiz-new-option-0-1").fill("Made-up reagent two");
await dlg.getByTestId("quiz-new-option-0-2").fill("Made-up reagent three");
await dlg.getByTestId("quiz-new-option-0-3").fill("Made-up reagent four");
await dlg.getByLabel("Correct answer B").first().check();
// Q2 true or false
await addQ();
await qText(1).fill("Made-up: a QC rule violation needs a corrective action.");
await dlg.getByTestId("quiz-new-type-1").selectOption("true_false");
await dlg.getByTestId("quiz-new-tf-1-A").check();
// Q3 select all that apply (two correct)
await addQ();
await qText(2).fill("Made-up: which of these raise a result falsely?");
await dlg.getByTestId("quiz-new-type-2").selectOption("select_all");
for (const [i, t] of ["Made-up cause one", "Made-up non-cause", "Made-up cause two", "Made-up other non-cause"].entries()) await dlg.getByTestId(`quiz-new-option-2-${i}`).fill(t);
await dlg.getByTestId("quiz-new-correct-2-A").check();
await dlg.getByTestId("quiz-new-correct-2-B").uncheck().catch(() => {});
// Q4 numeric
await addQ();
await qText(3).fill("Made-up: a 1 to 4 dilution reads 3 mg/dL. What is the result?");
await dlg.getByTestId("quiz-new-type-3").selectOption("numeric");
await dlg.getByTestId("quiz-new-key-3").fill("12");
await dlg.getByTestId("quiz-new-units-3").fill("mg/dL");
await dlg.getByTestId("quiz-new-tolerance-3").fill("0.5");
const preview = await dlg.getByTestId("quiz-new-numeric-preview-3").innerText();
check("E1a. the numeric editor says what will be graded right", /12 mg\/dL, plus or minus 0\.5 mg\/dL \(11\.5 to 12\.5 accepted\)/.test(preview), preview);

// E2. Only one correct choice on the select-all question: refused, nothing stored.
const before = quizCount();
await dlg.getByRole("button", { name: "Save Quiz" }).click();
await page.getByText("a select all that apply question needs two or more correct choices").first().waitFor({ timeout: 10000 });
check("E2. a select-all question with one correct choice is refused with the reason, nothing stored", quizCount() === before);
await dlg.getByTestId("quiz-new-correct-2-C").check();
await dlg.getByTestId("quiz-new-type-2").scrollIntoViewIfNeeded();
await shot(page, "editor-new-quiz-light-1280");
await dlg.getByRole("button", { name: "Save Quiz" }).click();
await page.getByText("Quiz created").first().waitFor({ timeout: 15000 });
const made = scratch((d) => d.prepare("SELECT id, questions FROM competency_quizzes WHERE program_id = ? AND title = ?").get(prog, "Made-up Four Types Quiz"));
const qs = JSON.parse(made?.questions || "[]");
check("E1b. Save Quiz stores all four types as typed",
  qs.length === 4 && (qs[0].type ?? "multiple_choice") === "multiple_choice" && qs[0].correct_answer === "B"
  && qs[1].type === "true_false" && qs[1].correct_answer === "A" && qs[1].options.join() === "True,False"
  && qs[2].type === "select_all" && qs[2].correct_answer === "A,C"
  && qs[3].type === "numeric" && qs[3].correct_answer === "12" && qs[3].units === "mg/dL" && qs[3].tolerance === 0.5 && qs[3].tolerance_type === "absolute",
  JSON.stringify(qs).slice(0, 500));
const quizId = made?.id;
scratch((d) => d.prepare("UPDATE competency_quizzes SET lab_id = ? WHERE id = ?").run(labId, quizId));
await call("POST", `/api/veritacomp/quizzes/${quizId}/assignments`, { staff_employee_ids: [annId] }, owner.token);

// Dark editor at phone width.
const darkEd = await openAs(owner, { colorScheme: "dark", viewport: { width: 390, height: 844 } });
await darkEd.goto(quizzesUrl, { waitUntil: "networkidle" });
await darkEd.getByRole("button", { name: "New Quiz" }).first().click();
const dd = darkEd.getByRole("dialog").last();
await dd.getByTestId("quiz-new-type-0").waitFor({ timeout: 15000 });
await dd.getByTestId("quiz-new-type-0").selectOption("numeric");
await dd.getByTestId("quiz-new-key-0").fill("200");
await dd.getByTestId("quiz-new-units-0").fill("U/L");
await dd.getByTestId("quiz-new-tolerance-0").fill("5");
await dd.getByTestId("quiz-new-tolerance-type-0").selectOption("percent");
await dd.getByRole("button", { name: "Add Question" }).click();
await dd.getByTestId("quiz-new-type-1").selectOption("select_all");
await dd.getByTestId("quiz-new-type-0").scrollIntoViewIfNeeded();
check("dark: the editor is in dark mode and the percent tolerance reads 190 to 210", await darkEd.evaluate(() => document.documentElement.classList.contains("dark"))
  && /200 U\/L, plus or minus 5% \(190 to 210 accepted\)/.test(await dd.getByTestId("quiz-new-numeric-preview-0").innerText()));
check("phone: New Quiz with the new types fits with no sideways scroll", await noSideways(darkEd));
await shot(darkEd, "editor-new-quiz-dark-390");

// ── S1. The staff login, light, phone width ──────────────────────────────────
const takeQuiz = async (staff, picks, tag) => {
  await staff.goto(`${BASE}/labs/${labId}/my-signoffs`, { waitUntil: "networkidle" });
  await staff.getByTestId("sp-tile-quizzes").click();
  await staff.getByTestId("sp-quizzes-pending").waitFor({ timeout: 20000 });
  await staff.getByTestId("sp-quizzes-pending").locator("[data-testid^='sp-quiz-card-']").first().click();
  await staff.getByTestId("sp-quiz-question").waitFor({ timeout: 15000 });
  const seen = {};
  for (let i = 0; i < 4; i++) {
    const text = await staff.getByTestId("sp-quiz-question").innerText();
    if (/stored frozen/.test(text)) { seen.mc = true; await staff.getByTestId(`sp-quiz-option-${picks.mc}`).check(); }
    else if (/corrective action/.test(text)) { seen.tf = /True/.test(text) && /False/.test(text); await staff.getByTestId(`sp-quiz-option-${picks.tf}`).check(); }
    else if (/raise a result/.test(text)) {
      seen.sa = /Select all that apply/.test(text) && (await staff.getByTestId("sp-quiz-select-all").locator("input[type=checkbox]").count()) === 4;
      for (const l of picks.sa) await staff.getByTestId(`sp-quiz-option-${l}`).check();
      await shot(staff, `staff-take-select-all-${tag}`);
    } else if (/dilution/.test(text)) {
      seen.num = (await staff.getByTestId("sp-quiz-units").innerText()).trim() === "mg/dL";
      await staff.getByTestId("sp-quiz-number").fill("12 mg");
      seen.flag = await staff.getByTestId("sp-quiz-number-hint").isVisible();
      await staff.getByTestId("sp-quiz-number").fill(picks.num);
      await shot(staff, `staff-take-numeric-${tag}`);
    }
    if (i === 0) await shot(staff, `staff-take-first-${tag}`);
    if (i < 3) await staff.getByTestId("sp-quiz-next").click();
  }
  seen.fits = await noSideways(staff);
  await staff.getByTestId("sp-quiz-submit").click();
  await staff.getByTestId("sp-quiz-result-line").waitFor({ timeout: 15000 });
  return seen;
};
const staff = await openAs(ann, { viewport: { width: 390, height: 844 } });
const seen1 = await takeQuiz(staff, { mc: "B", tf: "A", sa: ["A"], num: "12.4" }, "light-390");
check("S1a. the take screen shows each type: radio choices, True and False, Select all that apply with checkboxes, a number box with its units", !!seen1.mc && seen1.tf && seen1.sa && seen1.num, JSON.stringify(seen1));
check("S1b. a number typed with letters is flagged", !!seen1.flag);
check("phone: the take screen fits with no sideways scroll (light)", !!seen1.fits);
const line1 = (await staff.getByTestId("sp-quiz-result-line").innerText()).trim();
const verdict = await staff.getByTestId("sp-quiz-select-all-verdict").innerText();
const numReview = await staff.getByTestId("quiz-numeric-review").innerText();
check("S1c. a partial select-all set is scored wrong: 75%, not passed, and the review says why", /^Score: 75%, Not passed/.test(line1) && /wrong, the choices made weren.t exactly the correct ones/.test(verdict), `${line1} | ${verdict}`);
// The lab's default for what staff see after an attempt (BUG-207 option 1): a retake remains, so the key stays out of the review.
check("S1d. the review shows the number given, and (a retake remaining, the lab's default) not the correct value",
  /Answer given: 12\.4 mg\/dL/.test(numReview) && !/Correct answer:/.test(numReview), numReview);
await shot(staff, "staff-result-light-390", true);

// ── S2. Dark, the retake ─────────────────────────────────────────────────────
const retake = await call("POST", `/api/veritacomp/quizzes/${quizId}/retake`, { staff_employee_id: annId }, owner.token);
check("S2a. a retake is assigned", retake.s === 200 && retake.j.attempt_no === 2, JSON.stringify(retake.j));
const darkStaff = await openAs(ann, { colorScheme: "dark", viewport: { width: 390, height: 844 } });
const seen2 = await takeQuiz(darkStaff, { mc: "B", tf: "A", sa: ["A", "C"], num: "11.5" }, "dark-390");
const line2 = (await darkStaff.getByTestId("sp-quiz-result-line").innerText()).trim();
check("S2b. dark: the retake with the exact set and a number at the limit passes at 100%", /^Score: 100%, PASS/.test(line2) && await darkStaff.evaluate(() => document.documentElement.classList.contains("dark")), line2);
const numReview2 = await darkStaff.getByTestId("quiz-numeric-review").innerText();
check("S2c. once passed, the review shows the number given beside the key with its tolerance", /Answer given: 11\.5 mg\/dL/.test(numReview2) && /12 mg\/dL, plus or minus 0\.5 mg\/dL \(11\.5 to 12\.5 accepted\)/.test(numReview2), numReview2);
check("phone: the take screen fits with no sideways scroll (dark)", !!seen2.fits);
await shot(darkStaff, "staff-result-dark-390", true);

// ── R1. Results and the answer key ───────────────────────────────────────────
await page.goto(quizzesUrl, { waitUntil: "networkidle" });
await page.getByTestId(`quiz-results-btn-${quizId}`).waitFor({ timeout: 20000 });
await page.getByTestId(`quiz-results-btn-${quizId}`).click();
await page.getByTestId("quiz-results-attempt").first().waitFor({ timeout: 15000 });
const firstAttempt = page.getByTestId("quiz-results-attempt").first();
await firstAttempt.getByRole("button", { name: "View answers" }).click();
await page.getByTestId("quiz-attempt-answers").waitFor({ timeout: 15000 });
const answersText = await page.getByTestId("quiz-attempt-answers").innerText();
check("R1a. View answers shows each answer for the new types: the select-all verdict and the number beside its key",
  /Select all that apply: wrong/.test(answersText) && /Answer given: 12\.4 mg\/dL/.test(answersText) && /plus or minus 0\.5 mg\/dL/.test(answersText) && /True/.test(answersText), answersText.slice(0, 400));
await shot(page, "editor-view-answers-light-1280", true);
await page.keyboard.press("Escape");
await page.goto(quizzesUrl, { waitUntil: "networkidle" });
await page.getByText("Made-up Four Types Quiz").first().click();
await page.getByRole("button", { name: "Answer Key" }).click();
const keyText = await page.getByRole("dialog").last().innerText();
check("R1b. the Answer Key shows the select-all prompt and the numeric key with its tolerance", /Select all that apply/.test(keyText) && /Answer: 12 mg\/dL, plus or minus 0\.5 mg\/dL \(11\.5 to 12\.5 accepted\)/.test(keyText), keyText.slice(0, 400));
await shot(page, "editor-answer-key-light-1280");
const darkKey = await openAs(owner, { colorScheme: "dark" });
await darkKey.goto(quizzesUrl, { waitUntil: "networkidle" });
await darkKey.getByText("Made-up Four Types Quiz").first().click();
await darkKey.getByRole("button", { name: "Answer Key" }).click();
await darkKey.getByTestId("quiz-preview-numeric").waitFor({ timeout: 15000 });
await shot(darkKey, "editor-answer-key-dark-1280");

check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
await browser.close();
console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nALL PASS (${passes})`);
process.exit(failures ? 1 : 0);
