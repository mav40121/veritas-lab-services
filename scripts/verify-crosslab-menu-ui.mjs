// scripts/verify-crosslab-menu-ui.mjs
//
// Browser receipt for the test menu and missing verification studies across a system's labs (B23, 2026-12-03;
// server/crossLabMenu.ts, client/src/pages/SystemTestMenuPage.tsx, the two buttons on ReadinessDashboardPage.tsx). On a local
// server with a scratch DB: a made-up system of three labs with a group, its admin on a free account with no membership of
// their own, a made-up member of two of the labs, and another system's lab that must never show.
//   U1. the roll-up offers Test menu and Missing studies to the system's admin; Test menu lists every lab's tests by analyzer
//   U2. the group and test filters cut the list and the counts by test; the screen's rows are the server's
//   U3. Excel downloads what the screen shows, named for the system
//   U4. Missing studies: each lab's missing, overdue and to review, the analyzer filter, and its Excel
//   U5. a row opens that lab's own Coverage page
//   U6. a member who isn't the system's owner or admin has no buttons, and the address refuses them
//   U7. dark mode and phone width: readable, no sideways scroll of the page
// Run: PW_BASE=http://localhost:5263 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-crosslab-menu-ui.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const ExcelJS = require("exceljs");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail && !cond ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, path, body, token) => {
  const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); db.pragma("foreign_keys = OFF"); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid; } finally { db.close(); } };
const insert = (table, values) => {
  const db = new Database(process.env.SCRATCH_DB); db.pragma("foreign_keys = OFF");
  try {
    const row = { ...values };
    for (const c of db.prepare(`PRAGMA table_info(${table})`).all()) if (c.notnull && c.dflt_value == null && !(c.name in row) && c.name !== "id") row[c.name] = /_at$|date/i.test(c.name) ? "2026-11-10T00:00:00Z" : /count|_id$|is_|mean|sd$|clia_allowable|value/i.test(c.name) ? 0 : "made-up";
    const keys = Object.keys(row);
    return Number(db.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map((k) => "@" + k).join(",")})`).run(row).lastInsertRowid);
  } finally { db.close(); }
};
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const pw = ["Cross", "Lab", "77!"].join("-");
const stamp = Date.now();
const register = async (tag, name, plan = "free") => {
  const email = `xlab-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = ? WHERE email = ?", plan, email);
  return { email, token: r.body.token, id: sql("SELECT id FROM users WHERE email = ?", email).id };
};
let seq = 0;
const labFor = async (owner, name) => {
  const clia = `22D${String((stamp + seq++) % 10000000).padStart(7, "0")}`;
  const id = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: name, plan: "hospital" })).body.labId;
  sql("UPDATE labs SET has_completed_onboarding = 1, lab_name = ?, clia_number = ? WHERE id = ?", name, clia, id);
  return id;
};

// Made-up people and labs on the scratch DB only
const owner = await register("owner", "Avery Owner", "hospital"), leader = await register("leader", "Morgan Leader"), tech = await register("tech", "Casey Tech", "hospital"), owner2 = await register("owner2", "Robin Other", "hospital");
const A = await labFor(owner, "Alder Creek Lab"), B = await labFor(owner, "Birch Point Lab"), C = await labFor(owner, "Cedar Hill Lab"), F = await labFor(owner2, "Faraway Lab");
const ORG = Number(insert("organizations", { name: "Prairie Regional System", billing_owner_user_id: owner.id, plan: "enterprise" }));
const ORG2 = Number(insert("organizations", { name: "Faraway Health", billing_owner_user_id: owner2.id, plan: "enterprise" }));
for (const l of [A, B, C]) sql("UPDATE labs SET organization_id = ? WHERE id = ?", ORG, l);
sql("UPDATE labs SET organization_id = ? WHERE id = ?", ORG2, F);
insert("organization_members", { organization_id: ORG, user_id: leader.id, org_role: "org_admin", status: "active" });
for (const l of [A, B]) sql("INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', '{}', 'active', 0, datetime('now'), datetime('now'), datetime('now'))", l, tech.id);
// A fresh lab may come with a sample map; each lab gets only the made-up menu below.
for (const l of [A, B, C, F]) { sql("DELETE FROM veritamap_instrument_tests WHERE map_id IN (SELECT id FROM veritamap_maps WHERE lab_id = ?)", l); sql("DELETE FROM veritamap_instruments WHERE map_id IN (SELECT id FROM veritamap_maps WHERE lab_id = ?)", l); sql("DELETE FROM veritamap_maps WHERE lab_id = ?", l); sql("DELETE FROM studies WHERE lab_id = ?", l); }
const map = (lab, instruments, studies = []) => {
  const m = insert("veritamap_maps", { user_id: owner.id, lab_id: lab, name: "Main" });
  for (const [name, nick, tests] of instruments) {
    const i = insert("veritamap_instruments", { map_id: m, instrument_name: name, nickname: nick, role: "Primary", category: "Chemistry" });
    for (const [analyte, specialty, complexity] of tests) insert("veritamap_instrument_tests", { map_id: m, instrument_id: i, analyte, specialty, complexity, active: 1 });
  }
  for (const [name, inst, n, status, state] of studies) insert("studies", { user_id: owner.id, lab_id: lab, test_name: name, instrument: inst, study_type: "cal_ver", status, lifecycle_state: state, date: day(n), finalized_at: day(n), data_points: "[]", instruments: "[]" });
};
const chem = (a) => [a, "General Chemistry", "MODERATE"];
map(A, [["Alphamatic 500", "Ann", [chem("Sodium"), chem("Potassium"), chem("Chloride"), chem("Glucose")]], ["Betatron 9", "Ben", [chem("Sodium"), chem("Potassium")]]],
  [["Sodium", "Alphamatic 500 Ann", -260, "pass", "finalized"], ["Potassium", "Alphamatic 500 Ann", -20, "pass", "finalized"], ["Potassium", "Betatron 9 Ben", -20, "pass", "finalized"], ["Chloride", "Alphamatic 500 Ann", -30, "pass", "finalized"], ["Glucose", "Alphamatic 500 Ann", -10, "fail", "finalized"]]);
map(B, [["Alphamatic 500", "Cy", [chem("Sodium"), chem("Calcium"), ["Magnesium", "General Chemistry", "WAIVED"]]]], [["Sodium", "Alphamatic 500 Cy", -5, "pass", "draft"], ["Calcium", "Alphamatic 500 Cy", -40, "pass", "finalized"]]);
map(C, [["Gamma Immuno", "Gil", [chem("Sodium"), ["TSH", "Endocrinology", "HIGH"]]]]);
map(F, [["Faraway 9000", "", [chem("Zebra Analyte")]]]);
const G = Number(insert("rollup_groups", { name: "North region", kind: "region", organization_id: ORG, created_by_user_id: leader.id }));
insert("rollup_group_labs", { group_id: G, lab_id: A }); insert("rollup_group_labs", { group_id: G, lab_id: C });

const browser = await chromium.launch();
const openAs = async (who, path, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1440, height: 950 }, colorScheme: opts.colorScheme || "light", acceptDownloads: true });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => check("no page error", false, String(e)));
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, who.token]);
  await page.evaluate(([t, u, l]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u.user || u)); if (l) localStorage.setItem("veritas_active_lab_id", String(l)); }, [who.token, me, opts.lab ?? A]);
  await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
  return page;
};
const tid = (id) => `[data-testid="${id}"]`;
const texts = async (page, id) => (await page.locator(`${tid(id)} tr`).allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
const api = async (who, path) => (await call("GET", path, undefined, who.token)).body;
const settle = (page, part) => page.waitForResponse((r) => r.url().includes(part) && r.status() === 200, { timeout: 20000 });
const readXlsx = async (path) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(path); return wb; };
const sheetRows = (ws) => { const out = []; ws.eachRow((r, n) => { if (n > 1) out.push(r.values.slice(1)); }); return out; };

// U1
let page = await openAs(leader, `/labs/${A}/readiness?org=${ORG}`);
await page.waitForSelector(tid("crosslab-menu-link"), { timeout: 30000 });
check("U1. the system's admin sees Test menu and Missing studies beside Open findings", (await page.locator(tid("crosslab-missing-link")).count()) === 1 && (await page.locator(tid("open-findings-link")).count()) === 1);
await page.click(tid("crosslab-menu-link"));
await page.waitForSelector(tid("crosslab-menu-rows"));
await page.waitForFunction(() => document.querySelectorAll('[data-testid="crosslab-menu-rows"] tr').length > 1);
const all = await api(leader, `/api/readiness/rollup/test-menu?organizationId=${ORG}`);
let r = await texts(page, "crosslab-menu-rows");
check("U1. every active test on every analyzer of the three labs (11 rows), and nothing of the other system", r.length === 11 && all.rows.length === 11 && !r.some((t) => /Zebra|Faraway/.test(t)), r.join(" || "));
check("U1. a row is lab, CLIA, group, analyzer, test, specialty and complexity", r.some((t) => /^Alder Creek Lab 22D\d{7} North region Betatron 9 \(Ben\) Potassium General Chemistry MODERATE$/.test(t)), r.join(" || "));
const bt = await texts(page, "crosslab-by-test");
check("U1. by test: Sodium in 3 labs on 4 analyzers, Alphamatic 500 in 2 labs", /^Sodium 3 4 Alphamatic 500 \(2 labs\), Betatron 9 \(1 lab\), Gamma Immuno \(1 lab\)$/.test(bt[0] || ""), bt.join(" || "));
// U2
await Promise.all([settle(page, "group="), page.selectOption(tid("crosslab-group"), String(G))]);
await Promise.all([settle(page, "test=sod"), page.fill(tid("crosslab-test"), "sod")]);
await page.waitForFunction(() => document.querySelectorAll('[data-testid="crosslab-menu-rows"] tr').length === 3);
r = await texts(page, "crosslab-menu-rows");
check("U2. North region and test 'sod': Sodium on Alder Creek's two analyzers and Cedar Hill's one", r.length === 3 && r.every((t) => /Sodium/.test(t)) && !r.some((t) => /Birch/.test(t)), r.join(" || "));
const sum = (await page.locator(tid("crosslab-menu-summary")).innerText()).replace(/\s+/g, " ");
check("U2. the summary follows the filters", /^1 test on 3 analyzers in 2 labs for these filters\.$/.test(sum), sum);
await page.screenshot({ path: `${OUT}/b23-1-menu-filtered-light.png`, fullPage: true });
// U3
const [dl] = await Promise.all([page.waitForEvent("download"), page.click(tid("crosslab-xlsx"))]);
const menuFile = `${OUT}/${dl.suggestedFilename()}`;
await dl.saveAs(menuFile);
const mwb = await readXlsx(menuFile);
const mRows = sheetRows(mwb.getWorksheet("Test menu"));
check("U3. Excel named for the system, About first, the screen's three rows", /^VeritaMap_Test_Menu_Across_Laboratories_Prairie_Regional_System_\d{4}-\d{2}-\d{2}\.xlsx$/.test(dl.suggestedFilename()) && mwb.worksheets[0].name === "About" && mRows.length === 3 && mRows.every((x) => x[4] === "Sodium"), `${dl.suggestedFilename()} ${JSON.stringify(mRows)}`);
// U4
await Promise.all([settle(page, "verification-gaps"), page.click(tid("crosslab-tab-missing"))]);
await page.waitForSelector(tid("crosslab-gap-rows"));
await page.fill(tid("crosslab-test"), "");
await page.selectOption(tid("crosslab-group"), "all");
await page.waitForFunction(() => document.querySelectorAll('[data-testid="crosslab-gap-rows"] tr').length >= 7);
const gAll = await api(leader, `/api/readiness/rollup/verification-gaps?organizationId=${ORG}`);
r = await texts(page, "crosslab-gap-rows");
check("U4. every lab's missing, overdue and to review, as the server counts them", r.length === gAll.rows.length && gAll.totals.overdue === 1 && gAll.totals.review >= 1, `${r.length} vs ${gAll.rows.length} ${JSON.stringify(gAll.totals)}`);
const tiles = async () => ["missing", "overdue", "review"].map(async (k) => (await page.locator(tid(`crosslab-gaps-${k}`)).innerText()).split("\n")[0]);
const tv = await Promise.all(await tiles());
check("U4. the tiles are the totals", tv.join(",") === [gAll.totals.missing, gAll.totals.overdue, gAll.totals.review].join(","), tv.join(","));
check("U4. Alder Creek's Sodium is overdue on Ann, Birch Point's isn't signed, Cedar Hill has nothing on file",
  r.some((t) => /^Alder Creek Lab Alphamatic 500 \(Ann\) Sodium Calibration verification \/ linearity Overdue Was due \d{4}-\d{2}-\d{2}$/.test(t)) && r.some((t) => /Birch Point Lab .*Sodium .*Missing The latest study is not signed/.test(t)) && r.some((t) => /Cedar Hill Lab Gamma Immuno \(Gil\) TSH .*Missing No study on file/.test(t)), r.join(" || "));
await Promise.all([settle(page, "analyzer=Alpha"), page.fill(tid("crosslab-analyzer"), "Alpha")]);
await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="crosslab-gap-rows"] tr')].every((tr) => /Alpha/.test(tr.textContent || "")));
r = await texts(page, "crosslab-gap-rows");
check("U4. analyzer 'Alpha': only rows on an Alphamatic, in Alder Creek and Birch Point", r.length > 0 && r.every((t) => /Alphamatic/.test(t)) && !r.some((t) => /Cedar/.test(t)), r.join(" || "));
await page.screenshot({ path: `${OUT}/b23-2-missing-filtered-light.png`, fullPage: true });
const [dl2] = await Promise.all([page.waitForEvent("download"), page.click(tid("crosslab-xlsx"))]);
const gapsFile = `${OUT}/${dl2.suggestedFilename()}`;
await dl2.saveAs(gapsFile);
const gwb = await readXlsx(gapsFile);
const gRows = sheetRows(gwb.getWorksheet("Missing and overdue"));
check("U4. its Excel holds the same rows, with the analyzer filter written on About", /^VeritaCheck_Missing_Studies_Across_Laboratories_Prairie_Regional_System_/.test(dl2.suggestedFilename()) && gRows.length === r.length && /Analyzer name contains "Alpha"/.test(String(gwb.getWorksheet("About").getCell("A6").value)), `${gRows.length} vs ${r.length}`);
// U5
await page.locator(`${tid("crosslab-gap-rows")} tr a`, { hasText: "Birch Point Lab" }).first().click();
await page.waitForURL(`**/labs/${B}/veritacheck/coverage`, { timeout: 20000 });
check("U5. a row opens that lab's own Coverage page", page.url().endsWith(`/labs/${B}/veritacheck/coverage`), page.url());
await page.close();
// U6
page = await openAs(tech, `/labs/${A}/readiness`);
await page.waitForSelector("table tbody tr", { timeout: 30000 });
check("U6. a member who isn't a leader: no Test menu or Missing studies button", (await page.locator(tid("crosslab-menu-link")).count()) === 0 && (await page.locator(tid("crosslab-missing-link")).count()) === 0);
await page.goto(`${BASE}/labs/${A}/readiness/test-menu?view=missing`, { waitUntil: "networkidle" });
await page.waitForSelector(tid("crosslab-refused"));
check("U6. the address refuses them, with no rows", /owner or an admin of a system/.test(await page.locator(tid("crosslab-refused")).innerText()) && (await page.locator(tid("crosslab-gap-rows")).count()) === 0);
await page.close();
// U7
for (const [view, rowsId, file] of [["menu", "crosslab-menu-rows", "b23-3-menu-filtered-dark.png"], ["missing", "crosslab-gap-rows", "b23-4-missing-filtered-dark.png"]]) {
  page = await openAs(leader, `/labs/${A}/readiness/test-menu?org=${ORG}&group=${G}${view === "missing" ? "&view=missing" : ""}`, { colorScheme: "dark" });
  await page.waitForSelector(tid(rowsId), { timeout: 30000 });
  await page.waitForFunction((id) => document.querySelectorAll(`[data-testid="${id}"] tr`).length > 0, rowsId);
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  check(`U7. dark mode, ${view}: the page is dark`, Number(bg.match(/\d+/)[0]) < 80, bg);
  check(`U7. ... and the group carried over from the address`, (await page.locator(tid("crosslab-group")).inputValue()) === String(G));
  await page.screenshot({ path: `${OUT}/${file}`, fullPage: true });
  await page.close();
}
for (const [view, rowsId, file] of [["menu", "crosslab-menu-rows", "b23-5-phone-menu.png"], ["missing", "crosslab-gap-rows", "b23-6-phone-missing.png"]]) {
  page = await openAs(leader, `/labs/${A}/readiness/test-menu?org=${ORG}${view === "missing" ? "&view=missing" : ""}`, { viewport: { width: 390, height: 844 } });
  await page.waitForSelector(tid(rowsId), { timeout: 30000 });
  await page.fill(tid("crosslab-test"), "sod");
  await page.waitForTimeout(900);
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(`U7. phone width, ${view}: the page doesn't scroll sideways`, sideways <= 1, String(sideways));
  await page.screenshot({ path: `${OUT}/${file}`, fullPage: true });
  await page.close();
}
await browser.close();
console.log(`FILES ${menuFile} | ${gapsFile}`);
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
