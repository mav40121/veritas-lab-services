// scripts/verify-competency-employee-due-emails-ui.mjs
//
// Browser receipt for B16c, each person emailed their own competency due dates (server/competencyEmployeeDueEmails.ts,
// client/src/components/CompetencyEmployeeDueEmailsCard.tsx). On a local production build with a scratch DB, a made-up owner,
// two made-up Staff logins, one made-up person with no sign-in, and a made-up editor:
//   E1. the owner sees the card on VeritaComp, Off, with how many people can and can't be emailed
//   E2. the owner turns it on with a 60-day first notice; the toast says so; a reload keeps it
//   E3. an editor who isn't the owner or an admin sees it read-only, with no switch
//   E4. dark mode: the card's words are light text; phone width: nothing overflows sideways
//   E5. the email a Staff login would get, rendered: her own items, dates and sign-in link, nobody else's
// Run: PW_BASE=http://localhost:5198 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-competency-employee-due-emails-ui.mjs
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, path, body, token) => {
  const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid; } finally { db.close(); } };
const pw = ["Due", "Mail", "77!"].join("-");
const stamp = Date.now();
const now = new Date().toISOString();
const DAY = "2026-06-15"; // the day the email is rendered for; every date below is fixed against it

// A made-up owner and lab
const email = `empdue-owner-${stamp}@example.com`;
const owner = await call("POST", "/api/auth/register", { email, password: pw, name: "Riley Owner", hipaa_acknowledged: true });
const token = owner.body.token;
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Due Email Test Lab", plan: "hospital" })).body.labId;
sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital' WHERE email = ?", email);
sql("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?", labId);
const ownerId = sql("SELECT owner_user_id AS o FROM labs WHERE id = ?", labId).o;
await call("POST", `/api/labs/${labId}/staff/lab`, { labName: "Due Email Test Lab", cliaNumber: "22D7791001", accreditationBody: "CLIA_ONLY", complexity: "high" }, token);
const person = async (last, first) => Number((await call("POST", `/api/labs/${labId}/staff/employees`, { lastName: last, firstName: first, title: "Made-up Tech", highestComplexity: "H", performsTesting: true, hireDate: "2019-03-01" }, token)).body.id);
const annStaff = await person("Example", "Annika"), zedStaff = await person("Sample", "Zebulon"), niaStaff = await person("Nosign", "Nia");

// Two made-up Staff logins, linked to their roster rows
const staffLogin = async (tag, rosterId) => {
  const e = `empdue-${tag}-${stamp}@example.com`;
  const u = await call("POST", "/api/auth/register", { email: e, password: pw, name: `Made Up ${tag}`, hipaa_acknowledged: true });
  const id = Number(u.body?.user?.id);
  sql("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', 'active', 1, ?, ?, ?)", labId, id, now, now, now);
  sql(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id) VALUES (?, ?, ?, ?, ?, 'active', '{"mode":"view_all"}', ?, ?, 'staff_portal', ?)`, ownerId, e, id, now, now, `empdue-${tag}-${stamp}`, labId, rosterId);
  return { email: e, id };
};
const ann = await staffLogin("annika", annStaff);
await staffLogin("zebulon", zedStaff);

// Methods and dates: Annika one method due in 30 days and one 10 days overdue; Zebulon one 14 days overdue; Nia overdue, no sign-in.
const mapId = (await call("POST", `/api/labs/${labId}/veritamap/maps`, { name: "Core" }, token)).body.id;
await call("POST", `/api/admin/veritamap/seed-map?secret=${ADMIN}`, { mapId, defaultActive: 1, instruments: [
  { name: "Made-up Analyzer One", category: "Chemistry", tests: [{ analyte: "Sodium", specialty: "Routine Chemistry", complexity: "MODERATE", active: 1 }] },
  { name: "Made-up Analyzer Two", category: "Hematology", tests: [{ analyte: "Sed Rate", specialty: "Hematology", complexity: "MODERATE", active: 1 }] },
  { name: "Made-up Analyzer Three", category: "Coagulation", tests: [{ analyte: "PT", specialty: "Hematology", complexity: "MODERATE", active: 1 }] },
] });
const inst = (n) => sql("SELECT id FROM veritamap_instruments WHERE instrument_name = ? AND map_id = ?", n, mapId).id;
const signInitial = (emp, name, date) => {
  sql("INSERT INTO staff_employee_instruments (employee_id, instrument_id, created_at) VALUES (?, ?, ?)", emp, inst(name), now);
  sql("INSERT INTO competency_method_signoffs (lab_id, staff_employee_id, instrument_id, milestone, signed_date, signer_name, signer_role, complexity, determination, created_at) VALUES (?, ?, ?, 'initial', ?, 'Casey Tate', 'TC', 'MODERATE', 'pass', ?)", labId, emp, inst(name), date, now);
};
signInitial(annStaff, "Made-up Analyzer One", "2026-01-15");
signInitial(annStaff, "Made-up Analyzer Two", "2025-12-05");
signInitial(zedStaff, "Made-up Analyzer Three", "2025-12-01");
sql("INSERT INTO staff_competency_schedules (employee_id, lab_id, initial_completed_at, six_month_due_at) VALUES (?, (SELECT lab_id FROM staff_employees WHERE id = ?), '2025-12-01', '2026-06-01')", niaStaff, niaStaff);

// A made-up editor: an edit seat, not an owner or admin
const editorEmail = `empdue-editor-${stamp}@example.com`;
const editor = await call("POST", "/api/auth/register", { email: editorEmail, password: pw, name: "Eddie Editor", hipaa_acknowledged: true });
const editorId = Number(editor.body?.user?.id);
sql("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', 'active', 1, ?, ?, ?)", labId, editorId, now, now, now);
sql("UPDATE users SET lab_id = ?, has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", labId, editorId);
sql(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type) VALUES (?, ?, ?, ?, ?, 'active', '{"mode":"edit_all"}', ?, ?, 'active')`, ownerId, editorEmail, editorId, now, now, `empdue-ed-${stamp}`, labId);
sql("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?", editorId);
const editorToken = (await call("POST", "/api/auth/login", { email: editorEmail, password: pw })).body.token;

const browser = await chromium.launch();
const openAs = async (tk, path, opts = {}) => {
  const page = await (await browser.newContext({ viewport: opts.viewport || { width: 1300, height: 950 } })).newPage();
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, tk]);
  await page.evaluate(([t, u, l]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u.user || u)); localStorage.setItem("veritas_active_lab_id", String(l)); }, [tk, me, labId]);
  await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
  return page;
};
const COMP = `/labs/${labId}/veritacomp-app`;

// E1
const page = await openAs(token, COMP);
const card = page.getByTestId("employee-due-emails-card");
await card.waitFor({ timeout: 20000 }).catch(() => {});
check("E1a. the owner sees the card on VeritaComp", await card.isVisible());
check("E1b. it starts Off", ((await page.getByTestId("employee-due-emails-status").textContent().catch(() => "")) || "").trim() === "Off");
const reach = (await page.getByTestId("employee-due-emails-reach").textContent().catch(() => "")) || "";
check("E1c. it says how many people can and can't be emailed", /On the roster: 3 people\. 2 can sign in and would be emailed; 1 can't and won't be\./.test(reach), reach);
await card.scrollIntoViewIfNeeded();
await card.screenshot({ path: `${OUT}/empdue-card-off-light.png` });

// E2
await page.getByTestId("employee-due-emails-enabled").click();
await page.getByTestId("employee-due-emails-lead").selectOption("60");
await page.getByTestId("employee-due-emails-save").click();
const toast = page.getByText("Each person will be emailed their own due dates").first();
await toast.waitFor({ timeout: 10000 }).catch(() => {});
check("E2a. saving turns it on, and the toast says so", await toast.isVisible());
await page.getByTestId("employee-due-emails-status").filter({ hasText: "On" }).waitFor({ timeout: 10000 }).catch(() => {});
check("E2b. the card reads On", ((await page.getByTestId("employee-due-emails-status").textContent().catch(() => "")) || "").trim() === "On");
const stored = sql("SELECT competency_employee_emails AS e, competency_employee_lead_days AS d FROM labs WHERE id = ?", labId);
check("E2c. the lab's setting is stored: on, 60 days", stored.e === 1 && stored.d === 60, JSON.stringify(stored));
await page.reload({ waitUntil: "networkidle" });
await page.getByTestId("employee-due-emails-card").waitFor({ timeout: 20000 }).catch(() => {});
check("E2d. after a reload it is still On, 60 days", ((await page.getByTestId("employee-due-emails-status").textContent().catch(() => "")) || "").trim() === "On"
  && (await page.getByTestId("employee-due-emails-lead").inputValue().catch(() => "")) === "60");
await page.getByTestId("employee-due-emails-card").scrollIntoViewIfNeeded();
await page.getByTestId("employee-due-emails-card").screenshot({ path: `${OUT}/empdue-card-on-light.png` });

// E3
const ed = await openAs(editorToken, COMP);
const edCard = ed.getByTestId("employee-due-emails-card");
await edCard.waitFor({ timeout: 20000 }).catch(() => {});
const edValue = (await ed.getByTestId("employee-due-emails-value").textContent().catch(() => "")) || "";
check("E3a. an editor sees it read-only: what it is, and who can change it", /On, first notice 60 days before the due date\./.test(edValue) && /Only the lab's owner or an admin can change this\./.test(edValue), edValue);
check("E3b. an editor has no switch, no Save, and no counts", (await ed.getByTestId("employee-due-emails-enabled").count()) === 0 && (await ed.getByTestId("employee-due-emails-save").count()) === 0 && (await ed.getByTestId("employee-due-emails-reach").count()) === 0);

// E4
const dark = await openAs(token, COMP);
await dark.evaluate(() => document.documentElement.classList.add("dark"));
const darkCard = dark.getByTestId("employee-due-emails-card");
await darkCard.waitFor({ timeout: 20000 }).catch(() => {});
await darkCard.scrollIntoViewIfNeeded();
const helpColor = await dark.getByTestId("employee-due-emails-help").evaluate((el) => getComputedStyle(el).color).catch(() => "");
const titleColor = await darkCard.locator("span.font-semibold").first().evaluate((el) => getComputedStyle(el).color).catch(() => "");
const neighbourHelp = await dark.getByTestId("nt-frequency-help").evaluate((el) => getComputedStyle(el).color).catch(() => "");
const ch = (c) => (c.match(/[\d.]+/g) || []).map(Number);
check("E4a. dark mode: the title is light text, and the help is the same muted text as the card beside it", ch(titleColor)[0] > 150 && helpColor !== "" && helpColor === neighbourHelp && ch(helpColor)[0] > 100, `${titleColor} / ${helpColor} / neighbour ${neighbourHelp}`);
await darkCard.screenshot({ path: `${OUT}/empdue-card-on-dark.png` });
const phone = await openAs(token, COMP, { viewport: { width: 390, height: 844 } });
await phone.evaluate(() => document.documentElement.classList.add("dark"));
const phoneCard = phone.getByTestId("employee-due-emails-card");
await phoneCard.waitFor({ timeout: 20000 }).catch(() => {});
await phoneCard.scrollIntoViewIfNeeded();
const fit = await phone.evaluate(() => {
  const c = document.querySelector('[data-testid="employee-due-emails-card"]');
  return { card: c ? c.scrollWidth - c.clientWidth : -1, page: document.documentElement.scrollWidth - window.innerWidth };
});
check("E4b. on a phone the card does not overflow sideways", fit.card <= 0 && fit.page <= 0, JSON.stringify(fit));
await phoneCard.screenshot({ path: `${OUT}/empdue-card-phone-dark.png` });

// E5: the email, as the job would send it on DAY (nothing is sent; scripts/render-employee-due-email.mts only plans)
const raw = execFileSync("npx", ["tsx", "scripts/render-employee-due-email.mts", String(labId), DAY], { env: { ...process.env, DB_PATH: process.env.SCRATCH_DB }, encoding: "utf8", shell: true });
const planned = JSON.parse(raw.trim().split(/\r?\n/).pop());
const mine = planned.plans.find((p) => p.to === ann.email);
check("E5a. two emails planned, one per Staff login; the person with no sign-in gets none", planned.plans.length === 2 && planned.noSignIn === 1, JSON.stringify(planned.plans.map((p) => p.to)));
check("E5b. Annika's email lists her two methods with their dates, and no one else", !!mine && /Made-up Analyzer Two\): overdue by 10 days \(was due 6\/5\/2026\)/.test(mine.text) && /Made-up Analyzer One\): due in 30 days \(7\/15\/2026\)/.test(mine.text) && !/Zebulon|Sample|Analyzer Three|Nia/.test(mine.text + mine.html), mine?.text);
const mail = await (await browser.newContext({ viewport: { width: 760, height: 700 } })).newPage();
await mail.setContent(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${mine?.subject ?? ""}</title></head><body style="margin:24px;background:#FFFFFF">`
  + `<p style="font:12px Arial;color:#7A7974;margin:0 0 12px">To: ${mine?.to ?? ""}<br>Subject: ${mine?.subject ?? ""}</p>${mine?.html ?? ""}</body></html>`);
const link = await mail.locator("a").first().getAttribute("href").catch(() => "");
check("E5c. the rendered email's button links to her own record", (link || "").endsWith(`/labs/${labId}/veritacomp-app/employee/${annStaff}`), link || "");
await mail.screenshot({ path: `${OUT}/empdue-email-light.png`, fullPage: true });

await browser.close();
console.log(failures ? `${failures} FAIL` : "ALL PASS");
process.exit(failures ? 1 : 0);
