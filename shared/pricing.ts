// shared/pricing.ts
//
// The published Full Suite list, and which list is in force at a moment (Michael 2026-12-23, option 1: "1, but from 1/1/27";
// memory project_pricing_2027.md). From PRICING_2027_EFFECTIVE (2027-01-01 00:00 America/New_York, which is EST, UTC-5)
// new checkouts, seat add-ons, quotes and every screen use the 2027 list; before it, the 2026 list. Existing subscriptions
// keep the Stripe prices they were created on (server/stripe.ts keeps every older price ID), and open quotes keep their
// quoted amounts. VeritaCheck (per study and Unlimited), the Staff Portal bands and System quotes are the same in both lists.
//
// The server decides by its own clock (server/pricingClock.ts pricingNow, priceListAt) and hands the browser the list in
// force: a <meta name="vls-price-list"> tag on every page it serves (server/static.ts) and GET /api/pricing. The client
// renders that list (client/src/lib/priceList.ts usePriceList) and imports only the types, PRICE_LIST_2026 as its fallback,
// and the helpers below, so the 2027 figures are not in the browser bundle before the server says they are in force.
// Keep this module free of side effects so the bundler can leave PRICE_LIST_2027 and priceListAt out of the client.

export const PRICING_2027_EFFECTIVE = "2027-01-01T05:00:00.000Z";

export type SuiteTier = "waived" | "community" | "hospital";
export const SUITE_TIERS: readonly SuiteTier[] = ["waived", "community", "hospital"];

export interface TierPrice {
  /** The plan key used by checkout, PRICES and PLAN_LIMITS ("waived" is Clinic). */
  plan: SuiteTier;
  label: string;
  /** Annual base price in dollars. */
  annual: number;
  /** Active (writer) seats included in the base price. */
  seats: number;
  /** Each additional active seat, dollars per year. */
  addOnPerSeat: number;
  desc: string;
}

export interface PriceList {
  year: 2026 | 2027;
  /** ISO moment this list took effect (null for the list in force before the 2027 change). */
  effectiveFrom: string | null;
  tiers: Record<SuiteTier, TierPrice>;
}

export const PRICE_LIST_2026: PriceList = {
  year: 2026,
  effectiveFrom: null,
  tiers: {
    waived: { plan: "waived", label: "Clinic", annual: 999, seats: 2, addOnPerSeat: 500, desc: "Certificate of Waiver labs, small clinics, and critical access hospitals" },
    community: { plan: "community", label: "Community", annual: 2125, seats: 5, addOnPerSeat: 425, desc: "Community hospitals and independent labs" },
    hospital: { plan: "hospital", label: "Hospital", annual: 4995, seats: 15, addOnPerSeat: 333, desc: "Regional and acute care hospital labs" },
  },
};

export const PRICE_LIST_2027: PriceList = {
  year: 2027,
  effectiveFrom: PRICING_2027_EFFECTIVE,
  tiers: {
    waived: { plan: "waived", label: "Clinic", annual: 1249, seats: 2, addOnPerSeat: 600, desc: "Certificate of Waiver labs, small clinics, and critical access hospitals" },
    community: { plan: "community", label: "Community", annual: 2995, seats: 5, addOnPerSeat: 550, desc: "Community hospitals and independent labs" },
    hospital: { plan: "hospital", label: "Hospital", annual: 7495, seats: 15, addOnPerSeat: 450, desc: "Regional and acute care hospital labs" },
  },
};

/** The list in force at a moment (a Date, epoch ms, or ISO string). An unreadable moment is refused, never guessed. */
export function priceListAt(at: Date | number | string): PriceList {
  const ms = typeof at === "number" ? at : at instanceof Date ? at.getTime() : Date.parse(at);
  if (!Number.isFinite(ms)) throw new Error(`priceListAt: not a moment: ${String(at)}`);
  return ms >= Date.parse(PRICING_2027_EFFECTIVE) ? PRICE_LIST_2027 : PRICE_LIST_2026;
}

/** Plan keys that mean a suite tier ("clinic" is the older name some screens and rows use for "waived"). */
export function suiteTierOf(plan: string | null | undefined): SuiteTier | null {
  const p = String(plan || "").toLowerCase();
  if (p === "waived" || p === "clinic") return "waived";
  if (p === "community") return "community";
  if (p === "hospital") return "hospital";
  return null;
}

/** "$1,249" */
export const usd = (n: number): string => `$${Math.round(n).toLocaleString("en-US")}`;

/** The base price divided over the included seats, rounded to the dollar ("$625"). */
export const includedPerSeat = (t: TierPrice): string => usd(t.annual / t.seats);

/** Annual list price for a tier and a number of active seats (the included seats, then each one above at the tier's rate). */
export const annualForSeats = (t: TierPrice, activeSeats: number): number =>
  t.annual + Math.max(0, Math.round(activeSeats || 0) - t.seats) * t.addOnPerSeat;

/**
 * Copy kept outside React (the FAQ, which also feeds the FAQPage JSON-LD, and index.html's structured data) carries these
 * tokens instead of dollar figures; the page and the server fill them from the list in force.
 */
export function fillPriceTokens(text: string, list: PriceList): string {
  const t = list.tiers;
  return text
    .replace(/\{CLINIC_ANNUAL\}/g, usd(t.waived.annual))
    .replace(/\{COMMUNITY_ANNUAL\}/g, usd(t.community.annual))
    .replace(/\{HOSPITAL_ANNUAL\}/g, usd(t.hospital.annual))
    .replace(/\{CLINIC_SEAT\}/g, usd(t.waived.addOnPerSeat))
    .replace(/\{COMMUNITY_SEAT\}/g, usd(t.community.addOnPerSeat))
    .replace(/\{HOSPITAL_SEAT\}/g, usd(t.hospital.addOnPerSeat))
    .replace(/\{CLINIC_ANNUAL_DECIMAL\}/g, t.waived.annual.toFixed(2));
}

/** A price list read from outside (the page's meta tag, an API answer): accepted only when every figure is there. */
export function isPriceList(x: unknown): x is PriceList {
  const l = x as PriceList;
  return !!l && (l.year === 2026 || l.year === 2027) && !!l.tiers
    && SUITE_TIERS.every((k) => {
      const t = l.tiers[k];
      return !!t && t.plan === k && [t.annual, t.seats, t.addOnPerSeat].every((n) => typeof n === "number" && n > 0);
    });
}
