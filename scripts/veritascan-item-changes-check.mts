// scripts/veritascan-item-changes-check.mts
//
// The check behind scripts/verify-veritascan-item-changes.mts (B32, 2026-12-07). Every built-in VeritaScan item either
// still matches the fingerprint kept for it in scripts/veritascan-item-fingerprints.json, or the change log
// (shared/veritaScanItemChanges.ts) says how it got from there to what it reads now: walking an item's entries back from
// today, each entry's `after` must be what the item reads at that point, and putting its `before` back must end on the
// fingerprint. So an item changed with no entry fails, and so does an entry whose before or after is wrong.
// Pure, so tests/integration/veritascan-item-changes.test.ts runs it on altered copies of the items and the log.
import { createHash } from "node:crypto";
import { SCAN_ITEM_FIELDS, type ScanItemChange } from "../shared/veritaScanItemChanges";

export interface ScanItemLike { id: number; domain: string; question: string; tjc: string; cap: string; cfr: string; aabb: string; cola: string }
export interface Fingerprints { baselineDay: string; items: Record<string, string> }

/** An item's text and references as a short hash. */
export function itemFingerprint(item: ScanItemLike | Record<string, unknown>): string {
  const it = item as Record<string, unknown>;
  return createHash("sha256").update(JSON.stringify([Number(it.id), ...SCAN_ITEM_FIELDS.map((f) => String(it[f] ?? ""))])).digest("hex").slice(0, 16);
}

/** Fingerprints of the items as they read now (used once, to begin; never to cover a change). */
export function fingerprintsOf(items: readonly ScanItemLike[], baselineDay: string): Fingerprints {
  return { baselineDay, items: Object.fromEntries(items.map((i) => [String(i.id), itemFingerprint(i)])) };
}

const realDay = (d: unknown) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const short = (v: unknown) => { const s = String(v ?? ""); return JSON.stringify(s.length > 60 ? `${s.slice(0, 57)}...` : s); };
const FIELDS: readonly string[] = SCAN_ITEM_FIELDS;

/** Every problem found, as a sentence naming the item or entry; none when the log accounts for every item. */
export function checkScanItemChanges(items: readonly ScanItemLike[], changes: readonly ScanItemChange[], prints: Fingerprints): string[] {
  const problems: string[] = [];
  const now = new Map(items.map((i) => [Number(i.id), i]));
  const known = (id: number) => now.has(id) || String(id) in prints.items;

  // 1. Each entry on its own
  const ids = new Set<string>();
  const lastDay = new Map<number, string>();
  changes.forEach((c, n) => {
    const at = `entry ${n + 1} (${c?.id || "no id"})`;
    if (typeof c?.id !== "string" || !c.id.trim()) problems.push(`${at}: needs an id`);
    else if (ids.has(c.id)) problems.push(`${at}: its id is used twice; an id is never reused (a lab's reviewed mark is kept by it)`);
    else ids.add(c.id);
    if (!Number.isInteger(c.itemId) || c.itemId <= 0) problems.push(`${at}: itemId must be an item's id`);
    if (!realDay(c.date)) problems.push(`${at}: date must be a real day, YYYY-MM-DD`);
    if (!String(c.summary ?? "").trim()) problems.push(`${at}: needs a summary a laboratory can read`);
    else if (/[\u2013\u2014]/.test(c.summary)) problems.push(`${at}: the summary is shown to laboratories; no en or em dashes`);
    const prev = lastDay.get(c.itemId);
    if (prev && realDay(c.date) && c.date < prev) problems.push(`${at}: item ${c.itemId}'s entries must be in date order`);
    if (realDay(c.date)) lastDay.set(c.itemId, c.date);
    const kind = c.kind ?? "changed";
    const b = c.before ? Object.keys(c.before) : null, a = c.after ? Object.keys(c.after) : null;
    if (kind === "added") {
      if (b || a) problems.push(`${at}: an added item has no before or after`);
    } else if (kind === "removed") {
      if (a || !b || FIELDS.some((f) => typeof (c.before as any)[f] !== "string")) problems.push(`${at}: a removed item needs before with every field (${FIELDS.join(", ")}) and no after`);
    } else if (kind === "changed") {
      if (!b && !a) {
        if (!(c.date <= prints.baselineDay)) problems.push(`${at}: a change after ${prints.baselineDay} needs before and after, holding only the fields that changed`);
        if (!known(c.itemId)) problems.push(`${at}: item ${c.itemId} isn't on the checklist`);
        return;
      }
      if (!b || !a || b.length === 0 || b.sort().join() !== a.sort().join()) problems.push(`${at}: before and after must name the same fields`);
      for (const f of [...(b ?? []), ...(a ?? [])]) if (!FIELDS.includes(f)) problems.push(`${at}: ${f} isn't an item field (${FIELDS.join(", ")})`);
      for (const f of b ?? []) {
        const x = (c.before as any)[f], y = (c.after as any)?.[f];
        if (typeof x !== "string" || typeof y !== "string") problems.push(`${at}: ${f} must be text in before and after`);
        else if (x === y) problems.push(`${at}: ${f} reads the same before and after`);
      }
    } else problems.push(`${at}: kind must be "changed", "added" or "removed"`);
  });
  if (problems.length) return problems;

  // 2. Each item, walked back from what it reads now to its fingerprint
  const walked = (c: ScanItemChange) => (c.kind ?? "changed") !== "changed" || !!c.after;
  const all = new Set<number>([...now.keys(), ...Object.keys(prints.items).map(Number), ...changes.map((c) => c.itemId)]);
  for (const id of [...all].sort((x, y) => x - y)) {
    let state: Record<string, unknown> | null = now.has(id) ? { ...now.get(id)! } : null;
    let broken = false;
    for (const c of changes.filter((e) => e.itemId === id && walked(e)).reverse()) {
      const kind = c.kind ?? "changed";
      if (kind === "added") {
        if (!state) { problems.push(`item ${id}: entry ${c.id} says it was added, but it isn't on the checklist at that point`); broken = true; break; }
        state = null;
      } else if (kind === "removed") {
        if (state) { problems.push(`item ${id}: entry ${c.id} says it was removed, but it is on the checklist at that point`); broken = true; break; }
        state = { id, ...c.before };
      } else {
        if (!state) { problems.push(`item ${id}: entry ${c.id} changes an item that isn't on the checklist at that point`); broken = true; break; }
        const off = Object.keys(c.after!).filter((f) => state![f] !== (c.after as any)[f]);
        if (off.length) {
          problems.push(`item ${id}: ${off.map((f) => `${f} reads ${short(state![f])}, not ${short((c.after as any)[f])} as entry ${c.id} says`).join("; ")}. Add an entry for the change since, with before and after`);
          broken = true; break;
        }
        Object.assign(state, c.before);
      }
    }
    if (broken) continue;
    const kept = prints.items[String(id)];
    if (!state && kept) problems.push(`item ${id}: is no longer on the checklist; add a { kind: "removed" } entry with every field it last read in before`);
    else if (state && !kept) problems.push(`item ${id}: is new; add a { kind: "added" } entry for it`);
    else if (state && itemFingerprint(state) !== kept) problems.push(`item ${id}: its text or references changed and shared/veritaScanItemChanges.ts has no entry saying so; add one with the date, a summary, and before and after of the fields that changed`);
  }
  return problems;
}
