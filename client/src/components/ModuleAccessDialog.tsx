import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { apiErrorMessage, apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { SEAT_MODULE_KEYS, SEAT_MODULE_LABELS, type SeatModuleSetting } from "@shared/schema";
import { isReadOnlySeatType, STAFF_SEAT_READ_ONLY_MESSAGE } from "@shared/seatEditRule";
import { moduleSettingsOf, permissionsWithSettings } from "@shared/moduleVisibility";

// B17: one person's module access in one lab, on the Members page: View, Edit or Hidden per module (shared/moduleVisibility.ts).
// Saves through PATCH /api/labs/:labId/members/:memberId/permissions, which writes the audit row. Owners and admins never get
// this button: they see and edit every module.
export interface AccessMember {
  membership_id: number;
  name: string | null;
  email: string;
  seat_type: string | null;
  seat_permissions?: unknown;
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
  const save = useMutation({
    mutationFn: async () => {
      const permissions = permissionsWithSettings(member.seat_permissions, settings, member.seat_type);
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
            </div>
          ))}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="access-save">
            {save.isPending && <Loader2 className="animate-spin mr-1" size={12} />} Save access
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
