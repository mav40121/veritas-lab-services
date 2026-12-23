// scripts/verify-censored-outside-limit-ui.mjs
// Gate 3 receipt for M1 (Michael 2026-12-23, option 1): a censored result that can't be within its level's limit fails that
// level whatever the censoring setting. Run against a LOCAL production build on a scratch database with made-up values (it
// registers an owner, provisions a lab and writes to SCRATCH_DB, so it refuses any other host); reading the PDF needs PyMuPDF:
//   PW_BASE=http://localhost:5362 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-censored-outside-limit-ui.mjs
// A made-up Sodium (±4 mmol/L) combined study with "<17" at 120 on the second analyzer, censoring setting Exclude (the default):
//   1. the stored verdict is FAIL (under the old rule the "<17" was dropped and the study passed);
//   2. the results page reads FAIL, the analyzer's cell reads "<17", and level 1's row says "<17 cannot be within 116 to 124";
//   3. Download PDF: the PDF's level row says the same;
//   4. a ">118" at 120 (could be within) follows the setting as before: the study passes; no page errors.
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5362", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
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
const section = async (name, fn) => { try { await fn(); } catch (e) { check(`${name}: ran to the end`, false, String(e?.message || e).split("\n")[0]); } };

const email = `cens-${Date.now()}@example.test`;
const pw = `Mu-${randomUUID()}`; // made up at run time, for this scratch account only
const reg = await call("POST", "/api/auth/register", { email, password: pw, name: "Made Up Director", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up Censored Lab", plan: "hospital" })).labId;
scratch((d) => {
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email = ?").run(email);
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, clia_number = '99D9999991' WHERE id = ?").run(labId);
});
const A = "Analyzer A (S/N MU-1)", B = "Analyzer B (S/N MU-2)";
const mk = async (name, cell) => (await call("POST", `/api/labs/${labId}/studies`, {
  testName: name, instrument: `${A}, ${B}`, analyst: "MU", date: "2026-12-23", studyType: "cal_ver_correlation",
  cliaAllowableError: 4, teaIsPercentage: 0, teaUnit: "mmol/L", cliaAbsoluteFloor: null, cliaAbsoluteUnit: null, cliaPresetLabel: "Sodium (±4 mmol/L)",
  instruments: JSON.stringify([A, B]), dataPoints: JSON.stringify([[120, 120, cell], [130, 131, 129], [140, 140, 141]].map(([e, a, b], i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [A]: a, [B]: b } }))),
  status: "pass", createdAt: new Date().toISOString(),
}, reg.token, labId)).id;
const failId = await mk("Sodium", { censored: true, censor_direction: "below", censor_value: 17 });
const okId = await mk("Sodium could be within", { censored: true, censor_direction: "above", censor_value: 118 });
const stored = (id) => scratch((d) => d.prepare("SELECT status FROM studies WHERE id = ?").get(id))?.status;
check("1. stored verdict: FAIL with \"<17\" at 120 under Exclude", stored(failId) === "fail", stored(failId));
check("4. stored verdict: PASS with \">118\" at 120 (could be within; Exclude drops it as before)", stored(okId) === "pass", stored(okId));

const browser = await chromium.launch();
const pageErrors = [];
const ctx = await browser.newContext({ viewport: { width: 1280, height: 950 }, acceptDownloads: true });
const page = await ctx.newPage();
page.on("pageerror", (e) => pageErrors.push(String(e)));
await page.goto(`${BASE}/`);
await page.evaluate(([tk, u]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); }, [reg.token, reg.user]);
await section("results", async () => {
  await page.goto(`${BASE}/labs/${labId}/study/${failId}/results`, { waitUntil: "networkidle" });
  const reason = page.getByTestId("calver-censored-reason-1");
  await reason.waitFor({ timeout: 20000 });
  check("2. level 1's row says why it failed", (await reason.innerText()).includes(`<17 cannot be within 116 to 124 (${B})`), await reason.innerText());
  const row = (await reason.locator("xpath=ancestor::tr[1]").innerText()).replace(/\s+/g, " ");
  check("2. the analyzer's cell reads <17", row.includes("<17"), row);
  const text = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  check("2. the results page reads FAIL", /\bFAIL\b/.test(text));
  await reason.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(OUT, "censored-1-results-level-row.png"), animations: "disabled" });
  const dl = page.waitForEvent("download", { timeout: 60000 });
  await page.getByTestId("button-download-pdf").first().click();
  const pdfPath = path.join(OUT, "censored-study.pdf");
  await (await dl).saveAs(pdfPath);
  const py = "import sys, fitz\nd = fitz.open(sys.argv[1])\nsys.stdout.buffer.write('\\n'.join(p.get_text() for p in d).encode('utf-8'))\nd[0].get_pixmap(dpi=100).save(sys.argv[2])";
  const pdfText = execFileSync("python", ["-c", py, pdfPath, path.join(OUT, "censored-2-pdf-page1.png")]).toString("utf-8").replace(/\s+/g, " ");
  check("3. the PDF's level row says \"<17 cannot be within 116 to 124\"", pdfText.includes("<17 cannot be within 116 to 124"), pdfText.slice(0, 200));
});
await section("could be within", async () => {
  await page.goto(`${BASE}/labs/${okId}/study/${okId}/results`.replace(`/labs/${okId}`, `/labs/${labId}`), { waitUntil: "networkidle" });
  await page.getByText("Sodium could be within").first().waitFor({ timeout: 20000 });
  check("4. no reason line on a study the rule doesn't touch", (await page.getByTestId("calver-censored-reason-1").count()) === 0);
});
check("4. no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
