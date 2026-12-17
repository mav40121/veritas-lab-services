// scripts/verify-stock-search.mts
//
// REQ-192 (Heywood, 2026-12-17): the VeritaStock inventory list's search box. client/src/lib/stockSearch.ts is the rule.
// Pins:
//   1. a blank or all-space search matches every item;
//   2. each searched field finds its item: name, catalog number, internal item number, vendor, lot, barcode, GTIN;
//   3. case and extra spaces don't matter, every word must match somewhere, in any order;
//   4. a GS1 barcode (printed form or transmitted form) finds the item by its GTIN only, not by a lot that matches;
//   5. an item with no searchable text is never matched by a typed search, and nothing throws on nulls;
//   6. filterStockBySearch keeps the list's order;
//   7. fields outside the rule (notes, storage location, department) don't match.
// The items below are test fixtures in this script only; nothing is read from or written to any lab.
// Run: npx tsx scripts/verify-stock-search.mts
import { stockSearchMatcher, filterStockBySearch, searchWords, STOCK_SEARCH_FIELDS } from "../client/src/lib/stockSearch";
import { gs1CheckDigit, GS } from "../shared/gs1";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  :: ${detail}`}`);
  if (!ok) failures++;
};

const base13 = "0761234567890";
const GTIN = base13 + String(gs1CheckDigit(base13));
const other13 = "0761234567891";
const OTHER_GTIN = other13 + String(gs1CheckDigit(other13));

type Item = {
  id: number; item_name: string | null; catalog_number: string | null; internal_item_number?: string | null;
  vendor: string | null; lot_number: string | null; barcode_value?: string | null; gtin?: string | null;
  notes?: string | null; storage_location?: string | null; department?: string;
};
const items: Item[] = [
  { id: 1, item_name: "Troponin I Reagent Kit", catalog_number: "06481798190", internal_item_number: "HH-4471",
    vendor: "Roche Diagnostics", lot_number: "LOT-A12", barcode_value: "VS-000101", gtin: GTIN,
    notes: "keep cold", storage_location: "Fridge 2", department: "Chemistry" },
  { id: 2, item_name: "BD Vacutainer SST 5 mL", catalog_number: "367986", internal_item_number: null,
    vendor: "Becton Dickinson", lot_number: "LOT-A12", barcode_value: null, gtin: OTHER_GTIN,
    notes: null, storage_location: "Shelf 4", department: "Phlebotomy" },
  { id: 3, item_name: "Gram Stain Kit", catalog_number: null, internal_item_number: "HH-0099",
    vendor: null, lot_number: null, barcode_value: "VS-000303", gtin: null, department: "Microbiology" },
  { id: 4, item_name: null, catalog_number: null, internal_item_number: null, vendor: null, lot_number: null,
    barcode_value: null, gtin: null, notes: "troponin", storage_location: "troponin shelf", department: "Chemistry" },
];
const ids = (q: string | null | undefined) => filterStockBySearch(items, q).map((i) => i.id).join(",");

// 1. Blank search.
check("1a. empty search matches every item", ids("") === "1,2,3,4", ids(""));
check("1b. all-space search matches every item", ids("    ") === "1,2,3,4", ids("    "));
check("1c. null search matches every item", ids(null) === "1,2,3,4", ids(null));
check("1d. searchWords of a blank search is empty", searchWords("  ").length === 0);

// 2. Each field.
check("2a. name", ids("troponin") === "1", ids("troponin"));
check("2b. catalog number", ids("06481798190") === "1", ids("06481798190"));
check("2c. internal item number", ids("HH-0099") === "3", ids("HH-0099"));
check("2d. vendor", ids("becton") === "2", ids("becton"));
check("2e. lot (two items share it)", ids("lot-a12") === "1,2", ids("lot-a12"));
check("2f. barcode", ids("VS-000303") === "3", ids("VS-000303"));
check("2g. GTIN typed as digits", ids(GTIN) === "1", ids(GTIN));
check("2h. part of a catalog number", ids("367") === "2", ids("367"));
check("2i. the rule searches exactly these seven fields",
  STOCK_SEARCH_FIELDS.join(",") === "item_name,catalog_number,internal_item_number,vendor,lot_number,barcode_value,gtin",
  STOCK_SEARCH_FIELDS.join(","));

// 3. Case, spaces, words.
check("3a. upper case", ids("TROPONIN") === "1", ids("TROPONIN"));
check("3b. words in any order", ids("reagent troponin") === "1", ids("reagent troponin"));
check("3c. extra spaces", ids("  troponin    reagent  ") === "1", ids("  troponin    reagent  "));
check("3d. words across fields (name + vendor)", ids("troponin roche") === "1", ids("troponin roche"));
check("3e. every word must match", ids("troponin becton") === "", ids("troponin becton"));
check("3f. no match gives an empty list", ids("zzzz-not-here") === "", ids("zzzz-not-here"));

// 4. GS1 barcodes find by GTIN only.
const printed = `(01)${GTIN}(17)271231(10)LOT-A12`;
check("4a. printed GS1 form finds the item by GTIN", ids(printed) === "1", ids(printed));
const transmitted = `01${GTIN}17271231` + `10LOT-A12`;
check("4b. transmitted GS1 form (no separator) finds the item by GTIN", ids(transmitted) === "1", ids(transmitted));
const withGs = `${GS}01${GTIN}10LOT-A12${GS}17271231`;
check("4c. GS1 with a leading separator finds the item by GTIN", ids(withGs) === "1", ids(withGs));
const otherPrinted = `(01)${OTHER_GTIN}(10)LOT-A12`;
check("4d. another GTIN with the same lot finds only its own item", ids(otherPrinted) === "2", ids(otherPrinted));
const unknownPrinted = `(01)${"0" + "7612345678" + "99"}${gs1CheckDigit("0761234567899")}`;
check("4e. a GTIN nobody carries finds nothing", ids(unknownPrinted) === "", ids(unknownPrinted));

// 5. Nulls.
let threw = false;
try { stockSearchMatcher("troponin")({}); } catch { threw = true; }
check("5a. an item with no fields doesn't throw", !threw);
check("5b. an item with no searchable text isn't matched", !stockSearchMatcher("x")(items[3]));

// 6. Order kept.
const reversed = [...items].reverse();
check("6a. filterStockBySearch keeps the given order",
  filterStockBySearch(reversed, "lot-a12").map((i) => i.id).join(",") === "2,1");

// 7. Fields outside the rule.
check("7a. notes and storage location aren't searched (item 4 holds 'troponin' only there)", !ids("troponin").split(",").includes("4"));
check("7b. department isn't searched", ids("phlebotomy") === "", ids("phlebotomy"));

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
