// shared/veritaScanItemChanges.ts
//
// B32 (owner direction 2026-12-07): every change we make to a built-in VeritaScan® checklist item (client/src/lib/
// veritaScanData.ts) is recorded here with its date and what changed, and each laboratory sees the changed items on
// VeritaScan until someone in the lab marks the change reviewed (server/veritascanItemChanges.ts). A laboratory's own
// custom questions are its own and never appear here. An update never touches an answer a lab has recorded on an item.
//
// Changing an item: change its question, domain or a reference (tjc, cap, cfr, aabb, cola) in veritaScanData.ts, then add
// one entry at the END of SCAN_ITEM_CHANGES:
//   id       new and never changed or reused afterwards (a lab's reviewed mark is kept by it), e.g. "2027-01-15-24"
//   itemId   the item's id
//   date     the day the change reaches laboratories (the merge day), YYYY-MM-DD
//   summary  plain words a laboratory reads: "Wording clarified", "COLA reference added", "CAP reference updated"
//   before   only the fields that changed, as they read before
//   after    the same fields as they read now
// A new item is { kind: "added" } (no before or after); an item taken off the checklist is { kind: "removed", before: <every
// field as it last read> }. scripts/verify-veritascan-item-changes.mts (CI, signup-gating) keeps a fingerprint of every item
// (scripts/veritascan-item-fingerprints.json) and fails when an item no longer matches it and the entries here don't say how
// it got from there to what it reads now, or an entry's before or after isn't what the item read.
//
// Who sees an entry: a lab created on or before its day (the lab's own calendar day). A lab created later started with
// the new text, so it has nothing to review.
//
// Entries dated on or before the guard's baseline day (2026-12-07) were seeded from git history and carry a summary only.
// Summaries are shown to laboratories: plain words, no dashes between clauses, no accreditor text beyond the codes already in
// the data file.

export const SCAN_ITEM_FIELDS = ["domain", "question", "tjc", "cap", "cfr", "aabb", "cola"] as const;
export type ScanItemField = (typeof SCAN_ITEM_FIELDS)[number];
export type ScanItemText = Partial<Record<ScanItemField, string>>;

export interface ScanItemChange {
  id: string;
  itemId: number;
  /** YYYY-MM-DD, the day the change reached laboratories. */
  date: string;
  summary: string;
  /** "changed" when absent. */
  kind?: "changed" | "added" | "removed";
  before?: ScanItemText;
  after?: ScanItemText;
}

/** The entries a lab created on `createdDay` (YYYY-MM-DD, the lab's own day) has to review: those dated that day or later. */
export function scanItemChangesFor(createdDay: string, changes: readonly ScanItemChange[] = SCAN_ITEM_CHANGES): ScanItemChange[] {
  return changes.filter((c) => c.date >= createdDay);
}

/** For a change to an item's question, the question before and after; null for every other change. */
export function wordingChange(c: ScanItemChange): { before: string; after: string } | null {
  const before = c.before?.question, after = c.after?.question;
  return typeof before === "string" && typeof after === "string" ? { before, after } : null;
}

// 2026-12-03 (PR 2021, merged 19:40 Eastern): every item's COLA criteria and AABB standards were checked item by item and
// rewritten by scripts/apply-veritascan-cola-refs.py and scripts/apply-veritascan-aabb-refs.py. Before it, both read
// "Being verified" (BUG-191). One entry per item, from the diff of that commit: 172 items changed both, item 45 only its AABB reference.
const REFS_CHECKED = "2026-12-03";

export const SCAN_ITEM_CHANGES: readonly ScanItemChange[] = [
  { id: "2026-12-03-1", itemId: 1, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-2", itemId: 2, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-3", itemId: 3, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-4", itemId: 4, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-5", itemId: 5, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-6", itemId: 6, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-7", itemId: 7, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-8", itemId: 8, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-9", itemId: 9, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-10", itemId: 10, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-11", itemId: 11, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-12", itemId: 12, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-13", itemId: 13, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-14", itemId: 14, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference added" },
  { id: "2026-12-03-15", itemId: 15, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-16", itemId: 16, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-17", itemId: 17, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference added" },
  { id: "2026-12-03-18", itemId: 18, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-19", itemId: 19, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-20", itemId: 20, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-21", itemId: 21, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-22", itemId: 22, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-23", itemId: 23, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-24", itemId: 24, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-25", itemId: 25, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-26", itemId: 26, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-27", itemId: 27, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-28", itemId: 28, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-29", itemId: 29, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-30", itemId: 30, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-31", itemId: 31, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-32", itemId: 32, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-33", itemId: 33, date: REFS_CHECKED, summary: "COLA reference removed; AABB reference checked, none listed" },
  { id: "2026-12-03-34", itemId: 34, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-35", itemId: 35, date: REFS_CHECKED, summary: "COLA reference removed; AABB reference removed" },
  { id: "2026-12-03-36", itemId: 36, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-37", itemId: 37, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-38", itemId: 38, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-39", itemId: 39, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-40", itemId: 40, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-41", itemId: 41, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-42", itemId: 42, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-43", itemId: 43, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-44", itemId: 44, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-45", itemId: 45, date: REFS_CHECKED, summary: "AABB reference updated" },
  { id: "2026-12-03-46", itemId: 46, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-47", itemId: 47, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-48", itemId: 48, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-49", itemId: 49, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-50", itemId: 50, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-51", itemId: 51, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-52", itemId: 52, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-53", itemId: 53, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-54", itemId: 54, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-55", itemId: 55, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-56", itemId: 56, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-57", itemId: 57, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-58", itemId: 58, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-59", itemId: 59, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-60", itemId: 60, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-61", itemId: 61, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-62", itemId: 62, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-63", itemId: 63, date: REFS_CHECKED, summary: "COLA reference removed; AABB reference removed" },
  { id: "2026-12-03-64", itemId: 64, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-65", itemId: 65, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-66", itemId: 66, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-67", itemId: 67, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-68", itemId: 68, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-69", itemId: 69, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-70", itemId: 70, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-71", itemId: 71, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-72", itemId: 72, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-73", itemId: 73, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-74", itemId: 74, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-75", itemId: 75, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-76", itemId: 76, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-77", itemId: 77, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-78", itemId: 78, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-79", itemId: 79, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-80", itemId: 80, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-81", itemId: 81, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-82", itemId: 82, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-83", itemId: 83, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-84", itemId: 84, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-85", itemId: 85, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-86", itemId: 86, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-87", itemId: 87, date: REFS_CHECKED, summary: "COLA reference removed; AABB reference removed" },
  { id: "2026-12-03-88", itemId: 88, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-89", itemId: 89, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-90", itemId: 90, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-91", itemId: 91, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-92", itemId: 92, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-93", itemId: 93, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-94", itemId: 94, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-95", itemId: 95, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-96", itemId: 96, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-97", itemId: 97, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-98", itemId: 98, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-99", itemId: 99, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-100", itemId: 100, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-101", itemId: 101, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-102", itemId: 102, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-103", itemId: 103, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-104", itemId: 104, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-105", itemId: 105, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-106", itemId: 106, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-107", itemId: 107, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-108", itemId: 108, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-109", itemId: 109, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-110", itemId: 110, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-111", itemId: 111, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-112", itemId: 112, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-113", itemId: 113, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-114", itemId: 114, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-115", itemId: 115, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-116", itemId: 116, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-117", itemId: 117, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-118", itemId: 118, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-119", itemId: 119, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-120", itemId: 120, date: REFS_CHECKED, summary: "COLA reference added; AABB reference added" },
  { id: "2026-12-03-121", itemId: 121, date: REFS_CHECKED, summary: "COLA reference removed; AABB reference updated" },
  { id: "2026-12-03-122", itemId: 122, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-123", itemId: 123, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-124", itemId: 124, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-125", itemId: 125, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-126", itemId: 126, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-127", itemId: 127, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-128", itemId: 128, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-129", itemId: 129, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-130", itemId: 130, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-131", itemId: 131, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-132", itemId: 132, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-133", itemId: 133, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-134", itemId: 134, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-135", itemId: 135, date: REFS_CHECKED, summary: "COLA reference removed; AABB reference updated" },
  { id: "2026-12-03-136", itemId: 136, date: REFS_CHECKED, summary: "COLA reference removed; AABB reference updated" },
  { id: "2026-12-03-137", itemId: 137, date: REFS_CHECKED, summary: "COLA reference removed; AABB reference updated" },
  { id: "2026-12-03-138", itemId: 138, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-139", itemId: 139, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-140", itemId: 140, date: REFS_CHECKED, summary: "COLA reference removed; AABB reference removed" },
  { id: "2026-12-03-141", itemId: 141, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-142", itemId: 142, date: REFS_CHECKED, summary: "COLA reference removed; AABB reference checked, none listed" },
  { id: "2026-12-03-143", itemId: 143, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-144", itemId: 144, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-145", itemId: 145, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-146", itemId: 146, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-147", itemId: 147, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-148", itemId: 148, date: REFS_CHECKED, summary: "COLA reference removed; AABB reference checked, none listed" },
  { id: "2026-12-03-149", itemId: 149, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-150", itemId: 150, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-151", itemId: 151, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-152", itemId: 152, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-153", itemId: 153, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-154", itemId: 154, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-155", itemId: 155, date: REFS_CHECKED, summary: "COLA reference removed; AABB reference checked, none listed" },
  { id: "2026-12-03-156", itemId: 156, date: REFS_CHECKED, summary: "COLA reference removed; AABB reference checked, none listed" },
  { id: "2026-12-03-157", itemId: 157, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-158", itemId: 158, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-159", itemId: 159, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-160", itemId: 160, date: REFS_CHECKED, summary: "COLA reference removed; AABB reference updated" },
  { id: "2026-12-03-161", itemId: 161, date: REFS_CHECKED, summary: "COLA reference removed; AABB reference updated" },
  { id: "2026-12-03-162", itemId: 162, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference checked, none listed" },
  { id: "2026-12-03-163", itemId: 163, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
  { id: "2026-12-03-164", itemId: 164, date: REFS_CHECKED, summary: "COLA reference removed; AABB reference updated" },
  { id: "2026-12-03-165", itemId: 165, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-166", itemId: 166, date: REFS_CHECKED, summary: "COLA reference removed; AABB reference removed" },
  { id: "2026-12-03-167", itemId: 167, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-168", itemId: 168, date: REFS_CHECKED, summary: "COLA reference removed; AABB reference updated" },
  { id: "2026-12-03-169", itemId: 169, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-170", itemId: 170, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-171", itemId: 171, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference updated" },
  { id: "2026-12-03-172", itemId: 172, date: REFS_CHECKED, summary: "COLA reference removed; AABB reference removed" },
  { id: "2026-12-03-173", itemId: 173, date: REFS_CHECKED, summary: "COLA reference updated; AABB reference removed" },
];
