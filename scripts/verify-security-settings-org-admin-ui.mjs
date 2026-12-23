// scripts/verify-security-settings-org-admin-ui.mjs
// Browser receipt for the organization admin's security settings reach (2026-12-23, Michael option 1; server/twoFactor.ts
// systemReach, shared/systemReachHeading.ts, client/src/components/SecuritySettingsCard.tsx). A made-up organization like
// Lifepoint: J owns two labs and the practice lab, K owns the third lab. Before J is an organization admin, Account settings shows
// "Security settings for your system" over J's three labs; once J is the organization's admin, the card reads "System-wide: applies
// to all 3 Receipt Health labs" with the practice-lab note, lists all four labs behind "Show the 4 labs", and a save from J reaches
// a person working only in K's lab. Light, dark and 390 px.
// Runs against a LOCAL production build on a scratch DB with a made-up organization and people. Usage:
//   PW_BASE=http://localhost:5348 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-security-settings-org-admin-ui.mjs
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5348", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
const call = async (method, p, body, token, labId) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(labId ? { "X-Active-Lab-Id": String(labId) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  try { return { status: r.status, body: await r.json() }; } catch { return { status: r.status, body: {} }; }
};
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const PW = ["Zq", "secorg", "7x!Lab"].join("-");
const stamp = Date.now();
const reg = async (tag, name) => (await call("POST", "/api/auth/register", { email: `secorg-${tag}-${stamp}@example.com`, password: PW, name, hipaa_acknowledged: true })).body;
const J = await reg("j", "Jordan Hale"), K = await reg("k", "Kerry Stone"), Wk = await reg("w", "Wren Ames");
const prov = async (email, labName) => (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName, plan: "hospital" })).body?.labId;
const a1 = await prov(J.user.email, "Receipt North Lab"), a2 = await prov(J.user.email, "Receipt South Lab"), pr = await prov(J.user.email, "Receipt Practice Lab");
const b1 = await prov(K.user.email, "Receipt East Lab");
const sdb = new Database(process.env.SCRATCH_DB);
const orgId = Number(sdb.prepare("INSERT INTO organizations (name, billing_owner_user_id, plan, created_at, updated_at) VALUES ('Receipt Health', ?, 'enterprise', datetime('now'), datetime('now'))").run(K.user.id).lastInsertRowid);
sdb.prepare(`UPDATE labs SET organization_id = ?, has_completed_onboarding = 1 WHERE id IN (${[a1, a2, pr, b1].join(",")})`).run(orgId);
sdb.prepare("UPDATE labs SET is_practice = 1 WHERE id = ?").run(pr);
sdb.prepare(`UPDATE users SET has_completed_onboarding = 1 WHERE id IN (${[J.user.id, K.user.id, Wk.user.id].join(",")})`).run();
sdb.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, created_at, updated_at) VALUES (?, ?, 'staff', 'active', datetime('now'), datetime('now'))").run(b1, Wk.user.id);
sdb.close();
check("fixture: one organization, J owns 3 labs (one practice), K owns the fourth", !!a1 && !!a2 && !!pr && !!b1 && orgId > 0, JSON.stringify({ a1, a2, pr, b1, orgId }));

const browser = await chromium.launch();
const errors = [];
const open = async (opts, scheme) => {
  const ctx = await browser.newContext({ ...opts, colorScheme: scheme || "light" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e.message || e).slice(0, 160)));
  await page.goto(`${BASE}/`);
  await page.evaluate(([t, u, dark]) => {
    localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1");
    if (dark) localStorage.setItem("theme", "dark");
  }, [J.token, J.user, scheme === "dark"]);
  await page.goto(`${BASE}/labs/${a1}/account/settings`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="security-settings-card"]').waitFor({ timeout: 25000 });
  return { page, ctx };
};
const shot = async (page, name) => {
  const card = page.locator('[data-testid="security-settings-card"]');
  await card.scrollIntoViewIfNeeded();
  await card.screenshot({ path: path.join(OUT, name) });
};

// Before: J owns three of the organization's four labs; not an organization admin yet.
{
  const { page, ctx } = await open({ viewport: { width: 1300, height: 1000 } });
  const title = (await page.locator('[data-testid="security-settings-heading"]').innerText()).trim();
  check("before: the card says 'Security settings for your system'", title === "Security settings for your system", title);
  const text = (await page.locator('[data-testid="security-settings-card"]').innerText()).replace(/\s+/g, " ");
  check("before: it covers J's three labs, not K's", /all 3 of your labs/.test(text) && !/Receipt East Lab/.test(text), text.slice(0, 220));
  await shot(page, "secorg_before_light.png");
  await ctx.close();
}

// J becomes the organization's admin through the admin route.
const add = await call("POST", "/api/admin/organizations/members", { secret: ADMIN, organizationId: orgId, userId: J.user.id, orgRole: "org_admin" });
check("admin route makes J the organization's admin", add.status === 200 && add.body?.member?.org_role === "org_admin", JSON.stringify(add.body));

// After: one whole organization.
let after;
{
  const { page, ctx } = await open({ viewport: { width: 1300, height: 1000 } });
  await page.waitForFunction(() => /System-wide/.test(document.querySelector('[data-testid="security-settings-heading"]')?.textContent || ""), null, { timeout: 15000 }).catch(() => {});
  const title = (await page.locator('[data-testid="security-settings-heading"]').innerText()).trim();
  check("after: 'System-wide: applies to all 3 Receipt Health labs'", title === "System-wide: applies to all 3 Receipt Health labs", title);
  const note = (await page.locator('[data-testid="security-settings-heading-note"]').innerText()).trim();
  check("after: the note names the practice lab and says it's set once", note === "Also covers Receipt Health's practice lab. Set once here for the whole organization, not lab by lab.", note);
  await page.locator('[data-testid="security-settings-lab-list"] summary').click();
  const list = (await page.locator('[data-testid="security-settings-lab-list"]').innerText()).replace(/\s+/g, " ");
  check("after: 'Show the 4 labs' lists K's lab too", /Show the 4 labs/.test(list) && /Receipt East Lab/.test(list) && /Receipt North Lab/.test(list), list);
  await shot(page, "secorg_after_light.png");
  // Save a rule and confirm it reaches someone working only in K's lab.
  await page.locator('[data-testid="sec-idleMinutes"]').selectOption("30");
  await page.locator("#sec-password").fill(PW);
  await page.locator('[data-testid="sec-save"]').click();
  await page.getByText("Security settings saved").first().waitFor({ timeout: 10000 });
  const toast = (await page.getByText("They apply to everyone in every lab of Receipt Health.").count()) > 0;
  check("after: the save toast says every lab of the organization", toast);
  await shot(page, "secorg_after_saved_light.png");
  await ctx.close();
}
await new Promise((r) => setTimeout(r, 300));
after = await call("GET", "/api/auth/security-settings", undefined, Wk.token);
check("a person working only in K's lab gets J's 30-minute sign-out", after.body?.effective?.idleMinutes === 30, JSON.stringify(after.body?.effective));

// Dark and phone width.
{
  const { page, ctx } = await open({ viewport: { width: 1300, height: 1000 } }, "dark");
  const title = (await page.locator('[data-testid="security-settings-heading"]').innerText()).trim();
  check("dark: same heading", title === "System-wide: applies to all 3 Receipt Health labs", title);
  await shot(page, "secorg_after_dark.png");
  await ctx.close();
}
{
  const { page, ctx } = await open({ viewport: { width: 390, height: 900 }, isMobile: true });
  const title = (await page.locator('[data-testid="security-settings-heading"]').innerText()).trim();
  const box = await page.locator('[data-testid="security-settings-card"]').boundingBox();
  check("390 px: heading shows and the card fits the width", title.startsWith("System-wide") && !!box && box.width <= 390, `${title} | ${box?.width}`);
  await shot(page, "secorg_after_390.png");
  await ctx.close();
}
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
