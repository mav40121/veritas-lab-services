import { useState, useEffect, useMemo } from "react";
import { labTodayIso } from "@/lib/labDate";
import { Link } from "wouter";
import { useAuth } from "@/components/AuthContext";
import { ModuleHowToCard } from "@/components/ModuleHowToCard";
import { useIsReadOnly } from "@/components/SubscriptionBanner";
import { API_BASE } from "@/lib/queryClient";
import { downloadPdfToken } from "@/lib/utils";
import { authHeaders } from "@/lib/auth";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useMemberships } from "@/hooks/useMemberships";
import { pickCurrentMembership } from "@/lib/currentLab";
import { forecastFromGoal, chainGap } from "@shared/operationsForecast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Lock, Plus, FileDown, Edit2, Trash2, TrendingUp, TrendingDown,
  BarChart3, Users, Activity, ChevronRight, Clock, Award,
  BookOpen, ExternalLink,
} from "lucide-react";
import { useSEO } from "@/hooks/useSEO";
import { useToast } from "@/hooks/use-toast";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid,
  ResponsiveContainer, Tooltip as RechartsTooltip, ReferenceLine, ReferenceArea, Legend,
} from "recharts";
import { saveAs } from "file-saver";
import { ClinicPrice } from "@/components/ClinicPrice";

interface ProductivityMonth {
  id: number;
  account_id: number;
  year: number;
  month: number;
  billable_tests: number | null;
  productive_hours: number | null;
  non_productive_hours: number | null;
  overtime_hours: number | null;
  total_ftes: number | null;
  facility_type: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

const FACILITY_TYPES: Record<string, string> = {
  community: "Community Hospital (200K-500K billables/yr)",
  trauma: "Large Trauma Center (750K-1.5M billables/yr)",
  reference: "Reference Lab (2M+ billables/yr)",
  other: "Other/Unknown",
};

const BENCHMARKS: Record<string, { low: number; high: number }> = {
  community: { low: 0.15, high: 0.22 },
  trauma: { low: 0.09, high: 0.13 },
  reference: { low: 0.06, high: 0.09 },
};

const MONTH_NAMES = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FULL_MONTHS = ["", "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function ratio(pm: ProductivityMonth): number | null {
  if (!pm.productive_hours || !pm.billable_tests || pm.billable_tests === 0) return null;
  return pm.productive_hours / pm.billable_tests;
}

function otPct(pm: ProductivityMonth): number | null {
  if (!pm.overtime_hours || !pm.productive_hours) return null;
  return (pm.overtime_hours / pm.productive_hours) * 100;
}

function productivePct(pm: ProductivityMonth): number | null {
  if (!pm.productive_hours || pm.non_productive_hours == null) return null;
  return (pm.productive_hours / (pm.productive_hours + pm.non_productive_hours)) * 100;
}

export default function VeritaPacePage() {
  const { user, isLoggedIn } = useAuth();
  const readOnly = useIsReadOnly("veritabench");
  const { toast } = useToast();
  // Active lab for scoping ops data. /veritabench has no /labs/:id URL prefix, so
  // useActiveLabId() is null here; fall back to the primary-lab membership (the
  // lab the switcher last activated).
  const activeLabIdFromUrl = useActiveLabId();
  const { data: memberships } = useMemberships();
  const labId = activeLabIdFromUrl ?? pickCurrentMembership(memberships, null)?.labId ?? null; // BUG-041
  const labQ = labId != null ? `?labId=${labId}` : "";
  const [tab, setTab] = useState<"data" | "dashboard">("dashboard");
  const [months, setMonths] = useState<ProductivityMonth[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editRow, setEditRow] = useState<ProductivityMonth | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProductivityMonth | null>(null);

  // Form state
  const [fYear, setFYear] = useState<number>(2026);
  const [fMonth, setFMonth] = useState<number>(new Date().getMonth() + 1);
  const [fBillable, setFBillable] = useState<string>("");
  const [fProdHours, setFProdHours] = useState<string>("");
  const [fNonProdHours, setFNonProdHours] = useState<string>("");
  const [fOTHours, setFOTHours] = useState<string>("");
  const [fFTEs, setFFTEs] = useState<string>("");
  const [fFacilityType, setFFacilityType] = useState<string>("community");
  const [fNotes, setFNotes] = useState<string>("");
  const [saving, setSaving] = useState(false);

  // Forecast from goal (operations leverage chain, Phase 2)
  const [fcGoal, setFcGoal] = useState<string>("");
  const [fcVolume, setFcVolume] = useState<string>("");
  const [fcHoursPerFte, setFcHoursPerFte] = useState<string>("2080");
  const [fcStaffFte, setFcStaffFte] = useState<string>("");
  const [fcStaffFromGrid, setFcStaffFromGrid] = useState<boolean>(false);
  const [fcTrailing, setFcTrailing] = useState<number>(0);
  const [fcSaving, setFcSaving] = useState(false);
  const [fcReportLoading, setFcReportLoading] = useState(false);
  // #14: the CFO leverage report is built server-side from the SAVED forecast row,
  // not from the on-screen form. Snapshot the saved values so we can detect unsaved
  // edits and refuse to emit a PDF that would not match what the director is looking at.
  const [fcSavedSnap, setFcSavedSnap] = useState<string>("");
  const fcSig = `${fcGoal}|${fcVolume}|${fcHoursPerFte}|${fcStaffFte}`;
  const forecastDirty = fcSig !== fcSavedSnap;

  const fcResult = useMemo(() => {
    const goal = parseFloat(fcGoal);
    const vol = parseFloat(fcVolume);
    const hpf = parseFloat(fcHoursPerFte) || 2080;
    if (!goal || !vol) return null;
    const f = forecastFromGoal({ goalRatio: goal, annualVolume: vol, hoursPerFteYear: hpf });
    const staff = parseFloat(fcStaffFte);
    const gap = staff ? chainGap({ annualVolume: vol, fteBudget: f.fteBudget, staffingModelFte: staff, hoursPerFteYear: hpf }) : null;
    return { f, gap };
  }, [fcGoal, fcVolume, fcHoursPerFte, fcStaffFte]);

  async function loadForecast() {
    try {
      const res = await fetch(`${API_BASE}/api/productivity/forecast${labQ}`, { headers: authHeaders() });
      if (!res.ok) return;
      const d = await res.json();
      setFcTrailing(d.trailingAnnualVolume ?? 0);
      const s = d.saved;
      let g = "", v = "", h = "2080", st = "";
      if (s) {
        g = s.goal_ratio != null ? String(s.goal_ratio) : "";
        v = s.forecast_annual_volume != null ? String(s.forecast_annual_volume) : (d.trailingAnnualVolume ? String(d.trailingAnnualVolume) : "");
        h = s.hours_per_fte != null ? String(s.hours_per_fte) : "2080";
        st = s.staffing_model_fte != null ? String(s.staffing_model_fte) : "";
      } else if (d.trailingAnnualVolume) {
        v = String(d.trailingAnnualVolume);
      }
      // Phase 3: when the lab has a staffing grid, it drives the FTE need (overrides manual entry).
      const grid = d.staffingGrid;
      if (grid && grid.source === "grid" && grid.fteNeed > 0) {
        st = String(Number(grid.fteNeed.toFixed(2)));
        setFcStaffFromGrid(true);
      } else {
        setFcStaffFromGrid(false);
      }
      setFcGoal(g); setFcVolume(v); setFcHoursPerFte(h); setFcStaffFte(st);
      // #14: record the saved signature so an unsaved edit blocks a mismatched CFO report.
      setFcSavedSnap(`${g}|${v}|${h}|${st}`);
    } catch {}
  }

  async function saveForecast() {
    setFcSaving(true);
    try {
      const res = await fetch(`${API_BASE}/api/productivity/forecast${labQ}`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          goal_ratio: fcGoal ? parseFloat(fcGoal) : null,
          forecast_annual_volume: fcVolume ? Math.round(parseFloat(fcVolume)) : null,
          hours_per_fte: fcHoursPerFte ? Math.round(parseFloat(fcHoursPerFte)) : 2080,
          staffing_model_fte: fcStaffFte ? parseFloat(fcStaffFte) : null,
        }),
      });
      if (res.ok) { toast({ title: "Goal saved" }); setFcSavedSnap(fcSig); }
      else { const e = await res.json(); toast({ title: "Error", description: e.error, variant: "destructive" }); }
    } catch { toast({ title: "Save failed", variant: "destructive" }); }
    finally { setFcSaving(false); }
  }

  async function generateReport() {
    // #14: the report is rendered server-side from the SAVED forecast, so unsaved
    // edits would produce a PDF that contradicts the numbers on screen. Make the
    // director save first rather than hand them a stale report.
    if (forecastDirty) {
      toast({
        title: "Save the goal first",
        description: "The CFO report is built from your saved forecast. Save your changes so the report matches what you see here.",
        variant: "destructive",
      });
      return;
    }
    setFcReportLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/productivity/leverage-report${labQ}`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
      });
      if (res.ok) {
        const d = await res.json();
        // Anchor download via the token endpoint (no popup / about:blank tab; parking lot #63).
        if (d.token) downloadPdfToken(d.token, "VeritaPace_Leverage_Report.pdf");
      } else {
        const e = await res.json();
        toast({ title: "Report failed", description: e.error, variant: "destructive" });
      }
    } catch { toast({ title: "Report failed", variant: "destructive" }); }
    finally { setFcReportLoading(false); }
  }

  const hasPlanAccess = user && ["annual", "professional", "lab", "complete", "veritamap", "veritascan", "veritacomp", "waived", "clinic", "community", "hospital", "large_hospital", "enterprise"].includes(user.plan);

  async function loadData() {
    setLoadError(false);
    try {
      const res = await fetch(`${API_BASE}/api/productivity${labQ}`, { headers: authHeaders() });
      if (res.ok) setMonths(await res.json());
      else setLoadError(true);
    } catch { setLoadError(true); } finally { setLoading(false); }
  }

  function retryLoad() {
    setLoading(true);
    loadData();
    loadForecast();
  }

  useEffect(() => {
    if (isLoggedIn && hasPlanAccess) { loadData(); loadForecast(); }
    else setLoading(false);
  }, [isLoggedIn, hasPlanAccess, labId]);

  function openAdd() {
    setEditRow(null);
    setFYear(2026);
    setFMonth(new Date().getMonth() + 1);
    setFBillable("");
    setFProdHours("");
    setFNonProdHours("");
    setFOTHours("");
    setFFTEs("");
    setFFacilityType("community");
    setFNotes("");
    setShowForm(true);
  }

  function openEdit(pm: ProductivityMonth) {
    setEditRow(pm);
    setFYear(pm.year);
    setFMonth(pm.month);
    setFBillable(pm.billable_tests?.toString() ?? "");
    setFProdHours(pm.productive_hours?.toString() ?? "");
    setFNonProdHours(pm.non_productive_hours?.toString() ?? "");
    setFOTHours(pm.overtime_hours?.toString() ?? "");
    setFFTEs(pm.total_ftes?.toString() ?? "");
    setFFacilityType(pm.facility_type ?? "community");
    setFNotes(pm.notes ?? "");
    setShowForm(true);
  }

  async function handleSave() {
    setSaving(true);
    try {
      const res = await fetch(`${API_BASE}/api/productivity${labQ}`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          year: fYear,
          month: fMonth,
          billable_tests: fBillable ? parseInt(fBillable) : null,
          productive_hours: fProdHours ? parseFloat(fProdHours) : null,
          non_productive_hours: fNonProdHours ? parseFloat(fNonProdHours) : null,
          overtime_hours: fOTHours ? parseFloat(fOTHours) : null,
          total_ftes: fFTEs ? parseFloat(fFTEs) : null,
          facility_type: fFacilityType,
          notes: fNotes || null,
        }),
      });
      if (res.ok) {
        toast({ title: "Saved" });
        setShowForm(false);
        loadData();
      } else {
        const err = await res.json();
        toast({ title: "Error", description: err.error, variant: "destructive" });
      }
    } catch { toast({ title: "Save failed", variant: "destructive" }); }
    finally { setSaving(false); }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    try {
      const res = await fetch(`${API_BASE}/api/productivity/${deleteTarget.id}`, { method: "DELETE", headers: authHeaders() });
      if (res.ok) { toast({ title: "Deleted" }); loadData(); }
      else { const e = await res.json().catch(() => ({})); toast({ title: "Delete failed", description: e.error, variant: "destructive" }); }
    } catch { toast({ title: "Delete failed", variant: "destructive" }); }
    setDeleteTarget(null);
  }

  async function handleExport() {
    try {
      const res = await fetch(`${API_BASE}/api/productivity/export${labQ}`, { headers: authHeaders() });
      if (res.ok) {
        const blob = await res.blob();
        saveAs(blob, `VeritaPace-Productivity_${labTodayIso()}.xlsx`);
      } else {
        const e = await res.json().catch(() => ({}));
        toast({ title: "Export failed", description: e.error, variant: "destructive" });
      }
    } catch { toast({ title: "Export failed", variant: "destructive" }); }
  }

  // Dashboard computations
  const sorted = useMemo(() => [...months].sort((a, b) => a.year * 100 + a.month - (b.year * 100 + b.month)), [months]);
  const currentMonth = sorted.length > 0 ? sorted[sorted.length - 1] : null;
  const currentRatio = currentMonth ? ratio(currentMonth) : null;

  const ytdData = useMemo(() => {
    const cy = currentMonth?.year ?? 2026;
    return sorted.filter(m => m.year === cy);
  }, [sorted, currentMonth]);

  const ytdAvg = useMemo(() => {
    const vals = ytdData.map(m => ratio(m)).filter((v): v is number => v != null);
    return vals.length > 0 ? vals.reduce((s, v) => s + v, 0) / vals.length : null;
  }, [ytdData]);

  const yoyChange = useMemo(() => {
    if (!currentMonth) return null;
    const cy = currentMonth.year;
    const lastYearData = sorted.filter(m => m.year === cy - 1);
    if (lastYearData.length === 0) return null;
    const lyVals = lastYearData.map(m => ratio(m)).filter((v): v is number => v != null);
    const lyAvg = lyVals.length > 0 ? lyVals.reduce((s, v) => s + v, 0) / lyVals.length : null;
    if (!lyAvg || !ytdAvg) return null;
    return ((ytdAvg - lyAvg) / lyAvg) * 100;
  }, [sorted, currentMonth, ytdAvg]);

  const currentOT = currentMonth ? otPct(currentMonth) : null;

  // Chart data
  const chartData = useMemo(() => {
    return sorted.map(m => ({
      label: `${MONTH_NAMES[m.month]} ${m.year}`,
      ratio: ratio(m),
      otPct: otPct(m),
    }));
  }, [sorted]);

  const facilityBenchmark = currentMonth ? BENCHMARKS[currentMonth.facility_type] : BENCHMARKS.community;

  useSEO({ title: "VeritaPace\u2122 | Monthly Lab Productivity Tracker | VeritaAssure\u00AE", description: "Track monthly lab productivity with VeritaPace\u2122. Productive hours per billable test against facility-type ranges, FTE and overtime analysis, and year-over-year trend. Included with VeritaAssure\u00AE Suite plans." });

  // Unauthenticated gate - marketing landing
  if (!isLoggedIn) {
    return (
      <div>
        {/* Landing Hero for unauthenticated visitors */}
        <section className="border-b border-border bg-primary/5">
          <div className="container-default py-16">
            <div className="grid lg:grid-cols-2 gap-12 items-center max-w-5xl mx-auto">
              <div>
                <div className="flex items-center gap-2 mb-4">
                  <BarChart3 size={20} className="text-primary" />
                  <Badge className="bg-primary/10 text-primary border-0">Suite Module</Badge>
                  <Badge className="bg-emerald-500/10 text-emerald-600 border-emerald-500/20 border">Included</Badge>
                </div>
                <h1 className="font-serif text-5xl font-bold mb-3 leading-tight">VeritaPace{"\u2122"}</h1>
                <p className="text-xl text-muted-foreground font-medium mb-5">
                  Lab Productivity & Staffing Analytics
                </p>
                <div className="border-l-4 border-primary pl-4 mb-6">
                  <p className="text-base leading-relaxed italic text-foreground/90">
                    See how your monthly productivity tracks against facility-type ranges.
                  </p>
                </div>
      <ModuleHowToCard
        moduleKey="veritapace"
        moduleName="VeritaPace™"
        whatItDoes="VeritaPace is the monthly productivity tracker. It turns your billable test counts and productive hours into productive-hours-per-billable-test, compares that to published reference ranges by facility type (community hospital, large trauma center, reference lab), and surfaces month-over-month and year-over-year trend for lab leadership."
        howToUse={[
          "Enter monthly billable test count and productive hours for each month you want to track.",
          "The dashboard shows your productive-hours-per-billable-test ratio versus the reference range for your facility type (lower is more efficient).",
          "Drill into the trend to see month-over-month direction and seasonal patterns.",
          "Use the gap delta versus benchmark to drive staffing or workflow conversations with hospital leadership.",
          "Export the dashboard to share with finance or the lab oversight committee."
        ]}
      />

                <p className="text-muted-foreground leading-relaxed mb-4">
                  VeritaPace{"\u2122"} turns your monthly volume and payroll data into the productivity metrics lab leadership actually needs: productive hours per billable test, FTE counts, overtime ratios, productive vs non-productive hours, and published reference ranges by facility type. Built by a former TJC laboratory surveyor with 200+ facility inspections.
                </p>
                <ul className="space-y-2 mb-6 text-sm">
                  <li className="flex items-start gap-2"><TrendingUp size={16} className="text-primary mt-0.5 shrink-0" /><span>Monthly productivity tracking with year-over-year trend analysis</span></li>
                  <li className="flex items-start gap-2"><Award size={16} className="text-primary mt-0.5 shrink-0" /><span>Productive hours per billable test vs facility-type reference ranges</span></li>
                  <li className="flex items-start gap-2"><Users size={16} className="text-primary mt-0.5 shrink-0" /><span>FTE counts and overtime ratio calculations from payroll data</span></li>
                  <li className="flex items-start gap-2"><Clock size={16} className="text-primary mt-0.5 shrink-0" /><span>Pairs with VeritaShift{"™"} by-hour staffing analysis to identify overstaffed and understaffed periods</span></li>
                </ul>

                {/* Pricing */}
                <div className="flex flex-wrap gap-3 mb-8">
                  <div className="bg-card border border-border rounded-lg px-4 py-2.5 text-center">
                    <div className="text-2xl font-bold text-primary">From <ClinicPrice />/yr</div>
                    <div className="text-xs text-muted-foreground">Included with VeritaAssure{"\u00AE"} Suite</div>
                  </div>
                  <div className="bg-card border border-border rounded-lg px-4 py-2.5 text-center">
                    <div className="text-2xl font-bold text-primary">Free</div>
                    <div className="text-xs text-muted-foreground">VeritaBench™ (no signup)</div>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row gap-3">
                  <Button asChild size="lg" className="bg-primary hover:bg-primary/90 text-primary-foreground font-semibold">
                    <Link href="/login">Launch VeritaPace{"\u2122"} <ChevronRight size={15} className="ml-1" /></Link>
                  </Button>
                  <Button asChild variant="outline" size="lg">
                    <Link href="/calculator">Try Free Calculator</Link>
                  </Button>
                  <Button asChild variant="outline" size="lg">
                    <Link href="/login">Sign In / Create Account</Link>
                  </Button>
                </div>
              </div>

              {/* Right: teal product card */}
              <div className="flex justify-center lg:justify-end">
                <div className="relative">
                  <div className="w-64 h-80 bg-gradient-to-br from-[#0e8a82] to-[#0a5e58] rounded-lg shadow-2xl flex flex-col items-center justify-center p-8 text-white">
                    <BarChart3 size={40} className="text-white/80 mb-4" />
                    <div className="font-serif text-3xl font-bold text-center leading-tight mb-3">
                      VeritaPace{"\u2122"}
                    </div>
                    <div className="text-xs text-white/70 text-center space-y-1 mb-4">
                      <div>Hours per Billable Test</div>
                      <div>FTE & Overtime</div>
                      <div>Productive vs Non-Productive</div>
                      <div>Facility-Type Benchmarks</div>
                      <div>Excel Export</div>
                    </div>
                    <div className="w-12 h-0.5 bg-white/40 mb-4" />
                    <div className="text-xs text-white/60 text-center">VeritaAssure{"\u00AE"} Suite Module</div>
                  </div>
                  <div className="absolute -bottom-2 -right-2 w-64 h-80 bg-black/20 rounded-lg -z-10" />
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    );
  }

  if (!hasPlanAccess) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center text-center px-4">
        <Users size={40} className="text-muted-foreground mb-4" />
        <h2 className="font-serif text-2xl font-bold mb-2">Upgrade to access VeritaPace{"\u2122"}</h2>
        <p className="text-muted-foreground mb-6 max-w-md">VeritaPace{"\u2122"} is included in all VeritaAssure{"\u00AE"} suite plans. Subscribe to get started.</p>
        <Button asChild style={{ backgroundColor: "#01696F" }}><Link href="/pricing">View Plans</Link></Button>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-8">
        <div>
          <h1 className="font-serif text-2xl font-bold" style={{ color: "#01696F" }}>VeritaPace™</h1>
          <p className="text-sm text-muted-foreground mt-1">Monthly productivity data entry and trend analysis</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={handleExport} data-fn="export"><FileDown size={14} className="mr-1.5" />Export</Button>
          <Button size="sm" onClick={openAdd} disabled={readOnly} style={{ backgroundColor: "#01696F" }}><Plus size={14} className="mr-1.5" />Add Month</Button>
        </div>
      </div>

      {/* How-to article banner */}
      <a
        href="https://www.medlabmag.com/article/1575/?search=michael%20veri"
        target="_blank"
        rel="noopener noreferrer"
        className="flex items-center justify-between gap-3 mb-6 px-4 py-3 rounded-lg border hover:shadow-sm transition-shadow"
        style={{ backgroundColor: "#01696F10", borderColor: "#01696F40" }}
      >
        <div className="flex items-center gap-3">
          <div className="shrink-0 w-9 h-9 rounded-full flex items-center justify-center" style={{ backgroundColor: "#01696F", color: "white" }}>
            <BookOpen size={16} />
          </div>
          <div>
            <div className="text-sm font-semibold" style={{ color: "#01696F" }}>How to use VeritaPace and VeritaBench</div>
            <div className="text-xs text-muted-foreground">Read the MedLab Magazine walkthrough by Michael Veri</div>
          </div>
        </div>
        <ExternalLink size={16} style={{ color: "#01696F" }} />
      </a>

      {/* Tabs */}
      <div className="flex gap-1 mb-6 border-b">
        <button onClick={() => setTab("dashboard")} className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${tab === "dashboard" ? "border-[#01696F] text-[#01696F]" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
          <BarChart3 size={14} className="inline mr-1.5" />Dashboard
        </button>
        <button onClick={() => setTab("data")} className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${tab === "data" ? "border-[#01696F] text-[#01696F]" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
          <Activity size={14} className="inline mr-1.5" />Data Entry
        </button>
      </div>

      {/* #3/#20: a failed load must read as an error, never as an empty lab. */}
      {loadError && (
        <div role="alert" className="mb-6 flex items-center justify-between gap-3 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">
          <span>Couldn't load productivity data. This may be a permissions or connection issue, not an empty lab. Your saved data is not affected.</span>
          <Button variant="outline" size="sm" onClick={retryLoad} className="border-red-300 text-red-800 hover:bg-red-100 shrink-0">Retry</Button>
        </div>
      )}

      {tab === "dashboard" && loading && (
        <div className="text-center py-12 text-muted-foreground">Loading...</div>
      )}
      {tab === "dashboard" && !loading && (
        <div className="space-y-6">
          {/* Summary Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Card>
              <CardContent className="pt-6">
                <div className="text-xs text-muted-foreground uppercase tracking-wider">Current Ratio</div>
                <div className="text-3xl font-bold font-mono mt-1" style={{ color: "#01696F" }}>
                  {currentRatio != null ? currentRatio.toFixed(3) : "-"}
                </div>
                <div className="text-xs text-muted-foreground mt-1">
                  {currentMonth ? `${FULL_MONTHS[currentMonth.month]} ${currentMonth.year}` : "No data"}
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-6">
                <div className="text-xs text-muted-foreground uppercase tracking-wider">YTD Average</div>
                <div className="text-3xl font-bold font-mono mt-1" style={{ color: "#01696F" }}>
                  {ytdAvg != null ? ytdAvg.toFixed(3) : "-"}
                </div>
                <div className="text-xs text-muted-foreground mt-1">{currentMonth?.year ?? ""} year-to-date</div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-6">
                <div className="text-xs text-muted-foreground uppercase tracking-wider">Year-over-Year</div>
                <div className="text-3xl font-bold font-mono mt-1 flex items-center gap-1" style={{ color: yoyChange != null && yoyChange < 0 ? "#16a34a" : yoyChange != null && yoyChange > 0 ? "#dc2626" : "#01696F" }}>
                  {yoyChange != null ? (
                    <>{yoyChange < 0 ? <TrendingDown size={18} /> : <TrendingUp size={18} />}{Math.abs(yoyChange).toFixed(1)}%</>
                  ) : "-"}
                </div>
                <div className="text-xs text-muted-foreground mt-1">
                  {yoyChange != null && yoyChange < 0 ? "Improving (lower is better)" : yoyChange != null ? "Increasing" : "Prior year data needed"}
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-6">
                <div className="text-xs text-muted-foreground uppercase tracking-wider">OT %</div>
                <div className="text-3xl font-bold font-mono mt-1" style={{ color: "#01696F" }}>
                  {currentOT != null ? currentOT.toFixed(1) + "%" : "-"}
                </div>
                <div className="text-xs text-muted-foreground mt-1">Overtime as % of productive</div>
              </CardContent>
            </Card>
          </div>

          {/* Forecast from Goal (operations leverage chain) */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Forecast from Goal</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid md:grid-cols-2 gap-6">
                <div className="space-y-3">
                  <div className="space-y-1">
                    <Label className="text-xs">Productivity goal (productive hr / billable test)</Label>
                    <Input type="text" inputMode="decimal" step="0.001" value={fcGoal} onChange={e => setFcGoal(e.target.value)} placeholder="0.12" disabled={readOnly} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Forecasted annual volume (billable tests)</Label>
                    <Input type="text" inputMode="decimal" value={fcVolume} onChange={e => setFcVolume(e.target.value)} placeholder="450000" disabled={readOnly} />
                    {fcTrailing > 0 && (
                      <div className="text-xs text-muted-foreground">
                        Trailing 12 months: {fcTrailing.toLocaleString()}
                        <button type="button" className="text-[#01696F] underline ml-1" onClick={() => setFcVolume(String(fcTrailing))}>use</button>
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label className="text-xs">Hours per FTE / year</Label>
                      <Input type="text" inputMode="decimal" value={fcHoursPerFte} onChange={e => setFcHoursPerFte(e.target.value)} placeholder="2080" disabled={readOnly} />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Staffing-model FTE need {fcStaffFromGrid ? "" : "(optional)"}</Label>
                      <Input type="text" inputMode="decimal" step="0.1" value={fcStaffFte} onChange={e => { setFcStaffFte(e.target.value); setFcStaffFromGrid(false); }} placeholder="28.3" disabled={readOnly} />
                      {fcStaffFromGrid && <div className="text-[10px] text-[#01696F]">from staffing grid (VeritaShift)</div>}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button size="sm" onClick={saveForecast} disabled={readOnly || fcSaving} style={{ backgroundColor: "#01696F" }}>
                      {fcSaving ? "Saving..." : "Save goal"}
                    </Button>
                    {(fcResult || fcStaffFromGrid) && (
                    <Button size="sm" variant="outline" onClick={generateReport} disabled={fcReportLoading} data-fn="export">
                      <FileDown size={14} className="mr-1" />{fcReportLoading ? "Generating..." : "CFO report"}
                    </Button>
                    )}
                  </div>
                </div>
                <div className="rounded-lg border bg-muted/30 p-4 space-y-3">
                  {fcResult ? (
                    <>
                      <div className="flex items-baseline justify-between">
                        <span className="text-sm text-muted-foreground">Hour allowance</span>
                        <span className="font-mono font-semibold">
                          {Math.round(fcResult.f.annualHourAllowance).toLocaleString()} / yr
                          <span className="text-muted-foreground font-normal"> ({Math.round(fcResult.f.weeklyHourAllowance).toLocaleString()} / wk)</span>
                        </span>
                      </div>
                      <div className="flex items-baseline justify-between">
                        <span className="text-sm text-muted-foreground">FTE budget</span>
                        <span className="font-mono font-bold text-xl" style={{ color: "#01696F" }}>{fcResult.f.fteBudget.toFixed(1)} FTE</span>
                      </div>
                      {fcResult.gap && (
                        <>
                          <div className="flex items-baseline justify-between border-t pt-3">
                            <span className="text-sm text-muted-foreground">vs staffing model {parseFloat(fcStaffFte).toFixed(1)} FTE</span>
                            <span className="font-mono font-semibold" style={{ color: fcResult.gap.fteGap > 0 ? "#dc2626" : "#16a34a" }}>
                              {fcResult.gap.fteGap > 0 ? "+" : ""}{fcResult.gap.fteGap.toFixed(1)} FTE gap
                            </span>
                          </div>
                          <div className="flex items-baseline justify-between">
                            <span className="text-sm text-muted-foreground">Projected productivity at model</span>
                            <span className="font-mono font-semibold">{fcResult.gap.projectedProductivity.toFixed(3)}</span>
                          </div>
                        </>
                      )}
                    </>
                  ) : (
                    <div className="text-sm text-muted-foreground">Enter a productivity goal and forecasted volume to see the budgeted hour allowance and FTE budget.</div>
                  )}
                  <div className="text-[10px] text-muted-foreground pt-2 border-t leading-snug">
                    Method: goal x annual volume = hour allowance; allowance / hours per FTE = FTE budget.
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Chart */}
          {chartData.length > 1 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Productivity Trend</CardTitle>
              </CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={300}>
                  <LineChart data={chartData} margin={{ top: 10, right: 30, bottom: 20, left: 10 }}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="label" tick={{ fontSize: 11 }} angle={-45} textAnchor="end" height={60} />
                    <YAxis tick={{ fontSize: 11 }} domain={["auto", "auto"]} />
                    <RechartsTooltip formatter={(v: number) => v?.toFixed(4)} />
                    <Legend />
                    {facilityBenchmark && (
                      <ReferenceArea y1={facilityBenchmark.low} y2={facilityBenchmark.high} fill="#01696F" fillOpacity={0.08} label={{ value: "Benchmark", fontSize: 10, fill: "#01696F" }} />
                    )}
                    <Line type="monotone" dataKey="ratio" stroke="#01696F" strokeWidth={2} dot={{ r: 4 }} name="Productivity Ratio" />
                  </LineChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {tab === "data" && (
        <div>
          {loading ? (
            <div className="text-center py-12 text-muted-foreground">Loading...</div>
          ) : loadError ? (
            <div className="text-center py-12">
              <Activity size={40} className="mx-auto text-red-400 mb-4" />
              <p className="text-red-700 mb-4">Productivity data couldn't be loaded. This is not an empty lab. Use Retry above.</p>
            </div>
          ) : months.length === 0 ? (
            <div className="text-center py-12">
              <Activity size={40} className="mx-auto text-muted-foreground mb-4" />
              <p className="text-muted-foreground mb-4">No productivity data yet. Add your first month to get started.</p>
              <Button onClick={openAdd} hidden={readOnly} style={{ backgroundColor: "#01696F" }}><Plus size={14} className="mr-1.5" />Add Month</Button>
            </div>
          ) : (
            <div className="overflow-auto max-h-[70vh]">
              <table className="w-full text-sm">
                <thead className="[&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-muted">
                  <tr className="border-b" style={{ backgroundColor: "#01696F10" }}>
                    <th className="text-left px-3 py-2 font-medium">Period</th>
                    <th className="text-right px-3 py-2 font-medium">Billable Tests</th>
                    <th className="text-right px-3 py-2 font-medium">Prod. Hours</th>
                    <th className="text-right px-3 py-2 font-medium">Ratio</th>
                    <th className="text-right px-3 py-2 font-medium">OT %</th>
                    <th className="text-right px-3 py-2 font-medium">Prod. %</th>
                    <th className="text-right px-3 py-2 font-medium">FTEs</th>
                    <th className="text-left px-3 py-2 font-medium">Notes</th>
                    <th className="px-3 py-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((pm, i) => {
                    const r = ratio(pm);
                    const ot = otPct(pm);
                    const pp = productivePct(pm);
                    return (
                      <tr key={pm.id} className={`border-b hover:bg-muted/30 ${i % 2 === 0 ? "" : "bg-muted/10"}`}>
                        <td className="px-3 py-2 font-medium">{FULL_MONTHS[pm.month]} {pm.year}</td>
                        <td className="px-3 py-2 text-right font-mono">{pm.billable_tests?.toLocaleString() ?? "-"}</td>
                        <td className="px-3 py-2 text-right font-mono">{pm.productive_hours?.toLocaleString() ?? "-"}</td>
                        <td className="px-3 py-2 text-right font-mono font-bold" style={{ color: "#01696F" }}>{r != null ? r.toFixed(4) : "-"}</td>
                        <td className="px-3 py-2 text-right font-mono">{ot != null ? ot.toFixed(1) + "%" : "-"}</td>
                        <td className="px-3 py-2 text-right font-mono">{pp != null ? pp.toFixed(1) + "%" : "-"}</td>
                        <td className="px-3 py-2 text-right font-mono">{pm.total_ftes ?? "-"}</td>
                        <td className="px-3 py-2 text-muted-foreground max-w-[200px] truncate">{pm.notes ?? ""}</td>
                        <td className="px-3 py-2">
                          <div className="flex gap-1">
                            <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => openEdit(pm)} disabled={readOnly}><Edit2 size={13} /></Button>
                            <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => setDeleteTarget(pm)} disabled={readOnly} data-fn="delete"><Trash2 size={13} /></Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Add/Edit Form Dialog */}
      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editRow ? "Edit Month" : "Add Month"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Year</Label>
                <Select value={String(fYear)} onValueChange={v => setFYear(parseInt(v))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {[2024, 2025, 2026, 2027].map(y => <SelectItem key={y} value={String(y)}>{y}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Month</Label>
                <Select value={String(fMonth)} onValueChange={v => setFMonth(parseInt(v))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {FULL_MONTHS.slice(1).map((m, i) => <SelectItem key={i + 1} value={String(i + 1)}>{m}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Billable Tests</Label>
                <Input type="text" inputMode="decimal" value={fBillable} onChange={e => setFBillable(e.target.value)} placeholder="e.g. 36000" />
              </div>
              <div className="space-y-1.5">
                <Label>Productive Hours</Label>
                <Input type="text" inputMode="decimal" value={fProdHours} onChange={e => setFProdHours(e.target.value)} placeholder="e.g. 5200" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Non-Productive Hours</Label>
                <Input type="text" inputMode="decimal" value={fNonProdHours} onChange={e => setFNonProdHours(e.target.value)} placeholder="e.g. 800" />
              </div>
              <div className="space-y-1.5">
                <Label>Overtime Hours</Label>
                <Input type="text" inputMode="decimal" value={fOTHours} onChange={e => setFOTHours(e.target.value)} placeholder="e.g. 400" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Total FTEs</Label>
                <Input type="text" inputMode="decimal" value={fFTEs} onChange={e => setFFTEs(e.target.value)} placeholder="e.g. 15" step={0.5} />
              </div>
              <div className="space-y-1.5">
                <Label>Facility Type</Label>
                <Select value={fFacilityType} onValueChange={setFFacilityType}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Object.entries(FACILITY_TYPES).map(([k, v]) => <SelectItem key={k} value={k}>{v.split("(")[0].trim()}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Notes</Label>
              <Textarea value={fNotes} onChange={e => setFNotes(e.target.value)} placeholder="Optional context for this month" rows={2} />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setShowForm(false)}>Cancel</Button>
              <Button onClick={handleSave} disabled={saving} style={{ backgroundColor: "#01696F" }}>{saving ? "Saving..." : "Save"}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete Confirm */}
      <AlertDialog open={!!deleteTarget} onOpenChange={() => setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete entry?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget ? `Delete ${FULL_MONTHS[deleteTarget.month]} ${deleteTarget.year} data? This cannot be undone.` : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
