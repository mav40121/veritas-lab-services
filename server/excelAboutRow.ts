// server/excelAboutRow.ts
//
// The height of an About-sheet paragraph row, in points (2026-12-03). Every customer workbook's About sheet is one column
// 110 wide in Calibri 11 with wrap on (CLAUDE.md section 6), and Excel wraps that at about 80 characters of prose. Each
// builder used to size its rows on its own guess of 88 to 100 characters a line, so a paragraph's last line was cut off when
// the workbook was opened in Excel (seen on the VeritaQA report across laboratories, B23). This is the one rule, so a new
// builder can't drift: scripts/verify-about-row-height.mts fails on a row height worked out from a text length anywhere
// else. 16 points a line, as before, plus 8, so a row is never shorter than the old guess made it.
export const ABOUT_CHARS_PER_LINE = 80;
export const ABOUT_POINTS_PER_LINE = 16;
export const ABOUT_ROW_PADDING = 8;

/** Points for a wrapped About paragraph: its lines (a typed line break starts one) at 16 points each, plus 8. */
export function aboutRowHeight(text: unknown, minLines = 1): number {
  const lines = String(text ?? "").split(/\r?\n/).reduce((n, part) => n + Math.max(1, Math.ceil(part.length / ABOUT_CHARS_PER_LINE)), 0);
  return Math.max(minLines, lines) * ABOUT_POINTS_PER_LINE + ABOUT_ROW_PADDING;
}
