// scripts/verify-vendor-pm-signing-ui.mjs
//
// Browser receipt for a vendor's technician signing a VeritaMaintain entry through a one-time link (B28, 2026-12-04). On a local
// server with a scratch DB, a made-up lab, made-up instruments and no mail key (links are copied, never emailed):
//   V1. the lab turns on "Require the vendor's signature"; a vendor PM waits; the editor makes a link from the entry's history
//   V2. the technician's page at phone width, light and dark: that entry alone, the checklist the lab recorded, the attestation; no sideways scroll
//   V3. signing with the service report attached; the link is used up
//   V4. the entry shows the vendor's signature; the lab signs "Vendor PM reviewed" with its password; the PM completes and its date moves
//   V5. a wrong link and a used one read plainly, with nothing of the laboratory
//   V6. the entry's PDF downloads
// Screenshots b28-*.png, light and dark. Run: PW_BASE=http://127.0.0.1:5283 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-vendor-pm-signing-ui.mjs
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const shot = async (target, name) => { const p = path.join(OUT, name); await target.screenshot({ path: p, fullPage: !!target.goto }); console.log(`INFO  screenshot ${p.replace(/\\/g, "/")}`); };
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a); } finally { db.close(); } };
const pw = ["Vendor", "Ui", "28!"].join("-");
const stamp = Date.now();
const email = `vpmui-owner-${stamp}@example.com`;
const reg = await call("POST", "/api/auth/register", { email, password: pw, name: "Riley Reviewer", hipaa_acknowledged: true });
const token = reg.body.token;
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Sample Vendor Sign Lab", plan: "hospital", isWarehouse: true })).body.labId;
sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital' WHERE email = ?", email);
sql("UPDATE labs SET is_demo = 0 WHERE id = ?", labId);
const L = `/api/labs/${labId}`;
const mkInst = async (name, model, serial, next) => (await call("POST", `${L}/equipment`, { instrument_name: name, manufacturer: "Made-up Mfr", model, serial_number: serial, pm_interval_days: 180, next_due_date: next }, token)).body.id;
const an = await mkInst("Made-up chemistry analyzer", "MU-5000", "SN-UI-111", "2026-12-01");
const hem = await mkInst("Made-up hematology analyzer", "HM-200", "SN-UI-222", "2026-12-05");
await mkInst("Hidden other centrifuge", "HIDDEN-M", "HIDDEN-SN-999", "2027-02-01");
const due = (id) => sql("SELECT next_due_date AS d FROM lab_equipment WHERE id = ?", id).d;

const pdfPath = path.join(OUT, "made-up-service-report.pdf");
fs.writeFileSync(pdfPath, "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");
const browser = await chromium.launch();
const consoleErrors = [];
const openAs = async (tk, p, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1300, height: 1000 }, colorScheme: opts.dark ? "dark" : "light", acceptDownloads: true, ...(opts.mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
  const page = await ctx.newPage();
  page.on("console", (m) => { if (m.type() === "error" && /Content Security Policy|Refused to/i.test(m.text())) consoleErrors.push(m.text()); });
  if (tk) {
    await page.goto(`${BASE}/`);
    const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, tk]);
    await page.evaluate(([t, u, l]) => {
      localStorage.setItem("veritas_token", t);
      localStorage.setItem("veritas_user", JSON.stringify(u.user || u));
      localStorage.setItem("veritas_active_lab_id", String(l));
    }, [tk, me, labId]);
  }
  await page.goto(`${BASE}${p}`, { waitUntil: "networkidle" });
  return page;
};
const PAGE = `/labs/${labId}/equipment-app`;
const PHONE = { width: 390, height: 844 };
const noSideways = async (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

try {
  // ── V1 ──
  const page = await openAs(token, PAGE);
  // The box follows the saved setting, so it is clicked, not checked.
  await page.getByTestId("require-vendor-signature").click();
  check("V1. the lab turns on Require the vendor's signature", await page.getByText("A vendor PM now needs the vendor's signature").first().waitFor({ timeout: 8000 }).then(() => true).catch(() => false));
  // The PM with a checklist the lab answers, done by a vendor (the API, as the history's Log dialog would).
  const primary = (await call("GET", `${L}/equipment`, undefined, token)).body.find((e) => e.id === an).schedules.find((s) => s.is_primary).id;
  const cl = (await call("PUT", `${L}/equipment/${an}/schedules/${primary}/checklist`, { steps: [{ step_text: "Replaced the lamp", kind: "check" }, { step_text: "Cuvette temperature", kind: "value", unit: "C", min_value: 36, max_value: 38 }, { step_text: "Probe alignment checked", kind: "check" }] }, token)).body.checklist;
  const done = await call("POST", `${L}/equipment/${an}/schedules/${primary}/complete`, { done_on: "2026-12-02", version_id: cl.version_id, answers: [{ step_id: cl.steps[0].id, result: "pass" }, { step_id: cl.steps[1].id, value: 37.1 }, { step_id: cl.steps[2].id, result: "pass" }], by_vendor: true, vendor_company: "Made-up Service Co", vendor_technician: "Tess Technician" }, token);
  const ev = done.body.event_id;
  const ev2 = (await call("POST", `${L}/equipment/${hem}/events`, { event_type: "preventive_maintenance", event_date: "2026-12-03", by_vendor: true, vendor_company: "Other Made-up Service", vendor_technician: "Dana Tech" }, token)).body.event_id;
  check("V1. the vendor PM waits and its due date stays", sql("SELECT pm_complete AS p FROM equipment_maintenance_events WHERE id = ?", ev).p === 0 && due(an) === "2026-12-01");
  await page.reload({ waitUntil: "networkidle" });
  check("V1. the list says it is waiting for the vendor's signature", await page.getByTestId(`equip-waiting-signature-${an}`).isVisible());
  await page.getByTestId(`equip-history-${an}`).click();
  check("V1. the history says what it waits for", (await page.getByTestId(`history-waiting-${ev}`).textContent())?.includes("vendor's signature"));
  await page.getByTestId(`vendor-sign-open-${ev}`).click();
  await page.getByTestId(`vendor-link-email-${ev}`).fill("tess@example.com");
  await page.getByTestId(`vendor-link-send-${ev}`).uncheck();
  await page.getByTestId(`vendor-link-make-${ev}`).click();
  const urlBox = page.getByTestId(`vendor-link-url-${ev}`);
  await urlBox.waitFor({ timeout: 8000 });
  const url = await urlBox.inputValue();
  const tok = url.split("/vendor-pm/")[1];
  check("V1. the editor makes a link to copy: the address carries the token and nothing else", /^[A-Za-z0-9_-]{43}$/.test(tok || "") && !url.includes("/labs/"), url);
  check("V1. the token is kept only as its hash", sql("SELECT token_hash AS h FROM equipment_vendor_sign_links WHERE event_id = ?", ev).h === crypto.createHash("sha256").update(tok).digest("hex"));
  await shot(page.getByTestId("history-dialog"), "b28-01-make-link-light.png");
  const link2 = (await call("POST", `${L}/equipment/${hem}/events/${ev2}/vendor-links`, { technician_name: "Dana Tech", technician_email: "dana@example.com" }, token)).body.url;
  await page.context().close();

  // ── V2, V3 at phone width ──
  const phone = await openAs(null, `/vendor-pm/${tok}`, { viewport: PHONE, mobile: true });
  await phone.getByTestId("vendor-title").waitFor({ timeout: 15000 });
  const text = await phone.locator("main").innerText();
  check("V2. the page shows the lab, the instrument's model and serial, the date and the checklist the lab recorded", text.includes("Sample Vendor Sign Lab") && text.includes("MU-5000") && text.includes("SN-UI-111") && text.includes("December 2, 2026") && text.includes("Cuvette temperature: 37.1 C"), text.slice(0, 400));
  check("V2. nothing else of the laboratory: no other instrument, no menus, no people", !text.includes("HIDDEN-SN-999") && !text.includes("hematology") && !text.includes("Riley") && (await phone.locator("nav").count()) === 0);
  check("V2. the attestation names the date", (await phone.getByTestId("vendor-attestation").textContent()) === "I performed the preventive maintenance described above on December 2, 2026, and the record is accurate.");
  check("V2. the company is prefilled from the entry", (await phone.getByTestId("vendor-company").inputValue()) === "Made-up Service Co");
  check("V2. phone width: no sideways scroll", await noSideways(phone));
  await shot(phone, "b28-02-vendor-page-phone-light.png");
  await phone.getByTestId("vendor-typed-name").fill("Tess Technician");
  await phone.getByTestId("vendor-file").setInputFiles(pdfPath);
  await phone.getByTestId("vendor-sign").click();
  check("V3. signing without ticking the statement is refused on the page", (await phone.getByTestId("vendor-error").textContent()) === "Tick the statement to sign.");
  await phone.getByTestId("vendor-attest").check();
  await phone.getByTestId("vendor-sign").click();
  check("V3. the technician signs", await phone.getByTestId("vendor-signed").waitFor({ timeout: 10000 }).then(() => true).catch(() => false));
  const sig = sql("SELECT * FROM equipment_vendor_signatures WHERE event_id = ?", ev);
  check("V3. stored with the typed name, company, link email, browser, attestation and the content hash; the report attached", !!sig && sig.typed_name === "Tess Technician" && sig.company === "Made-up Service Co" && sig.link_email === "tess@example.com" && /Mobile|Android|iPhone|Chrome/.test(sig.user_agent || "") && sig.content_hash.length === 64 && !!sig.report_file_id);
  check("V3. the link is used up and the PM counts as complete; its due date moves", !!sql("SELECT spent_at AS s FROM equipment_vendor_sign_links WHERE event_id = ?", ev).s && sql("SELECT pm_complete AS p FROM equipment_maintenance_events WHERE id = ?", ev).p === 1 && due(an) === "2027-05-31", due(an));
  await shot(phone, "b28-03-vendor-signed-phone-light.png");
  await phone.reload({ waitUntil: "networkidle" });
  check("V5. the used link reads plainly, with nothing of the laboratory", (await phone.getByTestId("vendor-not-active").innerText()).includes("already used") && !(await phone.locator("main").innerText()).includes("Sample Vendor Sign Lab"));
  await phone.context().close();

  const dark = await openAs(null, `/vendor-pm/${link2.split("/vendor-pm/")[1]}`, { viewport: PHONE, mobile: true, dark: true });
  await dark.getByTestId("vendor-title").waitFor({ timeout: 15000 });
  check("V2. dark: the page renders dark", await dark.evaluate(() => document.documentElement.classList.contains("dark")));
  check("V2. dark phone: no sideways scroll, no checklist on an entry without one", await noSideways(dark) && (await dark.locator("main").innerText()).includes("No checklist was recorded"));
  await shot(dark, "b28-04-vendor-page-phone-dark.png");
  await dark.getByTestId("vendor-typed-name").fill("Dana Tech");
  await dark.getByTestId("vendor-attest").check();
  await dark.getByTestId("vendor-sign").click();
  await dark.getByTestId("vendor-signed").waitFor({ timeout: 10000 });
  await shot(dark, "b28-05-vendor-signed-phone-dark.png");
  await dark.goto(`${BASE}/vendor-pm/${crypto.randomBytes(32).toString("base64url")}`, { waitUntil: "networkidle" });
  check("V5. a wrong link reads: This link is not active", (await dark.getByTestId("vendor-not-active").innerText()).includes("This link is not active"));
  await shot(dark, "b28-06-wrong-link-phone-dark.png");
  await dark.context().close();

  // ── V4: the entry shows the signature; the lab accepts it ──
  const lab = await openAs(token, PAGE);
  await lab.getByTestId(`equip-history-${an}`).click();
  const block = lab.getByTestId(`vendor-signature-${ev}`);
  await block.waitFor({ timeout: 8000 });
  const bt = await block.innerText();
  check("V4. the entry shows the vendor's signature, how it came and that the lab hasn't reviewed it", bt.includes("Signed by the vendor: Tess Technician, Made-up Service Co") && bt.includes("one-time link made for tess@example.com") && bt.includes("Not yet reviewed by the lab"), bt);
  check("V4. the vendor's report is on the entry", (await lab.getByTestId(`history-event-${ev}`).innerText()).includes("made-up-service-report.pdf"));
  await shot(lab.getByTestId("history-dialog"), "b28-07-event-signed-light.png");
  await lab.getByTestId(`vendor-accept-${ev}`).click();
  await lab.getByTestId(`vendor-accept-name-${ev}`).fill("Riley Reviewer");
  await lab.getByTestId(`vendor-accept-password-${ev}`).fill("not-the-password");
  await lab.getByTestId(`vendor-accept-sign-${ev}`).click();
  check("V4. a wrong password doesn't sign", await lab.getByText("the vendor PM was not marked reviewed").first().waitFor({ timeout: 8000 }).then(() => true).catch(() => false) && !sql("SELECT accepted_at AS a FROM equipment_vendor_signatures WHERE event_id = ?", ev).a);
  await lab.getByTestId(`vendor-accept-password-${ev}`).fill(pw);
  await lab.getByTestId(`vendor-accept-sign-${ev}`).click();
  await lab.getByTestId(`vendor-accepted-${ev}`).waitFor({ timeout: 8000 });
  check("V4. the lab signs Vendor PM reviewed with name and password", (await lab.getByTestId(`vendor-accepted-${ev}`).innerText()).includes("Vendor PM reviewed by Riley Reviewer") && sql("SELECT accepted_signed_with AS w FROM equipment_vendor_signatures WHERE event_id = ?", ev).w === "password");
  // The owner copied this link and then accepted its signature: the entry says so (security review, 2026-12-04).
  check("V4. the person who copied the link and accepted it is named as such", (await lab.getByTestId(`vendor-same-person-${ev}`).innerText()).includes("The person who copied this link also accepted it"));
  await shot(lab.getByTestId("history-dialog"), "b28-08-accepted-light.png");
  // ── V6 ──
  const [dl] = await Promise.all([lab.waitForEvent("download"), lab.getByTestId(`history-pdf-${ev}`).click()]);
  const pdfOut = path.join(OUT, "b28-09-entry-record.pdf");
  await dl.saveAs(pdfOut);
  const head = fs.readFileSync(pdfOut).subarray(0, 5).toString();
  check("V6. the entry's PDF downloads", head === "%PDF-", head);
  console.log(`INFO  pdf ${pdfOut.replace(/\\/g, "/")}`);
  await lab.context().close();

  const darkLab = await openAs(token, PAGE, { dark: true });
  await darkLab.getByTestId(`equip-history-${hem}`).click();
  await darkLab.getByTestId(`vendor-signature-${ev2}`).waitFor({ timeout: 8000 });
  await darkLab.getByTestId(`vendor-accept-${ev2}`).click();
  await shot(darkLab.getByTestId("history-dialog"), "b28-10-accept-form-dark.png");
  await darkLab.getByTestId(`vendor-accept-name-${ev2}`).fill("Riley Reviewer");
  await darkLab.getByTestId(`vendor-accept-password-${ev2}`).fill(pw);
  await darkLab.getByTestId(`vendor-accept-sign-${ev2}`).click();
  await darkLab.getByTestId(`vendor-accepted-${ev2}`).waitFor({ timeout: 8000 });
  check("V4. dark: the accepted signature shows", (await darkLab.getByTestId(`vendor-accepted-${ev2}`).innerText()).includes("Vendor PM reviewed"));
  await shot(darkLab.getByTestId("history-dialog"), "b28-11-accepted-dark.png");
  await darkLab.getByRole("dialog").last().getByRole("button", { name: "Close", exact: true }).click();
  await darkLab.waitForTimeout(300);
  check("V4. the waiting counts clear", !(await darkLab.getByTestId(`equip-waiting-signature-${an}`).count()) && !(await darkLab.getByTestId(`equip-waiting-signature-${hem}`).count()));
  await shot(darkLab, "b28-12-equipment-list-dark.png");
  await darkLab.context().close();
  check("no Content Security Policy refusals in the console", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));
} catch (err) {
  failures++;
  console.log(`FAIL  the run stopped: ${err?.message || err}`);
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
