#!/usr/bin/env node
/**
 * create-2027-stripe-prices.js
 *
 * Creates the six Stripe Prices for the 2027 list (Michael 2026-12-23, option 1; shared/pricing.ts PRICE_LIST_2027),
 * in force from 2027-01-01 00:00 America/New_York:
 *   Clinic base     $1,249/yr   (same Product as the current Clinic base price)
 *   Community base  $2,995/yr   (same Product as the current Community base price)
 *   Hospital base   $7,495/yr   (same Product as the current Hospital base price)
 *   Clinic seat       $600/yr   (same Product as the current Clinic additional-seat price)
 *   Community seat    $550/yr   (same Product as the current Community additional-seat price)
 *   Hospital seat     $450/yr   (same Product as the current Hospital additional-seat price)
 *
 * It never archives, edits or deactivates an existing Price, Product or Coupon: existing subscriptions keep riding the
 * 2026 prices. A rerun reuses a 2027 price it already made (same product, amount, yearly, metadata price_list=2027).
 * Each new price copies the 2026 price's currency and tax_behavior.
 *
 * Dry run by default (reads only). Create with --create.
 *   STRIPE_SECRET_KEY=... node scripts/create-2027-stripe-prices.js            # dry run
 *   STRIPE_SECRET_KEY=... node scripts/create-2027-stripe-prices.js --create   # creates
 * The key comes from Railway env (CLAUDE.md section 12) and is never printed.
 */
const stripeKey = process.env.STRIPE_SECRET_KEY;
if (!stripeKey) { console.error("STRIPE_SECRET_KEY env var not set."); process.exit(1); }
const CREATE = process.argv.includes("--create");
const API = "https://api.stripe.com/v1";

function formEncode(obj) {
  return Object.entries(obj).filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");
}
async function call(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${stripeKey}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: body ? formEncode(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Stripe ${method} ${path} failed: ${res.status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

// The 2026 price each 2027 price sits beside (server/stripe.ts PRICES and SEAT_PRICES_BY_TIER), with the amount it must
// hold, so a wrong ID stops the run instead of putting a 2027 price on the wrong product.
const PLAN = [
  { key: "waived_base",    label: "Clinic base",     from: "price_1TaQXR5dn6rqLgIxJVoI5Hsz", fromCents: 99900,  cents: 124900 },
  { key: "community_base", label: "Community base",  from: "price_1TaQXR5dn6rqLgIxHnDQt7fU", fromCents: 212500, cents: 299500 },
  { key: "hospital_base",  label: "Hospital base",   from: "price_1TaQXR5dn6rqLgIx5XOqsLKU", fromCents: 499500, cents: 749500 },
  { key: "waived_seat",    label: "Clinic seat",     from: "price_1TaQXS5dn6rqLgIxLlLKs1Bv", fromCents: 50000,  cents: 60000 },
  { key: "community_seat", label: "Community seat",  from: "price_1TaQXS5dn6rqLgIx38gjkn6t", fromCents: 42500,  cents: 55000 },
  { key: "hospital_seat",  label: "Hospital seat",   from: "price_1TaQXT5dn6rqLgIxxFWywFOy", fromCents: 33300,  cents: 45000 },
];

async function main() {
  const out = { mode: CREATE ? "create" : "dry-run", livemode: null, prices: {} };
  for (const p of PLAN) {
    const old = await call("GET", `/prices/${p.from}`);
    if (out.livemode === null) out.livemode = old.livemode;
    const product = typeof old.product === "string" ? old.product : old.product?.id;
    if (old.unit_amount !== p.fromCents || old.recurring?.interval !== "year" || old.currency !== "usd") {
      throw new Error(`${p.label}: ${p.from} is ${old.unit_amount} ${old.currency}/${old.recurring?.interval}, expected ${p.fromCents} usd/year; stopping`);
    }
    const list = await call("GET", `/prices?product=${encodeURIComponent(product)}&active=true&limit=100`);
    const existing = (list.data || []).find((x) => x.metadata?.price_list === "2027" && x.unit_amount === p.cents
      && x.recurring?.interval === "year" && x.currency === "usd");
    let id = existing?.id ?? null;
    let action = existing ? "reuse" : CREATE ? "created" : "would create";
    if (!existing && CREATE) {
      const made = await call("POST", "/prices", {
        product,
        unit_amount: p.cents,
        currency: "usd",
        "recurring[interval]": "year",
        tax_behavior: old.tax_behavior || undefined,
        nickname: `${p.label} 2027 list $${(p.cents / 100).toLocaleString("en-US")}/yr`,
        "metadata[price_list]": "2027",
        "metadata[effective_from]": "2027-01-01T05:00:00.000Z",
        "metadata[replaces_for_new_checkouts]": p.from,
        "metadata[created_by]": "create-2027-stripe-prices.js",
      });
      id = made.id;
    }
    out.prices[p.key] = { action, id, product, cents: p.cents, from: p.from, fromCents: p.fromCents, tax_behavior: old.tax_behavior };
  }
  console.log(JSON.stringify(out, null, 2));
}
main().catch((e) => { console.error(String(e.message || e)); process.exit(1); });
