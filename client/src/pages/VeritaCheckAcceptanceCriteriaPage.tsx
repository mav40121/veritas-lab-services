// client/src/pages/VeritaCheckAcceptanceCriteriaPage.tsx
//
// B14a: the laboratory's acceptance criteria for VeritaCheck studies, by analyte. Each analyte starts as the CLIA limit the study
// form already carries, marked "CLIA default", until the laboratory changes it. The lab's owner or an admin edits the list and
// locks it; everyone else reads it. Every change keeps the earlier value in the history below. Rules and wording:
// shared/labAcceptanceCriteria.ts; server: server/labAcceptanceCriteria.ts (/api/labs/:labId/veritacheck/acceptance-criteria).
import { useMemo, useState } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { apiRequest, apiErrorMessage, queryClient } from "@/lib/queryClient";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useLabRoute } from "@/hooks/useLabRoute";
import { useSEO } from "@/hooks/useSEO";
import { useToast } from "@/hooks/use-toast";
import { labDayOf, labStampLabel } from "@/lib/labDate";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ChevronLeft, Lock, Unlock, Pencil, Plus, Search } from "lucide-react";
import { LabAcceptanceRulesSection } from "@/components/LabAcceptanceRulesSection";
import {
  biasText, fieldsToInput, pctText, precisionText, teaText, num, semiQuantText, SEMIQUANT_DEFAULT_PCT,
  type CriterionInput, type LabCriterionFields, type TeaCriterion,
} from "@shared/labAcceptanceCriteria";

// B33: every analyte has a semi-quantitative limit: the laboratory's, or the study's own default (preloaded).
function SemiQuantCell({ r }: { r: { stored: LabCriterionFields | null } }) {
  const v = r.stored?.semiQuantWithinOnePct ?? null;
  return (
    <span data-testid="criteria-semiquant">
      {semiQuantText(v ?? SEMIQUANT_DEFAULT_PCT)}
      {v == null && <span className="block text-[11px] text-muted-foreground">VeritaCheck{"®"} default</span>}
    </span>
  );
}

interface RowView {
  analyte: string; preset_label: string | null; cfr: string; clia_tea: TeaCriterion | null; stored: LabCriterionFields | null;
  tea: TeaCriterion | null; tea_text: string; tea_is_clia_default: boolean; status: "laboratory" | "clia_default" | "no_clia_limit"; added_by_lab: boolean;
}
interface HistoryView { id: number; at: string; action: string; analyte: string | null; who: string | null; before: string | null; after: string | null }
interface Settings { locked: boolean; locked_at: string | null; locked_by: string | null; can_edit: boolean; rows: RowView[]; history: HistoryView[] }

const chip = "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap";
const chipClia = `${chip} border-border bg-muted text-muted-foreground`;
const chipLab = `${chip} border-teal-300 bg-teal-50 text-teal-800 dark:border-teal-800 dark:bg-teal-950/50 dark:text-teal-200`;
const chipNone = `${chip} border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200`;

const ACTION_TEXT: Record<string, string> = {
  add: "Added", change: "Changed", reset: "Back to the CLIA default", remove: "Taken off the list", lock: "Locked the list", unlock: "Unlocked the list",
  // B26: acceptance rules on calculated statistics (components/LabAcceptanceRulesSection.tsx).
  rule_add: "Rule added", rule_change: "Rule changed", rule_remove: "Rule removed",
};

function StatusChip({ r }: { r: RowView }) {
  if (r.status === "laboratory") return <span className={chipLab} data-testid="chip-laboratory">Laboratory value</span>;
  if (r.status === "clia_default") return <span className={chipClia} data-testid="chip-clia-default">CLIA default</span>;
  return <span className={chipNone}>No CLIA limit</span>;
}

const resetLabel = (r: RowView) => (r.clia_tea ? "Back to the CLIA default" : r.added_by_lab ? "Take off the list" : "Clear the laboratory's values");
const numOrNull = (s: string): number | null => (s.trim() === "" ? null : Number(s));
const txt = (v: number | null | undefined) => (v == null ? "" : String(v));

export default function VeritaCheckAcceptanceCriteriaPage() {
  useSEO({ title: "Acceptance Criteria | VeritaCheck", description: "The laboratory's acceptance criteria for VeritaCheck studies, by analyte." });
  const labId = useActiveLabId();
  const labRoute = useLabRoute();
  const { toast } = useToast();
  const url = labId ? `/api/labs/${labId}/veritacheck/acceptance-criteria` : null;
  const { data, isLoading, error } = useQuery<Settings>({ queryKey: [url], enabled: !!url, refetchOnMount: "always" });
  const [q, setQ] = useState("");
  const [onlyLab, setOnlyLab] = useState(false);
  const [editing, setEditing] = useState<RowView | "new" | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const rows = useMemo(() => {
    const k = q.trim().toLowerCase();
    return (data?.rows ?? []).filter((r) => (!onlyLab || r.status === "laboratory") && (!k || r.analyte.toLowerCase().includes(k) || (r.stored?.source ?? "").toLowerCase().includes(k)));
  }, [data, q, onlyLab]);

  const refresh = (settings: Settings) => {
    queryClient.setQueryData([url], settings);
    // The study form asks for the laboratory's value; drop what it read before.
    queryClient.invalidateQueries({ predicate: (query) => String(query.queryKey[0] ?? "").includes("/acceptance-criteria/for-study") });
  };
  // The server's refusal, or null when it saved.
  const send = async (method: string, path: string, body: unknown): Promise<string | null> => {
    setBusy(true); setFormError(null);
    try {
      const res = await apiRequest(method, `${url}${path}`, body);
      const j = await res.json();
      refresh(j.settings);
      return null;
    } catch (e) {
      const msg = apiErrorMessage(e, "Could not save.");
      setFormError(msg);
      return msg;
    } finally { setBusy(false); }
  };

  const open = (r: RowView | "new") => {
    const input: CriterionInput = r === "new" ? {} : fieldsToInput(r.stored, r.clia_tea);
    setForm({
      analyte: r === "new" ? "" : r.analyte,
      teaPercent: txt(input.teaPercent), teaUnits: txt(input.teaUnits), teaUnit: input.teaUnit ?? "",
      precisionKind: input.precisionKind ?? "cv", precisionValue: txt(input.precisionValue), precisionUnit: input.precisionUnit ?? "",
      biasKind: input.biasUnits != null ? "units" : "percent", biasValue: txt(input.biasUnits ?? input.biasPercent), biasUnit: input.biasUnit ?? "",
      loqCvPct: txt(input.loqCvPct), agreementPct: txt(input.agreementPct), semiQuantWithinOnePct: txt(input.semiQuantWithinOnePct), source: input.source ?? "",
    });
    setFormError(null);
    setEditing(r);
  };
  const set = (k: string) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const save = async () => {
    const isNew = editing === "new";
    const body = {
      analyte: form.analyte, add: isNew,
      teaPercent: numOrNull(form.teaPercent), teaUnits: numOrNull(form.teaUnits), teaUnit: form.teaUnit,
      precisionKind: form.precisionKind, precisionValue: numOrNull(form.precisionValue), precisionUnit: form.precisionUnit,
      biasPercent: form.biasKind === "percent" ? numOrNull(form.biasValue) : null, biasUnits: form.biasKind === "units" ? numOrNull(form.biasValue) : null, biasUnit: form.biasUnit,
      loqCvPct: numOrNull(form.loqCvPct), agreementPct: numOrNull(form.agreementPct), semiQuantWithinOnePct: numOrNull(form.semiQuantWithinOnePct ?? ""), source: form.source,
    };
    if (!(await send("PUT", "", body))) { setEditing(null); toast({ title: isNew ? "Analyte added" : "Acceptance criteria saved" }); }
  };
  const reset = async (r: RowView) => {
    if (!(await send("POST", "/reset", { analyte: r.analyte }))) { setEditing(null); toast({ title: r.analyte, description: resetLabel(r) }); }
  };
  const toggleLock = async (locked: boolean) => {
    const refused = await send("POST", "/lock", { locked });
    if (refused) toast({ title: "Could not change the lock", description: refused, variant: "destructive" });
    else toast({ title: locked ? "Acceptance criteria locked" : "Acceptance criteria unlocked" });
  };

  if (!labId) {
    return <div className="max-w-2xl mx-auto px-4 py-16 text-center text-muted-foreground">Pick a lab in the NavBar switcher to see its acceptance criteria.</div>;
  }
  const canEdit = !!data?.can_edit;
  const current = editing && editing !== "new" ? editing : null;

  return (
    <div className="max-w-6xl mx-auto px-4 py-8" data-testid="acceptance-criteria-page">
      <div className="flex items-center gap-2 text-sm text-muted-foreground mb-2">
        <Link href={labRoute("/veritacheck")} className="hover:text-primary inline-flex items-center gap-1"><ChevronLeft size={14} />VeritaCheck{"®"}</Link>
      </div>
      <h1 className="font-serif text-2xl font-bold mb-1">Acceptance criteria</h1>
      <p className="text-sm text-muted-foreground mb-5 max-w-3xl leading-relaxed">
        Your laboratory's acceptance criteria for VeritaCheck{"®"} studies, by analyte. Each starts as the CLIA limit already in
        VeritaCheck{"®"}, marked CLIA default, until your laboratory changes it; a semi-quantitative comparison starts at the
        VeritaCheck{"®"} default of {SEMIQUANT_DEFAULT_PCT}% within ±1 grade. A new study starts from your laboratory's value.
        Studies already saved keep the criteria they were saved with. Only the lab's owner or an admin changes this list.
      </p>

      {isLoading && <div className="text-sm text-muted-foreground">Loading...</div>}
      {error && <div className="text-sm text-destructive">{apiErrorMessage(error, "Could not load the acceptance criteria.")}</div>}

      {data && (
        <>
          <Card className="mb-5" data-testid="criteria-lock-card">
            <CardContent className="p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3 min-w-0">
                {data.locked ? <Lock size={18} className="text-primary mt-0.5 shrink-0" /> : <Unlock size={18} className="text-muted-foreground mt-0.5 shrink-0" />}
                <div className="min-w-0">
                  <div className="font-semibold text-sm" data-testid="criteria-lock-state">{data.locked ? "Locked" : "Unlocked"}</div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {data.locked
                      ? "A new study takes the laboratory's value. Only the lab's owner or an admin can choose a different value for a study, and gives a reason that is printed on the study's PDF."
                      : "A new study starts from the laboratory's value, and anyone who edits studies can change it for that study."}
                    {data.locked_at ? ` ${data.locked ? "Locked" : "Unlocked"} ${labDayOf(data.locked_at)}${data.locked_by ? ` by ${data.locked_by}` : ""}.` : ""}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Label htmlFor="criteria-lock" className="text-sm">Lock</Label>
                <Switch id="criteria-lock" checked={data.locked} disabled={!canEdit || busy} onCheckedChange={(v) => toggleLock(!!v)} data-testid="criteria-lock-switch" />
              </div>
            </CardContent>
          </Card>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between mb-3">
            <div className="flex items-center gap-2 w-full sm:max-w-sm">
              <div className="relative flex-1">
                <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an analyte" className="pl-8 h-9" data-testid="criteria-search" />
              </div>
            </div>
            <div className="flex items-center gap-3 flex-wrap">
              <label className="flex items-center gap-2 text-sm text-muted-foreground">
                <Switch checked={onlyLab} onCheckedChange={(v) => setOnlyLab(!!v)} data-testid="criteria-only-lab" />Laboratory values only
              </label>
              {canEdit && <Button size="sm" onClick={() => open("new")} data-testid="criteria-add"><Plus size={14} className="mr-1" />Add an analyte</Button>}
            </div>
          </div>
          {!canEdit && <p className="text-xs text-muted-foreground mb-3">You can read this list. The lab's owner or an admin changes it.</p>}

          {/* Phone width: one card per analyte. */}
          <div className="grid gap-2 sm:hidden" data-testid="criteria-cards">
            {rows.map((r) => (
              <div key={r.analyte} className="rounded-md border border-border bg-card p-3 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold break-words">{r.analyte}</div>
                    <div className="mt-1"><StatusChip r={r} /></div>
                  </div>
                  {canEdit && <Button size="sm" variant="outline" className="h-7 px-2 shrink-0" onClick={() => open(r)} aria-label={`Edit ${r.analyte}`}><Pencil size={13} /></Button>}
                </div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1 mt-2 text-xs">
                  <dt className="text-muted-foreground">Total error</dt><dd className="break-words">{r.tea_text}</dd>
                  <dt className="text-muted-foreground">Precision</dt><dd>{precisionText(r.stored?.precision ?? null)}</dd>
                  <dt className="text-muted-foreground">Bias</dt><dd>{biasText(r.stored?.bias ?? null)}</dd>
                  <dt className="text-muted-foreground">LoQ</dt><dd>{r.stored?.loqCvPct == null ? "Not set" : `CV ${num(r.stored.loqCvPct)}%`}</dd>
                  <dt className="text-muted-foreground">Agreement</dt><dd>{pctText(r.stored?.agreementPct ?? null)}</dd>
                  <dt className="text-muted-foreground">Semi-quantitative</dt><dd><SemiQuantCell r={r} /></dd>
                  {r.stored?.source && (<><dt className="text-muted-foreground">Source</dt><dd className="break-words">{r.stored.source}</dd></>)}
                </dl>
              </div>
            ))}
          </div>

          <div className="hidden sm:block overflow-x-auto rounded-md border border-border" data-testid="criteria-table">
            <table className="w-full text-sm">
              <thead className="bg-muted/60">
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="py-2 px-3 font-medium">Analyte</th>
                  <th className="py-2 px-3 font-medium">Allowable total error</th>
                  <th className="py-2 px-3 font-medium">Precision</th>
                  <th className="py-2 px-3 font-medium">Bias</th>
                  <th className="py-2 px-3 font-medium">LoQ</th>
                  <th className="py-2 px-3 font-medium">Agreement</th>
                  <th className="py-2 px-3 font-medium">Semi-quantitative</th>
                  <th className="py-2 px-3 font-medium">Source</th>
                  {canEdit && <th className="py-2 px-3" />}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.analyte} className="border-t border-border/70 align-top" data-testid={`criteria-row-${r.analyte}`}>
                    <td className="py-2 px-3"><div className="font-medium">{r.analyte}</div><div className="mt-1"><StatusChip r={r} /></div></td>
                    <td className="py-2 px-3">{r.tea_text}{r.tea && r.tea_is_clia_default && <div className="text-[11px] text-muted-foreground">CLIA default{r.cfr ? `, ${r.cfr}` : ""}</div>}</td>
                    <td className="py-2 px-3 whitespace-nowrap">{precisionText(r.stored?.precision ?? null)}</td>
                    <td className="py-2 px-3 whitespace-nowrap">{biasText(r.stored?.bias ?? null)}</td>
                    <td className="py-2 px-3 whitespace-nowrap">{r.stored?.loqCvPct == null ? "Not set" : `CV ${num(r.stored.loqCvPct)}%`}</td>
                    <td className="py-2 px-3 whitespace-nowrap">{pctText(r.stored?.agreementPct ?? null)}</td>
                    <td className="py-2 px-3 whitespace-nowrap"><SemiQuantCell r={r} /></td>
                    <td className="py-2 px-3 max-w-[220px] break-words text-muted-foreground">{r.stored?.source || ""}</td>
                    {canEdit && <td className="py-2 px-3 text-right"><Button size="sm" variant="outline" className="h-7" onClick={() => open(r)} data-testid={`criteria-edit-${r.analyte}`}><Pencil size={13} className="mr-1" />Edit</Button></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length === 0 && <p className="text-sm text-muted-foreground mt-3">No analyte matches.</p>}

          {/* B26: rules on statistics the study types already calculate; their changes join the history below. */}
          <LabAcceptanceRulesSection labId={labId} analytes={data.rows.map((r) => r.analyte)} settingsUrl={url as string} locked={data.locked} />

          <details className="mt-8 rounded-md border border-border bg-card" data-testid="criteria-history">
            <summary className="cursor-pointer select-none px-4 py-3 text-sm font-semibold">History ({data.history.length})</summary>
            <div className="px-4 pb-4">
              {data.history.length === 0 && <p className="text-sm text-muted-foreground">No changes yet. Every value is its CLIA default.</p>}
              <ol className="space-y-2">
                {data.history.map((h) => (
                  <li key={h.id} className="text-sm border-t border-border/60 pt-2">
                    <div className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                      <span>{labStampLabel(h.at)}</span>{h.who && <span>{h.who}</span>}
                    </div>
                    <div className="font-medium">{h.analyte ? `${h.analyte}: ` : ""}{ACTION_TEXT[h.action] ?? h.action}</div>
                    {h.action !== "lock" && h.action !== "unlock" && (
                      <div className="text-xs leading-relaxed break-words">
                        {h.before && <div><span className="text-muted-foreground">Before: </span>{h.before}</div>}
                        {h.after && <div><span className="text-muted-foreground">After: </span>{h.after}</div>}
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          </details>
        </>
      )}

      <Dialog open={!!editing} onOpenChange={(o) => { if (!o) setEditing(null); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing === "new" ? "Add an analyte" : current?.analyte}</DialogTitle>
            <DialogDescription>
              {current?.clia_tea ? `CLIA default: ${teaText(current.clia_tea)}${current.cfr ? ` (${current.cfr})` : ""}.` : "No CLIA limit. Set the laboratory's own."} Leave a limit blank when the laboratory has none.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 text-sm">
            {editing === "new" && (
              <div className="space-y-1.5">
                <Label htmlFor="crit-analyte">Analyte</Label>
                <Input id="crit-analyte" value={form.analyte ?? ""} onChange={set("analyte")} maxLength={80} placeholder="e.g. Lipase" data-testid="crit-analyte" />
              </div>
            )}
            <fieldset className="space-y-1.5">
              <legend className="font-medium">Allowable total error</legend>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">±</span>
                <Input inputMode="decimal" value={form.teaPercent ?? ""} onChange={set("teaPercent")} className="w-20 h-8" aria-label="Percent" data-testid="crit-tea-percent" />
                <span className="text-muted-foreground">% or ±</span>
                <Input inputMode="decimal" value={form.teaUnits ?? ""} onChange={set("teaUnits")} className="w-20 h-8" aria-label="Units" data-testid="crit-tea-units" />
                <Input value={form.teaUnit ?? ""} onChange={set("teaUnit")} className="w-28 h-8" placeholder="unit" maxLength={30} aria-label="Unit" data-testid="crit-tea-unit" />
              </div>
              <p className="text-xs text-muted-foreground">With both, a result passes within the greater of the two. Units only: leave the percent blank.{current?.clia_tea ? " Blank keeps the CLIA default." : ""}</p>
              {current?.clia_tea && (
                <Button type="button" variant="ghost" className="h-auto px-0 py-0 text-xs text-primary underline-offset-2 hover:underline hover:bg-transparent" onClick={() => { const i = fieldsToInput(null, current.clia_tea); setForm((f) => ({ ...f, teaPercent: txt(i.teaPercent), teaUnits: txt(i.teaUnits), teaUnit: i.teaUnit ?? "" })); }}>
                  Use the CLIA default
                </Button>
              )}
            </fieldset>
            <fieldset className="space-y-1.5">
              <legend className="font-medium">Precision limit</legend>
              <div className="flex flex-wrap items-center gap-2">
                <Select value={form.precisionKind ?? "cv"} onValueChange={(v) => setForm((f) => ({ ...f, precisionKind: v }))}>
                  <SelectTrigger className="w-20 h-8" aria-label="CV or SD"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="cv">CV</SelectItem><SelectItem value="sd">SD</SelectItem></SelectContent>
                </Select>
                <Input inputMode="decimal" value={form.precisionValue ?? ""} onChange={set("precisionValue")} className="w-20 h-8" aria-label="Precision limit" data-testid="crit-precision" />
                {form.precisionKind === "sd"
                  ? <Input value={form.precisionUnit ?? ""} onChange={set("precisionUnit")} className="w-28 h-8" placeholder="unit" maxLength={30} aria-label="SD unit" />
                  : <span className="text-muted-foreground">%</span>}
              </div>
              <p className="text-xs text-muted-foreground">A precision study with no limit here uses the allowable total error, as the study form does today. An SD limit is applied as 2 SD within twice its value, the rule precision studies already use for a units limit.</p>
            </fieldset>
            <fieldset className="space-y-1.5">
              <legend className="font-medium">Bias limit</legend>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">±</span>
                <Input inputMode="decimal" value={form.biasValue ?? ""} onChange={set("biasValue")} className="w-20 h-8" aria-label="Bias limit" data-testid="crit-bias" />
                <Select value={form.biasKind ?? "percent"} onValueChange={(v) => setForm((f) => ({ ...f, biasKind: v }))}>
                  <SelectTrigger className="w-24 h-8" aria-label="Percent or units"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="percent">%</SelectItem><SelectItem value="units">units</SelectItem></SelectContent>
                </Select>
                {form.biasKind === "units" && <Input value={form.biasUnit ?? ""} onChange={set("biasUnit")} className="w-28 h-8" placeholder="unit" maxLength={30} aria-label="Bias unit" />}
              </div>
              <p className="text-xs text-muted-foreground">An accuracy/bias study with no limit here uses the allowable total error.</p>
            </fieldset>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="crit-loq">LoQ limit (CV %)</Label>
                <Input id="crit-loq" inputMode="decimal" value={form.loqCvPct ?? ""} onChange={set("loqCvPct")} className="h-8" data-testid="crit-loq" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="crit-agree">Agreement threshold (%)</Label>
                <Input id="crit-agree" inputMode="decimal" value={form.agreementPct ?? ""} onChange={set("agreementPct")} className="h-8" data-testid="crit-agreement" />
              </div>
            </div>
            <p className="text-xs text-muted-foreground -mt-2">The LoQ limit is the CV a sensitivity study's LoQ must meet; the agreement threshold is what a qualitative method comparison needs.</p>
            <div className="space-y-1.5">
              <Label htmlFor="crit-semiquant">Semi-quantitative agreement (% within ±1 grade)</Label>
              <Input id="crit-semiquant" inputMode="decimal" value={form.semiQuantWithinOnePct ?? ""} onChange={set("semiQuantWithinOnePct")} className="h-8 w-28" placeholder={String(SEMIQUANT_DEFAULT_PCT)} data-testid="crit-semiquant" />
              <p className="text-xs text-muted-foreground">What a semi-quantitative method comparison needs: the share of results within one grade of the comparison method. Blank keeps the VeritaCheck{"®"} default of {SEMIQUANT_DEFAULT_PCT}%.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="crit-source">Source</Label>
              <Input id="crit-source" value={form.source ?? ""} onChange={set("source")} maxLength={300} placeholder="The CLSI document or other source the laboratory names" data-testid="crit-source" />
              <p className="text-xs text-muted-foreground">Do not enter patient information.</p>
            </div>
            {formError && <div className="text-sm text-destructive bg-destructive/10 border border-destructive/30 rounded px-2 py-1.5" data-testid="crit-error">{formError}</div>}
            <div className="flex flex-wrap justify-between gap-2 pt-1">
              <div>
                {current?.stored && (
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => reset(current)} data-testid="crit-reset">
                    {resetLabel(current)}
                  </Button>
                )}
              </div>
              <div className="flex gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}>Cancel</Button>
                <Button type="button" size="sm" disabled={busy} onClick={save} data-testid="crit-save">Save</Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
