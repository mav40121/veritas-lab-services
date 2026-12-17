// scripts/verify-nys-one-switch-ui.mjs
//
// Browser receipt (Gate 3 step 8) for NYS build PR 0 (Michael Q53 = 1, 2026-12-17). On a local production build with a
// scratch DB and made-up labs and people, never production:
//   U1. a lab whose Laboratory Jurisdiction is NYS DOH / CLEP: VeritaStaff's Edit Lab Setup shows "Also operates under
//       New York State requirements" ticked and locked, with "Set by this lab's Laboratory Jurisdiction (NYS DOH / CLEP)"
//   U2. the same lab: a person who performs testing shows the CLEP competency banner with the HR S8 wording and
//       10 NYCRR 58-1.2(d), and no "biennial"
//   U3. a CLIA lab: the box is unticked and can be changed, there is no jurisdiction note, and no banner
// Screenshots go to OUT.
// Run: PW_BASE=http://localhost:5198 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-nys-one-switch-ui.mjs
import { createRequire } from "node:module";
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
const pw = ["Nys", "One", "53!"].join("-");
const stamp = Date.now();

const call = async (method, p, body, token, lab) => {
  const r = await fetch(BASE + p, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};

// ── Fixture: two made-up labs, one person each ──
const email = `nys1-ui-owner-${stamp}@example.com`;
const reg = await call("POST", "/api/auth/register", { email, password: pw, name: "Made-up Owner Nys", hipaa_acknowledged: true });
const OWNER = { token: reg.body.token, id: Number(sql("SELECT id FROM users WHERE email = ?", email)?.id) };
sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", OWNER.id);
const provision = async (name, clia) => {
  const id = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: name, plan: "hospital" })).body.labId;
  sql("UPDATE labs SET has_completed_onboarding = 1, clia_number = ?, time_zone = 'America/New_York' WHERE id = ?", clia, id);
  return id;
};
const NYS = await provision("Made-up NYS Lab", "33D7790053");
const CLIA = await provision("Made-up CLIA Lab", "22D7790053");
sql("UPDATE labs SET accreditation_tjc = 1 WHERE id = ?", NYS);
const jur = await call("POST", `/api/labs/${NYS}/jurisdiction`, { regime: "NYS-CLEP" }, OWNER.token, NYS);
const person = async (lab) => {
  await call("GET", `/api/labs/${lab}/staff/lab`, undefined, OWNER.token, lab); // seeds the VeritaStaff lab record
  return (await call("POST", `/api/labs/${lab}/staff/employees`, { lastName: "Tester", firstName: "Made", hireDate: "2026-01-15", performsTesting: true, highestComplexity: "H", roles: [] }, OWNER.token, lab)).body;
};
const pNys = await person(NYS);
const pClia = await person(CLIA);
check("setup: NYS-CLEP jurisdiction set and a person in each lab", jur.status === 200 && pNys?.id > 0 && pClia?.id > 0, JSON.stringify({ jur: jur.status, a: pNys?.id, b: pClia?.id }));

let browser;
try { browser = await chromium.launch(); } catch (e) { console.log(`INFO  bundled Chromium didn't start (${String(e.message || e).split("\n")[0]}); using channel chrome`); browser = await chromium.launch({ channel: "chrome" }); }
const openAs = async (lab, p) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, tk]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${tk}` } })).json(), [BASE, OWNER.token]);
  await page.evaluate(([tk, usr, l]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(usr.user || usr)); localStorage.setItem("veritas_active_lab_id", String(l)); }, [OWNER.token, me, lab]);
  await page.goto(`${BASE}${p}`, { waitUntil: "networkidle" });
  return page;
};
const shot = (page, name) => page.screenshot({ path: path.join(OUT, name), fullPage: false });

const labSetup = async (lab) => {
  const page = await openAs(lab, `/labs/${lab}/veritastaff-app`);
  await page.getByRole("button", { name: "(Edit Lab)" }).click();
  const box = page.locator('[data-testid="lab-nys-checkbox"]');
  await box.waitFor({ timeout: 30000 });
  await box.scrollIntoViewIfNeeded();
  return { page, box, note: page.locator('[data-testid="lab-nys-from-jurisdiction"]') };
};

try {
  // U1
  const u1 = await labSetup(NYS);
  await shot(u1.page, "u1-nys-lab-setup-locked.png");
  check("U1 NYS lab: the NYS box is ticked", await u1.box.isChecked());
  check("U1 NYS lab: the NYS box is locked", await u1.box.isDisabled());
  check("U1 NYS lab: the note names the jurisdiction", (await u1.note.innerText().catch(() => "")).includes("Set by this lab's Laboratory Jurisdiction (NYS DOH / CLEP)"));

  // U2
  const u2 = await openAs(NYS, `/labs/${NYS}/veritastaff-app/${pNys.id}`);
  const banner = u2.locator('[data-testid="nys-competency-banner"]');
  await banner.waitFor({ timeout: 30000 }).catch(() => {});
  await banner.scrollIntoViewIfNeeded().catch(() => {});
  await shot(u2, "u2-nys-person-banner.png");
  const bt = await banner.innerText().catch(() => "");
  check("U2 NYS lab: the CLEP banner shows on a person who performs testing", bt.includes("New York State CLEP competency requirements apply"), bt.slice(0, 200));
  check("U2 the banner gives HR S8's cadence and authority", bt.includes("at least semiannually during the first year the person tests patient specimens and annually thereafter") && bt.includes("10 NYCRR 58-1.2(d)"));
  check("U2 the banner no longer says biennial or 58-1.10", !/biennial|every 2 years|58-1\.10/i.test(bt));

  // U3
  const u3 = await labSetup(CLIA);
  await shot(u3.page, "u3-clia-lab-setup.png");
  check("U3 CLIA lab: the NYS box is unticked and can be changed", !(await u3.box.isChecked()) && !(await u3.box.isDisabled()));
  check("U3 CLIA lab: no jurisdiction note", (await u3.note.count()) === 0);
  const u3p = await openAs(CLIA, `/labs/${CLIA}/veritastaff-app/${pClia.id}`);
  await u3p.getByText("Made Tester").first().waitFor({ timeout: 30000 }).catch(() => {});
  await shot(u3p, "u3-clia-person-no-banner.png");
  check("U3 CLIA lab: no CLEP banner on the person", (await u3p.locator('[data-testid="nys-competency-banner"]').count()) === 0);
} finally {
  await browser.close();
}
console.log(`\n${passes} PASS, ${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
