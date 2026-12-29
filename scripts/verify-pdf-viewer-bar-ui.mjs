// scripts/verify-pdf-viewer-bar-ui.mjs
//
// Browser receipt for the bar above every VeritaDC PDF (Michael 2026-12-28, option 1; client/src/components/PdfViewerFrame.tsx,
// shared/pdfViewer.ts). On a local production build, a scratch DB, a made-up lab and made-up PDFs loaded through the real admin route:
//   B1. My Documents' view of an approved PDF: the bar's line, "Open in new tab" (a blob: URL in a new tab, a PDF) and "Download"
//       (a .pdf named after the title, the PDF's bytes)
//   B2. a tampered file: the tamper warning, the bar's line, and neither button
//   B3. an archived document opened from Archived: the watermark, the bar's line, and neither button
//   B4. the inspector link's view: the bar and both buttons
//   B5. a share link: the bar with "Open in new tab" only (the page's own Download stays, once)
//   B6. dark mode and phone width
// Run: PW_BASE=http://localhost:5271 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-pdf-viewer-bar-ui.mjs
import { createRequire } from "node:module";
import fs from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const { PDFDocument, StandardFonts } = require("pdf-lib");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
if (!/^http:\/\/(localhost|127\.0\.0\.1)/.test(BASE || "")) throw new Error("Runs on a local server only: it writes made-up data.");
const NOTE = "If the document doesn't show below, your browser's PDF settings or an add-on (such as Adobe Acrobat) may be blocking it.";
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, path, body, token) => {
  const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a); } finally { db.close(); } };

const stamp = Date.now();
const email = `pdf-bar-ui-${stamp}@example.com`;
const owner = await call("POST", "/api/auth/register", { email, password: ["Pdf", "Bar", "77!"].join("-"), name: "Riley Owner", hipaa_acknowledged: true });
const token = owner.body.token;
const labName = "Made Up Regional Lab";
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName, plan: "hospital", isWarehouse: true })).body.labId;
sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital' WHERE email = ?", email);
sql("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?", labId);
const ownerId = sql("SELECT owner_user_id AS o FROM labs WHERE id = ?", labId).o;

const makePdf = async (title) => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  [title, "Purpose: an invented procedure for a test.", "Made-up step 1.", "Made-up step 2."].forEach((t, i) => page.drawText(t, { x: 50, y: 740 - i * 20, size: 12, font }));
  return Buffer.from(await pdf.save());
};
const common = { labId, expectedLabName: labName, ownerUserId: ownerId, batch: "made-up-pdf-bar", loadedBy: "Veritas Lab Services", remindersStartOn: "2027-06-01", author: null, reviewRows: 0, versionCount: 0, alsoFiledIn: [], convertedFrom: null, originalFilename: null };
const load = async (n, title) => {
  const fd = new FormData();
  fd.append("meta", JSON.stringify({ ...common, sourceSystem: "MediaLab", sourceStatus: "approved and current", docNumber: `PB ${n}`, title, titleAsExported: title, version: "1.0",
    effectiveDate: "2025-03-15", lastApprovalOrReview: "2026-01-20", nextReviewDue: "2027-01-20", reviewIntervalMonths: 12, approvalRows: 1, manualPath: ["Made-up General"] }));
  fd.append("document", new Blob([await makePdf(title)]), "document.pdf");
  fd.append("face_page", new Blob(["<html><body><p>Made-up signature face page.</p></body></html>"], { type: "text/html" }), "face-page.html");
  const r = await fetch(`${BASE}/api/admin/veritadc/bulk-load/document`, { method: "POST", headers: { "x-admin-secret": ADMIN }, body: fd });
  const j = await r.json();
  if (r.status !== 201) throw new Error(`load failed ${r.status} ${JSON.stringify(j)}`);
  return j.documentId;
};
const A = "Made-up Glucose Procedure", T = "Made-up Tamper Check", R = "Made-up Archived Procedure";
const docA = await load(1, A), docT = await load(2, T), docR = await load(3, R);
sql("UPDATE policy_versions SET file_hash_sha256 = ? WHERE document_id = ?", "0".repeat(64), docT);
const arch = await call("POST", `/api/labs/${labId}/veritapolicy/documents/${docR}/archive`, {}, token);
check("setup: the archived document archived", arch.status === 200, JSON.stringify(arch));

// Installed Chrome where there is one (its PDF viewer opens the tab as a PDF); Playwright's own Chromium otherwise.
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || "chrome" }).catch(() => chromium.launch());
const openAs = async (path, opts = {}) => {
  const context = await browser.newContext({ viewport: opts.viewport || { width: 1300, height: 950 }, colorScheme: opts.colorScheme || "light", acceptDownloads: true });
  const page = await context.newPage();
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, token]);
  await page.evaluate(([t, u, l, s]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u.user || u)); localStorage.setItem("veritas_active_lab_id", String(l)); localStorage.setItem("theme", s); }, [token, me, labId, opts.colorScheme || "light"]);
  await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
  return page;
};
const DOCS = `/labs/${labId}/veritapolicy-app/my-policies`;
const openDoc = async (p, title) => { await p.locator("tr", { hasText: title }).first().getByRole("button", { name: /^view$/i }).click(); await p.getByRole("dialog").first().waitFor({ timeout: 15000 }); };

// B1 an approved PDF in My Documents
const page = await openAs(DOCS);
await page.getByText(A).first().waitFor({ timeout: 20000 });
await openDoc(page, A);
const bar = page.getByTestId("pdf-viewer-bar");
await bar.waitFor({ timeout: 15000 });
check("B1a. the bar's line, as written", (await page.getByTestId("pdf-viewer-note").innerText()).trim() === NOTE);
const tab = page.getByTestId("pdf-open-tab"), dl = page.getByTestId("pdf-download");
check("B1b. Open in new tab: a blob: link to a new tab, noopener", (await tab.count()) === 1 && (await tab.getAttribute("href") || "").startsWith("blob:") && (await tab.getAttribute("target")) === "_blank" && (await tab.getAttribute("rel")) === "noopener");
check("B1c. Download: named after the title, .pdf", (await dl.count()) === 1 && (await dl.getAttribute("download")) === "Made-up_Glucose_Procedure.pdf", await dl.getAttribute("download"));
// Since option 2 the PDF shows in the site's own reader (the browser's frame only when the reader can't open it).
check("B1d. the PDF still shows under the bar (the reader, or the frame)", (await page.locator('[data-testid="pdf-viewer"] [data-testid="pdf-reader"], [data-testid="pdf-viewer"] iframe').count()) === 1);
await bar.scrollIntoViewIfNeeded();
await page.screenshot({ path: `${OUT}/pdf-bar-light.png` });
// The page's CSP has no blob: in connect-src, so the receipt can't fetch the blob itself: the tab must open the link's own blob: URL,
// and B1g proves that same URL holds the PDF (Download uses it).
const href = await tab.getAttribute("href");
const [popup] = await Promise.all([page.context().waitForEvent("page", { timeout: 15000 }), tab.click()]);
// A noopener tab starts at about:blank, then goes to the link.
await popup.waitForURL((u) => u.href.startsWith("blob:"), { timeout: 15000 }).catch(() => {});
check("B1e. the new tab opens the link's blob: URL", popup.url() === href && href.startsWith("blob:"), popup.url() || "(empty)");
check("B1f. the viewer is still open behind it", (await page.getByTestId("pdf-viewer-bar").count()) === 1 && (await page.getByTestId("pdf-download").getAttribute("href")) === href);
await popup.close();
const [download] = await Promise.all([page.waitForEvent("download", { timeout: 15000 }), dl.click()]);
const file = `${OUT}/downloaded.pdf`;
await download.saveAs(file);
check("B1g. Download gives a .pdf of the document", download.suggestedFilename() === "Made-up_Glucose_Procedure.pdf" && fs.readFileSync(file).subarray(0, 5).toString("latin1") === "%PDF-", download.suggestedFilename());
fs.rmSync(file, { force: true });
await page.keyboard.press("Escape");

// B2 a tampered file
const pt = await openAs(DOCS);
await pt.getByText(T).first().waitFor({ timeout: 20000 });
await openDoc(pt, T);
await pt.getByTestId("pdf-viewer-bar").waitFor({ timeout: 15000 });
const dlgT = await pt.getByRole("dialog").first().innerText();
check("B2a. the tamper warning shows", dlgT.includes("Tamper warning"));
check("B2b. the bar's line shows, with neither button", (await pt.getByTestId("pdf-viewer-note").count()) === 1 && (await pt.getByTestId("pdf-open-tab").count()) === 0 && (await pt.getByTestId("pdf-download").count()) === 0);
await pt.getByTestId("pdf-viewer-bar").scrollIntoViewIfNeeded();
await pt.screenshot({ path: `${OUT}/pdf-bar-tampered.png` });

// B3 an archived document, opened from Archived
const pa = await openAs(DOCS);
await pa.getByTestId("archived-open").click();
await pa.getByTestId(`archived-open-${docR}`).click();
await pa.getByTestId("archived-banner").waitFor({ timeout: 15000 });
await pa.getByTestId("pdf-viewer-bar").waitFor({ timeout: 15000 });
check("B3a. the watermark is across the document", (await pa.getByTestId("document-watermark").count()) === 1);
check("B3b. the bar's line shows, with neither button", (await pa.getByTestId("pdf-viewer-note").count()) === 1 && (await pa.getByTestId("pdf-open-tab").count()) === 0 && (await pa.getByTestId("pdf-download").count()) === 0);
await pa.getByTestId("pdf-viewer-bar").scrollIntoViewIfNeeded();
await pa.screenshot({ path: `${OUT}/pdf-bar-archived.png` });

// B4 the inspector link
const link = await call("POST", `/api/labs/${labId}/veritapolicy/surveyor-links`, { label: "Made-up visit", expiresInDays: 7 }, token);
const sv = await (await browser.newContext({ viewport: { width: 1300, height: 950 } })).newPage();
await sv.goto(`${BASE}/surveyor/${link.body.token}`, { waitUntil: "networkidle" });
await sv.getByText(A).first().waitFor({ timeout: 20000 });
await sv.locator("li", { hasText: A }).first().getByRole("button", { name: /view/i }).click();
await sv.getByTestId("pdf-viewer-bar").waitFor({ timeout: 15000 });
check("B4. the inspector's view: the bar and both buttons", (await sv.getByTestId("pdf-open-tab").count()) === 1 && (await sv.getByTestId("pdf-download").count()) === 1);

// B5 a share link
const share = await call("POST", `/api/labs/${labId}/veritapolicy/documents/${docA}/share-links`, { label: "Made-up nursing" }, token);
check("setup: share link made", share.status === 201, JSON.stringify(share));
const sh = await (await browser.newContext({ viewport: { width: 1300, height: 950 } })).newPage();
await sh.goto(`${BASE}/policy/${share.body.token}`, { waitUntil: "networkidle" });
await sh.getByTestId("pdf-viewer-bar").waitFor({ timeout: 20000 });
check("B5a. the share page: Open in new tab, and no second Download in the bar", (await sh.getByTestId("pdf-open-tab").count()) === 1 && (await sh.getByTestId("pdf-download").count()) === 0);
check("B5b. the page's own Download still shows, once", (await sh.getByTestId("share-download").count()) === 1);
check("B5c. the PDF keeps its test id", (await sh.getByTestId("share-viewer-pdf").count()) === 1);
await sh.screenshot({ path: `${OUT}/pdf-bar-share.png` });

// B6 dark and phone
const dark = await openAs(DOCS, { colorScheme: "dark" });
await dark.evaluate(() => document.documentElement.classList.add("dark"));
await dark.getByText(A).first().waitFor({ timeout: 20000 });
await openDoc(dark, A);
await dark.getByTestId("pdf-viewer-bar").waitFor({ timeout: 15000 });
const color = await dark.getByTestId("pdf-viewer-note").evaluate((el) => getComputedStyle(el).color);
const rgb = (color.match(/[\d.]+/g) || []).map(Number);
check("B6a. dark mode: the line is light text", rgb.length >= 3 && rgb[0] > 150, color);
await dark.getByTestId("pdf-viewer-bar").scrollIntoViewIfNeeded();
await dark.screenshot({ path: `${OUT}/pdf-bar-dark.png` });
const phone = await openAs(DOCS, { viewport: { width: 390, height: 800 } });
await phone.getByText(A).first().waitFor({ timeout: 20000 });
await openDoc(phone, A);
await phone.getByTestId("pdf-viewer-bar").waitFor({ timeout: 15000 });
const over = await phone.getByTestId("pdf-viewer-bar").evaluate((el) => el.scrollWidth > el.clientWidth + 2);
check("B6b. phone: the bar doesn't overflow, both buttons show", !over && (await phone.getByTestId("pdf-open-tab").count()) === 1 && (await phone.getByTestId("pdf-download").count()) === 1);
await phone.getByTestId("pdf-viewer-bar").scrollIntoViewIfNeeded();
await phone.screenshot({ path: `${OUT}/pdf-bar-phone.png` });

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
