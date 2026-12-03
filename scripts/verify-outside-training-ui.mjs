// scripts/verify-outside-training-ui.mjs
//
// Browser receipt for outside training records with certificate files and the bulk import (B16b; server/outsideTraining.ts).
// On a local production build with a scratch DB: made-up people, a made-up lab, made-up files only.
//   T1. an editor adds a CE credit with its provider, expiration and certificate file (Add waits for the no-patient-information confirmation)
//   T2. the record lists the file with who and when; it opens as a download; a second file is attached and removed with a reason
//   T3. the Import tab: choose a CSV, match its columns, preview (ready, duplicate, can't be placed, with reasons), choose the people the
//       roster doesn't settle, preview again, import; the result and the import on file; the person's card says where the record came from
//   T4. the mapping is remembered: a second file maps itself
//   T5. take the import back with a reason
//   T6. a Staff login adds to their own record with a file, removes only their own file, and gets no Import tab
//   T7. a view-only reviewer opens the files, gets no Add, Attach or Remove, and reads the imports without the upload
//   T8. dark mode and phone width: no sideways scroll
// Screenshots b16b_*.png. Run: PW_BASE=http://localhost:5247 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-outside-training-ui.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail && !cond ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const withDb = (fn) => { const db = new Database(process.env.SCRATCH_DB); db.pragma("foreign_keys = OFF"); try { return fn(db); } finally { db.close(); } };
const sql = (q, ...a) => withDb((db) => (/^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid));
const rows = (q, ...a) => withDb((db) => db.prepare(q).all(...a));
const insert = (table, values) => withDb((db) => {
  const row = { ...values };
  for (const c of db.prepare(`PRAGMA table_info(${table})`).all()) if (c.notnull && c.dflt_value == null && !(c.name in row) && c.name !== "id") row[c.name] = /_at$|date/i.test(c.name) ? "2026-11-10T00:00:00Z" : /INT|REAL/.test(c.type) ? 0 : "made-up";
  const keys = Object.keys(row);
  return Number(db.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map((k) => "@" + k).join(",")})`).run(row).lastInsertRowid);
});
const pw = ["Outside", "Train", "77!"].join("-");
const stamp = Date.now();
const register = async (tag, name) => {
  const email = `b16b-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital' WHERE email = ?", email);
  return { email, name, token: r.body.token, id: sql("SELECT id FROM users WHERE email = ?", email).id };
};
const member = (lab, u, role = "staff") => sql("INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, '{}', 'active', 0, datetime('now'), datetime('now'), datetime('now'))", lab, u.id, role);

// Made-up people and a made-up lab on the scratch DB only
const owner = await register("owner", "Avery Owner"), editor = await register("editor", "Ed Editor"), staff = await register("staff", "Stef Staff"), reviewer = await register("reviewer", "Vic Viewer");
const A = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: "Alder Creek Lab", plan: "hospital" })).body.labId;
sql("UPDATE labs SET has_completed_onboarding = 1, lab_name = 'Alder Creek Lab', clia_number = ?, is_demo = 0, plan = 'hospital', subscription_status = 'active' WHERE id = ?", `22D${String(stamp % 10000000).padStart(7, "0")}`, A);
member(A, editor); member(A, staff); member(A, reviewer);
const staffLab = sql("SELECT id FROM staff_labs WHERE tier2_lab_id = ?", A)?.id ?? insert("staff_labs", { user_id: owner.id, tier2_lab_id: A, lab_name: "Alder Creek Lab" });
const person = (first, last) => insert("staff_employees", { user_id: owner.id, lab_id: staffLab, tier2_lab_id: A, first_name: first, last_name: last, status: "active", title: "Medical Laboratory Scientist" });
const STEF = person("Stef", "Staff"), CORA = person("Cora", "Coworker"), DANA1 = person("Dana", "Dup"), DANA2 = person("Dana", "Dup"), IVO = person("Ivo", "Imported");
const seat = (u, type, perms, roster = null) => insert("user_seats", { owner_user_id: owner.id, seat_email: u.email, seat_user_id: u.id, status: "active", permissions: JSON.stringify(perms), invite_token: `b16b-${stamp}-${u.id}`, lab_id: A, seat_type: type, staff_employee_id: roster, invited_at: "2026-11-01", accepted_at: "2026-11-01" });
seat(editor, "active", { mode: "edit_all" }); seat(staff, "staff_portal", {}, STEF); seat(reviewer, "view_only", { mode: "view_all" });
void DANA1;

const PDF = { name: "Made-up hematology certificate.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 made-up certificate of completion, hematology case studies") };
const PNG = { name: "Made-up completion badge.png", mimeType: "image/png", buffer: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("made-up")]) };
const header = "Learner Email,Learner Name,Course Title,Provider,Completed On,CEUs,Expires,Certificate URL";
const csvRows = [
  `${staff.email},Stef Staff,Made-up Chemistry Update,Made-up Learning Co,03/01/2026,1.5,,https://example.com/certs/chem-1`,
  `,"Coworker, Cora",Made-up Safety Annual,Made-up Learning Co,03/02/2026,1,03/02/2027,`,
  `,Dana Dup,Made-up Micro Review,Made-up Learning Co,03/03/2026,2,,`,
  `pat.unknown@example.com,Pat Unknown,Made-up Micro Review,Made-up Learning Co,03/03/2026,2,,`,
  `,"Coworker, Cora",Made-up Safety Annual,Made-up Learning Co,03/02/2026,1,03/02/2027,`,
  `,Cora Coworker,Made-up Lab Math,Made-up Learning Co,31/12/2026,1,,`,
  `,Ivo Imported,Made-up Coag Webinar,Made-up Learning Co,04/01/2026,2.25,,`,
];
const CSV = { name: "Made-up LMS completions Q1.csv", mimeType: "text/csv", buffer: Buffer.from([header, ...csvRows].join("\r\n") + "\r\n") };
const CSV2 = { name: "Made-up LMS completions Q2.csv", mimeType: "text/csv", buffer: Buffer.from([header, `${staff.email},Stef Staff,Made-up Blood Bank Refresher,Made-up Learning Co,05/04/2026,1,,`].join("\r\n") + "\r\n") };

const browser = await chromium.launch();
const openAs = async (who, p, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1440, height: 950 }, colorScheme: opts.colorScheme || "light", acceptDownloads: true });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => check("no page error", false, String(e)));
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, who.token]);
  await page.evaluate(([t, u, l, dark]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u.user || u)); localStorage.setItem("veritas_active_lab_id", String(l)); if (dark) { localStorage.setItem("theme", "dark"); localStorage.setItem("vite-ui-theme", "dark"); localStorage.setItem("veritas-theme", "dark"); } }, [who.token, me, A, opts.colorScheme === "dark"]);
  await page.goto(`${BASE}${p}`, { waitUntil: "networkidle" });
  if (opts.colorScheme === "dark") await page.evaluate(() => document.documentElement.classList.add("dark"));
  return page;
};
const tid = (id) => `[data-testid="${id}"]`;
const text = async (page, s) => (await page.locator(s).first().innerText()).replace(/\s+/g, " ").trim();
const until = async (fn, ms = 10000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 150)); } return false; };
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
// What sticks out past the right edge, outermost first, for the report when the sideways check fails.
const widest = (page) => page.evaluate(() => {
  const w = document.documentElement.clientWidth, out = [];
  for (const el of document.querySelectorAll("body *")) {
    const r = el.getBoundingClientRect(), pr = el.parentElement?.getBoundingClientRect();
    if (r.width > 0 && r.right > w + 1 && !(pr && pr.right > w + 1)) out.push(`${el.tagName.toLowerCase()}[${String(el.getAttribute("data-testid") || el.className).slice(0, 60)}] right ${Math.round(r.right)}`);
  }
  return out.slice(0, 5).join("; ");
});
const RECORD = (emp) => `/labs/${A}/veritastaff-app/${emp}`, CE = `/labs/${A}/veritastaff-app?tab=ce`;
const recordsOf = (emp) => rows("SELECT * FROM staff_employee_documents WHERE employee_id = ? AND doc_type = 'ce_credit' ORDER BY id", emp);
const filesOf = (doc) => rows("SELECT * FROM outside_training_files WHERE document_id = ? ORDER BY id", doc);
const shot = async (page, name) => page.screenshot({ path: `${OUT}/b16b_${name}.png` });
const toCard = async (page, sel) => { await page.locator(sel).first().evaluate((el) => el.scrollIntoView({ block: "start" })); await page.evaluate(() => window.scrollBy(0, -140)); };

// ── T1: a CE credit with its certificate file ──────────────────────────────
let page = await openAs(editor, RECORD(STEF));
await page.waitForSelector(tid("ce-add-credit"), { timeout: 30000 });
await toCard(page, tid("ce-add-credit"));
await page.click(tid("ce-add-credit"));
await page.waitForSelector(tid("ce-add-dialog"));
await page.fill(tid("ce-add-title"), "Made-up Hematology Case Studies");
await page.fill(tid("ce-add-provider"), "Made-up CE Provider");
await page.fill(tid("ce-add-credits"), "2");
await page.fill(tid("ce-add-date"), "2026-06-01");
await page.fill(tid("ce-add-expiration"), "2028-06-01");
await page.setInputFiles(tid("ce-add-file"), [PDF]);
check("T1. choosing a file asks for the no-patient-information confirmation", /I confirm this file contains no protected health information \(PHI\)/.test(await text(page, tid("ce-add-dialog"))));
await page.click(tid("ce-add-save"));
check("T1. Add waits for the confirmation", await until(async () => /Confirm the file contains no patient information/.test(await text(page, tid("ce-add-dialog")))) && recordsOf(STEF).length === 0);
await shot(page, "add_credit_dialog_light");
await page.click(tid("ce-add-ack"));
await page.click(tid("ce-add-save"));
check("T1. the record and its file are stored, with no link needed", await until(() => recordsOf(STEF).length === 1 && filesOf(recordsOf(STEF)[0].id).length === 1) && recordsOf(STEF)[0].url === "" && recordsOf(STEF)[0].course_provider === "Made-up CE Provider" && recordsOf(STEF)[0].expiration_date === "2028-06-01" && filesOf(recordsOf(STEF)[0].id)[0].hipaa_acknowledged === 1);
const rec = recordsOf(STEF)[0], f1 = filesOf(rec.id)[0];

// ── T2: listed, opened, a second file attached and removed ─────────────────
await page.waitForSelector(tid(`certificate-file-${f1.id}`), { timeout: 15000 });
const entry = await text(page, tid(`ce-entry-${rec.id}`));
check("T2. the record shows its course, provider, expiration and certificate with who added it", /Made-up Hematology Case Studies/.test(entry) && /Made-up CE Provider/.test(entry) && /expires 2028-06-01/.test(entry) && /hematology certificate\.pdf/.test(entry) && /added by Ed Editor/.test(entry), entry);
const [dl] = await Promise.all([page.waitForEvent("download"), page.click(tid(`certificate-file-open-${f1.id}`))]);
const dlPath = path.join(OUT, "b16b_download_check.bin");
await dl.saveAs(dlPath);
check("T2. the certificate opens as a download, the same bytes", dl.suggestedFilename() === PDF.name && fs.readFileSync(dlPath).equals(PDF.buffer), dl.suggestedFilename());
fs.rmSync(dlPath, { force: true });
await page.click(tid(`ce-attach-${rec.id}`));
await page.waitForSelector(tid("attach-certificate-dialog"));
check("T2. Upload waits for a file and the confirmation", await page.locator(tid("attach-certificate-send")).isDisabled());
await page.setInputFiles(tid("attach-certificate-input"), [PNG]);
await page.click(tid("attach-certificate-ack"));
await page.click(tid("attach-certificate-send"));
check("T2. a second file on the same record", await until(() => filesOf(rec.id).length === 2));
const f2 = filesOf(rec.id)[1];
await page.waitForSelector(tid(`certificate-file-${f2.id}`), { timeout: 15000 });
await toCard(page, tid(`ce-entry-${rec.id}`));
await shot(page, "record_with_certificate_light");
await page.click(tid(`certificate-file-remove-${f2.id}`));
await page.waitForSelector(tid("certificate-file-remove-dialog"));
await page.fill(tid("certificate-file-remove-dialog-reason"), "Made-up: the badge isn't the certificate");
await page.click(tid("certificate-file-remove-dialog-confirm"));
check("T2. removed with a reason: it stops showing; the row keeps who, when and why, not the bytes", await until(async () => (await page.locator(tid(`certificate-file-${f2.id}`)).count()) === 0) && !!filesOf(rec.id)[1].removed_at && filesOf(rec.id)[1].removal_reason === "Made-up: the badge isn't the certificate" && filesOf(rec.id)[1].file_data === null);

// ── T3: the import ─────────────────────────────────────────────────────────
page = await openAs(editor, CE);
await page.waitForSelector(tid("ce-tab-import"), { timeout: 30000 });
await page.click(tid("ce-tab-import"));
await page.waitForSelector(tid("ot-import-file"), { timeout: 15000 });
await page.setInputFiles(tid("ot-import-file"), [CSV]);
await page.waitForSelector(tid("ot-import-mapping"), { timeout: 15000 });
check("T3. the file's columns and first rows show; nothing is chosen for a lab's first file", /7 rows under row 1/.test(await text(page, tid("ot-import-mapping"))) && (await page.locator(tid("ot-import-col-course")).inputValue()) === "" && (await page.locator(tid("ot-import-sample")).count()) === 1);
for (const [k, v] of [["email", "Learner Email"], ["name", "Learner Name"], ["course", "Course Title"], ["provider", "Provider"], ["completed", "Completed On"], ["credits", "CEUs"], ["expiration", "Expires"], ["link", "Certificate URL"]]) await page.selectOption(tid(`ot-import-col-${k}`), v);
await toCard(page, tid("ot-import-mapping"));
await shot(page, "import_mapping_light");
await page.click(tid("ot-import-preview"));
await page.waitForSelector(tid("ot-import-result"), { timeout: 15000 });
const counts = async () => [await text(page, tid("ot-import-count-ready")), await text(page, tid("ot-import-count-duplicate")), await text(page, tid("ot-import-count-unplaced"))].map((s) => s.split(" ")[0]).join("/");
check("T3. preview: 3 ready, 1 duplicate, 3 can't be placed", (await counts()) === "3/1/3", await counts());
check("T3. nothing is stored by the preview", recordsOf(CORA).length === 0 && sql("SELECT COUNT(*) AS n FROM outside_training_imports").n === 0);
const peopleText = await text(page, tid("ot-import-people"));
check("T3. the people the roster doesn't settle are listed to choose: two people named Dana Dup, and someone not on the roster", /Dana Dup/.test(peopleText) && /matches 2 people/.test(peopleText) && /Pat Unknown/.test(peopleText) && /not on the roster/.test(peopleText), peopleText);
await page.click(tid("ot-import-count-unplaced"));
const unplacedText = await text(page, tid("ot-import-rows"));
check("T3. each row that can't be placed says why", /matches 2 people/.test(unplacedText) && /isn't matched to anyone/.test(unplacedText) && /can't be read as month, day, year/.test(unplacedText), unplacedText);
await page.selectOption(tid("ot-import-choose-n:dana dup"), String(DANA2));
await page.selectOption(tid("ot-import-choose-e:pat.unknown@example.com"), "0");
await page.click(tid("ot-import-people-apply"));
check("T3. preview again with the choices: Dana is placed, Pat is left out", await until(async () => (await counts()) === "4/1/2"), await counts());
await page.click(tid("ot-import-count-ready"));
await toCard(page, tid("ot-import-result"));
await shot(page, "import_preview_light");
await page.click(tid("ot-import-count-duplicate"));
check("T3. the duplicate says it repeats a row of the file", /The same as row 3 of this file/.test(await text(page, tid("ot-import-rows"))));
await page.click(tid("ot-import-run"));
await page.waitForSelector(tid("ot-import-done"), { timeout: 15000 });
check("T3. import: the result names what went in and what was left out", /4 records imported for 4 people\. 1 duplicate and 2 that couldn't be placed were left out\./.test(await text(page, tid("ot-import-done"))), await text(page, tid("ot-import-done")));
const imp = sql("SELECT * FROM outside_training_imports ORDER BY id DESC LIMIT 1");
check("T3. the records are on the people's records, from the file's rows", recordsOf(CORA).length === 1 && recordsOf(DANA2).length === 1 && recordsOf(IVO).length === 1 && recordsOf(STEF).length === 2 && rows("SELECT import_row FROM staff_employee_documents WHERE import_id = ? ORDER BY import_row", imp.id).map((r) => r.import_row).join() === "2,3,4,8");
await page.waitForSelector(tid(`ot-import-${imp.id}`), { timeout: 15000 });
check("T3. the import is on file with who and when", /Made-up LMS completions Q1\.csv/.test(await text(page, tid(`ot-import-${imp.id}`))) && /Imported by Ed Editor/.test(await text(page, tid(`ot-import-${imp.id}`))));
await toCard(page, tid("ot-import-done"));
await shot(page, "import_result_light");
page = await openAs(editor, RECORD(CORA));
const coraRec = recordsOf(CORA)[0];
await page.waitForSelector(tid(`ce-entry-imported-${coraRec.id}`), { timeout: 30000 });
check("T3. the person's CE card says the record came from the file, and counts it", /Imported from Made-up LMS completions Q1\.csv, row 3\./.test(await text(page, tid(`ce-entry-imported-${coraRec.id}`))) && /1 \/ 36 credits/.test(await page.locator("body").innerText()));

// ── T4: the mapping is remembered ──────────────────────────────────────────
page = await openAs(editor, CE);
await page.click(tid("ce-tab-import"));
await page.setInputFiles(tid("ot-import-file"), [CSV2]);
await page.waitForSelector(tid("ot-import-mapping"), { timeout: 15000 });
check("T4. a second file maps itself from the lab's last mapping", (await page.locator(tid("ot-import-col-course")).inputValue()) === "Course Title" && (await page.locator(tid("ot-import-col-email")).inputValue()) === "Learner Email" && /used last time/.test(await text(page, tid("ot-import-mapping"))));

// ── T5: take the import back ───────────────────────────────────────────────
await page.click(tid(`ot-import-undo-${imp.id}`));
await page.waitForSelector(tid("ot-import-undo-dialog"));
check("T5. the dialog says how many records go", /4 records from Made-up LMS completions Q1\.csv will be removed/.test(await text(page, tid("ot-import-undo-dialog"))), await text(page, tid("ot-import-undo-dialog")));
await page.fill(tid("ot-import-undo-dialog-reason"), "Made-up: loaded the wrong quarter");
await page.click(tid("ot-import-undo-dialog-confirm"));
check("T5. taken back: the records are gone and the import says who, when and why", await until(() => !!sql("SELECT undone_at FROM outside_training_imports WHERE id = ?", imp.id).undone_at) && recordsOf(CORA).length === 0 && recordsOf(STEF).length === 1);
check("T5. the list says so", await until(async () => /Taken back by Ed Editor/.test(await text(page, tid(`ot-import-${imp.id}`)))));

// ── T6: a Staff login ──────────────────────────────────────────────────────
page = await openAs(staff, RECORD(STEF));
await page.waitForSelector(tid("ce-add-credit"), { timeout: 30000 });
check("T6. a Staff login can add to their own record", await page.locator(tid("ce-add-credit")).isEnabled());
check("T6. and sees the lab's certificate without the editor's name", /added by your lab/.test(await text(page, tid(`certificate-file-${f1.id}`))) && !/Ed Editor/.test(await text(page, tid(`ce-entry-${rec.id}`))) && (await page.locator(tid(`certificate-file-remove-${f1.id}`)).count()) === 0);
await toCard(page, tid("ce-add-credit"));
await page.click(tid("ce-add-credit"));
await page.fill(tid("ce-add-title"), "Made-up Urinalysis Webinar");
await page.fill(tid("ce-add-credits"), "1");
await page.fill(tid("ce-add-date"), "2026-08-01");
await page.setInputFiles(tid("ce-add-file"), [PDF]);
await page.click(tid("ce-add-ack"));
await page.click(tid("ce-add-save"));
check("T6. their record and file are stored as theirs", await until(() => recordsOf(STEF).length === 2) && await until(() => filesOf(recordsOf(STEF)[1].id).length === 1) && filesOf(recordsOf(STEF)[1].id)[0].uploaded_by_user_id === staff.id);
const own = recordsOf(STEF)[1], ownFile = filesOf(own.id)[0];
await page.waitForSelector(tid(`certificate-file-remove-${ownFile.id}`), { timeout: 15000 });
check("T6. they can remove the file they added", (await page.locator(tid(`certificate-file-remove-${ownFile.id}`)).count()) === 1);
await toCard(page, tid(`ce-entry-${own.id}`));
await shot(page, "staff_own_record_light");
page = await openAs(staff, CE);
await page.waitForSelector(tid("ce-tab-status"), { timeout: 30000 });
check("T6. no Import tab for a Staff login", (await page.locator(tid("ce-tab-import")).count()) === 0);

// ── T7: a view-only reviewer ───────────────────────────────────────────────
page = await openAs(reviewer, RECORD(STEF));
await page.waitForSelector(tid(`certificate-file-${f1.id}`), { timeout: 30000 });
check("T7. a view-only reviewer: no Add, Attach or Remove", await page.locator(tid("ce-add-credit")).isDisabled() && (await page.locator(tid(`ce-attach-${rec.id}`)).count()) === 0 && (await page.locator(tid(`certificate-file-remove-${f1.id}`)).count()) === 0);
const [dl2] = await Promise.all([page.waitForEvent("download"), page.click(tid(`certificate-file-open-${f1.id}`))]);
check("T7. and opens the certificate", dl2.suggestedFilename() === PDF.name);
page = await openAs(reviewer, CE);
await page.click(tid("ce-tab-import"));
await page.waitForSelector(tid(`ot-import-${imp.id}`), { timeout: 15000 });
check("T7. reads the imports on file, without the upload or Take back", (await page.locator(tid("ot-import-file")).count()) === 0 && (await page.locator(tid(`ot-import-undo-${imp.id}`)).count()) === 0);

// ── T8: dark mode and phone width ──────────────────────────────────────────
page = await openAs(editor, RECORD(STEF), { colorScheme: "dark" });
await page.waitForSelector(tid(`certificate-file-${f1.id}`), { timeout: 30000 });
check("T8. dark mode shows", await page.evaluate(() => document.documentElement.classList.contains("dark")));
await toCard(page, tid(`ce-entry-${rec.id}`));
await shot(page, "record_with_certificate_dark");
await page.click(tid("ce-add-credit"));
await page.setInputFiles(tid("ce-add-file"), [PDF]);
await shot(page, "add_credit_dialog_dark");
await page.keyboard.press("Escape");
page = await openAs(editor, CE, { colorScheme: "dark" });
await page.click(tid("ce-tab-import"));
await page.setInputFiles(tid("ot-import-file"), [CSV]);
await page.waitForSelector(tid("ot-import-mapping"), { timeout: 15000 });
await toCard(page, tid("ot-import-mapping"));
await shot(page, "import_mapping_dark");
await page.click(tid("ot-import-preview"));
await page.waitForSelector(tid("ot-import-result"), { timeout: 15000 });
await page.click(tid("ot-import-count-unplaced"));
await toCard(page, tid("ot-import-result"));
await shot(page, "import_preview_dark");
for (const [name, p, sel] of [["record", RECORD(STEF), `certificate-file-${f1.id}`], ["import", CE, "ce-tab-import"]]) {
  page = await openAs(editor, p, { viewport: { width: 390, height: 844 } });
  await page.waitForSelector(tid(sel), { timeout: 30000 });
  if (name === "import") {
    await page.click(tid("ce-tab-import"));
    await page.setInputFiles(tid("ot-import-file"), [CSV]);
    await page.waitForSelector(tid("ot-import-mapping"), { timeout: 15000 });
    await page.click(tid("ot-import-preview"));
    await page.waitForSelector(tid("ot-import-result"), { timeout: 15000 });
    await toCard(page, tid("ot-import-people"));
  } else await toCard(page, tid(`ce-entry-${rec.id}`));
  check(`T8. ${name}: no sideways scroll at phone width`, (await sideways(page)) <= 1, `${await sideways(page)}px: ${await widest(page)}`);
  await shot(page, `${name}_phone`);
}
check("T8. nothing extra was stored by the dialogs left open", recordsOf(STEF).length === 2 && sql("SELECT COUNT(*) AS n FROM outside_training_imports").n === 1);

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
