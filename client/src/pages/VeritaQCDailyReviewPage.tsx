import { useState, useEffect } from "react";
import { Link } from "wouter";
import { useAuth } from "@/components/AuthContext";
import { useIsReadOnly } from "@/components/SubscriptionBanner";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useLabRoute } from "@/hooks/useLabRoute";
import { saveAs } from "file-saver";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { SignaturePrompt, useSignatureCredential } from "@/components/SignaturePrompt";
import { RunOrigin, type ApiOrigin } from "@/components/qcimport/importShared";
import {
  AlertTriangle, CheckCircle2, Lock, ClipboardList, ChevronRight, FileDown, RefreshCw,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { labDayOfStamp, labDayOf, labDaysFromToday } from "@/lib/labDate";

interface ViolationRow {
  id: number;
  rule_code: string;
  severity: "warning" | "rejection";
  detail: string | null;
  evaluated_at: string;
}
interface CARow {
  id: number;
  action_taken: string;
  status: string;
  taken_at: string;
  nce_reference: string | null;
  resolution_notes?: string | null;
  resolved_by_name?: string | null;
  resolved_at?: string | null;
}
interface RecentResult {
  id: number;
  control_lot_id: number;
  analyte: string;
  lot_number: string;
  level: string;
  instrument: string | null;
  map_instrument_id?: number | null;
  result_value: number;
  result_date: string;
  run_time: string | null;
  accepted_for_reporting: number;
  operator_name?: string | null;
  imported?: { id: number; file_name: string; imported_by_name: string; imported_at: string } | null;
  import_row?: number | null;
  import_column?: string | null;
  import_operator?: string | null;
  // B27: a run received through the API (server/apiQcResults.ts), with the key's name; RunOrigin shows it.
  api?: ApiOrigin | null;
  added_after_review?: string | null;
  // A voided run is listed, marked, and counted nowhere (BUG-198).
  voided_at?: string | null;
  void_reason?: string | null;
  violations: ViolationRow[];
  corrective_actions: CARow[];
}

type StatusFilter = "any" | "with_violation" | "missing_ca";
type DateFilter = "month" | "7d" | "30d" | "all";

function dateNDaysAgoIso(n: number): string {
  return labDaysFromToday(-n);
}

// Bound the results list to a single calendar month, for the "Selected month"
// date-range mode (the default). The Month/Year the director is attesting to
// scope that view; the 7d/30d/all modes use a rolling window instead.
function monthBounds(year: number, month: number): { since: string; until: string } {
  const mm = String(month).padStart(2, "0");
  const lastDay = new Date(year, month, 0).getDate();
  return {
    since: `${year}-${mm}-01`,
    until: `${year}-${mm}-${String(lastDay).padStart(2, "0")}`,
  };
}

const MONTH_NAMES = ["", "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function severityColor(severity: string): string {
  return severity === "rejection"
    ? "bg-red-500/10 text-red-700 border-red-500/20"
    : "bg-amber-500/10 text-amber-700 border-amber-500/20";
}

// Group results by control_lot_id so each analyte/lot is rendered as a
// section header followed by its rows. Preserves the newest-first order
// from the server (groups appear in order of their most-recent result).
function groupByLot(rows: RecentResult[]): Array<{ key: string; analyte: string; lot_number: string; level: string; rows: RecentResult[] }> {
  const seen: Record<number, { key: string; analyte: string; lot_number: string; level: string; rows: RecentResult[] }> = {};
  const order: number[] = [];
  for (const r of rows) {
    if (!seen[r.control_lot_id]) {
      seen[r.control_lot_id] = { key: String(r.control_lot_id), analyte: r.analyte, lot_number: r.lot_number, level: r.level, rows: [] };
      order.push(r.control_lot_id);
    }
    seen[r.control_lot_id].rows.push(r);
  }
  return order.map(id => seen[id]);
}

interface LotRow {
  id: number;
  analyte: string;
  level: string;
  lot_number: string;
}
interface PeriodReview {
  id: number;
  period_year: number;
  period_month: number;
  reviewed_at: string;
  attestation_acknowledged: number;
  review_notes: string | null;
}

export default function VeritaQCDailyReviewPage() {
  // #84 Phase 3: filing the monthly attestation and the co-sign policy are
  // reviewer/admin actions; a view-only login (e.g. a Staff login) reads.
  const isReadOnly = useIsReadOnly("veritaqc");
  const { user, isLoggedIn } = useAuth();
  const activeLabId = useActiveLabId();
  const { toast } = useToast();

  const hasPlanAccess = !!user && [
    "annual", "professional", "lab", "complete",
    "veritamap", "veritascan", "veritacomp",
    "clinic", "waived", "community", "hospital", "large_hospital", "enterprise",
  ].includes(user.plan);

  const [statusFilter, setStatusFilter] = useState<StatusFilter>("any");
  const [dateFilter, setDateFilter] = useState<DateFilter>("month");
  const [results, setResults] = useState<RecentResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [escalatingCaId, setEscalatingCaId] = useState<number | null>(null);

  // Audit #11: file a corrective action directly from the daily review for a
  // rejection flagged 'missing', instead of the review being a read-only
  // dead-end. Bound to the offending qc_result_id + its rejection violation.
  const [caTarget, setCaTarget] = useState<{ resultId: number; violationId: number | null; label: string } | null>(null);
  const [caText, setCaText] = useState("");
  const [filingCa, setFilingCa] = useState(false);
  const labRoute = useLabRoute();

  // 2026-10-08: close out a filed corrective action with its resolution (what
  // fixed it, how that was confirmed). Needs VeritaQC edit access; the server
  // refuses otherwise. Recorded once.
  const [closeTarget, setCloseTarget] = useState<{ ca: CARow; label: string } | null>(null);
  const [closeText, setCloseText] = useState("");
  const [closingCa, setClosingCa] = useState(false);
  async function submitClose() {
    if (!activeLabId || !closeTarget || !closeText.trim()) return;
    setClosingCa(true);
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/qc/corrective-actions/${closeTarget.ca.id}/resolve`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ resolution_notes: closeText.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast({ title: "Could not close out the corrective action", description: data.error || "Try again.", variant: "destructive" });
        return;
      }
      toast({ title: "Corrective action closed out" });
      setCloseTarget(null);
      setCloseText("");
      await load();
    } catch {
      toast({ title: "Could not close out the corrective action", description: "Network error.", variant: "destructive" });
    } finally {
      setClosingCa(false);
    }
  }

  async function submitCa() {
    if (!activeLabId || !caTarget || !caText.trim()) return;
    setFilingCa(true);
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/qc/corrective-actions`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          qc_result_id: caTarget.resultId,
          qc_rule_violation_id: caTarget.violationId,
          action_taken: caText.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast({ title: "Could not file corrective action", description: data.error || "Try again.", variant: "destructive" });
        return;
      }
      toast({ title: "Corrective action filed" });
      setCaTarget(null);
      setCaText("");
      await load();
    } catch {
      toast({ title: "Could not file corrective action", description: "Network error.", variant: "destructive" });
    } finally {
      setFilingCa(false);
    }
  }

  // Wave A7: escalate a filed corrective action into a VeritaResponse finding
  // stub. The QC corrective action documents the in-the-moment fix; the
  // finding is the formal CAPA record (root cause, corrective + preventive
  // action, monitoring plan) a surveyor expects for a recurring rejection.
  async function escalateToResponse(ca: CARow) {
    if (!activeLabId || escalatingCaId) return;
    setEscalatingCaId(ca.id);
    try {
      const res = await fetch(
        `${API_BASE}/api/labs/${activeLabId}/qc/corrective-actions/${ca.id}/escalate-to-response`,
        { method: "POST", headers: { ...authHeaders(), "Content-Type": "application/json" } },
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        toast({ title: "Opened in VeritaResponse", description: `Finding #${data.finding_id} created, citing 42 CFR 493.1282. Document root cause and CAPA to close.` });
        await load();
      } else if (res.status === 409 && data.finding_id) {
        toast({ title: "Already in VeritaResponse", description: `This action is linked to finding #${data.finding_id}.` });
        await load();
      } else {
        toast({ title: "Could not escalate", description: data.error || "Try again.", variant: "destructive" });
      }
    } catch (err) {
      toast({ title: "Could not escalate", description: "Network error.", variant: "destructive" });
    } finally {
      setEscalatingCaId(null);
    }
  }

  // Monthly review state
  const [lots, setLots] = useState<LotRow[]>([]);
  const [reviewLotId, setReviewLotId] = useState<number | null>(null);
  const [reviewYear, setReviewYear] = useState<number>(new Date().getFullYear());
  const [reviewMonth, setReviewMonth] = useState<number>(new Date().getMonth() + 1);
  const [pastReviews, setPastReviews] = useState<PeriodReview[]>([]);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [downloadingAllPdf, setDownloadingAllPdf] = useState(false);
  const [mdCosignRequired, setMdCosignRequired] = useState(false);
  // BUG-077: how this user may co-sign (server rule): medical director, delegated designee, owner override, or not.
  const [cosignAs, setCosignAs] = useState<null | "medical_director" | "designee" | "owner_override">(null);
  const [cosigning, setCosigning] = useState(false);
  // BUG-205: the co-sign is signed like the VeritaMaintain monthly review: the typed name and the password, or the hospital
  // sign-in asked for again (components/SignaturePrompt.tsx, server/eSignature.ts).
  const [cosignOpen, setCosignOpen] = useState(false);
  const [cosignTyped, setCosignTyped] = useState("");
  const cosignCred = useSignatureCredential("qc_md_cosign");
  const cosignLabel = cosignAs === "designee" ? "Co-sign as designee" : cosignAs === "owner_override" ? "Co-sign (owner override)" : "Co-sign as Medical Director";
  const cosignCapacity = cosignAs === "designee" ? "a designee of the medical director" : cosignAs === "owner_override" ? "the account owner (owner override)" : "the medical director";
  const [filing, setFiling] = useState(false);
  const [reviewNotes, setReviewNotes] = useState("");

  async function load() {
    if (!activeLabId) return;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set("status", statusFilter);
      params.set("limit", "500");
      if (dateFilter === "month") {
        const { since, until } = monthBounds(reviewYear, reviewMonth);
        params.set("since", since);
        params.set("until", until);
      } else if (dateFilter === "7d") {
        params.set("since", dateNDaysAgoIso(7));
      } else if (dateFilter === "30d") {
        params.set("since", dateNDaysAgoIso(30));
      }
      const res = await fetch(
        `${API_BASE}/api/labs/${activeLabId}/qc/recent?${params.toString()}`,
        { headers: authHeaders() },
      );
      if (!res.ok) throw new Error(`Failed to load QC (${res.status})`);
      const data = await res.json();
      setResults(data.results || []);
      setLoadError(false);
    } catch (err) {
      // Audit #2: a failed load must NOT render the green "all clear" empty
      // state (which would tell a director QC is in control when it never
      // loaded). Flag the error so the list shows a distinct error card.
      console.error("Failed to load recent QC:", err);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }

  async function loadLots() {
    if (!activeLabId) return;
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/qc/lots`, { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        setLots(data.lots || []);
        if (data.lots && data.lots.length > 0 && reviewLotId === null) {
          setReviewLotId(data.lots[0].id);
        }
      }
    } catch (err) {
      console.error("Failed to load lots:", err);
    }
  }

  async function loadPastReviews(lotId: number) {
    if (!activeLabId) return;
    try {
      const res = await fetch(
        `${API_BASE}/api/labs/${activeLabId}/qc/period-reviews?control_lot_id=${lotId}`,
        { headers: authHeaders() },
      );
      if (res.ok) {
        const data = await res.json();
        setPastReviews(data.reviews || []);
        setMdCosignRequired(!!data.mdCosignRequired);
        setCosignAs(data.cosignAs ?? (data.isMedicalDirector ? "medical_director" : null));
      }
    } catch (err) {
      console.error("Failed to load past reviews:", err);
    }
  }

  async function handleDownloadPdf() {
    if (!activeLabId || !reviewLotId) return;
    setDownloadingPdf(true);
    try {
      const url = `${API_BASE}/api/labs/${activeLabId}/qc/period-reviews/pdf?control_lot_id=${reviewLotId}&year=${reviewYear}&month=${reviewMonth}`;
      const res = await fetch(url, { headers: authHeaders() });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: err.error || "PDF generation failed", variant: "destructive" });
        return;
      }
      const blob = await res.blob();
      const lot = lots.find(l => l.id === reviewLotId);
      const fname = `VeritaQC_Monthly_Review_${lot?.analyte || "lot"}_${lot?.lot_number || reviewLotId}_${reviewYear}-${String(reviewMonth).padStart(2, "0")}.pdf`;
      saveAs(blob, fname);
      toast({ title: "PDF downloaded", description: "Review the artifact, then file the attestation below." });
    } catch (err: any) {
      toast({ title: err.message || "Download failed", variant: "destructive" });
    } finally {
      setDownloadingPdf(false);
    }
  }

  // Download one combined PDF covering every active lot with results this period.
  async function handleDownloadAllPdf() {
    if (!activeLabId) return;
    setDownloadingAllPdf(true);
    try {
      const url = `${API_BASE}/api/labs/${activeLabId}/qc/period-reviews/pdf-all?year=${reviewYear}&month=${reviewMonth}`;
      const res = await fetch(url, { headers: authHeaders() });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: err.error || "Combined PDF generation failed", variant: "destructive" });
        return;
      }
      const blob = await res.blob();
      saveAs(blob, `VeritaQC_Monthly_Review_ALL_LOTS_${reviewYear}-${String(reviewMonth).padStart(2, "0")}.pdf`);
      toast({ title: "All-lots PDF downloaded", description: "One combined document for every lot with QC this period." });
    } catch (err: any) {
      toast({ title: err.message || "Download failed", variant: "destructive" });
    } finally {
      setDownloadingAllPdf(false);
    }
  }

  // Owner/admin toggle: require a Medical Director co-signature on monthly reviews.
  async function handleToggleCosign(required: boolean) {
    if (!activeLabId) return;
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/qc/md-cosign-setting`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ required }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: err.error || "Could not update the setting", variant: "destructive" });
        return;
      }
      setMdCosignRequired(required);
      toast({ title: required ? "Medical Director co-signature now required" : "Medical Director co-signature not required" });
    } catch (err: any) {
      toast({ title: err.message || "Update failed", variant: "destructive" });
    }
  }

  // The designated Medical Director co-signs the filed attestation for this period.
  async function handleCosign() {
    if (!activeLabId || !reviewLotId) return;
    if (cosignTyped.trim().length < 2) { toast({ title: "Type your full name to sign", variant: "destructive" }); return; }
    if (!cosignCred.ready) {
      toast({ title: cosignCred.passwordAllowed ? "Enter your password to sign" : `Sign in with ${cosignCred.hospital?.name ?? "your hospital"} to sign`, variant: "destructive" });
      return;
    }
    setCosigning(true);
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/qc/period-reviews/md-cosign`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ control_lot_id: reviewLotId, period_year: reviewYear, period_month: reviewMonth, typed_name: cosignTyped.trim(), ...cosignCred.body("snake") }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: err.error || "Co-signature failed", variant: "destructive" });
        return;
      }
      const done = await res.json().catch(() => ({}));
      toast({ title: done.signed_as === "designee" ? "Co-signed as designee" : done.signed_as === "owner_override" ? "Co-signed (owner override)" : "Co-signed as Medical Director" });
      setCosignOpen(false); setCosignTyped(""); cosignCred.reset();
      await loadPastReviews(reviewLotId);
    } catch (err: any) {
      toast({ title: err.message || "Co-signature failed", variant: "destructive" });
    } finally {
      setCosigning(false);
    }
  }

  async function handleFileAttestation() {
    if (!activeLabId || !reviewLotId) return;
    setFiling(true);
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/qc/period-reviews`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          control_lot_id: reviewLotId,
          period_year: reviewYear,
          period_month: reviewMonth,
          attestation_acknowledged: true,
          review_notes: reviewNotes || null,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: err.error || "Filing failed", variant: "destructive" });
        return;
      }
      toast({ title: "Attestation filed" });
      setReviewNotes("");
      await loadPastReviews(reviewLotId);
    } catch (err: any) {
      toast({ title: err.message || "Filing failed", variant: "destructive" });
    } finally {
      setFiling(false);
    }
  }

  useEffect(() => {
    if (isLoggedIn && hasPlanAccess && activeLabId) {
      load();
      loadLots();
    }
  }, [isLoggedIn, hasPlanAccess, activeLabId, statusFilter, dateFilter, reviewYear, reviewMonth]);

  useEffect(() => {
    if (reviewLotId) loadPastReviews(reviewLotId);
  }, [reviewLotId, activeLabId]);

  if (!isLoggedIn) {
    return (
      <div className="container max-w-2xl mx-auto py-12 px-4">
        <Card>
          <CardContent className="py-10 text-center">
            <Lock className="mx-auto h-10 w-10 text-muted-foreground mb-3" />
            <h2 className="text-lg font-semibold mb-1">Sign in to review QC</h2>
            <Button asChild><Link href="/login">Sign in</Link></Button>
          </CardContent>
        </Card>
      </div>
    );
  }
  if (!hasPlanAccess) {
    return (
      <div className="container max-w-2xl mx-auto py-12 px-4">
        <Card>
          <CardContent className="py-10 text-center">
            <Lock className="mx-auto h-10 w-10 text-muted-foreground mb-3" />
            <h2 className="text-lg font-semibold mb-1">VeritaQC&#8482; requires a subscription</h2>
            <Button asChild><Link href="/pricing">See plans</Link></Button>
          </CardContent>
        </Card>
      </div>
    );
  }
  if (!activeLabId) {
    return (
      <div className="container max-w-2xl mx-auto py-12 px-4">
        <Card>
          <CardContent className="py-10 text-center">
            <p className="text-sm text-muted-foreground">Select a lab to review QC.</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const groups = groupByLot(results);
  const entryHref = `/labs/${activeLabId}/veritaqc-app`;

  // Summary counters surface the "what should I look at first" answer.
  const counted = results.filter(r => !r.voided_at);
  const totalRejections = counted.reduce(
    (n, r) => n + r.violations.filter(v => v.severity === "rejection").length, 0);
  const missingCA = counted.filter(r =>
    r.violations.some(v => v.severity === "rejection") && r.corrective_actions.length === 0
  ).length;

  return (
    <div className="container max-w-5xl mx-auto py-8 px-4">
      <div className="mb-6 flex items-center gap-2">
        <ClipboardList className="h-6 w-6 text-primary" />
        <h1 className="text-2xl font-bold">VeritaQC&#8482; Review &amp; Sign-off</h1>
        <Badge variant="outline" className="ml-2 text-xs">Phase 1 preview</Badge>
        <div className="ml-auto">
          <Button asChild variant="outline" size="sm">
            <Link href={entryHref}>Entry page</Link>
          </Button>
        </div>
      </div>

      <Card className="mb-4">
        <CardContent className="py-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <div className="text-xs text-muted-foreground mb-1">Date range</div>
              <Select value={dateFilter} onValueChange={(v) => setDateFilter(v as DateFilter)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="month">Selected month</SelectItem>
                  <SelectItem value="7d">Last 7 days</SelectItem>
                  <SelectItem value="30d">Last 30 days</SelectItem>
                  <SelectItem value="all">All time</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <div className="text-xs text-muted-foreground mb-1">Month</div>
              <Select value={String(reviewMonth)} onValueChange={(v) => setReviewMonth(Number(v))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {MONTH_NAMES.slice(1).map((name, i) => (
                    <SelectItem key={i + 1} value={String(i + 1)}>{name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <div className="text-xs text-muted-foreground mb-1">Year</div>
              <Select value={String(reviewYear)} onValueChange={(v) => setReviewYear(Number(v))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {[0, 1, 2].map(off => {
                    const y = new Date().getFullYear() - off;
                    return <SelectItem key={y} value={String(y)}>{y}</SelectItem>;
                  })}
                </SelectContent>
              </Select>
            </div>
            <div>
              <div className="text-xs text-muted-foreground mb-1">Status</div>
              <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as StatusFilter)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="any">All results</SelectItem>
                  <SelectItem value="with_violation">With any rule fired</SelectItem>
                  <SelectItem value="missing_ca">Missing corrective action</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {dateFilter !== "month" && (
            <p className="text-xs text-muted-foreground mt-2">
              Showing a rolling window. Month and Year still set the period for the monthly PDF and attestation below. Pick Selected month to scope this list to {MONTH_NAMES[reviewMonth]} {reviewYear}.
            </p>
          )}
          <div className="grid grid-cols-2 gap-2 sm:gap-3 text-center mt-3">
            <div className="rounded-md border border-border bg-muted/50 px-3 py-2">
              <div className="text-xl font-bold tabular-nums">{totalRejections}</div>
              <div className="text-xs text-muted-foreground">Rejection-rule fires in window</div>
            </div>
            <div className={`rounded-md border px-3 py-2 ${missingCA > 0 ? "border-red-500/30 bg-red-500/5" : "border-border bg-muted/50"}`}>
              <div className={`text-xl font-bold tabular-nums ${missingCA > 0 ? "text-red-700" : ""}`}>{missingCA}</div>
              <div className="text-xs text-muted-foreground">Missing corrective action</div>
            </div>
          </div>
        </CardContent>
      </Card>

      {loading ? (
        <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">Loading...</CardContent></Card>
      ) : loadError ? (
        <Card>
          <CardContent className="py-8 text-center">
            <AlertTriangle className="mx-auto h-10 w-10 text-destructive mb-2" />
            <p className="font-semibold text-foreground mb-1">Couldn't load QC results</p>
            <p className="text-sm text-muted-foreground mb-3 max-w-md mx-auto">
              Something went wrong loading this lab's QC. This does not mean QC is in control. Check your connection and try again.
            </p>
            <Button size="sm" variant="outline" onClick={load}>
              <RefreshCw className="h-3.5 w-3.5 mr-1.5" />Retry
            </Button>
          </CardContent>
        </Card>
      ) : groups.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center">
            <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-600 mb-2" />
            <p className="text-sm text-muted-foreground">
              {dateFilter === "month"
                ? `No QC results for ${MONTH_NAMES[reviewMonth]} ${reviewYear}. Try a different month or status.`
                : "No results match these filters. Try widening the date range or status."}
            </p>
          </CardContent>
        </Card>
      ) : (
        groups.map(g => (
          <Card key={g.key} className="mb-3">
            <CardHeader className="py-3">
              <CardTitle className="text-base flex items-center gap-2">
                {g.analyte}
                <Badge variant="outline" className="text-xs">Lot {g.lot_number}</Badge>
                <Badge variant="outline" className="text-xs">{g.level}</Badge>
                <span className="ml-auto text-xs font-normal text-muted-foreground">
                  {(() => { const n = g.rows.filter(r => !r.voided_at).length, v = g.rows.length - n; return `${n} run${n === 1 ? "" : "s"}${v ? `, ${v} voided` : ""}`; })()}
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              <div className="overflow-auto max-h-[70vh]">
                <table className="w-full text-sm">
                  <thead className="[&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-muted text-left text-xs text-muted-foreground border-b">
                    <tr>
                      <th className="py-2 pr-2">Date</th>
                      <th className="py-2 pr-2">Value</th>
                      <th className="py-2 pr-2">Instrument</th>
                      <th className="py-2 pr-2">Rules</th>
                      <th className="py-2 pr-2">CA</th>
                      <th className="py-2 pr-2">Accepted</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.rows.map(r => {
                      const hasRej = r.violations.some(v => v.severity === "rejection");
                      const needsCA = hasRej && r.corrective_actions.length === 0 && !r.voided_at;
                      return (
                        <tr key={r.id} className={`border-b last:border-b-0 ${needsCA ? "bg-red-500/5" : ""} ${r.voided_at ? "opacity-70" : ""}`}>
                          <td className="py-2 pr-2">
                            {r.result_date}
                            {r.operator_name && <div className="text-[11px] text-muted-foreground">by {r.operator_name}</div>}
                            <div className="max-w-[16rem]"><RunOrigin run={r} /></div>
                            {r.voided_at && <div className="max-w-[16rem] text-[11px] font-medium" data-testid={`review-voided-${r.id}`}>Voided{r.void_reason ? `: ${r.void_reason}` : ""}</div>}
                          </td>
                          <td className={`py-2 pr-2 font-mono ${r.voided_at ? "line-through" : ""}`}>{r.result_value}</td>
                          <td className="py-2 pr-2 text-muted-foreground">
                            {r.map_instrument_id ? (
                              <Link href={labRoute(`/instruments/${r.map_instrument_id}/trail`)} className="text-teal-700 hover:underline" title="Open this analyzer's QC trail">
                                {r.instrument || "Analyzer"}
                              </Link>
                            ) : (r.instrument || "-")}
                          </td>
                          <td className="py-2 pr-2">
                            {r.violations.length === 0 ? (
                              <span className="text-xs text-muted-foreground">none</span>
                            ) : (
                              <div className="flex flex-wrap gap-1">
                                {r.violations.map(v => (
                                  <Badge key={v.id} variant="outline" className={severityColor(v.severity)} title={v.detail || ""}>
                                    {v.rule_code}
                                  </Badge>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="py-2 pr-2 text-xs">
                            {r.corrective_actions.length > 0 ? (
                              (() => {
                                const linked = r.corrective_actions.find(c => c.nce_reference && /^VeritaResponse#\d+$/.test(c.nce_reference));
                                const escalatable = r.corrective_actions.find(c => !c.nce_reference);
                                return (
                                  <div className="flex flex-col items-start gap-1">
                                    <span className="text-muted-foreground">
                                      {r.corrective_actions.length} action{r.corrective_actions.length === 1 ? "" : "s"}
                                    </span>
                                    {r.corrective_actions.map(c => c.resolved_at ? (
                                      <span key={`res-${c.id}`} className="inline-flex items-center gap-1 text-emerald-700" title={c.resolution_notes || ""} data-testid={`ca-closed-${c.id}`}>
                                        <CheckCircle2 className="h-3 w-3" /> Closed {labDayOf(c.resolved_at)}{c.resolved_by_name ? ` by ${c.resolved_by_name}` : ""}
                                      </span>
                                    ) : !isReadOnly ? (
                                      <Button
                                        key={`close-${c.id}`}
                                        variant="ghost"
                                        size="sm"
                                        className="h-6 px-2 text-xs text-teal-700 hover:text-teal-800"
                                        onClick={() => { setCloseText(""); setCloseTarget({ ca: c, label: `${r.result_date}, value ${r.result_value}` }); }}
                                        title="Record what fixed it and how that was confirmed"
                                        data-testid={`ca-close-${c.id}`}
                                      >
                                        Close out
                                      </Button>
                                    ) : (
                                      <span key={`open-${c.id}`} className="text-amber-700">Open</span>
                                    ))}
                                    {linked ? (
                                      <Link href={`/veritaresponse/${linked.nce_reference!.split("#")[1]}`} className="inline-flex items-center gap-1 text-emerald-700 hover:underline" title="Open in VeritaResponse">
                                        <ClipboardList className="h-3 w-3" /> VeritaResponse #{linked.nce_reference!.split("#")[1]}
                                      </Link>
                                    ) : escalatable && hasPlanAccess && !r.voided_at ? (
                                      <Button
                                        variant="ghost"
                                        size="sm"
                                        className="h-6 px-2 text-xs text-amber-700 hover:text-amber-800"
                                        disabled={escalatingCaId === escalatable.id}
                                        onClick={() => escalateToResponse(escalatable)}
                                        title="Open a formal CAPA record in VeritaResponse, citing 42 CFR 493.1282"
                                      >
                                        {escalatingCaId === escalatable.id ? "Opening..." : "Escalate to VeritaResponse"}
                                      </Button>
                                    ) : null}
                                  </div>
                                );
                              })()
                            ) : needsCA ? (
                              <div className="flex flex-col items-start gap-1">
                                <span className="inline-flex items-center gap-1 text-red-700 font-medium">
                                  <AlertTriangle className="h-3 w-3" /> missing
                                </span>
                                {hasPlanAccess && (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-6 px-2 text-xs text-teal-700 hover:text-teal-800"
                                    onClick={() => {
                                      const rej = r.violations.find(v => v.severity === "rejection");
                                      setCaText("");
                                      setCaTarget({ resultId: r.id, violationId: rej?.id ?? null, label: `${r.result_date}, value ${r.result_value}` });
                                    }}
                                  >
                                    File corrective action
                                  </Button>
                                )}
                              </div>
                            ) : (
                              <span className="text-muted-foreground">-</span>
                            )}
                          </td>
                          <td className="py-2 pr-2">
                            {r.voided_at ? (
                              <span className="text-xs">voided</span>
                            ) : r.accepted_for_reporting === 1 ? (
                              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                            ) : (
                              <span className="text-xs text-amber-700">excluded</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="mt-2 flex justify-end">
                <Button asChild variant="ghost" size="sm" className="text-xs">
                  <Link href={entryHref}>
                    Open lot in entry page <ChevronRight className="h-3 w-3 ml-1" />
                  </Link>
                </Button>
              </div>
            </CardContent>
          </Card>
        ))
      )}

      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="text-base">Monthly Review &amp; Attestation</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-xs text-muted-foreground mb-3">
            Generate a per-lot monthly review PDF (CLSI C24-style: results, violations, corrective actions, Levey-Jennings chart, attestation block). Review the PDF, then file the attestation below.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
            <div>
              <div className="text-xs text-muted-foreground mb-1">Control lot</div>
              <Select value={reviewLotId ? String(reviewLotId) : ""} onValueChange={(v) => setReviewLotId(Number(v))}>
                <SelectTrigger><SelectValue placeholder="Pick a lot..." /></SelectTrigger>
                <SelectContent>
                  {lots.map(l => (
                    <SelectItem key={l.id} value={String(l.id)}>
                      {l.analyte} &middot; Lot {l.lot_number} ({l.level})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <div className="text-xs text-muted-foreground mb-1">Review period</div>
              <div className="text-sm rounded border border-input bg-muted/40 px-3 py-2">
                {MONTH_NAMES[reviewMonth]} {reviewYear}
                <span className="text-xs text-muted-foreground"> &middot; set with the Month and Year selectors at the top</span>
              </div>
            </div>
          </div>
          <div className="mb-3">
            <textarea
              value={reviewNotes}
              onChange={(e) => setReviewNotes(e.target.value)}
              placeholder="Optional review notes (e.g. summary of the month's QC, outstanding items escalated to director)"
              rows={2}
              className="w-full text-sm rounded border border-input bg-background px-3 py-2"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={handleDownloadPdf} disabled={!reviewLotId || downloadingPdf} variant="outline" data-fn="export">
              <FileDown className="h-4 w-4 mr-1" />
              {downloadingPdf ? "Generating..." : "Download monthly PDF"}
            </Button>
            <Button onClick={handleDownloadAllPdf} disabled={downloadingAllPdf} variant="outline" title="One combined PDF for every active lot with results this period" data-fn="export">
              <FileDown className="h-4 w-4 mr-1" />
              {downloadingAllPdf ? "Generating..." : "Download all lots"}
            </Button>
            <ConfirmDialog
              title="File monthly attestation?"
              message={`Confirm you have reviewed the monthly QC PDF for this lot and period and documented corrective actions for every out-of-control run.${missingCA > 0 ? ` Note: ${missingCA} rejection(s) in the current view still have no corrective action.` : ""}`}
              confirmLabel="File attestation"
              onConfirm={handleFileAttestation}
            >
              <Button disabled={!reviewLotId || filing || isReadOnly} title={isReadOnly ? "Only a reviewer with VeritaQC edit access files the monthly attestation" : undefined}>
                {filing ? "Filing..." : "File attestation"}
              </Button>
            </ConfirmDialog>
          </div>

          {!isReadOnly && <label className="flex items-start gap-2 text-xs text-muted-foreground mt-3 cursor-pointer">
            <input type="checkbox" checked={mdCosignRequired} onChange={(e) => handleToggleCosign(e.target.checked)} className="mt-0.5" />
            <span>Require a Medical Director co-signature after the reviewer files (two-signature review). Owner or admin sets this; it applies to every lot in this lab.</span>
          </label>}

          {mdCosignRequired && (() => {
            const cur = pastReviews.find((r: any) => r.period_year === reviewYear && r.period_month === reviewMonth) as any;
            if (!cur || cur.attestation_acknowledged !== 1) {
              return <div className="text-xs text-muted-foreground mt-2">After the reviewer files the attestation, the Medical Director or a delegated designee co-signs.</div>;
            }
            if (cur.md_signed_at) {
              return <div className="text-xs text-emerald-700 mt-2">Medical Director co-signed by {cur.md_signed_name || "the director"} on {labDayOfStamp(cur.md_signed_at)}.</div>;
            }
            return (
              <div className="flex flex-wrap items-center gap-2 mt-2">
                <span className="text-xs text-amber-700">Awaiting Medical Director co-signature.</span>
                {cosignAs && (
                  <Button size="sm" variant="outline" onClick={() => setCosignOpen(true)} disabled={cosigning} data-testid="qc-cosign-button">
                    {cosignLabel}
                  </Button>
                )}
              </div>
            );
          })()}

          {pastReviews.length > 0 && (
            <div className="mt-4">
              <div className="text-xs text-muted-foreground mb-1">Past attestations on this lot</div>
              <div className="overflow-auto max-h-[70vh]">
                <table className="w-full text-xs">
                  <thead className="[&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-muted text-left text-muted-foreground border-b">
                    <tr>
                      <th className="py-1.5 pr-2">Period</th>
                      <th className="py-1.5 pr-2">Filed</th>
                      <th className="py-1.5 pr-2">Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pastReviews.map(p => (
                      <tr key={p.id} className="border-b last:border-b-0">
                        <td className="py-1.5 pr-2">
                          {["","Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][p.period_month]} {p.period_year}
                        </td>
                        <td className="py-1.5 pr-2 text-muted-foreground">{labDayOfStamp(p.reviewed_at)}</td>
                        <td className="py-1.5 pr-2 text-muted-foreground">{p.review_notes || "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* BUG-205: the co-sign dialog, the VeritaMaintain monthly review's signing dialog with the same fields and words. */}
      <Dialog open={cosignOpen} onOpenChange={(o) => { if (!cosigning) setCosignOpen(o); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Co-sign the {MONTH_NAMES[reviewMonth]} {reviewYear} review</DialogTitle>
            <DialogDescription>
              You are signing as {cosignCapacity}, for {(() => { const l = lots.find((x) => x.id === reviewLotId); return l ? `${l.analyte} ${l.level}, lot ${l.lot_number}` : "this lot"; })()}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 min-w-0">
            <SignaturePrompt
              cred={cosignCred}
              typedName={cosignTyped}
              onTypedName={setCosignTyped}
              required
              labelClassName=""
              labels={{ name: "Type your full name to sign", password: "Password" }}
              ids={{ name: "qc-cosign-name", password: "qc-cosign-password" }}
              testIds={{ name: "qc-cosign-name", password: "qc-cosign-password", hospital: "qc-cosign-sign-with-hospital" }}
            />
          </div>
          <div className="flex flex-wrap justify-end gap-2 mt-2">
            <Button variant="outline" onClick={() => setCosignOpen(false)} disabled={cosigning}>Cancel</Button>
            <Button onClick={handleCosign} disabled={cosigning} data-testid="qc-cosign-sign">{cosigning ? "Signing..." : cosignLabel}</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 2026-10-08: close out a corrective action with its resolution. */}
      <Dialog open={!!closeTarget} onOpenChange={(o) => { if (!o) setCloseTarget(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Close out corrective action</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            {closeTarget && (
              <>
                <p className="text-xs text-muted-foreground">For the run: {closeTarget.label}.</p>
                <p className="text-xs"><span className="font-medium">Action taken:</span> {closeTarget.ca.action_taken}</p>
              </>
            )}
            <textarea
              value={closeText}
              onChange={(e) => setCloseText(e.target.value)}
              rows={4}
              placeholder="Resolution: what fixed it and how that was confirmed (e.g. recalibrated, repeat QC in range, patient results reviewed)."
              className="w-full text-sm rounded border border-input bg-background px-3 py-2"
              data-testid="ca-close-text"
            />
            <p className="text-[11px] text-muted-foreground">The close-out is recorded with your name and the time, and cannot be edited afterwards.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCloseTarget(null)} disabled={closingCa}>Cancel</Button>
            <Button onClick={submitClose} disabled={closingCa || !closeText.trim()} data-testid="ca-close-submit">
              {closingCa ? "Saving..." : "Close out"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Audit #11: file a corrective action directly from the daily review. */}
      <Dialog open={!!caTarget} onOpenChange={(o) => { if (!o) setCaTarget(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>File corrective action</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            {caTarget && (
              <p className="text-xs text-muted-foreground">For the rejected run: {caTarget.label}.</p>
            )}
            <textarea
              value={caText}
              onChange={(e) => setCaText(e.target.value)}
              rows={4}
              placeholder="Describe the corrective action taken (root cause, action, result)."
              className="w-full text-sm rounded border border-input bg-background px-3 py-2"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCaTarget(null)} disabled={filingCa}>Cancel</Button>
            <Button onClick={submitCa} disabled={filingCa || !caText.trim()}>
              {filingCa ? "Filing..." : "File corrective action"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
