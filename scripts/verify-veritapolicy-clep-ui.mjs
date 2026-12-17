// scripts/verify-veritapolicy-clep-ui.mjs
//
// Browser receipt (Gate 3 step 8) for NYS PR 2 (Michael 2026-12-17, Q57): VeritaPolicy's master-list CLEP citations, shown
// only to a laboratory whose jurisdiction is NYS DOH / CLEP and labeled pending review (server/veritapolicyTracker.ts). The
// committed data holds no CLEP citation until Michael's reviewed workbook is applied, so this runs on a LOCAL build made
// after applying a made-up fixture to a working copy (never committed):
//   python scripts/apply-veritapolicy-clep-refs.py --json <fixture>     with {"1": "DR S3; QMS FS", "2": "QMS S5"}
// then build, run this, and put the data file back (save a copy first and copy it back; don't git checkout uncommitted work).
// On a scratch DB with made-up labs written through the app's own routes, never production:
//   P1. a NYS-CLEP lab: policy 1's citations show "NYS CLEP (pending review)" with "DR S3, QMS FS"; policy 3 shows no
//       CLEP chip
//   P2. a CLIA lab with the same accreditors: no "CLEP" anywhere on the screen
//   P3. phone width (390): the NYS lab's page is no wider than the CLIA lab's (no new sideways scroll)
//   P4. dark mode: the chip's text reads at 4.5:1 or better
// Light and dark screenshots at 1280 and 390 wide go to OUT.
// Run: PW_BASE=http://127.0.0.1:5307 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-veritapolicy-clep-ui.mjs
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
const pw = ["Policy", "Clep", "Made", "Up", "17!"].join("-");
const stamp = Date.now();
const LABEL = "NYS CLEP (pending review)", P1 = "DR S3, QMS FS";

const call = async (method, p, body, token, lab) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const register = async (tag, name) => {
  const email = `polclep-ui-${tag}-${stamp}@example.com`;
  const reg = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  const id = Number(sql("SELECT id FROM users WHERE email = ?", email)?.id);
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", id);
  return { email, token: reg.body.token, id };
};
let cliaNo = 0;
const lab = async (owner, name, regime) => {
  const id = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: name, plan: "hospital" })).body.labId;
  sql(`UPDATE labs SET has_completed_onboarding = 1, clia_number = '00D${String((stamp + ++cliaNo) % 1e7).padStart(7, "0")}', accreditation_tjc = 1, accreditation_cap = 1, accreditation_cola = 0, accreditation_aabb = 0, primary_regime = ? WHERE id = ?`, regime, id);
  sql("INSERT OR IGNORE INTO veritapolicy_settings (user_id, lab_id) VALUES (?, ?)", owner.id, id);
  sql("UPDATE veritapolicy_settings SET setup_complete = 1 WHERE lab_id = ?", id);
  return id;
};
const NO = await register("nys", "Made-up Owner Hollis");
const NYS = await lab(NO, "Made-up Upstate Lab", "NYS-CLEP");
const CO = await register("clia", "Made-up Owner Brandt");
const CLIA = await lab(CO, "Made-up Midwest Lab", "CLIA");
check("setup: a made-up NYS-CLEP lab and a made-up CLIA lab, TJC and CAP each, VeritaPolicy set up", NYS > 0 && CLIA > 0, JSON.stringify({ NYS, CLIA }));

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
  await page.goto(`${BASE}/labs/${labId}/veritapolicy-app`, { waitUntil: "networkidle" });
  await page.getByText("Accreditation Body Notification Policy").first().waitFor({ timeout: 60000 });
  return page;
};
const rowText = async (page, name) => (await page.locator("tr", { hasText: name }).first().innerText()).replace(/\s+/g, " ");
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
const width = (page) => page.evaluate(() => document.documentElement.scrollWidth);

for (const scheme of ["light", "dark"]) {
  for (const w of [1280, 390]) {
    const viewport = { width: w, height: w === 390 ? 844 : 900 };
    const tag = `${scheme}-${w}`;
    const p = await openAs(NO, NYS, { viewport, colorScheme: scheme });
    const r1 = await rowText(p, "Accreditation Body Notification Policy");
    const r3 = await rowText(p, "Non-Retaliation and Whistleblower Policy");
    check(`P1 ${tag}. NYS lab: policy 1 shows "${LABEL}" ${P1}; policy 3 shows no CLEP chip`, r1.includes(LABEL) && r1.includes(P1) && !r3.includes("NYS CLEP"), `${r1.slice(0, 260)} || ${r3.slice(0, 160)}`);
    if (scheme === "dark") {
      const chipLabel = p.locator("tr", { hasText: "Accreditation Body Notification Policy" }).first().getByText(LABEL, { exact: true });
      const k = (await chipLabel.count()) ? await contrast(chipLabel.first()) : 0;
      check(`P4 ${tag}. the chip reads at 4.5:1 or better (${k.toFixed(2)})`, k >= 4.5);
    }
    const nysWidth = await width(p);
    await p.locator("tr", { hasText: "Accreditation Body Notification Policy" }).first().scrollIntoViewIfNeeded();
    await p.screenshot({ path: path.join(OUT, `veritapolicy-clep-nys-${tag}.png`), fullPage: false });
    await p.context().close();

    const c = await openAs(CO, CLIA, { viewport, colorScheme: scheme });
    const saysClep = /\bCLEP\b/.test(await c.locator("body").innerText());
    check(`P2 ${tag}. CLIA lab: no "CLEP" anywhere on the screen`, !saysClep);
    const cliaWidth = await width(c);
    if (w === 390) check(`P3 ${tag}. phone: the NYS lab's page is no wider than the CLIA lab's (${nysWidth} vs ${cliaWidth})`, nysWidth <= cliaWidth + 1);
    await c.screenshot({ path: path.join(OUT, `veritapolicy-clep-clia-${tag}.png`), fullPage: false });
    await c.context().close();
  }
}

check("no page errors", errors.length === 0, errors.join(" | ").slice(0, 400));
await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
