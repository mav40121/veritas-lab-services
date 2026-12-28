// scripts/verify-direct-indirect-sodium-article-ui.mjs
// Browser receipt for the direct and indirect sodium resource article (/resources/direct-indirect-sodium-explained,
// 2026-12-28). Checks that every sentence, table cell, list item, question and reference in the approved source file is
// on the page word for word, the server-injected title on the plain and the UTM-tagged address (the 1/14/2027 LinkedIn
// first comment), the Resources card, the sitemap entry, no dashes, dark mode and a phone.
// Runs against a LOCAL production build. Usage:
//   PW_BASE=http://localhost:5197 SOURCE_MD=<approved .md> OUT=<dir> node scripts/verify-direct-indirect-sodium-article-ui.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const BASE = process.env.PW_BASE || "http://localhost:5197", OUT = process.env.OUT || ".", SRC = process.env.SOURCE_MD;
if (!SRC) throw new Error("SOURCE_MD is required: the approved article file.");
fs.mkdirSync(OUT, { recursive: true });
const SLUG = "/resources/direct-indirect-sodium-explained";
const UTM = `${SLUG}?utm_source=linkedin&utm_medium=comment&utm_campaign=direct-indirect-sodium-explained&utm_content=post-20270114`;
const H1 = "Two Sodium Results, Both Correct: Direct and Indirect Sodium Explained";
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const norm = (s) => s.replace(/\s+/g, " ").trim();

// What the page must say, read from the approved file: everything after the header lines, less the markdown marks.
const md = fs.readFileSync(SRC, "utf8").split(/\r?\n/);
check("the source's first line is the article title", md[0].replace(/^#\s*/, "").trim() === H1, md[0]);
const expected = [];
for (const raw of md.slice(7)) {
  const line = raw.trim();
  if (!line || /^\|?\s*-{3}/.test(line) || /^## References$/.test(line)) continue;
  if (line.startsWith("|")) {
    const cells = line.split("|").map((c) => c.trim()).filter(Boolean);
    expected.push(...cells); // the header row's two cells and every row's label and cells
    continue;
  }
  let t = line.replace(/^#+\s*/, "").replace(/\*\*/g, "");
  if (/^- /.test(t)) t = t.slice(2);
  if (/^\d+\.\s/.test(line) && !/^#/.test(line)) t = t.replace(/^\d+\.\s/, "");
  expected.push(norm(t));
}

const fetchPage = async (p) => { const r = await fetch(BASE + p); const t = await r.text(); return { s: r.status, title: (t.match(/<title>([^<]*)<\/title>/i) || [])[1] || "" }; };
for (const p of [SLUG, UTM]) {
  const h = await fetchPage(p);
  check(`server sends 200 and the article's own title (${p === SLUG ? "plain" : "with UTM tags"})`, h.s === 200 && /Direct vs Indirect Sodium: Why the Chemistry and Blood Gas Analyzers Disagree/.test(h.title), `${h.s} ${h.title}`);
}
const sitemap = await (await fetch(BASE + "/sitemap.xml")).text();
check("the sitemap lists it", sitemap.includes(`https://www.veritaslabservices.com${SLUG}</loc>`));

const browser = await chromium.launch();
const errors = [];
const open = async (opts, url = SLUG) => {
  const page = await browser.newPage(opts);
  page.on("pageerror", (e) => errors.push(String(e.message || e).slice(0, 160)));
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 160)); });
  await page.goto(BASE + url, { waitUntil: "networkidle" });
  return page;
};
const page = await open({ viewport: { width: 1280, height: 1000 } }, UTM);
await page.getByRole("heading", { level: 1 }).waitFor({ timeout: 20000 });
const text = norm(await page.locator("body").innerText());
const missing = expected.filter((e) => !text.includes(e));
check(`every line of the approved file is on the page word for word (${expected.length} pieces)`, missing.length === 0, missing.slice(0, 3).join(" || "));
check("the title, label and byline", (await page.getByRole("heading", { level: 1 }).innerText()).trim() === H1 && text.includes("Analytical")
  && text.includes("By Michael Veri, MS, MBA, MLS(ASCP), CPHQ · 7 min read · December 2026"));
check("the table has 4 rows, the laboratory list 7 items, the questions 7, the references 10",
  (await page.locator('[data-testid="sodium-methods-table"] tbody tr').count()) === 4
  && (await page.locator('[data-testid="lab-steps"] li').count()) === 7
  && (await page.locator('[data-testid="seven-questions"] li').count()) === 7
  && (await page.locator("#references li").count()) === 10);
const pmids = ["42729988", "37373769", "34522544", "22227082", "17377102", "18986099", "27676606", "31167167", "24074529", "24569125"];
check("every PMID in the references is on the page", pmids.every((p) => text.includes(`PMID ${p}`)));
const main = await page.locator("main, #root").first().innerText();
check("no em or en dashes on the page", !/[\u2013\u2014]/.test(main));
await page.screenshot({ path: path.join(OUT, "sodium-top.png") });
await page.locator('[data-testid="sodium-methods-table"]').scrollIntoViewIfNeeded();
await page.screenshot({ path: path.join(OUT, "sodium-table.png") });
await page.locator('[data-testid="lab-steps"]').scrollIntoViewIfNeeded();
await page.screenshot({ path: path.join(OUT, "sodium-lab-steps.png") });
await page.locator("#references").scrollIntoViewIfNeeded();
await page.screenshot({ path: path.join(OUT, "sodium-references.png") });

const res = await open({ viewport: { width: 1280, height: 1000 } }, "/resources");
const card = res.locator(`a[href="${SLUG}"]`).first();
check("the Resources page lists it and links to it", (await card.count()) > 0 && (await res.locator("body").innerText()).includes(H1));
await card.scrollIntoViewIfNeeded();
await res.screenshot({ path: path.join(OUT, "sodium-resources-card.png") });

const dark = await open({ viewport: { width: 1280, height: 1000 }, colorScheme: "dark" });
await dark.evaluate(() => { localStorage.setItem("theme", "dark"); document.documentElement.classList.add("dark"); });
await dark.locator('[data-testid="sodium-methods-table"]').scrollIntoViewIfNeeded();
await dark.screenshot({ path: path.join(OUT, "sodium-dark.png") });
check("dark mode renders the table", await dark.evaluate(() => document.documentElement.classList.contains("dark")) && (await dark.locator('[data-testid="sodium-methods-table"] tbody tr').count()) === 4);
const phone = await open({ viewport: { width: 390, height: 844 } });
check("no sideways scroll at 390 px (the table scrolls inside its box)", await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
await phone.screenshot({ path: path.join(OUT, "sodium-phone.png") });
await phone.locator('[data-testid="sodium-methods-table"]').scrollIntoViewIfNeeded();
await phone.screenshot({ path: path.join(OUT, "sodium-phone-table.png") });
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
