// scripts/verify-veritaqa-core-set-ui.mjs
// Browser receipt for VeritaQA's core quality set in a laboratory (Michael 2026-12-22, Q117 = 1; shared/qualityCoreSet.ts).
// On a made-up lab created before the set existed: Data Entry shows "Add the core set (10 of 10)"; clicking it adds the
// Core quality indicators department; each core row shows its definition with numerator and denominator boxes (a count
// one box); typing 3 of 150 for blood culture contamination shows 2%, and Save All stores it; a numerator above the
// denominator is refused with the server's words; the button is gone once all ten are there; dark mode and 390 px.
// Runs against a LOCAL production build on a scratch DB. Screenshots go to OUT.
//   PW_BASE=http://localhost:5339 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-veritaqa-core-set-ui.mjs
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5339", ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a); } finally { db.close(); } };
const YEAR = new Date().getFullYear();
const email = `qa-core-ui-${Date.now()}@example.com`;
const reg = await (await fetch(`${BASE}/api/auth/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: ["Qa", "Core", "77!"].join("-"), name: "Made-up Owner", hipaa_acknowledged: true }) })).json();
const LAB = (await (await fetch(`${BASE}/api/admin/provision-demo-lab`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, ownerEmail: email, labName: "Made-up Core Set Lab", plan: "hospital" }) })).json()).labId;
const uid = sql("SELECT id FROM users WHERE email = ?", email).id;
sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", uid);
// An existing laboratory: created before the core set existed, so it adds the set with the button.
sql("UPDATE labs SET has_completed_onboarding = 1, clia_number = '22D7790015', time_zone = 'America/New_York', created_at = '2026-12-01T12:00:00.000Z' WHERE id = ?", LAB);
check("setup: a made-up owner and an existing lab", LAB > 0 && !!reg.token);

const browser = await chromium.launch();
const errors = [];
const open = async (opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1500, height: 950 }, colorScheme: opts.colorScheme || "light" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e.message || e).slice(0, 160)));
  await page.goto(`${BASE}/`);
  await page.evaluate(([t, u, l]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem("veritas_active_lab_id", String(l)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); }, [reg.token, reg.user, LAB]);
  await page.goto(`${BASE}/labs/${LAB}/veritabench/pi`, { waitUntil: "domcontentloaded" });
  return page;
};
const toDataEntry = async (page) => {
  const tab = page.locator("button:visible", { hasText: "Data Entry" }).first();
  try { await tab.waitFor({ timeout: 20000 }); await tab.click({ timeout: 15000 }); }
  catch (e) { await page.screenshot({ path: path.join(OUT, "core-set-debug.png") }); console.log("PAGE:", page.url(), (await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 600)); throw e; }
};
const page = await open();
const addBtn = page.locator('[data-testid="qa-add-core-set"]');
await addBtn.waitFor({ timeout: 20000 });
check("a lab with no VeritaQA yet is offered Add the core set (10 of 10) on its setup screen", /Add the core set \(10 of 10\)/.test(await addBtn.innerText()) && (await page.locator('[data-testid="qa-core-set-card"]').count()) === 1, await addBtn.innerText());
await page.screenshot({ path: path.join(OUT, "core-set-offer.png") });
await addBtn.click();
await toDataEntry(page);
await page.getByText("Blood culture contamination").first().waitFor({ timeout: 20000 });
const ids = Object.fromEntries((() => { const db = new Database(process.env.SCRATCH_DB); try { return db.prepare("SELECT core_key, id FROM pi_metrics WHERE lab_id = ? AND core_key IS NOT NULL").all(LAB).map((r) => [r.core_key, r.id]); } finally { db.close(); } })());
check("the click added the ten", Object.keys(ids).length === 10, JSON.stringify(Object.keys(ids)));
check("the button is gone once all ten are there", (await addBtn.count()) === 0);
const def = (await page.locator(`[data-testid="qa-core-def-${ids.bcc_rate}"]`).innerText()).replace(/\s+/g, " ");
check("contamination shows its definition beside its numbers", /Numerator: Blood culture sets counted as contaminated\. Denominator: Blood culture sets collected\./.test(def) && /count in neither the numerator nor the denominator/.test(def), def);
check("a count has one box", (await page.locator(`[data-testid="qa-denominator-${ids.prbc_transfusions}"]`).count()) === 0 && (await page.locator(`[data-testid="qa-numerator-${ids.prbc_transfusions}"]`).count()) === 1);
await page.locator(`[data-testid="qa-numerator-${ids.bcc_rate}"]`).fill("3");
await page.locator(`[data-testid="qa-denominator-${ids.bcc_rate}"]`).fill("150");
check("3 of 150 reads 2%", (await page.locator(`[data-testid="qa-value-${ids.bcc_rate}"]`).innerText()).trim() === "2%");
await page.screenshot({ path: path.join(OUT, "core-set-entry.png") });
await page.getByRole("button", { name: /^Save All/ }).click();
await page.waitForTimeout(1500);
const stored = sql("SELECT numerator, denominator, value FROM pi_entries WHERE metric_id = ? AND year = ?", ids.bcc_rate, YEAR);
check("Save All stores what was counted and the worked-out value", stored?.numerator === 3 && stored?.denominator === 150 && Math.abs(stored?.value - 2) < 1e-9, JSON.stringify(stored));
await page.locator(`[data-testid="qa-numerator-${ids.single_set_rate}"]`).fill("9");
await page.locator(`[data-testid="qa-denominator-${ids.single_set_rate}"]`).fill("5");
await page.getByRole("button", { name: /^Save All/ }).click();
const toast = page.getByText(/numerator can't be larger than the denominator/i).first();
await toast.waitFor({ timeout: 10000 });
check("a numerator above its denominator is refused with the server's words", await toast.isVisible());
await page.screenshot({ path: path.join(OUT, "core-set-refused.png") });

const dark = await open({ colorScheme: "dark" });
await dark.evaluate(() => { localStorage.setItem("theme", "dark"); document.documentElement.classList.add("dark"); });
await toDataEntry(dark);
await dark.getByText("Blood culture contamination").first().waitFor({ timeout: 20000 });
await dark.screenshot({ path: path.join(OUT, "core-set-dark.png") });
check("dark mode shows the core rows", await dark.evaluate(() => document.documentElement.classList.contains("dark")));
const phone = await open({ viewport: { width: 390, height: 844 } });
await toDataEntry(phone);
await phone.getByText("Blood culture contamination").first().waitFor({ timeout: 20000 });
check("no sideways scroll at 390 px (the table scrolls inside its box)", await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
await phone.screenshot({ path: path.join(OUT, "core-set-phone.png") });
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
