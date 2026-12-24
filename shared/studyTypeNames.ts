// shared/studyTypeNames.ts
//
// The one name of the combined study (study_type "cal_ver_correlation"; Michael 2026-10-15, Q12 = 2), for every screen, the
// PDF's page 1 and Supporting Data, the dashboard, the coverage page and every export (coordinator 2026-12-23, M3). It is
// built from CLAUDE.md's two labels, "Calibration Verification / Linearity" and "Correlation / Method Comparison", and its
// CLSI references take one form, "CLSI EP06 and EP09". Before, it read five ways: "Calibration Verification + Correlation
// (CLSI EP06, EP09)" on page 1, "... (CLSI EP06 + EP09)" on screen and Supporting Data, "... and Correlation / Method
// Comparison" in inspection assignments, "Calibration verification + correlation" in the import dialog.

/** Where a place names the study type without its CLSI references (a column, a short list, the browser title). */
export const CAL_VER_CORRELATION_NAME = "Calibration Verification / Linearity + Correlation / Method Comparison";
/** Where the study type is named with its CLSI references (the picker, the results page, the dashboard, the PDF, the workbook). */
export const CAL_VER_CORRELATION_TITLE = `${CAL_VER_CORRELATION_NAME} (CLSI EP06 and EP09)`;
