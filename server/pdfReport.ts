/**
 * Server-side PDF generation using Puppeteer + HTML templates.
 * Replaces client-side jsPDF. Called from POST /api/generate-pdf.
 *
 * The math functions are duplicated here (not imported from client) because
 * this runs in Node - the client calculations.ts uses the same algorithms.
 */

import puppeteer from "puppeteer";
import { itemsForPosition, positionLabel, complexityLabel, isDelegationPosition, type DelegationPosition, type DelegationComplexity } from "./directorDelegation";
import { competencyAttestationText } from "@shared/delegationCompetencyAttestation";
import { stampPdfAuthor } from "./pdfMeta";
import { labLocalDate, labToday } from "./dateLocal";
import { CMS209_POSITIONS, cms209NameTokens, withOneDirector } from "./cms209Roles";
import type { Cms209Layout } from "@shared/cms209Layout";
import type { Study } from "@shared/schema";
import { isQuizImage } from "@shared/quizImages";
import { shownOptions } from "@shared/quizOptions";
import { numericAnswerText, numericKeyText, optionChosen, optionIsKey, questionKind, selectAllVerdict } from "@shared/quizQuestionTypes";
import { keyHiddenPdfNote } from "@shared/quizKeyVisibility";
import { hasRunDetails, runDetailRows } from "@shared/studyRunDetails";
import { studyLotRows } from "@shared/studyLotRows";
import { fileImportLines } from "@shared/studyFileImport";
import { changeHistoryIntro } from "@shared/studyChangeHistoryText";
import { BEING_VERIFIED, displayRef, displayRefList, unverifiedRefNote, SCAN_ITEM_REFS } from "@shared/accreditorRefs";
import { CLEP_PENDING, CLEP_REFS_SIGNED_OFF } from "@shared/clepRefs";
import { PT_CHECKLIST, parseTypeDetails, ptScorePercent, PATIENT_IMPACT, FDA_DISPOSITIONS, QC_CAUSES, saferPlacement, validateTjcEscFields } from "@shared/findingTypes";
import { rootCauseLabel } from "@shared/ptFailure";
import { assessmentTypeLabel, evaluationDueDate } from "@shared/competencyEvaluation";
import { el5SamplesFromRow } from "@shared/competencyEl5Samples";
import { waivedEvidenceText } from "@shared/competencyWaivedSpecimens";
import { elementHasData, NEEDS_REVIEW } from "@shared/competencyStatus";
import { howSignedText, observerHowText, fingerprintGroups, NOT_ESIGNED_TEXT } from "@shared/competencyObservation";
import { existsSync as _teaExistsSync, readFileSync as _teaReadFileSync } from "fs";
import { resolve as _teaResolve } from "path";
import {
  injectLicenseHtml,
  licenseAugmentedFooterTemplate,
  type LicenseContext,
} from "./licenseStamp";
import { cfrSectionForTestName } from "./backfillAbsoluteFloor";
import { criterionStanding, teaLabelFor } from "@shared/regulatedAnalytes";
import { printedPresetLabel } from "@shared/studyCriterion";
import { studyRecordSections } from "./studyRecordPdf";
import { readableInstrumentName, shortInstrumentName, instrumentListText, SHARED_VALUES_NOTE, sharedValueColumns } from "@shared/studyInstrumentNames";
import { CAL_VER_CORRELATION_NAME, CAL_VER_CORRELATION_TITLE } from "@shared/studyTypeNames";
import { acceptReasonLine } from "@shared/acceptDespiteFail";
import { labRulesSentence, overallWithRules } from "@shared/labAcceptanceRules";
import { CLIA_PRESETS } from "@shared/cliaPresets";
import { lodFactorWorking } from "@shared/lodFactor";
// The preset name printed beside a study's criterion (Q275 = 1): none for a type that sets its own criterion, none when the
// label names a preset whose criterion isn't the stored one; otherwise the saved label. shared/studyCriterion.ts.
const presetSuffix = (study: Study): string => { const l = printedPresetLabel(study, CLIA_PRESETS); return l ? ` (${l})` : ""; };
import { CLIA_TEA_TABLE_ECFR_DATE } from "../client/src/lib/cliaTeaData";
// B14e: the chosen regression line, residuals and precision profile come from the module the results page uses.
import { chosenRegression, narrativeRegression, intervalSentences, correlationAgreementSentence, methodCompResidualPoints, linearityResidualPoints, precisionProfile, type PrecisionProfile } from "../client/src/lib/calculations";
import { REGRESSION_MODEL_LABEL, REGRESSION_CI_METHOD, type RegressionModel } from "@shared/regressionModel";
import { evaluateManualDiff } from "./rumke";
import { evaluateHeparinRange, normalizeHeparinInput, heparinRangeNarrative, heparinRangeChartSVG } from "@shared/heparinRange";
import { setPdfContent } from "./pdfContent";
import { passScoreText, recordedPassScore } from "@shared/quizPassScore";
import type { VeritaPolicyTrackerRow, veritaPolicyTrackerSummary } from "./veritapolicyTracker";

// HTML-escape user-provided strings before they land in the rendered
// PDF body. Used for customLabel and any other field that originates
// in the data-entry form. Kept local to avoid a server-wide helper
// import for one call site.
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ─── Acceptance-criterion wording helpers (parking-lot #1) ───────────────────
// shared/regulatedAnalytes.ts decides what a study's criterion is; these keep
// the phrasings co-located. A study that holds a Subpart I analyte's criterion
// says "adopted ... CLIA TEa" and cites §493. Anything else is laboratory-defined
// per the lab director or designee, and citing a §493 PT number that does not
// apply is a real compliance error. Saying "no criterion exists" of an analyte
// that has one is the same error, so each of the three lab-set cases says only
// what is true of it:
//   - a Subpart I analyte holding another number: names the CLIA criterion
//   - an analyte known to have none (Lipase, Vitamin D, Procalcitonin): says so
//   - a name that matched nothing: says it was not matched, and no more
type StudyCriterion = Parameters<typeof criterionStanding>[1];
function criterionLabel(testName: string, study: StudyCriterion): string {
  return teaLabelFor(testName, study);
}
function criterionAdjective(testName: string, study: StudyCriterion): string {
  return criterionStanding(testName, study).kind === "clia_tea" ? "adopted" : "laboratory-defined";
}
function criterionSourcePhrase(testName: string, cfrAdoptedUnder: string, study: StudyCriterion): string {
  const standing = criterionStanding(testName, study);
  switch (standing.kind) {
    case "clia_tea":
      return `§493 PT TEa for this analyte; adopted under ${cfrAdoptedUnder}`;
    case "lab_set_regulated":
      return `Lab-Set Internal Goal per laboratory director or designee policy; the CLIA PT criterion for this analyte is ${standing.row.criteria} under ${standing.section}`;
    case "lab_set_not_regulated":
      return `Lab-Set Internal Goal per laboratory director or designee policy; no canonical CLIA PT criterion exists for this analyte under 42 CFR §493 Subpart I`;
    case "lab_set_not_matched":
      return `Lab-Set Internal Goal per laboratory director or designee policy; this test name was not matched to a CLIA PT criterion in 42 CFR §493 Subpart I`;
  }
}
function criterionAuthorityPhrase(testName: string, cfrSection: string, study: StudyCriterion): string {
  return criterionStanding(testName, study).kind === "clia_tea"
    ? `per ${cfrSection}`
    : `per laboratory director or designee policy`;
}

// Used by every page.pdf() call below: takes the original HTML + footer
// template and the request's license context, returns the augmented pair.
export function applyLicenseToPuppeteer(
  html: string,
  baseFooter: string,
  ctx?: Partial<LicenseContext> | null,
): { html: string; footerTemplate: string } {
  return {
    html: injectLicenseHtml(html, ctx),
    footerTemplate: licenseAugmentedFooterTemplate(baseFooter, ctx),
  };
}

// ─── Safe number formatting helper ──────────────────────────────────────────
function sf(value: any, digits: number): string {
  return Number(value ?? 0).toFixed(digits);
}

// ─── Safe JSON parse helper ──────────────────────────────────────────────────
function safeJsonParse(value: any, fallback: any = []): any {
  if (Array.isArray(value) || (typeof value === 'object' && value !== null)) return value;
  if (typeof value !== 'string') return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return [value];
  }
}

// ─── Inline SVG icon helpers (font-independent) ───────────────────────────────
// Production Railway containers do not ship Symbola/DejaVu Sans, so the
// Unicode glyphs U+2713 (check) and U+2717 (ballot-x) render as blank boxes
// or null bytes. Inline SVG paths render identically everywhere because they
// rely only on Puppeteer's vector renderer, never on installed fonts.
// Both icons inherit color via currentColor so existing style="color:#..."
// or .pass-badge / .fail-badge CSS continues to control the rendered hue.
function iconCheck(): string {
  return '<svg xmlns="http://www.w3.org/2000/svg" width="0.95em" height="0.95em" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.8"/></svg>';
}
function iconCross(): string {
  return '<svg xmlns="http://www.w3.org/2000/svg" width="0.95em" height="0.95em" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
}

// ─── Math helpers (mirrors client/src/lib/calculations.ts) ────────────────────
function mean(v: number[]) { return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0; }
function slopeFn(x: number[], y: number[]) {
  const n = x.length; if (n < 2) return 1;
  const xm = mean(x), ym = mean(y);
  const num = x.reduce((s, xi, i) => s + (xi - xm) * (y[i] - ym), 0);
  const den = x.reduce((s, xi) => s + (xi - xm) ** 2, 0);
  return den === 0 ? 1 : num / den;
}
function interceptFn(x: number[], y: number[]) { return mean(y) - slopeFn(x, y) * mean(x); }
function rsq(x: number[], y: number[]) {
  if (x.length < 2) return 1;
  const xm = mean(x), ym = mean(y);
  const num = x.reduce((s, xi, i) => s + (xi - xm) * (y[i] - ym), 0) ** 2;
  const den = x.reduce((s, xi) => s + (xi - xm) ** 2, 0) * y.reduce((s, yi) => s + (yi - ym) ** 2, 0);
  return den === 0 ? 1 : num / den;
}
function stddev(v: number[]) {
  if (v.length < 2) return 0;
  const m = mean(v);
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1));
}
function seeFn(x: number[], y: number[]) {
  const n = x.length; if (n < 3) return 0;
  const s = slopeFn(x, y), b = interceptFn(x, y);
  const sse = y.reduce((sum, yi, i) => sum + (yi - (s * x[i] + b)) ** 2, 0);
  return Math.sqrt(sse / (n - 2));
}
function demingRegression(x: number[], y: number[]) {
  const n = x.length; if (n < 2) return { slope: 1, intercept: 0 };
  const xm = mean(x), ym = mean(y);
  const Sxx = x.reduce((s, xi) => s + (xi - xm) ** 2, 0) / (n - 1);
  const Syy = y.reduce((s, yi) => s + (yi - ym) ** 2, 0) / (n - 1);
  const Sxy = x.reduce((s, xi, i) => s + (xi - xm) * (y[i] - ym), 0) / (n - 1);
  const slope = (Syy - Sxx + Math.sqrt((Syy - Sxx) ** 2 + 4 * Sxy ** 2)) / (2 * Sxy);
  return { slope, intercept: ym - slope * xm };
}
function tCritical(df: number) {
  if (df <= 1) return 12.706; if (df <= 2) return 4.303; if (df <= 3) return 3.182;
  if (df <= 4) return 2.776;  if (df <= 5) return 2.571; if (df <= 6) return 2.447;
  if (df <= 7) return 2.365;  if (df <= 8) return 2.306; if (df <= 9) return 2.262;
  if (df <= 10) return 2.228; if (df <= 15) return 2.131; if (df <= 20) return 2.086;
  if (df <= 25) return 2.060; if (df <= 30) return 2.042; if (df <= 40) return 2.021;
  if (df <= 60) return 2.000; if (df <= 120) return 1.980; return 1.960;
}
function olsCI(x: number[], y: number[]) {
  const n = x.length; if (n < 3) return { slopeLo: 0, slopeHi: 0, interceptLo: 0, interceptHi: 0 };
  const xm = mean(x), s = slopeFn(x, y), b = interceptFn(x, y), see = seeFn(x, y);
  const Sxx = x.reduce((sum, xi) => sum + (xi - xm) ** 2, 0);
  const t = tCritical(n - 2);
  const seSlopeNum = see / Math.sqrt(Sxx);
  const seIntercept = see * Math.sqrt(x.reduce((sum, xi) => sum + xi ** 2, 0) / (n * Sxx));
  return { slopeLo: s - t * seSlopeNum, slopeHi: s + t * seSlopeNum, interceptLo: b - t * seIntercept, interceptHi: b + t * seIntercept };
}

// ─── SVG Chart helpers ────────────────────────────────────────────────────────

export function scatterSVG(
  xVals: number[], yVals: number[], xLabel: string, yLabel: string,
  title: string, showIdentity: boolean, w = 320, h = 220,
  line?: { slope: number; intercept: number }, // B14e: the study's chosen line; without it, the OLS line as always
): string {
  if (!xVals.length) return `<svg width="${w}" height="${h}"></svg>`;
  const ml = 48, mr = 16, mt = 28, mb = 36;
  const pw = w - ml - mr, ph = h - mt - mb;
  const padX = (Math.max(...xVals) - Math.min(...xVals)) * 0.1 || 1;
  const padY = (Math.max(...yVals) - Math.min(...yVals)) * 0.1 || 1;
  const xMin = Math.min(...xVals) - padX, xMax = Math.max(...xVals) + padX;
  const yMin = Math.min(...yVals) - padY, yMax = Math.max(...yVals) + padY;
  const cx = (v: number) => ml + ((v - xMin) / (xMax - xMin)) * pw;
  const cy = (v: number) => mt + ph - ((v - yMin) / (yMax - yMin)) * ph;

  let grid = "";
  for (let i = 0; i <= 4; i++) {
    const gx = ml + (i / 4) * pw, gy = mt + (i / 4) * ph;
    grid += `<line x1="${gx}" y1="${mt}" x2="${gx}" y2="${mt + ph}" stroke="#dde1e6" stroke-width="0.6"/>`;
    grid += `<line x1="${ml}" y1="${gy}" x2="${ml + pw}" y2="${gy}" stroke="#dde1e6" stroke-width="0.6"/>`;
  }

  let identity = "";
  if (showIdentity) {
    identity = `<line x1="${cx(xMin)}" y1="${cy(xMin)}" x2="${cx(xMax)}" y2="${cy(xMax)}" stroke="#a0a8b0" stroke-width="1.2"/>`;
  }

  // Regression line
  const slope = line ? line.slope : slopeFn(xVals, yVals), intercept = line ? line.intercept : interceptFn(xVals, yVals);
  const ry1 = slope * xMin + intercept, ry2 = slope * xMax + intercept;
  const regLine = `<line x1="${cx(xMin)}" y1="${cy(ry1)}" x2="${cx(xMax)}" y2="${cy(ry2)}" stroke="#0ea5a0" stroke-width="1.2" stroke-dasharray="4,2"/>`;

  const dots = xVals.map((x, i) => `<circle cx="${cx(x)}" cy="${cy(yVals[i])}" r="4" fill="#0e8a82" opacity="0.85"/>`).join("");

  return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg" style="background:#f8fafc;border:1px solid #cdd1d6;border-radius:4px">
  <text x="${w / 2}" y="16" text-anchor="middle" font-size="10" font-weight="600" fill="#14141e">${title}</text>
  <rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="white" stroke="#cdd1d6" stroke-width="0.5"/>
  ${grid}${identity}${regLine}${dots}
  <text x="${ml + pw / 2}" y="${h - 4}" text-anchor="middle" font-size="9" fill="#646e78">${xLabel}</text>
  <text x="10" y="${mt + ph / 2}" text-anchor="middle" font-size="9" fill="#646e78" transform="rotate(-90,10,${mt + ph / 2})">${yLabel}</text>
</svg>`;
}

// ─── Precision plot (Levey-Jennings SDI vs specimen index) ───────────────────
// Phase 2 simple-precision parity (2026-05-20). Matches the layout EP
// Evaluator uses on the simple precision report: SDI on Y, specimen index on
// X, horizontal reference bands at +/- 1, 2, 3 SDI. SDI = (value - center) /
// scale, where center/scale defaults to observed mean/SD but switches to
// target mean / target SD when the caller provides both (so zero on the Y
// axis represents the target, as EE does when a target is supplied).
export function precisionPlotSVG(
  values: number[], mean: number, sd: number,
  targetMean: number | null, targetSD: number | null,
  w = 320, h = 220
): string {
  if (!values.length || !(sd > 0)) return `<svg width="${w}" height="${h}"></svg>`;
  const center = targetMean != null && targetSD != null && targetSD > 0 ? targetMean : mean;
  const scale = targetMean != null && targetSD != null && targetSD > 0 ? targetSD : sd;
  const sdi = values.map(v => (v - center) / scale);
  const ml = 48, mr = 16, mt = 28, mb = 36;
  const pw = w - ml - mr, ph = h - mt - mb;
  const yMin = Math.min(-3.2, Math.min(...sdi) - 0.2);
  const yMax = Math.max(3.2, Math.max(...sdi) + 0.2);
  const xMin = 0.5, xMax = values.length + 0.5;
  const cx = (v: number) => ml + ((v - xMin) / (xMax - xMin)) * pw;
  const cy = (v: number) => mt + ph - ((v - yMin) / (yMax - yMin)) * ph;
  const refs = [-3, -2, -1, 0, 1, 2, 3].filter(y => y >= yMin && y <= yMax);
  const refLines = refs.map(y => {
    const color = y === 0 ? "#646e78" : Math.abs(y) === 3 ? "#dc5050" : Math.abs(y) === 2 ? "#c69b3f" : "#dde1e6";
    const w2 = Math.abs(y) === 0 ? 1.2 : 0.8;
    return `<line x1="${ml}" y1="${cy(y)}" x2="${ml + pw}" y2="${cy(y)}" stroke="${color}" stroke-width="${w2}"/>` +
      `<text x="${ml - 4}" y="${cy(y) + 3}" text-anchor="end" font-size="7" fill="${MUTED}">${y >= 0 ? "+" : ""}${y}</text>`;
  }).join("");
  const dots = sdi.map((y, i) => `<circle cx="${cx(i + 1)}" cy="${cy(y)}" r="2.5" fill="#1e3a8a" opacity="0.85"/>`).join("");
  return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg" style="background:#f8fafc;border:1px solid #cdd1d6;border-radius:4px">
  <text x="${w / 2}" y="16" text-anchor="middle" font-size="10" font-weight="600" fill="#14141e">Precision Plot</text>
  <rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="white" stroke="#cdd1d6" stroke-width="0.5"/>
  ${refLines}${dots}
  <text x="${ml + pw / 2}" y="${h - 4}" text-anchor="middle" font-size="9" fill="${MUTED}">Specimen Index</text>
  <text x="10" y="${mt + ph / 2}" text-anchor="middle" font-size="9" fill="${MUTED}" transform="rotate(-90,10,${mt + ph / 2})">SD Index (${targetMean != null ? "Target" : "Mean"})</text>
</svg>`;
}

// ─── Histogram with normal curve overlay ─────────────────────────────────────
// Counts each value into integer-rounded bins, overlays the Gaussian PDF
// scaled to the bar height of the modal bin. Vertical lines mark observed
// mean (blue) and target mean (red, when provided), matching other evaluation tools.
export function histogramSVG(
  values: number[], mean: number, sd: number, targetMean: number | null,
  w = 320, h = 220
): string {
  if (!values.length || !(sd > 0)) return `<svg width="${w}" height="${h}"></svg>`;
  // Build integer bins centered on whole units (works well for the typical
  // chemistry / hematology resolution; ALT in the Pfizer report is reported
  // to whole U/L).
  const lo = Math.floor(Math.min(...values));
  const hi = Math.ceil(Math.max(...values));
  const targetLo = targetMean != null ? Math.floor(targetMean) : lo;
  const targetHi = targetMean != null ? Math.ceil(targetMean) : hi;
  const binLo = Math.min(lo, targetLo) - 1;
  const binHi = Math.max(hi, targetHi) + 1;
  const counts: Record<number, number> = {};
  for (let b = binLo; b <= binHi; b++) counts[b] = 0;
  for (const v of values) {
    const b = Math.round(v);
    if (counts[b] != null) counts[b] += 1;
  }
  const bins = Object.keys(counts).map(Number).sort((a, b) => a - b);
  const totalN = values.length;
  const pct = bins.map(b => (counts[b] / totalN) * 100);
  const maxPct = Math.max(...pct, 10);
  const ml = 36, mr = 16, mt = 28, mb = 36;
  const pw = w - ml - mr, ph = h - mt - mb;
  const cx = (b: number) => ml + ((b - binLo) / (binHi - binLo)) * pw;
  const cy = (p: number) => mt + ph - (p / maxPct) * ph;
  const barWidth = pw / (binHi - binLo + 1) * 0.85;
  const bars = bins.map((b, i) => {
    if (pct[i] === 0) return "";
    const x = cx(b) - barWidth / 2;
    const y = cy(pct[i]);
    return `<rect x="${x}" y="${y}" width="${barWidth}" height="${mt + ph - y}" fill="#1e3a8a" opacity="0.85"/>`;
  }).join("");
  // Normal curve overlay: PDF height = (1 / (sd*sqrt(2*pi))) * exp(-((x-mean)^2)/(2*sd^2)).
  // Scale so the peak matches the modal bar height visually.
  const pdfAt = (x: number) => (1 / (sd * Math.sqrt(2 * Math.PI))) * Math.exp(-((x - mean) ** 2) / (2 * sd * sd));
  const peakPdf = pdfAt(mean);
  const peakBarPct = Math.max(...pct);
  const pdfScale = peakBarPct > 0 ? peakBarPct / peakPdf : 0;
  let curve = "";
  const steps = 80;
  for (let i = 0; i <= steps; i++) {
    const x = binLo + (i / steps) * (binHi - binLo);
    const yPct = pdfAt(x) * pdfScale;
    const px = cx(x), py = cy(yPct);
    curve += i === 0 ? `M ${px} ${py}` : ` L ${px} ${py}`;
  }
  const curvePath = `<path d="${curve}" fill="none" stroke="#646e78" stroke-width="1.2"/>`;
  const obsMeanLine = `<line x1="${cx(mean)}" y1="${mt}" x2="${cx(mean)}" y2="${mt + ph}" stroke="#1e3a8a" stroke-width="1.4"/>`;
  const targetLine = targetMean != null
    ? `<line x1="${cx(targetMean)}" y1="${mt}" x2="${cx(targetMean)}" y2="${mt + ph}" stroke="#dc5050" stroke-width="1.4"/>`
    : "";
  // Y-axis ticks at 10% intervals up to maxPct
  let yTicks = "";
  for (let p = 0; p <= maxPct; p += 10) {
    yTicks += `<line x1="${ml}" y1="${cy(p)}" x2="${ml + pw}" y2="${cy(p)}" stroke="#dde1e6" stroke-width="0.5"/>` +
      `<text x="${ml - 4}" y="${cy(p) + 3}" text-anchor="end" font-size="7" fill="${MUTED}">${p}%</text>`;
  }
  // X-axis ticks at each integer bin
  let xTicks = "";
  for (const b of bins) {
    if ((b - binLo) % Math.max(1, Math.floor((binHi - binLo) / 8)) === 0) {
      xTicks += `<text x="${cx(b)}" y="${mt + ph + 12}" text-anchor="middle" font-size="7" fill="${MUTED}">${b}</text>`;
    }
  }
  const legend = targetMean != null
    ? `<g transform="translate(${ml + 6}, ${mt + 4})">
        <line x1="0" y1="3" x2="12" y2="3" stroke="#dc5050" stroke-width="1.4"/>
        <text x="16" y="6" font-size="7" fill="${MUTED}">Target Mean</text>
        <line x1="0" y1="13" x2="12" y2="13" stroke="#1e3a8a" stroke-width="1.4"/>
        <text x="16" y="16" font-size="7" fill="${MUTED}">Obs Mean</text>
      </g>`
    : `<g transform="translate(${ml + 6}, ${mt + 4})">
        <line x1="0" y1="3" x2="12" y2="3" stroke="#1e3a8a" stroke-width="1.4"/>
        <text x="16" y="6" font-size="7" fill="${MUTED}">Obs Mean</text>
      </g>`;
  return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg" style="background:#f8fafc;border:1px solid #cdd1d6;border-radius:4px">
  <text x="${w / 2}" y="16" text-anchor="middle" font-size="10" font-weight="600" fill="#14141e">Histogram</text>
  <rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="white" stroke="#cdd1d6" stroke-width="0.5"/>
  ${yTicks}${bars}${curvePath}${obsMeanLine}${targetLine}${legend}${xTicks}
</svg>`;
}

// ─── SD vs Goal verdict bar ──────────────────────────────────────────────────
// At-a-glance verdict graphic for the vendor-SD comparison: vertical bar at
// the observed SD height (colored by verdict), horizontal fence whiskers at
// the 95% CI bounds, and a dashed goal line at the vendor SD. Conditional
// render (only when a vendor SD goal is set). Visual design is our own; we
// match the FUNCTIONAL pattern of an SD-vs-goal indicator (a generic concept)
// not the pixel layout of any specific competitor tool. Built 2026-05-20 as
// part of the EE-parity buildout.
function vendorSDBarSVG(
  sd: number, sdCiLower: number | null, sdCiUpper: number | null,
  vendorSD: number, verdict: "Pass" | "Fail" | "Uncertain",
  unitLabel: string = "",
  w = 220, h = 230
): string {
  if (!(sd > 0) || !(vendorSD > 0)) return `<svg width="${w}" height="${h}"></svg>`;
  const ml = 44, mr = 18, mt = 28, mb = 36;
  const pw = w - ml - mr, ph = h - mt - mb;
  // Y-axis range: 0 to max(vendorSD, sdCiUpper, sd) * 1.3 to give headroom for
  // the goal line label even when SD is well above goal.
  const top = (sdCiUpper && sdCiUpper > 0 ? sdCiUpper : sd);
  const yMax = Math.max(vendorSD, top, sd) * 1.3;
  const yMin = 0;
  const cy = (v: number) => mt + ph - ((v - yMin) / (yMax - yMin)) * ph;
  // Color per CLAUDE.md status palette.
  const fill = verdict === "Pass" ? "#437A22"
    : verdict === "Fail" ? "#A12C7B"
    : "#964219"; // Uncertain (amber)
  const fillLight = verdict === "Pass" ? "#5e9b3a"
    : verdict === "Fail" ? "#bf4a96"
    : "#b35d33";
  // Bar geometry: vertical bar centered horizontally, 56px wide.
  const barW = 56;
  const barX = ml + (pw - barW) / 2;
  const barTopY = cy(sd);
  const barBottomY = cy(0);
  const barH = barBottomY - barTopY;
  // CI fences: horizontal whiskers extending slightly beyond the bar edges.
  const fenceW = barW + 18;
  const fenceX = ml + (pw - fenceW) / 2;
  const fences = (sdCiLower != null && sdCiUpper != null && sdCiLower > 0 && sdCiUpper > 0) ? `
    <line x1="${fenceX}" y1="${cy(sdCiLower)}" x2="${fenceX + fenceW}" y2="${cy(sdCiLower)}" stroke="#28251D" stroke-width="1.1" stroke-linecap="round"/>
    <line x1="${fenceX}" y1="${cy(sdCiUpper)}" x2="${fenceX + fenceW}" y2="${cy(sdCiUpper)}" stroke="#28251D" stroke-width="1.1" stroke-linecap="round"/>
    <line x1="${ml + pw / 2}" y1="${cy(sdCiLower)}" x2="${ml + pw / 2}" y2="${cy(sdCiUpper)}" stroke="#28251D" stroke-width="0.9" stroke-dasharray="2,2" opacity="0.55"/>` : "";
  // Goal line: dashed teal-grey horizontal line at vendor SD, labeled on right.
  const goalY = cy(vendorSD);
  const goalLine = `
    <line x1="${ml - 4}" y1="${goalY}" x2="${ml + pw + 4}" y2="${goalY}" stroke="#0A3A3D" stroke-width="1.4" stroke-dasharray="5,3"/>
    <text x="${ml + pw + 6}" y="${goalY - 3}" text-anchor="end" font-size="8" font-weight="700" fill="#0A3A3D">Goal: ${vendorSD.toFixed(2)}${unitLabel ? " " + unitLabel : ""}</text>`;
  // Y-axis tick marks at 0, max/4, max/2, 3max/4 (rounded).
  let yTicks = "";
  for (let i = 0; i <= 4; i++) {
    const v = (yMax / 4) * i;
    const ty = cy(v);
    yTicks += `<line x1="${ml - 3}" y1="${ty}" x2="${ml}" y2="${ty}" stroke="#646e78" stroke-width="0.7"/>` +
      `<text x="${ml - 6}" y="${ty + 3}" text-anchor="end" font-size="7" fill="#646e78">${v.toFixed(2)}</text>`;
  }
  // Verdict label at top.
  const verdictBadge = `
    <text x="${ml + pw / 2}" y="${mt + ph + 22}" text-anchor="middle" font-size="9" font-weight="700" fill="${fill}">${verdict.toUpperCase()}</text>`;
  // SD value label inside the bar (white) if bar tall enough, else above.
  const labelText = `${sd.toFixed(2)}`;
  const labelInside = barH > 28;
  const sdLabel = labelInside
    ? `<text x="${ml + pw / 2}" y="${barTopY + 14}" text-anchor="middle" font-size="9" font-weight="700" fill="white">${labelText}</text>`
    : `<text x="${ml + pw / 2}" y="${barTopY - 4}" text-anchor="middle" font-size="9" font-weight="700" fill="${fill}">${labelText}</text>`;
  return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg" style="background:#f8fafc;border:1px solid #cdd1d6;border-radius:4px">
  <text x="${w / 2}" y="16" text-anchor="middle" font-size="10" font-weight="600" fill="#14141e">SD vs Goal</text>
  <rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="white" stroke="#cdd1d6" stroke-width="0.5"/>
  ${yTicks}
  <defs>
    <linearGradient id="vsd-grad-${verdict}" x1="0" x2="0" y1="0" y2="1">
      <stop offset="0%" stop-color="${fillLight}"/>
      <stop offset="100%" stop-color="${fill}"/>
    </linearGradient>
  </defs>
  <rect x="${barX}" y="${barTopY}" width="${barW}" height="${barH}" fill="url(#vsd-grad-${verdict})" stroke="${fill}" stroke-width="0.8"/>
  ${fences}
  ${goalLine}
  ${sdLabel}
  ${verdictBadge}
  <text x="10" y="${mt + ph / 2}" text-anchor="middle" font-size="8" fill="#646e78" transform="rotate(-90,10,${mt + ph / 2})">SD${unitLabel ? " (" + unitLabel + ")" : ""}</text>
</svg>`;
}

export function recoveryPlotSVG(assignedVals: number[], recoveries: number[], cliaError: number, w = 320, h = 220): string {
  if (!recoveries.length) return `<svg width="${w}" height="${h}"></svg>`;
  const cliaP = cliaError * 100;
  const upper = 100 + cliaP, lower = 100 - cliaP;
  const minR = Math.min(...recoveries, lower - 2), maxR = Math.max(...recoveries, upper + 2);
  const minX = Math.min(...assignedVals), maxX = Math.max(...assignedVals);
  const padX = (maxX - minX) * 0.1 || 1;
  const ml = 48, mr = 16, mt = 28, mb = 36;
  const pw = w - ml - mr, ph = h - mt - mb;
  const cx = (v: number) => ml + ((v - (minX - padX)) / (maxX - minX + 2 * padX)) * pw;
  const cy = (v: number) => mt + ph - ((v - minR) / (maxR - minR)) * ph;

  let grid = "";
  for (let i = 0; i <= 4; i++) grid += `<line x1="${ml}" y1="${mt + (i / 4) * ph}" x2="${ml + pw}" y2="${mt + (i / 4) * ph}" stroke="#dde1e6" stroke-width="0.6"/>`;

  const bandH = cy(lower) - cy(upper);
  const band = `<rect x="${ml}" y="${cy(upper)}" width="${pw}" height="${bandH}" fill="#e8f5e9" opacity="0.6"/>`;
  const midLine = `<line x1="${ml}" y1="${cy(100)}" x2="${ml + pw}" y2="${cy(100)}" stroke="#a0a8b0" stroke-width="0.8"/>`;
  const upperLine = `<line x1="${ml}" y1="${cy(upper)}" x2="${ml + pw}" y2="${cy(upper)}" stroke="#dc5050" stroke-width="1.2"/>`;
  const lowerLine = `<line x1="${ml}" y1="${cy(lower)}" x2="${ml + pw}" y2="${cy(lower)}" stroke="#dc5050" stroke-width="1.2"/>`;

  let linePath = "";
  for (let i = 1; i < recoveries.length; i++) linePath += `<line x1="${cx(assignedVals[i-1])}" y1="${cy(recoveries[i-1])}" x2="${cx(assignedVals[i])}" y2="${cy(recoveries[i])}" stroke="#0e8a82" stroke-width="1.2"/>`;
  const dots = recoveries.map((r, i) => `<circle cx="${cx(assignedVals[i])}" cy="${cy(r)}" r="4" fill="#0e8a82" opacity="0.85"/>`).join("");

  return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg" style="background:#f8fafc;border:1px solid #cdd1d6;border-radius:4px">
  <text x="${w / 2}" y="16" text-anchor="middle" font-size="10" font-weight="600" fill="#14141e">Percent Recovery</text>
  <rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="white" stroke="#cdd1d6" stroke-width="0.5"/>
  ${grid}${band}${midLine}${upperLine}${lowerLine}${linePath}${dots}
  <text x="${ml + pw / 2}" y="${h - 4}" text-anchor="middle" font-size="9" fill="#646e78">Assigned Value</text>
  <text x="10" y="${mt + ph / 2}" text-anchor="middle" font-size="9" fill="#646e78" transform="rotate(-90,10,${mt + ph / 2})">% Rec</text>
</svg>`;
}

export function blandAltmanSVG(avgs: number[], pctDiffs: number[], cliaError: number, meanBias: number, instName: string, w = 320, h = 220): string {
  if (!avgs.length) return `<svg width="${w}" height="${h}"></svg>`;
  const cliaP = cliaError * 100;
  const minY = Math.min(...pctDiffs, -cliaP - 2), maxY = Math.max(...pctDiffs, cliaP + 2);
  const minX = Math.min(...avgs), maxX = Math.max(...avgs);
  const padX = (maxX - minX) * 0.1 || 1;
  const ml = 48, mr = 16, mt = 28, mb = 36;
  const pw = w - ml - mr, ph = h - mt - mb;
  const cx = (v: number) => ml + ((v - minX + padX) / (maxX - minX + 2 * padX)) * pw;
  const cy = (v: number) => mt + ph - ((v - minY) / (maxY - minY)) * ph;

  let grid = "";
  for (let i = 0; i <= 4; i++) grid += `<line x1="${ml}" y1="${mt + (i / 4) * ph}" x2="${ml + pw}" y2="${mt + (i / 4) * ph}" stroke="#dde1e6" stroke-width="0.6"/>`;

  const zeroLine = `<line x1="${ml}" y1="${cy(0)}" x2="${ml + pw}" y2="${cy(0)}" stroke="#a0a8b0" stroke-width="0.8"/>`;
  const biasLine = `<line x1="${ml}" y1="${cy(meanBias)}" x2="${ml + pw}" y2="${cy(meanBias)}" stroke="#28a74f" stroke-width="1.2"/>`;
  const upper = `<line x1="${ml}" y1="${cy(cliaP)}" x2="${ml + pw}" y2="${cy(cliaP)}" stroke="#dc5050" stroke-width="1.2"/>`;
  const lower = `<line x1="${ml}" y1="${cy(-cliaP)}" x2="${ml + pw}" y2="${cy(-cliaP)}" stroke="#dc5050" stroke-width="1.2"/>`;
  const dots = avgs.map((a, i) => `<circle cx="${cx(a)}" cy="${cy(pctDiffs[i])}" r="4" fill="#0e8a82" opacity="0.85"/>`).join("");

  return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg" style="background:#f8fafc;border:1px solid #cdd1d6;border-radius:4px">
  <text x="${w / 2}" y="16" text-anchor="middle" font-size="10" font-weight="600" fill="#14141e">Bland-Altman</text>
  <rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="white" stroke="#cdd1d6" stroke-width="0.5"/>
  ${grid}${zeroLine}${biasLine}${upper}${lower}${dots}
  <text x="${ml + pw / 2}" y="${h - 4}" text-anchor="middle" font-size="9" fill="#646e78">Mean of Methods</text>
  <text x="10" y="${mt + ph / 2}" text-anchor="middle" font-size="9" fill="#646e78" transform="rotate(-90,10,${mt + ph / 2})">% Diff</text>
</svg>`;
}

// ─── Method comparison charts, one series per comparison analyzer ─────────────
// BUG-056 (2026-10-15, LW Test Lab Sodium, Fred vs Barney and Wilma): page 1 drew only the first comparison.
// These draw every comparison against the primary on one chart, with a legend. The Bland-Altman difference is
// plotted in the units the acceptance criterion is stated in: percent for a percentage TEa, analyte units for
// an absolute TEa (Sodium ±4 mmol/L). blandAltmanSVG read an absolute 4 as 400% and put its limits off the scale.
const SERIES_COLORS = ["#0e8a82", "#d97706", "#7c3aed", "#2563eb", "#db2777", "#4b5563"];
export type CompSeries = { name: string; x: number[]; y: number[] }; // x = primary values, y = this comparison

// Short legend name: a name saved as "nickname, model" gives its nickname ("Barney, Roche cobas 8000" -> "Barney"); any other
// name prints whole (shared/studyInstrumentNames.ts shortInstrumentName, which the screen's narrative uses too).
function seriesNickname(n: string): string {
  return shortInstrumentName(n);
}

// M1 (2026-12-23): why a censored result failed a level whatever the censoring setting, under the level's name in its row.
function censoredReasonLine(r: { censoredReasons?: string[] }): string {
  return r.censoredReasons?.length ? `<div style="font-size:6.5pt;color:#A12C7B;line-height:1.2">${escapeHtml(r.censoredReasons.join("; "))}</div>` : "";
}

// Legend under the chart title, so it never covers a data point. It wraps to another row when the next name would run
// past the chart's right edge (2026-12-23: "Abbott Alinity c (S/N MU-AC10002)" was cut off), and the chart moves its plot
// down one row height per extra row (legendRows).
const LEGEND_ROW = 9;
function legendItems(series: CompSeries[], xLeft: number, xRight: number): Array<{ x: number; row: number; label: string }> {
  let x = xLeft, row = 0;
  return series.map((sr) => {
    const label = `\u25CF ${sr.name}`;
    const width = label.length * 4.6;
    if (x > xLeft && x + width > xRight) { x = xLeft; row++; }
    const out = { x, row, label };
    x += width + 10;
    return out;
  });
}
function legendRows(series: CompSeries[], xLeft: number, xRight: number): number {
  const items = legendItems(series, xLeft, xRight);
  return items.length ? items[items.length - 1].row + 1 : 1;
}
function legendSVG(series: CompSeries[], xLeft: number, y: number, colorOffset = 0, xRight = Infinity): string {
  return legendItems(series, xLeft, xRight).map((it, i) =>
    `<text x="${it.x}" y="${y + it.row * LEGEND_ROW}" font-size="7.5" fill="${SERIES_COLORS[(i + colorOffset) % SERIES_COLORS.length]}" font-weight="600">${escapeHtml(it.label)}</text>`).join("");
}
let chartClipSeq = 0;

export function scatterSeriesSVG(series: CompSeries[], xLabel: string, title: string, w = 320, h = 220, yLabel = "Comparison analyzers"): string {
  const allX = series.flatMap((sr) => sr.x), allY = series.flatMap((sr) => sr.y);
  if (!allX.length || !allY.length) return `<svg width="${w}" height="${h}"></svg>`;
  const ml = 48, mr = 16, mb = 36;
  const mt = 38 + (legendRows(series, ml, w - 4) - 1) * LEGEND_ROW;
  const clipId = `mcclip${++chartClipSeq}`;
  const pw = w - ml - mr, ph = h - mt - mb;
  const lo = Math.min(...allX, ...allY), hi = Math.max(...allX, ...allY);
  const pad = (hi - lo) * 0.1 || 1;
  const vMin = lo - pad, vMax = hi + pad;
  const cx = (v: number) => ml + ((v - vMin) / (vMax - vMin)) * pw;
  const cy = (v: number) => mt + ph - ((v - vMin) / (vMax - vMin)) * ph;
  let grid = "";
  for (let i = 0; i <= 4; i++) {
    const gx = ml + (i / 4) * pw, gy = mt + (i / 4) * ph;
    grid += `<line x1="${gx}" y1="${mt}" x2="${gx}" y2="${mt + ph}" stroke="#dde1e6" stroke-width="0.6"/>`;
    grid += `<line x1="${ml}" y1="${gy}" x2="${ml + pw}" y2="${gy}" stroke="#dde1e6" stroke-width="0.6"/>`;
  }
  const identity = `<line x1="${cx(vMin)}" y1="${cy(vMin)}" x2="${cx(vMax)}" y2="${cy(vMax)}" stroke="#a0a8b0" stroke-width="1.2"/>`;
  let marks = "";
  series.forEach((sr, i) => {
    const color = SERIES_COLORS[i % SERIES_COLORS.length];
    const n = Math.min(sr.x.length, sr.y.length);
    if (n >= 2) {
      const sl = slopeFn(sr.x.slice(0, n), sr.y.slice(0, n)), ic = interceptFn(sr.x.slice(0, n), sr.y.slice(0, n));
      marks += `<line x1="${cx(vMin)}" y1="${cy(sl * vMin + ic)}" x2="${cx(vMax)}" y2="${cy(sl * vMax + ic)}" stroke="${color}" stroke-width="1.1" stroke-dasharray="4,2"/>`;
    }
    for (let k = 0; k < n; k++) marks += `<circle cx="${cx(sr.x[k])}" cy="${cy(sr.y[k])}" r="3.5" fill="${color}" opacity="0.85"/>`;
  });
  return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg" style="background:#f8fafc;border:1px solid #cdd1d6;border-radius:4px">
  <text x="${w / 2}" y="16" text-anchor="middle" font-size="10" font-weight="600" fill="#14141e">${escapeHtml(title)}</text>
  <rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="white" stroke="#cdd1d6" stroke-width="0.5"/>
  <defs><clipPath id="${clipId}"><rect x="${ml}" y="${mt}" width="${pw}" height="${ph}"/></clipPath></defs>
  ${grid}<g clip-path="url(#${clipId})">${identity}${marks}</g>${legendSVG(series, ml, 29, 0, w - 4)}
  <text x="${ml + pw / 2}" y="${h - 4}" text-anchor="middle" font-size="9" fill="#646e78">${escapeHtml(xLabel)}</text>
  <text x="10" y="${mt + ph / 2}" text-anchor="middle" font-size="9" fill="#646e78" transform="rotate(-90,10,${mt + ph / 2})">${escapeHtml(yLabel)}</text>
</svg>`;
}

export function blandAltmanSeriesSVG(series: CompSeries[], tea: number, absolute: boolean, unit: string, w = 320, h = 220, colorOffset = 0): string {
  const pts = series.map((sr) => {
    const n = Math.min(sr.x.length, sr.y.length);
    const avg: number[] = [], diff: number[] = [];
    for (let k = 0; k < n; k++) {
      avg.push((sr.x[k] + sr.y[k]) / 2);
      diff.push(absolute ? sr.y[k] - sr.x[k] : (sr.x[k] === 0 ? 0 : ((sr.y[k] - sr.x[k]) / sr.x[k]) * 100));
    }
    return { avg, diff, bias: diff.length ? diff.reduce((a, b) => a + b, 0) / diff.length : 0 };
  });
  const allAvg = pts.flatMap((p) => p.avg), allDiff = pts.flatMap((p) => p.diff);
  if (!allAvg.length) return `<svg width="${w}" height="${h}"></svg>`;
  const limit = absolute ? tea : tea * 100;
  const span = Math.max(limit, ...allDiff.map((d) => Math.abs(d))) * 1.25 || 1;
  const minY = -span, maxY = span;
  const minX = Math.min(...allAvg), maxX = Math.max(...allAvg);
  const padX = (maxX - minX) * 0.1 || 1;
  const ml = 48, mr = 16, mb = 36;
  const mt = 38 + (legendRows(series, ml, w - 4) - 1) * LEGEND_ROW;
  const clipId = `mcclip${++chartClipSeq}`;
  const pw = w - ml - mr, ph = h - mt - mb;
  const cx = (v: number) => ml + ((v - minX + padX) / (maxX - minX + 2 * padX)) * pw;
  const cy = (v: number) => mt + ph - ((v - minY) / (maxY - minY)) * ph;
  let grid = "";
  for (let i = 0; i <= 4; i++) grid += `<line x1="${ml}" y1="${mt + (i / 4) * ph}" x2="${ml + pw}" y2="${mt + (i / 4) * ph}" stroke="#dde1e6" stroke-width="0.6"/>`;
  const zeroLine = `<line x1="${ml}" y1="${cy(0)}" x2="${ml + pw}" y2="${cy(0)}" stroke="#a0a8b0" stroke-width="0.8"/>`;
  const upper = `<line x1="${ml}" y1="${cy(limit)}" x2="${ml + pw}" y2="${cy(limit)}" stroke="#dc5050" stroke-width="1.2"/>`;
  const lower = `<line x1="${ml}" y1="${cy(-limit)}" x2="${ml + pw}" y2="${cy(-limit)}" stroke="#dc5050" stroke-width="1.2"/>`;
  let marks = "";
  pts.forEach((p, i) => {
    const color = SERIES_COLORS[(i + colorOffset) % SERIES_COLORS.length];
    marks += `<line x1="${ml}" y1="${cy(p.bias)}" x2="${ml + pw}" y2="${cy(p.bias)}" stroke="${color}" stroke-width="1" stroke-dasharray="3,2"/>`;
    marks += p.avg.map((a, k) => `<circle cx="${cx(a)}" cy="${cy(p.diff[k])}" r="3.5" fill="${color}" opacity="0.85"/>`).join("");
  });
  const yLabel = absolute ? `Difference (${escapeHtml(unit || "units")})` : "% Diff";
  const limitNum = String(Number(limit.toFixed(3))); // 4 -> "4", 7.5 -> "7.5"
  const limitLabel = absolute ? `\u00B1${limitNum} ${escapeHtml(unit || "")}`.trim() : `\u00B1${limitNum}%`;
  return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg" style="background:#f8fafc;border:1px solid #cdd1d6;border-radius:4px">
  <text x="${w / 2}" y="16" text-anchor="middle" font-size="10" font-weight="600" fill="#14141e">Bland-Altman (limits ${limitLabel})</text>
  <rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="white" stroke="#cdd1d6" stroke-width="0.5"/>
  <defs><clipPath id="${clipId}"><rect x="${ml}" y="${mt}" width="${pw}" height="${ph}"/></clipPath></defs>
  ${grid}<g clip-path="url(#${clipId})">${zeroLine}${upper}${lower}${marks}</g>${legendSVG(series, ml, 29, colorOffset, w - 4)}
  <text x="${ml + pw / 2}" y="${h - 4}" text-anchor="middle" font-size="9" fill="#646e78">Mean of Methods</text>
  <text x="10" y="${mt + ph / 2}" text-anchor="middle" font-size="9" fill="#646e78" transform="rotate(-90,10,${mt + ph / 2})">${yLabel}</text>
</svg>`;
}

// Calibration verification recovery chart, one line per analyzer (BUG-058). Plots in the units the acceptance criterion
// is stated in (BUG-059): percent recovery with 100 +/- TEa% for a percentage TEa; the difference from the assigned value
// with +/- TEa for an absolute TEa (Sodium 4 mmol/L), which recoveryPlotSVG drew as +/-400%. x = assigned, y = measured.
export function recoverySeriesSVG(series: CompSeries[], tea: number, absolute: boolean, unit: string, w = 320, h = 220): string {
  const pts = series.map((sr) => {
    const n = Math.min(sr.x.length, sr.y.length);
    const idx = Array.from({ length: n }, (_, k) => k).sort((p, q) => sr.x[p] - sr.x[q]);
    return idx.map((k) => ({ x: sr.x[k], v: absolute ? sr.y[k] - sr.x[k] : (sr.x[k] === 0 ? 100 : (sr.y[k] / sr.x[k]) * 100) }));
  });
  const all = pts.flat();
  if (!all.length) return `<svg width="${w}" height="${h}"></svg>`;
  const center = absolute ? 0 : 100;
  const limit = absolute ? tea : tea * 100;
  const span = Math.max(limit, ...all.map((p) => Math.abs(p.v - center))) * 1.25 || 1;
  const minY = center - span, maxY = center + span;
  const minX = Math.min(...all.map((p) => p.x)), maxX = Math.max(...all.map((p) => p.x));
  const padX = (maxX - minX) * 0.1 || 1;
  const legend = series.length > 1;
  const ml = 48, mr = 16, mb = 36;
  const mt = legend ? 38 + (legendRows(series, ml, w - 4) - 1) * LEGEND_ROW : 28;
  const clipId = `mcclip${++chartClipSeq}`;
  const pw = w - ml - mr, ph = h - mt - mb;
  const cx = (v: number) => ml + ((v - (minX - padX)) / (maxX - minX + 2 * padX)) * pw;
  const cy = (v: number) => mt + ph - ((v - minY) / (maxY - minY)) * ph;
  let grid = "";
  for (let i = 0; i <= 4; i++) grid += `<line x1="${ml}" y1="${mt + (i / 4) * ph}" x2="${ml + pw}" y2="${mt + (i / 4) * ph}" stroke="#dde1e6" stroke-width="0.6"/>`;
  const band = `<rect x="${ml}" y="${cy(center + limit)}" width="${pw}" height="${cy(center - limit) - cy(center + limit)}" fill="#e8f5e9" opacity="0.6"/>`;
  const midLine = `<line x1="${ml}" y1="${cy(center)}" x2="${ml + pw}" y2="${cy(center)}" stroke="#a0a8b0" stroke-width="0.8"/>`;
  const upperLine = `<line x1="${ml}" y1="${cy(center + limit)}" x2="${ml + pw}" y2="${cy(center + limit)}" stroke="#dc5050" stroke-width="1.2"/>`;
  const lowerLine = `<line x1="${ml}" y1="${cy(center - limit)}" x2="${ml + pw}" y2="${cy(center - limit)}" stroke="#dc5050" stroke-width="1.2"/>`;
  let marks = "";
  pts.forEach((p, i) => {
    const color = SERIES_COLORS[i % SERIES_COLORS.length];
    for (let k = 1; k < p.length; k++) marks += `<line x1="${cx(p[k - 1].x)}" y1="${cy(p[k - 1].v)}" x2="${cx(p[k].x)}" y2="${cy(p[k].v)}" stroke="${color}" stroke-width="1.2"/>`;
    marks += p.map((q) => `<circle cx="${cx(q.x)}" cy="${cy(q.v)}" r="4" fill="${color}" opacity="0.85"/>`).join("");
  });
  const limitNum = String(Number(limit.toFixed(3)));
  const title = absolute ? `Difference from Assigned (limits \u00B1${limitNum} ${escapeHtml(unit || "")})`.replace(" )", ")") : "Percent Recovery";
  const yLabel = absolute ? `Difference (${escapeHtml(unit || "units")})` : "% Rec";
  return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg" style="background:#f8fafc;border:1px solid #cdd1d6;border-radius:4px">
  <text x="${w / 2}" y="16" text-anchor="middle" font-size="10" font-weight="600" fill="#14141e">${title}</text>
  <rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="white" stroke="#cdd1d6" stroke-width="0.5"/>
  <defs><clipPath id="${clipId}"><rect x="${ml}" y="${mt}" width="${pw}" height="${ph}"/></clipPath></defs>
  ${grid}<g clip-path="url(#${clipId})">${band}${midLine}${upperLine}${lowerLine}${marks}</g>${legend ? legendSVG(series, ml, 29, 0, w - 4) : ""}
  <text x="${ml + pw / 2}" y="${h - 4}" text-anchor="middle" font-size="9" fill="#646e78">Assigned Value</text>
  <text x="10" y="${mt + ph / 2}" text-anchor="middle" font-size="9" fill="#646e78" transform="rotate(-90,10,${mt + ph / 2})">${yLabel}</text>
</svg>`;
}

// ─── Residual plot (B14e) ─────────────────────────────────────────────────────
// Each point's difference from the fitted line against concentration, with the zero line. The y axis is symmetric
// about zero so a lean to one side shows.
export function residualSVG(points: { x: number; residual: number }[], title: string, xLabel: string, w = 320, h = 200): string {
  if (!points.length) return `<svg width="${w}" height="${h}"></svg>`;
  const ml = 48, mr = 16, mt = 28, mb = 36;
  const pw = w - ml - mr, ph = h - mt - mb;
  const xs = points.map((p) => p.x);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const padX = (maxX - minX) * 0.1 || 1;
  const span = Math.max(...points.map((p) => Math.abs(p.residual))) * 1.25 || 1;
  const cx = (v: number) => ml + ((v - (minX - padX)) / (maxX - minX + 2 * padX)) * pw;
  const cy = (v: number) => mt + ph - ((v + span) / (2 * span)) * ph;
  let grid = "";
  for (let i = 0; i <= 4; i++) grid += `<line x1="${ml}" y1="${mt + (i / 4) * ph}" x2="${ml + pw}" y2="${mt + (i / 4) * ph}" stroke="#dde1e6" stroke-width="0.6"/>`;
  const ticks = [span / 1.25, 0, -span / 1.25].map((v) => `<text x="${ml - 4}" y="${cy(v) + 3}" text-anchor="end" font-size="7" fill="${MUTED}">${sf(v, 3)}</text>`).join("")
    + xAxisTicks(minX, maxX, cx, mt + ph);
  const zero = `<line x1="${ml}" y1="${cy(0)}" x2="${ml + pw}" y2="${cy(0)}" stroke="#646e78" stroke-width="1.2"/>`;
  const dots = points.map((p) => `<circle cx="${cx(p.x)}" cy="${cy(p.residual)}" r="3.5" fill="#0e8a82" opacity="0.85"/>`).join("");
  return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg" style="background:#f8fafc;border:1px solid #cdd1d6;border-radius:4px">
  <text x="${w / 2}" y="16" text-anchor="middle" font-size="10" font-weight="600" fill="#14141e">${escapeHtml(title)}</text>
  <rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="white" stroke="#cdd1d6" stroke-width="0.5"/>
  ${grid}${zero}${ticks}${dots}
  <text x="${ml + pw / 2}" y="${h - 4}" text-anchor="middle" font-size="9" fill="#646e78">${escapeHtml(xLabel)}</text>
  <text x="10" y="${mt + ph / 2}" text-anchor="middle" font-size="9" fill="#646e78" transform="rotate(-90,10,${mt + ph / 2})">Residual</text>
</svg>`;
}

// Three labelled ticks under a chart's x axis: the lowest, middle and highest values plotted.
function xAxisTicks(minX: number, maxX: number, cx: (v: number) => number, y: number): string {
  const vals = minX === maxX ? [minX] : [minX, (minX + maxX) / 2, maxX];
  const digits = Math.abs(maxX) >= 100 ? 0 : Math.abs(maxX) >= 10 ? 1 : 2;
  return vals.map((v) => `<text x="${cx(v)}" y="${y + 10}" text-anchor="middle" font-size="7" fill="${MUTED}">${sf(v, digits)}</text>`).join("");
}

// ─── Precision profile (B14e) ─────────────────────────────────────────────────
// CV (or SD) of each level against its mean, joined in order of concentration, with the laboratory's limit as a dashed
// red line when the study has one.
export function precisionProfileSVG(profile: PrecisionProfile, metric: "cv" | "sd", w = 320, h = 200): string {
  const rows = profile.rows;
  if (rows.length < 2) return `<svg width="${w}" height="${h}"></svg>`;
  const unitTxt = profile.unit ? ` (${profile.unit})` : "";
  const limit = metric === "cv" ? profile.cvLimit : profile.sdLimit;
  const vals = rows.map((r) => (metric === "cv" ? r.cv : r.sd));
  const ml = 48, mr = 16, mt = 28, mb = 36;
  const pw = w - ml - mr, ph = h - mt - mb;
  const minX = Math.min(...rows.map((r) => r.mean)), maxX = Math.max(...rows.map((r) => r.mean));
  const padX = (maxX - minX) * 0.1 || 1;
  const maxY = Math.max(...vals, limit ?? 0) * 1.2 || 1;
  const cx = (v: number) => ml + ((v - (minX - padX)) / (maxX - minX + 2 * padX)) * pw;
  const cy = (v: number) => mt + ph - (v / maxY) * ph;
  let grid = "";
  for (let i = 0; i <= 4; i++) {
    const v = (maxY * i) / 4;
    grid += `<line x1="${ml}" y1="${cy(v)}" x2="${ml + pw}" y2="${cy(v)}" stroke="#dde1e6" stroke-width="0.6"/><text x="${ml - 4}" y="${cy(v) + 3}" text-anchor="end" font-size="7" fill="${MUTED}">${sf(v, metric === "cv" ? 1 : 3)}</text>`;
  }
  let path = "";
  for (let i = 1; i < rows.length; i++) path += `<line x1="${cx(rows[i - 1].mean)}" y1="${cy(vals[i - 1])}" x2="${cx(rows[i].mean)}" y2="${cy(vals[i])}" stroke="#1e3a8a" stroke-width="1.2"/>`;
  const dots = rows.map((r, i) => `<circle cx="${cx(r.mean)}" cy="${cy(vals[i])}" r="3.5" fill="#1e3a8a" opacity="0.9"/>`).join("");
  const limitLine = limit != null
    ? `<line x1="${ml}" y1="${cy(limit)}" x2="${ml + pw}" y2="${cy(limit)}" stroke="#dc5050" stroke-width="1.2" stroke-dasharray="4,2"/><text x="${ml + pw - 2}" y="${cy(limit) - 3}" text-anchor="end" font-size="7" fill="#dc5050">Limit ${metric === "cv" ? `${sf(limit, 1)}%` : sf(limit, 3)}</text>`
    : "";
  const title = metric === "cv" ? "Precision Profile: CV by Concentration" : "Precision Profile: SD by Concentration";
  const yLabel = metric === "cv" ? "CV (%)" : `SD${unitTxt}`;
  return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg" style="background:#f8fafc;border:1px solid #cdd1d6;border-radius:4px">
  <text x="${w / 2}" y="16" text-anchor="middle" font-size="10" font-weight="600" fill="#14141e">${title}</text>
  <rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="white" stroke="#cdd1d6" stroke-width="0.5"/>
  ${grid}${limitLine}${path}${dots}${xAxisTicks(minX, maxX, cx, mt + ph)}
  <text x="${ml + pw / 2}" y="${h - 4}" text-anchor="middle" font-size="9" fill="#646e78">Mean${escapeHtml(unitTxt)}</text>
  <text x="10" y="${mt + ph / 2}" text-anchor="middle" font-size="9" fill="#646e78" transform="rotate(-90,10,${mt + ph / 2})">${escapeHtml(yLabel)}</text>
</svg>`;
}

// The precision profile block for the PDF's continuation pages: both charts and the table beneath them.
function precisionProfileHTML(results: any): string {
  const profile = precisionProfile(results);
  if (!profile) return "";
  const unit = profile.unit ? ` ${escapeHtml(profile.unit)}` : "";
  const limitNote = [
    profile.cvLimit != null ? `CV limit ${sf(profile.cvLimit, 1)}%` : "",
    profile.sdLimit != null ? `SD limit ${sf(profile.sdLimit, 3)}${unit} (2 SD within ${sf(profile.sdLimit * 2, 3)}${unit})` : "",
  ].filter(Boolean).join("; ");
  const rows = profile.rows.map((r, i) => `<tr class="${i % 2 === 1 ? "stripe" : ""}"><td>${escapeHtml(r.levelName)}</td><td class="text-right">${r.n}</td><td class="text-right">${sf(r.mean, 3)}</td><td class="text-right">${sf(r.sd, 3)}</td><td class="text-right">${sf(r.cv, 2)}%</td><td class="text-right ${r.passFail === "Pass" ? "pass" : "fail"}">${r.passFail}</td></tr>`).join("");
  return `
    <hr class="divider" style="margin-top:8px">
    <div class="section-label">Precision Profile</div>
    <div class="charts">${precisionProfileSVG(profile, "cv")}${precisionProfileSVG(profile, "sd")}</div>
    <table style="font-size:8pt">
      <thead><tr><th>Level</th><th class="text-right">N</th><th class="text-right">Mean</th><th class="text-right">SD</th><th class="text-right">CV</th><th class="text-right">Pass?</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div style="font-size:6.5pt;color:${MUTED};margin-top:3px">Levels in order of concentration. ${limitNote ? `Laboratory limit: ${limitNote}.${profile.cvLimit != null && profile.sdLimit != null ? " A level meets the criterion when its CV is within the CV limit or its SD is within the SD limit." : ""}` : "No laboratory limit is drawn: the study has none in these terms."}</div>`;
}

// ─── Color helpers ────────────────────────────────────────────────────────────
const TEAL   = "#0e8a82";
const PASS   = "#28a74f";
const FAIL   = "#c8323c";
const MUTED  = "#646e78";
const DARK   = "#14141e";

// ─── TEa display helper (absolute vs percentage, with dual-criterion support) ─
export function teaDisplayStr(study: Study): string {
  const isAbsolute = (study as any).teaIsPercentage === 0 || (study as any).tea_is_percentage === 0;
  const absFloor = (study as any).cliaAbsoluteFloor ?? (study as any).clia_absolute_floor ?? null;
  const absUnit = (study as any).cliaAbsoluteUnit ?? (study as any).clia_absolute_unit ?? '';
  if (isAbsolute && absFloor == null) {
    const unit = (study as any).teaUnit || (study as any).tea_unit || '';
    return `\u00B1${study.cliaAllowableError} ${unit}`.trim();
  }
  const pctStr = `\u00B1${(study.cliaAllowableError * 100).toFixed(1)}%`;
  if (absFloor != null && !isAbsolute) {
    return `${pctStr} or \u00B1${absFloor} ${absUnit} (greater)`.trim();
  }
  return pctStr;
}
function isAbsoluteTea(study: Study): boolean {
  return (study as any).teaIsPercentage === 0 || (study as any).tea_is_percentage === 0;
}

// ─── CFR URL map ──────────────────────────────────────────────────────────────
const CFR_URLS: Record<string, string> = {
  // Subpart I (PT-analyte sections)
  "42 CFR §493.927": "https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-I/section-493.927",
  "42 CFR §493.931": "https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-I/section-493.931",
  "42 CFR §493.933": "https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-I/section-493.933",
  "42 CFR §493.937": "https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-I/section-493.937",
  "42 CFR §493.941": "https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-I/section-493.941",
  "42 CFR §493.959": "https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-I/section-493.959",
  // Subpart K (quality-system regs -- page-1 references block).
  // Note on §493.1213: this section is "Condition: Toxicology", not a verification
  // authority. Kept here only so an existing reference to it links to the real
  // section page. The invalid §493.1213(b)(2) variant was removed; that paragraph
  // structure does not exist in the current CFR.
  "42 CFR §493.1213":          "https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-K/section-493.1213",
  "42 CFR §493.1253(b)(2)":    "https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-K/section-493.1253",
  "42 CFR §493.1253(b)(2)(i)": "https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-K/section-493.1253",
  "42 CFR §493.1253(b)(2)(ii)":"https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-K/section-493.1253",
  "42 CFR §493.1253(b)(2)(iii)":"https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-K/section-493.1253",
  "42 CFR §493.1253(b)(1)":    "https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-K/section-493.1253",
  "42 CFR §493.1255":          "https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-K/section-493.1255",
  "42 CFR §493.1255(b)":       "https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-K/section-493.1255",
  "42 CFR §493.1255(b)(3)":    "https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-K/section-493.1255",
  "42 CFR §493.1256":          "https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-K/section-493.1256",
  "42 CFR §493.1271":          "https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-K/section-493.1271",
  "42 CFR §493.1271(a)":       "https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-K/section-493.1271",
  "42 CFR §493.1271(b)":       "https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-K/section-493.1271",
  "42 CFR §493.1281":          "https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-K/section-493.1281",
};

// ─── Shared CSS ───────────────────────────────────────────────────────────────
const CSS = `
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; font-size: 9pt; color: ${DARK}; background: white; }
  @page { size: letter; margin: 14mm 15mm 18mm 15mm; }

  /* Header */
  .report-header { display: flex; justify-content: space-between; align-items: flex-end; padding-bottom: 6px; border-bottom: 1px solid #d2d7dc; margin-bottom: 8px; }
  .logo { font-size: 18pt; font-weight: 700; color: ${TEAL}; line-height: 1; }
  .logo-sub { font-size: 7.5pt; color: ${MUTED}; margin-top: 2px; }
  .header-right { text-align: right; font-size: 8pt; color: ${MUTED}; }
  .report-title { font-size: 11pt; font-weight: 700; text-align: center; margin: 6px 0 2px; }
  .report-title-sub { font-size: 7pt; text-align: center; color: ${MUTED}; margin-bottom: 8px; }
  .section-heading { font-size: 13pt; font-weight: 700; color: ${DARK}; margin: 4px 0 6px; }

  /* Charts */
  .charts { display: flex; gap: 8px; margin-bottom: 10px; }
  .charts svg { flex: 1; }

  /* Tables */
  .section-label { font-size: 8.5pt; font-weight: 700; text-align: center; color: ${DARK}; margin: 8px 0 4px; }
  .divider { border: none; border-top: 1px solid #d2d7dc; margin: 6px 0; }
  table { width: 100%; border-collapse: collapse; font-size: 8pt; }
  th { background: #f0f2f5; color: ${MUTED}; font-weight: 700; padding: 3px 6px; font-size: 7.5pt; }
  td { padding: 2.5px 6px; }
  tr.stripe { background: #fafbfd; }
  .text-right { text-align: right; }
  .text-center { text-align: center; }
  .pass { color: ${PASS}; font-weight: 600; }
  .fail { color: ${FAIL}; font-weight: 600; }
  .warn { color: #d97706; font-weight: 600; }
  .teal-link { color: ${TEAL}; font-weight: 700; text-decoration: underline; }

  /* Eval + verdict */
  .eval-section { margin-top: 4px; }
  .eval-title { font-size: 10pt; font-weight: 700; text-align: center; margin-bottom: 3px; }
  .eval-text { font-size: 7.5pt; line-height: 1.4; margin-bottom: 6px; }
  .verdict { border-radius: 4px; padding: 7px 12px; text-align: center; font-size: 9pt; font-weight: 700; color: white; }
  .verdict.pass-bg { background: ${PASS}; }
  .verdict.fail-bg { background: ${FAIL}; }

  /* Signature block - always on page 1 */
  .signature-block { margin-top: 20px; }
  .accepted-label { font-size: 9pt; font-weight: 700; margin-bottom: 8px; }
  .sig-lines { display: flex; gap: 40px; }
  .sig-line { flex: 1; }
  .sig-line .line { border-bottom: 1px solid ${DARK}; height: 24px; margin-bottom: 3px; }
  .sig-line .label { font-size: 7.5pt; color: ${MUTED}; }
  .sig-date { flex: 0 0 30%; }

  /* Supporting data page - flow naturally onto stats page if room, else fresh page as a whole unit */
  .supporting-page { page-break-before: auto; page-break-inside: avoid; break-inside: avoid; margin-top: 8px; }
  .supporting-title { font-size: 11pt; font-weight: 700; text-align: center; margin-bottom: 8px; }
  .supporting-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0 24px; }
  .spec-section-label { font-size: 8pt; font-weight: 700; margin-bottom: 6px; color: ${DARK}; }
  .spec-row { display: flex; justify-content: space-between; font-size: 7.5pt; margin-bottom: 4px; }
  .spec-label { color: ${MUTED}; }
  .spec-value { font-weight: 500; text-align: right; max-width: 60%; }

  /* Statistical table page break */
  .stats-section { page-break-before: always; }

  /* Footer rendered via Puppeteer displayHeaderFooter - hidden from body */
  .footer { display: none; }
  .page-num { display: none; }

  /* Two-col supporting stats */
  .supp-stats { display: grid; grid-template-columns: 1fr 1fr; gap: 2px 0; font-size: 8pt; margin-bottom: 6px; }
  .supp-stats .key { color: ${MUTED}; font-weight: 700; }
  .supp-stats .val { }

  /* 2026-06-09 (overnight session 5/11): DRAFT watermark for studies
     in lifecycle_state='draft'. Applied as a fixed pseudo-element on
     body via a draft-mode class flipped by the renderer caller. */
  body.draft-mode::before {
    content: "DRAFT";
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%) rotate(-30deg);
    font-size: 130pt;
    font-weight: 900;
    color: rgba(220, 80, 80, 0.10);
    z-index: 9999;
    pointer-events: none;
    letter-spacing: 8pt;
  }

  /* Key Stats summary card grid -- used by Linearity, Reportable Range,
     Reference Interval, Cal Ver compact summary renderers. Authored
     2026-06-10 (Michael L feedback on co2 Linearity PDF): the class
     names existed in the renderers since the original cal_ver split
     but the matching CSS was never added, so the cards collapsed to
     a vertical list of label/value lines (one div per row, falling
     back to display:block). The 4-column responsive grid below
     surfaces them as the surveyor-friendly card row the original
     authors intended. */
  .key-stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin: 6px 0; }
  .stat-item { display: flex; flex-direction: column; padding: 6px 8px; background: #f8fafc; border: 1px solid #e5e7eb; border-radius: 4px; }
  .stat-label { font-size: 6.5pt; color: ${MUTED}; text-transform: uppercase; letter-spacing: 0.4px; margin-bottom: 2px; }
  .stat-value { font-size: 10pt; font-weight: 700; color: ${DARK}; line-height: 1.2; word-break: break-word; }
  .stat-value.pass { color: ${PASS}; }
  .stat-value.fail { color: ${FAIL}; }
`;

// ─── Instrument display helpers ──────────────────────────────────────────────
// Builds the instrument string for reports using VeritaMap-linked data when available.
// Compact format for page headers: "Model (Nickname)" -- omits S/N to save vertical space
// BUG-056: every analyzer on the study, not only the first (a three-analyzer correlation named only the primary).
function instrumentDisplayEntries(study: Study): Array<{ model: string; nickname: string | null; serial_number: string | null }> {
  const display = (study as any)._instrumentDisplay as Record<string, { model: string; nickname: string | null; serial_number: string | null }> | undefined;
  if (!display) return [];
  return Object.keys(display).sort((a, b) => Number(a) - Number(b)).map((k) => display[k]).filter(Boolean);
}
// With no VeritaMap links, the study's own names, each readable, "; " between them (M6).
function savedNamesList(study: Study): string[] {
  try { const n = JSON.parse((study as any).instruments || "[]"); return Array.isArray(n) ? n.map(String).filter((x) => x.trim()) : []; } catch { return []; }
}
function instrumentDisplayInline(study: Study): string {
  const entries = instrumentDisplayEntries(study);
  if (entries.length === 0) { const names = savedNamesList(study); return names.length ? escapeHtml(instrumentListText(names)) : study.instrument; }
  if (entries.length === 1) {
    const d = entries[0];
    return d.nickname ? `${d.model} (${d.nickname})` : d.model;
  }
  // Same-model analyzers collapse to one model name with what tells each apart: its nickname, else its serial number
  // ("Roche cobas 8000 (c702 module) (Fred, Barney, Wilma)", "Abbott Alinity c (S/N MU-AC10001, S/N MU-AC10002)").
  // 2026-12-23: two Alinity c analyzers with serials and no nicknames printed as one "Abbott Alinity c". One with neither
  // is still counted, so the header never reads as fewer analyzers than the study holds.
  const byModel = new Map<string, typeof entries>();
  for (const d of entries) byModel.set(d.model, [...(byModel.get(d.model) || []), d]);
  return Array.from(byModel.entries()).map(([model, group]) => {
    // The only analyzer of its model needs nothing to tell it apart: its nickname, as before, and no serial.
    if (group.length === 1) return group[0].nickname ? `${model} (${group[0].nickname})` : model;
    const named = group.map((d) => d.nickname || (d.serial_number ? `S/N ${d.serial_number}` : null)).filter((l): l is string => !!l);
    const unnamed = group.length - named.length;
    if (!named.length) return `${model} (${group.length} analyzers)`;
    return `${model} (${named.join(", ")}${unnamed ? ` and ${unnamed} more` : ""})`;
  }).join("; ");
}

// An instrument name from study.instruments as page 1 prints it (M6, 2026-12-23): a name saved in the older "nickname, model"
// form reads "nickname (model)", the order the screen and a new column name ("nickname (model, S/N ...)") use, so a list never
// reads it as two analyzers. It printed "model (nickname)" before. Any other name prints as it is.
function abbreviateInstrumentName(name: string): string {
  return readableInstrumentName(name);
}

// Multi-line format for supporting data: "Model (Nickname)\nS/N: serial" or "Model\nS/N: serial"
function instrumentDisplayMultiline(study: Study): string {
  const entries = instrumentDisplayEntries(study);
  if (entries.length === 0) { const names = savedNamesList(study); return names.length ? names.map((n) => escapeHtml(readableInstrumentName(n))).join("<br/>") : study.instrument; }
  return entries.map((d) => {
    const line1 = d.nickname ? `${d.model} (${d.nickname})` : d.model;
    return d.serial_number ? `${line1}<br/>S/N: ${d.serial_number}` : line1;
  }).join("<br/>");
}

// ─── Shared header HTML ───────────────────────────────────────────────────────
function headerHTML(study: Study, cliaNumber?: string): string {
  const typeLabelMap: Record<string, string> = {
    cal_ver: "Calibration Verification (CLSI EP06)",
    cal_ver_correlation: CAL_VER_CORRELATION_TITLE,
    precision: "Precision Verification (EP15)",
    method_comparison: "Correlation / Method Comparison",
    lot_to_lot: "Reagent Lot Verification (CLSI EP26)",
    ref_interval: "Reference Range Verification",
    pt_coag: "PT/INR Geometric Mean Calculator (CLSI H47)",
    qc_range: "QC Lot Verification (CLSI C24-Ed4)",
    multi_analyte_coag: "Multi-Analyte Lot Comparison (Coag)",
    sensitivity: "Sensitivity Verification (EP17)",
    manual_diff: "Manual Differential (Rümke 95% CI, CLSI H20)",
    heparin_range: "Heparin Therapeutic Range, aPTT vs Anti-Xa (Brill-Edwards)",
    linearity: "Calibration Verification / Linearity (CLSI EP06)",
    reportable_range: "Reportable Range Verification (CLSI EP06)",
    accuracy_bias: "Accuracy / Bias (CLSI EP15-A3)",
    carryover: "Carryover (CLSI EP10-A3)",
  };
  // Neutral fallback so a future unmapped study type is never silently mislabeled
  // as "Correlation / Method Comparison" (the recurring header bug, e.g. manual_diff).
  const typeLabel = typeLabelMap[study.studyType] || "VeritaCheck Verification Study";
  const cliaLine = cliaNumber ? `<div style="font-size:8pt;color:#555;margin-top:2px;">CLIA: ${cliaNumber}</div>` : `<div style="font-size:8pt;color:#999;margin-top:2px;">CLIA: Not on file - enter your CLIA number in account settings</div>`;
  const labName = (study as any)._labName;
  const labLine = labName ? `<div style="font-size:8.5pt;font-weight:600;color:#28251D;margin-top:1px;">${labName}</div>` : "";
  // 2026-06-09 (overnight session 5/11): DRAFT watermark for studies
  // in lifecycle_state='draft'. Fixed-position overlay rotated -30deg
  // across the page. Inline style so we do not depend on flipping a
  // body class across many build functions.
  const lifecycleState = (study as any).lifecycle_state || (study as any).lifecycleState;
  const draftOverlay = lifecycleState === "draft" ? `
    <div style="position:fixed;top:50%;left:50%;transform:translate(-50%,-50%) rotate(-30deg);font-size:130pt;font-weight:900;color:rgba(220,80,80,0.10);z-index:9999;pointer-events:none;letter-spacing:8pt;">DRAFT</div>
  ` : "";
  return draftOverlay + `
  <div class="report-header">
    <div>
      <div class="logo">VeritaAssure\u00AE</div>
      <div class="logo-sub">by Veritas Lab Services - veritaslabservices.com</div>
      ${labLine}
      ${cliaLine}
    </div>
    <div class="header-right">${Math.max(instrumentDisplayEntries(study).length, savedNamesList(study).length) > 1 ? "Instruments" : "Instrument"}: ${instrumentDisplayInline(study)}</div>
  </div>
  <div class="report-title">${typeLabel} - ${study.testName}</div>
  <hr class="divider">`;
}

// ─── Supporting data page HTML ────────────────────────────────────────────────
// BUG-022 follow-up (2026-10-10, Michael Q63): qualitative and semi-quantitative correlations are judged on agreement,
// not on a TEa, so their spec block states the study's own acceptance rule and scale instead of the quantitative rows.
type AgreementSpec = { kind: "qualitative" | "semi_quantitative"; thresholdPct: number; scale: string[] };
// The Supporting Data page's Study Type row. It was a ternary chain with no pt_coag, qc_range or multi_analyte_coag
// entry, so those three printed the last branch, "Method Comparison: Multi-Instrument Correlation" (BUG-147, PT/INR PDF
// page 4). Existing labels are kept word for word; the three use the header's names, and an unmapped type gets the
// header's neutral name instead of another study's.
const SUPPORTING_STUDY_TYPE_LABEL: Record<string, string> = {
  cal_ver_correlation: CAL_VER_CORRELATION_TITLE,
  cal_ver: "Calibration Verification (CLSI EP06)",
  precision: "Precision Verification (EP15)",
  lot_to_lot: "Reagent Lot Verification (CLSI EP26)",
  ref_interval: "Reference Range Verification",
  sensitivity: "Analytical Sensitivity (CLSI EP17-A2)",
  accuracy_bias: "Accuracy / Bias: Single Instrument vs Target (CLSI EP15-A3)",
  linearity: "Linearity (CLSI EP06)",
  reportable_range: "Reportable Range (CLIA §493.1255)",
  manual_diff: "Manual Differential (Rümke 95% CI, CLSI H20)",
  method_comparison: "Method Comparison: Multi-Instrument Correlation (CLSI EP09 + EP15-A3)",
  pt_coag: "PT/INR Geometric Mean Calculator (CLSI H47)",
  qc_range: "QC Lot Verification (CLSI C24-Ed4)",
  multi_analyte_coag: "Multi-Analyte Lot Comparison (Coag)",
};

// Study types whose form sets its own criterion and never reads the shared criterion picker (PT/INR, QC Lot Verification,
// multi-analyte coag, reference range, carryover and sensitivity; shared/studyCriterion.ts FIXED_CRITERION_TYPES): the
// cliaPresetLabel saved with them is whatever the picker held, ALT/SGPT unless someone changed it, so it is never printed
// (BUG-147). printedPresetLabel decides that, and leaves out a label whose preset isn't the stored criterion (Q275 = 1).

// The criterion a PT/INR study used: each comparison module that ran, with its own TEa. Module 1 verifies the
// reference intervals and uses none, so a study with no comparison module used none.
function ptCoagCriterionText(module2: any, module3: any): string {
  const pct = (t: unknown) => (typeof t === "number" && Number.isFinite(t) ? `±${(t * 100).toFixed(1)}%` : "-");
  const used = [module2 ? `Module 2: ${pct(module2.tea)}` : "", module3 ? `Module 3: ${pct(module3.tea)}` : ""].filter(Boolean);
  return used.length ? used.join("; ") : "None: no comparison module was performed (Module 1 verifies the reference intervals)";
}

// ownCriterion: the criterion a study type that sets its own reports it used (PT/INR); it replaces the saved TEa and
// its preset label, and the Allowable Systematic Error row, which such a study does not have.
function supportingPageHTML(study: Study, instrumentNames: string[], agreement?: AgreementSpec, ownCriterion?: string): string {
  const teaStr = teaDisplayStr(study);
  // Same resolution as the narrative: explicit study.cfr override, else the
  // analyte's CLIA subspecialty section (hematology -> §493.941), else §493.931.
  const cfr = (study as any).cfr || cfrSectionForTestName(study.testName);
  const cfrUrl = CFR_URLS[cfr] || "https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493/subpart-I/section-493.931";

  const standing = criterionStanding(study.testName, study as any);
  const isCanonical = standing.kind === "clia_tea";
  const criterionRowLabel = isCanonical
    ? "Adopted Acceptance Criterion (TEa)"
    : standing.kind === "lab_set_not_regulated"
    ? "Lab-Set Internal Goal (no CLIA TEa)"
    : "Lab-Set Internal Goal";
  const cfrReferenceLabel = isCanonical
    ? "CFR Reference (PT TEa, adopted)"
    : "Source";
  const cfrReferenceValue = isCanonical
    ? `<a href="${cfrUrl}" class="teal-link">${cfr}</a>`
    : standing.kind === "lab_set_regulated"
    ? `Laboratory-defined per director or designee policy. CLIA PT criterion for this analyte: ${standing.row.criteria} (<a href="${CFR_URLS[standing.section] || cfrUrl}" class="teal-link">${standing.section}</a>).`
    : standing.kind === "lab_set_not_regulated"
    ? "Laboratory-defined per director or designee policy. No CLIA PT criterion exists for this analyte under 42 CFR §493 Subpart I."
    : "Laboratory-defined per director or designee policy. This test name was not matched to a CLIA PT criterion in 42 CFR §493 Subpart I.";
  // Append the picked CLIA preset name to the criterion row so a preset
  // crosswire (e.g. picking pCO2 8% / 5 mm Hg thinking it was Carbon Dioxide
  // 20%) is visible at report-review time. Customer report 2026-06-04.
  // NULL on legacy studies = render the value alone (the old way).
  const presetLabel: string | null = printedPresetLabel(study, CLIA_PRESETS);
  const teaStrWithPreset = presetLabel ? `${teaStr} (${presetLabel})` : teaStr;
  const specs: any[][] = [
    ["Study Type", SUPPORTING_STUDY_TYPE_LABEL[study.studyType] || "VeritaCheck Verification Study"],
    ["Test Name", study.testName],
    [criterionRowLabel, ownCriterion ?? teaStrWithPreset],
    [cfrReferenceLabel, cfrReferenceValue],
    ...(ownCriterion === undefined ? [["Allowable Systematic Error", teaStr]] : []),
  ];
  if (agreement) {
    const semi = agreement.kind === "semi_quantitative";
    const c1281 = "42 CFR §493.1281";
    specs.splice(0, specs.length,
      ["Study Type", semi ? "Correlation / Method Comparison: Semi-Quantitative (Grade Agreement)" : "Correlation / Method Comparison: Qualitative (Categorical Agreement)"],
      ["Test Name", escHtml(study.testName)],
      ["Acceptance Criterion", semi ? `≥${agreement.thresholdPct}% of samples within ±1 grade` : `≥${agreement.thresholdPct}% overall agreement`],
      [semi ? "Grade Scale" : "Categories", escHtml(agreement.scale.join(", ")) || "-"],
      ["CFR Reference", `<a href="${CFR_URLS[c1281]}" class="teal-link">${c1281}</a> (comparison of test results)`],
    );
  }
  // Phase 2 parity: surface optional precision-study inputs in User
  // Specifications so the supporting data table matches EE's panel when the
  // operator entered a vendor SD goal or a target mean.
  if (study.studyType === "precision") {
    const vSD = (study as any).vendorSd ?? (study as any).vendor_sd;
    const vConc = (study as any).vendorSdConcentration ?? (study as any).vendor_sd_concentration;
    const tMean = (study as any).targetMean ?? (study as any).target_mean;
    const tCV = (study as any).targetCv ?? (study as any).target_cv;
    if (vSD != null) {
      specs.push(["Precision Verification Goal", "Vendor SD"]);
      specs.push(["Within-Run SD (Vendor)", String(vSD)]);
      if (vConc != null) specs.push(["Concentration at Vendor SD", String(vConc)]);
    }
    if (tMean != null) specs.push(["Target Mean", String(tMean)]);
    if (tCV != null) specs.push(["Target CV", `${tCV}%`]);
    // EE Day 2 QC traceability rows.
    const controlLot = (study as any).controlLot ?? (study as any).control_lot;
    const reagentLot = (study as any).reagentLot ?? (study as any).reagent_lot;
    const comment = (study as any).comment;
    const resultUnits = (study as any).resultUnits ?? (study as any).result_units;
    if (resultUnits) specs.push(["Units", String(resultUnits)]);
    if (controlLot) specs.push(["Control Lot", String(controlLot)]);
    if (reagentLot) specs.push(["Reagent Lot", String(reagentLot)]);
    if (comment) specs.push(["Comment", String(comment)]);
    // EE Day 3: link to the standalone Report Interpretation Guide so the
    // PDF stays compact while educational content lives at a stable URL.
    specs.push([
      "Report Interpretation Guide",
      `<a href="https://www.veritaslabservices.com/resources/precision-verification-report-interpretation-guide" class="teal-link">veritaslabservices.com/resources/precision-verification-report-interpretation-guide</a>`,
    ]);
  }
  const supporting = [
    ["Analyst", study.analyst],
    ["Date", study.date],
    ["Instrument(s)", instrumentDisplayMultiline(study)],
    ["Test Methods", instrumentNames.join(", ")],
    ["Generated by", "VeritaCheck\u00AE · Veritas Lab Services"],
  ];

  // Correlation run details (2026-10-26): specimen type, units, each analyzer's reagent/calibrator lot and date run,
  // comment, before "Generated by". On the Supporting Data page, after the director's review block, so page 1 is unchanged.
  if (hasRunDetails(study.studyType)) {
    const runRows = runDetailRows(study as any, instrumentNames);
    supporting.splice(supporting.length - 1, 0, ...runRows.map(([k, v]) => [escHtml(k), escHtml(v)]));
  }
  // BUG-158: the lots a lot-to-lot or PT/INR Module 3 study was run on, with their expiration dates, before
  // "Generated by". On this page, after the director's review block, so page 1 is unchanged.
  const lotRows = studyLotRows(study as any);
  if (lotRows.length) supporting.splice(supporting.length - 1, 0, ...lotRows.map(([k, v]) => [escHtml(k), escHtml(v)]));
  const leftRows = specs.map(([k, v]) => `<div class="spec-row"><span class="spec-label">${k}</span><span class="spec-value">${v}</span></div>`).join("");
  const rightRows = supporting.map(([k, v]) => `<div class="spec-row"><span class="spec-label">${k}</span><span class="spec-value">${v}</span></div>`).join("");

  return `
  <div class="supporting-page">
    <div class="supporting-title">Supporting Data &amp; User Specifications</div>
    <hr class="divider">
    <div class="supporting-grid">
      <div>
        <div class="spec-section-label">User's Specifications</div>
        ${leftRows}
      </div>
      <div>
        <div class="spec-section-label">Supporting Data</div>
        ${rightRows}
      </div>
    </div>
    <hr class="divider" style="margin-top:10px">
  </div>`;
}

// ─── Footer HTML (fixed position, repeats on all pages) ───────────────────────
function footerHTML(): string {
  const today = new Date().toLocaleDateString();
  return `
  <div class="footer">
    <div class="footer-disclaimer">VeritaCheck\u00AE is a statistical tool for qualified laboratory professionals. Results require interpretation by a licensed medical director or designee and do not constitute medical advice.</div>
    <div class="footer-bar">
      <span>VeritaCheck\u00AE by Veritas Lab Services · veritaslabservices.com · Generated ${today}</span>
      <span class="page-num"></span>
    </div>
  </div>`;
}

// ─── Laboratory Director Review block HTML ───────────────────────────────────
// ─── Exclusions + Determination record (VeritaCheck Phase 3) ─────────────────
// When a study carries documented per-point exclusions, a FAIL->PASS
// determination override (Phase 2), or is an amendment, render a continuation
// page documenting it. page-break-before keeps this OFF page 1 so the director
// signature block stays anchored to page 1 (NON-NEGOTIABLE). Returns "" when
// none apply, so unaffected studies are byte-identical to before.
function excludedAndDeterminationHTML(study: any, inline = false): string {
  const esc = (s: any) => String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const fmtDate = (s: any) => { try { return s ? new Date(s).toISOString().slice(0, 10) : ""; } catch { return ""; } };

  let dp: any[] = [];
  try { const p = safeJsonParse(study?.dataPoints, []); if (Array.isArray(p)) dp = p; } catch {}
  const excluded = dp.map((p: any, i: number) => ({ p, i })).filter((x) => x.p && x.p.excluded);
  const hasOverride = !!study?.verdict_override_justification;
  const isAmendment = study?.amends_study_id != null;
  // B14a (server/studyRecordPdf.ts): a locked acceptance criterion set aside, with its reason. null on every other study.
  const record = studyRecordSections(study);
  if (excluded.length === 0 && !hasOverride && !isAmendment && !record) return "";

  let body = "";
  if (excluded.length) {
    const rows = excluded.map(({ p, i }) => {
      const label = p.level != null ? `Level ${esc(p.level)}` : `Point ${i + 1}`;
      let vals = "";
      if (p.expectedValue != null && p.instrumentValues) {
        const meas = Object.values(p.instrumentValues).filter((v: any) => v != null).map((v: any) => esc(v)).join(", ");
        vals = `target ${esc(p.expectedValue)}, measured ${meas}`;
      } else if (p.value != null) { vals = `value ${esc(p.value)}`; }
      const when = fmtDate(p.excluded_at);
      return `<tr>
        <td style="padding:3px 8px;border-bottom:1px solid #E5E3DD;font-weight:600;">${label}</td>
        <td style="padding:3px 8px;border-bottom:1px solid #E5E3DD;">${vals}</td>
        <td style="padding:3px 8px;border-bottom:1px solid #E5E3DD;">${esc(p.exclusion_reason || "no reason recorded")}${when ? ` (recorded ${when})` : ""}</td>
      </tr>`;
    }).join("");
    body += `
    <div style="font-size:9pt;font-weight:700;color:#01696F;text-transform:uppercase;letter-spacing:0.04em;margin-bottom:4px;">Excluded Data Points</div>
    <p style="font-size:7.5pt;color:#28251D;line-height:1.4;margin:0 0 6px 0;">The following points were excluded from the statistical determination by the laboratory director or designee and are retained on the record.</p>
    <table style="width:100%;border-collapse:collapse;font-size:7.5pt;color:#28251D;margin-bottom:12px;">
      <thead><tr style="background:#F0F2F5;">
        <th style="text-align:left;padding:3px 8px;">Point</th>
        <th style="text-align:left;padding:3px 8px;">Value</th>
        <th style="text-align:left;padding:3px 8px;">Reason</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
  }

  if (hasOverride) {
    const before = study.verdict_before_override === "fail" ? "did not meet" : "met";
    const when = fmtDate(study.verdict_override_at);
    body += `
    <div style="font-size:9pt;font-weight:700;color:#01696F;text-transform:uppercase;letter-spacing:0.04em;margin-bottom:4px;">Determination Note</div>
    <p style="font-size:7.5pt;color:#28251D;line-height:1.4;margin:0 0 12px 0;">Before the exclusion(s) above, the results ${before} the CLIA minimum total allowable error criteria. After the documented exclusion(s), the results meet the criteria. Justification recorded${when ? ` on ${when}` : ""}: "${esc(study.verdict_override_justification)}". Final approval and clinical determination must be made by the laboratory director or designee.</p>`;
  }

  if (record) body += record.html;

  if (isAmendment) {
    body += `<p style="font-size:7.5pt;color:#28251D;margin:0 0 4px 0;">Amendment of study #${esc(study.amends_study_id)}, which it supersedes.</p>`;
  }

  // inline=true drops the forced page break so the record can ride an existing
  // continuation page (e.g. the method-comp stats page) instead of taking a
  // near-empty page of its own. Default (false) keeps the original behavior.
  return `<div style="${inline ? "margin-top:10px;" : "page-break-before:always;"}padding-top:4px;">
    <div style="font-size:11pt;font-weight:700;text-align:center;margin-bottom:8px;">${excluded.length || hasOverride || isAmendment || !record ? "Exclusions and Determination Record" : record.title}</div>
    ${body}
  </div>`;
}

// 2026-06-15: optional `study` arg appends the Phase 3 exclusions/determination
// continuation page AFTER the signature div (its page-break-before puts it on a
// fresh page, so the signature stays on page 1). Omitting the arg yields the
// original signature-only block.
function directorReviewHTML(study?: any, appendExclusions = true): string {
  // 2026-07-31: when a study is electronically signed off (lifecycle_state
  // 'finalized' with a captured signature), the review block now REFLECTS that
  // sign-off \u2014 Accepted checked, the signer's name on the Signature/Print Name
  // lines, and the finalized date \u2014 instead of printing an unsigned blank
  // template. An unfinalized (draft) study, or a finalized one with no captured
  // signer, still prints the blank wet-ink template so it can be signed by hand.
  const finalized = !!study && String(study.lifecycle_state || "") === "finalized";
  const signer = String((study && (study.finalized_signature ?? "")) || "").trim();
  const signedOn = labLocalDate(study?.finalized_at);
  const signed = finalized && !!signer;
  // B4 (2026-11-27, Q3 = 1; server/verificationSignatures.ts): a study signed with name, password and role prints the signer's
  // own choice of Accepted or Not accepted, "(electronically signed)", the title and how it was signed. A study signed before
  // that prints exactly as it always did, Accepted marked by the rule below, so a reprint never looks less accepted than the copy
  // the lab filed (B4 review), with a line saying it was recorded with a typed name and no password, never "electronically signed".
  // Only auto-mark "Accepted for patient testing" for a signed study whose
  // statistical verdict is not FAIL. A signed FAIL still shows the signature +
  // date (the review happened) but leaves the accept/not-accept boxes for the
  // director to mark, so the report never asserts acceptance on a failed run.
  const accepted = signed && String((study && study.status) || "").toLowerCase() !== "fail";
  // signed_with (S0's column): 'password', or 'sso' with the hospital's name. Empty on a study signed before.
  const eSigned = signed && (study.signed_with === "password" || study.signed_with === "sso");
  const how = study?.signed_with === "sso" ? `with ${study.signed_with_provider || "hospital"} sign-in` : "with name and password";
  const decision = eSigned && (study.finalized_decision === "accepted" || study.finalized_decision === "not_accepted") ? study.finalized_decision : null;
  const asWho = study?.finalized_capacity === "medical_director" ? "the medical director"
    : String(study?.finalized_capacity_label || "a designee").replace(/^Designee, /, "a designee, ");
  const note = !signed ? null
    : eSigned ? `Signed in VeritaCheck\u00AE ${how}, as ${asWho}.`
    : `Recorded in VeritaCheck\u00AE on ${signedOn} with a typed name and no password or role check, before name-and-password signing.`;

  return reviewBlockHTML({
    statement: `"I have reviewed these results against my laboratory's established performance specifications and applicable regulatory requirements."`,
    acceptLabel: "Accepted for patient testing",
    accepted: !eSigned && accepted,
    decision,
    signature: signed ? signer : null,
    signatureNote: eSigned ? "(electronically signed)" : "(typed, not a password signature)",
    date: signed ? signedOn : null,
    printName: signed ? signer : null,
    title: eSigned ? String(study.finalized_title || study.finalized_capacity_label || "") || null : null,
    note,
    // M5 (Michael 2026-12-23): a FAIL signed Accepted prints its reason beside the signature. A study signed before has none.
    acceptReason: eSigned && decision === "accepted" ? acceptReasonLine(study) || null : null,
  }) + `${study && appendExclusions ? excludedAndDeterminationHTML(study) : ""}`;
}

/**
 * The "LABORATORY DIRECTOR OR DESIGNEE REVIEW" block VeritaCheck prints on page 1, for any PDF that carries the medical director
 * or designee's review (2026-11-23: the VeritaQA antibiogram reuses it, Michael's approved mock). directorReviewHTML calls it
 * with VeritaCheck's own words, and its output is unchanged. statement is trusted HTML (a fixed sentence); every value is escaped.
 * A value left out prints its blank wet-ink line; signature prints in script with its note (an electronic signature).
 */
export interface ReviewBlockOptions {
  statement: string;
  acceptLabel: string;
  accepted: boolean;
  /** B4: the signer's own choice; overrides `accepted` when given. "not_accepted" marks Not accepted. */
  decision?: "accepted" | "not_accepted" | null;
  /** B4: one plain line under the block saying how the signature was recorded. Escaped. */
  note?: string | null;
  /** M5: "Accepted despite FAIL: <reason>", printed under the signature. Escaped. */
  acceptReason?: string | null;
  signature?: string | null;
  signatureNote?: string;
  date?: string | null;
  printName?: string | null;
  title?: string | null;
}
export function reviewBlockHTML(o: ReviewBlockOptions): string {
  const acceptRow = o.accepted || o.decision === "accepted"
    ? `<span style="margin-right:18px;font-weight:700;color:#01696F;">\u2611 ${escapeHtml(o.acceptLabel)}</span>
       <span style="color:#9a9a9a;">\u25CB Not accepted</span>`
    : o.decision === "not_accepted"
    ? `<span style="margin-right:18px;color:#9a9a9a;">\u25CB ${escapeHtml(o.acceptLabel)}</span>
       <span style="font-weight:700;color:#01696F;">\u2611 Not accepted</span>`
    : `<span style="margin-right:18px;">\u25CB ${escapeHtml(o.acceptLabel)}</span>
       <span>\u25CB Not accepted</span>`;
  // M5: up to 500 characters, set tight so the block stays on page 1 on the fullest study (scripts/verify-multi-analyzer-signature-page1.ts).
  // It sits right under the signature and date, across the block's full width, so 500 characters take three lines.
  const reasonLine = o.acceptReason ? `
    <div style="font-size:6pt;color:#28251D;line-height:1.15;margin-top:1px;" data-accept-reason="1">${escapeHtml(o.acceptReason)}</div>` : "";
  const sigCell = o.signature
    ? `<div style="font-family:'Segoe Script','Brush Script MT','Comic Sans MS',cursive;font-size:12pt;color:#0A3A3D;line-height:1;padding-top:2px;">${escapeHtml(o.signature)}</div>
       <div style="font-size:6.5pt;color:#888;">Signature${o.signatureNote ? ` <span style="color:#01696F;">${escapeHtml(o.signatureNote)}</span>` : ""}</div>`
    : `<div style="font-size:6.5pt;color:#888;margin-top:12px;">Signature</div>`;
  const dateCell = o.date
    ? `<div style="font-size:8.5pt;color:#28251D;padding-top:3px;">${escapeHtml(o.date)}</div>
       <div style="font-size:6.5pt;color:#888;">Date</div>`
    : `<div style="font-size:6.5pt;color:#888;margin-top:12px;">Date</div>`;
  const nameCell = o.printName
    ? `<div style="font-size:8.5pt;color:#28251D;">${escapeHtml(o.printName)}</div>
       <div style="font-size:6.5pt;color:#888;">Print Name</div>`
    : `<div style="font-size:6.5pt;color:#888;margin-top:8px;">Print Name</div>`;
  const titleCell = o.title
    ? `<div style="font-size:8.5pt;color:#28251D;">${escapeHtml(o.title)}</div>
        <div style="font-size:6.5pt;color:#888;">Title</div>`
    : `<div style="font-size:6.5pt;color:#888;margin-top:8px;">Title</div>`;

  // B4: the note line is paid for out of the block's own spacing, so the block is no taller and nothing leaves page 1
  // (scripts/verify-multi-analyzer-signature-page1.ts has 2px to spare on its tightest study).
  const t = !!o.note || !!o.acceptReason; // a reason line is paid for the same way
  return `
  <div style="margin-top:4px;border:1px solid #D4D1CA;border-left:4px solid #01696F;border-radius:5px;padding:${t ? "4px 12px 3px" : "6px 12px"};background:#FAFAF8;break-inside:avoid;page-break-inside:avoid;">
    <div style="font-size:8pt;font-weight:700;color:#01696F;margin-bottom:4px;letter-spacing:0.04em;text-transform:uppercase;">Laboratory Director or Designee Review</div>
    <p style="font-size:7.5pt;color:#28251D;line-height:1.4;margin:0 0 ${t ? 3 : 5}px 0;font-style:italic;">${o.statement}</p>
    <div style="font-size:8pt;color:#28251D;margin-bottom:2px;">
      ${acceptRow}
    </div>
    <div style="display:flex;gap:16px;margin-top:${t ? 3 : 6}px;">
      <div style="flex:3;border-bottom:1px solid #999;padding-bottom:2px;">
        ${sigCell}
      </div>
      <div style="flex:1;border-bottom:1px solid #999;padding-bottom:2px;">
        ${dateCell}
      </div>
    </div>${reasonLine}
    <div style="display:flex;gap:16px;margin-top:${t ? 2 : 4}px;">
      <div style="flex:3;border-bottom:1px solid #999;padding-bottom:2px;">
        ${nameCell}
      </div>
      <div style="flex:1;border-bottom:1px solid #999;padding-bottom:2px;">
        ${titleCell}
      </div>
    </div>${o.note ? `
    <div style="font-size:6.5pt;line-height:1.15;color:#555;margin-top:2px;">${escapeHtml(o.note)}</div>` : ""}
  </div>`;
}


// ─── Regulatory Compliance References box ───────────────────────────────────
type StudyTypeKey = "cal_ver" | "cal_ver_correlation" | "method_comparison" | "precision" | "lot_to_lot" | "pt_coag" | "qc_range" | "multi_analyte_coag" | "ref_interval" | "sensitivity" | "carryover" | "accuracy_bias" | "linearity" | "reportable_range";
export type AccreditationBody = "CAP" | "TJC" | "COLA" | "AABB";

interface RegulatoryRefs {
  cap:  string[];
  tjc:  string[];
  cola: string[];
  aabb: string[];
  clsi: string[];
  cfr:  string[];
}

const REGULATORY_REFS: Record<StudyTypeKey, RegulatoryRefs> = {
  // Combined Calibration Verification / Linearity + Correlation / Method Comparison (Michael 2026-10-15, Q12 = 2):
  // the union of the cal_ver and method_comparison references below.
  cal_ver_correlation: {
    cap:  ["CHM.13400", "CHM.13600", "HEM.37365", "COM.04250", "COM.04300"],
    tjc:  ["QSA.02.03.01", "QSA.02.08.01"],
    cola: ["LAB.022", "LAB.023", "LAB.025"],
    aabb: ["5.7.1", "5.7.2", "5.7.3"],
    clsi: ["EP06-Ed2", "EP09c"],
    cfr:  ["42 CFR §493.1255(b)", "42 CFR §493.1281(a)"],
  },
  cal_ver: {
    cap:  ["CHM.13400", "CHM.13600", "HEM.37365", "HEM.37375", "IMM.33670", "IMM.33818"],
    tjc:  ["QSA.02.02.01", "QSA.02.03.01"],
    cola: ["LAB.023", "LAB.025"],
    aabb: ["5.7.1", "5.7.2"],
    clsi: ["EP06-Ed2"],
    cfr:  ["42 CFR §493.1255(b)"],
  },
  method_comparison: {
    cap:  ["COM.04250", "COM.04300"],
    tjc:  ["QSA.02.08.01"],
    cola: ["LAB.022", "LAB.023"],
    aabb: ["5.7.1", "5.7.3"],
    clsi: ["EP09c"],
    cfr:  ["42 CFR §493.1281(a)"],
  },
  precision: {
    cap:  ["COM.40300"],
    tjc:  ["QSA.02.01.01"],
    cola: ["LAB.021", "LAB.023"],
    aabb: ["5.7.1"],
    clsi: ["EP15-A3"],
    cfr:  ["42 CFR §493.1253(b)(1)(i)(B)"],
  },
  lot_to_lot: {
    cap:  ["COM.30450"],
    tjc:  ["QSA.02.13.01"],
    cola: ["LAB.024"],
    aabb: ["5.7.2"],
    clsi: ["EP26-Ed2"],
    cfr:  ["42 CFR §493.1255(b)(3)(i)", "42 CFR §493.1256(d)(6)"],
  },
  qc_range: {
    cap:  ["CHM.14000", "HEM.19380", "IMM.34140"],
    tjc:  ["QSA.02.07.01"],
    cola: ["LAB.030", "LAB.031"],
    aabb: ["5.8.1"],
    clsi: ["C24-Ed4"],
    cfr:  ["42 CFR §493.1256(d)(10)"],
  },
  multi_analyte_coag: {
    cap:  ["COM.30450", "HEM.37830"],
    tjc:  ["QSA.02.13.01"],
    cola: ["LAB.023", "LAB.024"],
    aabb: ["5.14.1", "5.14.2"],
    clsi: ["EP26-Ed2", "H47", "H21"],
    cfr:  ["42 CFR §493.1255(b)(3)(i)", "42 CFR §493.1256(d)(6)"],
  },
  pt_coag: {
    cap:  ["COM.30450", "HEM.37830"],
    tjc:  ["QSA.02.13.01"],
    cola: ["LAB.023", "LAB.025"],
    aabb: ["5.14.1", "5.14.3"],
    clsi: ["EP26-Ed2", "H47", "H21"],
    cfr:  ["42 CFR §493.1255(b)(3)(i)", "42 CFR §493.1256(d)(6)"],
  },
  ref_interval: {
    cap:  ["COM.40605", "COM.40615"],
    tjc:  ["QSA.02.01.01"],
    cola: ["LAB.021"],
    aabb: ["5.6.2"],
    clsi: ["EP28-A3c"],
    cfr:  ["42 CFR §493.1253(b)(1)(ii)"],
  },
  sensitivity: {
    cap:  ["COM.40350"],
    tjc:  ["QSA.02.01.01"],
    cola: ["LAB.021"],
    aabb: ["5.6.1"],
    clsi: ["EP17-A2"],
    cfr:  ["42 CFR §493.1253(b)(2)(iii)"],
  },
  carryover: {
    cap:  ["COM.30840"],
    tjc:  [],
    cola: ["LAB.022"],
    aabb: ["5.6.3"],
    clsi: ["EP10"],
    cfr:  [],
  },
  // ── cal_ver split (PR 1: skeleton entries) ───────────────────────────────
  // Three new study types replacing the bundled cal_ver. Regulatory refs
  // match the CLSI standard each subtype was always supposed to cite.
  // Per-type PDF builders ship in PR 2 / PR 3 / PR 4.
  accuracy_bias: {
    cap:  ["COM.40300"],
    tjc:  ["QSA.02.01.01"],
    cola: ["LAB.020"],
    aabb: ["5.6.1"],
    clsi: ["EP15-A3"],
    cfr:  ["42 CFR §493.1253(b)(1)(i)(A)"],
  },
  linearity: {
    cap:  ["COM.40300", "CHM.13600", "HEM.37375", "IMM.33818"],
    tjc:  ["QSA.02.01.01", "QSA.02.03.01"],
    cola: ["LAB.020"],
    aabb: ["5.6.1"],
    clsi: ["EP06-Ed2"],
    cfr:  ["42 CFR §493.1253(b)(1)(i)(C)", "42 CFR §493.1255(b)(2)(ii)"],
  },
  reportable_range: {
    cap:  ["COM.40300", "CHM.13600", "HEM.37375", "IMM.33818"],
    tjc:  ["QSA.02.01.01", "QSA.02.03.01"],
    cola: ["LAB.020"],
    aabb: ["5.6.1"],
    clsi: ["EP06-Ed2"],
    cfr:  ["42 CFR §493.1253(b)(1)(i)(C)", "42 CFR §493.1255(b)(2)(ii)"],
  },
};

// Phase 3 (2026-05-01): empty default = CLIA-only mode. Previously hardcoded to
// ["CAP", "TJC"], which spuriously rendered TJC and CAP columns on PDFs for
// CLIA-only, AABB-only, or COLA-only labs. With the empty default, when no
// accreditor flag is set on the labs row, only CLSI + CLIA/CFR columns render
// in the regulatory box, which is correct for a CLIA-only lab.
const DEFAULT_PREFERRED_STANDARDS: AccreditationBody[] = [];

// ─── TEa list freshness line ─────────────────────────────────────────────────
// The list every PDF label now reads is the full Subpart I table in
// client/src/lib/cliaTeaData.ts, and this is the day that table was compared
// with the eCFR. It used to print a date from tea_audit.json, which the build
// stamped when the short list's row count changed; that audit compares the
// renderer with the list and never read the CFR.
function teaAuditFreshnessLine(): string {
  return `<div style="margin-top:6px;padding-top:4px;border-top:1px dashed #D4D1CA;font-size:6.5pt;color:#888;">Canonical TEa list verified against 42 CFR \u00A7493 on ${CLIA_TEA_TABLE_ECFR_DATE}.</div>`;
}

function regulatoryComplianceBoxHTML(studyType: string, preferredStandards?: AccreditationBody[] | null): string {
  const refs = REGULATORY_REFS[studyType as StudyTypeKey];
  if (!refs) return "";

  const standards: AccreditationBody[] = (preferredStandards && preferredStandards.length > 0)
    ? preferredStandards
    : DEFAULT_PREFERRED_STANDARDS;

  const cell = (items: string[]) =>
    items.length === 0 ? `<span style="font-size:7pt;color:#888;">None mapped</span>`
    : items.length === 1 && items[0] === BEING_VERIFIED ? `<span style="font-size:7pt;color:#888;">${BEING_VERIFIED}</span>`
    : items.map(i => `<span style="display:inline-block;margin:1px 4px 1px 0;font-size:7pt;font-weight:600;color:#01696F;background:#E8F4F4;border:1px solid #B0D8D8;border-radius:3px;padding:1px 5px;">${i}</span>`).join("");

  // Build columns based on selected standards, always append CLSI and CFR
  const cols: { label: string; content: string }[] = [];

  if (standards.includes("CAP")) {
    cols.push({ label: "CAP Checklist", content: cell(refs.cap) });
  }
  if (standards.includes("TJC")) {
    cols.push({ label: "TJC Standard", content: cell(refs.tjc) });
  }
  // Our COLA and AABB numbers read "Being verified" until each is checked (BUG-191, shared/accreditorRefs.ts).
  if (standards.includes("COLA")) {
    cols.push({ label: "COLA Criteria", content: cell(displayRefList("COLA", refs.cola)) });
  }
  if (standards.includes("AABB")) {
    cols.push({ label: "AABB Standard", content: cell(displayRefList("AABB", refs.aabb)) });
  }
  // CLSI and CFR always shown
  cols.push({ label: "CLSI Guideline", content: cell(refs.clsi) });
  // Static 3x2 sub-grid for CLIA / CFR -- Subpart I PT acceptance-criterion sections
  const cfrLink = (c: string) => `<a href="${CFR_URLS[c]}" class="teal-link">${c}</a>`;
  cols.push({
    label: "CLIA / CFR",
    content: `<div>
      <div style="font-size:5.5pt;font-weight:400;color:#999;margin-bottom:2px;">PT acceptance criteria (§493 Subpart I)</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:1px 10px;font-size:6.8pt;color:#444;line-height:1.6;">
        <div>${cfrLink("42 CFR \u00A7493.927")}</div>
        <div>${cfrLink("42 CFR \u00A7493.937")}</div>
        <div>${cfrLink("42 CFR \u00A7493.931")}</div>
        <div>${cfrLink("42 CFR \u00A7493.941")}</div>
        <div>${cfrLink("42 CFR \u00A7493.933")}</div>
        <div>${cfrLink("42 CFR \u00A7493.959")}</div>
      </div>
    </div>`,
  });

  const gridCols = `repeat(${cols.length}, 1fr)`;
  const colsHTML = cols.map(c => `
      <div>
        <div style="font-size:6.5pt;font-weight:700;color:#888;text-transform:uppercase;margin-bottom:4px;">${c.label}</div>
        <div>${c.content}</div>
      </div>`).join("");

  return `
  <div style="margin-top:4px;border:1px solid #D4D1CA;border-left:4px solid #01696F;border-radius:5px;padding:6px 12px;background:#FAFAF8;">
    <div style="font-size:7.5pt;font-weight:700;color:#01696F;margin-bottom:4px;letter-spacing:0.04em;text-transform:uppercase;">Regulatory Compliance References</div>
    <div style="display:grid;grid-template-columns:${gridCols};gap:4px 12px;">
      ${colsHTML}
    </div>
    ${teaAuditFreshnessLine()}
  </div>`;
}

// ─── Evaluation section HTML ──────────────────────────────────────────────────
function evalHTML(summary: string, overallPass: boolean, passCount: number, totalCount: number, cliaError: number, study?: Study): string {
  const teaStr = study ? teaDisplayStr(study) : `\u00B1${(cliaError * 100).toFixed(1)}%`;
  const failCount = totalCount - passCount;
  const verdictText = overallPass
    ? `Meets adopted acceptance criterion - ${passCount}/${totalCount} results within TEa of ${teaStr}`
    : `Does not meet adopted acceptance criterion - ${failCount}/${totalCount} results exceeded TEa of ${teaStr}`;
  return `
  <div class="eval-section">
    <hr class="divider">
    <div class="eval-title">Evaluation of Results</div>
    <div class="eval-text">${summary}</div>
    <div class="verdict ${overallPass ? "pass-bg" : "fail-bg"}">${verdictText}</div>
  </div>`;
}

// ─── Narrative generator ─────────────────────────────────────────────────────
function narrativeHTML(
  studyType: "cal_ver" | "method_comp" | "precision",
  results: any,
  cliaError: number,
  analyteName: string,
  study?: Study
): string {
  const isAbsolute = study ? isAbsoluteTea(study) : false;
  const teaStr = study ? teaDisplayStr(study) : `\u00B1${(cliaError * 100).toFixed(1)}%`;
  // study.cfr is an explicit override (nothing sets it today); otherwise the
  // section follows the analyte's CLIA subspecialty (hematology -> \u00A7493.941).
  const cfrSection = (study as any)?.cfr || cfrSectionForTestName((study as any)?.testName);
  const cliaPct = (cliaError * 100).toFixed(1);
  let narrative = "";

  const calNames: string[] = studyType === "cal_ver"
    ? Array.from(new Set<string>((results?.levelResults || []).flatMap((r: any) => Object.keys(r.instruments || {}))))
    : [];
  if (studyType === "cal_ver" && calNames.length > 1) {
    // BUG-058: two or more analyzers. Count the levels once (totalCount is levels x analyzers) and describe each analyzer
    // instead of the mean of all analyzers, which can hide one analyzer's error behind another's.
    const unit = ((study as any)?.teaUnit || (study as any)?.tea_unit || "").trim();
    const calAdj = criterionAdjective(analyteName, study);
    const calSource = criterionSourcePhrase(analyteName, "42 CFR §493.1255(b)(2) and §493.1253(b)(3)", study);
    const calAuthority = criterionAuthorityPhrase(analyteName, cfrSection, study);
    const calLabel = criterionLabel(analyteName, study);
    const nLevels = (results.levelResults || []).length;
    const failing: string[] = [];
    const lines = calNames.map((n) => {
      const reg: any = (results.regression || {})[`${n} vs. Assigned`];
      const rows = (results.levelResults || []).filter((r: any) => r.instruments?.[n]);
      if (rows.some((r: any) => r.instruments[n].passFail !== "Pass")) failing.push(seriesNickname(n));
      const errs = rows.filter((r: any) => r.instruments[n].inStats !== false).map((r: any) => isAbsolute ? Math.abs(r.instruments[n].value - r.assignedValue) : Math.abs((r.instruments[n].obsError ?? 0) * 100));
      const maxE = errs.length ? Math.max(...errs) : 0;
      const maxStr = isAbsolute ? `${sf(maxE, 2)} ${unit}`.trim() : `${sf(maxE, 1)}%`;
      return `${seriesNickname(n)}: slope ${sf(reg?.slope ?? 1, 3)}, intercept ${sf(reg?.intercept ?? 0, 3)}, maximum observed error ${maxStr}`;
    });
    narrative = `${nLevels} calibration levels for ${analyteName} were run on ${calNames.length} analyzers against the ${calAdj} calibration verification acceptance criterion of ${teaStr} (${calSource}). ${lines.join("; ")}. `;
    narrative += results.overallPass
      ? `<b>Each calibration level on each analyzer was individually evaluated against the ${calAdj} acceptance criterion (${calLabel}) of ${teaStr} ${calAuthority}. All levels on every analyzer satisfied this criterion.</b> Final approval and clinical determination must be made by the laboratory director or designee.`
      : `<b>Each calibration level on each analyzer was individually evaluated against the ${calAdj} acceptance criterion (${calLabel}) of ${teaStr} ${calAuthority}. One or more levels did not satisfy this criterion (${failing.join(", ") || "see the per-level table"}); see the per-level table for details.</b> Final approval and clinical determination must be made by the laboratory director or designee.`;
  } else if (studyType === "cal_ver") {
    const slope = Object.values((results.regression || {}) as any)[0] as any;
    const slopeVal: number = slope?.slope ?? 1;
    const interceptVal: number = slope?.intercept ?? 0;
    const slopeInterp = Math.abs(slopeVal - 1) < 0.02
      ? "minimal proportional bias"
      : slopeVal > 1
        ? `a ${sf((slopeVal - 1) * 100, 1)}% upward proportional bias - results trend slightly high at upper concentrations`
        : `a ${sf((1 - slopeVal) * 100, 1)}% downward proportional bias - results trend slightly low at upper concentrations`;
    const negligibleOffset = isAbsolute ? cliaError * 0.1 : cliaError * 100 * 0.1;
    const interceptInterp = Math.abs(interceptVal) < negligibleOffset
      ? "a negligible constant offset"
      : interceptVal > 0
        ? `a small positive constant offset of ${sf(Math.abs(interceptVal), 3)} units at low concentrations`
        : `a small negative constant offset of ${sf(Math.abs(interceptVal), 3)} units at low concentrations`;

    const calAdj = criterionAdjective(analyteName, study);
    const calSource = criterionSourcePhrase(analyteName, "42 CFR §493.1255(b)(2) and §493.1253(b)(3)", study);
    const calAuthority = criterionAuthorityPhrase(analyteName, cfrSection, study);
    const calLabel = criterionLabel(analyteName, study);
    if (results.overallPass) {
      narrative = `All ${results.totalCount} calibration levels for ${analyteName} fell within the ${calAdj} calibration verification acceptance criterion of ${teaStr} (${calSource}). `;
      narrative += `The regression slope of ${sf(slopeVal, 3)} (ideal: 1.000) and intercept of ${sf(interceptVal, 3)} (ideal: 0) indicate ${slopeInterp} and ${interceptInterp}. This instrument is performing within the ${calAdj} limits across its reportable range. `;
      narrative += `<b>Each calibration level was individually evaluated against the ${calAdj} acceptance criterion (${calLabel}) of ${teaStr} ${calAuthority}. All levels satisfied this criterion.</b> Final approval and clinical determination must be made by the laboratory director or designee.`;
    } else {
      const failCount = results.totalCount - results.passCount;
      narrative = `${failCount} of ${results.totalCount} calibration level${failCount > 1 ? "s" : ""} for ${analyteName} exceeded the ${calAdj} calibration verification acceptance criterion of ${teaStr} (${calSource}). `;
      narrative += `The regression slope of ${sf(slopeVal, 3)} and intercept of ${sf(interceptVal, 3)} suggest ${slopeInterp} and ${interceptInterp}. `;
      narrative += `<b>Each calibration level was individually evaluated against the ${calAdj} acceptance criterion (${calLabel}) of ${teaStr} ${calAuthority}. One or more levels did not satisfy this criterion; see the per-level table for details.</b> Final approval and clinical determination must be made by the laboratory director or designee.`;
    }
  }

  if (studyType === "method_comp" && Object.keys(results.levelResults?.[0]?.instruments || {}).length > 1) {
    // BUG-056: two or more comparison analyzers. Describe each against the primary instead of only the first.
    const comps = Object.keys(results.levelResults[0].instruments);
    const unit = (study as any)?.teaUnit || (study as any)?.tea_unit || "";
    const mcAdj = criterionAdjective(analyteName, study);
    const mcSource = criterionSourcePhrase(analyteName, "42 CFR §493.1281(a)", study);
    const mcAuthority = criterionAuthorityPhrase(analyteName, cfrSection, study);
    const mcLabel = criterionLabel(analyteName, study);
    const failing: string[] = [];
    let nPairs = 0;
    // B14e: a study saved with a model names its chosen line; one saved before reads the Deming line as it always did.
    const lineOf = (n: string) => results.regressionModel ? narrativeRegression(results, n) : { name: "Deming", row: (results.regression || {})[`${n} vs. Primary (Deming)`] };
    const lines = comps.map((n) => {
      const { name: lineName, row: dem } = lineOf(n) as { name: string; row: any };
      const ba: any = (results.blandAltman || {})[n];
      const r = Math.sqrt(dem?.r2 ?? 1);
      const interp = r >= 0.99 ? "excellent" : r >= 0.975 ? "acceptable" : "borderline, review carefully";
      const bias = isAbsolute
        ? `${(ba?.meanDiff ?? 0) >= 0 ? "+" : ""}${sf(ba?.meanDiff ?? 0, 2)} ${unit}`.trim()
        : `${(ba?.pctMeanDiff ?? 0) >= 0 ? "+" : ""}${sf(ba?.pctMeanDiff ?? 0, 1)}%`;
      const rows = (results.levelResults || []).filter((lr: any) => lr.instruments?.[n]);
      nPairs = Math.max(nPairs, rows.length);
      if (rows.some((lr: any) => lr.instruments[n].passFail !== "Pass")) failing.push(seriesNickname(n));
      // B14e: a study saved with a model gives its line's 95% interval beside the slope, and the reworded level.
      if (results.regressionModel) {
        const level = r >= 0.99 ? "excellent" : r >= 0.975 ? "acceptable" : "borderline; review it carefully";
        const ci = typeof dem?.slopeLo === "number" && typeof dem?.slopeHi === "number" ? ` (95% CI ${sf(dem.slopeLo, 3)} to ${sf(dem.slopeHi, 3)})` : "";
        return `${seriesNickname(n)}: R ${sf(r, 3)} (${level}), ${lineName} slope ${sf(dem?.slope ?? 1, 3)}${ci}, mean bias ${bias}`;
      }
      return `${seriesNickname(n)}: R ${sf(r, 3)} (${interp}), ${lineName} slope ${sf(dem?.slope ?? 1, 3)}, mean bias ${bias}`;
    });
    const decisionRuleSentence = `Decision rule: with N=${nPairs} paired specimens per comparison, every specimen must fall within the acceptance criterion for that comparison to pass. Any single specimen exceeding the criterion fails the comparison and triggers investigation.`;
    narrative = `${comps.length} comparison analyzers were each compared with the primary for ${analyteName}. ${lines.join("; ")}. `;
    narrative += `Mean bias is a supporting statistic, not the verdict criterion. ${decisionRuleSentence} `;
    narrative += results.overallPass
      ? `<b>Each paired specimen was individually evaluated against the ${mcAdj} acceptance criterion (${mcLabel}) of ${teaStr} ${mcAuthority} (${mcSource}). All paired specimens on every comparison analyzer satisfied this criterion.</b> Final approval and clinical determination must be made by the laboratory director or designee.`
      : `<b>Each paired specimen was individually evaluated against the ${mcAdj} acceptance criterion (${mcLabel}) of ${teaStr} ${mcAuthority} (${mcSource}). One or more paired specimens did not satisfy this criterion (${failing.join(", ") || "see the per-sample table"}); see the per-sample table for details.</b> Final approval and clinical determination must be made by the laboratory director or designee.`;
  } else if (studyType === "method_comp") {
    const regEntries = results.regression ? Object.values(results.regression as any) : [];
    // B14e: a study saved with a model names its chosen line; one saved before reads the Deming line as it always did.
    const chosenLine = results.regressionModel ? narrativeRegression(results, Object.keys(results.levelResults?.[0]?.instruments || {})[0] ?? "") : null;
    const firstReg: any = chosenLine ? chosenLine.row : regEntries.find((r: any) => (r as any).regressionType === "Deming") || regEntries[0];
    const lineName = chosenLine ? chosenLine.name : "Deming";
    const slopeVal: number = firstReg?.slope ?? 1;
    const interceptVal: number = firstReg?.intercept ?? 0;
    const r2Val: number = firstReg?.r2 ?? 1;
    const rVal = Math.sqrt(r2Val);
    const ba: any = results.blandAltman ? Object.values(results.blandAltman)[0] : null;
    const meanBiasPct: number = ba?.pctMeanDiff ?? ba?.meanPctBias ?? 0;
    const meanBiasAbs: number = ba?.meanDiff ?? 0;

    const correlationInterp = rVal >= 0.99 ? "excellent" : rVal >= 0.975 ? "acceptable" : "borderline, review carefully";
    const slopeInterp = Math.abs(slopeVal - 1) < 0.02
      ? "minimal proportional bias between methods"
      : slopeVal > 1
        ? `a ${sf((slopeVal - 1) * 100, 1)}% upward proportional difference, the comparison method reads slightly higher than the primary at upper concentrations`
        : `a ${sf((1 - slopeVal) * 100, 1)}% downward proportional difference, the comparison method reads slightly lower than the primary at upper concentrations`;

    const biasDescr = isAbsolute
      ? `${meanBiasAbs >= 0 ? "+" : ""}${sf(meanBiasAbs, 2)} ${(study as any)?.teaUnit || (study as any)?.tea_unit || ''}`
      : `${meanBiasPct >= 0 ? "+" : ""}${sf(meanBiasPct, 1)}%`;
    const mcAdj = criterionAdjective(analyteName, study);
    const mcSource = criterionSourcePhrase(analyteName, "42 CFR §493.1281(a)", study);
    const mcAuthority = criterionAuthorityPhrase(analyteName, cfrSection, study);
    const mcLabel = criterionLabel(analyteName, study);

    const biasInterp = isAbsolute
      ? (Math.abs(meanBiasAbs) <= cliaError
        ? `within the ${mcAdj} method comparison acceptance criterion of ${teaStr}`
        : `exceeds the ${mcAdj} method comparison acceptance criterion of ${teaStr} and requires investigation`)
      : (Math.abs(meanBiasPct) <= cliaError * 100
        ? `within the ${mcAdj} method comparison acceptance criterion of ${teaStr}`
        : `exceeds the ${mcAdj} method comparison acceptance criterion of ${teaStr} and requires investigation`);

    const nPairs: number = firstReg?.n ?? 0;
    const decisionRuleSentence = `Decision rule: with N=${nPairs} paired specimens, every specimen must fall within the acceptance criterion for the comparison to pass. Any single specimen exceeding the criterion fails the comparison and triggers investigation; this all-or-nothing per-specimen criterion is more conservative than a percentage-tolerance rule.`;
    const equivalenceSentence = `This study evaluates clinical equivalence per the ${mcAdj} Allowable Total Error, not statistical equivalence: two methods can be statistically different yet clinically equivalent when their bias is well within the criterion, and statistically indistinguishable yet clinically unacceptable when bias approaches it.`;

    if (results.overallPass) {
      // B14e (owner's call 2026-12-01): a study saved with a model reads its line's 95% intervals and the reworded
      // correlation sentence (client/src/lib/calculations.ts, as the results page); one saved before keeps its wording.
      const ci = chosenLine ? intervalSentences(firstReg, lineName) : null;
      narrative = chosenLine
        ? `${correlationAgreementSentence(rVal, sf(rVal, 3), `methods for ${analyteName}`)} `
        : `The Pearson correlation coefficient of ${sf(rVal, 3)} indicates ${correlationInterp} agreement between methods for ${analyteName}. `;
      narrative += ci ? `${ci.slope} ${ci.intercept} ` : `The ${lineName} regression slope of ${sf(slopeVal, 3)} (ideal: 1.000) indicates ${slopeInterp}. `;
      narrative += `The mean bias is ${biasDescr} (supporting statistic; not the verdict criterion). `;
      narrative += `The Bland-Altman analysis confirms no clinically significant systematic difference between the primary and comparison methods. `;
      narrative += `${equivalenceSentence} ${decisionRuleSentence} `;
      narrative += `<b>Each paired specimen was individually evaluated against the ${mcAdj} acceptance criterion (${mcLabel}) of ${teaStr} ${mcAuthority} (${mcSource}). All paired specimens satisfied this criterion.</b> Final approval and clinical determination must be made by the laboratory director or designee.`;
    } else {
      narrative = `The method comparison for ${analyteName} did not meet the ${mcAdj} acceptance criterion. `;
      narrative += `The correlation of ${sf(rVal, 3)} and a mean bias of ${biasDescr} (${mcAdj} limit: ${teaStr}) indicate unacceptable agreement between methods. `;
      narrative += `${equivalenceSentence} ${decisionRuleSentence} `;
      narrative += `<b>Each paired specimen was individually evaluated against the ${mcAdj} acceptance criterion (${mcLabel}) of ${teaStr} ${mcAuthority} (${mcSource}). One or more paired specimens did not satisfy this criterion; see the per-sample table for details.</b> Final approval and clinical determination must be made by the laboratory director or designee.`;
    }
  }

  if (studyType === "precision") {
    const levels = results.levelResults || [];
    const maxCV: number = levels.length > 0 ? Math.max(...levels.map((r: any) => r.totalCV ?? r.cv ?? 0)) : 0;
    const isAdvanced = results.mode === "advanced";

    const prAdj = criterionAdjective(analyteName, study);
    const prSource = criterionSourcePhrase(analyteName, "42 CFR §493.1253(b)(1)(i)(B)", study);
    const prAuthority = criterionAuthorityPhrase(analyteName, cfrSection, study);
    const prLabel = criterionLabel(analyteName, study);
    // Methodology note prepended to both pass and fail narratives so the
    // printed report names the path (Simple aggregate CV vs Advanced EP15
    // ANOVA) and surfaces the CV formula. Cites CLSI EP15-A3 alongside
    // the existing 42 CFR §493.1253 reference.
    const methodologyNote = isAdvanced
      ? `Methodology: CLSI EP15-A3 Advanced (ANOVA-decomposed precision). The study estimates within-run, between-day, and total CV across multiple days, runs, and replicates per run. `
      : `Methodology: CLSI EP15-A3 Simple (aggregate precision). For each level, mean and standard deviation (n-1) are computed across all replicates, and the coefficient of variation (CV) is calculated as SD divided by mean, expressed as a percent. `;
    if (isAbsolute) {
      // Q239 = 1 (Michael 2026-11-08): a criterion stored in units is met at a level when 2 SD is within it.
      const unit = ((study as any)?.teaUnit || (study as any)?.tea_unit || "").trim();
      const maxTwoSD = levels.length > 0 ? Math.max(...levels.map((r: any) => 2 * (r.sd ?? 0))) : 0;
      const twoSDStr = `${sf(maxTwoSD, 3)}${unit ? ` ${unit}` : ""}`;
      narrative = methodologyNote;
      narrative += results.overallPass
        ? `The precision study for ${analyteName} demonstrated a largest 2 SD of ${twoSDStr} (maximum observed CV ${sf(maxCV, 2)}%), which is within the ${prAdj} precision acceptance criterion of ${teaStr} (${prSource}), met at a level when 2 SD is within it. `
        : `The precision study for ${analyteName} did not meet the ${prAdj} acceptance criterion. The largest 2 SD of ${twoSDStr} (maximum observed CV ${sf(maxCV, 2)}%) exceeds the ${prAdj} precision acceptance criterion of ${teaStr} (${prSource}), met at a level when 2 SD is within it. `;
      narrative += results.overallPass
        ? `<b>Each precision level was individually evaluated against the ${prAdj} acceptance criterion (${prLabel}) of ${teaStr} ${prAuthority}. All levels satisfied this criterion.</b> Final approval and clinical determination must be made by the laboratory director or designee.`
        : `<b>Each precision level was individually evaluated against the ${prAdj} acceptance criterion (${prLabel}) of ${teaStr} ${prAuthority}. One or more levels did not satisfy this criterion; see the per-level table for details.</b> Final approval and clinical determination must be made by the laboratory director or designee.`;
    } else if (results.overallPass) {
      narrative = methodologyNote;
      narrative += `The precision study for ${analyteName} demonstrated a maximum observed CV of ${sf(maxCV, 2)}%, which is within the ${prAdj} precision acceptance criterion of ±${cliaPct}% (${prSource}). `;
      if (isAdvanced && levels[0]?.withinRunCV !== undefined) {
        const wrCV = levels[0].withinRunCV?.toFixed(2) ?? "-";
        const bdCV = levels[0].betweenDayCV?.toFixed(2) ?? "-";
        narrative += `ANOVA components show within-run CV of ${wrCV}% and between-day CV of ${bdCV}%, indicating a stable analytical system with consistent day-to-day performance. `;
      }
      narrative += `<b>Each precision level was individually evaluated against the ${prAdj} acceptance criterion (${prLabel}) of ${teaStr} ${prAuthority}. All levels satisfied this criterion.</b> Final approval and clinical determination must be made by the laboratory director or designee.`;
    } else {
      narrative = methodologyNote;
      narrative += `The precision study for ${analyteName} did not meet the ${prAdj} acceptance criterion. The maximum observed CV of ${sf(maxCV, 2)}% exceeds the ${prAdj} precision acceptance criterion of ±${cliaPct}% (${prSource}). `;
      narrative += `<b>Each precision level was individually evaluated against the ${prAdj} acceptance criterion (${prLabel}) of ${teaStr} ${prAuthority}. One or more levels did not satisfy this criterion; see the per-level table for details.</b> Final approval and clinical determination must be made by the laboratory director or designee.`;
    }
  }

  return `
  <div style="margin-top:6px;padding:8px 12px;background:#F7F6F2;border:1px solid #D4D1CA;border-radius:5px;">
    <div style="font-size:7.5pt;font-weight:700;color:#01696F;margin-bottom:3px;letter-spacing:0.04em;text-transform:uppercase;">Study Narrative Summary</div>
    <p style="font-size:8pt;color:#28251D;line-height:1.55;margin:0;">${narrative}</p>
  </div>`;
}

// ─── CAL VER HTML report ──────────────────────────────────────────────────────
interface CalVerData {
  levelResults: Array<{
    level: number; assignedValue: number; mean: number;
    pctRecovery: number; obsError: number; passFailMean: string;
    instruments: { [name: string]: { value: number; obsError: number; passFail: string; censored?: string; reason?: string; inStats?: boolean } };
    censoredReasons?: string[]; // M1: a censored result that can't be within the level's limit
  }>;
  regression: { [key: string]: { slope: number; intercept: number; proportionalBias: number; r2: number; n: number } };
  overallPass: boolean; passCount: number; totalCount: number; summary: string;
}

export function buildCalVerHTML(study: Study, results: CalVerData): string {
  const instrumentNames: string[] = safeJsonParse(study.instruments) || [];
  const levelResults = results.levelResults || [];
  const assignedVals = levelResults.map(r => r.assignedValue);
  const recoveries   = levelResults.map(r => r.pctRecovery);

  // Charts. BUG-058: with two or more analyzers, page 1 plots and tabulates each analyzer (it showed only the first
  // analyzer's scatter and the mean of all analyzers' slope). Page-1 charts run shorter then so the signature stays on page 1.
  const multiInst = instrumentNames.length > 1;
  const cvSeries: CompSeries[] = instrumentNames.map(n => {
    const rows = levelResults.filter(r => r.instruments?.[n] && r.instruments[n].inStats !== false); // M1: never draw a left-out censored bound
    return { name: seriesNickname(n), x: rows.map(r => r.assignedValue), y: rows.map(r => r.instruments[n].value) };
  });
  const scatterPoints = levelResults.map(r => ({
    x: r.assignedValue,
    y: instrumentNames[0] && r.instruments[instrumentNames[0]] ? r.instruments[instrumentNames[0]].value : r.mean
  }));
  const scatterSvg = multiInst
    ? scatterSeriesSVG(cvSeries, "Assigned Value", "Measured vs. Assigned", 320, 150, "Measured")
    : scatterSVG(scatterPoints.map(p => p.x), scatterPoints.map(p => p.y), "Assigned Value", "Measured", "Scatter Plot", true);
  // BUG-059: recovery limits in the units of the criterion (an absolute TEa drew 100 +/- 400%).
  const recSeries: CompSeries[] = multiInst ? cvSeries : [{ name: instrumentNames[0] || "Mean", x: assignedVals, y: levelResults.map(r => r.mean) }];
  const recoverySvg = recoverySeriesSVG(recSeries, study.cliaAllowableError, isAbsoluteTea(study), ((study as any).teaUnit || (study as any).tea_unit || "").trim(), 320, multiInst ? 150 : 220);
  const multiKeyStats = multiInst ? `<table style="font-size:8pt;margin-bottom:6px">
    <thead><tr><th>Analyzer</th><th class="text-right">Slope</th><th class="text-right">R²</th><th class="text-right">Max % Recovery</th><th class="text-right">Min % Recovery</th><th class="text-right">Points Passing</th></tr></thead>
    <tbody>${instrumentNames.map((n, i) => {
      const reg: any = (results.regression || {})[`${n} vs. Assigned`];
      const rows = levelResults.filter(r => r.instruments?.[n]);
      const recs = rows.filter(r => r.instruments[n].inStats !== false).map(r => r.assignedValue !== 0 ? (r.instruments[n].value / r.assignedValue) * 100 : 100);
      const passed = rows.filter(r => r.instruments[n].passFail === "Pass").length;
      return `<tr class="${i % 2 === 1 ? "stripe" : ""}"><td><span style="color:${SERIES_COLORS[i % SERIES_COLORS.length]}">●</span> ${escapeHtml(abbreviateInstrumentName(n))}</td>
        <td class="text-right">${reg ? sf(reg.slope, 4) : "---"}</td><td class="text-right">${reg ? sf(reg.r2, 4) : "---"}</td>
        <td class="text-right">${recs.length ? sf(Math.max(...recs), 1) + "%" : "---"}</td><td class="text-right">${recs.length ? sf(Math.min(...recs), 1) + "%" : "---"}</td>
        <td class="text-right ${passed === rows.length ? "pass" : "fail"}">${passed}/${rows.length}</td></tr>`;
    }).join("")}
    <tr><td colspan="5" style="color:${MUTED};font-weight:700">Overall</td><td class="text-right ${overallOf(results, study) ? "pass" : "fail"}">${overallOf(results, study) ? "PASS" : "FAIL"} (${results.passCount}/${results.totalCount})</td></tr>
    </tbody></table>` : "";

  // Linearity summary table
  const linRows = Object.entries(results.regression || {}).map(([name, reg]) => {
    const r = Math.sqrt(reg.r2 ?? 0);
    const biasColor = Math.abs(reg.proportionalBias ?? 0) <= study.cliaAllowableError ? PASS : FAIL;
    const biasClass = Math.abs(reg.proportionalBias ?? 0) <= study.cliaAllowableError ? "pass" : "fail";
    return `<tr>
      <td>${name}</td>
      <td class="text-right">${reg.n ?? 0}</td>
      <td class="text-right">${sf(reg.slope, 4)}</td>
      <td class="text-right">${sf(reg.intercept, 4)}</td>
      <td class="text-right ${biasClass}">${sf((reg.proportionalBias ?? 0) * 100, 2)}%</td>
      <td class="text-right">${sf(r, 4)}</td>
      <td class="text-right">${sf(reg.r2, 4)}</td>
    </tr>`;
  }).join("");

  // Statistical table
  const instrHeaders = instrumentNames.map(n => `<th class="text-right">${n}</th>`).join("");
  const dataRows = levelResults.map((r, ri) => {
    const instrCells = instrumentNames.map(n => {
      const v = r.instruments[n];
      return v ? `<td class="text-right${v.censored ? " fail" : ""}">${v.censored ? escapeHtml(v.censored) : sf(v.value, 3)}</td>` : `<td class="text-right">-</td>`;
    }).join("");
    const pfClass = r.passFailMean === "Pass" ? "pass" : "fail";
    return `<tr class="${ri % 2 === 1 ? "stripe" : ""}">
      <td>${(r as any).customLabel ? escapeHtml(String((r as any).customLabel)) : `L${r.level}`}${censoredReasonLine(r)}</td>
      <td class="text-right">${sf(r.assignedValue, 3)}</td>
      <td class="text-right">${sf(r.mean, 3)}</td>
      <td class="text-right">${sf(r.pctRecovery, 1)}%</td>
      <td class="text-right">${sf((r.obsError ?? 0) * 100, 2)}%</td>
      <td class="text-right ${pfClass}">${r.passFailMean ?? "---"}</td>
      ${instrCells}
    </tr>`;
  }).join("");

  // Compact summary stats for page 1
  const firstReg = Object.values(results.regression || {})[0] as any;
  const compactSlope = firstReg ? sf(firstReg.slope, 4) : "---";
  const compactR2 = firstReg ? sf(firstReg.r2, 4) : "---";
  const maxRecovery = recoveries.length > 0 ? sf(Math.max(...recoveries), 1) + "%" : "---";
  const minRecovery = recoveries.length > 0 ? sf(Math.min(...recoveries), 1) + "%" : "---";
  const compactPassCount = `${results.passCount}/${results.totalCount}`;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>VeritaCheck\u00AE - Calibration Verification / Linearity - ${study.testName}</title><style>${CSS}
  /* Page numbering */
  .page-num::after { content: "Page " counter(page); }
  body { counter-reset: page; }
  </style></head><body>
  ${footerHTML()}
  ${headerHTML(study, (study as any)._cliaNumber)}

  <div class="charts">${scatterSvg}${recoverySvg}</div>

  <hr class="divider">
  <div class="section-label">Key Statistics Summary</div>
  ${multiKeyStats}
  <table style="font-size:8pt;margin-bottom:6px;${multiInst ? "display:none" : ""}">
    <tbody>
      <tr><td style="color:${MUTED};font-weight:700;width:25%">Slope</td><td style="width:25%">${compactSlope}</td>
          <td style="color:${MUTED};font-weight:700;width:25%">R²</td><td style="width:25%">${compactR2}</td></tr>
      <tr><td style="color:${MUTED};font-weight:700">Max % Recovery</td><td>${maxRecovery}</td>
          <td style="color:${MUTED};font-weight:700">Min % Recovery</td><td>${minRecovery}</td></tr>
      <tr><td style="color:${MUTED};font-weight:700">Points Passing</td><td>${compactPassCount}</td>
          <td style="color:${MUTED};font-weight:700">Overall</td><td class="${overallOf(results, study) ? "pass" : "fail"}">${overallOf(results, study) ? "PASS" : "FAIL"}</td></tr>
    </tbody>
  </table>

  ${narrativeHTML("cal_ver", results, study.cliaAllowableError, study.testName, study)}

  ${regulatoryComplianceBoxHTML(study.studyType, (study as any)._preferredStandards)}

  ${directorReviewHTML(study)}

  <div class="stats-section">
    <div class="section-label">Statistical Analysis and Experimental Results (Continued from page 1)</div>

    <div class="section-label" style="margin-top:8px">Linearity Summary</div>
    <table>
      <thead><tr>
        <th></th><th class="text-right">N</th><th class="text-right">Slope</th>
        <th class="text-right">Intercept</th><th class="text-right">Prop. Bias</th>
        <th class="text-right">R</th><th class="text-right">R²</th>
      </tr></thead>
      <tbody>${linRows}</tbody>
    </table>

    <hr class="divider" style="margin-top:8px">
    <div class="section-label">Sample-by-Sample Results</div>
    <table>
      <thead><tr>
        <th></th><th class="text-right">Assigned</th><th class="text-right">Mean</th>
        <th class="text-right">% Rec</th><th class="text-right">Obs Err</th>
        <th class="text-right">Pass?</th>${instrHeaders}
      </tr></thead>
      <tbody>${dataRows}</tbody>
    </table>
    ${evalHTML(results.summary, results.overallPass, results.passCount, results.totalCount, study.cliaAllowableError, study)}
  </div>

  ${supportingPageHTML(study, instrumentNames)}
  </body></html>`;
}

// ─── CAL VER + CORRELATION HTML report ───────────────────────────────────────
// Michael 2026-10-15 (Q12 = 2): known-value samples run once on every analyzer answer both the calibration verification
// (each analyzer against the assigned values, judged on the limits 42 CFR 493.1255(b)(2) and 493.1253(b)(3) require; (b)(3) of
// 493.1255 is how often, not the limits; corrected 2026-12-23) and the twice-yearly comparison between analyzers
// (each analyzer against the primary, 42 CFR 493.1281(a)). Two verdicts: two analyzers can each pass cal ver at +TEa and
// -TEa yet sit nearly 2 x TEa apart, so agreement is judged on its own. The report names the material; the director
// accepts it by signing.
interface CalVerCorrelationData {
  type: "cal_ver_correlation";
  primary: string;
  calVer: CalVerData;
  correlation: MethodCompData | null;
  overallPass: boolean; passCount: number; totalCount: number;
}

export function buildCalVerCorrelationHTML(study: Study, results: CalVerCorrelationData): string {
  const names: string[] = safeJsonParse(study.instruments) || [];
  const primary = results.primary || names[0] || "";
  const comps = names.filter((n) => n !== primary);
  const cv = results.calVer;
  const mc = results.correlation;
  const absolute = isAbsoluteTea(study);
  const unit = ((study as any).teaUnit || (study as any).tea_unit || "").trim();
  const material = String((study as any).material || "").trim() || "calibration verification material with assigned values";
  const levels = cv.levelResults || [];
  const mcLevels = mc?.levelResults || [];
  const mcRowType = chosenRegression(mc, comps[0] ?? "").rowType; // B14e: "Deming" for a study saved before the choice
  const colorOf = (n: string) => SERIES_COLORS[Math.max(0, names.indexOf(n)) % SERIES_COLORS.length];
  const dot = (n: string) => `<span style="color:${colorOf(n)}">\u25CF</span>`;
  const pNick = seriesNickname(primary);
  const teaStr = teaDisplayStr(study);
  const analyte = study.testName;

  const cvSeries: CompSeries[] = names.map((n) => {
    const rows = levels.filter((r) => r.instruments?.[n] && (r.instruments[n] as any).inStats !== false); // M1
    return { name: seriesNickname(n), x: rows.map((r) => r.assignedValue), y: rows.map((r) => r.instruments[n].value) };
  });
  const mcSeries: CompSeries[] = comps.map((n) => {
    const rows = mcLevels.filter((r) => r.instruments?.[n]);
    return { name: seriesNickname(n), x: rows.map((r) => r.referenceValue), y: rows.map((r) => r.instruments[n].value) };
  });
  const charts = scatterSeriesSVG(cvSeries, "Assigned Value", "Accuracy: Measured vs. Assigned", 320, 140, "Measured")
    + (comps.length ? blandAltmanSeriesSVG(mcSeries, study.cliaAllowableError, absolute, unit, 320, 140, 1) : "");

  // Per-analyzer accuracy and agreement.
  const maxErr = (n: string) => {
    const rows = levels.filter((r) => r.instruments?.[n] && (r.instruments[n] as any).inStats !== false); // M1: no left-out bound
    const errs = rows.map((r) => absolute ? Math.abs(r.instruments[n].value - r.assignedValue) : Math.abs((r.instruments[n].obsError ?? 0) * 100));
    return errs.length ? Math.max(...errs) : 0;
  };
  const errStr = (v: number) => absolute ? `${sf(v, 2)} ${escapeHtml(unit)}`.trim() : `${sf(v, 1)}%`;
  const cvPassed = (n: string) => { const rows = levels.filter((r) => r.instruments?.[n]); return { pass: rows.filter((r) => r.instruments[n].passFail === "Pass").length, total: rows.length }; };
  const mcPassed = (n: string) => { const rows = mcLevels.filter((r) => r.instruments?.[n]); return { pass: rows.filter((r) => r.instruments[n].passFail === "Pass").length, total: rows.length }; };
  const cvFailing = names.filter((n) => { const p = cvPassed(n); return p.pass < p.total; });
  const mcFailing = comps.filter((n) => { const p = mcPassed(n); return p.pass < p.total; });
  const cvPass = cv.overallPass, mcPass = mc ? mc.overallPass : true;
  const mcPassCount = mc?.passCount ?? 0, mcTotal = mc?.totalCount ?? 0;

  const keyRows = names.map((n, i) => {
    const reg: any = (cv.regression || {})[`${n} vs. Assigned`];
    const c = cvPassed(n);
    let corr = `<td colspan="3" class="text-right" style="color:${MUTED};font-style:italic">Primary for the correlation</td>`;
    if (n !== primary) {
      const dem: any = chosenRegression(mc, n).row; // B14e: the chosen line; Deming for a study saved before
      const ba: any = (mc?.blandAltman || {})[n];
      const m = mcPassed(n);
      const bias = ba ? (absolute ? `${(ba.meanDiff ?? 0) >= 0 ? "+" : ""}${sf(ba.meanDiff ?? 0, 2)} ${escapeHtml(unit)}`.trim() : `${(ba.pctMeanDiff ?? 0) >= 0 ? "+" : ""}${sf(ba.pctMeanDiff ?? 0, 2)}%`) : "---";
      corr = `<td class="text-right">${dem ? sf(dem.slope, 4) : "---"}</td><td class="text-right">${bias}</td><td class="text-right ${m.pass === m.total ? "pass" : "fail"}">${m.pass}/${m.total}</td>`;
    }
    // Page 1's key statistics name each analyzer as its chart legend does (the header lists them in full), so the combined study's longer title still leaves the review block on page 1.
    return `<tr class="${i % 2 === 1 ? "stripe" : ""}"><td>${dot(n)} ${escapeHtml(seriesNickname(n))}</td>
      <td class="text-right">${reg ? sf(reg.slope, 4) : "---"}</td><td class="text-right">${errStr(maxErr(n))}</td><td class="text-right ${c.pass === c.total ? "pass" : "fail"}">${c.pass}/${c.total}</td>${corr}</tr>`;
  }).join("");
  const keyStats = `<table style="font-size:8pt;margin-bottom:6px">
    <thead>
      <tr><th>Analyzer</th><th class="text-right">Slope vs. Assigned</th><th class="text-right">Max Error</th><th class="text-right">Levels Passing</th><th class="text-right">${mcRowType} Slope vs. ${escapeHtml(pNick)}</th><th class="text-right">Mean Bias</th><th class="text-right">Samples Passing</th></tr>
    </thead>
    <tbody>${keyRows}
      <tr><td style="color:${MUTED};font-weight:700">Overall</td><td colspan="3" class="text-right ${cvPass ? "pass" : "fail"}">${cvPass ? "PASS" : "FAIL"} (${cv.passCount}/${cv.totalCount})</td><td colspan="3" class="text-right ${mcPass ? "pass" : "fail"}">${comps.length ? `${mcPass ? "PASS" : "FAIL"} (${mcPassCount}/${mcTotal})` : "No comparison analyzer"}</td></tr>
    </tbody></table>`;

  // Narrative: accuracy per analyzer, agreement per comparison, two determinations, the material, final approval.
  const cfrSection = (study as any)?.cfr || cfrSectionForTestName((study as any)?.testName);
  const adj = criterionAdjective(analyte, study);
  const label = criterionLabel(analyte, study);
  const authority = criterionAuthorityPhrase(analyte, cfrSection, study);
  let narrative = `${levels.length} known-value samples for ${analyte} were run on ${names.length} analyzers. `;
  narrative += cvPass
    ? `<b>Calibration verification: each level on each analyzer was individually evaluated against the ${adj} acceptance criterion (${label}) of ${teaStr} ${authority} (42 CFR §493.1255(b)(2) and §493.1253(b)(3)). All levels on every analyzer satisfied this criterion.</b> `
    : `<b>Calibration verification: each level on each analyzer was individually evaluated against the ${adj} acceptance criterion (${label}) of ${teaStr} ${authority} (42 CFR §493.1255(b)(2) and §493.1253(b)(3)). ${cvFailing.length ? `One or more levels did not satisfy this criterion (${cvFailing.map(seriesNickname).join(", ")}).` : "No analyzer readings were entered."}</b> `;
  if (comps.length) {
    narrative += mcPass
      ? `<b>Correlation: each sample on each comparison analyzer was individually evaluated against the same criterion relative to ${pNick} (42 CFR §493.1281(a)). All samples on every comparison analyzer satisfied this criterion.</b> `
      : `<b>Correlation: each sample on each comparison analyzer was individually evaluated against the same criterion relative to ${pNick} (42 CFR §493.1281(a)). ${mcFailing.length ? `One or more samples did not satisfy this criterion (${mcFailing.map(seriesNickname).join(", ")}).` : "No comparison analyzer readings were entered."}</b> `;
  }
  narrative += `The comparison used ${escapeHtml(material)}, not patient specimens. Final approval and clinical determination must be made by the laboratory director or designee.`;
  const narrativeBox = `
  <div style="margin-top:6px;padding:8px 12px;background:#F7F6F2;border:1px solid #D4D1CA;border-radius:5px;">
    <div style="font-size:7.5pt;font-weight:700;color:#01696F;margin-bottom:3px;letter-spacing:0.04em;text-transform:uppercase;">Study Narrative Summary</div>
    <p style="font-size:8pt;color:#28251D;line-height:1.55;margin:0;">${narrative}</p>
  </div>`;

  // Page 2: regression and level-by-level tables for each half.
  const linRows = names.map((n, i) => {
    const reg: any = (cv.regression || {})[`${n} vs. Assigned`];
    return reg ? `<tr class="${i % 2 === 1 ? "stripe" : ""}"><td>${dot(n)} ${escapeHtml(abbreviateInstrumentName(n))}</td><td class="text-right">${reg.n ?? 0}</td><td class="text-right">${sf(reg.slope, 4)}</td><td class="text-right">${sf(reg.intercept, 4)}</td><td class="text-right">${sf((reg.proportionalBias ?? 0) * 100, 2)}%</td><td class="text-right">${sf(Math.sqrt(reg.r2 ?? 0), 4)}</td></tr>` : "";
  }).join("");
  const cvRows = levels.map((r, ri) => `<tr class="${ri % 2 === 1 ? "stripe" : ""}"><td>${(r as any).customLabel ? escapeHtml(String((r as any).customLabel)) : `L${r.level}`}${censoredReasonLine(r)}</td><td class="text-right">${sf(r.assignedValue, 3)}</td>${names.map((n) => {
    const v = r.instruments[n];
    if (!v) return `<td class="text-right">-</td>`;
    if (v.censored) return `<td class="text-right fail">${escapeHtml(v.censored)}</td>`;
    const err = absolute ? `${v.value - r.assignedValue >= 0 ? "+" : ""}${sf(v.value - r.assignedValue, 2)}` : `${v.obsError >= 0 ? "+" : ""}${sf(v.obsError * 100, 1)}%`;
    return `<td class="text-right ${v.passFail === "Pass" ? "pass" : "fail"}">${sf(v.value, 3)} (${err})</td>`;
  }).join("")}</tr>`).join("");
  const demRows = comps.map((n, i) => {
    const dem: any = chosenRegression(mc, n).row;
    const ba: any = (mc?.blandAltman || {})[n];
    // B14e: a chosen model's line prints its 95% interval beside the slope and intercept.
    const ci = (v: number, lo?: number, hi?: number) => mc?.regressionModel && lo !== undefined && hi !== undefined ? `${sf(v, 4)} (${sf(lo, 3)}-${sf(hi, 3)})` : sf(v, 4);
    return `<tr class="${i % 2 === 1 ? "stripe" : ""}"><td>${dot(n)} ${escapeHtml(abbreviateInstrumentName(n))}</td><td class="text-right">${dem?.n ?? "---"}</td><td class="text-right">${dem ? ci(dem.slope, dem.slopeLo, dem.slopeHi) : "---"}</td><td class="text-right">${dem ? ci(dem.intercept, dem.interceptLo, dem.interceptHi) : "---"}</td><td class="text-right">${dem ? sf(Math.sqrt(dem.r2 ?? 0), 4) : "---"}</td><td class="text-right">${ba ? sf(ba.meanDiff, 3) : "---"}</td><td class="text-right">${ba ? sf(ba.pctMeanDiff, 2) + "%" : "---"}</td></tr>`;
  }).join("");
  const mcRows = mcLevels.map((r, ri) => `<tr class="${ri % 2 === 1 ? "stripe" : ""}"><td>L${r.level}</td><td class="text-right">${sf(r.referenceValue, 3)}</td>${comps.map((n) => {
    const v = r.instruments?.[n];
    if (!v) return `<td class="text-right">-</td>`;
    const d = absolute ? `${v.difference >= 0 ? "+" : ""}${sf(v.difference, 2)}` : `${v.pctDifference >= 0 ? "+" : ""}${sf(v.pctDifference, 1)}%`;
    return `<td class="text-right ${v.passFail === "Pass" ? "pass" : "fail"}">${sf(v.value, 3)} (${d})</td>`;
  }).join("")}</tr>`).join("");
  const errHead = absolute ? `difference from assigned, ${escapeHtml(unit || "units")}` : "% error from assigned";
  const difHead = absolute ? `difference from ${escapeHtml(pNick)}, ${escapeHtml(unit || "units")}` : `% difference from ${escapeHtml(pNick)}`;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>VeritaCheck\u00AE - ${CAL_VER_CORRELATION_NAME} - ${study.testName}</title><style>${CSS}
  .page-num::after { content: "Page " counter(page); }
  body { counter-reset: page; }
  </style></head><body>
  ${footerHTML()}
  ${headerHTML(study, (study as any)._cliaNumber)}

  <!-- material and primary are named in the narrative and the key statistics header -->

  <div class="charts">${charts}</div>

  <hr class="divider">
  <div class="section-label">Key Statistics Summary</div>
  ${keyStats}

  ${narrativeBox}

  ${regulatoryComplianceBoxHTML("cal_ver_correlation", (study as any)._preferredStandards)}

  ${directorReviewHTML(study)}

  <div class="stats-section">
    <div class="section-label">Statistical Analysis and Experimental Results (Continued from page 1)</div>

    <div class="section-label" style="margin-top:8px">Accuracy: Linearity Summary (each analyzer vs. assigned values)</div>
    <table>
      <thead><tr><th></th><th class="text-right">N</th><th class="text-right">Slope</th><th class="text-right">Intercept</th><th class="text-right">Prop. Bias</th><th class="text-right">R</th></tr></thead>
      <tbody>${linRows}</tbody>
    </table>

    <div class="section-label" style="margin-top:8px">Accuracy: Level-by-Level Results (value, ${errHead})</div>
    <table>
      <thead><tr><th></th><th class="text-right">Assigned</th>${names.map((n) => `<th class="text-right">${dot(n)} ${escapeHtml(seriesNickname(n))}</th>`).join("")}</tr></thead>
      <tbody>${cvRows}</tbody>
    </table>

    ${comps.length ? `<hr class="divider" style="margin-top:8px">
    <div class="section-label">Correlation: Regression vs. ${escapeHtml(pNick)} (${mcRowType})</div>
    <table>
      <thead><tr><th></th><th class="text-right">N</th><th class="text-right">Slope</th><th class="text-right">Intercept</th><th class="text-right">R</th><th class="text-right">Mean Bias</th><th class="text-right">Mean % Bias</th></tr></thead>
      <tbody>${demRows}</tbody>
    </table>
    ${mc?.regressionModel ? comps.map((n) => regressionModelNoteHTML(mc as any, n, false)).join("") : `<div style="font-size:6.5pt;color:${MUTED};margin-top:3px">Regression model: Deming.</div>`}
    ${(() => {
      const plots = mc ? comps.map((n) => { const pts = methodCompResidualPoints(mc as any, n); return pts && pts.length ? residualSVG(pts, `Residuals from the ${mcRowType} line: ${seriesNickname(n)}`, `${pNick} (primary)`, comps.length === 1 ? 660 : 320, 170) : ""; }).join("") : "";
      return plots ? `<div class="charts" style="margin-top:6px">${plots}</div>` : "";
    })()}

    <div class="section-label" style="margin-top:8px">Correlation: Sample-by-Sample Results (value, ${difHead})</div>
    <table>
      <thead><tr><th></th><th class="text-right">${dot(primary)} ${escapeHtml(pNick)} (primary)</th>${comps.map((n) => `<th class="text-right">${dot(n)} ${escapeHtml(seriesNickname(n))}</th>`).join("")}</tr></thead>
      <tbody>${mcRows}</tbody>
    </table>` : ""}
  </div>

  ${supportingPageHTML(study, names)}
  </body></html>`;
}

// ─── METHOD COMP HTML report ──────────────────────────────────────────────────
interface MethodCompData {
  levelResults: Array<{
    level: number; referenceValue: number;
    instruments: { [name: string]: { value: number; difference: number; pctDifference: number; passFail: string } };
  }>;
  regression: { [key: string]: { slope: number; intercept: number; proportionalBias: number; r2: number; n: number; see: number; slopeLo?: number; slopeHi?: number; interceptLo?: number; interceptHi?: number; regressionType?: any; cusumH?: number; cusumCritical5?: number; linearityRejected5?: boolean } };
  blandAltman: { [key: string]: { meanDiff: number; sdDiff: number; loa_upper: number; loa_lower: number; pctMeanDiff: number } };
  overallPass: boolean; passCount: number; totalCount: number;
  xRange: { min: number; max: number };
  yRange: { [name: string]: { min: number; max: number } };
  summary: string;
  regressionModel?: RegressionModel; // B14e: absent on a study saved before the choice existed
  regressionRefusals?: { [name: string]: string };
}

// ─── Kappa interpretation (mirrors client) ──────────────────────────────────
function interpretKappa(k: number): string {
  if (k < 0.20) return "Poor";
  if (k <= 0.40) return "Fair";
  if (k <= 0.60) return "Moderate";
  if (k <= 0.80) return "Substantial";
  return "Almost Perfect";
}

// ─── QUALITATIVE METHOD COMPARISON HTML ─────────────────────────────────────
// BUG-022 (2026-10-10): the client stores qualitative / semi-quantitative pass thresholds as fractions (0.90,
// 0.80) while these PDFs print a percent. Accept either and return a percent for display and comparison.
function thresholdPct(t: unknown, fallbackPct: number): number {
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0) return fallbackPct;
  return n <= 1 ? Math.round(n * 10000) / 100 : n;
}

function buildQualitativeHTML(study: Study, results: any): string {
  const allInstrumentNames: string[] = safeJsonParse(study.instruments) || [];
  const primaryName = allInstrumentNames[0] || "Reference";
  const compName = allInstrumentNames[1] || "Comparison";

  const categories: string[] = results.categories || [];
  const matrix: { [ref: string]: { [comp: string]: number } } = results.concordanceMatrix || {};
  const totalSamples: number = results.totalSamples || 0;
  const pctAgreement: number = results.percentAgreement || 0;
  const kappa: number = results.cohensKappa || 0;
  const kappaInterp = interpretKappa(kappa);
  const sensitivity: number = results.sensitivity || 0;
  const specificity: number = results.specificity || 0;
  const passThreshold: number = thresholdPct(results.passThreshold, 90);
  const overallPass: boolean = results.overallPass ?? (pctAgreement >= passThreshold);

  // Build concordance matrix table
  const matrixHeaders = categories.map(c => `<th class="text-center">${c}</th>`).join("");
  const matrixRows = categories.map((ref, ri) => {
    const cells = categories.map(comp => {
      const count = (matrix[ref] && matrix[ref][comp]) || 0;
      const isAgreement = ref === comp;
      const bgColor = isAgreement ? "#dcfce7" : (count > 0 ? "#fee2e2" : "transparent");
      return `<td class="text-center" style="background:${bgColor};font-weight:${count > 0 ? '600' : '400'}">${count}</td>`;
    }).join("");
    return `<tr class="${ri % 2 === 1 ? 'stripe' : ''}"><td style="font-weight:600">${ref}</td>${cells}</tr>`;
  }).join("");

  const verdictText = overallPass
    ? `Qualitative method comparison meets acceptance criteria: ${sf(pctAgreement, 1)}% agreement (threshold: ≥${passThreshold}%)`
    : `Qualitative method comparison does not meet acceptance criteria: ${sf(pctAgreement, 1)}% agreement (threshold: ≥${passThreshold}%)`;

  const narrative = overallPass
    ? `The qualitative method comparison for ${study.testName} demonstrated ${sf(pctAgreement, 1)}% overall agreement between ${primaryName} and ${compName} across ${totalSamples} samples. Cohen's kappa of ${sf(kappa, 3)} indicates "${kappaInterp}" agreement beyond chance. ${categories.length === 2 ? `Sensitivity was ${sf(sensitivity * 100, 1)}% and specificity was ${sf(specificity * 100, 1)}%. ` : ''}These results meet the acceptance threshold of ≥${passThreshold}% agreement. <b>Final approval and clinical determination must be made by the laboratory director or designee.</b>`
    : `The qualitative method comparison for ${study.testName} showed ${sf(pctAgreement, 1)}% overall agreement between ${primaryName} and ${compName} across ${totalSamples} samples. Cohen's kappa of ${sf(kappa, 3)} indicates "${kappaInterp}" agreement beyond chance. ${categories.length === 2 ? `Sensitivity was ${sf(sensitivity * 100, 1)}% and specificity was ${sf(specificity * 100, 1)}%. ` : ''}These results do not meet the acceptance threshold of ≥${passThreshold}% agreement. <b>Final approval and clinical determination must be made by the laboratory director or designee.</b>`;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>VeritaCheck\u00AE - Qualitative Method Comparison - ${study.testName}</title><style>${CSS}
  .page-num::after { content: "Page " counter(page); }
  </style></head><body>
  ${footerHTML()}
  ${headerHTML(study, (study as any)._cliaNumber)}

  <div class="report-title-sub">Reference: ${abbreviateInstrumentName(primaryName)} | Comparison: ${abbreviateInstrumentName(compName)}</div>

  <hr class="divider">
  <div class="section-label">Concordance Matrix</div>
  <table>
    <thead><tr><th>${primaryName} \\ ${compName}</th>${matrixHeaders}</tr></thead>
    <tbody>${matrixRows}</tbody>
  </table>
  <div style="font-size:6.5pt;color:${MUTED};margin-top:3px"><span style="background:#dcfce7;padding:1px 4px;border-radius:2px">Green</span> = agreement &nbsp; <span style="background:#fee2e2;padding:1px 4px;border-radius:2px">Red</span> = discordant</div>

  <hr class="divider" style="margin-top:8px">
  <div class="section-label">Key Statistics</div>
  <table style="font-size:8pt;margin-bottom:6px">
    <tbody>
      <tr><td style="color:${MUTED};font-weight:700;width:25%">Total Samples</td><td style="width:25%">${totalSamples}</td>
          <td style="color:${MUTED};font-weight:700;width:25%">% Agreement</td><td style="width:25%" class="${overallPass ? 'pass' : 'fail'}">${sf(pctAgreement, 1)}%</td></tr>
      <tr><td style="color:${MUTED};font-weight:700">Cohen's Kappa (\u03BA)</td><td>${sf(kappa, 3)} (${kappaInterp})</td>
          <td style="color:${MUTED};font-weight:700">Acceptance Threshold</td><td>\u2265${passThreshold}%</td></tr>
      ${categories.length === 2 ? `<tr><td style="color:${MUTED};font-weight:700">Sensitivity</td><td>${sf(sensitivity * 100, 1)}%</td>
          <td style="color:${MUTED};font-weight:700">Specificity</td><td>${sf(specificity * 100, 1)}%</td></tr>` : ''}
      <tr><td style="color:${MUTED};font-weight:700">Overall</td><td class="${overallOf({ overallPass }, study) ? 'pass' : 'fail'}">${overallOf({ overallPass }, study) ? 'PASS' : 'FAIL'}</td>
          <td></td><td></td></tr>
    </tbody>
  </table>

  <div class="eval-section">
    <hr class="divider">
    <div class="eval-title">Evaluation of Results</div>
    <div class="eval-text">${narrative}</div>
    <div class="verdict ${overallPass ? 'pass-bg' : 'fail-bg'}">${verdictText}</div>
  </div>

  ${regulatoryComplianceBoxHTML(study.studyType, (study as any)._preferredStandards)}
  ${directorReviewHTML(study)}
  ${supportingPageHTML(study, allInstrumentNames, { kind: "qualitative", thresholdPct: passThreshold, scale: categories })}
  </body></html>`;
}

// ─── SEMI-QUANTITATIVE METHOD COMPARISON HTML ───────────────────────────────
function buildSemiQuantHTML(study: Study, results: any): string {
  const allInstrumentNames: string[] = safeJsonParse(study.instruments) || [];
  const primaryName = allInstrumentNames[0] || "Reference";
  const compName = allInstrumentNames[1] || "Comparison";

  const gradeScale: string[] = results.gradeScale || [];
  const matrix: { [ref: string]: { [comp: string]: number } } = results.concordanceMatrix || {};
  const totalSamples: number = results.totalSamples || 0;
  const pctExact: number = results.percentExactAgreement || 0;
  const pctWithinOne: number = results.percentWithinOneGrade || 0;
  const wKappa: number = results.weightedKappa || 0;
  const wKappaInterp = interpretKappa(wKappa);
  const maxDiscrep: number = results.maxDiscrepancy || 0;
  const passThreshold: number = thresholdPct(results.passThreshold, 80);
  const overallPass: boolean = results.overallPass ?? (pctWithinOne >= passThreshold);
  const sampleDetails: any[] = results.sampleDetails || [];

  // Build concordance matrix with color coding
  const matrixHeaders = gradeScale.map(g => `<th class="text-center">${g}</th>`).join("");
  const matrixRows = gradeScale.map((ref, ri) => {
    const refIdx = gradeScale.indexOf(ref);
    const cells = gradeScale.map(comp => {
      const compIdx = gradeScale.indexOf(comp);
      const count = (matrix[ref] && matrix[ref][comp]) || 0;
      const diff = Math.abs(refIdx - compIdx);
      const bgColor = diff === 0 ? "#dcfce7" : diff === 1 ? "#fef9c3" : (count > 0 ? "#fee2e2" : "transparent");
      return `<td class="text-center" style="background:${bgColor};font-weight:${count > 0 ? '600' : '400'}">${count}</td>`;
    }).join("");
    return `<tr class="${ri % 2 === 1 ? 'stripe' : ''}"><td style="font-weight:600">${ref}</td>${cells}</tr>`;
  }).join("");

  // Sample-by-sample detail table
  // BUG-022: the client sends { sample, reference, comparison, gradeDiff, pass } (client/src/lib/calculations.ts
  // SemiQuantSampleDetail); this table read refGrade / compGrade / refIndex / compIndex and printed "undefined".
  // Both shapes are accepted; the grade difference falls back to the grade-scale positions.
  const detailRows = sampleDetails.map((s: any, i: number) => {
    const ref = s.reference ?? s.refGrade;
    const comp = s.comparison ?? s.compGrade;
    const ri = gradeScale.indexOf(String(ref)), ci = gradeScale.indexOf(String(comp));
    const diff = typeof s.gradeDiff === "number" ? s.gradeDiff
      : (typeof s.refIndex === "number" && typeof s.compIndex === "number") ? Math.abs(s.refIndex - s.compIndex)
      : (ri >= 0 && ci >= 0) ? Math.abs(ri - ci) : null;
    const statusClass = diff === 0 ? "pass" : diff === 1 ? "warn" : "fail";
    const statusText = diff === null ? "-" : diff === 0 ? "Exact" : diff === 1 ? "\u00B11" : `\u00B1${diff}`;
    return `<tr class="${i % 2 === 1 ? 'stripe' : ''}">
      <td>S${s.sample ?? s.sampleNum ?? i + 1}</td>
      <td class="text-center">${escHtml(String(ref ?? ""))}</td>
      <td class="text-center">${escHtml(String(comp ?? ""))}</td>
      <td class="text-center ${statusClass}">${statusText}</td>
    </tr>`;
  }).join("");

  const verdictText = overallPass
    ? `Semi-quantitative method comparison meets acceptance criteria: ${sf(pctWithinOne, 1)}% within \u00B11 grade (threshold: \u2265${passThreshold}%)`
    : `Semi-quantitative method comparison does not meet acceptance criteria: ${sf(pctWithinOne, 1)}% within \u00B11 grade (threshold: \u2265${passThreshold}%)`;

  const narrative = overallPass
    ? `The semi-quantitative method comparison for ${study.testName} demonstrated ${sf(pctExact, 1)}% exact agreement and ${sf(pctWithinOne, 1)}% agreement within \u00B11 grade between ${primaryName} and ${compName} across ${totalSamples} samples. The weighted kappa of ${sf(wKappa, 3)} indicates "${wKappaInterp}" ordinal agreement. The maximum discrepancy observed was ${maxDiscrep} grade${maxDiscrep !== 1 ? 's' : ''}. These results meet the acceptance threshold of \u2265${passThreshold}% within \u00B11 grade. <b>Final approval and clinical determination must be made by the laboratory director or designee.</b>`
    : `The semi-quantitative method comparison for ${study.testName} showed ${sf(pctExact, 1)}% exact agreement and ${sf(pctWithinOne, 1)}% agreement within \u00B11 grade between ${primaryName} and ${compName} across ${totalSamples} samples. The weighted kappa of ${sf(wKappa, 3)} indicates "${wKappaInterp}" ordinal agreement. The maximum discrepancy was ${maxDiscrep} grade${maxDiscrep !== 1 ? 's' : ''}. These results do not meet the acceptance threshold of \u2265${passThreshold}% within \u00B11 grade. <b>Final approval and clinical determination must be made by the laboratory director or designee.</b>`;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>VeritaCheck\u00AE - Semi-Quantitative Method Comparison - ${study.testName}</title><style>${CSS}
  .page-num::after { content: "Page " counter(page); }
  </style></head><body>
  ${footerHTML()}
  ${headerHTML(study, (study as any)._cliaNumber)}

  <div class="report-title-sub">Reference: ${abbreviateInstrumentName(primaryName)} | Comparison: ${abbreviateInstrumentName(compName)} | Scale: ${gradeScale.join(" \u2192 ")}</div>

  <hr class="divider">
  <div class="section-label">Concordance Matrix</div>
  <table>
    <thead><tr><th>${primaryName} \\ ${compName}</th>${matrixHeaders}</tr></thead>
    <tbody>${matrixRows}</tbody>
  </table>
  <div style="font-size:6.5pt;color:${MUTED};margin-top:3px"><span style="background:#dcfce7;padding:1px 4px;border-radius:2px">Green</span> = exact &nbsp; <span style="background:#fef9c3;padding:1px 4px;border-radius:2px">Yellow</span> = \u00B11 grade &nbsp; <span style="background:#fee2e2;padding:1px 4px;border-radius:2px">Red</span> = >\u00B11 grade</div>

  <hr class="divider" style="margin-top:8px">
  <div class="section-label">Key Statistics</div>
  <table style="font-size:8pt;margin-bottom:6px">
    <tbody>
      <tr><td style="color:${MUTED};font-weight:700;width:25%">Total Samples</td><td style="width:25%">${totalSamples}</td>
          <td style="color:${MUTED};font-weight:700;width:25%">Exact Agreement</td><td style="width:25%">${sf(pctExact, 1)}%</td></tr>
      <tr><td style="color:${MUTED};font-weight:700">Within \u00B11 Grade</td><td class="${overallPass ? 'pass' : 'fail'}">${sf(pctWithinOne, 1)}%</td>
          <td style="color:${MUTED};font-weight:700">Acceptance Threshold</td><td>\u2265${passThreshold}%</td></tr>
      <tr><td style="color:${MUTED};font-weight:700">Weighted Kappa (\u03BA<sub>w</sub>)</td><td>${sf(wKappa, 3)} (${wKappaInterp})</td>
          <td style="color:${MUTED};font-weight:700">Max Discrepancy</td><td>${maxDiscrep} grade${maxDiscrep !== 1 ? 's' : ''}</td></tr>
      <tr><td style="color:${MUTED};font-weight:700">Overall</td><td class="${overallOf({ overallPass }, study) ? 'pass' : 'fail'}">${overallOf({ overallPass }, study) ? 'PASS' : 'FAIL'}</td>
          <td></td><td></td></tr>
    </tbody>
  </table>

  <div class="eval-section">
    <hr class="divider">
    <div class="eval-title">Evaluation of Results</div>
    <div class="eval-text">${narrative}</div>
    <div class="verdict ${overallPass ? 'pass-bg' : 'fail-bg'}">${verdictText}</div>
  </div>

  ${regulatoryComplianceBoxHTML(study.studyType, (study as any)._preferredStandards)}
  ${directorReviewHTML(study)}

  <div class="stats-section">
    <div class="section-label">Sample-by-Sample Detail</div>
    <table>
      <thead><tr>
        <th>Sample</th><th class="text-center">${primaryName} (Ref)</th><th class="text-center">${compName}</th><th class="text-center">Status</th>
      </tr></thead>
      <tbody>${detailRows}</tbody>
    </table>
  </div>

  ${supportingPageHTML(study, allInstrumentNames, { kind: "semi_quantitative", thresholdPct: passThreshold, scale: gradeScale })}
  </body></html>`;
}

// B14e: under each comparison's regression table, the model and how its intervals are worked out. A study saved before
// the choice existed keeps its footnote and gains only the model's name.
function regressionModelNoteHTML(results: MethodCompData, compName: string, showsOls = true): string {
  const style = `font-size:6.5pt;color:${MUTED};margin-top:3px`;
  if (!results.regressionModel) return `<div style="${style}">95% Confidence Intervals shown in parentheses (OLS only)</div><div style="${style}">Regression model: Deming.</div>`;
  const c = chosenRegression(results, compName);
  const label = REGRESSION_MODEL_LABEL[c.model];
  const parts = [`Regression model: ${label}, chosen for this study. ${REGRESSION_CI_METHOD[c.model]}`];
  if (c.model !== "ols" && showsOls) parts.push("OLS is shown beside it for reference; its 95% intervals use t with n - 2 degrees of freedom.");
  if (c.row && typeof c.row.cusumH === "number") {
    parts.push(`Cusum test for linearity: H = ${sf(c.row.cusumH, 3)}, 5% critical value ${sf(c.row.cusumCritical5 ?? 1.36, 2)}; ${c.row.linearityRejected5 ? "a departure from linearity is detected at the 5% level" : "no departure from linearity is detected at the 5% level"}.`);
  }
  if (c.refused) parts.push(`No ${label} line for ${escapeHtml(compName)}: ${escapeHtml(c.refused)}`);
  return parts.map((p) => `<div style="${style}">${p}</div>`).join("");
}

// B14e: a residual plot on the continuation pages, or nothing when there is no line to measure from.
function residualBlockHTML(points: { x: number; residual: number }[] | null, title: string, xLabel: string): string {
  return points && points.length ? `<div class="charts" style="margin-top:6px">${residualSVG(points, title, xLabel, 660, 170)}</div>` : "";
}

export function buildMethodCompHTML(study: Study, results: MethodCompData): string {
  const allInstrumentNames: string[] = safeJsonParse(study.instruments) || [];
  const primaryName = allInstrumentNames[0] || "Primary";
  const levelResults = results.levelResults || [];
  // Comparison instruments are those that appear in the results' instruments
  const comparisonNames = levelResults.length > 0
    ? Object.keys(levelResults[0].instruments || {})
    : allInstrumentNames.slice(1);

  // Build per-comparison sections
  let comparisonSections = "";
  for (const compName of comparisonNames) {
    // Chart data for this comparison
    const xVals = levelResults.map(r => r.referenceValue);
    const yVals = levelResults.filter(r => r.instruments?.[compName]).map(r => r.instruments[compName].value);
    const corrSvg = scatterSVG(xVals, yVals.length ? yVals : xVals, `${primaryName} (Primary)`, compName, `${compName} vs. ${primaryName}`, true);

    const baEntry = (results.blandAltman || {})[compName];
    // Unit-aware Bland-Altman (an absolute TEa such as Sodium ±4 mmol/L was drawn as ±400%).
    const baSvg = blandAltmanSeriesSVG([{ name: abbreviateInstrumentName(compName), x: levelResults.filter(r => r.instruments?.[compName]).map(r => r.referenceValue), y: levelResults.filter(r => r.instruments?.[compName]).map(r => r.instruments[compName].value) }], study.cliaAllowableError, isAbsoluteTea(study), ((study as any).teaUnit || (study as any).tea_unit || "").trim());

    // Supporting statistics
    const demKey = Object.keys(results.regression || {}).find(k => k.includes(compName) && k.includes("Deming"));
    // B14e: R is the same on every row; a study saved with a model reads it from its chosen line (or OLS).
    const demEntry = results.regressionModel
      ? (chosenRegression(results, compName).row ?? (results.regression || {})[`${compName} vs. Primary (OLS)`])
      : demKey ? (results.regression || {})[demKey] : undefined;
    const corrCoef = demEntry ? sf(Math.sqrt(demEntry.r2 ?? 0), 4) : "---";
    const xRange = results.xRange || { min: 0, max: 0 };
    const xMeanVal = sf(((xRange.min ?? 0) + (xRange.max ?? 0)) / 2, 3);

    const suppStatsLeft = [
      ["Corr Coef (R):", corrCoef],
      ["Mean Bias:", baEntry ? sf(baEntry.meanDiff, 3) : "---"],
      ["Primary Mean:", xMeanVal],
      ["Std Dev Diffs:", baEntry ? sf(baEntry.sdDiff, 3) : "---"],
    ];
    const yRange = results.yRange || {};
    const suppStatsRight = [
      ["Points (Plotted/Total):", `${levelResults.length}/${levelResults.length}`],
      ["Primary Range:", `${sf(xRange.min, 3)} to ${sf(xRange.max, 3)}`],
      ...(yRange[compName] ? [[`${compName} Range:`, `${sf(yRange[compName].min, 3)} to ${sf(yRange[compName].max, 3)}`]] : []),
    ];

    const maxRows = Math.max(suppStatsLeft.length, suppStatsRight.length);
    let suppRows = "";
    for (let i = 0; i < maxRows; i++) {
      const l = suppStatsLeft[i] || ["", ""];
      const r = suppStatsRight[i] || ["", ""];
      suppRows += `<tr>
        <td style="color:${MUTED};font-weight:700;width:22%">${l[0]}</td><td style="width:26%">${l[1]}</td>
        <td style="color:${MUTED};font-weight:700;width:22%">${r[0]}</td><td>${r[1]}</td>
      </tr>`;
    }

    // Regression rows for this comparison only
    const chosen = chosenRegression(results, compName);
    const regRowsForComp = Object.entries(results.regression || {})
      .filter(([name]) => name.includes(compName))
      .map(([name, reg]) => {
        const shortName = reg.regressionType ? String(reg.regressionType) : name.includes("Deming") ? "Deming" : "OLS";
        const slopeStr = reg.slopeLo !== undefined ? `${sf(reg.slope, 4)} (${sf(reg.slopeLo, 3)}-${sf(reg.slopeHi, 3)})` : sf(reg.slope, 4);
        const intStr = reg.interceptLo !== undefined ? `${sf(reg.intercept, 4)} (${sf(reg.interceptLo, 3)}-${sf(reg.interceptHi, 3)})` : sf(reg.intercept, 4);
        // B14e (owner's call 2026-12-01): proportional bias prints plain. Its colour judged slope - 1 against the TEa,
        // which isn't an acceptance rule, so it read as good or bad where the study says neither.
        return `<tr>
          <td>${shortName}</td>
          <td class="text-right">${reg.n ?? 0}</td>
          <td class="text-right">${slopeStr}</td>
          <td class="text-right">${intStr}</td>
          <td class="text-right">${sf(reg.see, 4)}</td>
          <td class="text-right">${sf((reg.proportionalBias ?? 0) * 100, 2)}%</td>
          <td class="text-right">${sf(Math.sqrt(reg.r2 ?? 0), 4)}</td>
          <td class="text-right">${sf(reg.r2, 4)}</td>
        </tr>`;
      }).join("");

    // Bland-Altman row for this comparison
    const baRow = baEntry ? (() => {
      const biasClass = isAbsoluteTea(study)
        ? (Math.abs(baEntry.meanDiff ?? 0) <= study.cliaAllowableError ? "pass" : "fail")
        : (Math.abs(baEntry.pctMeanDiff ?? 0) <= study.cliaAllowableError * 100 ? "pass" : "fail");
      return `<tr>
        <td>${compName}</td>
        <td class="text-right">${sf(baEntry.meanDiff, 4)}</td>
        <td class="text-right ${biasClass}">${sf(baEntry.pctMeanDiff, 2)}%</td>
        <td class="text-right">${sf(baEntry.sdDiff, 4)}</td>
        <td class="text-right">${sf(baEntry.loa_lower, 4)}</td>
        <td class="text-right">${sf(baEntry.loa_upper, 4)}</td>
      </tr>`;
    })() : "";

    comparisonSections += `
    <div class="section-heading" style="margin-top:14px">${compName} vs. ${primaryName} - Method Comparison</div>

    <hr class="divider">
    <div class="section-label">Supporting Statistics</div>
    <table style="font-size:8pt"><tbody>${suppRows}</tbody></table>

    <hr class="divider" style="margin-top:8px">
    <div class="section-label">${chosen.rowType} Regression: ${compName} vs. ${primaryName}</div>
    <table>
      <thead><tr>
        <th>Method</th><th class="text-right">N</th><th class="text-right">Slope (95% CI)</th>
        <th class="text-right">Intercept (95% CI)</th><th class="text-right">SEE</th>
        <th class="text-right">Prop. Bias</th><th class="text-right">R</th><th class="text-right">R\u00B2</th>
      </tr></thead>
      <tbody>${regRowsForComp}</tbody>
    </table>
    ${regressionModelNoteHTML(results, compName)}
    ${residualBlockHTML(methodCompResidualPoints(results as any, compName), `Residuals from the ${chosen.rowType} line: ${compName}`, `${primaryName} (Primary)`)}

    <hr class="divider" style="margin-top:8px">
    <div class="section-label">Bland-Altman Bias Summary</div>
    <table>
      <thead><tr>
        <th>Comparison Method</th><th class="text-right">Mean Bias</th><th class="text-right">Mean % Bias</th>
        <th class="text-right">SD of Diff</th><th class="text-right">95% LoA Lower</th><th class="text-right">95% LoA Upper</th>
      </tr></thead>
      <tbody>${baRow}</tbody>
    </table>
    `;
  }

  // ── TEa criterion extraction for per-sample detail columns ──
  const _isAbsTea = isAbsoluteTea(study);
  const _absFloor = (study as any).cliaAbsoluteFloor ?? (study as any).clia_absolute_floor ?? null;
  const _absUnit  = (study as any).cliaAbsoluteUnit ?? (study as any).clia_absolute_unit ?? '';
  // Determine which criteria apply:
  //   pure-absolute (teaIsPercentage=0, no absFloor): only absolute, no %
  //   pure-percentage (teaIsPercentage=1, no absFloor): only %, no absolute
  //   dual-criterion (teaIsPercentage=1, absFloor set): both % and absolute ("greater of")
  const hasPctCriterion = !_isAbsTea;
  const hasAbsCriterion = _isAbsTea || (_absFloor != null);
  const teaPctDisplay = hasPctCriterion ? `\u00B1${(study.cliaAllowableError * 100).toFixed(1)}%` : '-';
  const teaAbsDisplay = hasAbsCriterion
    ? (_isAbsTea
        ? `\u00B1${study.cliaAllowableError} ${((study as any).teaUnit || (study as any).tea_unit || '').trim()}`
        : `\u00B1${_absFloor} ${_absUnit}`.trim())
    : '-';
  // Numeric thresholds for per-row evaluation
  const teaPctThreshold = hasPctCriterion ? study.cliaAllowableError * 100 : null;   // e.g. 15.0
  const teaAbsThreshold = hasAbsCriterion
    ? (_isAbsTea ? study.cliaAllowableError : _absFloor as number)
    : null;

  // Styling constants for sub-criterion indicator cells
  const SUB_PASS_COLOR  = '#437A22';
  const SUB_PASS_BG     = '#E8F0E1';
  const SUB_NA_COLOR    = '#7A7974';

  // Level-by-level table
  const instrHeaders = comparisonNames.flatMap(n => [
    `<th class="text-right" style="max-width:90px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${n}</th>`,
    `<th class="text-right">Bias</th>`,
    `<th class="text-right">% Diff</th>`,
    `<th class="text-center">TEa %</th>`,
    `<th class="text-center">TEa abs</th>`,
    `<th class="text-center">% Met</th>`,
    `<th class="text-center">Abs Met</th>`,
    `<th class="text-right">Pass?</th>`,
  ]).join("");

  const levelRows = levelResults.map((r, ri) => {
    const instrCells = comparisonNames.flatMap(n => {
      const v = r.instruments[n];
      if (!v) return [`<td>---</td>`, `<td>---</td>`, `<td>---</td>`, `<td class="text-center">-</td>`, `<td class="text-center">-</td>`, `<td class="text-center">-</td>`, `<td class="text-center">-</td>`, `<td>---</td>`];
      const pfClass = v.passFail === "Pass" ? "pass" : "fail";

      // Per-row sub-criterion evaluation
      const pctMet = teaPctThreshold != null ? Math.abs(v.pctDifference) <= teaPctThreshold : null;
      const absMet = teaAbsThreshold != null ? Math.abs(v.difference) <= teaAbsThreshold : null;

      const pctMetCell = pctMet === null
        ? `<td class="text-center" style="color:${SUB_NA_COLOR}">-</td>`
        : pctMet
          ? `<td class="text-center" style="color:${SUB_PASS_COLOR};background:${SUB_PASS_BG};font-weight:600">${iconCheck()}</td>`
          : `<td class="text-center" style="color:${SUB_NA_COLOR}">${iconCross()}</td>`;
      const absMetCell = absMet === null
        ? `<td class="text-center" style="color:${SUB_NA_COLOR}">-</td>`
        : absMet
          ? `<td class="text-center" style="color:${SUB_PASS_COLOR};background:${SUB_PASS_BG};font-weight:600">${iconCheck()}</td>`
          : `<td class="text-center" style="color:${SUB_NA_COLOR}">${iconCross()}</td>`;

      return [
        `<td class="text-right">${sf(v.value, 3)}</td>`,
        `<td class="text-right">${sf(v.difference, 3)}</td>`,
        `<td class="text-right">${sf(v.pctDifference, 2)}%</td>`,
        `<td class="text-center" style="color:${SUB_NA_COLOR};font-size:7pt">${teaPctDisplay}</td>`,
        `<td class="text-center" style="color:${SUB_NA_COLOR};font-size:7pt">${teaAbsDisplay}</td>`,
        pctMetCell,
        absMetCell,
        `<td class="text-right ${pfClass}">${v.passFail}</td>`,
      ];
    }).join("");
    return `<tr class="${ri % 2 === 1 ? "stripe" : ""}">
      <td>${(r as any).customLabel ? escapeHtml(String((r as any).customLabel)) : `S${r.level}`}</td>
      <td class="text-right">${sf(r.referenceValue, 3)}</td>
      ${instrCells}
    </tr>`;
  }).join("");

  // Compact key stats for page 1 — use the first comparison instrument
  const firstCompName = comparisonNames[0] || "";
  const firstDemKey = Object.keys(results.regression || {}).find(k => k.includes(firstCompName) && k.includes("Deming"));
  // B14e: the chosen line (Deming for a study saved before the choice existed, so its page 1 is unchanged).
  const p1Chosen = chosenRegression(results, firstCompName);
  const firstDemEntry = results.regressionModel ? p1Chosen.row : firstDemKey ? (results.regression || {})[firstDemKey] : undefined;
  const firstBAEntry = (results.blandAltman || {})[firstCompName];
  const compactCorrCoef = firstDemEntry ? sf(Math.sqrt(firstDemEntry.r2 ?? 0), 4) : "---";
  const compactDemSlope = firstDemEntry ? sf(firstDemEntry.slope, 4) : "---";
  const compactMeanBias = firstBAEntry ? sf(firstBAEntry.meanDiff, 3) : "---";
  const compactMeanPctBias = firstBAEntry ? sf(firstBAEntry.pctMeanDiff, 2) + "%" : "---";
  const compactMCPassCount = `${results.passCount}/${results.totalCount}`;

  // BUG-056: with two or more comparison analyzers, page 1 charts and key statistics cover all of them.
  const multiComp = comparisonNames.length > 1;
  const compSeries: CompSeries[] = comparisonNames.map(n => {
    const rows = levelResults.filter(r => r.instruments?.[n]);
    return { name: seriesNickname(n), x: rows.map(r => r.referenceValue), y: rows.map(r => r.instruments[n].value) };
  });
  const teaUnitP1 = ((study as any).teaUnit || (study as any).tea_unit || "").trim();
  const multiKeyStats = multiComp ? `<table style="font-size:8pt;margin-bottom:6px">
    <thead><tr><th>Comparison vs. ${escapeHtml(abbreviateInstrumentName(primaryName))}</th><th class="text-right">R</th><th class="text-right">${p1Chosen.rowType} Slope</th><th class="text-right">Mean Bias</th><th class="text-right">Mean % Bias</th><th class="text-right">Points Passing</th></tr></thead>
    <tbody>${comparisonNames.map((n, i) => {
      const dem: any = chosenRegression(results, n).row;
      const ba: any = (results.blandAltman || {})[n];
      const rows = levelResults.filter(r => r.instruments?.[n]);
      const passed = rows.filter(r => r.instruments[n].passFail === "Pass").length;
      return `<tr class="${i % 2 === 1 ? "stripe" : ""}"><td><span style="color:${SERIES_COLORS[i % SERIES_COLORS.length]}">\u25CF</span> ${escapeHtml(abbreviateInstrumentName(n))}</td>
        <td class="text-right">${dem ? sf(Math.sqrt(dem.r2 ?? 0), 4) : "---"}</td><td class="text-right">${dem ? sf(dem.slope, 4) : "---"}</td>
        <td class="text-right">${ba ? sf(ba.meanDiff, 3) : "---"}</td><td class="text-right">${ba ? sf(ba.pctMeanDiff, 2) + "%" : "---"}</td>
        <td class="text-right ${passed === rows.length ? "pass" : "fail"}">${passed}/${rows.length}</td></tr>`;
    }).join("")}
    <tr><td colspan="5" style="color:${MUTED};font-weight:700">Overall</td><td class="text-right ${overallOf(results, study) ? "pass" : "fail"}">${overallOf(results, study) ? "PASS" : "FAIL"} (${results.passCount}/${results.totalCount})</td></tr>
    </tbody></table>` : "";

  // Build charts for just the first comparison for page 1
  const p1xVals = levelResults.map(r => r.referenceValue);
  const p1yVals = levelResults.filter(r => r.instruments?.[firstCompName]).map(r => r.instruments[firstCompName].value);
  // Page-1 charts run shorter (160 vs the default 220) so the narrative, CFR box,
  // and the signed director-review block all fit on page 1 (signature-on-page-1
  // is non-negotiable). The full-height charts still render in the continuation.
  const p1CorrSvg = scatterSVG(p1xVals, p1yVals.length ? p1yVals : p1xVals, `${abbreviateInstrumentName(primaryName)} (Primary)`, abbreviateInstrumentName(firstCompName), `${abbreviateInstrumentName(firstCompName)} vs. ${abbreviateInstrumentName(primaryName)}`, true, 320, 160,
    results.regressionModel && p1Chosen.row ? p1Chosen.row : undefined);
  const p1BaSvg = blandAltmanSeriesSVG(compSeries.slice(0, 1), study.cliaAllowableError, isAbsoluteTea(study), teaUnitP1, 320, 160);

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>VeritaCheck\u00AE - Correlation / Method Comparison - ${study.testName}</title><style>${CSS}
  .page-num::after { content: "Page " counter(page); }
  </style></head><body>
  ${footerHTML()}
  ${headerHTML(study, (study as any)._cliaNumber)}

  <div class="report-title-sub">Primary: ${abbreviateInstrumentName(primaryName)} | Comparison: ${comparisonNames.map(multiComp ? seriesNickname : abbreviateInstrumentName).join(", ")}</div>

  <div class="charts">${multiComp
    ? scatterSeriesSVG(compSeries, `${abbreviateInstrumentName(primaryName)} (Primary)`, `Comparison analyzers vs. ${abbreviateInstrumentName(primaryName)}`, 320, 150)
      + blandAltmanSeriesSVG(compSeries, study.cliaAllowableError, isAbsoluteTea(study), teaUnitP1, 320, 150)
    : p1CorrSvg + p1BaSvg}</div>

  <hr class="divider">
  <div class="section-label">Key Statistics Summary</div>
  ${multiKeyStats}
  <table style="font-size:8pt;margin-bottom:6px;${multiComp ? "display:none" : ""}">
    <tbody>
      <tr><td style="color:${MUTED};font-weight:700;width:25%">Corr Coef (R)</td><td style="width:25%">${compactCorrCoef}</td>
          <td style="color:${MUTED};font-weight:700;width:25%">${p1Chosen.rowType} Slope</td><td style="width:25%">${compactDemSlope}</td></tr>
      <tr><td style="color:${MUTED};font-weight:700">Mean Bias</td><td>${compactMeanBias}</td>
          <td style="color:${MUTED};font-weight:700">Mean % Bias</td><td>${compactMeanPctBias}</td></tr>
      <tr><td style="color:${MUTED};font-weight:700">Points Passing</td><td>${compactMCPassCount}</td>
          <td style="color:${MUTED};font-weight:700">Overall</td><td class="${overallOf(results, study) ? "pass" : "fail"}">${overallOf(results, study) ? "PASS" : "FAIL"}</td></tr>
    </tbody>
  </table>

  ${narrativeHTML("method_comp", results, study.cliaAllowableError, study.testName, study)}

  ${regulatoryComplianceBoxHTML(study.studyType, (study as any)._preferredStandards)}

  ${directorReviewHTML(study, false)}

  <div class="stats-section">
    <div class="section-label">Statistical Analysis and Experimental Results (Continued from page 1)</div>
    ${excludedAndDeterminationHTML(study, true)}

    ${comparisonSections}

    <hr class="divider" style="margin-top:8px">
    <div class="section-label">Sample-by-Sample Comparison Results</div>
    <table style="font-size:7pt">
      <thead><tr>
        <th>Sample</th><th class="text-right" style="max-width:90px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${primaryName} (Primary)</th>${instrHeaders}
      </tr></thead>
      <tbody>${levelRows}</tbody>
    </table>
    ${evalHTML(results.summary, results.overallPass, results.passCount, results.totalCount, study.cliaAllowableError, study)}
  </div>

  ${supportingPageHTML(study, allInstrumentNames)}
  </body></html>`;
}

// ─── PRECISION HTML report ───────────────────────────────────────────────────
export function buildPrecisionHTML(study: Study, results: any): string {
  const instrumentNames: string[] = safeJsonParse(study.instruments) || [];
  const cliaCV = (study.cliaAllowableError * 100).toFixed(1);
  const isAdvanced = results.mode === "advanced";
  const levelResults = results.levelResults || [];

  // Dual-criterion CLIA §493 PT TEa support for precision
  const _absFloor = (study as any).cliaAbsoluteFloor ?? (study as any).clia_absolute_floor ?? null;
  const _absUnit  = (study as any).cliaAbsoluteUnit ?? (study as any).clia_absolute_unit ?? '';
  const hasDual = _absFloor != null && _absUnit;
  const teaStrFull = teaDisplayStr(study);
  // Q239 = 1: a criterion stored in units is judged as 2 SD within it.
  const unitsLimit = isAbsoluteTea(study);
  const allowCVHeader = unitsLimit ? `2 SD / Limit` : hasDual ? `Allow CV% / Floor` : `Allow CV%`;

  const summaryRows = levelResults.map((r: any, i: number) => {
    const pfClass = r.passFail === "Pass" ? "pass" : "fail";
    // For dual-criterion analytes, show both the percent rule and the absolute floor as an SD threshold (k=2)
    const allowCellHTML = unitsLimit
      ? `${sf(2 * (r.sd ?? 0), 3)} / ${teaStrFull}`
      : hasDual
      ? `±${cliaCV}%<br><span style="color:${MUTED};font-size:7pt">or SD≤${(((_absFloor as number)/2)).toFixed(3)} ${_absUnit}</span>`
      : `±${cliaCV}%`;
    return `<tr class="${i % 2 === 1 ? "stripe" : ""}">
      <td>${r.levelName}</td>
      <td class="text-right">${r.n}</td>
      <td class="text-right">${sf(r.mean, 3)}</td>
      <td class="text-right">${sf(r.sd, 3)}</td>
      <td class="text-right">${sf(r.cv, 2)}%</td>
      <td class="text-right">${allowCellHTML}</td>
      <td class="text-right ${pfClass}">${r.passFail}</td>
    </tr>`;
  }).join("");

  const anovaSection = isAdvanced ? `
    <hr class="divider" style="margin-top:8px">
    <div class="section-label">ANOVA Precision Components</div>
    <table>
      <thead><tr>
        <th>Level</th>
        <th class="text-right">Within-Run SD</th><th class="text-right">Within-Run CV%</th>
        <th class="text-right">Between-Run CV%</th>
        <th class="text-right">Between-Day CV%</th>
        <th class="text-right">Total CV%</th>
      </tr></thead>
      <tbody>${levelResults.map((r: any, i: number) => `
        <tr class="${i % 2 === 1 ? "stripe" : ""}">
          <td>${r.levelName}</td>
          <td class="text-right">${r.withinRunSD?.toFixed(4) ?? "-"}</td>
          <td class="text-right">${r.withinRunCV?.toFixed(2) ?? "-"}%</td>
          <td class="text-right">${r.betweenRunCV?.toFixed(2) ?? "-"}%</td>
          <td class="text-right">${r.betweenDayCV?.toFixed(2) ?? "-"}%</td>
          <td class="text-right" style="font-weight:700">${r.totalCV?.toFixed(2) ?? "-"}%</td>
        </tr>`).join("")}
      </tbody>
    </table>` : "";

  const dataPoints = safeJsonParse((study as any).dataPoints, []) || [];
  const valuesSection = levelResults.map((r: any, li: number) => {
    const vals: number[] = dataPoints[li]?.values || [];
    const filtered = vals.filter((v: number) => !isNaN(v));
    if (!filtered.length) return "";
    const rows = [];
    for (let i = 0; i < filtered.length; i += 10) {
      const chunk = filtered.slice(i, i + 10);
      rows.push(`<tr class="${(i / 10) % 2 === 1 ? "stripe" : ""}">${chunk.map((v: number) => `<td class="text-right" style="font-size:7pt">${v}</td>`).join("")}</tr>`);
    }
    return `
      <div style="margin-bottom:8px">
        <div style="font-size:7.5pt;font-weight:700;color:${MUTED};margin-bottom:3px">${r.levelName}</div>
        <table style="font-size:7pt"><tbody>${rows.join("")}</tbody></table>
      </div>`;
  }).join("");

  // ─── Phase 2 parity: CIs, 2 SD range, vendor verdict, plots ────────────────
  const studyAny = study as any;
  const studyVendorSD = studyAny.vendorSd ?? studyAny.vendor_sd ?? results.vendorSD ?? null;
  const studyTargetMean = studyAny.targetMean ?? studyAny.target_mean ?? results.targetMean ?? null;
  const hasParityFields = levelResults.some((r: any) =>
    r.sdCiLower != null || r.meanCiLower != null || r.twoSDRangeLower != null
    || r.vendorVerdict != null || r.bias != null,
  );
  // Render the new statistical detail table only when the calculator has
  // populated parity fields (n >= 2). For legacy studies that pre-date the
  // Phase 1 backfill the levelResults won't carry these fields and the
  // section stays hidden, matching prior behavior.
  const ciSection = hasParityFields ? `
    <hr class="divider" style="margin-top:8px">
    <div class="section-label">Confidence Intervals and Distribution</div>
    <table>
      <thead><tr>
        <th>Level</th>
        <th class="text-right">95% CI for SD</th>
        <th class="text-right">95% CI for Mean</th>
        <th class="text-right">Obs 2 SD Range</th>
        ${studyTargetMean != null ? `<th class="text-right">Bias</th><th class="text-right">% Bias</th>` : ``}
        ${studyVendorSD != null ? `<th class="text-right">Vendor SD Goal</th><th class="text-right">Vendor Verdict</th>` : ``}
      </tr></thead>
      <tbody>${levelResults.map((r: any, i: number) => {
        const ciSD = (r.sdCiLower != null && r.sdCiUpper != null)
          ? `${sf(r.sdCiLower, 3)} to ${sf(r.sdCiUpper, 3)}` : "-";
        const ciMean = (r.meanCiLower != null && r.meanCiUpper != null)
          ? `${sf(r.meanCiLower, 3)} to ${sf(r.meanCiUpper, 3)}` : "-";
        const twoSD = (r.twoSDRangeLower != null && r.twoSDRangeUpper != null)
          ? `${sf(r.twoSDRangeLower, 3)} to ${sf(r.twoSDRangeUpper, 3)}` : "-";
        const biasCol = studyTargetMean != null
          ? `<td class="text-right">${r.bias != null ? sf(r.bias, 3) : "-"}</td>
             <td class="text-right">${r.percentBias != null ? sf(r.percentBias, 2) + "%" : "-"}</td>` : ``;
        let vendorCols = ``;
        if (studyVendorSD != null) {
          const verdict = r.vendorVerdict ?? "-";
          const vColor = verdict === "Pass" ? "#437A22" : verdict === "Fail" ? "#A12C7B" : verdict === "Uncertain" ? "#964219" : MUTED;
          vendorCols = `<td class="text-right">${sf(studyVendorSD, 3)}</td>
            <td class="text-right" style="color:${vColor};font-weight:700">${verdict}</td>`;
        }
        return `<tr class="${i % 2 === 1 ? "stripe" : ""}">
          <td>${r.levelName}</td>
          <td class="text-right">${ciSD}</td>
          <td class="text-right">${ciMean}</td>
          <td class="text-right">${twoSD}</td>
          ${biasCol}${vendorCols}
        </tr>`;
      }).join("")}</tbody>
    </table>` : "";

  // Embed Precision Plot + Histogram for the first level (matches EE which
  // emits one of each per Sample / Level report). Both plots are skipped
  // when n < 2 or SD == 0. Target SD derives from target CV when both target
  // mean and target CV are populated; otherwise the Levey-Jennings uses the
  // observed SD as the SDI scaling (matches EE default behavior).
  const studyTargetCV = studyAny.targetCv ?? studyAny.target_cv ?? null;
  const targetSDForPlot = (studyTargetMean != null && studyTargetCV != null && studyTargetCV > 0)
    ? Number(studyTargetMean) * (Number(studyTargetCV) / 100) : null;
  const firstLevel = levelResults[0];
  const firstValues: number[] = (dataPoints[0]?.values || [])
    .filter((v: any) => v != null && !isNaN(v));
  // Vendor-SD verdict bar: at-a-glance graphic showing observed SD with 95% CI
  // fences against the vendor goal. Conditional — only when vendor SD set.
  // Derive a display unit from teaUnit when it's an actual measurement unit
  // (not "%"); fall back to empty string. Same units shown on the Goal label.
  const vendorVerdictForBar = firstLevel?.vendorVerdict as ("Pass" | "Fail" | "Uncertain" | undefined);
  const vendorSDForBar = studyAny.vendorSd ?? studyAny.vendor_sd ?? null;
  const rawTeaUnit = (study as any).teaUnit ?? (study as any).tea_unit ?? "";
  const unitForBar = rawTeaUnit && rawTeaUnit !== "%" ? rawTeaUnit : "";
  const vendorBarSVG = (firstLevel && vendorSDForBar != null && vendorSDForBar > 0 && vendorVerdictForBar)
    ? vendorSDBarSVG(
        firstLevel.sd,
        firstLevel.sdCiLower ?? null,
        firstLevel.sdCiUpper ?? null,
        Number(vendorSDForBar),
        vendorVerdictForBar,
        unitForBar,
      )
    : "";

  const plotsSection = firstLevel && firstValues.length >= 2 && firstLevel.sd > 0 ? `
    <hr class="divider" style="margin-top:8px">
    <div class="section-label">${vendorBarSVG ? "Precision Plot, Histogram, and Vendor SD Verdict" : "Precision Plot and Histogram"}</div>
    <div style="display:flex;gap:10px;justify-content:center;margin-top:4px;flex-wrap:wrap">
      <div>${precisionPlotSVG(firstValues, firstLevel.mean, firstLevel.sd, studyTargetMean, targetSDForPlot ?? (studyTargetMean != null ? firstLevel.sd : null))}</div>
      <div>${histogramSVG(firstValues, firstLevel.mean, firstLevel.sd, studyTargetMean)}</div>
      ${vendorBarSVG ? `<div>${vendorBarSVG}</div>` : ""}
    </div>` : "";

  // Compact key stats for page 1
  const precMean = levelResults.length > 0 ? sf(levelResults[0].mean, 3) : "---";
  const precSD = levelResults.length > 0 ? sf(levelResults[0].sd, 3) : "---";
  const precMaxCV = levelResults.length > 0 ? sf(Math.max(...levelResults.map((r: any) => r.cv ?? 0)), 2) + "%" : "---";
  const precPassCount = `${results.passCount}/${results.totalCount}`;
  // Phase 2 parity: optional rows that appear on page 1 only when the
  // calculator has populated the corresponding fields.
  const precL0 = levelResults[0] || {};
  const precCiMeanStr = (precL0.meanCiLower != null && precL0.meanCiUpper != null)
    ? `${sf(precL0.meanCiLower, 3)} to ${sf(precL0.meanCiUpper, 3)}` : null;
  const precCiSdStr = (precL0.sdCiLower != null && precL0.sdCiUpper != null)
    ? `${sf(precL0.sdCiLower, 3)} to ${sf(precL0.sdCiUpper, 3)}` : null;
  const precTwoSDStr = (precL0.twoSDRangeLower != null && precL0.twoSDRangeUpper != null)
    ? `${sf(precL0.twoSDRangeLower, 3)} to ${sf(precL0.twoSDRangeUpper, 3)}` : null;
  const precVendorVerdict = precL0.vendorVerdict ?? null;
  const precVendorColor = precVendorVerdict === "Pass" ? "#437A22"
    : precVendorVerdict === "Fail" ? "#A12C7B"
    : precVendorVerdict === "Uncertain" ? "#964219" : MUTED;
  const precVendorSDVal = studyAny.vendorSd ?? studyAny.vendor_sd ?? null;
  const precTargetMeanVal = studyAny.targetMean ?? studyAny.target_mean ?? null;
  const precBiasStr = (precL0.bias != null && precL0.percentBias != null)
    ? `${sf(precL0.bias, 3)} (${sf(precL0.percentBias, 2)}%)` : null;
  const ciAndDistRows = (precCiMeanStr || precCiSdStr || precTwoSDStr) ? `
      <tr><td style="color:${MUTED};font-weight:700">95% CI for Mean</td><td>${precCiMeanStr ?? "-"}</td>
          <td style="color:${MUTED};font-weight:700">95% CI for SD</td><td>${precCiSdStr ?? "-"}</td></tr>
      <tr><td style="color:${MUTED};font-weight:700">Obs 2 SD Range</td><td>${precTwoSDStr ?? "-"}</td>
          <td style="color:${MUTED};font-weight:700">N</td><td>${precL0.n ?? "-"}</td></tr>` : ``;
  const vendorRow = precVendorSDVal != null ? `
      <tr><td style="color:${MUTED};font-weight:700">Vendor SD Goal</td><td>${sf(precVendorSDVal, 3)}</td>
          <td style="color:${MUTED};font-weight:700">Vendor Verdict</td>
          <td style="color:${precVendorColor};font-weight:700">${precVendorVerdict ?? "-"}</td></tr>` : ``;
  const targetRow = precTargetMeanVal != null ? `
      <tr><td style="color:${MUTED};font-weight:700">Target Mean</td><td>${sf(precTargetMeanVal, 3)}</td>
          <td style="color:${MUTED};font-weight:700">Bias (% Bias)</td><td>${precBiasStr ?? "-"}</td></tr>` : ``;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>VeritaCheck\u00AE - Precision Verification (EP15) - ${study.testName}</title><style>${CSS}
  .page-num::after { content: "Page " counter(page); }
  </style></head><body>
  ${footerHTML()}
  ${headerHTML(study, (study as any)._cliaNumber)}

  <hr class="divider">
  <div class="section-label">Key Statistics Summary</div>
  <table style="font-size:8pt;margin-bottom:6px">
    <tbody>
      <tr><td style="color:${MUTED};font-weight:700;width:25%">Mean</td><td style="width:25%">${precMean}</td>
          <td style="color:${MUTED};font-weight:700;width:25%">SD</td><td style="width:25%">${precSD}</td></tr>
      <tr><td style="color:${MUTED};font-weight:700">CV%</td><td>${precMaxCV}</td>
          <td style="color:${MUTED};font-weight:700">Allowable TEa</td><td>${teaStrFull}</td></tr>
      <tr><td style="color:${MUTED};font-weight:700">Points Passing</td><td>${precPassCount}</td>
          <td style="color:${MUTED};font-weight:700">Overall</td><td class="${overallOf(results, study) ? "pass" : "fail"}">${overallOf(results, study) ? "PASS" : "FAIL"}</td></tr>
      ${ciAndDistRows}
      ${vendorRow}
      ${targetRow}
    </tbody>
  </table>

  ${narrativeHTML("precision", results, study.cliaAllowableError, study.testName, study)}

  ${regulatoryComplianceBoxHTML(study.studyType, (study as any)._preferredStandards)}

  ${directorReviewHTML(study)}

  <div class="stats-section">
    <div class="section-label">Statistical Analysis and Experimental Results (Continued from page 1)</div>

    <div class="section-label" style="margin-top:8px">Precision Summary</div>
    <table>
      <thead><tr>
        <th>Level</th><th class="text-right">N</th><th class="text-right">Mean</th>
        <th class="text-right">SD</th><th class="text-right">CV%</th>
        <th class="text-right">${allowCVHeader}</th><th class="text-right">Pass?</th>
      </tr></thead>
      <tbody>${summaryRows}</tbody>
    </table>

    ${anovaSection}

    ${ciSection}

    ${plotsSection}

    ${precisionProfileHTML(results)}

    <hr class="divider" style="margin-top:8px">
    <div class="section-label">Individual Measurements</div>
    ${valuesSection}
    ${evalHTML(results.summary, results.overallPass, results.passCount, results.totalCount, study.cliaAllowableError, study)}
  </div>

  ${supportingPageHTML(study, instrumentNames)}
  </body></html>`;
}

// ─── Error Index Plot SVG ────────────────────────────────────────────────────
function errorIndexSVG(
  xVals: number[], eiVals: number[], title: string, xLabel: string, w = 320, h = 220
): string {
  if (!xVals.length) return `<svg width="${w}" height="${h}"></svg>`;
  const ml = 48, mr = 16, mt = 28, mb = 36;
  const pw = w - ml - mr, ph = h - mt - mb;
  const padX = (Math.max(...xVals) - Math.min(...xVals)) * 0.1 || 1;
  const minEI = Math.min(...eiVals, -1.5), maxEI = Math.max(...eiVals, 1.5);
  const xMin = Math.min(...xVals) - padX, xMax = Math.max(...xVals) + padX;
  const cx = (v: number) => ml + ((v - xMin) / (xMax - xMin)) * pw;
  const cy = (v: number) => mt + ph - ((v - minEI) / (maxEI - minEI)) * ph;

  let grid = "";
  for (let i = 0; i <= 4; i++) {
    const gx = ml + (i / 4) * pw, gy = mt + (i / 4) * ph;
    grid += `<line x1="${gx}" y1="${mt}" x2="${gx}" y2="${mt + ph}" stroke="#dde1e6" stroke-width="0.6"/>`;
    grid += `<line x1="${ml}" y1="${gy}" x2="${ml + pw}" y2="${gy}" stroke="#dde1e6" stroke-width="0.6"/>`;
  }

  const zeroLine = `<line x1="${ml}" y1="${cy(0)}" x2="${ml + pw}" y2="${cy(0)}" stroke="#a0a8b0" stroke-width="0.8"/>`;
  const upper = `<line x1="${ml}" y1="${cy(1)}" x2="${ml + pw}" y2="${cy(1)}" stroke="#dc5050" stroke-width="1.2"/>`;
  const lower = `<line x1="${ml}" y1="${cy(-1)}" x2="${ml + pw}" y2="${cy(-1)}" stroke="#dc5050" stroke-width="1.2"/>`;
  const dots = xVals.map((x, i) => {
    const pass = Math.abs(eiVals[i]) <= 1.0;
    return `<circle cx="${cx(x)}" cy="${cy(eiVals[i])}" r="4" fill="${pass ? "#0e8a82" : "#dc5050"}" opacity="0.85"/>`;
  }).join("");

  return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg" style="background:#f8fafc;border:1px solid #cdd1d6;border-radius:4px">
  <text x="${w / 2}" y="16" text-anchor="middle" font-size="10" font-weight="600" fill="#14141e">${title}</text>
  <rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="white" stroke="#cdd1d6" stroke-width="0.5"/>
  ${grid}${zeroLine}${upper}${lower}${dots}
  <text x="${ml + pw / 2}" y="${h - 4}" text-anchor="middle" font-size="9" fill="#646e78">${xLabel}</text>
  <text x="10" y="${mt + ph / 2}" text-anchor="middle" font-size="9" fill="#646e78" transform="rotate(-90,10,${mt + ph / 2})">Error Index</text>
  <text x="${ml + pw + 4}" y="${cy(1) + 3}" font-size="7" fill="#dc5050">+1.0</text>
  <text x="${ml + pw + 4}" y="${cy(-1) + 3}" font-size="7" fill="#dc5050">-1.0</text>
</svg>`;
}

// ─── Difference Plot SVG (for Lot-to-Lot) ────────────────────────────────────
function differencePlotSVG(
  specimens: number[], pctDiffs: number[], tea: number, w = 320, h = 220, title = "Difference Plot",
  // Q239 = 1: when the criterion is stored in units, pctDiffs are differences in those units and tea is the limit itself.
  unitLabel: string | null = null,
): string {
  if (!specimens.length) return `<svg width="${w}" height="${h}"></svg>`;
  const ml = 48, mr = 16, mt = 28, mb = 36;
  const pw = w - ml - mr, ph = h - mt - mb;
  const teaPct = unitLabel !== null ? tea : tea * 100;
  const minY = Math.min(...pctDiffs, -teaPct - 2), maxY = Math.max(...pctDiffs, teaPct + 2);
  const cx = (v: number) => ml + ((v - 0.5) / (specimens.length + 0.5)) * pw;
  const cy = (v: number) => mt + ph - ((v - minY) / (maxY - minY)) * ph;

  let grid = "";
  for (let i = 0; i <= 4; i++) grid += `<line x1="${ml}" y1="${mt + (i / 4) * ph}" x2="${ml + pw}" y2="${mt + (i / 4) * ph}" stroke="#dde1e6" stroke-width="0.6"/>`;

  const zeroLine = `<line x1="${ml}" y1="${cy(0)}" x2="${ml + pw}" y2="${cy(0)}" stroke="#a0a8b0" stroke-width="0.8"/>`;
  const upper = `<line x1="${ml}" y1="${cy(teaPct)}" x2="${ml + pw}" y2="${cy(teaPct)}" stroke="#dc5050" stroke-width="1.2"/>`;
  const lower = `<line x1="${ml}" y1="${cy(-teaPct)}" x2="${ml + pw}" y2="${cy(-teaPct)}" stroke="#dc5050" stroke-width="1.2"/>`;
  const dots = specimens.map((s, i) => {
    const pass = Math.abs(pctDiffs[i]) <= teaPct;
    return `<circle cx="${cx(s)}" cy="${cy(pctDiffs[i])}" r="4" fill="${pass ? "#0e8a82" : "#dc5050"}" opacity="0.85"/>`;
  }).join("");

  return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg" style="background:#f8fafc;border:1px solid #cdd1d6;border-radius:4px">
  <text x="${w / 2}" y="16" text-anchor="middle" font-size="10" font-weight="600" fill="#14141e">${title}</text>
  <rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="white" stroke="#cdd1d6" stroke-width="0.5"/>
  ${grid}${zeroLine}${upper}${lower}${dots}
  <text x="${ml + pw / 2}" y="${h - 4}" text-anchor="middle" font-size="9" fill="#646e78">Specimen Number</text>
  <text x="10" y="${mt + ph / 2}" text-anchor="middle" font-size="9" fill="#646e78" transform="rotate(-90,10,${mt + ph / 2})">${unitLabel !== null ? `Diff${unitLabel ? ` (${unitLabel})` : ""}` : "% Diff"}</text>
</svg>`;
}

// ─── LOT-TO-LOT HTML report ──────────────────────────────────────────────────
export function buildRefIntervalHTML(study: Study, results: any): string {
  const analyte = results.analyte || study.testName;
  const units = results.units || "";
  const refLow = results.refLow;
  const refHigh = results.refHigh;
  const n = results.n;
  const outsideCount = results.outsideCount;
  const outsidePct = typeof results.outsidePct === "number" ? results.outsidePct.toFixed(1) : "0.0";
  const overallPass = results.overallPass;

  const passClass = overallPass ? "pass" : "fail";
  const verdictText = overallPass ? "Meets CLSI EP28-A3c criteria" : "Does not meet CLSI EP28-A3c criteria";

  const cliaStatement = overallPass
    ? `<b>The reference range verification for ${analyte} meets the criteria per 42 CFR \u00A7493.1253(b)(1)(ii) and CLSI EP28-A3c.</b> Final approval and clinical determination must be made by the laboratory director or designee.`
    : `<b>The reference range verification for ${analyte} does not meet the criteria per 42 CFR \u00A7493.1253(b)(1)(ii) and CLSI EP28-A3c.</b> Final approval and clinical determination must be made by the laboratory director or designee.`;

  const specimens = (results.specimens || []) as { specimenId: string; value: number; inRange: boolean }[];
  const dataRows = specimens.map((s, i) => {
    const pfClass = s.inRange ? "pass" : "fail";
    return `<tr class="${i % 2 === 1 ? "stripe" : ""}">
      <td>${s.specimenId}</td>
      <td class="text-right">${sf(s.value, 4)}</td>
      <td class="text-right">${refLow} – ${refHigh}</td>
      <td class="text-right ${pfClass}">${s.inRange ? "In Range" : "Outside"}</td>
    </tr>`;
  }).join("");

  // Distribution bar chart SVG
  const values = specimens.map(s => s.value);
  const minVal = Math.min(...values, refLow);
  const maxVal = Math.max(...values, refHigh);
  const range = maxVal - minVal || 1;
  const W = 400; const H = 80;
  const toX = (v: number) => ((v - minVal) / range) * (W - 40) + 20;
  const lowX = toX(refLow); const highX = toX(refHigh);
  const dots = specimens.map(s => {
    const x = toX(s.value);
    const color = s.inRange ? "#01696F" : "#C0392B";
    return `<circle cx="${x}" cy="40" r="4" fill="${color}" opacity="0.8"/>`;
  }).join("");
  const chartSVG = `<svg width="${W}" height="${H}" style="display:block;margin:0 auto;">
    <rect x="${lowX}" y="20" width="${highX - lowX}" height="40" fill="#01696F" opacity="0.12" rx="3"/>
    <line x1="${lowX}" y1="15" x2="${lowX}" y2="65" stroke="#01696F" stroke-width="1.5" stroke-dasharray="4,2"/>
    <line x1="${highX}" y1="15" x2="${highX}" y2="65" stroke="#01696F" stroke-width="1.5" stroke-dasharray="4,2"/>
    <text x="${lowX}" y="12" text-anchor="middle" font-size="7" fill="#01696F">${refLow}</text>
    <text x="${highX}" y="12" text-anchor="middle" font-size="7" fill="#01696F">${refHigh}</text>
    <text x="${(lowX + highX) / 2}" y="72" text-anchor="middle" font-size="7" fill="#01696F">Reference Range</text>
    ${dots}
  </svg>`;

  const narrative = `<div style="margin-top:12px;padding:10px 12px;background:#F7F6F2;border:1px solid #D4D1CA;border-radius:5px;">
    <div style="font-size:7.5pt;font-weight:700;color:#01696F;margin-bottom:4px;letter-spacing:0.04em;text-transform:uppercase;">Study Narrative Summary</div>
    <p style="font-size:8pt;color:#28251D;line-height:1.55;margin:0;">${results.summary} ${cliaStatement}</p>
  </div>`;

  const summaryStats = `
    <div class="key-stats">
      <div class="stat-item"><div class="stat-label">Analyte</div><div class="stat-value">${analyte}${units ? " (" + units + ")" : ""}</div></div>
      <div class="stat-item"><div class="stat-label">Reference Range</div><div class="stat-value">${refLow} – ${refHigh} ${units}</div></div>
      <div class="stat-item"><div class="stat-label">Specimens Tested</div><div class="stat-value">${n}</div></div>
      <div class="stat-item"><div class="stat-label">Outside Range</div><div class="stat-value">${outsideCount} (${outsidePct}%)</div></div>
      <div class="stat-item"><div class="stat-label">CLSI EP28-A3c Criterion</div><div class="stat-value">≤10% outside</div></div>
      <div class="stat-item"><div class="stat-label">Result</div><div class="stat-value ${passClass}">${verdictText}</div></div>
    </div>`;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>VeritaCheck\u00AE - Reference Range Verification - ${study.testName}</title><style>${CSS}</style></head><body>
  ${footerHTML()}
  ${headerHTML(study, (study as any)._cliaNumber)}
  <div class="verdict-banner ${passClass}">${overallPass ? "\u2714" : "\u2718"} ${verdictText}</div>
  ${summaryStats}
  <div style="margin:12px 0 6px;font-size:8pt;font-weight:600;color:#01696F;">Distribution Plot</div>
  <div style="margin-bottom:12px;">${chartSVG}</div>
  ${narrative}
  ${regulatoryComplianceBoxHTML("ref_interval", (study as any)._preferredStandards)}
  ${directorReviewHTML(study)}
  <div class="page-break"></div>
  <div class="section-heading">Individual Specimen Results</div>
  <table>
    <thead><tr><th>Specimen ID</th><th class="text-right">Result (${units})</th><th class="text-right">Ref Range</th><th class="text-right">In Range?</th></tr></thead>
    <tbody>${dataRows}</tbody>
  </table>
  </body></html>`;
}

// CLSI EP15-A3 § 6 Accuracy / Bias verification PDF builder.
// Results shape (computed client-side from data_points {analyte, units, levels}):
//   { type: "accuracy_bias", analyte, units,
//     levels: [{ name, assignedValue, mean, sd, pctRecovery, absBias, pass }],
//     maxPctRecovery, minPctRecovery, overallPass, passCount, totalCount, summary }
function buildAccuracyBiasHTML(study: Study, results: any): string {
  const analyte = results.analyte || study.testName;
  const units = results.units || "";
  // Shape produced by StudyResultsPage compute branch and VeritaCheckPage
  // handleSubmit: per level we get name / assigned_value / n / mean / sd /
  // pctRecovery / absBiasPct / absBias / allowance / verdict.
  const levels = (results.levels || []) as Array<{
    name: string;
    assigned_value: number | null;
    n: number;
    mean: number | null;
    sd: number | null;
    pctRecovery: number | null;
    absBiasPct: number | null;
    absBias: number | null;
    allowance: number | null;
    verdict: "pass" | "fail" | "incomplete";
  }>;
  const overallPass = !!results.overallPass;
  const passClass = overallPass ? "pass" : "fail";
  const verdictText = overallPass ? "Meets CLSI EP15-A3 criteria" : "Does not meet CLSI EP15-A3 criteria";

  const cliaStatement = overallPass
    ? `<b>The Accuracy / Bias verification for ${analyte} meets the criteria per 42 CFR §493.1253(b)(1)(i) and CLSI EP15-A3 § 6.</b> Final approval and clinical determination must be made by the laboratory director or designee.`
    : `<b>The Accuracy / Bias verification for ${analyte} does not meet the criteria per 42 CFR §493.1253(b)(1)(i) and CLSI EP15-A3 § 6.</b> Final approval and clinical determination must be made by the laboratory director or designee.`;

  const teaIsPercentage = results.teaIsPercentage !== false;
  const absFloor: number | null = results.absoluteFloor ?? (study as any).cliaAbsoluteFloor ?? null;
  const absUnit: string = results.absoluteUnit || (study as any).cliaAbsoluteUnit || "";
  const teaRaw = study.cliaAllowableError ?? 0;
  const teaPctTxt = teaIsPercentage
    ? `±${(teaRaw * 100).toFixed(1)}%${absFloor ? ` or ±${absFloor} ${absUnit}` : ""}`
    : `±${teaRaw} ${absUnit}`;

  const recoveries = levels.map(l => l.pctRecovery).filter((v): v is number => v !== null && !isNaN(v));
  const maxRecovery = recoveries.length ? Math.max(...recoveries) : 0;
  const minRecovery = recoveries.length ? Math.min(...recoveries) : 0;

  const dataRows = levels.map((l, i) => {
    const pfClass = l.verdict === "pass" ? "pass" : l.verdict === "fail" ? "fail" : "";
    const verdictLabel = l.verdict === "pass" ? "Pass" : l.verdict === "fail" ? "Fail" : "Incomplete";
    return `<tr class="${i % 2 === 1 ? "stripe" : ""}">
      <td>${l.name || `L${i + 1}`}</td>
      <td class="text-right">${l.assigned_value === null ? "-" : sf(l.assigned_value, 3)}</td>
      <td class="text-right">${l.mean === null ? "-" : sf(l.mean, 3)}</td>
      <td class="text-right">${l.sd === null ? "-" : sf(l.sd, 4)}</td>
      <td class="text-right">${l.pctRecovery === null ? "-" : sf(l.pctRecovery, 2) + "%"}</td>
      <td class="text-right">${l.absBiasPct === null ? "-" : sf(l.absBiasPct, 2) + "%"}</td>
      <td class="text-right ${pfClass}">${verdictLabel}</td>
    </tr>`;
  }).join("");

  const summaryStats = `
    <div class="key-stats">
      <div class="stat-item"><div class="stat-label">Analyte</div><div class="stat-value">${analyte}${units ? " (" + units + ")" : ""}</div></div>
      <div class="stat-item"><div class="stat-label">Levels</div><div class="stat-value">${levels.length}</div></div>
      <div class="stat-item"><div class="stat-label">Max % Recovery</div><div class="stat-value">${sf(maxRecovery, 2)}%</div></div>
      <div class="stat-item"><div class="stat-label">Min % Recovery</div><div class="stat-value">${sf(minRecovery, 2)}%</div></div>
      <div class="stat-item"><div class="stat-label">${criterionLabel(study.testName, study)}</div><div class="stat-value">${teaPctTxt}${presetSuffix(study)}</div></div>
      <div class="stat-item"><div class="stat-label">Result</div><div class="stat-value ${passClass}">${verdictText}</div></div>
    </div>`;

  const narrative = `<div style="margin-top:12px;padding:10px 12px;background:#F7F6F2;border:1px solid #D4D1CA;border-radius:5px;">
    <div style="font-size:7.5pt;font-weight:700;color:#01696F;margin-bottom:4px;letter-spacing:0.04em;text-transform:uppercase;">Study Narrative Summary</div>
    <p style="font-size:8pt;color:#28251D;line-height:1.55;margin:0;">${results.summary || ""} ${cliaStatement}</p>
  </div>`;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>VeritaCheck® - Accuracy / Bias Verification - ${study.testName}</title><style>${CSS}</style></head><body>
  ${footerHTML()}
  ${headerHTML(study, (study as any)._cliaNumber)}
  <div class="verdict-banner ${passClass}">${overallPass ? "✔" : "✘"} ${verdictText}</div>
  ${summaryStats}
  ${narrative}
  ${regulatoryComplianceBoxHTML("accuracy_bias", (study as any)._preferredStandards)}
  ${directorReviewHTML(study)}
  <div class="page-break"></div>
  <div class="section-heading">Per-Level Accuracy / Bias Results</div>
  <p style="font-size:8pt;color:#666;margin:0 0 8px;">EP15-A3 § 6: bias estimation by comparison of mean measured value to the assigned reference value. Pass criterion: |observed bias| ≤ stated allowable error (TEa).</p>
  <table>
    <thead><tr>
      <th>Level</th>
      <th class="text-right">Assigned${units ? " (" + units + ")" : ""}</th>
      <th class="text-right">Mean</th>
      <th class="text-right">SD</th>
      <th class="text-right">% Recovery</th>
      <th class="text-right">|Bias|</th>
      <th class="text-right">Verdict</th>
    </tr></thead>
    <tbody>${dataRows}</tbody>
  </table>
  </body></html>`;
}

// Manual Differential (Rümke / CLSI H20). dataPoints is the input object
// { cellsCounted, referenceSource, classes:[{name, manualCount, referencePct}] }.
// Recomputes the per-class binomial 95% CI + verdict via the shared evaluator so
// the PDF is authoritative. Acceptance: each cell class is within limits when the
// reference (automated) percentage falls inside the exact binomial (Rümke) 95%
// CI of the manual count; overall passes when every class is within.
function buildManualDiffHTML(study: Study): string {
  let input: any = {};
  try { input = typeof (study as any).dataPoints === "string" ? JSON.parse((study as any).dataPoints) : ((study as any).dataPoints || {}); } catch {}
  const res = evaluateManualDiff({
    cellsCounted: Number(input.cellsCounted) || 0,
    referenceSource: input.referenceSource || "",
    classes: Array.isArray(input.classes) ? input.classes : [],
  });
  const N = res.cellsCounted;
  const refSrc = res.referenceSource || "the automated differential";
  const overallPass = res.overallPass;
  const passClass = overallPass ? "pass" : "fail";
  const verdictText = overallPass ? "Meets Rümke 95% confidence limits" : "Exceeds Rümke 95% confidence limits";
  const exceededNames = res.classes.filter(c => !c.within).map(c => c.name).join(", ");

  // Parallel PASS / FAIL sentence structure per the regulatory-language rule;
  // only "meets" vs "does not meet" changes. No directive language on a fail.
  const cliaStatement = overallPass
    ? `<b>The manual differential comparison meets the acceptance criteria per 42 CFR §493.1281 and CLSI H20: every cell class fell within the Rümke 95% confidence limits for a ${N}-cell count.</b> Final approval and clinical determination must be made by the laboratory director or designee.`
    : `<b>The manual differential comparison does not meet the acceptance criteria per 42 CFR §493.1281 and CLSI H20: ${exceededNames} exceeded the Rümke 95% confidence limits for a ${N}-cell count.</b> Final approval and clinical determination must be made by the laboratory director or designee.`;

  const narrativeSummary = `Manual differential compared against ${refSrc}. ${N} cells counted. Each cell class was judged acceptable when the reference percentage fell within the exact binomial (Rümke) 95% confidence interval of the manual count, per CLSI H20. The interval widens for low-frequency classes and narrows as more cells are counted, which is why a fixed percentage tolerance is not applied.`;

  const dataRows = res.classes.map((c, i) => {
    const pfClass = c.within ? "pass" : "fail";
    const label = c.within ? "Within" : "Exceeds";
    const refTxt = Number.isFinite(c.referencePct) ? sf(c.referencePct, 1) + "%" : "-";
    return `<tr class="${i % 2 === 1 ? "stripe" : ""}">
      <td>${c.name}</td>
      <td class="text-right">${c.manualCount} / ${N}</td>
      <td class="text-right">${sf(c.manualPct, 1)}%</td>
      <td class="text-right">${refTxt}</td>
      <td class="text-right">${sf(c.ciLoPct, 1)} to ${sf(c.ciHiPct, 1)}%</td>
      <td class="text-right ${pfClass}">${label}</td>
    </tr>`;
  }).join("");

  const summaryStats = `
    <div class="key-stats">
      <div class="stat-item"><div class="stat-label">Reference Method</div><div class="stat-value">${refSrc}</div></div>
      <div class="stat-item"><div class="stat-label">Cells Counted</div><div class="stat-value">${N}</div></div>
      <div class="stat-item"><div class="stat-label">Cell Classes</div><div class="stat-value">${res.classes.length}</div></div>
      <div class="stat-item"><div class="stat-label">Acceptance</div><div class="stat-value">Rümke 95% CI (CLSI H20)</div></div>
      <div class="stat-item"><div class="stat-label">Result</div><div class="stat-value ${passClass}">${verdictText}</div></div>
    </div>`;

  const narrative = `<div style="margin-top:12px;padding:10px 12px;background:#F7F6F2;border:1px solid #D4D1CA;border-radius:5px;">
    <div style="font-size:7.5pt;font-weight:700;color:#01696F;margin-bottom:4px;letter-spacing:0.04em;text-transform:uppercase;">Study Narrative Summary</div>
    <p style="font-size:8pt;color:#28251D;line-height:1.55;margin:0;">${narrativeSummary} ${cliaStatement}</p>
  </div>`;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>VeritaCheck® - Manual Differential (Rümke) - ${study.testName}</title><style>${CSS}</style></head><body>
  ${footerHTML()}
  ${headerHTML(study, (study as any)._cliaNumber)}
  <div class="verdict-banner ${passClass}">${overallPass ? "✔" : "✘"} ${verdictText}</div>
  ${summaryStats}
  ${narrative}
  ${directorReviewHTML(study)}
  <div class="page-break"></div>
  <div class="section-heading">Per-Cell-Class Results: Rümke 95% Confidence Limits</div>
  <p style="font-size:8pt;color:#666;margin:0 0 8px;">CLSI H20: the acceptable variation in a differential percentage is the binomial sampling error at the number of cells counted (Rümke's confidence limits). Each cell class is acceptable when the reference percentage falls within the exact binomial 95% confidence interval of the manual count.</p>
  <table>
    <thead><tr>
      <th>Cell class</th>
      <th class="text-right">Manual (x / N)</th>
      <th class="text-right">Manual %</th>
      <th class="text-right">Reference %</th>
      <th class="text-right">Rümke 95% CI</th>
      <th class="text-right">Result</th>
    </tr></thead>
    <tbody>${dataRows}</tbody>
  </table>
  </body></html>`;
}

// Heparin Therapeutic Range, aPTT vs Anti-Xa (Brill-Edwards) (REQ-124, Michael Q134 = 1; layout = the approved mock).
// dataPoints is the input object; the shared evaluator recomputes everything, so the PDF is authoritative. Page 1: the
// range, prior lot, chart, regression, sample-set criteria, the narrative and the director review. Page 2: every sample.
function buildHeparinRangeHTML(study: Study): string {
  let input: any = {};
  try { input = typeof (study as any).dataPoints === "string" ? JSON.parse((study as any).dataPoints) : ((study as any).dataPoints || {}); } catch {}
  const inp = normalizeHeparinInput(input);
  const res = evaluateHeparinRange(inp);
  const passClass = res.meets ? "pass" : "fail";
  const { determination, detail } = heparinRangeNarrative(res, inp.reagentLot, study.instrument);
  const f1 = (v: number | null) => (v === null || !Number.isFinite(v) ? "-" : v.toFixed(1));
  const range = res.rangeLowRounded !== null && res.rangeHighRounded !== null ? `${res.rangeLowRounded} to ${res.rangeHighRounded} s` : "Not calculated";
  const prior = inp.priorLow != null && inp.priorHigh != null ? `${sf(inp.priorLow, 0)} to ${sf(inp.priorHigh, 0)} s` : "Not entered";
  const change = inp.priorLow != null && inp.priorHigh != null && res.rangeLowRounded !== null && res.rangeHighRounded !== null
    ? `${res.rangeLowRounded - Math.round(inp.priorLow) >= 0 ? "+" : ""}${res.rangeLowRounded - Math.round(inp.priorLow)} s / ${res.rangeHighRounded - Math.round(inp.priorHigh) >= 0 ? "+" : ""}${res.rangeHighRounded - Math.round(inp.priorHigh)} s` : "-";
  const lotLine = [
    `aPTT reagent lot: ${escapeHtml(inp.reagentLot || "Not entered")}${inp.reagentExp ? ` (exp ${escapeHtml(inp.reagentExp)})` : ""}`,
    `Anti-Xa: ${escapeHtml(inp.antiXaMethod || "Not entered")}${inp.antiXaLot ? `, lot ${escapeHtml(inp.antiXaLot)}` : ""}`,
  ].join(" &middot; ");
  const criteriaRows = res.criteria.map((c) => `<tr><td>${escapeHtml(c.label)}</td><td>${escapeHtml(c.value)}</td><td class="${c.met ? "pass" : "fail"}">${c.met ? "Met" : "Not met"}</td></tr>`).join("");
  const sampleRows = res.rows.map((s, i) => `<tr class="${i % 2 === 1 ? "stripe" : ""}" style="${s.included ? "" : "color:#7A7974;"}">
      <td>${escapeHtml(s.id)}</td><td>${escapeHtml(s.patientCode || "-")}</td>
      <td class="text-right">${s.antiXa === null ? "-" : s.antiXa.toFixed(2)}</td><td class="text-right">${s.aptt === null ? "-" : sf(s.aptt, 1)}</td>
      <td class="text-right">${s.inr === null ? "-" : s.inr.toFixed(1)}</td><td>${s.plasma === "frozen" ? "Frozen" : "Fresh"}</td>
      <td class="text-right">${f1(s.residual)}</td>
      <td>${s.included ? "Included" : s.exclude ? `Excluded: ${escapeHtml(s.excludeReason || "no reason entered")}` : "Not used (value missing)"}${s.flags.length ? `<br><span style="color:#964219;">${escapeHtml(s.flags.join("; "))}</span>` : ""}</td>
    </tr>`).join("");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>VeritaCheck® - Heparin Therapeutic Range - ${escapeHtml(study.testName)}</title><style>${CSS}
  .hr-two { display:flex; gap:12px; align-items:flex-start; margin-top:6px; } .hr-two > div { flex:1; }
  .hr-two table td, .hr-two table th { border-bottom:1px solid #eef0f2; }
  .hr-lots { font-size:7.5pt; color:${MUTED}; text-align:center; margin-bottom:4px; }
  .hr-samples th { text-align:left; } .hr-samples th.text-right { text-align:right; }</style></head><body>
  ${footerHTML()}
  ${headerHTML(study, (study as any)._cliaNumber)}
  <div class="hr-lots">${lotLine} &middot; Target anti-Xa ${inp.targetLow} to ${inp.targetHigh} IU/mL</div>
  <div class="verdict ${res.meets ? "pass-bg" : "fail-bg"}">${res.meets ? "✔ Sample set meets the study criteria" : "✘ Sample set does not meet the study criteria"}</div>
  <div class="key-stats">
    <div class="stat-item"><div class="stat-label">aPTT therapeutic range</div><div class="stat-value ${passClass}">${range}</div></div>
    <div class="stat-item"><div class="stat-label">Prior lot${inp.priorLot ? ` ${escapeHtml(inp.priorLot)}` : ""}</div><div class="stat-value">${prior}</div></div>
    <div class="stat-item"><div class="stat-label">Samples included</div><div class="stat-value">${res.n} of ${res.entered}</div></div>
    <div class="stat-item"><div class="stat-label">Correlation r</div><div class="stat-value">${res.r === null ? "-" : res.r.toFixed(3)}</div></div>
  </div>
  <div class="hr-two">
    <div>${heparinRangeChartSVG(res)}<div style="font-size:6.5pt;color:${MUTED};">Filled: included. Open red: excluded. Dashed: aPTT at the anti-Xa targets.</div></div>
    <div>
      <div class="section-label" style="text-align:left;">Regression (ordinary least squares, aPTT on anti-Xa)</div>
      <table>
        <tr><td>Slope</td><td class="text-right">${f1(res.slope)} s per IU/mL</td></tr>
        <tr><td>Intercept</td><td class="text-right">${f1(res.intercept)} s</td></tr>
        <tr><td>r / r&sup2;</td><td class="text-right">${res.r === null ? "-" : `${res.r.toFixed(3)} / ${(res.r2 as number).toFixed(3)}`}</td></tr>
        <tr><td>Standard error of estimate</td><td class="text-right">${f1(res.see)} s</td></tr>
        <tr><td>aPTT at ${inp.targetLow} IU/mL</td><td class="text-right"><b>${f1(res.rangeLow)} s</b></td></tr>
        <tr><td>aPTT at ${inp.targetHigh} IU/mL</td><td class="text-right"><b>${f1(res.rangeHigh)} s</b></td></tr>
        <tr><td>Change from prior lot</td><td class="text-right">${change}</td></tr>
      </table>
      <div class="section-label" style="text-align:left;">Sample set criteria</div>
      <table>${criteriaRows}</table>
    </div>
  </div>
  <div style="margin-top:8px;padding:8px 12px;background:#F7F6F2;border:1px solid #D4D1CA;border-radius:5px;">
    <div style="font-size:7.5pt;font-weight:700;color:#01696F;margin-bottom:4px;letter-spacing:0.04em;text-transform:uppercase;">Study Narrative Summary</div>
    <p style="font-size:8pt;color:#28251D;line-height:1.5;margin:0;"><b>${determination}</b> ${escapeHtml(detail)}</p>
  </div>
  ${directorReviewHTML(study)}
  <div style="page-break-before:always;"></div>
  <div class="section-label" style="text-align:left;">Individual results</div>
  <table class="hr-samples">
    <thead><tr><th>Sample</th><th>Patient code</th><th class="text-right">Anti-Xa (IU/mL)</th><th class="text-right">aPTT (s)</th><th class="text-right">INR</th><th>Plasma</th><th class="text-right">Residual (s)</th><th>Status</th></tr></thead>
    <tbody>${sampleRows}</tbody>
  </table>
  <p style="font-size:7pt;color:${MUTED};margin-top:8px;line-height:1.4;">Method: Marlar RA, Clement B, Gausman J. Activated partial thromboplastin time monitoring of unfractionated heparin therapy: issues and recommendations. Semin Thromb Hemost. 2017;43:253-260 (Table 2). Marlar RA, Gausman J. The optimum number and types of plasma samples necessary for an accurate activated partial thromboplastin time-based heparin therapeutic range. Arch Pathol Lab Med. 2013;137:77-82. Brill-Edwards P, et al. Establishing a therapeutic range for heparin therapy. Ann Intern Med. 1993;119:104-109. Patient codes are de-identified by the laboratory; no PHI is entered.</p>
  </body></html>`;
}

// CLSI EP06 verification: linearity of the analytical measurement range via
// OLS regression of per-level measured-mean vs assigned target. Results shape
// matches what StudyResultsPage computes + handleSubmit persists. Acceptance:
// |slope - 1| * 100 <= TEa% AND r^2 >= 0.95.
// ─── SVG chart helpers (shared by linearity / reportable_range) ─────────────
// Self-contained inline SVG so the same string renders identically in the
// browser (StudyResultsPage) and in Puppeteer-generated PDFs. All sizing,
// colors, and line weights are inline so no external CSS dependency.
// 700x440 viewBox; 70/20/40/60 left/right/top/bottom padding.

interface ChartPoint { x: number; y: number; verdict: "pass" | "fail" | "incomplete"; name: string }

function pointColor(v: "pass" | "fail" | "incomplete"): string {
  return v === "pass" ? "#437A22" : v === "fail" ? "#A12C7B" : "#7A7974";
}

function niceTicks(min: number, max: number, count = 5): number[] {
  if (!isFinite(min) || !isFinite(max) || max === min) return [min];
  const step = (max - min) / count;
  return Array.from({ length: count + 1 }, (_, i) => min + step * i);
}

function fmtTick(v: number): string {
  if (!isFinite(v)) return "";
  if (Math.abs(v) >= 100) return v.toFixed(0);
  if (Math.abs(v) >= 10) return v.toFixed(1);
  return v.toFixed(2);
}

function linearityChartSVG(
  points: ChartPoint[],
  slope: number,
  intercept: number,
  r2: number,
  units: string,
): string {
  if (points.length === 0) return "";
  const padL = 70, padR = 20, padT = 40, padB = 60;
  const W = 700, H = 440;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const xs = points.map(p => p.x);
  const ys = points.map(p => p.y);
  const xMin = Math.min(...xs), xMax = Math.max(...xs);
  const yMin = Math.min(...ys, xMin), yMax = Math.max(...ys, xMax);
  // 5% padding around data so points aren't on the axis
  const xRange = xMax - xMin || 1;
  const yRange = yMax - yMin || 1;
  const xLo = xMin - xRange * 0.05, xHi = xMax + xRange * 0.05;
  const yLo = yMin - yRange * 0.05, yHi = yMax + yRange * 0.05;
  const sx = (x: number) => padL + ((x - xLo) / (xHi - xLo)) * plotW;
  const sy = (y: number) => padT + plotH - ((y - yLo) / (yHi - yLo)) * plotH;

  const xTicks = niceTicks(xLo, xHi, 5);
  const yTicks = niceTicks(yLo, yHi, 5);

  const xAxis = `
    <line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="#28251D" stroke-width="1"/>
    ${xTicks.map(t => `<line x1="${sx(t)}" y1="${padT + plotH}" x2="${sx(t)}" y2="${padT + plotH + 4}" stroke="#28251D" stroke-width="1"/><text x="${sx(t)}" y="${padT + plotH + 18}" text-anchor="middle" font-size="10" fill="#28251D" font-family="Arial">${fmtTick(t)}</text>`).join("")}
    <text x="${padL + plotW / 2}" y="${H - 12}" text-anchor="middle" font-size="11" fill="#28251D" font-family="Arial" font-weight="600">Assigned${units ? " (" + units + ")" : ""}</text>
  `;
  const yAxis = `
    <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#28251D" stroke-width="1"/>
    ${yTicks.map(t => `<line x1="${padL - 4}" y1="${sy(t)}" x2="${padL}" y2="${sy(t)}" stroke="#28251D" stroke-width="1"/><text x="${padL - 8}" y="${sy(t) + 3}" text-anchor="end" font-size="10" fill="#28251D" font-family="Arial">${fmtTick(t)}</text>`).join("")}
    <text x="20" y="${padT + plotH / 2}" text-anchor="middle" font-size="11" fill="#28251D" font-family="Arial" font-weight="600" transform="rotate(-90, 20, ${padT + plotH / 2})">Measured Mean${units ? " (" + units + ")" : ""}</text>
  `;
  // Identity line y=x clipped to plot area
  const identityXa = Math.max(xLo, yLo);
  const identityXb = Math.min(xHi, yHi);
  const identityLine = identityXa < identityXb
    ? `<line x1="${sx(identityXa)}" y1="${sy(identityXa)}" x2="${sx(identityXb)}" y2="${sy(identityXb)}" stroke="#7A7974" stroke-width="1.2" stroke-dasharray="4,3"/>`
    : "";
  // Regression line y = slope * x + intercept, clipped to plot area
  const regYa = slope * xLo + intercept;
  const regYb = slope * xHi + intercept;
  const regLine = `<line x1="${sx(xLo)}" y1="${sy(regYa)}" x2="${sx(xHi)}" y2="${sy(regYb)}" stroke="#01696F" stroke-width="2"/>`;

  const dots = points.map(p =>
    `<circle cx="${sx(p.x)}" cy="${sy(p.y)}" r="5" fill="${pointColor(p.verdict)}" stroke="#28251D" stroke-width="1"/>
     <title>${p.name}: assigned ${p.x.toFixed(2)}, measured ${p.y.toFixed(2)}</title>`
  ).join("");

  const legend = `
    <g transform="translate(${padL + plotW - 180}, ${padT + plotH - 72})">
      <rect x="0" y="0" width="170" height="64" fill="white" fill-opacity="0.9" stroke="#D4D1CA" stroke-width="1" rx="3"/>
      <line x1="8" y1="14" x2="28" y2="14" stroke="#01696F" stroke-width="2"/><text x="34" y="17" font-size="10" font-family="Arial" fill="#28251D">Regression line</text>
      <line x1="8" y1="30" x2="28" y2="30" stroke="#7A7974" stroke-width="1.2" stroke-dasharray="4,3"/><text x="34" y="33" font-size="10" font-family="Arial" fill="#28251D">Identity (y = x)</text>
      <text x="8" y="50" font-size="10" font-family="Arial" fill="#28251D">Slope: ${slope.toFixed(4)}, r²: ${r2.toFixed(4)}</text>
    </g>
  `;

  return `
    <div style="margin:14px 0;page-break-inside:avoid;">
      <svg viewBox="0 0 ${W} ${H}" width="100%" style="max-width:700px;display:block;">
        <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="#FAFAF8" stroke="#D4D1CA" stroke-width="1"/>
        ${xAxis}
        ${yAxis}
        ${identityLine}
        ${regLine}
        ${dots}
        ${legend}
      </svg>
    </div>`;
}

function reportableRangeChartSVG(
  points: ChartPoint[],
  teaIsPercentage: boolean,
  tea: number,
  absoluteFloor: number | null,
  absoluteUnit: string,
  claimedLow: number | null,
  claimedHigh: number | null,
  units: string,
): string {
  if (points.length === 0) return "";
  const padL = 70, padR = 20, padT = 40, padB = 60;
  const W = 700, H = 440;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const xs = points.map(p => p.x);
  const ys = points.map(p => p.y);
  // Extend bounds to include claimed range so the vertical markers always land in-frame
  const allX = [...xs, ...(claimedLow !== null ? [claimedLow] : []), ...(claimedHigh !== null ? [claimedHigh] : [])];
  const xMin = Math.min(...allX), xMax = Math.max(...allX);
  const yMin = Math.min(...ys, xMin), yMax = Math.max(...ys, xMax);
  const xRange = xMax - xMin || 1;
  const yRange = yMax - yMin || 1;
  const xLo = xMin - xRange * 0.05, xHi = xMax + xRange * 0.05;
  const yLo = yMin - yRange * 0.05, yHi = yMax + yRange * 0.05;
  const sx = (x: number) => padL + ((x - xLo) / (xHi - xLo)) * plotW;
  const sy = (y: number) => padT + plotH - ((y - yLo) / (yHi - yLo)) * plotH;

  // TEa band around y=x. At each x, the allowed y is x ± max(pctAllowance, absFloor).
  // Render as a polygon: upper edge first, lower edge reversed.
  const bandX = niceTicks(Math.max(xLo, 0), xHi, 20);
  const upperPts: string[] = [];
  const lowerPts: string[] = [];
  for (const x of bandX) {
    const pctAllow = teaIsPercentage ? Math.abs(x) * tea : 0;
    const absAllow = teaIsPercentage ? (absoluteFloor ?? 0) : tea;
    const allow = Math.max(pctAllow, absAllow);
    upperPts.push(`${sx(x)},${sy(x + allow)}`);
    lowerPts.unshift(`${sx(x)},${sy(x - allow)}`);
  }
  const band = `<polygon points="${upperPts.join(" ")} ${lowerPts.join(" ")}" fill="#01696F" fill-opacity="0.10" stroke="none"/>`;

  // Identity line y=x
  const identityXa = Math.max(xLo, yLo);
  const identityXb = Math.min(xHi, yHi);
  const identityLine = identityXa < identityXb
    ? `<line x1="${sx(identityXa)}" y1="${sy(identityXa)}" x2="${sx(identityXb)}" y2="${sy(identityXb)}" stroke="#01696F" stroke-width="1.5" stroke-dasharray="4,3"/>`
    : "";

  // Vertical claimed-range markers
  const clMarker = claimedLow !== null
    ? `<line x1="${sx(claimedLow)}" y1="${padT}" x2="${sx(claimedLow)}" y2="${padT + plotH}" stroke="#964219" stroke-width="1.2" stroke-dasharray="2,3"/>
       <text x="${sx(claimedLow)}" y="${padT - 6}" text-anchor="middle" font-size="9" fill="#964219" font-family="Arial">Claimed Low: ${claimedLow}</text>`
    : "";
  const chMarker = claimedHigh !== null
    ? `<line x1="${sx(claimedHigh)}" y1="${padT}" x2="${sx(claimedHigh)}" y2="${padT + plotH}" stroke="#964219" stroke-width="1.2" stroke-dasharray="2,3"/>
       <text x="${sx(claimedHigh)}" y="${padT - 6}" text-anchor="middle" font-size="9" fill="#964219" font-family="Arial">Claimed High: ${claimedHigh}</text>`
    : "";

  const xTicks = niceTicks(xLo, xHi, 5);
  const yTicks = niceTicks(yLo, yHi, 5);
  const xAxis = `
    <line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="#28251D" stroke-width="1"/>
    ${xTicks.map(t => `<line x1="${sx(t)}" y1="${padT + plotH}" x2="${sx(t)}" y2="${padT + plotH + 4}" stroke="#28251D" stroke-width="1"/><text x="${sx(t)}" y="${padT + plotH + 18}" text-anchor="middle" font-size="10" fill="#28251D" font-family="Arial">${fmtTick(t)}</text>`).join("")}
    <text x="${padL + plotW / 2}" y="${H - 12}" text-anchor="middle" font-size="11" fill="#28251D" font-family="Arial" font-weight="600">Assigned${units ? " (" + units + ")" : ""}</text>
  `;
  const yAxis = `
    <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#28251D" stroke-width="1"/>
    ${yTicks.map(t => `<line x1="${padL - 4}" y1="${sy(t)}" x2="${padL}" y2="${sy(t)}" stroke="#28251D" stroke-width="1"/><text x="${padL - 8}" y="${sy(t) + 3}" text-anchor="end" font-size="10" fill="#28251D" font-family="Arial">${fmtTick(t)}</text>`).join("")}
    <text x="20" y="${padT + plotH / 2}" text-anchor="middle" font-size="11" fill="#28251D" font-family="Arial" font-weight="600" transform="rotate(-90, 20, ${padT + plotH / 2})">Measured Mean${units ? " (" + units + ")" : ""}</text>
  `;

  const dots = points.map(p =>
    `<circle cx="${sx(p.x)}" cy="${sy(p.y)}" r="5" fill="${pointColor(p.verdict)}" stroke="#28251D" stroke-width="1"/>
     <title>${p.name}: assigned ${p.x.toFixed(2)}, measured ${p.y.toFixed(2)}</title>`
  ).join("");

  const teaLabel = teaIsPercentage
    ? `±${(tea * 100).toFixed(1)}%${absoluteFloor ? ` or ±${absoluteFloor} ${absoluteUnit}` : ""}`
    : `±${tea} ${absoluteUnit}`;
  const legend = `
    <g transform="translate(${padL + plotW - 190}, ${padT + plotH - 70})">
      <rect x="0" y="0" width="180" height="62" fill="white" fill-opacity="0.92" stroke="#D4D1CA" stroke-width="1" rx="3"/>
      <rect x="8" y="6" width="20" height="10" fill="#01696F" fill-opacity="0.10" stroke="#01696F" stroke-width="0.5"/><text x="34" y="15" font-size="10" font-family="Arial" fill="#28251D">TEa band: ${teaLabel}</text>
      <line x1="8" y1="30" x2="28" y2="30" stroke="#964219" stroke-width="1.2" stroke-dasharray="2,3"/><text x="34" y="33" font-size="10" font-family="Arial" fill="#28251D">Claimed range</text>
      <line x1="8" y1="46" x2="28" y2="46" stroke="#01696F" stroke-width="1.5" stroke-dasharray="4,3"/><text x="34" y="49" font-size="10" font-family="Arial" fill="#28251D">Identity (y = x)</text>
    </g>
  `;

  return `
    <div style="margin:14px 0;page-break-inside:avoid;">
      <svg viewBox="0 0 ${W} ${H}" width="100%" style="max-width:700px;display:block;">
        <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="#FAFAF8" stroke="#D4D1CA" stroke-width="1"/>
        ${band}
        ${xAxis}
        ${yAxis}
        ${identityLine}
        ${clMarker}
        ${chMarker}
        ${dots}
        ${legend}
      </svg>
    </div>`;
}

export function buildLinearityHTML(study: Study, results: any): string {
  const analyte = results.analyte || study.testName;
  const units = results.units || "";
  const levels = (results.levels || []) as Array<{
    name: string;
    assigned_value: number | null;
    n: number;
    mean: number | null;
    sd: number | null;
    pctRecovery: number | null;
    absBias?: number | null;
    verdict: "pass" | "fail" | "incomplete";
    censoredReasons?: string[]; // M1: a censored replicate that can't be within the level's limit
  }>;
  const overallPass = !!results.overallPass;
  const passClass = overallPass ? "pass" : "fail";
  const verdictText = overallPass ? "Meets CLSI EP06 criteria" : "Does not meet CLSI EP06 criteria";

  const cliaStatement = overallPass
    ? `<b>The Linearity verification for ${analyte} meets the criteria per 42 CFR §493.1253(b)(1)(i)(C) and CLSI EP06.</b> Final approval and clinical determination must be made by the laboratory director or designee.`
    : `<b>The Linearity verification for ${analyte} does not meet the criteria per 42 CFR §493.1253(b)(1)(i)(C) and CLSI EP06.</b> Final approval and clinical determination must be made by the laboratory director or designee.`;

  const slope = Number(results.slope ?? 0);
  const intercept = Number(results.intercept ?? 0);
  const r2 = Number(results.r2 ?? 0);
  const slopeBiasPct = Number(results.slopeBiasPct ?? 0);
  const teaIsPercentage = results.teaIsPercentage !== false;
  const teaRaw = study.cliaAllowableError ?? 0;
  const teaPctTxt = teaIsPercentage ? `${(teaRaw * 100).toFixed(1)}%` : `${teaRaw} ${units}`;

  const dataRows = levels.map((l, i) => {
    const pfClass = l.verdict === "pass" ? "pass" : l.verdict === "fail" ? "fail" : "";
    const verdictLabel = l.verdict === "pass" ? "Pass" : l.verdict === "fail" ? "Fail" : "Incomplete";
    return `<tr class="${i % 2 === 1 ? "stripe" : ""}">
      <td>${escapeHtml(String(l.name || `L${i + 1}`))}${censoredReasonLine(l)}</td>
      <td class="text-right">${l.assigned_value === null ? "-" : sf(l.assigned_value, 3)}</td>
      <td class="text-right">${l.n}</td>
      <td class="text-right">${l.mean === null ? "-" : sf(l.mean, 3)}</td>
      <td class="text-right">${l.sd === null ? "-" : sf(l.sd, 4)}</td>
      <td class="text-right">${l.pctRecovery === null ? "-" : sf(l.pctRecovery, 2) + "%"}</td>
      ${teaIsPercentage ? "" : `<td class="text-right">${l.absBias === null || l.absBias === undefined ? "-" : sf(l.absBias, 3)}</td>`}
      <td class="text-right ${pfClass}">${verdictLabel}</td>
    </tr>`;
  }).join("");

  const summaryStats = `
    <div class="key-stats">
      <div class="stat-item"><div class="stat-label">Analyte</div><div class="stat-value">${analyte}${units ? " (" + units + ")" : ""}</div></div>
      <div class="stat-item"><div class="stat-label">Levels</div><div class="stat-value">${levels.length}</div></div>
      <div class="stat-item"><div class="stat-label">Slope</div><div class="stat-value">${sf(slope, 4)}</div></div>
      <div class="stat-item"><div class="stat-label">Intercept</div><div class="stat-value">${sf(intercept, 3)}</div></div>
      <div class="stat-item"><div class="stat-label">r²</div><div class="stat-value">${sf(r2, 4)}</div></div>
      <div class="stat-item"><div class="stat-label">|Slope - 1|</div><div class="stat-value">${sf(slopeBiasPct, 2)}%</div></div>
      <div class="stat-item"><div class="stat-label">${criterionLabel(study.testName, study)}</div><div class="stat-value">±${teaPctTxt}${presetSuffix(study)}</div></div>
      <div class="stat-item"><div class="stat-label">Result</div><div class="stat-value ${passClass}">${verdictText}</div></div>
    </div>`;

  // Coverage Summary block (informational, only when claimed AMR provided).
  // Surfaces verified range vs claimed AMR plus the unverified gap so the
  // director's adjudication on coverage adequacy is visible on the signed
  // page. Per 42 CFR §493.1255 + CLSI EP06: CLIA does not impose a numerical
  // coverage threshold; the lab may report to a narrower verified range
  // than the manufacturer's claim with director sign-off.
  const cov = (results as any).coverage;
  let coverageBlock = "";
  if (cov && typeof cov === "object"
      && Number.isFinite(cov.claimed_low) && Number.isFinite(cov.claimed_high)
      && Number.isFinite(cov.verified_low) && Number.isFinite(cov.verified_high)) {
    const cLowTxt = sf(cov.claimed_low, 3);
    const cHighTxt = sf(cov.claimed_high, 3);
    const vLowTxt = sf(cov.verified_low, 3);
    const vHighTxt = sf(cov.verified_high, 3);
    const upperGapPct = Number(cov.upper_gap_pct ?? 0);
    const lowerGapPct = Number(cov.lower_gap_pct ?? 0);
    const totalGapPct = upperGapPct + lowerGapPct;
    const gapBadge = totalGapPct <= 0
      ? `<span style="color:#437A22;font-weight:700">Full claimed AMR verified</span>`
      : `<span style="color:#964219;font-weight:700">${sf(totalGapPct, 1)}% of claimed AMR not verified by this study</span>`;
    const gapDetail = totalGapPct <= 0
      ? `The verified range matches or exceeds the manufacturer's claimed AMR. No coverage gap to adjudicate.`
      : `Verified range is ${vLowTxt} to ${vHighTxt} ${units || "units"}; manufacturer's claimed AMR is ${cLowTxt} to ${cHighTxt} ${units || "units"}. Upper unverified portion: ${sf(upperGapPct, 1)}%. Lower unverified portion: ${sf(lowerGapPct, 1)}%. The medical director or designee adjudicates whether the verified range is acceptable for clinical reporting, whether the lab's reportable range should be narrowed to match the verified bounds, or whether a follow-up study with material spanning the gap is needed. CLIA (42 CFR §493.1255) and CLSI EP06 do not impose a numerical coverage threshold; coverage adequacy is a clinical judgment.`;
    coverageBlock = `<div style="margin-top:10px;padding:10px 12px;background:#EBF3F8;border:1px solid #01696F;border-radius:5px;">
      <div style="font-size:7.5pt;font-weight:700;color:#01696F;margin-bottom:4px;letter-spacing:0.04em;text-transform:uppercase;">Coverage Summary</div>
      <p style="font-size:8pt;color:#28251D;line-height:1.55;margin:0 0 4px;">${gapBadge}</p>
      <p style="font-size:8pt;color:#28251D;line-height:1.55;margin:0;">${gapDetail}</p>
    </div>`;
  }

  const narrative = `<div style="margin-top:12px;padding:10px 12px;background:#F7F6F2;border:1px solid #D4D1CA;border-radius:5px;">
    <div style="font-size:7.5pt;font-weight:700;color:#01696F;margin-bottom:4px;letter-spacing:0.04em;text-transform:uppercase;">Study Narrative Summary</div>
    <p style="font-size:8pt;color:#28251D;line-height:1.55;margin:0;">${results.summary || ""} ${cliaStatement}</p>
  </div>`;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>VeritaCheck® - Linearity Verification - ${study.testName}</title><style>${CSS}</style></head><body>
  ${footerHTML()}
  ${headerHTML(study, (study as any)._cliaNumber)}
  <div class="verdict-banner ${passClass}">${overallPass ? "✔" : "✘"} ${verdictText}</div>
  ${summaryStats}
  ${coverageBlock}
  ${narrative}
  ${regulatoryComplianceBoxHTML("linearity", (study as any)._preferredStandards)}
  ${directorReviewHTML(study)}
  <div class="page-break"></div>
  <div class="section-heading">Per-Level Linearity Results</div>
  <p style="font-size:8pt;color:#666;margin:0 0 8px;">${teaIsPercentage
    ? "EP06: linearity of the analytical measurement range. Acceptance: |slope - 1| × 100 ≤ TEa% AND r² ≥ 0.95. Per-level verdict reflects bias against TEa at the level mean."
    : `EP06: linearity of the analytical measurement range. Acceptance for a limit in units: every level's mean within ±${teaPctTxt} of its assigned value AND r² ≥ 0.95.`}</p>
  ${linearityChartSVG(
    levels.filter(l => l.assigned_value !== null && l.mean !== null).map(l => ({ x: l.assigned_value as number, y: l.mean as number, verdict: l.verdict, name: l.name })),
    slope,
    intercept,
    r2,
    units,
  )}
  <table>
    <thead><tr>
      <th>Level</th>
      <th class="text-right">Assigned${units ? " (" + units + ")" : ""}</th>
      <th class="text-right">N</th>
      <th class="text-right">Mean</th>
      <th class="text-right">SD</th>
      <th class="text-right">% Recovery</th>
      ${teaIsPercentage ? "" : `<th class="text-right">|Mean - Assigned|${units ? " (" + units + ")" : ""}</th>`}
      <th class="text-right">Verdict</th>
    </tr></thead>
    <tbody>${dataRows}</tbody>
  </table>
  ${residualBlockHTML(linearityResidualPoints(results), "Residuals from the fitted line (level mean minus fitted)", `Assigned${units ? ` (${units})` : ""}`)}
  </body></html>`;
}

// Reportable Range / AMR Verification per CLIA 493.1255. Reports the lab's
// declared claimed range alongside per-level recovery/bias. Acceptance is the
// dual-criterion S493 allowance at every level.
function buildReportableRangeHTML(study: Study, results: any): string {
  const analyte = results.analyte || study.testName;
  const units = results.units || "";
  const levels = (results.levels || []) as Array<{
    name: string;
    assigned_value: number | null;
    n: number;
    mean: number | null;
    sd: number | null;
    pctRecovery: number | null;
    absBiasPct: number | null;
    verdict: "pass" | "fail" | "incomplete";
  }>;
  const overallPass = !!results.overallPass;
  const passClass = overallPass ? "pass" : "fail";
  const verdictText = overallPass ? "Meets CLIA §493.1255 criteria" : "Does not meet CLIA §493.1255 criteria";
  const claimedLow = results.claimed_range_low;
  const claimedHigh = results.claimed_range_high;
  const claimedRangeTxt = (claimedLow !== null && claimedLow !== undefined && claimedHigh !== null && claimedHigh !== undefined)
    ? `${claimedLow} to ${claimedHigh}${units ? " " + units : ""}`
    : "Not specified";

  const cliaStatement = overallPass
    ? `<b>The Reportable Range verification for ${analyte} meets the criteria per 42 CFR §493.1255 and verifies the laboratory's claimed analytical measurement range of ${claimedRangeTxt}.</b> Final approval and clinical determination must be made by the laboratory director or designee.`
    : `<b>The Reportable Range verification for ${analyte} does not meet the criteria per 42 CFR §493.1255 against the laboratory's claimed analytical measurement range of ${claimedRangeTxt}.</b> Final approval and clinical determination must be made by the laboratory director or designee.`;

  const teaIsPercentage = results.teaIsPercentage !== false;
  const absFloor: number | null = results.absoluteFloor ?? (study as any).cliaAbsoluteFloor ?? null;
  const absUnit: string = results.absoluteUnit || (study as any).cliaAbsoluteUnit || "";
  const teaRaw = study.cliaAllowableError ?? 0;
  const teaPctTxt = teaIsPercentage
    ? `±${(teaRaw * 100).toFixed(1)}%${absFloor ? ` or ±${absFloor} ${absUnit}` : ""}`
    : `±${teaRaw} ${absUnit}`;

  const dataRows = levels.map((l, i) => {
    const pfClass = l.verdict === "pass" ? "pass" : l.verdict === "fail" ? "fail" : "";
    const verdictLabel = l.verdict === "pass" ? "Pass" : l.verdict === "fail" ? "Fail" : "Incomplete";
    return `<tr class="${i % 2 === 1 ? "stripe" : ""}">
      <td>${l.name || `L${i + 1}`}</td>
      <td class="text-right">${l.assigned_value === null ? "-" : sf(l.assigned_value, 3)}</td>
      <td class="text-right">${l.n}</td>
      <td class="text-right">${l.mean === null ? "-" : sf(l.mean, 3)}</td>
      <td class="text-right">${l.sd === null ? "-" : sf(l.sd, 4)}</td>
      <td class="text-right">${l.pctRecovery === null ? "-" : sf(l.pctRecovery, 2) + "%"}</td>
      <td class="text-right">${l.absBiasPct === null ? "-" : sf(l.absBiasPct, 2) + "%"}</td>
      <td class="text-right ${pfClass}">${verdictLabel}</td>
    </tr>`;
  }).join("");

  const summaryStats = `
    <div class="key-stats">
      <div class="stat-item"><div class="stat-label">Analyte</div><div class="stat-value">${analyte}${units ? " (" + units + ")" : ""}</div></div>
      <div class="stat-item"><div class="stat-label">Claimed Reportable Range</div><div class="stat-value">${claimedRangeTxt}</div></div>
      <div class="stat-item"><div class="stat-label">Levels Tested</div><div class="stat-value">${levels.length}</div></div>
      <div class="stat-item"><div class="stat-label">${criterionLabel(study.testName, study)}</div><div class="stat-value">${teaPctTxt}${presetSuffix(study)}</div></div>
      <div class="stat-item"><div class="stat-label">Result</div><div class="stat-value ${passClass}">${verdictText}</div></div>
    </div>`;

  const narrative = `<div style="margin-top:12px;padding:10px 12px;background:#F7F6F2;border:1px solid #D4D1CA;border-radius:5px;">
    <div style="font-size:7.5pt;font-weight:700;color:#01696F;margin-bottom:4px;letter-spacing:0.04em;text-transform:uppercase;">Study Narrative Summary</div>
    <p style="font-size:8pt;color:#28251D;line-height:1.55;margin:0;">${results.summary || ""} ${cliaStatement}</p>
  </div>`;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>VeritaCheck® - Reportable Range Verification - ${study.testName}</title><style>${CSS}</style></head><body>
  ${footerHTML()}
  ${headerHTML(study, (study as any)._cliaNumber)}
  <div class="verdict-banner ${passClass}">${overallPass ? "✔" : "✘"} ${verdictText}</div>
  ${summaryStats}
  ${narrative}
  ${regulatoryComplianceBoxHTML("reportable_range", (study as any)._preferredStandards)}
  ${directorReviewHTML(study)}
  <div class="page-break"></div>
  <div class="section-heading">Per-Level Reportable Range Results</div>
  <p style="font-size:8pt;color:#666;margin:0 0 8px;">CLIA §493.1255: verification of the analytical measurement range claimed by the laboratory. Acceptance: per-level |observed bias| ≤ stated allowable error (TEa) using the dual-criterion (percent or absolute) allowance.</p>
  ${reportableRangeChartSVG(
    levels.filter(l => l.assigned_value !== null && l.mean !== null).map(l => ({ x: l.assigned_value as number, y: l.mean as number, verdict: l.verdict, name: l.name })),
    teaIsPercentage,
    teaRaw,
    absFloor,
    absUnit,
    typeof claimedLow === "number" ? claimedLow : null,
    typeof claimedHigh === "number" ? claimedHigh : null,
    units,
  )}
  <table>
    <thead><tr>
      <th>Level</th>
      <th class="text-right">Assigned${units ? " (" + units + ")" : ""}</th>
      <th class="text-right">N</th>
      <th class="text-right">Mean</th>
      <th class="text-right">SD</th>
      <th class="text-right">% Recovery</th>
      <th class="text-right">|Bias| %</th>
      <th class="text-right">Verdict</th>
    </tr></thead>
    <tbody>${dataRows}</tbody>
  </table>
  </body></html>`;
}

function buildCarryoverHTML(study: Study, results: any): string {
  // Results shape: { specimens: [{sequence, sample_type, value, classification}],
  //   mean_L, mean_H, n_LL, n_LH, mean_LL, mean_LH, sd_LL, sd_LH,
  //   carryover_absolute, carryover_pct, error_limit, overallPass, summary,
  //   units }
  const units = results.units || "";
  const analyte = study.testName;
  const specimens = (results.specimens || []) as { sequence: number; sample_type: "L" | "H"; value: number; classification?: string }[];
  const overallPass = !!results.overallPass;
  const passClass = overallPass ? "pass" : "fail";
  const verdictText = overallPass ? "Meets CLSI EP10-A3 criteria" : "Does not meet CLSI EP10-A3 criteria";

  const cliaStatement = overallPass
    ? `<b>The carryover verification for ${analyte} meets the criteria per 42 CFR §493.1253(b)(2) and CLSI EP10-A3.</b> Final approval and clinical determination must be made by the laboratory director or designee.`
    : `<b>The carryover verification for ${analyte} does not meet the criteria per 42 CFR §493.1253(b)(2) and CLSI EP10-A3.</b> Final approval and clinical determination must be made by the laboratory director or designee.`;

  const dataRows = specimens.map((s, i) => {
    const cls = s.classification || "";
    return `<tr class="${i % 2 === 1 ? "stripe" : ""}">
      <td class="text-right">${s.sequence}</td>
      <td>${s.sample_type === "L" ? "Low" : "High"}</td>
      <td class="text-right">${sf(s.value, 4)}${units ? " " + units : ""}</td>
      <td>${cls}</td>
    </tr>`;
  }).join("");

  const fmtNum = (v: any, d = 3) => (v === null || v === undefined || isNaN(v)) ? "&mdash;" : Number(v).toFixed(d);
  const fmtPct = (v: any) => (v === null || v === undefined || isNaN(v)) ? "&mdash;" : Number(v).toFixed(3) + "%";

  const summaryStats = `
    <div class="key-stats">
      <div class="stat-item"><div class="stat-label">Analyte</div><div class="stat-value">${analyte}${units ? " (" + units + ")" : ""}</div></div>
      <div class="stat-item"><div class="stat-label">Specimens Run</div><div class="stat-value">${specimens.length}</div></div>
      <div class="stat-item"><div class="stat-label">Low Material Mean</div><div class="stat-value">${fmtNum(results.mean_L)}</div></div>
      <div class="stat-item"><div class="stat-label">High Material Mean</div><div class="stat-value">${fmtNum(results.mean_H)}</div></div>
      <div class="stat-item"><div class="stat-label">N (L-after-L)</div><div class="stat-value">${results.n_LL || 0}</div></div>
      <div class="stat-item"><div class="stat-label">N (L-after-H)</div><div class="stat-value">${results.n_LH || 0}</div></div>
      <div class="stat-item"><div class="stat-label">Mean L-after-L</div><div class="stat-value">${fmtNum(results.mean_LL)}</div></div>
      <div class="stat-item"><div class="stat-label">Mean L-after-H</div><div class="stat-value">${fmtNum(results.mean_LH)}</div></div>
      <div class="stat-item"><div class="stat-label">SD L-after-L</div><div class="stat-value">${fmtNum(results.sd_LL)}</div></div>
      <div class="stat-item"><div class="stat-label">SD L-after-H</div><div class="stat-value">${fmtNum(results.sd_LH)}</div></div>
      <div class="stat-item"><div class="stat-label">Carryover (absolute)</div><div class="stat-value">${fmtNum(results.carryover_absolute)}</div></div>
      <div class="stat-item"><div class="stat-label">Carryover (%)</div><div class="stat-value">${fmtPct(results.carryover_pct)}</div></div>
      <div class="stat-item"><div class="stat-label">Error Limit (3 x SD-LL)</div><div class="stat-value">${fmtNum(results.error_limit)}</div></div>
      <div class="stat-item"><div class="stat-label">Result</div><div class="stat-value ${passClass}">${verdictText}</div></div>
    </div>`;

  const narrative = `<div style="margin-top:12px;padding:10px 12px;background:#F7F6F2;border:1px solid #D4D1CA;border-radius:5px;">
    <div style="font-size:7.5pt;font-weight:700;color:#01696F;margin-bottom:4px;letter-spacing:0.04em;text-transform:uppercase;">Study Narrative Summary</div>
    <p style="font-size:8pt;color:#28251D;line-height:1.55;margin:0;">${results.summary || ""} ${cliaStatement}</p>
  </div>`;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>VeritaCheck® - Carryover Verification - ${study.testName}</title><style>${CSS}</style></head><body>
  ${footerHTML()}
  ${headerHTML(study, (study as any)._cliaNumber)}
  <div class="verdict-banner ${passClass}">${overallPass ? "✔" : "✘"} ${verdictText}</div>
  ${summaryStats}
  ${narrative}
  ${regulatoryComplianceBoxHTML("carryover", (study as any)._preferredStandards)}
  ${directorReviewHTML(study)}
  <div class="page-break"></div>
  <div class="section-heading">Individual Specimen Sequence</div>
  <p style="font-size:8pt;color:#666;margin:0 0 8px;">EP10-A3 protocol: 21 alternating Low/High specimens. Each Low specimen is classified by the type of the immediately preceding specimen. L-after-L specimens reflect intrinsic precision; L-after-H specimens capture any carryover contamination from the preceding High aspiration.</p>
  <table>
    <thead><tr><th class="text-right">#</th><th>Material</th><th class="text-right">Value</th><th>Classification</th></tr></thead>
    <tbody>${dataRows}</tbody>
  </table>
  </body></html>`;
}

function buildSensitivityHTML(study: Study, results: any): string {
  // EP17-A2 results shape: { mode, lob: {parametric, nonParametric, meanBlank, sdBlank,
  // nBlank, byLot?}, lod: {value, lobUsed, cBeta, sdLowLevel, nLowLevel, nLowLevelSamples?, cbetaMethod?}, loq: {value,
  // byLevel[], cvThreshold, biasThreshold} | null, manufacturerClaim?, overallPass, summary }
  const mode: "establishment" | "verification" = results.mode || "establishment";
  const analyte = (study as any).testName || "Analyte";
  const units = study.teaUnit || "";
  const overallPass = results.overallPass;
  const passClass = overallPass ? "pass" : "fail";
  const verdictText = overallPass
    ? (mode === "establishment" ? "Meets CLSI EP17-A2 establishment criteria" : "Verifies manufacturer's sensitivity claims per CLSI EP17-A2")
    : (mode === "establishment" ? "Does not meet CLSI EP17-A2 establishment criteria" : "Does not verify manufacturer's sensitivity claims per CLSI EP17-A2");

  const lob = results.lob || {};
  const lod = results.lod || {};
  const loq = results.loq || null;
  const mfg = results.manufacturerClaim || {};
  // BUG-190: a formula result prints its factor with how it was worked out (shared/lodFactor.ts); a result saved with
  // the superseded table prints as it always did.
  const lodWorking = lodFactorWorking(lod);

  const cfrCite = mode === "establishment"
    ? "42 CFR §493.1253(b)(2)(iii)"
    : "42 CFR §493.1253(b)(1)";

  const cliaStatement = overallPass
    ? (mode === "establishment"
        ? `<b>The analytical sensitivity for ${analyte} meets the criteria for establishment of performance specifications per ${cfrCite} and CLSI EP17-A2.</b> Final approval and clinical determination must be made by the laboratory director or designee.`
        : `<b>The analytical sensitivity for ${analyte} verifies the manufacturer's published claims per ${cfrCite} and CLSI EP17-A2.</b> Final approval and clinical determination must be made by the laboratory director or designee.`)
    : (mode === "establishment"
        ? `<b>The analytical sensitivity for ${analyte} does not meet the criteria for establishment of performance specifications per ${cfrCite} and CLSI EP17-A2.</b> Final approval and clinical determination must be made by the laboratory director or designee.`
        : `<b>The analytical sensitivity for ${analyte} does not verify the manufacturer's published claims per ${cfrCite} and CLSI EP17-A2.</b> Final approval and clinical determination must be made by the laboratory director or designee.`);

  // Per-lot LoB breakdown (only if byLot present)
  const byLotRows = lob.byLot ? Object.entries(lob.byLot).map(([lot, v], i) => {
    const data: any = v;
    return `<tr class="${i % 2 === 1 ? "stripe" : ""}">
      <td>${lot}</td>
      <td class="text-right">${data.n}</td>
      <td class="text-right">${sf(data.mean, 4)}</td>
      <td class="text-right">${sf(data.sd, 4)}</td>
      <td class="text-right">${sf(data.lobParametric, 4)}</td>
      <td class="text-right">${sf(data.lobNonParametric, 4)}</td>
    </tr>`;
  }).join("") : "";

  // LoQ levels table (only if loq present)
  const loqRows = loq ? (loq.byLevel || []).map((lvl: any, i: number) => {
    const precClass = lvl.meetsPrecision ? "pass" : "fail";
    const biasClass = lvl.meetsBias ? "pass" : "fail";
    return `<tr class="${i % 2 === 1 ? "stripe" : ""}">
      <td class="text-right">${sf(lvl.expectedConcentration, 4)}</td>
      <td class="text-right">${sf(lvl.meanObserved, 4)}</td>
      <td class="text-right">${sf(lvl.sd, 4)}</td>
      <td class="text-right">${sf(lvl.cv, 2)}%</td>
      <td class="text-right">${lvl.biasPct >= 0 ? "+" : ""}${sf(lvl.biasPct, 2)}%</td>
      <td class="text-right ${precClass}">${lvl.meetsPrecision ? "Pass" : "Fail"}</td>
      <td class="text-right ${biasClass}">${lvl.meetsBias ? "Pass" : "Fail"}</td>
    </tr>`;
  }).join("") : "";

  // Key stats panel — varies by mode
  const summaryStats = `
    <div class="key-stats">
      <div class="stat-item"><div class="stat-label">Analyte</div><div class="stat-value">${analyte}${units ? " (" + units + ")" : ""}</div></div>
      <div class="stat-item"><div class="stat-label">Study Mode</div><div class="stat-value">${mode === "establishment" ? "Establishment (full EP17-A2)" : "Verification (mfg claim)"}</div></div>
      <div class="stat-item"><div class="stat-label">LoB (parametric)</div><div class="stat-value">${sf(lob.parametric, 4)} ${units}</div></div>
      <div class="stat-item"><div class="stat-label">LoB (non-parametric)</div><div class="stat-value">${sf(lob.nonParametric, 4)} ${units}</div></div>
      <div class="stat-item"><div class="stat-label">LoD</div><div class="stat-value">${sf(lod.value, 4)} ${units}</div></div>
      <div class="stat-item"><div class="stat-label">LoQ</div><div class="stat-value">${loq && loq.value !== null ? sf(loq.value, 4) + " " + units : "Not assessed"}</div></div>
      <div class="stat-item"><div class="stat-label">Blank Replicates (n)</div><div class="stat-value">${lob.nBlank || 0}</div></div>
      ${lodWorking
        ? `<div class="stat-item"><div class="stat-label">Low-Level Results (L)</div><div class="stat-value">${lod.nLowLevel || 0}</div></div>
      <div class="stat-item"><div class="stat-label">Low-Level Samples (K)</div><div class="stat-value">${lod.nLowLevelSamples || 0}</div></div>
      <div class="stat-item"><div class="stat-label">cp (EP17-A2 correction factor)</div><div class="stat-value">${sf(lod.cBeta, 3)}</div></div>`
        : `<div class="stat-item"><div class="stat-label">Low-Level Replicates (n)</div><div class="stat-value">${lod.nLowLevel || 0}</div></div>
      <div class="stat-item"><div class="stat-label">Cβ (finite-sample correction)</div><div class="stat-value">${sf(lod.cBeta, 3)}</div></div>`}
      ${mode === "verification" && mfg.lob !== undefined ? `<div class="stat-item"><div class="stat-label">Claimed LoB</div><div class="stat-value">${sf(mfg.lob, 4)} ${units}</div></div>` : ""}
      ${mode === "verification" && mfg.lod !== undefined ? `<div class="stat-item"><div class="stat-label">Claimed LoD</div><div class="stat-value">${sf(mfg.lod, 4)} ${units}</div></div>` : ""}
      ${mode === "verification" && mfg.loq !== undefined ? `<div class="stat-item"><div class="stat-label">Claimed LoQ</div><div class="stat-value">${sf(mfg.loq, 4)} ${units}</div></div>` : ""}
      <div class="stat-item"><div class="stat-label">Result</div><div class="stat-value ${passClass}">${verdictText}</div></div>
    </div>${lodWorking ? `
    <p style="font-size:7.5pt;color:#28251D;margin:6px 0 0;">LoD = LoB + cp x SD(low level), where ${lodWorking}.${Number(lod.nLowLevelSamples) > 1 ? " SD(low level) is pooled within the samples." : ""}</p>` : ""}`;

  const narrative = `<div style="margin-top:12px;padding:10px 12px;background:#F7F6F2;border:1px solid #D4D1CA;border-radius:5px;">
    <div style="font-size:7.5pt;font-weight:700;color:#01696F;margin-bottom:4px;letter-spacing:0.04em;text-transform:uppercase;">Study Narrative Summary</div>
    <p style="font-size:8pt;color:#28251D;line-height:1.55;margin:0;">${results.summary || ""} ${cliaStatement}</p>
  </div>`;

  // Detailed-results page only when there's something to show: per-lot breakdown or LoQ levels.
  const hasDetail = byLotRows.length > 0 || loqRows.length > 0;
  const detailSection = hasDetail ? `
  <div class="page-break"></div>
  ${byLotRows.length > 0 ? `
    <div class="section-heading">Per-Reagent-Lot LoB Breakdown</div>
    <table>
      <thead><tr><th>Lot</th><th class="text-right">N</th><th class="text-right">Mean</th><th class="text-right">SD</th><th class="text-right">LoB (param)</th><th class="text-right">LoB (non-param)</th></tr></thead>
      <tbody>${byLotRows}</tbody>
    </table>` : ""}
  ${loqRows.length > 0 ? `
    <div class="section-heading" style="margin-top:14px;">LoQ Concentration Levels</div>
    <table>
      <thead><tr><th class="text-right">Expected</th><th class="text-right">Observed Mean</th><th class="text-right">SD</th><th class="text-right">CV%</th><th class="text-right">Bias%</th><th class="text-right">Precision (CV ≤ ${sf(loq.cvThreshold, 0)}%)</th><th class="text-right">Bias (|bias| ≤ ${sf(loq.biasThreshold, 0)}%)</th></tr></thead>
      <tbody>${loqRows}</tbody>
    </table>
    <p style="font-size:8pt;color:#28251D;margin-top:8px;">LoQ identified at: <b>${loq.value !== null ? sf(loq.value, 4) + " " + units : "Not identified"}</b> (lowest concentration meeting both criteria).</p>` : ""}
  ` : "";

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>VeritaCheck® - Sensitivity Verification (EP17) - ${(study as any).testName || "Study"}</title><style>${CSS}
  .page-num::after { content: "Page " counter(page); }
  </style></head><body>
  ${footerHTML()}
  ${headerHTML(study, (study as any)._cliaNumber)}
  <div class="verdict-banner ${passClass}">${overallPass ? "✔" : "✘"} ${verdictText}</div>
  ${summaryStats}
  ${narrative}
  ${regulatoryComplianceBoxHTML("sensitivity", (study as any)._preferredStandards)}
  ${directorReviewHTML(study)}
  ${detailSection}
  </body></html>`;
}

export function buildLotToLotHTML(study: Study, results: any): string {
  const instrumentNames: string[] = safeJsonParse(study.instruments) || [];
  const rawData = safeJsonParse(study.dataPoints) || {};
  // Q239 = 1: a criterion stored in units (Sodium ±4 mmol/L) is judged on the difference in units.
  const l2lUnits = isAbsoluteTea(study);
  const l2lUnit = String(results.unit || (study as any).teaUnit || (study as any).tea_unit || "").trim();
  const l2lU = (v: number, d = 2) => `${sf(v, d)}${l2lUnit ? ` ${l2lUnit}` : ""}`;

  // Split cohort sections: page 1 gets charts + compact summary, page 2 gets full data tables
  // Compress the charts when there are 2 cohorts so the director review block stays on page 1 (CLAUDE.md §5). The rows
  // lose their "Normal Cohort" headings too, and the chart titles carry the cohort. scripts/verify-multi-analyzer-signature-page1.ts guards this.
  const cohortCount = (results.cohorts || []).length;
  const twoCohorts = cohortCount >= 2;
  const chartW = twoCohorts ? 340 : 320;
  const chartH = twoCohorts ? 120 : 220;
  let cohortChartSections = "";
  let cohortDataSections = "";
  for (const cohort of (results.cohorts || [])) {
    const specimens = cohort.specimens || [];
    const currentVals = specimens.map((s: any) => s.currentLot);
    const newVals = specimens.map((s: any) => s.newLot);
    const pctDiffs = specimens.map((s: any) => l2lUnits ? (s.difference ?? (s.newLot - s.currentLot)) : s.pctDifference);
    const specimenNums = specimens.map((_: any, i: number) => i + 1);

    const scatter = scatterSVG(currentVals, newVals, "Current Lot", "New Lot", `${cohort.cohort} - Scatter`, true, chartW, chartH);
    const diffPlot = differencePlotSVG(specimenNums, pctDiffs, study.cliaAllowableError, chartW, chartH, twoCohorts ? `${cohort.cohort} - Difference Plot` : undefined, l2lUnits ? l2lUnit : null);

    const dataRows = specimens.map((s: any, i: number) => {
      const pfClass = s.passFail === "Pass" ? "pass" : "fail";
      return `<tr class="${i % 2 === 1 ? "stripe" : ""}">
        <td>${s.specimenId}</td>
        <td class="text-right">${sf(s.currentLot, 3)}</td>
        <td class="text-right">${sf(s.newLot, 3)}</td>
        <td class="text-right">${l2lUnits ? sf(s.difference ?? (s.newLot - s.currentLot), 3) : `${sf(s.pctDifference, 2)}%`}</td>
        <td class="text-right ${pfClass}">${s.passFail}</td>
      </tr>`;
    }).join("");

    // Page 1: charts only
    cohortChartSections += `
      ${twoCohorts ? "" : `<div class="section-label">${cohort.cohort} Cohort</div>`}
      <div class="charts">${scatter}${diffPlot}</div>
    `;

    // Page 2: full data tables
    cohortDataSections += `
      <div class="section-label">${cohort.cohort} Cohort - Individual Results</div>
      <table>
        <thead><tr><th>Specimen</th><th class="text-right">Current Lot</th><th class="text-right">New Lot</th><th class="text-right">${l2lUnits ? `Diff${l2lUnit ? ` (${l2lUnit})` : ""}` : "% Diff"}</th><th class="text-right">Pass?</th></tr></thead>
        <tbody>${dataRows}</tbody>
      </table>
    `;
  }

  const lotInfo = rawData.currentLot ? `<div style="font-size:8pt;margin-bottom:6px">Current Lot: ${rawData.currentLot} · New Lot: ${rawData.newLot} · Analyte: ${rawData.analyte || study.testName} ${rawData.units ? `(${rawData.units})` : ""}</div>` : "";

  // Compact key stats for page 1
  const firstCohort = (results.cohorts || [])[0];
  const l2lMeanPctDiff = !firstCohort ? "---" : l2lUnits ? l2lU(firstCohort.meanAbsDiff ?? 0) : sf(firstCohort.meanPctDiff, 2) + "%";
  const l2lMaxAbsPctDiff = !firstCohort ? "---" : l2lUnits ? l2lU(firstCohort.maxAbsDiff ?? 0) : sf(firstCohort.maxAbsPctDiff, 2) + "%";
  const l2lPassCount = `${results.passCount}/${results.totalCount}`;

  const l2lTeaStr = teaDisplayStr(study);
  const l2lCfr = (study as any).cfr || cfrSectionForTestName(study.testName);
  const l2lAdj = criterionAdjective(study.testName, study);
  const l2lLabel = criterionLabel(study.testName, study);
  const l2lAuthority = criterionAuthorityPhrase(study.testName, l2lCfr, study);
  // 42 CFR 493.1255(b)(3)(i): a complete change of reagents, unless the lab demonstrates the lot change has no effect;
  // the report's reference block cites it. Was 1253(b)(2), establishing specifications for a modified test.
  const l2lSource = criterionSourcePhrase(study.testName, "42 CFR §493.1255(b)(3)(i)", study);
  // The lot-to-lot pass rule (calculations.ts:821) requires both: mean absolute
  // percent difference within TEa AND at least 90% of paired specimens within
  // TEa. The narrative must describe the actual rule; a prior wording said "All
  // specimens satisfied" on PASS, which over-stated the test (the rule allows
  // up to 10% of specimens to fall outside TEa on a PASS).
  const cliaStatement = results.overallPass
    ? `<b>The lot-to-lot comparison met the ${l2lAdj} acceptance criterion (${l2lLabel}) of ${l2lTeaStr} ${l2lAuthority} (${l2lSource}): the mean absolute ${l2lUnits ? "" : "percent "}difference did not exceed the criterion, and at least 90% of paired specimens fell within it. Specimens outside the criterion, if any, are documented in the per-sample table.</b> Final approval and clinical determination must be made by the laboratory director or designee.`
    : `<b>The lot-to-lot comparison did not meet the ${l2lAdj} acceptance criterion (${l2lLabel}) of ${l2lTeaStr} ${l2lAuthority} (${l2lSource}): either the mean absolute ${l2lUnits ? "" : "percent "}difference exceeded the criterion or fewer than 90% of paired specimens fell within it. See the per-sample table for the failure pattern.</b> Final approval and clinical determination must be made by the laboratory director or designee.`;

  const narrative = `<div style="margin-top:12px;padding:10px 12px;background:#F7F6F2;border:1px solid #D4D1CA;border-radius:5px;">
    <div style="font-size:7.5pt;font-weight:700;color:#01696F;margin-bottom:4px;letter-spacing:0.04em;text-transform:uppercase;">Study Narrative Summary</div>
    <p style="font-size:8pt;color:#28251D;line-height:1.55;margin:0;">${results.summary} ${cliaStatement}</p>
  </div>`;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>VeritaCheck\u00AE - Reagent Lot Verification (EP26) - ${study.testName}</title><style>${CSS}
  .page-num::after { content: "Page " counter(page); }
  </style></head><body>
  ${footerHTML()}
  ${headerHTML(study, (study as any)._cliaNumber)}
  ${lotInfo}
  ${cohortChartSections}

  <hr class="divider">
  <div class="section-label">Key Statistics Summary</div>
  <table style="font-size:8pt;margin-bottom:6px">
    <tbody>
      <tr><td style="color:${MUTED};font-weight:700;width:25%">${l2lUnits ? "Mean |Diff|" : "Mean % Diff"}</td><td style="width:25%">${l2lMeanPctDiff}</td>
          <td style="color:${MUTED};font-weight:700;width:25%">${l2lUnits ? "Max |Diff|" : "Max |% Diff|"}</td><td style="width:25%">${l2lMaxAbsPctDiff}</td></tr>
      <tr><td style="color:${MUTED};font-weight:700">Points Passing</td><td>${l2lPassCount}</td>
          <td style="color:${MUTED};font-weight:700">Overall</td><td class="${results.overallPass ? "pass" : "fail"}">${results.overallPass ? "PASS" : "FAIL"}</td></tr>
    </tbody>
  </table>

  ${narrative}
  ${regulatoryComplianceBoxHTML(study.studyType, (study as any)._preferredStandards)}
  ${directorReviewHTML(study)}

  <div class="stats-section">
    <div class="section-label">Statistical Analysis and Experimental Results (Continued from page 1)</div>
    ${cohortDataSections}
    ${evalHTML(results.summary, results.overallPass, results.passCount, results.totalCount, study.cliaAllowableError, study)}
  </div>

  ${supportingPageHTML(study, instrumentNames)}
  </body></html>`;
}

// ─── PT/COAG HTML report ─────────────────────────────────────────────────────
function geometricMean(values: number[]): number {
  if (values.length === 0) return 0;
  const logSum = values.reduce((s: number, v: number) => s + Math.log(v), 0);
  return Math.exp(logSum / values.length);
}

export function buildPTCoagHTML(study: Study, results: any): string {
  const instrumentNames: string[] = safeJsonParse(study.instruments) || [];
  const rawData = safeJsonParse(study.dataPoints) || {};
  // Symmetric multi-instrument: results.module1s is one Module-1 result per
  // instrument. This shim renders the first instrument (the legacy single shape);
  // the full per-instrument PDF loop lands with the multi-instrument entry UI.
  const M1_FALLBACK = { specimens: [], n: 0, geoMeanPT: 0, geoMeanINR: 0, ptRI: { low: 0, high: 0 }, inrRI: { low: 0, high: 0 }, ptRIPass: true, inrRIPass: true, ptOutsideRI: 0, inrOutsideRI: 0, pass: true };
  const { module1s = [], module3 } = results;
  // Module 2 (two-instrument comparison) is optional now that a study can be a
  // pure multi-instrument geomean with no comparison. null => not performed.
  const module2 = results.module2 || null;
  const hasM2 = !!module2;
  // One Module-1 block per instrument. Legacy single-instrument studies fall
  // back to the singular module1 shape.
  const m1Blocks: any[] = (Array.isArray(module1s) && module1s.length > 0)
    ? module1s
    : [ (results as any).module1 || M1_FALLBACK ];
  const isMultiInstrument = m1Blocks.length > 1;
  const module1 = m1Blocks[0]; // primary, drives single-value page-1 tiles
  const module1AllPass = m1Blocks.every((m: any) => m.pass);
  const instLabel = (m: any, i: number) => m.instrumentName || instrumentNames[i] || `Instrument ${i + 1}`;

  // Per-instrument Module-1 stats block. Each analyzer establishes its own MNPT,
  // ISI, reference intervals, and RI-verification verdict.
  const instrumentStatsBlock = (m: any, i: number) => `
    ${isMultiInstrument ? `<div class="section-label" style="margin-top:10px">Instrument ${i + 1}: ${instLabel(m, i)}</div>` : ""}
    <div class="supp-stats">
      <span class="key">N:</span><span>${m.n}</span>
      <span class="key">Geometric Mean PT:</span><span>${m.geoMeanPT.toFixed(2)} sec</span>
      <span class="key">Geometric Mean INR:</span><span>${m.geoMeanINR.toFixed(3)}</span>
      <span class="key">ISI:</span><span>${m.isi ?? rawData.module1?.isi ?? "-"}</span>
      <span class="key">PT RI:</span><span>${m.ptRI.low}–${m.ptRI.high} sec</span>
      <span class="key">INR RI:</span><span>${m.inrRI.low}–${m.inrRI.high}</span>
      <span class="key">PT Outside RI:</span><span class="${m.ptRIPass ? "pass" : "fail"}">${m.ptOutsideRI}/${m.n} (${m.ptRIPass ? "PASS" : "FAIL"})</span>
      <span class="key">INR Outside RI:</span><span class="${m.inrRIPass ? "pass" : "fail"}">${m.inrOutsideRI}/${m.n} (${m.inrRIPass ? "PASS" : "FAIL"})</span>
      ${m.reagentLot ? `<span class="key">Reagent Lot:</span><span>${m.reagentLot}${m.reagentExp ? " (exp " + m.reagentExp + ")" : ""}</span>` : ""}
    </div>`;

  const m1Section = `
    <div class="section-heading">Module 1: Normal Patient Mean & Reference Range Verification${isMultiInstrument ? ` (${m1Blocks.length} instruments)` : ""}</div>
    ${m1Blocks.map((m, i) => instrumentStatsBlock(m, i)).join("")}
  `;

  // Per-instrument specimen tables (one per analyzer).
  const m1IndividualTables = m1Blocks.map((m: any, i: number) => {
    const rows = (m.specimens || []).map((s: any, j: number) => `<tr class="${j % 2 === 1 ? "stripe" : ""}">
      <td>${s.id}</td>
      <td class="text-right">${s.pt.toFixed(1)}</td>
      <td class="text-right">${s.inr.toFixed(2)}</td>
      <td class="text-right ${s.ptInRI ? "pass" : "fail"}">${s.ptInRI ? "Yes" : "No"}</td>
      <td class="text-right ${s.inrInRI ? "pass" : "fail"}">${s.inrInRI ? "Yes" : "No"}</td>
    </tr>`).join("");
    return `<div class="section-label" style="margin-top:12px">Module 1 - Individual Results${isMultiInstrument ? `: ${instLabel(m, i)}` : ""}</div>
    <table>
      <thead><tr><th>Specimen</th><th class="text-right">PT (sec)</th><th class="text-right">INR</th><th class="text-right">PT in RI?</th><th class="text-right">INR in RI?</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
  }).join("");

  // Page-1 Module-1 roll-up: one row per instrument. This is the hero for a
  // multi-instrument study and the fallback when no comparison module is present.
  const m1SummaryTable = `
    <hr class="divider">
    <div class="section-label">Module 1 Summary by Instrument</div>
    <table style="font-size:8pt;margin-bottom:6px">
      <thead><tr><th>Instrument</th><th class="text-right">Geo Mean PT</th><th class="text-right">Geo Mean INR</th><th class="text-right">PT RI</th><th class="text-right">INR RI</th><th class="text-right">Verdict</th></tr></thead>
      <tbody>
        ${m1Blocks.map((m: any, i: number) => `<tr class="${i % 2 === 1 ? "stripe" : ""}">
          <td>${instLabel(m, i)}</td>
          <td class="text-right">${m.geoMeanPT.toFixed(2)} sec</td>
          <td class="text-right">${m.geoMeanINR.toFixed(3)}</td>
          <td class="text-right ${m.ptRIPass ? "pass" : "fail"}">${m.ptOutsideRI}/${m.n} ${m.ptRIPass ? "PASS" : "FAIL"}</td>
          <td class="text-right ${m.inrRIPass ? "pass" : "fail"}">${m.inrOutsideRI}/${m.n} ${m.inrRIPass ? "PASS" : "FAIL"}</td>
          <td class="text-right ${m.pass ? "pass" : "fail"}">${m.pass ? "PASS" : "FAIL"}</td>
        </tr>`).join("")}
      </tbody>
    </table>`;

  // Module 2 section - Deming with Error Index
  const m2 = module2 || { errorIndexResults: [], regression: { r: 0, slope: 1, intercept: 0, see: 0, n: 0 }, averageErrorIndex: 0, errorIndexRange: { min: 0, max: 0 }, pass: true, coverage: 100, tea: 0 };
  const m2EIResults = m2.errorIndexResults || [];
  const m2Scatter = scatterSVG(
    m2EIResults.map((r: any) => r.x),
    m2EIResults.map((r: any) => r.y),
    rawData.module2?.inst1 || instrumentNames[0] || "Inst 1",
    rawData.module2?.inst2 || instrumentNames[1] || "Inst 2",
    "Two-Instrument Correlation", true
  );
  const m2EI = errorIndexSVG(
    m2EIResults.map((r: any) => r.x),
    m2EIResults.map((r: any) => r.errorIndex),
    "Error Index Plot", "Concentration (X)"
  );

  const m2DataRows = m2EIResults.map((r: any, i: number) => {
    const pfClass = r.pass ? "pass" : "fail";
    return `<tr class="${i % 2 === 1 ? "stripe" : ""}">
      <td>${r.specimenId}</td>
      <td class="text-right">${r.x.toFixed(1)}</td>
      <td class="text-right">${r.y.toFixed(1)}</td>
      <td class="text-right">${r.errorIndex.toFixed(3)}</td>
      <td class="text-right ${pfClass}">${r.pass ? "Pass" : "Fail"}</td>
    </tr>`;
  }).join("");

  const m2Section = hasM2 ? `
    <div class="section-heading" style="page-break-before:always">Module 2: Two-Instrument Comparison (Deming Regression)</div>
    <div class="charts">${m2Scatter}${m2EI}</div>
    <hr class="divider">
    <div class="section-label">Deming Regression Statistics</div>
    <table>
      <thead><tr><th>Statistic</th><th class="text-right">Value</th></tr></thead>
      <tbody>
        <tr><td>R (Correlation)</td><td class="text-right">${m2.regression.r.toFixed(4)}</td></tr>
        <tr class="stripe"><td>Slope</td><td class="text-right">${m2.regression.slope.toFixed(4)}</td></tr>
        <tr><td>Intercept</td><td class="text-right">${m2.regression.intercept.toFixed(4)}</td></tr>
        <tr class="stripe"><td>Std Error of Estimate</td><td class="text-right">${m2.regression.see.toFixed(4)}</td></tr>
        <tr><td>N</td><td class="text-right">${m2.regression.n}</td></tr>
        <tr class="stripe"><td>Average Error Index</td><td class="text-right">${m2.averageErrorIndex.toFixed(3)}</td></tr>
        <tr><td>Error Index Range</td><td class="text-right">${m2.errorIndexRange.min.toFixed(3)} to ${m2.errorIndexRange.max.toFixed(3)}</td></tr>
        <tr class="stripe"><td>Coverage (|EI| ≤ 1.0)</td><td class="text-right ${m2.pass ? "pass" : "fail"}">${m2.coverage.toFixed(0)}% (${m2.pass ? "PASS" : "FAIL"})</td></tr>
        <tr><td>TEa</td><td class="text-right">±${(m2.tea * 100).toFixed(0)}%</td></tr>
      </tbody>
    </table>
  ` : `
    <div class="section-heading"${isMultiInstrument ? "" : ` style="page-break-before:always"`}>Module 2: Two-Instrument Comparison</div>
    <p style="font-size:9pt;color:${MUTED};margin:8px 0">Module 2 not performed. Each instrument's geometric-mean PT/INR and reference intervals were verified independently in Module 1; a two-instrument comparison was not part of this study.</p>`;

  // Module 3 section (if present)
  let m3Section = "";
  if (module3) {
    const m3 = module3;
    const m3EIResults = m3.errorIndexResults || [];
    const m3Scatter = scatterSVG(
      m3EIResults.map((r: any) => r.x),
      m3EIResults.map((r: any) => r.y),
      "Old Lot", "New Lot", "Old vs New Lot Correlation", true
    );
    const m3EI = errorIndexSVG(
      m3EIResults.map((r: any) => r.x),
      m3EIResults.map((r: any) => r.errorIndex),
      "Error Index Plot", "Concentration (X)"
    );

    const m3DataRows = m3EIResults.map((r: any, i: number) => {
      const pfClass = r.pass ? "pass" : "fail";
      return `<tr class="${i % 2 === 1 ? "stripe" : ""}">
        <td>${r.specimenId}</td>
        <td class="text-right">${r.x.toFixed(1)}</td>
        <td class="text-right">${r.y.toFixed(1)}</td>
        <td class="text-right">${r.errorIndex.toFixed(3)}</td>
        <td class="text-right ${pfClass}">${r.pass ? "Pass" : "Fail"}</td>
      </tr>`;
    }).join("");

    m3Section = `
      <div class="section-heading" style="page-break-before:always">Module 3: Old Lot vs New Lot Comparison (Deming Regression)</div>
      <div class="charts">${m3Scatter}${m3EI}</div>
      <hr class="divider">
      <div class="section-label">Deming Regression Statistics</div>
      <table>
        <thead><tr><th>Statistic</th><th class="text-right">Value</th></tr></thead>
        <tbody>
          <tr><td>R (Correlation)</td><td class="text-right">${m3.regression.r.toFixed(4)}</td></tr>
          <tr class="stripe"><td>Slope</td><td class="text-right">${m3.regression.slope.toFixed(4)}</td></tr>
          <tr><td>Intercept</td><td class="text-right">${m3.regression.intercept.toFixed(4)}</td></tr>
          <tr class="stripe"><td>Std Error of Estimate</td><td class="text-right">${m3.regression.see.toFixed(4)}</td></tr>
          <tr><td>N</td><td class="text-right">${m3.regression.n}</td></tr>
          <tr class="stripe"><td>Coverage (|EI| ≤ 1.0)</td><td class="text-right ${m3.pass ? "pass" : "fail"}">${m3.coverage.toFixed(0)}% (${m3.pass ? "PASS" : "FAIL"})</td></tr>
        </tbody>
      </table>
      <div class="stats-section">
        <div class="section-label">Module 3 - Experimental Results</div>
        <table>
          <thead><tr><th>Specimen</th><th class="text-right">Old Lot</th><th class="text-right">New Lot</th><th class="text-right">Error Index</th><th class="text-right">Pass?</th></tr></thead>
          <tbody>${m3DataRows}</tbody>
        </table>
      </div>
    `;
  } else {
    m3Section = `<div class="section-heading"${isMultiInstrument ? "" : ` style="page-break-before:always"`}>Module 3: Old Lot vs New Lot Comparison</div>
      <p style="font-size:9pt;color:${MUTED};margin:8px 0">Module 3 not performed. No old-lot vs new-lot comparison was included in this study.</p>`;
  }

  // Narrative
  const overallVerdict = results.overallPass ? "Meets adopted acceptance criterion" : "Does not meet adopted acceptance criterion";
  const narrativeText = results.summary;
  const ptCoagCfr = (study as any).cfr || "42 CFR \u00A7493.941";
  const CLOSING_SENTENCE_PDF = "Final approval and clinical determination must be made by the laboratory director or designee.";
  // BUG-161: the statement names only the comparison modules that ran, each judged by the TEa it used (module.tea, the value
  // the Supporting Data page's criterion row prints, ptCoagCriterionText), so its adopted or laboratory-defined standing and
  // its citation come from that TEa, not from the study's saved one. Module 1 verifies the geometric-mean PT/INR and the
  // reference intervals and applies no TEa, so a study with no comparison module cites none. Before, every PT/INR study read
  // "Each module was individually evaluated against ... of <saved TEa>" with the picker's stray preset label, whatever ran.
  const ptPct = (t: unknown) => (typeof t === "number" && Number.isFinite(t) ? `±${(t * 100).toFixed(1)}%` : "its own criterion");
  const ptRan = [module2 ? { name: "Module 2", m: module2 } : null, module3 ? { name: "Module 3", m: module3 } : null].filter(Boolean) as { name: string; m: any }[];
  const ptModuleCriterion = (r: { name: string; m: any }) => {
    const asStored = { cliaAllowableError: r.m.tea, teaIsPercentage: 1, cliaAbsoluteFloor: null } as any;
    return `${r.name} was evaluated against the ${criterionAdjective(study.testName, asStored)} acceptance criterion of ${ptPct(r.m.tea)} `
      + `${criterionAuthorityPhrase(study.testName, ptCoagCfr, asStored)} (${criterionSourcePhrase(study.testName, "42 CFR §493.1255(b)(3)(i)", asStored)})`;
  };
  const ptM1 = `Module 1 verified the geometric-mean PT/INR and the reference intervals${isMultiInstrument ? " on each instrument" : ""}`;
  const ptSubject = ptRan.length > 1 ? "Both comparison modules" : ptRan[0]?.name;
  const ptCoagCliaStatement = ptRan.length === 0
    ? `<b>${ptM1}. No comparison module was performed, so no total allowable error criterion was applied.</b> ${CLOSING_SENTENCE_PDF}`
    : `<b>${ptM1}; it applies no total allowable error criterion. ${ptRan.map(ptModuleCriterion).join("; ")}. `
      + (ptRan.every((r) => r.m.pass)
        ? `${ptSubject} satisfied ${ptRan.length > 1 ? "their" : "its"} criterion.</b> ${CLOSING_SENTENCE_PDF}`
        : `${ptSubject} did not satisfy ${ptRan.length > 1 ? "their" : "its"} criterion; see the module results for details.</b> ${CLOSING_SENTENCE_PDF}`);
  const narrative = `<div style="margin-top:12px;padding:10px 12px;background:#F7F6F2;border:1px solid #D4D1CA;border-radius:5px;">
    <div style="font-size:7.5pt;font-weight:700;color:#01696F;margin-bottom:4px;letter-spacing:0.04em;text-transform:uppercase;">Study Narrative Summary</div>
    <p style="font-size:8pt;color:#28251D;line-height:1.55;margin:0;">${narrativeText} ${ptCoagCliaStatement}</p>
  </div>`;

  // Overall verdict
  const verdictHtml = `<div class="verdict ${results.overallPass ? "pass-bg" : "fail-bg"}" style="margin-top:12px">
    ${overallVerdict} - Module 1: ${module1AllPass ? "Meets criteria" : "Does not meet criteria"}${hasM2 ? `, Module 2: ${module2.pass ? "Meets criteria" : "Does not meet criteria"}` : ""}${module3 ? `, Module 3: ${module3.pass ? "Meets criteria" : "Does not meet criteria"}` : ""}
  </div>`;

  const reagentInfo = (!isMultiInstrument && rawData.reagentLot) ? `<div style="font-size:8pt;margin-bottom:6px">Reagent Lot: ${rawData.reagentLot} · Expiration: ${rawData.reagentExp || "-"} · ISI: ${rawData.module1?.isi ?? "-"}</div>` : "";

  // Page 1 compact key stats
  const ptCompactM1Pass = module1AllPass ? "PASS" : "FAIL";
  const ptCompactM2Pass = hasM2 ? (module2.pass ? "PASS" : "FAIL") : "N/A";
  const ptCompactM3Pass = module3 ? (module3.pass ? "PASS" : "FAIL") : "N/A";
  // Page-1 hero: a multi-instrument study (or any study with no comparison
  // module) leads with the per-instrument Module-1 roll-up; a single-instrument
  // study that includes a comparison keeps the two-instrument correlation charts.
  const page1Hero = (hasM2 && !isMultiInstrument)
    ? `<div class="charts">${m2Scatter}${m2EI}</div>`
    : `${m1SummaryTable}${hasM2 ? `<div class="charts">${m2Scatter}${m2EI}</div>` : ""}`;
  const keyStatsLastRow = isMultiInstrument
    ? `<tr><td style="color:${MUTED};font-weight:700">Instruments</td><td>${m1Blocks.length}</td>
           <td style="color:${MUTED};font-weight:700">Module 1 (all instruments)</td><td class="${module1AllPass ? "pass" : "fail"}">${module1AllPass ? "PASS" : "FAIL"}</td></tr>`
    : `<tr><td style="color:${MUTED};font-weight:700">Geo Mean PT</td><td>${module1.geoMeanPT.toFixed(2)} sec</td>
           <td style="color:${MUTED};font-weight:700">Geo Mean INR</td><td>${module1.geoMeanINR.toFixed(3)}</td></tr>`;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>VeritaCheck\u00AE - PT/INR Geometric Mean Calculator (H47) - ${study.testName}</title><style>${CSS}
  .page-num::after { content: "Page " counter(page); }
  </style></head><body>
  ${footerHTML()}
  ${headerHTML(study, (study as any)._cliaNumber)}
  ${reagentInfo}

  ${page1Hero}

  <hr class="divider">
  <div class="section-label">Key Statistics Summary</div>
  <table style="font-size:8pt;margin-bottom:6px">
    <tbody>
      <tr><td style="color:${MUTED};font-weight:700;width:25%">Module 1 (Normal Mean/RI)</td><td style="width:25%" class="${module1AllPass ? "pass" : "fail"}">${ptCompactM1Pass}</td>
          <td style="color:${MUTED};font-weight:700;width:25%">Module 2 (Two-Instrument)</td><td style="width:25%" class="${hasM2 ? (module2.pass ? "pass" : "fail") : ""}">${ptCompactM2Pass}</td></tr>
      <tr><td style="color:${MUTED};font-weight:700">Module 3 (Lot Comparison)</td><td class="${module3 ? (module3.pass ? "pass" : "fail") : ""}">${ptCompactM3Pass}</td>
          <td style="color:${MUTED};font-weight:700">Overall</td><td class="${results.overallPass ? "pass" : "fail"}">${overallVerdict}</td></tr>
      ${keyStatsLastRow}
    </tbody>
  </table>

  ${narrative}
  ${regulatoryComplianceBoxHTML(study.studyType, (study as any)._preferredStandards)}
  ${directorReviewHTML(study)}

  <div class="stats-section">
    <div class="section-label">Statistical Analysis and Experimental Results (Continued from page 1)</div>

    ${m1Section}

    ${m2Section}
    ${hasM2 ? `<div class="section-label">Module 2 - Experimental Results</div>
    <table>
      <thead><tr><th>Specimen</th><th class="text-right">Inst 1</th><th class="text-right">Inst 2</th><th class="text-right">Error Index</th><th class="text-right">Pass?</th></tr></thead>
      <tbody>${m2DataRows}</tbody>
    </table>` : ""}

    ${m3Section}

    ${m1IndividualTables}
    ${verdictHtml}
  </div>

  ${supportingPageHTML(study, instrumentNames, undefined, ptCoagCriterionText(module2, module3))}
  </body></html>`;
}

// ─── Puppeteer renderer ───────────────────────────────────────────────────────
let _browser: any = null;
export async function getBrowser() {
  if (!_browser || !_browser.connected) {
    _browser = await puppeteer.launch({
      args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
      headless: true,
    });
  }
  return _browser;
}

const today = () => new Date().toLocaleDateString("en-US", { year: "numeric", month: "numeric", day: "numeric" });

const FOOTER_TEMPLATE = `
<div style="width:100%;padding:0 15mm;box-sizing:border-box;font-family:Helvetica,Arial,sans-serif">
  <div style="border-top:1px solid #d2d7dc;padding-top:3px">
    <div style="font-size:6px;color:#a0a0a0;line-height:1.4">VeritaCheck\u00AE is a statistical tool for qualified laboratory professionals. Results require interpretation by a licensed medical director or designee and do not constitute medical advice.</div>
    <div style="display:flex;justify-content:space-between;font-size:7px;color:#646e78;margin-top:2px">
      <span>VeritaAssure&reg; | VeritaCheck&reg; | Confidential - For Internal Lab Use Only</span>
      <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
    </div>
  </div>
</div>`;

// ─── QC RANGE ESTABLISHMENT HTML ──────────────────────────────────────────────
export function buildQCRangeHTML(study: Study, results: any): string {
  const r = results;
  const analytes = Array.from(new Set((r.levelResults || []).map((lr: any) => lr.analyte)));
  const anyBias = (r.levelResults || []).some((lr: any) => lr.biasCheck);
  const anyVendor = (r.levelResults || []).some((lr: any) => lr.vendorComparison);

  // Section 1 — new lot range establishment
  const rangeRows = (r.levelResults || []).map((lr: any) => `
    <tr>
      <td>${lr.analyzer}</td><td>${lr.analyte}</td><td>${lr.level}</td>
      <td style="text-align:right">${lr.n}</td>
      <td style="text-align:right">${lr.newMean.toFixed(3)}</td>
      <td style="text-align:right">${lr.newSD.toFixed(3)}</td>
      <td style="text-align:right">${lr.cv.toFixed(2)}%</td>
    </tr>`).join("");

  // Section 2 — crossover bias check (Accept / Caution / Fail per pooled SD)
  const biasCellStyle = (cls: string): string => {
    if (cls === "accept") return "color:#16a34a;";
    if (cls === "caution") return "color:#d97706;font-weight:600;";
    return "color:#dc2626;font-weight:600;";
  };
  const biasLabel = (cls: string): string => cls === "accept" ? "Accept" : cls === "caution" ? "Caution" : "Fail";
  const biasRows = anyBias ? (r.levelResults || []).map((lr: any) => `
    <tr>
      <td>${lr.analyzer}</td><td>${lr.analyte}</td><td>${lr.level}</td>
      <td style="text-align:right">${lr.priorLot ? lr.priorLot.mean.toFixed(3) : '-'}</td>
      <td style="text-align:right">${lr.priorLot ? lr.priorLot.sd.toFixed(3) : '-'}</td>
      <td style="text-align:right">${lr.biasCheck ? (lr.biasCheck.deltaMean >= 0 ? '+' : '') + lr.biasCheck.deltaMean.toFixed(3) : '-'}</td>
      <td style="text-align:right">${lr.biasCheck ? lr.biasCheck.pctDiffFromPrior.toFixed(2) + '%' : '-'}</td>
      <td style="text-align:right">${lr.biasCheck ? lr.biasCheck.pooledSD.toFixed(3) : '-'}</td>
      <td style="text-align:right">${lr.biasCheck ? lr.biasCheck.sdiVsPriorLot.toFixed(2) : '-'}</td>
      <td style="${lr.biasCheck ? biasCellStyle(lr.biasCheck.classification) : ''}">${lr.biasCheck ? biasLabel(lr.biasCheck.classification) : '-'}</td>
    </tr>`).join("") : "";

  // Section 3 — vendor SDI comparison (Westgard, informational only)
  const vendorCellStyle = (cls: string): string => {
    if (cls === "excellent" || cls === "acceptable") return "color:#16a34a;";
    if (cls === "investigate") return "color:#d97706;font-weight:600;";
    return "color:#dc2626;font-weight:600;";
  };
  const vendorRows = anyVendor ? (r.levelResults || []).map((lr: any) => `
    <tr>
      <td>${lr.analyzer}</td><td>${lr.analyte}</td><td>${lr.level}</td>
      <td style="text-align:right">${lr.vendorComparison ? lr.vendorComparison.vendorMean.toFixed(3) : '-'}</td>
      <td style="text-align:right">${lr.vendorComparison ? lr.vendorComparison.vendorSD.toFixed(3) : '-'}</td>
      <td style="text-align:right">${lr.vendorComparison ? (lr.vendorComparison.sdi >= 0 ? '+' : '') + lr.vendorComparison.sdi.toFixed(2) : '-'}</td>
      <td style="${lr.vendorComparison ? vendorCellStyle(lr.vendorComparison.classification) : ''}">${lr.vendorComparison ? lr.vendorComparison.classification.charAt(0).toUpperCase() + lr.vendorComparison.classification.slice(1) : '-'}</td>
    </tr>`).join("") : "";

  const qcCliaStatement = r.overallPass
    ? `<b>The lab's calculated mean and SD become the operating values on the Levey-Jennings chart, per 42 CFR \u00A7493.1256.${anyBias ? " The crossover bias check accepted all analyte-level combinations." : ""}</b> Final approval and clinical determination must be made by the laboratory director or designee.`
    : `<b>The lab's calculated mean and SD become the operating values on the Levey-Jennings chart, per 42 CFR \u00A7493.1256. ${anyBias ? "One or more analyte-level combinations failed the crossover bias check; see the bias check table." : "One or more analyte-level combinations exceeded the legacy 10% shift heuristic; see the table."}</b> Final approval and clinical determination must be made by the laboratory director or designee.`;
  const narrative = (r.summary || `New QC ranges have been established for ${analytes.join(", ")} per CLSI C24-Ed4.`) + ` ${qcCliaStatement}`;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>VeritaCheck\u00AE - QC Lot Verification (C24-Ed4) - ${study.testName}</title><style>${CSS}
  .page-num::after { content: "Page " counter(page); }
  body { counter-reset: page; }
  </style></head><body>
    ${headerHTML(study, (study as any)._cliaNumber)}
    <div class="narrative-section">
      <div class="eval-title">Narrative Summary</div>
      <div class="eval-text">${narrative}</div>
    </div>
    ${regulatoryComplianceBoxHTML(study.studyType, (study as any)._preferredStandards)}
    ${directorReviewHTML(study)}
    <div style="page-break-before:always"></div>
    ${headerHTML(study, (study as any)._cliaNumber)}
    <div class="eval-title" style="margin-top:8px">Statistical Analysis and Experimental Results (Continued from page 1)</div>

    <div style="font-size:8pt;font-weight:600;color:#01696F;margin:8px 0 4px;text-transform:uppercase;letter-spacing:0.04em;">New lot range establishment (CLSI C24-Ed4)</div>
    <table class="data-table"><thead><tr>
      <th>Analyzer</th><th>Analyte</th><th>Level</th><th style="text-align:right">N</th>
      <th style="text-align:right">New Mean</th><th style="text-align:right">New SD</th><th style="text-align:right">CV%</th>
    </tr></thead><tbody>${rangeRows}</tbody></table>

    ${anyBias ? `
    <div style="font-size:8pt;font-weight:600;color:#01696F;margin:12px 0 4px;text-transform:uppercase;letter-spacing:0.04em;">Crossover bias check vs prior lot</div>
    <table class="data-table"><thead><tr>
      <th>Analyzer</th><th>Analyte</th><th>Level</th>
      <th style="text-align:right">Prior Mean</th><th style="text-align:right">Prior SD</th>
      <th style="text-align:right">Delta Mean</th><th style="text-align:right">% Diff</th>
      <th style="text-align:right">Pooled SD</th><th style="text-align:right">SDI</th>
      <th>Verdict</th>
    </tr></thead><tbody>${biasRows}</tbody></table>
    <div class="eval-text" style="font-size:7.5px;color:#666;margin:4px 0;font-style:italic">Verdict thresholds: |Delta| within 1 pooled SD = Accept; 1 to 2 SD = Caution; greater than or equal to 2 SD = Fail.</div>
    ` : ""}

    ${anyVendor ? `
    <div style="font-size:8pt;font-weight:600;color:#01696F;margin:12px 0 4px;text-transform:uppercase;letter-spacing:0.04em;">Vendor SDI comparison (informational only)</div>
    <table class="data-table"><thead><tr>
      <th>Analyzer</th><th>Analyte</th><th>Level</th>
      <th style="text-align:right">Vendor Mean</th><th style="text-align:right">Vendor SD</th>
      <th style="text-align:right">SDI</th><th>Westgard</th>
    </tr></thead><tbody>${vendorRows}</tbody></table>
    <div class="eval-text" style="font-size:7.5px;color:#666;margin:4px 0;font-style:italic">SDI = (lab mean minus vendor mean) divided by vendor SD. Westgard thresholds: |SDI| less than 1 excellent, less than 2 acceptable, less than 3 investigate, 3 or greater unacceptable. Vendor SD is reference only; the lab uses its own calculated SD on the Levey-Jennings chart per 42 CFR §493.1256.</div>
    ` : ""}

    ${evalHTML(r.summary, r.overallPass, r.passCount, r.totalCount, study.cliaAllowableError)}
    <div class="eval-text" style="font-size:7.5px;color:#666;margin:8px 0;font-style:italic">Per 42 CFR §493.1256, the laboratory must determine its own mean and SD for the QC materials it uses. The lab's calculated values from this study become the operating mean and SD on the Levey-Jennings chart. Vendor (package-insert) SD is reference only.</div>
    ${supportingPageHTML(study, safeJsonParse(study.instruments))}
  </body></html>`;
}

// ─── MULTI-ANALYTE LOT COMPARISON HTML ────────────────────────────────────────
export function buildMultiAnalyteCoagHTML(study: Study, results: any): string {
  const r = results;
  const rawDP = safeJsonParse(study.dataPoints);
  // Defensive dual-criterion handling: if a per-analyte floor is provided on the result object
  // (ar.absFloor / ar.absUnit), include it in the per-analyte narrative; otherwise show only %.
  const maAnalyteTeaStr = (ar: any): string => {
    const pct = `\u00B1${(ar.tea * 100).toFixed(0)}%`;
    if (ar.absFloor != null && ar.absUnit) {
      return `${pct} or \u00B1${ar.absFloor} ${ar.absUnit} (greater)`;
    }
    return pct;
  };
  const summaryRows = (r.analyteResults || []).filter((ar: any) => ar.n > 0).map((ar: any) => `
    <tr style="${!ar.pass ? 'background:#fef2f2;' : ''}">
      <td>${ar.analyte}</td><td style="text-align:right">${ar.n}</td>
      <td style="text-align:right">${ar.meanNew.toFixed(2)}</td>
      <td style="text-align:right">${ar.meanOld.toFixed(2)}</td>
      <td style="text-align:right">${ar.meanPctDiff.toFixed(1)}%</td>
      <td style="text-align:right">${ar.sdPctDiff.toFixed(2)}</td>
      <td style="text-align:right">${ar.r.toFixed(4)}</td>
      <td style="text-align:right">${maAnalyteTeaStr(ar)}</td>
      <td style="text-align:center;${ar.pass ? 'color:#059669;' : 'color:#dc2626;'}font-weight:600">${ar.pass ? 'PASS' : 'FAIL'}</td>
    </tr>`).join("");

  const specimenRows = (r.specimens || []).map((s: any) => `
    <tr>
      <td>${s.specimenId}</td>
      <td style="text-align:right">${s.ptNew != null ? s.ptNew.toFixed(1) : '-'}</td>
      <td style="text-align:right">${s.ptNewINR != null ? s.ptNewINR.toFixed(2) : '-'}</td>
      <td style="text-align:right">${s.ptOld != null ? s.ptOld.toFixed(1) : '-'}</td>
      <td style="text-align:right">${s.ptPctDiff != null ? s.ptPctDiff.toFixed(1) + '%' : '-'}</td>
      <td style="text-align:right">${s.apttNew != null ? s.apttNew.toFixed(1) : '-'}</td>
      <td style="text-align:right">${s.apttOld != null ? s.apttOld.toFixed(1) : '-'}</td>
      <td style="text-align:right">${s.apttPctDiff != null ? s.apttPctDiff.toFixed(1) + '%' : '-'}</td>
      <td style="text-align:right">${s.fibNew != null ? s.fibNew.toFixed(1) : '-'}</td>
      <td style="text-align:right">${s.fibOld != null ? s.fibOld.toFixed(1) : '-'}</td>
      <td style="text-align:right">${s.fibPctDiff != null ? s.fibPctDiff.toFixed(1) + '%' : '-'}</td>
    </tr>`).join("");

  const sampleLabel = rawDP.sampleType === "normal" ? "normal" : "random";
  const validAnalytes = (r.analyteResults || []).filter((ar: any) => ar.n > 0);
  const maCfr = (study as any).cfr || "42 CFR \u00A7493.941";
  // Multi-analyte study: aggregate phrasing must cover the case where some
  // analytes have canonical CLIA TEa and others use a lab-set internal goal.
  const maCoagCliaStatement = r.overallPass
    ? `<b>Each analyte was individually evaluated against its acceptance criterion per ${maCfr} where a canonical 42 CFR §493 PT criterion exists, and per laboratory director or designee policy where the criterion is lab-defined; see the per-analyte results for the source applied to each. All analytes satisfied their respective criterion.</b> Final approval and clinical determination must be made by the laboratory director or designee.`
    : `<b>Each analyte was individually evaluated against its acceptance criterion per ${maCfr} where a canonical 42 CFR §493 PT criterion exists, and per laboratory director or designee policy where the criterion is lab-defined; see the per-analyte results for the source applied to each. One or more analytes did not satisfy this criterion.</b> Final approval and clinical determination must be made by the laboratory director or designee.`;
  const narrative = `${(r.specimens || []).length} ${sampleLabel} specimens were compared between old lot and new lot on ${study.instrument}. ` +
    validAnalytes.map((ar: any) => `${ar.analyte} showed a mean difference of ${ar.meanPctDiff.toFixed(1)}% (${ar.pass ? 'PASS' : 'FAIL'} at ${maAnalyteTeaStr(ar)} TEa).`).join(" ") +
    ` ${maCoagCliaStatement}`;

  const isiNote = r.ptINRValidation ? `<div class="eval-text" style="margin:8px 0;font-size:7.5px">${r.ptINRValidation.isiCheck}</div>` : '';

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>VeritaCheck\u00AE - Multi-Analyte Lot Comparison - ${study.testName}</title><style>${CSS}
  .page-num::after { content: "Page " counter(page); }
  body { counter-reset: page; }
  </style></head><body>
    ${headerHTML(study, (study as any)._cliaNumber)}
    <div class="narrative-section">
      <div class="eval-title">Narrative Summary</div>
      <div class="eval-text">${narrative}</div>
    </div>
    ${isiNote}
    ${regulatoryComplianceBoxHTML(study.studyType, (study as any)._preferredStandards)}
    ${directorReviewHTML(study)}
    <div style="page-break-before:always"></div>
    ${headerHTML(study, (study as any)._cliaNumber)}
    <div class="eval-title" style="margin-top:8px">Statistical Analysis and Experimental Results (Continued from page 1)</div>
    <div class="eval-title" style="margin-top:8px">Per-Analyte Summary</div>
    <table class="data-table"><thead><tr>
      <th>Analyte</th><th style="text-align:right">N</th><th style="text-align:right">Mean New</th>
      <th style="text-align:right">Mean Old</th><th style="text-align:right">Mean %Diff</th>
      <th style="text-align:right">SD</th><th style="text-align:right">R</th>
      <th style="text-align:right">TEa</th><th style="text-align:center">Result</th>
    </tr></thead><tbody>${summaryRows}</tbody></table>
    <div class="eval-title" style="margin-top:12px">Specimen Data</div>
    <table class="data-table" style="font-size:6.5px"><thead><tr>
      <th>ID</th><th style="text-align:right">New PT</th><th style="text-align:right">INR</th>
      <th style="text-align:right">Old PT</th><th style="text-align:right">PT %Diff</th>
      <th style="text-align:right">New APTT</th><th style="text-align:right">Old APTT</th>
      <th style="text-align:right">APTT %Diff</th><th style="text-align:right">New Fib</th>
      <th style="text-align:right">Old Fib</th><th style="text-align:right">Fib %Diff</th>
    </tr></thead><tbody>${specimenRows}</tbody></table>
    ${evalHTML(r.summary, r.overallPass, r.passCount, r.totalCount, study.cliaAllowableError)}
    ${supportingPageHTML(study, safeJsonParse(study.instruments))}
  </body></html>`;
}

// ─── CUMSUM PDF GENERATOR ─────────────────────────────────────────────────────
export async function generateCumsumPDF(tracker: any, entries: any[], currentSpecimens?: any[], cliaNumber?: string, labName?: string, licenseCtx?: Partial<LicenseContext> | null): Promise<Buffer> {
  const historyRows = (entries || []).map((e: any) => `
    <tr style="${e.verdict === 'ACTION REQUIRED' ? 'background:#fef2f2;' : e.verdict === 'ACCEPT' ? 'background:#f0fdf4;' : ''}">
      <td>${e.year}</td>
      <td>${e.old_lot_number || '-'}</td>
      <td>${e.new_lot_number || '-'}</td>
      <td style="text-align:right">${e.old_lot_geomean != null ? Number(e.old_lot_geomean).toFixed(1) : '-'}</td>
      <td style="text-align:right">${e.new_lot_geomean != null ? Number(e.new_lot_geomean).toFixed(1) : '-'}</td>
      <td style="text-align:right">${e.difference != null ? (e.difference >= 0 ? '+' : '') + Number(e.difference).toFixed(1) : '-'}</td>
      <td style="text-align:right;font-weight:600">${e.cumsum != null ? Number(e.cumsum).toFixed(1) : '-'}</td>
      <td style="${e.verdict === 'ACTION REQUIRED' ? 'color:#dc2626;font-weight:600' : e.verdict === 'ACCEPT' ? 'color:#059669;font-weight:600' : ''}">${e.verdict || '-'}</td>
    </tr>`).join("");

  let specimenSection = '';
  if (currentSpecimens && currentSpecimens.length > 0) {
    const specRows = currentSpecimens.map((s: any) => `<tr><td>${s.specimenId}</td><td style="text-align:right">${s.oldLot || '-'}</td><td style="text-align:right">${s.newLot || '-'}</td></tr>`).join("");
    specimenSection = `
      <div style="page-break-before:always"></div>
      <div style="font-size:9px;font-weight:600;margin:10px 0 6px">Current Lot Change - Specimen Data</div>
      <table class="data-table"><thead><tr><th>Specimen ID</th><th style="text-align:right">Old Lot (sec)</th><th style="text-align:right">New Lot (sec)</th></tr></thead><tbody>${specRows}</tbody></table>`;
  }

  const lastEntry = entries.length > 0 ? entries[entries.length - 1] : null;
  const currentVerdict = lastEntry ? lastEntry.verdict : 'N/A';
  const currentCumsum = lastEntry ? Number(lastEntry.cumsum).toFixed(1) : '0.0';

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${CSS}
  .page-num::after { content: "Page " counter(page); }
  body { counter-reset: page; }
  </style></head><body>
    <div class="report-header">
      <div>
        <div class="logo">VeritaCheck\u00AE</div>
        <div class="logo-sub">by Veritas Lab Services - veritaslabservices.com</div>
        ${labName ? `<div style="font-size:8.5pt;font-weight:600;color:#28251D;margin-top:1px;">${labName}</div>` : ""}
        <div style="font-size:8pt;color:${cliaNumber ? '#555' : '#999'};margin-top:2px;">CLIA: ${cliaNumber || 'Not on file - enter your CLIA number in account settings'}</div>
      </div>
      <div class="header-right">Instrument: ${tracker.instrument_name}</div>
    </div>
    <div class="report-title">CUMSUM Tracker - ${tracker.instrument_name} (${tracker.analyte})</div>
    <hr class="divider">
    <div class="eval-section">
      <hr class="divider">
      <div class="eval-title">Current Status</div>
      <div class="eval-text">Current CumSum: <strong>${currentCumsum} sec</strong> - Verdict: <strong style="${currentVerdict === 'ACTION REQUIRED' ? 'color:#dc2626' : currentVerdict === 'ACCEPT' ? 'color:#059669' : ''}">${currentVerdict}</strong></div>
      <div class="eval-text" style="margin-top:4px">Threshold: |CumSum| ≤ 7.0 seconds → ACCEPT. Exceeds threshold → ACTION REQUIRED (new Heparin Response Curve needed).</div>
      <div class="verdict" style="background:${currentVerdict === 'ACTION REQUIRED' ? '#fef2f2;border-color:#fca5a5;color:#dc2626' : '#f0fdf4;border-color:#86efac;color:#059669'}">${currentVerdict === 'ACTION REQUIRED' ? iconCross() + ' ACTION REQUIRED' : currentVerdict === 'ACCEPT' ? iconCheck() + ' ACCEPT' : currentVerdict}</div>
    </div>
    <div class="eval-title" style="margin-top:12px">CUMSUM History</div>
    <table class="data-table"><thead><tr>
      <th>Year</th><th>Old Lot</th><th>New Lot</th>
      <th style="text-align:right">Old GeoMean</th><th style="text-align:right">New GeoMean</th>
      <th style="text-align:right">New−Old</th><th style="text-align:right">CumSum</th><th>Verdict</th>
    </tr></thead><tbody>${historyRows}</tbody></table>
    ${specimenSection}
  </body></html>`;

  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const stamped = applyLicenseToPuppeteer(html, FOOTER_TEMPLATE, licenseCtx);
    await setPdfContent(page, stamped.html);
    const pdfBuffer = await page.pdf({
      format: "Letter",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: stamped.footerTemplate,
      margin: { top: "14mm", right: "15mm", bottom: "20mm", left: "15mm" },
    });
    return stampPdfAuthor(pdfBuffer);
  } finally {
    await page.close();
  }
}

// ─── IQCP (VeritaDC) PDF ──────────────────────────────────────────────────────
// Surveyor-ready Individualized Quality Control Plan. Page 1 carries the
// determination + the laboratory director / designee review block (signature on
// page 1 per the PDF rules); page 2+ hold the risk assessment, QCP, and QA
// worksheets and the regulatory basis. Content fills from a completed iqcp_plans
// record and its risk/qcp/qa item rows. Copy is em-dash-free.
export async function generateIqcpPDF(
  plan: any,
  lab: { lab_name?: string | null; clia_number?: string | null },
  licenseCtx?: Partial<LicenseContext> | null,
): Promise<Buffer> {
  const TEAL = "#01696F", DK = "#28251D", GRN = "#437A22", GRY = "#7A7974";
  const labName = escHtml(lab?.lab_name || "Laboratory");
  const clia = lab?.clia_number ? escHtml(lab.clia_number) : "Not on file - enter in account settings";
  const fmt = (d: any) => { if (!d) return ""; const dt = new Date(d); return isNaN(dt.getTime()) ? "" : dt.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }); };
  const today = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
  let scope: string[] = [];
  try { const s = JSON.parse(plan?.test_scope || "[]"); if (Array.isArray(s)) scope = s.map((x: any) => String(x)); } catch { /* ignore */ }
  const scopeText = scope.length ? escHtml(scope.join(", ")) : "Per VeritaMap test system";
  const isComplete = plan?.status === "complete";
  const approver = plan?.approved_by_name ? escHtml(plan.approved_by_name) : "";
  const approvedDate = fmt(plan?.approved_at);

  const noRows = (cols: number) => `<tr><td colspan="${cols}" style="color:${GRY};font-style:italic">No entries recorded.</td></tr>`;
  const risk = (plan?.riskItems || []) as any[];
  const qcp = (plan?.qcpItems || []) as any[];
  const qa = (plan?.qaItems || []) as any[];
  const riskHtml = risk.length ? risk.map((r) => `<tr>
    <td style="font-weight:600;white-space:nowrap">${escHtml(r.component)}</td>
    <td>${escHtml(r.phase)}</td>
    <td>${escHtml(r.source_of_error)}</td>
    <td style="text-align:center;font-weight:700;color:${String(r.reducible).toLowerCase() === "yes" ? GRN : DK}">${escHtml(r.reducible)}</td>
    <td>${escHtml(r.mitigation)}</td></tr>`).join("") : noRows(5);
  const qcpHtml = qcp.length ? qcp.map((r) => `<tr><td style="font-weight:600">${escHtml(r.qc_type)}</td><td style="white-space:nowrap">${escHtml(r.frequency)}</td><td>${escHtml(r.acceptability_criteria)}</td><td>${escHtml(r.corrective_action)}</td></tr>`).join("") : noRows(4);
  const qaHtml = qa.length ? qa.map((r) => `<tr><td>${escHtml(r.activity)}</td><td style="white-space:nowrap">${escHtml(r.frequency)}</td><td>${escHtml(r.assessment_method)}</td></tr>`).join("") : noRows(3);

  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family:'Helvetica Neue',Helvetica,Arial,sans-serif; font-size:9pt; color:${DK}; }
  @page { size:letter; margin:14mm 15mm 20mm 15mm; }
  .hdr { border-bottom:3px solid ${TEAL}; padding-bottom:8px; margin-bottom:12px; }
  .hdr .brand { color:${TEAL}; font-weight:800; letter-spacing:.3px; font-size:11pt; }
  .hdr .lab { float:right; text-align:right; font-size:8.5pt; color:${DK}; }
  .title { font-size:15pt; font-weight:800; color:${DK}; margin-top:6px; }
  .subtitle { font-size:10pt; color:${GRY}; margin-top:2px; }
  .sec { margin-top:16px; }
  .sec h2 { font-size:11pt; color:${TEAL}; border-bottom:1px solid #d9e3e3; padding-bottom:3px; margin-bottom:6px; break-after:avoid; page-break-after:avoid; }
  .kv { font-size:9pt; margin:2px 0; }
  .kv b { display:inline-block; width:180px; color:${GRY}; font-weight:600; }
  .det { background:#eaf5f4; border:1px solid #bcdedb; border-radius:5px; padding:8px 10px; margin-top:8px; color:#0A3A3D; font-size:9pt; }
  .det b { color:${TEAL}; }
  table { width:100%; border-collapse:collapse; margin-top:6px; font-size:7.6pt; }
  th { background:${TEAL}; color:#fff; text-align:left; padding:4px 5px; font-weight:600; }
  td { border:1px solid #d0d0d0; padding:4px 5px; vertical-align:top; }
  tr:nth-child(even) td { background:#f3f8f8; }
  .sig { border:1.5px solid ${DK}; border-radius:5px; margin-top:14px; padding:10px 12px; page-break-inside:avoid; }
  .sig h3 { font-size:9.5pt; letter-spacing:.4px; margin-bottom:8px; }
  .sig .row { display:flex; gap:26px; margin:9px 0; }
  .sig .fld { flex:1; border-bottom:1px solid #999; font-size:8pt; color:${GRY}; padding-bottom:1px; }
  .sig .fld .v { color:${DK}; font-size:9pt; font-weight:600; }
  .chk { font-size:9pt; margin-right:22px; }
  .chk span { display:inline-block; width:11px; height:11px; border:1.5px solid ${DK}; margin-right:5px; vertical-align:-1px; text-align:center; line-height:9px; }
  .note { font-size:7.6pt; color:${GRY}; margin-top:7px; }
  .cfr { font-size:8pt; color:${DK}; }
  .cfr li { margin:2px 0 2px 16px; }
  .pagebreak { page-break-before:always; }
  </style></head><body>
  <div class="hdr">
    <div class="lab">${labName}<br>CLIA: ${clia}</div>
    <div class="brand">VeritaAssure&reg; &nbsp;|&nbsp; VeritaDC&trade;</div>
    <div class="title">Individualized Quality Control Plan (IQCP)</div>
    <div class="subtitle">Test system: ${escHtml(plan?.instrument_name || "")}</div>
  </div>
  <div class="sec">
    <h2>Determination</h2>
    <div class="kv"><b>Prepared</b> ${fmt(plan?.created_at) || today}</div>
    <div class="kv"><b>Effective date</b> ${isComplete && approvedDate ? approvedDate : "On laboratory director or designee approval below"}</div>
    <div class="kv"><b>Scope</b> ${scopeText}</div>
    <div class="det">
      <b>An IQCP is indicated for this test system.</b> The three-question pre-screen is met:
      the test is nonwaived; the laboratory intends to run less external QC than the CLIA default;
      and the manufacturer's instructions specify a QC pattern less stringent than the default.
      QC may be reduced below the CLIA default per this risk-based plan, but never below the
      manufacturer's instructions, per 42 CFR &sect;493.1256 and the CMS IQCP framework.
    </div>
  </div>
  <div class="sig">
    <h3>LABORATORY DIRECTOR OR DESIGNEE REVIEW</h3>
    <div>
      <span class="chk"><span>${isComplete ? "X" : ""}</span>Accepted - approved for implementation</span>
      <span class="chk"><span></span>Not accepted</span>
    </div>
    <div class="row">
      <div class="fld">Signature</div>
      <div class="fld">Print name / initials${approver ? ` <span class="v">${approver}</span>` : ""}</div>
    </div>
    <div class="row">
      <div class="fld">Title (medical director or designee)</div>
      <div class="fld">Date${approvedDate ? ` <span class="v">${approvedDate}</span>` : ""}</div>
    </div>
    <div class="note">Final approval and clinical determination must be made by the laboratory director or designee. The director must review, sign, and date this plan before implementation, and review it at least annually and when the process changes.</div>
  </div>
  <div class="sec pagebreak">
    <h2>Step 1 &middot; Risk Assessment (five components, three phases)</h2>
    <table>
      <tr><th style="width:12%">Component</th><th style="width:11%">Phase</th><th style="width:30%">Potential source of error</th><th style="width:9%">Reducible</th><th style="width:38%">How the laboratory reduces it</th></tr>
      ${riskHtml}
    </table>
  </div>
  <div class="sec">
    <h2>Step 2 &middot; Quality Control Plan</h2>
    <table>
      <tr><th style="width:34%">Type of QC</th><th style="width:18%">Frequency</th><th style="width:24%">Acceptability criteria</th><th style="width:24%">Corrective action</th></tr>
      ${qcpHtml}
    </table>
    <div class="note">The QC plan may reduce external QC below the CLIA default of two levels of external control on each day of testing, but never below the manufacturer's instructions.</div>
  </div>
  <div class="sec">
    <h2>Step 3 &middot; Quality Assessment</h2>
    <table>
      <tr><th style="width:52%">QA activity</th><th style="width:20%">Frequency</th><th style="width:28%">How it is assessed</th></tr>
      ${qaHtml}
    </table>
  </div>
  <div class="sec">
    <h2>Regulatory basis</h2>
    <ul class="cfr">
      <li>42 CFR &sect;493.1256 - Control procedures (default QC and the IQCP option)</li>
      <li>42 CFR &sect;493.1250 through &sect;493.1256 - Analytic systems</li>
      <li>42 CFR &sect;493.1289 - Analytic systems quality assessment</li>
      <li>IQCP framework and the five risk-assessment components per CMS (CLIA Brochure #13; S&amp;C 13-54-CLIA)</li>
    </ul>
  </div>
  </body></html>`;

  const footer = `<div style="font-family:Helvetica,Arial,sans-serif;font-size:7pt;color:#7A7974;width:100%;padding:0 15mm;display:flex;justify-content:space-between;">
    <span>VeritaAssure&reg; | VeritaDC&trade; | Confidential - For Internal Lab Use Only</span>
    <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
  </div>`;

  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const stamped = applyLicenseToPuppeteer(html, footer, licenseCtx);
    await setPdfContent(page, stamped.html);
    const pdfBuffer = await page.pdf({
      format: "Letter",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: stamped.footerTemplate,
      margin: { top: "14mm", right: "15mm", bottom: "20mm", left: "15mm" },
    });
    return stampPdfAuthor(pdfBuffer);
  } finally {
    await page.close();
  }
}

export async function generateLetterOfDelegationPDF(
  letter: any,
  lab: { lab_name?: string | null; clia_number?: string | null },
  licenseCtx?: Partial<LicenseContext> | null,
): Promise<Buffer> {
  const TEAL = "#01696F", DK = "#28251D", GRY = "#7A7974";
  const labName = escHtml(lab?.lab_name || "Laboratory");
  const clia = lab?.clia_number ? escHtml(lab.clia_number) : "Not on file - enter in account settings";
  const fmt = (d: any) => { if (!d) return ""; const dt = new Date(d); return isNaN(dt.getTime()) ? "" : dt.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }); };
  const today = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

  const position = String(letter?.position || "");
  const posLabel = isDelegationPosition(position) ? positionLabel(position as DelegationPosition) : escHtml(position);
  const complexity = String(letter?.complexity_scope || "high") as DelegationComplexity;
  const compLabel = complexityLabel(complexity === "moderate" ? "moderate" : "high", position);
  const delegateName = escHtml(letter?.delegate_name || "");

  let resp: Record<string, boolean> = {};
  try { const r = JSON.parse(letter?.responsibilities_json || "{}"); if (r && typeof r === "object") resp = r; } catch { /* ignore */ }
  const items = isDelegationPosition(position) ? itemsForPosition(position as DelegationPosition) : [];
  const groups: string[] = [];
  for (const it of items) if (!groups.includes(it.group)) groups.push(it.group);
  const listHtml = groups.length ? groups.map((g) => {
    const rows = items.filter((i) => i.group === g).map((i) => {
      const on = !!resp[i.key];
      return `<div class="item"><span class="box">${on ? "X" : ""}</span><span class="lbl">${escHtml(i.label)}</span></div>`;
    }).join("");
    return `<div class="grp"><div class="grpH">${escHtml(g)}</div>${rows}</div>`;
  }).join("") : `<div class="note">No delegable responsibilities are defined for this position.</div>`;

  const signed = letter?.status === "active" && !!letter?.signed_at;
  // Recorded from the director's paper signature (server/delegationPaperSignature.ts): the letter says so, and where the original is.
  const onPaper = signed && letter?.signed_with === "paper";
  const paperNote = onPaper && letter?.paper_note ? escHtml(String(letter.paper_note)) : "";
  const signerName = letter?.signed_name ? escHtml(letter.signed_name) : "";
  const signedDate = fmt(letter?.signed_at);
  const statusLine = signed ? (onPaper ? `Signed on paper ${signedDate}` : `Signed ${signedDate}`) : "Draft - awaiting medical director signature";
  // The medical director's competency attestation (Michael Q111 = 1; shared/delegationCompetencyAttestation.ts): ticked with the
  // sentence as attested; an empty box on a draft, for a director signing on paper; nothing on a letter signed without it.
  const attestedText = letter?.competency_attestation ? escHtml(String(letter.competency_attestation)) : "";
  const attestHtml = attestedText
    ? `<div class="attest"><span class="box">X</span><span>${attestedText}${onPaper ? " (checked on the paper letter)" : ""}</span></div>`
    : letter?.status === "draft"
      ? `<div class="attest"><span class="box"></span><span>${escHtml(competencyAttestationText(String(letter?.delegate_name || "")))}</span></div>`
      : "";

  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family:'Helvetica Neue',Helvetica,Arial,sans-serif; font-size:9pt; color:${DK}; }
  @page { size:letter; margin:14mm 15mm 20mm 15mm; }
  .hdr { border-bottom:3px solid ${TEAL}; padding-bottom:8px; margin-bottom:12px; }
  .hdr .brand { color:${TEAL}; font-weight:800; letter-spacing:.3px; font-size:11pt; }
  .hdr .lab { float:right; text-align:right; font-size:8.5pt; color:${DK}; }
  .title { font-size:15pt; font-weight:800; color:${DK}; margin-top:6px; }
  .subtitle { font-size:10pt; color:${GRY}; margin-top:2px; }
  .sec { margin-top:14px; }
  .sec h2 { font-size:11pt; color:${TEAL}; border-bottom:1px solid #d9e3e3; padding-bottom:3px; margin-bottom:6px; break-after:avoid; page-break-after:avoid; }
  .kv { font-size:9pt; margin:2px 0; }
  .kv b { display:inline-block; width:150px; color:${GRY}; font-weight:600; }
  .att { background:#eaf5f4; border:1px solid #bcdedb; border-radius:5px; padding:8px 10px; margin-top:8px; color:#0A3A3D; font-size:8.6pt; line-height:1.4; }
  .grp { margin-top:8px; }
  .grpH { font-size:8.6pt; font-weight:700; color:${TEAL}; margin:6px 0 3px; }
  .item { display:flex; align-items:flex-start; gap:7px; margin:3px 0; font-size:8.8pt; }
  .item .box { flex:0 0 auto; width:12px; height:12px; border:1.5px solid ${DK}; text-align:center; line-height:10px; font-size:9pt; font-weight:700; }
  .item .lbl { flex:1; }
  .sig { border:1.5px solid ${DK}; border-radius:5px; margin-top:14px; padding:10px 12px; page-break-inside:avoid; }
  .sig h3 { font-size:9.5pt; letter-spacing:.4px; margin-bottom:6px; }
  .attest { display:flex; align-items:flex-start; gap:7px; margin:2px 0 8px; font-size:8.8pt; }
  .attest .box { flex:0 0 auto; width:12px; height:12px; border:1.5px solid ${DK}; text-align:center; line-height:10px; font-size:9pt; font-weight:700; }
  .sig .row { display:flex; gap:26px; margin:9px 0; }
  .sig .fld { flex:1; border-bottom:1px solid #999; font-size:8pt; color:${GRY}; padding-bottom:1px; }
  .sig .fld .v { color:${DK}; font-size:9pt; font-weight:600; }
  .note { font-size:7.8pt; color:${GRY}; margin-top:7px; }
  </style></head><body>
  <div class="hdr">
    <div class="lab">${labName}<br>CLIA: ${clia}</div>
    <div class="brand">VeritaAssure&reg; &nbsp;|&nbsp; VeritaStaff&trade;</div>
    <div class="title">Letter of Delegation of Laboratory Director Responsibilities</div>
    <div class="subtitle">${delegateName} &middot; ${posLabel}</div>
  </div>
  <div class="sec">
    <div class="kv"><b>Delegate</b> ${delegateName}</div>
    <div class="kv"><b>Position</b> ${posLabel}</div>
    <div class="kv"><b>Complexity scope</b> ${compLabel}</div>
    <div class="kv"><b>Prepared</b> ${fmt(letter?.created_at) || today}</div>
    <div class="kv"><b>Status</b> ${statusLine}</div>
    <div class="att">As laboratory director, I delegate the responsibilities checked below, in writing, to the individual named above, who serves in the stated position and meets the applicable CLIA personnel qualifications per 42 CFR 493 Subpart M. Responsibilities not checked, and the laboratory director's non-delegable duties (test-system selection appropriateness, physical and environmental conditions, safety, the required onsite visits, and signing and approving policies), are retained by the laboratory director.</div>
  </div>
  <div class="sec">
    <h2>Delegated responsibilities</h2>
    ${listHtml}
  </div>
  <div class="sig">
    <h3>MEDICAL DIRECTOR DELEGATION</h3>
    ${attestHtml}
    <div class="row">
      <div class="fld">Medical director signature${signed ? ` <span class="v">${signerName} (${onPaper ? "signed on paper" : "electronically signed"})</span>` : ""}</div>
      <div class="fld">Print name${signerName ? ` <span class="v">${signerName}</span>` : ""}</div>
    </div>
    <div class="row">
      <div class="fld">Title: Laboratory / Medical Director</div>
      <div class="fld">Date${signedDate ? ` <span class="v">${signedDate}</span>` : ""}</div>
    </div>
    ${paperNote ? `<div class="paperNote" style="margin-top:8px;font-size:8.5pt;">${paperNote}</div>` : ""}
  </div>
  <div class="note">This delegation remains in effect until it is revoked or superseded, and should be reviewed at least annually and whenever the delegate or the process changes. A new delegation is required when the laboratory director changes.</div>
  </body></html>`;

  const footer = `<div style="font-family:Helvetica,Arial,sans-serif;font-size:7pt;color:#7A7974;width:100%;padding:0 15mm;display:flex;justify-content:space-between;">
    <span>VeritaAssure&reg; | VeritaStaff&trade; | Confidential - For Internal Lab Use Only</span>
    <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
  </div>`;

  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const stamped = applyLicenseToPuppeteer(html, footer, licenseCtx);
    await setPdfContent(page, stamped.html);
    const pdfBuffer = await page.pdf({
      format: "Letter",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: stamped.footerTemplate,
      margin: { top: "14mm", right: "15mm", bottom: "20mm", left: "15mm" },
    });
    return stampPdfAuthor(pdfBuffer);
  } finally {
    await page.close();
  }
}

// B14c: a study whose values were imported from a file says so at the end of the report, every study type alike: the file's
// name, the kind of import, the rows, who imported it and when (shared/studyFileImport.ts). It follows everything else, so
// page 1 and its review block are unchanged; a study with no import is byte-identical.
export function withFileImportRecord(html: string, study: any): string {
  const lines = fileImportLines(study);
  if (!lines.length) return html;
  const block = `<div class="file-import-record" style="margin-top:14px;padding-top:6px;border-top:1px solid #D0D0D0;font-size:9px;color:#28251D;page-break-inside:avoid;">`
    + `<div style="font-weight:700;color:#0A3A3D;margin-bottom:2px;">Data imported from a file</div>`
    + lines.map((l) => `<div>${escHtml(l)}</div>`).join("") + `</div>`;
  const at = html.lastIndexOf("</body>");
  return at < 0 ? html + block : html.slice(0, at) + block + html.slice(at);
}

// B14d part 3: the study's change history (server/studyChangeHistory.ts), an appendix on its own page after everything
// else, so page 1 and its review block are unchanged. Only a study the route read from its own lab carries one
// (study._changeHistory); a study with none (the public sample, a body with no stored study) prints exactly as before.
// B33: a save before signing is one entry, its changes listed one by one in the rows under it; a study saved before edits were
// listed says so under the intro (study._changeHistoryNote).
export function withChangeHistory(html: string, study: any): string {
  const rows: any[] | undefined = study?._changeHistory;
  if (!Array.isArray(rows)) return html;
  const td = (v: unknown, extra = "") => `<td style="vertical-align:top;padding:3px 5px;border-bottom:1px solid #E1E1E1;${extra}">${escHtml(String(v ?? ""))}</td>`;
  const sub = "border-bottom:1px solid #F0F0F0;padding-top:1px;padding-bottom:1px;";
  const entry = (r: any) => {
    const changes: any[] = Array.isArray(r.changes) ? r.changes : [];
    const head = `<tr style="page-break-inside:avoid;">${td(r.when)}${td(r.who)}${td(r.what, changes.length ? "font-weight:700;" : "")}${td(r.before)}${td(r.after)}</tr>`;
    return head + changes.map((c) => `<tr class="change-history-item" style="page-break-inside:avoid;">${td("", sub)}${td("", sub)}${td(c.what, `${sub}padding-left:12px;`)}${td(c.before, sub)}${td(c.after, sub)}</tr>`).join("");
  };
  const intro = changeHistoryIntro(!!study._changeHistorySigned, "report");
  const note = typeof study._changeHistoryNote === "string" && study._changeHistoryNote ? `<p class="change-history-note" style="margin:0 0 6px 0;font-weight:700;">${escHtml(study._changeHistoryNote)}</p>` : "";
  const block = `<div class="change-history" style="page-break-before:always;break-before:page;font-size:8.5px;color:#28251D;">`
    + `<div class="section-label">Change History</div>`
    + `<p style="margin:2px 0 6px 0;">${escHtml(intro)}</p>`
    + note
    + `<table style="width:100%;border-collapse:collapse;font-size:8.5px;"><thead><tr>`
    + ["When", "Who", "What changed", "Before", "After"].map((h) => `<th style="text-align:left;padding:3px 5px;">${h}</th>`).join("")
    + `</tr></thead><tbody>`
    + (rows.length ? rows.map(entry).join("") : `<tr><td colspan="5" style="padding:3px 5px;">No change is recorded for this study.</td></tr>`)
    + `</tbody></table></div>`;
  const at = html.lastIndexOf("</body>");
  return at < 0 ? html + block : html.slice(0, at) + block + html.slice(at);
}

/**
 * A study report's HTML, exactly as the PDF prints it (B14d: the Word copy, server/studyDocx.ts, is built from the same
 * HTML, so the two never differ in content). The license band and footer are added by the caller.
 */
export function studyReportHtml(study: Study, results: any, cliaNumber?: string, preferredStandards?: AccreditationBody[] | null): string {
  if (!study || typeof study !== "object") {
    throw new Error("studyReportHtml: study must be a valid object, received " + typeof study);
  }
  // Attach cliaNumber and preferredStandards to study object for internal builder use
  (study as any)._cliaNumber = cliaNumber || null;
  (study as any)._preferredStandards = preferredStandards || null;
  // For method_comparison, check if results indicate qualitative or semi-quantitative type
  const isQualResult = study.studyType === "method_comparison" && results?.type === "qualitative";
  const isSemiQuantResult = study.studyType === "method_comparison" && results?.type === "semi_quantitative";

  const html = study.studyType === "cal_ver"
    ? buildCalVerHTML(study, results)
    : study.studyType === "cal_ver_correlation"
    ? buildCalVerCorrelationHTML(study, results)
    : study.studyType === "precision"
    ? buildPrecisionHTML(study, results)
    : study.studyType === "lot_to_lot"
    ? buildLotToLotHTML(study, results)
    : study.studyType === "pt_coag"
    ? buildPTCoagHTML(study, results)
    : study.studyType === "qc_range"
    ? buildQCRangeHTML(study, results)
    : study.studyType === "multi_analyte_coag"
    ? buildMultiAnalyteCoagHTML(study, results)
    : study.studyType === "ref_interval"
    ? buildRefIntervalHTML(study, results)
    : study.studyType === "sensitivity"
    ? buildSensitivityHTML(study, results)
    : study.studyType === "carryover"
    ? buildCarryoverHTML(study, results)
    // ── cal_ver split (PR 1: skeleton dispatch) ─────────────────────────
    // Per-type builders ship in PR 2 / PR 3 / PR 4. Explicit throws here
    // are intentional. Forward-safe: any caller (admin API, demo seed,
    // future codepath) creating a study with one of these types before
    // its builder is wired fails loudly instead of silently rendering as
    // a method comparison via the default fallthrough below.
    : study.studyType === "accuracy_bias"
    ? buildAccuracyBiasHTML(study, results)
    : study.studyType === "linearity"
    ? buildLinearityHTML(study, results)
    : study.studyType === "reportable_range"
    ? buildReportableRangeHTML(study, results)
    : study.studyType === "manual_diff"
    ? buildManualDiffHTML(study)
    : study.studyType === "heparin_range"
    ? buildHeparinRangeHTML(study)
    : isQualResult
    ? buildQualitativeHTML(study, results)
    : isSemiQuantResult
    ? buildSemiQuantHTML(study, results)
    : buildMethodCompHTML(study, results);
  return withChangeHistory(withFileImportRecord(withLabRulesNarrative(withSharedValuesNote(html, study), study, results), study), study);
}

// M7 (Michael 2026-12-23, option 1): a study saved before the column-name fix whose analyzer columns shared one set of values
// gets a plain note on page 1, just above the narrative. Worked out when read; nothing stored changes. Two lines at most, so the
// review block stays on page 1 (the studies it reaches have three to five levels).
function withSharedValuesNote(html: string, study: Study): string {
  if (!sharedValueColumns((study as any).instruments, (study as any).dataPoints)) return html;
  const at = html.indexOf("Study Narrative Summary");
  if (at < 0) return html;
  const inner = html.lastIndexOf("<div", at);
  const box = inner > 0 ? html.lastIndexOf("<div", inner - 1) : -1;
  if (box < 0) return html;
  const note = `<div data-shared-values-note="1" style="margin-top:4px;padding:4px 10px;border:1px solid #964219;border-radius:4px;background:#FFF8F0;font-size:7.5pt;line-height:1.3;color:#28251D;">${escapeHtml(SHARED_VALUES_NOTE)}</div>`;
  return html.slice(0, box) + note + html.slice(box);
}

// B26: the separate sentence listing the laboratory's own acceptance rules (shared/labAcceptanceRules.ts labRulesSentence, the
// results screen's words), put in the page-1 narrative after the bold CLIA determination and before the closing line. The bold
// sentence is untouched; the rules table prints after the director's review block (server/studyRecordPdf.ts). A study with no
// rules (study._labRules null) prints byte-identical.
const CLOSING_LINE = "Final approval and clinical determination must be made by the laboratory director or designee.";
export function withLabRulesNarrative(html: string, study: any, results: any): string {
  const sentence = labRulesSentence(study?._labRules ?? null, !!results?.overallPass);
  if (!sentence) return html;
  const review = html.indexOf("Laboratory Director or Designee Review");
  let at = html.indexOf(CLOSING_LINE);
  if (at < 0 || (review >= 0 && at > review)) return html;
  if (html.slice(Math.max(0, at - 3), at) === "<b>") at -= 3;
  return `${html.slice(0, at)}<span class="lab-rules-sentence">${escHtml(sentence)}</span> ${html.slice(at)}`;
}
/** The page-1 "Overall" cell: the acceptance criterion and, on a study saved with them, every laboratory rule (B26). */
const overallOf = (results: any, study: any): boolean => overallWithRules(!!results?.overallPass, study?._labRules ?? null);

/** The study PDF's running footer, for the Word copy's footer. */
export const STUDY_PDF_FOOTER_TEMPLATE = FOOTER_TEMPLATE;

export async function generatePDFBuffer(study: Study, results: any, cliaNumber?: string, preferredStandards?: AccreditationBody[] | null, licenseCtx?: Partial<LicenseContext> | null): Promise<Buffer> {
  if (!study || typeof study !== "object") {
    throw new Error("generatePDFBuffer: study must be a valid object, received " + typeof study);
  }
  const html = studyReportHtml(study, results, cliaNumber, preferredStandards);
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const stamped = applyLicenseToPuppeteer(html, FOOTER_TEMPLATE, licenseCtx);
    await setPdfContent(page, stamped.html);
    const pdfBuffer = await page.pdf({
      format: "Letter",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: stamped.footerTemplate,
      margin: { top: "14mm", right: "15mm", bottom: "20mm", left: "15mm" },
    });
    return stampPdfAuthor(pdfBuffer);
  } finally {
    await page.close();
  }
}

// ─── VERITASCAN PDF GENERATOR ────────────────────────────────────────────────

interface VeritaScanPDFItem {
  id: number;
  domain: string;
  question: string;
  tjc: string;
  cap: string;
  cfr: string;
  // Phase 3.5 (2026-05-01): aabb + cola added so the PDF data shape matches
  // ScanItem in client/src/lib/veritaScanData.ts. Per-row badges are still
  // rendered as TJC/CAP/CFR columns in the PDF table; aabb/cola pass-through
  // is wired now so a future PDF-side accreditor gating change has the data.
  aabb?: string;
  cola?: string;
  /** NYS PR 1: Wadsworth CLEP standard ID(s); printed only when clepColumn is set. */
  clep?: string;
  status: string;
  notes?: string;
  owner?: string;
  due_date?: string;
}

// parking-lot #55 phase 4: the lab's own custom scan items, rendered in their
// own section and scored separately (never in the standardized readiness %).
interface VeritaScanPDFCustomItem {
  domain: string | null;
  question: string;
  tjc?: string | null; cap?: string | null; cfr?: string | null; aabb?: string | null; cola?: string | null;
  status: string;
  owner?: string | null;
  due_date?: string | null;
  notes?: string | null;
}

interface VeritaScanPDFData {
  scanName: string;
  createdAt: string;
  updatedAt: string;
  items: VeritaScanPDFItem[];
  cliaNumber?: string;
  labName?: string;
  preferredStandards?: AccreditationBody[] | null;
  customItems?: VeritaScanPDFCustomItem[];
  /** NYS PR 1: a NYS-CLEP laboratory with CLEP references on file gets a CLEP column (shared/clepRefs.ts clepShownFor). */
  clepColumn?: boolean;
}

const SCAN_STATUS_COLORS: Record<string, { bg: string; fg: string }> = {
  "Compliant":        { bg: "#dcfce7", fg: "#166534" },
  "Needs Attention":  { bg: "#fef9c3", fg: "#854d0e" },
  "Immediate Action": { bg: "#fee2e2", fg: "#991b1b" },
  "N/A":              { bg: "#f1f5f9", fg: "#475569" },
  "Not Assessed":     { bg: "#f8fafc", fg: "#94a3b8" },
};

function scanStandardsBadgesHTML(preferredStandards?: AccreditationBody[] | null): string {
  // Phase 3 (2026-05-01): empty default = CLIA-only mode. Previously hardcoded
  // to ["CAP", "TJC"], which printed TJC/CAP framework badges on the VeritaScan
  // PDF cover for labs that selected CLIA only, AABB only, or COLA only.
  const standards = (preferredStandards && preferredStandards.length > 0)
    ? preferredStandards
    : [] as AccreditationBody[];
  const allBodies: AccreditationBody[] = [...standards, "CLSI", "CLIA"] as AccreditationBody[];
  const badges = allBodies.map(s =>
    `<span style="display:inline-block;margin:1px 4px 1px 0;font-size:6.5pt;font-weight:600;color:#01696F;background:#E8F4F4;border:1px solid #B0D8D8;border-radius:3px;padding:1px 5px;">${s}</span>`
  ).join("");
  return `<div style="font-size:7pt;color:#888;margin-top:3px;">Accreditation frameworks: ${badges}</div>`;
}

function buildVeritaScanExecutiveHTML(data: VeritaScanPDFData): string {
  const { scanName, createdAt, updatedAt, items } = data;
  const total = items.length;
  const compliant = items.filter(i => i.status === "Compliant").length;
  const needsAttention = items.filter(i => i.status === "Needs Attention").length;
  const immediateAction = items.filter(i => i.status === "Immediate Action").length;
  const na = items.filter(i => i.status === "N/A").length;
  const notAssessed = items.filter(i => i.status === "Not Assessed").length;
  const assessed = total - notAssessed;
  const pctComplete = total > 0 ? Math.round((assessed / total) * 100) : 0;
  const applicableItems = total - na;
  const complianceRate = applicableItems > 0 ? Math.round((compliant / applicableItems) * 100) : 0;

  // Group by domain
  const domainMap = new Map<string, VeritaScanPDFItem[]>();
  for (const item of items) {
    const arr = domainMap.get(item.domain) || [];
    arr.push(item);
    domainMap.set(item.domain, arr);
  }

  const domainSummaryRows = Array.from(domainMap.entries()).map(([domain, domItems]) => {
    const dTotal = domItems.length;
    const dCompliant = domItems.filter(i => i.status === "Compliant").length;
    const dNeeds = domItems.filter(i => i.status === "Needs Attention").length;
    const dImmediate = domItems.filter(i => i.status === "Immediate Action").length;
    const dNA = domItems.filter(i => i.status === "N/A").length;
    const dNotAssessed = domItems.filter(i => i.status === "Not Assessed").length;
    const dApplicable = dTotal - dNA;
    const dRate = dApplicable > 0 ? Math.round((dCompliant / dApplicable) * 100) : 100;
    const rateColor = dRate >= 90 ? PASS : dRate >= 70 ? "#d97706" : FAIL;
    return `<tr>
      <td style="font-weight:600">${domain}</td>
      <td class="text-center">${dTotal}</td>
      <td class="text-center" style="color:${PASS};font-weight:600">${dCompliant}</td>
      <td class="text-center" style="color:#d97706;font-weight:600">${dNeeds}</td>
      <td class="text-center" style="color:${FAIL};font-weight:600">${dImmediate}</td>
      <td class="text-center">${dNA}</td>
      <td class="text-center">${dNotAssessed}</td>
      <td class="text-center" style="color:${rateColor};font-weight:700">${dRate}%</td>
    </tr>`;
  }).join("");

  // Action items - only Needs Attention and Immediate Action
  const actionItems = items.filter(i => i.status === "Needs Attention" || i.status === "Immediate Action");
  const actionRows = actionItems.length > 0
    ? actionItems.map((item, idx) => {
        const sc = SCAN_STATUS_COLORS[item.status] || SCAN_STATUS_COLORS["Not Assessed"];
        return `<tr class="${idx % 2 === 1 ? "stripe" : ""}">
          <td>${item.id}</td>
          <td style="max-width:220px;word-wrap:break-word">${item.question}</td>
          <td><span style="background:${sc.bg};color:${sc.fg};padding:1px 6px;border-radius:3px;font-size:7pt;font-weight:600">${item.status}</span></td>
          <td>${item.owner || "-"}</td>
          <td>${item.due_date || "-"}</td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="5" class="text-center" style="color:${MUTED};padding:12px">No action items - all assessed items are compliant.</td></tr>`;

  const overallColor = complianceRate >= 90 ? PASS : complianceRate >= 70 ? "#d97706" : FAIL;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${CSS}
    .page-num::after { content: "Page " counter(page); }
    body { counter-reset: page; }
    .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 12px 0; }
    .kpi-card { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 10px; text-align: center; }
    .kpi-value { font-size: 20pt; font-weight: 700; line-height: 1.2; }
    .kpi-label { font-size: 7pt; color: ${MUTED}; text-transform: uppercase; letter-spacing: 0.04em; margin-top: 2px; }
  </style></head><body>
    <div class="report-header">
      <div>
        <div class="logo">VeritaScan\u00AE</div>
        <div class="logo-sub">by Veritas Lab Services - veritaslabservices.com</div>
        ${data.labName ? `<div style="font-size:8.5pt;font-weight:600;color:#28251D;margin-top:1px;">${data.labName}</div>` : ""}
        <div style="font-size:8pt;color:${data.cliaNumber ? '#555' : '#999'};margin-top:2px;">CLIA: ${data.cliaNumber || 'Not on file - enter your CLIA number in account settings'}</div>
        ${scanStandardsBadgesHTML(data.preferredStandards)}
      </div>
      <div class="header-right">Generated ${today()}</div>
    </div>
    <div class="report-title">Executive Summary Report</div>
    <div class="report-title-sub">${scanName} · Created ${new Date(createdAt).toLocaleDateString("en-US")} · Last Updated ${new Date(updatedAt).toLocaleDateString("en-US")}</div>
    <hr class="divider">

    <!-- KPI cards -->
    <div class="kpi-grid">
      <div class="kpi-card"><div class="kpi-value" style="color:${overallColor}">${complianceRate}%</div><div class="kpi-label">Compliance Rate</div></div>
      <div class="kpi-card"><div class="kpi-value">${pctComplete}%</div><div class="kpi-label">Assessment Complete</div></div>
      <div class="kpi-card"><div class="kpi-value" style="color:#d97706">${needsAttention}</div><div class="kpi-label">Needs Attention</div></div>
      <div class="kpi-card"><div class="kpi-value" style="color:${FAIL}">${immediateAction}</div><div class="kpi-label">Immediate Action</div></div>
    </div>

    <!-- Domain summary -->
    <div class="section-label">Compliance by Domain</div>
    <table>
      <thead><tr><th>Domain</th><th class="text-center">Items</th><th class="text-center">Compliant</th><th class="text-center">Needs Attn</th><th class="text-center">Immediate</th><th class="text-center">N/A</th><th class="text-center">Unassessed</th><th class="text-center">Rate</th></tr></thead>
      <tbody>${domainSummaryRows}</tbody>
    </table>

    <hr class="divider">

    <!-- Action items -->
    <div class="section-label">Action Items Requiring Follow-Up</div>
    <table>
      <thead><tr><th>#</th><th>Compliance Question</th><th>Status</th><th>Owner</th><th>Due Date</th></tr></thead>
      <tbody>${actionRows}</tbody>
    </table>

    <div style="margin-top:14px;font-size:7.5pt;color:${MUTED};font-style:italic;line-height:1.5;">This report is for internal use only. It is designed to assist the laboratory in identifying compliance gaps before an inspection. It does not constitute an accreditation submission or regulatory filing.</div>
  </body></html>`;
}

function buildVeritaScanFullHTML(data: VeritaScanPDFData): string {
  const { scanName, createdAt, updatedAt, items } = data;
  const total = items.length;
  const notAssessed = items.filter(i => i.status === "Not Assessed").length;
  const na = items.filter(i => i.status === "N/A").length;
  const compliant = items.filter(i => i.status === "Compliant").length;
  const applicableItems = total - na;
  const complianceRate = applicableItems > 0 ? Math.round((compliant / applicableItems) * 100) : 0;
  const overallColor = complianceRate >= 90 ? PASS : complianceRate >= 70 ? "#d97706" : FAIL;

  // Group by domain
  const domainMap = new Map<string, VeritaScanPDFItem[]>();
  for (const item of items) {
    const arr = domainMap.get(item.domain) || [];
    arr.push(item);
    domainMap.set(item.domain, arr);
  }

  // Domain summary rows for page 1 compact table
  const domainSummaryRows = Array.from(domainMap.entries()).map(([domain, domItems]) => {
    const dTotal = domItems.length;
    const dCompliant = domItems.filter(i => i.status === "Compliant").length;
    const dNA = domItems.filter(i => i.status === "N/A").length;
    const dApplicable = dTotal - dNA;
    const dRate = dApplicable > 0 ? Math.round((dCompliant / dApplicable) * 100) : 100;
    const rateColor = dRate >= 90 ? PASS : dRate >= 70 ? "#d97706" : FAIL;
    return `<tr><td style="font-weight:600;font-size:7.5pt">${domain}</td><td class="text-center" style="font-size:7.5pt;color:${rateColor};font-weight:700">${dRate}%</td></tr>`;
  }).join("");

  // Phase 3.6 (2026-05-03): dynamic accreditor columns. Column order is
  // # / Question / CFR / <accreditor(s) by lab selection> / Status / Owner / Due / Notes.
  // CFR is always rendered (every CLIA lab is bound by it). Accreditor columns
  // (TJC, CAP, AABB, COLA) render only when the lab's accreditation_choice
  // includes that body. CLIA-only labs see CFR alone.
  const selectedAccreditors: Array<{ key: "tjc" | "cap" | "aabb" | "cola" | "clep"; label: "TJC" | "CAP" | "AABB" | "COLA" | "CLEP" }> = [];
  const ps = data.preferredStandards || [];
  if (ps.includes("TJC" as AccreditationBody)) selectedAccreditors.push({ key: "tjc", label: "TJC" });
  if (ps.includes("CAP" as AccreditationBody)) selectedAccreditors.push({ key: "cap", label: "CAP" });
  if (ps.includes("AABB" as AccreditationBody)) selectedAccreditors.push({ key: "aabb", label: "AABB" });
  if (ps.includes("COLA" as AccreditationBody)) selectedAccreditors.push({ key: "cola", label: "COLA" });
  // NYS PR 1: the laboratory's NYS jurisdiction adds a CLEP column; the note under the header says it is pending review.
  if (data.clepColumn) selectedAccreditors.push({ key: "clep", label: "CLEP" });

  // Domain detail sections - natural flow, no forced page breaks
  let domainSections = "";
  for (const [domain, domItems] of Array.from(domainMap.entries())) {
    const rows = domItems.map((item, idx) => {
      const sc = SCAN_STATUS_COLORS[item.status] || SCAN_STATUS_COLORS["Not Assessed"];
      const accreditorCells = selectedAccreditors.map((a) => {
        // Built-in items: the COLA criteria and AABB standards are checked (BUG-191, 2026-12-03); blank prints "-".
        const v = displayRef(a.label, (item as any)[a.key] as string | undefined, SCAN_ITEM_REFS);
        const display = v && v !== "N/A" ? v : "-";
        return `<td style="font-size:6.5pt">${display}</td>`;
      }).join("");
      return `<tr class="${idx % 2 === 1 ? "stripe" : ""}" style="page-break-inside:avoid">
        <td>${item.id}</td>
        <td style="max-width:200px;word-wrap:break-word;font-size:7pt">${item.question}</td>
        <td style="font-size:6.5pt">${item.cfr || "-"}</td>
        ${accreditorCells}
        <td><span style="background:${sc.bg};color:${sc.fg};padding:1px 5px;border-radius:3px;font-size:6.5pt;font-weight:600;white-space:nowrap">${item.status}</span></td>
        <td style="font-size:7pt">${item.owner || ""}</td>
        <td style="font-size:7pt">${item.due_date || ""}</td>
        <td style="font-size:6.5pt;max-width:100px;word-wrap:break-word">${item.notes || ""}</td>
      </tr>`;
    }).join("");

    const accreditorHeaders = selectedAccreditors.map((a) => `<th>${a.label}</th>`).join("");
    domainSections += `
      <div style="border-top:2px solid #B0D8D8;margin-top:14px;padding-top:6px;page-break-after:avoid">
        <div class="section-label" style="font-size:10pt;margin:0 0 6px;color:${TEAL};page-break-after:avoid">${domain}</div>
      </div>
      <table>
        <thead><tr><th>#</th><th>Compliance Question</th><th>CFR</th>${accreditorHeaders}<th>Status</th><th>Owner</th><th>Due</th><th>Notes</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  }

  // #55 phase 4: the lab's custom questions in their OWN section with their own
  // tally. Never folded into complianceRate above (that is over the master set).
  const customItems = data.customItems || [];
  let customSection = "";
  if (customItems.length > 0) {
    const cApplicable = customItems.filter((i) => i.status !== "N/A").length;
    const cCompliant = customItems.filter((i) => i.status === "Compliant").length;
    const cRate = cApplicable > 0 ? Math.round((cCompliant / cApplicable) * 100) : null;
    const cAccHeaders = selectedAccreditors.map((a) => `<th>${a.label}</th>`).join("");
    const cRows = customItems.map((item, idx) => {
      const sc = SCAN_STATUS_COLORS[item.status] || SCAN_STATUS_COLORS["Not Assessed"];
      const accCells = selectedAccreditors.map((a) => {
        const v = (item as any)[a.key] as string | undefined; // the lab's own custom question: printed as the lab typed it
        const display = v && v !== "N/A" ? v : "-";
        return `<td style="font-size:6.5pt">${display}</td>`;
      }).join("");
      return `<tr class="${idx % 2 === 1 ? "stripe" : ""}" style="page-break-inside:avoid">
        <td style="max-width:220px;word-wrap:break-word;font-size:7pt">${item.question}</td>
        <td style="font-size:6.5pt">${item.domain || "-"}</td>
        <td style="font-size:6.5pt">${item.cfr || "-"}</td>
        ${accCells}
        <td><span style="background:${sc.bg};color:${sc.fg};padding:1px 5px;border-radius:3px;font-size:6.5pt;font-weight:600;white-space:nowrap">${item.status}</span></td>
        <td style="font-size:7pt">${item.owner || ""}</td>
        <td style="font-size:7pt">${item.due_date || ""}</td>
        <td style="font-size:6.5pt;max-width:100px;word-wrap:break-word">${item.notes || ""}</td>
      </tr>`;
    }).join("");
    customSection = `
      <div style="page-break-before:always"></div>
      <div style="border-top:2px solid #B0D8D8;margin-top:14px;padding-top:6px;page-break-after:avoid">
        <div class="section-label" style="font-size:10pt;margin:0 0 2px;color:${TEAL};page-break-after:avoid">Custom / site-specific questions</div>
        <div style="font-size:7pt;color:${MUTED};margin-bottom:6px">${customItems.length} question${customItems.length !== 1 ? "s" : ""}${cRate !== null ? ` &middot; ${cRate}% compliant` : ""} &middot; Not included in the standardized readiness score above.</div>
      </div>
      <table>
        <thead><tr><th>Compliance Question</th><th>Domain</th><th>CFR</th>${cAccHeaders}<th>Status</th><th>Owner</th><th>Due</th><th>Notes</th></tr></thead>
        <tbody>${cRows}</tbody>
      </table>`;
  }

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${CSS}
    .page-num::after { content: "Page " counter(page); }
    body { counter-reset: page; }
  </style></head><body>
    <div class="report-header">
      <div>
        <div class="logo">VeritaScan\u00AE</div>
        <div class="logo-sub">by Veritas Lab Services - veritaslabservices.com</div>
        ${data.labName ? `<div style="font-size:8.5pt;font-weight:600;color:#28251D;margin-top:1px;">${data.labName}</div>` : ""}
        <div style="font-size:8pt;color:${data.cliaNumber ? '#555' : '#999'};margin-top:2px;">CLIA: ${data.cliaNumber || 'Not on file - enter your CLIA number in account settings'}</div>
        ${scanStandardsBadgesHTML(data.preferredStandards)}
        ${data.clepColumn ? `<div data-clep-note="1" style="font-size:7pt;color:#555;margin-top:3px;">Jurisdiction: New York State (NYS DOH / CLEP). The CLEP column names the Wadsworth Center CLEP standard(s) for each item${CLEP_REFS_SIGNED_OFF ? "." : `, ${CLEP_PENDING} by Veritas Lab Services and subject to change.`}</div>` : ""}
      </div>
      <div class="header-right">Generated ${today()}</div>
    </div>
    <div class="report-title">Full Compliance Report</div>
    <div class="report-title-sub">${scanName} · Created ${new Date(createdAt).toLocaleDateString("en-US")} · Last Updated ${new Date(updatedAt).toLocaleDateString("en-US")}</div>
    <hr class="divider">

    <!-- Overall compliance summary -->
    <div style="display:flex;gap:18px;align-items:flex-start;margin:6px 0 8px;">
      <div style="flex:0 0 auto;text-align:center;padding:6px 16px;border:1px solid #e2e8f0;border-radius:6px;background:#f8fafc;">
        <div style="font-size:20pt;font-weight:700;color:${overallColor};line-height:1.2">${complianceRate}%</div>
        <div style="font-size:7pt;color:${MUTED};text-transform:uppercase;letter-spacing:0.04em">Overall</div>
      </div>
      <div style="flex:1;">
        <div style="font-size:7.5pt;color:${MUTED};margin-bottom:3px;">${total} total items, ${compliant} compliant, ${na} N/A, ${notAssessed} unassessed</div>
        <table style="font-size:7.5pt;">
          <thead><tr><th style="text-align:left;padding:2px 10px 2px 4px">Domain</th><th class="text-center" style="padding:2px 4px">Score</th></tr></thead>
          <tbody>${domainSummaryRows}</tbody>
        </table>
      </div>
    </div>

    <div style="margin-top:14px;font-size:7.5pt;color:${MUTED};font-style:italic;line-height:1.5;">This report is for internal use only. It is designed to assist the laboratory in identifying compliance gaps before an inspection. It does not constitute an accreditation submission or regulatory filing.</div>
    ${unverifiedRefNote(selectedAccreditors.map((a) => a.label), SCAN_ITEM_REFS) ? `<div style="margin-top:4px;font-size:7.5pt;color:${MUTED};font-style:italic;line-height:1.5;">${unverifiedRefNote(selectedAccreditors.map((a) => a.label), SCAN_ITEM_REFS)}</div>` : ""}

    <!-- Page 2+: domain detail sections, natural flow -->
    <div style="page-break-before:always"></div>
    ${domainSections}
    ${customSection}
  </body></html>`;
}

const VERITASCAN_FOOTER_TEMPLATE = `
<div style="width:100%;padding:0 15mm;box-sizing:border-box;font-family:Helvetica,Arial,sans-serif">
  <div style="border-top:1px solid #d2d7dc;padding-top:3px">
    <div style="font-size:6px;color:#a0a0a0;line-height:1.4">VeritaScan\u00AE is a compliance assessment tool for qualified laboratory professionals. Results require review by laboratory leadership and do not constitute legal or regulatory advice.</div>
    <div style="display:flex;justify-content:space-between;font-size:7px;color:#646e78;margin-top:2px">
      <span>VeritaAssure\u00AE | VeritaScan\u00AE | Confidential - For Internal Lab Use Only</span>
      <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
    </div>
  </div>
</div>`;

export async function generateVeritaScanPDF(data: VeritaScanPDFData, type: "executive" | "full", licenseCtx?: Partial<LicenseContext> | null): Promise<Buffer> {
  const html = type === "executive"
    ? buildVeritaScanExecutiveHTML(data)
    : buildVeritaScanFullHTML(data);

  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const stamped = applyLicenseToPuppeteer(html, VERITASCAN_FOOTER_TEMPLATE, licenseCtx);
    await setPdfContent(page, stamped.html);
    const pdfBuffer = await page.pdf({
      format: "Letter",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: stamped.footerTemplate,
      margin: { top: "14mm", right: "15mm", bottom: "20mm", left: "15mm" },
    });
    return stampPdfAuthor(pdfBuffer);
  } finally {
    await page.close();
  }
}

// ─── VeritaComp PDF ────────────────────────────────────────────────────

const CLIA_METHODS = [
  "1. Direct observations of routine patient test performance, including, as applicable, patient identification and preparation; specimen collection, handling, processing and testing",
  "2. Monitoring the recording and reporting of test results, including, as applicable, reporting critical results",
  "3. Review of intermediate test results or worksheets, quality control records, proficiency testing results, and preventive maintenance records",
  "4. Direct observation of performance of instrument maintenance function checks and calibration",
  "5. Assessment of test performance through testing previously analyzed specimens, internal blind testing samples or external proficiency testing samples",
  "6. Evaluation of problem-solving skills",
];

const WAIVED_METHODS = [
  "1. Performance of a test on a blind specimen",
  "2. Periodic observation of routine work by the supervisor or qualified designee",
  "3. Monitoring of each user's quality control performance",
  "4. Use of a written test specific to the test assessed",
];

interface CompetencyElementDocument {
  element_number: number;
  doc_type: string;
  title: string | null;
  url: string;
}

interface CompetencyPDFInput {
  assessment: any;
  items: any[];
  methodGroups: any[];
  checklistItems: any[];
  labName: string;
  quizResults?: any[];
  cliaNumber?: string;
  // PR C+ of the VeritaComp customer-blockers wave (2026-06-05). Per-element
  // URL-pointer documents linked via PR #558. Rendered as a subsection at
  // the end of each element's table in the PDF so a TJC surveyor reading
  // the printed competency PDF sees the citation chain inline, not just
  // in the survey bundle's Index workbook.
  elementDocuments?: CompetencyElementDocument[];
  // Wave G PR G1 (2026-06-06). When true, render the paper-completion
  // worksheet variant: PASS/FAIL verdict swapped for a "BLANK ASSESSMENT
  // TEMPLATE" header, employee + evaluator fill-line strings empty,
  // each element table contains one blank row per method group with
  // empty cells + an unchecked "[ ] Pass  [ ] Fail" placeholder column.
  // Lab director prints, hands to tech for paper completion, transcribes
  // back into VeritaComp using the normal New Assessment dialog.
  blank?: boolean;
  // NYS CLEP jurisdiction. When 'NYS-CLEP', the technical competency renders the
  // 8-element CLEP framework (the six CLIA elements plus Element 7 Safe Work
  // Practices and Element 8 Delegated Supervisory Functions, 10 NYCRR 58-1.2(d)
  // HR S8). CLIA labs (default) render the six-element framework unchanged.
  primaryRegime?: "CLIA" | "NYS-CLEP";
}

// Human-readable label for the doc_type enum from competency_element_documents.
// Kept in this file so the PDF generator does not need to import client code.
const COMP_DOC_TYPE_LABELS: Record<string, string> = {
  quiz_scan: "Quiz scan",
  observation_notes: "Observation notes",
  qc_record: "QC record",
  pt_report: "PT report",
  blind_sample_record: "Blind sample record",
  evidence_other: "Other evidence",
};

function esc(s: string | null | undefined): string {
  if (!s) return "";
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// PR C+ (2026-06-05): a competency record's linked documents, a surveyor-defensible citation chain. URL-pointer
// architecture only: the file is never embedded, only its URL printed. Nothing when there are none. A technical record
// prints it under each element; a waived or non-technical record, which has no elements, after its table (BUG-116).
function linkedDocsHTML(docs: CompetencyElementDocument[]): string {
  if (docs.length === 0) return "";
  let out = `<div style="margin-top:6px;">
          <div style="font-size:7.5pt;font-weight:600;color:#555;margin-bottom:3px;">Linked documents (${docs.length})</div>
          <table style="font-size:7.5pt;">
            <tr><th style="width:20%;">Type</th><th style="width:30%;">Title</th><th>URL</th></tr>`;
  for (const d of docs) {
    const typeLabel = COMP_DOC_TYPE_LABELS[d.doc_type] || d.doc_type;
    const titleText = d.title && d.title.trim() ? d.title.trim() : "(no title)";
    // Title truncated visually to 80 chars; word-break on the URL cell so a long SharePoint link wraps inside the
    // cell without overflowing the page width.
    const titleDisplay = titleText.length > 80 ? titleText.slice(0, 77) + "..." : titleText;
    out += `<tr>
            <td>${esc(typeLabel)}</td>
            <td title="${esc(titleText)}">${esc(titleDisplay)}</td>
            <td style="word-break:break-all;font-family:monospace;font-size:7pt;"><a href="${esc(d.url)}" style="color:#01696F;text-decoration:underline;">${esc(d.url)}</a></td>
          </tr>`;
  }
  return out + `</table></div>`;
}

// Prior approval (2026-07-06): an assessment item was actually scored if it
// carries a pass flag, a date, initials, or evidence. A competency signed on
// paper and entered as an overall determination has element rows that default
// passed=0 with none of these; deriving PASS/FAIL there would print a false
// per-element FAIL wall that contradicts the director's recorded verdict.
// Mirrors the client derivation in client/src/pages/VeritaCompAppPage.tsx.
function compItemWasScored(item: any): boolean {
  return !!(item.passed || item.date_met || item.employee_initials || item.supervisor_initials || (item.evidence && String(item.evidence).trim()));
}

// Per-item verdict cell for the element detail tables. Scored items show
// Pass/Fail as before; an item that was never individually scored shows
// "Not recorded" so the detail pages stay consistent with the page-1 summary
// for a paper/historical record. iconCheck/iconCross are hoisted functions.
// Michael Q179 = 1: on a row nobody has signed, no Pass means Needs review, not Fail. A signed row keeps its result.
function compItemVerdictCell(item: any, assessment: any): string {
  if (!compItemWasScored(item)) {
    return `<td style="color:#888;font-style:italic;">Not recorded</td>`;
  }
  if (!item.passed && assessment?.locked !== 1 && item.signoff_id == null) {
    return `<td style="color:#964219;font-weight:600;">Needs review</td>`;
  }
  const cls = item.passed ? "pass-badge" : "fail-badge";
  const label = item.passed ? iconCheck() + " Pass" : iconCross() + " Fail";
  return `<td class="${cls}">${label}</td>`;
}

export function buildCompetencyHTML(input: CompetencyPDFInput): string {
  const { assessment, items, methodGroups, checklistItems, labName, quizResults } = input;
  const elementDocuments: CompetencyElementDocument[] = input.elementDocuments || [];
  const dateStr = assessment.assessment_date || labToday();
  // The program's type decides what this record is (every record route sends program_type; the blank worksheet has only competency_type). An older Bulk
  // Import or Cohort row holds 'technical' whatever its program was, and printed as a Technical Competency Assessment.
  const recordType = assessment.program_type ?? assessment.competency_type;
  const isTechnical = recordType === "technical";
  const isWaived = recordType === "waived";
  const isNonTech = recordType === "nontechnical";
  // New-hire evaluation (2026-10-16, Sampson REQ-076): a non-technical program marked record_kind 'evaluation'. Every
  // title, label and sign-off line on it says Evaluation, never Competency.
  const isEvaluation = isNonTech && assessment.program_record_kind === "evaluation";

  const typeLabel = isEvaluation ? "New-Hire Evaluation" : isTechnical ? "Technical Competency Assessment" : isWaived ? "Waived Testing Competency Assessment" : "Non-Technical Competency Assessment";
  // Wave F PR F1 (2026-06-06) cites §493.1235 (the competency-assessment policy
  // standard) in the header. BUG-029 (2026-10-11): §493.1235 is a single sentence
  // with no paragraphs (eCFR 2026-10-01); the six elements on pages 2+ are listed
  // at §493.1451(b)(8)(i)-(vi) (technical supervisor, high complexity) and
  // §493.1413(b)(8)(i)-(vi) (technical consultant, moderate), so each element
  // cites those. TJC HR.01.06.01 EP 18 (observer qualification) is retained.
  const standardRef = isTechnical ? "HR.01.06.01 EP 18 &middot; 42 CFR &sect;493.1235" : isWaived ? "WT.03.01.01 EP 5 &middot; 42 CFR &sect;493.15" : "HR.01.06.01 EP 5/6";

  const passColor = assessment.status === "pass" ? "#437A22" : assessment.status === "fail" ? "#A12C7B" : "#d97706";
  const passLabel = isEvaluation
    ? (assessment.status === "pass" ? "SATISFACTORY" : assessment.status === "fail" ? "UNSATISFACTORY" : "IMPROVEMENT PLAN REQUIRED")
    : (assessment.status === "pass" ? "PASS" : assessment.status === "fail" ? "FAIL" : "REMEDIATION REQUIRED");
  // An evaluation's Type row names the 30, 60 or 90-day evaluation and its due date from the hire date.
  const evalDue = isEvaluation ? evaluationDueDate(assessment.employee_hire_date, assessment.assessment_type) : null;
  const typeRowLabel = isEvaluation
    ? (input.blank ? "30-Day / 60-Day / 90-Day Evaluation" : `${assessmentTypeLabel(assessment.assessment_type)} Evaluation${evalDue ? ` (due ${evalDue})` : ""}`)
    : assessmentTypeLabel(assessment.assessment_type || "initial");

  let html = `<!DOCTYPE html><html><head><meta charset="utf-8">
<style>
  @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap');
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family: 'Inter', 'Segoe UI', Roboto, sans-serif; font-size: 9pt; color: #1a1a1a; line-height: 1.5; }
  .header { background: #01696F; color: white; padding: 18px 24px; }
  .header h1 { font-size: 15pt; font-weight: 700; margin-bottom: 2px; }
  .header .sub { font-size: 9.5pt; opacity: 0.9; font-weight: 500; }
  .header .divider { height: 1px; background: rgba(255,255,255,0.3); margin: 8px 0 4px 0; }
  .info-2col { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 24px; margin: 14px 24px; }
  .info-2col .col { }
  .info-2col .row { display: flex; gap: 6px; font-size: 8.5pt; margin-bottom: 3px; }
  .info-2col .row .lbl { color: #888; min-width: 90px; font-size: 7.5pt; }
  .info-2col .row .val { font-weight: 600; }
  .evaluator-block { margin: 10px 24px; padding: 8px 12px; border: 1px solid #e0e4e8; border-radius: 4px; background: #f8fafb; }
  .evaluator-block .note { font-size: 7pt; font-style: italic; color: #666; margin-top: 4px; }
  .verdict-box { margin: 12px 24px; padding: 10px 16px; border-radius: 6px; text-align: center; }
  .verdict-box .label { font-size: 8pt; color: #666; margin-bottom: 2px; }
  .verdict-box .verdict { font-size: 16pt; font-weight: 800; letter-spacing: 1.5px; }
  .ack-box { margin: 12px 24px; border: 1.5px solid #01696F; border-radius: 6px; padding: 12px 16px; background: #f0fdfa; }
  .ack-box .title { font-size: 9pt; font-weight: 700; color: #01696F; margin-bottom: 6px; }
  .ack-box .text { font-size: 7.5pt; line-height: 1.5; margin-bottom: 8px; }
  .ack-box ul { font-size: 7.5pt; margin-left: 14px; margin-bottom: 8px; }
  .sig-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .sig-line { border-bottom: 1px solid #999; padding-bottom: 2px; min-height: 18px; font-size: 8pt; }
  .sig-label { font-size: 6.5pt; color: #888; margin-top: 1px; }
  .section { padding: 12px 24px; }
  .section-header { background: #01696F; color: white; padding: 6px 12px; font-size: 9pt; font-weight: 700; margin-bottom: 8px; border-radius: 3px; }
  .section-note { font-size: 7.5pt; font-style: italic; color: #555; margin-bottom: 8px; line-height: 1.4; }
  table { width: 100%; border-collapse: collapse; font-size: 8pt; }
  th { background: #01696F; color: white; padding: 5px 6px; text-align: left; font-size: 7pt; font-weight: 600; }
  td { border: 0.5px solid #ddd; padding: 4px 6px; vertical-align: top; }
  tr:nth-child(even) td { background: #F5F5F5; }
  .pass-badge { color: #437A22; font-weight: 700; }
  .fail-badge { color: #A12C7B; font-weight: 700; }
  .remediation-box { background: #fef3c7; border: 1px solid #f59e0b; border-radius: 4px; padding: 10px 14px; margin: 8px 24px; font-size: 8.5pt; }
  .page-break { page-break-before: always; }
  .quiz-correct { background: #dcfce7; }
  .quiz-incorrect { background: #fee2e2; }
  .quiz-banner { text-align: center; padding: 6px; border-radius: 4px; font-weight: 700; font-size: 9pt; margin-top: 8px; }
</style></head><body>`;

  // ─── PAGE 1 ───

  // Header
  html += `<div class="header">
    <h1>VeritaAssure\u00AE</h1>
    <div class="sub">${typeLabel}</div>
    ${labName ? `<div style="font-size:9.5pt;font-weight:600;color:rgba(255,255,255,0.95);margin-top:2px;">${esc(labName)}</div>` : ""}
    <div style="font-size:9pt;color:rgba(255,255,255,0.8);margin-top:2px;">CLIA: ${input.cliaNumber || 'Not on file - enter your CLIA number in account settings'}</div>
    <div class="divider"></div>
  </div>`;

  // Two-column info block
  html += `<div class="info-2col">
    <div class="col">
      <div class="row"><span class="lbl">Laboratory:</span><span class="val">${esc(labName)}</span></div>
      <div class="row"><span class="lbl">Program:</span><span class="val">${esc(assessment.program_name)}</span></div>
      <div class="row"><span class="lbl">Department:</span><span class="val">${esc(assessment.department)}</span></div>
    </div>
    <div class="col">
      <div class="row"><span class="lbl">Employee:</span><span class="val">${esc(assessment.employee_name)}</span></div>
      <div class="row"><span class="lbl">Date of Hire:</span><span class="val">${esc(assessment.employee_hire_date) || "-"}</span></div>
      <div class="row"><span class="lbl">Type:</span><span class="val">${esc(typeRowLabel)}</span></div>
      <div class="row"><span class="lbl">Date:</span><span class="val">${dateStr}</span></div>
    </div>
  </div>`;

  // Evaluator block
  html += `<div class="evaluator-block">
    <div style="display:flex;gap:24px;font-size:8.5pt;">
      <div><span style="color:#888;font-size:7pt;">Evaluator:</span> <strong>${esc(assessment.evaluator_name) || "-"}</strong></div>
      <div><span style="color:#888;font-size:7pt;">Title:</span> <strong>${esc(assessment.evaluator_title) || "-"}</strong></div>
      <div><span style="color:#888;font-size:7pt;">Initials:</span> <strong>${esc(assessment.evaluator_initials) || "-"}</strong></div>
    </div>
    ${isEvaluation ? "" : `<div class="note">Evaluator must be Lab Director or designee, Technical Consultant (moderate complexity), or Technical Supervisor (high complexity) as appropriate for this employee's testing category.</div>`}
  </div>`;

  // #91: an employee competency record can carry waived test systems (two of four
  // methods, rows with waived_method_number) beside element rows. A record with only
  // waived rows prints the waived summary instead of six empty elements.
  const empWaivedRows = input.blank ? [] : (items || []).filter((i: any) => i.waived_method_number != null);
  const empWaivedOnly = isTechnical && empWaivedRows.length > 0 && empWaivedRows.length === items.length;
  const empWaivedByInst = new Map<string, any[]>();
  for (const r of empWaivedRows) { const k = String(r.waived_instrument || r.method_group_name || ""); if (!empWaivedByInst.has(k)) empWaivedByInst.set(k, []); empWaivedByInst.get(k)!.push(r); }

  // ─── Assessment Summary Table (compact, page 1) ───
  if (isTechnical && !empWaivedOnly) {
    const summaryElements = [
      { num: 1, name: "Direct Observation of Routine Patient Test Performance" },
      { num: 2, name: "Monitoring, Recording and Reporting of Test Results" },
      { num: 3, name: "QC Performance" },
      { num: 4, name: "Direct Observation of Instrument Maintenance" },
      { num: 5, name: "Blind / PT Sample Performance" },
      { num: 6, name: "Problem-Solving Assessment (Quiz)" },
    ];
    // NYS CLEP labs assess 8 elements (adds Safe Work Practices + Delegated
    // Supervisory Functions per 10 NYCRR 58-1.2(d), HR S8). CLIA labs stay at 6.
    if (input.primaryRegime === "NYS-CLEP") {
      summaryElements.push(
        { num: 7, name: "Direct Observation of Safe Work Practices (NYS CLEP)" },
        { num: 8, name: "Assessment of Delegated Supervisory Functions (NYS CLEP)" },
      );
    }
    const summaryRows = summaryElements.map(el => {
      const elItems = items.filter((i: any) => (i.element_number || i.method_number) === el.num);
      const naKey = `el${el.num}_na` as string;
      const naJustKey = `el${el.num}_na_justification` as string;
      const isNa = elItems.length > 0 && elItems.every((i: any) => i[naKey]);
      // Only score elements that were actually assessed; unscored elements
      // mirror the overall recorded verdict instead of printing a FAIL wall.
      const scoredItems = elItems.filter((i: any) => compItemWasScored(i));
      // Michael Q179 = 1: an unsigned row with data and no Pass reads Needs review, whatever the record's overall status says.
      const unmarked = !input.blank && assessment.locked !== 1
        && elItems.some((i: any) => i.signoff_id == null && !i[naKey] && !i.passed && (elementHasData(i, el.num) || compItemWasScored(i)));
      const statusLabel = isNa
        ? "N/A"
        : elItems.length === 0
          ? "N/A"
          : unmarked
            ? "NEEDS REVIEW"
            : scoredItems.length === 0
              ? (assessment.status === "pass" ? "PASS" : assessment.status === "fail" ? "FAIL" : "N/A")
              : (scoredItems.every((i: any) => i.passed) ? "PASS" : "FAIL");
      const statusColor = statusLabel === "PASS" ? "#437A22" : statusLabel === "FAIL" ? "#A12C7B" : statusLabel === "NEEDS REVIEW" ? "#964219" : "#888";
      const justification = isNa ? elItems.map((i: any) => i[naJustKey]).filter(Boolean).join("; ") : "";
      return `<tr>
        <td style="text-align:center;width:5%;font-weight:600;">${el.num}</td>
        <td style="width:80%;">${el.name}${justification ? `<br><span style="font-size:7pt;color:#666;font-style:italic;">N/A Justification: ${esc(justification)}</span>` : ""}</td>
        <td style="text-align:center;width:15%;font-weight:700;color:${statusColor}">${statusLabel}</td>
      </tr>`;
    }).join("");

    html += `<div style="margin:10px 24px;">
      <table style="width:100%;border-collapse:collapse;font-size:9pt;">
        <tr style="background:#01696F;color:white;">
          <th style="padding:4px 6px;text-align:center;font-size:7.5pt;font-weight:600;width:5%;">#</th>
          <th style="padding:4px 6px;text-align:left;font-size:7.5pt;font-weight:600;width:80%;">Element</th>
          <th style="padding:4px 6px;text-align:center;font-size:7.5pt;font-weight:600;width:15%;">Status</th>
        </tr>
        ${summaryRows}
      </table>
    </div>`;
  }
  if (isTechnical && empWaivedRows.length > 0) {
    const wRows = Array.from(empWaivedByInst.entries()).map(([inst, rs]) => {
      const passedNames = rs.filter((r: any) => r.passed && String(r.waived_date || "").trim()).map((r: any) => WAIVED_METHODS[Number(r.waived_method_number) - 1] || `Method ${r.waived_method_number}`);
      const ok = new Set(passedNames).size >= 2;
      return `<tr>
        <td style="width:85%;"><b>${esc(inst)}</b>: ${new Set(passedNames).size} of 2 required methods passed${passedNames.length ? ` (${esc(passedNames.join("; "))})` : ""}</td>
        <td style="text-align:center;width:15%;font-weight:700;color:${ok ? "#437A22" : "#964219"}">${ok ? "PASS" : "IN PROGRESS"}</td>
      </tr>`;
    }).join("");
    html += `<div style="margin:10px 24px;">
      <table style="width:100%;border-collapse:collapse;font-size:9pt;">
        <tr style="background:#01696F;color:white;">
          <th style="padding:4px 6px;text-align:left;font-size:7.5pt;font-weight:600;width:85%;">Waived test system (2 of 4 methods)</th>
          <th style="padding:4px 6px;text-align:center;font-size:7.5pt;font-weight:600;width:15%;">Status</th>
        </tr>
        ${wRows}
      </table>
    </div>`;
  }

  // PASS/FAIL/REMEDIATION box. Wave G PR G1: in blank mode the verdict
  // doesn't exist yet (the tech hasn't been assessed) — render a paper-
  // worksheet header instead.
  if (input.blank) {
    html += `<div class="verdict-box" style="background:#f3f4f6;border:1px dashed #888;">
      <div class="label">Worksheet</div>
      <div class="verdict" style="color:#444;letter-spacing:1px;">BLANK ASSESSMENT TEMPLATE</div>
      <div style="font-size:7.5pt;color:#555;margin-top:4px;">Print, complete on paper, then transcribe into VeritaComp.</div>
    </div>`;
  } else {
    const verdictBg = assessment.status === "pass" ? "#dcfce7" : assessment.status === "fail" ? "#fce7f3" : "#fef3c7";
    html += `<div class="verdict-box" style="background:${verdictBg}">
      <div class="label">Overall Determination</div>
      <div class="verdict" style="color:${passColor}">${passLabel}</div>
    </div>`;
  }

  // Remediation box
  if (assessment.status === "remediation" || assessment.status === "fail") {
    html += `<div class="remediation-box">
      <strong>Remediation Required:</strong> This employee requires additional training and may not perform patient testing unsupervised until remediation is complete.
      ${assessment.remediation_plan ? "<br><strong>Action Plan:</strong> " + esc(assessment.remediation_plan) : ""}
    </div>`;
  }

  // Employee Acknowledgement box with TJC language (on page 1 - non-negotiable)
  //
  // PR B of the VeritaComp customer-blockers wave (2026-06-05, item #3 path A,
  // wet-signature workflow). The previous layout printed the employee's name
  // ON the signature line, which left nowhere for the employee to physically
  // sign. The customer asked "how does the employee sign?" because the
  // workflow had no terminal artifact they could sign with a pen. This change
  // separates the signature line (now blank, ~24px tall) from the printed
  // name (below the line) and the date (blank line below the name), so the
  // supervisor prints the PDF, hands it to the employee, the employee wet-
  // signs, and the lab scans the signed page back in via VeritaScan as the
  // evidence document. Same shape on the supervisor side.
  //
  // The supervisor's "Sign & Complete" button (PR #553) still electronically
  // stamps completion_date and locks the assessment record; this PDF region
  // is the paper-trail companion. The auto-stamped assessment date stays in
  // the assessment header up top so the assessment_date is still surveyor-
  // visible without the employee having to fill it in.
  const employeePrintLine = `${esc(assessment.employee_name) || ""}${assessment.employee_lis_initials ? " (" + esc(assessment.employee_lis_initials) + ")" : ""}`;
  const supervisorPrintLine = `${esc(assessment.evaluator_name) || ""}${assessment.evaluator_initials ? " (" + esc(assessment.evaluator_initials) + ")" : ""}`;
  html += `<div class="ack-box">
    <div class="title">Employee Acknowledgement</div>
    ${isEvaluation ? `<div class="text">By signing below, the employee acknowledges that this evaluation has been reviewed with them.</div>` : `<div class="text">Prior to performing laboratory duties, the following are completed:</div>
    <ul>
      <li>The laboratory director or designee documents that staff have completed orientation and have demonstrated competence in performing their required duties.</li>
      <li>The staff member affirms, in writing, that they can perform the duties for which orientation was provided.</li>
    </ul>
    <div class="text" style="margin-top:6px;">By signing below, the employee acknowledges that this competency assessment has been reviewed with them and that they understand the duties for which they have been assessed competent.</div>`}
    <div class="sig-grid" style="margin-top:10px;">
      <div>
        <div class="sig-line" style="min-height:24px;border-bottom:1px solid #1a1a1a;"></div>
        <div class="sig-label" style="margin-top:2px;">Employee Signature</div>
        <div style="font-size:7.5pt;margin-top:6px;">Print: <strong>${employeePrintLine || "______________________"}</strong></div>
        <div style="font-size:7.5pt;margin-top:4px;display:flex;align-items:baseline;gap:6px;">Date: <span style="flex:1;border-bottom:1px solid #1a1a1a;min-height:12px;">&nbsp;</span></div>
      </div>
      <div>
        <div class="sig-line" style="min-height:24px;border-bottom:1px solid #1a1a1a;"></div>
        <div class="sig-label" style="margin-top:2px;">Supervisor Signature</div>
        <div style="font-size:7.5pt;margin-top:6px;">Print: <strong>${supervisorPrintLine || "______________________"}</strong></div>
        <div style="font-size:7.5pt;margin-top:4px;display:flex;align-items:baseline;gap:6px;">Date: <span style="flex:1;border-bottom:1px solid #1a1a1a;min-height:12px;">&nbsp;</span></div>
      </div>
    </div>
  </div>`;

  // Prior approval (2026-07-06). When a competency was signed on paper on an
  // earlier date and entered into VeritaComp later, print the historical paper
  // date, the in-system entry date, and the written documentation, so the
  // record is surveyor-defensible about why the entry post-dates the signature.
  // Rendered AFTER the acknowledgement block so it never displaces the
  // signature off page 1 (PDF requirement: signature stays on page 1).
  if (!input.blank && assessment.signed_on_paper_date) {
    const enteredDate = assessment.completion_date ? String(assessment.completion_date).slice(0, 10) : "";
    html += `<div style="margin:8px 24px 0 24px;padding:8px 12px;border:1px solid #e0e4e8;border-left:3px solid #01696F;border-radius:4px;background:#f8fafb;font-size:8pt;">
      <div style="font-weight:700;color:#01696F;margin-bottom:2px;">Prior Approval</div>
      <div>Signed on paper: <strong>${esc(assessment.signed_on_paper_date)}</strong>${enteredDate ? `. Entered in VeritaAssure®: <strong>${enteredDate}</strong>` : ""}.</div>
      ${assessment.prior_approval_note ? `<div style="margin-top:3px;">Documentation: ${esc(assessment.prior_approval_note)}</div>` : ""}
    </div>`;
  }

  // ─── PAGES 2+ ───

  if (isTechnical) {
    // Each element gets its own section. `citation` overrides the default anchor
    // (42 CFR §493.1451(b)(8) / §493.1413(b)(8), item (i)-(vi) for elements 1-6) so
    // the NYS CLEP elements 7 and 8 can cite 10 NYCRR 58-1.2(d) instead.
    const elementDefs: Array<{ num: number; title: string; note: string; citation?: string; cols: string[]; render: (item: any) => string }> = [
      {
        num: 1,
        title: "Element 1: Direct Observation of Routine Patient Test Performance",
        note: "Observer must be Lab Director or designee, Technical Consultant (moderate complexity), or Technical Supervisor (high complexity) as appropriate. Documents that the observer watched the employee process and test a specimen.",
        cols: ["Method Group", "Specimen ID", "Observer Initials", "Pass"],
        render: (item: any) => `<td>${esc(item.method_group_name || item.specimen_info || "")}</td>
          <td>${esc(item.el1_specimen_id || item.specimen_info || "")}</td>
          <td>${esc(item.el1_observer_initials || item.supervisor_initials || "")}</td>
          ${compItemVerdictCell(item, assessment)}`,
      },
      {
        num: 2,
        title: "Element 2: Monitoring, Recording and Reporting of Test Results",
        note: "Documents the employee's ability to monitor, record, and report results including critical values.",
        cols: ["Method Group", "Evidence", "Date", "Pass"],
        render: (item: any) => `<td>${esc(item.method_group_name || "")}</td>
          <td style="word-break:break-word;white-space:normal;max-width:280px;font-size:7.5pt;line-height:1.4;">${esc(item.el2_evidence || item.evidence || "")}</td>
          <td>${esc(item.el2_date || item.date_met || "")}</td>
          ${compItemVerdictCell(item, assessment)}`,
      },
      {
        num: 3,
        title: "Element 3: QC Performance",
        note: "Enter the date the employee personally ran QC on this instrument. The surveyor will pull the QC records for that date to confirm.",
        cols: ["Method Group", "Date Tech Ran QC", "Pass"],
        render: (item: any) => `<td>${esc(item.method_group_name || "")}</td>
          <td>${esc(item.el3_qc_date || item.date_met || "")}</td>
          ${compItemVerdictCell(item, assessment)}`,
      },
      {
        num: 4,
        title: "Element 4: Direct Observation of Instrument Maintenance",
        note: "Observer must be Lab Director or designee, Technical Consultant (moderate complexity), or Technical Supervisor (high complexity) as appropriate. The lab's signed maintenance records for the date observed serve as the supporting documentation.",
        cols: ["Method Group", "Date Observed", "Observer Initials", "Pass"],
        render: (item: any) => `<td>${esc(item.method_group_name || "")}</td>
          <td>${esc(item.el4_date_observed || item.date_met || "")}</td>
          <td>${esc(item.el4_observer_initials || item.supervisor_initials || "")}</td>
          ${compItemVerdictCell(item, assessment)}`,
      },
      {
        num: 5,
        title: "Element 5: Blind / PT Sample Performance",
        note: "The PT report or blind sample log serves as the supporting record. Do not enter patient specimen data here.",
        cols: ["Method Group", "Sample Type", "Sample ID", "Acceptable", "Pass"],
        // Every sample prints, one line each (Michael Q71 = 1); a legacy row with only specimen_info prints that.
        render: (item: any) => {
          const samples = el5SamplesFromRow(item);
          const lines = samples.length
            ? samples.map((s, i) => (i === 0 && !s.sampleId ? { ...s, sampleId: item.specimen_info || "" } : s))
            : [{ sampleType: "", sampleId: item.specimen_info || "", acceptable: null }];
          return `<td>${esc(item.method_group_name || "")}</td>
          <td>${lines.map((s) => esc(s.sampleType)).join("<br>")}</td>
          <td>${lines.map((s) => esc(s.sampleId)).join("<br>")}</td>
          <td>${lines.map((s) => (s.acceptable ? "Yes" : s.acceptable === false ? "No" : "-")).join("<br>")}</td>
          ${compItemVerdictCell(item, assessment)}`;
        },
      },
      {
        num: 6,
        title: "Element 6: Problem-Solving Assessment (Quiz)",
        note: "A short quiz (1-2 questions per method group) is required. It passes at the passing score the laboratory set for the quiz. The quiz and all answers are appended to this competency record.",
        cols: ["Method Group", "Quiz ID", "Score", "Date Taken", "Pass"],
        render: (item: any) => `<td>${esc(item.method_group_name || "")}</td>
          <td>${esc(item.el6_quiz_id || "")}</td>
          <td>${item.el6_score != null ? item.el6_score + "%" : "-"}</td>
          <td>${esc(item.el6_date_taken || "")}</td>
          ${compItemVerdictCell(item, assessment)}`,
      },
    ];

    // NYS CLEP: append the two CLEP-only elements (10 NYCRR 58-1.2(d), HR S8).
    // Their `citation` overrides the default 42 CFR §493.1235 anchor. CLIA labs
    // never reach this branch, so their PDFs render exactly six elements.
    if (input.primaryRegime === "NYS-CLEP") {
      elementDefs.push(
        {
          num: 7,
          title: "Element 7: Direct Observation of Safe Work Practices",
          note: "NYS CLEP requirement. The observer (Lab Director or designee, Technical Consultant, or Technical Supervisor as appropriate) documents direct observation that the employee follows the laboratory's safety practices. Required for New York State permit-holding laboratories.",
          citation: "10 NYCRR 58-1.2(d), Clinical Laboratory Standards of Practice HR S8(d)",
          cols: ["Method Group", "Date Observed", "Observer Initials", "Pass"],
          render: (item: any) => `<td>${esc(item.method_group_name || "")}</td>
            <td>${esc(item.el7_date_observed || "")}</td>
            <td>${esc(item.el7_observer_initials || "")}</td>
            ${compItemVerdictCell(item, assessment)}`,
        },
        {
          num: 8,
          title: "Element 8: Assessment of Delegated Supervisory Functions",
          note: "NYS CLEP requirement. For staff who perform delegated supervisory or leadership functions, documents assessment of competency to perform those functions. Required for New York State permit-holding laboratories.",
          citation: "10 NYCRR 58-1.2(d), Clinical Laboratory Standards of Practice HR S8(i)",
          cols: ["Method Group", "Function Assessed", "Date", "Pass"],
          render: (item: any) => `<td>${esc(item.method_group_name || "")}</td>
            <td style="word-break:break-word;white-space:normal;max-width:280px;font-size:7.5pt;line-height:1.4;">${esc(item.el8_function_assessed || "")}</td>
            <td>${esc(item.el8_date || "")}</td>
            ${compItemVerdictCell(item, assessment)}`,
        },
      );
    }

    // Single page break before all elements, then they flow naturally
    html += `<div class="page-break"></div>`;
    for (const elDef of (empWaivedOnly ? [] : elementDefs)) {
      const naKey = `el${elDef.num}_na` as string;
      const naJustKey = `el${elDef.num}_na_justification` as string;
      // Wave F PR F1: each element gets the matching §493.1235 subsection cited
      // inline so a surveyor reading the printed PDF sees the regulatory anchor
      // alongside the activity, not just on page 1.
      html += `<div class="section" style="margin-bottom:6px;">
        <div class="section-header">${elDef.title}</div>
        <div class="section-note">${elDef.note} <span style="color:#888;font-size:7pt;">(${elDef.citation || `42 CFR &sect;493.1451(b)(8)(${["i", "ii", "iii", "iv", "v", "vi"][elDef.num - 1] ?? elDef.num}) / &sect;493.1413(b)(8)(${["i", "ii", "iii", "iv", "v", "vi"][elDef.num - 1] ?? elDef.num})`})</span></div>
        <table>
          <tr>${elDef.cols.map(c => `<th>${c}</th>`).join("")}</tr>`;

      // Wave G PR G1: blank-worksheet branch. Render one placeholder row
      // per method group with empty cells + a "[ ] Pass  [ ] Fail" column
      // so the tech can hand-write entries and check the verdict box.
      // The first column is always the method group name so the tech
      // knows which row maps to which analyte/instrument.
      if (input.blank) {
        const groups = methodGroups.length > 0 ? methodGroups : [{ id: 0, name: "" }];
        for (const mg of groups) {
          const blankCells = elDef.cols.map((c, idx) => {
            if (idx === 0) return `<td>${esc(mg.name || "")}</td>`;
            if (c === "Pass") {
              return `<td style="font-size:9pt;letter-spacing:1px;">&#9744; Pass &nbsp; &#9744; Fail</td>`;
            }
            // Underline cells with non-breaking spaces so the cell has
            // a visible fill line in print preview.
            return `<td>&nbsp;</td>`;
          }).join("");
          html += `<tr style="height:22px;">${blankCells}</tr>`;
        }
        html += `</table></div>`;
        continue;
      }

      const elItems = items.filter((i: any) => (i.element_number || i.method_number) === elDef.num);
      // Check if all items for this element are N/A
      const allNa = elItems.length > 0 && elItems.every((i: any) => i[naKey]);
      if (allNa) {
        const justifications = elItems.map((i: any) => {
          const mgName = i.method_group_name || methodGroups.find((g: any) => g.id === i.method_group_id)?.name || "";
          return mgName ? `${mgName}: ${esc(i[naJustKey] || "")}` : esc(i[naJustKey] || "");
        }).filter(Boolean);
        html += `<tr><td colspan="${elDef.cols.length}" style="text-align:center;color:#888;font-weight:600;">N/A</td></tr>`;
        if (justifications.length > 0) {
          html += `<tr><td colspan="${elDef.cols.length}" style="font-size:7.5pt;color:#666;font-style:italic;">Justification: ${justifications.join("; ")}</td></tr>`;
        }
      } else if (elItems.length === 0) {
        // Fallback: show items by method_number for backward compatibility
        const fallbackItems = items.filter((i: any) => i.method_number === elDef.num);
        for (const item of fallbackItems) {
          const mg = methodGroups.find((g: any) => g.id === item.method_group_id);
          const augmented = { ...item, method_group_name: item.method_group_name || mg?.name || "" };
          html += `<tr>${elDef.render(augmented)}</tr>`;
        }
        if (fallbackItems.length === 0) {
          html += `<tr><td colspan="${elDef.cols.length}" style="text-align:center;color:#888;font-style:italic">No data recorded</td></tr>`;
        }
      } else {
        for (const item of elItems) {
          const mg = methodGroups.find((g: any) => g.id === item.method_group_id);
          const augmented = { ...item, method_group_name: item.method_group_name || mg?.name || "" };
          if (item[naKey]) {
            // Individual N/A row within a mixed element
            html += `<tr><td>${esc(augmented.method_group_name)}</td><td colspan="${elDef.cols.length - 1}" style="color:#888;font-style:italic;">N/A - ${esc(item[naJustKey] || "")}</td></tr>`;
          } else {
            html += `<tr>${elDef.render(augmented)}</tr>`;
          }
        }
      }
      html += `</table>`;

      // PR C+ (2026-06-05): per-element linked documents subsection.
      // Surveyor-defensible citation chain. URL-pointer architecture only;
      // the file content is never embedded, only its URL is printed.
      // Hidden when this element has zero linked docs.
      // The server already sorts by created_at.
      html += linkedDocsHTML(elementDocuments.filter(d => d.element_number === elDef.num));

      html += `</div>`;
    }

    if (empWaivedRows.length > 0) {
      html += `<div class="section">
        <div class="section-header">Waived Test Systems - 2 of 4 Methods Required Per Test</div>
        <table>
          <tr><th>Assessment Method</th><th>Instrument/Test</th><th>Evidence</th><th>Date</th><th>Initials</th><th>Pass</th></tr>`;
      for (const item of empWaivedRows) {
        html += `<tr>
          <td>${WAIVED_METHODS[Number(item.waived_method_number) - 1] || `Method ${item.waived_method_number}`}</td>
          <td>${esc(item.waived_instrument || item.method_group_name || "")}</td>
          <td>${esc(waivedEvidenceText(item))}</td>
          <td>${esc(item.waived_date || "")}</td>
          <td>${esc(item.waived_initials || "")}</td>
          ${compItemVerdictCell(item, assessment)}
        </tr>`;
      }
      html += `</table></div>`;
    }

  } else if (isWaived) {
    html += `<div class="page-break"></div>`;
    html += `<div class="section">
      <div class="section-header">Waived Testing Competency - 2 of 4 Methods Required Per Test</div>
      <table>
        <tr><th>Assessment Method</th><th>Instrument/Test</th><th>Evidence</th><th>Date</th><th>Initials</th><th>Pass</th></tr>`;
    // Wave G PR G1: blank-worksheet branch for waived programs. Render
    // one row per WAIVED_METHOD with empty cells so the lab can hand-
    // complete on paper. Otherwise iterate the real items.
    if (input.blank) {
      for (let i = 0; i < WAIVED_METHODS.length; i++) {
        const methodLabel = WAIVED_METHODS[i];
        html += `<tr style="height:22px;">
          <td>${methodLabel}</td>
          <td>&nbsp;</td>
          <td>&nbsp;</td>
          <td>&nbsp;</td>
          <td>&nbsp;</td>
          <td style="font-size:9pt;letter-spacing:1px;">&#9744; Pass &nbsp; &#9744; Fail</td>
        </tr>`;
      }
    } else {
      // A Bulk Import or Cohort record holds no method rows.
      if (items.length === 0) html += `<tr><td colspan="6" style="text-align:center;color:#888;font-style:italic">No data recorded</td></tr>`;
      for (const item of items) {
        const methodLabel = WAIVED_METHODS[(item.method_number || item.waived_method_number || 1) - 1] || `Method ${item.method_number}`;
        html += `<tr>
          <td>${methodLabel}</td>
          <td>${esc(item.waived_instrument || "")} ${esc(item.waived_test || "")}</td>
          <td>${esc(waivedEvidenceText(item))}</td>
          <td>${esc(item.waived_date || item.date_met || "")}</td>
          <td>${esc(item.waived_initials || item.supervisor_initials || "")}</td>
          ${compItemVerdictCell(item, assessment)}
        </tr>`;
      }
    }
    html += `</table>`;
    // BUG-116: a waived record's links (it has no elements) print after its table; the technical branch prints them per element.
    if (!input.blank) html += linkedDocsHTML(elementDocuments);
    html += `</div>`;

  } else {
    // Non-technical checklist
    html += `<div class="page-break"></div>`;
    html += `<div class="section">
      <div class="section-header">${isEvaluation ? "New-Hire Evaluation Checklist" : "Non-Technical Competency Checklist"} - ${esc(assessment.department)}</div>
      <table>
        <tr><th style="width:5%">#</th><th>${isEvaluation ? "Evaluation Item" : "Competency Item"}</th><th style="width:12%">Date Met</th><th style="width:10%">Emp Init</th><th style="width:10%">Sup Init</th></tr>`;
    // Wave G PR G1: blank-worksheet branch for nontechnical programs.
    // Render one row per checklist item from the program with blank
    // date/initials cells so the supervisor can hand-complete on paper.
    // An item's picture (BUG-114): a validated data URL, so it can go in the src as is. It sits under the item's
    // wording, outside the pre-line block so the markup adds no blank lines.
    const itemPicture = (src: any) => isQuizImage(src)
      ? `<div><img src="${src}" alt="" style="max-height:2in;max-width:100%;margin:4px 0 2px;border:1px solid #e0e4e8;"></div>`
      : "";
    if (input.blank) {
      // The blank evaluation worksheet covers all three stages, so a stage-only item says which stage it is for.
      for (const ci of checklistItems) {
        const stageTag = isEvaluation && ci.stage ? `${assessmentTypeLabel(ci.stage)}: ` : "";
        html += `<tr style="height:22px;">
          <td><strong>${esc(ci.label || "")}</strong></td>
          <td><div style="white-space:pre-line">${esc(stageTag + (ci.description || ""))}</div>${itemPicture(ci.image)}</td>
          <td>&nbsp;</td>
          <td>&nbsp;</td>
          <td>&nbsp;</td>
        </tr>`;
      }
    } else {
      // A Bulk Import or Cohort record holds no checklist rows.
      if (items.length === 0) html += `<tr><td colspan="5" style="text-align:center;color:#888;font-style:italic">No data recorded</td></tr>`;
      for (const item of items) {
        html += `<tr>
          <td><strong>${esc(item.nt_item_label || item.item_label || "")}</strong></td>
          <td><div style="white-space:pre-line">${esc(item.nt_item_description || item.item_description || "")}</div>${itemPicture(item.nt_item_image)}</td>
          <td>${esc(item.nt_date_met || item.date_met || "")}</td>
          <td>${esc(item.nt_employee_initials || item.employee_initials || "")}</td>
          <td>${esc(item.nt_supervisor_initials || item.supervisor_initials || "")}</td>
        </tr>`;
      }
    }
    html += `</table>`;
    // BUG-116: a non-technical record's links (it has no elements) print after its checklist.
    if (!input.blank) html += linkedDocsHTML(elementDocuments);
    html += `</div>`;
  }

  // ─── EVALUATOR SIGN-OFF ───
  // 2026-07-09: fall back to an empty (fill-in) line, never a person's identity.
  // The prior "M. Veri" / "MV" defaults stamped Michael's name as the evaluator
  // on any other lab's record whose evaluator_name was blank.
  const evalName = esc(assessment.evaluator_name) || "";
  const evalTitle = esc(assessment.evaluator_title) || "";
  const evalInitials = esc(assessment.evaluator_initials) || "";
  const signOffDate = assessment.assessment_date || dateStr;
  html += `<div class="page-break"></div>`;
  html += `<div class="section">
    <div class="section-header">Evaluator Sign-Off</div>
    <div style="border:1.5px solid #01696F;border-radius:6px;padding:16px 18px;background:#f8fafb;margin-top:8px;">
      <div style="font-size:9pt;font-weight:700;color:#01696F;margin-bottom:10px;text-align:center;">${isEvaluation ? "EVALUATION COMPLETION" : "COMPETENCY ASSESSMENT COMPLETION"}</div>
      <div style="font-size:8.5pt;margin-bottom:12px;text-align:center;">${isEvaluation ? "Every item has been evaluated and documented above." : "All required elements have been assessed and documented above."}</div>
      <div style="text-align:center;margin-bottom:14px;">
        <span style="font-size:10pt;font-weight:800;color:${input.blank ? "#444" : passColor};letter-spacing:1px;">Overall Determination: ${input.blank ? "____________" : passLabel}</span>
      </div>
      <div style="font-size:8pt;margin-bottom:6px;font-weight:600;">Evaluator Certification:</div>
      <div style="font-size:7.5pt;font-style:italic;line-height:1.6;margin-bottom:14px;color:#333;">
        ${isEvaluation
          ? "&ldquo;I certify that I have evaluated this employee using the items documented above and that the results accurately reflect the employee&rsquo;s performance.&rdquo;"
          : "&ldquo;I certify that I have directly assessed this employee&rsquo;s competency using the methods documented above and that the results accurately reflect the employee&rsquo;s performance.&rdquo;"}
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:16px;margin-bottom:10px;">
        <div>
          <div style="border-bottom:1px solid #999;padding-bottom:2px;min-height:18px;font-size:8.5pt;font-weight:600;">${evalName}</div>
          <div style="font-size:6.5pt;color:#888;margin-top:2px;">Evaluator Print Name</div>
        </div>
        <div>
          <div style="border-bottom:1px solid #999;padding-bottom:2px;min-height:18px;font-size:8.5pt;font-weight:600;">${evalTitle}</div>
          <div style="font-size:6.5pt;color:#888;margin-top:2px;">Title</div>
        </div>
        <div>
          <div style="border-bottom:1px solid #999;padding-bottom:2px;min-height:18px;font-size:8.5pt;font-weight:600;">${signOffDate}</div>
          <div style="font-size:6.5pt;color:#888;margin-top:2px;">Date</div>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;">
        <div>
          <div style="border-bottom:1px solid #999;padding-bottom:2px;min-height:18px;font-size:8.5pt;font-weight:600;">${evalInitials}</div>
          <div style="font-size:6.5pt;color:#888;margin-top:2px;">Initials</div>
        </div>
        <div>
          <div style="border-bottom:1px solid #999;padding-bottom:2px;min-height:18px;font-size:8.5pt;">&nbsp;</div>
          <div style="font-size:6.5pt;color:#888;margin-top:2px;">Signature</div>
        </div>
      </div>
    </div>
  </div>`;

  // ─── QUIZ ADDENDUM ───
  if (quizResults && quizResults.length > 0) {
    html += `<div class="page-break"></div>`;
    html += `<div class="section">
      <div class="section-header">Appendix A: Problem-Solving Quiz Results</div>`;

    for (const qr of quizResults) {
      const questions = safeJsonParse(qr.quiz_questions, []);
      const answers = safeJsonParse(qr.answers, []);

      html += `<div style="margin-bottom:16px;">
        <div style="font-size:8.5pt;font-weight:600;margin-bottom:4px;">${esc(qr.method_group_name) || "Quiz"}</div>
        <div style="font-size:7.5pt;color:#666;margin-bottom:6px;">
          Quiz ID: ${qr.quiz_id} | Date Taken: ${esc(qr.date_taken)} | Score: ${qr.score}% | ${passScoreText(recordedPassScore(qr))} |
          <span class="${qr.passed ? 'pass-badge' : 'fail-badge'}">${qr.passed ? 'PASS' : 'FAIL'}</span>
        </div>`;
      // What staff see after a quiz attempt (BUG-207, shared/quizKeyVisibility.ts): a copy printed for someone the lab's setting
      // doesn't show the key to carries none, and says so.
      if (qr.key_hidden) {
        html += `<div style="font-size:7.5pt;color:#555;margin-bottom:6px;font-style:italic;" data-key-hidden="1">${esc(keyHiddenPdfNote(qr.key_hidden_reason))}</div>`;
      }

      for (let qi = 0; qi < questions.length; qi++) {
        const q = questions[qi];
        const a = answers.find((ans: any) => ans.question_id === q.id);
        html += `<div style="margin-bottom:10px;border:1px solid #e0e4e8;border-radius:4px;padding:8px;">
          <div style="font-size:8pt;font-weight:600;margin-bottom:4px;">Q${qi + 1}: ${esc(q.question)}</div>`;
        // The question's picture (REQ-074): a validated data URL, so it can go in the src as is.
        if (isQuizImage(q.image)) {
          html += `<div><img src="${q.image}" alt="" style="max-height:2in;max-width:100%;margin:2px 0 6px;border:1px solid #e0e4e8;"></div>`;
        }
        // A numeric question (shared/quizQuestionTypes.ts) prints the number given and the key with its tolerance; it has no
        // options. A select-all question says whether the set chosen was exactly right, and marks every option chosen and every
        // option in the key.
        if (questionKind(q) === "numeric") {
          html += `<div class="${a?.correct ? "quiz-correct" : "quiz-incorrect"}" style="font-size:7.5pt;padding:2px 6px;margin:1px 0;border-radius:2px;">
            Answer given: ${esc(numericAnswerText(q, a?.selected_answer))}
            ${a?.correct ? ' <span style="color:#437A22;font-weight:600;">' + iconCheck() + ' Correct</span>' : ' <span style="color:#A12C7B;font-weight:600;">' + iconCross() + ' Not within the tolerance</span>'}
          </div>
          ${qr.key_hidden ? "" : `<div style="font-size:7.5pt;padding:2px 6px;margin:1px 0;">Correct answer: ${esc(numericKeyText(q))}</div>`}`;
        }
        if (questionKind(q) === "select_all") {
          html += `<div style="font-size:7pt;color:${a?.correct ? "#437A22" : "#A12C7B"};margin:0 0 2px;">${esc(selectAllVerdict(a?.correct))}</div>`;
        }
        // The key and the answer name an option by position (shared/quizOptions.ts); an answer saved before 2026-11-18
        // held the option's first character, which optionIndexFor still reads. A blank option (an unused slot) isn't printed.
        for (const { text: opt, index } of shownOptions(q.options)) {
          const isSelected = optionChosen(q, a?.selected_answer, index);
          const isCorrect = optionIsKey(q, index);
          const bgClass = isSelected && isCorrect ? "quiz-correct" : isSelected && !isCorrect ? "quiz-incorrect" : isCorrect ? "quiz-correct" : "";
          html += `<div class="${bgClass}" style="font-size:7.5pt;padding:2px 6px;margin:1px 0;border-radius:2px;">
            ${isSelected ? "\u25CF" : "\u25CB"} ${esc(opt)}
            ${isCorrect ? ' <span style="color:#437A22;font-weight:600;">' + iconCheck() + ' Correct</span>' : ""}
            ${isSelected && !isCorrect ? ' <span style="color:#A12C7B;font-weight:600;">' + iconCross() + ' Selected</span>' : ""}
          </div>`;
        }
        if (q.explanation) {
          html += `<div style="font-size:7pt;color:#555;margin-top:4px;font-style:italic;"><strong>Explanation:</strong> ${esc(q.explanation)}</div>`;
        }
        html += `</div>`;
      }

      if (qr.score === 100) {
        html += `<div class="quiz-banner" style="background:#dcfce7;color:#437A22;">ALL ANSWERS CORRECT</div>`;
      }
      html += `</div>`;
    }
    html += `</div>`;
  }

  html += `</body></html>`;
  return html;
}

const COMPETENCY_FOOTER = `<div style="width:100%;padding:4px 15mm;font-family:sans-serif">
  <div style="border-top:1px solid #d2d7dc;padding-top:3px">
    <div style="display:flex;justify-content:space-between;font-size:7px;color:#646e78;margin-top:2px">
      <span>VeritaAssure\u00AE | VeritaComp\u2122 | Confidential - For Internal Lab Use Only</span>
      <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
    </div>
  </div>
</div>`;

export async function generateCompetencyPDF(input: CompetencyPDFInput, licenseCtx?: Partial<LicenseContext> | null): Promise<Buffer> {
  const html = buildCompetencyHTML(input);
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const stamped = applyLicenseToPuppeteer(html, COMPETENCY_FOOTER, licenseCtx);
    await setPdfContent(page, stamped.html);
    const pdfBuffer = await page.pdf({
      format: "Letter",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: stamped.footerTemplate,
      margin: { top: "14mm", right: "15mm", bottom: "20mm", left: "15mm" },
    });
    return stampPdfAuthor(pdfBuffer);
  } finally {
    await page.close();
  }
}

// ─── Employee-centric competency RECORD (Phase 3b 2026-09-27; per-method sign-off 2026-10-13) ───
// One document per employee: a method x element matrix with each method's own sign-off, and a sign-off line per
// method on page 1 (CLAUDE.md section 5). Distinct from the per-assessment generateCompetencyPDF above; this renders
// the coverage-derived, instrument-keyed record the employee-centric UI produces.

interface RecordSignoff {
  legacy?: boolean; milestone: string | null; signedDate: string | null;
  signerName: string | null; signerRole: string | null; signerInitials: string | null;
  // Michael 2026-11-02: each element carries the entries it was signed on (specimen ID, observer and observerName,
  // dates, Element 5 samples, N/A reason); hasEntries is false for imported history.
  elements?: Array<{ num: number; status: string; na?: boolean; naJustification?: string; observerName?: string | null; [k: string]: any }>;
  waivedPassed?: number | null;
  waivedMethods?: Array<{ num: number; name: string; date: string; status: string; evidence?: string; initials?: string }>;
  hasEntries?: boolean; documentation?: string | null;
  // BUG-051 (2026-10-14): Overall Determination; absent reads as pass (signed before the field existed).
  determination?: "pass" | "fail" | "remediation";
  remediationPlan?: string | null; remediationTargetDate?: string | null;
  // B5 (mock 2): how it was signed (shared/competencyObservation.ts howSignedText), when, and the server's fingerprint of the entries.
  signedWith?: string | null; provider?: string | null; signedAtText?: string | null;
  fromPaper?: boolean; paperLocation?: string | null; recordedByName?: string | null; recordedDate?: string | null;
  imported?: boolean; importedFrom?: string | null;
  fingerprint?: string | null; fingerprintHolds?: boolean | null;
}
interface EmployeeCompetencyRecordInput {
  labName: string;
  cliaNumber?: string;
  employee: { name: string; title: string | null; complexity: string; hireDate?: string | null };
  elementCount: number;
  testSystems: Array<{
    instrumentName: string; department: string | null; complexity: string; analyteCount: number;
    elements: Array<{ num: number; status: string }>;
    hasData?: boolean; complete?: boolean; signable?: boolean; needsReview?: boolean;
    // #91: an all-waived test system carries two-of-four waived methods instead of elements.
    waived?: boolean; waivedRequired?: number; waivedPassed?: number;
    waivedMethods?: Array<{ num: number; name: string; date: string; status: string }>;
    // Per-method sign-off (2026-10-13): newest first; the method's next competency and due date.
    signoffs?: RecordSignoff[];
    nextMilestone?: string | null;
    nextDue?: { targetDate: string | null; latest: string | null } | null;
    // Lab-chosen method group (2026-10-14, Michael Q168 = 1): the analyzers one competency covers.
    groupMembers?: Array<{ id: number; name: string }> | null;
  }>;
}

const EMP_REC_ELEMENT_NAMES: Record<number, string> = {
  1: "Direct observation of routine patient test performance",
  2: "Monitoring, recording and reporting of test results",
  3: "Review of QC, proficiency testing and preventive maintenance records",
  4: "Direct observation of instrument maintenance and function checks",
  5: "Assessment of test performance (blind / PT samples)",
  6: "Problem-solving skills assessment",
  7: "Safe work practices (NYS)",
  8: "Delegated supervisory functions (NYS)",
};
const EMP_REC_MILESTONE: Record<string, string> = { initial: "Initial", six_month: "6-month", first_annual: "First annual", annual: "Annual" };
const EMP_REC_ROLE: Record<string, string> = { LD: "Laboratory Director", TC: "Technical Consultant", TS: "Technical Supervisor", GS: "General Supervisor" };

// One document per employee: every assigned method with its latest sign-off (assessment, signer, date, next due), and
// one evaluator sign-off line per method on page 1 (CLAUDE.md section 5). Michael 2026-11-03 (Q133 = 1): the sign-off block
// prints above the method table, so a long method list no longer pushes it past page 1; Role, initials and date stay on
// one line so each method is one line. Methods are signed off separately (per-method
// sign-off, 2026-10-13); an unsigned method keeps a blank line so the record can also be signed on paper.
export function buildEmployeeCompetencyRecordHTML(input: EmployeeCompetencyRecordInput): string {
  const elementCount = input.elementCount === 8 ? 8 : 6;
  const cliaDisplay = input.cliaNumber ? esc(input.cliaNumber) : "Not on file - enter in account settings";
  const today = labLocalDate(new Date().toISOString());

  const chip = (s: string): string => {
    if (s === "pass") return `<span class="chip c-pass">PASS</span>`;
    if (s === "na") return `<span class="chip c-na">N/A</span>`;
    if (s === "fail") return `<span class="chip c-fail">FAIL</span>`;
    // Only an unsigned method's working entries carry this; a signed set prints its real result (Michael Q179 = 1).
    if (s === NEEDS_REVIEW) return `<span class="chip c-amber">Needs review</span>`;
    return `<span class="chip c-inc">-</span>`;
  };
  const anyWaived = input.testSystems.some((ts) => ts.waived);
  const anyElements = input.testSystems.some((ts) => !ts.waived);
  const ms = (m: string | null | undefined) => (m ? EMP_REC_MILESTONE[m] || m : "");
  const role = (r: string | null | undefined) => (r ? EMP_REC_ROLE[r] || r : "");
  const abbr = (r: string | null | undefined) => (r && EMP_REC_ROLE[r] ? r : r || "");
  const shortName = (n: string | null | undefined) => {
    const parts = String(n || "").trim().split(/\s+/).filter(Boolean);
    return parts.length > 1 ? `${parts[0][0]}. ${parts.slice(1).join(" ")}` : parts.join(" ");
  };
  const mdyDate = (iso: unknown) => { const s = String(iso || "").slice(0, 10); const [y, m, d] = s.split("-"); return y && m && d ? `${m}/${d}/${y}` : s; };

  let signedCount = 0;
  const signLines: string[] = [];
  const remediationLines: string[] = [];
  const rows = input.testSystems.map((ts) => {
    const last = (ts.signoffs || [])[0] || null;
    if (last) signedCount++;
    const det = last?.determination || "pass";
    if (last && det !== "pass") {
      remediationLines.push(`<tr><td>${esc(ts.instrumentName)}</td><td>${det === "fail" ? "Fail" : "Remediation Required"}</td><td style="text-align:left;">${esc(last.remediationPlan || "")}</td><td class="nw">${esc(last.remediationTargetDate || "")}</td></tr>`);
    }
    // A signed method shows the set it was signed on; an unsigned one shows the entries so far.
    const statuses = last ? (last.elements || []) : ts.elements;
    const wPassed = last ? (last.waivedPassed ?? 0) : (ts.waivedPassed || 0);
    const wMethods = last ? (last.waivedMethods || []) : (ts.waivedMethods || []);
    const required = ts.waivedRequired || 2;
    const assessment = last ? (last.legacy ? "Signed" : ms(last.milestone)) : ms(ts.nextMilestone || "initial");
    const result = last
      ? (det === "fail" ? `<span class="chip c-fail">Fail</span>` : det === "remediation" ? `<span class="chip c-amber">Remediation required</span>` : `<span class="chip c-pass">Competent</span>`)
      : ts.needsReview ? `<span class="chip c-amber">Needs review</span>`
      : ts.signable ? `<span class="chip c-teal">Ready to sign</span>`
      : ts.hasData ? `<span class="chip c-amber">In progress</span>`
      : `<span class="chip c-inc">Not started</span>`;
    const nextDue = last && ts.nextDue?.targetDate ? `${ms(ts.nextMilestone)}<br>${esc(ts.nextDue.targetDate)}` : "";
    const members = (ts.groupMembers || []).map((m) => m.name);
    const label = members.length ? `${esc(ts.instrumentName)} (group)` : esc(ts.instrumentName);
    const meta = [members.length ? esc(members.join(", ")) : "", ts.department ? esc(ts.department) : "", esc(ts.complexity), `${ts.analyteCount} analyte${ts.analyteCount === 1 ? "" : "s"}`].filter(Boolean).join(" &middot; ");
    const cells = ts.waived
      ? `<td colspan="${anyElements ? elementCount : 1}" style="text-align:left;"><b>Waived testing: ${wPassed} of ${required} required methods passed.</b>${wMethods.filter((m) => m.status === "pass").length ? ` ${wMethods.filter((m) => m.status === "pass").map((m) => `${esc(m.name)}${m.date ? ` (${esc(String(m.date).slice(0, 10))})` : ""}`).join("; ")}` : ""}</td>`
      : Array.from({ length: elementCount }, (_, i) => `<td>${chip(statuses.find((x) => x.num === i + 1)?.status || "incomplete")}</td>`).join("");
    // B5 (mock 2): one line per method, as the mock draws it: the method and its result, the evaluator and role, the date and time,
    // and how it was signed (as themselves, from paper with where and who recorded it, or recorded before this build).
    const detWord = det === "fail" ? "Fail" : det === "remediation" ? "Remediation Required" : "Pass";
    const esigned = !!last && !last.fromPaper && (last.signedWith === "password" || last.signedWith === "sso");
    const at = last?.signedAtText ? String(last.signedAtText).replace(/^\S+\s*/, "") : "";
    signLines.push(`<tr><td><b>${label}</b>${members.length ? `: ${esc(members.join(", "))}` : ""}<span class="sm">${assessment}${last ? `, ${detWord}` : ""}</span></td>`
      + `<td>${last ? `<span class="${esigned ? "esig" : "nm"}">${esc(last.signerName || "")}</span><span class="sm">${esc(role(last.signerRole))}${last.signerInitials ? `, ${esc(last.signerInitials)}` : ""}</span>` : ""}</td>`
      + `<td>${last ? `${esc(mdyDate(last.signedDate))}${at ? `<span class="sm">${esc(at)}</span>` : ""}` : ""}</td>`
      + `<td class="how">${last ? esc(howSignedText(last)) : ""}</td></tr>`);
    return `<tr>
      <td class="sys"><b>${label}</b><span>${meta}</span></td>
      ${cells}
      <td>${assessment}</td><td>${result}</td>
      <td style="text-align:left;">${last ? `${esc(shortName(last.signerName))}${last.signerRole ? `, ${esc(abbr(last.signerRole))}` : ""}` : ""}</td>
      <td class="nw">${last ? esc(last.signedDate || "") : ""}</td><td class="nw">${nextDue}</td>
    </tr>`;
  }).join("");

  const elHeaders = anyElements ? Array.from({ length: elementCount }, (_, i) => `<th>El ${i + 1}</th>`).join("") : `<th>Waived methods</th>`;
  const legend = anyElements ? Array.from({ length: elementCount }, (_, i) => `<div>El ${i + 1}: ${EMP_REC_ELEMENT_NAMES[i + 1]}</div>`).join("") : "";
  const colCount = (anyElements ? elementCount : 1) + 6;
  // Michael 2026-11-02: the entries each method was signed on, after page 1 (the sign-off lines stay on page 1, CLAUDE.md
  // section 5). Every sign-off with stored entries, newest first per method; imported history has none here.
  const ENTRY_FIELDS: Record<number, Array<[string, string, "text" | "date" | "bool"]>> = {
    1: [["specimenId", "Specimen ID observed", "text"], ["dateObserved", "Date observed", "date"], ["observerInitials", "Observer", "text"]],
    2: [["evidence", "Evidence", "text"], ["date", "Date", "date"]],
    3: [["qcDate", "Date QC was run", "date"]],
    4: [["dateObserved", "Date observed", "date"], ["observerInitials", "Observer", "text"]],
    5: [["sampleType", "Sample type", "text"], ["sampleId", "Sample ID", "text"], ["acceptable", "Acceptable", "bool"]],
    6: [["quizId", "Quiz ID", "text"], ["score", "Score", "text"], ["dateTaken", "Date taken", "date"]],
    7: [["dateObserved", "Date observed", "date"], ["observerInitials", "Observer", "text"]],
    8: [["functionAssessed", "Function assessed", "text"], ["date", "Date", "date"]],
  };
  const mdy = (iso: unknown) => { const s = String(iso || "").slice(0, 10); const [y, m, d] = s.split("-"); return y && m && d ? `${m}/${d}/${y}` : s; };
  const val = (v: unknown, kind: "text" | "date" | "bool") => (v === null || v === undefined || v === "" ? "" : kind === "date" ? mdy(v) : kind === "bool" ? (v ? "Yes" : "No") : String(v));
  // B5 (mock 2): an Element 1 or 4 entry says whether its observer signed it, as themselves. An entry made before this went live
  // has nothing added: it prints as recorded (Q2 = 1).
  const observerLine = (el: any, signoff?: any): string => {
    const o = el.observer;
    if (!o || el.na) return "";
    if (o.signed) {
      const s = o.signed;
      return `<br><b>Signed by the observer, ${esc(s.name)}${s.role ? `, ${esc(s.role)}` : ""}, ${esc(s.signedAtText || "")}, ${esc(observerHowText(s))}</b>`;
    }
    // A sign-off entered from paper (Q1 = 1): the paper carries the observer's signature.
    if (o.required && signoff?.fromPaper) return `<br><b>Observer signed on paper (${esc(signoff.paperLocation || "see the paper record")})</b>`;
    if (o.required) return `<br><b>Observer not signed${o.changedAfterSigning ? " (the entry changed after the observer signed)" : ""}</b>`;
    return "";
  };
  const entryCell = (el: any, signoff?: any): string => {
    if (el.na) return `N/A: ${esc(el.naJustification || "no reason entered")}`;
    if (el.num === 5 && Array.isArray(el.samples) && el.samples.length) {
      return el.samples.map((s: any, i: number) => `${el.samples.length > 1 ? `Sample ${i + 1}: ` : ""}${[s.sampleType, s.sampleId].filter(Boolean).map((x: any) => esc(String(x))).join(", ")}${s.acceptable == null ? "" : s.acceptable ? ", acceptable" : ", not acceptable"}`).join("<br>");
    }
    return ((ENTRY_FIELDS[el.num] || []).map(([k, label, kind]) => {
      const raw = val(el[k], kind);
      const shown = k === "observerInitials" && raw && el.observerName ? `${raw} (${el.observerName})` : raw;
      return shown ? `${label}: ${esc(shown)}` : "";
    }).filter(Boolean).join("; ") || `<span style="color:#7A7974;">Not entered</span>`) + observerLine(el, signoff);
  };
  // B5: the fingerprint the server made from the entries as signed, or how a sign-off without one was made.
  const recordLine = (s: any): string => {
    if (s.fingerprint) {
      return `<div class="edoc">Record ${esc(fingerprintGroups(s.fingerprint))}, made by the server from the entries as signed.${s.fingerprintHolds === false ? " The entries on file no longer match it." : ""} ${esc(howSignedText(s).replace(/\.$/, ""))}.</div>`;
    }
    return `<div class="edoc">${esc(NOT_ESIGNED_TEXT)}.</div>`;
  };
  const entryBlocks: string[] = [];
  for (const ts of input.testSystems) {
    for (const s of (ts.signoffs || []) as any[]) {
      if (!s.hasEntries) continue;
      const det = s.determination || "pass";
      const head = `${esc(ts.instrumentName)} &middot; ${s.legacy ? "Signed" : esc(ms(s.milestone))} ${esc(mdy(s.signedDate))}${s.signerName ? ` by ${esc(s.signerName)}${s.signerRole ? `, ${esc(role(s.signerRole))}` : ""}` : ""}: ${det === "fail" ? "Fail" : det === "remediation" ? "Remediation Required" : "Pass"}`;
      const doc = s.documentation ? `<div class="edoc">Documentation: ${esc(s.documentation)}</div>` : "";
      const body = ts.waived
        ? `<table class="m e"><thead><tr><th style="width:34%">Waived method</th><th style="width:9%">Result</th><th>Evidence</th><th style="width:11%">Date</th><th style="width:9%">Initials</th></tr></thead><tbody>${
            ((s.waivedMethods || []) as any[]).map((m) => `<tr><td style="text-align:left;">${esc(m.name)}</td><td style="text-align:center;">${chip(m.status === "pass" ? "pass" : m.status === "fail" ? "fail" : "inc")}</td><td style="text-align:left;">${esc(m.evidence || "")}</td><td class="nw">${esc(mdy(m.date))}</td><td>${esc(m.initials || "")}</td></tr>`).join("")
          }</tbody></table>`
        : `<table class="m e"><thead><tr><th style="width:34%">Element</th><th style="width:9%">Result</th><th>Entries as signed</th></tr></thead><tbody>${
            ((s.elements || []) as any[]).map((el) => `<tr><td style="text-align:left;">El ${el.num}: ${EMP_REC_ELEMENT_NAMES[el.num] || ""}</td><td style="text-align:center;">${chip(el.na ? "na" : el.status)}</td><td style="text-align:left;">${entryCell(el, s)}</td></tr>`).join("")
          }</tbody></table>`;
      entryBlocks.push(`<div class="eblock"><div class="ehead">${head}</div>${doc}${body}${recordLine(s)}</div>`);
    }
  }

  return `<!doctype html><html lang="en"><head><meta charset="utf-8" />
  <style>
    * { box-sizing: border-box; }
    body { margin:0; color:#28251D; font-family: Arial, Helvetica, sans-serif; font-size:10.5px; line-height:1.35; }
    .band { background:#01696F; color:#fff; padding:10px 12px; border-radius:4px 4px 0 0; display:flex; justify-content:space-between; align-items:flex-start; }
    .band h1 { margin:0; font-size:15px; }
    .band .sub { font-size:9px; opacity:.9; margin-top:2px; }
    .band .lab { text-align:right; font-size:9.5px; }
    .band .lab b { font-size:11px; display:block; }
    .meta { border:1px solid #D0D0D0; border-top:none; padding:8px 12px; display:grid; grid-template-columns: repeat(4, 1fr); gap:6px 14px; }
    .meta div span { color:#6b6b6b; font-size:8.5px; display:block; text-transform:uppercase; letter-spacing:.4px; }
    .meta div b { font-size:10.5px; font-weight:600; }
    .reg { font-size:8.5px; color:#6b6b6b; margin:8px 2px 4px; }
    h2 { color:#01696F; font-size:11px; margin:12px 2px 5px; text-transform:uppercase; letter-spacing:.5px; break-after:avoid; page-break-after:avoid; }
    table.m { width:100%; border-collapse:collapse; font-size:9.5px; }
    table.m th, table.m td { border:1px solid #D0D0D0; padding:4px 4px; text-align:center; vertical-align:middle; }
    table.m th { background:#E6F2F2; color:#01696F; font-size:8px; text-transform:uppercase; letter-spacing:.2px; }
    table.m td.sys { text-align:left; }
    td.sys b { font-size:9.5px; }
    td.sys span { color:#6b6b6b; font-size:8px; display:block; }
    table.m tr:nth-child(even) td { background:#F4F9F9; }
    .nw { white-space:nowrap; }
    .chip { display:inline-block; padding:1px 6px; border-radius:9px; font-size:8px; font-weight:700; }
    .c-pass { background:#E4F0DA; color:#437A22; }
    .c-na { background:#EDEDEC; color:#7A7974; }
    .c-fail { background:#F7E1EE; color:#A12C7B; }
    .c-inc { background:#F3EAD9; color:#964219; }
    .c-amber { background:#F3EAD9; color:#964219; }
    .c-teal { background:#d8eeee; color:#01696F; }
    .legend { font-size:8.3px; color:#6b6b6b; margin:6px 2px; display:grid; grid-template-columns: 1fr 1fr; gap:1px 18px; }
    /* BUG-144 (2026-11-09): the block used to be kept whole. With 36 methods it is taller than a page, so Chrome moved all of it
       to page 2 and page 1 printed only the header. It now starts on page 1 and breaks between lines; a line never splits, the
       heading stays with the first lines, and the column headings repeat on the next page. */
    .sign { border:1.5px solid #01696F; border-radius:4px; margin-top:10px; }
    .sign .h, .sign .attest { break-after:avoid; page-break-after:avoid; }
    .sign thead, table.m thead { display:table-header-group; }
    .sign tr, table.m tr { break-inside:avoid; page-break-inside:avoid; }
    .sign .h { background:#01696F; color:#fff; padding:5px 10px; font-size:10px; font-weight:700; letter-spacing:.5px; }
    .sign .body { padding:8px 10px; }
    .attest { font-size:8.5px; margin:0 0 6px; }
    .sign table { width:100%; border-collapse:collapse; font-size:9.5px; }
    .sign th { text-align:left; font-size:8px; color:#6b6b6b; text-transform:uppercase; letter-spacing:.3px; padding:3px 4px; border-bottom:1px solid #D0D0D0; }
    .sign td { padding:5px 4px; border-bottom:1px solid #999; font-weight:600; height:20px; vertical-align:top; }
    .sign td:nth-child(3) { white-space:nowrap; }
    /* B5 (mock 2): the second line of a cell, an electronic signature's name, and how it was signed. */
    .sign td .sm { display:block; font-weight:400; font-size:8.5px; color:#4a4a4a; }
    .sign td .esig { font-family: "Segoe Script", "Brush Script MT", "Lucida Handwriting", cursive; font-style:italic; font-weight:400; font-size:11px; }
    .sign td.how { font-weight:400; font-size:9px; }
    .entries { page-break-before: always; }
    .eblock { page-break-inside: avoid; margin: 0 0 12px; }
    .ehead { font-weight:700; font-size:10px; color:#0A3A3D; margin: 8px 2px 3px; }
    .edoc { font-size:8.5px; color:#6b6b6b; margin: 0 2px 3px; }
    table.e td { text-align:left; vertical-align:top; }
  </style></head><body>
    <div class="band">
      <div>
        <h1>VeritaComp&trade; Employee Competency Record</h1>
        <div class="sub">Each method is signed off on its own; every assigned method is listed</div>
      </div>
      <div class="lab">
        <b>${esc(input.labName)}</b>
        CLIA: ${cliaDisplay}<br>Generated ${today}
      </div>
    </div>
    <div class="meta">
      <div><span>Employee</span><b>${esc(input.employee.name) || "&nbsp;"}</b></div>
      <div><span>Title</span><b>${esc(input.employee.title || "") || "&nbsp;"}</b></div>
      <div><span>Highest complexity</span><b>${esc(({ H: "HIGH", M: "MODERATE", W: "WAIVED" } as Record<string, string>)[String(input.employee.complexity || "").toUpperCase()] || input.employee.complexity || "") || "&nbsp;"}</b></div>
      <div><span>Status</span><b>${signedCount} of ${input.testSystems.length} methods signed</b></div>
      <div><span>Methods</span><b>${input.testSystems.length} assigned</b></div>
      <div><span>Elements per method</span><b>${anyElements ? `${elementCount} (${elementCount === 8 ? "NYS CLEP" : "CLIA"})` : ""}${anyElements && anyWaived ? "; " : ""}${anyWaived ? "Waived: 2 of 4 methods" : ""}</b></div>
      <div><span>Hire date</span><b>${esc(input.employee.hireDate || "") || "&nbsp;"}</b></div>
      <div><span>&nbsp;</span><b>&nbsp;</b></div>
    </div>
    <div class="reg">Technical competency assessed per 42 CFR 493.1235. Each method is evaluated and signed off separately; N/A elements carry a recorded justification. A method covers every analyte run the same way on the instrument it names.${anyWaived ? " Waived test systems are assessed by two of four methods (blind specimen testing, periodic observation by supervisor, monitoring of QC performance, written test) under the accreditor's waived-testing standard." : ""}</div>
    <div class="sign">
      <div class="h">EVALUATOR SIGN-OFF BY METHOD</div>
      <div class="body">
        <p class="attest">Each evaluator attests that the competency assessment for the method on that line was completed for the elements shown. Final approval and clinical determination must be made by the laboratory director or designee.</p>
        <table><thead><tr><th style="width:27%">Method</th><th style="width:27%">Evaluator and role</th><th style="width:14%">Date</th><th>How signed</th></tr></thead>
        <tbody>${signLines.join("") || `<tr><td colspan="6">&nbsp;</td></tr>`}</tbody></table>
      </div>
    </div>
    <h2>Competency by method</h2>
    <table class="m">
      <thead><tr><th style="width:22%">Method</th>${elHeaders}<th>Assessment</th><th>Result</th><th style="width:13%">Signed by</th><th>Date</th><th>Next due</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="${colCount}" style="color:#6b6b6b;padding:10px;">No assigned methods.</td></tr>`}</tbody>
    </table>
    <div class="legend">${legend}</div>
    ${remediationLines.length ? `<h2>Remediation</h2>
    <table class="m"><thead><tr><th style="width:22%">Method</th><th>Determination</th><th>Action plan</th><th>Target completion</th></tr></thead>
      <tbody>${remediationLines.join("")}</tbody></table>
    <div class="reg">The employee may not perform patient testing on these methods unsupervised until remediation is complete and the method is signed again with Pass.</div>` : ""}
    ${entryBlocks.length ? `<div class="entries"><h2>Signed entries</h2><div class="reg">The entries each method was signed on, as recorded in VeritaComp&trade;. Observers are shown with the VeritaStaff&trade; person they name. Imported history is kept in its program record.</div>${entryBlocks.join("")}</div>` : ""}
  </body></html>`;
}

export async function generateEmployeeCompetencyRecordPDF(input: EmployeeCompetencyRecordInput, licenseCtx?: Partial<LicenseContext> | null): Promise<Buffer> {
  const html = buildEmployeeCompetencyRecordHTML(input);
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const stamped = applyLicenseToPuppeteer(html, COMPETENCY_FOOTER, licenseCtx);
    await setPdfContent(page, stamped.html);
    const pdfBuffer = await page.pdf({
      format: "Letter",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: stamped.footerTemplate,
      margin: { top: "14mm", right: "15mm", bottom: "20mm", left: "15mm" },
    });
    return stampPdfAuthor(pdfBuffer);
  } finally {
    await page.close();
  }
}

// ─── CMS 209 Laboratory Personnel Report ────────────────────────────────────

interface CMS209Input {
  lab: {
    lab_name: string;
    clia_number: string;
    lab_address_street: string;
    lab_address_city: string;
    lab_address_state: string;
    lab_address_zip: string;
  };
  employees: {
    last_name: string;
    first_name: string;
    middle_initial: string | null;
    highest_complexity: string;
    performs_testing: number;
    qualifications_text: string | null;
    roles: { role: string; specialty_number: number | null }[];
    // Read by withOneDirector: an active holder of LD is kept over one who left. The routes pass only the people the 209
    // lists (cms209Listed: active, and anyone who left in the last two years).
    status?: string | null;
  }[];
  specialties: Record<number, string>;
  medicalDirectorName?: string | null;
  // How lines are laid out (server/cms209Layout.ts cms209LayoutForLab, from the lab's organization): "per_person" (the
  // default, and every lab with no organization or whose organization chose nothing) or "per_position" (Lifepoint Health,
  // Michael 2026-12-24: "match their 209 to the email layout").
  layout?: Cms209Layout;
}

function buildCMS209HTML(input: CMS209Input): string {
  const { lab, employees, specialties } = input;
  const address = [lab.lab_address_street, lab.lab_address_city, lab.lab_address_state, lab.lab_address_zip].filter(Boolean).join(", ");

  // Build rows: one row per person, but TC/TS get separate rows per specialty
  interface Row {
    lastName: string;
    firstName: string;
    mi: string;
    ld: boolean;
    cc: boolean;
    tc: string; // specialty number or empty
    ts: string; // specialty number or empty
    gs: boolean;
    tp: boolean;
    ctGs: boolean;
    ct: boolean;
    mh: string; // M or H
    quals: string;
  }

  const rows: Row[] = [];
  for (const emp of (employees || [])) {
    const empRoles = emp.roles || [];
    if (!emp.performs_testing && !empRoles.some(r => ["LD", "CC", "TC", "TS", "GS"].includes(r.role))) continue;

    const roleSet = new Set(empRoles.map(r => r.role));
    const tcSpecs = empRoles.filter(r => r.role === "TC" && r.specialty_number).map(r => r.specialty_number!);
    const tsSpecs = empRoles.filter(r => r.role === "TS" && r.specialty_number).map(r => r.specialty_number!);

    // If the employee has TC or TS with specialties, create one row per specialty
    const specRows: { tc: string; ts: string }[] = [];

    if (tcSpecs.length > 0 || tsSpecs.length > 0) {
      // Combine: for each specialty, show which role(s) apply
      const allSpecs = Array.from(new Set([...tcSpecs, ...tsSpecs]));
      for (const spec of allSpecs) {
        specRows.push({
          tc: tcSpecs.includes(spec) ? String(spec) : "",
          ts: tsSpecs.includes(spec) ? String(spec) : "",
        });
      }
    }

    if (specRows.length === 0) {
      // Single row (no TC/TS specialties)
      rows.push({
        lastName: emp.last_name,
        firstName: emp.first_name,
        mi: emp.middle_initial || "",
        ld: roleSet.has("LD"),
        cc: roleSet.has("CC"),
        tc: "",
        ts: "",
        gs: roleSet.has("GS"),
        tp: roleSet.has("TP") || emp.performs_testing === 1,
        ctGs: roleSet.has("CT_GS"),
        ct: roleSet.has("CT"),
        mh: emp.highest_complexity === "M" ? "M" : "H",
        quals: emp.qualifications_text || "",
      });
    } else {
      for (let i = 0; i < specRows.length; i++) {
        rows.push({
          lastName: i === 0 ? emp.last_name : "",
          firstName: i === 0 ? emp.first_name : "",
          mi: i === 0 ? (emp.middle_initial || "") : "",
          ld: i === 0 ? roleSet.has("LD") : false,
          cc: i === 0 ? roleSet.has("CC") : false,
          tc: specRows[i].tc,
          ts: specRows[i].ts,
          gs: i === 0 ? roleSet.has("GS") : false,
          tp: i === 0 ? (roleSet.has("TP") || emp.performs_testing === 1) : false,
          ctGs: i === 0 ? roleSet.has("CT_GS") : false,
          ct: i === 0 ? roleSet.has("CT") : false,
          mh: i === 0 ? (emp.highest_complexity === "M" ? "M" : "H") : "",
          quals: i === 0 ? (emp.qualifications_text || "") : "",
        });
      }
    }
  }

  const check = (v: boolean) => v ? "X" : "";
  const dataRows = rows.map(r => `
    <tr>
      <td>${esc(r.lastName)}</td>
      <td>${esc(r.firstName)}</td>
      <td class="ctr">${esc(r.mi)}</td>
      <td class="ctr">${check(r.ld)}</td>
      <td class="ctr">${check(r.cc)}</td>
      <td class="ctr">${esc(r.tc)}</td>
      <td class="ctr">${esc(r.ts)}</td>
      <td class="ctr">${check(r.gs)}</td>
      <td class="ctr">${check(r.tp)}</td>
      <td class="ctr">${check(r.ctGs)}</td>
      <td class="ctr">${check(r.ct)}</td>
      <td class="ctr">${esc(r.mh)}</td>
      <td class="quals">${esc(r.quals)}</td>
    </tr>`).join("");

  // Add empty rows to fill at least 20 total
  const emptyCount = Math.max(0, 20 - rows.length);
  const emptyRows = Array.from({ length: emptyCount }, () => `
    <tr>
      <td>&nbsp;</td><td></td><td class="ctr"></td>
      <td class="ctr"></td><td class="ctr"></td><td class="ctr"></td>
      <td class="ctr"></td><td class="ctr"></td><td class="ctr"></td>
      <td class="ctr"></td><td class="ctr"></td><td class="ctr"></td>
      <td class="quals"></td>
    </tr>`).join("");

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; font-size: 9pt; color: #1a1a1a; background: white; }
    @page { size: letter landscape; margin: 10mm 12mm 14mm 12mm; }

    .header { margin-bottom: 8px; }
    .form-title { font-size: 13pt; font-weight: 700; text-align: center; margin-bottom: 4px; }
    .form-subtitle { font-size: 8pt; text-align: center; color: #555; margin-bottom: 10px; }
    .lab-info { display: flex; gap: 20px; margin-bottom: 8px; font-size: 8.5pt; }
    .lab-info .field { display: flex; gap: 4px; }
    .lab-info .label { font-weight: 700; }

    table.cms209 { width: 100%; border-collapse: collapse; font-size: 7.5pt; margin-top: 6px; }
    table.cms209 th { background: #f0f2f5; font-weight: 700; padding: 3px 4px; border: 0.5px solid #ccc; font-size: 6.5pt; text-align: center; vertical-align: bottom; }
    table.cms209 td { padding: 2px 4px; border: 0.5px solid #ccc; vertical-align: top; }
    table.cms209 td.ctr { text-align: center; font-weight: 600; }
    table.cms209 td.quals { font-size: 6.5pt; }

    .col-header-group { text-align: center; font-weight: 700; font-size: 7pt; padding: 2px 0; }

    .specialty-legend { margin-top: 10px; font-size: 6.5pt; color: #555; columns: 3; column-gap: 16px; }
    .specialty-legend div { margin-bottom: 1px; }

    .certification { margin-top: 16px; font-size: 7.5pt; line-height: 1.5; }
    .sig-section { margin-top: 20px; display: flex; gap: 30px; }
    .sig-block { flex: 1; }
    .sig-line { border-bottom: 1px solid #1a1a1a; height: 22px; margin-bottom: 2px; }
    .sig-label { font-size: 7pt; color: #666; }

    .footer-form { margin-top: 16px; text-align: center; font-size: 7pt; color: #888; }
  </style></head><body>
    <div class="header">
      <div class="form-title">DEPARTMENT OF HEALTH AND HUMAN SERVICES</div>
      <div class="form-subtitle">CENTERS FOR MEDICARE &amp; MEDICAID SERVICES / LABORATORY PERSONNEL REPORT</div>

      <div class="lab-info">
        <div class="field"><span class="label">Laboratory Name:</span> ${esc(lab.lab_name)}</div>
        <div class="field"><span class="label">CLIA Number:</span> ${esc(lab.clia_number)}</div>
        <div class="field"><span class="label">Address:</span> ${esc(address)}</div>
      </div>
    </div>

    <table class="cms209">
      <thead>
        <tr>
          <th rowspan="2" style="width:12%">Last Name</th>
          <th rowspan="2" style="width:10%">First Name</th>
          <th rowspan="2" style="width:3%">MI</th>
          <th colspan="9" class="col-header-group">Position/Duties (Check applicable)</th>
          <th rowspan="2" style="width:3%">M/H</th>
          <th rowspan="2" style="width:20%">Qualifications</th>
        </tr>
        <tr>
          <th style="width:3%">LD</th>
          <th style="width:3%">CC</th>
          <th style="width:3%">TC</th>
          <th style="width:3%">TS</th>
          <th style="width:3%">GS</th>
          <th style="width:3%">TP</th>
          <th style="width:4%">CT/GS</th>
          <th style="width:3%">CT</th>
        </tr>
      </thead>
      <tbody>
        ${dataRows}
        ${emptyRows}
      </tbody>
    </table>

    <div class="specialty-legend">
      <div style="font-weight:700;margin-bottom:3px;column-span:all">CMS Specialty Numbers (for TC/TS columns):</div>
      ${Object.entries(specialties).map(([n, name]) => `<div>${n} = ${name}</div>`).join("")}
    </div>

    <div class="certification">
      <strong>Certification:</strong> I certify that the information provided on this form is accurate and complete to the best of my knowledge. I understand that this information is required for compliance with CLIA regulations (42 CFR Part 493) and that falsification of this information may result in sanctions.
    </div>

    <div class="sig-section">
      <div class="sig-block">
        <div class="sig-line"></div>
        <div class="sig-label">Laboratory Director or Designee Signature</div>
      </div>
      <div class="sig-block">
        <div class="sig-line"></div>
        <div class="sig-label">Printed Name</div>
      </div>
      <div class="sig-block" style="flex:0 0 25%">
        <div class="sig-line"></div>
        <div class="sig-label">Date</div>
      </div>
    </div>

    <div class="footer-form">FORM CMS-209 (09/2025)</div>
  </body></html>`;
}

// One printed line. Two layouts, chosen per organization (server/cms209Layout.ts):
//   - per_person, the default: a person gets one line (Michael 2026-12-24: "I have inspected hundreds of these and have never
//     received them in this format", after the 12/23 one-line-per-position layout). Lines are added only for each TC/TS
//     specialty, as the form's own example shows (John Smith: TC 8 on one line, TS 1 on the next); a TC and a TS on the same
//     specialty share a line. The name and every other position box ride the person's first line.
//   - per_position (an organization's setting; Lifepoint Health, Michael 2026-12-24: "match their 209 to the email layout";
//     FORM CMS-209 (09/2025) item 4: "Use a separate line for personnel holding more than one CLIA position"): each line
//     holds exactly one CLIA position, a TC or TS one line per specialty, the name on the person's first line only.
// M or H prints on every line in both.
interface CMS209Row { name: string; ld: boolean; cc: boolean; tc: string; ts: string; gs: boolean; tp: boolean; ctGs: boolean; ct: boolean; mh: string; }

const CMS209_CLIA_ROLES = CMS209_POSITIONS;

function cms209FmtName(e: { last_name: string; first_name: string; middle_initial?: string | null }): string {
  return `${e.last_name}, ${e.first_name}${e.middle_initial ? " " + e.middle_initial : ""}`;
}

// One employee's lines in the given layout (per_person when none is given). M or H is the person's highest level of
// qualification (item 4: "Indicate each individual's highest level of qualification"), on each of their lines.
export function buildEmployeeRows(emp: CMS209Input["employees"][number], layout: Cms209Layout = "per_person"): CMS209Row[] {
  return layout === "per_position" ? buildEmployeeRowsPerPosition(emp) : buildEmployeeRowsPerPerson(emp);
}

// per_position (#2095, d463d8b1, unchanged): one line per position, in the form's column order: LD, CC, each TC (specialty
// ascending), each TS (ascending), GS, TP, CT/GS, CT. A TC and a TS on the same specialty are two lines.
function buildEmployeeRowsPerPosition(emp: CMS209Input["employees"][number]): CMS209Row[] {
  const empRoles = emp.roles || [];
  const roleSet = new Set(empRoles.map(r => r.role));
  // Appears on the 209 only if the director assigned a CLIA position (as per_person).
  if (!CMS209_CLIA_ROLES.some(role => roleSet.has(role))) return [];
  const specsOf = (role: string) => Array.from(new Set(empRoles.filter(r => r.role === role && r.specialty_number).map(r => r.specialty_number!))).sort((a, b) => a - b);
  const name = cms209FmtName(emp);
  const mh = emp.highest_complexity === "M" ? "M" : "H";
  const blank: CMS209Row = { name: "", ld: false, cc: false, tc: "", ts: "", gs: false, tp: false, ctGs: false, ct: false, mh };
  const lines: CMS209Row[] = [];
  if (roleSet.has("LD")) lines.push({ ...blank, ld: true });
  if (roleSet.has("CC")) lines.push({ ...blank, cc: true });
  for (const s of specsOf("TC")) lines.push({ ...blank, tc: String(s) });
  for (const s of specsOf("TS")) lines.push({ ...blank, ts: String(s) });
  if (roleSet.has("GS")) lines.push({ ...blank, gs: true });
  // TP only when the TP position is assigned, never from performs_testing (as per_person; fixed 2026-10-03).
  if (roleSet.has("TP")) lines.push({ ...blank, tp: true });
  if (roleSet.has("CT_GS")) lines.push({ ...blank, ctGs: true });
  if (roleSet.has("CT")) lines.push({ ...blank, ct: true });
  // A person whose only positions are a TC or TS with no specialty yet still gets their line, blank, and the readiness
  // banner names the missing number (cms209Gaps).
  if (!lines.length) lines.push({ ...blank });
  lines[0] = { ...lines[0], name };
  return lines;
}

// per_person (#2097, 3874b285): a single line, unless they hold TC/TS specialties, in which case one line per specialty
// number (ascending), TC and TS on the same number on the same line, the name and the LD, CC, GS, TP, CT/GS and CT boxes on
// the first line.
function buildEmployeeRowsPerPerson(emp: CMS209Input["employees"][number]): CMS209Row[] {
  const empRoles = emp.roles || [];
  const roleSet = new Set(empRoles.map(r => r.role));
  // Appears on the 209 only if the director assigned a CLIA position. Dropped the
  // old performs_testing-based inclusion: it placed un-designated staff on the form.
  if (!CMS209_CLIA_ROLES.some(role => roleSet.has(role))) return [];
  const specsOf = (role: string) => empRoles.filter(r => r.role === role && r.specialty_number).map(r => r.specialty_number!);
  const tcSpecs = specsOf("TC"), tsSpecs = specsOf("TS");
  const specs = Array.from(new Set([...tcSpecs, ...tsSpecs])).sort((a, b) => a - b);
  const mh = emp.highest_complexity === "M" ? "M" : "H";
  // TP prints only when the TP position is explicitly assigned. performs_testing is
  // a roster attribute, not a CLIA position, so it never derives TP (deriving it put
  // un-designated staff on the form as Testing Personnel). Fixed 2026-10-03.
  const first: CMS209Row = {
    name: cms209FmtName(emp), ld: roleSet.has("LD"), cc: roleSet.has("CC"), tc: "", ts: "", gs: roleSet.has("GS"),
    tp: roleSet.has("TP"), ctGs: roleSet.has("CT_GS"), ct: roleSet.has("CT"), mh,
  };
  // A person whose only positions are a TC or TS with no specialty yet still gets their line, blank, and the readiness
  // banner names the missing number (cms209Gaps).
  if (!specs.length) return [first];
  const blank: CMS209Row = { name: "", ld: false, cc: false, tc: "", ts: "", gs: false, tp: false, ctGs: false, ct: false, mh };
  return specs.map((spec, i) => ({
    ...(i === 0 ? first : blank),
    tc: tcSpecs.includes(spec) ? String(spec) : "",
    ts: tsSpecs.includes(spec) ? String(spec) : "",
  }));
}

// Person-BLOCKS, medical director first. Each block is one person's rows and is
// kept together on a single page (never split across a page boundary). The LD is
// forced to the first block so it is always the first line of the first page.
// Array.prototype.sort is stable in V8, so non-LD order is otherwise preserved.
function buildCMS209Blocks(input: CMS209Input): CMS209Row[][] {
  const emps = [...(input.employees || [])];
  const isLD = (e: CMS209Input["employees"][number]) => (e.roles || []).some(r => r.role === "LD");
  emps.sort((a, b) => (isLD(a) === isLD(b) ? 0 : isLD(a) ? -1 : 1));
  return emps.map((e) => buildEmployeeRows(e, input.layout ?? "per_person")).filter(b => b.length > 0);
}

// The designated medical director ALWAYS carries the LD designation on the 209.
// Priority: (1) an employee who already holds the LD role; else (2) reconcile the
// lab-designated MD onto the matching roster employee (by name) and give them LD;
// else (3) synthesize a minimal LD-only row so the director still appears with LD
// even when they are not on the VeritaStaff roster. Returns the model so the row
// logic is unit-testable (scripts/verify-cms209-personnel.mjs) without rendering.
// Only one person may be listed as the laboratory director (item 4): withOneDirector (server/cms209Roles.ts) keeps LD for
// the designated medical director when more than one person holds it, and the readiness banner names the others.
export function cms209Model(input: CMS209Input): { directorName: string; blocks: CMS209Row[][] } {
  const mdName = (input.medicalDirectorName || "").trim();
  let employees = withOneDirector(input.employees || [], mdName).employees;
  let directorName = "";
  const rosterLD = employees.find((e) => (e.roles || []).some((r) => r.role === "LD"));
  if (rosterLD) {
    directorName = cms209FmtName(rosterLD);
  } else if (mdName) {
    const key = cms209NameTokens(mdName);
    const idx = key ? employees.findIndex((e) => cms209NameTokens(`${e.first_name} ${e.last_name}`) === key) : -1;
    if (idx >= 0) {
      employees = employees.map((e, i) => (i === idx ? { ...e, roles: [...(e.roles || []), { role: "LD", specialty_number: null }] } : e));
      directorName = cms209FmtName(employees[idx]);
    } else {
      directorName = mdName;
    }
  }
  const blocks = buildCMS209Blocks({ ...input, employees });
  if (mdName && !employees.some((e) => (e.roles || []).some((r) => r.role === "LD"))) {
    // MD is designated but not on the roster: prepend a synthetic LD-only row.
    blocks.unshift([{ name: mdName, ld: true, cc: false, tc: "", ts: "", gs: false, tp: false, ctGs: false, ct: false, mh: "" }]);
  }
  return { directorName, blocks };
}

// Pack person-blocks into pages of CAP rows WITHOUT splitting a block. A block
// that will not fit in the space remaining on the current page starts a fresh
// page (the current page simply keeps blank rows). The only forced split is a
// single person whose own block exceeds a full page (e.g. an entire-lab TS with
// more than CAP specialties) — unavoidable, and chunked across pages.
function paginateCMS209Blocks(blocks: CMS209Row[][], cap: number): CMS209Row[][] {
  const pages: CMS209Row[][] = [];
  let cur: CMS209Row[] = [];
  for (const block of blocks) {
    if (block.length > cap) {
      if (cur.length) { pages.push(cur); cur = []; }
      for (let i = 0; i < block.length; i += cap) pages.push(block.slice(i, i + cap));
      continue;
    }
    if (cur.length + block.length > cap) { pages.push(cur); cur = []; }
    cur.push(...block);
  }
  if (cur.length) pages.push(cur);
  if (!pages.length) pages.push([]);
  return pages;
}

// The template's field names for one of its 14 lines. Government form field-name quirks: LD row1 has no "1";
// CC/TC/TS/CT-GS/CT use two spaces; GS/TP one; M OR H uses a capital "Row". Row 7's GS box is named "CG1 row7" (it sits
// in the GS column; no "GS1 row7" exists), so a GS on row 7 never printed before 2026-12-23. The fill below reads only
// these names; scripts/verify-cms209-personnel.mjs checks every one is on the template.
export const CMS209_ROWS_PER_SHEET = 14;
export function cms209RowFields(n: number) {
  return {
    name: `EMPLOYEE NAMES ${n}`,
    ld: n === 1 ? "LD row1" : `LD1 row${n}`,
    cc: `CC1  row${n}`,
    tc: `TC1  row${n}`,
    ts: `TS1  row${n}`,
    gs: n === 7 ? "CG1 row7" : `GS1 row${n}`,
    tp: `TP1 row${n}`,
    ctGs: `CT/GS1  row${n}`,
    ct: `CT1  row${n}`,
    mh: `M OR H Row${n}`,
  };
}

// Fills the OFFICIAL fillable CMS-209 AcroForm (server/data/cms-209-template.pdf).
// On the real form TC and TS are TEXT fields holding the CMS specialty number
// (per the form's own instruction). Personnel never bleed across pages: each
// person's rows stay together, and the form page is replicated as many times as
// needed (its own instruction: "Copy this page and attach continuation sheets").
// Each page is a fresh template copy, filled then FLATTENED before stacking, so
// same-named AcroForm fields on different pages cannot collide. The specialty
// list (template page 2) is appended once at the end. No vendor banner on the
// federal form, so licenseCtx is unused.
export async function generateCMS209PDF(input: CMS209Input, _licenseCtx?: Partial<LicenseContext> | null): Promise<Buffer> {
  const { PDFDocument, StandardFonts, PDFName } = await import("pdf-lib");
  const templatePath = [
    _teaResolve(process.cwd(), "dist", "data", "cms-209-template.pdf"),
    _teaResolve(process.cwd(), "server", "data", "cms-209-template.pdf"),
  ].find((p) => _teaExistsSync(p));
  if (!templatePath) throw new Error("CMS-209 template not found (server/data/cms-209-template.pdf)");
  const templateBytes = _teaReadFileSync(templatePath);

  const { lab } = input;
  const { directorName, blocks } = cms209Model(input);
  const pages = paginateCMS209Blocks(blocks, CMS209_ROWS_PER_SHEET);
  const total = pages.length;

  const out = await PDFDocument.create();
  for (let p = 0; p < total; p++) {
    const tmp = await PDFDocument.load(templateBytes);
    const form = tmp.getForm();
    const setText = (name: string, val: string) => { try { form.getTextField(name).setText(val); } catch { /* field absent on template */ } };
    const check = (name: string) => { try { form.getCheckBox(name).check(); } catch { /* field absent on template */ } };

    // Header repeats on every sheet (each continuation sheet is a full copy).
    setText("1 LABORATORY NAME", lab.lab_name || "");
    setText("2 CLIA IDENTIFICATION NUMBER", lab.clia_number || "");
    setText("3 LABORATORY ADDRESS NUMBER AND STREET", lab.lab_address_street || "");
    setText("CITY", lab.lab_address_city || "");
    setText("STATE", lab.lab_address_state || "");
    setText("ZIP CODE", lab.lab_address_zip || "");
    if (directorName) setText("Printed name of laboratory director", directorName);

    pages[p].forEach((r, idx) => {
      const f = cms209RowFields(idx + 1);
      if (r.name) setText(f.name, r.name);
      if (r.ld) check(f.ld);
      if (r.cc) check(f.cc);
      if (r.tc) setText(f.tc, r.tc);
      if (r.ts) setText(f.ts, r.ts);
      if (r.gs) check(f.gs);
      if (r.tp) check(f.tp);
      if (r.ctGs) check(f.ctGs);
      if (r.ct) check(f.ct);
      if (r.mh) setText(f.mh, r.mh);
    });
    if (p < total - 1) check("Check Box6"); // "additional space needed" on every sheet but the last

    // Fill the form's own "IF CONTINUATION SHEET PAGE __ OF __" footer blanks.
    const font = await tmp.embedFont(StandardFonts.Helvetica);
    const pg = tmp.getPage(0);
    const y = pg.getHeight() - 767; // footer baseline (page is 792 tall)
    pg.drawText(String(p + 1), { x: 538, y, size: 9, font });
    pg.drawText(String(total), { x: 565, y, size: 9, font });

    form.flatten(); // bake values into page content so stacked pages don't share fields
    const [copied] = await out.copyPages(tmp, [0]);
    // flatten leaves one stray widget annotation whose parent field ref is now
    // dangling; the appearance is already baked into the page content, so drop
    // the leftover annotations to keep the output xref clean (no Adobe repair).
    copied.node.set(PDFName.of("Annots"), out.context.obj([]));
    out.addPage(copied);
  }

  // Specialty-number reference (template page 2) once at the end.
  const specSrc = await PDFDocument.load(templateBytes);
  const [specPage] = await out.copyPages(specSrc, [1]);
  out.addPage(specPage);

  return stampPdfAuthor(Buffer.from(await out.save()));
}

// ─── VeritaPT PDF ────────────────────────────────────────────────────────────

interface VeritaPTPDFData {
  labName: string;
  cliaNumber: string;
  generatedAt: string;
  summary: { totalEnrollments: number; eventsThisYear: number; passRate: number; openCorrectiveActions: number };
  enrollments: Array<{ analyte: string; specialty: string; pt_provider: string; program_code: string | null; enrollment_year: number; status: string }>;
  events: Array<{ analyte: string; event_id: string | null; event_date: string; your_result: number | null; peer_mean: number | null; sdi: number | null; pass_fail: string; notes: string | null }>;
  correctiveActions: Array<{ analyte: string; event_date: string; root_cause: string | null; corrective_action: string; status: string; verified_by: string | null }>;
}

function buildVeritaPTPDFHTML(data: VeritaPTPDFData): string {
  const teal = "#01696F";

  const enrollmentRows = data.enrollments.map(e => `
    <tr>
      <td>${e.analyte}</td>
      <td>${e.specialty}</td>
      <td>${e.pt_provider}</td>
      <td>${e.program_code || "-"}</td>
      <td>${e.enrollment_year}</td>
      <td class="ctr">${e.status.charAt(0).toUpperCase() + e.status.slice(1)}</td>
    </tr>`).join("");

  const eventRows = data.events.map(e => `
    <tr>
      <td>${e.event_date}</td>
      <td>${e.analyte}</td>
      <td>${e.event_id || "-"}</td>
      <td class="ctr">${e.your_result != null ? e.your_result : "-"}</td>
      <td class="ctr">${e.peer_mean != null ? e.peer_mean : "-"}</td>
      <td class="ctr">${e.sdi != null ? Number(e.sdi).toFixed(2) : "-"}</td>
      <td class="ctr" style="font-weight:700; color:${e.pass_fail === "pass" ? "#166534" : e.pass_fail === "fail" ? "#991b1b" : "#6b7280"}">${e.pass_fail.toUpperCase()}</td>
    </tr>`).join("");

  const caRows = data.correctiveActions.map(ca => `
    <tr>
      <td>${ca.analyte}</td>
      <td>${ca.event_date}</td>
      <td>${ca.root_cause || "-"}</td>
      <td>${ca.corrective_action}</td>
      <td class="ctr">${ca.status.charAt(0).toUpperCase() + ca.status.slice(1)}</td>
      <td>${ca.verified_by || "-"}</td>
    </tr>`).join("");

  const caSection = data.correctiveActions.length > 0 ? `
    <h2>Corrective Actions</h2>
    <table>
      <thead><tr>
        <th>Analyte</th><th>Event Date</th><th>Root Cause</th><th>Corrective Action</th><th class="ctr">Status</th><th>Verified By</th>
      </tr></thead>
      <tbody>${caRows}</tbody>
    </table>` : "";

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    * { margin:0; padding:0; box-sizing:border-box; }
    body { font-family:'Helvetica Neue',Helvetica,Arial,sans-serif; font-size:9.5pt; color:#1a1a1a; background:white; }
    @page { size:letter; margin:14mm 15mm 20mm 15mm; }
    .page-header { border-bottom:3px solid ${teal}; padding-bottom:8px; margin-bottom:14px; }
    .page-header-top { display:flex; justify-content:space-between; align-items:flex-end; }
    .page-title { font-size:15pt; font-weight:700; color:${teal}; }
    .page-subtitle { font-size:9pt; color:#555; margin-top:2px; }
    .lab-block { text-align:right; font-size:8pt; color:#555; line-height:1.4; }
    .lab-block strong { color:#1a1a1a; }
    .kpi-row { display:flex; gap:12px; margin-bottom:16px; }
    .kpi-card { flex:1; border:1px solid #e5e7eb; border-radius:6px; padding:10px 12px; text-align:center; }
    .kpi-val { font-size:18pt; font-weight:700; color:${teal}; }
    .kpi-label { font-size:7.5pt; color:#6b7280; margin-top:2px; }
    h2 { font-size:11pt; font-weight:700; color:${teal}; margin:16px 0 8px 0; border-bottom:1px solid #e5e7eb; padding-bottom:4px; break-after:avoid; page-break-after:avoid; }
    table { width:100%; border-collapse:collapse; font-size:8.5pt; margin-bottom:10px; }
    table thead tr { background:${teal}; color:white; }
    table thead th { padding:5px 7px; text-align:left; font-weight:600; font-size:8pt; }
    table thead th.ctr { text-align:center; }
    table tbody tr:nth-child(even) { background:#f9fafb; }
    table tbody td { padding:4px 7px; border-bottom:1px solid #e5e7eb; vertical-align:top; }
    table tbody td.ctr { text-align:center; }
    .footer-note { margin-top:20px; padding:10px 12px; border:1px solid #e5e7eb; border-radius:4px; background:#f9fafb; font-size:7.5pt; color:#555; line-height:1.5; }
  </style></head><body>
    <div class="page-header">
      <div class="page-header-top">
        <div>
          <div class="page-title">VeritaPT\u2122 - Proficiency Testing Summary Report</div>
          <div class="page-subtitle">VeritaAssure\u00AE Platform | Veritas Lab Services, LLC</div>
        </div>
        <div class="lab-block">
          <strong>${data.labName || "Laboratory Name Not Configured"}</strong><br>
          CLIA: ${data.cliaNumber || "Not on file - enter in account settings"}<br>
          Generated: ${data.generatedAt}
        </div>
      </div>
    </div>

    <div class="kpi-row">
      <div class="kpi-card"><div class="kpi-val">${data.summary.totalEnrollments}</div><div class="kpi-label">Active Enrollments</div></div>
      <div class="kpi-card"><div class="kpi-val">${data.summary.eventsThisYear}</div><div class="kpi-label">Events This Year</div></div>
      <div class="kpi-card"><div class="kpi-val">${data.summary.passRate.toFixed(1)}%</div><div class="kpi-label">Pass Rate</div></div>
      <div class="kpi-card"><div class="kpi-val" style="color:${data.summary.openCorrectiveActions > 0 ? "#991b1b" : "#01696F"}">${data.summary.openCorrectiveActions}</div><div class="kpi-label">Open Corrective Actions</div></div>
    </div>

    <h2>PT Enrollments</h2>
    <table>
      <thead><tr>
        <th>Analyte</th><th>Specialty</th><th>PT Provider</th><th>Program Code</th><th>Year</th><th class="ctr">Status</th>
      </tr></thead>
      <tbody>${enrollmentRows || "<tr><td colspan='6' style='text-align:center;color:#6b7280'>No enrollments recorded</td></tr>"}</tbody>
    </table>

    <h2>PT Survey Events</h2>
    <table>
      <thead><tr>
        <th>Date</th><th>Analyte</th><th>Event ID</th><th class="ctr">Your Result</th><th class="ctr">Peer Mean</th><th class="ctr">SDI</th><th class="ctr">Result</th>
      </tr></thead>
      <tbody>${eventRows || "<tr><td colspan='7' style='text-align:center;color:#6b7280'>No events recorded</td></tr>"}</tbody>
    </table>

    ${caSection}

    <div class="footer-note">
      Final approval and clinical determination must be made by the laboratory director or designee.<br>
      VeritaPT\u2122 is a component of VeritaAssure\u00AE | Veritas Lab Services, LLC | veritaslabservices.com
    </div>
  </body></html>`;
}

// Running footer for the VeritaPT proficiency-testing report. Same class of fix
// as VeritaPolicy: the generator passed "" here, so the running footer held only
// the license band (no brand line, no page numbers, nothing on overflow pages).
// The in-body .footer-note is KEPT (it carries the required "Final approval..."
// determination line + attribution); this adds the per-page CLAUDE.md Sec 5
// footer. Hyphen (not em-dash) matches FOOTER_TEMPLATE + Sec 3.
const VERITAPT_FOOTER_TEMPLATE = `
<div style="width:100%;padding:0 15mm;box-sizing:border-box;font-family:Helvetica,Arial,sans-serif">
  <div style="border-top:1px solid #d2d7dc;padding-top:3px">
    <div style="font-size:6px;color:#a0a0a0;line-height:1.4">VeritaPT&trade; tracks proficiency-testing performance. Results require interpretation by a licensed medical director or designee and do not constitute medical advice.</div>
    <div style="display:flex;justify-content:space-between;font-size:7px;color:#646e78;margin-top:2px">
      <span>VeritaAssure&reg; | VeritaPT&trade; | Confidential - For Internal Lab Use Only</span>
      <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
    </div>
  </div>
</div>`;

export async function generateVeritaPTPDF(data: VeritaPTPDFData, licenseCtx?: Partial<LicenseContext> | null): Promise<Buffer> {
  const html = buildVeritaPTPDFHTML(data);
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const stamped = applyLicenseToPuppeteer(html, VERITAPT_FOOTER_TEMPLATE, licenseCtx);
    await setPdfContent(page, stamped.html);
    const pdfBuffer = await page.pdf({
      format: "Letter",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: stamped.footerTemplate,
      margin: { top: "14mm", right: "15mm", bottom: "16mm", left: "15mm" },
    });
    return stampPdfAuthor(pdfBuffer);
  } finally {
    await page.close();
  }
}

// ─── VeritaPolicy™ PDF ────────────────────────────────────────────────────────

interface VeritaPolicyPDFInput {
  lab: { lab_name?: string | null; clia_number?: string | null };
  settings: any;
  // What the tracker screen shows (server/veritapolicyTracker.ts).
  rows: VeritaPolicyTrackerRow[];
  summary: ReturnType<typeof veritaPolicyTrackerSummary>;
  aoLabel: string;
}

function escHtml(s: string | null | undefined): string {
  if (!s) return "";
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildVeritaPolicyPDFHTML(input: VeritaPolicyPDFInput): string {
  const { lab, settings, rows, summary, aoLabel } = input;

  const labName = escHtml(lab?.lab_name || "Laboratory");
  const cliaRaw = lab?.clia_number || "";
  const clia = cliaRaw ? escHtml(cliaRaw) : "Not on file - enter in account settings";
  const dateGen = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

  // The header line on the tracker screen: "<total> policies (<accreditors>)".
  const subtitleText = `${summary.total} policies (${escHtml(aoLabel)})`;
  const { applicable, complete, in_progress: inProgress, not_started: notStarted, na, score } = summary;

  // Group by Section, in order of first appearance, as the screen does.
  const sections = new Map<string, VeritaPolicyTrackerRow[]>();
  for (const r of rows) {
    if (!sections.has(r.section)) sections.set(r.section, []);
    sections.get(r.section)!.push(r);
  }

  function statusColor(s: string) {
    if (s === "complete") return "#437A22";
    if (s === "in_progress") return "#964219";
    return "#7A7974";
  }
  function statusLabel(s: string) {
    if (s === "complete") return "Complete";
    if (s === "in_progress") return "In Progress";
    if (s === "na") return "N/A";
    return "Not Started";
  }

  const sectionBlocks = Array.from(sections.entries()).map(([section, sectionRows]) => {
    const tableRows = sectionRows.map((r) => {
      const rowStyle = r.is_na ? "opacity: 0.55;" : "";
      const nameStyle = r.is_na ? "text-decoration: line-through;" : "";
      const citations = [{ label: "CFR", value: r.cfr_citations }, ...(r.ao_citations || [])].filter((c) => c.value)
        .map((c) => `<div><strong>${escHtml(c.label)}</strong> ${escHtml(c.value)}</div>`).join("");
      const ourName = r.our_policy_name ? escHtml(r.our_policy_name) : "<em style=\"color:#999\">Not entered</em>";
      return `
        <tr data-policy-id="${escHtml(r.policy_id)}" data-status="${escHtml(r.status)}" style="${rowStyle}">
          <td style="font-family:monospace;font-size:7pt">${r.is_custom ? "Custom" : escHtml(r.policy_id)}</td>
          <td style="${nameStyle}">${escHtml(r.policy_name)}</td>
          <td class="cite">${citations || "<em style=\"color:#999\">No citations</em>"}</td>
          <td style="text-align:center"><span style="color:${statusColor(r.status)};font-weight:700">${statusLabel(r.status)}</span></td>
          <td>${ourName}</td>
        </tr>`;
    }).join("");

    return `
      <div class="section-block">
        <div class="section-header">${escHtml(section)} (${sectionRows.length})</div>
        <table class="req-table">
          <thead>
            <tr>
              <th style="width:7%">ID</th>
              <th style="width:27%">Policy</th>
              <th style="width:32%">Citations</th>
              <th style="width:11%;text-align:center">Status</th>
              <th style="width:23%">Our Policy Name</th>
            </tr>
          </thead>
          <tbody>${tableRows}</tbody>
        </table>
      </div>`;
  }).join("");

  // The one lab setting the tracker screen saves.
  const independent = !!settings?.is_independent;

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
* { margin: 0; padding: 0; box-sizing: border-box; }
body { font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; font-size: 9pt; color: #1a1a1a; background: white; }

/* Page 1 only styles. No min-height here: at 100vh the license band pushed page 1 over and printed a blank page 2. */
.page-break { page-break-before: always; }

h1.report-title { font-size: 18pt; font-weight: 700; color: #01696F; margin-bottom: 2px; }
h2.report-subtitle { font-size: 10pt; font-weight: 400; color: #555; margin-bottom: 0; }

.header-block { border-bottom: 2px solid #01696F; padding-bottom: 10px; margin-bottom: 16px; }
.meta-row { display: flex; gap: 20px; font-size: 8pt; color: #555; margin-top: 6px; flex-wrap: wrap; }
.meta-row span { display: flex; gap: 4px; }
.meta-row strong { color: #1a1a1a; }

/* Score box */
.score-section { display: flex; gap: 16px; margin-bottom: 16px; align-items: flex-start; }
.score-circle { text-align: center; flex-shrink: 0; }
.score-num { font-size: 28pt; font-weight: 700; color: #01696F; line-height: 1; }
.score-label { font-size: 7pt; color: #888; text-transform: uppercase; letter-spacing: 0.5px; }

.stat-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; flex: 1; }
.stat-box { border: 1px solid #D0D0D0; border-radius: 6px; padding: 8px 10px; text-align: center; }
.stat-val { font-size: 18pt; font-weight: 700; }
.stat-lbl { font-size: 7pt; color: #888; margin-top: 2px; }
.stat-complete .stat-val { color: #437A22; }
.stat-progress .stat-val { color: #964219; }
.stat-ns .stat-val { color: #7A7974; }
.stat-total .stat-val { color: #01696F; }

/* Summary table */
.summary-table { width: 100%; border-collapse: collapse; font-size: 8pt; margin-bottom: 14px; }
.summary-table th { background: #01696F; color: white; font-weight: 700; padding: 4px 8px; text-align: center; }
.summary-table td { padding: 3px 8px; border: 0.5px solid #D0D0D0; text-align: center; font-weight: 600; }
.summary-table tr:nth-child(even) td { background: #EBF3F8; }

/* Lab settings */
.service-table { width: 100%; border-collapse: collapse; font-size: 8pt; margin-bottom: 14px; }
.service-table th { background: #01696F; color: white; font-weight: 700; padding: 3px 8px; text-align: left; }
.service-table td { padding: 3px 8px; border: 0.5px solid #D0D0D0; }
.service-table tr:nth-child(even) td { background: #EBF3F8; }

/* Signature */
.sig-block { border: 1px solid #D0D0D0; border-radius: 6px; padding: 14px 16px; margin-top: 20px; background: #fafafa; }
.sig-title { font-size: 9pt; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; color: #01696F; border-bottom: 1px solid #D0D0D0; padding-bottom: 8px; margin-bottom: 12px; }
.sig-row { display: flex; gap: 16px; margin-bottom: 10px; }
.sig-field { flex: 1; }
.sig-line { border-bottom: 1px solid #1a1a1a; height: 22px; margin-bottom: 2px; }
.sig-lbl { font-size: 7pt; color: #888; }
.check-row { display: flex; gap: 24px; margin-bottom: 12px; }
.check-item { display: flex; align-items: center; gap: 6px; font-size: 8.5pt; }
.check-box { width: 14px; height: 14px; border: 1px solid #888; display: inline-block; }

/* Section blocks */
.section-block { margin-bottom: 18px; }
.section-header { font-size: 9pt; font-weight: 700; color: white; background: #01696F; padding: 5px 8px; border-radius: 3px 3px 0 0; margin-bottom: 0; break-after: avoid; page-break-after: avoid; }

/* Policy table */
.req-table { width: 100%; border-collapse: collapse; font-size: 7.5pt; }
.req-table th { background: #4a9a9f; color: white; font-weight: 600; padding: 3px 6px; text-align: left; font-size: 7pt; }
.req-table td { padding: 3px 6px; border-bottom: 0.5px solid #D0D0D0; vertical-align: top; }
.req-table tr { break-inside: avoid; page-break-inside: avoid; }
.req-table tr:nth-child(even) td { background: #EBF3F8; }
.req-table tr:nth-child(odd) td { background: #FFFFFF; }
.req-table td.cite { font-size: 6.5pt; color: #444; }
.req-table td.cite strong { color: #01696F; }
</style>
</head>
<body>

<!-- PAGE 1: Summary + Signature -->
<div class="page1">
  <div class="header-block">
    <h1 class="report-title">VeritaDC&#8482; Compliance Report</h1>
    <h2 class="report-subtitle">Laboratory Policy Tracker - ${subtitleText}</h2>
    <div class="meta-row">
      <span><strong>Laboratory:</strong> ${labName}</span>
      <span><strong>CLIA:</strong> ${clia}</span>
      <span><strong>Generated:</strong> ${dateGen}</span>
    </div>
  </div>

  <!-- Score + Stat boxes -->
  <div class="score-section">
    <div class="score-circle">
      <div class="score-num">${score}%</div>
      <div class="score-label">Readiness</div>
    </div>
    <div class="stat-grid">
      <div class="stat-box stat-total">
        <div class="stat-val">${applicable}</div>
        <div class="stat-lbl">Total Applicable</div>
      </div>
      <div class="stat-box stat-complete">
        <div class="stat-val">${complete}</div>
        <div class="stat-lbl">Complete</div>
      </div>
      <div class="stat-box stat-progress">
        <div class="stat-val">${inProgress}</div>
        <div class="stat-lbl">In Progress</div>
      </div>
      <div class="stat-box stat-ns">
        <div class="stat-val">${notStarted}</div>
        <div class="stat-lbl">Not Started</div>
      </div>
    </div>
  </div>

  <!-- Summary table -->
  <table class="summary-table">
    <thead>
      <tr>
        <th>Total Applicable</th>
        <th>Complete</th>
        <th>In Progress</th>
        <th>Not Started</th>
        <th>N/A (Excluded)</th>
        <th>Readiness Score</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td>${applicable}</td>
        <td style="color:#437A22">${complete}</td>
        <td style="color:#964219">${inProgress}</td>
        <td style="color:#7A7974">${notStarted}</td>
        <td>${na}</td>
        <td style="color:#01696F">${score}%</td>
      </tr>
    </tbody>
  </table>

  <!-- Lab settings -->
  <div style="font-size:8.5pt;font-weight:700;margin-bottom:6px;color:#1a1a1a">Lab Settings</div>
  <table class="service-table">
    <thead>
      <tr>
        <th style="width:70%">Setting</th>
        <th style="width:30%;text-align:center">Active</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td>Independent Laboratory</td>
        <td style="text-align:center;color:${independent ? "#437A22" : "#7A7974"};font-weight:700">${independent ? "Yes" : "No"}</td>
      </tr>
    </tbody>
  </table>

  <!-- Signature block -->
  <div class="sig-block">
    <div class="sig-title">LABORATORY DIRECTOR OR DESIGNEE REVIEW</div>
    <div style="font-size:8pt;margin-bottom:10px">
      Final approval and clinical determination must be made by the laboratory director or designee. Review this report and indicate your determination below.
    </div>
    <div class="check-row">
      <div class="check-item"><span class="check-box"></span> Accepted - Readiness status reviewed and approved</div>
      <div class="check-item"><span class="check-box"></span> Not Accepted - Corrective action required</div>
    </div>
    <div class="sig-row">
      <div class="sig-field" style="flex:2">
        <div class="sig-line"></div>
        <div class="sig-lbl">Print Name</div>
      </div>
      <div class="sig-field" style="flex:1">
        <div class="sig-line"></div>
        <div class="sig-lbl">Initials</div>
      </div>
      <div class="sig-field" style="flex:1">
        <div class="sig-line"></div>
        <div class="sig-lbl">Date</div>
      </div>
    </div>
    <div class="sig-row">
      <div class="sig-field" style="flex:2">
        <div class="sig-line"></div>
        <div class="sig-lbl">Signature</div>
      </div>
      <div class="sig-field" style="flex:2">
        <div class="sig-line"></div>
        <div class="sig-lbl">Title</div>
      </div>
    </div>
  </div>

</div>

<!-- PAGE 2+: Policies by Section -->
<div class="page-break">
  <div class="header-block">
    <h1 class="report-title">VeritaDC&#8482; - Policies by Section</h1>
    <div class="meta-row">
      <span><strong>Laboratory:</strong> ${labName}</span>
      <span><strong>CLIA:</strong> ${clia}</span>
      <span><strong>Generated:</strong> ${dateGen}</span>
    </div>
  </div>

  ${sectionBlocks}

</div>

</body>
</html>`;
}

// Running footer for the VeritaPolicy readiness PDF. Mirrors FOOTER_TEMPLATE but
// names the VeritaPolicy module and carries "Page X of Y" so EVERY page (incl.
// requirements-table overflow pages) gets the CLAUDE.md Sec 5 footer. Previously
// the generator passed "" here, so the running footer held only the license band
// (no brand line, no page numbers); the only brand text was 3 in-body .footer-line
// divs that never paginated. Hyphen (not em-dash) matches FOOTER_TEMPLATE + Sec 3.
const VERITAPOLICY_FOOTER_TEMPLATE = `
<div style="width:100%;padding:0 15mm;box-sizing:border-box;font-family:Helvetica,Arial,sans-serif">
  <div style="border-top:1px solid #d2d7dc;padding-top:3px">
    <div style="font-size:6px;color:#a0a0a0;line-height:1.4">VeritaDC&trade; organizes accreditation policy requirements. It does not constitute legal or regulatory advice; the laboratory director or designee is responsible for final policy adoption.</div>
    <div style="display:flex;justify-content:space-between;font-size:7px;color:#646e78;margin-top:2px">
      <span>VeritaAssure&reg; | VeritaDC&trade; | Confidential - For Internal Lab Use Only</span>
      <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
    </div>
  </div>
</div>`;

export async function generateVeritaPolicyPDF(input: VeritaPolicyPDFInput, licenseCtx?: Partial<LicenseContext> | null): Promise<Buffer> {
  const html = buildVeritaPolicyPDFHTML(input);
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const stamped = applyLicenseToPuppeteer(html, VERITAPOLICY_FOOTER_TEMPLATE, licenseCtx);
    await setPdfContent(page, stamped.html);
    const pdfBuffer = await page.pdf({
      format: "Letter",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: stamped.footerTemplate,
      margin: { top: "14mm", right: "15mm", bottom: "16mm", left: "15mm" },
    });
    return stampPdfAuthor(pdfBuffer);
  } finally {
    await page.close();
  }
}

// ─── VeritaResponse™ CMS-2567 PDF (parking-lot #17 Phase 3) ───────────────────
// Renders a CMS Statement of Deficiencies and Plan of Correction in the
// federal-form two-column shape: left = surveyor's deficiency narrative,
// right = the lab's plan of correction with the 5 POC elements explicitly
// labeled per 42 CFR 493 and the CMS-2567 form instructions.

export interface Cms2567Input {
  finding: any; // row from `findings` table
  user: any;    // row from `users` (for lab identity)
}

// Server-side validation of the 5 POC elements required by CMS-2567.
// Mirrors the client-side guard so a direct API hit cannot bypass it.
export function validateCms2567POC(finding: any): { ok: boolean; missing: string[] } {
  const missing: string[] = [];
  if (!finding) {
    return { ok: false, missing: ["finding"] };
  }
  if (!finding.description || !String(finding.description).trim()) missing.push("Deficiency description");
  if (!finding.corrective_action || !String(finding.corrective_action).trim()) missing.push("Corrective action (POC element 1)");
  if (!finding.preventive_action || !String(finding.preventive_action).trim()) missing.push("Preventive / system-level action (POC elements 2 + 3)");
  if (!finding.monitoring_plan || !String(finding.monitoring_plan).trim()) missing.push("Monitoring plan (POC element 4)");
  if (!finding.completion_date || !String(finding.completion_date).trim()) missing.push("Completion date (POC element 5)");
  return { ok: missing.length === 0, missing };
}

function buildCms2567HTML(input: Cms2567Input): string {
  const { finding, user } = input;
  const labName = escHtml(user?.lab_name || user?.name || "Laboratory");
  const cliaRaw = user?.clia_number || user?.cliaNumber || "";
  const clia = cliaRaw ? escHtml(cliaRaw) : "CLIA: Not on file - enter in account settings";
  const dateGen = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

  const findingNum = escHtml(finding.finding_number || `#${finding.id}`);
  const standardRef = escHtml(finding.standard_ref || "Not recorded");
  const phase = escHtml(finding.phase_or_severity || "Not classified");
  const anchor = escHtml(finding.anchor_date || "Not set");
  const due = escHtml(finding.due_date || "Not computed");
  const inspectionId = escHtml(finding.inspection_id || "");

  const description = escHtml(finding.description || "").replace(/\n/g, "<br>");
  const surveyorNotes = escHtml(finding.surveyor_notes || "").replace(/\n/g, "<br>");

  const immediateAction = escHtml(finding.immediate_action || "").replace(/\n/g, "<br>");
  const containment = escHtml(finding.containment || "").replace(/\n/g, "<br>");
  const rootCause = escHtml(finding.root_cause || "").replace(/\n/g, "<br>");
  const correctiveAction = escHtml(finding.corrective_action || "").replace(/\n/g, "<br>");
  const preventiveAction = escHtml(finding.preventive_action || "").replace(/\n/g, "<br>");
  const monitoringPlan = escHtml(finding.monitoring_plan || "").replace(/\n/g, "<br>");
  const completionDate = escHtml(finding.completion_date || "");
  const signedBy = escHtml(finding.signed_by || "");
  const signedAt = finding.signed_at ? escHtml(labLocalDate(finding.signed_at, true)) : "";

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>CMS-2567 Plan of Correction - ${findingNum}</title>
<style>
  @page { size: Letter; margin: 14mm 15mm 16mm 15mm; }
  body { font-family: 'Calibri', 'Helvetica Neue', Arial, sans-serif; color: #28251D; font-size: 9pt; line-height: 1.4; margin: 0; }
  .header { border-bottom: 2px solid #01696F; padding-bottom: 8px; margin-bottom: 10px; }
  .header-top { display: flex; justify-content: space-between; align-items: baseline; }
  .form-id { font-size: 7.5pt; color: #7A7974; letter-spacing: 0.05em; }
  .title { font-size: 14pt; font-weight: 700; color: #01696F; margin-top: 4px; }
  .subtitle { font-size: 9pt; color: #28251D; margin-top: 2px; }
  .lab-row { display: flex; justify-content: space-between; font-size: 8.5pt; margin-top: 6px; color: #0A3A3D; font-weight: 600; }

  .ident-grid { display: grid; grid-template-columns: 1fr 1fr 1fr 1fr; gap: 4px 12px; margin-bottom: 10px; font-size: 8pt; }
  .ident-grid .label { color: #7A7974; text-transform: uppercase; letter-spacing: 0.04em; font-size: 7pt; }
  .ident-grid .value { color: #28251D; font-weight: 600; }

  .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 6px; }
  .col-head { background: #01696F; color: #FFFFFF; font-weight: 700; font-size: 9pt; padding: 5px 8px; letter-spacing: 0.03em; }
  .col-sub { font-size: 7.5pt; font-weight: 500; opacity: 0.85; margin-top: 1px; }
  .col-body { border: 1px solid #D4D1CA; border-top: none; padding: 8px 10px; min-height: 220px; font-size: 8.5pt; }

  .poc-element { margin-top: 6px; padding-top: 4px; border-top: 1px dashed #D4D1CA; }
  .poc-element:first-child { margin-top: 0; padding-top: 0; border-top: none; }
  .poc-label { font-size: 7pt; color: #01696F; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; margin-bottom: 2px; }
  .poc-content { font-size: 8.5pt; color: #28251D; }
  .poc-content em { color: #7A7974; font-style: italic; }

  .director-block { margin-top: 14px; border: 1.5px solid #01696F; padding: 10px 12px; background: #F7F6F2; }
  .director-title { font-size: 8pt; font-weight: 700; color: #01696F; letter-spacing: 0.06em; text-transform: uppercase; margin-bottom: 6px; }
  .director-checkbox { display: inline-block; margin-right: 14px; font-size: 8.5pt; }
  .director-checkbox .box { display: inline-block; width: 10px; height: 10px; border: 1.5px solid #28251D; margin-right: 4px; vertical-align: middle; }
  .director-fields { display: grid; grid-template-columns: 2fr 1fr 1fr; gap: 10px; margin-top: 8px; font-size: 8pt; }
  .director-field-label { color: #7A7974; font-size: 7pt; text-transform: uppercase; letter-spacing: 0.04em; }
  .director-field-value { border-bottom: 1px solid #28251D; min-height: 16px; padding: 2px 0; font-weight: 600; }
  .director-attestation { margin-top: 8px; font-size: 7.5pt; color: #28251D; font-style: italic; }

  .footer-note { margin-top: 12px; font-size: 7pt; color: #7A7974; border-top: 1px dashed #D4D1CA; padding-top: 6px; }
</style></head><body>
  <div class="header">
    <div class="header-top">
      <div>
        <div class="form-id">FORM CMS-2567 (compatible) - STATEMENT OF DEFICIENCIES AND PLAN OF CORRECTION</div>
        <div class="title">Plan of Correction</div>
        <div class="subtitle">42 CFR &sect;493 - Clinical Laboratory Improvement Amendments (CLIA)</div>
      </div>
      <div style="text-align:right;font-size:7.5pt;color:#7A7974;">
        Generated ${escHtml(dateGen)}<br>
        Finding ${findingNum}
      </div>
    </div>
    <div class="lab-row"><span>${labName}</span><span>${clia}</span></div>
  </div>

  <div class="ident-grid">
    <div><div class="label">Citation / Standard</div><div class="value">${standardRef}</div></div>
    <div><div class="label">Phase / Severity</div><div class="value">${phase}</div></div>
    <div><div class="label">Receipt Date</div><div class="value">${anchor}</div></div>
    <div><div class="label">Response Due</div><div class="value">${due}</div></div>
    ${inspectionId ? `<div style="grid-column: 1 / span 4;"><div class="label">Inspection / Survey Reference</div><div class="value">${inspectionId}</div></div>` : ""}
  </div>

  <div class="two-col">
    <div>
      <div class="col-head">
        Statement of Deficiencies
        <div class="col-sub">(Surveyor narrative)</div>
      </div>
      <div class="col-body">
        ${description || "<em>No deficiency description recorded.</em>"}
        ${surveyorNotes ? `<div style="margin-top:10px;padding-top:6px;border-top:1px dashed #D4D1CA;"><div class="poc-label">Surveyor Notes</div><div class="poc-content">${surveyorNotes}</div></div>` : ""}
      </div>
    </div>
    <div>
      <div class="col-head">
        Plan of Correction
        <div class="col-sub">(5 POC elements per 42 CFR 493)</div>
      </div>
      <div class="col-body">
        ${immediateAction ? `<div class="poc-element"><div class="poc-label">Immediate Action</div><div class="poc-content">${immediateAction}</div></div>` : ""}
        ${containment ? `<div class="poc-element"><div class="poc-label">Containment</div><div class="poc-content">${containment}</div></div>` : ""}
        ${rootCause ? `<div class="poc-element"><div class="poc-label">Root Cause</div><div class="poc-content">${rootCause}</div></div>` : ""}
        <div class="poc-element"><div class="poc-label">1. Corrective Action (for affected patients or items)</div><div class="poc-content">${correctiveAction || "<em>Not recorded.</em>"}</div></div>
        <div class="poc-element"><div class="poc-label">2 + 3. Identify Others Affected and Prevent Recurrence</div><div class="poc-content">${preventiveAction || "<em>Not recorded.</em>"}</div></div>
        <div class="poc-element"><div class="poc-label">4. Ongoing Monitoring</div><div class="poc-content">${monitoringPlan || "<em>Not recorded.</em>"}</div></div>
        <div class="poc-element"><div class="poc-label">5. Completion Date</div><div class="poc-content">${completionDate || "<em>Not recorded.</em>"}</div></div>
      </div>
    </div>
  </div>

  <div class="director-block">
    <div class="director-title">Laboratory Director or Designee Review</div>
    <div>
      <span class="director-checkbox"><span class="box"></span>Accepted</span>
      <span class="director-checkbox"><span class="box"></span>Not accepted, returned for revision</span>
    </div>
    <div class="director-fields">
      <div>
        <div class="director-field-label">Print Name / Initials</div>
        <div class="director-field-value">${signedBy || "&nbsp;"}</div>
      </div>
      <div>
        <div class="director-field-label">Signature</div>
        <div class="director-field-value">&nbsp;</div>
      </div>
      <div>
        <div class="director-field-label">Date</div>
        <div class="director-field-value">${signedAt || "&nbsp;"}</div>
      </div>
    </div>
    <div class="director-attestation">
      Final approval and clinical determination of the Plan of Correction must be made by the laboratory director or designee. The signature above attests that the corrective and preventive actions described are accurate and will be implemented as documented.
    </div>
  </div>

  <div class="footer-note">
    Generated by VeritaResponse&trade; from VeritaAssure&reg;. This document mirrors the structure of CMS Form 2567 and the five Plan of Correction elements required by 42 CFR &sect;493 and the CMS-2567 form instructions. Submit through CMS, state, or regional CLIA channels per your facility's standard procedure. Public release of the underlying Statement of Deficiencies follows CMS QSO-25-19-ALL (14 days post-receipt).
  </div>
</body></html>`;
}

// Running footer for the VeritaResponse POC PDFs (2026-07-12 fix). Mirrors
// FOOTER_TEMPLATE and carries "Page X of Y" so EVERY page of a multi-page Plan
// of Correction gets the CLAUDE.md Sec 5 footer. Previously all 5 generators
// passed "" here, so the running footer held only the license band (no brand
// line, no page numbers). Hyphen (not em-dash) matches FOOTER_TEMPLATE + Sec 3.
const VERITARESPONSE_FOOTER_TEMPLATE = `
<div style="width:100%;padding:0 15mm;box-sizing:border-box;font-family:Helvetica,Arial,sans-serif">
  <div style="border-top:1px solid #d2d7dc;padding-top:3px">
    <div style="font-size:6px;color:#a0a0a0;line-height:1.4">VeritaResponse&trade; organizes post-survey deficiency responses. It does not constitute legal or regulatory advice; the laboratory director or designee is responsible for the final Plan of Correction and its submission.</div>
    <div style="display:flex;justify-content:space-between;font-size:7px;color:#646e78;margin-top:2px">
      <span>VeritaAssure&reg; | VeritaResponse&trade; | Confidential - For Internal Lab Use Only</span>
      <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
    </div>
  </div>
</div>`;

export async function generateCms2567PDF(input: Cms2567Input, licenseCtx?: Partial<LicenseContext> | null): Promise<Buffer> {
  const validation = validateCms2567POC(input.finding);
  if (!validation.ok) {
    throw new Error(`CMS-2567 cannot be rendered: missing ${validation.missing.join(", ")}`);
  }
  const html = buildCms2567HTML(input);
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const stamped = applyLicenseToPuppeteer(html, VERITARESPONSE_FOOTER_TEMPLATE, licenseCtx);
    await setPdfContent(page, stamped.html);
    const pdfBuffer = await page.pdf({
      format: "Letter",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: stamped.footerTemplate,
      margin: { top: "14mm", right: "15mm", bottom: "16mm", left: "15mm" },
    });
    return stampPdfAuthor(pdfBuffer);
  } finally {
    await page.close();
  }
}

// CAP response renderer. Per docs/scoping-veritaresponse.md, CAP has no
// federal-equivalent of CMS's 5 POC elements gate, but consulting judgment
// (per operator) requires at minimum a deficiency description plus a
// corrective action before a response can be submitted to the e-LAB
// Solutions Suite. Validator below mirrors the validateCms2567POC shape
// so the per-accreditor block strategy is uniform across renderers.
export function validateCapResponse(finding: any): { ok: boolean; missing: string[] } {
  const missing: string[] = [];
  if (!finding) {
    return { ok: false, missing: ["finding"] };
  }
  if (!finding.description || !String(finding.description).trim()) missing.push("Deficiency description");
  if (!finding.corrective_action || !String(finding.corrective_action).trim()) missing.push("Corrective action");
  return { ok: missing.length === 0, missing };
}

function buildCapResponseHTML(input: Cms2567Input): string {
  const { finding, user } = input;
  const labName = escHtml(user?.lab_name || user?.name || "Laboratory");
  const cliaRaw = user?.clia_number || user?.cliaNumber || "";
  const clia = cliaRaw ? escHtml(cliaRaw) : "CLIA: Not on file, enter in account settings";
  const dateGen = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

  const findingNum = escHtml(finding.finding_number || `#${finding.id}`);
  const standardRef = escHtml(finding.standard_ref || "Not recorded");
  const phase = escHtml(finding.phase_or_severity || "Not classified");
  const anchor = escHtml(finding.anchor_date || "Not set");
  const due = escHtml(finding.due_date || "Not computed");
  const inspectionId = escHtml(finding.inspection_id || "");

  const description = escHtml(finding.description || "").replace(/\n/g, "<br>");
  const surveyorNotes = escHtml(finding.surveyor_notes || "").replace(/\n/g, "<br>");

  const immediateAction = escHtml(finding.immediate_action || "").replace(/\n/g, "<br>");
  const containment = escHtml(finding.containment || "").replace(/\n/g, "<br>");
  const rootCause = escHtml(finding.root_cause || "").replace(/\n/g, "<br>");
  const correctiveAction = escHtml(finding.corrective_action || "").replace(/\n/g, "<br>");
  const preventiveAction = escHtml(finding.preventive_action || "").replace(/\n/g, "<br>");
  const monitoringPlan = escHtml(finding.monitoring_plan || "").replace(/\n/g, "<br>");
  const completionDate = escHtml(finding.completion_date || "");
  const signedBy = escHtml(finding.signed_by || "");
  const signedAt = finding.signed_at ? escHtml(labLocalDate(finding.signed_at, true)) : "";

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>CAP Plan of Correction Response - ${findingNum}</title>
<style>
  @page { size: Letter; margin: 14mm 15mm 16mm 15mm; }
  body { font-family: 'Calibri', 'Helvetica Neue', Arial, sans-serif; color: #28251D; font-size: 9pt; line-height: 1.4; margin: 0; }
  .header { border-bottom: 2px solid #01696F; padding-bottom: 8px; margin-bottom: 10px; }
  .header-top { display: flex; justify-content: space-between; align-items: baseline; }
  .form-id { font-size: 7.5pt; color: #7A7974; letter-spacing: 0.05em; }
  .title { font-size: 14pt; font-weight: 700; color: #01696F; margin-top: 4px; }
  .subtitle { font-size: 9pt; color: #28251D; margin-top: 2px; }
  .lab-row { display: flex; justify-content: space-between; font-size: 8.5pt; margin-top: 6px; color: #0A3A3D; font-weight: 600; }

  .ident-grid { display: grid; grid-template-columns: 1fr 1fr 1fr 1fr; gap: 4px 12px; margin-bottom: 10px; font-size: 8pt; }
  .ident-grid .label { color: #7A7974; text-transform: uppercase; letter-spacing: 0.04em; font-size: 7pt; }
  .ident-grid .value { color: #28251D; font-weight: 600; }

  .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 6px; }
  .col-head { background: #01696F; color: #FFFFFF; font-weight: 700; font-size: 9pt; padding: 5px 8px; letter-spacing: 0.03em; }
  .col-sub { font-size: 7.5pt; font-weight: 500; opacity: 0.85; margin-top: 1px; }
  .col-body { border: 1px solid #D4D1CA; border-top: none; padding: 8px 10px; min-height: 220px; font-size: 8.5pt; }

  .resp-element { margin-top: 6px; padding-top: 4px; border-top: 1px dashed #D4D1CA; }
  .resp-element:first-child { margin-top: 0; padding-top: 0; border-top: none; }
  .resp-label { font-size: 7pt; color: #01696F; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; margin-bottom: 2px; }
  .resp-content { font-size: 8.5pt; color: #28251D; }
  .resp-content em { color: #7A7974; font-style: italic; }

  .director-block { margin-top: 14px; border: 1.5px solid #01696F; padding: 10px 12px; background: #F7F6F2; }
  .director-title { font-size: 8pt; font-weight: 700; color: #01696F; letter-spacing: 0.06em; text-transform: uppercase; margin-bottom: 6px; }
  .director-checkbox { display: inline-block; margin-right: 14px; font-size: 8.5pt; }
  .director-checkbox .box { display: inline-block; width: 10px; height: 10px; border: 1.5px solid #28251D; margin-right: 4px; vertical-align: middle; }
  .director-fields { display: grid; grid-template-columns: 2fr 1fr 1fr; gap: 10px; margin-top: 8px; font-size: 8pt; }
  .director-field-label { color: #7A7974; font-size: 7pt; text-transform: uppercase; letter-spacing: 0.04em; }
  .director-field-value { border-bottom: 1px solid #28251D; min-height: 16px; padding: 2px 0; font-weight: 600; }
  .director-attestation { margin-top: 8px; font-size: 7.5pt; color: #28251D; font-style: italic; }

  .footer-note { margin-top: 12px; font-size: 7pt; color: #7A7974; border-top: 1px dashed #D4D1CA; padding-top: 6px; }
</style></head><body>
  <div class="header">
    <div class="header-top">
      <div>
        <div class="form-id">CAP CHECKLIST RESPONSE, PLAN OF CORRECTION</div>
        <div class="title">CAP Plan of Correction Response</div>
        <div class="subtitle">Submitted per CAP checklist requirement for the cited item</div>
      </div>
      <div style="text-align:right;font-size:7.5pt;color:#7A7974;">
        Generated ${escHtml(dateGen)}<br>
        Finding ${findingNum}
      </div>
    </div>
    <div class="lab-row"><span>${labName}</span><span>${clia}</span></div>
  </div>

  <div class="ident-grid">
    <div><div class="label">Checklist Item</div><div class="value">${standardRef}</div></div>
    <div><div class="label">Phase / Severity</div><div class="value">${phase}</div></div>
    <div><div class="label">Inspection Date</div><div class="value">${anchor}</div></div>
    <div><div class="label">Response Due</div><div class="value">${due}</div></div>
    ${inspectionId ? `<div style="grid-column: 1 / span 4;"><div class="label">Inspection / Survey Reference</div><div class="value">${inspectionId}</div></div>` : ""}
  </div>

  <div class="two-col">
    <div>
      <div class="col-head">
        CAP Finding
        <div class="col-sub">(Inspector narrative for the cited checklist item)</div>
      </div>
      <div class="col-body">
        ${description || "<em>No deficiency description recorded.</em>"}
        ${surveyorNotes ? `<div style="margin-top:10px;padding-top:6px;border-top:1px dashed #D4D1CA;"><div class="resp-label">Inspector Notes</div><div class="resp-content">${surveyorNotes}</div></div>` : ""}
      </div>
    </div>
    <div>
      <div class="col-head">
        Laboratory Response
        <div class="col-sub">(Required minimum: deficiency description and corrective action)</div>
      </div>
      <div class="col-body">
        ${immediateAction ? `<div class="resp-element"><div class="resp-label">Immediate Action</div><div class="resp-content">${immediateAction}</div></div>` : ""}
        ${containment ? `<div class="resp-element"><div class="resp-label">Containment</div><div class="resp-content">${containment}</div></div>` : ""}
        ${rootCause ? `<div class="resp-element"><div class="resp-label">Root Cause</div><div class="resp-content">${rootCause}</div></div>` : ""}
        <div class="resp-element"><div class="resp-label">Corrective Action</div><div class="resp-content">${correctiveAction || "<em>Not recorded.</em>"}</div></div>
        ${preventiveAction ? `<div class="resp-element"><div class="resp-label">Preventive / System-Level Action</div><div class="resp-content">${preventiveAction}</div></div>` : ""}
        ${monitoringPlan ? `<div class="resp-element"><div class="resp-label">Effectiveness Monitoring</div><div class="resp-content">${monitoringPlan}</div></div>` : ""}
        ${completionDate ? `<div class="resp-element"><div class="resp-label">Completion Date</div><div class="resp-content">${completionDate}</div></div>` : ""}
      </div>
    </div>
  </div>

  <div class="director-block">
    <div class="director-title">Laboratory Director or Designee Review</div>
    <div>
      <span class="director-checkbox"><span class="box"></span>Accepted</span>
      <span class="director-checkbox"><span class="box"></span>Not accepted, returned for revision</span>
    </div>
    <div class="director-fields">
      <div>
        <div class="director-field-label">Print Name / Initials</div>
        <div class="director-field-value">${signedBy || "&nbsp;"}</div>
      </div>
      <div>
        <div class="director-field-label">Signature</div>
        <div class="director-field-value">&nbsp;</div>
      </div>
      <div>
        <div class="director-field-label">Date</div>
        <div class="director-field-value">${signedAt || "&nbsp;"}</div>
      </div>
    </div>
    <div class="director-attestation">
      Final approval and clinical determination of the Plan of Correction rests with the laboratory director or designee. The signature above attests that the corrective and preventive actions described are accurate and will be implemented as documented.
    </div>
  </div>

  <div class="footer-note">
    Generated by VeritaResponse&trade; from VeritaAssure&reg;. This document captures the laboratory's response to a CAP checklist citation. Submit through the CAP e-LAB Solutions Suite per your facility's standard procedure. Tech-specialist follow-up from CAP may extend the review cycle; the response decision target is typically 50 to 75 days from submission.
  </div>
</body></html>`;
}

export async function generateCapResponsePDF(input: Cms2567Input, licenseCtx?: Partial<LicenseContext> | null): Promise<Buffer> {
  const validation = validateCapResponse(input.finding);
  if (!validation.ok) {
    throw new Error(`CAP response cannot be rendered: missing ${validation.missing.join(", ")}`);
  }
  const html = buildCapResponseHTML(input);
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const stamped = applyLicenseToPuppeteer(html, VERITARESPONSE_FOOTER_TEMPLATE, licenseCtx);
    await setPdfContent(page, stamped.html);
    const pdfBuffer = await page.pdf({
      format: "Letter",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: stamped.footerTemplate,
      margin: { top: "14mm", right: "15mm", bottom: "16mm", left: "15mm" },
    });
    return stampPdfAuthor(pdfBuffer);
  } finally {
    await page.close();
  }
}

// TJC Evidence of Standards Compliance (ESC) renderer. Per the May 2024
// TJC update, ESC documentation must include factors impacting patient
// care found during root-cause analysis; the findings schema's common
// spine has no dedicated patient-impact column, so root_cause is the
// catch-all and the PDF labels that section to prompt the user. Minimum
// floor for TJC: description + SAFER placement + root_cause + corrective_action,
// and for a High likelihood-to-harm placement also leadership involvement and
// preventive analysis (2026-11-19). The page checklist reads the same function.
export function validateTjcEsc(finding: any): { ok: boolean; missing: string[] } {
  return validateTjcEscFields(finding);
}

export function buildTjcEscHTML(input: Cms2567Input): string {
  const { finding, user } = input;
  const labName = escHtml(user?.lab_name || user?.name || "Laboratory");
  const cliaRaw = user?.clia_number || user?.cliaNumber || "";
  const clia = cliaRaw ? escHtml(cliaRaw) : "CLIA: Not on file, enter in account settings";
  const dateGen = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

  const findingNum = escHtml(finding.finding_number || `#${finding.id}`);
  const standardRef = escHtml(finding.standard_ref || "Not recorded");
  const phase = escHtml(finding.phase_or_severity || "Not classified");
  const anchor = escHtml(finding.anchor_date || "Not set");
  const due = escHtml(finding.due_date || "Not computed");
  const inspectionId = escHtml(finding.inspection_id || "");

  const description = escHtml(finding.description || "").replace(/\n/g, "<br>");
  const surveyorNotes = escHtml(finding.surveyor_notes || "").replace(/\n/g, "<br>");

  const immediateAction = escHtml(finding.immediate_action || "").replace(/\n/g, "<br>");
  const containment = escHtml(finding.containment || "").replace(/\n/g, "<br>");
  const rootCause = escHtml(finding.root_cause || "").replace(/\n/g, "<br>");
  const correctiveAction = escHtml(finding.corrective_action || "").replace(/\n/g, "<br>");
  const preventiveAction = escHtml(finding.preventive_action || "").replace(/\n/g, "<br>");
  const monitoringPlan = escHtml(finding.monitoring_plan || "").replace(/\n/g, "<br>");
  const completionDate = escHtml(finding.completion_date || "");
  const signedBy = escHtml(finding.signed_by || "");
  const signedAt = finding.signed_at ? escHtml(labLocalDate(finding.signed_at, true)) : "";
  // SAFER placement (2026-11-19). A High likelihood-to-harm placement adds leadership involvement and preventive
  // analysis; either one prints whenever the lab wrote it.
  const tjcDetails = parseTypeDetails(finding.type_details);
  const safer = saferPlacement(tjcDetails);
  const saferText = escHtml(safer ? safer.label : "Not placed");
  const leadership = escHtml(String(tjcDetails.leadership_involvement || "")).replace(/\n/g, "<br>");
  const preventiveAnalysis = escHtml(String(tjcDetails.preventive_analysis || "")).replace(/\n/g, "<br>");

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>TJC Evidence of Standards Compliance - ${findingNum}</title>
<style>
  @page { size: Letter; margin: 14mm 15mm 16mm 15mm; }
  body { font-family: 'Calibri', 'Helvetica Neue', Arial, sans-serif; color: #28251D; font-size: 9pt; line-height: 1.4; margin: 0; }
  .header { border-bottom: 2px solid #01696F; padding-bottom: 8px; margin-bottom: 10px; }
  .header-top { display: flex; justify-content: space-between; align-items: baseline; }
  .form-id { font-size: 7.5pt; color: #7A7974; letter-spacing: 0.05em; }
  .title { font-size: 14pt; font-weight: 700; color: #01696F; margin-top: 4px; }
  .subtitle { font-size: 9pt; color: #28251D; margin-top: 2px; }
  .lab-row { display: flex; justify-content: space-between; font-size: 8.5pt; margin-top: 6px; color: #0A3A3D; font-weight: 600; }

  .ident-grid { display: grid; grid-template-columns: 1fr 1fr 1fr 1fr; gap: 4px 12px; margin-bottom: 10px; font-size: 8pt; }
  .ident-grid .label { color: #7A7974; text-transform: uppercase; letter-spacing: 0.04em; font-size: 7pt; }
  .ident-grid .value { color: #28251D; font-weight: 600; }

  .section { margin-top: 10px; }
  .section-head { background: #01696F; color: #FFFFFF; font-weight: 700; font-size: 9pt; padding: 5px 8px; letter-spacing: 0.03em; }
  .section-sub { font-size: 7.5pt; font-weight: 500; opacity: 0.85; margin-top: 1px; }
  .section-body { border: 1px solid #D4D1CA; border-top: none; padding: 8px 10px; font-size: 8.5pt; }

  .resp-element { margin-top: 8px; padding-top: 6px; border-top: 1px dashed #D4D1CA; }
  .resp-element:first-child { margin-top: 0; padding-top: 0; border-top: none; }
  .resp-label { font-size: 7pt; color: #01696F; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; margin-bottom: 2px; }
  .resp-content { font-size: 8.5pt; color: #28251D; }
  .resp-content em { color: #7A7974; font-style: italic; }
  .resp-hint { font-size: 7pt; color: #7A7974; font-style: italic; margin-top: 2px; margin-bottom: 4px; }

  .director-block { margin-top: 14px; border: 1.5px solid #01696F; padding: 10px 12px; background: #F7F6F2; }
  .director-title { font-size: 8pt; font-weight: 700; color: #01696F; letter-spacing: 0.06em; text-transform: uppercase; margin-bottom: 6px; }
  .director-checkbox { display: inline-block; margin-right: 14px; font-size: 8.5pt; }
  .director-checkbox .box { display: inline-block; width: 10px; height: 10px; border: 1.5px solid #28251D; margin-right: 4px; vertical-align: middle; }
  .director-fields { display: grid; grid-template-columns: 2fr 1fr 1fr; gap: 10px; margin-top: 8px; font-size: 8pt; }
  .director-field-label { color: #7A7974; font-size: 7pt; text-transform: uppercase; letter-spacing: 0.04em; }
  .director-field-value { border-bottom: 1px solid #28251D; min-height: 16px; padding: 2px 0; font-weight: 600; }
  .director-attestation { margin-top: 8px; font-size: 7.5pt; color: #28251D; font-style: italic; }

  .footer-note { margin-top: 12px; font-size: 7pt; color: #7A7974; border-top: 1px dashed #D4D1CA; padding-top: 6px; }
</style></head><body>
  <div class="header">
    <div class="header-top">
      <div>
        <div class="form-id">TJC EVIDENCE OF STANDARDS COMPLIANCE</div>
        <div class="title">TJC ESC Response</div>
        <div class="subtitle">Submitted per TJC standard for the cited Requirement for Improvement</div>
      </div>
      <div style="text-align:right;font-size:7.5pt;color:#7A7974;">
        Generated ${escHtml(dateGen)}<br>
        Finding ${findingNum}
      </div>
    </div>
    <div class="lab-row"><span>${labName}</span><span>${clia}</span></div>
  </div>

  <div class="ident-grid">
    <div><div class="label">RFI / Standard</div><div class="value">${standardRef}</div></div>
    <div><div class="label">SAFER Placement</div><div class="value">${saferText}</div></div>
    <div><div class="label">Final Report Posted</div><div class="value">${anchor}</div></div>
    <div><div class="label">Response Due</div><div class="value">${due}</div></div>
    ${inspectionId ? `<div style="grid-column: 1 / span 4;"><div class="label">Inspection / Survey Reference</div><div class="value">${inspectionId}</div></div>` : ""}
  </div>

  <div class="section">
    <div class="section-head">
      Requirement for Improvement
      <div class="section-sub">(Surveyor narrative for the cited standard)</div>
    </div>
    <div class="section-body">
      ${description || "<em>No deficiency description recorded.</em>"}
      ${surveyorNotes ? `<div style="margin-top:10px;padding-top:6px;border-top:1px dashed #D4D1CA;"><div class="resp-label">Surveyor Notes</div><div class="resp-content">${surveyorNotes}</div></div>` : ""}
    </div>
  </div>

  <div class="section">
    <div class="section-head">
      Evidence of Standards Compliance
      <div class="section-sub">(Required minimum: description, SAFER placement, root cause with patient-impact factors, corrective action${safer?.highRow ? "; for a High likelihood to harm, leadership involvement and preventive analysis" : ""})</div>
    </div>
    <div class="section-body">
      ${immediateAction ? `<div class="resp-element"><div class="resp-label">Immediate Action</div><div class="resp-content">${immediateAction}</div></div>` : ""}
      ${containment ? `<div class="resp-element"><div class="resp-label">Containment</div><div class="resp-content">${containment}</div></div>` : ""}
      <div class="resp-element">
        <div class="resp-label">Root Cause Analysis</div>
        <div class="resp-hint">Per the May 2024 TJC ESC update, document factors impacting patient care found during root-cause analysis.</div>
        <div class="resp-content">${rootCause || "<em>Not recorded.</em>"}</div>
      </div>
      <div class="resp-element"><div class="resp-label">Corrective Action</div><div class="resp-content">${correctiveAction || "<em>Not recorded.</em>"}</div></div>
      ${(safer?.highRow || leadership) ? `<div class="resp-element"><div class="resp-label">Leadership Involvement</div><div class="resp-content">${leadership || "<em>Not recorded.</em>"}</div></div>` : ""}
      ${(safer?.highRow || preventiveAnalysis) ? `<div class="resp-element"><div class="resp-label">Preventive Analysis</div><div class="resp-content">${preventiveAnalysis || "<em>Not recorded.</em>"}</div></div>` : ""}
      ${preventiveAction ? `<div class="resp-element"><div class="resp-label">Preventive / System-Level Action</div><div class="resp-content">${preventiveAction}</div></div>` : ""}
      ${monitoringPlan ? `<div class="resp-element"><div class="resp-label">Effectiveness Monitoring</div><div class="resp-content">${monitoringPlan}</div></div>` : ""}
      ${completionDate ? `<div class="resp-element"><div class="resp-label">Completion Date</div><div class="resp-content">${completionDate}</div></div>` : ""}
    </div>
  </div>

  <div class="director-block">
    <div class="director-title">Laboratory Director or Designee Review</div>
    <div>
      <span class="director-checkbox"><span class="box"></span>Accepted</span>
      <span class="director-checkbox"><span class="box"></span>Not accepted, returned for revision</span>
    </div>
    <div class="director-fields">
      <div>
        <div class="director-field-label">Print Name / Initials</div>
        <div class="director-field-value">${signedBy || "&nbsp;"}</div>
      </div>
      <div>
        <div class="director-field-label">Signature</div>
        <div class="director-field-value">&nbsp;</div>
      </div>
      <div>
        <div class="director-field-label">Date</div>
        <div class="director-field-value">${signedAt || "&nbsp;"}</div>
      </div>
    </div>
    <div class="director-attestation">
      Final approval and clinical determination of the Evidence of Standards Compliance rests with the laboratory director or designee. The signature above attests that the corrective and preventive actions described are accurate and will be implemented as documented.
    </div>
  </div>

  <div class="footer-note">
    Generated by VeritaResponse&trade; from VeritaAssure&reg;. This document captures the laboratory's Evidence of Standards Compliance for a TJC Requirement for Improvement. Submit through Joint Commission Connect under the Survey Process post-survey workflow per your facility's standard procedure. TJC deadline is 60 days from posted final report.
  </div>
</body></html>`;
}

export async function generateTjcEscPDF(input: Cms2567Input, licenseCtx?: Partial<LicenseContext> | null): Promise<Buffer> {
  const validation = validateTjcEsc(input.finding);
  if (!validation.ok) {
    throw new Error(`TJC ESC cannot be rendered: missing ${validation.missing.join(", ")}`);
  }
  const html = buildTjcEscHTML(input);
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const stamped = applyLicenseToPuppeteer(html, VERITARESPONSE_FOOTER_TEMPLATE, licenseCtx);
    await setPdfContent(page, stamped.html);
    const pdfBuffer = await page.pdf({
      format: "Letter",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: stamped.footerTemplate,
      margin: { top: "14mm", right: "15mm", bottom: "16mm", left: "15mm" },
    });
    return stampPdfAuthor(pdfBuffer);
  } finally {
    await page.close();
  }
}

// COLA consultative-narrative renderer. Per docs/scoping-veritaresponse.md
// section 4, COLA is consultative with no hard deadline; the lab's response
// is more about explaining "why this happened and what we changed" than
// hitting a federal regulatory minimum. Minimum gate is just description
// (sanity check, not a regulatory floor) — the lab can iterate on the
// other sections with COLA's free tech support before finalizing.
export function validateColaResponse(finding: any): { ok: boolean; missing: string[] } {
  const missing: string[] = [];
  if (!finding) {
    return { ok: false, missing: ["finding"] };
  }
  if (!finding.description || !String(finding.description).trim()) missing.push("Deficiency description");
  return { ok: missing.length === 0, missing };
}

function buildColaResponseHTML(input: Cms2567Input): string {
  const { finding, user } = input;
  const labName = escHtml(user?.lab_name || user?.name || "Laboratory");
  const cliaRaw = user?.clia_number || user?.cliaNumber || "";
  const clia = cliaRaw ? escHtml(cliaRaw) : "CLIA: Not on file, enter in account settings";
  const dateGen = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

  const findingNum = escHtml(finding.finding_number || `#${finding.id}`);
  const standardRef = escHtml(finding.standard_ref || "Not recorded");
  const phase = escHtml(finding.phase_or_severity || "Not classified");
  const anchor = escHtml(finding.anchor_date || "Not set");
  const due = escHtml(finding.due_date || "Soft check-in target");
  const inspectionId = escHtml(finding.inspection_id || "");

  const description = escHtml(finding.description || "").replace(/\n/g, "<br>");
  const surveyorNotes = escHtml(finding.surveyor_notes || "").replace(/\n/g, "<br>");

  const immediateAction = escHtml(finding.immediate_action || "").replace(/\n/g, "<br>");
  const containment = escHtml(finding.containment || "").replace(/\n/g, "<br>");
  const rootCause = escHtml(finding.root_cause || "").replace(/\n/g, "<br>");
  const correctiveAction = escHtml(finding.corrective_action || "").replace(/\n/g, "<br>");
  const preventiveAction = escHtml(finding.preventive_action || "").replace(/\n/g, "<br>");
  const monitoringPlan = escHtml(finding.monitoring_plan || "").replace(/\n/g, "<br>");
  const completionDate = escHtml(finding.completion_date || "");
  const signedBy = escHtml(finding.signed_by || "");
  const signedAt = finding.signed_at ? escHtml(labLocalDate(finding.signed_at, true)) : "";

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>COLA Consultative Response - ${findingNum}</title>
<style>
  @page { size: Letter; margin: 14mm 15mm 16mm 15mm; }
  body { font-family: 'Calibri', 'Helvetica Neue', Arial, sans-serif; color: #28251D; font-size: 9pt; line-height: 1.4; margin: 0; }
  .header { border-bottom: 2px solid #01696F; padding-bottom: 8px; margin-bottom: 10px; }
  .header-top { display: flex; justify-content: space-between; align-items: baseline; }
  .form-id { font-size: 7.5pt; color: #7A7974; letter-spacing: 0.05em; }
  .title { font-size: 14pt; font-weight: 700; color: #01696F; margin-top: 4px; }
  .subtitle { font-size: 9pt; color: #28251D; margin-top: 2px; }
  .lab-row { display: flex; justify-content: space-between; font-size: 8.5pt; margin-top: 6px; color: #0A3A3D; font-weight: 600; }

  .ident-grid { display: grid; grid-template-columns: 1fr 1fr 1fr 1fr; gap: 4px 12px; margin-bottom: 10px; font-size: 8pt; }
  .ident-grid .label { color: #7A7974; text-transform: uppercase; letter-spacing: 0.04em; font-size: 7pt; }
  .ident-grid .value { color: #28251D; font-weight: 600; }

  .section { margin-top: 10px; }
  .section-head { background: #01696F; color: #FFFFFF; font-weight: 700; font-size: 9pt; padding: 5px 8px; letter-spacing: 0.03em; }
  .section-sub { font-size: 7.5pt; font-weight: 500; opacity: 0.85; margin-top: 1px; }
  .section-body { border: 1px solid #D4D1CA; border-top: none; padding: 8px 10px; font-size: 8.5pt; }

  .resp-element { margin-top: 8px; padding-top: 6px; border-top: 1px dashed #D4D1CA; }
  .resp-element:first-child { margin-top: 0; padding-top: 0; border-top: none; }
  .resp-label { font-size: 7pt; color: #01696F; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; margin-bottom: 2px; }
  .resp-content { font-size: 8.5pt; color: #28251D; }
  .resp-content em { color: #7A7974; font-style: italic; }
  .resp-hint { font-size: 7pt; color: #7A7974; font-style: italic; margin-top: 2px; margin-bottom: 4px; }

  .director-block { margin-top: 14px; border: 1.5px solid #01696F; padding: 10px 12px; background: #F7F6F2; }
  .director-title { font-size: 8pt; font-weight: 700; color: #01696F; letter-spacing: 0.06em; text-transform: uppercase; margin-bottom: 6px; }
  .director-checkbox { display: inline-block; margin-right: 14px; font-size: 8.5pt; }
  .director-checkbox .box { display: inline-block; width: 10px; height: 10px; border: 1.5px solid #28251D; margin-right: 4px; vertical-align: middle; }
  .director-fields { display: grid; grid-template-columns: 2fr 1fr 1fr; gap: 10px; margin-top: 8px; font-size: 8pt; }
  .director-field-label { color: #7A7974; font-size: 7pt; text-transform: uppercase; letter-spacing: 0.04em; }
  .director-field-value { border-bottom: 1px solid #28251D; min-height: 16px; padding: 2px 0; font-weight: 600; }
  .director-attestation { margin-top: 8px; font-size: 7.5pt; color: #28251D; font-style: italic; }

  .footer-note { margin-top: 12px; font-size: 7pt; color: #7A7974; border-top: 1px dashed #D4D1CA; padding-top: 6px; }
</style></head><body>
  <div class="header">
    <div class="header-top">
      <div>
        <div class="form-id">COLA CONSULTATIVE RESPONSE</div>
        <div class="title">COLA Response Narrative</div>
        <div class="subtitle">Submitted per COLA consultative model for the cited item</div>
      </div>
      <div style="text-align:right;font-size:7.5pt;color:#7A7974;">
        Generated ${escHtml(dateGen)}<br>
        Finding ${findingNum}
      </div>
    </div>
    <div class="lab-row"><span>${labName}</span><span>${clia}</span></div>
  </div>

  <div class="ident-grid">
    <div><div class="label">Citation</div><div class="value">${standardRef}</div></div>
    <div><div class="label">Severity / Note</div><div class="value">${phase}</div></div>
    <div><div class="label">Notice Date</div><div class="value">${anchor}</div></div>
    <div><div class="label">Soft Check-in Target</div><div class="value">${due}</div></div>
    ${inspectionId ? `<div style="grid-column: 1 / span 4;"><div class="label">Inspection / Survey Reference</div><div class="value">${inspectionId}</div></div>` : ""}
  </div>

  <div class="section">
    <div class="section-head">
      Item Cited by COLA
      <div class="section-sub">(Surveyor or consultant narrative)</div>
    </div>
    <div class="section-body">
      ${description || "<em>No deficiency description recorded.</em>"}
      ${surveyorNotes ? `<div style="margin-top:10px;padding-top:6px;border-top:1px dashed #D4D1CA;"><div class="resp-label">Additional Notes</div><div class="resp-content">${surveyorNotes}</div></div>` : ""}
    </div>
  </div>

  <div class="section">
    <div class="section-head">
      Laboratory Response Narrative
      <div class="section-sub">(Consultative; COLA emphasizes "why this happened and what we learned" over a fixed POC template)</div>
    </div>
    <div class="section-body">
      ${immediateAction ? `<div class="resp-element"><div class="resp-label">Immediate Action Taken</div><div class="resp-content">${immediateAction}</div></div>` : ""}
      ${containment ? `<div class="resp-element"><div class="resp-label">Containment</div><div class="resp-content">${containment}</div></div>` : ""}
      ${rootCause ? `<div class="resp-element"><div class="resp-label">Why This Happened (root cause and lessons learned)</div><div class="resp-content">${rootCause}</div></div>` : `<div class="resp-element"><div class="resp-label">Why This Happened</div><div class="resp-hint">COLA reviewers emphasize the "why" rather than the "what was fixed." Drafting this section is recommended before submission.</div><div class="resp-content"><em>Not yet drafted.</em></div></div>`}
      ${correctiveAction ? `<div class="resp-element"><div class="resp-label">What We Changed</div><div class="resp-content">${correctiveAction}</div></div>` : `<div class="resp-element"><div class="resp-label">What We Changed</div><div class="resp-content"><em>Not yet drafted.</em></div></div>`}
      ${preventiveAction ? `<div class="resp-element"><div class="resp-label">How We Prevent Recurrence</div><div class="resp-content">${preventiveAction}</div></div>` : ""}
      ${monitoringPlan ? `<div class="resp-element"><div class="resp-label">How We'll Watch It Going Forward</div><div class="resp-content">${monitoringPlan}</div></div>` : ""}
      ${completionDate ? `<div class="resp-element"><div class="resp-label">Completion Date</div><div class="resp-content">${completionDate}</div></div>` : ""}
    </div>
  </div>

  <div class="director-block">
    <div class="director-title">Laboratory Director or Designee Review</div>
    <div>
      <span class="director-checkbox"><span class="box"></span>Accepted</span>
      <span class="director-checkbox"><span class="box"></span>Not accepted, returned for revision</span>
    </div>
    <div class="director-fields">
      <div>
        <div class="director-field-label">Print Name / Initials</div>
        <div class="director-field-value">${signedBy || "&nbsp;"}</div>
      </div>
      <div>
        <div class="director-field-label">Signature</div>
        <div class="director-field-value">&nbsp;</div>
      </div>
      <div>
        <div class="director-field-label">Date</div>
        <div class="director-field-value">${signedAt || "&nbsp;"}</div>
      </div>
    </div>
    <div class="director-attestation">
      Final approval and clinical determination of the response narrative rests with the laboratory director or designee. The signature above attests that the corrective and preventive actions described are accurate and will be implemented as documented.
    </div>
  </div>

  <div class="footer-note">
    Generated by VeritaResponse&trade; from VeritaAssure&reg;. COLA operates a consultative accreditation model: there is no hard regulatory deadline for the response, and COLA technical support is available at no extra cost while the lab develops the plan. Use this document as a working draft to share with the COLA consultant; iterate on the "why this happened" section in particular before final submission.
  </div>
</body></html>`;
}

export async function generateColaResponsePDF(input: Cms2567Input, licenseCtx?: Partial<LicenseContext> | null): Promise<Buffer> {
  const validation = validateColaResponse(input.finding);
  if (!validation.ok) {
    throw new Error(`COLA response cannot be rendered: missing ${validation.missing.join(", ")}`);
  }
  const html = buildColaResponseHTML(input);
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const stamped = applyLicenseToPuppeteer(html, VERITARESPONSE_FOOTER_TEMPLATE, licenseCtx);
    await setPdfContent(page, stamped.html);
    const pdfBuffer = await page.pdf({
      format: "Letter",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: stamped.footerTemplate,
      margin: { top: "14mm", right: "15mm", bottom: "16mm", left: "15mm" },
    });
    return stampPdfAuthor(pdfBuffer);
  } finally {
    await page.close();
  }
}

// AABB Nonconforming Event Report (NER) working-draft renderer. The
// scoping doc (section 4) notes AABB NER has specific Sections A-M in
// the official form, but section labels aren't authoritatively pinned
// here; the PDF mirrors the established generic-section layout and is
// framed as a working draft the lab transcribes into AABB's actual
// NER form. Minimum gate: description + phase_or_severity (used to
// carry the AABB risk level 1-5) + corrective_action.
export function validateAabbNer(finding: any): { ok: boolean; missing: string[] } {
  const missing: string[] = [];
  if (!finding) {
    return { ok: false, missing: ["finding"] };
  }
  if (!finding.description || !String(finding.description).trim()) missing.push("Nonconformance description");
  if (!finding.phase_or_severity || !String(finding.phase_or_severity).trim()) missing.push("Risk level (1 through 5)");
  if (!finding.corrective_action || !String(finding.corrective_action).trim()) missing.push("Corrective action");
  return { ok: missing.length === 0, missing };
}

function buildAabbNerHTML(input: Cms2567Input): string {
  const { finding, user } = input;
  const labName = escHtml(user?.lab_name || user?.name || "Laboratory");
  const cliaRaw = user?.clia_number || user?.cliaNumber || "";
  const clia = cliaRaw ? escHtml(cliaRaw) : "CLIA: Not on file, enter in account settings";
  const dateGen = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

  const findingNum = escHtml(finding.finding_number || `#${finding.id}`);
  const standardRef = escHtml(finding.standard_ref || "Not recorded");
  const phase = escHtml(finding.phase_or_severity || "Not classified");
  const anchor = escHtml(finding.anchor_date || "Not set");
  const due = escHtml(finding.due_date || "Event-dependent");
  const inspectionId = escHtml(finding.inspection_id || "");

  const description = escHtml(finding.description || "").replace(/\n/g, "<br>");
  const surveyorNotes = escHtml(finding.surveyor_notes || "").replace(/\n/g, "<br>");

  const immediateAction = escHtml(finding.immediate_action || "").replace(/\n/g, "<br>");
  const containment = escHtml(finding.containment || "").replace(/\n/g, "<br>");
  const rootCause = escHtml(finding.root_cause || "").replace(/\n/g, "<br>");
  const correctiveAction = escHtml(finding.corrective_action || "").replace(/\n/g, "<br>");
  const preventiveAction = escHtml(finding.preventive_action || "").replace(/\n/g, "<br>");
  const monitoringPlan = escHtml(finding.monitoring_plan || "").replace(/\n/g, "<br>");
  const completionDate = escHtml(finding.completion_date || "");
  const signedBy = escHtml(finding.signed_by || "");
  const signedAt = finding.signed_at ? escHtml(labLocalDate(finding.signed_at, true)) : "";

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>AABB Nonconforming Event Report - ${findingNum}</title>
<style>
  @page { size: Letter; margin: 14mm 15mm 16mm 15mm; }
  body { font-family: 'Calibri', 'Helvetica Neue', Arial, sans-serif; color: #28251D; font-size: 9pt; line-height: 1.4; margin: 0; }
  .header { border-bottom: 2px solid #01696F; padding-bottom: 8px; margin-bottom: 10px; }
  .header-top { display: flex; justify-content: space-between; align-items: baseline; }
  .form-id { font-size: 7.5pt; color: #7A7974; letter-spacing: 0.05em; }
  .title { font-size: 14pt; font-weight: 700; color: #01696F; margin-top: 4px; }
  .subtitle { font-size: 9pt; color: #28251D; margin-top: 2px; }
  .lab-row { display: flex; justify-content: space-between; font-size: 8.5pt; margin-top: 6px; color: #0A3A3D; font-weight: 600; }

  .ident-grid { display: grid; grid-template-columns: 1fr 1fr 1fr 1fr; gap: 4px 12px; margin-bottom: 10px; font-size: 8pt; }
  .ident-grid .label { color: #7A7974; text-transform: uppercase; letter-spacing: 0.04em; font-size: 7pt; }
  .ident-grid .value { color: #28251D; font-weight: 600; }

  .section { margin-top: 10px; }
  .section-head { background: #01696F; color: #FFFFFF; font-weight: 700; font-size: 9pt; padding: 5px 8px; letter-spacing: 0.03em; }
  .section-sub { font-size: 7.5pt; font-weight: 500; opacity: 0.85; margin-top: 1px; }
  .section-body { border: 1px solid #D4D1CA; border-top: none; padding: 8px 10px; font-size: 8.5pt; }

  .resp-element { margin-top: 8px; padding-top: 6px; border-top: 1px dashed #D4D1CA; }
  .resp-element:first-child { margin-top: 0; padding-top: 0; border-top: none; }
  .resp-label { font-size: 7pt; color: #01696F; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; margin-bottom: 2px; }
  .resp-content { font-size: 8.5pt; color: #28251D; }
  .resp-content em { color: #7A7974; font-style: italic; }
  .resp-hint { font-size: 7pt; color: #7A7974; font-style: italic; margin-top: 2px; margin-bottom: 4px; }

  .working-draft-banner { margin-top: 8px; padding: 6px 10px; background: #FFF3CD; border: 1px solid #E5C97A; border-radius: 3px; font-size: 8pt; color: #6B5A1E; }

  .director-block { margin-top: 14px; border: 1.5px solid #01696F; padding: 10px 12px; background: #F7F6F2; }
  .director-title { font-size: 8pt; font-weight: 700; color: #01696F; letter-spacing: 0.06em; text-transform: uppercase; margin-bottom: 6px; }
  .director-checkbox { display: inline-block; margin-right: 14px; font-size: 8.5pt; }
  .director-checkbox .box { display: inline-block; width: 10px; height: 10px; border: 1.5px solid #28251D; margin-right: 4px; vertical-align: middle; }
  .director-fields { display: grid; grid-template-columns: 2fr 1fr 1fr; gap: 10px; margin-top: 8px; font-size: 8pt; }
  .director-field-label { color: #7A7974; font-size: 7pt; text-transform: uppercase; letter-spacing: 0.04em; }
  .director-field-value { border-bottom: 1px solid #28251D; min-height: 16px; padding: 2px 0; font-weight: 600; }
  .director-attestation { margin-top: 8px; font-size: 7.5pt; color: #28251D; font-style: italic; }

  .footer-note { margin-top: 12px; font-size: 7pt; color: #7A7974; border-top: 1px dashed #D4D1CA; padding-top: 6px; }
</style></head><body>
  <div class="header">
    <div class="header-top">
      <div>
        <div class="form-id">AABB NONCONFORMING EVENT REPORT, WORKING DRAFT</div>
        <div class="title">AABB NER Response</div>
        <div class="subtitle">Working draft to transcribe into the official AABB Nonconforming Event Report form</div>
      </div>
      <div style="text-align:right;font-size:7.5pt;color:#7A7974;">
        Generated ${escHtml(dateGen)}<br>
        Event ${findingNum}
      </div>
    </div>
    <div class="lab-row"><span>${labName}</span><span>${clia}</span></div>
  </div>

  <div class="working-draft-banner">
    This document is a working draft of the laboratory's response. Transcribe the final content into the official AABB Nonconforming Event Report (Sections A through M) for submission per your facility's AABB procedure. If this event meets FDA reportable-event criteria, separate FDA notification is required within 45 days of discovery.
  </div>

  <div class="ident-grid">
    <div><div class="label">Event Reference</div><div class="value">${standardRef}</div></div>
    <div><div class="label">Risk Level (1 through 5)</div><div class="value">${phase}</div></div>
    <div><div class="label">Event Date</div><div class="value">${anchor}</div></div>
    <div><div class="label">Target Closure</div><div class="value">${due}</div></div>
    ${inspectionId ? `<div style="grid-column: 1 / span 4;"><div class="label">Inspection / Survey Reference</div><div class="value">${inspectionId}</div></div>` : ""}
  </div>

  <div class="section">
    <div class="section-head">
      Cited Nonconformance
      <div class="section-sub">(Event narrative, surveyor or internal reviewer notes)</div>
    </div>
    <div class="section-body">
      ${description || "<em>No nonconformance description recorded.</em>"}
      ${surveyorNotes ? `<div style="margin-top:10px;padding-top:6px;border-top:1px dashed #D4D1CA;"><div class="resp-label">Reviewer Notes</div><div class="resp-content">${surveyorNotes}</div></div>` : ""}
    </div>
  </div>

  <div class="section">
    <div class="section-head">
      Laboratory Response
      <div class="section-sub">(Required minimum: nonconformance description, risk level, corrective action)</div>
    </div>
    <div class="section-body">
      ${immediateAction ? `<div class="resp-element"><div class="resp-label">Immediate Action</div><div class="resp-content">${immediateAction}</div></div>` : ""}
      ${containment ? `<div class="resp-element"><div class="resp-label">Containment</div><div class="resp-content">${containment}</div></div>` : ""}
      ${rootCause ? `<div class="resp-element"><div class="resp-label">Root Cause Analysis</div><div class="resp-content">${rootCause}</div></div>` : ""}
      <div class="resp-element"><div class="resp-label">Corrective Action (CAPA)</div><div class="resp-content">${correctiveAction || "<em>Not recorded.</em>"}</div></div>
      ${preventiveAction ? `<div class="resp-element"><div class="resp-label">Preventive / System-Level Action</div><div class="resp-content">${preventiveAction}</div></div>` : ""}
      ${monitoringPlan ? `<div class="resp-element"><div class="resp-label">Effectiveness Monitoring</div><div class="resp-content">${monitoringPlan}</div></div>` : ""}
      ${completionDate ? `<div class="resp-element"><div class="resp-label">Completion Date</div><div class="resp-content">${completionDate}</div></div>` : ""}
    </div>
  </div>

  <div class="director-block">
    <div class="director-title">Laboratory Director or Designee Review</div>
    <div>
      <span class="director-checkbox"><span class="box"></span>Accepted</span>
      <span class="director-checkbox"><span class="box"></span>Not accepted, returned for revision</span>
    </div>
    <div class="director-fields">
      <div>
        <div class="director-field-label">Print Name / Initials</div>
        <div class="director-field-value">${signedBy || "&nbsp;"}</div>
      </div>
      <div>
        <div class="director-field-label">Signature</div>
        <div class="director-field-value">&nbsp;</div>
      </div>
      <div>
        <div class="director-field-label">Date</div>
        <div class="director-field-value">${signedAt || "&nbsp;"}</div>
      </div>
    </div>
    <div class="director-attestation">
      Final approval and clinical determination of the response rests with the laboratory director or designee. The signature above attests that the corrective and preventive actions described are accurate and will be implemented as documented before transcription into the official AABB NER form.
    </div>
  </div>

  <div class="footer-note">
    Generated by VeritaResponse&trade; from VeritaAssure&reg;. AABB uses a Nonconforming Event Report (NER) with structured Sections A through M; this PDF captures the response content as a working draft for transcription into the official form. Lead-staff review and CAPA evaluation per your facility's AABB procedure. FDA notification within 45 days is a parallel obligation when the event meets reportable criteria.
  </div>
</body></html>`;
}

export async function generateAabbNerPDF(input: Cms2567Input, licenseCtx?: Partial<LicenseContext> | null): Promise<Buffer> {
  const validation = validateAabbNer(input.finding);
  if (!validation.ok) {
    throw new Error(`AABB NER cannot be rendered: missing ${validation.missing.join(", ")}`);
  }
  const html = buildAabbNerHTML(input);
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const stamped = applyLicenseToPuppeteer(html, VERITARESPONSE_FOOTER_TEMPLATE, licenseCtx);
    await setPdfContent(page, stamped.html);
    const pdfBuffer = await page.pdf({
      format: "Letter",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: stamped.footerTemplate,
      margin: { top: "14mm", right: "15mm", bottom: "16mm", left: "15mm" },
    });
    return stampPdfAuthor(pdfBuffer);
  } finally {
    await page.close();
  }
}

// #36: internal non-conforming event (NCE) write-up. Unlike the AABB NER (framed
// as a transcription draft for an accreditor form), this is the lab's OWN internal
// record of a lab-found event, closed out by a medical-director-or-owner/admin
// signature. The signature block sits on page 1 per the PDF rules; footer and
// author stamp are the shared VeritaResponse ones. Floor: event description +
// corrective action.
export function validateInternalNce(finding: any): { ok: boolean; missing: string[] } {
  const missing: string[] = [];
  if (!finding?.description || !String(finding.description).trim()) missing.push("Event description");
  if (!finding?.corrective_action || !String(finding.corrective_action).trim()) missing.push("Corrective action");
  return { ok: missing.length === 0, missing };
}

function buildInternalNceHTML(input: Cms2567Input): string {
  const { finding, user } = input;
  const labName = escHtml(user?.lab_name || user?.name || "Laboratory");
  const cliaRaw = user?.clia_number || (user as any)?.cliaNumber || "";
  const clia = cliaRaw ? escHtml(cliaRaw) : "CLIA: Not on file, enter in account settings";
  const dateGen = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

  const findingNum = escHtml(finding.finding_number || `#${finding.id}`);
  const eventDate = escHtml(finding.event_date || finding.anchor_date || "Not recorded");
  const discoveredBy = escHtml(finding.discovered_by || "Not recorded");
  const severity = escHtml(finding.phase_or_severity || "Not classified");

  const description = escHtml(finding.description || "").replace(/\n/g, "<br>");
  const surveyorNotes = escHtml(finding.surveyor_notes || "").replace(/\n/g, "<br>");
  const immediateAction = escHtml(finding.immediate_action || "").replace(/\n/g, "<br>");
  const containment = escHtml(finding.containment || "").replace(/\n/g, "<br>");
  const rootCause = escHtml(finding.root_cause || "").replace(/\n/g, "<br>");
  const correctiveAction = escHtml(finding.corrective_action || "").replace(/\n/g, "<br>");
  const preventiveAction = escHtml(finding.preventive_action || "").replace(/\n/g, "<br>");
  const monitoringPlan = escHtml(finding.monitoring_plan || "").replace(/\n/g, "<br>");
  const completionDate = escHtml(finding.completion_date || "");
  const signedBy = escHtml(finding.signed_by || "");
  const signedAt = finding.signed_at ? escHtml(labLocalDate(finding.signed_at, true)) : "";
  const signoffRole = finding.signoff_role === "medical_director"
    ? "Signed by the medical director."
    : finding.signoff_role === "admin" ? "Signed by an owner or admin as director designee." : "";

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Internal NCE Report - ${findingNum}</title>
<style>
  @page { size: Letter; margin: 14mm 15mm 16mm 15mm; }
  body { font-family: 'Calibri', 'Helvetica Neue', Arial, sans-serif; color: #28251D; font-size: 9pt; line-height: 1.4; margin: 0; }
  .header { border-bottom: 2px solid #01696F; padding-bottom: 8px; margin-bottom: 10px; }
  .header-top { display: flex; justify-content: space-between; align-items: baseline; }
  .form-id { font-size: 7.5pt; color: #7A7974; letter-spacing: 0.05em; }
  .title { font-size: 14pt; font-weight: 700; color: #01696F; margin-top: 4px; }
  .subtitle { font-size: 9pt; color: #28251D; margin-top: 2px; }
  .lab-row { display: flex; justify-content: space-between; font-size: 8.5pt; margin-top: 6px; color: #0A3A3D; font-weight: 600; }
  .ident-grid { display: grid; grid-template-columns: 1fr 1fr 1fr 1fr; gap: 4px 12px; margin-bottom: 10px; font-size: 8pt; }
  .ident-grid .label { color: #7A7974; text-transform: uppercase; letter-spacing: 0.04em; font-size: 7pt; }
  .ident-grid .value { color: #28251D; font-weight: 600; }
  .section { margin-top: 10px; }
  .section-head { background: #01696F; color: #FFFFFF; font-weight: 700; font-size: 9pt; padding: 5px 8px; letter-spacing: 0.03em; }
  .section-sub { font-size: 7.5pt; font-weight: 500; opacity: 0.85; margin-top: 1px; }
  .section-body { border: 1px solid #D4D1CA; border-top: none; padding: 8px 10px; font-size: 8.5pt; }
  .resp-element { margin-top: 8px; padding-top: 6px; border-top: 1px dashed #D4D1CA; }
  .resp-element:first-child { margin-top: 0; padding-top: 0; border-top: none; }
  .resp-label { font-size: 7pt; color: #01696F; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; margin-bottom: 2px; }
  .resp-content { font-size: 8.5pt; color: #28251D; }
  .resp-content em { color: #7A7974; font-style: italic; }
  .director-block { margin-top: 14px; border: 1.5px solid #01696F; padding: 10px 12px; background: #F7F6F2; }
  .director-title { font-size: 8pt; font-weight: 700; color: #01696F; letter-spacing: 0.06em; text-transform: uppercase; margin-bottom: 6px; }
  .director-checkbox { display: inline-block; margin-right: 14px; font-size: 8.5pt; }
  .director-checkbox .box { display: inline-block; width: 10px; height: 10px; border: 1.5px solid #28251D; margin-right: 4px; vertical-align: middle; }
  .director-fields { display: grid; grid-template-columns: 2fr 1fr 1fr; gap: 10px; margin-top: 8px; font-size: 8pt; }
  .director-field-label { color: #7A7974; font-size: 7pt; text-transform: uppercase; letter-spacing: 0.04em; }
  .director-field-value { border-bottom: 1px solid #28251D; min-height: 16px; padding: 2px 0; font-weight: 600; }
  .director-attestation { margin-top: 8px; font-size: 7.5pt; color: #28251D; font-style: italic; }
  .footer-note { margin-top: 12px; font-size: 7pt; color: #7A7974; border-top: 1px dashed #D4D1CA; padding-top: 6px; }
</style></head><body>
  <div class="header">
    <div class="header-top">
      <div>
        <div class="form-id">INTERNAL NON-CONFORMING EVENT (NCE) REPORT</div>
        <div class="title">Internal NCE Report</div>
        <div class="subtitle">Laboratory-initiated non-conforming event, internal write-up and corrective action</div>
      </div>
      <div style="text-align:right;font-size:7.5pt;color:#7A7974;">
        Generated ${escHtml(dateGen)}<br>
        Event ${findingNum}
      </div>
    </div>
    <div class="lab-row"><span>${labName}</span><span>${clia}</span></div>
  </div>

  <div class="ident-grid">
    <div><div class="label">Event Date</div><div class="value">${eventDate}</div></div>
    <div><div class="label">Discovered By</div><div class="value">${discoveredBy}</div></div>
    <div><div class="label">Severity / Impact</div><div class="value">${severity}</div></div>
    <div><div class="label">Event Reference</div><div class="value">${findingNum}</div></div>
  </div>

  <div class="section">
    <div class="section-head">
      Event Description
      <div class="section-sub">(What happened, how it was found, immediate impact)</div>
    </div>
    <div class="section-body">
      ${description || "<em>No event description recorded.</em>"}
      ${surveyorNotes ? `<div style="margin-top:10px;padding-top:6px;border-top:1px dashed #D4D1CA;"><div class="resp-label">Additional Notes</div><div class="resp-content">${surveyorNotes}</div></div>` : ""}
    </div>
  </div>

  <div class="section">
    <div class="section-head">
      Corrective and Preventive Action
      <div class="section-sub">(Investigation, root cause, and the actions taken)</div>
    </div>
    <div class="section-body">
      ${immediateAction ? `<div class="resp-element"><div class="resp-label">Immediate Action</div><div class="resp-content">${immediateAction}</div></div>` : ""}
      ${containment ? `<div class="resp-element"><div class="resp-label">Containment</div><div class="resp-content">${containment}</div></div>` : ""}
      ${rootCause ? `<div class="resp-element"><div class="resp-label">Root Cause Analysis</div><div class="resp-content">${rootCause}</div></div>` : ""}
      <div class="resp-element"><div class="resp-label">Corrective Action</div><div class="resp-content">${correctiveAction || "<em>Not recorded.</em>"}</div></div>
      ${preventiveAction ? `<div class="resp-element"><div class="resp-label">Preventive / System-Level Action</div><div class="resp-content">${preventiveAction}</div></div>` : ""}
      ${monitoringPlan ? `<div class="resp-element"><div class="resp-label">Effectiveness Monitoring</div><div class="resp-content">${monitoringPlan}</div></div>` : ""}
      ${completionDate ? `<div class="resp-element"><div class="resp-label">Completion Date</div><div class="resp-content">${completionDate}</div></div>` : ""}
    </div>
  </div>

  <div class="director-block">
    <div class="director-title">Medical Director or Designee Approval</div>
    <div>
      <span class="director-checkbox"><span class="box"></span>Accepted</span>
      <span class="director-checkbox"><span class="box"></span>Not accepted, returned for revision</span>
    </div>
    <div class="director-fields">
      <div>
        <div class="director-field-label">Print Name / Initials</div>
        <div class="director-field-value">${signedBy || "&nbsp;"}</div>
      </div>
      <div>
        <div class="director-field-label">Signature</div>
        <div class="director-field-value">&nbsp;</div>
      </div>
      <div>
        <div class="director-field-label">Date</div>
        <div class="director-field-value">${signedAt || "&nbsp;"}</div>
      </div>
    </div>
    <div class="director-attestation">
      This internal non-conforming event is reviewed and approved by the medical director or designee. ${signoffRole} Final determination of the corrective and preventive actions rests with the laboratory director or designee.
    </div>
  </div>

  <div class="footer-note">
    Generated by VeritaResponse&trade; from VeritaAssure&reg;. This is the laboratory's internal record of a lab-found non-conforming event and its corrective action, for internal quality-management use. It is not a survey, inspection, or proficiency-testing response.
  </div>
</body></html>`;
}

export async function generateInternalNcePDF(input: Cms2567Input, licenseCtx?: Partial<LicenseContext> | null): Promise<Buffer> {
  const validation = validateInternalNce(input.finding);
  if (!validation.ok) {
    throw new Error(`Internal NCE report cannot be rendered: missing ${validation.missing.join(", ")}`);
  }
  const html = buildInternalNceHTML(input);
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const stamped = applyLicenseToPuppeteer(html, VERITARESPONSE_FOOTER_TEMPLATE, licenseCtx);
    await setPdfContent(page, stamped.html);
    const pdfBuffer = await page.pdf({
      format: "Letter",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: stamped.footerTemplate,
      margin: { top: "14mm", right: "15mm", bottom: "16mm", left: "15mm" },
    });
    return stampPdfAuthor(pdfBuffer);
  } finally {
    await page.close();
  }
}

// ─── VeritaResponse entry-type reports (Michael 2026-10-26, mock D3, D5, D7) ─────────────────────────────────
// PT investigation (and its alternative-assessment variant), FDA deviation investigation summary, and the QC event
// and patient look-back report. Layouts approved from Product Specs\VeritaResponse\VeritaResponse_Report_Layouts_
// MOCK_2026-10-26.pdf. House style of the internal NCE report; the medical director or designee block sits on
// page 1; CFR is the only regulation quoted.
export type TypeReportKind = "pt_failure" | "aaa_escalation" | "fda_deviation" | "qc_escalation";
export const TYPE_REPORT_KINDS: TypeReportKind[] = ["pt_failure", "aaa_escalation", "fda_deviation", "qc_escalation"];
export interface TypeReportInput extends Cms2567Input {
  // QC escalations: the run behind the finding (analyte, level, lot, rule, value, date, instrument).
  qc?: { analyte?: string | null; level?: string | null; lot_number?: string | null; rule_code?: string | null; result_value?: any; result_date?: string | null; instrument?: string | null; voided_at?: string | null } | null;
}

const filledVal = (v: any) => v !== undefined && v !== null && String(v).trim() !== "";
// Printable height of a Letter page with 14 mm and 16 mm margins is about 943 px; CI fonts lay out about 19 px taller
// than local (reference_pdf_guard_ci_font_offset), so page 1 is treated as ending at 900 px.
const TYPE_REPORT_PAGE1_LIMIT_PX = 900;
// The whole report counts as one page only with headroom below the 943 px printable height.
const TYPE_REPORT_FITS_ONE_PAGE_PX = 930;
export function validateTypeReport(finding: any): { ok: boolean; missing: string[] } {
  const missing: string[] = [];
  const d = parseTypeDetails(finding?.type_details);
  if (!filledVal(finding?.description)) missing.push("What happened");
  if (!filledVal(finding?.corrective_action)) missing.push("Corrective action");
  if (finding?.source_type === "pt_failure") {
    const answered = Object.values(d.pt_checklist || {}).some((r: any) => filledVal(r?.answer));
    if (!answered) missing.push("Investigation checklist (at least one answer)");
  } else if (finding?.source_type === "qc_escalation") {
    if (!filledVal(d.lookback_results) && !filledVal(d.patient_impact)) missing.push("Patient look-back (results evaluated or patient impact)");
  } else if (finding?.source_type === "aaa_escalation") {
    if (!filledVal(d.aaa_results)) missing.push("Results against the criteria");
  } else if (finding?.source_type === "fda_deviation") {
    if (!filledVal(d.fda_disposition)) missing.push("Disposition of the product");
  }
  return { ok: missing.length === 0, missing };
}

const TYPE_REPORT_CSS = `
  @page { size: Letter; margin: 14mm 15mm 16mm 15mm; }
  body { font-family: 'Calibri', 'Helvetica Neue', Arial, sans-serif; color: #28251D; font-size: 9pt; line-height: 1.4; margin: 0; }
  .header { border-bottom: 2px solid #01696F; padding-bottom: 8px; margin-bottom: 10px; }
  .header-top { display: flex; justify-content: space-between; align-items: baseline; }
  .form-id { font-size: 7.5pt; color: #7A7974; letter-spacing: 0.05em; }
  .title { font-size: 14pt; font-weight: 700; color: #01696F; margin-top: 4px; }
  .subtitle { font-size: 9pt; color: #28251D; margin-top: 2px; }
  .lab-row { display: flex; justify-content: space-between; font-size: 8.5pt; margin-top: 6px; color: #0A3A3D; font-weight: 600; }
  .ident-grid { display: grid; grid-template-columns: 1fr 1fr 1fr 1fr; gap: 4px 12px; margin-bottom: 8px; font-size: 8pt; }
  .ident-grid .label { color: #7A7974; text-transform: uppercase; letter-spacing: 0.04em; font-size: 7pt; }
  .ident-grid .value { color: #28251D; font-weight: 600; }
  .section { margin-top: 8px; }
  .section-head { background: #01696F; color: #FFFFFF; font-weight: 700; font-size: 9pt; padding: 4px 8px; letter-spacing: 0.03em; }
  .section-sub { font-size: 7.5pt; font-weight: 500; opacity: 0.85; margin-top: 1px; }
  .section-body { border: 1px solid #D4D1CA; border-top: none; padding: 6px 10px; font-size: 8.5pt; }
  .resp-element { margin-top: 6px; padding-top: 5px; border-top: 1px dashed #D4D1CA; }
  .resp-element:first-child { margin-top: 0; padding-top: 0; border-top: none; }
  .resp-label { font-size: 7pt; color: #01696F; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; margin-bottom: 1px; }
  .resp-content em { color: #7A7974; font-style: italic; }
  table.chk { width: 100%; border-collapse: collapse; font-size: 8pt; }
  table.chk th { background: #E6F2F2; color: #0A3A3D; text-align: left; padding: 3px 5px; font-size: 7.5pt; }
  table.chk td { border-bottom: 1px solid #D0D0D0; padding: 3px 5px; vertical-align: top; }
  table.chk tr:nth-child(even) td { background: #EBF3F8; }
  .ans-yes { color: #437A22; font-weight: 700; } .ans-no { color: #A12C7B; font-weight: 700; } .ans-na, .ans-none { color: #7A7974; font-weight: 700; }
  .ans-yes, .ans-no, .ans-na, .ans-none { white-space: nowrap; } /* "Not answered" stays on one line (2026-10-27) */
  .status-bad { font-weight: 700; color: #A12C7B; }
  .cite { font-size: 7.5pt; color: #0A3A3D; font-style: italic; margin-top: 4px; }
  .director-block { margin-top: 10px; border: 1.5px solid #01696F; padding: 8px 12px; background: #F7F6F2; page-break-inside: avoid; }
  .director-title { font-size: 8pt; font-weight: 700; color: #01696F; letter-spacing: 0.06em; text-transform: uppercase; margin-bottom: 5px; }
  .director-checkbox { display: inline-block; margin-right: 14px; font-size: 8.5pt; }
  .director-checkbox .box { display: inline-block; width: 10px; height: 10px; border: 1.5px solid #28251D; margin-right: 4px; vertical-align: middle; }
  .director-fields { display: grid; grid-template-columns: 2fr 1fr 1fr; gap: 10px; margin-top: 6px; font-size: 8pt; }
  .director-field-label { color: #7A7974; font-size: 7pt; text-transform: uppercase; letter-spacing: 0.04em; }
  .director-field-value { border-bottom: 1px solid #28251D; min-height: 14px; padding: 2px 0; font-weight: 600; }
  .director-attestation { margin-top: 6px; font-size: 7.5pt; font-style: italic; }
  .footer-note { margin-top: 8px; font-size: 7pt; color: #7A7974; border-top: 1px dashed #D4D1CA; padding-top: 5px; }
`;

function buildTypeReportHTML(input: TypeReportInput, directorFirst = false): string {
  const { finding, user, qc } = input;
  const kind = finding.source_type as TypeReportKind;
  const d = parseTypeDetails(finding.type_details);
  const txt = (val: any, fallback = "Not recorded") => (filledVal(val) ? escHtml(String(val)).replace(/\n/g, "<br>") : `<em>${fallback}</em>`);
  const one = (val: any, fallback = "Not recorded") => (filledVal(val) ? escHtml(String(val)) : fallback);
  const optLabel = (opts: readonly { value: string; label: string }[], val: any) => opts.find((o) => o.value === val)?.label || "";
  const labName = escHtml(user?.lab_name || user?.name || "Laboratory");
  const cliaRaw = user?.clia_number || (user as any)?.cliaNumber || "";
  const clia = cliaRaw ? `CLIA: ${escHtml(cliaRaw)}` : "CLIA: Not on file, enter in account settings";
  const dateGen = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
  const num = escHtml(finding.finding_number || `#${finding.id}`);
  const head = (formId: string, title: string, sub: string, ref: string) => `
  <div class="header">
    <div class="header-top">
      <div><div class="form-id">${formId}</div><div class="title">${title}</div><div class="subtitle">${sub}</div></div>
      <div style="text-align:right;font-size:7.5pt;color:#7A7974;">Generated ${escHtml(dateGen)}<br>${ref}</div>
    </div>
    <div class="lab-row"><span>${labName}</span><span>${clia}</span></div>
  </div>`;
  const ident = (pairs: [string, string][]) => `<div class="ident-grid">${pairs.map(([l, val]) => `<div><div class="label">${l}</div><div class="value">${val}</div></div>`).join("")}</div>`;
  const section = (title: string, sub: string, body: string) => `<div class="section"><div class="section-head">${title}${sub ? `<div class="section-sub">${sub}</div>` : ""}</div><div class="section-body">${body}</div></div>`;
  const el = (label: string, html: string) => `<div class="resp-element"><div class="resp-label">${label}</div><div class="resp-content">${html}</div></div>`;
  const ans = (a: string) => {
    const label = a === "yes" ? "Yes" : a === "no" ? "No" : a === "na" ? "N/A" : "Not answered";
    return `<span class="ans-${a === "yes" || a === "no" || a === "na" ? a : "none"}">${label}</span>`;
  };
  const yn = (x: any) => ans(x === 1 || x === "1" || x === true ? "yes" : x === 0 || x === "0" || x === false ? "no" : "");
  const capa = (extra: [string, any][] = []) => section("Corrective and Preventive Action", "(Root cause and the actions taken)", [
    ...(filledVal(finding.immediate_action) ? [el("Immediate action", txt(finding.immediate_action))] : []),
    ...(filledVal(finding.containment) ? [el("Containment", txt(finding.containment))] : []),
    el("Root cause", txt(finding.root_cause)),
    el("Corrective action", txt(finding.corrective_action)),
    ...(filledVal(finding.preventive_action) ? [el("Preventive action", txt(finding.preventive_action))] : []),
    ...extra.filter(([, val]) => filledVal(val)).map(([l, val]) => el(l, txt(val))),
    ...(filledVal(finding.monitoring_plan) ? [el("Monitoring", txt(finding.monitoring_plan))] : []),
    ...(filledVal(finding.completion_date) ? [el("Completion date", txt(finding.completion_date))] : []),
  ].join(""));
  const signedBy = escHtml(finding.signed_by || "");
  const signedAt = finding.signed_at ? escHtml(labLocalDate(finding.signed_at, true)) : "";
  const director = (what: string) => `
  <div class="director-block">
    <div class="director-title">Medical Director or Designee Review</div>
    <div><span class="director-checkbox"><span class="box"></span>Accepted</span><span class="director-checkbox"><span class="box"></span>Not accepted, returned for revision</span></div>
    <div class="director-fields">
      <div><div class="director-field-label">Print Name / Initials</div><div class="director-field-value">${signedBy || "&nbsp;"}</div></div>
      <div><div class="director-field-label">Signature</div><div class="director-field-value">&nbsp;</div></div>
      <div><div class="director-field-label">Date</div><div class="director-field-value">${signedAt || "&nbsp;"}</div></div>
    </div>
    <div class="director-attestation">${what} Final approval and clinical determination must be made by the laboratory director or designee.</div>
  </div>`;
  const doc = (title: string, body: string) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title} - ${num}</title><style>${TYPE_REPORT_CSS}</style></head><body>${body}</body></html>`;

  if (kind === "pt_failure") {
    const pct = ptScorePercent(finding.pt_score);
    const status = pct == null ? "See score" : pct < 80 ? `<span class="status-bad">Unsatisfactory</span>` : "At or above 80 percent";
    const rows = PT_CHECKLIST.map((it) => {
      const r = (d.pt_checklist || {})[it.value] || {};
      return `<tr><td>${escHtml(it.label)}</td><td>${ans(r.answer || "")}</td><td>${filledVal(r.note) ? escHtml(r.note) : ""}</td></tr>`;
    }).join("");
    return doc("PT Investigation Report", `
      ${head("PROFICIENCY TESTING INVESTIGATION", "PT Investigation Report", "Evaluation of an unsatisfactory proficiency testing result and the corrective action taken", `PT Failure ${num}`)}
      ${ident([["Program", one(finding.pt_program)], ["Event", one(finding.pt_event)], ["Analyte", one(finding.pt_analyte)], ["Score", one(finding.pt_score)],
               ["Evaluation received", one(finding.anchor_date)], ["Target date", one(finding.due_date)], ["Event status", status], ["Root cause category", escHtml(rootCauseLabel(finding.root_cause_category) || "Not selected")]])}
      ${directorFirst ? director("This proficiency testing investigation is reviewed by the medical director or designee.") : ""}
      ${section("What Happened", "", txt(finding.description))}
      ${section("Investigation Checklist", "(42 CFR 493.1236(a): the laboratory must review and evaluate the results obtained on proficiency testing)",
        `<table class="chk"><tr><th style="width:30%">Area</th><th style="width:11%">Answer</th><th>What was checked and found</th></tr>${rows}</table>`)}
      ${capa([["Evidence of correction (kept for CMS)", d.evidence_of_correction]])}
      ${directorFirst ? "" : director("This proficiency testing investigation is reviewed by the medical director or designee.")}
      <div class="footer-note">Generated by VeritaResponse&trade; from VeritaAssure&reg;. All proficiency testing evaluation and verification activities must be documented (42 CFR 493.1236(d)).</div>`);
  }
  if (kind === "aaa_escalation") {
    return doc("Alternative Assessment Investigation Report", `
      ${head("ALTERNATIVE PERFORMANCE ASSESSMENT", "Alternative Assessment Investigation Report", "Accuracy verification that failed, the investigation and the corrective action", `Alternative Assessment ${num}`)}
      ${ident([["Reference", one(finding.standard_ref)], ["Escalated", one(finding.anchor_date)], ["Target date", one(finding.due_date)], ["Next verification", one(d.aaa_next_date)],
               ["Patient impact", escHtml(optLabel(PATIENT_IMPACT, d.patient_impact) || "Not recorded")], ["Status", one(finding.status)], ["", ""], ["", ""]])}
      ${directorFirst ? director("This alternative assessment investigation is reviewed by the medical director or designee.") : ""}
      ${section("What Happened", "", txt(finding.description))}
      ${section("Accuracy Verification", "(42 CFR 493.1236(c): at least twice annually, the laboratory must verify the accuracy of tests without CMS-approved proficiency testing)",
        el("How accuracy was verified", txt(d.aaa_method)) + el("Acceptance criteria", txt(d.aaa_criteria)) + el("Results against the criteria", txt(d.aaa_results)))}
      ${capa()}
      ${directorFirst ? "" : director("This alternative assessment investigation is reviewed by the medical director or designee.")}
      <div class="footer-note">Generated by VeritaResponse&trade; from VeritaAssure&reg; from a VeritaPT&trade; alternative assessment. All proficiency testing evaluation and verification activities must be documented (42 CFR 493.1236(d)).</div>`);
  }
  if (kind === "fda_deviation") {
    const all3 = finding.fda_affects_product === 1 && finding.fda_in_facility === 1 && finding.fda_distributed === 1;
    const anyNo = finding.fda_affects_product === 0 || finding.fda_in_facility === 0 || finding.fda_distributed === 0;
    const reportable = all3 ? `<span class="status-bad">Yes (all three criteria)</span>` : anyNo ? "No" : "Not determined";
    const product = String(finding.fda_product_type || "").replace(/_/g, " ");
    return doc("FDA Deviation Investigation Summary", `
      ${head("BIOLOGICAL PRODUCT DEVIATION", "FDA Deviation Investigation Summary", "Investigation record and the facts for Form FDA 3486 (21 CFR 606.171)", `FDA Product Deviation ${num}`)}
      ${ident([["Product", one(product)], ["Unit / product ID", one(finding.fda_product_id)], ["Event kind", one(String(finding.fda_event_kind || "").replace(/_/g, " "))], ["Information date", one(finding.fda_info_date)],
               ["Reportable", reportable], ["Report by", one(finding.fda_report_due, all3 ? "Not recorded" : "Not reportable")], ["Submitted", one(finding.fda_submitted_date, "Not submitted")], ["Confirmation (BPDR)", one(finding.fda_confirmation_number)]])}
      ${directorFirst ? director("This biological product deviation investigation is reviewed by the medical director or designee.") : ""}
      ${section("Reportability (21 CFR 606.171(b))", "",
        `<table class="chk"><tr><th>Criterion</th><th style="width:12%">Answer</th></tr>
         <tr><td>A deviation or unexpected event that may affect the safety, purity or potency of the product</td><td>${yn(finding.fda_affects_product)}</td></tr>
         <tr><td>Occurred in this facility or one under contract</td><td>${yn(finding.fda_in_facility)}</td></tr>
         <tr><td>The product was distributed</td><td>${yn(finding.fda_distributed)}</td></tr></table>
         <div class="cite">21 CFR 606.171(c): report not later than 45 calendar days from acquiring the information; 606.171(d): report on Form FDA-3486.</div>`)}
      ${section("Event and Disposition", "", el("What happened", txt(finding.description)) + el("Disposition", escHtml(optLabel(FDA_DISPOSITIONS, d.fda_disposition) || "Not recorded") + (filledVal(d.fda_disposition_note) ? `<br>${txt(d.fda_disposition_note)}` : "")))}
      ${capa()}
      ${directorFirst ? "" : director("This biological product deviation investigation is reviewed by the medical director or designee.")}
      <div class="footer-note">Generated by VeritaResponse&trade; from VeritaAssure&reg;. This summary is not Form FDA 3486. Deviations should be investigated whether or not they are reportable (21 CFR 606.171(f)).</div>`);
  }
  // qc_escalation
  const analyteLevel = [qc?.analyte, qc?.level].filter(filledVal).join(", ");
  const valueDate = [filledVal(qc?.result_value) ? String(qc?.result_value) : "", qc?.result_date ? String(qc.result_date).slice(0, 10) : "", qc?.voided_at ? "run voided" : ""].filter(Boolean).join(", ");
  // The escalation names the finding "QC-<rule>", or "QC-QC" when the corrective action was not tied to a rule.
  const fromNumber = String(finding.finding_number || "").replace(/^QC-/, "");
  const rule = qc?.rule_code || (fromNumber && fromNumber !== "QC" ? fromNumber : "");
  return doc("QC Event Report", `
    ${head("QC EVENT AND PATIENT LOOK-BACK", "QC Event Report", "Control results outside the laboratory's criteria, the patient look-back and the corrective action", `QC Event ${num}`)}
    ${ident([["Analyte / level", one(analyteLevel)], ["Control lot", one(qc?.lot_number)], ["Rule", one(rule)], ["Value / run date", one(valueDate)],
             ["Instrument", one(qc?.instrument)], ["Escalated", one(finding.anchor_date)], ["Target date", one(finding.due_date)], ["Cause", escHtml(optLabel(QC_CAUSES, d.qc_cause) || "Not recorded")]])}
    ${directorFirst ? director("This QC event and patient look-back are reviewed by the medical director or designee.") : ""}
    ${section("QC Event and Rerun", "", el("QC event", txt(finding.description)) + el("Rerun and its outcome", txt(d.qc_rerun)))}
    ${section("Patient Look-back", "(42 CFR 493.1282(b)(2): all patient test results obtained in the unacceptable test run and since the last acceptable test run must be evaluated)",
      el("Runs reviewed", txt(d.lookback_runs)) + el("Patient results evaluated", txt(d.lookback_results)) + el("Patient impact", escHtml(optLabel(PATIENT_IMPACT, d.patient_impact) || "Not recorded")) + el("Corrected reports issued", txt(d.lookback_corrected, "None recorded")))}
    ${capa()}
    ${directorFirst ? "" : director("This QC event and patient look-back are reviewed by the medical director or designee.")}
    <div class="footer-note">Generated by VeritaResponse&trade; from VeritaAssure&reg; from a VeritaQC&trade; corrective action.</div>`);
}

export function typeReportHTMLForTest(input: TypeReportInput, directorFirst = false): string { return buildTypeReportHTML(input, directorFirst); }

// Lays the report out in `page` at the printed width (in the same browser that prints it, so the server's fonts are
// the ones measured) and picks the layout. The default layout keeps the review block at the foot of the report; it is
// used only when the whole report fits on page 1. Otherwise the block moves right under the identification grid, so it
// stays on page 1 and page 2 carries real content rather than a stray line (the "dead page" class, CLAUDE.md section 5).
export async function layoutTypeReport(page: any, input: TypeReportInput, licenseCtx?: Partial<LicenseContext> | null) {
  await page.setViewport({ width: 703, height: 943 });
  await page.emulateMediaType("print");
  const measure = () => page.evaluate(() => {
    const el = document.querySelector(".director-block");
    // The report ends at its footer note; the license terms page that follows is part of the same HTML, so the
    // document height is not the report height.
    const end = document.querySelector(".footer-note");
    return { total: end ? end.getBoundingClientRect().bottom + window.scrollY : 0, director: el ? el.getBoundingClientRect().bottom + window.scrollY : 0 };
  });
  let stamped = applyLicenseToPuppeteer(buildTypeReportHTML(input), VERITARESPONSE_FOOTER_TEMPLATE, licenseCtx);
  await setPdfContent(page, stamped.html);
  let m = await measure();
  let directorFirst = false;
  if (m.total > TYPE_REPORT_FITS_ONE_PAGE_PX || m.director > TYPE_REPORT_PAGE1_LIMIT_PX) {
    directorFirst = true;
    stamped = applyLicenseToPuppeteer(buildTypeReportHTML(input, true), VERITARESPONSE_FOOTER_TEMPLATE, licenseCtx);
    await setPdfContent(page, stamped.html);
    m = await measure();
  }
  return { stamped, directorFirst, totalPx: m.total, directorBottomPx: m.director };
}

export async function generateTypeReportPDF(input: TypeReportInput, licenseCtx?: Partial<LicenseContext> | null): Promise<Buffer> {
  if (!TYPE_REPORT_KINDS.includes(input.finding?.source_type)) throw new Error("No report for this entry type");
  const validation = validateTypeReport(input.finding);
  if (!validation.ok) throw new Error(`Report cannot be rendered: missing ${validation.missing.join(", ")}`);
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const { stamped } = await layoutTypeReport(page, input, licenseCtx);
    const pdfBuffer = await page.pdf({
      format: "Letter",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: stamped.footerTemplate,
      margin: { top: "14mm", right: "15mm", bottom: "16mm", left: "15mm" },
    });
    return stampPdfAuthor(pdfBuffer);
  } finally {
    await page.close();
  }
}

// ─── VeritaCEU: per-employee Continuing Education transcript (phase 3) ────────
// Internal-use CE record for license renewal / surveys. No director signature
// (it is a personnel record, not a compliance verdict). Lists the employee's CE
// credits and their cycle status against the assigned requirement.
export interface CeuTranscriptInput {
  labName: string;
  cliaNumber: string;
  employeeName: string;
  employeeTitle: string | null;
  requirementName: string | null;
  required: number;
  cycleMonths: number;
  cycleStart: string;
  earned: number;
  remaining: number;
  pct: number;
  met: boolean;
  entries: { title: string | null; credits: number; activityDate: string | null; createdAt: string; inCycle: boolean }[];
}

const CEU_TRANSCRIPT_FOOTER = `<div style="width:100%;padding:4px 15mm;font-family:sans-serif">
  <div style="border-top:1px solid #d2d7dc;padding-top:3px">
    <div style="display:flex;justify-content:space-between;font-size:7px;color:#646e78;margin-top:2px">
      <span>VeritaAssure® | VeritaCEU™ | Confidential - For Internal Lab Use Only</span>
      <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
    </div>
  </div>
</div>`;

function ceuEsc(s: string): string {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function buildCeuTranscriptHTML(input: CeuTranscriptInput): string {
  const statusColor = input.met ? PASS : "#d97706";
  const statusLabel = input.met ? "Cycle met" : `${input.remaining} credit${input.remaining === 1 ? "" : "s"} remaining`;
  const sorted = [...input.entries].sort((a, b) => {
    const da = a.activityDate || String(a.createdAt).slice(0, 10);
    const dbb = b.activityDate || String(b.createdAt).slice(0, 10);
    return da < dbb ? 1 : da > dbb ? -1 : 0;
  });
  const rows = sorted.map((e, i) => {
    const date = e.activityDate || String(e.createdAt).slice(0, 10);
    return `<tr class="${i % 2 === 1 ? "stripe" : ""}">
      <td style="font-size:8pt;white-space:nowrap">${ceuEsc(date)}</td>
      <td style="font-size:8pt">${ceuEsc(e.title || "(untitled activity)")}</td>
      <td style="font-size:8pt;text-align:center">${e.credits}</td>
      <td style="font-size:8pt;text-align:center">${e.inCycle ? "Yes" : "No"}</td>
    </tr>`;
  }).join("");
  const totalLogged = input.entries.reduce((s, e) => s + (Number(e.credits) || 0), 0);

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${CSS}</style></head><body>
    <div class="report-header">
      <div>
        <div class="logo">VeritaCEU™</div>
        <div class="logo-sub">by Veritas Lab Services - veritaslabservices.com</div>
        <div style="font-size:8.5pt;font-weight:600;color:#28251D;margin-top:1px;">${ceuEsc(input.labName || "Laboratory")}</div>
        <div style="font-size:8pt;color:${input.cliaNumber ? "#555" : "#999"};margin-top:2px;">CLIA: ${ceuEsc(input.cliaNumber || "Not on file - enter your CLIA number in account settings")}</div>
      </div>
      <div class="header-right">Generated ${today()}</div>
    </div>
    <div class="report-title">Continuing Education Transcript</div>
    <div class="report-title-sub">${ceuEsc(input.employeeName)}${input.employeeTitle ? ` &middot; ${ceuEsc(input.employeeTitle)}` : ""}</div>
    <hr class="divider">

    <div style="display:flex;gap:18px;align-items:flex-start;margin:6px 0 10px;">
      <div style="flex:0 0 auto;text-align:center;padding:6px 16px;border:1px solid #e2e8f0;border-radius:6px;background:#f8fafc;">
        <div style="font-size:20pt;font-weight:700;color:${statusColor};line-height:1.2">${input.earned} / ${input.required}</div>
        <div style="font-size:7pt;color:${MUTED};text-transform:uppercase;letter-spacing:0.04em">Credits this cycle</div>
      </div>
      <div style="flex:1;font-size:8.5pt;color:#28251D;line-height:1.6">
        <div><strong>Requirement:</strong> ${ceuEsc(input.requirementName || "ASCP CMP (default)")}, ${input.required} credits every ${input.cycleMonths} months</div>
        <div><strong>Cycle window:</strong> ${ceuEsc(input.cycleStart)} to ${today()}</div>
        <div><strong>Status:</strong> <span style="color:${statusColor};font-weight:700">${statusLabel}</span> (${input.pct}%)</div>
        <div style="color:${MUTED};font-size:7.5pt;margin-top:2px">${input.entries.length} logged activit${input.entries.length === 1 ? "y" : "ies"}, ${totalLogged} credits total; ${input.earned} inside the current cycle.</div>
      </div>
    </div>

    <table>
      <thead><tr><th style="width:90px">Date</th><th>Continuing Education Activity</th><th style="width:60px;text-align:center">Credits</th><th style="width:70px;text-align:center">In cycle</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="4" style="font-size:8pt;color:${MUTED};text-align:center;padding:12px">No continuing education logged.</td></tr>`}</tbody>
    </table>

    <div style="margin-top:14px;font-size:7.5pt;color:${MUTED};font-style:italic;line-height:1.5;">This transcript is an internal record generated from the lab's VeritaStaff continuing-education log. It is not a certificate of completion; retain the issuing provider's certificates as the primary documentation. The ASCP CMP standard is 36 points every 3 years; your lab may set a different requirement.</div>
  </body></html>`;
}

export async function generateCeuTranscriptPDF(input: CeuTranscriptInput, licenseCtx?: Partial<LicenseContext> | null): Promise<Buffer> {
  const html = buildCeuTranscriptHTML(input);
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const stamped = applyLicenseToPuppeteer(html, CEU_TRANSCRIPT_FOOTER, licenseCtx);
    await setPdfContent(page, stamped.html);
    const pdfBuffer = await page.pdf({
      format: "Letter",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: stamped.footerTemplate,
      margin: { top: "14mm", right: "15mm", bottom: "20mm", left: "15mm" },
    });
    return stampPdfAuthor(pdfBuffer);
  } finally {
    await page.close();
  }
}
