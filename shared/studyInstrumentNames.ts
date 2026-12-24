// shared/studyInstrumentNames.ts
//
// A VeritaCheck study's analyzer columns (2026-12-23, Lifepoint: two "Abbott Alinity c" analyzers on one map, no nicknames).
// The data entry grid keys every value by its column's name (dataPoints[].instrumentValues[name]), and the saved study keeps
// that shape (studies.instruments, studies.data_points). The picker named a column by its nickname or its model only, so two
// analyzers of one model with no nickname got the same name: one key, so a value typed in either column was recorded for both,
// and the study was graded as if both analyzers gave the same results.
//
// The rule, used by the page and checked again by the server on every save:
//   - a picked analyzer's column says which analyzer it is: "nickname (model, S/N serial)" when it has a nickname, else
//     "model (S/N serial)", else the model, and if that is still taken, the model with its map's name, then "#2", "#3"...
//     (coordinator 2026-12-23, M6: the nickname form was "nickname, model", which in any list joined with commas read as two
//     analyzers; a name saved in that form is shown "nickname (model)" by readableInstrumentName and is never rewritten);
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
  if (nick) return `${nick} (${model}${sn ? `, S/N ${sn}` : ""})`;
  if (sn) return `${model} (S/N ${sn})`;
  return model;
}

/** Where the first ", " outside parentheses starts, or -1. */
function topLevelComma(s: string): number {
  let depth = 0;
  for (let i = 0; i < s.length - 1; i++) {
    const c = s[i];
    if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (c === "," && s[i + 1] === " " && depth === 0) return i;
  }
  return -1;
}

/** A name saved in the older "nickname, model" form, split; null for any other name. The nickname is 20 characters or fewer,
 * the rule the PDF used to read it by. */
function olderNicknameForm(name: string): { nickname: string; model: string } | null {
  const s = String(name ?? "").trim();
  const i = topLevelComma(s);
  if (i <= 0) return null;
  const nickname = s.slice(0, i).trim(), model = s.slice(i + 2).trim();
  return nickname && model && nickname.length <= 20 ? { nickname, model } : null;
}

/** An analyzer's name as a list or a heading shows it: "nickname (model)" for a name saved in the older "nickname, model" form,
 * so it never reads as two analyzers; any other name as it is. */
export function readableInstrumentName(name: string): string {
  const old = olderNicknameForm(name);
  return old ? `${old.nickname} (${old.model})` : String(name ?? "").trim();
}

/** The short form a chart legend or a narrative names an analyzer by: an older "nickname, model" name's nickname; any other
 * name (a model, "model (S/N ...)", "nickname (model, S/N ...)") as it is. */
export function shortInstrumentName(name: string): string {
  const old = olderNicknameForm(name);
  return old ? old.nickname : String(name ?? "").trim();
}

/** Several analyzers on one line: each readable, separated by "; " so a name holding a comma never reads as two. */
export function instrumentListText(names: readonly string[]): string {
  return names.map((n) => readableInstrumentName(n)).filter(Boolean).join("; ");
}

/** A saved study's analyzers on one line: its instruments list when it has one, else its instrument field exactly as saved
 * (that field can hold several names joined by ", ", so it is never read as one "nickname, model" name). */
export function studyInstrumentsText(study: { instruments?: unknown; instrument?: unknown }): string {
  let list: unknown = study?.instruments;
  if (typeof list === "string") { try { list = JSON.parse(list || "[]"); } catch { list = []; } }
  const names = Array.isArray(list) ? list.map((n) => String(n ?? "")).filter((n) => n.trim()) : [];
  return names.length ? instrumentListText(names) : String(study?.instrument ?? "").trim();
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

// ── Saved before the fix: columns that shared one set of values (Michael 2026-12-23, M7 = option 1) ─────────────────────────
// A study saved before 2026-12-23 with two analyzer columns of one name kept ONE value key for both, so every analyzer of that
// model reads the one set of results. Worked out when read and never stored: verdicts, signatures and values stay as saved.
// The test is the one GET /api/admin/veritacheck/duplicate-instrument-names counts as sharedKey: a repeated column name that is
// a single key in the first data point holding analyzer values. A repeated name whose values were kept apart (the shape of the
// 7 lab 2 studies) doesn't qualify.
export const SHARED_VALUES_NOTE = "Saved before 12/23/2026: these columns hold the first analyzer's results for every analyzer of this model. Re-enter the study to judge each analyzer.";

export function sharedValueColumns(instruments: unknown, dataPoints: unknown): boolean {
  let names: unknown = instruments;
  if (typeof names === "string") { try { names = JSON.parse(names || "[]"); } catch { return false; } }
  if (!Array.isArray(names)) return false;
  const dup = duplicateColumnName(names);
  if (!dup) return false;
  let dp: unknown = dataPoints;
  if (typeof dp === "string") { try { dp = JSON.parse(dp || "[]"); } catch { return false; } }
  const first = Array.isArray(dp) ? dp.find((x: any) => x && typeof x === "object" && x.instrumentValues) as any : null;
  if (!first) return false;
  return Object.keys(first.instrumentValues).filter((k) => k.trim().toLowerCase() === dup.trim().toLowerCase()).length === 1;
}
