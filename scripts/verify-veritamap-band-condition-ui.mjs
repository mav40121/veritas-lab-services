// scripts/verify-veritamap-band-condition-ui.mjs
//
// Browser receipt for a band's collection condition (Michael 2026-12-22, Q115 = 1; Heywood: AM and PM cortisol, female
// hormone ranges by phase; shared/veritamapCondition.ts). LOCAL production build + scratch DB only (a made-up account, lab,
// map and values). Drives the real map page:
//   1. Cortisol with an AM band: "+ Add band" with Condition "PM" (from the suggestions) -> a PM band beside the AM band
//   2. on the PM band the reference range typed in autosaves to the PM band only; the AM band keeps its own
//   3. switching back to AM shows AM's values
//   4. the Excel export has a Collection Condition column with Cortisol's AM and PM rows
//   5. light, dark and 390 px; no horizontal page scroll; no page errors
// Run: PW_BASE=http://localhost:5338 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-veritamap-band-condition-ui.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const ExcelJS = require("exceljs");
const BASE = process.env.PW_BASE || "http://localhost:5338", ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, path, body, token) => { const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, r, body: await r.clone().json().catch(() => ({})) }; };
const scratch = (fn) => { const d = new Database(process.env.SCRATCH_DB); try { return fn(d); } finally { d.close(); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const email = `condition-ui-${Date.now()}@example.com`;
const reg = await call("POST", "/api/auth/register", { email, password: ["Zq", "cond", "7x!"].join("-"), name: "Made Up Owner", hipaa_acknowledged: true });
const token = reg.body?.token, user = reg.body?.user, uid = user?.id;
const lab = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Condition Check Lab", plan: "hospital" })).body?.labId;
scratch((d) => { d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?").run(uid); d.prepare("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?").run(lab); });
const L = `/api/labs/${lab}/veritamap`;
const map = (await call("POST", `${L}/maps`, { name: "Check Chemistry" }, token)).body;
const inst = (await call("POST", `${L}/maps/${map.id}/instruments`, { instrument_name: "Made Up Analyzer", role: "Primary", category: "Chemistry" }, token)).body;
await call("PUT", `${L}/maps/${map.id}/instruments/${inst.id}/tests`, { tests: [{ analyte: "Cortisol", specialty: "Endocrinology", complexity: "MODERATE", active: 1 }] }, token);
await call("PUT", `${L}/maps/${map.id}/analyte-values/Cortisol`, { age_min_days: 0, age_max_days: 999999, sex: "A", specimen_type: "", condition_label: "AM", ref_range_low: "6.2", ref_range_high: "19.4", units: "ug/dL" }, token);
check("0. a made-up lab with Cortisol and an AM band", !!lab && !!map?.id && !!inst?.id);

const browser = await chromium.launch();
const errors = [];
const signedIn = async (scheme, width) => {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e.message || e).slice(0, 160)));
  await page.goto(`${BASE}/`);
  await page.evaluate(([t, u, l, dark]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify({ ...u, hasCompletedOnboarding: true, onboardingSeen: true })); localStorage.setItem("veritas_active_lab_id", String(l)); if (dark) localStorage.setItem("theme", "dark"); }, [token, user, lab, scheme === "dark"]);
  return { ctx, page };
};
const openCortisol = async (page) => {
  await page.goto(`${BASE}/labs/${lab}/veritamap-app/${map.id}`, { waitUntil: "domcontentloaded" });
  await page.locator("tbody tr").filter({ hasText: "Cortisol" }).first().getByTitle("Enter reference range, critical values, AMR").click();
  await page.getByText("Lab-Established Values for Cortisol").waitFor({ timeout: 20000 });
};
const noScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

{
  const { ctx, page } = await signedIn("light", 1280);
  await openCortisol(page);
  await page.getByText(/\+ Add band/).first().click();
  await page.getByPlaceholder("blank = no limit").fill("");
  const cond = page.getByTestId("new-band-condition");
  check("1a. the band form has Condition with suggestions", (await cond.count()) === 1 && (await page.locator(`datalist[id="condition-suggestions-Cortisol"] option[value="PM"]`).count()) === 1);
  await cond.fill("PM");
  await page.screenshot({ path: `${OUT}/band-condition-form-light.png` });
  await page.getByRole("button", { name: "Add band", exact: true }).click();
  const pmChip = page.getByRole("button", { name: /PM/ }).first();
  await pmChip.waitFor({ timeout: 15000 });
  check("1b. a PM band appears beside the AM band", (await page.getByRole("button", { name: /, AM/ }).count()) >= 1 && (await page.getByRole("button", { name: /, PM/ }).count()) >= 1);
  await page.getByPlaceholder("e.g. 136").first().fill("2.3");
  await page.getByPlaceholder("e.g. 145").first().fill("11.9");
  await sleep(4000); // autosave debounce is 1.5 s
  const rows = scratch((d) => d.prepare("SELECT condition_label, ref_range_low, ref_range_high FROM veritamap_analyte_values WHERE map_id = ? AND analyte = 'Cortisol' ORDER BY condition_label").all(map.id));
  const am = rows.find((r) => r.condition_label === "AM"), pm = rows.find((r) => r.condition_label === "PM");
  check("2. the PM range autosaved to the PM band only; AM keeps its own", pm?.ref_range_low === "2.3" && pm?.ref_range_high === "11.9" && am?.ref_range_low === "6.2", JSON.stringify(rows));
  await page.screenshot({ path: `${OUT}/band-condition-pm-light.png` });
  await page.getByRole("button", { name: /, AM/ }).first().click();
  await sleep(600);
  const shown = await page.getByPlaceholder("e.g. 136").first().inputValue();
  check("3. switching back to AM shows AM's values", shown === "6.2", shown);
  check("5a. no horizontal page scroll at 1280", await noScroll(page));
  await ctx.close();
}

{
  const xl = await call("POST", `${L}/maps/${map.id}/excel`, {}, token);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await xl.r.arrayBuffer()));
  let head = [];
  const out = [];
  for (const ws of wb.worksheets) {
    ws.eachRow((row) => {
      const v = Array.from(row.values, (x) => (x && typeof x === "object" && "richText" in x ? x.richText.map((y) => y.text).join("") : String(x ?? "")));
      if (!head.length) { if (v.includes("Collection Condition")) head = v; return; }
      out.push(Object.fromEntries(head.map((h, i) => [h, v[i]])));
    });
    if (head.length) break;
  }
  const co = out.filter((r) => r.Analyte === "Cortisol");
  check("4. the export has Collection Condition with Cortisol's AM and PM rows",
    co.length === 2 && co.find((r) => r["Collection Condition"] === "AM")?.["Reference Range Low"] === "6.2" && co.find((r) => r["Collection Condition"] === "PM")?.["Reference Range Low"] === "2.3",
    JSON.stringify(co.map((r) => [r["Collection Condition"], r["Reference Range Low"]])));
}

{
  const { ctx, page } = await signedIn("dark", 1280);
  await openCortisol(page);
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.getByRole("button", { name: /, PM/ }).first().waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${OUT}/band-condition-dark.png` });
  check("5b. dark mode shows the AM and PM bands", await page.evaluate(() => document.documentElement.classList.contains("dark")));
  await ctx.close();
}
{
  const { ctx, page } = await signedIn("light", 390);
  await openCortisol(page);
  await page.getByRole("button", { name: /, PM/ }).first().waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${OUT}/band-condition-390.png` });
  check("5c. no horizontal page scroll at 390 px", await noScroll(page));
  await ctx.close();
}
check("5d. no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
