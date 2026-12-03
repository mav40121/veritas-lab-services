// scripts/verify-veritascan-cola-refs-ui.mjs
//
// Browser receipt (Gate 3 step 8) for the checked COLA criteria on VeritaScan's built-in items (owner pick 2026-12-03, after
// BUG-191; shared/accreditorRefs.ts SCAN_ITEM_REFS). On a local build with a scratch DB and made-up rows written through the
// app's own routes, never production:
//   C1. VeritaScan, a COLA lab: item 3 shows "COLA QC 16, QC 28, QC 25" with no tooltip
//   C2. no "COLA Being verified" anywhere on the screen
//   C3. phone width (390): no sideways scroll
//   C4. dark mode: the COLA badge reads at 4.5:1 or better
//   C5. the Inspection Proof COLA tab: item 3 lists its codes, item 33 (no COLA criterion) is not in scope, no "being verified" note
//   C6. the Full Report PDF, downloaded from the screen's own button: one page rendered to PNG and read; item 3's row
//       prints its codes, item 33's prints none
//   C7. a CAP and AABB lab: item 3 still shows "AABB Being verified", and no COLA badge (the lab isn't COLA's)
// Light and dark screenshots at 1280 and 390 wide, and the rendered PDF page, go to OUT.
// Run: PW_BASE=http://127.0.0.1:5307 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-veritascan-cola-refs-ui.mjs
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
fs.mkdirSync(OUT, { recursive: true });
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid; } finally { db.close(); } };
const pw = ["Cola", "Checked", "26!"].join("-");
const stamp = Date.now();
const ITEM3 = "QC 16, QC 28, QC 25";

const call = async (method, p, body, token, lab) => {
  const r = await fetch(BASE + p, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const register = async (tag, name) => {
  const email = `colarefs-ui-${tag}-${stamp}@example.com`;
  const reg = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  const id = Number(sql("SELECT id FROM users WHERE email = ?", email)?.id);
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", id);
  return { email, token: reg.body.token, id };
};

// ── Fixture: a made-up COLA lab and a made-up CAP and AABB lab (the screen's choices), a scan in each ──
let cliaNo = 0;
const lab = async (owner, name, flags) => {
  const id = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: name, plan: "hospital" })).body.labId;
  sql(`UPDATE labs SET has_completed_onboarding = 1, clia_number = '00D${String((stamp + ++cliaNo) % 1e7).padStart(7, "0")}', accreditation_tjc = 0, accreditation_cap = ?, accreditation_cola = ?, accreditation_aabb = ? WHERE id = ?`, flags.cap ? 1 : 0, flags.cola ? 1 : 0, flags.aabb ? 1 : 0, id);
  return id;
};
const OWNER = await register("owner", "Made-up Owner Lind");
const LAB = await lab(OWNER, "Made-up Office Lab", { cola: true });
const scan = (await call("POST", `/api/labs/${LAB}/veritascan/scans`, { name: "Made-up Readiness 2027" }, OWNER.token, LAB)).body.id;
const BBO = await register("bb", "Made-up Owner Reyes");
const BB = await lab(BBO, "Made-up Transfusion Lab", { cap: true, aabb: true });
const scanBB = (await call("POST", `/api/labs/${BB}/veritascan/scans`, { name: "Made-up Readiness 2027" }, BBO.token, BB)).body.id;
check("setup: a made-up COLA lab and a CAP and AABB lab, a scan in each", LAB > 0 && scan > 0 && BB > 0 && scanBB > 0, JSON.stringify({ LAB, scan, BB, scanBB }));

let browser;
try { browser = await chromium.launch(); } catch (e) { console.log(`INFO  bundled Chromium didn't start (${String(e.message || e).split("\n")[0]}); using channel chrome`); browser = await chromium.launch({ channel: "chrome" }); }
const openAs = async (who, labId, p, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 900 }, colorScheme: opts.colorScheme || "light", acceptDownloads: true });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, tk]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${tk}` } })).json(), [BASE, who.token]);
  await page.evaluate(([tk, usr, l]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(usr.user || usr)); localStorage.setItem("veritas_active_lab_id", String(l)); }, [who.token, me, labId]);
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
  for (let i = 0; i < n; i++) await buttons.first().click(); // each click turns the button into "Hide citations"
};
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

for (const scheme of ["light", "dark"]) {
  for (const width of [1280, 390]) {
    const viewport = { width, height: width === 390 ? 844 : 900 };
    const tag = `${scheme}-${width}`;
    const p = await openAs(OWNER, LAB, `/labs/${LAB}/veritascan-app/${scan}`, { viewport, colorScheme: scheme });
    await showCitations(p);
    const cola3 = p.getByTestId("ref-cola-3");
    const c3 = (await cola3.innerText()).trim();
    check(`C1 ${tag}. item 3 shows "COLA ${ITEM3}" with no tooltip`, c3 === `COLA ${ITEM3}` && !(await cola3.getAttribute("title")), c3);
    const body = await p.locator("body").innerText();
    check(`C2 ${tag}. no "COLA Being verified" on the screen`, !body.includes("COLA Being verified"));
    if (width === 390) check(`C3 ${tag}. no sideways scroll`, await noSideScroll(p));
    if (scheme === "dark") { const k = await contrast(cola3); check(`C4 ${tag}. the COLA badge reads at 4.5:1 or better (${k.toFixed(2)})`, k >= 4.5); }
    await cola3.scrollIntoViewIfNeeded();
    await p.screenshot({ path: path.join(OUT, `veritascan-cola-${tag}.png`), fullPage: false });

    if (tag === "light-1280") {
      // C6: the Full Report, from the screen's own button
      const [dl] = await Promise.all([p.waitForEvent("download", { timeout: 120000 }), p.getByRole("button", { name: /^Full (Report|PDF)$/ }).first().click()]);
      const pdfPath = path.join(OUT, "veritascan-full-report.pdf");
      await dl.saveAs(pdfPath);
      const py = [
        "import sys, json, re, fitz",
        "sys.stdout.reconfigure(encoding='utf-8')",
        "d = fitz.open(sys.argv[1])",
        "flat = re.sub(r'\\s+', ' ', re.sub(r'-\\n', '-', ' '.join(pg.get_text() for pg in d)))",
        "n = next((i for i, pg in enumerate(d) if 'Levey-Jennings' in pg.get_text()), 1)",
        "d[n].get_pixmap(dpi=110).save(sys.argv[2])",
        "print(json.dumps({'pages': len(d), 'page': n + 1, 'flat': flat}))",
      ].join("\n");
      const png = path.join(OUT, "pdf-veritascan-full-page.png");
      const r = JSON.parse(execFileSync("python", ["-E", "-c", py, pdfPath, png]).toString("utf8"));
      const row = (q, next) => { const a = r.flat.indexOf(q); const b = r.flat.indexOf(next, a + 1); return a < 0 ? "" : r.flat.slice(a, b > a ? b : a + 400); };
      const row3 = row("Levey-Jennings charts", "Corrective action documented whenever QC results");
      const row33 = row("Waived tests excluded from calibration verification", "Calibration verification records retained");
      console.log(`INFO  PDF page ${r.page} of ${r.pages} rendered to ${png}`);
      console.log(`INFO  item 3 row: ${row3.slice(0, 200)}`);
      console.log(`INFO  item 33 row: ${row33.slice(0, 200)}`);
      check("C6. the Full Report PDF: item 3's row prints its codes; item 33's prints no COLA code; no Being verified", row3.includes(ITEM3) && !r.flat.includes("Being verified") && row33.length > 0 && !/\b[A-Z]{2,5} \d/.test(row33.replace("Waived tests excluded from calibration verification", "")) && fs.existsSync(png), `${row3.slice(0, 160)} || ${row33.slice(0, 160)}`);
    }
    await p.context().close();
  }
}

// C5 Inspection Proof, COLA tab
const ip = await openAs(OWNER, LAB, `/labs/${LAB}/veritascan/inspection-proof`);
await ip.getByTestId("tab-cola").click();
await ip.getByTestId("row-item-3").waitFor({ timeout: 60000 });
const row3 = await ip.getByTestId("row-item-3").innerText();
const has33 = await ip.getByTestId("row-item-33").count();
const note = await ip.getByTestId("note-unverified-cola").count();
check("C5. the Inspection Proof COLA tab: item 3 lists its codes, item 33 is out of scope, no being-verified note", row3.includes(ITEM3) && has33 === 0 && note === 0 && !/Being verified/.test(row3), `${row3.slice(0, 120)} | 33:${has33} note:${note}`);
await ip.screenshot({ path: path.join(OUT, "inspection-proof-cola-light-1280.png") });
await ip.context().close();

// C7 a CAP and AABB lab: AABB stays hidden
const bb = await openAs(BBO, BB, `/labs/${BB}/veritascan-app/${scanBB}`);
await showCitations(bb);
const a3 = (await bb.getByTestId("ref-aabb-3").innerText()).trim();
const colaBadges = await bb.locator('[data-testid^="ref-cola-"]').count();
check("C7. a CAP and AABB lab: item 3 shows \"AABB Being verified\" and no COLA badge", a3 === "AABB Being verified" && colaBadges === 0, `${a3} | ${colaBadges}`);
await bb.getByTestId("ref-aabb-3").scrollIntoViewIfNeeded();
await bb.screenshot({ path: path.join(OUT, "veritascan-aabb-light-1280.png") });
await bb.context().close();

await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
