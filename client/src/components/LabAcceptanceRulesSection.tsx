// client/src/components/LabAcceptanceRulesSection.tsx
//
// B26: the laboratory's acceptance rules on calculated statistics, on the Acceptance criteria page. A rule picks a statistic a
// VeritaCheck study type already calculates (shared/labAcceptanceRules.ts STATISTICS; nothing is typed as a formula), a comparison
// and the value(s), with a name and the source the laboratory cites, for every analyte of the study type or one analyte on the list.
// The lab's owner or an admin adds, changes and removes rules; everyone else reads them. Each change goes in the page's history.
// Server: server/labAcceptanceRules.ts (/api/labs/:labId/veritacheck/acceptance-rules).
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest, apiErrorMessage, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Pencil, Plus, ListChecks } from "lucide-react";
import {
  RULE_COMPARISONS, RULE_STUDY_TYPES, ruleStudyTypeLabel, statisticDef, statisticsFor, type LabRule, type RuleComparison,
} from "@shared/labAcceptanceRules";

interface RuleView extends LabRule { statistic_text: string; rule_text: string; how: string | null }
interface RulesList { locked: boolean; can_edit: boolean; rules: RuleView[] }

const txt = (v: number | null | undefined) => (v == null ? "" : String(v));
const numOrNull = (s: string): number | null => (s.trim() === "" ? null : Number(s));

export function LabAcceptanceRulesSection({ labId, analytes, settingsUrl, locked }: { labId: number; analytes: string[]; settingsUrl: string; locked: boolean }) {
  const { toast } = useToast();
  const url = `/api/labs/${labId}/veritacheck/acceptance-rules`;
  const { data } = useQuery<RulesList>({ queryKey: [url], refetchOnMount: "always" });
  const [editing, setEditing] = useState<RuleView | "new" | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const canEdit = !!data?.can_edit;
  const stats = useMemo(() => statisticsFor(form.studyType || "method_comparison"), [form.studyType]);
  const def = statisticDef(form.statistic || "");

  const open = (r: RuleView | "new") => {
    const s = r === "new" ? null : r;
    const studyType = s?.studyType ?? "method_comparison";
    setForm({
      name: s?.name ?? "", studyType, analyte: s?.analyte ?? "", statistic: s?.statistic ?? statisticsFor(studyType)[0]?.key ?? "",
      param: txt(s?.param), comparison: s?.comparison ?? "between", low: txt(s?.low), high: txt(s?.high), source: s?.source ?? "",
    });
    setFormError(null); setConfirmRemove(false); setEditing(r);
  };
  const set = (k: string) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const after = (list: RulesList) => {
    queryClient.setQueryData([url], list);
    // The page's history lists every change; the study form asks which rules are in force.
    queryClient.invalidateQueries({ queryKey: [settingsUrl] });
    queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0] ?? "").includes("/acceptance-rules/for-study") });
  };
  const send = async (method: string, path: string, body?: unknown): Promise<boolean> => {
    setBusy(true); setFormError(null);
    try {
      const res = await apiRequest(method, `${url}${path}`, body);
      after((await res.json()).list);
      return true;
    } catch (e) {
      setFormError(apiErrorMessage(e, "Could not save."));
      return false;
    } finally { setBusy(false); }
  };
  const save = async () => {
    const isNew = editing === "new";
    const body = {
      name: form.name, studyType: form.studyType, analyte: form.analyte.trim() || null, statistic: form.statistic, param: numOrNull(form.param),
      comparison: form.comparison, low: form.comparison === "at_most" ? null : numOrNull(form.low), high: form.comparison === "at_least" ? null : numOrNull(form.high),
      source: form.source,
    };
    const ok = isNew ? await send("POST", "", body) : await send("PUT", `/${(editing as RuleView).id}`, body);
    if (ok) { setEditing(null); toast({ title: isNew ? "Rule added" : "Rule saved" }); }
  };
  const remove = async () => {
    if (editing === "new" || !editing) return;
    if (await send("DELETE", `/${editing.id}`)) { setEditing(null); toast({ title: "Rule removed", description: editing.name }); }
  };

  const rules = data?.rules ?? [];
  const current = editing && editing !== "new" ? editing : null;
  return (
    <Card className="mt-6" data-testid="acceptance-rules-section">
      <CardContent className="p-4 space-y-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <div className="font-semibold text-sm flex items-center gap-2"><ListChecks size={15} className="text-primary" />Acceptance rules on calculated statistics</div>
            <p className="text-xs text-muted-foreground leading-relaxed mt-1 max-w-3xl">
              Rules your laboratory adds to its acceptance criteria, such as a slope between 0.95 and 1.05 or a CV of at most 5%. Each picks a
              statistic VeritaCheck{"®"} already calculates for that study type. A rule applies to studies saved after it is added, is shown on
              the results screen and the PDF as met or not met, and the study passes only when the acceptance criterion and every rule are met.
              Studies already saved keep the rules they were saved with.
              {locked ? " The list is locked: only the lab's owner or an admin can set a rule aside for a study, with a reason printed on its PDF." : " Unlocked, anyone who edits studies can set a rule aside for a study."}
            </p>
          </div>
          {canEdit && <Button size="sm" className="shrink-0" onClick={() => open("new")} data-testid="rule-add"><Plus size={14} className="mr-1" />Add a rule</Button>}
        </div>
        {rules.length === 0 && <p className="text-sm text-muted-foreground" data-testid="rules-empty">No rules yet.</p>}
        {rules.length > 0 && (
          <>
            <div className="grid gap-2 sm:hidden" data-testid="rule-cards">
              {rules.map((r) => (
                <div key={r.id} className="rounded-md border border-border bg-card p-3 text-sm">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold break-words">{r.name}</div>
                      <div className="text-xs text-muted-foreground">{ruleStudyTypeLabel(r.studyType)}, {r.analyte ?? "every analyte"}</div>
                    </div>
                    {canEdit && <Button size="sm" variant="outline" className="h-7 px-2 shrink-0" onClick={() => open(r)} aria-label={`Edit ${r.name}`}><Pencil size={13} /></Button>}
                  </div>
                  <div className="text-xs mt-1 break-words">{r.statistic_text} {r.rule_text}</div>
                  {r.source && <div className="text-xs text-muted-foreground mt-1 break-words">Source: {r.source}</div>}
                </div>
              ))}
            </div>
            <div className="hidden sm:block overflow-x-auto rounded-md border border-border" data-testid="rule-table">
              <table className="w-full text-sm">
                <thead className="bg-muted/60">
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="py-2 px-3 font-medium">Rule</th>
                    <th className="py-2 px-3 font-medium">Study type</th>
                    <th className="py-2 px-3 font-medium">Analyte</th>
                    <th className="py-2 px-3 font-medium">Statistic</th>
                    <th className="py-2 px-3 font-medium">Acceptance</th>
                    <th className="py-2 px-3 font-medium">Source</th>
                    {canEdit && <th className="py-2 px-3" />}
                  </tr>
                </thead>
                <tbody>
                  {rules.map((r) => (
                    <tr key={r.id} className="border-t border-border/70 align-top" data-testid={`rule-row-${r.id}`}>
                      <td className="py-2 px-3 font-medium">{r.name}</td>
                      <td className="py-2 px-3">{ruleStudyTypeLabel(r.studyType)}</td>
                      <td className="py-2 px-3">{r.analyte ?? <span className="text-muted-foreground">Every analyte</span>}</td>
                      <td className="py-2 px-3">{r.statistic_text}</td>
                      <td className="py-2 px-3 whitespace-nowrap">{r.rule_text}</td>
                      <td className="py-2 px-3 max-w-[220px] break-words text-muted-foreground">{r.source || ""}</td>
                      {canEdit && <td className="py-2 px-3 text-right"><Button size="sm" variant="outline" className="h-7" onClick={() => open(r)} data-testid={`rule-edit-${r.id}`}><Pencil size={13} className="mr-1" />Edit</Button></td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </CardContent>

      <Dialog open={!!editing} onOpenChange={(o) => { if (!o) setEditing(null); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{current ? current.name : "Add a rule"}</DialogTitle>
            <DialogDescription>Pick a statistic the study type calculates, then the acceptance. Studies saved before a change keep the rule as it was.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 text-sm">
            <div className="space-y-1.5">
              <Label htmlFor="rule-name">Name</Label>
              <Input id="rule-name" value={form.name ?? ""} onChange={set("name")} maxLength={80} placeholder="e.g. Slope goal" data-testid="rule-name" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Study type</Label>
                <Select value={form.studyType} onValueChange={(v) => setForm((f) => ({ ...f, studyType: v, statistic: statisticsFor(v)[0]?.key ?? "", param: "" }))}>
                  <SelectTrigger className="h-9" data-testid="rule-study-type"><SelectValue /></SelectTrigger>
                  <SelectContent>{RULE_STUDY_TYPES.map((t) => <SelectItem key={t.key} value={t.key}>{t.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rule-analyte">Analyte</Label>
                <Input id="rule-analyte" list="rule-analytes" value={form.analyte ?? ""} onChange={set("analyte")} maxLength={80} placeholder="Blank: every analyte" data-testid="rule-analyte" />
                <datalist id="rule-analytes">{analytes.map((a) => <option key={a} value={a} />)}</datalist>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Statistic</Label>
              <Select value={form.statistic} onValueChange={(v) => setForm((f) => ({ ...f, statistic: v, param: "" }))}>
                <SelectTrigger className="h-9" data-testid="rule-statistic"><SelectValue /></SelectTrigger>
                <SelectContent>{stats.map((s) => <SelectItem key={s.key} value={s.key}>{s.label}</SelectItem>)}</SelectContent>
              </Select>
              {def && <p className="text-xs text-muted-foreground leading-relaxed">{def.how}</p>}
            </div>
            {def?.param && (
              <div className="space-y-1.5">
                <Label htmlFor="rule-param">{def.param === "level" ? "Level (blank: every level)" : "Decision point (a concentration, in the study's units)"}</Label>
                <Input id="rule-param" inputMode="decimal" value={form.param ?? ""} onChange={set("param")} className="h-9 w-40" data-testid="rule-param" />
              </div>
            )}
            <div className="flex flex-wrap items-end gap-2">
              <div className="space-y-1.5">
                <Label>Acceptance</Label>
                <Select value={form.comparison} onValueChange={(v) => setForm((f) => ({ ...f, comparison: v as RuleComparison }))}>
                  <SelectTrigger className="h-9 w-32" data-testid="rule-comparison"><SelectValue /></SelectTrigger>
                  <SelectContent>{(Object.keys(RULE_COMPARISONS) as RuleComparison[]).map((k) => <SelectItem key={k} value={k}>{RULE_COMPARISONS[k]}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              {form.comparison !== "at_most" && <Input inputMode="decimal" value={form.low ?? ""} onChange={set("low")} className="h-9 w-24" aria-label="Lower value" data-testid="rule-low" />}
              {form.comparison === "between" && <span className="pb-2 text-muted-foreground">and</span>}
              {form.comparison !== "at_least" && <Input inputMode="decimal" value={form.high ?? ""} onChange={set("high")} className="h-9 w-24" aria-label="Upper value" data-testid="rule-high" />}
              {def?.suffix && <span className="pb-2 text-muted-foreground">{def.suffix}</span>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rule-source">Source</Label>
              <Input id="rule-source" value={form.source ?? ""} onChange={set("source")} maxLength={300} placeholder="The CLSI document or other source the laboratory names" data-testid="rule-source" />
              <p className="text-xs text-muted-foreground">Do not enter patient information.</p>
            </div>
            {formError && <div className="text-sm text-destructive bg-destructive/10 border border-destructive/30 rounded px-2 py-1.5" data-testid="rule-error">{formError}</div>}
            <div className="flex flex-wrap justify-between gap-2 pt-1">
              <div>
                {current && (confirmRemove
                  ? <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={remove} data-testid="rule-remove-confirm">Remove this rule</Button>
                  : <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setConfirmRemove(true)} data-testid="rule-remove">Remove</Button>)}
              </div>
              <div className="flex gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}>Cancel</Button>
                <Button type="button" size="sm" disabled={busy} onClick={save} data-testid="rule-save">Save</Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
