// scripts/verify-stripe-display-prices.mjs
//
// Receipt for the display and charge prices, both lists (2026-12-23, the 2027 list; first written 2026-07-10 for the
// stale-display cleanup). Since 2026-12-23 no screen, email or analytics map types a suite price: they read the list in
// force from shared/pricing.ts (the server through server/pricingClock.ts, the browser through client/src/lib/priceList.ts),
// and checkout picks the Stripe price by date (server/stripe.ts checkoutPriceId, getSeatPriceForTier). This checks:
//   1. shared/pricing.ts holds the 2026 list ($999 / $2,125 / $4,995; seats $500 / $425 / $333) and the 2027 list
//      ($1,249 / $2,995 / $7,495; seats $600 / $550 / $450), effective 2027-01-01T05:00:00Z (midnight ET)
//   2. server/stripe.ts keeps the 2026 base and seat IDs (existing subscriptions) and the grandfathered Enterprise price,
//      holds the six 2027 IDs, and switches by priceListAt
//   3. the readers that used to type prices now read the list (GA4, sign-up, routes' CLIA lookup and seat upsell, the
//      request-invoice email, the crawlable /pricing text, the FAQ, the Plans page, the module pages)
//   4. no typed suite price is left in those files, and no retired 2025 self-serve price ($499 / $1,999) came back
//
//   node scripts/verify-stripe-display-prices.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
let fails = 0;
const ok = (label, cond) => { console.log(`${cond ? "PASS" : "FAIL"}: ${label}`); if (!cond) fails++; };

const pricing = read("shared/pricing.ts");
const stripe = read("server/stripe.ts");
const routes = read("server/routes.ts");
const staticTs = read("server/static.ts");
const acct = read("client/src/pages/AccountSettingsPage.tsx");
const login = read("client/src/pages/LoginPage.tsx");
const plans = read("client/src/pages/PricingPage.tsx");

// 1. The two lists
const tier = (src, list, key, annual, seats, seat) =>
  new RegExp(`${list}[\\s\\S]*?${key}: \\{ plan: "${key}", label: "[A-Za-z]+", annual: ${annual}, seats: ${seats}, addOnPerSeat: ${seat},`).test(src);
ok("1. 2026 list: Clinic 999/2 +500, Community 2125/5 +425, Hospital 4995/15 +333",
  tier(pricing, "PRICE_LIST_2026", "waived", 999, 2, 500) && tier(pricing, "PRICE_LIST_2026", "community", 2125, 5, 425) && tier(pricing, "PRICE_LIST_2026", "hospital", 4995, 15, 333));
ok("1. 2027 list: Clinic 1249/2 +600, Community 2995/5 +550, Hospital 7495/15 +450",
  tier(pricing, "PRICE_LIST_2027", "waived", 1249, 2, 600) && tier(pricing, "PRICE_LIST_2027", "community", 2995, 5, 550) && tier(pricing, "PRICE_LIST_2027", "hospital", 7495, 15, 450));
ok("1. effective 2027-01-01T05:00:00.000Z (midnight America/New_York, EST)", /PRICING_2027_EFFECTIVE = "2027-01-01T05:00:00\.000Z"/.test(pricing));

// 2. Stripe IDs
ok("2. 2026 base IDs kept in PRICES", /waived:\s*"price_1TaQXR5dn6rqLgIxJVoI5Hsz"/.test(stripe) && /community:\s*"price_1TaQXR5dn6rqLgIxHnDQt7fU"/.test(stripe) && /hospital:\s*"price_1TaQXR5dn6rqLgIx5XOqsLKU"/.test(stripe));
ok("2. 2026 seat IDs kept in SEAT_PRICES_BY_TIER", ["price_1TaQXS5dn6rqLgIxLlLKs1Bv", "price_1TaQXS5dn6rqLgIx38gjkn6t", "price_1TaQXT5dn6rqLgIxxFWywFOy"].every((id) => stripe.includes(id)));
ok("2. 2027 base and seat IDs present", ["price_1Upx8Y5dn6rqLgIx3iX4DOUW", "price_1Upx8Y5dn6rqLgIxGhlCllHO", "price_1Upx8Z5dn6rqLgIxE1xGxtb1",
  "price_1Upx8Z5dn6rqLgIxoJGFeOtU", "price_1Upx8a5dn6rqLgIx1Qrw8F26", "price_1Upx8a5dn6rqLgIxTkgCj0C9"].every((id) => stripe.includes(id)));
ok("2. checkoutPriceId and getSeatPriceForTier switch by priceListAt", /export function checkoutPriceId[\s\S]*?priceListAt\(at\)\.year === 2027/.test(stripe) && /export function getSeatPriceForTier\(plan: string, at: Date = pricingNow\(\)\)[\s\S]*?priceListAt\(at\)\.year === 2027/.test(stripe));
ok("2. PRICES.large_hospital preserved (grandfathered Enterprise; NOT removed)", /large_hospital:\s*"price_1TKiEg5dn6rqLgIxZ9ktBavQ"/.test(stripe));

// 3. Readers
ok("3. checkout and QA checkout take the price by date", (routes.match(/checkoutPriceId\(priceType, (checkoutAt|qaAt)\)/g) || []).length === 2 && /getSeatPriceForTier\(priceType, checkoutAt\)/.test(routes) && /getSeatPriceForTier\(priceType, qaAt\)/.test(routes));
ok("3. GA4 suite values read the list; large_hospital 2999 intentionally kept", /waived:\s*\{ item_name: "Clinic",\s*price: list\.tiers\.waived\.annual \}/.test(acct) && /large_hospital:\s*\{ item_name: "Enterprise",\s*price: 2999 \}/.test(acct));
ok("3. sign-up tier picker types no price; 4th tier is System", !/price:\s*\d/.test(login.slice(login.indexOf("const TIER_OPTIONS"), login.indexOf("const TIER_UNIT"))) && /id: "enterprise", label: "System"/.test(login));
ok("3. PLAN_DISPLAY_NAMES large_hospital = System", /large_hospital: "System",/.test(routes));
ok("3. CLIA lookup base_price, seat upsell and invoice email read the list in force",
  /base_price = cliaList\.tiers\.waived\.annual/.test(routes) && /base_price = cliaList\.tiers\.hospital\.annual/.test(routes) && /base_price = cliaList\.tiers\.community\.annual/.test(routes)
  && /tier = "large_hospital";\s*\r?\n\s*base_price = 0;/.test(routes)
  && /label: "Community", price: upList\.community\.annual/.test(routes) && /label: "Hospital", price: upList\.hospital\.annual/.test(routes)
  && /clinic: `Clinic \(\$\{usd\(listNow\.tiers\.waived\.annual\)\}\/yr\)`/.test(routes));
ok("3. crawlable /pricing text reads the list", /function renderPricingContent[\s\S]*?priceListNow\(\)\.tiers/.test(staticTs));
ok("3. the Plans page builds the suite cards from the list", /const SUITE_PLANS = suitePlans\(usePriceList\(\)\)/.test(plans) && /includedPerSeat\(t\[k\]\)/.test(plans));

// 4. Nothing typed left
const files = [
  "server/routes.ts", "server/static.ts", "server/stripe.ts", "server/whyVeritaCheckPdf.ts", "server/db.ts",
  "client/index.html", "client/src/lib/faqContent.ts",
  ...fs.readdirSync(path.join(ROOT, "client/src/pages")).filter((f) => f.endsWith(".tsx")).map((f) => `client/src/pages/${f}`),
  ...fs.readdirSync(path.join(ROOT, "client/src/components")).filter((f) => f.endsWith(".tsx")).map((f) => `client/src/components/${f}`),
];
const typed = /\$(999|2,125|4,995|1,249|2,995|7,495)(?![0-9])|\b(price|annual|base_price):\s*(999|2125|4995|1249|2995|7495)\b|"999\.00"|\$(500|425|333|600|550|450)(\/seat| each| on (Clinic|Community|Hospital))/;
// Comments are left out (a grandfathered ID's note says what it was sold at).
const offenders = files.filter((f) => fs.existsSync(path.join(ROOT, f))).filter((f) => read(f).split(/\r?\n/)
  .some((line) => !/^\s*(\/\/|\*|\{\/\*)/.test(line) && typed.test(line.replace(/\s\/\/.*$/, ""))));
ok(`4. no typed suite price in ${files.length} files${offenders.length ? ` (found: ${offenders.join(", ")})` : ""}`, offenders.length === 0);
ok("4. no stale 499 / 1999 self-serve display price", !/price: 499\b/.test(acct + login) && !/base_price = 499\b/.test(routes) && !/price: 1999\b/.test(acct + login) && !/base_price = 1999\b/.test(routes));

console.log(fails === 0 ? "\n=== DISPLAY AND CHARGE PRICES (2026 and 2027 lists): PASS ===" : `\n=== ${fails} FAIL ===`);
process.exit(fails === 0 ? 0 : 1);
