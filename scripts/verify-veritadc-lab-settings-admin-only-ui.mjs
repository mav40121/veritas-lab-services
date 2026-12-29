// scripts/verify-veritadc-lab-settings-admin-only-ui.mjs
//
// Browser receipt for VeritaDC lab-wide setup being the owner's or an admin's (Michael 2026-12-29, "VeritaDC approver and
// revision settings (Changes: every lab)" = 1; shared/dcLabSettings.ts). On a local production build with a scratch DB, a
// made-up owner and lab, a made-up Staff-role writer with Edit on VeritaDC, and one approver the owner names:
//   S1. the writer opens Manual approvers: the approver is listed, with no Remove button, no Add row, and the note
//       "An owner or admin of this laboratory sets this."
//   S2. the writer opens Document types: the Minor revisions choice shows the lab's rule, can't be changed, and has the note
//   O1. the owner opens Manual approvers: Remove and Add are there and no note; adding an approver from the dialog saves it
//   O2. the owner opens Document types: Minor revisions can be changed (no note), and a change saves
//   D1. dark mode: the writer's note in Manual approvers is light text
//   P1. phone width (390 px): the writer's Manual approvers dialog fits the screen and still shows the note
// Run: PW_BASE=http://localhost:5293 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-veritadc-lab-settings-admin-only-ui.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const bcrypt = require("bcryptjs");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
const NOTE = "An owner or admin of this laboratory sets this.";
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, path, body, token) => {
  const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a); } finally { db.close(); } };
const pw = ["Lab", "Settings", "61!"].join("-");
const now = new Date().toISOString();

// A made-up owner and lab
const email = `dcset-owner-${Date.now()}@example.com`;
const owner = await call("POST", "/api/auth/register", { email, password: pw, name: "Riley Owner", hipaa_acknowledged: true });
const token = owner.body.token;
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Lab Settings Test Lab", plan: "hospital" })).body.labId;
sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital', seat_count = 20 WHERE email = ?", email);
sql("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?", labId);
const ownerId = sql("SELECT owner_user_id AS o FROM labs WHERE id = ?", labId).o;

// A made-up Staff-role writer: a member with role staff and a writer seat with Edit on every module
const wEmail = `dcset-writer-${Date.now()}@example.com`;
const writerId = Number(sql("INSERT INTO users (email, password_hash, name, plan, created_at, hipaa_acknowledged, hipaa_acknowledged_at, hipaa_ack_source, has_completed_onboarding, onboarding_seen) VALUES (?, ?, 'Sam Writer', 'free', ?, 1, ?, 'signup', 1, 1)", wEmail, bcrypt.hashSync(pw, 4), now, now).lastInsertRowid);
sql("INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', '{}', 'active', 1, ?, ?, ?)", labId, writerId, now, now, now);
sql("INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, 'active')", ownerId, wEmail, writerId, now, now, JSON.stringify({ mode: "edit_all" }), `dcset-ui-${writerId}`, labId);
const writerToken = (await call("POST", "/api/auth/login", { email: wEmail, password: pw })).body.token;

// The owner names one approver on the first manual
const manuals = (await call("GET", `/api/labs/${labId}/veritapolicy/manuals`, undefined, token)).body.manuals || [];
const manualId = manuals[0]?.id;
const named = await call("POST", `/api/labs/${labId}/veritapolicy/manuals/${manualId}/approvers`, { requiredRole: "medical_director", userId: ownerId }, token);
check("setup: an owner, a Staff-role writer signed in, an approver named on the first manual", !!token && !!writerToken && named.status === 201, `writer ${!!writerToken} approver ${named.status}`);

const browser = await chromium.launch();
const openAs = async (tk, opts = {}) => {
  const context = await browser.newContext({ viewport: opts.viewport || { width: 1300, height: 950 }, colorScheme: opts.colorScheme || "light" });
  const page = await context.newPage();
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, tk]);
  await page.evaluate(([t, u, l, s]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u.user || u)); localStorage.setItem("veritas_active_lab_id", String(l)); localStorage.setItem("theme", s); }, [tk, me, labId, opts.colorScheme || "light"]);
  await page.goto(`${BASE}/labs/${labId}/veritapolicy-app/my-policies`, { waitUntil: "networkidle" });
  if (opts.colorScheme === "dark") await page.evaluate(() => document.documentElement.classList.add("dark"));
  return page;
};
const openApprovers = async (page) => {
  await page.getByRole("button", { name: /Manual approvers/ }).waitFor({ timeout: 20000 });
  await page.getByRole("button", { name: /Manual approvers/ }).click();
  await page.getByText("Manual approvers").first().waitFor({ timeout: 10000 });
  await page.getByText(/Medical Director|medical_director/i).first().waitFor({ timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(600);
};
const openDocTypes = async (page) => {
  // Close the Manual approvers dialog first (its overlay would take the click).
  if (await page.getByRole("dialog").count()) {
    await page.getByRole("dialog").getByRole("button", { name: "Close" }).first().click().catch(() => {});
    await page.getByRole("dialog").waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  }
  await page.waitForTimeout(300);
  await page.getByTestId("doc-types-open").click();
  await page.getByTestId("minor-revision-select").waitFor({ timeout: 10000 });
  await page.waitForTimeout(600);
};

// Selectors that exist before this change too (the button by its name, Remove by its title, Add by its name), so the same
// check run on main fails on what it checks rather than on a missing test id. The note is new, so it has its own test id.
// S1, S2: the Staff-role writer
const wp = await openAs(writerToken);
await openApprovers(wp);
const wRemove = await wp.getByRole("dialog").getByTitle("Remove").count();
const wAddRow = await wp.getByRole("dialog").getByRole("button", { name: "Add", exact: true }).count();
const wNote = ((await wp.getByTestId("approver-admin-note").textContent().catch(() => "")) || "").trim();
const wListed = await wp.getByText(/Riley Owner/).count();
check("S1. the writer sees the approver, with no Remove, no Add row, and the note", wListed >= 1 && wRemove === 0 && wAddRow === 0 && wNote === NOTE, JSON.stringify({ wListed, wRemove, wAddRow, wNote }));
await wp.screenshot({ path: `${OUT}/writer-approvers.png` });
await openDocTypes(wp);
const wSelDisabled = await wp.getByTestId("minor-revision-select").isDisabled();
const wSelText = ((await wp.getByTestId("minor-revision-select").textContent()) || "").trim();
const wRevNote = ((await wp.getByTestId("minor-revision-admin-note").textContent().catch(() => "")) || "").trim();
check("S2. the writer sees the lab's minor-revision rule, can't change it, and has the note", wSelDisabled && wSelText === "Staff read and sign again" && wRevNote === NOTE, JSON.stringify({ wSelDisabled, wSelText, wRevNote }));
await wp.getByTestId("minor-revision-setting").screenshot({ path: `${OUT}/writer-minor-revisions.png` });

// O1, O2: the owner
const op = await openAs(token);
await openApprovers(op);
const oRemove = await op.getByRole("dialog").getByTitle("Remove").count();
const oAddRow = await op.getByRole("dialog").getByRole("button", { name: "Add", exact: true }).count();
const oNote = await op.getByTestId("approver-admin-note").count();
const before = sql("SELECT COUNT(*) AS n FROM policy_manual_approvers WHERE lab_id = ?", labId).n;
const roleTrigger = op.getByRole("dialog").getByRole("combobox").nth(1);
await roleTrigger.click();
await op.getByRole("option").nth(1).click();
const memberTrigger = op.getByRole("dialog").getByRole("combobox").nth(2);
await memberTrigger.click();
await op.getByRole("option", { name: /Sam Writer/ }).click();
await op.getByRole("dialog").getByRole("button", { name: "Add", exact: true }).click();
await op.waitForTimeout(1500);
const after = sql("SELECT COUNT(*) AS n FROM policy_manual_approvers WHERE lab_id = ?", labId).n;
check("O1. the owner has Remove and Add and no note, and adding an approver from the dialog saves it", oRemove >= 1 && oAddRow === 1 && oNote === 0 && after === before + 1, JSON.stringify({ oRemove, oAddRow, oNote, before, after }));
await op.screenshot({ path: `${OUT}/owner-approvers.png` });
await openDocTypes(op);
const oSelDisabled = await op.getByTestId("minor-revision-select").isDisabled();
const oRevNote = await op.getByTestId("minor-revision-admin-note").count();
await op.getByTestId("minor-revision-select").click();
await op.getByRole("option", { name: /Signatures carry forward/ }).click();
await op.waitForTimeout(1200);
const saved = (await call("GET", `/api/labs/${labId}/veritapolicy/settings/minor-revisions`, undefined, token)).body.carryForward;
check("O2. the owner can change the minor-revision rule (no note), and the change saves", !oSelDisabled && oRevNote === 0 && saved === true, JSON.stringify({ oSelDisabled, oRevNote, saved }));
await op.getByTestId("minor-revision-setting").screenshot({ path: `${OUT}/owner-minor-revisions.png` });

// D1: dark mode
const dp = await openAs(writerToken, { colorScheme: "dark" });
await openApprovers(dp);
// The note is the dialog's muted text; in dark mode it must read against the dialog's dark background (WCAG AA, 4.5:1).
const colors = await dp.getByTestId("approver-admin-note").evaluate((el) => {
  let bg = "rgba(0, 0, 0, 0)", n = el;
  while (n && /rgba\(0, 0, 0, 0\)|transparent/.test(bg)) { bg = getComputedStyle(n).backgroundColor; n = n.parentElement; }
  return { fg: getComputedStyle(el).color, bg };
}).catch(() => ({ fg: "", bg: "" }));
const lum = (c) => { const v = (c.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map((x) => Number(x) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
const lf = lum(colors.fg), lb = lum(colors.bg);
const ratio = (Math.max(lf, lb) + 0.05) / (Math.min(lf, lb) + 0.05);
check("D1. dark mode: the writer's note is lighter than the dark dialog and reads at 4.5:1 or better", lf > lb && ratio >= 4.5, `${colors.fg} on ${colors.bg}, ${ratio.toFixed(2)}:1`);
await dp.screenshot({ path: `${OUT}/writer-approvers-dark.png` });

// P1: phone width
const pp = await openAs(writerToken, { viewport: { width: 390, height: 844 } });
await openApprovers(pp);
const box = await pp.getByRole("dialog").boundingBox().catch(() => null);
const pNote = await pp.getByTestId("approver-admin-note").isVisible().catch(() => false);
check("P1. phone (390 px): the dialog fits the screen and shows the note", !!box && box.x >= 0 && box.x + box.width <= 391 && pNote, JSON.stringify({ box, pNote }));
await pp.screenshot({ path: `${OUT}/writer-approvers-phone.png` });

await browser.close();
console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
