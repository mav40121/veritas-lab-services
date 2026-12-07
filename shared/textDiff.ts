// shared/textDiff.ts
//
// The comparison of two versions of a VeritaDC document (B30, 2026-12-07): a redline, paragraph by paragraph, of the plain text read
// from each version (server/policyVersionText.ts). Written here on purpose, no package: Myers' shortest edit script (E. Myers, "An
// O(ND) Difference Algorithm and Its Variations", 1986), first over the paragraphs, then over the words of each paragraph that changed.
//   - A paragraph is one non-empty line of the text; spaces inside it are read as one space.
//   - Paragraphs that are the same in both versions are matched first. Between two matched paragraphs, a removed paragraph and an added
//     one that share at least half their words are read as one paragraph that changed, and get a word-by-word redline; any other is
//     shown whole, as removed or as added.
//   - Within a changed paragraph a word, a single punctuation mark and a run of spaces are each one piece. A different run of spaces is
//     not a change. Where two changes are separated only by a space, they are shown as one removed phrase and one added phrase.
//   - Reading back: the "equal" and "delete" pieces give the earlier version, the "equal" and "insert" pieces the later one (a run of
//     spaces is written as the later version has it). scripts/verify-text-diff.mts holds the cases.
// The work is capped: past MAX_EDITS paragraph edits, or MAX_WORD_EDITS word edits in one paragraph, the answer says so instead of
// running long.

export type DiffOp = "equal" | "delete" | "insert";
export interface DiffRun<T> { op: DiffOp; items: T[] }

/** Paragraph edits allowed in one comparison, and word edits in one paragraph, before the work stops. */
export const MAX_EDITS = 2000;
export const MAX_WORD_EDITS = 2000;

/**
 * Myers' shortest edit script from `a` to `b`: runs of equal, deleted and inserted items, in order, each change given as its deletes
 * then its inserts. Equal runs carry `b`'s items. null when more than `maxD` edits are needed.
 */
export function myersDiff<T>(a: readonly T[], b: readonly T[], eq: (x: T, y: T) => boolean = (x, y) => x === y, maxD = MAX_EDITS): DiffRun<T>[] | null {
  // What both start and end with needs no search.
  let pre = 0;
  while (pre < a.length && pre < b.length && eq(a[pre], b[pre])) pre++;
  let endA = a.length, endB = b.length;
  while (endA > pre && endB > pre && eq(a[endA - 1], b[endB - 1])) { endA--; endB--; }
  const A = a.slice(pre, endA), B = b.slice(pre, endB);
  const N = A.length, M = B.length;
  const steps: Array<{ op: DiffOp; item: T }> = [];

  if (N > 0 || M > 0) {
    if (N === 0 || M === 0) {
      if (N + M > maxD) return null;
      for (const item of A) steps.push({ op: "delete", item });
      for (const item of B) steps.push({ op: "insert", item });
    } else {
      // V[k] = the furthest x on diagonal k (k = x - y). trace[d] keeps V for k in [-d, d] after step d.
      const max = N + M, offset = max + 1;
      const V = new Int32Array(2 * max + 3);
      const trace: Int32Array[] = [];
      let found = -1;
      for (let d = 0; d <= Math.min(max, maxD) && found < 0; d++) {
        for (let k = -d; k <= d; k += 2) {
          let x = k === -d || (k !== d && V[offset + k - 1] < V[offset + k + 1]) ? V[offset + k + 1] : V[offset + k - 1] + 1;
          let y = x - k;
          while (x < N && y < M && eq(A[x], B[y])) { x++; y++; }
          V[offset + k] = x;
          if (x >= N && y >= M) { found = d; break; }
        }
        trace.push(V.slice(offset - d, offset + d + 1));
      }
      if (found < 0) return null;
      // Walk back from the end, step by step.
      const back: Array<{ op: DiffOp; item: T }> = [];
      let x = N, y = M;
      for (let d = found; d > 0; d--) {
        const prev = trace[d - 1];
        const at = (k: number) => prev[k + d - 1];
        const k = x - y;
        const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
        const prevK = down ? k + 1 : k - 1;
        const prevX = at(prevK), prevY = prevX - prevK;
        const startX = down ? prevX : prevX + 1, startY = down ? prevY + 1 : prevY;
        while (x > startX && y > startY) { back.push({ op: "equal", item: B[y - 1] }); x--; y--; }
        if (down) back.push({ op: "insert", item: B[prevY] });
        else back.push({ op: "delete", item: A[prevX] });
        x = prevX; y = prevY;
      }
      while (x > 0 && y > 0) { back.push({ op: "equal", item: B[y - 1] }); x--; y--; }
      steps.push(...back.reverse());
    }
  }

  // Runs, each change as its deletes then its inserts.
  const runs: DiffRun<T>[] = [];
  const push = (op: DiffOp, items: T[]) => {
    if (!items.length) return;
    const last = runs[runs.length - 1];
    if (last && last.op === op) last.items.push(...items);
    else runs.push({ op, items: [...items] });
  };
  push("equal", b.slice(0, pre) as T[]);
  let dels: T[] = [], ins: T[] = [];
  const flush = () => { push("delete", dels); push("insert", ins); dels = []; ins = []; };
  for (const s of steps) {
    if (s.op === "equal") { flush(); push("equal", [s.item]); }
    else if (s.op === "delete") dels.push(s.item);
    else ins.push(s.item);
  }
  flush();
  push("equal", b.slice(endB) as T[]);
  return runs;
}

// ── Words ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const TOKEN = /\s+|[\p{L}\p{N}]+(?:['\u2019][\p{L}\p{N}]+)*|[^\s\p{L}\p{N}]/gu;
const SPACE = /^\s+$/;
const WORD = /[\p{L}\p{N}]/u;

/** A paragraph's pieces: words, single punctuation marks and runs of spaces, in order; joined they give the paragraph back. */
export function tokenize(text: string): string[] {
  return String(text ?? "").match(TOKEN) ?? [];
}
const sameToken = (x: string, y: string) => x === y || (SPACE.test(x) && SPACE.test(y));
/** How many words (not spaces or punctuation) are in these pieces. */
export const wordCount = (pieces: readonly string[]) => pieces.reduce((n, t) => n + (WORD.test(t) ? 1 : 0), 0);

export interface RedlinePart { op: DiffOp; text: string }
export type ParagraphKind = "same" | "changed" | "added" | "deleted";
export interface RedlineParagraph { kind: ParagraphKind; parts: RedlinePart[] }
export interface RedlineCounts {
  /** Places where something was removed, added or both, each counted once. */
  changes: number;
  wordsAdded: number;
  wordsDeleted: number;
  paragraphsChanged: number;
  paragraphsAdded: number;
  paragraphsDeleted: number;
  paragraphsSame: number;
}
export type Redline =
  | { ok: true; paragraphs: RedlineParagraph[]; counts: RedlineCounts }
  | { ok: false; reason: "TOO_DIFFERENT" };

/** The word-by-word redline of one paragraph that changed, or null past the cap. */
export function wordRedline(before: string, after: string, maxD = MAX_WORD_EDITS): RedlinePart[] | null {
  const runs = myersDiff(tokenize(before), tokenize(after), sameToken, maxD);
  if (!runs) return null;
  // A space alone between two replacements joins them: "quick brown" -> "slow red" reads as one phrase each way.
  const merged: DiffRun<string>[] = [];
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    const prevDel = merged[merged.length - 2], prevIns = merged[merged.length - 1];
    const next = runs[i + 1], nextNext = runs[i + 2];
    const replacementBefore = prevDel?.op === "delete" && prevIns?.op === "insert";
    const replacementAfter = next?.op === "delete" && nextNext?.op === "insert";
    if (r.op === "equal" && r.items.every((t) => SPACE.test(t)) && replacementBefore && replacementAfter) {
      prevDel.items.push(...r.items, ...next.items);
      prevIns.items.push(...r.items, ...nextNext.items);
      i += 2;
      continue;
    }
    merged.push({ op: r.op, items: [...r.items] });
  }
  return merged.map((r) => ({ op: r.op, text: r.items.join("") }));
}

// Line and paragraph separators (U+2028, U+2029) end a paragraph too; a no-break space (U+00A0) is a space.
const LINE_BREAK = new RegExp(["\r\n", "\r", "\n", String.fromCharCode(0x2028), String.fromCharCode(0x2029)].join("|"));
const SPACES = new RegExp(`[\\s${String.fromCharCode(0xa0)}]+`, "g");

/** The paragraphs of a text: each non-empty line, its spaces read as one. */
export function paragraphsOf(text: string): string[] {
  return String(text ?? "")
    .split(LINE_BREAK)
    .map((l) => l.replace(SPACES, " ").trim())
    .filter((l) => l.length > 0);
}

/** How much two paragraphs share: twice the words in common over the words in both (0 to 1). */
export function similarity(a: string, b: string): number {
  const wa = tokenize(a.toLowerCase()).filter((t) => WORD.test(t)), wb = tokenize(b.toLowerCase()).filter((t) => WORD.test(t));
  if (!wa.length || !wb.length) return 0;
  const bag = new Map<string, number>();
  for (const w of wa) bag.set(w, (bag.get(w) ?? 0) + 1);
  let common = 0;
  for (const w of wb) { const n = bag.get(w) ?? 0; if (n > 0) { common++; bag.set(w, n - 1); } }
  return (2 * common) / (wa.length + wb.length);
}
export const SIMILAR = 0.5;

/** The redline of two texts, paragraph by paragraph, with its counts. */
export function redline(beforeText: string, afterText: string): Redline {
  const runs = myersDiff(paragraphsOf(beforeText), paragraphsOf(afterText), (x, y) => x === y, MAX_EDITS);
  if (!runs) return { ok: false, reason: "TOO_DIFFERENT" };
  const out: RedlineParagraph[] = [];
  const counts: RedlineCounts = { changes: 0, wordsAdded: 0, wordsDeleted: 0, paragraphsChanged: 0, paragraphsAdded: 0, paragraphsDeleted: 0, paragraphsSame: 0 };
  const added = (p: string) => { out.push({ kind: "added", parts: [{ op: "insert", text: p }] }); counts.paragraphsAdded++; counts.wordsAdded += wordCount(tokenize(p)); };
  const deleted = (p: string) => { out.push({ kind: "deleted", parts: [{ op: "delete", text: p }] }); counts.paragraphsDeleted++; counts.wordsDeleted += wordCount(tokenize(p)); };
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (r.op === "equal") {
      for (const p of r.items) out.push({ kind: "same", parts: [{ op: "equal", text: p }] });
      counts.paragraphsSame += r.items.length;
      continue;
    }
    // One change: the paragraphs removed here and the ones added here.
    const dels = r.op === "delete" ? r.items : [];
    const ins = r.op === "insert" ? r.items : runs[i + 1]?.op === "insert" && r.op === "delete" ? runs[++i].items : [];
    let di = 0, ii = 0;
    while (di < dels.length || ii < ins.length) {
      if (di < dels.length && ii < ins.length && similarity(dels[di], ins[ii]) >= SIMILAR) {
        const parts = wordRedline(dels[di], ins[ii]) ?? [{ op: "delete" as const, text: dels[di] }, { op: "insert" as const, text: ins[ii] }];
        out.push({ kind: "changed", parts });
        counts.paragraphsChanged++;
        for (const p of parts) {
          if (p.op === "insert") counts.wordsAdded += wordCount(tokenize(p.text));
          if (p.op === "delete") counts.wordsDeleted += wordCount(tokenize(p.text));
        }
        // Each delete-and-or-insert inside the paragraph is one place.
        for (let k = 0; k < parts.length; k++) if (parts[k].op !== "equal" && (k === 0 || parts[k - 1].op === "equal")) counts.changes++;
        di++; ii++;
      } else if (di < dels.length && !ins.slice(ii).some((p) => similarity(dels[di], p) >= SIMILAR)) {
        deleted(dels[di]); counts.changes++; di++;
      } else if (ii < ins.length) {
        added(ins[ii]); counts.changes++; ii++;
      } else {
        deleted(dels[di]); counts.changes++; di++;
      }
    }
  }
  return { ok: true, paragraphs: out, counts };
}
