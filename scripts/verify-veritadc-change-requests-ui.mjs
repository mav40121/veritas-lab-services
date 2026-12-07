// scripts/verify-veritadc-change-requests-ui.mjs
//
// Browser receipt for VeritaDC change requests (B31, 2026-12-07; server/policyChangeRequests.ts,
// client/src/components/DocumentChangeRequests.tsx, client/src/pages/VeritaPolicyChangeRequestsPage.tsx). On a local server with a
// scratch DB, a made-up lab, made-up people and made-up documents, and no mail key:
//   C1. a Staff login, on My sign-offs at phone width (390 px), opens an approved document and asks for a change (section, what,
//       why); the request shows as theirs, Open; nothing wider than the screen; light and dark
//   C2. a coworker's request on the same document never shows to that Staff login
//   C3. the editor's Change requests list: both requests, filters by status and manual; light and dark
//   C4. the accept flow: "Accept and start a new version" opens the upload with the request ticked and the change summary
//       prefilled; the upload makes a draft that answers it; the list says so
//   C5. decline needs a reason; the declined request reads its reason
//   C6. approving the version (the signer, through the real route) makes the request Done; the Staff login reads Done
// Screenshots b31-*.png, light and dark. Run: PW_BASE=http://127.0.0.1:5331 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-veritadc-change-requests-ui.mjs
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const shot = async (page, name, full = true) => { const p = path.join(OUT, name); await page.screenshot({ path: p, fullPage: full }); console.log(`INFO  screenshot ${p.replace(/\\/g, "/")}`); };
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a); } finally { db.close(); } };
const pw = ["Change", "Ui", "31!"].join("-");
const stamp = Date.now();
const now = new Date().toISOString();

// ── Setup: one lab; an owner, an editor, a signer and two Staff logins; two manuals and two approved documents ──
const ownerEmail = `chgreq-ui-owner-${stamp}@example.com`;
const owner = await call("POST", "/api/auth/register", { email: ownerEmail, password: pw, name: "Morgan Example", hipaa_acknowledged: true });
const token = owner.body.token;
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail, labName: "Sample Regional Medical Center (Change Request QA)", plan: "hospital", isWarehouse: true })).body.labId;
sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, email_verification_pending = 0 WHERE email = ?", ownerEmail);
sql("UPDATE labs SET has_completed_onboarding = 1, is_demo = 0 WHERE id = ?", labId);
const ownerId = sql("SELECT owner_user_id AS o FROM labs WHERE id = ?", labId).o;
const staffLab = sql("SELECT id FROM staff_labs WHERE tier2_lab_id = ?", labId)?.id
  ?? Number(sql("INSERT INTO staff_labs (user_id, lab_name, clia_number, tier2_lab_id, created_at, updated_at) VALUES (?, 'Sample Regional Medical Center', '22D0999999', ?, ?, ?)", ownerId, labId, now, now).lastInsertRowid);
const person = async (tag, name, seatType) => {
  const email = `chgreq-ui-${tag}-${stamp}@example.com`;
  const reg = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  const id = Number(reg.body.user?.id);
  let emp = null;
  if (seatType === "staff_portal") {
    const [first, last] = name.split(" ");
    emp = Number(sql("INSERT INTO staff_employees (lab_id, tier2_lab_id, user_id, last_name, first_name, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'Medical Laboratory Scientist', 'active', ?, ?)", staffLab, labId, ownerId, last, first, now, now).lastInsertRowid);
  }
  sql("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', 'active', 1, ?, ?, ?)", labId, id, now, now, now);
  sql("UPDATE users SET lab_id = ?, has_completed_onboarding = 1, onboarding_seen = 1, email_verification_pending = 0 WHERE id = ?", labId, id);
  sql("INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, status, seat_type, lab_id, staff_employee_id, permissions, invited_at, accepted_at) VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)",
    ownerId, email, id, seatType, labId, emp, seatType === "staff_portal" ? '{"mode":"view_all"}' : '{"mode":"edit_all"}', now, now);
  sql("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?", id);
  return { id, email, token: (await call("POST", "/api/auth/login", { email, password: pw })).body.token };
};
const editor = await person("editor", "Edna Editor", "active");
const signer = await person("signer", "Sig Signer", "active");
const sam = await person("sam", "Sam Rivera", "staff_portal");
const coworker = await person("coworker", "Cory Coworker", "staff_portal");

const P = `/api/labs/${labId}/veritapolicy`;
const chem = (await call("POST", `${P}/manuals`, { name: "Chemistry" }, token)).body.id;
const heme = (await call("POST", `${P}/manuals`, { name: "Hematology" }, token)).body.id;
const wf = (await call("POST", `${P}/workflows`, { name: "Made-up route" }, token)).body.id;
await call("POST", `${P}/workflows/${wf}/steps`, { stepName: "Medical director or designee", requiredRole: "specific_user", specificUserId: signer.id }, token);
const approve = async (docId) => {
  await call("POST", `${P}/documents/${docId}/submit`, { workflowId: wf }, token);
  return (await call("POST", `${P}/documents/${docId}/approve`, { typedSignature: "Sig Signer", password: pw }, signer.token)).body.status;
};
const uploadDoc = async (title, docNumber, manualId, text) => {
  const fd = new FormData();
  fd.append("file", new Blob([Buffer.from(text)], { type: "text/plain" }), "made-up.txt");
  fd.append("title", title);
  fd.append("doc_number", docNumber);
  fd.append("manual_id", String(manualId));
  const d = await (await fetch(`${BASE}${P}/documents`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: fd })).json();
  return d.id;
};
const rejection = await uploadDoc("Specimen Rejection", "CHEM-012", chem, "1. Purpose. Which specimens the laboratory rejects and how it tells the caregiver.\n2. Reject a specimen that is unlabeled, mislabeled, clotted for a whole blood test, or collected in the wrong tube.\n3. Record the rejection and call the unit.\n");
const cbc = await uploadDoc("CBC Review Criteria", "HEME-004", heme, "1. Purpose. When a CBC goes to a smear review.\n2. Review a smear when the analyzer flags blasts or a platelet clump.\n");
check("0. both documents approved through the real route", (await approve(rejection)) === "approved" && (await approve(cbc)) === "approved");
await call("POST", `${P}/read-sign`, { scope: "lab", everyone: true }, token);
// The coworker asked about the same document earlier, through the route.
const coworkerAsk = await call("POST", `${P}/documents/${rejection}/change-requests`, { what: "COWORKER-ONLY wording about the transport bag.", why: "COWORKER-ONLY reason." }, coworker.token);
const hemeAsk = await call("POST", `${P}/documents/${cbc}/change-requests`, { section: "2", what: "Add a smear review for a white count over 30.", why: "The hematology bench does it already." }, coworker.token);
check("0. a coworker's requests are on file", coworkerAsk.status === 201 && hemeAsk.status === 201);

const browser = await chromium.launch();
const problems = [];
const PHONE = { width: 390, height: 844 };
const openAs = async (tk, p, { dark = false, viewport = { width: 1300, height: 1000 } } = {}) => {
  const ctx = await browser.newContext({ viewport, colorScheme: dark ? "dark" : "light" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("console", (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) problems.push(m.text()); });
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, tk]);
  await page.evaluate(([t, u, l]) => {
    localStorage.setItem("veritas_token", t);
    localStorage.setItem("veritas_user", JSON.stringify(u.user || u));
    localStorage.setItem("veritas_active_lab_id", String(l));
  }, [tk, me, labId]);
  await page.goto(`${BASE}${p}`, { waitUntil: "networkidle" });
  return page;
};
const noSideways = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const openSamDocument = async (dark) => {
  const page = await openAs(sam.token, `/labs/${labId}/my-signoffs`, { dark, viewport: PHONE });
  await page.getByTestId("sp-tile-policies").click({ timeout: 20000 });
  await page.getByTestId("sp-policies-list").waitFor({ timeout: 15000 });
  await page.getByTestId("sp-policies-row").filter({ hasText: "Specimen Rejection" }).click();
  await page.getByTestId("sp-policies-detail").waitFor({ timeout: 15000 });
  await page.getByTestId("dc-change-requests").waitFor({ timeout: 15000 });
  return page;
};

try {
  // ── C1, C2: the Staff login asks, at phone width ──
  const page = await openSamDocument(false);
  check("C2. the coworker's request never shows to the Staff login", !(await page.getByTestId("dc-change-requests").innerText()).includes("COWORKER-ONLY"));
  await page.getByTestId("change-request-ask").click();
  await page.getByTestId("change-request-section").fill("2. Rejection criteria");
  await page.getByTestId("change-request-what").fill("Add hemolyzed specimens for potassium to the rejection list.");
  await page.getByTestId("change-request-why").fill("The chemistry analyzer flags hemolysis and we call these back already.");
  await page.getByTestId("change-request-form").scrollIntoViewIfNeeded();
  check("C1. phone width, light: the form fits with nothing wider than the screen", await noSideways(page));
  await shot(page, "b31-01-staff-ask-phone-light.png", false); // the screen as the phone shows it (a full-page capture repeats the sticky header mid-page)
  await page.getByTestId("change-request-send").click();
  await page.getByText("Change request 3", { exact: false }).first().waitFor({ timeout: 10000 });
  const panel = await page.getByTestId("dc-change-requests").innerText();
  check("C1. the request shows as theirs, Open, with what they wrote", /Change request 3/.test(panel) && /OPEN|Open/.test(panel) && /hemolyzed specimens/.test(panel) && /Asked by you/.test(panel), panel.slice(0, 300));
  check("C2. still nothing of the coworker's", !panel.includes("COWORKER-ONLY") && !panel.includes("Cory"));
  const samReq = sql("SELECT id, status, via_staff_login, section FROM policy_change_requests WHERE requested_by = ? ORDER BY id DESC LIMIT 1", sam.id);
  check("C1. stored as the Staff login's, open, with its section", samReq?.status === "open" && samReq.via_staff_login === 1 && samReq.section === "2. Rejection criteria");
  check("C1. after sending: nothing wider than the screen", await noSideways(page));
  await page.getByTestId("dc-change-requests").scrollIntoViewIfNeeded();
  await shot(page, "b31-02-staff-sent-phone-light.png", false);
  await page.context().close();

  const darkPage = await openSamDocument(true);
  await darkPage.getByTestId("change-request-ask").click();
  await darkPage.getByTestId("change-request-what").fill("Say who calls the unit after a rejection.");
  await darkPage.getByTestId("dc-change-requests").scrollIntoViewIfNeeded();
  const darkBg = await darkPage.evaluate(() => document.documentElement.classList.contains("dark"));
  check("C1. dark: the page renders dark, nothing wider than the screen", darkBg && await noSideways(darkPage));
  await shot(darkPage, "b31-03-staff-form-phone-dark.png", false);
  await darkPage.context().close();

  // ── C3: the editor's list ──
  const LIST = `/labs/${labId}/veritapolicy-app/change-requests`;
  const ed = await openAs(editor.token, LIST);
  await ed.getByTestId("change-requests-list").waitFor({ timeout: 15000 });
  const listText = await ed.getByTestId("change-requests-list").innerText();
  check("C3. the editor's list shows every open request, with who asked and the document", /Sam Rivera/.test(listText) && /Cory Coworker/.test(listText) && /CHEM-012 Specimen Rejection/.test(listText) && /HEME-004 CBC Review Criteria/.test(listText));
  check("C3. the tab is there", await ed.getByTestId("veritapolicy-tab-change-requests").count() === 1);
  await shot(ed, "b31-04-editor-list-light.png");
  await ed.getByTestId("change-requests-manual-filter").selectOption(String(heme));
  await ed.waitForTimeout(400);
  const hemeOnly = await ed.getByTestId("change-requests-list").innerText();
  check("C3. the manual filter keeps hematology's request only", /HEME-004/.test(hemeOnly) && !/CHEM-012/.test(hemeOnly));
  await ed.getByTestId("change-requests-manual-filter").selectOption("");
  await ed.waitForTimeout(400);

  // ── C4: accept and start a new version ──
  await ed.getByTestId(`change-request-start-version-${samReq.id}`).click();
  const dlg = ed.getByTestId("change-request-version-dialog");
  await dlg.waitFor({ timeout: 10000 });
  const summary = await ed.getByTestId("change-request-version-summary").inputValue();
  check("C4. the upload opens with the request ticked and the change summary prefilled from it", await ed.getByTestId(`answers-request-${samReq.id}`).isChecked() && /^Change request 3 \(2\. Rejection criteria\): Add hemolyzed specimens/.test(summary), summary);
  const revised = path.join(OUT, "made-up-specimen-rejection-v1.1.txt");
  fs.writeFileSync(revised, "1. Purpose. Which specimens the laboratory rejects and how it tells the caregiver.\n2. Reject a specimen that is unlabeled, mislabeled, clotted for a whole blood test, hemolyzed for potassium, or collected in the wrong tube.\n3. Record the rejection and call the unit.\n");
  await ed.getByTestId("change-request-version-file").setInputFiles(revised);
  await shot(ed, "b31-05-accept-start-version-light.png", false);
  await ed.getByTestId("change-request-version-upload").click();
  await dlg.waitFor({ state: "detached", timeout: 15000 });
  const after = sql("SELECT status, answered_by_version_id AS v FROM policy_change_requests WHERE id = ?", samReq.id);
  const v = sql("SELECT id, change_summary, version_major, version_minor FROM policy_versions WHERE id = ?", after?.v);
  check("C4. the upload made a draft version 1.1 that answers the request, which is now accepted", after?.status === "accepted" && v?.version_major === 1 && v?.version_minor === 1 && v.change_summary === summary && sql("SELECT status FROM policy_documents WHERE id = ?", rejection).status === "draft");
  await ed.getByTestId("change-requests-status-filter").selectOption("accepted");
  await ed.getByTestId(`change-request-${samReq.id}`).waitFor({ timeout: 10000 });
  const answerLine = await ed.getByTestId(`change-request-${samReq.id}`).getByTestId("change-request-answer").innerText();
  check("C4. the list says version 1.1 answers it and is a draft", /Answered by Version 1\.1, a draft not yet approved/.test(answerLine), answerLine);
  await shot(ed, "b31-06-editor-accepted-light.png");

  // ── C5: decline needs a reason ──
  await ed.getByTestId("change-requests-status-filter").selectOption("open");
  const coworkerId = coworkerAsk.body.id;
  await ed.getByTestId(`change-request-decline-${coworkerId}`).click();
  check("C5. Decline waits for a reason", await ed.getByTestId(`change-request-decline-confirm-${coworkerId}`).isDisabled());
  await ed.getByTestId(`change-request-decline-reason-${coworkerId}`).fill("Transport bags are in the specimen transport procedure, not this one.");
  await ed.getByTestId(`change-request-decline-confirm-${coworkerId}`).click();
  await ed.getByTestId(`change-request-${coworkerId}`).waitFor({ state: "detached", timeout: 10000 });
  await ed.getByTestId("change-requests-status-filter").selectOption("declined");
  const declinedText = await ed.getByTestId(`change-request-${coworkerId}`).innerText();
  check("C5. the declined request reads its reason and who declined", /Declined by Edna Editor/.test(declinedText) && /specimen transport procedure/.test(declinedText), declinedText);
  await ed.context().close();

  // ── C6: approving the version closes the request ──
  const approved = await approve(rejection);
  check("C6. the signer approves version 1.1 through the real route", approved === "approved");
  check("C6. the request it answers is Done", sql("SELECT status FROM policy_change_requests WHERE id = ?", samReq.id).status === "done");
  const edDark = await openAs(editor.token, LIST, { dark: true });
  await edDark.getByTestId("change-requests-status-filter").selectOption("done");
  await edDark.getByTestId(`change-request-${samReq.id}`).waitFor({ timeout: 10000 });
  const doneLine = await edDark.getByTestId(`change-request-${samReq.id}`).innerText();
  check("C6. the editor's list, dark: Done, closed by version 1.1", /DONE|Done/.test(doneLine) && /Closed by Version 1\.1, approved/.test(doneLine), doneLine);
  check("C6. dark renders dark", await edDark.evaluate(() => document.documentElement.classList.contains("dark")));
  await shot(edDark, "b31-07-editor-done-dark.png");
  await edDark.getByTestId("change-requests-status-filter").selectOption("");
  await edDark.waitForTimeout(400);
  await shot(edDark, "b31-08-editor-list-dark.png");
  await edDark.context().close();

  const samDone = await openAs(sam.token, LIST, { viewport: PHONE });
  await samDone.getByTestId("change-requests-status-filter").selectOption("");
  await samDone.getByTestId("change-requests-list").waitFor({ timeout: 15000 });
  const samList = await samDone.getByTestId("change-requests-list").innerText();
  check("C6. the Staff login's own list (phone): Done, the version that closed it, nothing of the coworker's", /Closed by Version 1\.1/.test(samList) && !/COWORKER-ONLY|Cory|Smear|white count/i.test(samList) && /My change requests/.test(await samDone.locator("h1").innerText()), samList.slice(0, 300));
  check("C6. phone: nothing wider than the screen", await noSideways(samDone));
  await shot(samDone, "b31-09-staff-own-list-phone-light.png");
  await samDone.context().close();

  check("no page errors or Content-Security-Policy refusals", problems.length === 0, problems.slice(0, 3).join(" | "));
} catch (err) {
  failures++;
  console.log(`FAIL  the run stopped: ${err?.message || err}`);
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
