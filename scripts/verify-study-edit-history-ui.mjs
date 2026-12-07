// scripts/verify-study-edit-history-ui.mjs
//
// Browser receipt (Gate 3 step 8) for B33: a VeritaCheck study's change history on its page, and the semi-quantitative limit on the
// laboratory's acceptance criteria. On a LOCAL server with a scratch database and made-up people, lab and studies (it registers
// people and provisions a lab, so it refuses any other host):
//   U1. the study page's Change history lists the editor's save as one entry with each change under it (row and column, before
//       and after, who)
//   U2. a study saved before the release says "Edits before <date> were not recorded one by one."
//   U3. Acceptance criteria shows a Semi-quantitative column preloaded at 80% within ±1 grade (VeritaCheck® default); the owner sets
//       Glucose to 85% through the edit dialog and locks the list
//   U4. the editor's new semi-quantitative Glucose study takes the laboratory's locked 85% (panel and pass threshold)
//   plus dark mode and a phone width (no sideways scroll). Screenshots go to OUT. Run (from the repo):
//   PW_BASE=http://127.0.0.1:<port> SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-study-edit-history-ui.mjs
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://127.0.0.1:5433", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";
const SHOTS = process.env.OUT || ".";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required: this check adds a made-up seat directly to a scratch database.");
mkdirSync(SHOTS, { recursive: true });
const PW = ["Hist", "ui", "33!"].join("-");
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not JSON */ }
  return { s: r.status, j };
};
const scratch = (fn) => { const d = new Database(process.env.SCRATCH_DB); try { return fn(d); } finally { d.close(); } };
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `b33-${name}.png`), fullPage: false, animations: "disabled" });

// ── A made-up lab ────────────────────────────────────────────────────────────
const stamp = Date.now();
const emailOf = (tag) => `b33-${tag}-${stamp}@example.test`;
const reg = async (tag, name) => ({ ...(await call("POST", "/api/auth/register", { email: emailOf(tag), password: PW, name, hipaa_acknowledged: true })).j, email: emailOf(tag) });
const owner = await reg("owner", "Made Up Director"), editor = await reg("editor", "Edie Editor");
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: "Made-up History UI Lab", plan: "hospital" })).j.labId;
const L = `/api/labs/${labId}`;
const now = new Date().toISOString();
scratch((d) => {
  const uid = (tag) => d.prepare("SELECT id FROM users WHERE email = ?").get(emailOf(tag)).id;
  d.prepare(`INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', '{}', 'active', 1, ?, ?, ?)`).run(labId, uid("editor"), now, now, now);
  d.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type) VALUES (?, ?, ?, ?, ?, 'active', '{"mode":"edit_all"}', ?, ?, 'active')`)
    .run(uid("owner"), emailOf("editor"), uid("editor"), now, now, `b33-editor-${stamp}`, labId);
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, lab_id = ? WHERE email IN (?, ?)").run(labId, emailOf("owner"), emailOf("editor"));
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, is_demo = 0, clia_number = ? WHERE id = ?").run(`99D${String(stamp).slice(-7)}`, labId);
});
const relog = async (u) => { scratch((d) => d.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = (SELECT id FROM users WHERE email = ?)").run(u.email)); u.token = (await call("POST", "/api/auth/login", { email: u.email, password: PW })).j.token; };
await relog(owner); await relog(editor);
const AN = "Made-up Analyzer";
const grid = (vals, extra = () => ({})) => JSON.stringify([[0.8, vals[0]], [2.0, vals[1]], [6.0, vals[2]]].map(([e, v], i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [AN]: v }, ...extra(i) })));
const body = (o = {}) => ({
  testName: "Creatinine", instrument: AN, analyst: "Made Up", date: "2026-11-30", studyType: "cal_ver", instruments: JSON.stringify([AN]),
  cliaAllowableError: 0.1, teaIsPercentage: 1, teaUnit: "%", cliaAbsoluteFloor: 0.2, cliaAbsoluteUnit: "mg/dL", cliaPresetLabel: "Creatinine (±10% or ±0.2 mg/dL)",
  dataPoints: grid([0.85, 2.18, 6.3]), status: "draft", createdAt: now, ...o,
});
const studyId = (await call("POST", `${L}/studies`, body(), editor.token)).j.id;
const put = await call("PUT", `${L}/studies/${studyId}`, body({ analyst: "Made Up Two", date: "2026-12-01", dataPoints: grid([0.85, 2.25, 6.3], (i) => (i === 2 ? { excluded: true, exclusion_reason: "Made-up: short sample" } : {})) }), editor.token);
const amr = await call("POST", `${L}/studies/${studyId}/amr`, { amr_low: 0.5, amr_high: 7, amr_units: "mg/dL" }, editor.token);
const oldId = (await call("POST", `${L}/studies`, body({ testName: "Made-up Sodium" }), owner.token)).j.id;
scratch((d) => d.prepare("UPDATE studies SET edits_listed_from = '2026-12-01T15:00:00.000Z' WHERE id = ?").run(oldId));
check("setup: a made-up lab, an editor, a study the editor edited twice, and a study saved before the release", !!labId && !!studyId && put.s === 200 && amr.s === 200 && !!oldId, `${put.s} ${amr.s}`);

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
const isDark = (page) => page.evaluate(() => document.documentElement.classList.contains("dark"));
const studyUrl = (id) => `${BASE}/labs/${labId}/study/${id}/results`;
const critUrl = `${BASE}/labs/${labId}/veritacheck/acceptance-criteria`;

try {
  // U1. The study page's change history
  const o = await openAs(owner);
  await o.goto(studyUrl(studyId), { waitUntil: "networkidle" });
  const hist = o.getByTestId("study-history");
  await hist.getByTestId("study-history-list").waitFor({ timeout: 30000 });
  const text = await hist.innerText();
  const tables = await hist.getByTestId("study-history-changes").count();
  check("U1. Change history: the editor's save is one entry with each change under it, before and after, and who",
    /Edited before signing: 5 changes/.test(text) && /Edited before signing: 3 changes/.test(text) && /Row 2, Made-up Analyzer\s+2\.18\s+2\.25/.test(text)
      && /Row 3, Excluded\s+\(blank\)\s+Yes/.test(text) && /Analyst\s+Made Up\s+Made Up Two/.test(text) && /AMR high\s+\(blank\)\s+7/.test(text) && /Edie Editor/.test(text) && tables === 2, text.slice(0, 900));
  check("U1. the intro says the PDF prints the same list, and a study made now has no pre-release sentence", /The study's PDF prints the same list/.test(text) && (await o.getByTestId("study-history-not-listed").count()) === 0);
  await hist.scrollIntoViewIfNeeded();
  await shot(o, "history-light-1280");
  const od = await openAs(owner, { colorScheme: "dark" });
  await od.goto(studyUrl(studyId), { waitUntil: "networkidle" });
  await od.getByTestId("study-history-list").waitFor({ timeout: 30000 });
  await od.getByTestId("study-history").scrollIntoViewIfNeeded();
  check("dark: the study page is in dark mode", await isDark(od));
  await shot(od, "history-dark-1280");
  const op = await openAs(editor, { colorScheme: "dark", viewport: { width: 390, height: 844 } });
  await op.goto(studyUrl(studyId), { waitUntil: "networkidle" });
  await op.getByTestId("study-history-list").waitFor({ timeout: 30000 });
  await op.getByTestId("study-history").scrollIntoViewIfNeeded();
  check("phone: the history has no sideways scroll", await noSideways(op));
  await shot(op, "history-dark-390");

  // U2. A study saved before the release
  await o.goto(studyUrl(oldId), { waitUntil: "networkidle" });
  await o.getByTestId("study-history-not-listed").waitFor({ timeout: 30000 });
  check("U2. a study saved before the release says edits before it were not recorded one by one", (await o.getByTestId("study-history-not-listed").innerText()).trim() === "Edits before 2026-12-01 were not recorded one by one.");
  await o.getByTestId("study-history").scrollIntoViewIfNeeded();
  await shot(o, "history-prerelease-light-1280");

  // U3. The acceptance criteria list: Semi-quantitative, preloaded
  await o.goto(critUrl, { waitUntil: "networkidle" });
  await o.getByTestId("criteria-table").waitFor({ timeout: 30000 });
  await o.getByTestId("criteria-search").fill("glucose");
  const row = o.getByTestId("criteria-row-Glucose");
  check("U3. Glucose reads 80% within ±1 grade, VeritaCheck® default, in the Semi-quantitative column",
    /80% within ±1 grade/.test(await row.getByTestId("criteria-semiquant").innerText()) && /VeritaCheck® default/.test(await row.getByTestId("criteria-semiquant").innerText()), await row.innerText());
  await o.getByTestId("criteria-edit-Glucose").click();
  await o.getByTestId("crit-semiquant").fill("85");
  await o.getByTestId("crit-save").click();
  await o.getByRole("dialog").waitFor({ state: "detached", timeout: 15000 });
  await row.filter({ hasText: "Laboratory value" }).waitFor({ timeout: 15000 });
  check("U3. the owner sets Glucose to 85%: it reads 85% within ±1 grade, Laboratory value", /85% within ±1 grade/.test(await row.getByTestId("criteria-semiquant").innerText()) && !/default/.test(await row.getByTestId("criteria-semiquant").innerText()));
  await o.getByTestId("criteria-lock-switch").click();
  await o.getByTestId("criteria-lock-state").filter({ hasText: /^Locked$/ }).waitFor({ timeout: 15000 });
  await o.getByTestId("criteria-search").fill("");
  await o.getByTestId("criteria-search").fill("o");
  await shot(o, "criteria-light-1280");
  const cd = await openAs(owner, { colorScheme: "dark" });
  await cd.goto(critUrl, { waitUntil: "networkidle" });
  await cd.getByTestId("criteria-table").waitFor({ timeout: 30000 });
  await cd.getByTestId("criteria-search").fill("o");
  check("dark: the criteria page is in dark mode", await isDark(cd));
  await shot(cd, "criteria-dark-1280");
  await cd.getByTestId("criteria-search").fill("glucose");
  await cd.getByTestId("criteria-edit-Glucose").click();
  await cd.getByTestId("crit-semiquant").scrollIntoViewIfNeeded();
  await shot(cd, "criteria-edit-dark-1280");
  const cp = await openAs(owner, { colorScheme: "dark", viewport: { width: 390, height: 844 } });
  await cp.goto(critUrl, { waitUntil: "networkidle" });
  await cp.getByTestId("criteria-cards").waitFor({ timeout: 30000 });
  await cp.getByTestId("criteria-search").fill("glucose");
  check("phone: the card shows Semi-quantitative and the page has no sideways scroll", /Semi-quantitative\s+85% within ±1 grade/.test(await cp.getByTestId("criteria-cards").innerText()) && await noSideways(cp));
  await shot(cp, "criteria-dark-390");

  // U4. The editor's new semi-quantitative study takes the laboratory's locked value
  const e = await openAs(editor);
  await e.goto(`${BASE}/labs/${labId}/study/new`, { waitUntil: "networkidle" });
  await e.getByTestId("select-study-type").click();
  await e.getByRole("option", { name: /^Method Comparison: Multi-Instrument Correlation/ }).click();
  await e.getByTestId("select-assay-type").click();
  await e.getByRole("option", { name: "Semi-Quantitative (ordinal grades)" }).click();
  await e.getByTestId("input-test-name").fill("Glucose");
  await e.getByTestId("lab-criterion-panel").filter({ hasText: "for Glucose" }).waitFor({ timeout: 30000 });
  await e.getByTestId("select-semi-pass-threshold").filter({ hasText: "85%" }).waitFor({ timeout: 15000 }).catch(() => {});
  const panel = await e.getByTestId("lab-criterion-panel").innerText();
  check("U4. the form names the laboratory's locked 85% within ±1 grade and the pass threshold holds it",
    /Laboratory semi-quantitative agreement limit for Glucose: 85% within ±1 grade/.test(panel) && /locked/.test(panel) && /This study uses it/.test(panel)
      && /85% \(laboratory\)/.test(await e.getByTestId("select-semi-pass-threshold").innerText()), panel);
  await e.getByTestId("lab-criterion-panel").scrollIntoViewIfNeeded();
  await shot(e, "study-form-semiquant-light-1280");
} finally {
  check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
}
console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
