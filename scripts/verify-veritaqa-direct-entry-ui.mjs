// scripts/verify-veritaqa-direct-entry-ui.mjs
// Browser receipt for direct entry on an organization indicator (Lifepoint, Johnson 2026-12-23: labs may enter the percent itself
// when their LIS gives no counts, except blood cultures; Michael option 1; shared/qualityIndicators.ts directEntryAllowed,
// rollPeriod, totalAcross). On a made-up system of two laboratories: the system's admin makes "Troponin in-laboratory turnaround"
// (90%, higher is better) with "Laboratories may enter the value itself" ticked, and "Blood culture contamination" without it; both
// are turned on in both laboratories; on laboratory A's Data Entry the troponin row offers "Enter the percent instead" and the blood
// culture row doesn't; 105 shows the out-of-range words; 92 is saved as the value itself with no counts; laboratory B enters 80 of
// 100; the report reads A "Entered as the value itself.", and the total 86% (average) with "Average of 2 laboratories' values, not a
// total: 1 entered the value itself, 1 entered counts."; dark mode and 390 px. Runs against a LOCAL production build on a scratch
// DB. Screenshots go to OUT.
//   PW_BASE=http://localhost:5351 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-veritaqa-direct-entry-ui.mjs
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5351", ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const withDb = (fn) => { const db = new Database(process.env.SCRATCH_DB); db.pragma("busy_timeout = 8000"); try { return fn(db); } finally { db.close(); } };
const sql = (q, ...a) => withDb((db) => (/^\s*select/i.test(q) ? db.prepare(q).get(...a) : Number(db.prepare(q).run(...a).lastInsertRowid)));
const insert = (table, values) => withDb((db) => {
  const row = { ...values };
  for (const c of db.prepare(`PRAGMA table_info(${table})`).all()) if (c.notnull && c.dflt_value == null && !(c.name in row) && c.name !== "id") row[c.name] = /_at$|date/i.test(c.name) ? new Date().toISOString() : /INT|REAL/.test(c.type) ? 0 : "made-up";
  const keys = Object.keys(row);
  return Number(db.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map((k) => "@" + k).join(",")})`).run(row).lastInsertRowid);
});
const call = async (method, p, body, token, lab) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const stamp = Date.now();
const register = async (tag, name) => {
  const email = `qa-direct-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: ["Qa", "Dir", "77!"].join("-"), name, hipaa_acknowledged: true });
  const id = Number(sql("SELECT id FROM users WHERE email = ?", email).id);
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", id);
  return { email, name, token: r.body.token, id, user: r.body.user };
};
const OWNER = await register("owner", "Made-up Owner"), LEADER = await register("leader", "Made-up Leader");
const lab = async (name, clia) => {
  const id = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: OWNER.email, labName: name, plan: "hospital" })).body.labId;
  sql("UPDATE labs SET has_completed_onboarding = 1, is_demo = 0, clia_number = ?, time_zone = 'America/New_York', subscription_status = 'active', subscription_expires_at = '2099-12-31', created_at = '2026-12-01T12:00:00.000Z' WHERE id = ?", clia, id);
  return id;
};
const A = await lab("Made-up North Laboratory", "22D7790301");
const B = await lab("Made-up South Laboratory", "22D7790302");
const ORG = insert("organizations", { name: "Made-up Health System", billing_owner_user_id: OWNER.id, plan: "enterprise" });
sql("UPDATE labs SET organization_id = ? WHERE id IN (?, ?)", ORG, A, B);
insert("organization_members", { organization_id: ORG, user_id: LEADER.id, org_role: "org_admin", status: "active" });
const now = new Date(), YEAR = now.getFullYear(), MONTH = now.getMonth() + 1;
check("setup: a made-up system of two laboratories", A > 0 && B > 0 && ORG > 0);

const browser = await chromium.launch();
const errors = [];
const openAs = async (who, labId, p, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1440, height: 950 }, colorScheme: opts.colorScheme || "light" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e.message || e).slice(0, 160)));
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, who.token]);
  await page.evaluate(([t, usr, l]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(usr.user || usr)); localStorage.setItem("veritas_active_lab_id", String(l)); localStorage.setItem(`onboarding_dismissed_${(usr.user || usr).id}`, "1"); }, [who.token, me, labId]);
  await page.goto(`${BASE}${p}`, { waitUntil: "networkidle" });
  if (opts.colorScheme === "dark") await page.evaluate(() => { localStorage.setItem("theme", "dark"); document.documentElement.classList.add("dark"); });
  return page;
};
const clean = async (l) => (await l.innerText()).replace(/\s+/g, " ").trim();
const openEntry = async (page, metricId) => {
  const tab = page.locator("button:visible", { hasText: "Data Entry" }).first();
  await tab.waitFor({ timeout: 20000 });
  await tab.click();
  await page.getByTestId(`qa-numerator-${metricId}`).waitFor({ timeout: 20000 });
};

try {
  // The form: the troponin turnaround with direct entry ticked.
  const lead = await openAs(LEADER, A, `/labs/${A}/readiness/quality?org=${ORG}`);
  await lead.getByTestId("system-quality-tab-indicators").click();
  await lead.getByTestId("system-quality-new").click();
  await lead.getByTestId("oq-name").fill("Troponin in-laboratory turnaround");
  await lead.getByTestId("oq-department").fill("Core quality indicators");
  await lead.getByTestId("oq-numerator").fill("Results verified within 30 minutes of receipt in the laboratory");
  await lead.getByTestId("oq-denominator").fill("Results verified");
  await lead.locator("#oq-direction").selectOption("higher_is_better");
  await lead.getByTestId("oq-target").fill("90");
  check("the form offers direct entry for a percent", await lead.getByTestId("oq-direct").isVisible() && /Laboratories may enter the value itself \(the percent\)/.test(await clean(lead.getByTestId("oq-direct-label"))), await clean(lead.getByTestId("oq-direct-label")));
  await lead.getByTestId("oq-direct").check();
  await lead.screenshot({ path: path.join(OUT, "qa-direct-form.png") });
  await lead.getByTestId("oq-save").click();
  await lead.getByTestId("system-quality-form").waitFor({ state: "detached", timeout: 15000 });
  const TROP = sql("SELECT id FROM org_quality_indicators ORDER BY id DESC LIMIT 1").id;
  check("saved with direct entry on", sql("SELECT direct_entry FROM org_quality_indicator_versions WHERE indicator_id = ?", TROP).direct_entry === 1);
  check("the indicator list says so", /Laboratories may enter the value itself\./.test(await clean(lead.locator("body"))));
  const BCC = (await call("POST", "/api/org-quality/indicators", { organizationId: ORG, department: "Core quality indicators", frequency: "monthly", name: "Blood culture contamination", numerator_text: "Sets contaminated", denominator_text: "Sets collected", kind: "percent", target: 1, target_yellow: 3, direction: "lower_is_better" }, LEADER.token)).body.id;
  for (const id of [TROP, BCC]) await call("PUT", `/api/org-quality/indicators/${id}/labs`, { labIds: [A, B] }, LEADER.token);
  const metric = (id, l) => sql("SELECT id FROM pi_metrics WHERE org_indicator_id = ? AND lab_id = ?", id, l).id;
  const mA = metric(TROP, A), mB = metric(TROP, B), bccA = metric(BCC, A);

  // Laboratory A's Data Entry.
  const page = await openAs(OWNER, A, `/labs/${A}/veritabench/pi`);
  await openEntry(page, mA);
  check("the troponin row offers to enter the percent; the blood culture row doesn't", (await page.getByTestId(`qa-mode-direct-${mA}`).count()) === 1 && (await page.getByTestId(`qa-mode-direct-${bccA}`).count()) === 0);
  await page.getByTestId(`qa-mode-direct-${mA}`).click();
  await page.getByTestId(`qa-direct-${mA}`).fill("105");
  check("105 shows the out-of-range words", /A percent can't be more than 100\./.test(await clean(page.getByTestId(`qa-direct-problem-${mA}`))));
  await page.getByTestId(`qa-direct-${mA}`).fill("92");
  check("the row says it is entered as the value itself", /Entered as the value itself, with no counts\./.test(await clean(page.getByTestId(`qa-direct-note-${mA}`))));
  const dot = page.getByTestId(`qa-direct-${mA}`).locator("xpath=ancestor::tr[1]").locator('span[title="Within target"]');
  check("92% against 90% shows the green dot", (await dot.count()) === 1);
  await page.screenshot({ path: path.join(OUT, "qa-direct-entry.png") });
  await page.getByRole("button", { name: /^Save All/ }).click();
  await page.waitForTimeout(1500);
  const saved = sql("SELECT value, numerator, denominator, entry_mode, target_value FROM pi_entries WHERE metric_id = ? AND year = ? AND month = ?", mA, YEAR, MONTH);
  check("saved as entered: 92, mode direct, no counts, target 90 kept", saved?.value === 92 && saved?.entry_mode === "direct" && saved?.numerator == null && saved?.denominator == null && saved?.target_value === 90, JSON.stringify(saved));
  const reread = await openAs(OWNER, A, `/labs/${A}/veritabench/pi`);
  const tab2 = reread.locator("button:visible", { hasText: "Data Entry" }).first();
  await tab2.waitFor({ timeout: 20000 }); await tab2.click();
  await reread.getByTestId(`qa-direct-${mA}`).waitFor({ timeout: 20000 });
  check("reopened, the month shows the entered value, not counts", (await reread.getByTestId(`qa-direct-${mA}`).inputValue()) === "92");
  await call("POST", `/api/labs/${B}/veritaqa/pi/entries`, { metric_id: mB, year: YEAR, month: MONTH, numerator: 80, denominator: 100 }, OWNER.token, B);

  // The report across laboratories.
  await lead.goto(`${BASE}/labs/${A}/readiness/quality?org=${ORG}`, { waitUntil: "networkidle" });
  const rowA = lead.getByTestId(`system-quality-row-${TROP}-${A}`);
  await rowA.waitFor({ timeout: 20000 });
  check("laboratory A reads Met and says it entered the value itself", /92% At least 90% Met/.test(await clean(rowA)) && /Entered as the value itself\./.test(await clean(lead.getByTestId(`system-quality-basis-${TROP}-${A}`))), await clean(rowA));
  const total = await clean(lead.getByTestId(`system-quality-total-${TROP}`));
  check("the total is the average, 86%, and says how it was made",
    /86% \(average\)/.test(total) && /Average of 2 laboratories' values, not a total: 1 entered the value itself, 1 entered counts\./.test(total), total);
  await lead.screenshot({ path: path.join(OUT, "qa-direct-report.png"), fullPage: true });
  const dark = await openAs(OWNER, A, `/labs/${A}/veritabench/pi`, { colorScheme: "dark" });
  const tab3 = dark.locator("button:visible", { hasText: "Data Entry" }).first();
  await tab3.waitFor({ timeout: 20000 }); await tab3.click();
  await dark.getByTestId(`qa-direct-${mA}`).waitFor({ timeout: 20000 });
  await dark.screenshot({ path: path.join(OUT, "qa-direct-entry-dark.png") });
  check("dark mode shows the entry", await dark.evaluate(() => document.documentElement.classList.contains("dark")));
  const phone = await openAs(LEADER, A, `/labs/${A}/readiness/quality?org=${ORG}`, { viewport: { width: 390, height: 844 } });
  await phone.getByTestId(`system-quality-row-${TROP}-${A}`).waitFor({ timeout: 20000 });
  check("no sideways scroll at 390 px", await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await phone.screenshot({ path: path.join(OUT, "qa-direct-report-phone.png") });
  check("no page errors", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
