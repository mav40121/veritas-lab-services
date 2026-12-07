// tests/integration/maintain-review-summary.test.ts
//
// STANDING integration test for the monthly maintenance review summary (B29, 2026-12-07; server/maintainReviewSummary.ts,
// server/maintainReviewSummaryPdf.ts, server/maintainReviewDue.ts, POST /api/labs/:labId/maintain-reviews/send):
//   1. The summary's numbers match the made-up month: a daily schedule with days missed, a schedule past due, a failed step with its
//      corrective action and one without, readings out of range with and without, a unit short of readings, a vendor PM waiting for its
//      report, one item signed and two not. Instrument names, counts, dates and step text only: no staff name, no typed action.
//   2. The 5th of the month: only when the lab has it on, only while last month's review is open (a month all signed sends nothing, as
//      before), only to the people who can sign, the totals in the body, the summary as an attached PDF and a button to the review.
//      Before B29 the email said only how many records were open (the gap): now it carries the summary itself. Sent from the page, a
//      month all signed with nothing to look at is one line with nothing attached.
//   3. Send for sign-off now: needs VeritaMaintain edit (a view-only seat, a Staff login, another lab and Veritas support are refused);
//      only people on the signer list (an address or a member who can't sign is refused); once per lab per month per hour, the monthly
//      email included; an audit row with who, when, the month and how many; nothing kept when nothing went out.
//   4. The new table is classified for Download all records and the customer purge.
//
// Boots the REAL routes against a throwaway SQLite DB (made-up rows only). The mailer is the stub every notice test uses (readSignMailer.send).
// Run: npm run test:maintain-review-summary. SAMPLES=<dir> saves the PDF and a rendered email body there.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import { createRequire } from "node:module";
import { registerRoutes } from "../../server/routes";
import { db } from "../../server/db";
import { EXPORT_TABLES } from "../../server/exportAllTables";
import { purgeRule } from "../../server/customerPurge";
import { runMaintainReviewDueEmails } from "../../server/maintainReviewDue";
import { readSignMailer } from "../../server/policyReadSign";
import { buildReviewSummaryHTML } from "../../server/maintainReviewSummaryPdf";

(globalThis as any).require ??= createRequire(import.meta.url);

// An em or en dash, written by code point so this file holds neither.
const DASH = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}

async function main() {
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET!;
  const PW = ["Summary", "rec", "77!"].join("-");
  const now = new Date().toISOString();
  const call = async (method: string, p: string, body?: unknown, token?: string) => {
    const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  const mkLab = async (tag: string) => {
    const email = `summary-${tag}-${Date.now()}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name: `Owner ${tag}`, hipaa_acknowledged: true });
    const prov = await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: `Summary Lab ${tag}`, plan: "hospital", isWarehouse: true });
    sqlite.prepare("UPDATE labs SET is_demo = 0 WHERE id = ?").run(prov.body.labId);
    return { email, token: reg.body.token as string, labId: prov.body.labId as number, userId: Number(reg.body.user?.id ?? reg.body.id) };
  };
  const mail: any[] = [];
  const realSend = readSignMailer.send;
  readSignMailer.pauseMs = 0;
  readSignMailer.send = async (m: any) => { mail.push(m); };
  const samples = process.env.SAMPLES || "";

  try {
    const A = await mkLab("a"), B = await mkLab("b"), Q = await mkLab("q");
    const addPerson = async (lab: { labId: number; userId: number }, tag: string, kind: "editor" | "staff" | "viewer", name: string) => {
      const email = `summary-${tag}-${Date.now()}@example.com`;
      const reg = await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true });
      const userId = Number(reg.body.user?.id ?? reg.body.id);
      sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?,?, 'staff','active',1,?,?,?)").run(lab.labId, userId, now, now, now);
      sqlite.prepare("UPDATE users SET lab_id = ?, email_verification_pending = 0 WHERE id = ?").run(lab.labId, userId);
      if (kind === "staff") {
        const sl = (sqlite.prepare("SELECT id FROM staff_labs WHERE tier2_lab_id = ?").get(lab.labId) as any)?.id
          ?? Number(sqlite.prepare("INSERT INTO staff_labs (user_id, lab_name, clia_number, tier2_lab_id, created_at, updated_at) VALUES (?, 'Made-up', '99D0000000', ?, ?, ?)").run(lab.userId, lab.labId, now, now).lastInsertRowid);
        const emp = Number(sqlite.prepare("INSERT INTO staff_employees (lab_id, tier2_lab_id, user_id, last_name, first_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'Made', 'active', ?, ?)").run(sl, lab.labId, lab.userId, tag, now, now).lastInsertRowid);
        sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, status, seat_type, lab_id, staff_employee_id, permissions, invited_at, accepted_at) VALUES (?, ?, ?, 'active', 'staff_portal', ?, ?, '{"mode":"view_all"}', ?, ?)`).run(lab.userId, email, userId, lab.labId, emp, now, now);
      } else {
        sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, 'active')`)
          .run(lab.userId, email, userId, now, now, kind === "editor" ? '{"mode":"edit_all"}' : '{"mode":"view_all"}', `summary-${tag}-${Date.now()}`, lab.labId);
      }
      sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
      return { email, userId, name, token: (await call("POST", "/api/auth/login", { email, password: PW })).body.token as string };
    };
    const editor = await addPerson(A, "editor", "editor", "Edie Editor");
    const staff = await addPerson(A, "staff", "staff", "Stan Stafford");
    const viewer = await addPerson(A, "viewer", "viewer", "Vic Viewer");
    const md = await addPerson(A, "md", "viewer", "Morgan Director");
    const gs = await addPerson(A, "gs", "editor", "Gale Supervisor");
    sqlite.prepare("UPDATE labs SET medical_director_email = ? WHERE id = ?").run(md.email, A.labId);
    sqlite.prepare("INSERT INTO director_delegations (lab_id, delegate_user_id, delegate_name, position, complexity_scope, responsibilities_json, status, created_at, updated_at) VALUES (?, ?, 'Gale Supervisor', 'general_supervisor', 'high', '{\"equipment_record_review\":true}', 'active', ?, ?)").run(A.labId, gs.userId, now, now);
    const L = `/api/labs/${A.labId}`;
    const month = "2026-09";

    // ── The made-up month ──
    const mk = async (body: any, lab = L, token = A.token) => (await call("POST", `${lab}/equipment`, body, token)).body.id as number;
    const analyzer = await mk({ instrument_name: "Made-up analyzer", location: "Core lab", pm_interval_days: 180, next_due_date: "2027-06-01" });
    const centrifuge = await mk({ instrument_name: "Made-up centrifuge", next_due_date: "2027-06-01" });
    sqlite.prepare("UPDATE lab_equipment SET created_at = '2026-01-01T00:00:00.000Z' WHERE lab_id = ?").run(A.labId);
    const S = `${L}/equipment/${analyzer}/schedules`;
    const daily = (await call("POST", S, { name: "Daily check", schedule_type: "function_check", frequency: "daily", steps: [{ step_text: "Background count", kind: "value", max_value: 10 }] }, editor.token)).body;
    await call("POST", S, { name: "Monthly clean", schedule_type: "service", frequency: "monthly", next_due_date: "2026-09-15" }, editor.token);
    sqlite.prepare("UPDATE equipment_schedules SET starts_on = '2026-09-20' WHERE id = ?").run(daily.id);
    for (let day = 20; day <= 30; day += 1) {
      if (day === 22 || day === 23) continue;
      const value = day === 24 ? 14 : day === 26 ? 15 : 3;
      const action = day === 24 ? "Flushed and repeated" : day === 26 ? "Rerun after flush" : null;
      await call("POST", `${S}/${daily.id}/complete`, { done_on: `2026-09-${day}`, version_id: daily.checklist.version_id, answers: [{ step_id: daily.checklist.steps[0].id, value, corrective_action: action }] }, staff.token);
    }
    // A failed step with no corrective action: the screen requires one, so only an older or moved record can have none.
    const day26 = sqlite.prepare(`SELECT r.id FROM equipment_checklist_results r JOIN equipment_schedule_completions c ON c.id = r.completion_id JOIN equipment_maintenance_events e ON e.id = c.event_id WHERE c.schedule_id = ? AND e.event_date = '2026-09-26'`).get(daily.id) as any;
    sqlite.prepare("UPDATE equipment_checklist_results SET corrective_action = NULL WHERE id = ?").run(day26.id);
    await call("PUT", `${L}/equipment-settings`, { require_vendor_report: true }, editor.token);
    const vendorPm = await call("POST", `${L}/equipment/${analyzer}/events`, { event_type: "preventive_maintenance", event_date: "2026-09-12", by_vendor: true, vendor_company: "Made-up Service Co", vendor_technician: "Tess Technician" }, staff.token);
    const fridge = (await call("POST", `${L}/temp-logs/units`, { name: "Made-up refrigerator", min_value: 2, max_value: 8, readings_per_day: 1 }, A.token)).body.id;
    sqlite.prepare("UPDATE temp_log_units SET created_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(fridge);
    const reading = sqlite.prepare("INSERT INTO temp_log_readings (lab_id, unit_id, reading_date, reading_time, value, in_range, initials, corrective_action, recorded_by_name, created_at) VALUES (?, ?, ?, '08:00', ?, ?, 'SQ', ?, 'Stan Stafford', ?)");
    for (let d = 1; d <= 30; d += 1) {
      if (d === 10) continue;
      const day = `2026-09-${String(d).padStart(2, "0")}`;
      const value = d === 5 ? 12 : d === 7 ? 10 : 4;
      reading.run(A.labId, fridge, day, value, d === 5 || d === 7 ? 0 : 1, d === 5 ? "Moved contents to the backup unit" : null, `${day}T12:00:00.000Z`);
    }
    const signedOne = await call("POST", `${L}/maintain-reviews`, { month, items: [{ type: "equipment", id: centrifuge }], typed_signature: "Gale Supervisor", password: PW }, gs.token);

    // ── 1. The summary ──
    const got = await call("GET", `${L}/maintain-reviews?month=${month}`, undefined, A.token);
    const s = got.body.summary;
    const t = s?.totals || {};
    check("1. the fixture holds: a waiting vendor PM, and one item signed", vendorPm.body.awaiting_vendor_report_event === true && signedOne.status === 201, `${JSON.stringify(vendorPm.body).slice(0, 120)} ${signedOne.status}`);
    check("1. three records, one signed and two not", t.records === 3 && t.signed === 1 && t.not_signed === 2, JSON.stringify(t));
    check("1. the daily schedule's two days missed, and the monthly one past due", t.missed_schedules === 1 && t.missed_days === 2 && t.overdue === 1, JSON.stringify(t));
    check("1. two failed steps, one without its corrective action", t.failed_steps === 2 && t.failed_steps_without_action === 1, JSON.stringify(t));
    check("1. two readings out of range, one without its corrective action, and a day short", t.out_of_range === 2 && t.out_of_range_without_action === 1 && t.short_days === 1, JSON.stringify(t));
    check("1. one vendor PM waiting for its report, none for a signature", t.vendor_waiting_report === 1 && t.vendor_waiting_signature === 0, JSON.stringify(t));
    check("1. maintenance done counted: 9 function checks, 1 PM, 29 readings", t.entries === 39, String(t.entries));
    check("1. the open items total: missed, past due, short, the step and reading with no action, the vendor PM", t.attention === 6 && s.quiet === false, JSON.stringify(t));
    const item = (key: string) => s.items.find((i: any) => i.key === key);
    const an = item(`equipment-${analyzer}`), ce = item(`equipment-${centrifuge}`), fr = item(`temp_unit-${fridge}`);
    const values = (i: any) => i.lines.map((l: any) => `${l.label}: ${l.value}`);
    const done = (i: any, label: string) => i.done.find((d: any) => d.label === label)?.count;
    check("1. the analyzer's maintenance by type", an.done.length === 2 && done(an, "Function check") === 9 && done(an, "Preventive maintenance") === 1 && done(fr, "Readings") === 29 && ce.done.length === 0, JSON.stringify([an.done, fr.done, ce.done]));
    check("1. ... its lines name the days and the schedule", values(an).includes("Days missed: Daily check: 2 days with no record: 9/22, 9/23") && values(an).includes("Past due: Monthly clean was due 2026-09-15 and is not recorded as done"), JSON.stringify(values(an)));
    check("1. ... each failed step and whether it has its action", values(an).includes("Failed step: 2026-09-24, Daily check: Background count; corrective action recorded") && values(an).includes("Failed step: 2026-09-26, Daily check: Background count; no corrective action recorded"), JSON.stringify(values(an)));
    check("1. ... the vendor PM waiting", values(an).includes("Vendor PM waiting: 2026-09-12: for the vendor report") && an.signed === null, JSON.stringify(values(an)));
    check("1. the refrigerator's readings out of range and the day short", values(fr).includes("Out of range: 2026-09-05 08:00: 12 °C; corrective action recorded") && values(fr).includes("Out of range: 2026-09-07 08:00: 10 °C; no corrective action recorded") && values(fr).includes("Days short of readings: 1: 9/10"), JSON.stringify(values(fr)));
    check("1. the signed centrifuge says who signed, as what and when", ce.signed?.by === "Gale Supervisor" && /Designee/.test(ce.signed?.as) && /^\d{4}-\d{2}-\d{2}$/.test(ce.signed?.on) && ce.attention === 0, JSON.stringify(ce.signed));
    const text = JSON.stringify(s) + buildReviewSummaryHTML(s);
    check("1. no staff name, initials, vendor person or typed corrective action", !/Stan|Stafford|Edie|Vic Viewer|Tess|Made-up Service|Flushed|Rerun|Moved contents|"SQ"/.test(text), (text.match(/.{40}(Stan|Stafford|Edie|Tess|Made-up Service|Flushed|Rerun|Moved contents).{20}/) || [""])[0]);
    check("1. the PDF's page holds every instrument and the lab's CLIA line", /Made-up analyzer/.test(text) && /Made-up refrigerator/.test(text) && /CLIA:/.test(text) && /medical director or designee/.test(text) && !DASH.test(buildReviewSummaryHTML(s)));
    const rawItem = (type: string, id: number) => got.body.items.find((i: any) => i.type === type && i.id === id);
    check("1. the review's own notes no longer say every failure has its action when one doesn't", rawItem("equipment", analyzer).notes.includes("Daily check: 2 failed steps, 1 without a corrective action") && rawItem("temp_unit", fridge).notes.includes("2 out of range, 1 without a corrective action"), JSON.stringify([rawItem("equipment", analyzer).notes, rawItem("temp_unit", fridge).notes]));
    const asStaff = await call("GET", `${L}/maintain-reviews?month=${month}`, undefined, staff.token);
    check("1. a Staff login reads the same summary, with no coworker's name in it", asStaff.status === 200 && asStaff.body.summary?.totals?.records === 3 && !/Stan|Edie|Vic Viewer/.test(JSON.stringify(asStaff.body.summary)));
    check("1. another lab can't read it", [403, 404].includes((await call("GET", `${L}/maintain-reviews?month=${month}`, undefined, B.token)).status));

    // ── 2. The 5th of the month ──
    const at = (iso: string) => runMaintainReviewDueEmails(sqlite, new Date(iso));
    check("2. off: nothing goes out", (await at("2026-10-06T18:00:00Z")).labs === 0 && mail.length === 0);
    await call("PUT", `${L}/equipment-settings`, { review_due_email: true }, editor.token);
    // A second lab with one instrument, signed by its medical director, nothing else in the month.
    const QL = `/api/labs/${Q.labId}`;
    const scope = await mk({ instrument_name: "Made-up microscope", next_due_date: "2027-06-01" }, QL, Q.token);
    sqlite.prepare("UPDATE lab_equipment SET created_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(scope);
    sqlite.prepare("UPDATE labs SET medical_director_email = ? WHERE id = ?").run(Q.email, Q.labId);
    const qSigned = await call("POST", `${QL}/maintain-reviews`, { month, items: [{ type: "equipment", id: scope }], typed_signature: "Owner q", password: PW }, Q.token);
    await call("PUT", `${QL}/equipment-settings`, { review_due_email: true }, Q.token);
    const run = await at("2026-10-06T18:00:00Z");
    const toA = mail.filter((m) => m.to !== Q.email);
    check("2. on: once to each person who can sign, nobody else", run.emailed === 2 && run.due === 1 && JSON.stringify(toA.map((m) => m.to).sort()) === JSON.stringify([md.email, gs.email].sort()), `${JSON.stringify(run)} ${JSON.stringify(mail.map((m) => m.to))}`);
    check("2. a month all signed sends nothing, as before: no email, no claim, no send row", qSigned.status === 201 && !mail.some((m) => m.to === Q.email)
      && (sqlite.prepare("SELECT review_due_last_period AS p FROM maintain_settings WHERE lab_id = ?").get(Q.labId) as any).p === null
      && (sqlite.prepare("SELECT COUNT(*) AS n FROM maintain_review_sends WHERE lab_id = ?").get(Q.labId) as any).n === 0, `${qSigned.status} ${JSON.stringify(mail.map((m) => m.to))}`);
    const m0 = toA[0];
    const pdf: Buffer | undefined = m0?.attachments?.[0]?.content;
    check("2. the summary goes as an attached PDF", m0?.attachments?.length === 1 && m0.attachments[0].filename === "VeritaMaintain_Review_Summary_2026-09.pdf" && !!pdf && pdf.subarray(0, 5).toString() === "%PDF-" && pdf.length > 5000, `${m0?.attachments?.[0]?.filename} ${pdf?.length}`);
    const { PDFDocument } = await import("pdf-lib");
    const doc = pdf ? await PDFDocument.load(pdf) : null;
    check("2. ... a real PDF with the author stamp", !!doc && doc.getPageCount() >= 1 && /Perplexity Computer/.test(doc.getAuthor() || ""), `${doc?.getPageCount()} ${doc?.getAuthor()}`);
    check("2. the body carries the totals and the button to the month's review", /September 2026/.test(m0.subject) && /is due/.test(m0.subject) && /2 of 3 records are not signed/.test(m0.html) && /Records signed/.test(m0.html) && /1 of 3/.test(m0.html)
      && /Failed checklist steps/.test(m0.html) && /2, 1 without a corrective action/.test(m0.html) && m0.html.includes(`/labs/${A.labId}/equipment-app?review=2026-09`) && /Open the review and sign/.test(m0.html)
      && /only while last month's review is open/.test(m0.html), m0?.html);
    check("2. the body names no record or person, and signing stays in the application", !/Made-up|Stan|Edie|Gale|Morgan/.test(m0.html) && /not by replying/.test(m0.html) && !DASH.test(m0.html + m0.subject));
    const sends = sqlite.prepare("SELECT * FROM maintain_review_sends WHERE lab_id = ? AND period = ?").all(A.labId, month) as any[];
    check("2. the send is written down, as the monthly email, with no sender", sends.length === 1 && sends[0].source === "monthly" && sends[0].sent_by_user_id === null && sends[0].sent === 2 && sends[0].recipients === 2, JSON.stringify(sends));
    const due = sqlite.prepare("SELECT after_json FROM audit_log WHERE module = 'veritamaintain' AND entity_type = 'monthly_review_due_email' AND entity_id = ?").all(month).map((r: any) => JSON.parse(r.after_json)).find((a: any) => a.lab_id === A.labId);
    check("2. and audited: the month, how many open and that the PDF went", due?.pdf === true && due?.open === 2 && due?.sent === 2 && due?.open_items === 6, JSON.stringify(due));
    // The one-line body is for a send from the page: that lab's medical director sends its all-signed month to themself.
    const qSend = await call("POST", `${QL}/maintain-reviews/send`, { month, recipient_user_ids: [Q.userId] }, Q.token);
    const toQ = mail.filter((m) => m.to === Q.email);
    check("2. sent from the page, a month all signed with nothing to look at is one line, nothing attached", qSend.status === 201 && toQ.length === 1 && !toQ[0].attachments && /is signed, and nothing in it needs attention/.test(toQ[0].html) && (toQ[0].html.match(/<div>/g) || []).length === 1, `${qSend.status} ${toQ[0]?.html}`);
    if (samples) {
      fs.mkdirSync(samples, { recursive: true });
      fs.writeFileSync(path.join(samples, "VeritaMaintain_Review_Summary_2026-09.pdf"), pdf!);
      const wrap = (title: string, html: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body style="font-family:Arial,sans-serif;font-size:14px;max-width:640px;margin:24px auto">${html}</body></html>`;
      fs.writeFileSync(path.join(samples, "email-body-summary.html"), wrap(m0.subject, m0.html));
      fs.writeFileSync(path.join(samples, "email-body-one-line.html"), wrap(toQ[0].subject, toQ[0].html));
      fs.writeFileSync(path.join(samples, "summary-page.html"), buildReviewSummaryHTML(s));
      console.log(`INFO  samples saved in ${samples}`);
    }
    await at("2026-10-20T18:00:00Z");
    check("2. once a month", mail.length === 3);
    await call("PUT", `${L}/equipment-settings`, { review_due_email: false }, editor.token);
    await call("PUT", `${QL}/equipment-settings`, { review_due_email: false }, Q.token);
    check("2. turned off again, the next month sends nothing", (await at("2026-11-06T18:00:00Z")).labs === 0 && mail.length === 3);

    // ── 3. Send for sign-off now ──
    const SEND = `${L}/maintain-reviews/send`;
    const signers = await call("GET", `${L}/maintain-reviews/signers`, undefined, editor.token);
    check("3. an editor sees who can sign: the medical director and the designee", signers.status === 200 && JSON.stringify(signers.body.signers.map((p: any) => p.user_id).sort()) === JSON.stringify([md.userId, gs.userId].sort()), JSON.stringify(signers.body));
    check("3. a view-only seat and a Staff login can't read that list", (await call("GET", `${L}/maintain-reviews/signers`, undefined, viewer.token)).status === 403 && (await call("GET", `${L}/maintain-reviews/signers`, undefined, staff.token)).status === 403);
    const to = (ids: number[], m = month) => ({ month: m, recipient_user_ids: ids });
    check("3. a view-only seat can't send", (await call("POST", SEND, to([md.userId]), viewer.token)).status === 403);
    check("3. a Staff login can't send", (await call("POST", SEND, to([md.userId]), staff.token)).status === 403);
    check("3. another lab can't send this lab's", [403, 404].includes((await call("POST", SEND, to([md.userId]), B.token)).status));
    const support = await mkLab("support");
    sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id = ?").run(support.userId);
    const bySupport = await call("POST", SEND, to([md.userId]), support.token);
    check("3. Veritas support can't send", bySupport.status === 403 && bySupport.body.code === "VLS_SUPPORT_CANNOT_SIGN", JSON.stringify(bySupport.body));
    check("3. a typed address is refused: only people picked from the list", (await call("POST", SEND, { month, recipients: ["someone@example.com"] }, editor.token)).body.code === "PICK_RECIPIENTS"
      && (await call("POST", SEND, { month, recipient_user_ids: ["someone@example.com"] }, editor.token)).body.code === "NOT_A_SIGNER");
    check("3. a member who can't sign is refused, and so is a person from another lab", (await call("POST", SEND, to([md.userId, editor.userId]), editor.token)).body.code === "NOT_A_SIGNER" && (await call("POST", SEND, to([B.userId]), editor.token)).body.code === "NOT_A_SIGNER");
    check("3. a bad or future month is refused", (await call("POST", SEND, to([md.userId], "2026-13"), editor.token)).status === 400 && (await call("POST", SEND, to([md.userId], "2099-01"), editor.token)).status === 400);
    check("3. nothing above sent anything", mail.length === 3);
    const recent = await call("POST", SEND, to([md.userId]), editor.token);
    check("3. the monthly email counts: the month went out less than an hour ago", recent.status === 429 && recent.body.code === "SENT_RECENTLY", `${recent.status} ${JSON.stringify(recent.body)}`);
    const age = () => sqlite.prepare("UPDATE maintain_review_sends SET created_at = datetime('now', '-61 minutes') WHERE lab_id = ?").run(A.labId);
    age();
    readSignMailer.send = async () => { throw new Error("made-up failure"); };
    const failed = await call("POST", SEND, to([md.userId]), editor.token);
    check("3. when nothing could be sent it says so and keeps nothing, so it can be tried again", failed.status === 502 && failed.body.code === "SEND_FAILED" && (sqlite.prepare("SELECT COUNT(*) AS n FROM maintain_review_sends WHERE lab_id = ? AND source = 'manual'").get(A.labId) as any).n === 0, JSON.stringify(failed.body));
    readSignMailer.send = async (m: any) => { mail.push(m); };
    const sent = await call("POST", SEND, to([md.userId]), editor.token);
    const last = mail[mail.length - 1];
    check("3. an editor sends it to the person picked, with the PDF", sent.status === 201 && sent.body.sent === 1 && mail.length === 4 && last.to === md.email && last.attachments?.length === 1 && /Someone in your lab sent this summary/.test(last.html), `${sent.status} ${JSON.stringify(sent.body)}`);
    const auditRow = sqlite.prepare("SELECT * FROM audit_log WHERE module = 'veritamaintain' AND entity_type = 'monthly_review_sent' ORDER BY id DESC LIMIT 1").get() as any;
    const after = JSON.parse(auditRow?.after_json || "{}");
    check("3. audited: who, when, the month and how many", auditRow?.user_id === editor.userId && !!auditRow?.created_at && auditRow?.entity_id === month && after.recipients === 1 && after.lab_id === A.labId && !JSON.stringify(after).includes(md.email), JSON.stringify(auditRow));
    const again = await call("POST", SEND, to([gs.userId]), editor.token);
    check("3. once per lab per month per hour", again.status === 429 && again.body.code === "SENT_RECENTLY" && mail.length === 4);
    const october = await call("POST", SEND, to([gs.userId], "2026-10"), editor.token);
    check("3. another month isn't held by it", october.status === 201 && mail.length === 5 && mail[4].to === gs.email, `${october.status} ${JSON.stringify(october.body)}`);
    age();
    const later = await call("POST", SEND, to([md.userId, gs.userId]), editor.token);
    check("3. an hour later it can go again, to both", later.status === 201 && later.body.sent === 2 && mail.length === 7);
    const page = await call("GET", `${L}/maintain-reviews?month=${month}`, undefined, staff.token);
    check("3. the page says when it last went out and to how many, with no name", page.body.last_sent?.recipients === 2 && page.body.last_sent?.source === "manual" && !/Edie|editor/i.test(JSON.stringify(page.body.last_sent)), JSON.stringify(page.body.last_sent));
    check("3. the owner can send too", (await call("POST", SEND, to([md.userId], "2026-08"), A.token)).status === 201);

    // ── 4. The new table ──
    check("4. boot adds the table", (sqlite.prepare("PRAGMA table_info(maintain_review_sends)").all() as any[]).length >= 9);
    check("4. it is in Download all records and the customer purge", !!(EXPORT_TABLES as any).maintain_review_sends && purgeRule("maintain_review_sends")?.kind === "delete", JSON.stringify(purgeRule("maintain_review_sends")));
  } finally {
    readSignMailer.send = realSend;
    server.close();
  }
  console.log(failures ? `${failures} FAIL` : "ALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
