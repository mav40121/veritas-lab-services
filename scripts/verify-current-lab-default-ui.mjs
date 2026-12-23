// scripts/verify-current-lab-default-ui.mjs
// Browser receipt for client/src/lib/currentLab.ts defaultMembership (2026-12-23, Lifepoint: Jennifer Small had lab 101 and the
// system's practice lab, neither primary; pages with no lab in the URL opened the practice lab, which is listed first, so lab
// 101's certificates read as missing). A director in one real lab of a system with a practice lab, no primary set and nothing
// remembered, opens /veritalab (no lab in the URL): it lands on the real lab's VeritaLab with its certificate, the switcher names
// the real lab, the practice lab is still first in the switcher's list, and picking the practice lab there keeps the person in it.
// Runs against a LOCAL production build on a scratch DB with a made-up system and people. Usage:
//   PW_BASE=http://localhost:5341 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-current-lab-default-ui.mjs
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5341", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
const call = async (method, p, body, token, labId) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(labId ? { "X-Active-Lab-Id": String(labId) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not JSON */ }
  return { s: r.status, j };
};
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

const stamp = Date.now();
const ownerEmail = `labdefault-owner-${stamp}@example.com`, dirEmail = `labdefault-director-${stamp}@example.com`;
const pw = ["Zq", "dfl", "7x!Lab"].join("-");
const owner = (await call("POST", "/api/auth/register", { email: ownerEmail, password: pw, name: "Morgan Chen", hipaa_acknowledged: true })).j;
const sdb = new Database(process.env.SCRATCH_DB);
const ownerId = sdb.prepare("SELECT id FROM users WHERE email = ?").get(ownerEmail).id;
const prov = await fetch(BASE + "/api/admin/organizations/provision-system", { method: "POST", headers: { "Content-Type": "application/json", "x-admin-secret": ADMIN }, body: JSON.stringify({ secret: ADMIN, dryRun: false,
  organization: { name: "Default Lab Test System", billingOwnerUserId: ownerId, plan: "enterprise", activeSeatPool: 1000, newOrganization: true },
  labs: [{ labName: "Alpha Hospital Lab", cliaNumber: "11D7654391" }, { labName: "Practice Lab (not a laboratory record)", cliaNumber: "11D7654393" }] }) }).then((r) => r.json());
const ids = Object.fromEntries((prov.labs || []).map((l) => [l.cliaNumber, Number(l.labId)]));
const A = ids["11D7654391"], P = ids["11D7654393"];
await call("POST", "/api/admin/update-lab", { secret: ADMIN, labId: P, isPractice: true });
// The director: an account with no lab of its own, an admin of Alpha only, as an accepted invite leaves a seat-claim director.
const dir = (await call("POST", "/api/auth/register", { email: dirEmail, password: pw, name: "Jordan Ellis", hipaa_acknowledged: true })).j;
const dirId = sdb.prepare("SELECT id FROM users WHERE email = ?").get(dirEmail).id;
const now = new Date().toISOString();
sdb.prepare("UPDATE users SET has_completed_onboarding = 1, lab_id = NULL, default_lab_id = NULL WHERE id IN (?, ?)").run(ownerId, dirId);
// The system is on the enterprise plan; a director who joined through a seat reads it, as Jennifer does (SEAT-CLAIM / enterprise).
sdb.prepare("UPDATE users SET plan = 'enterprise' WHERE id = ?").run(dirId);
sdb.prepare("UPDATE labs SET has_completed_onboarding = 1, plan = 'enterprise' WHERE id IN (?, ?)").run(A, P);
sdb.prepare("DELETE FROM lab_members WHERE user_id = ?").run(dirId);
sdb.prepare("INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'admin', ?, 'active', 0, ?, ?, ?)")
  .run(A, dirId, JSON.stringify({ mode: "edit_all" }), now, now, now);
sdb.prepare("INSERT INTO lab_certificates (user_id, lab_id, cert_type, cert_name, cert_number, issuing_body, expiration_date, is_active, created_at, updated_at) VALUES (?, ?, 'state', 'Alpha State Laboratory License', 'AL-0001', 'State', '2027-08-31', 1, ?, ?)")
  .run(ownerId, A, now, now);
// GET /api/labs/me keeps the practice membership in step (server/practiceLab.ts), as it does for Jennifer.
const me = (await call("GET", "/api/labs/me", undefined, dir.token)).j;
const list = Array.isArray(me) ? me : me.labs || [];
const mem = sdb.prepare("SELECT lab_id, is_primary_lab FROM lab_members WHERE user_id = ? AND status = 'active' ORDER BY lab_id").all(dirId);
check("fixture: the director holds Alpha and the practice lab, neither primary, practice listed first",
  A > 0 && P > 0 && mem.length === 2 && mem.every((m) => Number(m.is_primary_lab) === 0) && list[0]?.labId === P && list[0]?.isPractice === true && list.some((m) => m.labId === A),
  `${JSON.stringify(mem)} | ${JSON.stringify(list.map((m) => [m.labId, m.isPractice, m.isPrimaryLab]))}`);
sdb.close();

const browser = await chromium.launch();
const errors = [];
const run = async (label, opts, colorScheme) => {
  const ctx = await browser.newContext({ ...opts, colorScheme });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e.message || e).slice(0, 160)));
  await page.goto(`${BASE}/`);
  await page.evaluate(([t, u]) => { localStorage.clear(); localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); }, [dir.token, dir.user]);
  await page.goto(`${BASE}/veritalab`, { waitUntil: "domcontentloaded" });
  await page.waitForURL(/\/labs\/\d+\/veritalab-app/, { timeout: 30000 }).catch(() => {});
  const url = page.url();
  check(`${label}: /veritalab with no lab in the URL and nothing remembered lands on Alpha's VeritaLab`, url.includes(`/labs/${A}/veritalab-app`), url);
  const cert = await page.getByText("Alpha State Laboratory License").first().waitFor({ timeout: 20000 }).then(() => true, () => false);
  check(`${label}: Alpha's certificate is on the page`, cert);
  if (!label.startsWith("phone")) {
    const nav = (await page.locator("nav, header").first().innerText().catch(() => "")).replace(/\s+/g, " ");
    check(`${label}: the lab switcher names Alpha Hospital Lab, not the practice lab`, /Alpha Hospital Lab/.test(nav) && !/Practice Lab \(not a laboratory record\)/.test(nav), nav.slice(0, 200));
  }
  await page.screenshot({ path: path.join(OUT, `lab-default-${label}.png`), fullPage: false });
  return { ctx, page };
};

const dark = await run("desktop-dark", { viewport: { width: 1300, height: 900 } }, "dark"); await dark.ctx.close();
const phone = await run("phone-390", { viewport: { width: 390, height: 844 } }, "light"); await phone.ctx.close();
// Last: choosing the practice lab in the switcher makes it the primary (POST /api/labs/me/default), which then wins for every sign-in.
const desk = await run("desktop-light", { viewport: { width: 1300, height: 900 } }, "light");
// Picking the practice lab in the switcher keeps the person there (a remembered lab wins over the default).
const sw = desk.page.locator('button:has-text("Alpha Hospital Lab")').first();
await sw.click().catch(() => {});
const pick = desk.page.getByText("Practice Lab (not a laboratory record)").first();
const listed = await pick.waitFor({ timeout: 10000 }).then(() => true, () => false);
check("desktop-light: the practice lab is still offered in the switcher", listed);
if (listed) {
  await pick.click();
  await desk.page.waitForURL(new RegExp(`/labs/${P}/`), { timeout: 20000 }).catch(() => {});
  await desk.page.goto(`${BASE}/veritalab`, { waitUntil: "domcontentloaded" });
  await desk.page.waitForURL(/\/labs\/\d+\/veritalab-app/, { timeout: 30000 }).catch(() => {});
  check("desktop-light: after choosing the practice lab, /veritalab opens the practice lab", desk.page.url().includes(`/labs/${P}/veritalab-app`), desk.page.url());
  await desk.page.screenshot({ path: path.join(OUT, "lab-default-chose-practice.png"), fullPage: false });
}
await desk.ctx.close();
await browser.close();
check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
