// server/pricingClock.ts
//
// The one clock the server prices by (shared/pricing.ts: the 2026 list before 2027-01-01 00:00 America/New_York, the 2027
// list from then). Every reader that shows or charges a list price asks priceListNow() so checkout, the pages the server
// serves, GET /api/pricing and the emails all switch at the same moment, with no deploy on the holiday.
//
// PRICING_TEST_NOW (an ISO moment) moves this clock, and only this clock, for a local check of both sides of the boundary
// (the integration test, the browser receipt on a local production build). It is ignored on Railway, so production always
// prices by its real clock.

import { fillPriceTokens, priceListAt, type PriceList } from "@shared/pricing";

export function onRailway(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!(env.RAILWAY_ENVIRONMENT || env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_PROJECT_ID || env.RAILWAY_SERVICE_ID);
}

export function pricingNow(env: NodeJS.ProcessEnv = process.env): Date {
  const override = env.PRICING_TEST_NOW;
  if (override && !onRailway(env)) {
    const ms = Date.parse(override);
    if (Number.isFinite(ms)) return new Date(ms);
  }
  return new Date();
}

export const priceListNow = (): PriceList => priceListAt(pricingNow());

// The list in force goes on every page the server sends, at send time, never cached (server/static.ts, server/vite.ts):
// a <meta name="vls-price-list"> the client renders from (client/src/lib/priceList.ts; a meta tag, not a script, so the
// hash-only CSP is untouched), and index.html's price tokens filled in the structured data. A page sent at 11:59 PM on
// Dec 31 carries the 2026 list and one sent at midnight the 2027 list, with no restart.
function escAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
export function withPriceList(html: string, list: PriceList = priceListNow()): string {
  const meta = `<meta name="vls-price-list" content="${escAttr(JSON.stringify(list))}">`;
  return fillPriceTokens(html, list).replace("</head>", `${meta}</head>`);
}
