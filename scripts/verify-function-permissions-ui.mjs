// scripts/verify-function-permissions-ui.mjs
//
// Browser receipt (Gate 3 step 8) for B24 (2026-12-03): the export, import and delete switches per editing seat
// (shared/functionPermissions.ts), on the Members page's Module access dialog, and what a limited person's screens do.
// On a local server with a scratch DB, a made-up owner, lab, editor, roster row and map, written through the app's own routes
// or the scratch DB only:
//   S1. the owner opens Module access for the editor: below the modules, three switches, all On; turns Export and Delete Off and
//       saves; the row says what is off, the seat holds { export: false, delete: false }, and the permissions audit row is written
//   S2. the dialog in dark mode shows what was saved
//   S3. the owner still sees the staff list download and the CMS 209 button
//   S4. signed in as the editor: <html data-functions-off="export delete">; the staff list download, the CMS 209 and the
//       VeritaMap delete buttons are in the page but not shown; an import control is still shown (import stays on)
//   S5. a refused export (a request from an older tab, or a control with no mark): the server answers 403 EXPORT_NOT_ALLOWED and
//       the notice says why, in light and dark
//   S6. phone width (390 px): the refused notice and the owner's dialog fit the screen, no sideways scroll
//   S7. export back on: the editor's download button shows again
// Localhost only. Screenshots go to OUT. Run (from the repo):
//   PW_BASE=http://localhost:5324 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-function-permissions-ui.mjs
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
const pw = ["Function", "Switch", "Ui", "42!"].join("-");
const stamp = Date.now();

// ── Made-up people on the scratch DB ───────────────────────────────────────────────────────────
const register = async (tag, name) => {
  const email = `b24-ui-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  return { email, name, token: r.body.token, id: Number(sql("SELECT id FROM users WHERE email = ?", email)?.id) };
};
const OWNER = await register("owner", "Made-up Owner Larkspur");
const EDITOR = await register("editor", "Made-up Editor Juniper");
const LAB = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: OWNER.email, labName: "Made-up Switches Lab", plan: "hospital" })).body.labId;
for (const u of [OWNER, EDITOR]) sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", u.id);
sql("UPDATE users SET plan = 'hospital', seat_count = 10 WHERE id = ?", OWNER.id);
sql("UPDATE labs SET has_completed_onboarding = 1, clia_number = ? WHERE id = ?", `22D${String(stamp).slice(-7)}`, LAB);
const now = new Date().toISOString();
sql("INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', '{}', 'active', 1, ?, ?, ?)", LAB, EDITOR.id, now, now, now);
const EDITOR_SEAT = Number(sql("INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, status, seat_type, lab_id, permissions, invited_at, accepted_at) VALUES (?, ?, ?, 'active', 'active', ?, ?, ?, ?)", OWNER.id, EDITOR.email, EDITOR.id, LAB, JSON.stringify({ mode: "edit_all" }), now, now));
await call("POST", `/api/labs/${LAB}/staff/lab`, { labName: "Made-up Switches Lab", cliaNumber: "11D7654394", accreditationBody: "CLIA_ONLY", complexity: "moderate" }, OWNER.token);
const roster = (await call("POST", `/api/labs/${LAB}/staff/employees`, { lastName: "Rowan", firstName: "Made-up", highestComplexity: "M", performsTesting: true, hireDate: "2020-01-01" }, OWNER.token)).body.id;
const MAP = (await call("POST", `/api/labs/${LAB}/veritamap/maps`, { name: "Made-up Chemistry Map" }, OWNER.token)).body.id;
check("setup: a made-up lab, an editor seat stored edit_all, a roster row and a map", LAB > 0 && EDITOR_SEAT > 0 && roster > 0 && MAP > 0, JSON.stringify({ LAB, EDITOR_SEAT, roster, MAP }));
const memberId = Number(sql("SELECT id FROM lab_members WHERE lab_id = ? AND user_id = ?", LAB, EDITOR.id)?.id);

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

// S1. Module access, as the owner
{
  const mem = await openAs(OWNER, `/labs/${LAB}/members`);
  await mem.getByTestId(`access-${memberId}`).waitFor({ timeout: 30000 }).catch(() => {});
  await mem.getByTestId(`access-${memberId}`).click();
  const dlg = mem.getByTestId("access-dialog");
  await dlg.waitFor({ timeout: 10000 }).catch(() => {});
  const fns = dlg.getByTestId("access-functions");
  await fns.scrollIntoViewIfNeeded().catch(() => {});
  const rows = await fns.locator("[data-testid^='access-fn-row-']").count();
  const allOn = await Promise.all(["export", "import", "delete"].map((k) => dlg.getByTestId(`access-fn-${k}-on`).getAttribute("aria-checked")));
  check("S1a. below the fifteen modules, three switches across every module, all On", rows === 3 && allOn.every((v) => v === "true")
    && (await fns.innerText()).includes("Export and download records") && (await fns.innerText()).includes("Import from files") && (await fns.innerText()).includes("Delete, retire or void records"),
    `${rows} ${allOn}`);
  await dlg.getByTestId("access-fn-export-off").click();
  await dlg.getByTestId("access-fn-delete-off").click();
  await mem.mouse.move(5, 5);
  await mem.waitForTimeout(500); // the buttons' color transition, so the picture shows what was clicked
  await shot(mem, "b24-01-switches-light.png");
  await dlg.getByTestId("access-save").click();
  await dlg.waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
  await mem.getByTestId(`functions-off-${memberId}`).waitFor({ timeout: 10000 }).catch(() => {});
  const rowText = await mem.getByTestId(`functions-off-${memberId}`).innerText().catch(() => "");
  const stored = JSON.parse(sql("SELECT permissions FROM user_seats WHERE id = ?", EDITOR_SEAT)?.permissions || "{}");
  const audit = sql("SELECT after_json FROM audit_log WHERE entity_type = 'lab_member.permissions' AND entity_id = ? ORDER BY id DESC LIMIT 1", String(EDITOR.id));
  check("S1b. saved: the row says what is off, the seat holds export and delete off, the audit row records it",
    rowText.includes("Export and download records") && rowText.includes("Delete, retire or void records") && !rowText.includes("Import")
    && JSON.stringify(stored.functions) === JSON.stringify({ export: false, delete: false }) && JSON.parse(audit?.after_json || "{}").functions?.export === false,
    `${rowText} ${JSON.stringify(stored)}`);
  await shot(mem, "b24-02-members-row-light.png");
  await mem.context().close();
}

// S2. The dialog in dark mode
{
  const mem = await openAs(OWNER, `/labs/${LAB}/members`, "dark");
  await mem.getByTestId(`access-${memberId}`).waitFor({ timeout: 30000 }).catch(() => {});
  await mem.getByTestId(`access-${memberId}`).click();
  const dlg = mem.getByTestId("access-dialog");
  await dlg.waitFor({ timeout: 10000 }).catch(() => {});
  await dlg.getByTestId("access-functions").scrollIntoViewIfNeeded().catch(() => {});
  const states = await Promise.all(["export", "import", "delete"].map((k) => dlg.getByTestId(`access-fn-${k}-off`).getAttribute("aria-checked")));
  check("S2. dark mode: the dialog shows Export and Delete Off, Import On", (await isDark(mem)) && JSON.stringify(states) === '["true","false","true"]', `${await isDark(mem)} ${states}`);
  await shot(mem, "b24-03-switches-dark.png");
  await mem.context().close();
}

// S3. The owner still sees the exports
{
  const page = await openAs(OWNER, `/labs/${LAB}/veritastaff-app`);
  await page.getByTestId("button-download-staff-list").waitFor({ timeout: 30000 }).catch(() => {});
  check("S3. the owner still sees the staff list download and the CMS 209 button", await page.getByTestId("button-download-staff-list").isVisible().catch(() => false)
    && await page.getByRole("button", { name: /Generate CMS 209/ }).isVisible().catch(() => false));
  await page.context().close();
}

// S4 and S5. As the editor
const refusedNotice = async (page) => {
  const r = await page.evaluate(async ([b, l]) => {
    const t = localStorage.getItem("veritas_token");
    const res = await fetch(`${b}/api/labs/${l}/staff/employees/export.xlsx`, { headers: { Authorization: `Bearer ${t}` } });
    return { status: res.status, header: res.headers.get("X-Function-Refused"), body: await res.json().catch(() => ({})) };
  }, [BASE, LAB]);
  await page.getByTestId("function-refused-notice").waitFor({ timeout: 5000 }).catch(() => {});
  const text = await page.getByTestId("function-refused-notice").innerText().catch(() => "");
  return { r, text };
};
{
  const page = await openAs(EDITOR, `/labs/${LAB}/veritastaff-app`);
  await page.getByText("Made-up").first().waitFor({ timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(800);
  const attr = await page.evaluate(() => document.documentElement.getAttribute("data-functions-off"));
  const inPage = await page.getByTestId("button-download-staff-list").count();
  const shown = await page.getByTestId("button-download-staff-list").isVisible().catch(() => false);
  const cms = await page.locator('[data-fn="export"]', { hasText: "Generate CMS 209" }).first().isVisible().catch(() => false);
  const importShown = await page.locator('[data-fn="import"]').first().isVisible().catch(() => false);
  check("S4a. as the editor: <html data-functions-off=\"export delete\">; the staff list download and CMS 209 are in the page but not shown; the import button still shows",
    attr === "export delete" && inPage === 1 && !shown && !cms && importShown, `${attr} ${inPage} ${shown} ${cms} ${importShown}`);
  await shot(page, "b24-04-editor-staff-page-light.png");
  const { r, text } = await refusedNotice(page);
  check("S5a. a refused export: 403 EXPORT_NOT_ALLOWED with the header, and the notice says why in plain words",
    r.status === 403 && r.header === "export" && r.body?.code === "EXPORT_NOT_ALLOWED"
    && text.includes("Export and download records: turned off for you") && text.includes("Exporting and downloading records is turned off for you in this laboratory. Ask the account owner or an admin if you need it."),
    `${JSON.stringify(r)} ${text}`);
  await shot(page, "b24-05-refused-export-light.png");
  await page.goto(`${BASE}/labs/${LAB}/veritamap-app`, { waitUntil: "networkidle" });
  await page.getByText("Made-up Chemistry Map").first().waitFor({ timeout: 30000 }).catch(() => {});
  const delInPage = await page.locator('[data-fn="delete"][title="Delete map"]').count();
  const delShown = await page.locator('[data-fn="delete"][title="Delete map"]').first().isVisible().catch(() => false);
  check("S4b. VeritaMap: the map's delete button is in the page but not shown", delInPage >= 1 && !delShown, `${delInPage} ${delShown}`);
  await page.context().close();
}
{
  const page = await openAs(EDITOR, `/labs/${LAB}/veritastaff-app`, "dark");
  await page.getByText("Made-up").first().waitFor({ timeout: 30000 }).catch(() => {});
  const { r, text } = await refusedNotice(page);
  check("S5b. dark mode: the same refusal and notice", (await isDark(page)) && r.status === 403 && text.includes("turned off for you"), `${await isDark(page)} ${r.status} ${text}`);
  await shot(page, "b24-06-refused-export-dark.png");
  await page.context().close();
}

// S6. Phone width
{
  const phone = { width: 390, height: 844 };
  const page = await openAs(EDITOR, `/labs/${LAB}/veritastaff-app`, "light", phone);
  await page.getByText("Made-up").first().waitFor({ timeout: 30000 }).catch(() => {});
  const { text } = await refusedNotice(page);
  const box = await page.getByTestId("function-refused-notice").boundingBox().catch(() => null);
  check("S6a. phone width: the refused notice fits the screen", text.includes("turned off for you") && !!box && box.x >= 0 && box.x + box.width <= phone.width + 1, JSON.stringify(box));
  await shot(page, "b24-07-refused-export-phone.png");
  await page.context().close();
  const mem = await openAs(OWNER, `/labs/${LAB}/members`, "dark", phone);
  await mem.getByTestId(`access-${memberId}`).waitFor({ timeout: 30000 }).catch(() => {});
  await mem.getByTestId(`access-${memberId}`).click();
  const dlg = mem.getByTestId("access-dialog");
  await dlg.waitFor({ timeout: 10000 }).catch(() => {});
  await dlg.getByTestId("access-functions").scrollIntoViewIfNeeded().catch(() => {});
  const dbox = await dlg.boundingBox().catch(() => null);
  const inner = await dlg.evaluate((el) => el.scrollWidth <= el.clientWidth + 1).catch(() => false);
  check("S6b. phone width, dark: the dialog and its switches fit the screen, no sideways scroll inside it", !!dbox && dbox.x >= 0 && dbox.x + dbox.width <= phone.width + 1 && inner && await noSideScroll(mem),
    `${JSON.stringify(dbox)} ${inner}`);
  await shot(mem, "b24-08-switches-phone-dark.png");
  await mem.context().close();
}

// S7. Export back on
{
  const back = await call("PATCH", `/api/labs/${LAB}/members/${memberId}/permissions`, { permissions: { mode: "edit_all", functions: { export: true, import: true, delete: false } } }, OWNER.token);
  const page = await openAs(EDITOR, `/labs/${LAB}/veritastaff-app`);
  await page.getByTestId("button-download-staff-list").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
  check("S7. export back on: the editor's staff list download shows again; delete stays off", back.status === 200 && await page.getByTestId("button-download-staff-list").isVisible().catch(() => false)
    && (await page.evaluate(() => document.documentElement.getAttribute("data-functions-off"))) === "delete");
  await page.context().close();
}

await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
