// scripts/verify-state-registry-ui.mjs
// Browser receipt for the State Laboratory Licensure Registry corrections (2026-12-22; scripts/verify-state-registry.mts pins
// the data). On VeritaLab's State Registry tab: Tennessee reads "State license required", Kentucky "Limited: see notes" with its
// hospital exemption, the summary counts the limited states, and the filter has a "Some labs or a narrower requirement" choice.
// Runs against a LOCAL production build on a scratch DB with a made-up lab. Usage:
//   PW_BASE=http://localhost:5337 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-state-registry-ui.mjs
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5337", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  try { return await r.json(); } catch { return {}; }
};
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

const email = `state-reg-${Date.now()}@example.com`;
const owner = await call("POST", "/api/auth/register", { email, password: ["Zq", "reg", "7x!Lab"].join("-"), name: "Made Up Owner", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Registry Check Lab", plan: "hospital" })).labId;
const seeded = await call("POST", "/api/admin/seed-state-registry", { secret: ADMIN });
check("fixture: the registry is loaded from the seed", seeded.ok === true && seeded.total === 51, JSON.stringify(seeded));
const sdb = new Database(process.env.SCRATCH_DB);
const uid = sdb.prepare("SELECT id FROM users WHERE email = ?").get(email).id;
sdb.prepare("UPDATE users SET has_completed_onboarding = 1 WHERE id = ?").run(uid);
sdb.prepare("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?").run(labId);
sdb.close();

const browser = await chromium.launch();
const errors = [];
const open = async (opts) => {
  const page = await browser.newPage(opts);
  page.on("pageerror", (e) => errors.push(String(e.message || e).slice(0, 160)));
  await page.goto(`${BASE}/`);
  await page.evaluate(([t, u]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); }, [owner.token, owner.user]);
  await page.goto(`${BASE}/labs/${labId}/veritalab-app`, { waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: /State Registry/ }).click();
  await page.getByText("State Laboratory Licensure Registry").waitFor({ timeout: 20000 });
  return page;
};
const page = await open({ viewport: { width: 1300, height: 950 } });
const search = page.getByPlaceholder("Filter by state code, name, or agency...");
const rowText = async (name) => {
  await search.fill(name);
  await page.waitForTimeout(300);
  return (await page.locator("body").innerText()).replace(/\s+/g, " ");
};
const tn = await rowText("Tennessee");
check("Tennessee reads State license required, with the Medical Laboratory Board", /State license required/.test(tn) && /Medical Laboratory Board/.test(tn) && !/CLIA only Tennessee|Tennessee.{0,80}CLIA only/.test(tn), (tn.match(/Tennessee.{0,160}/) || [""])[0]);
await page.screenshot({ path: path.join(OUT, "state-registry-tennessee.png") });
const ky = await rowText("Kentucky");
check("Kentucky reads Limited: see notes, with the hospital exemption", /Limited: see notes/.test(ky) && /hospitals licensed by the Cabinet are exempt/.test(ky));
await page.screenshot({ path: path.join(OUT, "state-registry-kentucky.png") });
await search.fill("");
const limitedBadge = (await page.locator('[data-testid="registry-summary-limited"]').innerText()).trim();
check("the summary counts the limited states", limitedBadge === "8 limited", limitedBadge);
const ma = await rowText("Massachusetts");
check("Massachusetts reads Limited, hospital laboratories not required", /Limited: see notes/.test(ma) && /Hospital laboratories: not required\. Massachusetts licenses a clinical laboratory maintained apart from a hospital/.test(ma));
await page.screenshot({ path: path.join(OUT, "state-registry-massachusetts.png") });
await search.fill("");
await page.locator('button[role="combobox"]').first().click();
check("the filter offers Some labs or a narrower requirement", (await page.getByRole("option", { name: "Some labs or a narrower requirement" }).count()) === 1);
await page.keyboard.press("Escape");

const dark = await open({ viewport: { width: 1300, height: 950 }, colorScheme: "dark" });
await dark.evaluate(() => { localStorage.setItem("theme", "dark"); document.documentElement.classList.add("dark"); });
await dark.getByPlaceholder("Filter by state code, name, or agency...").fill("Kentucky");
await dark.waitForTimeout(300);
await dark.screenshot({ path: path.join(OUT, "state-registry-dark.png") });
check("dark mode shows the limited badge", /Limited: see notes/.test(await dark.locator("body").innerText()));
const phone = await open({ viewport: { width: 390, height: 844 } });
check("no sideways scroll at 390 px", await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
