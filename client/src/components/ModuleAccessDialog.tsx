import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { apiErrorMessage, apiRequest, getQueryFn, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { SEAT_MODULE_KEYS, SEAT_MODULE_LABELS, type SeatModuleSetting } from "@shared/schema";
import { isReadOnlySeatType, STAFF_SEAT_READ_ONLY_MESSAGE } from "@shared/seatEditRule";
import { moduleSettingsOf, permissionsWithSettings } from "@shared/moduleVisibility";
import { seatManualLimit } from "@shared/dcManualLimit";
import { FUNCTION_DETAILS, FUNCTION_KEYS, FUNCTION_LABELS, FUNCTIONS_WRITER_SEAT_ONLY_MESSAGE, seatFunctionsOff, type FunctionKey } from "@shared/functionPermissions";

// B17: one person's module access in one lab, on the Members page: View, Edit or Hidden per module (shared/moduleVisibility.ts),
// and, with Edit on VeritaDC, editing in every manual or only chosen ones (shared/dcManualLimit.ts). Saves through
// PATCH /api/labs/:labId/members/:memberId/permissions, which writes the audit row. The lab's owner never gets this button. An
// admin gets it only from the owner (Michael 2026-12-29, shared/adminModuleLimits.ts): saving it holds that admin to what is set
// here in every module; every module at Edit with every function on puts them back to seeing and editing everything.
// B24: below the modules, three switches across every module for an editing seat: Export and download records, Import from
// files, and Delete, retire or void records (shared/functionPermissions.ts), on unless turned off here.
export interface AccessMember {
  membership_id: number;
  name: string | null;
  email: string;
  seat_type: string | null;
  seat_permissions?: unknown;
  /** The person manages the lab (an admin): only the owner opens this for them. */
  manages_lab?: boolean;
}

const SETTING_LABEL: Record<SeatModuleSetting, string> = { view: "View", edit: "Edit", hidden: "Hidden" };
const SELECTED: Record<SeatModuleSetting, string> = {
  view: "bg-muted text-foreground border border-foreground/40",
  edit: "bg-blue-600 text-white border border-blue-600",
  hidden: "bg-slate-700 text-white border border-slate-700 dark:bg-slate-200 dark:text-slate-900 dark:border-slate-200",
};

export function ModuleAccessDialog({ labId, member, onClose }: { labId: number; member: AccessMember; onClose: () => void }) {
  const { toast } = useToast();
  const readOnlySeat = isReadOnlySeatType(member.seat_type);
  const [settings, setSettings] = useState<Record<string, SeatModuleSetting>>(() => moduleSettingsOf(member.seat_permissions, member.seat_type));
  const storedManuals = seatManualLimit(member.seat_permissions);
  const [manualMode, setManualMode] = useState<"all" | "chosen">(storedManuals ? "chosen" : "all");
  const [chosen, setChosen] = useState<Set<number>>(() => new Set(storedManuals ?? []));
  const dcEdit = !readOnlySeat && settings.veritapolicy === "edit";
  const { data: manualData } = useQuery<{ manuals: Array<{ id: number; name: string; depth?: number }> }>({
    queryKey: [`/api/labs/${labId}/veritapolicy/manuals`],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: dcEdit,
  });
  const manuals = manualData?.manuals ?? [];
  const needsManual = dcEdit && manualMode === "chosen" && chosen.size === 0;
  const [fnOn, setFnOn] = useState<Record<FunctionKey, boolean>>(() => {
    const off = seatFunctionsOff(member.seat_permissions);
    return Object.fromEntries(FUNCTION_KEYS.map((k) => [k, !off.includes(k)])) as Record<FunctionKey, boolean>;
  });
  const save = useMutation({
    mutationFn: async () => {
      const permissions: Record<string, unknown> = permissionsWithSettings(member.seat_permissions, settings, member.seat_type);
      if (dcEdit && manualMode === "chosen") permissions.dcManuals = [...chosen];
      else delete permissions.dcManuals;
      if (readOnlySeat) delete permissions.functions;
      else permissions.functions = { ...fnOn };
      return (await apiRequest("PATCH", `/api/labs/${labId}/members/${member.membership_id}/permissions`, { permissions })).json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [`/api/labs/${labId}/members`] });
      toast({ title: "Module access saved", description: `${member.name || member.email}` });
      onClose();
    },
    onError: (e: any) => toast({ title: "Module access not saved", description: apiErrorMessage(e, "Try again."), variant: "destructive" }),
  });
  const options: SeatModuleSetting[] = readOnlySeat ? ["view", "hidden"] : ["view", "edit", "hidden"];
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto" data-testid="access-dialog">
        <DialogHeader><DialogTitle>Module access for {member.name || member.email}</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">
          Hidden takes a module out of this person's menus and module list, and VeritaAssure® refuses it for them in this lab. Their own
          competency records, quizzes and documents to read and sign stay under My sign-offs.
        </p>
        {readOnlySeat && <p className="text-xs text-muted-foreground" data-testid="access-staff-note">{STAFF_SEAT_READ_ONLY_MESSAGE}</p>}
        {member.manages_lab && (
          <p className="text-xs text-muted-foreground" data-testid="access-admin-note">
            {member.name || member.email} is an admin. What you set here limits them in each module, as it would any editor; they still
            manage this lab&apos;s people and settings. Every module at Edit, every manual and every function on gives them everything again.
          </p>
        )}
        <div className="divide-y divide-border">
          {SEAT_MODULE_KEYS.map((key) => (
            <div key={key} className="py-1.5" data-testid={`access-row-${key}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm text-foreground">{SEAT_MODULE_LABELS[key]}</span>
                <div className="flex gap-1" role="radiogroup" aria-label={`${SEAT_MODULE_LABELS[key]} access`}>
                  {options.map((opt) => {
                    const on = settings[key] === opt;
                    return (
                      <button key={opt} type="button" role="radio" aria-checked={on} data-testid={`access-${key}-${opt}`}
                        onClick={() => setSettings((s) => ({ ...s, [key]: opt }))}
                        className={`px-3 py-1 rounded text-xs font-medium transition-colors ${on ? SELECTED[opt] : "bg-background border border-border text-muted-foreground hover:border-foreground"}`}>
                        {SETTING_LABEL[opt]}
                      </button>
                    );
                  })}
                </div>
              </div>
              {key === "veritapolicy" && dcEdit && (
                <div className="mt-2 rounded-md border border-border bg-muted/40 p-2 space-y-2" data-testid="access-dc-manuals">
                  <div className="text-xs font-medium text-foreground">Edit VeritaDC™ documents in</div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-foreground">
                    <label className="flex items-center gap-1.5"><input type="radio" name="dc-manuals" checked={manualMode === "all"} onChange={() => setManualMode("all")} data-testid="access-dc-all" /> Every manual</label>
                    <label className="flex items-center gap-1.5"><input type="radio" name="dc-manuals" checked={manualMode === "chosen"} onChange={() => setManualMode("chosen")} data-testid="access-dc-chosen" /> Only the manuals chosen here</label>
                  </div>
                  {manualMode === "chosen" && (
                    <>
                      <div className="max-h-48 overflow-y-auto space-y-1 pr-1">
                        {manuals.map((m) => (
                          <label key={m.id} className="flex items-center gap-2 text-xs text-foreground" style={{ paddingLeft: `${(m.depth ?? 0) * 14}px` }}>
                            <input type="checkbox" checked={chosen.has(m.id)} data-testid={`access-dc-manual-${m.id}`}
                              onChange={(e) => setChosen((c) => { const n = new Set(c); if (e.target.checked) n.add(m.id); else n.delete(m.id); return n; })} />
                            {m.name}
                          </label>
                        ))}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        A chosen manual includes its sub-manuals. Outside them this person reads approved documents as before, but can't add,
                        revise, submit, approve, reject or retire a document, or change a setting that covers the whole laboratory.
                      </p>
                      {needsManual && <p className="text-xs text-amber-700 dark:text-amber-300" data-testid="access-dc-need-one">Choose at least one manual.</p>}
                    </>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
        <div className="border-t border-border pt-3 space-y-1" data-testid="access-functions">
          <div className="text-sm font-semibold text-foreground">Functions in every module</div>
          <p className="text-xs text-muted-foreground">
            On unless you turn one off. Off takes those buttons off this person's screens, and VeritaAssure® refuses them for this
            person in this lab, in every module they can edit.
          </p>
          {readOnlySeat ? (
            <p className="text-xs text-muted-foreground" data-testid="access-functions-readonly">{FUNCTIONS_WRITER_SEAT_ONLY_MESSAGE}</p>
          ) : (
            <div className="divide-y divide-border">
              {FUNCTION_KEYS.map((k) => (
                <div key={k} className="py-1.5 flex flex-wrap items-center justify-between gap-2" data-testid={`access-fn-row-${k}`}>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm text-foreground">{FUNCTION_LABELS[k]}</div>
                    <div className="text-xs text-muted-foreground">{FUNCTION_DETAILS[k]}</div>
                  </div>
                  <div className="flex gap-1" role="radiogroup" aria-label={FUNCTION_LABELS[k]}>
                    {[true, false].map((on) => {
                      const picked = fnOn[k] === on;
                      return (
                        <button key={String(on)} type="button" role="radio" aria-checked={picked} data-testid={`access-fn-${k}-${on ? "on" : "off"}`}
                          onClick={() => setFnOn((s) => ({ ...s, [k]: on }))}
                          className={`px-3 py-1 rounded text-xs font-medium transition-colors ${picked ? (on ? SELECTED.edit : SELECTED.hidden) : "bg-background border border-border text-muted-foreground hover:border-foreground"}`}>
                          {on ? "On" : "Off"}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || needsManual} data-testid="access-save">
            {save.isPending && <Loader2 className="animate-spin mr-1" size={12} />} Save access
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
