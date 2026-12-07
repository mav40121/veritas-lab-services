// scripts/verify-maintain-review-summary-ui.mjs
//
// Browser receipt for the monthly maintenance review summary and sending it for sign-off (B29, 2026-12-07). On a local server with a
// scratch DB and a mailer that writes to a file (OUTBOX), a made-up owner, a made-up medical director, a made-up editor, a view-only seat,
// and made-up records for last month:
//   U1. the review page opens on the email's month (?review=YYYY-MM) with the summary above the records: the headline and the totals
//   U2. the full summary, record by record, opens under it: days missed, the failed step with no corrective action, the reading out of range
//   U3. an editor opens Send for sign-off: the people who can sign, picked by checkbox, and no box to type an address
//   U4. sending goes to the one person picked, with the PDF; the page says when it went and to how many
//   U5. a second send of the same month within the hour is refused in plain words
//   U6. a view-only seat has no Send for sign-off
//   D1. dark mode and phone width (390 px): the summary and the dialog read and the page does not overflow
// Run: PW_BASE=http://127.0.0.1:<port> SCRATCH_DB=<db> OUTBOX=<file> OUT=<dir> node scripts/verify-maintain-review-summary-ui.mjs
import fs from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".", OUTBOX = process.env.OUTBOX;
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, path, body, token) => {
  const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a); } finally { db.close(); } };
const outbox = () => (fs.existsSync(OUTBOX) ? fs.readFileSync(OUTBOX, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const pw = ["Summary", "Ui", "77!"].join("-");
const stamp = Date.now();
const now = new Date().toISOString();
const email = `summaryui-owner-${stamp}@example.com`;
const owner = await call("POST", "/api/auth/register", { email, password: pw, name: "Riley Owner", hipaa_acknowledged: true });
const token = owner.body.token;
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Summary Test Lab", plan: "hospital", isWarehouse: true })).body.labId;
sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital' WHERE email = ?", email);
sql("UPDATE labs SET is_demo = 0, clia_number = '99D0999999' WHERE id = ?", labId);
const ownerId = sql("SELECT owner_user_id AS o FROM labs WHERE id = ?", labId).o;
const addPerson = async (tag, name, mode) => {
  const e = `summaryui-${tag}-${stamp}@example.com`;
  const reg = await call("POST", "/api/auth/register", { email: e, password: pw, name, hipaa_acknowledged: true });
  const id = Number(reg.body.user?.id);
  sql("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', 'active', 1, ?, ?, ?)", labId, id, now, now, now);
  sql("UPDATE users SET lab_id = ?, has_completed_onboarding = 1, onboarding_seen = 1, email_verification_pending = 0 WHERE id = ?", labId, id);
  sql(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, 'active')`, ownerId, e, id, now, now, `{"mode":"${mode}"}`, `summaryui-${tag}-${stamp}`, labId);
  sql("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?", id);
  return { id, email: e, token: (await call("POST", "/api/auth/login", { email: e, password: pw })).body.token };
};
const editor = await addPerson("editor", "Eddie Editor", "edit_all");
const md = await addPerson("md", "Morgan Director", "view_all");
const viewer = await addPerson("viewer", "Val Viewer", "view_all");
sql("UPDATE labs SET medical_director_email = ? WHERE id = ?", md.email, labId);

// Made-up records for last month
const today = new Date();
const month = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
const days = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0)).getUTCDate();
const dd = (d) => `${month}-${String(d).padStart(2, "0")}`;
const L = `/api/labs/${labId}`;
const analyzer = (await call("POST", `${L}/equipment`, { instrument_name: "Made-up analyzer", location: "Core lab", pm_interval_days: 180, next_due_date: "2099-06-01" }, token)).body.id;
const centrifuge = (await call("POST", `${L}/equipment`, { instrument_name: "Made-up centrifuge", next_due_date: "2099-06-01" }, token)).body.id;
sql("UPDATE lab_equipment SET created_at = '2026-01-01T00:00:00.000Z' WHERE lab_id = ?", labId);
const S = `${L}/equipment/${analyzer}/schedules`;
const daily = (await call("POST", S, { name: "Daily check", schedule_type: "function_check", frequency: "daily", steps: [{ step_text: "Background count", kind: "value", max_value: 10 }] }, token)).body;
sql("UPDATE equipment_schedules SET starts_on = ? WHERE id = ?", dd(20), daily.id);
for (let d = 20; d <= days; d += 1) {
  if (d === 22) continue;
  await call("POST", `${S}/${daily.id}/complete`, { done_on: dd(d), version_id: daily.checklist.version_id, answers: [{ step_id: daily.checklist.steps[0].id, value: d === 24 ? 14 : 3, corrective_action: d === 24 ? "Flushed and repeated" : null }] }, token);
}
sql(`UPDATE equipment_checklist_results SET corrective_action = NULL WHERE id IN (SELECT r.id FROM equipment_checklist_results r JOIN equipment_schedule_completions c ON c.id = r.completion_id WHERE c.schedule_id = ? AND r.result = 'fail')`, daily.id);
const fridge = (await call("POST", `${L}/temp-logs/units`, { name: "Made-up refrigerator", location: "Core lab", min_value: 2, max_value: 8, readings_per_day: 1 }, token)).body.id;
sql("UPDATE temp_log_units SET created_at = '2026-01-01T00:00:00.000Z' WHERE id = ?", fridge);
for (let d = 1; d <= days; d += 1) {
  const value = d === 5 ? 12 : 4;
  sql("INSERT INTO temp_log_readings (lab_id, unit_id, reading_date, reading_time, value, in_range, initials, corrective_action, created_at) VALUES (?, ?, ?, '08:00', ?, ?, 'MU', NULL, ?)", labId, fridge, dd(d), value, value > 8 ? 0 : 1, `${dd(d)}T12:00:00.000Z`);
}
await call("POST", `${L}/maintain-reviews`, { month, items: [{ type: "equipment", id: centrifuge }], typed_signature: "Morgan Director", password: pw }, md.token);

const browser = await chromium.launch();
const openAs = async (tk, path, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1300, height: 1000 }, colorScheme: opts.dark ? "dark" : "light" });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, tk]);
  await page.evaluate(([t, u, l, dark]) => {
    localStorage.setItem("veritas_token", t);
    localStorage.setItem("veritas_user", JSON.stringify(u.user || u));
    localStorage.setItem("veritas_active_lab_id", String(l));
    localStorage.setItem("theme", dark ? "dark" : "light");
  }, [tk, me, labId, !!opts.dark]);
  await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
  return page;
};
const PAGE = `/labs/${labId}/equipment-app?review=${month}`;
const openSummary = async (page) => {
  await page.getByTestId("review-summary").waitFor({ timeout: 20000 });
  await page.getByTestId("monthly-review-panel").scrollIntoViewIfNeeded();
};
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);

// The editor: the summary, the full summary, the send dialog, a send, and a second one refused
{
  const page = await openAs(editor.token, PAGE);
  await openSummary(page);
  check("U1. the page opens on the email's month", (await page.getByTestId("review-month").innerText()) === month);
  const head = await page.getByTestId("review-summary-headline").innerText();
  check("U1. the headline: two records not signed and the open items", /2 of 3 records are not signed, with 3 open items to look at/.test(head), head);
  const totals = await page.getByTestId("review-summary-totals").innerText();
  check("U1. the totals: signed, missed, the failed step and the reading out of range", /Records signed\s+1 of 3/.test(totals) && /Schedules with days missed\s+1 \(1 day with no record\)/.test(totals) && /Failed checklist steps\s+1, 1 without a corrective action/.test(totals) && /Readings out of range\s+1, 1 without a corrective action/.test(totals), totals);
  await page.getByTestId("review-summary-details").locator("summary").click();
  const detail = await page.getByTestId(`review-summary-item-equipment-${analyzer}`).innerText();
  const fr = await page.getByTestId(`review-summary-item-temp_unit-${fridge}`).innerText();
  check("U2. record by record: the day missed and the failed step with no corrective action", new RegExp(`Daily check: 1 day with no record: ${Number(month.slice(5))}/22`).test(detail) && /Background count; no corrective action recorded/.test(detail), detail);
  check("U2. the reading out of range, and the signed centrifuge says who signed", /12 °C; no corrective action recorded/.test(fr) && /Signed .* by Morgan Director, Medical director/.test(await page.getByTestId(`review-summary-item-equipment-${centrifuge}`).innerText()), fr);
  check("U2. no staff initials or typed corrective action on the page's summary", !/Flushed|\bMU\b/.test(await page.getByTestId("review-summary").innerText()));
  await page.getByTestId("monthly-review-panel").screenshot({ path: `${OUT}/summary-light.png` });
  await page.getByTestId("review-send-open").click();
  await page.getByTestId("review-send-list").waitFor({ timeout: 15000 }); await page.waitForTimeout(500); // the dialog fades in
  const dialog = await page.getByTestId("review-send-dialog").innerText();
  check("U3. the dialog lists the people who can sign, to pick by checkbox, with no address box", /Morgan Director/.test(dialog) && !/Eddie Editor|Val Viewer/.test(dialog) && await page.getByTestId("review-send-dialog").locator("input[type=email], input[type=text], textarea").count() === 0, dialog);
  await page.screenshot({ path: `${OUT}/send-dialog-light.png` });
  await page.getByTestId("review-send").click();
  await page.getByTestId("review-last-sent").waitFor({ timeout: 30000 });
  const sent = outbox();
  check("U4. it goes to the one person picked, with the summary PDF attached", sent.length === 1 && sent[0].to === md.email && sent[0].attachments[0]?.filename === `VeritaMaintain_Review_Summary_${month}.pdf` && sent[0].attachments[0].bytes > 5000, JSON.stringify(sent.map((m) => [m.to, m.attachments])));
  check("U4. the page says when it went and to how many", /Last sent for sign-off .* to 1 person/.test(await page.getByTestId("review-last-sent").innerText()));
  check("U4. the send is audited", !!sql("SELECT id FROM audit_log WHERE module = 'veritamaintain' AND entity_type = 'monthly_review_sent' AND user_id = ? AND entity_id = ?", editor.id, month));
  await page.getByTestId("monthly-review-panel").screenshot({ path: `${OUT}/summary-sent-light.png` });
  await page.getByTestId("review-send-open").click();
  await page.getByTestId("review-send-list").waitFor({ timeout: 15000 });
  await page.getByTestId("review-send").click();
  const refused = await page.getByText("went out less than an hour ago", { exact: false }).first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
  check("U5. a second send within the hour is refused in plain words", refused && outbox().length === 1);
  await page.context().close();
}

// A view-only seat
{
  const page = await openAs(viewer.token, PAGE);
  await openSummary(page);
  check("U6. a view-only seat reads the summary and has no Send for sign-off", (await page.getByTestId("review-summary-headline").count()) === 1 && (await page.getByTestId("review-send-open").count()) === 0);
  await page.context().close();
}

// Dark mode and phone width
for (const [tag, opts] of [["dark", { dark: true }], ["phone", { viewport: { width: 390, height: 844 } }], ["phone-dark", { dark: true, viewport: { width: 390, height: 844 } }]]) {
  const page = await openAs(editor.token, PAGE, opts);
  await openSummary(page);
  await page.getByTestId("review-summary-details").locator("summary").click();
  check(`D1. ${tag}: the page does not overflow`, await noOverflow(page));
  await page.getByTestId("review-summary").screenshot({ path: `${OUT}/summary-${tag}.png` });
  await page.getByTestId("review-send-open").click();
  await page.getByTestId("review-send-list").waitFor({ timeout: 15000 }); await page.waitForTimeout(500);
  check(`D1. ${tag}: the send dialog fits`, await page.getByTestId("review-send-dialog").evaluate((el) => el.scrollWidth <= el.clientWidth + 1) && await noOverflow(page));
  await page.screenshot({ path: `${OUT}/send-dialog-${tag}.png` });
  await page.context().close();
}

await browser.close();
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
