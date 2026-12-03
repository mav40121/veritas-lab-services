// client/src/components/CompetencyEmployeeDueEmailsCard.tsx
//
// VeritaComp "Email each person their own due dates" (B16c, owner go 2026-12-03). Off for every lab until its owner or an admin turns
// it on. Each person with a sign-in on this lab then gets an email listing only their own competencies coming due or overdue here:
// once when one is 30, 60 or 90 days from due (the lab's choice), once on its due date, and once a week while it is overdue. The
// supervisor digest, the director escalation and the monthly report are set on Reminders and escalation and don't change.
//   GET/PUT /api/labs/:labId/competency/employee-due-emails
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useIsReadOnly } from "@/components/SubscriptionBanner";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Loader2, Mail } from "lucide-react";
import { employeeDueLeadLabel, type EmployeeDueEmailResponse } from "@shared/competencyEmployeeDueEmails";

const peopleWord = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

export function CompetencyEmployeeDueEmailsCard() {
  const activeLabId = useActiveLabId();
  const readOnly = useIsReadOnly("veritacomp");
  const { toast } = useToast();
  const qc = useQueryClient();
  const url = activeLabId ? `/api/labs/${activeLabId}/competency/employee-due-emails` : null;
  const { data } = useQuery<EmployeeDueEmailResponse>({
    queryKey: [url ?? "no-employee-due-emails"],
    enabled: !!url,
    queryFn: async () => {
      const r = await fetch(`${API_BASE}${url}`, { headers: authHeaders() });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    },
  });
  const [enabled, setEnabled] = useState(false);
  const [leadDays, setLeadDays] = useState(30);
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (data) { setEnabled(data.enabled); setLeadDays(data.leadDays); } }, [data?.enabled, data?.leadDays]);
  if (!data) return null;
  const canChange = data.canEdit && !readOnly;
  const dirty = enabled !== data.enabled || leadDays !== data.leadDays;

  const save = async () => {
    if (!url) return;
    setSaving(true);
    try {
      const r = await fetch(`${API_BASE}${url}`, {
        method: "PUT", headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ enabled, leadDays }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      toast({
        title: d.enabled ? "Each person will be emailed their own due dates" : "Due date emails to each person are off",
        description: d.enabled ? `First notice ${employeeDueLeadLabel(d.leadDays).toLowerCase()} the due date. ${d.reach ? `${peopleWord(d.reach.withSignIn)} can sign in and will get them.` : ""}` : undefined,
      });
      qc.invalidateQueries({ queryKey: [url] });
    } catch (e: any) {
      toast({ title: "Could not save", description: String(e?.message || e), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="mt-4" data-testid="employee-due-emails-card">
      <CardContent className="p-4 space-y-2">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <Mail size={16} className="text-primary shrink-0" />
            <span className="font-semibold text-sm">Email each person their own due dates</span>
            <span className={`text-xs px-2 py-0.5 rounded ${data.enabled ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-muted text-muted-foreground"}`} data-testid="employee-due-emails-status">
              {data.enabled ? "On" : "Off"}
            </span>
          </div>
        </div>
        <p className="text-xs text-muted-foreground leading-relaxed" data-testid="employee-due-emails-help">
          Each person with a sign-in on this lab gets an email listing only their own methods and non-technical programs coming due or
          overdue here, with the dates and a link to sign in. They get one when a competency is first inside the window you choose, one on
          its due date, and one a week while it is overdue. People without a sign-in are not emailed. The supervisor digest, the director
          escalation and the monthly report don't change.
        </p>
        {canChange ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={enabled} onCheckedChange={(v) => setEnabled(!!v)} data-testid="employee-due-emails-enabled" />
              Email each person their own competency due dates
            </label>
            <label className="flex items-center gap-2 text-xs">
              <span className="text-muted-foreground">First notice</span>
              <select className="h-8 text-xs rounded-md border bg-background px-2" value={String(leadDays)} onChange={(e) => setLeadDays(Number(e.target.value))}
                disabled={!enabled} data-testid="employee-due-emails-lead" aria-label="First notice">
                {data.leadChoices.map((d) => <option key={d} value={String(d)}>{employeeDueLeadLabel(d)}</option>)}
              </select>
            </label>
            <Button size="sm" onClick={save} disabled={!dirty || saving} data-testid="employee-due-emails-save">
              {saving && <Loader2 className="animate-spin mr-1" size={12} />} Save
            </Button>
          </div>
        ) : (
          <p className="text-xs" data-testid="employee-due-emails-value">
            {data.enabled ? `On, first notice ${employeeDueLeadLabel(data.leadDays).toLowerCase()} the due date.` : "Off."}
            <span className="text-muted-foreground"> Only the lab's owner or an admin can change this.</span>
          </p>
        )}
        {data.reach && (
          <p className="text-xs text-muted-foreground" data-testid="employee-due-emails-reach">
            On the roster: {peopleWord(data.reach.people)}. {data.reach.withSignIn} can sign in and would be emailed; {data.reach.noSignIn} can't and won't be.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
