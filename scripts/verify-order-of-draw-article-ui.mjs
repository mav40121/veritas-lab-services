// scripts/verify-order-of-draw-article-ui.mjs
// Browser receipt for the order of draw resource article (/resources/order-of-draw-explained, 2026-12-21). Checks that
// every sentence, table cell, question and reference in the approved source file is on the page word for word, the
// server-injected title on the plain and the UTM-tagged address (the 1/7/2027 LinkedIn first comment), the two buttons'
// targets, the Resources card, the fixed mock inspection button on an older article, no dashes, dark mode and a phone.
// Runs against a LOCAL production build. Usage:
//   PW_BASE=http://localhost:5332 SOURCE_MD=<approved .md> OUT=<dir> node scripts/verify-order-of-draw-article-ui.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const BASE = process.env.PW_BASE || "http://localhost:5332", OUT = process.env.OUT || ".", SRC = process.env.SOURCE_MD;
const SLUG = "/resources/order-of-draw-explained";
const UTM = `${SLUG}?utm_source=linkedin&utm_medium=comment&utm_campaign=order-of-draw-explained&utm_content=post-20270107`;
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const norm = (s) => s.replace(/\s+/g, " ").trim();

// What the page must say, read from the approved file: everything after the header lines, less the markdown marks.
const md = fs.readFileSync(SRC, "utf8").split(/\r?\n/);
const expected = [];
for (const raw of md.slice(7)) {
  const line = raw.trim();
  if (!line || /^\|?-{3}/.test(line) || /^## (References|Closing box)$/.test(line) || /^Buttons:/.test(line)) continue;
  if (line.startsWith("|")) {
    const cells = line.split("|").map((c) => c.trim()).filter(Boolean);
    if (cells[0] === "Order") continue; // header row
    expected.push(...cells.slice(1));
    continue;
  }
  let t = line.replace(/^#+\s*/, "").replace(/\*\*/g, "");
  if (/^\d+\.\s/.test(line) && !/^#/.test(line)) t = t.replace(/^\d+\.\s/, "");
  expected.push(norm(t));
}

const html = async (p) => { const r = await fetch(BASE + p); const t = await r.text(); return { s: r.status, title: (t.match(/<title>([^<]*)<\/title>/i) || [])[1] || "" }; };
for (const p of [SLUG, UTM]) {
  const h = await html(p);
  check(`server sends 200 and the article's own title (${p === SLUG ? "plain" : "with UTM tags"})`, h.s === 200 && /Order of Draw Explained/.test(h.title), `${h.s} ${h.title}`);
}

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
check("the title, label and byline", text.includes("Order of Draw: Teach the Why, Not the Colors") && text.includes("Preanalytical")
  && text.includes("By Michael Veri, MS, MBA, MLS(ASCP), CPHQ · 7 min read · December 2026"));
check("the order table has 6 tubes and the 7 questions are listed", (await page.locator('[data-testid="order-of-draw-table"] tbody tr').count()) === 6
  && (await page.locator('[data-testid="seven-questions"] li').count()) === 7);
const main = await page.locator("main, #root").first().innerText();
check("no em or en dashes on the page", !/[\u2013\u2014]/.test(main));
const comp = await page.getByRole("link", { name: /Explore VeritaComp/ }).getAttribute("href");
const mock = await page.getByRole("link", { name: /Book a mock inspection/ }).getAttribute("href");
check("the buttons go to VeritaComp and to the Services page", comp === "/veritacomp" && mock === "/services", `${comp} ${mock}`);
await page.screenshot({ path: path.join(OUT, "order-of-draw-top.png") });
await page.locator('[data-testid="order-of-draw-table"]').scrollIntoViewIfNeeded();
await page.screenshot({ path: path.join(OUT, "order-of-draw-table.png") });
await page.getByRole("link", { name: /Explore VeritaComp/ }).scrollIntoViewIfNeeded();
await page.screenshot({ path: path.join(OUT, "order-of-draw-closing.png") });
await page.getByRole("link", { name: /Book a mock inspection/ }).click();
await page.waitForURL(/\/services$/, { timeout: 15000 }).catch(() => {});
const mockHeading = await page.getByText("Regulatory Readiness and Mock Inspections").first().waitFor({ timeout: 20000 }).then(() => true, () => false);
check("Book a mock inspection opens the Services page with its mock inspection section", /\/services$/.test(page.url()) && mockHeading, page.url());

const res = await open({ viewport: { width: 1280, height: 1000 } }, "/resources");
const card = res.locator(`a[href="${SLUG}"]`).first();
check("the Resources page lists it and links to it", (await card.count()) > 0 && /Order of Draw: Teach the Why, Not the Colors/.test(await res.locator("body").innerText()));
const old = await open({ viewport: { width: 1280, height: 1000 } }, "/resources/post-analytical-critical-values-corrected-reports");
check("an older article's mock inspection button now goes to Services", (await old.getByRole("link", { name: /Book a mock inspection/ }).getAttribute("href")) === "/services");

const dark = await open({ viewport: { width: 1280, height: 1000 }, colorScheme: "dark" });
await dark.evaluate(() => { localStorage.setItem("theme", "dark"); document.documentElement.classList.add("dark"); });
await dark.locator('[data-testid="order-of-draw-table"]').scrollIntoViewIfNeeded();
await dark.screenshot({ path: path.join(OUT, "order-of-draw-dark.png") });
check("dark mode renders the table", await dark.evaluate(() => document.documentElement.classList.contains("dark")) && (await dark.locator('[data-testid="order-of-draw-table"] tbody tr').count()) === 6);
const phone = await open({ viewport: { width: 390, height: 844 } });
check("no sideways scroll at 390 px (the table scrolls inside its box)", await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
await phone.screenshot({ path: path.join(OUT, "order-of-draw-phone.png") });
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
