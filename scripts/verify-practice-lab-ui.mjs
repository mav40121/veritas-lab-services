// scripts/verify-practice-lab-ui.mjs
// Browser receipt for the practice lab (Michael Q107 = 1, 2026-12-22; server/practiceLab.ts): in a system of labs, the
// practice lab is first in the lab switcher with a Practice badge, every page in it shows the Practice lab banner, the
// real labs show no banner, and the system overview (Inspection Readiness) leaves it out. Runs against a LOCAL production
// build on a scratch DB with a made-up system and people. Usage:
//   PW_BASE=http://localhost:5335 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-practice-lab-ui.mjs
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5335", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
const call = async (method, p, body, token, admin = false) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(admin ? { "x-admin-secret": ADMIN } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  try { return await r.json(); } catch { return {}; }
};
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

const email = `practice-ui-${Date.now()}@example.com`;
const owner = await call("POST", "/api/auth/register", { email, password: ["Zq", "prc", "7x!Lab"].join("-"), name: "Morgan Chen", hipaa_acknowledged: true });
const sdb = new Database(process.env.SCRATCH_DB);
const uid = sdb.prepare("SELECT id FROM users WHERE email = ?").get(email).id;
const prov = await call("POST", "/api/admin/organizations/provision-system", { secret: ADMIN, dryRun: false,
  organization: { name: "Sample Health System", billingOwnerUserId: uid, plan: "enterprise", activeSeatPool: 1000, newOrganization: true },
  labs: [{ labName: "Alpha Hospital Lab", cliaNumber: "11D7654391" }, { labName: "Beta Hospital Lab", cliaNumber: "11D7654392" }, { labName: "Practice Lab (not a laboratory record)", cliaNumber: "11D7654393" }] }, undefined, true);
const ids = Object.fromEntries((prov.labs || []).map((l) => [l.cliaNumber, l.labId]));
const A = ids["11D7654391"], P = ids["11D7654393"];
const orgId = prov.organization?.id;
if (!sdb.prepare("SELECT 1 FROM organization_members WHERE organization_id = ? AND user_id = ? AND status = 'active'").get(orgId, uid)) {
  sdb.prepare("INSERT INTO organization_members (organization_id, user_id, org_role, status, created_at) VALUES (?, ?, 'org_owner', 'active', ?)").run(orgId, uid, new Date().toISOString());
}
await call("POST", "/api/admin/update-lab", { secret: ADMIN, labId: P, isPractice: true });
sdb.prepare("UPDATE users SET has_completed_onboarding = 1 WHERE id = ?").run(uid);
sdb.prepare("UPDATE labs SET has_completed_onboarding = 1, plan = 'enterprise', subscription_status = 'active', subscription_expires_at = '2099-12-31T00:00:00.000Z' WHERE organization_id = ?").run(orgId);
sdb.close();
check("fixture: a system of three labs, one practice", !!A && !!P && !!orgId);

const browser = await chromium.launch();
const errors = [];
const open = async (opts, url) => {
  const page = await browser.newPage(opts);
  page.on("pageerror", (e) => errors.push(String(e.message || e).slice(0, 160)));
  await page.goto(`${BASE}/`);
  await page.evaluate(([t, u]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); }, [owner.token, owner.user]);
  await page.goto(`${BASE}${url}`, { waitUntil: url.includes("/readiness") ? "domcontentloaded" : "networkidle" });
  return page;
};
// The practice lab's own pages: the banner.
const page = await open({ viewport: { width: 1300, height: 900 } }, `/labs/${P}/veritastaff-app`);
await page.locator('[data-testid="practice-lab-banner"]').waitFor({ timeout: 20000 }).catch(() => {});
check("the practice lab shows the Practice lab banner", (await page.locator('[data-testid="practice-lab-banner"]').count()) === 1 && /Practice lab\. Try anything here/.test(await page.locator('[data-testid="practice-lab-banner"]').innerText()));
await page.screenshot({ path: path.join(OUT, "practice-lab-banner.png") });
// The switcher: first, with the badge.
const switcher = page.getByRole("button", { name: /Practice Lab|Alpha Hospital|Beta Hospital|Sample Health/ }).first();
await switcher.click().catch(() => {});
await page.waitForTimeout(600);
const badge = page.locator('[data-testid="lab-practice-badge"]');
const optionTexts = await page.getByRole("menuitem").allInnerTexts().catch(() => []);
const firstLab = optionTexts.find((t) => /Hospital Lab|Practice Lab/.test(t)) || "";
check("the lab switcher lists the practice lab first, with a Practice badge", (await badge.count()) >= 1 && /Practice Lab/.test(firstLab), JSON.stringify(optionTexts.slice(0, 4).map((t) => t.replace(/\s+/g, " ").slice(0, 60))));
await page.screenshot({ path: path.join(OUT, "practice-lab-switcher.png") });
await page.keyboard.press("Escape");
// A real lab: no banner.
const realPage = await open({ viewport: { width: 1300, height: 900 } }, `/labs/${A}/veritastaff-app`);
await realPage.waitForTimeout(1500);
check("a real lab shows no practice banner", (await realPage.locator('[data-testid="practice-lab-banner"]').count()) === 0);
// The system overview leaves it out.
const ready = await open({ viewport: { width: 1300, height: 900 } }, `/labs/${A}/readiness`);
await ready.getByText("Beta Hospital Lab").first().waitFor({ timeout: 20000 }).catch(() => {}); // only in the overview's table, not the top bar
const readyText = await ready.locator("body").innerText();
check("the system overview lists the real labs and not the practice lab", /Alpha Hospital Lab/.test(readyText) && /Beta Hospital Lab/.test(readyText) && !/Practice Lab \(not a laboratory record\)/.test(readyText));
await ready.screenshot({ path: path.join(OUT, "practice-lab-overview.png") });
const dark = await open({ viewport: { width: 1300, height: 900 }, colorScheme: "dark" }, `/labs/${P}/veritastaff-app`);
await dark.evaluate(() => { localStorage.setItem("theme", "dark"); document.documentElement.classList.add("dark"); });
await dark.locator('[data-testid="practice-lab-banner"]').waitFor({ timeout: 15000 }).catch(() => {});
await dark.screenshot({ path: path.join(OUT, "practice-lab-dark.png") });
check("dark mode shows the banner", (await dark.locator('[data-testid="practice-lab-banner"]').count()) === 1);
const phone = await open({ viewport: { width: 390, height: 844 } }, `/labs/${P}/veritastaff-app`);
await phone.locator('[data-testid="practice-lab-banner"]').waitFor({ timeout: 15000 }).catch(() => {});
check("no sideways scroll at 390 px", await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
await phone.screenshot({ path: path.join(OUT, "practice-lab-phone.png") });
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
