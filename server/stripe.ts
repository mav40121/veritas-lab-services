import Stripe from "stripe";
import { priceListAt, usd, PRICE_LIST_2026, PRICE_LIST_2027 } from "@shared/pricing";
import { pricingNow } from "./pricingClock";

const stripeSecretKey = process.env.STRIPE_SECRET_KEY || "";

if (!stripeSecretKey) {
  console.warn("[Stripe] STRIPE_SECRET_KEY is not set - Stripe payments will be disabled");
}

export const stripe = stripeSecretKey
  ? new Stripe(stripeSecretKey, { apiVersion: "2026-03-25.dahlia" as any })
  : null;

// Active live base prices (MEDIUM scenario, effective 2026-05-23).
// Stripe price IDs created via scripts/create-medium-stripe-prices.js.
export const PRICES = {
  perStudy:         "price_1TGXPo5dn6rqLgIxsnvNa2oi",   // $25 one-time
  waived:           "price_1TaQXR5dn6rqLgIxJVoI5Hsz",   // Clinic, 2026 list (shared/pricing.ts PRICE_LIST_2026)
  community:        "price_1TaQXR5dn6rqLgIxHnDQt7fU",   // Community, 2026 list
  hospital:         "price_1TaQXR5dn6rqLgIx5XOqsLKU",   // Hospital, 2026 list
  large_hospital:   "price_1TKiEg5dn6rqLgIxZ9ktBavQ",   // Legacy Enterprise $2,999/yr; System tier is custom-quote (no published price)
  veritacheck_only: "price_1TaQXR5dn6rqLgIxsi2uMrxS",   // VC Unlimited $499/yr base; Y1 discounted to $299 via VC_UNLIMITED_FIRST_YEAR_COUPON
};

// Legacy Stripe price IDs preserved for grandfathered subscriptions.
// Never reference these for NEW checkouts. Existing customers ride them at
// renewal; the COLA grandfather policy (see memory) governs who qualifies.
export const GRANDFATHERED_PRICES = {
  veritacheck_only_v1: "price_1TGXPn5dn6rqLgIxfyoLXVKo", // $299/yr (single-rate, pre-MEDIUM)
  waived_v1:           "price_1TGXPl5dn6rqLgIx14yANdxj", // Clinic $499/yr
  community_v1:        "price_1TKiEg5dn6rqLgIxrBKvqbGb", // Community $999/yr
  hospital_v1:         "price_1TKiEg5dn6rqLgIxXioYyC5u", // Hospital $1,999/yr
  large_hospital_v1:   "price_1TKiEg5dn6rqLgIxZ9ktBavQ", // Enterprise $2,999/yr (also currently in PRICES.large_hospital pending System custom-quote flow)
  community_v0:        "price_1TGXPm5dn6rqLgIxHdfFVNfA", // $799/yr
  hospital_v0:         "price_1TGXPm5dn6rqLgIxC5UCBXLn", // $1,299/yr
  enterprise_v0:       "price_1TGXPm5dn6rqLgIxzahbIaQV", // $1,999/yr
};

// Tier-indexed additional-seat prices (MEDIUM scenario).
// Each tier has one rate; additional seats above the tier-included count
// are priced at that rate. To get a lower per-seat rate, upgrade tiers.
// Replaces the legacy band-based SEAT_PRICING for NEW checkouts.
// 2026 list. Existing subscriptions ride these IDs at renewal whatever the date; never delete them.
export const SEAT_PRICES_BY_TIER: Record<string, { pricePerSeat: number; priceId: string }> = {
  waived:    { pricePerSeat: PRICE_LIST_2026.tiers.waived.addOnPerSeat,    priceId: "price_1TaQXS5dn6rqLgIxLlLKs1Bv" }, // Clinic
  community: { pricePerSeat: PRICE_LIST_2026.tiers.community.addOnPerSeat, priceId: "price_1TaQXS5dn6rqLgIx38gjkn6t" }, // Community
  hospital:  { pricePerSeat: PRICE_LIST_2026.tiers.hospital.addOnPerSeat,  priceId: "price_1TaQXT5dn6rqLgIxxFWywFOy" }, // Hospital
  // large_hospital (System): custom quote; no published add-on rate.
};

// 2027 list (Michael 2026-12-23, option 1), for NEW checkouts and seat add-ons from shared/pricing.ts
// PRICING_2027_EFFECTIVE (2027-01-01 00:00 America/New_York). Created in live Stripe 2026-12-23 by
// scripts/create-2027-stripe-prices.js on the same Products as the 2026 prices beside them (metadata price_list=2027).
// Clinic $1,249/yr, Community $2,995/yr, Hospital $7,495/yr; seats $600 / $550 / $450.
export const PRICES_2027: Record<"waived" | "community" | "hospital", string> = {
  waived:    "price_1Upx8Y5dn6rqLgIx3iX4DOUW",
  community: "price_1Upx8Y5dn6rqLgIxGhlCllHO",
  hospital:  "price_1Upx8Z5dn6rqLgIxE1xGxtb1",
};
export const SEAT_PRICES_BY_TIER_2027: Record<string, { pricePerSeat: number; priceId: string }> = {
  waived:    { pricePerSeat: PRICE_LIST_2027.tiers.waived.addOnPerSeat,    priceId: "price_1Upx8Z5dn6rqLgIxoJGFeOtU" },
  community: { pricePerSeat: PRICE_LIST_2027.tiers.community.addOnPerSeat, priceId: "price_1Upx8a5dn6rqLgIx1Qrw8F26" },
  hospital:  { pricePerSeat: PRICE_LIST_2027.tiers.hospital.addOnPerSeat,  priceId: "price_1Upx8a5dn6rqLgIxTkgCj0C9" },
};

/**
 * The Stripe price a NEW checkout uses for a priceType at a moment (default: the pricing clock). The three suite tiers
 * take the 2027 IDs from the effective moment and the 2026 IDs before it; every other priceType (per study, VeritaCheck
 * Unlimited, the legacy System price) is the same in both lists. Null for an unknown priceType.
 */
export function checkoutPriceId(priceType: string, at: Date = pricingNow()): string | null {
  if (!priceType || !Object.prototype.hasOwnProperty.call(PRICES, priceType)) return null;
  if (priceListAt(at).year === 2027 && Object.prototype.hasOwnProperty.call(PRICES_2027, priceType)) {
    return PRICES_2027[priceType as keyof typeof PRICES_2027];
  }
  return PRICES[priceType as keyof typeof PRICES];
}

// Auto-applied coupon for VeritaCheck Unlimited subscriptions to deliver
// Y1 = $299 (Y2+ = $499 list). $200 off, duration: once.
export const VC_UNLIMITED_FIRST_YEAR_COUPON = "VCFIRSTYEAR";

// RETIRED 2026-06-08: $99/yr view-only seat add-on (parking-lot #33 PR 6
// origin, replaced by Staff Portal flat-band model below). Per the
// "preserve legacy IDs, never reference for NEW checkouts" rule the
// constants and helper stay defined so any straggler code path that still
// references them compiles. Zero customers were on this structure at the
// time of retirement (0 paying labs). Do NOT add new references.
export const VIEW_ONLY_ADDON_UNIT_AMOUNT_CENTS = 9900;
export const VIEW_ONLY_ADDON_RATE_PER_YEAR = 99;
/** @deprecated 2026-06-08, replaced by Staff Portal. See getStaffPortalConfig(). */
export function getViewOnlyAddOnPriceId(): string | null {
  return process.env.STRIPE_VIEW_ONLY_ADDON_PRICE || null;
}
/** @deprecated 2026-06-08, replaced by Staff Portal. See getStaffPortalConfig(). */
export function getViewOnlyAddOnConfig(): { priceId: string | null; ratePerYear: number; unitAmountCents: number } {
  return {
    priceId: getViewOnlyAddOnPriceId(),
    ratePerYear: VIEW_ONLY_ADDON_RATE_PER_YEAR,
    unitAmountCents: VIEW_ONLY_ADDON_UNIT_AMOUNT_CENTS,
  };
}

// 2026-06-08: Staff Portal pricing locked at $149/$399/$799 across 25/100/
// 250 staff bands. Above 250 staff routes to System tier custom quoting.
// Replaces the retired $99/seat view-only model. Pricing rationale:
// 14-19% of base tier per band, 7-15% of MediaLab's per-user equivalent
// at the same staff count.
//
// Stripe price IDs are read from env so the SKUs can be created in the
// Stripe dashboard without a code deploy. Until STRIPE_STAFF_PORTAL_*_PRICE
// env vars are set, getStaffPortalConfig returns priceId: null and the
// caller falls back to manual invoicing.
export const STAFF_PORTAL_BANDS = {
  small:  { maxStaff: 25,  ratePerYear: 149, unitAmountCents: 14900, label: "Staff seats (up to 25 staff)" },
  medium: { maxStaff: 100, ratePerYear: 399, unitAmountCents: 39900, label: "Staff seats (up to 100 staff)" },
  large:  { maxStaff: 250, ratePerYear: 799, unitAmountCents: 79900, label: "Staff seats (up to 250 staff)" },
} as const;
export type StaffPortalBand = keyof typeof STAFF_PORTAL_BANDS;

/**
 * Returns the right Staff Portal band for a given staff count. Above 250
 * returns null (caller routes to System tier custom quote).
 */
export function getStaffPortalBand(staffCount: number): StaffPortalBand | null {
  if (!Number.isFinite(staffCount) || staffCount <= 0) return "small";
  if (staffCount <= STAFF_PORTAL_BANDS.small.maxStaff)  return "small";
  if (staffCount <= STAFF_PORTAL_BANDS.medium.maxStaff) return "medium";
  if (staffCount <= STAFF_PORTAL_BANDS.large.maxStaff)  return "large";
  return null; // above 250 → System tier custom quote
}

/**
 * Returns the Stripe price id for a Staff Portal band, sourced from env.
 * Null while the SKUs have not been created in the Stripe dashboard yet.
 */
export function getStaffPortalPriceId(band: StaffPortalBand): string | null {
  switch (band) {
    case "small":  return process.env.STRIPE_STAFF_PORTAL_SMALL_PRICE  || null;
    case "medium": return process.env.STRIPE_STAFF_PORTAL_MEDIUM_PRICE || null;
    case "large":  return process.env.STRIPE_STAFF_PORTAL_LARGE_PRICE  || null;
  }
}

/**
 * Bundle the resolved Staff Portal band, its config, and the live Stripe
 * price id (or null when the SKU has not been created in the dashboard yet).
 */
export function getStaffPortalConfig(staffCount: number): {
  band: StaffPortalBand | null;
  ratePerYear: number | null;
  unitAmountCents: number | null;
  label: string | null;
  priceId: string | null;
  requiresSystemTier: boolean;
} {
  const band = getStaffPortalBand(staffCount);
  if (band === null) {
    return { band: null, ratePerYear: null, unitAmountCents: null, label: null, priceId: null, requiresSystemTier: true };
  }
  const cfg = STAFF_PORTAL_BANDS[band];
  return {
    band,
    ratePerYear: cfg.ratePerYear,
    unitAmountCents: cfg.unitAmountCents,
    label: cfg.label,
    priceId: getStaffPortalPriceId(band),
    requiresSystemTier: false,
  };
}

// Legacy band-based seat add-on Stripe IDs. Preserved for any callsite that
// hasn't been migrated to SEAT_PRICES_BY_TIER. Existing subscriptions with
// these line items keep working at renewal.
export const LEGACY_SEAT_PRICES = {
  seats_2_5:   "price_1TGXPn5dn6rqLgIxdrreE5X4",   // $199/seat
  seats_6_10:  "price_1TGXPn5dn6rqLgIxEhLz7fmK",   // $179/seat
  seats_11_25: "price_1TGXPn5dn6rqLgIxtsRXHf80",   // $159/seat
  seats_26:    "price_1TGXPo5dn6rqLgIxo3Fj2Llr",   // $139/seat
};
export const SEAT_PRICES = LEGACY_SEAT_PRICES; // Back-compat alias.

// A suite tier's list price in force now ("$1,249/yr"), from shared/pricing.ts through the pricing clock.
function suiteListPrice(tier: "waived" | "community" | "hospital"): string {
  return `${usd(priceListAt(pricingNow()).tiers[tier].annual)}/yr`;
}

// Plan definitions. Seat counts here; list prices come from shared/pricing.ts by date (price is a getter).
export const PLAN_LIMITS = {
  free:             { label: "Free",                          studyCredits: 0,     maxAnalysts: 1,     price: "$0" },
  per_study:        { label: "Per Study",                     studyCredits: 1,     maxAnalysts: 1,     price: "$25/study" },
  waived:           { label: "Clinic",                        studyCredits: 99999, maxAnalysts: 2,     get price() { return suiteListPrice("waived"); } },
  community:        { label: "Community",                     studyCredits: 99999, maxAnalysts: 5,     get price() { return suiteListPrice("community"); } },
  hospital:         { label: "Hospital",                      studyCredits: 99999, maxAnalysts: 15,    get price() { return suiteListPrice("hospital"); } },
  large_hospital:   { label: "System",                        studyCredits: 99999, maxAnalysts: 99999, price: "Custom" },
  veritacheck_only: { label: "VeritaCheck\u00AE Unlimited",   studyCredits: 99999, maxAnalysts: 1,     price: "$299 first year, $499/yr after" },
} as const;

// Legacy band-based seat pricing array. Preserved for back-compat with the
// legacy getSeatPrice() function. NEW callsites should call
// getSeatPriceForTier(plan) which uses the tier-indexed map above.
export const SEAT_PRICING = [
  { min: 2,  max: 5,  pricePerSeat: 199, priceId: LEGACY_SEAT_PRICES.seats_2_5 },
  { min: 6,  max: 10, pricePerSeat: 179, priceId: LEGACY_SEAT_PRICES.seats_6_10 },
  { min: 11, max: 25, pricePerSeat: 159, priceId: LEGACY_SEAT_PRICES.seats_11_25 },
  { min: 26, max: 999, pricePerSeat: 139, priceId: LEGACY_SEAT_PRICES.seats_26 },
];

// Tier-indexed lookup. USE THIS in new checkout flows. Pass the customer's
// selected tier (waived | community | hospital); returns the per-seat
// rate + Stripe price ID for that tier's add-on seat product.
// From the 2027 effective moment a new seat add-on takes the 2027 seat price (at defaults to the pricing clock).
export function getSeatPriceForTier(plan: string, at: Date = pricingNow()): { pricePerSeat: number; priceId: string } | null {
  const map = priceListAt(at).year === 2027 ? SEAT_PRICES_BY_TIER_2027 : SEAT_PRICES_BY_TIER;
  return map[plan] ?? null;
}

// Legacy band-based lookup. Preserved only so existing callers don't break
// during incremental migration; new code MUST call getSeatPriceForTier.
export function getSeatPrice(totalSeats: number): { pricePerSeat: number; priceId: string } | null {
  if (totalSeats <= 1) return null;
  const tier = SEAT_PRICING.find(t => totalSeats >= t.min && totalSeats <= t.max);
  return tier ? { pricePerSeat: tier.pricePerSeat, priceId: tier.priceId } : SEAT_PRICING[SEAT_PRICING.length - 1];
}

export const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || "";

export const FRONTEND_URL = process.env.FRONTEND_URL || "https://www.veritaslabservices.com";
