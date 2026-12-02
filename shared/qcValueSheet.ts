// shared/qcValueSheet.ts
//
// VeritaQC: which manufacturer value sheet a control lot's numbers came from, and the lab's own correction of those numbers (QCVS,
// owner decision 2026-12-02, option 1; server/qcLotValueSheet.ts). A maker can revise the assigned values for the same lot (a March
// sheet, then a June revision with wider ranges); the lot now says which sheet it holds, and the lab corrects it in place.
// The words the screens and the monthly review PDF share live here.

/** The value sheet as printed on the insert, e.g. "NOVA-ONE REV 06.24.2026" or "Bio-Rad insert, revised 2026-03". */
export const VALUE_SHEET_MAX = 200;
/** A correction's reason. */
export const CORRECTION_REASON_MAX = 500;

/** The field's label on the add lot, new lot and correction forms, so a tech copies it from the insert in the box. */
export const VALUE_SHEET_LABEL = "Value sheet: the revision or date printed on the insert";

/** One sentence on the correction screen: what a correction changes and what it leaves. */
export const CORRECTION_EFFECT =
  "Runs entered after this correction are judged on the new values; runs already stored keep their flags and verdicts.";

/** "Value sheet: <text>", or "Value sheet: not recorded" for a lot saved before (or with none). */
export function valueSheetLine(source: string | null | undefined): string {
  const s = String(source ?? "").trim();
  return `Value sheet: ${s || "not recorded"}`;
}

/** The value sheet typed on a form: trimmed, or null when blank. */
export function cleanValueSheet(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s ? s : null;
}

export interface MfrValues {
  mfr_mean: number | null;
  mfr_sd: number | null;
  mfr_sd_interval: number | null;
  mfr_range_low: number | null;
  mfr_range_high: number | null;
  mfr_value_source: string | null;
}

const num = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
const shown = (v: number | null) => (v === null ? "none" : String(v));
const range = (lo: number | null, hi: number | null) => (lo === null && hi === null ? "none" : `${lo === null ? "-" : lo} to ${hi === null ? "-" : hi}`);

/** What a correction changed, in words, one item per field that changed ("SD 2.5, now 3"). Nothing when nothing changed. */
export function correctionChanges(before: MfrValues, after: MfrValues): string[] {
  const out: string[] = [];
  if (num(before.mfr_mean) !== num(after.mfr_mean)) out.push(`Mean ${shown(num(before.mfr_mean))}, now ${shown(num(after.mfr_mean))}`);
  if (num(before.mfr_sd) !== num(after.mfr_sd)) out.push(`SD ${shown(num(before.mfr_sd))}, now ${shown(num(after.mfr_sd))}`);
  if (num(before.mfr_sd_interval) !== num(after.mfr_sd_interval)) out.push(`SD interval +/-${shown(num(before.mfr_sd_interval))}, now +/-${shown(num(after.mfr_sd_interval))}`);
  const rb = range(num(before.mfr_range_low), num(before.mfr_range_high)), ra = range(num(after.mfr_range_low), num(after.mfr_range_high));
  if (rb !== ra) out.push(`Range ${rb}, now ${ra}`);
  const sb = cleanValueSheet(before.mfr_value_source), sa = cleanValueSheet(after.mfr_value_source);
  if (sb !== sa) out.push(`Value sheet ${sb ?? "not recorded"}, now ${sa ?? "not recorded"}`);
  return out;
}
