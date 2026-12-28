// scripts/verify-veritadc-carried-correction-ui.mjs
//
// Browser receipt for correcting a carried-over document (Michael 2026-12-28, option 1: PolicyStat approval counts that
// counted a page footer's date, and titles the export cut off). On a local production build, a scratch DB, a made-up lab
// and a made-up PolicyStat-style document loaded as the first load stored it (count 5, the cut-off file name as title):
//   C1. before: the list shows the cut-off title; the Carried over panel reads "(5 approvals)"
//   C2. the admin correction (POST /api/admin/veritadc/bulk-load/correct) to 4 and the whole title
//   C3. after: the list shows the whole title; the panel reads "(4 approvals)"; no "Title in PolicyStat" row naming the
//       cut-off file name (PolicyStat's own title is the whole one); nothing else on the panel changed
//   C4. dark mode
// Run: PW_BASE=http://localhost:5197 SCRATCH_DB=<the server's scratch db> OUT=<dir> node scripts/verify-veritadc-carried-correction-ui.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const { PDFDocument, StandardFonts } = require("pdf-lib");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
if (!/^http:\/\/(localhost|127\.0\.0\.1)/.test(BASE || "")) throw new Error("Runs on a local server only: it writes made-up data.");
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, path, body, headers = {}) => {
  const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const stamp = Date.now();
const email = `carried-correct-ui-${stamp}@example.com`;
const owner = await call("POST", "/api/auth/register", { email, password: ["Carried", "Fix", "77!"].join("-"), name: "Riley Owner", hipaa_acknowledged: true });
const token = owner.body.token;
const labName = "Made Up Regional Lab";
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName, plan: "hospital", isWarehouse: true })).body.labId;
// The scratch DB's first-run screens would cover the page; mark them seen, as the PolicyStat receipt does.
{
  const Database = require("better-sqlite3");
  const db = new Database(process.env.SCRATCH_DB);
  db.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital' WHERE email = ?").run(email);
  db.prepare("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?").run(labId);
  db.close();
}
const me0 = await call("GET", "/api/auth/me", undefined, { Authorization: `Bearer ${token}` });
const ownerId = me0.body.user?.id ?? me0.body.id;

const FULL = "Made-up Specimen Rejection and Recollection Procedure for the Core Laboratory";
const CUT = FULL.slice(0, 51);
const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
const pg = pdf.addPage([612, 792]);
["Current Status: Active      PolicyStat ID: 90000001", "Effective: 11/2026   Approved: 11/2026   Next Review: 11/2028", FULL, "", "Approval Signatures",
  "Approver                                   Date", "Made-Up Approver: Medical Director         11/2026", "Made-Up Second: Lab Director               10/2026",
  "Made-Up Third: Manager                     10/2026", "Made-Up Fourth: Supervisor                 09/2026",
  `${FULL}. Retrieved 12/2026. Official copy at https://made-up.policystat.com/policy/90000001/. Page 1 of 1`]
  .forEach((t, i) => pg.drawText(t, { x: 30, y: 740 - i * 18, size: 8, font }));
const fd = new FormData();
fd.append("meta", JSON.stringify({ labId, expectedLabName: labName, ownerUserId: ownerId, batch: "made-up-ui", loadedBy: "Veritas Lab Services", remindersStartOn: "2027-06-01",
  author: null, reviewRows: 0, versionCount: 0, alsoFiledIn: [], convertedFrom: null, originalFilename: null, sourceSystem: "PolicyStat", sourceKind: "policystat",
  sourceStatus: "Active", docNumber: "90000001", title: CUT, titleAsExported: CUT, version: null, effectiveDate: "2026-11-01", lastApprovalOrReview: "2026-11-01",
  nextReviewDue: "2028-11-01", reviewIntervalMonths: 24, approvalRows: 5, manualPath: ["Laboratory - Made-up Chemistry"] }));
fd.append("document", new Blob([Buffer.from(await pdf.save())]), "document.pdf");
const loaded = await (await fetch(`${BASE}/api/admin/veritadc/bulk-load/document`, { method: "POST", headers: { "x-admin-secret": ADMIN }, body: fd })).json();
const documentId = loaded.documentId;
check("setup: a made-up PolicyStat document loaded as the first load stored it", !!documentId, JSON.stringify(loaded).slice(0, 200));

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
const panelText = async (p) => { const panel = p.getByTestId("carried-over-panel"); await panel.waitFor({ timeout: 15000 }); await panel.scrollIntoViewIfNeeded(); return panel.innerText(); };

// C1 before
const before = await openAs(DOCS);
await before.getByText(CUT).first().waitFor({ timeout: 20000 });
check("C1a. before: the list shows the cut-off title", (await before.locator("tr", { hasText: CUT }).count()) > 0 && (await before.getByText(FULL).count()) === 0);
await openDoc(before, CUT);
const tBefore = await panelText(before);
check("C1b. before: the panel reads (5 approvals)", /The Approval Signatures table in the document itself \(5 approvals\)/.test(tBefore), tBefore.slice(0, 500));
await before.screenshot({ path: `${OUT}/carried-correction-before.png` });

// C2 the correction
const fix = await call("POST", "/api/admin/veritadc/bulk-load/correct", { labId, expectedLabName: labName, documentId, docNumber: "90000001",
  expect: { approvalRows: 5, title: CUT, titleAsExported: CUT }, set: { approvalRows: 4, title: FULL, titleAsExported: FULL }, correctedBy: "Veritas Lab Services (PolicyStat load correction)", go: "made-up go for the receipt" },
  { "x-admin-secret": ADMIN });
check("C2. the correction", fix.status === 200 && fix.body.result === "corrected", JSON.stringify(fix.body));

// C3 after
const after = await openAs(DOCS);
await after.getByText(FULL).first().waitFor({ timeout: 20000 });
check("C3a. after: the list shows the whole title", (await after.locator("tr", { hasText: FULL }).count()) > 0);
await openDoc(after, FULL);
const tAfter = await panelText(after);
check("C3b. after: the panel reads (4 approvals)", /The Approval Signatures table in the document itself \(4 approvals\)/.test(tAfter), tAfter.slice(0, 500));
check("C3c. the panel no longer says PolicyStat titled it with the cut-off file name", !tAfter.includes("Title in PolicyStat") && !tAfter.split("\n").some((l) => l.trim() === CUT), tAfter.slice(0, 700));
// Every other line of the panel reads the same: leave out the count line, the "Title in PolicyStat" row (shown only once the
// title differs from the file name) and any line holding either title.
const rest = (s) => s.split("\n").map((l) => l.trim()).filter((l) => l && !/approvals\)/.test(l) && l !== "Title in PolicyStat" && !l.includes(CUT));
check("C3d. nothing else on the panel changed", JSON.stringify(rest(tBefore)) === JSON.stringify(rest(tAfter)), JSON.stringify([rest(tBefore), rest(tAfter)]).slice(0, 900));
await after.screenshot({ path: `${OUT}/carried-correction-after.png` });

// C4 dark mode
const dark = await openAs(DOCS, { colorScheme: "dark" });
await dark.evaluate(() => document.documentElement.classList.add("dark"));
await dark.getByText(FULL).first().waitFor({ timeout: 20000 });
await openDoc(dark, FULL);
const tDark = await panelText(dark);
check("C4. dark mode: the corrected count shows", tDark.includes("(4 approvals)"));
await dark.screenshot({ path: `${OUT}/carried-correction-after-dark.png` });

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
