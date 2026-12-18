// scripts/verify-nys-fpf-ui.mjs
//
// Browser receipt (Gate 3 step 8) for NYS CLEP PR 4 (Michael 2026-12-18, Q78 = 1): New York's Facility Personnel Form on VeritaStaff
// (client/src/components/NysFpfPanel.tsx, server/nysFpf.ts, server/nysFpfWorkbook.ts). On a local production build with a scratch DB
// and made-up labs and people (written through the app's own routes; the analyzers, their assignment and the Staff login's seat by
// SQL on the scratch DB), never production:
//   U1. NYS-CLEP lab: the "NYS personnel form" tab opens the panel: New York's own form, filled in, submitted at the survey; every
//       active person in a row, with what VeritaStaff holds and what is a default (supervisory from CLIA roles, department from
//       assigned analyzers, the CQ number from the NYS certificates tab)
//   U2. editing a row: Save stays off until something changes; saved, the row reads as saved and the database holds it; a director
//       code moves the row to the top
//   U3. patient information in a text field is refused on the row, and nothing is stored
//   U4. the tab's "NYS Facility Personnel Form (DOH-709)" downloads NYS_Facility_Personnel_Form_<lab>_<date>.xlsx: the people in the
//       form's order, the entered values, 8 data validations, rows past 34 for 22 people, U to W empty
//   U5. the roster header has the same button beside Generate CMS 209, and it downloads the same file
//   U6. CLIA lab: no tab, no button, and ?tab=nysfpf opens the roster
//   U7. a Staff login limited to their own record: no button on the roster or the tab, only their own row, nothing editable
//   U8. phone width (390): no sideways scroll and every field inside the screen; dark mode: the notes, the unsaved line and the
//       refusal read at 4.5:1 or better
// Light and dark screenshots at 1280 and 390 wide go to OUT; the downloaded workbook goes to XLSX_OUT (a temp folder) for the
// Excel check (scripts/verify-nys-fpf-excel-open.ps1).
// Run: PW_BASE=http://127.0.0.1:5308 SCRATCH_DB=<db> OUT=<dir> XLSX_OUT=<temp dir> node scripts/verify-nys-fpf-ui.mjs
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const JSZip = require("jszip");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".", XLSX_OUT = process.env.XLSX_OUT || OUT;
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required.");
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(XLSX_OUT, { recursive: true });
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid; } finally { db.close(); } };
const pw = ["Nys", "Fpf", "Made", "Up", "18!"].join("-");
const stamp = Date.now();
const now = new Date().toISOString();
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const call = async (method, p, body, token, lab) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const register = async (tag, name) => {
  const email = `nysfpf-ui-${tag}-${stamp}@example.com`;
  const reg = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  const id = Number(sql("SELECT id FROM users WHERE email = ?", email)?.id);
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", id);
  return { email, token: reg.body.token, id };
};
const lab = async (owner, name, regime, clia, people) => {
  const id = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: name, plan: "hospital" })).body.labId;
  sql("UPDATE labs SET has_completed_onboarding = 1, clia_number = ?, primary_regime = ?, time_zone = 'America/New_York' WHERE id = ?", clia, regime, id);
  const setup = await call("POST", `/api/labs/${id}/staff/lab`, { labName: name, cliaNumber: clia, accreditationBody: "CLIA_ONLY", complexity: "high" }, owner.token, id);
  const ids = [];
  for (const p of people) ids.push(Number((await call("POST", `/api/labs/${id}/staff/employees`, { highestComplexity: "H", performsTesting: true, ...p }, owner.token, id)).body?.id));
  return { id, setup: setup.status, ids };
};
const NO = await register("nys", "Made-up Owner Hollis");
const NYS_CLIA = `33D${String(stamp % 1e7).padStart(7, "0")}`;
const extra = Array.from({ length: 18 }, (_, i) => ({ firstName: `Casey${i + 1}`, lastName: `Made-up Tech ${String(i + 1).padStart(2, "0")}`, title: "MLS", hireDate: "2022-02-01", roles: [{ role: "TP" }] }));
const NYS = await lab(NO, "Made-up Upstate Lab", "NYS-CLEP", NYS_CLIA, [
  { firstName: "Jordan", lastName: "Hale", title: "Laboratory Director", hireDate: "2011-04-04", roles: [{ role: "LD" }] },
  { firstName: "Priya", lastName: "Nandakumar", title: "Chemistry Supervisor", hireDate: "2016-08-22", roles: [{ role: "TS", specialtyNumber: 8 }] },
  { firstName: "Sam", lastName: "Ortiz", title: "MLS", hireDate: "2021-01-11", roles: [{ role: "TP" }] },
  { firstName: "Lee", lastName: "Adams", title: "MLS", hireDate: "2019-05-06", roles: [{ role: "TP" }] },
  ...extra,
]);
const [HALE, PRIYA, ORTIZ, ADAMS] = NYS.ids;
const CO = await register("clia", "Made-up Owner Brandt");
const CLIA = await lab(CO, "Made-up Midwest Lab", "CLIA", `14D${String((stamp + 1) % 1e7).padStart(7, "0")}`, [{ firstName: "Alex", lastName: "Rivera", hireDate: "2020-01-01", roles: [{ role: "TP" }] }]);
// Analyzers on the NYS lab's map and who runs them, and a certificate of qualification for the director (PR 3's own route).
const map = sql("INSERT INTO veritamap_maps (user_id, name, instruments, created_at, updated_at, lab_id) VALUES (?, 'Made-up map', '[]', ?, ?, ?)", NO.id, now, now, NYS.id);
const inst = (name, cat) => sql("INSERT INTO veritamap_instruments (map_id, instrument_name, role, category, created_at) VALUES (?, ?, 'Primary', ?, ?)", map, name, cat, now);
const chem = inst("Made-up Chem 1", "Chemistry"), heme = inst("Made-up Heme 1", "Hematology");
for (const [e, i] of [[ORTIZ, chem], [ORTIZ, heme], [PRIYA, chem]]) sql("INSERT INTO staff_employee_instruments (employee_id, instrument_id, created_at) VALUES (?, ?, ?)", e, i, now);
const today = (await call("GET", `/api/labs/${NYS.id}/nys-fpf`, undefined, NO.token, NYS.id)).body?.today;
const cq = await call("POST", `/api/labs/${NYS.id}/nys-cq/certificates`, { staff_employee_id: HALE, cq_type: "LD", certificate_number: "MADE-UP-CQ-0001", expiration_date: addDays(today, 400) }, NO.token, NYS.id);
// A Staff login tied to Sam Ortiz's roster row (limited to their own record).
const STAFF = await register("staff", "Made-up Sam Ortiz");
sql(`INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', '{}', 'active', 1, ?, ?, ?)`, NYS.id, STAFF.id, now, now, now);
sql(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id) VALUES (?, ?, ?, ?, ?, 'active', '{"mode":"view_all"}', ?, ?, 'staff_portal', ?)`,
  NO.id, STAFF.email, STAFF.id, now, now, `nysfpf-ui-${stamp}`, NYS.id, ORTIZ);
check("setup: a made-up NYS-CLEP lab with 22 people, analyzers, a CQ and a Staff login; a made-up CLIA lab with one person",
  NYS.id > 0 && CLIA.id > 0 && NYS.setup === 200 && NYS.ids.filter((x) => x > 0).length === 22 && CLIA.ids[0] > 0 && cq.status === 201 && /^\d{4}-\d{2}-\d{2}$/.test(String(today)), JSON.stringify({ NYS: NYS.id, n: NYS.ids.length, cq: cq.status, today }));

let browser;
try { browser = await chromium.launch(); } catch (e) { console.log(`INFO  bundled Chromium didn't start; using channel chrome`); browser = await chromium.launch({ channel: "chrome" }); }
const errors = [];
const openAs = async (who, labId, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 900 }, colorScheme: opts.colorScheme || "light", acceptDownloads: true });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, tk]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${tk}` } })).json(), [BASE, who.token]);
  await page.evaluate(([tk, usr, l, scheme]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(usr.user || usr)); localStorage.setItem("veritas_active_lab_id", String(l)); localStorage.setItem("theme", scheme); }, [who.token, me, labId, opts.colorScheme || "light"]);
  await page.goto(`${BASE}/labs/${labId}/veritastaff-app${opts.query || ""}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Delegations" }).first().waitFor({ timeout: 60000 });
  return page;
};
const contrast = async (locator) => locator.evaluate((el) => {
  const rgb = (s) => (s.match(/\d+(\.\d+)?/g) || []).slice(0, 4).map(Number);
  const lum = ([r, g, b]) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const fg = rgb(getComputedStyle(el).color);
  let n = el, bg = null;
  while (n) { const c = rgb(getComputedStyle(n).backgroundColor); if (c.length >= 3 && (c[3] === undefined || c[3] > 0.5)) { bg = c; break; } n = n.parentElement; }
  bg = bg || [255, 255, 255];
  const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
});
const text = async (loc) => (await loc.innerText()).replace(/\s+/g, " ");
const f = (id, field) => `nys-fpf-${id}-${field}`;
const rowOrder = async (p) => (await p.locator("[data-testid^='nys-fpf-row-']").evaluateAll((els) => els.map((e) => Number(e.getAttribute("data-testid").replace("nys-fpf-row-", "")))));
// The app's CSP refuses page.waitForFunction (it evaluates a string), so poll the order from here.
const waitForRow = async (p, index, id, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await p.waitForTimeout(250)) if ((await rowOrder(p))[index] === id) return;
};
/** The FPF sheet's cells of a downloaded workbook, and what else the tests read from it. */
const readXlsx = async (file) => {
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const sheet = await zip.file("xl/worksheets/sheet6.xml").async("string");
  const cells = new Map();
  for (const c of sheet.matchAll(/<c r="([A-Z]+\d+)"(?: s="(\d+)")?(?: t="(\w+)")?\s*(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const inner = c[4] ?? "";
    cells.set(c[1], c[3] === "inlineStr" ? (/<t[^>]*>([\s\S]*?)<\/t>/.exec(inner)?.[1] ?? null) : c[3] ? null : (/<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? null));
  }
  return { zip, sheet, cells, validations: (sheet.match(/<x14:dataValidation /g) || []).length };
};

// ── U1 to U4: the NYS lab, light, 1280 wide ────────────────────────────────────────────────────────────────────────────
{
  const p = await openAs(NO, NYS.id);
  const tab = p.getByTestId("staff-tab-nysfpf");
  check("U1a. NYS lab: the NYS personnel form tab is on VeritaStaff", (await tab.count()) === 1);
  await tab.click();
  await p.getByTestId("nys-fpf-panel").waitFor({ timeout: 30000 });
  await p.getByTestId(`nys-fpf-row-${HALE}`).waitFor({ timeout: 30000 });
  const intro = await text(p.getByTestId("nys-fpf-intro"));
  check("U1b. the text says the file is New York's own form, filled in, to submit at the survey", /New York's own Facility Personnel Form/.test(intro) && /filled in/.test(intro) && /Submit it at your survey/.test(intro), intro);
  const panelText = await p.getByTestId("nys-fpf-panel").innerText();
  check("U1c. no em dash anywhere on the tab", !panelText.includes("—"));
  check("U1d. every active person has a row (22)", (await p.locator("[data-testid^='nys-fpf-row-']").count()) === 22);
  const ortiz = await text(p.getByTestId(`nys-fpf-from-staff-${ORTIZ}`));
  check("U1e. what VeritaStaff holds: title, hire date and CLIA roles", ortiz.includes("From VeritaStaff: MLS; hired 2021-01-11; CLIA roles TP"), ortiz);
  const supHale = await p.getByTestId(f(HALE, "supervisory")).locator("option").first().innerText();
  const supOrtiz = await p.getByTestId(f(ORTIZ, "supervisory")).locator("option").first().innerText();
  check("U1f. supervisory reads as a default from CLIA roles: Y for the director (LD), N for a TP", supHale === "Default: Y (CLIA roles: LD)" && supOrtiz === "Default: N (CLIA roles: TP)", `${supHale} | ${supOrtiz}`);
  const deptPh = await p.getByTestId(f(ORTIZ, "department")).getAttribute("placeholder");
  const deptNote = await text(p.getByTestId(f(ORTIZ, "department-note")));
  check("U1g. department reads as a default from the assigned analyzers: Chemistry/Hematology", deptPh === "Chemistry/Hematology" && deptNote === "Default: the assigned analyzers' departments", `${deptPh} | ${deptNote}`);
  const cqPh = await p.getByTestId(f(HALE, "nys_license_number")).getAttribute("placeholder");
  const typeBlank = await p.getByTestId(f(HALE, "nys_license_type")).locator("option").first().innerText();
  check("U1h. the director's CQ number from the NYS certificates tab reads as the default, type CQ", cqPh === "MADE-UP-CQ-0001" && (await p.getByTestId(f(HALE, "cq-note")).count()) === 1 && typeBlank === "Default: CQ (NYS certificate)", `${cqPh} | ${typeBlank}`);
  const jobOpts = await p.getByTestId(f(HALE, "fpf_job_title")).locator("option").allInnerTexts();
  check("U1i. the job title list is New York's 35 codes", jobOpts.length === 36 && jobOpts[1] === "DI: Director" && jobOpts[35] === "AM: Administrative Manager/Director", `${jobOpts.length} ${jobOpts[1]} ${jobOpts[35]}`);
  check("U1j. before anyone has a job title, the rows are by last name (Adams first)", (await rowOrder(p))[0] === ADAMS);
  await p.screenshot({ path: path.join(OUT, "nys-fpf-tab-light-1280.png") });

  // U2: edit the director's row.
  const save = p.getByTestId(`nys-fpf-save-${HALE}`);
  check("U2a. Save stays off until something changes", await save.isDisabled());
  await p.getByTestId(f(HALE, "fpf_job_title")).selectOption("DI/S");
  await p.getByTestId(f(HALE, "degree")).selectOption("MD");
  await p.getByTestId(f(HALE, "major")).fill("Pathology");
  await p.getByTestId(f(HALE, "degree_year")).fill("2004");
  await p.getByTestId(f(HALE, "education_location")).selectOption("D");
  await p.getByTestId(f(HALE, "years_experience")).selectOption(">6");
  await p.getByTestId(f(HALE, "employment_hours")).selectOption("FT");
  await p.getByTestId(f(HALE, "shift_wd_day")).click();
  check("U2b. changed: the row says Not saved yet and Save is on", (await p.getByTestId(`nys-fpf-unsaved-${HALE}`).count()) === 1 && await save.isEnabled());
  await save.click();
  await p.getByTestId(`nys-fpf-unsaved-${HALE}`).waitFor({ state: "detached", timeout: 15000 });
  await waitForRow(p, 0, HALE);
  const stored = sql("SELECT * FROM staff_nys_fpf WHERE staff_employee_id = ?", HALE);
  check("U2c. saved: stored as entered (DI/S, MD, Pathology, 2004, D, >6, FT, weekday day)", stored?.fpf_job_title === "DI/S" && stored?.degree === "MD" && stored?.major === "Pathology"
    && stored?.degree_year === 2004 && stored?.education_location === "D" && stored?.years_experience === ">6" && stored?.employment_hours === "FT" && stored?.shift_wd_day === 1 && stored?.shift_we_day === 0, JSON.stringify(stored));
  check("U2d. the director's row moved to the top (row 16)", (await rowOrder(p))[0] === HALE && (await text(p.getByTestId(`nys-fpf-row-${HALE}`))).includes("Row 16"));
  // An assistant director and a department typed over the default.
  await p.getByTestId(f(PRIYA, "fpf_job_title")).selectOption("AD/S");
  await p.getByTestId(f(PRIYA, "department")).fill("Core Lab");
  await p.getByTestId(f(PRIYA, "supervisory")).selectOption("Y");
  await p.getByTestId(`nys-fpf-save-${PRIYA}`).click();
  await waitForRow(p, 1, PRIYA);
  check("U2e. the assistant director is second; the department typed over the default reads as entered", (await rowOrder(p))[1] === PRIYA && (await text(p.getByTestId(f(PRIYA, "department-note")))) === "Entered here");
  await p.getByTestId(f(ORTIZ, "fpf_job_title")).selectOption("MT");
  await p.getByTestId(f(ORTIZ, "nys_license_type")).selectOption("CLT");
  await p.getByTestId(f(ORTIZ, "nys_license_number")).fill("MADE-UP-LIC-77");
  await p.getByTestId(f(ORTIZ, "shift_we_night")).click();
  await p.getByTestId(`nys-fpf-save-${ORTIZ}`).click();
  await p.getByTestId(`nys-fpf-unsaved-${ORTIZ}`).waitFor({ state: "detached", timeout: 15000 });

  // U3: patient information is refused on the row.
  await p.getByTestId(f(ADAMS, "major")).fill("MRN 12345678");
  await p.getByTestId(`nys-fpf-save-${ADAMS}`).click();
  const err = p.getByTestId(`nys-fpf-error-${ADAMS}`);
  await err.waitFor({ timeout: 15000 });
  check("U3. patient information is refused on the row, and nothing is stored", /looks like patient information/.test(await err.innerText()) && !sql("SELECT id FROM staff_nys_fpf WHERE staff_employee_id = ?", ADAMS), await err.innerText());
  await p.getByTestId(f(ADAMS, "major")).fill("");
  await p.screenshot({ path: path.join(OUT, "nys-fpf-tab-edited-light-1280.png") });

  // U4: the tab's download.
  const [dl] = await Promise.all([p.waitForEvent("download", { timeout: 30000 }), p.getByTestId("nys-fpf-download").click()]);
  const fname = dl.suggestedFilename();
  check("U4a. the tab downloads NYS_Facility_Personnel_Form_<lab>_<date>.xlsx", fname === `NYS_Facility_Personnel_Form_Made-up_Upstate_Lab_${today}.xlsx`, fname);
  const saved = path.join(XLSX_OUT, fname);
  await dl.saveAs(saved);
  const x = await readXlsx(saved);
  check("U4b. the header: the lab's name and its CLIA", x.cells.get("A3") === "Made-up Upstate Lab" && x.cells.get("A4") === `CLIA ${NYS_CLIA}`, `${x.cells.get("A3")} | ${x.cells.get("A4")}`);
  check("U4c. the form's order: Hale (DI/S), Nandakumar (AD/S), Ortiz (MT), then Adams and the rest by last name",
    [16, 17, 18, 19, 20].map((r) => x.cells.get(`A${r}`)).join(",") === "Hale,Nandakumar,Ortiz,Adams,Made-up Tech 01", [16, 17, 18, 19, 20].map((r) => x.cells.get(`A${r}`)).join(","));
  check("U4d. the director's row: MD, Pathology, 2004, D, >6, DI/S, Y, X weekday day, FT, hire 2011-04-04 as 40637, the CQ number, CQ",
    ["C16", "D16", "E16", "F16", "G16", "H16", "J16", "K16", "Q16", "R16", "S16", "T16"].map((r) => x.cells.get(r)).join("|") === "MD|Pathology|2004|D|&gt;6|DI/S|Y|X|FT|40637|MADE-UP-CQ-0001|CQ",
    ["C16", "D16", "E16", "F16", "G16", "H16", "J16", "K16", "Q16", "R16", "S16", "T16"].map((r) => x.cells.get(r)).join("|"));
  check("U4e. Ortiz: department Chemistry/Hematology (default), N, weekend night, CLT and the number entered",
    [x.cells.get("I18"), x.cells.get("J18"), x.cells.get("P18"), x.cells.get("S18"), x.cells.get("T18")].join("|") === "Chemistry/Hematology|N|X|MADE-UP-LIC-77|CLT");
  check("U4f. Nandakumar: department Core Lab as entered", x.cells.get("I17") === "Core Lab" && x.cells.get("J17") === "Y");
  check("U4g. 22 people run to row 37 (rows 35 to 37 copied from row 34), 8 data validations, U to W empty",
    x.cells.get("A37") === "Made-up Tech 18" && x.sheet.includes('<dimension ref="A1:W37"/>') && x.validations === 8
    && Array.from(x.cells.entries()).filter(([r]) => /^[UVW]\d+$/.test(r) && Number(r.slice(1)) >= 16).every(([, v]) => v === null), `${x.cells.get("A37")} ${x.validations}`);
  await p.context().close();
}

// ── U5: the roster header ──────────────────────────────────────────────────────────────────────────────────────────────
{
  const p = await openAs(NO, NYS.id);
  const btn = p.getByTestId("button-nys-fpf-download");
  await btn.waitFor({ timeout: 30000 });
  const toolbar = await text(btn.locator("xpath=.."));
  check("U5a. the roster header has NYS Facility Personnel Form (DOH-709) beside Generate CMS 209", toolbar.includes("Generate CMS 209") && toolbar.includes("NYS Facility Personnel Form (DOH-709)"), toolbar);
  await p.screenshot({ path: path.join(OUT, "nys-fpf-roster-button-light-1280.png") });
  const [dl] = await Promise.all([p.waitForEvent("download", { timeout: 30000 }), btn.click()]);
  const saved = path.join(XLSX_OUT, `roster-${dl.suggestedFilename()}`);
  await dl.saveAs(saved);
  const x = await readXlsx(saved);
  check("U5b. it downloads the same form", dl.suggestedFilename() === `NYS_Facility_Personnel_Form_Made-up_Upstate_Lab_${today}.xlsx` && x.cells.get("A16") === "Hale" && x.validations === 8);
  await p.context().close();
}

// ── U6: the CLIA lab ───────────────────────────────────────────────────────────────────────────────────────────────────
{
  const c = await openAs(CO, CLIA.id);
  await c.getByRole("button", { name: "Add Employee" }).first().waitFor({ timeout: 30000 });
  const body = await c.locator("body").innerText();
  check("U6a. CLIA lab: no NYS personnel form tab and no Facility Personnel Form button", (await c.getByTestId("staff-tab-nysfpf").count()) === 0
    && (await c.getByTestId("button-nys-fpf-download").count()) === 0 && !/Facility Personnel Form|DOH-709/.test(body));
  await c.screenshot({ path: path.join(OUT, "nys-fpf-clia-light-1280.png") });
  await c.context().close();
  const d = await openAs(CO, CLIA.id, { query: "?tab=nysfpf" });
  await d.getByRole("button", { name: "Add Employee" }).first().waitFor({ timeout: 30000 });
  check("U6b. CLIA lab: ?tab=nysfpf opens the roster, not the panel", (await d.getByTestId("nys-fpf-panel").count()) === 0);
  await d.context().close();
}

// ── U7: a Staff login limited to their own record ──────────────────────────────────────────────────────────────────────
{
  const s = await openAs(STAFF, NYS.id);
  await s.waitForLoadState("networkidle");
  await s.waitForTimeout(1500);
  check("U7a. Staff login: no Facility Personnel Form button on the roster", (await s.getByTestId("button-nys-fpf-download").count()) === 0);
  await s.getByTestId("staff-tab-nysfpf").click();
  await s.getByTestId("nys-fpf-panel").waitFor({ timeout: 30000 });
  await s.getByTestId(`nys-fpf-row-${ORTIZ}`).waitFor({ timeout: 30000 });
  const rows = await s.locator("[data-testid^='nys-fpf-row-']").count();
  check("U7b. Staff login: only their own row, no download, no Save, nothing editable", rows === 1 && (await s.getByTestId("nys-fpf-download").count()) === 0
    && (await s.getByTestId(`nys-fpf-save-${ORTIZ}`).count()) === 0 && await s.getByTestId(f(ORTIZ, "major")).isDisabled() && await s.getByTestId(f(ORTIZ, "fpf_job_title")).isDisabled(), `rows=${rows}`);
  const staffIntro = await text(s.getByTestId("nys-fpf-intro"));
  check("U7c. Staff login: the text says this is their row and the laboratory submits the form, with no download wording", /^Your row on New York's Facility Personnel Form/.test(staffIntro) && !/download/i.test(staffIntro), staffIntro);
  await s.screenshot({ path: path.join(OUT, "nys-fpf-staff-login-light-1280.png") });
  await s.context().close();
}

// ── U8: phone width and dark mode ──────────────────────────────────────────────────────────────────────────────────────
for (const scheme of ["light", "dark"]) {
  for (const w of [1280, 390]) {
    const tag = `${scheme}-${w}`;
    const p = await openAs(NO, NYS.id, { viewport: { width: w, height: w === 390 ? 844 : 900 }, colorScheme: scheme, query: "?tab=nysfpf" });
    await p.getByTestId("nys-fpf-panel").waitFor({ timeout: 30000 });
    await p.getByTestId(`nys-fpf-row-${HALE}`).waitFor({ timeout: 30000 });
    if (w === 390) {
      const sw = await p.evaluate(() => document.documentElement.scrollWidth);
      const outside = await p.getByTestId(`nys-fpf-row-${ORTIZ}`).locator("input, select, button").evaluateAll((els, width) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.left < 0 || r.right > width + 1; }).length, w);
      check(`U8a ${tag}. phone: the page is no wider than the screen (${sw} vs ${w}) and every field of a row is inside it`, sw <= w + 1 && outside === 0, `outside=${outside}`);
      const [dayBox, nightBox] = [await p.getByTestId(f(ORTIZ, "shift_wd_day")).boundingBox(), await p.getByTestId(f(ORTIZ, "shift_wd_night")).boundingBox()];
      check(`U8c ${tag}. phone: a shift line (Weekday Day, Evening, Night) stays on one line`, !!dayBox && !!nightBox && Math.abs(dayBox.y - nightBox.y) < 4, `${dayBox?.y} vs ${nightBox?.y}`);
    }
    if (scheme === "dark") {
      await p.getByTestId(f(ADAMS, "major")).fill("MRN 12345678");
      await p.getByTestId(`nys-fpf-save-${ADAMS}`).click();
      await p.getByTestId(`nys-fpf-error-${ADAMS}`).waitFor({ timeout: 15000 });
      const ks = [
        ["intro", await contrast(p.getByTestId("nys-fpf-intro"))],
        ["note", await contrast(p.getByTestId(`nys-fpf-from-staff-${ORTIZ}`))],
        ["department note", await contrast(p.getByTestId(f(ORTIZ, "department-note")))],
        ["select", await contrast(p.getByTestId(f(HALE, "fpf_job_title")))],
        ["unsaved", await contrast(p.getByTestId(`nys-fpf-unsaved-${ADAMS}`))],
        ["refusal", await contrast(p.getByTestId(`nys-fpf-error-${ADAMS}`))],
      ];
      check(`U8b ${tag}. dark: the intro, the notes, a select, the unsaved line and the refusal read at 4.5:1 or better (${ks.map(([s, k]) => `${s} ${k.toFixed(2)}`).join(", ")})`, ks.every(([, k]) => k >= 4.5));
      await p.getByTestId(f(ADAMS, "major")).fill("");
    }
    await p.getByTestId(`nys-fpf-row-${HALE}`).scrollIntoViewIfNeeded();
    await p.screenshot({ path: path.join(OUT, `nys-fpf-${tag}.png`) });
    await p.context().close();
  }
}

check("no page errors", errors.length === 0, errors.join(" | ").slice(0, 400));
await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
