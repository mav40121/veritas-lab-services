// scripts/verify-accept-despite-fail-ui.mjs
// Gate 3 receipt for M5 (Michael 2026-12-23, option 1): Accepted on a FAIL needs a written reason. Run against a LOCAL
// production build on a scratch database with made-up values (it registers an owner, provisions a lab and writes to
// SCRATCH_DB, so it refuses any other host); reading the PDF needs PyMuPDF:
//   PW_BASE=http://localhost:5364 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-accept-despite-fail-ui.mjs
// A made-up Sodium (±4 mmol/L) calibration verification that reads FAIL:
//   1. the server refuses Accepted with no reason (400 ACCEPT_REASON_REQUIRED) and signs nothing;
//   2. Sign and lock, Accepted: the reason field shows, required, and Sign stays off until a reason is typed;
//   3. signed with the reason: the results page shows "Accepted despite FAIL: <reason>";
//   4. Download PDF: page 1 prints the line in the review block, and the review block is still on page 1;
//   5. Not accepted on another FAIL: no reason field, signed; a PASS signed Accepted shows no field; no page errors.
import { createRequire } from "node:module";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5364", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required.");
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const call = async (method, p, body, token, labId) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(labId ? { "X-Active-Lab-Id": String(labId) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, body: j };
};
const scratch = (fn) => { const d = new Database(process.env.SCRATCH_DB); try { return fn(d); } finally { d.close(); } };
const section = async (name, fn) => { try { await fn(); } catch (e) { check(`${name}: ran to the end`, false, String(e?.message || e).split("\n")[0]); } };

const email = `accept-${Date.now()}@example.test`, PW = `Mu-${randomUUID()}` /* made up at run time, for this scratch account only */;
await call("POST", "/api/auth/register", { email, password: PW, name: "Made Up Director", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up Accept Lab", plan: "hospital" })).body.labId;
scratch((d) => {
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email = ?").run(email);
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, clia_number = '99D9999992', medical_director_email = ?, medical_director_name = 'Made Up Director' WHERE id = ?").run(email, labId);
});
// Signing in again needs the registration's session closed first, as tests/integration/accept-despite-fail.test.ts does.
scratch((d) => d.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = (SELECT id FROM users WHERE email = ?)").run(email));
const login = (await call("POST", "/api/auth/login", { email, password: PW })).body;
const token = login.token;
const AN = "Made-up Analyzer (S/N MU-1)";
const mk = async (name, values) => (await call("POST", `/api/labs/${labId}/studies`, {
  testName: name, instrument: AN, analyst: "MU", date: "2026-12-23", studyType: "cal_ver", cliaAllowableError: 4, teaIsPercentage: 0, teaUnit: "mmol/L",
  cliaAbsoluteFloor: null, cliaAbsoluteUnit: null, cliaPresetLabel: "Sodium (±4 mmol/L)", instruments: JSON.stringify([AN]),
  dataPoints: JSON.stringify([120, 130, 140].map((e, i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [AN]: values[i] } }))), status: "pass", createdAt: new Date().toISOString(),
}, token, labId)).body.id;
const failId = await mk("Sodium", [120, 131, 150]);
const failNa = await mk("Sodium second", [120, 131, 150]);
const passId = await mk("Sodium passing", [120, 131, 141]);
// A build without the rule has no finalized_accept_reason column; read what is there so the run still reports each check.
const row = (id) => scratch((d) => { try { return d.prepare("SELECT status, lifecycle_state, finalized_decision, finalized_accept_reason FROM studies WHERE id = ?").get(id); } catch { return d.prepare("SELECT status, lifecycle_state, finalized_decision FROM studies WHERE id = ?").get(id); } }) || {};
check("0. the made-up studies read FAIL, FAIL and PASS", row(failId)?.status === "fail" && row(failNa)?.status === "fail" && row(passId)?.status === "pass", JSON.stringify([row(failId), row(passId)]));

const refused = await call("POST", `/api/labs/${labId}/studies/${failId}/finalize`, { signature: "Made Up Director", password: PW, decision: "accepted" }, token, labId);
check("1. the server refuses Accepted with no reason: 400 ACCEPT_REASON_REQUIRED, nothing signed", refused.status === 400 && refused.body.code === "ACCEPT_REASON_REQUIRED" && row(failId).lifecycle_state !== "finalized", JSON.stringify(refused));

const REASON = "Made-up reason: the director reviewed level 3 against the package insert and accepted it.";
const browser = await chromium.launch();
const pageErrors = [];
const ctx = await browser.newContext({ viewport: { width: 1280, height: 950 }, acceptDownloads: true });
const page = await ctx.newPage();
page.on("pageerror", (e) => pageErrors.push(String(e)));
await page.goto(`${BASE}/`);
await page.evaluate(([tk, u]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); }, [token, login.user]);
// After Sign: the signed-off line, or the dialog's refusal, whichever comes first (so a refusal is reported, not timed out).
const afterSign = async (testId) => {
  await Promise.race([page.getByTestId(testId).first().waitFor({ timeout: 30000 }), page.getByTestId("study-sign-error").waitFor({ timeout: 30000 })]).catch(() => {});
  if (await page.getByTestId("study-sign-error").count()) throw new Error(`sign refused: ${await page.getByTestId("study-sign-error").innerText()}`);
};
const openSign = async (id) => {
  await page.goto(`${BASE}/labs/${labId}/study/${id}/results`, { waitUntil: "networkidle" });
  await page.getByTestId("open-finalize-dialog").first().click();
  await page.getByTestId("study-finalize-dialog").waitFor({ timeout: 20000 });
  await page.getByTestId("study-sign-as").waitFor({ timeout: 20000 });
  await page.waitForFunction(() => { const el = document.querySelector('[data-testid="study-sign-as"]'); return el && el.value && el.value !== "Checking..."; }, null, { timeout: 20000 });
};
await section("accepted", async () => {
  await openSign(failId);
  check("2. before a decision there is no reason field", (await page.getByTestId("study-sign-accept-reason").count()) === 0);
  await page.getByTestId("study-sign-accepted").click();
  const reason = page.getByTestId("study-sign-accept-reason");
  await reason.waitFor({ timeout: 5000 });
  const label = await page.locator('label[for="study-sign-accept-reason"]').innerText();
  check("2. Accepted on a FAIL shows the reason field, required", /required/i.test(label), label);
  await page.getByTestId("study-sign-name").fill("Made Up Director");
  await page.getByTestId("study-sign-password").fill(PW);
  check("2. Sign stays off with no reason typed", await page.getByTestId("study-sign-submit").isDisabled());
  await reason.fill(REASON);
  check("2. Sign turns on once a reason is typed", await page.getByTestId("study-sign-submit").isEnabled());
  await page.screenshot({ path: path.join(OUT, "accept-1-sign-dialog.png"), animations: "disabled" });
  await page.getByTestId("study-sign-submit").click();
  await afterSign("study-accept-reason");
  const line = page.getByTestId("study-accept-reason");
  check("3. the results page shows \"Accepted despite FAIL: <reason>\"", (await line.innerText()).trim() === `Accepted despite FAIL: ${REASON}`, await line.innerText());
  check("3. stored with the sign-off", row(failId).lifecycle_state === "finalized" && row(failId).finalized_accept_reason === REASON, JSON.stringify(row(failId)));
  await line.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(OUT, "accept-2-results-signed.png"), animations: "disabled" });
  const dl = page.waitForEvent("download", { timeout: 60000 });
  await page.getByTestId("button-download-pdf").first().click();
  const pdfPath = path.join(OUT, "accept-despite-fail.pdf");
  await (await dl).saveAs(pdfPath);
  const py = "import sys, fitz\nd = fitz.open(sys.argv[1])\nsys.stdout.buffer.write(d[0].get_text().encode('utf-8'))\nd[0].get_pixmap(dpi=110).save(sys.argv[2])";
  const p1 = execFileSync("python", ["-c", py, pdfPath, path.join(OUT, "accept-3-pdf-page1.png")]).toString("utf-8").replace(/\s+/g, " ");
  const review = p1.toLowerCase().indexOf("laboratory director or designee review"), at = p1.indexOf("Accepted despite FAIL:");
  check("4. PDF page 1 prints \"Accepted despite FAIL: <reason>\" in the review block", review >= 0 && at > review && p1.includes(REASON.slice(0, 60)), p1.slice(Math.max(0, review), review + 400));
  check("4. the review block's signature is still on page 1", /Signature/.test(p1.slice(review)));
});
await section("not accepted", async () => {
  await openSign(failNa);
  await page.getByTestId("study-sign-not_accepted").click();
  check("5. Not accepted on a FAIL: no reason field", (await page.getByTestId("study-sign-accept-reason").count()) === 0);
  await page.getByTestId("study-sign-name").fill("Made Up Director");
  await page.getByTestId("study-sign-password").fill(PW);
  await page.getByTestId("study-sign-submit").click();
  await afterSign("study-signed-off");
  check("5. signed Not accepted with no reason stored", row(failNa).finalized_decision === "not_accepted" && row(failNa).finalized_accept_reason == null, JSON.stringify(row(failNa)));
});
await section("pass", async () => {
  await openSign(passId);
  await page.getByTestId("study-sign-accepted").click();
  check("5. Accepted on a PASS: no reason field", (await page.getByTestId("study-sign-accept-reason").count()) === 0);
});
await section("dark", async () => {
  const dctx = await browser.newContext({ viewport: { width: 1280, height: 950 }, colorScheme: "dark" });
  const dark = await dctx.newPage();
  dark.on("pageerror", (e) => pageErrors.push(String(e)));
  await dark.goto(`${BASE}/`);
  await dark.evaluate(([tk, u]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); localStorage.setItem("theme", "dark"); }, [token, login.user]);
  await dark.goto(`${BASE}/labs/${labId}/study/${failId}/results`, { waitUntil: "networkidle" });
  await dark.getByTestId("study-accept-reason").waitFor({ timeout: 20000 });
  await dark.getByTestId("study-accept-reason").scrollIntoViewIfNeeded();
  await dark.screenshot({ path: path.join(OUT, "accept-4-results-signed-dark.png"), animations: "disabled" });
  check("5. dark mode: the reason line shows", (await dark.getByTestId("study-accept-reason").count()) === 1);
  await dctx.close();
});
check("5. no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
