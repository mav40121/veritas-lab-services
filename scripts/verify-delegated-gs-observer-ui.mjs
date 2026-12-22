// scripts/verify-delegated-gs-observer-ui.mjs
// Browser receipt for REQ-201 (Redington, Michael Q97 = 1, 2026-12-21): a general supervisor whose active Letter of
// Delegation covers competency is offered as the Element 1 and 4 observer on a high complexity method, marked "GS,
// delegated", is not offered on a moderate one, saves, and signs what they watched as themselves. A general supervisor
// with no letter is offered nowhere. A method that also runs a moderate test (Michael Q98 = 1) doesn't offer them, and says
// why under the field. Runs against a LOCAL production build on a scratch DB with made-up people. Usage:
//   PW_BASE=http://localhost:5198 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-delegated-gs-observer-ui.mjs
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5198", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  try { return await r.json(); } catch { return {}; }
};
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

const PASSWORD = ["Zq", "gs", "7x!Lab"].join("-");
const email = `gs-observer-${Date.now()}@example.com`;
const owner = await call("POST", "/api/auth/register", { email, password: PASSWORD, name: "Jordan Ellis", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Delegated Observer Lab", plan: "hospital" })).labId;
const L = `/api/labs/${labId}`;
await call("POST", `${L}/staff/lab`, { labName: "Delegated Observer Lab", cliaNumber: "11D7654377", accreditationBody: "CLIA_ONLY", complexity: "high" }, owner.token);
const mapId = (await call("POST", `${L}/veritamap/maps`, { name: "Core" }, owner.token)).id;
await call("POST", `/api/admin/veritamap/seed-map?secret=${ADMIN}`, { mapId, defaultActive: 1, instruments: [
  { name: "XN-1000", category: "Hematology", tests: [{ analyte: "Manual Smear Review", specialty: "Hematology", complexity: "HIGH", active: 1 }] },
  { name: "Mini i-Sed", category: "Hematology", tests: [{ analyte: "Sed Rate", specialty: "Hematology", complexity: "MODERATE", active: 1 }] },
  { name: "DxH 900", category: "Hematology", tests: [{ analyte: "Hemoglobin", specialty: "Hematology", complexity: "MODERATE", active: 1 }, { analyte: "Body Fluid Differential", specialty: "Hematology", complexity: "HIGH", active: 1 }] },
] });
const mk = async (body) => (await call("POST", `${L}/staff/employees`, body, owner.token)).id;
const tech = await mk({ lastName: "Reyes", firstName: "Ana", highestComplexity: "H", performsTesting: true, hireDate: "2020-01-06" });
await mk({ lastName: "Tate", firstName: "Casey", highestComplexity: "H", roles: [{ role: "TS", specialtyNumber: 8 }] });
const gs = await mk({ lastName: "Ellis", firstName: "Jordan", highestComplexity: "H", roles: [{ role: "GS" }] });
await mk({ lastName: "Moss", firstName: "Riley", highestComplexity: "H", roles: [{ role: "GS" }] });
const sdb = new Database(process.env.SCRATCH_DB);
const idOf = (name) => sdb.prepare("SELECT id FROM veritamap_instruments WHERE map_id = ? AND instrument_name = ?").get(mapId, name).id;
// The lab's own day (its CLIA, 11D, is in Georgia: Eastern): the UTC date is already tomorrow after about 7 PM Eastern.
const XN = idOf("XN-1000"), SED = idOf("Mini i-Sed"), DXH = idOf("DxH 900"), now = new Date().toISOString(), today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
for (const i of [XN, SED, DXH]) sdb.prepare("INSERT INTO staff_employee_instruments (employee_id, instrument_id, created_at) VALUES (?, ?, ?)").run(tech, i, now);
sdb.prepare("INSERT INTO director_delegations (lab_id, delegate_staff_employee_id, delegate_name, position, complexity_scope, responsibilities_json, status, created_at, updated_at) VALUES (?, ?, 'Jordan Ellis', 'general_supervisor', 'high', ?, 'active', ?, ?)")
  .run(labId, gs, JSON.stringify({ gs_orientation_training: true }), now, now);
const uid = sdb.prepare("SELECT id FROM users WHERE email = ?").get(email).id;
sdb.prepare("UPDATE staff_employees SET login_user_id = ? WHERE id = ?").run(uid, gs);
sdb.prepare("UPDATE users SET has_completed_onboarding = 1 WHERE id = ?").run(uid);
sdb.prepare("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?").run(labId);
sdb.close();

const browser = await chromium.launch();
const open = async (opts) => {
  const page = await browser.newPage(opts);
  await page.goto(`${BASE}/`);
  await page.evaluate(([t, u]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); }, [owner.token, owner.user]);
  await page.goto(`${BASE}/labs/${labId}/veritacomp-app/employee/${tech}`, { waitUntil: "networkidle" });
  return page;
};
const page = await open({ viewport: { width: 1400, height: 1100 } });
const el = (n) => page.locator(`[data-testid="element-${n}-observerInitials"]`);
const optionsOf = async (n) => {
  await el(n).waitFor({ timeout: 20000 });
  await el(n).click();
  await page.locator('[role="listbox"]').waitFor({ timeout: 5000 });
  await page.waitForTimeout(400);
  return (await page.locator('[role="option"]').allInnerTexts()).join(" | ");
};
const pickMethod = async (name) => { await page.getByRole("button", { name: new RegExp(name) }).first().click(); await page.waitForTimeout(300); };

// 1. A moderate method: no general supervisor, delegated or not.
await pickMethod("Mini i-Sed");
const moderate = await optionsOf(1);
check("moderate method: the label names LD, TC and TS", (await page.getByText("Observer (LD / TC / TS)", { exact: true }).count()) === 2);
check("moderate method: the technical supervisor only", /CT : Tate, Casey \(TS\)/.test(moderate) && !/Ellis|Moss/.test(moderate), moderate);
await page.keyboard.press("Escape");

// 1b. A method that also runs moderate tests: no delegated general supervisor, and the note says why.
await pickMethod("DxH 900");
const mixed = await optionsOf(1);
check("mixed method: the label names LD, TC and TS", (await page.getByText("Observer (LD / TC / TS)", { exact: true }).count()) === 2);
check("mixed method: the technical supervisor only", /CT : Tate, Casey \(TS\)/.test(mixed) && !/Ellis|Moss/.test(mixed), mixed);
await page.keyboard.press("Escape");
const note = page.locator('[data-testid="element-1-gs-mixed-note"]');
check("mixed method: the note under Elements 1 and 4 says it also runs moderate tests",
  (await page.locator('[data-testid$="-gs-mixed-note"]').count()) === 2 && /also runs moderate complexity tests/.test(await note.innerText()), await note.innerText().catch(() => ""));
await note.scrollIntoViewIfNeeded();
await page.screenshot({ path: path.join(OUT, "delegated-gs-mixed.png") });

// 2. The high complexity method: the delegated general supervisor, marked, and not the one with no letter.
await pickMethod("XN-1000");
const high = await optionsOf(1);
await page.screenshot({ path: path.join(OUT, "delegated-gs-picklist.png") });
check("high complexity method: the delegated general supervisor is offered and marked", /JE : Ellis, Jordan \(GS, delegated\)/.test(high) && /CT : Tate, Casey \(TS\)/.test(high), high);
check("high complexity method: the label adds GS, and no mixed-method note", (await page.getByText("Observer (LD / TC / TS / GS)", { exact: true }).count()) === 2 && (await page.locator('[data-testid$="-gs-mixed-note"]').count()) === 0);
check("a general supervisor with no letter isn't offered", !/Moss/.test(high), high);
await page.getByRole("option", { name: /JE : Ellis, Jordan/ }).click();
await page.locator('[data-testid="element-1-specimenId"]').fill("S-100");
await optionsOf(4);
await page.getByRole("option", { name: /JE : Ellis, Jordan/ }).click();
await page.locator('[data-testid="save-test-system"]').click();

// 3. They sign what they watched, on the same page, as themselves.
const box = page.locator('[data-testid="observations-to-sign"]');
await box.waitFor({ timeout: 20000 });
check("both observations wait for their signature", /2 waiting/.test(await box.innerText()), (await box.innerText()).replace(/\s+/g, " ").slice(0, 160));
await page.locator('[data-testid="observations-tick-all"]').check();
for (let i = 0; i < 2; i++) {
  await page.locator('[data-testid="observation-date"]').nth(i).fill(today);
  await page.locator('[data-testid="observation-pass"]').nth(i).click();
}
await page.locator('[data-testid="observations-sign-name"]').fill("Jordan Ellis");
await page.locator('[data-testid="observations-sign-password"]').fill(PASSWORD);
await box.scrollIntoViewIfNeeded();
await page.screenshot({ path: path.join(OUT, "delegated-gs-signing.png") });
await page.locator('[data-testid="observations-sign"]').click();
await box.waitFor({ state: "detached", timeout: 20000 }).catch(() => {});
const view = await call("GET", `${L}/competency/employee/${tech}`, undefined, owner.token);
const els = ((view.testSystems || []).find((t) => t.instrumentId === XN) || {}).elements || [];
const signed = [1, 4].map((n) => els.find((e) => e.num === n)?.observer?.signed);
check("both are signed by the general supervisor, role GS", signed.every((s) => s?.name === "Jordan Ellis" && s?.role === "GS"), JSON.stringify(signed.map((s) => s && [s.name, s.role, s.result])));

// 4. Dark, and a phone width: the marked name fits.
const dark = await open({ viewport: { width: 1400, height: 1100 }, colorScheme: "dark" });
await dark.getByRole("button", { name: /XN-1000/ }).first().click();
await dark.locator('[data-testid="element-1-observerInitials"]').waitFor({ timeout: 20000 });
check("dark mode shows the delegated observer", /JE : Ellis, Jordan \(GS, delegated\)/.test(await dark.locator('[data-testid="element-1-observerInitials"]').innerText()) && await dark.evaluate(() => document.documentElement.classList.contains("dark")));
await dark.locator('[data-testid="element-1-observerInitials"]').scrollIntoViewIfNeeded();
await dark.screenshot({ path: path.join(OUT, "delegated-gs-saved-dark.png") });
const phone = await open({ viewport: { width: 390, height: 844 } });
await phone.getByRole("button", { name: /XN-1000/ }).first().click();
await phone.locator('[data-testid="element-1-observerInitials"]').scrollIntoViewIfNeeded();
check("no sideways scroll at 390 px", await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
await phone.screenshot({ path: path.join(OUT, "delegated-gs-phone.png") });
await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
