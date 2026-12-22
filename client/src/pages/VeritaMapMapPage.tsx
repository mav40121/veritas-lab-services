import { normalizeSpecimen, SPECIMEN_SUGGESTIONS, SPECIMEN_MAX_LENGTH, specimenLabel } from "@shared/veritamapSpecimen";
import { normalizeCondition, CONDITION_SUGGESTIONS, CONDITION_MAX_LENGTH } from "@shared/veritamapCondition";
import { refRangeEntered, bandAttestCounts } from "@shared/refRangeEntered";
import { labTodayIso, labDayOf } from "@/lib/labDate";
import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Link, useRoute, useLocation } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { saveAs } from "file-saver";
import { useIsReadOnly } from "@/components/SubscriptionBanner";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { DateEntry } from "@/components/ui/date-entry";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ModuleHowToCard } from "@/components/ModuleHowToCard";
import {
  ArrowLeft,
  Copy,
  Download,
  Edit,
  FlaskConical,
  AlertTriangle,
  CheckCircle2,
  AlertOctagon,
  AlertCircle,
  ChevronRight,
  ChevronDown,
  Filter,
  GitMerge,
  Info,
  FileText,
} from "lucide-react";
import { ifuSearchUrl, isValidIfuUrl } from "@shared/ifu";
import { useToast } from "@/hooks/use-toast";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useMemberships } from "@/hooks/useMemberships";
import { getUser } from "@/lib/auth";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { REVISION_IN_PROGRESS_NOTE } from "@shared/policyApprovedVersion";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

// ── Types ─────────────────────────────────────────────────────────────────────

type Complexity = "MODERATE" | "HIGH" | "WAIVED";
type Role = "Primary" | "Backup" | "Satellite" | "POC" | "Reference";

interface InstrumentOnTest {
  id: number;
  instrument_name: string;
  role: Role;
  serial_number?: string | null;
  nickname?: string | null;
  ifu_url?: string | null;
  instrument_test_id?: number;
  cal_ver_exempt?: 0 | 1;
}

interface CorrelationRecord {
  id: number;
  test_a_id: number;
  test_b_id: number;
  correlation_group_id?: number | null;
  correlation_method?: string | null;
  acceptable_criteria?: string | null;
  actual_bias_or_sd?: string | null;
  pass_fail?: string | null;
  work_performed_date?: string | null;
  signoff_date?: string | null;
  signoff_by_user_id?: number | null;
  signoff_by_name?: string | null;
  next_due?: string | null;
  notes?: string | null;
  partner_test_id: number;
  partner_analyte: string;
  partner_map_id: number;
  partner_map_name: string;
  partner_instrument?: string | null;
  // 1 when test_a_id == test_b_id: an intra-row Pri↔Backup correlation on a
  // single analyte that has multiple methods listed in instrument_source.
  is_self_pair?: 0 | 1;
}

interface SopLink {
  document_id: number;
  title: string | null;
  status: string | null;
  last_review: string | null;
  next_review: string | null;
  overdue: boolean;
  reason: string | null;
  // BUG-165: a newer revision is a draft or in review; the approved version still stands, so the link is current.
  revision_in_progress?: boolean;
}
// The SOP date a sort or a count should use: the linked policy's last review, else the hand-entered date.
const sopDate = (t: { sop_link?: SopLink | null; last_sop_review?: string | null }) => (t.sop_link ? t.sop_link.last_review : t.last_sop_review) ?? null;

interface TestRecord {
  id: number;
  analyte: string;
  specialty: string;
  complexity: Complexity;
  instruments: InstrumentOnTest[];
  correlations?: CorrelationRecord[];
  last_cal_ver?: string | null;
  last_method_comp?: string | null;
  last_precision?: string | null;
  last_sop_review?: string | null;
  // Parking lot #93: the SOP linked to a VeritaDC policy (server/veritamapSopLink.ts). When set, the map reads the
  // policy's review state instead of last_sop_review.
  sop_document_id?: number | null;
  sop_link?: SopLink | null;
  notes?: string;
  // True when EVERY active instrument row carrying this analyte has a
  // linearity / cal ver exemption flag (server-derived; parking lot #77).
  cal_ver_exempt?: boolean;
  // Per-test "cal ver not applicable" with the lab's reason (#77 part B).
  cal_ver_na?: 0 | 1;
  cal_ver_na_reason?: string | null;
  // Per-test "correlation / method comparison not applicable" with the lab's reason (BUG-015).
  method_comp_na?: 0 | 1;
  method_comp_na_reason?: string | null;
  // Distinct instruments across this test's correlation group, and the other
  // analytes in it: a manual differential's "Lymphocytes" groups with the
  // analyzer's "LYMPH%" (server-derived; parking lot #76).
  correlation_instrument_count?: number;
  correlation_peers?: string[];
  correlation_peer_instruments?: { analyte: string; instrument_name: string; role: string; map_name?: string | null }[];
  // BUG-016: this map's NONWAIVED instruments for the test (the ones the correlation count uses).
  correlation_local_instruments?: InstrumentOnTest[];
}

// #76: correlation is required when 2+ instruments run the test, counting the
// other names the same measurand goes by on this map (manual diff vs analyzer).
function correlationInstrumentCount(t: { instruments?: unknown[]; correlation_instrument_count?: number }): number {
  return t.correlation_instrument_count ?? (t.instruments ?? []).length;
}

// BUG-018: the comparison requirement itself (42 CFR 493.1281(a)): a nonwaived test that 2+ nonwaived instruments
// run lab-wide. Every count of "method comp missing" uses this, never complexity alone.
function methodCompRequired(t: { complexity?: string | null; instruments?: unknown[]; correlation_instrument_count?: number; method_comp_na?: number }): boolean {
  return t.complexity !== "WAIVED" && t.method_comp_na !== 1 && correlationInstrumentCount(t) >= 2; // BUG-015: N/A with a reason
}

interface AnalyteValues {
  ref_range_low?: string | null;
  ref_range_high?: string | null;
  critical_low?: string | null;
  critical_high?: string | null;
  units?: string | null;
  // Wave A4 provenance: MEC review of critical values (MEC
  // Laboratories values are a starting point; the MEC owns the final values)
  // and director-or-designee attestation per 42 CFR 493.1253, which locks
  // the reference range until an owner/admin unlocks it.
  mec_reviewed_at?: string | null;
  mec_reviewed_by?: string | null;
  ref_attested_at?: string | null;
  ref_attested_by?: string | null;
  ref_attested_title?: string | null;
  ref_locked?: number | null;
  // Age/sex band. An analyte can carry several sets of values, because real labs
  // stratify by age (peds vs adult) and sex. Almost every analyte has exactly one
  // band, the "All ages" default, which is what a row meant before bands existed.
  // These travel with the row, so PUTting the object back addresses its own band.
  age_min_days?: number;
  age_max_days?: number;
  sex?: string;
  // Specimen type (2026-10-19, REQ-079): the third part of the band. "" = all specimen types.
  specimen_type?: string;
  // Collection condition (2026-12-22, Q115 = 1): the fourth part of the band ("AM", "PM", "Luteal phase"). "" = none.
  condition_label?: string;
  band_label?: string | null;
}

// Mirrors ALL_AGES_BAND in server/routes.ts. age_max_days is an UNBOUNDED
// sentinel rather than null because SQLite treats NULLs as DISTINCT inside a
// UNIQUE index (see server/db.ts).
const ALL_AGES = { age_min_days: 0, age_max_days: 999999, sex: "A", specimen_type: "", condition_label: "", band_label: "All ages" };
const isAllAgesBand = (b?: AnalyteValues) =>
  !b || ((b.age_min_days ?? 0) === ALL_AGES.age_min_days && (b.age_max_days ?? ALL_AGES.age_max_days) === ALL_AGES.age_max_days && (b.sex ?? "A") === ALL_AGES.sex && (b.specimen_type ?? "") === "" && (b.condition_label ?? "") === "");
const sameBand = (a: AnalyteValues, b: AnalyteValues) =>
  (a.age_min_days ?? 0) === (b.age_min_days ?? 0) &&
  (a.age_max_days ?? ALL_AGES.age_max_days) === (b.age_max_days ?? ALL_AGES.age_max_days) &&
  (a.sex ?? "A") === (b.sex ?? "A") &&
  (a.specimen_type ?? "") === (b.specimen_type ?? "") &&
  (a.condition_label ?? "") === (b.condition_label ?? "");
// Display name for a band. Falls back to deriving one so a row written by an
// older client (band_label null) still reads sensibly.
function bandName(b: AnalyteValues): string {
  const specimen = b.specimen_type ? ` · ${b.specimen_type}` : "";
  const base = ageSexName(b);
  // A band saved with a condition carries it in its label already ("18 y and older, AM"); one without a label gets it added.
  const condition = b.condition_label && !base.includes(b.condition_label) ? ` · ${b.condition_label}` : "";
  return base + specimen + condition;
}
function ageSexName(b: AnalyteValues): string {
  if (b.band_label) return b.band_label;
  const min = b.age_min_days ?? 0;
  const max = b.age_max_days ?? ALL_AGES.age_max_days;
  const fmt = (d: number) => (d % 365 === 0 ? `${d / 365} y` : `${d} d`);
  let age: string;
  if (min === 0 && max === ALL_AGES.age_max_days) age = "All ages";
  else if (max === ALL_AGES.age_max_days) age = `${fmt(min)} and older`;
  else if (min === 0) age = `0 to ${fmt(max)}`;
  else age = `${fmt(min)} to ${fmt(max)}`;
  const s = b.sex ?? "A";
  return age + (s === "F" ? ", female" : s === "M" ? ", male" : "");
}

interface AmrEntry {
  amr_low?: string | null; amr_high?: string | null;
  amr_attested_at?: string | null; amr_attested_by?: string | null;
  amr_attested_title?: string | null; amr_locked?: number | null;
  // 2026-10-19 (REQ-079 / REQ-080): AMR rows are per specimen type, with the lab-entered reportable range.
  specimen_type?: string;
  reportable_low?: string | null; reportable_high?: string | null; max_dilution?: string | null;
}
// One analyte's AMR rows for the instruments that run it, keyed `${instrumentId}::${specimenType}`.
type AmrRowsByKey = Record<string, AmrEntry>;
// The editor's working copy for the active specimen type, keyed by instrument id.
interface AmrValues {
  [instrumentId: number]: AmrEntry;
}
type AmrSaveValues = { amr_low: string; amr_high: string; reportable_low: string; reportable_high: string; max_dilution: string; specimen_type: string };

interface MapDetail {
  id: number;
  name: string;
  updated_at: string;
  tests: TestRecord[];
  // Server-reported: may THIS user write to this lab's VeritaMap (owner /
  // active admin / org admin / edit seat). Absent on the legacy unscoped route.
  editAccess?: boolean;
}

interface IntelligenceData {
  correlationsRequired: { analyte: string; instruments: InstrumentOnTest[] }[];
  calVerRequired: number;
  compliantTests: number;
}

// ── CFR mapping ───────────────────────────────────────────────────────────────

const CFR_MAP: Record<string, string> = {
  "General Chemistry": "§493.931",
  "Routine Chemistry": "§493.931",
  Hematology: "§493.941",
  Coagulation: "§493.941",
  "General Immunology": "§493.927",
  Endocrinology: "§493.933",
  Toxicology: "§493.937",
  Immunohematology: "§493.959",
  Urinalysis: "",
  "Blood Gas": "§493.931",
  Microbiology: "§§493.911-493.919",
  // Catalog specialty names (kept in sync with server/veritamapData.ts CFR_MAP).
  Chemistry: "§493.931",
  Electrolytes: "§493.931",
  Cardiac: "§493.931",
  "Point of Care": "§493.931",
  Immunology: "§493.927",
  "Syphilis Serology": "§493.923",
  "Blood Bank": "§493.959",
  Hemostasis: "§493.941",
  Bacteriology: "§493.911",
  Mycobacteriology: "§493.913",
  Mycology: "§493.915",
  Parasitology: "§493.917",
  Virology: "§493.919",
  Cytology: "§493.945",
  Histopathology: "",
  Genetics: "",
};

function getCFR(specialty: string): string {
  return CFR_MAP[specialty] ?? "§493.931";
}

// ── Specialty styling ─────────────────────────────────────────────────────────

const SPECIALTY_COLORS: Record<
  string,
  { bg: string; text: string; badge: string }
> = {
  "General Chemistry": {
    bg: "bg-blue-50 dark:bg-blue-950/20",
    text: "text-blue-700 dark:text-blue-300",
    badge: "bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300",
  },
  "Routine Chemistry": {
    bg: "bg-blue-50 dark:bg-blue-950/20",
    text: "text-blue-700 dark:text-blue-300",
    badge: "bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300",
  },
  Hematology: {
    bg: "bg-red-50 dark:bg-red-950/20",
    text: "text-red-700 dark:text-red-300",
    badge: "bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-300",
  },
  Coagulation: {
    bg: "bg-orange-50 dark:bg-orange-950/20",
    text: "text-orange-700 dark:text-orange-300",
    badge:
      "bg-orange-100 text-orange-700 dark:bg-orange-950/40 dark:text-orange-300",
  },
  "General Immunology": {
    bg: "bg-purple-50 dark:bg-purple-950/20",
    text: "text-purple-700 dark:text-purple-300",
    badge:
      "bg-purple-100 text-purple-700 dark:bg-purple-950/40 dark:text-purple-300",
  },
  Endocrinology: {
    bg: "bg-violet-50 dark:bg-violet-950/20",
    text: "text-violet-700 dark:text-violet-300",
    badge:
      "bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300",
  },
  Toxicology: {
    bg: "bg-amber-50 dark:bg-amber-950/20",
    text: "text-amber-700 dark:text-amber-300",
    badge:
      "bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
  },
  Immunohematology: {
    bg: "bg-pink-50 dark:bg-pink-950/20",
    text: "text-pink-700 dark:text-pink-300",
    badge:
      "bg-pink-100 text-pink-700 dark:bg-pink-950/40 dark:text-pink-300",
  },
  Urinalysis: {
    bg: "bg-yellow-50 dark:bg-yellow-950/20",
    text: "text-yellow-700 dark:text-yellow-300",
    badge:
      "bg-yellow-100 text-yellow-700 dark:bg-yellow-950/40 dark:text-yellow-300",
  },
  "Blood Gas": {
    bg: "bg-sky-50 dark:bg-sky-950/20",
    text: "text-sky-700 dark:text-sky-300",
    badge: "bg-sky-100 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300",
  },
  Microbiology: {
    bg: "bg-green-50 dark:bg-green-950/20",
    text: "text-green-700 dark:text-green-300",
    badge:
      "bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-300",
  },
};

function getSpecialtyStyle(specialty: string) {
  return (
    SPECIALTY_COLORS[specialty] ?? {
      bg: "bg-slate-50 dark:bg-slate-950/20",
      text: "text-slate-600 dark:text-slate-300",
      badge: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
    }
  );
}

// ── Role badge ────────────────────────────────────────────────────────────────

const ROLE_STYLES: Record<Role, string> = {
  Primary: "bg-teal-100 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300",
  Backup: "bg-blue-100 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300",
  Satellite: "bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300",
  Reference: "bg-purple-100 text-purple-700 dark:bg-purple-950/50 dark:text-purple-300",
  POC: "bg-green-100 text-green-700 dark:bg-green-950/50 dark:text-green-300",
};

function InstrumentBadge({ instr, analyte, onIfu }: { instr: InstrumentOnTest; analyte?: string; onIfu?: () => void }) {
  const roleStyle = ROLE_STYLES[instr.role] ?? "bg-muted text-muted-foreground";
  // IFU: link the lab's stored exact package insert if present; otherwise a
  // manufacturer + analyte scoped search ("easy pull"). Never a fabricated deep link.
  const exact = instr.ifu_url && instr.ifu_url.trim() ? instr.ifu_url.trim() : null;
  const ifuHref = exact || ifuSearchUrl(instr.instrument_name, analyte);
  return (
    <span className="inline-flex flex-col mr-1 mb-0.5">
      <span className="inline-flex items-center gap-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded border border-border bg-muted/50 whitespace-nowrap">
        <span className="truncate max-w-[90px]">{instr.instrument_name}</span>
        <span className={`ml-1 px-1 py-0 rounded text-[9px] font-semibold ${roleStyle}`}>
          {instr.role}
        </span>
      </span>
      <span className="inline-flex items-center gap-1.5 px-1.5">
        {instr.serial_number && (
          <span className="text-[9px] text-muted-foreground">S/N: {instr.serial_number}</span>
        )}
        <a
          href={ifuHref}
          target="_blank"
          rel="noopener noreferrer"
          title={exact ? "Open the stored IFU (package insert)" : "Find the manufacturer IFU for this assay"}
          className="text-[9px] text-primary hover:underline inline-flex items-center gap-0.5"
        >
          <FileText size={9} />{exact ? "IFU" : "Find IFU"}
        </a>
        {onIfu && instr.instrument_test_id ? (
          <button
            type="button"
            onClick={onIfu}
            title={exact ? "Change the stored IFU link" : "Store this test's IFU link"}
            className="text-[9px] text-muted-foreground hover:text-primary hover:underline"
            data-testid={`ifu-set-${instr.instrument_test_id}`}
          >
            {exact ? "Change" : "Set link"}
          </button>
        ) : null}
      </span>
    </span>
  );
}

// ── Date status logic ─────────────────────────────────────────────────────────

type DateStatus = "ok" | "due-soon" | "overdue" | "missing";

function getDateStatus(
  dateStr: string | null | undefined,
  maxMonths: number,
  warningDays = 30
): DateStatus {
  if (!dateStr) return "missing";
  const date = new Date(dateStr);
  if (isNaN(date.getTime())) return "missing";
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffDays = diffMs / (1000 * 60 * 60 * 24);
  const maxDays = maxMonths * 30.44 + 20;
  if (diffDays > maxDays) return "overdue";
  if (diffDays > maxDays - warningDays) return "due-soon";
  return "ok";
}

function StatusDot({ status }: { status: DateStatus }) {
  if (status === "ok")
    return <span className="inline-block w-2 h-2 rounded-full bg-emerald-500 shrink-0" />;
  if (status === "due-soon")
    return <span className="inline-block w-2 h-2 rounded-full bg-amber-400 shrink-0" />;
  if (status === "overdue")
    return <span className="inline-block w-2 h-2 rounded-full bg-red-500 shrink-0" />;
  return (
    <span className="inline-block w-2 h-2 rounded-full bg-muted-foreground/40 border border-muted-foreground/30 shrink-0" />
  );
}

function DateCell({
  value,
  onChange,
  maxMonths,
  warningDays,
  disabled,
  locked,
}: {
  value: string | null | undefined;
  onChange: (v: string) => void;
  maxMonths: number;
  warningDays?: number;
  disabled?: boolean;
  locked?: boolean;
}) {
  const status = disabled
    ? ("ok" as DateStatus)
    : getDateStatus(value, maxMonths, warningDays);
  const borderClass =
    !disabled && status === "overdue"
      ? "border-red-400 focus:ring-red-400/30"
      : !disabled && status === "due-soon"
      ? "border-amber-400 focus:ring-amber-400/30"
      : !disabled && status === "missing"
      ? "border-muted-foreground/20"
      : "border-input";

  // Shared DateEntry (parking lot #78, 2026-10-07): typed MM/DD/YYYY with the
  // slashes inserted, paste, calendar popover and Today, in place of the
  // native date control that was unusable at this cell size.
  return (
    <div className="flex items-center gap-1.5">
      {!disabled && <StatusDot status={status} />}
      <DateEntry
        size="sm"
        value={value || ""}
        onChange={onChange}
        disabled={disabled || locked}
        inputClassName={`${borderClass} ${disabled ? "opacity-40 cursor-not-allowed" : ""}`}
      />
    </div>
  );
}

// ── Complexity badge ──────────────────────────────────────────────────────────

// Mirrors the helper in VeritaMapBuildPage. Blood bank compatibility tests
// are HIGH complexity per 42 CFR 493.17 (transfusion services); the asterisk
// + tooltip signals that the classification depends on the transfusion-use
// context (which is virtually always the case in clinical labs).
const TRANSFUSION_COMPAT_PATTERN = /(^ABO\b|^Rh\b|^Antibody [Ss]creen|^Antibody [Ss]creening|^Antibody [Ii]dentification|[Cc]rossmatch|^DAT\b|[Dd]irect [Aa]ntiglobulin|[Ii]ndirect [Aa]ntiglobulin|^Phenotyping|^Immediate [Ss]pin)/;
const BLOOD_BANK_SPECIALTIES = new Set(["Blood Bank", "Immunohematology"]);
function isTransfusionCompatibilityTest(analyte: string, specialty: string): boolean {
  if (!BLOOD_BANK_SPECIALTIES.has(specialty)) return false;
  return TRANSFUSION_COMPAT_PATTERN.test(analyte);
}
const TRANSFUSION_NOTE = "Classified HIGH complexity when used for transfusion services (the dominant use case in clinical labs). Per 42 CFR 493.17.";

function ComplexityBadge({ complexity, analyte, specialty }: { complexity: Complexity; analyte?: string; specialty?: string }) {
  const isCompat = analyte && specialty && isTransfusionCompatibilityTest(analyte, specialty);
  const title = isCompat ? TRANSFUSION_NOTE : undefined;
  const asterisk = isCompat ? <sup className="ml-0.5">*</sup> : null;
  if (complexity === "WAIVED")
    return (
      <Badge title={title} className="text-[10px] px-1.5 py-0 border-0 bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
        WAIVED{asterisk}
      </Badge>
    );
  if (complexity === "HIGH")
    return (
      <Badge title={title} className="text-[10px] px-1.5 py-0 border-0 bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-300">
        HIGH{asterisk}
      </Badge>
    );
  return (
    <Badge title={title} className="text-[10px] px-1.5 py-0 border-0 bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
      MODERATE{asterisk}
    </Badge>
  );
}

// ── Intelligence Banner ───────────────────────────────────────────────────────

function IntelligenceBanner({
  intelligence,
  onAnalyteClick,
}: {
  intelligence: IntelligenceData;
  onAnalyteClick: (analyte: string) => void;
}) {
  const { correlationsRequired, calVerRequired, compliantTests } = intelligence;

  return (
    <div className="rounded-xl border-2 border-red-200 dark:border-red-900/60 bg-gradient-to-br from-red-50 to-amber-50/30 dark:from-red-950/30 dark:to-amber-950/10 overflow-hidden mb-5 shadow-sm">
      {/* Banner header */}
      <div className="px-4 pt-3 pb-2 flex items-center gap-2 border-b border-red-200/60 dark:border-red-900/40">
        <GitMerge size={15} className="text-red-600 dark:text-red-400 shrink-0" />
        <span className="text-sm font-bold text-red-800 dark:text-red-200">
          VeritaMap® Intelligence
        </span>
        <span className="text-xs text-red-600/70 dark:text-red-400/70 ml-1">
          - Cross-instrument correlation & compliance engine
        </span>
      </div>

      {/* Stats row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-red-200/50 dark:divide-red-900/30">
        {/* Correlations */}
        <div className="px-4 py-3">
          <div className="flex items-center gap-1.5 mb-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-red-500 shrink-0" />
            <span className="text-sm font-bold text-red-700 dark:text-red-300">
              {correlationsRequired.length} Correlation
              {correlationsRequired.length !== 1 ? "s" : ""} Required
            </span>
          </div>
          {correlationsRequired.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {correlationsRequired.slice(0, 8).map(({ analyte }) => (
                <button
                  key={analyte}
                  type="button"
                  onClick={() => onAnalyteClick(analyte)}
                  className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 hover:bg-red-200 dark:hover:bg-red-900/60 transition-colors border border-red-200/60 dark:border-red-800/40"
                >
                  {analyte}
                </button>
              ))}
              {correlationsRequired.length > 8 && (
                <span className="text-[11px] text-red-600/70 dark:text-red-400/70 px-1 py-0.5">
                  +{correlationsRequired.length - 8} more
                </span>
              )}
            </div>
          ) : (
            <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
              No correlations required
            </p>
          )}
          <p className="text-[10px] text-muted-foreground mt-1.5">
            Click any analyte to jump to its row
          </p>
        </div>

        {/* Cal Ver */}
        <div className="px-4 py-3">
          <div className="flex items-center gap-1.5 mb-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-amber-400 shrink-0" />
            <span className="text-sm font-bold text-amber-700 dark:text-amber-300">
              {calVerRequired} Cal Verification
              {calVerRequired !== 1 ? "s" : ""} Required
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            Non-waived tests require cal ver every 6 months.
          </p>
          <p className="text-[10px] text-muted-foreground/70 mt-1">
            42 CFR §493.1255
          </p>
        </div>

        {/* Compliant */}
        <div className="px-4 py-3">
          <div className="flex items-center gap-1.5 mb-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
            <span className="text-sm font-bold text-emerald-700 dark:text-emerald-300">
              {compliantTests} Tests Fully Compliant
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            Dates on file and within schedule.
          </p>
          <div className="mt-2">
            {correlationsRequired.length > 0 ? (
              <Link
                href={`/veritacheck?studyType=method_comparison&analyte=${encodeURIComponent(correlationsRequired[0].analyte)}&instrument1=${encodeURIComponent(correlationsRequired[0].instruments[0]?.instrument_name || "")}&instrument2=${encodeURIComponent(correlationsRequired[0].instruments[1]?.instrument_name || "")}`}
                className="inline-flex items-center text-[11px] font-semibold text-primary hover:underline"
              >
                <FlaskConical size={10} className="mr-1" />
                Run Study &rarr;
                <ChevronRight size={10} className="ml-0.5" />
              </Link>
            ) : (
              <Link
                href="/veritacheck"
                className="inline-flex items-center text-[11px] font-semibold text-primary hover:underline"
              >
                <FlaskConical size={10} className="mr-1" />
                Run a Study in VeritaCheck{"\u00AE"}
                <ChevronRight size={10} className="ml-0.5" />
              </Link>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Excel Export ──────────────────────────────────────────────────────────────

async function exportExcel(mapId: number, mapName: string, activeLabId?: number | null): Promise<void> {
  const token = localStorage.getItem("veritas_token");
  const excelUrl = activeLabId
    ? `${API_BASE}/api/labs/${activeLabId}/veritamap/maps/${mapId}/excel`
    : `${API_BASE}/api/veritamap/maps/${mapId}/excel`;
  const res = await fetch(
    excelUrl,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
    }
  );
  if (!res.ok) throw new Error("Excel generation failed");
  const blob = await res.blob();
  const date = labTodayIso();
  const safeName = mapName.replace(/[^a-zA-Z0-9_\- ]/g, "").trim();
  saveAs(blob, `VeritaMap_${safeName}_${date}.xlsx`);
}

// ── Compliance score ──────────────────────────────────────────────────────────

// Calibration verification is not owed on a WAIVED test, nor on a test whose
// every active instrument row carries a linearity / cal ver exemption flag
// (the flags the lab sets on the instrument rows). Before 2026-10-07 the map
// page only honored WAIVED, so a lab that had marked its hematology tests
// exempt still saw "45 Cal Verifications Required" and a 0 percent score
// (parking lot #77, Milford CCL).
function calVerExempt(t: TestRecord): boolean {
  return t.complexity === "WAIVED" || t.cal_ver_exempt === true || t.cal_ver_na === 1;
}

// Reasons offered when a lab marks a test's calibration verification not
// applicable (#77 part B). "Other" takes free text. Stored on the test row
// and shown wherever the cal ver status appears, so a surveyor sees the why.
const CAL_VER_NA_REASONS = [
  "Qualitative method; no calibration to verify",
  "No user calibration on this device",
  "Manufacturer-calibrated single-use device",
  "Other",
] as const;

// One "not applicable, with a reason" popover for any per-test requirement (cal ver #77 part B, correlation
// BUG-015). testIdPrefix keeps each control's test ids distinct ("cal-ver-na-open", "method-comp-na-open", ...).
function NaReasonControl({ onApply, reasons, heading, title, testIdPrefix }: {
  onApply: (reason: string) => void; reasons: readonly string[]; heading: string; title: string; testIdPrefix: string;
}) {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<string>(reasons[0]);
  const [other, setOther] = useState("");
  const reason = choice === "Other" ? other.trim() : choice;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid={`${testIdPrefix}-open`}
          className="text-[9px] text-primary hover:underline"
          title={title}
        >
          N/A
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-3 text-xs" align="start" data-testid={`${testIdPrefix}-popover`}>
        <div className="font-semibold mb-1.5">{heading}</div>
        <div className="space-y-1">
          {reasons.map((r, idx) => (
            <label key={r} className="flex items-start gap-2 cursor-pointer">
              <input type="radio" name={`${testIdPrefix}-reason`} className="mt-0.5" checked={choice === r} onChange={() => setChoice(r)} data-testid={`${testIdPrefix}-reason-${idx}`} />
              <span>{r}</span>
            </label>
          ))}
        </div>
        {choice === "Other" && (
          <Input
            className="mt-2 h-7 text-xs"
            placeholder="Reason a surveyor will read"
            value={other}
            onChange={(e) => setOther(e.target.value)}
            data-testid={`${testIdPrefix}-other`}
          />
        )}
        <div className="flex justify-end gap-2 mt-3">
          <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setOpen(false)}>Cancel</Button>
          <Button type="button" size="sm" className="h-7 text-xs" disabled={!reason} data-testid={`${testIdPrefix}-save`}
            onClick={() => { onApply(reason); setOpen(false); }}>
            Mark not applicable
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function CalVerNaControl({ onApply }: { onApply: (reason: string) => void }) {
  return (
    <NaReasonControl onApply={onApply} reasons={CAL_VER_NA_REASONS} testIdPrefix="cal-ver-na"
      heading="Calibration verification not applicable" title="Mark calibration verification not applicable for this test" />
  );
}

// BUG-015 (Michael Q65, 2026-10-10): correlation is required when 2+ nonwaived instruments run the same test, matched
// by name. Some CMS analyte names are generic (ANTIMICROBIAL across panels for different organism groups; a fern
// test under Body Fluid Microscopic Elements), so a name match is not the same test and 42 CFR 493.1281(a) does not
// apply. The lab marks it not applicable with a reason a surveyor can read.
const METHOD_COMP_NA_REASONS = [
  "Different tests that share a generic CMS analyte name",
  "Panels cover different organism groups",
  "Other",
] as const;

function MethodCompNaControl({ onApply }: { onApply: (reason: string) => void }) {
  return (
    <NaReasonControl onApply={onApply} reasons={METHOD_COMP_NA_REASONS} testIdPrefix="method-comp-na"
      heading="Correlation / method comparison not applicable" title="Mark correlation / method comparison not applicable for this test" />
  );
}

function calcCompliance(tests: TestRecord[]): {
  score: number;
  calVerOverdue: number;
  methodCompMissing: number;
  sopOverdue: number;
} {
  const nonWaived = tests.filter((t) => t.complexity !== "WAIVED");
  if (nonWaived.length === 0)
    return { score: 100, calVerOverdue: 0, methodCompMissing: 0, sopOverdue: 0 };

  let calVerOverdue = 0;
  let methodCompMissing = 0;
  let sopOverdue = 0;

  for (const t of nonWaived) {
    const cvStatus = calVerExempt(t) ? ("ok" as DateStatus) : getDateStatus(t.last_cal_ver, 6);
    // BUG-018: a method comparison is due only where 2+ nonwaived instruments run the test (42 CFR 493.1281(a)).
    const mcStatus = methodCompRequired(t) ? getDateStatus(t.last_method_comp, 6) : ("ok" as DateStatus);
    const sopStatus = t.sop_link ? ((t.sop_link.overdue ? "overdue" : "ok") as DateStatus) : getDateStatus(t.last_sop_review, 24);
    if (cvStatus === "overdue" || cvStatus === "missing") calVerOverdue++;
    if (mcStatus === "missing") methodCompMissing++;
    if (sopStatus === "overdue" || sopStatus === "missing") sopOverdue++;
  }

  const bothOk = nonWaived.filter(
    (t) =>
      (calVerExempt(t) || getDateStatus(t.last_cal_ver, 6) === "ok") &&
      (!methodCompRequired(t) || getDateStatus(t.last_method_comp, 6) === "ok")
  ).length;

  const score =
    nonWaived.length > 0
      ? Math.round((bothOk / nonWaived.length) * 100)
      : 100;

  return { score, calVerOverdue, methodCompMissing, sopOverdue };
}

// ── Intelligence computation (client-side fallback) ───────────────────────────

function computeIntelligence(tests: TestRecord[]): IntelligenceData {
  const nonWaived = tests.filter((t) => t.complexity !== "WAIVED");
  // The panel is a live worklist that must AGREE WITH THE GRID: an item drops off
  // as soon as its study lands (a completed VeritaCheck study stamps the map date).
  // So "required" here means OUTSTANDING, not the total regulatory requirement.
  // Correlations outstanding: analyte reported on 2+ instruments whose method
  // comparison is not current (needs a comparison per 42 CFR 493.1281).
  const correlationsRequired = nonWaived
    .filter(
      (t) =>
        t.instruments &&
        t.method_comp_na !== 1 && // BUG-015
        correlationInstrumentCount(t) >= 2 &&
        getDateStatus(t.last_method_comp, 6) !== "ok"
    )
    .map((t) => ({ analyte: t.analyte, instruments: t.correlation_local_instruments ?? t.instruments }));

  // Cal verifications outstanding: non-waived tests whose cal ver is not current.
  const calVerRequired = nonWaived.filter(
    (t) => !calVerExempt(t) && getDateStatus(t.last_cal_ver, 6) !== "ok"
  ).length;

  const compliantTests = nonWaived.filter(
    (t) =>
      (calVerExempt(t) || getDateStatus(t.last_cal_ver, 6) === "ok") &&
      (!methodCompRequired(t) || getDateStatus(t.last_method_comp, 6) === "ok")
  ).length;

  return { correlationsRequired, calVerRequired, compliantTests };
}

// ── Test Row ──────────────────────────────────────────────────────────────────

interface TestRowProps {
  test: TestRecord;
  onChange: (analyte: string, field: string, value: string) => void;
  // Saves several fields at once, immediately (no debounce): the N/A control (#77 part B).
  onChangeMany?: (analyte: string, updates: Partial<TestRecord>) => void;
  onRowMount?: (el: HTMLTableRowElement | null) => void;
  analyteBands?: AnalyteValues[];
  amrValues?: AmrRowsByKey;
  onSaveAnalyteValues?: (analyte: string, values: AnalyteValues) => void;
  onDeleteAnalyteBand?: (analyte: string, band: AnalyteValues) => Promise<void>;
  onSaveAmrValues?: (analyte: string, instrumentId: number, values: AmrSaveValues) => void;
  onEditCorrelation?: (test: TestRecord, corr: CorrelationRecord | null) => void;
  // #93: opens the link-a-policy dialog for this test (lab-scoped, editable maps only).
  onSopLink?: (test: TestRecord) => void;
  // B9 (2026-11-24): store the IFU link of one analyzer's test. Only for someone who can edit the map.
  onIfuLink?: (test: TestRecord, instr: InstrumentOnTest) => void;
  readOnly?: boolean;
  colCount: number;
  // Wave A4 provenance actions (lab-scoped routes only; undefined on the
  // legacy URL form, which hides the controls). Returns the fresh row.
  onProvenance?: (
    action: "mec-review" | "attest-ref" | "unlock-ref" | "attest-amr" | "unlock-amr",
    analyte: string,
    payload?: Record<string, string>,
    instrumentId?: number,
  ) => Promise<void>;
  // Owner/admin may unlock attested values.
  canUnlock?: boolean;
}

// ── Correlation badges (read-only display on test rows) ─────────────────────

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "-";
  // Accept full ISO or YYYY-MM-DD
  const dateOnly = labDayOf(iso) || iso;
  const [y, m, d] = dateOnly.split("-");
  if (!y || !m || !d) return iso;
  return `${m}/${d}/${y.slice(2)}`;
}

function correlationStatusColor(corr: CorrelationRecord): { bg: string; text: string; label: string } {
  if (corr.pass_fail === "Fail") {
    return { bg: "bg-red-100 dark:bg-red-950/40", text: "text-red-700 dark:text-red-300", label: "Fail" };
  }
  if (!corr.signoff_date) {
    return { bg: "bg-slate-100 dark:bg-slate-800/40", text: "text-slate-600 dark:text-slate-400", label: "Not signed" };
  }
  if (corr.next_due) {
    const dueDate = new Date(corr.next_due);
    const now = new Date();
    const daysUntil = (dueDate.getTime() - now.getTime()) / 86400_000;
    if (daysUntil < 0) return { bg: "bg-red-100 dark:bg-red-950/40", text: "text-red-700 dark:text-red-300", label: "Overdue" };
    if (daysUntil < 30) return { bg: "bg-amber-100 dark:bg-amber-950/40", text: "text-amber-700 dark:text-amber-300", label: "Due soon" };
  }
  return { bg: "bg-emerald-100 dark:bg-emerald-950/40", text: "text-emerald-700 dark:text-emerald-300", label: "Current" };
}

function CorrelationBadges({
  correlations,
  onEdit,
  onAdd,
  readOnly,
}: {
  correlations: CorrelationRecord[];
  onEdit?: (corr: CorrelationRecord) => void;
  onAdd?: () => void;
  readOnly?: boolean;
}) {
  const hasAny = correlations && correlations.length > 0;
  if (!hasAny && (readOnly || !onAdd)) return null;
  return (
    <div className="mt-1 flex flex-wrap gap-1 items-center">
      {correlations.map((corr) => {
        const status = correlationStatusColor(corr);
        const isSelf = corr.is_self_pair === 1 || corr.test_a_id === corr.test_b_id;
        const partnerLabel = isSelf
          ? `Pri↔Backup (${corr.partner_analyte})`
          : `${corr.partner_analyte} on ${corr.partner_map_name}`;
        const tooltipTitle = isSelf
          ? `Pri↔Backup correlation on ${corr.partner_analyte}`
          : `Correlates with ${corr.partner_analyte}`;
        const tooltipSub = isSelf
          ? (corr.partner_instrument ?? "Multiple methods on this analyte")
          : `on ${corr.partner_map_name}${corr.partner_instrument ? `, ${corr.partner_instrument}` : ""}`;
        const clickable = !!onEdit && !readOnly;
        return (
          <TooltipProvider key={corr.id} delayDuration={150}>
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  role={clickable ? "button" : undefined}
                  tabIndex={clickable ? 0 : undefined}
                  onClick={clickable ? () => onEdit!(corr) : undefined}
                  onKeyDown={clickable ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onEdit!(corr); } } : undefined}
                  className={`inline-flex items-center gap-0.5 text-[9px] font-medium px-1.5 py-0.5 rounded border border-border ${status.bg} ${status.text} ${clickable ? "cursor-pointer hover:ring-1 hover:ring-primary/40" : "cursor-default"}`}
                >
                  <GitMerge size={9} className="shrink-0" />
                  <span className="truncate max-w-[160px]">{partnerLabel}</span>
                </span>
              </TooltipTrigger>
              <TooltipContent side="right" className="text-xs max-w-[280px]">
                <div className="space-y-1">
                  <div className="font-semibold">{tooltipTitle}</div>
                  <div className="text-muted-foreground">{tooltipSub}</div>
                  {corr.correlation_method && <div><span className="text-muted-foreground">Method:</span> {corr.correlation_method}</div>}
                  {corr.acceptable_criteria && <div><span className="text-muted-foreground">Criteria:</span> {corr.acceptable_criteria}</div>}
                  {corr.actual_bias_or_sd && <div><span className="text-muted-foreground">Result:</span> {corr.actual_bias_or_sd}</div>}
                  {corr.signoff_date && <div><span className="text-muted-foreground">Signed off:</span> {formatShortDate(corr.signoff_date)}{corr.signoff_by_name ? ` by ${corr.signoff_by_name}` : ""}</div>}
                  {corr.work_performed_date && <div><span className="text-muted-foreground">Work performed:</span> {formatShortDate(corr.work_performed_date)}</div>}
                  {corr.next_due && <div><span className="text-muted-foreground">Next due:</span> {formatShortDate(corr.next_due)} ({status.label})</div>}
                  {corr.pass_fail && <div><span className="text-muted-foreground">Status:</span> {corr.pass_fail}</div>}
                  {clickable && <div className="text-muted-foreground italic pt-1">Click to edit</div>}
                </div>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        );
      })}
      {!readOnly && onAdd && (
        <button
          type="button"
          onClick={onAdd}
          className="inline-flex items-center gap-0.5 text-[9px] font-medium px-1.5 py-0.5 rounded border border-dashed border-border text-muted-foreground hover:text-primary hover:border-primary/60"
          title="Add correlation to a test on another map"
        >
          <GitMerge size={9} className="shrink-0" />
          <span>Add</span>
        </button>
      )}
    </div>
  );
}

// ── Correlation edit modal (single-pair) ───────────────────────────────────

interface CandidatePartner {
  id: number;
  analyte: string;
  specialty: string;
  complexity: Complexity;
  instrument_source: string | null;
  map_id: number;
  map_name: string;
}

interface CorrelationEditModalProps {
  open: boolean;
  onClose: () => void;
  sourceTest: TestRecord | null;
  existing: CorrelationRecord | null; // null = new
  mapId: number | null;
  onSaved: () => void;
}

function addMonthsISO(iso: string, months: number): string {
  // iso = YYYY-MM-DD
  const [y, m, d] = iso.split("-").map((s) => parseInt(s, 10));
  if (!y || !m || !d) return iso;
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCMonth(dt.getUTCMonth() + months);
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function CorrelationEditModal({ open, onClose, sourceTest, existing, mapId, onSaved }: CorrelationEditModalProps) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const isEdit = !!existing;

  // Form state
  const [partnerTestId, setPartnerTestId] = useState<number | null>(
    existing?.partner_test_id ?? null
  );
  const [partnerSearch, setPartnerSearch] = useState("");
  const [method, setMethod] = useState(existing?.correlation_method ?? "");
  const [criteria, setCriteria] = useState(existing?.acceptable_criteria ?? "");
  const [actual, setActual] = useState(existing?.actual_bias_or_sd ?? "");
  const [passFail, setPassFail] = useState(existing?.pass_fail ?? "");
  const [workDate, setWorkDate] = useState(existing?.work_performed_date ?? "");
  const [signoffDate, setSignoffDate] = useState(existing?.signoff_date ?? "");
  const [signoffName, setSignoffName] = useState(existing?.signoff_by_name ?? "");
  const [nextDue, setNextDue] = useState(existing?.next_due ?? "");
  const [nextDueDirty, setNextDueDirty] = useState(false);
  const [notes, setNotes] = useState(existing?.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Reset form when opening for a different correlation/test
  useEffect(() => {
    if (!open) return;
    setPartnerTestId(existing?.partner_test_id ?? null);
    setPartnerSearch("");
    setMethod(existing?.correlation_method ?? "");
    setCriteria(existing?.acceptable_criteria ?? "");
    setActual(existing?.actual_bias_or_sd ?? "");
    setPassFail(existing?.pass_fail ?? "");
    setWorkDate(existing?.work_performed_date ?? "");
    setSignoffDate(existing?.signoff_date ?? "");
    setSignoffName(existing?.signoff_by_name ?? "");
    setNextDue(existing?.next_due ?? "");
    setNextDueDirty(false);
    setNotes(existing?.notes ?? "");
  }, [open, existing]);

  // Auto-fill signoff name + auto-calc next_due when signoff_date set
  useEffect(() => {
    if (signoffDate && !signoffName) {
      const u = getUser();
      if (u?.name) setSignoffName(u.name);
    }
    if (signoffDate && !nextDueDirty) {
      setNextDue(addMonthsISO(signoffDate, 6));
    }
  }, [signoffDate]); // eslint-disable-line react-hooks/exhaustive-deps

  // Candidate partners (only for new correlations)
  const { data: candidates = [], isLoading: candLoading } = useQuery<CandidatePartner[]>({
    queryKey: [`/api/veritamap/correlations/candidate-partners`, sourceTest?.id, partnerSearch],
    queryFn: async () => {
      if (!sourceTest?.id) return [];
      const params = new URLSearchParams({ test_id: String(sourceTest.id) });
      if (partnerSearch.trim()) params.set("q", partnerSearch.trim());
      const r = await fetch(`${API_BASE}/api/veritamap/correlations/candidate-partners?${params}`, {
        headers: authHeaders(),
      });
      if (!r.ok) throw new Error("Failed to load candidate tests");
      return r.json();
    },
    enabled: open && !isEdit && !!sourceTest?.id,
  });

  async function handleSave() {
    if (!sourceTest) return;
    if (!isEdit && !partnerTestId) {
      toast({ title: "Pick a partner test", description: "Choose the analyte on another map this correlates with.", variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      const u = getUser();
      const body: Record<string, unknown> = {
        test_a_id: sourceTest.id,
        test_b_id: isEdit
          ? (existing!.partner_test_id) // server normalizes a<b
          : partnerTestId,
        correlation_method: method || null,
        acceptable_criteria: criteria || null,
        actual_bias_or_sd: actual || null,
        pass_fail: passFail || null,
        work_performed_date: workDate || null,
        signoff_date: signoffDate || null,
        signoff_by_user_id: signoffDate ? (u?.id ?? null) : null,
        signoff_by_name: signoffDate ? (signoffName || u?.name || null) : null,
        next_due: nextDue || null,
        notes: notes || null,
      };
      const r = await fetch(`${API_BASE}/api/veritamap/correlations`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify(body),
      });
      const data = await r.json();
      if (!r.ok) {
        toast({ title: "Save failed", description: data.error || "Server error", variant: "destructive" });
        return;
      }
      toast({ title: isEdit ? "Correlation updated" : "Correlation added" });
      if (mapId != null) qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && (q.queryKey[0] as string).endsWith(`/veritamap/maps/${mapId}`) });
      onSaved();
      onClose();
    } catch {
      toast({ title: "Save failed", description: "Network error. Please try again.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!existing) return;
    if (!window.confirm("Remove this correlation? This cannot be undone.")) return;
    setDeleting(true);
    try {
      const r = await fetch(`${API_BASE}/api/veritamap/correlations/${existing.id}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      if (!r.ok) {
        const data = await r.json().catch(() => ({}));
        toast({ title: "Delete failed", description: data.error || "Server error", variant: "destructive" });
        return;
      }
      toast({ title: "Correlation removed" });
      if (mapId != null) qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && (q.queryKey[0] as string).endsWith(`/veritamap/maps/${mapId}`) });
      onSaved();
      onClose();
    } catch {
      toast({ title: "Delete failed", description: "Network error. Please try again.", variant: "destructive" });
    } finally {
      setDeleting(false);
    }
  }

  if (!sourceTest) return null;

  const partnerLabel = isEdit
    ? `${existing!.partner_analyte} on ${existing!.partner_map_name}${existing!.partner_instrument ? `, ${existing!.partner_instrument}` : ""}`
    : null;

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {isEdit ? "Edit correlation" : "Add correlation"}
          </DialogTitle>
          <DialogDescription>
            {isEdit
              ? `${sourceTest.analyte} <-> ${partnerLabel}`
              : `Pick the analyte on another map that ${sourceTest.analyte} correlates with.`}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* Partner picker (new only) */}
          {!isEdit && (
            <div className="space-y-1">
              <Label>Partner test</Label>
              <Input
                placeholder="Filter by analyte..."
                value={partnerSearch}
                onChange={(e) => setPartnerSearch(e.target.value)}
                className="text-sm"
              />
              <div className="max-h-48 overflow-y-auto border border-border rounded text-sm">
                {candLoading ? (
                  <div className="p-3 text-muted-foreground">Loading...</div>
                ) : candidates.length === 0 ? (
                  <div className="p-3 text-muted-foreground italic">
                    No eligible partner tests in this lab. Either no other map has this analyte, or it is already correlated.
                  </div>
                ) : (
                  candidates.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setPartnerTestId(c.id)}
                      className={`w-full text-left px-3 py-1.5 border-b border-border last:border-0 hover:bg-muted/50 ${partnerTestId === c.id ? "bg-primary/10 ring-1 ring-primary/40" : ""}`}
                    >
                      <div className="font-medium">{c.analyte}</div>
                      <div className="text-[11px] text-muted-foreground">
                        {c.map_name} - {c.specialty}
                        {c.instrument_source ? ` - ${c.instrument_source}` : ""}
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}

          {/* Method & criteria */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>Correlation method</Label>
              <Input
                placeholder="e.g., Split-sample comparison, n=20"
                value={method}
                onChange={(e) => setMethod(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label>Acceptable criteria</Label>
              <Input
                placeholder="e.g., Bias <= 10%"
                value={criteria}
                onChange={(e) => setCriteria(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label>Actual bias or SD</Label>
              <Input
                placeholder="e.g., Bias 4.2%"
                value={actual}
                onChange={(e) => setActual(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label>Result</Label>
              <Select value={passFail || "unset"} onValueChange={(v) => setPassFail(v === "unset" ? "" : v)}>
                <SelectTrigger><SelectValue placeholder="Not set" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="unset">Not set</SelectItem>
                  <SelectItem value="Pass">Pass</SelectItem>
                  <SelectItem value="Fail">Fail</SelectItem>
                  <SelectItem value="Pass with notes">Pass with notes</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Dates */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="space-y-1">
              <Label>Work performed</Label>
              <Input type="date" value={workDate} onChange={(e) => setWorkDate(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>Sign-off date</Label>
              <Input type="date" value={signoffDate} onChange={(e) => setSignoffDate(e.target.value)} />
              <div className="text-[10px] text-muted-foreground">Drives next-due (sign-off + 6 mo).</div>
            </div>
            <div className="space-y-1">
              <Label>Next due</Label>
              <Input
                type="date"
                value={nextDue}
                onChange={(e) => { setNextDue(e.target.value); setNextDueDirty(true); }}
              />
              {signoffDate && !nextDueDirty && (
                <div className="text-[10px] text-muted-foreground">Auto from sign-off. Override if needed.</div>
              )}
            </div>
          </div>

          <div className="space-y-1">
            <Label>Signed off by</Label>
            <Input
              placeholder={signoffDate ? "Auto-filled from your account" : "Set sign-off date first"}
              value={signoffName}
              onChange={(e) => setSignoffName(e.target.value)}
              disabled={!signoffDate}
            />
          </div>

          <div className="space-y-1">
            <Label>Notes</Label>
            <Textarea
              placeholder="Optional notes about this correlation"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
            />
          </div>
        </div>

        <DialogFooter className="flex flex-row justify-between sm:justify-between gap-2">
          <div>
            {isEdit && (
              <Button variant="destructive" onClick={handleDelete} disabled={deleting || saving} data-fn="delete">
                {deleting ? "Removing..." : "Remove"}
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={saving || deleting}>Cancel</Button>
            <Button onClick={handleSave} disabled={saving || deleting}>
              {saving ? "Saving..." : isEdit ? "Save changes" : "Add correlation"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── #93 Link an SOP to a VeritaDC policy ─────────────────────────────────────
interface VeritaDcDoc { id: number; title: string; status: string; next_review_date: string | null; manual_name: string | null }
function SopLinkDialog({ test, tests, labId, mapApiBase, onClose, onSaved }: {
  test: TestRecord; tests: TestRecord[]; labId: number; mapApiBase: string; onClose: () => void; onSaved: () => void;
}) {
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [docId, setDocId] = useState<number | null>(test.sop_document_id ?? null);
  const [picked, setPicked] = useState<Set<string>>(() => new Set([test.analyte]));
  const [saving, setSaving] = useState(false);
  const { data: docs = [], isLoading } = useQuery<VeritaDcDoc[]>({
    queryKey: [`/api/labs/${labId}/veritapolicy/documents`, "sop-link"],
    queryFn: async () => {
      const r = await fetch(`${API_BASE}/api/labs/${labId}/veritapolicy/documents`, { headers: authHeaders() });
      if (!r.ok) return [];
      const j = await r.json();
      return (j.documents || []) as VeritaDcDoc[];
    },
  });
  const shown = docs.filter((d) => !search.trim() || d.title.toLowerCase().includes(search.trim().toLowerCase()) || (d.manual_name || "").toLowerCase().includes(search.trim().toLowerCase()));
  const sameSpecialty = tests.filter((t) => t.specialty === test.specialty).map((t) => t.analyte);
  const save = async (documentId: number | null) => {
    setSaving(true);
    try {
      const r = await fetch(`${API_BASE}${mapApiBase}/sop-link`, {
        method: "PUT", headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ analytes: [...picked], documentId }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "Could not save the link");
      toast({ title: documentId ? `Linked ${picked.size} test${picked.size === 1 ? "" : "s"}` : `Unlinked ${picked.size} test${picked.size === 1 ? "" : "s"}` });
      onSaved();
    } catch (e: any) {
      toast({ title: "Not saved", description: e.message, variant: "destructive" });
    } finally { setSaving(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-base">Link the SOP to a VeritaDC policy</DialogTitle>
          <DialogDescription className="text-xs">
            The map then reads the policy's review: Current while it is approved and inside its next review date, Overdue otherwise.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Input placeholder="Search this lab's policies" value={search} onChange={(e) => setSearch(e.target.value)} className="h-8 text-sm" data-testid="sop-link-search" />
          <div className="max-h-48 overflow-y-auto border border-border rounded-md divide-y divide-border">
            {isLoading && <div className="p-3 text-xs text-muted-foreground">Loading policies...</div>}
            {!isLoading && shown.length === 0 && <div className="p-3 text-xs text-muted-foreground">No policies in VeritaDC match. Upload the SOP in VeritaDC first.</div>}
            {shown.map((d) => (
              <label key={d.id} className={`flex items-start gap-2 p-2 cursor-pointer text-sm ${docId === d.id ? "bg-primary/5" : ""}`} data-testid={`sop-link-doc-${d.id}`}>
                <input type="radio" name="sop-doc" checked={docId === d.id} onChange={() => setDocId(d.id)} className="mt-1" />
                <span className="flex-1 min-w-0">
                  <span className="block truncate">{d.title}</span>
                  <span className="block text-[11px] text-muted-foreground">
                    {d.status.replace(/_/g, " ")}{d.next_review_date ? ` · next review ${String(d.next_review_date).slice(0, 10)}` : ""}{d.manual_name ? ` · ${d.manual_name}` : ""}
                  </span>
                </span>
              </label>
            ))}
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs font-medium text-muted-foreground">Tests this policy covers ({picked.size})</span>
              <button type="button" className="text-[11px] text-primary hover:underline" onClick={() => setPicked(new Set([...picked, ...sameSpecialty]))} data-testid="sop-link-specialty">
                Add every {test.specialty} test
              </button>
            </div>
            <div className="max-h-32 overflow-y-auto border border-border rounded-md p-2 grid grid-cols-2 gap-1">
              {tests.map((t) => (
                <label key={t.analyte} className="flex items-center gap-1.5 text-xs">
                  <input type="checkbox" checked={picked.has(t.analyte)} onChange={(e) => {
                    const next = new Set(picked); if (e.target.checked) next.add(t.analyte); else next.delete(t.analyte); setPicked(next);
                  }} />
                  <span className="truncate">{t.analyte}</span>
                </label>
              ))}
            </div>
          </div>
        </div>
        <DialogFooter className="gap-2">
          {test.sop_link && (
            <Button variant="outline" size="sm" disabled={saving || picked.size === 0} onClick={() => save(null)} data-testid="sop-link-unlink">Unlink</Button>
          )}
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" disabled={saving || !docId || picked.size === 0} onClick={() => save(docId)} data-testid="sop-link-save">
            {saving ? "Saving..." : "Link policy"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// The IFU (package insert) link of one analyzer's test (B9). A blank link clears it, and the row goes back to Find IFU.
function IfuLinkDialog({ analyte, instr, mapApiBase, onClose, onSaved }: {
  analyte: string; instr: InstrumentOnTest; mapApiBase: string; onClose: () => void; onSaved: () => void;
}) {
  const { toast } = useToast();
  const [url, setUrl] = useState(instr.ifu_url || "");
  const [saving, setSaving] = useState(false);
  const bad = url.trim() !== "" && !isValidIfuUrl(url);
  const save = async (value: string) => {
    setSaving(true);
    try {
      const r = await fetch(`${API_BASE}${mapApiBase}/tests/${instr.instrument_test_id}/ifu`, {
        method: "PUT", headers: { ...authHeaders(), "Content-Type": "application/json" }, body: JSON.stringify({ ifuUrl: value.trim() }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "Could not save the link");
      toast({ title: j.ifu_url ? "IFU link saved" : "IFU link cleared" });
      onSaved();
    } catch (e: any) {
      toast({ title: "Not saved", description: e.message, variant: "destructive" });
    } finally { setSaving(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg" data-testid="ifu-link-dialog">
        <DialogHeader>
          <DialogTitle className="text-base">IFU link: {analyte} on {instr.nickname || instr.instrument_name}</DialogTitle>
          <DialogDescription className="text-xs">
            The web address of the manufacturer's instructions for use for this test. The row's IFU link opens it.
          </DialogDescription>
        </DialogHeader>
        <div>
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" className="text-sm" autoFocus data-testid="ifu-link-url" />
          {bad && <p className="text-xs text-red-700 dark:text-red-400 mt-1">Enter a web address starting with http or https.</p>}
        </div>
        <DialogFooter className="gap-2">
          {instr.ifu_url && <Button variant="outline" size="sm" disabled={saving} onClick={() => save("")} data-testid="ifu-link-clear">Clear</Button>}
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" disabled={saving || bad || !url.trim()} onClick={() => save(url)} data-testid="ifu-link-save">{saving ? "Saving..." : "Save link"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TestRow({ test, onChange, onChangeMany, onRowMount, analyteBands, amrValues, onSaveAnalyteValues, onDeleteAnalyteBand, onSaveAmrValues, onEditCorrelation, onSopLink, onIfuLink, readOnly, colCount, onProvenance, canUnlock }: TestRowProps) {
  // #84 Phase 3: the Run links start a VeritaCheck study, which is setup.
  const checkReadOnly = useIsReadOnly("veritacheck");
  const [expanded, setExpanded] = React.useState(false);
  // An analyte can carry several age/sex bands. The row edits ONE at a time; the
  // band picker below only appears once there is more than one, so an analyte
  // with the usual single "All ages" band looks exactly as it always has.
  const bands = React.useMemo<AnalyteValues[]>(
    () => (analyteBands && analyteBands.length ? analyteBands : [{ ...ALL_AGES }]),
    [analyteBands],
  );
  const [activeBandKey, setActiveBandKey] = React.useState<string>("");
  const bandKey = (b: AnalyteValues) => `${b.age_min_days ?? 0}:${b.age_max_days ?? ALL_AGES.age_max_days}:${b.sex ?? "A"}:${b.specimen_type ?? ""}:${b.condition_label ?? ""}`;
  const activeBand = React.useMemo(
    () => bands.find(b => bandKey(b) === activeBandKey) ?? bands[0],
    [bands, activeBandKey],
  );
  // Provenance actions (MEC review, 42 CFR 493.1253 attestation, unlock) are
  // written against THIS band. Without these fields the server addresses the
  // All-ages band, and before 2026-10-07 it stamped every band of the analyte
  // at once (parking-lot #68).
  const bandFields = React.useMemo(() => ({
    age_min_days: String(activeBand?.age_min_days ?? ALL_AGES.age_min_days),
    age_max_days: String(activeBand?.age_max_days ?? ALL_AGES.age_max_days),
    sex: String(activeBand?.sex ?? ALL_AGES.sex),
    specimen_type: String(activeBand?.specimen_type ?? ""),
    condition_label: String(activeBand?.condition_label ?? ""),
  }), [activeBand]);
  // The AMR and reportable range shown below belong to the active band's specimen type ("" = all specimen types).
  const activeSpecimen = activeBand?.specimen_type ?? "";
  const amrForSpecimen = React.useMemo<AmrValues>(() => {
    const out: AmrValues = {};
    for (const inst of test.instruments ?? []) {
      const row = amrValues?.[`${inst.id}::${activeSpecimen}`];
      if (row) out[inst.id] = row;
    }
    return out;
  }, [amrValues, activeSpecimen, test.instruments]);
  const [addingBand, setAddingBand] = React.useState(false);
  const [newBandMinY, setNewBandMinY] = React.useState("0");
  const [newBandMaxY, setNewBandMaxY] = React.useState("18");
  const [newBandSex, setNewBandSex] = React.useState("A");
  const [newBandSpecimen, setNewBandSpecimen] = React.useState("");
  const [newBandCondition, setNewBandCondition] = React.useState("");
  const [bandBusy, setBandBusy] = React.useState(false);
  // TestRow validates the add-band form locally and needs to tell the user why a
  // band was refused, so it needs its own toast; the page-level one is not in scope here.
  const { toast } = useToast();
  const [localAv, setLocalAv] = React.useState<AnalyteValues>(activeBand || {});
  const [localAmr, setLocalAmr] = React.useState<AmrValues>(amrForSpecimen);
  const [saving, setSaving] = React.useState(false);
  // Wave A4 provenance mini-forms. attestFor: "ref" or an instrument id.
  const [attestFor, setAttestFor] = React.useState<"ref" | number | null>(null);
  const [attestBy, setAttestBy] = React.useState("");
  const [attestTitle, setAttestTitle] = React.useState("");
  const [mecOpen, setMecOpen] = React.useState(false);
  const [mecDate, setMecDate] = React.useState("");
  const [mecBy, setMecBy] = React.useState("");
  const [provBusy, setProvBusy] = React.useState(false);
  const refLocked = !!localAv.ref_locked;
  // For the "Reference literature" link below: preserve active lab in URL so
  // opening it in a new tab doesn't bounce the user to their default lab via
  // the LegacyWorkspaceRedirect middleware (last follow-up from PR #182).
  const testRowActiveLabId = useActiveLabId();

  // Autosave for the analyte-values and AMR-values dialogs. Debounced 1.5s
  // after the user stops typing; mirrors the field-edit autosave pattern at
  // VeritaMapMapPage.tsx:1728. The explicit "Save values" button still works
  // (forces an immediate save).
  //
  // Only a USER EDIT may arm an autosave. Hydration from props (first paint,
  // expanding a row, switching bands, and every echo of a saved value coming
  // back from the parent) must never PUT. Edits are counted; a save records
  // the edit count it carried, so an edit typed while a save is in flight
  // stays dirty and is picked up by the next cycle instead of being dropped.
  // Before 2026-10-07 this used a "skip the first hydration" ref, and the
  // parent rebuilds this row's amrValues object on EVERY render, so each
  // successful save re-hydrated every row and re-armed every row's autosave:
  // ~1,400 blank AMR PUTs a minute per open map tab (Milford lab 4, map 61,
  // 2026-10-06). The load-time "AMR not saved" toast cascade was the same bug
  // while the writes were still failing.
  const avAutosaveTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const amrAutosaveTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const avEditsRef = React.useRef(0);   // edits typed into the band fields
  const avSavedRef = React.useRef(0);   // edit count carried by the last successful save
  const amrEditsRef = React.useRef<Map<number, number>>(new Map()); // per instrument id
  const amrSavedRef = React.useRef<Map<number, number>>(new Map());
  const avDirty = () => avEditsRef.current > avSavedRef.current;
  const amrDirtyIds = () => Array.from(amrEditsRef.current.entries())
    .filter(([id, n]) => n > (amrSavedRef.current.get(id) ?? 0))
    .map(([id]) => id);
  const editAv = (patch: Partial<AnalyteValues>) => {
    avEditsRef.current += 1;
    setLocalAv(v => ({ ...v, ...patch }));
  };
  // The AMR save body: this instrument's AMR, reportable range and maximum dilution for the active specimen type.
  const amrSaveBody = (instId: number): AmrSaveValues => ({
    amr_low: localAmr[instId]?.amr_low || "",
    amr_high: localAmr[instId]?.amr_high || "",
    reportable_low: localAmr[instId]?.reportable_low || "",
    reportable_high: localAmr[instId]?.reportable_high || "",
    max_dilution: localAmr[instId]?.max_dilution || "",
    specimen_type: activeSpecimen,
  });
  const editAmr = (instId: number, patch: { amr_low?: string; amr_high?: string; reportable_low?: string; reportable_high?: string; max_dilution?: string }) => {
    amrEditsRef.current.set(instId, (amrEditsRef.current.get(instId) ?? 0) + 1);
    setLocalAmr(v => ({ ...v, [instId]: { ...v[instId], ...patch } }));
  };

  // Hydrate the editor from the ACTIVE band. Re-running when the active band
  // changes is what makes switching bands swap the values in the inputs. A
  // band SWITCH always hydrates (and discards an unsaved edit, as before); an
  // echo of this band's own saved values is skipped while the user is
  // mid-edit so it cannot overwrite what they are typing.
  const lastBandKeyRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    const key = activeBand ? bandKey(activeBand) : "";
    const switched = lastBandKeyRef.current !== key;
    lastBandKeyRef.current = key;
    if (!switched && avDirty()) return;
    avEditsRef.current = 0;
    avSavedRef.current = 0;
    setLocalAv(activeBand || {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBand]);
  // The parent derives amrValues inline from amrValuesMap, so its identity
  // changes on every parent render; key the sync on the VALUES instead, and
  // never overwrite an instrument the user is mid-edit on.
  const amrSig = JSON.stringify(amrForSpecimen) + "|" + activeSpecimen;
  const lastSpecimenRef = React.useRef<string>(activeSpecimen);
  React.useEffect(() => {
    // Switching to a band with another specimen type swaps the AMR rows and discards an unsaved AMR edit, as a band
    // switch already does for the reference range, so a value typed for one specimen is never saved under another.
    const switched = lastSpecimenRef.current !== activeSpecimen;
    lastSpecimenRef.current = activeSpecimen;
    const dirty = new Set(switched ? [] : amrDirtyIds());
    if (dirty.size === 0) {
      amrEditsRef.current.clear();
      amrSavedRef.current.clear();
      setLocalAmr(amrForSpecimen);
      return;
    }
    setLocalAmr(v => {
      const next: AmrValues = { ...amrForSpecimen };
      for (const id of dirty) if (v[id]) next[id] = v[id];
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amrSig]);
  const [autosaveStatus, setAutosaveStatus] = React.useState<"idle" | "saving" | "saved" | "error">("idle");
  const savedFadeTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const flashSaved = React.useCallback(() => {
    setAutosaveStatus("saved");
    if (savedFadeTimer.current) clearTimeout(savedFadeTimer.current);
    savedFadeTimer.current = setTimeout(() => setAutosaveStatus("idle"), 1500);
  }, []);

  React.useEffect(() => {
    if (!avDirty()) return;
    if (!onSaveAnalyteValues || readOnly) return;
    if (avAutosaveTimer.current) clearTimeout(avAutosaveTimer.current);
    const carried = avEditsRef.current;
    avAutosaveTimer.current = setTimeout(async () => {
      setAutosaveStatus("saving");
      // Mark the carried edits saved BEFORE the request so the echo of this
      // save cannot read as "still dirty"; roll back on failure so the next
      // change retries.
      const prevSaved = avSavedRef.current;
      avSavedRef.current = Math.max(prevSaved, carried);
      try {
        await onSaveAnalyteValues(test.analyte, localAv);
        flashSaved();
      } catch (err) {
        avSavedRef.current = prevSaved;
        console.warn("[veritamap analyte autosave]", err);
        setAutosaveStatus("error");
      }
    }, 1500);
    return () => { if (avAutosaveTimer.current) clearTimeout(avAutosaveTimer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localAv, onSaveAnalyteValues, test.analyte, flashSaved, readOnly]);

  // Resolve current instrument id set so autosave only fires PUTs for
  // instruments the user actually has on this map (instruments is computed
  // below; capture via a closure reference to avoid an ordering issue).
  const amrInstrumentsForEffect = test.instruments ?? [];
  React.useEffect(() => {
    const ids = amrDirtyIds();
    if (ids.length === 0) return;
    if (!onSaveAmrValues || readOnly) return;
    if (amrAutosaveTimer.current) clearTimeout(amrAutosaveTimer.current);
    const carried = new Map(amrEditsRef.current);
    amrAutosaveTimer.current = setTimeout(async () => {
      setAutosaveStatus("saving");
      try {
        // Only the instruments the user actually edited; never the whole row.
        for (const inst of amrInstrumentsForEffect) {
          if (!ids.includes(inst.id) || !localAmr[inst.id]) continue;
          const prevSaved = amrSavedRef.current.get(inst.id) ?? 0;
          amrSavedRef.current.set(inst.id, Math.max(prevSaved, carried.get(inst.id) ?? 0));
          try {
            await onSaveAmrValues(test.analyte, inst.id, amrSaveBody(inst.id));
          } catch (err) {
            amrSavedRef.current.set(inst.id, prevSaved);
            throw err;
          }
        }
        flashSaved();
      } catch (err) {
        console.warn("[veritamap AMR autosave]", err);
        setAutosaveStatus("error");
      }
    }, 1500);
    return () => { if (amrAutosaveTimer.current) clearTimeout(amrAutosaveTimer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localAmr, onSaveAmrValues, test.analyte, flashSaved, readOnly, activeSpecimen]);

  React.useEffect(() => () => {
    if (savedFadeTimer.current) clearTimeout(savedFadeTimer.current);
    if (avAutosaveTimer.current) clearTimeout(avAutosaveTimer.current);
    if (amrAutosaveTimer.current) clearTimeout(amrAutosaveTimer.current);
  }, []);

  const isWaived = test.complexity === "WAIVED";
  const specialtyStyle = getSpecialtyStyle(test.specialty);
  const instruments = test.instruments ?? [];

  const correlationRequired =
    !isWaived && test.method_comp_na !== 1 && correlationInstrumentCount(test) >= 2; // BUG-015

  const isCalVerExempt = calVerExempt(test);
  const calVerStatus = isCalVerExempt
    ? ("ok" as DateStatus)
    : getDateStatus(test.last_cal_ver, 6);
  const mcStatus = isWaived
    ? ("ok" as DateStatus)
    : getDateStatus(test.last_method_comp, 6);

  // Row border logic
  const correlNoMethodComp =
    correlationRequired &&
    (mcStatus === "missing" || mcStatus === "overdue");
  const calVerOverdue =
    !isCalVerExempt &&
    (calVerStatus === "overdue" || calVerStatus === "missing");

  const borderClass = isWaived
    ? "border-l-2 border-l-transparent"
    : correlNoMethodComp
    ? "border-l-2 border-l-red-500"
    : calVerOverdue
    ? "border-l-2 border-l-amber-400"
    : mcStatus === "ok" && calVerStatus === "ok"
    ? "border-l-2 border-l-emerald-400/40"
    : "border-l-2 border-l-transparent";

  return (
    <>
    <tr
      ref={onRowMount}
      className={`border-b border-border text-xs group transition-colors hover:bg-muted/30 ${borderClass}`}
    >
      {/* Analyte */}
      <td className="px-3 py-2 font-medium text-foreground max-w-[220px]">
        <div className="flex items-center gap-1">
          <button
            onClick={() => setExpanded(e => !e)}
            className="text-muted-foreground hover:text-primary transition-colors shrink-0"
            title={expanded ? "Hide values" : "Enter reference range, critical values, AMR"}
          >
            {expanded
              ? <ChevronDown size={12} />
              : <ChevronRight size={12} />}
          </button>
          <span className="truncate">{test.analyte}</span>
        </div>
        <CorrelationBadges
          correlations={test.correlations ?? []}
          onEdit={onEditCorrelation ? (corr) => onEditCorrelation(test, corr) : undefined}
          onAdd={onEditCorrelation ? () => onEditCorrelation(test, null) : undefined}
          readOnly={readOnly}
        />
      </td>

      {/* Instruments */}
      <td className="px-3 py-2 min-w-[160px] max-w-[220px]">
        <div className="flex flex-wrap">
          {instruments.length > 0 ? (
            instruments.map((instr, i) => (
              <InstrumentBadge key={i} instr={instr} analyte={test.analyte} onIfu={!readOnly && onIfuLink ? () => onIfuLink(test, instr) : undefined} />
            ))
          ) : (
            <span className="text-muted-foreground text-[10px] italic">
              No instruments
            </span>
          )}
        </div>
      </td>

      {/* Specialty */}
      <td className="px-3 py-2 whitespace-nowrap">
        <span
          className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${specialtyStyle.badge}`}
        >
          {test.specialty}
        </span>
      </td>

      {/* Complexity */}
      <td className="px-3 py-2 whitespace-nowrap">
        <ComplexityBadge complexity={test.complexity} analyte={test.analyte} specialty={test.specialty} />
      </td>

      {/* CFR */}
      <td className="px-3 py-2 text-muted-foreground whitespace-nowrap font-mono text-[10px]">
        {getCFR(test.specialty)}
      </td>

      {/* Correlation Required */}
      <td className="px-3 py-2 whitespace-nowrap">
        {isWaived ? (
          <span className="text-[10px] text-muted-foreground">N/A</span>
        ) : test.method_comp_na === 1 ? (
          <div data-testid="method-comp-na">
            <span className="text-[10px] text-muted-foreground whitespace-normal">N/A: {test.method_comp_na_reason || "not applicable"}</span>
            {!readOnly && onChangeMany && (
              <div className="mt-0.5">
                <button
                  type="button"
                  data-testid="method-comp-na-undo"
                  className="text-[9px] text-primary hover:underline"
                  onClick={() => onChangeMany(test.analyte, { method_comp_na: 0, method_comp_na_reason: null })}
                >
                  Correlation required again
                </button>
              </div>
            )}
          </div>
        ) : correlationRequired ? (
          <div className="inline-flex items-center gap-2">
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <div className="inline-flex items-center gap-1 cursor-help">
                  <Badge className="text-[10px] px-1.5 py-0.5 border-0 bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300 font-semibold">
                    Required
                  </Badge>
                  <Info size={10} className="text-red-500/70" />
                </div>
              </TooltipTrigger>
              <TooltipContent side="right" className="max-w-[280px] whitespace-normal text-xs">
                <p className="font-semibold mb-1">
                  {correlationInstrumentCount(test)} instruments running this test:
                </p>
                <ul className="space-y-0.5 mb-2">
                  {(test.correlation_local_instruments ?? instruments).map((instr, i) => (
                    <li key={i}>
                      {instr.instrument_name}{" "}
                      <span className="text-muted-foreground">[{instr.role}]</span>
                    </li>
                  ))}
                  {(test.correlation_peer_instruments ?? []).map((p, i) => (
                    <li key={`peer-${i}`} data-testid="correlation-peers">
                      {p.instrument_name}{" "}
                      <span className="text-muted-foreground">[{p.role}] as {p.analyte}{p.map_name ? ` on map "${p.map_name}"` : ""}</span>
                    </li>
                  ))}
                </ul>
                <p className="text-muted-foreground">42 CFR §493.1281</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
          {!readOnly && onChangeMany && (
            <MethodCompNaControl onApply={(reason) => onChangeMany(test.analyte, { method_comp_na: 1, method_comp_na_reason: reason })} />
          )}
          </div>
        ) : (
          <span className="text-[10px] text-muted-foreground">Not Required</span>
        )}
      </td>

      {/* Cal Ver */}
      <td className="px-3 py-2 whitespace-nowrap">
        {test.cal_ver_na === 1 ? (
          <div data-testid="cal-ver-na">
            <span className="text-[10px] text-muted-foreground">N/A: {test.cal_ver_na_reason || "not applicable"}</span>
            {!readOnly && onChangeMany && (
              <div className="mt-0.5">
                <button
                  type="button"
                  data-testid="cal-ver-na-undo"
                  className="text-[9px] text-primary hover:underline"
                  onClick={() => onChangeMany(test.analyte, { cal_ver_na: 0, cal_ver_na_reason: null })}
                >
                  Cal ver required again
                </button>
              </div>
            )}
          </div>
        ) : isCalVerExempt ? (
          <div data-testid="cal-ver-exempt">
            <span className="text-[10px] text-muted-foreground">Exempt</span>
            {!isWaived && (
              <div className="text-[9px] text-muted-foreground/70 mt-0.5">
                Per instrument exemption
              </div>
            )}
          </div>
        ) : (
          <div>
            <DateCell
              value={test.last_cal_ver}
              onChange={(v) => onChange(test.analyte, "last_cal_ver", v)}
              maxMonths={6}
              warningDays={30}
              locked={readOnly}
            />
            <div className="flex items-center gap-2 text-[9px] text-muted-foreground/70 mt-0.5 pl-3.5">
              <span>Every 6 mo · 42 CFR §493.1255</span>
              {!readOnly && onChangeMany && (
                <CalVerNaControl onApply={(reason) => onChangeMany(test.analyte, { cal_ver_na: 1, cal_ver_na_reason: reason })} />
              )}
            </div>
          </div>
        )}
      </td>

      {/* Last Method Comp */}
      <td className="px-3 py-2 whitespace-nowrap">
        <DateCell
          value={test.last_method_comp}
          onChange={(v) => onChange(test.analyte, "last_method_comp", v)}
          maxMonths={6}
          warningDays={30}
          disabled={isWaived}
          locked={readOnly}
        />
      </td>

      {/* Last Precision */}
      <td className="px-3 py-2 whitespace-nowrap">
        <DateCell
          value={test.last_precision}
          onChange={(v) => onChange(test.analyte, "last_precision", v)}
          maxMonths={6}
          warningDays={30}
          disabled={isWaived}
          locked={readOnly}
        />
      </td>

      {/* SOP Review: a linked VeritaDC policy (#93), else the hand-entered date */}
      <td className="px-3 py-2 whitespace-nowrap" data-testid={`sop-cell-${test.analyte}`}>
        {test.sop_link ? (
          <div className="min-w-[150px] max-w-[220px]" title={test.sop_link.reason || (test.sop_link.revision_in_progress ? REVISION_IN_PROGRESS_NOTE : undefined)}>
            <div className="flex items-center gap-1.5">
              <FileText size={11} className="text-primary shrink-0" />
              <span className="text-xs font-medium truncate" data-testid="sop-link-title">{test.sop_link.title || "Policy not found"}</span>
            </div>
            <div className="flex items-center gap-1.5 mt-0.5">
              <span
                data-testid="sop-link-chip"
                className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${test.sop_link.overdue ? "bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300" : "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"}`}
              >
                {test.sop_link.overdue ? "Overdue" : "Current"}
              </span>
              <span className="text-[10px] text-muted-foreground">
                {test.sop_link.last_review ? `Reviewed ${test.sop_link.last_review}` : "No approval yet"}
              </span>
            </div>
            {test.sop_link.revision_in_progress && (
              <div className="text-[10px] text-amber-700 dark:text-amber-300 mt-0.5" data-testid="sop-link-revision">Revision in progress</div>
            )}
            {!readOnly && onSopLink && (
              <button type="button" className="text-[10px] text-primary hover:underline mt-0.5" onClick={() => onSopLink(test)} data-testid="sop-link-change">
                Change link
              </button>
            )}
          </div>
        ) : (
          <div>
            <DateCell
              value={test.last_sop_review}
              onChange={(v) => onChange(test.analyte, "last_sop_review", v)}
              maxMonths={24}
              warningDays={60}
              locked={readOnly}
            />
            {!readOnly && onSopLink && (
              <button type="button" className="text-[10px] text-primary hover:underline mt-0.5 pl-0.5" onClick={() => onSopLink(test)} data-testid="sop-link-open">
                Link policy
              </button>
            )}
          </div>
        )}
      </td>

      {/* Notes */}
      <td className="px-3 py-2 min-w-[130px]">
        <Input
          type="text"
          value={test.notes || ""}
          onChange={(e) => onChange(test.analyte, "notes", e.target.value)}
          disabled={readOnly}
          placeholder={readOnly ? "" : "Notes…"}
          className="h-7 text-xs px-1.5"
        />
      </td>

      {/* Actions */}
      <td className="px-3 py-2 whitespace-nowrap">
        <div className="flex flex-col gap-0.5">
          {correlationRequired && !checkReadOnly && (
            <Button
              asChild
              size="sm"
              variant="ghost"
              className="h-7 text-[10px] px-2 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 hover:text-red-700"
            >
              <Link href="/veritacheck">
                <GitMerge size={10} className="mr-1" />
                Run Correlation →
              </Link>
            </Button>
          )}
          {!isWaived && !checkReadOnly && (
            <Button
              asChild
              size="sm"
              variant="ghost"
              className="h-7 text-[10px] px-2 text-primary hover:bg-primary/10 hover:text-primary"
            >
              <Link href="/veritacheck">
                <FlaskConical size={10} className="mr-1" />
                Run Cal Verification →
              </Link>
            </Button>
          )}
        </div>
      </td>
    </tr>
    {expanded && (
      <tr className="bg-muted/20 border-b border-border">
        <td colSpan={colCount} className="px-4 py-3">
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mb-2 flex items-center gap-2">
            Lab-Established Values for {test.analyte}
            <a
              href={testRowActiveLabId ? `/labs/${testRowActiveLabId}/veritamap-app/resources` : "/veritamap-app/resources"}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary underline font-normal normal-case tracking-normal"
            >
              Reference literature
            </a>
            <span className="text-muted-foreground font-normal normal-case tracking-normal">
              - CLIA requires each lab to establish and verify these values independently.
            </span>
          </div>
          {/* Age/sex bands. CLIA labs stratify reference ranges and critical
              values by age (peds vs adult) and sex. The picker only appears once
              an analyte actually has more than one band, so the usual
              single-band analyte reads exactly as it did before bands existed.
              Ages are entered in years and stored in days, because neonatal
              bands need finer resolution than years. */}
          {(bands.length > 1 || addingBand || !readOnly) && (
            <div className="mb-3 flex flex-wrap items-center gap-1.5">
              {bands.length > 1 && (
                <>
                  {/* Not "Values for": the panel heading above already reads
                      "Lab-Established Values for <analyte>", and two labels
                      opening the same way reads as a repeat. */}
                  <span className="text-[10px] text-muted-foreground font-medium uppercase tracking-wide mr-1">Band</span>
                  {bands.map(b => {
                    const active = bandKey(b) === bandKey(activeBand);
                    return (
                      <button
                        key={bandKey(b)}
                        type="button"
                        onClick={() => setActiveBandKey(bandKey(b))}
                        className={`text-[11px] rounded-full border px-2 py-0.5 transition-colors ${active ? "bg-primary text-primary-foreground border-primary" : "bg-background text-muted-foreground border-border hover:bg-secondary"}`}
                      >
                        {bandName(b)}{b.ref_locked ? " (locked)" : ""}
                      </button>
                    );
                  })}
                  {/* Each band is attested on its own and the panel opens on the first band, so an attested band
                      elsewhere read as "not saved" when the panel reopened (Heywood 2026-11-20). Say how many are. */}
                  {onProvenance && (() => {
                    const { withRange, attested } = bandAttestCounts(bands);
                    return withRange > 0 ? (
                      <span className="w-full text-[10px] text-muted-foreground" data-testid="band-attest-count">
                        Reference range attested on {attested} of {withRange} {withRange === 1 ? "band" : "bands"}. Each band is attested on its own.
                      </span>
                    ) : null;
                  })()}
                </>
              )}
              {!readOnly && onSaveAnalyteValues && !addingBand && (
                <button type="button" className="text-[11px] text-primary hover:underline px-1" onClick={() => setAddingBand(true)}>
                  + Add band (age, sex, specimen or condition)
                </button>
              )}
              {!readOnly && onDeleteAnalyteBand && bands.length > 1 && !isAllAgesBand(activeBand) && !activeBand.ref_locked && (
                <button
                  type="button"
                  className="text-[11px] text-destructive hover:underline px-1"
                  disabled={bandBusy}
                  data-fn="delete"
                  onClick={async () => {
                    setBandBusy(true);
                    try { await onDeleteAnalyteBand(test.analyte, activeBand); setActiveBandKey(""); }
                    catch { /* handler toasts */ }
                    finally { setBandBusy(false); }
                  }}
                >
                  Remove this band
                </button>
              )}
            </div>
          )}
          {addingBand && (
            <div className="mb-3 flex flex-wrap items-end gap-2 rounded-md border border-border bg-secondary/40 p-2">
              <div>
                <label className="text-[10px] text-muted-foreground font-medium block mb-1">From age (years)</label>
                <Input className="h-7 text-xs w-24" value={newBandMinY} onChange={e => setNewBandMinY(e.target.value)} placeholder="0" />
              </div>
              <div>
                <label className="text-[10px] text-muted-foreground font-medium block mb-1">To age (years)</label>
                <Input className="h-7 text-xs w-24" value={newBandMaxY} onChange={e => setNewBandMaxY(e.target.value)} placeholder="blank = no limit" />
              </div>
              <div>
                <label className="text-[10px] text-muted-foreground font-medium block mb-1">Sex</label>
                <select
                  className="h-7 text-xs rounded-md border border-input bg-background px-2"
                  value={newBandSex}
                  onChange={e => setNewBandSex(e.target.value)}
                >
                  <option value="A">Any</option>
                  <option value="F">Female</option>
                  <option value="M">Male</option>
                </select>
              </div>
              <div>
                <label className="text-[10px] text-muted-foreground font-medium block mb-1">Specimen type</label>
                <Input
                  className="h-7 text-xs w-40"
                  list={`specimen-suggestions-${test.analyte}`}
                  value={newBandSpecimen}
                  maxLength={SPECIMEN_MAX_LENGTH}
                  onChange={e => setNewBandSpecimen(e.target.value)}
                  placeholder="blank = all specimen types"
                  data-testid="new-band-specimen"
                />
                <datalist id={`specimen-suggestions-${test.analyte}`}>
                  {SPECIMEN_SUGGESTIONS.map(sp => <option key={sp} value={sp} />)}
                </datalist>
              </div>
              <div>
                <label className="text-[10px] text-muted-foreground font-medium block mb-1">Condition (optional)</label>
                <Input
                  className="h-7 text-xs w-44"
                  list={`condition-suggestions-${test.analyte}`}
                  value={newBandCondition}
                  maxLength={CONDITION_MAX_LENGTH}
                  onChange={e => setNewBandCondition(e.target.value)}
                  placeholder="e.g. AM, PM, Luteal phase"
                  data-testid="new-band-condition"
                />
                <datalist id={`condition-suggestions-${test.analyte}`}>
                  {CONDITION_SUGGESTIONS.map(c => <option key={c} value={c} />)}
                </datalist>
              </div>
              <Button
                size="sm"
                className="h-7 text-xs"
                disabled={bandBusy}
                onClick={async () => {
                  const minY = Number(newBandMinY.trim() === "" ? "0" : newBandMinY);
                  const maxRaw = newBandMaxY.trim();
                  const minD = Math.round(minY * 365);
                  const maxD = maxRaw === "" ? ALL_AGES.age_max_days : Math.round(Number(maxRaw) * 365);
                  if (!Number.isFinite(minD) || !Number.isFinite(maxD) || minD < 0 || minD >= maxD) {
                    toast({ title: "Check the age range", description: "From-age must be a number less than the to-age. Leave the to-age blank for no upper limit.", variant: "destructive" });
                    return;
                  }
                  const sp = normalizeSpecimen(newBandSpecimen);
                  if ("error" in sp) {
                    toast({ title: "Check the specimen type", description: sp.error, variant: "destructive" });
                    return;
                  }
                  const cond = normalizeCondition(newBandCondition);
                  if ("error" in cond) {
                    toast({ title: "Check the condition", description: cond.error, variant: "destructive" });
                    return;
                  }
                  const candidate: AnalyteValues = { age_min_days: minD, age_max_days: maxD, sex: newBandSex, specimen_type: sp.specimen, condition_label: cond.condition };
                  if (bands.some(b => sameBand(b, candidate))) {
                    toast({ title: "That band already exists", description: `${test.analyte} already has ${bandName(candidate)}.`, variant: "destructive" });
                    return;
                  }
                  setBandBusy(true);
                  try {
                    // Create it empty; the director then types the values into the
                    // grid below, which autosaves against this band.
                    if (onSaveAnalyteValues) await onSaveAnalyteValues(test.analyte, { ...candidate, units: localAv.units ?? null });
                    setActiveBandKey(bandKey(candidate));
                    setAddingBand(false);
                    setNewBandSpecimen("");
                    setNewBandCondition("");
                  } catch { /* handler toasts */ }
                  finally { setBandBusy(false); }
                }}
              >
                Add band
              </Button>
              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setAddingBand(false)}>Cancel</Button>
            </div>
          )}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3 mb-3">
            {/* Units */}
            <div>
              <label className="text-[10px] text-muted-foreground font-medium block mb-1">Units of Measure</label>
              <Input
                className="h-7 text-xs"
                placeholder="e.g. mEq/L"
                value={localAv.units || ""}
                disabled={readOnly}
                onChange={e => editAv({ units: e.target.value })}
              />
            </div>
            {/* Ref Range. Locked once director-attested per 42 CFR 493.1253. */}
            <div>
              <label className="text-[10px] text-muted-foreground font-medium block mb-1">Reference Range Low{refLocked ? " (locked)" : ""}</label>
              <Input
                className="h-7 text-xs"
                placeholder="e.g. 136"
                value={localAv.ref_range_low || ""}
                disabled={refLocked || readOnly}
                onChange={e => editAv({ ref_range_low: e.target.value })}
              />
            </div>
            <div>
              <label className="text-[10px] text-muted-foreground font-medium block mb-1">Reference Range High{refLocked ? " (locked)" : ""}</label>
              <Input
                className="h-7 text-xs"
                placeholder="e.g. 145"
                value={localAv.ref_range_high || ""}
                disabled={refLocked || readOnly}
                onChange={e => editAv({ ref_range_high: e.target.value })}
              />
            </div>
            {/* Critical Values */}
            <div>
              <label className="text-[10px] text-muted-foreground font-medium block mb-1">Critical Value Low</label>
              <Input
                className="h-7 text-xs"
                placeholder="e.g. 120"
                value={localAv.critical_low || ""}
                disabled={readOnly}
                onChange={e => editAv({ critical_low: e.target.value })}
              />
            </div>
            <div>
              <label className="text-[10px] text-muted-foreground font-medium block mb-1">Critical Value High</label>
              <Input
                className="h-7 text-xs"
                placeholder="e.g. 160"
                value={localAv.critical_high || ""}
                disabled={readOnly}
                onChange={e => editAv({ critical_high: e.target.value })}
              />
            </div>
          </div>
          {/* Wave A4 provenance: MEC review on critical values + director
              attestation (42 CFR 493.1253) on the reference range. Controls
              only render on lab-scoped URLs (onProvenance present). */}
          {onProvenance && (
            <div className="mb-3 flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-2">
                {localAv.mec_reviewed_at ? (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                    Critical values: MEC reviewed/approved {labDayOf(localAv.mec_reviewed_at)}{localAv.mec_reviewed_by ? `, recorded by ${localAv.mec_reviewed_by}` : ""}
                  </span>
                ) : !readOnly ? (
                  <button type="button" className="text-[10px] underline text-blue-600 hover:text-blue-800" onClick={() => { setMecOpen(o => !o); setAttestFor(null); }}>
                    Record MEC review of critical values
                  </button>
                ) : null}
                {refLocked ? (
                  <>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                      Reference range attested per 42 CFR 493.1253 by {localAv.ref_attested_by}, {localAv.ref_attested_title} on {labDayOf(localAv.ref_attested_at)}
                    </span>
                    {canUnlock && (
                      <button type="button" className="text-[10px] underline text-amber-700 hover:text-amber-900" disabled={provBusy}
                        onClick={async () => { setProvBusy(true); try { await onProvenance("unlock-ref", test.analyte, { ...bandFields }); } finally { setProvBusy(false); } }}>
                        Unlock
                      </button>
                    )}
                  </>
                ) : (refRangeEntered(localAv) && !readOnly) ? (
                  <button type="button" className="text-[10px] underline text-blue-600 hover:text-blue-800" onClick={() => { setAttestFor(f => f === "ref" ? null : "ref"); setMecOpen(false); }}>
                    Attest reference range (director or designee)
                  </button>
                ) : null}
              </div>
              {mecOpen && !readOnly && !localAv.mec_reviewed_at && (
                <div className="flex flex-wrap items-end gap-2 bg-background border border-border rounded px-2 py-1.5">
                  <div>
                    <label className="text-[10px] text-muted-foreground block">MEC review/approval date</label>
                    <Input type="date" className="h-7 text-xs w-36" value={mecDate} onChange={e => setMecDate(e.target.value)} />
                  </div>
                  <div>
                    <label className="text-[10px] text-muted-foreground block">Recorded by</label>
                    <Input className="h-7 text-xs w-36" placeholder="Name or initials" value={mecBy} onChange={e => setMecBy(e.target.value)} />
                  </div>
                  <Button size="sm" className="h-7 text-xs" disabled={provBusy || !mecDate || !mecBy.trim()} aria-describedby="mec-review-hint"
                    onClick={async () => {
                      setProvBusy(true);
                      try { await onProvenance("mec-review", test.analyte, { reviewed_at: mecDate, recorded_by: mecBy.trim(), ...bandFields }); setMecOpen(false); }
                      finally { setProvBusy(false); }
                    }}>
                    Record review
                  </Button>
                  <span id="mec-review-hint" className="text-[10px] text-muted-foreground">
                    {(!mecDate || !mecBy.trim()) && <strong className="block font-semibold text-foreground">Fill in the date and Recorded by to turn on Record review.</strong>}
                    Requires the MEC-adopted critical values entered above.
                  </span>
                </div>
              )}
              {attestFor !== null && !readOnly && (
                <div className="flex flex-wrap items-end gap-2 bg-background border border-border rounded px-2 py-1.5">
                  <div>
                    <label className="text-[10px] text-muted-foreground block">Attested by (print name)</label>
                    <Input className="h-7 text-xs w-40" placeholder="e.g. M. Veri" value={attestBy} onChange={e => setAttestBy(e.target.value)} />
                  </div>
                  <div>
                    <label className="text-[10px] text-muted-foreground block">Title</label>
                    <Input className="h-7 text-xs w-44" placeholder="Medical director or designee" value={attestTitle} onChange={e => setAttestTitle(e.target.value)} />
                  </div>
                  <Button size="sm" className="h-7 text-xs" disabled={provBusy || !attestBy.trim() || !attestTitle.trim()} aria-describedby="attest-hint"
                    onClick={async () => {
                      setProvBusy(true);
                      try {
                        if (attestFor === "ref") await onProvenance("attest-ref", test.analyte, { attested_by: attestBy.trim(), attested_title: attestTitle.trim(), ...bandFields });
                        else await onProvenance("attest-amr", test.analyte, { attested_by: attestBy.trim(), attested_title: attestTitle.trim(), specimen_type: activeSpecimen }, attestFor);
                        setAttestFor(null);
                      } finally { setProvBusy(false); }
                    }}>
                    Attest and lock
                  </Button>
                  {/* Heywood 2026-11-23: the button stays off until both boxes are filled, and nothing said so. */}
                  <span id="attest-hint" className="text-[10px] text-muted-foreground">
                    {(!attestBy.trim() || !attestTitle.trim()) && <strong className="block font-semibold text-foreground">Fill in the name and title to turn on Attest and lock.</strong>}
                    Verified per 42 CFR 493.1253. Locks the value; owner or admin can unlock.
                  </span>
                </div>
              )}
            </div>
          )}
          {/* AMR per instrument */}
          {instruments.length > 0 && (
            <div className="mb-3">
              <label className="text-[10px] text-muted-foreground font-medium block mb-1">
                AMR (Analytical Measurement Range) and reportable range - per instrument{activeSpecimen ? `, ${activeSpecimen}` : ""}
              </label>
              {activeSpecimen && (
                <p className="text-[10px] text-muted-foreground mb-1" data-testid="amr-specimen-hint">
                  For {activeSpecimen} only. Left blank, the export uses the values entered for all specimen types.
                </p>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
                {instruments.map(inst => {
                  const amrLocked = !!localAmr[inst.id]?.amr_locked;
                  return (
                  <div key={inst.id} className="bg-background rounded border border-border px-2 py-1.5 space-y-1" data-testid={`amr-card-${inst.id}`}>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-medium min-w-[100px] truncate text-foreground">{inst.instrument_name}</span>
                    <Input
                      className="h-6 text-xs w-20"
                      placeholder="Low"
                      data-testid={`amr-low-${inst.id}`}
                      value={localAmr[inst.id]?.amr_low || ""}
                      disabled={amrLocked || readOnly}
                      onChange={e => editAmr(inst.id, { amr_low: e.target.value })}
                    />
                    <span className="text-[10px] text-muted-foreground">to</span>
                    <Input
                      className="h-6 text-xs w-20"
                      placeholder="High"
                      data-testid={`amr-high-${inst.id}`}
                      value={localAmr[inst.id]?.amr_high || ""}
                      disabled={amrLocked || readOnly}
                      onChange={e => editAmr(inst.id, { amr_high: e.target.value })}
                    />
                    {/* Wave A4: per-instrument AMR attestation per 42 CFR 493.1253 */}
                    {onProvenance && (amrLocked ? (
                      <span className="flex items-center gap-1">
                        <span className="text-[10px] text-emerald-700 dark:text-emerald-400" title={`Attested by ${localAmr[inst.id]?.amr_attested_by}, ${localAmr[inst.id]?.amr_attested_title} on ${labDayOf(localAmr[inst.id]?.amr_attested_at)}`}>
                          Attested {labDayOf(localAmr[inst.id]?.amr_attested_at)}
                        </span>
                        {canUnlock && (
                          <button type="button" className="text-[10px] underline text-amber-700 hover:text-amber-900" disabled={provBusy}
                            onClick={async () => { setProvBusy(true); try { await onProvenance("unlock-amr", test.analyte, { specimen_type: activeSpecimen }, inst.id); } finally { setProvBusy(false); } }}>
                            Unlock
                          </button>
                        )}
                      </span>
                    ) : (localAmr[inst.id]?.amr_low && localAmr[inst.id]?.amr_high && !readOnly) ? (
                      <button type="button" className="text-[10px] underline text-blue-600 hover:text-blue-800" onClick={() => { setAttestFor(f => f === inst.id ? null : inst.id); setMecOpen(false); }}>
                        Attest
                      </button>
                    ) : null)}
                  </div>
                  {/* Reportable range (2026-10-19, REQ-080): lab-entered with its maximum dilution; never calculated. */}
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[10px] text-muted-foreground min-w-[100px]">Reportable</span>
                    <Input
                      className="h-6 text-xs w-20"
                      placeholder="Low"
                      value={localAmr[inst.id]?.reportable_low || ""}
                      disabled={readOnly}
                      onChange={e => editAmr(inst.id, { reportable_low: e.target.value })}
                      data-testid={`reportable-low-${inst.id}`}
                    />
                    <span className="text-[10px] text-muted-foreground">to</span>
                    <Input
                      className="h-6 text-xs w-20"
                      placeholder="High"
                      value={localAmr[inst.id]?.reportable_high || ""}
                      disabled={readOnly}
                      onChange={e => editAmr(inst.id, { reportable_high: e.target.value })}
                      data-testid={`reportable-high-${inst.id}`}
                    />
                    <Input
                      className="h-6 text-xs w-20"
                      placeholder="Max dilution"
                      title="Maximum dilution, e.g. 1:10"
                      value={localAmr[inst.id]?.max_dilution || ""}
                      disabled={readOnly}
                      onChange={e => editAmr(inst.id, { max_dilution: e.target.value })}
                      data-testid={`max-dilution-${inst.id}`}
                    />
                  </div>
                  </div>
                  );
                })}
              </div>
            </div>
          )}
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              className="h-7 text-xs"
              disabled={saving || readOnly}
              onClick={async () => {
                setSaving(true);
                try {
                  if (onSaveAnalyteValues) await onSaveAnalyteValues(test.analyte, localAv);
                  avSavedRef.current = avEditsRef.current;
                  for (const inst of instruments) {
                    if (onSaveAmrValues && localAmr[inst.id]) {
                      await onSaveAmrValues(test.analyte, inst.id, amrSaveBody(inst.id));
                      amrSavedRef.current.set(inst.id, amrEditsRef.current.get(inst.id) ?? 0);
                    }
                  }
                  // A sign-off form that is open and filled in is recorded by Save values too, after the values it
                  // signs are saved (Heywood 2026-11-20: "I signed off and saved but when you back in it is not saved";
                  // production held 0 attestations, so the filled form was dropped when Save values was clicked
                  // instead of its own Attest and lock / Record review button).
                  if (onProvenance && attestFor !== null && attestBy.trim() && attestTitle.trim()) {
                    if (attestFor === "ref") await onProvenance("attest-ref", test.analyte, { attested_by: attestBy.trim(), attested_title: attestTitle.trim(), ...bandFields });
                    else await onProvenance("attest-amr", test.analyte, { attested_by: attestBy.trim(), attested_title: attestTitle.trim(), specimen_type: activeSpecimen }, attestFor);
                    setAttestFor(null);
                  }
                  if (onProvenance && mecOpen && !localAv.mec_reviewed_at && mecDate && mecBy.trim()) {
                    await onProvenance("mec-review", test.analyte, { reviewed_at: mecDate, recorded_by: mecBy.trim(), ...bandFields });
                    setMecOpen(false);
                  }
                } catch {
                  setAutosaveStatus("error");
                } finally {
                  setSaving(false);
                }
              }}
            >
              {saving ? "Saving..." : "Save values"}
            </Button>
            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setExpanded(false)}>
              Close
            </Button>
            {autosaveStatus === "saving" && (
              <span className="text-xs text-muted-foreground ml-1">Autosaving...</span>
            )}
            {autosaveStatus === "saved" && (
              <span className="text-xs text-emerald-600 dark:text-emerald-400 ml-1">Saved</span>
            )}
            {autosaveStatus === "error" && (
              <span className="text-xs text-red-600 dark:text-red-400 ml-1">Save failed (will retry on next change)</span>
            )}
          </div>
        </td>
      </tr>
    )}
  </>
  );
}

// ── Copy-from banner ─────────────────────────────────────────────────────────

function CopyFromBanner({
  instruments,
  onCopy,
  isCopying
}: {
  instruments: Array<{id: number, name: string, testCount?: number}>,
  onCopy: (sourceInstId: number) => void,
  isCopying: boolean
}) {
  const [selected, setSelected] = useState<number | ''>(instruments[0]?.id ?? '');

  return (
    <div className="mb-4 bg-blue-50 border border-blue-200 rounded-xl p-4">
      <div className="flex items-start gap-3">
        <div className="flex-1">
          <p className="text-sm font-semibold text-blue-900 mb-1">
            This instrument has no tests yet.
          </p>
          <p className="text-xs text-blue-700 mb-3">
            Copy a test menu from another instrument as a starting point, then adjust as needed.
          </p>
          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={selected}
              onChange={e => setSelected(Number(e.target.value))}
              className="text-sm border border-blue-300 rounded-lg px-3 py-1.5 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              {instruments.map(inst => (
                <option key={inst.id} value={inst.id}>
                  {inst.name}{inst.testCount ? ` (${inst.testCount} tests)` : ''}
                </option>
              ))}
            </select>
            <button
              onClick={() => selected && onCopy(Number(selected))}
              disabled={isCopying || !selected}
              className="px-4 py-1.5 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 disabled:opacity-50"
            >
              {isCopying ? 'Copying...' : 'Copy Test Menu'}
            </button>
            <span className="text-xs text-blue-600">or</span>
            <span className="text-xs text-blue-600 font-medium">start blank (add tests below)</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function CopyFromBannerInline({
  targetName,
  targetId,
  sources,
  onCopy,
  isCopying
}: {
  targetName: string,
  targetId: number,
  sources: Array<{id: number, name: string, testCount?: number}>,
  onCopy: (sourceInstId: number) => void,
  isCopying: boolean
}) {
  const [selected, setSelected] = useState<number>(sources[0]?.id ?? 0);

  return (
    <div className="bg-blue-50 border border-blue-200 rounded-xl p-3 mb-2">
      <div className="flex items-center gap-3 flex-wrap">
        <Copy size={14} className="text-blue-600 shrink-0" />
        <span className="text-sm text-blue-900 font-medium">
          {targetName} has no tests.
        </span>
        <span className="text-xs text-blue-700">Copy from:</span>
        <select
          value={selected}
          onChange={e => setSelected(Number(e.target.value))}
          className="text-xs border border-blue-300 rounded-lg px-2 py-1 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          {sources.map(inst => (
            <option key={inst.id} value={inst.id}>
              {inst.name}{inst.testCount ? ` (${inst.testCount} tests)` : ''}
            </option>
          ))}
        </select>
        <button
          onClick={() => selected && onCopy(selected)}
          disabled={isCopying || !selected}
          className="px-3 py-1 bg-blue-600 text-white text-xs font-medium rounded-lg hover:bg-blue-700 disabled:opacity-50"
        >
          {isCopying ? 'Copying...' : 'Copy'}
        </button>
      </div>
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function VeritaMapMapPage() {
  // This component is mounted from BOTH the legacy /veritamap-app/:id route
  // and the lab-scoped /labs/:labId/veritamap-app/:id route (see App.tsx
  // Phase 3.3b). Match both patterns so mapId resolves correctly on either
  // URL shape. Without the second match, lab-scoped URLs leave mapId
  // undefined, the detail query gates off, and the page silently renders
  // "Map not found" without ever calling the server.
  const [, legacyParams] = useRoute("/veritamap-app/:id");
  const [, labScopedParams] = useRoute("/labs/:labId/veritamap-app/:id");
  const mapId = labScopedParams?.id ?? legacyParams?.id;
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const qc = useQueryClient();
  const subscriptionReadOnly = useIsReadOnly('veritamap');

  const [localTests, setLocalTests] = useState<TestRecord[]>([]);
  const [filterSpecialty, setFilterSpecialty] = useState<string>("all");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [excelLoading, setExcelLoading] = useState(false);
  const [isCopying, setIsCopying] = useState(false);
  const [copyFromInstrumentId, setCopyFromInstrumentId] = useState<number | null>(null);
  // Analyte values and AMR values keyed by analyte and instId::analyte respectively
  // analyte -> its age/sex bands. Almost always a single "All ages" band.
  const [analyteValuesMap, setAnalyteValuesMap] = useState<Record<string, AnalyteValues[]>>({});
  // Key: `${instrumentId}::${analyte}::${specimenType}` ("" = all specimen types, 2026-10-19).
  const [amrValuesMap, setAmrValuesMap] = useState<Record<string, AmrEntry>>({});
  // One analyte's AMR rows, keyed `${instrumentId}::${specimenType}`, built once per change rather than per row.
  const amrByAnalyte = React.useMemo(() => {
    const out: Record<string, AmrRowsByKey> = {};
    for (const [k, v] of Object.entries(amrValuesMap)) {
      const [inst, analyte, ...rest] = k.split("::");
      (out[analyte] ??= {})[`${inst}::${rest.join("::")}`] = v;
    }
    return out;
  }, [amrValuesMap]);

  // Correlation edit modal state
  const [corrModalOpen, setCorrModalOpen] = useState(false);
  const [corrModalTest, setCorrModalTest] = useState<TestRecord | null>(null);
  const [corrModalExisting, setCorrModalExisting] = useState<CorrelationRecord | null>(null);
  const openCorrModal = (test: TestRecord, corr: CorrelationRecord | null) => {
    setCorrModalTest(test);
    setCorrModalExisting(corr);
    setCorrModalOpen(true);
  };

  // Refs for row scrolling (keyed by analyte)
  const rowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map());

  // Debounce timers
  const debounceTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map()
  );

  // Multi-Lab Tier 2 Phase 3.3b: lab-scope the single-map fetch + every
  // sub-resource (instruments, intelligence, analyte-values, amr-values,
  // tests/:analyte, copy-from) when on /labs/:labId/veritamap-app/:id.
  // The server enforces map.lab_id = activeLabId on each call, so a
  // stale URL from another lab the user is a member of returns 404.
  const activeLabId = useActiveLabId();
  const mapApiBase = activeLabId
    ? `/api/labs/${activeLabId}/veritamap/maps/${mapId}`
    : `/api/veritamap/maps/${mapId}`;
  // Wave A4: owner/admin on the active lab may unlock attested values.
  const { data: provMemberships } = useMemberships();
  const activeRole = provMemberships?.find(m => m.labId === activeLabId)?.role;
  const canUnlockProvenance = activeRole === "owner" || activeRole === "admin";
  const mapDetailUrl = mapApiBase;

  // Fetch map detail
  // #93: the test whose SOP link dialog is open.
  const [sopLinkFor, setSopLinkFor] = useState<TestRecord | null>(null);
  // B9: the analyzer test whose IFU link dialog is open.
  const [ifuFor, setIfuFor] = useState<{ test: TestRecord; instr: InstrumentOnTest } | null>(null);
  const { data: mapDetail, isLoading } = useQuery<MapDetail>({
    queryKey: [mapDetailUrl],
    enabled: !!mapId,
    staleTime: 0,
    refetchOnMount: true,
  });
  // Seat/membership-level view-only (2026-10-07, parking-lot #64 layer 2):
  // useIsReadOnly only knows the SUBSCRIPTION state, so a member without edit
  // rights on this lab used to see enabled inputs and get one failed-save
  // toast per field. The lab-scoped map route now reports editAccess for the
  // requesting user; treat false exactly like subscription read-only.
  const seatViewOnly = mapDetail?.editAccess === false;
  const readOnly = subscriptionReadOnly || seatViewOnly;
  // #84 Phase 3: the sidebar's Run a Study link is VeritaCheck setup.
  const checkPageReadOnly = useIsReadOnly('veritacheck');

  // Lightweight: count of maps owned by this user (drives toggle visibility).
  // Lab-scoped so multi-lab owners see only the maps for the active lab; the
  // toggle would otherwise reflect the union across every lab the owner has.
  const allMapsUrl = activeLabId
    ? `/api/labs/${activeLabId}/veritamap/maps`
    : `/api/veritamap/maps`;
  const { data: allMaps = [] } = useQuery<Array<{ id: number; name: string }>>({
    queryKey: [allMapsUrl],
  });

  // Fetch instruments for copy-from feature
  const { data: allInstruments = [] } = useQuery<
    Array<{id: number, instrument_name: string, role: string, category: string, tests?: any[]}>
  >({
    queryKey: [`${mapApiBase}/instruments`],
    enabled: !!mapId,
    queryFn: async () => {
      const res = await fetch(
        `${API_BASE}${mapApiBase}/instruments`,
        { headers: authHeaders() }
      );
      if (!res.ok) return [];
      return res.json();
    },
  });

  // Instruments with test counts for the copy-from UI
  const instrumentsWithCounts = useMemo(() =>
    allInstruments.map(i => ({
      id: i.id,
      name: i.instrument_name,
      // Use total test count (not just active) to determine if instrument has been configured
      testCount: (i.tests ?? []).length,
      activeCount: (i.tests ?? []).filter((t: any) => t.active).length,
    })),
    [allInstruments]
  );

  // Find instruments that have zero tests (candidates for copy-to)
  const emptyInstruments = useMemo(() =>
    instrumentsWithCounts.filter(i => i.testCount === 0),
    [instrumentsWithCounts]
  );

  // Instruments with tests (candidates for copy-from source)
  const instrumentsWithTests = useMemo(() =>
    instrumentsWithCounts.filter(i => i.testCount > 0),
    [instrumentsWithCounts]
  );

  // Current instrument for copy-to (first empty instrument by default)
  const currentInstrumentId = useMemo(() => {
    if (copyFromInstrumentId && emptyInstruments.some(i => i.id === copyFromInstrumentId)) {
      return copyFromInstrumentId;
    }
    return emptyInstruments[0]?.id ?? null;
  }, [copyFromInstrumentId, emptyInstruments]);

  // Copy-from handler
  async function handleCopyFrom(sourceInstId: number) {
    if (!mapId || !currentInstrumentId) return;
    setIsCopying(true);
    try {
      const res = await fetch(
        `${API_BASE}${mapApiBase}/instruments/${currentInstrumentId}/copy-from/${sourceInstId}`,
        {
          method: 'POST',
          headers: authHeaders(),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        toast({ title: 'Copy failed', description: data.error, variant: 'destructive' });
      } else {
        toast({ title: 'Test menu copied', description: data.message });
        qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && (q.queryKey[0] as string).endsWith(`/veritamap/maps/${mapId}`) });
        qc.invalidateQueries({ queryKey: [`${mapApiBase}/instruments`] });
        qc.invalidateQueries({ queryKey: [`${mapApiBase}/intelligence`] });
      }
    } catch {
      toast({ title: 'Copy failed', description: 'Network error. Please try again.', variant: 'destructive' });
    } finally {
      setIsCopying(false);
    }
  }

  // Fetch intelligence data
  const { data: intelligenceRaw } = useQuery<IntelligenceData | null>({
    queryKey: [`${mapApiBase}/intelligence`],
    enabled: !!mapId,
    staleTime: 0,
    refetchOnMount: true,
    queryFn: async () => {
      const res = await fetch(
        `${API_BASE}${mapApiBase}/intelligence`,
        { headers: authHeaders() }
      );
      if (!res.ok) return null;
      const data = await res.json();
      // The API returns { intelligence: {...}, correlationCount, calVerCount, totalAnalytes }
      // Transform to IntelligenceData shape expected by components
      if (data?.intelligence && !Array.isArray(data.intelligence)) {
        const byAnalyte = data.intelligence as Record<string, any>;
        const correlationsRequired = Object.entries(byAnalyte)
          .filter(([, v]) => v.correlationRequired)
          .map(([analyte, v]) => ({
            analyte,
            instruments: (v.instruments ?? []).map((i: any) => ({
              id: i.id,
              instrument_name: i.name ?? i.instrument_name,
              role: i.role,
              category: i.category ?? '',
            })),
          }));
        const calVerRequired = Object.values(byAnalyte).filter((v) => v.calVerRequired).length;
        return { correlationsRequired, calVerRequired, compliantTests: 0 } as IntelligenceData;
      }
      return data as IntelligenceData;
    },
  });

  // Sync local tests from server
  useEffect(() => {
    if (mapDetail?.tests) {
      setLocalTests(mapDetail.tests);
    }
  }, [mapDetail?.tests]);

  // Fetch lab-entered analyte values and AMR values
  useEffect(() => {
    if (!mapId) return;
    fetch(`${API_BASE}${mapApiBase}/analyte-values`, { headers: authHeaders() })
      .then(r => r.json()).then((rows: any[]) => {
        // Group by analyte: an analyte can carry several age/sex bands. The old
        // `m[row.analyte] = row` kept only whichever band came back last, which
        // silently hid the rest and was order-dependent. Sorted All-ages first.
        const m: Record<string, AnalyteValues[]> = {};
        for (const row of rows) {
          if (!m[row.analyte]) m[row.analyte] = [];
          m[row.analyte].push(row);
        }
        for (const list of Object.values(m)) {
          list.sort((a, b) => (isAllAgesBand(a) ? -1 : isAllAgesBand(b) ? 1 : (a.age_min_days ?? 0) - (b.age_min_days ?? 0)));
        }
        setAnalyteValuesMap(m);
      }).catch(() => {});
    fetch(`${API_BASE}${mapApiBase}/amr-values`, { headers: authHeaders() })
      .then(r => r.json()).then((rows: any[]) => {
        const m: Record<string, AmrEntry> = {};
        for (const row of rows) m[`${row.instrument_id}::${row.analyte}::${row.specimen_type || ""}`] = row;
        setAmrValuesMap(m);
      }).catch(() => {});
  }, [mapId, mapApiBase]);

  // Save analyte values (ref range, critical values, units) for ONE band.
  // `values` carries its own band fields, so the PUT addresses that band; a value
  // object with no band fields defaults to All-ages server-side, which is what
  // every row meant before bands existed.
  const handleSaveAnalyteValues = useCallback(async (analyte: string, values: AnalyteValues) => {
    const res = await fetch(`${API_BASE}${mapApiBase}/analyte-values/${encodeURIComponent(analyte)}`, {
      method: "PUT",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(values),
    });
    if (!res.ok) {
      const msg = await res.json().then((d: any) => d?.error).catch(() => null);
      toast({ title: "Values not saved", description: msg || "Server error. Please try again.", variant: "destructive" });
      throw new Error(msg || `analyte-values save failed (${res.status})`);
    }
    const saved: AnalyteValues = await res.json().catch(() => values);
    // Replace the matching band only. Replacing the whole analyte would drop the
    // other bands out of local state until a reload.
    setAnalyteValuesMap(prev => {
      const list = prev[analyte] ?? [];
      const idx = list.findIndex(b => sameBand(b, saved));
      const next = idx >= 0 ? list.map((b, i) => (i === idx ? saved : b)) : [...list, saved];
      next.sort((a, b) => (isAllAgesBand(a) ? -1 : isAllAgesBand(b) ? 1 : (a.age_min_days ?? 0) - (b.age_min_days ?? 0)));
      return { ...prev, [analyte]: next };
    });
  }, [mapId, mapApiBase, toast]);

  // Delete one age/sex band off an analyte. The server refuses an attested band
  // (493.1253) and never removes the analyte from the map itself.
  const handleDeleteAnalyteBand = useCallback(async (analyte: string, band: AnalyteValues) => {
    const res = await fetch(`${API_BASE}${mapApiBase}/analyte-values/${encodeURIComponent(analyte)}/band`, {
      method: "DELETE",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ age_min_days: band.age_min_days ?? 0, age_max_days: band.age_max_days ?? ALL_AGES.age_max_days, sex: band.sex ?? "A", specimen_type: band.specimen_type ?? "", condition_label: band.condition_label ?? "" }),
    });
    if (!res.ok) {
      const msg = await res.json().then((d: any) => d?.error).catch(() => null);
      toast({ title: "Band not removed", description: msg || "Server error. Please try again.", variant: "destructive" });
      throw new Error(msg || `band delete failed (${res.status})`);
    }
    setAnalyteValuesMap(prev => ({ ...prev, [analyte]: (prev[analyte] ?? []).filter(b => !sameBand(b, band)) }));
    toast({ title: "Band removed", description: `${analyte}: ${bandName(band)}` });
  }, [mapId, mapApiBase, toast]);

  // Save AMR values (per instrument)
  const handleSaveAmrValues = useCallback(async (analyte: string, instrumentId: number, values: AmrSaveValues) => {
    const res = await fetch(`${API_BASE}${mapApiBase}/amr-values/${instrumentId}/${encodeURIComponent(analyte)}`, {
      method: "PUT",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(values),
    });
    if (!res.ok) {
      const msg = await res.json().then((d: any) => d?.error).catch(() => null);
      toast({ title: "AMR not saved", description: msg || "Server error. Please try again.", variant: "destructive" });
      throw new Error(msg || `amr-values save failed (${res.status})`);
    }
    const saved = await res.json().catch(() => null);
    const key = `${instrumentId}::${analyte}::${values.specimen_type || ""}`;
    setAmrValuesMap(prev => ({ ...prev, [key]: saved && !saved.error ? saved : { ...prev[key], ...values } }));
  }, [mapId, mapApiBase, toast]);

  // Wave A4 provenance actions: MEC review on critical values, 493.1253
  // attestation + unlock on ref range and per-instrument AMR. Lab-scoped
  // routes only; the prop is undefined on the legacy URL form so the
  // controls do not render there. The server returns the fresh row, which
  // refreshes state so badges/locks update immediately.
  const handleProvenance = useCallback(async (
    action: "mec-review" | "attest-ref" | "unlock-ref" | "attest-amr" | "unlock-amr",
    analyte: string,
    payload?: Record<string, string>,
    instrumentId?: number,
  ) => {
    const enc = encodeURIComponent(analyte);
    const url =
      action === "mec-review" ? `${mapApiBase}/analyte-values/${enc}/mec-review` :
      action === "attest-ref" ? `${mapApiBase}/analyte-values/${enc}/attest-ref` :
      action === "unlock-ref" ? `${mapApiBase}/analyte-values/${enc}/unlock-ref` :
      action === "attest-amr" ? `${mapApiBase}/amr-values/${instrumentId}/${enc}/attest` :
      `${mapApiBase}/amr-values/${instrumentId}/${enc}/unlock`;
    const r = await fetch(`${API_BASE}${url}`, {
      method: "POST",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(payload || {}),
    });
    const row = await r.json();
    if (!r.ok) { alert(row?.error || "Action failed"); return; }
    if (action === "attest-amr" || action === "unlock-amr") {
      setAmrValuesMap(prev => ({ ...prev, [`${instrumentId}::${analyte}::${row.specimen_type || ""}`]: row }));
    } else {
      // The analyte's entry is an ARRAY of bands; replace only the band the
      // server returned (it used to overwrite the whole array with one row,
      // which collapsed a multi-band analyte to "All ages" until reload).
      setAnalyteValuesMap(prev => {
        const bands = prev[analyte] || [];
        const idx = bands.findIndex(b => sameBand(b, row));
        const next = idx >= 0 ? bands.map((b, i) => (i === idx ? row : b)) : [...bands, row];
        return { ...prev, [analyte]: next };
      });
    }
  }, [mapApiBase]);

  // Intelligence — use API data or compute client-side from localTests
  // Compute the panel from the LIVE local tests so it agrees with the grid and
  // updates the moment a study stamps a date. The server intelligence
  // (intelligenceRaw) hardcodes compliantTests=0 and returns the static total
  // requirement rather than what is still outstanding, so it is only a loading
  // fallback for the brief window before local tests hydrate.
  const intelligence: IntelligenceData = useMemo(
    () =>
      localTests.length > 0
        ? computeIntelligence(localTests)
        : intelligenceRaw ?? computeIntelligence(localTests),
    [intelligenceRaw, localTests]
  );

  // Auto-save mutation
  const saveMutation = useMutation({
    mutationFn: async ({
      analyte,
      updates,
    }: {
      analyte: string;
      updates: Partial<TestRecord>;
    }) => {
      const encoded = encodeURIComponent(analyte);
      const res = await fetch(
        `${API_BASE}${mapApiBase}/tests/${encoded}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json", ...authHeaders() },
          body: JSON.stringify(updates),
        }
      );
      if (!res.ok) throw new Error("Failed to save");
      return res.json();
    },
    onError: () => {
      toast({ title: "Auto-save failed", variant: "destructive" });
    },
  });

  // Field change with 1.5s debounce
  const handleFieldChange = useCallback(
    (analyte: string, field: string, value: string) => {
      if (readOnly) return;
      setLocalTests((prev) =>
        prev.map((t) =>
          t.analyte === analyte ? { ...t, [field]: value || null } : t
        )
      );
      const key = `${analyte}::${field}`;
      const existing = debounceTimers.current.get(key);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        saveMutation.mutate({ analyte, updates: { [field]: value || null } });
        debounceTimers.current.delete(key);
      }, 1500);
      debounceTimers.current.set(key, timer);
    },
    [saveMutation, readOnly]
  );

  // Several fields at once, saved immediately (the N/A control, #77 part B).
  const handleFieldsChange = useCallback(
    (analyte: string, updates: Partial<TestRecord>) => {
      if (readOnly) return;
      setLocalTests((prev) => prev.map((t) => (t.analyte === analyte ? { ...t, ...updates } : t)));
      saveMutation.mutate({ analyte, updates }, {
        // BUG-015: correlation counts are computed on the server (labWideCorrelation drops a not-applicable test from
        // every count), so a method_comp_na change refetches the map and the intelligence panel.
        onSuccess: () => {
          if ("method_comp_na" in updates) {
            qc.invalidateQueries({ queryKey: [mapDetailUrl] });
            qc.invalidateQueries({ queryKey: [`${mapApiBase}/intelligence`] });
          }
        },
      });
    },
    [saveMutation, readOnly, qc, mapDetailUrl, mapApiBase]
  );

  // Scroll to analyte row
  function scrollToAnalyte(analyte: string) {
    const el = rowRefs.current.get(analyte);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.add("bg-yellow-50", "dark:bg-yellow-950/20");
      setTimeout(() => {
        el.classList.remove("bg-yellow-50", "dark:bg-yellow-950/20");
      }, 1800);
    }
  }

  // Derived data
  const specialties = useMemo(() => {
    const s = new Set<string>();
    localTests.forEach((t) => s.add(t.specialty));
    return Array.from(s).sort();
  }, [localTests]);

  // Per-column sortable headers. Default sort is Analyte ascending to match
  // the previous always-on behavior; user clicks toggle direction or pick
  // a different column. Sortable fields cover every data column except
  // Actions. Date columns sort missing/null values to the end (descending
  // last) so missing-date rows do not crowd the top.
  type MapSortField =
    | "analyte"
    | "instruments"
    | "specialty"
    | "complexity"
    | "cfr"
    | "correlation_required"
    | "last_cal_ver"
    | "last_method_comp"
    | "last_precision"
    | "last_sop_review"
    | "notes";
  const [sortField, setSortField] = useState<MapSortField>("analyte");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const handleSort = (field: MapSortField) => {
    if (sortField === field) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else { setSortField(field); setSortDir("asc"); }
  };

  const filteredTests = useMemo(() => {
    const base = filterSpecialty === "all" ? localTests : localTests.filter((t) => t.specialty === filterSpecialty);
    // Pull comparison values per field. Dates use "9999-12-31" sentinel so
    // null sorts to the end on ascending. Booleans coerce to 0/1.
    const valueFor = (t: TestRecord, f: MapSortField): string | number => {
      switch (f) {
        case "analyte":              return t.analyte.toLowerCase();
        case "instruments":          return ((t.instruments ?? [])[0]?.instrument_name ?? "").toLowerCase();
        case "specialty":            return (t.specialty ?? "").toLowerCase();
        case "complexity":           return (t.complexity ?? "").toLowerCase();
        case "cfr":                  return getCFR(t.specialty).toLowerCase();
        case "correlation_required": return ((t.complexity !== "WAIVED") && (correlationInstrumentCount(t) >= 2)) ? 0 : 1;
        case "last_cal_ver":         return t.last_cal_ver ?? "9999-12-31";
        case "last_method_comp":     return t.last_method_comp ?? "9999-12-31";
        case "last_precision":       return t.last_precision ?? "9999-12-31";
        case "last_sop_review":      return sopDate(t) ?? "9999-12-31";
        case "notes":                return (t.notes ?? "").toLowerCase();
      }
    };
    return [...base].sort((a, b) => {
      const av = valueFor(a, sortField);
      const bv = valueFor(b, sortField);
      if (av < bv) return sortDir === "asc" ? -1 : 1;
      if (av > bv) return sortDir === "asc" ? 1 : -1;
      return 0;
    });
  }, [localTests, filterSpecialty, sortField, sortDir]);

  // Header component — active column shows a teal directional arrow,
  // inactive columns show a muted ↕ as the affordance.
  const SortableHeader = ({ field, children, className }: { field: MapSortField; children: React.ReactNode; className?: string }) => {
    const isActive = sortField === field;
    return (
      <th
        className={`sticky top-0 z-20 bg-muted px-3 py-2.5 text-left font-semibold text-muted-foreground whitespace-nowrap cursor-pointer hover:text-[#01696F] select-none ${className ?? ""}`}
        onClick={() => handleSort(field)}
      >
        <span className="inline-flex items-center gap-1">
          {children}
          {isActive ? (
            <span className="text-xs text-[#01696F]">{sortDir === "asc" ? "▲" : "▼"}</span>
          ) : (
            <span className="text-xs text-muted-foreground/40">{"↕"}</span>
          )}
        </span>
      </th>
    );
  };

  const compliance = useMemo(() => calcCompliance(localTests), [localTests]);

  function formatDate(iso: string | null | undefined): string {
    if (!iso) return "-";
    try {
      return new Date(iso).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      });
    } catch {
      return "-";
    }
  }

  const scoreColor =
    compliance.score >= 80
      ? "text-emerald-600"
      : compliance.score >= 60
      ? "text-amber-600"
      : "text-red-600";

  const scoreBarColor =
    compliance.score >= 80
      ? "bg-emerald-500"
      : compliance.score >= 60
      ? "bg-amber-400"
      : "bg-red-500";

  // ── Loading / error states ───────────────────────────────────────────────

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[40vh]">
        <div className="text-muted-foreground text-sm">Loading map…</div>
      </div>
    );
  }

  if (!mapDetail) {
    return (
      <div className="flex items-center justify-center min-h-[40vh] flex-col gap-3">
        <p className="text-muted-foreground text-sm">Map not found.</p>
        <Button asChild variant="outline" size="sm">
          <Link href={activeLabId ? `/labs/${activeLabId}/veritamap-app` : "/veritamap-app"}>
            <ArrowLeft size={13} className="mr-1" />
            Back to Maps
          </Link>
        </Button>
      </div>
    );
  }

  if (localTests.length === 0 && !isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[40vh] flex-col gap-4">
        {/* Copy-from banner: show when map has no tests but instruments exist */}
        {!readOnly && instrumentsWithTests.length > 0 && emptyInstruments.length > 0 && (
          <div className="w-full max-w-lg">
            {emptyInstruments.length > 1 && (
              <div className="mb-3">
                <label className="text-xs text-muted-foreground mb-1 block">Copy tests to:</label>
                <select
                  value={currentInstrumentId ?? ''}
                  onChange={e => setCopyFromInstrumentId(Number(e.target.value))}
                  className="text-sm border border-border rounded-lg px-3 py-1.5 bg-background text-foreground w-full"
                >
                  {emptyInstruments.map(inst => (
                    <option key={inst.id} value={inst.id}>{inst.name}</option>
                  ))}
                </select>
              </div>
            )}
            <CopyFromBanner
              instruments={instrumentsWithTests}
              onCopy={handleCopyFrom}
              isCopying={isCopying}
            />
          </div>
        )}
        {instrumentsWithTests.length === 0 && (
          <>
            <p className="text-muted-foreground text-sm">
              This map has no tests yet.
            </p>
            <Button
              hidden={readOnly}
              onClick={() => navigate(activeLabId
                ? `/labs/${activeLabId}/veritamap-app/${mapId}/build`
                : `/veritamap-app/${mapId}/build`)}
              className="bg-primary hover:bg-primary/90 text-primary-foreground"
            >
              Build Test Menu
              <ChevronRight size={13} className="ml-1" />
            </Button>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col lg:flex-row min-h-[calc(100vh-64px)]">
      {/* ── Sidebar ──────────────────────────────────────────────────────── */}
      <aside
        className={`lg:sticky lg:top-16 lg:h-[calc(100vh-64px)] lg:overflow-y-auto border-b lg:border-b-0 lg:border-r border-border bg-card shrink-0 flex flex-col transition-all ${
          sidebarOpen ? "lg:w-56" : "lg:w-56"
        }`}
      >
        {/* Mobile top bar */}
        <div className="flex items-center justify-between px-4 py-3 lg:hidden">
          <span className="font-semibold text-sm truncate">{mapDetail.name}</span>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={() => setSidebarOpen((v) => !v)}
          >
            <Filter size={13} />
          </Button>
        </div>

        {/* Sidebar content */}
        <div
          className={`${
            !sidebarOpen ? "hidden lg:flex" : "flex"
          } flex-col gap-4 px-4 pb-4 lg:px-3 lg:py-4`}
        >
          {/* Back */}
          <Button
            variant="ghost"
            size="sm"
            asChild
            className="justify-start -ml-1 text-muted-foreground h-8 text-xs px-2"
          >
            <Link href={activeLabId ? `/labs/${activeLabId}/veritamap-app` : "/veritamap-app"}>
              <ArrowLeft size={12} className="mr-1" /> All Maps
            </Link>
          </Button>

          {/* Toggle: This map / Whole lab. PARKING_LOT #19 Phase 1.
              Hidden for single-map labs to avoid clutter. */}
          {allMaps.length > 1 && (
            <div className="flex items-center gap-1 rounded-md border border-border bg-background p-0.5">
              <Button
                size="sm"
                className="flex-1 h-7 text-[11px] px-2 bg-primary text-primary-foreground hover:bg-primary/90"
              >
                This map
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="flex-1 h-7 text-[11px] px-2"
                onClick={() => navigate(activeLabId
                  ? `/labs/${activeLabId}/veritamap-app/labwide`
                  : "/veritamap-app/labwide")}
              >
                Whole lab
              </Button>
            </div>
          )}

          {/* Map name + date */}
          <div>
            <div className="font-semibold text-sm leading-tight mb-0.5 break-words">
              {mapDetail.name}
            </div>
            <div className="text-[10px] text-muted-foreground">
              Updated {formatDate(mapDetail.updated_at)}
            </div>
          </div>

          {/* Compliance score */}
          <div className="rounded-lg border border-border bg-background p-3">
            <div className="text-[10px] text-muted-foreground mb-1 uppercase tracking-wide font-medium">
              Compliance Score
            </div>
            <div className={`text-2xl font-bold tabular-nums ${scoreColor}`}>
              {compliance.score}%
            </div>
            <div className="mt-1.5 h-1.5 rounded-full bg-muted overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${scoreBarColor}`}
                style={{ width: `${compliance.score}%` }}
              />
            </div>
            <div className="mt-2 space-y-1">
              {compliance.calVerOverdue > 0 && (
                <div className="flex items-center gap-1 text-[10px] text-red-600">
                  <AlertOctagon size={10} />
                  {compliance.calVerOverdue} cal ver overdue
                </div>
              )}
              {compliance.methodCompMissing > 0 && (
                <div className="flex items-center gap-1 text-[10px] text-amber-600">
                  <AlertTriangle size={10} />
                  {compliance.methodCompMissing} method comp missing
                </div>
              )}
              {compliance.sopOverdue > 0 && (
                <div className="flex items-center gap-1 text-[10px] text-amber-600">
                  <AlertTriangle size={10} />
                  {compliance.sopOverdue} SOP overdue
                </div>
              )}
              {compliance.calVerOverdue === 0 &&
                compliance.methodCompMissing === 0 && (
                  <div className="flex items-center gap-1 text-[10px] text-emerald-600">
                    <CheckCircle2 size={10} />
                    No critical gaps
                  </div>
                )}
            </div>
          </div>

          {/* Edit Instruments */}
          <Button
            variant="outline"
            size="sm"
            className="h-8 text-xs justify-start"
            hidden={readOnly}
            onClick={() => navigate(activeLabId
              ? `/labs/${activeLabId}/veritamap-app/${mapId}/build`
              : `/veritamap-app/${mapId}/build`)}
          >
            <Edit size={11} className="mr-1.5" />
            Edit Instruments
          </Button>

          {/* Specialty filter */}
          <div>
            <div className="text-[10px] text-muted-foreground mb-1.5 uppercase tracking-wide font-medium">
              Filter by Specialty
            </div>
            <div className="flex flex-col gap-0.5">
              <button
                className={`text-left text-xs px-2 py-1 rounded transition-colors ${
                  filterSpecialty === "all"
                    ? "bg-primary/10 text-primary font-medium"
                    : "text-muted-foreground hover:bg-muted"
                }`}
                onClick={() => setFilterSpecialty("all")}
              >
                All ({localTests.length})
              </button>
              {specialties.map((s) => {
                const count = localTests.filter((t) => t.specialty === s).length;
                return (
                  <button
                    key={s}
                    className={`text-left text-xs px-2 py-1 rounded transition-colors truncate ${
                      filterSpecialty === s
                        ? "bg-primary/10 text-primary font-medium"
                        : "text-muted-foreground hover:bg-muted"
                    }`}
                    onClick={() => setFilterSpecialty(s)}
                  >
                    {s} ({count})
                  </button>
                );
              })}
            </div>
          </div>

          {/* Export Excel */}
          <Button
            variant="outline"
            size="sm"
            className="h-8 text-xs justify-start"
            disabled={excelLoading}
            data-fn="export"
            onClick={async () => {
              setExcelLoading(true);
              try {
                await exportExcel(mapDetail.id, mapDetail.name, activeLabId);
              } catch (e) {
                console.error("Excel export error:", e);
                toast({ title: "Export failed", description: "Could not generate Excel file.", variant: "destructive" });
              } finally {
                setExcelLoading(false);
              }
            }}
          >
            <Download size={11} className="mr-1.5" />
            {excelLoading ? "Exporting..." : "Export Excel"}
          </Button>

          {/* VeritaCheck CTA */}
          {!checkPageReadOnly && <Button
            asChild
            size="sm"
            className="mt-1 bg-primary hover:bg-primary/90 text-primary-foreground h-8 text-xs"
          >
            <Link href="/veritacheck">
              <FlaskConical size={11} className="mr-1.5" />
              Run a Study in VeritaCheck{"\u00AE"}
            </Link>
          </Button>}
        </div>
      </aside>

      {/* ── Main content ──────────────────────────────────────────────────── */}
      <div className="flex-1 min-w-0 overflow-y-auto">
        <div className="px-4 sm:px-6 py-5">
          {/* Mobile header */}
          <div className="flex items-center justify-between mb-4 lg:hidden">
            <h1 className="font-bold text-lg">{mapDetail.name}</h1>
          </div>
      {seatViewOnly && (
        <div
          role="status"
          className="mb-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
        >
          You have view-only access to VeritaMap{"®"} for this lab. Values and dates are shown but cannot be changed here; ask the lab owner or an admin for edit access.
        </div>
      )}
      <ModuleHowToCard
        moduleKey="veritamap"
        moduleName="VeritaMap®"
        whatItDoes="VeritaMap is where you build your facility's test menu. Pick the instruments your lab runs, toggle the tests you actually perform on each, and the menu becomes the source of truth that feeds VeritaCheck (study setup), VeritaComp (competency programs), VeritaPT (PT coverage), and VeritaTrack (regulatory calendar). The menu also captures CLIA complexity and specialty, plus fields for the critical values, reference intervals, and AMR your lab will verify and enter per 42 CFR 493.1253."
        howToUse={[
          "Add the instruments your lab runs from the library of 278 analyzers and 35 manual procedures.",
          "Toggle the tests you actually perform on each instrument; CLIA complexity and specialty populate automatically.",
          "Record your facility's MEC-adopted critical values for each analyte, if your lab chooses to track them here.",
          "Enter your verified reference intervals and AMR per 42 CFR 493.1253.",
          "Other Verita modules read from this menu automatically; update here whenever you add or retire a test."
        ]}
      />


          {/* Intelligence Banner — HERO */}
          <IntelligenceBanner
            intelligence={intelligence}
            onAnalyteClick={scrollToAnalyte}
          />

          {/* Table meta row */}
          <div className="flex items-center justify-between mb-3">
            <div className="text-sm text-muted-foreground">
              Showing{" "}
              <span className="font-semibold text-foreground">
                {filteredTests.length}
              </span>{" "}
              of {localTests.length} tests
              {filterSpecialty !== "all" && (
                <span className="ml-1">
                  in{" "}
                  <span className="text-foreground font-medium">
                    {filterSpecialty}
                  </span>
                </span>
              )}
            </div>
            {saveMutation.isPending && (
              <span className="text-[10px] text-muted-foreground animate-pulse">
                Saving…
              </span>
            )}
          </div>

          {/* Legend */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mb-3 text-[10px] text-muted-foreground">
            <span className="flex items-center gap-1">
              <span className="inline-block w-2 h-2 rounded-full bg-emerald-500" />
              Compliant
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block w-2 h-2 rounded-full bg-amber-400" />
              Due within 30 days
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block w-2 h-2 rounded-full bg-red-500" />
              Overdue / Missing
            </span>
            <span className="flex items-center gap-1.5 border-l border-border pl-4">
              <span className="inline-block w-0.5 h-3 rounded-full bg-red-500" />
              Correlation gap
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-0.5 h-3 rounded-full bg-amber-400" />
              Cal Verification overdue
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-0.5 h-3 rounded-full bg-emerald-400/60" />
              Fully compliant
            </span>
          </div>

          {/* Copy-from banner: show when some instruments have no tests */}
          {!readOnly && emptyInstruments.length > 0 && instrumentsWithTests.length > 0 && (
            <div className="mb-4">
              {emptyInstruments.map(emptyInst => (
                <CopyFromBannerInline
                  key={emptyInst.id}
                  targetName={emptyInst.name}
                  targetId={emptyInst.id}
                  sources={instrumentsWithTests}
                  onCopy={async (sourceId) => {
                    setIsCopying(true);
                    try {
                      const res = await fetch(
                        `${API_BASE}${mapApiBase}/instruments/${emptyInst.id}/copy-from/${sourceId}`,
                        { method: 'POST', headers: authHeaders() }
                      );
                      const data = await res.json();
                      if (!res.ok) {
                        toast({ title: 'Copy failed', description: data.error, variant: 'destructive' });
                      } else {
                        toast({ title: 'Test menu copied', description: data.message });
                        qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && (q.queryKey[0] as string).endsWith(`/veritamap/maps/${mapId}`) });
                        qc.invalidateQueries({ queryKey: [`${mapApiBase}/instruments`] });
                        qc.invalidateQueries({ queryKey: [`${mapApiBase}/intelligence`] });
                      }
                    } catch {
                      toast({ title: 'Copy failed', description: 'Network error.', variant: 'destructive' });
                    } finally {
                      setIsCopying(false);
                    }
                  }}
                  isCopying={isCopying}
                />
              ))}
            </div>
          )}

          {/* Table */}
          <div className="sticky top-16 max-h-[calc(100vh-5rem)] overflow-auto rounded-xl border border-border" style={{WebkitOverflowScrolling: 'touch'}}>
            <table className="min-w-full text-xs" style={{minWidth: '1100px'}}>
              <thead>
                <tr className="bg-muted/60 border-b border-border">
                  <SortableHeader field="analyte">Analyte</SortableHeader>
                  <SortableHeader field="instruments">Instruments</SortableHeader>
                  <SortableHeader field="specialty">Specialty</SortableHeader>
                  <SortableHeader field="complexity">Complexity</SortableHeader>
                  <SortableHeader field="cfr">CFR</SortableHeader>
                  <SortableHeader field="correlation_required">
                    <span className="flex items-center gap-1">
                      <AlertCircle size={10} className="text-red-500" />
                      Correlation Req'd
                    </span>
                  </SortableHeader>
                  <SortableHeader field="last_cal_ver">Cal Verification</SortableHeader>
                  <SortableHeader field="last_method_comp">Method Comparison</SortableHeader>
                  <SortableHeader field="last_precision">Precision</SortableHeader>
                  <SortableHeader field="last_sop_review">SOP Review</SortableHeader>
                  <SortableHeader field="notes">Notes</SortableHeader>
                  <th className="sticky top-0 z-20 bg-muted px-3 py-2.5 text-left font-semibold text-muted-foreground whitespace-nowrap">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredTests.map((test) => (
                  <TestRow
                    key={test.analyte}
                    test={test}
                    onChange={handleFieldChange}
                    onChangeMany={handleFieldsChange}
                    onRowMount={(el) => {
                      if (el) rowRefs.current.set(test.analyte, el);
                      else rowRefs.current.delete(test.analyte);
                    }}
                    analyteBands={analyteValuesMap[test.analyte]}
                    amrValues={amrByAnalyte[test.analyte]}
                    onSaveAnalyteValues={handleSaveAnalyteValues}
                    onDeleteAnalyteBand={handleDeleteAnalyteBand}
                    onSaveAmrValues={handleSaveAmrValues}
                    onProvenance={activeLabId ? handleProvenance : undefined}
                    canUnlock={canUnlockProvenance}
                    onEditCorrelation={openCorrModal}
                    onSopLink={activeLabId && !readOnly ? setSopLinkFor : undefined}
                    onIfuLink={activeLabId && !readOnly ? (test, instr) => setIfuFor({ test, instr }) : undefined}
                    readOnly={readOnly}
                    colCount={12}
                  />
                ))}
              </tbody>
            </table>

            {filteredTests.length === 0 && (
              <div className="text-center py-12 text-muted-foreground text-sm">
                No tests in this specialty.
              </div>
            )}
          </div>

          {/* Footer */}
          <p className="text-[10px] text-muted-foreground mt-3">
            Changes auto-save after 1.5 seconds. Calibration Verification and Correlation / Method Comparison required
            for non-waived tests (42 CFR §493.1255). SOP review cadence: 2 years.
            Correlations required when 2+ instruments run the same analyte (42 CFR
            §493.1281).
          </p>
          {/* Legend for the asterisk that appears on Blood Bank / Immunohematology
              compatibility tests. Hover tooltip is easy to miss (and broken on
              mobile), so the explanation is printed here as the clinical-document
              standard. */}
          <p className="text-[10px] text-muted-foreground mt-1">
            <span className="font-semibold">*</span> Blood Bank / Immunohematology compatibility tests (ABO, Rh, antibody
            screen, crossmatch, DAT, phenotyping) are classified HIGH complexity when used for transfusion services, which
            is the dominant use case in clinical labs. Per 42 CFR §493.17.
          </p>
        </div>
      </div>

      <CorrelationEditModal
        open={corrModalOpen}
        onClose={() => setCorrModalOpen(false)}
        sourceTest={corrModalTest}
        existing={corrModalExisting}
        mapId={mapId ? parseInt(mapId, 10) : null}
        onSaved={() => { /* invalidation handled inside modal */ }}
      />
      {sopLinkFor && activeLabId && (
        <SopLinkDialog
          test={sopLinkFor}
          tests={(mapDetail?.tests ?? []) as TestRecord[]}
          labId={activeLabId}
          mapApiBase={mapApiBase}
          onClose={() => setSopLinkFor(null)}
          onSaved={() => { setSopLinkFor(null); qc.invalidateQueries({ queryKey: [mapDetailUrl] }); }}
        />
      )}
      {ifuFor && activeLabId && (
        <IfuLinkDialog
          analyte={ifuFor.test.analyte}
          instr={ifuFor.instr}
          mapApiBase={mapApiBase}
          onClose={() => setIfuFor(null)}
          onSaved={() => { setIfuFor(null); qc.invalidateQueries({ queryKey: [mapDetailUrl] }); }}
        />
      )}
    </div>
  );
}
