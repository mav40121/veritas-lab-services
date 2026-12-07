// scripts/verify-veritascan-item-changes.mts
//
// CI guard (B32, 2026-12-07; signup-gating): a built-in VeritaScan item's text or references can't change without an entry
// in shared/veritaScanItemChanges.ts, because that entry is what tells each laboratory the item changed. The check itself is
// scripts/veritascan-item-changes-check.mts; the fingerprints it compares against are scripts/veritascan-item-fingerprints.json
// (the items as they read on its baselineDay, never edited by hand). Exits 1 on any problem.
// Run: npx tsx scripts/verify-veritascan-item-changes.mts
import fs from "node:fs";
import { SCAN_ITEMS } from "../client/src/lib/veritaScanData";
import { SCAN_ITEM_CHANGES } from "../shared/veritaScanItemChanges";
import { checkScanItemChanges, type Fingerprints } from "./veritascan-item-changes-check.mts";

const prints = JSON.parse(fs.readFileSync(new URL("./veritascan-item-fingerprints.json", import.meta.url), "utf8")) as Fingerprints;
const problems = checkScanItemChanges(SCAN_ITEMS, SCAN_ITEM_CHANGES, prints);
console.log(`${SCAN_ITEMS.length} items, ${SCAN_ITEM_CHANGES.length} change log entries, ${Object.keys(prints.items).length} fingerprints (baseline ${prints.baselineDay})`);
if (problems.length) {
  for (const p of problems) console.log(`FAIL  ${p}`);
  console.log(`\n${problems.length} problem(s). Every change to a VeritaScan item needs an entry in shared/veritaScanItemChanges.ts (see its header).`);
  process.exit(1);
}
console.log("PASS  every VeritaScan item matches its fingerprint or the change log accounts for it");
