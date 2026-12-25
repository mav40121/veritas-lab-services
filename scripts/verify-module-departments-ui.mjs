// scripts/verify-module-departments-ui.mjs
// Gate 3 receipt for "Add a department..." in VeritaComp, VeritaShift, VeritaOps and VeritaQA (Michael 2026-12-25, option 1;
// his words: "labs shoudl be able to add departments as we do in other areas of the program"). VeritaStock has had it since
// REQ-198 (scripts/verify-stock-departments-ui.mjs). Runs against a LOCAL production build on a scratch database with
// made-up labs (it registers people and provisions labs, so it refuses any other host). Usage:
//   PW_BASE=http://localhost:5199 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-module-departments-ui.mjs
//   MODE=before ... : opens each module's department list and screenshots it, nothing else (on main, checks 0a-0e fail).
// In a real browser, in lab A: each list ends with "Add a department..."; choosing it opens a box that is ready to type in;
// a blank name can't be saved; the record saves under the typed name, spaces tidied; the next form offers it; a typed name
// already offered, in other capitals, is that one; "Pick from the list" goes back; VeritaOps' template closes the box;
// VeritaQA adds the department as a row of lab A and selects it, and a name it already has selects that one. Lab Z is
// offered none of lab A's names. Dark and phone. No page errors.
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5199", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
const BEFORE = process.env.MODE === "before";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required.");
fs.mkdirSync(OUT, { recursive: true });
const PW = ["Dept", "modules", "made", "up", "42!"].join("-");
const ADD = "Add a department...";
const SHIFT_BUILT_IN = ["Core Lab", "Blood Bank", "Microbiology", "AP", "Phlebotomy", "Genetics", "Other"];
const OPS_BUILT_IN = ["Core Lab", "Chemistry", "Hematology", "Blood Bank", "Microbiology", "Urinalysis", "Point of Care", "Molecular", "Genetics"];
const COMP_BUILT_IN = ["Chemistry", "Hematology", "Coagulation", "Urinalysis", "Blood Bank", "Microbiology", "Molecular", "Phlebotomy",
  "Specimen Processing", "Point of Care", "Histology", "Cytology", "Flow Cytometry", "Genetics", "Manual Procedures", "Other"];
const SHIFT_NEW = "Outpatient Draw Room", OPS_NEW = "Send-out Desk", COMP_NEW = "Outreach Clinic", QA_NEW = "Outreach Draw Station";
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not JSON */ }
  return { s: r.status, j };
};
const scratch = (fn) => { const d = new Database(process.env.SCRATCH_DB); try { return fn(d); } finally { d.close(); } };
const shots = [];
const shot = async (page, name) => { const file = path.join(OUT, `departments-${name}.png`); await page.screenshot({ path: file, animations: "disabled" }); shots.push(file); };

// ── Two made-up labs ─────────────────────────────────────────────────────────
const lab = async (tag) => {
  const email = `dept-mod-${tag}-${Date.now()}@example.test`;
  const u = (await call("POST", "/api/auth/register", { email, password: PW, name: "Made Up Director", hipaa_acknowledged: true })).j;
  const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: `Made-up Departments Lab ${tag}`, plan: "hospital" })).j.labId;
  scratch((d) => {
    d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email = ?").run(email);
    d.prepare("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?").run(labId);
  });
  check(`setup: lab ${tag} provisioned`, !!u.token && !!labId, JSON.stringify({ token: !!u.token, labId }));
  return { token: u.token, labId };
};
const A = await lab("A"), Z = await lab("Z");

const browser = await chromium.launch();
const errors = [];
const open = async (who, route, ready, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 950 }, colorScheme: opts.colorScheme || "light" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${BASE}/`);
  const me = (await call("GET", "/api/auth/me", undefined, who.token)).j;
  await page.evaluate(([tk, usr, scheme]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(usr)); localStorage.setItem(`onboarding_dismissed_${usr.id}`, "1"); localStorage.setItem("theme", scheme); }, [who.token, me, opts.colorScheme || "light"]);
  await page.goto(`${BASE}/labs/${who.labId}${route}`, { waitUntil: "networkidle" });
  await ready(page).waitFor({ timeout: 20000 });
  return page;
};
const dialog = (page) => page.getByRole("dialog");
// On main (MODE=before) VeritaShift's and VeritaOps' department dropdowns have no test id, so each falls back to its place.
const located = async (page, testid, fallback) => ((await page.getByTestId(testid).count()) ? page.getByTestId(testid) : fallback);
const shiftDept = (p) => located(p, "study-department", dialog(p).getByRole("combobox").first());
const opsDept = (p) => located(p, "cprt-department", dialog(p).locator("select").nth(1));
const radixOptions = async (page, testid) => { // open a Radix dropdown, read it, close it
  const trigger = typeof testid === "string" ? page.getByTestId(testid) : testid;
  await trigger.click();
  const list = (await page.getByRole("option").allInnerTexts()).map((s) => s.trim());
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  return list;
};
const radixChoose = async (page, testid, name) => { await page.getByTestId(testid).click(); await page.getByRole("option", { name, exact: true }).click(); await page.waitForTimeout(250); };
const nativeOptions = (page, testid) => page.getByTestId(testid).locator("option").allInnerTexts().then((a) => a.map((s) => s.trim()));
const focused = (loc) => loc.evaluate((e) => e === document.activeElement);
const closeDialog = async (page) => { await page.keyboard.press("Escape"); await dialog(page).first().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {}); await page.waitForTimeout(300); };

const SHIFT = "/veritabench/staffing", OPS = "/veritaops-app", COMP = "/veritacomp-app", QA = "/veritabench/pi";
const shiftReady = (p) => p.getByRole("button", { name: /New Study/ }).first();
const opsReady = (p) => p.getByTestId("add-cprt-study");
const compReady = (p) => p.getByTestId("quick-waived");
const qaReady = (p) => p.getByTestId("qa-department-select");
const openShiftForm = async (p) => { await shiftReady(p).click(); await dialog(p).waitFor(); };
const openOpsForm = async (p) => { await opsReady(p).click(); await dialog(p).waitFor(); };
const openCompWaived = async (p) => { await compReady(p).click(); await dialog(p).waitFor(); };

// ── Before (main) and after: each list, as it opens ─────────────────────────
{
  const p = await open(A, SHIFT, shiftReady);
  await openShiftForm(p);
  const trigger = await shiftDept(p);
  const list = await radixOptions(p, trigger);
  check("0a. VeritaShift New Study: the built-in departments, then Add a department", same(list, [...SHIFT_BUILT_IN, ADD]), JSON.stringify(list));
  await trigger.click(); await p.waitForTimeout(250); await shot(p, `shift-list-${BEFORE ? "before" : "after"}`); await p.keyboard.press("Escape");
  await p.context().close();
}
{
  const p = await open(A, OPS, opsReady);
  await openOpsForm(p);
  const list = await (await opsDept(p)).locator("option").allInnerTexts().then((a) => a.map((s) => s.trim())).catch(() => []);
  check("0b. VeritaOps New CPRT Study: the built-in departments, then Add a department", same(list, [...OPS_BUILT_IN, ADD]), JSON.stringify(list));
  await dialog(p).getByText("Department", { exact: true }).scrollIntoViewIfNeeded(); await shot(p, `ops-form-${BEFORE ? "before" : "after"}`);
  await p.context().close();
}
{
  const p = await open(A, COMP, compReady);
  await openCompWaived(p);
  const list = await radixOptions(p, "quick-department");
  check("0c. VeritaComp Waived competency: the list ends with Add a department", list.at(-1) === ADD && COMP_BUILT_IN.every((d) => list.includes(d)), JSON.stringify(list));
  await p.getByTestId("quick-department").click(); await p.waitForTimeout(250); await shot(p, `comp-waived-list-${BEFORE ? "before" : "after"}`); await p.keyboard.press("Escape");
  await p.context().close();
}
{
  const p = await open(A, QA, qaReady);
  const list = await radixOptions(p, "qa-department-select");
  check("0d. VeritaQA department picker: the list ends with Add a department", list.at(-1) === ADD && list[0] === "All departments", JSON.stringify(list));
  await p.getByTestId("qa-department-select").click(); await p.waitForTimeout(250); await shot(p, `qa-list-${BEFORE ? "before" : "after"}`); await p.keyboard.press("Escape");
  await p.context().close();
}
if (BEFORE) {
  await browser.close();
  console.log(`screenshots: ${shots.length}`); for (const s of shots) console.log(`  ${s}`);
  console.log(failures ? `${failures} FAILED (expected on main: no Add a department there)` : "ALL PASS");
  process.exit(failures ? 1 : 0);
}

// ── VeritaShift ─────────────────────────────────────────────────────────────
const shiftStored = (labId) => scratch((d) => d.prepare("SELECT name, department FROM staffing_studies WHERE lab_id = ? ORDER BY id").all(labId));
{
  const p = await open(A, SHIFT, shiftReady);
  await openShiftForm(p);
  await dialog(p).locator("input").first().fill("Made-up Draw Room Study");
  await radixChoose(p, "study-department", ADD);
  const box = p.getByTestId("study-department-new");
  check("1a. VeritaShift: choosing it opens a box, ready to type in", (await box.count()) === 1 && await focused(box));
  const create = p.getByTestId("study-create");
  check("1b. VeritaShift: a blank department can't be created", await create.isDisabled());
  await box.fill("   ");
  check("1c. VeritaShift: spaces only can't be created", await create.isDisabled());
  await box.fill("  Outpatient   Draw Room ");
  await shot(p, "shift-typing");
  await create.click();
  await dialog(p).waitFor({ state: "hidden", timeout: 10000 }); await p.waitForTimeout(800);
  const rows = shiftStored(A.labId);
  check("1d. VeritaShift: the study is stored under the new department, spaces tidied", rows.some((r) => r.name === "Made-up Draw Room Study" && r.department === SHIFT_NEW), JSON.stringify(rows));
  await openShiftForm(p);
  const next = await radixOptions(p, "study-department");
  check("1e. VeritaShift: the next study's list offers it, before Add a department", same(next, [...SHIFT_BUILT_IN, SHIFT_NEW, ADD]), JSON.stringify(next));
  await dialog(p).locator("input").first().fill("Made-up Second Draw Study");
  await radixChoose(p, "study-department", ADD);
  await p.getByTestId("study-department-new").fill("outpatient draw room");
  await p.getByTestId("study-create").click();
  await dialog(p).waitFor({ state: "hidden", timeout: 10000 }); await p.waitForTimeout(800);
  const again = shiftStored(A.labId).find((r) => r.name === "Made-up Second Draw Study");
  check("1f. VeritaShift: the same name in other capitals is the same department", again?.department === SHIFT_NEW, JSON.stringify(again));
  await openShiftForm(p);
  await radixChoose(p, "study-department", "Blood Bank");
  await radixChoose(p, "study-department", ADD);
  await p.getByTestId("study-department-back").click();
  check("1g. VeritaShift: Pick from the list goes back to the dropdown, unchanged", (await p.getByTestId("study-department").innerText()).trim() === "Blood Bank");
  await closeDialog(p);
  await p.context().close();
}

// ── VeritaOps ───────────────────────────────────────────────────────────────
const opsStored = (labId) => scratch((d) => d.prepare("SELECT test_name, department FROM veritaops_test_cost_studies WHERE lab_id = ? ORDER BY id").all(labId));
{
  const p = await open(A, OPS, opsReady);
  await openOpsForm(p);
  await dialog(p).getByPlaceholder("e.g. Sodium").fill("Made-up Vitamin D Send-out");
  await p.getByTestId("cprt-department").selectOption("__add_department__");
  const box = p.getByTestId("cprt-department-new");
  check("2a. VeritaOps: choosing it opens a box, ready to type in", (await box.count()) === 1 && await focused(box));
  check("2b. VeritaOps: a blank department can't be saved", await p.getByTestId("cprt-save").isDisabled());
  await box.fill("Send-out  Desk");
  await box.scrollIntoViewIfNeeded();
  await shot(p, "ops-typing");
  await p.getByTestId("cprt-save").click();
  await dialog(p).waitFor({ state: "hidden", timeout: 10000 }); await p.waitForTimeout(800);
  const rows = opsStored(A.labId);
  check("2c. VeritaOps: the study is stored under the new department", rows.some((r) => r.test_name === "Made-up Vitamin D Send-out" && r.department === OPS_NEW), JSON.stringify(rows));
  await openOpsForm(p);
  const next = await nativeOptions(p, "cprt-department");
  check("2d. VeritaOps: the next study's list offers it, before Add a department", same(next, [...OPS_BUILT_IN, OPS_NEW, ADD]), JSON.stringify(next));
  await p.getByTestId("cprt-department").selectOption("__add_department__");
  await p.getByTestId("cprt-department-new").fill("Made-up typed department");
  await p.getByTestId("archetype-picker").selectOption("chemistry");
  await p.waitForTimeout(300);
  const afterTemplate = await p.getByTestId("cprt-department").inputValue().catch(() => "(no dropdown)");
  check("2e. VeritaOps: picking a template closes the box and the list shows the template's department", (await p.getByTestId("cprt-department-new").count()) === 0 && afterTemplate === "Chemistry", afterTemplate);
  await closeDialog(p);
  await p.context().close();
}

// ── VeritaComp ──────────────────────────────────────────────────────────────
const compStored = (labId) => scratch((d) => d.prepare("SELECT name, department, type FROM competency_programs WHERE lab_id = ? ORDER BY id").all(labId));
{
  const p = await open(A, COMP, compReady);
  await openCompWaived(p);
  await radixChoose(p, "quick-department", ADD);
  const box = p.getByTestId("quick-department-new");
  check("3a. VeritaComp: choosing it opens a box, ready to type in", (await box.count()) === 1 && await focused(box));
  check("3b. VeritaComp: a blank department can't continue", await p.getByTestId("quick-continue").isDisabled());
  await box.fill("Outreach Clinic");
  const will = (await p.getByTestId("quick-will-create").innerText().catch(() => "")).trim();
  check("3c. VeritaComp: it says the waived competency will be set up in the new department", will.includes(`"${COMP_NEW} waived testing competency"`), will);
  await shot(p, "comp-waived-typing");
  await p.getByTestId("quick-continue").click();
  await p.waitForURL(/\/veritacomp-app\/\d+/, { timeout: 15000 }).catch(() => {});
  await p.waitForTimeout(800);
  const rows = compStored(A.labId);
  check("3d. VeritaComp: the waived program is stored under the new department", rows.some((r) => r.department === COMP_NEW && r.type === "waived"), JSON.stringify(rows));
  await p.goto(`${BASE}/labs/${A.labId}${COMP}`, { waitUntil: "networkidle" });
  await compReady(p).waitFor({ timeout: 20000 });
  await p.getByTestId("veritacomp-more").click();
  await p.getByRole("menuitem", { name: /New program/ }).click();
  await dialog(p).waitFor();
  const wizard = await radixOptions(p, "program-department");
  check("3e. VeritaComp New program: the list offers it after the built-in ones, then Add a department", same(wizard, [...COMP_BUILT_IN, COMP_NEW, ADD]), JSON.stringify(wizard));
  await closeDialog(p);
  await p.getByTestId("quick-evaluation").click();
  await dialog(p).waitFor();
  const evaluation = await radixOptions(p, "evaluation-department");
  check("3f. VeritaComp New-hire evaluation: the list offers it too", same(evaluation, [...COMP_BUILT_IN, COMP_NEW, ADD]), JSON.stringify(evaluation));
  await closeDialog(p);
  await p.getByTestId("quick-nontechnical").click();
  await dialog(p).waitFor();
  const nontech = await radixOptions(p, "quick-department");
  check("3g. VeritaComp Non-technical competency: the list offers it", nontech.includes(COMP_NEW) && nontech.at(-1) === ADD, JSON.stringify(nontech));
  await closeDialog(p);
  await p.context().close();
}

// ── VeritaQA ────────────────────────────────────────────────────────────────
const qaStored = (labId) => scratch((d) => d.prepare("SELECT id, name, lab_id FROM pi_departments WHERE lab_id = ? ORDER BY id").all(labId));
{
  const p = await open(A, QA, qaReady);
  const had = qaStored(A.labId);
  await radixChoose(p, "qa-department-select", ADD);
  const box = p.getByTestId("qa-new-department");
  check("4a. VeritaQA: choosing it opens a box, ready to type in", (await box.count()) === 1 && await focused(box));
  check("4b. VeritaQA: a blank name can't be added", await p.getByTestId("qa-new-department-save").isDisabled());
  await box.fill(" Outreach  Draw Station");
  await shot(p, "qa-typing");
  await p.getByTestId("qa-new-department-save").click();
  await p.getByTestId("qa-department-select").waitFor({ timeout: 10000 });
  await p.waitForTimeout(800);
  const rows = qaStored(A.labId);
  const added = rows.find((r) => r.name === QA_NEW);
  check("4c. VeritaQA: the department is a new row of lab A, spaces tidied", !!added && rows.length === had.length + 1, JSON.stringify(rows));
  check("4d. VeritaQA: it is the one selected", (await p.getByTestId("qa-department-select").innerText()).trim() === QA_NEW, (await p.getByTestId("qa-department-select").innerText()).trim());
  await shot(p, "qa-added");
  const list = await radixOptions(p, "qa-department-select");
  check("4e. VeritaQA: the list offers it, then Add a department", list.includes(QA_NEW) && list.at(-1) === ADD, JSON.stringify(list));
  await radixChoose(p, "qa-department-select", ADD);
  await p.getByTestId("qa-new-department").fill("outreach draw station");
  await p.getByTestId("qa-new-department-save").click();
  await p.waitForTimeout(800);
  check("4f. VeritaQA: a name it already has, in other capitals, selects that one and adds no row", qaStored(A.labId).length === rows.length && (await p.getByTestId("qa-department-select").innerText()).trim() === QA_NEW);
  await radixChoose(p, "qa-department-select", ADD);
  await p.getByTestId("qa-new-department-cancel").click();
  check("4g. VeritaQA: Cancel goes back to the picker", (await p.getByTestId("qa-department-select").count()) === 1);
  await p.context().close();
}

// ── Lab Z is offered none of lab A's names ──────────────────────────────────
{
  const p = await open(Z, SHIFT, shiftReady);
  await openShiftForm(p);
  check("5a. lab Z, VeritaShift: the built-in departments only", same(await radixOptions(p, "study-department"), [...SHIFT_BUILT_IN, ADD]));
  await p.context().close();
  const o = await open(Z, OPS, opsReady);
  await openOpsForm(o);
  check("5b. lab Z, VeritaOps: the built-in departments only", same(await nativeOptions(o, "cprt-department"), [...OPS_BUILT_IN, ADD]));
  await o.context().close();
  const c = await open(Z, COMP, compReady);
  await openCompWaived(c);
  check("5c. lab Z, VeritaComp: not offered lab A's department", !(await radixOptions(c, "quick-department")).includes(COMP_NEW));
  await c.context().close();
  const q = await open(Z, QA, qaReady);
  check("5d. lab Z, VeritaQA: not offered lab A's department", !(await radixOptions(q, "qa-department-select")).includes(QA_NEW) && !qaStored(Z.labId).some((r) => r.name === QA_NEW));
  await q.context().close();
}

// ── Dark and phone ──────────────────────────────────────────────────────────
{
  const d = await open(A, QA, qaReady, { colorScheme: "dark" });
  await radixChoose(d, "qa-department-select", ADD);
  await d.getByTestId("qa-new-department").fill("Made-up dark name");
  await shot(d, "qa-typing-dark");
  check("6a. dark: the page is dark and the box takes a name", await d.evaluate(() => document.documentElement.classList.contains("dark")) && (await d.getByTestId("qa-new-department").inputValue()) === "Made-up dark name");
  await d.context().close();
  const s = await open(A, SHIFT, shiftReady, { colorScheme: "dark" });
  await openShiftForm(s);
  await radixChoose(s, "study-department", ADD);
  await s.getByTestId("study-department-new").fill("Made-up dark name");
  await shot(s, "shift-typing-dark");
  await s.context().close();
  const ph = await open(A, COMP, compReady, { viewport: { width: 390, height: 844 } });
  await openCompWaived(ph);
  await radixChoose(ph, "quick-department", ADD);
  await ph.getByTestId("quick-department-new").fill("Made-up phone name");
  await shot(ph, "comp-typing-phone");
  check("6b. phone: no sideways scroll", await ph.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await ph.context().close();
}

check("7. no page errors", errors.length === 0, errors.join(" | ").slice(0, 400));
await browser.close();
console.log(`screenshots: ${shots.length}`);
for (const s of shots) console.log(`  ${s}`);
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
