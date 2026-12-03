// scripts/verify-scan-item-files-ui.mjs
//
// Browser receipt for files attached directly to a VeritaScan item (B21, Michael 2026-12-02 option 1; server/veritascanItemFiles.ts).
// On a local production build with a scratch DB: made-up people, a made-up lab, made-up files only.
//   F1. an editor attaches two files to an item at once; Upload waits for a file and the no-patient-information confirmation
//   F2. the item lists both with name, who and when; one opens as a download
//   F3. an editor removes a file with a reason; it stops showing, and the server keeps who, when and why
//   F4. Inspection Proof lists the files beside a linked VeritaDC document and counts the item Covered; the removed one's item reads No Evidence
//   F5. a later scan of the lab shows the files
//   F6. a view-only reviewer and a Staff login open the files and get no Attach or Remove; the Staff login sees no coworker's name
//   F7. dark mode and phone width: no sideways scroll of the page
// Screenshots b21_*.png. Run: PW_BASE=http://localhost:5241 SCRATCH_DB=<db> POLICY_DIR=<POLICY_STORAGE_ROOT> OUT=<dir> node scripts/verify-scan-item-files-ui.mjs
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".", POLICY_DIR = process.env.POLICY_DIR;
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail && !cond ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const withDb = (fn) => { const db = new Database(process.env.SCRATCH_DB); db.pragma("foreign_keys = OFF"); try { return fn(db); } finally { db.close(); } };
const sql = (q, ...a) => withDb((db) => (/^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid));
const insert = (table, values) => withDb((db) => {
  const row = { ...values };
  for (const c of db.prepare(`PRAGMA table_info(${table})`).all()) if (c.notnull && c.dflt_value == null && !(c.name in row) && c.name !== "id") row[c.name] = /_at$|date/i.test(c.name) ? "2026-11-10T00:00:00Z" : /INT|REAL/.test(c.type) ? 0 : "made-up";
  const keys = Object.keys(row);
  return Number(db.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map((k) => "@" + k).join(",")})`).run(row).lastInsertRowid);
});
const pw = ["Scan", "Files", "77!"].join("-");
const stamp = Date.now();
const register = async (tag, name) => {
  const email = `b21-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital' WHERE email = ?", email);
  return { email, name, token: r.body.token, id: sql("SELECT id FROM users WHERE email = ?", email).id };
};
const member = (lab, u, role = "staff") => sql("INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, '{}', 'active', 0, datetime('now'), datetime('now'), datetime('now'))", lab, u.id, role);

// Made-up people, a lab, a document and two scans on the scratch DB only
const owner = await register("owner", "Avery Owner"), editor = await register("editor", "Ed Editor"), staff = await register("staff", "Stef Staff"), reviewer = await register("reviewer", "Vic Viewer");
const A = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: "Alder Creek Lab", plan: "hospital" })).body.labId;
sql("UPDATE labs SET has_completed_onboarding = 1, lab_name = 'Alder Creek Lab', clia_number = ?, is_demo = 0, plan = 'hospital', subscription_status = 'active', accreditation_cap = 1 WHERE id = ?", `22D${String(stamp % 10000000).padStart(7, "0")}`, A);
member(A, editor); member(A, staff); member(A, reviewer);
const staffLab = sql("SELECT id FROM staff_labs WHERE tier2_lab_id = ?", A)?.id ?? insert("staff_labs", { user_id: owner.id, tier2_lab_id: A, lab_name: "Alder Creek Lab" });
const emp = insert("staff_employees", { user_id: owner.id, lab_id: staffLab, tier2_lab_id: A, first_name: "Stef", last_name: "Staff", status: "active" });
const seat = (u, type, perms, roster = null) => insert("user_seats", { owner_user_id: owner.id, seat_email: u.email, seat_user_id: u.id, status: "active", permissions: JSON.stringify(perms), invite_token: `b21-${stamp}-${u.id}`, lab_id: A, seat_type: type, staff_employee_id: roster, invited_at: "2026-11-01", accepted_at: "2026-11-01" });
seat(editor, "active", { mode: "edit_all" }); seat(staff, "staff_portal", {}, emp); seat(reviewer, "view_only", { mode: "view_all" });
const docFile = (id, n, title) => { const rel = `ui-b21/${id}/v${n}.html`, abs = path.join(POLICY_DIR, rel); fs.mkdirSync(path.dirname(abs), { recursive: true }); const b = Buffer.from(`<h1>${title}</h1><p>Made-up procedure text.</p>`); fs.writeFileSync(abs, b);
  return insert("policy_versions", { document_id: id, version_number: n, file_path: rel, file_format: "html", file_size_bytes: b.length, file_hash_sha256: createHash("sha256").update(b).digest("hex"), uploaded_by: owner.id }); };
const plan = insert("policy_documents", { lab_id: A, title: "Fire Safety Plan", status: "approved", owner_user_id: owner.id, next_review_date: "2099-01-01", doc_number: "SAF-110" });
const pv = docFile(plan, 1, "Fire Safety Plan"); sql("UPDATE policy_documents SET current_version_id = ?, approved_version_id = ? WHERE id = ?", pv, pv, plan);
await call("POST", `/api/labs/${A}/veritascan/checklist/items/113/policy-links`, { document_id: plan }, editor.token);
const scan = (await call("POST", `/api/labs/${A}/veritascan/scans`, { name: "Annual 2026" }, editor.token)).body.id;
const PDF = { name: "Made-up extinguisher inspection.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 made-up monthly extinguisher inspection") };
const PNG = { name: "Made-up fire alarm test tag.png", mimeType: "image/png", buffer: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("made-up")]) };
const TXT = { name: "Made-up eyewash weekly log.txt", mimeType: "text/plain", buffer: Buffer.from("Made-up weekly eyewash flush log, station 2") };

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
const filesOn = (item) => withDb((db) => db.prepare("SELECT * FROM veritascan_item_files WHERE lab_id = ? AND checklist_item_id = ? ORDER BY id").all(A, item));
const SCAN = `/labs/${A}/veritascan-app/${scan}`, PROOF = `/labs/${A}/veritascan/inspection-proof`;

// F1
let page = await openAs(editor, SCAN);
await page.waitForSelector(tid("evidence-attach-113"), { timeout: 30000 });
await page.locator(tid("evidence-attach-113")).scrollIntoViewIfNeeded();
await page.click(tid("evidence-attach-113"));
await page.waitForSelector(tid("attach-files-dialog"));
check("F1. Upload waits for a file", await page.locator(tid("attach-files-send")).isDisabled());
await page.setInputFiles(tid("attach-files-input"), [PDF, PNG]);
check("F1. both files are listed, and Upload still waits for the confirmation", /extinguisher inspection\.pdf/.test(await text(page, tid("attach-files-chosen"))) && /fire alarm test tag\.png/.test(await text(page, tid("attach-files-chosen"))) && await page.locator(tid("attach-files-send")).isDisabled());
check("F1. the confirmation is the no-patient-information acknowledgment", /I confirm this file contains no protected health information \(PHI\)/.test(await text(page, tid("attach-files-dialog"))));
await page.click(tid("attach-files-ack"));
check("F1. ticked, Upload names the count", (await text(page, tid("attach-files-send"))) === "Upload 2 files" && await page.locator(tid("attach-files-send")).isEnabled());
await page.screenshot({ path: `${OUT}/b21_attach_dialog_light.png` });
await page.click(tid("attach-files-send"));
check("F1. both are stored on the item, with the confirmation", await until(() => filesOn(113).length === 2) && filesOn(113).every((f) => f.hipaa_acknowledged === 1 && f.uploaded_by_user_id === editor.id));
const [fPdf, fPng] = filesOn(113);

// F2
await page.waitForSelector(tid(`item-file-${fPng.id}`), { timeout: 15000 });
check("F2. the item lists both with name, who and when", /extinguisher inspection\.pdf/.test(await text(page, tid(`item-file-${fPdf.id}`))) && /added by Ed Editor/.test(await text(page, tid(`item-file-${fPdf.id}`))) && /\d{4}|\d{1,2}\/\d{1,2}/.test(await text(page, tid(`item-file-${fPng.id}`))) && (await page.locator(tid("attach-files-dialog")).count()) === 0, await text(page, tid("item-files-113")));
await page.locator(tid("item-files-113")).scrollIntoViewIfNeeded();
await page.evaluate(() => window.scrollBy(0, -160));
await page.screenshot({ path: `${OUT}/b21_item_two_files_light.png` });
const [dl] = await Promise.all([page.waitForEvent("download"), page.click(tid(`item-file-open-${fPdf.id}`))]);
const dlPath = path.join(OUT, "b21_download_check.bin");
await dl.saveAs(dlPath);
check("F2. a file opens as a download, the same bytes", dl.suggestedFilename() === PDF.name && fs.readFileSync(dlPath).equals(PDF.buffer), dl.suggestedFilename());
fs.rmSync(dlPath, { force: true });

// F3
await page.locator(tid("evidence-attach-118")).scrollIntoViewIfNeeded();
await page.click(tid("evidence-attach-118"));
await page.setInputFiles(tid("attach-files-input"), [TXT]);
await page.click(tid("attach-files-ack"));
await page.click(tid("attach-files-send"));
check("F3. a third file on another item", await until(() => filesOn(118).length === 1));
const fTxt = filesOn(118)[0];
await page.waitForSelector(tid(`item-file-remove-${fTxt.id}`), { timeout: 15000 });
await page.click(tid(`item-file-remove-${fTxt.id}`));
await page.waitForSelector(tid("item-file-remove-dialog"));
await page.click(tid("item-file-remove-dialog-confirm"));
check("F3. no reason, nothing removed", (await page.locator(tid("item-file-remove-dialog")).count()) === 1 && !filesOn(118)[0].removed_at);
await page.fill(tid("item-file-remove-dialog-reason"), "Made-up: belongs on the eyewash station 1 item");
await page.click(tid("item-file-remove-dialog-confirm"));
check("F3. removed with the reason: it stops showing; the row keeps who, when and why, not the bytes", await until(async () => (await page.locator(tid(`item-file-${fTxt.id}`)).count()) === 0) && !!filesOn(118)[0].removed_at && filesOn(118)[0].removed_by_user_id === editor.id && filesOn(118)[0].removal_reason === "Made-up: belongs on the eyewash station 1 item" && filesOn(118)[0].file_data === null);
check("F3. the audit trail has the removal", sql("SELECT COUNT(*) AS n FROM audit_log WHERE entity_type = 'scan_item_file' AND entity_id = ? AND action = 'update'", String(fTxt.id)).n === 1);

// F4
page = await openAs(editor, PROOF);
await page.waitForSelector(tid(`proof-file-${fPdf.id}`), { timeout: 30000 });
const row113 = await text(page, tid("row-item-113"));
check("F4. Inspection Proof lists both files beside the linked document, and the item is Covered", /SAF-110 Fire Safety Plan/.test(row113) && /extinguisher inspection\.pdf/.test(row113) && /fire alarm test tag\.png/.test(row113) && /added by Ed Editor/.test(row113) && /Covered/.test(row113), row113);
check("F4. the item whose only file was removed reads No Evidence", /No Evidence Linked/.test(await text(page, tid("row-item-118"))));
await page.locator(tid("row-item-113")).scrollIntoViewIfNeeded();
await page.evaluate(() => window.scrollBy(0, -120));
await page.screenshot({ path: `${OUT}/b21_proof_light.png` });
const [dl2] = await Promise.all([page.waitForEvent("download"), page.click(tid(`proof-open-file-${fPng.id}`))]);
check("F4. a file opens from Inspection Proof", dl2.suggestedFilename() === PNG.name, dl2.suggestedFilename());

// F5
const later = (await call("POST", `/api/labs/${A}/veritascan/scans`, { name: "Annual 2027" }, editor.token)).body.id;
page = await openAs(editor, `/labs/${A}/veritascan-app/${later}`);
await page.waitForSelector(tid(`item-file-${fPdf.id}`), { timeout: 30000 });
check("F5. a later scan of the lab shows the files", (await page.locator(tid(`item-file-${fPng.id}`)).count()) === 1);

// F6
page = await openAs(reviewer, SCAN);
await page.waitForSelector(tid(`item-file-${fPdf.id}`), { timeout: 30000 });
check("F6. a view-only reviewer sees the files, with no Attach or Remove", (await page.locator(tid("evidence-attach-113")).count()) === 0 && (await page.locator(tid(`item-file-remove-${fPdf.id}`)).count()) === 0 && /added by Ed Editor/.test(await text(page, tid(`item-file-${fPdf.id}`))));
const [dl3] = await Promise.all([page.waitForEvent("download"), page.click(tid(`item-file-open-${fPng.id}`))]);
check("F6. and opens one", dl3.suggestedFilename() === PNG.name);
page = await openAs(staff, SCAN);
await page.waitForSelector(tid(`item-file-${fPdf.id}`), { timeout: 30000 });
check("F6. a Staff login sees the files without a coworker's name, with no Attach or Remove", (await page.locator(tid("evidence-attach-113")).count()) === 0 && (await page.locator(tid(`item-file-remove-${fPdf.id}`)).count()) === 0 && !/Ed Editor/.test(await text(page, tid("item-files-113"))), await text(page, tid("item-files-113")));

// F7
page = await openAs(editor, SCAN, { colorScheme: "dark" });
await page.waitForSelector(tid(`item-file-${fPdf.id}`), { timeout: 30000 });
check("F7. dark mode shows on the scan", await page.evaluate(() => document.documentElement.classList.contains("dark")));
await page.locator(tid("item-files-113")).scrollIntoViewIfNeeded();
await page.evaluate(() => window.scrollBy(0, -160));
await page.screenshot({ path: `${OUT}/b21_item_two_files_dark.png` });
await page.click(tid("evidence-attach-113"));
await page.setInputFiles(tid("attach-files-input"), [PDF]);
await page.click(tid("attach-files-ack"));
await page.screenshot({ path: `${OUT}/b21_attach_dialog_dark.png` });
await page.keyboard.press("Escape");
page = await openAs(editor, PROOF, { colorScheme: "dark" });
await page.waitForSelector(tid(`proof-file-${fPdf.id}`), { timeout: 30000 });
await page.locator(tid("row-item-113")).scrollIntoViewIfNeeded();
await page.evaluate(() => window.scrollBy(0, -120));
await page.screenshot({ path: `${OUT}/b21_proof_dark.png` });
for (const [name, p, sel] of [["scan", SCAN, `item-file-${fPdf.id}`], ["proof", PROOF, `proof-file-${fPdf.id}`]]) {
  page = await openAs(editor, p, { viewport: { width: 390, height: 844 } });
  await page.waitForSelector(tid(sel), { timeout: 30000 });
  check(`F7. ${name}: no sideways scroll at phone width`, (await sideways(page)) <= 1, `${await sideways(page)}px`);
  if (name === "scan") {
    await page.locator(tid(sel)).scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, -200));
    await page.screenshot({ path: `${OUT}/b21_item_phone.png` });
    await page.click(tid("evidence-attach-113"));
    await page.setInputFiles(tid("attach-files-input"), [PDF, PNG]);
    await page.click(tid("attach-files-ack"));
    check("F7. the attach dialog fits a phone", await page.evaluate(() => { const d = document.querySelector('[data-testid="attach-files-dialog"]'); const r = d?.getBoundingClientRect(); return !!r && r.left >= 0 && r.right <= window.innerWidth; }));
    await page.screenshot({ path: `${OUT}/b21_attach_dialog_phone.png` });
  } else {
    await page.locator(tid("row-item-113")).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${OUT}/b21_proof_phone.png` });
  }
}
check("F7. nothing extra was stored by the dialogs left open", filesOn(113).length === 2);

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
