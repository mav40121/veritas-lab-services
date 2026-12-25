import { NaReasonPresets } from "@/components/competency/NaReasonPresets";
import { labTodayIso, labLocaleDate, labDayOfStamp, labDayOf, labDaysFromToday } from "@/lib/labDate";
import { useState, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode, type ComponentProps } from "react";
import DOMPurify from "dompurify";
import { Link, useLocation, useParams } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/components/AuthContext";
import { ModuleHowToCard } from "@/components/ModuleHowToCard";
import { CompetencyRegisterButton } from "@/components/CompetencyRegisterButton";
import { CompetencyTimingPanel } from "@/components/CompetencyTimingPanel";
import { useIsReadOnly, useCanRecord } from "@/components/SubscriptionBanner";
import { API_BASE, responseErrorText } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useToast } from "@/hooks/use-toast";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useMemberships } from "@/hooks/useMemberships";
import { useLabRoute } from "@/hooks/useLabRoute";
import { useStaffOwnScope } from "@/hooks/useStaffLogin";
import { StaffOwnHome, StaffOwnProgram } from "@/components/StaffOwnCompetency";
import CompetencyToSign from "@/components/CompetencyToSign";
import { downloadPdfToken } from "@/lib/utils";
import { checklistLabel, matchSavedChecklistRows, checklistItemsForType, CHECKLIST_STAGES, CHECKLIST_MAX_ITEMS, CHECKLIST_MAX_DESCRIPTION } from "@shared/competencyChecklist";
import { assessmentTypeLabel, evaluationDueDate } from "@shared/competencyEvaluation";
import { documentSections, documentsByElement } from "@shared/competencyDocuments";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { DateEntry } from "@/components/ui/date-entry";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Plus,
  Trash2,
  ChevronRight,
  ChevronLeft,
  Users,
  ClipboardCheck,
  Lock,
  FileDown,
  FlaskConical,
  Stethoscope,
  BookOpen,
  CheckCircle2,
  AlertTriangle,
  UserPlus,
  Settings,
  List,
  BarChart3,
  X,
  ClipboardList,
  Upload,
  FileText,
  ExternalLink,
  Paperclip,
  Archive,
  ChevronDown,
  Link2,
  Pencil,
  MoreHorizontal,
  HelpCircle,
  ArrowUp,
  ArrowDown,
  Search,
} from "lucide-react";
import { filterRosterEmployees, rosterDepartments } from "@shared/competencyRosterFilter";
import { departmentChoices } from "@/lib/labDepartments";
import { DepartmentSelect } from "@/components/DepartmentSelect";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { DocumentLinkDialog, COMP_DOC_TYPES } from "@/components/DocumentLinkDialog";
import { QuizQuestionImage, QuizImagePicker } from "@/components/QuizQuestionImage";
import { isQuizImage, quizImageProblem } from "@shared/quizImages";
import { optionLetter, shownOptions } from "@shared/quizOptions";
import { voidReasonProblem, voidedLine, VOID_REASON_MAX } from "@shared/quizAttemptVoid";
import { AUTO_RETAKE_LABEL, AUTO_RETAKE_HELP } from "@shared/quizAutoRetake";
import { cleanPassScore, passScoreOf, passScoreText, PASS_SCORE_LABEL, PASS_SCORE_HELP } from "@shared/quizPassScore";
import { nextQuestionId, withUniqueQuestionIds } from "@shared/quizQuestionIds";
import {
  isAnswerOf, numericKeyText, optionChosen, optionIsKey, orderedChoices, questionKind, quizQuestionProblem,
  SELECT_ALL_PROMPT, selectAllVerdict, SHUFFLE_CHOICES_HELP, SHUFFLE_CHOICES_LABEL,
} from "@shared/quizQuestionTypes";
import { QuizKindAnswerInput, QuizNumericReview, QuizQuestionAnswerEditor, usesKindInput } from "@/components/QuizQuestionKinds";
import { ObserverInitialsField, type QualifiedObserver } from "@/components/ObserverInitialsField";
import { PriorYearComparisonDialog } from "@/components/PriorYearComparisonDialog";
import { CompetencyRemindersCard } from "@/components/CompetencyRemindersCard";
import { CompetencyEmployeeDueEmailsCard } from "@/components/CompetencyEmployeeDueEmailsCard";
import { CompetencyQuizKeyVisibilityCard } from "@/components/CompetencyQuizKeyVisibilityCard";
import { programHoldsRecordsMessage, programHoldsQuizzesMessage } from "@shared/competencyProgramDelete";
import { CompetencyAnnualMonthCard, CompetencyMethodGroupsLinkCard } from "@/components/CompetencyAnnualMonthCard";
import { CompetencyNontechnicalFrequencyCard, useNontechnicalDue, useNontechnicalFrequency, nontechnicalDueText, nontechnicalDueClass } from "@/components/CompetencyNontechnicalFrequencyCard";
import { nontechnicalFrequencyLabel } from "@shared/competencyNontechnicalFrequency";
import { PTSamplePickerDialog, type PTSample } from "@/components/PTSamplePickerDialog";
import { AuditTrailDialog } from "@/components/AuditTrailDialog";
import { PermissionTooltip, PERMISSION_REASONS } from "@/components/PermissionTooltip";
import { CompetencyBulkImportDialog } from "@/components/CompetencyBulkImportDialog";
import { WaivedSpecimenRows } from "@/components/WaivedSpecimenRows";
import { cleanWaivedSpecimens, waivedSpecimenColumns, waivedSpecimensFromRow, WAIVED_BLIND_METHOD, type WaivedSpecimen } from "@shared/competencyWaivedSpecimens";
import { CompetencyCohortSignoffDialog } from "@/components/CompetencyCohortSignoffDialog";
import { aggregateElementStatus, incompleteElementCells, recordPassProblem, type ElStatus } from "@shared/competencyStatus";
import { findQuizForMethodGroup, quizFollowsLine, rowGroupNote, rowGroupOthers, type LabGroupRef } from "@shared/competencyQuizGroups";

// ── Types ──────────────────────────────────────────────────────────────────

interface Program {
  id: number;
  user_id: number;
  name: string;
  department: string;
  type: "technical" | "waived" | "nontechnical";
  // "evaluation" = a new-hire evaluation (non-technical, 30/60/90-day, titled Evaluation). 2026-10-16.
  record_kind?: "competency" | "evaluation";
  map_id: number | null;
  created_at: string;
  updated_at: string;
  employeeCount: number;
  assessmentCount: number;
  // REQ-157: quizzes sitting on the program (the program list); a program with quizzes isn't deleted.
  quizCount?: number;
  methodGroups: MethodGroup[];
  checklistItems: ChecklistItem[];
  // BUG-114: picture id -> picture for the checklist items and the assessment items (program detail only).
  checklistImages?: Record<string, string>;
  // BUG-115: people marked Not applicable on this program (program detail only).
  notApplicable?: { employee_id: number; reason: string | null; marked_at: string }[];
}

// BUG-115: the ids of people marked Not applicable on this program.
function notApplicableSet(program: Pick<Program, "notApplicable">): Set<number> {
  return new Set((program.notApplicable || []).map(r => Number(r.employee_id)));
}

// The picture a checklist item or a saved assessment item points at, from the program's picture map.
function checklistPicture(program: Pick<Program, "checklistImages">, imageId: number | null | undefined): string | null {
  if (imageId == null) return null;
  const src = program.checklistImages?.[String(imageId)];
  return isQuizImage(src) ? src : null;
}

interface MethodGroup {
  id: number;
  program_id: number;
  name: string;
  instruments: string;
  analytes: string;
  notes: string | null;
  // The lab's groups on the Method groups tab holding an analyzer this row names (program detail only; REQ-131).
  labGroups?: LabGroupRef[];
}

interface ChecklistItem {
  id: number;
  program_id: number;
  label: string;
  description: string;
  sort_order: number;
  stage?: string | null; // new-hire evaluation stage ("30day" | "60day" | "90day"); null = every stage
  image_id?: number | null; // BUG-114: the item's picture, looked up in Program.checklistImages
}

interface Employee {
  id: number;
  user_id: number;
  name: string;
  title: string;
  hire_date: string | null;
  lis_initials: string | null;
  status: string;
  created_at: string;
  staff_employee_id?: number | null;
}

// 2026-06-09 PR1: shared sanitizer + renderer for quiz question prompts.
// Lets a quiz mark its prompts as HTML (question_format='html') so the
// player shows inline tables, bold, etc. instead of a flat string.
// DOMPurify's default config strips <script>, on*= handlers, javascript:
// URLs, and any tag/attribute not on the safe list. We narrow further to
// the small whitelist needed for blood-bank reaction tables and basic
// emphasis. No external resource loading — img is explicitly excluded so
// a paste-bombed prompt can't trigger a network fetch.
const QUIZ_PROMPT_SANITIZER_CONFIG = {
  ALLOWED_TAGS: [
    "p", "br", "strong", "em", "b", "i", "u", "span",
    "table", "thead", "tbody", "tfoot", "tr", "th", "td",
    "ul", "ol", "li", "code", "pre",
  ],
  ALLOWED_ATTR: ["class", "colspan", "rowspan", "scope"],
  ALLOW_DATA_ATTR: false,
};

function renderQuizPrompt(text: string, format: "plain" | "html" | string | null | undefined): ReactNode {
  if (format === "html") {
    const clean = DOMPurify.sanitize(text || "", QUIZ_PROMPT_SANITIZER_CONFIG);
    return <span className="quiz-html-prompt" dangerouslySetInnerHTML={{ __html: clean }} />;
  }
  return <>{text}</>;
}

interface QuizQuestion {
  id: string;
  question: string;
  type?: string;
  options: string[];
  correct_answer: string;
  explanation?: string;
  // Optional per-question competency-module tag. Rendered inline as a
  // parenthetical prefix on the question text in preview, print, and the
  // employee-take view. method_group_id binds to the program's method
  // group; method_group_name is denormalized so the tag survives if the
  // question is copied across labs (parked shared-library plan).
  method_group_id?: number | null;
  method_group_name?: string | null;
  // One picture (graph, smear, screenshot) as an image data URL; shared/quizImages.ts (REQ-074).
  image?: string | null;
  // A numeric question (B34, shared/quizQuestionTypes.ts): the units shown with the answer box, and how far off an answer may be.
  units?: string | null;
  tolerance?: number | string | null;
  tolerance_type?: string | null;
  // Sent with a question when the quiz shuffles answer choices: the options' positions in the order to show them.
  option_order?: number[];
  [k: string]: unknown;
}

interface QuizListItem {
  id: number;
  user_id: number;
  program_id: number | null;
  method_group_id: number | null;
  method_group_name: string | null;
  title: string | null;
  method_group_ids: string | null;
  // 2026-06-09 PR1: per-quiz randomization toggle. When set, the
  // /api/veritacomp/quizzes/:id GET (employee-take view) shuffles the
  // questions array on the server per request.
  randomize_questions?: number | null;
  // 2026-11-18 (Michael Q3 = 1; shared/quizAutoRetake.ts): a failed attempt opens the next one by itself.
  auto_retake?: number | null;
  // B34 (shared/quizQuestionTypes.ts): each attempt shows multiple choice and select-all choices in a new order.
  randomize_options?: number | null;
  // 2026-11-28 (shared/quizPassScore.ts): the passing score the lab typed; null on a quiz made before, which passes at 100.
  pass_score?: number | null;
  // 2026-06-09 PR1: 'html' tells the player to render question.question
  // through DOMPurify with table support, so docx-derived quizzes can show
  // forward/reverse reaction grids inline. 'plain' (default) renders as
  // plain text — what every pre-PR1 quiz uses.
  question_format?: string | null;
  created_at: string;
}

interface Assessment {
  id: number;
  program_id: number;
  employee_id: number;
  assessment_type: string;
  assessment_date: string;
  evaluator_name: string | null;
  evaluator_title: string | null;
  evaluator_initials: string | null;
  competency_type: string;
  status: string;
  remediation_plan: string | null;
  employee_acknowledged: number;
  supervisor_acknowledged: number;
  created_at: string;
  employee_name: string;
  employee_title: string;
  employee_hire_date: string | null;
  employee_lis_initials: string | null;
  items: AssessmentItem[];
}

interface AssessmentItem {
  id: number;
  assessment_id: number;
  method_number: number | null;
  method_group_id: number | null;
  item_label: string | null;
  item_description: string | null;
  evidence: string | null;
  date_met: string | null;
  employee_initials: string | null;
  supervisor_initials: string | null;
  passed: number;
}

interface MapInstrument {
  id: number;
  instrument_name: string;
  role: string;
  category: string;
  tests: { analyte: string; specialty: string; complexity: string }[];
}

// ── Constants ──────────────────────────────────────────────────────────────

const DEPARTMENTS = [
  "Chemistry", "Hematology", "Coagulation", "Urinalysis", "Blood Bank",
  "Microbiology", "Molecular", "Phlebotomy", "Specimen Processing",
  "Point of Care", "Histology", "Cytology", "Flow Cytometry",
  "Genetics", "Manual Procedures", "Other",
];

// CLIA_METHODS removed 2026-07-09: unused dead constant that still carried the
// pre-fix Element-3 wording ("review of QC records") the app moved away from.

const WAIVED_METHODS = [
  "Blind specimen testing",
  "Periodic observation by supervisor",
  "Monitoring of QC performance",
  "Written test specific to the test assessed",
];

const DEFAULT_CHECKLISTS: Record<string, { label: string; description: string }[]> = {
  Chemistry: [
    { label: "A", description: "Tour Department" },
    { label: "B", description: "Policies and Procedures" },
    { label: "C", description: "Specimen collection and test menu" },
    { label: "D", description: "Analyzer operation, commands, and prompts" },
    { label: "E", description: "Reagent management" },
    { label: "F", description: "Maintenance" },
    { label: "G", description: "Quality Control" },
    { label: "H", description: "Calibration" },
    { label: "I", description: "Troubleshooting" },
    { label: "J", description: "Releasing results / LIS" },
    { label: "K", description: "Downtime operations" },
    { label: "L", description: "External data retention" },
    { label: "M", description: "Complete manufacturer instrument checklist" },
  ],
  Phlebotomy: [
    { label: "A", description: "Tube selection" },
    { label: "B", description: "Policy and procedure review" },
    { label: "C", description: "Vein selection" },
    { label: "D", description: "Order of draw" },
    { label: "E", description: "Heel sticks" },
    { label: "F", description: "Finger sticks" },
    { label: "G", description: "Blood bank samples" },
    { label: "H", description: "Blood cultures" },
    { label: "I", description: "Therapeutic phlebotomy" },
    { label: "J", description: "Adverse reactions" },
  ],
  Hematology: [
    { label: "A", description: "Tour Department" },
    { label: "B", description: "Policies and Procedures" },
    { label: "C", description: "CBC/Differential interpretation" },
    { label: "D", description: "Cell counter operation and troubleshooting" },
    { label: "E", description: "Manual differential" },
    { label: "F", description: "Reagent management" },
    { label: "G", description: "Maintenance" },
    { label: "H", description: "Quality Control" },
    { label: "I", description: "Calibration" },
    { label: "J", description: "Troubleshooting" },
    { label: "K", description: "Releasing results / LIS" },
    { label: "L", description: "Downtime operations" },
  ],
  Microbiology: [
    { label: "A", description: "Tour Department" },
    { label: "B", description: "Policies and Procedures" },
    { label: "C", description: "Gram stain technique and interpretation" },
    { label: "D", description: "Culture techniques (plating, streaking, isolation)" },
    { label: "E", description: "Organism identification" },
    { label: "F", description: "Antimicrobial susceptibility testing" },
    { label: "G", description: "Biosafety and PPE" },
    { label: "H", description: "Quality Control" },
    { label: "I", description: "Maintenance" },
    { label: "J", description: "Releasing results / LIS" },
    { label: "K", description: "Downtime operations" },
  ],
};

// 2026-10-16 (BUG-064): a department with no list of its own used to start from Chemistry's analyzer
// checklist ("Manual Procedures" opened with "Analyzer operation" and "Calibration"). It now starts from
// the items every department list above shares; the lab edits it to fit.
const GENERIC_CHECKLIST: { label: string; description: string }[] = [
  "Tour Department",
  "Policies and Procedures",
  "Quality Control",
  "Maintenance",
  "Releasing results / LIS",
  "Downtime operations",
].map((description, i) => ({ label: checklistLabel(i), description }));

function defaultChecklistFor(department: string): { label: string; description: string }[] {
  return (DEFAULT_CHECKLISTS[department] || GENERIC_CHECKLIST).map(it => ({ ...it }));
}

// A textarea as tall as its text, wrapped lines included (a detailed item must be readable in full).
function AutoGrowTextarea(props: ComponentProps<typeof Textarea>) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const fit = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  };
  useLayoutEffect(fit, [props.value]);
  useEffect(() => {
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  return <Textarea ref={ref} rows={1} {...props} />;
}

// The non-technical checklist editor: used when a program is set up (New Program, the header shortcut)
// and on an existing program's Overview tab. Items are re-lettered by position (A..Z, AA, ...). On a new-hire
// evaluation (stages) each item also picks its stage: the 30, 60 or 90-day evaluation, or every stage.
// BUG-114 (2026-10-28): each item may carry one picture (a Gram stain slide). `image` is the picture shown; `imageId`
// is set only while the item keeps the picture it was loaded with, so saving sends the id instead of the picture again.
type EditableChecklistItem = { label: string; description: string; stage?: string | null; image?: string | null; imageId?: number | null };
const EVERY_STAGE = "all";
// The save payload for one item: a kept picture by id, a new one as the picture itself.
function checklistItemPayload(it: EditableChecklistItem, stage: string | null) {
  return {
    description: it.description,
    stage,
    ...(it.imageId != null ? { imageId: it.imageId } : isQuizImage(it.image) ? { image: it.image } : {}),
  };
}
function ChecklistItemsEditor({
  items,
  onChange,
  stages = false,
}: {
  items: EditableChecklistItem[];
  onChange: (items: EditableChecklistItem[]) => void;
  stages?: boolean;
}) {
  const { toast } = useToast();
  const relabel = (list: EditableChecklistItem[]) => list.map((it, i) => ({ ...it, label: checklistLabel(i) }));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= items.length) return;
    const next = [...items];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(relabel(next));
  };
  return (
    <div className="space-y-2" data-testid="checklist-editor">
      {items.map((item, i) => (
        <div key={i} className="flex items-start gap-2" data-testid="checklist-editor-row">
          <span className="text-xs font-bold text-muted-foreground w-7 shrink-0 pt-2">{checklistLabel(i)}.</span>
          <div className="flex-1 min-w-0 space-y-1.5">
          {/* On a phone the stage picker sits under the item text, so the text keeps the row's width. */}
          <div className="flex flex-col sm:flex-row gap-2">
          <AutoGrowTextarea
            value={item.description}
            onChange={e => {
              const next = [...items];
              next[i] = { ...next[i], description: e.target.value };
              onChange(next);
            }}
            maxLength={CHECKLIST_MAX_DESCRIPTION}
            className="text-sm min-h-9 py-1.5 resize-none overflow-hidden"
            placeholder="Describe the item"
            aria-label={`Item ${checklistLabel(i)}`}
          />
          {stages && (
            <Select
              value={item.stage || EVERY_STAGE}
              onValueChange={v => {
                const next = [...items];
                next[i] = { ...next[i], stage: v === EVERY_STAGE ? null : v };
                onChange(next);
              }}
            >
              <SelectTrigger className="h-9 w-full sm:w-[120px] shrink-0 text-xs" aria-label={`Stage for item ${checklistLabel(i)}`} data-testid={`checklist-stage-${i}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={EVERY_STAGE}>Every stage</SelectItem>
                {CHECKLIST_STAGES.map(s => <SelectItem key={s} value={s}>{assessmentTypeLabel(s)}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          </div>
          <QuizImagePicker
            value={item.image ?? null}
            onChange={img => {
              const next = [...items];
              next[i] = { ...next[i], image: img, imageId: null };
              onChange(next);
            }}
            onError={message => toast({ title: "Picture not added", description: message, variant: "destructive" })}
            testId={`checklist-picture-${i}`}
          />
          </div>
          <div className="flex shrink-0">
            <Button type="button" variant="ghost" size="icon" className="h-8 w-7 text-muted-foreground" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move item ${checklistLabel(i)} up`}>
              <ArrowUp size={14} />
            </Button>
            <Button type="button" variant="ghost" size="icon" className="h-8 w-7 text-muted-foreground" disabled={i === items.length - 1} onClick={() => move(i, 1)} aria-label={`Move item ${checklistLabel(i)} down`}>
              <ArrowDown size={14} />
            </Button>
            <Button type="button" variant="ghost" size="icon" className="h-8 w-7 text-muted-foreground hover:text-destructive" onClick={() => onChange(relabel(items.filter((_, j) => j !== i)))} aria-label={`Remove item ${checklistLabel(i)}`}>
              <X size={14} />
            </Button>
          </div>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={items.length >= CHECKLIST_MAX_ITEMS}
        onClick={() => onChange([...items, { label: checklistLabel(items.length), description: "" }])}
        data-testid="checklist-add-item"
      >
        <Plus size={13} className="mr-1" />
        Add item
      </Button>
    </div>
  );
}

// ── Helpers ─────────────────────────────────────────────────────────────

function typeIcon(type: string) {
  if (type === "technical") return <FlaskConical size={14} />;
  if (type === "waived") return <Stethoscope size={14} />;
  return <BookOpen size={14} />;
}

function typeBadgeColor(type: string) {
  if (type === "technical") return "bg-blue-500/10 text-blue-600 border-blue-500/20";
  if (type === "waived") return "bg-emerald-500/10 text-emerald-600 border-emerald-500/20";
  return "bg-amber-500/10 text-amber-600 border-amber-500/20";
}

function typeLabel(type: string, recordKind?: string | null) {
  if (recordKind === "evaluation") return "New-Hire Evaluation";
  if (type === "technical") return "Technical";
  if (type === "waived") return "Waived";
  return "Non-Technical";
}

// "Technical Competency", or "New-Hire Evaluation" for an evaluation (never "Evaluation Competency").
function programKindLabel(type: string, recordKind?: string | null) {
  return recordKind === "evaluation" ? "New-Hire Evaluation" : `${typeLabel(type)} Competency`;
}

// ── Main Component ──────────────────────────────────────────────────────

export default function VeritaCompAppPage() {
  const { user, isLoggedIn } = useAuth();
  const [location, navigate] = useLocation();
  const params = useParams<{ programId?: string }>();
  const programId = params?.programId ? parseInt(params.programId) : null;

  const hasPlanAccess = !!user?.plan && ["annual", "professional", "lab", "complete", "veritamap", "veritascan", "veritacomp", "clinic", "waived", "community", "hospital", "large_hospital", "enterprise"].includes(user.plan);
  // Michael Q182 = 1: a Staff login sees only their own competency data, so none of the screens below are theirs.
  const { ownOnly, ready: ownScopeReady } = useStaffOwnScope();

  if (!isLoggedIn) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center px-4">
        <div className="text-center max-w-sm">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-full bg-primary/10 mb-4">
            <Lock className="h-7 w-7 text-primary" />
          </div>
          <h1 className="text-2xl font-bold mb-2">Sign in to access VeritaComp{"™"}</h1>
          <p className="text-muted-foreground text-sm mb-6">
            VeritaComp{"™"} requires an account. Sign in to continue.
          </p>
          <Button asChild><Link href="/login">Sign In</Link></Button>
        </div>
      <ModuleHowToCard
        moduleKey="veritacomp"
        moduleName="VeritaComp™"
        whatItDoes="VeritaComp manages competency assessment for testing personnel using the six CLIA-required elements (42 CFR 493.1451(b)(8) / 493.1413(b)(8); written policies under 493.1235). Tracks Initial / 6-month / 1st annual / Annual cadence, embeds a scored quiz engine, and produces the per-employee competency record with appendix PDF."
        howToUse={[
          "Add your testing personnel and assign them to the tests they perform.",
          "The system tracks each person next-due assessment per the CLIA timeline.",
          "Document each of the six elements as you observe or test the staff member.",
          "Optional: assign a scored quiz; the score appends to the competency record.",
          "The evaluator signs; generate the PDF and file in the personnel record. Retain per 42 CFR 493.1105."
        ]}
      />

      </div>
    );
  }

  if (!hasPlanAccess) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center px-4">
        <div className="text-center max-w-sm">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-full bg-amber-100 dark:bg-amber-950/30 mb-4">
            <Users className="h-7 w-7 text-amber-600" />
          </div>
          <h1 className="text-2xl font-bold mb-2">VeritaComp{"™"} Access Required</h1>
          <p className="text-muted-foreground text-sm mb-6">
            Your current plan doesn't include VeritaComp{"™"}. Upgrade to access competency assessment management.
          </p>
          <Button asChild><Link href="/veritacomp">View Plans</Link></Button>
        </div>
      </div>
    );
  }

  if (!ownScopeReady) return <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8"><div className="h-28 rounded-xl bg-muted/60 animate-pulse" /></div>;
  if (ownOnly) return programId ? <StaffOwnProgram programId={programId} /> : <StaffOwnHome />;

  if (programId) {
    return (
      <>
        <WipBanner />
        <ProgramDetailView programId={programId} />
      </>
    );
  }

  return (
    <>
      <WipBanner />
      <ToSignSlot />
      <ProgramListView />
    </>
  );
}

// B5 (mock 2): the observations and methods waiting for this person's own signature. Shows nothing when there are none.
function ToSignSlot() {
  const labId = useActiveLabId();
  return <div className="max-w-4xl mx-auto px-4 sm:px-6 pt-6 empty:hidden"><CompetencyToSign labId={labId} /></div>;
}

// ── WIP Banner (dismissible) ──────────────────────────────────────────

function WipBanner() {
  const [dismissed, setDismissed] = useState(() => {
    try { return sessionStorage.getItem("veritacomp-wip-dismissed") === "1"; } catch { return false; }
  });

  if (dismissed) return null;

  return (
    <div className="bg-amber-50 dark:bg-amber-950/30 border-b border-amber-400/50">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-3 flex items-start gap-3">
        <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
        <p className="text-sm text-amber-800 dark:text-amber-200 leading-relaxed flex-1">
          <span className="font-semibold">Work in Progress:</span> VeritaComp{"™"} is actively being developed. You may encounter incomplete features or changes. Your data is safe and saved.
        </p>
        <button
          onClick={() => { setDismissed(true); try { sessionStorage.setItem("veritacomp-wip-dismissed", "1"); } catch {} }}
          className="text-amber-600 hover:text-amber-800 dark:text-amber-400 dark:hover:text-amber-200 shrink-0 mt-0.5"
          aria-label="Dismiss"
        >
          <X size={16} />
        </button>
      </div>
    </div>
  );
}

// ── Competencies Owed (derived from VeritaStaff) ─────────────────────────
// #48 (2026-09-24): makes the pitch true. Reads the /competency/owed
// derivation (owed = instruments assigned to each person in VeritaStaff, on
// the CLIA timeline) and flags instruments not covered by any competency
// program as gaps. Read-only; no parallel data store.

interface OwedItem {
  instrumentId: number;
  instrumentName: string;
  department: string | null;
  complexity: string;
  evaluatorTitle: string;
  analyteCount: number;
  covered: boolean;
  coverage: { programId: number; programName: string; methodGroupId: number; methodGroupName: string } | null;
  assessed: boolean;
}
interface OwedStatus {
  bucket: "overdue" | "dueSoon30" | "dueSoon90" | "compliant";
  reason: string;
  nextDue: string | null;
  scheduled: boolean;
}
interface OwedEmployee {
  employeeId: number;
  name: string;
  title: string | null;
  owedCount: number;
  gapCount: number;
  assessedCount: number;
  status: OwedStatus;
  owed: OwedItem[];
}
interface OwedResponse {
  employees: OwedEmployee[];
  timeline: string[];
  totals: { employees: number; owed: number; gaps: number; assessed: number; overdue: number; dueSoon: number };
}

// Coverage-map cell state for one (employee, instrument): the required-vs-assessed
// verdict, mirroring VeritaCheck's coverage grid.
type CoverageCell = "assessed" | "owed" | "overdue" | "gap" | "na";
function coverageCell(item: OwedItem | undefined, empOverdue: boolean): CoverageCell {
  if (!item) return "na";              // instrument not assigned to this person
  if (!item.covered) return "gap";     // assigned but no competency program covers it
  if (item.assessed) return "assessed"; // signed competency this cycle
  return empOverdue ? "overdue" : "owed";
}
const CELL_STYLE: Record<CoverageCell, { bg: string; label: string; short: string }> = {
  assessed: { bg: "bg-emerald-500/85 text-white", label: "Assessed this cycle", short: "✓" },
  owed: { bg: "bg-amber-400/85 text-amber-950", label: "Owed (not yet assessed)", short: "○" },
  overdue: { bg: "bg-rose-500/85 text-white", label: "Overdue", short: "!" },
  gap: { bg: "bg-muted text-muted-foreground border border-dashed border-amber-400/70", label: "Gap: no competency program covers this", short: "–" },
  na: { bg: "", label: "Not assigned", short: "" },
};

// Maps the CLIA schedule bucket to a chip label + class. "compliant" splits on
// whether the employee has a schedule on file at all (up to date vs not scheduled).
function statusChip(s: OwedStatus): { label: string; cls: string } {
  const due = s.nextDue ? ` · due ${s.nextDue}` : "";
  if (s.bucket === "overdue") return { label: `Overdue: ${s.reason}${due}`, cls: "bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800" };
  if (s.bucket === "dueSoon30" || s.bucket === "dueSoon90") return { label: `${s.reason}${due}`, cls: "bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800" };
  if (!s.scheduled) return { label: "Not scheduled", cls: "bg-muted text-muted-foreground border-border" };
  return { label: "Up to date", cls: "bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800" };
}

function complexityChipClass(c: string): string {
  const u = (c || "").toUpperCase();
  if (u === "HIGH") return "bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800";
  if (u === "MODERATE") return "bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800";
  if (u === "WAIVED") return "bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800";
  return "bg-muted text-muted-foreground border-border";
}

// Employee-centric entry point (2026-09-27, Phase 1). Every employee with >=1
// assigned test system, from the same /owed derivation the coverage maps use.
// Clicking a name opens their competency view (tabs per test system). This is the
// new primary way into competency; the program list below is being retired.
// One row of GET /api/labs/:labId/competency/by-instrument (same shape VeritaCompByInstrumentPage reads).
interface RosterInstrument {
  instrumentId: number; instrumentName: string; department: string | null; complexity: string | null;
  people: number; signed: number; ready: number; needsReview?: number; overdue: number;
  groupId?: number | null; groupMembers?: Array<{ id: number; name: string }> | null;
}

function EmployeeRosterSection() {
  const activeLabId = useActiveLabId();
  const [, navigate] = useLocation();
  const url = activeLabId ? `/api/labs/${activeLabId}/competency/owed` : null;
  const { data } = useQuery<OwedResponse>({ queryKey: [url ?? "no-owed"], enabled: !!activeLabId });
  const employees = data?.employees || [];
  const labRoute = (p: string) => (activeLabId ? `/labs/${activeLabId}${p}` : p);
  // 2026-10-14 (Michael, Redington call): "there should be a toggle where I can do the same thing by instrument
  // instead of by person". Same cards, one per VeritaMap instrument, from the By instrument endpoint; the choice is
  // remembered per browser.
  const [view, setView] = useState<"person" | "instrument">(() => {
    try { return localStorage.getItem("veritacomp.rosterView") === "instrument" ? "instrument" : "person"; } catch { return "person"; }
  });
  const pick = (v: "person" | "instrument") => { setView(v); try { localStorage.setItem("veritacomp.rosterView", v); } catch {} };
  const instUrl = activeLabId ? `/api/labs/${activeLabId}/competency/by-instrument` : null;
  const { data: instData } = useQuery<{ instruments: RosterInstrument[] }>({
    queryKey: [instUrl ?? "no-by-instrument"],
    enabled: !!instUrl,
    queryFn: async () => { const r = await fetch(`${API_BASE}${instUrl}`, { headers: authHeaders() }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); },
  });
  const instruments = instData?.instruments || [];
  // REQ-184, REQ-185 (Redington 2026-12-14): find one person by name, and cut the list by department (shared/competencyRosterFilter.ts).
  const [rosterQ, setRosterQ] = useState("");
  const [rosterDept, setRosterDept] = useState("");
  const rosterDepts = useMemo(() => rosterDepartments(employees), [employees]);
  const shownEmployees = useMemo(() => filterRosterEmployees(employees, rosterQ, rosterDept), [employees, rosterQ, rosterDept]);
  if (employees.length === 0 && instruments.length === 0) return null;
  // Michael 2026-11-02: every signed competency in one list, each opening the entries it was signed on.
  const signedLink = (
    <button type="button" onClick={() => navigate(labRoute("/veritacomp-app/signed"))} data-testid="roster-signed-link"
      className="text-[11px] px-2.5 py-1 rounded-md border border-border text-muted-foreground hover:text-foreground hover:border-primary/40 shrink-0">
      Signed competencies
    </button>
  );
  // Michael 2026-11-17 (Q347 = 1): every scored quiz in one list, by person, quiz, result and date.
  const quizScoresLink = (
    <button type="button" onClick={() => navigate(labRoute("/veritacomp-app/quiz-scores"))} data-testid="roster-quiz-scores-link"
      className="text-[11px] px-2.5 py-1 rounded-md border border-border text-muted-foreground hover:text-foreground hover:border-primary/40 shrink-0">
      Quiz scores
    </button>
  );
  const toggle = (
    <div className="inline-flex rounded-md border border-border overflow-hidden text-[11px] shrink-0" role="group" aria-label="View competency by person or by instrument">
      {(["person", "instrument"] as const).map((v) => (
        <button key={v} type="button" onClick={() => pick(v)} data-testid={`roster-view-${v}`} aria-pressed={view === v}
          className={`px-2.5 py-1 ${view === v ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground hover:text-foreground"}`}>
          {v === "person" ? "By person" : "By instrument"}
        </button>
      ))}
    </div>
  );
  if (view === "instrument") {
    return (
      <div>
        <div className="flex flex-wrap items-center gap-2 mb-2 mt-1">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Instruments</h3>
          <span className="text-xs text-muted-foreground">{"·"} {instruments.length} on your VeritaMap&reg;</span>
          <div className="flex-1 border-t border-border/60 ml-2" />
          {signedLink}{quizScoresLink}{toggle}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {instruments.map((r) => {
            const done = r.people > 0 && r.signed === r.people;
            return (
              <button key={r.instrumentId} onClick={() => navigate(labRoute(`/veritacomp-app/instrument/${r.instrumentId}`))} data-testid="instrument-roster-row"
                className="text-left rounded-lg border border-border hover:border-primary/40 transition-colors p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-sm">{r.instrumentName}</span>
                  <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                </div>
                <div className="text-xs text-muted-foreground">
                  {r.groupMembers?.length ? `${r.groupMembers.map((m) => m.name).join(", ")} · ` : ""}{r.department || "Other"}
                </div>
                <div className="mt-1.5 flex items-center gap-2 flex-wrap">
                  {r.complexity && <span className={`text-[10px] px-1.5 py-0.5 rounded border ${complexityChipClass(r.complexity)}`}>{r.complexity}</span>}
                  {r.people === 0 ? (
                    <span className="text-[11px] text-muted-foreground">No one assigned</span>
                  ) : (
                    <>
                      <span className="text-[11px] text-muted-foreground">{r.people} {r.people === 1 ? "person" : "people"}</span>
                      <span className={`text-[11px] ${done ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}`}>{r.signed} of {r.people} signed</span>
                      {r.ready > 0 && <span className="text-[11px] text-teal-700 dark:text-teal-400">{r.ready} ready to sign</span>}
                      {(r.needsReview ?? 0) > 0 && <span className="text-[11px] text-amber-700 dark:text-amber-400">{r.needsReview} {r.needsReview === 1 ? "needs" : "need"} review</span>}
                      {r.overdue > 0 && <span className="text-[11px] text-rose-700 dark:text-rose-400">{r.overdue} overdue</span>}
                    </>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    );
  }
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 mb-2 mt-1">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Employees</h3>
        <span className="text-xs text-muted-foreground">{"·"} {employees.length} with assigned test systems</span>
        <div className="flex-1 border-t border-border/60 ml-2" />
        {signedLink}{quizScoresLink}{toggle}
      </div>
      {employees.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 mb-2" data-testid="roster-filters">
          <div className="relative flex-1 min-w-[180px]">
            <Search size={14} className="absolute left-2 top-2 text-muted-foreground" />
            <Input className="h-8 text-xs pl-7" placeholder="Search by name" value={rosterQ} onChange={(e) => setRosterQ(e.target.value)}
              aria-label="Search employees by name" data-testid="roster-search" />
          </div>
          {rosterDepts.length > 1 && (
            <select className="h-8 text-xs rounded-md border border-border bg-background px-2" value={rosterDept} onChange={(e) => setRosterDept(e.target.value)}
              aria-label="Department" data-testid="roster-dept">
              <option value="">All departments</option>
              {rosterDepts.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          )}
          {(rosterQ.trim() || rosterDept) && (
            <span className="text-[11px] text-muted-foreground" data-testid="roster-shown-count">Showing {shownEmployees.length} of {employees.length}</span>
          )}
        </div>
      )}
      {employees.length > 0 && shownEmployees.length === 0 && (
        <p className="text-xs text-muted-foreground mb-2" data-testid="roster-no-match">No one matches. Clear the search or pick All departments.</p>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {shownEmployees.map((e) => {
          const chip = statusChip(e.status);
          return (
            <button
              key={e.employeeId}
              onClick={() => navigate(labRoute(`/veritacomp-app/employee/${e.employeeId}`))}
              data-testid="employee-roster-row"
              className="text-left rounded-lg border border-border hover:border-primary/40 transition-colors p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-sm">{e.name}</span>
                <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
              </div>
              {e.title && <div className="text-xs text-muted-foreground">{e.title}</div>}
              <div className="mt-1.5 flex items-center gap-2 flex-wrap">
                <span className={`text-[10px] px-1.5 py-0.5 rounded border ${chip.cls}`}>{chip.label}</span>
                <span className="text-[11px] text-muted-foreground">{e.owedCount} test system{e.owedCount === 1 ? "" : "s"}</span>
                {e.assessedCount > 0 && <span className="text-[11px] text-emerald-700 dark:text-emerald-400">{e.assessedCount} assessed</span>}
                {e.gapCount > 0 && <span className="text-[11px] text-amber-700 dark:text-amber-400">{e.gapCount} gap{e.gapCount === 1 ? "" : "s"}</span>}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function CompetenciesOwedSection() {
  const activeLabId = useActiveLabId();
  const [expanded, setExpanded] = useState(false);
  const url = activeLabId ? `/api/labs/${activeLabId}/competency/owed` : null;
  const { data } = useQuery<OwedResponse>({
    queryKey: [url ?? "no-owed"],
    enabled: !!url,
    queryFn: async () => {
      const r = await fetch(`${API_BASE}${url}`, { headers: authHeaders() });
      if (!r.ok) throw new Error(`Failed to load owed competencies (${r.status})`);
      return r.json();
    },
  });
  if (!url || !data || data.totals.employees === 0) return null;
  const { totals, employees, timeline } = data;

  return (
    <div className="mb-6 rounded-xl border border-border bg-card/40">
      <button
        type="button"
        onClick={() => setExpanded((p) => !p)}
        className="w-full flex items-center gap-2 px-4 py-3 text-left"
        data-testid="owed-section-toggle"
      >
        <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${expanded ? "" : "-rotate-90"}`} />
        <Link2 className="h-4 w-4 shrink-0 text-primary" />
        <div className="flex-1 min-w-0">
          <div className="text-sm font-semibold">Competencies owed</div>
          <div className="text-xs text-muted-foreground">Derived from each person's VeritaStaff&#8482; instrument assignments</div>
        </div>
        <span className="text-xs text-muted-foreground shrink-0">{totals.owed} owed</span>
        {totals.overdue > 0 && (
          <span className="text-xs px-2 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-300/60 shrink-0" data-testid="owed-overdue-badge">
            {totals.overdue} overdue
          </span>
        )}
        {totals.gaps > 0 && (
          <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-300/60 shrink-0" data-testid="owed-gap-badge">
            {totals.gaps} gap{totals.gaps === 1 ? "" : "s"}
          </span>
        )}
      </button>

      {expanded && (
        <div className="px-4 pb-4 space-y-3">
          <p className="text-xs text-muted-foreground leading-relaxed">
            What each person owes comes from the instruments assigned to them in VeritaStaff&#8482;, on the CLIA timeline
            ({timeline.join(" → ")}). A <span className="text-amber-700 dark:text-amber-300 font-medium">gap</span> is an assigned instrument that no competency program covers yet.
          </p>
          {employees.map((emp) => (
            <div key={emp.employeeId} className="rounded-lg border border-border bg-background p-3">
              <div className="flex items-center justify-between gap-2 mb-2">
                <div className="min-w-0">
                  <span className="text-sm font-medium">{emp.name || `Employee #${emp.employeeId}`}</span>
                  {emp.title && <span className="text-xs text-muted-foreground ml-2">{emp.title}</span>}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {(() => { const c = statusChip(emp.status); return (
                    <span className={`text-[10px] px-1.5 py-0.5 rounded border ${c.cls}`} title={emp.status.reason || undefined}>{c.label}</span>
                  ); })()}
                  <span className="text-[11px] text-muted-foreground">
                    {emp.owedCount} owed{emp.gapCount > 0 ? ` · ${emp.gapCount} gap${emp.gapCount === 1 ? "" : "s"}` : ""}
                  </span>
                </div>
              </div>
              {emp.owed.length === 0 ? (
                <p className="text-xs text-muted-foreground italic">No instruments assigned in VeritaStaff&#8482;.</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {emp.owed.map((it) => (
                    <span
                      key={it.instrumentId}
                      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] ${it.covered ? "bg-muted/40 border-border" : "bg-amber-50 dark:bg-amber-950/30 border-amber-300/70"}`}
                      title={it.covered
                        ? `Covered by ${it.coverage?.programName || "a program"} (${it.coverage?.methodGroupName || "method group"}). Evaluator: ${it.evaluatorTitle}.`
                        : `No competency program covers this yet. Evaluator when set up: ${it.evaluatorTitle}.`}
                    >
                      <FlaskConical className="h-3 w-3 shrink-0 text-muted-foreground" />
                      <span className="font-medium">{it.instrumentName}</span>
                      {it.department && <span className="text-muted-foreground">· {it.department}</span>}
                      <span className={`px-1.5 py-0.5 rounded border text-[9px] uppercase ${complexityChipClass(it.complexity)}`}>{it.complexity}</span>
                      {!it.covered && (
                        <span className="inline-flex items-center gap-0.5 text-amber-700 dark:text-amber-300 font-medium">
                          <AlertTriangle className="h-3 w-3" /> gap
                        </span>
                      )}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Coverage map (required vs assessed matrix, dual orientation) ─────────────
// #48 Phase 3: the VeritaComp analog of VeritaCheck's coverage grid. Rows/cols
// toggle between By employee and By instrument; each cell is the required-vs-
// assessed verdict for that (person, instrument). Reuses /competency/owed.
function CompetencyCoverageMap() {
  const activeLabId = useActiveLabId();
  const [expanded, setExpanded] = useState(false);
  const [orient, setOrient] = useState<"employee" | "instrument">("employee");
  const url = activeLabId ? `/api/labs/${activeLabId}/competency/owed` : null;
  const { data } = useQuery<OwedResponse>({
    queryKey: [url ?? "no-owed"],
    enabled: !!url,
    queryFn: async () => {
      const r = await fetch(`${API_BASE}${url}`, { headers: authHeaders() });
      if (!r.ok) throw new Error(`Failed to load coverage (${r.status})`);
      return r.json();
    },
  });
  const emps = data?.employees ?? [];
  const instruments = useMemo(() => {
    const m = new Map<number, { id: number; name: string; dept: string | null }>();
    for (const e of emps) for (const o of e.owed) if (!m.has(o.instrumentId)) m.set(o.instrumentId, { id: o.instrumentId, name: o.instrumentName, dept: o.department });
    return Array.from(m.values()).sort((a, b) => (a.dept || "").localeCompare(b.dept || "") || a.name.localeCompare(b.name));
  }, [emps]);
  const lookup = useMemo(() => {
    const m = new Map<number, Map<number, OwedItem>>();
    for (const e of emps) { const im = new Map<number, OwedItem>(); for (const o of e.owed) im.set(o.instrumentId, o); m.set(e.employeeId, im); }
    return m;
  }, [emps]);
  if (!url || !data || data.totals.employees === 0 || instruments.length === 0) return null;

  const t = data.totals;
  const empOverdue = (e: OwedEmployee) => e.status.bucket === "overdue";
  const cellFor = (e: OwedEmployee, instId: number): CoverageCell => coverageCell(lookup.get(e.employeeId)?.get(instId), empOverdue(e));

  // Rows and columns per orientation.
  const rowsAreEmployees = orient === "employee";
  const cellBox = (cell: CoverageCell, rowLabel: string, colLabel: string) => {
    const s = CELL_STYLE[cell];
    return (
      <td key={rowLabel + colLabel} className="p-0.5 text-center">
        <div className={`h-6 w-6 mx-auto rounded flex items-center justify-center text-[10px] font-bold ${s.bg}`} title={cell === "na" ? "" : `${rowLabel} / ${colLabel}: ${s.label}`}>{s.short}</div>
      </td>
    );
  };
  const Legend = () => (
    <div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">
      <span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded bg-emerald-500/85 inline-block" />Assessed</span>
      <span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded bg-amber-400/85 inline-block" />Owed</span>
      <span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded bg-rose-500/85 inline-block" />Overdue</span>
      <span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded border border-dashed border-amber-400/70 inline-block" />Gap</span>
    </div>
  );

  return (
    <div className="mb-6 rounded-xl border border-border bg-card/40">
      <button type="button" onClick={() => setExpanded((p) => !p)} className="w-full flex items-center gap-2 px-4 py-3 text-left" data-testid="coverage-map-toggle">
        <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${expanded ? "" : "-rotate-90"}`} />
        <BarChart3 className="h-4 w-4 shrink-0 text-primary" />
        <div className="flex-1 min-w-0">
          <div className="text-sm font-semibold">Coverage map</div>
          <div className="text-xs text-muted-foreground">Required vs assessed, by employee or by instrument</div>
        </div>
        <span className="text-xs text-muted-foreground shrink-0">{t.assessed}/{t.owed} assessed</span>
        {t.overdue > 0 && <span className="text-xs px-2 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-300/60 shrink-0">{t.overdue} overdue</span>}
        {t.gaps > 0 && <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-300/60 shrink-0">{t.gaps} gaps</span>}
      </button>
      {expanded && (
        <div className="px-4 pb-4 space-y-3">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="inline-flex rounded-lg border border-border overflow-hidden text-xs">
              <button type="button" onClick={() => setOrient("employee")} className={`px-3 py-1.5 ${rowsAreEmployees ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground"}`} data-testid="coverage-map-by-employee">By employee</button>
              <button type="button" onClick={() => setOrient("instrument")} className={`px-3 py-1.5 border-l border-border ${!rowsAreEmployees ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground"}`} data-testid="coverage-map-by-instrument">By instrument</button>
            </div>
            <Legend />
          </div>
          <div className="overflow-auto max-h-[70vh] border border-border rounded-lg">
            <table className="text-xs border-collapse">
              <thead>
                <tr>
                  <th className="sticky left-0 top-0 z-20 bg-muted px-2 py-1.5 text-left font-medium min-w-[160px]">{rowsAreEmployees ? "Employee" : "Instrument"}</th>
                  {(rowsAreEmployees
                    ? instruments.map((i) => ({ key: i.id, label: i.name }))
                    : emps.map((e) => ({ key: e.employeeId, label: e.name || `#${e.employeeId}` }))
                  ).map((c: { key: number; label: string }) => (
                    <th key={c.key} className="sticky top-0 z-10 bg-muted px-1 py-1.5 font-medium text-muted-foreground max-w-[40px]">
                      <div className="truncate max-w-[80px] mx-auto" title={c.label}>{c.label}</div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rowsAreEmployees
                  ? emps.map((e) => (
                      <tr key={e.employeeId} className="border-t border-border/60">
                        <td className="sticky left-0 z-10 bg-card px-2 py-1 font-medium whitespace-nowrap max-w-[200px] truncate" title={e.name}>{e.name || `#${e.employeeId}`}</td>
                        {instruments.map((i) => cellBox(cellFor(e, i.id), e.name || `#${e.employeeId}`, i.name))}
                      </tr>
                    ))
                  : instruments.map((i) => (
                      <tr key={i.id} className="border-t border-border/60">
                        <td className="sticky left-0 z-10 bg-card px-2 py-1 font-medium whitespace-nowrap max-w-[200px] truncate" title={i.name}>{i.name}{i.dept ? <span className="text-muted-foreground font-normal"> · {i.dept}</span> : null}</td>
                        {emps.map((e) => cellBox(cellFor(e, i.id), e.name || `#${e.employeeId}`, i.name))}
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-muted-foreground">Each cell is the current-cycle verdict for that person and instrument: assessed (signed this cycle), owed, overdue, or a gap where no competency program covers the assignment. Blank means the instrument is not assigned to that person in VeritaStaff&#8482;.</p>
        </div>
      )}
    </div>
  );
}

// ── Program List View ──────────────────────────────────────────────────

function ProgramListView() {
  const [, navigate] = useLocation();
  const qc = useQueryClient();
  const { toast } = useToast();
  const readOnly = useIsReadOnly('veritacomp');
  // #84: a view-only seat is not a lapsed subscription; say which it is.
  const canRecord = useCanRecord();
  const lockReason = canRecord ? PERMISSION_REASONS.writeAccess : PERMISSION_REASONS.resubscribe;
  const [wizardOpen, setWizardOpen] = useState(false);
  // PR A (customer-blockers wave 2026-06-05, item #1): top-level "New
  // Assessment" path. Opens a small picker that lets the lab director go
  // straight from /veritacomp-app to a New Assessment dialog without
  // first clicking into a program. If only one program exists, the picker
  // skips itself and navigates directly.
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickedProgramId, setPickedProgramId] = useState<number | null>(null);
  // PR E1 (2026-06-05): survey bundle download.
  const [bundleOpen, setBundleOpen] = useState(false);
  const [bundlePeriod, setBundlePeriod] = useState<"12" | "24" | "all">("24");
  const [bundleBuilding, setBundleBuilding] = useState(false);
  const [bundleError, setBundleError] = useState<string | null>(null);
  // Wave I PR I4 (2026-06-06): bulk import historical assessments.
  const [bulkImportOpen, setBulkImportOpen] = useState(false);
  // Wave I PR I1 (2026-06-06): cohort sign-off (one program × N employees).
  const [cohortSignoffOpen, setCohortSignoffOpen] = useState(false);
  // 2026-10-14 (Michael): waived, non-technical and quizzes straight from the header, without first
  // building a program. QuickCompetencyDialog finds (or quietly sets up) the department's program.
  const [quickType, setQuickType] = useState<"waived" | "nontechnical" | null>(null);
  // 2026-10-16 (Sampson REQ-076): 30, 60 and 90-day new-hire evaluations, one per job title.
  const [evaluationOpen, setEvaluationOpen] = useState(false);
  const [quizHubOpen, setQuizHubOpen] = useState(false);

  // Multi-Lab Tier 2 Phase 3.5b: list reads from the lab-scoped endpoint.
  // Inner endpoints (programs/:id DELETE, assessments, quizzes) stay on
  // legacy URLs — their ownership check via user_id resolves correctly
  // in single-lab today.
  const activeLabId = useActiveLabId();
  const labRoute = useLabRoute();
  const programsListUrl = activeLabId
    ? `/api/labs/${activeLabId}/competency/programs`
    : `/api/competency/programs`;

  const { data: programs, isLoading, error } = useQuery<Program[]>({
    queryKey: [programsListUrl],
  });

  const deleteProgram = useMutation({
    mutationFn: async (id: number) => {
      const deleteUrl = activeLabId
        ? `${API_BASE}/api/labs/${activeLabId}/competency/programs/${id}`
        : `${API_BASE}/api/competency/programs/${id}`;
      const res = await fetch(deleteUrl, {
        method: "DELETE",
        headers: authHeaders(),
      });
      if (res.status === 409) {
        const body = await res.json().catch(() => ({}));
        if (body.code === "PROGRAM_HOLDS_QUIZZES") throw new Error(programHoldsQuizzesMessage(Number(body.quiz_count) || 0));
        throw new Error(programHoldsRecordsMessage(Number(body.record_count) || 0));
      }
      if (!res.ok) throw new Error("The program could not be deleted. Please try again.");
    },
    onSettled: () => qc.invalidateQueries({ queryKey: [programsListUrl] }),
  });

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8">
      {/* BUG-030: the button row wraps under the title on narrow screens (it ran 660px off a phone screen). */}
      <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 mb-8">
        <div className="md:shrink-0">
          <div className="flex items-center gap-2 mb-1">
            <h1 className="text-2xl font-bold tracking-tight">VeritaComp{"™"}</h1>
            <Badge variant="outline" className="text-xs bg-primary/5 text-primary border-primary/20">Beta</Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            CLIA Competency Assessment Management
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 md:justify-end">
          {/*
            * PR A (2026-06-05, customer-blockers wave item #1): top-level
            * "New Assessment". Skips the picker when only one program exists.
            * Friendly toast if zero programs (the lab director needs to
            * make a program first).
            */}
          {/* 2026-10-14 (Michael): "New Program" and "New Assessment" were the only way in to waived,
              non-technical and quizzes. These three go straight there; the program-based entries move
              under More. Technical competencies come from Competencies owed below. */}
          <PermissionTooltip disabled={readOnly} reason={lockReason}>
            <Button variant="outline" onClick={() => setQuickType("waived")} disabled={readOnly} data-testid="quick-waived">
              <Plus className="h-4 w-4 mr-1.5" />
              Waived competency
            </Button>
          </PermissionTooltip>
          <PermissionTooltip disabled={readOnly} reason={lockReason}>
            <Button variant="outline" onClick={() => setQuickType("nontechnical")} disabled={readOnly} data-testid="quick-nontechnical">
              <Plus className="h-4 w-4 mr-1.5" />
              Non-technical competency
            </Button>
          </PermissionTooltip>
          <PermissionTooltip disabled={readOnly} reason={lockReason}>
            <Button variant="outline" onClick={() => setEvaluationOpen(true)} disabled={readOnly} data-testid="quick-evaluation">
              <Plus className="h-4 w-4 mr-1.5" />
              New-hire evaluation
            </Button>
          </PermissionTooltip>
          <Button onClick={() => setQuizHubOpen(true)} data-testid="quick-quizzes">
            <HelpCircle className="h-4 w-4 mr-1.5" />
            Quizzes
          </Button>
          <CompetencyRegisterButton size="default" />
          <Button
            variant="outline"
            onClick={() => setBundleOpen(true)}
            data-fn="export"
            title="Bundle all locked competency PDFs + an Index workbook into one zip"
          >
            <Archive className="h-4 w-4 mr-1.5" />
            Survey Bundle
          </Button>
          {/* Wave I PR I4 (2026-06-06): bulk import historical assessments
              via xlsx. Lab director uploads a 6-column workbook; server
              validates then commits transactionally with locked = 1 +
              completion_date = assessment_date. */}
          <PermissionTooltip disabled={readOnly} reason={lockReason}>
            <Button
              variant="outline"
              onClick={() => setBulkImportOpen(true)}
              data-fn="import"
              disabled={readOnly}
              title="Load past competency dates from a template filled in with your people and methods"
            >
              <Upload className="h-4 w-4 mr-1.5" />
              Bulk Import
            </Button>
          </PermissionTooltip>
          {/* Wave I PR I1 (2026-06-06): cohort sign-off. Same program ×
              N employees with shared date / result / evaluator. Each row
              lands locked. For per-tech element notes, the director
              unlocks the individual assessment, edits, re-locks. */}
          <PermissionTooltip disabled={readOnly} reason={lockReason}>
            <Button
              variant="outline"
              onClick={() => setCohortSignoffOpen(true)}
              disabled={readOnly}
              title="Sign off N employees for one program in one action"
            >
              <Users className="h-4 w-4 mr-1.5" />
              Cohort Sign-off
            </Button>
          </PermissionTooltip>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" aria-label="More" data-testid="veritacomp-more">
                <MoreHorizontal className="h-4 w-4 mr-1.5" />
                More
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                disabled={readOnly}
                onSelect={() => {
                  const list = programs ?? [];
                  if (list.length === 0) {
                    toast({ title: "Create a program first", description: "Add a competency program before recording assessments." });
                    return;
                  }
                  if (list.length === 1) {
                    navigate(labRoute(`/veritacomp-app/${list[0].id}?newAssessment=1`));
                    return;
                  }
                  setPickerOpen(true);
                }}
              >
                <ClipboardCheck className="h-4 w-4 mr-2" /> Assessment in a program
              </DropdownMenuItem>
              <DropdownMenuItem disabled={readOnly} onSelect={() => setWizardOpen(true)}>
                <Plus className="h-4 w-4 mr-2" /> New program
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* 2026-10-11 (Michael Q74 part C): the competency clock in plain words, with the CFR text. */}
      <CompetencyTimingPanel />
      {/* #48: employee-centric competencies owed, derived from VeritaStaff, with gap detection */}
      <CompetenciesOwedSection />
      {/* 2026-10-08: weekly supervisor digest, director escalation, monthly 90/60/30 report */}
      <CompetencyRemindersCard />
      {/* 2026-12-03 (B16c): each person emailed their own due dates, off until the owner or an admin turns it on */}
      <CompetencyEmployeeDueEmailsCard />
      {/* 2026-10-13 (Michael Q157 = 1, Sampson REQ-057): optional month that every repeat annual moves into */}
      <CompetencyAnnualMonthCard />
      {/* 2026-11-06 (Michael 11/4, Q216 = 1): how often non-technical competency comes due at this site */}
      <CompetencyNontechnicalFrequencyCard />
      {/* 2026-12-07 (BUG-207, owner decision): what staff see after a quiz attempt, option 1 until the owner or an admin picks another */}
      <CompetencyQuizKeyVisibilityCard />
      {/* 2026-10-14 (Michael Q168 = 1): which analyzers share one competency */}
      <CompetencyMethodGroupsLinkCard />
      {/* #48 Phase 3: required-vs-assessed coverage map, toggle by employee / by instrument */}
      <CompetencyCoverageMap />
      {/* Employee-centric entry point (Phase 1 of the coverage-derived IA). */}
      <EmployeeRosterSection />

      {isLoading && (
        <div className="space-y-3">
          {[1, 2, 3].map(n => <div key={n} className="h-28 rounded-xl bg-muted/60 animate-pulse" />)}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
          Failed to load programs. Please refresh and try again.
        </div>
      )}

      {!isLoading && !error && programs?.length === 0 && (
        <div className="text-center py-16 rounded-xl border border-dashed border-border">
          <Users className="h-12 w-12 mx-auto text-muted-foreground/40 mb-3" />
          <p className="font-semibold mb-1">No competency programs yet</p>
          <p className="text-sm text-muted-foreground mb-5">
            Create your first competency program to get started.
          </p>
          <PermissionTooltip disabled={readOnly} reason={lockReason}>
            <Button onClick={() => setWizardOpen(true)} disabled={readOnly}>
              <Plus className="h-4 w-4 mr-1.5" />
              New Program
            </Button>
          </PermissionTooltip>
        </div>
      )}

      {!isLoading && !error && programs && programs.length > 0 && (
        <div className="space-y-5">
          {/* Grouped by department so the list lines up with the coverage map's
              department axis (Phase 1 of the coverage-derived IA). */}
          {Object.entries(
            programs.reduce((acc: Record<string, typeof programs>, p) => {
              const d = ((p.department || "").trim()) || "Other";
              (acc[d] = acc[d] || []).push(p);
              return acc;
            }, {})
          )
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([dept, deptPrograms]) => (
              <div key={dept}>
                <div className="flex items-center gap-2 mb-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{dept}</h3>
                  <span className="text-xs text-muted-foreground">{"·"} {deptPrograms.length} program{deptPrograms.length !== 1 ? "s" : ""}</span>
                  <div className="flex-1 border-t border-border/60 ml-2" />
                </div>
                <div className="space-y-3">
                  {deptPrograms.map(p => (
            <Card key={p.id} className="group hover:border-primary/30 transition-colors" data-testid={`program-card-${p.id}`}>
              <CardContent className="p-4">
                <div className="flex items-start gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-2 flex-wrap">
                      <span className="font-semibold text-sm leading-tight truncate">{p.name}</span>
                      <Badge variant="outline" className={`text-[10px] ${typeBadgeColor(p.type)}`}>
                        {typeIcon(p.type)}
                        <span className="ml-1">{typeLabel(p.type, p.record_kind)}</span>
                      </Badge>
                      <span className="text-xs text-muted-foreground">{p.department}</span>
                    </div>
                    <div className="flex items-center gap-4 text-xs text-muted-foreground">
                      <span className="flex items-center gap-1">
                        <Users size={12} />
                        {p.employeeCount} employee{p.employeeCount !== 1 ? "s" : ""}
                      </span>
                      <span className="flex items-center gap-1">
                        <ClipboardCheck size={12} />
                        {p.assessmentCount} assessment{p.assessmentCount !== 1 ? "s" : ""}
                      </span>
                      {p.map_id && (
                        <span className="flex items-center gap-1 text-primary">
                          <FlaskConical size={12} />
                          Linked to VeritaMap®
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {!readOnly && <DeleteConfirmDialog
                      name={p.name}
                      recordCount={p.assessmentCount}
                      quizCount={p.quizCount ?? 0}
                      onDelete={() => deleteProgram.mutateAsync(p.id)}
                    />}
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => navigate(labRoute(`/veritacomp-app/${p.id}`))}
                      className="gap-1"
                    >
                      Open
                      <ChevronRight className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
                  ))}
                </div>
              </div>
            ))}
        </div>
      )}

      {quickType && (
        <QuickCompetencyDialog
          type={quickType}
          programs={programs ?? []}
          onClose={() => setQuickType(null)}
          onCreated={() => qc.invalidateQueries({ queryKey: [programsListUrl] })}
        />
      )}
      {quizHubOpen && <QuizHubDialog programs={programs ?? []} onClose={() => setQuizHubOpen(false)} />}
      {evaluationOpen && (
        <NewHireEvaluationDialog
          programs={programs ?? []}
          onClose={() => setEvaluationOpen(false)}
          onCreated={() => qc.invalidateQueries({ queryKey: [programsListUrl] })}
        />
      )}

      {wizardOpen && (
        <NewProgramWizard
          programs={programs ?? []}
          onClose={() => setWizardOpen(false)}
          onCreated={(id) => {
            setWizardOpen(false);
            qc.invalidateQueries({ queryKey: [programsListUrl] });
            navigate(labRoute(`/veritacomp-app/${id}`));
          }}
        />
      )}

      {/*
        * PR A (2026-06-05): tiny program-picker for the top-level "New
        * Assessment" button when the lab has 2+ programs. Single-program
        * labs bypass this entirely (the button navigates directly).
        */}
      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>New Assessment</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 pt-2">
            <p className="text-sm text-muted-foreground">Which program is this assessment for?</p>
            <Select value={pickedProgramId ? String(pickedProgramId) : ""} onValueChange={v => setPickedProgramId(parseInt(v))}>
              <SelectTrigger><SelectValue placeholder="Select a program..." /></SelectTrigger>
              <SelectContent>
                {(programs ?? []).map(p => (
                  <SelectItem key={p.id} value={String(p.id)}>
                    {p.name} <span className="text-muted-foreground text-xs ml-1">{p.department}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => { setPickerOpen(false); setPickedProgramId(null); }}>Cancel</Button>
              <Button
                disabled={!pickedProgramId}
                onClick={() => {
                  if (!pickedProgramId) return;
                  const id = pickedProgramId;
                  setPickerOpen(false);
                  setPickedProgramId(null);
                  navigate(labRoute(`/veritacomp-app/${id}?newAssessment=1`));
                }}
              >
                Continue
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/*
        * PR E1 (2026-06-05): Survey Bundle download dialog. Period radio
        * (12 / 24 / all-time), POSTs to the bundle endpoint, then triggers
        * the zip download via the standard /api/zip/<token> route.
        */}
      <Dialog open={bundleOpen} onOpenChange={(v) => { if (!v) { setBundleError(null); } setBundleOpen(v); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Survey Bundle</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <p className="text-sm text-muted-foreground">
              Builds a zip containing every locked competency PDF for this lab in the selected window, plus an Index.xlsx workbook listing what is in the bundle. This is the artifact you hand a TJC surveyor on day 1.
            </p>
            <div className="space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Period</div>
              {(["12", "24", "all"] as const).map(opt => (
                <label key={opt} className="flex items-center gap-2 cursor-pointer">
                  <input type="radio" name="bundle-period" value={opt} checked={bundlePeriod === opt} onChange={() => setBundlePeriod(opt)} />
                  <span className="text-sm">
                    {opt === "12" ? "Last 12 months" : opt === "24" ? "Last 24 months (TJC look-back standard)" : "All-time (everything on file)"}
                  </span>
                </label>
              ))}
            </div>
            {bundleError && <div className="text-xs text-destructive">{bundleError}</div>}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setBundleOpen(false)} disabled={bundleBuilding}>Cancel</Button>
              <Button
                disabled={bundleBuilding || !activeLabId}
                onClick={async () => {
                  if (!activeLabId) return;
                  setBundleBuilding(true);
                  setBundleError(null);
                  try {
                    const periodMonths = bundlePeriod === "12" ? 12 : bundlePeriod === "24" ? 24 : null;
                    const r = await fetch(`${API_BASE}/api/labs/${activeLabId}/competency/survey-bundle`, {
                      method: "POST",
                      headers: { ...authHeaders(), "Content-Type": "application/json" },
                      body: JSON.stringify({ periodMonths }),
                    });
                    if (!r.ok) {
                      const err = await r.json().catch(() => ({}));
                      throw new Error(err.error || `HTTP ${r.status}`);
                    }
                    const data = await r.json();
                    // Native download: hit /api/zip/<token>. Same pattern as
                    // downloadPdfToken but for application/zip with attachment
                    // disposition. The server already sets the content type
                    // and filename, so a plain anchor click is enough.
                    const a = document.createElement("a");
                    a.href = `${API_BASE}/api/zip/${data.token}`;
                    a.download = data.filename || "VeritaComp_Bundle.zip";
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    toast({
                      title: "Survey bundle ready",
                      description: `${data.count} assessment${data.count === 1 ? "" : "s"} bundled${data.errorCount ? `, ${data.errorCount} skipped due to errors (see Index sheet)` : ""}.`,
                    });
                    setBundleOpen(false);
                  } catch (err: any) {
                    setBundleError(err?.message || "Bundle failed");
                  } finally {
                    setBundleBuilding(false);
                  }
                }}
              >
                {bundleBuilding ? "Building..." : "Build Bundle"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      {/* Wave I PR I4: bulk import dialog. Mounted as a sibling of the
          bundle dialog so both float above the main list. */}
      {activeLabId !== null && (
        <CompetencyBulkImportDialog
          open={bulkImportOpen}
          onOpenChange={setBulkImportOpen}
          labId={activeLabId}
        />
      )}
      {/* Wave I PR I1: cohort sign-off dialog. */}
      {activeLabId !== null && (
        <CompetencyCohortSignoffDialog
          open={cohortSignoffOpen}
          onOpenChange={setCohortSignoffOpen}
          labId={activeLabId}
        />
      )}
    </div>
  );
}

// ── Header shortcuts (2026-10-14, Michael) ──────────────────────────────
// Waived and non-technical competencies live in a program of that type per department. The shortcut
// asks only for the department: it opens the New Assessment form in that department's program, and
// sets the program up first when the department has none (name "<Department> waived testing
// competency" / "<Department> non-technical competency"; non-technical starts from the department's
// standard checklist, the same default as New Program).

function QuickCompetencyDialog({
  type,
  programs,
  onClose,
  onCreated,
}: {
  type: "waived" | "nontechnical";
  programs: Program[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const [, navigate] = useLocation();
  const labRoute = useLabRoute();
  const activeLabId = useActiveLabId();
  const { toast } = useToast();
  // A new-hire evaluation has its own button and is never a department's non-technical competency.
  const ofType = programs.filter(p => p.type === type && p.record_kind !== "evaluation");
  const deptOf = (p: Program) => ((p.department || "").trim()) || "Other";
  const [department, setDepartment] = useState<string>(ofType[0] ? deptOf(ofType[0]) : (type === "waived" ? "Point of Care" : DEPARTMENTS[0]));
  const inDept = ofType.filter(p => deptOf(p) === department);
  const [programId, setProgramId] = useState<number | null>(inDept[0]?.id ?? null);
  useEffect(() => { setProgramId(inDept[0]?.id ?? null); }, [department]); // eslint-disable-line react-hooks/exhaustive-deps
  // Non-technical, new program: the department's starting checklist, which can be changed before it is set up
  // (the old New Program wizard's checklist step; BUG-064).
  const [checklist, setChecklist] = useState(() => defaultChecklistFor(department));
  const [checklistOpen, setChecklistOpen] = useState(false);
  useEffect(() => { setChecklist(defaultChecklistFor(department)); }, [department]);
  const checklistBlank = checklist.length === 0 || checklist.some(it => !it.description.trim());
  const [busy, setBusy] = useState(false);
  const label = type === "waived" ? "Waived competency" : "Non-technical competency";
  const newName = `${department} ${type === "waived" ? "waived testing" : "non-technical"} competency`;
  // Departments that already have one of these come first, then the built-in names and the lab's own (Michael 2026-12-25).
  const deptOptions = Array.from(new Set([...ofType.map(deptOf), ...departmentChoices(DEPARTMENTS, programs, department)]));

  async function go() {
    if (programId) {
      navigate(labRoute(`/veritacomp-app/${programId}?newAssessment=1`));
      return;
    }
    setBusy(true);
    try {
      const url = activeLabId ? `${API_BASE}/api/labs/${activeLabId}/competency/programs` : `${API_BASE}/api/competency/programs`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          name: newName,
          department,
          type,
          mapId: null,
          checklistItems: type === "nontechnical" ? checklist : undefined,
        }),
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        throw new Error(e.error || "Could not set it up");
      }
      const data = await res.json();
      onCreated();
      navigate(labRoute(`/veritacomp-app/${data.id}?newAssessment=1`));
    } catch (e: any) {
      toast({ title: "Could not start the competency", description: e.message, variant: "destructive" });
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className={`${checklistOpen ? "max-w-xl" : "max-w-md"} max-h-[85vh] overflow-y-auto`}>
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 pt-1" data-testid={`quick-dialog-${type}`}>
          <p className="text-sm text-muted-foreground">
            {type === "waived"
              ? "Pick the department. The waived competency form opens next: two of the four methods for each waived test."
              : "Pick the department. The non-technical competency form opens next, with that department's checklist."}
          </p>
          <div>
            <label className="text-sm font-medium mb-1 block">Department</label>
            <DepartmentSelect choices={deptOptions} value={department} onChange={setDepartment} testId="quick-department"
              note="Continuing adds the department for everyone in your lab." />
          </div>
          {inDept.length > 1 && (
            <div>
              <label className="text-sm font-medium mb-1 block">Which one?</label>
              <Select value={programId ? String(programId) : ""} onValueChange={v => setProgramId(parseInt(v))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {inDept.map(p => <SelectItem key={p.id} value={String(p.id)}>{p.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          {department && inDept.length === 0 && (
            <p className="text-xs text-muted-foreground" data-testid="quick-will-create">
              {department} has no {type === "waived" ? "waived" : "non-technical"} competency yet. Continue sets up "{newName}" and opens the form.
            </p>
          )}
          {type === "nontechnical" && inDept.length === 0 && (
            <div className="rounded-md border border-border p-3 space-y-2" data-testid="quick-checklist">
              <div className="flex items-center justify-between gap-2">
                <div className="text-sm font-medium">Checklist: {checklist.length} item{checklist.length === 1 ? "" : "s"}</div>
                <Button type="button" variant="ghost" size="sm" className="h-7" onClick={() => setChecklistOpen(o => !o)} data-testid="quick-checklist-toggle">
                  {checklistOpen ? "Done" : "Review or change"}
                </Button>
              </div>
              {checklistOpen ? (
                <ChecklistItemsEditor items={checklist} onChange={setChecklist} />
              ) : (
                <p className="text-xs text-muted-foreground">
                  {checklist.slice(0, 4).map(it => it.description.split("\n")[0]).join(", ")}{checklist.length > 4 ? ", ..." : ""}
                </p>
              )}
              <p className="text-xs text-muted-foreground">You can change the checklist later on the competency's Overview tab.</p>
            </div>
          )}
          {type === "nontechnical" && programId != null && (
            <p className="text-xs text-muted-foreground">
              The form uses this competency's checklist.{" "}
              <button
                type="button"
                className="text-primary hover:underline"
                onClick={() => navigate(labRoute(`/veritacomp-app/${programId}?editChecklist=1`))}
                data-testid="quick-edit-checklist"
              >
                Change the checklist first
              </button>
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button onClick={go} disabled={busy || !department.trim() || (type === "nontechnical" && inDept.length === 0 && checklistBlank)} data-testid="quick-continue">{busy ? "Setting up..." : "Continue"}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// New-hire evaluation (2026-10-16, Natalie Lamb, Sampson Regional: "We have to do a 30 day, 60 day and 90 day eval
// on each employee when they are hired. I have 8 different job titles."). Each job title is its own program with its own
// checklist, titled Evaluation. Pick a job title that is already set up, or name a new one and enter its checklist; the
// evaluation form opens next with the 30, 60 and 90-day choices.
function NewHireEvaluationDialog({
  programs,
  onClose,
  onCreated,
}: {
  programs: Program[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const [, navigate] = useLocation();
  const labRoute = useLabRoute();
  const activeLabId = useActiveLabId();
  const { toast } = useToast();
  const NEW = "new";
  const evaluations = programs.filter(p => p.type === "nontechnical" && p.record_kind === "evaluation");
  const [choice, setChoice] = useState<string>(evaluations[0] ? String(evaluations[0].id) : NEW);
  const [jobTitle, setJobTitle] = useState("");
  const [department, setDepartment] = useState<string>(DEPARTMENTS[0]);
  const [checklist, setChecklist] = useState<EditableChecklistItem[]>([{ label: checklistLabel(0), description: "", stage: null }]);
  const [busy, setBusy] = useState(false);
  const isNew = choice === NEW;
  const newName = `${jobTitle.trim()} new-hire evaluation`;
  const nameTaken = isNew && jobTitle.trim() !== "" && evaluations.some(p => p.name.trim().toLowerCase() === newName.toLowerCase());
  const checklistBlank = checklist.length === 0 || checklist.some(it => !it.description.trim());
  const canContinue = !busy && (!isNew || (jobTitle.trim() !== "" && department.trim() !== "" && !nameTaken && !checklistBlank));
  const deptChoices = useMemo(() => departmentChoices(DEPARTMENTS, programs, department), [programs, department]);

  async function go() {
    if (!isNew) {
      navigate(labRoute(`/veritacomp-app/${choice}?newAssessment=1`));
      return;
    }
    setBusy(true);
    try {
      const url = activeLabId ? `${API_BASE}/api/labs/${activeLabId}/competency/programs` : `${API_BASE}/api/competency/programs`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ name: newName, department, type: "nontechnical", recordKind: "evaluation", mapId: null, checklistItems: checklist }),
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        throw new Error(e.error || "Could not set it up");
      }
      const data = await res.json();
      onCreated();
      navigate(labRoute(`/veritacomp-app/${data.id}?newAssessment=1`));
    } catch (e: any) {
      toast({ title: "Could not start the evaluation", description: e.message, variant: "destructive" });
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className={`${isNew ? "max-w-xl" : "max-w-md"} max-h-[85vh] overflow-y-auto`}>
        <DialogHeader>
          <DialogTitle>New-hire evaluation</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 pt-1" data-testid="evaluation-dialog">
          <p className="text-sm text-muted-foreground">
            30, 60 and 90-day evaluations, dated from the hire date. Each job title has its own checklist. The evaluation form opens next.
          </p>
          <div>
            <label className="text-sm font-medium mb-1 block">Job title</label>
            <Select value={choice} onValueChange={setChoice}>
              <SelectTrigger data-testid="evaluation-job-title"><SelectValue /></SelectTrigger>
              <SelectContent>
                {evaluations.map(p => <SelectItem key={p.id} value={String(p.id)}>{p.name}</SelectItem>)}
                <SelectItem value={NEW}>Add a job title...</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {isNew && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-sm font-medium mb-1 block">New job title</label>
                  <Input value={jobTitle} onChange={e => setJobTitle(e.target.value)} placeholder="e.g. Phlebotomist" maxLength={80} data-testid="evaluation-new-title" />
                </div>
                <div>
                  <label className="text-sm font-medium mb-1 block">Department</label>
                  <DepartmentSelect choices={deptChoices} value={department} onChange={setDepartment} testId="evaluation-department"
                    note="Continuing adds the department for everyone in your lab." />
                </div>
              </div>
              {nameTaken && <p className="text-xs text-destructive">"{newName}" is already set up. Pick it from the list instead.</p>}
              <div className="rounded-md border border-border p-3 space-y-2" data-testid="evaluation-checklist">
                <div className="text-sm font-medium">Evaluation items</div>
                <ChecklistItemsEditor items={checklist} onChange={setChecklist} stages />
                <p className="text-xs text-muted-foreground">Set each item's stage, or leave it on Every stage. A 30-day evaluation shows the 30-Day and every-stage items. You can change these later on the evaluation's Overview tab.</p>
              </div>
            </>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button onClick={go} disabled={!canContinue} data-testid="evaluation-continue">{busy ? "Setting up..." : "Continue"}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// Every quiz in the lab in one list. A quiz belongs to a competency program (its Element 6 picker
// matches the program's method groups), so Open and New quiz land on that program's Quizzes tab.
function QuizHubDialog({ programs, onClose }: { programs: Program[]; onClose: () => void }) {
  const [, navigate] = useLocation();
  const labRoute = useLabRoute();
  const readOnly = useIsReadOnly("veritacomp");
  const { data: rows, isLoading } = useQuery<Array<QuizListItem & { program: Program }>>({
    queryKey: ["veritacomp-quiz-hub", programs.map(p => p.id).join(",")],
    queryFn: async () => {
      const out: Array<QuizListItem & { program: Program }> = [];
      for (const p of programs) {
        const r = await fetch(`${API_BASE}/api/veritacomp/programs/${p.id}/quizzes`, { headers: authHeaders() });
        if (!r.ok) continue;
        const qs: QuizListItem[] = await r.json();
        // System-default quizzes (user_id 0) come back for every program; list only the lab's own.
        for (const q of qs) if (q.program_id === p.id) out.push({ ...q, program: p });
      }
      return out;
    },
  });
  const [newFor, setNewFor] = useState<number | null>(programs[0]?.id ?? null);
  const progLabel = (p: Program) => `${((p.department || "").trim()) || "Other"} \u00B7 ${p.name}`;

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Quizzes</DialogTitle>
        </DialogHeader>
        <div className="space-y-4" data-testid="quiz-hub">
          {programs.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Quizzes belong to a competency. Start a waived or non-technical competency first, or a program under More.
            </p>
          ) : (
            <div className="rounded-md border border-border p-3 space-y-2">
              <div className="text-sm font-medium">New quiz</div>
              {programs.length > 1 && (
                <Select value={newFor ? String(newFor) : ""} onValueChange={v => setNewFor(parseInt(v))}>
                  <SelectTrigger data-testid="quiz-hub-program"><SelectValue placeholder="Which competency is it for?" /></SelectTrigger>
                  <SelectContent>
                    {programs.map(p => <SelectItem key={p.id} value={String(p.id)}>{progLabel(p)}</SelectItem>)}
                  </SelectContent>
                </Select>
              )}
              <Button
                size="sm"
                disabled={!newFor || readOnly}
                onClick={() => navigate(labRoute(`/veritacomp-app/${newFor}?tab=quizzes&newQuiz=1`))}
                data-testid="quiz-hub-new"
              >
                <Plus className="h-4 w-4 mr-1.5" /> New quiz{programs.length === 1 ? ` for ${programs[0].name}` : ""}
              </Button>
            </div>
          )}
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">Your quizzes</div>
            {isLoading ? (
              <div className="h-16 rounded-md bg-muted/40 animate-pulse" />
            ) : !rows || rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">No quizzes yet.</p>
            ) : (
              <div className="divide-y divide-border rounded-md border border-border">
                {rows.map(q => (
                  <div key={q.id} className="flex items-center justify-between gap-2 px-3 py-2">
                    <div className="min-w-0">
                      <div className="text-sm font-medium truncate">{q.title || q.method_group_name || `Quiz ${q.id}`}</div>
                      <div className="text-xs text-muted-foreground truncate">{progLabel(q.program)}</div>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => navigate(labRoute(`/veritacomp-app/${q.program.id}?tab=quizzes`))}>
                      Open <ChevronRight className="h-3.5 w-3.5 ml-1" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Delete Confirm ──────────────────────────────────────────────────────

// Michael 2026-11-06, Q184 = 1: a program holding competency records can't be deleted. The list's count shows the refusal as soon as
// the box opens, so there is no Delete button to try; if the list is out of date, the server's refusal lands in the same box.
// REQ-157 (2026-11-18): the same for a program that still has quizzes, since a quiz shows on the Quiz tab only under its program.
function DeleteConfirmDialog({ name, recordCount, quizCount, onDelete }: { name: string; recordCount: number; quizCount: number; onDelete: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const refusal = failure ?? (recordCount > 0 ? programHoldsRecordsMessage(recordCount) : quizCount > 0 ? programHoldsQuizzesMessage(quizCount) : null);
  const confirmDelete = async () => {
    setDeleting(true);
    try {
      await onDelete();
      setOpen(false);
    } catch (e: any) {
      setFailure(e?.message || "The program could not be deleted. Please try again.");
    } finally {
      setDeleting(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => { setOpen(next); if (!next) setFailure(null); }}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-destructive hover:bg-destructive/10 shrink-0" title="Delete" data-testid="program-delete" data-fn="delete">
          <Trash2 className="h-4 w-4" />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-sm">
        <DialogHeader><DialogTitle>{refusal ? "This program can't be deleted" : "Delete Program?"}</DialogTitle></DialogHeader>
        {refusal ? (
          <p className="text-sm text-muted-foreground" data-testid="program-delete-refusal">{refusal}</p>
        ) : (
          <p className="text-sm text-muted-foreground">
            Are you sure you want to delete <span className="font-semibold text-foreground">"{name}"</span>? It holds no competency records. Its method groups and checklist items will be permanently removed.
          </p>
        )}
        <div className="flex justify-end gap-2 pt-2">
          {refusal ? (
            <Button variant="outline" size="sm" onClick={() => { setOpen(false); setFailure(null); }} data-testid="program-delete-close">Close</Button>
          ) : (
            <>
              <Button variant="outline" size="sm" onClick={() => setOpen(false)}>Cancel</Button>
              <Button variant="destructive" size="sm" onClick={confirmDelete} disabled={deleting} data-testid="program-delete-confirm">Delete</Button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── New Program Wizard ──────────────────────────────────────────────────

function NewProgramWizard({ programs, onClose, onCreated }: { programs: Program[]; onClose: () => void; onCreated: (id: number) => void }) {
  const { user } = useAuth();
  const activeLabId = useActiveLabId();
  const [step, setStep] = useState(1);
  const [name, setName] = useState("");
  const [department, setDepartment] = useState("Chemistry");
  const deptChoices = useMemo(() => departmentChoices(DEPARTMENTS, programs, department), [programs, department]);
  const [type, setType] = useState<"technical" | "waived" | "nontechnical">("technical");
  const [mapId, setMapId] = useState<number | null>(null);
  const [methodGroups, setMethodGroups] = useState<{ name: string; instruments: string[]; analytes: string[] }[]>([]);
  const [checklistItems, setChecklistItems] = useState<EditableChecklistItem[]>([]);
  const [creating, setCreating] = useState(false);

  // Fetch the active lab's VeritaMap maps. Without the lab-scoped URL,
  // multi-lab owners get every map they own across every lab, which leaks
  // cross-lab content into the competency program builder.
  const mapsUrl = activeLabId
    ? `/api/labs/${activeLabId}/veritamap/maps`
    : `/api/veritamap/maps`;
  const { data: maps } = useQuery<{ id: number; name: string }[]>({
    queryKey: [mapsUrl],
    enabled: type === "technical" || type === "waived",
  });

  // Fetch instruments from selected map
  const { data: mapInstruments } = useQuery<MapInstrument[]>({
    queryKey: ["/api/competency/map-instruments", mapId],
    enabled: !!mapId,
  });

  // Auto-suggest method groups from map instruments
  useEffect(() => {
    if (mapInstruments && mapInstruments.length > 0 && type === "technical") {
      const grouped: Record<string, { instruments: string[]; analytes: string[] }> = {};
      for (const inst of mapInstruments) {
        const key = `${inst.category} - ${inst.instrument_name}`;
        if (!grouped[key]) grouped[key] = { instruments: [], analytes: [] };
        grouped[key].instruments.push(inst.instrument_name);
        for (const t of inst.tests) {
          if (!grouped[key].analytes.includes(t.analyte)) {
            grouped[key].analytes.push(t.analyte);
          }
        }
      }
      setMethodGroups(Object.entries(grouped).map(([name, data]) => ({
        name,
        instruments: data.instruments,
        analytes: data.analytes,
      })));
    }
  }, [mapInstruments, type]);

  // Auto-populate checklist for nontechnical
  useEffect(() => {
    if (type === "nontechnical") {
      setChecklistItems(defaultChecklistFor(department));
    }
  }, [type, department]);

  const totalSteps = type === "technical" || type === "nontechnical" ? 3 : 2;

  async function handleCreate() {
    setCreating(true);
    try {
      const createUrl = activeLabId
        ? `${API_BASE}/api/labs/${activeLabId}/competency/programs`
        : `${API_BASE}/api/competency/programs`;
      const res = await fetch(createUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          name: name.trim(),
          department,
          type,
          mapId,
          methodGroups: type === "technical" ? methodGroups : undefined,
          checklistItems: type === "nontechnical" ? checklistItems.map(it => checklistItemPayload(it, null)) : undefined,
        }),
      });
      if (!res.ok) throw new Error("Failed to create program");
      const data = await res.json();
      onCreated(data.id);
    } catch {
      setCreating(false);
    }
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New Competency Program (Step {step}/{totalSteps})</DialogTitle>
        </DialogHeader>

        {step === 1 && (
          <div className="space-y-4">
            <div>
              <label className="text-sm font-medium mb-1 block">Program Name</label>
              <Input
                autoFocus
                placeholder="e.g., 2026 Annual Competency, Chemistry"
                value={name}
                onChange={e => setName(e.target.value)}
                maxLength={200}
              />
            </div>
            <div>
              <label className="text-sm font-medium mb-1 block">Department</label>
              <DepartmentSelect choices={deptChoices} value={department} onChange={setDepartment} testId="program-department"
                note="Creating this program adds the department for everyone in your lab." />
            </div>
            <div>
              <label className="text-sm font-medium mb-1 block">Competency Type</label>
              <div className="grid grid-cols-3 gap-2">
                {(["technical", "waived", "nontechnical"] as const).map(t => (
                  <button
                    key={t}
                    onClick={() => setType(t)}
                    className={`border rounded-lg p-3 text-left transition-colors ${type === t ? "border-primary bg-primary/5" : "border-border hover:border-primary/30"}`}
                  >
                    <div className="flex items-center gap-1.5 mb-1">
                      {typeIcon(t)}
                      <span className="text-xs font-semibold">{typeLabel(t)}</span>
                    </div>
                    <p className="text-[10px] text-muted-foreground leading-tight">
                      {t === "technical" ? "6 CLIA methods \u00D7 method groups" : t === "waived" ? "2 of 4 methods per test" : "Departmental checklist"}
                    </p>
                  </button>
                ))}
              </div>
            </div>
            {(type === "technical" || type === "waived") && maps && maps.length > 0 && (
              <div>
                <label className="text-sm font-medium mb-1 block">Link to VeritaMap{"®"} (optional)</label>
                <Select value={mapId ? String(mapId) : "none"} onValueChange={v => setMapId(v === "none" ? null : parseInt(v))}>
                  <SelectTrigger><SelectValue placeholder="Select a map..." /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No map</SelectItem>
                    {maps.map(m => <SelectItem key={m.id} value={String(m.id)}>{m.name}</SelectItem>)}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground mt-1">Import instruments and auto-suggest method groups from your test menu map.</p>
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
              <Button size="sm" disabled={!name.trim() || !department.trim()} onClick={() => setStep(2)}>
                {totalSteps === 2 && type === "waived" ? "Create Program" : "Next"}
                <ChevronRight className="h-3.5 w-3.5 ml-1" />
              </Button>
            </div>
          </div>
        )}

        {step === 2 && type === "technical" && (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Define method groups. Each group represents instruments/analytes that share the same operator workflow.
              {mapId ? " Groups have been auto-suggested from your VeritaMap®." : " Add groups manually."}
            </p>
            {methodGroups.map((g, i) => (
              <div key={i} className="border border-border rounded-lg p-3">
                <div className="flex items-center gap-2 mb-2">
                  <Input
                    value={g.name}
                    onChange={e => {
                      const updated = [...methodGroups];
                      updated[i] = { ...updated[i], name: e.target.value };
                      setMethodGroups(updated);
                    }}
                    className="text-sm"
                    placeholder="Method group name"
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
                    onClick={() => setMethodGroups(methodGroups.filter((_, j) => j !== i))}
                  >
                    <X size={14} />
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  {g.instruments.length} instrument(s) {"\u00B7"} {g.analytes.length} analyte(s)
                  {g.analytes.length > 0 && `: ${g.analytes.slice(0, 5).join(", ")}${g.analytes.length > 5 ? "..." : ""}`}
                </p>
              </div>
            ))}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setMethodGroups([...methodGroups, { name: "", instruments: [], analytes: [] }])}
            >
              <Plus size={13} className="mr-1" />
              Add Method Group
            </Button>
            <div className="flex justify-between pt-2">
              <Button variant="outline" size="sm" onClick={() => setStep(1)}>
                <ChevronLeft className="h-3.5 w-3.5 mr-1" /> Back
              </Button>
              <Button size="sm" disabled={methodGroups.length === 0} onClick={() => setStep(3)}>
                Next <ChevronRight className="h-3.5 w-3.5 ml-1" />
              </Button>
            </div>
          </div>
        )}

        {step === 2 && type === "nontechnical" && (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Customize the checklist items for this department. Items are pre-populated based on common {department} competency areas.
            </p>
            <ChecklistItemsEditor items={checklistItems} onChange={setChecklistItems} />
            <div className="flex justify-between pt-2">
              <Button variant="outline" size="sm" onClick={() => setStep(1)}>
                <ChevronLeft className="h-3.5 w-3.5 mr-1" /> Back
              </Button>
              <Button size="sm" disabled={checklistItems.length === 0 || checklistItems.some(it => !it.description.trim())} onClick={() => setStep(3)}>
                Next <ChevronRight className="h-3.5 w-3.5 ml-1" />
              </Button>
            </div>
          </div>
        )}

        {step === 2 && type === "waived" && (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Your waived testing competency program is ready to create. Waived test instruments will be managed within the program.
            </p>
            <div className="bg-muted/30 border border-border rounded-lg p-4">
              <div className="text-sm font-semibold mb-2">Program Summary</div>
              <div className="text-xs text-muted-foreground space-y-1">
                <div><strong>Name:</strong> {name}</div>
                <div><strong>Department:</strong> {department}</div>
                <div><strong>Type:</strong> Waived Testing Competency (WT.03.01.01)</div>
                {mapId && <div><strong>Linked Map:</strong> ID {mapId}</div>}
              </div>
            </div>
            <div className="flex justify-between pt-2">
              <Button variant="outline" size="sm" onClick={() => setStep(1)}>
                <ChevronLeft className="h-3.5 w-3.5 mr-1" /> Back
              </Button>
              <Button size="sm" disabled={creating} onClick={handleCreate}>
                {creating ? "Creating..." : "Create Program"}
              </Button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <div className="bg-muted/30 border border-border rounded-lg p-4">
              <div className="text-sm font-semibold mb-2">Program Summary</div>
              <div className="text-xs text-muted-foreground space-y-1">
                <div><strong>Name:</strong> {name}</div>
                <div><strong>Department:</strong> {department}</div>
                <div><strong>Type:</strong> {typeLabel(type)} Competency</div>
                {type === "technical" && <div><strong>Method Groups:</strong> {methodGroups.length}</div>}
                {type === "nontechnical" && <div><strong>Checklist Items:</strong> {checklistItems.length}</div>}
                {mapId && <div><strong>Linked VeritaMap®:</strong> ID {mapId}</div>}
              </div>
            </div>
            <div className="flex justify-between pt-2">
              <Button variant="outline" size="sm" onClick={() => setStep(2)}>
                <ChevronLeft className="h-3.5 w-3.5 mr-1" /> Back
              </Button>
              <Button size="sm" disabled={creating} onClick={handleCreate}>
                {creating ? "Creating..." : "Create Program"}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ── Program Detail View ────────────────────────────────────────────────

function ProgramDetailView({ programId }: { programId: number }) {
  // #84 Phase 3: VeritaComp writes need VeritaComp edit (server-enforced).
  const isReadOnly = useIsReadOnly("veritacomp");
  const [, navigate] = useLocation();
  const activeLabId = useActiveLabId();
  const qc = useQueryClient();
  // PR A (customer-blockers wave 2026-06-05, item #1): if the URL carries
  // ?newAssessment=1 (the top-level "New Assessment" button on the main
  // /veritacomp-app page navigates here with that param), default the
  // tab to Assessments and auto-open the New Assessment dialog so the
  // user doesn't have to click through.
  const initialNewAssessment = typeof window !== "undefined" && window.location.search.includes("newAssessment=1");
  // ?tab=quizzes (+ &newQuiz=1) from the header Quizzes list (2026-10-14).
  const initialQuizzes = typeof window !== "undefined" && window.location.search.includes("tab=quizzes");
  const initialNewQuiz = initialQuizzes && window.location.search.includes("newQuiz=1");
  const [activeTab, setActiveTab] = useState<"overview" | "assessments" | "employees" | "settings" | "quizzes">(initialNewAssessment ? "assessments" : initialQuizzes ? "quizzes" : "overview");
  const [newAssessmentOpen, setNewAssessmentOpen] = useState(initialNewAssessment && !isReadOnly);
  // Edit an existing UNSIGNED assessment: holds the assessment (with items) the
  // dialog opens against. Cleared on close.
  const [editingAssessment, setEditingAssessment] = useState<any | null>(null);

  // Lab-scoped program-detail when activeLabId is set. The legacy endpoint
  // pulls embedded employees by user_id which leaks across labs for
  // multi-lab owners; the lab-scoped variant scopes employees by lab_id.
  const programDetailUrl = activeLabId
    ? `/api/labs/${activeLabId}/competency/programs/${programId}`
    : `/api/competency/programs/${programId}`;
  const { data: program, isLoading } = useQuery<Program & { employees: Employee[]; assessments: Assessment[] }>({
    queryKey: [programDetailUrl],
  });

  if (isLoading) {
    return (
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8">
        <div className="h-64 rounded-xl bg-muted/60 animate-pulse" />
      </div>
    );
  }

  if (!program) {
    return (
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 text-center">
        <p className="text-muted-foreground">Program not found.</p>
        <Button variant="outline" className="mt-4" onClick={() => navigate(activeLabId ? `/labs/${activeLabId}/veritacomp-app` : "/veritacomp-app")}>
          <ChevronLeft className="h-4 w-4 mr-1" /> Back to Programs
        </Button>
      </div>
    );
  }

  // BUG-118 (Michael Q90 = 1, 2026-11-02): due dates come only from per-method sign-offs on the person's page, so a
  // technical program's New Assessment opens a person picker there instead of the whole-record form (an Annual signed
  // in that form left the person showing as due). Editing an existing record still opens the form.
  const technicalByPerson = program.type === "technical" && program.record_kind !== "evaluation";

  const tabs = [
    { key: "overview", label: "Overview", icon: BarChart3 },
    { key: "assessments", label: "Assessments", icon: ClipboardCheck },
    { key: "employees", label: "Employees", icon: Users },
    { key: "quizzes", label: "Quizzes", icon: ClipboardList },
    { key: "settings", label: "Settings", icon: Settings },
  ] as const;

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8">
      {/* Back + Header */}
      <Button variant="ghost" size="sm" className="mb-4 -ml-2" onClick={() => navigate(activeLabId ? `/labs/${activeLabId}/veritacomp-app` : "/veritacomp-app")}>
        <ChevronLeft className="h-4 w-4 mr-1" /> All Programs
      </Button>
      {/* BUG-064 sweep (BUG-030 class): the button row and the tab row ran past a phone screen (602px at 390). */}
      <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 mb-6">
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-1 flex-wrap">
            <h1 className="text-2xl font-bold tracking-tight">{program.name}</h1>
            <Badge variant="outline" className={`text-xs ${typeBadgeColor(program.type)}`}>
              {typeIcon(program.type)}
              <span className="ml-1">{typeLabel(program.type, program.record_kind)}</span>
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">{program.department} Department</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 md:shrink-0">
          {/* Wave G PR G1: paper worksheet download. Renders the six-element
              framework (or waived 4-method, or nontechnical checklist) with
              blank fields so the tech can hand-complete and the lab can
              transcribe back in. */}
          <Button
            variant="outline"
            onClick={async () => {
              if (!activeLabId) return;
              try {
                const r = await fetch(
                  `${API_BASE}/api/labs/${activeLabId}/competency/programs/${programId}/blank-template-pdf`,
                  { headers: authHeaders() }
                );
                if (!r.ok) throw new Error(await responseErrorText(r));
                const { token } = await r.json();
                const typeLabel = program.record_kind === "evaluation" ? "Evaluation" : program.type === "technical" ? "Technical" : program.type === "waived" ? "Waived" : "NonTechnical";
                const safeName = (program.name || "Program").replace(/[^a-zA-Z0-9_\- ]/g, "").trim();
                const date = labTodayIso();
                downloadPdfToken(token, `VeritaComp_BLANK_${typeLabel}_${safeName}_${date}.pdf`);
              } catch (err: any) {
                console.error("Print blank template failed:", err);
              }
            }}
            title="Download a blank worksheet for paper completion"
          >
            <FileDown className="h-4 w-4 mr-1.5" />
            Print Blank Template
          </Button>
          <Button onClick={() => setNewAssessmentOpen(true)} hidden={isReadOnly}>
            <Plus className="h-4 w-4 mr-1.5" />
            {program.record_kind === "evaluation" ? "New Evaluation" : "New Assessment"}
          </Button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex border-b border-border mb-6 gap-0 overflow-x-auto">
        {tabs.map(tab => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={`flex shrink-0 whitespace-nowrap items-center gap-1.5 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
              activeTab === tab.key
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground hover:border-border"
            }`}
          >
            <tab.icon size={14} />
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab content */}
      {activeTab === "overview" && <OverviewTab program={program} />}
      {activeTab === "assessments" && <AssessmentsTab program={program} onNewAssessment={() => setNewAssessmentOpen(true)} onEdit={(a) => setEditingAssessment(a)} />}
      {activeTab === "employees" && <EmployeesTab employees={program.employees || []} programId={program.id} programName={program.name} notApplicable={notApplicableSet(program)} />}
      {activeTab === "quizzes" && <QuizzesTab program={program} autoOpenNew={initialNewQuiz && !isReadOnly} />}
      {activeTab === "settings" && <SettingsTab program={program} />}

      {newAssessmentOpen && technicalByPerson && !editingAssessment && !isReadOnly && (
        <TechnicalPersonPickerDialog
          program={program}
          employees={program.employees || []}
          onClose={() => setNewAssessmentOpen(false)}
          onPick={(staffId) => navigate(activeLabId ? `/labs/${activeLabId}/veritacomp-app/employee/${staffId}` : `/veritacomp-app/employee/${staffId}`)}
        />
      )}
      {((newAssessmentOpen && !technicalByPerson) || editingAssessment) && !isReadOnly && (
        <NewAssessmentDialog
          key={editingAssessment ? `edit-${editingAssessment.id}` : "new"}
          program={program}
          employees={program.employees || []}
          editing={editingAssessment || undefined}
          onClose={() => { setNewAssessmentOpen(false); setEditingAssessment(null); }}
          onCreated={() => {
            setNewAssessmentOpen(false);
            setEditingAssessment(null);
            qc.invalidateQueries({ queryKey: [programDetailUrl] });
          }}
        />
      )}
    </div>
  );
}

// BUG-118: who to assess, then their person page. Same people the form offered (the program's list plus the VeritaStaff
// people assigned to its analyzers, less anyone Not applicable here); anyone not in VeritaStaff is named but cannot be
// picked, since the person page is a VeritaStaff page.
function TechnicalPersonPickerDialog({ program, employees, onClose, onPick }: {
  program: Program; employees: Employee[]; onClose: () => void; onPick: (staffEmployeeId: number) => void;
}) {
  const activeLabId = useActiveLabId();
  const eligibleUrl = activeLabId ? `/api/labs/${activeLabId}/competency/programs/${program.id}/eligible-employees` : null;
  const { data: eligible, isLoading } = useQuery<{ employees: Employee[] }>({
    queryKey: [eligibleUrl || "no-eligible-employees"],
    queryFn: async () => {
      const r = await fetch(`${API_BASE}${eligibleUrl}`, { headers: authHeaders() });
      if (!r.ok) return { employees: [] };
      return r.json();
    },
    enabled: !!eligibleUrl,
  });
  const na = notApplicableSet(program);
  const people = [...employees.filter(e => e.status === "active")];
  const seen = new Set(people.map(e => e.id));
  for (const e of eligible?.employees || []) if (!seen.has(e.id)) { people.push(e); seen.add(e.id); }
  const listed = people.filter(e => !na.has(e.id)).sort((a, b) => a.name.localeCompare(b.name));
  const linked = listed.filter(e => e.staff_employee_id);
  const unlinked = listed.filter(e => !e.staff_employee_id);
  const allNotApplicable = people.some(e => e.staff_employee_id && na.has(e.id));
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-md" data-testid="technical-person-picker">
        <DialogHeader>
          <DialogTitle>Record on the person's page</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 pt-1">
          <p className="text-sm text-muted-foreground">
            Technical competencies are recorded on each person's page, one analyzer at a time, so each sign-off moves that
            person's due date. Pick who you are assessing.
          </p>
          {isLoading ? (
            <div className="h-24 rounded-md bg-muted/60 animate-pulse" />
          ) : linked.length === 0 ? (
            <p className="text-sm" data-testid="technical-person-picker-empty">
              {allNotApplicable
                ? <>Everyone in VeritaStaff{"™"} on this competency is marked Not applicable. On the Employees tab, Applies again
                    brings a person back.</>
                : <>No one in this program is in VeritaStaff{"™"} yet. Add them in VeritaStaff{"™"} and assign their analyzers, then
                    record their competency from their page.</>}
            </p>
          ) : (
            <div className="max-h-72 overflow-y-auto rounded-md border border-border divide-y divide-border">
              {linked.map(e => (
                <button key={e.id} type="button" onClick={() => onPick(Number(e.staff_employee_id))}
                  data-testid={`technical-person-pick-${e.staff_employee_id}`}
                  className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted/60">
                  <span>{e.name}{e.title ? <span className="text-xs text-muted-foreground ml-1.5">{e.title}</span> : null}</span>
                  <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                </button>
              ))}
            </div>
          )}
          {unlinked.length > 0 && (
            <p className="text-xs text-muted-foreground" data-testid="technical-person-picker-unlinked">
              Not in VeritaStaff{"™"} yet: {unlinked.map(e => e.name).join(", ")}. Add them there to record their competency.
            </p>
          )}
          <div className="flex justify-end pt-1">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Non-technical checklist (Overview tab) ─────────────────────────────
// 2026-10-16 (BUG-064, Michael: "it appears we can no longer edit the checklists?"): the checklist could
// only be edited inside the New Program wizard, and the 10/14 header shortcut skips the wizard, so a
// program's checklist could not be changed at all once it existed. Saving replaces the program's list;
// assessments already saved keep their own copy of the items they were done on.

function ChecklistCard({ program }: { program: Program }) {
  const isReadOnly = useIsReadOnly("veritacomp");
  const qc = useQueryClient();
  const { toast } = useToast();
  const activeLabId = useActiveLabId();
  const programDetailKey = activeLabId
    ? `/api/labs/${activeLabId}/competency/programs/${program.id}`
    : `/api/competency/programs/${program.id}`;
  const isEval = program.type === "nontechnical" && program.record_kind === "evaluation";
  const current: EditableChecklistItem[] = (program.checklistItems || []).map(it => {
    const image = checklistPicture(program, it.image_id);
    return { label: it.label, description: it.description, stage: it.stage ?? null, image, imageId: image ? it.image_id ?? null : null };
  });
  const [editing, setEditing] = useState(() => !isReadOnly && typeof window !== "undefined" && window.location.search.includes("editChecklist=1"));
  const [draft, setDraft] = useState<EditableChecklistItem[]>(() => current.length ? current : defaultChecklistFor(program.department));
  const [saving, setSaving] = useState(false);
  const blank = draft.length === 0 || draft.some(it => !it.description.trim());

  const startEdit = () => { setDraft(current.length ? current : defaultChecklistFor(program.department)); setEditing(true); };

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(`${API_BASE}${programDetailKey}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ checklistItems: draft.map(it => checklistItemPayload(it, isEval ? it.stage ?? null : null)) }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: "Checklist not saved", description: err.error || `HTTP ${res.status}`, variant: "destructive" });
        return;
      }
      await qc.invalidateQueries({ queryKey: [programDetailKey] });
      setEditing(false);
      toast({ title: "Checklist saved", description: `${draft.length} item${draft.length === 1 ? "" : "s"}. New ${program.record_kind === "evaluation" ? "evaluations" : "assessments"} and the blank template use it now.` });
    } catch {
      toast({ title: "Checklist not saved", description: "Network error. Nothing was saved.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="border border-border rounded-lg p-4 bg-card" data-testid="checklist-card">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="text-sm font-semibold">Checklist</div>
        {!editing && !isReadOnly && (
          <Button size="sm" variant="outline" onClick={startEdit} data-testid="checklist-edit">
            <Pencil className="h-3.5 w-3.5 mr-1.5" />
            Edit checklist
          </Button>
        )}
      </div>
      {editing ? (
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">
            Add, reword, reorder or remove items. Saved assessments keep the items they were done on; an unsigned assessment reopened with Edit picks up this list.
          </p>
          <ChecklistItemsEditor items={draft} onChange={setDraft} stages={isEval} />
          <div className="flex justify-end gap-2 pt-1">
            <Button size="sm" variant="outline" onClick={() => { setEditing(false); setDraft(current); }} disabled={saving}>Cancel</Button>
            <Button size="sm" onClick={save} disabled={saving || blank} data-testid="checklist-save">
              {saving ? "Saving..." : "Save checklist"}
            </Button>
          </div>
        </div>
      ) : current.length === 0 ? (
        <p className="text-xs text-muted-foreground" data-testid="checklist-empty">
          No checklist items yet.{!isReadOnly && " Edit checklist adds them."}
        </p>
      ) : (
        <ol className="space-y-1.5 text-sm" data-testid="checklist-list">
          {current.map(it => (
            <li key={it.label} className="flex gap-2">
              <span className="font-bold text-muted-foreground w-7 shrink-0">{it.label}.</span>
              <div className="min-w-0">
                <span className="whitespace-pre-line">{it.description}</span>
                <QuizQuestionImage src={it.image} className="mt-1.5 max-h-48 max-w-full rounded border border-border bg-white object-contain" />
              </div>
              {isEval && (
                <Badge variant="outline" className="ml-auto shrink-0 h-5 text-[10px]" data-testid={`checklist-stage-badge-${it.label}`}>
                  {it.stage ? assessmentTypeLabel(it.stage) : "Every stage"}
                </Badge>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

// ── Overview Tab ───────────────────────────────────────────────────────

function OverviewTab({ program }: { program: Program & { employees: Employee[]; assessments: Assessment[] } }) {
  // #84 Phase 3: VeritaComp writes need VeritaComp edit (server-enforced).
  const isReadOnly = useIsReadOnly("veritacomp");
  const employees = program.employees || [];
  const assessments = program.assessments || [];
  const activeEmployees = employees.filter(e => e.status === "active");
  const notApplicable = notApplicableSet(program);
  const activeLabId = useActiveLabId();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [rebuilding, setRebuilding] = useState(false);
  // The lab's non-technical frequency (Q216 = 1). A new-hire evaluation has its own hire-date clock, so this isn't for it. Blank sends no due rows.
  const followsFrequency = program.type === "nontechnical" && program.record_kind !== "evaluation";
  const { data: ntFrequency } = useNontechnicalFrequency(followsFrequency);
  const { data: ntDue } = useNontechnicalDue(followsFrequency);

  // Shape A class sweep (2026-06-08). Walks every VeritaMap in the lab and
  // adds any method groups that are missing on this program (existing groups
  // are kept verbatim so director hand-edits survive). Surfaces the count
  // in a toast so the director knows what happened.
  async function rebuildMethodGroups() {
    if (!activeLabId) {
      toast({ title: "Lab not selected", description: "Switch into a specific lab before rebuilding.", variant: "destructive" });
      return;
    }
    const confirmed = window.confirm(
      "Rebuild Method Groups from every VeritaMap in this lab?\n\nExisting method groups will be kept exactly as-is (your hand-edits are preserved). Any method groups that exist in your lab's VeritaMaps but are missing from this program will be added."
    );
    if (!confirmed) return;
    setRebuilding(true);
    try {
      const r = await fetch(
        `${API_BASE}/api/labs/${activeLabId}/competency/programs/${program.id}/rebuild-method-groups`,
        { method: "POST", headers: authHeaders() }
      );
      if (!r.ok) {
        const err = await r.json().catch(() => ({ error: "Rebuild failed" }));
        throw new Error(err.error || "Rebuild failed");
      }
      const data = await r.json() as { created: number; kept: number; mapsScanned: number; message: string };
      toast({ title: "Method groups rebuilt", description: data.message });
      qc.invalidateQueries({ queryKey: [`/api/labs/${activeLabId}/competency/programs/${program.id}`] });
    } catch (e: any) {
      toast({ title: "Rebuild failed", description: e.message || "Try again in a moment.", variant: "destructive" });
    } finally {
      setRebuilding(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {[
          { label: "Employees", value: activeEmployees.filter(e => !notApplicable.has(e.id)).length, icon: Users },
          { label: "Assessments", value: assessments.length, icon: ClipboardCheck },
          { label: "Passing", value: assessments.filter(a => a.status === "pass").length, icon: CheckCircle2 },
          { label: "Remediation", value: assessments.filter(a => a.status === "remediation" || a.status === "fail").length, icon: AlertTriangle },
        ].map((s, i) => (
          <div key={i} className="border border-border rounded-lg p-3 bg-card">
            <div className="flex items-center gap-2 mb-1">
              <s.icon size={14} className="text-muted-foreground" />
              <span className="text-xs text-muted-foreground">{s.label}</span>
            </div>
            <div className="text-2xl font-bold">{s.value}</div>
          </div>
        ))}
      </div>

      {/* Program info */}
      <div className="border border-border rounded-lg p-4 bg-card">
        <div className="text-sm font-semibold mb-3">Program Details</div>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
          <div><span className="text-xs text-muted-foreground block">Type</span>{programKindLabel(program.type, program.record_kind)}</div>
          <div><span className="text-xs text-muted-foreground block">Department</span>{program.department}</div>
          <div><span className="text-xs text-muted-foreground block">Created</span>{labLocaleDate(program.created_at)}</div>
          {program.type === "technical" && (
            <div><span className="text-xs text-muted-foreground block">Method Groups</span>{program.methodGroups?.length || 0}</div>
          )}
          {program.type === "nontechnical" && (
            <div><span className="text-xs text-muted-foreground block">Checklist Items</span>{program.checklistItems?.length || 0}</div>
          )}
          {followsFrequency && !!ntFrequency?.months && (
            <div data-testid="program-nt-frequency"><span className="text-xs text-muted-foreground block">Comes due</span>{nontechnicalFrequencyLabel(ntFrequency.months)}</div>
          )}
          {program.map_id && (
            <div>
              <span className="text-xs text-muted-foreground block">Linked VeritaMap®</span>
              <Link href={`/veritamap-app/${program.map_id}`} className="text-primary hover:underline">Map #{program.map_id}</Link>
            </div>
          )}
        </div>
      </div>

      {program.type === "nontechnical" && <ChecklistCard program={program} />}

      {/* Employee roster */}
      <div className="border border-border rounded-lg p-4 bg-card">
        <div className="text-sm font-semibold mb-3">Employee Roster</div>
        {activeEmployees.length === 0 ? (
          <p className="text-xs text-muted-foreground">No employees added yet. Go to the Employees tab to add staff.</p>
        ) : (
          <div className="space-y-2">
            {activeEmployees.map(emp => {
              const empAssessments = assessments.filter(a => a.employee_id === emp.id);
              const latest = empAssessments[0];
              // BUG-115: someone marked Not applicable on this program is never "Not assessed" here.
              const na = notApplicable.has(emp.id);
              // With a frequency set, a due date that has passed outranks "Current" (Q216 = 1). Blank sends no due data, so this reads as before.
              const due = followsFrequency && !na ? ntDue?.items.find((i) => i.programId === program.id && i.employeeId === emp.id) : undefined;
              const lapsed = due?.bucket === "overdue";
              const statusColor = na ? "text-muted-foreground bg-muted" : lapsed ? "text-red-600 bg-red-500/10" : !latest ? "text-muted-foreground bg-muted" :
                latest.status === "pass" ? "text-emerald-600 bg-emerald-500/10" :
                "text-red-600 bg-red-500/10";
              const statusLabel = na ? "Not applicable" : lapsed ? "Overdue" : !latest ? "Not assessed" :
                latest.status === "pass" ? "Current" :
                latest.status === "fail" ? "Failed" : "Remediation";
              return (
                <div key={emp.id} className={`flex items-center justify-between gap-x-2 py-1.5 border-b border-border last:border-0 ${due ? "flex-wrap gap-y-1" : ""}`}>
                  <div className="min-w-0">
                    <span className="text-sm font-medium">{emp.name}</span>
                    <span className="text-xs text-muted-foreground ml-2">{emp.title}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {due && <span className={`text-[11px] ${nontechnicalDueClass(due)}`} data-testid={`roster-nt-due-${emp.id}`}>{nontechnicalDueText(due)}</span>}
                    <Badge variant="outline" className={`text-[10px] ${statusColor}`} data-testid={`roster-status-${emp.id}`}>{statusLabel}</Badge>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Method groups (technical only). Always rendered for technical programs
          so the rebuild button is reachable even when the program currently has
          zero method groups (e.g. a program created before the lab built its
          VeritaMaps). */}
      {program.type === "technical" && (
        <div className="border border-border rounded-lg p-4 bg-card">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="text-sm font-semibold">Method Groups</div>
            {activeLabId && !isReadOnly && (
              <Button
                size="sm"
                variant="outline"
                onClick={rebuildMethodGroups}
                disabled={rebuilding}
                title="Walk every VeritaMap in this lab and add any method groups missing from this program. Your existing groups are kept as-is."
              >
                {rebuilding ? "Rebuilding..." : "Rebuild from VeritaMap (lab-wide)"}
              </Button>
            )}
          </div>
          {program.methodGroups && program.methodGroups.length > 0 ? (
            <div className="space-y-2">
              {program.methodGroups.map(g => {
                const instruments = JSON.parse(g.instruments || "[]");
                const analytes = JSON.parse(g.analytes || "[]");
                return (
                  <div key={g.id} className="border border-border rounded-lg p-3">
                    <div className="font-medium text-sm">{g.name}</div>
                    <div className="text-xs text-muted-foreground mt-1">
                      <strong>Instruments:</strong> {instruments.join(", ") || "None"}
                    </div>
                    <div className="text-xs text-muted-foreground mt-0.5">
                      <strong>Analytes:</strong> {analytes.slice(0, 10).join(", ")}{analytes.length > 10 ? ` +${analytes.length - 10} more` : ""}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              No method groups yet. Click <strong>Rebuild from VeritaMap (lab-wide)</strong> to seed them from every map in this lab.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// ── Assessments Tab ──────────────────────────────────────────────────

// Local calendar date (YYYY-MM-DD) in the browser's timezone. Used as the
// default "Date signed" in the Sign & Complete dialog and to decide when a
// sign is back-dated (which requires written documentation). Deliberately not
// UTC: a lab in Phoenix signing at 8pm must still see today's date, not
// tomorrow's UTC date. When the picked date equals this value the client
// sends no signed_on_paper_date, so the server treats it as a normal same-day
// sign regardless of the server's own UTC clock.
function localTodayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function AssessmentsTab({ program, onNewAssessment, onEdit }: { program: Program & { assessments: Assessment[] }; onNewAssessment: () => void; onEdit: (a: any) => void }) {
  // #84 Phase 3: VeritaComp writes need VeritaComp edit (server-enforced).
  const isReadOnly = useIsReadOnly("veritacomp");
  const qc = useQueryClient();
  const activeLabId = useActiveLabId();
  const { toast } = useToast();
  const assessments = program.assessments || [];
  // NYS-CLEP labs assess 8 elements (adds El7 Safe Work Practices + El8 Delegated
  // Supervisory Functions, 10 NYCRR 58-1.2(d)); CLIA labs use 6. Drives the
  // completeness rule, the summary rows, and the Sign-gate so "every element"
  // means all 8 where 8 apply.
  const { data: memberships } = useMemberships();
  const isNys = (memberships || []).find((m) => m.labId === activeLabId)?.primaryRegime === "NYS-CLEP";
  const compElementCount = isNys ? 8 : 6;
  // Wave (cleanup): lab-scoped queryKey for this component's invalidations.
  // Matches the useQuery in ProgramDetailView at line ~1126 so cache misses
  // can't strand the UI after a mutation.
  const programDetailKey = activeLabId
    ? `/api/labs/${activeLabId}/competency/programs/${program.id}`
    : `/api/competency/programs/${program.id}`;
  // PR C: per-assessment element-document linker. null = closed; number = assessment id.
  const [docsAssessmentId, setDocsAssessmentId] = useState<number | null>(null);
  // Wave I PR I2: prior-year comparison dialog. Stores the open assessment + employee
  // so the dialog header can show "Smith on Hematology Annual" while it loads.
  const [priorYearTarget, setPriorYearTarget] = useState<{ id: number; employeeName: string } | null>(null);
  // Wave J PR J3 (2026-06-06): audit trail dialog. Same shape as the
  // prior-year target — id + employee name carry through to the dialog header.
  const [auditTarget, setAuditTarget] = useState<{ id: number; employeeName: string } | null>(null);
  // Prior approval (2026-07-06): Sign & Complete opens a dialog so a competency
  // signed on paper on an earlier date can be entered now. When the picked
  // date is not today, written documentation is required (server enforces it
  // too). null = closed.
  const [signTarget, setSignTarget] = useState<{ id: number; employeeName: string; assessmentDate: string } | null>(null);
  const [signDate, setSignDate] = useState("");
  const [signDoc, setSignDoc] = useState("");

  const downloadPdf = async (assessmentId: number) => {
    // Lab-scoped URL when activeLabId is set, so lab MEMBERS (not just the
    // program's original owner user_id) can mint the PDF. Mirrors the
    // deleteAssessment pattern below.
    const url = activeLabId
      ? `${API_BASE}/api/labs/${activeLabId}/competency/assessments/${assessmentId}/pdf`
      : `${API_BASE}/api/veritacomp/assessments/${assessmentId}/pdf`;
    const res = await fetch(url, {
      method: "GET",
      headers: authHeaders(),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      toast({
        title: "PDF download failed",
        description: err.error || `HTTP ${res.status}`,
        variant: "destructive",
      });
      return;
    }
    const { token } = await res.json();
    downloadPdfToken(token, `VeritaComp_${program.record_kind === "evaluation" ? "Evaluation" : "Assessment"}_${assessmentId}.pdf`);
  };

  const deleteAssessment = async (id: number) => {
    const deleteUrl = activeLabId
      ? `${API_BASE}/api/labs/${activeLabId}/competency/assessments/${id}`
      : `${API_BASE}/api/competency/assessments/${id}`;
    // Never invalidate (and let the row look deleted) on a rejected DELETE: a
    // locked assessment 409s and a foreign id 404s. Surface it. (Review 2026-07-09.)
    try {
      const res = await fetch(deleteUrl, { method: "DELETE", headers: authHeaders() });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: "Delete failed", description: err.error || `HTTP ${res.status}`, variant: "destructive" });
        return;
      }
    } catch {
      toast({ title: "Delete failed", description: "Network error. Nothing was deleted.", variant: "destructive" });
      return;
    }
    qc.invalidateQueries({ queryKey: [programDetailKey] });
  };

  // Sign & Complete: stamp completion_date + lock the assessment. Customer-
  // blockers wave 2026-06-05 (item #4). Once locked, the assessment row in
  // the list shows the completion badge and edits are refused server-side.
  //
  // Prior approval (2026-07-06): when signedOnPaperDate is an earlier date, the
  // paper date + written documentation are sent so the server records the
  // historical sign date (completion_date still marks the in-system entry). A
  // same-day sign sends neither field, so a normal sign is unchanged and the
  // server never spuriously demands documentation across a timezone boundary.
  const signComplete = async (id: number, signedOnPaperDate: string, documentation: string) => {
    const backDated = !!signedOnPaperDate && signedOnPaperDate !== localTodayISO();
    const body = backDated
      ? { signed_on_paper_date: signedOnPaperDate, documentation: documentation.trim() }
      : {};
    // Lab-scoped sign so a multi-lab owner signs within the ACTIVE lab, not by
    // a stale id that the legacy user_id-scoped route would accept in any lab.
    const signUrl = activeLabId
      ? `${API_BASE}/api/labs/${activeLabId}/competency/assessments/${id}/sign`
      : `${API_BASE}/api/competency/assessments/${id}/sign`;
    const res = await fetch(signUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      toast({ title: "Sign failed", description: err.error || `HTTP ${res.status}`, variant: "destructive" });
      return;
    }
    toast({ title: backDated ? "Prior approval signed and locked" : "Assessment signed and locked" });
    setSignTarget(null); setSignDate(""); setSignDoc("");
    qc.invalidateQueries({ queryKey: [programDetailKey] });
  };

  // Unlock: owner/admin only. Reopens a locked assessment so a mistake can
  // be corrected. Endpoint enforces role check server-side.
  const unlock = async (id: number) => {
    if (!activeLabId) return;
    const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/competency/assessments/${id}/unlock`, {
      method: "POST",
      headers: authHeaders(),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      toast({ title: "Unlock failed", description: err.error || `HTTP ${res.status}`, variant: "destructive" });
      return;
    }
    toast({ title: "Assessment unlocked" });
    qc.invalidateQueries({ queryKey: [programDetailKey] });
  };

  if (assessments.length === 0) {
    return (
      <div className="text-center py-12 border border-dashed border-border rounded-xl">
        <ClipboardCheck className="h-12 w-12 mx-auto text-muted-foreground/40 mb-3" />
        <p className="font-semibold mb-1">{program.record_kind === "evaluation" ? "No evaluations yet" : "No assessments yet"}</p>
        <p className="text-sm text-muted-foreground mb-5">{program.record_kind === "evaluation"
          ? (isReadOnly ? "Evaluations recorded for this job title will appear here." : "Record the first 30, 60 or 90-day evaluation.")
          : (isReadOnly ? "Assessments recorded for this program will appear here." : "Create your first competency assessment.")}</p>
        <Button onClick={onNewAssessment} hidden={isReadOnly}>
          <Plus className="h-4 w-4 mr-1.5" />
          {program.record_kind === "evaluation" ? "New Evaluation" : "New Assessment"}
        </Button>
      </div>
    );
  }

  // PR A (customer-blockers wave 2026-06-05, item #1): group assessments by
  // folder. "No folder" group is pinned to the top so a lab that hasn't
  // adopted folders yet sees the same flat list they had before.
  const FOLDER_NULL_LABEL = "No folder";
  const groupedAssessments = (() => {
    const map = new Map<string, typeof assessments>();
    for (const a of assessments) {
      const key = ((a as any).folder || "").trim() || FOLDER_NULL_LABEL;
      const arr = map.get(key) ?? [];
      arr.push(a);
      map.set(key, arr);
    }
    const labels = Array.from(map.keys());
    labels.sort((x, y) => {
      if (x === FOLDER_NULL_LABEL) return -1;
      if (y === FOLDER_NULL_LABEL) return 1;
      return x.localeCompare(y);
    });
    return labels.map(label => ({ label, items: map.get(label)! }));
  })();

  const renderAssessmentCard = (a: typeof assessments[number]) => {
    // Completeness (unsigned technical only): "In progress" until every element
    // for every covered test has data or N/A. Signed records keep their verdict.
    const locked = (a as any).locked === 1;
    const aItems = (a.items || []) as any[];
    const coveredGroups = Array.from(new Set(aItems.map((i) => i.method_group_id).filter((x) => x != null)))
      .map((id) => ({ id: Number(id), name: program.methodGroups?.find((m) => m.id === Number(id))?.name ?? undefined }));
    // Non-technical records and new-hire evaluations (BUG-090, 2026-10-20): unsigned and any item not yet met
    // (date + employee and supervisor initials) reads "In progress", so a partly filled evaluation saved along the
    // way is not shown as Satisfactory.
    const inProgress = !locked && (
      (program.type === "technical" && (aItems.length === 0 || incompleteElementCells(aItems, coveredGroups, compElementCount).length > 0)) ||
      (program.type === "nontechnical" && (aItems.length === 0 || aItems.some((i) => !i.passed)))
    );
    // Michael Q179 = 1: the overall status on an unsigned record is what its form says; entries nobody has marked read Needs review
    // and block a Pass sign-off (the server's own rule and text, recordPassProblem).
    const passBlock = !locked && !inProgress && a.status === "pass" ? recordPassProblem(program.type, aItems) : null;
    const passColor = inProgress || passBlock ? "text-amber-700 bg-amber-500/10 border-amber-500/30" :
      a.status === "pass" ? "text-emerald-600 bg-emerald-500/10 border-emerald-500/20" :
      a.status === "fail" ? "text-red-600 bg-red-500/10 border-red-500/20" :
      "text-amber-600 bg-amber-500/10 border-amber-500/20";
    const passLabel = inProgress ? "In progress"
      : passBlock ? "Needs review"
      : program.record_kind === "evaluation" ? (a.status === "pass" ? "Satisfactory" : a.status === "fail" ? "Unsatisfactory" : "Improvement plan")
      : a.status === "pass" ? "Pass" : a.status === "fail" ? "Fail" : "Remediation";
    return (
      <Card key={a.id} className="hover:border-primary/30 transition-colors">
            <CardContent className="p-4">
              {/* Narrow screens: the action buttons drop under the record and wrap; the button row was 395px wide and
                  pushed a 390px phone page sideways (found with BUG-090, 2026-10-20). */}
              <div className="flex flex-col sm:flex-row sm:items-start gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1 flex-wrap">
                    <span className="font-semibold text-sm">{a.employee_name}</span>
                    <Badge variant="outline" className={`text-[10px] ${passColor}`}>{passLabel}</Badge>
                    <span className="text-xs text-muted-foreground">{assessmentTypeLabel(a.assessment_type)}</span>
                    {(a as any).locked === 1 && (a as any).completion_date && (
                      <Badge variant="outline" className="text-[10px] text-emerald-700 bg-emerald-500/10 border-emerald-500/30">
                        Signed {labDayOf((a as any).completion_date)}
                      </Badge>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {a.assessment_date} {"\u00B7"} Evaluator: {a.evaluator_name || "N/A"} {"\u00B7"} {a.items?.length || 0} item(s)
                    {(a as any).review_period_start && (a as any).review_period_end && (
                      <> {"\u00B7"} Review: {(a as any).review_period_start} to {(a as any).review_period_end}</>
                    )}
                  </div>
                  {a.remediation_plan && (
                    <div className="text-xs text-amber-600 mt-1">Remediation: {a.remediation_plan}</div>
                  )}
                  {passBlock && !isReadOnly && (
                    <div className="text-xs text-amber-800 dark:text-amber-300 mt-1" data-testid="record-pass-blocked">{passBlock}</div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1 sm:shrink-0" data-testid="assessment-card-actions">
                  {(a as any).locked !== 1 && !isReadOnly && (
                    <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" title="Add or correct data on this assessment (specimen IDs, observer, QC dates, evaluator)" data-testid="edit-assessment" onClick={() => onEdit(a)}>
                      <Pencil className="h-3.5 w-3.5 mr-1" /> Edit
                    </Button>
                  )}
                  {(a as any).locked !== 1 && !isReadOnly && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8 px-2"
                      title={inProgress ? "Every element for every test needs data or N/A before you can sign" : "Sign and lock this assessment"}
                      onClick={() => {
                        if (inProgress) {
                          const missing = aItems.length === 0
                            ? "No competency data entered yet."
                            : incompleteElementCells(aItems, coveredGroups, compElementCount).slice(0, 8).join("; ");
                          toast({
                            title: "Cannot sign: assessment incomplete",
                            description: `Every element for every test needs data or N/A first. Still open: ${missing}`,
                            variant: "destructive",
                          });
                          return;
                        }
                        if (passBlock) {
                          toast({ title: "Cannot sign as a Pass", description: passBlock, variant: "destructive" });
                          return;
                        }
                        setSignTarget({ id: a.id, employeeName: a.employee_name, assessmentDate: a.assessment_date });
                        setSignDate(localTodayISO());
                        setSignDoc("");
                      }}
                    >
                      Sign &amp; Complete
                    </Button>
                  )}
                  {(a as any).locked === 1 && !isReadOnly && (
                    <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" title="Unlock (owner / admin only)" onClick={() => unlock(a.id)}>
                      Unlock
                    </Button>
                  )}
                  <Button variant="ghost" size="icon" className="h-8 w-8" title="Linked documents" onClick={() => setDocsAssessmentId(a.id)}>
                    <Paperclip className="h-4 w-4" />
                  </Button>
                  {/* Wave I PR I2: prior-year comparison. Opens a dialog showing
                      this employee's prior assessments for the same program
                      with per-element pass/fail/N-A so the LD spots regressions. */}
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 px-2 text-xs"
                    title="Compare to prior assessments for this employee on this program"
                    onClick={() => setPriorYearTarget({ id: a.id, employeeName: a.employee_name })}
                  >
                    Prior
                  </Button>
                  {/* Wave J PR J3: audit trail. Opens a dialog showing
                      who did what to this assessment row with before/after
                      diffs. Surveyor-defensible chain of custody. */}
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 px-2 text-xs"
                    title="Audit trail (who modified this assessment, when, and what changed)"
                    onClick={() => setAuditTarget({ id: a.id, employeeName: a.employee_name })}
                  >
                    Audit
                  </Button>
                  <Button variant="ghost" size="icon" className="h-8 w-8" title="Download PDF" onClick={() => downloadPdf(a.id)} data-testid="assessment-pdf" data-fn="export">
                    <FileDown className="h-4 w-4" />
                  </Button>
                  <ConfirmDialog
                    title="Delete Assessment?"
                    message={`Delete the ${a.assessment_date} assessment for ${a.employee_name}? This cannot be undone.`}
                    confirmLabel="Delete"
                    onConfirm={() => deleteAssessment(a.id)}
                  >
                    <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-destructive" title="Delete" hidden={isReadOnly} data-fn="delete">
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </ConfirmDialog>
                </div>
              </div>
              {/* Evaluation / non-technical checklist: its own items, Met or Not yet. The 6 CLIA elements below are for
                  technical and waived records; on an evaluation they showed six "Incomplete" rows that do not apply
                  (found with BUG-090, 2026-10-20). A signed record counts an item met when it has a date. */}
              {program.type === "nontechnical" && a.items && a.items.length > 0 && (
                <div className="mt-3 pt-3 border-t border-border" data-testid="assessment-card-items">
                  <div className="text-xs font-semibold mb-2">{program.record_kind === "evaluation" ? "Evaluation items" : "Checklist items"}</div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-muted-foreground border-b">
                          <th className="text-left py-1 pr-2">#</th>
                          <th className="text-left py-1 pr-2">Item</th>
                          <th className="text-center py-1">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(a.items as any[]).map((i, idx) => {
                          const date = i.nt_date_met || i.date_met || "";
                          const met = locked ? !!date : !!i.passed;
                          return (
                            <tr key={i.id ?? idx} className="border-b border-border/50">
                              <td className="py-1 pr-2">{i.nt_item_label || i.item_label || idx + 1}</td>
                              <td className="py-1 pr-2">
                                <div className="whitespace-pre-line">{i.nt_item_description || i.item_description || ""}</div>
                                <QuizQuestionImage src={checklistPicture(program, i.nt_item_image_id)} className="mt-1 max-h-32 max-w-full rounded border border-border bg-white object-contain" />
                              </td>
                              <td className="py-1 text-center">
                                <Badge className={met
                                  ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400 text-[10px]"
                                  : "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300 text-[10px]"}>
                                  {met ? (date ? `Met ${labDayOf(String(date))}` : "Met") : "Not yet"}
                                </Badge>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
              {/* 6-element summary table (technical and waived records) */}
              {program.type !== "nontechnical" && a.items && a.items.length > 0 && (
                <div className="mt-3 pt-3 border-t border-border">
                  <div className="text-xs font-semibold mb-2">{isNys ? "8 NYS CLEP Competency Elements" : "6 CLIA Competency Elements"}</div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-muted-foreground border-b">
                          <th className="text-left py-1 pr-2">#</th>
                          <th className="text-left py-1 pr-2">Element</th>
                          <th className="text-center py-1">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[
                          { num: 1, name: "Direct Observation of Routine Patient Test Performance" },
                          { num: 2, name: "Monitoring, Recording and Reporting of Test Results" },
                          { num: 3, name: "QC Performance" },
                          { num: 4, name: "Direct Observation of Instrument Maintenance" },
                          { num: 5, name: "Blind / PT Sample Performance" },
                          { num: 6, name: "Problem-Solving Assessment (Quiz)" },
                          // NYS-CLEP only (10 NYCRR 58-1.2(d)): elements 7 and 8.
                          ...(isNys ? [
                            { num: 7, name: "Safe Work Practices (NYS)" },
                            { num: 8, name: "Delegated Supervisory Functions (NYS)" },
                          ] : []),
                        ].map(el => {
                          const elItems = (a.items || []).filter((i: AssessmentItem) => (i.method_number) === el.num);
                          // Completeness rule (2026-09-27): an element is PASS only when it
                          // carries the data that element requires AND is passed; with no
                          // data it is INCOMPLETE, never PASS; N/A is a valid completion.
                          // For SIGNED/locked records we grandfather the recorded verdict
                          // (prior/historical rows were never scored per element and must
                          // not retroactively flip to Incomplete/FAIL).
                          let statusLabel: string;
                          if ((a as any).locked === 1) {
                            const scoredItems = elItems.filter((i: AssessmentItem) =>
                              !!i.passed || !!i.date_met || !!i.employee_initials || !!i.supervisor_initials || !!(i.evidence && String(i.evidence).trim())
                            );
                            statusLabel = elItems.length === 0
                              ? "N/A"
                              : scoredItems.length === 0
                                ? (a.status === "pass" ? "PASS" : a.status === "fail" ? "FAIL" : "N/A")
                                : (scoredItems.every((i: AssessmentItem) => i.passed) ? "PASS" : "FAIL");
                          } else {
                            const st: ElStatus | "none" = aggregateElementStatus(a.items || [], el.num);
                            // Michael Q179 = 1: this record isn't signed, so data with no Pass hasn't failed; nobody has marked it.
                            statusLabel = st === "pass" ? "PASS" : st === "fail" ? "Needs review" : st === "na" ? "N/A" : "Incomplete";
                          }
                          const badgeClass = statusLabel === "PASS"
                            ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400 text-[10px]"
                            : statusLabel === "FAIL"
                              ? "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400 text-[10px]"
                              : statusLabel === "Incomplete" || statusLabel === "Needs review"
                                ? "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300 text-[10px]"
                                : "bg-muted text-muted-foreground text-[10px]";
                          return (
                            <tr key={el.num} className="border-b border-border/50">
                              <td className="py-1 pr-2">{el.num}</td>
                              <td className="py-1 pr-2">{el.name}</td>
                              <td className="py-1 text-center">
                                <Badge className={badgeClass}>
                                  {statusLabel}
                                </Badge>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        );
      };

  return (
    <div className="space-y-5">
      {groupedAssessments.map(g => (
        <div key={g.label}>
          <div className="flex items-center gap-2 mb-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {g.label}
            </h3>
            <span className="text-xs text-muted-foreground">·</span>
            <span className="text-xs text-muted-foreground">{g.items.length} assessment{g.items.length === 1 ? "" : "s"}</span>
            <div className="flex-1 border-t border-border/60 ml-2" />
          </div>
          <div className="space-y-3">
            {g.items.map(renderAssessmentCard)}
          </div>
        </div>
      ))}
      {docsAssessmentId !== null && (
        <AssessmentDocumentsDialog
          assessmentId={docsAssessmentId}
          programType={program.type}
          onClose={() => setDocsAssessmentId(null)}
        />
      )}
      {/* Wave I PR I2: prior-year comparison dialog. Mounted at the
          AssessmentsTab scope so it works for any card the user clicks
          Prior on. Loads lazily (the useQuery is enabled only when open). */}
      <PriorYearComparisonDialog
        open={priorYearTarget !== null}
        onOpenChange={(v) => { if (!v) setPriorYearTarget(null); }}
        assessmentId={priorYearTarget?.id ?? 0}
        labId={activeLabId ?? null}
        employeeName={priorYearTarget?.employeeName ?? ""}
        programName={program.name}
      />
      {/* Wave J PR J3: audit trail dialog. Same mount scope as the
          prior-year dialog. Lazy-loads when opened. */}
      <AuditTrailDialog
        open={auditTarget !== null}
        onOpenChange={(v) => { if (!v) setAuditTarget(null); }}
        assessmentId={auditTarget?.id ?? 0}
        labId={activeLabId ?? null}
        employeeName={auditTarget?.employeeName ?? ""}
        programName={program.name}
      />
      {/* Prior approval (2026-07-06): Sign & Complete dialog. Defaults to
          today. Setting an earlier "Date signed" records a competency signed
          on paper before it was entered, and requires written documentation. */}
      <Dialog open={signTarget !== null} onOpenChange={(v) => { if (!v) { setSignTarget(null); setSignDate(""); setSignDoc(""); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Sign &amp; Complete</DialogTitle></DialogHeader>
          {signTarget && (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                Signing locks {signTarget.employeeName}&apos;s {signTarget.assessmentDate} assessment. Edits after signing require an owner or admin to unlock.
              </p>
              <div>
                <Label className="text-xs">Date signed</Label>
                <Input type="date" value={signDate} max={localTodayISO()} onChange={(e) => setSignDate(e.target.value)} data-testid="input-sign-date" />
                <p className="text-[11px] text-muted-foreground mt-1">
                  Defaults to today. If this competency was signed on paper earlier and is being entered now, set the actual date it was signed.
                </p>
              </div>
              {!!signDate && signDate !== localTodayISO() && (
                <div>
                  <Label className="text-xs">Written documentation <span className="text-red-600">(required)</span></Label>
                  <Textarea
                    value={signDoc}
                    onChange={(e) => setSignDoc(e.target.value)}
                    rows={3}
                    placeholder="Why is this being entered after the date it was signed? For example: signed on paper 1/27, transcribed into VeritaComp today. Attach the paper record under Linked documents."
                    data-testid="input-sign-documentation"
                  />
                  <p className="text-[11px] text-muted-foreground mt-1">
                    A signed date earlier than today is a prior approval. The reason is stored on the record and shown in the audit trail.
                  </p>
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => { setSignTarget(null); setSignDate(""); setSignDoc(""); }}>Cancel</Button>
            <Button
              disabled={!signTarget || (!!signDate && signDate !== localTodayISO() && !signDoc.trim())}
              onClick={() => signTarget && signComplete(signTarget.id, signDate, signDoc)}
              data-testid="button-confirm-sign"
            >
              Sign &amp; Complete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// AssessmentDocumentsDialog
//
// PR C of the VeritaComp wave (2026-06-05, item #2). Per-element URL-pointer
// linker for an existing assessment. Lab director picks one of the 6 CLIA
// elements, links a URL to evidence stored in their own SharePoint / Drive,
// the link appears under that element. Element 6 is the customer's primary
// pain point (quiz scans) but every element gets the same affordance.
type AssessmentElementDocument = {
  id: number;
  assessment_id: number;
  element_number: number;
  doc_type: string;
  title: string | null;
  url: string;
  storage_provider: string | null;
  expiration_date: string | null;
  created_at: string;
};

const ELEMENT_NAMES: Record<number, string> = {
  1: "Direct Observation of Routine Patient Test Performance",
  2: "Monitoring, Recording and Reporting of Test Results",
  3: "QC Performance",
  4: "Direct Observation of Instrument Maintenance",
  5: "Blind / PT Sample Performance",
  6: "Problem-Solving Assessment (Quiz)",
};

function AssessmentDocumentsDialog({ assessmentId, programType, onClose }: { assessmentId: number; programType: string; onClose: () => void }) {
  // #84 Phase 3: VeritaComp writes need VeritaComp edit (server-enforced).
  const isReadOnly = useIsReadOnly("veritacomp");
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const activeLabId = useActiveLabId();
  const [linkElement, setLinkElement] = useState<number | null>(null);

  const listUrl = activeLabId
    ? `/api/labs/${activeLabId}/competency/assessments/${assessmentId}/element-documents`
    : null;
  const { data: docs } = useQuery<AssessmentElementDocument[]>({
    queryKey: [listUrl ?? "no-element-docs"],
    queryFn: async () => {
      if (!listUrl) return [];
      const r = await fetch(`${API_BASE}${listUrl}`, { headers: authHeaders() });
      if (!r.ok) return [];
      return r.json();
    },
    enabled: !!listUrl,
  });

  async function createDoc(payload: { docType: string; title: string; url: string; storageProvider: string; expirationDate: string }) {
    if (!activeLabId || linkElement === null) throw new Error("Active lab and element required");
    const r = await fetch(`${API_BASE}/api/labs/${activeLabId}/competency/assessments/${assessmentId}/elements/${linkElement}/documents`, {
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

  async function deleteDoc(id: number) {
    if (!activeLabId) return;
    const r = await fetch(`${API_BASE}/api/labs/${activeLabId}/competency/element-documents/${id}`, {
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

  const docTypeLabel = (v: string) => COMP_DOC_TYPES.find(t => t.value === v)?.label || v;
  // BUG-116: a technical record's documents go with its six elements; a waived or non-technical record has one list.
  const byElement = documentsByElement(programType);
  const sections = documentSections(programType, docs ?? [], ELEMENT_NAMES);

  return (
    <>
      <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Linked Documents</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            {byElement ? "Link evidence per CLIA element." : "Link evidence for this record."} Quiz scans, observation notes, QC records: anything a surveyor would ask to see. VeritaAssure stores only the URL; your file stays in your SharePoint, Drive, or other lab-controlled storage.
          </p>
          <div className="space-y-4 pt-2">
            {sections.map(sec => {
              const n = sec.element;
              const list = sec.docs;
              return (
                <div key={sec.heading} className="border border-border rounded-md p-3" data-testid={byElement ? `docs-element-${n}` : "docs-record"}>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs font-semibold text-muted-foreground shrink-0">{sec.heading}</span>
                      <span className="text-xs truncate">{sec.subheading}</span>
                    </div>
                    <Button variant="outline" size="sm" className="shrink-0" onClick={() => setLinkElement(n)} hidden={isReadOnly}>
                      <Plus size={12} className="mr-1" /> Link
                    </Button>
                  </div>
                  {list.length === 0 ? (
                    <p className="text-xs text-muted-foreground italic">No documents linked.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {list.map(d => (
                        <div key={d.id} className="flex items-center gap-2 text-xs">
                          <Badge variant="outline" className="text-[10px] shrink-0">{docTypeLabel(d.doc_type)}</Badge>
                          <a href={d.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline truncate inline-flex items-center gap-1 min-w-0">
                            <ExternalLink size={11} />
                            {d.title || d.url}
                          </a>
                          <ConfirmDialog
                            title="Unlink document?"
                            message="This removes the link from VeritaComp. The underlying file in your own storage is not affected."
                            confirmLabel="Unlink"
                            onConfirm={() => deleteDoc(d.id)}
                          >
                            <Button variant="ghost" size="icon" className="h-6 w-6 ml-auto text-muted-foreground hover:text-destructive shrink-0" title="Unlink" hidden={isReadOnly} data-fn="delete">
                              <Trash2 size={11} />
                            </Button>
                          </ConfirmDialog>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>
      <DocumentLinkDialog
        open={linkElement !== null}
        onOpenChange={(v) => { if (!v) setLinkElement(null); }}
        title={linkElement !== null && byElement ? `Link Document: Element ${linkElement}` : "Link Document"}
        docTypes={COMP_DOC_TYPES}
        onSubmit={createDoc}
      />
    </>
  );
}

// ── Employees Tab ──────────────────────────────────────────────────────

function EmployeesTab({ employees, programId, programName, notApplicable }: { employees: Employee[]; programId: number; programName: string; notApplicable: Set<number> }) {
  // #84 Phase 3: VeritaComp writes need VeritaComp edit (server-enforced).
  const isReadOnly = useIsReadOnly("veritacomp");
  const qc = useQueryClient();
  const { toast } = useToast();
  const activeLabId = useActiveLabId();
  // Wave (cleanup): lab-scoped queryKey so mutations actually invalidate the
  // useQuery in ProgramDetailView (~line 1126). The unscoped form was a no-op
  // on multi-lab accounts after the Tier 2 cutover.
  const programDetailKey = activeLabId
    ? `/api/labs/${activeLabId}/competency/programs/${programId}`
    : `/api/competency/programs/${programId}`;
  const employeesListKey = activeLabId
    ? `/api/labs/${activeLabId}/competency/employees`
    : `/api/competency/employees`;
  const [addOpen, setAddOpen] = useState(false);
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [hireDate, setHireDate] = useState("");
  const [lisInitials, setLisInitials] = useState("");

  const createEmployee = useMutation({
    mutationFn: async () => {
      const url = activeLabId
        ? `${API_BASE}/api/labs/${activeLabId}/competency/employees`
        : `${API_BASE}/api/competency/employees`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ name: name.trim(), title, hireDate: hireDate || null, lisInitials: lisInitials || null }),
      });
      if (!res.ok) throw new Error("Failed to add employee");
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [programDetailKey] });
      qc.invalidateQueries({ queryKey: [employeesListKey] });
      setAddOpen(false);
      setName("");
      setTitle("");
      setHireDate("");
      setLisInitials("");
    },
  });

  const deactivate = async (id: number) => {
    const deleteUrl = activeLabId
      ? `${API_BASE}/api/labs/${activeLabId}/competency/employees/${id}`
      : `${API_BASE}/api/competency/employees/${id}`;
    try {
      const res = await fetch(deleteUrl, { method: "DELETE", headers: authHeaders() });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: "Could not deactivate", description: err.error || `HTTP ${res.status}`, variant: "destructive" });
        return;
      }
    } catch {
      toast({ title: "Could not deactivate", description: "Network error. No change was made.", variant: "destructive" });
      return;
    }
    qc.invalidateQueries({ queryKey: [programDetailKey] });
  };

  // BUG-115 (2026-10-28): take one person off THIS program only, or put them back. Their status, VeritaStaff record,
  // other programs and saved assessments are untouched (server/competencyNotApplicable.ts).
  const [naBusy, setNaBusy] = useState<number | null>(null);
  const setNotApplicable = async (emp: Employee, on: boolean) => {
    if (!activeLabId) return;
    setNaBusy(emp.id);
    try {
      const base = `${API_BASE}/api/labs/${activeLabId}/competency/programs/${programId}/not-applicable`;
      const res = on
        ? await fetch(base, { method: "POST", headers: { "Content-Type": "application/json", ...authHeaders() }, body: JSON.stringify({ employeeId: emp.id }) })
        : await fetch(`${base}/${emp.id}`, { method: "DELETE", headers: authHeaders() });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: "No change made", description: err.error || `HTTP ${res.status}`, variant: "destructive" });
        return;
      }
      await qc.invalidateQueries({ queryKey: [programDetailKey] });
      toast({ title: on ? `${emp.name}: Not applicable` : `${emp.name}: applies again`, description: on ? `Taken off ${programName} only. Still active everywhere else.` : `${programName} applies to ${emp.name} again.` });
    } catch {
      toast({ title: "No change made", description: "Network error.", variant: "destructive" });
    } finally {
      setNaBusy(null);
    }
  };
  const activeCount = employees.filter(e => e.status === "active").length;
  const naCount = employees.filter(e => e.status === "active" && notApplicable.has(e.id)).length;

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <p className="text-sm text-muted-foreground" data-testid="employees-count">
          {activeCount} active employee(s){naCount > 0 && `, ${naCount} not applicable to this competency`}
        </p>
        <Dialog open={addOpen} onOpenChange={setAddOpen}>
          <DialogTrigger asChild>
            <Button size="sm" hidden={isReadOnly}><UserPlus className="h-4 w-4 mr-1.5" />Add Employee</Button>
          </DialogTrigger>
          <DialogContent className="max-w-sm">
            <DialogHeader><DialogTitle>Add Employee</DialogTitle></DialogHeader>
            <form
              onSubmit={e => { e.preventDefault(); if (name.trim()) createEmployee.mutate(); }}
              className="space-y-3"
            >
              <Input autoFocus placeholder="Full name" value={name} onChange={e => setName(e.target.value)} />
              <Input placeholder="Title (e.g., Medical Laboratory Scientist)" value={title} onChange={e => setTitle(e.target.value)} />
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-xs text-muted-foreground">Hire Date</label>
                  <Input type="date" value={hireDate} onChange={e => setHireDate(e.target.value)} />
                </div>
                <div>
                  <label className="text-xs text-muted-foreground">LIS Initials</label>
                  <Input placeholder="MV" value={lisInitials} onChange={e => setLisInitials(e.target.value)} maxLength={10} />
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setAddOpen(false)}>Cancel</Button>
                <Button type="submit" size="sm" disabled={!name.trim() || createEmployee.isPending}>
                  {createEmployee.isPending ? "Adding..." : "Add"}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      </div>

      {employees.length === 0 ? (
        <div className="text-center py-12 border border-dashed border-border rounded-xl">
          <Users className="h-12 w-12 mx-auto text-muted-foreground/40 mb-3" />
          <p className="font-semibold mb-1">No employees yet</p>
          <p className="text-sm text-muted-foreground mb-5">Add employees to begin competency assessments.</p>
        </div>
      ) : (
        <div className="border border-border rounded-lg overflow-auto max-h-[70vh]">
          <table className="w-full text-sm">
            <thead className="[&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-muted">
              <tr className="bg-muted/50 border-b border-border">
                <th className="text-left p-3 font-medium text-xs">Name</th>
                <th className="text-left p-3 font-medium text-xs">Title</th>
                <th className="text-left p-3 font-medium text-xs">Hire Date</th>
                <th className="text-left p-3 font-medium text-xs">LIS</th>
                <th className="text-left p-3 font-medium text-xs">Status</th>
                <th className="text-left p-3 font-medium text-xs">This competency</th>
                <th className="p-3 w-10"></th>
              </tr>
            </thead>
            <tbody>
              {employees.map(emp => {
                const na = notApplicable.has(emp.id);
                return (
                <tr key={emp.id} className="border-b border-border last:border-0" data-testid={`employee-row-${emp.id}`}>
                  <td className="p-3 font-medium">{emp.name}</td>
                  <td className="p-3 text-muted-foreground">{emp.title || "-"}</td>
                  <td className="p-3 text-muted-foreground">{emp.hire_date || "-"}</td>
                  <td className="p-3 text-muted-foreground">{emp.lis_initials || "-"}</td>
                  <td className="p-3">
                    <Badge variant="outline" className={`text-[10px] ${emp.status === "active" ? "text-emerald-600 bg-emerald-500/10" : "text-muted-foreground bg-muted"}`}>
                      {emp.status}
                    </Badge>
                  </td>
                  <td className="p-3">
                    {emp.status === "active" && (
                      <div className="flex items-center gap-2">
                        {na && <Badge variant="outline" className="text-[10px] text-muted-foreground bg-muted" data-testid={`na-badge-${emp.id}`}>Not applicable</Badge>}
                        {!isReadOnly && activeLabId && (na ? (
                          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={naBusy === emp.id} onClick={() => setNotApplicable(emp, false)} data-testid={`na-clear-${emp.id}`}>
                            Applies again
                          </Button>
                        ) : (
                          <ConfirmDialog
                            title="Not applicable to this competency?"
                            message={`Mark ${emp.name} Not applicable on ${programName}? This competency stops listing them as Not assessed and leaves them out of New Assessment. They stay active in VeritaStaff and in every other competency, and anything already saved here is kept. You can undo it here with Applies again.`}
                            confirmLabel="Mark not applicable"
                            onConfirm={() => setNotApplicable(emp, true)}
                          >
                            <Button variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={naBusy === emp.id} data-testid={`na-mark-${emp.id}`}>
                              Mark not applicable
                            </Button>
                          </ConfirmDialog>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="p-3">
                    {emp.status === "active" && !isReadOnly && (
                      <ConfirmDialog
                        title="Deactivate in every competency?"
                        message={`Deactivate ${emp.name} in VeritaComp? This takes them off EVERY competency program in this lab, not just ${programName}. Their records are kept. To take them off only this competency, use Not applicable instead.`}
                        confirmLabel="Deactivate everywhere"
                        onConfirm={() => deactivate(emp.id)}
                      >
                        <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-destructive" title="Deactivate in every competency program" aria-label={`Deactivate ${emp.name} in every competency program`} data-testid={`deactivate-${emp.id}`} data-fn="delete">
                          <X size={14} />
                        </Button>
                      </ConfirmDialog>
                    )}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ── Settings Tab ──────────────────────────────────────────────────────

function SettingsTab({ program }: { program: Program }) {
  // #84 Phase 3: VeritaComp writes need VeritaComp edit (server-enforced).
  const isReadOnly = useIsReadOnly("veritacomp");
  const qc = useQueryClient();
  const { toast } = useToast();
  const activeLabId = useActiveLabId();
  // Wave (cleanup): lab-scoped detail queryKey for invalidation after PUT.
  const programDetailKey = activeLabId
    ? `/api/labs/${activeLabId}/competency/programs/${program.id}`
    : `/api/competency/programs/${program.id}`;
  const [name, setName] = useState(program.name);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    const putUrl = activeLabId
      ? `${API_BASE}/api/labs/${activeLabId}/competency/programs/${program.id}`
      : `${API_BASE}/api/competency/programs/${program.id}`;
    try {
      const res = await fetch(putUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: "Save failed", description: err.error || `HTTP ${res.status}`, variant: "destructive" });
        return;
      }
      qc.invalidateQueries({ queryKey: [programDetailKey] });
    } catch {
      toast({ title: "Save failed", description: "Network error. Nothing was saved.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border border-border rounded-lg p-4 bg-card">
        <div className="text-sm font-semibold mb-3">Program Settings</div>
        <div className="space-y-3 max-w-md">
          <div>
            <label className="text-xs text-muted-foreground block mb-1">Program Name</label>
            <Input value={name} onChange={e => setName(e.target.value)} disabled={isReadOnly} />
          </div>
          <Button size="sm" onClick={save} disabled={saving || !name.trim()} hidden={isReadOnly}>
            {saving ? "Saving..." : "Save Changes"}
          </Button>
        </div>
      </div>

      <div className="border border-border rounded-lg p-4 bg-card">
        <div className="text-sm font-semibold mb-2">Program Information</div>
        <div className="text-xs text-muted-foreground space-y-1">
          <div>Type: {typeLabel(program.type, program.record_kind)}</div>
          <div>Department: {program.department}</div>
          <div>Created: {new Date(program.created_at).toLocaleString()}</div>
          <div>Last Updated: {new Date(program.updated_at).toLocaleString()}</div>
        </div>
      </div>
    </div>
  );
}

// ── New Assessment Dialog (Full Redesign) ──────────────────────────────

const SAMPLE_TYPES = [
  "CAP PT Survey",
  "College of American Pathologists",
  "Internal Blind",
  "External QC Sample",
  "Other",
];

interface TechElementData {
  passed: boolean;
  // Element 1
  el1_specimen_id: string;
  el1_observer_initials: string;
  el1_na: boolean;
  el1_na_justification: string;
  // Element 2
  el2_evidence: string;
  el2_date: string;
  el2_na: boolean;
  el2_na_justification: string;
  // Element 3
  el3_qc_date: string;
  el3_na: boolean;
  el3_na_justification: string;
  // Element 4
  el4_date_observed: string;
  el4_observer_initials: string;
  el4_na: boolean;
  el4_na_justification: string;
  // Element 5
  el5_sample_type: string;
  el5_sample_id: string;
  el5_acceptable: boolean | null;
  el5_na: boolean;
  el5_na_justification: string;
  // Element 6
  el6_quiz_id: string;
  el6_score: number | null;
  el6_date_taken: string;
  el6_na: boolean;
  el6_na_justification: string;
  // Elements 7 & 8: NYS CLEP only (10 NYCRR 58-1.2(d), HR S8). Rendered and
  // submitted only when the active lab is NYS-CLEP; null on CLIA labs.
  el7_date_observed: string;
  el7_observer_initials: string;
  el7_na: boolean;
  el7_na_justification: string;
  el8_function_assessed: string;
  el8_date: string;
  el8_na: boolean;
  el8_na_justification: string;
}

function emptyTechElement(): TechElementData {
  return {
    passed: false,
    el1_specimen_id: "", el1_observer_initials: "",
    el1_na: false, el1_na_justification: "",
    el2_evidence: "", el2_date: "",
    el2_na: false, el2_na_justification: "",
    el3_qc_date: "",
    el3_na: false, el3_na_justification: "",
    el4_date_observed: "", el4_observer_initials: "",
    el4_na: false, el4_na_justification: "",
    el5_sample_type: "", el5_sample_id: "", el5_acceptable: null,
    el5_na: false, el5_na_justification: "",
    el6_quiz_id: "", el6_score: null, el6_date_taken: "",
    el6_na: false, el6_na_justification: "",
    el7_date_observed: "", el7_observer_initials: "",
    el7_na: false, el7_na_justification: "",
    el8_function_assessed: "", el8_date: "",
    el8_na: false, el8_na_justification: "",
  };
}

interface WaivedItemData {
  methodNumber: number;
  evidence: string;
  date: string;
  initials: string;
  passed: boolean;
  specimens?: WaivedSpecimen[];
}

interface NonTechItemData {
  dateMet: string;
  empInitials: string;
  supInitials: string;
}

function NewAssessmentDialog({
  program,
  employees,
  onClose,
  onCreated,
  editing,
}: {
  program: Program;
  employees: Employee[];
  onClose: () => void;
  onCreated: () => void;
  // When set, the dialog edits this existing (UNSIGNED) assessment instead of
  // creating a new one: state hydrates from editing.items and submit PUTs.
  editing?: any;
}) {
  const { toast } = useToast();
  const activeLabId = useActiveLabId();
  // NYS CLEP: a New York (CLIA-exempt) lab assesses the 8-element CLEP framework
  // (adds Element 7 Safe Work Practices + Element 8 Delegated Supervisory
  // Functions, 10 NYCRR 58-1.2(d) HR S8). CLIA labs stay at 6. Drives which
  // element sub-forms render and the item-build loop bound below.
  const { data: memberships } = useMemberships();
  const isNys = (memberships || []).find(m => m.labId === activeLabId)?.primaryRegime === "NYS-CLEP";
  const elementCount = isNys ? 8 : 6;
  // Parking lot #59 (Michael's Option 2): the program's own employee list is
  // empty for labs that onboard staff through VeritaStaff, so also offer the
  // lab's active roster members assigned to this program's instruments. The
  // server auto-bridges them into competency_employees, so the ids returned
  // here are valid assessment employee_ids.
  const eligibleUrl = activeLabId ? `/api/labs/${activeLabId}/competency/programs/${program.id}/eligible-employees` : null;
  const { data: eligible } = useQuery<{ employees: Employee[]; matchedBy: string; instruments: string[] }>({
    queryKey: [eligibleUrl || "no-eligible-employees"],
    queryFn: async () => {
      const r = await fetch(`${API_BASE}${eligibleUrl}`, { headers: authHeaders() });
      if (!r.ok) return { employees: [], matchedBy: "none", instruments: [] };
      return r.json();
    },
    enabled: !!eligibleUrl,
  });
  const activeEmployees = useMemo(() => {
    const rosterHire = new Map((eligible?.employees || []).map(e => [e.id, e.hire_date] as const));
    const list = employees.filter(e => e.status === "active")
      .map(e => (!e.hire_date && rosterHire.get(e.id) ? { ...e, hire_date: rosterHire.get(e.id)! } : e));
    const seen = new Set(list.map(e => e.id));
    for (const e of eligible?.employees || []) {
      if (!seen.has(e.id)) { list.push(e); seen.add(e.id); }
    }
    // BUG-115: people marked Not applicable on this program are not offered (the server refuses them too); a record
    // being edited keeps its own person.
    const na = notApplicableSet(program);
    return list.filter(e => !na.has(e.id) || e.id === editing?.employee_id);
  }, [employees, eligible, program.notApplicable, editing?.employee_id]);
  // Hint count = roster members assigned to this program's instruments (whether
  // or not they were already bridged on an earlier open), so the hint is stable.
  const rosterOnlyCount = (eligible?.employees || []).length;
  // A new record starts with NO person chosen. Defaulting to the first name on the list filed a Sampson
  // new-hire evaluation under the wrong employee (BUG-090, 2026-10-20); the Save button stays disabled
  // until a person is picked. Editing keeps the record's own employee.
  const [employeeId, setEmployeeId] = useState<number | null>(editing?.employee_id ?? null);
  const [assessmentType, setAssessmentType] = useState(editing?.assessment_type || "initial");
  const [assessmentDate, setAssessmentDate] = useState(editing?.assessment_date || labTodayIso());
  // Customer-blockers wave 2026-06-05: review period (item #5 from VeritaComp
  // deep-dive). Defaults: end = assessment date, start = end minus 365 days.
  const [reviewPeriodEnd, setReviewPeriodEnd] = useState(editing?.review_period_end || labTodayIso());
  const [reviewPeriodStart, setReviewPeriodStart] = useState(() => {
    if (editing?.review_period_start) return editing.review_period_start;
    return labDaysFromToday(-365);
  });
  // Folder added 2026-06-05 PR A (customer-blockers wave item #1): free-text
  // grouping label so labs can organize a growing list of assessments by
  // their own ad-hoc structure (department, year, test system, whatever
  // they want). The autocomplete <datalist> below pulls the lab's already-
  // used folders so a lab settles into ~5-10 stable values organically.
  const [folder, setFolder] = useState(editing?.folder || "");
  const { data: knownFolders } = useQuery<Array<{ folder: string; count: number }>>({
    queryKey: [activeLabId ? `/api/labs/${activeLabId}/competency/folders` : "no-folders"],
    queryFn: async () => {
      if (!activeLabId) return [];
      const r = await fetch(`${API_BASE}/api/labs/${activeLabId}/competency/folders`, { headers: authHeaders() });
      if (!r.ok) return [];
      return r.json();
    },
    enabled: !!activeLabId,
  });

  // Wave I PR I3 (2026-06-06): PT sample picker. Holds the method_group_id
  // the picker is currently open against, so onSelect updates the right
  // row's el5_sample_id / el5_acceptable fields. null = picker closed.
  const [ptPickerMgId, setPtPickerMgId] = useState<number | null>(null);

  // Wave F PR F4: qualified observers (LD / TC / TS) for the Element 1 + 4
  // observer-initials Select. BUG-075 (2026-10-27): Elements 1 and 4 pick
  // from this list only (the server refuses anyone else on a new or changed
  // value); an empty list shows a prompt to add the observer in VeritaStaff.
  const { data: qualifiedObservers, isLoading: observersLoading } = useQuery<QualifiedObserver[]>({
    queryKey: [activeLabId ? `/api/labs/${activeLabId}/staff/qualified-observers` : "no-observers"],
    queryFn: async () => {
      if (!activeLabId) return [];
      const r = await fetch(`${API_BASE}/api/labs/${activeLabId}/staff/qualified-observers`, { headers: authHeaders() });
      if (!r.ok) return [];
      return r.json();
    },
    enabled: !!activeLabId,
  });
  // Evaluator title: map a stored value that is not one of the known dropdown
  // options to the "Other" bucket so edit mode round-trips a custom title.
  const KNOWN_EVAL_TITLES = ["Laboratory Director", "Technical Consultant (Moderate Complexity)", "Technical Supervisor (High Complexity)", "General Supervisor (Waived/PPM)"];
  const editEvalTitle = editing?.evaluator_title || "";
  const [evaluatorName, setEvaluatorName] = useState(editing?.evaluator_name || "");
  const [evaluatorTitle, setEvaluatorTitle] = useState(editEvalTitle ? (KNOWN_EVAL_TITLES.includes(editEvalTitle) ? editEvalTitle : "Other") : "");
  const [evaluatorTitleOther, setEvaluatorTitleOther] = useState(editEvalTitle && !KNOWN_EVAL_TITLES.includes(editEvalTitle) ? editEvalTitle : "");
  const [evaluatorInitials, setEvaluatorInitials] = useState(editing?.evaluator_initials || "");
  const [status, setStatus] = useState<"pass" | "fail" | "remediation">((editing?.status as any) || "pass");
  const [remediationPlan, setRemediationPlan] = useState(editing?.remediation_plan || "");
  const [remediationDate, setRemediationDate] = useState("");
  const [creating, setCreating] = useState(false);

  // Employee acknowledgement fields
  const [empPrintName, setEmpPrintName] = useState("");
  const [empInitials, setEmpInitials] = useState("");
  const [empAckDate, setEmpAckDate] = useState("");
  const [supPrintName, setSupPrintName] = useState("");
  const [supInitials, setSupInitials] = useState("");
  const [supAckDate, setSupAckDate] = useState("");

  // Technical: element data per method group (key = "element-mgId")
  const [techData, setTechData] = useState<Record<string, TechElementData>>({});
  const [activeMgTab, setActiveMgTab] = useState<number>(program.methodGroups?.[0]?.id || 0);
  const [userPickedMgTab, setUserPickedMgTab] = useState(false);

  // PR D+ (2026-06-05): suggested method groups for this employee, based on
  // their VeritaStaff-assigned instruments and the instruments' analytes.
  // Tabs render with a star marker; the first suggested group becomes the
  // default active tab unless the user has already picked one manually.
  const suggestUrl = (activeLabId && employeeId && program.type === "technical")
    ? `/api/labs/${activeLabId}/competency/programs/${program.id}/employees/${employeeId}/suggested-method-groups`
    : null;
  const { data: suggestData } = useQuery<{ methodGroupIds: number[]; reasons: Record<string, { instrumentNames: string[]; analytes: string[]; categories: string[] }>; resolvedStaffEmployeeId: number | null; totalMethodGroups: number }>({
    queryKey: [suggestUrl ?? "no-suggest"],
    queryFn: async () => {
      if (!suggestUrl) return { methodGroupIds: [], reasons: {}, resolvedStaffEmployeeId: null, totalMethodGroups: 0 };
      const r = await fetch(`${API_BASE}${suggestUrl}`, { headers: authHeaders() });
      if (!r.ok) return { methodGroupIds: [], reasons: {}, resolvedStaffEmployeeId: null, totalMethodGroups: 0 };
      return r.json();
    },
    enabled: !!suggestUrl,
  });
  const suggestedMgIds = new Set<number>(suggestData?.methodGroupIds ?? []);
  useEffect(() => {
    if (userPickedMgTab) return;
    if (!suggestData || suggestData.methodGroupIds.length === 0) return;
    const firstSuggested = suggestData.methodGroupIds[0];
    if (program.methodGroups?.some(mg => mg.id === firstSuggested)) {
      setActiveMgTab(firstSuggested);
    }
  }, [suggestData, userPickedMgTab, program.methodGroups]);

  // Quiz state
  const [quizActive, setQuizActive] = useState<{ mgId: number; quizId: number } | null>(null);
  const [quizQuestions, setQuizQuestions] = useState<any[]>([]);
  // 2026-06-09 PR1: per-quiz question_format. Drives whether the player
  // renders question.question as plain text or sanitized HTML (DOMPurify).
  // Set from the GET /api/veritacomp/quizzes/:id response in startQuiz.
  const [quizFormat, setQuizFormat] = useState<"plain" | "html">("plain");
  const [quizCurrentQ, setQuizCurrentQ] = useState(0);
  const [quizAnswers, setQuizAnswers] = useState<Record<string, string>>({});
  const [quizResult, setQuizResult] = useState<any>(null);
  const [quizSubmitting, setQuizSubmitting] = useState(false);

  // Waived: selected methods and data per instrument
  const [waivedMethods, setWaivedMethods] = useState<number[]>([1, 2]);
  const [waivedItems, setWaivedItems] = useState<Record<number, WaivedItemData>>({});

  // Non-technical
  // A new-hire evaluation (2026-10-16) takes the 30, 60 and 90-day types instead.
  const isEvaluation = program.record_kind === "evaluation";
  const [ntAssessmentType, setNtAssessmentType] = useState(editing?.assessment_type || (isEvaluation ? "30day" : "orientation"));
  // "2-Year" is only true when the lab hasn't set its own frequency (Q216 = 1). The stored type is 'reassessment' either way.
  const { data: ntFrequency } = useNontechnicalFrequency(program.type === "nontechnical" && !isEvaluation);
  const [nonTechItems, setNonTechItems] = useState<Record<string, NonTechItemData>>({});
  // The items this record shows and saves: on a new-hire evaluation, the chosen stage's items plus the every-stage
  // items (shared/competencyChecklist.ts); on a competency, the whole checklist.
  const stageItems = useMemo(
    () => checklistItemsForType(program.checklistItems || [], isEvaluation ? ntAssessmentType : null),
    [program.checklistItems, isEvaluation, ntAssessmentType],
  );
  const [ntCompletionDate, setNtCompletionDate] = useState("");

  // Edit mode: hydrate per-element / waived / non-tech state once from the
  // existing assessment's items, so the form opens pre-filled and a save
  // replaces the record in place instead of creating a duplicate.
  const didHydrate = useRef(false);
  useEffect(() => {
    if (!editing || didHydrate.current) return;
    const items: any[] = Array.isArray(editing.items) ? editing.items : [];
    if (program.type === "technical") {
      const map: Record<string, TechElementData> = {};
      for (const it of items) {
        const mgId = it.method_group_id;
        const el = it.method_number ?? it.element_number;
        if (mgId == null || el == null) continue;
        map[`${el}-${mgId}`] = {
          passed: !!it.passed,
          el1_specimen_id: it.el1_specimen_id || "",
          el1_observer_initials: it.el1_observer_initials || "",
          el1_na: !!it.el1_na,
          el1_na_justification: it.el1_na_justification || "",
          el2_evidence: it.el2_evidence || "",
          el2_date: it.el2_date || "",
          el2_na: !!it.el2_na,
          el2_na_justification: it.el2_na_justification || "",
          el3_qc_date: it.el3_qc_date || "",
          el3_na: !!it.el3_na,
          el3_na_justification: it.el3_na_justification || "",
          el4_date_observed: it.el4_date_observed || "",
          el4_observer_initials: it.el4_observer_initials || "",
          el4_na: !!it.el4_na,
          el4_na_justification: it.el4_na_justification || "",
          el5_sample_type: it.el5_sample_type || "",
          el5_sample_id: it.el5_sample_id || "",
          el5_acceptable: it.el5_acceptable == null ? null : !!it.el5_acceptable,
          el5_na: !!it.el5_na,
          el5_na_justification: it.el5_na_justification || "",
          el6_quiz_id: it.el6_quiz_id || "",
          el6_score: it.el6_score == null ? null : Number(it.el6_score),
          el6_date_taken: it.el6_date_taken || "",
          el6_na: !!it.el6_na,
          el6_na_justification: it.el6_na_justification || "",
          el7_date_observed: it.el7_date_observed || "",
          el7_observer_initials: it.el7_observer_initials || "",
          el7_na: !!it.el7_na,
          el7_na_justification: it.el7_na_justification || "",
          el8_function_assessed: it.el8_function_assessed || "",
          el8_date: it.el8_date || "",
          el8_na: !!it.el8_na,
          el8_na_justification: it.el8_na_justification || "",
        } as TechElementData;
      }
      setTechData(map);
    } else if (program.type === "waived") {
      const map: Record<number, WaivedItemData> = {};
      const methods: number[] = [];
      for (const it of items) {
        const mn = it.waived_method_number ?? it.method_number;
        if (mn == null) continue;
        map[mn] = { methodNumber: mn, evidence: it.waived_evidence || "", date: it.waived_date || "", initials: it.waived_initials || "", passed: !!it.passed, specimens: mn === WAIVED_BLIND_METHOD ? waivedSpecimensFromRow(it) : undefined } as WaivedItemData;
        methods.push(mn);
      }
      setWaivedItems(map);
      if (methods.length) setWaivedMethods(Array.from(new Set(methods)).sort((a, b) => a - b));
    } else {
      // Match saved rows to the program's CURRENT checklist by wording first, then letter, so a checklist
      // edited since this assessment was saved (reordered, item removed) keeps each row's data on its item.
      const saved = items
        .filter(it => it.nt_item_label || it.item_label)
        .map(it => ({
          label: String(it.nt_item_label || it.item_label),
          description: String(it.nt_item_description || it.item_description || ""),
          data: { dateMet: it.nt_date_met || it.date_met || "", empInitials: it.nt_employee_initials || it.employee_initials || "", supInitials: it.nt_supervisor_initials || it.supervisor_initials || "" } as NonTechItemData,
        }));
      const currentItems = checklistItemsForType(program.checklistItems || [], isEvaluation ? ntAssessmentType : null).map(c => ({ label: c.label, description: c.description }));
      const match = matchSavedChecklistRows(currentItems, saved);
      const map: Record<string, NonTechItemData> = {};
      currentItems.forEach((c, i) => {
        const j = match[i];
        map[c.label] = j != null ? saved[j].data : { dateMet: "", empInitials: "", supInitials: "" };
      });
      setNonTechItems(map);
    }
    didHydrate.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, program.type]);

  // Fetch quizzes for this program
  const { data: quizzes } = useQuery<any[]>({
    queryKey: ["/api/veritacomp/programs", program.id, "quizzes"],
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/veritacomp/programs/${program.id}/quizzes`, { headers: authHeaders() });
      if (!res.ok) return [];
      return res.json();
    },
    enabled: program.type === "technical",
  });

  // Get hire date when employee changes
  const currentEmployee = activeEmployees.find(e => e.id === employeeId);

  // PR D: surface the employee's assigned VeritaMap instruments so the
  // supervisor authoring the competency sees the context without having to
  // open VeritaStaff in another tab. The actual method-group autoload from
  // this assignment is a follow-up PR (separate mock-first design).
  // Phase B1 of the employee-table unification (2026-06-06): hit the
  // VeritaComp-side resolver endpoint that bridges competency_employees.id
  // to staff_employees.id via the FK from PR #566. Used to read the dialog's
  // pre-existing "no-employee_instruments-found" cross-surface gap because
  // the two tables have independent id spaces; the new endpoint takes a
  // competency_employees.id and resolves internally before returning the
  // assigned VeritaStaff instruments.
  const employeeInstrumentsUrl = (activeLabId && employeeId)
    ? `/api/labs/${activeLabId}/competency/employees/${employeeId}/staff-instruments`
    : null;
  const { data: assignedInstruments } = useQuery<Array<{ id: number; instrument_name: string; nickname: string | null; serial_number: string | null; category: string | null; map_name: string }>>({
    queryKey: [employeeInstrumentsUrl ?? "no-asmt-employee-instruments"],
    queryFn: async () => {
      if (!employeeInstrumentsUrl) return [];
      const r = await fetch(`${API_BASE}${employeeInstrumentsUrl}`, { headers: authHeaders() });
      if (!r.ok) return [];
      return r.json();
    },
    enabled: !!employeeInstrumentsUrl,
  });

  // Initialize nontechnical items. Fill only the items that have no entry yet: this effect runs right
  // after the edit-mode hydration above, and replacing the whole map wiped the saved dates and initials
  // of an unsigned assessment reopened with Edit (BUG-064).
  useEffect(() => {
    if (program.type === "nontechnical" && program.checklistItems) {
      setNonTechItems(prev => {
        const next: Record<string, NonTechItemData> = {};
        for (const item of program.checklistItems) {
          next[item.label] = prev[item.label] || { dateMet: "", empInitials: "", supInitials: "" };
        }
        return next;
      });
    }
  }, [program]);

  // Start quiz inline
  async function startQuiz(mgId: number, quizId: number) {
    try {
      const res = await fetch(`${API_BASE}/api/veritacomp/quizzes/${quizId}`, { headers: authHeaders() });
      if (!res.ok) return;
      const data = await res.json();
      setQuizQuestions(data.questions || []);
      // 2026-06-09 PR1: capture the quiz-level question_format so the
      // render helpers know whether to sanitize-and-render or treat as
      // plain text. Server hands this back on every GET.
      setQuizFormat(data.question_format === "html" ? "html" : "plain");
      setQuizCurrentQ(0);
      setQuizAnswers({});
      setQuizResult(null);
      setQuizActive({ mgId, quizId });
    } catch {}
  }

  // Submit quiz
  async function submitQuiz() {
    if (!quizActive || !employeeId) return;
    setQuizSubmitting(true);
    try {
      const answersArr = quizQuestions.map(q => ({
        question_id: q.id,
        selected_answer: quizAnswers[q.id] || "",
      }));
      const res = await fetch(`${API_BASE}/api/veritacomp/quiz-results`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          quizId: quizActive.quizId,
          employeeId,
          answers: answersArr,
        }),
      });
      if (!res.ok) throw new Error("Failed");
      const result = await res.json();
      setQuizResult(result);
      // Update tech data for Element 6
      const key = `6-${quizActive.mgId}`;
      setTechData(prev => ({
        ...prev,
        [key]: {
          ...(prev[key] || emptyTechElement()),
          passed: result.passed,
          el6_quiz_id: String(quizActive.quizId),
          el6_score: result.score,
          el6_date_taken: result.date_taken,
        },
      }));
    } catch {} finally {
      setQuizSubmitting(false);
    }
  }

  // Check if any N/A element is missing justification
  function getMissingNaJustifications(): string[] {
    const missing: string[] = [];
    const elNames = ["Direct Observation", "Monitoring/Reporting", "QC Performance", "Instrument Maintenance", "Blind/PT Sample", "Quiz", "Safe Work Practices (NYS)", "Delegated Supervisory Functions (NYS)"];
    for (const key of Object.keys(techData)) {
      const d = techData[key];
      for (let el = 1; el <= elementCount; el++) {
        const naKey = `el${el}_na` as keyof TechElementData;
        const justKey = `el${el}_na_justification` as keyof TechElementData;
        if (d[naKey] && !(d[justKey] as string)?.trim()) {
          missing.push(`Element ${el} (${elNames[el - 1]}) - ${key}`);
        }
      }
    }
    return missing;
  }

  async function handleCreate() {
    if (!employeeId) return;

    // Validate N/A justifications before saving
    if (program.type === "technical") {
      const missing = getMissingNaJustifications();
      if (missing.length > 0) {
        toast({
          title: "N/A justification required",
          description: "Provide justification for: " + missing.join("; "),
          variant: "destructive",
        });
        return;
      }
    }

    setCreating(true);

    const items: any[] = [];

    if (program.type === "technical") {
      for (const mg of (program.methodGroups || [])) {
        for (let el = 1; el <= elementCount; el++) {
          const key = `${el}-${mg.id}`;
          const d = techData[key] || emptyTechElement();
          items.push({
            methodNumber: el,
            methodGroupId: mg.id,
            elementNumber: el,
            methodGroupName: mg.name,
            el1SpecimenId: d.el1_specimen_id,
            el1ObserverInitials: d.el1_observer_initials,
            el1Na: d.el1_na,
            el1NaJustification: d.el1_na_justification,
            el2Evidence: d.el2_evidence,
            el2Date: d.el2_date,
            el2Na: d.el2_na,
            el2NaJustification: d.el2_na_justification,
            el3QcDate: d.el3_qc_date,
            el3Na: d.el3_na,
            el3NaJustification: d.el3_na_justification,
            el4DateObserved: d.el4_date_observed,
            el4ObserverInitials: d.el4_observer_initials,
            el4Na: d.el4_na,
            el4NaJustification: d.el4_na_justification,
            el5SampleType: d.el5_sample_type,
            el5SampleId: d.el5_sample_id,
            el5Acceptable: d.el5_acceptable,
            el5Na: d.el5_na,
            el5NaJustification: d.el5_na_justification,
            el6QuizId: d.el6_quiz_id,
            el6Score: d.el6_score,
            el6DateTaken: d.el6_date_taken,
            el6Na: d.el6_na,
            el6NaJustification: d.el6_na_justification,
            el7DateObserved: d.el7_date_observed,
            el7ObserverInitials: d.el7_observer_initials,
            el7Na: d.el7_na,
            el7NaJustification: d.el7_na_justification,
            el8FunctionAssessed: d.el8_function_assessed,
            el8Date: d.el8_date,
            el8Na: d.el8_na,
            el8NaJustification: d.el8_na_justification,
            passed: d.passed,
          });
        }
      }
    } else if (program.type === "waived") {
      for (const methodNum of waivedMethods) {
        const cell = waivedItems[methodNum] || { methodNumber: methodNum, evidence: "", date: "", initials: "", passed: false };
        // Blind specimen testing lists its specimens; the record's date and initials fill any left blank on a row someone worked on.
        const specimens = methodNum === WAIVED_BLIND_METHOD
          ? cleanWaivedSpecimens(cell.specimens ?? [cell]).map((s) => ({ ...s, date: s.date || assessmentDate, initials: s.initials || evaluatorInitials }))
          : null;
        const first = specimens ? waivedSpecimenColumns(specimens) : null;
        items.push({
          methodNumber: methodNum,
          waivedMethodNumber: methodNum,
          waivedEvidence: first ? first.evidence : cell.evidence,
          waivedDate: first ? first.date : cell.date || assessmentDate,
          waivedInitials: first ? first.initials : cell.initials || evaluatorInitials,
          passed: first ? first.passed : cell.passed,
          waivedSpecimens: specimens ?? undefined,
        });
      }
    } else {
      for (const item of stageItems) {
        const cell = nonTechItems[item.label] || { dateMet: "", empInitials: "", supInitials: "" };
        // Only an item someone worked on takes the record's date and evaluator initials as defaults. A part-done
        // evaluation saved along the way must not stamp a date and initials on items not yet met, or they look
        // done when it is reopened (BUG-090, 2026-10-20).
        const touched = !!(cell.dateMet || cell.empInitials || cell.supInitials);
        const metDate = cell.dateMet || (touched ? assessmentDate : null);
        const supInit = cell.supInitials || (touched ? evaluatorInitials : "");
        items.push({
          itemLabel: item.label,
          itemDescription: item.description,
          ntItemLabel: item.label,
          ntItemDescription: item.description,
          ntDateMet: metDate,
          ntEmployeeInitials: cell.empInitials,
          ntSupervisorInitials: supInit,
          dateMet: metDate,
          employeeInitials: cell.empInitials,
          supervisorInitials: supInit,
          passed: !!(cell.dateMet && cell.empInitials && cell.supInitials),
        });
      }
    }

    try {
      // Edit mode PUTs to the lab-scoped twin, replacing the record in place.
      const createUrl = editing
        ? (activeLabId
            ? `${API_BASE}/api/labs/${activeLabId}/competency/assessments/${editing.id}`
            : `${API_BASE}/api/competency/assessments/${editing.id}`)
        : (activeLabId
            ? `${API_BASE}/api/labs/${activeLabId}/competency/assessments`
            : `${API_BASE}/api/competency/assessments`);
      const res = await fetch(createUrl, {
        method: editing ? "PUT" : "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          programId: program.id,
          employeeId,
          assessmentType: program.type === "nontechnical" ? ntAssessmentType : assessmentType,
          assessmentDate,
          evaluatorName,
          evaluatorTitle: evaluatorTitle === "Other" ? evaluatorTitleOther : evaluatorTitle,
          evaluatorInitials,
          competencyType: program.type,
          status,
          remediationPlan: status === "remediation" ? remediationPlan : null,
          employeeAcknowledged: !!(empPrintName && empInitials),
          supervisorAcknowledged: !!(supPrintName && supInitials),
          reviewPeriodStart,
          reviewPeriodEnd,
          folder: folder.trim() || null,
          items,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error || "Failed");
      }
      onCreated();
    } catch (e: any) {
      toast({ title: editing ? "Save failed" : "Create failed", description: e?.message || "Please try again.", variant: "destructive" });
      setCreating(false);
    }
  }

  function getTechDataForElement(el: number, mgId: number): TechElementData {
    return techData[`${el}-${mgId}`] || emptyTechElement();
  }

  function setTechField(el: number, mgId: number, field: keyof TechElementData, value: any) {
    const key = `${el}-${mgId}`;
    setTechData(prev => ({
      ...prev,
      [key]: { ...(prev[key] || emptyTechElement()), [field]: value },
    }));
  }

  return (
    <>
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEvaluation ? `${editing ? "Edit " : ""}New-Hire Evaluation` : `${editing ? "Edit" : "New"} ${typeLabel(program.type)} Assessment`}</DialogTitle>
        </DialogHeader>

        <div className="space-y-5">
          {activeEmployees.length === 0 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 p-3 text-sm text-amber-900 dark:text-amber-200">
              <p className="font-semibold">No active employees for this program</p>
              <p className="text-xs mt-1">Add staff on the <strong>Employees</strong> tab, or assign roster members to this program's instruments in VeritaStaff (<strong>Assign by Instrument</strong>); assigned staff appear here automatically. You cannot save an assessment without an employee to assess.</p>
            </div>
          )}
          {program.type === "technical" && (program.methodGroups?.length ?? 0) === 0 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 p-3 text-sm text-amber-900 dark:text-amber-200">
              <p className="font-semibold">This program has no method groups</p>
              <p className="text-xs mt-1">A technical assessment needs at least one method group. Use <strong>Rebuild from VeritaMap (lab-wide)</strong> on the Overview tab to seed method groups from your maps, then reopen this dialog.</p>
            </div>
          )}
          {/* ── Assessment Header ── */}
          <div className="border border-border rounded-lg p-4 space-y-3">
            <div className="text-sm font-semibold">Assessment Header</div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium block mb-1">Employee</label>
                <Select value={employeeId ? String(employeeId) : ""} onValueChange={v => setEmployeeId(parseInt(v))}>
                  <SelectTrigger data-testid="assessment-employee-select"><SelectValue placeholder="Choose a person..." /></SelectTrigger>
                  <SelectContent>
                    {activeEmployees.map(e => <SelectItem key={e.id} value={String(e.id)} data-testid={`assessment-employee-option-${e.id}`}>{e.name}</SelectItem>)}
                  </SelectContent>
                </Select>
                {rosterOnlyCount > 0 && (
                  <p className="text-[11px] text-muted-foreground mt-1" data-testid="assessment-roster-hint">
                    {program.type === "nontechnical"
                      ? `${rosterOnlyCount} from the VeritaStaff roster.`
                      : `${rosterOnlyCount} from the VeritaStaff roster, assigned to this program's instruments.`}
                  </p>
                )}
              </div>
              <div>
                <label className="text-xs font-medium block mb-1">Date of Hire</label>
                <Input type="date" value={currentEmployee?.hire_date || ""} readOnly className="bg-muted/50 text-xs" />
              </div>
            </div>
            {/*
              * PR D info row: assigned instruments from VeritaStaff. Capped
              * inline render at 6 with "+N more" to keep the header compact
              * even for high-volume techs.
              */}
            {(assignedInstruments?.length ?? 0) > 0 && (
              <div className="border border-border/60 rounded-md px-3 py-2 bg-muted/30">
                <div className="text-xs font-medium text-muted-foreground mb-1">Assigned instruments</div>
                <div className="flex flex-wrap gap-1">
                  {assignedInstruments!.slice(0, 6).map(i => (
                    <Badge key={i.id} variant="outline" className="text-[10px]">
                      {i.instrument_name}{i.nickname ? ` (${i.nickname})` : ""}
                    </Badge>
                  ))}
                  {assignedInstruments!.length > 6 && (
                    <Badge variant="outline" className="text-[10px]">
                      +{assignedInstruments!.length - 6} more
                    </Badge>
                  )}
                </div>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium block mb-1">{isEvaluation ? "Evaluation" : "Assessment Type"}</label>
                {program.type === "nontechnical" ? (
                  <>
                  <Select value={ntAssessmentType} onValueChange={setNtAssessmentType}>
                    <SelectTrigger data-testid="nt-assessment-type"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {isEvaluation ? (
                        <>
                          <SelectItem value="30day">30-Day</SelectItem>
                          <SelectItem value="60day">60-Day</SelectItem>
                          <SelectItem value="90day">90-Day</SelectItem>
                        </>
                      ) : (
                        <>
                          <SelectItem value="orientation">Orientation</SelectItem>
                          <SelectItem value="6month">6-Month</SelectItem>
                          <SelectItem value="annual">Annual</SelectItem>
                          <SelectItem value="reassessment" data-testid="nt-type-reassessment">{ntFrequency?.months ? "Reassessment" : "2-Year Reassessment"}</SelectItem>
                          <SelectItem value="duty_change">Duty Change</SelectItem>
                        </>
                      )}
                    </SelectContent>
                  </Select>
                  {isEvaluation && (
                    <p className="text-[11px] text-muted-foreground mt-1" data-testid="evaluation-due">
                      {evaluationDueDate(currentEmployee?.hire_date, ntAssessmentType)
                        ? `Due ${evaluationDueDate(currentEmployee?.hire_date, ntAssessmentType)}, from the hire date.`
                        : "The due date shows once the employee has a hire date."}
                    </p>
                  )}
                  </>
                ) : (
                  <Select value={assessmentType} onValueChange={setAssessmentType}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="initial">Initial</SelectItem>
                      <SelectItem value="6month">6-Month</SelectItem>
                      <SelectItem value="annual">Annual</SelectItem>
                      <SelectItem value="reassessment">Reassessment</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              </div>
              <div>
                <label className="text-xs font-medium block mb-1">{isEvaluation ? "Evaluation Date" : "Assessment Date"}</label>
                <Input type="date" value={assessmentDate} onChange={e => setAssessmentDate(e.target.value)} />
              </div>
            </div>
            {/*
              * Review period: the window of patient-test activity this
              * competency covers. Distinct from the assessment date (when
              * the supervisor signed it). Customer report 2026-06-05 from
              * San Carlos: they need to document "this competency reviews
              * 2026-01-01 through 2026-12-31" for the annual cycle.
              */}
            {/* A 30, 60 or 90-day evaluation has no review period: it is dated from the hire date (2026-10-16). */}
            {!isEvaluation && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium block mb-1">Review Period Start</label>
                <Input type="date" value={reviewPeriodStart} onChange={e => setReviewPeriodStart(e.target.value)} />
              </div>
              <div>
                <label className="text-xs font-medium block mb-1">Review Period End</label>
                <Input type="date" value={reviewPeriodEnd} onChange={e => setReviewPeriodEnd(e.target.value)} />
              </div>
            </div>
            )}
            {/*
              * Folder (PR A of the customer-blockers wave, 2026-06-05).
              * Free-text grouping label. Autocomplete from the lab's already-
              * used folders. Optional: blank/null leaves the assessment in
              * the "No folder" group in the list view.
              */}
            <div>
              <label className="text-xs font-medium block mb-1">Folder <span className="text-muted-foreground font-normal">(optional)</span></label>
              <Input
                list="comp-folder-suggestions"
                placeholder="e.g. Chemistry, Hematology, 2026 Annual"
                value={folder}
                onChange={e => setFolder(e.target.value)}
              />
              {(knownFolders?.length ?? 0) > 0 && (
                <datalist id="comp-folder-suggestions">
                  {knownFolders!.map(f => <option key={f.folder} value={f.folder} />)}
                </datalist>
              )}
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="text-xs font-medium block mb-1">Evaluator Name</label>
                <Input placeholder="Print name" value={evaluatorName} onChange={e => setEvaluatorName(e.target.value)} />
              </div>
              <div>
                <label className="text-xs font-medium block mb-1">Evaluator Title</label>
                <Select value={evaluatorTitle} onValueChange={v => setEvaluatorTitle(v)}>
                  <SelectTrigger><SelectValue placeholder="Select title" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Laboratory Director">Laboratory Director</SelectItem>
                    <SelectItem value="Technical Consultant (Moderate Complexity)">Technical Consultant (Moderate Complexity)</SelectItem>
                    <SelectItem value="Technical Supervisor (High Complexity)">Technical Supervisor (High Complexity)</SelectItem>
                    <SelectItem value="General Supervisor (Waived/PPM)">General Supervisor (Waived/PPM)</SelectItem>
                    <SelectItem value="Other">Other (specify)</SelectItem>
                  </SelectContent>
                </Select>
                {evaluatorTitle === "Other" && (
                  <Input className="mt-1" placeholder="Enter title" value={evaluatorTitleOther} onChange={e => setEvaluatorTitleOther(e.target.value)} />
                )}
              </div>
              <div>
                <label className="text-xs font-medium block mb-1">Evaluator Initials</label>
                <Input placeholder="MV" value={evaluatorInitials} onChange={e => setEvaluatorInitials(e.target.value)} maxLength={10} />
              </div>
            </div>
            {!isEvaluation && (
              <p className="text-[10px] italic text-muted-foreground">Moderate complexity testing: Technical Consultant required. High complexity testing: Technical Supervisor required. Waived testing: General Supervisor required.</p>
            )}
          </div>

          {/* ── TECHNICAL COMPETENCY FORM ── */}
          {program.type === "technical" && program.methodGroups && program.methodGroups.length > 0 && (
            <div className="space-y-3">
              {/* Method group tabs */}
              {program.methodGroups.length > 1 && (
                <>
                  <div className="flex border-b border-border gap-0 overflow-x-auto">
                    {program.methodGroups.map(mg => {
                      const isSuggested = suggestedMgIds.has(mg.id);
                      const reason = suggestData?.reasons?.[String(mg.id)];
                      const reasonParts: string[] = [];
                      if (reason?.instrumentNames?.length) reasonParts.push(`instruments: ${reason.instrumentNames.join(", ")}`);
                      if (reason?.analytes?.length) reasonParts.push(`analytes: ${reason.analytes.join(", ")}`);
                      if (reason?.categories?.length) reasonParts.push(`category: ${reason.categories.join(", ")}`);
                      const tooltip = isSuggested && reasonParts.length > 0 ? `Suggested for this employee. Matched on ${reasonParts.join("; ")}.` : undefined;
                      return (
                        <button
                          key={mg.id}
                          onClick={() => { setActiveMgTab(mg.id); setUserPickedMgTab(true); }}
                          title={tooltip}
                          className={`px-3 py-2 text-xs font-medium border-b-2 whitespace-nowrap transition-colors ${
                            activeMgTab === mg.id ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {isSuggested && <span className="text-amber-600 mr-1" aria-label="Suggested for this employee">★</span>}
                          {mg.name}
                        </button>
                      );
                    })}
                  </div>
                  {suggestedMgIds.size > 0 && (
                    <div className="text-[10px] text-muted-foreground mt-1">
                      Suggested for this employee: {suggestedMgIds.size} of {program.methodGroups.length} method groups. Hover the star for the matched-on reasons.
                    </div>
                  )}
                </>
              )}

              {program.methodGroups.filter(mg => program.methodGroups!.length === 1 || mg.id === activeMgTab).map(mg => (
                <div key={mg.id} className="space-y-4">
                  {/* Element 1 */}
                  <div className="border border-border rounded-lg p-3">
                    <div className="flex items-center justify-between mb-1">
                      <div className="text-xs font-semibold">Element 1: Direct Observation of Routine Patient Test Performance</div>
                      <label className="flex items-center gap-1 text-[10px] cursor-pointer shrink-0">
                        <input type="checkbox" checked={getTechDataForElement(1, mg.id).el1_na} onChange={e => { setTechField(1, mg.id, "el1_na", e.target.checked); if (e.target.checked) setTechField(1, mg.id, "passed", false); }} className="w-3.5 h-3.5" />
                        N/A
                      </label>
                    </div>
                    <p className="text-[10px] italic text-muted-foreground mb-2">Observer must be Lab Director, TC, or TS as appropriate. Documents that the observer watched the employee process and test a specimen. Results reporting is covered in Element 2.</p>
                    {getTechDataForElement(1, mg.id).el1_na ? (
                      <div>
                        <label className="text-[10px] text-muted-foreground">Justification (required)</label>
                        <Textarea className="text-xs min-h-[32px] border-amber-400" placeholder="Explain why this element is not applicable..." value={getTechDataForElement(1, mg.id).el1_na_justification} onChange={e => setTechField(1, mg.id, "el1_na_justification", e.target.value)} rows={2} />
                      </div>
                    ) : (
                      <div className="flex gap-2 items-end">
                        <div className="flex-1">
                          <label className="text-[10px] text-muted-foreground">Specimen ID</label>
                          <Input className="text-xs h-7" placeholder="Specimen ID observed" value={getTechDataForElement(1, mg.id).el1_specimen_id} onChange={e => setTechField(1, mg.id, "el1_specimen_id", e.target.value)} />
                        </div>
                        <div className="w-56">
                          <label className="text-[10px] text-muted-foreground">Observer (LD / TC / TS)</label>
                          <ObserverInitialsField
                            value={getTechDataForElement(1, mg.id).el1_observer_initials}
                            onChange={(v) => setTechField(1, mg.id, "el1_observer_initials", v)}
                            observers={qualifiedObservers || []}
                            isLoading={observersLoading}
                          />
                        </div>
                        <label className="flex items-center gap-1 text-[10px] cursor-pointer shrink-0 pb-1">
                          <input type="checkbox" checked={getTechDataForElement(1, mg.id).passed} onChange={e => setTechField(1, mg.id, "passed", e.target.checked)} className="w-3.5 h-3.5" />
                          Pass
                        </label>
                      </div>
                    )}
                  </div>

                  {/* Element 2 */}
                  <div className="border border-border rounded-lg p-3">
                    <div className="flex items-center justify-between mb-1">
                      <div className="text-xs font-semibold">Element 2: Monitoring, Recording and Reporting of Test Results</div>
                      <label className="flex items-center gap-1 text-[10px] cursor-pointer shrink-0">
                        <input type="checkbox" checked={getTechDataForElement(2, mg.id).el2_na} onChange={e => { setTechField(2, mg.id, "el2_na", e.target.checked); if (e.target.checked) setTechField(2, mg.id, "passed", false); }} className="w-3.5 h-3.5" />
                        N/A
                      </label>
                    </div>
                    <p className="text-[10px] italic text-muted-foreground mb-2">Documents the employee's ability to monitor, record, and report results including critical values.</p>
                    {getTechDataForElement(2, mg.id).el2_na ? (
                      <div>
                        <label className="text-[10px] text-muted-foreground">Justification (required)</label>
                        <Textarea className="text-xs min-h-[32px] border-amber-400" placeholder="Explain why this element is not applicable..." value={getTechDataForElement(2, mg.id).el2_na_justification} onChange={e => setTechField(2, mg.id, "el2_na_justification", e.target.value)} rows={2} />
                      </div>
                    ) : (
                      <div className="flex gap-2 items-end">
                        <div className="flex-1">
                          <label className="text-[10px] text-muted-foreground">Evidence</label>
                          <Textarea className="text-xs min-h-[32px]" placeholder="Evidence notes..." value={getTechDataForElement(2, mg.id).el2_evidence} onChange={e => setTechField(2, mg.id, "el2_evidence", e.target.value)} rows={2} />
                        </div>
                        <div className="w-40">
                          <label className="text-[10px] text-muted-foreground">Date</label>
                          {/* Parking lot #75 / #78 (2026-10-07): the native date control in a 128 px column clipped its own icon; shared DateEntry, column widened. */}
                          <DateEntry size="sm" value={getTechDataForElement(2, mg.id).el2_date} onChange={(v) => setTechField(2, mg.id, "el2_date", v)} data-testid="el2-date" />
                        </div>
                        <label className="flex items-center gap-1 text-[10px] cursor-pointer shrink-0 pb-1">
                          <input type="checkbox" checked={getTechDataForElement(2, mg.id).passed} onChange={e => setTechField(2, mg.id, "passed", e.target.checked)} className="w-3.5 h-3.5" />
                          Pass
                        </label>
                      </div>
                    )}
                  </div>

                  {/* Element 3 */}
                  <div className="border border-border rounded-lg p-3">
                    <div className="flex items-center justify-between mb-1">
                      <div className="text-xs font-semibold">Element 3: QC Performance</div>
                      <label className="flex items-center gap-1 text-[10px] cursor-pointer shrink-0">
                        <input type="checkbox" checked={getTechDataForElement(3, mg.id).el3_na} onChange={e => { setTechField(3, mg.id, "el3_na", e.target.checked); if (e.target.checked) setTechField(3, mg.id, "passed", false); }} className="w-3.5 h-3.5" />
                        N/A
                      </label>
                    </div>
                    <p className="text-[10px] italic text-muted-foreground mb-2">Enter the date the employee personally ran QC on this instrument. The surveyor will pull the QC records for that date to confirm.</p>
                    {getTechDataForElement(3, mg.id).el3_na ? (
                      <div>
                        <label className="text-[10px] text-muted-foreground">Justification (required)</label>
                        <Textarea className="text-xs min-h-[32px] border-amber-400" placeholder="Explain why this element is not applicable..." value={getTechDataForElement(3, mg.id).el3_na_justification} onChange={e => setTechField(3, mg.id, "el3_na_justification", e.target.value)} rows={2} />
                        <NaReasonPresets element={3} onPick={(r) => setTechField(3, mg.id, "el3_na_justification", r)} />
                      </div>
                    ) : (
                      <div className="flex gap-2 items-end">
                        <div className="w-40">
                          <label className="text-[10px] text-muted-foreground">Date Tech Ran QC</label>
                          <DateEntry size="sm" value={getTechDataForElement(3, mg.id).el3_qc_date} onChange={(v) => setTechField(3, mg.id, "el3_qc_date", v)} data-testid="el3-date" />
                        </div>
                        <label className="flex items-center gap-1 text-[10px] cursor-pointer shrink-0 pb-1">
                          <input type="checkbox" checked={getTechDataForElement(3, mg.id).passed} onChange={e => setTechField(3, mg.id, "passed", e.target.checked)} className="w-3.5 h-3.5" />
                          Pass
                        </label>
                      </div>
                    )}
                  </div>

                  {/* Element 4 */}
                  <div className="border border-border rounded-lg p-3">
                    <div className="flex items-center justify-between mb-1">
                      <div className="text-xs font-semibold">Element 4: Direct Observation of Instrument Maintenance</div>
                      <label className="flex items-center gap-1 text-[10px] cursor-pointer shrink-0">
                        <input type="checkbox" checked={getTechDataForElement(4, mg.id).el4_na} onChange={e => { setTechField(4, mg.id, "el4_na", e.target.checked); if (e.target.checked) setTechField(4, mg.id, "passed", false); }} className="w-3.5 h-3.5" />
                        N/A
                      </label>
                    </div>
                    <p className="text-[10px] italic text-muted-foreground mb-2">Observer must be Lab Director, TC, or TS as appropriate. The lab's signed maintenance records for the date observed serve as the supporting documentation.</p>
                    {getTechDataForElement(4, mg.id).el4_na ? (
                      <div>
                        <label className="text-[10px] text-muted-foreground">Justification (required)</label>
                        <Textarea className="text-xs min-h-[32px] border-amber-400" placeholder="Explain why this element is not applicable..." value={getTechDataForElement(4, mg.id).el4_na_justification} onChange={e => setTechField(4, mg.id, "el4_na_justification", e.target.value)} rows={2} />
                        <NaReasonPresets element={4} onPick={(r) => setTechField(4, mg.id, "el4_na_justification", r)} />
                      </div>
                    ) : (
                      <div className="flex gap-2 items-end">
                        <div className="w-40">
                          <label className="text-[10px] text-muted-foreground">Date Observed</label>
                          <DateEntry size="sm" value={getTechDataForElement(4, mg.id).el4_date_observed} onChange={(v) => setTechField(4, mg.id, "el4_date_observed", v)} data-testid="el4-date" />
                        </div>
                        <div className="w-56">
                          <label className="text-[10px] text-muted-foreground">Observer (LD / TC / TS)</label>
                          <ObserverInitialsField
                            value={getTechDataForElement(4, mg.id).el4_observer_initials}
                            onChange={(v) => setTechField(4, mg.id, "el4_observer_initials", v)}
                            observers={qualifiedObservers || []}
                            isLoading={observersLoading}
                          />
                        </div>
                        <label className="flex items-center gap-1 text-[10px] cursor-pointer shrink-0 pb-1">
                          <input type="checkbox" checked={getTechDataForElement(4, mg.id).passed} onChange={e => setTechField(4, mg.id, "passed", e.target.checked)} className="w-3.5 h-3.5" />
                          Pass
                        </label>
                      </div>
                    )}
                  </div>

                  {/* Element 5 */}
                  <div className="border border-border rounded-lg p-3">
                    <div className="flex items-center justify-between mb-1">
                      <div className="text-xs font-semibold">Element 5: Blind / PT Sample Performance</div>
                      <label className="flex items-center gap-1 text-[10px] cursor-pointer shrink-0">
                        <input type="checkbox" checked={getTechDataForElement(5, mg.id).el5_na} onChange={e => { setTechField(5, mg.id, "el5_na", e.target.checked); if (e.target.checked) setTechField(5, mg.id, "passed", false); }} className="w-3.5 h-3.5" />
                        N/A
                      </label>
                    </div>
                    <p className="text-[10px] italic text-muted-foreground mb-2">The PT report or blind sample log serves as the supporting record. Do not enter patient specimen data here.</p>
                    {/* Wave I PR I3: Import from VeritaPT. Opens a picker
                        of the lab's recent pt_events filtered loosely by
                        this program's analytes. Selecting an event fills
                        Sample ID and Acceptable for the current method
                        group. The lab director picks the Sample Type
                        from the existing dropdown themselves. */}
                    {!getTechDataForElement(5, mg.id).el5_na && (
                      <div className="mb-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-6 px-2 text-[10px]"
                          onClick={() => setPtPickerMgId(mg.id)}
                          title="Pick a recent PT event from VeritaPT"
                        >
                          Import from VeritaPT
                        </Button>
                      </div>
                    )}
                    {getTechDataForElement(5, mg.id).el5_na ? (
                      <div>
                        <label className="text-[10px] text-muted-foreground">Justification (required)</label>
                        <Textarea className="text-xs min-h-[32px] border-amber-400" placeholder="Explain why this element is not applicable..." value={getTechDataForElement(5, mg.id).el5_na_justification} onChange={e => setTechField(5, mg.id, "el5_na_justification", e.target.value)} rows={2} />
                      </div>
                    ) : (
                      <div className="flex gap-2 items-end flex-wrap">
                        <div className="w-44">
                          <label className="text-[10px] text-muted-foreground">Sample Type</label>
                          <Select value={getTechDataForElement(5, mg.id).el5_sample_type || ""} onValueChange={v => setTechField(5, mg.id, "el5_sample_type", v)}>
                            <SelectTrigger className="text-xs h-7"><SelectValue placeholder="Select..." /></SelectTrigger>
                            <SelectContent>
                              {SAMPLE_TYPES.map(st => <SelectItem key={st} value={st}>{st}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="flex-1">
                          <label className="text-[10px] text-muted-foreground">Sample ID</label>
                          <Input className="text-xs h-7" placeholder="Sample ID" value={getTechDataForElement(5, mg.id).el5_sample_id} onChange={e => setTechField(5, mg.id, "el5_sample_id", e.target.value)} />
                        </div>
                        <div className="w-24">
                          <label className="text-[10px] text-muted-foreground">Acceptable</label>
                          <Select value={getTechDataForElement(5, mg.id).el5_acceptable === true ? "yes" : getTechDataForElement(5, mg.id).el5_acceptable === false ? "no" : ""} onValueChange={v => setTechField(5, mg.id, "el5_acceptable", v === "yes")}>
                            <SelectTrigger className="text-xs h-7"><SelectValue placeholder="..." /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="yes">Yes</SelectItem>
                              <SelectItem value="no">No</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <label className="flex items-center gap-1 text-[10px] cursor-pointer shrink-0 pb-1">
                          <input type="checkbox" checked={getTechDataForElement(5, mg.id).passed} onChange={e => setTechField(5, mg.id, "passed", e.target.checked)} className="w-3.5 h-3.5" />
                          Pass
                        </label>
                      </div>
                    )}
                  </div>

                  {/* Element 6 - Quiz */}
                  <div className="border border-border rounded-lg p-3">
                    <div className="flex items-center justify-between mb-1">
                      <div className="text-xs font-semibold">Element 6: Problem-Solving Assessment - Quiz</div>
                      <label className="flex items-center gap-1 text-[10px] cursor-pointer shrink-0">
                        <input type="checkbox" checked={getTechDataForElement(6, mg.id).el6_na} onChange={e => { setTechField(6, mg.id, "el6_na", e.target.checked); if (e.target.checked) setTechField(6, mg.id, "passed", false); }} className="w-3.5 h-3.5" />
                        N/A
                      </label>
                    </div>
                    <p className="text-[10px] italic text-muted-foreground mb-2">A short quiz (1-2 questions per method group) is required. It passes at the passing score your laboratory set for the quiz. The quiz and all answers will be appended to the competency record.</p>
                    {getTechDataForElement(6, mg.id).el6_na ? (
                      <div>
                        <label className="text-[10px] text-muted-foreground">Justification (required)</label>
                        <Textarea className="text-xs min-h-[32px] border-amber-400" placeholder="Explain why this element is not applicable..." value={getTechDataForElement(6, mg.id).el6_na_justification} onChange={e => setTechField(6, mg.id, "el6_na_justification", e.target.value)} rows={2} />
                      </div>
                    ) : (() => {
                      const quiz = findQuizForMethodGroup((quizzes || []) as any[], mg, program.methodGroups || []);
                      const el6Data = getTechDataForElement(6, mg.id);

                      if (!quiz) {
                        return (
                          <div className="bg-amber-50 dark:bg-amber-950/20 border border-amber-300 dark:border-amber-700 rounded px-3 py-2">
                            <p className="text-xs text-amber-700 dark:text-amber-400">Quiz not yet assigned for this method group.</p>
                          </div>
                        );
                      }

                      // Quiz already completed
                      if (el6Data.el6_quiz_id && el6Data.el6_score !== null) {
                        return (
                          <div className={`rounded px-3 py-2 ${el6Data.passed ? "bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-300" : "bg-red-50 dark:bg-red-950/20 border border-red-300"}`}>
                            <div className="flex items-center gap-3 text-xs">
                              <span className="font-semibold">Quiz ID: {el6Data.el6_quiz_id}</span>
                              <span>Score: {el6Data.el6_score}%</span>
                              <span className={el6Data.passed ? "text-emerald-600 font-bold" : "text-red-600 font-bold"}>{el6Data.passed ? "PASS" : "FAIL"}</span>
                              <span>Date: {el6Data.el6_date_taken}</span>
                            </div>
                            {!el6Data.passed && (
                              <Button size="sm" variant="outline" className="mt-2 text-xs h-7" onClick={() => startQuiz(mg.id, quiz.id)}>
                                Retake Quiz
                              </Button>
                            )}
                          </div>
                        );
                      }

                      // Quiz active (taking it now)
                      if (quizActive && quizActive.mgId === mg.id) {
                        if (quizResult) {
                          // Show result
                          return (
                            <div className={`rounded px-3 py-2 ${quizResult.passed ? "bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-300" : "bg-red-50 dark:bg-red-950/20 border border-red-300"}`}>
                              <div className="text-xs font-semibold mb-2">
                                Score: {quizResult.score}% - <span className={quizResult.passed ? "text-emerald-600" : "text-red-600"}>{quizResult.passed ? "PASS" : "FAIL"}</span>
                                {quizResult.pass_score != null && <span className="font-normal text-muted-foreground" data-testid="record-quiz-pass"> ({passScoreText(quizResult.pass_score).toLowerCase()})</span>}
                              </div>
                              {quizResult.questions?.map((q: any, qi: number) => (
                                <div key={qi} className="text-[10px] mb-2 border-t border-border pt-1">
                                  <div className="font-medium mb-1">Q{qi + 1}: {renderQuizPrompt(q.question, quizFormat)}</div>
                                  <QuizQuestionImage src={q.image} className="my-1 max-h-48 max-w-full rounded border border-border bg-white object-contain" />
                                  {questionKind(q) === "numeric" && <QuizNumericReview q={q} answer={q.selected_answer} correct={q.was_correct} compact />}
                                  {questionKind(q) === "select_all" && <div className="text-muted-foreground mb-0.5">{selectAllVerdict(q.was_correct)}</div>}
                                  {shownOptions(q.options).map(({ text: opt, index }) => {
                                    // By position, as the answer key is written (shared/quizOptions.ts); a select-all key or
                                    // answer is a set of positions (shared/quizQuestionTypes.ts).
                                    const isSelected = optionChosen(q, q.selected_answer, index);
                                    const isCorrect = optionIsKey(q, index);
                                    return (
                                      <div key={index} className={`px-1 py-0.5 rounded ${isSelected && isCorrect ? "bg-emerald-100 dark:bg-emerald-900/30" : isSelected ? "bg-red-100 dark:bg-red-900/30" : isCorrect ? "bg-emerald-50 dark:bg-emerald-950/20" : ""}`}>
                                        {isSelected ? "\u25CF" : "\u25CB"} {opt}
                                        {isCorrect && <span className="text-emerald-600 font-semibold ml-1">{"\u2713"}</span>}
                                        {isSelected && !isCorrect && <span className="text-red-600 font-semibold ml-1">{"\u2717"}</span>}
                                      </div>
                                    );
                                  })}
                                  {q.explanation && <div className="text-muted-foreground italic mt-1">{q.explanation}</div>}
                                </div>
                              ))}
                              {!quizResult.passed && (
                                <Button size="sm" variant="outline" className="mt-2 text-xs h-7" onClick={() => startQuiz(mg.id, quiz.id)}>
                                  Retake Quiz
                                </Button>
                              )}
                            </div>
                          );
                        }

                        // Show quiz questions one at a time
                        const q = quizQuestions[quizCurrentQ];
                        if (!q) return null;
                        return (
                          <div className="bg-muted/30 border border-border rounded-lg p-3">
                            <div className="text-xs text-muted-foreground mb-1">Question {quizCurrentQ + 1} of {quizQuestions.length}</div>
                            <div className="text-xs font-medium mb-2">{renderQuizPrompt(q.question, quizFormat)}</div>
                            <QuizQuestionImage src={q.image} />
                            {usesKindInput(q) ? (
                              <QuizKindAnswerInput q={q} value={quizAnswers[q.id]} onChange={(v) => setQuizAnswers(prev => ({ ...prev, [q.id]: v }))} testIdPrefix="record-quiz" compact />
                            ) : (
                            <div className="space-y-1.5">
                              {orderedChoices(q).map(({ text: opt, letter, index }) => {
                                // The position letter, the one the answer key holds (shared/quizOptions.ts); the order may be
                                // shuffled (option_order), never the letters.
                                return (
                                  <label key={index} className={`flex items-center gap-2 text-xs cursor-pointer p-1.5 rounded border ${quizAnswers[q.id] === letter ? "border-primary bg-primary/5" : "border-transparent hover:bg-muted/50"}`}>
                                    <input type="radio" name={`quiz-${q.id}`} checked={quizAnswers[q.id] === letter} onChange={() => setQuizAnswers(prev => ({ ...prev, [q.id]: letter }))} />
                                    {opt}
                                  </label>
                                );
                              })}
                            </div>
                            )}
                            <div className="flex justify-between mt-3">
                              {quizCurrentQ > 0 && (
                                <Button size="sm" variant="outline" className="text-xs h-7" onClick={() => setQuizCurrentQ(prev => prev - 1)}>
                                  <ChevronLeft size={12} className="mr-1" /> Previous
                                </Button>
                              )}
                              <div className="flex-1" />
                              {quizCurrentQ < quizQuestions.length - 1 ? (
                                <Button size="sm" className="text-xs h-7" disabled={!isAnswerOf(q, quizAnswers[q.id])} onClick={() => setQuizCurrentQ(prev => prev + 1)}>
                                  Next <ChevronRight size={12} className="ml-1" />
                                </Button>
                              ) : (
                                <Button size="sm" className="text-xs h-7" disabled={!isAnswerOf(q, quizAnswers[q.id]) || quizSubmitting} onClick={submitQuiz}>
                                  {quizSubmitting ? "Scoring..." : "Submit Quiz"}
                                </Button>
                              )}
                            </div>
                          </div>
                        );
                      }

                      // Show Take Quiz button
                      return (
                        <div className="flex items-center gap-3">
                          <Button size="sm" variant="outline" className="text-xs h-7" onClick={() => startQuiz(mg.id, quiz.id)}>
                            Take Quiz
                          </Button>
                          <span className="text-[10px] text-muted-foreground">Quiz available: {quiz.method_group_name || "General"}</span>
                        </div>
                      );
                    })()}
                  </div>

                  {isNys && (<>
                  {/* Element 7 - NYS CLEP: Direct Observation of Safe Work Practices */}
                  <div className="border border-amber-300 dark:border-amber-700 rounded-lg p-3 bg-amber-50/40 dark:bg-amber-950/10">
                    <div className="flex items-center justify-between mb-1">
                      <div className="text-xs font-semibold">Element 7: Direct Observation of Safe Work Practices <span className="text-[9px] font-normal text-amber-700 dark:text-amber-400">NYS CLEP</span></div>
                      <label className="flex items-center gap-1 text-[10px] cursor-pointer shrink-0">
                        <input type="checkbox" checked={getTechDataForElement(7, mg.id).el7_na} onChange={e => { setTechField(7, mg.id, "el7_na", e.target.checked); if (e.target.checked) setTechField(7, mg.id, "passed", false); }} className="w-3.5 h-3.5" />
                        N/A
                      </label>
                    </div>
                    <p className="text-[10px] italic text-muted-foreground mb-2">10 NYCRR 58-1.2(d), HR S8(d). Observer (LD, TC, or TS as appropriate) documents direct observation that the employee follows the lab's safety practices.</p>
                    {getTechDataForElement(7, mg.id).el7_na ? (
                      <div>
                        <label className="text-[10px] text-muted-foreground">Justification (required)</label>
                        <Textarea className="text-xs min-h-[32px] border-amber-400" placeholder="Explain why this element is not applicable..." value={getTechDataForElement(7, mg.id).el7_na_justification} onChange={e => setTechField(7, mg.id, "el7_na_justification", e.target.value)} rows={2} />
                      </div>
                    ) : (
                      <div className="flex gap-2 items-end">
                        <div className="w-40">
                          <label className="text-[10px] text-muted-foreground">Date Observed</label>
                          <Input type="date" className="text-xs h-7" value={getTechDataForElement(7, mg.id).el7_date_observed} onChange={e => setTechField(7, mg.id, "el7_date_observed", e.target.value)} />
                        </div>
                        <div className="w-56">
                          <label className="text-[10px] text-muted-foreground">Observer (LD / TC / TS)</label>
                          <ObserverInitialsField
                            allowTyped
                            value={getTechDataForElement(7, mg.id).el7_observer_initials}
                            onChange={(v) => setTechField(7, mg.id, "el7_observer_initials", v)}
                            observers={qualifiedObservers || []}
                            isLoading={observersLoading}
                          />
                        </div>
                        <label className="flex items-center gap-1 text-[10px] cursor-pointer shrink-0 pb-1">
                          <input type="checkbox" checked={getTechDataForElement(7, mg.id).passed} onChange={e => setTechField(7, mg.id, "passed", e.target.checked)} className="w-3.5 h-3.5" />
                          Pass
                        </label>
                      </div>
                    )}
                  </div>

                  {/* Element 8 - NYS CLEP: Assessment of Delegated Supervisory Functions */}
                  <div className="border border-amber-300 dark:border-amber-700 rounded-lg p-3 bg-amber-50/40 dark:bg-amber-950/10">
                    <div className="flex items-center justify-between mb-1">
                      <div className="text-xs font-semibold">Element 8: Assessment of Delegated Supervisory Functions <span className="text-[9px] font-normal text-amber-700 dark:text-amber-400">NYS CLEP</span></div>
                      <label className="flex items-center gap-1 text-[10px] cursor-pointer shrink-0">
                        <input type="checkbox" checked={getTechDataForElement(8, mg.id).el8_na} onChange={e => { setTechField(8, mg.id, "el8_na", e.target.checked); if (e.target.checked) setTechField(8, mg.id, "passed", false); }} className="w-3.5 h-3.5" />
                        N/A
                      </label>
                    </div>
                    <p className="text-[10px] italic text-muted-foreground mb-2">10 NYCRR 58-1.2(d), HR S8(i). For staff who perform delegated supervisory or leadership functions. Use N/A for staff with no delegated supervisory duties.</p>
                    {getTechDataForElement(8, mg.id).el8_na ? (
                      <div>
                        <label className="text-[10px] text-muted-foreground">Justification (required)</label>
                        <Textarea className="text-xs min-h-[32px] border-amber-400" placeholder="Explain why this element is not applicable..." value={getTechDataForElement(8, mg.id).el8_na_justification} onChange={e => setTechField(8, mg.id, "el8_na_justification", e.target.value)} rows={2} />
                      </div>
                    ) : (
                      <div className="flex gap-2 items-end">
                        <div className="flex-1">
                          <label className="text-[10px] text-muted-foreground">Function Assessed</label>
                          <Input className="text-xs h-7" placeholder="e.g., QC review sign-off, corrective-action approval" value={getTechDataForElement(8, mg.id).el8_function_assessed} onChange={e => setTechField(8, mg.id, "el8_function_assessed", e.target.value)} />
                        </div>
                        <div className="w-40">
                          <label className="text-[10px] text-muted-foreground">Date</label>
                          <Input type="date" className="text-xs h-7" value={getTechDataForElement(8, mg.id).el8_date} onChange={e => setTechField(8, mg.id, "el8_date", e.target.value)} />
                        </div>
                        <label className="flex items-center gap-1 text-[10px] cursor-pointer shrink-0 pb-1">
                          <input type="checkbox" checked={getTechDataForElement(8, mg.id).passed} onChange={e => setTechField(8, mg.id, "passed", e.target.checked)} className="w-3.5 h-3.5" />
                          Pass
                        </label>
                      </div>
                    )}
                  </div>
                  </>)}
                </div>
              ))}
            </div>
          )}

          {/* ── WAIVED COMPETENCY FORM ── */}
          {program.type === "waived" && (
            <div className="space-y-3">
              <div className="text-sm font-semibold">Select 2 of 4 Methods</div>
              <p className="text-[10px] text-muted-foreground mb-2">For each waived instrument/test, select 2 methods and record evidence, date, initials, and pass/fail.</p>
              <div className="space-y-2">
                {WAIVED_METHODS.map((method, mIdx) => {
                  const num = mIdx + 1;
                  const selected = waivedMethods.includes(num);
                  const cell = waivedItems[num] || { methodNumber: num, evidence: "", date: "", initials: "", passed: false };
                  return (
                    <div key={num} className={`border rounded-lg p-3 ${selected ? "border-primary bg-primary/5" : "border-border"}`}>
                      <label className="flex items-start gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={e => {
                            if (e.target.checked) setWaivedMethods(prev => [...prev, num].slice(-4));
                            else setWaivedMethods(prev => prev.filter(m => m !== num));
                          }}
                          className="mt-0.5"
                        />
                        <div className="flex-1">
                          <div className="text-xs font-medium">{num}. {method}</div>
                          {selected && num === WAIVED_BLIND_METHOD && (
                            <div className="mt-2">
                              <WaivedSpecimenRows rows={cell.specimens ?? [{ evidence: cell.evidence, date: cell.date, initials: cell.initials, passed: cell.passed }]} onChange={(rows) => setWaivedItems(prev => ({ ...prev, [num]: { ...cell, specimens: rows } }))} testId="waived-form" />
                            </div>
                          )}
                          {selected && num !== WAIVED_BLIND_METHOD && (
                            <div className="mt-2 space-y-1.5">
                              <div className="flex gap-2">
                                <Input className="text-xs h-7 flex-1" placeholder="Evidence..." value={cell.evidence} onChange={e => setWaivedItems(prev => ({ ...prev, [num]: { ...cell, evidence: e.target.value } }))} />
                                <label className="flex items-center gap-1 text-[10px] shrink-0">
                                  <input type="checkbox" checked={cell.passed} onChange={e => setWaivedItems(prev => ({ ...prev, [num]: { ...cell, passed: e.target.checked } }))} className="w-3 h-3" />
                                  Pass
                                </label>
                              </div>
                              <div className="flex gap-2">
                                <Input type="date" className="text-xs h-7 w-36" value={cell.date} onChange={e => setWaivedItems(prev => ({ ...prev, [num]: { ...cell, date: e.target.value } }))} />
                                <Input className="text-xs h-7 w-20" placeholder="Initials" value={cell.initials} onChange={e => setWaivedItems(prev => ({ ...prev, [num]: { ...cell, initials: e.target.value } }))} maxLength={10} />
                              </div>
                            </div>
                          )}
                        </div>
                      </label>
                    </div>
                  );
                })}
              </div>
              {waivedMethods.length < 2 && (
                <p className="text-xs text-amber-600 mt-2">Select at least 2 methods (WT.03.01.01 EP 5).</p>
              )}
            </div>
          )}

          {/* ── NON-TECHNICAL COMPETENCY FORM ── */}
          {program.type === "nontechnical" && program.checklistItems && (
            <div className="space-y-3">
              <div>
                <div className="text-sm font-semibold">{isEvaluation ? "Evaluation Items" : "Non-Technical Checklist Items"}</div>
                <p className="text-xs text-muted-foreground">From this {isEvaluation ? "evaluation" : "competency"}'s checklist, which is changed on its Overview tab.</p>
              </div>
              <div className="border border-border rounded-lg overflow-hidden">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-primary/5">
                      <th className="p-2 text-left w-8">#</th>
                      <th className="p-2 text-left">Item</th>
                      <th className="p-2 text-left w-28">Date Met</th>
                      <th className="p-2 text-left w-20">Emp Init</th>
                      <th className="p-2 text-left w-20">Sup Init</th>
                    </tr>
                  </thead>
                  <tbody>
                    {isEvaluation && stageItems.length === 0 && (
                      <tr><td colSpan={5} className="p-3 text-muted-foreground" data-testid="evaluation-stage-empty">No items for the {assessmentTypeLabel(ntAssessmentType)} evaluation. Set each item's stage on the Overview tab.</td></tr>
                    )}
                    {stageItems.map(item => {
                      const cell = nonTechItems[item.label] || { dateMet: "", empInitials: "", supInitials: "" };
                      return (
                        <tr key={item.label} className="border-t border-border">
                          <td className="p-2 font-bold align-top">{item.label}.</td>
                          <td className="p-2">
                            <div className="whitespace-pre-line">{item.description}</div>
                            <QuizQuestionImage src={checklistPicture(program, item.image_id)} className="mt-1.5 max-h-56 max-w-full rounded border border-border bg-white object-contain" />
                          </td>
                          <td className="p-1.5">
                            <Input type="date" className="text-xs h-7" value={cell.dateMet} onChange={e => setNonTechItems(prev => ({ ...prev, [item.label]: { ...cell, dateMet: e.target.value } }))} />
                          </td>
                          <td className="p-1.5">
                            <Input className="text-xs h-7" placeholder="Init" value={cell.empInitials} onChange={e => setNonTechItems(prev => ({ ...prev, [item.label]: { ...cell, empInitials: e.target.value } }))} maxLength={10} />
                          </td>
                          <td className="p-1.5">
                            <Input className="text-xs h-7" placeholder="Init" value={cell.supInitials} onChange={e => setNonTechItems(prev => ({ ...prev, [item.label]: { ...cell, supInitials: e.target.value } }))} maxLength={10} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="flex gap-3">
                <div>
                  <label className="text-xs font-medium block mb-1">Departmental Completion Date</label>
                  <Input type="date" className="text-xs h-7 w-40" value={ntCompletionDate} onChange={e => setNtCompletionDate(e.target.value)} />
                </div>
              </div>
            </div>
          )}

          {/* ── Remediation: only when the evaluator chose it. An entry with no Pass yet isn't a failure (Michael Q179 = 1), and the plan
              was only ever saved for a Remediation status, so this box was asking for something it threw away. ── */}
          {(status === "fail" || status === "remediation") && (
            <div className="bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-lg p-3">
              <p className="text-xs text-amber-700 dark:text-amber-400 font-medium mb-2">
                This employee requires additional training and may not perform patient testing unsupervised until remediation is complete.
              </p>
              <div className="space-y-2">
                <Textarea placeholder="Action plan..." value={remediationPlan} onChange={e => setRemediationPlan(e.target.value)} className="text-xs" rows={3} />
                <div>
                  <label className="text-[10px] text-muted-foreground">Target Completion Date</label>
                  <Input type="date" className="text-xs h-7 w-40" value={remediationDate} onChange={e => setRemediationDate(e.target.value)} />
                </div>
              </div>
            </div>
          )}

          {/* ── Overall Determination ── */}
          <div className="border border-border rounded-lg p-3">
            <div className="text-xs font-semibold mb-2">Overall Determination</div>
            <div className="flex gap-3">
              {(["pass", "fail", "remediation"] as const).map(s => (
                <label key={s} className={`flex items-center gap-2 text-xs cursor-pointer px-3 py-1.5 rounded-full border ${status === s ? (s === "pass" ? "border-emerald-500 bg-emerald-50 text-emerald-700" : s === "fail" ? "border-red-500 bg-red-50 text-red-700" : "border-amber-500 bg-amber-50 text-amber-700") : "border-border"}`}>
                  <input type="radio" name="status" checked={status === s} onChange={() => setStatus(s)} className="sr-only" />
                  {isEvaluation
                    ? (s === "pass" ? "Satisfactory" : s === "fail" ? "Unsatisfactory" : "Improvement Plan Required")
                    : (s === "pass" ? "Pass" : s === "fail" ? "Fail" : "Remediation Required")}
                </label>
              ))}
            </div>
          </div>

          {/* ── Employee Acknowledgement (TJC language) ── */}
          <div className="border-2 border-primary/30 rounded-lg p-4 bg-primary/[0.02]">
            <div className="text-xs font-bold text-primary mb-2">Employee Acknowledgement</div>
            {isEvaluation ? (
              <p className="text-[10px] text-muted-foreground leading-relaxed mb-3">The employee signs that this evaluation has been reviewed with them.</p>
            ) : (
              <>
                <p className="text-[10px] text-muted-foreground leading-relaxed mb-1">Prior to performing laboratory duties, the following are completed:</p>
                <ul className="text-[10px] text-muted-foreground list-disc ml-4 mb-3 space-y-0.5">
                  <li>The laboratory director or designee documents that staff have completed orientation and have demonstrated competence in performing their required duties.</li>
                  <li>The staff member affirms, in writing, that they can perform the duties for which orientation was provided.</li>
                </ul>
              </>
            )}
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <div className="text-[10px] font-semibold text-muted-foreground">Employee</div>
                <Input className="text-xs h-7" placeholder="Print name" value={empPrintName} onChange={e => setEmpPrintName(e.target.value)} />
                <div className="flex gap-2">
                  <Input className="text-xs h-7 w-20" placeholder="Initials" value={empInitials} onChange={e => setEmpInitials(e.target.value)} maxLength={10} />
                  <Input type="date" className="text-xs h-7 flex-1" value={empAckDate} onChange={e => setEmpAckDate(e.target.value)} />
                </div>
              </div>
              <div className="space-y-1.5">
                <div className="text-[10px] font-semibold text-muted-foreground">Supervisor</div>
                <Input className="text-xs h-7" placeholder="Print name" value={supPrintName} onChange={e => setSupPrintName(e.target.value)} />
                <div className="flex gap-2">
                  <Input className="text-xs h-7 w-20" placeholder="Initials" value={supInitials} onChange={e => setSupInitials(e.target.value)} maxLength={10} />
                  <Input type="date" className="text-xs h-7 flex-1" value={supAckDate} onChange={e => setSupAckDate(e.target.value)} />
                </div>
              </div>
            </div>
          </div>

          {/* ── Actions ── */}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
            <Button
              size="sm"
              disabled={!employeeId || creating || (program.type === "waived" && waivedMethods.length < 2) || (program.type === "technical" && (program.methodGroups?.length ?? 0) === 0)}
              onClick={handleCreate}
              data-testid="assessment-save"
            >
              {creating ? "Saving..." : isEvaluation ? "Save Evaluation" : "Save Assessment"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
    {/* Wave I PR I3: PT sample picker. Mounted as a sibling of the
        main dialog so it floats above. onSelect fills sample_id and
        acceptable for the method group that opened it; the lab director
        still chooses the Sample Type from the existing curated dropdown. */}
    <PTSamplePickerDialog
      open={ptPickerMgId !== null}
      onOpenChange={(v) => { if (!v) setPtPickerMgId(null); }}
      labId={activeLabId ?? null}
      programId={program.id}
      employeeId={employeeId}
      onSelect={(s: PTSample) => {
        if (ptPickerMgId === null) return;
        // An event with no ID or name in VeritaPT leaves the Sample ID for the evaluator to enter.
        if (s.suggestedSampleId) setTechField(5, ptPickerMgId, "el5_sample_id", s.suggestedSampleId);
        else toast({ title: "Enter the sample ID", description: "This event has no event ID or name in VeritaPT™." });
        if (s.suggestedAcceptable === 1) setTechField(5, ptPickerMgId, "el5_acceptable", true);
        else if (s.suggestedAcceptable === 0) setTechField(5, ptPickerMgId, "el5_acceptable", false);
      }}
    />
    </>
  );
}

// ── Quizzes Tab ─────────────────────────────────────────────────────────

function QuizzesTab({ program, autoOpenNew }: { program: Program; autoOpenNew?: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const isReadOnly = useIsReadOnly("veritacomp");
  const [newQuizOpen, setNewQuizOpen] = useState(!!autoOpenNew);
  const [confirmDelete, setConfirmDelete] = useState<QuizListItem | null>(null);
  const [previewQuizId, setPreviewQuizId] = useState<number | null>(null);
  // 2026-06-09 PR2: Assign-to-employees dialog. Opens the bulk-assign
  // multi-select that creates competency_quiz_assignments rows.
  const [assignQuizId, setAssignQuizId] = useState<number | null>(null);
  // 2026-11-11 (Redington): each person's attempts and answers, and Assign a retake.
  const [resultsQuizId, setResultsQuizId] = useState<number | null>(null);

  const { data: quizzes, isLoading } = useQuery<QuizListItem[]>({
    queryKey: ["/api/veritacomp/programs", program.id, "quizzes"],
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/veritacomp/programs/${program.id}/quizzes`, { headers: authHeaders() });
      if (!res.ok) return [];
      return res.json();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (quizId: number) => {
      const res = await fetch(`${API_BASE}/api/veritacomp/quizzes/${quizId}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Delete failed");
      }
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/veritacomp/programs", program.id, "quizzes"] });
      toast({ title: "Quiz deleted" });
      setConfirmDelete(null);
    },
    onError: (e: any) => {
      toast({ title: "Cannot delete", description: e.message, variant: "destructive" });
      setConfirmDelete(null);
    },
  });

  function methodGroupNames(q: QuizListItem): string {
    const groups = program.methodGroups || [];
    if (q.method_group_ids) {
      try {
        const ids: number[] = JSON.parse(q.method_group_ids);
        const names = groups.filter(g => ids.includes(g.id)).map(g => g.name);
        if (names.length) return names.join(", ");
      } catch {}
    }
    if (q.method_group_id) {
      const g = groups.find(g => g.id === q.method_group_id);
      if (g) return g.name;
    }
    return q.method_group_name || "All method groups";
  }

  const programQuizzes = (quizzes || []).filter(q => q.program_id === program.id);
  const systemQuizzes = (quizzes || []).filter(q => q.user_id === 0 && q.program_id !== program.id);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold">Element 6: Problem-Solving Quizzes</h3>
          <p className="text-xs text-muted-foreground">
            Written quizzes used as Element 6 evidence on competency assessments. Per 42 CFR 493.1235, Element 6 assesses problem-solving skills.
          </p>
        </div>
        {!isReadOnly && (
          <Button size="sm" onClick={() => setNewQuizOpen(true)}>
            <Plus className="h-4 w-4 mr-1.5" /> New Quiz
          </Button>
        )}
      </div>

      {isLoading ? (
        <div className="h-32 rounded-lg bg-muted/40 animate-pulse" />
      ) : (
        <>
          <div>
            <div className="text-xs font-semibold text-muted-foreground mb-2">This Program ({programQuizzes.length})</div>
            {programQuizzes.length === 0 ? (
              <Card>
                <CardContent className="py-6 text-center text-xs text-muted-foreground">
                  No quizzes yet. Click "New Quiz" to author one or upload a JSON file.
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-2">
                {programQuizzes.map(q => (
                  <QuizCardWithAssignStatus
                    key={q.id}
                    quiz={q}
                    methodGroupLabel={methodGroupNames(q)}
                    followsLine={quizFollowsLine(q, program.methodGroups || [])}
                    isReadOnly={isReadOnly}
                    onPreview={() => setPreviewQuizId(q.id)}
                    onAssign={() => setAssignQuizId(q.id)}
                    onResults={() => setResultsQuizId(q.id)}
                    onDelete={() => setConfirmDelete(q)}
                  />
                ))}
              </div>
            )}
          </div>

          {systemQuizzes.length > 0 && (
            <div>
              <div className="text-xs font-semibold text-muted-foreground mb-2">System Defaults ({systemQuizzes.length})</div>
              <div className="space-y-2">
                {systemQuizzes.map(q => (
                  <Card
                    key={q.id}
                    className="bg-muted/30 cursor-pointer hover:bg-muted/50 transition-colors"
                    onClick={() => setPreviewQuizId(q.id)}
                  >
                    <CardContent className="py-3">
                      <div className="text-sm font-medium">{q.title || q.method_group_name || `Quiz #${q.id}`}</div>
                      <div className="text-[11px] text-muted-foreground">
                        Built-in &middot; available to all programs
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {newQuizOpen && (
        <NewQuizDialog
          program={program}
          onClose={() => setNewQuizOpen(false)}
          onCreated={() => {
            setNewQuizOpen(false);
            qc.invalidateQueries({ queryKey: ["/api/veritacomp/programs", program.id, "quizzes"] });
          }}
        />
      )}

      {previewQuizId !== null && (
        <QuizPreviewDialog
          program={program}
          quizId={previewQuizId}
          readOnly={isReadOnly}
          onClose={() => setPreviewQuizId(null)}
        />
      )}

      {assignQuizId !== null && (
        <AssignQuizDialog
          quizId={assignQuizId}
          onClose={() => setAssignQuizId(null)}
          onAssigned={() => {
            qc.invalidateQueries({ queryKey: ["/api/veritacomp/quizzes", assignQuizId, "assignments"] });
            qc.invalidateQueries({ queryKey: ["/api/veritacomp/quizzes", assignQuizId, "results"] });
          }}
        />
      )}

      {resultsQuizId !== null && (
        <QuizResultsDialog quizId={resultsQuizId} onClose={() => setResultsQuizId(null)} />
      )}

      {confirmDelete && (
        <Dialog open onOpenChange={(o) => { if (!o) setConfirmDelete(null); }}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Delete quiz?</DialogTitle>
            </DialogHeader>
            <p className="text-sm text-muted-foreground">
              This will remove "{confirmDelete.title || confirmDelete.method_group_name || `Quiz #${confirmDelete.id}`}" from this program. Quizzes that already have recorded results cannot be deleted.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" size="sm" onClick={() => setConfirmDelete(null)}>Cancel</Button>
              <Button
                variant="destructive"
                size="sm"
                onClick={() => deleteMutation.mutate(confirmDelete.id)}
                disabled={deleteMutation.isPending}
              >
                {deleteMutation.isPending ? "Deleting..." : "Delete"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

// ── 2026-06-09 PR2: QuizCardWithAssignStatus ───────────────────────────
// Each row in the Quizzes tab. Surfaces the assign roster (assigned /
// completed / overdue counts) so the director sees status at a glance,
// and exposes an "Assign" action that opens AssignQuizDialog.
interface QuizAssignmentSummary {
  id: number;
  staff_employee_id: number;
  employee_name: string;
  employee_title: string | null;
  due_date: string | null;
  status: "assigned" | "completed";
  attempt_no?: number;
  assigned_at: string;
  completed_at: string | null;
  completed_result_id: number | null;
  score: number | null;
  passed: number | null;
  voided?: boolean;
}

// One row per person: their latest attempt (a retake adds a row per attempt, 2026-11-11).
function latestAttemptPerPerson(assignments: QuizAssignmentSummary[]): QuizAssignmentSummary[] {
  const byPerson = new Map<number, QuizAssignmentSummary>();
  for (const a of assignments) {
    const prev = byPerson.get(a.staff_employee_id);
    if (!prev || (a.attempt_no ?? 1) > (prev.attempt_no ?? 1)) byPerson.set(a.staff_employee_id, a);
  }
  return Array.from(byPerson.values());
}

function QuizCardWithAssignStatus({
  quiz, methodGroupLabel, followsLine, isReadOnly, onPreview, onAssign, onResults, onDelete,
}: {
  quiz: QuizListItem;
  methodGroupLabel: string;
  followsLine: string | null;
  isReadOnly: boolean;
  onPreview: () => void;
  onAssign: () => void;
  onResults: () => void;
  onDelete: () => void;
}) {
  const { data: assignmentData } = useQuery<{ assignments: QuizAssignmentSummary[] }>({
    queryKey: ["/api/veritacomp/quizzes", quiz.id, "assignments"],
    queryFn: async () => {
      const r = await fetch(`${API_BASE}/api/veritacomp/quizzes/${quiz.id}/assignments`, { headers: authHeaders() });
      if (!r.ok) return { assignments: [] };
      return r.json();
    },
  });
  // Counted by person, from each person's latest attempt.
  const latest = latestAttemptPerPerson(assignmentData?.assignments ?? []);
  const total = latest.length;
  // A voided latest attempt (shared/quizAttemptVoid.ts) is neither completed nor not passed: it waits on a retake.
  const voidedLatest = latest.filter(a => a.status === "completed" && a.voided).length;
  const completed = latest.filter(a => a.status === "completed" && !a.voided).length;
  const notPassed = latest.filter(a => a.status === "completed" && !a.voided && a.passed != null && !a.passed).length;
  const pending = total - completed - voidedLatest;
  const today = labTodayIso();
  const overdue = latest.filter(a => a.status === "assigned" && a.due_date && a.due_date < today).length;

  return (
    <Card
      className="cursor-pointer hover:bg-muted/40 transition-colors"
      onClick={onPreview}
    >
      <CardContent className="py-3 space-y-2">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium truncate">{quiz.title || quiz.method_group_name || `Quiz #${quiz.id}`}</div>
            <div className="text-[11px] text-muted-foreground truncate">
              {methodGroupLabel} &middot; created {labDayOf(quiz.created_at)}
              {quiz.randomize_questions ? " · randomized" : ""}
              {quiz.auto_retake ? " · retakes automatically" : ""}
              {quiz.randomize_options ? " · choices shuffled" : ""}
              {` · ${passScoreText(passScoreOf(quiz)).toLowerCase()}`}
            </div>
            {followsLine && <div className="text-[11px] text-muted-foreground" data-testid="quiz-follows-group">{followsLine}</div>}
          </div>
          {!isReadOnly && (
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="sm"
                className="text-xs h-7"
                onClick={(e) => { e.stopPropagation(); onResults(); }}
                data-testid={`quiz-results-btn-${quiz.id}`}
              >
                <BarChart3 className="h-3.5 w-3.5 mr-1" /> Results
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="text-xs h-7"
                onClick={(e) => { e.stopPropagation(); onAssign(); }}
                data-testid={`quiz-assign-btn-${quiz.id}`}
              >
                <Users className="h-3.5 w-3.5 mr-1" /> Assign
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive hover:text-destructive"
                onClick={(e) => { e.stopPropagation(); onDelete(); }}
                data-fn="delete"
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          )}
        </div>
        {total > 0 && (
          <div className="text-[11px] flex flex-wrap items-center gap-x-3 gap-y-0.5 pt-1 border-t border-border" data-testid={`quiz-status-${quiz.id}`}>
            <span className="text-muted-foreground">Status:</span>
            <span className="font-medium text-emerald-700 dark:text-emerald-400">
              {completed} completed
              {notPassed > 0 && <span className="text-red-700 dark:text-red-400"> ({notPassed} not passed)</span>}
            </span>
            <span className="font-medium text-amber-700 dark:text-amber-400">{pending} pending</span>
            {voidedLatest > 0 && <span className="text-muted-foreground">{voidedLatest} voided, awaiting a retake</span>}
            {overdue > 0 && (
              <span className="font-semibold text-red-700 dark:text-red-400">{overdue} overdue</span>
            )}
            <span className="text-muted-foreground">of {total} assigned</span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ── 2026-11-11: QuizResultsDialog (Redington) ───────────────────────────
// Opened from Results on a quiz card. Every person assigned the quiz, every attempt (number, date, score, Pass or Fail), the
// answers given on an attempt marked right or wrong, and Assign a retake for a person whose latest attempt failed. The server
// (GET /api/veritacomp/quizzes/:id/results) decides who may read it and whether a retake is allowed (shared/quizRetake.ts).
interface QuizResultAnswer { question_id: string; selected_answer: string | null; correct: boolean }
interface QuizResultAttempt {
  assignment_id: number;
  attempt_no: number;
  status: "assigned" | "completed";
  assigned_at: string;
  due_date: string | null;
  completed_at: string | null;
  result_id: number | null;
  date_taken: string | null;
  score: number | null;
  passed: boolean | null;
  /** The passing score this attempt was graded at (shared/quizPassScore.ts); null while it is not taken. */
  pass_score?: number | null;
  voided?: boolean;
  voided_at?: string | null;
  void_reason?: string | null;
  answers?: QuizResultAnswer[];
}
interface QuizResultPerson {
  staff_employee_id: number;
  employee_name: string;
  employee_title: string | null;
  on_roster: boolean;
  attempts: QuizResultAttempt[];
  latest_attempt_no: number;
  can_retake: boolean;
  next_attempt_no: number | null;
  retake_refusal: string | null;
}
interface QuizResultsPayload {
  quiz: { id: number; title: string; pass_score?: number };
  own_only: boolean;
  question_format: string;
  questions?: QuizQuestion[];
  people: QuizResultPerson[];
}

// optionLetter comes from shared/quizOptions.ts: a key or answer names an option by position (A = first), and an answer saved
// before 2026-11-18 by the option's first character. optionChosen and optionIsKey (shared/quizQuestionTypes.ts) read both, and a
// select-all key or answer as a set of positions.

function AttemptOutcome({ attempt }: { attempt: QuizResultAttempt }) {
  if (attempt.status !== "completed") return <Badge variant="outline" className="text-[10px] border-amber-400 text-amber-700 dark:text-amber-400">Not taken yet</Badge>;
  if (attempt.voided) return <Badge variant="outline" className="text-[10px] border-dashed text-muted-foreground" data-testid="quiz-attempt-voided">Voided</Badge>;
  if (attempt.passed == null) return <Badge variant="outline" className="text-[10px]">No score</Badge>;
  return attempt.passed
    ? <Badge className="text-[10px] bg-emerald-600 hover:bg-emerald-600 text-white">Pass</Badge>
    : <Badge className="text-[10px] bg-red-600 hover:bg-red-600 text-white">Fail</Badge>;
}

function QuizResultsDialog({ quizId, onClose }: { quizId: number; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [viewing, setViewing] = useState<{ personId: number; assignmentId: number } | null>(null);
  const [retakeFor, setRetakeFor] = useState<number | null>(null);
  const [retakeDue, setRetakeDue] = useState("");
  const [saving, setSaving] = useState(false);
  // Void an attempt (2026-11-18, shared/quizAttemptVoid.ts): the result id being voided and the reason typed.
  const [voidFor, setVoidFor] = useState<number | null>(null);
  const [voidReason, setVoidReason] = useState("");

  async function voidAttempt(a: QuizResultAttempt, person: QuizResultPerson) {
    if (a.result_id == null) return;
    const problem = voidReasonProblem(voidReason);
    if (problem) { toast({ title: "Not voided", description: problem, variant: "destructive" }); return; }
    setSaving(true);
    try {
      const r = await fetch(`${API_BASE}/api/veritacomp/quiz-results/${a.result_id}/void`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ reason: voidReason.trim() }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || "The attempt wasn't voided");
      toast({
        title: `Attempt ${a.attempt_no} voided for ${person.employee_name}`,
        description: "It stays in the history marked Voided and no longer counts as a Pass or Fail.",
      });
      setVoidFor(null);
      setVoidReason("");
    } catch (e: any) {
      toast({ title: "Not voided", description: e.message, variant: "destructive" });
    } finally {
      setSaving(false);
      qc.invalidateQueries({ queryKey: ["/api/veritacomp/quizzes", quizId, "results"] });
      qc.invalidateQueries({ queryKey: ["/api/veritacomp/quizzes", quizId, "assignments"] });
    }
  }

  const { data, isLoading, error } = useQuery<QuizResultsPayload>({
    queryKey: ["/api/veritacomp/quizzes", quizId, "results"],
    queryFn: async () => {
      const r = await fetch(`${API_BASE}/api/veritacomp/quizzes/${quizId}/results`, { headers: authHeaders() });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || "Could not load the results");
      return body;
    },
  });

  async function assignRetake(person: QuizResultPerson) {
    setSaving(true);
    try {
      const r = await fetch(`${API_BASE}/api/veritacomp/quizzes/${quizId}/retake`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ staff_employee_id: person.staff_employee_id, due_date: retakeDue || null }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || "The retake wasn't assigned");
      toast({
        title: `Attempt ${body.attempt_no} assigned to ${person.employee_name}`,
        description: "They'll see it under My sign-offs, Take a Quiz, on their staff login. The earlier attempt stays on record.",
      });
      setRetakeFor(null);
      setRetakeDue("");
      qc.invalidateQueries({ queryKey: ["/api/veritacomp/quizzes", quizId, "results"] });
      qc.invalidateQueries({ queryKey: ["/api/veritacomp/quizzes", quizId, "assignments"] });
    } catch (e: any) {
      toast({ title: "Retake not assigned", description: e.message, variant: "destructive" });
      qc.invalidateQueries({ queryKey: ["/api/veritacomp/quizzes", quizId, "results"] });
    } finally {
      setSaving(false);
    }
  }

  const person = viewing ? data?.people.find((p) => p.staff_employee_id === viewing.personId) : undefined;
  const attempt = viewing ? person?.attempts.find((a) => a.assignment_id === viewing.assignmentId) : undefined;

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto" data-testid="quiz-results-dialog">
        <DialogHeader>
          <DialogTitle>Results: {data?.quiz.title || `Quiz #${quizId}`}</DialogTitle>
        </DialogHeader>

        {isLoading ? (
          <div className="h-32 rounded-lg bg-muted/40 animate-pulse" />
        ) : error ? (
          <div className="text-sm text-destructive" data-testid="quiz-results-error">{(error as Error).message}</div>
        ) : !data ? null : person && attempt ? (
          <QuizAttemptAnswers
            person={person}
            attempt={attempt}
            questions={data.questions || []}
            questionFormat={data.question_format}
            onBack={() => setViewing(null)}
          />
        ) : (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              Everyone assigned this quiz and every attempt they've taken on their staff login. A pass needs {data.quiz.pass_score ?? 100}% or more, this quiz's passing score; each attempt keeps the passing score it was graded at. Open an attempt to see the
              answers given. When someone's latest attempt failed or was voided, Assign a retake gives them the next attempt; the earlier attempt
              stays on record. Void an attempt that shouldn't count (for example, one scored by a system error): it stays in the history with your reason.
            </p>
            {data.people.length === 0 ? (
              <div className="text-xs text-muted-foreground border border-border rounded-md p-4 text-center" data-testid="quiz-results-empty">
                Nobody has been assigned this quiz yet. Use Assign on the quiz card.
              </div>
            ) : data.people.map((p) => {
              const latest = p.attempts[p.attempts.length - 1];
              return (
                <div key={p.staff_employee_id} className="border border-border rounded-md p-3 space-y-2" data-testid="quiz-results-person" data-staff-id={p.staff_employee_id}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-medium" data-testid="quiz-results-name">{p.employee_name}</div>
                      {p.employee_title && <div className="text-[11px] text-muted-foreground">{p.employee_title}</div>}
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      {p.attempts.length} attempt{p.attempts.length === 1 ? "" : "s"}
                    </div>
                  </div>
                  <div className="divide-y divide-border border border-border rounded">
                    {p.attempts.map((a) => (
                      <div key={a.assignment_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1.5 text-xs" data-testid="quiz-results-attempt" data-attempt-no={a.attempt_no}>
                        <span className="font-medium w-20 shrink-0">Attempt {a.attempt_no}</span>
                        <span className="text-muted-foreground min-w-[9rem]">
                          {a.status === "completed"
                            ? `Taken ${a.date_taken || labDayOfStamp(a.completed_at)}`
                            : `Assigned ${labDayOfStamp(a.assigned_at)}${a.due_date ? `, due ${a.due_date}` : ""}`}
                        </span>
                        <span className="w-12 font-semibold" data-testid="quiz-results-score">{a.score != null ? `${a.score}%` : ""}</span>
                        {a.pass_score != null && a.pass_score !== data.quiz.pass_score && (
                          <span className="text-[11px] text-muted-foreground" data-testid="quiz-results-attempt-pass">graded at a passing score of {a.pass_score}%</span>
                        )}
                        <AttemptOutcome attempt={a} />
                        {a.status === "completed" && a.result_id != null && (
                          <span className="ml-auto flex items-center gap-1">
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-6 text-xs"
                              onClick={() => setViewing({ personId: p.staff_employee_id, assignmentId: a.assignment_id })}
                              data-testid={`quiz-results-view-${a.assignment_id}`}
                            >
                              View answers
                            </Button>
                            {!data.own_only && !a.voided && voidFor !== a.result_id && (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-6 text-xs text-muted-foreground"
                                onClick={() => { setVoidFor(a.result_id); setVoidReason(""); }}
                                data-testid={`quiz-void-btn-${a.result_id}`}
                                data-fn="delete"
                              >
                                Void
                              </Button>
                            )}
                          </span>
                        )}
                        {a.voided && (
                          <div className="basis-full text-[11px] text-muted-foreground" data-testid={`quiz-void-line-${a.result_id}`}>
                            {voidedLine(a, labDayOfStamp)}
                          </div>
                        )}
                        {!a.voided && voidFor === a.result_id && a.result_id != null && (
                          <div className="basis-full space-y-2 border border-border rounded-md p-2 bg-muted/30" data-testid={`quiz-void-form-${a.result_id}`}>
                            <p className="text-[11px] text-muted-foreground">
                              Voiding keeps this attempt in the history, marked Voided with your reason, and it no longer counts as a Pass or Fail.
                              It can't be undone. Assign a retake afterwards to give {p.employee_name} a new attempt.
                            </p>
                            <Label htmlFor={`quiz-void-reason-${a.result_id}`} className="text-xs">Reason (required)</Label>
                            <Textarea
                              id={`quiz-void-reason-${a.result_id}`}
                              value={voidReason}
                              onChange={(e) => setVoidReason(e.target.value)}
                              maxLength={VOID_REASON_MAX}
                              rows={2}
                              className="text-xs"
                              placeholder="For example: scored by a system error"
                              data-testid={`quiz-void-reason-${a.result_id}`}
                            />
                            <div className="flex gap-2">
                              <Button size="sm" variant="destructive" className="h-8 text-xs" disabled={saving || !voidReason.trim()} onClick={() => voidAttempt(a, p)} data-testid={`quiz-void-confirm-${a.result_id}`}>
                                {saving ? "Voiding..." : `Void attempt ${a.attempt_no}`}
                              </Button>
                              <Button size="sm" variant="ghost" className="h-8 text-xs" disabled={saving} onClick={() => { setVoidFor(null); setVoidReason(""); }}>Cancel</Button>
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                  {p.can_retake && retakeFor !== p.staff_employee_id && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-xs h-7"
                      onClick={() => { setRetakeFor(p.staff_employee_id); setRetakeDue(""); }}
                      data-testid={`quiz-retake-btn-${p.staff_employee_id}`}
                    >
                      Assign a retake
                    </Button>
                  )}
                  {p.can_retake && retakeFor === p.staff_employee_id && (
                    <div className="flex flex-wrap items-end gap-2 border border-border rounded-md p-2 bg-muted/30" data-testid={`quiz-retake-form-${p.staff_employee_id}`}>
                      <div className="space-y-1">
                        <Label htmlFor={`quiz-retake-due-${p.staff_employee_id}`} className="text-xs">Due date (optional)</Label>
                        <Input
                          id={`quiz-retake-due-${p.staff_employee_id}`}
                          type="date"
                          value={retakeDue}
                          onChange={(e) => setRetakeDue(e.target.value)}
                          className="w-44 h-8 text-xs"
                          data-testid={`quiz-retake-due-${p.staff_employee_id}`}
                        />
                      </div>
                      <Button size="sm" className="h-8 text-xs" disabled={saving} onClick={() => assignRetake(p)} data-testid={`quiz-retake-confirm-${p.staff_employee_id}`}>
                        {saving ? "Assigning..." : `Assign attempt ${p.next_attempt_no}`}
                      </Button>
                      <Button size="sm" variant="ghost" className="h-8 text-xs" disabled={saving} onClick={() => setRetakeFor(null)}>Cancel</Button>
                    </div>
                  )}
                  {!p.can_retake && p.retake_refusal === "NOT_ON_ROSTER" && latest?.status === "completed" && latest.passed === false && (
                    <div className="text-[11px] text-muted-foreground" data-testid="quiz-retake-not-on-roster">
                      Not on this lab's active roster, so a retake can't be assigned.
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// One attempt's answers: each question marked right or wrong as it was scored, the answer given and the correct answer.
function QuizAttemptAnswers({
  person, attempt, questions, questionFormat, onBack,
}: {
  person: QuizResultPerson;
  attempt: QuizResultAttempt;
  questions: QuizQuestion[];
  questionFormat: string;
  onBack: () => void;
}) {
  const answers = attempt.answers || [];
  const byQuestion = new Map(answers.map((a) => [a.question_id, a]));
  const onQuiz = new Set(questions.map((q) => q.id));
  const offQuiz = answers.filter((a) => !onQuiz.has(a.question_id));
  const rightCount = questions.filter((q) => byQuestion.get(q.id)?.correct).length;
  return (
    <div className="space-y-3" data-testid="quiz-attempt-answers">
      <Button size="sm" variant="outline" className="text-xs h-7" onClick={onBack} data-testid="quiz-results-back">
        <ChevronLeft className="h-3.5 w-3.5 mr-1" /> Back to results
      </Button>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border border-border rounded-md p-2 bg-muted/30 text-sm">
        <span className="font-medium">{person.employee_name}</span>
        <span>Attempt {attempt.attempt_no}</span>
        <span className="text-muted-foreground">Taken {attempt.date_taken || labDayOfStamp(attempt.completed_at)}</span>
        <span className="font-semibold">{attempt.score != null ? `${attempt.score}%` : ""}</span>
        {attempt.pass_score != null && <span className="text-xs text-muted-foreground" data-testid="quiz-attempt-pass">{passScoreText(attempt.pass_score)}</span>}
        <AttemptOutcome attempt={attempt} />
        <span className="text-xs text-muted-foreground">{rightCount} of {questions.length} right</span>
        {attempt.voided && <span className="basis-full text-[11px] text-muted-foreground">{voidedLine(attempt, labDayOfStamp)}</span>}
      </div>
      <p className="text-[11px] text-muted-foreground">Right or wrong is as the attempt was scored when it was submitted.</p>
      <ol className="space-y-3">
        {questions.map((q, qi) => {
          const given = byQuestion.get(q.id);
          const right = !!given?.correct;
          return (
            <li key={q.id} className={`border rounded-md p-3 text-sm ${right ? "border-emerald-300 dark:border-emerald-800" : "border-red-300 dark:border-red-800"}`} data-testid="quiz-answer-row" data-correct={right ? "true" : "false"}>
              <div className="flex items-start justify-between gap-2">
                <div className="font-medium">
                  Q{qi + 1}.{" "}
                  {q.method_group_name && <span className="font-normal text-muted-foreground">({q.method_group_name}) </span>}
                  {renderQuizPrompt(q.question, questionFormat)}
                </div>
                {right
                  ? <Badge className="shrink-0 text-[10px] bg-emerald-600 hover:bg-emerald-600 text-white" data-testid="quiz-answer-mark">Right</Badge>
                  : <Badge className="shrink-0 text-[10px] bg-red-600 hover:bg-red-600 text-white" data-testid="quiz-answer-mark">{given ? "Wrong" : "No answer"}</Badge>}
              </div>
              <QuizQuestionImage src={q.image} className="block my-2 max-h-48 max-w-full rounded border border-border bg-white object-contain" />
              {/* A numeric answer beside its key; a select-all question marks every option chosen and every option in the key
                  (shared/quizQuestionTypes.ts). */}
              {questionKind(q) === "numeric" && given && <QuizNumericReview q={q} answer={given.selected_answer} correct={given.correct} />}
              {questionKind(q) === "numeric" && !given && <div className="text-xs mt-1" data-testid="quiz-numeric-key">Correct answer: <span className="font-semibold">{numericKeyText(q)}</span></div>}
              {questionKind(q) === "select_all" && <div className="text-[11px] text-muted-foreground mt-1">{given ? selectAllVerdict(given.correct) : SELECT_ALL_PROMPT}</div>}
              <ul className="mt-1 space-y-0.5 list-none">
                {q.options.map((opt, oIdx) => {
                  const letter = optionLetter(oIdx);
                  const display = opt.startsWith(`${letter}.`) ? opt : `${letter}. ${opt}`;
                  const isSel = optionChosen(q, given?.selected_answer, oIdx);
                  const isCorrect = optionIsKey(q, oIdx);
                  return (
                    <li
                      key={oIdx}
                      className={`text-xs px-1.5 py-0.5 rounded ${isSel && isCorrect ? "bg-emerald-100 dark:bg-emerald-900/40" : isSel ? "bg-red-100 dark:bg-red-900/40" : isCorrect ? "bg-emerald-50 dark:bg-emerald-950/30" : ""}`}
                    >
                      <span className="inline-block w-4">{isSel ? "●" : "○"}</span>
                      {display}
                      {isSel && <span className="ml-2 font-semibold">Their answer</span>}
                      {isCorrect && <span className="ml-2 font-semibold text-emerald-700 dark:text-emerald-400">Correct answer</span>}
                    </li>
                  );
                })}
              </ul>
              {q.explanation && (
                <div className="mt-1 text-[11px] text-muted-foreground italic">
                  <span className="font-semibold not-italic">Explanation:</span> {q.explanation}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {offQuiz.length > 0 && (
        <div className="text-xs text-muted-foreground border border-border rounded-md p-2" data-testid="quiz-answers-off-quiz">
          {offQuiz.length} answer{offQuiz.length === 1 ? " is" : "s are"} for a question no longer on this quiz:{" "}
          {offQuiz.map((a) => `${a.selected_answer ?? "no answer"} (${a.correct ? "right" : "wrong"})`).join(", ")}.
        </div>
      )}
    </div>
  );
}

// ── 2026-06-09 PR2: AssignQuizDialog ────────────────────────────────────
// Bulk-assign the quiz to N staff employees from the current lab's
// universal VeritaStaff roster. Reuses /api/labs/:labId/veritastaff
// (the roster endpoint already powering the employee picker elsewhere).
interface StaffEmpForAssign {
  id: number;
  first_name: string;
  last_name: string;
  title: string | null;
  status: string;
}

function AssignQuizDialog({
  quizId, onClose, onAssigned,
}: {
  quizId: number;
  onClose: () => void;
  onAssigned: () => void;
}) {
  const { toast } = useToast();
  const activeLabId = useActiveLabId();
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [dueDate, setDueDate] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);

  const { data: roster } = useQuery<StaffEmpForAssign[]>({
    queryKey: ["/api/labs", activeLabId, "staff/employees", "for-quiz-assign"],
    queryFn: async () => {
      if (!activeLabId) return [];
      const r = await fetch(`${API_BASE}/api/labs/${activeLabId}/staff/employees`, { headers: authHeaders() });
      if (!r.ok) return [];
      const data = await r.json();
      const list = Array.isArray(data) ? data : (data.employees || []);
      return list.filter((e: any) => (e.status || "active") === "active");
    },
    enabled: !!activeLabId,
  });

  const { data: existing } = useQuery<{ assignments: QuizAssignmentSummary[] }>({
    queryKey: ["/api/veritacomp/quizzes", quizId, "assignments"],
    queryFn: async () => {
      const r = await fetch(`${API_BASE}/api/veritacomp/quizzes/${quizId}/assignments`, { headers: authHeaders() });
      if (!r.ok) return { assignments: [] };
      return r.json();
    },
  });
  const alreadyAssignedIds = new Set((existing?.assignments || []).map(a => a.staff_employee_id));

  function togglePick(id: number) {
    setPicked(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function selectAllUnassigned() {
    if (!roster) return;
    const next = new Set<number>();
    for (const e of roster) {
      if (!alreadyAssignedIds.has(e.id)) next.add(e.id);
    }
    setPicked(next);
  }
  function clearAll() { setPicked(new Set()); }

  async function submit() {
    if (picked.size === 0) {
      toast({ title: "Pick at least one employee", variant: "destructive" });
      return;
    }
    setSubmitting(true);
    try {
      const r = await fetch(`${API_BASE}/api/veritacomp/quizzes/${quizId}/assignments`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          staff_employee_ids: Array.from(picked),
          due_date: dueDate || null,
        }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || "Assign failed");
      toast({
        title: `Assigned to ${data.created?.length || 0} employee${data.created?.length === 1 ? "" : "s"}`,
        description: data.skipped?.length
          ? `${data.skipped.length} were already assigned and were skipped.`
          : undefined,
      });
      onAssigned();
      onClose();
    } catch (e: any) {
      toast({ title: "Assign failed", description: e.message, variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto" data-testid="assign-quiz-dialog">
        <DialogHeader>
          <DialogTitle>Assign quiz to employees</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <p className="text-xs text-muted-foreground">
            Each picked employee will see this quiz under My sign-offs, "Take a Quiz", when they sign in with their staff login. Employees already
            assigned to this quiz are shown but cannot be assigned again here. To give someone another attempt after a failed one, open Results
            on the quiz card and use Assign a retake.
          </p>

          <div className="flex items-center justify-between gap-2">
            <div className="flex gap-2">
              <Button size="sm" variant="outline" className="text-xs h-7" onClick={selectAllUnassigned}>
                Select all unassigned
              </Button>
              <Button size="sm" variant="outline" className="text-xs h-7" onClick={clearAll}>
                Clear
              </Button>
            </div>
            <div className="text-[11px] text-muted-foreground">
              {picked.size} selected
            </div>
          </div>

          {!roster ? (
            <div className="text-xs text-muted-foreground">Loading roster...</div>
          ) : roster.length === 0 ? (
            <div className="text-xs text-muted-foreground">
              No active employees on this lab's VeritaStaff roster.
            </div>
          ) : (
            <div className="space-y-1 max-h-72 overflow-y-auto border border-border rounded-md p-2" data-testid="assign-quiz-roster">
              {roster.map((e) => {
                const already = alreadyAssignedIds.has(e.id);
                const checked = picked.has(e.id);
                return (
                  <label
                    key={e.id}
                    className={`flex items-center gap-2 text-xs cursor-pointer rounded px-1.5 py-1 ${
                      already ? "opacity-50 cursor-not-allowed" : "hover:bg-muted/40"
                    }`}
                  >
                    <Checkbox
                      checked={checked}
                      disabled={already}
                      onCheckedChange={() => !already && togglePick(e.id)}
                      data-testid={`assign-quiz-pick-${e.id}`}
                    />
                    <span className="flex-1 truncate">
                      {e.first_name} {e.last_name}
                      {e.title ? <span className="text-muted-foreground"> · {e.title}</span> : null}
                    </span>
                    {already && (
                      <span className="text-[10px] text-muted-foreground italic">already assigned</span>
                    )}
                  </label>
                );
              })}
            </div>
          )}

          <div className="space-y-1">
            <Label htmlFor="assign-due-date" className="text-xs">Due date (optional)</Label>
            <Input
              id="assign-due-date"
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="w-48"
              data-testid="assign-quiz-due-date"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
            <Button
              size="sm"
              onClick={submit}
              disabled={submitting || picked.size === 0}
              data-testid="assign-quiz-submit"
            >
              {submitting ? "Assigning..." : `Assign to ${picked.size}`}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── New Quiz Dialog ────────────────────────────────────────────────────

// One choice under Method Groups Covered, on New Quiz and Edit Quiz. The line under it comes from the Method groups tab, so a
// group's new analyzer shows here without anyone touching the quiz (REQ-131).
function QuizGroupOption({ group, checked, onToggle }: { group: MethodGroup; checked: boolean; onToggle: () => void }) {
  const note = rowGroupNote(group);
  return (
    <label className="flex items-start gap-2 text-xs cursor-pointer hover:bg-muted/40 rounded px-1.5 py-1" data-testid="quiz-group-option">
      <Checkbox className="mt-px" checked={checked} onCheckedChange={onToggle} />
      <span className="min-w-0">
        <span className="block truncate">{group.name}</span>
        {note && <span className="block text-[11px] text-muted-foreground" data-testid="quiz-group-note">{note}</span>}
      </span>
    </label>
  );
}

// The words on one "Tests knowledge of" choice. A select option can't hold a second line, so the group's other analyzers go in brackets.
function questionGroupOption(group: MethodGroup): string {
  const others = rowGroupOthers(group);
  return `Tests knowledge of: ${group.name}${others.length ? ` (with ${others.join(", ")})` : ""}`;
}

// A new question's id is one no question on the quiz has (shared/quizQuestionIds.ts): "q<count + 1>" repeated an id on a quiz
// whose ids have gaps, and every answer finds its question by id (Redington 2026-11-19).
function emptyQuestion(existing: readonly QuizQuestion[]): QuizQuestion {
  return {
    id: nextQuestionId(existing),
    question: "",
    type: "multiple_choice",
    options: ["A. ", "B. ", "C. ", "D. "],
    correct_answer: "A",
    explanation: "",
  };
}

// What the builder says before a save when a question isn't ready. Multiple choice keeps its own words; the other kinds take the
// server's rule (shared/quizQuestionTypes.ts quizQuestionProblem), so the screen and the routes refuse the same things.
function builderQuestionProblem(q: QuizQuestion, n: number, of = ""): string | null {
  if (!q.question.trim()) return `Question ${n}${of} is empty`;
  const t = q.type;
  if (t !== "true_false" && t !== "select_all" && t !== "numeric") {
    if (q.options.length < 2) return `Question ${n}${of} needs at least 2 options`;
    if (!q.correct_answer.trim()) return `Question ${n}${of} is missing a correct answer`;
    return null;
  }
  return quizQuestionProblem(q, n);
}

// The quiz's passing score (Michael 2026-11-28, option 1; shared/quizPassScore.ts): the laboratory types it, and the product
// suggests no number. New Quiz starts empty; Edit Quiz starts on the quiz's own (100 for a quiz made before).
function QuizPassScoreField({ value, onChange, testId }: { value: string; onChange: (v: string) => void; testId: string }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={testId} className="text-xs">{PASS_SCORE_LABEL}</Label>
      <Input
        id={testId}
        type="number"
        inputMode="numeric"
        min={1}
        max={100}
        step={1}
        className="w-28"
        value={value}
        onChange={e => onChange(e.target.value)}
        data-testid={testId}
      />
      <p className="text-[11px] text-muted-foreground">{PASS_SCORE_HELP}</p>
    </div>
  );
}

function NewQuizDialog({
  program,
  onClose,
  onCreated,
}: {
  program: Program;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { toast } = useToast();
  const groups = program.methodGroups || [];
  const [title, setTitle] = useState("");
  const [selectedGroupIds, setSelectedGroupIds] = useState<number[]>(groups.map(g => g.id));
  const [source, setSource] = useState<"author" | "upload">("author");
  const [questions, setQuestions] = useState<QuizQuestion[]>([emptyQuestion([])]);
  const [uploadedFileName, setUploadedFileName] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);
  // 2026-06-09 PR1: per-quiz randomization toggle. Server shuffles the
  // questions array on every tech-take fetch when this is true.
  const [randomizeQuestions, setRandomizeQuestions] = useState(false);
  // B34: shuffle the choices of multiple choice and select-all questions on each attempt (shared/quizQuestionTypes.ts). Off.
  const [randomizeOptions, setRandomizeOptions] = useState(false);
  const [autoRetake, setAutoRetake] = useState(false);
  // Empty until the person types it: no passing score is filled in (shared/quizPassScore.ts).
  const [passScore, setPassScore] = useState("");
  // 2026-06-09 PR1: question_format. 'html' renders prompts via DOMPurify
  // so reaction tables / formatted clinical scenarios render inline.
  // Auto-inferred from meta block when uploading JSON; user can toggle
  // manually otherwise.
  const [questionFormat, setQuestionFormat] = useState<"plain" | "html">("plain");

  function toggleGroup(id: number) {
    setSelectedGroupIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  }

  function addQuestion() {
    setQuestions(prev => [...prev, emptyQuestion(prev)]);
  }

  function removeQuestion(idx: number) {
    setQuestions(prev => prev.filter((_, i) => i !== idx));
  }

  function updateQuestion(idx: number, patch: Partial<QuizQuestion>) {
    setQuestions(prev => prev.map((q, i) => i === idx ? { ...q, ...patch } : q));
  }

  function updateOption(qIdx: number, oIdx: number, value: string) {
    setQuestions(prev => prev.map((q, i) => {
      if (i !== qIdx) return q;
      const opts = [...q.options];
      opts[oIdx] = value;
      return { ...q, options: opts };
    }));
  }

  async function handleUpload(file: File) {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const raw = Array.isArray(parsed) ? parsed : (parsed.questions || []);
      if (!Array.isArray(raw) || raw.length === 0) {
        toast({ title: "No questions found", description: "Expected an array of questions, or {questions:[...]}", variant: "destructive" });
        return;
      }
      // A file's ids can repeat or be missing; withUniqueQuestionIds gives each of those a free id.
      const normalized: QuizQuestion[] = withUniqueQuestionIds(raw.map((q: any) => ({
        id: typeof q.id === "string" ? q.id : "",
        question: String(q.question || ""),
        type: q.type || "multiple_choice",
        options: Array.isArray(q.options) ? q.options.map((o: any) => String(o)) : [],
        // A numeric key is a number, a select-all key the correct letters ("A,C"); shared/quizQuestionTypes.ts.
        correct_answer: q.type === "numeric" ? String(q.correct_answer ?? "") : String(q.correct_answer || "A"),
        explanation: q.explanation ? String(q.explanation) : "",
        image: typeof q.image === "string" ? q.image : null,
        ...(q.type === "numeric" ? { units: q.units == null ? "" : String(q.units), tolerance: q.tolerance ?? "", tolerance_type: q.tolerance_type === "percent" ? "percent" : "absolute" } : {}),
      }))).questions;
      // Inherit title from meta block if present and the title field is empty.
      if (!title && parsed.meta && typeof parsed.meta.title === "string") {
        setTitle(parsed.meta.title);
      }
      // 2026-06-09 PR1: auto-detect question_format from meta block. The
      // ABO/Rh conversion script emits meta.question_format = "html" so the
      // forward/reverse reaction tables render as proper <table> elements.
      if (parsed.meta && parsed.meta.question_format === "html") {
        setQuestionFormat("html");
      }
      setQuestions(normalized);
      setUploadedFileName(file.name);
      toast({ title: `Loaded ${normalized.length} questions`, description: file.name });
    } catch (e: any) {
      toast({ title: "Invalid JSON", description: e.message, variant: "destructive" });
    }
  }

  function validate(): string | null {
    if (!title.trim()) return "Title is required";
    // Waived and non-technical competencies have no method groups; a quiz there covers the whole competency.
    if (groups.length > 0 && selectedGroupIds.length === 0) return "Select at least one method group";
    if (questions.length === 0) return "Add at least one question";
    for (let i = 0; i < questions.length; i++) {
      const problem = builderQuestionProblem(questions[i], i + 1);
      if (problem) return problem;
    }
    const pass = cleanPassScore(passScore);
    if (!pass.ok) return pass.error;
    return quizImageProblem(questions);
  }

  async function submit() {
    const err = validate();
    if (err) {
      toast({ title: "Cannot save quiz", description: err, variant: "destructive" });
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(`${API_BASE}/api/veritacomp/programs/${program.id}/quizzes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          title: title.trim(),
          methodGroupIds: selectedGroupIds,
          methodGroupName: selectedGroupIds.length === 1
            ? (groups.find(g => g.id === selectedGroupIds[0])?.name || null)
            : null,
          methodGroupId: selectedGroupIds.length === 1 ? selectedGroupIds[0] : null,
          questions,
          // 2026-06-09 PR1: server persists both flags. randomizeQuestions
          // makes the tech-take fetch shuffle the questions array per
          // request; questionFormat='html' tells the player to render
          // question.question through DOMPurify with table support.
          randomizeQuestions,
          randomizeOptions,
          questionFormat,
          autoRetake,
          passScore: Number(passScore),
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Save failed");
      }
      toast({ title: "Quiz created" });
      onCreated();
    } catch (e: any) {
      toast({ title: "Cannot save quiz", description: e.message, variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New Quiz</DialogTitle>
        </DialogHeader>
        <div className="space-y-5">
          {/* Title */}
          <div className="space-y-1.5">
            <Label htmlFor="quiz-title" className="text-xs">Quiz Title</Label>
            <Input
              id="quiz-title"
              placeholder="e.g., 2026 Chemistry Knowledge Check"
              value={title}
              onChange={e => setTitle(e.target.value)}
            />
          </div>

          <QuizPassScoreField value={passScore} onChange={setPassScore} testId="quiz-new-pass-score" />

          {/* Method Groups */}
          <div className="space-y-1.5">
            <Label className="text-xs">Method Groups Covered ({selectedGroupIds.length} of {groups.length})</Label>
            <p className="text-[11px] text-muted-foreground">
              When an assessment is filled out, the Element 6 picker matches against the groups checked here.
            </p>
            {groups.length === 0 ? (
              <div className="text-xs text-muted-foreground italic">
                This competency has no method groups, so the quiz covers the whole competency.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto border border-border rounded-md p-2">
                {groups.map(g => (
                  <QuizGroupOption key={g.id} group={g} checked={selectedGroupIds.includes(g.id)} onToggle={() => toggleGroup(g.id)} />
                ))}
              </div>
            )}
          </div>

          {/* Source picker */}
          <div className="space-y-2">
            <Label className="text-xs">Question Source</Label>
            <RadioGroup value={source} onValueChange={(v) => setSource(v as "author" | "upload")} className="flex gap-4">
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <RadioGroupItem value="author" /> Hand-author questions
              </label>
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <RadioGroupItem value="upload" /> Upload JSON
              </label>
            </RadioGroup>
          </div>

          {source === "upload" && (
            <div className="space-y-2 border border-dashed border-border rounded-md p-3">
              <div className="flex items-center gap-2">
                <Upload className="h-4 w-4 text-muted-foreground" />
                <Label htmlFor="quiz-upload" className="text-xs cursor-pointer underline">
                  Choose JSON file
                </Label>
                <input
                  id="quiz-upload"
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleUpload(f);
                  }}
                />
                {uploadedFileName && (
                  <span className="text-[11px] text-muted-foreground">Loaded: {uploadedFileName}</span>
                )}
              </div>
              <p className="text-[10px] text-muted-foreground">
                Shape: an array of {`{id, question, type, options[], correct_answer, explanation}`}, or {`{meta:{...}, questions:[...]}`}.
              </p>
              {questions.length > 0 && uploadedFileName && (
                <div className="text-[11px] text-muted-foreground">
                  Preview: {questions.length} question{questions.length === 1 ? "" : "s"} loaded. Switch to "Hand-author" to edit.
                </div>
              )}
            </div>
          )}

          {source === "author" && (
            <div className="space-y-3">
              {questions.map((q, qIdx) => (
                <Card key={qIdx}>
                  <CardContent className="py-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-[11px] font-semibold text-muted-foreground">Question {qIdx + 1}</div>
                      {questions.length > 1 && (
                        <Button variant="ghost" size="sm" className="h-6 px-1.5 text-destructive" onClick={() => removeQuestion(qIdx)}>
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                    <Textarea
                      placeholder="Question text"
                      value={q.question}
                      onChange={e => updateQuestion(qIdx, { question: e.target.value })}
                      className="text-xs min-h-[60px]"
                    />
                    <QuizImagePicker
                      value={q.image}
                      onChange={img => updateQuestion(qIdx, { image: img })}
                      onError={m => toast({ title: "Picture not added", description: m, variant: "destructive" })}
                      testId={`quiz-image-picker-${qIdx}`}
                    />
                    <select
                      aria-label="Method group this question tests"
                      value={q.method_group_id ?? ""}
                      onChange={e => {
                        const id = e.target.value ? Number(e.target.value) : null;
                        const name = id ? (groups.find(g => g.id === id)?.name || null) : null;
                        updateQuestion(qIdx, { method_group_id: id, method_group_name: name });
                      }}
                      className="text-xs h-7 w-full rounded-md border border-input bg-background px-2"
                    >
                      <option value="">Tests knowledge of: (not specified)</option>
                      {groups.map(g => (
                        <option key={g.id} value={g.id}>{questionGroupOption(g)}</option>
                      ))}
                    </select>
                    {/* The answer type and its answer (B34, client/src/components/QuizQuestionKinds.tsx): multiple choice, true
                        or false, select all that apply, or a number with units and a tolerance. */}
                    <QuizQuestionAnswerEditor
                      q={q}
                      qIdx={qIdx}
                      radioName={`correct-${qIdx}`}
                      onChange={patch => updateQuestion(qIdx, patch as Partial<QuizQuestion>)}
                      onOptionChange={(oIdx, value) => updateOption(qIdx, oIdx, value)}
                      testIdPrefix="quiz-new"
                    />
                    <Textarea
                      placeholder="Explanation (shown after the question is answered)"
                      value={q.explanation}
                      onChange={e => updateQuestion(qIdx, { explanation: e.target.value })}
                      className="text-xs min-h-[40px]"
                    />
                  </CardContent>
                </Card>
              ))}
              <Button variant="outline" size="sm" onClick={addQuestion}>
                <Plus className="h-3.5 w-3.5 mr-1" /> Add Question
              </Button>
            </div>
          )}

          {/* 2026-06-09 PR1: per-quiz toggles for randomization + HTML question
              prompts. Both default off so existing quizzes keep their stored
              order + plain-text rendering. */}
          <div className="space-y-2 pt-2 border-t border-border">
            <Label className="text-xs">Quiz Options</Label>
            <label className="flex items-start gap-2 text-xs cursor-pointer">
              <Checkbox
                checked={randomizeQuestions}
                onCheckedChange={(v) => setRandomizeQuestions(v === true)}
              />
              <span>
                <span className="font-medium">Randomize question order</span>
                <span className="block text-[10px] text-muted-foreground">Every tech sees the same questions in a different sequence per attempt.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-xs cursor-pointer">
              <Checkbox
                checked={randomizeOptions}
                onCheckedChange={(v) => setRandomizeOptions(v === true)}
                data-testid="quiz-new-shuffle-choices"
              />
              <span>
                <span className="font-medium">{SHUFFLE_CHOICES_LABEL}</span>
                <span className="block text-[10px] text-muted-foreground">{SHUFFLE_CHOICES_HELP}</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-xs cursor-pointer">
              <Checkbox
                checked={questionFormat === "html"}
                onCheckedChange={(v) => setQuestionFormat(v === true ? "html" : "plain")}
              />
              <span>
                <span className="font-medium">Question prompts contain HTML</span>
                <span className="block text-[10px] text-muted-foreground">Enable for prompts that include tables (e.g., forward/reverse reaction grids). HTML is sanitized on render; only safe tags and attributes survive.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-xs cursor-pointer">
              <Checkbox
                checked={autoRetake}
                onCheckedChange={(v) => setAutoRetake(v === true)}
                data-testid="quiz-new-auto-retake"
              />
              <span>
                <span className="font-medium">{AUTO_RETAKE_LABEL}</span>
                <span className="block text-[10px] text-muted-foreground">{AUTO_RETAKE_HELP}</span>
              </span>
            </label>
          </div>

          {/* Actions */}
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
            <Button size="sm" onClick={submit} disabled={submitting}>
              {submitting ? "Saving..." : "Save Quiz"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Quiz Preview Dialog ─────────────────────────────────────────────────
//
// Dual-view modal: "Clean Copy" (no answers, blank name/date fields, for the
// employee to take on paper or screen) and "Answer Key" (correct option
// highlighted + explanation per question, for the leader to grade against).
// Both views are print-friendly so the user can browser-print to PDF.

interface FullQuiz {
  id: number;
  title: string | null;
  method_group_name: string | null;
  questions: QuizQuestion[];
}

function QuizPreviewDialog({
  program,
  quizId,
  readOnly,
  onClose,
}: {
  program: Program;
  quizId: number;
  readOnly: boolean;
  onClose: () => void;
}) {
  const [view, setView] = useState<"clean" | "key">("clean");
  const [editOpen, setEditOpen] = useState(false);

  const { data: quiz, isLoading, error } = useQuery<FullQuiz & { user_id: number; method_group_id?: number | null; method_group_ids?: string | null }>({
    queryKey: ["/api/veritacomp/quizzes", quizId, "withAnswers"],
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/veritacomp/quizzes/${quizId}?withAnswers=1`, { headers: authHeaders() });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Failed to load quiz");
      }
      return res.json();
    },
  });

  const canEdit = !!quiz && quiz.user_id !== 0 && !readOnly;

  // Render the quiz into a clean popup window for printing / save-as-PDF.
  // Avoids the Radix Dialog portal + app chrome print-CSS issues.
  function printIt() {
    if (!quiz) return;
    const w = window.open("", "_blank", "width=900,height=1100");
    if (!w) return;
    const esc = (s: string) => String(s ?? "").replace(/[&<>"']/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    } as Record<string,string>)[c] || c);
    const title = quiz.title || quiz.method_group_name || `Quiz ${quizId}`;
    const header = view === "clean" ? "Employee Copy" : "ANSWER KEY (instructor use only)";
    const blanks = view === "clean"
      ? `<div class="blanks">
           <div>Employee Name: ____________________________</div>
           <div>Date: ______________</div>
           <div>Title: ____________________________</div>
           <div>Score: _____ / ${quiz.questions.length}</div>
         </div>`
      : "";
    // 2026-06-09 PR1: HTML-format quizzes get their prompts sanitized via
    // DOMPurify and injected as raw HTML (so reaction tables render). Plain
    // quizzes still HTML-escape the prompt as before.
    const qFmt = (quiz as any).question_format === "html" ? "html" : "plain";
    const renderPrompt = (text: string) => qFmt === "html"
      ? DOMPurify.sanitize(text || "", QUIZ_PROMPT_SANITIZER_CONFIG)
      : esc(text);
    const items = quiz.questions.map((q, qIdx) => {
      // B34 (shared/quizQuestionTypes.ts): a select-all question says so and prints boxes (every keyed one ticked on the key);
      // a numeric one prints an answer line with its units, and on the key the number with its tolerance.
      const kind = questionKind(q);
      const options = q.options.map((opt, oIdx) => {
        const letter = String.fromCharCode(65 + oIdx);
        const isCorrect = view === "key" && (kind === "select_all" ? optionIsKey(q, oIdx) : q.correct_answer === letter);
        const display = opt.startsWith(`${letter}.`) ? opt : `${letter}. ${opt}`;
        const mark = isCorrect ? "&#x2713;" : kind === "select_all" ? "&#9744;" : "&#9675;";
        return `<li class="${isCorrect ? "correct" : ""}"><span class="mark">${mark}</span>${esc(display)}</li>`;
      }).join("");
      const kindLine = kind === "select_all"
        ? `<div class="kind">${esc(SELECT_ALL_PROMPT)}</div>`
        : kind === "numeric"
          ? (view === "key"
            ? `<div class="numeric correct">Answer: ${esc(numericKeyText(q))}</div>`
            : `<div class="numeric">Answer: ______________ ${esc(String(q.units ?? ""))}</div>`)
          : "";
      const explanation = view === "key" && q.explanation
        ? `<div class="exp"><b>Explanation:</b> ${esc(q.explanation)}</div>` : "";
      const tag = q.method_group_name
        ? `<span class="tag">(${esc(q.method_group_name)}) </span>` : "";
      return `<li class="q">
                <div class="qtext">${tag}${renderPrompt(q.question)}</div>
                ${isQuizImage(q.image) ? `<div class="qimg"><img src="${q.image}" alt=""></div>` : ""}
                ${kindLine}
                ${options ? `<ul class="opts">${options}</ul>` : ""}
                ${explanation}
              </li>`;
    }).join("");
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
      <style>
        body { font: 12pt/1.5 -apple-system, Segoe UI, Roboto, sans-serif; color: #111; max-width: 7.5in; margin: 0.5in auto; padding: 0 0.25in; }
        h1 { font-size: 16pt; margin: 0 0 0.1in 0; }
        .sub { font-size: 10pt; color: #555; margin-bottom: 0.2in; }
        .blanks { display: grid; grid-template-columns: 1fr 1fr; gap: 0.04in 0.4in; font-size: 11pt; padding: 0.1in 0; border-top: 1px solid #ccc; border-bottom: 1px solid #ccc; margin-bottom: 0.2in; }
        ol.qs { padding-left: 1.2em; }
        li.q { margin-bottom: 0.18in; page-break-inside: avoid; }
        .qtext { font-weight: 600; margin-bottom: 0.05in; }
        .qtext .tag { font-weight: 400; color: #555; }
        ul.opts { list-style: none; padding-left: 1.2em; margin: 0.04in 0; }
        ul.opts li { margin: 0.02in 0; }
        ul.opts li.correct { font-weight: 700; color: #15803d; }
        .mark { display: inline-block; width: 1em; }
        .kind { font-size: 10.5pt; font-style: italic; color: #444; margin: 0.02in 0 0 1.2em; }
        .numeric { margin: 0.06in 0 0.02in 1.2em; }
        .numeric.correct { font-weight: 700; color: #15803d; }
        .exp { margin: 0.05in 0 0 1.2em; font-size: 10.5pt; color: #444; font-style: italic; }
        .qimg img { display: block; max-height: 3.2in; max-width: 100%; border: 1px solid #ccc; margin: 0.04in 0 0.06in; }
        /* 2026-06-09 PR1: tables inside HTML question prompts (e.g. ABO/Rh
           forward/reverse reaction grids) print as compact bordered tables. */
        .qtext table { border-collapse: collapse; margin: 0.05in 0; font-weight: normal; font-size: 10.5pt; }
        .qtext table th, .qtext table td { border: 1px solid #999; padding: 2px 8px; text-align: center; }
        .qtext table th { background: #f0f0f0; font-weight: 600; }
        .footer { margin-top: 0.4in; padding-top: 0.1in; border-top: 1px solid #ccc; font-size: 9pt; color: #666; }
        @media print { body { margin: 0.4in; } }
      </style></head><body>
      <h1>${esc(title)}</h1>
      <div class="sub">${header}</div>
      ${blanks}
      <ol class="qs">${items}</ol>
      <div class="footer">VeritaAssure&reg; | VeritaComp&trade; | Confidential, For Internal Lab Use Only</div>
      <script>window.onload = function(){ window.print(); };<\/script>
      </body></html>`;
    w.document.open();
    w.document.write(html);
    w.document.close();
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{quiz?.title || quiz?.method_group_name || `Quiz #${quizId}`}</DialogTitle>
        </DialogHeader>

        <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
          <div className="flex gap-1">
            <Button size="sm" variant={view === "clean" ? "default" : "outline"} onClick={() => setView("clean")}>
              Clean Copy
            </Button>
            <Button size="sm" variant={view === "key" ? "default" : "outline"} onClick={() => setView("key")}>
              Answer Key
            </Button>
          </div>
          <div className="flex gap-2">
            {canEdit && (
              <Button size="sm" onClick={() => setEditOpen(true)} disabled={!quiz}>
                Edit Quiz
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={printIt} disabled={!quiz}>
              Print / Save as PDF
            </Button>
            <Button size="sm" variant="outline" onClick={onClose}>Close</Button>
          </div>
        </div>

        <div className="space-y-4">
          {isLoading ? (
            <div className="h-32 rounded-lg bg-muted/40 animate-pulse" />
          ) : error ? (
            <div className="text-sm text-destructive">{(error as Error).message}</div>
          ) : quiz ? (
            <>
              <div className="text-xs text-muted-foreground">
                {view === "clean"
                  ? "What an employee will be handed. Print and have them complete on paper, then switch to Answer Key to grade."
                  : "Instructor view. The correct option is highlighted; explanation is shown for every question."}
              </div>

              {view === "clean" && (
                <div className="text-xs grid grid-cols-2 gap-x-6 gap-y-1 border border-border rounded-md p-2 bg-muted/30">
                  <div>Employee Name: ____________________________</div>
                  <div>Date: ______________</div>
                  <div>Title: ____________________________</div>
                  <div>Score: _____ / {quiz.questions.length}</div>
                </div>
              )}

              <ol className="space-y-4 list-decimal list-inside">
                {quiz.questions.map((q) => (
                  <li key={q.id} className="text-sm leading-relaxed">
                    <span className="font-medium">
                      {q.method_group_name && (
                        <span className="font-normal text-muted-foreground">({q.method_group_name}) </span>
                      )}
                      {/* 2026-06-09 PR1: render question_format='html' prompts
                          through DOMPurify so docx-derived quizzes (e.g.
                          ABO/Rh) display reaction tables inline. */}
                      {renderQuizPrompt(q.question, (quiz as any).question_format)}
                    </span>
                    <QuizQuestionImage src={q.image} className="block my-2 ml-6 max-h-64 max-w-full rounded border border-border bg-white object-contain" />
                    {questionKind(q) === "select_all" && (
                      <div className="ml-6 text-[11px] italic text-muted-foreground" data-testid="quiz-preview-select-all">{SELECT_ALL_PROMPT}</div>
                    )}
                    {questionKind(q) === "numeric" && (
                      <div className={`ml-6 mt-1 text-xs ${view === "key" ? "font-semibold text-green-700 dark:text-green-400" : ""}`} data-testid="quiz-preview-numeric">
                        {view === "key" ? `Answer: ${numericKeyText(q)}` : `Answer: ______________ ${q.units ?? ""}`}
                      </div>
                    )}
                    <ul className="mt-1 ml-6 space-y-0.5 list-none">
                      {q.options.map((opt, oIdx) => {
                        const letter = String.fromCharCode(65 + oIdx);
                        const isCorrect = view === "key" && (questionKind(q) === "select_all" ? optionIsKey(q, oIdx) : q.correct_answer === letter);
                        const display = opt.startsWith(`${letter}.`) ? opt : `${letter}. ${opt}`;
                        return (
                          <li
                            key={oIdx}
                            className={`text-xs ${isCorrect ? "font-semibold text-green-700 dark:text-green-400" : ""}`}
                          >
                            <span className="inline-block w-4">{isCorrect ? "✓" : questionKind(q) === "select_all" ? "☐" : "○"}</span>
                            {display}
                          </li>
                        );
                      })}
                    </ul>
                    {view === "key" && q.explanation && (
                      <div className="mt-1 ml-6 text-[11px] text-muted-foreground italic">
                        <span className="font-semibold not-italic">Explanation:</span> {q.explanation}
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            </>
          ) : null}
        </div>
      </DialogContent>

      {editOpen && quiz && (
        <EditQuizDialog
          program={program}
          quiz={quiz}
          onClose={() => setEditOpen(false)}
        />
      )}
    </Dialog>
  );
}

// ── Edit Quiz Dialog ────────────────────────────────────────────────────
//
// Edit-in-place for lab-owned quizzes. Reuses the row-editor pattern from
// NewQuizDialog (title, method-group checkboxes, hand-author question
// rows) but PUTs to /api/veritacomp/quizzes/:id and prefills from the
// existing quiz. System-default quizzes never reach this dialog (Edit
// Quiz button is hidden when quiz.user_id === 0).

function EditQuizDialog({
  program,
  quiz,
  onClose,
}: {
  program: Program;
  quiz: FullQuiz & { user_id: number; method_group_id?: number | null; method_group_ids?: string | null };
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const groups = program.methodGroups || [];

  // Resolve initial method-group selection from quiz.method_group_ids array,
  // falling back to legacy method_group_id if present.
  const initialGroupIds: number[] = (() => {
    if (quiz.method_group_ids) {
      try {
        const ids = JSON.parse(quiz.method_group_ids);
        if (Array.isArray(ids) && ids.length) return ids.map(Number).filter(Number.isFinite);
      } catch {}
    }
    if (quiz.method_group_id) return [quiz.method_group_id];
    return groups.map(g => g.id);
  })();

  const [title, setTitle] = useState<string>(quiz.title || quiz.method_group_name || "");
  const [selectedGroupIds, setSelectedGroupIds] = useState<number[]>(initialGroupIds);
  // Each question keeps its stored id, which the answers of attempts on file point to; a repeated or missing one gets a
  // free id (shared/quizQuestionIds.ts), the rule the server applies on save.
  const [loadedQuestions] = useState<QuizQuestion[]>(() => withUniqueQuestionIds(
    quiz.questions.map((q) => ({
      id: q.id || "",
      question: q.question,
      type: q.type || "multiple_choice",
      options: Array.isArray(q.options) ? q.options.map(String) : [],
      correct_answer: q.type === "numeric" ? String(q.correct_answer ?? "") : (q.correct_answer || "A"),
      explanation: q.explanation || "",
      method_group_id: q.method_group_id ?? null,
      method_group_name: q.method_group_name ?? null,
      image: q.image ?? null,
      // A numeric question's units and tolerance (B34, shared/quizQuestionTypes.ts).
      ...(q.type === "numeric" ? { units: q.units ?? "", tolerance: q.tolerance ?? "", tolerance_type: q.tolerance_type === "percent" ? "percent" : "absolute" } : {}),
    }))
  ).questions);
  const [questions, setQuestions] = useState<QuizQuestion[]>(loadedQuestions);
  // Per-question "include" flag, used only by the Save-as-New-Quiz path.
  // Untouched by Save Changes (which always persists every question on the
  // source quiz). Initial state: questions tagged to a NOT-selected method
  // group default to excluded; everything else included. This way the
  // Include column reflects current method-group scope on first render.
  const [included, setIncluded] = useState<Record<string, boolean>>(() => {
    const inc: Record<string, boolean> = {};
    loadedQuestions.forEach((q) => {
      const qid = q.id;
      if (q.method_group_id == null) {
        inc[qid] = true;
      } else {
        inc[qid] = initialGroupIds.includes(q.method_group_id);
      }
    });
    return inc;
  });
  const [variantTitle, setVariantTitle] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);
  // Automatic retakes (shared/quizAutoRetake.ts): edited here, carried to a new quiz saved from this one.
  const [autoRetake, setAutoRetake] = useState<boolean>(Number((quiz as any).auto_retake) === 1);
  // Shuffle answer choices (B34, shared/quizQuestionTypes.ts): edited here, carried to a new quiz saved from this one.
  const [randomizeOptions, setRandomizeOptions] = useState<boolean>(Number((quiz as any).randomize_options) === 1);
  // The quiz's own passing score (100 for a quiz made before passing scores could be set); carried to a new quiz saved from this one.
  const [passScore, setPassScore] = useState<string>(String(passScoreOf(quiz as any)));

  function toggleGroup(id: number) {
    setSelectedGroupIds(prev => {
      const wasSelected = prev.includes(id);
      const next = wasSelected ? prev.filter(x => x !== id) : [...prev, id];
      // Cascade to per-question Include: questions tagged to this method
      // group follow the group's checked state. Untagged questions and
      // questions tagged to other groups are unaffected. The user can
      // still toggle individual question Include boxes for fine-tuning.
      setIncluded(prevInc => {
        const updated = { ...prevInc };
        for (const q of questions) {
          if (q.method_group_id === id) {
            updated[q.id] = !wasSelected;
          }
        }
        return updated;
      });
      return next;
    });
  }
  function addQuestion() {
    setQuestions(prev => [...prev, emptyQuestion(prev)]);
  }
  // The others keep their ids: attempts on file find their questions by id, so renumbering pointed them at other questions.
  function removeQuestion(idx: number) {
    setQuestions(prev => prev.filter((_, i) => i !== idx));
  }
  function updateQuestion(idx: number, patch: Partial<QuizQuestion>) {
    setQuestions(prev => prev.map((q, i) => i === idx ? { ...q, ...patch } : q));
  }
  function updateOption(qIdx: number, oIdx: number, value: string) {
    setQuestions(prev => prev.map((q, i) => {
      if (i !== qIdx) return q;
      const opts = [...q.options];
      opts[oIdx] = value;
      return { ...q, options: opts };
    }));
  }

  function validate(): string | null {
    if (!title.trim()) return "Title is required";
    // Waived and non-technical competencies have no method groups; a quiz there covers the whole competency.
    if (groups.length > 0 && selectedGroupIds.length === 0) return "Select at least one method group";
    if (questions.length === 0) return "Add at least one question";
    for (let i = 0; i < questions.length; i++) {
      const problem = builderQuestionProblem(questions[i], i + 1);
      if (problem) return problem;
    }
    const pass = cleanPassScore(passScore);
    if (!pass.ok) return pass.error;
    return quizImageProblem(questions);
  }

  async function save() {
    const err = validate();
    if (err) {
      toast({ title: "Cannot save", description: err, variant: "destructive" });
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(`${API_BASE}/api/veritacomp/quizzes/${quiz.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          title: title.trim(),
          methodGroupIds: selectedGroupIds,
          methodGroupName: selectedGroupIds.length === 1
            ? (groups.find(g => g.id === selectedGroupIds[0])?.name || null)
            : null,
          methodGroupId: selectedGroupIds.length === 1 ? selectedGroupIds[0] : null,
          questions,
          randomizeQuestions: !!(quiz as any).randomize_questions,
          randomizeOptions,
          questionFormat: (quiz as any).question_format === "html" ? "html" : "plain",
          autoRetake,
          passScore: Number(passScore),
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Save failed");
      }
      // Refresh both the list and the withAnswers preview cache so the
      // dialog underneath reflects the edits immediately.
      qc.invalidateQueries({ queryKey: ["/api/veritacomp/programs", program.id, "quizzes"] });
      qc.invalidateQueries({ queryKey: ["/api/veritacomp/quizzes", quiz.id, "withAnswers"] });
      toast({ title: "Quiz saved" });
      onClose();
    } catch (e: any) {
      toast({ title: "Cannot save", description: e.message, variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  }

  // Save the current edit state as a NEW quiz, filtered to only the
  // questions whose "Include" checkbox is checked. The source quiz is
  // NOT updated by this path. Use case: derive a role-specific variant
  // (e.g. MLA) from a fuller technical-staff quiz without manually
  // duplicating + retyping.
  async function saveAsNew() {
    if (!variantTitle.trim()) {
      toast({ title: "New quiz title required", description: "Type a title for the new quiz first", variant: "destructive" });
      return;
    }
    if (groups.length > 0 && selectedGroupIds.length === 0) {
      toast({ title: "Method groups required", description: "Select at least one method group", variant: "destructive" });
      return;
    }
    const subset = questions.filter(q => included[q.id] !== false);
    if (subset.length === 0) {
      toast({ title: "At least one question required", description: "Check the questions to include in the new quiz", variant: "destructive" });
      return;
    }
    const pass = cleanPassScore(passScore);
    if (!pass.ok) {
      toast({ title: "Cannot save", description: pass.error, variant: "destructive" });
      return;
    }
    // Reuse the same field validation as the source save path.
    for (let i = 0; i < subset.length; i++) {
      const problem = builderQuestionProblem(subset[i], i + 1, " of the new quiz");
      if (problem) {
        toast({ title: "Cannot save", description: problem, variant: "destructive" });
        return;
      }
    }
    setSubmitting(true);
    try {
      // Renumber the subset's question ids so they are sequential in the
      // new quiz (q1, q2, ...). Keeps the scorer happy and matches what
      // the user sees in the rendered preview.
      const renumbered = subset.map((q, i) => ({ ...q, id: `q${i + 1}` }));
      const res = await fetch(`${API_BASE}/api/veritacomp/programs/${program.id}/quizzes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          title: variantTitle.trim(),
          methodGroupIds: selectedGroupIds,
          methodGroupName: selectedGroupIds.length === 1
            ? (groups.find(g => g.id === selectedGroupIds[0])?.name || null)
            : null,
          methodGroupId: selectedGroupIds.length === 1 ? selectedGroupIds[0] : null,
          questions: renumbered,
          randomizeQuestions: !!(quiz as any).randomize_questions,
          randomizeOptions,
          questionFormat: (quiz as any).question_format === "html" ? "html" : "plain",
          autoRetake,
          passScore: Number(passScore),
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Save failed");
      }
      qc.invalidateQueries({ queryKey: ["/api/veritacomp/programs", program.id, "quizzes"] });
      toast({ title: "New quiz created", description: `${renumbered.length} question${renumbered.length === 1 ? "" : "s"} saved as "${variantTitle.trim()}"` });
      onClose();
    } catch (e: any) {
      toast({ title: "Cannot save", description: e.message, variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit Quiz</DialogTitle>
        </DialogHeader>

        <div className="space-y-5">
          <div className="space-y-1.5">
            <Label htmlFor="edit-quiz-title" className="text-xs">Quiz Title</Label>
            <Input
              id="edit-quiz-title"
              value={title}
              onChange={e => setTitle(e.target.value)}
            />
          </div>

          <QuizPassScoreField value={passScore} onChange={setPassScore} testId="quiz-edit-pass-score" />
          <p className="text-[11px] text-muted-foreground -mt-3">A change applies to attempts taken from now on; an attempt on file keeps the passing score it was graded at.</p>

          <div className="space-y-1.5">
            <Label className="text-xs">Method Groups Covered ({selectedGroupIds.length} of {groups.length})</Label>
            {groups.length === 0 ? (
              <div className="text-xs text-muted-foreground italic">
                This competency has no method groups, so the quiz covers the whole competency.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto border border-border rounded-md p-2">
                {groups.map(g => (
                  <QuizGroupOption key={g.id} group={g} checked={selectedGroupIds.includes(g.id)} onToggle={() => toggleGroup(g.id)} />
                ))}
              </div>
            )}
          </div>

          <div className="space-y-3">
            {questions.map((q, qIdx) => {
              const isIncluded = included[q.id] !== false;
              return (
              <Card key={qIdx} className={isIncluded ? "" : "opacity-50"}>
                <CardContent className="py-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <label className="flex items-center gap-1.5 text-[11px] cursor-pointer" title="Include in 'Save as New Quiz'">
                        <Checkbox
                          checked={isIncluded}
                          onCheckedChange={() => setIncluded(prev => ({ ...prev, [q.id]: !isIncluded }))}
                        />
                        <span className="font-semibold text-muted-foreground">Question {qIdx + 1}</span>
                      </label>
                    </div>
                    {questions.length > 1 && (
                      <Button variant="ghost" size="sm" className="h-6 px-1.5 text-destructive" onClick={() => removeQuestion(qIdx)} aria-label={`Remove question ${qIdx + 1}`} data-testid={`quiz-edit-remove-${qIdx}`}>
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                  <Textarea
                    placeholder="Question text"
                    value={q.question}
                    onChange={e => updateQuestion(qIdx, { question: e.target.value })}
                    className="text-xs min-h-[60px]"
                    data-testid={`quiz-edit-question-${qIdx}`}
                  />
                  <QuizImagePicker
                    value={q.image}
                    onChange={img => updateQuestion(qIdx, { image: img })}
                    onError={m => toast({ title: "Picture not added", description: m, variant: "destructive" })}
                    testId={`quiz-image-picker-${qIdx}`}
                  />
                  <select
                    aria-label="Method group this question tests"
                    value={q.method_group_id ?? ""}
                    onChange={e => {
                      const id = e.target.value ? Number(e.target.value) : null;
                      const name = id ? (groups.find(g => g.id === id)?.name || null) : null;
                      updateQuestion(qIdx, { method_group_id: id, method_group_name: name });
                    }}
                    className="text-xs h-7 w-full rounded-md border border-input bg-background px-2"
                  >
                    <option value="">Tests knowledge of: (not specified)</option>
                    {groups.map(g => (
                      <option key={g.id} value={g.id}>{questionGroupOption(g)}</option>
                    ))}
                  </select>
                  {/* The answer type and its answer (B34, client/src/components/QuizQuestionKinds.tsx). A multiple choice
                      option keeps its test id, quiz-edit-option-<question>-<option>. */}
                  <QuizQuestionAnswerEditor
                    q={q}
                    qIdx={qIdx}
                    radioName={`edit-correct-${qIdx}`}
                    onChange={patch => updateQuestion(qIdx, patch as Partial<QuizQuestion>)}
                    onOptionChange={(oIdx, value) => updateOption(qIdx, oIdx, value)}
                    testIdPrefix="quiz-edit"
                  />
                  <Textarea
                    placeholder="Explanation (shown after the question is answered)"
                    value={q.explanation}
                    onChange={e => updateQuestion(qIdx, { explanation: e.target.value })}
                    className="text-xs min-h-[40px]"
                  />
                </CardContent>
              </Card>
              );
            })}
            <Button variant="outline" size="sm" onClick={addQuestion} data-testid="quiz-edit-add-question">
              <Plus className="h-3.5 w-3.5 mr-1" /> Add Question
            </Button>
          </div>

          <div className="space-y-2 pt-2 border-t border-border">
            <Label className="text-xs">Quiz Options</Label>
            <label className="flex items-start gap-2 text-xs cursor-pointer">
              <Checkbox
                checked={autoRetake}
                onCheckedChange={(v) => setAutoRetake(v === true)}
                data-testid="quiz-edit-auto-retake"
              />
              <span>
                <span className="font-medium">{AUTO_RETAKE_LABEL}</span>
                <span className="block text-[10px] text-muted-foreground">{AUTO_RETAKE_HELP} It applies to attempts taken from now on.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-xs cursor-pointer">
              <Checkbox
                checked={randomizeOptions}
                onCheckedChange={(v) => setRandomizeOptions(v === true)}
                data-testid="quiz-edit-shuffle-choices"
              />
              <span>
                <span className="font-medium">{SHUFFLE_CHOICES_LABEL}</span>
                <span className="block text-[10px] text-muted-foreground">{SHUFFLE_CHOICES_HELP}</span>
              </span>
            </label>
          </div>

          {/* Save subset as a new quiz: lets the director derive a role-
              specific variant (e.g. MLA) without duplicating manually.
              Source quiz stays untouched by this path. */}
          <div className="space-y-1.5 border-t border-border pt-3">
            <Label htmlFor="variant-title" className="text-xs">
              Save as New Quiz, title for the new quiz:
            </Label>
            <Input
              id="variant-title"
              placeholder='e.g. "Sample Lab MLA Competency Quiz"'
              value={variantTitle}
              onChange={e => setVariantTitle(e.target.value)}
            />
            <p className="text-[11px] text-muted-foreground">
              Unchecking a method group above auto-deselects every question tagged to that group. Untagged questions and questions in still-checked groups stay included by default; toggle the per-question boxes for fine-tuning. Click "Save as New Quiz" below to create a variant. The source quiz is unaffected. {Object.values(included).filter(Boolean).length} of {questions.length} questions checked.
            </p>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
            <Button variant="outline" size="sm" onClick={saveAsNew} disabled={submitting || !variantTitle.trim()}>
              {submitting ? "Saving..." : "Save as New Quiz"}
            </Button>
            <Button size="sm" onClick={save} disabled={submitting}>
              {submitting ? "Saving..." : "Save Changes"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
