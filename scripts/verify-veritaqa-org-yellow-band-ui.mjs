// scripts/verify-veritaqa-org-yellow-band-ui.mjs
// Browser receipt for an organization indicator's yellow (watch) band (Michael 2026-12-22, Q117 = 1; shared/qualityIndicators.ts
// bandOf). On a made-up system of two laboratories: the system's admin makes "Blood culture contamination" with a target of 1% and
// a Watch band to 3% on the New indicator form; a band on the wrong side of the target is refused with the server's words; it is
// turned on in both laboratories; the laboratory's Data Entry reads its target with the band, and 2 of 100 shows the amber dot;
// the report across laboratories reads Watch for 2% and Missed for 6%, with the total 5 of 150 (3.33%) from the sums; dark mode
// and 390 px. Runs against a LOCAL production build on a scratch DB. Screenshots go to OUT.
//   PW_BASE=http://localhost:5339 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-veritaqa-org-yellow-band-ui.mjs
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5339", ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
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
  const email = `qa-yellow-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: ["Qa", "Yel", "77!"].join("-"), name, hipaa_acknowledged: true });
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
const A = await lab("Made-up North Laboratory", "22D7790201");
const B = await lab("Made-up South Laboratory", "22D7790202");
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

try {
  // The form.
  const lead = await openAs(LEADER, A, `/labs/${A}/readiness/quality?org=${ORG}`);
  await lead.getByTestId("system-quality-tab-indicators").click();
  await lead.getByTestId("system-quality-new").click();
  await lead.getByTestId("oq-name").fill("Blood culture contamination");
  await lead.getByTestId("oq-department").fill("Core quality indicators");
  await lead.getByTestId("oq-numerator").fill("Blood culture sets counted as contaminated");
  await lead.getByTestId("oq-denominator").fill("Blood culture sets collected");
  check("the Watch band waits for a target", await lead.getByTestId("oq-yellow").isDisabled());
  await lead.getByTestId("oq-target").fill("1");
  await lead.getByTestId("oq-yellow").fill("0.5");
  await lead.getByTestId("oq-save").click();
  await lead.getByTestId("oq-error").waitFor({ timeout: 15000 });
  check("a band on the wrong side of the target is refused with the server's words", /yellow band must be above the target/i.test(await lead.getByTestId("oq-error").innerText()), await lead.getByTestId("oq-error").innerText());
  await lead.getByTestId("oq-yellow").fill("3");
  await lead.screenshot({ path: path.join(OUT, "org-yellow-form.png") });
  await lead.getByTestId("oq-save").click();
  await lead.getByTestId("system-quality-form").waitFor({ state: "detached", timeout: 15000 });
  const IND = sql("SELECT id FROM org_quality_indicators ORDER BY id DESC LIMIT 1").id;
  check("saved with its band", sql("SELECT target, target_yellow FROM org_quality_indicator_versions WHERE indicator_id = ?", IND).target_yellow === 3);
  check("the indicator list says the band", /Target: At most 1%, Watch to 3%\./.test(await clean(lead.locator("body"))));
  await lead.getByTestId(`system-quality-labs-${IND}`).click();
  await lead.getByTestId(`system-quality-lab-${A}`).check();
  await lead.getByTestId(`system-quality-lab-${B}`).check();
  await lead.getByTestId("system-quality-labs-save").click();
  await lead.getByTestId("system-quality-labs-dialog").waitFor({ state: "detached", timeout: 15000 });
  const mA = sql("SELECT id, benchmark_yellow FROM pi_metrics WHERE org_indicator_id = ? AND lab_id = ?", IND, A), mB = sql("SELECT id FROM pi_metrics WHERE org_indicator_id = ? AND lab_id = ?", IND, B).id;
  check("each laboratory's copy carries the band", mA.benchmark_yellow === 3);

  // The laboratory's Data Entry.
  const page = await openAs(OWNER, A, `/labs/${A}/veritabench/pi`);
  const tab = page.locator("button:visible", { hasText: "Data Entry" }).first();
  await tab.waitFor({ timeout: 20000 });
  await tab.click();
  await page.getByTestId(`qa-numerator-${mA.id}`).waitFor({ timeout: 20000 });
  check("Data Entry shows the target with its band", /Target: At most 1%, Watch to 3%/.test(await clean(page.getByTestId(`qa-org-${mA.id}`))), await clean(page.getByTestId(`qa-org-${mA.id}`)));
  await page.getByTestId(`qa-numerator-${mA.id}`).fill("2");
  await page.getByTestId(`qa-denominator-${mA.id}`).fill("100");
  const dot = page.getByTestId(`qa-numerator-${mA.id}`).locator("xpath=ancestor::tr[1]").locator('span[title="Approaching threshold"]');
  check("2 of 100 shows the amber (Watch) dot", (await dot.count()) === 1 && /150,\s*66,\s*25/.test(await dot.evaluate((el) => getComputedStyle(el).backgroundColor)));
  await page.getByRole("button", { name: /^Save All/ }).click();
  await page.waitForTimeout(1500);
  const saved = sql("SELECT value, target_value, target_yellow FROM pi_entries WHERE metric_id = ? AND year = ? AND month = ?", mA.id, YEAR, MONTH);
  check("saved with the band in force", saved?.value === 2 && saved?.target_value === 1 && saved?.target_yellow === 3, JSON.stringify(saved));
  await page.screenshot({ path: path.join(OUT, "org-yellow-entry.png") });
  await call("POST", `/api/labs/${B}/veritaqa/pi/entries`, { metric_id: mB, year: YEAR, month: MONTH, numerator: 3, denominator: 50 }, OWNER.token, B);

  // The report across laboratories.
  await lead.goto(`${BASE}/labs/${A}/readiness/quality?org=${ORG}`, { waitUntil: "networkidle" });
  const rowA = lead.getByTestId(`system-quality-row-${IND}-${A}`), rowB = lead.getByTestId(`system-quality-row-${IND}-${B}`);
  await rowA.waitFor({ timeout: 20000 });
  check("2% reads Watch, in amber", /2 100 2% At most 1%, Watch to 3% Watch/.test(await clean(rowA)) && /150,\s*66,\s*25|146,\s*64,\s*14/.test(await rowA.locator("td", { hasText: /^Watch/ }).first().evaluate((el) => getComputedStyle(el).color)), await clean(rowA));
  check("6% reads Missed", /3 50 6% At most 1%, Watch to 3% Missed/.test(await clean(rowB)), await clean(rowB));
  check("the total is 5 of 150 from the sums (3.33%), not the average of 2% and 6%", /5 150 3\.33%/.test(await clean(lead.getByTestId(`system-quality-total-${IND}`))), await clean(lead.getByTestId(`system-quality-total-${IND}`)));
  await lead.screenshot({ path: path.join(OUT, "org-yellow-report.png"), fullPage: true });
  const dark = await openAs(LEADER, A, `/labs/${A}/readiness/quality?org=${ORG}`, { colorScheme: "dark" });
  await dark.getByTestId(`system-quality-row-${IND}-${A}`).waitFor({ timeout: 20000 });
  await dark.screenshot({ path: path.join(OUT, "org-yellow-report-dark.png"), fullPage: true });
  check("dark mode shows the report", await dark.evaluate(() => document.documentElement.classList.contains("dark")));
  const phone = await openAs(LEADER, A, `/labs/${A}/readiness/quality?org=${ORG}`, { viewport: { width: 390, height: 844 } });
  await phone.getByTestId(`system-quality-row-${IND}-${A}`).waitFor({ timeout: 20000 });
  check("no sideways scroll at 390 px", await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await phone.screenshot({ path: path.join(OUT, "org-yellow-report-phone.png") });
  check("no page errors", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
