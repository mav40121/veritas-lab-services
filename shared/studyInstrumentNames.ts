// shared/studyInstrumentNames.ts
//
// A VeritaCheck study's analyzer columns (2026-12-23, Lifepoint: two "Abbott Alinity c" analyzers on one map, no nicknames).
// The data entry grid keys every value by its column's name (dataPoints[].instrumentValues[name]), and the saved study keeps
// that shape (studies.instruments, studies.data_points). The picker named a column by its nickname or its model only, so two
// analyzers of one model with no nickname got the same name: one key, so a value typed in either column was recorded for both,
// and the study was graded as if both analyzers gave the same results.
//
// The rule, used by the page and checked again by the server on every save:
//   - a picked analyzer's column says which analyzer it is: "nickname, model" when it has a nickname (the form the PDF's
//     abbreviateInstrumentName reads), else "model (S/N serial)", else the model, and if that is still taken, the model with
//     its map's name, then "#2", "#3"...;
//   - no two columns of a study share a name, compared without case or surrounding spaces (two keys that differ only there
//     would print as the same analyzer).

export interface AnalyzerForName {
  instrument_name: string;
  nickname?: string | null;
  serial_number?: string | null;
  map_name?: string | null;
}

const norm = (s: string): string => String(s ?? "").trim().toLowerCase();

/** The name a column would show for an analyzer, before checking it against the other columns. */
export function analyzerBaseName(inst: AnalyzerForName): string {
  const model = String(inst.instrument_name ?? "").trim();
  const nick = String(inst.nickname ?? "").trim();
  const sn = String(inst.serial_number ?? "").trim();
  if (nick) return `${nick}, ${model}`;
  if (sn) return `${model} (S/N ${sn})`;
  return model;
}

/** Whether `name` is already one of `taken` (case and surrounding spaces aside). */
export function nameTaken(name: string, taken: readonly string[]): boolean {
  const n = norm(name);
  return taken.some((t) => norm(t) === n);
}

/** `base` made unique against `taken`: as it is, else with the map's name, else "#2", "#3"... */
export function uniqueColumnName(base: string, taken: readonly string[], mapName?: string | null): string {
  const b = String(base ?? "").trim() || "Instrument";
  if (!nameTaken(b, taken)) return b;
  const m = String(mapName ?? "").trim();
  if (m) {
    const withMap = `${b} (${m})`;
    if (!nameTaken(withMap, taken)) return withMap;
  }
  for (let i = 2; i < 1000; i++) {
    const c = `${b} #${i}`;
    if (!nameTaken(c, taken)) return c;
  }
  return `${b} #${Date.now()}`;
}

/** The column name for an analyzer picked into a study whose other columns are `otherNames`. */
export function analyzerColumnName(inst: AnalyzerForName, otherNames: readonly string[]): string {
  return uniqueColumnName(analyzerBaseName(inst), otherNames, inst.map_name);
}

/** The first name that appears twice in a study's columns (case and surrounding spaces aside), or null. */
export function duplicateColumnName(names: readonly unknown[]): string | null {
  const seen = new Set<string>();
  for (const raw of names) {
    const n = norm(String(raw ?? ""));
    if (!n) continue;
    if (seen.has(n)) return String(raw).trim();
    seen.add(n);
  }
  return null;
}

/**
 * A saved study's columns read back for editing. Names it was saved with are kept, except a repeat of an earlier column's
 * name, which gets a unique one with no values: its values were never recorded separately (they are the earlier column's).
 */
export function columnsForEdit(names: readonly string[]): { names: string[]; renamed: Array<{ from: string; to: string }> } {
  const out: string[] = [];
  const renamed: Array<{ from: string; to: string }> = [];
  for (const raw of names) {
    const name = String(raw ?? "");
    if (nameTaken(name, out)) {
      const to = uniqueColumnName(name, [...out, ...names.filter((n) => n !== raw)]);
      renamed.push({ from: name, to });
      out.push(to);
    } else out.push(name);
  }
  return { names: out, renamed };
}

/** Why a save's instrument list is refused, or null. The server checks this on every study save. */
export function instrumentNamesProblem(instruments: unknown): string | null {
  let list: unknown = instruments;
  if (typeof list === "string") {
    try { list = JSON.parse(list || "[]"); } catch { return null; }
  }
  if (!Array.isArray(list)) return null;
  const dup = duplicateColumnName(list);
  return dup ? `Two instruments in this study are both named "${dup}". Each instrument needs its own name, so its results are kept apart.` : null;
}
