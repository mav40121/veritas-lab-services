import { useState, useMemo, useEffect, useRef } from "react";
import { Link, useLocation, useRoute } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { API_BASE } from "@/lib/queryClient";
import { useFreshRecord } from "@/lib/freshRecord";
import { authHeaders } from "@/lib/auth";
import { useIsReadOnly } from "@/components/SubscriptionBanner";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { AssignStaffButton } from "@/components/InstrumentStaffAssignDialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ModuleHowToCard } from "@/components/ModuleHowToCard";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  FlaskConical,
  Search,
  Trash2,
  Plus,
  ChevronDown,
  ChevronRight,
  Lock,
  Info,
  Pencil,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import fdaData from "@/lib/fdaInstrumentData.json";

// ── Types ─────────────────────────────────────────────────────────────────────

type Complexity = "MODERATE" | "HIGH" | "WAIVED";
type Role = "Primary" | "Backup" | "Satellite" | "POC";

interface FDATest {
  complexity: Complexity;
  specialty: string;
}

interface FDAInstrument {
  vendor: string;
  category: string;
  // Other names the same analyzer is sold or registered under (e.g. the Siemens CA-600 is FDA's Sysmex CA-620 / CA-660).
  aliases?: string[];
  testCount: number;
  tests: Record<string, FDATest>;
}

interface InstrumentEntry {
  id: number;
  instrument_name: string;
  role: Role;
  category: string;
  serial_number?: string | null;
  nickname?: string | null;
  tests?: { analyte: string; specialty: string; complexity: string; active: boolean }[];
}

interface TestToggle {
  analyte: string;
  specialty: string;
  complexity: Complexity;
  active: boolean;
  isCustom?: boolean;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const INSTRUMENT_DATA = fdaData as unknown as Record<string, FDAInstrument>;

const CATEGORY_ORDER = [
  "Chemistry",
  "Immunoassay",
  "Hematology",
  "Coagulation",
  "Blood Gas",
  "Urinalysis",
  "Blood Bank",
  "Point of Care",
  "Microbiology",
  "Molecular",
  "Immunology / Protein",
  "Endocrinology / Immunoassay",
  "Toxicology / TDM",
  "ESR",
  "Fecal Testing",
  "Manual Procedures",
  "Histology",
  "Genetics",
];

// 2026-11-04 (Victor Zota, Q161): departments with no instruments in the library. Picking one goes straight to the
// custom instrument fields with the department already filled in, so nobody has to type it under "Other".
// 2026-12-16 (Michael): Genetics added to every department list.
const NO_LIBRARY_DEPARTMENTS = ["Histology", "Genetics"];

// 2026-10-09 (Michael): electrolytes are part of General Chemistry again; the
// separate "Electrolytes" group (2026-03-29) caused more problems than it solved.
const CHEMISTRY_SPECIALTY_ORDER = [
  "General Chemistry",
  "Endocrinology",
  "General Immunology",
  "Immunology",
  "Toxicology",
  "Coagulation",
  "Hematology",
  "Urinalysis",
  "Microbiology",
  "Blood Bank",
];

// 2026-10-22 (Angela Cedeno, Raleigh General): the CMS microbiology subspecialties, so a custom test can carry
// Virology or Parasitology (each has its own PT section, 42 CFR 493.917 / 493.919) instead of only "Microbiology".
const CUSTOM_TEST_SPECIALTIES = [
  "General Chemistry",
  "Hematology",
  "Coagulation",
  "Urinalysis",
  "Blood Gas",
  "Blood Bank",
  "Microbiology",
  "Bacteriology",
  "Mycobacteriology",
  "Mycology",
  "Parasitology",
  "Virology",
  "Immunology",
  "Endocrinology",
  "Toxicology",
  "Molecular",
  "Histopathology",
  // 2026-12-16 (Michael, Q39 = 1; Saint Francis genetics lab): no Subpart I PT section, so it cites none (CFR_MAP "").
  "Genetics",
  "Other",
];

const OTHER_DEPARTMENT_VALUE = "__other__";
const OTHER_VENDOR_VALUE = "__other__";
const OTHER_INSTRUMENT_VALUE = "__other__";

function getSpecialtyOrder(specialty: string, isChemistry: boolean): number {
  if (!isChemistry) return 999;
  const order = CHEMISTRY_SPECIALTY_ORDER.indexOf(specialty);
  return order === -1 ? 998 : order;
}

const ROLES: Role[] = ["Primary", "Backup", "Satellite", "POC"];

const ROLE_STYLES: Record<string, string> = {
  Primary: "bg-teal-100 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300 border-teal-200 dark:border-teal-800",
  Backup: "bg-blue-100 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300 border-blue-200 dark:border-blue-800",
  Satellite: "bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border-amber-200 dark:border-amber-800",
  POC: "bg-green-100 text-green-700 dark:bg-green-950/50 dark:text-green-300 border-green-200 dark:border-green-800",
};

function getCategoryColor(category: string): string {
  const map: Record<string, string> = {
    Chemistry: "bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300",
    Immunoassay: "bg-purple-100 text-purple-700 dark:bg-purple-950/40 dark:text-purple-300",
    Hematology: "bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-300",
    Coagulation: "bg-orange-100 text-orange-700 dark:bg-orange-950/40 dark:text-orange-300",
    "Blood Gas": "bg-sky-100 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300",
    Urinalysis: "bg-yellow-100 text-yellow-700 dark:bg-yellow-950/40 dark:text-yellow-300",
    "Blood Bank": "bg-pink-100 text-pink-700 dark:bg-pink-950/40 dark:text-pink-300",
    "Point of Care": "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
    Microbiology: "bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-300",
    Molecular: "bg-indigo-100 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300",
    "Immunology / Protein": "bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300",
    "Endocrinology / Immunoassay": "bg-fuchsia-100 text-fuchsia-700 dark:bg-fuchsia-950/40 dark:text-fuchsia-300",
    "Toxicology / TDM": "bg-rose-100 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300",
    ESR: "bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
    "Fecal Testing": "bg-lime-100 text-lime-700 dark:bg-lime-950/40 dark:text-lime-300",
    "Manual Procedures": "bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300",
  };
  return map[category] ?? "bg-muted text-muted-foreground";
}

// Detects blood bank compatibility tests that are HIGH complexity per
// 42 CFR 493.17 (transfusion services). The complexity itself is set
// correctly in the data; this helper exists so the badge can show an
// asterisk + tooltip explaining the "for transfusion" qualifier, since
// the same test would be MODERATE in a hypothetical non-transfusion
// context. Mirrored in VeritaMapMapPage.tsx.
const TRANSFUSION_COMPAT_PATTERN = /(^ABO\b|^Rh\b|^Antibody [Ss]creen|^Antibody [Ss]creening|^Antibody [Ii]dentification|[Cc]rossmatch|^DAT\b|[Dd]irect [Aa]ntiglobulin|[Ii]ndirect [Aa]ntiglobulin|^Phenotyping|^Immediate [Ss]pin)/;
const BLOOD_BANK_SPECIALTIES = new Set(["Blood Bank", "Immunohematology"]);
function isTransfusionCompatibilityTest(analyte: string, specialty: string): boolean {
  if (!BLOOD_BANK_SPECIALTIES.has(specialty)) return false;
  return TRANSFUSION_COMPAT_PATTERN.test(analyte);
}
const TRANSFUSION_NOTE = "Classified HIGH complexity when used for transfusion services (the dominant use case in clinical labs). Per 42 CFR 493.17.";

function getComplexityBadge(complexity: Complexity, analyte?: string, specialty?: string) {
  const isCompat = analyte && specialty && isTransfusionCompatibilityTest(analyte, specialty);
  const title = isCompat ? TRANSFUSION_NOTE : undefined;
  const asterisk = isCompat ? <sup className="ml-0.5">*</sup> : null;
  if (complexity === "WAIVED")
    return (
      <Badge title={title} className="text-[10px] px-1.5 py-0 bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border-0">
        WAIVED{asterisk}
      </Badge>
    );
  if (complexity === "HIGH")
    return (
      <Badge title={title} className="text-[10px] px-1.5 py-0 bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-300 border-0">
        HIGH{asterisk}
      </Badge>
    );
  return (
    <Badge title={title} className="text-[10px] px-1.5 py-0 bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border-0">
      MODERATE{asterisk}
    </Badge>
  );
}

function getSpecialtyColor(specialty: string): string {
  const map: Record<string, string> = {
    "General Chemistry": "text-blue-600 dark:text-blue-400",
    "General Immunology": "text-purple-600 dark:text-purple-400",
    Hematology: "text-red-600 dark:text-red-400",
    Endocrinology: "text-violet-600 dark:text-violet-400",
    Toxicology: "text-orange-600 dark:text-orange-400",
    Immunohematology: "text-pink-600 dark:text-pink-400",
    Urinalysis: "text-yellow-600 dark:text-yellow-400",
    Coagulation: "text-orange-500 dark:text-orange-300",
    "Blood Gas": "text-sky-600 dark:text-sky-400",
    Microbiology: "text-green-600 dark:text-green-400",
    "Routine Chemistry": "text-blue-600 dark:text-blue-400",
  };
  return map[specialty] ?? "text-muted-foreground";
}

function isCustomInstrument(instrumentName: string): boolean {
  return !INSTRUMENT_DATA[instrumentName];
}

// A short distinguisher beyond the model name so duplicate analyzers are
// tellable apart in the header and the Copy-From dropdown (COPC feedback
// 2026-07-29: with two of the same analyzer, the model alone forced a
// trial-and-error guess when copying a backup). Nickname preferred, else the
// serial number, else empty (single-instrument labs show nothing extra).
function instrumentTag(nickname?: string | null, serial?: string | null): string {
  const n = (nickname || "").trim();
  if (n) return n;
  const s = (serial || "").trim();
  return s ? `SN ${s}` : "";
}

// ── Step indicator ─────────────────────────────────────────────────────────────

const ROLE_ORDER: Role[] = ["Primary", "Backup", "Satellite", "POC"];

const ROLE_DESCRIPTIONS: Record<Role, string> = {
  Primary:   "Select the tests your primary analyzers run.",
  Backup:    "Copy from your primary instruments and deactivate any tests not run on backup.",
  Satellite: "Configure satellite analyzers - typically a smaller test menu.",
  POC:       "Configure point-of-care devices and their test menus.",
};

function StepIndicator({
  step,
  roleGroups,
  currentRole,
}: {
  step: 1 | 2;
  roleGroups?: Role[];
  currentRole?: Role;
}) {
  return (
    <div className="flex items-center gap-2 mb-1 flex-wrap">
      {/* Step 1 */}
      <div className="flex items-center gap-1.5">
        <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold ${
          step >= 1 ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
        }`}>1</div>
        <span className={`text-xs font-medium ${step === 1 ? "text-foreground" : "text-muted-foreground"}`}>
          Add Instruments
        </span>
      </div>
      <ChevronRight size={12} className="text-muted-foreground" />
      {/* Step 2 role sub-steps */}
      {step === 2 && roleGroups && roleGroups.length > 0 ? (
        roleGroups.map((r, i) => (
          <div key={r} className="flex items-center gap-1.5">
            {i > 0 && <ChevronRight size={12} className="text-muted-foreground" />}
            <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold ${
              r === currentRole ? "bg-primary text-primary-foreground" :
              ROLE_ORDER.indexOf(r) < ROLE_ORDER.indexOf(currentRole!) ? "bg-primary/40 text-primary-foreground" :
              "bg-muted text-muted-foreground"
            }`}>{i + 2}</div>
            <span className={`text-xs font-medium ${r === currentRole ? "text-foreground" : "text-muted-foreground"}`}>
              {r} Instruments
            </span>
          </div>
        ))
      ) : (
        <div className="flex items-center gap-1.5">
          <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold ${
            step >= 2 ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
          }`}>2</div>
          <span className={`text-xs font-medium ${step === 2 ? "text-foreground" : "text-muted-foreground"}`}>
            Select Tests
          </span>
        </div>
      )}
    </div>
  );
}

// ── RoleBadge ─────────────────────────────────────────────────────────────────

function RoleBadge({ role }: { role: Role }) {
  return (
    <span
      className={`inline-flex items-center text-[10px] font-semibold px-1.5 py-0.5 rounded border ${ROLE_STYLES[role]}`}
    >
      {role}
    </span>
  );
}

// ── Add Custom Test Dialog ───────────────────────────────────────────────────

function AddCustomTestDialog({
  open,
  onOpenChange,
  onAdd,
  defaultSpecialty = "General Chemistry",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdd: (test: TestToggle) => void;
  defaultSpecialty?: string;
}) {
  const [testName, setTestName] = useState("");
  const [specialty, setSpecialty] = useState(defaultSpecialty);
  // BUG-071 (2026-10-27): complexity is lab-stated only and never defaulted (CLAUDE.md VeritaMap rules; the 7/16
  // CLINITEK incident). The dialog used to start on MODERATE, so saving without choosing recorded MODERATE.
  const [complexity, setComplexity] = useState<Complexity | "">("");

  function handleSubmit() {
    if (!testName.trim() || !complexity) return;
    onAdd({
      analyte: testName.trim(),
      specialty,
      complexity,
      active: true,
      isCustom: true,
    });
    setTestName("");
    setSpecialty(defaultSpecialty);
    setComplexity("");
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Plus size={16} className="text-primary" /> Add Custom Test
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <label className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1 block">
              Test Name *
            </label>
            <Input
              className="h-9 text-sm"
              placeholder='e.g. "SARS-CoV-2 EUA", "Lab-developed Toxicology Panel"'
              value={testName}
              onChange={(e) => setTestName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") handleSubmit(); }}
            />
          </div>
          <div>
            <label className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1 block">
              Specialty
            </label>
            <Select value={specialty} onValueChange={setSpecialty}>
              <SelectTrigger className="h-9 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-h-72">
                {CUSTOM_TEST_SPECIALTIES.map((s) => (
                  <SelectItem key={s} value={s} className="text-sm">{s}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <label className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1 block">
              Complexity *
            </label>
            <Select value={complexity} onValueChange={(v) => setComplexity(v as Complexity)}>
              <SelectTrigger className="h-9 text-sm" data-testid="custom-test-complexity">
                <SelectValue placeholder="Select the complexity on your CLIA certificate" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="WAIVED" className="text-sm">WAIVED</SelectItem>
                <SelectItem value="MODERATE" className="text-sm">MODERATE</SelectItem>
                <SelectItem value="HIGH" className="text-sm">HIGH</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="flex justify-end gap-2 mt-3">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            className="bg-primary hover:bg-primary/90 text-primary-foreground"
            disabled={!testName.trim() || !complexity}
            onClick={handleSubmit}
            data-testid="custom-test-add"
          >
            <Plus size={14} className="mr-1" /> Add Test
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Edit Instrument Dialog ───────────────────────────────────────────────────

interface EditInstrumentDialogProps {
  instrument: InstrumentEntry;
  mapId: string;
  onSaved: () => void;
}

function EditInstrumentDialog({ instrument, mapId, onSaved }: EditInstrumentDialogProps) {
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState<Role>(instrument.role);
  const [category, setCategory] = useState(instrument.category || "");
  const [serial, setSerial] = useState(instrument.serial_number || "");
  const [nickname, setNickname] = useState(instrument.nickname || "");

  const queryClient = useQueryClient();
  const { toast } = useToast();
  const activeLabId = useActiveLabId();
  const mapApiBase = activeLabId
    ? `/api/labs/${activeLabId}/veritamap/maps/${mapId}`
    : `/api/veritamap/maps/${mapId}`;

  const fdaInstr = INSTRUMENT_DATA[instrument.instrument_name];
  const vendor = fdaInstr?.vendor || "";

  const editMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`${API_BASE}${mapApiBase}/instruments/${instrument.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          instrument_name: instrument.instrument_name,
          role,
          category,
          serial_number: serial.trim() || null,
          nickname: nickname.trim() || null,
        }),
      });
      if (!res.ok) throw new Error("Failed to update instrument");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [`${mapApiBase}`] });
      queryClient.invalidateQueries({ queryKey: [`${mapApiBase}/instruments`] });
      toast({ title: "Instrument updated" });
      onSaved();
      setOpen(false);
    },
    onError: () => {
      toast({ title: "Failed to update instrument", variant: "destructive" });
    },
  });

  const handleOpen = (val: boolean) => {
    if (val) {
      setRole(instrument.role);
      setCategory(instrument.category || "");
      setSerial(instrument.serial_number || "");
      setNickname(instrument.nickname || "");
    }
    setOpen(val);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" className="h-7 w-7" title="Edit instrument">
          <Pencil className="h-4 w-4" />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit Instrument</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          {/* Locked: Instrument model */}
          <div className="space-y-1">
            <Label>Instrument Model</Label>
            <Input
              value={instrument.instrument_name}
              disabled
              className="bg-muted cursor-not-allowed"
            />
          </div>
          {/* Locked: Vendor */}
          {vendor && (
            <div className="space-y-1">
              <Label>Vendor</Label>
              <Input
                value={vendor}
                disabled
                className="bg-muted cursor-not-allowed"
              />
            </div>
          )}
          <p className="text-[10px] text-muted-foreground">
            Model and vendor cannot be changed. Delete and re-add to change instrument type.
          </p>
          {/* Editable: Nickname */}
          <div className="space-y-1">
            <Label htmlFor="edit-inst-nickname">Nickname (optional)</Label>
            <Input
              id="edit-inst-nickname"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              placeholder="e.g. 'Bonnie'"
            />
            <p className="text-[10px] text-muted-foreground">Used to distinguish identical instruments, e.g. "Bonnie" and "Clyde".</p>
          </div>
          {/* Editable: Serial Number */}
          <div className="space-y-1">
            <Label htmlFor="edit-inst-serial">Serial Number (optional)</Label>
            <Input
              id="edit-inst-serial"
              value={serial}
              onChange={(e) => setSerial(e.target.value)}
              placeholder="e.g. SN-2024-00142"
            />
          </div>
          {/* Editable: Role */}
          <div className="space-y-1">
            <Label htmlFor="edit-inst-role">Role</Label>
            <Select value={role} onValueChange={(v) => setRole(v as Role)}>
              <SelectTrigger id="edit-inst-role">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROLES.map((r) => (
                  <SelectItem key={r} value={r}>{r}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {/* Editable: Department/Section */}
          <div className="space-y-1">
            <Label htmlFor="edit-inst-category">Department / Section</Label>
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger id="edit-inst-category">
                <SelectValue placeholder="Select department..." />
              </SelectTrigger>
              <SelectContent className="max-h-72">
                {CATEGORY_ORDER.map((dept) => (
                  <SelectItem key={dept} value={dept}>{dept}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
          <Button
            onClick={() => editMutation.mutate()}
            disabled={editMutation.isPending}
          >
            {editMutation.isPending ? "Saving..." : "Save Changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Instrument section for Step 2 ─────────────────────────────────────────────

function InstrumentTestSection({
  instrument,
  tests,
  mapId,
  onToggle,
  onSelectAll,
  onDeselectAll,
  onAddCustomTest,
  otherInstruments,
  onCopyFrom,
  isCopying,
}: {
  instrument: InstrumentEntry;
  tests: TestToggle[];
  mapId: string;
  onToggle: (analyte: string) => void;
  onSelectAll: () => void;
  onDeselectAll: () => void;
  onAddCustomTest: (test: TestToggle) => void;
  otherInstruments: Array<{id: number, instrument_name: string, testCount: number, nickname?: string | null, serial_number?: string | null}>;
  onCopyFrom: (sourceInstId: number) => void;
  isCopying: boolean;
  roleContext?: Role;
}) {
  const [expanded, setExpanded] = useState(true);
  const [search, setSearch] = useState("");
  const [customTestOpen, setCustomTestOpen] = useState(false);
  const [copyFromOpen, setCopyFromOpen] = useState(false);
  const [copySourceId, setCopySourceId] = useState<number | ''>(otherInstruments[0]?.id ?? '');

  const isChemistry = instrument.category === "Chemistry";
  const isCustom = isCustomInstrument(instrument.instrument_name);
  const instTag = instrumentTag(instrument.nickname, instrument.serial_number);

  const filtered = useMemo(() => {
    if (!search.trim()) return tests;
    const q = search.toLowerCase();
    return tests
      .filter(
        (t) =>
          t.analyte.toLowerCase().includes(q) ||
          t.specialty.toLowerCase().includes(q)
      )
      .sort((a, b) => a.analyte.localeCompare(b.analyte));
  }, [tests, search]);

  const activeCount = tests.filter((t) => t.active).length;

  // Group by specialty, sort tests alphabetically within each group
  const bySpecialty = useMemo(() => {
    const grouped: Record<string, TestToggle[]> = {};
    for (const t of filtered) {
      if (!grouped[t.specialty]) grouped[t.specialty] = [];
      grouped[t.specialty].push(t);
    }
    for (const key of Object.keys(grouped)) {
      grouped[key].sort((a, b) => a.analyte.localeCompare(b.analyte));
    }
    return grouped;
  }, [filtered]);

  return (
    <Card className="overflow-hidden">
      {/* Section header */}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center justify-between px-4 py-3 hover:bg-muted/30 transition-colors"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <ChevronDown
            size={14}
            className={`shrink-0 text-muted-foreground transition-transform ${
              expanded ? "" : "-rotate-90"
            }`}
          />
          <span className="font-semibold text-sm truncate">{instrument.instrument_name}</span>
          {instTag && (
            <span className="text-xs text-muted-foreground truncate shrink-0" title="Assigned name / serial">
              · {instTag}
            </span>
          )}
          <RoleBadge role={instrument.role} />
          <Badge className={`text-[10px] px-1.5 py-0 border-0 ${getCategoryColor(instrument.category)}`}>
            {instrument.category}
          </Badge>
          {isCustom && (
            <Badge className="text-[10px] px-1.5 py-0 border-0 bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400">
              Other
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0 ml-3">
          <span className="text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{activeCount}</span>/{tests.length} active
          </span>
          <span onClick={(e) => e.stopPropagation()} className="flex items-center gap-1">
            <AssignStaffButton instrument={{ id: instrument.id, name: instTag ? `${instrument.instrument_name} (${instTag})` : instrument.instrument_name }} testId={`map-assign-staff-${instrument.id}`} className="h-7 text-xs px-2" />
            <EditInstrumentDialog instrument={instrument} mapId={mapId} onSaved={() => {}} />
          </span>
        </div>
      </button>

      {expanded && (
        <CardContent className="p-0 border-t border-border">
          {/* Controls */}
          <div className="flex items-center gap-2 px-4 py-2.5 bg-muted/30 border-b border-border">
            <div className="relative flex-1 max-w-xs">
              <Search
                size={12}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                placeholder="Search tests…"
                className="pl-7 h-7 text-xs"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-xs px-2"
              onClick={onSelectAll}
            >
              Select All
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-xs px-2"
              onClick={onDeselectAll}
            >
              Deselect All
            </Button>
            {otherInstruments.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs px-2"
                onClick={(e) => { e.stopPropagation(); setCopyFromOpen((v) => !v); }}
              >
                Copy test menu from...
              </Button>
            )}
          </div>

          {/* Copy-from inline dialog */}
          {copyFromOpen && otherInstruments.length > 0 && (
            <div className="px-4 py-3 bg-blue-50 dark:bg-blue-950/20 border-b border-blue-200 dark:border-blue-800">
              <p className="text-xs text-blue-700 dark:text-blue-300 mb-2 font-medium">
                Copy tests from another instrument (merge only, existing tests kept):
              </p>
              <div className="flex items-center gap-2 flex-wrap">
                <select
                  value={copySourceId}
                  onChange={e => setCopySourceId(Number(e.target.value))}
                  className="text-sm border border-blue-300 rounded-lg px-3 py-1.5 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {otherInstruments.map(inst => {
                    const t = instrumentTag(inst.nickname, inst.serial_number);
                    return (
                      <option key={inst.id} value={inst.id}>
                        {inst.instrument_name}{t ? ` · ${t}` : ''}{inst.testCount ? ` (${inst.testCount} tests)` : ''}
                      </option>
                    );
                  })}
                </select>
                <Button
                  type="button"
                  size="sm"
                  className="h-8 text-xs bg-blue-600 hover:bg-blue-700 text-white"
                  disabled={isCopying || !copySourceId}
                  onClick={() => { if (copySourceId) { onCopyFrom(Number(copySourceId)); setCopyFromOpen(false); } }}
                >
                  {isCopying ? 'Copying...' : 'Copy (merge)'}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 text-xs"
                  onClick={() => setCopyFromOpen(false)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}

          {/* Copy-from banner: shown only when instrument has NO tests at all (not just all-deactivated) */}
          {tests.length === 0 && otherInstruments.length > 0 && !copyFromOpen && (
            <div className="mx-4 mt-3 mb-1 bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-800 rounded-xl p-4">
              <p className="text-sm font-semibold text-blue-900 dark:text-blue-100 mb-1">
                This instrument has no tests yet.
              </p>
              <p className="text-xs text-blue-700 dark:text-blue-300 mb-3">
                Copy a test menu from another instrument as a starting point, then adjust as needed.
              </p>
              <div className="flex items-center gap-2 flex-wrap">
                <select
                  value={copySourceId}
                  onChange={e => setCopySourceId(Number(e.target.value))}
                  className="text-sm border border-blue-300 rounded-lg px-3 py-1.5 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {otherInstruments.map(inst => {
                    const t = instrumentTag(inst.nickname, inst.serial_number);
                    return (
                      <option key={inst.id} value={inst.id}>
                        {inst.instrument_name}{t ? ` · ${t}` : ''}{inst.testCount ? ` (${inst.testCount} tests)` : ''}
                      </option>
                    );
                  })}
                </select>
                <Button
                  type="button"
                  size="sm"
                  className="bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium"
                  disabled={isCopying || !copySourceId}
                  onClick={() => { if (copySourceId) onCopyFrom(Number(copySourceId)); }}
                >
                  {isCopying ? 'Copying...' : 'Copy Test Menu'}
                </Button>
                <span className="text-xs text-blue-600 dark:text-blue-400">or start blank (add tests below)</span>
              </div>
            </div>
          )}

          {/* Empty state for custom instruments with no tests */}
          {isCustom && tests.length === 0 && (
            <div className="text-center py-8 px-4">
              <FlaskConical size={24} className="mx-auto mb-2 opacity-40" />
              <p className="text-sm text-muted-foreground mb-3">
                No pre-defined tests for this custom instrument.
              </p>
              <Button
                type="button"
                size="sm"
                className="bg-primary hover:bg-primary/90 text-primary-foreground"
                onClick={(e) => { e.stopPropagation(); setCustomTestOpen(true); }}
              >
                <Plus size={14} className="mr-1" /> Add Custom Test
              </Button>
            </div>
          )}

          {/* Tests grouped by specialty */}
          {(tests.length > 0 || !isCustom) && (
            <div className="divide-y divide-border">
              {Object.entries(bySpecialty)
                .sort(([a], [b]) => {
                  const orderA = getSpecialtyOrder(a, isChemistry);
                  const orderB = getSpecialtyOrder(b, isChemistry);
                  if (orderA !== orderB) return orderA - orderB;
                  return a.localeCompare(b);
                })
                .map(([specialty, specialtyTests]) => (
                  <div key={specialty}>
                    <div className="px-4 pt-2.5 pb-1">
                      <span className={`text-[10px] font-semibold uppercase tracking-wide ${getSpecialtyColor(specialty)}`}>
                        {specialty}
                      </span>
                      <span className="text-[10px] text-muted-foreground ml-2">
                        ({specialtyTests.filter((t) => t.active).length}/{specialtyTests.length})
                      </span>
                    </div>
                    {specialtyTests.map((test) => (
                      <div
                        key={test.analyte}
                        className={`flex items-center gap-3 px-4 py-2 transition-colors ${
                          !test.active ? "opacity-50 bg-muted/20" : "hover:bg-muted/20"
                        }`}
                      >
                        <Switch
                          checked={test.active}
                          onCheckedChange={() => onToggle(test.analyte)}
                          className="data-[state=checked]:bg-primary shrink-0"
                        />
                        <span className="text-sm font-medium flex-1 min-w-0 truncate">
                          {test.analyte}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {test.isCustom && (
                            <Badge className="text-[10px] px-1.5 py-0 border-0 bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400">
                              Custom
                            </Badge>
                          )}
                          {getComplexityBadge(test.complexity, test.analyte, test.specialty)}
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
            </div>
          )}

          {Object.keys(bySpecialty).length === 0 && tests.length > 0 && (
            <div className="text-center py-8 text-sm text-muted-foreground">
              No tests match "{search}"
            </div>
          )}

          {/* Add Custom Test button — always shown at bottom */}
          <div className="px-4 py-3 border-t border-border bg-muted/20">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={(e) => { e.stopPropagation(); setCustomTestOpen(true); }}
            >
              <Plus size={12} className="mr-1" /> Add Custom Test
            </Button>
          </div>

          {/* EUA/LDT info note */}
          <div className="px-4 py-2.5 bg-muted/10 border-t border-border">
            <p className="text-[11px] text-muted-foreground flex items-start gap-1.5">
              <Info size={12} className="shrink-0 mt-0.5" />
              Running an EUA test or lab-developed test (LDT) not listed above? Use 'Add Custom Test' to include it in your compliance map.
            </p>
          </div>
        </CardContent>
      )}

      <AddCustomTestDialog
        open={customTestOpen}
        onOpenChange={setCustomTestOpen}
        onAdd={onAddCustomTest}
        defaultSpecialty={instrument.category === "Histology" ? "Histopathology" : instrument.category === "Genetics" ? "Genetics" : undefined}
      />
    </Card>
  );
}

// ── Request-an-Instrument dialog ────────────────────────────────────────────
//
// Surfaced when a user cannot find their instrument in the picker. Submits
// a structured request to /api/veritamap/instrument-requests which fires
// an email to info@veritaslabservices.com for review. The instrument the
// user typed pre-fills the form so they do not have to retype.
function RequestInstrumentDialog({
  open, onOpenChange, prefilledName,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  prefilledName?: string;
}) {
  const { toast } = useToast();
  const [instrumentName, setInstrumentName] = useState(prefilledName || "");
  const [vendor, setVendor] = useState("");
  const [categorySuggestion, setCategorySuggestion] = useState("");
  const [exampleAnalytes, setExampleAnalytes] = useState("");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open && prefilledName) setInstrumentName(prefilledName);
  }, [open, prefilledName]);

  const reset = () => {
    setInstrumentName(prefilledName || "");
    setVendor("");
    setCategorySuggestion("");
    setExampleAnalytes("");
    setNotes("");
  };

  const submit = async () => {
    if (!instrumentName.trim()) {
      toast({ title: "Instrument name required", variant: "destructive" });
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(`${API_BASE}/api/veritamap/instrument-requests`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          instrument_name: instrumentName.trim(),
          vendor: vendor.trim() || undefined,
          category_suggestion: categorySuggestion.trim() || undefined,
          example_analytes: exampleAnalytes.trim() || undefined,
          notes: notes.trim() || undefined,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: "Could not submit request", description: err.error || `HTTP ${res.status}`, variant: "destructive" });
        return;
      }
      const body = await res.json();
      if (body.deduped) {
        toast({ title: "Already submitted recently", description: "Your earlier request is in the review queue." });
      } else {
        toast({
          title: "Request received",
          description: "We'll review and respond by email. In the meantime, use 'Add it manually' to keep building your map.",
        });
      }
      reset();
      onOpenChange(false);
    } catch {
      toast({ title: "Could not submit request", description: "Network error", variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Request an instrument</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <p className="text-xs text-muted-foreground">
            Can't find your instrument? Tell us about it and we'll add it to the library.
            We typically review and respond within one business day. In the meantime, you
            can use "Add it manually" to keep building your map.
          </p>
          <div className="space-y-1">
            <Label htmlFor="req-instrument-name">Instrument name <span className="text-red-500">*</span></Label>
            <Input
              id="req-instrument-name"
              value={instrumentName}
              onChange={(e) => setInstrumentName(e.target.value)}
              placeholder="e.g., MEDTOX PROFILE II-A"
              data-testid="request-instrument-name"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="req-vendor">Vendor</Label>
            <Input
              id="req-vendor"
              value={vendor}
              onChange={(e) => setVendor(e.target.value)}
              placeholder="e.g., MEDTOX, Labcorp"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="req-category">Category</Label>
            <Input
              id="req-category"
              value={categorySuggestion}
              onChange={(e) => setCategorySuggestion(e.target.value)}
              placeholder="e.g., Chemistry, Microbiology, Toxicology"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="req-analytes">Example analytes (optional)</Label>
            <Input
              id="req-analytes"
              value={exampleAnalytes}
              onChange={(e) => setExampleAnalytes(e.target.value)}
              placeholder="comma-separated, e.g., Glucose, Sodium, Potassium"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="req-notes">Notes (optional)</Label>
            <Input
              id="req-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="anything else we should know"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={submitting}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={submitting} data-testid="request-instrument-submit">
            {submitting ? "Submitting..." : "Submit request"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export default function VeritaMapBuildPage() {
  // Mounted from BOTH legacy /veritamap-app/:id/build and lab-scoped
  // /labs/:labId/veritamap-app/:id/build (see App.tsx Phase 3.3b).
  // Match both patterns so mapId resolves correctly on either URL.
  const [, legacyParams] = useRoute("/veritamap-app/:id/build");
  const [, labScopedParams] = useRoute("/labs/:labId/veritamap-app/:id/build");
  const mapId = labScopedParams?.id ?? legacyParams?.id;
  const activeLabId = useActiveLabId();
  // Multi-Lab Tier 2: when on /labs/:labId/veritamap-app/:id/build, route
  // every sub-resource fetch + mutation through the lab-scoped variant so
  // a stale URL from another lab the user is a member of returns 404.
  const mapApiBase = activeLabId
    ? `/api/labs/${activeLabId}/veritamap/maps/${mapId}`
    : `/api/veritamap/maps/${mapId}`;
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const qc = useQueryClient();
  const readOnly = useIsReadOnly('veritamap');

  const [step, setStep] = useState<1 | 2>(1);
  const [currentRole, setCurrentRole] = useState<Role>("Primary");

  // Step 1 state — 3-step cascade
  const [selectedDepartment, setSelectedDepartment] = useState<string>("");
  const [selectedVendor, setSelectedVendor] = useState<string>("");
  const [instrumentName, setInstrumentName] = useState<string>("");
  const [manualEntry, setManualEntry] = useState(false);
  const [manualInstrumentName, setManualInstrumentName] = useState("");
  // Type-to-search instrument picker over the whole catalog, ungated by the
  // department/vendor cascade. Fixes the "my analyzer isn't a dropdown option"
  // trap that sent users to Other/Not Listed with an empty test menu.
  const [instrumentSearch, setInstrumentSearch] = useState("");
  const [pickedInstrument, setPickedInstrument] = useState("");
  // Request-an-Instrument dialog. Prefills with whatever the user has
  // already typed (custom write-in or manual entry) so they don't retype.
  const [requestModalOpen, setRequestModalOpen] = useState(false);
  const [role, setRole] = useState<Role>("Primary");
  const [serialNumber, setSerialNumber] = useState("");
  const [instrumentNickname, setInstrumentNickname] = useState("");

  // "Other" write-in state for cascade
  const [customDepartment, setCustomDepartment] = useState("");
  const [customVendor, setCustomVendor] = useState("");
  const [customInstrument, setCustomInstrument] = useState("");

  // Step 2 state: map from instId → test toggles
  const [testsByInstrument, setTestsByInstrument] = useState<
    Record<number, TestToggle[]>
  >({});

  // Freemium limits
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [upgradeMessage, setUpgradeMessage] = useState("");

  const { data: limits } = useQuery<{
    isFree: boolean;
    instrumentCount: number;
    analyteCount: number;
    instrumentLimit: number | null;
    analyteLimit: number | null;
  }>({
    queryKey: [`${mapApiBase}/limits`],
    enabled: !!mapId,
    queryFn: async () => {
      const res = await fetch(`${API_BASE}${mapApiBase}/limits`, { headers: authHeaders() });
      if (!res.ok) return { isFree: false, instrumentCount: 0, analyteCount: 0, instrumentLimit: null, analyteLimit: null };
      return res.json();
    },
  });

  // Fetch existing instruments
  const instrumentsQuery = useQuery<
    InstrumentEntry[]
  >({
    queryKey: [`${mapApiBase}/instruments`],
    enabled: !!mapId,
    // Read on every open: useFreshRecord below waits for a read made after the page opened, and with the
    // global staleTime Infinity a cached menu that no save had marked stale would never be read again.
    refetchOnMount: "always",
    queryFn: async () => {
      const res = await fetch(
        `${API_BASE}${mapApiBase}/instruments`,
        { headers: authHeaders() }
      );
      if (!res.ok) return [];
      return res.json();
    },
  });
  const { data: instruments = [], isLoading: loadingInstruments } = instrumentsQuery;
  // The test toggles fill only from a read made after this page opened (Sampson 2026-11-11, the stale-reopen
  // class). The key re-reads on every open, but the cached copy came first: reopened within 5 minutes of an
  // autosave, the toggles filled from the menu as it was before, and the next autosave wrote that back.
  const freshInstruments = useFreshRecord(instrumentsQuery);

  // Compute which role groups are present (in order), used for step navigation
  const presentRoleGroups = useMemo(() =>
    ROLE_ORDER.filter(r => instruments.some(i => i.role === r)),
    [instruments]
  );

  // Instruments for the current role step
  const currentRoleInstruments = useMemo(() =>
    instruments.filter(i => i.role === currentRole),
    [instruments, currentRole]
  );

  // When entering step 2, start at the first present role group
  const enterStep2 = () => {
    const firstRole = presentRoleGroups[0] ?? "Primary";
    setCurrentRole(firstRole);
    setStep(2);
  };

  // Advance to next role group, or save if last
  const advanceRole = () => {
    const idx = presentRoleGroups.indexOf(currentRole);
    if (idx < presentRoleGroups.length - 1) {
      setCurrentRole(presentRoleGroups[idx + 1]);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      saveAllMutation.mutate();
    }
  };

  const isLastRoleGroup = presentRoleGroups.indexOf(currentRole) === presentRoleGroups.length - 1;

  // Initialize test toggles when instruments load or change
  useEffect(() => {
    if (!freshInstruments?.length) return;
    setTestsByInstrument((prev) => {
      const next = { ...prev };
      for (const instr of freshInstruments) {
        if (!next[instr.id]) {
          // If the API returned saved tests for this instrument, use them
          if (instr.tests && instr.tests.length > 0) {
            const savedAnalytes = new Set(instr.tests.map((t) => t.analyte));
            const fdaInstr = INSTRUMENT_DATA[instr.instrument_name];
            // Start with saved tests (preserving their active state)
            const toggles: TestToggle[] = instr.tests.map((t) => ({
              analyte: t.analyte,
              specialty: t.specialty,
              complexity: t.complexity as Complexity,
              active: Boolean(t.active),
              isCustom: fdaInstr ? !fdaInstr.tests[t.analyte] : true,
            }));
            // Add any FDA tests not yet saved (as inactive) so the full menu is shown
            if (fdaInstr) {
              for (const [analyte, info] of Object.entries(fdaInstr.tests)) {
                if (!savedAnalytes.has(analyte)) {
                  toggles.push({
                    analyte,
                    specialty: info.specialty,
                    complexity: info.complexity as Complexity,
                    active: false,
                  });
                }
              }
            }
            next[instr.id] = toggles;
          } else {
            // No saved tests: initialize from FDA data (new instrument)
            const fdaInstr = INSTRUMENT_DATA[instr.instrument_name];
            if (fdaInstr) {
              next[instr.id] = Object.entries(fdaInstr.tests).map(
                ([analyte, info]) => ({
                  analyte,
                  specialty: info.specialty,
                  complexity: info.complexity as Complexity,
                  active: true,
                })
              );
            } else {
              next[instr.id] = [];
            }
          }
        }
      }
      return next;
    });
  }, [freshInstruments]);

  // Determine effective instrument name based on cascade state
  const isOtherDepartment = selectedDepartment === OTHER_DEPARTMENT_VALUE;
  const isOtherVendor = selectedVendor === OTHER_VENDOR_VALUE;
  const isOtherInstrument = instrumentName === OTHER_INSTRUMENT_VALUE;

  const effectiveInstrumentName = pickedInstrument
    ? pickedInstrument
    : manualEntry
    ? manualInstrumentName.trim()
    : isOtherDepartment
      ? [customVendor.trim(), customInstrument.trim()].filter(Boolean).join(" ")
      : isOtherVendor
        // Combine vendor + instrument so "DC" + "Cube" becomes "DC Cube"
        ? [customVendor.trim(), customInstrument.trim()].filter(Boolean).join(" ")
        : isOtherInstrument
          ? customInstrument.trim()
          : instrumentName;

  const effectiveCategory = pickedInstrument
    ? (INSTRUMENT_DATA[pickedInstrument]?.category ?? "Unknown")
    : isOtherDepartment
    ? customDepartment.trim()
    : selectedDepartment || "Unknown";

  // Add instrument mutation
  const addInstrumentMutation = useMutation({
    mutationFn: async () => {
      const name = effectiveInstrumentName;
      const fdaInstr = INSTRUMENT_DATA[name];
      const category = fdaInstr?.category ?? effectiveCategory;
      const res = await fetch(
        `${API_BASE}${mapApiBase}/instruments`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", ...authHeaders() },
          body: JSON.stringify({
            instrument_name: name,
            role,
            category,
            serial_number: serialNumber.trim() || null,
            nickname: instrumentNickname.trim() || null,
          }),
        }
      );
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.limitReached) {
          throw Object.assign(new Error(data.error), { limitReached: true, type: data.type, limit: data.limit });
        }
        throw new Error(data?.error || "Failed to add instrument");
      }
      return res.json() as Promise<InstrumentEntry>;
    },
    onSuccess: (newInstr) => {
      qc.invalidateQueries({
        queryKey: [`${mapApiBase}/instruments`],
      });
      qc.invalidateQueries({ queryKey: [`${mapApiBase}/limits`] });
      setPickedInstrument("");
      setInstrumentSearch("");
      setInstrumentName("");
      setSelectedVendor("");
      setManualInstrumentName("");
      setManualEntry(false);
      setCustomDepartment("");
      setCustomVendor("");
      setCustomInstrument("");
      setSerialNumber("");
      setInstrumentNickname("");
      // Initialize tests for new instrument
      const fdaInstr = INSTRUMENT_DATA[newInstr.instrument_name];
      if (fdaInstr) {
        setTestsByInstrument((prev) => ({
          ...prev,
          [newInstr.id]: Object.entries(fdaInstr.tests).map(
            ([analyte, info]) => ({
              analyte,
              specialty: info.specialty,
              complexity: info.complexity as Complexity,
              active: true,
            })
          ),
        }));
      } else {
        // Custom instrument — no FDA tests, start empty
        setTestsByInstrument((prev) => ({
          ...prev,
          [newInstr.id]: [],
        }));
      }
      toast({ title: "Instrument added" });
    },
    onError: (err: any) => {
      if (err.limitReached) {
        setUpgradeMessage(`You've reached the free plan limit of ${err.limit} ${err.type}. Upgrade to VeritaMap® for unlimited instruments, analytes, and full intelligence features.`);
        setUpgradeOpen(true);
      } else {
        toast({ title: "Error", description: err.message, variant: "destructive" });
      }
    },
  });

  // Delete instrument mutation
  const deleteInstrumentMutation = useMutation({
    mutationFn: async (instId: number) => {
      const res = await fetch(
        `${API_BASE}${mapApiBase}/instruments/${instId}`,
        { method: "DELETE", headers: authHeaders() }
      );
      if (!res.ok) throw new Error("Failed to delete instrument");
    },
    onSuccess: (_, instId) => {
      qc.invalidateQueries({
        queryKey: [`${mapApiBase}/instruments`],
      });
      qc.invalidateQueries({ queryKey: [`${mapApiBase}/limits`] });
      setTestsByInstrument((prev) => {
        const next = { ...prev };
        delete next[instId];
        return next;
      });
      toast({ title: "Instrument removed" });
    },
    onError: () => {
      toast({ title: "Failed to remove instrument", variant: "destructive" });
    },
  });

  // Copy test menu from another instrument (merge)
  const [isCopying, setIsCopying] = useState(false);

  async function handleCopyFrom(targetInstId: number, sourceInstId: number) {
    if (!mapId) return;
    setIsCopying(true);
    try {
      const res = await fetch(
        `${API_BASE}${mapApiBase}/instruments/${targetInstId}/copy-from/${sourceInstId}`,
        { method: 'POST', headers: authHeaders() }
      );
      const data = await res.json();
      if (!res.ok) {
        toast({ title: 'Copy failed', description: data.error, variant: 'destructive' });
      } else {
        toast({ title: 'Test menu copied', description: data.message });
        // Fetch the updated tests for this instrument directly and apply immediately.
        // Do not rely solely on query invalidation -- the async refetch cycle can leave
        // a window where testsByInstrument[targetInstId] is empty, showing the wrong empty state.
        try {
          const testsRes = await fetch(
            `${API_BASE}${mapApiBase}/instruments`,
            { headers: authHeaders() }
          );
          if (testsRes.ok) {
            const updatedInstruments: any[] = await testsRes.json();
            const updatedInstr = updatedInstruments.find((i: any) => i.id === targetInstId);
            if (updatedInstr?.tests?.length) {
              const fdaInstr = INSTRUMENT_DATA[updatedInstr.instrument_name];
              const toggles: TestToggle[] = updatedInstr.tests.map((t: any) => ({
                analyte: t.analyte,
                specialty: t.specialty,
                complexity: t.complexity as Complexity,
                active: Boolean(t.active),
                isCustom: fdaInstr ? !fdaInstr.tests[t.analyte] : true,
              }));
              setTestsByInstrument(prev => ({ ...prev, [targetInstId]: toggles }));
            }
          }
        } catch {
          // Fallback: clear local state and let the query reload handle it
          setTestsByInstrument((prev) => {
            const next = { ...prev };
            delete next[targetInstId];
            return next;
          });
        }
        // Also invalidate so the instruments query stays in sync
        qc.invalidateQueries({ queryKey: [`${mapApiBase}/instruments`] });
        qc.invalidateQueries({ queryKey: [`${mapApiBase}`] });
      }
    } catch {
      toast({ title: 'Copy failed', description: 'Network error. Please try again.', variant: 'destructive' });
    } finally {
      setIsCopying(false);
    }
  }

  // Save all tests mutation
  const saveAllMutation = useMutation({
    mutationFn: async () => {
      for (const instr of instruments) {
        // Skip instruments where we have no local state - their tests were saved
        // directly to the server (e.g. via Copy Test Menu) and we should not overwrite them
        if (!(instr.id in testsByInstrument)) continue;
        const tests = testsByInstrument[instr.id];
        // Save all tests (active and inactive) so user can re-activate deselected tests later
        const res = await fetch(
          `${API_BASE}${mapApiBase}/instruments/${instr.id}/tests`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json", ...authHeaders() },
            body: JSON.stringify({ tests }),
          }
        );
        if (!res.ok) {
          const data = await res.json().catch(() => null);
          if (data?.limitReached) {
            throw Object.assign(new Error(data.error), { limitReached: true, type: data.type, limit: data.limit });
          }
          throw new Error(data?.error || data?.message || `Failed to save tests for ${instr.instrument_name}`);
        }
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [`${mapApiBase}`] });
      qc.invalidateQueries({ queryKey: [`${mapApiBase}/intelligence`] });
      qc.invalidateQueries({ queryKey: [`${mapApiBase}/instruments`] });
      navigate(activeLabId
        ? `/labs/${activeLabId}/veritamap-app/${mapId}`
        : `/veritamap-app/${mapId}`);
    },
    onError: (err: any) => {
      if (err.limitReached) {
        setUpgradeMessage(`You've reached the free plan limit of ${err.limit} ${err.type}. Upgrade to VeritaMap® for unlimited instruments, analytes, and full intelligence features.`);
        setUpgradeOpen(true);
      } else {
        toast({ title: "Error saving tests", description: err.message, variant: "destructive" });
      }
    },
  });

  // Autosave — debounced 1.5s after the last testsByInstrument change so a
  // user who navigates away mid-flow doesn't lose toggle state. Mirrors the
  // Map-page autosave pattern (VeritaMapMapPage.tsx:1728). Per-instrument
  // PUTs to the same endpoint saveAllMutation uses; idempotent so a manual
  // "Build My Map" click after autosave is a safe no-op + navigate.
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialHydrationRef = useRef(true);
  const [autosaveStatus, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const savedFadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // Skip the first run (hydration from the instruments query). Only
    // user-driven changes after that trigger autosave.
    if (initialHydrationRef.current) {
      if (Object.keys(testsByInstrument).length > 0) initialHydrationRef.current = false;
      return;
    }
    // #84 Phase 3: never autosave for a view-only login (the server refuses).
    if (readOnly) return;
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = setTimeout(async () => {
      if (!mapId) return;
      setAutosaveStatus("saving");
      try {
        for (const instr of instruments) {
          if (!(instr.id in testsByInstrument)) continue;
          const tests = testsByInstrument[instr.id];
          const res = await fetch(
            `${API_BASE}${mapApiBase}/instruments/${instr.id}/tests`,
            {
              method: "PUT",
              headers: { "Content-Type": "application/json", ...authHeaders() },
              body: JSON.stringify({ tests }),
            }
          );
          if (!res.ok) throw new Error(`autosave failed for ${instr.instrument_name}`);
        }
        // The cached menu is now older than the server's. Mark it stale without reading it again here: a read
        // while the page is open would refill nothing (the toggles fill once) but would start another autosave.
        qc.invalidateQueries({ queryKey: [`${mapApiBase}/instruments`], refetchType: "none" });
        qc.invalidateQueries({ queryKey: [`${mapApiBase}`], refetchType: "none" });
        setAutosaveStatus("saved");
        if (savedFadeTimerRef.current) clearTimeout(savedFadeTimerRef.current);
        savedFadeTimerRef.current = setTimeout(() => setAutosaveStatus("idle"), 1500);
      } catch (err: any) {
        console.warn("[veritamap-build autosave]", err?.message || err);
        setAutosaveStatus("error");
      }
    }, 1500);
    return () => {
      if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    };
  }, [testsByInstrument, instruments, mapId]);

  // Clear the fade timer on unmount so it can't fire after the component is gone.
  useEffect(() => () => {
    if (savedFadeTimerRef.current) clearTimeout(savedFadeTimerRef.current);
  }, []);

  // Build cascade lookup: departments → vendors → instruments
  const cascade = useMemo(() => {
    const deptVendorInstr: Record<string, Record<string, string[]>> = {};
    for (const [name, info] of Object.entries(INSTRUMENT_DATA)) {
      const vendor = info.vendor || "Unknown";
      // A few catalog rows carry a compound "A / B" category (e.g.
      // "Chemistry / Immunoassay"); list the instrument under each real
      // department so browsing by discipline surfaces it instead of hiding it
      // behind a phantom compound department.
      const depts = info.category.split("/").map((d) => d.trim()).filter(Boolean);
      for (const dept of depts) {
        if (!deptVendorInstr[dept]) deptVendorInstr[dept] = {};
        if (!deptVendorInstr[dept][vendor]) deptVendorInstr[dept][vendor] = [];
        if (!deptVendorInstr[dept][vendor].includes(name)) deptVendorInstr[dept][vendor].push(name);
      }
    }
    // Sort instrument names within each vendor
    for (const dept of Object.values(deptVendorInstr)) {
      for (const vendor of Object.keys(dept)) {
        dept[vendor].sort();
      }
    }
    return deptVendorInstr;
  }, []);

  // Sorted department list based on CATEGORY_ORDER
  const departments = useMemo(() => {
    const existing = Object.keys(cascade);
    const ordered = CATEGORY_ORDER.filter((c) => existing.includes(c));
    const extra = existing.filter((c) => !CATEGORY_ORDER.includes(c)).sort();
    return [...ordered, ...extra, ...NO_LIBRARY_DEPARTMENTS.filter((c) => !existing.includes(c))];
  }, [cascade]);

  // Vendors filtered by selected department
  const vendorsForDept = useMemo(() => {
    if (!selectedDepartment || isOtherDepartment || !cascade[selectedDepartment]) return [];
    return Object.keys(cascade[selectedDepartment]).sort();
  }, [selectedDepartment, cascade, isOtherDepartment]);

  // Instruments filtered by selected department + vendor
  const instrumentsForVendor = useMemo(() => {
    if (!selectedDepartment || !selectedVendor || isOtherDepartment || isOtherVendor) return [];
    return cascade[selectedDepartment]?.[selectedVendor] ?? [];
  }, [selectedDepartment, selectedVendor, cascade, isOtherDepartment, isOtherVendor]);

  // Global instrument search across the whole catalog (name, vendor, category, aliases).
  // Lets a user type "Atellica" and pick the exact model regardless of how it
  // is filed in the department/vendor cascade. Every word typed must appear in
  // one of those fields, ignoring case, spaces and punctuation, so "CA600",
  // "CA 600", "Sysmex CA-660" and "Sedimat-15" all find their entry (REQ-101).
  const instrumentSearchResults = useMemo(() => {
    const q = instrumentSearch.trim();
    if (q.length < 2) return [] as { name: string; info: FDAInstrument }[];
    const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
    const words = q.split(/\s+/).map(squash).filter(Boolean);
    if (words.length === 0) return [] as { name: string; info: FDAInstrument }[];
    const out: { name: string; info: FDAInstrument }[] = [];
    for (const [name, info] of Object.entries(INSTRUMENT_DATA)) {
      const fields = [name, info.vendor || "", info.category || "", ...(info.aliases || [])].map(squash);
      if (words.every((w) => fields.some((f) => f.includes(w)))) {
        out.push({ name, info });
      }
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out.slice(0, 50);
  }, [instrumentSearch]);

  // Toggle a test for a specific instrument
  function toggleTest(instId: number, analyte: string) {
    setTestsByInstrument((prev) => ({
      ...prev,
      [instId]: (prev[instId] ?? []).map((t) =>
        t.analyte === analyte ? { ...t, active: !t.active } : t
      ),
    }));
  }

  function selectAll(instId: number) {
    setTestsByInstrument((prev) => ({
      ...prev,
      [instId]: (prev[instId] ?? []).map((t) => ({ ...t, active: true })),
    }));
  }

  function deselectAll(instId: number) {
    setTestsByInstrument((prev) => ({
      ...prev,
      [instId]: (prev[instId] ?? []).map((t) => ({ ...t, active: false })),
    }));
  }

  function addCustomTest(instId: number, test: TestToggle) {
    setTestsByInstrument((prev) => ({
      ...prev,
      [instId]: [...(prev[instId] ?? []), test],
    }));
  }

  // Total active tests count across all instruments
  const totalActiveTests = useMemo(() => {
    let count = 0;
    for (const tests of Object.values(testsByInstrument)) {
      count += tests.filter((t) => t.active).length;
    }
    return count;
  }, [testsByInstrument]);

  // Reset cascade fields when department changes
  function handleDepartmentChange(v: string) {
    setPickedInstrument("");
    setInstrumentSearch("");
    setSelectedDepartment(v);
    setSelectedVendor("");
    setInstrumentName("");
    setManualEntry(false);
    setManualInstrumentName("");
    setCustomDepartment("");
    setCustomVendor("");
    setCustomInstrument("");

    if (NO_LIBRARY_DEPARTMENTS.includes(v) && !cascade[v]) {
      setSelectedDepartment(OTHER_DEPARTMENT_VALUE);
      setCustomDepartment(v);
      return;
    }
    if (v === OTHER_DEPARTMENT_VALUE) {
      // "Other" department — skip to free-text
      return;
    }

    // Auto-select vendor if only one option (e.g., Manual Procedures)
    const vendors = cascade[v] ? Object.keys(cascade[v]) : [];
    if (vendors.length === 1) {
      setSelectedVendor(vendors[0]);
    }
    setRole("Primary");
  }

  function handleVendorChange(v: string) {
    setSelectedVendor(v);
    setInstrumentName("");
    setManualEntry(false);
    setManualInstrumentName("");
    setCustomInstrument("");
  }

  function handleInstrumentChange(v: string) {
    setInstrumentName(v);
    setCustomInstrument("");
  }

  // ── Step 1 ────────────────────────────────────────────────────────────────
  // #84 Phase 3: building a map (instruments, tests, complexity) is VeritaMap
  // setup. A view-only login (e.g. a Staff login) gets a plain note and a way
  // back to the map instead of an editor whose every change the server refuses.
  if (readOnly) {
    return (
      <div className="max-w-xl mx-auto px-4 py-16 text-center" data-testid="map-build-view-only">
        <h2 className="text-lg font-semibold mb-2">View only</h2>
        <p className="text-sm text-muted-foreground mb-6">Building or editing a map needs VeritaMap edit access. Ask the lab owner or an admin if you need to change the test menu.</p>
        <Button asChild variant="outline"><Link href={activeLabId ? `/labs/${activeLabId}/veritamap-app${mapId ? `/${mapId}` : ""}` : "/veritamap-app"}>Back to the map</Link></Button>
      </div>
    );
  }

  if (step === 1) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-8">
        {/* Header */}
        <Button
          variant="ghost"
          size="sm"
          asChild
          className="mb-5 -ml-2 text-muted-foreground"
        >
          <Link href={activeLabId ? `/labs/${activeLabId}/veritamap-app` : "/veritamap-app"}>
            <ArrowLeft size={14} className="mr-1" /> Back to Maps
          </Link>
        </Button>

        <StepIndicator step={1} />
        <h1 className="text-2xl font-bold mt-2 mb-1">Step 1: Add Your Instruments</h1>
        <p className="text-sm text-muted-foreground mb-3 max-w-2xl">
          Add every instrument your lab uses for each test, including primary AND backup
          analyzers. Even if two instruments are the same model, add them separately.
        </p>
        {limits?.isFree && (
          <div className="mb-4 flex items-center gap-2 text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-lg px-3 py-2">
            <Lock size={12} />
            <span>Instruments: <span className="font-semibold">{instruments.length}</span>/{limits.instrumentLimit} (free plan). <Link href="/veritamap" className="underline hover:no-underline">Upgrade for unlimited</Link></span>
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

        {/* Add instrument form — 3-step cascade */}
        <Card className="mb-6">
          <CardContent className="p-4">
            <h2 className="text-sm font-semibold mb-3">Add Instrument</h2>

            {/* Fast path: search the whole instrument catalog, ungated by department/vendor */}
            <div className="mb-4">
              <label className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1 block">Find your instrument</label>
              {pickedInstrument ? (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2">
                  <div className="min-w-0">
                    <span className="text-sm font-medium">{pickedInstrument}</span>
                    <span className="ml-2 text-[11px] text-muted-foreground">
                      {INSTRUMENT_DATA[pickedInstrument]?.vendor} · {INSTRUMENT_DATA[pickedInstrument]?.category} · {INSTRUMENT_DATA[pickedInstrument]?.testCount} tests
                    </span>
                  </div>
                  <button
                    type="button"
                    className="text-xs text-muted-foreground hover:text-primary underline underline-offset-2 shrink-0"
                    onClick={() => { setPickedInstrument(""); setInstrumentSearch(""); }}
                  >
                    Change
                  </button>
                </div>
              ) : (
                <div>
                  <div className="relative">
                    <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      className="h-9 text-sm pl-8"
                      placeholder="Type an instrument, e.g. Atellica, XN, cobas…"
                      value={instrumentSearch}
                      onChange={(e) => setInstrumentSearch(e.target.value)}
                    />
                  </div>
                  {instrumentSearch.trim().length >= 2 && (
                    <div className="mt-1 max-h-60 overflow-y-auto rounded-lg border border-border bg-card shadow-sm">
                      {instrumentSearchResults.length === 0 ? (
                        <div className="px-3 py-2 text-xs text-muted-foreground">
                          No match yet. Try the vendor or a shorter model (e.g. "Atellica", "cobas"), browse by department below, or add it manually.
                        </div>
                      ) : (
                        instrumentSearchResults.map(({ name, info }) => (
                          <button
                            key={name}
                            type="button"
                            className="w-full text-left px-3 py-2 hover:bg-muted/60 border-b border-border/50 last:border-b-0"
                            onClick={() => {
                              setPickedInstrument(name);
                              setInstrumentSearch("");
                              setSelectedDepartment("");
                              setSelectedVendor("");
                              setInstrumentName("");
                              setManualEntry(false);
                              setManualInstrumentName("");
                              setCustomDepartment("");
                              setCustomVendor("");
                              setCustomInstrument("");
                            }}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-medium truncate">{name}</span>
                              <span className="text-[10px] text-muted-foreground shrink-0">{info.testCount} tests</span>
                            </div>
                            <span className="text-[11px] text-muted-foreground">{info.vendor} · {info.category}</span>
                            {info.aliases && info.aliases.length > 0 && (
                              <span className="block text-[11px] text-muted-foreground">Also listed as: {info.aliases.join(", ")}</span>
                            )}
                          </button>
                        ))
                      )}
                    </div>
                  )}
                  <p className="text-[11px] text-muted-foreground mt-1.5">Most analyzers are already in the library with their full test menu. Search here first, or browse by department below.</p>
                </div>
              )}
            </div>

            {/* Other Department write-in mode */}
            {pickedInstrument ? (
              <div className="max-w-xs">
                <label className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1 block">Role</label>
                <Select value={role} onValueChange={(v) => setRole(v as Role)}>
                  <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {ROLES.map((r) => (
                      <SelectItem key={r} value={r} className="text-sm">{r}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : isOtherDepartment ? (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {/* Department dropdown showing "Other" */}
                  <div>
                    <label className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1 block">Department</label>
                    <Select value={selectedDepartment} onValueChange={handleDepartmentChange}>
                      <SelectTrigger className="h-9 text-sm">
                        <SelectValue placeholder="Select department…" />
                      </SelectTrigger>
                      <SelectContent className="max-h-72">
                        {departments.map((dept) => (
                          <SelectItem key={dept} value={dept} className="text-sm">{dept}</SelectItem>
                        ))}
                        <SelectItem value={OTHER_DEPARTMENT_VALUE} className="text-sm text-muted-foreground">Other</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {/* Custom department name */}
                  <div>
                    <label className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1 block">Department Name</label>
                    <Input
                      className="h-9 text-sm"
                      placeholder="Type department name…"
                      value={customDepartment}
                      onChange={(e) => setCustomDepartment(e.target.value)}
                    />
                  </div>
                  {/* Custom instrument name */}
                  <div>
                    <label className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1 block">Instrument Name</label>
                    <Input
                      className="h-9 text-sm"
                      placeholder="Type instrument name…"
                      value={customInstrument}
                      onChange={(e) => setCustomInstrument(e.target.value)}
                    />
                  </div>
                  {/* Role select */}
                  <div>
                    <label className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1 block">Role</label>
                    <Select value={role} onValueChange={(v) => setRole(v as Role)}>
                      <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {ROLES.map((r) => (
                          <SelectItem key={r} value={r} className="text-sm">{r}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                {customDepartment.trim().toLowerCase() === "histology" && (
                  <p className="text-[11px] text-muted-foreground flex items-start gap-1.5" data-testid="histology-hint">
                    <Info size={12} className="shrink-0 mt-0.5" />
                    Histology: list what you report here, such as H&amp;E, special stains and frozen sections, at the complexity on your CLIA certificate. Equipment with no reported result of its own, such as tissue processors, cryostats and microscopes, belongs in VeritaMaintain™.
                  </p>
                )}
                <p className="text-[11px] text-muted-foreground flex items-start gap-1.5">
                  <Info size={12} className="shrink-0 mt-0.5" />
                  Heads up: a custom instrument starts with an empty test menu. Most standard analyzers are already in the library, so try the search at the top first. Use this only for EUA tests, laboratory-developed tests (LDTs), or instruments not yet in our database.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {/* Step 1: Department */}
                <div>
                  <label className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1 block">Department</label>
                  <Select value={selectedDepartment} onValueChange={handleDepartmentChange}>
                    <SelectTrigger className="h-9 text-sm">
                      <SelectValue placeholder="Select department…" />
                    </SelectTrigger>
                    <SelectContent className="max-h-72">
                      {departments.map((dept) => (
                        <SelectItem key={dept} value={dept} className="text-sm">{dept}</SelectItem>
                      ))}
                      <SelectItem value={OTHER_DEPARTMENT_VALUE} className="text-sm text-muted-foreground">Other</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {/* Step 2: Vendor (filtered) */}
                <div>
                  <label className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1 block">Vendor</label>
                  {isOtherVendor ? (
                    <Input
                      className="h-9 text-sm"
                      placeholder="Type vendor / manufacturer name…"
                      value={customVendor}
                      onChange={(e) => setCustomVendor(e.target.value)}
                    />
                  ) : (
                    <Select
                      value={selectedVendor}
                      onValueChange={handleVendorChange}
                      disabled={!selectedDepartment || manualEntry}
                    >
                      <SelectTrigger className="h-9 text-sm">
                        <SelectValue placeholder={selectedDepartment ? "Select vendor…" : "Select department first"} />
                      </SelectTrigger>
                      <SelectContent className="max-h-72">
                        {vendorsForDept.map((vendor) => (
                          <SelectItem key={vendor} value={vendor} className="text-sm">{vendor}</SelectItem>
                        ))}
                        {selectedDepartment && (
                          <SelectItem value={OTHER_VENDOR_VALUE} className="text-sm text-muted-foreground">Other / Not Listed</SelectItem>
                        )}
                      </SelectContent>
                    </Select>
                  )}
                </div>

                {/* Step 3: Instrument (filtered) — or manual/other entry */}
                <div>
                  <label className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1 block">Instrument</label>
                  {manualEntry || isOtherVendor || isOtherInstrument ? (
                    <Input
                      className="h-9 text-sm"
                      placeholder="Type instrument name…"
                      value={manualEntry ? manualInstrumentName : customInstrument}
                      onChange={(e) => manualEntry ? setManualInstrumentName(e.target.value) : setCustomInstrument(e.target.value)}
                    />
                  ) : (
                    <Select
                      value={instrumentName}
                      onValueChange={handleInstrumentChange}
                      disabled={!selectedVendor}
                    >
                      <SelectTrigger className="h-9 text-sm">
                        <SelectValue placeholder={selectedVendor ? "Select instrument…" : "Select vendor first"} />
                      </SelectTrigger>
                      <SelectContent className="max-h-72">
                        {instrumentsForVendor.map((name) => (
                          <SelectItem key={name} value={name} className="text-sm">
                            {name}
                            <span className="ml-2 text-[10px] text-muted-foreground">
                              ({INSTRUMENT_DATA[name].testCount} tests)
                            </span>
                          </SelectItem>
                        ))}
                        {selectedVendor && (
                          <SelectItem value={OTHER_INSTRUMENT_VALUE} className="text-sm text-muted-foreground">Other / Not Listed</SelectItem>
                        )}
                      </SelectContent>
                    </Select>
                  )}
                </div>

                {/* Role select */}
                <div>
                  <label className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1 block">Role</label>
                  <Select
                    value={role}
                    onValueChange={(v) => setRole(v as Role)}
                  >
                    <SelectTrigger className="h-9 text-sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ROLES.map((r) => (
                        <SelectItem key={r} value={r} className="text-sm">
                          {r}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}

            {/* Serial Number (optional, always visible) */}
            <div className="max-w-xs mt-3">
              <label className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1 block">Serial Number</label>
              <Input
                className="h-9 text-sm"
                placeholder="e.g. SN-2024-00142"
                value={serialNumber}
                onChange={(e) => setSerialNumber(e.target.value)}
              />
              <p className="text-[10px] text-muted-foreground mt-1">Optional. Used for maintenance records and instrument inventory.</p>
            </div>

            {/* Nickname (optional, always visible) */}
            <div className="max-w-xs mt-3">
              <label className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground mb-1 block">Nickname (optional)</label>
              <Input
                className="h-9 text-sm"
                placeholder="e.g. 'Bonnie'"
                value={instrumentNickname}
                onChange={(e) => setInstrumentNickname(e.target.value)}
              />
              <p className="text-[10px] text-muted-foreground mt-1">Used to distinguish identical instruments, e.g. "Bonnie" and "Clyde".</p>
            </div>

            {/* Helper note for Other instrument */}
            {(isOtherInstrument || isOtherVendor) && !isOtherDepartment && (
              <p className="text-[11px] text-muted-foreground flex items-start gap-1.5 mt-2">
                <Info size={12} className="shrink-0 mt-0.5" />
                Heads up: a custom instrument starts with an empty test menu. Most standard analyzers are already in the library, so try the search at the top first. Use manual entry only for EUA tests, laboratory-developed tests (LDTs), or instruments not yet in our database.
              </p>
            )}

            {/* Manual entry toggle + other vendor back link + Add button row */}
            <div className="flex items-center justify-between mt-3">
              <div className="flex items-center gap-3">
                {isOtherVendor && !isOtherDepartment ? (
                  <button
                    type="button"
                    className="text-xs text-muted-foreground hover:text-primary underline underline-offset-2"
                    onClick={() => {
                      setSelectedVendor("");
                      setCustomVendor("");
                      setCustomInstrument("");
                    }}
                  >
                    Back to vendor list
                  </button>
                ) : isOtherInstrument && !isOtherDepartment ? (
                  <button
                    type="button"
                    className="text-xs text-muted-foreground hover:text-primary underline underline-offset-2"
                    onClick={() => {
                      setInstrumentName("");
                      setCustomInstrument("");
                    }}
                  >
                    Back to instrument list
                  </button>
                ) : !isOtherDepartment && !pickedInstrument ? (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <button
                      type="button"
                      className="text-xs text-muted-foreground hover:text-primary underline underline-offset-2"
                      onClick={() => {
                        setManualEntry(!manualEntry);
                        setInstrumentName("");
                        setManualInstrumentName("");
                      }}
                    >
                      {manualEntry ? "Back to instrument list" : "Don't see your instrument? Add it manually"}
                    </button>
                    <span className="text-xs text-muted-foreground" aria-hidden="true">·</span>
                    <button
                      type="button"
                      className="text-xs text-muted-foreground hover:text-primary underline underline-offset-2"
                      onClick={() => setRequestModalOpen(true)}
                      data-testid="request-instrument-trigger"
                    >
                      Or request VLS add it to the library
                    </button>
                  </div>
                ) : null}
              </div>
              <Button
                className="h-9 shrink-0 bg-primary hover:bg-primary/90 text-primary-foreground"
                disabled={!effectiveInstrumentName || addInstrumentMutation.isPending}
                onClick={() => addInstrumentMutation.mutate()}
              >
                <Plus size={14} className="mr-1" />
                Add Instrument
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* Added instruments list */}
        {loadingInstruments ? (
          <div className="space-y-2">
            {[...Array(2)].map((_, i) => (
              <div key={i} className="h-16 rounded-xl bg-muted animate-pulse" />
            ))}
          </div>
        ) : instruments.length > 0 ? (
          <div className="space-y-2 mb-6">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
              {instruments.length} instrument{instruments.length !== 1 ? "s" : ""} added
            </h2>
            {instruments.map((instr) => {
              const fdaInstr = INSTRUMENT_DATA[instr.instrument_name];
              const isOther = !fdaInstr;
              return (
                <div
                  key={instr.id}
                  className="flex items-center gap-3 p-3.5 rounded-xl border border-border bg-card hover:border-primary/20 transition-colors"
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="font-medium text-sm truncate">{instr.instrument_name}</span>
                      <RoleBadge role={instr.role} />
                      {instr.category === "Manual Procedures" ? (
                        <Badge className="text-[10px] px-1.5 py-0 border-0 bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300">
                          Manual
                        </Badge>
                      ) : (
                        <Badge className={`text-[10px] px-1.5 py-0 border-0 ${getCategoryColor(instr.category)}`}>
                          {instr.category}
                        </Badge>
                      )}
                      {isOther && (
                        <Badge className="text-[10px] px-1.5 py-0 border-0 bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400">
                          Other
                        </Badge>
                      )}
                    </div>
                    <span className="text-xs text-muted-foreground">
                      {isOther
                        ? "Custom instrument - add tests in Step 2"
                        : `${fdaInstr?.testCount ?? 0} tests`}
                      {instr.serial_number ? ` · S/N: ${instr.serial_number}` : ""}
                      {instr.nickname ? ` · ${instr.nickname}` : ""}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <AssignStaffButton instrument={{ id: instr.id, name: instrumentTag(instr.nickname, instr.serial_number) ? `${instr.instrument_name} (${instrumentTag(instr.nickname, instr.serial_number)})` : instr.instrument_name }} testId={`map-assign-staff-${instr.id}`} className="h-8 text-xs px-2" />
                    <EditInstrumentDialog instrument={instr} mapId={mapId!} onSaved={() => {}} />
                    <ConfirmDialog
                      title="Remove Instrument?"
                      message={`Remove ${instr.instrument_name} from this test menu? All test assignments for this instrument will also be removed.`}
                      confirmLabel="Remove"
                      onConfirm={() => deleteInstrumentMutation.mutate(instr.id)}
                    >
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-destructive hover:bg-destructive/10 shrink-0"
                        disabled={deleteInstrumentMutation.isPending}
                        data-fn="delete"
                      >
                        <Trash2 size={14} />
                      </Button>
                    </ConfirmDialog>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="text-center py-12 border-2 border-dashed border-border rounded-xl mb-6 text-sm text-muted-foreground">
            <FlaskConical size={24} className="mx-auto mb-2 opacity-40" />
            No instruments added yet. Select one above to start.
          </div>
        )}

        {/* Tip */}
        <div className="p-3.5 rounded-lg bg-muted/50 border border-border text-sm text-muted-foreground mb-6">
          <FlaskConical size={13} className="inline mr-1.5 text-primary" />
          Tip: Add duplicate analyzers of the same model separately. The intelligence engine
          will identify correlation requirements between them.
        </div>

        {/* Next button */}
        <div className="flex justify-end">
          <Button
            disabled={instruments.length === 0}
            className="bg-primary hover:bg-primary/90 text-primary-foreground"
            onClick={enterStep2}
          >
            Next: Select Tests
            <ArrowRight size={14} className="ml-1.5" />
          </Button>
        </div>

        {/* Upgrade dialog */}
        <Dialog open={upgradeOpen} onOpenChange={setUpgradeOpen}>
          <DialogContent className="max-w-sm">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Lock size={16} className="text-primary" /> Free Plan Limit Reached
              </DialogTitle>
            </DialogHeader>
            <p className="text-sm text-muted-foreground">{upgradeMessage}</p>
            <div className="flex justify-end gap-2 mt-3">
              <Button variant="outline" size="sm" onClick={() => setUpgradeOpen(false)}>
                Close
              </Button>
              <Button size="sm" className="bg-primary hover:bg-primary/90 text-primary-foreground" asChild>
                <Link href="/veritamap">Upgrade Now</Link>
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Request-an-Instrument dialog on step 1 too (#86): the "request we add
            your instrument" link lives on this step, and the dialog was only
            rendered in the step-2 return, so the click did nothing here. */}
        <RequestInstrumentDialog
          open={requestModalOpen}
          onOpenChange={setRequestModalOpen}
          prefilledName={effectiveInstrumentName}
        />
      </div>
    );
  }

  // ── Step 2 ────────────────────────────────────────────────────────────────
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8">
      {/* Header */}
      <Button
        variant="ghost"
        size="sm"
        onClick={() => setStep(1)}
        className="mb-5 -ml-2 text-muted-foreground"
      >
        <ArrowLeft size={14} className="mr-1" /> Back to Instrument Selection
      </Button>

      <StepIndicator step={2} roleGroups={presentRoleGroups} currentRole={currentRole} />
      <h1 className="text-2xl font-bold mt-2 mb-1">
        {currentRole} Instruments: Select Tests
      </h1>
      <p className="text-sm text-muted-foreground mb-2 max-w-2xl">
        {ROLE_DESCRIPTIONS[currentRole]}
      </p>
      {limits?.isFree && (
        <div className="mb-3 flex items-center gap-2 text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-lg px-3 py-2">
          <Lock size={12} />
          <span>Analytes: <span className="font-semibold">{totalActiveTests}</span>/{limits.analyteLimit} (free plan). <Link href="/veritamap" className="underline hover:no-underline">Upgrade for unlimited</Link></span>
        </div>
      )}

      {/* Summary */}
      <div className="flex items-center gap-3 mb-6 text-sm">
        <CheckCircle2 size={14} className="text-primary" />
        <span className="text-muted-foreground">
          <span className="font-semibold text-foreground">{totalActiveTests}</span> tests active
          across <span className="font-semibold text-foreground">{instruments.length}</span>{" "}
          instruments
        </span>
        {autosaveStatus === "saving" && (
          <span className="text-xs text-muted-foreground ml-auto">Saving...</span>
        )}
        {autosaveStatus === "saved" && (
          <span className="text-xs text-emerald-600 dark:text-emerald-400 ml-auto">Saved</span>
        )}
        {autosaveStatus === "error" && (
          <span className="text-xs text-red-600 dark:text-red-400 ml-auto">Save failed (will retry on next change)</span>
        )}
      </div>

      {/* Instruments for current role group */}
      <div className="space-y-3 mb-8">
        {currentRoleInstruments.map((instr) => (
          <InstrumentTestSection
            key={instr.id}
            instrument={instr}
            tests={testsByInstrument[instr.id] ?? []}
            mapId={mapId!}
            onToggle={(analyte) => toggleTest(instr.id, analyte)}
            onSelectAll={() => selectAll(instr.id)}
            onDeselectAll={() => deselectAll(instr.id)}
            onAddCustomTest={(test) => addCustomTest(instr.id, test)}
            otherInstruments={instruments
              .filter(i => i.id !== instr.id)
              .map(i => ({
                id: i.id,
                instrument_name: i.instrument_name,
                testCount: (testsByInstrument[i.id] ?? []).length,
                nickname: i.nickname,
                serial_number: i.serial_number,
              }))}
            roleContext={currentRole}
            onCopyFrom={(sourceInstId) => handleCopyFrom(instr.id, sourceInstId)}
            isCopying={isCopying}
          />
        ))}
      </div>

      {/* Next / Build button */}
      <div className="flex items-center justify-between pt-6 border-t border-border">
        <div className="text-sm text-muted-foreground space-y-0.5">
          <p>{totalActiveTests} test{totalActiveTests !== 1 ? "s" : ""} active across all instruments.</p>
          {!isLastRoleGroup && (
            <p className="text-xs">Next: configure your {presentRoleGroups[presentRoleGroups.indexOf(currentRole) + 1]} instruments.</p>
          )}
        </div>
        <div className="flex gap-2">
          {presentRoleGroups.indexOf(currentRole) > 0 && (
            <Button
              variant="outline"
              onClick={() => {
                const idx = presentRoleGroups.indexOf(currentRole);
                setCurrentRole(presentRoleGroups[idx - 1]);
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
            >
              <ArrowLeft size={14} className="mr-1.5" />
              Back to {presentRoleGroups[presentRoleGroups.indexOf(currentRole) - 1]}s
            </Button>
          )}
          <Button
            onClick={advanceRole}
            disabled={saveAllMutation.isPending}
            className="bg-primary hover:bg-primary/90 text-primary-foreground"
          >
            {saveAllMutation.isPending ? "Building…" : isLastRoleGroup ? "Build My Map" : `Next: ${presentRoleGroups[presentRoleGroups.indexOf(currentRole) + 1]}s`}
            {!saveAllMutation.isPending && <ArrowRight size={14} className="ml-1.5" />}
          </Button>
        </div>
      </div>

      {/* Upgrade dialog */}
      <Dialog open={upgradeOpen} onOpenChange={setUpgradeOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Lock size={16} className="text-primary" /> Free Plan Limit Reached
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">{upgradeMessage}</p>
          <div className="flex justify-end gap-2 mt-3">
            <Button variant="outline" size="sm" onClick={() => setUpgradeOpen(false)}>
              Close
            </Button>
            <Button size="sm" className="bg-primary hover:bg-primary/90 text-primary-foreground" asChild>
              <Link href="/veritamap">Upgrade Now</Link>
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Request-an-Instrument dialog. Prefilled with whatever the user
          has typed (manual entry or custom write-in) so they do not need
          to retype the name. */}
      <RequestInstrumentDialog
        open={requestModalOpen}
        onOpenChange={setRequestModalOpen}
        prefilledName={effectiveInstrumentName}
      />
    </div>
  );
}
