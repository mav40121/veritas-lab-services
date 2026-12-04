// tests/integration/ecfrFixture.ts
//
// B25: a fake fetch that answers the three eCFR Versioner calls (server/ecfrCliaFetch.ts) from the responses saved in
// tests/fixtures/ecfr (captured once on 2026-12-03 by scripts/capture-ecfr-clia-fixtures.mts; eCFR current as of 2026-12-02),
// and helpers that edit the saved Subpart I XML to make a changed eCFR. Nothing here touches the network. Not a test by itself.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FetchLike } from "../../server/ecfrCliaFetch";

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "ecfr");
export const SAVED = {
  titles: fs.readFileSync(path.join(DIR, "titles.json"), "utf8"),
  versions: fs.readFileSync(path.join(DIR, "versions-title-42-part-493-subpart-I.json"), "utf8"),
  xml: fs.readFileSync(path.join(DIR, "full-title-42-part-493-subpart-I.xml"), "utf8"),
};
export const SAVED_AS_OF = "2026-12-02";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A criteria-table row: the analyte cell, then the criterion cell (the last row of a table carries a bottom-border class too).
const CELL = `<TD class="[^"]*">`;
const rowRe = (analyte: string) => new RegExp(`(${CELL}${esc(analyte)}</TD>\\s*${CELL})([\\s\\S]*?)(</TD>)`);

/** The saved XML with one analyte's criterion text replaced (plain text; "±" is written as the eCFR's &#xB1;). */
export function withCriterion(xml: string, analyte: string, text: string): string {
  const re = rowRe(analyte);
  if (!re.test(xml)) throw new Error(`no row for ${analyte} in the saved XML`);
  return xml.replace(re, (_m, a, _b, c) => `${a}${text.replace(/±/g, "&#xB1;")}${c}`);
}
/** The saved XML with one analyte's row removed from its criteria table. */
export function withoutRow(xml: string, analyte: string): string {
  const re = new RegExp(`<TR>\\s*${CELL}${esc(analyte)}</TD>\\s*${CELL}[\\s\\S]*?</TD>\\s*</TR>\\s*`);
  if (!re.test(xml)) throw new Error(`no row for ${analyte} in the saved XML`);
  return xml.replace(re, "");
}
/** The saved XML with a new row added after one analyte's row. */
export function withRowAfter(xml: string, after: string, analyte: string, text: string): string {
  const re = new RegExp(`(<TR>\\s*${CELL}${esc(after)}</TD>\\s*${CELL}[\\s\\S]*?</TD>\\s*</TR>)`);
  if (!re.test(xml)) throw new Error(`no row for ${after} in the saved XML`);
  return xml.replace(re, `$1\n<TR>\n<TD class="left border-right-single">${analyte}</TD>\n<TD class="left">${text.replace(/±/g, "&#xB1;")}</TD>\n</TR>`);
}

/** A fake fetch serving the saved answers (or an edited XML, or a failure). calls lists every URL asked for. */
export function fixtureFetch(opts: { xml?: string; failWith?: number } = {}): FetchLike & { calls: string[] } {
  const calls: string[] = [];
  const f = (async (url: string) => {
    calls.push(url);
    if (!url.startsWith("https://www.ecfr.gov/api/versioner/v1/")) throw new Error(`unexpected URL ${url}`);
    if (opts.failWith) return { ok: false, status: opts.failWith, text: async () => '{"message":"Title 42 currently unavailable"}' };
    const body = url.includes("/titles.json") ? SAVED.titles : url.includes("/versions/") ? SAVED.versions : url.includes("/full/") ? (opts.xml ?? SAVED.xml) : null;
    if (body == null) return { ok: false, status: 404, text: async () => "{}" };
    return { ok: true, status: 200, text: async () => body };
  }) as FetchLike & { calls: string[] };
  f.calls = calls;
  return f;
}
