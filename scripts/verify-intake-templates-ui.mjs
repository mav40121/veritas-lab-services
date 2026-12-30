// scripts/verify-intake-templates-ui.mjs
// Browser receipt for the data templates page (/resources/data-templates, Michael 2026-12-30, option 1). Loads the page in a
// real browser, checks the server-sent title, the sitemap, the Resources menu link and the Resources card, then clicks every
// Download and opens each file it saves: About first with the template's title and the blank identity line.
// With TOKEN set (a session for a signed-in user, kept in the browser as the app keeps it), it clicks Download again and
// checks the file carries that user's current laboratory's name, as the page says it will. Dark mode and a phone too.
//   PW_BASE=http://localhost:5197 OUT=<dir> [TOKEN=<session>] node scripts/verify-intake-templates-ui.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const ExcelJS = require("exceljs");
const BASE = process.env.PW_BASE || "http://localhost:5197", OUT = process.env.OUT || ".";
const TOKEN = process.env.TOKEN || "";
fs.mkdirSync(OUT, { recursive: true });
const SLUG = "/resources/data-templates";
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

const list = await (await fetch(`${BASE}/api/intake-templates`)).json();
const templates = list.templates || [];
check("the template list answers signed out", templates.length >= 9, `${templates.length}`);
const r = await fetch(BASE + SLUG);
const title = ((await r.text()).match(/<title>([^<]*)<\/title>/i) || [])[1] || "";
check("server sends 200 and the page's own title", r.status === 200 && /Data Templates/.test(title), `${r.status} ${title}`);
check("the sitemap lists it", (await (await fetch(BASE + "/sitemap.xml")).text()).includes(`https://www.veritaslabservices.com${SLUG}</loc>`));

const browser = await chromium.launch();
const errors = [];
const open = async (opts, url = SLUG, token = "", user = null) => {
  const ctx = await browser.newContext({ ...opts, acceptDownloads: true });
  if (token) await ctx.addInitScript(([tk, u]) => { localStorage.setItem("veritas_token", tk); if (u) { localStorage.setItem("veritas_user", JSON.stringify(u)); localStorage.setItem(`onboarding_dismissed_${u.id}`, "1"); } }, [token, user]);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e.message || e).slice(0, 160)));
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 160)); });
  await page.goto(BASE + url, { waitUntil: "networkidle" });
  return page;
};
const save = async (page, key) => {
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), page.getByTestId(`download-${key}`).click()]);
  const file = path.join(OUT, `${key}${TOKEN && page.__signedIn ? "-signed-in" : ""}.xlsx`);
  await dl.saveAs(file);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  return { wb, name: dl.suggestedFilename(), file };
};

// Signed out
const page = await open({ viewport: { width: 1280, height: 1000 } });
await page.getByRole("heading", { level: 1 }).waitFor({ timeout: 20000 });
check("the page heading", (await page.getByRole("heading", { level: 1 }).innerText()).trim() === "Data Templates: Send Us Your Laboratory's Information");
check("a card for every template", (await Promise.all(templates.map((t) => page.getByTestId(`template-card-${t.key}`).count()))).every((n) => n === 1));
check("signed out, the page says the copies are blank", (await page.getByTestId("data-templates-blank-note").count()) === 1);
const main = await page.locator("main, #root").first().innerText();
check("no em or en dashes on the page", !/[\u2013\u2014]/.test(main));
await page.screenshot({ path: path.join(OUT, "data-templates-top.png") });
for (const t of templates) {
  const { wb, name } = await save(page, t.key);
  const about = wb.getWorksheet("About");
  check(`Download ${t.key}: saves ${t.file}, About first, blank identity`, name === t.file && wb.worksheets[0].name === "About" && about.getCell("A1").value === t.title && String(about.getCell("A2").value).startsWith("Prepared for: ____"), `${name} ${wb.worksheets[0]?.name}`);
}
await page.getByTestId("template-card-staff-roster").scrollIntoViewIfNeeded();
await page.screenshot({ path: path.join(OUT, "data-templates-cards.png") });

// The Resources menu and the Resources page lead here
const home = await open({ viewport: { width: 1280, height: 1000 } }, "/resources");
check("the Resources page has a card linking here", (await home.locator(`a[href="${SLUG}"]`).count()) > 0);
await home.getByRole("button", { name: /Resources/ }).first().click().catch(() => {});
const navLink = home.getByTestId("nav-data-templates");
check("the Resources menu lists Data Templates", (await navLink.count()) > 0);
if (await navLink.count()) { await navLink.first().click(); await home.waitForURL(`**${SLUG}`, { timeout: 15000 }).catch(() => {}); check("the menu link opens the page", home.url().endsWith(SLUG), home.url()); }

// Signed in
if (TOKEN) {
  const me = await (await fetch(`${BASE}/api/auth/me`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json();
  const labs = await (await fetch(`${BASE}/api/labs/me`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json();
  const current = (labs || []).find((m) => m.isPrimaryLab) || (labs || [])[0];
  const signed = await open({ viewport: { width: 1280, height: 1000 } }, SLUG, TOKEN, me);
  signed.__signedIn = true;
  await signed.getByTestId("data-templates-stamped-note").waitFor({ timeout: 20000 });
  check("signed in, the page names the current laboratory", (await signed.getByTestId("data-templates-stamped-note").innerText()).includes(current?.labName || "<none>"), current?.labName);
  const { wb } = await save(signed, "test-menu");
  const line = String(wb.getWorksheet("About").getCell("A2").value);
  check("signed in, the download carries that laboratory's name and CLIA", line === `Prepared for: ${current.labName}    CLIA: ${current.cliaNumber || "Not on file"}`, line);
  check("signed in, the Laboratory sheet holds the name", wb.getWorksheet("Laboratory").getCell("B2").value === current.labName);
  await signed.screenshot({ path: path.join(OUT, "data-templates-signed-in.png") });
}

const dark = await open({ viewport: { width: 1280, height: 1000 }, colorScheme: "dark" });
await dark.evaluate(() => { localStorage.setItem("theme", "dark"); document.documentElement.classList.add("dark"); });
await dark.screenshot({ path: path.join(OUT, "data-templates-dark.png") });
const phone = await open({ viewport: { width: 390, height: 844 } });
check("no sideways scroll at 390 px", await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
await phone.screenshot({ path: path.join(OUT, "data-templates-phone.png") });
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
