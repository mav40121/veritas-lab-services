// client/src/pages/VeritaCheckAssayReportPage.tsx
//
// B14f part 2: one report for one assay. Choose an analyte, tick any of its studies across the laboratory's instruments, and download
// one PDF: a summary table (study type, test, instrument, date, result, signed or not) and then each chosen study's own report.
// Server: server/veritacheckAssayReport.ts (/api/labs/:labId/veritacheck/assay-report/*), which reaches a study only where its own
// PDF does and prints nothing for a study of another laboratory. Drafts and archived studies have no result to report and aren't
// listed; a study that can't be evaluated is listed with its reason and can't be ticked.
import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useLabRoute } from "@/hooks/useLabRoute";
import { useSEO } from "@/hooks/useSEO";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ChevronLeft, Download, FileStack, Loader2 } from "lucide-react";

interface AnalyteRow { analyte: string; studies: number; instruments: number }
interface StudyLine {
  id: number; testName: string; studyType: string; typeName: string; instrument: string; analyzers: string[]; date: string;
  result: "PASS" | "FAIL" | null; notEvaluable: string | null; signed: boolean; signedDay: string | null;
}

const usDay = (d: string) => (/^\d{4}-\d{2}-\d{2}/.test(d) ? `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}` : d);
const resultClass = (r: StudyLine["result"]) => (r === "PASS" ? "text-green-700 dark:text-green-400 font-semibold" : r === "FAIL" ? "text-[#A12C7B] dark:text-pink-300 font-semibold" : "text-muted-foreground");

export default function VeritaCheckAssayReportPage() {
  useSEO({ title: "Assay Report | VeritaCheck", description: "One report for one assay across the laboratory's VeritaCheck studies." });
  const labId = useActiveLabId();
  const labRoute = useLabRoute();
  const [analyte, setAnalyte] = useState("");
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const base = labId ? `/api/labs/${labId}/veritacheck/assay-report` : null;
  const analytesQ = useQuery<{ analytes: AnalyteRow[]; max: number }>({ queryKey: [`${base}/analytes`], enabled: !!base, refetchOnMount: "always" });
  const studiesUrl = base && analyte ? `${base}/studies?analyte=${encodeURIComponent(analyte)}` : null;
  const studiesQ = useQuery<{ analyte: string; studies: StudyLine[]; max: number }>({ queryKey: [studiesUrl], enabled: !!studiesUrl, refetchOnMount: "always" });
  const studies = studiesQ.data?.studies ?? [];
  const choosable = useMemo(() => studies.filter((s) => !s.notEvaluable), [studies]);
  const max = studiesQ.data?.max ?? analytesQ.data?.max ?? 50;

  // A newly picked analyte starts with every study that can be reported ticked.
  useEffect(() => { setChosen(new Set(choosable.slice(0, max).map((s) => s.id))); setErr(null); }, [studiesQ.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (id: number, on: boolean) => setChosen((c) => { const n = new Set(c); if (on) n.add(id); else n.delete(id); return n; });
  const picked = studies.filter((s) => chosen.has(s.id));
  const instruments = new Set(picked.flatMap((s) => s.analyzers.map((a) => a.toLowerCase()))).size;

  const download = async () => {
    if (!base || !picked.length) return;
    setBusy(true); setErr(null);
    try {
      const ids = picked.map((s) => s.id).join(",");
      const r = await fetch(`${API_BASE}${base}/pdf?analyte=${encodeURIComponent(analyte)}&studyIds=${ids}`, { headers: authHeaders() });
      if (!r.ok) {
        let msg = `The assay report couldn't be built (${r.status}).`;
        try { msg = (await r.json())?.error || msg; } catch { /* not JSON */ }
        throw new Error(msg);
      }
      const name = /filename="([^"]+)"/.exec(r.headers.get("Content-Disposition") || "")?.[1] || "VeritaCheck_Assay_Report.pdf";
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (e: any) { setErr(e?.message || "The assay report couldn't be built."); } finally { setBusy(false); }
  };

  return (
    <div className="container-default py-8 max-w-5xl">
      <Link href={labRoute("/dashboard")} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-primary mb-3"><ChevronLeft size={14} />My Studies</Link>
      <div className="flex items-center gap-2 mb-1"><FileStack size={20} className="text-primary" /><h1 className="font-serif text-2xl sm:text-3xl font-bold">Assay report</h1></div>
      <p className="text-sm text-muted-foreground mb-6 max-w-3xl">
        One PDF for one analyte: a summary of the studies you choose, across the laboratory's instruments, and then each study's own report as VeritaCheck{"®"} prints it. Each report keeps its own result and review block; the summary adds no signature.
      </p>

      {!labId ? (
        <Card><CardContent className="p-5 text-sm text-muted-foreground">Open a laboratory to build an assay report.</CardContent></Card>
      ) : (
        <Card>
          <CardContent className="p-4 sm:p-5 space-y-5">
            <div className="space-y-1.5 max-w-md">
              <Label htmlFor="assay-analyte">Analyte</Label>
              {analytesQ.isLoading ? <p className="text-sm text-muted-foreground">Loading...</p> : (analytesQ.data?.analytes.length ?? 0) === 0 ? (
                <p className="text-sm text-muted-foreground" data-testid="assay-no-analytes">No studies with a result yet. A draft or archived study isn't listed.</p>
              ) : (
                <Select value={analyte} onValueChange={setAnalyte}>
                  <SelectTrigger id="assay-analyte" data-testid="assay-analyte"><SelectValue placeholder="Choose an analyte" /></SelectTrigger>
                  <SelectContent>
                    {analytesQ.data!.analytes.map((a) => (
                      <SelectItem key={a.analyte} value={a.analyte}>{a.analyte} ({a.studies} {a.studies === 1 ? "study" : "studies"}, {a.instruments} {a.instruments === 1 ? "instrument" : "instruments"})</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            {analyte && (
              studiesQ.isLoading ? <p className="text-sm text-muted-foreground">Loading studies...</p> : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2 justify-between">
                    <p className="text-sm" data-testid="assay-chosen-count">{picked.length} of {studies.length} {studies.length === 1 ? "study" : "studies"} chosen{picked.length ? `, ${instruments} ${instruments === 1 ? "instrument" : "instruments"}` : ""}</p>
                    <div className="flex gap-2">
                      <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={() => setChosen(new Set(choosable.slice(0, max).map((s) => s.id)))}>Choose all</Button>
                      <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={() => setChosen(new Set())}>Clear</Button>
                    </div>
                  </div>

                  {/* Wide screens: a table. Phones: one card per study. */}
                  <div className="hidden md:block overflow-x-auto rounded-md border border-border">
                    <table className="w-full text-sm" data-testid="assay-studies-table">
                      <thead className="bg-muted/60">
                        <tr>
                          <th className="w-10 px-3 py-2"></th>
                          <th className="text-left font-semibold px-3 py-2">Study type</th>
                          <th className="text-left font-semibold px-3 py-2">Test</th>
                          <th className="text-left font-semibold px-3 py-2">Instrument</th>
                          <th className="text-left font-semibold px-3 py-2">Date</th>
                          <th className="text-left font-semibold px-3 py-2">Result</th>
                          <th className="text-left font-semibold px-3 py-2">Signed</th>
                        </tr>
                      </thead>
                      <tbody>
                        {studies.map((s) => (
                          <tr key={s.id} className="border-t border-border align-top" data-testid={`assay-study-${s.id}`}>
                            <td className="px-3 py-2"><Checkbox checked={chosen.has(s.id)} disabled={!!s.notEvaluable} onCheckedChange={(v) => toggle(s.id, v === true)} aria-label={`Include ${s.typeName} on ${s.instrument}`} data-testid={`assay-pick-${s.id}`} /></td>
                            <td className="px-3 py-2">{s.typeName}{s.notEvaluable && <div className="text-xs text-muted-foreground mt-0.5">{s.notEvaluable}</div>}</td>
                            <td className="px-3 py-2">{s.testName}</td>
                            <td className="px-3 py-2">{s.instrument}</td>
                            <td className="px-3 py-2 whitespace-nowrap">{usDay(s.date)}</td>
                            <td className={`px-3 py-2 ${resultClass(s.result)}`}>{s.result ?? "Not evaluable"}</td>
                            <td className="px-3 py-2 whitespace-nowrap">{s.signed ? `Signed${s.signedDay ? ` ${s.signedDay}` : ""}` : "Not signed"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="md:hidden space-y-2" data-testid="assay-studies-cards">
                    {studies.map((s) => (
                      <label key={s.id} className="flex gap-3 rounded-md border border-border p-3 text-sm">
                        <Checkbox checked={chosen.has(s.id)} disabled={!!s.notEvaluable} onCheckedChange={(v) => toggle(s.id, v === true)} aria-label={`Include ${s.typeName} on ${s.instrument}`} className="mt-0.5" />
                        <span className="min-w-0 space-y-0.5">
                          <span className="block font-medium">{s.typeName}</span>
                          <span className="block text-muted-foreground break-words">{s.testName} on {s.instrument}, {usDay(s.date)}</span>
                          <span className="block"><span className={resultClass(s.result)}>{s.result ?? "Not evaluable"}</span> <span className="text-muted-foreground">| {s.signed ? `Signed${s.signedDay ? ` ${s.signedDay}` : ""}` : "Not signed"}</span></span>
                          {s.notEvaluable && <span className="block text-xs text-muted-foreground">{s.notEvaluable}</span>}
                        </span>
                      </label>
                    ))}
                  </div>

                  {picked.length > max && <p className="text-xs text-destructive">Choose {max} or fewer studies for one report.</p>}
                  <div className="flex flex-col items-start gap-1.5">
                    <Button onClick={download} disabled={busy || !picked.length || picked.length > max} className="bg-primary hover:bg-primary/90 text-primary-foreground" data-testid="assay-download" data-fn="export">
                      {busy ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Download className="h-4 w-4 mr-2" />}{busy ? "Building the report..." : "Download assay report (PDF)"}
                    </Button>
                    {err && <p className="text-xs text-destructive" data-testid="assay-download-error">{err}</p>}
                  </div>
                </div>
              )
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
