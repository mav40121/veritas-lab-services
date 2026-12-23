// scripts/verify-position-descriptions-clia-ui.mjs
// Browser receipt for VeritaStaff position descriptions starting from the CLIA text (Michael 2026-12-23: "prepopulate these with
// the clia definitions, but give the labs the ability to edit"; shared/cliaPositionDescriptions.ts). On the VeritaStaff page the
// Position Descriptions card shows "CLIA text, not saved" on every role; opening the laboratory director fills the form with the
// CLIA text and a note saying it isn't adopted yet; an edit and Save make it the lab's ("On file"), and a reload shows the saved
// text. Dark mode and a 390 px phone width render the same form. Runs against a LOCAL production build on a scratch DB with a
// made-up lab and person. Usage:
//   PW_BASE=http://localhost:5352 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-position-descriptions-clia-ui.mjs
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5352", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
const call = async (method, p, body, token, labId) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(labId ? { "X-Active-Lab-Id": String(labId) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  try { return await r.json(); } catch { return {}; }
};
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

const email = `pd-clia-${Date.now()}@example.com`;
const owner = await call("POST", "/api/auth/register", { email, password: ["Zq", "pdc", "7x!Lab"].join("-"), name: "Riley Moss", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Position Text Lab", plan: "hospital" })).labId;
await call("POST", `/api/labs/${labId}/staff/lab`, { labName: "Position Text Lab", cliaNumber: "11D7654377", accreditationBody: "CLIA_ONLY", complexity: "high" }, owner.token, labId);
const sdb = new Database(process.env.SCRATCH_DB);
const uid = sdb.prepare("SELECT id FROM users WHERE email = ?").get(email).id;
sdb.prepare("UPDATE users SET has_completed_onboarding = 1 WHERE id = ?").run(uid);
sdb.prepare("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?").run(labId);
sdb.close();
check("fixture: a made-up lab with VeritaStaff set up", !!labId);

const browser = await chromium.launch();
const errors = [];
const open = async (opts, dark = false) => {
  const page = await browser.newPage(opts);
  page.on("pageerror", (e) => errors.push(String(e.message || e).slice(0, 160)));
  await page.goto(`${BASE}/`);
  await page.evaluate(([t, u, d]) => {
    localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1");
    if (d) localStorage.setItem("theme", "dark");
  }, [owner.token, owner.user, dark]);
  await page.goto(`${BASE}/labs/${labId}/veritastaff-app`, { waitUntil: "domcontentloaded" });
  if (dark) await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.getByText("Position Descriptions").first().waitFor({ timeout: 25000 });
  return page;
};

const page = await open({ viewport: { width: 1300, height: 1000 } });
await page.locator('[data-testid="pd-badge-clia-LD"]').waitFor({ timeout: 20000 });
const badges = await page.locator('[data-testid^="pd-badge-clia-"]').count();
check("every role reads 'CLIA text, not saved'", badges === 6, `${badges}`);
await page.getByText("Lab Director", { exact: true }).first().click();
const desc = page.locator('[data-testid="pd-description-LD"]');
await desc.waitFor({ timeout: 10000 });
const text = await desc.inputValue();
const note = (await page.locator('[data-testid="pd-clia-note-LD"]').innerText()).replace(/\s+/g, " ").trim();
check("the director's form opens with the CLIA text", /^From CLIA, 42 CFR Part 493 Subpart M, high complexity testing/.test(text) && text.includes("§ 493.1445 Standard; Laboratory director responsibilities.") && text.includes("§ 493.1443 Standard; Laboratory director qualifications."), text.slice(0, 120));
check("the note says it is the CLIA text, not adopted yet, and why the high text", /^CLIA text \(42 CFR §493\.1445 and §493\.1443, eCFR December 21, 2026\), not yet adopted by this laboratory\./.test(note) && /no VeritaMap® tests yet/.test(note), note);
check("the title starts as the role", (await page.locator('[data-testid="pd-form-LD"] input').first().inputValue()) === "Laboratory Director");
await page.screenshot({ path: path.join(OUT, "pd-clia-open.png"), fullPage: false });
const edited = text.replace("From CLIA", "Adopted by Position Text Lab from CLIA");
await desc.fill(edited);
await page.locator('[data-testid="pd-save-LD"]').click();
await page.getByText("Position description saved").first().waitFor({ timeout: 15000 });
await page.waitForTimeout(800);
check("after Save the director reads On file", (await page.locator('[data-testid="pd-badge-clia-LD"]').count()) === 0 && (await page.getByText("On file").count()) >= 1);
check("the other five still read CLIA text, not saved", (await page.locator('[data-testid^="pd-badge-clia-"]').count()) === 5);
await page.screenshot({ path: path.join(OUT, "pd-clia-saved.png"), fullPage: false });
const saved = await call("GET", `/api/labs/${labId}/staff/position-descriptions`, undefined, owner.token, labId);
const ld = (Array.isArray(saved) ? saved : []).find((x) => x.role === "LD");
check("the server holds the edited text as the lab's", ld?.description === edited && ld?.title === "Laboratory Director");
await page.reload({ waitUntil: "domcontentloaded" });
await page.getByText("Position Descriptions").first().waitFor({ timeout: 25000 });
await page.getByText("Lab Director", { exact: true }).first().click();
await page.locator('[data-testid="pd-description-LD"]').waitFor({ timeout: 10000 });
await page.waitForFunction((want) => document.querySelector('[data-testid="pd-description-LD"]')?.value === want, edited, { timeout: 15000 }).catch(() => {});
check("after a reload the form shows the saved text and no CLIA note (opened before the read landed)", (await page.locator('[data-testid="pd-description-LD"]').inputValue()) === edited && (await page.locator('[data-testid="pd-clia-note-LD"]').count()) === 0);
await page.close();

const darkPage = await open({ viewport: { width: 1300, height: 1000 } }, true);
await darkPage.getByText("Technical Supervisor (high complexity)").first().click();
await darkPage.locator('[data-testid="pd-description-TS"]').waitFor({ timeout: 10000 });
check("dark mode: the TS form opens with §493.1451", (await darkPage.locator('[data-testid="pd-description-TS"]').inputValue()).includes("§ 493.1451"));
await darkPage.screenshot({ path: path.join(OUT, "pd-clia-dark.png"), fullPage: false });
await darkPage.close();

const phone = await open({ viewport: { width: 390, height: 844 } });
await phone.getByText("Testing Personnel", { exact: true }).first().click();
await phone.locator('[data-testid="pd-description-TP"]').waitFor({ timeout: 10000 });
const box = await phone.locator('[data-testid="pd-description-TP"]').boundingBox();
check("390 px: the TP form fits the screen", !!box && box.width <= 390 && box.x >= 0, JSON.stringify(box));
await phone.screenshot({ path: path.join(OUT, "pd-clia-390.png"), fullPage: false });
await phone.close();

check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
