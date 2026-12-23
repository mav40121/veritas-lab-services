import { useParams, Link } from "wouter";
import { useIsReadOnly } from "@/components/SubscriptionBanner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { StudyPointExclusionDialog } from "@/components/StudyPointExclusionDialog";
import { StudyAmrDialog } from "@/components/StudyAmrDialog";
import { StudyFinalizeDialog, useStudySignAs } from "@/components/StudyFinalizeDialog";
import { StudyCensoringPolicyDialog } from "@/components/StudyCensoringPolicyDialog";
import { StudyArchiveDialog } from "@/components/StudyArchiveDialog";
import { StudyNotes } from "@/components/StudyNotes";
import { StudyHistoryPanel } from "@/components/StudyHistoryPanel";
import { StudyFindingPanel } from "@/components/StudyFindingPanel";
import { StudyDeviationsPanel } from "@/components/StudyDeviationsPanel";
import { hasRunDetails, runDetailRows } from "@shared/studyRunDetails";
import { studyLotRows } from "@shared/studyLotRows";
import { generateNarrative, studyTeaDisplay as formatTeaDisplay, isUnitsCriterion } from "@/lib/studyNarrative";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { apiRequest } from "@/lib/queryClient";
import { refreshSavedStudy } from "@/lib/freshRecord";
import { authHeaders } from "@/lib/auth";
import { downloadPdfToken } from "@/lib/utils";
import { useAuth } from "@/components/AuthContext";
import { useLocation, useSearch } from "wouter";
import {
  calculateStudy,
  calculateCalVerCorrelation,
  calculateMethodComparison,
  calculatePrecision,
  calculateLotToLot,
  calculatePTCoag,
  calculateQCRange,
  calculateMultiAnalyteCoag,
  calculateQualitative,
  calculateSemiQuant,
  isCalVer,
  isCalVerCorrelation,
  isMethodComp,
  isPrecision,
  isLotToLot,
  isPTCoag,
  isQCRange,
  isMultiAnalyteCoag,
  isQualitative,
  isSemiQuant,
  type StudyResults,
  type CalVerResults,
  type MethodCompResults,
  type QualitativeResults,
  type SemiQuantResults,
  type PrecisionResults,
  type LotToLotResults,
  type PTCoagResults,
  type QCRangeResults,
  type MultiAnalyteResults,
  type RefIntervalResults,
  type PrecisionDataPoint,
  type DataPoint,
  type QCRangeDataPoint,
  calculateRefInterval,
  isRefInterval,
  calculateSensitivity,
  type SensitivityResults,
  type SensitivityInput,
} from "@/lib/calculations";
import type { Study } from "@shared/schema";
import { isCensored, censorValueForMath, type CensoringPolicy } from "@shared/censoring";
import { computeStudyResults } from "@/lib/studyResults";
import { evaluateHeparinRange, normalizeHeparinInput, heparinRangeNarrative, heparinRangeChartSVG } from "@shared/heparinRange";
import { evaluateManualDiff } from "@shared/rumke";
import { labLocaleDate } from "@/lib/labDate";
import { teaLabelFor } from "@shared/regulatedAnalytes";
import { printedPresetLabel } from "@shared/studyCriterion";
import { CAL_VER_CORRELATION_TITLE } from "@shared/studyTypeNames";
import { instrumentListText, studyInstrumentsText, readableInstrumentName, SHARED_VALUES_NOTE, sharedValueColumns } from "@shared/studyInstrumentNames";
// M6: a column saved as "nickname, model" reads "nickname (model)" wherever the screen prints it, each side of "X vs. Y" too.
const readableLabel = (s: string) => String(s).split(" vs. ").map(readableInstrumentName).join(" vs. ");
import { CLIA_PRESETS } from "@shared/cliaPresets";
import { LOD_FACTOR_FORMULA, lodFactorWorking } from "@shared/lodFactor";
import { RegressionModelNote, ResidualPlotCard, PrecisionProfileCard, chosenLineSegment } from "@/components/RegressionCharts";
import { chosenRegression, methodCompResidualPoints, linearityResidualPoints } from "@/lib/calculations";
// The preset name shown beside a study's criterion, by the PDF's rule (Q275 = 1; shared/studyCriterion.ts printedPresetLabel).
const presetSuffix = (study: Study): string => { const l = printedPresetLabel(study, CLIA_PRESETS); return l ? ` (${l})` : ""; };

import {
  ScatterChart,
  Scatter,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  Legend,
  LineChart,
  Line,
  ResponsiveContainer,
} from "recharts";
import { FileDown, FileSpreadsheet, ArrowLeft, CheckCircle2, XCircle, Loader2, BookOpen, Archive, ArchiveRestore, GitBranch, Pencil, AlertTriangle } from "lucide-react";
import React, { useState, useCallback, useEffect } from "react";
import { API_BASE, responseErrorText } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useLabRoute } from "@/hooks/useLabRoute";
import { downloadCsv } from "@/lib/csvExport";
import { studyToCsv, defaultCsvFilename } from "@/lib/studyCsvAdapter";
import { StudyExportButtons } from "@/components/StudyExportButtons";
import { LabRulesCard, studyRulesEvaluation } from "@/components/LabRulesCard";
import { overallWithRules } from "@shared/labAcceptanceRules";
import { acceptReasonLine } from "@shared/acceptDespiteFail";

// M5 (2026-12-23): a FAIL needs the signer's reason when signed Accepted; a draft's verdict is worked out at signing.
const acceptReasonNeed = (study: any): boolean | "maybe" => {
  const st = String(study?.status ?? "").toLowerCase();
  return st === "fail" ? true : st === "draft" ? "maybe" : false;
};

async function downloadPDF(study: Study, results: StudyResults) {
  const res = await fetch(`${API_BASE}/api/generate-pdf`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ study, results }),
  });
  if (!res.ok) throw new Error(await responseErrorText(res));

  const typeMap: Record<string, string> = { cal_ver: "CalVer", cal_ver_correlation: "CalVerCorrelation", precision: "Precision", method_comparison: "MethodComp", lot_to_lot: "LotToLot", pt_coag: "PTCoag", qc_range: "QCRange", multi_analyte_coag: "MultiAnalyteCoag", ref_interval: "RefInterval", sensitivity: "Sensitivity", carryover: "Carryover", accuracy_bias: "AccuracyBias", linearity: "Linearity", reportable_range: "ReportableRange", manual_diff: "ManualDiff", heparin_range: "HeparinRange" };
  const filename = `VeritaCheck_${typeMap[study.studyType] || "Study"}_${study.testName.replace(/\s+/g, "_")}_${study.date}.pdf`;

  const { token } = await res.json();
  downloadPdfToken(token, filename);
}

const CHART_COLORS = ["#2ecbc7", "#4f9ef5", "#67d967", "#f5a623", "#a78bfa"];
// One marker shape per analyzer, so two analyzers reading the same value both show on a scatter plot.
const SCATTER_SHAPES = ["circle", "triangle", "square", "diamond", "star"] as const;

// ─── Shared header / pass-fail ────────────────────────────────────────────────
function StudyHeader({ study, results }: { study: Study; results: StudyResults }) {
  const labRoute = useLabRoute();
  const [pdfLoading, setPdfLoading] = useState(false);
  const { toast } = useToast();
  const handlePDF = useCallback(async () => {
    setPdfLoading(true);
    try { await downloadPDF(study, results); }
    catch (e) { toast({ title: "PDF generation failed", description: "Please try again.", variant: "destructive" }); }
    finally { setPdfLoading(false); }
  }, [study, results, toast]);
  const handleCsv = useCallback(() => {
    const csv = studyToCsv(study);
    if (!csv) {
      toast({ title: "CSV export unavailable", description: "No source data found on this study.", variant: "destructive" });
      return;
    }
    downloadCsv(csv, defaultCsvFilename(study));
  }, [study, toast]);

  return (
    <div className="flex items-start justify-between mb-6 gap-4 flex-wrap">
      {/* BUG-148: min-w-0 and a wrapping study-type badge, so a long type name (method comparison is 418px) fits a phone. */}
      <div className="min-w-0 max-w-full">
        <div className="flex items-center gap-2 mb-1">
          <Button asChild variant="ghost" size="sm" className="text-muted-foreground -ml-2">
            <Link href={labRoute("/dashboard")}>
              <ArrowLeft size={14} className="mr-1" />Dashboard
            </Link>
          </Button>
        </div>
        <h1 className="text-xl font-bold">{study.testName}</h1>
        <div className="flex items-center gap-3 mt-1 flex-wrap">
          <Badge variant="outline" className="text-xs whitespace-normal text-left max-w-full">
            {study.studyType === "cal_ver" ? "Calibration Verification (CLSI EP06)" : study.studyType === "cal_ver_correlation" ? CAL_VER_CORRELATION_TITLE : study.studyType === "precision" ? "Precision Verification (EP15)" : study.studyType === "lot_to_lot" ? "Reagent Lot Verification (EP26)" : study.studyType === "pt_coag" ? "PT/INR Geometric Mean Calculator (H47)" : study.studyType === "qc_range" ? "QC Lot Verification (C24-Ed4)" : study.studyType === "multi_analyte_coag" ? "Multi-Analyte Lot Comparison (Coag)" : study.studyType === "ref_interval" ? "Reference Range Verification" : study.studyType === "sensitivity" ? "Analytical Sensitivity (EP17-A2)" : study.studyType === "carryover" ? "Carryover Verification (EP10-A3)" : study.studyType === "accuracy_bias" ? "Accuracy / Bias: Single Instrument vs Target (EP15-A3)" : study.studyType === "linearity" ? "Linearity (EP06)" : study.studyType === "reportable_range" ? "Reportable Range (CLIA §493.1253(b)(1)(i)(C))" : "Method Comparison: Multi-Instrument Correlation (EP09 + EP15-A3)"}
          </Badge>
          <span className="text-sm text-muted-foreground" data-testid="study-instruments-line">{studyInstrumentsText(study)}</span>
          <span className="text-sm text-muted-foreground">·</span>
          <span className="text-sm text-muted-foreground">{study.date}</span>
          <span className="text-sm text-muted-foreground">·</span>
          <span className="text-sm text-muted-foreground">Analyst: {study.analyst}</span>
          {/* VeritaCheck lifecycle badges (Phase 1 PR 3): an amendment points
              back at the study it supersedes; an archived study is off the
              active dashboard but retained in the audit trail. */}
          {(study as any).amends_study_id ? (
            <Badge variant="outline" className="text-xs border-blue-400/40 text-blue-500" data-testid="badge-amendment-of">
              <GitBranch size={11} className="mr-1" />Amendment of #{(study as any).amends_study_id}
            </Badge>
          ) : null}
          {(study as any).archived_at ? (
            <Badge variant="outline" className="text-xs border-amber-500/40 text-amber-600" data-testid="badge-archived">
              <Archive size={11} className="mr-1" />Archived
            </Badge>
          ) : null}
        </div>
        {/* M7 (2026-12-23): saved before the column-name fix with analyzer columns that shared one set of values. */}
        {sharedValueColumns((study as any).instruments, (study as any).dataPoints) && (
          <div className="mt-3 rounded-md border border-amber-400 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-700 px-3 py-2 text-sm text-amber-900 dark:text-amber-100" data-testid="study-shared-values-note">
            {SHARED_VALUES_NOTE}
          </div>
        )}
      </div>
      {/* BUG-148: wraps, so the verdict, Export CSV and Download PDF fit a phone (they forced 417px into a 390px screen). */}
      <div className="flex items-center gap-3 flex-wrap">
        {(results as any).notEvaluable ? (
          // BUG-085: the listed analyzers have no values in the data, so there is no verdict to show.
          <Badge className="bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30 border px-3 py-1 text-sm font-semibold" data-testid="badge-not-evaluable">
            <AlertTriangle size={14} className="mr-1.5" />NOT EVALUABLE
          </Badge>
        ) : overallWithRules(results.overallPass, studyRulesEvaluation(study, results)) ? (
          // B26: the overall result needs the acceptance criterion and every laboratory rule the study was saved with.
          <Badge className="bg-green-500/10 text-green-400 border-green-500/30 border px-3 py-1 text-sm font-semibold">
            <CheckCircle2 size={14} className="mr-1.5" />PASS
          </Badge>
        ) : (
          <Badge className="bg-red-500/10 text-red-400 border-red-500/30 border px-3 py-1 text-sm font-semibold">
            <XCircle size={14} className="mr-1.5" />FAIL
          </Badge>
        )}
        <Button
          onClick={handleCsv}
          variant="outline"
          className="border-primary/30 text-primary hover:bg-primary/10"
          data-testid="button-export-csv"
          data-fn="export"
        >
          <FileSpreadsheet size={14} className="mr-1.5" />
          Export CSV
        </Button>
        <StudyExportButtons study={study as any} disabled={!!(results as any).notEvaluable} />
        <Button
          onClick={handlePDF}
          disabled={pdfLoading || !!(results as any).notEvaluable}
          title={(results as any).notEvaluable ? "Correct the analyzer list first: this study cannot be evaluated" : undefined}
          className="bg-primary hover:bg-primary/90 text-primary-foreground"
          data-testid="button-download-pdf"
          data-fn="export"
        >
          {pdfLoading ? <Loader2 size={14} className="mr-1.5 animate-spin" /> : <FileDown size={14} className="mr-1.5" />}
          {pdfLoading ? "Generating…" : "Download PDF"}
        </Button>
      </div>
    </div>
  );
}

function QCRangeReport({ study, results }: { study: Study; results: QCRangeResults }) {
  const analytes = Array.from(new Set(results.levelResults.map(r => r.analyte)));
  const anyBiasCheck = results.levelResults.some(r => r.biasCheck);
  const anyVendor = results.levelResults.some(r => r.vendorComparison);

  // Bias-check classification visual styling. Accept reads as neutral
  // green, caution as amber, fail as red.
  const biasBadge = (cls: "accept" | "caution" | "fail") => {
    if (cls === "accept") return "text-emerald-600 dark:text-emerald-400";
    if (cls === "caution") return "text-amber-600 dark:text-amber-400 font-semibold";
    return "text-red-600 dark:text-red-400 font-semibold";
  };
  const biasLabel = (cls: "accept" | "caution" | "fail") => {
    if (cls === "accept") return "Accept";
    if (cls === "caution") return "Caution";
    return "Fail";
  };

  // Westgard SDI classification for vendor comparison.
  const vendorBadge = (cls: "excellent" | "acceptable" | "investigate" | "unacceptable") => {
    if (cls === "excellent") return "text-emerald-600 dark:text-emerald-400";
    if (cls === "acceptable") return "text-emerald-600 dark:text-emerald-400";
    if (cls === "investigate") return "text-amber-600 dark:text-amber-400 font-semibold";
    return "text-red-600 dark:text-red-400 font-semibold";
  };

  return (
    <div className="space-y-6">
      {analytes.map(analyte => {
        const rows = results.levelResults.filter(r => r.analyte === analyte);
        return (
          <Card key={analyte}>
            <CardHeader className="pb-2"><CardTitle className="text-sm">{analyte} - QC Lot Verification Summary</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              {/* Section 1: New lot range establishment (always shown) */}
              <div>
                <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">New lot range (CLSI C24-Ed4)</div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border">
                        <th className="text-left py-2 pr-3 text-xs text-muted-foreground font-medium">Analyzer</th>
                        <th className="text-left py-2 pr-3 text-xs text-muted-foreground font-medium">Level</th>
                        <th className="text-right py-2 pr-3 text-xs text-muted-foreground font-medium">N</th>
                        <th className="text-right py-2 pr-3 text-xs text-muted-foreground font-medium">New Mean</th>
                        <th className="text-right py-2 pr-3 text-xs text-muted-foreground font-medium">New SD</th>
                        <th className="text-right py-2 text-xs text-muted-foreground font-medium">CV%</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r, i) => (
                        <tr key={i} className="border-b border-border/50">
                          <td className="py-1.5 pr-3">{r.analyzer}</td>
                          <td className="py-1.5 pr-3">{r.level}</td>
                          <td className="py-1.5 pr-3 text-right font-mono">{r.n}</td>
                          <td className="py-1.5 pr-3 text-right font-mono">{r.newMean.toFixed(3)}</td>
                          <td className="py-1.5 pr-3 text-right font-mono">{r.newSD.toFixed(3)}</td>
                          <td className="py-1.5 text-right font-mono">{r.cv.toFixed(2)}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {rows.some(r => r.n < 10) && <p className="text-xs text-amber-500 mt-2">Some levels have fewer than 10 runs.</p>}
              </div>

              {/* Section 2: Crossover bias check (only when prior lot data present) */}
              {rows.some(r => r.biasCheck || r.priorLot) && (
                <div>
                  <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">Crossover bias check vs prior lot</div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-border">
                          <th className="text-left py-2 pr-3 text-xs text-muted-foreground font-medium">Analyzer</th>
                          <th className="text-left py-2 pr-3 text-xs text-muted-foreground font-medium">Level</th>
                          <th className="text-right py-2 pr-3 text-xs text-muted-foreground font-medium">Prior Mean</th>
                          <th className="text-right py-2 pr-3 text-xs text-muted-foreground font-medium">Prior SD</th>
                          <th className="text-right py-2 pr-3 text-xs text-muted-foreground font-medium">Δ Mean</th>
                          <th className="text-right py-2 pr-3 text-xs text-muted-foreground font-medium">% Diff</th>
                          <th className="text-right py-2 pr-3 text-xs text-muted-foreground font-medium">Pooled SD</th>
                          <th className="text-right py-2 pr-3 text-xs text-muted-foreground font-medium">SDI</th>
                          <th className="text-left py-2 text-xs text-muted-foreground font-medium">Verdict</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r, i) => (
                          <tr key={i} className="border-b border-border/50">
                            <td className="py-1.5 pr-3">{r.analyzer}</td>
                            <td className="py-1.5 pr-3">{r.level}</td>
                            <td className="py-1.5 pr-3 text-right font-mono">{r.priorLot ? r.priorLot.mean.toFixed(3) : "-"}</td>
                            <td className="py-1.5 pr-3 text-right font-mono">{r.priorLot ? r.priorLot.sd.toFixed(3) : "-"}</td>
                            <td className="py-1.5 pr-3 text-right font-mono">{r.biasCheck ? (r.biasCheck.deltaMean >= 0 ? "+" : "") + r.biasCheck.deltaMean.toFixed(3) : "-"}</td>
                            <td className="py-1.5 pr-3 text-right font-mono">{r.biasCheck ? r.biasCheck.pctDiffFromPrior.toFixed(2) + "%" : "-"}</td>
                            <td className="py-1.5 pr-3 text-right font-mono">{r.biasCheck ? r.biasCheck.pooledSD.toFixed(3) : "-"}</td>
                            <td className="py-1.5 pr-3 text-right font-mono">{r.biasCheck ? r.biasCheck.sdiVsPriorLot.toFixed(2) : "-"}</td>
                            <td className={`py-1.5 text-left font-mono ${r.biasCheck ? biasBadge(r.biasCheck.classification) : ""}`}>
                              {r.biasCheck ? biasLabel(r.biasCheck.classification) : "-"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="text-xs text-muted-foreground italic mt-2">Verdict thresholds: |Δ| within 1 pooled SD = Accept; 1 to 2 SD = Caution; ≥ 2 SD = Fail.</p>
                </div>
              )}

              {/* Section 3: Vendor SDI comparison (only when vendor values present) */}
              {rows.some(r => r.vendorComparison) && (
                <div>
                  <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">Vendor SDI comparison (informational only)</div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-border">
                          <th className="text-left py-2 pr-3 text-xs text-muted-foreground font-medium">Analyzer</th>
                          <th className="text-left py-2 pr-3 text-xs text-muted-foreground font-medium">Level</th>
                          <th className="text-right py-2 pr-3 text-xs text-muted-foreground font-medium">Vendor Mean</th>
                          <th className="text-right py-2 pr-3 text-xs text-muted-foreground font-medium">Vendor SD</th>
                          <th className="text-right py-2 pr-3 text-xs text-muted-foreground font-medium">SDI</th>
                          <th className="text-left py-2 text-xs text-muted-foreground font-medium">Westgard</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r, i) => (
                          <tr key={i} className="border-b border-border/50">
                            <td className="py-1.5 pr-3">{r.analyzer}</td>
                            <td className="py-1.5 pr-3">{r.level}</td>
                            <td className="py-1.5 pr-3 text-right font-mono">{r.vendorComparison ? r.vendorComparison.vendorMean.toFixed(3) : "-"}</td>
                            <td className="py-1.5 pr-3 text-right font-mono">{r.vendorComparison ? r.vendorComparison.vendorSD.toFixed(3) : "-"}</td>
                            <td className="py-1.5 pr-3 text-right font-mono">{r.vendorComparison ? (r.vendorComparison.sdi >= 0 ? "+" : "") + r.vendorComparison.sdi.toFixed(2) : "-"}</td>
                            <td className={`py-1.5 text-left ${r.vendorComparison ? vendorBadge(r.vendorComparison.classification) : ""}`}>
                              {r.vendorComparison ? r.vendorComparison.classification.charAt(0).toUpperCase() + r.vendorComparison.classification.slice(1) : "-"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="text-xs text-muted-foreground italic mt-2">SDI = (lab mean − vendor mean) / vendor SD. Westgard thresholds: |SDI| &lt; 1 excellent, &lt; 2 acceptable, &lt; 3 investigate, ≥ 3 unacceptable. Vendor SD is reference only in this study; the lab uses its own calculated SD on the Levey-Jennings chart. CLIA permits a verified stated value (§493.1256(d)(10)(ii)).</p>
                </div>
              )}
            </CardContent>
          </Card>
        );
      })}
      <div className="rounded-md bg-muted/50 border p-3">
        <p className="text-xs text-muted-foreground italic">
          CLIA lets a laboratory use the stated value of a commercially assayed control when it matches the method and instrument and the laboratory has verified it (42 CFR §493.1256(d)(10)(ii)). TJC expects the laboratory to determine its own statistics for each lot, and CLSI C24 recommends limits from the laboratory's own data. This study produces those values. The lab's calculated values from this study become the operating mean and SD on the Levey-Jennings chart.
          {anyBiasCheck && " The crossover bias check verifies analytical performance remained stable during the lot changeover and follows the CLSI C24-Ed4 parallel-testing pattern."}
          {anyVendor && " Vendor (package-insert) values are informational only."}
        </p>
      </div>
    </div>
  );
}

function MultiAnalyteCoagReport({ study, results }: { study: Study; results: MultiAnalyteResults }) {
  return (
    <div className="space-y-6">
      {/* Per-analyte summary */}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Per-Analyte Summary</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border">
                  <th className="text-left py-2 pr-3 text-xs text-muted-foreground font-medium">Analyte</th>
                  <th className="text-right py-2 pr-3 text-xs text-muted-foreground font-medium">N</th>
                  <th className="text-right py-2 pr-3 text-xs text-muted-foreground font-medium">Mean New</th>
                  <th className="text-right py-2 pr-3 text-xs text-muted-foreground font-medium">Mean Old</th>
                  <th className="text-right py-2 pr-3 text-xs text-muted-foreground font-medium">Mean %Diff</th>
                  <th className="text-right py-2 pr-3 text-xs text-muted-foreground font-medium">SD</th>
                  <th className="text-right py-2 pr-3 text-xs text-muted-foreground font-medium">R</th>
                  <th className="text-right py-2 pr-3 text-xs text-muted-foreground font-medium">TEa</th>
                  <th className="text-left py-2 text-xs text-muted-foreground font-medium">Result</th>
                </tr>
              </thead>
              <tbody>
                {results.analyteResults.filter(r => r.n > 0).map(r => (
                  <tr key={r.analyte} className={`border-b border-border/50 ${!r.pass ? "bg-red-50 dark:bg-red-950/20" : ""}`}>
                    <td className="py-1.5 pr-3 font-medium">{r.analyte}</td>
                    <td className="py-1.5 pr-3 text-right font-mono">{r.n}</td>
                    <td className="py-1.5 pr-3 text-right font-mono">{r.meanNew.toFixed(2)}</td>
                    <td className="py-1.5 pr-3 text-right font-mono">{r.meanOld.toFixed(2)}</td>
                    <td className="py-1.5 pr-3 text-right font-mono">{r.meanPctDiff.toFixed(1)}%</td>
                    <td className="py-1.5 pr-3 text-right font-mono">{r.sdPctDiff.toFixed(2)}</td>
                    <td className="py-1.5 pr-3 text-right font-mono">{r.r.toFixed(4)}</td>
                    <td className="py-1.5 pr-3 text-right font-mono">{(r.tea * 100).toFixed(0)}%</td>
                    <td className="py-1.5">
                      {r.pass
                        ? <Badge className="bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400 border-0">PASS</Badge>
                        : <Badge className="bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400 border-0">FAIL</Badge>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* ISI validation */}
      {results.ptINRValidation && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">PT/INR - ISI Verification</CardTitle></CardHeader>
          <CardContent>
            <div className="grid grid-cols-3 gap-4 text-sm">
              <div><span className="text-muted-foreground">Mean New INR:</span> <span className="font-mono font-semibold">{results.ptINRValidation.meanNewINR.toFixed(2)}</span></div>
              <div><span className="text-muted-foreground">Mean Old INR:</span> <span className="font-mono font-semibold">{results.ptINRValidation.meanOldINR.toFixed(2)}</span></div>
            </div>
            <p className="text-xs text-muted-foreground mt-2">{results.ptINRValidation.isiCheck}</p>
          </CardContent>
        </Card>
      )}

      {/* Full specimen table */}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Specimen Data</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border">
                  <th className="text-left py-1.5 pr-2 font-medium">ID</th>
                  <th className="text-right py-1.5 pr-2 font-medium">New PT</th>
                  <th className="text-right py-1.5 pr-2 font-medium">INR</th>
                  <th className="text-right py-1.5 pr-2 font-medium">Old PT</th>
                  <th className="text-right py-1.5 pr-2 font-medium">PT %Diff</th>
                  <th className="text-right py-1.5 pr-2 font-medium">New APTT</th>
                  <th className="text-right py-1.5 pr-2 font-medium">Old APTT</th>
                  <th className="text-right py-1.5 pr-2 font-medium">APTT %Diff</th>
                  <th className="text-right py-1.5 pr-2 font-medium">New Fib</th>
                  <th className="text-right py-1.5 pr-2 font-medium">Old Fib</th>
                  <th className="text-right py-1.5 font-medium">Fib %Diff</th>
                </tr>
              </thead>
              <tbody>
                {results.specimens.map((s, i) => (
                  <tr key={i} className="border-b border-border/30">
                    <td className="py-1 pr-2 font-mono">{s.specimenId}</td>
                    <td className="py-1 pr-2 text-right font-mono">{s.ptNew != null ? s.ptNew.toFixed(1) : "-"}</td>
                    <td className="py-1 pr-2 text-right font-mono">{s.ptNewINR != null ? s.ptNewINR.toFixed(2) : "-"}</td>
                    <td className="py-1 pr-2 text-right font-mono">{s.ptOld != null ? s.ptOld.toFixed(1) : "-"}</td>
                    <td className="py-1 pr-2 text-right font-mono">{s.ptPctDiff != null ? s.ptPctDiff.toFixed(1) + "%" : "-"}</td>
                    <td className="py-1 pr-2 text-right font-mono">{s.apttNew != null ? s.apttNew.toFixed(1) : "-"}</td>
                    <td className="py-1 pr-2 text-right font-mono">{s.apttOld != null ? s.apttOld.toFixed(1) : "-"}</td>
                    <td className="py-1 pr-2 text-right font-mono">{s.apttPctDiff != null ? s.apttPctDiff.toFixed(1) + "%" : "-"}</td>
                    <td className="py-1 pr-2 text-right font-mono">{s.fibNew != null ? s.fibNew.toFixed(1) : "-"}</td>
                    <td className="py-1 pr-2 text-right font-mono">{s.fibOld != null ? s.fibOld.toFixed(1) : "-"}</td>
                    <td className="py-1 text-right font-mono">{s.fibPctDiff != null ? s.fibPctDiff.toFixed(1) + "%" : "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function EvalBox({ results, study }: { results: StudyResults; study: Study }) {
  const narrative = generateNarrative(results, study);
  // B26: the overall line counts the laboratory's rules the study was saved with; a study without rules reads as before.
  const rules = studyRulesEvaluation(study, results);
  const overall = overallWithRules(results.overallPass, rules);
  return (
    <Card className="mb-6">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">Evaluation of Results</CardTitle>
      </CardHeader>
      <CardContent>
        <p className="text-sm leading-relaxed text-muted-foreground">{results.summary}</p>

        {/* Narrative summary */}
        {narrative && (
          <div className="mt-4 p-4 rounded-lg border border-primary/20 bg-primary/5">
            <div className="flex items-center gap-2 mb-2">
              <BookOpen size={13} className="text-primary" />
              <span className="text-xs font-semibold text-primary uppercase tracking-wide">Study Narrative Summary</span>
            </div>
            <p className="text-sm leading-relaxed text-foreground">{narrative}</p>
          </div>
        )}

        {!(results as any).notEvaluable && <div className={`mt-4 p-3 rounded-lg border ${overall ? "bg-green-500/5 border-green-500/20" : "bg-red-500/5 border-red-500/20"}`}>
          <div className="flex items-center gap-2">
            {overall
              ? <CheckCircle2 size={16} className="text-green-400" />
              : <XCircle size={16} className="text-red-400" />}
            <span className={`text-sm font-semibold ${overall ? "text-green-400" : "text-red-400"}`} data-testid="eval-overall">
              Overall: {overall ? "PASS" : "FAIL"}{(results as any).passCount != null ? `, ${(results as any).passCount}/${(results as any).totalCount} ${isPrecision(results) ? "levels within allowable CV" : "results within TEa"}` : ""}{rules && rules.applied ? `; laboratory rules ${rules.metCount} of ${rules.applied} met` : ""}
            </span>
          </div>
        </div>}
      </CardContent>
    </Card>
  );
}

function UserSpecs({ study, instrumentNames }: { study: Study; instrumentNames: string[] }) {
  const teaDisplay = formatTeaDisplay(study);
  // Append the picked CLIA preset name to the criterion row so a preset
  // crosswire (e.g. picking pCO2 8% / 5 mm Hg thinking it was Carbon Dioxide
  // 20%) is visible at report-review time. NULL on legacy studies = render
  // the value alone (the old way). Customer report 2026-06-04.
  // printedPresetLabel (the PDF's rule too): no stray picker label on a type that sets its own criterion (BUG-159), and
  // none when the label names a preset whose criterion isn't the stored one (Q275 = 1).
  const presetLabel = printedPresetLabel(study, CLIA_PRESETS);
  const teaDisplayWithPreset = presetLabel ? `${teaDisplay} (${presetLabel})` : teaDisplay;
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">User Specifications</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid sm:grid-cols-2 gap-x-8 gap-y-2 text-xs">
          {[
            ["Study Type", study.studyType === "cal_ver" ? "Calibration Verification (CLSI EP06)" : study.studyType === "cal_ver_correlation" ? CAL_VER_CORRELATION_TITLE : study.studyType === "precision" ? "Precision Verification (EP15)" : study.studyType === "lot_to_lot" ? "Reagent Lot Verification (EP26)" : study.studyType === "pt_coag" ? "PT/INR Geometric Mean Calculator (H47)" : study.studyType === "qc_range" ? "QC Lot Verification (C24-Ed4)" : study.studyType === "multi_analyte_coag" ? "Multi-Analyte Lot Comparison (Coag)" : study.studyType === "ref_interval" ? "Reference Range Verification" : study.studyType === "sensitivity" ? "Analytical Sensitivity (EP17-A2)" : study.studyType === "carryover" ? "Carryover Verification (EP10-A3)" : study.studyType === "accuracy_bias" ? "Accuracy / Bias: Single Instrument vs Target (EP15-A3)" : study.studyType === "linearity" ? "Linearity (EP06)" : study.studyType === "reportable_range" ? "Reportable Range (CLIA §493.1253(b)(1)(i)(C))" : "Method Comparison: Multi-Instrument Correlation (EP09 + EP15-A3)"],
            [study.studyType === "precision" ? "Adopted Precision Acceptance Criterion (CV%)" : "Adopted Acceptance Criterion (TEa)", teaDisplayWithPreset],
            ["Analyst", study.analyst],
            ["Date", study.date],
            ["Instruments / Methods", instrumentListText(instrumentNames)],
            // Correlation run details (2026-10-26): specimen type, units, each analyzer's lots and date run, comment.
            ...(hasRunDetails(study.studyType) ? runDetailRows(study as any, instrumentNames) : []),
            // BUG-158: the lots a lot-to-lot or PT/INR Module 3 study was run on, with their expiration dates.
            ...studyLotRows(study as any),
          ].map(([label, value]) => (
            <div key={label} className="flex justify-between py-1.5 border-b border-border/40">
              <span className="text-muted-foreground">{label}</span>
              <span className="font-medium">{value}</span>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

// ─── CALIBRATION VERIFICATION results ────────────────────────────────────────
function CalVerReport({ study, results }: { study: Study; results: CalVerResults }) {
  const { levelResults, regression } = results;
  const instrumentNames: string[] = JSON.parse(study.instruments);
  // A criterion in the result's units (Sodium ±4 mmol/L) is a fixed amount, so the level table shows each difference in those
  // units and the percent band isn't drawn (2026-12-23, the combined study walk).
  const units = isUnitsCriterion(study);
  const unit = String((study as any).teaUnit || "").trim();
  const multi = instrumentNames.length > 1;
  const signed = (v: number, d = 2) => `${v > 0 ? "+" : v < 0 ? "-" : ""}${Math.abs(v).toFixed(d)}`;
  const cliaPercent = (study.cliaAllowableError * 100).toFixed(1);
  const upperBound = 100 + parseFloat(cliaPercent);
  const lowerBound = 100 - parseFloat(cliaPercent);

  const scatterData = instrumentNames.map((name) => ({
    name,
    // M1: a censored result the setting left out (inStats false) is counted as a Fail and never drawn as a number.
    data: levelResults.filter((r) => r.instruments[name] && r.instruments[name].inStats !== false).map((r) => ({ x: r.assignedValue, y: r.instruments[name].value })),
  }));

  // Axes around the data (a 120 to 140 study drawn from 0 put every point in one corner), the same range on both so 1:1 stays diagonal.
  const scatterVals = scatterData.flatMap((d) => d.data.flatMap((p) => [p.x, p.y])).filter((v) => Number.isFinite(v));
  const sMin = scatterVals.length ? Math.min(...scatterVals) : 0, sMax = scatterVals.length ? Math.max(...scatterVals) : 1;
  const sPad = Math.max((sMax - sMin) * 0.08, Math.abs(sMax) * 0.01, 0.01);
  // Round the ends to a whole step (1, 2 or 5 times a power of ten) so the ticks read 110, 120, 130... not 117.24.
  const sRaw = (sMax - sMin + 2 * sPad) / 4, sMag = Math.pow(10, Math.floor(Math.log10(sRaw)));
  const sStep = ([1, 2, 5, 10].map((m) => m * sMag).find((x) => x >= sRaw) ?? 10 * sMag);
  const scatterDomain: [number, number] = [Number((Math.floor((sMin - sPad) / sStep) * sStep).toPrecision(8)), Number((Math.ceil((sMax + sPad) / sStep) * sStep).toPrecision(8))];
  const recoveryData = levelResults.map((r) => ({
    expected: r.assignedValue,
    recovery: parseFloat(r.pctRecovery.toFixed(2)),
    name: (r as any).customLabel ? String((r as any).customLabel) : `L${r.level}`,
  }));

  return (
    <>
      {/* Summary KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
        {[
          { label: "Data Levels", value: levelResults.length },
          { label: "Results Passing", value: `${results.passCount} / ${results.totalCount}` },
          { label: teaLabelFor(study.testName, study as any), value: formatTeaDisplay(study) },
          { label: "Max % Recovery", value: `${results.maxPctRecovery.toFixed(1)}%` },
        ].map(({ label, value }) => (
          <Card key={label}><CardContent className="p-4">
            <div className="text-lg font-bold">{value}</div>
            <div className="text-xs text-muted-foreground mt-0.5">{label}</div>
          </CardContent></Card>
        ))}
      </div>

      {/* Charts */}
      <div className="grid sm:grid-cols-2 gap-5 mb-6">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Scatter Plot - Measured vs. Assigned</CardTitle></CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={240}>
              <ScatterChart margin={{ top: 10, right: 10, bottom: 20, left: 10 }}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="x" name="Assigned" type="number" domain={scatterDomain} label={{ value: "Assigned Value", position: "insideBottom", offset: -10, fontSize: 10 }} />
                <YAxis dataKey="y" name="Measured" type="number" domain={scatterDomain} label={{ value: "Measured", angle: -90, position: "insideLeft", fontSize: 10 }} />
                <Tooltip cursor={{ strokeDasharray: "3 3" }} />
                <Legend verticalAlign="top" height={multi ? 16 * instrumentNames.length + 8 : 24} />
                {levelResults.length > 0 && (
                  <ReferenceLine
                    segment={[
                      { x: levelResults[0].assignedValue, y: levelResults[0].assignedValue },
                      { x: levelResults[levelResults.length - 1].assignedValue, y: levelResults[levelResults.length - 1].assignedValue },
                    ]}
                    stroke="#666" strokeDasharray="4 2"
                    label={{ value: "1:1", fontSize: 9, fill: "#888" }}
                  />
                )}
                {scatterData.map(({ name, data }, idx) => (
                  <Scatter key={name} name={readableLabel(name)} data={data} fill={CHART_COLORS[idx % CHART_COLORS.length]} shape={SCATTER_SHAPES[idx % SCATTER_SHAPES.length]} />
                ))}
              </ScatterChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">{units ? "Percent Recovery (mean of the analyzers)" : "Percent Recovery (±TEa bounds)"}</CardTitle>
            {units && <p className="text-xs text-muted-foreground" data-testid="calver-recovery-units-note">The criterion is {formatTeaDisplay(study)}, a fixed amount rather than a percent, so each result is judged in the table below.</p>}
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={recoveryData} margin={{ top: 10, right: 10, bottom: 20, left: 10 }}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="expected" label={{ value: "Assigned Value", position: "insideBottom", offset: -10, fontSize: 10 }} />
                <YAxis
                  domain={[Math.min(85, Math.floor(results.minPctRecovery - 2)), Math.max(115, Math.ceil(results.maxPctRecovery + 2))]}
                  label={{ value: "% Recovery", angle: -90, position: "insideLeft", fontSize: 10 }}
                />
                <Tooltip formatter={(v: number) => `${v.toFixed(2)}%`} />
                <ReferenceLine y={100} stroke="#888" strokeDasharray="4 2" label={{ value: "100%", fontSize: 9, fill: "#888" }} />
                {!isUnitsCriterion(study) && <ReferenceLine y={upperBound} stroke="#ef4444" strokeDasharray="4 2" label={{ value: `+${cliaPercent}%`, fontSize: 9, fill: "#ef4444" }} />}
                {!isUnitsCriterion(study) && <ReferenceLine y={lowerBound} stroke="#ef4444" strokeDasharray="4 2" label={{ value: `-${cliaPercent}%`, fontSize: 9, fill: "#ef4444" }} />}
                <Line type="monotone" dataKey="recovery" name="% Recovery" stroke={CHART_COLORS[0]} strokeWidth={2} dot={{ fill: CHART_COLORS[0], r: 4 }} />
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      {/* Data table */}
      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Statistical Analysis - Level-by-Level Results</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border">
                  <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Level</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Assigned</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Mean Measured</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">% Recovery</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">{units ? `Mean difference${unit ? ` (${unit})` : ""}` : "Obs Error"}</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">{multi ? "Mean pass?" : "Pass?"}</th>
                  {instrumentNames.map((n) => <th key={n} className="text-right py-2 pr-3 text-muted-foreground font-medium">{readableLabel(n)}</th>)}
                </tr>
              </thead>
              <tbody>
                {levelResults.map((r) => (
                  <tr key={r.level} className="border-b border-border/40">
                    <td className="py-2 pr-3 font-mono">
                      L{r.level}
                      {/* M1 (2026-12-23): why a censored result failed this level whatever the censoring setting. */}
                      {r.censoredReasons?.length ? <div className="text-[11px] font-sans text-red-600 dark:text-red-400 mt-0.5" data-testid={`calver-censored-reason-${r.level}`}>{r.censoredReasons.join("; ")}</div> : null}
                    </td>
                    <td className="text-right py-2 pr-3 font-mono">{r.assignedValue.toFixed(3)}</td>
                    <td className="text-right py-2 pr-3 font-mono">{r.mean.toFixed(3)}</td>
                    <td className="text-right py-2 pr-3 font-mono">{r.pctRecovery.toFixed(1)}%</td>
                    <td className="text-right py-2 pr-3 font-mono">{units ? signed(r.mean - r.assignedValue) : `${(r.obsError * 100).toFixed(2)}%`}</td>
                    <td className="text-right py-2 pr-3">
                      <span className={r.passFailMean === "Pass" ? "pass-badge" : "fail-badge"}>{r.passFailMean}</span>
                    </td>
                    {instrumentNames.map((n, ni) => (
                      <td key={n} className="text-right py-2 pr-3 font-mono" data-testid={`calver-cell-${r.level}-${ni}`}>
                        {r.instruments[n] ? (
                          // With more than one analyzer, each one's own result is judged (the study's verdict counts these), so
                          // each cell says its difference and Pass or Fail; the mean column alone hid a failing analyzer.
                          multi ? (
                            <span className="inline-flex items-center justify-end gap-1.5">
                              <span>{r.instruments[n].censored ?? r.instruments[n].value.toFixed(3)}</span>
                              {/* M1: a censored result reads as typed; it has no difference to show. */}
                              {r.instruments[n].censored ? null : <span className="text-[10px] text-muted-foreground">({units ? signed(r.instruments[n].value - r.assignedValue) : `${signed(r.instruments[n].obsError * 100)}%`})</span>}
                              <span className={r.instruments[n].passFail === "Pass" ? "pass-badge" : "fail-badge"}>{r.instruments[n].passFail}</span>
                            </span>
                          ) : (r.instruments[n].censored ?? r.instruments[n].value.toFixed(3))
                        ) : "-"}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Linearity / Regression */}
      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Linearity Summary</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border">
                  <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Comparison</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">N</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Slope</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Intercept</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Prop. Bias</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">R</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">R²</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(regression).map(([name, reg]) => (
                  <tr key={name} className="border-b border-border/40">
                    <td className="py-2 pr-3 font-medium">{readableLabel(name)}</td>
                    <td className="text-right py-2 pr-3 font-mono">{reg.n}</td>
                    <td className="text-right py-2 pr-3 font-mono">{reg.slope.toFixed(4)}</td>
                    <td className="text-right py-2 pr-3 font-mono">{reg.intercept.toFixed(4)}</td>
                    <td className="text-right py-2 pr-3 font-mono">
                      <span className={units ? "" : Math.abs(reg.proportionalBias) < study.cliaAllowableError ? "text-green-400" : "text-red-400"}>
                        {(reg.proportionalBias * 100).toFixed(2)}%
                      </span>
                    </td>
                    <td className="text-right py-2 pr-3 font-mono">{Math.sqrt(reg.r2).toFixed(4)}</td>
                    <td className="text-right py-2 pr-3 font-mono">{reg.r2.toFixed(4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </>
  );
}

// ─── METHOD COMPARISON results ────────────────────────────────────────────────
// ─── QUALITATIVE CONCORDANCE results ─────────────────────────────────────────
function QualitativeReport({ study, results }: { study: Study; results: QualitativeResults }) {
  const { concordanceMatrix, categories, totalSamples, percentAgreement, sensitivity, specificity, cohensKappa, passThreshold } = results;
  const instrumentNames: string[] = JSON.parse(study.instruments);
  const primaryName = instrumentNames[0];
  const compName = instrumentNames[1] || "Comparison";
  const kappaInterp = cohensKappa < 0.20 ? "Poor" : cohensKappa <= 0.40 ? "Fair" : cohensKappa <= 0.60 ? "Moderate" : cohensKappa <= 0.80 ? "Substantial" : "Almost Perfect";

  return (
    <>
      <div className="mb-4 p-3 bg-muted/50 rounded-lg text-sm">
        <span className="font-medium">Reference Method:</span> {primaryName} | <span className="font-medium">Comparison Method:</span> {compName}
        <Badge variant="outline" className="ml-2 text-xs">Qualitative</Badge>
      </div>

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
        {[
          { label: "Total Samples", value: totalSamples },
          { label: "Agreement", value: `${percentAgreement.toFixed(1)}%` },
          { label: "Cohen's Kappa", value: `${cohensKappa.toFixed(3)} (${kappaInterp})` },
          { label: "Pass Threshold", value: `>=${(passThreshold * 100).toFixed(0)}%` },
        ].map(({ label, value }) => (
          <Card key={label}><CardContent className="p-4">
            <div className="text-lg font-bold">{value}</div>
            <div className="text-xs text-muted-foreground mt-0.5">{label}</div>
          </CardContent></Card>
        ))}
      </div>

      {/* Concordance Matrix */}
      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Concordance Matrix</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border">
                  <th className="text-left py-2 pr-3 text-muted-foreground font-medium">{primaryName} \\ {compName}</th>
                  {categories.map(c => <th key={c} className="text-center py-2 px-3 text-muted-foreground font-medium">{c}</th>)}
                  <th className="text-center py-2 px-3 text-muted-foreground font-medium">Total</th>
                </tr>
              </thead>
              <tbody>
                {categories.map(refCat => {
                  const rowTotal = categories.reduce((s, cc) => s + (concordanceMatrix[refCat]?.[cc] || 0), 0);
                  return (
                    <tr key={refCat} className="border-b border-border/40">
                      <td className="py-2 pr-3 font-medium">{refCat}</td>
                      {categories.map(compCat => {
                        const count = concordanceMatrix[refCat]?.[compCat] || 0;
                        const isAgree = refCat === compCat;
                        return (
                          <td key={compCat} className={`text-center py-2 px-3 font-mono ${isAgree ? "bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400 font-bold" : count > 0 ? "bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-400" : ""}`}>
                            {count}
                          </td>
                        );
                      })}
                      <td className="text-center py-2 px-3 font-mono text-muted-foreground">{rowTotal}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Sensitivity / Specificity (binary only) */}
      {categories.length === 2 && (
        <Card className="mb-6">
          <CardHeader className="pb-2"><CardTitle className="text-sm">Diagnostic Performance</CardTitle></CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div><span className="text-muted-foreground">Sensitivity:</span> <span className="font-mono font-bold">{sensitivity.toFixed(1)}%</span></div>
              <div><span className="text-muted-foreground">Specificity:</span> <span className="font-mono font-bold">{specificity.toFixed(1)}%</span></div>
            </div>
          </CardContent>
        </Card>
      )}
    </>
  );
}

// ─── SEMI-QUANTITATIVE CONCORDANCE results ──────────────────────────────────
function SemiQuantReport({ study, results }: { study: Study; results: SemiQuantResults }) {
  const { concordanceMatrix, gradeScale, totalSamples, percentExactAgreement, percentWithinOneGrade, weightedKappa, maxDiscrepancy, sampleDetails, passThreshold } = results;
  const instrumentNames: string[] = JSON.parse(study.instruments);
  const primaryName = instrumentNames[0];
  const compName = instrumentNames[1] || "Comparison";
  const kappaInterp = weightedKappa < 0.20 ? "Poor" : weightedKappa <= 0.40 ? "Fair" : weightedKappa <= 0.60 ? "Moderate" : weightedKappa <= 0.80 ? "Substantial" : "Almost Perfect";

  // Build grade index for color coding
  const gradeIndex: Record<string, number> = {};
  gradeScale.forEach((g, i) => { gradeIndex[g] = i; });

  return (
    <>
      <div className="mb-4 p-3 bg-muted/50 rounded-lg text-sm">
        <span className="font-medium">Reference Method:</span> {primaryName} | <span className="font-medium">Comparison Method:</span> {compName}
        <Badge variant="outline" className="ml-2 text-xs">Semi-Quantitative</Badge>
      </div>

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
        {[
          { label: "Total Samples", value: totalSamples },
          { label: "Exact Agreement", value: `${percentExactAgreement.toFixed(1)}%` },
          { label: "Within +/-1 Grade", value: `${percentWithinOneGrade.toFixed(1)}%` },
          { label: "Weighted Kappa", value: `${weightedKappa.toFixed(3)} (${kappaInterp})` },
        ].map(({ label, value }) => (
          <Card key={label}><CardContent className="p-4">
            <div className="text-lg font-bold">{value}</div>
            <div className="text-xs text-muted-foreground mt-0.5">{label}</div>
          </CardContent></Card>
        ))}
      </div>

      {/* Concordance Matrix */}
      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Concordance Matrix</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border">
                  <th className="text-left py-2 pr-3 text-muted-foreground font-medium">{primaryName} \\ {compName}</th>
                  {gradeScale.map(g => <th key={g} className="text-center py-2 px-3 text-muted-foreground font-medium">{g}</th>)}
                  <th className="text-center py-2 px-3 text-muted-foreground font-medium">Total</th>
                </tr>
              </thead>
              <tbody>
                {gradeScale.map((refGrade, ri) => {
                  const rowTotal = gradeScale.reduce((s, cg) => s + (concordanceMatrix[refGrade]?.[cg] || 0), 0);
                  return (
                    <tr key={refGrade} className="border-b border-border/40">
                      <td className="py-2 pr-3 font-medium">{refGrade}</td>
                      {gradeScale.map((compGrade, ci) => {
                        const count = concordanceMatrix[refGrade]?.[compGrade] || 0;
                        const diff = Math.abs(ri - ci);
                        const bg = diff === 0 ? "bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400 font-bold"
                          : diff === 1 ? "bg-yellow-100 dark:bg-yellow-900/30 text-yellow-700 dark:text-yellow-400"
                          : count > 0 ? "bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-400" : "";
                        return (
                          <td key={compGrade} className={`text-center py-2 px-3 font-mono ${bg}`}>
                            {count}
                          </td>
                        );
                      })}
                      <td className="text-center py-2 px-3 font-mono text-muted-foreground">{rowTotal}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex items-center gap-4 mt-3 text-xs text-muted-foreground">
            <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-green-200 dark:bg-green-800 inline-block" /> Exact match</span>
            <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-yellow-200 dark:bg-yellow-800 inline-block" /> +/-1 grade</span>
            <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-red-200 dark:bg-red-800 inline-block" /> {">"}+/-1 grade</span>
          </div>
        </CardContent>
      </Card>

      {/* Sample-by-Sample Detail */}
      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Sample-by-Sample Results</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border">
                  <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Sample</th>
                  <th className="text-left py-2 pr-3 text-muted-foreground font-medium">{primaryName} (Reference)</th>
                  <th className="text-left py-2 pr-3 text-muted-foreground font-medium">{compName}</th>
                  <th className="text-center py-2 pr-3 text-muted-foreground font-medium">Grade Diff</th>
                  <th className="text-center py-2 pr-3 text-muted-foreground font-medium">Pass?</th>
                </tr>
              </thead>
              <tbody>
                {sampleDetails.map((sd) => (
                  <tr key={sd.sample} className="border-b border-border/40">
                    <td className="py-2 pr-3 font-mono">S{sd.sample}</td>
                    <td className="py-2 pr-3">{sd.reference}</td>
                    <td className="py-2 pr-3">{sd.comparison}</td>
                    <td className={`text-center py-2 pr-3 font-mono ${sd.gradeDiff === 0 ? "text-green-600" : sd.gradeDiff === 1 ? "text-yellow-600" : "text-red-600"}`}>
                      {sd.gradeDiff}
                    </td>
                    <td className="text-center py-2 pr-3">
                      <span className={sd.pass ? "pass-badge" : "fail-badge"}>{sd.pass ? "Pass" : "Fail"}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Additional stats */}
      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Summary Statistics</CardTitle></CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-sm">
            <div><span className="text-muted-foreground">Max Discrepancy:</span> <span className="font-mono font-bold">{maxDiscrepancy} grade{maxDiscrepancy !== 1 ? "s" : ""}</span></div>
            <div><span className="text-muted-foreground">Pass Threshold:</span> <span className="font-mono">{`≥${(passThreshold * 100).toFixed(0)}% within ±1`}</span></div>
            <div><span className="text-muted-foreground">Grade Scale:</span> <span className="font-mono">{gradeScale.join(" / ")}</span></div>
          </div>
        </CardContent>
      </Card>
    </>
  );
}

// ─── METHOD COMPARISON results ────────────────────────────────────────────────
function MethodCompReport({ study, results }: { study: Study; results: MethodCompResults }) {
  const { levelResults, regression, blandAltman } = results;
  const allInstrumentNames: string[] = JSON.parse(study.instruments);
  // Primary instrument is the first in the list; comparison instruments are the rest
  const primaryName = allInstrumentNames[0];
  // Comparison instrument names: either from levelResults keys, or allInstrumentNames[1:]
  const comparisonNames = Object.keys(levelResults[0]?.instruments || {}).length > 0
    ? Object.keys(levelResults[0].instruments)
    : allInstrumentNames.slice(1);
  const cliaPercent = (study.cliaAllowableError * 100).toFixed(1);

  // Check for legacy data format (old studies that used expectedValue as reference)
  const isLegacyFormat = levelResults.length > 0 && comparisonNames.length === 0 && allInstrumentNames.length >= 2;

  // For legacy studies, the instrumentNames in results are keyed by the test instrument names
  const effectiveCompNames = isLegacyFormat ? allInstrumentNames : comparisonNames;

  // Scatter: each comparison instrument vs primary
  const scatterData = effectiveCompNames.map((name) => ({
    name,
    data: levelResults.filter((r) => r.instruments[name]).map((r) => ({ x: r.referenceValue, y: r.instruments[name].value })),
  }));

  // Bland-Altman plot data: difference vs. average
  const baPlotData = effectiveCompNames.flatMap((name, idx) =>
    levelResults
      .filter((r) => r.instruments[name])
      .map((r) => ({
        avg: (r.referenceValue + r.instruments[name].value) / 2,
        diff: r.instruments[name].difference,
        pctDiff: r.instruments[name].pctDifference,
        instrument: name,
        color: CHART_COLORS[idx % CHART_COLORS.length],
      }))
  );

  const xRange = (results as any).xRange as { min: number; max: number } | undefined;
  const yRange = (results as any).yRange as { [name: string]: { min: number; max: number } } | undefined;

  return (
    <>
      {/* Legacy data notice */}
      {isLegacyFormat && (
        <div className="mb-4 p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-lg text-sm text-amber-700 dark:text-amber-400">
          This study was created with an earlier version of VeritaCheck®. Data has been migrated for display.
        </div>
      )}

      {/* Sub-header: Primary and Comparison methods */}
      <div className="mb-4 p-3 bg-muted/50 rounded-lg text-sm">
        <span className="font-medium">Primary Method:</span> {primaryName} | <span className="font-medium">Comparison Method{effectiveCompNames.length > 1 ? "s" : ""}:</span> {effectiveCompNames.join(", ")}
      </div>

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
        {[
          { label: study.studyType === "cal_ver_correlation" ? "Known-value samples" : "Patient Samples", value: levelResults.length },
          { label: "Results Passing", value: `${results.passCount} / ${results.totalCount}` },
          { label: teaLabelFor(study.testName, study as any), value: formatTeaDisplay(study) },
          { label: "Instruments", value: allInstrumentNames.length },
        ].map(({ label, value }) => (
          <Card key={label}><CardContent className="p-4">
            <div className="text-lg font-bold">{value}</div>
            <div className="text-xs text-muted-foreground mt-0.5">{label}</div>
          </CardContent></Card>
        ))}
      </div>

      {/* Result Ranges */}
      {xRange && (
        <Card className="mb-6">
          <CardContent className="p-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-xs">
              <div>
                <span className="text-muted-foreground">{primaryName} (Primary) Range: </span>
                <span className="font-mono">{xRange.min.toFixed(3)} - {xRange.max.toFixed(3)}</span>
              </div>
              {effectiveCompNames.map((n) => yRange?.[n] && (
                <div key={n}>
                  <span className="text-muted-foreground">{n} Range: </span>
                  <span className="font-mono">{yRange[n].min.toFixed(3)} - {yRange[n].max.toFixed(3)}</span>
                </div>
              ))}
              <div>
                <span className="text-muted-foreground">Points (Plotted/Total): </span>
                <span className="font-mono">{levelResults.length}/{levelResults.length}</span>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Per-comparison sections */}
      {effectiveCompNames.map((compName, compIdx) => (
        <div key={compName} className="mb-8">
          <h3 className="text-base font-bold mb-4 border-b pb-2">{compName} vs. {primaryName}</h3>

          {/* Charts */}
          <div className="grid sm:grid-cols-2 gap-5 mb-6">
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">Correlation - {compName} vs. {primaryName}</CardTitle></CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={240}>
                  <ScatterChart margin={{ top: 10, right: 10, bottom: 20, left: 10 }}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="x" name={primaryName} type="number" label={{ value: `${primaryName} (Primary)`, position: "insideBottom", offset: -10, fontSize: 10 }} />
                    <YAxis dataKey="y" name={compName} type="number" label={{ value: compName, angle: -90, position: "insideLeft", fontSize: 10 }} />
                    <Tooltip cursor={{ strokeDasharray: "3 3" }} />
                    {levelResults.length > 0 && (
                      <ReferenceLine
                        segment={[
                          { x: levelResults[0].referenceValue, y: levelResults[0].referenceValue },
                          { x: levelResults[levelResults.length - 1].referenceValue, y: levelResults[levelResults.length - 1].referenceValue },
                        ]}
                        stroke="#666" strokeDasharray="4 2"
                        label={{ value: "1:1", fontSize: 9, fill: "#888" }}
                      />
                    )}
                    {(() => {
                      // B14e: a study saved with a model draws its chosen line.
                      const seg = chosenLineSegment(results, compName);
                      return seg ? <ReferenceLine segment={seg as any} stroke={CHART_COLORS[compIdx % CHART_COLORS.length]} strokeWidth={1.5} label={{ value: chosenRegression(results, compName).rowType, fontSize: 9, fill: "#888", position: "insideTopLeft" }} /> : null;
                    })()}
                    <Scatter
                      name={compName}
                      data={scatterData.find(s => s.name === compName)?.data || []}
                      fill={CHART_COLORS[compIdx % CHART_COLORS.length]}
                    />
                  </ScatterChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">Bland-Altman - {compName} vs. {primaryName}</CardTitle></CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={240}>
                  <ScatterChart margin={{ top: 10, right: 10, bottom: 20, left: 10 }}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="avg" name="Mean" type="number" label={{ value: "Mean of Methods", position: "insideBottom", offset: -10, fontSize: 10 }} />
                    <YAxis dataKey="pctDiff" name="% Diff" type="number" label={{ value: "% Difference", angle: -90, position: "insideLeft", fontSize: 10 }} />
                    <Tooltip formatter={(v: number, name: string) => name === "% Diff" ? `${v.toFixed(2)}%` : v} cursor={{ strokeDasharray: "3 3" }} />
                    <ReferenceLine y={0} stroke="#888" strokeDasharray="4 2" />
                    {!isUnitsCriterion(study) && <ReferenceLine y={parseFloat(cliaPercent)} stroke="#ef4444" strokeDasharray="4 2" label={{ value: `+${cliaPercent}%`, fontSize: 8, fill: "#ef4444" }} />}
                    {!isUnitsCriterion(study) && <ReferenceLine y={-parseFloat(cliaPercent)} stroke="#ef4444" strokeDasharray="4 2" label={{ value: `-${cliaPercent}%`, fontSize: 8, fill: "#ef4444" }} />}
                    <Scatter
                      name={compName}
                      data={baPlotData.filter((d) => d.instrument === compName)}
                      fill={CHART_COLORS[compIdx % CHART_COLORS.length]}
                    />
                  </ScatterChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
            <ResidualPlotCard
              title={`Residuals from the ${chosenRegression(results, compName).rowType} line - ${compName}`}
              points={methodCompResidualPoints(results, compName)}
              xLabel={`${primaryName} (Primary)`}
              color={CHART_COLORS[compIdx % CHART_COLORS.length]}
              testId="residual-plot"
            />
          </div>
        </div>
      ))}

      {/* Data table - sample-by-sample comparison results */}
      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Sample-by-Sample Comparison Results</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border">
                  <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Sample</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">{primaryName} (Primary)</th>
                  {effectiveCompNames.map((n) => (
                    <th key={n} colSpan={4} className="text-center py-2 pr-3 text-muted-foreground font-medium border-l border-border/40">{readableLabel(n)}</th>
                  ))}
                </tr>
                <tr className="border-b border-border/60 bg-muted/20">
                  <th className="py-1 pr-3" />
                  <th className="py-1 pr-3" />
                  {effectiveCompNames.map((n) => (
                    <React.Fragment key={`sub-${n}`}>
                      <th className="text-right py-1 pr-3 text-muted-foreground font-normal border-l border-border/40">Value</th>
                      <th className="text-right py-1 pr-3 text-muted-foreground font-normal">Bias</th>
                      <th className="text-right py-1 pr-3 text-muted-foreground font-normal">% Diff</th>
                      <th className="text-right py-1 pr-3 text-muted-foreground font-normal">Pass?</th>
                    </React.Fragment>
                  ))}
                </tr>
              </thead>
              <tbody>
                {levelResults.map((r) => (
                  <tr key={r.level} className="border-b border-border/40">
                    <td className="py-2 pr-3 font-mono">S{r.level}</td>
                    <td className="text-right py-2 pr-3 font-mono">{r.referenceValue.toFixed(3)}</td>
                    {effectiveCompNames.map((n) => (
                      <React.Fragment key={`${r.level}-${n}`}>
                        <td className="text-right py-2 pr-3 font-mono border-l border-border/20">
                          {r.instruments[n] ? r.instruments[n].value.toFixed(3) : "---"}
                        </td>
                        <td className="text-right py-2 pr-3 font-mono">
                          {r.instruments[n] ? r.instruments[n].difference.toFixed(3) : "---"}
                        </td>
                        <td className="text-right py-2 pr-3 font-mono">
                          {r.instruments[n]
                            ? <span className={r.instruments[n].passFail === "Pass" ? "text-green-400" : "text-red-400"}>
                                {r.instruments[n].pctDifference.toFixed(2)}%
                              </span>
                            : "---"}
                        </td>
                        <td className="text-right py-2 pr-3">
                          {r.instruments[n]
                            ? <span className={r.instruments[n].passFail === "Pass" ? "pass-badge" : "fail-badge"}>{r.instruments[n].passFail}</span>
                            : "---"}
                        </td>
                      </React.Fragment>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Regression summary — Deming + OLS with CI */}
      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Regression Analysis</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border">
                  <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Comparison</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">N</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Slope (95% CI)</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Intercept (95% CI)</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">SEE</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Prop. Bias</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">R</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">R²</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(regression).map(([name, reg]) => (
                  <tr key={name} className="border-b border-border/40">
                    <td className="py-2 pr-3 font-medium">{readableLabel(name)}</td>
                    <td className="text-right py-2 pr-3 font-mono">{reg.n}</td>
                    <td className="text-right py-2 pr-3 font-mono">
                      {reg.slopeLo !== undefined
                        ? <>{reg.slope.toFixed(4)}<br/><span className="text-muted-foreground">({reg.slopeLo.toFixed(3)} – {reg.slopeHi!.toFixed(3)})</span></>
                        : reg.slope.toFixed(4)}
                    </td>
                    <td className="text-right py-2 pr-3 font-mono">
                      {reg.interceptLo !== undefined
                        ? <>{reg.intercept.toFixed(4)}<br/><span className="text-muted-foreground">({reg.interceptLo.toFixed(3)} – {reg.interceptHi!.toFixed(3)})</span></>
                        : reg.intercept.toFixed(4)}
                    </td>
                    <td className="text-right py-2 pr-3 font-mono">{reg.see.toFixed(4)}</td>
                    <td className="text-right py-2 pr-3 font-mono">{(reg.proportionalBias * 100).toFixed(2)}%</td>
                    <td className="text-right py-2 pr-3 font-mono">{Math.sqrt(reg.r2).toFixed(4)}</td>
                    <td className="text-right py-2 pr-3 font-mono">{reg.r2.toFixed(4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <RegressionModelNote results={results} compNames={effectiveCompNames} />
            {!results.regressionModel && <p className="text-xs text-muted-foreground mt-2">95% Confidence Intervals shown in parentheses (OLS only). VeritaCheck® uses OLS regression for calibration verification (where calibrator assigned values are treated as exact) and Deming regression for method comparison (where both methods carry measurement error). Other evaluation tools and software may use different regression methods by default. Minor slope differences between tools are expected and do not affect pass/fail evaluation against the adopted acceptance criterion (TEa).</p>}
          </div>
        </CardContent>
      </Card>

      {/* Bland-Altman summary table */}
      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Bland-Altman Bias Summary</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border">
                  <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Instrument</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Mean Bias</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Mean % Bias</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">SD of Diff</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">95% LoA Lower</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">95% LoA Upper</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(blandAltman).map(([name, ba]) => (
                  <tr key={name} className="border-b border-border/40">
                    <td className="py-2 pr-3 font-medium">{readableLabel(name)}</td>
                    <td className="text-right py-2 pr-3 font-mono">{ba.meanDiff.toFixed(4)}</td>
                    <td className="text-right py-2 pr-3 font-mono">
                      <span className={(isUnitsCriterion(study) ? Math.abs(ba.meanDiff) <= study.cliaAllowableError : Math.abs(ba.pctMeanDiff) < study.cliaAllowableError * 100) ? "text-green-400" : "text-red-400"}>
                        {ba.pctMeanDiff.toFixed(2)}%
                      </span>
                    </td>
                    <td className="text-right py-2 pr-3 font-mono">{ba.sdDiff.toFixed(4)}</td>
                    <td className="text-right py-2 pr-3 font-mono">{ba.loa_lower.toFixed(4)}</td>
                    <td className="text-right py-2 pr-3 font-mono">{ba.loa_upper.toFixed(4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </>
  );
}

// ─── PRECISION VERIFICATION results ──────────────────────────────────────────
function PrecisionReport({ study, results }: { study: Study; results: PrecisionResults }) {
  return (
    <>
      {/* Summary KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-6">
        {[
          { label: "Control Levels", value: results.levelResults.length },
          { label: "Levels Passing", value: results.passCount, className: "text-green-400" },
          isUnitsCriterion(study)
            ? { label: "Limit (2 SD within)", value: formatTeaDisplay(study) }
            : { label: "Allowable CV", value: `±${(study.cliaAllowableError * 100).toFixed(1)}%` },
        ].map(({ label, value, className }) => (
          <Card key={label}><CardContent className="p-4 text-center">
            <div className={`text-2xl font-bold ${className || ""}`}>{value}</div>
            <div className="text-xs text-muted-foreground mt-1">{label}</div>
          </CardContent></Card>
        ))}
      </div>

      {/* Precision Summary Table */}
      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Precision Summary</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border">
                  <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Level</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">N</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Mean</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">SD</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">CV%</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">{isUnitsCriterion(study) ? "2 SD / Limit" : "Allow CV%"}</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Pass?</th>
                </tr>
              </thead>
              <tbody>
                {results.levelResults.map((r, i) => (
                  <tr key={i} className={`border-b border-border/40 ${i % 2 === 0 ? "bg-muted/20" : ""}`}>
                    <td className="py-2 pr-3">{r.levelName}</td>
                    <td className="text-right py-2 pr-3 font-mono">{r.n}</td>
                    <td className="text-right py-2 pr-3 font-mono">{r.mean.toFixed(3)}</td>
                    <td className="text-right py-2 pr-3 font-mono">{r.sd.toFixed(3)}</td>
                    <td className="text-right py-2 pr-3 font-mono">{r.cv.toFixed(2)}%</td>
                    <td className="text-right py-2 pr-3 font-mono">{isUnitsCriterion(study)
                      ? `${(2 * r.sd).toFixed(3)} / ${formatTeaDisplay(study)}`
                      : <>±{r.allowableCV.toFixed(1)}%{r.allowableTwoSD != null ? <span className="text-muted-foreground"> or 2 SD ≤ {r.allowableTwoSD}</span> : null}</>}</td>
                    <td className="text-right py-2 pr-3">
                      <span className={r.passFail === "Pass" ? "pass-badge" : "fail-badge"}>{r.passFail}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* B14e: CV and SD against concentration when the study has more than one level */}
      <PrecisionProfileCard results={results} />

      {/* Advanced mode ANOVA breakdown */}
      {results.mode === "advanced" && results.levelResults.some(r => r.withinRunCV !== undefined) && (
        <Card className="mb-6">
          <CardHeader className="pb-2"><CardTitle className="text-sm">ANOVA Precision Components</CardTitle></CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border">
                    <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Level</th>
                    <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Within-Run CV%</th>
                    <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Between-Run CV%</th>
                    <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Between-Day CV%</th>
                    <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Total CV%</th>
                  </tr>
                </thead>
                <tbody>
                  {results.levelResults.map((r, i) => (
                    <tr key={i} className={`border-b border-border/40 ${i % 2 === 0 ? "bg-muted/20" : ""}`}>
                      <td className="py-2 pr-3">{r.levelName}</td>
                      <td className="text-right py-2 pr-3 font-mono">{r.withinRunCV?.toFixed(2) ?? "-"}%</td>
                      <td className="text-right py-2 pr-3 font-mono">{r.betweenRunCV?.toFixed(2) ?? "-"}%</td>
                      <td className="text-right py-2 pr-3 font-mono">{r.betweenDayCV?.toFixed(2) ?? "-"}%</td>
                      <td className="text-right py-2 pr-3 font-mono font-semibold">{r.totalCV?.toFixed(2) ?? "-"}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Individual Measurements */}
      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Individual Measurements</CardTitle></CardHeader>
        <CardContent>
          {results.levelResults.map((r, li) => {
            const rawDP = JSON.parse(study.dataPoints || "[]");
            const dp = rawDP[li];
            const vals: number[] = dp?.values || [];
            const filtered = vals.filter((v: number) => !isNaN(v));
            if (!filtered.length) return null;
            return (
              <div key={li} className="mb-4">
                <div className="text-xs font-semibold text-muted-foreground mb-2">{r.levelName}</div>
                <div className="grid grid-cols-5 sm:grid-cols-10 gap-1">
                  {filtered.map((v: number, i: number) => (
                    <div key={i} className="text-center text-xs bg-muted/30 rounded px-1 py-1 font-mono">{v}</div>
                  ))}
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>
    </>
  );
}

// ─── LOT-TO-LOT VERIFICATION results ────────────────────────────────────────
function LotToLotReport({ study, results }: { study: Study; results: LotToLotResults }) {
  // Q239 = 1: a criterion stored in units (Sodium ±4 mmol/L) is judged on the difference in units.
  const units = isUnitsCriterion(study);
  const unit = String(results.unit || (study as any).teaUnit || "").trim();
  const u = (v: number, d = 2) => `${v.toFixed(d)}${unit ? ` ${unit}` : ""}`;

  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
        {[
          { label: "Total Specimens", value: results.totalCount },
          { label: "Specimens Passing", value: `${results.passCount} / ${results.totalCount}` },
          { label: "TEa", value: formatTeaDisplay(study) },
          { label: "Cohorts", value: results.cohorts.length },
        ].map(({ label, value }) => (
          <Card key={label}><CardContent className="p-4">
            <div className="text-lg font-bold">{value}</div>
            <div className="text-xs text-muted-foreground mt-0.5">{label}</div>
          </CardContent></Card>
        ))}
      </div>

      {results.cohorts.map(cohort => (
        <div key={cohort.cohort}>
          <Card className="mb-6">
            <CardHeader className="pb-2"><CardTitle className="text-sm">{cohort.cohort} Cohort - Summary</CardTitle></CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs mb-4">
                <div><span className="text-muted-foreground">N: </span><span className="font-mono">{cohort.n}</span></div>
                <div><span className="text-muted-foreground">Mean Bias: </span><span className="font-mono">{cohort.meanPctDiff.toFixed(2)}%</span></div>
                <div><span className="text-muted-foreground">SD: </span><span className="font-mono">{cohort.sdPctDiff.toFixed(2)}%</span></div>
                {units ? <>
                <div><span className="text-muted-foreground">Mean |Diff|: </span><span className="font-mono">{u(cohort.meanAbsDiff ?? 0)}</span></div>
                <div><span className="text-muted-foreground">Max |Diff|: </span><span className="font-mono">{u(cohort.maxAbsDiff ?? 0)}</span></div>
                </> : <>
                <div><span className="text-muted-foreground">Mean |%Diff|: </span><span className="font-mono">{cohort.meanAbsPctDiff.toFixed(2)}%</span></div>
                <div><span className="text-muted-foreground">Max |%Diff|: </span><span className="font-mono">{cohort.maxAbsPctDiff.toFixed(2)}%</span></div>
                </>}
                <div><span className="text-muted-foreground">Coverage: </span><span className={`font-mono font-semibold ${cohort.coverage >= 90 ? "text-green-400" : "text-red-400"}`}>{cohort.coverage.toFixed(0)}%</span></div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead><tr className="border-b border-border">
                    <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Specimen</th>
                    <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Current Lot</th>
                    <th className="text-right py-2 pr-3 text-muted-foreground font-medium">New Lot</th>
                    <th className="text-right py-2 pr-3 text-muted-foreground font-medium">{units ? `Diff${unit ? ` (${unit})` : ""}` : "% Diff"}</th>
                    <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Pass?</th>
                  </tr></thead>
                  <tbody>
                    {cohort.specimens.map((s, i) => (
                      <tr key={i} className="border-b border-border/40">
                        <td className="py-2 pr-3 font-mono">{s.specimenId}</td>
                        <td className="text-right py-2 pr-3 font-mono">{s.currentLot.toFixed(3)}</td>
                        <td className="text-right py-2 pr-3 font-mono">{s.newLot.toFixed(3)}</td>
                        <td className="text-right py-2 pr-3 font-mono">{units ? (s.difference ?? (s.newLot - s.currentLot)).toFixed(3) : `${s.pctDifference.toFixed(2)}%`}</td>
                        <td className="text-right py-2 pr-3"><span className={s.passFail === "Pass" ? "pass-badge" : "fail-badge"}>{s.passFail}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        </div>
      ))}
    </>
  );
}


// --- REFERENCE INTERVAL VERIFICATION results ---
function RefIntervalReport({ study, results }: { study: Study; results: RefIntervalResults }) {
  const { refLow, refHigh, n, outsideCount, outsidePct, overallPass, specimens, analyte, units } = results;

  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
        {[
          { label: "Total Specimens", value: n },
          { label: "Outside Reference Range", value: `${outsideCount} / ${n}` },
          { label: "% Outside", value: `${outsidePct.toFixed(1)}%` },
          { label: "EP28-A3c Limit", value: "10%" },
        ].map(({ label, value }) => (
          <Card key={label}><CardContent className="p-4">
            <div className="text-lg font-bold">{value}</div>
            <div className="text-xs text-muted-foreground mt-0.5">{label}</div>
          </CardContent></Card>
        ))}
      </div>

      <Card className="mb-6">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">
            {analyte || study.testName} Reference Range: {refLow} - {refHigh} {units}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead><tr className="border-b border-border">
                <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Specimen</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Value</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Units</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Status</th>
              </tr></thead>
              <tbody>
                {(specimens || []).map((s: any, i: number) => {
                  const inRange = s.value >= refLow && s.value <= refHigh;
                  return (
                    <tr key={i} className="border-b border-border/40">
                      <td className="py-2 pr-3 font-mono">{s.specimenId}</td>
                      <td className="text-right py-2 pr-3 font-mono">{s.value}</td>
                      <td className="text-right py-2 pr-3 font-mono">{units}</td>
                      <td className="text-right py-2 pr-3">
                        <span className={inRange ? "pass-badge" : "fail-badge"}>{inRange ? "In range" : "Outside"}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </>
  );
}

// ─── CARRYOVER (CLSI EP10-A3) results ───────────────────────────────────────
// Wires the per-study compute output to a screen render. Results shape
// authored in PR #477 and consumed by the server's buildCarryoverHTML.
function CarryoverReport({ study, results }: { study: Study; results: any }) {
  const fmt = (n: any, d = 3) => (n === null || n === undefined || isNaN(n)) ? "-" : Number(n).toFixed(d);
  const units = results.units || "";
  const specimens = (results.specimens || []) as Array<{ sequence: number; sample_type: "L" | "H"; value: number; classification?: string }>;
  const overallPass = !!results.overallPass;

  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
        {[
          { label: "Specimens Run", value: String(specimens.length) },
          { label: "Carryover (absolute)", value: `${fmt(results.carryover_absolute)} ${units}` },
          { label: "Error Limit (3 x SD-LL)", value: `${fmt(results.error_limit)} ${units}` },
          { label: "Verdict", value: overallPass ? "PASS" : "FAIL" },
        ].map(({ label, value }) => (
          <Card key={label}><CardContent className="p-4">
            <div className="text-lg font-bold">{value}</div>
            <div className="text-xs text-muted-foreground mt-0.5">{label}</div>
          </CardContent></Card>
        ))}
      </div>

      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Carryover Statistics</CardTitle></CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 text-xs">
            <div><div className="text-muted-foreground">Analyte</div><div className="font-mono">{results.analyte || study.testName}</div></div>
            <div><div className="text-muted-foreground">Mean L (overall)</div><div className="font-mono">{fmt(results.mean_L)} {units}</div></div>
            <div><div className="text-muted-foreground">Mean H (overall)</div><div className="font-mono">{fmt(results.mean_H)} {units}</div></div>
            <div><div className="text-muted-foreground">N (L-after-L)</div><div className="font-mono">{results.n_LL}</div></div>
            <div><div className="text-muted-foreground">N (L-after-H)</div><div className="font-mono">{results.n_LH}</div></div>
            <div><div className="text-muted-foreground">Mean L-after-L</div><div className="font-mono">{fmt(results.mean_LL)} {units}</div></div>
            <div><div className="text-muted-foreground">Mean L-after-H</div><div className="font-mono">{fmt(results.mean_LH)} {units}</div></div>
            <div><div className="text-muted-foreground">SD L-after-L</div><div className="font-mono">{fmt(results.sd_LL, 4)} {units}</div></div>
            <div><div className="text-muted-foreground">SD L-after-H</div><div className="font-mono">{fmt(results.sd_LH, 4)} {units}</div></div>
            <div><div className="text-muted-foreground">Carryover %</div><div className="font-mono">{results.carryover_pct !== null && results.carryover_pct !== undefined ? `${Number(results.carryover_pct).toFixed(3)}%` : "-"}</div></div>
          </div>
          {results.summary && (
            <div className="mt-4 text-xs text-muted-foreground leading-relaxed">{results.summary}</div>
          )}
        </CardContent>
      </Card>

      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Individual Specimen Sequence</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead><tr className="border-b border-border">
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium w-12">#</th>
                <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Material</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Value</th>
                <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Classification</th>
              </tr></thead>
              <tbody>
                {specimens.map((s, i) => (
                  <tr key={i} className="border-b border-border/40">
                    <td className="py-2 pr-3 font-mono text-right">{s.sequence}</td>
                    <td className="py-2 pr-3">{s.sample_type === "L" ? "Low" : "High"}</td>
                    <td className="text-right py-2 pr-3 font-mono">{fmt(s.value, 4)} {units}</td>
                    <td className="py-2 pr-3 text-muted-foreground">{s.classification || ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </>
  );
}

// ─── ACCURACY / BIAS (CLSI EP15-A3) results ─────────────────────────────────
// Per-level mean / SD / %recovery / |bias|%, with PASS/FAIL gated by
// %abs-bias against CLIA TEa. Mirrors the server-side buildAccuracyBiasHTML
// PDF layout so the screen view and the report stay in sync.
function AccuracyBiasReport({ study, results }: { study: Study; results: any }) {
  const fmt = (n: any, d = 3) => (n === null || n === undefined || isNaN(n)) ? "-" : Number(n).toFixed(d);
  const fmtPct = (n: any, d = 2) => (n === null || n === undefined || isNaN(n)) ? "-" : `${Number(n).toFixed(d)}%`;
  const levels = (results.levels || []) as Array<{ name: string; assigned_value: number | null; n: number; mean: number | null; sd: number | null; pctRecovery: number | null; absBiasPct: number | null; verdict: "pass" | "fail" | "incomplete" }>;
  const units = results.units || "";
  const overallPass = !!results.overallPass;
  const recoveries = levels.map(l => l.pctRecovery).filter((v): v is number => v !== null && !isNaN(v));
  const maxRec = recoveries.length ? Math.max(...recoveries) : null;
  const minRec = recoveries.length ? Math.min(...recoveries) : null;

  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
        {[
          { label: "Analyte", value: results.analyte || study.testName },
          { label: "Levels Tested", value: String(levels.length) },
          { label: "Max % Recovery", value: maxRec !== null ? fmtPct(maxRec) : "-" },
          { label: "Verdict", value: overallPass ? "PASS" : "FAIL" },
        ].map(({ label, value }) => (
          <Card key={label}><CardContent className="p-4">
            <div className="text-lg font-bold">{value}</div>
            <div className="text-xs text-muted-foreground mt-0.5">{label}</div>
          </CardContent></Card>
        ))}
      </div>

      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Accuracy / Bias Summary</CardTitle></CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 text-xs">
            <div><div className="text-muted-foreground">Analyte</div><div className="font-mono">{results.analyte || study.testName}</div></div>
            <div><div className="text-muted-foreground">Units</div><div className="font-mono">{units || "-"}</div></div>
            <div><div className="text-muted-foreground">{teaLabelFor(study.testName, study as any)}</div><div className="font-mono">{formatTeaDisplay(study)}{presetSuffix(study)}</div></div>
            <div><div className="text-muted-foreground">Levels</div><div className="font-mono">{levels.length}</div></div>
            <div><div className="text-muted-foreground">Min % Recovery</div><div className="font-mono">{minRec !== null ? fmtPct(minRec) : "-"}</div></div>
            <div><div className="text-muted-foreground">Max % Recovery</div><div className="font-mono">{maxRec !== null ? fmtPct(maxRec) : "-"}</div></div>
          </div>
          {results.summary && (
            <div className="mt-4 text-xs text-muted-foreground leading-relaxed">{results.summary}</div>
          )}
        </CardContent>
      </Card>

      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Per-Level Results</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead><tr className="border-b border-border">
                <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Level</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Assigned</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">N</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Mean</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">SD</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">% Recovery</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">|Bias| %</th>
                <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Verdict</th>
              </tr></thead>
              <tbody>
                {levels.map((lv, i) => (
                  <tr key={i} className="border-b border-border/40">
                    <td className="py-2 pr-3">{lv.name}</td>
                    <td className="text-right py-2 pr-3 font-mono">{lv.assigned_value === null ? "-" : fmt(lv.assigned_value)} {units}</td>
                    <td className="text-right py-2 pr-3 font-mono">{lv.n}</td>
                    <td className="text-right py-2 pr-3 font-mono">{fmt(lv.mean)} {units}</td>
                    <td className="text-right py-2 pr-3 font-mono">{fmt(lv.sd, 4)} {units}</td>
                    <td className="text-right py-2 pr-3 font-mono">{fmtPct(lv.pctRecovery)}</td>
                    <td className="text-right py-2 pr-3 font-mono">{fmtPct(lv.absBiasPct)}</td>
                    <td className={`py-2 pr-3 font-medium ${lv.verdict === "pass" ? "text-green-600 dark:text-green-400" : lv.verdict === "fail" ? "text-red-600 dark:text-red-400" : "text-muted-foreground"}`}>{lv.verdict.toUpperCase()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </>
  );
}

// ─── SVG chart helpers (twin of server/pdfReport.ts so the screen render
// matches the PDF byte-for-byte) ────────────────────────────────────────────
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
  const identityXa = Math.max(xLo, yLo);
  const identityXb = Math.min(xHi, yHi);
  const identityLine = identityXa < identityXb
    ? `<line x1="${sx(identityXa)}" y1="${sy(identityXa)}" x2="${sx(identityXb)}" y2="${sy(identityXb)}" stroke="#7A7974" stroke-width="1.2" stroke-dasharray="4,3"/>`
    : "";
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

  // Its own white ground: the axis labels are dark ink, which vanished on the dark-mode card (2026-11-08).
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" style="max-width:700px;display:block;">
    <rect x="0" y="0" width="${W}" height="${H}" fill="#FFFFFF" rx="6"/>
    <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="#FAFAF8" stroke="#D4D1CA" stroke-width="1"/>
    ${xAxis}${yAxis}${identityLine}${regLine}${dots}${legend}
  </svg>`;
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
  const allX = [...xs, ...(claimedLow !== null ? [claimedLow] : []), ...(claimedHigh !== null ? [claimedHigh] : [])];
  const xMin = Math.min(...allX), xMax = Math.max(...allX);
  const yMin = Math.min(...ys, xMin), yMax = Math.max(...ys, xMax);
  const xRange = xMax - xMin || 1;
  const yRange = yMax - yMin || 1;
  const xLo = xMin - xRange * 0.05, xHi = xMax + xRange * 0.05;
  const yLo = yMin - yRange * 0.05, yHi = yMax + yRange * 0.05;
  const sx = (x: number) => padL + ((x - xLo) / (xHi - xLo)) * plotW;
  const sy = (y: number) => padT + plotH - ((y - yLo) / (yHi - yLo)) * plotH;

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
  const identityXa = Math.max(xLo, yLo);
  const identityXb = Math.min(xHi, yHi);
  const identityLine = identityXa < identityXb
    ? `<line x1="${sx(identityXa)}" y1="${sy(identityXa)}" x2="${sx(identityXb)}" y2="${sy(identityXb)}" stroke="#01696F" stroke-width="1.5" stroke-dasharray="4,3"/>`
    : "";
  const clMarker = claimedLow !== null
    ? `<line x1="${sx(claimedLow)}" y1="${padT}" x2="${sx(claimedLow)}" y2="${padT + plotH}" stroke="#964219" stroke-width="1.2" stroke-dasharray="2,3"/><text x="${sx(claimedLow)}" y="${padT - 6}" text-anchor="middle" font-size="9" fill="#964219" font-family="Arial">Claimed Low: ${claimedLow}</text>`
    : "";
  const chMarker = claimedHigh !== null
    ? `<line x1="${sx(claimedHigh)}" y1="${padT}" x2="${sx(claimedHigh)}" y2="${padT + plotH}" stroke="#964219" stroke-width="1.2" stroke-dasharray="2,3"/><text x="${sx(claimedHigh)}" y="${padT - 6}" text-anchor="middle" font-size="9" fill="#964219" font-family="Arial">Claimed High: ${claimedHigh}</text>`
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
    ? (tea > 0
        ? `±${(tea * 100).toFixed(1)}%${absoluteFloor ? ` or ±${absoluteFloor} ${absoluteUnit}` : ""}`
        : (absoluteFloor ? `±${absoluteFloor} ${absoluteUnit}` : `±${(tea * 100).toFixed(1)}%`))
    : `±${tea} ${absoluteUnit}`;
  const legend = `
    <g transform="translate(${padL + plotW - 190}, ${padT + plotH - 70})">
      <rect x="0" y="0" width="180" height="62" fill="white" fill-opacity="0.92" stroke="#D4D1CA" stroke-width="1" rx="3"/>
      <rect x="8" y="6" width="20" height="10" fill="#01696F" fill-opacity="0.10" stroke="#01696F" stroke-width="0.5"/><text x="34" y="15" font-size="10" font-family="Arial" fill="#28251D">TEa band: ${teaLabel}</text>
      <line x1="8" y1="30" x2="28" y2="30" stroke="#964219" stroke-width="1.2" stroke-dasharray="2,3"/><text x="34" y="33" font-size="10" font-family="Arial" fill="#28251D">Claimed range</text>
      <line x1="8" y1="46" x2="28" y2="46" stroke="#01696F" stroke-width="1.5" stroke-dasharray="4,3"/><text x="34" y="49" font-size="10" font-family="Arial" fill="#28251D">Identity (y = x)</text>
    </g>
  `;

  // Its own white ground: the axis labels are dark ink, which vanished on the dark-mode card (2026-11-08).
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" style="max-width:700px;display:block;">
    <rect x="0" y="0" width="${W}" height="${H}" fill="#FFFFFF" rx="6"/>
    <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="#FAFAF8" stroke="#D4D1CA" stroke-width="1"/>
    ${band}${xAxis}${yAxis}${identityLine}${clMarker}${chMarker}${dots}${legend}
  </svg>`;
}

// ─── LINEARITY (CLSI EP06) results ─────────────────────────────────────────
// OLS regression of per-level means vs assigned targets. Acceptance with a
// percent limit: |slope - 1| × 100 ≤ TEa% AND r² ≥ 0.95. With a limit in units
// (Q240 = 1, 2026-11-08): every level's mean within the limit of its assigned
// value AND r² ≥ 0.95, so the table adds each level's difference in units.
function LinearityReport({ study, results }: { study: Study; results: any }) {
  const fmt = (n: any, d = 3) => (n === null || n === undefined || isNaN(n)) ? "-" : Number(n).toFixed(d);
  const fmtPct = (n: any, d = 2) => (n === null || n === undefined || isNaN(n)) ? "-" : `${Number(n).toFixed(d)}%`;
  const levels = (results.levels || []) as Array<{ name: string; assigned_value: number | null; n: number; mean: number | null; sd: number | null; pctRecovery: number | null; absBias?: number | null; verdict: "pass" | "fail" | "incomplete"; censoredReasons?: string[] }>;
  const units = results.units || "";
  const overallPass = !!results.overallPass;
  const levelRule = results.teaIsPercentage === false;
  const slope = Number(results.slope) || 0;
  const intercept = Number(results.intercept) || 0;
  const r2 = Number(results.r2) || 0;
  const slopeBiasPct = Number(results.slopeBiasPct) || 0;

  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
        {[
          { label: "Analyte", value: results.analyte || study.testName },
          { label: "Slope", value: fmt(slope, 4) },
          { label: "r²", value: fmt(r2, 4) },
          { label: "Verdict", value: overallPass ? "PASS" : "FAIL" },
        ].map(({ label, value }) => (
          <Card key={label}><CardContent className="p-4">
            <div className="text-lg font-bold">{value}</div>
            <div className="text-xs text-muted-foreground mt-0.5">{label}</div>
          </CardContent></Card>
        ))}
      </div>

      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Linearity Regression Summary</CardTitle></CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 text-xs">
            <div><div className="text-muted-foreground">Analyte</div><div className="font-mono">{results.analyte || study.testName}</div></div>
            <div><div className="text-muted-foreground">Units</div><div className="font-mono">{units || "-"}</div></div>
            <div><div className="text-muted-foreground">Levels</div><div className="font-mono">{levels.length}</div></div>
            <div><div className="text-muted-foreground">Slope</div><div className="font-mono">{fmt(slope, 4)}</div></div>
            <div><div className="text-muted-foreground">Intercept</div><div className="font-mono">{fmt(intercept, 3)}</div></div>
            <div><div className="text-muted-foreground">r²</div><div className="font-mono">{fmt(r2, 4)}</div></div>
            <div><div className="text-muted-foreground">|Slope - 1|</div><div className="font-mono">{fmtPct(slopeBiasPct)}</div></div>
            <div><div className="text-muted-foreground">{teaLabelFor(study.testName, study as any)}</div><div className="font-mono">{formatTeaDisplay(study)}{presetSuffix(study)}</div></div>
          </div>
          {results.summary && (
            <div className="mt-4 text-xs text-muted-foreground leading-relaxed">{results.summary}</div>
          )}
          <div className="mt-2 text-xs text-muted-foreground" data-testid="linearity-acceptance">
            {levelRule
              ? `Acceptance for a limit in units: every level's mean within ${formatTeaDisplay(study)} of its assigned value, and r² ≥ 0.95.`
              : "Acceptance: |slope - 1| × 100 within the TEa percent, and r² ≥ 0.95."}
          </div>
        </CardContent>
      </Card>

      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Regression Plot</CardTitle></CardHeader>
        <CardContent>
          <div dangerouslySetInnerHTML={{ __html: linearityChartSVG(
            levels
              .filter(l => l.assigned_value !== null && l.mean !== null)
              .map(l => ({ x: l.assigned_value as number, y: l.mean as number, verdict: l.verdict, name: l.name })),
            slope,
            intercept,
            r2,
            units,
          )}} />
        </CardContent>
      </Card>

      {/* B14e: each level mean's difference from the fitted line */}
      <div className="mb-6">
        <ResidualPlotCard title="Residuals from the fitted line (level mean minus fitted)" points={linearityResidualPoints(results)} xLabel={`Assigned${units ? ` (${units})` : ""}`} color={CHART_COLORS[0]} testId="linearity-residual-plot" />
      </div>

      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Per-Level Results</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead><tr className="border-b border-border">
                <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Level</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Assigned</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">N</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Mean</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">SD</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">% Recovery</th>
                {levelRule && <th className="text-right py-2 pr-3 text-muted-foreground font-medium">|Mean - Assigned|</th>}
                <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Verdict</th>
              </tr></thead>
              <tbody>
                {levels.map((lv, i) => (
                  <tr key={i} className="border-b border-border/40">
                    <td className="py-2 pr-3">
                      {lv.name}
                      {lv.censoredReasons?.length ? <div className="text-[11px] text-red-600 dark:text-red-400 mt-0.5" data-testid={`linearity-censored-reason-${i}`}>{lv.censoredReasons.join("; ")}</div> : null}
                    </td>
                    <td className="text-right py-2 pr-3 font-mono">{lv.assigned_value === null ? "-" : fmt(lv.assigned_value)} {units}</td>
                    <td className="text-right py-2 pr-3 font-mono">{lv.n}</td>
                    <td className="text-right py-2 pr-3 font-mono">{fmt(lv.mean)} {units}</td>
                    <td className="text-right py-2 pr-3 font-mono">{fmt(lv.sd, 4)} {units}</td>
                    <td className="text-right py-2 pr-3 font-mono">{fmtPct(lv.pctRecovery)}</td>
                    {levelRule && <td className="text-right py-2 pr-3 font-mono">{fmt(lv.absBias)} {units}</td>}
                    <td className={`py-2 pr-3 font-medium ${lv.verdict === "pass" ? "text-green-600 dark:text-green-400" : lv.verdict === "fail" ? "text-red-600 dark:text-red-400" : "text-muted-foreground"}`}>{lv.verdict.toUpperCase()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </>
  );
}

// ─── REPORTABLE RANGE / AMR VERIFICATION results ───────────────────────────
// Same per-level structure as accuracy_bias plus a top KPI for the lab's
// declared claimed range. Per-level dual-criterion bias against TEa.
function ReportableRangeReport({ study, results }: { study: Study; results: any }) {
  const fmt = (n: any, d = 3) => (n === null || n === undefined || isNaN(n)) ? "-" : Number(n).toFixed(d);
  const fmtPct = (n: any, d = 2) => (n === null || n === undefined || isNaN(n)) ? "-" : `${Number(n).toFixed(d)}%`;
  const levels = (results.levels || []) as Array<{ name: string; assigned_value: number | null; n: number; mean: number | null; sd: number | null; pctRecovery: number | null; absBiasPct: number | null; verdict: "pass" | "fail" | "incomplete" }>;
  const units = results.units || "";
  const overallPass = !!results.overallPass;
  const cl = results.claimed_range_low;
  const ch = results.claimed_range_high;
  const claimedTxt = (cl !== null && cl !== undefined && ch !== null && ch !== undefined)
    ? `${cl} to ${ch} ${units}`.trim()
    : "Not specified";

  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
        {[
          { label: "Analyte", value: results.analyte || study.testName },
          { label: "Claimed Range", value: claimedTxt },
          { label: "Levels Tested", value: String(levels.length) },
          { label: "Verdict", value: overallPass ? "PASS" : "FAIL" },
        ].map(({ label, value }) => (
          <Card key={label}><CardContent className="p-4">
            <div className="text-lg font-bold">{value}</div>
            <div className="text-xs text-muted-foreground mt-0.5">{label}</div>
          </CardContent></Card>
        ))}
      </div>

      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Reportable Range Summary</CardTitle></CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 text-xs">
            <div><div className="text-muted-foreground">Analyte</div><div className="font-mono">{results.analyte || study.testName}</div></div>
            <div><div className="text-muted-foreground">Units</div><div className="font-mono">{units || "-"}</div></div>
            <div><div className="text-muted-foreground">Claimed Range</div><div className="font-mono">{claimedTxt}</div></div>
            <div><div className="text-muted-foreground">{teaLabelFor(study.testName, study as any)}</div><div className="font-mono">{formatTeaDisplay(study)}{presetSuffix(study)}</div></div>
            <div><div className="text-muted-foreground">Levels</div><div className="font-mono">{levels.length}</div></div>
          </div>
          {results.summary && (
            <div className="mt-4 text-xs text-muted-foreground leading-relaxed">{results.summary}</div>
          )}
        </CardContent>
      </Card>

      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Recovery Plot</CardTitle></CardHeader>
        <CardContent>
          <div dangerouslySetInnerHTML={{ __html: reportableRangeChartSVG(
            levels
              .filter(l => l.assigned_value !== null && l.mean !== null)
              .map(l => ({ x: l.assigned_value as number, y: l.mean as number, verdict: l.verdict, name: l.name })),
            results.teaIsPercentage !== false,
            Number(results.tea) || 0,
            results.absoluteFloor ?? null,
            results.absoluteUnit || "",
            (results.claimed_range_low ?? null) as number | null,
            (results.claimed_range_high ?? null) as number | null,
            units,
          )}} />
        </CardContent>
      </Card>

      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Per-Level Results</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead><tr className="border-b border-border">
                <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Level</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Assigned</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">N</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Mean</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">SD</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">% Recovery</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">|Bias| %</th>
                <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Verdict</th>
              </tr></thead>
              <tbody>
                {levels.map((lv, i) => (
                  <tr key={i} className="border-b border-border/40">
                    <td className="py-2 pr-3">{lv.name}</td>
                    <td className="text-right py-2 pr-3 font-mono">{lv.assigned_value === null ? "-" : fmt(lv.assigned_value)} {units}</td>
                    <td className="text-right py-2 pr-3 font-mono">{lv.n}</td>
                    <td className="text-right py-2 pr-3 font-mono">{fmt(lv.mean)} {units}</td>
                    <td className="text-right py-2 pr-3 font-mono">{fmt(lv.sd, 4)} {units}</td>
                    <td className="text-right py-2 pr-3 font-mono">{fmtPct(lv.pctRecovery)}</td>
                    <td className="text-right py-2 pr-3 font-mono">{fmtPct(lv.absBiasPct)}</td>
                    <td className={`py-2 pr-3 font-medium ${lv.verdict === "pass" ? "text-green-600 dark:text-green-400" : lv.verdict === "fail" ? "text-red-600 dark:text-red-400" : "text-muted-foreground"}`}>{lv.verdict.toUpperCase()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </>
  );
}

// ─── PT/COAG NEW LOT VALIDATION results ─────────────────────────────────────
function PTCoagReport({ study, results }: { study: Study; results: PTCoagResults }) {
  const { module1s, module2, module3 } = results;
  const nInst = module1s.length;
  const primary = module1s[0];
  const m1PassCount = module1s.filter((m) => m.pass).length;
  const topTiles = nInst === 1
    ? [
        { label: "Geometric Mean PT", value: `${primary.geoMeanPT.toFixed(1)} sec` },
        { label: "Geometric Mean INR", value: primary.geoMeanINR.toFixed(2) },
        module2 ? { label: "Module 2 Coverage", value: `${module2.coverage.toFixed(0)}%` } : { label: "Module 1", value: primary.pass ? "PASS" : "FAIL" },
        { label: "Overall", value: results.overallPass ? "PASS" : "FAIL" },
      ]
    : [
        { label: "Instruments", value: String(nInst) },
        { label: "Module 1", value: `${m1PassCount}/${nInst} pass` },
        module2 ? { label: "Module 2 Coverage", value: `${module2.coverage.toFixed(0)}%` } : { label: "Comparisons", value: module3 ? "Lot only" : "None" },
        { label: "Overall", value: results.overallPass ? "PASS" : "FAIL" },
      ];

  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
        {topTiles.map(({ label, value }) => (
          <Card key={label}><CardContent className="p-4">
            <div className="text-lg font-bold">{value}</div>
            <div className="text-xs text-muted-foreground mt-0.5">{label}</div>
          </CardContent></Card>
        ))}
      </div>

      {/* Module 1: one geometric-mean + RI-verification card per instrument
          (symmetric multi-instrument; each analyzer has its own MNPT/ISI/RI). */}
      {module1s.map((m1, mi) => (
      <Card className="mb-6" key={`m1-${mi}`}>
        <CardHeader className="pb-2"><CardTitle className="text-sm">
          Module 1: Normal Patient Mean & RI Verification{nInst > 1 ? `: ${m1.instrumentName || `Instrument ${mi + 1}`}` : ""}
        </CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div><span className="text-muted-foreground">N: </span><span className="font-mono">{m1.n}</span></div>
            <div><span className="text-muted-foreground">Geo Mean PT: </span><span className="font-mono">{m1.geoMeanPT.toFixed(2)} sec</span></div>
            <div><span className="text-muted-foreground">Geo Mean INR: </span><span className="font-mono">{m1.geoMeanINR.toFixed(3)}</span></div>
            {m1.isi != null && <div><span className="text-muted-foreground">ISI: </span><span className="font-mono">{m1.isi}</span></div>}
            <div><span className="text-muted-foreground">PT RI: </span><span className="font-mono">{m1.ptRI.low}–{m1.ptRI.high} sec</span></div>
            <div><span className="text-muted-foreground">INR RI: </span><span className="font-mono">{m1.inrRI.low}–{m1.inrRI.high}</span></div>
            <div><span className="text-muted-foreground">PT Outside RI: </span><span className={`font-mono font-semibold ${m1.ptRIPass ? "text-green-400" : "text-red-400"}`}>{m1.ptOutsideRI}/{m1.n}</span></div>
            <div><span className="text-muted-foreground">INR Outside RI: </span><span className={`font-mono font-semibold ${m1.inrRIPass ? "text-green-400" : "text-red-400"}`}>{m1.inrOutsideRI}/{m1.n}</span></div>
            <div><span className="text-muted-foreground">Module 1: </span><span className={`font-semibold ${m1.pass ? "text-green-400" : "text-red-400"}`}>{m1.pass ? "PASS" : "FAIL"}</span></div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead><tr className="border-b border-border">
                <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Specimen</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">PT (sec)</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">INR</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">PT in RI?</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">INR in RI?</th>
              </tr></thead>
              <tbody>
                {m1.specimens.map((s, i) => (
                  <tr key={i} className="border-b border-border/40">
                    <td className="py-2 pr-3 font-mono">{s.id}</td>
                    <td className="text-right py-2 pr-3 font-mono">{s.pt.toFixed(1)}</td>
                    <td className="text-right py-2 pr-3 font-mono">{s.inr.toFixed(2)}</td>
                    <td className="text-right py-2 pr-3"><span className={s.ptInRI ? "text-green-400" : "text-red-400"}>{s.ptInRI ? "Yes" : "No"}</span></td>
                    <td className="text-right py-2 pr-3"><span className={s.inrInRI ? "text-green-400" : "text-red-400"}>{s.inrInRI ? "Yes" : "No"}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
      ))}

      {/* Module 2 (optional two-instrument comparison) */}
      {module2 && (
      <Card className="mb-6">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Module 2: Two-Instrument Comparison (Deming Regression)</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div><span className="text-muted-foreground">R: </span><span className="font-mono">{module2.regression.r.toFixed(4)}</span></div>
            <div><span className="text-muted-foreground">Slope: </span><span className="font-mono">{module2.regression.slope.toFixed(3)}</span></div>
            <div><span className="text-muted-foreground">Intercept: </span><span className="font-mono">{module2.regression.intercept.toFixed(3)}</span></div>
            <div><span className="text-muted-foreground">N: </span><span className="font-mono">{module2.regression.n}</span></div>
            <div><span className="text-muted-foreground">Avg Error Index: </span><span className="font-mono">{module2.averageErrorIndex.toFixed(3)}</span></div>
            <div><span className="text-muted-foreground">Coverage: </span><span className={`font-mono font-semibold ${module2.pass ? "text-green-400" : "text-red-400"}`}>{module2.coverage.toFixed(0)}%</span></div>
            <div><span className="text-muted-foreground">TEa: </span><span className="font-mono">±{(module2.tea * 100).toFixed(0)}%</span></div>
            <div><span className="text-muted-foreground">Module 2: </span><span className={`font-semibold ${module2.pass ? "text-green-400" : "text-red-400"}`}>{module2.pass ? "PASS" : "FAIL"}</span></div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead><tr className="border-b border-border">
                <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Specimen</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">X (Inst 1)</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Y (Inst 2)</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Error Index</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Pass?</th>
              </tr></thead>
              <tbody>
                {module2.errorIndexResults.map((r, i) => (
                  <tr key={i} className="border-b border-border/40">
                    <td className="py-2 pr-3 font-mono">{r.specimenId}</td>
                    <td className="text-right py-2 pr-3 font-mono">{r.x.toFixed(1)}</td>
                    <td className="text-right py-2 pr-3 font-mono">{r.y.toFixed(1)}</td>
                    <td className="text-right py-2 pr-3 font-mono">{r.errorIndex.toFixed(3)}</td>
                    <td className="text-right py-2 pr-3"><span className={r.pass ? "text-green-400" : "text-red-400"}>{r.pass ? "Pass" : "Fail"}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
      )}

      {/* Module 3 */}
      {module3 && (
        <Card className="mb-6">
          <CardHeader className="pb-2"><CardTitle className="text-sm">Module 3: Old Lot vs New Lot (Deming Regression)</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div><span className="text-muted-foreground">R: </span><span className="font-mono">{module3.regression.r.toFixed(4)}</span></div>
              <div><span className="text-muted-foreground">Slope: </span><span className="font-mono">{module3.regression.slope.toFixed(3)}</span></div>
              <div><span className="text-muted-foreground">Intercept: </span><span className="font-mono">{module3.regression.intercept.toFixed(3)}</span></div>
              <div><span className="text-muted-foreground">Coverage: </span><span className={`font-mono font-semibold ${module3.pass ? "text-green-400" : "text-red-400"}`}>{module3.coverage.toFixed(0)}%</span></div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead><tr className="border-b border-border">
                  <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Specimen</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Old Lot</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">New Lot</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Error Index</th>
                  <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Pass?</th>
                </tr></thead>
                <tbody>
                  {module3.errorIndexResults.map((r, i) => (
                    <tr key={i} className="border-b border-border/40">
                      <td className="py-2 pr-3 font-mono">{r.specimenId}</td>
                      <td className="text-right py-2 pr-3 font-mono">{r.x.toFixed(1)}</td>
                      <td className="text-right py-2 pr-3 font-mono">{r.y.toFixed(1)}</td>
                      <td className="text-right py-2 pr-3 font-mono">{r.errorIndex.toFixed(3)}</td>
                      <td className="text-right py-2 pr-3"><span className={r.pass ? "text-green-400" : "text-red-400"}>{r.pass ? "Pass" : "Fail"}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </>
  );
}

// ─── Root page ────────────────────────────────────────────────────────────────
function BottomPDFButton({ study, results }: { study: Study; results: StudyResults }) {
  const [pdfLoading, setPdfLoading] = useState(false);
  const { toast } = useToast();
  const handlePDF = useCallback(async () => {
    setPdfLoading(true);
    try { await downloadPDF(study, results); }
    catch (e) { toast({ title: "PDF generation failed", description: "Please try again.", variant: "destructive" }); }
    finally { setPdfLoading(false); }
  }, [study, results, toast]);
  return (
    <Button onClick={handlePDF} data-fn="export" disabled={pdfLoading} className="bg-primary hover:bg-primary/90 text-primary-foreground">
      {pdfLoading ? <Loader2 size={14} className="mr-1.5 animate-spin" /> : <FileDown size={14} className="mr-1.5" />}
      {pdfLoading ? "Generating…" : "Download PDF Report"}
    </Button>
  );
}

// Edit / Sign and lock / Signed Off for the study types with their own results view (heparin range, manual
// differential). Same finalize dialog and wording as the main view: the PDF prints DRAFT until the study is signed.
function StudySignPanel({ study, isReadOnly, onEdit, onFinalized }: { study: Study; isReadOnly: boolean; onEdit: () => void; onFinalized: () => void }) {
  const [open, setOpen] = useState(false);
  const s = study as any;
  // B4 review: a view-only login who is the medical director or a named designee signs too.
  const signAs = useStudySignAs(study.id, isReadOnly && s.lifecycle_state !== "finalized");
  return (
    <>
      <div className="mb-4 flex items-center gap-3 flex-wrap" data-testid="lifecycle-panel">
        {s.lifecycle_state !== "finalized" ? (
          <>
            <Button hidden={isReadOnly} size="sm" className="bg-primary hover:bg-primary/90 text-primary-foreground" onClick={onEdit} data-testid="study-edit">
              <Pencil size={13} className="mr-1" />Edit
            </Button>
            <Button hidden={isReadOnly && !signAs?.canSign} variant="outline" size="sm" onClick={() => setOpen(true)} data-testid="open-finalize-dialog">
              Sign and lock
            </Button>
            <span className="text-xs text-muted-foreground">Sign off this study with your signature. The PDF prints DRAFT until it is signed.</span>
          </>
        ) : (
          <span className="text-xs text-emerald-700 dark:text-emerald-400" data-testid="study-signed-off">
            <strong>Signed Off</strong> by {s.finalized_signature} on {s.finalized_at ? labLocaleDate(s.finalized_at) : ""}.
            {acceptReasonLine(s) ? <span className="block text-foreground mt-0.5" data-testid="study-accept-reason">{acceptReasonLine(s)}</span> : null}
          </span>
        )}
      </div>
      <StudyFinalizeDialog open={open} onOpenChange={setOpen} studyId={study.id} onFinalized={onFinalized} acceptNeedsReason={acceptReasonNeed(study)} />
    </>
  );
}

// BUG-084 (2026-10-28): a study saved in a shape this page cannot read (an early data format, or data that does not fit
// its study type) threw during render and took the whole app down to the global "Something went wrong" screen. This
// boundary keeps it to the study: a plain message, the study number to quote, and the way back to My Studies.
class UnreadableStudyBoundary extends React.Component<{ children: React.ReactNode; studyId: string; backHref: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    console.error(`Study ${this.props.studyId} could not be displayed:`, error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="max-w-2xl mx-auto px-4 sm:px-6 py-16 text-center" data-testid="study-unreadable">
        <h2 className="text-xl font-bold mb-2">This study can't be displayed</h2>
        <p className="text-muted-foreground mb-6">
          Study #{this.props.studyId} was saved in a format this page can't read, so its results can't be shown or printed here.
          Nothing in it was changed. Write to info@veritaslabservices.com with the study number and we will fix it.
        </p>
        <div className="flex gap-3 justify-center">
          <Button variant="outline" asChild><Link href={this.props.backHref}>My Studies</Link></Button>
        </div>
      </div>
    );
  }
}

export default function StudyResults() {
  const params = useParams<{ id: string }>();
  const labRoute = useLabRoute();
  return (
    <UnreadableStudyBoundary key={params.id} studyId={params.id || ""} backHref={labRoute("/dashboard")}>
      <StudyResultsPage />
    </UnreadableStudyBoundary>
  );
}

function StudyResultsPage() {
  const params = useParams<{ id: string }>();
  const id = parseInt(params.id || "0");
  const { isLoggedIn } = useAuth();
  const [, navigate] = useLocation();
  const search = useSearch();

  // #84 Phase 3: exclusions, AMR, censoring, sign/lock, amend, archive and
  // edit are VeritaCheck setup; a view-only login (e.g. a Staff login) reads.
  const isReadOnly = useIsReadOnly("veritacheck");
  // B4 review: signing is decided by qualification, not edit access, so a view-only director or named designee signs too.
  const studySignAs = useStudySignAs(Number(id), isReadOnly);

  // Auto-link this study back to a verification package if launched from there
  // (never for a view-only login: the server would refuse the write). A package takes only its own lab's studies.
  const [verifLinkFailed, setVerifLinkFailed] = useState(false);
  useEffect(() => {
    if (isReadOnly) return;
    const p = new URLSearchParams(search);
    const verificationId = p.get("verificationId");
    const slotId = p.get("slotId");
    const passed = p.get("studyPassed");
    if (verificationId && slotId && id) {
      fetch(`${import.meta.env.VITE_API_BASE || "https://www.veritaslabservices.com"}/api/veritacheck/verifications/${verificationId}/studies/${slotId}`, {
        method: "PATCH",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ study_id: id, passed: passed === "1" ? 1 : 0 }),
      }).then((r) => setVerifLinkFailed(!r.ok)).catch(() => setVerifLinkFailed(true));
    }
  }, [id, search, isReadOnly]);

  // Scroll to top whenever study ID changes
  useEffect(() => { window.scrollTo({ top: 0, behavior: "instant" }); }, [id]);

  // Multi-Lab Tier 2 Phase 3: pull from lab-scoped endpoint when we are on
  // /labs/:labId/study/:id/results; fall back to legacy /api/studies/:id so
  // unauth flows and stale caches still resolve.
  const labId = useActiveLabId();
  const labRoute = useLabRoute();
  // Hooks for the Sensitivity branch's Download PDF + Export CSV buttons.
  // Declared here so they sit above the conditional render paths below
  // (React requires hooks to be called in the same order every render).
  const { toast } = useToast();
  const [sensitivityPdfLoading, setSensitivityPdfLoading] = useState(false);
  const [heparinPdfLoading, setHeparinPdfLoading] = useState(false);
  const [manualDiffPdfLoading, setManualDiffPdfLoading] = useState(false);
  // 2026-06-09 (Michael L feedback): point-exclusion dialog state for
  // Method Comparison studies. Director clicks "Manage data points" on
  // the header -> dialog opens -> per-row Exclude / Restore -> server
  // re-saves data_points -> we invalidate the study query so the
  // regression / SE-at-MDL re-renders without the excluded points.
  const [exclusionOpen, setExclusionOpen] = useState(false);
  const [amrOpen, setAmrOpen] = useState(false);
  const [finalizeOpen, setFinalizeOpen] = useState(false);
  const [amendBusy, setAmendBusy] = useState(false);
  const [censoringOpen, setCensoringOpen] = useState(false);
  // VeritaCheck Phase 1 PR 3: archive / restore dialog. Mode is derived from
  // the study's archived_at at open time so one dialog serves both actions.
  const [archiveOpen, setArchiveOpen] = useState(false);
  const queryClient = useQueryClient();
  const studyUrl = labId ? `/api/labs/${labId}/studies/${id}` : `/api/studies/${id}`;
  const { data: study, isLoading, error } = useQuery<Study>({
    queryKey: [studyUrl],
    // Read from the server on every open (Sampson 2026-11-11): a copy cached by Edit or an earlier visit could be
    // older than the study, and Exclude acts on a point by its position.
    refetchOnMount: "always",
    queryFn: async () => {
      const res = await apiRequest("GET", studyUrl);
      if (res.status === 403) {
        const data = await res.json();
        throw new Error(data.error || "Access denied");
      }
      if (res.status === 404) throw new Error("Study not found");
      return res.json();
    },
    retry: false,
  });

  if (isLoading) {
    return (
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 space-y-4">
        {[...Array(4)].map((_, i) => <Skeleton key={i} className="h-32 w-full" />)}
      </div>
    );
  }

  // Handle 403 / access denied
  if (error) {
    const msg = (error as Error).message;
    const isAuthError = msg.includes("authentication") || msg.includes("Access denied") || msg.includes("expired");
    return (
      <div className="max-w-2xl mx-auto px-4 sm:px-6 py-16 text-center">
        <div className="text-4xl mb-4">{isAuthError ? "🔒" : "🔍"}</div>
        <h2 className="text-xl font-bold mb-2">{isAuthError ? "Sign in required" : "Study not found"}</h2>
        <p className="text-muted-foreground mb-6">
          {isAuthError
            ? "This study belongs to a registered account. Please sign in to view it."
            : "This study doesn't exist or may have been deleted."}
        </p>
        <div className="flex gap-3 justify-center">
          {isAuthError && (
            <Button className="bg-primary hover:bg-primary/90 text-primary-foreground" onClick={() => navigate("/login")}>
              Sign In
            </Button>
          )}
          <Button variant="outline" asChild><Link href={labRoute("/dashboard")}>My Studies</Link></Button>
        </div>
      </div>
    );
  }

  if (!study) {
    return (
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-16 text-center">
        <p className="text-muted-foreground">Study not found.</p>
        <Button asChild variant="outline" className="mt-4">
          <Link href={labRoute("/dashboard")}>Back to Dashboard</Link>
        </Button>
      </div>
    );
  }

  // A FAIL can open a VeritaResponse finding, and the findings opened from the study show here (B6).
  const findingPanel = labId && isLoggedIn
    ? <StudyFindingPanel labId={labId} studyId={study.id} studyStatus={String(study.status ?? "")} archived={!!(study as any).archived_at} />
    : null;
  // B14a part 3: the study's protocol deviations, on every study type's page.
  // B33: and its change history, every save before signing with what it changed (components/StudyHistoryPanel.tsx).
  const deviationPanel = labId && isLoggedIn ? <><StudyDeviationsPanel labId={labId} studyId={study.id} readOnly={isReadOnly} /><StudyHistoryPanel labId={labId} studyId={study.id} /></> : null;

  // PT/Coag is now unlocked — Coming Soon gate removed (was previously behind
  // `if (false && ...)` after launch and has been verified live).

  // ── Manual Differential (Rümke 95% CI, CLSI H20) ──────────────────────────
  // dataPoints is the input object { cellsCounted, referenceSource, classes }, which the main path below cannot read
  // (a saved study fell to "This study can't be displayed"). The shared evaluator is the one the server verdict and the
  // PDF (buildManualDiffHTML) use.
  if (study.studyType === "manual_diff") {
    let raw: any = {};
    try { raw = JSON.parse(study.dataPoints); } catch {}
    const md = evaluateManualDiff({ cellsCounted: Number(raw?.cellsCounted) || 0, referenceSource: raw?.referenceSource || "", classes: Array.isArray(raw?.classes) ? raw.classes : [] });
    const f1 = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : "-");
    const exceeded = md.classes.filter((c) => !c.within).map((c) => c.name);
    return (
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8">
        <div className="flex items-start justify-between gap-3 flex-wrap mb-4">
          <div className="min-w-0">
            <div className="text-xs text-muted-foreground">Manual Differential (Rümke 95% CI, CLSI H20)</div>
            <h1 className="text-2xl font-semibold">{study.testName}</h1>
            <div className="text-sm text-muted-foreground mt-1">
              Reference: {md.referenceSource || "-"} · {study.date} · Analyst: {study.analyst || "-"}
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Button asChild variant="outline" size="sm">
              <Link href={labRoute("/dashboard")}>Back to Dashboard</Link>
            </Button>
            <StudyExportButtons study={study as any} size="sm" />
            <Button
              size="sm"
              disabled={manualDiffPdfLoading}
              onClick={async () => {
                setManualDiffPdfLoading(true);
                try {
                  await downloadPDF(study, md as unknown as StudyResults);
                } catch {
                  toast({ title: "PDF generation failed", description: "Please try again.", variant: "destructive" });
                } finally {
                  setManualDiffPdfLoading(false);
                }
              }}
              className="bg-primary hover:bg-primary/90 text-primary-foreground"
              data-testid="button-download-pdf-manual-diff"
              data-fn="export"
            >
              {manualDiffPdfLoading ? <Loader2 size={14} className="mr-1.5 animate-spin" /> : <FileDown size={14} className="mr-1.5" />}
              {manualDiffPdfLoading ? "Generating..." : "Download PDF"}
            </Button>
          </div>
        </div>
        <StudySignPanel study={study} isReadOnly={isReadOnly} onEdit={() => navigate(labRoute(`/study/${study.id}/edit`))}
          onFinalized={() => refreshSavedStudy(queryClient, id)} />
        {findingPanel}
        <div className="space-y-4">
          <div className={`rounded-md border p-3 text-sm font-semibold ${md.overallPass ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30" : "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30"}`} data-testid="md-result-verdict">
            {md.overallPass ? "Every cell class is within the Rümke 95% confidence limits" : `Outside the Rümke 95% confidence limits: ${exceeded.join(", ")}`}
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {[["Cells counted", String(md.cellsCounted), "md-result-cells"], ["Cell classes", String(md.classes.length), "md-result-classes"],
              ["Manual counts total", `${md.countSum} of ${md.cellsCounted}`, "md-result-sum"], ["Acceptance", "Rümke 95% CI (CLSI H20)", "md-result-acceptance"]].map(([label, value, id]) => (
              <div key={id} className="rounded-md border border-border bg-muted/30 p-3">
                <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</div>
                <div className="text-lg font-semibold" data-testid={id}>{value}</div>
              </div>
            ))}
          </div>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">Per-cell-class results</CardTitle></CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="md-result-table">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground border-b border-border">
                    <th className="py-1.5 px-2">Cell class</th><th className="py-1.5 px-2 text-right">Manual (x / N)</th>
                    <th className="py-1.5 px-2 text-right">Manual %</th><th className="py-1.5 px-2 text-right">Reference %</th>
                    <th className="py-1.5 px-2 text-right">Rümke 95% CI</th><th className="py-1.5 px-2">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {md.classes.map((c) => (
                    <tr key={c.name} className="border-b border-border/60">
                      <td className="py-1 px-2">{c.name}</td>
                      <td className="py-1 px-2 text-right">{c.manualCount} / {md.cellsCounted}</td>
                      <td className="py-1 px-2 text-right">{f1(c.manualPct)}%</td>
                      <td className="py-1 px-2 text-right">{f1(c.referencePct)}%</td>
                      <td className="py-1 px-2 text-right whitespace-nowrap">{f1(c.ciLoPct)} to {f1(c.ciHiPct)}%</td>
                      <td className={`py-1 px-2 ${c.within ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}`}>{c.within ? "Within" : "Exceeds"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-xs text-muted-foreground mt-2">A class is within limits when the reference percentage falls inside the exact binomial (Rümke) 95% confidence interval of the manual count. Final approval and clinical determination must be made by the laboratory director or designee.</p>
            </CardContent>
          </Card>
        </div>
        {deviationPanel}
      </div>
    );
  }

  // ── Heparin Therapeutic Range, aPTT vs Anti-Xa (Brill-Edwards) (REQ-124) ─────
  // Its own data shape (an input object, not an instrument-axis table), so it renders here and returns early, like
  // sensitivity. Everything comes from the shared evaluator the server verdict and the PDF use
  // (shared/heparinRange.ts); the PDF button calls the same /api/generate-pdf endpoint.
  if (study.studyType === "heparin_range") {
    let raw: any = {};
    try { raw = JSON.parse(study.dataPoints); } catch {}
    const inp = normalizeHeparinInput(raw);
    const res = evaluateHeparinRange(inp);
    const { determination, detail } = heparinRangeNarrative(res, inp.reagentLot, study.instrument);
    const f1 = (v: number | null) => (v === null || !Number.isFinite(v) ? "-" : v.toFixed(1));
    const range = res.rangeLowRounded !== null && res.rangeHighRounded !== null ? `${res.rangeLowRounded} to ${res.rangeHighRounded} s` : "Not calculated";
    const prior = inp.priorLow != null && inp.priorHigh != null ? `${Math.round(inp.priorLow)} to ${Math.round(inp.priorHigh)} s` : "Not entered";
    const stat = (label: string, value: string, testId: string, tone?: string) => (
      <div className="rounded-md border border-border bg-muted/30 p-3">
        <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</div>
        <div className={`text-lg font-semibold ${tone || ""}`} data-testid={testId}>{value}</div>
      </div>
    );
    return (
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8">
        <div className="flex items-start justify-between gap-3 flex-wrap mb-4">
          <div className="min-w-0">
            <div className="text-xs text-muted-foreground">Heparin Therapeutic Range: aPTT vs Anti-Xa (Brill-Edwards)</div>
            <h1 className="text-2xl font-semibold">{study.testName}</h1>
            <div className="text-sm text-muted-foreground mt-1">
              {study.instrument || "-"} · {study.date} · Analyst: {study.analyst || "-"}
            </div>
            <div className="text-xs text-muted-foreground mt-0.5">
              aPTT reagent lot {inp.reagentLot || "not entered"}{inp.reagentExp ? ` (exp ${inp.reagentExp})` : ""} · Anti-Xa {inp.antiXaMethod || "not entered"}{inp.antiXaLot ? `, lot ${inp.antiXaLot}` : ""} · Target {inp.targetLow} to {inp.targetHigh} IU/mL
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Button asChild variant="outline" size="sm">
              <Link href={labRoute("/dashboard")}>Back to Dashboard</Link>
            </Button>
            <StudyExportButtons study={study as any} size="sm" />
            <Button
              size="sm"
              disabled={heparinPdfLoading}
              onClick={async () => {
                setHeparinPdfLoading(true);
                try {
                  await downloadPDF(study, res as unknown as StudyResults);
                } catch {
                  toast({ title: "PDF generation failed", description: "Please try again.", variant: "destructive" });
                } finally {
                  setHeparinPdfLoading(false);
                }
              }}
              className="bg-primary hover:bg-primary/90 text-primary-foreground"
              data-testid="button-download-pdf-heparin"
              data-fn="export"
            >
              {heparinPdfLoading ? <Loader2 size={14} className="mr-1.5 animate-spin" /> : <FileDown size={14} className="mr-1.5" />}
              {heparinPdfLoading ? "Generating..." : "Download PDF"}
            </Button>
          </div>
        </div>

        <StudySignPanel study={study} isReadOnly={isReadOnly} onEdit={() => navigate(labRoute(`/study/${study.id}/edit`))}
          onFinalized={() => refreshSavedStudy(queryClient, id)} />
        {findingPanel}

        <div className="space-y-4">
          <div className={`rounded-md border p-3 text-sm font-semibold ${res.meets ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30" : "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30"}`} data-testid="hr-result-verdict">
            {res.meets ? "Sample set meets the study criteria" : "Sample set does not meet the study criteria"}
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {stat("aPTT therapeutic range", range, "hr-result-range", res.meets ? "text-emerald-700 dark:text-emerald-400" : "")}
            {stat(`Prior lot${inp.priorLot ? ` ${inp.priorLot}` : ""}`, prior, "hr-result-prior")}
            {stat("Samples included", `${res.n} of ${res.entered}`, "hr-result-n")}
            {stat("Correlation r", res.r === null ? "-" : res.r.toFixed(3), "hr-result-r")}
          </div>
          <div className="grid md:grid-cols-2 gap-4">
            <Card>
              <CardContent className="p-3">
                {/* Numbers-only SVG from the shared builder (no user text), the same chart the PDF prints. */}
                <div className="w-full overflow-hidden [&>svg]:w-full [&>svg]:h-auto" data-testid="hr-result-chart" dangerouslySetInnerHTML={{ __html: heparinRangeChartSVG(res) }} />
                <p className="text-[11px] text-muted-foreground mt-1">Filled: included. Open red: excluded. Dashed: aPTT at the anti-Xa targets.</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-3 space-y-3 text-sm">
                <table className="w-full text-sm">
                  <tbody>
                    <tr><td className="py-1 text-muted-foreground">Slope</td><td className="py-1 text-right">{f1(res.slope)} s per IU/mL</td></tr>
                    <tr><td className="py-1 text-muted-foreground">Intercept</td><td className="py-1 text-right">{f1(res.intercept)} s</td></tr>
                    <tr><td className="py-1 text-muted-foreground">r / r²</td><td className="py-1 text-right">{res.r === null ? "-" : `${res.r.toFixed(3)} / ${(res.r2 as number).toFixed(3)}`}</td></tr>
                    <tr><td className="py-1 text-muted-foreground">Standard error of estimate</td><td className="py-1 text-right">{f1(res.see)} s</td></tr>
                    <tr><td className="py-1 text-muted-foreground">aPTT at {inp.targetLow} IU/mL</td><td className="py-1 text-right font-semibold">{f1(res.rangeLow)} s</td></tr>
                    <tr><td className="py-1 text-muted-foreground">aPTT at {inp.targetHigh} IU/mL</td><td className="py-1 text-right font-semibold">{f1(res.rangeHigh)} s</td></tr>
                  </tbody>
                </table>
                <ul className="text-xs space-y-1" data-testid="hr-result-criteria">
                  {res.criteria.map((c) => (
                    <li key={c.key} className={c.met ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}>
                      {c.met ? "Met" : "Not met"}: {c.label} ({c.value})
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </div>
          <Card>
            <CardContent className="p-4 text-sm leading-relaxed" data-testid="hr-result-narrative">
              <span className="font-semibold">{determination}</span> {detail}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">Individual results</CardTitle></CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="hr-result-table">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground border-b border-border">
                    <th className="py-1.5 px-2">Sample</th><th className="py-1.5 px-2">Patient code</th>
                    <th className="py-1.5 px-2 text-right">Anti-Xa</th><th className="py-1.5 px-2 text-right">aPTT (s)</th>
                    <th className="py-1.5 px-2 text-right">INR</th><th className="py-1.5 px-2">Plasma</th>
                    <th className="py-1.5 px-2 text-right">Residual</th><th className="py-1.5 px-2">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {res.rows.map((s) => (
                    <tr key={s.id} className={`border-b border-border/60 ${s.included ? "" : "text-muted-foreground"}`}>
                      <td className="py-1 px-2 whitespace-nowrap">{s.id}</td><td className="py-1 px-2">{s.patientCode || "-"}</td>
                      <td className="py-1 px-2 text-right">{s.antiXa === null ? "-" : s.antiXa.toFixed(2)}</td>
                      <td className="py-1 px-2 text-right">{s.aptt === null ? "-" : s.aptt}</td>
                      <td className="py-1 px-2 text-right">{s.inr === null ? "-" : s.inr.toFixed(1)}</td>
                      <td className="py-1 px-2">{s.plasma === "frozen" ? "Frozen" : "Fresh"}</td>
                      <td className="py-1 px-2 text-right">{f1(s.residual)}</td>
                      <td className="py-1 px-2">
                        {s.included ? "Included" : s.exclude ? `Excluded: ${s.excludeReason || "no reason entered"}` : "Not used (value missing)"}
                        {s.flags.length > 0 && <div className="text-xs text-amber-700 dark:text-amber-400">{s.flags.join("; ")}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </div>
        {deviationPanel}
      </div>
    );
  }

  // ── Sensitivity (analytical sensitivity, CLSI EP17-A2) ────────────────
  // Sensitivity studies have a different data shape than the rest of the
  // results page (no instrument-axis table, no slope/intercept). Render
  // verdict + LoB/LoD/LoQ panels + per-lot breakdown + replicate detail
  // here and early-return so the main results path below does not try to
  // coerce sensitivity data into a calculator that does not know its
  // shape. PDF parity is live: server/pdfReport.ts:buildSensitivityHTML
  // dispatches when study.studyType==="sensitivity"; the header buttons
  // below call the same /api/generate-pdf endpoint as the main branch.
  if (study.studyType === "sensitivity") {
    let sensitivityResults: SensitivityResults | null = null;
    let sensitivityInput: SensitivityInput | null = null;
    let sensitivityError: string | null = null;
    try {
      const dp = JSON.parse(study.dataPoints) as { input: SensitivityInput };
      if (!dp?.input) throw new Error("Sensitivity study data missing 'input' object");
      sensitivityInput = dp.input;
      sensitivityResults = calculateSensitivity(dp.input);
    } catch (e: any) {
      sensitivityError = e?.message || "Unable to compute sensitivity results";
    }
    const passColor = sensitivityResults?.overallPass
      ? "bg-emerald-500/10 text-emerald-700 border-emerald-500/20"
      : "bg-amber-500/10 text-amber-700 border-amber-500/20";
    const fmt = (n: number | null | undefined, digits = 3) =>
      n == null || !Number.isFinite(n) ? "—" : n.toFixed(digits);
    const pct = (n: number | null | undefined, digits = 1) =>
      n == null || !Number.isFinite(n) ? "—" : `${n.toFixed(digits)}%`;
    const passFailBadge = (pass: boolean) => (
      <Badge variant="outline" className={pass
        ? "bg-emerald-500/10 text-emerald-700 border-emerald-500/20"
        : "bg-amber-500/10 text-amber-700 border-amber-500/20"
      }>{pass ? "PASS" : "FAIL"}</Badge>
    );
    return (
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8">
        <div className="flex items-center justify-between mb-4">
          <div>
            <div className="text-xs text-muted-foreground">
              Analytical Sensitivity (CLSI EP17-A2)
            </div>
            <h1 className="text-2xl font-semibold">{study.testName}</h1>
            <div className="text-sm text-muted-foreground mt-1">
              {study.instrument || "—"} · {study.date} · Analyst: {study.analyst || "—"}
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Button asChild variant="outline" size="sm">
              <Link href={labRoute("/dashboard")}>Back to Dashboard</Link>
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                const csv = studyToCsv(study);
                if (!csv) {
                  toast({ title: "CSV export unavailable", description: "No source data found on this study.", variant: "destructive" });
                  return;
                }
                downloadCsv(csv, defaultCsvFilename(study));
              }}
              data-testid="button-export-csv-sensitivity"
              data-fn="export"
            >
              <FileSpreadsheet size={14} className="mr-1.5" />
              Export CSV
            </Button>
            <StudyExportButtons study={study as any} size="sm" disabled={!sensitivityResults} />
            <Button
              size="sm"
              disabled={sensitivityPdfLoading || !sensitivityResults}
              onClick={async () => {
                if (!sensitivityResults) return;
                setSensitivityPdfLoading(true);
                try {
                  await downloadPDF(study, sensitivityResults as unknown as StudyResults);
                } catch {
                  toast({ title: "PDF generation failed", description: "Please try again.", variant: "destructive" });
                } finally {
                  setSensitivityPdfLoading(false);
                }
              }}
              className="bg-primary hover:bg-primary/90 text-primary-foreground"
              data-testid="button-download-pdf-sensitivity"
              data-fn="export"
            >
              {sensitivityPdfLoading ? <Loader2 size={14} className="mr-1.5 animate-spin" /> : <FileDown size={14} className="mr-1.5" />}
              {sensitivityPdfLoading ? "Generating…" : "Download PDF"}
            </Button>
          </div>
        </div>

        {sensitivityError ? (
          <Card>
            <CardContent className="p-6">
              <p className="text-destructive font-medium mb-2">Unable to render sensitivity results</p>
              <p className="text-sm text-muted-foreground">{sensitivityError}</p>
            </CardContent>
          </Card>
        ) : sensitivityResults ? (
          <div className="space-y-4">
            {/* Verdict */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center justify-between flex-wrap gap-2">
                  <span>Verdict</span>
                  {/* B26: with the laboratory's rules the study was saved with. */}
                  <Badge variant="outline" className={overallWithRules(sensitivityResults.overallPass, studyRulesEvaluation(study, sensitivityResults)) ? "bg-emerald-500/10 text-emerald-700 border-emerald-500/20" : "bg-amber-500/10 text-amber-700 border-amber-500/20"} data-testid="sensitivity-verdict">
                    {overallWithRules(sensitivityResults.overallPass, studyRulesEvaluation(study, sensitivityResults)) ? "PASS" : "FAIL"}
                  </Badge>
                </CardTitle>
              </CardHeader>
              <CardContent className="text-sm leading-relaxed">
                <div className="mb-2">
                  <span className="font-medium">Mode:</span>{" "}
                  {sensitivityResults.mode === "establishment" ? "Establishment" : "Manufacturer claim verification"}
                </div>
                <div className="text-muted-foreground">{sensitivityResults.summary}</div>
              </CardContent>
            </Card>

            {/* Limits summary */}
            <Card>
              <CardHeader>
                <CardTitle>Limits</CardTitle>
              </CardHeader>
              <CardContent>
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="text-left p-2 font-semibold">Parameter</th>
                      <th className="text-right p-2 font-semibold">Value</th>
                      <th className="text-left p-2 font-semibold pl-4">Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-b border-border">
                      <td className="p-2 font-medium">LoB (Limit of Blank)</td>
                      <td className="p-2 text-right font-mono">{fmt(sensitivityResults.lob?.parametric)}</td>
                      <td className="p-2 pl-4 text-muted-foreground">
                        Parametric (mean + 1.645·SD); non-parametric (95th percentile) = {fmt(sensitivityResults.lob?.nonParametric)}
                      </td>
                    </tr>
                    <tr className="border-b border-border">
                      <td className="p-2 font-medium">LoD (Limit of Detection)</td>
                      <td className="p-2 text-right font-mono">{fmt(sensitivityResults.lod?.value)}</td>
                      <td className="p-2 pl-4 text-muted-foreground">
                        {sensitivityResults.lod?.cbetaMethod === LOD_FACTOR_FORMULA ? "LoB + cp × SD(low level), CLSI EP17-A2" : "LoB + cβ × SD(low level)"}
                      </td>
                    </tr>
                    {sensitivityResults.loq && (
                      <tr>
                        <td className="p-2 font-medium">LoQ (Limit of Quantitation)</td>
                        <td className="p-2 text-right font-mono">{fmt(sensitivityResults.loq.value)}</td>
                        <td className="p-2 pl-4 text-muted-foreground">
                          Lowest level meeting CV ≤ {(sensitivityResults.loq.cvThreshold * 100).toFixed(0)}% and
                          bias ≤ {(sensitivityResults.loq.biasThreshold * 100).toFixed(0)}%
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </CardContent>
            </Card>

            {/* LoB detail */}
            <Card>
              <CardHeader>
                <CardTitle>LoB detail</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid sm:grid-cols-4 gap-3 text-sm">
                  <div>
                    <div className="text-xs text-muted-foreground">Mean (blank)</div>
                    <div className="font-mono font-semibold">{fmt(sensitivityResults.lob.meanBlank, 4)}</div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">SD (blank)</div>
                    <div className="font-mono font-semibold">{fmt(sensitivityResults.lob.sdBlank, 4)}</div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">n (blanks)</div>
                    <div className="font-mono font-semibold">{sensitivityResults.lob.nBlank}</div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">LoB (used)</div>
                    <div className="font-mono font-semibold">{fmt(sensitivityResults.lob.parametric)}</div>
                  </div>
                </div>
                {sensitivityResults.lob.byLot && Object.keys(sensitivityResults.lob.byLot).length > 0 && (
                  <div className="mt-4">
                    <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Per-lot breakdown</div>
                    <table className="w-full text-sm border-collapse">
                      <thead>
                        <tr className="border-b border-border bg-muted/40">
                          <th className="text-left p-2 font-semibold">Lot</th>
                          <th className="text-right p-2 font-semibold">n</th>
                          <th className="text-right p-2 font-semibold">Mean</th>
                          <th className="text-right p-2 font-semibold">SD</th>
                          <th className="text-right p-2 font-semibold">LoB (param)</th>
                          <th className="text-right p-2 font-semibold">LoB (95p)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(sensitivityResults.lob.byLot).map(([lot, data]) => (
                          <tr key={lot} className="border-b border-border">
                            <td className="p-2 font-medium">{lot}</td>
                            <td className="p-2 text-right font-mono">{data.n}</td>
                            <td className="p-2 text-right font-mono">{fmt(data.mean, 4)}</td>
                            <td className="p-2 text-right font-mono">{fmt(data.sd, 4)}</td>
                            <td className="p-2 text-right font-mono">{fmt(data.lobParametric)}</td>
                            <td className="p-2 text-right font-mono">{fmt(data.lobNonParametric)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* LoD detail */}
            <Card>
              <CardHeader>
                <CardTitle>LoD detail</CardTitle>
              </CardHeader>
              <CardContent>
                {/* BUG-190: a formula result names L, K and how cp was worked out; a result saved with the superseded
                    table shows its factor as saved, with no table citation. */}
                <div className={sensitivityResults.lod.cbetaMethod === LOD_FACTOR_FORMULA ? "grid sm:grid-cols-5 gap-3 text-sm" : "grid sm:grid-cols-4 gap-3 text-sm"}>
                  <div>
                    <div className="text-xs text-muted-foreground">LoB used</div>
                    <div className="font-mono font-semibold">{fmt(sensitivityResults.lod.lobUsed)}</div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">{sensitivityResults.lod.cbetaMethod === LOD_FACTOR_FORMULA ? "cp (EP17-A2 formula)" : "cβ (as saved)"}</div>
                    <div className="font-mono font-semibold" data-testid="text-lod-factor">{fmt(sensitivityResults.lod.cBeta, 3)}</div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">SD (low level)</div>
                    <div className="font-mono font-semibold">{fmt(sensitivityResults.lod.sdLowLevel, 4)}</div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground">{sensitivityResults.lod.cbetaMethod === LOD_FACTOR_FORMULA ? "L (low-level results)" : "n (low level)"}</div>
                    <div className="font-mono font-semibold">{sensitivityResults.lod.nLowLevel}</div>
                  </div>
                  {sensitivityResults.lod.cbetaMethod === LOD_FACTOR_FORMULA && (
                    <div>
                      <div className="text-xs text-muted-foreground">K (low-level samples)</div>
                      <div className="font-mono font-semibold">{sensitivityResults.lod.nLowLevelSamples}</div>
                    </div>
                  )}
                </div>
                <div className="text-xs text-muted-foreground mt-3" data-testid="text-lod-factor-working">
                  {lodFactorWorking(sensitivityResults.lod)
                    ? `LoD = LoB + cp × SD(low level), where ${lodFactorWorking(sensitivityResults.lod)}.${(sensitivityResults.lod.nLowLevelSamples ?? 1) > 1 ? " SD(low level) is pooled within the samples." : ""}`
                    : "LoD = LoB + cβ × SD(low level). This study was saved with the correction table VeritaCheck® used before it moved to the CLSI EP17-A2 formula, and it keeps the result it was saved with. A new run of the study uses the formula."}
                </div>
              </CardContent>
            </Card>

            {/* LoQ per-level breakdown */}
            {sensitivityResults.loq && sensitivityResults.loq.byLevel.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle>LoQ level evaluation</CardTitle>
                </CardHeader>
                <CardContent>
                  <table className="w-full text-sm border-collapse">
                    <thead>
                      <tr className="border-b border-border bg-muted/40">
                        <th className="text-left p-2 font-semibold">Expected level</th>
                        <th className="text-right p-2 font-semibold">Mean observed</th>
                        <th className="text-right p-2 font-semibold">SD</th>
                        <th className="text-right p-2 font-semibold">CV</th>
                        <th className="text-right p-2 font-semibold">Bias %</th>
                        <th className="text-center p-2 font-semibold">CV ≤ {(sensitivityResults.loq.cvThreshold * 100).toFixed(0)}%</th>
                        <th className="text-center p-2 font-semibold">Bias ≤ {(sensitivityResults.loq.biasThreshold * 100).toFixed(0)}%</th>
                        <th className="text-center p-2 font-semibold">Meets LoQ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sensitivityResults.loq.byLevel.map((lv, idx) => (
                        <tr key={idx} className="border-b border-border">
                          <td className="p-2 font-mono">{fmt(lv.expectedConcentration, 3)}</td>
                          <td className="p-2 text-right font-mono">{fmt(lv.meanObserved, 3)}</td>
                          <td className="p-2 text-right font-mono">{fmt(lv.sd, 4)}</td>
                          <td className="p-2 text-right font-mono">{pct(lv.cv)}</td>
                          <td className="p-2 text-right font-mono">{pct(lv.biasPct)}</td>
                          <td className="p-2 text-center">{passFailBadge(lv.meetsPrecision)}</td>
                          <td className="p-2 text-center">{passFailBadge(lv.meetsBias)}</td>
                          <td className="p-2 text-center">{passFailBadge(lv.meetsLoq)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </CardContent>
              </Card>
            )}

            {/* Manufacturer claim comparison */}
            {sensitivityResults.manufacturerClaim && sensitivityResults.mode === "verification" && (
              <Card>
                <CardHeader>
                  <CardTitle>Manufacturer Claim Comparison</CardTitle>
                </CardHeader>
                <CardContent>
                  <table className="w-full text-sm border-collapse">
                    <thead>
                      <tr className="border-b border-border">
                        <th className="text-left p-2 font-semibold">Parameter</th>
                        <th className="text-right p-2 font-semibold">Lab observed</th>
                        <th className="text-right p-2 font-semibold">Manufacturer claim</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr className="border-b border-border">
                        <td className="p-2 font-medium">LoB</td>
                        <td className="p-2 text-right font-mono">{fmt(sensitivityResults.lob?.parametric)}</td>
                        <td className="p-2 text-right font-mono">{fmt(sensitivityResults.manufacturerClaim.lob)}</td>
                      </tr>
                      <tr className="border-b border-border">
                        <td className="p-2 font-medium">LoD</td>
                        <td className="p-2 text-right font-mono">{fmt(sensitivityResults.lod?.value)}</td>
                        <td className="p-2 text-right font-mono">{fmt(sensitivityResults.manufacturerClaim.lod)}</td>
                      </tr>
                      {sensitivityResults.loq && sensitivityResults.manufacturerClaim.loq != null && (
                        <tr>
                          <td className="p-2 font-medium">LoQ</td>
                          <td className="p-2 text-right font-mono">{fmt(sensitivityResults.loq.value)}</td>
                          <td className="p-2 text-right font-mono">{fmt(sensitivityResults.manufacturerClaim.loq)}</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </CardContent>
              </Card>
            )}

            {/* Replicate detail */}
            {sensitivityInput && (sensitivityInput.blanks.length > 0 || sensitivityInput.lowLevel.length > 0) && (
              <Card>
                <CardHeader>
                  <CardTitle>Replicate data</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-4">
                    {sensitivityInput.blanks.length > 0 && (
                      <div>
                        <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">
                          Blanks ({sensitivityInput.blanks.length} replicates)
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full text-sm border-collapse">
                            <thead>
                              <tr className="border-b border-border bg-muted/40">
                                <th className="text-left p-2 font-semibold">#</th>
                                <th className="text-right p-2 font-semibold">Value</th>
                                <th className="text-left p-2 font-semibold">Lot</th>
                                <th className="text-right p-2 font-semibold">Day</th>
                                <th className="text-right p-2 font-semibold">Run</th>
                              </tr>
                            </thead>
                            <tbody>
                              {sensitivityInput.blanks.map((r, idx) => (
                                <tr key={idx} className="border-b border-border">
                                  <td className="p-2 font-mono text-muted-foreground">{idx + 1}</td>
                                  <td className="p-2 text-right font-mono">{fmt(r.value, 4)}</td>
                                  <td className="p-2 font-mono">{r.lot || "—"}</td>
                                  <td className="p-2 text-right font-mono">{r.day ?? "—"}</td>
                                  <td className="p-2 text-right font-mono">{r.run ?? "—"}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                    {sensitivityInput.lowLevel.length > 0 && (
                      <div>
                        <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">
                          Low-level samples ({sensitivityInput.lowLevel.length} replicates, used for LoD)
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full text-sm border-collapse">
                            <thead>
                              <tr className="border-b border-border bg-muted/40">
                                <th className="text-left p-2 font-semibold">#</th>
                                <th className="text-right p-2 font-semibold">Value</th>
                                {sensitivityInput.lowLevel.some((r) => r.sample) && <th className="text-left p-2 font-semibold">Sample</th>}
                                <th className="text-left p-2 font-semibold">Lot</th>
                                <th className="text-right p-2 font-semibold">Day</th>
                                <th className="text-right p-2 font-semibold">Run</th>
                              </tr>
                            </thead>
                            <tbody>
                              {sensitivityInput.lowLevel.map((r, idx) => (
                                <tr key={idx} className="border-b border-border">
                                  <td className="p-2 font-mono text-muted-foreground">{idx + 1}</td>
                                  <td className="p-2 text-right font-mono">{fmt(r.value, 4)}</td>
                                  {sensitivityInput!.lowLevel.some((x) => x.sample) && <td className="p-2 font-mono">{r.sample || ""}</td>}
                                  <td className="p-2 font-mono">{r.lot || "—"}</td>
                                  <td className="p-2 text-right font-mono">{r.day ?? "—"}</td>
                                  <td className="p-2 text-right font-mono">{r.run ?? "—"}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                    {sensitivityInput.loqLevels && sensitivityInput.loqLevels.length > 0 && (
                      <div>
                        <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">
                          LoQ levels
                        </div>
                        {sensitivityInput.loqLevels.map((group, gIdx) => (
                          <div key={gIdx} className="mb-3">
                            <div className="text-sm font-medium mb-1">Expected level {fmt(group.expectedConcentration, 3)} ({group.replicates.length} replicates)</div>
                            <div className="overflow-x-auto">
                              <table className="w-full text-sm border-collapse">
                                <thead>
                                  <tr className="border-b border-border bg-muted/40">
                                    <th className="text-left p-2 font-semibold">#</th>
                                    <th className="text-right p-2 font-semibold">Value</th>
                                    <th className="text-left p-2 font-semibold">Lot</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {group.replicates.map((r, idx) => (
                                    <tr key={idx} className="border-b border-border">
                                      <td className="p-2 font-mono text-muted-foreground">{idx + 1}</td>
                                      <td className="p-2 text-right font-mono">{fmt(r.value, 4)}</td>
                                      <td className="p-2 font-mono">{r.lot || "—"}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Director sign-off + EP17-A2 reference */}
            <Card>
              <CardContent className="p-4 text-xs text-muted-foreground leading-relaxed">
                Computed per CLSI EP17-A2 (Evaluation of Detection Capability for Clinical Laboratory Measurement Procedures). Final approval and clinical determination must be made by the laboratory director or designee. Use the Download PDF button above for the printable, director-signable report.
              </CardContent>
            </Card>
          </div>
        ) : null}
        {sensitivityResults && <div className="mt-4"><LabRulesCard study={study} results={sensitivityResults} /></div>}
        {findingPanel}
        {deviationPanel}
        {labId && isLoggedIn && <StudyNotes labId={labId} studyId={study.id} readOnly={isReadOnly} />}
      </div>
    );
  }

  const instrumentNames: string[] = JSON.parse(study.instruments);
  // Shared with the server's export-all job (client/src/lib/studyResults.ts), so the exported PDF matches this page.
  const results: StudyResults = computeStudyResults(study);

  const verifReturnId = new URLSearchParams(search).get("verificationId");

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8">
      {verifReturnId && (
        <div className="mb-4 flex items-center justify-between p-3 rounded-lg bg-primary/10 border border-primary/20">
          <span className="text-sm text-primary font-medium" data-testid="verification-link-status">{verifLinkFailed ? "This study could not be linked to your Instrument Verification Package" : "Study linked to your Instrument Verification Package"}</span>
          <button
            onClick={() => navigate(labRoute("/dashboard/verifications"))}
            className="text-sm text-primary underline font-semibold"
          >
            Back to Verification Package
          </button>
        </div>
      )}
      <StudyHeader study={study} results={results} />

      {/* 2026-06-09 (Michael L feedback): Manage data points affordance
          for Method Comparison studies. Other study types follow in
          a separate PR; this is the EP09 outlier use case that drove
          the feedback. */}
      {/* Per-point exclusion is only offered for flat-array study types the
          server accepts. reportable_range stores object-shaped {levels:[]}
          data, so the exclusion endpoint rejects it; don't show a button that
          no-ops there. (cal_ver, method_comparison/correlation, precision.) */}
      {(study.studyType === "method_comparison" || study.studyType === "correlation" ||
        study.studyType === "cal_ver" || study.studyType === "cal_ver_correlation" || study.studyType === "precision") && (
        <div className="mt-3 flex items-center gap-3 flex-wrap" data-testid="point-exclusion-panel">
          <Button hidden={isReadOnly}
            variant="outline"
            size="sm"
            onClick={() => setExclusionOpen(true)}
            data-testid="open-point-exclusion-dialog"
            disabled={(study as any).lifecycle_state === "finalized"}
          >
            Manage data points
          </Button>
          {(study as any).lifecycle_state === "finalized" && (
            <span className="text-xs text-amber-700 dark:text-amber-300">Study finalized; use amendment workflow to change.</span>
          )}
          {(study as any).lifecycle_state !== "finalized" && (
            <span className="text-xs text-muted-foreground">
              {study.studyType === "precision"
                ? "Exclude an entire level (e.g. retest mismatch) from the SD math. Level stays on record with reason."
                : "Exclude an outlier or restore a previously excluded point. The math re-runs immediately."}
            </span>
          )}
        </div>
      )}
      <StudyPointExclusionDialog
        open={exclusionOpen}
        onOpenChange={setExclusionOpen}
        study={{
          id: study.id,
          testName: study.testName,
          studyType: study.studyType,
          lifecycle_state: (study as any).lifecycle_state,
          dataPoints: (() => {
            try {
              const dp = typeof study.dataPoints === "string" ? JSON.parse(study.dataPoints) : (study.dataPoints || []);
              return Array.isArray(dp) ? dp : [];
            } catch { return []; }
          })(),
          instruments: (() => {
            try {
              const inst = typeof study.instruments === "string" ? JSON.parse(study.instruments) : (study.instruments || []);
              return Array.isArray(inst) ? inst : [];
            } catch { return []; }
          })(),
        }}
        onUpdated={() => refreshSavedStudy(queryClient, id)}
      />

      {/* 2026-06-09 (Michael L feedback): Set AMR affordance for
          range-relevant study types. Linearity / Reportable Range get
          the full coverage block on the PDF; Method Comparison and
          Reference Interval get a compact one-line summary. AMR fields
          are optional and additive; leaving them blank turns the
          analysis off entirely. */}
      {(study.studyType === "cal_ver" || study.studyType === "reportable_range" ||
        study.studyType === "method_comparison" || study.studyType === "correlation" ||
        study.studyType === "ref_interval") && (
        <div className="mt-3 flex items-center gap-3 flex-wrap" data-testid="amr-panel">
          <Button hidden={isReadOnly}
            variant="outline"
            size="sm"
            onClick={() => setAmrOpen(true)}
            data-testid="open-amr-dialog"
            disabled={(study as any).lifecycle_state === "finalized"}
          >
            {((study as any).amrLow != null && (study as any).amrHigh != null) ? "Edit AMR" : "Set AMR"}
          </Button>
          {((study as any).amrLow != null && (study as any).amrHigh != null) ? (
            <span className="text-xs text-muted-foreground" data-testid="amr-summary">
              AMR claimed: <strong>{(study as any).amrLow} to {(study as any).amrHigh}{(study as any).amrUnits ? " " + (study as any).amrUnits : ""}</strong>. Coverage block on PDF.
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">
              Optional. Add the claimed AMR to surface an edge-coverage block (how close lowest/highest tested points get to each edge).
            </span>
          )}
        </div>
      )}
      <StudyAmrDialog
        open={amrOpen}
        onOpenChange={setAmrOpen}
        study={{
          id: study.id,
          testName: study.testName,
          studyType: study.studyType,
          lifecycle_state: (study as any).lifecycle_state,
          amrLow: (study as any).amrLow,
          amrHigh: (study as any).amrHigh,
          amrUnits: (study as any).amrUnits,
          resultUnits: (study as any).resultUnits,
        }}
        onUpdated={() => refreshSavedStudy(queryClient, id)}
      />

      {/* 2026-06-09 (overnight session 5/11): Sign + Lock + Amend.
          Draft studies show Sign + Lock. Signed-off studies show
          Amend (creates a linked draft). */}
      <div className="mt-3 flex items-center gap-3 flex-wrap" data-testid="lifecycle-panel">
        {(study as any).archived_at ? (
          // Archived studies are off the active dashboard. Only Restore is
          // offered here; restore first, then act on the study if needed.
          <>
            <Button hidden={isReadOnly} variant="outline" size="sm" onClick={() => setArchiveOpen(true)} data-testid="open-unarchive-button">
              <ArchiveRestore size={13} className="mr-1" />Restore from archive
            </Button>
            <span className="text-xs text-amber-700 dark:text-amber-400">
              <strong>Archived</strong>{(study as any).archive_reason ? `: ${(study as any).archive_reason}` : ""}.
            </span>
          </>
        ) : (study as any).lifecycle_state !== "finalized" ? (
          <>
            {/* Edit: an unsigned study can be reopened for edits from here, so the
                user is not forced back to the dashboard to find the edit control
                (the results page previously had no path to editing). Signed-off
                studies show Amend instead; archived show Restore. */}
            <Button hidden={isReadOnly} variant="default" size="sm" className="bg-primary hover:bg-primary/90 text-primary-foreground" onClick={() => navigate(labRoute(`/study/${study.id}/edit`))} data-testid="edit-study-button">
              <Pencil size={13} className="mr-1" />Edit
            </Button>
            <Button hidden={isReadOnly && !studySignAs?.canSign} variant="outline" size="sm" onClick={() => setFinalizeOpen(true)} data-testid="open-finalize-dialog">
              Sign and lock
            </Button>
            <span className="text-xs text-muted-foreground">
              Sign off this study with your signature. Edits after this require an amendment.
            </span>
            <Button hidden={isReadOnly} variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setArchiveOpen(true)} data-testid="open-archive-button" data-fn="delete">
              <Archive size={13} className="mr-1" />Archive
            </Button>
          </>
        ) : (
          <>
            <Button hidden={isReadOnly}
              variant="outline" size="sm" disabled={amendBusy} data-testid="open-amend-button"
              onClick={async () => {
                if (!confirm("Create a new draft amending this signed-off study? The original stays locked in the audit trail.")) return;
                setAmendBusy(true);
                try {
                  const r = await fetch(`${API_BASE}/api/studies/${study.id}/amend`, {
                    method: "POST",
                    headers: { ...authHeaders(), "Content-Type": "application/json" },
                    body: "{}",
                  });
                  if (!r.ok) {
                    const e = await r.json().catch(() => ({}));
                    throw new Error(e.error || `HTTP ${r.status}`);
                  }
                  const newStudy = await r.json();
                  window.location.href = labRoute(`/study/${newStudy.id}/results`);
                } catch (e: any) {
                  alert("Could not amend: " + e.message);
                } finally { setAmendBusy(false); }
              }}
            >
              Amend this study
            </Button>
            <span className="text-xs text-emerald-700 dark:text-emerald-400" data-testid="study-signed-off">
              <strong>Signed Off</strong> by {(study as any).finalized_signature} on {(study as any).finalized_at ? labLocaleDate((study as any).finalized_at) : ""}.
              {/* M5 (2026-12-23): a FAIL signed Accepted shows its reason with the sign-off. */}
              {acceptReasonLine(study as any) ? <span className="block text-foreground mt-0.5" data-testid="study-accept-reason">{acceptReasonLine(study as any)}</span> : null}
            </span>
            <Button hidden={isReadOnly} variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setArchiveOpen(true)} data-testid="open-archive-button" data-fn="delete">
              <Archive size={13} className="mr-1" />Archive
            </Button>
          </>
        )}
      </div>
      {findingPanel}
      <StudyFinalizeDialog
        open={finalizeOpen}
        onOpenChange={setFinalizeOpen}
        studyId={study.id}
        onFinalized={() => refreshSavedStudy(queryClient, id)}
        acceptNeedsReason={acceptReasonNeed(study)}
      />
      <StudyArchiveDialog
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
        studyId={study.id}
        mode={(study as any).archived_at ? "unarchive" : "archive"}
        onDone={() => refreshSavedStudy(queryClient, id)}
      />

      {/* 2026-06-09 (overnight session 8/11, Q1 Censoring Level 2):
          censoring policy selector for studies whose data points
          may include below-detection (<X) or above-limit (>Y)
          results. Mostly relevant on Method Comparison, Linearity,
          Ref Interval, Precision. */}
      {(study.studyType === "method_comparison" || study.studyType === "correlation" ||
        study.studyType === "cal_ver" || study.studyType === "cal_ver_correlation" || study.studyType === "precision" ||
        study.studyType === "reportable_range" || study.studyType === "ref_interval") && (
        <div className="mt-3 flex items-center gap-3 flex-wrap" data-testid="censoring-policy-panel">
          <Button hidden={isReadOnly}
            variant="outline" size="sm"
            onClick={() => setCensoringOpen(true)}
            data-testid="open-censoring-policy"
            disabled={(study as any).lifecycle_state === "finalized"}
          >
            Censoring policy
          </Button>
          <span className="text-xs text-muted-foreground">
            How censored (&lt;X / &gt;Y) results are handled in stat math.
            Current: <strong>{(study as any).censoringPolicy === "substitute_lld_half" ? "Substitute LLD/2"
              : (study as any).censoringPolicy === "substitute_lld" ? "Substitute LLD"
              : "Exclude (default)"}</strong>.
          </span>
        </div>
      )}
      <StudyCensoringPolicyDialog
        open={censoringOpen}
        onOpenChange={setCensoringOpen}
        studyId={study.id}
        currentPolicy={(study as any).censoringPolicy}
        onUpdated={() => refreshSavedStudy(queryClient, id)}
      />

      {isCalVer(results) && <CalVerReport study={study} results={results} />}
      {isCalVerCorrelation(results) && (
        <div data-testid="cal-ver-correlation-report">
          <h2 className="text-base font-semibold mt-2 mb-2">Accuracy: each analyzer against the assigned values</h2>
          <CalVerReport study={study} results={results.calVer} />
          {results.correlation && (
            <>
              <h2 className="text-base font-semibold mt-6 mb-2">Correlation: each analyzer against {results.primary}</h2>
              <MethodCompReport study={study} results={results.correlation} />
            </>
          )}
        </div>
      )}
      {isMethodComp(results) && ((results as any).notEvaluable ? (
        <div className="mt-6 rounded-lg border border-amber-500/30 bg-amber-500/5 p-4 text-sm" data-testid="panel-not-evaluable">
          <div className="font-semibold text-amber-700 dark:text-amber-400 mb-1">This study cannot be evaluated</div>
          <p className="text-muted-foreground">{(results as any).summary}</p>
          <p className="text-muted-foreground mt-2">Listed analyzers: {(results as any).notEvaluable.listed.join(", ")}. Analyzers in the data: {(results as any).notEvaluable.inData.join(", ")}.</p>
        </div>
      ) : <MethodCompReport study={study} results={results} />)}
      {isQualitative(results) && <QualitativeReport study={study} results={results} />}
      {isSemiQuant(results) && <SemiQuantReport study={study} results={results} />}
      {isPrecision(results) && <PrecisionReport study={study} results={results} />}
      {isLotToLot(results) && <LotToLotReport study={study} results={results} />}
      {isPTCoag(results) && <PTCoagReport study={study} results={results} />}
      {isQCRange(results) && <QCRangeReport study={study} results={results} />}
      {isMultiAnalyteCoag(results) && <MultiAnalyteCoagReport study={study} results={results} />}
      {isRefInterval(results) && <RefIntervalReport study={study} results={results} />}
      {(results as any).type === "carryover" && <CarryoverReport study={study} results={results as any} />}
      {(results as any).type === "accuracy_bias" && <AccuracyBiasReport study={study} results={results as any} />}
      {(results as any).type === "linearity" && <LinearityReport study={study} results={results as any} />}
      {(results as any).type === "reportable_range" && <ReportableRangeReport study={study} results={results as any} />}

      {/* Related Tools for PT/Coag studies */}
      {(study.studyType === "pt_coag" || study.studyType === "multi_analyte_coag" || study.studyType === "qc_range") && (
        <Card className="mt-6">
          <CardHeader className="pb-3"><CardTitle className="text-base">Related Tools</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap gap-3">
            <Button asChild variant="outline" size="sm"><Link href={labRoute("/veritacheck/cumsum")}>Run CUMSUM Tracker →</Link></Button>
            <Button asChild variant="outline" size="sm"><Link href="/veritacheck">Establish QC Ranges →</Link></Button>
            <Button asChild variant="outline" size="sm"><Link href="/veritacheck">Run Multi-Analyte Comparison →</Link></Button>
          </CardContent>
        </Card>
      )}

      <EvalBox results={results} study={study} />
      {/* B26: the laboratory's own acceptance rules the study was saved with, met or not met with the value. */}
      <LabRulesCard study={study} results={results} />
      <UserSpecs study={study} instrumentNames={instrumentNames} />
      {deviationPanel}
      {labId && isLoggedIn && <StudyNotes labId={labId} studyId={study.id} readOnly={isReadOnly} />}

      <div className="mt-6 flex gap-3 justify-end">
        <Button asChild variant="outline">
          <Link href={labRoute("/study/new")}>Run Another Study</Link>
        </Button>
        <BottomPDFButton study={study} results={results} />
      </div>
    </div>
  );
}
