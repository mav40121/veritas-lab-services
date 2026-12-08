// scripts/verify-quiz-key-visibility-ui.mjs
//
// Browser receipt (Gate 3 step 8) for BUG-207, "What staff see after a quiz attempt" (shared/quizKeyVisibility.ts,
// client/src/components/CompetencyQuizKeyVisibilityCard.tsx). On a LOCAL server with a scratch database and made-up people, lab and
// quiz (it registers people and provisions a lab, so it refuses any other host):
//   K1. the owner's VeritaComp screen shows the setting with option 1 chosen (nothing stored yet); choosing option 2 and Save stores
//       it, choosing option 1 and Save stores that; phone width, light and dark, no sideways scroll
//   K2. under option 1, a staff login at phone width (light) fails the quiz: the result names why the correct answers aren't shown,
//       shows no correct value for the numeric question, keeps the explanation of the question answered right and leaves out the
//       missed one's
//   K3. dark: a failed retake reads the same; passing the next attempt shows the correct answers
// Screenshots go to OUT. Run (from the repo):
//   PW_BASE=http://127.0.0.1:5434 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-quiz-key-visibility-ui.mjs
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
const PW = ["Quiz", "key", "207!"].join("-");
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not JSON */ }
  return { s: r.status, j };
};
const scratch = (fn) => { const d = new Database(process.env.SCRATCH_DB); try { return fn(d); } finally { d.close(); } };
const shot = (page, name, fullPage = false) => page.screenshot({ path: path.join(SHOTS, `quiz-key-${name}.png`), fullPage, animations: "disabled" });

// ── A made-up lab ────────────────────────────────────────────────────────────
const stamp = Date.now();
const emailOf = (tag) => `quizkey-${tag}-${stamp}@example.test`;
const reg = async (tag, name) => ({ ...(await call("POST", "/api/auth/register", { email: emailOf(tag), password: PW, name, hipaa_acknowledged: true })).j, email: emailOf(tag) });
const owner = await reg("owner", "Made Up Director"), ann = await reg("ann", "Ann Keyless");
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: "Made-up Answer Key UI Lab", plan: "hospital" })).j.labId;
const L = `/api/labs/${labId}`;
await call("POST", `${L}/staff/lab`, { labName: "Made-up Answer Key UI Lab", cliaNumber: "99D9999995", accreditationBody: "CLIA_ONLY", complexity: "high" }, owner.token);
const annId = (await call("POST", `${L}/staff/employees`, { lastName: "Keyless", firstName: "Ann", title: "Made-up Tech", highestComplexity: "H", performsTesting: true, hireDate: "2019-03-01" }, owner.token)).j.id;
const now = new Date().toISOString();
scratch((d) => {
  const uid = (tag) => d.prepare("SELECT id FROM users WHERE email = ?").get(emailOf(tag)).id;
  d.prepare(`INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', '{}', 'active', 1, ?, ?, ?)`).run(labId, uid("ann"), now, now, now);
  d.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id) VALUES (?, ?, ?, ?, ?, 'active', '{"mode":"view_all"}', ?, ?, 'staff_portal', ?)`)
    .run(uid("owner"), emailOf("ann"), uid("ann"), now, now, `quizkey-ann-${stamp}`, labId, annId);
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email IN (?, ?)").run(emailOf("owner"), emailOf("ann"));
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, clia_number = '99D9999995' WHERE id = ?").run(labId);
});
const prog = (await call("POST", `${L}/competency/programs`, { name: "Made-up Chemistry", department: "Chemistry", type: "technical" }, owner.token)).j.id;
const QS = [
  { id: "q1", question: "Made-up: which reagent is stored frozen?", type: "multiple_choice", options: ["Made-up reagent one", "Made-up reagent two"], correct_answer: "B", explanation: "Made-up reason for the reagent." },
  { id: "q2", question: "Made-up: a 1 to 4 dilution reads 3 mg/dL. What is the result?", type: "numeric", options: [], correct_answer: "12", units: "mg/dL", tolerance: 0.5, tolerance_type: "absolute", explanation: "Made-up reason for the dilution." },
];
const quizId = (await call("POST", `/api/veritacomp/programs/${prog}/quizzes`, { passScore: 100, title: "Made-up Answer Key Quiz", questions: QS }, owner.token)).j.id;
scratch((d) => d.prepare("UPDATE competency_quizzes SET lab_id = ? WHERE id = ?").run(labId, quizId));
await call("POST", `/api/veritacomp/quizzes/${quizId}/assignments`, { staff_employee_ids: [annId] }, owner.token);
const stored = () => scratch((d) => d.prepare("SELECT quiz_key_visibility FROM labs WHERE id = ?").get(labId)?.quiz_key_visibility ?? null);
check("setup: a made-up lab, a two-question quiz (multiple choice and numeric) assigned to one staff login; the setting not stored", !!quizId && stored() === null);

let browser;
try { browser = await chromium.launch(); } catch (e) { console.log(`INFO  bundled Chromium didn't start (${String(e.message || e).split("\n")[0]}); using channel chrome`); browser = await chromium.launch({ channel: "chrome" }); }
const errors = [];
const PHONE = { width: 390, height: 844 };
const openAs = async (u, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || PHONE, colorScheme: opts.colorScheme || "light" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${BASE}/`);
  const me = (await call("GET", "/api/auth/me", undefined, u.token)).j;
  await page.evaluate(([tk, usr, scheme, lab]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(usr)); localStorage.setItem(`onboarding_dismissed_${usr.id}`, "1"); localStorage.setItem("theme", scheme); localStorage.setItem("veritas_active_lab_id", String(lab)); }, [u.token, me.user ?? me, opts.colorScheme || "light", labId]);
  return page;
};
const noSideways = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const isDark = (page) => page.evaluate(() => document.documentElement.classList.contains("dark"));

// ── K1. The setting screen ───────────────────────────────────────────────────
const page = await openAs(owner);
await page.goto(`${BASE}/labs/${labId}/veritacomp-app`, { waitUntil: "networkidle" });
const card = page.getByTestId("quiz-key-visibility-card");
await card.waitFor({ timeout: 20000 });
await card.scrollIntoViewIfNeeded();
const cardText = await card.innerText();
check("K1a. the owner's VeritaComp screen shows What staff see after a quiz attempt, option 1 chosen, three choices",
  /What staff see after a quiz attempt/.test(cardText) && await page.getByTestId("quiz-key-visibility-while_retake_remains").isChecked()
  && /Correct answers are never shown to staff/.test(cardText) && /Correct answers are shown after every attempt/.test(cardText), cardText.slice(0, 300));
check("phone: the setting fits with no sideways scroll (light)", await noSideways(page));
await shot(page, "setting-light-390");
await page.getByTestId("quiz-key-visibility-never").check();
await page.getByTestId("quiz-key-visibility-save").click();
await page.getByText("Correct answers are never shown to staff").last().waitFor({ timeout: 10000 });
await page.waitForTimeout(800);
check("K1b. choosing option 2 and Save stores it", stored() === "never", String(stored()));
await page.getByTestId("quiz-key-visibility-while_retake_remains").check();
await page.getByTestId("quiz-key-visibility-save").click();
await page.waitForTimeout(1200);
check("K1c. choosing option 1 and Save stores it", stored() === "while_retake_remains", String(stored()));
const darkOwner = await openAs(owner, { colorScheme: "dark" });
await darkOwner.goto(`${BASE}/labs/${labId}/veritacomp-app`, { waitUntil: "networkidle" });
await darkOwner.getByTestId("quiz-key-visibility-card").waitFor({ timeout: 20000 });
await darkOwner.getByTestId("quiz-key-visibility-card").scrollIntoViewIfNeeded();
check("dark: the setting reads in dark mode with option 1 chosen, no sideways scroll",
  await isDark(darkOwner) && await darkOwner.getByTestId("quiz-key-visibility-while_retake_remains").isChecked() && await noSideways(darkOwner));
await shot(darkOwner, "setting-dark-390");

// ── K2 and K3. A staff login's results under option 1 ────────────────────────
const take = async (staff, picks) => {
  await staff.goto(`${BASE}/labs/${labId}/my-signoffs`, { waitUntil: "networkidle" });
  await staff.getByTestId("sp-tile-quizzes").click();
  await staff.getByTestId("sp-quizzes-pending").waitFor({ timeout: 20000 });
  await staff.getByTestId("sp-quizzes-pending").locator("[data-testid^='sp-quiz-card-']").first().click();
  await staff.getByTestId("sp-quiz-question").waitFor({ timeout: 15000 });
  for (let i = 0; i < 2; i++) {
    const text = await staff.getByTestId("sp-quiz-question").innerText();
    if (/stored frozen/.test(text)) await staff.getByTestId("sp-quiz-option-B").check();
    else await staff.getByTestId("sp-quiz-number").fill(picks.num);
    if (i === 0) await staff.getByTestId("sp-quiz-next").click();
  }
  await staff.getByTestId("sp-quiz-submit").click();
  await staff.getByTestId("sp-quiz-result-line").waitFor({ timeout: 15000 });
  return (await staff.locator("body").innerText());
};
const hiddenOk = (t) => /Your laboratory shows the correct answers once you pass this quiz or no retake remains/.test(t)
  && !/Correct answer:/.test(t) && /Made-up reason for the reagent/.test(t) && !/Made-up reason for the dilution/.test(t) && /Answer given: 13 mg\/dL/.test(t);
const staff = await openAs(ann);
const t1 = await take(staff, { num: "13" });
check("K2. option 1, light: a failed attempt says why the correct answers aren't shown, shows the number given without the correct value, and keeps only the right question's explanation",
  hiddenOk(t1) && /Not passed/.test(t1), t1.slice(0, 600));
check("phone: the result fits with no sideways scroll (light)", await noSideways(staff));
await shot(staff, "staff-result-hidden-light-390", true);
await call("POST", `/api/veritacomp/quizzes/${quizId}/retake`, { staff_employee_id: annId }, owner.token);
const darkStaff = await openAs(ann, { colorScheme: "dark" });
const t2 = await take(darkStaff, { num: "13" });
check("K3a. option 1, dark: a failed retake reads the same", hiddenOk(t2) && await isDark(darkStaff), t2.slice(0, 400));
check("phone: the result fits with no sideways scroll (dark)", await noSideways(darkStaff));
await shot(darkStaff, "staff-result-hidden-dark-390", true);
await call("POST", `/api/veritacomp/quizzes/${quizId}/retake`, { staff_employee_id: annId }, owner.token);
const t3 = await take(darkStaff, { num: "12.2" });
check("K3b. dark: passing shows the correct answers and both explanations",
  /PASS/.test(t3) && /Correct answer: 12 mg\/dL, plus or minus 0\.5 mg\/dL/.test(t3) && /Made-up reason for the dilution/.test(t3) && !/Your laboratory shows the correct answers/.test(t3), t3.slice(0, 400));
await shot(darkStaff, "staff-result-passed-dark-390", true);

check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
await browser.close();
console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nALL PASS (${passes})`);
process.exit(failures ? 1 : 0);
