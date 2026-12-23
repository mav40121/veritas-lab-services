// scripts/verify-calver-correlation-pdf-names-ui.mjs
// Gate 3 receipt for three Calibration Verification + Correlation defects from the 2026-12-23 walk (Lifepoint: two Abbott Alinity c
// analyzers with serial numbers, no nicknames). Run against a LOCAL production build on a scratch database with made-up values (it
// registers an owner, provisions a lab and writes to SCRATCH_DB, so it refuses any other host); reading the PDF needs PyMuPDF:
//   PW_BASE=http://localhost:5358 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-calver-correlation-pdf-names-ui.mjs
// In a real browser:
//   1. Load Demo Data after picking both analyzers: the columns become the demo's, the analyzer links go (they stayed, so a save
//      stored Alinity links for ATELLICA columns), and Save Draft stores no links;
//   2. a study saved with both analyzers linked: Download PDF, and page 1's header names both serials (it read
//      "Instruments: Abbott Alinity c") and the chart legend holds both names whole (the second was cut off);
//   3. no page errors.
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5358", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required.");
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const call = async (method, p, body, token, labId) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(labId ? { "X-Active-Lab-Id": String(labId) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not JSON */ }
  return j;
};
const scratch = (fn) => { const d = new Database(process.env.SCRATCH_DB); try { return fn(d); } finally { d.close(); } };
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `cvc-pdf-${name}.png`), animations: "disabled" });
const section = async (name, fn) => { try { await fn(); } catch (e) { check(`${name}: ran to the end`, false, String(e?.message || e).split("\n")[0]); } };

const email = `cvc-pdf-${Date.now()}@example.test`;
const reg = await call("POST", "/api/auth/register", { email, password: ["Cvc", "pdf", "77!"].join("-"), name: "Made Up Director", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up PDF Names Lab", plan: "hospital" })).labId;
const now = new Date().toISOString();
const SN1 = "MU-AC10001", SN2 = "MU-AC10002", MODEL = "Abbott Alinity c";
const ids = scratch((d) => {
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email = ?").run(email);
  // Load Demo Data shows only in the demo and practice labs (M2, 2026-12-23), so this made-up lab is a practice lab.
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, clia_number = '99D9999994', is_practice = 1 WHERE id = ?").run(labId);
  const mapId = Number(d.prepare("INSERT INTO veritamap_maps (user_id, lab_id, name, instruments, created_at, updated_at) VALUES (?, ?, 'Core lab', '[]', ?, ?)").run(reg.user.id, labId, now, now).lastInsertRowid);
  const add = (sn) => Number(d.prepare("INSERT INTO veritamap_instruments (map_id, instrument_name, role, category, serial_number, nickname, created_at) VALUES (?, ?, 'Primary', 'Chemistry', ?, NULL, ?)").run(mapId, MODEL, sn, now).lastInsertRowid);
  return { mapId, a: add(SN1), b: add(SN2) };
});

const browser = await chromium.launch();
const pageErrors = [];
const open = async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 950 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  await page.goto(`${BASE}/`);
  await page.evaluate(([tk, u]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); }, [reg.token, reg.user]);
  return page;
};
const picker = async (page, idx) => {
  const t = page.getByTestId(`select-lab-instrument-${idx}`);
  if (await t.count()) return t;
  return page.locator("button[role=combobox]").filter({ hasText: /Or enter manually|Select instrument|Abbott/ }).nth(idx);
};
const pick = async (page, idx, sn) => { await (await picker(page, idx)).click(); await page.getByRole("option", { name: new RegExp(`S/N ${sn}`) }).click(); await page.waitForTimeout(300); };
const tab = async (page, name) => { await page.getByRole("tab", { name }).click(); await page.waitForTimeout(300); };

const page = await open();
// 1. Load Demo Data drops the analyzer links.
await section("demo data", async () => {
  const NAME = "Made-up demo links";
  await page.goto(`${BASE}/labs/${labId}/study/new`, { waitUntil: "networkidle" });
  await page.getByTestId("input-test-name").fill(NAME);
  await page.getByTestId("select-study-type").click();
  await page.getByRole("option", { name: /^Calibration Verification (\/ Linearity )?\+ Correlation/ }).click();
  await page.waitForTimeout(300);
  await pick(page, 0, SN1);
  await pick(page, 1, SN2);
  const before = await page.getByText(/^Linked to VeritaMap/).count();
  await tab(page, "Data Entry");
  await page.getByRole("button", { name: "Load Demo Data" }).click();
  await page.waitForTimeout(400);
  const heads = (await page.locator("table thead th").allInnerTexts()).join(" || ");
  check("1. Load Demo Data puts the demo's columns in", heads.includes("ATELLICA 2 Run 1") && heads.includes("ATELLICA 2 Run 2"), heads);
  await tab(page, "Setup");
  const after = await page.getByText(/^Linked to VeritaMap/).count();
  await (await picker(page, 0)).scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, -120);
  await page.waitForTimeout(200);
  await shot(page, "1-setup-after-demo-data");
  check("1. ...and the two analyzer links are gone from Setup", before >= 2 && after === 0, `linked before ${before}, after ${after}`);
  // The demo overwrote the test name (Michael's call whether it should, M2); name the draft again so it can be found.
  await page.getByTestId("input-test-name").fill(NAME);
  await page.getByTestId("button-save-draft").click();
  await page.waitForURL(/dashboard/, { timeout: 30000 });
  const row = scratch((d) => d.prepare("SELECT instruments, instrument_meta FROM studies WHERE test_name = ? ORDER BY id DESC LIMIT 1").get(NAME));
  const meta = row?.instrument_meta ? JSON.parse(row.instrument_meta) : null;
  check("1. Save Draft stores the demo's columns with no analyzer links", JSON.parse(row?.instruments || "[]").join(",") === "ATELLICA 2 Run 1,ATELLICA 2 Run 2" && (!meta || Object.keys(meta).length === 0), JSON.stringify(row));
});

// 2. The printed header and legend, for a study saved with both analyzers linked.
await section("pdf", async () => {
  const A = `${MODEL} (S/N ${SN1})`, B = `${MODEL} (S/N ${SN2})`;
  const rows = [[120, 119, 121], [130, 131, 136], [140, 140, 141]];
  const study = await call("POST", `/api/labs/${labId}/studies`, {
    testName: "Sodium", instrument: `${A}, ${B}`, analyst: "MU", date: "2026-12-23", studyType: "cal_ver_correlation",
    cliaAllowableError: 4, teaIsPercentage: 0, teaUnit: "mmol/L", cliaAbsoluteFloor: null, cliaAbsoluteUnit: null, cliaPresetLabel: "Sodium (±4 mmol/L)",
    instruments: JSON.stringify([A, B]), dataPoints: JSON.stringify(rows.map(([e, a, b], i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [A]: a, [B]: b } }))),
    instrumentMeta: JSON.stringify({ 0: { instrument_id: ids.a, model: MODEL, nickname: null, serial_number: SN1 }, 1: { instrument_id: ids.b, model: MODEL, nickname: null, serial_number: SN2 } }),
    status: "fail", createdAt: now,
  }, reg.token, labId);
  if (!study?.id) throw new Error(`study not saved: ${JSON.stringify(study).slice(0, 200)}`);
  await page.goto(`${BASE}/labs/${labId}/study/${study.id}/results`, { waitUntil: "networkidle" });
  await page.getByTestId("button-download-pdf").first().waitFor({ timeout: 20000 });
  const dl = page.waitForEvent("download", { timeout: 60000 });
  await page.getByTestId("button-download-pdf").first().click();
  const pdfPath = path.join(OUT, "cvc-pdf-study.pdf");
  await (await dl).saveAs(pdfPath);
  check("2. Download PDF downloads a PDF", fs.readFileSync(pdfPath).subarray(0, 5).toString() === "%PDF-");
  // Page 1's text, and where each legend name sits: the first place each name appears below the accuracy chart's title and in
  // the left half (the header above names the serials too, and the Bland-Altman chart on the right has its own legend).
  const py = "import sys, json, fitz\nd = fitz.open(sys.argv[1]); p = d[0]\np.get_pixmap(dpi=110).save(sys.argv[2])\n"
    + "top = min([r.y0 for r in p.search_for('Accuracy: Measured vs. Assigned')] or [0])\n"
    + "at = lambda s: [list(r) for r in sorted([r for r in p.search_for(s) if r.y0 > top and r.x0 < p.rect.width / 2], key=lambda r: r.y0)][:1]\n"
    + "sys.stdout.buffer.write(json.dumps({'text': p.get_text(), 'chartRight': p.rect.width / 2, 'a': at(sys.argv[3]), 'b': at(sys.argv[4])}).encode('utf-8'))";
  const got = JSON.parse(execFileSync("python", ["-c", py, pdfPath, path.join(OUT, "cvc-pdf-2-page1.png"), `S/N ${SN1})`, `S/N ${SN2})`]).toString("utf-8"));
  const page1 = got.text;
  const flat = page1.replace(/\s+/g, " ");
  check("2. page 1 header names both analyzers by serial", flat.includes(`Instruments: ${MODEL} (S/N ${SN1}, S/N ${SN2})`), (flat.match(/Instruments?: [^C]{0,90}/) || [""])[0]);
  // On one row the second name ran past the chart's edge; wrapped, it sits on a row of its own below the first, inside the chart.
  const [la, lb] = [got.a[0], got.b[0]];
  check("2. the chart legend holds both names whole: the second on its own row, inside the left chart",
    !!la && !!lb && lb[1] > la[1] + 3 && lb[2] <= got.chartRight, JSON.stringify({ first: la, second: lb, chartRight: got.chartRight }));
});
check("3. no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
