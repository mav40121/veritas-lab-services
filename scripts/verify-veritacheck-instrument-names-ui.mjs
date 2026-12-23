// scripts/verify-veritacheck-instrument-names-ui.mjs
// Gate 3 receipt for the duplicate analyzer column (2026-12-23, Lifepoint, seen live by Michael): a Calibration Verification +
// Correlation study with two "Abbott Alinity c" analyzers (different serial numbers, no nicknames) showed two columns both headed
// "Abbott Alinity c", and typing 119 and 131 in the first column showed 119 and 131 in the second. The grid keys every value by
// its column's name, so both columns were one set of values. Run against a LOCAL production build on a scratch database with
// made-up values (it registers an owner, provisions a lab and writes to SCRATCH_DB, so it refuses any other host):
//   PW_BASE=http://localhost:5351 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-veritacheck-instrument-names-ui.mjs
// In a real browser:
//   1. pick both analyzers: two headers, each with its own serial number;
//   2. type a different value in each column: each column keeps its own (on main the second column showed the first's);
//   3. Save Draft: the study stores two names, each analyzer's values under its own key, and both analyzer links;
//   4. Edit: the same headers and values come back, each column linked to its analyzer;
//   5. picking the analyzer another column already has is refused; typing another column's name is refused and reverted;
//   6. dark mode and phone width, no page errors.
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5351", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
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
const shot = (page, name, full = false) => page.screenshot({ path: path.join(OUT, `vc-names-${name}.png`), fullPage: full, animations: "disabled" });

// ── A made-up lab with one map holding two analyzers of one model, serial numbers only ─────────────────────────────────
const email = `vc-names-ui-${Date.now()}@example.test`;
const reg = await call("POST", "/api/auth/register", { email, password: ["Names", "ui", "77!"].join("-"), name: "Made Up Director", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up Names Lab", plan: "hospital" })).labId;
const now = new Date().toISOString();
const SN1 = "MU-AC10001", SN2 = "MU-AC10002", MODEL = "Abbott Alinity c";
const ids = scratch((d) => {
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email = ?").run(email);
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, clia_number = '99D9999995' WHERE id = ?").run(labId);
  const mapId = Number(d.prepare("INSERT INTO veritamap_maps (user_id, lab_id, name, instruments, created_at, updated_at) VALUES (?, ?, 'Core lab', '[]', ?, ?)").run(reg.user.id, labId, now, now).lastInsertRowid);
  const add = (sn) => Number(d.prepare("INSERT INTO veritamap_instruments (map_id, instrument_name, role, category, serial_number, nickname, created_at) VALUES (?, ?, 'Primary', 'Chemistry', ?, NULL, ?)").run(mapId, MODEL, sn, now).lastInsertRowid);
  return { mapId, a: add(SN1), b: add(SN2) };
});

const browser = await chromium.launch();
const pageErrors = [];
const open = async (opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 950 }, colorScheme: opts.colorScheme || "light", ...(opts.mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  await page.goto(`${BASE}/`);
  await page.evaluate(([tk, u]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); }, [reg.token, reg.user]);
  return page;
};
// main's build has no test id on the picker, so a bite run finds the two pickers by what they show.
const picker = async (page, idx) => {
  const t = page.getByTestId(`select-lab-instrument-${idx}`);
  if (await t.count()) return t;
  return page.locator("button[role=combobox]").filter({ hasText: /Or enter manually|Select instrument|Abbott/ }).nth(idx);
};
const pick = async (page, idx, sn) => {
  await (await picker(page, idx)).click();
  await page.getByRole("option", { name: new RegExp(`S/N ${sn}`) }).click();
  await page.waitForTimeout(300);
};
const dataTab = async (page) => { await page.getByRole("tab", { name: "Data Entry" }).click(); await page.waitForTimeout(300); };
const setupTab = async (page) => { await page.getByRole("tab", { name: "Setup" }).click(); await page.waitForTimeout(300); };
const headers = async (page) => page.locator("table thead th").allInnerTexts();
const cell = (page, row, col) => page.getByTestId(`input-dp-value-${row}-${col}`);
const toastText = async (page) => (await page.locator("[data-state=open][role=status], li[role=status], [data-radix-toast-announce-exclude]").allInnerTexts().catch(() => [])).join(" | ");
const section = async (name, fn) => { try { await fn(); } catch (e) { check(`${name}: ran to the end`, false, String(e?.message || e).split("\n")[0]); } };

const NAME = "Made-up Creatinine names";
const page = await open();
let studyId = null;
await section("new study", async () => {
  await page.goto(`${BASE}/labs/${labId}/study/new`, { waitUntil: "networkidle" });
  await page.getByTestId("input-test-name").fill(NAME);
  await page.getByTestId("select-study-type").click();
  await page.getByRole("option", { name: /^Calibration Verification (\/ Linearity )?\+ Correlation/ }).click();
  await page.waitForTimeout(300);
  await pick(page, 0, SN1);
  await pick(page, 1, SN2);
  await shot(page, "1-setup-two-analyzers");
  await dataTab(page);
  const h = (await headers(page)).join(" || ");
  check("1. two headers, each with its own serial number", h.includes(`S/N ${SN1}`) && h.includes(`S/N ${SN2}`), h);
  const rows = [[120, 119, 121], [130, 131, 129], [140, 140, 141]];
  for (let i = 0; i < rows.length; i++) {
    await page.getByTestId(`input-dp-expected-${i}`).fill(String(rows[i][0]));
    await cell(page, i, 1).fill(String(rows[i][1]));
  }
  await page.keyboard.press("Tab");
  await page.waitForTimeout(200);
  const col2Before = await cell(page, 0, 2).inputValue();
  check("2. typing in the first column leaves the second column empty (main showed 119 there)", col2Before === "", `second column L1 reads "${col2Before}"`);
  for (let i = 0; i < rows.length; i++) await cell(page, i, 2).fill(String(rows[i][2]));
  await page.keyboard.press("Tab");
  await page.waitForTimeout(200);
  const c1 = [await cell(page, 0, 1).inputValue(), await cell(page, 1, 1).inputValue()];
  const c2 = [await cell(page, 0, 2).inputValue(), await cell(page, 1, 2).inputValue()];
  check("2. each column keeps its own values", c1.join(",") === "119,131" && c2.join(",") === "121,129", `first ${c1} second ${c2}`);
  await shot(page, "2-data-entry-distinct-columns");
  await page.getByTestId("button-save-draft").click();
  await page.waitForURL(/dashboard/, { timeout: 30000 });
  const row = scratch((d) => d.prepare("SELECT * FROM studies WHERE test_name = ? ORDER BY id DESC LIMIT 1").get(NAME));
  studyId = row?.id ?? null;
  const names = JSON.parse(row?.instruments || "[]");
  const dp = JSON.parse(row?.data_points || "[]");
  const meta = JSON.parse(row?.instrument_meta || "{}");
  check("3. Save Draft stores two different names", names.length === 2 && names[0] !== names[1], JSON.stringify(names));
  check("3. ...each analyzer's values under its own key", dp[0]?.instrumentValues?.[names[0]] === 119 && dp[0]?.instrumentValues?.[names[1]] === 121 && dp[1]?.instrumentValues?.[names[1]] === 129, JSON.stringify(dp[0]?.instrumentValues));
  check("3. ...and both analyzer links", meta["0"]?.instrument_id === ids.a && meta["1"]?.instrument_id === ids.b, JSON.stringify(meta));
});

await section("edit", async () => {
  if (!studyId) throw new Error("no saved study");
  await page.goto(`${BASE}/labs/${labId}/study/${studyId}/edit`, { waitUntil: "networkidle" });
  await page.getByTestId("input-test-name").waitFor({ timeout: 15000 });
  await page.waitForTimeout(600);
  const linked = await page.getByText(/^Linked to VeritaMap/).count();
  check("4. Edit: both columns come back linked to their analyzers", linked >= 2, `linked ${linked}`);
  await shot(page, "3-edit-setup-linked");
  // 5a. the analyzer column 1 already has, picked for column 2: refused.
  await pick(page, 1, SN1);
  const t1 = await toastText(page);
  await dataTab(page);
  const h = (await headers(page)).join(" || ");
  check("5a. picking the analyzer the other column has is refused; both serials stay", h.includes(`S/N ${SN1}`) && h.includes(`S/N ${SN2}`), `${h} | toast: ${t1}`);
  check("4. Edit: each column's values come back as saved", (await cell(page, 0, 1).inputValue()) === "119" && (await cell(page, 0, 2).inputValue()) === "121");
  await shot(page, "4-edit-data-entry");
  // 5b. column 2 typed by hand as column 1's name: refused and reverted.
  await setupTab(page);
  await (await picker(page, 1)).click();
  await page.getByRole("option", { name: "Or enter manually..." }).click();
  await page.waitForTimeout(300);
  const box = page.getByTestId("input-instrument-name-1");
  await box.fill(`${MODEL} (S/N ${SN1})`);
  await box.press("Tab");
  await page.waitForTimeout(400);
  const after = await box.inputValue();
  check("5b. typing the other column's name is refused and goes back", after !== `${MODEL} (S/N ${SN1})`, `box reads "${after}"`);
  await shot(page, "5-typed-duplicate-refused");
});

await section("dark and phone", async () => {
  const dark = await open({ colorScheme: "dark" });
  await dark.goto(`${BASE}/labs/${labId}/study/${studyId}/edit`, { waitUntil: "networkidle" });
  await dark.waitForTimeout(600);
  await dataTab(dark);
  await shot(dark, "6-dark-data-entry");
  const dh = (await headers(dark)).join(" || ");
  check("6. dark mode: both headers show their serials", dh.includes(`S/N ${SN1}`) && dh.includes(`S/N ${SN2}`), dh);
  const phone = await open({ viewport: { width: 390, height: 844 }, mobile: true });
  await phone.goto(`${BASE}/labs/${labId}/study/${studyId}/edit`, { waitUntil: "networkidle" });
  await phone.waitForTimeout(600);
  await dataTab(phone);
  await shot(phone, "7-phone-data-entry", true);
  const ph = (await headers(phone)).join(" || ");
  check("6. 390 px: both headers show their serials", ph.includes(`S/N ${SN1}`) && ph.includes(`S/N ${SN2}`), ph);
});

check("6. no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
