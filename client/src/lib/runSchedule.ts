// client/src/lib/runSchedule.ts
//
// B14f part 1: a day-by-day run schedule for each VeritaCheck study whose design spreads over days or runs. Every count here is
// one the product already gives: the Run Study minimums come from studyMinimums.ts (minFilledFor, filledUnitFor) and the per-level
// checks the study form runs before Run Study; the recommended counts are the Instrument Verification package's "Recommended:"
// sizes (client/src/pages/VeritaCheckVerificationPage.tsx) or, for a study type the package doesn't carry, the study form's own
// help or warning for that type. Each source's words are kept here verbatim (SOURCES), shown beside the schedule and printed on
// it; scripts/verify-run-schedules.mts fails if those words stop appearing where they are quoted from. Where a source gives a
// range ("5-7 levels"), the schedule starts at its low end and warns only below it. No CLSI text is quoted and no document is
// named here.
//
// The laboratory changes days and runs (and levels and counts); the schedule recalculates. A count below the product's
// recommendation gives an amber warning; below what Run Study accepts, a red one. Nothing is stored: the screen
// (components/RunSchedulePanel.tsx) and the PDF (server/runSchedulePdf.ts) both build the schedule here from the same inputs.

import { minFilledFor, filledUnitFor, countOf } from "./studyMinimums";

export const SCHEDULE_KEYS = [
  "precision_simple", "precision_advanced", "accuracy_bias", "linearity", "reportable_range",
  "sensitivity_establishment", "sensitivity_verification", "ref_interval", "method_comparison", "qualitative_agreement",
  "lot_to_lot", "multi_analyte_coag", "qc_range",
] as const;
export type ScheduleKey = typeof SCHEDULE_KEYS[number];
export const isScheduleKey = (k: unknown): k is ScheduleKey => typeof k === "string" && (SCHEDULE_KEYS as readonly string[]).includes(k);

/** Where a recommended count comes from, in the product's own words. */
export interface ScheduleSource { where: string; text: string }
export const SOURCES = {
  pkgPrecision: { where: "Instrument Verification package, Precision", text: "5 days x 5 replicates at two or more concentrations" },
  pkgMethodComparison: { where: "Instrument Verification package, Method Comparison", text: "About 40 paired patient specimens spanning the measuring range; the laboratory director or designee decides" },
  pkgReferenceRange: { where: "Instrument Verification package, Reference Range", text: "20 reference subjects (adoption); 120 subjects (de novo establishment)" },
  pkgReportableRange: { where: "Instrument Verification package, Reportable Range", text: "5-7 levels spanning low to high" },
  formAccuracyBias: { where: "Study form, Accuracy / Bias help", text: "at 2-3 levels, 5 replicates per level minimum" },
  formLinearity: { where: "Study form, Linearity help", text: "run 3-5 levels across the reportable range with at least 2-3 replicates per level" },
  formReportableRange: { where: "Study form, Reportable Range help", text: "at 2-5 levels with at least 2 replicates per level" },
  formSensitivity: { where: "Study form, Sensitivity help", text: "~60 blank and ~60 low-level replicates across multiple reagent lots and days" },
  formLotToLot: { where: "Study form, Reagent Lot Verification", text: "Minimum 20 specimens recommended" },
  formMultiAnalyte: { where: "Study form, Multi-Analyte Lot Comparison sample type", text: "Random Patients (20+)" },
  formQcRange: { where: "Study form, QC Lot Verification", text: "Minimum 10 runs recommended per level" },
} as const satisfies Record<string, ScheduleSource>;
export type SourceKey = keyof typeof SOURCES;

/** The study form's own check before Run Study, per level (VeritaCheckPage.tsx; levels and samples come from studyMinimums.ts).
 *  scripts/verify-run-schedules.mts finds each one in the form. */
export const RUN_STUDY_PER_LEVEL = {
  precision: { n: 3 },
  accuracy_bias: { n: 5 },
  linearity: { n: 2 },
  reportable_range: { n: 2 },
  qc_range: { n: 3 },
  sensitivity_blank: { n: 5 },
  sensitivity_low: { n: 5 },
} as const;

// Input limits: the precision form's Advanced fields (Days 1 to 20, Runs / Day 1 to 3, Replicates / Run 1 to 5), the Simple
// form's largest Replicates per level (40), the form's level pickers (precision 3, accuracy/bias 4, the rest MAX_LEVELS 40). The
// totals have no limit on the form; 500 only keeps a typed number from building an unreadable table.
export const DAYS_MAX = 20;
export const RUNS_MAX = 3;
export const TOTAL_MAX = 500;
const ROWS_MAX = 1000;

type Design = "balanced" | "spread_levels" | "spread_samples";
interface CountRule { recommended: number; source: SourceKey | null; runStudy?: number; runStudyText?: string }
interface ScheduleSpec {
  key: ScheduleKey;
  studyType: string;
  title: string;
  design: Design;
  /** Days the product's design names: the schedule starts there and warns below. Omitted: the product names none; 1 day. */
  days?: { recommended: number; source: SourceKey; words: string };
  levels?: CountRule & { max: number; fixedNames?: string[] };
  /** balanced: replicates per run (qc_range keeps it at 1, one result per level a run). */
  perRun?: { recommended: number; max: number; fixed?: boolean };
  /** Replicates per level in all (balanced: days x runs x per run; spread_levels: typed). */
  perLevel?: CountRule | Record<string, CountRule>;
  /** spread_samples: samples or specimens in all. */
  samples?: CountRule;
  note: string;
}

const PER_LEVEL = (k: keyof typeof RUN_STUDY_PER_LEVEL) => ({ runStudy: RUN_STUDY_PER_LEVEL[k].n, runStudyText: `Run Study needs ${RUN_STUDY_PER_LEVEL[k].n} for each level` });
const PRECISION_NOTE_SIMPLE = "Simple mode keeps a level's replicates in one list, not by day and run; enter each level's replicates in the order they were run.";
const PRECISION_NOTE_ADVANCED = "On the form's Advanced mode, set Days, Runs / Day and Replicates / Run to match this schedule and enter each run in its own cells.";

const SPECS: Record<ScheduleKey, ScheduleSpec> = {
  precision_simple: {
    key: "precision_simple", studyType: "precision", title: "Precision Verification, Simple mode", design: "balanced",
    days: { recommended: 5, source: "pkgPrecision", words: "5 days" },
    levels: { recommended: 2, source: "pkgPrecision", runStudy: minFilledFor("precision", 1), max: 3 },
    perRun: { recommended: 5, max: 40 },
    perLevel: { recommended: 25, source: "pkgPrecision", ...PER_LEVEL("precision") },
    note: PRECISION_NOTE_SIMPLE,
  },
  precision_advanced: {
    key: "precision_advanced", studyType: "precision", title: "Precision Verification, Advanced mode", design: "balanced",
    days: { recommended: 5, source: "pkgPrecision", words: "5 days" },
    levels: { recommended: 2, source: "pkgPrecision", runStudy: minFilledFor("precision", 1), max: 3 },
    perRun: { recommended: 5, max: 5 },
    perLevel: { recommended: 25, source: "pkgPrecision", ...PER_LEVEL("precision") },
    note: PRECISION_NOTE_ADVANCED,
  },
  accuracy_bias: {
    key: "accuracy_bias", studyType: "accuracy_bias", title: "Accuracy / Bias", design: "spread_levels",
    levels: { recommended: 2, source: "formAccuracyBias", runStudy: minFilledFor("accuracy_bias"), max: 4 },
    perLevel: { recommended: 5, source: "formAccuracyBias", ...PER_LEVEL("accuracy_bias") },
    note: "Each level is a material with an assigned value; run its replicates as shown.",
  },
  linearity: {
    key: "linearity", studyType: "linearity", title: "Linearity", design: "spread_levels",
    levels: { recommended: 3, source: "formLinearity", runStudy: minFilledFor("linearity"), max: 40 },
    perLevel: { recommended: 2, source: "formLinearity", ...PER_LEVEL("linearity") },
    note: "Each level is a material with an assigned value across the range; run its replicates as shown.",
  },
  reportable_range: {
    key: "reportable_range", studyType: "reportable_range", title: "Reportable Range / AMR Verification", design: "spread_levels",
    levels: { recommended: 5, source: "pkgReportableRange", runStudy: minFilledFor("reportable_range"), max: 40 },
    perLevel: { recommended: 2, source: "formReportableRange", ...PER_LEVEL("reportable_range") },
    note: "Each level is a material with an assigned value across the claimed range; run its replicates as shown.",
  },
  sensitivity_establishment: {
    key: "sensitivity_establishment", studyType: "sensitivity", title: "Sensitivity (LoB, LoD and LoQ), Establishment mode", design: "spread_levels",
    // "multiple ... days": the fewest days that are more than one.
    days: { recommended: 2, source: "formSensitivity", words: "multiple days" },
    levels: { recommended: 2, source: null, max: 2, fixedNames: ["Blank", "Low level"] },
    perLevel: {
      Blank: { recommended: 60, source: "formSensitivity", runStudy: RUN_STUDY_PER_LEVEL.sensitivity_blank.n, runStudyText: "Run Study needs 5 blank replicates" },
      "Low level": { recommended: 60, source: "formSensitivity", runStudy: RUN_STUDY_PER_LEVEL.sensitivity_low.n, runStudyText: "Run Study needs 5 low-level replicates" },
    },
    note: "Blank: blank samples. Low level: low-level samples for the LoD. The form takes each line's reagent lot (value,lot), and the help asks for more than one lot. LoQ levels are optional on the form and give no count; add them as the laboratory decides.",
  },
  sensitivity_verification: {
    key: "sensitivity_verification", studyType: "sensitivity", title: "Sensitivity (LoB, LoD and LoQ), Verification mode", design: "spread_levels",
    levels: { recommended: 2, source: null, max: 2, fixedNames: ["Blank", "Low level"] },
    perLevel: {
      Blank: { recommended: minFilledFor("sensitivity"), source: null, runStudy: RUN_STUDY_PER_LEVEL.sensitivity_blank.n, runStudyText: "Run Study needs 5 blank replicates" },
      "Low level": { recommended: RUN_STUDY_PER_LEVEL.sensitivity_low.n, source: null, runStudy: RUN_STUDY_PER_LEVEL.sensitivity_low.n, runStudyText: "Run Study needs 5 low-level replicates" },
    },
    note: "The product gives no larger count for verification than Run Study's 5 blank and 5 low-level replicates; the schedule starts there. LoQ levels are optional on the form and give no count.",
  },
  ref_interval: {
    key: "ref_interval", studyType: "ref_interval", title: "Reference Range Verification", design: "spread_samples",
    samples: { recommended: 20, source: "pkgReferenceRange", runStudy: minFilledFor("ref_interval"), runStudyText: `Run Study needs ${minFilledFor("ref_interval")}` },
    note: "Each specimen is run once. The schedule uses the package's count for adopting a range; it doesn't schedule de novo establishment.",
  },
  method_comparison: {
    key: "method_comparison", studyType: "method_comparison", title: "Correlation / Method Comparison", design: "spread_samples",
    samples: { recommended: 40, source: "pkgMethodComparison", runStudy: minFilledFor("method_comparison"), runStudyText: `Run Study needs ${minFilledFor("method_comparison")}` },
    note: "Each sample is run on every analyzer or method being compared.",
  },
  qualitative_agreement: {
    key: "qualitative_agreement", studyType: "method_comparison", title: "Correlation / Method Comparison, qualitative or semi-quantitative agreement", design: "spread_samples",
    samples: { recommended: 40, source: "pkgMethodComparison", runStudy: minFilledFor("method_comparison"), runStudyText: `Run Study needs ${minFilledFor("method_comparison")}` },
    note: "Each sample is run on every method being compared. The package gives one size for this study type; it names no separate count for a qualitative or semi-quantitative test.",
  },
  lot_to_lot: {
    key: "lot_to_lot", studyType: "lot_to_lot", title: "Reagent Lot Verification", design: "spread_samples",
    samples: { recommended: 20, source: "formLotToLot", runStudy: minFilledFor("lot_to_lot"), runStudyText: `Run Study needs ${minFilledFor("lot_to_lot")} specimen pairs` },
    note: "Each specimen is run on the current lot and on the new lot.",
  },
  multi_analyte_coag: {
    key: "multi_analyte_coag", studyType: "multi_analyte_coag", title: "Multi-Analyte Lot Comparison, Coag", design: "spread_samples",
    samples: { recommended: 20, source: "formMultiAnalyte", runStudy: minFilledFor("multi_analyte_coag"), runStudyText: `Run Study needs ${minFilledFor("multi_analyte_coag")} specimen pairs` },
    note: "Each specimen is run on the old and new lots for each test compared.",
  },
  qc_range: {
    key: "qc_range", studyType: "qc_range", title: "QC Lot Verification", design: "balanced",
    levels: { recommended: minFilledFor("qc_range"), source: null, runStudy: minFilledFor("qc_range"), max: 40 },
    perRun: { recommended: 1, max: 1, fixed: true },
    perLevel: { recommended: 10, source: "formQcRange", ...PER_LEVEL("qc_range") },
    note: "Each run records one result for each level of the new QC lot, so the runs above are the runs per level.",
  },
};

export const DEVIATION_NOTE = "A study run below a recommendation can be recorded on the study as a protocol deviation.";

/** The schedule for what the study form has chosen, or null when the type has none (carryover loads its own sequence). */
export function scheduleKeyFor(studyType: string, opts: { precisionMode?: string; assayType?: string; sensMode?: string } = {}): ScheduleKey | null {
  switch (studyType) {
    case "precision": return opts.precisionMode === "advanced" ? "precision_advanced" : "precision_simple";
    case "sensitivity": return opts.sensMode === "verification" ? "sensitivity_verification" : "sensitivity_establishment";
    case "method_comparison": return opts.assayType && opts.assayType !== "quantitative" ? "qualitative_agreement" : "method_comparison";
    case "accuracy_bias": case "linearity": case "reportable_range": case "ref_interval": case "lot_to_lot": case "multi_analyte_coag": case "qc_range":
      return studyType;
    default: return null;
  }
}

export interface ScheduleInput { days: number; runsPerDay: number; levels: number; perRun: number; total: number }
export type ScheduleField = keyof ScheduleInput;

/** One line of the design: what the schedule uses, where it starts, what the product recommends (null: the product names no
 *  number, so the schedule starts at 1) and what Run Study needs. `computed` lines are worked out from the others, not typed. */
export interface ScheduleFieldView {
  field: ScheduleField; label: string; value: number; min: number; max: number; start: number;
  recommended: number | null; runStudy: number | null; computed?: boolean;
}
export interface ScheduleRow { day: number; run: number; item: string; count: number }
export interface ScheduleWarning { severity: "run_study" | "recommended" | "note"; field: ScheduleField | null; text: string }
export interface RunSchedule {
  key: ScheduleKey;
  studyType: string;
  title: string;
  design: Design;
  input: ScheduleInput;
  fields: ScheduleFieldView[];
  levelNames: string[];
  /** Per level in all (leveled designs), or samples in all. */
  perLevelTotals: Record<string, number>;
  sampleTotal: number | null;
  countNoun: string;
  rows: ScheduleRow[];
  /** More rows than a printout can carry; rows is empty. */
  tooLarge: boolean;
  warnings: ScheduleWarning[];
  summary: string;
  notes: string[];
  sources: ScheduleSource[];
}

const clampInt = (v: unknown, lo: number, hi: number, dflt: number) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) && v !== null && v !== "" ? Math.min(hi, Math.max(lo, n)) : dflt;
};
const perLevelRule = (spec: ScheduleSpec, name: string): CountRule | null => {
  const p = spec.perLevel as any;
  if (!p) return null;
  return "recommended" in p ? (p as CountRule) : ((p as Record<string, CountRule>)[name] ?? null);
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "Low level" inside a sentence. */
const inline = (name: string) => name.toLowerCase().replace("low level", "low-level");

/** The schedule the product recommends for this key, before the laboratory changes anything. */
export function recommendedInput(key: ScheduleKey): ScheduleInput {
  const spec = SPECS[key];
  const perRun = spec.perRun?.recommended ?? 1;
  let days = spec.days?.recommended ?? 1;
  // qc_range: its recommendation is a number of runs; at one run a day that is that many days.
  if (spec.perRun?.fixed) days = Math.min(DAYS_MAX, (perLevelRule(spec, "")?.recommended ?? 1));
  const total = spec.design === "spread_samples" ? spec.samples!.recommended : (perLevelRule(spec, spec.levels?.fixedNames?.[0] ?? "")?.recommended ?? 1);
  return { days, runsPerDay: 1, levels: spec.levels?.recommended ?? 1, perRun, total };
}

/** The input limits for one key: each field's bounds and what it shows as recommended and needed. */
function fieldViews(spec: ScheduleSpec, input: ScheduleInput, rec: ScheduleInput): ScheduleFieldView[] {
  const out: ScheduleFieldView[] = [
    { field: "days", label: "Days", value: input.days, min: 1, max: DAYS_MAX, start: rec.days, recommended: spec.days?.recommended ?? null, runStudy: null },
    { field: "runsPerDay", label: "Runs per day", value: input.runsPerDay, min: 1, max: RUNS_MAX, start: 1, recommended: null, runStudy: null },
  ];
  if (spec.levels && !spec.levels.fixedNames) out.push({ field: "levels", label: "Levels", value: input.levels, min: 1, max: spec.levels.max, start: rec.levels, recommended: spec.levels.recommended, runStudy: spec.levels.runStudy ?? null });
  if (spec.design === "balanced") {
    if (!spec.perRun!.fixed) out.push({ field: "perRun", label: "Replicates per run", value: input.perRun, min: 1, max: spec.perRun!.max, start: rec.perRun, recommended: spec.perRun!.recommended, runStudy: null });
    const r = perLevelRule(spec, "")!;
    out.push({ field: "total", label: spec.perRun!.fixed ? "Runs per level" : "Replicates per level", value: input.days * input.runsPerDay * input.perRun, min: 1, max: TOTAL_MAX, start: r.recommended, recommended: r.recommended, runStudy: r.runStudy ?? null, computed: true });
  }
  if (spec.design === "spread_levels") {
    const r = perLevelRule(spec, spec.levels?.fixedNames?.[0] ?? "")!;
    out.push({ field: "total", label: spec.levels?.fixedNames ? "Blank and low-level replicates, each" : "Replicates per level", value: input.total, min: 1, max: TOTAL_MAX, start: rec.total, recommended: r.recommended, runStudy: r.runStudy ?? null });
  }
  if (spec.design === "spread_samples") {
    const unit = filledUnitFor(spec.studyType);
    out.push({ field: "total", label: cap(`${unit}s`), value: input.total, min: 1, max: TOTAL_MAX, start: rec.total, recommended: spec.samples!.recommended, runStudy: spec.samples!.runStudy ?? null });
  }
  return out;
}

/** Laid out the way the bench runs it: `total` spread over `slots` runs in order, the earlier runs taking any one extra. */
function spread(total: number, slots: number): number[] {
  const base = Math.floor(total / slots), extra = total % slots;
  return Array.from({ length: slots }, (_, i) => base + (i < extra ? 1 : 0));
}

const sourceWords = (k: SourceKey | null) => (k ? ` (${SOURCES[k].where})` : "");

export function buildRunSchedule(key: ScheduleKey, raw: Partial<Record<ScheduleField, unknown>> = {}): RunSchedule {
  const spec = SPECS[key];
  const rec = recommendedInput(key);
  const levelsMax = spec.levels?.max ?? 1;
  const input: ScheduleInput = {
    days: clampInt(raw.days, 1, DAYS_MAX, rec.days),
    runsPerDay: clampInt(raw.runsPerDay, 1, RUNS_MAX, rec.runsPerDay),
    levels: spec.levels?.fixedNames ? spec.levels.fixedNames.length : clampInt(raw.levels, 1, levelsMax, rec.levels),
    perRun: spec.perRun?.fixed ? spec.perRun.recommended : clampInt(raw.perRun, 1, spec.perRun?.max ?? 1, rec.perRun),
    total: clampInt(raw.total, 1, TOTAL_MAX, rec.total),
  };
  if (spec.design === "balanced") input.total = input.days * input.runsPerDay * input.perRun;
  const slots = input.days * input.runsPerDay;
  const levelNames = spec.design === "spread_samples" ? [] : (spec.levels?.fixedNames ?? Array.from({ length: input.levels }, (_, i) => `Level ${i + 1}`));
  const perLevelTotals: Record<string, number> = {};
  for (const n of levelNames) perLevelTotals[n] = spec.design === "balanced" ? slots * input.perRun : input.total;
  const sampleTotal = spec.design === "spread_samples" ? input.total : null;
  const unit = spec.design === "spread_samples" ? filledUnitFor(spec.studyType) : "replicate";

  // Rows: day, run, sample or level, how many.
  const expected = spec.design === "spread_samples" ? Math.min(slots, input.total)
    : spec.design === "balanced" ? slots * levelNames.length : levelNames.length * Math.min(slots, input.total);
  const tooLarge = expected > ROWS_MAX;
  const rows: ScheduleRow[] = [];
  if (!tooLarge) {
    const counts = spec.design === "balanced" ? null : spread(input.total, slots);
    let nextSample = 1;
    for (let d = 1; d <= input.days; d++) {
      for (let r = 1; r <= input.runsPerDay; r++) {
        const slot = (d - 1) * input.runsPerDay + (r - 1);
        if (spec.design === "spread_samples") {
          const c = counts![slot];
          if (!c) continue;
          const first = nextSample, last = nextSample + c - 1;
          nextSample += c;
          rows.push({ day: d, run: r, item: c === 1 ? `${cap(unit)} ${first}` : `${cap(unit)}s ${first} to ${last}`, count: c });
        } else {
          for (const name of levelNames) {
            const c = spec.design === "balanced" ? input.perRun : counts![slot];
            if (c) rows.push({ day: d, run: r, item: name, count: c });
          }
        }
      }
    }
  }

  // Warnings: below what Run Study accepts (red), below the product's recommendation (amber).
  const warnings: ScheduleWarning[] = [];
  const below = (field: ScheduleField, value: number, rule: { recommended: number; source: SourceKey | null; runStudy?: number; runStudyText?: string }, what: (n: number) => string) => {
    if (rule.runStudy != null && value < rule.runStudy) {
      warnings.push({ severity: "run_study", field, text: `${cap(what(value))} is too few to run the study: ${rule.runStudyText ?? `Run Study needs ${rule.runStudy}`}.` });
    } else if (value < rule.recommended) {
      warnings.push({ severity: "recommended", field, text: `${cap(what(value))} is fewer than the ${what(rule.recommended)} the product recommends${sourceWords(rule.source)}.` });
    }
  };
  if (spec.days && input.days < spec.days.recommended) {
    warnings.push({ severity: "recommended", field: "days", text: `${plural(input.days, "day")} is fewer than the ${spec.days.words} the product recommends${sourceWords(spec.days.source)}.` });
  }
  if (spec.levels && !spec.levels.fixedNames) {
    below("levels", input.levels, { recommended: spec.levels.recommended, source: spec.levels.source, runStudy: spec.levels.runStudy, runStudyText: `Run Study needs ${spec.levels.runStudy} levels` }, (n) => plural(n, "level"));
  }
  if (spec.design === "spread_samples") {
    below("total", input.total, spec.samples!, (n) => countOf(n, unit));
  } else {
    const seen = new Set<string>();
    for (const name of levelNames) {
      const rule = perLevelRule(spec, name)!;
      const key2 = spec.levels?.fixedNames ? name : "per level";
      if (seen.has(key2)) continue;
      seen.add(key2);
      const label = spec.levels?.fixedNames ? (n: number) => `${plural(n, `${inline(name)} replicate`)}` : (n: number) => `${plural(n, "replicate")} per level`;
      below(spec.design === "balanced" ? (spec.perRun!.fixed ? "days" : "perRun") : "total", perLevelTotals[name], rule, label);
    }
  }
  if (slots > input.total && spec.design !== "balanced") {
    const idle = slots - input.total;
    warnings.push({ severity: "note", field: "runsPerDay", text: `${plural(idle, "run")} ${idle === 1 ? "has" : "have"} nothing to run: there are more runs than ${spec.design === "spread_samples" ? `${unit}s` : "replicates per level"}.` });
  }
  if (tooLarge) warnings.push({ severity: "note", field: null, text: `This design lists more than ${ROWS_MAX.toLocaleString("en-US")} rows; use fewer days, runs or counts to see and print it.` });

  // One line that says what the schedule adds up to.
  const parts = [plural(input.days, "day"), `${plural(input.runsPerDay, "run")} a day`];
  let summary: string;
  if (spec.design === "spread_samples") {
    summary = `${parts.join(", ")}: ${countOf(input.total, unit)} in all.`;
  } else if (spec.levels?.fixedNames) {
    summary = `${parts.join(", ")}: ${levelNames.map((n) => `${perLevelTotals[n]} ${inline(n)}`).join(" and ")} replicates.`;
  } else if (spec.design === "balanced" && spec.perRun!.fixed) {
    summary = `${parts.join(", ")}, ${plural(input.levels, "level")}: ${plural(slots, "run")} per level, one result per level a run.`;
  } else if (spec.design === "balanced") {
    summary = `${parts.join(", ")}, ${plural(input.levels, "level")}, ${plural(input.perRun, "replicate")} a run: ${plural(slots * input.perRun, "replicate")} per level, ${slots * input.perRun * input.levels} in all.`;
  } else {
    summary = `${parts.join(", ")}, ${plural(input.levels, "level")}: ${plural(input.total, "replicate")} per level, ${input.total * input.levels} in all.`;
  }

  const sourceKeys = new Set<SourceKey>();
  if (spec.days) sourceKeys.add(spec.days.source);
  if (spec.levels?.source) sourceKeys.add(spec.levels.source);
  if (spec.samples?.source) sourceKeys.add(spec.samples.source);
  for (const n of levelNames.length ? levelNames : [""]) { const r = perLevelRule(spec, n); if (r?.source) sourceKeys.add(r.source); }

  return {
    key, studyType: spec.studyType, title: spec.title, design: spec.design, input, fields: fieldViews(spec, input, rec), levelNames, perLevelTotals,
    sampleTotal, countNoun: spec.design === "spread_samples" ? `${unit}s` : "replicates", rows, tooLarge, warnings, summary,
    notes: [spec.note, DEVIATION_NOTE], sources: [...sourceKeys].map((k) => SOURCES[k]),
  };
}

/** The query string the PDF route reads: the same inputs the screen built its schedule from. */
export function scheduleQuery(key: ScheduleKey, input: ScheduleInput, testName?: string): string {
  const q = new URLSearchParams({ schedule: key, days: String(input.days), runsPerDay: String(input.runsPerDay), levels: String(input.levels), perRun: String(input.perRun), total: String(input.total) });
  if (testName && testName.trim()) q.set("testName", testName.trim().slice(0, 120));
  return q.toString();
}
