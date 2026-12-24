// scripts/verify-cms209-lines-ui.mjs
// Gate 3 step 8 receipt for the CMS 209 lines (Michael 2026-12-23). On VeritaStaff: the readiness banner names a second
// laboratory director and someone who left with no date on file, with the TC/TS item, under a heading that counts them; with
// only TC/TS items the heading keeps its old words; Generate CMS 209 downloads the PDF (one line per person, a line for
// each TC/TS specialty).
// Runs against a LOCAL production build on a scratch database, with made-up people (it registers people and provisions a
// lab, so it refuses any other host). Usage:
//   PW_BASE=http://localhost:5199 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-cms209-lines-ui.mjs
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5199", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required: this check marks made-up people as having left, directly in a scratch database.");
fs.mkdirSync(OUT, { recursive: true });
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  try { return await r.json(); } catch { return {}; }
};
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `cms209-lines-${name}.png`), fullPage: false });

const stamp = Date.now();
const email = `c209ui-owner-${stamp}@example.test`;
const owner = await call("POST", "/api/auth/register", { email, password: ["Lines", "ui", "77!"].join("-"), name: "Made Up Owner", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up 209 UI Lab", plan: "hospital" })).labId;
const L = `/api/labs/${labId}`;
await call("POST", `${L}/staff/lab`, { labName: "Made-up 209 UI Lab", cliaNumber: "99D9999996", accreditationBody: "CLIA_ONLY", complexity: "high" }, owner.token);
const add = async (last, roles) => (await call("POST", `${L}/staff/employees`, { lastName: last, firstName: "Made", title: "Made-up Tech", highestComplexity: "H", performsTesting: true, hireDate: "2019-03-01", roles: roles.map((r) => ({ specialtyNumber: null, ...r })) }, owner.token)).id;
await add("Director", [{ role: "LD" }, { role: "TS", specialtyNumber: 7 }]);
const second = await add("Seconded", [{ role: "LD" }, { role: "TP" }]);
await add("Crane", [{ role: "TC", specialtyNumber: 7 }, { role: "TC", specialtyNumber: 8 }, { role: "TS", specialtyNumber: 8 }, { role: "GS" }, { role: "TP" }]);
const nodate = await add("Nodate", [{ role: "GS" }, { role: "TP" }]);
const blank = await add("Blanktc", [{ role: "TC" }]);
const sdb = new Database(process.env.SCRATCH_DB);
sdb.prepare("UPDATE staff_employees SET status = 'terminated', terminated_at = NULL WHERE id = ?").run(nodate);
sdb.prepare("UPDATE labs SET medical_director_name = ? WHERE id = ?").run("Made Director", labId);

const browser = await chromium.launch();
const errors = [];
const open = async (opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 950 }, colorScheme: opts.colorScheme || "light", acceptDownloads: true });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${BASE}/`);
  const me = await call("GET", "/api/auth/me", undefined, owner.token);
  await page.evaluate(([tk, u, scheme]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); if (scheme) localStorage.setItem("theme", scheme); }, [owner.token, me.user ?? me, opts.colorScheme || null]);
  return page;
};

// 1. the banner names all three items
const page = await open();
await page.goto(`${BASE}/labs/${labId}/veritastaff-app`, { waitUntil: "networkidle" });
const banner = page.getByTestId("cms209-gaps-banner");
await banner.waitFor({ timeout: 20000 });
await banner.scrollIntoViewIfNeeded();
const text = await banner.innerText();
check("1a. heading counts the three items in plain words", /3 items need attention before the CMS 209 is complete/.test(text), text);
check("1b. the second laboratory director is named, the designated one is not", /LD\s+Seconded, Made: only one person may be listed as the laboratory director/.test(text) && !/Director, Made/.test(text), text);
check("1c. someone who left with no date is named with their positions and what to add", /GS, TP\s+Nodate, Made: left the laboratory with no date on file.*add the date they left/s.test(text), text);
check("1d. the TC with no specialty is still listed", /TC\s+Blanktc, Made: no specialty number assigned/.test(text), text);
await shot(page, "banner-light");

// 2. Generate CMS 209 downloads the PDF
const button = page.getByRole("button", { name: /Generate CMS 209/ });
const [download] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), button.click()]);
const pdfPath = path.join(OUT, "cms209-lines-download.pdf");
await download.saveAs(pdfPath);
const head = fs.readFileSync(pdfPath).subarray(0, 5).toString();
check("2. Generate CMS 209 downloads a PDF", head === "%PDF-" && /CMS_209_99D9999996_/.test(download.suggestedFilename()), `${head} ${download.suggestedFilename()}`);

// 3. dark mode and a phone
const dark = await open({ colorScheme: "dark" });
await dark.goto(`${BASE}/labs/${labId}/veritastaff-app`, { waitUntil: "networkidle" });
await dark.getByTestId("cms209-gaps-banner").waitFor({ timeout: 20000 });
await dark.getByTestId("cms209-gaps-banner").scrollIntoViewIfNeeded();
await shot(dark, "banner-dark");
const phone = await open({ viewport: { width: 375, height: 812 } });
await phone.goto(`${BASE}/labs/${labId}/veritastaff-app`, { waitUntil: "networkidle" });
await phone.getByTestId("cms209-gaps-banner").waitFor({ timeout: 20000 });
await phone.getByTestId("cms209-gaps-banner").scrollIntoViewIfNeeded();
check("3. phone: no sideways scroll with the banner", await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
await shot(phone, "banner-phone");

// 4. only TC/TS items: the heading keeps its old words
sdb.prepare("DELETE FROM staff_roles WHERE employee_id = ? AND role = 'LD'").run(second);
sdb.prepare("UPDATE staff_employees SET terminated_at = '2025-06-01' WHERE id = ?").run(nodate);
const again = await open();
await again.goto(`${BASE}/labs/${labId}/veritastaff-app`, { waitUntil: "networkidle" });
await again.getByTestId("cms209-gaps-banner").waitFor({ timeout: 20000 });
const t2 = await again.getByTestId("cms209-gaps-banner").innerText();
check("4. with only a TC/TS item, the heading keeps its TC/TS words", /1 TC\/TS assignment need a specialty before the CMS 209 is complete/.test(t2) && /Blanktc, Made/.test(t2) && !/Seconded|Nodate/.test(t2), t2);
check("5. no page errors", errors.length === 0, errors.join(" | "));
void blank;
await browser.close();
sdb.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
