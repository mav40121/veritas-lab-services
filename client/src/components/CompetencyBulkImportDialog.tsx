// CompetencyBulkImportDialog
//
// Michael 2026-11-04 (Q164 = 1): the main tab now loads past dates per person and method, with a template that comes filled in
// (server/competencyMethodHistory.ts). The older program template below stays for non-technical programs.
//
// Wave I PR I4 (2026-06-06). Bulk import historical competency
// assessments from an xlsx. File picker -> server-side preview ->
// commit. Mirrors PR #571's staff bulk-import UX so the lab director
// only has to learn one upload workflow across the two modules.
//
// On commit, each row creates a locked competency_assessment with
// completion_date = assessment_date. Per-element items are NOT
// populated; the surveyor PDF renders "No data recorded" cleanly for
// historical paper-record migrations.
//
// Michael Q12 = 1 (2026-10-27): the import also fills each person's VeritaStaff
// competency schedule from what it loads, so staff moved over from another system
// with passed competencies count as cleared for patient testing instead of reading as
// new hires. The preview shows what will happen to each person before anything is saved.

import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useLabRoute } from "@/hooks/useLabRoute";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Download, Upload, FileSpreadsheet, CheckCircle2, AlertTriangle, XCircle } from "lucide-react";
import { API_BASE, responseErrorText } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useToast } from "@/hooks/use-toast";
import { useQuery, useQueryClient } from "@tanstack/react-query";

type RowIssue = { field?: string; severity: "error" | "warning"; message: string };
type ValidatedRow = {
  rowNumber: number;
  status: "ok" | "warning" | "error";
  parsed: { employeeName: string; programName: string; assessmentType: string; assessmentDate: string; status: string; evaluatorName: string };
  issues: RowIssue[];
  willCreateCompEmployee: boolean;
};
type ScheduleSummary = {
  cleared: number;
  leftNewHire: number;
  alreadyCleared: number;
  noPassedCompetency: number;
  people: Array<{ staffEmployeeId: number; name: string; outcome: string }>;
};
type PreviewResponse = {
  rows: ValidatedRow[];
  summary: { total: number; ok: number; warning: number; error: number };
  schedules?: ScheduleSummary;
  fatal?: string;
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  labId: number;
}

export function CompetencyBulkImportDialog({ open, onOpenChange, labId }: Props) {
  const [mode, setMode] = useState<"methods" | "programs">("methods");
  const tab = (on: boolean) => `px-3 py-2 text-sm font-medium -mb-px border-b-2 transition-colors ${on ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[85vh] overflow-y-auto overflow-x-hidden [&>*]:min-w-0">
        <DialogHeader>
          <DialogTitle>Bulk Import Past Competencies</DialogTitle>
        </DialogHeader>
        <div className="flex flex-wrap gap-1 border-b border-border">
          <button type="button" className={tab(mode === "methods")} onClick={() => setMode("methods")} data-testid="bulk-import-tab-methods">Tests and instruments</button>
          <button type="button" className={tab(mode === "programs")} onClick={() => setMode("programs")} data-testid="bulk-import-tab-programs">Non-technical programs</button>
        </div>
        {mode === "methods"
          ? <MethodHistoryImport labId={labId} onDone={() => onOpenChange(false)} />
          : <ProgramRecordsImport labId={labId} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

// Past competency dates per person and method (Michael 2026-11-04, Q164 = 1). The template comes filled in with each person and their
// methods; the lab types the last date and the evaluator, and that sets the due dates. No programs needed.
type MethodRow = {
  rowNumber: number; status: "ok" | "warning" | "error" | "skip"; issues: string[]; person: string; method: string; type: string; date: string | null; evaluator: string;
  sets?: { label: string; targetDate: string | null; overdue: boolean } | null;
};
type MethodPreview = { rows?: MethodRow[]; summary?: { total: number; ok: number; warning: number; error: number; skip: number; blank: number }; schedules?: ScheduleSummary; fatal?: string; error?: string };
const mdy = (d: string | null | undefined) => (d ? `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}` : "");

function MethodHistoryImport({ labId, onDone }: { labId: number; onDone: () => void }) {
  const { toast } = useToast();
  const labRoute = useLabRoute();
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<MethodPreview | null>(null);
  const [busy, setBusy] = useState<"preview" | "commit" | null>(null);
  const base = `${API_BASE}/api/labs/${labId}/competency/method-history`;
  const { data: summary } = useQuery<{ people: number; methods: number; peopleListed: number; peopleWithoutMethods: string[] }>({
    queryKey: [base, "summary"],
    staleTime: 0,
    queryFn: async () => { const r = await fetch(`${base}/summary`, { headers: authHeaders() }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); },
  });

  async function downloadTemplate() {
    try {
      const r = await fetch(`${base}/template.xlsx`, { headers: authHeaders() });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = "VeritaComp_Past_Competency_Dates.xlsx";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err: any) {
      toast({ title: "Template download failed", description: err.message, variant: "destructive" });
    }
  }

  async function send(path: "preview" | "commit") {
    if (!file) return null;
    const form = new FormData();
    form.append("file", file);
    const r = await fetch(path === "preview" ? `${base}/preview` : `${base}/commit`, { method: "POST", headers: authHeaders(), body: form });
    return { ok: r.ok, status: r.status, json: await r.json().catch(() => ({})) };
  }

  async function doPreview() {
    setBusy("preview");
    setPreview(null);
    try {
      const out = await send("preview");
      if (out) setPreview(out.json);
    } catch (err: any) {
      toast({ title: "Preview failed", description: err.message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  }

  async function doCommit() {
    setBusy("commit");
    try {
      const out = await send("commit");
      if (!out?.ok) {
        toast({ title: "Nothing was saved", description: out?.json?.message || out?.json?.fatal || out?.json?.error || `HTTP ${out?.status}`, variant: "destructive" });
        return;
      }
      toast({ title: "Dates loaded", description: `${plural(out.json.imported, "date", "dates")} loaded${out.json.skipped ? `, ${out.json.skipped} already on file or signed` : ""}.` });
      await queryClient.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).includes("/competency/") });
      onDone();
    } catch (err: any) {
      toast({ title: "Nothing was saved", description: err.message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  }

  const rows = preview?.rows || [];
  const toLoad = (preview?.summary?.ok ?? 0) + (preview?.summary?.warning ?? 0);
  return (
    <div className="space-y-4" data-testid="method-history-import">
      <div className="border border-border rounded-md p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm">
            <strong>Step 1.</strong> Download your template. It already lists {summary ? <span data-testid="method-history-counts">{plural(summary.peopleListed, "person", "people")} and {plural(summary.methods, "method", "methods")}</span> : "each person and their methods"}.
          </div>
          <Button variant="outline" size="sm" onClick={downloadTemplate} data-testid="method-history-template"><Download size={14} className="mr-1.5" /> Template</Button>
        </div>
        {!!summary?.peopleWithoutMethods?.length && (
          <div className="text-xs text-amber-700 dark:text-amber-400 mt-2" data-testid="method-history-no-methods">
            {plural(summary.peopleWithoutMethods.length, "testing person has", "testing people have")} no instruments assigned, so they aren't on the template. <a href={labRoute("/veritastaff-app?tab=instruments")} className="underline">Assign them on the Instruments tab</a>, then download it.
          </div>
        )}
      </div>
      <div className="border border-border rounded-md p-3">
        <div className="text-sm mb-2"><strong>Step 2.</strong> Type the date of each person's last competency and who evaluated it. Check Type: it says Annual, except for people hired in the last year, who need Initial, 6-month or Annual picked. Leave a row blank if you have no record. Then upload it. Nothing is saved until you confirm.</div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex-1 min-w-[12rem] flex items-center gap-2 border border-dashed border-border rounded-md px-3 py-2 cursor-pointer hover:border-primary/50" data-fn="import">
            <FileSpreadsheet size={16} className="text-muted-foreground" />
            <input type="file" accept=".xlsx" className="hidden" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setPreview(null); }} data-testid="method-history-file" />
            <span className="text-sm truncate">{file ? file.name : "Click to pick your filled-in template"}</span>
          </label>
          <Button onClick={doPreview} disabled={!file || busy !== null} data-testid="method-history-preview"><Upload size={14} className="mr-1.5" />{busy === "preview" ? "Checking..." : "Preview"}</Button>
        </div>
      </div>
      {(preview?.fatal || preview?.error) && <div className="border border-red-500/30 bg-red-500/10 rounded-md p-3 text-sm text-red-700 dark:text-red-400" data-testid="method-history-fatal">{preview.fatal || preview.error}</div>}
      {preview?.summary && (
        <div className="border border-border rounded-md p-3" data-testid="method-history-review">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div className="text-sm"><strong>Step 3.</strong> Check what each date will set.{preview.summary.blank > 0 ? ` ${plural(preview.summary.blank, "row was", "rows were")} left blank.` : ""}</div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge className="text-[10px] border bg-emerald-500/10 text-emerald-700 border-emerald-500/30">{preview.summary.ok} OK</Badge>
              {preview.summary.warning > 0 && <Badge className="text-[10px] border bg-amber-500/10 text-amber-700 border-amber-500/30">{preview.summary.warning} to check</Badge>}
              {preview.summary.skip > 0 && <Badge className="text-[10px] border bg-muted text-muted-foreground border-border">{preview.summary.skip} not loaded</Badge>}
              {preview.summary.error > 0 && <Badge className="text-[10px] border bg-red-500/10 text-red-700 border-red-500/30">{preview.summary.error} to fix</Badge>}
            </div>
          </div>
          {rows.length === 0 && <div className="text-sm text-muted-foreground py-4 text-center">No dates in this file yet.</div>}
          {rows.length > 0 && (
            <div className="overflow-x-auto max-h-[40vh]">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-background">
                  <tr className="border-b border-border text-muted-foreground text-left">
                    <th className="py-1 pr-2 font-medium">Status</th><th className="py-1 pr-2 font-medium">Person</th><th className="py-1 pr-2 font-medium">Method</th><th className="py-1 pr-2 font-medium">Type</th><th className="py-1 pr-2 font-medium">Date</th><th className="py-1 pr-2 font-medium">Evaluator</th><th className="py-1 pr-2 font-medium">This sets</th><th className="py-1 pr-2 font-medium">Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const Icon = row.status === "ok" ? CheckCircle2 : row.status === "error" ? XCircle : AlertTriangle;
                    const color = row.status === "ok" ? "text-emerald-600" : row.status === "error" ? "text-red-600" : row.status === "warning" ? "text-amber-600" : "text-muted-foreground";
                    return (
                      <tr key={row.rowNumber} className="border-b border-border/40" data-testid={`method-history-row-${row.rowNumber}`}>
                        <td className="py-1 pr-2"><Icon size={12} className={color} /></td>
                        <td className="py-1 pr-2">{row.person || `Row ${row.rowNumber}`}</td>
                        <td className="py-1 pr-2">{row.method}</td>
                        <td className="py-1 pr-2">{row.type}</td>
                        <td className="py-1 pr-2 whitespace-nowrap">{mdy(row.date)}</td>
                        <td className="py-1 pr-2">{row.evaluator}</td>
                        <td className={`py-1 pr-2 whitespace-nowrap ${row.sets?.overdue ? "text-red-600 font-medium" : ""}`}>{row.sets?.targetDate ? `${row.sets.label} ${row.sets.overdue ? "overdue, was due" : "due"} ${mdy(row.sets.targetDate)}` : ""}</td>
                        <td className="py-1 pr-2 text-[11px] text-muted-foreground">{row.issues.join(" ")}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {preview.schedules && preview.schedules.cleared > 0 && (
            <div className="mt-3 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs" data-testid="method-history-clearance">
              {plural(preview.schedules.cleared, "person", "people")} will also count as cleared for patient testing in VeritaStaff{"™"}.
            </div>
          )}
          <div className="flex justify-end gap-2 mt-3">
            <Button variant="outline" onClick={() => { setFile(null); setPreview(null); }}>Discard</Button>
            <Button onClick={doCommit} disabled={busy !== null || preview.summary.error > 0 || toLoad === 0} data-testid="method-history-commit">{busy === "commit" ? "Saving..." : `Load ${plural(toLoad, "date", "dates")}`}</Button>
          </div>
        </div>
      )}
    </div>
  );
}

// The older program template, kept for non-technical programs: orientation and checklists whose records sit in a named program.
function ProgramRecordsImport({ labId, onDone }: { labId: number; onDone: () => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [committing, setCommitting] = useState(false);

  function reset() {
    setFile(null);
    setPreview(null);
  }

  async function downloadTemplate() {
    try {
      const r = await fetch(`${API_BASE}/api/labs/${labId}/competency/assessments/bulk-template`, { headers: authHeaders() });
      if (!r.ok) throw new Error(await responseErrorText(r));
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "VeritaComp_Bulk_Import_Template.xlsx";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err: any) {
      toast({ title: "Template download failed", description: err.message, variant: "destructive" });
    }
  }

  async function doPreview() {
    if (!file) return;
    setPreviewing(true);
    setPreview(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const r = await fetch(`${API_BASE}/api/labs/${labId}/competency/assessments/bulk-preview`, {
        method: "POST",
        headers: authHeaders(),
        body: form,
      });
      const json: PreviewResponse = await r.json();
      if (!r.ok) {
        toast({ title: "Preview failed", description: json.fatal || (json as any).error || `HTTP ${r.status}`, variant: "destructive" });
        setPreview(json);
      } else {
        setPreview(json);
      }
    } catch (err: any) {
      toast({ title: "Preview failed", description: err.message, variant: "destructive" });
    } finally {
      setPreviewing(false);
    }
  }

  async function doCommit() {
    if (!file || !preview) return;
    if (preview.summary.error > 0) {
      toast({ title: "Fix errors first", description: `${preview.summary.error} row(s) have errors. Fix them in the xlsx and re-upload.`, variant: "destructive" });
      return;
    }
    setCommitting(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const r = await fetch(`${API_BASE}/api/labs/${labId}/competency/assessments/bulk-commit`, {
        method: "POST",
        headers: authHeaders(),
        body: form,
      });
      const json = await r.json();
      if (!r.ok) {
        toast({ title: "Import failed", description: json.message || json.error || `HTTP ${r.status}`, variant: "destructive" });
      } else {
        toast({
          title: "Bulk import complete",
          description: `${json.imported} assessment(s) imported${json.createdCompEmployees > 0 ? `; ${json.createdCompEmployees} new competency_employees stub(s) created` : ""}${json.schedules?.cleared > 0 ? `. ${plural(json.schedules.cleared, "person now counts", "people now count")} as cleared for patient testing from these records` : ""}.`,
        });
        await queryClient.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).includes("/competency/") });
        reset();
        onDone();
      }
    } catch (err: any) {
      toast({ title: "Import failed", description: err.message, variant: "destructive" });
    } finally {
      setCommitting(false);
    }
  }

  return (
        <div className="space-y-4" data-testid="program-records-import">
          <p className="text-sm text-muted-foreground">For past records in a non-technical program, such as orientation or a checklist. The program has to exist in VeritaComp first. For tests and instruments, use the first tab: it needs no programs.</p>
          {/* Step 1: download the template */}
          <div className="border border-border rounded-md p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm">
                <strong>Step 1.</strong> Download the template, fill in one row per historical assessment, and save as xlsx.
              </div>
              <Button variant="outline" size="sm" onClick={downloadTemplate}>
                <Download size={14} className="mr-1.5" /> Template
              </Button>
            </div>
          </div>

          {/* Step 2: upload */}
          <div className="border border-border rounded-md p-3">
            <div className="text-sm mb-2"><strong>Step 2.</strong> Upload the filled-in xlsx. Server validates without writing.</div>
            <div className="flex items-center gap-2">
              <label className="flex-1 flex items-center gap-2 border border-dashed border-border rounded-md px-3 py-2 cursor-pointer hover:border-primary/50" data-fn="import">
                <FileSpreadsheet size={16} className="text-muted-foreground" />
                <input
                  type="file"
                  accept=".xlsx"
                  className="hidden"
                  onChange={(e) => { setFile(e.target.files?.[0] ?? null); setPreview(null); }}
                />
                <span className="text-sm truncate">{file ? file.name : "Click to pick a .xlsx file"}</span>
              </label>
              <Button onClick={doPreview} disabled={!file || previewing}>
                <Upload size={14} className="mr-1.5" />
                {previewing ? "Validating..." : "Preview"}
              </Button>
            </div>
          </div>

          {/* Step 3: review */}
          {preview && !preview.fatal && (
            <div className="border border-border rounded-md p-3">
              <div className="flex items-center justify-between mb-2">
                <div className="text-sm">
                  <strong>Step 3.</strong> Review the preview. Commit imports all OK and Warning rows; errors block commit.
                </div>
                <div className="flex items-center gap-2">
                  <Badge className="text-[10px] border bg-emerald-500/10 text-emerald-700 border-emerald-500/30">{preview.summary.ok} OK</Badge>
                  <Badge className="text-[10px] border bg-amber-500/10 text-amber-700 border-amber-500/30">{preview.summary.warning} warning</Badge>
                  <Badge className="text-[10px] border bg-red-500/10 text-red-700 border-red-500/30">{preview.summary.error} error</Badge>
                </div>
              </div>
              {preview.rows.length === 0 && (
                <div className="text-sm text-muted-foreground py-4 text-center">No data rows in the file.</div>
              )}
              {preview.rows.length > 0 && (
                <div className="overflow-x-auto max-h-[40vh]">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-background">
                      <tr className="border-b border-border text-muted-foreground">
                        <th className="text-left py-1 pr-2 font-medium">#</th>
                        <th className="text-left py-1 pr-2 font-medium">Status</th>
                        <th className="text-left py-1 pr-2 font-medium">Employee</th>
                        <th className="text-left py-1 pr-2 font-medium">Program</th>
                        <th className="text-left py-1 pr-2 font-medium">Type</th>
                        <th className="text-left py-1 pr-2 font-medium">Date</th>
                        <th className="text-left py-1 pr-2 font-medium">Result</th>
                        <th className="text-left py-1 pr-2 font-medium">Issues</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.rows.map((row) => {
                        const Icon = row.status === "ok" ? CheckCircle2 : row.status === "warning" ? AlertTriangle : XCircle;
                        const iconColor = row.status === "ok" ? "text-emerald-600" : row.status === "warning" ? "text-amber-600" : "text-red-600";
                        return (
                          <tr key={row.rowNumber} className="border-b border-border/40">
                            <td className="py-1 pr-2 font-mono">{row.rowNumber}</td>
                            <td className="py-1 pr-2"><Icon size={12} className={iconColor} /></td>
                            <td className="py-1 pr-2">
                              {row.parsed.employeeName}
                              {row.willCreateCompEmployee && (
                                <Badge className="ml-1 text-[9px] border bg-blue-500/10 text-blue-700 border-blue-500/30">stub on import</Badge>
                              )}
                            </td>
                            <td className="py-1 pr-2 truncate max-w-[160px]">{row.parsed.programName}</td>
                            <td className="py-1 pr-2">{row.parsed.assessmentType}</td>
                            <td className="py-1 pr-2 font-mono">{row.parsed.assessmentDate}</td>
                            <td className="py-1 pr-2">{row.parsed.status}</td>
                            <td className="py-1 pr-2 text-[10px] text-muted-foreground">
                              {row.issues.length === 0 ? "" : row.issues.map((i) => i.message).join("; ")}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {preview.schedules && preview.schedules.people.length > 0 && (
                <div className="mt-3 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs space-y-1" data-testid="bulk-import-clearance">
                  <div className="font-medium">Patient-testing clearance in VeritaStaff</div>
                  {preview.schedules.cleared > 0 && (
                    <div>{plural(preview.schedules.cleared, "person", "people")} will count as cleared for patient testing from these records. Their competency schedule runs from the most recent one.</div>
                  )}
                  {preview.schedules.alreadyCleared > 0 && (
                    <div>{plural(preview.schedules.alreadyCleared, "person already has", "people already have")} competency dates in VeritaStaff. Those dates are kept.</div>
                  )}
                  {preview.schedules.leftNewHire > 0 && (
                    <div>{plural(preview.schedules.leftNewHire, "person is", "people are")} marked New hire in VeritaStaff and will be left as is.</div>
                  )}
                  {preview.schedules.noPassedCompetency > 0 && (
                    <div className="text-amber-700 dark:text-amber-400">{plural(preview.schedules.noPassedCompetency, "person has", "people have")} no passed competency in this file (orientation only, or not passed), so they stay not cleared until an initial competency is recorded.</div>
                  )}
                </div>
              )}
            </div>
          )}

          {preview?.fatal && (
            <div className="border border-red-500/30 bg-red-500/10 rounded-md p-3 text-sm text-red-700">
              <strong>Cannot parse file:</strong> {preview.fatal}
            </div>
          )}

          {/* Step 4: commit */}
          {preview && !preview.fatal && preview.rows.length > 0 && (
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => { reset(); }}>Discard</Button>
              <Button
                onClick={doCommit}
                disabled={committing || preview.summary.error > 0}
                className="bg-primary hover:bg-primary/90"
              >
                {committing ? "Importing..." : `Import ${preview.summary.ok + preview.summary.warning} row(s)`}
              </Button>
            </div>
          )}
        </div>
  );
}
