// scripts/verify-clerical-correction-ui.mjs
//
// Browser receipt for VeritaDC clerical corrections (B13 part 2; server/policyClerical.ts). LOCAL server on a scratch DB only; the lab,
// people and documents are made up.
//   1. an editor: the "Clerical correction" button on an approved document opens the dialog (what it is for, what happens next,
//      the file, what was fixed); light and dark, 1280 and 390 wide, inside the screen; Send waits for a file and a description;
//      then sends it: the screen says it went for signature and the version is stored waiting
//   2. the medical director: "Pending my review" lists it as step 1 of 1, Clerical correction; Approve opens the signing dialog
//      with what was fixed and the version it corrects, in the four views; then signs with the password: approved at 1.1
//   3. the Staff login who signed 1.0 (390 wide, light and dark): the row says what was corrected and needs no new signature,
//      and the document says the same with the fix listed
// Run: PW_BASE=http://localhost:<port> SCRATCH_DB=<db the server uses> OUT=<dir> node scripts/verify-clerical-correction-ui.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT;
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, path, body, token) => {
  const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  try { return { status: r.status, body: await r.json() }; } catch { return { status: r.status, body: {} }; }
};
const sql = (q, ...a) => { const d = new Database(process.env.SCRATCH_DB); try { const s = d.prepare(q); return s.reader ? s.get(...a) : s.run(...a); } finally { d.close(); } };

const stamp = Date.now();
const PW = ["Zq", "clerical", "9x!"].join("-");
const now = new Date().toISOString();
const NOTE = "Corrected the spelling of 'receive' in step 3.";
const TITLE = "Specimen Receiving";

// ── Setup: a lab with its medical director, an editor, and Sam on a Staff login; one approved document Sam signed at 1.0 ──
const reg = async (tag, name) => {
  const email = `clerical-ui-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true });
  return { email, id: Number(r.body.user?.id), token: r.body.token, user: r.body.user };
};
const owner = await reg("owner", "Avery Owner");
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: "Sample Regional Medical Center (clerical QA)", plan: "hospital", isWarehouse: true })).body.labId;
const md = await reg("md", "Jordan Ellis");
const editor = await reg("editor", "Casey Editor");
const sam = await reg("sam", "Sam Rivera");
sql("UPDATE labs SET has_completed_onboarding = 1, medical_director_email = ?, clia_number = '22D0999999' WHERE id = ?", md.email, labId);
const staffLab = sql("SELECT id FROM staff_labs WHERE tier2_lab_id = ?", labId)?.id
  ?? Number(sql("INSERT INTO staff_labs (user_id, lab_name, clia_number, tier2_lab_id, created_at, updated_at) VALUES (?, 'Sample Regional Medical Center', '22D0999999', ?, ?, ?)", owner.id, labId, now, now).lastInsertRowid);
const emp = Number(sql("INSERT INTO staff_employees (lab_id, tier2_lab_id, user_id, last_name, first_name, title, status, created_at, updated_at) VALUES (?, ?, ?, 'Rivera', 'Sam', 'Medical Laboratory Scientist', 'active', ?, ?)", staffLab, labId, owner.id, now, now).lastInsertRowid);
for (const [p, seat] of [[md, "active"], [editor, "active"], [sam, "staff_portal"]]) {
  sql("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', 'active', 1, ?, ?, ?)", labId, p.id, now, now, now);
  sql("UPDATE users SET lab_id = ?, has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", labId, p.id);
  sql("INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, seat_type, lab_id, staff_employee_id, permissions) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)",
    owner.id, p.email, p.id, now, now, seat, labId, seat === "staff_portal" ? emp : null, seat === "active" ? '{"mode":"edit_all"}' : '{"mode":"view_all"}');
  sql("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?", p.id);
  p.token = (await call("POST", "/api/auth/login", { email: p.email, password: PW })).body.token;
}
sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", owner.id);
const P = `/api/labs/${labId}/veritapolicy`;
await call("POST", `${P}/read-sign`, { scope: "lab", everyone: true }, owner.token);
const fd = new FormData();
fd.append("file", new Blob([Buffer.from("1. Purpose. How a specimen is received.\n2. Steps. Recieve the specimen and check two identifiers.\n")], { type: "text/plain" }), "specimen-receiving.txt");
fd.append("title", TITLE);
fd.append("doc_number", "GEN-031");
const docId = (await (await fetch(`${BASE}${P}/documents`, { method: "POST", headers: { Authorization: `Bearer ${owner.token}` }, body: fd })).json()).id;
sql("UPDATE policy_documents SET status = 'approved', approved_version_id = current_version_id, effective_date = '2026-01-05', next_review_date = '2027-01-05' WHERE id = ?", docId);
const v10 = sql("SELECT current_version_id AS v FROM policy_documents WHERE id = ?", docId).v;
await fetch(`${BASE}/api/staff-portal-session/policies/${docId}/render`, { headers: { Authorization: `Bearer ${sam.token}` } });
const signed = await call("POST", `/api/staff-portal-session/policies/${docId}/sign`, { employee_id: emp, version_id: v10, typed_signature: "Sam Rivera", password: PW }, sam.token);
check("0. a lab, its director, an editor, Sam on a Staff login, and one approved document Sam signed at 1.0", !!labId && !!docId && signed.status === 200, `${labId} ${docId} ${signed.status}`);

const browser = await chromium.launch();
const problems = [];
const open = async (who, path, scheme, width) => {
  const ctx = await browser.newContext({ viewport: { width, height: width < 500 ? 844 : 1000 }, colorScheme: scheme });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => problems.push(String(e)));
  await page.goto(`${BASE}/`);
  await page.evaluate(([t, u, l, dark]) => {
    localStorage.setItem("veritas_token", t);
    localStorage.setItem("veritas_user", JSON.stringify({ ...u, hasCompletedOnboarding: true, onboardingSeen: true }));
    localStorage.setItem("veritas_active_lab_id", String(l));
    if (dark) localStorage.setItem("theme", "dark");
  }, [who.token, who.user, labId, scheme === "dark"]);
  await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
  return { ctx, page };
};
const facts = async (page, dlg, width) => {
  await dlg.waitFor({ timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(400);
  const box = (await dlg.count()) ? await dlg.boundingBox() : null;
  return {
    text: (await dlg.count()) ? await dlg.innerText() : "",
    fits: !!box && box.x >= 0 && box.x + box.width <= width + 1 && (await page.evaluate(() => document.documentElement.scrollWidth)) <= width + 1,
    dark: await page.evaluate(() => document.documentElement.classList.contains("dark")),
  };
};
const docsPage = `/labs/${labId}/veritapolicy-app/my-policies`;
// The light 1280 view goes last in each part: it is the one that sends, and after it the button (or the step) is gone.
const views = [["dark", 1280], ["light", 390], ["dark", 390], ["light", 1280]];

// ── 1. The editor sends a clerical correction ──
for (const [scheme, width] of views) {
  const { ctx, page } = await open(editor, docsPage, scheme, width);
  const button = page.getByTestId(`clerical-${docId}`);
  await button.waitFor({ timeout: 30000 }).catch(() => {});
  if (await button.count()) { await button.scrollIntoViewIfNeeded(); await button.click(); }
  const dlg = page.getByTestId("clerical-dialog");
  const f = await facts(page, dlg, width);
  check(`1. ${scheme} ${width}: "Clerical correction" opens the dialog (what it is for, what happens next, the file, what was fixed), inside the screen`,
    f.text.includes(`Clerical correction: ${TITLE}`) && f.text.includes("For a typo, spelling, formatting or a broken reference only")
      && f.text.includes("The medical director or designee signs it once before use") && f.text.includes("What was fixed") && f.text.includes("Send for signature")
      && f.fits && f.dark === (scheme === "dark"), JSON.stringify({ ...f, text: f.text.slice(0, 200) }));
  check(`1. ${scheme} ${width}: Send waits for a file and what was fixed`, await page.getByTestId("clerical-submit").isDisabled());
  if (scheme === "light" && width === 1280) {
    await page.getByTestId("clerical-file").setInputFiles({ name: "specimen-receiving.txt", mimeType: "text/plain", buffer: Buffer.from("1. Purpose. How a specimen is received.\n2. Steps. Receive the specimen and check two identifiers.\n") });
    await page.getByTestId("clerical-note").fill(NOTE);
    await dlg.screenshot({ path: `${OUT}/clerical-dialog-filled-light-1280.png` }).catch(() => {});
    await page.getByTestId("clerical-submit").click();
    const said = page.getByText("Clerical correction sent for signature", { exact: false });
    await said.first().waitFor({ timeout: 15000 }).catch(() => {});
    const v = sql("SELECT id, clerical_status, clerical_note, version_major, version_minor FROM policy_versions WHERE document_id = ? ORDER BY id DESC LIMIT 1", docId);
    check("1. sent: the screen says it went for signature, and 1.1 is stored waiting with what was fixed",
      (await said.count()) > 0 && v?.clerical_status === "pending" && v?.clerical_note === NOTE && `${v?.version_major}.${v?.version_minor}` === "1.1", JSON.stringify(v));
  } else {
    await dlg.screenshot({ path: `${OUT}/clerical-dialog-${scheme}-${width}.png` }).catch(() => {});
  }
  await ctx.close();
}

// ── 2. The director signs it once ──
for (const [scheme, width] of views) {
  const { ctx, page } = await open(md, docsPage, scheme, width);
  const item = page.locator("li").filter({ hasText: "step 1 of 1: Clerical correction" }).filter({ hasText: TITLE });
  await item.first().waitFor({ timeout: 30000 }).catch(() => {});
  const listed = await item.count();
  if (listed) await item.first().getByRole("button", { name: "Approve" }).click();
  const dlg = page.getByRole("dialog");
  const f = await facts(page, dlg, width);
  const note = page.getByTestId("clerical-sign-note");
  await note.waitFor({ timeout: 15000 }).catch(() => {});
  const noteText = (await note.count()) ? await note.innerText() : "";
  check(`2. ${scheme} ${width}: listed as step 1 of 1, Clerical correction; Approve shows what was fixed and the version it corrects, inside the screen`,
    listed > 0 && noteText.includes(`Clerical correction of 1.0: ${NOTE}`) && noteText.includes("Compare it with the earlier version")
      && (await page.getByTestId("sign-password").count()) === 1 && f.fits && f.dark === (scheme === "dark"),
    JSON.stringify({ listed, noteText: noteText.slice(0, 200), fits: f.fits, dark: f.dark }));
  await dlg.screenshot({ path: `${OUT}/clerical-sign-${scheme}-${width}.png` }).catch(() => {});
  if (scheme === "light" && width === 1280) {
    await page.getByTestId("sign-name").fill("Jordan Ellis");
    await page.getByTestId("sign-password").fill(PW);
    await page.getByTestId("sign-submit").click();
    const said = page.getByText("the document is now approved", { exact: false });
    await said.first().waitFor({ timeout: 15000 }).catch(() => {});
    const d = sql("SELECT status, approved_version_id, current_version_id, next_review_date FROM policy_documents WHERE id = ?", docId);
    const s = sql("SELECT clerical_status FROM policy_versions WHERE id = ?", d.current_version_id);
    check("2. signed with the password: approved at 1.1, the review date unchanged", (await said.count()) > 0 && d.status === "approved" && d.approved_version_id === d.current_version_id
      && d.current_version_id !== v10 && s?.clerical_status === "approved" && d.next_review_date === "2027-01-05", JSON.stringify({ ...d, clerical: s?.clerical_status }));
  }
  await ctx.close();
}

// ── 3. Sam is told what changed, and owes nothing ──
for (const scheme of ["light", "dark"]) {
  const { ctx, page } = await open(sam, `/labs/${labId}/my-signoffs`, scheme, 390);
  await page.getByTestId("sp-tile-policies").click({ timeout: 20000 }).catch(() => {});
  const row = page.getByTestId("sp-policies-row").filter({ hasText: TITLE });
  await row.first().waitFor({ timeout: 15000 }).catch(() => {});
  const rowText = (await row.count()) ? await row.first().innerText() : "";
  check(`3. ${scheme} 390: the row says what was corrected since 1.0, that no new signature is needed, and reads Signed`,
    rowText.includes(`Corrected since you signed version 1.0: ${NOTE}`) && rowText.includes("A clerical correction, so no new signature is needed") && rowText.includes("Signed"),
    rowText.replace(/\s+/g, " ").slice(0, 300));
  await page.screenshot({ path: `${OUT}/clerical-staff-list-${scheme}-390.png` });
  if (await row.count()) await row.first().click();
  const carried = page.getByTestId("sp-policies-carried");
  await carried.waitFor({ timeout: 15000 }).catch(() => {});
  const carriedText = (await carried.count()) ? await carried.innerText() : "";
  const changes = (await page.getByTestId("sp-policies-clerical-changes").count()) ? await page.getByTestId("sp-policies-clerical-changes").innerText() : "";
  check(`3. ${scheme} 390: the document says 1.1 only corrects clerical errors in 1.0 and lists the fix`,
    carriedText.includes("You signed version 1.0") && carriedText.includes("Version 1.1 only corrects clerical errors in it") && changes.includes(`Version 1.1: ${NOTE}`),
    `${carriedText.slice(0, 200)} | ${changes}`);
  await page.screenshot({ path: `${OUT}/clerical-staff-document-${scheme}-390.png`, fullPage: true });
  await ctx.close();
}

await browser.close();
check("no page errors", problems.length === 0, problems.slice(0, 3).join(" | "));
console.log(failures ? `${failures} FAIL` : "ALL PASS");
process.exit(failures ? 1 : 0);
