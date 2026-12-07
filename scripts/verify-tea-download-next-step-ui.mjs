// scripts/verify-tea-download-next-step-ui.mjs
// Receipt for the TEa download next step (SEO handoff 2026-12-07, Michael's option 1). Local build only:
//   PW_BASE=http://localhost:5293 OUT=<dir> node scripts/verify-tea-download-next-step-ui.mjs
// (vls-ops/ui_run_repo_port.sh builds, serves a scratch DB on UI_PORT, and runs this.)
// For each of the six download boxes it submits a reserved address (the endpoint answers success and stores and sends
// nothing) and reads the confirmation:
//   1. the two TEa pages (article and lookup, source upgrade-tea-table) show, under "If it did not begin", the line
//      "Using these limits in a verification study? VeritaCheck® applies ... See how VeritaCheck® works", whose link is
//      /veritacheck in the same tab; no "free" in it; no em or en dash
//   2. the other four downloads (mock inspection, EP26, CPRT, method comparison) show the confirmation without it
//   3. clicking the link opens /veritacheck in the same tab and fires the GA4 event next_step_click with the source.
//      GA runs only on a production host and never under automation, so this step maps www.veritaslabservices.com to the
//      local server inside the browser (--host-resolver-rules), hides navigator.webdriver, and aborts every request that
//      is not to the local server, so nothing reaches Google or the live site. The event is read from window.dataLayer.
//   4. light, dark and phone width (no sideways scroll), with screenshots of the TEa confirmation.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");

const BASE = process.env.PW_BASE || "";
const OUT = process.env.OUT || ".";
if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(BASE)) {
  console.error("Refusing to run: PW_BASE must be a local build with a port (localhost or 127.0.0.1).");
  process.exit(2);
}
const PORT = new URL(BASE).port;
const EMAIL = "name@example.test"; // reserved: the endpoint answers success and stores and sends nothing
const LEAD = "Using these limits in a verification study?";
const TEXT = "VeritaCheck® applies the CLIA PT limit when your lab uses one, or a criterion your director adopts, and writes the CFR-cited report ready for signature.";
const LINK = "See how VeritaCheck® works";

const PAGES = [
  { key: "tea-article", path: "/resources/clia-tea-what-lab-directors-dont-know", source: "upgrade-tea-table", next: true },
  { key: "tea-lookup", path: "/resources/clia-tea-lookup", source: "upgrade-tea-table", next: true },
  { key: "mock", path: "/resources/tjc-laboratory-inspection-what-to-expect", source: "upgrade-mock-checklist", next: false },
  { key: "ep26", path: "/resources/ep26-reagent-lot-verification", source: "upgrade-lot-log", next: false },
  { key: "cprt", path: "/resources/cost-per-reportable-test-four-layer-framework", source: "upgrade-cprt-framework", next: false },
  { key: "methodcomp", path: "/resources/how-to-perform-method-comparison-study", source: "upgrade-methodcomp-worksheet", next: false },
];

let failures = 0, passes = 0;
const check = (name, cond, detail = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`);
  if (cond) passes++; else failures++;
};
fs.mkdirSync(OUT, { recursive: true });
const pageRect = (loc) => loc.evaluate((el) => { const r = el.getBoundingClientRect(); return { y: r.top + window.scrollY, height: r.height }; });

async function submitBox(page, P) {
  const box = page.getByTestId(`content-upgrade-${P.source}`);
  await box.scrollIntoViewIfNeeded();
  await box.getByRole("textbox", { name: "Work email" }).fill(EMAIL);
  const respP = page.waitForResponse((r) => r.url().endsWith("/api/newsletter/subscribe"));
  const dlP = page.waitForEvent("download", { timeout: 15000 }).catch(() => null);
  await box.getByRole("button").click();
  const resp = await respP;
  await dlP;
  const done = page.getByTestId("content-upgrade-done");
  await done.waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
  return { resp, done };
}

async function shot(page, loc, file) {
  const r = await pageRect(loc);
  const width = page.viewportSize().width;
  await page.screenshot({ path: path.join(OUT, file), clip: { x: 0, y: Math.max(0, Math.round(r.y - 60)), width, height: Math.round(r.height + 120) }, fullPage: true });
}

const browser = await chromium.launch();
// A missing element is a FAIL, never a crash: each section runs inside guard(), with short waits.
const guard = async (name, fn) => { try { await fn(); } catch (e) { check(`${name} ran to the end`, false, String(e.message || e).split("\n")[0]); } };

for (const P of PAGES) await guard(P.key, async () => {
  console.log(`\n=== ${P.key}  ${P.path}`);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${BASE}${P.path}`, { waitUntil: "networkidle" });
  const { resp, done } = await submitBox(page, P);
  check(`${P.key} 1. the reserved address is accepted and the confirmation shows`, resp.status() === 200 && await done.isVisible(), String(resp.status()));
  const doneText = (await done.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
  check(`${P.key} 2. the confirmation still reads "Your download is starting." and offers the file again`, doneText.startsWith("Your download is starting.") && doneText.includes("If it did not begin, click here to download the"), doneText.slice(0, 140));
  const next = done.getByTestId("content-upgrade-next-step");
  if (P.next) {
    check(`${P.key} 3. the next-step line is there, once`, (await next.count()) === 1);
    const t = (await next.innerText()).replace(/\s+/g, " ").trim();
    check(`${P.key} 4. it reads as written`, t === `${LEAD} ${TEXT} ${LINK}`, t);
    const lead = next.locator("span.font-semibold");
    check(`${P.key} 5. the lead is semibold`, ((await lead.innerText()).trim() === LEAD) && Number(await lead.evaluate((el) => getComputedStyle(el).fontWeight)) >= 600);
    const a = next.getByTestId("content-upgrade-next-step-link");
    check(`${P.key} 6. the link goes to /veritacheck in the same tab`, (await a.getAttribute("href")) === "/veritacheck" && (await a.getAttribute("target")) === null, `${await a.getAttribute("href")} target=${await a.getAttribute("target")}`);
    check(`${P.key} 7. no "free" and no em or en dash in the line`, !/free/i.test(t) && !/[—–]/.test(t), t);
    const order = await done.evaluate((el) => {
      const ps = [...el.querySelectorAll("p")];
      return ps.map((p) => p.getAttribute("data-testid") || p.textContent.trim().slice(0, 20));
    });
    check(`${P.key} 8. it sits under the "If it did not begin" line, last in the box`, order.length === 3 && order[2] === "content-upgrade-next-step" && /^If it did not begin/.test(order[1]), JSON.stringify(order));
    await shot(page, done, `${P.key}-done-light.png`);
  } else {
    check(`${P.key} 3. no next-step line on this download`, (await next.count()) === 0);
    check(`${P.key} 4. the confirmation has only its own two lines`, (await done.locator("p").count()) === 2);
    await shot(page, done, `${P.key}-done-light.png`);
  }
  check(`${P.key} 9. no page errors`, errors.length === 0, errors.slice(0, 2).join(" | "));
  await ctx.close();
});

// Dark and phone, the TEa article's confirmation
for (const mode of [{ name: "dark", opts: { viewport: { width: 1280, height: 900 }, colorScheme: "dark" } }, { name: "phone", opts: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } }, { name: "phone-dark", opts: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: "dark" } }]) await guard(mode.name, async () => {
  const P = PAGES[0];
  const ctx = await browser.newContext({ ...mode.opts, acceptDownloads: true });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(`${BASE}${P.path}`, { waitUntil: "networkidle" });
  const { done } = await submitBox(page, P);
  const next = done.getByTestId("content-upgrade-next-step");
  check(`${mode.name} 10. the line shows`, await next.isVisible());
  if (mode.name.includes("dark")) {
    const c = await next.evaluate((el) => ({ dark: document.documentElement.classList.contains("dark"), text: getComputedStyle(el).color, link: getComputedStyle(el.querySelector("a")).color }));
    check(`${mode.name} 11. dark mode, readable light text`, c.dark && /rgb\((2[0-9]{2}|1[5-9][0-9])/.test(c.text), JSON.stringify(c));
  }
  if (mode.name.startsWith("phone")) {
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    check(`${mode.name} 12. no sideways scroll`, !sideways);
  }
  await shot(page, done, `tea-article-done-${mode.name}.png`);
  await ctx.close();
});

// The click: the production host mapped to the local server, nothing else reachable
{
  const host = "www.veritaslabservices.com";
  const b2 = await chromium.launch({ args: [`--host-resolver-rules=MAP ${host} 127.0.0.1`] });
  for (const P of PAGES.slice(0, 2)) await guard(`${P.key} click`, async () => {
    const ctx = await b2.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
    await ctx.addInitScript(() => { Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false }); });
    const outside = [];
    await ctx.route("**/*", (r) => {
      const u = new URL(r.request().url());
      if (u.hostname === host && u.port === PORT) return r.continue();
      outside.push(u.hostname);
      return r.abort();
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(`http://${host}:${PORT}${P.path}`, { waitUntil: "networkidle" });
    const { done } = await submitBox(page, P);
    const before = await page.evaluate(() => (window.dataLayer || []).map((a) => Array.from(a)).filter((a) => a[0] === "event").map((a) => [a[1], a[2]]));
    check(`${P.key} 13. GA is live on the mapped host and the download sent lead_capture`, before.some(([n, p]) => n === "lead_capture" && p?.source === P.source), JSON.stringify(before));
    await done.getByTestId("content-upgrade-next-step-link").click();
    await page.waitForURL((u) => u.pathname === "/veritacheck", { timeout: 15000 }).catch(() => {});
    const events = await page.evaluate(() => (window.dataLayer || []).map((a) => Array.from(a)).filter((a) => a[0] === "event").map((a) => [a[1], a[2]]));
    const fired = events.filter(([n]) => n === "next_step_click");
    check(`${P.key} 14. the click fires next_step_click once, with source ${P.source}`, fired.length === 1 && fired[0][1]?.source === P.source, JSON.stringify(fired));
    check(`${P.key} 15. it opens /veritacheck in the same tab`, new URL(page.url()).pathname === "/veritacheck" && ctx.pages().length === 1, `${page.url()} tabs=${ctx.pages().length}`);
    check(`${P.key} 16. nothing left the local server (outside requests aborted)`, outside.every((h) => h !== host), JSON.stringify([...new Set(outside)]));
    console.log(`      note: aborted outside hosts: ${JSON.stringify([...new Set(outside)])}`);
    await ctx.close();
  });
  await b2.close();
}

await browser.close();
console.log(`\nPASS ${passes} FAIL ${failures}`);
console.log(`screenshots in ${OUT}`);
process.exit(failures ? 1 : 0);
