import { useState, useEffect } from "react";
import { labTodayIso } from "@/lib/labDate";
import { Link } from "wouter";
import { useAuth } from "@/components/AuthContext";
import { useIsReadOnly, useCanRecord } from "@/components/SubscriptionBanner";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useLabRoute } from "@/hooks/useLabRoute";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { AlertTriangle, CheckCircle2, Lock, FlaskConical, LineChart, ClipboardCheck } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { ModuleHowToCard } from "@/components/ModuleHowToCard";
import { RunOrigin, type ApiOrigin } from "@/components/qcimport/importShared";
import { useStaffOwnScope } from "@/hooks/useStaffLogin";
import { CORRECTION_EFFECT, CORRECTION_REASON_MAX, VALUE_SHEET_LABEL, VALUE_SHEET_MAX, valueSheetLine } from "@shared/qcValueSheet";

interface ControlLot {
  id: number;
  analyte: string;
  level: string;
  lot_number: string;
  manufacturer: string | null;
  mfr_mean: number;
  mfr_sd: number;
  mfr_sd_interval: number;
  mfr_range_low: number | null;
  mfr_range_high: number | null;
  // QCVS: the manufacturer value sheet the numbers came from, as printed on the insert. Empty: not recorded.
  mfr_value_source?: string | null;
  expiration_date: string | null;
  opened_date: string | null;
  // Date the lot was taken out of use (stamped on retire or changeover; St. Charles REQ-067).
  out_of_use_date?: string | null;
  status: string;
  prior_lot_id: number | null;
  created_at: string;
  // The mean/SD that judges this lot's runs (server/qcBasis.ts): the lab's own
  // established values, or the manufacturer's while the lab is establishing.
  // The chart and the Westgard rules both use it.
  basis?: QcBasis | null;
}

// A lot's manufacturer values, as GET/POST .../qc/control-lots/:id/manufacturer-values give them (QCVS; server/qcLotValueSheet.ts).
interface MfrValuesRow {
  id: number;
  analyte: string;
  level: string;
  lot_number: string;
  status: string;
  mfr_mean: number | null;
  mfr_sd: number | null;
  mfr_sd_interval: number | null;
  mfr_range_low: number | null;
  mfr_range_high: number | null;
  mfr_value_source: string | null;
}
interface CorrectionData { lot: MfrValuesRow; other_lots: MfrValuesRow[]; can_correct: boolean; effect: string }
const rangeText = (lo: number | null | undefined, hi: number | null | undefined) =>
  lo == null && hi == null ? "not recorded" : `${lo ?? "-"} to ${hi ?? "-"}`;

interface QcBasis {
  mean: number;
  sd: number;
  source: "established" | "manufacturer";
  n: number;
  runsOnLot: number;
  establishN: number;
  lockedAt: string | null;
  persisted: boolean;
  label: string;
}

// One point on the continuous cross-lot Levey-Jennings series. SDI is computed
// server-side against the point's OWN lot's mean/SD, so a lot change re-centers.
interface LinePoint {
  id: number;
  control_lot_id: number;
  lot_number: string;
  result_value: number;
  result_date: string;
  mfr_mean: number;
  mfr_sd: number;
  sdi: number;
  is_rejection: boolean;
  accepted_for_reporting: number;
  // B27: a run received through the API, marked on the chart with the key's name.
  api?: { key_name: string } | null;
}

interface LineData {
  analyte: string;
  level: string;
  lots: ControlLot[];
  points: LinePoint[];
}

interface ViolationRow {
  id: number;
  qc_result_id: number;
  rule_code: string;
  severity: "warning" | "rejection";
  detail: string | null;
  related_result_ids: string | null;
  evaluated_at: string;
}

interface CorrectiveActionRow {
  id: number;
  qc_result_id: number;
  qc_rule_violation_id: number | null;
  action_taken: string;
  taken_by_user_id: number;
  taken_at: string;
  status: string;
  follow_up_notes: string | null;
  nce_reference: string | null;
}

// An analyzer on the lab's VeritaMap test menu (GET /veritacheck/lab-instruments).
interface LabInstrument {
  id: number;
  instrument_name: string;
  nickname: string | null;
  serial_number: string | null;
  map_name: string | null;
}
function labInstrumentLabel(i: LabInstrument): string {
  return i.nickname ? `${i.nickname} (${i.instrument_name})` : i.instrument_name;
}

interface ResultRow {
  id: number;
  control_lot_id: number;
  instrument: string | null;
  map_instrument_id?: number | null;
  result_value: number;
  result_date: string;
  run_time: string | null;
  operator_user_id: number | null;
  comment: string | null;
  voided_at: string | null;
  voided_by_user_id: number | null;
  void_reason: string | null;
  accepted_for_reporting: number;
  created_at: string;
  // The rules that judged the run (B12 part 2): "Rules of 12/01/2026", "Starting rules", "Before rule settings".
  judged_under?: string | null;
  violations: ViolationRow[];
  corrective_actions: CorrectiveActionRow[];
  notes: QcNoteRow[];
  // A run read from a file (server/qcFileImport.ts), and one stored after its month's review was signed.
  imported?: { id: number; file_name: string; imported_by_name: string; imported_at: string } | null;
  import_row?: number | null;
  import_column?: string | null;
  import_operator?: string | null;
  added_after_review?: string | null;
  // B27: a run received through the API (server/apiQcResults.ts): the key's name, never a person.
  api?: ApiOrigin | null;
}

// Append-only investigation note on a saved QC point (2026-08-25, MedStar). The
// original entry never changes; each note is stamped with its author and time.
interface QcNoteRow {
  id: number;
  qc_result_id: number;
  note: string;
  author_name: string;
  source: string;
  created_at: string;
}

// Submit-time response that surfaces violations + the corrective-action gate
// for the in-the-moment workflow. Mirrors the POST /api/labs/:id/qc/results
// response shape from server/routes.ts Phase 1A.
interface SubmitResponse {
  ok: boolean;
  result_id: number;
  violations: ViolationRow[];
  requires_corrective_action: boolean;
  // own_date: a late entry, judged under the rules of its own date rather than today's (B12 part 2).
  judged_under?: { version_id: number | null; label: string; own_date: boolean };
}

// A late entry is judged under the rules of its own date, and says so.
function judgedNoteOf(data: SubmitResponse): string | null {
  const l = data.judged_under?.label ?? "";
  return data.judged_under?.own_date ? `Judged under the ${l.charAt(0).toLowerCase()}${l.slice(1)}, the rules in force on this run's date, not today's.` : null;
}

function severityColor(severity: string): string {
  return severity === "rejection"
    ? "bg-red-500/10 text-red-700 border-red-500/20"
    : "bg-amber-500/10 text-amber-700 border-amber-500/20";
}

function todayIsoDate(): string {
  return labTodayIso();
}

// An optional number typed in a box (a manufacturer range end): null when blank, NaN when it isn't a number.
function optionalNumber(s: string): number | null {
  const t = s.trim();
  return t === "" ? null : Number(t);
}

// B27: a run received through the API is drawn as a diamond in the point's own color (green, amber or red), outlined, so it reads
// apart from a typed or imported run in light and dark; its tooltip names the key. ApiLegend says what the diamond means.
function ApiPoint({ x, y, r, color, title }: { x: number; y: number; r: number; color: string; title: string }) {
  return (
    <path d={`M ${x} ${y - r} L ${x + r} ${y} L ${x} ${y + r} L ${x - r} ${y} Z`} fill={color} stroke="#0369a1" strokeWidth={1.1} data-testid="qc-lj-api-point">
      <title>{title}</title>
    </path>
  );
}
function ApiLegend() {
  return (
    <div className="mt-1 px-1 flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="qc-lj-api-legend">
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M 6 1 L 11 6 L 6 11 L 1 6 Z" fill="#16a34a" stroke="#0369a1" strokeWidth="1.1" /></svg>
      Received through the API (a system's key, not a person). Hover a point to see which key.
    </div>
  );
}

// Inline Levey-Jennings chart for the selected control lot. Plots each logged
// result as its SDI (value minus the lot's evaluation mean, over its SD) against
// the classic Westgard zones: green within 2 SD, amber 2 to 3 SD, red beyond
// 3 SD. Points that fired a rejection are drawn red. mean/sd are the lot's
// evaluation basis from the server (the same numbers the Westgard rules judge
// against), so the chart and the flags always agree. The manufacturer's
// published mean and range are drawn as labeled reference lines. This is the
// on-screen companion to the month-end PDF chart.
function LeveyJenningsChart({ mean, sd, results, basisLabel, mfr }: {
  mean: number; sd: number; results: ResultRow[]; basisLabel?: string;
  // valueSheet: the manufacturer value sheet these numbers came from (QCVS), shown beside them.
  mfr?: { mean: number | null; low: number | null; high: number | null; valueSheet?: string | null };
}) {
  if (!(sd > 0) || results.length === 0) {
    return <div className="text-sm text-muted-foreground py-8 text-center">Log a QC result to see the Levey-Jennings chart.</div>;
  }
  const W = 560, H = 210, PL = 34, PR = 10, PT = 12, PB = 26;
  const innerW = W - PL - PR, innerH = H - PT - PB;
  const pts = [...results].reverse(); // results arrive newest-first; chronological left to right
  const n = pts.length;
  const sdMin = -4, sdMax = 4;
  const yFor = (s: number) => PT + innerH * (1 - (s - sdMin) / (sdMax - sdMin));
  const xFor = (i: number) => PL + (n === 1 ? innerW / 2 : (innerW * i) / (n - 1));
  const bands = [
    { a: -4, b: -3, fill: "#fde2e2" }, { a: -3, b: -2, fill: "#fef2cc" },
    { a: -2, b: 2, fill: "#e3f2e1" }, { a: 2, b: 3, fill: "#fef2cc" },
    { a: 3, b: 4, fill: "#fde2e2" },
  ];
  const sdis = pts.map(r => (r.result_value - mean) / sd);
  const poly = sdis.map((s, i) => `${xFor(i)},${yFor(s)}`).join(" ");
  // Calculated mean/SD of the plotted values (sample SD, n-1), shown next to the
  // programmed manufacturer mean/SD so the tech can compare the two at a glance.
  const vals = pts.map(r => r.result_value);
  const calcMean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const calcSd = vals.length > 1 ? Math.sqrt(vals.reduce((a, b) => a + Math.pow(b - calcMean, 2), 0) / (vals.length - 1)) : 0;
  const fmtStat = (x: number) => !Number.isFinite(x) ? "-" : Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 10 ? x.toFixed(1) : Math.abs(x) >= 1 ? x.toFixed(2) : x.toFixed(3);
  // Manufacturer reference lines in the lab's SD units; one beyond the plotted
  // +/-4 SD is named at the chart edge instead of drawn.
  const mfrRefs = ([
    [mfr?.mean, "Mfr mean", "6,3"], [mfr?.low, "Mfr low", "1.5,2"], [mfr?.high, "Mfr high", "1.5,2"],
  ] as [number | null | undefined, string, string][])
    .filter(([v]) => v != null && Number.isFinite(Number(v)))
    .map(([v, name, dash]) => ({ v: Number(v), name, dash, s: (Number(v) - mean) / sd }));
  return (
    <>
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Levey-Jennings chart" className="text-muted-foreground" data-testid="qc-lj-chart">
      {bands.map((bd, i) => (
        <rect key={i} x={PL} y={yFor(bd.b)} width={innerW} height={yFor(bd.a) - yFor(bd.b)} fill={bd.fill} />
      ))}
      {[-3, -2, -1, 0, 1, 2, 3].map(s => (
        <line key={s} x1={PL} y1={yFor(s)} x2={PL + innerW} y2={yFor(s)} stroke={s === 0 ? "#01696F" : "#a0a0a0"} strokeWidth={s === 0 ? 1.2 : 0.5} strokeDasharray={s === 0 ? undefined : "2,2"} />
      ))}
      {[-3, -2, -1, 0, 1, 2, 3].map(s => (
        <text key={s} x={PL - 4} y={yFor(s) + 3} fontSize="8" fill="currentColor" textAnchor="end">{s > 0 ? `+${s}` : s}</text>
      ))}
      {mfrRefs.map(r => r.s >= sdMin && r.s <= sdMax ? (
        <g key={r.name} data-testid="qc-mfr-reference">
          <line x1={PL} y1={yFor(r.s)} x2={PL + innerW} y2={yFor(r.s)} stroke="#6d28d9" strokeWidth={0.9} strokeDasharray={r.dash} />
          <text x={PL + innerW - 2} y={yFor(r.s) - 2} fontSize="7.5" fill="#6d28d9" textAnchor="end">{r.name} {fmtStat(r.v)}</text>
        </g>
      ) : (
        <text key={r.name} data-testid="qc-mfr-reference" x={PL + innerW - 2} y={r.s > sdMax ? PT + 8 : PT + innerH - 3} fontSize="7.5" fill="#6d28d9" textAnchor="end">
          {r.name} {fmtStat(r.v)} ({r.s > 0 ? "above" : "below"} chart, {r.s > 0 ? "+" : ""}{r.s.toFixed(1)} SD)
        </text>
      ))}
      <polyline points={poly} fill="none" stroke="#1a1a1a" strokeWidth={0.8} />
      {sdis.map((s, i) => {
        const rejected = pts[i].violations?.some(v => v.severity === "rejection");
        const color = rejected || Math.abs(s) > 3 ? "#dc2626" : Math.abs(s) > 2 ? "#d97706" : "#16a34a";
        const tip = `${pts[i].result_date}: ${pts[i].result_value} (SDI ${s.toFixed(2)})${pts[i].comment ? ` · ${pts[i].comment}` : ""}${pts[i].api ? `. Received through the API from ${pts[i].api!.key_name}` : ""}`;
        return pts[i].api ? (
          <ApiPoint key={i} x={xFor(i)} y={yFor(s)} r={4} color={color} title={tip} />
        ) : (
          <circle key={i} cx={xFor(i)} cy={yFor(s)} r={3} fill={color} stroke="#fff" strokeWidth={0.6}>
            <title>{tip}</title>
          </circle>
        );
      })}
      <text x={PL + innerW / 2} y={H - 6} fontSize="8" fill="currentColor" textAnchor="middle">Run sequence (oldest to newest, n={n})</text>
      <text x="9" y={PT + innerH / 2} fontSize="8" fill="currentColor" textAnchor="middle" transform={`rotate(-90,9,${PT + innerH / 2})`}>SDI from mean</text>
    </svg>
    {pts.some(r => r.api) && <ApiLegend />}
    <div className="flex items-start justify-between gap-4 mt-1 px-1 text-xs">
      <div>
        <div className="font-medium text-muted-foreground">Chart and Westgard rules use</div>
        <div className="text-foreground" data-testid="qc-basis-label">{basisLabel || `Mean ${fmtStat(mean)}, SD ${fmtStat(sd)}`}</div>
      </div>
      <div className="text-right shrink-0">
        <div className="font-medium text-muted-foreground">Runs shown (n={n})</div>
        <div className="font-mono text-foreground">Mean {fmtStat(calcMean)} · SD {fmtStat(calcSd)}</div>
        {mfr?.mean != null && (
          <div className="text-muted-foreground mt-0.5">
            Manufacturer mean {fmtStat(Number(mfr.mean))}{mfr.low != null && mfr.high != null ? `, range ${fmtStat(Number(mfr.low))} to ${fmtStat(Number(mfr.high))}` : ""}
          </div>
        )}
        {mfr && (
          <div className="text-muted-foreground mt-0.5" data-testid="qc-chart-value-sheet">{valueSheetLine(mfr.valueSheet)}</div>
        )}
      </div>
    </div>
    </>
  );
}

// Continuous cross-lot Levey-Jennings chart. Plots every result of a control
// line (analyte + level) across all its lots in one chronological series. Each
// point's SDI is measured against its OWN lot's mean/SD (computed server-side),
// so a lot change re-centers rather than smearing one baseline across two
// materials. A vertical dashed marker + lot-number label sits at every
// changeover, and each lot's segment gets a faint alternating tint so the "shift"
// from one lot to the next is legible at a glance. This is the surveyor-facing
// proof that QC continuity was maintained through a lot changeover.
function ContinuousLeveyJenningsChart({ points }: { points: LinePoint[] }) {
  if (points.length === 0) {
    return <div className="text-sm text-muted-foreground py-8 text-center">No results across this control line's lots yet.</div>;
  }
  const W = 620, H = 224, PL = 34, PR = 10, PT = 14, PB = 40;
  const innerW = W - PL - PR, innerH = H - PT - PB;
  const n = points.length;
  const sdMin = -4, sdMax = 4;
  const yFor = (s: number) => PT + innerH * (1 - (s - sdMin) / (sdMax - sdMin));
  const xFor = (i: number) => PL + (n === 1 ? innerW / 2 : (innerW * i) / (n - 1));
  const bands = [
    { a: -4, b: -3, fill: "#fde2e2" }, { a: -3, b: -2, fill: "#fef2cc" },
    { a: -2, b: 2, fill: "#e3f2e1" }, { a: 2, b: 3, fill: "#fef2cc" },
    { a: 3, b: 4, fill: "#fde2e2" },
  ];
  // Contiguous runs of the same lot => segments; boundaries between them are the
  // changeover markers.
  const segments: { lotId: number; lotNumber: string; start: number; end: number }[] = [];
  points.forEach((p, i) => {
    const last = segments[segments.length - 1];
    if (last && last.lotId === p.control_lot_id) last.end = i;
    else segments.push({ lotId: p.control_lot_id, lotNumber: p.lot_number, start: i, end: i });
  });
  const lotCount = segments.length;
  const poly = points.map((p, i) => `${xFor(i)},${yFor(p.sdi)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Continuous Levey-Jennings chart across lots" className="text-muted-foreground">
      {bands.map((bd, i) => (
        <rect key={`b${i}`} x={PL} y={yFor(bd.b)} width={innerW} height={yFor(bd.a) - yFor(bd.b)} fill={bd.fill} />
      ))}
      {/* Alternating faint tint per lot segment so the changeover is obvious. */}
      {segments.map((seg, si) => {
        if (si % 2 === 0) return null;
        const x0 = seg.start === 0 ? PL : (xFor(seg.start - 1) + xFor(seg.start)) / 2;
        const x1 = seg.end === n - 1 ? PL + innerW : (xFor(seg.end) + xFor(seg.end + 1)) / 2;
        return <rect key={`seg${si}`} x={x0} y={PT} width={Math.max(0, x1 - x0)} height={innerH} fill="#0f172a" opacity={0.045} />;
      })}
      {[-3, -2, -1, 0, 1, 2, 3].map(s => (
        <line key={`z${s}`} x1={PL} y1={yFor(s)} x2={PL + innerW} y2={yFor(s)} stroke={s === 0 ? "#01696F" : "#a0a0a0"} strokeWidth={s === 0 ? 1.2 : 0.5} strokeDasharray={s === 0 ? undefined : "2,2"} />
      ))}
      {[-3, -2, -1, 0, 1, 2, 3].map(s => (
        <text key={`zl${s}`} x={PL - 4} y={yFor(s) + 3} fontSize="8" fill="currentColor" textAnchor="end">{s > 0 ? `+${s}` : s}</text>
      ))}
      {/* Changeover markers: a vertical dashed rule at each lot boundary. */}
      {segments.slice(1).map((seg, si) => {
        const x = (xFor(seg.start - 1) + xFor(seg.start)) / 2;
        return (
          <g key={`m${si}`}>
            <line x1={x} y1={PT} x2={x} y2={PT + innerH} stroke="#b45309" strokeWidth={1.1} strokeDasharray="3,2" />
            <text x={x} y={PT + 8} fontSize="7.5" fill="#b45309" textAnchor="middle" fontWeight="600">lot change</text>
          </g>
        );
      })}
      <polyline points={poly} fill="none" stroke="#1a1a1a" strokeWidth={0.8} />
      {points.map((p, i) => {
        const s = p.sdi;
        const color = p.is_rejection || Math.abs(s) > 3 ? "#dc2626" : Math.abs(s) > 2 ? "#d97706" : "#16a34a";
        const tip = `${p.result_date} · Lot ${p.lot_number}: ${p.result_value} (SDI ${s.toFixed(2)})${p.api ? `. Received through the API from ${p.api.key_name}` : ""}`;
        return p.api ? (
          <ApiPoint key={i} x={xFor(i)} y={yFor(s)} r={3.6} color={color} title={tip} />
        ) : (
          <circle key={i} cx={xFor(i)} cy={yFor(s)} r={2.6} fill={color} stroke="#fff" strokeWidth={0.6}>
            <title>{tip}</title>
          </circle>
        );
      })}
      {/* Per-lot label centered under each segment. */}
      {segments.map((seg, si) => {
        const cx = (xFor(seg.start) + xFor(seg.end)) / 2;
        return <text key={`sl${si}`} x={cx} y={H - 16} fontSize="7.5" fill="#334155" textAnchor="middle" fontWeight="600">Lot {seg.lotNumber}</text>;
      })}
      <text x={PL + innerW / 2} y={H - 4} fontSize="8" fill="currentColor" textAnchor="middle">Continuous across {lotCount} lot{lotCount === 1 ? "" : "s"} &middot; n={n} (oldest to newest)</text>
      <text x="9" y={PT + innerH / 2} fontSize="8" fill="currentColor" textAnchor="middle" transform={`rotate(-90,9,${PT + innerH / 2})`}>SDI from mean</text>
    </svg>
  );
}

export default function VeritaQCAppPage() {
  const { user, isLoggedIn } = useAuth();
  const isReadOnly = useIsReadOnly("veritaqc");
  // Recording QC (results, notes, corrective actions) is open to every lab
  // member; isReadOnly still gates lot setup, void and exclude-from-baseline.
  const canRecord = useCanRecord();
  const { ownOnly: staffLogin } = useStaffOwnScope();
  const activeLabId = useActiveLabId();
  const labRoute = useLabRoute();
  const { toast } = useToast();

  // Explicit allowlist per CLAUDE.md §8 / VeritaLabAppPage canonical pattern.
  // VeritaQC is part of the VeritaAssure suite; mirror the same plan set.
  const hasPlanAccess = !!user && [
    "annual", "professional", "lab", "complete",
    "veritamap", "veritascan", "veritacomp",
    "clinic", "waived", "community", "hospital", "large_hospital", "enterprise",
  ].includes(user.plan);

  const [lots, setLots] = useState<ControlLot[]>([]);
  const [loadingLots, setLoadingLots] = useState(true);
  const [lotsError, setLotsError] = useState(false);
  const [selectedLotId, setSelectedLotId] = useState<number | null>(null);

  const [results, setResults] = useState<ResultRow[]>([]);
  // Append-only note thread on a saved point (2026-08-25 MedStar).
  const [noteResult, setNoteResult] = useState<ResultRow | null>(null);
  const [noteText, setNoteText] = useState("");
  const [noteSaving, setNoteSaving] = useState(false);
  const [chartPoints, setChartPoints] = useState<string>("30"); // visible LJ points; "all" shows every loaded point
  const [loadingResults, setLoadingResults] = useState(false);
  const [resultsError, setResultsError] = useState(false);
  // B27: how many QC results received through the API wait to be matched (VeritaQC editors only; the list is theirs).
  const [apiWaiting, setApiWaiting] = useState<number | null>(null);
  useEffect(() => {
    setApiWaiting(null);
    if (!activeLabId || isReadOnly || staffLogin || !hasPlanAccess) return;
    let gone = false;
    fetch(`${API_BASE}/api/labs/${activeLabId}/qc/api-results/waiting`, { headers: authHeaders() })
      .then(r => (r.ok ? r.json() : null)).then(j => { if (!gone && j) setApiWaiting(Array.isArray(j.rows) ? j.rows.length : null); })
      .catch(() => {});
    return () => { gone = true; };
  }, [activeLabId, isReadOnly, staffLogin, hasPlanAccess]);

  // Entry form state
  const [formValue, setFormValue] = useState("");
  const [formDate, setFormDate] = useState(todayIsoDate());
  const [formInstrument, setFormInstrument] = useState("");
  // 2026-10-08: the run's analyzer, picked from the lab's VeritaMap test menu, so
  // its QC failures and corrective actions build that analyzer's trail. null =
  // "other" (free text, not on the test menu) or no test menu yet.
  const [formMapInstrumentId, setFormMapInstrumentId] = useState<number | null>(null);
  const [labInstruments, setLabInstruments] = useState<LabInstrument[]>([]);
  const [formRunTime, setFormRunTime] = useState("");
  const [formComment, setFormComment] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Corrective-action modal state. Driven by the requires_corrective_action
  // flag in the POST response. Modal cannot be dismissed without a CA filed.
  const [caModalOpen, setCaModalOpen] = useState(false);
  const [caForResultId, setCaForResultId] = useState<number | null>(null);
  const [caForViolation, setCaForViolation] = useState<ViolationRow | null>(null);
  const [caActionTaken, setCaActionTaken] = useState("");
  const [caExcludeFromBaseline, setCaExcludeFromBaseline] = useState(true);
  const [caFollowUp, setCaFollowUp] = useState("");
  const [caSubmitting, setCaSubmitting] = useState(false);
  // Audit #13: after repeated CA-save failures, allow the tech to dismiss the
  // (otherwise-forced) modal. The QC result is already persisted; the CA is
  // resolvable from the Daily Review missing-CA action.
  const [caFailCount, setCaFailCount] = useState(0);

  // #56: a Westgard WARNING (1-2s: a single control point 2 to 3 SD from the
  // mean) is a soft signal, not a rejection. It used to surface only as a brief
  // toast that was easy to miss. Hold the tech on a must-acknowledge dialog that
  // names the rule(s) and the detail, then let them continue. No corrective
  // action is required; the result is already saved (acknowledge-and-proceed).
  const [warnAckOpen, setWarnAckOpen] = useState(false);
  const [judgedNote, setJudgedNote] = useState<string | null>(null);
  const [warnViolations, setWarnViolations] = useState<ViolationRow[]>([]);
  const [warnValueLabel, setWarnValueLabel] = useState("");

  // Add-Control-Lot dialog state. Drives the 8-field form that creates a
  // new entry in qc_control_lots via POST /api/labs/:labId/qc/control-lots.
  // On success the dropdown auto-selects the new lot so the tech can log
  // a result against it immediately.
  const [addLotOpen, setAddLotOpen] = useState(false);
  const [newAnalyte, setNewAnalyte] = useState("");
  const [newLotNumber, setNewLotNumber] = useState("");
  const [newLevel, setNewLevel] = useState<string>("mid");
  const [newManufacturer, setNewManufacturer] = useState("");
  const [newMfrMean, setNewMfrMean] = useState("");
  const [newMfrSd, setNewMfrSd] = useState("");
  const [newSdInterval, setNewSdInterval] = useState<"2" | "3">("2");
  const [newExpiration, setNewExpiration] = useState("");
  const [newOpened, setNewOpened] = useState("");
  // QCVS: the manufacturer's range and the value sheet the numbers came from (required), copied from the insert in the box.
  const [newRangeLow, setNewRangeLow] = useState("");
  const [newRangeHigh, setNewRangeHigh] = useState("");
  const [newValueSheet, setNewValueSheet] = useState("");
  const [addLotSubmitting, setAddLotSubmitting] = useState(false);
  const [retireSubmitting, setRetireSubmitting] = useState(false);
  const [outOfUseDate, setOutOfUseDate] = useState(todayIsoDate());

  // Continuous cross-lot ("Span all lots") view state. When on, the chart plots
  // the whole control line (analyte + level) across every lot with a shift
  // marker at each changeover, fetched from GET /qc/line.
  const [spanAllLots, setSpanAllLots] = useState(false);
  const [lineData, setLineData] = useState<LineData | null>(null);
  const [loadingLine, setLoadingLine] = useState(false);
  const [lineError, setLineError] = useState(false);

  // Changeover ("Start new lot") dialog state. Creates a replacement lot on the
  // same control line via POST /qc/control-lots/:id/changeover.
  const [changeoverOpen, setChangeoverOpen] = useState(false);
  const [coLotNumber, setCoLotNumber] = useState("");
  const [coLevel, setCoLevel] = useState("");
  const [coManufacturer, setCoManufacturer] = useState("");
  const [coMean, setCoMean] = useState("");
  const [coSd, setCoSd] = useState("");
  const [coSdInterval, setCoSdInterval] = useState<"2" | "3">("2");
  const [coExpiration, setCoExpiration] = useState("");
  const [coOpened, setCoOpened] = useState(todayIsoDate());
  const [coRetirePrior, setCoRetirePrior] = useState(true);
  const [coRangeLow, setCoRangeLow] = useState("");
  const [coRangeHigh, setCoRangeHigh] = useState("");
  const [coValueSheet, setCoValueSheet] = useState("");
  const [coSubmitting, setCoSubmitting] = useState(false);

  // QCVS: the lab corrects a lot's manufacturer values in place, with the value sheet and a reason, and may put the same values on the
  // lab's other active lots with the same lot number and level (another analyzer running the same control) in the same step.
  const [corrOpen, setCorrOpen] = useState(false);
  const [corrData, setCorrData] = useState<CorrectionData | null>(null);
  const [corrLoading, setCorrLoading] = useState(false);
  const [corrMean, setCorrMean] = useState("");
  const [corrSd, setCorrSd] = useState("");
  const [corrInterval, setCorrInterval] = useState<"2" | "3">("2");
  const [corrLow, setCorrLow] = useState("");
  const [corrHigh, setCorrHigh] = useState("");
  const [corrSheet, setCorrSheet] = useState("");
  const [corrReason, setCorrReason] = useState("");
  const [corrApply, setCorrApply] = useState<number[]>([]);
  const [corrSubmitting, setCorrSubmitting] = useState(false);

  async function loadLots() {
    if (!activeLabId) return;
    setLoadingLots(true);
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/qc/lots`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`lots ${res.status}`);
      const data = await res.json();
      const lotsArr: ControlLot[] = data.lots || [];
      setLots(lotsArr);
      // Keep the current selection only if it belongs to THIS lab's lots;
      // otherwise auto-select the first active lot. Using the functional updater
      // (not the captured selectedLotId) is what makes a lab switch reselect
      // correctly: after switching labs the previous lab's lot id is not in the
      // new lab's lots, so it re-selects the new lab's first lot instead of
      // leaving a stale cross-lab lot id that errors on the results fetch and
      // shows an empty grid (Mike Hiltunen, MedStar, 2026-09-10).
      setSelectedLotId(prev => {
        if (prev != null && lotsArr.some(l => l.id === prev)) return prev;
        const firstActive = lotsArr.find((l: ControlLot) => l.status === "active") || lotsArr[0];
        return firstActive ? firstActive.id : null;
      });
      setLotsError(false);
    } catch (err) {
      // Audit #8: a failed lot load must not read as "no control lots yet"
      // (which invites re-creating existing lots). Flag the error instead.
      console.error("Failed to load lots:", err);
      setLotsError(true);
    } finally {
      setLoadingLots(false);
    }
  }

  async function loadResults(lotId: number) {
    if (!activeLabId) return;
    setLoadingResults(true);
    // Audit #3: clear stale rows before the fetch so a failed lot-switch does
    // NOT leave the previous lot's results displayed under the new lot's header.
    setResults([]);
    try {
      const res = await fetch(
        `${API_BASE}/api/labs/${activeLabId}/qc/results?control_lot_id=${lotId}&limit=200`,
        { headers: authHeaders() },
      );
      if (!res.ok) throw new Error(`results ${res.status}`);
      const data = await res.json();
      setResults(data.results || []);
      setResultsError(false);
    } catch (err) {
      console.error("Failed to load results:", err);
      setResultsError(true);
    } finally {
      setLoadingResults(false);
    }
  }

  // Add an append-only investigation note to a saved point. The original entry
  // is never touched; the note is stamped with the caller and time server-side.
  async function submitNote() {
    if (!noteResult || !noteText.trim() || !activeLabId) return;
    setNoteSaving(true);
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/qc/results/${noteResult.id}/notes`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ note: noteText.trim() }),
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({} as any));
        throw new Error(e.error || `add note ${res.status}`);
      }
      const data = await res.json();
      const appended = data.note as QcNoteRow;
      // Reflect it in the open dialog and the table row without a full refetch.
      setNoteResult(prev => (prev ? { ...prev, notes: [...(prev.notes || []), appended] } : prev));
      setResults(rs => rs.map(row => (row.id === noteResult.id ? { ...row, notes: [...(row.notes || []), appended] } : row)));
      setNoteText("");
      toast({ title: "Note added", description: "Stamped with your name and the time." });
    } catch (err: any) {
      toast({ title: "Could not add note", description: err.message || String(err), variant: "destructive" });
    } finally {
      setNoteSaving(false);
    }
  }

  // Void (soft-delete) a QC result: wrong lot, wrong level, mis-keyed run. The
  // row stays in the audit trail but drops off the chart, stats, Westgard, and
  // the monthly review. A reason is required.
  async function voidResult(r: ResultRow) {
    if (!activeLabId) return;
    const reason = window.prompt(
      `Void this QC result?\n\n${r.result_value} on ${r.result_date}\n\nEnter a reason (wrong lot, wrong level, mis-keyed run). It stays in the audit trail but no longer counts toward the chart, statistics, or monthly review.`
    );
    if (reason == null) return; // cancelled
    if (!reason.trim()) {
      toast({ title: "A reason is required to void a result", variant: "destructive" });
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/qc/results/${r.id}/void`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reason.trim() }),
      });
      if (!res.ok) throw new Error(`void ${res.status}`);
      // Parking lot #100: say what happened to a VeritaResponse finding escalated from this run.
      const body = await res.json().catch(() => ({}));
      const closed = (body.findings || []).filter((f: any) => f.action === "closed").length;
      const flagged = (body.findings || []).filter((f: any) => f.action === "flagged").length;
      toast({
        title: "Result voided",
        description: closed || flagged
          ? [closed ? `The finding from this run was closed with your reason as the note.` : "", flagged ? `The finding from this run already has work on it, so it is flagged "QC run voided" for review instead of closed.` : ""].filter(Boolean).join(" ")
          : undefined,
      });
      if (selectedLotId) await loadResults(selectedLotId);
    } catch (err) {
      toast({ title: "Void failed", description: String(err), variant: "destructive" });
    }
  }

  async function loadLineResults(analyte: string, level: string) {
    if (!activeLabId) return;
    setLoadingLine(true);
    setLineError(false);
    try {
      const res = await fetch(
        `${API_BASE}/api/labs/${activeLabId}/qc/line?analyte=${encodeURIComponent(analyte)}&level=${encodeURIComponent(level)}`,
        { headers: authHeaders() },
      );
      if (!res.ok) throw new Error(`line ${res.status}`);
      const data = await res.json();
      setLineData(data);
    } catch (err) {
      console.error("Failed to load line history:", err);
      setLineError(true);
      setLineData(null);
    } finally {
      setLoadingLine(false);
    }
  }

  useEffect(() => {
    if (isLoggedIn && hasPlanAccess && activeLabId) loadLots();
  }, [isLoggedIn, hasPlanAccess, activeLabId]);

  // Load results whenever the selected lot changes. Deliberately NOT keyed on
  // activeLabId: on a lab switch, loadLots re-selects this lab's own first lot
  // (the previous lab's lot id is never valid here), and that selection change
  // drives the reload. Keying on activeLabId too fired a fetch with the previous
  // lab's stale lot id under the new lab, which errored ("Couldn't load results
  // for this lot") and left an empty grid after switching (MedStar, 2026-09-10).
  useEffect(() => {
    if (selectedLotId) loadResults(selectedLotId);
    else setResults([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLotId]);

  // When the continuous view is on, (re)load the whole control line for the
  // selected lot's analyte + level. Re-runs on lot switch and after a changeover
  // (which moves selectedLotId to the new lot).
  useEffect(() => {
    const lot = lots.find(l => l.id === selectedLotId);
    if (spanAllLots && lot) loadLineResults(lot.analyte, lot.level);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spanAllLots, selectedLotId, lots]);

  // Prefill the instrument from the selected lot's analyte when it encodes the
  // analyzer (e.g. "PSA (FREND A)") so the tech does not retype it and it is
  // clear which analyzer the run is for. Analytes with no embedded analyzer
  // get an empty field the tech fills from the dropdown or free text.
  useEffect(() => {
    const lot = lots.find(l => l.id === selectedLotId);
    const m = lot?.analyte.match(/\(([^)]+)\)\s*$/);
    const hint = m ? m[1].trim() : "";
    // When the lot names its analyzer and that analyzer is on the test menu,
    // pick it so the run joins the analyzer's trail without the tech choosing.
    const want = hint.toLowerCase();
    const match = want
      ? labInstruments.find(i => (i.nickname || "").trim().toLowerCase() === want || i.instrument_name.trim().toLowerCase() === want)
      : undefined;
    setFormMapInstrumentId(match ? match.id : null);
    setFormInstrument(match ? (match.nickname || match.instrument_name) : hint);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLotId, labInstruments]);

  // The lab's analyzers from its VeritaMap test menu (for the Analyzer picker).
  useEffect(() => {
    if (!activeLabId) return;
    let cancelled = false;
    fetch(`${API_BASE}/api/labs/${activeLabId}/veritacheck/lab-instruments`, { headers: authHeaders() })
      .then(r => (r.ok ? r.json() : []))
      .then((rows: LabInstrument[]) => { if (!cancelled) setLabInstruments(Array.isArray(rows) ? rows : []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [activeLabId]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!activeLabId || !selectedLotId) {
      toast({ title: "Pick a control lot before submitting", variant: "destructive" });
      return;
    }
    const valueNum = Number(formValue);
    if (!formValue || Number.isNaN(valueNum)) {
      toast({ title: "Result value must be a number", variant: "destructive" });
      return;
    }
    if (!formDate) {
      toast({ title: "Result date required", variant: "destructive" });
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/qc/results`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          control_lot_id: selectedLotId,
          result_value: valueNum,
          result_date: formDate,
          instrument: formInstrument || null,
          map_instrument_id: formMapInstrumentId,
          run_time: formRunTime || null,
          comment: formComment || null,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: err.error || "Submit failed", variant: "destructive" });
        return;
      }
      const data: SubmitResponse = await res.json();
      setJudgedNote(judgedNoteOf(data));
      // Clear the form so the tech doesn't re-submit the same value
      setFormValue("");
      setFormComment("");
      // Reload the table so the new row shows up at the top
      await loadResults(selectedLotId);
      // If the continuous view is open, refresh it too so the new point lands.
      if (spanAllLots && selectedLot) loadLineResults(selectedLot.analyte, selectedLot.level);
      if (data.requires_corrective_action) {
        const firstRejection = data.violations.find(v => v.severity === "rejection") || null;
        setCaForResultId(data.result_id);
        setCaForViolation(firstRejection);
        setCaActionTaken("");
        setCaExcludeFromBaseline(true);
        setCaFollowUp("");
        setCaFailCount(0);
        setCaModalOpen(true);
      } else if (data.violations.length > 0) {
        // #56: hold the tech on a must-acknowledge dialog instead of a transient
        // toast, so a 2-to-3 SD point is never missed at entry. Soft: no CA.
        setWarnViolations(data.violations);
        setWarnValueLabel(
          `${valueNum}${selectedLot ? ` (${selectedLot.analyte} ${selectedLot.level})` : ""}`
        );
        setWarnAckOpen(true);
      } else {
        toast({ title: "Result logged", description: `No Westgard rules fired.${judgedNoteOf(data) ? ` ${judgedNoteOf(data)}` : ""}` });
      }
    } catch (err: any) {
      toast({ title: err.message || "Submit failed", variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCaSubmit() {
    if (!activeLabId || !caForResultId) return;
    if (!caActionTaken.trim()) {
      toast({ title: "Describe the corrective action before saving", variant: "destructive" });
      return;
    }
    setCaSubmitting(true);
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/qc/corrective-actions`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          qc_result_id: caForResultId,
          qc_rule_violation_id: caForViolation?.id || null,
          action_taken: caActionTaken.trim(),
          follow_up_notes: caFollowUp || null,
          exclude_from_baseline: !isReadOnly && caExcludeFromBaseline,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: err.error || "Corrective action save failed", variant: "destructive" });
        setCaFailCount(c => c + 1);
        return;
      }
      toast({ title: "Corrective action filed" });
      setCaModalOpen(false);
      setCaForResultId(null);
      setCaForViolation(null);
      setCaFailCount(0);
      if (selectedLotId) await loadResults(selectedLotId);
    } catch (err: any) {
      toast({ title: err.message || "Save failed", variant: "destructive" });
      setCaFailCount(c => c + 1);
    } finally {
      setCaSubmitting(false);
    }
  }

  function resetAddLotForm() {
    setNewAnalyte("");
    setNewLotNumber("");
    setNewLevel("mid");
    setNewManufacturer("");
    setNewMfrMean("");
    setNewMfrSd("");
    setNewSdInterval("2");
    setNewExpiration("");
    setNewOpened("");
    setNewRangeLow("");
    setNewRangeHigh("");
    setNewValueSheet("");
  }

  async function handleAddLot() {
    if (!activeLabId) return;
    if (!newAnalyte.trim() || !newLotNumber.trim()) {
      toast({ title: "Analyte and lot number are required", variant: "destructive" });
      return;
    }
    const meanN = Number(newMfrMean);
    const sdN = Number(newMfrSd);
    if (!Number.isFinite(meanN)) {
      toast({ title: "Manufacturer mean must be a number", variant: "destructive" });
      return;
    }
    if (!Number.isFinite(sdN) || sdN <= 0) {
      toast({ title: "Manufacturer SD must be a positive number", variant: "destructive" });
      return;
    }
    const lowN = optionalNumber(newRangeLow), highN = optionalNumber(newRangeHigh);
    if (Number.isNaN(lowN) || Number.isNaN(highN)) {
      toast({ title: "The manufacturer range must be numbers, or left blank", variant: "destructive" });
      return;
    }
    if (!newValueSheet.trim()) {
      toast({ title: "Enter the value sheet: the revision or date printed on the insert", variant: "destructive" });
      return;
    }
    setAddLotSubmitting(true);
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/qc/control-lots`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          analyte: newAnalyte.trim(),
          lot_number: newLotNumber.trim(),
          level: newLevel,
          manufacturer: newManufacturer.trim() || null,
          mfr_mean: meanN,
          mfr_sd: sdN,
          mfr_sd_interval: Number(newSdInterval),
          mfr_range_low: lowN,
          mfr_range_high: highN,
          mfr_value_source: newValueSheet.trim(),
          expiration_date: newExpiration || null,
          opened_date: newOpened || null,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({
          title: res.status === 409 ? "Duplicate lot" : "Could not add control lot",
          description: err.error || `HTTP ${res.status}`,
          variant: "destructive",
        });
        return;
      }
      const data = await res.json();
      toast({ title: `Added ${data.lot.analyte} lot ${data.lot.lot_number}` });
      resetAddLotForm();
      setAddLotOpen(false);
      await loadLots();
      // Auto-select the new lot so the tech can log a result against it.
      setSelectedLotId(data.lot.id);
    } catch (err: any) {
      toast({ title: err.message || "Could not add control lot", variant: "destructive" });
    } finally {
      setAddLotSubmitting(false);
    }
  }

  async function handleRetireLot(lotId: number, nextStatus: "retired" | "hold" | "active") {
    if (!activeLabId) return;
    setRetireSubmitting(true);
    try {
      const res = await fetch(
        `${API_BASE}/api/labs/${activeLabId}/qc/control-lots/${lotId}`,
        {
          method: "PATCH",
          headers: { ...authHeaders(), "Content-Type": "application/json" },
          body: JSON.stringify(nextStatus === "retired" ? { status: nextStatus, out_of_use_date: outOfUseDate || undefined } : { status: nextStatus }),
        },
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: err.error || "Could not update lot status", variant: "destructive" });
        return;
      }
      const data = await res.json();
      toast({ title: `Lot ${data.lot.lot_number} marked ${data.lot.status}` });
      await loadLots();
      // If we just retired the currently selected lot, slide off it so the
      // tech doesn't accidentally log against a retired lot.
      if (nextStatus !== "active" && selectedLotId === lotId) {
        setSelectedLotId(null);
      }
    } catch (err: any) {
      toast({ title: err.message || "Could not update lot status", variant: "destructive" });
    } finally {
      setRetireSubmitting(false);
    }
  }

  function resetChangeoverForm() {
    setCoLotNumber("");
    setCoLevel("");
    setCoManufacturer("");
    setCoMean("");
    setCoSd("");
    setCoSdInterval("2");
    setCoExpiration("");
    setCoOpened(todayIsoDate());
    setCoRetirePrior(true);
    setCoRangeLow("");
    setCoRangeHigh("");
    setCoValueSheet("");
  }

  // Open the changeover dialog pre-filled with metadata carried from the prior
  // lot (manufacturer, SD interval). The new mean/SD are intentionally blank:
  // they are the new material's assigned values and must be entered fresh.
  function openChangeover() {
    const lot = lots.find(l => l.id === selectedLotId);
    resetChangeoverForm();
    if (lot) {
      setCoLevel(lot.level || "");
      setCoManufacturer(lot.manufacturer || "");
      setCoSdInterval(String(lot.mfr_sd_interval) === "3" ? "3" : "2");
    }
    setChangeoverOpen(true);
  }

  async function handleChangeover() {
    if (!activeLabId || !selectedLotId) return;
    if (!coLotNumber.trim()) {
      toast({ title: "New lot number is required", variant: "destructive" });
      return;
    }
    const meanN = Number(coMean);
    const sdN = Number(coSd);
    if (!Number.isFinite(meanN)) {
      toast({ title: "Manufacturer mean must be a number", variant: "destructive" });
      return;
    }
    if (!Number.isFinite(sdN) || sdN <= 0) {
      toast({ title: "Manufacturer SD must be a positive number", variant: "destructive" });
      return;
    }
    const lowN = optionalNumber(coRangeLow), highN = optionalNumber(coRangeHigh);
    if (Number.isNaN(lowN) || Number.isNaN(highN)) {
      toast({ title: "The manufacturer range must be numbers, or left blank", variant: "destructive" });
      return;
    }
    if (!coValueSheet.trim()) {
      toast({ title: "Enter the value sheet: the revision or date printed on the insert", variant: "destructive" });
      return;
    }
    setCoSubmitting(true);
    try {
      const res = await fetch(
        `${API_BASE}/api/labs/${activeLabId}/qc/control-lots/${selectedLotId}/changeover`,
        {
          method: "POST",
          headers: { ...authHeaders(), "Content-Type": "application/json" },
          body: JSON.stringify({
            lot_number: coLotNumber.trim(),
            level: coLevel.trim() || null,
            manufacturer: coManufacturer.trim() || null,
            mfr_mean: meanN,
            mfr_sd: sdN,
            mfr_sd_interval: Number(coSdInterval),
            mfr_range_low: lowN,
            mfr_range_high: highN,
            mfr_value_source: coValueSheet.trim(),
            expiration_date: coExpiration || null,
            opened_date: coOpened || null,
            retire_prior: coRetirePrior,
          }),
        },
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({
          title: res.status === 409 ? "Duplicate lot" : "Could not start new lot",
          description: err.error || `HTTP ${res.status}`,
          variant: "destructive",
        });
        return;
      }
      const data = await res.json();
      toast({
        title: `Started lot ${data.lot.lot_number}`,
        description: coRetirePrior
          ? `Replaces lot ${data.prior.lot_number} (retired). QC re-baselines onto the new mean/SD.`
          : `New lot active alongside lot ${data.prior.lot_number}.`,
      });
      resetChangeoverForm();
      setChangeoverOpen(false);
      await loadLots();
      // Land on the new lot so the tech logs against it immediately.
      setSelectedLotId(data.lot.id);
      if (spanAllLots) loadLineResults(data.lot.analyte, data.lot.level);
    } catch (err: any) {
      toast({ title: err.message || "Could not start new lot", variant: "destructive" });
    } finally {
      setCoSubmitting(false);
    }
  }

  // QCVS: open the correction with the lot's values as they are now, read fresh, and the lab's other lots running the same control.
  // The value sheet starts empty so it is copied from the insert in the box.
  async function openCorrection() {
    if (!activeLabId || !selectedLotId) return;
    setCorrData(null);
    setCorrSheet("");
    setCorrReason("");
    setCorrApply([]);
    setCorrOpen(true);
    setCorrLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/qc/control-lots/${selectedLotId}/manufacturer-values`, { headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const d = data as CorrectionData;
      setCorrData(d);
      setCorrMean(d.lot.mfr_mean == null ? "" : String(d.lot.mfr_mean));
      setCorrSd(d.lot.mfr_sd == null ? "" : String(d.lot.mfr_sd));
      setCorrInterval(String(d.lot.mfr_sd_interval) === "3" ? "3" : "2");
      setCorrLow(d.lot.mfr_range_low == null ? "" : String(d.lot.mfr_range_low));
      setCorrHigh(d.lot.mfr_range_high == null ? "" : String(d.lot.mfr_range_high));
    } catch (err: any) {
      toast({ title: "Could not open the lot's values", description: err.message || String(err), variant: "destructive" });
      setCorrOpen(false);
    } finally {
      setCorrLoading(false);
    }
  }

  async function handleCorrection() {
    if (!activeLabId || !corrData) return;
    const meanN = Number(corrMean), sdN = Number(corrSd);
    const lowN = optionalNumber(corrLow), highN = optionalNumber(corrHigh);
    if (!corrMean.trim() || !Number.isFinite(meanN)) { toast({ title: "Manufacturer mean must be a number", variant: "destructive" }); return; }
    if (!Number.isFinite(sdN) || sdN <= 0) { toast({ title: "Manufacturer SD must be a positive number", variant: "destructive" }); return; }
    if (Number.isNaN(lowN) || Number.isNaN(highN)) { toast({ title: "The manufacturer range must be numbers, or left blank", variant: "destructive" }); return; }
    if (!corrSheet.trim()) { toast({ title: "Enter the value sheet: the revision or date printed on the insert", variant: "destructive" }); return; }
    if (!corrReason.trim()) { toast({ title: "Give the reason for the correction", variant: "destructive" }); return; }
    setCorrSubmitting(true);
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/qc/control-lots/${corrData.lot.id}/manufacturer-values`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          mfr_mean: meanN, mfr_sd: sdN, mfr_sd_interval: Number(corrInterval), mfr_range_low: lowN, mfr_range_high: highN,
          mfr_value_source: corrSheet.trim(), reason: corrReason.trim(), apply_to_lot_ids: corrApply,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast({ title: "Could not correct the values", description: data.error || `HTTP ${res.status}`, variant: "destructive" });
        return;
      }
      const n = (data.applied || []).length;
      toast({
        title: `Corrected lot ${data.lot.lot_number}${n ? ` and ${n} other lot${n === 1 ? "" : "s"}` : ""}`,
        description: data.effect || CORRECTION_EFFECT,
      });
      setCorrOpen(false);
      setCorrData(null);
      await loadLots();
      if (spanAllLots && selectedLot) loadLineResults(selectedLot.analyte, selectedLot.level);
    } catch (err: any) {
      toast({ title: "Could not correct the values", description: err.message || String(err), variant: "destructive" });
    } finally {
      setCorrSubmitting(false);
    }
  }

  // ── Render gates ─────────────────────────────────────────────────────
  if (!isLoggedIn) {
    return (
      <div className="container max-w-2xl mx-auto py-12 px-4">
        <Card>
          <CardContent className="py-10 text-center">
            <Lock className="mx-auto h-10 w-10 text-muted-foreground mb-3" />
            <h2 className="text-lg font-semibold mb-1">Sign in to use VeritaQC&#8482;</h2>
            <p className="text-sm text-muted-foreground mb-4">
              VeritaQC tracks daily quality-control results, evaluates Westgard rules,
              and captures corrective actions in the moment.
            </p>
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
            <p className="text-sm text-muted-foreground mb-4">
              VeritaQC is part of the VeritaAssure suite. Upgrade your plan to log QC
              results, evaluate Westgard rules, and run monthly review attestations.
            </p>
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
            <p className="text-sm text-muted-foreground">Select a lab to start logging QC.</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const selectedLot = lots.find(l => l.id === selectedLotId) || null;

  // Level labels this lab has already used, offered as quick-picks in the
  // add-lot dialog (alongside Low / Mid / High) so a lab reuses its own
  // nomenclature (e.g. Normal / Abnormal, Level 1 / Level 2) instead of
  // re-typing and drifting into near-duplicate control lines. Excludes the
  // canonical low/mid/high, which already have their own chips.
  const pastLevels = Array.from(new Set(lots.map(l => l.level).filter(Boolean)))
    .filter(v => !["low", "mid", "high"].includes(String(v).toLowerCase()))
    .sort((a, b) => String(a).localeCompare(String(b)));

  // Group lots into control lines (analyte + level). Within a line, order
  // newest-first so the current lot sits at the top of its group. "Current" =
  // the newest active lot of the line (or the newest lot if none are active).
  const lineGroups = (() => {
    const map = new Map<string, ControlLot[]>();
    for (const l of lots) {
      const key = `${l.analyte}|||${l.level}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(l);
    }
    const byNewest = (a: ControlLot, b: ControlLot) => {
      const ao = a.opened_date || "", bo = b.opened_date || "";
      if (ao !== bo) return ao < bo ? 1 : -1;
      if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
      return b.id - a.id;
    };
    const groups = Array.from(map.values()).map(ls => {
      const ordered = [...ls].sort(byNewest);
      const currentId = (ordered.find(l => l.status === "active") || ordered[0]).id;
      return { analyte: ls[0].analyte, level: ls[0].level, lots: ordered, currentId };
    });
    groups.sort((a, b) => a.analyte === b.analyte ? a.level.localeCompare(b.level) : a.analyte.localeCompare(b.analyte));
    return groups;
  })();
  const selectedLine = selectedLot
    ? lineGroups.find(g => g.analyte === selectedLot.analyte && g.level === selectedLot.level) || null
    : null;
  const lineHasMultipleLots = !!selectedLine && selectedLine.lots.length > 1;
  const showContinuous = spanAllLots && lineHasMultipleLots;
  const priorLot = selectedLot?.prior_lot_id
    ? lots.find(l => l.id === selectedLot.prior_lot_id) || null
    : null;

  // Instrument helper: when the analyte name already carries the analyzer
  // (e.g. "PSA (FREND A)"), pull it out to prefill/suggest it. The datalist on
  // the form still allows free text for labs that record a distinct analyzer.
  const instrumentSuggestions = Array.from(new Set(
    [...lots.map(l => l.analyte.match(/\(([^)]+)\)\s*$/)?.[1] || ""), ...results.map(r => r.instrument || "")]
      .map(s => s.trim()).filter(Boolean)
  )).sort();

  return (
    <div className="container max-w-5xl mx-auto py-8 px-4">
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <FlaskConical className="h-6 w-6 text-primary" />
        <h1 className="text-2xl font-bold">VeritaQC&#8482;</h1>
        <Badge variant="outline" className="ml-2 text-xs">Phase 1 preview</Badge>
        <div className="ml-auto flex flex-wrap gap-2">
          {!staffLogin && (
            <>
              <Button asChild variant="outline" size="sm" data-testid="veritaqc-import-link">
                <Link href={`/labs/${activeLabId}/veritaqc-app/import`}>{isReadOnly ? "Imported results" : "Import results"}</Link>
              </Button>
              <Button asChild variant="outline" size="sm" data-testid="veritaqc-sigma-link">
                <Link href={`/labs/${activeLabId}/veritaqc-app/sigma`}>Sigma metric</Link>
              </Button>
              <Button asChild variant="outline" size="sm" data-testid="veritaqc-api-link">
                <Link href={`/labs/${activeLabId}/veritaqc-app/api`}>
                  Received through the API
                  {!!apiWaiting && <Badge variant="outline" className="ml-1.5 border-amber-600/40 bg-amber-500/10 text-amber-900 dark:text-amber-300" data-testid="veritaqc-api-waiting">{apiWaiting} waiting</Badge>}
                </Link>
              </Button>
            </>
          )}
          <Button asChild variant="outline" size="sm">
            <Link href={`/labs/${activeLabId}/veritaqc-app/review`}>Review &amp; Sign-off</Link>
          </Button>
          <Button asChild variant="outline" size="sm" className="ml-2" data-testid="veritaqc-rules-link">
            <Link href={`/labs/${activeLabId}/veritaqc-app/rules`}>QC rules</Link>
          </Button>
        </div>
      </div>

      <ModuleHowToCard
        moduleKey="veritaqc"
        moduleName="VeritaQC™"
        whatItDoes="VeritaQC replaces the daily QC binder. A technologist logs a control result, the system evaluates Westgard multi-rules (1-2s, 1-3s, 2-2s, R-4s, 4-1s, plus configurable N-x bias and N-T trend) against the lab's cumulative baseline, and either accepts the run or holds it for a required corrective action. The daily review feed surfaces every result across every lot with a triage filter for results that fired a rejection but have no corrective action filed. Month end produces a one-page PDF with the Levey-Jennings chart, the violation log, the corrective actions, and the signature attestation block."
        howToUse={[
          "Add your control lots once: analyte, lot number, manufacturer mean and SD, SD interval.",
          "Each shift, log control results as you run them. The system shows you the Westgard decision in real time.",
          "When a rejection rule fires, file the required corrective action in the same screen before the run is released.",
          "At month end, open the Review & Sign-off page for each lot, generate the monthly PDF, sign the attestation block.",
          "File the PDF in your QC binder or attach to your LIS record. Records retained per 42 CFR 493.1105.",
        ]}
      />

      {/* CUMSUM is a supplementary QC method (relocated here from the VeritaCheck top nav
          on 2026-07-08). The tracker/route/PDF are unchanged; this is just its correct home
          alongside the daily Westgard review. */}
      <Card className="mb-6 border-dashed">
        <CardContent className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 mb-0.5">
              <LineChart className="h-4 w-4 text-primary" />
              <span className="font-semibold text-sm">CUMSUM monitoring</span>
              <Badge variant="outline" className="text-[10px]">Advanced</Badge>
            </div>
            <p className="text-xs text-muted-foreground max-w-2xl">
              Cumulative-sum tracking for sustained small shifts, e.g. PTT heparin sensitivity across reagent lot changes. A supplementary method to the daily Westgard review above.
            </p>
          </div>
          <Button asChild variant="outline" size="sm" className="shrink-0" data-testid="veritaqc-cumsum-link">
            <Link href={`/labs/${activeLabId}/veritacheck/cumsum`}>Open CUMSUM</Link>
          </Button>
        </CardContent>
      </Card>

      {/* IQCP entry point. The IQCP builder lives under VeritaDC (document control)
          because the plan is a controlled document, but a lab manager working daily
          QC looks for it here, since an IQCP is a risk-based quality control plan.
          Surface it from VeritaQC so it is discoverable where it is used. */}
      <Card className="mb-6 border-dashed">
        <CardContent className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 mb-0.5">
              <ClipboardCheck className="h-4 w-4 text-primary" />
              <span className="font-semibold text-sm">IQCP (Individualized Quality Control Plan)</span>
              <Badge variant="outline" className="text-[10px]">Risk-based QC</Badge>
            </div>
            <p className="text-xs text-muted-foreground max-w-2xl">
              Reduce QC frequency on eligible test systems with a CMS-compliant IQCP: a risk assessment across the five components and three testing phases, a quality control plan, and ongoing quality assessment. Built to 42 CFR 493.1250.
            </p>
          </div>
          <Button asChild variant="outline" size="sm" className="shrink-0" data-testid="veritaqc-iqcp-link">
            <Link href={`/labs/${activeLabId}/veritapolicy-app/iqcp`}>Build an IQCP</Link>
          </Button>
        </CardContent>
      </Card>

      {loadingLots ? (
        <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">Loading control lots...</CardContent></Card>
      ) : lotsError ? (
        <Card>
          <CardContent className="py-8 text-center">
            <p className="font-semibold text-foreground mb-1">Couldn't load control lots</p>
            <p className="text-sm text-muted-foreground mb-3 max-w-md mx-auto">Something went wrong loading this lab's control lots. Your lots were not deleted. Check your connection and try again.</p>
            <Button size="sm" variant="outline" onClick={loadLots}>Retry</Button>
          </CardContent>
        </Card>
      ) : lots.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center">
            <p className="text-sm text-muted-foreground mb-3">No control lots yet for this lab.</p>
            <Button onClick={() => setAddLotOpen(true)} disabled={isReadOnly}>
              Add your first control lot
            </Button>
            <p className="text-xs text-muted-foreground mt-3">
              Need help onboarding multiple analytes at once?{" "}
              <a href="mailto:info@veritaslabservices.com" className="text-primary hover:underline">
                info@veritaslabservices.com
              </a>
            </p>
          </CardContent>
        </Card>
      ) : (
        <>
          <Card className="mb-4">
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <CardTitle className="text-base">What are you running?</CardTitle>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setAddLotOpen(true)}
                disabled={isReadOnly}
              >
                + Add control lot
              </Button>
            </CardHeader>
            <CardContent>
              {/* Bug 7/8 (2026-10-09, Gameday Brighton + Plymouth): staff could not
                  find how to switch from PSA FREND A Level 1 to PSA FREND B or to
                  Testosterone. The control line (analyte + analyzer + level) was only
                  reachable through a lot dropdown whose closed state showed just
                  "Lot 6361A26001 - current", and these control lots share lot numbers
                  across analytes and analyzers. Pick the control first; the lot
                  picker below lists only that control's lots. */}
              <div className="grid gap-3 md:grid-cols-[2fr_1fr]">
                <div>
                  <label className="mb-1 block text-xs font-medium text-muted-foreground" htmlFor="qc-control-line">Control (analyte, analyzer, level)</label>
                  <Select
                    value={selectedLine ? `${selectedLine.analyte}|||${selectedLine.level}` : ""}
                    onValueChange={(v) => {
                      const g = lineGroups.find(x => `${x.analyte}|||${x.level}` === v);
                      if (g) setSelectedLotId(g.currentId);
                    }}
                  >
                    <SelectTrigger id="qc-control-line" data-testid="qc-control-line"><SelectValue placeholder="Pick what you are running..." /></SelectTrigger>
                    <SelectContent>
                      {lineGroups.map(g => (
                        <SelectItem key={`${g.analyte}|||${g.level}`} value={`${g.analyte}|||${g.level}`}>
                          {g.analyte} &middot; {g.level}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-muted-foreground" htmlFor="qc-lot">Lot</label>
                  <Select
                    value={selectedLotId ? String(selectedLotId) : ""}
                    onValueChange={(v) => setSelectedLotId(Number(v))}
                  >
                    <SelectTrigger id="qc-lot" data-testid="qc-lot"><SelectValue placeholder="Pick a lot..." /></SelectTrigger>
                    <SelectContent>
                      {(selectedLine ? [selectedLine] : lineGroups).map(g => (
                        <SelectGroup key={`${g.analyte}|||${g.level}`}>
                          {!selectedLine && <SelectLabel>{g.analyte} &middot; {g.level}</SelectLabel>}
                          {g.lots.map(lot => (
                            <SelectItem key={lot.id} value={String(lot.id)}>
                              Lot {lot.lot_number}
                              {lot.id === g.currentId ? " · current" : ""}
                              {lot.status !== "active" ? ` · ${lot.status}` : ""}
                              {lot.opened_date ? ` · opened ${lot.opened_date}` : ""}
                              {lot.out_of_use_date ? ` · out of use ${lot.out_of_use_date}` : ""}
                              {` · ${valueSheetLine(lot.mfr_value_source)}`}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              {selectedLine && selectedLine.lots.length > 1 && (
                <p className="mt-2 text-xs text-muted-foreground">
                  {selectedLine.lots.length} lots on this control line. Pick any lot to see its history, or turn on <span className="font-medium text-foreground">Span all lots</span> on the chart to view them continuously with a shift marker at each changeover.
                </p>
              )}
              {selectedLot && (
                <>
                  {selectedLot.basis && (
                    <p className="mt-3 text-xs text-muted-foreground" data-testid="qc-lot-basis">
                      <span className="font-medium text-foreground">Judged against:</span> {selectedLot.basis.label}
                    </p>
                  )}
                  <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs text-muted-foreground">
                    <div><span className="font-medium text-foreground">Mfr mean:</span> {selectedLot.mfr_mean}</div>
                    <div><span className="font-medium text-foreground">Mfr SD:</span> {selectedLot.mfr_sd}</div>
                    <div><span className="font-medium text-foreground">SD interval:</span> &plusmn;{selectedLot.mfr_sd_interval}</div>
                    <div><span className="font-medium text-foreground">Mfr range:</span> {rangeText(selectedLot.mfr_range_low, selectedLot.mfr_range_high)}</div>
                    <div className="col-span-2 sm:col-span-4 break-words" data-testid="qc-lot-value-sheet">
                      <span className="font-medium text-foreground">Value sheet:</span>{" "}
                      {selectedLot.mfr_value_source?.trim() || "not recorded"}
                    </div>
                    <div className="col-span-2 sm:col-span-4" data-testid="qc-lot-in-use">
                      <span className="font-medium text-foreground">In use:</span>{" "}
                      {selectedLot.opened_date ? `opened ${selectedLot.opened_date}` : "opened date not recorded"}
                      {" "}to{" "}
                      {selectedLot.out_of_use_date ? `out of use ${selectedLot.out_of_use_date}` : (selectedLot.status === "retired" ? "out-of-use date not recorded" : "still in use")}
                    </div>
                    <div>
                      <span className="font-medium text-foreground">Exp:</span>{" "}
                      {selectedLot.expiration_date || "n/a"}
                      {selectedLot.expiration_date && selectedLot.expiration_date < todayIsoDate() && (
                        <span className="ml-1 inline-flex items-center rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">EXPIRED</span>
                      )}
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {selectedLine && selectedLot.id === selectedLine.currentId && (
                      <Button
                        size="sm"
                        onClick={openChangeover}
                        disabled={isReadOnly || coSubmitting}
                        title="Start a replacement lot on this control line"
                      >
                        Start new lot
                      </Button>
                    )}
                    {selectedLot.status !== "retired" && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={openCorrection}
                        disabled={isReadOnly || corrSubmitting}
                        title="Correct this lot's manufacturer mean, SD and range from the value sheet on the insert"
                        data-testid="qc-correct-values"
                      >
                        Correct manufacturer values
                      </Button>
                    )}
                    {selectedLot.status === "active" ? (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleRetireLot(selectedLot.id, "hold")}
                          disabled={isReadOnly || retireSubmitting}
                        >
                          Hold
                        </Button>
                        <label className="flex items-center gap-1 text-xs text-muted-foreground" htmlFor="qc-out-of-use-date">
                          Out of use on
                          <Input
                            id="qc-out-of-use-date"
                            type="date"
                            className="h-8 w-[9.5rem] text-xs"
                            value={outOfUseDate}
                            max={todayIsoDate()}
                            onChange={(e) => setOutOfUseDate(e.target.value)}
                            disabled={isReadOnly || retireSubmitting}
                            data-testid="qc-out-of-use-date"
                          />
                        </label>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleRetireLot(selectedLot.id, "retired")}
                          disabled={isReadOnly || retireSubmitting}
                          data-fn="delete"
                        >
                          Retire
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleRetireLot(selectedLot.id, "active")}
                        disabled={isReadOnly || retireSubmitting}
                      >
                        Re-activate
                      </Button>
                    )}
                    <span className="text-xs text-muted-foreground">
                      Status: <span className="font-medium text-foreground">{selectedLot.status}</span>
                    </span>
                  </div>
                  {priorLot && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Changeover: replaces lot <span className="font-medium text-foreground">{priorLot.lot_number}</span>{" "}
                      (prior mean {priorLot.mfr_mean}, SD {priorLot.mfr_sd}). QC re-baselines onto this lot's mean/SD.
                    </p>
                  )}
                </>
              )}
            </CardContent>
          </Card>

          <Card className="mb-4">
            <CardHeader>
              <CardTitle className="text-base">Log a QC result</CardTitle>
            </CardHeader>
            <CardContent>
              {selectedLot ? (
                <div className="mb-3 rounded-md border border-primary/20 bg-primary/5 px-3 py-2 text-sm">
                  <span className="text-muted-foreground">Logging for </span>
                  <span className="font-semibold">{selectedLot.analyte}</span>
                  <span className="text-muted-foreground"> &middot; Lot {selectedLot.lot_number} &middot; {selectedLot.level}</span>
                </div>
              ) : (
                <p className="mb-3 text-xs text-muted-foreground">Select a control lot above to log a result against it.</p>
              )}
              {!canRecord && (
                <p className="mb-3 text-xs text-amber-700 bg-amber-500/10 border border-amber-500/20 rounded px-2 py-1.5">
                  Read-only access on this lab. Submit is disabled until the
                  subscription is renewed.
                </p>
              )}
              {selectedLot && selectedLot.status !== "active" && (
                <p className="mb-3 text-xs text-red-700 bg-red-500/10 border border-red-500/20 rounded px-2 py-1.5">
                  This control lot is {selectedLot.status}. Select an active lot before logging QC.
                </p>
              )}
              {selectedLot && selectedLot.status === "active" && selectedLot.expiration_date && selectedLot.expiration_date < todayIsoDate() && (
                <p className="mb-3 text-xs text-red-700 bg-red-500/10 border border-red-500/20 rounded px-2 py-1.5">
                  This control lot expired on {selectedLot.expiration_date}. Confirm this is intended before logging QC.
                </p>
              )}
              <form onSubmit={handleSubmit} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="qc-value">Result value <span className="text-red-600">*</span></Label>
                  <Input
                    id="qc-value"
                    type="text"
                    inputMode="decimal"
                    value={formValue}
                    onChange={(e) => setFormValue(e.target.value)}
                    placeholder="e.g. 102.3"
                    required
                    disabled={!canRecord}
                  />
                </div>
                <div>
                  <Label htmlFor="qc-date">Result date <span className="text-red-600">*</span></Label>
                  <Input
                    id="qc-date"
                    type="date"
                    value={formDate}
                    onChange={(e) => setFormDate(e.target.value)}
                    required
                    disabled={!canRecord}
                  />
                </div>
                <div>
                  <Label htmlFor="qc-instrument">Instrument</Label>
                  {labInstruments.length > 0 && (
                    <Select
                      value={formMapInstrumentId != null ? String(formMapInstrumentId) : "other"}
                      onValueChange={(v) => {
                        if (v === "other") { setFormMapInstrumentId(null); setFormInstrument(""); return; }
                        const inst = labInstruments.find(i => String(i.id) === v);
                        setFormMapInstrumentId(inst ? inst.id : null);
                        setFormInstrument(inst ? (inst.nickname || inst.instrument_name) : "");
                      }}
                      disabled={!canRecord}
                    >
                      <SelectTrigger id="qc-analyzer" data-testid="qc-analyzer-select"><SelectValue placeholder="Pick the analyzer" /></SelectTrigger>
                      <SelectContent>
                        {labInstruments.map(i => (
                          <SelectItem key={i.id} value={String(i.id)}>
                            {labInstrumentLabel(i)}{i.serial_number ? ` · SN ${i.serial_number}` : ""}
                          </SelectItem>
                        ))}
                        <SelectItem value="other">Other (not on the test menu)</SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                  {(labInstruments.length === 0 || formMapInstrumentId == null) && (
                    <>
                      <Input
                        id="qc-instrument"
                        list="qc-instruments"
                        className={labInstruments.length > 0 ? "mt-2" : undefined}
                        value={formInstrument}
                        onChange={(e) => setFormInstrument(e.target.value)}
                        placeholder={labInstruments.length > 0 ? "Type the analyzer" : "Select or type the analyzer"}
                        disabled={!canRecord}
                      />
                      <datalist id="qc-instruments">
                        {instrumentSuggestions.map(inst => <option key={inst} value={inst} />)}
                      </datalist>
                    </>
                  )}
                </div>
                <div>
                  <Label htmlFor="qc-runtime">Run time</Label>
                  <Input
                    id="qc-runtime"
                    type="time"
                    value={formRunTime}
                    onChange={(e) => setFormRunTime(e.target.value)}
                    disabled={!canRecord}
                  />
                </div>
                <div className="sm:col-span-2">
                  <Label htmlFor="qc-comment">Comment</Label>
                  <Textarea
                    id="qc-comment"
                    value={formComment}
                    onChange={(e) => setFormComment(e.target.value)}
                    placeholder="Optional context (reagent lot, calibrator lot, troubleshooting note)"
                    rows={2}
                    disabled={!canRecord}
                  />
                </div>
                <div className="sm:col-span-2 flex justify-end">
                  <Button type="submit" disabled={submitting || !canRecord || (!!selectedLot && selectedLot.status !== "active")}>
                    {submitting ? "Submitting..." : "Submit result"}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          <Card className="mb-4">
            <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between space-y-0 gap-2 sm:gap-3">
              <CardTitle className="text-base">
                Levey-Jennings chart{selectedLot ? `: ${selectedLot.analyte} (${selectedLot.level})` : ""}
                {showContinuous ? " · all lots" : selectedLot ? ` · lot ${selectedLot.lot_number}` : ""}
              </CardTitle>
              <div className="flex items-center gap-3 shrink-0">
                {lineHasMultipleLots && (
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer" title="Plot every lot on this control line as one continuous chart, with a marker at each changeover">
                    <input
                      type="checkbox"
                      checked={spanAllLots}
                      onChange={(e) => setSpanAllLots(e.target.checked)}
                      aria-label="Span all lots (continuous Levey-Jennings across lot changes)"
                    />
                    Span all lots
                  </label>
                )}
                {selectedLot && !showContinuous && results.length > 0 && (
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    Points
                    <input
                      type="text"
                      inputMode="numeric"
                      value={chartPoints}
                      onChange={(e) => setChartPoints(e.target.value)}
                      className="w-16 border border-input rounded-md bg-background px-2 py-1 text-xs"
                      aria-label="Number of Levey-Jennings points to show"
                      title="Points to show (1 to 200)"
                    />
                  </label>
                )}
              </div>
            </CardHeader>
            <CardContent>
              {!selectedLot ? (
                <div className="text-sm text-muted-foreground py-8 text-center">Select a control lot to view its Levey-Jennings chart.</div>
              ) : showContinuous ? (
                loadingLine ? (
                  <div className="text-sm text-muted-foreground py-8 text-center">Loading cross-lot history...</div>
                ) : lineError ? (
                  <div className="text-sm py-6 text-center">
                    <p className="text-destructive font-medium mb-1">Couldn't load the cross-lot history.</p>
                    <Button size="sm" variant="outline" onClick={() => loadLineResults(selectedLot.analyte, selectedLot.level)}>Retry</Button>
                  </div>
                ) : lineData && lineData.points.length > 0 ? (
                  <>
                    <ContinuousLeveyJenningsChart points={lineData.points} />
                    {lineData.points.some(p => p.api) && <ApiLegend />}
                    <p className="text-xs text-muted-foreground mt-2">
                      Every point is measured against its own lot's mean and SD, so the chart re-centers at a lot change. The dashed marker shows each changeover for {selectedLot.analyte} ({selectedLot.level}).
                    </p>
                  </>
                ) : (
                  <div className="text-sm text-muted-foreground py-8 text-center">No results across this control line's lots yet.</div>
                )
              ) : (
                <LeveyJenningsChart
                  mean={selectedLot.basis?.mean ?? selectedLot.mfr_mean}
                  sd={selectedLot.basis?.sd ?? selectedLot.mfr_sd}
                  basisLabel={selectedLot.basis?.label}
                  mfr={{ mean: selectedLot.mfr_mean, low: selectedLot.mfr_range_low, high: selectedLot.mfr_range_high, valueSheet: selectedLot.mfr_value_source }}
                  results={results.filter(r => !r.voided_at).slice(0, Math.max(1, Math.min(200, parseInt(chartPoints, 10) || 30)))} />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Recent results (last 20)</CardTitle>
            </CardHeader>
            <CardContent>
              {loadingResults ? (
                <p className="text-sm text-muted-foreground">Loading...</p>
              ) : resultsError ? (
                <div className="text-sm">
                  <p className="text-destructive font-medium mb-1">Couldn't load results for this lot.</p>
                  <p className="text-xs text-muted-foreground mb-2">This does not mean there are none. Check your connection and retry.</p>
                  <Button size="sm" variant="outline" onClick={() => selectedLotId && loadResults(selectedLotId)}>Retry</Button>
                </div>
              ) : results.length === 0 ? (
                <p className="text-sm text-muted-foreground">No results logged for this lot yet.</p>
              ) : (
                <div className="overflow-auto max-h-[70vh]">
                  <table className="w-full text-sm">
                    <thead className="[&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-muted text-left text-xs text-muted-foreground border-b">
                      <tr>
                        <th className="py-2 pr-2">Date</th>
                        <th className="py-2 pr-2">Value</th>
                        <th className="py-2 pr-2">Instrument</th>
                        <th className="py-2 pr-2">Notes</th>
                        <th className="py-2 pr-2">Rules fired</th>
                        <th className="py-2 pr-2">Judged under</th>
                        <th className="py-2 pr-2">CA filed</th>
                        <th className="py-2 pr-2">Accepted</th>
                        <th className="py-2 pr-2"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {results.slice(0, 20).map(r => (
                        <tr key={r.id} className={`border-b last:border-b-0 ${r.voided_at ? "opacity-60" : ""}`}>
                          <td className="py-2 pr-2">{r.result_date}</td>
                          <td className={`py-2 pr-2 font-mono ${r.voided_at ? "line-through" : ""}`}>{r.result_value}</td>
                          <td className="py-2 pr-2 text-muted-foreground">
                            {r.map_instrument_id ? (
                              <Link href={labRoute(`/instruments/${r.map_instrument_id}/trail`)} className="text-teal-700 hover:underline" title="Open this analyzer's QC trail">
                                {r.instrument || "Analyzer"}
                              </Link>
                            ) : (r.instrument || "-")}
                          </td>
                          <td className="py-2 pr-2 text-xs text-muted-foreground max-w-[16rem] truncate" title={r.comment || undefined}>{r.comment || "-"}{(r.imported || r.added_after_review || r.api) && <div className="whitespace-normal"><RunOrigin run={r} /></div>}</td>
                          <td className="py-2 pr-2">
                            {r.violations.length === 0 ? (
                              <span className="text-xs text-muted-foreground">none</span>
                            ) : (
                              <div className="flex flex-wrap gap-1">
                                {r.violations.map(v => (
                                  <Badge key={v.id} variant="outline" className={severityColor(v.severity)} title={v.detail || undefined}>
                                    {v.rule_code}
                                  </Badge>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="py-2 pr-2 text-xs text-muted-foreground whitespace-nowrap">{r.judged_under || "-"}</td>
                          <td className="py-2 pr-2 text-xs text-muted-foreground">
                            {r.corrective_actions.length > 0
                              ? `${r.corrective_actions.length} action${r.corrective_actions.length === 1 ? "" : "s"}`
                              : "-"}
                          </td>
                          <td className="py-2 pr-2">
                            {r.accepted_for_reporting === 1 ? (
                              <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-label="accepted" />
                            ) : (
                              <span className="text-xs text-amber-700">excluded</span>
                            )}
                          </td>
                          <td className="py-2 pr-2 text-right whitespace-nowrap">
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2"
                              onClick={() => { setNoteResult(r); setNoteText(""); }}
                              title="View or add append-only investigation notes"
                            >
                              Notes{r.notes && r.notes.length > 0 ? ` (${r.notes.length})` : ""}
                            </Button>
                            {r.voided_at ? (
                              <span className="text-xs text-muted-foreground italic" title={r.void_reason ? `Voided: ${r.void_reason}` : "Voided"}>Voided</span>
                            ) : isReadOnly ? null : (
                              <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive h-7 px-2" onClick={() => voidResult(r)} data-fn="delete" title="Void this result (wrong lot, wrong level, or mis-keyed run)">Void</Button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}

      <Dialog open={caModalOpen} onOpenChange={(open) => {
        // Audit #13: normally forced (cannot close without a CA), but after
        // repeated save failures the tech can dismiss. The QC result is already
        // persisted; the CA is resolvable from the Daily Review missing-CA action.
        if (!open && caForResultId && caFailCount < 2) return;
        setCaModalOpen(open);
      }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-red-600" />
              Corrective action required
            </DialogTitle>
            <DialogDescription>
              A Westgard rejection rule fired on this result. Document the action you
              took before this dialog can close.
            </DialogDescription>
          </DialogHeader>
          {caForViolation && (
            <div className="rounded-md border border-red-500/20 bg-red-500/5 p-3 text-sm">
              <div className="font-semibold text-red-700">{caForViolation.rule_code}</div>
              <div className="text-xs text-red-700/80 mt-0.5">{caForViolation.detail}</div>
              {judgedNote && <div className="text-xs text-muted-foreground mt-1" data-testid="qc-judged-note">{judgedNote}</div>}
            </div>
          )}
          <div className="space-y-3">
            <div>
              <Label htmlFor="ca-action">What did you do? <span className="text-red-600">*</span></Label>
              <Textarea
                id="ca-action"
                value={caActionTaken}
                onChange={(e) => setCaActionTaken(e.target.value)}
                placeholder="e.g. Repeated control; same result. Recalibrated and reran; in range. Reagent OK, no maintenance change."
                rows={3}
              />
            </div>
            <div>
              <Label htmlFor="ca-followup">Follow-up notes</Label>
              <Textarea
                id="ca-followup"
                value={caFollowUp}
                onChange={(e) => setCaFollowUp(e.target.value)}
                placeholder="Optional: outcome of the action, who reviewed, NCE filed elsewhere"
                rows={2}
              />
            </div>
            {!isReadOnly && <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={caExcludeFromBaseline}
                onChange={(e) => setCaExcludeFromBaseline(e.target.checked)}
                className="mt-1"
              />
              <span>
                Exclude this run from the QC baseline (recommended when the cause
                was instrument or reagent, not the lot itself; keeps future Westgard
                evaluations clean).
              </span>
            </label>}
          </div>
          {caFailCount >= 1 && (
            <p className="text-xs text-amber-700">
              Having trouble saving? The result is already logged. You can close and file the corrective action later from the Daily Review.
            </p>
          )}
          <div className="flex justify-end gap-2">
            {caFailCount >= 2 && (
              <Button
                variant="outline"
                onClick={() => { setCaModalOpen(false); setCaForResultId(null); setCaForViolation(null); }}
                disabled={caSubmitting}
              >
                Close, resolve later
              </Button>
            )}
            <Button onClick={handleCaSubmit} disabled={caSubmitting || !caActionTaken.trim()}>
              {caSubmitting ? "Saving..." : "File corrective action"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* #56: soft Westgard warning (1-2s). Must-acknowledge so a 2-to-3 SD
          point is never missed at entry, but no corrective action is required.
          The result is already logged; this is acknowledge-and-proceed. */}
      <Dialog open={warnAckOpen} onOpenChange={setWarnAckOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-600" />
              QC warning
            </DialogTitle>
            <DialogDescription>
              This result logged with a Westgard warning. No corrective action is
              required, but review it before you continue.
            </DialogDescription>
          </DialogHeader>
          {warnValueLabel && (
            <div className="text-sm text-muted-foreground">
              Entered value: <span className="font-semibold text-foreground">{warnValueLabel}</span>
            </div>
          )}
          <div className="space-y-2">
            {warnViolations.map((v, i) => (
              <div
                key={v.id ?? `${v.rule_code}-${i}`}
                className="rounded-md border border-amber-500/20 bg-amber-500/5 p-3 text-sm"
              >
                <div className="font-semibold text-amber-700">{v.rule_code}</div>
                {v.detail && <div className="text-xs text-amber-700/80 mt-0.5">{v.detail}</div>}
              </div>
            ))}
          </div>
          {judgedNote && <p className="text-xs text-muted-foreground" data-testid="qc-judged-note">{judgedNote}</p>}
          <p className="text-xs text-muted-foreground">
            Logged for review at the monthly QC attestation. If a rejection rule had
            fired, a corrective action would be required instead.
          </p>
          <div className="flex justify-end">
            <Button onClick={() => setWarnAckOpen(false)}>Acknowledge and continue</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Append-only investigation notes on a saved QC point (2026-08-25
          MedStar). Read the thread and add a note; the original entry and its
          timestamp never change, each note is stamped with author + time. */}
      <Dialog open={!!noteResult} onOpenChange={(open) => { if (!open) { setNoteResult(null); setNoteText(""); } }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FlaskConical className="h-5 w-5 text-primary" />
              Investigation notes
            </DialogTitle>
            <DialogDescription>
              Append-only. The original entry and its timestamp never change. Each note is stamped with who added it and when, so the point tells its story in order.
            </DialogDescription>
          </DialogHeader>
          {noteResult && (
            <div className="space-y-3">
              <div className="rounded-md border bg-muted/40 p-2 text-xs text-muted-foreground">
                {noteResult.result_date}, value {noteResult.result_value}{noteResult.comment ? `, "${noteResult.comment}"` : ""}
              </div>
              <div className="space-y-2 max-h-64 overflow-y-auto">
                {(noteResult.notes || []).length === 0 ? (
                  <p className="text-sm text-muted-foreground">No notes yet. Add the first one below.</p>
                ) : (
                  (noteResult.notes || []).map(n => (
                    <div key={n.id} className="rounded-md border p-2 text-sm">
                      <div className="whitespace-pre-wrap">{n.note}</div>
                      <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                        <span className="font-medium">{n.author_name}</span>
                        <span>{new Date(n.created_at).toLocaleString()}</span>
                        {n.source === "staff_portal" && <Badge variant="outline" className="text-[10px]">Staff login</Badge>}
                      </div>
                    </div>
                  ))
                )}
              </div>
              {canRecord && (
                <div className="space-y-2">
                  <Textarea
                    value={noteText}
                    onChange={(e) => setNoteText(e.target.value)}
                    rows={3}
                    maxLength={2000}
                    placeholder="e.g. Westgard 1-3s. Repeated control, in range. This point was a rerun of the prior failed result."
                  />
                  <div className="flex justify-end">
                    <Button onClick={submitNote} disabled={noteSaving || !noteText.trim()}>
                      {noteSaving ? "Adding..." : "Add note"}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Add Control Lot dialog. 8 fields, 4 required (analyte, lot_number,
          mfr_mean, mfr_sd). The rest are operational metadata that the
          monthly PDF + Westgard evaluator can use but don't gate Phase 1
          functionality. */}
      <Dialog open={addLotOpen} onOpenChange={setAddLotOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Add control lot</DialogTitle>
            <DialogDescription>
              New analyte or a new lot of an existing analyte. The dropdown
              auto-selects this lot after it saves so you can log against it
              immediately.
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <Label htmlFor="new-analyte">Analyte <span className="text-red-600">*</span></Label>
              <Input
                id="new-analyte"
                value={newAnalyte}
                onChange={(e) => setNewAnalyte(e.target.value)}
                placeholder="e.g. Glucose, AST, TSH"
                autoFocus
              />
            </div>
            <div>
              <Label htmlFor="new-lot-number">Lot number <span className="text-red-600">*</span></Label>
              <Input
                id="new-lot-number"
                value={newLotNumber}
                onChange={(e) => setNewLotNumber(e.target.value)}
                placeholder="e.g. 425671"
              />
            </div>
            <div>
              <Label htmlFor="new-level">Level <span className="text-red-600">*</span></Label>
              <Input
                id="new-level"
                value={newLevel}
                onChange={(e) => setNewLevel(e.target.value)}
                placeholder="e.g. Level 1, Low, Normal"
                maxLength={24}
              />
              <div className="flex flex-wrap gap-1.5 mt-1.5">
                {["low", "mid", "high"].map((q) => (
                  <button
                    type="button"
                    key={q}
                    onClick={() => setNewLevel(q)}
                    className="text-xs capitalize rounded-full border border-input px-2 py-0.5 text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                  >
                    {q}
                  </button>
                ))}
                {pastLevels.map((q) => (
                  <button
                    type="button"
                    key={q}
                    onClick={() => setNewLevel(q)}
                    className="text-xs rounded-full border border-input px-2 py-0.5 text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                    title="Previously used in this lab"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
            <div className="sm:col-span-2">
              <Label htmlFor="new-manufacturer">Manufacturer</Label>
              <Input
                id="new-manufacturer"
                value={newManufacturer}
                onChange={(e) => setNewManufacturer(e.target.value)}
                placeholder="e.g. Bio-Rad, Roche"
              />
            </div>
            <div>
              <Label htmlFor="new-mean">Mfr mean <span className="text-red-600">*</span></Label>
              <Input
                id="new-mean"
                type="text"
                inputMode="decimal"
                value={newMfrMean}
                onChange={(e) => setNewMfrMean(e.target.value)}
                placeholder="e.g. 102.5"
              />
            </div>
            <div>
              <Label htmlFor="new-sd">Mfr SD <span className="text-red-600">*</span></Label>
              <Input
                id="new-sd"
                type="text"
                inputMode="decimal"
                value={newMfrSd}
                onChange={(e) => setNewMfrSd(e.target.value)}
                placeholder="e.g. 3.2"
              />
            </div>
            <div>
              <Label htmlFor="new-range-low">Mfr range low</Label>
              <Input id="new-range-low" type="text" inputMode="decimal" value={newRangeLow} onChange={(e) => setNewRangeLow(e.target.value)} placeholder="e.g. 92.4" />
            </div>
            <div>
              <Label htmlFor="new-range-high">Mfr range high</Label>
              <Input id="new-range-high" type="text" inputMode="decimal" value={newRangeHigh} onChange={(e) => setNewRangeHigh(e.target.value)} placeholder="e.g. 112.6" />
            </div>
            <div className="sm:col-span-2">
              <Label htmlFor="new-value-sheet">{VALUE_SHEET_LABEL} <span className="text-red-600">*</span></Label>
              <Input
                id="new-value-sheet"
                value={newValueSheet}
                onChange={(e) => setNewValueSheet(e.target.value)}
                placeholder="e.g. REV 06.24.2026, or Revised 2026-03"
                maxLength={VALUE_SHEET_MAX}
                data-testid="qc-new-value-sheet"
              />
              <p className="text-xs text-muted-foreground mt-1">Copy it from the insert in the box. A maker can revise the values for the same lot, so this says which sheet the numbers above came from.</p>
            </div>
            <div>
              <Label htmlFor="new-sd-interval">SD interval</Label>
              <Select value={newSdInterval} onValueChange={(v) => setNewSdInterval(v as "2" | "3")}>
                <SelectTrigger id="new-sd-interval"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="2">&plusmn;2 SD (default)</SelectItem>
                  <SelectItem value="3">&plusmn;3 SD</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="new-exp">Expiration date</Label>
              <Input
                id="new-exp"
                type="date"
                value={newExpiration}
                onChange={(e) => setNewExpiration(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="new-opened">Opened date</Label>
              <Input
                id="new-opened"
                type="date"
                value={newOpened}
                onChange={(e) => setNewOpened(e.target.value)}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 mt-2">
            <Button
              variant="outline"
              onClick={() => { resetAddLotForm(); setAddLotOpen(false); }}
              disabled={addLotSubmitting}
            >
              Cancel
            </Button>
            <Button
              onClick={handleAddLot}
              disabled={
                addLotSubmitting ||
                !newAnalyte.trim() ||
                !newLotNumber.trim() ||
                !newMfrMean ||
                !newMfrSd ||
                !newValueSheet.trim()
              }
            >
              {addLotSubmitting ? "Saving..." : "Add control lot"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Changeover dialog: start a replacement lot on the selected control
          line. analyte + level are fixed (carried from the prior lot); the new
          mean/SD are the incoming material's assigned values, entered fresh. */}
      <Dialog open={changeoverOpen} onOpenChange={(o) => { if (!o) resetChangeoverForm(); setChangeoverOpen(o); }}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Start new lot</DialogTitle>
            <DialogDescription>
              {selectedLot
                ? <>Replacement lot for <span className="font-medium text-foreground">{selectedLot.analyte}</span> &middot; {selectedLot.level}. The new lot becomes current{coRetirePrior ? " and the prior lot is retired" : ""}. QC re-baselines onto the new mean and SD.</>
                : "Select a control lot first."}
            </DialogDescription>
          </DialogHeader>
          {selectedLot && (
            <div className="rounded-md border border-primary/20 bg-primary/5 px-3 py-2 text-xs text-muted-foreground">
              Replacing lot <span className="font-medium text-foreground">{selectedLot.lot_number}</span> (mean {selectedLot.mfr_mean}, SD {selectedLot.mfr_sd}, &plusmn;{selectedLot.mfr_sd_interval} SD). Analyte carries forward; you can rename the level below.
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label htmlFor="co-lot-number">New lot number <span className="text-red-600">*</span></Label>
              <Input id="co-lot-number" value={coLotNumber} onChange={(e) => setCoLotNumber(e.target.value)} placeholder="e.g. 303072" autoFocus />
            </div>
            <div>
              <Label htmlFor="co-level">Level</Label>
              <Input id="co-level" value={coLevel} onChange={(e) => setCoLevel(e.target.value)} placeholder="Carried from prior lot" maxLength={24} />
            </div>
            <div>
              <Label htmlFor="co-manufacturer">Manufacturer</Label>
              <Input id="co-manufacturer" value={coManufacturer} onChange={(e) => setCoManufacturer(e.target.value)} placeholder="Carried from prior lot" />
            </div>
            <div>
              <Label htmlFor="co-mean">New mfr mean <span className="text-red-600">*</span></Label>
              <Input id="co-mean" type="text" inputMode="decimal" value={coMean} onChange={(e) => setCoMean(e.target.value)} placeholder="e.g. 4.1" />
            </div>
            <div>
              <Label htmlFor="co-sd">New mfr SD <span className="text-red-600">*</span></Label>
              <Input id="co-sd" type="text" inputMode="decimal" value={coSd} onChange={(e) => setCoSd(e.target.value)} placeholder="e.g. 0.3" />
            </div>
            <div>
              <Label htmlFor="co-range-low">New mfr range low</Label>
              <Input id="co-range-low" type="text" inputMode="decimal" value={coRangeLow} onChange={(e) => setCoRangeLow(e.target.value)} placeholder="e.g. 3.5" />
            </div>
            <div>
              <Label htmlFor="co-range-high">New mfr range high</Label>
              <Input id="co-range-high" type="text" inputMode="decimal" value={coRangeHigh} onChange={(e) => setCoRangeHigh(e.target.value)} placeholder="e.g. 4.7" />
            </div>
            <div className="sm:col-span-2">
              <Label htmlFor="co-value-sheet">{VALUE_SHEET_LABEL} <span className="text-red-600">*</span></Label>
              <Input id="co-value-sheet" value={coValueSheet} onChange={(e) => setCoValueSheet(e.target.value)} placeholder="e.g. REV 06.24.2026, or Revised 2026-03" maxLength={VALUE_SHEET_MAX} data-testid="qc-co-value-sheet" />
            </div>
            <div>
              <Label htmlFor="co-sd-interval">SD interval</Label>
              <Select value={coSdInterval} onValueChange={(v) => setCoSdInterval(v as "2" | "3")}>
                <SelectTrigger id="co-sd-interval"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="2">&plusmn;2 SD (default)</SelectItem>
                  <SelectItem value="3">&plusmn;3 SD</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="co-opened">Opened date</Label>
              <Input id="co-opened" type="date" value={coOpened} onChange={(e) => setCoOpened(e.target.value)} />
            </div>
            <div className="sm:col-span-2">
              <Label htmlFor="co-exp">Expiration date</Label>
              <Input id="co-exp" type="date" value={coExpiration} onChange={(e) => setCoExpiration(e.target.value)} />
            </div>
            <div className="sm:col-span-2">
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" checked={coRetirePrior} onChange={(e) => setCoRetirePrior(e.target.checked)} className="mt-1" />
                <span>
                  Retire the prior lot (recommended). Keeps one active lot per control
                  line. Uncheck only to run both lots in parallel during a crossover study.
                </span>
              </label>
            </div>
          </div>
          <div className="flex justify-end gap-2 mt-2">
            <Button
              variant="outline"
              onClick={() => { resetChangeoverForm(); setChangeoverOpen(false); }}
              disabled={coSubmitting}
            >
              Cancel
            </Button>
            <Button
              onClick={handleChangeover}
              disabled={coSubmitting || !coLotNumber.trim() || !coMean || !coSd || !coValueSheet.trim()}
            >
              {coSubmitting ? "Starting..." : "Start new lot"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* QCVS: correct a lot's manufacturer values in place, from the value sheet on the insert, with a reason. The lab's other
          active lots with the same lot number and level can take the same values in the same step, each with its own audit row. */}
      <Dialog open={corrOpen} onOpenChange={(o) => { if (!o) setCorrData(null); setCorrOpen(o); }}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto" data-testid="qc-correct-dialog">
          <DialogHeader>
            <DialogTitle>Correct manufacturer values</DialogTitle>
            <DialogDescription>
              {corrData
                ? <>Lot <span className="font-medium text-foreground">{corrData.lot.lot_number}</span> &middot; {corrData.lot.analyte} &middot; {corrData.lot.level}. Enter the values as printed on the value sheet in the box.</>
                : "Loading the lot's values..."}
            </DialogDescription>
          </DialogHeader>
          {corrLoading || !corrData ? (
            <p className="text-sm text-muted-foreground">Loading...</p>
          ) : (
            <>
              <div className="rounded-md border border-primary/20 bg-primary/5 px-3 py-2 text-xs text-muted-foreground" data-testid="qc-correct-now">
                On file now: mean {corrData.lot.mfr_mean ?? "-"}, SD {corrData.lot.mfr_sd ?? "-"}, &plusmn;{corrData.lot.mfr_sd_interval ?? "-"} SD, range {rangeText(corrData.lot.mfr_range_low, corrData.lot.mfr_range_high)}. {valueSheetLine(corrData.lot.mfr_value_source)}.
              </div>
              <p className="text-sm font-medium text-foreground" data-testid="qc-correct-effect">{corrData.effect || CORRECTION_EFFECT}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="corr-mean">Mfr mean <span className="text-red-600">*</span></Label>
                  <Input id="corr-mean" type="text" inputMode="decimal" value={corrMean} onChange={(e) => setCorrMean(e.target.value)} />
                </div>
                <div>
                  <Label htmlFor="corr-sd">Mfr SD <span className="text-red-600">*</span></Label>
                  <Input id="corr-sd" type="text" inputMode="decimal" value={corrSd} onChange={(e) => setCorrSd(e.target.value)} />
                </div>
                <div>
                  <Label htmlFor="corr-low">Mfr range low</Label>
                  <Input id="corr-low" type="text" inputMode="decimal" value={corrLow} onChange={(e) => setCorrLow(e.target.value)} />
                </div>
                <div>
                  <Label htmlFor="corr-high">Mfr range high</Label>
                  <Input id="corr-high" type="text" inputMode="decimal" value={corrHigh} onChange={(e) => setCorrHigh(e.target.value)} />
                </div>
                <div>
                  <Label htmlFor="corr-interval">SD interval</Label>
                  <Select value={corrInterval} onValueChange={(v) => setCorrInterval(v as "2" | "3")}>
                    <SelectTrigger id="corr-interval"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="2">&plusmn;2 SD</SelectItem>
                      <SelectItem value="3">&plusmn;3 SD</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="sm:col-span-2">
                  <Label htmlFor="corr-value-sheet">{VALUE_SHEET_LABEL} <span className="text-red-600">*</span></Label>
                  <Input id="corr-value-sheet" value={corrSheet} onChange={(e) => setCorrSheet(e.target.value)} placeholder="e.g. REV 06.24.2026, or Revised 2026-03" maxLength={VALUE_SHEET_MAX} data-testid="qc-correct-value-sheet" />
                </div>
                <div className="sm:col-span-2">
                  <Label htmlFor="corr-reason">Reason for the correction <span className="text-red-600">*</span></Label>
                  <Textarea id="corr-reason" value={corrReason} onChange={(e) => setCorrReason(e.target.value)} rows={2} maxLength={CORRECTION_REASON_MAX} placeholder="e.g. The insert in the box is the June revision; the lot held the March values." data-testid="qc-correct-reason" />
                  <p className="text-xs text-muted-foreground mt-1">{corrReason.length} of {CORRECTION_REASON_MAX} characters</p>
                </div>
              </div>
              {corrData.other_lots.length > 0 && (
                <div className="rounded-md border px-3 py-2" data-testid="qc-correct-other-lots">
                  <p className="text-sm font-medium text-foreground">Other lots running this control</p>
                  <p className="text-xs text-muted-foreground mb-2">The lab's other active lots with lot number {corrData.lot.lot_number} and level {corrData.lot.level}. Tick any that take the same values; each gets its own record of this correction.</p>
                  <div className="space-y-2">
                    {corrData.other_lots.map((o) => (
                      <label key={o.id} className="flex items-start gap-2 text-sm">
                        <input
                          type="checkbox"
                          className="mt-1"
                          checked={corrApply.includes(o.id)}
                          onChange={(e) => setCorrApply((cur) => e.target.checked ? [...cur, o.id] : cur.filter((x) => x !== o.id))}
                          data-testid={`qc-correct-apply-${o.id}`}
                        />
                        <span className="min-w-0 break-words">
                          <span className="font-medium text-foreground">{o.analyte}</span> &middot; {o.level} &middot; lot {o.lot_number}
                          <span className="block text-xs text-muted-foreground">Now mean {o.mfr_mean ?? "-"}, SD {o.mfr_sd ?? "-"}, range {rangeText(o.mfr_range_low, o.mfr_range_high)}. {valueSheetLine(o.mfr_value_source)}.</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => { setCorrOpen(false); setCorrData(null); }} disabled={corrSubmitting}>Cancel</Button>
                <Button
                  onClick={handleCorrection}
                  disabled={corrSubmitting || !corrMean.trim() || !corrSd.trim() || !corrSheet.trim() || !corrReason.trim() || !corrData.can_correct}
                  data-testid="qc-correct-save"
                >
                  {corrSubmitting ? "Saving..." : corrApply.length ? `Correct ${corrApply.length + 1} lots` : "Correct this lot"}
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
