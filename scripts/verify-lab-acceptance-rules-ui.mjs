// scripts/verify-lab-acceptance-rules-ui.mjs
//
// Browser receipt (Gate 3 step 8) for B26: the laboratory's acceptance rules on calculated statistics. On a LOCAL server with a
// scratch database and made-up people, lab and studies (it registers people and provisions a lab, so it refuses any other host):
//   U1. Acceptance criteria: the owner adds a rule (Correlation / Method Comparison, Glucose, slope from 0.95 to 1.05, with a source)
//       in the rule editor and it lists with its wording
//   U2. an editor reads the rules with no Add or Edit
//   U3. results screen: a study with slope 1.01 shows the rule met and PASS; one with slope 1.07 shows it not met with the value,
//       the sentence, and FAIL overall though every sample is within the CLIA criterion
//   U4. the study form (Edit) lists the rule in force for the study, with Set aside for this study
//   plus dark mode and a phone width (no sideways scroll). Screenshots go to OUT. Run (from the repo):
//   PW_BASE=http://127.0.0.1:5426 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-lab-acceptance-rules-ui.mjs
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://127.0.0.1:5426", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";
const SHOTS = process.env.OUT || ".";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required: this check adds a made-up seat directly to a scratch database.");
mkdirSync(SHOTS, { recursive: true });
const PW = ["Ru", "les", "ui", "26!"].join("-");
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not JSON */ }
  return { s: r.status, j };
};
const scratch = (fn) => { const d = new Database(process.env.SCRATCH_DB); try { return fn(d); } finally { d.close(); } };
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `b26-${name}.png`), fullPage: false, animations: "disabled" });

// ── A made-up lab ────────────────────────────────────────────────────────────
const stamp = Date.now();
const emailOf = (tag) => `b26-${tag}-${stamp}@example.test`;
const reg = async (tag, name) => ({ ...(await call("POST", "/api/auth/register", { email: emailOf(tag), password: PW, name, hipaa_acknowledged: true })).j, email: emailOf(tag) });
const owner = await reg("owner", "Made Up Director"), editor = await reg("editor", "Edie Editor");
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: "Made-up Rules UI Lab", plan: "hospital" })).j.labId;
const L = `/api/labs/${labId}`;
const now = new Date().toISOString();
scratch((d) => {
  const uid = (tag) => d.prepare("SELECT id FROM users WHERE email = ?").get(emailOf(tag)).id;
  d.prepare(`INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', '{}', 'active', 1, ?, ?, ?)`).run(labId, uid("editor"), now, now, now);
  d.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type) VALUES (?, ?, ?, ?, ?, 'active', '{"mode":"edit_all"}', ?, ?, 'active')`)
    .run(uid("owner"), emailOf("editor"), uid("editor"), now, now, `b26-editor-${stamp}`, labId);
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, lab_id = ? WHERE email IN (?, ?)").run(labId, emailOf("owner"), emailOf("editor"));
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, is_demo = 0, clia_number = ? WHERE id = ?").run(`99D${String(stamp).slice(-7)}`, labId);
});
const relog = async (u) => { scratch((d) => d.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = (SELECT id FROM users WHERE email = ?)").run(u.email)); u.token = (await call("POST", "/api/auth/login", { email: u.email, password: PW })).j.token; };
await relog(owner);
await relog(editor);
const A1 = "Made-up Analyzer A", B1 = "Made-up Analyzer B";
const XS = [60, 80, 100, 120, 140, 160, 180, 200, 220, 240];
const mcPoints = (f) => JSON.stringify(XS.map((x, i) => ({ level: i + 1, expectedValue: null, instrumentValues: { [A1]: x, [B1]: Math.round(f(x, i) * 100) / 100 } })));
const mcStudy = (dataPoints) => ({
  testName: "Glucose", instrument: A1, analyst: "Made Up", date: "2026-12-03", studyType: "method_comparison", instruments: JSON.stringify([A1, B1]),
  cliaAllowableError: 0.08, teaIsPercentage: 1, teaUnit: "%", cliaAbsoluteFloor: 6, cliaAbsoluteUnit: "mg/dL", cliaPresetLabel: "Glucose (±8% or ±6 mg/dL)",
  dataPoints, status: "pass", createdAt: now,
});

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
const noSideways = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const critUrl = `${BASE}/labs/${labId}/veritacheck/acceptance-criteria`;

try {
  // U1. The owner adds a rule in the editor
  const p = await openAs(owner);
  await p.goto(`${BASE}/labs/${labId}/veritacheck`, { waitUntil: "networkidle" });
  await p.getByTestId("tab-acceptance-criteria").click();
  await p.getByTestId("acceptance-rules-section").waitFor({ timeout: 20000 });
  check("U1. the rules section is on the Acceptance criteria page, empty", /No rules yet/.test(await p.getByTestId("acceptance-rules-section").innerText()));
  await p.getByTestId("rule-add").click();
  await p.getByTestId("rule-name").fill("Slope goal");
  await p.getByTestId("rule-analyte").fill("Glucose");
  await p.getByTestId("rule-statistic").click();
  await p.getByRole("option", { name: "Slope", exact: true }).click();
  await p.getByTestId("rule-low").fill("0.95");
  await p.getByTestId("rule-high").fill("1.05");
  await p.getByTestId("rule-source").fill("CLSI EP09 and laboratory policy QA-26");
  await shot(p, "rule-editor-light-1280");
  await p.getByTestId("rule-save").click();
  await p.getByRole("dialog").waitFor({ state: "detached", timeout: 15000 });
  await p.getByTestId("rule-table").waitFor({ timeout: 15000 });
  const tableText = await p.getByTestId("rule-table").innerText();
  check("U1. saved: Slope goal, Correlation / Method Comparison, Glucose, Slope from 0.95 to 1.05, its source", /Slope goal/.test(tableText) && /Correlation \/ Method Comparison/.test(tableText) && /Glucose/.test(tableText)
    && /from 0\.95 to 1\.05/.test(tableText) && /CLSI EP09 and laboratory policy QA-26/.test(tableText), tableText);
  await p.getByTestId("criteria-history").click();
  check("U1. the change is in the page's history", /Rule added/.test(await p.getByTestId("criteria-history").innerText()));
  await p.getByTestId("acceptance-rules-section").scrollIntoViewIfNeeded();
  await shot(p, "rules-list-light-1280");
  const dk = await openAs(owner, { colorScheme: "dark", viewport: { width: 390, height: 844 } });
  await dk.goto(critUrl, { waitUntil: "networkidle" });
  await dk.getByTestId("rule-cards").waitFor({ timeout: 20000 });
  await dk.getByTestId("acceptance-rules-section").scrollIntoViewIfNeeded();
  check("dark: the page is in dark mode; phone: one card per rule and no sideways scroll", await dk.evaluate(() => document.documentElement.classList.contains("dark")) && await noSideways(dk));
  await shot(dk, "rules-list-dark-390");
  const dkEd = await openAs(owner, { colorScheme: "dark" });
  await dkEd.goto(critUrl, { waitUntil: "networkidle" });
  await dkEd.getByTestId("rule-table").waitFor({ timeout: 20000 });
  await dkEd.locator('[data-testid^="rule-edit-"]').first().click();
  await dkEd.getByTestId("rule-save").waitFor();
  await shot(dkEd, "rule-editor-dark-1280");

  // U2. The editor reads the rules
  const e = await openAs(editor);
  await e.goto(critUrl, { waitUntil: "networkidle" });
  await e.getByTestId("rule-table").waitFor({ timeout: 20000 });
  check("U2. an editor reads the rules with no Add or Edit", (await e.getByTestId("rule-add").count()) === 0 && (await e.locator('[data-testid^="rule-edit-"]').count()) === 0);

  // U3. Results screen, met and not met (studies saved after the rule)
  const good = (await call("POST", `${L}/studies`, mcStudy(mcPoints((x, i) => x * 1.01 + (i % 2 ? 0.4 : -0.4))), editor.token)).j;
  const steep = (await call("POST", `${L}/studies`, mcStudy(mcPoints((x, i) => x * 1.07 - 3 + (i % 2 ? 0.3 : -0.3))), editor.token)).j;
  check("setup: two Glucose method comparisons saved after the rule (stored PASS and FAIL)", good.status === "pass" && steep.status === "fail", `${good.status} ${steep.status}`);
  await e.goto(`${BASE}/labs/${labId}/study/${good.id}/results`, { waitUntil: "networkidle" });
  await e.getByTestId("lab-rules-card").waitFor({ timeout: 20000 });
  const gCard = await e.getByTestId("lab-rules-card").innerText();
  check("U3. slope 1.01: the rule reads Met with its value, 1 of 1 met, Overall PASS", /Met/.test(gCard) && !/Not met/.test(gCard) && /1 of 1 met/.test(gCard) && /1\.0\d\d/.test(gCard)
    && /Overall: PASS/.test(await e.getByTestId("eval-overall").innerText()), gCard);
  await e.getByTestId("lab-rules-card").scrollIntoViewIfNeeded();
  await shot(e, "results-met-light-1280");
  await e.goto(`${BASE}/labs/${labId}/study/${steep.id}/results`, { waitUntil: "networkidle" });
  await e.getByTestId("lab-rules-card").waitFor({ timeout: 20000 });
  const sCard = await e.getByTestId("lab-rules-card").innerText();
  const overall = await e.getByTestId("eval-overall").innerText();
  const body = await e.locator("body").innerText();
  check("U3. slope 1.07: the rule reads Not met with the value 1.07x, 0 of 1 met", /Not met/.test(sCard) && /0 of 1 met/.test(sCard) && /1\.0[67]\d/.test(sCard), sCard);
  check("U3. ... every sample within the CLIA criterion, Overall FAIL with the laboratory rule counted", /Overall: FAIL, 10\/10 results within TEa; laboratory rules 0 of 1 met/.test(overall), overall);
  check("U3. ... the narrative keeps the CLIA sentence and adds the rules sentence before the closing line",
    /The laboratory's own acceptance rules: Slope goal \(Slope from 0\.95 to 1\.05\): not met, 1\.0\d\d\. With these rules, the study's overall result is FAIL\. Final approval/.test(body), body.slice(0, 300));
  await e.getByTestId("lab-rules-card").scrollIntoViewIfNeeded();
  await shot(e, "results-not-met-light-1280");
  const ed = await openAs(editor, { colorScheme: "dark" });
  await ed.goto(`${BASE}/labs/${labId}/study/${steep.id}/results`, { waitUntil: "networkidle" });
  await ed.getByTestId("lab-rules-card").waitFor({ timeout: 20000 });
  await ed.getByTestId("lab-rules-card").scrollIntoViewIfNeeded();
  check("dark: the results screen is in dark mode", await ed.evaluate(() => document.documentElement.classList.contains("dark")));
  await shot(ed, "results-not-met-dark-1280");
  const ph = await openAs(editor, { colorScheme: "light", viewport: { width: 390, height: 844 } });
  await ph.goto(`${BASE}/labs/${labId}/study/${steep.id}/results`, { waitUntil: "networkidle" });
  await ph.getByTestId("lab-rules-card").waitFor({ timeout: 20000 });
  await ph.getByTestId("lab-rules-card").scrollIntoViewIfNeeded();
  check("phone: the results screen with the rules card has no sideways scroll", await noSideways(ph));
  await shot(ph, "results-not-met-light-390");

  // U4. The study form lists the rule in force, with Set aside for this study
  await e.goto(`${BASE}/labs/${labId}/study/${steep.id}/edit`, { waitUntil: "networkidle" });
  await e.getByTestId("lab-rules-panel").waitFor({ timeout: 25000 });
  const panel = await e.getByTestId("lab-rules-panel").innerText();
  check("U4. the form lists the rule in force for this Glucose study and offers Set aside for this study", /Laboratory acceptance rules for this study \(Glucose\)/.test(panel) && /Slope goal/.test(panel) && /Set aside for this study/.test(panel), panel);
  await e.getByTestId("lab-rules-panel").scrollIntoViewIfNeeded();
  await shot(e, "study-form-rules-light-1280");
} finally {
  check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
}
console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
