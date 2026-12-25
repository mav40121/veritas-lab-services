import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { Link } from "wouter";
import { useAuth } from "@/components/AuthContext";
import { useIsReadOnly } from "@/components/SubscriptionBanner";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useMemberships } from "@/hooks/useMemberships";
import { pickCurrentMembership } from "@/lib/currentLab";
import { staffingGridFte } from "@shared/operationsForecast";
import { departmentChoices } from "@/lib/labDepartments";
import { DepartmentSelect } from "@/components/DepartmentSelect";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { DecimalInput } from "@/components/ui/decimal-input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Lock, Plus, FileDown, Trash2, Users, ArrowLeft, BarChart3, Grid3X3,
  ChevronLeft, ChevronRight,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { saveAs } from "file-saver";
import { labDayOf } from "@/lib/labDate";

interface StaffingStudy {
  id: number;
  account_id: number;
  name: string;
  department: string;
  start_date: string | null;
  status: string;
  created_at: string;
  // Wave D3: staffing-adequacy determination.
  adequacy_determination?: string | null;
  adequacy_note?: string | null;
  adequacy_attested_at?: string | null;
  adequacy_attested_by?: string | null;
  adequacy_attested_title?: string | null;
}

interface HourlyDataItem {
  id?: number;
  study_id: number;
  week_number: number;
  day_of_week: number;
  hour_slot: number;
  metric_type: string;
  value: number;
}

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DEPARTMENTS = ["Core Lab", "Blood Bank", "Microbiology", "AP", "Phlebotomy", "Genetics", "Other"];

function hourLabel(h: number): string {
  if (h === 0) return "12-1 AM";
  if (h < 12) return `${h}-${h + 1} AM`;
  if (h === 12) return "12-1 PM";
  return `${h - 12}-${h - 11} PM`;
}

// ── Study List View ─────────────────────────────────────────────────────────
function StudyListView({ studies, onSelect, onCreate, onDelete, readOnly }: {
  studies: StaffingStudy[];
  onSelect: (s: StaffingStudy) => void;
  onCreate: (name: string, dept: string, startDate: string) => void;
  onDelete: (s: StaffingStudy) => void;
  readOnly: boolean;
}) {
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [dept, setDept] = useState("Core Lab");
  const [startDate, setStartDate] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<StaffingStudy | null>(null);
  // The built-in departments, then the ones this lab's studies already use (Michael 2026-12-25).
  const deptChoices = useMemo(() => departmentChoices(DEPARTMENTS, studies, dept), [studies, dept]);

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h2 className="font-serif text-xl font-bold" style={{ color: "#01696F" }}>Staffing Studies</h2>
          <p className="text-sm text-muted-foreground mt-1">By-hour data collection and demand analysis</p>
        </div>
        <Button size="sm" onClick={() => setShowCreate(true)} disabled={readOnly} style={{ backgroundColor: "#01696F" }}>
          <Plus size={14} className="mr-1.5" />New Study
        </Button>
      </div>

      {studies.length === 0 ? (
        <div className="text-center py-12">
          <Grid3X3 size={40} className="mx-auto text-muted-foreground mb-4" />
          <p className="text-muted-foreground mb-4">No staffing studies yet. Create one to get started.</p>
          <Button onClick={() => setShowCreate(true)} disabled={readOnly} style={{ backgroundColor: "#01696F" }}>
            <Plus size={14} className="mr-1.5" />New Study
          </Button>
        </div>
      ) : (
        <div className="grid gap-3">
          {studies.map(s => (
            <Card key={s.id} className="cursor-pointer hover:border-[#01696F]/40 transition-colors" onClick={() => onSelect(s)}>
              <CardContent className="flex items-center justify-between py-4">
                <div>
                  <div className="font-medium">{s.name}</div>
                  <div className="text-xs text-muted-foreground">{s.department} - {s.status === "active" ? "In Progress" : "Complete"}{s.start_date ? ` - Started ${s.start_date}` : ""}</div>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${s.status === "complete" ? "bg-emerald-500/10 text-emerald-600" : "bg-amber-500/10 text-amber-600"}`}>
                    {s.status === "complete" ? "Complete" : "Active"}
                  </span>
                  <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={e => { e.stopPropagation(); setDeleteTarget(s); }} data-fn="delete" disabled={readOnly}>
                    <Trash2 size={13} />
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>New Staffing Study</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>Study Name</Label>
              <Input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Core Lab Q1 Analysis" />
            </div>
            <div className="space-y-1.5">
              <Label>Department</Label>
              <DepartmentSelect choices={deptChoices} value={dept} onChange={setDept} testId="study-department"
                note="Creating this study adds the department for everyone in your lab." />
            </div>
            <div className="space-y-1.5">
              <Label>Start Date</Label>
              <Input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowCreate(false)}>Cancel</Button>
              <Button disabled={!name.trim() || !dept.trim()} onClick={() => { onCreate(name, dept, startDate); setShowCreate(false); setName(""); }} style={{ backgroundColor: "#01696F" }} data-testid="study-create">Create</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleteTarget} onOpenChange={() => setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete study?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget ? `Delete "${deleteTarget.name}" and all associated data? This cannot be undone.` : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (deleteTarget) onDelete(deleteTarget); setDeleteTarget(null); }} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ── Data Grid (Week/Staffing) ───────────────────────────────────────────────
function DataGrid({ studyId, data, onSave, readOnly, weekNum, metricTypes, allData }: {
  studyId: number;
  data: HourlyDataItem[];
  onSave: (items: Omit<HourlyDataItem, "id" | "study_id" | "created_at">[]) => void;
  readOnly: boolean;
  weekNum: number;
  metricTypes: string[];
  allData: HourlyDataItem[];
}) {
  const [grid, setGrid] = useState<Record<string, number>>({});
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const g: Record<string, number> = {};
    for (const d of data) {
      g[`${d.metric_type}-${d.day_of_week}-${d.hour_slot}`] = d.value;
    }
    setGrid(g);
  }, [data]);

  const handleChange = useCallback((mt: string, day: number, hour: number, val: string) => {
    const num = val === "" ? 0 : parseFloat(val);
    const key = `${mt}-${day}-${hour}`;
    setGrid(prev => ({ ...prev, [key]: num }));

    // Debounced save
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      const items: Omit<HourlyDataItem, "id" | "study_id" | "created_at">[] = [];
      setGrid(current => {
        for (const [k, v] of Object.entries(current)) {
          const [mt2, d, h] = k.split("-");
          items.push({ week_number: weekNum, day_of_week: parseInt(d), hour_slot: parseInt(h), metric_type: mt2, value: v });
        }
        return current;
      });
      if (items.length > 0) onSave(items);
    }, 1500);
  }, [weekNum, onSave]);

  // Compute outliers: check if this cell deviates >50% from avg of other weeks
  const getOutlierFlag = useCallback((mt: string, day: number, hour: number): boolean => {
    const thisVal = grid[`${mt}-${day}-${hour}`] ?? 0;
    if (thisVal === 0) return false;
    const otherWeekVals = allData
      .filter(d => d.metric_type === mt && d.day_of_week === day && d.hour_slot === hour && d.week_number !== weekNum)
      .map(d => d.value);
    if (otherWeekVals.length < 2) return false;
    const avg = otherWeekVals.reduce((s, v) => s + v, 0) / otherWeekVals.length;
    if (avg === 0) return thisVal > 0;
    return Math.abs(thisVal - avg) / avg > 0.5;
  }, [grid, allData, weekNum]);

  return (
    <div className="space-y-6">
      {metricTypes.map(mt => (
        <div key={mt}>
          <h3 className="text-sm font-semibold mb-2 capitalize">
            {mt === "received" ? "Samples Received" : mt === "verified" ? "Samples Verified" : "Staff on Duty"}
          </h3>
          <div className="overflow-x-auto">
            <table className="text-xs w-full border-collapse">
              <thead>
                <tr>
                  <th className="px-2 py-1 text-left font-medium border" style={{ backgroundColor: "#01696F10" }}>Hour</th>
                  {DAY_NAMES.map((d, i) => (
                    <th key={i} className="px-2 py-1 text-center font-medium border min-w-[70px]" style={{ backgroundColor: "#01696F10" }}>{d}</th>
                  ))}
                  <th className="px-2 py-1 text-center font-medium border" style={{ backgroundColor: "#01696F10" }}>Total</th>
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: 24 }, (_, h) => {
                  const rowTotal = DAY_NAMES.reduce((s, _, d) => s + (grid[`${mt}-${d}-${h}`] ?? 0), 0);
                  return (
                    <tr key={h}>
                      <td className="px-2 py-0.5 border text-muted-foreground whitespace-nowrap">{hourLabel(h)}</td>
                      {DAY_NAMES.map((_, d) => {
                        const val = grid[`${mt}-${d}-${h}`] ?? 0;
                        const isOutlier = getOutlierFlag(mt, d, h);
                        return (
                          <td key={d} className={`border p-0 ${isOutlier ? "bg-yellow-100 dark:bg-yellow-900/30" : ""}`}>
                            <DecimalInput
                              className="w-full !h-auto rounded-none shadow-none px-1.5 py-0.5 text-center bg-transparent border-none outline-none text-xs [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                              value={val || NaN}
                              onChangeNumber={(n) => handleChange(mt, d, h, Number.isNaN(n) ? "" : String(n))}
                              fallback={NaN}
                              disabled={readOnly}
                              min={0}
                            />
                          </td>
                        );
                      })}
                      <td className="px-2 py-0.5 border text-center font-medium">{rowTotal || ""}</td>
                    </tr>
                  );
                })}
                <tr className="font-medium" style={{ backgroundColor: "#01696F10" }}>
                  <td className="px-2 py-1 border">Total</td>
                  {DAY_NAMES.map((_, d) => {
                    const colTotal = Array.from({ length: 24 }, (_, h) => grid[`${mt}-${d}-${h}`] ?? 0).reduce((s, v) => s + v, 0);
                    return <td key={d} className="px-2 py-1 border text-center">{colTotal || ""}</td>;
                  })}
                  <td className="px-2 py-1 border text-center">
                    {Object.entries(grid).filter(([k]) => k.startsWith(`${mt}-`)).reduce((s, [, v]) => s + v, 0) || ""}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Heatmap Component ───────────────────────────────────────────────────────
function Heatmap({ data, title }: { data: number[][]; title: string }) {
  const maxVal = Math.max(1, ...data.flat());
  return (
    <div>
      <h3 className="text-sm font-semibold mb-2">{title}</h3>
      <div className="overflow-x-auto">
        <table className="text-xs border-collapse">
          <thead>
            <tr>
              <th className="px-2 py-1 text-left border">Hour</th>
              {DAY_NAMES.map(d => <th key={d} className="px-2 py-1 text-center border min-w-[60px]">{d}</th>)}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: 24 }, (_, h) => (
              <tr key={h}>
                <td className="px-2 py-0.5 border text-muted-foreground whitespace-nowrap">{hourLabel(h)}</td>
                {DAY_NAMES.map((_, d) => {
                  const val = data[h]?.[d] ?? 0;
                  const intensity = val / maxVal;
                  const bg = `rgba(1, 105, 111, ${intensity * 0.8})`;
                  return (
                    <td key={d} className="border text-center px-2 py-0.5" style={{ backgroundColor: bg, color: intensity > 0.5 ? "white" : "inherit" }}>
                      {val > 0 ? val.toFixed(0) : ""}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── Analysis View ───────────────────────────────────────────────────────────
function AnalysisView({ data, studyName }: { data: HourlyDataItem[]; studyName: string }) {
  const [throughputRate, setThroughputRate] = useState<number>(20);

  // Compute averages
  const avgReceived = useMemo(() => {
    const grid: number[][] = Array.from({ length: 24 }, () => Array(7).fill(0));
    const counts: number[][] = Array.from({ length: 24 }, () => Array(7).fill(0));
    for (const d of data) {
      if (d.metric_type === "received") {
        grid[d.hour_slot][d.day_of_week] += d.value;
        counts[d.hour_slot][d.day_of_week]++;
      }
    }
    return grid.map((row, h) => row.map((val, d) => counts[h][d] > 0 ? val / counts[h][d] : 0));
  }, [data]);

  const avgVerified = useMemo(() => {
    const grid: number[][] = Array.from({ length: 24 }, () => Array(7).fill(0));
    const counts: number[][] = Array.from({ length: 24 }, () => Array(7).fill(0));
    for (const d of data) {
      if (d.metric_type === "verified") {
        grid[d.hour_slot][d.day_of_week] += d.value;
        counts[d.hour_slot][d.day_of_week]++;
      }
    }
    return grid.map((row, h) => row.map((val, d) => counts[h][d] > 0 ? val / counts[h][d] : 0));
  }, [data]);

  const staffGrid = useMemo(() => {
    const grid: number[][] = Array.from({ length: 24 }, () => Array(7).fill(0));
    for (const d of data) {
      if (d.metric_type === "staffing") {
        grid[d.hour_slot][d.day_of_week] = d.value;
      }
    }
    return grid;
  }, [data]);

  // Summary stats
  const stats = useMemo(() => {
    const allReceived = avgReceived.flat();
    const totalWeekly = allReceived.reduce((s, v) => s + v, 0);
    let peakHour = 0, peakVal = 0, lowHour = 0, lowVal = Infinity;
    const hourTotals = Array(24).fill(0);
    const dayTotals = Array(7).fill(0);
    for (let h = 0; h < 24; h++) {
      for (let d = 0; d < 7; d++) {
        hourTotals[h] += avgReceived[h][d];
        dayTotals[d] += avgReceived[h][d];
      }
      if (hourTotals[h] > peakVal) { peakVal = hourTotals[h]; peakHour = h; }
      if (hourTotals[h] < lowVal && hourTotals[h] > 0) { lowVal = hourTotals[h]; lowHour = h; }
    }
    const peakDay = dayTotals.indexOf(Math.max(...dayTotals));
    const avgDaily = totalWeekly / 7;
    return { totalWeekly, peakHour, lowHour, peakDay, avgDaily };
  }, [avgReceived]);

  // FTE staffing recommendation: volume / throughput rate.
  // A floor of 1 reflects that a shift always has at least one tech on duty
  // to receive specimens; the math is allowed to return exactly 1 when low
  // volume genuinely warrants a single-person staffing model (eg, overnight
  // on a weekend, on-call coverage). The director adjusts upward as needed
  // for safety, blood-bank witness, or competency-oversight requirements.
  const fteGrid = useMemo(() => {
    const rate = throughputRate > 0 ? throughputRate : 20;
    return avgReceived.map(row => row.map(val => Math.max(1, Math.ceil(val / rate))));
  }, [avgReceived, throughputRate]);

  return (
    <div className="space-y-8">
      {/* Summary Stats */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <Card><CardContent className="pt-4 text-center">
          <div className="text-xs text-muted-foreground">Weekly Volume</div>
          <div className="text-xl font-bold font-mono" style={{ color: "#01696F" }}>{stats.totalWeekly.toFixed(0)}</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4 text-center">
          <div className="text-xs text-muted-foreground">Peak Hour</div>
          <div className="text-xl font-bold font-mono" style={{ color: "#01696F" }}>{hourLabel(stats.peakHour)}</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4 text-center">
          <div className="text-xs text-muted-foreground">Lowest Hour</div>
          <div className="text-xl font-bold font-mono" style={{ color: "#01696F" }}>{hourLabel(stats.lowHour)}</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4 text-center">
          <div className="text-xs text-muted-foreground">Peak Day</div>
          <div className="text-xl font-bold font-mono" style={{ color: "#01696F" }}>{DAY_NAMES[stats.peakDay]}</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4 text-center">
          <div className="text-xs text-muted-foreground">Avg Daily</div>
          <div className="text-xl font-bold font-mono" style={{ color: "#01696F" }}>{stats.avgDaily.toFixed(0)}</div>
        </CardContent></Card>
      </div>

      {/* Heatmaps */}
      <Heatmap data={avgVerified} title="Average Samples Verified (Heatmap)" />

      {/* Staffing vs Demand */}
      <div>
        <h3 className="text-sm font-semibold mb-2">Staffing vs Demand Comparison</h3>
        <div className="overflow-x-auto">
          <table className="text-xs border-collapse w-full">
            <thead>
              <tr>
                <th className="px-2 py-1 text-left border" style={{ backgroundColor: "#01696F10" }}>Hour</th>
                {DAY_NAMES.map(d => (
                  <th key={d} className="px-2 py-1 text-center border min-w-[90px]" style={{ backgroundColor: "#01696F10" }}>{d}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: 24 }, (_, h) => (
                <tr key={h}>
                  <td className="px-2 py-0.5 border text-muted-foreground whitespace-nowrap">{hourLabel(h)}</td>
                  {DAY_NAMES.map((_, d) => {
                    const verified = avgVerified[h][d];
                    const staff = staffGrid[h][d];
                    const perStaff = staff > 0 ? (verified / staff).toFixed(1) : "-";
                    let bg = "";
                    if (staff > 0 && verified > 0) {
                      const ratio = verified / staff;
                      if (ratio > 20) bg = "bg-red-100 dark:bg-red-900/30"; // understaffed
                      else if (ratio < 5 && staff > 1) bg = "bg-blue-100 dark:bg-blue-900/30"; // overstaffed
                    }
                    return (
                      <td key={d} className={`px-1 py-0.5 border text-center ${bg}`}>
                        <div className="text-[10px] text-muted-foreground">{verified > 0 ? verified.toFixed(0) : "-"} / {staff || "-"}</div>
                        <div className="font-medium">{perStaff}</div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex gap-4 mt-2 text-xs">
          <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-red-100 border" /> Understaffed (high demand)</span>
          <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-blue-100 border" /> Overstaffed (low demand)</span>
        </div>
      </div>

      {/* Specimen Demand by Hour */}
      <Heatmap data={avgReceived} title="Specimen Demand by Hour (Average Volume)" />

      {/* FTE Staffing Recommendation */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold">Recommended Staffing (FTEs)</h3>
          <div className="flex items-center gap-2">
            <label className="text-xs text-muted-foreground whitespace-nowrap">Throughput rate:</label>
            <DecimalInput
              className="w-16 px-2 py-1 text-xs border rounded text-center [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
              value={throughputRate}
              onChangeNumber={(n) => { if (n > 0) setThroughputRate(n); }}
              fallback={throughputRate}
              min={1}
              max={200}
            />
            <span className="text-xs text-muted-foreground whitespace-nowrap">specimens / tech / hour</span>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="text-xs border-collapse">
            <thead>
              <tr>
                <th className="px-2 py-1 text-left border" style={{ backgroundColor: "#01696F10" }}>Hour</th>
                {DAY_NAMES.map(d => <th key={d} className="px-2 py-1 text-center border min-w-[60px]" style={{ backgroundColor: "#01696F10" }}>{d}</th>)}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: 24 }, (_, h) => (
                <tr key={h}>
                  <td className="px-2 py-0.5 border text-muted-foreground whitespace-nowrap">{hourLabel(h)}</td>
                  {DAY_NAMES.map((_, d) => {
                    const fte = fteGrid[h][d];
                    const curr = staffGrid[h][d];
                    const diff = fte - curr;
                    return (
                      <td key={d} className={`border text-center px-2 py-0.5 ${curr > 0 && diff > 0 ? "bg-red-50 dark:bg-red-900/20" : curr > 0 && diff < 0 ? "bg-emerald-50 dark:bg-emerald-900/20" : ""}`}>
                        {fte > 0 ? fte : ""}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex gap-4 mt-2 text-xs">
          <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-red-50 border" /> More staff needed than currently scheduled</span>
          <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-emerald-50 border" /> Fewer staff needed than currently scheduled</span>
        </div>
        <p className="text-xs text-muted-foreground mt-2">FTE = max(1, ceil(specimens per hour / throughput rate)). One tech is appropriate during genuine low-volume hours; the director adjusts upward as needed for blood-bank witness, critical-result coverage, or competency oversight. Adjust the throughput rate to match your department's processing capacity.</p>
      </div>
    </div>
  );
}

// ── Wave D3: staffing-adequacy determination ───────────────────────────────
// The hour-by-hour analysis shows where capacity meets demand; this panel
// captures the laboratory director (or designee) determination that staffing
// is adequate for the volume and complexity, per 42 CFR 493.1445(e)(11). A gap
// determination requires a documented plan to close it.
function AdequacyPanel({ study, readOnly, onAttested }: {
  study: StaffingStudy; readOnly: boolean; onAttested: (updated: StaffingStudy) => void;
}) {
  const { toast } = useToast();
  const [determination, setDetermination] = useState<string>(study.adequacy_determination || "adequate");
  const [note, setNote] = useState(study.adequacy_note || "");
  const [attestedBy, setAttestedBy] = useState(study.adequacy_attested_by || "");
  const [attestedTitle, setAttestedTitle] = useState(study.adequacy_attested_title || "Laboratory Director");
  const [busy, setBusy] = useState(false);
  const attested = !!study.adequacy_attested_at;

  async function submit(clear = false) {
    // #15: a gap determination is only defensible with a documented plan to close
    // it (see 42 CFR staffing-sufficiency intent). Enforce the "Required" the note
    // placeholder promises rather than accepting an empty gap attestation.
    if (!clear && determination === "gap_identified" && !note.trim()) {
      toast({
        title: "Plan required",
        description: "A gap determination must document the gap (hours, department) and the plan to close it (added FTE, schedule change, cross-training).",
        variant: "destructive",
      });
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`${API_BASE}/api/staffing-studies/${study.id}/attest-adequacy`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify(clear ? { clear: true } : { determination, note, attested_by: attestedBy, attested_title: attestedTitle }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) { onAttested(data); toast({ title: clear ? "Determination cleared" : "Staffing adequacy recorded" }); }
      else toast({ title: "Could not save", description: data.error || "Try again.", variant: "destructive" });
    } finally { setBusy(false); }
  }

  return (
    <Card>
      <CardHeader className="py-3 px-4 border-b">
        <CardTitle className="text-base font-semibold">Staffing adequacy determination</CardTitle>
      </CardHeader>
      <CardContent className="p-4 space-y-3">
        <p className="text-xs text-muted-foreground">
          The workload analysis above is the evidence. A surveyor wants the laboratory director or designee determination that staffing is adequate for the volume and complexity of testing, per 42 CFR 493.1445(e)(11) (moderate complexity: 493.1407(e)(10)). Record it here.
        </p>
        {attested && (
          <div className={`rounded-md border p-3 text-sm ${study.adequacy_determination === "adequate" ? "border-emerald-300 bg-emerald-50 dark:bg-emerald-950/20" : "border-amber-300 bg-amber-50 dark:bg-amber-950/20"}`}>
            <div className="font-medium">
              {study.adequacy_determination === "adequate" ? "Staffing determined adequate" : "Gap identified"}
              {" "}by {study.adequacy_attested_by}{study.adequacy_attested_title ? `, ${study.adequacy_attested_title}` : ""} on {labDayOf(study.adequacy_attested_at)}
            </div>
            {study.adequacy_note && <div className="text-xs mt-1">{study.adequacy_note}</div>}
          </div>
        )}
        {!readOnly && (
          <div className="space-y-3">
            <div className="flex gap-4 text-sm">
              <label className="flex items-center gap-1.5">
                <input type="radio" name="adq" checked={determination === "adequate"} onChange={() => setDetermination("adequate")} />
                Staffing is adequate
              </label>
              <label className="flex items-center gap-1.5">
                <input type="radio" name="adq" checked={determination === "gap_identified"} onChange={() => setDetermination("gap_identified")} />
                Gap identified
              </label>
            </div>
            <textarea
              className="w-full rounded-md border bg-background px-3 py-2 text-sm min-h-[60px]"
              value={note}
              onChange={e => setNote(e.target.value)}
              placeholder={determination === "gap_identified" ? "Required: describe the gap (hours, department) and the plan to close it (added FTE, schedule change, cross-training)." : "Optional: basis for the adequacy determination."}
            />
            <div className="grid grid-cols-2 gap-3">
              <input className="rounded-md border bg-background px-3 py-2 text-sm" value={attestedBy} onChange={e => setAttestedBy(e.target.value)} placeholder="Director or designee name" />
              <input className="rounded-md border bg-background px-3 py-2 text-sm" value={attestedTitle} onChange={e => setAttestedTitle(e.target.value)} placeholder="Title" />
            </div>
            <div className="flex gap-2">
              <Button size="sm" disabled={busy || !attestedBy.trim()} onClick={() => submit(false)} style={{ backgroundColor: "#01696F" }}>
                {attested ? "Update determination" : "Record determination"}
              </Button>
              {attested && <Button size="sm" variant="outline" disabled={busy} onClick={() => submit(true)}>Clear</Button>}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ── Main Page Component ─────────────────────────────────────────────────────
export default function VeritaShiftPage() {
  const { user, isLoggedIn } = useAuth();
  const readOnly = useIsReadOnly("veritabench");
  const { toast } = useToast();
  const [studies, setStudies] = useState<StaffingStudy[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [detailError, setDetailError] = useState(false);
  const [selectedStudy, setSelectedStudy] = useState<StaffingStudy | null>(null);
  const [studyData, setStudyData] = useState<HourlyDataItem[]>([]);
  const [activeTab, setActiveTab] = useState<string>("week1");

  const hasPlanAccess = user && ["annual", "professional", "lab", "complete", "veritamap", "veritascan", "veritacomp", "waived", "clinic", "community", "hospital", "large_hospital", "enterprise"].includes(user.plan);

  // Active lab for scoping staffing studies (see VeritaPacePage for rationale).
  const activeLabIdFromUrl = useActiveLabId();
  const { data: memberships } = useMemberships();
  const labId = activeLabIdFromUrl ?? pickCurrentMembership(memberships, null)?.labId ?? null; // BUG-041
  const labQ = labId != null ? `?labId=${labId}` : "";

  // Staffing grid (leverage chain, Phase 3): the shift build that produces the FTE need.
  const [gridLines, setGridLines] = useState<Array<{ label: string; role: string; hours_per_shift: string; days_per_week: string }>>([]);
  const [gridHoursPerFte, setGridHoursPerFte] = useState<number>(2080);
  const [gridSaving, setGridSaving] = useState(false);
  const gridComputed = useMemo(() => {
    const lines = gridLines.map((l) => ({ hoursPerShift: parseFloat(l.hours_per_shift) || 0, daysPerWeek: parseFloat(l.days_per_week) || 0 }));
    return staffingGridFte(lines, gridHoursPerFte);
  }, [gridLines, gridHoursPerFte]);
  const updateGridLine = (i: number, field: string, val: string) => setGridLines((ls) => ls.map((l, idx) => (idx === i ? { ...l, [field]: val } : l)));
  const addGridLine = () => setGridLines((ls) => [...ls, { label: "", role: "", hours_per_shift: "", days_per_week: "" }]);
  const removeGridLine = (i: number) => setGridLines((ls) => ls.filter((_, idx) => idx !== i));

  async function loadGrid() {
    try {
      const res = await fetch(`${API_BASE}/api/staffing-grid${labQ}`, { headers: authHeaders() });
      if (!res.ok) { setLoadError(true); return; }
      const d = await res.json();
      setGridHoursPerFte(d.hoursPerFteYear ?? 2080);
      setGridLines((d.lines || []).map((l: any) => ({
        label: l.label ?? "", role: l.role ?? "",
        hours_per_shift: l.hours_per_shift != null ? String(l.hours_per_shift) : "",
        days_per_week: l.days_per_week != null ? String(l.days_per_week) : "",
      })));
    } catch { setLoadError(true); }
  }

  async function saveGrid() {
    setGridSaving(true);
    try {
      const lines = gridLines
        .filter((l) => l.label || l.hours_per_shift || l.days_per_week)
        .map((l) => ({ label: l.label || null, role: l.role || null, hours_per_shift: l.hours_per_shift ? parseFloat(l.hours_per_shift) : 0, days_per_week: l.days_per_week ? parseFloat(l.days_per_week) : 0 }));
      const res = await fetch(`${API_BASE}/api/staffing-grid${labQ}`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ lines }),
      });
      if (res.ok) { const d = await res.json(); toast({ title: "Staffing grid saved", description: `Model FTE need: ${(d.fteNeed ?? 0).toFixed(1)} FTE` }); }
      else { const e = await res.json(); toast({ title: "Error", description: e.error, variant: "destructive" }); }
    } catch { toast({ title: "Save failed", variant: "destructive" }); }
    finally { setGridSaving(false); }
  }

  async function loadStudies() {
    try {
      const res = await fetch(`${API_BASE}/api/staffing-studies${labQ}`, { headers: authHeaders() });
      if (res.ok) setStudies(await res.json());
      else setLoadError(true);
    } catch { setLoadError(true); } finally { setLoading(false); }
  }

  async function loadStudyData(id: number) {
    setDetailError(false);
    try {
      const res = await fetch(`${API_BASE}/api/staffing-studies/${id}`, { headers: authHeaders() });
      if (res.ok) {
        const result = await res.json();
        setStudyData(result.data || []);
      } else { setDetailError(true); }
    } catch { setDetailError(true); }
  }

  function retryList() {
    setLoadError(false);
    setLoading(true);
    loadStudies();
    loadGrid();
  }

  useEffect(() => {
    if (isLoggedIn && hasPlanAccess) { setLoadError(false); loadStudies(); loadGrid(); }
    else setLoading(false);
  }, [isLoggedIn, hasPlanAccess, labId]);

  useEffect(() => {
    if (selectedStudy) loadStudyData(selectedStudy.id);
  }, [selectedStudy]);

  async function handleCreate(name: string, dept: string, startDate: string) {
    try {
      const res = await fetch(`${API_BASE}/api/staffing-studies${labQ}`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ name, department: dept, start_date: startDate || null }),
      });
      if (res.ok) { toast({ title: "Study created" }); loadStudies(); }
      else { const e = await res.json().catch(() => ({})); toast({ title: "Create failed", description: e.error, variant: "destructive" }); }
    } catch { toast({ title: "Create failed", variant: "destructive" }); }
  }

  async function handleDelete(s: StaffingStudy) {
    try {
      const res = await fetch(`${API_BASE}/api/staffing-studies/${s.id}`, { method: "DELETE", headers: authHeaders() });
      if (res.ok) {
        toast({ title: "Study deleted" });
        if (selectedStudy?.id === s.id) { setSelectedStudy(null); setStudyData([]); }
        loadStudies();
      } else { const e = await res.json().catch(() => ({})); toast({ title: "Delete failed", description: e.error, variant: "destructive" }); }
    } catch { toast({ title: "Delete failed", variant: "destructive" }); }
  }

  async function handleSaveData(items: Omit<HourlyDataItem, "id" | "study_id" | "created_at">[]) {
    if (!selectedStudy) return;
    // #4: the by-hour grid autosaves silently. If the POST fails and we swallow it,
    // the tech's typed values look saved (they are still on screen) but are lost on
    // reload. Surface the failure and do NOT reload stale server data over the
    // unsaved entries, so the values stay on screen for another autosave attempt.
    try {
      const res = await fetch(`${API_BASE}/api/staffing-studies/${selectedStudy.id}/data`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify(items),
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        toast({ title: "Autosave failed", description: e.error || "Your latest entries are not saved yet. Check your connection; they remain on screen to retry.", variant: "destructive" });
        return;
      }
    } catch {
      toast({ title: "Autosave failed", description: "Network error. Your latest entries are not saved yet; they remain on screen to retry.", variant: "destructive" });
      return;
    }
    // Only refresh from the server after a confirmed successful save.
    loadStudyData(selectedStudy.id);
  }

  async function handleExport() {
    if (!selectedStudy) return;
    try {
      const res = await fetch(`${API_BASE}/api/staffing-studies/${selectedStudy.id}/export`, { headers: authHeaders() });
      if (res.ok) {
        const blob = await res.blob();
        saveAs(blob, `Staffing-Analysis_${selectedStudy.name.replace(/[^a-zA-Z0-9]/g, "_")}.xlsx`);
      } else {
        const e = await res.json().catch(() => ({}));
        toast({ title: "Export failed", description: e.error, variant: "destructive" });
      }
    } catch { toast({ title: "Export failed", variant: "destructive" }); }
  }

  // Auth gates
  if (!isLoggedIn) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center text-center px-4">
        <Lock size={40} className="text-muted-foreground mb-4" />
        <h2 className="font-serif text-2xl font-bold mb-2">Sign in to access VeritaShift™</h2>
        <div className="flex flex-wrap gap-3 justify-center">
          <Button asChild><Link href="/login">Sign in</Link></Button>
          <Button asChild variant="outline"><Link href="/demo/operations">See the operations demo</Link></Button>
        </div>
      </div>
    );
  }
  if (!hasPlanAccess) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center text-center px-4">
        <Users size={40} className="text-muted-foreground mb-4" />
        <h2 className="font-serif text-2xl font-bold mb-2">Upgrade to access VeritaShift™</h2>
        <p className="text-muted-foreground mb-6 max-w-md">VeritaShift{"\u2122"} is included in all VeritaAssure{"\u00AE"} suite plans. Subscribe to get started.</p>
        <Button asChild style={{ backgroundColor: "#01696F" }}><Link href="/pricing">View Plans</Link></Button>
      </div>
    );
  }

  // Study detail view
  if (selectedStudy) {
    const weekTabs = ["week1", "week2", "week3", "week4", "week5", "week6", "staffing", "analysis"];
    const weekLabels = ["Week 1", "Week 2", "Week 3", "Week 4", "Week 5", "Week 6", "Staffing", "Analysis"];

    const weekData = (wk: number) => studyData.filter(d => d.week_number === wk);
    const staffData = studyData.filter(d => d.metric_type === "staffing");

    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8">
        {/* Header */}
        <div className="flex items-center gap-3 mb-6">
          <Button variant="ghost" size="icon" onClick={() => { setSelectedStudy(null); setStudyData([]); setActiveTab("week1"); }}>
            <ArrowLeft size={16} />
          </Button>
          <div className="flex-1">
            <h1 className="font-serif text-xl font-bold" style={{ color: "#01696F" }}>{selectedStudy.name}</h1>
            <p className="text-xs text-muted-foreground">{selectedStudy.department} - {selectedStudy.status}</p>
          </div>
          <Button variant="outline" size="sm" onClick={handleExport} data-fn="export"><FileDown size={14} className="mr-1.5" />Export</Button>
        </div>

        {/* #17: a failed detail load must not render as a study with no data. */}
        {detailError && (
          <div role="alert" className="mb-6 flex items-center justify-between gap-3 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">
            <span>Couldn't load this study's hourly data. The grids below may be incomplete; this is a load error, not empty data.</span>
            <Button variant="outline" size="sm" onClick={() => loadStudyData(selectedStudy.id)} className="border-red-300 text-red-800 hover:bg-red-100 shrink-0">Retry</Button>
          </div>
        )}

        {/* Tabs */}
        <div className="flex gap-0.5 mb-6 overflow-x-auto border-b">
          {weekTabs.map((t, i) => (
            <button key={t} onClick={() => setActiveTab(t)} className={`px-3 py-2 text-xs font-medium border-b-2 whitespace-nowrap transition-colors ${activeTab === t ? "border-[#01696F] text-[#01696F]" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
              {weekLabels[i]}
            </button>
          ))}
        </div>

        {/* Tab Content */}
        {activeTab.startsWith("week") && activeTab !== "analysis" && (
          <DataGrid
            studyId={selectedStudy.id}
            data={weekData(parseInt(activeTab.replace("week", "")))}
            onSave={handleSaveData}
            readOnly={readOnly}
            weekNum={parseInt(activeTab.replace("week", ""))}
            metricTypes={["received", "verified"]}
            allData={studyData}
          />
        )}

        {activeTab === "staffing" && (
          <DataGrid
            studyId={selectedStudy.id}
            data={staffData}
            onSave={(items) => handleSaveData(items.map(i => ({ ...i, week_number: 0 })))}
            readOnly={readOnly}
            weekNum={0}
            metricTypes={["staffing"]}
            allData={studyData}
          />
        )}

        {activeTab === "analysis" && (
          <div className="space-y-6">
            <AnalysisView data={studyData} studyName={selectedStudy.name} />
            <AdequacyPanel
              study={selectedStudy}
              readOnly={readOnly}
              onAttested={(updated) => { setSelectedStudy(updated); loadStudies(); }}
            />
          </div>
        )}
      </div>
    );
  }

  // Study list view
  // #3/#20: a load in progress or a failed load must not render as an empty
  // workspace ("No staffing studies yet").
  if (loading) {
    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8">
        <div className="text-center py-16 text-muted-foreground">Loading...</div>
      </div>
    );
  }
  if (loadError) {
    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8">
        <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">
          <span>Couldn't load staffing studies. This may be a permissions or connection issue, not an empty workspace. Your saved studies are not affected.</span>
          <Button variant="outline" size="sm" onClick={retryList} className="border-red-300 text-red-800 hover:bg-red-100 shrink-0">Retry</Button>
        </div>
      </div>
    );
  }
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8">
      {/* Staffing Grid (leverage chain, Phase 3) */}
      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="text-base">Staffing Grid</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-xs text-muted-foreground mb-3">
            The shift build that produces the FTE need fed into the VeritaPace forecast. Hours per shift x days per week = weekly hours; total / {(gridHoursPerFte / 52).toFixed(0)} hr per FTE.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground border-b">
                  <th className="py-1 pr-2">Position</th>
                  <th className="pr-2">Role</th>
                  <th className="pr-2 text-right">Hr/shift</th>
                  <th className="pr-2 text-right">Days/wk</th>
                  <th className="pr-2 text-right">Weekly</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {gridLines.map((l, i) => {
                  const wk = (parseFloat(l.hours_per_shift) || 0) * (parseFloat(l.days_per_week) || 0);
                  return (
                    <tr key={i} className="border-b border-muted/60">
                      <td className="py-1 pr-2"><Input className="h-8" value={l.label} onChange={e => updateGridLine(i, "label", e.target.value)} disabled={readOnly} placeholder="DS Tech" /></td>
                      <td className="pr-2"><Input className="h-8 w-24" value={l.role} onChange={e => updateGridLine(i, "role", e.target.value)} disabled={readOnly} placeholder="Tech" /></td>
                      <td className="pr-2"><Input className="h-8 w-16 text-right" type="text" inputMode="decimal" value={l.hours_per_shift} onChange={e => updateGridLine(i, "hours_per_shift", e.target.value)} disabled={readOnly} /></td>
                      <td className="pr-2"><Input className="h-8 w-16 text-right" type="text" inputMode="decimal" value={l.days_per_week} onChange={e => updateGridLine(i, "days_per_week", e.target.value)} disabled={readOnly} /></td>
                      <td className="pr-2 text-right font-mono">{wk || 0}</td>
                      <td><Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => removeGridLine(i)} disabled={readOnly}><Trash2 size={13} /></Button></td>
                    </tr>
                  );
                })}
                {gridLines.length === 0 && (
                  <tr><td colSpan={6} className="py-4 text-center text-xs text-muted-foreground">No positions yet. Add the shifts that staff the lab to compute the FTE need.</td></tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 mt-3">
            <Button variant="outline" size="sm" onClick={addGridLine} disabled={readOnly}><Plus size={14} className="mr-1" />Add position</Button>
            <div className="flex items-center gap-4">
              <span className="text-sm text-muted-foreground">Total: <span className="font-mono font-semibold text-foreground">{gridComputed.weeklyHours.toLocaleString()} hr/wk</span></span>
              <span className="text-sm">Model FTE need: <span className="font-mono font-bold" style={{ color: "#01696F" }}>{gridComputed.fteNeed.toFixed(1)} FTE</span></span>
              <Button size="sm" onClick={saveGrid} disabled={readOnly || gridSaving} style={{ backgroundColor: "#01696F" }}>{gridSaving ? "Saving..." : "Save grid"}</Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <StudyListView
        studies={studies}
        onSelect={setSelectedStudy}
        onCreate={handleCreate}
        onDelete={handleDelete}
        readOnly={readOnly}
      />
    </div>
  );
}
