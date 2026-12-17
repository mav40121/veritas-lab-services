// scripts/verify-veritascan-clep-ui.mjs
//
// Browser receipt (Gate 3 step 8) for NYS PR 1 (Michael 2026-12-17, Q55 = 1): VeritaScan's CLEP references, shown only to a
// laboratory whose jurisdiction is NYS DOH / CLEP and labeled pending review (shared/clepRefs.ts). The committed data holds
// no CLEP reference until Michael's reviewed workbook is applied, so this runs on a LOCAL build made after applying a
// made-up fixture to a working copy (never committed):
//   python scripts/apply-veritascan-clep-refs.py --json <fixture>     with {"1": "QC S3; QC S5", "2": "QC S3", "21": "QC S9"}
// then build, run this, and put the data file back (git checkout client/src/lib/veritaScanData.ts).
// On a scratch DB with made-up labs written through the app's own routes, never production:
//   N1. a NYS-CLEP lab: item 1 shows "CLEP QC S3, QC S5 (pending review)" with a pending-review tooltip; item 3 shows none
//   L1. a CLIA lab with the same accreditors: no CLEP badge, and the screen never says CLEP
//   N3. phone width (390): no sideways scroll on the NYS lab
//   N4. dark mode: the CLEP badge reads at 4.5:1 or better
//   N6. the NYS lab's Full Report, downloaded from the screen's own button: the jurisdiction note says pending review, item
//       1's row prints "QC S3, QC S5"
//   L6. the CLIA lab's Full Report never says CLEP
// Light and dark screenshots at 1280 and 390 wide, and a rendered PDF page, go to OUT.
// Run: PW_BASE=http://127.0.0.1:5307 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-veritascan-clep-ui.mjs
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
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
const pw = ["Clep", "Made", "Up", "17!"].join("-");
const stamp = Date.now();
const ITEM1 = "QC S3, QC S5";

const call = async (method, p, body, token, lab) => {
  const r = await fetch(BASE + p, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const register = async (tag, name) => {
  const email = `clep-ui-${tag}-${stamp}@example.com`;
  const reg = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  const id = Number(sql("SELECT id FROM users WHERE email = ?", email)?.id);
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", id);
  return { email, token: reg.body.token, id };
};

// ── Fixture: a made-up NYS-CLEP lab and a made-up CLIA lab, both TJC and CAP, a scan in each ──
let cliaNo = 0;
const lab = async (owner, name, regime) => {
  const id = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: name, plan: "hospital" })).body.labId;
  sql(`UPDATE labs SET has_completed_onboarding = 1, clia_number = '00D${String((stamp + ++cliaNo) % 1e7).padStart(7, "0")}', accreditation_tjc = 1, accreditation_cap = 1, accreditation_cola = 0, accreditation_aabb = 0, primary_regime = ? WHERE id = ?`, regime, id);
  return id;
};
const NO = await register("nys", "Made-up Owner Hollis");
const NYS = await lab(NO, "Made-up Upstate Lab", "NYS-CLEP");
const scanN = (await call("POST", `/api/labs/${NYS}/veritascan/scans`, { name: "Made-up Readiness 2027" }, NO.token, NYS)).body.id;
const CO = await register("clia", "Made-up Owner Brandt");
const CLIA = await lab(CO, "Made-up Midwest Lab", "CLIA");
const scanC = (await call("POST", `/api/labs/${CLIA}/veritascan/scans`, { name: "Made-up Readiness 2027" }, CO.token, CLIA)).body.id;
check("setup: a made-up NYS-CLEP lab and a made-up CLIA lab, TJC and CAP each, a scan in each", NYS > 0 && scanN > 0 && CLIA > 0 && scanC > 0, JSON.stringify({ NYS, scanN, CLIA, scanC }));

let browser;
try { browser = await chromium.launch(); } catch (e) { console.log(`INFO  bundled Chromium didn't start (${String(e.message || e).split("\n")[0]}); using channel chrome`); browser = await chromium.launch({ channel: "chrome" }); }
const errors = [];
const openAs = async (who, labId, p, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 900 }, colorScheme: opts.colorScheme || "light", acceptDownloads: true });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, tk]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${tk}` } })).json(), [BASE, who.token]);
  await page.evaluate(([tk, usr, l, scheme]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(usr.user || usr)); localStorage.setItem("veritas_active_lab_id", String(l)); localStorage.setItem("theme", scheme); }, [who.token, me, labId, opts.colorScheme || "light"]);
  await page.goto(`${BASE}${p}`, { waitUntil: "networkidle" });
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
const showCitations = async (page, n = 3) => {
  const buttons = page.locator('button[title="Show citations"]');
  await buttons.first().waitFor({ timeout: 60000 });
  for (let i = 0; i < n; i++) await buttons.first().click();
};
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const fullReport = async (page, name, pageText) => {
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), page.getByRole("button", { name: /^Full (Report|PDF)$/ }).first().click()]);
  const pdfPath = path.join(OUT, `${name}.pdf`);
  await dl.saveAs(pdfPath);
  const py = [
    "import sys, json, re, fitz",
    "sys.stdout.reconfigure(encoding='utf-8')",
    "d = fitz.open(sys.argv[1])",
    "flat = re.sub(r'\\s+', ' ', re.sub(r'-\\n', '-', ' '.join(pg.get_text() for pg in d)))",
    "n = next((i for i, pg in enumerate(d) if sys.argv[3] in pg.get_text()), 0)",
    "d[n].get_pixmap(dpi=110).save(sys.argv[2])",
    "print(json.dumps({'pages': len(d), 'page': n + 1, 'flat': flat}))",
  ].join("\n");
  const png = path.join(OUT, `pdf-${name}-page.png`);
  const r = JSON.parse(execFileSync("python", ["-E", "-c", py, pdfPath, png, pageText]).toString("utf8"));
  console.log(`INFO  ${name}: page ${r.page} of ${r.pages} rendered to ${png}`);
  return { ...r, png, row: (q, next) => { const a = r.flat.indexOf(q); const b = r.flat.indexOf(next, a + 1); return a < 0 ? "" : r.flat.slice(a, b > a ? b : a + 400); } };
};

for (const scheme of ["light", "dark"]) {
  for (const width of [1280, 390]) {
    const viewport = { width, height: width === 390 ? 844 : 900 };
    const tag = `${scheme}-${width}`;

    // NYS-CLEP lab
    const p = await openAs(NO, NYS, `/labs/${NYS}/veritascan-app/${scanN}`, { viewport, colorScheme: scheme });
    await showCitations(p);
    const c1 = p.getByTestId("ref-clep-1");
    const t1 = (await c1.count()) ? (await c1.innerText()).replace(/\s+/g, " ").trim() : "";
    const tip = (await c1.count()) ? (await c1.getAttribute("title")) || "" : "";
    const has3 = await p.getByTestId("ref-clep-3").count();
    check(`N1 ${tag}. NYS lab: item 1 shows "CLEP ${ITEM1} (pending review)" with a pending-review tooltip; item 3 shows none`, t1 === `CLEP ${ITEM1} (pending review)` && /Pending review/.test(tip) && has3 === 0, `${t1} | ${tip} | item 3: ${has3}`);
    if (width === 390) check(`N3 ${tag}. NYS lab: no sideways scroll`, await noSideScroll(p));
    if (scheme === "dark" && t1) { const k = await contrast(c1); check(`N4 ${tag}. the CLEP badge reads at 4.5:1 or better (${k.toFixed(2)})`, k >= 4.5); }
    if (t1) await c1.scrollIntoViewIfNeeded();
    await p.screenshot({ path: path.join(OUT, `veritascan-clep-nys-${tag}.png`), fullPage: false });
    if (tag === "light-1280") {
      const r = await fullReport(p, "veritascan-full-report-nys", "Written QC policy");
      const row1 = r.row("Written QC policy documented", "QC performed at required frequency");
      console.log(`INFO  item 1 row: ${row1.slice(0, 220)}`);
      check(`N6. NYS lab's Full Report: the jurisdiction note says pending review; item 1's row prints ${ITEM1}`, /Jurisdiction: New York State \(NYS DOH \/ CLEP\)/.test(r.flat) && /pending review/.test(r.flat) && row1.includes(ITEM1) && fs.existsSync(r.png), row1.slice(0, 200));
    }
    await p.context().close();

    // CLIA lab
    const c = await openAs(CO, CLIA, `/labs/${CLIA}/veritascan-app/${scanC}`, { viewport, colorScheme: scheme });
    await showCitations(c);
    const anyClep = await c.locator('[data-testid^="ref-clep-"]').count();
    const saysClep = /\bCLEP\b/.test(await c.locator("body").innerText());
    check(`L1 ${tag}. CLIA lab: no CLEP badge, and the screen never says CLEP`, anyClep === 0 && !saysClep, `badges ${anyClep}, text ${saysClep}`);
    await c.screenshot({ path: path.join(OUT, `veritascan-clep-clia-${tag}.png`), fullPage: false });
    if (tag === "light-1280") {
      const r = await fullReport(c, "veritascan-full-report-clia", "Written QC policy");
      check("L6. CLIA lab's Full Report never says CLEP", !/CLEP/.test(r.flat) && r.flat.includes("Written QC policy documented"), r.flat.slice(0, 200));
    }
    await c.context().close();
  }
}

check("no page errors", errors.length === 0, errors.join(" | ").slice(0, 400));
await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
