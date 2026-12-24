// scripts/verify-pricing-2027-ui.mjs
//
// Browser receipt for the 2027 list (Michael 2026-12-23, option 1; shared/pricing.ts, server/pricingClock.ts,
// client/src/lib/priceList.ts). Boots the local production build (dist/index.cjs) twice on a scratch DB, with the pricing
// clock at Dec 31 2026 23:59 ET and at Jan 1 2027 00:00 ET (PRICING_TEST_NOW, honored only off Railway), and on each side:
//   P1. /pricing shows that side's three prices, "(X/seat)" and "Additional seats at Y each", and none of the other list's
//   P2. the page carries that side's list in <meta name="vls-price-list">, and the home page's JSON-LD Clinic offer is it
//   P3. /faq: "How does pricing scale with lab size?" and "Can I add more seats later?" read that side's figures, and the
//       FAQPage JSON-LD the server sends says the same, with no {TOKEN} left
//   P4. product pages: /veritamap "in Clinic (X/yr) and above", /veritacheck "From X/yr"
//   P5. /request-invoice tier choices and /resources/why-veritacheck-vs-legacy-verification cost panel
//   P6. the crawlable /pricing text in the raw HTML
//   P7. after: /pricing in dark mode and on a 390 px phone
// Screenshots go to OUT (default docs/receipts/pricing-2027). Nothing is written to any real account; the DB is a scratch file.
// Run (after npm run build): OUT=<dir> node scripts/verify-pricing-2027-ui.mjs

import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = process.env.OUT || path.join(ROOT, "docs/receipts/pricing-2027");
fs.mkdirSync(OUT, { recursive: true });
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const usd = (n) => `$${Math.round(n).toLocaleString("en-US")}`;

const SIDES = [
  { key: "before", moment: "2026-12-31T23:59:00-05:00", year: 2026, port: 5361,
    t: { waived: [999, 2, 500], community: [2125, 5, 425], hospital: [4995, 15, 333] } },
  { key: "after", moment: "2027-01-01T00:00:00-05:00", year: 2027, port: 5362,
    t: { waived: [1249, 2, 600], community: [2995, 5, 550], hospital: [7495, 15, 450] } },
];

async function boot(side) {
  const db = path.join(os.tmpdir(), `pricing2027-ui-${side.key}-${Date.now()}.db`);
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
    NODE_ENV: "production", PORT: String(side.port), DB_PATH: db, JWT_SECRET: "test-jwt-secret", ADMIN_SECRET: "test-admin-secret",
    // Dummy Stripe values, as the public Playwright gate boots it (production refuses to start without them); no page here calls Stripe.
    STRIPE_SECRET_KEY: "sk_test_dummy", STRIPE_WEBHOOK_SECRET: "whsec_dummy", RESEND_API_KEY: "", PRICING_TEST_NOW: side.moment,
  };
  const proc = spawn(process.execPath, [path.join(ROOT, "dist/index.cjs")], { cwd: ROOT, env, stdio: ["ignore", "ignore", "pipe"] });
  let err = ""; proc.stderr.on("data", (d) => { err += d; });
  const base = `http://localhost:${side.port}`;
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(`${base}/api/pricing`); if (r.ok) return { proc, base }; } catch { /* not up yet */ }
    if (proc.exitCode !== null) throw new Error(`server exited: ${err.slice(-800)}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  proc.kill(); throw new Error("server never came up");
}

const browser = await chromium.launch();
try {
  for (const side of SIDES) {
    const other = SIDES.find((s) => s !== side);
    const { proc, base } = await boot(side);
    try {
      const api = await (await fetch(`${base}/api/pricing`)).json();
      check(`${side.key}: the server's clock reads the ${side.year} list`, api.year === side.year, JSON.stringify(api).slice(0, 120));
      const ctx = await browser.newContext({ viewport: { width: 1300, height: 950 }, colorScheme: "light" });
      const page = await ctx.newPage();

      // P1
      await page.goto(`${base}/pricing`, { waitUntil: "networkidle" });
      const body = (await page.locator("body").innerText()).replace(/\s+/g, " ");
      for (const [k, name] of [["waived", "Clinic"], ["community", "Community"], ["hospital", "Hospital"]]) {
        const [annual, seats, seat] = side.t[k];
        check(`P1 ${side.key}: ${name} ${usd(annual)}/yr, ${seats} seats (${usd(annual / seats)}/seat), additional ${usd(seat)}`,
          body.includes(usd(annual)) && body.includes(`${seats} active seats included (${usd(annual / seats)}/seat)`) && body.includes(`Additional seats at ${usd(seat)} each`));
      }
      const otherHits = ["waived", "community", "hospital"].map((k) => usd(other.t[k][0])).filter((p) => p !== "$999" || side.year !== 2026).filter((p) => body.includes(p));
      check(`P1 ${side.key}: none of the ${other.year} prices on the page`, otherHits.length === 0, otherHits.join(", "));
      check(`P1 ${side.key}: VeritaCheck and the staff bands unchanged`, body.includes("$299") && body.includes("$499") && body.includes("$149") && body.includes("$399") && body.includes("$799"));
      await page.locator("text=Full Suite").first().scrollIntoViewIfNeeded().catch(() => {});
      await page.screenshot({ path: `${OUT}/pricing-${side.key}-${side.year}.png`, fullPage: true });

      // P2
      const metaList = await page.evaluate(() => JSON.parse(document.querySelector('meta[name="vls-price-list"]')?.getAttribute("content") || "null"));
      const homeHtml = await (await fetch(`${base}/`)).text();
      const offer = homeHtml.match(/"Full Suite - Clinic"[\s\S]{0,120}?"price":\s*"([^"]+)"/)?.[1];
      check(`P2 ${side.key}: meta tag holds the ${side.year} list; home JSON-LD Clinic offer ${side.t.waived[0]}.00`,
        metaList?.year === side.year && metaList?.tiers?.hospital?.annual === side.t.hospital[0] && offer === `${side.t.waived[0]}.00`, `${metaList?.year} ${offer}`);

      // P3
      await page.goto(`${base}/faq`, { waitUntil: "networkidle" });
      for (const q of ["How does pricing scale with lab size?", "Can I add more seats later?"]) {
        await page.getByRole("button", { name: q }).click();
      }
      await page.waitForTimeout(400);
      const faq = (await page.locator("body").innerText()).replace(/\s+/g, " ");
      check(`P3 ${side.key}: FAQ answers read the ${side.year} figures`,
        faq.includes(`Clinic (${usd(side.t.waived[0])}/yr, 2 active seats)`) && faq.includes(`Hospital (${usd(side.t.hospital[0])}/yr, 15 active seats)`)
        && faq.includes(`${usd(side.t.waived[2])} on Clinic, ${usd(side.t.community[2])} on Community, and ${usd(side.t.hospital[2])} on Hospital`) && !/\{[A-Z_]+\}/.test(faq));
      await page.getByRole("button", { name: "How does pricing scale with lab size?" }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${OUT}/faq-${side.key}-${side.year}.png` });
      const faqHtml = await (await fetch(`${base}/faq`)).text();
      const ld = [...faqHtml.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]).join(" ");
      check(`P3 ${side.key}: the FAQPage JSON-LD and noscript text carry the same figures, no token left`,
        ld.includes(`Community (${usd(side.t.community[0])}/yr, 5 active seats)`) && !/\{[A-Z_]+\}/.test(faqHtml.replace(/<script[^>]*src[^>]*><\/script>/g, "")) && faqHtml.includes(`${usd(side.t.hospital[2])} on Hospital`));

      // P4
      await page.goto(`${base}/veritamap`, { waitUntil: "networkidle" });
      const vm = (await page.locator("body").innerText()).replace(/\s+/g, " ");
      await page.goto(`${base}/veritacheck`, { waitUntil: "networkidle" });
      const vc = (await page.locator("body").innerText()).replace(/\s+/g, " ");
      check(`P4 ${side.key}: VeritaMap "in Clinic (${usd(side.t.waived[0])}/yr) and above", VeritaCheck "From ${usd(side.t.waived[0])}/yr"`,
        vm.includes(`in Clinic (${usd(side.t.waived[0])}/yr) and above`) && vc.includes(`From ${usd(side.t.waived[0])}/yr`));

      // P5
      await page.goto(`${base}/request-invoice`, { waitUntil: "networkidle" });
      const ri = await page.locator("select option, [role=option]").allInnerTexts().catch(() => []);
      const riBody = (await page.content());
      check(`P5 ${side.key}: request-invoice tiers read ${usd(side.t.community[0])} for Community`,
        riBody.includes(`Community - ${usd(side.t.community[0])}/yr`) || ri.some((o) => o.includes(`Community - ${usd(side.t.community[0])}/yr`)), ri.join(" | "));
      await page.goto(`${base}/resources/why-veritacheck-vs-legacy-verification`, { waitUntil: "networkidle" });
      const wv = (await page.locator("body").innerText()).replace(/\s+/g, " ");
      const ex3 = side.t.waived[0] + side.t.waived[2], ex4 = side.t.waived[0] + 2 * side.t.waived[2];
      check(`P5 ${side.key}: Why VeritaCheck cost panel: Clinic ${usd(side.t.waived[0])}, seats ${usd(side.t.waived[2])}, example ${usd(ex3)} / ${usd(ex4)}`,
        wv.includes(`Clinic is ${usd(side.t.waived[0])} per year with 2 active seats, and additional active seats are ${usd(side.t.waived[2])} each`) && wv.includes(`pays ${usd(ex3)} per year on Clinic`) && wv.includes(`or ${usd(ex4)} if the reviewer`));

      // P6
      const rawPricing = await (await fetch(`${base}/pricing`)).text();
      check(`P6 ${side.key}: crawlable /pricing text lists ${usd(side.t.hospital[0])}/yr and seats ${usd(side.t.hospital[2])}`,
        rawPricing.includes(`<td>${usd(side.t.hospital[0])}/yr</td>`) && rawPricing.includes(`Additional seats ${usd(side.t.hospital[2])} each`));

      // P7
      if (side.key === "after") {
        const dark = await (await browser.newContext({ viewport: { width: 1300, height: 950 }, colorScheme: "dark" })).newPage();
        await dark.goto(`${base}/pricing`, { waitUntil: "networkidle" });
        await dark.screenshot({ path: `${OUT}/pricing-after-2027-dark.png`, fullPage: true });
        const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "light" })).newPage();
        await phone.goto(`${base}/pricing`, { waitUntil: "networkidle" });
        const pb = (await phone.locator("body").innerText()).replace(/\s+/g, " ");
        await phone.screenshot({ path: `${OUT}/pricing-after-2027-phone.png`, fullPage: true });
        check("P7 after: dark mode and the 390 px phone render the 2027 cards", pb.includes("$7,495") && pb.includes("(625/seat)".replace("(", "($")));
      }
      await ctx.close();
    } finally {
      proc.kill();
    }
  }
} finally {
  await browser.close();
}
console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
