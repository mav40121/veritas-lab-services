// scripts/verify-element6-quiz-pick-ui.mjs
//
// Browser receipt (Gate 3 step 8) for REQ-188 (Redington, Brandy Morgan 2026-12-15: "Could the quizzes be linked under element
// 6 so we can click which one applies instead of having to hand type the name and score and date?"). On a local production
// build with a scratch DB and made-up people, never production:
//   E1. a person's page, Element 6: "Fill from a quiz taken" lists the quizzes they took (attempt, score, result, date)
//   E2. picking one fills the quiz, score and date, never Pass, and says so
//   E3. after Save, the person's Quiz scores show the attempt once (no "Entered on Element 6" copy); a typed score that
//       matches no attempt still lists as typed
//   E4. a Staff login entering their own data gets the same list on their own page, and its save folds the same way
//   E5. someone who took no quiz gets a note, and the typed fields stay
//   E6. a view-only seat gets no list
//   E7. phone width: no sideways scroll; dark mode: the list reads at 4.5:1 or better
// Screenshots go to OUT.
// Run: PW_BASE=http://localhost:5197 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-element6-quiz-pick-ui.mjs
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
fs.mkdirSync(OUT, { recursive: true });
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid; } finally { db.close(); } };
const pw = ["Quiz", "Pick", "88!"].join("-");
const stamp = Date.now();
const now = new Date().toISOString();

let LAB = 0;
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(token && LAB ? { "X-Active-Lab-Id": String(LAB) } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const register = async (tag, name) => {
  const email = `el6pick-ui-${tag}-${stamp}@example.com`;
  const reg = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  const id = Number(sql("SELECT id FROM users WHERE email = ?", email)?.id);
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", id);
  return { email, token: reg.body.token, id };
};

// ── Fixture: a made-up lab, two people, a quiz Sam failed then passed on his staff login ──
const OWNER = await register("owner", "Made-up Owner Pell");
LAB = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: OWNER.email, labName: "Made-up Quiz Pick Lab", plan: "hospital" })).body.labId;
sql("UPDATE labs SET has_completed_onboarding = 1, clia_number = '22D7790017', time_zone = 'America/New_York' WHERE id = ?", LAB);
const L = `/api/labs/${LAB}`;
await call("POST", `${L}/staff/lab`, { labName: "Made-up Quiz Pick Lab", cliaNumber: "22D7790017", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, OWNER.token);
const person = async (last, first) => Number((await call("POST", `${L}/staff/employees`, { lastName: last, firstName: first, title: "MLS", highestComplexity: "M", performsTesting: true, hireDate: "2019-03-01" }, OWNER.token)).body.id);
const samId = await person("Retaker", "Sam"), ivyId = await person("Noquiz", "Ivy");
const seatFor = async (tag, name, type, perms, rosterId) => {
  const u = await register(tag, name);
  sql(`INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', '{}', 'active', 1, ?, ?, ?)`, LAB, u.id, now, now, now);
  sql(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`,
    OWNER.id, u.email, u.id, now, now, perms, `el6pick-ui-${tag}-${stamp}`, LAB, type, rosterId);
  return u;
};
const SAM = await seatFor("sam", "Made-up Sam Retaker", "staff_portal", '{"mode":"view_all"}', samId);
const VIEWER = await seatFor("viewer", "Made-up Viewer", "view_only", '{"mode":"view_all"}', null);
const mapId = (await call("POST", `${L}/veritamap/maps`, { name: "Core" }, OWNER.token)).body.id;
const t = (analyte) => ({ analyte, specialty: "Chemistry", complexity: "MODERATE", active: 1 });
await call("POST", `/api/admin/veritamap/seed-map?secret=${ADMIN}`, { mapId, defaultActive: 1, instruments: [
  { name: "Made-up Chemistry Analyzer", category: "Chemistry", tests: [t("Analyte P")] },
  { name: "Made-up Second Analyzer", category: "Chemistry", tests: [t("Analyte U")] },
] }, OWNER.token);
const instOf = (name) => Number(sql("SELECT id FROM veritamap_instruments WHERE instrument_name = ? AND map_id = ?", name, mapId)?.id);
const P = instOf("Made-up Chemistry Analyzer"), U = instOf("Made-up Second Analyzer");
for (const [emp, inst] of [[samId, P], [samId, U], [ivyId, P]]) sql("INSERT INTO staff_employee_instruments (employee_id, instrument_id, created_at) VALUES (?, ?, ?)", emp, inst, now);
const prog = (await call("POST", `${L}/competency/programs`, { name: "Made-up Chemistry", department: "Chemistry", type: "technical" }, OWNER.token)).body.id;
const QUESTIONS = [
  { id: "q1", question: "Made-up question one?", options: ["A. first", "B. second", "C. third"], correct_answer: "A", explanation: "Made-up reason one." },
  { id: "q2", question: "Made-up question two?", options: ["A. first", "B. second", "C. third"], correct_answer: "B", explanation: "Made-up reason two." },
  { id: "q3", question: "Made-up question three?", options: ["A. first", "B. second", "C. third"], correct_answer: "C", explanation: "Made-up reason three." },
];
const quizId = Number((await call("POST", `/api/veritacomp/programs/${prog}/quizzes`, { passScore: 100, title: "Made-up Blood Bank Quiz", questions: QUESTIONS }, OWNER.token)).body.id);
sql("UPDATE competency_quizzes SET lab_id = ? WHERE id = ?", LAB, quizId);
await call("POST", `/api/veritacomp/quizzes/${quizId}/assignments`, { staff_employee_ids: [samId] }, OWNER.token);
const take = async (u, sid, picks) => {
  const list = await call("GET", `/api/staff-portal-session/quizzes?employee_id=${sid}`, undefined, u.token);
  const open = (list.body.quizzes || []).find((q) => q.quiz_id === quizId && q.status === "assigned");
  return open ? call("POST", `/api/staff-portal-session/quizzes/${open.assignment_id}/attempt`, { employee_id: sid, answers: QUESTIONS.map((q, i) => ({ question_id: q.id, selected_answer: picks[i] })), typed_signature: "Made-up signature" }, u.token) : { status: 0 };
};
const s1 = await take(SAM, samId, ["A", "A", "C"]);
await call("POST", `/api/veritacomp/quizzes/${quizId}/retake`, { staff_employee_id: samId }, OWNER.token);
const s2 = await take(SAM, samId, ["A", "B", "C"]);
const taken = sql("SELECT date_taken FROM competency_quiz_results WHERE quiz_id = ? ORDER BY id DESC", quizId)?.date_taken;
check("setup: a made-up lab, Sam's two attempts (67% Fail, 100% Pass), Ivy with none",
  LAB > 0 && s1.status === 200 && s2.status === 200 && /^\d{4}-\d{2}-\d{2}$/.test(taken || ""), JSON.stringify({ s1: s1.status, s2: s2.status, taken }));
const mdY = (iso) => { const [y, m, d] = iso.split("-"); return `${m}/${d}/${y}`; };

let browser;
try { browser = await chromium.launch(); } catch (e) { console.log(`INFO  bundled Chromium didn't start (${String(e.message || e).split("\n")[0]}); using channel chrome`); browser = await chromium.launch({ channel: "chrome" }); }
const go = async (page, url, opts) => { try { return await page.goto(url, opts); } catch (e) { if (!/ERR_NETWORK_CHANGED|ERR_CONNECTION_RESET/.test(String(e?.message))) throw e; return page.goto(url, opts); } };
const openAs = async (who, p, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1440, height: 950 }, colorScheme: opts.colorScheme || "light" });
  const page = await ctx.newPage();
  await go(page, `${BASE}/`);
  const me = await page.evaluate(async ([b, tk]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${tk}` } })).json(), [BASE, who.token]);
  await page.evaluate(([tk, usr, l]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(usr.user || usr)); localStorage.setItem("veritas_active_lab_id", String(l)); }, [who.token, me, LAB]);
  await go(page, `${BASE}${p}`, { waitUntil: "networkidle" });
  return page;
};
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
const shot = (page, name) => page.screenshot({ path: path.join(OUT, name), fullPage: true });
const el6 = (page) => page.locator('[data-testid="element-6"]');
const pickSel = (page) => el6(page).locator('[data-testid="element-6-fill-quiz-select"]');
const scoreRows = (page) => page.locator('[data-testid="person-quiz-scores"] [data-testid="quiz-score-row"]');
const waitRows = async (page, n) => { for (let i = 0; i < 40; i++) { if (await scoreRows(page).count() === n) return true; await page.waitForTimeout(250); } return false; };
const saveMethod = async (page) => {
  await page.locator('[data-testid="save-test-system"]').click();
  await page.getByText("Saved", { exact: true }).first().waitFor({ timeout: 15000 });
};

try {
  // E1. The list on Element 6.
  const page = await openAs(OWNER, `/labs/${LAB}/veritacomp-app/employee/${samId}?method=${P}`);
  await pickSel(page).waitFor({ timeout: 20000 });
  const opts = (await pickSel(page).locator("option").allTextContents()).map((s) => s.trim());
  check("E1. Element 6 offers Fill from a quiz taken: Sam's two attempts with score, result and date",
    opts.length === 3 && opts[0] === "Pick the quiz that applies..."
    && opts.some((o) => o === `Made-up Blood Bank Quiz, attempt 2: 100% Pass (passing score 100%), ${mdY(taken)}`)
    && opts.some((o) => o === `Made-up Blood Bank Quiz, attempt 1: 67% Fail (passing score 100%), ${mdY(taken)}`), JSON.stringify(opts));
  check("E1b. before any Element 6 entry, his Quiz scores list his two attempts", await waitRows(page, 2), `${await scoreRows(page).count()}`);

  // E2. Pick attempt 2.
  const v2 = await pickSel(page).locator("option", { hasText: "attempt 2" }).getAttribute("value");
  await pickSel(page).selectOption(v2);
  await page.getByText("Filled from a quiz taken", { exact: true }).first().waitFor({ timeout: 10000 });
  const [qv, sv, dv] = [await el6(page).locator('[data-testid="element-6-quizId"]').inputValue(), await el6(page).locator('[data-testid="element-6-score"]').inputValue(), await el6(page).locator('[data-testid="element-6-dateTaken"]').inputValue()];
  check("E2a. picking attempt 2 fills the quiz, score and date", qv === "Made-up Blood Bank Quiz" && sv === "100" && dv === taken, JSON.stringify([qv, sv, dv]));
  check("E2b. it never ticks Pass, and the list goes back to its prompt", !(await page.locator('[data-testid="element-6-pass"]').isChecked()) && (await pickSel(page).inputValue()) === "");
  await el6(page).scrollIntoViewIfNeeded();
  await shot(page, "element6-quiz-pick-1-filled-light.png");

  // E3. Save: the attempt lists once.
  await page.locator('[data-testid="element-6-pass"]').check();
  await saveMethod(page);
  const row = sql(`SELECT i.el6_quiz_id, i.el6_score, i.el6_date_taken FROM competency_assessment_items i JOIN competency_assessments a ON a.id = i.assessment_id
                    JOIN competency_employees ce ON ce.id = a.employee_id WHERE ce.staff_employee_id = ? AND i.instrument_id = ? AND i.element_number = 6`, samId, P);
  check("E3a. saved as filled", row?.el6_quiz_id === "Made-up Blood Bank Quiz" && Number(row?.el6_score) === 100 && row?.el6_date_taken === taken, JSON.stringify(row));
  const twoAfter = await waitRows(page, 2);
  const listText = await page.locator('[data-testid="person-quiz-scores"]').innerText();
  check("E3b. his Quiz scores still show his two attempts, with no Entered on Element 6 copy", twoAfter && !/Entered on Element 6/.test(listText), listText.slice(0, 300));
  await page.locator('[data-testid="person-quiz-scores"]').scrollIntoViewIfNeeded();
  await shot(page, "element6-quiz-pick-2-listed-once-light.png");
  // A typed score that matches no attempt still lists, as typed.
  await go(page, `${BASE}/labs/${LAB}/veritacomp-app/employee/${samId}?method=${U}`, { waitUntil: "networkidle" });
  await el6(page).locator('[data-testid="element-6-quizId"]').waitFor({ timeout: 15000 });
  await el6(page).locator('[data-testid="element-6-quizId"]').fill("Made-up Blood Bank Quiz");
  await el6(page).locator('[data-testid="element-6-score"]').fill("90");
  await el6(page).locator('[data-testid="element-6-dateTaken"]').fill(taken);
  await saveMethod(page);
  const three = await waitRows(page, 3);
  check("E3c. a typed 90% that matches no attempt lists as Entered on Element 6", three && /Entered on Element 6/.test(await page.locator('[data-testid="person-quiz-scores"]').innerText()), `${await scoreRows(page).count()}`);
  await page.context().close();

  // E4. Sam on his own page, entering his own data.
  const sp = await openAs(SAM, `/labs/${LAB}/veritacomp-app/employee/${samId}?method=${U}`);
  await pickSel(sp).waitFor({ timeout: 20000 });
  const spOpts = await pickSel(sp).locator("option").count();
  const v1 = await pickSel(sp).locator("option", { hasText: "attempt 1" }).getAttribute("value");
  await pickSel(sp).selectOption(v1);
  const sScore = await el6(sp).locator('[data-testid="element-6-score"]').inputValue();
  check("E4a. a Staff login gets the same list on their own page, and picking attempt 1 fills 67", spOpts === 3 && sScore === "67", `${spOpts} ${sScore}`);
  await saveMethod(sp);
  const twoAgain = await waitRows(sp, 2);
  check("E4b. after their save, the typed 90% is replaced and the list is back to the two attempts", twoAgain && !/Entered on Element 6/.test(await sp.locator('[data-testid="person-quiz-scores"]').innerText()), `${await scoreRows(sp).count()}`);
  await el6(sp).scrollIntoViewIfNeeded();
  await shot(sp, "element6-quiz-pick-3-staff-own-light.png");
  await sp.context().close();

  // E5. Someone who took no quiz.
  const ip = await openAs(OWNER, `/labs/${LAB}/veritacomp-app/employee/${ivyId}?method=${P}`);
  await ip.locator('[data-testid="element-6-fill-quiz-none"]').waitFor({ timeout: 20000 });
  check("E5. no quiz taken: a note, no list, and the typed fields stay",
    /No quizzes taken in VeritaComp/.test(await ip.locator('[data-testid="element-6-fill-quiz-none"]').innerText()) && await pickSel(ip).count() === 0 && await el6(ip).locator('[data-testid="element-6-quizId"]').isEditable());
  await ip.context().close();

  // E6. A view-only seat.
  const vp = await openAs(VIEWER, `/labs/${LAB}/veritacomp-app/employee/${samId}?method=${P}`);
  await el6(vp).waitFor({ timeout: 20000 });
  await vp.waitForTimeout(1000);
  check("E6. a view-only seat gets no Fill from a quiz taken", await vp.locator('[data-testid="element-6-fill-quiz"]').count() === 0);
  await vp.context().close();

  // E7. Phone width and dark mode.
  const ph = await openAs(OWNER, `/labs/${LAB}/veritacomp-app/employee/${samId}?method=${P}`, { viewport: { width: 375, height: 812 } });
  await pickSel(ph).waitFor({ timeout: 20000 });
  const overflow = await ph.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const box = await pickSel(ph).boundingBox();
  check("E7a. phone width: no sideways scroll, the list on screen", overflow <= 0 && !!box && box.x >= 0 && box.x + box.width <= 375, `overflow ${overflow} ${JSON.stringify(box)}`);
  await ph.context().close();
  const dk = await openAs(OWNER, `/labs/${LAB}/veritacomp-app/employee/${samId}?method=${P}`, { colorScheme: "dark" });
  await pickSel(dk).waitFor({ timeout: 20000 });
  const c = await contrast(dk, pickSel(dk));
  check("E7b. dark mode: the list reads at 4.5:1 or better", c >= 4.5, c.toFixed(2));
  await el6(dk).scrollIntoViewIfNeeded();
  await shot(dk, "element6-quiz-pick-4-dark.png");
  await dk.context().close();
} catch (e) {
  failures++;
  console.log("FAIL  threw: " + (e?.stack || e));
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} FAILED (${passes} passed)` : `\nALL PASS (${passes})`);
process.exit(failures ? 1 : 0);
