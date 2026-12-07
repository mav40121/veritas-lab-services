// scripts/verify-veritadc-redline-ui.mjs
//
// Browser receipt for B30 (2026-12-07): comparing two versions of a VeritaDC document, and a finding's suggested SOPs found inside a
// document's text (server/policyVersionText.ts, client/src/components/PolicyVersionCompare.tsx, FindingDocumentsCard.tsx). LOCAL
// server on a scratch DB only; the lab, people and documents are made up. Each view in light and dark, 1280 and 390 wide.
//   1. an editor: a document's version history has "Compare versions"; the dialog shows 1.0 (approved) against 2.0 (in review), the
//      removed word struck through and the added words underlined, the counts, inside the screen; "Only paragraphs with changes"
//      hides the unchanged ones; picking other versions redraws it; Download PDF opens the PDF
//   2. the medical director signing 2.0: the approve dialog has "What changed", which opens the same comparison
//   3. a PDF version: the comparison says it is available for Word and text files
//   4. a finding's suggested SOPs: a document found only by a word in its text, with the reason and about 20 words around it
//   5. My sign-offs at phone width, light and dark: a Staff login approving a document has "What changed", which shows the approved
//      version against the one being decided, with no version pickers
// Run: PW_BASE=http://127.0.0.1:<port> SCRATCH_DB=<db the server uses> OUT=<dir> node scripts/verify-veritadc-redline-ui.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const { Document, Packer, Paragraph, TextRun } = require("docx");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT;
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail && !cond ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, path, body, token) => {
  const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  try { return { status: r.status, body: await r.json() }; } catch { return { status: r.status, body: {} }; }
};
const sql = (q, ...a) => { const d = new Database(process.env.SCRATCH_DB); try { const s = d.prepare(q); return s.reader ? s.get(...a) : s.run(...a); } finally { d.close(); } };
const upload = async (token, path, buffer, name, type, fields = {}) => {
  const fd = new FormData();
  fd.append("file", new Blob([buffer], { type }), name);
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  const r = await fetch(`${BASE}${path}`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: fd });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const docx = async (paras) => Buffer.from(await Packer.toBuffer(new Document({ sections: [{ children: paras.map((p) => new Paragraph({ children: [new TextRun(p)] })) }] })));
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const stamp = Date.now();
const PW = ["Zq", "redline", "9x!"].join("-");
const now = new Date().toISOString();
const TITLE = "Glucose Meter Quality Control";

// ── Setup: a lab with its medical director and an editor; one approved Word document with 2.0 in review; one with a PDF version;
//    one whose text holds a word a finding names ──
const reg = async (tag, name) => {
  const email = `redline-ui-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true });
  return { email, id: Number(r.body.user?.id), token: r.body.token, user: r.body.user };
};
const owner = await reg("owner", "Avery Owner");
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: "Sample Regional Medical Center (redline QA)", plan: "hospital", isWarehouse: true })).body.labId;
const md = await reg("md", "Jordan Ellis");
const editor = await reg("editor", "Casey Editor");
sql("UPDATE labs SET has_completed_onboarding = 1, medical_director_email = ?, clia_number = '22D0999999' WHERE id = ?", md.email, labId);
for (const p of [md, editor]) {
  sql("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', 'active', 1, ?, ?, ?)", labId, p.id, now, now, now);
  sql("UPDATE users SET lab_id = ?, has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", labId, p.id);
  sql("INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, seat_type, lab_id, permissions) VALUES (?, ?, ?, ?, ?, 'active', 'active', ?, '{\"mode\":\"edit_all\"}')", owner.id, p.email, p.id, now, now, labId);
  sql("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?", p.id);
  p.token = (await call("POST", "/api/auth/login", { email: p.email, password: PW })).body.token;
}
sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", owner.id);
const P = `/api/labs/${labId}/veritapolicy`;
const V1 = [TITLE, "1. Purpose", "This procedure covers glucose meter quality control at every testing site.", "2. Procedure", "Run two levels of control each day before patient testing.", "Record the results in the quality control log.", "Discard test strips 30 days after opening.", "3. References", "Manufacturer instructions for use."];
const V2 = [TITLE, "1. Purpose", "This procedure covers glucose meter quality control at every testing site.", "2. Procedure", "Run two levels of control each day and after every new lot before patient testing.", "Record the results in the quality control log.", "Discard test strips 90 days after opening.", "Notify the point of care coordinator of any failure.", "3. References", "Manufacturer instructions for use."];
const d = await upload(editor.token, `${P}/documents`, await docx(V1), "glucose-qc.docx", DOCX, { title: TITLE, doc_number: "POC-7" });
const docId = d.body.id;
sql("UPDATE policy_documents SET status = 'approved', approved_version_id = current_version_id, effective_date = '2026-01-05', next_review_date = '2027-01-05' WHERE id = ?", docId);
await upload(editor.token, `${P}/documents/${docId}/versions`, await docx(V2), "glucose-qc-2.docx", DOCX, { is_major_revision: "true" });
const wf = await call("POST", `${P}/workflows`, { name: "Director approval" }, owner.token);
await call("POST", `${P}/workflows/${wf.body.id}/steps`, { stepName: "Medical director or designee", requiredRole: "specific_user", specificUserId: md.id }, owner.token);
const sub = await call("POST", `${P}/documents/${docId}/submit`, { workflowId: wf.body.id }, owner.token);
const p = await upload(editor.token, `${P}/documents`, Buffer.from("Label printer setup.\nLoad the labels.\n"), "printer.txt", "text/plain", { title: "Label Printer Setup" });
const { PDFDocument } = require("pdf-lib");
await upload(editor.token, `${P}/documents/${p.body.id}/versions`, Buffer.from(await (await PDFDocument.create()).save()), "printer.pdf", "application/pdf");
const g = await upload(editor.token, `${P}/documents`, Buffer.from("Section 4. Each testing site keeps its own log. The operator wipes the glucometer with an approved disinfectant wipe after each use and lets it dry for two minutes before the next test."), "oversight.txt", "text/plain", { title: "Point of Care Oversight" });
sql("UPDATE policy_documents SET status = 'approved', approved_version_id = current_version_id, next_review_date = '2027-01-05' WHERE id = ?", g.body.id);
const t = await upload(editor.token, `${P}/documents`, Buffer.from("Made-up cleaning log."), "log.txt", "text/plain", { title: "Glucometer Cleaning Log" });
sql("UPDATE policy_documents SET status = 'approved', approved_version_id = current_version_id, next_review_date = '2027-01-05' WHERE id = ?", t.body.id);
const finding = (await call("POST", `/api/labs/${labId}/findings`, { accreditor: "CMS", anchor_date: "2026-11-01", standard_ref: "42 CFR 493.1252", finding_number: "D5413", description: "Made-up: glucometer cleaning between patients was not documented" }, editor.token)).body.id;
check("0. a lab, its director and an editor; 1.0 approved and 2.0 in review on the director's route; a PDF version; a finding", !!labId && !!docId && sub.status === 200 && !!finding, `${labId} ${docId} ${sub.status} ${finding}`);
// A Staff login on the roster who approves a second document from My sign-offs (coordinator 2026-12-07).
const sam = await reg("sam", "Sam Rivera");
const staffLab = sql("SELECT id FROM staff_labs WHERE tier2_lab_id = ?", labId)?.id
  ?? Number(sql("INSERT INTO staff_labs (user_id, lab_name, clia_number, tier2_lab_id, created_at, updated_at) VALUES (?, 'Sample Regional Medical Center', '22D0999999', ?, ?, ?)", owner.id, labId, now, now).lastInsertRowid);
const samEmp = Number(sql("INSERT INTO staff_employees (lab_id, tier2_lab_id, user_id, last_name, first_name, title, status, created_at, updated_at) VALUES (?, ?, ?, 'Rivera', 'Sam', 'Medical Laboratory Scientist', 'active', ?, ?)", staffLab, labId, owner.id, now, now).lastInsertRowid);
sql("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', 'active', 1, ?, ?, ?)", labId, sam.id, now, now, now);
sql("UPDATE users SET lab_id = ?, has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", labId, sam.id);
sql("INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, seat_type, lab_id, staff_employee_id, permissions) VALUES (?, ?, ?, ?, ?, 'active', 'staff_portal', ?, ?, '{}')", owner.id, sam.email, sam.id, now, now, labId, samEmp);
sql("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?", sam.id);
sam.token = (await call("POST", "/api/auth/login", { email: sam.email, password: PW })).body.token;
const CENT = "Centrifuge Maintenance";
const c1 = await upload(editor.token, `${P}/documents`, await docx([CENT, "Wipe the rotor weekly with disinfectant.", "Check the lid seal monthly."]), "centrifuge.docx", DOCX, { title: CENT, doc_number: "GEN-12" });
sql("UPDATE policy_documents SET status = 'approved', approved_version_id = current_version_id, next_review_date = '2027-01-05' WHERE id = ?", c1.body.id);
await upload(editor.token, `${P}/documents/${c1.body.id}/versions`, await docx([CENT, "Wipe the rotor daily with disinfectant.", "Check the lid seal monthly.", "Record each check in the log."]), "centrifuge-2.docx", DOCX);
const benchRoute = await call("POST", `${P}/workflows`, { name: "Bench review" }, owner.token);
await call("POST", `${P}/workflows/${benchRoute.body.id}/steps`, { stepName: "Bench review", requiredRole: "specific_user", specificUserId: sam.id }, owner.token);
const csub = await call("POST", `${P}/documents/${c1.body.id}/submit`, { workflowId: benchRoute.body.id }, owner.token);
check("0. Sam, on a Staff login, has the centrifuge procedure's 1.1 waiting on his step", csub.status === 200, `${csub.status}`);

const browser = await chromium.launch();
const problems = [];
const open = async (who, path, scheme, width) => {
  const ctx = await browser.newContext({ viewport: { width, height: width < 500 ? 844 : 1000 }, colorScheme: scheme });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => problems.push(String(e)));
  await page.goto(`${BASE}/`);
  await page.evaluate(([tok, u, l, dark]) => {
    localStorage.setItem("veritas_token", tok);
    localStorage.setItem("veritas_user", JSON.stringify({ ...u, hasCompletedOnboarding: true, onboardingSeen: true }));
    localStorage.setItem("veritas_active_lab_id", String(l));
    if (dark) localStorage.setItem("theme", "dark");
  }, [who.token, who.user, labId, scheme === "dark"]);
  await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
  return { ctx, page };
};
const fits = async (page, el, width) => {
  const box = (await el.count()) ? await el.boundingBox() : null;
  return !!box && box.x >= -1 && box.x + box.width <= width + 1 && (await page.evaluate(() => document.documentElement.scrollWidth)) <= width + 1;
};
const isDark = (page) => page.evaluate(() => document.documentElement.classList.contains("dark"));
const views = [["light", 1280], ["dark", 1280], ["light", 390], ["dark", 390]];
const docsPage = `/labs/${labId}/veritapolicy-app/my-policies`;
const openDocView = async (page, title) => {
  const row = page.locator("tr, li, div[role='row']").filter({ hasText: title }).filter({ has: page.getByRole("button", { name: "View" }) });
  await row.first().waitFor({ timeout: 30000 }).catch(() => {});
  await row.first().getByRole("button", { name: "View" }).first().click();
};

// ── 1. The editor compares from the version history ──
for (const [scheme, width] of views) {
  const { ctx, page } = await open(editor, docsPage, scheme, width);
  await openDocView(page, TITLE);
  const btn = page.getByTestId("compare-open");
  await btn.waitFor({ timeout: 20000 }).catch(() => {});
  if (await btn.count()) { await btn.scrollIntoViewIfNeeded(); await btn.click(); }
  const dlg = page.getByTestId("compare-dialog");
  const red = page.getByTestId("compare-redline");
  await red.waitFor({ timeout: 20000 }).catch(() => {});
  const txt = (await red.count()) ? await red.innerText() : "";
  const dels = await red.locator("del").allInnerTexts().catch(() => []);
  const ins = await red.locator("ins").allInnerTexts().catch(() => []);
  const counts = (await page.getByTestId("compare-counts").count()) ? await page.getByTestId("compare-counts").innerText() : "";
  const from = await page.getByTestId("compare-from").inputValue().catch(() => "");
  check(`1. ${scheme} ${width}: "Compare versions" opens 1.0 against 2.0: "30" struck through, the new words underlined, the counts, inside the screen`,
    txt.includes("Discard test strips") && dels.join("|") === "30" && ins.map((s) => s.trim()).join("|") === "and after every new lot|90|Notify the point of care coordinator of any failure."
      && counts.includes("3 changes: 15 words added, 1 word removed.") && (await fits(page, dlg, width)) && (await isDark(page)) === (scheme === "dark")
      && (await page.getByTestId("compare-from").locator("option:checked").innerText()).startsWith("Version 1.0, Approved version in effect"),
    JSON.stringify({ dels, ins, counts: counts.slice(0, 120), from, fits: await fits(page, dlg, width) }));
  await dlg.screenshot({ path: `${OUT}/compare-${scheme}-${width}.png` }).catch(() => {});
  if (scheme === "light" && width === 1280) {
    await page.getByTestId("compare-changes-only").check();
    const shown = await red.locator("p").count();
    check("1. light 1280: \"Only paragraphs with changes\" leaves the 3 that changed", shown === 3, `${shown}`);
    await dlg.screenshot({ path: `${OUT}/compare-changes-only-light-1280.png` }).catch(() => {});
    await page.getByTestId("compare-changes-only").uncheck();
    // Download PDF opens the comparison as a PDF in a new tab.
    // Headless Chromium has no PDF viewer, so the new tab is checked by the PDF the click fetched for it.
    const [popup, pdfRes] = await Promise.all([
      page.waitForEvent("popup", { timeout: 20000 }).catch(() => null),
      page.waitForResponse((r) => r.url().includes(`/documents/${docId}/compare.pdf`), { timeout: 60000 }).catch(() => null),
      page.getByTestId("compare-pdf").click(),
    ]);
    // The page reads the body into the tab's blob, so the response's size is what is checked here (its bytes: the integration test, 5a).
    const size = Number(pdfRes?.headers()["content-length"] ?? 0);
    const audited = sql("SELECT COUNT(*) AS n FROM policy_audit_log WHERE document_id = ? AND action = 'versions_compared' AND details LIKE '%\"form\":\"pdf\"%'", docId).n;
    check("1. light 1280: Download PDF opens a new tab with the comparison's PDF, and it is on the audit trail",
      !!popup && pdfRes?.status() === 200 && pdfRes.headers()["content-type"] === "application/pdf" && size > 1000 && audited >= 1,
      `${!!popup} ${pdfRes?.status()} ${pdfRes?.headers()["content-type"]} ${size} ${audited}`);
    if (popup) await popup.close().catch(() => {});
    // Picking the versions the other way round redraws the redline.
    const v1 = sql("SELECT approved_version_id AS v FROM policy_documents WHERE id = ?", docId).v, v2 = sql("SELECT current_version_id AS v FROM policy_documents WHERE id = ?", docId).v;
    await page.getByTestId("compare-from").selectOption(String(v2));
    const same = page.getByTestId("compare-error");
    await same.waitFor({ timeout: 15000 }).catch(() => {});
    check("1. light 1280: the same version on both sides is refused with a plain message, and no redline", (await same.count()) > 0 && (await same.innerText()).includes("Pick two different versions.") && (await red.count()) === 0);
    await page.getByTestId("compare-to").selectOption(String(v1));
    await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="compare-redline"] ins')].some((e) => e.textContent === "30"), null, { timeout: 15000 }).catch(() => {});
    const back = await red.locator("ins").allInnerTexts();
    check("1. light 1280: 2.0 against 1.0 reads the other way round", back.includes("30"), back.join("|"));
  }
  await ctx.close();
}

// ── 2. The director, signing 2.0, sees what changed ──
for (const [scheme, width] of views) {
  const { ctx, page } = await open(md, docsPage, scheme, width);
  const item = page.locator("li").filter({ hasText: TITLE }).filter({ has: page.getByRole("button", { name: "Approve" }) });
  await item.first().waitFor({ timeout: 30000 }).catch(() => {});
  if (await item.count()) await item.first().getByRole("button", { name: "Approve" }).click();
  const link = page.getByTestId("what-changed");
  await link.waitFor({ timeout: 20000 }).catch(() => {});
  const signDlg = page.getByRole("dialog").filter({ hasText: "Approve this policy" });
  const hasLink = (await link.count()) > 0;
  await signDlg.screenshot({ path: `${OUT}/approve-what-changed-${scheme}-${width}.png` }).catch(() => {});
  if (hasLink) await link.click();
  const red = page.getByTestId("compare-redline");
  await red.waitFor({ timeout: 20000 }).catch(() => {});
  const dels = (await red.count()) ? await red.locator("del").allInnerTexts() : [];
  check(`2. ${scheme} ${width}: the approve dialog has "What changed", which opens the comparison against the approved version`,
    hasLink && dels.join("|") === "30" && (await fits(page, page.getByTestId("compare-dialog"), width)) && (await isDark(page)) === (scheme === "dark"), JSON.stringify({ hasLink, dels }));
  await page.getByTestId("compare-dialog").screenshot({ path: `${OUT}/approve-compare-${scheme}-${width}.png` }).catch(() => {});
  await ctx.close();
}

// ── 3. A PDF version ──
for (const [scheme, width] of [["light", 390], ["dark", 1280]]) {
  const { ctx, page } = await open(editor, docsPage, scheme, width);
  await openDocView(page, "Label Printer Setup");
  const btn = page.getByTestId("compare-open");
  await btn.waitFor({ timeout: 20000 }).catch(() => {});
  if (await btn.count()) await btn.click();
  const note = page.getByTestId("compare-unavailable");
  await note.waitFor({ timeout: 20000 }).catch(() => {});
  const said = (await note.count()) ? await note.innerText() : "";
  check(`3. ${scheme} ${width}: a PDF version: "Comparison is available for Word and text files", and no PDF button`,
    said.startsWith("Comparison is available for Word and text files (DOCX, TXT, HTML).") && said.includes("Version 1.1 is a PDF file") && (await page.getByTestId("compare-pdf").count()) === 0, said);
  await page.getByTestId("compare-dialog").screenshot({ path: `${OUT}/compare-pdf-version-${scheme}-${width}.png` }).catch(() => {});
  await ctx.close();
}

// ── 4. The finding's suggested SOPs ──
for (const [scheme, width] of views) {
  const { ctx, page } = await open(editor, `/labs/${labId}/veritaresponse/${finding}`, scheme, width);
  const list = page.getByTestId("finding-doc-suggestions");
  await list.waitFor({ timeout: 30000 }).catch(() => {});
  const snip = page.getByTestId(`finding-doc-snippet-${g.body.id}`);
  await snip.waitFor({ timeout: 15000 }).catch(() => {});
  const listText = (await list.count()) ? (await list.innerText()).replace(/\s+/g, " ") : "";
  const snipText = (await snip.count()) ? await snip.innerText() : "";
  const orderOk = listText.indexOf("Glucometer Cleaning Log") >= 0 && listText.indexOf("Glucometer Cleaning Log") < listText.indexOf("Point of Care Oversight");
  check(`4. ${scheme} ${width}: a document found only by a word in its text, with its reason and about 20 words around it, after the title match; inside the screen`,
    listText.includes("Found in the text: glucometer") && snipText === "\"... testing site keeps its own log. The operator wipes the glucometer with an approved disinfectant wipe after each use and ...\""
      && orderOk && (await fits(page, list, width)) && (await isDark(page)) === (scheme === "dark"), JSON.stringify({ listText: listText.slice(0, 300), snipText }));
  await list.scrollIntoViewIfNeeded().catch(() => {});
  await list.screenshot({ path: `${OUT}/finding-suggestions-${scheme}-${width}.png` }).catch(() => {});
  await page.screenshot({ path: `${OUT}/finding-page-${scheme}-${width}.png`, fullPage: true }).catch(() => {});
  await ctx.close();
}

// ── 5. My sign-offs: Sam, on a Staff login, sees what changed in the version he is deciding ──
for (const scheme of ["light", "dark"]) {
  const { ctx, page } = await open(sam, "/staff-access", scheme, 390);
  const tile = page.getByText("Approve Documents").first();
  await tile.waitFor({ timeout: 30000 }).catch(() => {});
  if (await tile.count()) await tile.click();
  const row = page.getByTestId("sp-approvals-row").filter({ hasText: CENT });
  await row.first().waitFor({ timeout: 15000 }).catch(() => {});
  if (await row.count()) await row.first().click();
  const link = page.getByTestId("sp-what-changed");
  await link.waitFor({ timeout: 20000 }).catch(() => {});
  const hasLink = (await link.count()) > 0;
  await page.screenshot({ path: `${OUT}/my-signoffs-what-changed-${scheme}-390.png` }).catch(() => {});
  if (hasLink) await link.click();
  const red = page.getByTestId("compare-redline");
  await red.waitFor({ timeout: 20000 }).catch(() => {});
  const dels = (await red.count()) ? await red.locator("del").allInnerTexts() : [];
  const ins = (await red.count()) ? (await red.locator("ins").allInnerTexts()).map((s) => s.trim()) : [];
  const pair = (await page.getByTestId("compare-pair").count()) ? await page.getByTestId("compare-pair").innerText() : "";
  const dlg = page.getByTestId("compare-dialog");
  check(`5. ${scheme} 390: My sign-offs has "What changed": the approved 1.0 against 1.1, the one Sam is deciding, no version pickers, inside the screen`,
    hasLink && dels.join("|") === "weekly" && ins.join("|") === "daily|Record each check in the log." && pair.startsWith("Approved version 1.0") && pair.includes("against version 1.1")
      && (await page.getByTestId("compare-from").count()) === 0 && (await fits(page, dlg, 390)) && (await isDark(page)) === (scheme === "dark"),
    JSON.stringify({ hasLink, dels, ins, pair }));
  await dlg.screenshot({ path: `${OUT}/my-signoffs-compare-${scheme}-390.png` }).catch(() => {});
  await ctx.close();
}

await browser.close();
check("no page errors", problems.length === 0, problems.slice(0, 3).join(" | "));
console.log(failures ? `${failures} FAIL` : "ALL PASS");
process.exit(failures ? 1 : 0);
