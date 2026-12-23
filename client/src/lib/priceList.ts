// client/src/lib/priceList.ts
//
// The Full Suite list the server says is in force (shared/pricing.ts; the server decides by its own clock). Every page the
// server sends carries it in <meta name="vls-price-list"> (server/pricingClock.ts withPriceList), so a screen has it on the
// first render with no flash; without the tag (the dev server before a reload) it asks GET /api/pricing. Until either
// answers, PRICE_LIST_2026 stands in. This file never imports the 2027 list: what a later list holds stays on the server
// until it is in force. Every screen that shows a suite price reads it from here, never a typed figure.

import { useQuery } from "@tanstack/react-query";
import { PRICE_LIST_2026, isPriceList, type PriceList } from "@shared/pricing";

let fromPage: PriceList | null | undefined;

/** The list in the page's meta tag, read once (null when the tag is missing or unreadable). */
export function pagePriceList(): PriceList | null {
  if (fromPage !== undefined) return fromPage;
  fromPage = null;
  try {
    const el = typeof document !== "undefined" ? document.querySelector('meta[name="vls-price-list"]') : null;
    const parsed = el ? JSON.parse(el.getAttribute("content") || "null") : null;
    if (isPriceList(parsed)) fromPage = parsed;
  } catch {
    fromPage = null;
  }
  return fromPage;
}

export function usePriceList(): PriceList {
  const page = pagePriceList();
  const { data } = useQuery<PriceList>({ queryKey: ["/api/pricing"], enabled: !page });
  if (page) return page;
  return isPriceList(data) ? data : PRICE_LIST_2026;
}
