// scripts/verify-qc-results-api-ui.mjs
//
// Browser receipt (Gate 3 step 8) for B27 (2026-12-04): QC results through the API (server/apiQcResults.ts, server/apiKeys.ts,
// client/src/pages/ApiAccessPage.tsx, ApiDocsPage.tsx, VeritaQCApiPage.tsx, VeritaQCAppPage.tsx). On a local server with a scratch
// DB: a made-up organization owner, an organization, one lab with one analyzer and one control lot, written through the app's own
// routes or the scratch DB only. The control results are made-up values sent through the API to that scratch lab.
//   S1. the owner makes a QC results key on API access: the dialog asks which kind; the key is shown once with the lab's id; the list
//       shows the kind (QC results beside a Read key)
//   S2. the key sends results: stored (one rejected by 1-3s), and one whose test isn't the lab's waits to be matched
//   S3. VeritaQC: the header says one result is waiting; the Levey-Jennings chart marks the runs received through the API (diamond,
//       legend), and the run list says "Received through the API from <key>"; light and dark
//   S4. the waiting list: the editor chooses what the test name means; the result is stored, the list empties, the submission shows
//       each result's status; a second unmatched result in dark mode
//   S5. the documentation: the QC results section with the lab's id, the fields, an example request and answer, and what waiting to
//       be matched means; light and dark
//   S6. phone width (390 px): the API page, the documentation, the chart and the make-key dialog fit, no sideways scroll
// Localhost only. Screenshots go to OUT. Run (from the repo):
//   PW_BASE=http://127.0.0.1:5271 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-qc-results-api-ui.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE || "")) { console.log(`FAIL  PW_BASE must be a localhost URL (got ${BASE})`); process.exit(1); }
if (!process.env.SCRATCH_DB) { console.log("FAIL  SCRATCH_DB is required"); process.exit(1); }
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const call = async (method, path, body, token) => {
  const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid; } finally { db.close(); } };
const pw = ["Qc", "Feed", "Ui", "27!"].join("-");
const stamp = Date.now();

// ── A made-up owner, organization, lab, analyzer and control lot on the scratch DB ─────────────────────────────────
const register = async (tag, name) => {
  const email = `b27-ui-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  return { email, name, token: r.body.token, id: Number(sql("SELECT id FROM users WHERE email = ?", email)?.id) };
};
const OWNER = await register("owner", "Made-up Owner Larkspur");
const LAB = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: OWNER.email, labName: "Made-up North Lab", plan: "hospital", isWarehouse: true })).body.labId;
sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital' WHERE id = ?", OWNER.id);
const now = new Date().toISOString();
const ORG = Number(sql("INSERT INTO organizations (name, billing_owner_user_id, plan, created_at, updated_at) VALUES (?, ?, 'enterprise', ?, ?)", "Made-up Health System", OWNER.id, now, now));
sql("INSERT INTO organization_members (organization_id, user_id, org_role, status, created_at, updated_at) VALUES (?, ?, 'org_owner', 'active', ?, ?)", ORG, OWNER.id, now, now);
sql("UPDATE labs SET organization_id = ?, has_completed_onboarding = 1, clia_number = ?, time_zone = 'America/New_York' WHERE id = ?", ORG, `22D${String(stamp).slice(-7)}`, LAB);
const MAP = Number(sql("INSERT INTO veritamap_maps (user_id, lab_id, name, instruments, created_at, updated_at) VALUES (?, ?, 'Core lab', '[]', ?, ?)", OWNER.id, LAB, now, now));
const ANALYZER = Number(sql("INSERT INTO veritamap_instruments (map_id, instrument_name, nickname, role, category, created_at) VALUES (?, 'Made-up 500', 'Chemistry 1', 'Primary', 'Chemistry', ?)", MAP, now));
const LOT = Number(sql("INSERT INTO qc_control_lots (lab_id, analyte, level, lot_number, mfr_mean, mfr_sd, mfr_value_source, status, created_at, updated_at) VALUES (?, 'Glucose', 'Level 1', 'G-1234', 100, 2, 'Made-up value sheet', 'active', ?, ?)", LAB, now, now));
check("setup: a made-up organization, its owner, one lab with an analyzer and a Glucose Level 1 control lot", LAB > 0 && ORG > 0 && ANALYZER > 0 && LOT > 0, JSON.stringify({ LAB, ORG, ANALYZER, LOT }));
// A read key too, so the list shows both kinds.
await call("POST", `/api/organizations/${ORG}/api-keys`, { name: "Data warehouse", typedName: OWNER.name, password: pw }, OWNER.token);

// ── Browser ──────────────────────────────────────────────────────────────────────────────────
let browser;
try { browser = await chromium.launch(); } catch (e) { console.log(`INFO  bundled Chromium didn't start (${String(e.message || e).split("\n")[0]}); using channel chrome`); browser = await chromium.launch({ channel: "chrome" }); }
const openAs = async (u, path, colorScheme = "light", viewport = { width: 1280, height: 950 }) => {
  const ctx = await browser.newContext({ viewport, colorScheme });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, u.token]);
  await page.evaluate(([t, usr, l, scheme]) => {
    localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(usr.user || usr)); localStorage.setItem("veritas_active_lab_id", String(l));
    if (usr?.id) localStorage.setItem(`onboarding_dismissed_${usr.id}`, "1");
    localStorage.setItem("theme", scheme); localStorage.setItem("vite-ui-theme", scheme);
  }, [u.token, me, LAB, colorScheme]);
  await page.goto(`${BASE}${path}`, { waitUntil: "load", timeout: 120000 });
  return page;
};
const shot = async (page, name, opts = {}) => { await page.screenshot({ path: `${OUT}/${name}`, ...opts }); console.log(`INFO  screenshot ${OUT}/${name}`); };
// A tall card is captured in pieces as the page scrolls; the site's sticky header is made to scroll with the page for the shot only.
const shotOf = async (loc, name) => {
  await loc.page().addStyleTag({ content: "header, .sticky { position: static !important; }" });
  await loc.screenshot({ path: `${OUT}/${name}` });
  console.log(`INFO  screenshot ${OUT}/${name}`);
};
const isDark = (page) => page.evaluate(() => document.documentElement.classList.contains("dark"));
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const v1 = async (method, path, key, body) => { const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: body === undefined ? undefined : JSON.stringify(body) }); let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j }; };
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();

let KEY = "";
// S1. Make a QC results key
{
  const page = await openAs(OWNER, `/labs/${LAB}/readiness/api-access`);
  await page.getByTestId("api-key-new").waitFor({ timeout: 60000 });
  await page.getByTestId("api-key-new").click();
  const dlg = page.getByTestId("api-key-dialog");
  await dlg.waitFor({ timeout: 10000 });
  const kinds = await dlg.getByTestId("api-key-kind").innerText();
  await dlg.getByTestId("api-key-kind-qc_results").check();
  await dlg.getByTestId("api-key-name").fill("Chemistry middleware");
  await dlg.getByTestId("api-key-scope-chosen").check();
  await dlg.getByTestId(`api-key-lab-${LAB}`).click();
  await dlg.getByTestId("api-key-signer").fill(OWNER.name);
  await dlg.getByTestId("api-key-password").fill(pw);
  await page.mouse.move(5, 5);
  check("S1a. the make-a-key dialog asks what the key does: Read, or QC results (sends control results, reads nothing else)",
    kinds.includes("Read.") && kinds.includes("QC results.") && kinds.includes("reads nothing else") && (await dlg.innerText()).includes("Laboratories it sends results to"), kinds);
  await shot(page, "b27-01-make-qc-key-light.png");
  await dlg.getByTestId("api-key-make").click();
  await dlg.getByTestId("api-key-once").waitFor({ timeout: 15000 }).catch(() => {});
  KEY = (await dlg.getByTestId("api-key-once").innerText().catch(() => "")).trim();
  const labsLine = await dlg.getByTestId("api-key-once-labs").innerText().catch(() => "");
  const row = sql("SELECT kind, lab_scope FROM api_keys WHERE organization_id = ? ORDER BY id DESC LIMIT 1", ORG);
  check("S1b. the QC results key is shown once, with the laboratory's id it sends to; stored with kind qc_results",
    /^vla_[A-Za-z0-9_-]{43}$/.test(KEY) && labsLine.includes(`laboratory id ${LAB}`) && labsLine.includes("qc-results") && row?.kind === "qc_results", `${labsLine} ${JSON.stringify(row)}`);
  await shot(page, "b27-02-qc-key-shown-once-light.png");
  await dlg.getByTestId("api-key-done").click();
  await dlg.waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
  await page.getByTestId("api-key-list").waitFor({ timeout: 10000 });
  const list = await page.getByTestId("api-key-list").innerText();
  check("S1c. the list shows each key's kind: QC results (sends to the lab, with its id) beside the Read key",
    list.includes("QC results") && list.includes("Read") && list.includes(`Sends QC results to Made-up North Lab (laboratory id ${LAB})`) && list.includes("Reads every laboratory"), list);
  await shot(page, "b27-03-key-list-light.png");
  await page.context().close();
}

// S2. The key sends results
const values = [100.6, 99.1, 101.8, 98.7, 100.2, 107.2, 99.6, 101.1];
const sent = await v1("POST", `/api/v1/labs/${LAB}/qc-results`, KEY, {
  results: [
    ...values.map((v, i) => ({ result_id: `CHEM1-${stamp}-${i}`, test: "Glucose", level: "Level 1", lot: "G-1234", value: v, unit: "mg/dL", result_time: ago(600 - i * 45), instrument: "Chemistry 1" })),
    { result_id: `CHEM1-${stamp}-glux`, test: "GLU-X", level: "Level 1", lot: "G-1234", value: 100.3, unit: "mg/dL", result_time: ago(20), instrument: "Chemistry 1" },
  ],
});
const typed = [];
for (const [v, min] of [[100.9, 650], [99.4, 640]]) {
  const t = new Date(Date.now() - min * 60_000);
  const d = t.toLocaleDateString("en-CA", { timeZone: "America/New_York" }), hm = t.toLocaleTimeString("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit" });
  typed.push((await call("POST", `/api/labs/${LAB}/qc/results`, { control_lot_id: LOT, result_value: v, result_date: d, run_time: hm, map_instrument_id: ANALYZER }, OWNER.token)).status);
}
const rejected = (sent.body.results || []).find((r) => r.verdict === "rejected");
check("S2. the key sends 9 results: 8 stored and judged (107.2 rejected by 1-3s, needing a corrective action), 1 waiting to be matched; 2 runs typed the ordinary way too",
  sent.status === 200 && sent.body.counts?.stored === 8 && sent.body.counts?.waiting === 1 && rejected?.rules?.some((r) => r.rule === "1-3s") && rejected?.needs_corrective_action === true && typed.every((s) => s === 200),
  JSON.stringify(sent.body.counts));

// S3. VeritaQC: header, chart marker, run list; light and dark
for (const scheme of ["light", "dark"]) {
  const page = await openAs(OWNER, `/labs/${LAB}/veritaqc-app`, scheme);
  await page.getByTestId("qc-lj-chart").waitFor({ timeout: 60000 });
  await page.getByTestId("run-api").first().waitFor({ timeout: 30000 }).catch(() => {});
  await page.getByTestId("veritaqc-api-waiting").waitFor({ timeout: 15000 }).catch(() => {});
  const apiPoints = await page.getByTestId("qc-lj-api-point").count();
  const allPoints = await page.locator("[data-testid='qc-lj-chart'] circle").count();
  const legend = await page.getByTestId("qc-lj-api-legend").innerText().catch(() => "");
  const origin = await page.getByTestId("run-api").first().innerText().catch(() => "");
  const waitingBadge = await page.getByTestId("veritaqc-api-waiting").innerText().catch(() => "");
  check(`S3${scheme === "light" ? "a" : "b"}. VeritaQC (${scheme}): the header says 1 waiting; the chart draws the 8 runs received through the API as diamonds beside the 2 typed ones, with a legend; the run list says Received through the API from the key`,
    (scheme === "light" || await isDark(page)) && apiPoints === 8 && allPoints === 2 && legend.includes("Received through the API") && origin.includes("Received through the API from Chemistry middleware") && waitingBadge.includes("1 waiting"),
    `${apiPoints} ${allPoints} ${legend} | ${origin} | ${waitingBadge}`);
  await page.getByTestId("qc-lj-chart").scrollIntoViewIfNeeded();
  await page.mouse.move(5, 5);
  await shot(page, `b27-${scheme === "light" ? "04" : "05"}-veritaqc-api-runs-${scheme}.png`, { fullPage: false });
  if (scheme === "light") {
    await page.getByTestId("run-api").first().scrollIntoViewIfNeeded();
    await shot(page, "b27-06-veritaqc-run-list-light.png");
  }
  await page.context().close();
}

// S3c. Review & Sign-off marks a run received through the API, as it marks an imported one (security review round)
{
  const page = await openAs(OWNER, `/labs/${LAB}/veritaqc-app/review`);
  await page.getByTestId("run-api").first().waitFor({ timeout: 60000 }).catch(() => {});
  const marked = await page.getByTestId("run-api").count();
  const text = await page.getByTestId("run-api").first().innerText().catch(() => "");
  check("S3c. Review & Sign-off lists the runs received through the API marked with the key's name", marked >= 8 && text.includes("Received through the API from Chemistry middleware"), `${marked} ${text}`);
  await page.getByTestId("run-api").first().scrollIntoViewIfNeeded();
  await shot(page, "b27-16-review-page-api-runs-light.png");
  await page.context().close();
}

// S4. The waiting list: match the test name; the result is stored
{
  const page = await openAs(OWNER, `/labs/${LAB}/veritaqc-app/api`);
  await page.getByTestId("qcapi-waiting-rows").waitFor({ timeout: 60000 });
  const rule = await page.getByTestId("qcapi-waiting-rule").innerText();
  const rowText = await page.getByTestId(`qcapi-waiting-CHEM1-${stamp}-glux`).innerText();
  const chooser = await page.getByTestId("qcimport-names").innerText();
  check("S4a. the Waiting to be matched list shows the result with its key, analyzer, value, and why (GLU-X isn't a test here), says results wait 30 days and are then dropped, and asks what the test sent means",
    rowText.includes("Chemistry middleware") && rowText.includes("GLU-X") && rowText.includes("100.3 mg/dL") && rule.includes("30 days") && rule.includes("dropped")
      && chooser.includes("Test sent: GLU-X") && !chooser.includes("in the file"), `${rowText} | ${rule} | ${chooser}`);
  await shotOf(page.getByTestId("qcapi-waiting"), "b27-07-waiting-list-light.png");
  await page.getByTestId("qcimport-pick-analyte-glu-x").selectOption("Glucose");
  await page.getByTestId("qcimport-names-save").click();
  await page.getByTestId("qcapi-waiting-empty").waitFor({ timeout: 15000 }).catch(() => {});
  const stored = await v1("GET", `/api/v1/labs/${LAB}/qc-results?result_id=CHEM1-${stamp}-glux`, KEY);
  const remembered = sql("SELECT target FROM qc_import_names WHERE lab_id = ? AND file_text = 'GLU-X'", LAB);
  check("S4b. choosing Glucose for GLU-X stores the waiting result (the list empties) and remembers the name; the sender's status now reads stored",
    await page.getByTestId("qcapi-waiting-empty").isVisible() && stored.body.result?.status === "stored" && remembered?.target === "Glucose", JSON.stringify(stored.body));
  await page.getByTestId(`qcapi-open-${sent.body.submission_id}`).click();
  await page.getByTestId(`qcapi-detail-${sent.body.submission_id}`).waitFor({ timeout: 15000 });
  const detail = await page.getByTestId(`qcapi-detail-${sent.body.submission_id}`).innerText();
  check("S4c. the submission lists each result's status: stored with its run, the rejected one needing a corrective action, the matched one by whom; Take back is offered",
    detail.includes("Stored as a run") && detail.includes("Needs a corrective action") && detail.includes("matched by Made-up Owner Larkspur") && await page.getByTestId(`qcapi-take-back-${sent.body.submission_id}`).isVisible(), detail.slice(0, 400));
  await page.mouse.move(5, 5);
  await page.waitForTimeout(5500); // the "stored" toast closes
  await shotOf(page.getByTestId("qcapi-submissions"), "b27-08-submission-matched-light.png");
  await page.context().close();
}
{
  await v1("POST", `/api/v1/labs/${LAB}/qc-results`, KEY, { results: [{ result_id: `CHEM1-${stamp}-lot`, test: "Glucose", level: "Level 1", lot: "G-9999", value: 99.9, unit: "mg/dL", result_time: ago(10), instrument: "Chemistry 1" }] });
  const page = await openAs(OWNER, `/labs/${LAB}/veritaqc-app/api`, "dark");
  await page.getByTestId("qcapi-waiting-rows").waitFor({ timeout: 60000 });
  const names = await page.getByTestId("qcimport-names").innerText().catch(() => "");
  check("S4d. dark mode: an unknown lot waits, and the chooser offers the lab's lots for Glucose Level 1", (await isDark(page)) && names.includes("G-9999"), names);
  await shotOf(page.getByTestId("qcapi-waiting"), "b27-09-waiting-list-dark.png");
  await page.context().close();
}

// S5. The documentation, light and dark
for (const scheme of ["light", "dark"]) {
  const page = await openAs(OWNER, `/labs/${LAB}/readiness/api-docs`, scheme);
  await page.getByTestId("api-qc-docs").waitFor({ timeout: 60000 });
  const text = await page.getByTestId("api-qc-docs").innerText();
  const readCards = await page.locator("[data-testid^='api-doc--api-v1']").count();
  check(`S5${scheme === "light" ? "a" : "b"}. the documentation (${scheme}): the QC results section with the lab's id, POST and both status GETs, the fields, an example request and answer, and what waiting to be matched means; the 7 read endpoints unchanged; no public OpenAPI file`,
    (scheme === "light" || await isDark(page)) && text.includes(`${LAB} Made-up North Lab`) && text.includes("POST /api/v1/labs/{id}/qc-results") && text.includes("GET /api/v1/labs/{id}/qc-results/{submission_id}")
      && text.includes("result_time") && text.includes("curl -X POST") && text.includes('"verdict": "rejected"') && text.includes("Waiting to be matched means") && readCards === 7
      && (await call("GET", "/api/v1/openapi.json")).status === 404, text.slice(0, 300));
  await shotOf(page.getByTestId("api-qc-docs"), `b27-${scheme === "light" ? "10" : "11"}-docs-qc-${scheme}.png`);
  await page.context().close();
}

// S6. Phone width
{
  const phone = { width: 390, height: 844 };
  const api = await openAs(OWNER, `/labs/${LAB}/veritaqc-app/api`, "light", phone);
  await api.getByTestId("qcapi-submissions").waitFor({ timeout: 60000 });
  check("S6a. phone width: the API results page fits (its tables scroll inside their own box), no sideways scroll", await noSideScroll(api));
  await shot(api, "b27-12-api-page-phone.png", { fullPage: true });
  await api.context().close();
  const qc = await openAs(OWNER, `/labs/${LAB}/veritaqc-app`, "dark", phone);
  await qc.getByTestId("qc-lj-chart").waitFor({ timeout: 60000 });
  await qc.getByTestId("qc-lj-chart").scrollIntoViewIfNeeded();
  check("S6b. phone width, dark: VeritaQC with the API markers fits, no sideways scroll", (await noSideScroll(qc)) && (await qc.getByTestId("qc-lj-api-point").count()) >= 8);
  await shot(qc, "b27-13-veritaqc-chart-phone-dark.png");
  await qc.context().close();
  const docs = await openAs(OWNER, `/labs/${LAB}/readiness/api-docs`, "dark", phone);
  await docs.getByTestId("api-qc-docs").waitFor({ timeout: 60000 });
  await docs.getByTestId("api-qc-docs").scrollIntoViewIfNeeded();
  check("S6c. phone width, dark: the documentation's QC section fits, no sideways scroll", await noSideScroll(docs));
  await shot(docs, "b27-14-docs-phone-dark.png");
  await docs.context().close();
  const acc = await openAs(OWNER, `/labs/${LAB}/readiness/api-access`, "light", phone);
  await acc.getByTestId("api-key-new").waitFor({ timeout: 60000 });
  await acc.getByTestId("api-key-new").click();
  const dlg = acc.getByTestId("api-key-dialog");
  await dlg.waitFor({ timeout: 10000 });
  await dlg.getByTestId("api-key-kind-qc_results").check();
  const box = await dlg.boundingBox().catch(() => null);
  const inner = await dlg.evaluate((el) => el.scrollWidth <= el.clientWidth + 1).catch(() => false);
  check("S6d. phone width: the make-a-key dialog with its kind choice fits the screen", !!box && box.x >= 0 && box.x + box.width <= phone.width + 1 && inner, JSON.stringify(box));
  await shot(acc, "b27-15-make-key-phone.png");
  await acc.context().close();
}

await browser.close();
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
