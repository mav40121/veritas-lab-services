// scripts/verify-qc-value-sheet-ui.mjs
//
// Browser receipt: QCVS, a VeritaQC lot's manufacturer value sheet and the lab's own correction (server/qcLotValueSheet.ts). LOCAL
// production build on a scratch DB only; made-up lab, people and results. As the lab's owner:
//   1. Add control lot asks for the value sheet beside the manufacturer mean, SD and range, labeled for the insert, and waits for it
//   2. the lot shows "Value sheet: <text>" in its detail, in the lot list and beside the manufacturer mean and range on the chart
//   3. a run inside the June range and outside the March one is flagged (the lab judges new lots on the manufacturer's range)
//   4. Correct manufacturer values: the sentence on what a correction changes; the second analyzer's lot (same lot number and level)
//      offered in the same step; Save waits for the value sheet and a reason; both lots corrected, each with its own audit row
//   5. the lot and the chart show the June sheet; a run typed after it is judged on the new range; the run before keeps its flag
//   6. dark at 1280 and light at phone width (390): the lot, the chart and the correction screen, no sideways scroll
//   Screenshots under OUT.
// Run: PW_BASE=http://localhost:<port> SCRATCH_DB=<the server's db> OUT=<dir> node scripts/verify-qc-value-sheet-ui.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT;
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, path, body, token) => {
  const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  try { return { status: r.status, body: await r.json() }; } catch { return { status: r.status, body: {} }; }
};
const db = () => new Database(process.env.SCRATCH_DB);
const MARCH = "NOVA-ONE REV 03.12.2026", JUNE = "NOVA-ONE REV 06.24.2026";
const REASON = "The insert in the box is the June 24 revision; the lot held the March 12 numbers.";

const email = `qcvs-ui-${Date.now()}@example.com`;
const PW = ["Zq", "sheet", "7x!"].join("-");
const reg = await call("POST", "/api/auth/register", { email, password: PW, name: "Jordan Ellis, MD", hipaa_acknowledged: true });
const lab = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Sample Regional Medical Center (QC value sheet QA)", plan: "hospital" })).body?.labId;
{
  const d = db();
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?").run(reg.body?.user?.id);
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, clia_number = ? WHERE id = ?").run(`99D${String(Date.now()).slice(-7)}`, lab);
  d.close();
}
const T = reg.body.token, L = `/api/labs/${lab}`;
const rs = await call("POST", "/api/admin/qc/rule-settings", { secret: ADMIN, labId: lab, establishingRules: "range" });
// The same control on a second analyzer, added before with the March sheet's numbers.
const lotB = (await call("POST", `${L}/qc/control-lots`, { analyte: "Glucose (Analyzer B)", level: "Level 1", lot_number: "GL-4471", manufacturer: "Made-up Controls", mfr_mean: 100, mfr_sd: 2.5, mfr_range_low: 95, mfr_range_high: 105, mfr_value_source: MARCH }, T)).body.lot?.id;
check("0. QA owner, lab judged on the manufacturer's range while establishing, and the second analyzer's lot", !!lab && !!T && rs.status === 200 && !!lotB);

const browser = await chromium.launch();
const open = async (scheme, width, height = 1000) => {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: scheme });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  await page.evaluate(([t, u, l]) => {
    localStorage.setItem("veritas_token", t);
    localStorage.setItem("veritas_user", JSON.stringify({ ...u, hasCompletedOnboarding: true, onboardingSeen: true }));
    localStorage.setItem("veritas_active_lab_id", String(l));
  }, [T, reg.body.user, lab]);
  await page.goto(`${BASE}/labs/${lab}/veritaqc-app`, { waitUntil: "networkidle" });
  return { ctx, page };
};
const shot = async (page, name, loc) => { await page.waitForTimeout(500); if (loc) await loc.screenshot({ path: `${OUT}/${name}.png` }); else await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true }); };
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const lotCard = (page) => page.locator("div.rounded-lg, div.rounded-xl").filter({ has: page.getByTestId("qc-lot-value-sheet") }).last();
const chartCard = (page) => page.locator("div.rounded-lg, div.rounded-xl").filter({ has: page.getByTestId("qc-lj-chart") }).last();

let lotA = null;
{
  const { ctx, page } = await open("light", 1280);
  await page.getByText("+ Add control lot").waitFor({ timeout: 30000 });
  await page.getByText("+ Add control lot").click();
  await page.locator("#new-analyte").fill("Glucose (Analyzer A)");
  await page.locator("#new-lot-number").fill("GL-4471");
  await page.locator("#new-level").fill("Level 1");
  await page.locator("#new-manufacturer").fill("Made-up Controls");
  await page.locator("#new-mean").fill("100");
  await page.locator("#new-sd").fill("2.5");
  await page.locator("#new-range-low").fill("95");
  await page.locator("#new-range-high").fill("105");
  const addBtn = page.getByRole("button", { name: "Add control lot", exact: true });
  const label = await page.locator('label[for="new-value-sheet"]').innerText();
  check("1. Add control lot asks for the value sheet, labeled for the insert", label.includes("Value sheet: the revision or date printed on the insert"), label);
  check("1. ... and waits for it", await addBtn.isDisabled());
  await page.getByTestId("qc-new-value-sheet").fill(MARCH);
  await shot(page, "qcvs-add-lot-light-1280", page.getByRole("dialog"));
  await addBtn.click();
  await page.getByTestId("qc-lot-value-sheet").waitFor({ timeout: 15000 });
  const d = db();
  lotA = d.prepare("SELECT id FROM qc_control_lots WHERE lab_id = ? AND analyte = 'Glucose (Analyzer A)'").get(lab)?.id;
  const stored = d.prepare("SELECT mfr_value_source, mfr_range_low, mfr_range_high FROM qc_control_lots WHERE id = ?").get(lotA);
  d.close();
  check("1. the lot is stored with its value sheet and range", stored?.mfr_value_source === MARCH && stored?.mfr_range_low === 95 && stored?.mfr_range_high === 105, JSON.stringify(stored));
  check("2. the lot detail reads Value sheet: <text>", (await page.getByTestId("qc-lot-value-sheet").innerText()).includes(`Value sheet: ${MARCH}`));
  // 3. A run of 107 on the March range (95 to 105), entered before the correction.
  const before = await call("POST", `${L}/qc/results`, { control_lot_id: lotA, result_value: 107, result_date: (await call("GET", `${L}/qc/rule-settings`, undefined, T)).body.today, instrument: "Analyzer A" }, T);
  check("3. 107 on the March range is flagged MFR-range", before.body.violations?.some((v) => v.rule_code === "MFR-range"), JSON.stringify(before.body.violations));
  await page.reload({ waitUntil: "networkidle" });
  await page.getByTestId("qc-chart-value-sheet").waitFor({ timeout: 15000 });
  check("2. the chart shows the value sheet beside the manufacturer mean and range", (await page.getByTestId("qc-chart-value-sheet").innerText()) === `Value sheet: ${MARCH}`);
  await page.getByTestId("qc-lot").click();
  const items = await page.getByRole("option").allInnerTexts();
  check("2. the lot list shows each lot's value sheet", items.length >= 1 && items.every((t) => t.includes("Value sheet:")) && items.some((t) => t.includes(MARCH)), JSON.stringify(items));
  await page.keyboard.press("Escape");
  await shot(page, "qcvs-lot-before-light-1280", lotCard(page));

  // 4. The correction.
  await page.getByTestId("qc-correct-values").click();
  const dlg = page.getByTestId("qc-correct-dialog");
  await page.getByTestId("qc-correct-effect").waitFor({ timeout: 15000 });
  check("4. the correction screen says what it changes, in one sentence", (await page.getByTestId("qc-correct-effect").innerText()) === "Runs entered after this correction are judged on the new values; runs already stored keep their flags and verdicts.");
  const others = await page.getByTestId("qc-correct-other-lots").innerText();
  check("4. it offers the second analyzer's lot (same lot number and level)", others.includes("Glucose (Analyzer B)") && others.includes(`Value sheet: ${MARCH}`), others);
  check("4. Save waits for the value sheet and a reason", await page.getByTestId("qc-correct-save").isDisabled());
  await page.locator("#corr-sd").fill("3");
  await page.locator("#corr-low").fill("92");
  await page.locator("#corr-high").fill("108");
  await page.getByTestId("qc-correct-value-sheet").fill(JUNE);
  await page.getByTestId("qc-correct-reason").fill(REASON);
  await page.getByTestId(`qc-correct-apply-${lotB}`).check();
  check("4. the button says both lots", (await page.getByTestId("qc-correct-save").innerText()) === "Correct 2 lots");
  await shot(page, "qcvs-correct-light-1280", dlg);
  await page.getByTestId("qc-correct-save").click();
  await dlg.waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
  await page.getByText("Corrected lot GL-4471 and 1 other lot").first().waitFor({ timeout: 10000 }).catch(() => {});
  check("4. the toast names both lots", await page.getByText("Corrected lot GL-4471 and 1 other lot").first().isVisible().catch(() => false));
  {
    const d2 = db();
    const vals = d2.prepare("SELECT id, mfr_sd, mfr_range_low, mfr_range_high, mfr_value_source FROM qc_control_lots WHERE id IN (?, ?) ORDER BY id").all(lotA, lotB);
    const aud = d2.prepare("SELECT entity_id, after_json FROM audit_log WHERE entity_type = 'qc_control_lot.manufacturer_values' AND entity_id IN (?, ?)").all(String(lotA), String(lotB));
    d2.close();
    check("4. both lots hold the June values", vals.length === 2 && vals.every((v) => v.mfr_sd === 3 && v.mfr_range_low === 92 && v.mfr_range_high === 108 && v.mfr_value_source === JUNE), JSON.stringify(vals));
    check("4. one audit row per lot, with the reason", aud.length === 2 && aud.every((a) => JSON.parse(a.after_json).reason === REASON), JSON.stringify(aud.map((a) => a.entity_id)));
  }
  // 5. What it shows and what it changes.
  await page.locator(`[data-testid="qc-lot-value-sheet"]:has-text("${JUNE}")`).waitFor({ timeout: 10000 }).catch(() => {});
  check("5. the lot detail shows the June sheet and range", (await page.getByTestId("qc-lot-value-sheet").innerText()).includes(`Value sheet: ${JUNE}`) && (await lotCard(page).innerText()).includes("Mfr range: 92 to 108"));
  check("5. the chart shows it beside the manufacturer mean and range", (await page.getByTestId("qc-chart-value-sheet").innerText()) === `Value sheet: ${JUNE}` && /range 92(\.0)? to 108/.test(await chartCard(page).innerText()));
  await page.locator("#qc-value").fill("107");
  await page.locator("#qc-instrument").fill("Analyzer A").catch(() => {});
  await page.getByRole("button", { name: "Submit result" }).click();
  await page.getByText("No Westgard rules fired").first().waitFor({ timeout: 15000 }).catch(() => {});
  check("5. a run typed after the correction is judged on the new range: 107 passes", await page.getByText("No Westgard rules fired").first().isVisible().catch(() => false));
  const runs = (await call("GET", `${L}/qc/results?control_lot_id=${lotA}&limit=20`, undefined, T)).body.results || [];
  check("5. the run stored before keeps its MFR-range flag", runs.length === 2 && runs.filter((r) => r.violations.some((v) => v.rule_code === "MFR-range")).length === 1 && runs.find((r) => r.id === before.body.result_id)?.violations?.some((v) => v.rule_code === "MFR-range"), JSON.stringify(runs.map((r) => [r.id, r.violations.map((v) => v.rule_code)])));
  // The toasts sit over the chart footer; let them close before the pictures.
  await page.getByText("No Westgard rules fired").first().waitFor({ state: "hidden", timeout: 15000 }).catch(() => {});
  await shot(page, "qcvs-lot-after-light-1280", lotCard(page));
  await shot(page, "qcvs-chart-after-light-1280", chartCard(page));
  await ctx.close();
}

// 6. Dark at 1280 and light at phone width.
for (const [scheme, width] of [["dark", 1280], ["light", 390]]) {
  const { ctx, page } = await open(scheme, width, 900);
  await page.getByTestId("qc-lot-value-sheet").waitFor({ timeout: 30000 });
  check(`6. ${scheme} ${width}: the lot reads its value sheet`, (await page.getByTestId("qc-lot-value-sheet").innerText()).includes(JUNE));
  check(`6. ${scheme} ${width}: no sideways scroll on the page`, await noSideScroll(page));
  await shot(page, `qcvs-lot-${scheme}-${width}`, lotCard(page));
  await chartCard(page).scrollIntoViewIfNeeded();
  await shot(page, `qcvs-chart-${scheme}-${width}`, chartCard(page));
  await page.getByTestId("qc-correct-values").click();
  await page.getByTestId("qc-correct-effect").waitFor({ timeout: 15000 });
  const box = await page.getByTestId("qc-correct-dialog").boundingBox();
  check(`6. ${scheme} ${width}: the correction screen fits the width`, !!box && box.x >= 0 && box.x + box.width <= width + 1, JSON.stringify(box));
  const save = page.getByTestId("qc-correct-save");
  await save.scrollIntoViewIfNeeded();
  check(`6. ${scheme} ${width}: its Save button can be reached`, await save.isVisible());
  await shot(page, `qcvs-correct-${scheme}-${width}`, page.getByTestId("qc-correct-dialog"));
  await page.keyboard.press("Escape");
  if (width === 390) {
    await page.getByText("+ Add control lot").click();
    const add = page.getByRole("button", { name: "Add control lot", exact: true });
    await page.getByTestId("qc-new-value-sheet").scrollIntoViewIfNeeded();
    await add.scrollIntoViewIfNeeded();
    check("6. phone: Add control lot's value sheet and Add button can be reached", await page.getByTestId("qc-new-value-sheet").isVisible() && await add.isVisible());
    await shot(page, "qcvs-add-lot-light-390", page.getByRole("dialog"));
  }
  await ctx.close();
}
await browser.close();
console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
