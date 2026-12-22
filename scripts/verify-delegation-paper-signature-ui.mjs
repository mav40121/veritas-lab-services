// scripts/verify-delegation-paper-signature-ui.mjs
// Browser receipt for REQ-201 (Redington 2026-12-22, Michael Q106 = 1): on VeritaStaff's Delegations tab the owner clicks
// "Enter a signature from paper" on a draft letter, enters the medical director's name as signed, the date on the paper,
// where the original is kept and a scan, and records it. The letter turns Active with the sentence "Signed on paper by ...
// Original kept at ... Entered into VeritaAssure by ...", a link to the scan, and the printed letter says the same. Runs
// against a LOCAL production build on a scratch DB with a made-up lab and people. Usage:
//   PW_BASE=http://localhost:5334 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-delegation-paper-signature-ui.mjs
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5334", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
const call = async (method, p, body, token, labId) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(labId ? { "X-Active-Lab-Id": String(labId) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  try { return await r.json(); } catch { return {}; }
};
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

const email = `lod-paper-${Date.now()}@example.com`;
const owner = await call("POST", "/api/auth/register", { email, password: ["Zq", "lod", "7x!Lab"].join("-"), name: "Morgan Chen", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Paper Letter Lab", plan: "hospital" })).labId;
const L = `/api/labs/${labId}`;
const gs = await call("POST", `${L}/director-delegations`, { delegate_name: "Jordan Ellis", position: "general_supervisor", complexity_scope: "high", responsibilities: { gs_orientation_training: true } }, owner.token, labId);
const id = gs.id ?? gs.letter?.id;
check("fixture: a draft GS letter", !!id);
const sdb = new Database(process.env.SCRATCH_DB);
const uid = sdb.prepare("SELECT id FROM users WHERE email = ?").get(email).id;
sdb.prepare("UPDATE users SET has_completed_onboarding = 1 WHERE id = ?").run(uid);
sdb.prepare("UPDATE labs SET has_completed_onboarding = 1, medical_director_name = 'Dr. Riley Moss, MD' WHERE id = ?").run(labId);
sdb.close();
const scanFile = path.join(OUT, "signed-letter-scan.png");
fs.writeFileSync(scanFile, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));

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
const page = await open({ viewport: { width: 1300, height: 950 } });
await page.locator(`[data-testid="paper-sign-delegation-${id}"]`).click();
await page.getByRole("dialog").waitFor({ timeout: 10000 });
check("the form opens with the lab's medical director's name filled in", (await page.locator('[data-testid="paper-sign-name"]').inputValue()) === "Dr. Riley Moss, MD");
check("Record signature waits until the date and the original's place are entered", await page.locator('[data-testid="paper-sign-confirm"]').isDisabled());
await page.locator('[data-testid="paper-sign-date"]').fill("2026-12-18");
await page.locator('[data-testid="paper-sign-location"]').fill("Laboratory office, delegation binder");
await page.locator('[data-testid="paper-sign-file"]').setInputFiles(scanFile);
await page.screenshot({ path: path.join(OUT, "paper-signature-form.png") });
await page.locator('[data-testid="paper-sign-confirm"]').click();
const note = page.locator(`[data-testid="delegation-paper-note-${id}"]`);
await note.waitFor({ timeout: 20000 });
const noteText = (await note.innerText()).replace(/\s+/g, " ");
const row = (await page.locator("tr", { hasText: "Jordan Ellis" }).first().innerText()).replace(/\s+/g, " ");
check("the letter turns Active, signed by the director on paper", /Active/.test(row) && /by Dr\. Riley Moss, MD \(on paper\)/.test(row) && !/Waiting for the medical director/.test(row), row.slice(0, 200));
check("the row says where the original is and who entered it", /^Signed on paper by Dr\. Riley Moss, MD on December 18, 2026\. Original kept at Laboratory office, delegation binder\. Entered into VeritaAssure by Morgan Chen on /.test(noteText), noteText);
check("the scan is linked", (await page.locator(`[data-testid="delegation-paper-scan-${id}"]`).count()) === 1);
await page.screenshot({ path: path.join(OUT, "paper-signature-active.png") });

const pdfFile = path.join(OUT, "paper-signed-letter.pdf");
const r = await fetch(`${BASE}${L}/director-delegations/${id}/pdf`, { headers: { Authorization: `Bearer ${owner.token}`, "X-Active-Lab-Id": String(labId) } });
fs.writeFileSync(pdfFile, Buffer.from(await r.arrayBuffer()));
const pdfText = execFileSync("pdftotext", [pdfFile, "-"], { encoding: "utf8" }).replace(/\s+/g, " ");
check("the printed letter says signed on paper, where the original is and who entered it",
  r.status === 200 && /Signed on paper December 18, 2026/.test(pdfText) && /Dr\. Riley Moss, MD \(signed on paper\)/.test(pdfText) && /Original kept at Laboratory office, delegation binder\./.test(pdfText) && /Entered into VeritaAssure by Morgan Chen/.test(pdfText) && !/electronically signed/.test(pdfText),
  `HTTP ${r.status} ${(pdfText.match(/Signed on paper by[^.]*\./) || [""])[0]}`);
fs.rmSync(pdfFile, { force: true });
fs.rmSync(scanFile, { force: true });

const dark = await open({ viewport: { width: 1300, height: 950 }, colorScheme: "dark" });
await dark.evaluate(() => { localStorage.setItem("theme", "dark"); document.documentElement.classList.add("dark"); });
await dark.locator(`[data-testid="delegation-paper-note-${id}"]`).waitFor({ timeout: 15000 });
await dark.screenshot({ path: path.join(OUT, "paper-signature-dark.png") });
check("dark mode shows the paper note", await dark.evaluate(() => document.documentElement.classList.contains("dark")));
const phone = await open({ viewport: { width: 390, height: 844 } });
check("no sideways scroll at 390 px (the table scrolls inside its card)", await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
await phone.screenshot({ path: path.join(OUT, "paper-signature-phone.png") });
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
