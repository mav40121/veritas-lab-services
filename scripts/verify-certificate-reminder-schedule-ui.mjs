// scripts/verify-certificate-reminder-schedule-ui.mjs
// Browser receipt for the organization's certificate reminder schedule (Michael 2026-12-23, option 1;
// client/src/components/CertificateReminderScheduleCard.tsx, client/src/pages/VeritaLabAppPage.tsx). A made-up organization:
// J is its organization admin and owns lab North; K owns lab East; L is an admin of East only. In Account settings J sees
// "Certificate reminder schedule", "System-wide: applies to all 2 Receipt Health labs" and the standard schedule; J ticks
// 60 days, unticks 9 months and saves; the card and North's waiting reminders follow; VeritaLab says whose schedule applies;
// L sees no card. Light, dark and 390 px.
// Runs against a LOCAL production build on a scratch DB with made-up people. Usage:
//   PW_BASE=http://localhost:5198 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-certificate-reminder-schedule-ui.mjs
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5198", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
const call = async (method, p, body, token, labId) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(labId ? { "X-Active-Lab-Id": String(labId) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  try { return { status: r.status, body: await r.json() }; } catch { return { status: r.status, body: {} }; }
};
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const PW = ["Zq", "certrem", "7x!Lab"].join("-");
const stamp = Date.now();
const reg = async (tag, name) => (await call("POST", "/api/auth/register", { email: `certrem-${tag}-${stamp}@example.com`, password: PW, name, hipaa_acknowledged: true })).body;
const J = await reg("j", "Jordan Hale"), K = await reg("k", "Kerry Stone"), L = await reg("l", "Lee Marsh");
const prov = async (email, labName) => (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName, plan: "hospital" })).body?.labId;
const north = await prov(J.user.email, "Receipt North Lab"), east = await prov(K.user.email, "Receipt East Lab");
const sdb = new Database(process.env.SCRATCH_DB);
const orgId = Number(sdb.prepare("INSERT INTO organizations (name, billing_owner_user_id, plan, created_at, updated_at) VALUES ('Receipt Health', ?, 'enterprise', datetime('now'), datetime('now'))").run(K.user.id).lastInsertRowid);
sdb.prepare(`UPDATE labs SET organization_id = ?, has_completed_onboarding = 1 WHERE id IN (${north}, ${east})`).run(orgId);
sdb.prepare(`UPDATE users SET has_completed_onboarding = 1 WHERE id IN (${[J.user.id, K.user.id, L.user.id].join(",")})`).run();
sdb.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, created_at, updated_at) VALUES (?, ?, 'admin', 'active', datetime('now'), datetime('now'))").run(east, L.user.id);
sdb.close();
await call("POST", "/api/admin/organizations/members", { secret: ADMIN, organizationId: orgId, userId: J.user.id, orgRole: "org_admin" });
const exp = new Date(Date.now() + 400 * 86400000).toISOString().slice(0, 10);
const cert = (await call("POST", `/api/labs/${north}/veritalab/certificates`, { cert_name: "State Laboratory License", cert_type: "state_license", expiration_date: exp }, J.token)).body;
check("fixture: one organization, two labs, a certificate in North", !!north && !!east && orgId > 0 && !!cert?.id, JSON.stringify({ north, east, orgId, cert: cert?.id }));

const browser = await chromium.launch();
const errors = [];
const open = async (who, url, opts, scheme) => {
  const ctx = await browser.newContext({ ...opts, colorScheme: scheme || "light" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e.message || e).slice(0, 160)));
  await page.goto(`${BASE}/`);
  await page.evaluate(([t, u, dark]) => {
    localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1");
    if (dark) localStorage.setItem("theme", "dark");
  }, [who.token, who.user, scheme === "dark"]);
  await page.goto(`${BASE}${url}`, { waitUntil: "domcontentloaded" });
  return { page, ctx };
};
const card = (page) => page.locator('[data-testid="cert-reminder-schedule-card"]');
const shot = async (page, name) => { await card(page).scrollIntoViewIfNeeded(); await card(page).screenshot({ path: path.join(OUT, name) }); };

{
  const { page, ctx } = await open(J, `/labs/${north}/account/settings`, { viewport: { width: 1300, height: 1000 } });
  await card(page).waitFor({ timeout: 25000 });
  const head = (await page.locator('[data-testid="cert-reminder-heading"]').innerText()).trim();
  check("J sees 'System-wide: applies to all 2 Receipt Health labs'", head === "System-wide: applies to all 2 Receipt Health labs", head);
  const now0 = (await page.locator('[data-testid="cert-reminder-current"]').innerText()).trim();
  check("the standard schedule, as it is today", now0 === "Now: reminders go 9 months, 6 months, 3 months and 30 days before, and on the expiration date (the standard schedule).", now0);
  await shot(page, "certrem_before_light.png");
  await page.locator('[data-testid="cert-reminder-point-9month"]').uncheck();
  await page.locator('[data-testid="cert-reminder-point-60day"]').check();
  const prev = (await page.locator('[data-testid="cert-reminder-preview"]').innerText()).replace(/\s+/g, " ").trim();
  check("the preview says what will change and that sent notices stay sent", prev.startsWith("Reminders will go 6 months, 3 months, 60 days and 30 days before, and on the expiration date.") && /already sent stay sent/.test(prev), prev);
  await shot(page, "certrem_editing_light.png");
  await page.locator('[data-testid="cert-reminder-save"]').click();
  await page.getByText("Reminder schedule saved").first().waitFor({ timeout: 10000 });
  await page.waitForFunction(() => /6 months, 3 months, 60 days/.test(document.querySelector('[data-testid="cert-reminder-current"]')?.textContent || ""), null, { timeout: 10000 }).catch(() => {});
  const now1 = (await page.locator('[data-testid="cert-reminder-current"]').innerText()).trim();
  check("after Save the card shows the new schedule", now1 === "Now: reminders go 6 months, 3 months, 60 days and 30 days before, and on the expiration date.", now1);
  check("and offers the standard schedule back", (await page.locator('[data-testid="cert-reminder-default"]').count()) === 1);
  await shot(page, "certrem_after_light.png");
  await ctx.close();
}
const sched = await call("GET", `/api/labs/${north}/veritalab/reminder-schedule`, undefined, J.token, north);
check("North's certificates follow Receipt Health's schedule", sched.body?.source === "organization" && JSON.stringify(sched.body?.points) === JSON.stringify(["6month", "3month", "60day", "30day"]), JSON.stringify(sched.body));
{
  const { page, ctx } = await open(J, `/labs/${north}/veritalab-app`, { viewport: { width: 1300, height: 1000 } });
  const line = page.locator('[data-testid="veritalab-reminder-schedule"]');
  await line.waitFor({ timeout: 25000 });
  const t = (await line.innerText()).replace(/\s+/g, " ").trim();
  check("VeritaLab says the schedule and whose it is", t === "Reminders go 6 months, 3 months, 60 days and 30 days before, and on the expiration date, Receipt Health's schedule, set by its organization owners and admins.", t);
  await page.screenshot({ path: path.join(OUT, "certrem_veritalab_light.png"), clip: { x: 0, y: 0, width: 1300, height: 420 } });
  await ctx.close();
}
{
  const { page, ctx } = await open(L, `/labs/${east}/account/settings`, { viewport: { width: 1300, height: 1000 } });
  await page.locator('[data-testid="security-settings-card"], text=Change password').first().waitFor({ timeout: 25000 }).catch(() => {});
  await page.waitForTimeout(1500);
  check("an admin of one lab sees no reminder schedule card", (await card(page).count()) === 0);
  await ctx.close();
}
{
  const { page, ctx } = await open(J, `/labs/${north}/account/settings`, { viewport: { width: 1300, height: 1000 } }, "dark");
  await card(page).waitFor({ timeout: 25000 });
  check("dark: the card shows", (await page.locator('[data-testid="cert-reminder-heading"]').count()) === 1);
  await shot(page, "certrem_after_dark.png");
  await ctx.close();
}
{
  const { page, ctx } = await open(J, `/labs/${north}/account/settings`, { viewport: { width: 390, height: 900 }, isMobile: true });
  await card(page).waitFor({ timeout: 25000 });
  const box = await card(page).boundingBox();
  check("390 px: the card fits the width", !!box && box.width <= 390, `${box?.width}`);
  await shot(page, "certrem_after_390.png");
  await ctx.close();
}
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
