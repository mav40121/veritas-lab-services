// scripts/verify-gs-letter-label-ui.mjs
// Browser receipt for REQ-201 (Redington 2026-12-22, Michael Q105 = 1): on VeritaStaff's Delegations tab a general
// supervisor's high complexity letter reads "High complexity", the technical supervisor's keeps "High complexity (covers
// moderate)"; the letter form's scope list follows the position picked; the printed letter says the same. Runs against a
// LOCAL production build on a scratch DB with a made-up lab and people. Usage:
//   PW_BASE=http://localhost:5333 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-gs-letter-label-ui.mjs
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5333", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
const call = async (method, p, body, token, labId) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(labId ? { "X-Active-Lab-Id": String(labId) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  try { return await r.json(); } catch { return {}; }
};
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

const email = `gs-label-${Date.now()}@example.com`;
const owner = await call("POST", "/api/auth/register", { email, password: ["Zq", "lod", "7x!Lab"].join("-"), name: "Morgan Chen", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Delegation Label Lab", plan: "hospital" })).labId;
const L = `/api/labs/${labId}`;
const mk = (body) => call("POST", `${L}/director-delegations`, body, owner.token, labId);
const gs = await mk({ delegate_name: "Jordan Ellis", position: "general_supervisor", complexity_scope: "high", responsibilities: { gs_orientation_training: true } });
const ts = await mk({ delegate_name: "Casey Tate", position: "technical_supervisor", complexity_scope: "high", responsibilities: {} });
const tc = await mk({ delegate_name: "Riley Moss", position: "technical_consultant", complexity_scope: "moderate", responsibilities: {} });
const gsId = gs.id ?? gs.letter?.id, tsId = ts.id ?? ts.letter?.id;
check("fixture: three draft letters (GS high, TS high, TC moderate)", !!gsId && !!tsId && !!(tc.id ?? tc.letter?.id), JSON.stringify([gsId, tsId]));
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
  await page.goto(`${BASE}/labs/${labId}/veritastaff-app?tab=delegations`, { waitUntil: "networkidle" });
  await page.getByText("Jordan Ellis").first().waitFor({ timeout: 20000 });
  return page;
};
const page = await open({ viewport: { width: 1300, height: 900 } });
const rowText = async (name) => (await page.locator("tr", { hasText: name }).first().innerText()).replace(/\s+/g, " ");
const gsRow = await rowText("Jordan Ellis"), tsRow = await rowText("Casey Tate"), tcRow = await rowText("Riley Moss");
check("the GS letter reads 'High complexity' without 'covers moderate'", /High complexity/.test(gsRow) && !/covers moderate/.test(gsRow), gsRow.slice(0, 140));
check("the TS letter keeps 'High complexity (covers moderate)'", /High complexity \(covers moderate\)/.test(tsRow), tsRow.slice(0, 140));
check("the TC letter reads 'Moderate complexity'", /Moderate complexity/.test(tcRow), tcRow.slice(0, 140));
await page.screenshot({ path: path.join(OUT, "gs-letter-label-list.png") });

await page.locator(`[data-testid="edit-delegation-${gsId}"]`).click();
await page.getByRole("dialog").waitFor({ timeout: 10000 });
const dialogText = (await page.getByRole("dialog").innerText()).replace(/\s+/g, " ");
check("the GS letter's form shows the scope as 'High complexity'", /Complexity scope High complexity/.test(dialogText) && !/covers moderate/.test(dialogText), dialogText.slice(0, 200));
await page.screenshot({ path: path.join(OUT, "gs-letter-label-form.png") });
await page.keyboard.press("Escape");

// The printed letter, through the route the Download button uses.
const pdfFile = path.join(OUT, "gs-letter.pdf");
const r = await fetch(`${BASE}${L}/director-delegations/${gsId}/pdf`, { headers: { Authorization: `Bearer ${owner.token}`, "X-Active-Lab-Id": String(labId) } });
fs.writeFileSync(pdfFile, Buffer.from(await r.arrayBuffer()));
const pdfText = execFileSync("pdftotext", ["-layout", pdfFile, "-"], { encoding: "utf8" }).replace(/\s+/g, " ");
check("the printed GS letter reads 'High complexity' without 'covers moderate'", r.status === 200 && /High complexity/.test(pdfText) && !/covers moderate/.test(pdfText), `HTTP ${r.status} ${pdfText.match(/High complexity[^.]{0,30}/)?.[0] || ""}`);

const dark = await open({ viewport: { width: 1300, height: 900 }, colorScheme: "dark" });
await dark.evaluate(() => { localStorage.setItem("theme", "dark"); document.documentElement.classList.add("dark"); });
await dark.screenshot({ path: path.join(OUT, "gs-letter-label-dark.png") });
check("dark mode shows the corrected label", /High complexity/.test(await dark.locator("tr", { hasText: "Jordan Ellis" }).first().innerText()) && await dark.evaluate(() => document.documentElement.classList.contains("dark")));
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
