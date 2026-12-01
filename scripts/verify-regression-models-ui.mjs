// scripts/verify-regression-models-ui.mjs
// Browser receipt for B14e (2026-12-01): the regression model choice, residual plots and the precision profile. Run
// against a LOCAL production build on a scratch database with made-up values (it registers an owner, provisions a lab
// and writes to SCRATCH_DB, so it refuses any other host):
//   PW_BASE=http://localhost:5217 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-regression-models-ui.mjs
// In a real browser:
//   1. a new Correlation / Method Comparison form offers the four models, Deming the default
//   2. a Passing-Bablok study (NIST Dataplot's published Program 1 data): the results page names the model, prints its
//      line with the 95% interval, the rank method and the cusum test, and draws the residual plot; light and dark
//   3. Edit reads the saved model back into the form; picking weighted Deming and saving stores it, and the results page
//      then says jackknife (leave-one-out, full-fit weights)
//   4. Download PDF prints the chosen model with the director review block on page 1
//   5. a study saved before the choice still reads "Regression model: Deming." with its old note
//   6. a three-level precision study shows the precision profile; a linearity study shows its residual plot; light and dark
//   7. a phone: the results pages have no sideways scroll
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5217", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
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
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true, animations: "disabled" });
const storedModel = (id) => scratch((d) => d.prepare("SELECT regression_model FROM studies WHERE id = ?").get(id)?.regression_model ?? null);

// ── A made-up lab ─────────────────────────────────────────────────────────────
const email = `b14e-ui-${Date.now()}@example.test`;
const reg = await call("POST", "/api/auth/register", { email, password: ["Reg", "models", "14e!"].join("-"), name: "Made Up Director", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up Regression Lab", plan: "hospital" })).labId;
scratch((d) => {
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email = ?").run(email);
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, clia_number = ? WHERE id = ?").run(`99D${String(Date.now()).slice(-7)}`, labId);
});
const NIST_X = [7.0, 8.3, 10.5, 9.0, 5.1, 8.2, 10.2, 10.3];
const NIST_Y = [7.9, 8.2, 9.6, 9.0, 6.5, 7.3, 10.2, 10.6];
const names = ["Existing method", "New method"];
const mc = (testName, regressionModel) => ({
  testName, instrument: names.join(", "), analyst: "IT", date: "2026-12-01", studyType: "method_comparison", cliaAllowableError: 0.3, teaIsPercentage: 1, teaUnit: "%",
  cliaPresetLabel: "Lab-defined", instruments: JSON.stringify(names), status: "pass", createdAt: new Date().toISOString(), ...(regressionModel === undefined ? {} : { regressionModel }),
  dataPoints: JSON.stringify(NIST_X.map((x, i) => ({ level: i + 1, expectedValue: null, instrumentValues: { [names[0]]: x, [names[1]]: NIST_Y[i] } }))),
});
const pb = await call("POST", `/api/labs/${labId}/studies`, mc("Made-up analyte (Passing-Bablok)", "passing_bablok"), reg.token, labId);
const legacy = await call("POST", `/api/labs/${labId}/studies`, mc("Made-up analyte (saved before the choice)", undefined), reg.token, labId);
const prec = await call("POST", `/api/labs/${labId}/studies`, {
  testName: "Made-up precision", instrument: "Analyzer A", analyst: "IT", date: "2026-12-01", studyType: "precision", cliaAllowableError: 0.05, teaIsPercentage: 1, teaUnit: "%",
  cliaAbsoluteFloor: 2, cliaAbsoluteUnit: "mg/dL", cliaPresetLabel: "Lab-defined", instruments: JSON.stringify(["Analyzer A"]), status: "pass", createdAt: new Date().toISOString(),
  dataPoints: JSON.stringify([
    { level: 1, levelName: "Level 1 (low)", values: [24.1, 25.3, 23.6, 24.8, 25.9, 24.4, 23.9, 25.1, 24.6, 24.2] },
    { level: 2, levelName: "Level 2 (mid)", values: [101.2, 99.8, 102.5, 100.4, 98.9, 101.7, 100.1, 99.5, 102.0, 100.8] },
    { level: 3, levelName: "Level 3 (high)", values: [298.5, 304.1, 301.2, 296.8, 303.6, 299.9, 302.4, 297.7, 300.6, 305.0] },
  ]),
}, reg.token, labId);
const lin = await call("POST", `/api/labs/${labId}/studies`, {
  testName: "Made-up linearity", instrument: "Analyzer A", analyst: "IT", date: "2026-12-01", studyType: "linearity", cliaAllowableError: 0.1, teaIsPercentage: 1, teaUnit: "%",
  cliaPresetLabel: "Lab-defined", instruments: JSON.stringify(["Analyzer A"]), status: "pass", createdAt: new Date().toISOString(),
  dataPoints: JSON.stringify({ analyte: "Made-up linearity", units: "mg/dL", levels: [[20, [20.6, 20.2, 20.9]], [100, [101.8, 102.4, 101.1]], [200, [203.9, 202.7, 204.4]], [350, [352.1, 350.6, 353.0]], [500, [494.2, 492.8, 495.9]]].map(([a, r], i) => ({ name: `L${i + 1}`, assigned_value: a, replicates: r })) }),
}, reg.token, labId);
check("0. a lab, a Passing-Bablok study, one saved before the choice, a precision and a linearity study", !!labId && [pb, legacy, prec, lin].every((s) => Number(s.id) > 0) && storedModel(pb.id) === "passing_bablok" && storedModel(legacy.id) === null);

const browser = await chromium.launch();
const pageErrors = [];
const open = async (opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 950 }, colorScheme: opts.colorScheme || "light", acceptDownloads: true });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  await page.goto(`${BASE}/`);
  await page.evaluate(([tk, u]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); }, [reg.token, reg.user]);
  return page;
};
const section = async (name, fn) => { try { await fn(); } catch (e) { check(`${name}: ran to the end`, false, String(e?.message || e).split("\n")[0]); } };
const pdfText = (file) => execFileSync("python", ["-E", "-c", "import sys, fitz\nsys.stdout.reconfigure(encoding='utf-8')\nprint('\\f'.join(p.get_text() for p in fitz.open(sys.argv[1])))", file]).toString("utf-8").split("\f").map((t) => t.replace(/\s+/g, " "));
const results = (id) => `${BASE}/labs/${labId}/study/${id}/results`;

await section("1", async () => {
  const page = await open();
  await page.goto(`${BASE}/labs/${labId}/study/new`, { waitUntil: "networkidle" });
  await page.getByTestId("select-study-type").click();
  await page.getByRole("option", { name: /^Method Comparison/i }).click();
  const field = page.getByTestId("regression-model-field");
  await field.waitFor();
  const shown = (await page.getByTestId("select-regression-model").innerText()).trim();
  await page.getByTestId("select-regression-model").click();
  const options = (await page.getByRole("option").allInnerTexts()).map((t) => t.trim());
  await page.keyboard.press("Escape");
  check("1. the form offers ordinary least squares, Deming (default), weighted Deming and Passing-Bablok, with Deming chosen",
    /Deming \(default\)/.test(shown) && ["Ordinary least squares", "Deming (default)", "Weighted Deming", "Passing-Bablok"].every((o) => options.includes(o)), `${shown} | ${options.join(", ")}`);
  await shot(page, "b14e-form-light");
  await page.context().close();
});

await section("2", async () => {
  for (const scheme of ["light", "dark"]) {
    const page = await open({ colorScheme: scheme });
    await page.goto(results(pb.id), { waitUntil: "networkidle" });
    const note = await page.getByTestId("regression-model-note").first().innerText();
    const body = await page.locator("body").innerText();
    if (scheme === "light") {
      check("2a. the results page names Passing-Bablok, its rank-method interval and the cusum test",
        /Regression model: Passing-Bablok/.test(note) && /rank method/.test(note) && /cusum test for linearity H = 0\.894/.test(note), note);
      check("2b. the regression table prints its line with the 95% interval NIST Dataplot prints (0.8033, 0.550 to 1.450)", /New method vs\. Primary \(Passing-Bablok\)/.test(body) && /0\.8033/.test(body) && /0\.550 . 1\.450/.test(body));
      check("2d. the narrative reads the intervals: no proportional or constant difference shown at the 95% level", /slope of 0\.803 has a 95% confidence interval of 0\.550 to 1\.450, which includes 1\.000, so no proportional difference/.test(body) && /which includes 0, so no constant difference/.test(body) && !/\(ideal: 1\.000\)/.test(body));
      check("2c. the residual plot is drawn", (await page.getByTestId("residual-plot").count()) === 1 && /Residuals from the Passing-Bablok line/.test(body));
    }
    await page.getByTestId("regression-model-note").first().scrollIntoViewIfNeeded();
    await shot(page, `b14e-passing-bablok-results-${scheme}`);
    await page.context().close();
  }
});

await section("3", async () => {
  const page = await open();
  await page.goto(`${BASE}/labs/${labId}/study/${pb.id}/edit`, { waitUntil: "networkidle" });
  await page.getByTestId("regression-model-field").waitFor();
  const shown = (await page.getByTestId("select-regression-model").innerText()).trim();
  check("3a. Edit reads the saved model back into the form", shown === "Passing-Bablok", shown);
  await page.getByTestId("select-regression-model").click();
  await page.getByRole("option", { name: "Weighted Deming" }).click();
  await page.getByRole("tab", { name: "Data Entry" }).click();
  await page.getByTestId("button-submit-study").click();
  await page.waitForURL(/\/results/, { timeout: 30000 });
  await page.waitForLoadState("networkidle");
  const note = await page.getByTestId("regression-model-note").first().innerText();
  check("3b. saving from Edit stores weighted Deming, and the results page says jackknife", storedModel(pb.id) === "weighted_deming" && /Regression model: Weighted Deming/.test(note) && /jackknife \(leave-one-out, full-fit weights\)/.test(note), `${storedModel(pb.id)} | ${note}`);
  // Back to Passing-Bablok for the PDF check.
  await page.goto(`${BASE}/labs/${labId}/study/${pb.id}/edit`, { waitUntil: "networkidle" });
  await page.getByTestId("select-regression-model").click();
  await page.getByRole("option", { name: "Passing-Bablok" }).click();
  await page.getByRole("tab", { name: "Data Entry" }).click();
  await page.getByTestId("button-submit-study").click();
  await page.waitForURL(/\/results/, { timeout: 30000 });
  check("3c. and back to Passing-Bablok", storedModel(pb.id) === "passing_bablok");
  await page.context().close();
});

await section("4", async () => {
  const page = await open();
  await page.goto(results(pb.id), { waitUntil: "networkidle" });
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.getByTestId("button-download-pdf").click()]);
  const file = path.join(OUT, "b14e-passing-bablok.pdf");
  await dl.saveAs(file);
  const pages = pdfText(file);
  const p1 = pages[0], rest = pages.slice(1).join(" ");
  check("4. the PDF: Passing-Bablok slope and the director review on page 1; the model, interval, rank method and residual plot after it",
    /Passing-Bablok Slope/.test(p1) && /LABORATORY DIRECTOR OR DESIGNEE REVIEW/i.test(p1) && /Regression model: Passing-Bablok, chosen for this study/.test(rest)
      && /0\.8033 \(0\.550-1\.450\)/.test(rest) && /which includes 1\.000, so no proportional difference/.test(p1) && /rank method/.test(rest) && /Residuals from the Passing-Bablok line/.test(rest), p1.slice(0, 300));
  await page.context().close();
});

await section("5", async () => {
  const page = await open();
  await page.goto(results(legacy.id), { waitUntil: "networkidle" });
  const body = await page.locator("body").innerText();
  check("5. a study saved before the choice reads Deming, with its old note and no other model", /Regression model: Deming\./.test(body) && /95% Confidence Intervals shown in parentheses \(OLS only\)/.test(body) && !/Passing-Bablok|Weighted Deming/.test(body));
  await page.context().close();
});

await section("6", async () => {
  for (const scheme of ["light", "dark"]) {
    const page = await open({ colorScheme: scheme });
    await page.goto(results(prec.id), { waitUntil: "networkidle" });
    const card = page.getByTestId("precision-profile");
    await card.waitFor();
    const txt = await card.innerText();
    if (scheme === "light") check("6a. the precision profile: CV and SD charts, the levels in order, the CV limit and the floor's SD limit", /CV \(%\) by concentration/.test(txt) && /Level 1 \(low\)[\s\S]*Level 2 \(mid\)[\s\S]*Level 3 \(high\)/.test(txt) && /CV 5\.0%/.test(txt) && /SD 1\.000 mg\/dL/.test(txt), txt.slice(0, 300));
    await card.scrollIntoViewIfNeeded();
    await shot(page, `b14e-precision-profile-${scheme}`);
    await page.goto(results(lin.id), { waitUntil: "networkidle" });
    const res = page.getByTestId("linearity-residual-plot");
    await res.waitFor();
    if (scheme === "light") check("6b. the linearity residual plot is drawn", (await res.count()) === 1);
    await res.scrollIntoViewIfNeeded();
    await shot(page, `b14e-linearity-residuals-${scheme}`);
    await page.context().close();
  }
});

await section("7", async () => {
  const page = await open({ viewport: { width: 390, height: 844 } });
  const wide = [];
  for (const id of [pb.id, prec.id, lin.id]) {
    await page.goto(results(id), { waitUntil: "networkidle" });
    const w = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    if (w[0] > w[1] + 1) wide.push(`${id}: ${w.join(">")}`);
  }
  check("7. a phone: no sideways scroll on the three results pages", wide.length === 0, wide.join("; "));
  await shot(page, "b14e-linearity-phone");
  await page.context().close();
});

check("8. no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
await browser.close();
console.log(failures ? `\n${failures} FAILED (${passes} passed)` : `\nALL PASS (${passes})`);
process.exit(failures ? 1 : 0);
