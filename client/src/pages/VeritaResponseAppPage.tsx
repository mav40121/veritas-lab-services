import { useState, useEffect } from "react";
import { useIsReadOnly } from "@/components/SubscriptionBanner";
import { useAuth } from "@/components/AuthContext";
import { ModuleHowToCard } from "@/components/ModuleHowToCard";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useLabRoute } from "@/hooks/useLabRoute";
import { useMemberships, allowedAccreditorsForMembership } from "@/hooks/useMemberships";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { PT_ROOT_CAUSE_CATEGORIES } from "@shared/ptFailure";
import { isHardDeadline, isFindingOpen } from "@shared/findingCounts";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Info,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { Link, useLocation } from "wouter";
import { useToast } from "@/hooks/use-toast";
import { ClinicPrice } from "@/components/ClinicPrice";

type Accreditor = "CAP" | "TJC" | "COLA" | "CMS" | "AABB" | "ISO" | "Other";
type FindingStatus = "open" | "drafting" | "submitted" | "accepted" | "rejected_resubmit" | "closed";

const ACCREDITORS: { value: Accreditor; label: string; anchorLabel: string; offsetDays: number | null; deadlineNote: string }[] = [
  { value: "CAP",   label: "CAP",            anchorLabel: "Inspection date",     offsetDays: 30, deadlineNote: "30 days from inspection date." },
  { value: "TJC",   label: "TJC",            anchorLabel: "Final report posted", offsetDays: 60, deadlineNote: "60 days from posted final report." },
  { value: "CMS",   label: "CMS (CMS-2567)",   anchorLabel: "Receipt date",        offsetDays: 10, deadlineNote: "10 days from receipt. Public release at 14 days per CMS QSO-25-19-ALL." },
  { value: "AABB",  label: "AABB",           anchorLabel: "Event date",          offsetDays: 45, deadlineNote: "FDA notification within 45 days for reportable events; lab CAPA timing varies." },
  { value: "COLA",  label: "COLA",           anchorLabel: "Notice date",         offsetDays: 30, deadlineNote: "COLA is consultative; no hard deadline. Soft target of 30 days as a check-in." },
  // ISO 15189 (#108): the accreditation body sets the response time in its report, so the lab enters the due date.
  { value: "ISO",   label: "ISO 15189",      anchorLabel: "Assessment date",     offsetDays: null, deadlineNote: "Your ISO 15189 accreditation body sets the response time. Enter the due date from its assessment report." },
  { value: "Other", label: "Other",          anchorLabel: "Anchor date",         offsetDays: 30, deadlineNote: "Neutral default of 30 days." },
];

// Audit #11: only CMS/CAP/TJC carry a hard regulatory response deadline. COLA is
// consultative (no hard deadline) and AABB's 45 days is the FDA reportable-event
// window, not a lab CAPA deadline. Their clocks are SOFT TARGETS: amber "target"
// styling, not red "overdue", and they are excluded from the "past their
// deadline" overdue count/banner.
// ISO 15189 is hard too: its due date is the one the accreditation body set, entered by the lab (#108).
// The rule (isHardDeadline, isFindingOpen) is shared/findingCounts.ts, which the compliance digest counts by too.

const STATUS_BADGES: Record<FindingStatus, { label: string; cls: string }> = {
  open:                 { label: "Open",        cls: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400" },
  drafting:             { label: "Drafting",    cls: "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400" },
  submitted:            { label: "Submitted",   cls: "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400" },
  accepted:             { label: "Accepted",    cls: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400" },
  rejected_resubmit:    { label: "Resubmit",    cls: "bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400" },
  closed:               { label: "Closed",      cls: "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400" },
};

function computeDueDate(accreditor: Accreditor, anchorIso: string): string | null {
  if (!anchorIso) return null;
  const cfg = ACCREDITORS.find((a) => a.value === accreditor);
  if (!cfg || cfg.offsetDays == null) return null;
  const d = new Date(anchorIso);
  if (isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() + cfg.offsetDays);
  return d.toISOString().slice(0, 10);
}

function daysUntil(iso: string | null): number | null {
  if (!iso) return null;
  const target = new Date(iso);
  if (isNaN(target.getTime())) return null;
  const today = new Date();
  const t0 = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const t1 = Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), target.getUTCDate());
  return Math.round((t1 - t0) / (1000 * 60 * 60 * 24));
}

export default function VeritaResponseAppPage() {
  // #84 Phase 3: creating and deleting findings is VeritaResponse setup.
  const isReadOnly = useIsReadOnly("veritaresponse");
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const [findings, setFindings] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  // "Assigned to me" (B6): the reminder and assignment emails link to the finding itself.
  const [mineOnly, setMineOnly] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [saving, setSaving] = useState(false);
  const { toast } = useToast();

  // New finding form state
  // Default to CMS because every lab holds CLIA so CMS is always in the
  // allowed set. The dropdown filters to the active lab's accreditors;
  // if the lab claims CAP/TJC/COLA/AABB, the user can pick those there.
  const [newAccreditor, setNewAccreditor] = useState<Accreditor>("CMS");
  const [newFindingNumber, setNewFindingNumber] = useState("");
  const [newStandardRef, setNewStandardRef] = useState("");
  const [newPhaseOrSeverity, setNewPhaseOrSeverity] = useState("");
  const [newInspectionId, setNewInspectionId] = useState("");
  const [newAnchorDate, setNewAnchorDate] = useState("");
  const [newIsoDueDate, setNewIsoDueDate] = useState("");
  const [newDescription, setNewDescription] = useState("");
  // PT-failure investigation (source_type = 'pt_failure'). Reuses the same
  // finding record + CAPA workflow; these are the PT-specific head fields.
  const [newSourceType, setNewSourceType] = useState<"inspection" | "pt_failure" | "internal_nce" | "fda_deviation">("inspection");
  const [newPtProgram, setNewPtProgram] = useState("");
  const [newPtEvent, setNewPtEvent] = useState("");
  const [newPtAnalyte, setNewPtAnalyte] = useState("");
  const [newPtScore, setNewPtScore] = useState("");
  const [newPtResultSummary, setNewPtResultSummary] = useState("");
  const [newRootCauseCategory, setNewRootCauseCategory] = useState("");
  // #36 internal NCE: a lab-found event with no survey/PT trigger.
  const [newEventDate, setNewEventDate] = useState("");
  const [newDiscoveredBy, setNewDiscoveredBy] = useState("");
  const isPt = newSourceType === "pt_failure";
  const isNce = newSourceType === "internal_nce";
  // FDA product deviation (21 CFR 606.171, St. Charles REQ-065): a lab event like an NCE (no accreditor),
  // plus the three 606.171(b) reportability questions and the date the information was acquired.
  const isFda = newSourceType === "fda_deviation";
  // Entry-type templates (2026-10-26, D2): a PT failure is not filed under an accreditor either; its clock counts
  // from the PT evaluation received date.
  const noAccreditor = isNce || isFda || isPt;
  const [fdaInfoDate, setFdaInfoDate] = useState("");
  const [fdaProductType, setFdaProductType] = useState("");
  const [fdaProductId, setFdaProductId] = useState("");
  const [fdaKind, setFdaKind] = useState("");
  const [fdaAffects, setFdaAffects] = useState("");
  const [fdaInFacility, setFdaInFacility] = useState("");
  const [fdaDistributed, setFdaDistributed] = useState("");
  const fdaAllYes = fdaAffects === "yes" && fdaInFacility === "yes" && fdaDistributed === "yes";
  const fdaAnyNo = fdaAffects === "no" || fdaInFacility === "no" || fdaDistributed === "no";
  const fdaDue = (() => {
    if (!fdaAllYes || !/^\d{4}-\d{2}-\d{2}$/.test(fdaInfoDate)) return "";
    const d = new Date(fdaInfoDate + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + 45); return d.toISOString().slice(0, 10);
  })();

  const hasPlanAccess = !!user?.plan && ["annual", "professional", "lab", "complete", "veritamap", "veritascan", "veritacomp", "clinic", "waived", "community", "hospital", "large_hospital", "enterprise"].includes(user.plan);

  // Multi-Lab Tier 2 Phase 3.10b: lab-scope reads/writes.
  const activeLabId = useActiveLabId();
  const labRoute = useLabRoute();

  // Filter the accreditor picker against the active lab's accreditation flags
  // so a user can only file findings for bodies the lab actually claims. CMS
  // and Other are always available; CAP/TJC/COLA/AABB only if flagged.
  const { data: memberships } = useMemberships();
  const activeMembership = memberships?.find(m => m.labId === activeLabId) ?? null;
  const allowedAccreditorSet = allowedAccreditorsForMembership(activeMembership);
  const visibleAccreditors = ACCREDITORS.filter(a => allowedAccreditorSet.has(a.value));
  const findingsApi = activeLabId
    ? `${API_BASE}/api/labs/${activeLabId}/findings`
    : `${API_BASE}/api/findings`;
  const findingItemUrl = (id: number | string) =>
    activeLabId
      ? `${API_BASE}/api/labs/${activeLabId}/findings/${id}`
      : `${findingsApi}/${id}`;

  const fetchData = async () => {
    setLoading(true);
    try {
      const res = await fetch(`${findingsApi}`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`Failed to load findings (${res.status})`);
      const data = await res.json();
      setFindings(Array.isArray(data) ? data : []);
      setLoadError(false);
    } catch {
      // Audit #2: a failed load must NOT read as an empty board. Flag the error
      // so the list renders a distinct error state instead of "No findings yet".
      // Keep any previously loaded rows in place; if a refresh fails over
      // existing data, toast so the stale state is not mistaken for fresh.
      setLoadError(true);
      if (findings.length) {
        toast({ variant: "destructive", title: "Couldn't refresh findings", description: "Showing the last loaded list. Check your connection and retry." });
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // Audit #7: re-fetch when the active lab changes, else the list keeps
    // showing the prior lab's findings under the new lab's URL after a switch.
    if (hasPlanAccess) {
      fetchData();
    } else {
      setLoading(false);
    }
  }, [hasPlanAccess, activeLabId]);

  const handleCreate = async () => {
    if (!newAccreditor) return;
    setSaving(true);
    try {
      const res = await fetch(`${findingsApi}`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          accreditor: noAccreditor ? null : newAccreditor,
          inspection_id: noAccreditor ? null : (newInspectionId.trim() || null),
          finding_number: noAccreditor ? null : (newFindingNumber.trim() || null),
          standard_ref: noAccreditor ? null : (newStandardRef.trim() || null),
          phase_or_severity: newPhaseOrSeverity.trim() || null,
          description: newDescription.trim() || null,
          anchor_date: (isPt || !noAccreditor) ? (newAnchorDate || null) : null,
          ...(!noAccreditor && newAccreditor === "ISO" ? { due_date: newIsoDueDate || null } : {}),
          status: "open",
          source_type: newSourceType,
          event_date: isNce ? (newEventDate || null) : isFda ? (fdaInfoDate || null) : null,
          discovered_by: (isNce || isFda) ? (newDiscoveredBy.trim() || null) : null,
          ...(isFda ? {
            fda_info_date: fdaInfoDate || null, fda_product_type: fdaProductType || null, fda_product_id: fdaProductId.trim() || null,
            fda_event_kind: fdaKind || null, fda_affects_product: fdaAffects || null, fda_in_facility: fdaInFacility || null,
            fda_distributed: fdaDistributed || null,
          } : {}),
          pt_program: isPt ? (newPtProgram.trim() || null) : null,
          pt_event: isPt ? (newPtEvent.trim() || null) : null,
          pt_analyte: isPt ? (newPtAnalyte.trim() || null) : null,
          pt_score: isPt ? (newPtScore.trim() || null) : null,
          pt_result_summary: isPt ? (newPtResultSummary.trim() || null) : null,
          root_cause_category: isPt ? (newRootCauseCategory || null) : null,
        }),
      });
      if (!res.ok) {
        // Audit #3: never report a failed create as success. Keep the dialog
        // open with the entered data and surface the server's message.
        const body = await res.json().catch(() => ({}));
        toast({ variant: "destructive", title: "Could not create finding", description: body?.error || `Request failed (${res.status})` });
        return;
      }
      setNewAccreditor("CMS");
      setNewFindingNumber("");
      setNewStandardRef("");
      setNewPhaseOrSeverity("");
      setNewInspectionId("");
      setNewAnchorDate("");
      setNewIsoDueDate("");
      setNewDescription("");
      setNewSourceType("inspection");
      setNewPtProgram(""); setNewPtEvent(""); setNewPtAnalyte(""); setNewPtScore("");
      setNewPtResultSummary(""); setNewRootCauseCategory("");
      setNewEventDate(""); setNewDiscoveredBy("");
      setFdaInfoDate(""); setFdaProductType(""); setFdaProductId(""); setFdaKind(""); setFdaAffects(""); setFdaInFacility(""); setFdaDistributed("");
      setShowCreate(false);
      await fetchData();
    } catch {
      toast({ variant: "destructive", title: "Could not create finding", description: "Check your connection and try again." });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: number) => {
    // Audit #8: a failed delete must not silently look like success.
    try {
      const res = await fetch(`${findingsApi}/${id}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        toast({ variant: "destructive", title: "Could not delete finding", description: body?.error || `Request failed (${res.status})` });
        return;
      }
    } catch {
      toast({ variant: "destructive", title: "Could not delete finding", description: "Check your connection and try again." });
      return;
    }
    await fetchData();
  };

  // Plan gate
  if (!hasPlanAccess) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center">
        <ClipboardList size={48} className="mx-auto mb-4 text-[#006064]" />
        <h2 className="text-2xl font-bold mb-2">VeritaResponse&trade;</h2>
        <p className="text-muted-foreground mb-6">
          Post-survey deficiency response is included in Clinic (<ClinicPrice />/yr) and above. Upgrade to manage findings, due-date clocks, and corrective-action drafting.
        </p>
        <Button asChild className="bg-[#006064] hover:bg-[#004d50] text-white">
          <Link href={user ? labRoute("/account/settings") : "/pricing"}>{user ? "Upgrade Plan" : "See plans"}</Link>
        </Button>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24 text-muted-foreground">
        <RefreshCw size={20} className="animate-spin mr-2" />
        Loading findings...
      </div>
    );
  }

  const previewDue = computeDueDate(newAccreditor, newAnchorDate);
  const anchorLabel = ACCREDITORS.find((a) => a.value === newAccreditor)?.anchorLabel ?? "Anchor date";
  const deadlineNote = ACCREDITORS.find((a) => a.value === newAccreditor)?.deadlineNote ?? "";

  const isMine = (f: any) => !!f.assignee_user_id && Number(f.assignee_user_id) === Number(user?.id);
  const mineCount = findings.filter((f) => isMine(f) && isFindingOpen(f)).length;
  const shownFindings = mineOnly ? findings.filter(isMine) : findings;

  const openCount = findings.filter(isFindingOpen).length;
  const overdueCount = findings.filter((f) => {
    if (!f.due_date) return false;
    if (!isFindingOpen(f)) return false;
    if (!isHardDeadline(f.accreditor)) return false; // #11: soft clocks are not "overdue"
    const d = daysUntil(f.due_date);
    return d !== null && d < 0;
  }).length;
  const dueSoonCount = findings.filter((f) => {
    if (!f.due_date) return false;
    if (!isFindingOpen(f)) return false;
    const d = daysUntil(f.due_date);
    return d !== null && d >= 0 && d <= 7;
  }).length;

  return (
    <div className="max-w-5xl mx-auto px-4 py-8 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">VeritaResponse&trade;</h1>
          <p className="text-sm text-muted-foreground mt-0.5">Corrective actions from surveys, PT, internal events and FDA deviations, tracked to closure</p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={fetchData}
            disabled={loading}
          >
            <RefreshCw size={14} className={`mr-1.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button
            size="sm"
            className="bg-[#006064] hover:bg-[#004d50] text-white"
            hidden={isReadOnly}
            onClick={() => setShowCreate(true)}
          >
            <Plus size={14} className="mr-1.5" />
            New Finding
          </Button>
        </div>
      </div>

      <ModuleHowToCard
        moduleKey="veritaresponse"
        moduleName="VeritaResponse™"
        whatItDoes="VeritaResponse™ carries every corrective action to closure: survey and inspection findings, proficiency testing failures, internal non-conforming events and FDA product deviations, plus the QC and alternative-assessment escalations sent from VeritaQC™ and VeritaPT™. Each finding runs on its own clock: CMS 10 days from receipt of the CMS-2567, CAP 30 days from the inspection, TJC 60 days from the posted final report, COLA (30) and AABB (45) as soft targets, the date your ISO 15189 body sets, and none for an internal event. It writes the response in the accreditor's format and follows the fix with 30, 60 and 90-day effectiveness checks."
        howToUse={[
          "Click New Finding and pick the type: inspection finding, PT failure, internal event (NCE) or FDA product deviation. QC and alternative-assessment escalations arrive here on their own.",
          "For an inspection finding, pick the accreditor and enter the date its clock starts (receipt, inspection or final report); the due date follows. An FDA deviation gets its Form FDA 3486 report-by date from the three reportability questions.",
          "Work the plan: immediate action and containment, root cause, corrective action, preventive action and the monitoring plan, with the completion date.",
          "Check the linked evidence (VeritaScan® documents, the VeritaQC™ corrective action, and your most recent VeritaCheck® study when the finding cites a 42 CFR 493 standard), then generate the response document: a CMS-2567-compatible plan of correction, or the CAP, TJC, COLA, AABB or internal event report.",
          "The medical director or designee signs off, and the 30, 60 and 90-day effectiveness checks confirm the fix held."
        ]}
      />

      {/* Summary tiles */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
        <Card>
          <CardContent className="pt-4 pb-4 text-center">
            <div className={`text-3xl font-bold ${overdueCount > 0 ? "text-red-600 dark:text-red-400" : "text-foreground"}`}>
              {overdueCount}
            </div>
            <div className="text-xs text-muted-foreground mt-1">Overdue</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 pb-4 text-center">
            <div className={`text-3xl font-bold ${dueSoonCount > 0 ? "text-amber-600 dark:text-amber-400" : "text-foreground"}`}>
              {dueSoonCount}
            </div>
            <div className="text-xs text-muted-foreground mt-1">Due within 7 days</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 pb-4 text-center">
            <div className="text-3xl font-bold text-[#006064] dark:text-teal-400">
              {openCount}
            </div>
            <div className="text-xs text-muted-foreground mt-1">Open + In Progress</div>
          </CardContent>
        </Card>
      </div>

      {overdueCount > 0 && (
        <div className="flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 dark:bg-red-900/10 dark:border-red-800 p-4">
          <AlertTriangle size={18} className="text-red-600 dark:text-red-400 mt-0.5 shrink-0" />
          <div className="text-sm text-red-800 dark:text-red-300">
            <span className="font-semibold">{overdueCount} finding{overdueCount !== 1 ? "s" : ""} past their deadline.</span>{" "}
            Submit each response as soon as it is complete. CMS-2567 findings past 10 days from receipt risk escalation under 42 CFR &sect;493.1832.
          </div>
        </div>
      )}

      {/* Assigned to me */}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={mineOnly ? "outline" : "default"} className={mineOnly ? "" : "bg-[#006064] hover:bg-[#004d50] text-white"} onClick={() => setMineOnly(false)} data-testid="findings-all">All findings</Button>
        <Button size="sm" variant={mineOnly ? "default" : "outline"} className={mineOnly ? "bg-[#006064] hover:bg-[#004d50] text-white" : ""} onClick={() => setMineOnly(true)} data-testid="findings-mine">Assigned to me{mineCount > 0 ? ` (${mineCount} open)` : ""}</Button>
      </div>

      {/* List */}
      <Card>
        <CardContent className="p-0">
          <div className="overflow-auto max-h-[70vh]">
            <table className="w-full text-sm" style={{ minWidth: 780 }}>
              <thead className="[&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-muted">
                <tr className="text-muted-foreground border-b text-xs bg-muted/30">
                  <th className="text-left py-2.5 px-4">Accreditor</th>
                  <th className="text-left py-2.5 pr-4">Finding #</th>
                  <th className="text-left py-2.5 pr-4">Standard</th>
                  <th className="text-left py-2.5 pr-4">Due</th>
                  <th className="text-left py-2.5 pr-4">Assigned to</th>
                  <th className="text-left py-2.5 pr-4">Status</th>
                  <th className="py-2.5 pr-4"></th>
                </tr>
              </thead>
              <tbody>
                {loadError && findings.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-12 text-center">
                      <AlertTriangle size={28} className="mx-auto text-destructive mb-2" />
                      <div className="font-semibold text-foreground mb-1">Couldn't load your findings</div>
                      <div className="text-sm text-muted-foreground mb-3 max-w-sm mx-auto">
                        Something went wrong loading this lab's deficiency findings. This does not mean your findings were cleared. Check your connection and try again.
                      </div>
                      <Button size="sm" variant="outline" onClick={fetchData}>
                        <RefreshCw size={12} className="mr-1.5" />Retry
                      </Button>
                    </td>
                  </tr>
                )}
                {!loadError && findings.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-muted-foreground text-sm">
                      No findings yet. Click "New Finding" to record one.
                    </td>
                  </tr>
                )}
                {findings.length > 0 && shownFindings.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-muted-foreground text-sm">No findings are assigned to you.</td>
                  </tr>
                )}
                {shownFindings.map((f) => {
                  const d = daysUntil(f.due_date);
                  // #11: soft-clock accreditors (COLA/AABB) read "target", not "overdue".
                  const hard = isHardDeadline(f.accreditor);
                  // BUG-167: a closed or accepted finding shows its date only, by the rule the tiles count by.
                  const open = isFindingOpen(f);
                  const dueLabel = !f.due_date
                    ? "No deadline"
                    : d === null || !open
                      ? f.due_date
                      : d < 0
                        ? hard
                          ? `${Math.abs(d)}d overdue (${f.due_date})`
                          : `${Math.abs(d)}d past target (${f.due_date})`
                        : d === 0
                          ? hard
                            ? `Due today (${f.due_date})`
                            : `Target today (${f.due_date})`
                          : `In ${d}d (${f.due_date})`;
                  const dueCls = !f.due_date || !open
                    ? "text-muted-foreground"
                    : d !== null && d < 0
                      ? hard
                        ? "text-red-700 dark:text-red-400 font-semibold"
                        : "text-amber-700 dark:text-amber-400 font-medium"
                      : d !== null && d <= 7
                        ? "text-amber-700 dark:text-amber-400 font-medium"
                        : "text-muted-foreground";
                  const status = (f.status || "open") as FindingStatus;
                  const badge = STATUS_BADGES[status] ?? STATUS_BADGES.open;
                  return (
                    <tr
                      key={f.id}
                      className="border-b border-border/50 hover:bg-muted/20 cursor-pointer"
                      onClick={() => navigate(labRoute(`/veritaresponse/${f.id}`))}
                    >
                      <td className="py-3 px-4 font-medium">
                        {/* Only an inspection finding is filed under an accreditor; the other types show their badge alone. */}
                        {f.accreditor === "Other" && (f as any).source_type && (f as any).source_type !== "inspection" ? "" : f.accreditor === "ISO" ? "ISO 15189" : f.accreditor}
                        {(f as any).source_type === "pt_failure" && (
                          <Badge className="ml-2 bg-purple-100 text-purple-800 dark:bg-purple-950/40 dark:text-purple-300 text-[10px] whitespace-nowrap">PT failure</Badge>
                        )}
                        {(f as any).source_type === "internal_nce" && (
                          <Badge className="ml-2 bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 text-[10px] whitespace-nowrap">Internal NCE</Badge>
                        )}
                        {(f as any).source_type === "fda_deviation" && (
                          <Badge className="ml-2 bg-rose-100 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300 text-[10px] whitespace-nowrap">FDA deviation</Badge>
                        )}
                        {(f as any).source_type === "qc_escalation" && (
                          <Badge className="ml-2 bg-sky-100 text-sky-800 dark:bg-sky-950/40 dark:text-sky-300 text-[10px] whitespace-nowrap">QC event</Badge>
                        )}
                        {(f as any).source_type === "aaa_escalation" && (
                          <Badge className="ml-2 bg-indigo-100 text-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300 text-[10px] whitespace-nowrap">Alternative assessment</Badge>
                        )}
                      </td>
                      <td className="py-3 pr-4 text-muted-foreground">{f.finding_number || "-"}</td>
                      <td className="py-3 pr-4 text-muted-foreground text-xs">{f.standard_ref || "-"}</td>
                      <td className={`py-3 pr-4 text-xs ${dueCls}`}>{dueLabel}</td>
                      <td className="py-3 pr-4 text-xs" data-testid={`finding-assignee-${f.id}`}>{f.assignee_user_id ? (isMine(f) ? "You" : f.assignee_name || "Lab user") : <span className="text-muted-foreground">-</span>}</td>
                      <td className="py-3 pr-4">
                        <Badge className={`${badge.cls} text-xs whitespace-nowrap font-medium`}>
                          {status === "accepted" && <CheckCircle2 size={11} className="mr-1" />}
                          {badge.label}
                        </Badge>
                      </td>
                      <td className="py-3 pr-4" onClick={(e) => e.stopPropagation()}>
                        <ConfirmDialog
                          title="Delete Finding?"
                          message="Delete this finding and all its history? This cannot be undone."
                          confirmLabel="Delete"
                          onConfirm={() => handleDelete(f.id)}
                        >
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 w-7 p-0 text-red-500 hover:text-red-700"
                            hidden={isReadOnly}
                            data-fn="delete"
                          >
                            <Trash2 size={13} />
                          </Button>
                        </ConfirmDialog>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* PHI nudge */}
      <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-900/10 dark:border-amber-800 p-4">
        <Info size={16} className="text-amber-700 dark:text-amber-400 mt-0.5 shrink-0" />
        <p className="text-sm text-amber-800 dark:text-amber-300">
          VeritaResponse is a PHI-free zone. Refer to patients or samples by internal case number, not name or MRN. Surveyor portals (CAP e-LAB Solutions Suite, Joint Commission Connect, CMS-2567) have their own secure submission paths for any patient-level evidence required.
        </p>
      </div>

      {/* Create dialog */}
      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{isPt ? "Log PT Failure Investigation" : isNce ? "Log Internal Event (NCE)" : isFda ? "Log FDA Product Deviation" : "New Finding"}</DialogTitle>
          </DialogHeader>

          <div className="space-y-3">
            {/* Record type: an inspection deficiency, a proficiency-testing failure
                investigation, or an internal non-conforming event (#36). All three
                reuse the same CAPA workflow; only the head fields differ. */}
            <div className="flex gap-2 flex-wrap">
              <Button type="button" size="sm" variant={(!isPt && !noAccreditor) ? "default" : "outline"} className={(!isPt && !noAccreditor) ? "bg-[#006064] hover:bg-[#004d50] text-white" : ""} onClick={() => setNewSourceType("inspection")}>Inspection finding</Button>
              <Button type="button" size="sm" variant={isPt ? "default" : "outline"} className={isPt ? "bg-[#006064] hover:bg-[#004d50] text-white" : ""} onClick={() => setNewSourceType("pt_failure")}>PT failure</Button>
              <Button type="button" size="sm" variant={isNce ? "default" : "outline"} className={isNce ? "bg-[#006064] hover:bg-[#004d50] text-white" : ""} onClick={() => setNewSourceType("internal_nce")}>Internal event (NCE)</Button>
              <Button type="button" size="sm" variant={isFda ? "default" : "outline"} className={isFda ? "bg-[#006064] hover:bg-[#004d50] text-white" : ""} onClick={() => setNewSourceType("fda_deviation")} data-testid="source-fda-deviation">FDA product deviation</Button>
            </div>
            {isPt && (
              <p className="text-xs text-muted-foreground">42 CFR 493.1236(a) and (d): proficiency testing results are evaluated, and the evaluation documented. This opens a PT failure with its own investigation checklist. It is not filed under an accreditor; its clock runs from the date the evaluation was received.</p>
            )}
            {isPt && (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs">PT program / provider</Label>
                  <Input value={newPtProgram} onChange={(e) => setNewPtProgram(e.target.value)} placeholder="e.g. CAP, API, AAB" className="h-8 text-sm" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Event / mailing</Label>
                  <Input value={newPtEvent} onChange={(e) => setNewPtEvent(e.target.value)} placeholder="e.g. 2026 C-A" className="h-8 text-sm" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Analyte</Label>
                  <Input value={newPtAnalyte} onChange={(e) => setNewPtAnalyte(e.target.value)} placeholder="e.g. Glucose" className="h-8 text-sm" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Score</Label>
                  <Input value={newPtScore} onChange={(e) => setNewPtScore(e.target.value)} placeholder="e.g. 60% (3/5)" className="h-8 text-sm" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">PT evaluation received</Label>
                  <Input type="date" value={newAnchorDate} onChange={(e) => setNewAnchorDate(e.target.value)} className="h-8 text-sm" data-testid="pt-eval-received" />
                </div>
                <div className="space-y-1 col-span-2">
                  <Label className="text-xs">Result summary</Label>
                  <Input value={newPtResultSummary} onChange={(e) => setNewPtResultSummary(e.target.value)} placeholder="Which challenges failed and by how much. No patient data." className="h-8 text-sm" />
                </div>
                <div className="space-y-1 col-span-2">
                  <Label className="text-xs">Root-cause category</Label>
                  <Select value={newRootCauseCategory} onValueChange={setNewRootCauseCategory}>
                    <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Select after investigation" /></SelectTrigger>
                    <SelectContent>
                      {PT_ROOT_CAUSE_CATEGORIES.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              {isFda && (
                <>
                  <div className="space-y-1 col-span-2">
                    <p className="text-xs text-muted-foreground">21 CFR 606.171: a deviation or unexpected event in manufacturing, testing, processing, labeling, storage, holding or distribution of blood or blood components. It is reportable to FDA (Form FDA 3486 to CBER) when all three questions below are yes, no later than 45 calendar days after you acquire information suggesting a reportable event. Every deviation is investigated, reportable or not. No patient information.</p>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Date information acquired</Label>
                    <Input type="date" value={fdaInfoDate} onChange={(e) => setFdaInfoDate(e.target.value)} className="h-8 text-sm" data-testid="fda-info-date" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Discovered by</Label>
                    <Input value={newDiscoveredBy} onChange={(e) => setNewDiscoveredBy(e.target.value)} placeholder="Name or role who found it" className="h-8 text-sm" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Product</Label>
                    <Select value={fdaProductType} onValueChange={setFdaProductType}>
                      <SelectTrigger className="h-8 text-sm" data-testid="fda-product-type"><SelectValue placeholder="Select product" /></SelectTrigger>
                      <SelectContent>
                        {[["red_cells", "Red blood cells"], ["whole_blood", "Whole blood"], ["plasma", "Plasma"], ["platelets", "Platelets"], ["cryoprecipitate", "Cryoprecipitate"], ["granulocytes", "Granulocytes"], ["source_plasma", "Source plasma"], ["other", "Other"]].map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Unit / product number</Label>
                    <Input value={fdaProductId} onChange={(e) => setFdaProductId(e.target.value)} placeholder="Product unit number (no patient identifiers)" className="h-8 text-sm" />
                  </div>
                  <div className="space-y-1 col-span-2">
                    <Label className="text-xs">Type of event</Label>
                    <Select value={fdaKind} onValueChange={setFdaKind}>
                      <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Select" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="deviation">Deviation from cGMP, regulations, standards or specifications</SelectItem>
                        <SelectItem value="unexpected_event">Unexpected or unforeseeable event</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {[
                    ["fda-q-affects", "1. May it affect the safety, purity or potency of the product?", fdaAffects, setFdaAffects],
                    ["fda-q-facility", "2. Did it occur in your facility or one under contract with you?", fdaInFacility, setFdaInFacility],
                    ["fda-q-distributed", "3. Was the product distributed?", fdaDistributed, setFdaDistributed],
                  ].map(([tid, label, val, set]: any) => (
                    <div key={tid} className="col-span-2 flex flex-wrap items-center justify-between gap-2 rounded border border-border px-2 py-1.5">
                      <span className="text-xs">{label}</span>
                      <div className="flex gap-1" data-testid={tid}>
                        {["yes", "no"].map((opt) => (
                          <Button key={opt} type="button" size="sm" variant={val === opt ? "default" : "outline"} className={`h-7 px-3 text-xs ${val === opt ? "bg-[#006064] hover:bg-[#004d50] text-white" : ""}`} onClick={() => set(opt)}>{opt === "yes" ? "Yes" : "No"}</Button>
                        ))}
                      </div>
                    </div>
                  ))}
                  <div className="col-span-2 text-xs rounded px-2 py-1.5 bg-muted/40" data-testid="fda-reportability">
                    {fdaAllYes
                      ? (fdaDue ? <span className="font-medium text-rose-700 dark:text-rose-300">Reportable to FDA. Submit Form FDA 3486 to CBER by {fdaDue}.</span> : <span className="font-medium text-rose-700 dark:text-rose-300">Reportable to FDA. Enter the date the information was acquired to set the 45-day report-by date.</span>)
                      : fdaAnyNo
                        ? <span>Not reportable under 606.171(b). Investigate and document it here (606.171(f)).</span>
                        : <span className="text-muted-foreground">Answer the three questions to see whether it is reportable.</span>}
                  </div>
                </>
              )}
              {isNce && (
                <>
                  <div className="space-y-1 col-span-2">
                    <p className="text-xs text-muted-foreground">An internal non-conforming event is a lab-found issue (specimen, reagent, equipment, result reporting, etc.) with no survey or PT trigger. It opens the full corrective-action workflow and requires the medical director or an owner/admin to sign off the write-up.</p>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Event date</Label>
                    <Input type="date" value={newEventDate} onChange={(e) => setNewEventDate(e.target.value)} className="h-8 text-sm" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Discovered by</Label>
                    <Input value={newDiscoveredBy} onChange={(e) => setNewDiscoveredBy(e.target.value)} placeholder="Name or role who found it" className="h-8 text-sm" />
                  </div>
                </>
              )}
              {!noAccreditor && (
                <>
                  <div className="space-y-1">
                    <Label className="text-xs">Accreditor</Label>
                    <Select value={newAccreditor} onValueChange={(v) => setNewAccreditor(v as Accreditor)}>
                      <SelectTrigger className="h-8 text-sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {visibleAccreditors.map((a) => <SelectItem key={a.value} value={a.value}>{a.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">{anchorLabel}</Label>
                    <Input
                      type="date"
                      value={newAnchorDate}
                      onChange={(e) => setNewAnchorDate(e.target.value)}
                      className="h-8 text-sm"
                    />
                  </div>
                  {newAccreditor === "ISO" && (
                    <div className="space-y-1">
                      <Label className="text-xs">Due date (from your accreditation body)</Label>
                      <Input
                        type="date"
                        value={newIsoDueDate}
                        onChange={(e) => setNewIsoDueDate(e.target.value)}
                        className="h-8 text-sm"
                        data-testid="iso-due-date"
                      />
                    </div>
                  )}
                  <div className="space-y-1 col-span-2">
                    <p className="text-xs text-muted-foreground">{deadlineNote}</p>
                    {previewDue && (
                      <p className="text-xs">
                        <span className="font-semibold text-[#006064]">Computed due date:</span>{" "}
                        <span className="font-mono">{previewDue}</span>
                      </p>
                    )}
                  </div>
                </>
              )}
              {!noAccreditor && (
                <>
                  <div className="space-y-1">
                    <Label className="text-xs">Finding #</Label>
                    <Input
                      value={newFindingNumber}
                      onChange={(e) => setNewFindingNumber(e.target.value)}
                      placeholder="e.g. 1 or RFI 03.01.01.01"
                      className="h-8 text-sm"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Standard or CFR reference</Label>
                    <Input
                      value={newStandardRef}
                      onChange={(e) => setNewStandardRef(e.target.value)}
                      placeholder="e.g. GEN.20377 or 42 CFR 493.1251"
                      className="h-8 text-sm"
                    />
                  </div>
                </>
              )}
              <div className="space-y-1">
                <Label className="text-xs">{noAccreditor ? "Severity / impact" : "Phase / Severity"}</Label>
                <Input
                  value={newPhaseOrSeverity}
                  onChange={(e) => setNewPhaseOrSeverity(e.target.value)}
                  placeholder="e.g. Phase II, Condition-level, NER risk 3"
                  className="h-8 text-sm"
                />
              </div>
              {!noAccreditor && (
                <div className="space-y-1">
                  <Label className="text-xs">Inspection ID (optional)</Label>
                  <Input
                    value={newInspectionId}
                    onChange={(e) => setNewInspectionId(e.target.value)}
                    placeholder="Internal or accreditor reference"
                    className="h-8 text-sm"
                  />
                </div>
              )}
              <div className="space-y-1 col-span-2">
                <Label className="text-xs">{isPt ? "Description of the PT failure" : isFda ? "Description of the deviation" : isNce ? "Description of the event" : "Description of the deficiency"}</Label>
                <Textarea
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                  placeholder="Narrative only. No patient names or MRNs."
                  className="text-sm min-h-[80px]"
                />
              </div>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCreate(false)}>Cancel</Button>
            <Button
              className="bg-[#006064] hover:bg-[#004d50] text-white"
              onClick={handleCreate}
              disabled={saving || (!noAccreditor && !newAccreditor) || (isFda && !fdaInfoDate)}
            >
              {saving ? "Saving..." : isPt ? "Log PT Failure" : isNce ? "Log Internal Event" : isFda ? "Log FDA Deviation" : "Create Finding"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
