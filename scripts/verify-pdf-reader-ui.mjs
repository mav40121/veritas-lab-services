// scripts/verify-pdf-reader-ui.mjs
//
// Browser receipt for the site's own PDF reader (Michael 2026-12-28, option 2; client/src/components/PdfReader.tsx, PdfViewerFrame.tsx,
// lib/pdfEngine.ts). On a local production build with the CSP enforced, a scratch DB, a made-up lab and made-up PDFs loaded through
// the real admin route:
//   U1  a one-page PDF in My Documents: the reader draws it (canvas with ink), its text is selectable (text layer), the bar keeps
//       both buttons and has no line (Michael 2026-12-29, option 1: the line only on the fallback frame), the line never showed
//       while the reader opened it, and opening it raises no CSP violation
//   U2  a 30-page PDF: "Page 1 of 30"; only the pages near the view are drawn; scrolled to the end, the last page is drawn and
//       the first let go
//   U3  a PDF with embedded fonts (made by Chromium's print to PDF): drawn, its text in the text layer
//   U4  a file pdf.js can't open: the browser's frame shows instead (data-pdf-mode "frame"), with the line and both buttons; the
//       line came once and stayed.  U4c the same file tampered: the line and no buttons
//   U5  an archived document: the watermark over the drawn pages, passing clicks through; no bar (no line, no buttons)
//   U6  a tampered file: the tamper warning, no bar, the pages drawn
//   U7  the inspector link: drawn, both buttons;  U8 a share link: drawn under its own test id, Open in new tab only
//   U9  zoom: + gives 125% and a page 1.25 times as wide; Fit width brings it back
//   U10 dark mode and phone width
//   U11 Chrome with "Download PDFs" on (plugins.always_open_pdf_externally): the old frame shows no PDF there, the reader draws it
//   U12 Edge: U1 again
// Run: PW_BASE=http://localhost:5272 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-pdf-reader-ui.mjs
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const { PDFDocument, StandardFonts } = require("pdf-lib");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
if (!/^http:\/\/(localhost|127\.0\.0\.1)/.test(BASE || "")) throw new Error("Runs on a local server only: it writes made-up data.");
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a); } finally { db.close(); } };

// ---- made-up PDFs ----
const textPdf = async (title, pages = 1) => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let n = 1; n <= pages; n++) {
    const page = pdf.addPage([612, 792]);
    const lines = [title, `Made-up page ${n} of ${pages}`, "Purpose: an invented procedure for a test.", "Made-up step 1.", "Made-up step 2."];
    lines.forEach((t, i) => page.drawText(t, { x: 50, y: 740 - i * 22, size: i === 0 ? 18 : 12, font }));
    page.drawRectangle({ x: 50, y: 500, width: 300, height: 80, borderWidth: 2 });
  }
  return Buffer.from(await pdf.save());
};
// Chromium's print to PDF embeds the fonts it uses.
const fontPdf = async (title) => {
  const b = await chromium.launch({ headless: true, channel: "chrome" }).catch(() => chromium.launch({ headless: true }));
  const p = await b.newPage();
  await p.setContent(`<html><body style="font-family: Georgia, serif; font-size: 16px"><h1>${title}</h1><p>Made-up embedded font text: Specimen handling for an invented test.</p><p style="font-family: Courier New, monospace">Made-up monospace line 0123456789.</p></body></html>`);
  const buf = await p.pdf({ format: "Letter" });
  await b.close();
  return Buffer.from(buf);
};

const stamp = Date.now();
const email = `pdf-reader-ui-${stamp}@example.com`;
const owner = await call("POST", "/api/auth/register", { email, password: ["Pdf", "Reader", "77!"].join("-"), name: "Riley Owner", hipaa_acknowledged: true });
const token = owner.body.token;
const labName = "Made Up Regional Lab";
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName, plan: "hospital", isWarehouse: true })).body.labId;
sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital' WHERE email = ?", email);
sql("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?", labId);
const ownerId = sql("SELECT owner_user_id AS o FROM labs WHERE id = ?", labId).o;
const common = { labId, expectedLabName: labName, ownerUserId: ownerId, batch: "made-up-pdf-reader", loadedBy: "Veritas Lab Services", remindersStartOn: "2027-06-01", author: null, reviewRows: 0, versionCount: 0, alsoFiledIn: [], convertedFrom: null, originalFilename: null };
const load = async (n, title, bytes) => {
  const fd = new FormData();
  fd.append("meta", JSON.stringify({ ...common, sourceSystem: "MediaLab", sourceStatus: "approved and current", docNumber: `PR ${n}`, title, titleAsExported: title, version: "1.0",
    effectiveDate: "2025-03-15", lastApprovalOrReview: "2026-01-20", nextReviewDue: "2027-01-20", reviewIntervalMonths: 12, approvalRows: 1, manualPath: ["Made-up General"] }));
  fd.append("document", new Blob([bytes]), "document.pdf");
  fd.append("face_page", new Blob(["<html><body><p>Made-up signature face page.</p></body></html>"], { type: "text/html" }), "face-page.html");
  const r = await fetch(`${BASE}/api/admin/veritadc/bulk-load/document`, { method: "POST", headers: { "x-admin-secret": ADMIN }, body: fd });
  const j = await r.json();
  if (r.status !== 201) throw new Error(`load failed ${r.status} ${JSON.stringify(j)}`);
  return j.documentId;
};
const A = "Made-up Glucose Procedure", L = "Made-up Thirty Page Manual", F = "Made-up Embedded Font Procedure", X = "Made-up Damaged File", R = "Made-up Archived Procedure", T = "Made-up Tamper Check";
const fontBytes = await fontPdf(F);
check("setup: the font PDF embeds its fonts", /\/FontFile[23]?/.test(fontBytes.toString("latin1")));
const docA = await load(1, A, await textPdf(A)), docL = await load(2, L, await textPdf(L, 30)), docF = await load(3, F, fontBytes);
const docX = await load(4, X, Buffer.concat([Buffer.from("%PDF-1.7\n", "latin1"), Buffer.from("made-up damaged bytes, no objects, no trailer ".repeat(40), "latin1")]));
const docR = await load(5, R, await textPdf(R)), docT = await load(6, T, await textPdf(T));
sql("UPDATE policy_versions SET file_hash_sha256 = ? WHERE document_id = ?", "0".repeat(64), docT);
// A damaged file whose hash is also wrong: the fallback frame under the tamper warning.
const XT = "Made-up Damaged Tamper Check";
const docXT = await load(7, XT, Buffer.concat([Buffer.from("%PDF-1.7\n", "latin1"), Buffer.from("made-up damaged tampered bytes ".repeat(40), "latin1")]));
sql("UPDATE policy_versions SET file_hash_sha256 = ? WHERE document_id = ?", "0".repeat(64), docXT);
check("setup: the archived document archived", (await call("POST", `/api/labs/${labId}/veritapolicy/documents/${docR}/archive`, {}, token)).status === 200);

// Every CSP violation the page raises, with when it came, so the ones raised while a PDF opens can be told from any before.
const CSP_WATCH = () => {
  window.__csp = [];
  document.addEventListener("securitypolicyviolation", (e) => window.__csp.push({ d: e.effectiveDirective, b: e.blockedURI || "(none)", s: e.sourceFile || "", t: performance.now() }), true);
  // Every time the bar's line comes or goes, so a flicker (shown, then hidden) can't pass unseen.
  window.__note = [];
  const seen = { on: false };
  new MutationObserver(() => { const on = !!document.querySelector('[data-testid="pdf-viewer-note"]'); if (on !== seen.on) { seen.on = on; window.__note.push(on ? "on" : "off"); } })
    .observe(document, { childList: true, subtree: true });
};
const noteLog = (p) => p.evaluate(() => window.__note.slice());
const signIn = async (context, p0) => {
  const page = await context.newPage();
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, token]);
  await page.evaluate(([t, u, l, s]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u.user || u)); localStorage.setItem("veritas_active_lab_id", String(l)); localStorage.setItem("theme", s); }, [token, me, labId, p0.scheme || "light"]);
  await page.goto(`${BASE}${p0.path}`, { waitUntil: "networkidle" });
  return page;
};
const DOCS = `/labs/${labId}/veritapolicy-app/my-policies`;
const openDoc = async (p, title) => { await p.getByText(title).first().waitFor({ timeout: 20000 }); await p.locator("tr", { hasText: title }).first().getByRole("button", { name: /^view$/i }).click(); await p.getByRole("dialog").first().waitFor({ timeout: 15000 }); await p.getByRole("dialog").first().getByTestId("pdf-viewer").waitFor({ timeout: 20000 }); };
const waitDrawn = async (p, n = 1, timeout = 20000) => p.locator(`[data-pdf-page="${n}"][data-pdf-drawn="1"]`).first().waitFor({ timeout }).then(() => true, () => false);
// Ink on page n's canvas: share of pixels that aren't white.
const ink = (p, n = 1) => p.evaluate((k) => {
  const c = document.querySelector(`[data-pdf-page="${k}"] canvas`);
  if (!c || !c.width) return 0;
  const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  let dark = 0; for (let i = 0; i < d.length; i += 16) if (d[i] < 200 || d[i + 1] < 200 || d[i + 2] < 200) dark++;
  return dark / (d.length / 16);
}, n);
const textOf = (p, n = 1) => p.evaluate((k) => document.querySelector(`[data-pdf-page="${k}"] .textLayer`)?.textContent || "", n);
const cspSince = (p, t0) => p.evaluate((t) => window.__csp.filter((v) => v.t >= t), t0);
const now = (p) => p.evaluate(() => performance.now());

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || "chrome", headless: false }).catch(() => chromium.launch());
const newCtx = async (opts = {}) => { const c = await browser.newContext({ viewport: opts.viewport || { width: 1300, height: 950 }, colorScheme: opts.scheme || "light", acceptDownloads: true }); await c.addInitScript(CSP_WATCH); return c; };

// U1 a one-page PDF in My Documents
const ctx1 = await newCtx();
const p1 = await signIn(ctx1, { path: DOCS });
await p1.getByText(A).first().waitFor({ timeout: 20000 });
const before = await p1.evaluate(() => window.__csp.slice());
const t1 = await now(p1);
await openDoc(p1, A);
check("U1a. the reader is used, not the browser's frame", await p1.locator('[data-testid="pdf-viewer"][data-pdf-mode="reader"]').count() === 1 && await p1.locator('[data-testid="pdf-viewer"] iframe').count() === 0);
check("U1b. page 1 is drawn", await waitDrawn(p1));
const ink1 = await ink(p1);
check("U1c. the canvas has ink on it", ink1 > 0.002, String(ink1));
check("U1d. its text is selectable (text layer holds the title)", (await textOf(p1)).includes(A), (await textOf(p1)).slice(0, 80));
check("U1e. the bar keeps both buttons", await p1.getByTestId("pdf-open-tab").count() === 1 && await p1.getByTestId("pdf-download").count() === 1);
check("U1e2. no line while the reader shows the document", await p1.getByTestId("pdf-viewer-note").count() === 0);
check("U1e3. the line never showed while the reader opened and drew it", (await noteLog(p1)).length === 0, JSON.stringify(await noteLog(p1)));
check("U1f. one page: the count reads 1 page", (await p1.getByTestId("pdf-reader-page-count").innerText()).trim() === "1 page");
await p1.waitForTimeout(800);
const v1 = await cspSince(p1, t1);
check("U1g. opening and drawing the PDF raised no CSP violation", v1.length === 0, JSON.stringify(v1));
console.log(`      (violations on the page before the PDF opened: ${before.length}${before.length ? " " + JSON.stringify(before.map((v) => [v.d, v.b, v.s.split("/").pop()])) : ""})`);
await p1.getByTestId("pdf-viewer").evaluate((el) => el.scrollIntoView({ block: "start" })); await p1.screenshot({ path: `${OUT}/pdf-reader-light.png` });

// U9 zoom on the same document
const w0 = await p1.evaluate(() => document.querySelector('[data-pdf-page="1"]').getBoundingClientRect().width);
await p1.getByTestId("pdf-zoom-in").click();
await waitDrawn(p1);
const w1 = await p1.evaluate(() => document.querySelector('[data-pdf-page="1"]').getBoundingClientRect().width);
check("U9a. + reads 125% and the page is 1.25 times as wide", (await p1.getByTestId("pdf-zoom-fit").innerText()).trim() === "125%" && Math.abs(w1 / w0 - 1.25) < 0.02, `${w0} -> ${w1}`);
await p1.getByTestId("pdf-zoom-fit").click();
await p1.waitForTimeout(300);
const w2 = await p1.evaluate(() => document.querySelector('[data-pdf-page="1"]').getBoundingClientRect().width);
check("U9b. Fit width brings it back", (await p1.getByTestId("pdf-zoom-fit").innerText()).trim() === "Fit width" && Math.abs(w2 - w0) < 2, `${w0} vs ${w2}`);
await p1.keyboard.press("Escape");
await ctx1.close();

// U2 a 30-page PDF
const ctx2 = await newCtx();
const p2 = await signIn(ctx2, { path: DOCS });
await openDoc(p2, L);
await waitDrawn(p2);
await p2.waitForTimeout(1200);
check("U2a. the count reads Page 1 of 30", (await p2.getByTestId("pdf-reader-page-count").innerText()).trim() === "Page 1 of 30");
check("U2b. 30 page places, sized before they are drawn", await p2.locator("[data-pdf-page]").count() === 30);
const drawnAtStart = await p2.locator('[data-pdf-drawn="1"]').count();
check("U2c. only the pages near the view are drawn at first", drawnAtStart >= 1 && drawnAtStart <= 6, String(drawnAtStart));
await p2.locator('[data-testid="pdf-reader"] [role="document"]').evaluate((el) => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event("scroll")); });
check("U2d. scrolled to the end, page 30 is drawn", await waitDrawn(p2, 30));
await p2.waitForTimeout(600);
check("U2e. and page 1 is let go", await p2.locator('[data-pdf-page="1"][data-pdf-drawn="0"]').count() === 1);
check("U2f. the count follows the scroll", /Page (29|30) of 30/.test(await p2.getByTestId("pdf-reader-page-count").innerText()), await p2.getByTestId("pdf-reader-page-count").innerText());
check("U2g. page 30's own text", (await textOf(p2, 30)).includes("Made-up page 30 of 30"));
// Show the join of pages 29 and 30, with the count reading the page in view.
await p2.getByTestId("pdf-viewer").evaluate((el) => el.scrollIntoView({ block: "start" }));
await p2.locator('[data-testid="pdf-reader"] [role="document"]').evaluate((el) => { const p30 = el.querySelector('[data-pdf-page="30"]'); el.scrollTop = p30.offsetTop - el.clientHeight / 3; el.dispatchEvent(new Event("scroll")); });
await waitDrawn(p2, 29); await p2.waitForTimeout(500);
await p2.screenshot({ path: `${OUT}/pdf-reader-thirty-pages.png` });
await ctx2.close();

// U3 embedded fonts
const ctx3 = await newCtx();
const p3 = await signIn(ctx3, { path: DOCS });
const t3 = await now(p3);
await openDoc(p3, F);
check("U3a. the embedded-font PDF is drawn", await waitDrawn(p3) && (await ink(p3)) > 0.002);
check("U3b. its text is in the text layer", (await textOf(p3)).includes("Made-up embedded font text"), (await textOf(p3)).slice(0, 80));
await p3.waitForTimeout(800);
const v3 = await cspSince(p3, t3);
check("U3c. no CSP violation (fonts load from the file's own bytes)", v3.length === 0, JSON.stringify(v3));
await p3.getByTestId("pdf-viewer").evaluate((el) => el.scrollIntoView({ block: "start" })); await p3.screenshot({ path: `${OUT}/pdf-reader-embedded-fonts.png` });
await ctx3.close();

// U4 a file pdf.js can't open
const ctx4 = await newCtx();
const p4 = await signIn(ctx4, { path: DOCS });
await openDoc(p4, X);
await p4.locator('[data-testid="pdf-viewer"][data-pdf-mode="frame"]').waitFor({ timeout: 20000 }).catch(() => {});
check("U4a. the browser's frame shows instead of the reader", await p4.locator('[data-testid="pdf-viewer"][data-pdf-mode="frame"] iframe').count() === 1 && await p4.getByTestId("pdf-reader").count() === 0);
check("U4b. the line shows, with both buttons", await p4.getByTestId("pdf-viewer-note").count() === 1 && await p4.getByTestId("pdf-open-tab").count() === 1 && await p4.getByTestId("pdf-download").count() === 1);
await p4.waitForTimeout(1500);
check("U4b2. the line came once and stayed (no flicker)", JSON.stringify(await noteLog(p4)) === '["on"]', JSON.stringify(await noteLog(p4)));
await p4.getByTestId("pdf-viewer").evaluate((el) => el.scrollIntoView({ block: "start" })); await p4.screenshot({ path: `${OUT}/pdf-reader-fallback.png` });
await ctx4.close();
// U4c the damaged file tampered: the fallback frame under the tamper warning shows the line and neither button
const ctx4c = await newCtx();
const p4c = await signIn(ctx4c, { path: DOCS });
await openDoc(p4c, XT);
await p4c.locator('[data-testid="pdf-viewer"][data-pdf-mode="frame"]').waitFor({ timeout: 20000 }).catch(() => {});
check("U4c1. the tamper warning shows, and the browser's frame", (await p4c.getByRole("dialog").first().innerText()).includes("Tamper warning") && await p4c.locator('[data-testid="pdf-viewer"][data-pdf-mode="frame"] iframe').count() === 1);
check("U4c2. the line, and neither button", await p4c.getByTestId("pdf-viewer-note").count() === 1 && await p4c.getByTestId("pdf-open-tab").count() === 0 && await p4c.getByTestId("pdf-download").count() === 0);
await p4c.getByTestId("pdf-viewer").evaluate((el) => el.scrollIntoView({ block: "start" })); await p4c.screenshot({ path: `${OUT}/pdf-reader-fallback-tampered.png` });
await ctx4c.close();

// U5 archived: the watermark over the pages
const ctx5 = await newCtx();
const p5 = await signIn(ctx5, { path: DOCS });
await p5.getByTestId("archived-open").click();
await p5.getByTestId(`archived-open-${docR}`).click();
await p5.getByTestId("archived-banner").waitFor({ timeout: 15000 });
check("U5a. the archived document is drawn by the reader", await waitDrawn(p5));
check("U5b. the watermark is across it and passes clicks through", await p5.getByTestId("document-watermark").count() === 1 && await p5.getByTestId("document-watermark").evaluate((el) => getComputedStyle(el).pointerEvents) === "none");
check("U5c. no bar: no line and neither button", await p5.getByTestId("pdf-viewer-bar").count() === 0 && await p5.getByTestId("pdf-viewer-note").count() === 0 && await p5.getByTestId("pdf-open-tab").count() === 0 && await p5.getByTestId("pdf-download").count() === 0);
const selectable = await p5.evaluate(() => { const span = document.querySelector('[data-pdf-page="1"] .textLayer span'); if (!span) return false; const r = span.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && (hit === span || span.contains(hit)); });
check("U5d. the text under the watermark can still be selected (the text, not the mark, is under the pointer)", selectable);
await p5.screenshot({ path: `${OUT}/pdf-reader-archived.png` });
await ctx5.close();

// U6 tampered
const ctx6 = await newCtx();
const p6 = await signIn(ctx6, { path: DOCS });
await openDoc(p6, T);
check("U6a. the tamper warning shows", (await p6.getByRole("dialog").first().innerText()).includes("Tamper warning"));
check("U6b. no bar (no line, neither button); the pages drawn", await waitDrawn(p6) && await p6.getByTestId("pdf-viewer-bar").count() === 0 && await p6.getByTestId("pdf-open-tab").count() === 0 && await p6.getByTestId("pdf-download").count() === 0);
check("U6c. the line never showed while the reader opened it", (await noteLog(p6)).length === 0, JSON.stringify(await noteLog(p6)));
await ctx6.close();

// U7 the inspector link
const link = await call("POST", `/api/labs/${labId}/veritapolicy/surveyor-links`, { label: "Made-up visit", expiresInDays: 7 }, token);
const ctx7 = await newCtx();
const sv = await ctx7.newPage();
await sv.goto(`${BASE}/surveyor/${link.body.token}`, { waitUntil: "networkidle" });
await sv.getByText(A).first().waitFor({ timeout: 20000 });
await sv.locator("li", { hasText: A }).first().getByRole("button", { name: /view/i }).click();
check("U7. the inspector's view: drawn, both buttons", await waitDrawn(sv) && await sv.getByTestId("pdf-open-tab").count() === 1 && await sv.getByTestId("pdf-download").count() === 1);
await ctx7.close();

// U8 a share link
const share = await call("POST", `/api/labs/${labId}/veritapolicy/documents/${docA}/share-links`, { label: "Made-up nursing" }, token);
const ctx8 = await newCtx();
const sh = await ctx8.newPage();
await sh.goto(`${BASE}/policy/${share.body.token}`, { waitUntil: "networkidle" });
check("U8a. the share page draws the PDF under its own test id", await waitDrawn(sh) && await sh.getByTestId("share-viewer-pdf").count() === 1);
check("U8b. Open in new tab only; the page's own Download once", await sh.getByTestId("pdf-open-tab").count() === 1 && await sh.getByTestId("pdf-download").count() === 0 && await sh.getByTestId("share-download").count() === 1);
await sh.screenshot({ path: `${OUT}/pdf-reader-share.png` });
await ctx8.close();

// U10 dark and phone
const ctxD = await newCtx({ scheme: "dark" });
const pd = await signIn(ctxD, { path: DOCS, scheme: "dark" });
await openDoc(pd, A);
check("U10a. dark mode: drawn", await waitDrawn(pd));
await pd.getByTestId("pdf-viewer").evaluate((el) => el.scrollIntoView({ block: "start" })); await pd.screenshot({ path: `${OUT}/pdf-reader-dark.png` });
await ctxD.close();
const ctxP = await newCtx({ viewport: { width: 390, height: 844 } });
const pp = await signIn(ctxP, { path: DOCS });
await openDoc(pp, A);
check("U10b. phone width: drawn, the page fits the width (no sideways scroll at Fit width)", await waitDrawn(pp) && await pp.locator('[data-testid="pdf-reader"] [role="document"]').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
await pp.getByTestId("pdf-viewer").evaluate((el) => el.scrollIntoView({ block: "start" }));
await pp.screenshot({ path: `${OUT}/pdf-reader-phone.png` });
await ctxP.close();
await browser.close();

// U11 Chrome with "Download PDFs" on
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vls-pdf-dl-"));
fs.mkdirSync(path.join(dir, "Default"), { recursive: true });
fs.writeFileSync(path.join(dir, "Default", "Preferences"), JSON.stringify({ plugins: { always_open_pdf_externally: true }, download: { prompt_for_download: false } }));
const pc = await chromium.launchPersistentContext(dir, { channel: "chrome", headless: false, viewport: { width: 1300, height: 950 }, acceptDownloads: true });
await pc.addInitScript(CSP_WATCH);
const pdl = await signIn(pc, { path: DOCS });
// The old way, in this profile: a PDF in a frame. Chrome's PDF viewer doesn't load in it.
const oldWay = await pdl.evaluate(async ([lab, doc]) => {
  const r = await fetch(`/api/labs/${lab}/veritapolicy/documents/${doc}/render`, { headers: { Authorization: `Bearer ${localStorage.getItem("veritas_token")}` } });
  const f = document.createElement("iframe"); f.id = "old-way"; f.src = URL.createObjectURL(await r.blob()); f.style.cssText = "width:300px;height:200px"; document.body.appendChild(f);
  return r.status;
}, [labId, docA]);
await pdl.waitForTimeout(3000);
const viewerFrames = pdl.frames().filter((f) => f.url().startsWith("chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai")).length;
check("U11a. control: with Download PDFs on, a PDF in a frame gets no PDF viewer", oldWay === 200 && viewerFrames === 0, `render ${oldWay}, viewer frames ${viewerFrames}`);
await pdl.evaluate(() => document.getElementById("old-way")?.remove());
const t11 = await now(pdl);
await openDoc(pdl, A);
check("U11b. the reader draws it in that profile", await waitDrawn(pdl) && (await ink(pdl)) > 0.002 && await pdl.locator('[data-pdf-mode="reader"]').count() === 1);
check("U11b2. no line there (the reader shows it), both buttons", await pdl.getByTestId("pdf-viewer-note").count() === 0 && await pdl.getByTestId("pdf-open-tab").count() === 1 && await pdl.getByTestId("pdf-download").count() === 1);
const v11 = await cspSince(pdl, t11);
check("U11c. no CSP violation there either", v11.length === 0, JSON.stringify(v11));
await pdl.getByTestId("pdf-viewer").evaluate((el) => el.scrollIntoView({ block: "start" })); await pdl.screenshot({ path: `${OUT}/pdf-reader-download-pdfs-on.png` });
await pc.close();
// Chrome can hold a file in its profile for a moment after closing; the temporary profile is removed when it lets go.
for (let i = 0; i < 10; i++) { try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 1000)); } }

// U12 Edge
const edge = await chromium.launch({ channel: "msedge", headless: false }).catch(() => null);
if (!edge) check("U12. Edge is installed", false);
else {
  const ce = await edge.newContext({ viewport: { width: 1300, height: 950 } });
  await ce.addInitScript(CSP_WATCH);
  const pe = await signIn(ce, { path: DOCS });
  const te = await now(pe);
  await openDoc(pe, A);
  check(`U12a. Edge ${edge.version()}: drawn, with ink and its text`, await waitDrawn(pe) && (await ink(pe)) > 0.002 && (await textOf(pe)).includes(A));
  await pe.waitForTimeout(800);
  const ve = await cspSince(pe, te);
  check("U12b. Edge: no CSP violation", ve.length === 0, JSON.stringify(ve));
  await edge.close();
}

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
