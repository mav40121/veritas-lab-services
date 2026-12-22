// shared/veritamapCondition.ts
//
// Collection condition for a VeritaMap reference-range band (Michael 2026-12-22, Q115 = 1; Heywood's Chemistry Supervisor:
// "I entered in the morning Cortisol ranges but is there a way to get morning and afternoon cortisol bands?", and the
// female hormone tests, whose ranges differ by menstrual phase and after menopause). It is the fourth part of a band, with
// age, sex and specimen type, so one analyte can hold AM and PM cortisol, or follicular, midcycle, luteal and
// postmenopausal FSH, for the same adults. '' means no condition, which is what every band meant before this existed.
// The lab names its own conditions; the list below is only a suggestion, exactly as with specimen types.

export const NO_CONDITION = "";
export const CONDITION_MAX_LENGTH = 60;
export const CONDITION_SUGGESTIONS = [
  "AM", "PM", "Follicular phase", "Midcycle", "Luteal phase", "Postmenopausal",
  "Pregnancy, 1st trimester", "Pregnancy, 2nd trimester", "Pregnancy, 3rd trimester",
] as const;

// Trim, collapse inner spaces, and refuse anything too long or not text. Never guesses: a reference range filed under the
// wrong condition is a clinical error, so an unreadable value is an error, not a default.
export function normalizeCondition(v: unknown): { condition: string } | { error: string } {
  if (v === undefined || v === null) return { condition: NO_CONDITION };
  if (typeof v !== "string") return { error: "condition_label must be text" };
  const s = v.replace(/\s+/g, " ").trim();
  if (s.length > CONDITION_MAX_LENGTH) return { error: `condition_label must be ${CONDITION_MAX_LENGTH} characters or fewer` };
  if (/^(none|no condition)$/i.test(s)) return { condition: NO_CONDITION };
  return { condition: s };
}

/** The condition as shown on screen and in the export: blank when there is none. */
export function conditionLabel(c: string | null | undefined): string {
  return c ? c : "";
}
