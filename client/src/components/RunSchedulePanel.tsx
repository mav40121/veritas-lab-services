// client/src/components/RunSchedulePanel.tsx
//
// B14f part 1: the run schedule on the VeritaCheck study form. It starts at the counts the product already recommends for the
// chosen study type (client/src/lib/runSchedule.ts says where each comes from); the laboratory changes days and runs, and levels
// and counts, and the schedule recalculates and warns when a count falls below the recommendation (amber) or below what Run
// Study accepts (red). "Print schedule (PDF)" asks the server to build the same schedule from the same inputs
// (GET /api/labs/:labId/veritacheck/run-schedule/pdf, server/runSchedulePdf.ts). Nothing is saved with the study.
import { useEffect, useMemo, useState } from "react";
import { CalendarDays, Download, Loader2, RotateCcw, ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { DecimalInput } from "@/components/ui/decimal-input";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import {
  buildRunSchedule, recommendedInput, scheduleKeyFor, scheduleQuery,
  type ScheduleField, type ScheduleInput, type ScheduleKey,
} from "@/lib/runSchedule";

interface Props {
  studyType: string;
  precisionMode?: string;
  precisionLevels?: number;
  assayType?: string;
  sensMode?: string;
  testName?: string;
  labId?: number | null;
}

const WARN_CLASS: Record<string, string> = {
  run_study: "border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200",
  recommended: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/30 dark:text-amber-200",
  note: "border-border bg-muted/50 text-muted-foreground",
};

export function RunSchedulePanel({ studyType, precisionMode, precisionLevels, assayType, sensMode, testName, labId }: Props) {
  const key = scheduleKeyFor(studyType, { precisionMode, assayType, sensMode });
  const startFor = (k: ScheduleKey): ScheduleInput => {
    const rec = recommendedInput(k);
    // Precision: start at the levels the form has chosen, so the schedule matches the form (a single level then reads amber).
    return k.startsWith("precision") && precisionLevels ? { ...rec, levels: precisionLevels } : rec;
  };
  const [input, setInput] = useState<ScheduleInput | null>(key ? startFor(key) : null);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // A different study type, mode or assay starts again from its own recommendation.
  useEffect(() => { setInput(key ? startFor(key) : null); setErr(null); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (key?.startsWith("precision") && precisionLevels) setInput((i) => (i ? { ...i, levels: precisionLevels } : i)); }, [precisionLevels, key]);

  const schedule = useMemo(() => (key && input ? buildRunSchedule(key, input) : null), [key, input]);
  if (!key || !schedule) return null;

  const set = (field: ScheduleField) => (n: number) => setInput((i) => ({ ...(i as ScheduleInput), [field]: n }));
  const atRecommended = JSON.stringify(schedule.input) === JSON.stringify(buildRunSchedule(key, recommendedInput(key)).input);

  const print = async () => {
    if (!labId) return;
    setBusy(true); setErr(null);
    try {
      const r = await fetch(`${API_BASE}/api/labs/${labId}/veritacheck/run-schedule/pdf?${scheduleQuery(key, schedule.input, testName)}`, { headers: authHeaders() });
      if (!r.ok) {
        let msg = `The schedule couldn't be printed (${r.status}).`;
        try { msg = (await r.json())?.error || msg; } catch { /* not JSON */ }
        throw new Error(msg);
      }
      const name = /filename="([^"]+)"/.exec(r.headers.get("Content-Disposition") || "")?.[1] || "VeritaCheck_Run_Schedule.pdf";
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (e: any) { setErr(e?.message || "The schedule couldn't be printed."); } finally { setBusy(false); }
  };

  return (
    <Card data-testid="run-schedule-panel">
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2"><CalendarDays size={16} className="text-primary" />Run schedule</CardTitle>
        <p className="text-xs text-muted-foreground leading-relaxed">
          {schedule.title}. Built from the counts VeritaCheck{"®"} already recommends for this study. Change the days and runs to fit the bench; the schedule recalculates and says when a count falls below a recommendation.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
          {schedule.fields.map((f) => {
            const flagged = schedule.warnings.find((w) => w.field === f.field && w.severity !== "note");
            const needs = f.runStudy != null && f.runStudy > f.min ? `; Run Study needs ${f.runStudy}` : "";
            return (
              <div key={f.field + (f.computed ? "-computed" : "")} className="space-y-1 min-w-0">
                <Label className="text-xs">{f.label}</Label>
                {f.computed ? (
                  <p className="h-8 flex items-center text-sm font-semibold tabular-nums" data-testid="schedule-per-level">{f.value}</p>
                ) : (
                  <DecimalInput integer min={f.min} max={f.max} value={f.value} fallback={f.start}
                    onChangeNumber={set(f.field)} className={`h-8 text-sm ${flagged ? (flagged.severity === "run_study" ? "border-red-400 dark:border-red-700" : "border-amber-400 dark:border-amber-600") : ""}`}
                    aria-label={f.label} data-testid={`schedule-${f.field}`} />
                )}
                <p className="text-[11px] text-muted-foreground leading-snug">
                  {f.computed ? (f.label === "Runs per level" ? "Days x runs a day. " : "Days x runs a day x replicates a run. ") : ""}
                  {f.recommended != null ? `Recommended ${f.recommended}` : `No number given; starts at ${f.start}`}{needs}{!f.computed && f.max < 100 ? `; up to ${f.max}` : ""}
                </p>
              </div>
            );
          })}
        </div>

        <p className="text-sm font-medium" data-testid="schedule-summary">{schedule.summary}</p>

        {schedule.warnings.length > 0 && (
          <ul className="space-y-1.5" data-testid="schedule-warnings">
            {schedule.warnings.map((w, i) => (
              <li key={i} className={`rounded-md border px-2.5 py-1.5 text-xs leading-relaxed ${WARN_CLASS[w.severity]}`} data-testid={`schedule-warning-${w.severity}`}>{w.text}</li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" className="h-8 text-xs gap-1" onClick={() => setShown((s) => !s)} disabled={schedule.tooLarge} data-testid="schedule-toggle">
            {shown ? <ChevronUp size={13} /> : <ChevronDown size={13} />}{shown ? "Hide the day-by-day schedule" : "Show the day-by-day schedule"}
          </Button>
          {labId ? (
            <Button type="button" variant="outline" size="sm" className="h-8 text-xs gap-1" onClick={print} disabled={busy || schedule.tooLarge} data-testid="schedule-print" data-fn="export">
              {busy ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}{busy ? "Building the PDF..." : "Print schedule (PDF)"}
            </Button>
          ) : null}
          {!atRecommended && (
            <Button type="button" variant="ghost" size="sm" className="h-8 text-xs gap-1" onClick={() => setInput(startFor(key))} data-testid="schedule-reset">
              <RotateCcw size={13} />Back to the recommended
            </Button>
          )}
        </div>
        {err && <p className="text-xs text-destructive" data-testid="schedule-print-error">{err}</p>}

        {shown && !schedule.tooLarge && (
          <div className="overflow-x-auto rounded-md border border-border max-h-[420px] overflow-y-auto">
            <table className="w-full text-xs" data-testid="schedule-table">
              <thead className="bg-muted/60 sticky top-0">
                <tr>
                  <th className="text-left font-semibold px-2.5 py-1.5">Day</th>
                  <th className="text-left font-semibold px-2.5 py-1.5">Run</th>
                  <th className="text-left font-semibold px-2.5 py-1.5">{schedule.design === "spread_samples" ? "Samples" : "Level"}</th>
                  <th className="text-right font-semibold px-2.5 py-1.5 whitespace-nowrap">{schedule.design === "spread_samples" ? "How many" : "Replicates"}</th>
                </tr>
              </thead>
              <tbody>
                {schedule.rows.map((r, i) => (
                  <tr key={i} className={`border-t border-border ${r.day % 2 === 0 ? "bg-muted/30" : ""}`}>
                    <td className="px-2.5 py-1">{r.day}</td>
                    <td className="px-2.5 py-1">{r.run}</td>
                    <td className="px-2.5 py-1">{r.item}</td>
                    <td className="px-2.5 py-1 text-right tabular-nums">{r.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="text-[11px] text-muted-foreground leading-relaxed space-y-1">
          {schedule.notes.map((n, i) => <p key={i}>{n}</p>)}
          {schedule.sources.length > 0 && (
            <p>Where the counts come from: {schedule.sources.map((s) => `${s.where}: "${s.text}"`).join("; ")}. Run Study's minimums are the study form's own.</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
