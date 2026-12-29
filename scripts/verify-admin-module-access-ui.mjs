// scripts/verify-admin-module-access-ui.mjs
//
// Browser receipt (Gate 3 step 8) for an admin's Module access (Michael 2026-12-29, option 1; shared/adminModuleLimits.ts): the
// lab's owner, and only the owner, opens Module access on an admin's row; saving holds that admin to it.
// On a local server with a scratch DB, a made-up owner, two admins, an editor, a lab and a map, written through the app's own routes
// or the scratch DB only:
//   A1. the owner's Members page: Module access on both admin rows and the editor's row, not on the owner's own row
//   A2. the owner opens it for an admin: the dialog says this is an admin and what limits do; sets VeritaMap Hidden and VeritaCheck
//       View, saves; the row says "Module access set by the owner" and "1 module hidden"; the seat holds adminLimits: true
//   A3. signed in as the other admin: Module access on the editor's row only, not on either admin's row nor the owner's
//   A4. signed in as the limited admin: VeritaMap's page shows the hidden notice, its read is refused, and the menu leaves it out
//   A5. dark mode: the owner's dialog for the admin shows what was saved
//   A6. phone width (390 px): the owner's Members page and the dialog fit the screen, no sideways scroll
// On main (before this change) A1 and A2 fail: an admin's row has no Module access button.
// Localhost only. Screenshots go to OUT. Run (from the repo):
//   PW_BASE=http://localhost:5283 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-admin-module-access-ui.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE || "")) { console.log(`FAIL  PW_BASE must be a localhost URL (got ${BASE})`); process.exit(1); }
if (!process.env.SCRATCH_DB) { console.log("FAIL  SCRATCH_DB is required"); process.exit(1); }
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const call = async (method, path, body, token) => {
  const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid; } finally { db.close(); } };
const pw = ["Admin", "Access", "Ui", "42!"].join("-");
const stamp = Date.now();

// ── Made-up people on the scratch DB ───────────────────────────────────────────────────────────
const register = async (tag, name) => {
  const email = `adminacc-ui-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  return { email, name, token: r.body.token, id: Number(sql("SELECT id FROM users WHERE email = ?", email)?.id) };
};
const OWNER = await register("owner", "Made-up Owner Larkspur");
const ADM = await register("admin", "Made-up Admin Juniper");
const ADM2 = await register("admin2", "Made-up Admin Sorrel");
const ED = await register("editor", "Made-up Editor Tamsin");
const LAB = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: OWNER.email, labName: "Made-up Admin Access Lab", plan: "hospital" })).body.labId;
for (const u of [OWNER, ADM, ADM2, ED]) sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", u.id);
sql("UPDATE users SET plan = 'hospital', seat_count = 10 WHERE id = ?", OWNER.id);
sql("UPDATE labs SET has_completed_onboarding = 1, clia_number = ? WHERE id = ?", `22D${String(stamp).slice(-7)}`, LAB);
const now = new Date().toISOString();
const join = (u, role) => {
  sql("INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, '{}', 'active', 1, ?, ?, ?)", LAB, u.id, role, now, now, now);
  return { member: Number(sql("SELECT id FROM lab_members WHERE lab_id = ? AND user_id = ?", LAB, u.id)?.id),
    seat: Number(sql("INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, status, seat_type, lab_id, permissions, invited_at, accepted_at) VALUES (?, ?, ?, 'active', 'active', ?, ?, ?, ?)", OWNER.id, u.email, u.id, LAB, JSON.stringify({ mode: "edit_all" }), now, now)) };
};
const A = join(ADM, "admin"), A2 = join(ADM2, "admin"), E = join(ED, "staff");
const OWNER_MEMBER = Number(sql("SELECT id FROM lab_members WHERE lab_id = ? AND user_id = ?", LAB, OWNER.id)?.id);
const MAP = (await call("POST", `/api/labs/${LAB}/veritamap/maps`, { name: "Made-up Chemistry Map" }, OWNER.token)).body.id;
check("setup: a made-up lab, two admins and an editor with seats stored edit_all, and a map", LAB > 0 && A.seat > 0 && A2.seat > 0 && E.seat > 0 && MAP > 0, JSON.stringify({ LAB, A, A2, E, MAP }));

// ── Browser ──────────────────────────────────────────────────────────────────────────────────
let browser;
try { browser = await chromium.launch(); } catch (e) { console.log(`INFO  bundled Chromium didn't start (${String(e.message || e).split("\n")[0]}); using channel chrome`); browser = await chromium.launch({ channel: "chrome" }); }
const openAs = async (u, path, colorScheme = "light", viewport = { width: 1280, height: 950 }) => {
  const ctx = await browser.newContext({ viewport, colorScheme });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, u.token]);
  await page.evaluate(([t, usr, l, scheme]) => {
    localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(usr.user || usr)); localStorage.setItem("veritas_active_lab_id", String(l));
    if (usr?.id) localStorage.setItem(`onboarding_dismissed_${usr.id}`, "1");
    localStorage.setItem("theme", scheme); localStorage.setItem("vite-ui-theme", scheme);
  }, [u.token, me, LAB, colorScheme]);
  await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
  return page;
};
const shot = async (page, name) => { await page.screenshot({ path: `${OUT}/${name}`, fullPage: false }); console.log(`INFO  screenshot ${OUT}/${name}`); };
const isDark = (page) => page.evaluate(() => document.documentElement.classList.contains("dark"));
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const hasButton = async (page, memberId) => (await page.getByTestId(`access-${memberId}`).count()) > 0;
const waitRows = async (page) => { await page.getByTestId(`role-name-${E.member}`).waitFor({ timeout: 30000 }).catch(() => {}); };

// A1 and A2. The owner.
{
  const mem = await openAs(OWNER, `/labs/${LAB}/members`);
  await waitRows(mem);
  const b = { adm: await hasButton(mem, A.member), adm2: await hasButton(mem, A2.member), ed: await hasButton(mem, E.member), own: await hasButton(mem, OWNER_MEMBER) };
  check("A1. the owner sees Module access on both admin rows and on the editor's row, not on their own", b.adm && b.adm2 && b.ed && !b.own, JSON.stringify(b));
  await mem.getByTestId(`access-${A2.member}`).scrollIntoViewIfNeeded().catch(() => {});
  await shot(mem, "admin-access-01-owner-members-light.png");
  await mem.getByTestId(`access-${A.member}`).click();
  const dlg = mem.getByTestId("access-dialog");
  await dlg.waitFor({ timeout: 10000 }).catch(() => {});
  const note = await dlg.getByTestId("access-admin-note").innerText().catch(() => "");
  check("A2a. the dialog says this is an admin, that limits hold them in each module, and that they still manage the lab",
    note.includes("is an admin") && note.includes("limits them in each module") && note.includes("people and settings"), note);
  await dlg.getByTestId("access-veritamap-hidden").click();
  await dlg.getByTestId("access-veritacheck-view").click();
  await mem.mouse.move(5, 5);
  await mem.waitForTimeout(500); // the buttons' color transition, so the picture shows what was clicked
  await shot(mem, "admin-access-02-dialog-light.png");
  await dlg.getByTestId("access-save").click();
  await dlg.waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
  await mem.getByTestId(`admin-limited-${A.member}`).waitFor({ timeout: 10000 }).catch(() => {});
  const marked = await mem.getByTestId(`admin-limited-${A.member}`).innerText().catch(() => "");
  const hidden = await mem.getByTestId(`hidden-count-${A.member}`).innerText().catch(() => "");
  const stored = JSON.parse(sql("SELECT permissions FROM user_seats WHERE id = ?", A.seat)?.permissions || "{}");
  check("A2b. saved: the row says \"Module access set by the owner\" and \"1 module hidden\"; the seat holds VeritaMap Hidden, VeritaCheck View and adminLimits: true",
    marked === "Module access set by the owner" && hidden === "1 module hidden" && stored.adminLimits === true && stored.overrides?.veritamap === "hidden" && stored.overrides?.veritacheck === "view",
    `${marked} | ${hidden} | ${JSON.stringify(stored)}`);
  await mem.getByTestId(`admin-limited-${A.member}`).scrollIntoViewIfNeeded().catch(() => {});
  await mem.waitForTimeout(5500); // the "saved" notice fades, so the row shows
  await shot(mem, "admin-access-03-owner-row-light.png");
  await mem.context().close();
}

// A3. The other admin.
{
  const mem = await openAs(ADM2, `/labs/${LAB}/members`);
  await waitRows(mem);
  const b = { adm: await hasButton(mem, A.member), self: await hasButton(mem, A2.member), ed: await hasButton(mem, E.member), own: await hasButton(mem, OWNER_MEMBER) };
  check("A3. another admin sees Module access on the editor's row only: not on the limited admin's, their own, or the owner's", !b.adm && !b.self && b.ed && !b.own, JSON.stringify(b));
  await mem.getByTestId(`role-name-${E.member}`).scrollIntoViewIfNeeded().catch(() => {});
  await shot(mem, "admin-access-04-other-admin-light.png");
  await mem.context().close();
}

// A4. The limited admin. The menu's VeritaAssure group (the navigation, not the footer's public resource links) is read for the
// owner first, so the check is known to see VeritaMap there.
const menuModules = async (page) => {
  await page.getByTestId("nav-hamburger").click();
  await page.getByRole("button", { name: /VeritaAssure/ }).first().click();
  await page.waitForTimeout(400);
  return page.evaluate(() => [...document.querySelectorAll("a[href]")].filter((a) => !a.closest("footer")).map((a) => (a.textContent || "").trim()));
};
{
  const ownerPage = await openAs(OWNER, `/labs/${LAB}/members`);
  const ownerMenu = await menuModules(ownerPage);
  await ownerPage.context().close();
  const page = await openAs(ADM, `/labs/${LAB}/veritamap-app`);
  await page.getByTestId("module-hidden-notice").waitFor({ timeout: 20000 }).catch(() => {});
  const notice = await page.getByTestId("module-hidden-notice").isVisible().catch(() => false);
  const refused = await page.evaluate(async ([b, l, m]) => (await fetch(`${b}/api/labs/${l}/veritamap/maps/${m}`, { headers: { Authorization: `Bearer ${localStorage.getItem("veritas_token")}` } })).status, [BASE, LAB, MAP]);
  await shot(page, "admin-access-05-limited-admin-veritamap-light.png");
  const adminMenu = await menuModules(page);
  check("A4. signed in as the limited admin: VeritaMap's page shows the hidden notice and its read is refused (403); the menu's VeritaAssure group leaves VeritaMap out (the owner's has it)",
    notice && refused === 403 && ownerMenu.some((t) => /^VeritaMap/.test(t)) && !adminMenu.some((t) => /^VeritaMap/.test(t)) && adminMenu.some((t) => /^VeritaCheck/.test(t)),
    `${notice} ${refused} owner=${ownerMenu.filter((t) => /^Verita/.test(t)).join("|")} admin=${adminMenu.filter((t) => /^Verita/.test(t)).join("|")}`);
  await shot(page, "admin-access-06-limited-admin-menu-light.png");
  await page.context().close();
}

// A5. Dark mode.
{
  const mem = await openAs(OWNER, `/labs/${LAB}/members`, "dark");
  await waitRows(mem);
  await mem.getByTestId(`access-${A.member}`).click();
  const dlg = mem.getByTestId("access-dialog");
  await dlg.waitFor({ timeout: 10000 }).catch(() => {});
  const states = await Promise.all([dlg.getByTestId("access-veritamap-hidden").getAttribute("aria-checked"), dlg.getByTestId("access-veritacheck-view").getAttribute("aria-checked")]);
  const noteVisible = await dlg.getByTestId("access-admin-note").isVisible().catch(() => false);
  check("A5. dark mode: the dialog shows VeritaMap Hidden and VeritaCheck View, with the admin note", (await isDark(mem)) && states.every((s) => s === "true") && noteVisible, `${await isDark(mem)} ${states} ${noteVisible}`);
  await mem.mouse.move(5, 5);
  await mem.waitForTimeout(400);
  await shot(mem, "admin-access-07-dialog-dark.png");
  await mem.context().close();
}

// A6. Phone width.
{
  const mem = await openAs(OWNER, `/labs/${LAB}/members`, "light", { width: 390, height: 844 });
  await waitRows(mem);
  const pageFits = await noSideScroll(mem);
  const btnShown = await mem.getByTestId(`access-${A.member}`).isVisible().catch(() => false);
  await mem.getByTestId(`access-${A.member}`).click();
  const dlg = mem.getByTestId("access-dialog");
  await dlg.waitFor({ timeout: 10000 }).catch(() => {});
  const box = await dlg.boundingBox();
  check("A6. phone width (390 px): the Members page has no sideways scroll, the admin row's Module access shows, the dialog fits the screen",
    pageFits && btnShown && !!box && box.x >= 0 && box.x + box.width <= 391, `${pageFits} ${btnShown} ${JSON.stringify(box)}`);
  await shot(mem, "admin-access-08-dialog-phone.png");
  await mem.context().close();
}

await browser.close();
console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nALL PASS (${passes})`);
process.exit(failures ? 1 : 0);
