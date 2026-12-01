// client/src/components/StudyImportDialog.tsx
//
// "Import from CSV or Excel" on the VeritaCheck® entry form, for every study type (B14c, 2026-12-01; the reading, checks and
// form-building are client/src/lib/studyImport.ts). Upload (with the type's CSV and Excel templates), choose the columns (the
// laboratory's last choice for this kind comes back on its own), then a preview: rows read, rows left out with the row number
// and the reason, the form's minimum against what the file gives, and any patient-information warning. Nothing is saved
// here; Import fills the form and the person runs or saves the study as they would after typing.

import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Upload, XCircle } from "lucide-react";
import { authHeaders } from "@/lib/auth";
import { downloadCsv } from "@/lib/csvExport";
import { countOf } from "@/lib/studyMinimums";
import { STUDY_IMPORT_KIND_LABEL, type FileImportClaim, type StudyImportKind } from "@shared/studyFileImport";
import {
  csvSheet, importClaim, importKindsFor, importSpec, isLegacyKind, legacyCsvSheet, legacyWorkbookSheet, mappingProblems, previewCells, previewHeaders,
  previewImport, startingMapping, templateCsv, templateFileName, templateWorkbook, workbookSheet,
  type CurrentForms, type ImportContext, type ImportedForms, type ImportMapping, type ImportPreview, type ImportSheet,
} from "@/lib/studyImport";

type Step = "upload" | "mapping" | "preview";
const NONE = "__none__";
const ERROR_BOX = "bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 rounded p-3";
const WARN_BOX = "bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded p-3";

// The questions the older imports have always asked, in their order.
const LEGACY_QUESTIONS: Record<string, Array<[string, string]>> = {
  method_comparison: [["primary", "Which column contains the Primary instrument result?"], ["comparison", "Which column contains the Comparison instrument result?"], ["sampleId", "Which column contains the Sample ID? (optional)"]],
  cal_ver: [["assigned", "Which column contains the Assigned/Expected value?"], ["measured", "Which column contains the Measured/Instrument result?"], ["levelLabel", "Which column contains the Level label? (optional)"]],
};

export function StudyImportDialog({ open, onClose, labId, ctx, current, hasDataFor, onImport }: {
  open: boolean;
  onClose: () => void;
  labId: number | null;
  ctx: ImportContext;
  current: () => CurrentForms;
  hasDataFor: (kind: StudyImportKind) => boolean;   // the form already holds entries this import would replace
  onImport: (result: ImportedForms, claim: FileImportClaim, preview: ImportPreview) => void;
}) {
  const kinds = useMemo(() => importKindsFor(ctx), [ctx.studyType, ctx.assayType, ctx.precisionMode]); // eslint-disable-line react-hooks/exhaustive-deps
  const [kind, setKind] = useState<StudyImportKind | null>(kinds[0] ?? null);
  const [step, setStep] = useState<Step>("upload");
  const [sheet, setSheet] = useState<ImportSheet | null>(null);
  const [fileName, setFileName] = useState("");
  const [mapping, setMapping] = useState<ImportMapping>({});
  const [fromRemembered, setFromRemembered] = useState(0);
  const [errors, setErrors] = useState<string[]>([]);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [remembered, setRemembered] = useState<Record<string, { mapping: ImportMapping }>>({});
  const fileRef = useRef<HTMLInputElement>(null);
  const spec = useMemo(() => (kind ? importSpec(kind, ctx) : null), [kind, ctx]);
  const legacy = !!kind && isLegacyKind(kind);

  const reset = () => {
    setStep("upload"); setSheet(null); setFileName(""); setMapping({}); setFromRemembered(0); setErrors([]); setPreview(null); setConfirmReplace(false);
    if (fileRef.current) fileRef.current.value = "";
  };
  useEffect(() => {
    if (!open) return;
    reset();
    setKind(kinds[0] ?? null);
    if (!labId) return;
    let live = true;
    fetch(`/api/labs/${labId}/veritacheck/import-mappings`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null)).then((d) => { if (live && d?.mappings) setRemembered(d.mappings); }).catch(() => {});
    return () => { live = false; };
  }, [open, labId, kinds]); // eslint-disable-line react-hooks/exhaustive-deps

  const takeSheet = (s: ImportSheet | { error: string }, name: string) => {
    if ("error" in s) { setErrors([s.error]); return; }
    if (!spec) return;
    const start = startingMapping(spec, s.headers, remembered[spec.kind]?.mapping);
    setSheet(s); setFileName(name); setMapping(start.mapping); setFromRemembered(start.fromRemembered); setErrors([]); setStep("mapping");
  };
  const readFile = (file: File) => {
    const ext = file.name.split(".").pop()?.toLowerCase();
    const reader = new FileReader();
    if (ext === "xlsx" || ext === "xls") {
      reader.onload = async (e) => {
        try {
          const { default: ExcelJS } = await import("exceljs");
          const workbook = new ExcelJS.Workbook();
          await workbook.xlsx.load(e.target?.result as ArrayBuffer);
          takeSheet(legacy ? legacyWorkbookSheet(workbook) : workbookSheet(workbook), file.name);
        } catch {
          setErrors(["Could not read this Excel file. If it has a .xls extension, please re-save it as .xlsx in Excel and try again."]);
        }
      };
      reader.readAsArrayBuffer(file);
    } else {
      reader.onload = (e) => { const text = String(e.target?.result ?? ""); takeSheet(legacy ? legacyCsvSheet(text) : csvSheet(text), file.name); };
      reader.readAsText(file);
    }
  };
  const acceptFile = (file: File | undefined) => {
    if (file && /\.(csv|tsv|txt|xlsx|xls)$/i.test(file.name)) readFile(file);
    else if (file) setErrors(["Please upload a .csv or Excel (.xlsx, .xls) file."]);
  };

  const downloadTemplate = async (ext: "csv" | "xlsx") => {
    if (!spec) return;
    if (ext === "csv") { downloadCsv(templateCsv(spec), templateFileName(spec, "csv")); return; }
    const { default: ExcelJS } = await import("exceljs");
    const buf = await templateWorkbook(ExcelJS, spec);
    const url = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const a = document.createElement("a");
    a.href = url; a.download = templateFileName(spec, "xlsx"); document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  };

  const toPreview = () => {
    if (!spec || !sheet) return;
    const problems = mappingProblems(spec, sheet.headers, mapping);
    if (problems.length) { setErrors(problems); return; }
    setErrors([]);
    setPreview(previewImport(spec, ctx, sheet, mapping, current(), fileName));
    setStep("preview");
  };
  const doImport = () => {
    if (!spec || !preview) return;
    onImport(preview.result, importClaim(preview, fileName), preview);
    if (labId) {
      const keep = Object.fromEntries(Object.entries(mapping).filter(([k, v]) => v && spec.fields.some((f) => f.key === k)));
      fetch(`/api/labs/${labId}/veritacheck/import-mappings/${spec.kind}`, { method: "PUT", headers: { "Content-Type": "application/json", ...authHeaders() }, body: JSON.stringify({ mapping: keep }) }).catch(() => {});
    }
    onClose();
  };

  const headerOptions = (sheet?.headers ?? []).map((h, i) => ({ h, i })).filter(({ h }) => h !== "");
  const questions: Array<{ key: string; question: string; required: boolean }> = !spec ? [] : legacy
    ? LEGACY_QUESTIONS[spec.kind].map(([key, question]) => ({ key, question, required: !question.endsWith("(optional)") }))
    : spec.fields.map((f) => ({ key: f.key, question: `Which column holds ${f.label}?${f.required ? "" : " (optional)"}`, required: f.required }));
  const hasData = !!kind && hasDataFor(kind);
  const leftOutRows = preview ? new Set(preview.rejected.map((r) => r.row)).size : 0;
  const blockingReasons = preview?.blocking ? preview.rejected.filter((r) => !r.reason.startsWith("No values")) : [];

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { onClose(); reset(); } }}>
      <DialogContent className="max-w-xl max-h-[85vh] overflow-y-auto" data-testid="study-import-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><FileSpreadsheet size={18} />Import from CSV or Excel</DialogTitle>
          <DialogDescription>
            {step === "upload" && (legacy ? "Upload a CSV or Excel file exported from your LIS to populate the data entry grid." : `Upload a CSV or Excel file to fill this ${spec ? spec.title.toLowerCase() : "study"} form.`)}
            {step === "mapping" && "Map your file columns to the study fields below."}
            {step === "preview" && "Review the mapped data before importing. Nothing is saved until you run or save the study."}
          </DialogDescription>
        </DialogHeader>

        {!spec && <p className="text-sm text-muted-foreground">File import isn't offered for this study type.</p>}

        {spec && step === "upload" && (
          <div className="space-y-4 min-w-0">
            {kinds.length > 1 && (
              <div className="space-y-1.5">
                <Label className="text-sm">Which part of the study does the file hold?</Label>
                <div className="flex flex-wrap gap-2">
                  {kinds.map((k) => (
                    <Button key={k} type="button" size="sm" variant={k === kind ? "default" : "outline"} onClick={() => { setKind(k); setErrors([]); }} data-testid={`import-kind-${k}`}>
                      {STUDY_IMPORT_KIND_LABEL[k].replace(/^PT\/INR /, "")}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            <div
              className="border-2 border-dashed border-border rounded-lg p-8 text-center cursor-pointer hover:border-primary/50 hover:bg-primary/5 transition-colors"
              onClick={() => fileRef.current?.click()}
              onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
              onDrop={(e) => { e.preventDefault(); e.stopPropagation(); acceptFile(e.dataTransfer.files[0]); }}
            >
              <Upload size={32} className="mx-auto mb-3 text-muted-foreground" />
              <p className="text-sm font-medium mb-1">Upload CSV or Excel file</p>
              <p className="text-xs text-muted-foreground">Accepts .csv, .xlsx, and .xls files</p>
            </div>
            <input ref={fileRef} type="file" accept=".csv,.tsv,.txt,.xlsx,.xls" className="hidden" onChange={(e) => acceptFile(e.target.files?.[0])} data-testid="study-import-file" />
            <div className="bg-muted/50 rounded p-3 text-xs text-muted-foreground space-y-2">
              <p>{spec.fills}</p>
              <p>First row should be column headers. Numbers only in result columns: a point for decimals, no thousands commas, no units in the cell.</p>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">Template for {spec.title}:</span>
                <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => downloadTemplate("csv")} data-testid="import-template-csv"><Download size={12} className="mr-1" />CSV</Button>
                <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => downloadTemplate("xlsx")} data-testid="import-template-xlsx"><Download size={12} className="mr-1" />Excel</Button>
              </div>
            </div>
            {errors.length > 0 && <div className={ERROR_BOX}>{errors.map((err, i) => <p key={i} className="text-xs text-red-600 dark:text-red-400">{err}</p>)}</div>}
          </div>
        )}

        {spec && step === "mapping" && sheet && (
          <div className="space-y-4 min-w-0">
            <div className="bg-muted/50 rounded p-3 text-xs text-muted-foreground space-y-1">
              <p>Detected {sheet.headers.length} columns and {sheet.rows.length} data rows in {fileName}.</p>
              {fromRemembered > 0 && <p data-testid="import-remembered">Columns your laboratory chose last time for this import are filled in. Change any that don't fit this file.</p>}
            </div>
            <div className="space-y-3">
              {questions.map((q) => (
                <div key={q.key} className="space-y-1.5">
                  <Label className="text-sm">{q.question}</Label>
                  <Select value={mapping[q.key] || (q.required ? "" : NONE)} onValueChange={(v) => setMapping((prev) => ({ ...prev, [q.key]: v === NONE ? "" : v }))}>
                    <SelectTrigger data-testid={`import-map-${q.key}`}><SelectValue placeholder={q.required ? "Select column..." : "None"} /></SelectTrigger>
                    <SelectContent>
                      {!q.required && <SelectItem value={NONE}>None</SelectItem>}
                      {headerOptions.map(({ h, i }) => <SelectItem key={i} value={h}>{h}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              ))}
            </div>
            {errors.length > 0 && <div className={ERROR_BOX}>{errors.map((err, i) => <p key={i} className="text-xs text-red-600 dark:text-red-400">{err}</p>)}</div>}
            <DialogFooter>
              <Button variant="outline" size="sm" onClick={() => { setStep("upload"); setErrors([]); }}>Back</Button>
              <Button size="sm" onClick={toPreview} data-testid="import-next-preview">Next: Preview</Button>
            </DialogFooter>
          </div>
        )}

        {spec && step === "preview" && preview && (
          <div className="space-y-4 min-w-0" data-testid="import-preview">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge variant="outline" data-testid="import-rows-read">{preview.rowsRead} rows read</Badge>
              <Badge variant="outline" data-testid="import-rows-used">{preview.used.length} to import</Badge>
              {leftOutRows > 0 && <Badge variant="outline" className="text-amber-700 dark:text-amber-400" data-testid="import-rows-left-out">{leftOutRows} left out</Badge>}
            </div>
            <p className={`text-xs ${preview.have >= preview.need ? "text-muted-foreground" : "text-amber-700 dark:text-amber-400"}`} data-testid="import-minimum">
              This file gives {countOf(preview.have, preview.unit)}; the form needs at least {countOf(preview.need, preview.unit)} before Run Study.
            </p>
            {preview.exampleRows.length > 0 && (
              <p className="text-xs text-muted-foreground">Row {preview.exampleRows.join(", ")}: the template's example row, left out.</p>
            )}
            {preview.used.length > 0 && (
              <div className="overflow-x-auto border rounded">
                <table className="w-full text-sm">
                  <thead><tr className="border-b bg-muted/30">
                    <th className="text-left py-2 px-3 text-xs font-medium text-muted-foreground">Row</th>
                    {previewHeaders(spec, mapping).map((h, i) => (h ? <th key={i} className="text-left py-2 px-3 text-xs font-medium text-muted-foreground whitespace-nowrap">{h}</th> : null))}
                  </tr></thead>
                  <tbody>
                    {preview.used.slice(0, 5).map((row) => {
                      const heads = previewHeaders(spec, mapping);
                      return (
                        <tr key={row.row} className="border-b border-border/50">
                          <td className="py-1.5 px-3 text-xs text-muted-foreground">{row.row}</td>
                          {previewCells(spec, row).map((c, i) => (heads[i] ? <td key={i} className="py-1.5 px-3 text-sm font-mono">{c || "-"}</td> : null))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {preview.used.length > 5 && <p className="text-xs text-muted-foreground text-center">Showing first 5 of {preview.used.length} rows</p>}
            {preview.rejected.length > 0 && !preview.blocking && (
              <div className={WARN_BOX} data-testid="import-left-out">
                <p className="text-xs font-medium text-amber-700 dark:text-amber-400 mb-1">Rows left out (they are not imported)</p>
                <div className="max-h-40 overflow-y-auto space-y-0.5">
                  {preview.rejected.slice(0, 200).map((r, i) => <p key={i} className="text-xs text-amber-700 dark:text-amber-400">Row {r.row}: {r.reason.replace(/^Row \d+: /, "")}</p>)}
                  {preview.rejected.length > 200 && <p className="text-xs text-amber-700 dark:text-amber-400">and {preview.rejected.length - 200} more</p>}
                </div>
              </div>
            )}
            {preview.warnings.length > 0 && (
              <div className={WARN_BOX} data-testid="import-warnings">
                <div className="flex items-center gap-1.5 mb-1"><AlertTriangle size={13} className="text-amber-600" /><span className="text-xs font-medium text-amber-700 dark:text-amber-400">Warnings</span></div>
                {preview.warnings.map((w, i) => <p key={i} className="text-xs text-amber-600 dark:text-amber-400">{w}</p>)}
              </div>
            )}
            {blockingReasons.length > 0 && (
              <div className={ERROR_BOX}>
                <div className="flex items-center gap-1.5 mb-1"><XCircle size={13} className="text-red-600" /><span className="text-xs font-medium text-red-700 dark:text-red-400">Errors - fix before importing</span></div>
                {blockingReasons.slice(0, 10).map((r, i) => <p key={i} className="text-xs text-red-600 dark:text-red-400">Row {r.row}: {r.reason}</p>)}
              </div>
            )}
            {hasData && !confirmReplace && (
              <div className={`${WARN_BOX} flex items-start gap-2`}>
                <AlertTriangle size={14} className="text-amber-600 mt-0.5 shrink-0" />
                <div>
                  <p className="text-xs font-medium text-amber-700 dark:text-amber-400">{legacy ? "This will replace your current data entry." : `This will replace what you entered there. ${spec.fills}`}</p>
                  <Button variant="outline" size="sm" className="mt-2 h-7 text-xs" onClick={() => setConfirmReplace(true)} data-testid="import-confirm-replace">I understand, continue</Button>
                </div>
              </div>
            )}
            <DialogFooter>
              <Button variant="outline" size="sm" onClick={() => { setStep("mapping"); setErrors([]); }}>Back</Button>
              <Button size="sm" disabled={preview.blocking || preview.used.length === 0 || (hasData && !confirmReplace)} onClick={doImport} data-testid="import-confirm">
                <CheckCircle2 size={14} className="mr-1.5" />Import {preview.used.length} rows
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
