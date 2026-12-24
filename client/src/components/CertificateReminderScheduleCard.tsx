// VeritaLab certificate reminder schedule for an organization (Michael 2026-12-23, option 1; server/certificateReminderSchedule.ts).
// Shown only to an organization's owners and admins (and its billing owner): one block per organization they manage. The
// expiration notice always goes; the points before it are theirs to choose, and the default is the schedule every lab had.
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { queryClient, API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { Loader2 } from "lucide-react";
import { DEFAULT_REMINDER_POINTS, scheduleSummary, type ReminderPointKey } from "@shared/certificateReminderSchedule";

interface OrgSchedule { id: number; name: string; points: ReminderPointKey[] | null; isDefault: boolean; effective: ReminderPointKey[]; summary: string; labs: number }
interface Data { organizations: OrgSchedule[]; options: { key: ReminderPointKey; label: string }[] }
const QK = ["/api/organizations/certificate-reminder-schedules"];

function OrgBlock({ org, options }: { org: OrgSchedule; options: Data["options"] }) {
  const { toast } = useToast();
  const [chosen, setChosen] = useState<ReminderPointKey[]>(org.effective);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setChosen(org.effective); }, [org.effective.join(",")]);
  const ordered = options.map((o) => o.key).filter((k) => chosen.includes(k));
  const changed = ordered.join(",") !== org.effective.join(",");
  const isDefaultChoice = ordered.join(",") === DEFAULT_REMINDER_POINTS.join(",");

  async function save(points: ReminderPointKey[] | null) {
    setBusy(true);
    try {
      const res = await fetch(`${API_BASE}/api/organizations/${org.id}/certificate-reminder-schedule`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ points }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { toast({ title: body?.error || "That didn't work", variant: "destructive" }); return; }
      toast({ title: "Reminder schedule saved", description: `Every ${org.name} lab's certificates now get reminders ${body.summary}.` });
      queryClient.invalidateQueries({ queryKey: QK });
    } finally { setBusy(false); }
  }

  return (
    <div className="space-y-3" data-testid={`cert-reminder-org-${org.id}`}>
      <p className="text-sm font-medium" data-testid="cert-reminder-heading">{org.labs === 1 ? `Applies to the ${org.name} lab` : `System-wide: applies to all ${org.labs} ${org.name} labs`}</p>
      <p className="text-xs text-muted-foreground" data-testid="cert-reminder-current">
        Now: reminders go {org.summary}{org.isDefault ? " (the standard schedule)" : ""}.
      </p>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {options.map((o) => (
          <label key={o.key} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              data-testid={`cert-reminder-point-${o.key}`}
              checked={chosen.includes(o.key)}
              onChange={(e) => setChosen(e.target.checked ? [...chosen, o.key] : chosen.filter((k) => k !== o.key))}
            />
            {o.label} before
          </label>
        ))}
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <input type="checkbox" checked disabled /> On the expiration date (always sent)
        </label>
      </div>
      {changed && (
        <div className="space-y-2 rounded-md border border-border bg-muted/40 p-3">
          <p className="text-xs" data-testid="cert-reminder-preview">
            Reminders will go {scheduleSummary(ordered)}. Notices already sent stay sent, and a point whose date has already passed
            on a certificate isn't sent late.
          </p>
          <div className="flex gap-2">
            <Button size="sm" disabled={busy} onClick={() => void save(isDefaultChoice ? null : ordered)} data-testid="cert-reminder-save">
              {busy ? <Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" /> : null}Save reminder schedule
            </Button>
            <Button size="sm" variant="outline" onClick={() => setChosen(org.effective)}>Cancel</Button>
          </div>
        </div>
      )}
      {!org.isDefault && !changed && (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void save(null)} data-testid="cert-reminder-default">
          Use the standard schedule (9 months, 6 months, 3 months and 30 days)
        </Button>
      )}
    </div>
  );
}

export function CertificateReminderScheduleCard() {
  const { data, isLoading } = useQuery<Data>({ queryKey: QK, staleTime: 0 });
  if (isLoading || !data || !data.organizations?.length) return null;
  return (
    <Card className="mt-6" data-testid="cert-reminder-schedule-card">
      <CardHeader>
        <CardTitle className="text-base">Certificate reminder schedule</CardTitle>
        <p className="text-xs text-muted-foreground">
          When VeritaLab™ emails before a certificate or license expires, for every lab in your organization. Set by an
          organization owner or admin; one save covers every lab.
        </p>
      </CardHeader>
      <CardContent className="space-y-6">
        {data.organizations.map((o) => <OrgBlock key={o.id} org={o} options={data.options} />)}
      </CardContent>
    </Card>
  );
}
