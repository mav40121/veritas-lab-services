// scripts/verify-shared-values-note-ui.mjs
// Gate 3 receipt for M7 (Michael 2026-12-23, option 1): a saved study whose analyzer columns shared one set of values gets a
// note on the results page and on PDF page 1, above the narrative. Run against a LOCAL production build on a scratch database
// with made-up values (it registers an owner, provisions a lab and writes rows straight into SCRATCH_DB, because the save
// routes refuse a repeated column name since #2078, so it refuses any other host); reading the PDF needs PyMuPDF:
//   PW_BASE=http://localhost:5366 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-shared-values-note-ui.mjs
//   1. the shape of 619 (cal_ver, two columns of one name, one value key): the results page shows the note;
//   2. Download PDF: page 1 prints the note above the Study Narrative Summary, and the review block is still on page 1;
//   3. the shape of the lab 2 studies (a name repeated, values kept apart) and a study with distinct names: no note;
//   4. nothing stored changed; no page errors.
import { createRequire } from "node:module";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5366", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required.");
const NOTE = "Saved before 12/23/2026: these columns hold the first analyzer's results for every analyzer of this model. Re-enter the study to judge each analyzer.";
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const call = async (method, p, body) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not JSON */ }
  return j;
};
const scratch = (fn) => { const d = new Database(process.env.SCRATCH_DB); try { return fn(d); } finally { d.close(); } };
const section = async (name, fn) => { try { await fn(); } catch (e) { check(`${name}: ran to the end`, false, String(e?.message || e).split("\n")[0]); } };

const email = `shared-${Date.now()}@example.test`;
const pw = `Mu-${randomUUID()}`; // made up at run time, for this scratch account only
const reg = await call("POST", "/api/auth/register", { email, password: pw, name: "Made Up Director", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up Shared Values Lab", plan: "hospital" })).labId;
const M = "Abbott Alinity c", R = "Roche cobas c 503";
const ids = scratch((d) => {
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email = ?").run(email);
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, clia_number = '99D9999993' WHERE id = ?").run(labId);
  const ins = d.prepare(
    `INSERT INTO studies (user_id, lab_id, test_name, instrument, analyst, date, study_type, clia_allowable_error, tea_is_percentage, tea_unit, data_points, instruments, status, lifecycle_state, created_at, clia_preset_label)
     VALUES (?, ?, ?, ?, 'MU', '2025-02-06', ?, 4, 0, 'mmol/L', ?, ?, 'pass', 'draft', '2025-02-06T00:00:00Z', 'Sodium (±4 mmol/L)')`);
  const add = (name, type, names, dp) => Number(ins.run(reg.user.id, labId, name, names.join(", "), type, JSON.stringify(dp), JSON.stringify(names)).lastInsertRowid);
  return {
    shared: add("Sodium shared", "cal_ver", [M, M, R], [120, 130, 140].map((e, i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [M]: e + 1, [R]: e - 1 } }))),
    apart: add("Sodium apart", "method_comparison", ["Made-up Analyzer", "Made-up Analyzer "], [10, 20, 30, 40, 50].map((e, i) => ({ level: i + 1, expectedValue: e, instrumentValues: { "Made-up Analyzer": e, "Made-up Analyzer ": e + 0.5 } }))),
    distinct: add("Sodium distinct", "cal_ver", [`${M} (S/N 1)`, `${M} (S/N 2)`], [120, 130, 140].map((e, i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [`${M} (S/N 1)`]: e, [`${M} (S/N 2)`]: e + 1 } }))),
  };
});
const stored = () => scratch((d) => JSON.stringify(d.prepare("SELECT id, status, data_points, instruments, lifecycle_state FROM studies WHERE lab_id = ? ORDER BY id").all(labId)));
const before = stored();

const browser = await chromium.launch();
const pageErrors = [];
const ctx = await browser.newContext({ viewport: { width: 1280, height: 950 }, acceptDownloads: true });
const page = await ctx.newPage();
page.on("pageerror", (e) => pageErrors.push(String(e)));
await page.goto(`${BASE}/`);
await page.evaluate(([tk, u]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); }, [reg.token, reg.user]);
const open = async (id, name) => {
  await page.goto(`${BASE}/labs/${labId}/study/${id}/results`, { waitUntil: "networkidle" });
  await page.getByText(name).first().waitFor({ timeout: 20000 });
};
await section("shared", async () => {
  await open(ids.shared, "Sodium shared");
  const note = page.getByTestId("study-shared-values-note");
  check("1. 619's shape: the results page shows the note", (await note.count()) === 1 && (await note.innerText()).trim() === NOTE, (await note.count()) ? await note.innerText() : "no note");
  await page.screenshot({ path: path.join(OUT, "shared-1-results-note.png"), animations: "disabled" });
  const dl = page.waitForEvent("download", { timeout: 60000 });
  await page.getByTestId("button-download-pdf").first().click();
  const pdfPath = path.join(OUT, "shared-values-note.pdf");
  await (await dl).saveAs(pdfPath);
  const py = "import sys, fitz\nd = fitz.open(sys.argv[1])\nsys.stdout.buffer.write(d[0].get_text().encode('utf-8'))\nd[0].get_pixmap(dpi=110).save(sys.argv[2])";
  const p1 = execFileSync("python", ["-c", py, pdfPath, path.join(OUT, "shared-2-pdf-page1.png")]).toString("utf-8").replace(/\s+/g, " ");
  const noteAt = p1.indexOf(NOTE.slice(0, 40)), narrAt = p1.toLowerCase().indexOf("study narrative summary") /* printed in capitals */, reviewAt = p1.toLowerCase().indexOf("laboratory director or designee review");
  check("2. PDF page 1 prints the note above the narrative", noteAt >= 0 && noteAt < narrAt && p1.replace(/\s+/g, " ").includes("Re-enter the study to judge each analyzer."), JSON.stringify({ noteAt, narrAt }));
  check("2. the review block and its signature are still on page 1", narrAt >= 0 && reviewAt > narrAt && /Signature/.test(p1.slice(reviewAt)), JSON.stringify({ reviewAt }));
});
await section("apart", async () => {
  await open(ids.apart, "Sodium apart");
  check("3. the lab 2 shape (values kept apart): no note", (await page.getByTestId("study-shared-values-note").count()) === 0);
});
await section("distinct", async () => {
  await open(ids.distinct, "Sodium distinct");
  check("3. distinct names: no note", (await page.getByTestId("study-shared-values-note").count()) === 0);
});
await section("dark", async () => {
  const dctx = await browser.newContext({ viewport: { width: 1280, height: 950 }, colorScheme: "dark" });
  const dark = await dctx.newPage();
  dark.on("pageerror", (e) => pageErrors.push(String(e)));
  await dark.goto(`${BASE}/`);
  await dark.evaluate(([tk, u]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); localStorage.setItem("theme", "dark"); }, [reg.token, reg.user]);
  await dark.goto(`${BASE}/labs/${labId}/study/${ids.shared}/results`, { waitUntil: "networkidle" });
  await dark.getByTestId("study-shared-values-note").waitFor({ timeout: 20000 });
  await dark.screenshot({ path: path.join(OUT, "shared-3-results-note-dark.png"), animations: "disabled" });
  check("5. dark mode: the note shows", (await dark.getByTestId("study-shared-values-note").count()) === 1);
  await dctx.close();
});
check("4. nothing stored changed", stored() === before);
check("4. no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
