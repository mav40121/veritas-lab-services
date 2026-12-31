// scripts/verify-prior-system-wording-ui.mjs
//
// Browser receipt for the prior system's name per organization (Michael 2026-12-30: "adds a Lifepoint organization setting so
// Lifepoint's labs read the proposed wording on every screen and printout. Every other lab keeps "PolicyStat"."; REQ-209,
// server/priorSystemName.ts). It opens a PolicyStat document's view, My Policies, the compliance page and the inspector (surveyor)
// view in a real browser and asserts the wording for the state it is given:
//   EXPECT=hidden  the organization hides the name: "No version (carried over)", "(month only, from the prior system)", the
//                  carried-over notice without PolicyStat, "Carried over from the prior system", and no "PolicyStat" in any of
//                  those places (the document's own PDF is the loaded file and isn't read)
//   EXPECT=shown   today's wording: "No version (PolicyStat import)", "(month only, from PolicyStat)", today's notice
//   W1. My Policies: the document's row (version cell, month-only dates)
//   W2. the document's view: the carried-over panel (heading, notice, Version row, dates, and the "Loaded into ... by <loaded_by>"
//       line, REQ-209 2026-12-31) and its version history; a failure prints the offending line
//   W3. the compliance page: every month-only row reads the state's words (none listed today: SKIP, not a failure)
//   W4. the inspector view: the document's row and its carried-over panel (no link given on production: SKIP)
//   W5. local run only: the lab's MediaLab document reads as it always did, in either state
//   W6. the document's audit trail dialog: the load's row (loaded_by, source_system) and the correction's row (corrected_by);
//       hidden, no "PolicyStat" anywhere in it. A local run loads with loaded_by "Veritas Lab Services (PolicyStat export load)"
//       and corrects with "Veritas Lab Services (PolicyStat load correction)", the shapes the PolicyStat load writes (made up).
//
// Two ways to run it:
//   Local (writes made-up data; refuses any host but localhost): a production build on a scratch DB, ADMIN_SECRET test-admin-secret.
//     It makes an organization, a lab, a PolicyStat and a MediaLab document through the real bulk-load route and, for
//     EXPECT=hidden, turns the setting on through the real admin route.
//     PW_BASE=http://localhost:5329 SCRATCH_DB=<db> OUT=<dir> EXPECT=hidden node scripts/verify-prior-system-wording-ui.mjs
//   Production (reads only; nothing is written but what any reader's visit records, e.g. the document's view in its audit trail):
//     PW_BASE=https://www.veritaslabservices.com TOKEN=<a session token of someone in the lab> LAB_ID=<lab> DOC_ID=<a PolicyStat
//     document> [SURVEYOR_TOKEN=<an existing inspector link's token>] EXPECT=hidden OUT=<dir> node scripts/verify-prior-system-wording-ui.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");

const BASE = (process.env.PW_BASE || "").replace(/\/+$/, "");
const OUT = process.env.OUT || ".";
const EXPECT = process.env.EXPECT;
if (!BASE) throw new Error("PW_BASE is required.");
if (EXPECT !== "hidden" && EXPECT !== "shown") throw new Error("EXPECT must be hidden or shown.");
const LOCAL = !process.env.TOKEN;
if (LOCAL && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) throw new Error("Without TOKEN this makes made-up data, so it runs on a local server only.");

let failures = 0, passes = 0, skips = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const skip = (name, why) => { console.log(`SKIP  ${name}  :: ${why}`); skips++; };
const call = async (method, path, body, token, headers = {}) => {
  const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};

const HIDDEN = EXPECT === "hidden";
const W = HIDDEN
  ? {
      label: "No version (carried over)", month: "(month only, from the prior system)", heading: "Carried over from the prior system",
      notice: "History carried over from the prior system, with its original dates. The people in the document's own Approval Signatures table approved it in the prior system, not in VeritaAssure®.",
      summary: "Carried over from the prior system, which gives no version number",
    }
  : {
      label: "No version (PolicyStat import)", month: "(month only, from PolicyStat)", heading: "Carried over from PolicyStat",
      notice: "History carried over from the prior system (PolicyStat), with its original dates. The people in the document's own Approval Signatures table approved it in PolicyStat, not in VeritaAssure®.",
      summary: "Carried over from PolicyStat, which gives no version number",
    };
// In the hidden state the name appears nowhere we read; in the shown state it must still be there. Case aside, with or without a
// space, as the stored-text rule reads it (shared/policyCarriedOver.ts shownPriorText).
const NAMES_IT = /policy\s?stat/i;
const nameRule = (text) => (HIDDEN ? !NAMES_IT.test(text) : NAMES_IT.test(text));
// On a failure, the line that breaks the rule (every such line when hidden), else the first 400 characters.
const offending = (text) => {
  const lines = String(text).split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const bad = HIDDEN ? lines.filter((l) => NAMES_IT.test(l)) : [];
  return bad.length ? `offending line(s): ${bad.map((l) => JSON.stringify(l)).join(" | ")}` : String(text).slice(0, 400);
};
// The text the PolicyStat load stores on a record (REQ-209, 2026-12-31): loaded_by on the record and its audit row, and the
// correction's corrected_by. Made up for a local run in the exact shape the load writes; on production it is read, never written.
const LOADED_BY = "Veritas Lab Services (PolicyStat export load)";
const CORRECTED_BY = "Veritas Lab Services (PolicyStat load correction)";
const LOADED_BY_SHOWN = HIDDEN ? "Veritas Lab Services (prior system export load)" : LOADED_BY;
const CORRECTED_BY_SHOWN = HIDDEN ? "Veritas Lab Services (prior system load correction)" : CORRECTED_BY;
// The batch label's token: "policystat-<lab>-..." as stored, "prior-system-<lab>-..." when hidden.
const BATCH_TOKEN = HIDDEN ? "prior-system" : "policystat";

let TOKEN = process.env.TOKEN, LAB_ID = Number(process.env.LAB_ID), DOC_ID = Number(process.env.DOC_ID), SURVEYOR = process.env.SURVEYOR_TOKEN || null;
let mlTitle = null;

if (LOCAL) {
  // ── Made-up setup on the local scratch DB ──
  const ADMIN = "test-admin-secret";
  const { PDFDocument, StandardFonts } = require("pdf-lib");
  const Database = require("better-sqlite3");
  if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB (the local server's scratch database) is required for a local run.");
  const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a); } finally { db.close(); } };
  const stamp = Date.now();
  const email = `priorname-ui-${EXPECT}-${stamp}@example.com`;
  const reg = await call("POST", "/api/auth/register", { email, password: ["Prior", "name", "UI", "209!"].join("-"), name: "Riley Owner", hipaa_acknowledged: true });
  TOKEN = reg.body.token;
  const labName = `Made Up Lab ${EXPECT}`;
  LAB_ID = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName, plan: "hospital", isWarehouse: true })).body.labId;
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital' WHERE email = ?", email);
  sql("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?", LAB_ID);
  const ownerId = sql("SELECT owner_user_id AS o FROM labs WHERE id = ?", LAB_ID).o;
  const orgId = Number(sql("INSERT INTO organizations (name, created_at, updated_at) VALUES (?, datetime('now'), datetime('now'))", `Made-up Health ${EXPECT} ${stamp}`).lastInsertRowid);
  sql("UPDATE labs SET organization_id = ? WHERE id = ?", orgId, LAB_ID);
  if (HIDDEN) {
    const dry = await call("POST", `/api/admin/organizations/${orgId}/prior-system-name`, { hide: true }, undefined, { "x-admin-secret": ADMIN });
    const set = await call("POST", `/api/admin/organizations/${orgId}/prior-system-name`, { hide: true, dryRun: false, expectedLabs: dry.body.labs }, undefined, { "x-admin-secret": ADMIN });
    if (set.status !== 200 || set.body.readBack?.hidden !== true) throw new Error(`admin route failed ${set.status} ${JSON.stringify(set.body)}`);
    console.log(`setup: organization ${orgId} hides the name (dry run labs ${dry.body.labs}, audit row ${set.body.auditId})`);
  }
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  ["Made-up Arterial Blood Gas Procedure", "Purpose: an invented procedure for a test.", "", "Approval Signatures", "Made-Up Director: Laboratory      05/2024"]
    .forEach((t, i) => page.drawText(t, { x: 50, y: 740 - i * 20, size: 11, font }));
  const pdfBytes = Buffer.from(await pdf.save());
  const send = async (meta, face) => {
    const fd = new FormData();
    fd.append("meta", JSON.stringify(meta));
    fd.append("document", new Blob([pdfBytes]), "document.pdf");
    if (face) fd.append("face_page", new Blob([face], { type: "text/html" }), "face-page.html");
    const r = await fetch(`${BASE}/api/admin/veritadc/bulk-load/document`, { method: "POST", headers: { "x-admin-secret": ADMIN }, body: fd });
    const j = await r.json();
    if (r.status !== 201) throw new Error(`load failed ${r.status} ${JSON.stringify(j)}`);
    return j.documentId;
  };
  // loaded_by and the batch in the shape the PolicyStat load writes them (made up: no customer's batch or lab).
  const batch = `policystat-${LAB_ID}-made-up-ui`;
  const common = { labId: LAB_ID, expectedLabName: labName, ownerUserId: ownerId, batch, loadedBy: LOADED_BY, remindersStartOn: "2027-06-01", author: null, reviewRows: 0, versionCount: 0, alsoFiledIn: [], convertedFrom: null, originalFilename: null };
  DOC_ID = await send({ ...common, sourceSystem: "PolicyStat", sourceKind: "policystat", sourceStatus: "Active", docNumber: "90000001", title: "Made-up Arterial Blood Gas Procedure",
    titleAsExported: "Made-up Arterial Blood Gas Procedure", version: null, effectiveDate: "2024-05-01", lastApprovalOrReview: "2024-05-01", nextReviewDue: "2028-05-01",
    reviewIntervalMonths: 24, approvalRows: 1, manualPath: ["Laboratory - Made-up Chemistry"] });
  // The load's correction through the real admin route, so the audit trail holds a carried_corrected row too.
  const fixed = await call("POST", "/api/admin/veritadc/bulk-load/correct", { labId: LAB_ID, expectedLabName: labName, documentId: DOC_ID, docNumber: "90000001",
    expect: { approvalRows: 1, title: "Made-up Arterial Blood Gas Procedure" }, set: { approvalRows: 2 }, correctedBy: CORRECTED_BY, go: "made-up local run", batch }, undefined, { "x-admin-secret": ADMIN });
  if (fixed.status !== 200 || fixed.body.result !== "corrected") throw new Error(`correction failed ${fixed.status} ${JSON.stringify(fixed.body)}`);
  mlTitle = "Made-up MediaLab Procedure";
  await send({ ...common, sourceSystem: "MediaLab", sourceStatus: "approved and current", docNumber: "ML 7", title: mlTitle, titleAsExported: mlTitle,
    version: "2.1", effectiveDate: "2024-03-15", lastApprovalOrReview: "2026-01-20", nextReviewDue: "2028-01-20", reviewIntervalMonths: 12, approvalRows: 1, manualPath: ["Made-up General"] },
    "<html><body><p>Made-up signature face page.</p></body></html>");
  // Due soon, so the compliance page lists it (its month-only date is moved inside the 30-day window).
  sql("UPDATE policy_documents SET next_review_date = date('now', '+10 days') WHERE id = ?", DOC_ID);
  SURVEYOR = (await call("POST", `/api/labs/${LAB_ID}/veritapolicy/surveyor-links`, { label: "Made-up visit", expiresInDays: 7 }, TOKEN)).body.token;
}
if (!TOKEN || !LAB_ID || !DOC_ID) throw new Error("TOKEN, LAB_ID and DOC_ID are required on a production run.");

const docRead = await call("GET", `/api/labs/${LAB_ID}/veritapolicy/documents/${DOC_ID}`, undefined, TOKEN, { "X-Active-Lab-Id": String(LAB_ID) });
const title = docRead.body.document?.title;
check("W0. the document opens and is a PolicyStat record", docRead.status === 200 && !!title && docRead.body.carried?.signatures_in_document === true && docRead.body.carried?.source_system === "PolicyStat",
  `HTTP ${docRead.status} ${JSON.stringify(docRead.body.carried ?? docRead.body).slice(0, 160)}`);
if (!title) { console.log(`\n${passes} PASS, ${failures} FAIL, ${skips} SKIP`); process.exit(1); }

const browser = await chromium.launch();
const openAs = async (path, opts = {}) => {
  const context = await browser.newContext({ viewport: opts.viewport || { width: 1300, height: 950 } });
  const page = await context.newPage();
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, TOKEN]);
  await page.evaluate(([t, u, l]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u.user || u)); localStorage.setItem("veritas_active_lab_id", String(l)); }, [TOKEN, me, LAB_ID]);
  await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
  return page;
};
const DOCS = `/labs/${LAB_ID}/veritapolicy-app/my-policies`;
const rowOf = (p, t) => p.locator("tr", { hasText: t }).first();

try {
  // W1 My Policies
  const page = await openAs(DOCS);
  await page.getByText(title).first().waitFor({ timeout: 30000 });
  const row = rowOf(page, title);
  const rowText = await row.innerText();
  const versionCell = (await row.locator('[data-testid^="doc-version-"]').innerText()).trim();
  check(`W1a. My Policies: the version reads "${W.label}"`, versionCell === W.label, versionCell);
  check(`W1b. My Policies: the dates read "${W.month}"`, rowText.includes(W.month), rowText.slice(0, 300));
  check(`W1c. My Policies: the row ${HIDDEN ? "never names" : "still names"} PolicyStat`, nameRule(rowText), rowText.slice(0, 300));
  await page.screenshot({ path: `${OUT}/prior-system-${EXPECT}-list.png` });
  if (mlTitle) {
    const ml = await rowOf(page, mlTitle).innerText();
    check("W5a. the MediaLab row reads v2.1 and full dates, in either state", /v2\.1/i.test(ml) && !ml.includes("month only") && !ml.includes("prior system"), ml.slice(0, 200));
  }

  // W2 the document's view
  await row.getByRole("button", { name: /^view$/i }).click();
  await page.getByRole("dialog").first().waitFor({ timeout: 15000 });
  const panel = page.getByTestId("carried-over-panel");
  await panel.waitFor({ timeout: 15000 });
  const panelText = await panel.innerText();
  const heading = (await page.getByTestId("carried-over-heading").innerText()).trim();
  const notice = (await page.getByTestId("carried-over-notice").innerText()).trim();
  check(`W2a. the panel's heading reads "${W.heading}"`, heading === W.heading, heading);
  check("W2b. the carried-over notice is the state's wording, word for word", notice === W.notice, notice);
  check(`W2c. Version reads "${W.label}"`, new RegExp(`Version\\s*${W.label.replace(/[()]/g, "\\$&")}`).test(panelText), panelText.slice(0, 400));
  check(`W2d. the panel's dates read "${W.month}"`, panelText.includes(W.month), panelText.slice(0, 400));
  check(`W2e. the panel ${HIDDEN ? "never names" : "still names"} PolicyStat; no em dash`, nameRule(panelText) && !panelText.includes("\u2014"), offending(panelText));
  // The panel's last line prints the stored loaded_by (REQ-209, 2026-12-31): worded by the one rule when the name is hidden.
  const loadedLine = panelText.split(/\n+/).map((l) => l.trim()).find((l) => l.startsWith("Loaded into VeritaDC")) || "";
  if (LOCAL) check(`W2g. the panel's "Loaded into" line names the loader as "${LOADED_BY_SHOWN}"`, loadedLine.includes(` by ${LOADED_BY_SHOWN}`), JSON.stringify(loadedLine));
  else if (HIDDEN) check("W2g. the panel's \"Loaded into\" line never names PolicyStat", !!loadedLine && !NAMES_IT.test(loadedLine), JSON.stringify(loadedLine));
  else skip("W2g. the panel's \"Loaded into\" line", "production, shown state: whatever the load stored");
  const history = page.getByTestId("version-history");
  if (await history.count()) {
    const h = await history.first().innerText();
    check(`W2f. the version history reads "${W.label}" and "${W.summary}"`, h.includes(W.label) && h.includes(W.summary) && nameRule(h), h.slice(0, 300));
  } else skip("W2f. the version history", "not shown to this reader");
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/prior-system-${EXPECT}-document.png` });

  // W6 the document's audit trail (View full audit trail): the load's rows show the stored loaded_by and corrected_by
  const trailButton = page.getByTestId("audit-trail-button");
  if (await trailButton.isVisible()) {
    await trailButton.click();
    const list = page.getByTestId("audit-trail-list");
    await list.waitFor({ timeout: 15000 });
    const trailText = await list.innerText();
    check(`W6a. the audit trail ${HIDDEN ? "never names" : "still names"} PolicyStat`, nameRule(trailText), offending(trailText));
    const loadEvent = (trailText.split(/\n+/).find((l) => l.includes("loaded_by:")) || "").trim();
    if (LOCAL) {
      check(`W6b. the load's row shows "loaded_by: ${LOADED_BY_SHOWN}"`, trailText.includes(`loaded_by: ${LOADED_BY_SHOWN}`), JSON.stringify(loadEvent));
      check(`W6c. the correction's row shows "corrected_by: ${CORRECTED_BY_SHOWN}"`, trailText.includes(`corrected_by: ${CORRECTED_BY_SHOWN}`), offending(trailText));
      check(`W6d. the load's row shows source_system ${HIDDEN ? "the prior system" : "PolicyStat"}`, trailText.includes(`source_system: ${HIDDEN ? "the prior system" : "PolicyStat"}`), JSON.stringify(loadEvent));
      const batchShown = `batch: ${BATCH_TOKEN}-${LAB_ID}-made-up-ui`;
      check(`W6e. the correction's row shows "${batchShown}"`, trailText.replace(/\s+/g, " ").includes(batchShown), offending(trailText));
    } else if (HIDDEN && loadEvent) check("W6b. the load's row shows loaded_by without PolicyStat", !NAMES_IT.test(loadEvent), JSON.stringify(loadEvent));
    else skip("W6b. the load's row", HIDDEN ? "no loaded_by line in this document's trail" : "production, shown state: whatever the load stored");
    await page.waitForTimeout(600); // the dialog's opening animation, so the screenshot shows it settled
    await page.screenshot({ path: `${OUT}/prior-system-${EXPECT}-audit-trail.png` });
    await page.keyboard.press("Escape");
  } else skip("W6. the audit trail", "not shown to this reader");

  // W3 the compliance page
  const comp = await openAs(`/labs/${LAB_ID}/veritapolicy-app/compliance`);
  await comp.waitForTimeout(1500);
  const items = await comp.locator("li", { hasText: "month only" }).allInnerTexts();
  if (items.length) {
    check(`W3a. the compliance page: every month-only row (${items.length}) reads "${W.month}"`, items.every((t) => t.includes(W.month)), items.slice(0, 3).join(" | ").slice(0, 300));
    if (LOCAL) check("W3b. the compliance page lists the made-up document due soon", items.some((t) => t.includes(title)), items.join(" | ").slice(0, 300));
  } else skip("W3a. the compliance page's month-only rows", "no PolicyStat document is due soon or overdue now");
  if (HIDDEN) {
    const compText = await comp.locator("body").innerText();
    check("W3c. the compliance page never names PolicyStat", !compText.includes("PolicyStat"), compText.match(/.{0,80}PolicyStat.{0,80}/)?.[0] ?? "");
  }
  await comp.screenshot({ path: `${OUT}/prior-system-${EXPECT}-compliance.png`, fullPage: true });

  // W4 the inspector view
  if (SURVEYOR) {
    const sv = await (await browser.newContext({ viewport: { width: 1300, height: 950 } })).newPage();
    await sv.goto(`${BASE}/surveyor/${SURVEYOR}`, { waitUntil: "networkidle" });
    await sv.getByText(title).first().waitFor({ timeout: 30000 });
    const li = await sv.locator("li", { hasText: title }).first().innerText();
    check(`W4a. the inspector's row reads "${W.label}" and "${W.month}"`, li.includes(W.label) && li.includes(W.month) && nameRule(li), li.slice(0, 300));
    await sv.locator("li", { hasText: title }).first().getByRole("button", { name: /view/i }).click();
    await sv.getByTestId("carried-over-panel").waitFor({ timeout: 15000 });
    const svNotice = (await sv.getByTestId("carried-over-notice").innerText()).trim();
    const svPanel = await sv.getByTestId("carried-over-panel").innerText();
    check("W4b. the inspector's carried-over notice is the state's wording", svNotice === W.notice && nameRule(svPanel), svNotice === W.notice ? offending(svPanel) : svNotice);
    if (LOCAL) check(`W4c. the inspector's "Loaded into" line names the loader as "${LOADED_BY_SHOWN}"`, svPanel.includes(` by ${LOADED_BY_SHOWN}`), offending(svPanel));
    await sv.screenshot({ path: `${OUT}/prior-system-${EXPECT}-inspector.png` });
  } else skip("W4. the inspector view", "no SURVEYOR_TOKEN given (a production run doesn't make a link)");
} finally {
  await browser.close();
}
console.log(`\n${passes} PASS, ${failures} FAIL, ${skips} SKIP`);
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
