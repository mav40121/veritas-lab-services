// scripts/verify-veritadc-policystat-ui.mjs
//
// Browser receipt for a PolicyStat load (Michael 2026-12-28, option 1; server/veritadcBulkLoad.ts sourceKind "policystat").
// On a local production build, a scratch DB, a made-up lab and made-up documents loaded through the real admin route
// (one PolicyStat-style PDF with an Approval Signatures table, one MediaLab-style document for contrast):
//   P1. the documents list: the PolicyStat document reads "No version (PolicyStat import)", never v1.0, and its dates read
//       "MM/YYYY (month only, from PolicyStat)"; the MediaLab one still reads v2.1 and a full date
//   P2. the document view: the notice names the document's own Approval Signatures table; Version reads the unstated label;
//       Signature record reads the Approval Signatures table; the dates are month only; there is no face page button
//   P3. the MediaLab document's view is as before: its version, its face page button, day dates
//   P4. the inspector link: month-only dates, the unstated label, the same history
//   P5. dark mode and phone width
// Run: PW_BASE=http://localhost:5196 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-veritadc-policystat-ui.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const { PDFDocument, StandardFonts } = require("pdf-lib");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
if (!/^http:\/\/(localhost|127\.0\.0\.1)/.test(BASE || "")) throw new Error("Runs on a local server only: it writes made-up data.");
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, path, body, token) => {
  const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a); } finally { db.close(); } };
const UNSTATED = "No version (PolicyStat import)";
const stamp = Date.now();
const email = `policystat-ui-${stamp}@example.com`;
const owner = await call("POST", "/api/auth/register", { email, password: ["Policy", "Stat", "77!"].join("-"), name: "Riley Owner", hipaa_acknowledged: true });
const token = owner.body.token;
const labName = "Made Up Regional Lab";
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName, plan: "hospital", isWarehouse: true })).body.labId;
sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital' WHERE email = ?", email);
sql("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?", labId);
const ownerId = sql("SELECT owner_user_id AS o FROM labs WHERE id = ?", labId).o;

const pdf = await PDFDocument.create();
const p1 = pdf.addPage([612, 792]);
const font = await pdf.embedFont(StandardFonts.Helvetica);
["Current Status: Active      PolicyStat ID: 90000001", "Effective: 05/2024   Approved: 05/2024   Next Review: 05/2028", "Made-up Arterial Blood Gas Procedure",
  "Purpose: an invented procedure for a test.", "", "Approval Signatures", "Approver                          Date", "Made-Up Director: Laboratory      05/2024", "Made-Up Supervisor                04/2024"]
  .forEach((t, i) => p1.drawText(t, { x: 50, y: 740 - i * 20, size: 11, font }));
const pdfBytes = Buffer.from(await pdf.save());
const send = async (meta, doc, docName, face) => {
  const fd = new FormData();
  fd.append("meta", JSON.stringify(meta));
  fd.append("document", new Blob([doc]), docName);
  if (face) fd.append("face_page", new Blob([face], { type: "text/html" }), "face-page.html");
  const r = await fetch(`${BASE}/api/admin/veritadc/bulk-load/document`, { method: "POST", headers: { "x-admin-secret": ADMIN }, body: fd });
  const j = await r.json();
  if (r.status !== 201) throw new Error(`load failed ${r.status} ${JSON.stringify(j)}`);
  return j.documentId;
};
const common = { labId, expectedLabName: labName, ownerUserId: ownerId, batch: "made-up-ui", loadedBy: "Veritas Lab Services", remindersStartOn: "2027-06-01", author: null, reviewRows: 0, versionCount: 0, alsoFiledIn: [], convertedFrom: null, originalFilename: null };
await send({ ...common, sourceSystem: "PolicyStat", sourceKind: "policystat", sourceStatus: "Active", docNumber: "90000001", title: "Made-up Arterial Blood Gas Procedure",
  titleAsExported: "Made-up Arterial Blood Gas Procedure", version: null, effectiveDate: "2024-05-01", lastApprovalOrReview: "2024-05-01", nextReviewDue: "2028-05-01",
  reviewIntervalMonths: 24, approvalRows: 2, manualPath: ["Laboratory - Made-up Chemistry"] }, pdfBytes, "document.pdf", null);
await send({ ...common, sourceSystem: "MediaLab", sourceStatus: "approved and current", docNumber: "ML 7", title: "Made-up MediaLab Procedure", titleAsExported: "Made-up MediaLab Procedure",
  version: "2.1", effectiveDate: "2024-03-15", lastApprovalOrReview: "2026-01-20", nextReviewDue: "2027-01-20", reviewIntervalMonths: 12, approvalRows: 1, manualPath: ["Made-up General"] },
  pdfBytes, "document.pdf", "<html><body><p>Made-up signature face page.</p></body></html>");

const browser = await chromium.launch();
const openAs = async (path, opts = {}) => {
  const context = await browser.newContext({ viewport: opts.viewport || { width: 1300, height: 950 }, colorScheme: opts.colorScheme || "light" });
  const page = await context.newPage();
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, token]);
  await page.evaluate(([t, u, l, s]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u.user || u)); localStorage.setItem("veritas_active_lab_id", String(l)); localStorage.setItem("theme", s); }, [token, me, labId, opts.colorScheme || "light"]);
  await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
  return page;
};
const DOCS = `/labs/${labId}/veritapolicy-app/my-policies`;
const openDoc = async (p, title) => { await p.locator("tr", { hasText: title }).first().getByRole("button", { name: /^view$/i }).click(); await p.getByRole("dialog").first().waitFor({ timeout: 15000 }); };

// P1 the list
const page = await openAs(DOCS);
await page.getByText("Made-up Arterial Blood Gas Procedure").first().waitFor({ timeout: 20000 });
const psRow = await page.locator("tr", { hasText: "Made-up Arterial Blood Gas Procedure" }).first().innerText();
const psVersionCell = (await page.locator("tr", { hasText: "Made-up Arterial Blood Gas Procedure" }).first().locator('[data-testid^="doc-version-"]').innerText()).trim();
check("P1a. the PolicyStat row reads No version (PolicyStat import), as written (not in capitals)", psVersionCell === UNSTATED, psVersionCell);
check("P1b. never v1.0 or a bare 1.0", !/v?1\.0\b/.test(psRow), psRow.slice(0, 300));
check("P1c. its dates read month only, from PolicyStat", psRow.includes("effective 05/2024 (month only, from PolicyStat)") && psRow.includes("05/2028 (month only, from PolicyStat)"), psRow.slice(0, 300));
check("P1c2. its Updated column (the last approval) reads month only too, not 5/1/2024", psRow.includes("05/2024 (month only, from PolicyStat)") && !psRow.includes(new Date(2024, 4, 1).toLocaleDateString()), psRow.slice(0, 300));
const mlRow = await page.locator("tr", { hasText: "Made-up MediaLab Procedure" }).first().innerText();
check("P1d. the MediaLab row still reads v2.1 and a full date", /v2\.1/i.test(mlRow) && mlRow.includes(`effective ${new Date(2024, 2, 15).toLocaleDateString()}`) && !mlRow.includes("month only"), mlRow.slice(0, 300));
await page.screenshot({ path: `${OUT}/policystat-list.png` });

// P2 the PolicyStat document view
await openDoc(page, "Made-up Arterial Blood Gas Procedure");
const panel = page.getByTestId("carried-over-panel");
await panel.waitFor({ timeout: 15000 });
const t = await panel.innerText();
const notice = await page.getByTestId("carried-over-notice").innerText();
check("P2a. the notice names the document's own Approval Signatures table and PolicyStat", notice.includes("Approval Signatures table") && notice.includes("approved it in PolicyStat, not in VeritaAssure®"), notice);
check("P2b. Version reads the unstated label", /Version\s*No version \(PolicyStat import\)/.test(t), t.slice(0, 500));
check("P2c. the signature record is the Approval Signatures table in the document itself", /Signature record\s*The Approval Signatures table in the document itself \(2 approvals\)/.test(t), t.slice(0, 600));
check("P2d. the dates are month only", t.includes("05/2024 (month only, from PolicyStat)") && t.includes("05/2028 (month only, from PolicyStat)"), t.slice(0, 600));
check("P2e. no face page button", (await page.getByTestId("carried-face-page-button").count()) === 0);
check("P2f. no em dash and no 1.0 on the panel", !t.includes("\u2014") && !/\b1\.0\b/.test(t));
await panel.scrollIntoViewIfNeeded();
await page.screenshot({ path: `${OUT}/policystat-panel-light.png` });
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

// P3 the MediaLab document, unchanged
const page2 = await openAs(DOCS);
await page2.getByText("Made-up MediaLab Procedure").first().waitFor({ timeout: 20000 });
await openDoc(page2, "Made-up MediaLab Procedure");
await page2.getByTestId("carried-over-panel").waitFor({ timeout: 15000 });
const m = await page2.getByTestId("carried-over-panel").innerText();
check("P3a. the MediaLab document shows its version, its face page button and day dates", /Version\s*2\.1/.test(m) && (await page2.getByTestId("carried-face-page-button").count()) === 1 && m.includes(new Date(2024, 2, 15).toLocaleDateString()) && !m.includes("month only"), m.slice(0, 400));
check("P3b. its notice is the face page one", (await page2.getByTestId("carried-over-notice").innerText()).includes("signature face page"));

// P4 the inspector link
const link = await call("POST", `/api/labs/${labId}/veritapolicy/surveyor-links`, { label: "Made-up visit", expiresInDays: 7 }, token);
const sv = await (await browser.newContext({ viewport: { width: 1300, height: 950 } })).newPage();
await sv.goto(`${BASE}/surveyor/${link.body.token}`, { waitUntil: "networkidle" });
await sv.getByText("Made-up Arterial Blood Gas Procedure").first().waitFor({ timeout: 20000 });
const li = await sv.locator("li", { hasText: "Made-up Arterial Blood Gas Procedure" }).first().innerText();
check("P4a. the inspector list reads the unstated label and month-only dates", li.includes(UNSTATED) && li.includes("effective 05/2024 (month only, from PolicyStat)") && !/v1\.0/.test(li), li.slice(0, 300));
await sv.locator("li", { hasText: "Made-up Arterial Blood Gas Procedure" }).first().getByRole("button", { name: /view/i }).click();
await sv.getByTestId("carried-over-panel").waitFor({ timeout: 15000 });
const svText = await sv.getByTestId("carried-over-panel").innerText();
check("P4b. the inspector sees the same history, no face page button", svText.includes("Approval Signatures table") && svText.includes("05/2024 (month only, from PolicyStat)") && (await sv.getByTestId("carried-face-page-button").count()) === 0, svText.slice(0, 300));
await sv.screenshot({ path: `${OUT}/policystat-inspector.png` });

// P5 dark and phone
const dark = await openAs(DOCS, { colorScheme: "dark" });
await dark.evaluate(() => document.documentElement.classList.add("dark"));
await dark.getByText("Made-up Arterial Blood Gas Procedure").first().waitFor({ timeout: 20000 });
await openDoc(dark, "Made-up Arterial Blood Gas Procedure");
await dark.getByTestId("carried-over-panel").waitFor({ timeout: 15000 });
const color = await dark.getByTestId("carried-over-notice").evaluate((el) => getComputedStyle(el).color);
const rgb = (color.match(/[\d.]+/g) || []).map(Number);
check("P5a. dark mode: the notice is light text", rgb.length >= 3 && rgb[0] > 150, color);
await dark.screenshot({ path: `${OUT}/policystat-panel-dark.png` });
const phone = await openAs(DOCS, { viewport: { width: 390, height: 800 } });
await phone.getByText("Made-up Arterial Blood Gas Procedure").first().waitFor({ timeout: 20000 });
await openDoc(phone, "Made-up Arterial Blood Gas Procedure");
await phone.getByTestId("carried-over-panel").waitFor({ timeout: 15000 });
const over = await phone.getByTestId("carried-over-panel").evaluate((el) => el.scrollWidth > el.clientWidth + 2);
check("P5b. phone: the panel doesn't overflow", !over);
await phone.screenshot({ path: `${OUT}/policystat-panel-phone.png` });

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
