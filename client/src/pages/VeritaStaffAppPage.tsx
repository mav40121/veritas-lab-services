import { useState, useEffect } from "react";
import { labTodayIso, labDayOf } from "@/lib/labDate";
import { Link, useLocation, useParams } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/components/AuthContext";
import { ModuleHowToCard } from "@/components/ModuleHowToCard";
import { CompetencyRegisterButton } from "@/components/CompetencyRegisterButton";
import { useIsReadOnly } from "@/components/SubscriptionBanner";
import { API_BASE, responseErrorText } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useLabRoute } from "@/hooks/useLabRoute";
import { useMemberships, allowedAccreditorsForMembership } from "@/hooks/useMemberships";
import { downloadPdfToken } from "@/lib/utils";
import VeritaCeuAppPage from "@/pages/VeritaCeuAppPage";
import { LettersOfDelegation } from "@/components/LettersOfDelegation";
import { NysCqPanel } from "@/components/NysCqPanel";
import { NysFpfPanel, NysFpfDownloadButton } from "@/components/NysFpfPanel";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Plus, Trash2, ChevronLeft, Users, Lock, FileDown, Building2,
  CheckCircle2, AlertTriangle, Clock, UserPlus, Edit2, Calendar,
  Download, X, Upload, FileSpreadsheet, FileText, ExternalLink, Archive, FlaskConical,
  GraduationCap, Paperclip,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { useStaffOwnScope } from "@/hooks/useStaffLogin";
import { AttachCertificateDialog, CertificateAttestation, CertificateFiles, trainingFilesKey, uploadCertificate, useTrainingFiles } from "@/components/OutsideTrainingFiles";
import { OT_FILE_ACCEPT, OT_FILE_MAX_MB, OT_FILE_TYPES } from "@shared/outsideTraining";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DocumentLinkDialog, STAFF_DOC_TYPES, expirationStatus } from "@/components/DocumentLinkDialog";
import { EmployeeInstrumentsPickerDialog, type LabInstrument, instrumentLabel } from "@/components/EmployeeInstrumentsPickerDialog";
import { InstrumentStaffPanel } from "@/components/InstrumentStaffAssignDialog";
import { MarkExistingStaffDialog, unmarkedTestingStaff } from "@/components/MarkExistingStaffDialog";
import { RosterMembersPrompt, rosterPromptKey, type RosterMember } from "@/components/RosterMembersPrompt";
import { getStaffTitleLabel, getCredentialPickerGroups, buildCredentialFields, parseCredentialFields } from "@shared/staffTitles";
import { CLIA_ROLE_QUALIFICATIONS, tsQualificationsFor, QUALIFICATION_FOOTNOTE } from "@shared/cliaRoleQualifications";
import { FREE_CEU_CATALOG, FREE_CEU_VERIFIED } from "@shared/freeCeuCatalog";
import { competencyBadgeLabel, complexityLabel } from "@shared/staffListLabels";

// ── Types ──────────────────────────────────────────────────────────────
interface Lab {
  id: number;
  user_id: number;
  lab_name: string;
  clia_number: string;
  lab_address_street: string;
  lab_address_city: string;
  lab_address_state: string;
  lab_address_zip: string;
  lab_phone: string;
  certificate_type: string;
  accreditation_body: string;
  accreditation_body_other: string;
  includes_nys: number;
  // The lab's Laboratory Jurisdiction is NYS DOH / CLEP (server/nysRegime.ts). Sent by the server; never saved here.
  nys_from_jurisdiction?: boolean;
  complexity: string;
}

// NYS build PR 0 (Michael Q53 = 1, 2026-12-17): NYS applies when the lab ticked "Also operates under New York State
// requirements" or its jurisdiction is NYS-CLEP, the same answer the server's competency schedule uses.
const labIsNys = (lab?: Pick<Lab, "includes_nys" | "nys_from_jurisdiction"> | null): boolean =>
  lab?.includes_nys === 1 || !!lab?.nys_from_jurisdiction;

interface Role {
  id: number;
  employee_id: number;
  role: string;
  specialty_number: number | null;
  // CMS-209 Part B: a TC/TS scoped to the ENTIRE lab (expands to the lab's
  // specialty list on the 209). 1 = entire lab, 0/undefined = specific.
  all_specialties?: number;
}

interface CompetencySchedule {
  id: number;
  employee_id: number;
  initial_completed_at: string | null;
  initial_signed_by: string | null;
  six_month_due_at: string | null;
  six_month_completed_at: string | null;
  six_month_signed_by: string | null;
  first_annual_due_at: string | null;
  first_annual_completed_at: string | null;
  first_annual_signed_by: string | null;
  annual_due_at: string | null;
  last_annual_completed_at: string | null;
  last_annual_signed_by: string | null;
  nys_six_month_due_at: string | null;
  notes: string | null;
  /** 2026-10-11: 'new_hire' | 'existing'; null on records saved before the field (read as a new hire). */
  recorded_as?: string | null;
  training_completed_at?: string | null;
  training_documented_by?: string | null;
  training_record_url?: string | null;
}

/** The server's reading of the schedule (server/competencyReminders.ts competencyView): the same
 *  walk the dashboard tile, owed list, reminders and compliance score use. */
interface CompetencyStatus {
  bucket: "overdue" | "dueSoon30" | "dueSoon90" | "compliant";
  reason: string;
  nextDue: string | null;
  scheduled: boolean;
  cleared: boolean;
  label: string;
}

interface Employee {
  id: number;
  lab_id: number;
  last_name: string;
  first_name: string;
  middle_initial: string | null;
  title: string | null;
  /** Wave F PR F2: codified credential family. Nullable when the lab has not
   *  picked one yet (legacy free-text title still rendered as fallback). */
  title_code: string | null;
  hire_date: string | null;
  /** Wave H PR H1: soft-delete metadata. Nullable for active employees. */
  terminated_at: string | null;
  termination_reason: string | null;
  qualifications_text: string | null;
  /** Wave H PR H2: structured qualifications-verification metadata. */
  qualifications_verified_at: string | null;
  qualifications_verified_by: string | null;
  highest_complexity: string;
  performs_testing: number;
  /** 2026-06-08 Staff Portal access toggles. 0 = off, 1 = on. Defaults 0/0. */
  can_adjust_inventory: number;
  can_view_audit: number;
  status: string;
  roles: Role[];
  competencySchedule: CompetencySchedule | null;
  competencyStatus?: CompetencyStatus | null;
}

const CMS_SPECIALTIES: Record<number, string> = {
  1: "Bacteriology", 2: "Mycobacteriology", 3: "Mycology", 4: "Parasitology",
  5: "Virology", 6: "Diagnostic Immunology", 7: "Chemistry", 8: "Hematology",
  9: "Immunohematology", 10: "Radiobioassay", 11: "Cytology", 12: "Histopathology",
  13: "Dermatopathology", 14: "Ophthalmic Pathology", 15: "Oral Pathology",
  16: "Histocompatibility", 17: "Clinical Cytogenetics",
};

const ACCREDITORS = [
  { value: "TJC", label: "The Joint Commission (TJC)" },
  { value: "CAP", label: "College of American Pathologists (CAP)" },
  { value: "COLA", label: "COLA" },
  // ISO 15189 (#108): offered only when the lab is flagged for it; competency timing follows the CLIA rules.
  { value: "ISO", label: "ISO 15189" },
  { value: "CLIA_ONLY", label: "CLIA Only" },
  { value: "OTHER", label: "Other" },
];

// Sane bounds for hand-entered dates. A native <input type="date"> (and paste)
// can yield a 1-4 digit year, so a mistyped competency date once came in as
// year 0002 (Troy / Rachel 2026-09-18). min/max constrain the picker and
// isPlausibleYmd blocks a bad value before save; the server rejects it too.
const DATE_MIN = "1950-01-01";
const dateMax = () => labTodayIso();
function isPlausibleYmd(v: string | null | undefined): boolean {
  if (!v) return true; // empty is fine; not-entered is allowed
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const y = Number(m[1]);
  const nowY = new Date().getFullYear();
  return y >= 1950 && y <= nowY + 1;
}

function getCompetencyStatus(emp: Employee): { label: string; color: string; title: string } {
  // Every branch returns text + bg + border so the Badge renders legibly against any
  // surface (the old "Not set" branch painted gray-on-teal; San Carlos, 2026-06-05).
  // The status itself is the server's (emp.competencyStatus), so the badge, the dashboard
  // tile and the reminders cannot disagree.
  // The label is shared/staffListLabels.ts competencyBadgeLabel, which the staff list download prints too (2026-11-13).
  const st = emp.competencyStatus;
  const title = st ? `${st.label}. ${st.reason}${st.nextDue ? `, due ${st.nextDue}` : ""}` : "";
  const label = competencyBadgeLabel(st, !!emp.competencySchedule);
  const color = label === "Overdue" ? "text-red-600 bg-red-500/10 border-red-500/20"
    : label === "Not cleared" || label === "Due Soon" ? "text-amber-600 bg-amber-500/10 border-amber-500/20"
    : label === "Current" ? "text-emerald-600 bg-emerald-500/10 border-emerald-500/20"
    : "text-muted-foreground bg-muted/40 border-muted-foreground/30";
  return { label, color, title };
}

const isWaivedTester = (c?: string | null) => ["W", "WAIVED"].includes(String(c ?? "").trim().toUpperCase());
// BUG-031: waived testers read "Moderate" (anything not "H" fell through to Moderate).
const isWebLink = (v: string) => /^https?:\/\/\S+$/i.test(v.trim());

// Top-level switcher between the staff roster and the embedded VeritaCEU
// (Continuing Education) dashboard. CE lives as a tab in VeritaStaff, not a
// separate module.
type StaffTab = "roster" | "instruments" | "ce" | "delegations" | "nyscq" | "nysfpf";
// nys: the lab's jurisdiction is New York State (primary_regime NYS-CLEP); only then are the NYS certificates and NYS personnel
// form tabs shown.
function StaffTabs({ active, onChange, nys }: { active: StaffTab; onChange: (t: StaffTab) => void; nys?: boolean }) {
  const cls = (on: boolean) =>
    `px-3 py-2 text-sm font-medium -mb-px border-b-2 transition-colors ${on ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`;
  return (
    <div className="flex flex-wrap gap-1 mb-5 border-b border-border">
      <button onClick={() => onChange("roster")} className={cls(active === "roster")}>Staff</button>
      <button onClick={() => onChange("instruments")} className={cls(active === "instruments")} data-testid="staff-tab-instruments">Instruments</button>
      <button onClick={() => onChange("ce")} className={cls(active === "ce")}>Continuing Education</button>
      <button onClick={() => onChange("delegations")} className={cls(active === "delegations")}>Delegations</button>
      {nys && <button onClick={() => onChange("nyscq")} className={cls(active === "nyscq")} data-testid="staff-tab-nyscq">NYS certificates</button>}
      {nys && <button onClick={() => onChange("nysfpf")} className={cls(active === "nysfpf")} data-testid="staff-tab-nysfpf">NYS personnel form</button>}
    </div>
  );
}

// ── Main Component ──────────────────────────────────────────────────────

export default function VeritaStaffAppPage() {
  const { user, isLoggedIn } = useAuth();
  const readOnly = useIsReadOnly('veritastaff');
  const [, navigate] = useLocation();
  const params = useParams<{ employeeId?: string }>();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [showLabSetup, setShowLabSetup] = useState(false);
  const [showAddEmployee, setShowAddEmployee] = useState(false);
  const [editingEmployee, setEditingEmployee] = useState<Employee | null>(null);
  // Roster prompt: the lab member whose "Add to roster" opened the Add Employee form.
  const [addFromMember, setAddFromMember] = useState<RosterMember | null>(null);
  const [showCompetency, setShowCompetency] = useState<Employee | null>(null);
  const [generating209, setGenerating209] = useState(false);
  const [generatingPacket, setGeneratingPacket] = useState(false);
  const [downloadingList, setDownloadingList] = useState(false);
  const [showBulkImport, setShowBulkImport] = useState(false);
  const [showMarkExisting, setShowMarkExisting] = useState(false);
  // VeritaCEU rides in VeritaStaff as a tab (not a separate module).
  // ?tab=delegations deep-links to the Delegations tab (the "send this to the
  // medical director to sign" link on a draft letter).
  const [staffTab, setStaffTab] = useState<StaffTab>(() => {
    const t = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("tab") : null;
    return t === "delegations" || t === "ce" || t === "instruments" || t === "nyscq" || t === "nysfpf" ? t : "roster";
  });

  // Auth + plan check
  const hasAccess = isLoggedIn && !!user?.plan && ["annual", "professional", "lab", "complete", "veritamap", "veritascan", "veritacomp", "clinic", "waived", "community", "hospital", "large_hospital", "enterprise"].includes(user.plan);

  // Multi-Lab Tier 2 Phase 3.9b: entry-surface lab-scope. staff_labs uses
  // tier2_lab_id (FK to labs) since the legacy lab_id column on
  // staff_employees / staff_roles points at staff_labs(id), not labs(id).
  const activeLabId = useActiveLabId();
  const labRoute = useLabRoute();
  const labKey = activeLabId ? `/api/labs/${activeLabId}/staff/lab` : `/api/staff/lab`;
  const empKey = activeLabId ? `/api/labs/${activeLabId}/staff/employees` : `/api/staff/employees`;

  // Lab-aware accreditor gating: filter the staff_labs accreditation dropdown
  // to the bodies the master labs record is flagged for, plus always-allowed
  // CLIA_ONLY (every lab holds CLIA) and OTHER (escape hatch). The helper
  // returns CMS/Other in its always-allowed set; translate to this module's
  // value names (CLIA_ONLY/OTHER). VeritaStaff has no AABB option, so AABB
  // from the flag set is simply ignored here.
  const { data: memberships } = useMemberships();
  const activeMembership = memberships?.find(m => m.labId === activeLabId) ?? null;
  const isNysLab = activeMembership?.primaryRegime === "NYS-CLEP";
  const labFlagAllowed = allowedAccreditorsForMembership(activeMembership);
  const isStaffAccreditorAllowed = (value: string): boolean => {
    if (value === 'CLIA_ONLY' || value === 'OTHER') return true;
    return labFlagAllowed.has(value); // CAP, TJC, COLA, ISO matched 1:1
  };

  // Fetch lab
  const { data: lab, isLoading: labLoading } = useQuery<Lab | null>({
    queryKey: [labKey],
    enabled: !!hasAccess,
  });

  // Fetch employees
  const { data: employees = [], isLoading: empLoading, isError: empError } = useQuery<Employee[]>({
    queryKey: [empKey],
    enabled: !!hasAccess && !!lab,
  });

  // CMS-209 Part B: readiness (TC/TS needs-review gaps + lab specialty list).
  const readinessKey = activeLabId ? `/api/labs/${activeLabId}/staff/cms209-readiness` : `/api/staff/cms209-readiness`;
  const { data: cms209Readiness } = useQuery<{ labSpecialties: number[]; gaps: { employeeId?: number; name: string; role: string; reason: string; kind?: "specialty" | "director" | "left_no_date" }[]; ownOnly?: boolean }>({
    queryKey: [readinessKey],
    enabled: !!hasAccess && !!lab,
  });
  const cms209Gaps = cms209Readiness?.gaps ?? [];

  // PR E2 hotfix (2026-06-05): the dashboard-stats endpoint is the single
  // source of truth for the overdue set. Both the tile on the dashboard and
  // the ?filter=overdue list in this page share it, so the counts cannot
  // drift. Without this, the client-side getCompetencyStatus helper (which
  // does not check Initial competency) classified zero employees as overdue
  // while the server classified three.
  const dashStatsUrl = activeLabId ? `/api/labs/${activeLabId}/competency/dashboard-stats` : null;
  const { data: dashStats } = useQuery<{ overdueIds: number[] }>({
    queryKey: [dashStatsUrl ?? "no-dash-stats"],
    queryFn: async () => {
      if (!dashStatsUrl) return { overdueIds: [] };
      const r = await fetch(`${API_BASE}${dashStatsUrl}`, { headers: authHeaders() });
      if (!r.ok) return { overdueIds: [] };
      return r.json();
    },
    enabled: !!dashStatsUrl,
  });
  const overdueIdsSet = new Set<number>(dashStats?.overdueIds ?? []);

  // Wave F PR F3 (2026-06-06): same single-source-of-truth pattern as PR
  // E2's overdueIds. The credentials-dashboard-stats endpoint owns the
  // expiringEmployeeIds set so the tile count and the ?filter=expiring
  // banner cannot drift. Window is the server's default 60 days.
  const credStatsUrl = activeLabId ? `/api/labs/${activeLabId}/staff/credentials-dashboard-stats` : null;
  const { data: credStats } = useQuery<{ expiringEmployeeIds: number[] }>({
    queryKey: [credStatsUrl ?? "no-cred-stats"],
    queryFn: async () => {
      if (!credStatsUrl) return { expiringEmployeeIds: [] };
      const r = await fetch(`${API_BASE}${credStatsUrl}`, { headers: authHeaders() });
      if (!r.ok) return { expiringEmployeeIds: [] };
      return r.json();
    },
    enabled: !!credStatsUrl,
  });
  const expiringEmployeeIdsSet = new Set<number>(credStats?.expiringEmployeeIds ?? []);

  // If URL has employeeId, show that employee detail
  const selectedEmployee = params.employeeId
    ? employees.find((e) => e.id === Number(params.employeeId))
    : null;

  // Auto-show lab setup if no lab exists. #84 Phase 3: lab setup is
  // VeritaStaff setup, so never auto-open it for a view-only login.
  useEffect(() => {
    if (!labLoading && hasAccess && lab === null && !readOnly) {
      setShowLabSetup(true);
    }
  }, [lab, labLoading, hasAccess, readOnly]);

  if (!isLoggedIn) {
    return (
      <div className="container-default py-20 text-center">
        <Lock size={40} className="text-muted-foreground mx-auto mb-4" />
        <h2 className="font-serif text-2xl font-bold mb-2">Sign in to use VeritaStaff{"™"}</h2>
        <p className="text-muted-foreground mb-6">Manage your laboratory personnel, CLIA roles, and CMS 209 reports.</p>
        <Button asChild><Link href="/login">Sign In</Link></Button>
      </div>
    );
  }

  if (!hasAccess) {
    return (
      <div className="container-default py-20 text-center">
        <Lock size={40} className="text-muted-foreground mx-auto mb-4" />
        <h2 className="font-serif text-2xl font-bold mb-2">VeritaStaff{"™"} requires a Clinic plan or above</h2>
        <p className="text-muted-foreground mb-6">Upgrade your subscription to access personnel management features.</p>
        <Button asChild><Link href="/veritastaff">Learn More</Link></Button>
      </div>
    );
  }

  // ── Employee Detail View ──
  if (selectedEmployee) {
    return (
      <>
        <EmployeeDetailView
          employee={selectedEmployee}
          lab={lab!}
          onBack={() => navigate(activeLabId ? `/labs/${activeLabId}/veritastaff-app` : "/veritastaff-app")}
          onEdit={() => setEditingEmployee(selectedEmployee)}
          onCompetency={() => setShowCompetency(selectedEmployee)}
        />
        {/* Edit dialog — must be mounted here so the Edit button inside the detail view actually opens it. */}
        <EmployeeDialog
          open={!!editingEmployee}
          onOpenChange={(open) => { if (!open) setEditingEmployee(null); }}
          employee={editingEmployee}
          lab={lab ?? null}
        />
        {/* Competency dialog — same reasoning: detail-view's onCompetency only works if it is mounted in this branch. */}
        {showCompetency && (
          <CompetencyDialog
            open={!!showCompetency}
            onOpenChange={(open) => { if (!open) setShowCompetency(null); }}
            employee={showCompetency}
            lab={lab!}
          />
        )}
      </>
    );
  }

  // Delegations tab: the Medical Director Letters of Delegation (same lab scope).
  if (staffTab === "delegations") {
    return (
      <div className="container-default py-8">
        <h1 className="font-serif text-3xl font-bold flex items-center gap-2 mb-4">
          <Building2 size={28} className="text-primary" />
          VeritaStaff{"™"}
        </h1>
        <StaffTabs active="delegations" onChange={setStaffTab} nys={isNysLab} />
        <LettersOfDelegation activeLabId={activeLabId} />
      </div>
    );
  }

  // NYS certificates tab (NYS CLEP PR 3): certificates of qualification under 10 NYCRR Subpart 58-6. NYS-CLEP labs only; a
  // deep link (?tab=nyscq) on any other lab falls back to the roster.
  if (staffTab === "nyscq" && isNysLab) {
    return (
      <div className="container-default py-8">
        <h1 className="font-serif text-3xl font-bold flex items-center gap-2 mb-4">
          <Building2 size={28} className="text-primary" />
          VeritaStaff{"™"}
        </h1>
        <StaffTabs active="nyscq" onChange={setStaffTab} nys={isNysLab} />
        <NysCqPanel
          activeLabId={activeLabId}
          readOnly={readOnly}
          people={employees.map((e) => ({ id: e.id, name: [e.first_name, e.last_name].filter(Boolean).join(" "), active: !e.terminated_at && e.status !== "inactive" }))}
        />
      </div>
    );
  }

  // NYS personnel form tab (NYS CLEP PR 4): New York's Facility Personnel Form (DOH 709), filled in from VeritaStaff. NYS-CLEP labs
  // only; a deep link (?tab=nysfpf) on any other lab falls back to the roster.
  if (staffTab === "nysfpf" && isNysLab) {
    return (
      <div className="container-default py-8">
        <h1 className="font-serif text-3xl font-bold flex items-center gap-2 mb-4">
          <Building2 size={28} className="text-primary" />
          VeritaStaff{"™"}
        </h1>
        <StaffTabs active="nysfpf" onChange={setStaffTab} nys={isNysLab} />
        <NysFpfPanel activeLabId={activeLabId} readOnly={readOnly} />
      </div>
    );
  }

  // Instruments tab: who runs what, assigned from the instrument side, one instrument or several at once.
  if (staffTab === "instruments") {
    return (
      <div className="container-default py-8">
        <h1 className="font-serif text-3xl font-bold flex items-center gap-2 mb-4">
          <Building2 size={28} className="text-primary" />
          VeritaStaff{"™"}
        </h1>
        <StaffTabs active="instruments" onChange={setStaffTab} nys={isNysLab} />
        <InstrumentStaffPanel labId={activeLabId} readOnly={readOnly} />
      </div>
    );
  }

  // VeritaCEU tab: the embedded Continuing Education dashboard (same lab scope).
  if (staffTab === "ce") {
    return (
      <div className="container-default py-8">
        <h1 className="font-serif text-3xl font-bold flex items-center gap-2 mb-4">
          <Building2 size={28} className="text-primary" />
          VeritaStaff{"™"}
        </h1>
        <StaffTabs active="ce" onChange={setStaffTab} nys={isNysLab} />
        <VeritaCeuAppPage embedded />
      </div>
    );
  }

  return (
    <div className="container-default py-8">
      <StaffTabs active="roster" onChange={setStaffTab} nys={isNysLab} />
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-6">
        <div>
          <h1 className="font-serif text-3xl font-bold flex items-center gap-2">
            <Building2 size={28} className="text-primary" />
            VeritaStaff{"™"}
          </h1>
          {lab && (
            <p className="text-muted-foreground mt-1">
              {lab.lab_name} &middot; CLIA: {lab.clia_number?.trim() || "Not on file"}
              {!readOnly && <button onClick={() => setShowLabSetup(true)} className="ml-2 text-primary text-xs hover:underline">(Edit Lab)</button>}
            </p>
          )}
        </div>
        {/* BUG-030: the button row wraps on narrow screens (it ran 427px off a phone screen). */}
        <div className="flex flex-wrap gap-2">
          {lab && (
            <>
              <Button variant="outline" size="sm" onClick={() => setShowAddEmployee(true)} disabled={readOnly}>
                <UserPlus size={14} className="mr-1.5" /> Add Employee
              </Button>
              <Button variant="outline" size="sm" onClick={() => setShowBulkImport(true)} disabled={readOnly} data-fn="import">
                <Upload size={14} className="mr-1.5" /> Bulk Import
              </Button>
              <Button variant="outline" size="sm" onClick={() => setStaffTab("instruments")} title="Assign staff from the instrument side: tick test systems or manual tests, then pick who runs them" data-testid="button-assign-by-instrument">
                <FlaskConical size={14} className="mr-1.5" /> Assign by Instrument
              </Button>
              {/* Staff list download (Heywood 2026-11-13): the active roster as a printable Excel list. Not shown to a
                  Staff login limited to their own record; the server refuses it the same way it refuses the CMS 209. */}
              {activeLabId && !cms209Readiness?.ownOnly && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleDownloadStaffList}
                  disabled={downloadingList || employees.length === 0}
                  title="Excel list of the active staff on this roster: name, title, CLIA roles, complexity, competency status and hire date. Prints landscape, one page wide."
                  data-testid="button-download-staff-list"
                  data-fn="export"
                >
                  <FileSpreadsheet size={14} className="mr-1.5" /> {downloadingList ? "Preparing..." : "Download staff list"}
                </Button>
              )}
              <Button size="sm" className="bg-primary hover:bg-primary/90" onClick={handleGenerate209} disabled={generating209 || readOnly} data-fn="export">
                <FileDown size={14} className="mr-1.5" /> {generating209 ? "Generating..." : "Generate CMS 209"}
              </Button>
              {/* NYS CLEP PR 4: a New York lab files the Facility Personnel Form beside the CMS 209. NYS-CLEP only; not shown to a
                  Staff login limited to their own record (the server refuses it, since it lists the whole lab). */}
              {isNysLab && activeLabId && cms209Readiness && !cms209Readiness.ownOnly && <NysFpfDownloadButton labId={activeLabId} />}
              {/* Wave G PR G5 (2026-06-06): one-click Day-1 survey packet.
                  Surveyor walks in, lab director clicks once, downloads
                  appear: CMS-209 personnel report + locked competency
                  bundle (last 12 months). Two files because the bundle is
                  already a zip; wrapping a zip in another zip is the
                  worst experience for the surveyor on the other end. */}
              <Button
                size="sm"
                variant="outline"
                onClick={handleDayOnePacket}
                disabled={generatingPacket || readOnly}
                data-fn="export"
                title="One click: CMS-209 + locked competency bundle (last 12 months)"
              >
                <Archive size={14} className="mr-1.5" />
                {generatingPacket ? "Building packet..." : "Day-1 Survey Packet"}
              </Button>
              <CompetencyRegisterButton />
              {/* Michael Q19 = 1: mark a loaded roster's existing staff in one step (only shown while someone is unmarked). */}
              {unmarkedTestingStaff(employees as any).length > 0 && (
                <Button variant="outline" size="sm" onClick={() => setShowMarkExisting(true)} disabled={readOnly} data-testid="button-mark-existing"
                  title="Mark the people who were testing before your lab kept competency records here">
                  <Users size={14} className="mr-1.5" /> Mark existing staff ({unmarkedTestingStaff(employees as any).length})
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      <ModuleHowToCard
        moduleKey="veritastaff"
        moduleName="VeritaStaff™"
        whatItDoes="VeritaStaff is the personnel roster with CLIA role assignments (Laboratory Director, Clinical Consultant, Technical Consultant, Technical Supervisor, General Supervisor, Testing Personnel) and specialty tracking. Auto-generates the CMS 209 Laboratory Personnel Report."
        howToUse={[
          "Add each staff member with their CLIA role, qualifications, and assigned specialties.",
          "Update credentials, license expirations, and training records as they change.",
          "Generate the CMS 209 Laboratory Personnel Report with one click when CMS asks.",
          "Cross-link to VeritaComp for the competency side of each staff member.",
          "Run the roster view weekly to see who is current, who is due, and who is overdue."
        ]}
      />

      {/* CMS-209 Part B: needs-review banner. TC/TS whose specialty is missing
          (or entire-lab with an empty lab list) render blank on the 209, so the
          director sees exactly who to fix before generating. */}
      {lab && cms209Gaps.length > 0 && (
        <div className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3" data-testid="cms209-gaps-banner">
          <div className="flex items-center gap-2 text-sm font-semibold text-amber-800 dark:text-amber-300">
            <AlertTriangle size={16} className="shrink-0" />
            {/* 2026-12-23: the list can also name a second laboratory director or someone who left with no date on file
                (kind "director" / "left_no_date"); the TC/TS wording stays when every item is a missing specialty. */}
            {(() => {
              const allSpecialty = cms209Gaps.every((g) => !g.kind || g.kind === "specialty");
              if (cms209Readiness?.ownOnly) {
                return allSpecialty
                  ? "Your TC/TS assignment needs a specialty before the CMS 209 is complete. Ask your lab director or supervisor to add it."
                  : "Your entry needs attention before the CMS 209 is complete. Ask your lab director or supervisor.";
              }
              return allSpecialty
                ? `${cms209Gaps.length} TC/TS assignment${cms209Gaps.length === 1 ? "" : "s"} need a specialty before the CMS 209 is complete`
                : `${cms209Gaps.length} item${cms209Gaps.length === 1 ? " needs" : "s need"} attention before the CMS 209 is complete`;
            })()}
          </div>
          <ul className="mt-1.5 space-y-0.5 text-xs text-amber-900 dark:text-amber-200">
            {cms209Gaps.map((g, i) => (
              <li key={`${g.employeeId}-${g.role}-${i}`}>
                <span className="font-mono font-bold">{g.role}</span> {g.name}: {g.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* PR E2 (2026-06-05): respect ?filter=overdue from the dashboard tile
          drilldown. Limits the rendered list to performs_testing employees
          whose competency status resolves to Overdue. Shows a "Showing overdue
          only" banner with a Clear link so the user can return to the full
          roster without typing in the address bar. */}
      {(() => {
        const filter = (typeof window !== "undefined") ? new URLSearchParams(window.location.search).get("filter") : null;
        if (filter !== "overdue") return null;
        return (
          <div className="mb-3 flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs">
            <AlertTriangle size={12} className="text-amber-600" />
            <span className="font-medium">Showing {overdueIdsSet.size} overdue testing personnel.</span>
            <button
              onClick={() => navigate(labRoute("/veritastaff-app"))}
              className="ml-auto text-primary hover:underline"
            >
              Clear filter
            </button>
          </div>
        );
      })()}

      {/* Wave F PR F3: same banner pattern for ?filter=expiring driven by the
          CredentialExpirationTile drilldown. Limits to employees with at
          least one credential expired or expiring within 60 days. */}
      {(() => {
        const filter = (typeof window !== "undefined") ? new URLSearchParams(window.location.search).get("filter") : null;
        if (filter !== "expiring") return null;
        return (
          <div className="mb-3 flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs">
            <Clock size={12} className="text-amber-600" />
            <span className="font-medium">Showing {expiringEmployeeIdsSet.size} personnel with credentials expiring within 60 days.</span>
            <button
              onClick={() => navigate(labRoute("/veritastaff-app"))}
              className="ml-auto text-primary hover:underline"
            >
              Clear filter
            </button>
          </div>
        );
      })()}

      {/* Roster prompt (2026-10-08): lab members who are not on the roster yet. */}
      {lab && activeLabId && !readOnly && (
        <RosterMembersPrompt labId={activeLabId} onAdd={(m) => { setEditingEmployee(null); setAddFromMember(m); setShowAddEmployee(true); }} />
      )}

      {/* Employee List */}
      {empLoading ? (
        <p className="text-muted-foreground">Loading employees...</p>
      ) : empError ? (
        <Card>
          <CardContent className="py-12 text-center">
            <AlertTriangle size={40} className="text-amber-600 mx-auto mb-4" />
            <h3 className="font-semibold text-lg mb-2">Could not load employees</h3>
            <p className="text-sm text-muted-foreground">The roster failed to load. Refresh the page to retry. Your staff data has not been changed.</p>
          </CardContent>
        </Card>
      ) : employees.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center">
            <Users size={40} className="text-muted-foreground mx-auto mb-4" />
            <h3 className="font-semibold text-lg mb-2">No employees yet</h3>
            <p className="text-sm text-muted-foreground mb-4">Add your first employee to get started with CLIA role assignments.</p>
            <Button onClick={() => setShowAddEmployee(true)} disabled={readOnly}>
              <UserPlus size={14} className="mr-1.5" /> Add Employee
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3">
          {employees
            .filter(emp => {
              const filter = (typeof window !== "undefined") ? new URLSearchParams(window.location.search).get("filter") : null;
              if (filter === "overdue") return overdueIdsSet.has(emp.id);
              if (filter === "expiring") return expiringEmployeeIdsSet.has(emp.id);
              return true;
            })
            .map((emp) => {
            const compStatus = getCompetencyStatus(emp);
            const roleNames = Array.from(new Set(emp.roles.map((r) => r.role)));
            return (
              <Card key={emp.id} data-testid="staff-employee-card" className="hover:border-primary/30 transition-colors cursor-pointer" onClick={() => navigate(labRoute(`/veritastaff-app/${emp.id}`))}>
                <CardContent className="py-4 px-5">
                  {/* BUG-030: name and badges wrap on a narrow screen (long titles pushed the card past a phone's width). */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="min-w-0 break-words">
                        <div className="font-semibold">
                          {emp.last_name}, {emp.first_name}{emp.middle_initial ? ` ${emp.middle_initial}.` : ""}
                          {emp.title && <span className="text-muted-foreground font-normal ml-1.5">{emp.title}</span>}
                        </div>
                        <div className="text-xs text-muted-foreground mt-0.5">
                          Hired: {emp.hire_date || "N/A"} &middot; {complexityLabel(emp.highest_complexity)} complexity
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {roleNames.map((r) => (
                        <Badge key={r} variant="outline" className="font-mono text-xs">{r}</Badge>
                      ))}
                      {emp.performs_testing === 1 && (
                        <Badge className={`text-xs border ${compStatus.color}`}>{compStatus.label}</Badge>
                      )}
                      <Badge variant="outline" className="text-xs">{emp.highest_complexity}</Badge>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Wave H PR H3 (2026-06-06): per-CLIA-role position descriptions.
          Surveyors expect to see a written PD per role on file
          (§493.1445(e)(15) / §493.1407(e)(14)). One card with six expandable role rows. */}
      {lab && <PositionDescriptionsCard className="mt-6" />}

      {/* Lab Setup Dialog */}
      <LabSetupDialog open={showLabSetup} onOpenChange={setShowLabSetup} lab={lab ?? null} isStaffAccreditorAllowed={isStaffAccreditorAllowed} />

      {/* Add/Edit Employee Dialog */}
      <EmployeeDialog
        open={showAddEmployee || !!editingEmployee}
        onOpenChange={(open) => { if (!open) { setShowAddEmployee(false); setEditingEmployee(null); setAddFromMember(null); } }}
        employee={editingEmployee}
        lab={lab ?? null}
        fromMember={editingEmployee ? null : addFromMember}
      />

      {/* Competency Dialog */}
      {showCompetency && (
        <CompetencyDialog
          open={!!showCompetency}
          onOpenChange={(open) => { if (!open) setShowCompetency(null); }}
          employee={showCompetency}
          lab={lab!}
        />
      )}

      {/* Bulk Import Dialog */}
      {lab && (
        <BulkImportDialog
          open={showBulkImport}
          onOpenChange={setShowBulkImport}
          lab={lab}
        />
      )}
      <MarkExistingStaffDialog open={showMarkExisting} onOpenChange={setShowMarkExisting} labId={activeLabId} employees={employees as any} />
    </div>
  );

  async function handleDownloadStaffList() {
    if (!activeLabId) return;
    setDownloadingList(true);
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/staff/employees/export.xlsx`, { headers: authHeaders() });
      if (!res.ok) throw new Error(await responseErrorText(res));
      const blob = await res.blob();
      const named = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") || "")?.[1];
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = named || `VeritaStaff_Staff_List_${labTodayIso()}.xlsx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err: any) {
      toast({ title: "Could not download the staff list", description: err.message, variant: "destructive" });
    } finally {
      setDownloadingList(false);
    }
  }

  async function handleGenerate209() {
    setGenerating209(true);
    try {
      const cms209Url = activeLabId
        ? `${API_BASE}/api/labs/${activeLabId}/staff/cms209`
        : `${API_BASE}/api/staff/cms209`;
      const res = await fetch(cms209Url, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
      });
      if (!res.ok) throw new Error(await responseErrorText(res));
      const { token } = await res.json();
      downloadPdfToken(token, `CMS_209_${lab?.clia_number || "report"}_${labTodayIso()}.pdf`);
      toast({ title: "CMS 209 generated", description: "Your personnel report has been downloaded." });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setGenerating209(false);
    }
  }

  // Wave G PR G5 (2026-06-06). Day-1 survey packet: one click, two
  // downloads — CMS-209 personnel report + the last-12-months VeritaComp
  // locked survey bundle. Composed client-side rather than server-side
  // because the survey bundle is already a zip, and wrapping a zip in
  // another zip is hostile UX for the surveyor on the other end (extra
  // unzip step, blurred file dates, lost folder structure).
  //
  //
  // The two downloads land in the browser's downloads tray side by side,
  // both stamped with today's date and the lab's CLIA number so the lab
  // director can drop them straight into a shared folder for the survey
  // visit.
  async function handleDayOnePacket() {
    if (!activeLabId) {
      toast({ title: "Active lab required", description: "Switch to the lab you are preparing for survey." });
      return;
    }
    setGeneratingPacket(true);
    try {
      const today = labTodayIso();
      const cliaTag = lab?.clia_number || "lab";

      // Step 1: CMS-209 personnel report.
      const cms209Res = await fetch(`${API_BASE}/api/labs/${activeLabId}/staff/cms209`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
      });
      if (!cms209Res.ok) throw new Error(`CMS-209: ${await responseErrorText(cms209Res)}`);
      const cms209Json = await cms209Res.json();
      downloadPdfToken(cms209Json.token, `Day1_Packet_${cliaTag}_${today}_1of2_CMS_209.pdf`);

      // Step 2: VeritaComp locked survey bundle (last 12 months).
      const bundleRes = await fetch(`${API_BASE}/api/labs/${activeLabId}/competency/survey-bundle`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ periodMonths: 12 }),
      });
      if (!bundleRes.ok) {
        // 404 with periodMonths means no locked assessments in the
        // window — surface that as an info toast, not an error, because
        // the CMS-209 part still succeeded.
        if (bundleRes.status === 404) {
          toast({
            title: "Day-1 packet partially ready",
            description: "CMS-209 downloaded. No locked competency assessments in the last 12 months. Sign and complete some, then re-run for the bundle.",
          });
          return;
        }
        throw new Error(`Survey bundle: ${await responseErrorText(bundleRes)}`);
      }
      const bundleJson = await bundleRes.json();
      // Survey-bundle returns its own filename and uses the same token
      // store; we just open the zip endpoint with the token.
      const a = document.createElement("a");
      a.href = `${API_BASE}/api/zip/${bundleJson.token}`;
      a.download = `Day1_Packet_${cliaTag}_${today}_2of2_${bundleJson.filename || "Bundle.zip"}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);

      toast({
        title: "Day-1 packet ready",
        description: `2 files downloaded: CMS-209 + ${bundleJson.count} locked competency assessment(s) covering the last 12 months.`,
      });
    } catch (err: any) {
      toast({ title: "Packet failed", description: err.message, variant: "destructive" });
    } finally {
      setGeneratingPacket(false);
    }
  }
}

// ── Lab Setup Dialog ──────────────────────────────────────────────────

function LabSetupDialog({ open, onOpenChange, lab, isStaffAccreditorAllowed }: { open: boolean; onOpenChange: (v: boolean) => void; lab: Lab | null; isStaffAccreditorAllowed: (value: string) => boolean }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const activeLabId = useActiveLabId();
  const [form, setForm] = useState({
    labName: lab?.lab_name || "",
    cliaNumber: lab?.clia_number || "",
    street: lab?.lab_address_street || "",
    city: lab?.lab_address_city || "",
    state: lab?.lab_address_state || "",
    zip: lab?.lab_address_zip || "",
    phone: lab?.lab_phone || "",
    certificateType: lab?.certificate_type || "compliance",
    accreditationBody: lab?.accreditation_body || "CLIA_ONLY",
    accreditationBodyOther: lab?.accreditation_body_other || "",
    includesNys: lab?.includes_nys === 1,
    complexity: lab?.complexity || "high",
  });
  const [suggestions, setSuggestions] = useState<any[]>([]);
  const [saving, setSaving] = useState(false);
  // CMS-209 Part B: the director-set list of CMS specialties this lab performs.
  // "Entire lab" TC/TS assignments expand to this list on the 209.
  const [labSpecialties, setLabSpecialties] = useState<number[]>([]);

  useEffect(() => {
    if (!open) return;
    const url = activeLabId
      ? `${API_BASE}/api/labs/${activeLabId}/staff/lab-specialties`
      : `${API_BASE}/api/staff/lab-specialties`;
    fetch(url, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : { specialties: [] }))
      .then((d) => setLabSpecialties(Array.isArray(d.specialties) ? d.specialties : []))
      .catch(() => setLabSpecialties([]));
  }, [open, activeLabId]);

  function toggleLabSpecialty(n: number) {
    setLabSpecialties((prev) => (prev.includes(n) ? prev.filter((x) => x !== n) : [...prev, n].sort((a, b) => a - b)));
  }

  useEffect(() => {
    if (lab) {
      setForm({
        labName: lab.lab_name, cliaNumber: lab.clia_number,
        street: lab.lab_address_street, city: lab.lab_address_city,
        state: lab.lab_address_state, zip: lab.lab_address_zip,
        phone: lab.lab_phone, certificateType: lab.certificate_type,
        accreditationBody: lab.accreditation_body,
        accreditationBodyOther: lab.accreditation_body_other || "",
        includesNys: lab.includes_nys === 1, complexity: lab.complexity,
      });
    }
  }, [lab]);

  async function loadSuggestions() {
    try {
      const suggestionsUrl = activeLabId
        ? `${API_BASE}/api/labs/${activeLabId}/staff/veritamap-suggestions`
        : `${API_BASE}/api/staff/veritamap-suggestions`;
      const res = await fetch(suggestionsUrl, { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        setSuggestions(data);
        // Pre-select the suggested CMS specialties into the lab list (union, so
        // manual picks are preserved). The director still confirms with Save.
        const suggested = data.flatMap((s: any) => (s.specialties || []).map((sp: any) => Number(sp.number)))
          .filter((n: number) => Number.isInteger(n) && n >= 1 && n <= 17);
        if (suggested.length > 0) setLabSpecialties((prev) => Array.from(new Set([...prev, ...suggested])).sort((a, b) => a - b));
        if (data.length > 0) toast({ title: "VeritaMap® departments found", description: `${data.length} department(s) can be mapped to CMS specialties.` });
        else toast({ title: "No VeritaMap® departments", description: "No maps found. You can still set up specialties manually." });
      }
    } catch {}
  }

  async function handleSave() {
    // 2026-10-14 (Michael): the CLIA number is optional; reports print "Not on file" until it is entered.
    if (!form.labName.trim()) {
      toast({ title: "Error", description: "Lab name is required.", variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      const labUrl = activeLabId
        ? `${API_BASE}/api/labs/${activeLabId}/staff/lab`
        : `${API_BASE}/api/staff/lab`;
      const res = await fetch(labUrl, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      if (!res.ok) throw new Error(await responseErrorText(res));
      // CMS-209 Part B: persist the director-set lab specialty list.
      const specUrl = activeLabId
        ? `${API_BASE}/api/labs/${activeLabId}/staff/lab-specialties`
        : `${API_BASE}/api/staff/lab-specialties`;
      await fetch(specUrl, {
        method: "PUT",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ specialties: labSpecialties }),
      });
      await queryClient.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && (q.queryKey[0] as string).endsWith('/staff/lab') });
      toast({ title: "Lab saved" });
      onOpenChange(false);
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{lab ? "Edit Lab Setup" : "Lab Setup"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <label className="text-sm font-medium">Lab Name *</label>
            <Input value={form.labName} onChange={(e) => setForm({ ...form, labName: e.target.value })} placeholder="e.g., Sample Regional Medical Center" />
          </div>
          <div>
            <label className="text-sm font-medium">CLIA Number (optional)</label>
            <Input value={form.cliaNumber} onChange={(e) => setForm({ ...form, cliaNumber: e.target.value })} placeholder="e.g., 05D2187634" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-sm font-medium">Street</label>
              <Input value={form.street} onChange={(e) => setForm({ ...form, street: e.target.value })} />
            </div>
            <div>
              <label className="text-sm font-medium">City</label>
              <Input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="text-sm font-medium">State</label>
              <Input value={form.state} onChange={(e) => setForm({ ...form, state: e.target.value })} maxLength={2} />
            </div>
            <div>
              <label className="text-sm font-medium">ZIP</label>
              <Input value={form.zip} onChange={(e) => setForm({ ...form, zip: e.target.value })} />
            </div>
            <div>
              <label className="text-sm font-medium">Phone</label>
              <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            </div>
          </div>
          <div>
            <label className="text-sm font-medium">Accreditation Body</label>
            <Select value={form.accreditationBody} onValueChange={(v) => setForm({ ...form, accreditationBody: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {ACCREDITORS
                  .filter(a => isStaffAccreditorAllowed(a.value) || a.value === form.accreditationBody)
                  .map((a) => {
                    const isLegacy = !isStaffAccreditorAllowed(a.value);
                    return (
                      <SelectItem key={a.value} value={a.value}>
                        {a.label}{isLegacy ? " (legacy, lab no longer flagged)" : ""}
                      </SelectItem>
                    );
                  })}
              </SelectContent>
            </Select>
          </div>
          {form.accreditationBody === "OTHER" && (
            <div>
              <label className="text-sm font-medium">Other Accreditation Body</label>
              <Input value={form.accreditationBodyOther} onChange={(e) => setForm({ ...form, accreditationBodyOther: e.target.value })} />
            </div>
          )}
          <div className="flex items-start gap-2">
            {/* With the jurisdiction set to NYS DOH / CLEP the box shows ticked and can't be changed here; the form keeps
                sending the lab's own stored value, so switching the jurisdiction back leaves this box as the lab set it. */}
            <input type="checkbox" className="mt-1" checked={form.includesNys || !!lab?.nys_from_jurisdiction} disabled={!!lab?.nys_from_jurisdiction}
              onChange={(e) => setForm({ ...form, includesNys: e.target.checked })} id="nys" data-testid="lab-nys-checkbox" />
            <div>
              <label htmlFor="nys" className="text-sm">Also operates under New York State requirements</label>
              {lab?.nys_from_jurisdiction && (
                <p className="text-xs text-muted-foreground" data-testid="lab-nys-from-jurisdiction">
                  Set by this lab's Laboratory Jurisdiction (NYS DOH / CLEP) in Account Settings.
                </p>
              )}
            </div>
          </div>
          <div>
            <label className="text-sm font-medium">Testing Complexity</label>
            <Select value={form.complexity} onValueChange={(v) => setForm({ ...form, complexity: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="moderate">Moderate</SelectItem>
                <SelectItem value="high">High</SelectItem>
                <SelectItem value="both">Both</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {/* CMS-209 Part B: director-set list of CMS specialties the lab
              performs. An "entire lab" TC/TS assignment expands to exactly
              these on the 209. */}
          <div data-testid="lab-specialties">
            <label className="text-sm font-medium">Specialties this lab performs (CMS 209)</label>
            <p className="text-xs text-muted-foreground mb-1.5">Used to expand "entire lab" TC/TS assignments to one row per specialty on the CMS 209.</p>
            <div className="flex flex-wrap gap-1">
              {Object.entries(CMS_SPECIALTIES).map(([num, name]) => {
                const n = Number(num);
                const active = labSpecialties.includes(n);
                return (
                  <button key={`lab-spec-${n}`} type="button" onClick={() => toggleLabSpecialty(n)}
                    className={`px-2 py-0.5 rounded text-xs border transition-colors ${active ? "bg-primary/15 text-primary border-primary/30 font-medium" : "bg-card border-border hover:border-primary/40"}`}>
                    {n}. {name}
                  </button>
                );
              })}
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={loadSuggestions} className="w-full">
            Import departments from VeritaMap{"®"}
          </Button>
          {suggestions.length > 0 && (
            <div className="bg-muted/50 rounded-lg p-3 text-sm">
              <p className="font-medium mb-2">Suggested CMS Specialties from VeritaMap®:</p>
              {suggestions.map((s: any) => (
                <div key={s.department} className="flex gap-2 text-xs mb-1">
                  <span className="font-medium">{s.department}:</span>
                  <span className="text-muted-foreground">{s.specialties.map((sp: any) => `${sp.number} (${sp.name})`).join(", ")}</span>
                </div>
              ))}
              <p className="text-xs text-muted-foreground mt-2">These will be suggested when assigning TC/TS specialties to employees.</p>
            </div>
          )}
          <div className="flex gap-2 pt-2">
            <Button onClick={handleSave} disabled={saving} className="flex-1">{saving ? "Saving..." : "Save Lab"}</Button>
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// CMS-209 Part B: preview for an "entire lab" TC/TS assignment. Shows what the
// role expands to on the 209, or warns when the lab specialty list is empty.
function EntireLabNote({ labSpecialties }: { labSpecialties: number[] }) {
  if (labSpecialties.length === 0) {
    return (
      <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800" data-testid="entire-lab-empty">
        <div className="flex items-center gap-1.5 font-semibold"><AlertTriangle size={12} /> Lab specialty list is empty</div>
        <p className="mt-1 leading-snug">Set the specialties this lab performs in Lab Setup. Until then, this entire-lab assignment renders blank on the CMS 209.</p>
      </div>
    );
  }
  return (
    <div className="rounded-md border border-blue-500/30 bg-blue-500/5 px-3 py-2 text-[11px] text-blue-900">
      <p className="leading-snug">On the CMS 209 this expands to one row per specialty the lab performs:</p>
      <p className="mt-1 font-medium">{labSpecialties.map((n) => `${n}. ${CMS_SPECIALTIES[n]}`).join(", ")}</p>
    </div>
  );
}

// ── Add/Edit Employee Dialog ──────────────────────────────────────────

function EmployeeDialog({ open, onOpenChange, employee, lab, fromMember = null }: {
  open: boolean; onOpenChange: (v: boolean) => void; employee: Employee | null; lab: Lab | null;
  // Roster prompt "Add to roster": pre-fill the name and tie the new entry to this login.
  fromMember?: RosterMember | null;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const activeLabId = useActiveLabId();
  const isEdit = !!employee;

  const [form, setForm] = useState({
    lastName: "", firstName: "", middleInitial: "", title: "", titleCode: "",
    hireDate: "", qualificationsText: "",
    qualificationsVerifiedAt: "", qualificationsVerifiedBy: "",
    highestComplexity: "H",
    performsTesting: true,
    // 2026-06-08 Staff Portal access toggles. Default off; lab director
    // turns these on per-employee for staff who actually adjust inventory
    // or need to view the audit trail. Policy and competency signing are
    // universal and have no toggle.
    canAdjustInventory: false,
    canViewAudit: false,
  });
  const [roles, setRoles] = useState<{ role: string; specialtyNumber: number | null; allSpecialties?: boolean }[]>([]);
  const [saving, setSaving] = useState(false);
  // Custom credential being typed (one not in the picker, e.g. a state license).
  const [customCred, setCustomCred] = useState("");
  // CMS-209 Part B: the lab's director-set specialty list, so the "Entire lab"
  // TC/TS option can show what it expands to (and warn when the list is empty).
  const [labSpecialties, setLabSpecialties] = useState<number[]>([]);

  // 2026-06-09 Auth unification: Staff Portal invite state. Only used
  // in edit mode; new employees are saved first, then can be invited
  // on the next dialog open.
  const [inviteEmail, setInviteEmail] = useState<string>("");
  const [inviting, setInviting] = useState(false);
  async function sendStaffPortalInvite() {
    if (!employee || !activeLabId) return;
    const e = inviteEmail.trim();
    if (!e || !e.includes("@")) {
      toast({ title: "Email required", description: "Enter the tech's personal email to send the invite.", variant: "destructive" });
      return;
    }
    setInviting(true);
    try {
      const r = await fetch(`${API_BASE}/api/labs/${activeLabId}/staff-portal-invites`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ staff_employee_id: employee.id, email: e }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
      toast({
        title: data.emailSent ? "Invite sent" : "Invite created",
        description: data.emailSent
          ? `Sent to ${e}. They have 30 days to set up their account.`
          : `Email delivery failed; share this link manually: ${data.inviteUrl}`,
      });
      setInviteEmail("");
    } catch (err: any) {
      toast({ title: "Invite failed", description: err.message, variant: "destructive" });
    } finally {
      setInviting(false);
    }
  }

  useEffect(() => {
    if (employee) {
      setForm({
        lastName: employee.last_name, firstName: employee.first_name,
        middleInitial: employee.middle_initial || "", title: employee.title || "",
        titleCode: employee.title_code || "",
        hireDate: employee.hire_date || "", qualificationsText: employee.qualifications_text || "",
        qualificationsVerifiedAt: employee.qualifications_verified_at || "",
        qualificationsVerifiedBy: employee.qualifications_verified_by || "",
        highestComplexity: employee.highest_complexity, performsTesting: employee.performs_testing === 1,
        canAdjustInventory: employee.can_adjust_inventory === 1,
        canViewAudit: employee.can_view_audit === 1,
      });
      setRoles(employee.roles.map((r) => ({ role: r.role, specialtyNumber: r.specialty_number, allSpecialties: !!r.all_specialties })));
      setCustomCred("");
    } else {
      setForm({ lastName: fromMember?.lastName ?? "", firstName: fromMember?.firstName ?? "", middleInitial: "", title: "", titleCode: "", hireDate: "", qualificationsText: "", qualificationsVerifiedAt: "", qualificationsVerifiedBy: "", highestComplexity: "H", performsTesting: true, canAdjustInventory: false, canViewAudit: false });
      setRoles([]);
      setCustomCred("");
    }
  }, [employee, open, fromMember]);

  // CMS-209 Part B: load the lab's specialty list so the "Entire lab" TC/TS
  // option can preview what it expands to on the 209.
  useEffect(() => {
    if (!open) return;
    const url = activeLabId
      ? `${API_BASE}/api/labs/${activeLabId}/staff/lab-specialties`
      : `${API_BASE}/api/staff/lab-specialties`;
    fetch(url, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : { specialties: [] }))
      .then((d) => setLabSpecialties(Array.isArray(d.specialties) ? d.specialties : []))
      .catch(() => setLabSpecialties([]));
  }, [open, activeLabId]);

  const complexity = lab?.complexity || "high";
  // All six CLIA roles are always assignable. Gating this picker by a single
  // lab-complexity value hid roles the director legitimately needs: most labs
  // hold a high-complexity certificate but also run moderate testing, so they
  // need TC (moderate) alongside TS and GS (high) at the same time. The
  // director assigns what applies; the per-role Minimum CLIA Qualifications box
  // below already explains which complexity each role belongs to. Order matches
  // PD_ROLE_ORDER.
  const availableRoles = ["LD", "CC", "TC", "TS", "GS", "TP"];

  function toggleRole(role: string) {
    const existing = roles.filter((r) => r.role === role);
    if (existing.length > 0) {
      setRoles(roles.filter((r) => r.role !== role));
    } else {
      if (role === "TC" || role === "TS") {
        setRoles([...roles, { role, specialtyNumber: null }]);
      } else {
        setRoles([...roles, { role, specialtyNumber: null }]);
      }
    }
  }

  function addSpecialty(role: string, specNum: number) {
    if (roles.some((r) => r.role === role && r.specialtyNumber === specNum)) return;
    setRoles([...roles, { role, specialtyNumber: specNum }]);
  }

  function removeSpecialty(role: string, specNum: number) {
    setRoles(roles.filter((r) => !(r.role === role && r.specialtyNumber === specNum)));
  }

  // CMS-209 Part B: scope a TC/TS to the entire lab, or back to specific
  // specialties. "Entire lab" collapses to a single flagged row that the server
  // expands to the lab's specialty list at 209 generation. Switching back to
  // "specific" drops that flag row, leaving the specialty grid empty to fill in.
  function setEntireLab(role: string, on: boolean) {
    const others = roles.filter((r) => r.role !== role);
    if (on) {
      setRoles([...others, { role, specialtyNumber: null, allSpecialties: true }]);
    } else {
      setRoles(others);
    }
  }

  async function handleSave() {
    if (!form.lastName.trim() || !form.firstName.trim()) {
      toast({ title: "Error", description: "Name is required.", variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      const baseUrl = activeLabId
        ? `${API_BASE}/api/labs/${activeLabId}/staff/employees`
        : `${API_BASE}/api/staff/employees`;
      const url = isEdit ? `${baseUrl}/${employee!.id}` : baseUrl;
      const method = isEdit ? "PUT" : "POST";
      const res = await fetch(url, {
        method,
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, ...pendingCredFields(), roles, ...(!isEdit && fromMember && activeLabId ? { loginUserId: fromMember.userId } : {}) }),
      });
      if (!res.ok) throw new Error(await responseErrorText(res));
      const saved = await res.json().catch(() => ({}));
      await queryClient.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && (q.queryKey[0] as string).endsWith('/staff/employees') });
      if (activeLabId) await queryClient.invalidateQueries({ queryKey: [rosterPromptKey(activeLabId)] });
      if (activeLabId) await queryClient.invalidateQueries({ queryKey: [`/api/labs/${activeLabId}/staff-roster-status`] });
      // A new person with an address gets their staff login invite now, on their own row (2026-11-04, Q: "should also be adding them as a staff member").
      const newEmail = inviteEmail.trim();
      if (!isEdit && !fromMember && activeLabId && newEmail && saved?.id) {
        const inv = await fetch(`${API_BASE}/api/labs/${activeLabId}/staff-portal-invites`, {
          method: "POST", headers: { ...authHeaders(), "Content-Type": "application/json" },
          body: JSON.stringify({ staff_employee_id: saved.id, email: newEmail }),
        });
        const j = await inv.json().catch(() => ({}));
        setInviteEmail("");
        if (!inv.ok) toast({ title: "Employee added, invite not sent", description: j.error || `HTTP ${inv.status}`, variant: "destructive" });
        else toast({ title: "Employee added and invited", description: j.emailSent === false ? `Email delivery failed; share this link manually: ${j.inviteUrl}` : `Sent to ${newEmail}.` });
      } else {
        toast({ title: isEdit ? "Employee updated" : "Employee added" });
      }
      onOpenChange(false);
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  const hasLD = roles.some((r) => r.role === "LD");
  const tcSpecs = roles.filter((r) => r.role === "TC").map((r) => r.specialtyNumber).filter(Boolean) as number[];
  const tsSpecs = roles.filter((r) => r.role === "TS").map((r) => r.specialtyNumber).filter(Boolean) as number[];
  const hasTC = roles.some((r) => r.role === "TC");
  const hasTS = roles.some((r) => r.role === "TS");
  // CMS-209 Part B: is this TC/TS scoped to the entire lab?
  const tcAllLab = roles.some((r) => r.role === "TC" && r.allSpecialties);
  const tsAllLab = roles.some((r) => r.role === "TS" && r.allSpecialties);

  // Wave G PR G6 (2026-06-06). Inline CLIA role qualification reminders,
  // surfaced only when a role is selected so the dialog stays compact.
  // 2026-10-21: the text lives in shared/cliaRoleQualifications.ts (checked
  // against eCFR, pinned by scripts/verify-clia-role-qualifications.mjs), and
  // TS shows one line per specialty picked (42 CFR 493.1449(c)-(i)).
  const tsQualSpecs = tsAllLab
    ? (labSpecialties.length > 0 ? labSpecialties : Object.keys(CMS_SPECIALTIES).map(Number))
    : tsSpecs;
  const tsQualLines = tsQualificationsFor(tsQualSpecs);

  // 2026-10-21 (Angie Cedeno): several credentials per person, plus custom
  // entries. title/title_code stay the stored source of truth; the chips are
  // parsed from them and every change rebuilds both (shared/staffTitles.ts).
  const cred = parseCredentialFields(form.title, form.titleCode);
  const credBuiltTitle = buildCredentialFields(cred.codes, cred.customs).title;
  function setCred(codes: string[], customs: string[]) {
    const next = buildCredentialFields(codes, customs);
    setForm({ ...form, title: next.title, titleCode: next.titleCode });
  }
  function addCustomCred() {
    const v = customCred.trim();
    if (!v) return;
    setCred(cred.codes, [...cred.customs, v]);
    setCustomCred("");
  }
  // A custom credential typed but not yet added still counts on Save.
  function pendingCredFields(): { title?: string; titleCode?: string } {
    const v = customCred.trim();
    return v ? buildCredentialFields(cred.codes, [...cred.customs, v]) : {};
  }

  const complexityForQual: "high" | "moderate" = complexity === "moderate" ? "moderate" : "high";
  const activeRolesForReminder = Array.from(new Set(roles.map(r => r.role)));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Edit Employee" : "Add Employee"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          {!isEdit && fromMember && (
            <div className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-xs" data-testid="employee-from-member">
              Adding <span className="font-medium">{fromMember.email}</span> to the roster. This entry will be linked to their login. Confirm the name, title, roles and whether they perform testing.
            </div>
          )}
          <div className="grid grid-cols-5 gap-3">
            <div className="col-span-2">
              <label className="text-sm font-medium">Last Name *</label>
              <Input value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} />
            </div>
            <div className="col-span-2">
              <label className="text-sm font-medium">First Name *</label>
              <Input value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} />
            </div>
            <div>
              <label className="text-sm font-medium">MI</label>
              <Input value={form.middleInitial} onChange={(e) => setForm({ ...form, middleInitial: e.target.value })} maxLength={1} />
            </div>
          </div>
          <div data-testid="employee-credentials">
            <label className="text-sm font-medium">Credentials/Title</label>
            {/* 2026-10-21: any number of credentials. Picked ones show as chips in
                a fixed order (degree, ASCP, ASCPi, AMT), then custom entries. The
                stored title is the chips joined with ", ", so every place that
                renders the title is unchanged. */}
            <div className="flex flex-wrap gap-1.5 mt-1 mb-2 min-h-[26px]" data-testid="credential-chips">
              {cred.codes.length + cred.customs.length === 0 && (
                <span className="text-xs text-muted-foreground self-center">None added</span>
              )}
              {cred.codes.map((code) => (
                <span key={code} className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs font-medium" data-testid="credential-chip">
                  {getStaffTitleLabel(code)}
                  <button type="button" aria-label={`Remove ${getStaffTitleLabel(code)}`} className="text-muted-foreground hover:text-foreground leading-none"
                    onClick={() => setCred(cred.codes.filter((c) => c !== code), cred.customs)}>×</button>
                </span>
              ))}
              {cred.customs.map((c, i) => (
                <span key={`custom-${i}`} className="inline-flex items-center gap-1 rounded-full border border-dashed border-primary/40 px-2 py-0.5 text-xs font-medium" data-testid="credential-chip">
                  {c}
                  <button type="button" aria-label={`Remove ${c}`} className="text-muted-foreground hover:text-foreground leading-none"
                    onClick={() => setCred(cred.codes, cred.customs.filter((_, j) => j !== i))}>×</button>
                </span>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Select value="" onValueChange={(v) => setCred([...cred.codes, v], cred.customs)}>
                <SelectTrigger data-testid="credential-add"><SelectValue placeholder="Add a credential…" /></SelectTrigger>
                <SelectContent>
                  {Object.entries(getCredentialPickerGroups()).map(([group, opts]) => {
                    const left = opts.filter((o) => !cred.codes.includes(o.code));
                    if (left.length === 0) return null;
                    return (
                      <SelectGroup key={group}>
                        <SelectLabel>{group}</SelectLabel>
                        {left.map((o) => (
                          <SelectItem key={o.code} value={o.code}>{o.label}</SelectItem>
                        ))}
                      </SelectGroup>
                    );
                  })}
                </SelectContent>
              </Select>
              <div className="flex gap-1">
                <Input
                  value={customCred}
                  onChange={(e) => setCustomCred(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCustomCred(); } }}
                  placeholder="Other, as written…"
                  data-testid="credential-custom-input"
                />
                <Button type="button" variant="outline" size="sm" className="h-9" onClick={addCustomCred} disabled={!customCred.trim()} data-testid="credential-custom-add">
                  Add
                </Button>
              </div>
            </div>
            {form.title && form.title !== credBuiltTitle && (
              <p className="text-xs text-muted-foreground mt-1" data-testid="credential-legacy-title">
                Shown on the roster as "{form.title}" until the credentials are changed.
              </p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-sm font-medium">Hire Date</label>
              <Input type="date" min={DATE_MIN} max={dateMax()} value={form.hireDate} onChange={(e) => setForm({ ...form, hireDate: e.target.value })} />
            </div>
          </div>
          <div>
            <label className="text-sm font-medium">Qualifications</label>
            <Textarea value={form.qualificationsText} onChange={(e) => setForm({ ...form, qualificationsText: e.target.value })} placeholder="Degree, certification, years of experience..." rows={2} />
          </div>
          {/* Wave H PR H2 (2026-06-06): structured qualifications-verification
              metadata. Surveyors ask "who verified this employee's qualifications
              and when". Two fields satisfy that question at a glance.
              License documents (URL + expiration) still belong in the
              Documents card via the PR #558 linker. */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-sm font-medium">Qualifications verified by</label>
              <Input
                value={form.qualificationsVerifiedBy}
                onChange={(e) => setForm({ ...form, qualificationsVerifiedBy: e.target.value })}
                placeholder="LD initials, e.g., MV"
                maxLength={10}
              />
            </div>
            <div>
              <label className="text-sm font-medium">Verification date</label>
              <Input
                type="date"
                min={DATE_MIN}
                max={dateMax()}
                value={form.qualificationsVerifiedAt}
                onChange={(e) => setForm({ ...form, qualificationsVerifiedAt: e.target.value })}
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-sm font-medium">Highest Complexity</label>
              <Select value={form.highestComplexity} onValueChange={(v) => setForm({ ...form, highestComplexity: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="M">Moderate (M)</SelectItem>
                  <SelectItem value="H">High (H)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-end pb-2">
              <div className="flex items-center gap-2">
                <input type="checkbox" checked={form.performsTesting} onChange={(e) => setForm({ ...form, performsTesting: e.target.checked })} id="performs-testing" />
                <label htmlFor="performs-testing" className="text-sm">Performs patient testing</label>
              </div>
            </div>
          </div>

          {/* 2026-06-08 Staff Portal access toggles.
              Defaults: every VeritaStaff employee signs policies +
              competencies through the Staff Portal (no toggle needed,
              universal). The two toggles below are the explicit-grant
              gates: inventory adjustments and audit-trail viewing.
              Default off; lab director enables per-employee. */}
          <div className="border border-border rounded-lg p-3 bg-muted/30 space-y-2">
            <div className="text-xs uppercase tracking-wider text-muted-foreground font-semibold">
              Staff login access
            </div>
            <p className="text-xs text-muted-foreground">
              Policies and competency sign-offs are always available to every employee. Toggle the operational surfaces below per employee.
            </p>
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={form.canAdjustInventory}
                onChange={(e) => setForm({ ...form, canAdjustInventory: e.target.checked })}
                id="can-adjust-inventory"
                data-testid="staff-toggle-inventory"
              />
              <label htmlFor="can-adjust-inventory" className="text-sm">
                Can adjust inventory (decrement, increment, set qty)
              </label>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={form.canViewAudit}
                onChange={(e) => setForm({ ...form, canViewAudit: e.target.checked })}
                id="can-view-audit"
                data-testid="staff-toggle-audit"
              />
              <label htmlFor="can-view-audit" className="text-sm">
                Can view audit trail (who signed what status grids)
              </label>
            </div>
          </div>

          {/* Role Assignment */}
          <div>
            <label className="text-sm font-medium mb-2 block">CLIA Role Assignments</label>
            {hasLD && (
              <p className="text-xs text-amber-600 bg-amber-500/10 border border-amber-500/20 rounded px-2 py-1 mb-2">
                The Laboratory Director does not need to be listed as CC, TC, TS, or GS. Those are delegated positions.
              </p>
            )}
            <div className="flex flex-wrap gap-2 mb-3">
              {availableRoles.map((r) => {
                const active = roles.some((ro) => ro.role === r);
                return (
                  <button key={r} onClick={() => toggleRole(r)}
                    className={`px-3 py-1.5 rounded-md text-xs font-mono font-bold border transition-colors ${active ? "bg-primary text-primary-foreground border-primary" : "bg-card border-border hover:border-primary/50"}`}>
                    {r}
                  </button>
                );
              })}
            </div>

            {/* Wave G PR G6 (2026-06-06): inline CLIA qualification reminders.
                Surfaces minimum personnel requirements per selected role at
                the lab's complexity, paraphrased from 42 CFR §493 Subpart M.
                The dialog stays compact when no role is selected. */}
            {activeRolesForReminder.length > 0 && (
              <div className="mb-3 rounded-md border border-blue-500/30 bg-blue-500/5 px-3 py-2">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-blue-800 dark:text-blue-300 mb-1.5">
                  Minimum CLIA qualifications ({complexityForQual} complexity)
                </div>
                <ul className="space-y-1 text-[11px] text-blue-900 dark:text-blue-100" data-testid="clia-qual-reminder">
                  {activeRolesForReminder.map(role => {
                    const entry = CLIA_ROLE_QUALIFICATIONS[role];
                    if (!entry) return null;
                    return (
                      <li key={role}>
                        <div className="flex gap-1.5">
                          <span className="font-mono font-bold shrink-0">{role}:</span>
                          <span className="leading-snug">{entry[complexityForQual]}</span>
                        </div>
                        {role === "TS" && complexityForQual === "high" && (
                          tsQualLines.length > 0 ? (
                            <ul className="mt-1 ml-6 space-y-1 list-disc" data-testid="ts-specialty-quals">
                              {tsQualLines.map((q) => (
                                <li key={q.label} className="leading-snug"><span className="font-semibold">{q.label}:</span> {q.text}</li>
                              ))}
                            </ul>
                          ) : (
                            <div className="mt-1 ml-6 italic leading-snug">Pick the TS specialties below to see the requirement for each.</div>
                          )
                        )}
                      </li>
                    );
                  })}
                </ul>
                <p className="mt-1.5 text-[10px] leading-snug text-blue-900/80 dark:text-blue-200/80">{QUALIFICATION_FOOTNOTE}</p>
              </div>
            )}

            {/* TC Specialties */}
            {hasTC && (
              <div className="mb-3">
                <label className="text-xs font-medium text-muted-foreground mb-1 block">TC Specialties (moderate complexity)</label>
                <div className="inline-flex rounded-md border border-border overflow-hidden mb-2" data-testid="tc-scope-toggle">
                  <button type="button" onClick={() => setEntireLab("TC", false)}
                    className={`px-2.5 py-1 text-xs ${!tcAllLab ? "bg-blue-500/20 text-blue-700 font-semibold" : "bg-card text-muted-foreground"}`}>
                    Specific specialties
                  </button>
                  <button type="button" onClick={() => setEntireLab("TC", true)} data-testid="tc-entire-lab"
                    className={`px-2.5 py-1 text-xs border-l border-border ${tcAllLab ? "bg-blue-500/20 text-blue-700 font-semibold" : "bg-card text-muted-foreground"}`}>
                    Entire lab
                  </button>
                </div>
                {tcAllLab ? (
                  <EntireLabNote labSpecialties={labSpecialties} />
                ) : (
                  <div className="flex flex-wrap gap-1">
                    {Object.entries(CMS_SPECIALTIES).map(([num, name]) => {
                      const n = Number(num);
                      const active = tcSpecs.includes(n);
                      return (
                        <button key={`tc-${n}`} onClick={() => active ? removeSpecialty("TC", n) : addSpecialty("TC", n)}
                          className={`px-2 py-0.5 rounded text-xs border transition-colors ${active ? "bg-blue-500/20 text-blue-700 border-blue-500/30" : "bg-card border-border hover:border-blue-500/30"}`}>
                          {n}. {name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* TS Specialties */}
            {hasTS && (
              <div className="mb-3">
                <label className="text-xs font-medium text-muted-foreground mb-1 block">TS Specialties (high complexity)</label>
                <div className="inline-flex rounded-md border border-border overflow-hidden mb-2" data-testid="ts-scope-toggle">
                  <button type="button" onClick={() => setEntireLab("TS", false)}
                    className={`px-2.5 py-1 text-xs ${!tsAllLab ? "bg-emerald-500/20 text-emerald-700 font-semibold" : "bg-card text-muted-foreground"}`}>
                    Specific specialties
                  </button>
                  <button type="button" onClick={() => setEntireLab("TS", true)} data-testid="ts-entire-lab"
                    className={`px-2.5 py-1 text-xs border-l border-border ${tsAllLab ? "bg-emerald-500/20 text-emerald-700 font-semibold" : "bg-card text-muted-foreground"}`}>
                    Entire lab
                  </button>
                </div>
                {tsAllLab ? (
                  <EntireLabNote labSpecialties={labSpecialties} />
                ) : (
                  <div className="flex flex-wrap gap-1">
                    {Object.entries(CMS_SPECIALTIES).map(([num, name]) => {
                      const n = Number(num);
                      const active = tsSpecs.includes(n);
                      return (
                        <button key={`ts-${n}`} onClick={() => active ? removeSpecialty("TS", n) : addSpecialty("TS", n)}
                          className={`px-2 py-0.5 rounded text-xs border transition-colors ${active ? "bg-emerald-500/20 text-emerald-700 border-emerald-500/30" : "bg-card border-border hover:border-emerald-500/30"}`}>
                          {n}. {name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <p className="text-xs text-muted-foreground">Use a separate line on the CMS 209 for each specialty. VeritaStaff{"™"} handles this automatically.</p>
          </div>

          {/* 2026-06-09 Auth unification: Staff Portal invite affordance.
              Only on edit (need a saved employee id to link). Sends a
              real account-setup invite to the tech's personal email so
              they log in with their own email + password, not a shared
              PIN. */}
          {isEdit && employee && (
            <div className="border border-border rounded-md p-3 space-y-2 bg-muted/20">
              <div className="text-xs font-semibold">Staff login</div>
              <p className="text-[11px] text-muted-foreground">
                Send {employee.first_name} {employee.last_name} an invite to set up their own VeritaAssure staff login.
                They log in with their personal email and password (not a shared PIN), take quizzes, sign policies,
                and view their records on their phone.
              </p>
              <div className="flex gap-2">
                <input
                  type="email"
                  placeholder="tech@example.com"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  className="flex-1 border border-border rounded-md p-1.5 text-xs bg-background"
                  data-testid="staff-portal-invite-email"
                />
                <Button
                  size="sm"
                  onClick={sendStaffPortalInvite}
                  disabled={inviting || !inviteEmail.trim()}
                  data-testid="staff-portal-invite-send"
                >
                  {inviting ? "Sending..." : "Send Invite"}
                </Button>
              </div>
            </div>
          )}

          {!isEdit && !fromMember && activeLabId && (
            <div className="border border-border rounded-md p-3 space-y-2 bg-muted/20">
              <div className="text-xs font-semibold">Staff login (optional)</div>
              <p className="text-[11px] text-muted-foreground">Add their email to send a staff login invite when you save. You can also do this later from Lab Members.</p>
              <input
                type="email" placeholder="tech@example.com" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)}
                className="w-full border border-border rounded-md p-1.5 text-xs bg-background" data-testid="new-employee-invite-email"
              />
            </div>
          )}

          <div className="flex gap-2 pt-2">
            <Button onClick={handleSave} disabled={saving} className="flex-1">{saving ? "Saving..." : isEdit ? "Update Employee" : "Add Employee"}</Button>
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Competency Schedule Dialog ──────────────────────────────────────

function CompetencyDialog({ open, onOpenChange, employee, lab }: {
  open: boolean; onOpenChange: (v: boolean) => void; employee: Employee; lab: Lab;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const activeLabId = useActiveLabId();
  const s = employee.competencySchedule;
  const waived = isWaivedTester(employee.highest_complexity);

  const [form, setForm] = useState({
    recordedAs: s?.recorded_as || "",
    trainingCompletedAt: s?.training_completed_at || "",
    trainingDocumentedBy: s?.training_documented_by || "",
    trainingRecordUrl: s?.training_record_url || "",
    initialCompletedAt: s?.initial_completed_at || "",
    initialSignedBy: s?.initial_signed_by || "",
    sixMonthCompletedAt: s?.six_month_completed_at || "",
    sixMonthSignedBy: s?.six_month_signed_by || "",
    firstAnnualCompletedAt: s?.first_annual_completed_at || "",
    firstAnnualSignedBy: s?.first_annual_signed_by || "",
    lastAnnualCompletedAt: s?.last_annual_completed_at || "",
    lastAnnualSignedBy: s?.last_annual_signed_by || "",
    notes: s?.notes || "",
  });
  const [saving, setSaving] = useState(false);
  const existing = form.recordedAs === "existing";
  const newHire = form.recordedAs === "new_hire";

  // The same checks the server makes, so the person sees the reason before saving.
  function problem(): string | null {
    for (const [label, v] of [
      ["Orientation/training completed", form.trainingCompletedAt],
      ["Initial completed", form.initialCompletedAt],
      ["6-Month completed", form.sixMonthCompletedAt],
      ["1st Annual completed", form.firstAnnualCompletedAt],
      ["Annual completed", form.lastAnnualCompletedAt],
    ] as [string, string][]) {
      if (!isPlausibleYmd(v)) return `${label} has an invalid year. Enter a date between 1950 and next year.`;
    }
    if (form.trainingRecordUrl.trim() && !isWebLink(form.trainingRecordUrl)) return "Training record link must be a web address starting with http:// or https://.";
    if (form.initialCompletedAt && form.trainingCompletedAt && form.initialCompletedAt < form.trainingCompletedAt) {
      return `The initial competency (${form.initialCompletedAt}) is dated before orientation/training was completed (${form.trainingCompletedAt}). Training comes first; check both dates.`;
    }
    if (form.initialCompletedAt && newHire && !form.trainingCompletedAt) {
      return "Enter the date orientation/training was completed. For a new hire it is documented before the initial competency.";
    }
    return null;
  }

  async function handleSave() {
    const p = problem();
    if (p) { toast({ title: "Check the record", description: p, variant: "destructive" }); return; }
    setSaving(true);
    try {
      const competencyUrl = activeLabId
        ? `${API_BASE}/api/labs/${activeLabId}/staff/competency/${employee.id}`
        : `${API_BASE}/api/staff/competency/${employee.id}`;
      const res = await fetch(competencyUrl, {
        method: "PUT",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      if (!res.ok) {
        const t = await res.text();
        let msg = t; try { msg = JSON.parse(t).error || t; } catch {}
        throw new Error(msg);
      }
      await queryClient.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && ((q.queryKey[0] as string).endsWith('/staff/employees') || (q.queryKey[0] as string).includes('/staff/employees/') || (q.queryKey[0] as string).includes('/competency/')) });
      toast({ title: "Competency record saved" });
      onOpenChange(false);
    } catch (err: any) {
      toast({ title: "Not saved", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  // Called as a function, not rendered as <MilestoneRow />: a component declared inside
  // this one is a new type on every render, so React remounted the inputs on each
  // keystroke and typing in "Signed by" lost focus after one character.
  const milestoneRow = (label: string, testid: string, dueDate: string | null | undefined, completedKey: keyof typeof form, signedByKey: keyof typeof form) => {
    const completedValue = form[completedKey];
    const isOverdue = !!dueDate && !completedValue && new Date(dueDate) < new Date();
    return (
      <div className="grid grid-cols-3 gap-2 items-center" data-testid={`comp-row-${testid}`}>
        <div>
          <label className="text-xs font-medium flex items-center gap-1 flex-wrap">
            {label}
            {dueDate && <span className="text-xs text-muted-foreground">(Due: {dueDate})</span>}
            {isOverdue && <AlertTriangle size={12} className="text-red-500" />}
            {completedValue && <CheckCircle2 size={12} className="text-emerald-500" />}
          </label>
        </div>
        <div>
          <Input type="date" min={DATE_MIN} max={dateMax()} value={completedValue} onChange={(e) => setForm((f) => ({ ...f, [completedKey]: e.target.value }))} className="text-xs" data-testid={`comp-${testid}-date`} aria-label={`${label} completed`} />
        </div>
        <div>
          <Input value={form[signedByKey]} onChange={(e) => setForm((f) => ({ ...f, [signedByKey]: e.target.value }))} placeholder="Evaluator" className="text-xs" data-testid={`comp-${testid}-by`} aria-label={`${label} evaluator`} />
        </div>
      </div>
    );
  };

  const clearance = form.initialCompletedAt && form.trainingCompletedAt && form.initialCompletedAt < form.trainingCompletedAt
    ? { ok: false, text: "The initial competency is dated before orientation/training. Check both dates before saving." }
    : form.initialCompletedAt && newHire && !form.trainingCompletedAt
    ? { ok: false, text: "Enter when orientation/training was completed. For a new hire it comes before the initial competency." }
    : form.initialCompletedAt
    ? { ok: true, text: `Cleared for patient testing on ${form.initialCompletedAt} (initial competency).` }
    : existing
    ? { ok: true, text: "Existing staff: already testing before these records. Enter the most recent competency on file; the schedule runs from it." }
    : { ok: false, text: "Not cleared for patient testing until the initial competency is recorded." };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto" data-testid="competency-dialog">
        <DialogHeader>
          <DialogTitle>Competency Record: {employee.first_name} {employee.last_name}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="bg-muted/50 rounded-lg p-3 text-xs space-y-0.5">
            <p><strong>Accreditor:</strong> {lab.accreditation_body}{labIsNys(lab) ? " + NYS" : ""} &middot; <strong>Hire Date:</strong> {employee.hire_date || "Not set"}</p>
            <p className="text-muted-foreground">
              {waived
                ? "Waived testing: initial competency before patient testing, then annually."
                : "Initial competency before patient testing. 6-month due 6 months after the initial, 1st annual 12 months after the initial, then annually."}
            </p>
          </div>

          <div>
            <div className="text-sm font-medium mb-1.5">Recorded as</div>
            <div className="grid sm:grid-cols-2 gap-2" role="radiogroup" aria-label="Recorded as">
              {([
                ["new_hire", "New hire", "Orientation/training, then the initial competency before patient testing."],
                ["existing", "Existing staff", "Already testing before these records. Enter the most recent competency."],
              ] as const).map(([v, t, d]) => (
                <label key={v} className={`flex items-start gap-2 rounded-md border p-2 cursor-pointer text-xs ${form.recordedAs === v ? "border-primary bg-primary/5" : "border-border"}`}>
                  <input type="radio" name="recordedAs" value={v} checked={form.recordedAs === v} onChange={() => setForm((f) => ({ ...f, recordedAs: v }))} className="mt-0.5" data-testid={`comp-recorded-as-${v}`} />
                  <span><span className="font-medium block">{t}</span><span className="text-muted-foreground">{d}</span></span>
                </label>
              ))}
            </div>
          </div>

          <div className="rounded-md border p-3 space-y-2">
            <div className="text-sm font-medium">Orientation / training {existing && <span className="text-xs font-normal text-muted-foreground">(if on file)</span>}</div>
            <p className="text-xs text-muted-foreground">Completed and documented before the initial competency.</p>
            <div className="grid sm:grid-cols-2 gap-2">
              <div>
                <label className="text-xs font-medium">Completed</label>
                <Input type="date" min={DATE_MIN} max={dateMax()} value={form.trainingCompletedAt} onChange={(e) => setForm((f) => ({ ...f, trainingCompletedAt: e.target.value }))} className="text-xs" data-testid="comp-training-date" />
              </div>
              <div>
                <label className="text-xs font-medium">Documented by</label>
                <Input value={form.trainingDocumentedBy} onChange={(e) => setForm((f) => ({ ...f, trainingDocumentedBy: e.target.value }))} placeholder="Trainer or supervisor" className="text-xs" data-testid="comp-training-by" />
              </div>
            </div>
            <div>
              <label className="text-xs font-medium">Training record (link)</label>
              <Input value={form.trainingRecordUrl} onChange={(e) => setForm((f) => ({ ...f, trainingRecordUrl: e.target.value }))} placeholder="https://... (SharePoint, Drive or your document system)" className="text-xs" data-testid="comp-training-url" />
            </div>
          </div>

          <div className="space-y-2">
            <div className="grid grid-cols-3 gap-2 text-xs font-medium text-muted-foreground border-b pb-1">
              <div>Competency</div><div>Completed</div><div>Evaluator</div>
            </div>
            {milestoneRow(existing ? "Initial (if on file)" : "Initial", "initial", null, "initialCompletedAt", "initialSignedBy")}
            {!waived && milestoneRow("6-Month", "six-month", s?.six_month_due_at, "sixMonthCompletedAt", "sixMonthSignedBy")}
            {!waived && milestoneRow("1st Annual", "first-annual", s?.first_annual_due_at, "firstAnnualCompletedAt", "firstAnnualSignedBy")}
            {milestoneRow(existing ? "Most recent annual" : "Annual", "annual", s?.annual_due_at, "lastAnnualCompletedAt", "lastAnnualSignedBy")}
            <p className="text-[11px] text-muted-foreground">Due dates update when you save.</p>
          </div>

          <div data-testid="comp-clearance" className={`rounded-md px-3 py-2 text-xs ${clearance.ok ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-amber-500/10 text-amber-700 dark:text-amber-400"}`}>
            {clearance.text}
          </div>

          {labIsNys(lab) && s?.nys_six_month_due_at && (
            <div className="text-xs text-muted-foreground bg-muted/50 rounded px-2 py-1">
              NYS 6-month due: {s.nys_six_month_due_at}
            </div>
          )}

          <div>
            <label className="text-sm font-medium">Notes</label>
            <Textarea value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} rows={2} />
          </div>

          <div className="flex gap-2 pt-1">
            <Button onClick={handleSave} disabled={saving} className="flex-1" data-testid="comp-save">{saving ? "Saving..." : "Save"}</Button>
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Employee Detail View ──────────────────────────────────────────

function EmployeeDetailView({ employee, lab, onBack, onEdit, onCompetency }: {
  employee: Employee; lab: Lab; onBack: () => void; onEdit: () => void; onCompetency: () => void;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const activeLabId = useActiveLabId();
  const readOnly = useIsReadOnly('veritastaff');
  const [showCompetency, setShowCompetency] = useState(false);

  const roleNames = Array.from(new Set(employee.roles.map((r) => r.role)));
  const tcSpecs = employee.roles.filter((r) => r.role === "TC" && r.specialty_number);
  const tsSpecs = employee.roles.filter((r) => r.role === "TS" && r.specialty_number);
  // CMS-209 Part B: TC/TS scoped to the entire lab (expands to the lab list on the 209).
  const tcAllLab = employee.roles.some((r) => r.role === "TC" && r.all_specialties);
  const tsAllLab = employee.roles.some((r) => r.role === "TS" && r.all_specialties);
  const compStatus = getCompetencyStatus(employee);
  // Wave H PR H1: termination state for the dialog. The Remove button
  // opens the dialog instead of immediately calling DELETE so the lab
  // director can capture date + reason for the surveyor record.
  const [terminateOpen, setTerminateOpen] = useState(false);
  const [terminatedAt, setTerminatedAt] = useState(() => labTodayIso());
  const [terminationReason, setTerminationReason] = useState("");
  const [terminating, setTerminating] = useState(false);

  async function handleDelete() {
    setTerminating(true);
    try {
      const deleteUrl = activeLabId
        ? `${API_BASE}/api/labs/${activeLabId}/staff/employees/${employee.id}`
        : `${API_BASE}/api/staff/employees/${employee.id}`;
      const res = await fetch(deleteUrl, {
        method: "DELETE",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ terminatedAt, terminationReason }),
      });
      if (!res.ok) throw new Error(await responseErrorText(res));
      await queryClient.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && (q.queryKey[0] as string).endsWith('/staff/employees') });
      toast({ title: "Employee terminated", description: `Records preserved per CMS records-retention rules. Status set to terminated as of ${terminatedAt}.` });
      setTerminateOpen(false);
      onBack();
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setTerminating(false);
    }
  }

  return (
    <div className="container-default py-8">
      <button onClick={onBack} className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground mb-4">
        <ChevronLeft size={14} /> Back to Roster
      </button>

      <div className="flex justify-between items-start mb-6">
        <div>
          <h1 className="font-serif text-3xl font-bold">
            {employee.last_name}, {employee.first_name}{employee.middle_initial ? ` ${employee.middle_initial}.` : ""}
          </h1>
          {employee.title && <p className="text-lg text-muted-foreground">{employee.title}</p>}
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={onEdit} disabled={readOnly}>
            <Edit2 size={14} className="mr-1" /> Edit
          </Button>
          {/* Wave H PR H1 (2026-06-06): Terminate replaces Remove. Soft-delete
              preserves the employee row + competency schedule + assessment
              history + linked credential URLs so the CMS §493.1105 +
              TJC HR.01.07.01 records-retention chain stays intact. */}
          <Button
            variant="outline"
            size="sm"
            disabled={readOnly}
            className="text-red-600 hover:text-red-700"
            onClick={() => setTerminateOpen(true)}
            data-fn="delete"
          >
            <Trash2 size={14} className="mr-1" /> Terminate
          </Button>
        </div>
      </div>

      {/* Wave H PR H1: termination dialog. Date defaults to today; reason is
          a free-text textarea so the lab director can capture the specifics
          (resigned, retired, ended employment, position eliminated, etc.).
          Empty reason is allowed for backwards compat with quick-removes. */}
      <Dialog open={terminateOpen} onOpenChange={setTerminateOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Terminate Employee</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="text-sm text-muted-foreground">
              {employee.first_name} {employee.last_name} will be marked as terminated. Their roles, competency schedule, assessment history, and linked credentials are preserved for CMS records retention (42 CFR §493.1105). The employee will not appear on the active roster or CMS 209.
            </div>
            <div>
              <label className="text-sm font-medium">Termination date</label>
              <Input
                type="date"
                value={terminatedAt}
                onChange={(e) => setTerminatedAt(e.target.value)}
              />
            </div>
            <div>
              <label className="text-sm font-medium">Reason (optional)</label>
              <Textarea
                rows={3}
                placeholder="e.g., Resigned, Retired, End of contract, Position eliminated"
                value={terminationReason}
                onChange={(e) => setTerminationReason(e.target.value)}
              />
            </div>
            <div className="flex gap-2 pt-2">
              <Button onClick={handleDelete} disabled={terminating} className="flex-1 bg-red-600 hover:bg-red-700 text-white">
                {terminating ? "Terminating..." : "Terminate Employee"}
              </Button>
              <Button variant="outline" onClick={() => setTerminateOpen(false)} disabled={terminating}>
                Cancel
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* NYS competency banner (Wave G PR G3, 2026-06-06; corrected by NYS build PR 0, Michael Q53 = 1, 2026-12-17).
          Shown when NYS applies (the lab's NYS box or its NYS-CLEP jurisdiction) and the person performs testing.
          The text follows CLEP General Systems Standards (effective 2026-02-12), Human Resources Standard of Practice 8:
          "Competency assessments must be performed at least semiannually during the first year the individual tests
          patient specimens and annually thereafter", reevaluated before reporting after a method or instrument change
          that alters the test process, performed at the site where the person works. Regulatory authority:
          10 NYCRR 58-1.2(d). The earlier text ("within 6 months of hire and a biennial (every 2 years) re-evaluation",
          citing 58-1.10) had no source in the standard. Every word here is checked by
          scripts/verify-nys-competency-banner.mjs against that text. */}
      {labIsNys(lab) && employee.performs_testing === 1 && (
        <div className="mb-6 flex items-start gap-3 rounded-md border border-amber-500/40 bg-amber-500/5 px-4 py-3 text-sm" data-testid="nys-competency-banner">
          <AlertTriangle size={16} className="text-amber-600 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold text-amber-900">New York State CLEP competency requirements apply</div>
            <div className="text-amber-800 text-xs mt-1">
              CLEP Human Resources Standard of Practice 8 (10 NYCRR 58-1.2(d)): competency is assessed at least semiannually during the first year the person tests patient specimens and annually thereafter, at the site where they work. A change to the test method or instrument that alters their test process requires competency to be reevaluated and documented before they report patient results.
            </div>
          </div>
        </div>
      )}

      <div className="grid lg:grid-cols-2 gap-6">
        {/* Info Card */}
        <Card>
          <CardContent className="p-5">
            <h3 className="font-semibold mb-3">Employee Information</h3>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">Hire Date</span><span>{employee.hire_date || "Not set"}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Complexity</span><Badge variant="outline">{complexityLabel(employee.highest_complexity)}</Badge></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Performs Testing</span><span>{employee.performs_testing ? "Yes" : "No"}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Qualifications</span><span className="text-right max-w-[60%]">{employee.qualifications_text || "N/A"}</span></div>
              {/* Wave H PR H2: verification line. Renders only when at least
                  one of the two structured fields is populated, so the
                  pre-H2 employees with no verification metadata don't get
                  a "Not verified" scare. */}
              {(employee.qualifications_verified_at || employee.qualifications_verified_by) && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Qualifications verified</span>
                  <span className="text-right max-w-[60%]">
                    {employee.qualifications_verified_by || "?"} on {employee.qualifications_verified_at || "?"}
                  </span>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Roles Card */}
        <Card>
          <CardContent className="p-5">
            <h3 className="font-semibold mb-3">CLIA Role Assignments</h3>
            <div className="flex flex-wrap gap-2 mb-3">
              {roleNames.map((r) => (
                <Badge key={r} className="font-mono text-sm">{r}</Badge>
              ))}
            </div>
            {(tcSpecs.length > 0 || tcAllLab) && (
              <div className="mb-2">
                <p className="text-xs font-medium text-muted-foreground mb-1">TC Specialties:</p>
                {tcAllLab ? (
                  <p className="text-xs font-medium">Entire lab</p>
                ) : tcSpecs.map((r) => (
                  <p key={r.id} className="text-xs">{r.specialty_number}. {CMS_SPECIALTIES[r.specialty_number!]}</p>
                ))}
              </div>
            )}
            {(tsSpecs.length > 0 || tsAllLab) && (
              <div>
                <p className="text-xs font-medium text-muted-foreground mb-1">TS Specialties:</p>
                {tsAllLab ? (
                  <p className="text-xs font-medium">Entire lab</p>
                ) : tsSpecs.map((r) => (
                  <p key={r.id} className="text-xs">{r.specialty_number}. {CMS_SPECIALTIES[r.specialty_number!]}</p>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Competency Card */}
        {employee.performs_testing === 1 && (
          <Card className="lg:col-span-2">
            <CardContent className="p-5">
              <div className="flex justify-between items-center mb-3">
                <h3 className="font-semibold">Competency Schedule</h3>
                <div className="flex items-center gap-2">
                  <Badge className={`border ${compStatus.color}`} title={compStatus.title} data-testid="comp-badge">{compStatus.label}</Badge>
                  <Button variant="outline" size="sm" onClick={() => setShowCompetency(true)} disabled={readOnly} data-testid="comp-update">
                    <Calendar size={14} className="mr-1" /> Update
                  </Button>
                </div>
              </div>
              {employee.competencySchedule ? (() => {
                const cs = employee.competencySchedule;
                const waivedT = isWaivedTester(employee.highest_complexity);
                const existingT = cs.recorded_as === "existing";
                return (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs" data-testid="comp-summary">
                    <span><span className="text-muted-foreground">Recorded as:</span> {existingT ? "Existing staff" : cs.recorded_as === "new_hire" ? "New hire" : "Not set"}</span>
                    {employee.competencyStatus && (
                      <span className={employee.competencyStatus.cleared ? "text-emerald-600" : "text-amber-600"}>{employee.competencyStatus.label}</span>
                    )}
                  </div>
                  <div className={`grid sm:grid-cols-2 ${waivedT ? "lg:grid-cols-3" : "lg:grid-cols-5"} gap-4`}>
                    <div className={`rounded-lg border p-3 ${cs.training_completed_at ? "border-emerald-500/30 bg-emerald-500/5" : "border-border"}`} data-testid="comp-training-card">
                      <div className="flex items-center gap-1.5 mb-1">
                        {cs.training_completed_at ? <CheckCircle2 size={14} className="text-emerald-500" /> : <Clock size={14} className="text-muted-foreground" />}
                        <span className="text-xs font-semibold">Orientation / training</span>
                      </div>
                      {cs.training_completed_at ? <p className="text-xs text-emerald-600">Completed: {cs.training_completed_at}</p> : <p className="text-xs text-muted-foreground">{existingT ? "Not entered" : "Not documented"}</p>}
                      {cs.training_documented_by && <p className="text-xs text-muted-foreground">By: {cs.training_documented_by}</p>}
                      {cs.training_record_url && <a href={cs.training_record_url} target="_blank" rel="noopener noreferrer" className="text-xs text-primary underline">Training record</a>}
                    </div>
                    <MilestoneCard label="Initial" completed={cs.initial_completed_at} signedBy={cs.initial_signed_by} />
                    {!waivedT && <MilestoneCard label="6-Month" due={cs.six_month_due_at} completed={cs.six_month_completed_at} signedBy={cs.six_month_signed_by} />}
                    {!waivedT && <MilestoneCard label="1st Annual" due={cs.first_annual_due_at} completed={cs.first_annual_completed_at} signedBy={cs.first_annual_signed_by} />}
                    <MilestoneCard label="Annual" due={cs.annual_due_at} completed={cs.last_annual_completed_at} signedBy={cs.last_annual_signed_by} />
                  </div>
                </div>
                );
              })() : (
                <p className="text-sm text-muted-foreground">No competency schedule set up yet.</p>
              )}
            </CardContent>
          </Card>
        )}

        {/* PR C: Credentials / Documents card. Linked URLs only; files stay in the lab's own storage. */}
        <EmployeeDocumentsCard employeeId={employee.id} />

        {/* VeritaCEU: continuing-education tracker. ASCP 36/3yr default cycle. */}
        <VeritaCeuCard employeeId={employee.id} />

        {/* PR D: Assigned Instruments card. Many-to-many to VeritaMap instruments. */}
        <AssignedInstrumentsCard employeeId={employee.id} />

        {/* Wave A3.3 (2026-06-07): VeritaCheck attribution card. Lists
            verification studies attributed to this analyst by case-
            insensitive name match against studies.analyst, with the
            linked verification slot's pass/fail. Surveyor-defensibility
            signal for the competency story. */}
        <VeritaCheckAttributionCard employeeId={employee.id} />
      </div>

      {showCompetency && (
        <CompetencyDialog
          open={showCompetency}
          onOpenChange={(open) => setShowCompetency(open)}
          employee={employee}
          lab={lab}
        />
      )}
    </div>
  );
}

// EmployeeDocumentsCard
//
// PR C of the VeritaComp customer-blockers wave (2026-06-05, item #7).
// Surveyor-defensible credential storage by URL pointer. The lab links
// the file from their own SharePoint / Drive; we keep metadata only.
// Renders a list with expiration badge so the lab can spot a license
// that is expiring before TJC asks about it.
type EmployeeDocument = {
  id: number;
  employee_id: number;
  doc_type: string;
  title: string | null;
  url: string;
  storage_provider: string | null;
  expiration_date: string | null;
  created_at: string;
};

function EmployeeDocumentsCard({ employeeId }: { employeeId: number }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const activeLabId = useActiveLabId();
  const readOnly = useIsReadOnly('veritastaff');
  const [linkOpen, setLinkOpen] = useState(false);

  const listUrl = activeLabId ? `/api/labs/${activeLabId}/staff/employees/${employeeId}/documents` : null;
  const { data: docs } = useQuery<EmployeeDocument[]>({
    queryKey: [listUrl ?? "no-employee-docs"],
    queryFn: async () => {
      if (!listUrl) return [];
      const r = await fetch(`${API_BASE}${listUrl}`, { headers: authHeaders() });
      if (!r.ok) return [];
      return r.json();
    },
    enabled: !!listUrl,
  });

  async function deleteDoc(id: number) {
    if (!activeLabId) return;
    const r = await fetch(`${API_BASE}/api/labs/${activeLabId}/staff/employee-documents/${id}`, {
      method: "DELETE",
      headers: authHeaders(),
    });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      toast({ title: "Delete failed", description: err.error || `HTTP ${r.status}`, variant: "destructive" });
      return;
    }
    toast({ title: "Document unlinked" });
    queryClient.invalidateQueries({ queryKey: [listUrl] });
  }

  async function createDoc(payload: { docType: string; title: string; url: string; storageProvider: string; expirationDate: string }) {
    if (!activeLabId) throw new Error("Active lab required");
    const r = await fetch(`${API_BASE}/api/labs/${activeLabId}/staff/employees/${employeeId}/documents`, {
      method: "POST",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      throw new Error(err.error || `HTTP ${r.status}`);
    }
    toast({ title: "Document linked" });
    queryClient.invalidateQueries({ queryKey: [listUrl] });
  }

  const docTypeLabel = (v: string) => STAFF_DOC_TYPES.find(t => t.value === v)?.label || v;
  // CE credits have their own card (VeritaCEU) with cycle math; keep them out
  // of this generic credentials list so they are not shown twice.
  const credentialDocs = (docs ?? []).filter(d => d.doc_type !== "ce_credit");
  const credentialDocTypes = STAFF_DOC_TYPES.filter(t => t.value !== "ce_credit");

  return (
    <Card className="lg:col-span-2">
      <CardContent className="p-5">
        <div className="flex justify-between items-center mb-3">
          <div className="flex items-center gap-2">
            <FileText size={16} className="text-primary" />
            <h3 className="font-semibold">Credentials &amp; Documents</h3>
          </div>
          <Button variant="outline" size="sm" onClick={() => setLinkOpen(true)} disabled={readOnly}>
            <Plus size={14} className="mr-1.5" /> Link Document
          </Button>
        </div>
        {credentialDocs.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No documents linked yet. Link state licenses, ASCP cards, diplomas, or training certificates so they are at hand during a survey. Files stay in your own SharePoint or Drive; we store only the URL.
          </p>
        ) : (
          <div className="space-y-2">
            {credentialDocs.map(d => {
              const status = expirationStatus(d.expiration_date);
              const tone = status.tone === "expired" ? "text-red-700 bg-red-500/10 border-red-500/30"
                : status.tone === "due_soon" ? "text-amber-700 bg-amber-500/10 border-amber-500/30"
                : status.tone === "active" ? "text-emerald-700 bg-emerald-500/10 border-emerald-500/30"
                : "";
              return (
                <div key={d.id} className="flex items-center gap-2 border border-border rounded-md p-2">
                  <Badge variant="outline" className="text-[10px]">{docTypeLabel(d.doc_type)}</Badge>
                  <div className="flex-1 min-w-0">
                    <a href={d.url} target="_blank" rel="noopener noreferrer" className="text-sm font-medium text-primary hover:underline truncate inline-flex items-center gap-1">
                      <ExternalLink size={12} />
                      {d.title || d.url}
                    </a>
                    {status.label && (
                      <Badge variant="outline" className={`ml-2 text-[10px] border ${tone}`}>{status.label}</Badge>
                    )}
                  </div>
                  <ConfirmDialog
                    title="Unlink document?"
                    message="This removes the link from VeritaStaff. The underlying file in your own storage is not affected."
                    confirmLabel="Unlink"
                    onConfirm={() => deleteDoc(d.id)}
                  >
                    <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-destructive" disabled={readOnly} title="Unlink" data-fn="delete">
                      <Trash2 size={12} />
                    </Button>
                  </ConfirmDialog>
                </div>
              );
            })}
          </div>
        )}
        <DocumentLinkDialog
          open={linkOpen}
          onOpenChange={setLinkOpen}
          title="Link Credential / Document"
          docTypes={credentialDocTypes}
          onSubmit={createDoc}
        />
      </CardContent>
    </Card>
  );
}

// VeritaCeuCard
//
// Continuing-education tracker for one employee. Sums ce_credit credits inside
// a rolling cycle (default ASCP CMP: 36 points over 36 months) and shows a
// progress meter plus the entries. Add-entry posts a ce_credit document row
// (URL pointer to the certificate in the lab's own storage) carrying the
// credits earned and the activity date, so nothing about the certificate file
// is uploaded here. Cycle length/target are read from the server default; the
// endpoint accepts overrides for a lab on a different board's rule.
type CeuEntry = {
  id: number;
  title: string | null;
  url: string;
  credits: number;
  activityDate: string | null;
  createdAt: string;
  inCycle: boolean;
  // B16b outside training: the course's provider, its expiration, and the file import it came from.
  provider?: string | null;
  expirationDate?: string | null;
  importId?: number | null;
  importRow?: number | null;
  importFile?: string | null;
};
type CeuSummary = {
  required: number;
  cycleMonths: number;
  cycleStart: string;
  earned: number;
  remaining: number;
  pct: number;
  met: boolean;
  entryCount: number;
  inCycleCount: number;
  entries: CeuEntry[];
};

function VeritaCeuCard({ employeeId }: { employeeId: number }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { user } = useAuth();
  const activeLabId = useActiveLabId();
  const readOnly = useIsReadOnly('veritastaff');
  // B16b: a Staff login adds outside training and its certificate to their own record (server/outsideTraining.ts ownTrainingOrEdit).
  const { ownOnly, ownEmployeeId } = useStaffOwnScope();
  const ownRecord = ownOnly && ownEmployeeId === employeeId;
  const canAdd = !readOnly || ownRecord;
  const { byRecord: filesByRecord } = useTrainingFiles(activeLabId, employeeId);
  const [attachFor, setAttachFor] = useState<CeuEntry | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [credits, setCredits] = useState("");
  const [activityDate, setActivityDate] = useState("");
  const [provider, setProvider] = useState("");
  const [expirationDate, setExpirationDate] = useState("");
  const [certFile, setCertFile] = useState<File | null>(null);
  const [certAck, setCertAck] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [transcriptLoading, setTranscriptLoading] = useState(false);

  async function downloadTranscript() {
    if (!activeLabId) { toast({ title: "Active lab required.", variant: "destructive" }); return; }
    setTranscriptLoading(true);
    try {
      const r = await fetch(`${API_BASE}/api/labs/${activeLabId}/veritaceu/employees/${employeeId}/transcript`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: "{}",
      });
      if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || `HTTP ${r.status}`); }
      const { token, filename } = await r.json();
      downloadPdfToken(token, filename || "CE_Transcript.pdf");
    } catch (err: any) {
      toast({ title: "Could not generate transcript", description: err?.message || "Try again.", variant: "destructive" });
    } finally {
      setTranscriptLoading(false);
    }
  }

  const summaryUrl = activeLabId ? `/api/labs/${activeLabId}/staff/employees/${employeeId}/ceu-summary` : null;
  const docsUrl = activeLabId ? `/api/labs/${activeLabId}/staff/employees/${employeeId}/documents` : null;
  const { data: summary } = useQuery<CeuSummary | null>({
    queryKey: [summaryUrl ?? "no-ceu-summary"],
    queryFn: async () => {
      if (!summaryUrl) return null;
      const r = await fetch(`${API_BASE}${summaryUrl}`, { headers: authHeaders() });
      if (!r.ok) return null;
      return r.json();
    },
    enabled: !!summaryUrl,
  });

  function reset() {
    setTitle(""); setUrl(""); setCredits(""); setActivityDate(""); setProvider(""); setExpirationDate(""); setCertFile(null); setCertAck(false); setError(null);
  }

  async function submitEntry() {
    setError(null);
    if (!activeLabId) { setError("Active lab required."); return; }
    if (!url.trim() && !certFile) { setError("Paste the link to the certificate, or attach its file."); return; }
    if (url.trim() && !/^https?:\/\//i.test(url.trim())) { setError("URL must start with http:// or https://"); return; }
    if (certFile && !certAck) { setError("Confirm the file contains no patient information."); return; }
    if (certFile && certFile.size > OT_FILE_MAX_MB * 1024 * 1024) { setError(`The file is too large (the limit is ${OT_FILE_MAX_MB} MB).`); return; }
    const creditsNum = Number(credits);
    if (!credits.trim() || !Number.isFinite(creditsNum) || creditsNum <= 0) { setError("Enter the credits earned (a number greater than 0)."); return; }
    setSubmitting(true);
    try {
      const r = await fetch(`${API_BASE}/api/labs/${activeLabId}/staff/employees/${employeeId}/documents`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          docType: "ce_credit",
          title: title.trim(),
          url: url.trim(),
          credits: creditsNum,
          activityDate: activityDate.trim(),
          provider: provider.trim(),
          expirationDate: expirationDate.trim(),
        }),
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${r.status}`);
      }
      const made = await r.json().catch(() => ({}));
      // The certificate file goes on the record just made; if it fails, the record stays and the file can be attached again.
      if (certFile && made?.id) {
        const up = await uploadCertificate(activeLabId, employeeId, made.id, certFile);
        queryClient.invalidateQueries({ queryKey: [trainingFilesKey(activeLabId, employeeId)] });
        if (up.error) toast({ title: "CE credit logged, but the certificate wasn't attached", description: up.error, variant: "destructive" });
        else if (up.phiWarning) toast({ title: "Check the file for patient information", description: up.phiWarning, variant: "destructive" });
        else toast({ title: "CE credit logged with its certificate" });
      } else {
        toast({ title: "CE credit logged" });
      }
      reset();
      setAddOpen(false);
      queryClient.invalidateQueries({ queryKey: [summaryUrl] });
      if (docsUrl) queryClient.invalidateQueries({ queryKey: [docsUrl] });
    } catch (err: any) {
      setError(err?.message || "Failed to log CE credit.");
    } finally {
      setSubmitting(false);
    }
  }

  async function deleteEntry(id: number) {
    if (!activeLabId) return;
    const r = await fetch(`${API_BASE}/api/labs/${activeLabId}/staff/employee-documents/${id}`, {
      method: "DELETE",
      headers: authHeaders(),
    });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      toast({ title: "Delete failed", description: err.error || `HTTP ${r.status}`, variant: "destructive" });
      return;
    }
    toast({ title: "CE credit removed" });
    queryClient.invalidateQueries({ queryKey: [summaryUrl] });
    if (docsUrl) queryClient.invalidateQueries({ queryKey: [docsUrl] });
  }

  const pct = summary?.pct ?? 0;
  const met = !!summary?.met;
  const barTone = met ? "bg-emerald-600" : "bg-primary";

  return (
    <Card className="lg:col-span-2">
      <CardContent className="p-5">
        <div className="flex flex-wrap justify-between items-center gap-2 mb-3">
          <div className="flex items-center gap-2">
            <GraduationCap size={16} className="text-primary" />
            <h3 className="font-semibold">Continuing Education</h3>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={downloadTranscript} disabled={transcriptLoading} title="Download the CE transcript (PDF)" data-fn="export">
              <FileText size={14} className="mr-1.5" /> {transcriptLoading ? "Generating…" : "Transcript"}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setAddOpen(true)} disabled={!canAdd} data-testid="ce-add-credit">
              <Plus size={14} className="mr-1.5" /> Add CE Credit
            </Button>
          </div>
        </div>

        {summary && (
          <div className="mb-4">
            <div className="flex items-baseline justify-between mb-1">
              <span className="text-sm font-medium">
                {summary.earned} / {summary.required} credits
                {met
                  ? <Badge variant="outline" className="ml-2 text-[10px] border text-emerald-700 bg-emerald-500/10 border-emerald-500/30">Cycle met</Badge>
                  : <Badge variant="outline" className="ml-2 text-[10px] border text-amber-700 bg-amber-500/10 border-amber-500/30">{summary.remaining} to go</Badge>}
              </span>
              <span className="text-xs text-muted-foreground">{pct}%</span>
            </div>
            <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
              <div className={`h-full ${barTone} transition-all`} style={{ width: `${pct}%` }} />
            </div>
            <p className="text-xs text-muted-foreground mt-1.5">
              Rolling {summary.cycleMonths}-month cycle since {summary.cycleStart}. ASCP CMP standard is 36 points every 3 years; counts credits with an activity date inside the window.
            </p>
          </div>
        )}

        {(summary?.entries.length ?? 0) === 0 ? (
          <p className="text-sm text-muted-foreground">
            No CE credits logged yet. Add an entry for each completed activity: the credits earned, the date, and a link to the certificate or the certificate file itself.
          </p>
        ) : (
          <div className="space-y-2">
            {summary!.entries.map(e => (
              <div key={e.id} className="flex items-start gap-2 border border-border rounded-md p-2" data-testid={`ce-entry-${e.id}`}>
                <Badge variant="outline" className="text-[10px] whitespace-nowrap mt-0.5">{e.credits} cr</Badge>
                <div className="flex-1 min-w-0">
                  {e.url ? (
                    <a href={e.url} target="_blank" rel="noopener noreferrer" className="text-sm font-medium text-primary hover:underline break-words inline-flex items-center gap-1">
                      <ExternalLink size={12} className="shrink-0" />
                      {e.title || e.url}
                    </a>
                  ) : (
                    <span className="text-sm font-medium break-words">{e.title || "Outside training"}</span>
                  )}
                  <div className="text-[11px] text-muted-foreground flex flex-wrap items-center gap-x-1 mt-0.5">
                    <Calendar size={10} />
                    {e.activityDate || labDayOf(e.createdAt)}
                    {e.provider && <span>· {e.provider}</span>}
                    {e.expirationDate && <span>· expires {e.expirationDate}</span>}
                    {!e.inCycle && <span className="ml-1 italic">outside current cycle</span>}
                  </div>
                  {e.importFile && (
                    <div className="text-[11px] text-muted-foreground mt-0.5" data-testid={`ce-entry-imported-${e.id}`}>Imported from {e.importFile}, row {e.importRow}.</div>
                  )}
                  {activeLabId && (
                    <CertificateFiles
                      labId={activeLabId} employeeId={employeeId} docId={e.id} files={filesByRecord[e.id] ?? []}
                      canRemove={(f) => !readOnly || (ownRecord && f.uploaded_by_user_id === user?.id)}
                    />
                  )}
                  {canAdd && activeLabId && (
                    <button type="button" className="mt-1 inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground underline" onClick={() => setAttachFor(e)} data-testid={`ce-attach-${e.id}`}>
                      <Paperclip size={11} /> {(filesByRecord[e.id] ?? []).length ? "Attach another file" : "Attach certificate"}
                    </button>
                  )}
                </div>
                <ConfirmDialog
                  title="Remove CE credit?"
                  message="This removes the logged credit and its certificate link from VeritaStaff. The underlying file in your own storage is not affected."
                  confirmLabel="Remove"
                  onConfirm={() => deleteEntry(e.id)}
                >
                  <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-destructive" disabled={readOnly} title="Remove" data-fn="delete">
                    <Trash2 size={12} />
                  </Button>
                </ConfirmDialog>
              </div>
            ))}
          </div>
        )}

        <FreeCeuResources />

        <Dialog open={addOpen} onOpenChange={(v) => { if (!v) reset(); setAddOpen(v); }}>
          <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto" data-testid="ce-add-dialog">
            <DialogHeader>
              <DialogTitle>Add CE Credit</DialogTitle>
            </DialogHeader>
            <div className="space-y-3 pt-2">
              <p className="text-xs text-muted-foreground">
                Log a completed continuing-education activity or outside course: the credits, the date, and the certificate as a link to your own storage or as the file itself.
              </p>
              <div>
                <label className="text-xs font-medium">Activity</label>
                <Input placeholder="e.g. Hematology case studies" value={title} onChange={e => setTitle(e.target.value)} data-testid="ce-add-title" />
              </div>
              <div>
                <label className="text-xs font-medium">Provider</label>
                <Input placeholder="Who gave the course" value={provider} onChange={e => setProvider(e.target.value)} data-testid="ce-add-provider" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-xs font-medium">Credits *</label>
                  <Input type="number" step="0.25" min="0" placeholder="1.0" value={credits} onChange={e => setCredits(e.target.value)} data-testid="ce-add-credits" />
                </div>
                <div>
                  <label className="text-xs font-medium">Activity date</label>
                  <Input type="date" value={activityDate} onChange={e => setActivityDate(e.target.value)} data-testid="ce-add-date" />
                </div>
              </div>
              <div>
                <label className="text-xs font-medium">Expiration</label>
                <Input type="date" value={expirationDate} onChange={e => setExpirationDate(e.target.value)} data-testid="ce-add-expiration" />
              </div>
              <div>
                <label className="text-xs font-medium">Certificate link</label>
                <Input placeholder="https://..." value={url} onChange={e => setUrl(e.target.value)} data-testid="ce-add-url" />
              </div>
              <div>
                <label className="text-xs font-medium" htmlFor="ce-add-file">Or the certificate file</label>
                <Input id="ce-add-file" type="file" accept={OT_FILE_ACCEPT} className="h-9 text-xs mt-1" onChange={e => setCertFile(e.target.files?.[0] ?? null)} data-testid="ce-add-file" />
                <p className="text-[11px] text-muted-foreground mt-1">{OT_FILE_TYPES}, up to {OT_FILE_MAX_MB} MB. A link, a file or both.</p>
              </div>
              {certFile && <CertificateAttestation checked={certAck} onChange={setCertAck} testId="ce-add-ack" />}
              {error && <div className="text-xs text-destructive">{error}</div>}
              <div className="flex justify-end gap-2 pt-2">
                <Button variant="outline" onClick={() => { reset(); setAddOpen(false); }} disabled={submitting}>Cancel</Button>
                <Button onClick={submitEntry} disabled={submitting} data-testid="ce-add-save">{submitting ? "Saving..." : "Add"}</Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
        {attachFor && activeLabId && (
          <AttachCertificateDialog labId={activeLabId} employeeId={employeeId} docId={attachFor.id} title={attachFor.title || "Outside training"} onClose={() => setAttachFor(null)} />
        )}
      </CardContent>
    </Card>
  );
}

// FreeCeuResources
//
// A collapsible list of verified no-cost CE providers for lab professionals,
// shown inside the VeritaCEU card so a user who still owes credits can find a
// legitimate free way to earn them. Data (and its provenance) lives in
// shared/freeCeuCatalog.ts; every link there was verified live.
function FreeCeuResources() {
  return (
    <details className="mt-4 rounded-md border border-border bg-muted/30 p-3" data-testid="free-ceu-resources">
      <summary className="cursor-pointer text-sm font-medium flex items-center gap-1.5 select-none">
        <GraduationCap size={14} className="text-primary" />
        Find free CE ({FREE_CEU_CATALOG.length} verified sources)
      </summary>
      <p className="text-xs text-muted-foreground mt-2">
        No-cost continuing education for laboratory professionals. Links open each provider's own catalog. Confirm an activity's credit type against your certification and state license before you enroll.
      </p>
      <ul className="mt-2 space-y-2.5">
        {FREE_CEU_CATALOG.map((p) => (
          <li key={p.url} className="text-xs">
            <a
              href={p.url}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-primary hover:underline inline-flex items-center gap-1"
              data-testid="free-ceu-link"
            >
              <ExternalLink size={11} /> {p.name}
            </a>
            <span className="ml-1.5 text-muted-foreground">{p.creditTypes.join(", ")}</span>
            <div className="text-muted-foreground mt-0.5">{p.description}</div>
            <div className="text-[11px] text-muted-foreground italic mt-0.5">{p.access}</div>
          </li>
        ))}
      </ul>
      <p className="text-[11px] text-muted-foreground mt-2">Links verified {FREE_CEU_VERIFIED}.</p>
    </details>
  );
}

// AssignedInstrumentsCard
//
// PR D of the VeritaComp customer-blockers wave (2026-06-05, item #8).
// Renders the employee's assigned VeritaMap instruments + an Edit button
// that opens the multi-select picker.
function AssignedInstrumentsCard({ employeeId }: { employeeId: number }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const activeLabId = useActiveLabId();
  const readOnly = useIsReadOnly('veritastaff');
  const [pickerOpen, setPickerOpen] = useState(false);

  const assignedUrl = activeLabId ? `/api/labs/${activeLabId}/staff/employees/${employeeId}/instruments` : null;
  const availableUrl = activeLabId ? `/api/labs/${activeLabId}/veritamap/instruments-flat` : null;

  const { data: assigned } = useQuery<LabInstrument[]>({
    queryKey: [assignedUrl ?? "no-assigned-instruments"],
    queryFn: async () => {
      if (!assignedUrl) return [];
      const r = await fetch(`${API_BASE}${assignedUrl}`, { headers: authHeaders() });
      if (!r.ok) return [];
      return r.json();
    },
    enabled: !!assignedUrl,
  });

  const { data: available } = useQuery<LabInstrument[]>({
    queryKey: [availableUrl ?? "no-available-instruments"],
    queryFn: async () => {
      if (!availableUrl) return [];
      const r = await fetch(`${API_BASE}${availableUrl}`, { headers: authHeaders() });
      if (!r.ok) return [];
      return r.json();
    },
    enabled: pickerOpen && !!availableUrl,
  });

  async function syncAssignments(instrumentIds: number[]) {
    if (!activeLabId) throw new Error("Active lab required");
    const r = await fetch(`${API_BASE}/api/labs/${activeLabId}/staff/employees/${employeeId}/instruments`, {
      method: "PUT",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ instrumentIds }),
    });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      throw new Error(err.error || `HTTP ${r.status}`);
    }
    toast({ title: "Instrument assignments saved" });
    queryClient.invalidateQueries({ queryKey: [assignedUrl] });
  }

  return (
    <Card className="lg:col-span-2">
      <CardContent className="p-5">
        <div className="flex justify-between items-center mb-3">
          <div className="flex items-center gap-2">
            <FileSpreadsheet size={16} className="text-primary" />
            <h3 className="font-semibold">Assigned Instruments</h3>
          </div>
          <Button variant="outline" size="sm" onClick={() => setPickerOpen(true)} disabled={readOnly}>
            <Edit2 size={14} className="mr-1.5" /> Edit
          </Button>
        </div>
        {(assigned?.length ?? 0) === 0 ? (
          <p className="text-sm text-muted-foreground">
            No instruments assigned yet. Pick the instruments this employee actually runs so the New Assessment dialog shows that context to the supervisor.
          </p>
        ) : (() => {
          // Wave G PR G4 (2026-06-06). Visual grouping for manual methods.
          // Heuristic: a row is a manual method if it has no serial_number
          // OR its instrument_name starts with "Manual " (case-insensitive,
          // matches the seed convention used in seedDemo.ts for Manual
          // Differential and similar bench procedures). Everything else is
          // instrument-based. We render the two sub-groups only when both
          // are non-empty; otherwise fall back to the single-group layout
          // so existing labs see no visual churn.
          const isManual = (i: LabInstrument) => {
            const noSn = !i.serial_number || i.serial_number.trim() === "";
            const nameSignal = /^manual\b/i.test(i.instrument_name || "");
            return noSn || nameSignal;
          };
          const manuals = assigned!.filter(isManual);
          const instruments = assigned!.filter(i => !isManual(i));
          const renderBadge = (i: LabInstrument) => (
            <Badge key={i.id} variant="outline" className="text-xs">
              {i.instrument_name}
              {i.nickname && <span className="ml-1 text-muted-foreground">({i.nickname})</span>}
              {i.category && <span className="ml-1 text-muted-foreground">- {i.category}</span>}
            </Badge>
          );
          if (manuals.length === 0 || instruments.length === 0) {
            // Single group fallback — preserves the pre-G4 layout when the
            // lab only does one or the other.
            return (
              <div className="flex flex-wrap gap-1.5">
                {assigned!.map(renderBadge)}
              </div>
            );
          }
          return (
            <div className="space-y-3">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">
                  Instrument-based ({instruments.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {instruments.map(renderBadge)}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">
                  Manual methods ({manuals.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {manuals.map(renderBadge)}
                </div>
              </div>
            </div>
          );
        })()}
        <EmployeeInstrumentsPickerDialog
          open={pickerOpen}
          onOpenChange={setPickerOpen}
          available={available ?? []}
          initiallySelected={(assigned ?? []).map(i => i.id)}
          onSubmit={syncAssignments}
        />
      </CardContent>
    </Card>
  );
}

function MilestoneCard({ label, due, completed, signedBy }: { label: string; due?: string | null; completed?: string | null; signedBy?: string | null }) {
  const isCompleted = !!completed;
  const isOverdue = !isCompleted && due && new Date(due) < new Date();
  const isDueSoon = !isCompleted && due && !isOverdue && (new Date(due).getTime() - Date.now()) / (1000 * 60 * 60 * 24) <= 30;

  return (
    <div className={`rounded-lg border p-3 ${isCompleted ? "border-emerald-500/30 bg-emerald-500/5" : isOverdue ? "border-red-500/30 bg-red-500/5" : isDueSoon ? "border-amber-500/30 bg-amber-500/5" : "border-border"}`}>
      <div className="flex items-center gap-1.5 mb-1">
        {isCompleted ? <CheckCircle2 size={14} className="text-emerald-500" /> :
         isOverdue ? <AlertTriangle size={14} className="text-red-500" /> :
         isDueSoon ? <Clock size={14} className="text-amber-500" /> :
         <Clock size={14} className="text-muted-foreground" />}
        <span className="text-xs font-semibold">{label}</span>
      </div>
      {due && <p className="text-xs text-muted-foreground">Due: {due}</p>}
      {completed && <p className="text-xs text-emerald-600">Completed: {completed}</p>}
      {signedBy && <p className="text-xs text-muted-foreground">By: {signedBy}</p>}
    </div>
  );
}

// ── Bulk Import Dialog ──────────────────────────────────────────────────
interface BulkValidatedRow {
  rowNumber: number;
  status: "ok" | "warning" | "error";
  parsed: {
    employeeId: number | null;
    lastName: string;
    firstName: string;
    middleInitial: string | null;
    title: string | null;
    hireDate: string | null;
    qualificationsText: string | null;
    highestComplexity: string;
    performsTesting: number;
    roles: { role: string; specialtyNumber: number | null }[];
  };
  issues: { field?: string; severity: "error" | "warning"; message: string }[];
  willInsert: boolean;
  willUpdate: boolean;
  duplicateOfEmployeeId?: number | null;
}

interface BulkPreview {
  rows: BulkValidatedRow[];
  summary: { total: number; ok: number; warning: number; error: number; willInsert: number; willUpdate: number };
  fatal?: string;
}

function BulkImportDialog({ open, onOpenChange, lab }: { open: boolean; onOpenChange: (o: boolean) => void; lab: Lab }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  // BUG-014: the lab being viewed. Lab-scoped import routes let Veritas support and lab members import into it.
  const activeLabId = useActiveLabId();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<BulkPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [downloadingTemplate, setDownloadingTemplate] = useState(false);

  useEffect(() => {
    if (!open) {
      setFile(null);
      setPreview(null);
      setPreviewing(false);
      setCommitting(false);
    }
  }, [open]);

  async function handleDownloadTemplate() {
    setDownloadingTemplate(true);
    try {
      const res = await fetch(`${API_BASE}${activeLabId ? `/api/labs/${activeLabId}` : "/api"}/staff/employees/template`, { headers: authHeaders() });
      if (!res.ok) throw new Error(await responseErrorText(res));
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "VeritaStaff_Bulk_Import_Template.xlsx";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err: any) {
      toast({ title: "Could not download template", description: err.message, variant: "destructive" });
    } finally {
      setDownloadingTemplate(false);
    }
  }

  async function handlePreview() {
    if (!file) return;
    setPreviewing(true);
    setPreview(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`${API_BASE}${activeLabId ? `/api/labs/${activeLabId}` : "/api"}/staff/employees/bulk-preview`, {
        method: "POST",
        headers: authHeaders(),
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.fatal) {
          setPreview({ rows: [], summary: { total: 0, ok: 0, warning: 0, error: 0, willInsert: 0, willUpdate: 0 }, fatal: data.fatal });
        } else {
          throw new Error(data.error || data.message || "Preview failed");
        }
      } else {
        setPreview(data);
      }
    } catch (err: any) {
      toast({ title: "Preview failed", description: err.message, variant: "destructive" });
    } finally {
      setPreviewing(false);
    }
  }

  async function handleCommit() {
    if (!file || !preview || preview.summary.error > 0) return;
    setCommitting(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`${API_BASE}${activeLabId ? `/api/labs/${activeLabId}` : "/api"}/staff/employees/bulk-commit`, {
        method: "POST",
        headers: authHeaders(),
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || data.error || "Commit failed");
      toast({
        title: "Import complete",
        description: `${data.inserted} added, ${data.updated} updated.`,
      });
      qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && (q.queryKey[0] as string).endsWith('/staff/employees') });
      onOpenChange(false);
    } catch (err: any) {
      toast({ title: "Import failed", description: err.message, variant: "destructive" });
    } finally {
      setCommitting(false);
    }
  }

  const canCommit = !!preview && preview.summary.error === 0 && (preview.summary.willInsert + preview.summary.willUpdate) > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Bulk Import Staff</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <Card>
            <CardContent className="py-4 space-y-3">
              <div className="flex items-start gap-3">
                <FileSpreadsheet size={20} className="text-primary mt-0.5" />
                <div className="text-sm flex-1">
                  <p className="font-medium">Step 1. Download the template</p>
                  <p className="text-muted-foreground text-xs mt-1">
                    The template has dropdowns and instructions built in. Have your lab fill in one row per employee, save as .xlsx, and upload below.
                  </p>
                </div>
                <Button variant="outline" size="sm" onClick={handleDownloadTemplate} disabled={downloadingTemplate}>
                  <Download size={14} className="mr-1.5" />
                  {downloadingTemplate ? "Preparing..." : "Download template"}
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="py-4 space-y-3">
              <div className="flex items-start gap-3">
                <Upload size={20} className="text-primary mt-0.5" />
                <div className="text-sm flex-1">
                  <p className="font-medium">Step 2. Upload the completed file</p>
                  <p className="text-muted-foreground text-xs mt-1">
                    We will validate every row before saving anything. You can review the preview below and only commit if it looks right.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Input
                  type="file"
                  accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  onChange={(e) => { setFile(e.target.files?.[0] || null); setPreview(null); }}
                />
                <Button size="sm" onClick={handlePreview} disabled={!file || previewing}>
                  {previewing ? "Validating..." : "Preview"}
                </Button>
              </div>
            </CardContent>
          </Card>

          {preview?.fatal && (
            <Card className="border-destructive">
              <CardContent className="py-4">
                <div className="flex items-start gap-2">
                  <AlertTriangle size={18} className="text-destructive mt-0.5" />
                  <div>
                    <p className="font-medium text-sm text-destructive">Could not read the file</p>
                    <p className="text-xs text-muted-foreground mt-1">{preview.fatal}</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {preview && !preview.fatal && (
            <Card>
              <CardContent className="py-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex flex-wrap gap-3 text-xs">
                    <span><strong>{preview.summary.total}</strong> rows</span>
                    <span className="text-emerald-600"><strong>{preview.summary.ok}</strong> ok</span>
                    <span className="text-amber-600"><strong>{preview.summary.warning}</strong> with warnings</span>
                    <span className="text-destructive"><strong>{preview.summary.error}</strong> with errors</span>
                    <span className="text-muted-foreground">|</span>
                    <span><strong>{preview.summary.willInsert}</strong> to add</span>
                    <span><strong>{preview.summary.willUpdate}</strong> to update</span>
                  </div>
                  <Button size="sm" onClick={handleCommit} disabled={!canCommit || committing}>
                    {committing ? "Importing..." : preview.summary.error > 0 ? "Fix errors first" : "Commit import"}
                  </Button>
                </div>

                <div className="border rounded-md overflow-x-auto max-h-[400px] overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-muted/50 sticky top-0">
                      <tr>
                        <th className="px-2 py-1.5 text-left">Row</th>
                        <th className="px-2 py-1.5 text-left">Status</th>
                        <th className="px-2 py-1.5 text-left">Action</th>
                        <th className="px-2 py-1.5 text-left">Name</th>
                        <th className="px-2 py-1.5 text-left">Complexity</th>
                        <th className="px-2 py-1.5 text-left">Tests?</th>
                        <th className="px-2 py-1.5 text-left">Roles</th>
                        <th className="px-2 py-1.5 text-left">Issues</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.rows.map((r) => {
                        const rowClass =
                          r.status === "error" ? "bg-destructive/5" :
                          r.status === "warning" ? "bg-amber-50 dark:bg-amber-900/10" :
                          "";
                        const action = r.willUpdate ? "Update" : r.willInsert ? "Add" : "Skip";
                        const roleSummary = Array.from(new Set(r.parsed.roles.map((x) => x.role))).join(", ") || "-";
                        return (
                          <tr key={r.rowNumber} className={`border-t ${rowClass}`}>
                            <td className="px-2 py-1.5">{r.rowNumber}</td>
                            <td className="px-2 py-1.5">
                              {r.status === "ok" && <Badge variant="outline" className="text-xs bg-emerald-50 text-emerald-700 border-emerald-200">OK</Badge>}
                              {r.status === "warning" && <Badge variant="outline" className="text-xs bg-amber-50 text-amber-700 border-amber-200">Warning</Badge>}
                              {r.status === "error" && <Badge variant="outline" className="text-xs bg-red-50 text-red-700 border-red-200">Error</Badge>}
                            </td>
                            <td className="px-2 py-1.5">{action}</td>
                            <td className="px-2 py-1.5">
                              {r.parsed.lastName || r.parsed.firstName ? `${r.parsed.lastName}, ${r.parsed.firstName}` : <span className="text-muted-foreground">-</span>}
                            </td>
                            <td className="px-2 py-1.5">{r.parsed.highestComplexity}</td>
                            <td className="px-2 py-1.5">{r.parsed.performsTesting === 1 ? "Yes" : "No"}</td>
                            <td className="px-2 py-1.5 font-mono text-xs">{roleSummary}</td>
                            <td className="px-2 py-1.5">
                              {r.issues.length === 0 ? <span className="text-muted-foreground">-</span> : (
                                <ul className="space-y-0.5">
                                  {r.issues.map((iss, i) => (
                                    <li key={i} className={iss.severity === "error" ? "text-destructive" : "text-amber-600"}>
                                      {iss.field ? `${iss.field}: ` : ""}{iss.message}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── PositionDescriptionsCard ───────────────────────────────────────
//
// Wave H PR H3 (2026-06-06). Surfaces the lab's six per-CLIA-role
// position descriptions. Six expandable rows; each opens to a title
// input + description textarea + Save button. Reg anchor:
// 42 CFR §493.1445(e)(15) / §493.1407(e)(14): the lab director specifies, in writing, personnel duties
// and responsibilities. The PD is the canonical surveyor artifact.

interface PositionDescription {
  role: string;
  title: string | null;
  description: string | null;
  updated_at: string | null;
  updated_by_user_id: number | null;
  // The CLIA starting text (shared/cliaPositionDescriptions.ts, Michael 2026-12-23), shown only while nothing is saved.
  clia?: { title: string; description: string; note: string } | null;
}

/** Saved title or description on file for the role. */
const pdSaved = (p?: PositionDescription | null): boolean => !!(p && ((p.title && p.title.trim()) || (p.description && p.description.trim())));
/** What the form starts from: the saved description, else the CLIA text, else empty. */
const pdSeed = (p?: PositionDescription | null): { title: string; description: string } =>
  pdSaved(p) ? { title: p!.title || "", description: p!.description || "" }
    : p?.clia ? { title: p.clia.title, description: p.clia.description } : { title: "", description: "" };

const PD_ROLE_LABELS: Record<string, string> = {
  LD: "Lab Director",
  CC: "Clinical Consultant",
  TC: "Technical Consultant (moderate complexity)",
  TS: "Technical Supervisor (high complexity)",
  GS: "General Supervisor (high complexity)",
  TP: "Testing Personnel",
};
const PD_ROLE_ORDER = ["LD", "CC", "TC", "TS", "GS", "TP"];

function PositionDescriptionsCard({ className = "" }: { className?: string }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const activeLabId = useActiveLabId();
  const readOnly = useIsReadOnly('veritastaff');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { title: string; description: string }>>({});
  const [saving, setSaving] = useState<string | null>(null);

  const url = activeLabId ? `/api/labs/${activeLabId}/staff/position-descriptions` : null;
  const { data: pds = [] } = useQuery<PositionDescription[]>({
    queryKey: [url ?? "no-pds"],
    queryFn: async () => {
      if (!url) return [];
      const r = await fetch(`${API_BASE}${url}`, { headers: authHeaders() });
      if (!r.ok) return [];
      return r.json();
    },
    enabled: !!url,
  });

  // A draft exists only once someone edits the form; until then the form shows the latest read (saved text, else the CLIA
  // text), so a role opened before the read comes back still fills when it lands.
  const formFor = (role: string) => drafts[role] || pdSeed(pds.find(p => p.role === role));

  async function save(role: string) {
    if (!activeLabId) return;
    const draft = formFor(role);
    setSaving(role);
    try {
      const r = await fetch(`${API_BASE}/api/labs/${activeLabId}/staff/position-descriptions/${role}`, {
        method: "PUT",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ title: draft.title, description: draft.description }),
      });
      if (!r.ok) throw new Error(await responseErrorText(r));
      await queryClient.invalidateQueries({ queryKey: [url] });
      toast({ title: "Position description saved", description: `${PD_ROLE_LABELS[role]} updated.` });
    } catch (err: any) {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    } finally {
      setSaving(null);
    }
  }

  if (!activeLabId) return null;

  return (
    <Card className={className}>
      <CardContent className="p-5">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <FileText size={16} className="text-primary" />
            <h3 className="font-semibold">Position Descriptions</h3>
            <span className="text-xs text-muted-foreground">
              one per CLIA role, per §493.1445(e)(15) / §493.1407(e)(14)
            </span>
          </div>
        </div>
        <div className="space-y-2">
          {PD_ROLE_ORDER.map(role => {
            const existing = pds.find(p => p.role === role);
            const hasContent = pdSaved(existing);
            const showingClia = !hasContent && !!existing?.clia;
            const isOpen = expanded === role;
            const draft = formFor(role);
            return (
              <div key={role} className="rounded-md border border-border">
                <button
                  type="button"
                  onClick={() => {
                    setExpanded(isOpen ? null : role);
                  }}
                  className="w-full flex items-center justify-between px-3 py-2 text-left hover:bg-muted/50 transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="font-mono text-xs">{role}</Badge>
                    <span className="text-sm">{PD_ROLE_LABELS[role]}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {hasContent ? (
                      <Badge className="text-[10px] border bg-emerald-500/10 text-emerald-700 border-emerald-500/30">
                        On file
                      </Badge>
                    ) : showingClia ? (
                      <Badge className="text-[10px] border bg-amber-500/10 text-amber-700 border-amber-500/30" data-testid={`pd-badge-clia-${role}`}>
                        CLIA text, not saved
                      </Badge>
                    ) : (
                      <Badge className="text-[10px] border bg-amber-500/10 text-amber-700 border-amber-500/30">
                        No description yet
                      </Badge>
                    )}
                    <ChevronLeft size={12} className={`transition-transform ${isOpen ? "rotate-90" : "-rotate-90"}`} />
                  </div>
                </button>
                {isOpen && (
                  <div className="border-t border-border p-3 space-y-2" data-testid={`pd-form-${role}`}>
                    {showingClia && (
                      <p className="text-xs rounded border border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300 px-2 py-1.5" data-testid={`pd-clia-note-${role}`}>
                        {existing!.clia!.note}
                      </p>
                    )}
                    <div>
                      <label className="text-xs font-medium text-muted-foreground">Title</label>
                      <Input
                        value={draft.title}
                        onChange={(e) => setDrafts(d => ({ ...d, [role]: { ...draft, title: e.target.value } }))}
                        placeholder={`e.g., ${PD_ROLE_LABELS[role]}`}
                        disabled={readOnly}
                      />
                    </div>
                    <div>
                      <label className="text-xs font-medium text-muted-foreground">Description</label>
                      <Textarea
                        rows={showingClia ? 14 : 5}
                        value={draft.description}
                        data-testid={`pd-description-${role}`}
                        onChange={(e) => setDrafts(d => ({ ...d, [role]: { ...draft, description: e.target.value } }))}
                        placeholder="Duties, responsibilities, minimum qualifications, reporting relationships..."
                        disabled={readOnly}
                      />
                    </div>
                    <div className="flex items-center justify-between">
                      <div className="text-[10px] text-muted-foreground">
                        {existing?.updated_at ? `Last updated ${labDayOf(existing.updated_at)}` : "Never saved"}
                      </div>
                      <Button
                        size="sm"
                        onClick={() => save(role)}
                        disabled={readOnly || saving === role}
                        data-testid={`pd-save-${role}`}
                      >
                        {saving === role ? "Saving..." : "Save"}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}

// VeritaCheckAttributionCard
//
// Wave A3.3 (2026-06-07). Lists VeritaCheck verification studies the
// system has attributed to this employee by matching `studies.analyst`
// against the standard name variants on the server side
// ("Last, First" / "First Last" / "Last, First M" / "First M Last" /
// "First M. Last"). Surveyor-defensibility signal for the competency
// story: "Smith has run 12 verification studies in the last year, 11
// passed" is concrete evidence that beats a vague "she's been here a
// while" reply on the survey floor.
//
// Conservative on purpose: NO fuzzy match. If a study uses an analyst
// name format that doesn't match one of the variants, the row won't
// surface. The card names that limitation in the empty state so the
// director knows why a study they remember might be missing.
function VeritaCheckAttributionCard({ employeeId }: { employeeId: number }) {
  const activeLabId = useActiveLabId();
  const url = activeLabId
    ? `/api/labs/${activeLabId}/staff/employees/${employeeId}/veritacheck-studies`
    : null;

  const { data, isLoading } = useQuery<{
    employee: { id: number; first_name: string; last_name: string; middle_initial: string | null };
    match_variants: string[];
    studies: Array<{
      study_id: number;
      test_name: string;
      instrument: string;
      analyst: string;
      date: string;
      study_type: string;
      study_status: string;
      verification_id: number | null;
      verification_instrument_name: string | null;
      verification_trigger_type: string | null;
      verification_element: string | null;
      verification_passed: 0 | 1 | null;
    }>;
    counts: { total: number; passed: number; failed: number; unlinked: number };
  }>({
    queryKey: [url ?? "no-attribution-url"],
    queryFn: async () => {
      if (!url) throw new Error("no lab");
      const r = await fetch(`${API_BASE}${url}`, { headers: authHeaders() });
      if (!r.ok) throw new Error("attribution fetch failed");
      return r.json();
    },
    enabled: !!url,
  });

  return (
    <Card className="lg:col-span-2">
      <CardContent className="p-5">
        <div className="flex justify-between items-center mb-3">
          <div className="flex items-center gap-2">
            <FileSpreadsheet size={16} className="text-primary" />
            <h3 className="font-semibold">VeritaCheck Studies</h3>
          </div>
          {data && data.counts.total > 0 && (
            <div className="flex items-center gap-2 text-xs">
              <Badge variant="outline" className="text-emerald-700 border-emerald-500/30">
                {data.counts.passed} passed
              </Badge>
              {data.counts.failed > 0 && (
                <Badge variant="outline" className="text-red-700 border-red-500/30">
                  {data.counts.failed} failed
                </Badge>
              )}
              {data.counts.unlinked > 0 && (
                <Badge variant="outline" className="text-muted-foreground">
                  {data.counts.unlinked} unlinked
                </Badge>
              )}
            </div>
          )}
        </div>

        {isLoading || !data ? (
          <p className="text-sm text-muted-foreground">Loading...</p>
        ) : data.studies.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No VeritaCheck verification studies match this employee yet. The system
            looks for case-insensitive matches on the study's analyst name field
            against {data.match_variants.length} standard variants
            ({data.match_variants.slice(0, 2).join(", ")}
            {data.match_variants.length > 2 ? ", ..." : ""}). If the lab types analyst names in a different format, the
            attribution will be missing.
          </p>
        ) : (
          <div className="space-y-2">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b">
                    <th className="text-left py-2 pr-3 font-medium text-muted-foreground">Test</th>
                    <th className="text-left py-2 pr-3 font-medium text-muted-foreground">Instrument</th>
                    <th className="text-left py-2 pr-3 font-medium text-muted-foreground">Date</th>
                    <th className="text-left py-2 pr-3 font-medium text-muted-foreground">Type</th>
                    <th className="text-left py-2 pr-3 font-medium text-muted-foreground">Verification</th>
                    <th className="text-left py-2 font-medium text-muted-foreground">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {data.studies.slice(0, 25).map(s => (
                    <tr key={s.study_id} className="border-b last:border-b-0">
                      <td className="py-2 pr-3">{s.test_name}</td>
                      <td className="py-2 pr-3">{s.instrument}</td>
                      <td className="py-2 pr-3">{s.date}</td>
                      <td className="py-2 pr-3 text-muted-foreground">{s.study_type}</td>
                      <td className="py-2 pr-3 text-muted-foreground">
                        {s.verification_element || (s.verification_id ? "linked" : "not linked")}
                      </td>
                      <td className="py-2">
                        {s.verification_passed === 1 ? (
                          <Badge variant="outline" className="text-emerald-700 border-emerald-500/30 text-[10px]">PASS</Badge>
                        ) : s.verification_passed === 0 ? (
                          <Badge variant="outline" className="text-red-700 border-red-500/30 text-[10px]">FAIL</Badge>
                        ) : (
                          <span className="text-muted-foreground">unlinked</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {data.studies.length > 25 && (
              <p className="text-xs text-muted-foreground">
                Showing 25 of {data.studies.length} studies. Full list available via the
                /api/labs/:labId/staff/employees/:id/veritacheck-studies endpoint.
              </p>
            )}
            <p className="text-[11px] text-muted-foreground">
              Attribution matches by case-insensitive equality on the study's
              analyst name field against {data.match_variants.length} standard variants
              for this employee. Conservative match prevents false positives but
              can miss studies where the analyst was typed in a non-standard format.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
