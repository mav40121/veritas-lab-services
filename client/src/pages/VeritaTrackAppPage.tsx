import { useState, useMemo, useEffect } from "react";
import { labTodayIso } from "@/lib/labDate";
import { useIsReadOnly } from "@/components/SubscriptionBanner";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DecimalInput } from "@/components/ui/decimal-input";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  CheckCircle2, Plus, Download, Upload,
  ChevronDown, ChevronRight, Pencil, Trash2, CalendarDays, List, Settings, History,
  AlertTriangle, Bell, Mail, Tag, ClipboardList, Printer,
} from "lucide-react";
import { DEFAULT_TRACK_CATEGORIES, TRACK_FREQUENCIES, CATEGORY_NAME_MAX } from "@shared/veritatrackCategories";
import { useAuth } from "@/components/AuthContext";
import { ModuleHowToCard } from "@/components/ModuleHowToCard";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useToast } from "@/hooks/use-toast";
import { LabGroupsDialog, useLabGroups } from "@/components/LabGroupsDialog";

// ── Types ─────────────────────────────────────────────────────────────────────
interface Task {
  id: number;
  name: string;
  category: string;
  instrument?: string | null;
  owner?: string | null;
  owner_employee_id?: number | null;
  owner_email?: string | null;
  reminder_group_id?: number | null;
  frequency: string;
  frequency_months: number;
  frequency_days?: number | null;
  map_analyte?: string | null;
  map_field?: string | null;
  notes?: string | null;
  active: number;
  last_signoff?: Signoff | null;
  next_due?: string | null;
  status: "overdue" | "due_soon" | "current" | "not_started";
}

interface Signoff {
  id: number;
  task_id: number;
  completed_date: string;
  initials?: string | null;
  performed_by?: string | null;
  notes?: string | null;
}

interface Dashboard {
  overdue: number;
  dueThisMonth: number;
  dueSoon: number;
  current: number;
  notStarted: number;
  total: number;
  overdueItems: Task[];
  dueThisMonthItems: Task[];
  dueSoonItems: Task[];
}

// #110/#111 (Michael 2026-10-26): the built-in categories and the frequencies (Weekly added) live in
// shared/veritatrackCategories.ts; a lab's own categories come from the server (useTrackCategories).
const FREQUENCIES = TRACK_FREQUENCIES;

interface TrackCategories {
  defaults: string[];
  custom: { id: number; name: string; retired: boolean; task_count: number }[];
  active: string[];
  can_edit: boolean;
}
function useTrackCategories(trackApi: string) {
  return useQuery<TrackCategories>({
    queryKey: [`${trackApi}/categories`],
    queryFn: async () => {
      const r = await fetch(`${trackApi}/categories`, { headers: authHeaders() });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    },
  });
}
// The server answers {"error": "..."}; show that sentence, not the raw JSON.
function errorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  try { return JSON.parse(raw)?.error || raw; } catch { return raw; }
}

// ── Default task toggles ─────────────────────────────────────────────────────
const DEFAULT_TOGGLES = [
  { id: "qc_review",       label: "QC Review",                      sub: "Monthly - Chemistry, Hematology, Urinalysis" },
  { id: "pt_review",       label: "Proficiency Testing Review",      sub: "Quarterly - Chemistry, Hematology, Microbiology" },
  { id: "hipaa_training",  label: "HIPAA Training",                  sub: "Annual" },
  { id: "bbp_training",    label: "Bloodborne Pathogen Training",    sub: "Annual" },
  { id: "pipette_cal",     label: "Pipette Calibration",             sub: "Annual" },
  { id: "therm_cal",       label: "Thermometer Calibration",         sub: "Annual" },
  { id: "centrifuge_rpm",  label: "Centrifuge RPM Verification",     sub: "Annual" },
  { id: "timer_verify",    label: "Timer Verification",              sub: "Annual" },
  { id: "blood_bank_alarms", label: "Blood Bank Alarm Checks",       sub: "Quarterly - Refrigerator, Freezer, Platelet Incubator" },
  { id: "water_testing",   label: "Water Contamination Testing",     sub: "Monthly" },
] as const;

type ToggleId = typeof DEFAULT_TOGGLES[number]["id"];

// ── Toggle switch (re-used from VeritaPolicy pattern) ─────────────────────────
function Toggle({ checked, onChange, disabled }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors
        ${checked ? "bg-primary" : "bg-muted"}
        ${disabled ? "opacity-50 cursor-not-allowed" : ""}
        focus:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
    >
      <span className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${checked ? "translate-x-4" : "translate-x-0"}`} />
    </button>
  );
}

// ── Status helpers ────────────────────────────────────────────────────────────
const STATUS_ORDER: Record<Task["status"], number> = {
  overdue: 0, due_soon: 1, not_started: 2, current: 3,
};

function worstStatus(tasks: Task[]): Task["status"] {
  if (tasks.some(t => t.status === "overdue"))     return "overdue";
  if (tasks.some(t => t.status === "due_soon"))    return "due_soon";
  if (tasks.some(t => t.status === "not_started")) return "not_started";
  return "current";
}

function statusBg(status: Task["status"]): string {
  switch (status) {
    case "overdue":     return "bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300";
    case "due_soon":    return "bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300";
    case "current":     return "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300";
    case "not_started": return "bg-muted text-muted-foreground";
  }
}

function statusLabel(status: Task["status"]): string {
  switch (status) {
    case "overdue":     return "Overdue";
    case "due_soon":    return "Due Soon";
    case "current":     return "Current";
    case "not_started": return "Not Started";
  }
}

function statusDot(status: Task["status"]): string {
  switch (status) {
    case "overdue":     return "bg-red-500";
    case "due_soon":    return "bg-amber-400";
    case "current":     return "bg-emerald-400";
    case "not_started": return "bg-muted-foreground/40";
  }
}

function fmtDate(d?: string | null): string {
  if (!d) return "-";
  const [y, m, day] = d.split("-");
  return `${m}/${day}/${y}`;
}

function daysLabel(next_due?: string | null): string {
  if (!next_due) return "";
  // Date-only diff (both at UTC midnight) so a task reads "Due today" on its
  // actual due date rather than "1d overdue" in a US (negative-offset) timezone.
  const todayStr = labTodayIso();
  const diff = Math.round((Date.parse(next_due + "T00:00:00Z") - Date.parse(todayStr + "T00:00:00Z")) / 86400000);
  if (diff < 0)  return `${-diff}d overdue`;
  if (diff === 0) return "Due today";
  return `in ${diff}d`;
}

function sortTasks(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => {
    const so = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
    if (so !== 0) return so;
    // Within same status, sort by due date ascending (soonest first)
    const da = a.next_due ? new Date(a.next_due).getTime() : Infinity;
    const db = b.next_due ? new Date(b.next_due).getTime() : Infinity;
    return da - db;
  });
}

// ── Sign-off dialog ───────────────────────────────────────────────────────────
// Multi-Lab Tier 2 (2026-06-07 hotfix): tasksKey + dashKey passed in from
// the page-level scope so the cache invalidation on success refreshes
// the actual lab-scoped list query, not the unscoped legacy key.
function SignoffDialog({ task, onDone, tasksKey, dashKey }: {
  task: Task; onDone: () => void; tasksKey: string; dashKey: string;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(labTodayIso());
  const [initials, setInitials] = useState("");
  const [performer, setPerformer] = useState("");
  const [notes, setNotes] = useState("");

  const mut = useMutation({
    mutationFn: async () => {
      const r = await fetch(`${API_BASE}/api/veritatrack/tasks/${task.id}/signoff`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ completed_date: date, initials, performed_by: performer, notes }),
      });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    onSuccess: (data: any) => {
      qc.invalidateQueries({ queryKey: [tasksKey] });
      qc.invalidateQueries({ queryKey: [dashKey] });
      setOpen(false);
      onDone();
      // Surface the VeritaMap write-back result so a failed map update is never
      // silent (an imported cal-ver task whose map link is broken, or whose
      // analyte name no longer matches, records the sign-off but leaves the map
      // red). See applyMapSignoffWriteback on the server.
      const ms = data?.map_sync;
      if (ms?.warning) {
        toast({ title: "Sign-off saved, map not updated", description: ms.warning, variant: "destructive" });
      } else if (ms?.linked && ms.updated > 0) {
        toast({ title: "Sign-off saved", description: "The linked VeritaMap date was updated to your completion date." });
      }
    },
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" className="h-6 text-[11px] px-2 shrink-0" data-testid="signoff-button">
          <CheckCircle2 size={10} className="mr-1" />
          Sign Off
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-sm">Sign Off: {task.name}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 mt-2">
          <div>
            <label className="text-xs text-muted-foreground font-medium block mb-1">Completion Date *</label>
            <Input type="date" value={date} onChange={e => setDate(e.target.value)} className="h-8 text-sm" data-testid="signoff-date" />
          </div>
          <div>
            <label className="text-xs text-muted-foreground font-medium block mb-1">Initials</label>
            <Input placeholder="e.g. MV" value={initials} onChange={e => setInitials(e.target.value)} className="h-8 text-sm" data-testid="signoff-initials" />
          </div>
          <div>
            <label className="text-xs text-muted-foreground font-medium block mb-1">Performed By</label>
            <Input placeholder="Name" value={performer} onChange={e => setPerformer(e.target.value)} className="h-8 text-sm" data-testid="signoff-performer" />
          </div>
          <div>
            <label className="text-xs text-muted-foreground font-medium block mb-1">Notes</label>
            <Input placeholder="Optional" value={notes} onChange={e => setNotes(e.target.value)} className="h-8 text-sm" data-testid="signoff-notes" />
          </div>
          <Button className="w-full" disabled={!date || mut.isPending} onClick={() => mut.mutate()} data-testid="signoff-save">
            {mut.isPending ? "Saving..." : "Save Sign-Off"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Task form dialog ──────────────────────────────────────────────────────────
// Multi-Lab Tier 2 (2026-06-07 hotfix): trackApi + tasksKey + dashKey passed
// from the page-level scope. New tasks are POSTed to the LAB-SCOPED endpoint
// when activeLabId is set so the row lands with lab_id=activeLabId. The
// unscoped POST (with no labId) used to write lab_id = users.lab_id, which
// silently sent the new task to the user's primary lab even when they were
// viewing a secondary lab. The cache invalidation also targets the
// lab-scoped query key now so the list actually refreshes.
function TaskFormDialog({ trigger, existing, onDone, trackApi, tasksKey, dashKey }: {
  trigger: React.ReactNode; existing?: Task; onDone: () => void;
  trackApi: string; tasksKey: string; dashKey: string;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(existing?.name || "");
  const [category, setCategory] = useState(existing?.category || "Other");
  const [instrument, setInstrument] = useState(existing?.instrument || "");
  const [owner, setOwner] = useState(existing?.owner || "");
  const [ownerEmployeeId, setOwnerEmployeeId] = useState<number | null>(existing?.owner_employee_id ?? null);
  const [ownerEmail, setOwnerEmail] = useState(existing?.owner_email || "");
  const [reminderGroupId, setReminderGroupId] = useState<number | null>(existing?.reminder_group_id ?? null);
  const { data: labGroups } = useLabGroups(trackApi);
  // A task keeps a group retired after it was set; nothing else offers a retired group.
  const groupOptions = (labGroups?.groups || []).filter(g => !g.retired || g.id === reminderGroupId);
  const [staff, setStaff] = useState<{ id: number; first_name?: string; last_name?: string }[]>([]);
  const [frequency, setFrequency] = useState(existing?.frequency || "Monthly");
  const [notes, setNotes] = useState(existing?.notes || "");
  const { data: cats } = useTrackCategories(trackApi);
  // Offer the built-ins and the lab's active categories; keep a task's current category in the list even when the
  // lab has since retired it, so editing the task does not force a change.
  const categoryOptions = useMemo(() => {
    const list = cats?.active?.length ? [...cats.active] : [...DEFAULT_TRACK_CATEGORIES];
    if (category && !list.includes(category)) list.push(category);
    return list;
  }, [cats, category]);
  const retiredNames = useMemo(() => new Set((cats?.custom || []).filter(c => c.retired).map(c => c.name)), [cats]);

  // #51: owner is chosen from the built VeritaStaff roster. Fetch it when the
  // dialog opens (lab-scoped when a lab is active, legacy otherwise).
  useEffect(() => {
    if (!open) return;
    // ?names=1: a Staff login who may edit tasks needs coworkers' names here, and gets only those (Michael Q182 = 1).
    const staffApi = trackApi.replace(/veritatrack$/, "staff/employees");
    fetch(`${staffApi}?names=1`, { headers: authHeaders() })
      .then(r => (r.ok ? r.json() : []))
      .then(d => setStaff(Array.isArray(d) ? d : (d?.employees || [])))
      .catch(() => setStaff([]));
  }, [open, trackApi]);

  const mut = useMutation({
    mutationFn: async () => {
      // PUT for edit still hits the unscoped endpoint (no scoped PUT exists
      // server-side yet). The unscoped PUT updates by task id and is
      // safe because existing tasks already carry the right lab_id.
      const url = existing
        ? `${API_BASE}/api/veritatrack/tasks/${existing.id}`
        : `${trackApi}/tasks`;
      const r = await fetch(url, {
        method: existing ? "PUT" : "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ name, category, instrument: instrument || null, owner: owner || null, owner_employee_id: ownerEmployeeId, owner_email: ownerEmail || null, reminder_group_id: reminderGroupId, frequency, notes: notes || null }),
      });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [tasksKey] });
      qc.invalidateQueries({ queryKey: [dashKey] });
      setOpen(false);
      onDone();
    },
  });

  return (
    <Dialog open={open} onOpenChange={o => {
      setOpen(o);
      if (o && existing) {
        setName(existing.name); setCategory(existing.category);
        setInstrument(existing.instrument || ""); setOwner(existing.owner || "");
        setOwnerEmployeeId(existing.owner_employee_id ?? null); setOwnerEmail(existing.owner_email || "");
        setReminderGroupId(existing.reminder_group_id ?? null);
        setFrequency(existing.frequency); setNotes(existing.notes || "");
      }
    }}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-sm">{existing ? "Edit Task" : "New Task"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 mt-2">
          <div>
            <label className="text-xs text-muted-foreground font-medium block mb-1">Task Name *</label>
            <Input placeholder="e.g. Calibration Verification - Sodium" value={name} onChange={e => setName(e.target.value)} className="h-8 text-sm" />
          </div>
          <div>
            <label className="text-xs text-muted-foreground font-medium block mb-1">Category</label>
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger className="h-8 text-sm" data-testid="task-category"><SelectValue /></SelectTrigger>
              <SelectContent>
                {categoryOptions.map(c => <SelectItem key={c} value={c}>{retiredNames.has(c) ? `${c} (retired)` : c}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-xs text-muted-foreground font-medium block mb-1">Instrument / Serial</label>
              <Input placeholder="e.g. Vista 1 - SN12345" value={instrument} onChange={e => setInstrument(e.target.value)} className="h-8 text-sm" />
            </div>
            <div>
              <label className="text-xs text-muted-foreground font-medium block mb-1">Owner</label>
              <Select value={ownerEmployeeId != null ? String(ownerEmployeeId) : "none"} onValueChange={(v) => {
                if (v === "none") { setOwnerEmployeeId(null); setOwner(""); return; }
                const emp = staff.find(s => String(s.id) === v);
                setOwnerEmployeeId(emp ? emp.id : null);
                setOwner(emp ? `${emp.first_name || ""} ${emp.last_name || ""}`.trim() : "");
              }}>
                <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Select staff" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Unassigned</SelectItem>
                  {staff.map(s => <SelectItem key={s.id} value={String(s.id)}>{`${s.last_name || ""}, ${s.first_name || ""}`.replace(/^,\s*|,\s*$/g, "").trim() || `Staff ${s.id}`}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div>
            <label className="text-xs text-muted-foreground font-medium block mb-1">Owner email (for reminders)</label>
            <Input placeholder="owner@lab.org" value={ownerEmail} onChange={e => setOwnerEmail(e.target.value)} className="h-8 text-sm" />
            <p className="text-[11px] text-muted-foreground mt-1">Used when reminders are set to notify only the task owner.</p>
          </div>
          {groupOptions.length > 0 && (
            <div>
              <label className="text-xs text-muted-foreground font-medium block mb-1">Reminder group</label>
              <Select value={reminderGroupId != null ? String(reminderGroupId) : "none"} onValueChange={v => setReminderGroupId(v === "none" ? null : Number(v))}>
                <SelectTrigger className="h-8 text-sm" data-testid="task-reminder-group"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No group</SelectItem>
                  {groupOptions.map(g => <SelectItem key={g.id} value={String(g.id)}>{g.retired ? `${g.name} (retired)` : g.name}</SelectItem>)}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground mt-1">Everyone in the group gets this task's reminders.</p>
            </div>
          )}
          <div>
            <label className="text-xs text-muted-foreground font-medium block mb-1">Frequency</label>
            <Select value={frequency} onValueChange={setFrequency}>
              <SelectTrigger className="h-8 text-sm" data-testid="task-frequency"><SelectValue /></SelectTrigger>
              <SelectContent>
                {FREQUENCIES.map(f => <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <label className="text-xs text-muted-foreground font-medium block mb-1">Notes</label>
            <Input placeholder="Optional" value={notes} onChange={e => setNotes(e.target.value)} className="h-8 text-sm" />
          </div>
          {mut.isError && <p className="text-xs text-destructive" data-testid="task-form-error">{errorText(mut.error)}</p>}
          <Button className="w-full" disabled={!name || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending ? "Saving..." : existing ? "Save Changes" : "Add Task"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── #110: the lab's own categories (owners and admins) ───────────────────────
function CategoryManagerDialog({ trackApi, tasksKey, dashKey }: { trackApi: string; tasksKey: string; dashKey: string }) {
  const qc = useQueryClient();
  const { data: cats } = useTrackCategories(trackApi);
  const [newName, setNewName] = useState("");
  const [editId, setEditId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const send = useMutation({
    mutationFn: async (req: { method: "POST" | "PUT"; path: string; body: unknown }) => {
      const r = await fetch(`${trackApi}/categories${req.path}`, {
        method: req.method,
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify(req.body),
      });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    onSuccess: (data) => {
      qc.setQueryData([`${trackApi}/categories`], data);
      qc.invalidateQueries({ queryKey: [tasksKey] });
      qc.invalidateQueries({ queryKey: [dashKey] });
      setNewName(""); setEditId(null);
    },
  });
  if (!cats?.can_edit) return null;
  return (
    <Dialog onOpenChange={() => { send.reset(); setEditId(null); }}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" className="h-8 text-xs gap-1" data-testid="track-categories-button" title="Add, rename or retire this lab's task categories">
          <Tag size={12} /> Categories
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="text-sm">Task categories</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 mt-1 text-sm">
          <div>
            <p className="text-xs font-medium text-muted-foreground mb-1">Your lab's categories</p>
            {cats.custom.length === 0 && <p className="text-xs text-muted-foreground">None yet. Add one below.</p>}
            <ul className="space-y-1.5">
              {cats.custom.map(c => (
                <li key={c.id} className="flex items-center gap-2" data-testid={`track-category-row-${c.id}`}>
                  {editId === c.id ? (
                    <>
                      <Input value={editName} maxLength={CATEGORY_NAME_MAX} onChange={e => setEditName(e.target.value)} className="h-7 text-sm flex-1" data-testid="track-category-rename-input" />
                      <Button size="sm" className="h-7 text-xs" disabled={send.isPending || !editName.trim()}
                        onClick={() => send.mutate({ method: "PUT", path: `/${c.id}`, body: { name: editName } })} data-testid="track-category-rename-save">Save</Button>
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setEditId(null)}>Cancel</Button>
                    </>
                  ) : (
                    <>
                      <span className={`flex-1 ${c.retired ? "text-muted-foreground line-through" : ""}`}>{c.name}</span>
                      <span className="text-[11px] text-muted-foreground">{c.task_count} task{c.task_count === 1 ? "" : "s"}{c.retired ? ", retired" : ""}</span>
                      {!c.retired && <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setEditId(c.id); setEditName(c.name); send.reset(); }} data-testid="track-category-rename">Rename</Button>}
                      <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={send.isPending}
                        onClick={() => send.mutate({ method: "PUT", path: `/${c.id}`, body: { retired: !c.retired } })}
                        data-testid={c.retired ? "track-category-restore" : "track-category-retire"} data-fn={c.retired ? undefined : "delete"}>{c.retired ? "Restore" : "Retire"}</Button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </div>
          <div className="flex items-center gap-2">
            <Input placeholder="New category, e.g. Safety Inspections" value={newName} maxLength={CATEGORY_NAME_MAX}
              onChange={e => setNewName(e.target.value)} className="h-8 text-sm flex-1" data-testid="track-category-new"
              onKeyDown={e => { if (e.key === "Enter" && newName.trim()) send.mutate({ method: "POST", path: "", body: { name: newName } }); }} />
            <Button size="sm" className="h-8 text-xs gap-1" disabled={send.isPending || !newName.trim()}
              onClick={() => send.mutate({ method: "POST", path: "", body: { name: newName } })} data-testid="track-category-add"><Plus size={12} />Add</Button>
          </div>
          {send.isError && <p className="text-xs text-destructive" data-testid="track-category-error">{errorText(send.error)}</p>}
          <p className="text-[11px] text-muted-foreground">
            Renaming moves this lab's tasks to the new name. A retired category stays on the tasks that use it but is no longer offered for new tasks.
          </p>
          <div>
            <p className="text-xs font-medium text-muted-foreground mb-1">Built-in categories (always available)</p>
            <div className="flex flex-wrap gap-1">
              {cats.defaults.map(d => <Badge key={d} variant="secondary" className="text-[11px] font-normal">{d}</Badge>)}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Compact task row (inside accordion) ───────────────────────────────────────
// Wave B3 (2026-06-12): per-task audit trail. Surveyor-facing record of every
// lifecycle event, especially sign-off deletions, which otherwise vanish.
interface AuditEvent {
  id: number;
  event: string;
  detail: string | null;
  at: string;
  by_name: string | null;
}
const AUDIT_LABELS: Record<string, string> = {
  task_created: "Task created",
  task_updated: "Task edited",
  task_deactivated: "Task removed",
  signoff_recorded: "Sign-off recorded",
  signoff_deleted: "Sign-off deleted (before the void rule)",
  signoff_voided: "Sign-off voided",
};
function HistoryDialog({ task }: { task: Task }) {
  const [open, setOpen] = useState(false);
  const { data: events, isLoading } = useQuery<AuditEvent[]>({
    queryKey: [`/api/veritatrack/tasks/${task.id}/audit`],
    enabled: open,
    queryFn: async () => {
      const r = await fetch(`${API_BASE}/api/veritatrack/tasks/${task.id}/audit`, { headers: authHeaders() });
      if (!r.ok) throw new Error("audit failed");
      return r.json();
    },
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="ghost" className="h-6 w-6 p-0" title="History"><History size={10} /></Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>History: {task.name}</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">
          Append-only audit trail of this task's changes, sign-offs and voids, kept since June 12, 2026. Every sign-off for this task, older ones included, is on the Sign-off log.
        </p>
        <div className="max-h-80 overflow-y-auto divide-y divide-border/50">
          {isLoading ? (
            <p className="text-sm text-muted-foreground py-4">Loading...</p>
          ) : !events || events.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4">No recorded events yet.</p>
          ) : events.map(e => {
            const isDelete = e.event === "signoff_deleted" || e.event === "signoff_voided" || e.event === "task_deactivated";
            return (
              <div key={e.id} className="py-2 flex items-start gap-2 text-xs">
                <span className={`mt-0.5 w-2 h-2 rounded-full shrink-0 ${isDelete ? "bg-red-500" : "bg-emerald-500"}`} />
                <div className="flex-1 min-w-0">
                  <div className="font-medium text-foreground">{AUDIT_LABELS[e.event] || e.event}</div>
                  {e.detail && <div className="text-muted-foreground">{e.detail}</div>}
                  <div className="text-[10px] text-muted-foreground">
                    {new Date(e.at).toLocaleString()}{e.by_name ? ` by ${e.by_name}` : ""}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CompactTaskRow({ task, onRefresh, trackApi, tasksKey, dashKey }: {
  task: Task; onRefresh: () => void; trackApi: string; tasksKey: string; dashKey: string;
}) {
  // #84 Phase 3: signing off a task is recording work (open to staff); editing
  // or deleting the task is setup.
  const isReadOnly = useIsReadOnly("veritatrack");
  const qc = useQueryClient();

  const deleteTask = useMutation({
    mutationFn: async () => {
      // Check r.ok so a failed delete (403 seat/plan gate, 404) does not run
      // onSuccess and report success while the task is still present.
      const r = await fetch(`${API_BASE}/api/veritatrack/tasks/${task.id}`, { method: "DELETE", headers: authHeaders() });
      if (!r.ok) throw new Error(await r.text().catch(() => `HTTP ${r.status}`));
    },
    onSuccess: () => {
      // Multi-Lab hotfix (2026-06-07): invalidate the scoped keys so the
      // active lab's list/dashboard refresh, not just the legacy unscoped key.
      qc.invalidateQueries({ queryKey: [tasksKey] });
      qc.invalidateQueries({ queryKey: [dashKey] });
    },
  });

  const isOverdue = task.status === "overdue";
  const isDueSoon = task.status === "due_soon";
  const { data: labGroups } = useLabGroups(trackApi);
  const reminderGroup = task.reminder_group_id ? labGroups?.groups.find(g => g.id === task.reminder_group_id) : null;

  return (
    <div className={`flex items-center gap-3 px-4 py-2.5 border-b border-border/50 last:border-0 text-xs group
      ${isOverdue ? "bg-red-50/50 dark:bg-red-950/10" : isDueSoon ? "bg-amber-50/50 dark:bg-amber-950/10" : ""}`}>

      {/* Status dot */}
      <span className={`w-2 h-2 rounded-full shrink-0 ${statusDot(task.status)}`} />

      {/* Task name + instrument */}
      <div className="flex-1 min-w-0">
        <span className="font-medium text-foreground truncate block">{task.name}</span>
        {task.instrument && (
          <span className="text-[10px] text-muted-foreground">{task.instrument}</span>
        )}
        {reminderGroup && (
          <span className="text-[10px] text-muted-foreground block" data-testid="task-group-label">Reminders: {reminderGroup.name}</span>
        )}
      </div>

      {/* Last performed */}
      <div className="text-right w-24 shrink-0">
        <div className="text-[10px] text-muted-foreground">Last performed</div>
        <div className={`font-medium ${isOverdue ? "text-red-600 dark:text-red-400" : "text-foreground"}`}>
          {fmtDate(task.last_signoff?.completed_date)}
        </div>
      </div>

      {/* Due next */}
      <div className="text-right w-24 shrink-0">
        <div className="text-[10px] text-muted-foreground">Due next</div>
        <div className={`font-medium ${isOverdue ? "text-red-600 dark:text-red-400" : isDueSoon ? "text-amber-600 dark:text-amber-400" : "text-foreground"}`}>
          {task.next_due ? fmtDate(task.next_due) : "-"}
        </div>
        {task.next_due && (
          <div className={`text-[10px] ${isOverdue ? "text-red-500" : isDueSoon ? "text-amber-500" : "text-muted-foreground"}`}>
            {daysLabel(task.next_due)}
          </div>
        )}
      </div>

      {/* Actions */}
      <div className="flex items-center gap-1 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
        <SignoffDialog task={task} onDone={onRefresh} tasksKey={tasksKey} dashKey={dashKey} />
        <HistoryDialog task={task} />
        {!isReadOnly && <TaskFormDialog
          trigger={<Button size="sm" variant="ghost" className="h-6 w-6 p-0"><Pencil size={10} /></Button>}
          existing={task}
          onDone={onRefresh}
          trackApi={trackApi}
          tasksKey={tasksKey}
          dashKey={dashKey}
        />}
        {!isReadOnly && <ConfirmDialog
          title="Remove Task?"
          message={`Remove "${task.name}" from the active list? Its sign-off history stays on the Sign-off log, where the task is marked Removed.`}
          confirmLabel="Remove"
          onConfirm={() => deleteTask.mutate()}
        >
          <Button size="sm" variant="ghost" className="h-6 w-6 p-0 text-muted-foreground hover:text-red-500" title="Remove task" aria-label="Remove task" data-testid="task-remove-button" data-fn="delete">
            <Trash2 size={10} />
          </Button>
        </ConfirmDialog>}
      </div>

      {/* Sign off always visible on overdue/due_soon */}
      {(isOverdue || isDueSoon) && (
        <div className="shrink-0 group-hover:hidden">
          <SignoffDialog task={task} onDone={onRefresh} tasksKey={tasksKey} dashKey={dashKey} />
        </div>
      )}
    </div>
  );
}

// ── Group accordion ───────────────────────────────────────────────────────────
function GroupAccordion({ category, tasks, onRefresh, defaultOpen, trackApi, tasksKey, dashKey }: {
  category: string;
  tasks: Task[];
  onRefresh: () => void;
  defaultOpen?: boolean;
  trackApi: string;
  tasksKey: string;
  dashKey: string;
}) {
  const [open, setOpen] = useState(defaultOpen ?? false);
  const sorted = useMemo(() => sortTasks(tasks), [tasks]);
  const worst = worstStatus(tasks);
  const overdueCt  = tasks.filter(t => t.status === "overdue").length;
  const dueSoonCt  = tasks.filter(t => t.status === "due_soon").length;
  const notStarted = tasks.filter(t => t.status === "not_started").length;

  return (
    <div className="rounded-xl border border-border bg-card overflow-hidden">
      {/* Group header */}
      <button
        className="w-full flex items-center gap-3 px-4 py-3 hover:bg-muted/30 transition-colors text-left"
        onClick={() => setOpen(o => !o)}
      >
        {open ? <ChevronDown size={14} className="text-muted-foreground shrink-0" /> : <ChevronRight size={14} className="text-muted-foreground shrink-0" />}

        <span className="font-semibold text-sm text-foreground flex-1">{category}</span>

        {/* Summary chips */}
        <div className="flex items-center gap-2 text-[11px]">
          {overdueCt > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300 font-semibold">
              {overdueCt} overdue
            </span>
          )}
          {dueSoonCt > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 font-semibold">
              {dueSoonCt} due soon
            </span>
          )}
          {notStarted > 0 && overdueCt === 0 && dueSoonCt === 0 && (
            <span className="px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
              {notStarted} not started
            </span>
          )}
          {overdueCt === 0 && dueSoonCt === 0 && notStarted === 0 && (
            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300 font-semibold">
              All current
            </span>
          )}
          <span className="text-muted-foreground">{tasks.length} task{tasks.length !== 1 ? "s" : ""}</span>
        </div>

        {/* Worst status badge */}
        <Badge className={`text-[10px] px-2 py-0 border-0 shrink-0 ${statusBg(worst)}`}>
          {statusLabel(worst)}
        </Badge>
      </button>

      {/* Task rows */}
      {open && (
        <div className="border-t border-border">
          {/* Column headers */}
          <div className="flex items-center gap-3 px-4 py-1.5 bg-muted/30 text-[10px] font-semibold text-muted-foreground uppercase tracking-widest border-b border-border/50">
            <span className="w-2 shrink-0" />
            <span className="flex-1">Task</span>
            <span className="w-24 text-right shrink-0">Last Performed</span>
            <span className="w-24 text-right shrink-0">Due Next</span>
            <span className="w-24 shrink-0" />
          </div>
          {sorted.map(t => (
            <CompactTaskRow key={t.id} task={t} onRefresh={onRefresh} trackApi={trackApi} tasksKey={tasksKey} dashKey={dashKey} />
          ))}
        </div>
      )}
    </div>
  );
}

// ── Calendar view ─────────────────────────────────────────────────────────────
function CalendarView({ tasks }: { tasks: Task[] }) {
  const now = new Date();
  const [viewYear, setViewYear] = useState(now.getFullYear());
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const toggle = (idx: number) => setExpanded(e => ({ ...e, [idx]: !e[idx] }));
  const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const dueLabel = (d?: string | null) => { if (!d) return ""; const dt = new Date(d); return isNaN(dt.getTime()) ? "" : dt.toLocaleDateString("en-US", { month: "short", day: "numeric" }); };

  const byMonth = useMemo(() => {
    const m: Record<number, Task[]> = {};
    for (let i = 0; i < 12; i++) m[i] = [];
    for (const t of tasks) {
      if (!t.next_due) continue;
      const d = new Date(t.next_due);
      if (d.getFullYear() === viewYear) m[d.getMonth()].push(t);
    }
    return m;
  }, [tasks, viewYear]);

  return (
    <div>
      <div className="flex items-center gap-3 mb-4">
        <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => setViewYear(y => y - 1)}>&larr;</Button>
        <span className="font-semibold text-sm">{viewYear}</span>
        <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => setViewYear(y => y + 1)}>&rarr;</Button>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
        {MONTHS.map((month, idx) => {
          const monthTasks = byMonth[idx] || [];
          const isCurrentMonth = idx === now.getMonth() && viewYear === now.getFullYear();
          const overdueCt = monthTasks.filter(t => t.status === "overdue").length;
          const dueSoonCt = monthTasks.filter(t => t.status === "due_soon").length;
          const isExpanded = !!expanded[idx];
          const hasMore = monthTasks.length > 3;
          const shown = isExpanded ? monthTasks : monthTasks.slice(0, 3);
          return (
            <div
              key={month}
              onClick={() => hasMore && toggle(idx)}
              className={`rounded-xl border p-3 ${isCurrentMonth ? "border-primary/50 bg-primary/5" : "border-border bg-card"} ${hasMore ? "cursor-pointer hover:border-primary/40 transition-colors" : ""}`}
              data-testid={`vt-month-${idx}`}
            >
              <div className="flex items-center justify-between mb-2">
                <span className={`text-sm font-semibold ${isCurrentMonth ? "text-primary" : "text-foreground"}`}>{month}</span>
                <span className="flex items-center gap-1">
                  {monthTasks.length > 0 && <span className="text-[10px] text-muted-foreground">{monthTasks.length}</span>}
                  {hasMore && (isExpanded ? <ChevronDown size={12} className="text-muted-foreground" /> : <ChevronRight size={12} className="text-muted-foreground" />)}
                </span>
              </div>
              {monthTasks.length === 0 ? (
                <p className="text-[10px] text-muted-foreground italic">Nothing due</p>
              ) : (
                <div className="space-y-1">
                  {overdueCt > 0 && <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-red-500 shrink-0" /><span className="text-[10px] text-red-600 dark:text-red-400">{overdueCt} overdue</span></div>}
                  {dueSoonCt > 0 && <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" /><span className="text-[10px] text-amber-700 dark:text-amber-300">{dueSoonCt} due soon</span></div>}
                  {shown.map(t => (
                    <div key={t.id} className="flex items-center gap-1">
                      <span className={`w-2 h-2 rounded-full shrink-0 ${statusDot(t.status)}`} />
                      <span className="text-[10px] text-muted-foreground truncate flex-1">{t.name}</span>
                      {isExpanded && dueLabel(t.next_due) && <span className="text-[9px] text-muted-foreground/70 shrink-0">{dueLabel(t.next_due)}</span>}
                    </div>
                  ))}
                  {hasMore && (
                    <button
                      onClick={(e) => { e.stopPropagation(); toggle(idx); }}
                      className="text-[10px] text-primary hover:underline"
                    >
                      {isExpanded ? "Show less" : `+${monthTasks.length - 3} more`}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Sign-off log (Michael 2026-11-09) ─────────────────────────────────────────
// Every sign-off the lab has recorded: removed tasks, voided sign-offs and, from the audit trail, sign-offs deleted
// before they could be voided (server/veritatrackSignoffLog.ts). The server decides who may read it (the task detail's
// reach); a refusal shows its sentence here. Voiding needs VeritaTrack edit, as deleting did.
interface SignoffLogRow {
  key: string;
  entry: "recorded" | "voided" | "deleted_before_void_rule";
  entry_label: string;
  signoff_id: number | null;
  task_id: number | null;
  task_name: string | null;
  category: string | null;
  frequency: string | null;
  task_state: "Active" | "Removed" | null;
  completed_date: string | null;
  performed_by: string | null;
  initials: string | null;
  notes: string | null;
  recorded_by: string | null;
  recorded_at: string | null;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
}
interface SignoffLogData {
  lab: { id: number; name: string; clia: string; time_zone: string };
  today: string;
  counts: { rows: number; recorded: number; voided: number; deleted_before_void_rule: number };
  rows: SignoffLogRow[];
  tasks: { id: number; name: string; category: string; active: boolean }[];
  categories: string[];
}

// The server sends lab-local "YYYY-MM-DD HH:MM".
function fmtStamp(s?: string | null): string {
  if (!s) return "";
  const [d, t] = s.split(" ");
  return `${fmtDate(d)}${t ? ` ${t}` : ""}`;
}
function refusalText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  try { const j = JSON.parse(raw); return j?.message || j?.error || raw; } catch { return raw; }
}
function voidLine(r: SignoffLogRow): string {
  if (r.entry === "voided") return `Voided ${fmtStamp(r.voided_at)}${r.voided_by ? ` by ${r.voided_by}` : ""}. Reason: ${r.void_reason ?? ""}`;
  if (r.entry === "deleted_before_void_rule") return `Deleted ${fmtStamp(r.deleted_at)}${r.deleted_by ? ` by ${r.deleted_by}` : ""}, before sign-offs could be voided. Taken from the audit trail.`;
  return "";
}

// Printed page styles: black on white, whatever the screen theme.
const LOG_P = {
  page: { color: "#000", background: "#fff", fontFamily: "Calibri, Arial, sans-serif", fontSize: "10px" } as const,
  h1: { fontSize: "16px", fontWeight: 700, margin: 0, color: "#000" } as const,
  sub: { fontSize: "10px", margin: "2px 0 6px", color: "#000" } as const,
  table: { width: "100%", borderCollapse: "collapse" as const, tableLayout: "fixed" as const, color: "#000" },
  th: { border: "1px solid #555", padding: "2px 3px", fontWeight: 700, textAlign: "left" as const, fontSize: "9px", background: "#eee", color: "#000" },
  td: { border: "1px solid #555", padding: "2px 3px", textAlign: "left" as const, fontSize: "9px", color: "#000", wordBreak: "break-word" as const, verticalAlign: "top" as const },
  line: { fontSize: "9px", margin: "4px 0 0", color: "#000" } as const,
};

function EntryBadge({ r }: { r: SignoffLogRow }) {
  if (r.entry === "voided") {
    return <Badge className="text-[10px] px-1.5 py-0 border-0 bg-muted text-muted-foreground" data-testid="log-voided-badge">Voided</Badge>;
  }
  if (r.entry === "deleted_before_void_rule") {
    return <Badge className="text-[10px] px-1.5 py-0 border-0 bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300" data-testid="log-deleted-badge">Deleted before the void rule</Badge>;
  }
  return <Badge className="text-[10px] px-1.5 py-0 border-0 bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">Recorded</Badge>;
}
function RemovedBadge({ r }: { r: SignoffLogRow }) {
  if (r.task_state !== "Removed") return null;
  return <Badge variant="outline" className="text-[10px] px-1.5 py-0 ml-1 text-muted-foreground" data-testid="log-removed-badge">Removed</Badge>;
}

function SignoffLogPanel({ activeLabId, isReadOnly, tasksKey, dashKey }: {
  activeLabId: number | null; isReadOnly: boolean; tasksKey: string; dashKey: string;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [taskId, setTaskId] = useState("all");
  const [category, setCategory] = useState("all");
  const [voidFor, setVoidFor] = useState<SignoffLogRow | null>(null);
  const [reason, setReason] = useState("");
  const [exporting, setExporting] = useState(false);
  const logPath = `/api/labs/${activeLabId}/veritatrack/signoff-log`;
  const params = useMemo(() => {
    const p = new URLSearchParams();
    if (from) p.set("from", from);
    if (to) p.set("to", to);
    if (taskId !== "all") p.set("task_id", taskId);
    if (category !== "all") p.set("category", category);
    return p.toString();
  }, [from, to, taskId, category]);

  const { data, isLoading, error } = useQuery<SignoffLogData>({
    queryKey: [logPath, params],
    enabled: !!activeLabId,
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: async () => {
      const r = await fetch(`${API_BASE}${logPath}${params ? `?${params}` : ""}`, { headers: authHeaders() });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
  });

  const voidMut = useMutation({
    mutationFn: async (row: SignoffLogRow) => {
      const r = await fetch(`${API_BASE}/api/veritatrack/signoffs/${row.signoff_id}/void`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reason.trim() }),
      });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    onSuccess: (_d, row) => {
      qc.invalidateQueries({ queryKey: [logPath] });
      qc.invalidateQueries({ queryKey: [tasksKey] });
      qc.invalidateQueries({ queryKey: [dashKey] });
      qc.invalidateQueries({ queryKey: [`/api/labs/${activeLabId}/veritatrack/worklist`] });
      qc.invalidateQueries({ queryKey: [`/api/veritatrack/tasks/${row.task_id}/audit`] });
      setVoidFor(null);
      toast({ title: "Sign-off voided", description: "It stays on the Sign-off log with your reason and no longer counts toward the task's due date." });
    },
    onError: (e) => toast({ title: "Could not void the sign-off", description: errorText(e), variant: "destructive" }),
  });

  const exportExcel = async () => {
    setExporting(true);
    try {
      const r = await fetch(`${API_BASE}${logPath}/excel${params ? `?${params}` : ""}`, { headers: authHeaders() });
      if (!r.ok) { toast({ title: "Could not export the sign-off log", description: refusalText(new Error(await r.text())), variant: "destructive" }); return; }
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `VeritaTrack_Signoff_Log_${data?.today ?? labTodayIso()}.xlsx`;
      a.click(); URL.revokeObjectURL(url);
    } finally { setExporting(false); }
  };

  if (!activeLabId) {
    return <p className="text-sm text-muted-foreground py-8 text-center">Choose a lab to see its sign-off log.</p>;
  }
  const rows = data?.rows ?? [];
  const filtersOn = !!(from || to || taskId !== "all" || category !== "all");
  const filterText = [
    from || to ? `Completed ${from ? fmtDate(from) : "any date"} to ${to ? fmtDate(to) : "any date"}` : "All dates",
    taskId !== "all" ? `Task: ${data?.tasks.find(t => String(t.id) === taskId)?.name ?? ""}` : "All tasks",
    category !== "all" ? `Category: ${category}` : "All categories",
  ].join(" | ");

  return (
    <div data-testid="signoff-log-panel">
      {/* While the log is open, printing runs landscape; index.css prints only #compliance-print-area. */}
      <style>{"@media print { @page { size: letter landscape; margin: 0.35in; } header, footer { display: none !important; } .min-h-screen { min-height: 0 !important; } }"}</style>

      <div className="rounded-xl border border-border bg-card p-4 mb-4">
        <div className="flex items-start justify-between gap-3 flex-wrap mb-3">
          <div className="min-w-0">
            <h2 className="font-semibold text-sm text-foreground flex items-center gap-2"><ClipboardList size={14} className="text-primary" />Sign-off log</h2>
            <p className="text-xs text-muted-foreground mt-1 max-w-2xl">
              Every sign-off recorded in VeritaTrack for this lab, newest first, including tasks removed from the active list and voided sign-offs. Sign-offs deleted before they could be voided show from the audit trail, which began June 12, 2026. Times are the lab's local time.
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Button size="sm" variant="outline" className="h-8 text-xs gap-1" onClick={() => window.print()} disabled={!data} data-testid="log-print" data-fn="export">
              <Printer size={12} />Print
            </Button>
            <Button size="sm" variant="outline" className="h-8 text-xs gap-1" onClick={exportExcel} disabled={!data || exporting} data-testid="log-export" data-fn="export">
              <Download size={12} />{exporting ? "Exporting..." : "Export Excel"}
            </Button>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
          <div>
            <label className="text-[11px] text-muted-foreground font-medium block mb-1" htmlFor="log-from">Completed from</label>
            <Input id="log-from" type="date" value={from} onChange={e => setFrom(e.target.value)} className="h-8 text-sm" data-testid="log-from" />
          </div>
          <div>
            <label className="text-[11px] text-muted-foreground font-medium block mb-1" htmlFor="log-to">Completed to</label>
            <Input id="log-to" type="date" value={to} onChange={e => setTo(e.target.value)} className="h-8 text-sm" data-testid="log-to" />
          </div>
          <div>
            <span className="text-[11px] text-muted-foreground font-medium block mb-1">Task</span>
            <Select value={taskId} onValueChange={setTaskId}>
              <SelectTrigger className="h-8 text-xs" data-testid="log-task"><SelectValue placeholder="All tasks" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All tasks</SelectItem>
                {(data?.tasks ?? []).map(t => <SelectItem key={t.id} value={String(t.id)}>{t.name}{t.active ? "" : " (Removed)"}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <span className="text-[11px] text-muted-foreground font-medium block mb-1">Category</span>
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger className="h-8 text-xs" data-testid="log-category"><SelectValue placeholder="All categories" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All categories</SelectItem>
                {(data?.categories ?? []).map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="flex items-center gap-3 mt-3 flex-wrap text-xs">
          {data && (
            <span className="text-muted-foreground" data-testid="log-counts">
              {data.counts.rows} {data.counts.rows === 1 ? "entry" : "entries"}: {data.counts.recorded} recorded, {data.counts.voided} voided, {data.counts.deleted_before_void_rule} deleted before the void rule
            </span>
          )}
          {filtersOn && (
            <button className="text-primary hover:underline" onClick={() => { setFrom(""); setTo(""); setTaskId("all"); setCategory("all"); }} data-testid="log-clear">
              Clear filters
            </button>
          )}
        </div>
      </div>

      {isLoading && <p className="text-sm text-muted-foreground py-6 text-center">Loading...</p>}
      {error && (
        <div className="text-center py-10 border border-dashed border-destructive/40 rounded-2xl" data-testid="log-error">
          <AlertTriangle size={28} className="mx-auto text-destructive mb-2" />
          <p className="text-sm text-foreground max-w-md mx-auto px-4">{refusalText(error)}</p>
        </div>
      )}
      {data && rows.length === 0 && (
        <p className="text-sm text-muted-foreground py-10 text-center border border-dashed border-border rounded-2xl" data-testid="log-empty">
          {filtersOn ? "No sign-offs match these filters." : "No sign-offs have been recorded for this lab yet."}
        </p>
      )}

      {data && rows.length > 0 && (
        <>
          {/* Wider screens: one table */}
          <div className="hidden md:block rounded-xl border border-border bg-card overflow-x-auto">
            <table className="w-full text-xs" data-testid="log-table">
              <thead>
                <tr className="bg-muted/40 text-[10px] uppercase tracking-wider text-muted-foreground text-left">
                  <th className="px-3 py-2 font-semibold">Completed</th>
                  <th className="px-3 py-2 font-semibold">Task</th>
                  <th className="px-3 py-2 font-semibold">Performed by</th>
                  <th className="px-3 py-2 font-semibold">Notes</th>
                  <th className="px-3 py-2 font-semibold">Recorded</th>
                  <th className="px-3 py-2 font-semibold">Entry</th>
                  {!isReadOnly && <th className="px-3 py-2" />}
                </tr>
              </thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.key} className={`border-t border-border/60 align-top ${r.entry !== "recorded" ? "bg-muted/20" : ""}`} data-testid={`log-row-${r.key}`}>
                    <td className={`px-3 py-2 whitespace-nowrap font-medium ${r.entry === "recorded" ? "text-foreground" : "text-muted-foreground line-through"}`}>{fmtDate(r.completed_date)}</td>
                    <td className="px-3 py-2 min-w-[12rem]">
                      <span className="font-medium text-foreground">{r.task_name ?? "Task no longer on file"}</span><RemovedBadge r={r} />
                      <div className="text-[10px] text-muted-foreground">{[r.category, r.frequency].filter(Boolean).join(" | ")}</div>
                    </td>
                    <td className="px-3 py-2 text-foreground">
                      {r.performed_by || ""}{r.initials ? <span className="text-muted-foreground">{r.performed_by ? " " : ""}({r.initials})</span> : null}
                    </td>
                    <td className="px-3 py-2 text-foreground max-w-[14rem] break-words">{r.notes || ""}</td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {r.recorded_by && <div className="text-foreground">{r.recorded_by}</div>}
                      {r.recorded_at && <div className="text-[10px]">{fmtStamp(r.recorded_at)}</div>}
                    </td>
                    <td className="px-3 py-2 min-w-[11rem]">
                      <EntryBadge r={r} />
                      {r.entry !== "recorded" && <div className="text-[10px] text-muted-foreground mt-1 break-words" data-testid="log-entry-detail">{voidLine(r)}</div>}
                    </td>
                    {!isReadOnly && (
                      <td className="px-3 py-2 text-right">
                        {r.entry === "recorded" && r.signoff_id != null && (
                          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setReason(""); setVoidFor(r); }} data-testid={`log-void-${r.signoff_id}`} data-fn="delete">Void</Button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Phones: one card per entry */}
          <div className="md:hidden space-y-2" data-testid="log-cards">
            {rows.map(r => (
              <div key={r.key} className={`rounded-xl border border-border p-3 text-xs ${r.entry !== "recorded" ? "bg-muted/30" : "bg-card"}`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium text-foreground break-words">{r.task_name ?? "Task no longer on file"}<RemovedBadge r={r} /></div>
                    <div className="text-[10px] text-muted-foreground">{[r.category, r.frequency].filter(Boolean).join(" | ")}</div>
                  </div>
                  <div className={`shrink-0 font-medium ${r.entry === "recorded" ? "text-foreground" : "text-muted-foreground line-through"}`}>{fmtDate(r.completed_date)}</div>
                </div>
                <div className="mt-1.5 text-foreground">
                  {r.performed_by || r.initials ? <>Performed by {r.performed_by || ""}{r.initials ? ` (${r.initials})` : ""}</> : null}
                </div>
                {r.notes && <div className="text-muted-foreground break-words">{r.notes}</div>}
                {(r.recorded_by || r.recorded_at) && <div className="text-[10px] text-muted-foreground mt-1">Recorded {r.recorded_by ? `by ${r.recorded_by} ` : ""}{fmtStamp(r.recorded_at)}</div>}
                <div className="flex items-center justify-between gap-2 mt-2">
                  <EntryBadge r={r} />
                  {!isReadOnly && r.entry === "recorded" && r.signoff_id != null && (
                    <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => { setReason(""); setVoidFor(r); }} data-fn="delete">Void</Button>
                  )}
                </div>
                {r.entry !== "recorded" && <div className="text-[10px] text-muted-foreground mt-1 break-words">{voidLine(r)}</div>}
              </div>
            ))}
          </div>
        </>
      )}

      {/* The printed page: the same rows, laid out for paper. Only this part prints. */}
      {data && (
        <div id="compliance-print-area" className="hidden print:block" style={LOG_P.page} data-testid="log-print-area">
          <h1 style={LOG_P.h1}>VeritaTrack&#8482; Sign-off Log</h1>
          <p style={LOG_P.sub}>{data.lab.name} | CLIA: {data.lab.clia} | {filterText} | {data.counts.rows} entries ({data.counts.recorded} recorded, {data.counts.voided} voided, {data.counts.deleted_before_void_rule} deleted before the void rule) | Times: {data.lab.time_zone}</p>
          <table style={LOG_P.table}>
            <colgroup>
              <col style={{ width: "0.75in" }} /><col style={{ width: "1.9in" }} /><col style={{ width: "0.95in" }} /><col style={{ width: "0.7in" }} />
              <col style={{ width: "1.1in" }} /><col style={{ width: "0.45in" }} /><col /><col style={{ width: "1.1in" }} /><col style={{ width: "1.6in" }} />
            </colgroup>
            <thead>
              <tr>{["Completed", "Task", "Category", "Frequency", "Performed by", "Initials", "Notes", "Recorded", "Entry"].map(h => <th key={h} style={LOG_P.th}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={9} style={LOG_P.td}>No sign-offs match these filters.</td></tr>}
              {rows.map(r => (
                <tr key={r.key}>
                  <td style={LOG_P.td}>{fmtDate(r.completed_date)}</td>
                  <td style={LOG_P.td}>{r.task_name ?? "Task no longer on file"}{r.task_state === "Removed" ? " (Removed)" : ""}</td>
                  <td style={LOG_P.td}>{r.category ?? ""}</td>
                  <td style={LOG_P.td}>{r.frequency ?? ""}</td>
                  <td style={LOG_P.td}>{r.performed_by ?? ""}</td>
                  <td style={LOG_P.td}>{r.initials ?? ""}</td>
                  <td style={LOG_P.td}>{r.notes ?? ""}</td>
                  <td style={LOG_P.td}>{r.recorded_by ?? ""}{r.recorded_at ? ` ${fmtStamp(r.recorded_at)}` : ""}</td>
                  <td style={LOG_P.td}><strong>{r.entry_label}</strong>{r.entry !== "recorded" ? `. ${voidLine(r)}` : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p style={LOG_P.line}>A voided sign-off stays on this log and does not count toward the task's due date. VeritaAssure&reg; | VeritaTrack&#8482; | Confidential, for internal lab use only | Printed {fmtDate(data.today)}</p>
        </div>
      )}

      {/* Void */}
      <Dialog open={!!voidFor} onOpenChange={(o) => { if (!o) setVoidFor(null); }}>
        <DialogContent className="max-w-md" data-testid="void-dialog">
          <DialogHeader>
            <DialogTitle>Void this sign-off</DialogTitle>
            <DialogDescription>
              {voidFor ? `${voidFor.task_name ?? "Task"}, completed ${fmtDate(voidFor.completed_date)}${voidFor.performed_by ? ` by ${voidFor.performed_by}` : ""}.` : ""} It stays on the Sign-off log, marked voided with your reason, and no longer counts toward the task's due date.
            </DialogDescription>
          </DialogHeader>
          <div>
            <label htmlFor="void-reason" className="text-xs text-muted-foreground font-medium block mb-1">Why <span className="text-red-600">*</span></label>
            <Input id="void-reason" value={reason} maxLength={500} onChange={e => setReason(e.target.value)} placeholder="e.g. Entered on the wrong task" data-testid="void-reason" />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setVoidFor(null)} disabled={voidMut.isPending}>Cancel</Button>
            <Button size="sm" variant="destructive" disabled={!reason.trim() || voidMut.isPending} onClick={() => voidFor && voidMut.mutate(voidFor)} data-testid="void-save">
              {voidMut.isPending ? "Saving..." : "Void sign-off"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────
// ── Reminders panel ───────────────────────────────────────────────────────────
interface ReminderConfig {
  lab_id: number;
  enabled: boolean;
  lead_days: number;
  overdue_cadence_days: number;
  recipients: { email: string; name?: string }[];
  recipient_group_ids?: number[];
  owner_only?: boolean;
  configured: boolean;
}

const emailValid = (e: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e.trim());

function RemindersPanel({ trackApi, cfgKey }: { trackApi: string; cfgKey: string }) {
  const qc = useQueryClient();
  const { data, isLoading, isError } = useQuery<ReminderConfig>({
    queryKey: [cfgKey],
    queryFn: async () => {
      const r = await fetch(`${trackApi}/reminder-config`, { headers: authHeaders() });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    },
  });

  const [enabled, setEnabled] = useState(false);
  const [leadDays, setLeadDays] = useState(14);
  const [cadence, setCadence] = useState(2);
  const [recipients, setRecipients] = useState<{ email: string; name?: string }[]>([]);
  const [ownerOnly, setOwnerOnly] = useState(false);
  const [listGroupIds, setListGroupIds] = useState<number[]>([]);
  const { data: labGroups } = useLabGroups(trackApi);
  const activeGroups = (labGroups?.groups || []).filter(g => !g.retired);
  const [newEmail, setNewEmail] = useState("");
  const [newName, setNewName] = useState("");
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [errMsg, setErrMsg] = useState("");

  // Hydrate the editable form from the server config once it loads.
  useEffect(() => {
    if (data) {
      setEnabled(data.enabled);
      setLeadDays(data.lead_days);
      setCadence(data.overdue_cadence_days);
      setRecipients(data.recipients || []);
      setOwnerOnly(!!data.owner_only);
      setListGroupIds(data.recipient_group_ids || []);
    }
  }, [data]);

  const addRecipient = () => {
    const e = newEmail.trim();
    if (!emailValid(e)) return;
    if (!recipients.some(r => r.email.toLowerCase() === e.toLowerCase())) {
      setRecipients([...recipients, newName.trim() ? { email: e, name: newName.trim() } : { email: e }]);
    }
    setNewEmail(""); setNewName("");
  };
  const removeRecipient = (email: string) => setRecipients(recipients.filter(r => r.email !== email));

  const save = async () => {
    setSaveState("saving"); setErrMsg("");
    try {
      const r = await fetch(`${trackApi}/reminder-config`, {
        method: "PUT",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, lead_days: leadDays, overdue_cadence_days: cadence, recipients, recipient_group_ids: listGroupIds, owner_only: ownerOnly }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({} as any));
        throw new Error(j.error || `HTTP ${r.status}`);
      }
      const saved = await r.json();
      qc.setQueryData([cfgKey], saved);
      setRecipients(saved.recipients || []);
      setOwnerOnly(!!saved.owner_only);
      setListGroupIds(saved.recipient_group_ids || []);
      setSaveState("saved");
      setTimeout(() => setSaveState(s => (s === "saved" ? "idle" : s)), 2500);
    } catch (e: any) {
      setErrMsg(e?.message || "Save failed"); setSaveState("error");
    }
  };

  if (isLoading) {
    return <div className="text-sm text-muted-foreground py-10 text-center">Loading reminder settings...</div>;
  }
  if (isError) {
    return (
      <div className="text-center py-10 border border-dashed border-destructive/40 rounded-2xl">
        <AlertTriangle size={28} className="mx-auto text-destructive mb-2" />
        <p className="text-sm text-muted-foreground">Couldn't load reminder settings. Try again in a moment.</p>
      </div>
    );
  }

  return (
    <div className="max-w-2xl space-y-5" data-testid="reminders-panel">
      {/* Enable toggle */}
      <div className="flex items-start justify-between gap-4 rounded-2xl border border-border p-4">
        <div>
          <div className="flex items-center gap-2 font-semibold text-foreground">
            <Bell size={16} className="text-primary" /> Email reminders
          </div>
          <p className="text-xs text-muted-foreground mt-1 max-w-md">
            When on, VeritaTrack emails the recipients below as each task approaches its due date and again while it is overdue, until the sign-off is recorded. Task names only, no patient data.
          </p>
        </div>
        <Toggle checked={enabled} onChange={setEnabled} />
      </div>

      {/* Recipients */}
      <div className="rounded-2xl border border-border p-4">
        <div className="flex items-center justify-between gap-2 mb-1 flex-wrap">
          <div className="flex items-center gap-2 font-semibold text-foreground">
            <Mail size={15} className="text-primary" /> Recipients
          </div>
          <LabGroupsDialog apiBase={trackApi} />
        </div>
        <p className="text-xs text-muted-foreground mb-3">
          Who receives the reminder emails. If you leave this empty and check no groups, reminders go to the lab owner.
        </p>
        <label className="flex items-start gap-2 mb-3 cursor-pointer" data-testid="reminder-owner-only">
          <input type="checkbox" checked={ownerOnly} onChange={e => setOwnerOnly(e.target.checked)} className="mt-0.5" />
          <span className="text-xs text-foreground">
            <span className="font-medium">Send each task to its owner only.</span>{" "}
            <span className="text-muted-foreground">When on, each task's reminder goes to that task's Owner email instead of the list below, so the heme owner never gets the chemistry reminders. A task with a reminder group also goes to that group. Tasks that reach nobody this way fall back to this list, so nothing is missed.</span>
          </span>
        </label>
        {activeGroups.length > 0 && (
          <div className="mb-3" data-testid="reminder-list-groups">
            <p className="text-xs font-medium text-foreground mb-1">Whole groups on this list</p>
            <div className="space-y-1">
              {activeGroups.map(g => (
                <label key={g.id} className="flex items-center gap-2 text-xs cursor-pointer">
                  <input type="checkbox" checked={listGroupIds.includes(g.id)} data-testid={`list-group-${g.id}`}
                    onChange={e => setListGroupIds(e.target.checked ? [...listGroupIds, g.id] : listGroupIds.filter(id => id !== g.id))} />
                  <span className="text-foreground">{g.name}</span>
                  <span className="text-muted-foreground">{g.member_count} {g.member_count === 1 ? "person" : "people"}</span>
                </label>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground mt-1">To send a group only certain tasks, leave it unchecked here and pick it on those tasks.</p>
          </div>
        )}
        {recipients.length > 0 && (
          <div className="space-y-2 mb-3">
            {recipients.map(r => (
              <div key={r.email} className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2" data-testid="recipient-row">
                <span className="text-sm text-foreground truncate">
                  {r.name ? <span className="font-medium">{r.name} </span> : null}
                  <span className="text-muted-foreground">{r.email}</span>
                </span>
                <Button size="sm" variant="ghost" className="h-7 w-7 p-0" title="Remove" onClick={() => removeRecipient(r.email)} data-testid="recipient-remove">
                  <Trash2 size={13} />
                </Button>
              </div>
            ))}
          </div>
        )}
        <div className="flex items-end gap-2 flex-wrap">
          <div className="flex-1 min-w-[180px]">
            <label className="text-[11px] text-muted-foreground">Email</label>
            <Input value={newEmail} onChange={e => setNewEmail(e.target.value)} placeholder="name@lab.org" className="h-8 text-sm"
              onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addRecipient(); } }} data-testid="recipient-email-input" />
          </div>
          <div className="flex-1 min-w-[140px]">
            <label className="text-[11px] text-muted-foreground">Name (optional)</label>
            <Input value={newName} onChange={e => setNewName(e.target.value)} placeholder="Jane Doe" className="h-8 text-sm"
              onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addRecipient(); } }} data-testid="recipient-name-input" />
          </div>
          <Button size="sm" variant="outline" onClick={addRecipient} disabled={!emailValid(newEmail)} data-testid="recipient-add">
            <Plus size={13} className="mr-1" />Add
          </Button>
        </div>
      </div>

      {/* Timing */}
      <div className="rounded-2xl border border-border p-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className="text-xs font-medium text-foreground">Start reminding (days before due)</label>
          <DecimalInput integer min={1} max={60} value={leadDays} fallback={14}
            onChangeNumber={n => setLeadDays(Math.max(1, Math.min(60, n)))}
            className="h-8 text-sm mt-1 w-28" data-testid="lead-days-input" />
          <p className="text-[11px] text-muted-foreground mt-1">Approaching reminders fire on a 14, 7, 3, 1 day schedule within this window.</p>
        </div>
        <div>
          <label className="text-xs font-medium text-foreground">Overdue reminder every (days)</label>
          <DecimalInput integer min={1} max={30} value={cadence} fallback={2}
            onChangeNumber={n => setCadence(Math.max(1, Math.min(30, n)))}
            className="h-8 text-sm mt-1 w-28" data-testid="cadence-input" />
          <p className="text-[11px] text-muted-foreground mt-1">Once a task is overdue, it repeats on this cadence until signed off.</p>
        </div>
      </div>

      {/* Save */}
      <div className="flex items-center gap-3">
        <Button onClick={save} disabled={saveState === "saving"} data-testid="reminders-save">
          {saveState === "saving" ? "Saving..." : "Save reminder settings"}
        </Button>
        {saveState === "saved" && (
          <span className="text-sm text-green-700 flex items-center gap-1" data-testid="reminders-saved">
            <CheckCircle2 size={14} /> Saved
          </span>
        )}
        {saveState === "error" && (
          <span className="text-sm text-destructive flex items-center gap-1">
            <AlertTriangle size={14} /> {errMsg}
          </span>
        )}
      </div>
    </div>
  );
}

export default function VeritaTrackAppPage() {
  // #84 Phase 3: Quick Setup, Import, Add Task and Reminders are setup; a
  // view-only login (e.g. a Staff login) signs off tasks but does not build them.
  const isReadOnly = useIsReadOnly("veritatrack");
  const { user } = useAuth();
  const qc = useQueryClient();
  const [view, setView] = useState<"list" | "calendar" | "reminders" | "log">("list");
  const taskView = view === "list" || view === "calendar";
  const [filterCategory, setFilterCategory] = useState("all");
  const [filterStatus, setFilterStatus] = useState("all");
  const [importLoading, setImportLoading] = useState(false);
  const [importResult, setImportResult] = useState<{ created: number; skipped: number } | null>(null);

  // Default task panel state
  const [setupOpen, setSetupOpen] = useState(false);
  const [selectedToggles, setSelectedToggles] = useState<Set<ToggleId>>(new Set(
    DEFAULT_TOGGLES.map(t => t.id) // all on by default
  ));
  const [seeding, setSeeding] = useState(false);
  const [seedResult, setSeedResult] = useState<{ created: number; skipped: number } | null>(null);

  const hasPlanAccess = ["annual","professional","lab","complete","clinic","waived","community","hospital","large_hospital","enterprise"].includes(user?.plan || "");

  // Multi-Lab Tier 2 Phase 3.7b: route reads/writes through the active lab.
  const activeLabId = useActiveLabId();
  const trackApi = activeLabId
    ? `${API_BASE}/api/labs/${activeLabId}/veritatrack`
    : `${API_BASE}/api/veritatrack`;
  const tasksKey = activeLabId
    ? `/api/labs/${activeLabId}/veritatrack/tasks`
    : `/api/veritatrack/tasks`;
  const dashKey = activeLabId
    ? `/api/labs/${activeLabId}/veritatrack/dashboard`
    : `/api/veritatrack/dashboard`;
  const cfgKey = activeLabId
    ? `/api/labs/${activeLabId}/veritatrack/reminder-config`
    : `/api/veritatrack/reminder-config`;

  const { data: tasks = [], isLoading, isError: tasksError, refetch } = useQuery<Task[]>({
    queryKey: [tasksKey],
    queryFn: async () => {
      const r = await fetch(`${trackApi}/tasks`, { headers: authHeaders() });
      // A failed load must NOT masquerade as an empty calendar: throw so the
      // page can show a distinct error state instead of "No tasks yet" (which
      // would nudge a re-seed and create duplicates on a transient outage).
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    },
    enabled: hasPlanAccess,
  });

  const { data: dashboard } = useQuery<Dashboard>({
    queryKey: [dashKey],
    queryFn: async () => {
      const r = await fetch(`${trackApi}/dashboard`, { headers: authHeaders() });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    },
    enabled: hasPlanAccess,
  });

  // VeritaTrack 3-element framework Wave B1 (move-1, 2026-06-07):
  // pre-bucketed worklist so the dashboard tile renders without
  // client-side date math. Lab-scoped endpoint; falls back to nothing
  // when no activeLabId so the tile self-hides on legacy single-lab
  // boots before the lab switcher resolves.
  const { data: worklist } = useQuery<{
    today: string;
    // not_started (BUG-143): tasks with no live sign-off, counted on their own, never as overdue.
    counts: { overdue: number; due_today: number; due_this_week: number; due_next_30: number; not_started?: number; cross_module?: number };
    buckets: {
      overdue: Task[];
      due_today: Task[];
      due_this_week: Task[];
      due_next_30: Task[];
      not_started?: Task[];
    };
    cross_module?: Array<{ source: string; source_id: number; label: string; due_date: string; link: string }>;
  }>({
    queryKey: activeLabId ? [`/api/labs/${activeLabId}/veritatrack/worklist`] : ["no-worklist"],
    queryFn: async () => {
      if (!activeLabId) throw new Error("no lab");
      const r = await fetch(`${API_BASE}/api/labs/${activeLabId}/veritatrack/worklist`, { headers: authHeaders() });
      if (!r.ok) throw new Error("worklist failed");
      return r.json();
    },
    enabled: hasPlanAccess && !!activeLabId,
  });

  const filtered = useMemo(() => tasks.filter(t =>
    (filterCategory === "all" || t.category === filterCategory) &&
    (filterStatus === "all" || t.status === filterStatus)
  ), [tasks, filterCategory, filterStatus]);

  // Group by category, sorted so worst-status groups appear first
  const grouped = useMemo(() => {
    const map: Record<string, Task[]> = {};
    for (const t of filtered) {
      if (!map[t.category]) map[t.category] = [];
      map[t.category].push(t);
    }
    // Sort groups: worst status group first, then alphabetically
    return Object.entries(map).sort(([, a], [, b]) => {
      const wa = STATUS_ORDER[worstStatus(a)];
      const wb = STATUS_ORDER[worstStatus(b)];
      if (wa !== wb) return wa - wb;
      return 0;
    });
  }, [filtered]);

  const categories = useMemo(() => {
    const cats = Array.from(new Set(tasks.map(t => t.category))).sort();
    return cats;
  }, [tasks]);

  // Auto-open setup panel when no tasks exist. Gated on !tasksError so a failed
  // load does not pop the re-seed panel (which masks the outage and invites
  // duplicate tasks).
  useEffect(() => {
    if (!isLoading && !tasksError && tasks.length === 0) {
      setSetupOpen(true);
    }
  }, [isLoading, tasksError, tasks.length]);

  const handleSeedDefaults = async () => {
    if (selectedToggles.size === 0) return;
    setSeeding(true);
    setSeedResult(null);
    try {
      const r = await fetch(`${API_BASE}/api/veritatrack/seed-defaults`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ categories: Array.from(selectedToggles) }),
      });
      const data = await r.json();
      if (r.ok) {
        setSeedResult({ created: data.created, skipped: data.skipped });
        // Multi-Lab hotfix (2026-06-07): invalidate the scoped query keys
        // so the active lab's list/dashboard refresh, not just the legacy
        // unscoped key (which was the only one this used to hit).
        qc.invalidateQueries({ queryKey: [tasksKey] });
        qc.invalidateQueries({ queryKey: [dashKey] });
      }
    } finally {
      setSeeding(false);
    }
  };

  const handleImport = async () => {
    setImportLoading(true);
    try {
      const r = await fetch(`${API_BASE}/api/veritatrack/import-from-map`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
      });
      const data = await r.json();
      if (r.ok) {
        setImportResult({ created: data.created, skipped: data.skipped });
        // Multi-Lab hotfix (2026-06-07): invalidate the scoped query keys
        // so the active lab's list/dashboard refresh, not just the legacy
        // unscoped key (which was the only one this used to hit).
        qc.invalidateQueries({ queryKey: [tasksKey] });
        qc.invalidateQueries({ queryKey: [dashKey] });
      }
    } finally {
      setImportLoading(false);
    }
  };

  const handleExcelExport = async () => {
    const r = await fetch(`${API_BASE}/api/veritatrack/export/excel`, {
      method: "POST",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
    });
    if (!r.ok) return;
    const blob = await r.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `VeritaTrack_${new Date().getFullYear()}.xlsx`;
    a.click(); URL.revokeObjectURL(url);
  };

  if (!hasPlanAccess) {
    return (
      <div className="max-w-xl mx-auto px-4 py-16 text-center">
        <CalendarDays size={40} className="mx-auto text-muted-foreground mb-4" />
        <h2 className="text-xl font-bold mb-2">VeritaTrack™</h2>
        <p className="text-sm text-muted-foreground mb-6">
          Regulatory compliance calendar with automated due-date tracking, sign-off logging, and VeritaMap® integration.
          Available on all full-suite plans.
        </p>
        <Button asChild><a href="/pricing">View Plans</a></Button>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto px-4 py-8">
      {/* Header */}
      <div className="flex items-start justify-between gap-4 mb-6 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <CalendarDays size={22} className="text-primary" />
            VeritaTrack™
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Regulatory compliance calendar. Track every timed task, sign off completions, and never miss a due date.
          </p>
        </div>
      <ModuleHowToCard
        moduleKey="veritatrack"
        moduleName="VeritaTrack™"
        whatItDoes="VeritaTrack is the regulatory calendar. Every timed task in one place: calibration verification, correlations, competency, equipment maintenance, QC review, PT enrollment, license renewal. One-click import of your VeritaMap test menu; re-run after adding an instrument to create its calibration-verification cadence."
        howToUse={[
          "Set up your test menu in VeritaMap, then click Import from VeritaMap to create tasks at their CLIA cadence.",
          "Add ad-hoc tasks (equipment service, contract renewals, accreditor application deadlines).",
          "Sign off tasks as complete with initials, date, and reviewer name.",
          "Export to Excel in the regulatory-calendar format your lab already uses.",
          "Open the Sign-off log for every sign-off on record, including voided ones and removed tasks; print it or export it to Excel.",
          "Review the calendar weekly; track overdue items to closure with the medical director or designee."
        ]}
      />

        <div className="flex items-center gap-2 flex-wrap">
          {!isReadOnly && <Button
            size="sm" variant="outline"
            className={`h-8 text-xs gap-1 ${setupOpen ? "border-primary text-primary" : ""}`}
            onClick={() => setSetupOpen(o => !o)}
            title="Quick-add common lab tasks"
          >
            <Settings size={12} />
            Quick Setup
          </Button>}
          {!isReadOnly && <Button size="sm" variant="outline" className="h-8 text-xs gap-1" onClick={handleImport} disabled={importLoading}
            title="Import calibration verification, correlation / method comparison, precision, and SOP schedules from VeritaMap®">
            <Upload size={12} />
            {importLoading ? "Importing..." : "Import from VeritaMap®"}
          </Button>}
          <Button size="sm" variant="outline" className="h-8 text-xs gap-1" onClick={handleExcelExport} data-fn="export">
            <Download size={12} />
            Export Excel
          </Button>
          {!isReadOnly && <CategoryManagerDialog trackApi={trackApi} tasksKey={tasksKey} dashKey={dashKey} />}
          {!isReadOnly && <TaskFormDialog
            trigger={<Button size="sm" className="h-8 text-xs gap-1" data-testid="add-task-button"><Plus size={12} />Add Task</Button>}
            onDone={() => refetch()}
            trackApi={trackApi}
            tasksKey={tasksKey}
            dashKey={dashKey}
          />}
        </div>
      </div>

      {/* VeritaTrack Wave B1 (move-1): today's worklist tile. Shows
          overdue + due-today + due-this-week + due-next-30 counts so
          the director sees what needs action without scrolling the
          full task list. Self-hides when no activeLabId. */}
      {worklist && (worklist.counts.overdue + worklist.counts.due_today + worklist.counts.due_this_week + worklist.counts.due_next_30 + (worklist.counts.not_started ?? 0) + (worklist.counts.cross_module ?? 0)) > 0 && (
        <div className="mb-6 rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-2 mb-3">
            <CalendarDays size={16} className="text-primary" />
            <h3 className="font-semibold text-sm">Today's Worklist</h3>
            <span className="text-xs text-muted-foreground">as of {worklist.today}</span>
          </div>
          <div className={`grid grid-cols-2 gap-3 ${(worklist.counts.not_started ?? 0) > 0 ? "sm:grid-cols-5" : "sm:grid-cols-4"}`}>
            <div className={`rounded-lg p-3 ${worklist.counts.overdue > 0 ? "bg-red-50 dark:bg-red-950/30 border border-red-200/50 dark:border-red-900/40" : "bg-muted/40"}`}>
              <div className={`text-xs uppercase ${worklist.counts.overdue > 0 ? "text-red-700 dark:text-red-300" : "text-muted-foreground"}`}>Overdue</div>
              <div className={`text-2xl font-bold ${worklist.counts.overdue > 0 ? "text-red-700 dark:text-red-300" : "text-foreground"}`}>{worklist.counts.overdue}</div>
            </div>
            <div className={`rounded-lg p-3 ${worklist.counts.due_today > 0 ? "bg-amber-50 dark:bg-amber-950/30 border border-amber-200/50 dark:border-amber-900/40" : "bg-muted/40"}`}>
              <div className={`text-xs uppercase ${worklist.counts.due_today > 0 ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground"}`}>Due Today</div>
              <div className={`text-2xl font-bold ${worklist.counts.due_today > 0 ? "text-amber-700 dark:text-amber-300" : "text-foreground"}`}>{worklist.counts.due_today}</div>
            </div>
            <div className="rounded-lg p-3 bg-muted/40">
              <div className="text-xs uppercase text-muted-foreground">This Week</div>
              <div className="text-2xl font-bold">{worklist.counts.due_this_week}</div>
            </div>
            <div className="rounded-lg p-3 bg-muted/40">
              <div className="text-xs uppercase text-muted-foreground">Next 30 Days</div>
              <div className="text-2xl font-bold">{worklist.counts.due_next_30}</div>
            </div>
            {/* BUG-143: a task with no sign-off has no due date yet; it counts here, the same as the cards below and the task list. */}
            {(worklist.counts.not_started ?? 0) > 0 && (
              <div className="rounded-lg p-3 bg-muted/40" data-testid="worklist-not-started">
                <div className="text-xs uppercase text-muted-foreground">Not Started</div>
                <div className="text-2xl font-bold">{worklist.counts.not_started}</div>
              </div>
            )}
          </div>

          {/* Wave B2 (move-3): cross-module seam list. Surfaces VeritaLab
              cert renewals (90-day horizon) + VeritaDC overdue
              reviews (30-day horizon) so they appear next to formal
              VeritaTrack tasks. Read-only links; conversion to a real
              task happens in the source module. */}
          {worklist.cross_module && worklist.cross_module.length > 0 && (
            <div className="mt-4 pt-4 border-t border-border/50">
              <div className="text-xs uppercase text-muted-foreground mb-2">From other modules</div>
              <ul className="space-y-1.5">
                {worklist.cross_module.slice(0, 8).map((item, idx) => (
                  <li key={`${item.source}-${item.source_id}-${idx}`} className="flex items-center gap-2 text-xs">
                    <span className="px-1.5 py-0.5 rounded bg-muted text-[10px] uppercase font-medium">{item.source.replace("verita", "")}</span>
                    <a href={item.link} className="text-foreground hover:text-primary truncate flex-1">{item.label}</a>
                    <span className="text-muted-foreground shrink-0">{item.due_date}</span>
                  </li>
                ))}
              </ul>
              {worklist.cross_module.length > 8 && (
                <div className="text-[11px] text-muted-foreground mt-2">
                  Showing 8 of {worklist.cross_module.length}.
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Quick Setup panel */}
      {setupOpen && !isReadOnly && (
        <div className="border border-border rounded-xl overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 bg-muted/40 border-b border-border">
            <div>
              <span className="text-sm font-semibold text-foreground">Quick Setup</span>
              <span className="text-xs text-muted-foreground ml-2">Select categories to add common tasks automatically</span>
            </div>
            <button onClick={() => setSetupOpen(false)} className="text-muted-foreground hover:text-foreground text-xs px-2">Done</button>
          </div>
          <div className="px-4 py-4 bg-card">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
              {DEFAULT_TOGGLES.map(toggle => (
                <div key={toggle.id} className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm text-foreground">{toggle.label}</div>
                    <div className="text-[11px] text-muted-foreground">{toggle.sub}</div>
                  </div>
                  <Toggle
                    checked={selectedToggles.has(toggle.id)}
                    onChange={v => setSelectedToggles(prev => {
                      const next = new Set(prev);
                      v ? next.add(toggle.id) : next.delete(toggle.id);
                      return next;
                    })}
                  />
                </div>
              ))}
            </div>
            <div className="flex items-center gap-3 pt-1 border-t border-border">
              <Button
                size="sm"
                disabled={selectedToggles.size === 0 || seeding}
                onClick={handleSeedDefaults}
                className="h-8 text-xs"
              >
                {seeding ? "Adding tasks..." : `Apply (${selectedToggles.size} selected)`}
              </Button>
              <button
                className="text-xs text-muted-foreground hover:text-foreground"
                onClick={() => setSelectedToggles(new Set(DEFAULT_TOGGLES.map(t => t.id)))}
              >
                Select all
              </button>
              <button
                className="text-xs text-muted-foreground hover:text-foreground"
                onClick={() => setSelectedToggles(new Set())}
              >
                Clear all
              </button>
              {seedResult && (
                <span className="text-xs text-emerald-600 dark:text-emerald-400 ml-auto">
                  Added {seedResult.created} task{seedResult.created !== 1 ? "s" : ""}
                  {seedResult.skipped > 0 ? ` (${seedResult.skipped} already existed)` : ""}
                </span>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground mt-3">
              Turning off a toggle does not delete existing tasks. Use this panel anytime to add new categories.
            </p>
          </div>
        </div>
      )}

      {/* Import result banner */}
      {importResult && (
        <div className="mb-4 p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-sm flex items-center justify-between">
          <span className="text-emerald-800 dark:text-emerald-200">
            Imported {importResult.created} tasks from VeritaMap®.
            {importResult.skipped > 0 && ` ${importResult.skipped} already existed and were skipped.`}
          </span>
          <button onClick={() => setImportResult(null)} className="text-emerald-600 hover:text-emerald-800 text-xs">Dismiss</button>
        </div>
      )}

      {/* Dashboard summary cards */}
      {dashboard && dashboard.total > 0 && (
        <div className={`grid grid-cols-2 gap-3 mb-6 ${dashboard.notStarted > 0 ? "sm:grid-cols-5" : "sm:grid-cols-4"}`}>
          {[
            { label: "Overdue",        val: dashboard.overdue,      color: "text-red-600 dark:text-red-400",         bg: "bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-800" },
            { label: "Due This Month", val: dashboard.dueThisMonth, color: "text-amber-600 dark:text-amber-400",     bg: "bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800" },
            { label: "Due Soon (30d)", val: dashboard.dueSoon,      color: "text-primary",                           bg: "bg-primary/5 border-primary/20" },
            { label: "Current",        val: dashboard.current,      color: "text-emerald-600 dark:text-emerald-400", bg: "bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800" },
            // BUG-143: the server counted these all along (notStarted) but no card showed them, so a task with no sign-off
            // was in no card while the worklist above called it overdue.
            ...(dashboard.notStarted > 0 ? [{ label: "Not Started", val: dashboard.notStarted, color: "text-foreground", bg: "bg-muted/40 border-border" }] : []),
          ].map(card => (
            <div key={card.label} className={`rounded-xl border px-4 py-3 ${card.bg}`} data-testid={`track-card-${card.label.toLowerCase().replace(/[^a-z]+/g, "-")}`}>
              <div className={`text-2xl font-bold ${card.color}`}>{card.val}</div>
              <div className="text-xs text-muted-foreground mt-0.5">{card.label}</div>
            </div>
          ))}
        </div>
      )}

      {/* View toggle + filters */}
      <div className="flex items-center gap-3 mb-4 flex-wrap">
        <div className="flex rounded-lg border border-border overflow-hidden">
          <button onClick={() => setView("list")}
            className={`flex items-center gap-1 px-3 py-1.5 text-xs font-medium transition-colors ${view === "list" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"}`}>
            <List size={12} /> List
          </button>
          <button onClick={() => setView("calendar")}
            className={`flex items-center gap-1 px-3 py-1.5 text-xs font-medium transition-colors ${view === "calendar" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"}`}>
            <CalendarDays size={12} /> Calendar
          </button>
          {!isReadOnly && <button onClick={() => setView("reminders")} data-testid="reminders-tab"
            className={`flex items-center gap-1 px-3 py-1.5 text-xs font-medium transition-colors ${view === "reminders" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"}`}>
            <Bell size={12} /> Reminders
          </button>}
          <button onClick={() => setView("log")} data-testid="signoff-log-tab"
            className={`flex items-center gap-1 px-3 py-1.5 text-xs font-medium transition-colors ${view === "log" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"}`}>
            <ClipboardList size={12} /> Sign-off log
          </button>
        </div>

        {taskView && (
          <>
            <Select value={filterCategory} onValueChange={setFilterCategory}>
              <SelectTrigger className="h-8 text-xs w-48">
                <SelectValue placeholder="All categories" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All categories</SelectItem>
                {categories.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
              </SelectContent>
            </Select>

            <Select value={filterStatus} onValueChange={setFilterStatus}>
              <SelectTrigger className="h-8 text-xs w-36">
                <SelectValue placeholder="All statuses" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="overdue">Overdue</SelectItem>
                <SelectItem value="due_soon">Due Soon</SelectItem>
                <SelectItem value="current">Current</SelectItem>
                <SelectItem value="not_started">Not Started</SelectItem>
              </SelectContent>
            </Select>

            <span className="text-xs text-muted-foreground ml-auto">{filtered.length} task{filtered.length !== 1 ? "s" : ""}</span>
          </>
        )}
      </div>

      {/* Reminders panel */}
      {view === "reminders" && !isReadOnly && <RemindersPanel trackApi={trackApi} cfgKey={cfgKey} />}

      {/* Sign-off log: every sign-off, including removed tasks, so it shows even when no task is active */}
      {view === "log" && <SignoffLogPanel activeLabId={activeLabId} isReadOnly={isReadOnly} tasksKey={tasksKey} dashKey={dashKey} />}

      {/* Error state: a failed load must not read as an empty calendar */}
      {taskView && !isLoading && tasksError && (
        <div className="text-center py-16 border border-dashed border-destructive/40 rounded-2xl">
          <AlertTriangle size={36} className="mx-auto text-destructive mb-3" />
          <h3 className="font-semibold text-foreground mb-1">Couldn't load your calendar</h3>
          <p className="text-sm text-muted-foreground mb-4 max-w-sm mx-auto">
            Something went wrong loading your regulatory tasks. This does not mean your calendar was cleared. Check your connection and try again.
          </p>
          <Button size="sm" variant="outline" onClick={() => refetch()}>
            <History size={12} className="mr-1" />Retry
          </Button>
        </div>
      )}

      {/* Empty state */}
      {taskView && !isLoading && !tasksError && tasks.length === 0 && (
        <div className="text-center py-16 border border-dashed border-border rounded-2xl">
          <CalendarDays size={36} className="mx-auto text-muted-foreground mb-3" />
          <h3 className="font-semibold text-foreground mb-1">No tasks yet</h3>
          <p className="text-sm text-muted-foreground mb-4 max-w-sm mx-auto">
            {isReadOnly ? "Tasks the lab sets up will appear here for sign-off." : "Add tasks manually or import your calibration, correlation, and SOP schedule from VeritaMap®."}
          </p>
          {!isReadOnly && <div className="flex items-center justify-center gap-3">
            <Button size="sm" variant="outline" onClick={handleImport} disabled={importLoading}>
              <Upload size={12} className="mr-1" />Import from VeritaMap®
            </Button>
            <TaskFormDialog trigger={<Button size="sm"><Plus size={12} className="mr-1" />Add Task</Button>} onDone={() => refetch()} trackApi={trackApi} tasksKey={tasksKey} dashKey={dashKey} />
          </div>}
        </div>
      )}

      {/* Calendar view */}
      {view === "calendar" && tasks.length > 0 && <CalendarView tasks={filtered} />}

      {/* Grouped accordion list view */}
      {view === "list" && tasks.length > 0 && (
        <div className="space-y-3">
          {grouped.map(([cat, catTasks]) => (
            <GroupAccordion
              key={cat}
              category={cat}
              tasks={catTasks}
              onRefresh={() => refetch()}
              defaultOpen={worstStatus(catTasks) === "overdue" || worstStatus(catTasks) === "due_soon"}
              trackApi={trackApi}
              tasksKey={tasksKey}
              dashKey={dashKey}
            />
          ))}
        </div>
      )}
    </div>
  );
}
