// scripts/verify-text-diff.mts
//
// Receipt for the VeritaDC version comparison's own diff (B30, shared/textDiff.ts): Myers' shortest edit script over paragraphs, then
// over the words of a paragraph that changed. Known inputs, expected redlines, PASS or FAIL per case, exit 1 on any failure.
// Run: npx tsx scripts/verify-text-diff.mts
import { myersDiff, redline, wordRedline, paragraphsOf, tokenize, similarity, MAX_EDITS, type RedlinePart } from "../shared/textDiff";

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const show = (parts: RedlinePart[]) => parts.map((p) => (p.op === "equal" ? p.text : p.op === "delete" ? `[-${p.text}-]` : `{+${p.text}+}`)).join("");
const back = (parts: RedlinePart[], side: "before" | "after") => parts.filter((p) => p.op === "equal" || p.op === (side === "before" ? "delete" : "insert")).map((p) => p.text).join("");
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

// 1. The edit script itself.
const ed = (a: string, b: string) => myersDiff(a.split(""), b.split(""))!.map((r) => `${r.op[0]}:${r.items.join("")}`).join(" ");
check("1a. identical: one equal run", ed("ABC", "ABC") === "e:ABC");
check("1b. Myers' own example ABCABBA -> CBABAC takes 5 edits", myersDiff("ABCABBA".split(""), "CBABAC".split(""))!.reduce((n, r) => n + (r.op === "equal" ? 0 : r.items.length), 0) === 5);
check("1c. one insert in the middle", ed("ac", "abc") === "e:a i:b e:c", ed("ac", "abc"));
check("1d. one delete at the end", ed("abc", "ab") === "e:ab d:c", ed("abc", "ab"));
check("1e. a replacement is its deletes then its inserts", ed("axc", "ayc") === "e:a d:x i:y e:c", ed("axc", "ayc"));
check("1f. from nothing, and to nothing", ed("", "ab") === "i:ab" && ed("ab", "") === "d:ab");
check("1g. both empty: no runs", myersDiff([], [])!.length === 0);
check("1h. past the cap: null, not a long run", myersDiff("abcdef".split(""), "uvwxyz".split(""), undefined, 3) === null);
const big = Array.from({ length: 3000 }, (_, i) => `p${i}`);
const bigB = big.map((p, i) => (i % 500 === 250 ? `${p} changed` : p));
const t0 = Date.now();
const bigRuns = myersDiff(big, bigB);
check("1i. 3000 paragraphs with 6 changes: found quickly, 12 edits", !!bigRuns && bigRuns.reduce((n, r) => n + (r.op === "equal" ? 0 : r.items.length), 0) === 12 && Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
check("1j. the cap is 2000 paragraph edits", MAX_EDITS === 2000);

// 2. Words within a paragraph.
const w = (a: string, b: string) => show(wordRedline(a, b)!);
check("2a. a word added", w("Store at room temperature.", "Store at controlled room temperature.") === "Store at {+controlled +}room temperature.", w("Store at room temperature.", "Store at controlled room temperature."));
check("2b. a word removed", w("Mix the tube gently and well.", "Mix the tube well.") === "Mix the tube [-gently and -]well.", w("Mix the tube gently and well.", "Mix the tube well."));
check("2c. a number changed", w("Centrifuge for 10 minutes.", "Centrifuge for 15 minutes.") === "Centrifuge for [-10-]{+15+} minutes.", w("Centrifuge for 10 minutes.", "Centrifuge for 15 minutes."));
check("2d. two neighbouring words replaced read as one phrase", w("the quick brown fox", "the slow red fox") === "the [-quick brown-]{+slow red+} fox", w("the quick brown fox", "the slow red fox"));
check("2e. punctuation is its own piece", w("Label the tube, then mix.", "Label the tube; then mix.") === "Label the tube[-,-]{+;+} then mix.", w("Label the tube, then mix.", "Label the tube; then mix."));
check("2f. a different run of spaces is no change", w("Two  spaces here", "Two spaces here") === "Two spaces here");
check("2g. apostrophes stay inside a word", tokenize("the lab's own").join("|") === "the| |lab's| |own");
const pairs: Array<[string, string]> = [
  ["Reject a specimen that is hemolyzed, clotted or unlabeled.", "Reject any specimen that is clotted, unlabeled or received after 4 hours."],
  ["Notify the provider within 30 minutes.", "Notify the ordering provider within 15 minutes and record the read-back."],
  ["", "A new sentence."],
  ["An old sentence.", ""],
];
check("2h. reading back: equal + removed gives the earlier text, equal + added the later", pairs.every(([a, b]) => {
  const parts = wordRedline(a, b)!;
  return squash(back(parts, "before")) === squash(a) && squash(back(parts, "after")) === squash(b);
}), pairs.map(([a, b]) => show(wordRedline(a, b)!)).join(" || "));

// 3. Paragraphs.
const before = ["1. Purpose", "This procedure covers glucose meter quality control.", "2. Steps", "Run two levels of control each day.", "Record the results in the log.", "3. References"].join("\n");
const after = ["1. Purpose", "This procedure covers glucose meter quality control and calibration.", "2. Steps", "Run two levels of control on each day of patient testing.", "Notify the supervisor of any failure.", "3. References"].join("\n\n");
const r = redline(before, after);
if (!r.ok) throw new Error("expected a redline");
const kinds = r.paragraphs.map((p) => p.kind).join(",");
check("3a. paragraph by paragraph: same, changed, same, changed, removed, added, same", kinds === "same,changed,same,changed,deleted,added,same", kinds);
check("3b. the changed paragraphs carry their words", show(r.paragraphs[1].parts) === "This procedure covers glucose meter quality control{+ and calibration+}." && show(r.paragraphs[3].parts) === "Run two levels of control {+on +}each day{+ of patient testing+}.", `${show(r.paragraphs[1].parts)} || ${show(r.paragraphs[3].parts)}`);
check("3c. the removed and added paragraphs are whole", show(r.paragraphs[4].parts) === "[-Record the results in the log.-]" && show(r.paragraphs[5].parts) === "{+Notify the supervisor of any failure.+}");
// Added: "and calibration" (2), "on" and "of patient testing" (4), the new paragraph (6). Removed: the old paragraph (6).
check("3d. counts: 2 changed, 1 added, 1 removed, 3 same; 12 words added, 6 removed; 5 places",
  r.counts.paragraphsChanged === 2 && r.counts.paragraphsAdded === 1 && r.counts.paragraphsDeleted === 1 && r.counts.paragraphsSame === 3
    && r.counts.wordsAdded === 2 + 4 + 6 && r.counts.wordsDeleted === 6 && r.counts.changes === 1 + 2 + 1 + 1, JSON.stringify(r.counts));
check("3e. blank lines and line endings don't matter", paragraphsOf("a\r\n\r\n  b  c \n\n").join("|") === "a|b c");
const same = redline("One.\nTwo.", "One.\n\nTwo.");
check("3f. the same text with other line breaks: no change", same.ok && same.counts.changes === 0 && same.paragraphs.every((p) => p.kind === "same"));
const moved = redline("Alpha one.\nBeta two.\nGamma three.", "Gamma three.\nAlpha one.\nBeta two.");
check("3g. a paragraph moved reads as removed in one place and added in another", moved.ok && moved.counts.paragraphsAdded === 1 && moved.counts.paragraphsDeleted === 1 && moved.counts.paragraphsChanged === 0, JSON.stringify(moved.ok && moved.counts));
check("3h. a heading rewritten entirely is removed and added, not a changed paragraph", similarity("Purpose", "Scope") === 0 && (() => { const x = redline("Purpose", "Scope"); return x.ok && x.paragraphs.map((p) => p.kind).join() === "deleted,added"; })());
const huge = redline(Array.from({ length: 2500 }, (_, i) => `old ${i}`).join("\n"), Array.from({ length: 2500 }, (_, i) => `new ${i} ${i}`).join("\n"));
check("3i. two texts with nothing in common past the cap: says so", !huge.ok && huge.reason === "TOO_DIFFERENT");

console.log(failures ? `${failures} FAIL` : "ALL PASS");
process.exit(failures ? 1 : 0);
