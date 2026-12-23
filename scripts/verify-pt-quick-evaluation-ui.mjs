// scripts/verify-pt-quick-evaluation-ui.mjs
//
// Browser receipt for the one-click evaluation of an ungraded PT result (Michael 2026-12-23 with Lifepoint: "there is no way to
// easily just say 'acceptable' and move on"; "Sometimes we compare to the referee, see it within range, then just move on";
// client/src/components/veritapt/PtEvaluationForm.tsx QuickAccept, shared/ptInvestigation.ts ptUngradedSettled). On a LOCAL
// production build with a scratch DB, made-up lab, people and PT results only:
//   Q1. an event with an educational challenge says it calls for an investigation, and offers "Acceptable: matches the referee or
//       intended response" beside the full evaluation
//   Q2. one click opens a short confirm (date defaulting to today, an optional note); Record acceptable files the evaluation as
//       Acceptable against the referee results, and the event no longer calls for an investigation
//   Q3. the full form lists the referee results as a choice
//   Q4. dark mode, and the screen at phone width doesn't scroll sideways
// Usage: PW_BASE=http://localhost:5341 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-pt-quick-evaluation-ui.mjs
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");

const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
fs.mkdirSync(OUT, { recursive: true });
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail && !cond ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const withDb = (fn) => { const db = new Database(process.env.SCRATCH_DB); db.pragma("foreign_keys = OFF"); try { return fn(db); } finally { db.close(); } };
const sql = (q, ...a) => withDb((db) => (/^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid));
const pw = ["Pt", "Quick", "77!"].join("-");
const stamp = Date.now();
const register = async (tag, name) => {
  const email = `ptquick-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital' WHERE email = ?", email);
  return { email, name, token: r.body.token, id: sql("SELECT id FROM users WHERE email = ?", email).id };
};

// Made-up owner, lab and results (scratch DB only)
const owner = await register("owner", "Avery Owner");
const A = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: "Alder Creek Lab", plan: "hospital" })).body.labId;
sql("UPDATE labs SET has_completed_onboarding = 1, lab_name = 'Alder Creek Lab', clia_number = ?, is_demo = 0, plan = 'hospital', subscription_status = 'active' WHERE id = ?", `22D${String(stamp).slice(-7)}`, A);
const H = { Authorization: `Bearer ${owner.token}`, "X-Active-Lab-Id": String(A), "Content-Type": "application/json" };
const post = async (p, body) => { const r = await fetch(BASE + p, { method: "POST", headers: H, body: JSON.stringify(body) }); let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j }; };
const prog = (await post(`/api/labs/${A}/pt/enrollments`, { vendor: "API", program_name: "Hematology", pt_category: "Hematology", year_enrolled: 2026 })).body.id;
const rec = async (body) => (await post(`/api/labs/${A}/pt/results`, { enrollment_id: prog, event_id: "2026-H2", event_name: "Hematology H2", event_date: "2026-03-02", ...body })).body;
const cell = await rec({ analyte: "Blood cell identification", pass_fail: "ungraded", ungraded_reason: "educational" });
await rec({ analyte: "Hemoglobin", your_result: 13.9, peer_mean: 14.0, peer_sd: 0.3, acceptable_low: 13.0, acceptable_high: 15.0, pass_fail: "pass" });
check("fixture: a made-up event with an educational challenge", !!cell?.id, JSON.stringify(cell).slice(0, 160));

const browser = await chromium.launch();
const tid = (id) => `[data-testid="${id}"]`;
const text = async (page, s) => (await page.locator(s).first().innerText()).replace(/\s+/g, " ").trim();
const until = async (fn, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await fn()) return true; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 150)); } return false; };
const shot = async (page, name, sel) => { if (sel) await page.locator(sel).first().scrollIntoViewIfNeeded(); await page.waitForTimeout(400); await page.screenshot({ path: path.join(OUT, `ptquick_${name}.png`) }); };
const openAs = async (who, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1440, height: 1000 }, colorScheme: opts.colorScheme || "light" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => check("no page error", false, String(e)));
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, who.token]);
  await page.evaluate(([t, u, l, dark]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u.user || u)); localStorage.setItem("veritas_active_lab_id", String(l)); localStorage.setItem("theme", dark ? "dark" : "light"); localStorage.setItem(`onboarding_dismissed_${(u.user || u).id}`, "1"); }, [who.token, me, A, opts.colorScheme === "dark"]);
  await page.goto(`${BASE}/labs/${A}/veritapt/app`, { waitUntil: "networkidle" });
  if (opts.colorScheme === "dark") await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.waitForSelector(tid("pt-tabs"), { timeout: 30000 });
  await page.click(tid("pt-tab-events"));
  await page.waitForSelector(tid("pt-event-row"));
  await page.locator(tid("pt-event-row"), { hasText: "2026-H2" }).locator("button").first().click();
  await page.waitForSelector(tid("pt-event-dialog"));
  await page.waitForSelector(tid("pt-investigations"));
  return page;
};

// ── Q1. Before ────────────────────────────────────────────────────────────────
let page = await openAs(owner);
check("Q1. the educational challenge calls for an investigation", /calls for an investigation: .*Educational/.test(await text(page, tid("pt-investigation-called"))), await text(page, tid("pt-investigation-called")));
check("Q1. the one-click button sits beside the full evaluation", (await page.locator(tid(`pt-quick-accept-${cell.id}`)).count()) === 1 && (await page.locator(tid(`pt-evaluate-${cell.id}`)).count()) === 1
  && /Acceptable: matches the referee or intended response/.test(await text(page, tid(`pt-quick-accept-${cell.id}`))));
await shot(page, "before", tid(`pt-ungraded-${cell.id}`));

// ── Q3. The full form lists the referee results ───────────────────────────────
await page.click(tid(`pt-evaluate-${cell.id}`));
await page.waitForSelector(tid(`pt-evaluation-form-${cell.id}`));
const opts = await page.locator(`${tid("pt-evaluation-method")} option`).allInnerTexts();
check("Q3. the full form offers the referee results first, and keeps the other methods", opts[1] === "Referee results / the program's intended response" && opts.includes("Peer-group comparison (assayed control + peer statistics)"), opts.join(" | "));
await page.locator(tid(`pt-evaluation-form-${cell.id}`)).getByRole("button", { name: "Cancel" }).click();

// ── Q2. One click ─────────────────────────────────────────────────────────────
await page.click(tid(`pt-quick-accept-${cell.id}`));
await page.waitForSelector(tid(`pt-quick-accept-form-${cell.id}`));
const today = await page.inputValue(tid("pt-quick-accept-date"));
check("Q2. the confirm defaults the date to today and asks nothing else but an optional note", /^\d{4}-\d{2}-\d{2}$/.test(today) && (await page.locator(`${tid(`pt-quick-accept-form-${cell.id}`)} select`).count()) === 0, today);
await shot(page, "confirm", tid(`pt-quick-accept-form-${cell.id}`));
await page.fill(tid("pt-quick-accept-note"), "Matched the program's intended response");
await page.click(tid("pt-quick-accept-save"));
check("Q2. the evaluation is on file: Acceptable, against the referee results", await until(async () => /Evaluation on file/.test(await text(page, tid(`pt-ungraded-${cell.id}`)))
  && /Acceptable, .*Referee results \/ the program's intended response; Within the referee range or matches the intended response\. Matched the program's intended response Recorded by Avery Owner/.test(await text(page, tid("pt-evaluation")))), await text(page, tid(`pt-ungraded-${cell.id}`)).catch(() => ""));
check("Q2. and the event no longer calls for an investigation", await until(async () => /No result of this event calls for an investigation/.test(await text(page, tid("pt-investigation-called")))), await text(page, tid("pt-investigation-called")).catch(() => ""));
check("Q2. the one-click button is gone once the result is evaluated", (await page.locator(tid(`pt-quick-accept-${cell.id}`)).count()) === 0);
const row = sql("SELECT method, conclusion, acceptance_criteria FROM pt_event_evaluations WHERE event_id = ?", cell.id);
check("Q2. stored as the referee method, acceptable", row?.method === "referee" && row?.conclusion === "pass", JSON.stringify(row));
await shot(page, "after", tid("pt-investigations"));
await page.context().close();

// ── Q4. Dark mode and phone width ─────────────────────────────────────────────
page = await openAs(owner, { colorScheme: "dark" });
await shot(page, "after_dark", tid(`pt-ungraded-${cell.id}`));
check("Q4. dark mode renders the evaluation", /Evaluation on file/.test(await text(page, tid(`pt-ungraded-${cell.id}`))));
await page.context().close();
page = await openAs(owner, { viewport: { width: 390, height: 844 } });
const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
check("Q4. at 390 px the screen doesn't scroll sideways", !wide);
await shot(page, "after_390", tid(`pt-ungraded-${cell.id}`));
await browser.close();

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
