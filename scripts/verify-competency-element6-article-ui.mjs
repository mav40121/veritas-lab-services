// scripts/verify-competency-element6-article-ui.mjs
// Browser receipt for the CLIA competency element 6 resource article (/resources/clia-competency-element-6-problem-solving,
// 2026-12-30, Michael: "make an article about this and post it to resources"). Checks the server-injected title, the sitemap
// entry, the Resources card, that the approved text's key sentences are on the page word for word, the six sections, no em or
// en dashes, the trademark marks, dark mode and a phone. Runs against a local production build or production.
//   PW_BASE=http://localhost:5197 OUT=<dir> node scripts/verify-competency-element6-article-ui.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const BASE = process.env.PW_BASE || "http://localhost:5197", OUT = process.env.OUT || ".";
fs.mkdirSync(OUT, { recursive: true });
const SLUG = "/resources/clia-competency-element-6-problem-solving";
const H1 = "CLIA Competency Element 6: A Simple, Defensible Way to Assess Problem-Solving Skills";
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const norm = (s) => s.replace(/\s+/g, " ").trim();

// Key sentences from the text Michael approved on 2026-12-30 (option 1).
const expected = [
  "CLIA gives element 6 five words: \"Assessment of problem solving skills.\" It names no method, no form and no number of questions.",
  "listed in 42 CFR 493.1413(b)(8) for moderate complexity testing and 493.1451(b)(8) for high complexity testing.",
  "Each person is assessed at least twice during their first year of testing patient specimens, then at least annually.",
  "CMS's competency brochure (revised May 2025) says the six procedures apply to every test a person performs, even when several tests run on one platform.",
  "My rule: one question for each test system or unique test the person performs, and a 100% score required to pass. That covers element 6.",
  "With an 80% passing score, a tech could miss every question on one test system and still pass, leaving that system with no problem-solving assessment at all.",
  "Take the right answer from your own procedure.",
  "Blood bank: the forward and reverse type do not agree. What happens next, and what can be issued in the meantime?",
  "For any miss: the retraining, the retake and the result.",
  "A missed question with no record of retraining and a retake.",
  "Set the passing score to 100% and write one question per test system.",
];
const sections = ["What CLIA requires", "One question per test system, and 100% to pass", "Write questions that test a decision", "What to document", "Three things that weaken element 6", "How VeritaComp™ handles element 6"];

const r = await fetch(BASE + SLUG);
const html = await r.text();
const title = (html.match(/<title>([^<]*)<\/title>/i) || [])[1] || "";
check("server sends 200 and the article's own title", r.status === 200 && /CLIA Competency Element 6: How to Assess Problem-Solving Skills/.test(title), `${r.status} ${title}`);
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
const page = await open({ viewport: { width: 1280, height: 1000 } });
await page.getByRole("heading", { level: 1 }).waitFor({ timeout: 20000 });
const text = norm(await page.locator("body").innerText());
const missing = expected.filter((e) => !text.includes(norm(e)));
check(`the approved key sentences are on the page word for word (${expected.length})`, missing.length === 0, missing.slice(0, 3).join(" || "));
check("the title, label and byline", (await page.getByRole("heading", { level: 1 }).innerText()).trim() === H1 && text.includes("Personnel & Competency")
  && text.includes("By Michael Veri, MS, MBA, MLS(ASCP), CPHQ · 5 min read · December 2026"));
const h2 = (await page.locator("h2").allInnerTexts()).map((t) => t.trim());
check("all six sections, in order", sections.every((s, i) => h2[i] === s), h2.join(" | "));
const main = await page.locator("main, #root").first().innerText();
check("no em or en dashes on the page", !/[\u2013\u2014]/.test(main));
check("VeritaComp carries TM and VeritaAssure the registered mark", main.includes("VeritaComp\u2122") && main.includes("VeritaAssure\u00AE") && !main.includes("VeritaComp" + "\u00AE"));
check("the brochures article link works", (await page.locator('a[href="/resources/clia-brochures-every-lab-leader-should-read"]').count()) > 0);
await page.screenshot({ path: path.join(OUT, "element6-top.png") });
await page.locator("#rule").scrollIntoViewIfNeeded();
await page.screenshot({ path: path.join(OUT, "element6-rule.png") });

const res = await open({ viewport: { width: 1280, height: 1000 } }, "/resources");
const card = res.locator(`a[href="${SLUG}"]`).first();
check("the Resources page lists it and links to it", (await card.count()) > 0 && (await res.locator("body").innerText()).includes(H1));
await card.scrollIntoViewIfNeeded();
await res.screenshot({ path: path.join(OUT, "element6-resources-card.png") });

const dark = await open({ viewport: { width: 1280, height: 1000 }, colorScheme: "dark" });
await dark.evaluate(() => { localStorage.setItem("theme", "dark"); document.documentElement.classList.add("dark"); });
await dark.screenshot({ path: path.join(OUT, "element6-dark.png") });
const phone = await open({ viewport: { width: 390, height: 844 } });
check("no sideways scroll at 390 px", await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
await phone.screenshot({ path: path.join(OUT, "element6-phone.png") });
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
