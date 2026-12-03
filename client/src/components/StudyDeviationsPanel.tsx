// client/src/components/StudyDeviationsPanel.tsx
//
// B14a part 3: protocol deviations on a VeritaCheck study. Anyone who can edit the study records one: the kind, what was done
// instead, the justification; who and when are kept. A deviation is a record only: it never changes pass or fail and never stands
// in for a study's minimum counts. Deviations print on the study's PDF and in the verification package. Once the study is signed,
// a deviation is added the way any change is: amend the study, then record it on the amendment (which carries these).
// Server: /api/labs/:labId/studies/:id/deviations (server/studyProtocolDeviations.ts); kinds in shared/labAcceptanceCriteria.ts.
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ClipboardList, Loader2, Trash2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiRequest, apiErrorMessage, queryClient } from "@/lib/queryClient";
import { labStampLabel } from "@/lib/labDate";
import { useToast } from "@/hooks/use-toast";
import { DEVIATION_KINDS, DEVIATION_TEXT_MAX, type DeviationKind } from "@shared/labAcceptanceCriteria";

interface DeviationView {
  id: number; kind: DeviationKind; kind_other: string | null; kind_text: string; done_instead: string; justification: string;
  recorded_by_name: string | null; recorded_at: string; carried_from_id: number | null;
}

export function StudyDeviationsPanel({ labId, studyId, readOnly }: { labId: number; studyId: number; readOnly: boolean }) {
  const { toast } = useToast();
  const url = `/api/labs/${labId}/studies/${studyId}/deviations`;
  const { data, isLoading, error } = useQuery<{ deviations: DeviationView[]; signed: boolean }>({ queryKey: [url], refetchOnMount: "always" });
  const [kind, setKind] = useState<DeviationKind | "">("");
  const [other, setOther] = useState("");
  const [doneInstead, setDoneInstead] = useState("");
  const [justification, setJustification] = useState("");
  const list = data?.deviations ?? [];
  const signed = !!data?.signed;
  const canAdd = !readOnly && !signed;
  const ready = !!kind && (kind !== "other" || !!other.trim()) && !!doneInstead.trim() && !!justification.trim();

  const add = useMutation({
    mutationFn: async () => (await apiRequest("POST", url, { kind, kindOther: other, doneInstead, justification })).json(),
    onSuccess: (j: any) => {
      queryClient.setQueryData([url], (old: any) => ({ ...(old ?? {}), deviations: j.deviations, signed: false }));
      setKind(""); setOther(""); setDoneInstead(""); setJustification("");
      toast({ title: "Deviation recorded" });
    },
    onError: (e) => toast({ title: "Could not record the deviation", description: apiErrorMessage(e, "Try again."), variant: "destructive" }),
  });
  const remove = useMutation({
    mutationFn: async (id: number) => (await apiRequest("DELETE", `${url}/${id}`)).json(),
    onSuccess: (j: any) => queryClient.setQueryData([url], (old: any) => ({ ...(old ?? {}), deviations: j.deviations })),
    onError: (e) => toast({ title: "Could not take it back", description: apiErrorMessage(e, "Try again."), variant: "destructive" }),
  });

  return (
    <Card className="mt-6" data-testid="study-deviations">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2"><ClipboardList size={14} /> Protocol deviations</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground leading-relaxed">
          A record of what was done differently from the study protocol. It does not change pass or fail, and the study still needs
          its minimum results. Deviations print on the study's PDF and in the verification package. Do not enter patient information.
        </p>
        {isLoading && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 size={14} className="animate-spin" /> Loading...</div>}
        {error && <div className="text-sm text-destructive">{apiErrorMessage(error, "Could not load the deviations.")}</div>}
        {!isLoading && !error && list.length === 0 && <div className="text-sm text-muted-foreground" data-testid="study-deviations-empty">No deviations recorded.</div>}
        {list.length > 0 && (
          <ol className="space-y-2" data-testid="study-deviations-list">
            {list.map((d) => (
              <li key={d.id} className="rounded border border-border bg-muted/40 px-3 py-2 text-sm" data-testid={`study-deviation-${d.id}`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="font-medium break-words min-w-0">{d.kind_text}</div>
                  {canAdd && (
                    <Button size="sm" variant="ghost" className="h-6 px-1 text-muted-foreground hover:text-destructive shrink-0" title="Take this deviation back"
                      disabled={remove.isPending} onClick={() => { if (confirm("Take this deviation back? It comes off the study's record.")) remove.mutate(d.id); }} data-fn="delete">
                      <Trash2 size={13} />
                    </Button>
                  )}
                </div>
                <dl className="mt-1 grid gap-1 text-xs sm:grid-cols-[10rem_1fr]">
                  <dt className="text-muted-foreground">What was done instead</dt><dd className="whitespace-pre-wrap break-words">{d.done_instead}</dd>
                  <dt className="text-muted-foreground">Justification</dt><dd className="whitespace-pre-wrap break-words">{d.justification}</dd>
                  <dt className="text-muted-foreground">Recorded</dt>
                  <dd>{[d.recorded_by_name, labStampLabel(d.recorded_at)].filter(Boolean).join(", ")}{d.carried_from_id ? " (carried from the study this amends)" : ""}</dd>
                </dl>
              </li>
            ))}
          </ol>
        )}
        {signed && !readOnly && (
          <p className="text-xs text-muted-foreground" data-testid="study-deviations-signed">
            This study is signed. To record a deviation, amend the study, then record it on the amendment; the amendment keeps the deviations above.
          </p>
        )}
        {canAdd && (
          <div className="space-y-2 border-t border-border pt-3" data-testid="study-deviation-form">
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <Label className="text-xs">Deviation</Label>
                <Select value={kind} onValueChange={(v) => setKind(v as DeviationKind)}>
                  <SelectTrigger className="h-8 text-sm" data-testid="deviation-kind"><SelectValue placeholder="Pick one" /></SelectTrigger>
                  <SelectContent>
                    {(Object.keys(DEVIATION_KINDS) as DeviationKind[]).map((k) => <SelectItem key={k} value={k}>{DEVIATION_KINDS[k]}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              {kind === "other" && (
                <div className="space-y-1">
                  <Label className="text-xs" htmlFor="deviation-other">What the deviation was</Label>
                  <Input id="deviation-other" className="h-8 text-sm" maxLength={DEVIATION_TEXT_MAX} value={other} onChange={(e) => setOther(e.target.value)} data-testid="deviation-other" />
                </div>
              )}
            </div>
            <div className="space-y-1">
              <Label className="text-xs" htmlFor="deviation-done">What was done instead</Label>
              <Textarea id="deviation-done" rows={2} maxLength={DEVIATION_TEXT_MAX} value={doneInstead} onChange={(e) => setDoneInstead(e.target.value)} data-testid="deviation-done" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs" htmlFor="deviation-why">Justification</Label>
              <Textarea id="deviation-why" rows={2} maxLength={DEVIATION_TEXT_MAX} value={justification} onChange={(e) => setJustification(e.target.value)} data-testid="deviation-why" />
            </div>
            <div className="flex justify-end">
              <Button size="sm" disabled={!ready || add.isPending} onClick={() => add.mutate()} data-testid="deviation-add">
                {add.isPending && <Loader2 size={14} className="mr-1.5 animate-spin" />}Record deviation
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
