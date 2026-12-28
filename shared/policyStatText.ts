// shared/policyStatText.ts
//
// What a PolicyStat PDF's text (pdftotext -layout) says about itself, for the PolicyStat load (scripts/veritadc-policystat-load.mts).
// Michael 2026-12-28, option 1 after the Claude reading trial on Southern TN - Lawrenceburg: the first load counted every
// date after "Approval Signatures", and each page's footer carries one ("<title>. Retrieved MM/YYYY. Official copy at
// https://<site>.policystat.com/policy/<id>/. ... Page N of M"), so every document's approval count read 1 or 2 high; and it
// titled each document by its file name, which PolicyStat's export cuts off past about 50 characters.

/** A page footer line: PolicyStat prints "Retrieved MM/YYYY", "Official copy at" and "Page N of M" at the foot of every page. */
const FOOTER_LINE = /\bRetrieved\s+\d{1,2}\/\d{4}\b|\bOfficial copy at\b|policystat\.com\/policy\/|\bPage\s+\d+\s+of\s+\d+\b/i;
const DATE = /\b\d{1,2}\/\d{4}\b|\b\d{1,2}\/\d{1,2}\/\d{4}\b/;

export function isPolicyStatFooterLine(line: string): boolean {
  return FOOTER_LINE.test(line);
}

/**
 * Rows in the document's Approval Signatures table: lines after the last "Approval Signatures" heading that carry a date
 * and aren't a page footer. 0 when the document has no such table.
 */
export function policyStatApprovalRows(text: string): number {
  if (!text.includes("Approval Signatures")) return 0;
  const sig = text.split("Approval Signatures").pop() || "";
  return sig.split(/\r?\n|\f/).filter((ln) => DATE.test(ln) && !isPolicyStatFooterLine(ln)).length;
}

const lettersAndDigits = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/**
 * The title PolicyStat prints in its page footer ("<title>. Retrieved MM/YYYY."), but only when the file's own title is the
 * start of it and the printed one is longer: the export cut the file name off. Compared on letters and digits, since the
 * export also changes punctuation in file names. Otherwise null, and the file's title stands. A character the PDF's text
 * can't give (pdftotext writes U+FFFD, as for a registered mark in some fonts) is left out.
 */
export function policyStatPrintedTitle(text: string, fileTitle: string): string | null {
  const want = lettersAndDigits(fileTitle);
  if (!want) return null;
  const flat = text.replace(/\uFFFD/g, " ").replace(/\s+/g, " ");
  let best: string | null = null;
  for (const m of flat.matchAll(/\. Retrieved \d{1,2}\/\d{4}\./g)) {
    const end = m.index ?? 0;
    const pre = flat.slice(Math.max(0, end - 400), end);
    // Word starts, right to left: the last place the file's title begins is where the printed title starts.
    const starts = [0, ...[...pre.matchAll(/\s/g)].map((w) => (w.index ?? 0) + 1)].sort((a, b) => b - a);
    for (const j of starts) {
      if (lettersAndDigits(pre.slice(j)).startsWith(want)) {
        const cand = pre.slice(j).trim();
        if (best === null || cand.length > best.length) best = cand;
        break;
      }
    }
  }
  if (best === null || lettersAndDigits(best).length <= want.length || best.length > 300) return null;
  return best;
}
