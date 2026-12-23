import { useMemo, useState } from "react";
import { labTodayIso, labDayOf } from "@/lib/labDate";
import { useIsReadOnly } from "@/components/SubscriptionBanner";
import { Link, useLocation } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useLabRoute } from "@/hooks/useLabRoute";
import { useSEO } from "@/hooks/useSEO";
import { authHeaders } from "@/lib/auth";
import { BulkAddToSignoffGroup } from "@/components/BulkAddToSignoffGroup";
import { OutsideRecordsDialog, VoidOutsideRecordDialog } from "@/components/OutsideRecordsDialog";
import { ChevronLeft, ListChecks, GitCompare, Download, ArrowUpDown, Unlink, ClipboardCheck } from "lucide-react";
import { CAL_VER_CORRELATION_NAME } from "@shared/studyTypeNames";

type LinearityStatus = "covered" | "review" | "missing" | "exempt";
type CalVerStatus = "missing" | "failed" | "completed_unsigned" | "review" | "exempt";
type CoverageRow = {
  instrumentTestId: number; specialty: string; analyte: string; instrument: string;
  linearityExemptMultical: boolean; linearityExemptNoncal: boolean; linearityExemptWaived: boolean; linearityExemptOther: string; linearityRequired: boolean;
  linearityStatus: LinearityStatus; studyIds: number[]; verdict: string; signed: boolean;
  status: CalVerStatus; nextDueOn: string | null; overdue: boolean;
  outsideRecord?: OutsideRecordRef | null;
};
// A study the lab performed outside VeritaCheck and recorded here (Q16); it drives the row's current cycle.
type OutsideRecordRef = { id: number; performedOn: string; recordsLocation: string; reviewedBy: string };
type OutsideRecordItem = { id: number; kind: "cal_ver" | "method_comparison"; analyte: string; instrument: string; performedOn: string; recordsLocation: string; reviewedBy: string; notes: string; createdAt: string; createdBy: string };
const outsideTitle = (o: OutsideRecordRef) => `Performed outside VeritaCheck on ${o.performedOn}. Records kept at: ${o.recordsLocation}. Reviewed and accepted by ${o.reviewedBy}.`;
type MethodComparisonStatus = "missing" | "failed" | "completed_unsigned";
type MethodComparisonRow = { analyte: string; instruments: string[]; hasStudy: boolean; studyId: number | null; verdict: string; signed: boolean; status: MethodComparisonStatus; nextDueOn: string | null; overdue: boolean; outsideRecord?: OutsideRecordRef | null };
// A requirement is satisfied for the current cycle only when a passing study is
// signed AND its next due date (signed + 6 mo) is still in the future.
function mcSatisfied(m: MethodComparisonRow): boolean { return m.status === "missing" && !!m.nextDueOn && !m.overdue; }
type UnmappedStudy = { id: number; testName: string; studyType: string; instrument: string; date: string; verdict: string; signed: boolean; coverageAnalyte: string };
type Coverage = {
  hasMap: boolean;
  summary: {
    combos: number; instruments: number; analytes: number; studies: number;
    linearityRequired: number; linearityCovered: number; linearityReview: number; linearityMissing: number; linearityExempt: number;
    methodComparisonsNeeded: number; methodComparisonsDone: number; methodComparisonsOverdue?: number;
    bySpecialty: { specialty: string; combos: number; required: number; covered: number; review: number; missing: number; exempt: number }[];
  };
  rows: CoverageRow[];
  methodComparisons: MethodComparisonRow[];
  unmappedStudies: UnmappedStudy[];
  outsideRecords?: OutsideRecordItem[];
};

function statusBadge(s: LinearityStatus) {
  const map: Record<LinearityStatus, string> = {
    covered: "border-emerald-500/40 text-emerald-600",
    review: "border-amber-500/40 text-amber-600",
    missing: "border-red-500/40 text-red-600",
    exempt: "border-muted-foreground/30 text-muted-foreground",
  };
  const label = { covered: "Covered", review: "Review", missing: "Missing", exempt: "Not required" }[s];
  return <Badge variant="outline" className={`text-[10px] ${map[s]}`}>{label}</Badge>;
}

const isFail = (verdict: string) => /fail/i.test(verdict || "");

const UNMAPPED_TYPE_LABEL: Record<string, string> = {
  method_comparison: "Correlation / Method Comparison",
  correlation: "Correlation / Method Comparison",
  cal_ver: "Calibration Verification / Linearity",
  linearity: "Calibration Verification / Linearity",
  cal_ver_correlation: CAL_VER_CORRELATION_NAME,
};
const unmappedTypeLabel = (t: string) => UNMAPPED_TYPE_LABEL[t] || t;

// A row is "covered" when a study exists, but a study that FAILED did not verify
// the method, so it must not read as green. A documented failure is a SOLID red
// chip (heavier alarm); "Missing" (no study on file at all) stays a hollow red
// OUTLINE (a gap to fill), so the two never read as the same badge.
function linearityBadge(r: CoverageRow) {
  // Recurrence-aware, mirroring method comparison: a signed study banks the cycle
  // and reopens at next-due, so "Covered" means satisfied THIS cycle only.
  if (r.status === "exempt") return <Badge variant="outline" className="text-[10px] border-muted-foreground/30 text-muted-foreground">Not required</Badge>;
  if (r.status === "review") return <Badge variant="outline" className="text-[10px] border-amber-500/40 text-amber-600">Review</Badge>;
  if (r.status === "failed") return <Badge variant="destructive" className="text-[10px]">Failed</Badge>;
  if (r.status === "completed_unsigned") return <Badge variant="outline" className="text-[10px] border-amber-500/40 text-amber-600">Completed, unsigned</Badge>;
  if (r.linearityStatus === "covered") return <Badge variant="outline" className="text-[10px] border-emerald-500/40 text-emerald-600">Covered</Badge>;
  return <Badge variant="outline" className="text-[10px] border-red-500/40 text-red-600">Missing</Badge>;
}

type SortKey = "analyte" | "instrument" | "status";
type SortState = { key: SortKey | null; dir: "asc" | "desc" };

// Clickable column header for the Cal Ver / Linearity table. Click to sort, click
// again to reverse. Instrument sort is the main ask (group a lab's rows by analyzer).
function SortTh({ label, k, sort, setSort }: { label: string; k: SortKey; sort: SortState; setSort: (u: (s: SortState) => SortState) => void }) {
  const active = sort.key === k;
  return (
    <th className="py-2 px-3 font-medium">
      <button type="button" className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => setSort((s) => (s.key === k ? { key: k, dir: s.dir === "asc" ? "desc" : "asc" } : { key: k, dir: "asc" }))} data-testid={`cov-sort-${k}`}>
        {label}<ArrowUpDown size={11} className={active ? "text-foreground" : "opacity-40"} />
      </button>
    </th>
  );
}

// The Method-comparisons table has its own columns (Analyte / Instruments /
// Study / Verdict) and its own sort state, independent of the Cal Ver table above
// so clicking one never reorders the other. Distinct testid prefix (cov-mc-sort-)
// keeps the two header sets from colliding in the DOM.
type McSortKey = "analyte" | "instruments" | "study" | "verdict";
type McSortState = { key: McSortKey | null; dir: "asc" | "desc" };
function McSortTh({ label, k, sort, setSort, className }: { label: string; k: McSortKey; sort: McSortState; setSort: (u: (s: McSortState) => McSortState) => void; className?: string }) {
  const active = sort.key === k;
  return (
    <th className={`py-2 px-3 font-medium ${className || ""}`}>
      <button type="button" className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => setSort((s) => (s.key === k ? { key: k, dir: s.dir === "asc" ? "desc" : "asc" } : { key: k, dir: "asc" }))} data-testid={`cov-mc-sort-${k}`}>
        {label}<ArrowUpDown size={11} className={active ? "text-foreground" : "opacity-40"} />
      </button>
    </th>
  );
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "good" | "warn" | "bad" }) {
  const c = tone === "good" ? "text-emerald-600" : tone === "warn" ? "text-amber-600" : tone === "bad" ? "text-red-600" : "text-foreground";
  return (
    <Card><CardContent className="p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-2xl font-bold ${c}`}>{value}</div>
      {sub && <div className="text-xs text-muted-foreground mt-0.5">{sub}</div>}
    </CardContent></Card>
  );
}

export default function VeritaCheckCoveragePage() {
  // #84 Phase 3: signing groups, exemptions and alignment are VeritaCheck setup.
  const isReadOnly = useIsReadOnly("veritacheck");
  // BUG-076 (2026-10-27): the Align and calibration verification exemption controls write VeritaMap data, and the server
  // requires VeritaMap edit for them; a VeritaCheck-only editor saw them enabled and got a 403 on use.
  const mapReadOnly = useIsReadOnly("veritamap"); // hooks run every render, never inside a short-circuit
  const mapEditReadOnly = isReadOnly || mapReadOnly;
  useSEO({ title: "Coverage | VeritaCheck", description: "See what verification your map requires versus the studies you have." });
  const { toast } = useToast();
  const labRoute = useLabRoute();
  const [, navigate] = useLocation();
  const labId = useActiveLabId();
  const [specialty, setSpecialty] = useState("all");
  const [status, setStatus] = useState("attention"); // attention = missing + review + covered-but-failed
  const [mcSpecialty, setMcSpecialty] = useState("all");
  const [mcStatus, setMcStatus] = useState("attention"); // attention = missing + documented FAIL
  const [sort, setSort] = useState<SortState>({ key: null, dir: "asc" }); // null = server order (specialty, status, analyte)
  const [mcSort, setMcSort] = useState<McSortState>({ key: null, dir: "asc" }); // null = default order (missing first, then studies on file)
  const openStudy = (id?: number | null) => { if (id) navigate(labRoute(`/study/${id}/results`)); };
  const [exporting, setExporting] = useState(false);
  const [outsideOpen, setOutsideOpen] = useState(false);
  const [voidTarget, setVoidTarget] = useState<OutsideRecordItem | null>(null);
  const downloadReport = async () => {
    if (exporting || !coverageUrl) return;
    setExporting(true);
    try {
      const res = await fetch(`${coverageUrl}/export`, { headers: authHeaders() });
      if (!res.ok) { toast({ title: "Coverage export failed", variant: "destructive" }); return; }
      const cd = res.headers.get("Content-Disposition") || "";
      const m = /filename="([^"]+)"/.exec(cd);
      const filename = m ? m[1] : `VeritaCheck_Coverage_${labTodayIso()}.xlsx`;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch { toast({ title: "Coverage export failed", variant: "destructive" }); }
    finally { setExporting(false); }
  };

  const coverageUrl = labId ? `/api/labs/${labId}/veritacheck/coverage` : null;
  const { data, isLoading } = useQuery<Coverage>({ queryKey: [coverageUrl], enabled: !!coverageUrl });

  // Bulk add-to-sign-off-group, driven from this readiness view. Coverage rows
  // already carry the study ids that cover each analyte/instrument (and each
  // method comparison carries one), so the director can sweep covered studies
  // into a sign-off group straight from here. Cross-reference the studies list
  // (which carries signoff_group_id) to know which of those studies are still
  // groupable (not draft, not finalized, not archived, not already in a group)
  // and which group an already-grouped study sits in.
  const studiesUrl = labId ? `/api/labs/${labId}/studies` : null;
  const { data: studiesForGroup } = useQuery<any[]>({ queryKey: [studiesUrl], enabled: !!studiesUrl });
  const signoffGroupsUrl = labId ? `/api/labs/${labId}/veritacheck/signoff-groups` : null;
  const { data: signoffGroups } = useQuery<any[]>({ queryKey: [signoffGroupsUrl], enabled: !!signoffGroupsUrl });
  const studyById = useMemo(() => new Map<number, any>((studiesForGroup || []).map((s: any) => [s.id, s])), [studiesForGroup]);
  const groupNameById = useMemo(() => new Map<number, string>((signoffGroups || []).map((g: any) => [g.id, g.name])), [signoffGroups]);
  const isGroupable = (id: number) => {
    const s = studyById.get(id);
    return !!s && s.status !== "draft" && s.lifecycle_state !== "finalized" && !s.archived_at && !s.signoff_group_id;
  };
  const studyGroupName = (id: number): string | null => {
    const s = studyById.get(id);
    const gid = s && s.signoff_group_id;
    return gid ? (groupNameById.get(gid) || `#${gid}`) : null;
  };
  const [selectedStudies, setSelectedStudies] = useState<Set<number>>(new Set());
  const toggleStudies = (ids: number[], on: boolean) =>
    setSelectedStudies((prev) => {
      const next = new Set(prev);
      for (const id of ids) { if (on) next.add(id); else next.delete(id); }
      return next;
    });
  const clearStudySelection = () => setSelectedStudies(new Set());

  const exemptMut = useMutation({
    mutationFn: (b: { instrumentTestId: number; multical: boolean; noncal: boolean; waived: boolean; otherReason: string }) =>
      apiRequest("PATCH", `${coverageUrl}/exemption`, b),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [coverageUrl] }),
    onError: () => toast({ title: "Could not update the exemption", variant: "destructive" }),
  });
  // Send the full exemption state on every change; the caller supplies one changed
  // field and the rest come from the row so a checkbox toggle never wipes another.
  const applyExempt = (r: CoverageRow, patch: Partial<{ multical: boolean; noncal: boolean; waived: boolean; otherReason: string }>) =>
    exemptMut.mutate({
      instrumentTestId: r.instrumentTestId,
      multical: patch.multical ?? r.linearityExemptMultical,
      noncal: patch.noncal ?? r.linearityExemptNoncal,
      waived: patch.waived ?? r.linearityExemptWaived,
      otherReason: patch.otherReason ?? r.linearityExemptOther,
    });
  const setExempt = (r: CoverageRow, which: "multical" | "noncal" | "waived", checked: boolean) =>
    applyExempt(r, { [which]: checked });

  // Align a study (whose name matches no map analyte) to the analyte it satisfies,
  // or clear it (analyte ""). Coverage then credits it without renaming the study.
  const alignMut = useMutation({
    mutationFn: (b: { studyId: number; analyte: string }) => apiRequest("POST", `${coverageUrl}/align`, b),
    onSuccess: (_r, b) => {
      queryClient.invalidateQueries({ queryKey: [coverageUrl] });
      toast({ title: b.analyte ? `Aligned to ${b.analyte}` : "Alignment cleared" });
    },
    onError: () => toast({ title: "Could not align the study", variant: "destructive" }),
  });
  // Distinct map analytes the director can align a study to (from the coverage rows
  // and method comparisons), sorted for the dropdown.
  const mapAnalyteOptions = useMemo(
    () => Array.from(new Set([...(data?.rows || []).map((r) => r.analyte), ...(data?.methodComparisons || []).map((m) => m.analyte)])).sort((a, b) => a.localeCompare(b)),
    [data],
  );
  const unalignedCount = useMemo(() => (data?.unmappedStudies || []).filter((u) => !u.coverageAnalyte).length, [data]);
  // Split the name-mismatch studies into a "still needs alignment" queue and an
  // "already aligned" set so an aligned study drops out of the to-do list but
  // stays reviewable (and clearable) under a collapsed section.
  const needAlignStudies = useMemo(() => (data?.unmappedStudies || []).filter((u) => !u.coverageAnalyte), [data]);
  const alignedStudies = useMemo(() => (data?.unmappedStudies || []).filter((u) => u.coverageAnalyte), [data]);
  const renderUnmappedRow = (u: any) => (
    <tr key={u.id} className={`border-b border-border/60 ${u.coverageAnalyte ? "bg-emerald-500/5" : ""}`} data-testid={`cov-unmapped-${u.id}`}>
      <td className="py-2 px-3 cursor-pointer hover:underline" onClick={() => openStudy(u.id)} title="Open study">{u.testName}</td>
      <td className="py-2 px-3 text-muted-foreground text-xs">{unmappedTypeLabel(u.studyType)}</td>
      <td className="py-2 px-3 text-muted-foreground text-xs">{u.instrument}</td>
      <td className="py-2 px-3 text-muted-foreground text-xs">{u.date}</td>
      <td className="py-2 px-3">{isFail(u.verdict)
        ? <Badge variant="destructive" className="text-[10px]">#{u.id} FAIL</Badge>
        : <Badge variant="outline" className="text-[10px] border-emerald-500/40 text-emerald-600">#{u.id}{u.signed ? " signed" : ""}</Badge>}</td>
      <td className="py-2 px-3">
        {u.coverageAnalyte ? (
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="text-[10px] border-emerald-500/40 text-emerald-600">Aligned &rarr; {u.coverageAnalyte}</Badge>
            <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" data-testid={`cov-align-clear-${u.id}`} hidden={mapEditReadOnly} disabled={alignMut.isPending} onClick={() => alignMut.mutate({ studyId: u.id, analyte: "" })}>Clear</Button>
          </div>
        ) : (
          <Select value="" disabled={mapEditReadOnly} onValueChange={(v) => alignMut.mutate({ studyId: u.id, analyte: v })}>
            <SelectTrigger className="h-8 w-[240px] text-xs" data-testid={`cov-align-select-${u.id}`}><SelectValue placeholder="Align to…" /></SelectTrigger>
            <SelectContent className="max-h-72">
              {mapAnalyteOptions.map((a: any) => <SelectItem key={a} value={a} className="text-xs">{a}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
      </td>
    </tr>
  );
  const renderUnmappedTable = (rows: any[]) => (
    <div className="overflow-auto max-h-[70vh]">
      <table className="w-full text-sm">
        <thead><tr className="[&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-muted text-left text-xs text-muted-foreground border-b border-border">
          <th className="py-2 px-3 font-medium">Study</th><th className="py-2 px-3 font-medium">Type</th>
          <th className="py-2 px-3 font-medium">Instrument</th><th className="py-2 px-3 font-medium">Date</th>
          <th className="py-2 px-3 font-medium">Verdict</th><th className="py-2 px-3 font-medium">Align to map analyte</th>
        </tr></thead>
        <tbody>{rows.map(renderUnmappedRow)}</tbody>
      </table>
    </div>
  );

  const specialties = useMemo(() => Array.from(new Set((data?.rows || []).map((r) => r.specialty))).sort(), [data]);
  // Method-comparison rows carry no specialty of their own; derive it from the
  // cal-ver rows (every map analyte appears there) so the MC section can filter
  // by specialty the same way the Cal Ver / Linearity section does.
  const analyteSpecialty = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of data?.rows || []) if (!m.has(r.analyte)) m.set(r.analyte, r.specialty);
    return m;
  }, [data]);
  const mcSpecialties = useMemo(() => {
    const set = new Set<string>();
    for (const m of data?.methodComparisons || []) { const sp = analyteSpecialty.get(m.analyte); if (sp) set.add(sp); }
    return Array.from(set).sort();
  }, [data, analyteSpecialty]);
  const rows = useMemo(() => {
    let r = data?.rows || [];
    if (specialty !== "all") r = r.filter((x) => x.specialty === specialty);
    if (status === "attention") r = r.filter((x) => x.linearityStatus === "missing" || x.linearityStatus === "review" || (x.linearityStatus === "covered" && isFail(x.verdict)));
    else if (status !== "all") r = r.filter((x) => x.linearityStatus === status);
    if (sort.key) {
      const rank: Record<string, number> = { missing: 0, review: 1, covered: 2, exempt: 3 };
      r = r.slice().sort((a, b) => {
        let c = 0;
        if (sort.key === "instrument") c = (a.instrument || "").localeCompare(b.instrument || "") || a.analyte.localeCompare(b.analyte);
        else if (sort.key === "analyte") c = a.analyte.localeCompare(b.analyte);
        else c = (rank[a.linearityStatus] ?? 9) - (rank[b.linearityStatus] ?? 9) || a.analyte.localeCompare(b.analyte);
        return sort.dir === "asc" ? c : -c;
      });
    }
    return r;
  }, [data, specialty, status, sort]);

  const mcRows = useMemo(() => {
    let base = data?.methodComparisons || [];
    if (mcSpecialty !== "all") base = base.filter((m) => analyteSpecialty.get(m.analyte) === mcSpecialty);
    // Recurrence-aware filters: "satisfied" = signed and next-due still in the future.
    if (mcStatus === "attention") base = base.filter((m) => !mcSatisfied(m));
    else if (mcStatus === "missing") base = base.filter((m) => m.status === "missing" && !mcSatisfied(m));
    else if (mcStatus === "onfile") base = base.filter((m) => mcSatisfied(m));
    else if (mcStatus === "fail") base = base.filter((m) => m.status === "failed");
    // Default (unsorted) order: owed now first, then satisfied-this-cycle.
    if (!mcSort.key) return base.filter((m) => !mcSatisfied(m)).concat(base.filter((m) => mcSatisfied(m)));
    // Study column sorts by state: owed now (0) < satisfied this cycle (1).
    const studyRank = (m: MethodComparisonRow) => (mcSatisfied(m) ? 1 : 0);
    const val = (m: MethodComparisonRow): string | number => {
      switch (mcSort.key) {
        case "instruments": return m.instruments.join(", ").toLowerCase();
        case "study": return studyRank(m);
        case "verdict": return (m.verdict || "").toLowerCase();
        default: return m.analyte.toLowerCase();
      }
    };
    return base.slice().sort((a, b) => {
      const va = val(a), vb = val(b);
      let c = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb));
      if (c === 0) c = a.analyte.localeCompare(b.analyte); // stable tiebreak by analyte
      return mcSort.dir === "asc" ? c : -c;
    });
  }, [data, mcSort, mcSpecialty, mcStatus, analyteSpecialty]);

  // Groupable study ids among the currently-shown rows, for the per-table
  // "Select all groupable" convenience. Deduped across rows (one study can cover
  // several analytes).
  const linGroupableIds = Array.from(new Set(rows.flatMap((r) => r.studyIds.filter(isGroupable))));
  const mcGroupableIds = Array.from(new Set(mcRows.filter((m) => m.studyId && isGroupable(m.studyId)).map((m) => m.studyId as number)));

  if (!labId) {
    return <div className="max-w-2xl mx-auto px-4 py-16 text-center text-muted-foreground">Pick a lab in the NavBar switcher to view coverage.</div>;
  }
  if (isLoading) return <div className="max-w-4xl mx-auto px-4 py-16 text-center text-muted-foreground">Loading coverage...</div>;
  if (!data?.hasMap) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center">
        <p className="font-semibold mb-1">No VeritaMap yet</p>
        <p className="text-sm text-muted-foreground">Coverage compares your VeritaMap (the analytes and instruments you run) against your studies. Build your map in VeritaMap first, then this page fills in.</p>
      </div>
    );
  }

  const s = data.summary;
  const mcMissing = s.methodComparisonsNeeded - s.methodComparisonsDone;

  return (
    <div className="max-w-5xl mx-auto px-4 py-8">
      <div className="flex items-center gap-2 text-sm text-muted-foreground mb-2">
        <Link href={labRoute("/dashboard")} className="hover:text-primary inline-flex items-center gap-1"><ChevronLeft size={14} />My Studies</Link>
      </div>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <h1 className="font-serif text-2xl font-bold mb-1">Coverage</h1>
        <div className="flex items-center gap-2 flex-wrap">
          {!isReadOnly && (
            <Button variant="outline" size="sm" onClick={() => setOutsideOpen(true)} data-testid="button-record-outside">
              <ClipboardCheck size={14} className="mr-2" />Record outside studies
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={downloadReport} disabled={exporting} data-testid="button-coverage-export" data-fn="export">
            <Download size={14} className="mr-2" />{exporting ? "Preparing..." : "Download report"}
          </Button>
        </div>
      </div>
      <p className="text-sm text-muted-foreground mb-6">
        What your VeritaMap requires versus the studies you have. {s.analytes} analytes across {s.instruments} instruments; {s.studies} studies on file.
      </p>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-8">
        <Tile label="Method comparisons needed" value={`${s.methodComparisonsDone}/${s.methodComparisonsNeeded}`} sub={mcMissing ? `${mcMissing} missing` : "all done"} tone={mcMissing ? "bad" : "good"} />
        <Tile label="Cal Ver / Linearity required" value={`${s.linearityCovered}/${s.linearityRequired}`} sub={`${s.linearityMissing} missing, ${s.linearityReview} to review`} tone={s.linearityMissing ? "bad" : "good"} />
        <Tile label="Linearity not required" value={String(s.linearityExempt)} sub="3+ cal, not calibratable, waived, or other" />
        <Tile label="Analyte x instrument combos" value={String(s.combos)} sub={`${s.instruments} instruments`} />
      </div>

      {/* Method comparisons */}
      <div className="flex items-center gap-2 mb-2">
        <GitCompare size={16} className="text-primary" />
        <h2 className="font-semibold">Method comparisons ({mcMissing} missing)</h2>
      </div>
      <p className="text-xs text-muted-foreground mb-3">An analyte reported off two or more instruments needs the instruments correlated.</p>
      <div className="flex items-center gap-2 mb-3 flex-wrap">
        <Select value={mcSpecialty} onValueChange={setMcSpecialty}>
          <SelectTrigger className="w-52 h-8 text-xs" data-testid="mc-specialty-filter"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All specialties</SelectItem>
            {mcSpecialties.map((sp) => <SelectItem key={sp} value={sp}>{sp}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={mcStatus} onValueChange={setMcStatus}>
          <SelectTrigger className="w-48 h-8 text-xs" data-testid="mc-status-filter"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="attention">Needs attention</SelectItem>
            <SelectItem value="all">All</SelectItem>
            <SelectItem value="missing">Missing</SelectItem>
            <SelectItem value="onfile">On file</SelectItem>
            <SelectItem value="fail">Failed</SelectItem>
          </SelectContent>
        </Select>
        <span className="text-xs text-muted-foreground">{mcRows.length} shown</span>
        {mcGroupableIds.length > 0 && (
          <Button variant="ghost" size="sm" className="h-8" data-testid="cov-mc-select-all"
            onClick={() => toggleStudies(mcGroupableIds, !mcGroupableIds.every((id) => selectedStudies.has(id)))}>
            {mcGroupableIds.every((id) => selectedStudies.has(id)) ? "Clear these" : `Select all groupable (${mcGroupableIds.length})`}
          </Button>
        )}
      </div>
      <Card className="mb-8"><CardContent className="p-0">
        <div className="overflow-auto max-h-[70vh]">
          <table className="w-full text-sm">
            <thead><tr className="[&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-muted text-left text-xs text-muted-foreground border-b border-border">
              <th className="py-2 px-3 font-medium w-8"></th>
              <McSortTh label="Analyte" k="analyte" sort={mcSort} setSort={setMcSort} />
              <McSortTh label="Instruments" k="instruments" sort={mcSort} setSort={setMcSort} />
              <McSortTh label="Status" k="study" sort={mcSort} setSort={setMcSort} />
              <McSortTh label="Verdict" k="verdict" sort={mcSort} setSort={setMcSort} />
              <th className="py-2 px-3 font-medium">Next due on</th>
            </tr></thead>
            <tbody>
              {mcRows.length === 0 && <tr><td colSpan={6} className="py-6 text-center text-muted-foreground text-sm">Nothing matches this filter.</td></tr>}
              {mcRows.map((m) => {
                const owedNow = !mcSatisfied(m);
                return (
                <tr key={m.analyte} className={`border-b border-border/60 ${m.studyId ? "cursor-pointer hover:bg-muted/40" : ""}`} onClick={() => openStudy(m.studyId)} title={m.studyId ? "Open the most recent study" : undefined}>
                  <td className="py-2 px-3" onClick={(e) => e.stopPropagation()}>
                    {m.studyId && isGroupable(m.studyId)
                      ? <Checkbox checked={selectedStudies.has(m.studyId)} onCheckedChange={(v) => toggleStudies([m.studyId as number], !!v)} data-testid={`cov-mc-select-${m.studyId}`} aria-label={`Select ${m.analyte} correlation study for a sign-off group`} />
                      : (m.studyId && studyGroupName(m.studyId) ? <span className="text-[10px] text-muted-foreground whitespace-nowrap" title={`In sign-off group: ${studyGroupName(m.studyId)}`}>In group</span> : null)}
                  </td>
                  <td className="py-2 px-3">{m.analyte}</td>
                  <td className="py-2 px-3 text-muted-foreground text-xs">{m.instruments.join(", ")}</td>
                  <td className="py-2 px-3">{m.status === "failed"
                    ? <Badge variant="destructive" className="text-[10px]">{m.studyId ? `#${m.studyId} ` : ""}Failed</Badge>
                    : m.status === "completed_unsigned"
                      ? <Badge variant="outline" className="text-[10px] border-amber-500/40 text-amber-600">{m.studyId ? `#${m.studyId} ` : ""}Completed, unsigned</Badge>
                      : m.outsideRecord && !owedNow
                        ? <Badge variant="outline" className="text-[10px] border-emerald-500/40 text-emerald-600" title={outsideTitle(m.outsideRecord)} data-testid={`cov-mc-outside-${m.analyte}`}>Outside record</Badge>
                        : <Badge variant="outline" className={`text-[10px] ${owedNow ? "border-red-500/40 text-red-600" : "border-border text-muted-foreground"}`}>Missing</Badge>}</td>
                  <td className="py-2 px-3 text-xs uppercase text-muted-foreground">{m.verdict}</td>
                  <td className="py-2 px-3 text-xs whitespace-nowrap">{m.nextDueOn
                    ? <span className={m.overdue ? "text-red-600 font-medium" : "text-muted-foreground"}>{m.nextDueOn}{m.overdue ? " (overdue)" : ""}</span>
                    : <span className="text-muted-foreground">-</span>}</td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </CardContent></Card>

      {/* Linearity coverage */}
      <div className="flex items-center gap-2 mb-2">
        <ListChecks size={16} className="text-primary" />
        <h2 className="font-semibold">Cal Ver / Linearity by analyte and instrument</h2>
      </div>
      <p className="text-xs text-muted-foreground mb-3">
        Required per analyte and instrument, unless the method uses 3 or more calibrators (the calibration verifies the range), the analyzer cannot be calibrated (e.g. a blood-gas analyzer), the test is CLIA-waived or qualitative (no linearity to verify), or another documented reason applies. Check a box, or type an "Other" reason, to drop it from the required set.
      </p>
      <div className="flex items-center gap-2 mb-3 flex-wrap">
        <Select value={specialty} onValueChange={setSpecialty}>
          <SelectTrigger className="w-52 h-8 text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All specialties</SelectItem>
            {specialties.map((sp) => <SelectItem key={sp} value={sp}>{sp}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-48 h-8 text-xs" data-testid="lin-status-filter"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="attention">Needs attention</SelectItem>
            <SelectItem value="all">All</SelectItem>
            <SelectItem value="missing">Missing</SelectItem>
            <SelectItem value="review">Review</SelectItem>
            <SelectItem value="covered">Covered</SelectItem>
            <SelectItem value="exempt">Not required</SelectItem>
          </SelectContent>
        </Select>
        <span className="text-xs text-muted-foreground">{rows.length} shown</span>
        {linGroupableIds.length > 0 && (
          <Button variant="ghost" size="sm" className="h-8" data-testid="cov-lin-select-all"
            onClick={() => toggleStudies(linGroupableIds, !linGroupableIds.every((id) => selectedStudies.has(id)))}>
            {linGroupableIds.every((id) => selectedStudies.has(id)) ? "Clear these" : `Select all groupable (${linGroupableIds.length})`}
          </Button>
        )}
      </div>
      <Card><CardContent className="p-0">
        <div className="overflow-auto max-h-[70vh]">
          <table className="w-full text-sm">
            <thead><tr className="[&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-muted text-left text-xs text-muted-foreground border-b border-border">
              <th className="py-2 px-3 font-medium w-8"></th>
              <SortTh label="Analyte" k="analyte" sort={sort} setSort={setSort} />
              <SortTh label="Instrument" k="instrument" sort={sort} setSort={setSort} />
              <SortTh label="Status" k="status" sort={sort} setSort={setSort} />
              <th className="py-2 px-3 font-medium">Study</th>
              <th className="py-2 px-3 font-medium">Next due on</th>
              <th className="py-2 px-3 font-medium text-center">3+ cal</th><th className="py-2 px-3 font-medium text-center">Not calibratable</th>
              <th className="py-2 px-3 font-medium text-center">Waived (not rqd)</th><th className="py-2 px-3 font-medium">Other</th>
            </tr></thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={10} className="py-6 text-center text-muted-foreground text-sm">Nothing matches this filter.</td></tr>}
              {rows.map((r) => {
                const gids = r.studyIds.filter(isGroupable);
                const groupedName = r.studyIds.map(studyGroupName).find(Boolean) || null;
                return (
                <tr key={r.instrumentTestId} className={`border-b border-border/60 ${r.studyIds.length ? "cursor-pointer hover:bg-muted/40" : ""}`} data-testid={`cov-row-${r.instrumentTestId}`} onClick={() => openStudy(r.studyIds[0])} title={r.studyIds.length ? "Open study" : undefined}>
                  <td className="py-2 px-3" onClick={(e) => e.stopPropagation()}>
                    {gids.length > 0
                      ? <Checkbox checked={gids.every((id) => selectedStudies.has(id))} onCheckedChange={(v) => toggleStudies(gids, !!v)} data-testid={`cov-select-${r.instrumentTestId}`} aria-label={`Select ${r.analyte} on ${r.instrument} for a sign-off group`} />
                      : (groupedName ? <span className="text-[10px] text-muted-foreground whitespace-nowrap" title={`In sign-off group: ${groupedName}`}>In group</span> : null)}
                  </td>
                  <td className="py-2 px-3">{r.analyte}</td>
                  <td className="py-2 px-3 text-muted-foreground text-xs">{r.instrument}</td>
                  <td className="py-2 px-3">{linearityBadge(r)}</td>
                  <td className="py-2 px-3 text-xs text-muted-foreground">{r.outsideRecord
                    ? <Badge variant="outline" className="text-[10px] border-emerald-500/40 text-emerald-600" title={outsideTitle(r.outsideRecord)} data-testid={`cov-outside-${r.instrumentTestId}`}>Outside record</Badge>
                    : r.studyIds.length ? r.studyIds.map((i) => `#${i}`).join(", ") : ""}</td>
                  <td className="py-2 px-3 text-xs whitespace-nowrap">{r.nextDueOn
                    ? <span className={r.overdue ? "text-red-600 font-medium" : "text-muted-foreground"}>{r.nextDueOn}{r.overdue ? " (overdue)" : ""}</span>
                    : <span className="text-muted-foreground">-</span>}</td>
                  <td className="py-2 px-3 text-center" onClick={(e) => e.stopPropagation()}>
                    <Checkbox checked={r.linearityExemptMultical} disabled={mapEditReadOnly} onCheckedChange={(v) => setExempt(r, "multical", !!v)} data-testid={`cov-multical-${r.instrumentTestId}`} />
                  </td>
                  <td className="py-2 px-3 text-center" onClick={(e) => e.stopPropagation()}>
                    <Checkbox checked={r.linearityExemptNoncal} disabled={mapEditReadOnly} onCheckedChange={(v) => setExempt(r, "noncal", !!v)} data-testid={`cov-noncal-${r.instrumentTestId}`} />
                  </td>
                  <td className="py-2 px-3 text-center" onClick={(e) => e.stopPropagation()}>
                    <Checkbox checked={r.linearityExemptWaived} disabled={mapEditReadOnly} onCheckedChange={(v) => setExempt(r, "waived", !!v)} data-testid={`cov-waived-${r.instrumentTestId}`} />
                  </td>
                  <td className="py-2 px-3" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="text"
                      key={`other-${r.instrumentTestId}-${r.linearityExemptOther}`}
                      defaultValue={r.linearityExemptOther}
                      placeholder="reason…"
                      disabled={mapEditReadOnly}
                      data-testid={`cov-other-${r.instrumentTestId}`}
                      className="h-7 w-36 rounded border border-border bg-background px-2 text-xs"
                      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                      onBlur={(e) => { const v = e.target.value.trim(); if (v !== (r.linearityExemptOther || "")) applyExempt(r, { otherReason: v }); }}
                    />
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </CardContent></Card>

      {/* Studies to align: verification work on file that matches no map analyte by name */}
      {(data.unmappedStudies?.length ?? 0) > 0 && (
        <>
          <div className="flex items-center gap-2 mb-2 mt-8">
            <Unlink size={16} className="text-primary" />
            <h2 className="font-semibold">Studies to align</h2>
            <Badge variant="outline" className={`text-[10px] ${unalignedCount > 0 ? "border-amber-500/40 text-amber-600" : "border-emerald-500/40 text-emerald-600"}`}>
              {unalignedCount > 0 ? `${unalignedCount} need${unalignedCount === 1 ? "s" : ""} alignment` : "All aligned"}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground mb-3">
            These verification studies don't match a VeritaMap analyte by name (for example, a study titled "AST" versus the map's "Aspartate aminotransferase (AST)"), so Coverage can't credit them automatically. Align each to the analyte it satisfies; the study keeps its own name and Coverage credits it once the instrument also matches.
          </p>
          {needAlignStudies.length > 0 && (
            <Card className="mb-4"><CardContent className="p-0">
              {renderUnmappedTable(needAlignStudies)}
            </CardContent></Card>
          )}
          {alignedStudies.length > 0 && (
            <details className="mb-8">
              <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground mb-2">
                {needAlignStudies.length > 0
                  ? `Show ${alignedStudies.length} aligned stud${alignedStudies.length === 1 ? "y" : "ies"}`
                  : `${alignedStudies.length} aligned stud${alignedStudies.length === 1 ? "y" : "ies"} (review or clear)`}
              </summary>
              <Card className="mt-2"><CardContent className="p-0">
                {renderUnmappedTable(alignedStudies)}
              </CardContent></Card>
            </details>
          )}
        </>
      )}

      {/* Studies recorded as performed outside VeritaCheck (Q16): reviewable, removable with a reason */}
      {(data.outsideRecords?.length ?? 0) > 0 && (
        <details className="mt-8" data-testid="cov-outside-list">
          <summary className="cursor-pointer font-semibold text-sm inline-flex items-center gap-2">
            <ClipboardCheck size={16} className="text-primary" />Recorded outside VeritaCheck ({data.outsideRecords!.length})
          </summary>
          <p className="text-xs text-muted-foreground my-2">Studies your lab performed and documented outside VeritaCheck. Each counts as current for 6 months from the date performed.</p>
          <Card><CardContent className="p-0">
            <div className="overflow-auto max-h-[60vh]">
              <table className="w-full text-sm">
                <thead><tr className="[&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-muted text-left text-xs text-muted-foreground border-b border-border">
                  <th className="py-2 px-3 font-medium">Type</th><th className="py-2 px-3 font-medium">Analyte</th><th className="py-2 px-3 font-medium">Instrument</th>
                  <th className="py-2 px-3 font-medium">Performed</th><th className="py-2 px-3 font-medium">Records kept at</th><th className="py-2 px-3 font-medium">Reviewed by</th>
                  <th className="py-2 px-3 font-medium">Recorded by</th><th className="py-2 px-3"></th>
                </tr></thead>
                <tbody>{data.outsideRecords!.map((o) => (
                  <tr key={o.id} className="border-b border-border/60" data-testid={`cov-outside-item-${o.id}`}>
                    <td className="py-2 px-3 text-xs">{o.kind === "cal_ver" ? "Cal Ver / Linearity" : "Correlation"}</td>
                    <td className="py-2 px-3">{o.analyte}</td>
                    <td className="py-2 px-3 text-xs text-muted-foreground">{o.instrument || "All instruments running it"}</td>
                    <td className="py-2 px-3 text-xs whitespace-nowrap">{o.performedOn}</td>
                    <td className="py-2 px-3 text-xs">{o.recordsLocation}</td>
                    <td className="py-2 px-3 text-xs">{o.reviewedBy}</td>
                    <td className="py-2 px-3 text-xs text-muted-foreground">{o.createdBy}{o.createdAt ? `, ${labDayOf(o.createdAt)}` : ""}</td>
                    <td className="py-2 px-3">{!isReadOnly && <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => setVoidTarget(o)} data-testid={`cov-outside-void-${o.id}`} data-fn="delete">Remove</Button>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </CardContent></Card>
        </details>
      )}

      {coverageUrl && (
        <>
          <OutsideRecordsDialog
            open={outsideOpen}
            onOpenChange={setOutsideOpen}
            coverageUrl={coverageUrl}
            calVerRows={data.rows.filter((r) => r.status !== "exempt" && r.linearityStatus !== "covered")}
            mcRows={data.methodComparisons.filter((m) => !mcSatisfied(m))}
          />
          <VoidOutsideRecordDialog record={voidTarget} onClose={() => setVoidTarget(null)} coverageUrl={coverageUrl} />
        </>
      )}

      {/* Floating batch action bar: appears once studies are selected across
          either table, and adds them all to a sign-off group in one action. */}
      {selectedStudies.size > 0 && labId && !isReadOnly && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 rounded-full border border-border bg-background/95 backdrop-blur px-4 py-2 shadow-lg" data-testid="cov-bulk-bar">
          <span className="text-sm font-medium">{selectedStudies.size} {selectedStudies.size === 1 ? "study" : "studies"} selected</span>
          <BulkAddToSignoffGroup labId={labId} studyIds={Array.from(selectedStudies)} listUrl={studiesUrl!} onDone={clearStudySelection} />
          <Button variant="ghost" size="sm" className="h-8" data-testid="cov-bulk-clear" onClick={clearStudySelection}>Clear</Button>
        </div>
      )}
    </div>
  );
}
