// scripts/verify-lab-acceptance-criteria-ui.mjs
//
// Browser receipt (Gate 3 step 8) for B14a: the laboratory's VeritaCheck acceptance criteria and protocol deviations. On a LOCAL
// production build with a scratch database and made-up people, lab and studies (it registers people and provisions a lab, so it
// refuses any other host):
//   U1. Acceptance criteria (from the VeritaCheck tab) lists Creatinine as CLIA default; the owner edits it to ±8% or ±0.2 mg/dL and
//       it reads "Laboratory value"; the owner locks the list
//   U2. an editor reads the list without Edit or the lock switch working
//   U3. the editor's new study named Creatinine shows the laboratory's locked value and the picker holds it ("Active TEa ±8.0%")
//   U4. the study page's Protocol deviations: the editor records one and it lists with who
//   plus dark mode and a phone width (no sideways scroll). Screenshots go to OUT. Run (from the repo):
//   PW_BASE=http://localhost:5371 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-lab-acceptance-criteria-ui.mjs
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5371", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";
const SHOTS = process.env.OUT || ".";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required: this check adds a made-up seat directly to a scratch database.");
mkdirSync(SHOTS, { recursive: true });
const PW = ["Crit", "ui", "77!"].join("-");
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not JSON */ }
  return { s: r.status, j };
};
const scratch = (fn) => { const d = new Database(process.env.SCRATCH_DB); try { return fn(d); } finally { d.close(); } };
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `b14a-${name}.png`), fullPage: false, animations: "disabled" });

// ── A made-up lab ────────────────────────────────────────────────────────────
const stamp = Date.now();
const emailOf = (tag) => `b14a-${tag}-${stamp}@example.test`;
const reg = async (tag, name) => ({ ...(await call("POST", "/api/auth/register", { email: emailOf(tag), password: PW, name, hipaa_acknowledged: true })).j, email: emailOf(tag) });
const owner = await reg("owner", "Made Up Director"), editor = await reg("editor", "Edie Editor");
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: "Made-up Criteria UI Lab", plan: "hospital" })).j.labId;
const L = `/api/labs/${labId}`;
const now = new Date().toISOString();
scratch((d) => {
  const uid = (tag) => d.prepare("SELECT id FROM users WHERE email = ?").get(emailOf(tag)).id;
  d.prepare(`INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', '{}', 'active', 1, ?, ?, ?)`).run(labId, uid("editor"), now, now, now);
  d.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type) VALUES (?, ?, ?, ?, ?, 'active', '{"mode":"edit_all"}', ?, ?, 'active')`)
    .run(uid("owner"), emailOf("editor"), uid("editor"), now, now, `b14a-editor-${stamp}`, labId);
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, lab_id = ? WHERE email IN (?, ?)").run(labId, emailOf("owner"), emailOf("editor"));
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, is_demo = 0, clia_number = ? WHERE id = ?").run(`99D${String(stamp).slice(-7)}`, labId);
});
const relog = async (u) => { scratch((d) => d.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = (SELECT id FROM users WHERE email = ?)").run(u.email)); u.token = (await call("POST", "/api/auth/login", { email: u.email, password: PW })).j.token; };
await relog(editor);
const AN = "Made-up Analyzer";
const studyId = (await call("POST", `${L}/studies`, {
  testName: "Creatinine", instrument: AN, analyst: "Made Up", date: "2026-11-30", studyType: "cal_ver", instruments: JSON.stringify([AN]),
  cliaAllowableError: 0.1, teaIsPercentage: 1, teaUnit: "%", cliaAbsoluteFloor: 0.2, cliaAbsoluteUnit: "mg/dL", cliaPresetLabel: "Creatinine (±10% or ±0.2 mg/dL)",
  dataPoints: JSON.stringify([[0.8, 0.85], [2.0, 2.1], [6.0, 6.2]].map(([e, v], i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [AN]: v } }))), status: "pass", createdAt: now,
}, owner.token)).j.id;
check("setup: a made-up lab, an editor and a Creatinine study saved before the list", !!labId && !!studyId);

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
  // U1. The owner edits and locks the list
  const p = await openAs(owner);
  await p.goto(`${BASE}/labs/${labId}/veritacheck`, { waitUntil: "networkidle" });
  await p.getByTestId("tab-acceptance-criteria").click();
  await p.getByTestId("criteria-table").waitFor({ timeout: 20000 });
  const row = p.getByTestId("criteria-row-Creatinine");
  check("U1. reached from the VeritaCheck tab; Creatinine reads CLIA default ±10% or ±0.2 mg/dL", /CLIA default/.test(await row.innerText()) && /±10% or ±0.2 mg\/dL/.test(await row.innerText()));
  await p.getByTestId("criteria-edit-Creatinine").click();
  await p.getByTestId("crit-tea-percent").fill("8");
  await p.getByTestId("crit-precision").fill("4");
  await p.getByTestId("crit-source").fill("CLSI EP15-A3 and laboratory policy QA-12");
  await p.getByTestId("crit-save").click();
  await p.getByRole("dialog").waitFor({ state: "detached", timeout: 15000 });
  // The app's content security policy refuses eval, so waits go through locators, never waitForFunction.
  await row.filter({ hasText: "Laboratory value" }).waitFor({ timeout: 15000 });
  check("U1. saved: Creatinine reads Laboratory value ±8% or ±0.2 mg/dL, CV 4%", /±8% or ±0.2 mg\/dL/.test(await row.innerText()) && /CV 4%/.test(await row.innerText()));
  await p.getByTestId("criteria-lock-switch").click();
  await p.getByTestId("criteria-lock-state").filter({ hasText: /^Locked$/ }).waitFor({ timeout: 15000 });
  check("U1. the owner locks the list", (await p.getByTestId("criteria-lock-state").innerText()) === "Locked");
  await p.getByTestId("criteria-search").fill("creat");
  await shot(p, "criteria-light-1280");

  // Dark and phone
  const dk = await openAs(owner, { colorScheme: "dark", viewport: { width: 390, height: 844 } });
  await dk.goto(critUrl, { waitUntil: "networkidle" });
  await dk.getByTestId("criteria-cards").waitFor({ timeout: 20000 });
  await dk.getByTestId("criteria-search").fill("creat");
  check("dark: the page is in dark mode; phone: one card per analyte and no sideways scroll", await dk.evaluate(() => document.documentElement.classList.contains("dark")) && await noSideways(dk));
  await shot(dk, "criteria-dark-390");
  const dkDesk = await openAs(owner, { colorScheme: "dark" });
  await dkDesk.goto(critUrl, { waitUntil: "networkidle" });
  await dkDesk.getByTestId("criteria-table").waitFor({ timeout: 20000 });
  await dkDesk.getByTestId("criteria-search").fill("creat");
  await dkDesk.getByTestId("criteria-edit-Creatinine").click();
  await dkDesk.getByTestId("crit-save").waitFor();
  await shot(dkDesk, "criteria-edit-dark-1280");

  // U2. The editor reads it
  const e = await openAs(editor);
  await e.goto(critUrl, { waitUntil: "networkidle" });
  await e.getByTestId("criteria-table").waitFor({ timeout: 20000 });
  check("U2. an editor reads the list with no Edit and a switch that doesn't work", (await e.getByTestId("criteria-edit-Creatinine").count()) === 0 && await e.getByTestId("criteria-lock-switch").isDisabled());

  // U3. The editor's new study takes the laboratory's locked value
  await e.goto(`${BASE}/labs/${labId}/study/new`, { waitUntil: "networkidle" });
  await e.getByTestId("input-test-name").fill("Creatinine");
  await e.getByTestId("lab-criterion-value").waitFor({ timeout: 20000 });
  await e.getByText(/Active TEa: ±8\.0% or ±0\.2 mg\/dL/).first().waitFor({ timeout: 15000 }).catch(() => {});
  const panel = await e.getByTestId("lab-criterion-panel").innerText();
  check("U3. the form names the laboratory's locked value and the picker holds it", /Laboratory allowable total error for Creatinine: ±8% or ±0.2 mg\/dL/.test(panel) && /locked/.test(panel) && /This study uses it/.test(panel)
    && /Active TEa: ±8\.0% or ±0\.2 mg\/dL/.test(await e.locator("body").innerText()), panel);
  await e.getByTestId("lab-criterion-panel").scrollIntoViewIfNeeded();
  await shot(e, "study-form-locked-light-1280");
  // U3b. Under the lock a test on no analyte of the list is never held to nothing: the editor is told to have it added
  await e.getByTestId("input-test-name").fill("Made-up esoteric test");
  await e.getByTestId("lab-criterion-none").waitFor({ timeout: 20000 });
  check("U3b. a test on no analyte of the list tells the editor to ask an owner or admin to add it", /Ask an owner or admin to add this analyte/.test(await e.getByTestId("lab-criterion-none").innerText()));
  await e.getByTestId("lab-criterion-none").scrollIntoViewIfNeeded();
  await shot(e, "study-form-not-on-list-light-1280");
  const ed = await openAs(editor, { colorScheme: "dark", viewport: { width: 390, height: 844 } });
  await ed.goto(`${BASE}/labs/${labId}/study/new`, { waitUntil: "networkidle" });
  await ed.getByTestId("input-test-name").fill("Creatinine");
  await ed.getByTestId("lab-criterion-panel").filter({ hasText: "for Creatinine" }).waitFor({ timeout: 20000 });
  await ed.getByTestId("lab-criterion-panel").scrollIntoViewIfNeeded();
  check("phone: the study form with the panel has no sideways scroll", await noSideways(ed));
  await shot(ed, "study-form-locked-dark-390");

  // U4. Protocol deviations on the study page
  await e.goto(`${BASE}/labs/${labId}/study/${studyId}/results`, { waitUntil: "networkidle" });
  await e.getByTestId("study-deviation-form").waitFor({ timeout: 20000 });
  await e.getByTestId("deviation-kind").click();
  await e.getByRole("option", { name: "Fewer replicates or runs than the protocol" }).click();
  await e.getByTestId("deviation-done").fill("Two replicates per level instead of three.");
  await e.getByTestId("deviation-why").fill("The third aliquot was lost; the director accepted two.");
  await e.getByTestId("deviation-add").click();
  await e.getByTestId("study-deviations-list").waitFor({ timeout: 15000 });
  const list = await e.getByTestId("study-deviations-list").innerText();
  check("U4. the editor records a deviation and it lists with who", /Fewer replicates or runs than the protocol/.test(list) && /Edie Editor/.test(list) && /Two replicates/.test(list), list);
  await e.getByTestId("study-deviations").scrollIntoViewIfNeeded();
  await shot(e, "deviations-light-1280");
  const dd = await openAs(editor, { colorScheme: "dark", viewport: { width: 390, height: 844 } });
  await dd.goto(`${BASE}/labs/${labId}/study/${studyId}/results`, { waitUntil: "networkidle" });
  await dd.getByTestId("study-deviations-list").waitFor({ timeout: 20000 });
  await dd.getByTestId("study-deviations").scrollIntoViewIfNeeded();
  check("phone: the study page with deviations has no sideways scroll", await noSideways(dd));
  await shot(dd, "deviations-dark-390");
} finally {
  check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
}
console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
