// client/src/lib/stockSearch.ts
//
// REQ-192 (Heywood, 2026-12-17): "is there a search function that can be added? Scrolling up and down is kind of taking
// way too long looking for items." The VeritaStock inventory list filtered by department, category, status and vendor
// only; at 761 items, finding one meant scrolling. This is the one rule the list's search box uses.
//
// What it searches: the item's name, catalog number, the hospital's own item number, vendor, lot, barcode and GTIN.
// How it matches: case and extra spaces don't matter, and every word typed must appear in one of those fields (in any
// order), so "troponin reagent" finds "Troponin I Reagent Kit". A manufacturer's GS1 barcode, scanned or typed in its
// printed "(01)...(17)...(10)..." form, finds the item by its GTIN, the way the item form reads one (shared/gs1.ts).
// Nothing is stored and nothing is sent to the server: it narrows the list already loaded.
import { parseGs1 } from "../../../shared/gs1";

export interface StockSearchable {
  item_name?: string | null;
  catalog_number?: string | null;
  internal_item_number?: string | null;
  vendor?: string | null;
  lot_number?: string | null;
  barcode_value?: string | null;
  gtin?: string | null;
}

/** The fields the search box looks in, in the order they're described on screen. */
export const STOCK_SEARCH_FIELDS = [
  "item_name", "catalog_number", "internal_item_number", "vendor", "lot_number", "barcode_value", "gtin",
] as const;

const norm = (v: unknown): string => (v == null ? "" : String(v)).toLowerCase().replace(/\s+/g, " ").trim();

/** The words typed, lower case; an empty or blank search gives none. */
export function searchWords(query: string | null | undefined): string[] {
  const q = norm(query);
  return q ? q.split(" ") : [];
}

/**
 * Builds the matcher for one typed search. A blank search matches every item.
 * A GS1 barcode with a GTIN matches the items carrying that GTIN; any other text matches an item when every word is
 * found in at least one searched field.
 */
export function stockSearchMatcher(query: string | null | undefined): (item: StockSearchable) => boolean {
  const words = searchWords(query);
  if (words.length === 0) return () => true;

  const gs1 = parseGs1(String(query ?? "").trim());
  if (gs1 && gs1.ok && gs1.data.gtin) {
    const gtin = gs1.data.gtin;
    return (item) => norm(item.gtin) === gtin;
  }

  return (item) => {
    const fields = STOCK_SEARCH_FIELDS.map((f) => norm(item[f])).filter(Boolean);
    if (fields.length === 0) return false;
    return words.every((w) => fields.some((f) => f.includes(w)));
  };
}

/** Items that match the search, in their given order. */
export function filterStockBySearch<T extends StockSearchable>(items: T[], query: string | null | undefined): T[] {
  const match = stockSearchMatcher(query);
  return items.filter(match);
}
