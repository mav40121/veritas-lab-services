// shared/stockLevels.ts
//
// The one place an item's reorder level and order-up-to level are decided (B18). The list, the reorder list and its PDF,
// Excel and Intacct exports, the scan result, the enterprise roll-up and the item form all read stockLevels().
//
// Calculated (today's rule, unchanged): reorder point = burn rate x (lead time + safety stock days); order up to = burn rate
// x desired days of stock.
// Typed: a person who edits inventory may type a minimum and a maximum for the item at its location, whole numbers in the
// item's usage unit, minimum below maximum. When both are set, the minimum is the reorder level and the order fills up to the
// maximum; the calculated values stay beside them as advice. When both are empty, everything is exactly as calculated.

export interface StockLevelsInput {
  burn_rate?: number | null;
  lead_time_days?: number | null;
  safety_stock_days?: number | null;
  desired_days_of_stock?: number | null;
  min_level?: number | null;
  max_level?: number | null;
}

export interface StockLevels {
  source: "typed" | "calculated";
  /** The level at or below which the item is reordered. Unrounded when calculated, as the reorder signal has always compared it. */
  reorderPoint: number;
  /** The level an order fills up to. Unrounded when calculated. */
  orderUpTo: number;
  calculatedReorderPoint: number;
  calculatedOrderUpTo: number;
  minLevel: number | null;
  maxLevel: number | null;
}

const whole = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** The typed pair when both are set and valid; otherwise null (the calculated levels apply). */
export function typedLevels(item: StockLevelsInput): { min: number; max: number } | null {
  const min = item.min_level, max = item.max_level;
  return whole(min) && whole(max) && min < max ? { min, max } : null;
}

export function stockLevels(item: StockLevelsInput): StockLevels {
  const burn = item.burn_rate || 0;
  const calcReorder = burn * ((item.lead_time_days || 0) + (item.safety_stock_days || 0));
  const calcUpTo = burn * (item.desired_days_of_stock || 0);
  const typed = typedLevels(item);
  return {
    source: typed ? "typed" : "calculated",
    reorderPoint: typed ? typed.min : calcReorder,
    orderUpTo: typed ? typed.max : calcUpTo,
    calculatedReorderPoint: Math.round(calcReorder),
    calculatedOrderUpTo: Math.round(calcUpTo),
    minLevel: typed ? typed.min : null,
    maxLevel: typed ? typed.max : null,
  };
}

export type LevelsCode = "LEVELS_INCOMPLETE" | "LEVELS_NOT_WHOLE" | "LEVELS_ORDER";
export type ParsedLevels = { ok: true; min: number | null; max: number | null } | { ok: false; code: LevelsCode; error: string };

const blank = (v: unknown) => v === undefined || v === null || (typeof v === "string" && v.trim() === "");

/** What a person typed into Minimum and Maximum. Both empty clears them; both set must be whole numbers, minimum below maximum. */
export function parseStockLevels(minRaw: unknown, maxRaw: unknown): ParsedLevels {
  if (blank(minRaw) && blank(maxRaw)) return { ok: true, min: null, max: null };
  if (blank(minRaw) || blank(maxRaw)) {
    return { ok: false, code: "LEVELS_INCOMPLETE", error: "Type both a minimum and a maximum, or leave both empty to use the calculated par." };
  }
  const toNumber = (v: unknown) => (typeof v === "number" ? v : /^\s*\d+\s*$/.test(String(v)) ? Number(String(v).trim()) : NaN);
  const min = toNumber(minRaw), max = toNumber(maxRaw);
  if (!whole(min) || !whole(max)) {
    return { ok: false, code: "LEVELS_NOT_WHOLE", error: "Minimum and maximum are whole numbers, 0 or more, in the item's usage unit." };
  }
  if (min >= max) return { ok: false, code: "LEVELS_ORDER", error: "The minimum must be below the maximum." };
  return { ok: true, min, max };
}
