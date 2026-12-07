import { useState } from "react";
import { Link, useLocation } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/components/AuthContext";
import { ModuleHowToCard } from "@/components/ModuleHowToCard";
import { useIsReadOnly, useCanRecord } from "@/components/SubscriptionBanner";
import { API_BASE, responseErrorText } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useLabRoute } from "@/hooks/useLabRoute";
import { SCAN_ITEMS } from "@/lib/veritaScanData";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ScanCarryPicker } from "@/components/ScanCarryPicker";
import { ScanItemChangesBanner } from "@/components/ScanItemChanges";
import { labDayOf } from "@/lib/labDate";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Plus,
  Trash2,
  ChevronRight,
  ClipboardList,
  AlertTriangle,
  AlertOctagon,
  CheckCircle2,
  Lock,
  GraduationCap,
  ListChecks,
} from "lucide-react";

interface ScanSummary {
  id: number;
  name: string;
  createdAt: string;
  updatedAt: string;
  assessedCount: number;    // items that are NOT "Not Assessed"
  compliantCount: number;
  needsAttentionCount: number;
  immediateActionCount: number;
  naCount: number;
  totalItems: number;       // dynamic; equals SCAN_ITEMS.length on the client at scan-creation time
  isTeaching?: boolean;     // Build #7: scan is a guided teaching example
}

interface AssignedItem {
  scan_id: number;
  scan_name: string;
  item_id: number;
  status: string;
  due_date: string | null;
  question: string;
  carried_pending?: number;
}

function ComplianceMeter({ pct }: { pct: number | null }) {
  if (pct === null) return <span className="text-xs text-muted-foreground">-</span>;
  const color =
    pct >= 80 ? "bg-emerald-500" : pct >= 60 ? "bg-amber-500" : "bg-red-500";
  const textColor =
    pct >= 80 ? "text-emerald-700" : pct >= 60 ? "text-amber-700" : "text-red-700";
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1 bg-muted rounded-full h-1.5 overflow-hidden min-w-[80px]">
        <div
          className={`h-full rounded-full transition-all ${color}`}
          style={{ width: `${Math.min(100, pct)}%` }}
        />
      </div>
      <span className={`text-xs font-semibold tabular-nums ${textColor}`}>
        {Math.round(pct)}%
      </span>
    </div>
  );
}

function ProgressBar({ assessed, total }: { assessed: number; total: number }) {
  const pct = total > 0 ? (assessed / total) * 100 : 0;
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1 bg-muted rounded-full h-1.5 overflow-hidden min-w-[80px]">
        <div
          className="h-full rounded-full bg-primary/70 transition-all"
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="text-xs text-muted-foreground tabular-nums">
        {assessed}/{total}
      </span>
    </div>
  );
}

function DeleteConfirmDialog({
  scanId,
  scanName,
  onDelete,
}: {
  scanId: number;
  scanName: string;
  onDelete: (id: number) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 text-muted-foreground hover:text-destructive hover:bg-destructive/10 shrink-0"
          title="Delete scan"
          data-fn="delete"
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Delete Scan?</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          Are you sure you want to delete{" "}
          <span className="font-semibold text-foreground">"{scanName}"</span>?
          This action cannot be undone.
        </p>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" size="sm" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={() => {
              onDelete(scanId);
              setOpen(false);
            }}
          >
            Delete
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function VeritaScanAppPage() {
  const { user, isLoggedIn } = useAuth();
  const [, navigate] = useLocation();
  const qc = useQueryClient();
  const readOnly = useIsReadOnly('veritascan');
  const canRecord = useCanRecord();
  const lockTitle = readOnly ? (canRecord ? "Requires VeritaScan edit access" : "Resubscribe to add new records") : undefined;

  const [newScanName, setNewScanName] = useState("");
  // Begin from an earlier scan (B7): the scan, and the items ticked to carry over.
  const [startFrom, setStartFrom] = useState<number | null>(null);
  const [carryIds, setCarryIds] = useState<Set<number>>(new Set());
  const [dialogOpen, setDialogOpen] = useState(false);

  // Access check
  const hasPlanAccess = !!user?.plan && ["annual", "professional", "lab", "complete", "veritamap", "veritascan", "veritacomp", "clinic", "waived", "community", "hospital", "large_hospital", "enterprise"].includes(user.plan);

  // Multi-Lab Tier 2 Phase 3.4: route entry-surface reads/writes through
  // the active lab. Inner scan endpoints (items, excel, pdf) stay on
  // legacy URLs since they're scan-id-keyed.
  const activeLabId = useActiveLabId();
  const labRoute = useLabRoute();
  const scansUrl = activeLabId
    ? `/api/labs/${activeLabId}/veritascan/scans`
    : `/api/veritascan/scans`;
  const scanDeleteUrl = (id: number | string) =>
    activeLabId
      ? `/api/labs/${activeLabId}/veritascan/scans/${id}`
      : `/api/veritascan/scans/${id}`;

  // Fetch scans
  const {
    data: scans,
    isLoading,
    error,
  } = useQuery<ScanSummary[]>({
    queryKey: [scansUrl],
    enabled: isLoggedIn && hasPlanAccess,
  });

  // Everything assigned to me, across this lab's scans (B6). Work still to do, so answered items drop off.
  const { data: assignedToMe } = useQuery<AssignedItem[]>({
    queryKey: [`/api/labs/${activeLabId}/veritascan/assigned-to-me`],
    enabled: isLoggedIn && hasPlanAccess && !!activeLabId,
    refetchOnMount: "always",
  });
  const myItems = (assignedToMe ?? []).filter((i) => i.status !== "Compliant" && i.status !== "N/A");

  // Create scan
  const createScan = useMutation({
    mutationFn: async (name: string) => {
      const res = await fetch(`${API_BASE}${scansUrl}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify(startFrom && carryIds.size > 0 ? { name, carryFrom: { scanId: startFrom, itemIds: [...carryIds] } } : { name }),
      });
      if (!res.ok) {
        throw new Error(await responseErrorText(res, "Failed to create scan"));
      }
      return res.json() as Promise<ScanSummary>;
    },
    onSuccess: (newScan) => {
      qc.invalidateQueries({ queryKey: [scansUrl] });
      setDialogOpen(false);
      setNewScanName("");
      setStartFrom(null);
      setCarryIds(new Set());
      navigate(activeLabId
        ? `/labs/${activeLabId}/veritascan-app/${newScan.id}`
        : `/veritascan-app/${newScan.id}`);
    },
  });

  // Delete scan
  const deleteScan = useMutation({
    mutationFn: async (id: number) => {
      const res = await fetch(`${API_BASE}${scanDeleteUrl(id)}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error("Failed to delete");
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [scansUrl] });
    },
  });

  // ── Not logged in ────────────────────────────────────────────────────────
  if (!isLoggedIn) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center px-4">
        <div className="text-center max-w-sm">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-full bg-primary/10 mb-4">
            <Lock className="h-7 w-7 text-primary" />
          </div>
          <h1 className="text-2xl font-bold mb-2">Sign in to access VeritaScan®</h1>
          <p className="text-muted-foreground text-sm mb-6">
            VeritaScan® requires an account. Sign in to continue.
          </p>
          <Button asChild>
            <Link href="/login">Sign In</Link>
          </Button>
        </div>
      <ModuleHowToCard
        moduleKey="veritascan"
        moduleName="VeritaScan®"
        whatItDoes={`VeritaScan walks ${SCAN_ITEMS.length} inspection-readiness items across 10 domains aligned to TJC and CAP standards. Item-by-item status (compliant, needs attention, not applicable), evidence attachment, executive summary, full PDF export for internal-use distribution.`}
        howToUse={[
          "Pick a new scan and walk through items domain by domain.",
          "Mark each item compliant, needs attention, or not applicable; attach evidence (policies, completed forms, training records) as you go.",
          "Watch the readiness score update by domain; flagged items track to closure.",
          "Export the executive summary or full PDF before your accreditor walks in.",
          "Re-run quarterly so the readiness picture stays current."
        ]}
      />

      </div>
    );
  }

  // ── No plan access ────────────────────────────────────────────────────────
  if (!hasPlanAccess) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center px-4">
        <div className="text-center max-w-sm">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-full bg-amber-100 dark:bg-amber-950/30 mb-4">
            <ClipboardList className="h-7 w-7 text-amber-600" />
          </div>
          <h1 className="text-2xl font-bold mb-2">VeritaScan® Access Required</h1>
          <p className="text-muted-foreground text-sm mb-6">
            Your current plan doesn't include VeritaScan®. Upgrade to access the
            {SCAN_ITEMS.length}-item inspection readiness self-assessment.
          </p>
          <Button asChild>
            <Link href="/veritascan">View Plans</Link>
          </Button>
        </div>
      </div>
    );
  }

  // ── Main app ─────────────────────────────────────────────────────────────
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8">
      {/* Page header */}
      <div className="flex flex-wrap items-start justify-between gap-4 mb-8">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <h1 className="text-2xl font-bold tracking-tight">VeritaScan®</h1>
            <Badge
              variant="outline"
              className="text-xs bg-primary/5 text-primary border-primary/20"
            >
              Beta
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            Inspection Readiness Self-Assessment: {SCAN_ITEMS.length} items across 10 domains
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
        {/* Custom Questions: lab-authored scan items (parking-lot #55) */}
        <Button asChild variant="outline">
          <Link href={labRoute("/veritascan/custom-questions")}>
            <ListChecks className="h-4 w-4 mr-1.5" />
            Custom Questions
          </Link>
        </Button>
        {/* New Scan button + dialog */}
        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <DialogTrigger asChild>
            <Button className="shrink-0" disabled={readOnly} title={lockTitle}>
              <Plus className="h-4 w-4 mr-1.5" />
              New Scan
            </Button>
          </DialogTrigger>
          <DialogContent className={startFrom ? "max-w-2xl max-h-[90vh] overflow-y-auto" : "max-w-sm"}>
            <DialogHeader>
              <DialogTitle>Create New Scan</DialogTitle>
            </DialogHeader>
            <p className="text-sm text-muted-foreground">
              Give this scan a name, e.g. "Annual Mock Inspection Q1 2026" or
              "Pre-TJC Survey Mar 2026".
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const name = newScanName.trim();
                if (name) createScan.mutate(name);
              }}
              className="space-y-3 pt-1"
            >
              <Input
                autoFocus
                placeholder="Scan name…"
                value={newScanName}
                onChange={(e) => setNewScanName(e.target.value)}
                maxLength={120}
              />
              {activeLabId && (scans?.length ?? 0) > 0 && (
                <div className="space-y-1">
                  <Label className="text-xs">Start from</Label>
                  <Select
                    value={startFrom ? String(startFrom) : "blank"}
                    onValueChange={(v) => { setCarryIds(new Set()); setStartFrom(v === "blank" ? null : Number(v)); }}
                  >
                    <SelectTrigger className="h-9 text-sm" data-testid="new-scan-from"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="blank">A blank scan</SelectItem>
                      {scans!.map((s) => (
                        <SelectItem key={s.id} value={String(s.id)}>{s.name} ({labDayOf(s.updatedAt || s.createdAt)})</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              {activeLabId && startFrom && (
                <ScanCarryPicker key={startFrom} labId={activeLabId} scanId={startFrom} selected={carryIds} onChange={setCarryIds} />
              )}
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setDialogOpen(false);
                    setNewScanName("");
                    setStartFrom(null);
                    setCarryIds(new Set());
                  }}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={!newScanName.trim() || createScan.isPending || (!!startFrom && carryIds.size === 0)}
                  data-testid="new-scan-create"
                >
                  {createScan.isPending ? "Creating…" : startFrom ? `Create Scan with ${carryIds.size} carried` : "Create Scan"}
                </Button>
              </div>
              {createScan.isError && (
                <p className="text-xs text-destructive">
                  {(createScan.error as Error).message}
                </p>
              )}
            </form>
          </DialogContent>
        </Dialog>
        </div>
      </div>

      {/* Our changes to checklist items since this lab began, until marked reviewed (B32) */}
      <ScanItemChangesBanner labId={activeLabId} />

      {/* Assigned to me */}
      {myItems.length > 0 && (
        <Card className="mb-6" data-testid="scan-assigned-to-me">
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Assigned to me ({myItems.length})</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 max-h-72 overflow-y-auto">
            {myItems.map((i) => (
              <Link
                key={`${i.scan_id}-${i.item_id}`}
                href={activeLabId ? `/labs/${activeLabId}/veritascan-app/${i.scan_id}` : `/veritascan-app/${i.scan_id}`}
                className="block rounded-md px-2 py-1.5 hover:bg-muted/60 transition-colors"
                data-testid={`assigned-${i.scan_id}-${i.item_id}`}
              >
                <span className="block text-sm leading-snug">{i.question}</span>
                <span className="block text-xs text-muted-foreground">
                  {i.scan_name} · {i.carried_pending ? "Carried, not yet reviewed" : i.status}{i.due_date ? ` · due ${i.due_date}` : ""}
                </span>
              </Link>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Loading */}
      {isLoading && (
        <div className="space-y-3">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="h-28 rounded-xl bg-muted/60 animate-pulse"
            />
          ))}
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
          Failed to load scans. Please refresh and try again.
        </div>
      )}

      {/* Empty state */}
      {!isLoading && !error && scans?.length === 0 && (
        <div className="text-center py-16 rounded-xl border border-dashed border-border">
          <ClipboardList className="h-12 w-12 mx-auto text-muted-foreground/40 mb-3" />
          <p className="font-semibold mb-1">No scans yet</p>
          <p className="text-sm text-muted-foreground mb-5">
            Create your first inspection readiness scan to get started.
          </p>
          <Button onClick={() => setDialogOpen(true)} disabled={readOnly} title={lockTitle}>
            <Plus className="h-4 w-4 mr-1.5" />
            New Scan
          </Button>
        </div>
      )}

      {/* Scan list */}
      {!isLoading && !error && scans && scans.length > 0 && (
        <div className="space-y-3">
          {scans.map((scan) => {
            const assessed = scan.assessedCount ?? 0;
            const total = scan.totalItems ?? SCAN_ITEMS.length;
            const compliant = scan.compliantCount ?? 0;
            const na = scan.naCount ?? 0;
            const gap =
              (scan.needsAttentionCount ?? 0) +
              (scan.immediateActionCount ?? 0);
            const denominator = total - na;
            const compliancePct =
              assessed > 0 && denominator > 0
                ? (compliant / denominator) * 100
                : null;

            const date = new Date(scan.updatedAt || scan.createdAt);
            const dateStr = date.toLocaleDateString("en-US", {
              month: "short",
              day: "numeric",
              year: "numeric",
            });

            return (
              <Card
                key={scan.id}
                className="group hover:border-primary/30 transition-colors"
              >
                <CardContent className="p-4">
                  <div className="flex items-start gap-3">
                    {/* Main info */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-2 flex-wrap">
                        <span className="font-semibold text-sm leading-tight truncate">
                          {scan.name}
                        </span>
                        {scan.isTeaching && (
                          <span className="inline-flex items-center gap-1 text-[10px] text-indigo-700 dark:text-indigo-300 bg-indigo-500/10 border border-indigo-500/30 rounded-full px-2 py-0.5 shrink-0">
                            <GraduationCap className="h-3 w-3" />
                            Teaching
                          </span>
                        )}
                        <span className="text-xs text-muted-foreground shrink-0">
                          {dateStr}
                        </span>
                      </div>

                      {/* Progress row */}
                      <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 mb-2">
                        <div>
                          <p className="text-xs text-muted-foreground mb-0.5">
                            Progress
                          </p>
                          <ProgressBar assessed={assessed} total={total} />
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground mb-0.5">
                            Compliance
                          </p>
                          <ComplianceMeter pct={compliancePct} />
                        </div>
                      </div>

                      {/* Badges */}
                      <div className="flex items-center gap-2 flex-wrap">
                        {gap > 0 ? (
                          <span className="inline-flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-full px-2 py-0.5">
                            <AlertTriangle className="h-3 w-3" />
                            {gap} gap{gap !== 1 ? "s" : ""}
                          </span>
                        ) : assessed > 0 ? (
                          <span className="inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-full px-2 py-0.5">
                            <CheckCircle2 className="h-3 w-3" />
                            No gaps found
                          </span>
                        ) : null}
                        {(scan.immediateActionCount ?? 0) > 0 && (
                          <span className="inline-flex items-center gap-1 text-xs text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 rounded-full px-2 py-0.5">
                            <AlertOctagon className="h-3 w-3" />
                            {scan.immediateActionCount} immediate
                          </span>
                        )}
                        {assessed === 0 && (
                          <span className="text-xs text-muted-foreground">
                            Not started
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex items-center gap-1 shrink-0">
                      {!readOnly && <DeleteConfirmDialog
                        scanId={scan.id}
                        scanName={scan.name}
                        onDelete={(id) => deleteScan.mutate(id)}
                      />}
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => navigate(activeLabId
                          ? `/labs/${activeLabId}/veritascan-app/${scan.id}`
                          : `/veritascan-app/${scan.id}`)}
                        className="gap-1"
                      >
                        Open
                        <ChevronRight className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
