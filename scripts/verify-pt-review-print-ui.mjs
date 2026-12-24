// scripts/verify-pt-review-print-ui.mjs
//
// Browser receipt for printing VeritaPT event reviews (Michael 2026-12-23: "build and easy way to print the documented review or
// provide it to a surveyor"; server/ptReviews.ts, server/ptReviewPdf.ts, client/src/components/veritapt/PtEventsTab.tsx and
// PtReviewSection.tsx). On a LOCAL production build with a scratch DB, made-up lab, people and PT results only:
//   R1. the events list's Review column has Print on a reviewed event; it downloads that review with the lab, its CLIA, the results,
//       the laboratory's evaluation and the director or designee review
//   R2. on the event, Print review downloads the same review (an unacceptable event's, with its investigation and "Not yet recorded")
//   R3. Print reviews (PDF) downloads every review the list shows, each on its own page, under the cover line
//   R4. the list's date filter narrows the packet; with no reviewed event shown the button is off
//   R5. dark mode, and the list at phone width doesn't scroll sideways
// Usage: PW_BASE=http://localhost:5341 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-pt-review-print-ui.mjs
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");

const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
fs.mkdirSync(OUT, { recursive: true });
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail && !cond ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const withDb = (fn) => { const db = new Database(process.env.SCRATCH_DB); db.pragma("foreign_keys = OFF"); try { return fn(db); } finally { db.close(); } };
const sql = (q, ...a) => withDb((db) => (/^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid));
const insert = (table, values) => withDb((db) => {
  const row = { ...values };
  for (const c of db.prepare(`PRAGMA table_info(${table})`).all()) if (c.notnull && c.dflt_value == null && !(c.name in row) && c.name !== "id") row[c.name] = /_at$|date/i.test(c.name) ? "2026-11-10T00:00:00Z" : /INT|REAL/i.test(c.type) ? 0 : "x";
  const keys = Object.keys(row);
  return Number(db.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map((k) => "@" + k).join(",")})`).run(row).lastInsertRowid);
});
const pw = ["Pt", "Prn", "77!"].join("-");
const stamp = Date.now();
const register = async (tag, name) => {
  const email = `ptprint-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital' WHERE email = ?", email);
  return { email, name, token: r.body.token, id: sql("SELECT id FROM users WHERE email = ?", email).id };
};
const member = (lab, u, role = "staff") => sql("INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, '{}', 'active', 0, datetime('now'), datetime('now'), datetime('now'))", lab, u.id, role);
// Every VeritaAssure PDF ends with its copyright and license page; the review's own pages come first.
const pdfText = (file) => JSON.parse(execFileSync("python", ["-E", "-c", "import sys, json, fitz\nsys.stdout.reconfigure(encoding='utf-8')\nprint(json.dumps([p.get_text() for p in fitz.open(sys.argv[1])]))", file]).toString("utf-8")).map((p) => p.replace(/\s+/g, " ")).filter((p) => !p.trimStart().startsWith("Copyright and License Terms"));
const pagePng = (file, i, name) => { try { execFileSync("python", ["-E", "-c", "import sys,fitz; fitz.open(sys.argv[1])[int(sys.argv[2])].get_pixmap(dpi=110).save(sys.argv[3])", file, String(i), path.join(OUT, name)]); } catch (e) { check(`${name} rendered`, false, String(e).slice(0, 160)); } };

// Made-up people, lab and results (scratch DB only)
const owner = await register("owner", "Avery Owner"), ed = await register("ed", "Ed Editor");
const A = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName: "Alder Creek Lab", plan: "hospital" })).body.labId;
const CLIA = `22D${String(stamp).slice(-7)}`;
sql("UPDATE labs SET has_completed_onboarding = 1, lab_name = 'Alder Creek Lab', clia_number = ?, is_demo = 0, plan = 'hospital', subscription_status = 'active' WHERE id = ?", CLIA, A);
member(A, ed);
insert("user_seats", { owner_user_id: owner.id, seat_email: ed.email, seat_user_id: ed.id, status: "active", permissions: JSON.stringify({ mode: "edit_all" }), invite_token: `ptprint-${stamp}-${ed.id}`, lab_id: A, seat_type: "active", accepted_at: new Date().toISOString() });
const P = (rest) => `/api/labs/${A}/pt/${rest}`;
const chem = (await call("POST", P("enrollments"), { vendor: "CAP", program_name: "Chemistry Core", pt_category: "General Chemistry", year_enrolled: 2026 }, ed.token)).body.id;
const heme = (await call("POST", P("enrollments"), { vendor: "API", program_name: "Hematology", pt_category: "Hematology", year_enrolled: 2026 }, ed.token)).body.id;
const rec = async (body) => (await call("POST", P("results"), body, ed.token)).body;
const glu = await rec({ enrollment_id: chem, event_id: "2026-B", event_date: "2026-03-02", analyte: "Glucose", your_result: 130, peer_mean: 100, peer_sd: 5, acceptable_low: 90, acceptable_high: 110, pass_fail: "fail" });
await rec({ enrollment_id: chem, event_id: "2026-B", event_date: "2026-03-02", analyte: "Sodium", your_result: 140, peer_mean: 139, peer_sd: 1.5, acceptable_low: 135, acceptable_high: 143, pass_fail: "pass" });
const cell = await rec({ enrollment_id: heme, event_id: "BCI-1", event_date: "2026-06-01", analyte: "Blood cell identification", pass_fail: "ungraded", ungraded_reason: "educational" });
const today = (await call("GET", P("events"), undefined, ed.token)).body.today;
await call("POST", P(`results/${cell.id}/evaluations`), { method: "peer_group", acceptance_criteria: "Matches the intended response", result_summary: "Atypical lymphocyte, as intended", conclusion: "pass", performed_date: today }, ed.token);
const inv = (await call("POST", P("investigations"), { result_id: glu.id }, ed.token)).body.id;
const review = async (resultId, extra = {}) => {
  const d = (await call("GET", P(`events/${resultId}`), undefined, ed.token)).body;
  return (await call("POST", P("event-reviews"), { result_id: resultId, review_token: d.review_token, corrective_action_ids: [], finding_ids: [], investigation_ids: [], notes: "Reviewed at the monthly QA meeting.", ...extra }, ed.token)).body;
};
const rGlu = await review(glu.id, { investigation_ids: [inv] });
const rCell = await review(cell.id);
await call("POST", P(`event-reviews/${rCell.id}/director-review`), {}, ed.token);
check("fixture: two made-up events reviewed, one with a director or designee review", !!rGlu?.id && !!rCell?.id, `${JSON.stringify(rGlu)} ${JSON.stringify(rCell)}`);

const tid = (id) => `[data-testid="${id}"]`;
const shot = async (page, name, sel) => { if (sel) await page.locator(sel).first().scrollIntoViewIfNeeded(); await page.waitForTimeout(400); await page.screenshot({ path: path.join(OUT, `ptprint_${name}.png`) }); };
const browser = await chromium.launch();
const openAs = async (who, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1440, height: 1000 }, colorScheme: opts.colorScheme || "light", acceptDownloads: true });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => check("no page error", false, String(e)));
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, who.token]);
  await page.evaluate(([t, u, l, dark]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(u.user || u)); localStorage.setItem("veritas_active_lab_id", String(l)); localStorage.setItem("theme", dark ? "dark" : "light"); localStorage.setItem(`onboarding_dismissed_${(u.user || u).id}`, "1"); }, [who.token, me, A, opts.colorScheme === "dark"]);
  await page.goto(`${BASE}/labs/${A}/veritapt/app`, { waitUntil: "networkidle" });
  if (opts.colorScheme === "dark") await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.waitForSelector(tid("pt-tabs"), { timeout: 30000 });
  await page.click(tid("pt-tab-events"));
  await page.waitForSelector(tid("pt-event-row"));
  return page;
};
const download = async (page, sel, name) => {
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 90000 }), page.click(sel)]);
  const file = path.join(OUT, name);
  await dl.saveAs(file);
  return { file, suggested: dl.suggestedFilename(), pages: pdfText(file) };
};

// R1: Print from the events list
let page = await openAs(ed);
await shot(page, "events_list", tid("pt-events"));
check("R1. each reviewed event's row has Print", await page.locator(tid(`pt-event-print-review-${rCell.id}`)).count() === 1 && await page.locator(tid(`pt-event-print-review-${rGlu.id}`)).count() === 1);
const one = await download(page, tid(`pt-event-print-review-${rCell.id}`), "PTPRINT_single_review.pdf");
const p1 = one.pages[0] || "";
check("R1. Print downloads that review: lab, CLIA, the result as reviewed, the laboratory's evaluation, the director or designee review, on one page",
  one.suggested === `VeritaPT_Event_Review_${rCell.id}.pdf` && one.pages.length === 1 && p1.includes("PROFICIENCY TESTING EVENT REVIEW") && p1.includes("Alder Creek Lab") && p1.includes(`CLIA: ${CLIA}`)
  && p1.includes("Blood cell identification") && p1.includes("Educational challenge") && p1.includes("Matches the intended response") && p1.includes("Recorded by Ed Editor") && p1.includes("Not an electronic signature.")
  && p1.includes("42 CFR §493.1236(a)") && p1.includes("Confidential - For Internal Lab Use Only") && p1.includes("Page 1 of 2") && !p1.includes("\u2014"), p1.slice(0, 400));
pagePng(one.file, 0, "ptprint_single_review_p1.png");

// R2: Print review on the event
// An event's row opens by its newest result (shared/ptEvents.ts PtEvent.id), not by the glucose result.
const chemEventId = (await call("GET", P("events"), undefined, ed.token)).body.events.find((e) => e.results.some((r) => r.id === glu.id))?.id;
await page.click(tid(`pt-event-open-${chemEventId}`));
await page.waitForSelector(tid(`pt-review-print-${rGlu.id}`), { timeout: 30000 });
await shot(page, "event_review_section", tid(`pt-review-record-${rGlu.id}`));
const two = await download(page, tid(`pt-review-print-${rGlu.id}`), "PTPRINT_unacceptable_review.pdf");
const q1 = two.pages[0] || "";
check("R2. Print review downloads the event's review: the unacceptable result, its investigation, the director or designee review not yet recorded",
  two.suggested === `VeritaPT_Event_Review_${rGlu.id}.pdf` && q1.includes("Glucose") && q1.includes("Unacceptable") && q1.includes("90 - 110") && q1.includes(`PT investigation #${inv} of `) && q1.includes("Not yet recorded.") && q1.includes("Reviewed at the monthly QA meeting."), q1.slice(0, 400));
pagePng(two.file, 0, "ptprint_unacceptable_review_p1.png");
await page.keyboard.press("Escape");
await page.waitForTimeout(500);

// R3: the packet
const pack = await download(page, tid("pt-events-print-reviews"), "PTPRINT_packet.pdf");
check("R3. Print reviews (PDF) downloads every review shown, each on its own page, under the cover line",
  /^VeritaPT_Event_Reviews_\d{4}-\d{2}-\d{2}\.pdf$/.test(pack.suggested) && pack.pages.length === 2 && pack.pages.every((p) => (p.match(/PROFICIENCY TESTING EVENT REVIEW/g) || []).length === 1)
  && pack.pages[0].includes("event dates any to any, all programs. 2 reviews of 2 events.") && pack.pages[0].includes("BCI-1") && pack.pages[1].includes("2026-B"), `${pack.pages.length} ${pack.pages[0]?.slice(0, 300)}`);
pagePng(pack.file, 0, "ptprint_packet_p1.png");
pagePng(pack.file, 1, "ptprint_packet_p2.png");

// R4: the filters
await page.fill(tid("pt-filter-from"), "2026-05-01");
await page.waitForTimeout(400);
const narrow = await download(page, tid("pt-events-print-reviews"), "PTPRINT_packet_from_may.pdf");
check("R4. the date filter narrows the packet and the cover says so", narrow.pages.length === 1 && narrow.pages[0].includes("event dates 2026-05-01 to any") && narrow.pages[0].includes("BCI-1"), narrow.pages[0]?.slice(0, 200));
await page.fill(tid("pt-filter-from"), "2030-01-01");
await page.waitForTimeout(400);
check("R4. with no reviewed event shown, Print reviews is off", await page.locator(tid("pt-events-print-reviews")).isDisabled());
await page.context().close();

// R5: dark mode, phone width
page = await openAs(ed, { colorScheme: "dark" });
await shot(page, "events_list_dark", tid("pt-events"));
check("R5. dark mode shows the print buttons", await page.locator(tid("pt-events-print-reviews")).isVisible() && await page.locator(tid(`pt-event-print-review-${rCell.id}`)).isVisible());
await page.context().close();
page = await openAs(ed, { viewport: { width: 390, height: 844 } });
await shot(page, "events_list_phone", tid("pt-events"));
const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check("R5. at 390 px the page doesn't scroll sideways and Print reviews is there", sideways <= 1 && await page.locator(tid("pt-events-print-reviews")).isVisible(), `scroll ${sideways}`);
await page.context().close();

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
