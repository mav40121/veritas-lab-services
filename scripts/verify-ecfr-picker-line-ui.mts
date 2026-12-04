// scripts/verify-ecfr-picker-line-ui.mts
//
// Gate 3 step 8 receipt for B25: the line under a CLIA preset in the VeritaCheck study picker, read from the last stored weekly
// comparison with the eCFR. Runs against a LOCAL server on a scratch database (it registers an owner, provisions a lab and runs the
// weekly job into SCRATCH_DB with the saved eCFR responses in tests/fixtures/ecfr and a fake fetch; nothing calls ecfr.gov, nothing
// is emailed), so it refuses any other host:
//   PW_BASE=http://127.0.0.1:<port> SCRATCH_DB=<the server's DB_PATH> OUT=<dir> npx tsx scripts/verify-ecfr-picker-line-ui.mts
// In a real browser:
//   1. before any comparison is stored: no line under the preset (the old gap: the picker said nothing about the eCFR)
//   2. today's eCFR: "Matches the eCFR as of December 2, 2026" under Sodium; light, dark, phone
//   3. an eCFR that changed Sodium: "The eCFR changed on July 11, 2024; Veritas is reviewing" under Sodium, Potassium still matches;
//      light, dark, phone
//   4. the page calls only GET /api/veritacheck/ecfr-clia-status for it (never the eCFR), no page errors, no failed calls
import { createRequire } from "node:module";
import path from "node:path";
import { ecfrCliaDeps, ecfrCliaMailer, runWeeklyEcfrCliaCheck } from "../server/ecfrCliaCheck";
import { SAVED, fixtureFetch, withCriterion } from "../tests/integration/ecfrFixture";

const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://127.0.0.1:5217", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("This check writes data, so it runs on a local server only.");
if (!process.env.SCRATCH_DB) throw new Error("SCRATCH_DB is required.");
let failures = 0, passes = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const call = async (method: string, p: string, body?: unknown) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j: any = {}; try { j = await r.json(); } catch { /* not JSON */ }
  return j;
};
const scratch = <T>(fn: (d: any) => T): T => { const d = new Database(process.env.SCRATCH_DB); try { return fn(d); } finally { d.close(); } };
const mailed: any[] = [];
ecfrCliaMailer.send = async (m) => { mailed.push(m); };
// The real weekly job, writing into the server's scratch database, reading the saved eCFR through a fake fetch.
const runJob = async (xml?: string) => {
  const f = fixtureFetch({ xml });
  ecfrCliaDeps.fetch = f;
  const d = new Database(process.env.SCRATCH_DB);
  try { return { r: await runWeeklyEcfrCliaCheck(d), calls: f.calls }; } finally { d.close(); }
};

// ── A made-up lab ─────────────────────────────────────────────────────────────
const email = `ecfr-ui-${Date.now()}@example.test`;
const reg = await call("POST", "/api/auth/register", { email, password: ["Ecfr", "line", "25!"].join("-"), name: "Made Up Director", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up eCFR Line Lab", plan: "hospital" })).labId;
scratch((d) => {
  d.prepare("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE email = ?").run(email);
  d.prepare("UPDATE labs SET has_completed_onboarding = 1, clia_number = '99D9999025' WHERE id = ?").run(labId);
});
check("setup: a made-up owner and lab on the scratch server", !!reg.token && Number(labId) > 0, JSON.stringify(reg).slice(0, 200));

const browser = await chromium.launch();
const pageErrors: string[] = [], failedCalls: string[] = [], statusCalls: string[] = [], outside: string[] = [];
const open = async (opts: { viewport?: { width: number; height: number }; dark?: boolean } = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 950 }, colorScheme: opts.dark ? "dark" : "light" });
  const page = await ctx.newPage();
  page.on("pageerror", (e: any) => pageErrors.push(String(e)));
  page.on("request", (r: any) => { const u = r.url(); if (u.includes("ecfr-clia-status")) statusCalls.push(u); if (/ecfr\.gov/i.test(u)) outside.push(u); });
  page.on("response", (r: any) => { if (r.url().includes("/api/") && r.status() >= 400) failedCalls.push(`${r.status()} ${r.request().method()} ${r.url().replace(BASE, "")}`); });
  await page.goto(`${BASE}/`);
  await page.evaluate(([tk, u]: any) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); }, [reg.token, reg.user]);
  return page;
};
const pickPreset = async (page: any, preset: string) => {
  await page.goto(`${BASE}/labs/${labId}/study/new`, { waitUntil: "networkidle" });
  await page.getByTestId("input-test-name").fill("Made-up Sodium");
  await page.getByTestId("select-study-type").click();
  await page.getByRole("option", { name: /^Calibration Verification \(CLSI EP06\)/i }).click();
  await page.getByTestId("tea-preset-trigger").click();
  await page.getByRole("option", { name: preset, exact: true }).click();
  await page.waitForTimeout(300);
};
const lineOf = async (page: any) => {
  const el = page.getByTestId("tea-ecfr-line");
  return (await el.count()) ? { text: (await el.innerText()).trim(), status: await el.getAttribute("data-ecfr-status") } : null;
};
// The picker at the top of the window, under the sticky header, so the line below it is in the picture on a phone too.
const shot = async (page: any, name: string) => {
  await page.getByTestId("tea-preset-trigger").evaluate((el: any) => el.scrollIntoView({ block: "start" }));
  await page.evaluate(() => window.scrollBy(0, -110));
  await page.waitForTimeout(200);
  const line = page.getByTestId("tea-ecfr-line");
  if (await line.count()) check(`screenshot ${name}: the line is in the picture`, await line.evaluate((el: any) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; }));
  await page.screenshot({ path: path.join(OUT, `${name}.png`), animations: "disabled" });
};
const section = async (name: string, fn: () => Promise<void>) => { try { await fn(); } catch (e: any) { check(`${name}: ran to the end`, false, String(e?.message || e).split("\n")[0]); } };
const SODIUM = "Sodium (±4 mmol/L)", POTASSIUM = "Potassium (±0.3 mmol/L)";
const MATCHES = "Matches the eCFR as of December 2, 2026", CHANGED = "The eCFR changed on July 11, 2024; Veritas is reviewing";

// ── 1. Before any comparison is stored ────────────────────────────────────────
await section("no comparison yet", async () => {
  const stored = scratch((d) => d.prepare("SELECT COUNT(*) n FROM ecfr_clia_checks").get().n);
  check("1a. the scratch database holds no eCFR comparison yet", stored === 0, String(stored));
  const page = await open();
  await pickPreset(page, SODIUM);
  check("1b. Sodium picked: the Reference line shows and no eCFR line (nothing to say yet)", (await page.getByText("Reference: 42 CFR §493.931").count()) > 0 && (await lineOf(page)) === null);
  await shot(page, "b25-0-no-comparison-light");
  await page.context().close();
});

// ── 2. Today's eCFR ───────────────────────────────────────────────────────────
await section("today's eCFR", async () => {
  const { r, calls } = await runJob();
  check("2a. the weekly job on today's saved eCFR: 78 Same, nothing emailed, three calls to the fake fetch", r.ok && r.counts?.same === 78 && !r.emailed && calls.length === 3, JSON.stringify(r));
  for (const [label, opts] of [["light", {}], ["dark", { dark: true }], ["phone-light", { viewport: { width: 375, height: 812 } }], ["phone-dark", { viewport: { width: 375, height: 812 }, dark: true }]] as const) {
    const page = await open(opts as any);
    await pickPreset(page, SODIUM);
    const l = await lineOf(page);
    check(`2b. ${label}: under Sodium, "${MATCHES}"`, l?.text === MATCHES && l?.status === "same", JSON.stringify(l));
    if ((opts as any).dark) check(`2c. ${label}: dark mode is on`, await page.evaluate(() => document.documentElement.classList.contains("dark")));
    if ((opts as any).viewport) check(`2d. ${label}: no sideways scroll at 375 px`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await shot(page, `b25-1-matches-${label}`);
    await page.context().close();
  }
});

// ── 3. The eCFR changed Sodium ────────────────────────────────────────────────
await section("changed eCFR", async () => {
  const { r } = await runJob(withCriterion(SAVED.xml, "Sodium", "Target value ±5 mmol/L."));
  check("3a. the weekly job on an eCFR with Sodium at ±5 mmol/L: 1 Different, one email (to info@, captured here, not sent)", r.ok && r.counts?.different === 1 && r.emailed && mailed.length === 1 && mailed[0].to === "info@veritaslabservices.com", JSON.stringify(r));
  for (const [label, opts] of [["light", {}], ["dark", { dark: true }], ["phone-light", { viewport: { width: 375, height: 812 } }], ["phone-dark", { viewport: { width: 375, height: 812 }, dark: true }]] as const) {
    const page = await open(opts as any);
    await pickPreset(page, SODIUM);
    const l = await lineOf(page);
    check(`3b. ${label}: under Sodium, "${CHANGED}"`, l?.text === CHANGED && l?.status === "changed", JSON.stringify(l));
    const color = await page.getByTestId("tea-ecfr-line").evaluate((el: any) => getComputedStyle(el).color);
    const muted = await page.getByText("Reference: 42 CFR §493.931").first().evaluate((el: any) => getComputedStyle(el).color);
    check(`3c. ${label}: the changed line stands out from the muted Reference line (${color} vs ${muted})`, color !== muted, `${color} ${muted}`);
    if ((opts as any).viewport) check(`3d. ${label}: no sideways scroll at 375 px`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await shot(page, `b25-2-changed-${label}`);
    if (label === "light") {
      await page.getByTestId("tea-preset-trigger").click();
      await page.getByRole("option", { name: POTASSIUM, exact: true }).click();
      await page.waitForTimeout(300);
      const k = await lineOf(page);
      check(`3e. light: Potassium, unchanged, still "${MATCHES}"`, k?.text === MATCHES && k?.status === "same", JSON.stringify(k));
    }
    await page.context().close();
  }
});

check("4a. the page read the stored status (GET /api/veritacheck/ecfr-clia-status) and never called ecfr.gov", statusCalls.length > 0 && outside.length === 0, `${statusCalls.length} status reads; outside: ${outside.join(" ")}`);
check("4b. no page errors", pageErrors.length === 0, pageErrors.slice(0, 2).join(" | "));
check("4c. no failed API calls", failedCalls.length === 0, failedCalls.slice(0, 4).join(" | "));
await browser.close();
console.log(failures ? `\n${failures} FAILED, ${passes} PASS` : `\nALL PASS (${passes} PASS)`);
process.exit(failures ? 1 : 0);
