// client/src/components/CompetencyAssessors.tsx
//
// B20 (owner decision 2026-12-02, option 1; shared/competencyAssessors.ts): "Assessors: <names>" on a person's competency record, or
// "Any qualified assessor", with an assessor who left the lab or no longer qualifies marked Inactive. The lab's owner, an
// administrator, or the laboratory director or designee assigns them, for all of the person's methods or for chosen ones. The list
// offers only people who qualify today for those methods, never the person; the server checks it all again.
//   GET/PUT /api/labs/:labId/competency/employee/:employeeId/assessors
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useToast } from "@/hooks/use-toast";
import { refreshCompetencyReads } from "@/hooks/useCompetencySigner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Loader2, UserCheck } from "lucide-react";

interface AssessorsData {
  employee: { id: number; name: string };
  line: string;
  canAssign: boolean;
  methods: Array<{ instrumentId: number; name: string; complexity: string; department: string | null }>;
  assessors: Array<{
    staffEmployeeId: number; name: string; allMethods: boolean; methodIds: number[]; methodNames: string[];
    active: boolean; inactive: Array<{ method: string; reason: string }>;
  }>;
  candidates: Array<{ staffEmployeeId: number; name: string; roles: string; qualifies: number[] }>;
}
type Choice = { on: boolean; all: boolean; methods: number[] };

export default function CompetencyAssessors({ labId, employeeId }: { labId: number | string; employeeId: number }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const url = `/api/labs/${labId}/competency/employee/${employeeId}/assessors`;
  const { data } = useQuery<AssessorsData>({
    queryKey: [url],
    queryFn: async () => {
      const r = await fetch(`${API_BASE}${url}`, { headers: authHeaders() });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    },
  });
  const [editing, setEditing] = useState(false);
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const [error, setError] = useState<string | null>(null);
  const methods = data?.methods || [];
  const qualifiesAll = (c: { qualifies: number[] }) => methods.length > 0 && methods.every((m) => c.qualifies.includes(m.instrumentId));

  // Open the editor on what is on file: each assigned person who still qualifies, all methods or the ones they still qualify for.
  useEffect(() => {
    if (!editing || !data) return;
    const seed: Record<number, Choice> = {};
    for (const a of data.assessors) {
      const c = data.candidates.find((x) => x.staffEmployeeId === a.staffEmployeeId);
      if (!c) continue;
      const all = a.allMethods && qualifiesAll(c);
      seed[a.staffEmployeeId] = { on: true, all, methods: (a.allMethods ? methods.map((m) => m.instrumentId) : a.methodIds).filter((id) => c.qualifies.includes(id)) };
    }
    setChoices(seed);
    setError(null);
  }, [editing, data]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: async () => {
      const assessors = Object.entries(choices).filter(([, c]) => c.on).map(([id, c]) => ({ staffEmployeeId: Number(id), methods: c.all ? "all" : c.methods }));
      const r = await fetch(`${API_BASE}/api/labs/${labId}/competency/employee/${employeeId}/assessors`, {
        method: "PUT", headers: { "Content-Type": "application/json", ...authHeaders() }, body: JSON.stringify({ assessors }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      return d as { changed: boolean; line?: string };
    },
    onSuccess: (d) => {
      setEditing(false);
      toast({ title: d.changed ? "Assessors saved" : "No change", description: d.line || undefined });
      refreshCompetencyReads(qc);
    },
    onError: (e: any) => setError(String(e?.message || e)),
  });

  if (!data) return null;
  const first = data.employee.name.split(" ")[0] || data.employee.name;
  const set = (id: number, next: Partial<Choice>) => setChoices((cur) => ({ ...cur, [id]: { ...(cur[id] || { on: false, all: false, methods: [] }), ...next } }));
  const incomplete = Object.values(choices).some((c) => c.on && !c.all && !c.methods.length);
  const dropped = data.assessors.filter((a) => !data.candidates.some((c) => c.staffEmployeeId === a.staffEmployeeId));

  return (
    <div className="rounded-md border p-3 text-sm space-y-2" data-testid="assessors-card">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-start gap-2 min-w-0">
          <UserCheck size={16} className="text-primary mt-0.5 shrink-0" />
          <div className="min-w-0">
            {data.assessors.length === 0 ? (
              <div className="font-medium" data-testid="assessors-line">Assessors: Any qualified assessor</div>
            ) : (
              <div className="font-medium break-words" data-testid="assessors-line">
                Assessors:{" "}
                {data.assessors.map((a, i) => (
                  <span key={a.staffEmployeeId} data-testid="assessor-name">
                    {i > 0 ? "; " : ""}{a.name}
                    <span className="font-normal text-muted-foreground"> ({a.allMethods ? "all methods" : a.methodNames.join(", ") || "no current methods"})</span>
                    {!a.active && <Badge className="ml-1 text-[10px] bg-muted text-muted-foreground" data-testid="assessor-inactive">Inactive</Badge>}
                  </span>
                ))}
              </div>
            )}
            {data.assessors.filter((a) => !a.active).map((a) => (
              <p key={a.staffEmployeeId} className="text-xs text-amber-800 dark:text-amber-300 break-words" data-testid="assessor-inactive-reason">
                {a.name} can't sign {a.inactive.map((x) => `${x.method} (${x.reason})`).join("; ")}.
              </p>
            ))}
            <p className="text-xs text-muted-foreground mt-0.5">
              {data.assessors.length
                ? `Only these assessors, or the laboratory director or designee, sign ${first}'s direct observations and method sign-off for the methods shown.`
                : `Anyone whose VeritaStaff™ role qualifies for a method signs it.`}
            </p>
          </div>
        </div>
        {data.canAssign && !editing && (
          <Button size="sm" variant="outline" onClick={() => setEditing(true)} data-testid="assessors-edit">
            {data.assessors.length ? "Change assessors" : "Assign assessors"}
          </Button>
        )}
      </div>

      {editing && (
        <div className="border-t pt-3 space-y-2" data-testid="assessors-editor">
          <p className="text-xs text-muted-foreground">
            Listed: people whose VeritaStaff™ role qualifies today for {first}'s methods (complexity and specialty), never {first}.
          </p>
          {data.candidates.length === 0 && (
            <p className="text-xs rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/20 text-amber-900 dark:text-amber-200 px-2.5 py-1.5">
              No one in VeritaStaff™ qualifies for {first}'s methods yet.
            </p>
          )}
          {data.candidates.map((c) => {
            const ch = choices[c.staffEmployeeId] || { on: false, all: false, methods: [] };
            const canAll = qualifiesAll(c);
            const mine = methods.filter((m) => c.qualifies.includes(m.instrumentId));
            return (
              <div key={c.staffEmployeeId} className={`rounded-md border p-2.5 ${ch.on ? "border-primary/60 bg-primary/5" : ""}`} data-testid="assessor-candidate">
                <label className="flex items-start gap-2 cursor-pointer">
                  <input type="checkbox" className="w-4 h-4 mt-0.5 shrink-0" checked={ch.on} data-testid="assessor-pick"
                    onChange={(e) => set(c.staffEmployeeId, e.target.checked ? { on: true, all: canAll, methods: canAll ? [] : mine.map((m) => m.instrumentId) } : { on: false })} />
                  <span className="min-w-0">
                    <span className="text-sm font-medium break-words">{c.name}</span>
                    <span className="block text-xs text-muted-foreground break-words">
                      {c.roles}{canAll ? "" : `. Qualifies for ${mine.map((m) => m.name).join(", ")}`}
                    </span>
                  </span>
                </label>
                {ch.on && (
                  <div className="mt-2 ml-6 space-y-1.5">
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs" role="radiogroup" aria-label={`What ${c.name} assesses`}>
                      <label className={`inline-flex items-center gap-1.5 ${canAll ? "cursor-pointer" : "opacity-50"}`}>
                        <input type="radio" name={`scope-${c.staffEmployeeId}`} checked={ch.all} disabled={!canAll} onChange={() => set(c.staffEmployeeId, { all: true })} data-testid="assessor-scope-all" />
                        All of {first}'s methods
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input type="radio" name={`scope-${c.staffEmployeeId}`} checked={!ch.all} onChange={() => set(c.staffEmployeeId, { all: false })} data-testid="assessor-scope-chosen" />
                        Chosen methods
                      </label>
                    </div>
                    {!ch.all && (
                      <div className="flex flex-wrap gap-x-4 gap-y-1">
                        {mine.map((m) => (
                          <label key={m.instrumentId} className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                            <input type="checkbox" className="w-3.5 h-3.5" checked={ch.methods.includes(m.instrumentId)} data-testid="assessor-method"
                              onChange={(e) => set(c.staffEmployeeId, { methods: e.target.checked ? [...ch.methods, m.instrumentId] : ch.methods.filter((x) => x !== m.instrumentId) })} />
                            {m.name}
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {dropped.length > 0 && (
            <p className="text-xs text-amber-800 dark:text-amber-300" data-testid="assessors-dropped">
              {dropped.map((a) => a.name).join(", ")} no longer {dropped.length === 1 ? "qualifies" : "qualify"} and {dropped.length === 1 ? "is" : "are"} left off when you save.
            </p>
          )}
          {error && <p role="alert" className="text-sm rounded-md border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 px-3 py-2" data-testid="assessors-error">{error}</p>}
          <div className="flex gap-2 flex-wrap">
            <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending || incomplete} data-testid="assessors-save">
              {save.isPending && <Loader2 className="animate-spin mr-1" size={12} />} Save assessors
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)} data-testid="assessors-cancel">Cancel</Button>
          </div>
          {incomplete && <p className="text-xs text-muted-foreground">Tick at least one method for each person on chosen methods.</p>}
          <p className="text-[11px] text-muted-foreground">
            The laboratory director or designee can always sign. With nobody ticked, any qualified assessor signs, as before. Signatures already on file stay as they are, and each change is kept in the audit trail.
          </p>
        </div>
      )}
    </div>
  );
}
