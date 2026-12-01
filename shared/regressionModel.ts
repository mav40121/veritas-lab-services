// shared/regressionModel.ts
//
// B14e (2026-12-01): the regression line a Correlation / Method Comparison study reports, and the correlation half of
// Calibration Verification + Correlation. The person picks it on the study form; it is saved on the study
// (studies.regression_model) and locks with the rest of the record when the study is signed. NULL is a study saved
// before the choice existed: it reads as Deming, the line every study used until now, and computes exactly as it did.
// The model changes the line, its slope and intercept and their intervals. It never changes the acceptance rule: each
// result still passes or fails against the adopted criterion as before.

export const REGRESSION_MODELS = ["ols", "deming", "weighted_deming", "passing_bablok"] as const;
export type RegressionModel = typeof REGRESSION_MODELS[number];

export const DEFAULT_REGRESSION_MODEL: RegressionModel = "deming";

// The study types that carry a regression choice.
export const REGRESSION_MODEL_STUDY_TYPES: ReadonlySet<string> = new Set(["method_comparison", "cal_ver_correlation"]);

// What the form, the results page and the PDF call each model.
export const REGRESSION_MODEL_LABEL: Record<RegressionModel, string> = {
  ols: "Ordinary least squares",
  deming: "Deming",
  weighted_deming: "Weighted Deming",
  passing_bablok: "Passing-Bablok",
};

// The name a model's row carries in the results (the regression key suffix and regressionType). "Deming" and "OLS"
// are the names saved studies have always carried.
export type RegressionRowType = "OLS" | "Deming" | "Weighted Deming" | "Passing-Bablok";
export const REGRESSION_ROW_TYPE: Record<RegressionModel, RegressionRowType> = {
  ols: "OLS",
  deming: "Deming",
  weighted_deming: "Weighted Deming",
  passing_bablok: "Passing-Bablok",
};

// How each model's 95% confidence intervals are worked out, printed under the regression table on screen and in the PDF.
export const REGRESSION_CI_METHOD: Record<RegressionModel, string> = {
  ols: "95% confidence intervals from the t distribution with n - 2 degrees of freedom.",
  deming: "No confidence interval is calculated for the Deming line.",
  weighted_deming: "95% confidence intervals by the jackknife (leave-one-out, full-fit weights), with t at n - 2 degrees of freedom. Each sample is weighted by the inverse square of its concentration, with weights from the estimated true values until the line settles.",
  passing_bablok: "95% confidence intervals by the rank method of Passing and Bablok; the intercept interval comes from the slope interval.",
};

// The fewest samples each model can work with. Below this the model is refused with a plain message.
// Weighted Deming: its interval uses t at n - 2 degrees of freedom. Passing-Bablok: below 5 samples the lower rank of
// the 95% slope interval falls below 1, so no interval exists.
export const REGRESSION_MIN_SAMPLES: Record<RegressionModel, number> = {
  ols: 2,
  deming: 2,
  weighted_deming: 3,
  passing_bablok: 5,
};

/** A saved or sent value as a model id, or null when it isn't one. */
export function normalizeRegressionModel(v: unknown): RegressionModel | null {
  return typeof v === "string" && (REGRESSION_MODELS as readonly string[]).includes(v) ? (v as RegressionModel) : null;
}

/** The model saved on a study (camelCase or snake_case row), or null for a study saved before the choice existed. */
export function savedRegressionModel(study: unknown): RegressionModel | null {
  const s = (study ?? {}) as Record<string, unknown>;
  return normalizeRegressionModel(s.regressionModel ?? s.regression_model);
}

/** What a save stores: the model for a study type that has one, else null. */
export function regressionModelToStore(studyType: unknown, v: unknown): RegressionModel | null {
  return REGRESSION_MODEL_STUDY_TYPES.has(String(studyType ?? "")) ? normalizeRegressionModel(v) : null;
}
