// scripts/verify-pricing-2027.mts
//
// Receipt for the 2027 list (Michael 2026-12-23, option 1; shared/pricing.ts, server/pricingClock.ts, server/stripe.ts).
// Both sides of the boundary, Dec 31 2026 23:59 ET and Jan 1 2027 00:00 ET:
//   1. the effective moment is 2027-01-01 00:00 in America/New_York (EST, UTC-5), and priceListAt flips there, not at
//      UTC midnight and not a minute late
//   2. the two lists hold exactly the decided figures; per-seat shown, add-on rates and the tier ladder
//   3. checkoutPriceId and getSeatPriceForTier: 2026 Stripe IDs before, 2027 IDs from the moment; VeritaCheck, per study
//      and the legacy System price the same on both sides; unknown priceType null; the 2026 and grandfathered IDs kept
//   4. the pricing clock: PRICING_TEST_NOW moves it off Railway and is ignored on Railway
//   5. the tokens: every FAQ price is a token, filled from either list with nothing left over, and index.html's
//      structured-data price is filled; withPriceList puts a readable list in a meta tag
//   6. isPriceList refuses a broken list
//   7. with a client build present (dist/public/assets), no browser chunk holds the 2027 figures
// Run: npx tsx scripts/verify-pricing-2027.mts

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PRICING_2027_EFFECTIVE, PRICE_LIST_2026, PRICE_LIST_2027, priceListAt, includedPerSeat, annualForSeats, fillPriceTokens,
  isPriceList, usd,
} from "../shared/pricing";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let fails = 0;
const ok = (label: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}: ${label}${!cond && detail ? `  :: ${detail}` : ""}`);
  if (!cond) fails++;
};

// 1. The moment
const nyParts = (iso: string) => new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
}).format(new Date(iso));
ok("1a. PRICING_2027_EFFECTIVE is 01/01/2027 00:00 in New York", nyParts(PRICING_2027_EFFECTIVE) === "01/01/2027, 00:00", nyParts(PRICING_2027_EFFECTIVE));
const DEC31_2359_ET = "2026-12-31T23:59:00-05:00";
const DEC31_LAST_MS = "2026-12-31T23:59:59.999-05:00";
const JAN1_0000_ET = "2027-01-01T00:00:00-05:00";
ok("1b. Dec 31 23:59 ET is the 2026 list", priceListAt(DEC31_2359_ET).year === 2026);
ok("1c. the last millisecond of 2026 in New York is the 2026 list", priceListAt(DEC31_LAST_MS).year === 2026);
ok("1d. Jan 1 00:00 ET is the 2027 list", priceListAt(JAN1_0000_ET).year === 2027);
ok("1e. UTC midnight (Dec 31 7 PM ET) is still the 2026 list", priceListAt("2027-01-01T00:00:00Z").year === 2026);
ok("1f. the moment as epoch ms and as a Date read the same", priceListAt(Date.parse(JAN1_0000_ET)).year === 2027 && priceListAt(new Date(DEC31_2359_ET)).year === 2026);
ok("1g. today (2026-12-23) is the 2026 list", priceListAt("2026-12-23T12:00:00-05:00").year === 2026);
let threw = false; try { priceListAt("not a date"); } catch { threw = true; }
ok("1h. an unreadable moment is refused, not guessed", threw);

// 2. Figures
const t6 = PRICE_LIST_2026.tiers, t7 = PRICE_LIST_2027.tiers;
ok("2a. 2026 list: Clinic $999/2, Community $2,125/5, Hospital $4,995/15",
  t6.waived.annual === 999 && t6.waived.seats === 2 && t6.community.annual === 2125 && t6.community.seats === 5 && t6.hospital.annual === 4995 && t6.hospital.seats === 15);
ok("2b. 2026 add-on seats $500 / $425 / $333", t6.waived.addOnPerSeat === 500 && t6.community.addOnPerSeat === 425 && t6.hospital.addOnPerSeat === 333);
ok("2c. 2027 list: Clinic $1,249/2, Community $2,995/5, Hospital $7,495/15",
  t7.waived.annual === 1249 && t7.waived.seats === 2 && t7.community.annual === 2995 && t7.community.seats === 5 && t7.hospital.annual === 7495 && t7.hospital.seats === 15);
ok("2d. 2027 add-on seats $600 / $550 / $450", t7.waived.addOnPerSeat === 600 && t7.community.addOnPerSeat === 550 && t7.hospital.addOnPerSeat === 450);
ok("2e. 2027 per seat shown $625 / $599 / $500", [includedPerSeat(t7.waived), includedPerSeat(t7.community), includedPerSeat(t7.hospital)].join(" ") === "$625 $599 $500",
  [includedPerSeat(t7.waived), includedPerSeat(t7.community), includedPerSeat(t7.hospital)].join(" "));
ok("2f. 2026 per seat shown $500 / $425 / $333 (as the page showed)", [includedPerSeat(t6.waived), includedPerSeat(t6.community), includedPerSeat(t6.hospital)].join(" ") === "$500 $425 $333");
ok("2g. ladder: Clinic + 3 seats ($3,049) costs more than Community ($2,995)", annualForSeats(t7.waived, 5) === 3049 && 3049 > t7.community.annual);
ok("2h. ladder: Community + 10 seats ($8,495) costs more than Hospital ($7,495)", annualForSeats(t7.community, 15) === 8495 && 8495 > t7.hospital.annual);
ok("2i. Why VeritaCheck example (Clinic, 3 and 4 active seats): 2026 $1,499 / $1,999, 2027 $1,849 / $2,449",
  annualForSeats(t6.waived, 3) === 1499 && annualForSeats(t6.waived, 4) === 1999 && annualForSeats(t7.waived, 3) === 1849 && annualForSeats(t7.waived, 4) === 2449);
ok("2j. usd formats with a thousands comma", usd(7495) === "$7,495" && usd(624.5) === "$625");

// 3. Stripe IDs
delete process.env.PRICING_TEST_NOW;
const stripeMod = await import("../server/stripe");
const { checkoutPriceId, getSeatPriceForTier, PRICES, PRICES_2027, SEAT_PRICES_BY_TIER, SEAT_PRICES_BY_TIER_2027, GRANDFATHERED_PRICES, PLAN_LIMITS } = stripeMod;
const B26 = { waived: "price_1TaQXR5dn6rqLgIxJVoI5Hsz", community: "price_1TaQXR5dn6rqLgIxHnDQt7fU", hospital: "price_1TaQXR5dn6rqLgIx5XOqsLKU" };
const S26 = { waived: "price_1TaQXS5dn6rqLgIxLlLKs1Bv", community: "price_1TaQXS5dn6rqLgIx38gjkn6t", hospital: "price_1TaQXT5dn6rqLgIxxFWywFOy" };
const B27 = { waived: "price_1Upx8Y5dn6rqLgIx3iX4DOUW", community: "price_1Upx8Y5dn6rqLgIxGhlCllHO", hospital: "price_1Upx8Z5dn6rqLgIxE1xGxtb1" };
const S27 = { waived: "price_1Upx8Z5dn6rqLgIxoJGFeOtU", community: "price_1Upx8a5dn6rqLgIx1Qrw8F26", hospital: "price_1Upx8a5dn6rqLgIxTkgCj0C9" };
const before = new Date(DEC31_2359_ET), after = new Date(JAN1_0000_ET);
for (const k of ["waived", "community", "hospital"] as const) {
  ok(`3a. ${k}: base 2026 ID before, 2027 ID from the moment`, checkoutPriceId(k, before) === B26[k] && checkoutPriceId(k, after) === B27[k], `${checkoutPriceId(k, before)} / ${checkoutPriceId(k, after)}`);
  const sb = getSeatPriceForTier(k, before), sa = getSeatPriceForTier(k, after);
  ok(`3b. ${k}: seat 2026 ID and rate before, 2027 ID and rate after`,
    sb?.priceId === S26[k] && sb?.pricePerSeat === t6[k].addOnPerSeat && sa?.priceId === S27[k] && sa?.pricePerSeat === t7[k].addOnPerSeat,
    JSON.stringify({ sb, sa }));
}
for (const k of ["perStudy", "veritacheck_only", "large_hospital"] as const) {
  ok(`3c. ${k}: the same price on both sides`, checkoutPriceId(k, before) === PRICES[k] && checkoutPriceId(k, after) === PRICES[k]);
}
ok("3d. an unknown priceType is null on both sides", checkoutPriceId("bogus", before) === null && checkoutPriceId("bogus", after) === null && checkoutPriceId("", after) === null);
ok("3e. a plan with no tier seat rate is null on both sides (System)", getSeatPriceForTier("large_hospital", before) === null && getSeatPriceForTier("large_hospital", after) === null);
ok("3f. the 2026 base and seat IDs are kept for existing subscriptions", PRICES.waived === B26.waived && PRICES.community === B26.community && PRICES.hospital === B26.hospital
  && SEAT_PRICES_BY_TIER.waived.priceId === S26.waived && SEAT_PRICES_BY_TIER.community.priceId === S26.community && SEAT_PRICES_BY_TIER.hospital.priceId === S26.hospital);
ok("3g. the 2027 maps hold the six new IDs", JSON.stringify(PRICES_2027) === JSON.stringify(B27)
  && SEAT_PRICES_BY_TIER_2027.waived.priceId === S27.waived && SEAT_PRICES_BY_TIER_2027.community.priceId === S27.community && SEAT_PRICES_BY_TIER_2027.hospital.priceId === S27.hospital);
ok("3h. grandfathered IDs untouched", GRANDFATHERED_PRICES.waived_v1 === "price_1TGXPl5dn6rqLgIx14yANdxj" && GRANDFATHERED_PRICES.hospital_v1 === "price_1TKiEg5dn6rqLgIxXioYyC5u");

// 4. The pricing clock
const { pricingNow, priceListNow, withPriceList, onRailway } = await import("../server/pricingClock");
ok("4a. PRICING_TEST_NOW moves the clock off Railway", pricingNow({ PRICING_TEST_NOW: JAN1_0000_ET } as any).toISOString() === "2027-01-01T05:00:00.000Z");
ok("4b. PRICING_TEST_NOW is ignored on Railway", Math.abs(pricingNow({ PRICING_TEST_NOW: JAN1_0000_ET, RAILWAY_ENVIRONMENT_NAME: "production" } as any).getTime() - Date.now()) < 5000
  && onRailway({ RAILWAY_PROJECT_ID: "x" } as any) && !onRailway({} as any));
ok("4c. an unreadable PRICING_TEST_NOW is the real clock", Math.abs(pricingNow({ PRICING_TEST_NOW: "soon" } as any).getTime() - Date.now()) < 5000);
process.env.PRICING_TEST_NOW = JAN1_0000_ET;
ok("4d. priceListNow and PLAN_LIMITS follow the clock (2027 side)", priceListNow().year === 2027 && (PLAN_LIMITS.waived.price as string) === "$1,249/yr" && (PLAN_LIMITS.hospital.price as string) === "$7,495/yr");
process.env.PRICING_TEST_NOW = DEC31_2359_ET;
ok("4e. priceListNow and PLAN_LIMITS follow the clock (2026 side)", priceListNow().year === 2026 && (PLAN_LIMITS.waived.price as string) === "$999/yr" && (PLAN_LIMITS.community.price as string) === "$2,125/yr");
ok("4f. checkout defaults to the pricing clock", checkoutPriceId("hospital") === B26.hospital);
process.env.PRICING_TEST_NOW = JAN1_0000_ET;
ok("4g. ...and switches with it", checkoutPriceId("hospital") === B27.hospital && getSeatPriceForTier("community")?.priceId === S27.community);
delete process.env.PRICING_TEST_NOW;

// 5. Tokens
const { FAQ_CATEGORIES } = await import("../client/src/lib/faqContent");
const faqText = JSON.stringify(FAQ_CATEGORIES);
ok("5a. the FAQ holds no typed suite price", !/\$(999|2,125|4,995|1,249|2,995|7,495)\b|\$(500|425|333|600|550|450) (on|each)/.test(faqText));
ok("5b. the FAQ carries the price tokens", ["{CLINIC_ANNUAL}", "{COMMUNITY_ANNUAL}", "{HOSPITAL_ANNUAL}", "{CLINIC_SEAT}", "{COMMUNITY_SEAT}", "{HOSPITAL_SEAT}"].every((k) => faqText.includes(k)));
for (const list of [PRICE_LIST_2026, PRICE_LIST_2027]) {
  const filled = fillPriceTokens(faqText, list);
  ok(`5c. ${list.year}: every FAQ token filled, none left`, !/\{[A-Z_]+\}/.test(filled) && filled.includes(`${usd(list.tiers.waived.annual)}/yr, 2 active seats`) && filled.includes(`${usd(list.tiers.hospital.addOnPerSeat)} on Hospital`));
}
const indexHtml = fs.readFileSync(path.join(ROOT, "client/index.html"), "utf8");
ok("5d. index.html's Clinic offer is a token, not a typed price", indexHtml.includes('"price": "{CLINIC_ANNUAL_DECIMAL}"') && !indexHtml.includes('"price": "999.00"'));
const sent26 = withPriceList(indexHtml, PRICE_LIST_2026), sent27 = withPriceList(indexHtml, PRICE_LIST_2027);
ok("5e. served 2026 page: offer 999.00, 2027 page: 1249.00", sent26.includes('"price": "999.00"') && sent27.includes('"price": "1249.00"') && !/\{[A-Z_]+\}/.test(sent27.match(/<script type="application\/ld\+json">[\s\S]*?<\/script>/)?.[0] || ""));
const meta = sent27.match(/<meta name="vls-price-list" content="([^"]*)">/);
const parsed = meta ? JSON.parse(meta[1].replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")) : null;
ok("5f. the meta tag carries a readable list, in <head>", !!meta && isPriceList(parsed) && parsed.year === 2027 && sent27.indexOf("vls-price-list") < sent27.indexOf("</head>"));
ok("5g. the served page still has every JSON-LD block parseable", [...sent27.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].every((m) => { try { JSON.parse(m[1]); return true; } catch { return false; } }));

// 6. isPriceList
ok("6. isPriceList takes both lists and refuses a broken one", isPriceList(PRICE_LIST_2026) && isPriceList(PRICE_LIST_2027) && !isPriceList(null) && !isPriceList({ year: 2027, tiers: {} })
  && !isPriceList({ ...PRICE_LIST_2027, tiers: { ...PRICE_LIST_2027.tiers, hospital: { ...PRICE_LIST_2027.tiers.hospital, annual: "7495" } } }));

// 7. The browser bundle
const assets = path.join(ROOT, "dist/public/assets");
if (fs.existsSync(assets)) {
  const hits = fs.readdirSync(assets).filter((f) => f.endsWith(".js")).filter((f) => {
    const s = fs.readFileSync(path.join(assets, f), "utf8");
    return /\b7495\b/.test(s) && /\b2995\b/.test(s) && /\b1249\b/.test(s);
  });
  ok("7. no browser chunk holds the 2027 figures (the server hands them over from the moment)", hits.length === 0, hits.join(", "));
} else {
  console.log("SKIP: 7. no client build (dist/public/assets); run npm run build to check the bundle");
}

console.log(fails === 0 ? "\n=== 2027 PRICING: PASS ===" : `\n=== ${fails} FAIL ===`);
process.exit(fails === 0 ? 0 : 1);
