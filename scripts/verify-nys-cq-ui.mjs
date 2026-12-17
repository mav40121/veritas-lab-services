// scripts/verify-nys-cq-ui.mjs
//
// Browser receipt (Gate 3 step 8) for NYS CLEP PR 3 (Michael 2026-12-17, Q59 = 1): the NYS certificates tab on VeritaStaff
// (client/src/components/NysCqPanel.tsx, server/nysCq.ts). On a scratch DB with made-up labs and people written through the
// app's own routes, never production:
//   U1. NYS-CLEP lab: the "NYS certificates" tab is there; it opens the panel with the 58-6.2(e) transition notice (the lab's today
//       is before January 1, 2027) and nothing entered
//   U2. adding a laboratory director certificate through the form: the row reads Current, apply-by 60 days before expiration
//   U3. adding a technical director certificate with categories 6 and 15, expiring in 100 days: Renewal due, apply-by 45 days
//       before expiration, categories named as the regulation names them
//   U4. entering permit categories 6, 15 and 20: 6 and 15 show the technical director; 20 reads "No unexpired technical director
//       certificate on file here"
//   U5. removing needs a reason (the button stays off until one is typed); removed, the row leaves the list
//   U6. CLIA lab: no tab, no certificate wording, and ?tab=nyscq opens the roster
//   U7. phone width (390): the panel adds no sideways scroll to the page, and certificates show as cards (the table, cut off at
//       the card's edge on a phone, shows from 768 wide), each inside the screen with its whole category names
//   U8. dark mode: the status badges and the red coverage line read at 4.5:1 or better
// Light and dark screenshots at 1280 and 390 wide go to OUT.
// Run: PW_BASE=http://127.0.0.1:5307 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-nys-cq-ui.mjs
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required.");
fs.mkdirSync(OUT, { recursive: true });
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid; } finally { db.close(); } };
const pw = ["Nys", "Cq", "Made", "Up", "17!"].join("-");
const stamp = Date.now();
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const call = async (method, p, body, token, lab) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const register = async (tag, name) => {
  const email = `nyscq-ui-${tag}-${stamp}@example.com`;
  const reg = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  const id = Number(sql("SELECT id FROM users WHERE email = ?", email)?.id);
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", id);
  return { email, token: reg.body.token, id };
};
let cliaNo = 0;
const lab = async (owner, name, regime, people) => {
  const id = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: name, plan: "hospital" })).body.labId;
  sql(`UPDATE labs SET has_completed_onboarding = 1, clia_number = '00D${String((stamp + ++cliaNo) % 1e7).padStart(7, "0")}', primary_regime = ? WHERE id = ?`, regime, id);
  const setup = await call("POST", `/api/labs/${id}/staff/lab`, { labName: name }, owner.token, id);
  const ids = [];
  for (const [firstName, lastName] of people) ids.push((await call("POST", `/api/labs/${id}/staff/employees`, { firstName, lastName, performsTesting: false }, owner.token, id)).body?.id);
  return { id, setup: setup.status, ids };
};
const NO = await register("nys", "Made-up Owner Hollis");
const NYS = await lab(NO, "Made-up Upstate Lab", "NYS-CLEP", [["Jordan", "Hale"], ["Priya", "Nandakumar"], ["Sam", "Ortiz"]]);
const CO = await register("clia", "Made-up Owner Brandt");
const CLIA = await lab(CO, "Made-up Midwest Lab", "CLIA", [["Alex", "Rivera"]]);
check("setup: a made-up NYS-CLEP lab with three people and a made-up CLIA lab with one, through the app's routes",
  NYS.id > 0 && CLIA.id > 0 && NYS.setup === 200 && NYS.ids.filter(Boolean).length === 3 && CLIA.ids.filter(Boolean).length === 1, JSON.stringify({ NYS, CLIA }));
const today = (await call("GET", `/api/labs/${NYS.id}/nys-cq`, undefined, NO.token, NYS.id)).body?.today;
check("setup: the lab's today", /^\d{4}-\d{2}-\d{2}$/.test(String(today)), String(today));

let browser;
try { browser = await chromium.launch(); } catch (e) { console.log(`INFO  bundled Chromium didn't start; using channel chrome`); browser = await chromium.launch({ channel: "chrome" }); }
const errors = [];
const openAs = async (who, labId, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 900 }, colorScheme: opts.colorScheme || "light" });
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
const rowOf = (page, name) => page.locator("[data-testid^='nys-cq-row-']", { hasText: name }).first();

// ── U1 to U5: the NYS lab, light, 1280 wide ────────────────────────────────────────────────────────────────────────────
{
  const p = await openAs(NO, NYS.id);
  const tab = p.getByTestId("staff-tab-nyscq");
  check("U1a. NYS lab: the NYS certificates tab is on VeritaStaff", (await tab.count()) === 1);
  await tab.click();
  await p.getByTestId("nys-cq-panel").waitFor({ timeout: 30000 });
  const notice = p.getByTestId("nys-cq-transition");
  check("U1b. the 58-6.2(e) transition notice shows (the lab's today is before January 1, 2027)", today < "2027-01-01" ? (await notice.count()) === 1 && /January 1, 2027/.test(await notice.innerText()) : (await notice.count()) === 0);
  check("U1c. nothing entered: no certificates and the permit categories not entered", (await p.getByTestId("nys-cq-empty").count()) === 1 && (await p.getByTestId("nys-cq-permit-empty").count()) === 1);
  await p.screenshot({ path: path.join(OUT, "nys-cq-empty-light-1280.png") });

  // U2: laboratory director
  await p.getByTestId("nys-cq-add").click();
  await p.getByTestId("nys-cq-form-person").selectOption({ label: "Jordan Hale" });
  await p.getByTestId("nys-cq-form-type").selectOption("LD");
  await p.getByTestId("nys-cq-form-number").fill("MADE-UP-LD-0001");
  await p.getByTestId("nys-cq-form-issued").fill(addDays(today, -330));
  await p.getByTestId("nys-cq-form-expires").fill(addDays(today, 400));
  check("U2a. a laboratory director certificate shows no category list", (await p.getByTestId("nys-cq-form-cats").count()) === 0);
  await p.getByTestId("nys-cq-form-save").click();
  const ldRow = rowOf(p, "Jordan Hale");
  await ldRow.waitFor({ timeout: 15000 });
  const ldText = await text(ldRow);
  check(`U2b. the row reads Laboratory director, expires ${addDays(today, 400)}, apply by ${addDays(today, 340)} (60 days), Current`,
    ldText.includes("Laboratory director") && ldText.includes(addDays(today, 400)) && ldText.includes(addDays(today, 340)) && ldText.includes("58-6.2(c)") && ldText.includes("Current"), ldText);

  // U3: technical director, categories 6 and 15
  await p.getByTestId("nys-cq-add").click();
  await p.getByTestId("nys-cq-form-person").selectOption({ label: "Priya Nandakumar" });
  await p.getByTestId("nys-cq-form-type").selectOption("TD");
  await p.getByTestId("nys-cq-form-expires").fill(addDays(today, 100));
  await p.getByTestId("nys-cq-form-cats-15").click();
  await p.getByTestId("nys-cq-form-cats-6").click();
  await p.getByTestId("nys-cq-form-save").click();
  const tdRow = rowOf(p, "Priya Nandakumar");
  await tdRow.waitFor({ timeout: 15000 });
  const tdText = await text(tdRow);
  check(`U3. the row reads Technical director, (6) Blood pH and Gases... and (15) Hematology, apply by ${addDays(today, 55)} (45 days), Renewal due`,
    tdText.includes("Technical director") && tdText.includes("(6) Blood pH and Gases, Clinical Chemistry, Endocrinology, or Fetal Defect Markers") && tdText.includes("(15) Hematology")
    && tdText.indexOf("(6)") < tdText.indexOf("(15)") && tdText.includes(addDays(today, 55)) && tdText.includes("58-6.4(d)") && tdText.includes("Renewal due"), tdText);

  // U4: permit categories 6, 15, 20
  await p.getByTestId("nys-cq-edit-permit").click();
  for (const k of ["6", "15", "20"]) await p.getByTestId(`nys-cq-permit-picker-${k}`).click();
  await p.getByTestId("nys-cq-save-permit").click();
  await p.getByTestId("nys-cq-coverage").waitFor({ timeout: 15000 });
  const c6 = await text(p.getByTestId("nys-cq-coverage-6")), c15 = await text(p.getByTestId("nys-cq-coverage-15")), c20 = await text(p.getByTestId("nys-cq-coverage-20"));
  check("U4a. categories 6 and 15 show Priya Nandakumar (Renewal due)", c6.includes("Priya Nandakumar") && c6.includes("Renewal due") && c15.includes("Priya Nandakumar"), `${c6} | ${c15}`);
  check("U4b. category 20 reads 'No unexpired technical director certificate on file here'", c20.includes("No unexpired technical director certificate on file here"), c20);
  check("U4c. wide screen: the table shows and the phone cards are hidden", await rowOf(p, "Priya Nandakumar").isVisible() && !(await p.getByTestId("nys-cq-cards").isVisible()));

  // U5: remove, with a reason
  await p.getByTestId("nys-cq-remove-" + (await ldRow.getAttribute("data-testid")).replace("nys-cq-row-", "")).click();
  const confirm = p.getByTestId("nys-cq-remove-confirm");
  check("U5a. Remove stays off until a reason is typed", await confirm.isDisabled());
  await p.getByTestId("nys-cq-remove-reason").fill("Made-up: entered for the receipt");
  await confirm.click();
  await p.locator("[data-testid^='nys-cq-row-']", { hasText: "Jordan Hale" }).first().waitFor({ state: "detached", timeout: 15000 });
  const kept = sql("SELECT removed_reason FROM nys_cq_certificates WHERE certificate_number = 'MADE-UP-LD-0001'");
  check("U5b. removed: the row leaves the list and stays on file with the reason", (await p.locator("[data-testid^='nys-cq-row-']", { hasText: "Jordan Hale" }).count()) === 0 && kept?.removed_reason === "Made-up: entered for the receipt", JSON.stringify(kept));
  // Put a laboratory director certificate back for the remaining screenshots.
  await call("POST", `/api/labs/${NYS.id}/nys-cq/certificates`, { staff_employee_id: NYS.ids[0], cq_type: "LD", certificate_number: "MADE-UP-LD-0002", issued_date: addDays(today, -330), expiration_date: addDays(today, 400) }, NO.token, NYS.id);
  await p.context().close();
}

// ── U6: the CLIA lab ───────────────────────────────────────────────────────────────────────────────────────────────────
{
  const c = await openAs(CO, CLIA.id);
  const body = await c.locator("body").innerText();
  check("U6a. CLIA lab: no NYS certificates tab and no certificate-of-qualification wording", (await c.getByTestId("staff-tab-nyscq").count()) === 0 && !/certificates? of qualification|NYS certificates/i.test(body));
  await c.screenshot({ path: path.join(OUT, "nys-cq-clia-light-1280.png") });
  await c.context().close();
  const d = await openAs(CO, CLIA.id, { query: "?tab=nyscq" });
  check("U6b. CLIA lab: ?tab=nyscq opens the roster, not the panel", (await d.getByTestId("nys-cq-panel").count()) === 0 && (await d.getByRole("button", { name: "Add Employee" }).count()) >= 1);
  await d.context().close();
}

// ── U7, U8: phone width and dark mode ──────────────────────────────────────────────────────────────────────────────────
for (const scheme of ["light", "dark"]) {
  for (const w of [1280, 390]) {
    const tag = `${scheme}-${w}`;
    const p = await openAs(NO, NYS.id, { viewport: { width: w, height: w === 390 ? 844 : 900 }, colorScheme: scheme, query: "?tab=nyscq" });
    await p.getByTestId("nys-cq-panel").waitFor({ timeout: 30000 });
    if (w === 390) {
      const sw = await p.evaluate(() => document.documentElement.scrollWidth);
      check(`U7a ${tag}. phone: the page is no wider than the screen (${sw} vs ${w})`, sw <= w + 1);
      const card = p.locator("[data-testid^='nys-cq-card-']:visible", { hasText: "Priya Nandakumar" }).first();
      const cardText = (await card.count()) ? (await card.innerText()).replace(/\s+/g, " ") : "";
      const box = (await card.count()) ? await card.boundingBox() : null;
      check(`U7b ${tag}. phone: cards instead of the table; the card shows the whole category names, the dates and Renewal due, inside the screen`,
        !(await rowOf(p, "Priya Nandakumar").isVisible()) && cardText.includes("(6) Blood pH and Gases, Clinical Chemistry, Endocrinology, or Fetal Defect Markers")
        && cardText.includes("(15) Hematology") && cardText.includes(addDays(today, 55)) && cardText.includes("Renewal due") && !!box && box.x >= 0 && box.x + box.width <= w + 1, cardText.slice(0, 300));
    }
    if (scheme === "dark") {
      const ks = [];
      for (const s of ["current", "renewal_due"]) { const b = p.locator(`[data-testid="nys-cq-status-${s}"]:visible`); if (await b.count()) ks.push([s, await contrast(b.first())]); }
      const red = p.getByText("No unexpired technical director certificate on file here").first();
      ks.push(["uncovered", (await red.count()) ? await contrast(red) : 0]);
      check(`U8 ${tag}. dark: badges and the red coverage line read at 4.5:1 or better (${ks.map(([s, k]) => `${s} ${k.toFixed(2)}`).join(", ")})`, ks.length === 3 && ks.every(([, k]) => k >= 4.5));
    }
    await p.screenshot({ path: path.join(OUT, `nys-cq-nys-${tag}.png`), fullPage: true });
    await p.context().close();
  }
}

check("no page errors", errors.length === 0, errors.join(" | ").slice(0, 400));
await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
