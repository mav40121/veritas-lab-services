// scripts/verify-delegation-attestation-ui.mjs
// Browser receipt for the medical director's competency attestation on a Letter of Delegation (Michael 2026-12-22, Q111 = 1;
// shared/delegationCompetencyAttestation.ts). On VeritaStaff's Delegations tab the medical director's Sign dialog shows "I attest
// that I have assessed <delegate> and found this individual competent ..." with a box, and Sign stays off until the name is typed
// and the box is ticked; the signed letter's row says "Competency attested by the medical director" and the printed letter shows
// the ticked sentence in the signature block on page 1. A paper entry with the box ticked says "... on the paper letter" in the
// row and "(checked on the paper letter)" on the printout; a draft prints the sentence with an empty box for a paper signer.
// Runs against a LOCAL production build on a scratch DB with a made-up lab and people. Usage:
//   PW_BASE=http://localhost:5336 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-delegation-attestation-ui.mjs
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE || "http://localhost:5336", ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
const call = async (method, p, body, token, labId) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(labId ? { "X-Active-Lab-Id": String(labId) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  try { return await r.json(); } catch { return {}; }
};
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const SENT = (who) => `I attest that I have assessed ${who} and found this individual competent to perform the responsibilities delegated in this letter.`;

const email = `lod-attest-${Date.now()}@example.com`;
const owner = await call("POST", "/api/auth/register", { email, password: ["Zq", "att", "7x!Lab"].join("-"), name: "Riley Moss", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Attestation Letter Lab", plan: "hospital" })).labId;
const L = `/api/labs/${labId}`;
const mk = async (name) => { const j = await call("POST", `${L}/director-delegations`, { delegate_name: name, position: "technical_supervisor", complexity_scope: "high", responsibilities: {} }, owner.token, labId); return j.id ?? j.letter?.id; };
const idE = await mk("Jordan Ellis"), idP = await mk("Casey Park"), idD = await mk("Avery Lane");
check("fixture: three draft letters", !!idE && !!idP && !!idD);
const sdb = new Database(process.env.SCRATCH_DB);
const uid = sdb.prepare("SELECT id FROM users WHERE email = ?").get(email).id;
sdb.prepare("UPDATE users SET has_completed_onboarding = 1 WHERE id = ?").run(uid);
sdb.prepare("UPDATE labs SET has_completed_onboarding = 1, medical_director_name = 'Dr. Riley Moss, MD', medical_director_email = ? WHERE id = ?").run(email, labId);
sdb.close();

const browser = await chromium.launch();
const errors = [];
const open = async (opts) => {
  const page = await browser.newPage(opts);
  page.on("pageerror", (e) => errors.push(String(e.message || e).slice(0, 160)));
  await page.goto(`${BASE}/`);
  await page.evaluate(([t, u]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); }, [owner.token, owner.user]);
  await page.goto(`${BASE}/labs/${labId}/veritastaff-app?tab=delegations`, { waitUntil: "domcontentloaded" });
  await page.getByText("Jordan Ellis").first().waitFor({ timeout: 20000 });
  return page;
};
const page = await open({ viewport: { width: 1300, height: 950 } });

// Electronic signing
await page.locator(`[data-testid="sign-delegation-${idE}"]`).click();
const dlg = page.getByRole("dialog");
await dlg.waitFor({ timeout: 10000 });
const label = (await page.locator('[data-testid="sign-attest-label"]').innerText()).replace(/\s+/g, " ").trim();
check("the Sign dialog shows the attestation for this delegate", label === SENT("Jordan Ellis"), label);
await dlg.locator("input").first().fill("Dr. Riley Moss, MD");
check("Sign stays off with the name typed until the box is ticked", await page.locator('[data-testid="confirm-sign"]').isDisabled());
await page.locator('[data-testid="sign-attest"]').click();
check("ticking the box turns Sign on", await page.locator('[data-testid="confirm-sign"]').isEnabled());
await page.screenshot({ path: path.join(OUT, "attestation-sign-dialog.png") });
await page.locator('[data-testid="confirm-sign"]').click();
const attE = page.locator(`[data-testid="delegation-attested-${idE}"]`);
await attE.waitFor({ timeout: 20000 });
check("the signed letter's row says the director attested", (await attE.innerText()).trim() === "Competency attested by the medical director");

// Paper entry with the box
await page.locator(`[data-testid="paper-sign-delegation-${idP}"]`).click();
await page.getByRole("dialog").waitFor({ timeout: 10000 });
await page.locator('[data-testid="paper-sign-date"]').fill("2026-12-18");
await page.locator('[data-testid="paper-sign-location"]').fill("Laboratory office, delegation binder");
await page.locator('[data-testid="paper-sign-attest"]').click();
await page.screenshot({ path: path.join(OUT, "attestation-paper-form.png") });
await page.locator('[data-testid="paper-sign-confirm"]').click();
const attP = page.locator(`[data-testid="delegation-attested-${idP}"]`);
await attP.waitFor({ timeout: 20000 });
check("the paper letter's row says the director attested on paper", (await attP.innerText()).trim() === "Competency attested by the medical director on the paper letter");
check("the draft shows no attestation line yet", (await page.locator(`[data-testid="delegation-attested-${idD}"]`).count()) === 0);
await page.screenshot({ path: path.join(OUT, "attestation-list.png") });

// The printed letters
const pdfText = async (id, name) => {
  const file = path.join(OUT, `${name}.pdf`);
  const r = await fetch(`${BASE}${L}/director-delegations/${id}/pdf`, { headers: { Authorization: `Bearer ${owner.token}`, "X-Active-Lab-Id": String(labId) } });
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  const page1 = execFileSync("pdftotext", ["-f", "1", "-l", "1", file, "-"], { encoding: "utf8" }).replace(/\s+/g, " ");
  return { status: r.status, page1, file };
};
const pe = await pdfText(idE, "attested-electronic");
check("the signed letter prints the ticked attestation in the signature block on page 1",
  pe.status === 200 && /MEDICAL DIRECTOR DELEGATION X I attest that I have assessed Jordan Ellis and found this individual competent to perform the responsibilities delegated in this letter\./.test(pe.page1) && !/checked on the paper letter/.test(pe.page1) && /electronically signed/.test(pe.page1),
  (pe.page1.match(/MEDICAL DIRECTOR DELEGATION.{0,200}/) || [""])[0]);
const pp = await pdfText(idP, "attested-paper");
check("the paper letter prints it with (checked on the paper letter)", /X I attest that I have assessed Casey Park and found this individual competent to perform the responsibilities delegated in this letter\. \(checked on the paper letter\)/.test(pp.page1), (pp.page1.match(/MEDICAL DIRECTOR DELEGATION.{0,220}/) || [""])[0]);
const pd = await pdfText(idD, "attestation-draft");
check("a draft prints the sentence with an empty box, for a director signing on paper", /MEDICAL DIRECTOR DELEGATION I attest that I have assessed Avery Lane and found this individual competent/.test(pd.page1) && /Draft - awaiting medical director signature/.test(pd.page1), (pd.page1.match(/MEDICAL DIRECTOR DELEGATION.{0,160}/) || [""])[0]);
// Page 1 as a picture, to look at (PyMuPDF; pdftoppm isn't on every machine).
const page1Png = (pdf, png) => execFileSync("python", ["-c", "import sys,fitz; fitz.open(sys.argv[1])[0].get_pixmap(dpi=70).save(sys.argv[2])", pdf, png]);
page1Png(pe.file, path.join(OUT, "attested-electronic-page1.png"));
page1Png(pd.file, path.join(OUT, "attestation-draft-page1.png"));
for (const f of [pe.file, pp.file, pd.file]) fs.rmSync(f, { force: true });

const dark = await open({ viewport: { width: 1300, height: 950 }, colorScheme: "dark" });
await dark.evaluate(() => { localStorage.setItem("theme", "dark"); document.documentElement.classList.add("dark"); });
await dark.locator(`[data-testid="delegation-attested-${idE}"]`).waitFor({ timeout: 15000 });
await dark.screenshot({ path: path.join(OUT, "attestation-dark.png") });
check("dark mode shows the attestation line", await dark.evaluate(() => document.documentElement.classList.contains("dark")));
const phone = await open({ viewport: { width: 390, height: 844 } });
check("no sideways scroll at 390 px", await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
