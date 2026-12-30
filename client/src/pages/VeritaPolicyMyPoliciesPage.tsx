// VeritaPolicyMyPoliciesPage.tsx
//
// VeritaPolicy approval workflow client surface.
//   Phase 1: upload + list + inline-render + download.
//   Phase 2: workflow engine (submit / approve / reject), Pending My Review,
//            Rename. Typed-signature on approve and reject (Phase 3 will add
//            password re-auth and tamper-detection on download).

import { useState, useMemo, useEffect } from "react";
import { labTodayIso, labLocaleDate } from "@/lib/labDate";
import { useIsReadOnly } from "@/components/SubscriptionBanner";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { useAuth } from "@/components/AuthContext";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useMemberships } from "@/hooks/useMemberships";
import { VeritaPolicyTabs } from "@/components/VeritaPolicyTabs";
import { apiRequest, queryClient, getQueryFn } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { MANUAL_PATH_SEPARATOR, descendantIds } from "@shared/manualTree";
import { POLICY_DOC_TYPES, docTypeLabel, uploadApprovalHint, noReReviewLabel, workflowOptionLabel, type DocTypeRule } from "@shared/policyDocTypes";
import { REVISION_IN_PROGRESS_NOTE } from "@shared/policyApprovedVersion";
import { monthOnlyDate, shownPriorSystem } from "@shared/policyCarriedOver";
import { isUnstatedVersionLabel, vLabel } from "@shared/policyVersion";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApprovalRoutesDialog } from "@/components/ApprovalRoutesDialog";
import { CarriedOverPanel, type CarriedRecord } from "@/components/CarriedOverPanel";
import { DocumentSignatureRoster } from "@/components/DocumentSignatureRoster";
import { DocumentLinkedFrom } from "@/components/DocumentLinkedFrom";
import { ReadSignDialog, type ReadSignScopeRef } from "@/components/ReadSignDialog";
import { PolicyShareLinks } from "@/components/PolicyShareLinks";
import { ArchivedDocumentsDialog, type ArchivedDocument } from "@/components/ArchivedDocumentsDialog";
import { useDcManualLimit } from "@/hooks/useDcManualLimit";
import { BulkApproveDialog, type BulkApproveItem } from "@/components/BulkApproveDialog";
import { SignaturePrompt, useSignatureCredential } from "@/components/SignaturePrompt";
import { ClericalCorrectionDialog, ClericalSignNote } from "@/components/ClericalCorrectionDialog";
import { DcEmailNotices } from "@/components/DcEmailNotices";
import { DocumentAddenda, SystemDocumentChip, SystemDocumentPanel, SystemDocumentsNotice, type SharedDetail, type SystemDocumentMark } from "@/components/SystemDocumentPanel";
import { SendSystemDocumentDialog } from "@/components/SendSystemDocumentDialog";
import { MarkedDocument, PolicyVersionHistory, VersionBanner, watermarkFor, type PolicyVersionRow } from "@/components/PolicyVersionHistory";
import { WhatChangedLink } from "@/components/PolicyVersionCompare";
import { PdfViewerFrame } from "@/components/PdfViewerFrame";
import { objectUrlFor } from "@/lib/pdfBlobs";
import { useStaffDocScope } from "@/hooks/useStaffLogin";
import { AnswersRequestsPicker, DocumentChangeRequests, refreshChangeRequests } from "@/components/DocumentChangeRequests";
import { DC_LAB_SETTING_ADMIN_ONLY_MESSAGE } from "@shared/dcLabSettings";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import {
  Loader2,
  Upload,
  FileText,
  Download,
  Eye,
  FolderPlus,
  Send,
  CheckCircle2,
  XCircle,
  Pencil,
  ShieldCheck,
  Clock,
  History,
  Archive,
  FolderInput,
  MessageSquare,
  Trash2,
  Link2,
  ExternalLink,
  FileSpreadsheet,
  Users,
  SpellCheck2,
} from "lucide-react";

// Standard reviewer reject phrases (#39 MediaLab parity). Clickable in the
// reject dialog to append to the comment, so reviewers send consistent,
// actionable feedback instead of ad-hoc free text.
const REJECT_PHRASES: string[] = [
  "Add the CFR citation for this requirement.",
  "Cite the applicable accreditation standard (CAP / TJC / COLA / AABB).",
  "Specify the review interval and next review date.",
  "Name the responsible role (medical director or designee).",
  "Define the corrective action for out-of-range or unacceptable results.",
  "Reference the manufacturer IFU / package insert.",
  "Clarify the acceptance criteria / tolerance.",
  "Add the effective date and version number.",
  "Remove the outdated manual or edition reference.",
  "This section is incomplete; expand the procedure steps.",
];

// ── Per-document attestation tracker (the roster endpoint's response) ──
type TrackerStatus = "attested" | "overdue" | "opened" | "assigned";
interface TrackerRow {
  id: number;
  assigned_to_user_id: number;
  assignee_name: string | null;
  assignee_email: string | null;
  assigner_name: string | null;
  assigned_at: string;
  due_date: string | null;
  completed_at: string | null;
  version_id: number;
  is_stale_version: boolean;
  typed_signature: string | null;
  last_opened_at: string | null;
  status: TrackerStatus;
}
interface TrackerStaffSig {
  id: number;
  signer_name: string;
  signer_title: string | null;
  signed_at: string | null;
  version_number: number | null;
  version_label?: string | null;
}
interface TrackerResponse {
  attestations: TrackerRow[];
  staffSignatures: TrackerStaffSig[];
  summary: {
    total: number;
    completed: number;
    opened: number;
    outstanding: number;
    overdue: number;
    currentVersionTotal: number;
    currentVersionCompleted: number;
    staffSigned: number;
  };
}

interface Manual {
  id: number;
  name: string;
  description: string | null;
  display_order: number;
  // Sub-manuals (shared/manualTree.ts): the server lists manuals in tree order with these.
  parent_id: number | null;
  depth: number;
  path: string;
}

interface WorkflowStep {
  id: number;
  step_order: number;
  step_name: string;
  required_role: string;
  specific_user_id: number | null;
  approver_group_id?: number | null;
  allow_self_approval: number;
  who?: string; // who signs this step, in words
}

interface Workflow {
  id: number;
  name: string;
  description: string | null;
  is_default: number;
  locked_reason?: string | null;
  steps: WorkflowStep[];
}

interface PendingReview extends BulkApproveItem {
  manual_id: number | null;
  updated_at: string;
}

interface PendingStepInfo {
  step: WorkflowStep | null;
  totalSteps: number;
  completedSteps: number;
  canCurrentUserApprove: boolean;
  reason: string | null;
}

interface PolicyNote {
  id: number;
  author_user_id: number;
  author_name: string;
  // null when the note has been removed (tombstone); the row still renders.
  body: string | null;
  created_at: string;
  deleted_at: string | null;
  can_delete: boolean;
}

interface PolicyDocument {
  id: number;
  lab_id: number;
  manual_id: number | null;
  title: string;
  description: string | null;
  status: string;
  owner_user_id: number;
  effective_date: string | null;
  next_review_date: string | null;
  review_interval_months: number;
  workflow_id: number | null;
  current_version_id: number | null;
  current_version_number: number | null;
  // major.minor (shared/policyVersion.ts) and the lab's own document number.
  current_version_label?: string | null;
  doc_number?: string | null;
  doc_type?: string | null;
  current_file_format: string | null;
  current_uploaded_at: string | null;
  manual_name: string | null;
  // Full path of the manual ("Parent › Child"); same as manual_name for a top-level manual.
  manual_path?: string | null;
  // Count of non-deleted discussion notes, for the row's Notes badge.
  note_count?: number;
  // 1 when this document came from the lab's prior system (server/veritadcBulkLoad.ts).
  carried_over?: number;
  /** The prior system, when the document's dates were month and year only (PolicyStat). */
  month_only_from?: string | null;
  /** Set by the server on a PolicyStat record when the lab's organization hides the prior system's name (server/priorSystemName.ts). */
  prior_system_hidden?: boolean;
  // "Current without approval (type needs none): loaded by <name> on <date>" for an approved version of a type its lab set to need
  // no approval (server/policyNoApproval.ts).
  current_without_approval_line?: string;
  // Step D (server/policyReadSign.ts): who an approved document goes to, on the editor's list; where this person stands, on a Staff login's.
  read_sign_targets?: string[];
  my_read_sign?: "signed" | "to_sign" | "none";
  // A limited Staff login's lookup: a newer revision is a draft or in review, and this row is the approved version (BUG-151).
  revision_in_progress?: boolean;
  // Signed in the lab's prior system and carried over, not signed in VeritaAssure.
  my_prior_system?: { system: string; version: string; signed_on: string; prior_system_hidden?: boolean } | null;
  // Received from the organization's system documents, or an addendum to one (B1; server/policySharedDocuments.ts).
  system_document?: SystemDocumentMark;
  addendum_to?: { document_id: number; title: string };
  created_at: string;
  updated_at: string;
  // Phase 2.1: in_review rows include these so the UI can render
  // "Awaiting step X of Y: <name>" inline.
  pending_step_id?: number;
  pending_step_name?: string;
  pending_step_role?: string;
  pending_step_who?: string;
  pending_step_order?: number;
  pending_total_steps?: number;
}

interface PendingAttestation {
  attestation_id: number;
  document_id: number;
  version_id: number;
  assigned_at: string;
  due_date: string | null;
  title: string;
  current_version_id: number | null;
  manual_id: number | null;
  manual_name: string | null;
  manual_path?: string | null;
  is_stale_version: boolean;
}

interface LabMemberLite {
  membership_id: number;
  user_id: number;
  role: string;
  name: string | null;
  email: string;
  seat_type?: string;
}

interface EligibilityPreview {
  perStep: {
    step_id: number;
    step_order: number;
    step_name: string;
    required_role: string;
    who?: string;
    eligible_count: number;
  }[];
  minCount: number;
}

const STATUS_BADGE: Record<string, string> = {
  draft: "bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-900/30 dark:text-slate-400 dark:border-slate-700",
  in_review: "bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-900/30 dark:text-amber-200 dark:border-amber-700",
  approved: "bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-900/30 dark:text-emerald-200 dark:border-emerald-700",
  expired: "bg-red-100 text-red-900 border-red-300 dark:bg-red-900/30 dark:text-red-200 dark:border-red-700",
  archived: "bg-zinc-100 text-zinc-600 border-zinc-300",
};

function fmtDate(s: string | null): string {
  if (!s) return "-";
  try {
    // A plain YYYY-MM-DD (e.g. an attestation due date) must not be parsed as
    // UTC midnight and shifted back a day in a timezone behind UTC. Build it as
    // a local calendar date so the day shown is the day stored. Timestamps
    // (with a time component) keep formatting normally.
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (m) {
      return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString();
    }
    return labLocaleDate(s);
  } catch {
    return s;
  }
}

function StatusBadge({ status }: { status: string }) {
  const cls = STATUS_BADGE[status] || STATUS_BADGE.draft;
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border ${cls}`}
    >
      {status.replace(/_/g, " ")}
    </span>
  );
}

// ─── Cross-module evidence: VeritaScan documents attached to this policy ─────
// Reuses the shipped lab_document_cross_links model via the by-target endpoint.
// The Library's LinkedPolicySection attaches a VeritaScan evidence document to
// a VeritaDC policy (target_module = "veritapolicy"); this closes the loop by
// surfacing those attachments on the policy itself. Read-only pointers, no PHI.
// Renders nothing when there is no attached evidence or no VeritaScan access.
function PolicyEvidenceLinks({ labId, policyId }: { labId: number | null; policyId: number }) {
  const q = useQuery<any[]>({
    queryKey: [`/api/labs/${labId}/veritascan/cross-links/by-target/veritapolicy/${policyId}`],
    enabled: !!labId,
    queryFn: async () => {
      const token = localStorage.getItem("veritas_token") || "";
      const res = await fetch(
        `/api/labs/${labId}/veritascan/cross-links/by-target/veritapolicy/${policyId}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (res.status === 403) return []; // no VeritaScan subscription -> nothing to show
      if (!res.ok) throw new Error(`Failed to load evidence (${res.status})`);
      return res.json();
    },
  });
  const rows = q.data || [];
  // The VeritaScan items and findings that link to this document (B8).
  const linkedFrom = <DocumentLinkedFrom labId={labId} documentId={policyId} />;
  if (rows.length === 0) return linkedFrom;
  return (
    <>
    {linkedFrom}
    <div className="rounded border bg-muted/30 p-2 text-xs space-y-1">
      <div className="font-medium flex items-center gap-1">
        <Link2 size={14} /> Evidence in VeritaScan&#174; ({rows.length})
      </div>
      <ul className="space-y-1">
        {rows.map((r: any) => (
          <li key={r.id} className="flex items-start gap-2">
            <FileText size={13} className="mt-0.5 shrink-0 text-primary" />
            <span className="flex-1">
              <a
                href={r.external_url}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-primary hover:underline inline-flex items-center gap-1"
              >
                {r.document_title || "Evidence document"}
                <ExternalLink size={11} className="opacity-60" />
              </a>
              {r.storage_provider && <span className="text-muted-foreground"> · {r.storage_provider}</span>}
              {r.review_due_date && <span className="text-muted-foreground"> · review due {r.review_due_date}</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
    </>
  );
}

// Step D: a limited Staff login looks up any approved document by title or number and reads it. A search, not a list, and it asks for no signature.
function StaffDocumentLookup({ labId, onView }: { labId: number; onView: (doc: PolicyDocument) => void }) {
  const [q, setQ] = useState("");
  const term = q.trim();
  const { data, isFetching } = useQuery<{ results: (PolicyDocument & { assigned: boolean })[] }>({
    queryKey: [`/api/labs/${labId}/veritapolicy/search?q=${encodeURIComponent(term)}`],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: term.length >= 2,
  });
  const results = term.length >= 2 ? data?.results || [] : [];
  return (
    <Card data-testid="staff-doc-lookup">
      <CardContent className="p-4 space-y-2 min-w-0">
        <div className="text-sm font-medium">Look up another approved document</div>
        <p className="text-xs text-muted-foreground">Find a procedure that isn't assigned to you, by title or number, and read it. There is nothing to sign.</p>
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type at least 2 letters" className="max-w-md" data-testid="staff-doc-lookup-input" />
        {term.length >= 2 && !isFetching && results.length === 0 && <p className="text-xs text-muted-foreground" data-testid="staff-doc-lookup-none">No approved document matches.</p>}
        {results.length > 0 && (
          <ul className="border rounded divide-y" data-testid="staff-doc-lookup-results">
            {results.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-sm" data-testid={`staff-doc-lookup-row-${d.id}`}>
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {d.doc_number && <span className="mr-2 font-mono text-xs text-muted-foreground">{d.doc_number}</span>}
                  {d.title}
                  {d.manual_path && <span className="block text-xs text-muted-foreground">{d.manual_path}</span>}
                  {d.status === "expired" && <span className="block text-xs text-amber-800 dark:text-amber-300">Its review is overdue</span>}
                  {d.revision_in_progress && <span className="block text-xs text-amber-800 dark:text-amber-300" data-testid="staff-doc-lookup-revision">{REVISION_IN_PROGRESS_NOTE}</span>}
                </span>
                <Button size="sm" variant="outline" onClick={() => onView(d)} data-testid="staff-doc-lookup-open"><Eye size={12} className="mr-1" /> Read</Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export default function VeritaPolicyMyPoliciesPage() {
  // #84 Phase 3: manuals, uploads, versions, archive/move/rename, approval
  // routing, assignments, recertify and links are VeritaPolicy setup. Attest
  // (read-and-sign) and approve/reject (designated approvers) stay.
  const isReadOnly = useIsReadOnly("veritapolicy");
  // B17: an editor limited to chosen manuals (shared/dcManualLimit.ts) isn't offered a change to a document or manual outside
  // them, nor one that covers the whole lab; the server refuses those either way (server/dcManualLimit.ts).
  const dcLimit = useDcManualLimit();
  const outsideManuals = (manualId: number | null | undefined) => !dcLimit.allows(manualId);
  const labWideReadOnly = isReadOnly || dcLimit.limited;
  // Step D: a limited Staff login sees what's assigned to them and can look up any approved document, read-only (server/policyReadSign.ts).
  const { ownOnly: staffOwnDocs } = useStaffDocScope();
  const { user } = useAuth();
  const activeLabId = useActiveLabId();
  const { data: memberships } = useMemberships();
  // Default review interval the upload picker seeds to for this lab: biennial
  // (24) at the CLIA/CAP floor, annual (12) where the state requires it (MA).
  // Server-computed on /api/labs/me; fall back to biennial on deploy skew.
  const activeDefaultReviewMonths = String(
    memberships?.find((m) => m.labId === activeLabId)?.defaultReviewIntervalMonths ?? 24
  );
  const { toast } = useToast();
  // System documents (B1): only a lab of an organization receives them, and only its repository lab sends them.
  const membership = memberships?.find((m) => m.labId === activeLabId);
  const [sendDocId, setSendDocId] = useState<number | null>(null);
  const { data: mastersData } = useQuery<{ repository: boolean; can_send?: boolean; documents?: Record<number, { sent: number; waiting: number; approved: number }> }>({
    queryKey: [`/api/labs/${activeLabId}/veritapolicy/shared/masters`],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: !!activeLabId && !!membership?.isRepository && !staffOwnDocs,
    refetchOnMount: "always",
    retry: false,
  });
  const sendsSystemDocuments = !!mastersData?.repository && !!mastersData.can_send && !isReadOnly;

  const invalidateAll = () => {
    queryClient.invalidateQueries({
      queryKey: [`/api/labs/${activeLabId}/veritapolicy/documents`],
    });
    queryClient.invalidateQueries({
      queryKey: [`/api/labs/${activeLabId}/veritapolicy/manuals`],
    });
    queryClient.invalidateQueries({ queryKey: [`/api/labs/${activeLabId}/veritapolicy/shared/received`] });
    queryClient.invalidateQueries({ queryKey: [`/api/labs/${activeLabId}/veritapolicy/shared/masters`] });
  };

  // ── Queries ─────────────────────────────────────────────────────────────
  const { data: docsData, isLoading: docsLoading } = useQuery<{
    documents: PolicyDocument[];
  }>({
    queryKey: [`/api/labs/${activeLabId}/veritapolicy/documents`],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: !!activeLabId,
  });

  const { data: manualsData } = useQuery<{ manuals: Manual[] }>({
    queryKey: [`/api/labs/${activeLabId}/veritapolicy/manuals`],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: !!activeLabId,
  });

  // Document types and this lab's rule for each (shared/policyDocTypes.ts).
  const { data: docTypesData } = useQuery<{ types: DocTypeRule[]; reviewMonths: number[] }>({
    queryKey: [`/api/labs/${activeLabId}/veritapolicy/doc-types`],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: !!activeLabId,
  });
  const docTypes = docTypesData?.types || [];
  const typeRule = (t: string | null | undefined) => docTypes.find((r) => r.doc_type === t) || null;
  const NO_TYPE = "__none__";
  const [docTypesOpen, setDocTypesOpen] = useState(false);
  // Minor revisions (Q154): this lab's choice between re-signing and carrying signatures forward. Only the lab's owner or an
  // admin changes it (2026-12-29, shared/dcLabSettings.ts); the server says so in can_edit.
  const { data: minorRevData } = useQuery<{ carryForward: boolean; can_edit?: boolean }>({
    queryKey: [`/api/labs/${activeLabId}/veritapolicy/settings/minor-revisions`],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: !!activeLabId,
  });
  const minorRevMutation = useMutation({
    mutationFn: async (carryForward: boolean) => {
      const res = await apiRequest("PUT", `/api/labs/${activeLabId}/veritapolicy/settings/minor-revisions`, { carryForward });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [`/api/labs/${activeLabId}/veritapolicy/settings/minor-revisions`] });
      toast({ title: "Saved" });
    },
    onError: (err: any) => toast({ title: "Save failed", description: String(err?.message || err), variant: "destructive" }),
  });
  const docTypeMutation = useMutation({
    mutationFn: async ({ type, body }: { type: string; body: Record<string, unknown> }) => {
      const res = await apiRequest("PUT", `/api/labs/${activeLabId}/veritapolicy/doc-types/${type}`, body);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [`/api/labs/${activeLabId}/veritapolicy/doc-types`] });
      toast({ title: "Saved" });
    },
    onError: (err: any) => toast({ title: "Save failed", description: String(err?.message || err), variant: "destructive" }),
  });

  const documents = docsData?.documents || [];
  const manuals = manualsData?.manuals || [];

  const { data: workflowsData } = useQuery<{ workflows: Workflow[]; can_edit?: boolean }>({
    queryKey: [`/api/labs/${activeLabId}/veritapolicy/workflows`],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: !!activeLabId,
  });
  const workflows = workflowsData?.workflows || [];

  const { data: pendingData } = useQuery<{ pending: PendingReview[] }>({
    queryKey: [`/api/labs/${activeLabId}/veritapolicy/pending-reviews`],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: !!activeLabId,
    refetchInterval: 30000,
  });
  const pendingReviews = pendingData?.pending || [];
  // B17: the ones this person may approve or reject here (inside their chosen manuals, when they have a limit).
  const reviewableHere = pendingReviews.filter((p) => !outsideManuals(documents.find((d) => d.id === p.document_id)?.manual_id));

  const { data: pendingAttestData } = useQuery<{ pending: PendingAttestation[] }>({
    queryKey: [`/api/labs/${activeLabId}/veritapolicy/pending-attestations`],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: !!activeLabId,
    refetchInterval: 30000,
  });
  const pendingAttestations = pendingAttestData?.pending || [];

  const { data: membersData } = useQuery<{ members: LabMemberLite[] }>({
    queryKey: [`/api/labs/${activeLabId}/members`],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: !!activeLabId,
  });
  const labMembers = membersData?.members || [];

  // ── Upload state ────────────────────────────────────────────────────────
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadTitle, setUploadTitle] = useState("");
  const [uploadDocNumber, setUploadDocNumber] = useState("");
  const [uploadDocType, setUploadDocType] = useState<string>("__none__");
  const [uploadDescription, setUploadDescription] = useState("");
  const [uploadManualId, setUploadManualId] = useState<string>("");
  const [uploadReviewMonths, setUploadReviewMonths] = useState<string>("24");
  const [uploadIsMajor, setUploadIsMajor] = useState(false);
  const [uploadingProgress, setUploadingProgress] = useState(false);

  // Seed the interval picker to this lab's default whenever the upload dialog
  // opens (biennial, or annual for an MA lab). Runs on the open transition so a
  // user's in-dialog change is not clobbered by a late memberships fetch.
  useEffect(() => {
    if (uploadOpen) setUploadReviewMonths(activeDefaultReviewMonths);
    // B17: an editor limited to chosen manuals starts in the first of them (a document with no manual is outside them).
    if (uploadOpen && dcLimit.limited && !uploadManualId) {
      const first = manuals.find((m) => !outsideManuals(m.id));
      if (first) setUploadManualId(String(first.id));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uploadOpen]);

  const resetUpload = () => {
    setUploadFile(null);
    setUploadTitle("");
    setUploadDocNumber("");
    setUploadDocType("__none__");
    setUploadDescription("");
    setUploadManualId("");
    setUploadReviewMonths(activeDefaultReviewMonths);
    setUploadIsMajor(false);
  };

  // Michael Q178 = 1 (2026-11-06): ROSE carries a patient label, so it stays a blank paper form, controlled here. This fills the normal
  // upload with the blank Word file, so it gets its number, version and approval like any other document. server/veritadcBlankForms.ts.
  const [loadingBlankForm, setLoadingBlankForm] = useState(false);
  const fillRoseBlankForm = async () => {
    setLoadingBlankForm(true);
    try {
      const token = localStorage.getItem("veritas_token") || "";
      const res = await fetch(`/api/labs/${activeLabId}/veritapolicy/blank-forms/rose.docx`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error || "Could not build the blank form");
      }
      const blob = await res.blob();
      setUploadFile(new File([blob], "Rapid_On_Site_Evaluation_Blank_Form.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
      setUploadTitle("Rapid On-Site Evaluation (ROSE)");
      setUploadDocType("form");
      setUploadDescription("Blank paper form. Filled in by hand; nothing from it is entered in VeritaAssure®.");
    } catch (err: any) {
      toast({ title: "Could not build the blank form", description: err?.message, variant: "destructive" });
    } finally {
      setLoadingBlankForm(false);
    }
  };

  // A draft of a type this lab set to need no approval (server/policyNoApproval.ts): made current with no workflow.
  const [makingCurrentId, setMakingCurrentId] = useState<number | null>(null);
  const makeCurrent = async (doc: { id: number; title: string }) => {
    setMakingCurrentId(doc.id);
    try {
      const res = await apiRequest("POST", `/api/labs/${activeLabId}/veritapolicy/documents/${doc.id}/make-current`, {});
      await res.json();
      toast({ title: "Current", description: `${doc.title} is current. Its type needs no approval in this lab.` });
      invalidateAll();
    } catch (err: any) {
      toast({ title: "Not made current", description: String(err?.message || err), variant: "destructive" });
    } finally {
      setMakingCurrentId(null);
    }
  };

  const uploadDoc = async () => {
    if (!uploadFile) {
      toast({ title: "Pick a file first", variant: "destructive" });
      return;
    }
    setUploadingProgress(true);
    try {
      const fd = new FormData();
      fd.append("file", uploadFile);
      if (uploadTitle.trim()) fd.append("title", uploadTitle.trim());
      if (uploadDocNumber.trim()) fd.append("doc_number", uploadDocNumber.trim());
      if (uploadDocType !== "__none__") fd.append("doc_type", uploadDocType);
      if (uploadDescription.trim()) fd.append("description", uploadDescription.trim());
      if (uploadManualId) fd.append("manual_id", uploadManualId);
      if (uploadReviewMonths) fd.append("review_interval_months", uploadReviewMonths);
      fd.append("is_major_revision", uploadIsMajor ? "1" : "0");
      const token = localStorage.getItem("veritas_token") || "";
      const res = await fetch(
        `/api/labs/${activeLabId}/veritapolicy/documents`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          body: fd,
        }
      );
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || "Upload failed");
      toast({
        title: "Uploaded",
        description: body?.current_without_approval
          ? `${body.title} is current. Its type needs no approval in this lab.`
          : `${body.title} created in draft. Submit it for review to make it current.`,
      });
      // PHI guard (Q56 item 4): the upload saved, but the server found what looks like patient information.
      if (body?.phiWarning) toast({ title: "Possible patient information in this file", description: body.phiWarning, variant: "destructive", duration: 20000 });
      setUploadOpen(false);
      resetUpload();
      invalidateAll();
    } catch (err: any) {
      toast({
        title: "Upload failed",
        description: String(err?.message || err),
        variant: "destructive",
      });
    } finally {
      setUploadingProgress(false);
    }
  };

  // ── Manual create modal ─────────────────────────────────────────────────
  const [newManualOpen, setNewManualOpen] = useState(false);
  const [newManualName, setNewManualName] = useState("");
  const [newManualDescription, setNewManualDescription] = useState("");
  // Sub-manuals: the manual the new one sits inside (TOP_LEVEL = a top-level manual).
  const TOP_LEVEL = "__top__";
  const [newManualParent, setNewManualParent] = useState<string>(TOP_LEVEL);
  const openNewManual = (parentId?: number) => {
    // B17: an editor limited to chosen manuals adds a manual only inside one of them, never at the top level.
    const firstAllowed = manuals.find((m) => !outsideManuals(m.id));
    setNewManualParent(parentId ? String(parentId) : dcLimit.limited && firstAllowed ? String(firstAllowed.id) : TOP_LEVEL);
    setNewManualOpen(true);
  };

  const createManualMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest(
        "POST",
        `/api/labs/${activeLabId}/veritapolicy/manuals`,
        {
          name: newManualName.trim(),
          description: newManualDescription.trim(),
          parentId: newManualParent === TOP_LEVEL ? null : Number(newManualParent),
        }
      );
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Manual created" });
      setNewManualOpen(false);
      setNewManualName("");
      setNewManualDescription("");
      setNewManualParent(TOP_LEVEL);
      invalidateAll();
    },
    onError: (err: any) =>
      toast({ title: "Create failed", description: String(err?.message || err), variant: "destructive" }),
  });

  // ── Manuals dialog: the whole tree, add a sub-manual, move a manual ───────
  const [manualsOpen, setManualsOpen] = useState(false);
  const moveManualMutation = useMutation({
    mutationFn: async ({ id, parentId }: { id: number; parentId: number | null }) => {
      const res = await apiRequest("PUT", `/api/labs/${activeLabId}/veritapolicy/manuals/${id}`, { parentId });
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Manual moved" });
      invalidateAll();
    },
    onError: (err: any) =>
      toast({ title: "Move failed", description: String(err?.message || err), variant: "destructive" }),
  });

  // ── Phase 2: submit / approve / reject / rename ────────────────────────
  const [submitDoc, setSubmitDoc] = useState<PolicyDocument | null>(null);
  const [submitWorkflowId, setSubmitWorkflowId] = useState<string>("");

  const submitMutation = useMutation({
    mutationFn: async () => {
      if (!submitDoc) throw new Error("No document");
      if (!submitWorkflowId) throw new Error("Pick a workflow");
      const res = await apiRequest(
        "POST",
        `/api/labs/${activeLabId}/veritapolicy/documents/${submitDoc.id}/submit`,
        { workflowId: Number(submitWorkflowId) }
      );
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Submitted for review" });
      setSubmitDoc(null);
      setSubmitWorkflowId("");
      invalidateAll();
      queryClient.invalidateQueries({
        queryKey: [`/api/labs/${activeLabId}/veritapolicy/pending-reviews`],
      });
    },
    onError: (err: any) =>
      toast({
        title: "Submit failed",
        description: String(err?.message || err),
        variant: "destructive",
      }),
  });

  type SignAction = "approved" | "rejected";
  const [signDoc, setSignDoc] = useState<PolicyDocument | null>(null);
  const [signAction, setSignAction] = useState<SignAction>("approved");
  const [signTypedName, setSignTypedName] = useState("");
  // The password, or the hospital sign-in asked for again (components/SignaturePrompt.tsx, server/eSignature.ts).
  const signCred = useSignatureCredential("policy_decision");
  const [signComment, setSignComment] = useState("");

  const openSign = (doc: PolicyDocument, action: SignAction) => {
    setSignDoc(doc);
    setSignAction(action);
    setSignTypedName(user?.name || "");
    signCred.reset();
    setSignComment("");
  };

  const signMutation = useMutation({
    mutationFn: async () => {
      if (!signDoc) throw new Error("No document");
      const endpoint = signAction === "approved" ? "approve" : "reject";
      const res = await apiRequest(
        "POST",
        `/api/labs/${activeLabId}/veritapolicy/documents/${signDoc.id}/${endpoint}`,
        {
          typedSignature: signTypedName.trim(),
          ...signCred.body(),
          comment: signComment.trim() || undefined,
        }
      );
      return res.json();
    },
    onSuccess: (body: any) => {
      toast({
        title: signAction === "approved" ? "Approved" : "Rejected",
        description:
          signAction === "approved"
            ? body?.status === "approved"
              ? "All steps complete; the document is now approved."
              : `Next step: ${body?.nextStep || "?"}`
            : "Returned to draft.",
      });
      setSignDoc(null);
      setSignTypedName("");
      signCred.reset();
      setSignComment("");
      invalidateAll();
      queryClient.invalidateQueries({
        queryKey: [`/api/labs/${activeLabId}/veritapolicy/pending-reviews`],
      });
    },
    onError: (err: any) =>
      toast({
        title: "Action failed",
        description: String(err?.message || err),
        variant: "destructive",
      }),
  });

  const [renameDoc, setRenameDoc] = useState<PolicyDocument | null>(null);
  const [renameTitle, setRenameTitle] = useState("");
  const [renameDescription, setRenameDescription] = useState("");
  const [renameManualId, setRenameManualId] = useState<string>("");
  const [renameDocNumber, setRenameDocNumber] = useState("");
  const [renameDocType, setRenameDocType] = useState<string>("__none__");

  const openRename = (doc: PolicyDocument) => {
    setRenameDoc(doc);
    setRenameTitle(doc.title);
    setRenameDocNumber(doc.doc_number || "");
    setRenameDocType(doc.doc_type || "__none__");
    setRenameDescription(doc.description || "");
    setRenameManualId(doc.manual_id ? String(doc.manual_id) : "");
  };

  // ── Move to a different manual (any status, incl. approved) ──────────────
  // The pencil "edit metadata" dialog is draft-only, so approved policies had
  // no way to be re-filed. This is a dedicated Move action on every row. Radix
  // Select cannot use "" as an item value, so Unassigned uses a sentinel that
  // maps to a null manual_id (the PATCH endpoint treats null as "move to
  // Unassigned"). Sends only manualId, so an approved title/description and the
  // approval status are left untouched.
  const MOVE_UNASSIGNED = "__unassigned__";
  const [moveDoc, setMoveDoc] = useState<PolicyDocument | null>(null);
  const [moveManualId, setMoveManualId] = useState<string>(MOVE_UNASSIGNED);
  const openMove = (doc: PolicyDocument) => {
    setMoveDoc(doc);
    setMoveManualId(doc.manual_id ? String(doc.manual_id) : MOVE_UNASSIGNED);
  };

  // ── Phase 7: search + new-version upload + version history ───────────
  const [searchQ, setSearchQ] = useState("");

  const [newVersionDoc, setNewVersionDoc] = useState<PolicyDocument | null>(null);
  const [newVersionFile, setNewVersionFile] = useState<File | null>(null);
  const [newVersionSummary, setNewVersionSummary] = useState("");
  const [newVersionIsMajor, setNewVersionIsMajor] = useState(false);
  const [newVersionUploading, setNewVersionUploading] = useState(false);
  // B31: the change requests the new version answers (components/DocumentChangeRequests.tsx).
  const [newVersionAnswers, setNewVersionAnswers] = useState<number[]>([]);
  // A clerical correction of the approved version (B13 part 2; components/ClericalCorrectionDialog.tsx).
  const [clericalDoc, setClericalDoc] = useState<PolicyDocument | null>(null);

  const openNewVersion = (doc: PolicyDocument) => {
    setNewVersionDoc(doc);
    setNewVersionFile(null);
    setNewVersionSummary("");
    setNewVersionIsMajor(false);
    setNewVersionAnswers([]);
  };

  const uploadNewVersion = async () => {
    if (!newVersionDoc || !newVersionFile) {
      toast({ title: "Pick a file first", variant: "destructive" });
      return;
    }
    setNewVersionUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", newVersionFile);
      if (newVersionSummary.trim()) fd.append("change_summary", newVersionSummary.trim());
      fd.append("is_major_revision", newVersionIsMajor ? "1" : "0");
      if (newVersionAnswers.length) fd.append("answers_requests", newVersionAnswers.join(","));
      const token = localStorage.getItem("veritas_token") || "";
      const res = await fetch(
        `/api/labs/${activeLabId}/veritapolicy/documents/${newVersionDoc.id}/versions`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          body: fd,
        }
      );
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || "Upload failed");
      toast({
        title: "New version uploaded",
        description: body?.current_without_approval
          ? `Version ${body?.version_label ?? body?.version_number} is current. Its type needs no approval in this lab.`
          : `Version ${body?.version_label ?? body?.version_number} uploaded as a draft. Submit it for review to make it current.`,
      });
      if (body?.phiWarning) toast({ title: "Possible patient information in this file", description: body.phiWarning, variant: "destructive", duration: 20000 });
      setNewVersionDoc(null);
      setNewVersionFile(null);
      setNewVersionSummary("");
      invalidateAll();
      if (newVersionAnswers.length && activeLabId) refreshChangeRequests(activeLabId);
    } catch (err: any) {
      toast({
        title: "Upload failed",
        description: String(err?.message || err),
        variant: "destructive",
      });
    } finally {
      setNewVersionUploading(false);
    }
  };

  // Version history loaded into the View modal alongside signoffs.
  const [viewVersions, setViewVersions] = useState<PolicyVersionRow[]>([]);
  // An earlier version being read in the viewer (B13), and whether the document itself is archived.
  const [viewVersion, setViewVersion] = useState<PolicyVersionRow | null>(null);
  const [viewCanOpenVersions, setViewCanOpenVersions] = useState(false);
  const [viewArchived, setViewArchived] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [bulkItems, setBulkItems] = useState<BulkApproveItem[] | null>(null);
  const [viewCarried, setViewCarried] = useState<CarriedRecord | null>(null);
  // Where a system document came from, and its addenda (B1).
  const [viewShared, setViewShared] = useState<SharedDetail>({});

  // ── Per-policy notes (discussion thread) ────────────────────────────────
  const [notesDoc, setNotesDoc] = useState<PolicyDocument | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const notesUrl =
    notesDoc && activeLabId
      ? `/api/labs/${activeLabId}/veritapolicy/documents/${notesDoc.id}/notes`
      : null;
  const {
    data: notesData,
    isLoading: notesLoading,
    error: notesErr,
  } = useQuery<{ notes: PolicyNote[] }>({
    queryKey: [notesUrl],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: !!notesUrl,
  });
  const notes = notesData?.notes || [];
  const closeNotes = () => {
    setNotesDoc(null);
    setNoteDraft("");
  };
  const addNoteMut = useMutation({
    mutationFn: (body: string) => apiRequest("POST", notesUrl!, { body }),
    onSuccess: () => {
      setNoteDraft("");
      queryClient.invalidateQueries({ queryKey: [notesUrl] });
      invalidateAll(); // refresh the list so the note-count badge updates
    },
    onError: (e: any) =>
      toast({ title: "Could not add note", description: String(e?.message || e), variant: "destructive" }),
  });
  const deleteNoteMut = useMutation({
    mutationFn: (noteId: number) => apiRequest("DELETE", `${notesUrl}/${noteId}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [notesUrl] });
      invalidateAll();
    },
    onError: (e: any) =>
      toast({ title: "Could not remove note", description: String(e?.message || e), variant: "destructive" }),
  });

  // ── Phase 5: recertify ─────────────────────────────────────────────────
  // Helper: days until next_review_date, negative if overdue.
  const daysUntil = (iso: string | null | undefined): number | null => {
    if (!iso) return null;
    try {
      const d = new Date(iso);
      if (!Number.isFinite(d.getTime())) return null;
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      d.setHours(0, 0, 0, 0);
      return Math.round((d.getTime() - today.getTime()) / 86400000);
    } catch {
      return null;
    }
  };

  const reviewStateLabel = (days: number | null) => {
    if (days == null) return null;
    if (days < 0) return { label: `${Math.abs(days)}d overdue`, cls: "text-red-700 font-semibold dark:text-red-400" };
    if (days <= 30) return { label: `due in ${days}d`, cls: "text-amber-800 font-medium dark:text-amber-300" };
    return { label: `due in ${days}d`, cls: "text-muted-foreground" };
  };

  const [recertifyDoc, setRecertifyDoc] = useState<PolicyDocument | null>(null);
  const [recertifyTypedName, setRecertifyTypedName] = useState("");
  const recertifyCred = useSignatureCredential("policy_recertify");
  const [recertifyComment, setRecertifyComment] = useState("");

  const openRecertify = (doc: PolicyDocument) => {
    setRecertifyDoc(doc);
    setRecertifyTypedName(user?.name || "");
    recertifyCred.reset();
    setRecertifyComment("");
  };

  const recertifyMutation = useMutation({
    mutationFn: async () => {
      if (!recertifyDoc) throw new Error("No document");
      const res = await apiRequest(
        "POST",
        `/api/labs/${activeLabId}/veritapolicy/documents/${recertifyDoc.id}/recertify`,
        {
          typedSignature: recertifyTypedName.trim(),
          ...recertifyCred.body(),
          comment: recertifyComment.trim() || undefined,
        }
      );
      return res.json();
    },
    onSuccess: () => {
      toast({
        title: "Re-certified",
        description: "Next review date advanced.",
      });
      setRecertifyDoc(null);
      recertifyCred.reset();
      setRecertifyComment("");
      invalidateAll();
    },
    onError: (err: any) =>
      toast({
        title: "Re-certify failed",
        description: String(err?.message || err),
        variant: "destructive",
      }),
  });

  const dueSoonDocs = documents.filter((d) => {
    if (d.status !== "approved") return false;
    const days = daysUntil(d.next_review_date);
    return days != null && days <= 30;
  });

  // ── Phase 4: attestation assign + complete ─────────────────────────────
  const [assignDoc, setAssignDoc] = useState<PolicyDocument | null>(null);
  const [assignSelected, setAssignSelected] = useState<Set<number>>(new Set());
  const [assignDueDate, setAssignDueDate] = useState<string>("");

  const openAssign = (doc: PolicyDocument) => {
    setAssignDoc(doc);
    setAssignSelected(new Set());
    setAssignDueDate("");
  };
  // Step D: read-and-sign to groups, named people or everyone, for one document, a manual and its sub-manuals, or the whole lab.
  const [readSign, setReadSign] = useState<(ReadSignScopeRef & { doc?: PolicyDocument }) | null>(null);

  // ── Per-document attestation tracker: who was assigned, who opened the
  //    document (from the audit trail), and who attested. Reuses the roster
  //    endpoint, now enriched server-side with last_opened_at + status.
  const [trackerDoc, setTrackerDoc] = useState<PolicyDocument | null>(null);
  const { data: trackerData, isLoading: trackerLoading } = useQuery<TrackerResponse>({
    queryKey: [
      `/api/labs/${activeLabId}/veritapolicy/documents/${trackerDoc?.id}/attestations`,
    ],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: !!activeLabId && !!trackerDoc,
  });

  // ── Per-manual approver mapping (#39 MediaLab parity) ───────────────────
  const APPROVER_ROLE_LABELS: Record<string, string> = {
    medical_director: "Medical Director",
    technical_consultant: "Technical Consultant",
    technical_supervisor: "Technical Supervisor",
    general_supervisor: "General Supervisor",
    clinical_consultant: "Clinical Consultant",
    any_active_seat: "Any active (writer) seat",
  };
  const [approversOpen, setApproversOpen] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [approverManualId, setApproverManualId] = useState<string>("");
  const [addApproverRole, setAddApproverRole] = useState<string>("");
  const [addApproverUserId, setAddApproverUserId] = useState<string>("");
  const { data: approversData } = useQuery<{
    approvers: { id: number; required_role: string; user_id: number; user_name: string; user_email: string }[];
    members: { user_id: number; name: string; email: string; role: string }[];
    roleOptions: string[];
    can_edit?: boolean;
  }>({
    queryKey: [`/api/labs/${activeLabId}/veritapolicy/manuals/${approverManualId}/approvers`],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: !!activeLabId && !!approverManualId && approversOpen,
  });
  // Only the lab's owner or an admin, with Edit on VeritaDC, adds or removes a manual's approvers (2026-12-29,
  // shared/dcLabSettings.ts); everyone who can open the list still reads it.
  const canEditApprovers = !!approversData?.can_edit && !isReadOnly;
  const invalidateApprovers = () =>
    queryClient.invalidateQueries({
      queryKey: [`/api/labs/${activeLabId}/veritapolicy/manuals/${approverManualId}/approvers`],
    });
  const addApproverMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest(
        "POST",
        `/api/labs/${activeLabId}/veritapolicy/manuals/${approverManualId}/approvers`,
        { requiredRole: addApproverRole, userId: Number(addApproverUserId) }
      );
      return res.json();
    },
    onSuccess: () => {
      setAddApproverRole("");
      setAddApproverUserId("");
      invalidateApprovers();
      toast({ title: "Approver added" });
    },
    onError: (e: any) => toast({ title: "Add failed", description: String(e?.message || e), variant: "destructive" }),
  });
  const removeApproverMutation = useMutation({
    mutationFn: async (approverId: number) => {
      const res = await apiRequest(
        "DELETE",
        `/api/labs/${activeLabId}/veritapolicy/manuals/${approverManualId}/approvers/${approverId}`
      );
      return res.json();
    },
    onSuccess: () => { invalidateApprovers(); toast({ title: "Approver removed" }); },
    onError: (e: any) => toast({ title: "Remove failed", description: String(e?.message || e), variant: "destructive" }),
  });

  // Approval delegation (#39): a reviewer names a temporary designate who
  // inherits their approval eligibility for a date window.
  const [delegationsOpen, setDelegationsOpen] = useState(false);
  const [delFrom, setDelFrom] = useState<string>("");
  const [delTo, setDelTo] = useState<string>("");
  const [delRole, setDelRole] = useState<string>("__any__");
  const [delManual, setDelManual] = useState<string>("__any__");
  const [delStart, setDelStart] = useState<string>("");
  const [delEnd, setDelEnd] = useState<string>("");
  const [delNote, setDelNote] = useState<string>("");
  const { data: delegationsData } = useQuery<{
    delegations: {
      id: number; from_user_id: number; to_user_id: number;
      from_name: string; from_email: string; to_name: string; to_email: string;
      required_role: string | null; manual_id: number | null; manual_name: string | null;
      starts_on: string; ends_on: string; note: string | null; status: string;
    }[];
    members: { user_id: number; name: string; email: string; role: string }[];
    manuals: { id: number; name: string }[];
    roleOptions: string[];
    callerUserId: number;
    callerIsAdmin: boolean;
    today: string;
  }>({
    queryKey: [`/api/labs/${activeLabId}/veritapolicy/delegations`],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: !!activeLabId && delegationsOpen,
  });
  const invalidateDelegations = () =>
    queryClient.invalidateQueries({ queryKey: [`/api/labs/${activeLabId}/veritapolicy/delegations`] });
  const createDelegationMutation = useMutation({
    mutationFn: async () => {
      const fromUserId = delegationsData?.callerIsAdmin ? Number(delFrom) : delegationsData?.callerUserId;
      const res = await apiRequest("POST", `/api/labs/${activeLabId}/veritapolicy/delegations`, {
        fromUserId,
        toUserId: Number(delTo),
        requiredRole: delRole === "__any__" ? null : delRole,
        manualId: delManual === "__any__" ? null : Number(delManual),
        startsOn: delStart,
        endsOn: delEnd,
        note: delNote || null,
      });
      return res.json();
    },
    onSuccess: () => {
      setDelTo(""); setDelRole("__any__"); setDelManual("__any__");
      setDelStart(""); setDelEnd(""); setDelNote("");
      invalidateDelegations();
      toast({ title: "Delegation created" });
    },
    onError: (e: any) => toast({ title: "Create failed", description: String(e?.message || e), variant: "destructive" }),
  });
  const revokeDelegationMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await apiRequest("POST", `/api/labs/${activeLabId}/veritapolicy/delegations/${id}/revoke`);
      return res.json();
    },
    onSuccess: () => { invalidateDelegations(); toast({ title: "Delegation revoked" }); },
    onError: (e: any) => toast({ title: "Revoke failed", description: String(e?.message || e), variant: "destructive" }),
  });

  const assignMutation = useMutation({
    mutationFn: async () => {
      if (!assignDoc) throw new Error("No document");
      const ids = Array.from(assignSelected);
      if (ids.length === 0) throw new Error("Pick at least one person");
      const res = await apiRequest(
        "POST",
        `/api/labs/${activeLabId}/veritapolicy/documents/${assignDoc.id}/attestations`,
        { assignedToUserIds: ids, dueDate: assignDueDate || undefined }
      );
      return res.json();
    },
    onSuccess: (body: any) => {
      toast({
        title: "Assigned",
        description: `${body?.assigned ?? 0} attestation(s) created.`,
      });
      setAssignDoc(null);
      setAssignSelected(new Set());
      setAssignDueDate("");
      queryClient.invalidateQueries({
        queryKey: [`/api/labs/${activeLabId}/veritapolicy/pending-attestations`],
      });
    },
    onError: (err: any) =>
      toast({
        title: "Assign failed",
        description: String(err?.message || err),
        variant: "destructive",
      }),
  });

  const archiveMutation = useMutation({
    mutationFn: async (docId: number) => {
      const res = await apiRequest(
        "POST",
        `/api/labs/${activeLabId}/veritapolicy/documents/${docId}/archive`
      );
      return res.json();
    },
    onSuccess: () => {
      toast({
        title: "Document archived",
        description: "Removed from the active list. Signatures and audit trail are retained. Archived shows it, and restores it.",
      });
      queryClient.invalidateQueries({
        queryKey: [`/api/labs/${activeLabId}/veritapolicy/documents`],
      });
      queryClient.invalidateQueries({
        queryKey: [`/api/labs/${activeLabId}/veritapolicy/archived-documents`],
      });
    },
    onError: (err: any) =>
      toast({
        title: "Archive failed",
        description: String(err?.message || err),
        variant: "destructive",
      }),
  });

  // Completion modal
  const [attestTarget, setAttestTarget] = useState<PendingAttestation | null>(null);
  const [attestTypedName, setAttestTypedName] = useState("");
  const attestCred = useSignatureCredential("policy_attest");

  const openAttest = (p: PendingAttestation) => {
    setAttestTarget(p);
    setAttestTypedName(user?.name || "");
    attestCred.reset();
  };

  const attestCompleteMutation = useMutation({
    mutationFn: async () => {
      if (!attestTarget) throw new Error("No attestation");
      const res = await apiRequest(
        "POST",
        `/api/labs/${activeLabId}/veritapolicy/attestations/${attestTarget.attestation_id}/complete`,
        {
          typedSignature: attestTypedName.trim(),
          ...attestCred.body(),
        }
      );
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Attestation recorded" });
      setAttestTarget(null);
      setAttestTypedName("");
      attestCred.reset();
      queryClient.invalidateQueries({
        queryKey: [`/api/labs/${activeLabId}/veritapolicy/pending-attestations`],
      });
    },
    onError: (err: any) =>
      toast({
        title: "Attestation failed",
        description: String(err?.message || err),
        variant: "destructive",
      }),
  });

  // ── Phase 2.1: recall ──────────────────────────────────────────────────
  const recallMutation = useMutation({
    mutationFn: async (docId: number) => {
      const res = await apiRequest(
        "POST",
        `/api/labs/${activeLabId}/veritapolicy/documents/${docId}/recall`,
        {}
      );
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Recalled", description: "Document returned to draft." });
      invalidateAll();
      queryClient.invalidateQueries({
        queryKey: [`/api/labs/${activeLabId}/veritapolicy/pending-reviews`],
      });
    },
    onError: (err: any) =>
      toast({
        title: "Recall failed",
        description: String(err?.message || err),
        variant: "destructive",
      }),
  });

  // ── Phase 2.1: eligibility preview at submit time ─────────────────────
  const [eligibility, setEligibility] = useState<EligibilityPreview | null>(null);
  const [eligibilityLoading, setEligibilityLoading] = useState(false);

  // Refetch eligibility whenever the user picks a workflow in the submit dialog.
  const fetchEligibility = async (docId: number, workflowId: number) => {
    setEligibility(null);
    setEligibilityLoading(true);
    try {
      const token = localStorage.getItem("veritas_token") || "";
      const res = await fetch(
        `/api/labs/${activeLabId}/veritapolicy/documents/${docId}/eligibility?workflowId=${workflowId}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const body = await res.json();
      if (res.ok) setEligibility(body);
    } catch {
      // Non-fatal: warning just doesn't render.
    } finally {
      setEligibilityLoading(false);
    }
  };

  const renameMutation = useMutation({
    mutationFn: async () => {
      if (!renameDoc) throw new Error("No document");
      const res = await apiRequest(
        "PATCH",
        `/api/labs/${activeLabId}/veritapolicy/documents/${renameDoc.id}`,
        {
          title: renameTitle.trim(),
          description: renameDescription.trim() || null,
          manualId: renameManualId ? Number(renameManualId) : null,
          docNumber: renameDocNumber.trim(), // blank clears it
          docType: renameDocType === "__none__" ? null : renameDocType,
        }
      );
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Saved" });
      setRenameDoc(null);
      invalidateAll();
    },
    onError: (err: any) =>
      toast({
        title: "Save failed",
        description: String(err?.message || err),
        variant: "destructive",
      }),
  });

  const moveMutation = useMutation({
    mutationFn: async () => {
      if (!moveDoc) throw new Error("No document");
      const manualId =
        moveManualId === MOVE_UNASSIGNED ? null : Number(moveManualId);
      const res = await apiRequest(
        "PATCH",
        `/api/labs/${activeLabId}/veritapolicy/documents/${moveDoc.id}`,
        { manualId }
      );
      return res.json();
    },
    onSuccess: () => {
      const target =
        moveManualId === MOVE_UNASSIGNED
          ? "Unassigned"
          : manuals.find((m) => String(m.id) === moveManualId)?.name || "manual";
      toast({ title: "Moved", description: `Now filed under ${target}.` });
      setMoveDoc(null);
      invalidateAll();
    },
    onError: (err: any) =>
      toast({
        title: "Move failed",
        description: String(err?.message || err),
        variant: "destructive",
      }),
  });

  // ── View modal ──────────────────────────────────────────────────────────
  const [viewDoc, setViewDoc] = useState<PolicyDocument | null>(null);
  // ── Cross-policy links (#39): related policies on the viewed document ────
  const { data: linksData } = useQuery<{
    references: { link_id: number; document_id: number; title: string; status: string; note: string | null }[];
    referencedBy: { link_id: number; document_id: number; title: string; status: string }[];
    candidates: { id: number; title: string; status: string }[];
  }>({
    queryKey: [`/api/labs/${activeLabId}/veritapolicy/documents/${viewDoc?.id}/links`],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: !!activeLabId && !!viewDoc,
  });
  const [addLinkTargetId, setAddLinkTargetId] = useState<string>("");
  const invalidateLinks = () =>
    queryClient.invalidateQueries({ queryKey: [`/api/labs/${activeLabId}/veritapolicy/documents/${viewDoc?.id}/links`] });
  const addLinkMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/labs/${activeLabId}/veritapolicy/documents/${viewDoc?.id}/links`, { toDocumentId: Number(addLinkTargetId) });
      return res.json();
    },
    onSuccess: () => { setAddLinkTargetId(""); invalidateLinks(); toast({ title: "Linked" }); },
    onError: (e: any) => toast({ title: "Link failed", description: String(e?.message || e), variant: "destructive" }),
  });
  const removeLinkMutation = useMutation({
    mutationFn: async (linkId: number) => {
      const res = await apiRequest("DELETE", `/api/labs/${activeLabId}/veritapolicy/documents/${viewDoc?.id}/links/${linkId}`);
      return res.json();
    },
    onSuccess: () => { invalidateLinks(); toast({ title: "Link removed" }); },
    onError: (e: any) => toast({ title: "Remove failed", description: String(e?.message || e), variant: "destructive" }),
  });

  // ── Customizable reminder email templates (#39) ─────────────────────────
  const REMINDER_TYPE_LABELS: Record<string, string> = {
    "30_day_warning": "30-day warning", overdue: "Overdue", final: "Final notice",
  };
  const [emailTemplatesOpen, setEmailTemplatesOpen] = useState(false);
  const [editTemplates, setEditTemplates] = useState<Record<string, { subject: string; body_html: string }>>({});
  const { data: emailTemplatesData } = useQuery<{
    templates: { reminder_type: string; subject: string; body_html: string; is_custom: boolean; default_subject: string; default_body_html: string }[];
    mergeFields: string[];
  }>({
    queryKey: [`/api/labs/${activeLabId}/veritapolicy/email-templates`],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: !!activeLabId && emailTemplatesOpen,
  });
  useEffect(() => {
    if (emailTemplatesData?.templates) {
      const m: Record<string, { subject: string; body_html: string }> = {};
      for (const t of emailTemplatesData.templates) m[t.reminder_type] = { subject: t.subject, body_html: t.body_html };
      setEditTemplates(m);
    }
  }, [emailTemplatesData]);
  const invalidateTemplates = () => queryClient.invalidateQueries({ queryKey: [`/api/labs/${activeLabId}/veritapolicy/email-templates`] });
  const saveTemplateMutation = useMutation({
    mutationFn: async (rt: string) => {
      const t = editTemplates[rt];
      const res = await apiRequest("PUT", `/api/labs/${activeLabId}/veritapolicy/email-templates/${rt}`, { subject: t.subject, body_html: t.body_html });
      return res.json();
    },
    onSuccess: () => { invalidateTemplates(); toast({ title: "Template saved" }); },
    onError: (e: any) => toast({ title: "Save failed", description: String(e?.message || e), variant: "destructive" }),
  });
  const resetTemplateMutation = useMutation({
    mutationFn: async (rt: string) => {
      const res = await apiRequest("DELETE", `/api/labs/${activeLabId}/veritapolicy/email-templates/${rt}`);
      return res.json();
    },
    onSuccess: () => { invalidateTemplates(); toast({ title: "Reset to default" }); },
    onError: (e: any) => toast({ title: "Reset failed", description: String(e?.message || e), variant: "destructive" }),
  });
  const [viewLoading, setViewLoading] = useState(false);
  const [viewHtml, setViewHtml] = useState<string>("");
  const [viewPdfUrl, setViewPdfUrl] = useState<string>("");
  const [viewIsImage, setViewIsImage] = useState(false);
  const [viewTampered, setViewTampered] = useState(false);
  const [viewSignoffs, setViewSignoffs] = useState<any[]>([]);
  const [downloadingSigReport, setDownloadingSigReport] = useState(false);

  // Wave A2.2: Full audit trail dialog state (lazy-loaded when opened).
  const [auditTrailOpen, setAuditTrailOpen] = useState(false);
  const [auditTrailEvents, setAuditTrailEvents] = useState<any[] | null>(null);
  const [auditTrailLoading, setAuditTrailLoading] = useState(false);
  const [auditTrailErr, setAuditTrailErr] = useState<string | null>(null);
  const openAuditTrail = async () => {
    if (!viewDoc || !activeLabId) return;
    setAuditTrailOpen(true);
    setAuditTrailEvents(null);
    setAuditTrailErr(null);
    setAuditTrailLoading(true);
    try {
      const token = localStorage.getItem("veritas_token") || "";
      const r = await fetch(`/api/labs/${activeLabId}/veritapolicy/documents/${viewDoc.id}/audit-trail`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = await r.json();
      if (!r.ok) throw new Error(body?.error || `Failed (${r.status})`);
      setAuditTrailEvents(body.events || []);
    } catch (e: any) {
      setAuditTrailErr(e?.message || "Failed to load");
    } finally {
      setAuditTrailLoading(false);
    }
  };
  const closeAuditTrail = () => {
    setAuditTrailOpen(false);
    setAuditTrailEvents(null);
    setAuditTrailErr(null);
  };

  // Show a file in the viewer: the document itself, or one of its earlier versions.
  // PDF and images come back as the file itself; every other format (Word, HTML, Excel, text) as JSON
  // with HTML. Decide by the response type, not the stored format (2026-10-16: more file types).
  const loadIntoViewer = async (path: string) => {
    setViewHtml("");
    setViewPdfUrl((u) => { if (u) URL.revokeObjectURL(u); return ""; });
    setViewIsImage(false);
    setViewTampered(false);
    setViewLoading(true);
    try {
      const token = localStorage.getItem("veritas_token") || "";
      const res = await fetch(`/api/labs/${activeLabId}/veritapolicy/documents/${path}`, { headers: { Authorization: `Bearer ${token}` } });
      const ctype = res.headers.get("Content-Type") || "";
      if (!ctype.includes("application/json")) {
        if (!res.ok) throw new Error("Render failed");
        if (res.headers.get("X-VeritaPolicy-Tamper") === "yes") setViewTampered(true);
        const blob = await res.blob();
        setViewIsImage(ctype.startsWith("image/"));
        setViewPdfUrl(objectUrlFor(blob));
      } else {
        const body = await res.json();
        if (!res.ok) throw new Error(body?.error || "Render failed");
        setViewHtml(body.html || "");
        if (body.tampered) setViewTampered(true);
      }
    } finally {
      setViewLoading(false);
    }
  };
  const viewFailed = (err: any) => toast({ title: "View failed", description: String(err?.message || err), variant: "destructive" });

  // An earlier version, read-only, in the same viewer (B13). The banner says what it is and leads back.
  const openVersion = async (v: PolicyVersionRow) => {
    if (!viewDoc) return;
    if (v.standing === "current") return backToCurrent();
    const was = viewVersion;
    setViewVersion(v);
    try {
      await loadIntoViewer(`${viewDoc.id}/versions/${v.id}/render`);
    } catch (err: any) {
      viewFailed(err);
      setViewVersion(was);
    }
  };
  const backToCurrent = async () => {
    if (!viewDoc) return;
    setViewVersion(null);
    try { await loadIntoViewer(`${viewDoc.id}/render`); } catch (err: any) { viewFailed(err); }
  };

  const openView = async (doc: PolicyDocument, archived = false) => {
    setViewDoc(doc);
    setViewArchived(archived);
    setViewVersion(null);
    setViewCanOpenVersions(false);
    setViewSignoffs([]);
    setViewVersions([]);
    setViewCarried(null);
    setViewShared({});
    try {
      const token = localStorage.getItem("veritas_token") || "";
      // Fire-and-forget signoff history so the audit trail renders alongside.
      fetch(`/api/labs/${activeLabId}/veritapolicy/documents/${doc.id}/signoffs`, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then((r) => r.json())
        .then((body) => setViewSignoffs(body?.signoffs || []))
        .catch(() => {});
      // Fire-and-forget version history.
      fetch(`/api/labs/${activeLabId}/veritapolicy/documents/${doc.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then((r) => r.json())
        .then((body) => {
          setViewVersions(body?.versions || []);
          setViewCanOpenVersions(body?.can_open_versions === true);
          setViewCarried(body?.carried || null);
          setViewShared({ system_document: body?.system_document, addenda: body?.addenda, addendum_to: body?.addendum_to });
        })
        .catch(() => {});
      await loadIntoViewer(`${doc.id}/render`);
    } catch (err: any) {
      viewFailed(err);
      setViewDoc(null);
    }
  };

  const closeView = () => {
    if (viewPdfUrl) URL.revokeObjectURL(viewPdfUrl);
    setViewDoc(null);
    setViewHtml("");
    setViewPdfUrl("");
    setViewIsImage(false);
    setViewTampered(false);
    setViewSignoffs([]);
    setViewVersions([]);
    setViewCarried(null);
    setViewShared({});
    setViewVersion(null);
    setViewArchived(false);
  };

  // ── Download ────────────────────────────────────────────────────────────
  const downloadDoc = async (doc: PolicyDocument) => {
    try {
      const token = localStorage.getItem("veritas_token") || "";
      const res = await fetch(
        `/api/labs/${activeLabId}/veritapolicy/documents/${doc.id}/download`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!res.ok) throw new Error("Download failed");
      if (res.headers.get("X-VeritaPolicy-Tamper") === "yes") {
        toast({
          title: "Tamper warning",
          description:
            "This file does not match the hash captured at upload time. Investigate before using.",
          variant: "destructive",
        });
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${doc.title.replace(/[^A-Za-z0-9_-]+/g, "_")}.${doc.current_file_format || "bin"}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err: any) {
      toast({
        title: "Download failed",
        description: String(err?.message || err),
        variant: "destructive",
      });
    }
  };

  // ── LHF-7: combined signature report (director sign-off + full attestation
  // roster + kiosk staff signatures) as one surveyor-ready Excel workbook. ──
  const downloadSignatureReport = async (doc: PolicyDocument) => {
    setDownloadingSigReport(true);
    try {
      const token = localStorage.getItem("veritas_token") || "";
      const res = await fetch(
        `/api/labs/${activeLabId}/veritapolicy/documents/${doc.id}/signature-report.xlsx`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!res.ok) throw new Error(`Signature report failed (HTTP ${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const date = labTodayIso();
      a.download = `VeritaDC_Signature_Report_${doc.title.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 40)}_${date}.xlsx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err: any) {
      toast({
        title: "Signature report failed",
        description: String(err?.message || err),
        variant: "destructive",
      });
    } finally {
      setDownloadingSigReport(false);
    }
  };

  // While an earlier version is on screen, only its own signatures show beside it.
  const shownSignoffs = viewVersion ? viewSignoffs.filter((s: any) => s.version_id === viewVersion.id) : viewSignoffs;

  // ── Group documents by manual for display ──────────────────────────────
  const filteredDocs = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    if (q.length < 2) return documents;
    return documents.filter((d) => {
      return (
        d.title.toLowerCase().includes(q) ||
        (d.description || "").toLowerCase().includes(q) ||
        (d.manual_path || d.manual_name || "").toLowerCase().includes(q) ||
        (d.doc_number || "").toLowerCase().includes(q)
      );
    });
  }, [documents, searchQ]);

  // Grouped by manual id in tree order, each group named by its full path. Keyed by id, not name: two
  // sub-manuals can share a name ("Equipment" under two departments). A document whose manual is no
  // longer listed (archived) still shows, under that manual's name after the tree, never hidden.
  const grouped = useMemo(() => {
    const byManual = new Map<string, PolicyDocument[]>();
    filteredDocs.forEach((doc) => {
      const key = doc.manual_id != null ? String(doc.manual_id) : "unassigned";
      if (!byManual.has(key)) byManual.set(key, []);
      byManual.get(key)!.push(doc);
    });
    const groups: { key: string; manualName: string; depth: number; docs: PolicyDocument[] }[] = [];
    for (const m of manuals) {
      const docs = byManual.get(String(m.id));
      if (docs) groups.push({ key: String(m.id), manualName: m.path || m.name, depth: m.depth || 0, docs });
      byManual.delete(String(m.id));
    }
    const unassigned = byManual.get("unassigned");
    byManual.delete("unassigned");
    for (const [key, docs] of byManual) {
      groups.push({ key, manualName: docs[0].manual_path || docs[0].manual_name || "Manual", depth: 0, docs });
    }
    if (unassigned) groups.push({ key: "unassigned", manualName: "Unassigned", depth: 0, docs: unassigned });
    return groups;
    // Depend on filteredDocs (which itself tracks documents + searchQ) so the
    // grouped table re-filters as the user types; [documents, manuals] alone
    // left `grouped` stale and the search box did nothing.
  }, [filteredDocs, manuals]);

  if (!activeLabId) {
    return (
      <div className="max-w-4xl mx-auto p-6">
        <Card>
          <CardContent className="p-6">
            Pick a lab from the lab switcher to manage policies.
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto p-6 space-y-6">
      <VeritaPolicyTabs active="my-policies" />
      {/* Title above the actions: the row of eight buttons no longer fits beside the title at desktop widths. */}
      <div className="flex flex-col gap-3">
        <div>
          <h1 className="text-2xl font-bold">My Documents</h1>
          <p className="text-sm text-muted-foreground">
            {staffOwnDocs ? (
              <>
                The documents assigned to you. You sign them under{" "}
                <Link href={`/labs/${activeLabId}/my-signoffs`}><a className="underline" data-testid="staff-docs-signoffs-link">My sign-offs</a></Link>.
              </>
            ) : (
              <>
                Upload your lab policies and procedures, organize them by manual,
                route each one through review and approval with electronic
                signature, and assign read-and-sign to your staff.
              </>
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button hidden={labWideReadOnly}
            variant="outline"
            onClick={() => setReadSign({ type: "lab", id: null, name: "All documents in this lab" })}
            title="Assign documents and manuals to groups, named people or everyone, and see who still owes a signature"
            data-testid="readsign-open"
          >
            <Users size={14} className="mr-1.5" /> Read-and-sign
          </Button>
          <Button hidden={isReadOnly} variant="outline" onClick={() => openNewManual()}>
            <FolderPlus size={14} className="mr-1.5" /> New Manual
          </Button>
          <Button hidden={isReadOnly}
            variant="outline"
            disabled={manuals.length === 0}
            onClick={() => setManualsOpen(true)}
            title="See every manual and sub-manual, add a sub-manual, or move a manual"
            data-testid="manuals-open"
          >
            <FolderInput size={14} className="mr-1.5" /> Manuals
          </Button>
          <Button hidden={labWideReadOnly}
            variant="outline"
            onClick={() => setDocTypesOpen(true)}
            title="Set, for each document type, whether it needs periodic review and staff read-and-sign"
            data-testid="doc-types-open"
          >
            <FileText size={14} className="mr-1.5" /> Document types
          </Button>
          <Button hidden={isReadOnly}
            variant="outline"
            disabled={manuals.length === 0}
            onClick={() => {
              { const first = manuals.find((m) => !outsideManuals(m.id)); setApproverManualId(first ? String(first.id) : ""); }
              setApproversOpen(true);
            }}
            title="Designate who approves documents in a specific manual (department)"
            data-testid="approvers-open"
          >
            <ShieldCheck size={14} className="mr-1.5" /> Manual approvers
          </Button>
          <Button hidden={labWideReadOnly}
            variant="outline"
            disabled={workflows.length === 0}
            onClick={() => setStepsOpen(true)}
            title="The steps a document goes through before it is approved, and who signs each one"
            data-testid="approval-steps-button"
          >
            <CheckCircle2 size={14} className="mr-1.5" /> Approval routes
          </Button>
          <Button hidden={labWideReadOnly}
            variant="outline"
            onClick={() => setEmailTemplatesOpen(true)}
            title="Turn on email notices, and customize the automated document review-reminder emails"
            data-testid="reminder-emails-open"
          >
            <MessageSquare size={14} className="mr-1.5" /> Reminder emails
          </Button>
          <Button hidden={labWideReadOnly}
            variant="outline"
            onClick={() => setDelegationsOpen(true)}
            title="Temporarily delegate approval authority when a reviewer is out"
          >
            <Users size={14} className="mr-1.5" /> Delegations
          </Button>
          <Button hidden={isReadOnly}
            variant="outline"
            onClick={() => setArchivedOpen(true)}
            title="See archived documents, open one, or restore it"
            data-testid="archived-open"
          >
            <Archive size={14} className="mr-1.5" /> Archived
          </Button>
          <Button hidden={isReadOnly} onClick={() => setUploadOpen(true)}>
            <Upload size={14} className="mr-1.5" /> Upload Document
          </Button>
        </div>
      </div>

      {documents.length > 0 && (
        <div>
          <Input
            placeholder="Search documents by title, number, description, or manual..."
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            className="max-w-md"
          />
        </div>
      )}

      {staffOwnDocs && activeLabId && <StaffDocumentLookup labId={activeLabId} onView={(d) => openView(d)} />}

      {!staffOwnDocs && activeLabId && (membership?.organizationId != null || documents.some((d) => d.system_document)) && !membership?.isRepository && (
        <SystemDocumentsNotice
          labId={activeLabId}
          canEdit={!labWideReadOnly}
          fmtDate={fmtDate}
          onView={(id) => { const d = documents.find((x) => x.id === id); if (d) openView(d); }}
        />
      )}

      {!staffOwnDocs && dueSoonDocs.length > 0 && (
        <Card className="border-amber-300 bg-amber-50/30 dark:border-amber-700">
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <Clock size={16} className="text-amber-700 dark:text-amber-400" />
              Policies due for review ({dueSoonDocs.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-1.5 text-sm">
              {dueSoonDocs.map((d) => {
                const days = daysUntil(d.next_review_date);
                const state = reviewStateLabel(days);
                return (
                  <li key={d.id} className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <span className="font-medium">{d.title}</span>
                      {d.manual_name && (
                        <span className="ml-2 text-xs text-muted-foreground">
                          in {d.manual_path || d.manual_name}
                        </span>
                      )}
                      <div className="text-xs">
                        next review {d.month_only_from ? monthOnlyDate(d.next_review_date, d.month_only_from, d.prior_system_hidden) : fmtDate(d.next_review_date)}{" "}
                        {state && <span className={state.cls}>· {state.label}</span>}
                      </div>
                    </div>
                    <div className="flex gap-1.5 shrink-0">
                      <Button size="sm" variant="outline" onClick={() => openView(d)}>
                        <Eye size={12} className="mr-1" /> View
                      </Button>
                      <Button hidden={isReadOnly || outsideManuals(d.manual_id)} size="sm" onClick={() => openRecertify(d)}>
                        <ShieldCheck size={12} className="mr-1" /> Confirm Still Current
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      )}

      {pendingAttestations.length > 0 && (
        <Card className="border-sky-300 bg-sky-50/40 dark:border-sky-700">
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <FileText size={16} className="text-sky-700 dark:text-sky-400" />
              Pending my attestations ({pendingAttestations.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-1.5 text-sm">
              {pendingAttestations.map((p) => (
                <li
                  key={p.attestation_id}
                  className="flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <span className="font-medium">{p.title}</span>
                    {p.manual_name && (
                      <span className="ml-2 text-xs text-muted-foreground">
                        in {p.manual_path || p.manual_name}
                      </span>
                    )}
                    <div className="text-xs text-muted-foreground">
                      assigned {fmtDate(p.assigned_at)}
                      {p.due_date && <> · due {fmtDate(p.due_date)}</>}
                      {p.is_stale_version && (
                        <span className="ml-2 text-amber-700 dark:text-amber-400">
                          (a newer version is now current; this attestation is stale)
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex gap-1.5 shrink-0">
                    {(() => {
                      const doc = documents.find((d) => d.id === p.document_id);
                      return doc ? (
                        <Button size="sm" variant="outline" onClick={() => openView(doc)}>
                          <Eye size={12} className="mr-1" /> View
                        </Button>
                      ) : null;
                    })()}
                    <Button size="sm" onClick={() => openAttest(p)}>
                      <CheckCircle2 size={12} className="mr-1" /> Attest
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {pendingReviews.length > 0 && (
        <Card className="border-amber-300 bg-amber-50/40 dark:border-amber-700">
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <ShieldCheck size={16} className="text-amber-700 dark:text-amber-400" />
              Pending my review ({pendingReviews.length})
              {reviewableHere.length > 1 && (
                <Button size="sm" variant="outline" className="ml-auto h-7 text-xs font-normal" onClick={() => setBulkItems(reviewableHere)} data-testid="bulk-open">
                  <CheckCircle2 size={12} className="mr-1" /> Approve several
                </Button>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-1.5 text-sm">
              {pendingReviews.map((p) => {
                const doc = documents.find((d) => d.id === p.document_id);
                return (
                  <li
                    key={p.document_id}
                    className="flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <span className="font-medium">{p.title}</span>
                      <span className="ml-2 text-xs text-muted-foreground">
                        step {p.step_order} of {p.total_steps}: {p.step_name}
                      </span>
                    </div>
                    {doc && (
                      <div className="flex gap-1.5 shrink-0">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openView(doc)}
                        >
                          <Eye size={12} className="mr-1" /> View
                        </Button>
                        <Button
                          hidden={outsideManuals(doc.manual_id)}
                          size="sm"
                          onClick={() => openSign(doc, "approved")}
                        >
                          <CheckCircle2 size={12} className="mr-1" /> Approve
                        </Button>
                        <Button
                          hidden={outsideManuals(doc.manual_id)}
                          size="sm"
                          variant="outline"
                          className="text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300"
                          onClick={() => openSign(doc, "rejected")}
                        >
                          <XCircle size={12} className="mr-1" /> Reject
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      )}

      {docsLoading ? (
        <Card>
          <CardContent className="p-6 flex items-center gap-2 text-muted-foreground">
            <Loader2 className="animate-spin" size={14} /> Loading...
          </CardContent>
        </Card>
      ) : documents.length === 0 ? (
        <Card>
          <CardContent className="p-6">
            <div className="text-center space-y-3">
              <FileText
                size={32}
                className="mx-auto text-muted-foreground"
              />
              <div className="font-medium" data-testid="documents-empty">{staffOwnDocs ? "No documents are assigned to you right now" : "No policies uploaded yet"}</div>
              <div className="text-sm text-muted-foreground">
                {staffOwnDocs
                  ? "If you expected some, ask your supervisor. You can still look up an approved document above."
                  : "Click Upload Document to add a Word, PDF, Excel, image or text file."}
              </div>
              <Button hidden={isReadOnly} onClick={() => setUploadOpen(true)}>
                <Upload size={14} className="mr-1.5" /> Upload Document
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        grouped.map(({ key, manualName, depth, docs }) => (
          <Card key={key} data-testid="manual-group" style={{ marginLeft: Math.min(depth, 6) * 16 }}>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                {/* Sub-manuals show their parents first, muted: "Parent › Child". */}
                {manualName.includes(MANUAL_PATH_SEPARATOR) ? (
                  <>
                    <span className="font-normal text-muted-foreground">
                      {manualName.slice(0, manualName.lastIndexOf(MANUAL_PATH_SEPARATOR) + MANUAL_PATH_SEPARATOR.length)}
                    </span>
                    {manualName.slice(manualName.lastIndexOf(MANUAL_PATH_SEPARATOR) + MANUAL_PATH_SEPARATOR.length)}
                  </>
                ) : (
                  manualName
                )}
                <span className="ml-2 text-xs font-normal text-muted-foreground">
                  ({docs.length} {docs.length === 1 ? "document" : "documents"})
                </span>
                {key !== "unassigned" && !staffOwnDocs && manuals.some((m) => String(m.id) === key) && (
                  <Button hidden={isReadOnly || outsideManuals(Number(key))}
                    size="sm"
                    variant="outline"
                    className="ml-3 h-7 text-xs font-normal align-middle"
                    onClick={() => setReadSign({ type: "manual", id: Number(key), name: manualName })}
                    title="Assign this manual and its sub-manuals for read-and-sign"
                    data-testid={`manual-readsign-${key}`}
                  >
                    <Users size={12} className="mr-1" /> Read-and-sign
                  </Button>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="overflow-auto max-h-[70vh]">
                <table className="w-full text-sm">
                  <thead className="[&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-muted">
                    <tr className="border-b text-left text-xs uppercase text-muted-foreground">
                      <th className="py-2 pr-3">Title</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 pr-3">Format</th>
                      <th className="py-2 pr-3">Updated</th>
                      <th className="py-2 pr-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {docs.map((doc) => (
                      <tr
                        key={doc.id}
                        className="border-b last:border-b-0"
                      >
                        <td className="py-2 pr-3">
                          <div className="font-medium">
                            {doc.doc_number && (
                              <span className="mr-2 font-mono text-xs text-muted-foreground" data-testid="doc-number">{doc.doc_number}</span>
                            )}
                            {doc.title}
                          </div>
                          {doc.doc_type && (
                            <div className="text-[11px] text-muted-foreground" data-testid="doc-type">
                              {docTypeLabel(doc.doc_type)}
                              {typeRule(doc.doc_type) && !typeRule(doc.doc_type)!.requires_periodic_review && " · no periodic review"}
                              {typeRule(doc.doc_type) && !typeRule(doc.doc_type)!.requires_read_and_sign && " · no read-and-sign"}
                            </div>
                          )}
                          {doc.description && (
                            <div className="text-xs text-muted-foreground">
                              {doc.description}
                            </div>
                          )}
                          {doc.system_document && <SystemDocumentChip mark={doc.system_document} />}
                          {doc.addendum_to && <div className="text-[11px] text-muted-foreground" data-testid="addendum-chip">Site addendum to {doc.addendum_to.title}</div>}
                          {!!mastersData?.documents?.[doc.id] && (
                            <div className="text-[11px] text-muted-foreground" data-testid={`sent-chip-${doc.id}`}>
                              Sent to {mastersData.documents[doc.id].sent} {mastersData.documents[doc.id].sent === 1 ? "laboratory" : "laboratories"}: {mastersData.documents[doc.id].approved} approved this version, {mastersData.documents[doc.id].waiting} waiting
                            </div>
                          )}
                        </td>
                        <td className="py-2 pr-3">
                          <StatusBadge status={doc.status} />
                          {doc.status === "in_review" && doc.pending_step_name && (
                            <div className="text-[10px] text-amber-800 mt-1 leading-tight dark:text-amber-300">
                              Step {doc.pending_step_order} of {doc.pending_total_steps}:{" "}
                              <span className="font-medium">{doc.pending_step_name}</span>
                              <div className="text-[10px] text-muted-foreground">
                                awaiting{" "}
                                {doc.pending_step_who
                                  || doc.pending_step_role?.replace(/_/g, " ")
                                  || "reviewer"}
                              </div>
                            </div>
                          )}
                          {doc.status === "approved" && doc.next_review_date && (() => {
                            const days = daysUntil(doc.next_review_date);
                            const state = reviewStateLabel(days);
                            return (
                              <div className="text-[10px] mt-1 leading-tight">
                                <span className="text-muted-foreground">next review </span>
                                <span>{doc.month_only_from ? monthOnlyDate(doc.next_review_date, doc.month_only_from, doc.prior_system_hidden) : fmtDate(doc.next_review_date)}</span>
                                {state && <span className={`ml-1 ${state.cls}`}>· {state.label}</span>}
                              </div>
                            );
                          })()}
                          {doc.status === "approved" && doc.current_without_approval_line && (
                            <div className="text-[10px] mt-1 leading-tight text-muted-foreground" data-testid={`doc-no-approval-line-${doc.id}`}>
                              {doc.current_without_approval_line}
                            </div>
                          )}
                          {!!doc.carried_over && (
                            <div className="text-[10px] mt-1 leading-tight text-muted-foreground" data-testid="carried-over-chip">
                              effective {doc.month_only_from ? monthOnlyDate(doc.effective_date, doc.month_only_from, doc.prior_system_hidden) : fmtDate(doc.effective_date)} · carried over
                            </div>
                          )}
                          {/* The editor's list: who this document goes to. The Staff login's list: where they stand. */}
                          {!staffOwnDocs && doc.status === "approved" && doc.read_sign_targets && (typeRule(doc.doc_type)?.requires_read_and_sign !== false) && (
                            <div className="text-[10px] mt-1 leading-tight text-muted-foreground" data-testid="doc-read-sign-targets">
                              {doc.read_sign_targets.length ? `read-and-sign: ${doc.read_sign_targets.join(", ")}` : "read-and-sign: nobody yet"}
                            </div>
                          )}
                          {staffOwnDocs && doc.my_read_sign === "signed" && <div className="text-[10px] mt-1 leading-tight text-green-800 dark:text-green-300" data-testid="doc-my-status">{doc.my_prior_system ? `You signed v${doc.my_prior_system.version} in ${shownPriorSystem(doc.my_prior_system.system, doc.my_prior_system.prior_system_hidden)} on ${doc.my_prior_system.signed_on}` : "You signed this version"}</div>}
                          {staffOwnDocs && doc.my_read_sign === "to_sign" && <div className="text-[10px] mt-1 leading-tight text-amber-800 dark:text-amber-300" data-testid="doc-my-status">Needs your signature</div>}
                        </td>
                        <td className="py-2 pr-3 text-xs uppercase font-mono text-muted-foreground">
                          {doc.current_file_format || "-"}
                          {doc.current_version_number != null && (
                            <span className={`ml-1 text-[10px]${isUnstatedVersionLabel(doc.current_version_label) ? " normal-case font-sans" : ""}`} data-testid={`doc-version-${doc.id}`}>
                              {doc.current_version_label ? vLabel(doc.current_version_label) : `v${doc.current_version_number}`}
                            </span>
                          )}
                        </td>
                        <td className="py-2 pr-3 text-muted-foreground">
                          {/* A carried-over document's Updated is its last approval or review, stored as a bare date at load: month
                              only when its prior system gave month and year (PolicyStat); any later change has a time and reads as usual. */}
                          {doc.month_only_from && /^\d{4}-\d{2}-\d{2}$/.test(String(doc.updated_at)) ? monthOnlyDate(doc.updated_at, doc.month_only_from, doc.prior_system_hidden) : fmtDate(doc.updated_at)}
                        </td>
                        <td className="py-2 pr-3 text-right space-x-1">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => openView(doc)}
                          >
                            <Eye size={12} className="mr-1" /> View
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => downloadDoc(doc)}
                            data-fn="export"
                          >
                            <Download size={12} className="mr-1" /> Download
                          </Button>
                          <Button hidden={isReadOnly || outsideManuals(doc.manual_id)}
                            size="sm"
                            variant="ghost"
                            className="text-amber-700 hover:text-amber-800 dark:text-amber-400 dark:hover:text-amber-300"
                            title="Archive (retire from the active list)"
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Archive "${doc.title}"? It will be removed from the active list. Its signatures and audit trail are kept.`
                                )
                              ) {
                                archiveMutation.mutate(doc.id);
                              }
                            }}
                            data-fn="delete"
                          >
                            <Archive size={12} />
                          </Button>
                          <Button hidden={isReadOnly || outsideManuals(doc.manual_id)}
                            size="sm"
                            variant="ghost"
                            onClick={() => openMove(doc)}
                            title="Move to a different manual"
                          >
                            <FolderInput size={12} />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setNotesDoc(doc)}
                            title="Notes and discussion for this document"
                            data-testid={`btn-notes-${doc.id}`}
                          >
                            <MessageSquare size={12} className={doc.note_count ? "mr-1" : ""} />
                            {doc.note_count ? doc.note_count : ""}
                          </Button>
                          {doc.status === "draft" && (
                            <>
                              {typeRule(doc.doc_type)?.requires_approval === false && !doc.system_document && (
                                <Button hidden={isReadOnly || outsideManuals(doc.manual_id)}
                                  size="sm"
                                  onClick={() => makeCurrent(doc)}
                                  disabled={makingCurrentId === doc.id}
                                  title={`${typeRule(doc.doc_type)!.label} needs no approval in this lab`}
                                  data-testid={`btn-make-current-${doc.id}`}
                                >
                                  {makingCurrentId === doc.id ? <Loader2 className="animate-spin mr-1" size={12} /> : <CheckCircle2 size={12} className="mr-1" />} Make current
                                </Button>
                              )}
                              <Button hidden={isReadOnly || outsideManuals(doc.manual_id)}
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  setSubmitDoc(doc);
                                  const def = workflows.find((w) => w.is_default) || workflows[0];
                                  const wfId = def ? String(def.id) : "";
                                  setSubmitWorkflowId(wfId);
                                  if (def) fetchEligibility(doc.id, def.id);
                                }}
                              >
                                <Send size={12} className="mr-1" /> Submit
                              </Button>
                              <Button hidden={isReadOnly || outsideManuals(doc.manual_id)}
                                size="sm"
                                variant="ghost"
                                onClick={() => openRename(doc)}
                                title="Rename / edit metadata"
                              >
                                <Pencil size={12} />
                              </Button>
                            </>
                          )}
                          {sendsSystemDocuments && doc.current_version_id != null && (
                            <Button
                              hidden={outsideManuals(doc.manual_id)}
                              size="sm"
                              variant="outline"
                              onClick={() => setSendDocId(doc.id)}
                              title="Send the approved version to laboratories of your system"
                              data-testid={`send-${doc.id}`}
                            >
                              <Send size={12} className="mr-1" /> Send to laboratories
                            </Button>
                          )}
                          {doc.owner_user_id === user?.id && !["following", "retired"].includes(doc.system_document?.state ?? "") && (
                            <Button hidden={isReadOnly || outsideManuals(doc.manual_id)}
                              size="sm"
                              variant="ghost"
                              onClick={() => openNewVersion(doc)}
                              title="Upload a new version"
                            >
                              <Upload size={12} />
                            </Button>
                          )}
                          {doc.status === "approved" && !["following", "retired"].includes(doc.system_document?.state ?? "") && (
                            <Button hidden={isReadOnly || outsideManuals(doc.manual_id)}
                              size="sm"
                              variant="ghost"
                              onClick={() => setClericalDoc(doc)}
                              title="Clerical correction: fix a typo or formatting in the approved version; the medical director or designee signs it once"
                              aria-label="Clerical correction"
                              data-testid={`clerical-${doc.id}`}
                            >
                              <SpellCheck2 size={12} />
                            </Button>
                          )}
                          {doc.status === "in_review" &&
                            pendingReviews.some((p) => p.document_id === doc.id) && (
                              <>
                                <Button
                                  hidden={outsideManuals(doc.manual_id)}
                                  size="sm"
                                  variant="default"
                                  onClick={() => openSign(doc, "approved")}
                                >
                                  <CheckCircle2 size={12} className="mr-1" /> Approve
                                </Button>
                                <Button
                                  hidden={outsideManuals(doc.manual_id)}
                                  size="sm"
                                  variant="outline"
                                  className="text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300"
                                  onClick={() => openSign(doc, "rejected")}
                                >
                                  <XCircle size={12} className="mr-1" /> Reject
                                </Button>
                              </>
                            )}
                          {doc.status === "in_review" &&
                            doc.owner_user_id === user?.id && (
                              <Button hidden={isReadOnly || outsideManuals(doc.manual_id)}
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  if (
                                    confirm(
                                      `Recall "${doc.title}" from review and return it to draft?`
                                    )
                                  ) {
                                    recallMutation.mutate(doc.id);
                                  }
                                }}
                                disabled={recallMutation.isPending}
                                title="Pull back from review and return to draft"
                              >
                                Recall
                              </Button>
                            )}
                          {doc.status === "approved" && (
                            <>
                              <Button hidden={isReadOnly || outsideManuals(doc.manual_id)}
                                size="sm"
                                variant="outline"
                                onClick={() => setReadSign({ type: "document", id: doc.id, name: doc.title, doc })}
                                title="Assign this document for read-and-sign to groups, named people or everyone"
                                data-testid="doc-readsign-button"
                              >
                                <ShieldCheck size={12} className="mr-1" /> Assign
                              </Button>
                              <Button
                                hidden={staffOwnDocs}
                                size="sm"
                                variant="outline"
                                onClick={() => setTrackerDoc(doc)}
                                title="See who was assigned, who opened it, and who attested"
                                data-testid="tracker-button"
                              >
                                <Users size={12} className="mr-1" /> Tracker
                              </Button>
                              <Button hidden={isReadOnly || outsideManuals(doc.manual_id)}
                                size="sm"
                                variant="outline"
                                onClick={() => openRecertify(doc)}
                                title="Confirm this document is still current; advances next review date"
                              >
                                Recertify
                              </Button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        ))
      )}


      {/* ── Upload modal ──────────────────────────────────────────────── */}
      <Dialog
        open={uploadOpen}
        onOpenChange={(open) => {
          if (!open) {
            setUploadOpen(false);
            resetUpload();
          }
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Upload a document</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs" data-testid="upload-blank-forms">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>Need a blank paper form? Rapid on-site evaluation (ROSE) is ready to use, with your lab's name on it.</span>
                <Button type="button" size="sm" variant="outline" onClick={fillRoseBlankForm} disabled={loadingBlankForm} data-testid="upload-rose-form">
                  {loadingBlankForm ? "Building..." : "Use the blank ROSE form"}
                </Button>
              </div>
            </div>
            <div>
              <Label className="text-xs">File (Word, PDF, HTML, Excel, PNG/JPG image or text; up to 25 MB)</Label>
              <Input
                type="file"
                accept=".docx,.pdf,.html,.htm,.xlsx,.xls,.png,.jpg,.jpeg,.txt"
                onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
              />
              {uploadFile && (
                <div className="text-xs text-muted-foreground mt-1">
                  {uploadFile.name} ({Math.round(uploadFile.size / 1024)} KB)
                </div>
              )}
            </div>
            <div>
              <Label className="text-xs">
                Title (leave blank to auto-extract from the document)
              </Label>
              <Input
                value={uploadTitle}
                onChange={(e) => setUploadTitle(e.target.value)}
                placeholder="e.g., Specimen Rejection Criteria"
              />
            </div>
            <div>
              <Label className="text-xs">Document number (optional, your lab's own, e.g. HH122)</Label>
              <Input
                value={uploadDocNumber}
                onChange={(e) => setUploadDocNumber(e.target.value)}
                maxLength={60}
                data-testid="upload-doc-number"
              />
            </div>
            <div>
              <Label className="text-xs">Document type (optional)</Label>
              <Select value={uploadDocType} onValueChange={setUploadDocType}>
                <SelectTrigger data-testid="upload-doc-type">
                  <SelectValue placeholder="No type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_TYPE}>No type</SelectItem>
                  {POLICY_DOC_TYPES.map((t) => (
                    <SelectItem key={t.key} value={t.key}>{t.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Description (optional)</Label>
              <Textarea
                value={uploadDescription}
                onChange={(e) => setUploadDescription(e.target.value)}
                rows={2}
                placeholder="One sentence about what this document covers."
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Manual</Label>
                <Select value={uploadManualId} onValueChange={setUploadManualId}>
                  <SelectTrigger data-testid="upload-manual">
                    <SelectValue placeholder="Unassigned" />
                  </SelectTrigger>
                  <SelectContent>
                    {manuals.filter((m) => !outsideManuals(m.id)).map((m) => (
                      <SelectItem key={m.id} value={String(m.id)}>
                        {m.path || m.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Review interval (months)</Label>
                <Select value={uploadReviewMonths} onValueChange={setUploadReviewMonths}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="6">6 months</SelectItem>
                    <SelectItem value="12">12 months</SelectItem>
                    <SelectItem value="24">24 months</SelectItem>
                    <SelectItem value="0">{noReReviewLabel(uploadDocType !== NO_TYPE ? typeRule(uploadDocType) : null)}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <p className="text-xs font-medium" data-testid="upload-approval-hint">
              {uploadApprovalHint(uploadDocType !== NO_TYPE ? typeRule(uploadDocType) : null)}
            </p>
            <div className="pt-1">
              <label className="flex items-start gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={uploadIsMajor}
                  onChange={(e) => setUploadIsMajor(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  <span className="font-medium">Major revision.</span>{" "}
                  {typeRule(uploadDocType !== NO_TYPE ? uploadDocType : null)?.requires_approval === false
                    ? "Numbered as the next whole version. Its type needs no approval in this lab."
                    : "Requires the lab's designated Medical Director to approve. No owner or admin designee."}
                </span>
              </label>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setUploadOpen(false)}>
              Cancel
            </Button>
            <Button onClick={uploadDoc} disabled={!uploadFile || uploadingProgress}>
              {uploadingProgress && (
                <Loader2 className="animate-spin mr-1" size={14} />
              )}
              Upload
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── New manual modal ─────────────────────────────────────────── */}
      <Dialog open={newManualOpen} onOpenChange={setNewManualOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>New manual</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label className="text-xs">Name</Label>
              <Input
                value={newManualName}
                onChange={(e) => setNewManualName(e.target.value)}
                placeholder="e.g., Molecular"
              />
            </div>
            <div>
              <Label className="text-xs">Description (optional)</Label>
              <Textarea
                value={newManualDescription}
                onChange={(e) => setNewManualDescription(e.target.value)}
                rows={2}
              />
            </div>
            <div>
              <Label className="text-xs">Sub-manual of</Label>
              <Select value={newManualParent} onValueChange={setNewManualParent}>
                <SelectTrigger data-testid="new-manual-parent">
                  <SelectValue placeholder="Top level" />
                </SelectTrigger>
                <SelectContent>
                  {!dcLimit.limited && <SelectItem value={TOP_LEVEL}>Top level (not inside another manual)</SelectItem>}
                  {manuals.filter((m) => !outsideManuals(m.id)).map((m) => (
                    <SelectItem key={m.id} value={String(m.id)}>
                      {m.path || m.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setNewManualOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => createManualMutation.mutate()}
              disabled={
                createManualMutation.isPending || !newManualName.trim()
              }
            >
              {createManualMutation.isPending && (
                <Loader2 className="animate-spin mr-1" size={14} />
              )}
              Create
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Document types: per-type periodic review and read-and-sign ─── */}
      <Dialog open={docTypesOpen} onOpenChange={setDocTypesOpen}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Document types</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            For each type, choose whether its documents need an approval, periodic review, and whether staff read and sign
            them. A review setting applies when a document of that type is next approved or re-certified; read-and-sign
            applies right away. A type set to need no approval is current as soon as it is uploaded. Documents with no
            type keep every rule on.
          </p>
          <p className="text-xs text-muted-foreground" data-testid="doc-types-approval-note">
            Policies, procedures, IQCPs and Other always need an approval: 42 CFR 493.1251(d) says &ldquo;Procedures and
            changes in procedures must be approved, signed, and dated by the current laboratory director before use.&rdquo;
          </p>
          <div className="overflow-x-auto">
          <div className="border rounded-md divide-y min-w-[34rem]" data-testid="doc-types-table">
            <div className="grid grid-cols-[1fr_6.5rem_6.5rem_6.5rem_8.5rem] gap-2 px-3 py-2 text-xs font-medium text-muted-foreground">
              <span>Type</span><span>Approval</span><span>Periodic review</span><span>Read-and-sign</span><span>Default interval</span>
            </div>
            {docTypes.map((r) => (
              <div key={r.doc_type} className="grid grid-cols-[1fr_6.5rem_6.5rem_6.5rem_8.5rem] items-center gap-2 px-3 py-1.5" data-testid={`doc-type-row-${r.doc_type}`}>
                <span className="text-sm">{r.label}</span>
                {r.may_skip_approval ? (
                  <div className="flex items-center gap-2">
                    <Switch
                      checked={r.requires_approval}
                      disabled={isReadOnly || docTypeMutation.isPending}
                      onCheckedChange={(v) => docTypeMutation.mutate({ type: r.doc_type, body: { requiresApproval: v } })}
                      aria-label={`${r.label}: needs approval`}
                      data-testid={`doc-type-approval-${r.doc_type}`}
                    />
                    <span className="text-[11px] text-muted-foreground" data-testid={`doc-type-approval-word-${r.doc_type}`}>{r.requires_approval ? "Needed" : "Not needed"}</span>
                  </div>
                ) : (
                  <span className="text-[11px] text-muted-foreground" data-testid={`doc-type-approval-always-${r.doc_type}`}>Always</span>
                )}
                <Switch
                  checked={r.requires_periodic_review}
                  disabled={isReadOnly || docTypeMutation.isPending}
                  onCheckedChange={(v) => docTypeMutation.mutate({ type: r.doc_type, body: { requiresPeriodicReview: v } })}
                  aria-label={`${r.label}: periodic review`}
                  data-testid={`doc-type-review-${r.doc_type}`}
                />
                <Switch
                  checked={r.requires_read_and_sign}
                  disabled={isReadOnly || docTypeMutation.isPending}
                  onCheckedChange={(v) => docTypeMutation.mutate({ type: r.doc_type, body: { requiresReadAndSign: v } })}
                  aria-label={`${r.label}: read-and-sign`}
                  data-testid={`doc-type-sign-${r.doc_type}`}
                />
                <Select
                  value={r.default_review_months ? String(r.default_review_months) : "lab"}
                  onValueChange={(v) => docTypeMutation.mutate({ type: r.doc_type, body: { defaultReviewMonths: v === "lab" ? null : Number(v) } })}
                  disabled={isReadOnly || docTypeMutation.isPending || !r.requires_periodic_review}
                >
                  <SelectTrigger className="h-8 text-xs" aria-label={`${r.label}: default review interval`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="lab">Lab's usual</SelectItem>
                    {(docTypesData?.reviewMonths || []).map((m) => (
                      <SelectItem key={m} value={String(m)}>{m} months</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ))}
          </div>
          </div>
          <div className="rounded-md border p-3 space-y-2" data-testid="minor-revision-setting">
            <div className="text-sm font-medium">Minor revisions (for example, 1.0 to 1.1)</div>
            <p className="text-xs text-muted-foreground">
              When a document gets a minor revision, should staff read and sign it again? A major revision (2.0) always
              goes back to everyone.
            </p>
            <Select
              value={minorRevData?.carryForward ? "carry" : "resign"}
              onValueChange={(v) => minorRevMutation.mutate(v === "carry")}
              disabled={isReadOnly || !minorRevData?.can_edit || minorRevMutation.isPending}
            >
              <SelectTrigger className="text-sm" aria-label="Minor revisions" data-testid="minor-revision-select">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="resign">Staff read and sign again</SelectItem>
                <SelectItem value="carry">Signatures carry forward, and staff are told the document changed</SelectItem>
              </SelectContent>
            </Select>
            {minorRevData && !minorRevData.can_edit && (
              <p className="text-xs text-muted-foreground" data-testid="minor-revision-admin-note">{DC_LAB_SETTING_ADMIN_ONLY_MESSAGE}</p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDocTypesOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Manuals: the tree, add a sub-manual, move a manual ─────────── */}
      <Dialog open={manualsOpen} onOpenChange={setManualsOpen}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Manuals</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            A manual can sit inside another manual. To move one, pick where it goes; its sub-manuals and
            documents move with it.
          </p>
          {/* min-w-0: the dialog is a grid, so without it a long manual name widens the tree past the dialog's edge
              (seen on production 11/4); with it, long names truncate and the full path shows on hover. */}
          <div className="divide-y border rounded-md min-w-0" data-testid="manuals-tree">
            {manuals.map((m) => {
              const blocked = descendantIds(manuals, m.id);
              return (
                <div key={m.id} className="flex flex-wrap items-center gap-2 py-1.5 pr-2" data-testid="manuals-row" style={{ paddingLeft: 8 + Math.min(m.depth || 0, 8) * 18 }}>
                  {/* On a phone the name takes its own line, so it isn't cut down to a few letters. */}
                  <span className="flex-1 min-w-full sm:min-w-0 truncate text-sm" title={m.path}>
                    {m.name}
                  </span>
                  <Select
                    value={m.parent_id ? String(m.parent_id) : TOP_LEVEL}
                    onValueChange={(v) => moveManualMutation.mutate({ id: m.id, parentId: v === TOP_LEVEL ? null : Number(v) })}
                    disabled={isReadOnly || outsideManuals(m.id) || moveManualMutation.isPending}
                  >
                    <SelectTrigger className="h-8 w-56 max-w-full shrink-0 text-xs" aria-label={`Where ${m.name} sits`} data-testid={`manual-parent-${m.id}`}>
                      {/* The trigger names just the parent; the list shows full paths. */}
                      <SelectValue>
                        {m.parent_id ? `Inside ${manuals.find((o) => o.id === m.parent_id)?.name ?? "another manual"}` : "Top level"}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {!dcLimit.limited && <SelectItem value={TOP_LEVEL}>Top level</SelectItem>}
                      {manuals
                        .filter((o) => o.id !== m.id && !blocked.has(o.id) && !outsideManuals(o.id))
                        .map((o) => (
                          <SelectItem key={o.id} value={String(o.id)}>
                            Inside {o.path || o.name}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                  <Button
                    hidden={isReadOnly || outsideManuals(m.id)}
                    size="sm"
                    variant="ghost"
                    className="h-8 shrink-0 text-xs"
                    onClick={() => { setManualsOpen(false); setReadSign({ type: "manual", id: m.id, name: m.path || m.name }); }}
                    title={`Assign ${m.name} and its sub-manuals for read-and-sign`}
                    data-testid={`manuals-readsign-${m.id}`}
                  >
                    <Users size={13} className="mr-1" /> Read-and-sign
                  </Button>
                  <Button
                    hidden={isReadOnly || outsideManuals(m.id)}
                    size="sm"
                    variant="ghost"
                    className="h-8 shrink-0 text-xs"
                    onClick={() => { setManualsOpen(false); openNewManual(m.id); }}
                    data-testid={`manuals-sub-${m.id}`}
                    title={`Add a sub-manual inside ${m.name}`}
                  >
                    <FolderPlus size={13} className="mr-1" /> Sub-manual
                  </Button>
                </div>
              );
            })}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setManualsOpen(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Archived documents and bulk approval (B13). Before the view modal, so a document opened from either shows on top. ── */}
      {activeLabId && (
        <ArchivedDocumentsDialog<PolicyDocument & ArchivedDocument>
          labId={activeLabId}
          open={archivedOpen}
          onClose={() => setArchivedOpen(false)}
          onView={(d) => openView(d, true)}
          fmtDate={fmtDate}
          canRestore={(d) => !outsideManuals(d.manual_id)}
        />
      )}
      {activeLabId && bulkItems && (
        <BulkApproveDialog
          labId={activeLabId}
          items={bulkItems}
          signerName={user?.name || ""}
          onView={(id) => { const d = documents.find((x) => x.id === id); if (d) openView(d); }}
          onClose={() => setBulkItems(null)}
        />
      )}

      {sendDocId != null && activeLabId && <SendSystemDocumentDialog labId={activeLabId} documentId={sendDocId} onClose={() => setSendDocId(null)} />}

      {/* ── View modal ──────────────────────────────────────────────── */}
      <Dialog
        open={!!viewDoc}
        onOpenChange={(open) => {
          if (!open) closeView();
        }}
      >
        <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{viewDoc?.title || "Document"}</DialogTitle>
          </DialogHeader>
          {/* BUG-151: a limited Staff login reads the approved version while a newer revision is a draft or in review. */}
          {staffOwnDocs && viewDoc?.revision_in_progress && (
            <div className="rounded border border-amber-300 bg-amber-50 text-amber-900 p-2 text-xs dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200" data-testid="view-revision-note">
              {REVISION_IN_PROGRESS_NOTE}
            </div>
          )}
          {viewTampered && (
            <div className="rounded border border-red-300 bg-red-50 text-red-900 p-2 text-xs space-y-1 dark:border-red-700 dark:bg-red-950/30 dark:text-red-200">
              <div className="font-medium flex items-center gap-1">
                <XCircle size={14} /> Tamper warning
              </div>
              <div>
                The file on disk does not match the hash captured at upload time. Do not rely on
                signatures attached to this version. Investigate before approving or distributing.
              </div>
            </div>
          )}
          {viewArchived && (
            <div className="rounded border border-amber-400 bg-amber-50 text-amber-900 p-2 text-sm dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200" role="status" data-testid="archived-banner">
              <span className="font-semibold">Archived.</span> This document is out of use. It is shown for reference only.
            </div>
          )}
          {viewDoc && activeLabId && !viewVersion && (
            <SystemDocumentPanel
              key={viewDoc.id}
              labId={activeLabId}
              documentId={viewDoc.id}
              detail={viewShared}
              canEdit={!isReadOnly && !outsideManuals(viewDoc.manual_id) && !staffOwnDocs && !viewArchived && !membership?.viaVlsSupport}
              ownDocuments={documents.filter((d) => d.id !== viewDoc.id && (d.status === "approved" || d.status === "expired") && !d.system_document && !d.addendum_to)}
              fmtDate={fmtDate}
              onGone={closeView}
              onChanged={() => openView(viewDoc)}
            />
          )}
          <PolicyVersionHistory versions={viewVersions} canOpen={viewCanOpenVersions} viewingId={viewVersion?.id ?? null} fmtDate={fmtDate} onOpen={openVersion} compare={viewDoc && activeLabId ? { labId: activeLabId, documentId: viewDoc.id } : null} />
          {/* A link to this document's current approved version, for people outside the lab. VeritaDC editors only. */}
          {viewDoc && activeLabId && !isReadOnly && !outsideManuals(viewDoc.manual_id) && !staffOwnDocs && !viewArchived && !viewVersion && (
            <PolicyShareLinks labId={activeLabId} documentId={viewDoc.id} />
          )}
          {viewDoc && !viewArchived && !viewVersion && (
            <div className="rounded border bg-muted/20 p-2 text-xs space-y-2" data-testid="related-policies">
              <div className="font-medium flex items-center gap-1">
                <Link2 size={14} /> Related policies
              </div>
              {(linksData?.references?.length ?? 0) === 0 && (linksData?.referencedBy?.length ?? 0) === 0 ? (
                <div className="text-muted-foreground">No linked policies yet.</div>
              ) : (
                <div className="space-y-1">
                  {(linksData?.references ?? []).map((r) => (
                    <div key={"ref" + r.link_id} className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        className="text-left text-primary hover:underline"
                        onClick={() => { const d = documents.find((x) => x.id === r.document_id); if (d) openView(d); }}
                      >
                        References: {r.title}
                      </button>
                      <Button hidden={isReadOnly || outsideManuals(viewDoc?.manual_id)} size="sm" variant="ghost" className="h-6 text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300" onClick={() => removeLinkMutation.mutate(r.link_id)} data-fn="delete" disabled={removeLinkMutation.isPending} title="Remove link">
                        <Trash2 size={12} />
                      </Button>
                    </div>
                  ))}
                  {(linksData?.referencedBy ?? []).map((r) => (
                    <div key={"by" + r.link_id} className="flex items-center gap-2">
                      <button
                        type="button"
                        className="text-left text-primary hover:underline"
                        onClick={() => { const d = documents.find((x) => x.id === r.document_id); if (d) openView(d); }}
                      >
                        Referenced by: {r.title}
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-2 pt-1" hidden={outsideManuals(viewDoc?.manual_id)}>
                <Select value={addLinkTargetId} onValueChange={setAddLinkTargetId}>
                  <SelectTrigger className="h-7 text-xs" data-testid="link-target-select">
                    <SelectValue placeholder="Link to a document..." />
                  </SelectTrigger>
                  <SelectContent>
                    {(linksData?.candidates ?? []).map((c) => (
                      <SelectItem key={c.id} value={String(c.id)}>{c.title}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button hidden={isReadOnly || outsideManuals(viewDoc?.manual_id)} size="sm" className="h-7" disabled={!addLinkTargetId || addLinkMutation.isPending} onClick={() => addLinkMutation.mutate()}>
                  Link
                </Button>
              </div>
            </div>
          )}
          {/* B31: ask for a change; editors work the requests on this document (components/DocumentChangeRequests.tsx). */}
          {viewDoc && activeLabId && !viewVersion && <DocumentChangeRequests labId={activeLabId} documentId={viewDoc.id} />}
          <div className="flex flex-wrap justify-end gap-2">
            {viewDoc && !staffOwnDocs && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => downloadSignatureReport(viewDoc)}
                disabled={downloadingSigReport}
                data-testid="signature-report-button"
                data-fn="export"
                title="Download the combined signature report: director sign-off, the full attestation roster, and staff login signatures, as one Excel workbook."
              >
                <FileSpreadsheet size={14} className="mr-1" />
                {downloadingSigReport ? "Generating..." : "Signature report (Excel)"}
              </Button>
            )}
            <Button
              hidden={staffOwnDocs}
              size="sm"
              variant="outline"
              onClick={openAuditTrail}
              data-testid="audit-trail-button"
            >
              <History size={14} className="mr-1" /> View full audit trail
            </Button>
          </div>
          {shownSignoffs.length > 0 && (
            <div className="rounded border bg-muted/30 p-2 text-xs space-y-1">
              <div className="font-medium flex items-center gap-1">
                <ShieldCheck size={14} /> {viewVersion ? `Signatures on version ${viewVersion.version_label ?? viewVersion.version_number}` : "Signature history"} ({shownSignoffs.length})
              </div>
              <ol className="space-y-1">
                {shownSignoffs.map((s: any) => (
                  <li key={s.id} className="flex items-start gap-2 leading-snug">
                    <span
                      className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] uppercase border ${
                        s.action === "approved"
                          ? "bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-900/30 dark:text-emerald-200 dark:border-emerald-700"
                          : "bg-red-100 text-red-900 border-red-300 dark:bg-red-900/30 dark:text-red-200 dark:border-red-700"
                      }`}
                    >
                      {s.action}
                    </span>
                    <span className="flex-1">
                      <span className="font-medium">{s.typed_signature || s.user_name}</span>
                      {s.step_name && (
                        <span className="text-muted-foreground"> on {s.step_name}</span>
                      )}
                      <span className="text-muted-foreground"> at {fmtDate(s.signed_at)}</span>
                      {s.comment && (
                        <div className="italic text-muted-foreground">{s.comment}</div>
                      )}
                      <div className="text-[10px] font-mono text-muted-foreground break-all">
                        sha256: {s.signed_document_hash?.slice(0, 24)}…
                      </div>
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}
          {viewDoc && viewCarried && !viewVersion && (
            <CarriedOverPanel
              carried={viewCarried}
              title={viewDoc.title}
              facePageUrl={`/api/labs/${activeLabId}/veritapolicy/documents/${viewDoc.id}/carried/face-page`}
              originalUrl={`/api/labs/${activeLabId}/veritapolicy/documents/${viewDoc.id}/carried/original`}
              headers={{ Authorization: `Bearer ${localStorage.getItem("veritas_token") || ""}` }}
              fmtDate={(s) => fmtDate(s ?? null)}
            />
          )}
          {viewDoc && !viewVersion && <PolicyEvidenceLinks labId={activeLabId} policyId={viewDoc.id} />}
          {viewVersion && <VersionBanner version={viewVersion} onBack={backToCurrent} />}
          {viewLoading ? (
            <div className="p-6 flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="animate-spin" size={14} /> Loading...
            </div>
          ) : (
            <MarkedDocument mark={watermarkFor(viewVersion, viewArchived)}>
              {viewPdfUrl && viewIsImage ? (
                <img
                  src={viewPdfUrl}
                  alt={viewDoc?.title || "Document"}
                  className="max-w-full max-h-[70vh] mx-auto border rounded"
                  data-testid="policy-view-image"
                />
              ) : viewPdfUrl ? (
                <PdfViewerFrame
                  url={viewPdfUrl}
                  title={viewDoc?.title || "Document"}
                  frameClassName="w-full h-[70vh] border"
                  marked={!!watermarkFor(viewVersion, viewArchived) || viewTampered}
                />
              ) : (
                <div
                  className="prose prose-sm max-w-none min-w-0 border rounded p-4 bg-white overflow-x-auto"
                  dangerouslySetInnerHTML={{ __html: viewHtml }}
                />
              )}
            </MarkedDocument>
          )}
          {activeLabId && !viewVersion && !!viewShared.addenda?.length && <DocumentAddenda labId={activeLabId} addenda={viewShared.addenda} />}
          <DialogFooter>
            <Button variant="outline" onClick={closeView}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Wave A2.2: full audit trail dialog ──────────────────────── */}
      <Dialog open={auditTrailOpen} onOpenChange={(o) => { if (!o) closeAuditTrail(); }}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <History size={16} /> Audit trail
              {viewDoc && <span className="text-sm font-normal text-muted-foreground">: {viewDoc.title}</span>}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-2 max-h-[70vh] overflow-y-auto">
            <p className="text-xs text-muted-foreground">
              Append-only chronological record per 21 CFR Part 11 §11.10(e). Includes every workflow event and electronic signature for this document, in the order they happened.
            </p>
            {auditTrailLoading && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground p-4">
                <Loader2 size={14} className="animate-spin" /> Loading audit trail...
              </div>
            )}
            {auditTrailErr && (
              <div className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded px-2 py-2 dark:text-rose-400 dark:bg-rose-950/30 dark:border-rose-800">
                {auditTrailErr}
              </div>
            )}
            {auditTrailEvents && auditTrailEvents.length === 0 && (
              <div className="text-sm text-muted-foreground p-4">No events recorded for this document yet.</div>
            )}
            {auditTrailEvents && auditTrailEvents.length > 0 && (
              <ol className="space-y-1.5" data-testid="audit-trail-list">
                {auditTrailEvents.map((ev: any, idx: number) => (
                  <li
                    key={`${ev.kind}-${ev.id}`}
                    className={`border rounded px-2 py-1.5 text-xs ${
                      ev.kind === "signoff"
                        ? ev.action === "approved"
                          ? "bg-emerald-50 border-emerald-200 dark:bg-emerald-950/30 dark:border-emerald-800"
                          : ev.action === "rejected"
                          ? "bg-rose-50 border-rose-200 dark:bg-rose-950/30 dark:border-rose-800"
                          : "bg-amber-50 border-amber-200 dark:bg-amber-950/30 dark:border-amber-800"
                        : "bg-slate-50 border-slate-200 dark:bg-slate-950/30 dark:border-slate-800"
                    }`}
                    data-testid={`audit-trail-event-${idx}`}
                  >
                    <div className="flex items-start gap-2">
                      <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] uppercase border bg-white">
                        {ev.kind === "signoff" ? `signed · ${ev.action}` : ev.action}
                      </span>
                      <span className="flex-1">
                        <span className="font-medium">
                          {ev.kind === "signoff" ? (ev.typed_signature || ev.user_name) : (ev.user_name || ev.user_email || `User ${ev.user_id}`)}
                        </span>
                        {ev.step_name && (
                          <span className="text-muted-foreground"> on {ev.step_name}</span>
                        )}
                        <span className="text-muted-foreground"> at {fmtDate(ev.ts)}</span>
                        {ev.comment && (
                          <div className="italic text-muted-foreground">{ev.comment}</div>
                        )}
                        {ev.kind === "audit_log" && ev.details && typeof ev.details === "object" && Object.keys(ev.details).length > 0 && (
                          <div className="text-[10px] text-muted-foreground font-mono break-all">
                            {Object.entries(ev.details).slice(0, 3).map(([k, v]) => (
                              <span key={k} className="mr-2">{k}: {typeof v === "object" ? JSON.stringify(v) : String(v)}</span>
                            ))}
                          </div>
                        )}
                        {ev.kind === "signoff" && ev.signed_document_hash && (
                          <div className="text-[10px] font-mono text-muted-foreground break-all">
                            sha256: {ev.signed_document_hash.slice(0, 24)}…
                          </div>
                        )}
                        {ev.ip_address && (
                          <div className="text-[10px] text-muted-foreground">from {ev.ip_address}</div>
                        )}
                      </span>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeAuditTrail}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Notes / discussion modal ───────────────────────────────── */}
      <Dialog open={!!notesDoc} onOpenChange={(o) => { if (!o) closeNotes(); }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <MessageSquare size={16} /> Notes
              {notesDoc && <span className="text-sm font-normal text-muted-foreground">: {notesDoc.title}</span>}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-2 max-h-[55vh] overflow-y-auto">
            <p className="text-xs text-muted-foreground">
              Discussion for this policy, visible to your lab members. Notes are recorded in the audit trail. They are not the formal approval or rejection reason, which is captured when you approve or reject.
            </p>
            {notesLoading && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground p-4">
                <Loader2 size={14} className="animate-spin" /> Loading notes...
              </div>
            )}
            {notesErr && (
              <div className="text-sm text-destructive bg-destructive/10 border border-destructive/30 rounded px-2 py-2">
                {String((notesErr as any)?.message || notesErr)}
              </div>
            )}
            {!notesLoading && !notesErr && notes.length === 0 && (
              <div className="text-sm text-muted-foreground p-4">No notes yet. Start the conversation below.</div>
            )}
            {notes.length > 0 && (
              <ol className="space-y-1.5" data-testid="policy-notes-list">
                {notes.map((n) => (
                  <li
                    key={n.id}
                    className="border border-border rounded px-2.5 py-2 text-sm bg-muted/40"
                    data-testid={`policy-note-${n.id}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-medium">{n.author_name}</span>
                        <span className="text-muted-foreground text-xs"> at {fmtDate(n.created_at)}</span>
                      </div>
                      {n.can_delete && !n.deleted_at && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-1 text-muted-foreground hover:text-destructive"
                          title="Remove this note"
                          disabled={deleteNoteMut.isPending}
                          onClick={() => {
                            if (confirm("Remove this note? It will show as removed and stay in the record.")) {
                              deleteNoteMut.mutate(n.id);
                            }
                          }}
                          data-testid={`policy-note-delete-${n.id}`}
                          data-fn="delete"
                        >
                          <Trash2 size={13} />
                        </Button>
                      )}
                    </div>
                    {n.deleted_at ? (
                      <div className="italic text-muted-foreground text-xs mt-0.5">note removed</div>
                    ) : (
                      <div className="whitespace-pre-wrap break-words mt-0.5">{n.body}</div>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </div>
          <div className="space-y-2 pt-1">
            <Textarea
              placeholder="Write a note..."
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              rows={3}
              maxLength={5000}
              data-testid="policy-note-input"
            />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={closeNotes}>Close</Button>
              <Button
                disabled={!noteDraft.trim() || addNoteMut.isPending}
                onClick={() => addNoteMut.mutate(noteDraft.trim())}
                data-testid="policy-note-add"
              >
                {addNoteMut.isPending ? <Loader2 size={14} className="mr-1 animate-spin" /> : <Send size={14} className="mr-1" />}
                Add note
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Submit for review modal ────────────────────────────────── */}
      <Dialog
        open={!!submitDoc}
        onOpenChange={(open) => {
          if (!open) {
            setSubmitDoc(null);
            setSubmitWorkflowId("");
            setEligibility(null);
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Submit for review</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Pick a workflow. The document moves from Draft to In review and
              the first reviewer is notified.
            </p>
            <div>
              <Label className="text-xs">Workflow</Label>
              <Select
                value={submitWorkflowId}
                onValueChange={(v) => {
                  setSubmitWorkflowId(v);
                  if (submitDoc && v) fetchEligibility(submitDoc.id, Number(v));
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Pick a workflow" />
                </SelectTrigger>
                <SelectContent>
                  {workflows.map((w) => (
                    <SelectItem key={w.id} value={String(w.id)}>
                      {workflowOptionLabel(w.name, w.steps?.length || 0)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {eligibility && eligibility.minCount === 0 && (
              <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded p-2 space-y-1 dark:text-red-400 dark:bg-red-950/30 dark:border-red-800">
                <div className="font-medium">No eligible reviewer exists for at least one step.</div>
                <div>
                  Submitting this workflow now will leave the document stuck in review until you
                  invite a reviewer (or recall it). Steps with zero eligible reviewers:
                </div>
                <ul className="list-disc ml-4">
                  {eligibility.perStep
                    .filter((p) => p.eligible_count === 0)
                    .map((p) => (
                      <li key={p.step_id}>
                        Step {p.step_order}: {p.step_name} (
                        {p.who || p.required_role.replace(/_/g, " ")})
                      </li>
                    ))}
                </ul>
              </div>
            )}
            {eligibility && eligibility.minCount > 0 && eligibilityLoading === false && (
              <div className="text-[10px] text-muted-foreground">
                Eligible reviewers per step:{" "}
                {eligibility.perStep
                  .map((p) => `${p.step_order}=${p.eligible_count}`)
                  .join(", ")}
              </div>
            )}
            {submitWorkflowId &&
              (() => {
                const wf = workflows.find((w) => String(w.id) === submitWorkflowId);
                if (!wf) return null;
                return (
                  <div className="text-xs text-muted-foreground border rounded p-2 bg-muted/30">
                    <div className="font-medium mb-1">{wf.description}</div>
                    <ol className="list-decimal ml-4 space-y-0.5">
                      {wf.steps.map((s) => (
                        <li key={s.id}>
                          {s.step_name}{" "}
                          <span className="text-[10px] uppercase tracking-wide opacity-70">
                            ({s.who || s.required_role.replace(/_/g, " ")})
                          </span>
                        </li>
                      ))}
                    </ol>
                  </div>
                );
              })()}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSubmitDoc(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => submitMutation.mutate()}
              disabled={!submitWorkflowId || submitMutation.isPending}
            >
              {submitMutation.isPending && (
                <Loader2 className="animate-spin mr-1" size={14} />
              )}
              Submit
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Sign modal (approve or reject) ──────────────────────────── */}
      <Dialog
        open={!!signDoc}
        onOpenChange={(open) => {
          if (!open) {
            setSignDoc(null);
            setSignTypedName("");
            setSignComment("");
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {signAction === "approved" ? "Approve" : "Reject"} this policy
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <ClericalSignNote labId={activeLabId} documentId={signDoc?.id ?? null} />
            {/* B30: what changed since the approved version, for an approver who may compare (components/PolicyVersionCompare.tsx). */}
            <WhatChangedLink labId={activeLabId} documentId={signDoc?.id ?? null} />
            <SignaturePrompt
              cred={signCred}
              typedName={signTypedName}
              onTypedName={setSignTypedName}
              reason={signAction === "approved"
                ? "Your typed name plus a hash of the current version is recorded as your electronic signature for this approval step."
                : "Rejecting returns the document to draft. The owner can revise and resubmit."}
              labels={{ name: "Type your full name", password: "Your password (21 CFR Part 11 re-auth)", namePlaceholder: "e.g., Michael Veri", passwordPlaceholder: "Account password" }}
              testIds={{ name: "sign-name", password: "sign-password" }}
            />
            <div>
              <Label className="text-xs">
                Comment{signAction === "rejected" ? " (recommended)" : " (optional)"}
              </Label>
              {signAction === "rejected" && (
                <div className="flex flex-wrap gap-1.5 mb-2" data-testid="reject-phrases">
                  {REJECT_PHRASES.map((p) => (
                    <button
                      key={p}
                      type="button"
                      className="text-[11px] rounded border px-1.5 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                      onClick={() => setSignComment((c) => (c.trim() ? c.trim() + " " : "") + p + " ")}
                      title="Insert this standard phrase"
                    >
                      + {p.length > 36 ? p.slice(0, 34) + "..." : p}
                    </button>
                  ))}
                </div>
              )}
              <Textarea
                value={signComment}
                onChange={(e) => setSignComment(e.target.value)}
                rows={3}
                placeholder={
                  signAction === "rejected"
                    ? "Tell the owner what needs to change."
                    : "Optional approval note."
                }
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSignDoc(null)}>
              Cancel
            </Button>
            <Button
              variant={signAction === "approved" ? "default" : "destructive"}
              onClick={() => signMutation.mutate()}
              disabled={
                signMutation.isPending ||
                signTypedName.trim().length < 2 ||
                !signCred.ready
              }
              data-testid="sign-submit"
            >
              {signMutation.isPending && (
                <Loader2 className="animate-spin mr-1" size={14} />
              )}
              {signAction === "approved" ? "Approve" : "Reject"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Clerical correction (B13 part 2) ─────────────────────── */}
      <ClericalCorrectionDialog
        labId={activeLabId}
        doc={clericalDoc}
        onClose={() => setClericalDoc(null)}
        onDone={() => {
          invalidateAll();
          queryClient.invalidateQueries({ queryKey: [`/api/labs/${activeLabId}/veritapolicy/pending-reviews`] });
        }}
      />

      {/* ── Upload new version modal ─────────────────────────────── */}
      <Dialog
        open={!!newVersionDoc}
        onOpenChange={(open) => {
          if (!open) {
            setNewVersionDoc(null);
            setNewVersionFile(null);
            setNewVersionSummary("");
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Upload new version: {newVersionDoc?.title}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {typeRule(newVersionDoc?.doc_type)?.requires_approval === false ? (
              <p className="text-sm text-muted-foreground">
                The current version becomes the previous version in history. The new version is current at once.
                Attestations on the prior version are marked stale.
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">
                The current version becomes the previous version in history. The new version starts as
                draft and the approval workflow runs again. Attestations on the prior version are
                marked stale.
              </p>
            )}
            <p className="text-xs font-medium" data-testid="new-version-approval-hint">
              {uploadApprovalHint(typeRule(newVersionDoc?.doc_type))}
            </p>
            <div>
              <Label className="text-xs">File (Word, PDF, HTML, Excel, PNG/JPG image or text; up to 25 MB)</Label>
              <Input
                type="file"
                accept=".docx,.pdf,.html,.htm,.xlsx,.xls,.png,.jpg,.jpeg,.txt"
                onChange={(e) => setNewVersionFile(e.target.files?.[0] || null)}
              />
              {newVersionFile && (
                <div className="text-xs text-muted-foreground mt-1">
                  {newVersionFile.name} ({Math.round(newVersionFile.size / 1024)} KB)
                </div>
              )}
            </div>
            <div>
              <Label className="text-xs">Change summary (optional)</Label>
              <Textarea
                value={newVersionSummary}
                onChange={(e) => setNewVersionSummary(e.target.value)}
                rows={2}
                placeholder="e.g., Updated critical value list per MEC review Q2 2026."
              />
            </div>
            {newVersionDoc && activeLabId && (
              <AnswersRequestsPicker labId={activeLabId} documentId={newVersionDoc.id} selected={newVersionAnswers} onSelected={setNewVersionAnswers} summary={newVersionSummary} onSummary={setNewVersionSummary} />
            )}
            <div className="pt-1">
              <label className="flex items-start gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={newVersionIsMajor}
                  onChange={(e) => setNewVersionIsMajor(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  <span className="font-medium">Major revision.</span>{" "}
                  {typeRule(newVersionDoc?.doc_type)?.requires_approval === false
                    ? "Numbered as the next whole version. Its type needs no approval in this lab."
                    : "Requires the lab's designated Medical Director to approve. No owner or admin designee."}
                </span>
              </label>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setNewVersionDoc(null)}>
              Cancel
            </Button>
            <Button
              onClick={uploadNewVersion}
              disabled={!newVersionFile || newVersionUploading}
            >
              {newVersionUploading && <Loader2 className="animate-spin mr-1" size={14} />}
              Upload new version
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Recertify modal ─────────────────────────────────────────── */}
      <Dialog
        open={!!recertifyDoc}
        onOpenChange={(open) => {
          if (!open) {
            setRecertifyDoc(null);
            recertifyCred.reset();
            setRecertifyComment("");
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Confirm still current: {recertifyDoc?.title}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <SignaturePrompt
              cred={recertifyCred}
              typedName={recertifyTypedName}
              onTypedName={setRecertifyTypedName}
              reason={(how) => (
                <>
                  By submitting this form you attest that this policy remains current and accurate
                  as written. The next review date will advance by{" "}
                  {recertifyDoc?.review_interval_months ?? 12} months. Typed name plus{" "}
                  {how === "sso" ? `your ${recertifyCred.hospital?.name ?? "hospital"} sign-in` : "password"} is
                  your 21 CFR Part 11 electronic signature; a sha256 of the current version is
                  captured at this time.
                </>
              )}
              testIds={{ name: "recertify-name", password: "recertify-password" }}
            />
            <div>
              <Label className="text-xs">Comment (optional)</Label>
              <Textarea
                value={recertifyComment}
                onChange={(e) => setRecertifyComment(e.target.value)}
                rows={2}
                placeholder="Optional note for the audit log."
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRecertifyDoc(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => recertifyMutation.mutate()}
              disabled={
                recertifyMutation.isPending ||
                recertifyTypedName.trim().length < 2 ||
                !recertifyCred.ready
              }
            >
              {recertifyMutation.isPending && (
                <Loader2 className="animate-spin mr-1" size={14} />
              )}
              Confirm Still Current
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {readSign && activeLabId && (
        <ReadSignDialog
          labId={activeLabId}
          scope={readSign}
          onClose={() => setReadSign(null)}
          onAssignOnePerson={readSign.doc ? () => { const d = readSign.doc!; setReadSign(null); openAssign(d); } : undefined}
        />
      )}

      {/* ── Assign attestations modal ───────────────────────────────── */}
      <Dialog
        open={!!assignDoc}
        onOpenChange={(open) => {
          if (!open) {
            setAssignDoc(null);
            setAssignSelected(new Set());
            setAssignDueDate("");
          }
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Assign for attestation</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Pick the staff who must read and attest to{" "}
              <span className="font-medium">{assignDoc?.title}</span>. Each assignment is per
              version; if you upload a new version they will need to re-attest.
            </p>
            <div className="flex items-center justify-between">
              <span className="text-xs text-muted-foreground">
                {assignSelected.size} of {labMembers.length} selected
              </span>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  disabled={labMembers.length === 0}
                  onClick={() => setAssignSelected(new Set(labMembers.map((m) => m.user_id)))}
                >
                  Select all
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  disabled={assignSelected.size === 0}
                  onClick={() => setAssignSelected(new Set())}
                >
                  Clear
                </Button>
              </div>
            </div>
            <div className="border rounded max-h-64 overflow-y-auto divide-y">
              {labMembers.length === 0 ? (
                <div className="p-3 text-xs text-muted-foreground">No lab members yet.</div>
              ) : (
                labMembers.map((m) => (
                  <label
                    key={m.membership_id}
                    className="flex items-center gap-2 p-2 text-sm hover:bg-muted/30 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={assignSelected.has(m.user_id)}
                      onChange={(e) => {
                        const next = new Set(assignSelected);
                        if (e.target.checked) next.add(m.user_id);
                        else next.delete(m.user_id);
                        setAssignSelected(next);
                      }}
                    />
                    <span className="flex-1">
                      <span className="font-medium">{m.name || m.email}</span>
                      <span className="ml-2 text-xs text-muted-foreground">
                        {m.role}
                        {m.seat_type && ` · ${m.seat_type.replace(/_/g, " ")}`}
                      </span>
                    </span>
                  </label>
                ))
              )}
            </div>
            <div>
              <Label className="text-xs">Due date (optional)</Label>
              <Input
                type="date"
                value={assignDueDate}
                onChange={(e) => setAssignDueDate(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAssignDoc(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => assignMutation.mutate()}
              disabled={assignMutation.isPending || assignSelected.size === 0}
            >
              {assignMutation.isPending && (
                <Loader2 className="animate-spin mr-1" size={14} />
              )}
              Assign ({assignSelected.size})
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Per-document attestation tracker ───────────────────────────── */}
      <Dialog
        open={!!trackerDoc}
        onOpenChange={(open) => {
          if (!open) setTrackerDoc(null);
        }}
      >
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>Attestation tracker</DialogTitle>
          </DialogHeader>
          {trackerDoc && (
            <div className="space-y-4 min-w-0">
              <p className="text-sm text-muted-foreground">
                Who was assigned{" "}
                <span className="font-medium">{trackerDoc.title}</span>, who has
                opened it, and who has attested they read and understood it.
              </p>
              {activeLabId && <DocumentSignatureRoster labId={activeLabId} documentId={trackerDoc.id} />}
              {trackerLoading ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="animate-spin" size={14} /> Loading roster...
                </div>
              ) : !trackerData || trackerData.attestations.length === 0 ? (
                <p className="text-xs text-muted-foreground" data-testid="tracker-no-per-person">
                  No login has a per-person assignment with a due date on this document.
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap gap-2 text-xs">
                    <span className="rounded bg-muted px-2 py-1">
                      Assigned:{" "}
                      <span className="font-semibold">{trackerData.summary.total}</span>
                    </span>
                    <span className="rounded bg-green-100 text-green-800 px-2 py-1 dark:bg-green-900/30 dark:text-green-300">
                      Attested:{" "}
                      <span className="font-semibold">{trackerData.summary.completed}</span>
                    </span>
                    <span className="rounded bg-amber-100 text-amber-800 px-2 py-1 dark:bg-amber-900/30 dark:text-amber-300">
                      Opened, not signed:{" "}
                      <span className="font-semibold">{trackerData.summary.opened}</span>
                    </span>
                    <span className="rounded bg-muted px-2 py-1">
                      Outstanding:{" "}
                      <span className="font-semibold">{trackerData.summary.outstanding}</span>
                    </span>
                    {trackerData.summary.overdue > 0 && (
                      <span className="rounded bg-red-100 text-red-800 px-2 py-1 dark:bg-red-900/30 dark:text-red-300">
                        Overdue:{" "}
                        <span className="font-semibold">{trackerData.summary.overdue}</span>
                      </span>
                    )}
                  </div>
                  <div className="border rounded max-h-80 overflow-auto">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 bg-background border-b text-left text-xs text-muted-foreground">
                        <tr>
                          <th className="py-2 px-3">Staff</th>
                          <th className="py-2 px-3">Assigned</th>
                          <th className="py-2 px-3">Due</th>
                          <th className="py-2 px-3">Last opened</th>
                          <th className="py-2 px-3">Attested</th>
                          <th className="py-2 px-3">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {trackerData.attestations.map((r) => {
                          const badge =
                            r.status === "attested"
                              ? { t: "Attested", c: "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300" }
                              : r.status === "overdue"
                                ? { t: "Overdue", c: "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300" }
                                : r.status === "opened"
                                  ? { t: "Opened, not signed", c: "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300" }
                                  : { t: "Not opened", c: "bg-muted text-muted-foreground" };
                          return (
                            <tr key={r.id} className="border-b last:border-b-0">
                              <td className="py-2 px-3">
                                <div className="font-medium">
                                  {r.assignee_name || r.assignee_email}
                                </div>
                                {r.assignee_name && r.assignee_email && (
                                  <div className="text-xs text-muted-foreground">
                                    {r.assignee_email}
                                  </div>
                                )}
                              </td>
                              <td className="py-2 px-3 text-muted-foreground">
                                {fmtDate(r.assigned_at)}
                              </td>
                              <td className="py-2 px-3 text-muted-foreground">
                                {r.due_date ? fmtDate(r.due_date) : "-"}
                              </td>
                              <td className="py-2 px-3 text-muted-foreground">
                                {r.last_opened_at ? fmtDate(r.last_opened_at) : "Not opened"}
                              </td>
                              <td className="py-2 px-3 text-muted-foreground">
                                {r.completed_at ? (
                                  <span>
                                    {fmtDate(r.completed_at)}
                                    {r.is_stale_version && (
                                      <span className="ml-1 text-amber-700 dark:text-amber-400">
                                        (older version)
                                      </span>
                                    )}
                                  </span>
                                ) : (
                                  "-"
                                )}
                              </td>
                              <td className="py-2 px-3">
                                <span className={`rounded px-2 py-0.5 text-xs ${badge.c}`}>
                                  {badge.t}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {trackerData.staffSignatures.length > 0 && (
                    <div>
                      <div className="text-xs font-medium text-muted-foreground mb-1">
                        Staff read-and-sign ({trackerData.staffSignatures.length})
                      </div>
                      <div className="border rounded divide-y max-h-40 overflow-y-auto">
                        {trackerData.staffSignatures.map((s) => (
                          <div
                            key={s.id}
                            className="flex items-center justify-between px-3 py-1.5 text-sm"
                          >
                            <span className="font-medium">
                              {s.signer_name}
                              {s.signer_title && (
                                <span className="ml-1 text-xs text-muted-foreground">
                                  {s.signer_title}
                                </span>
                              )}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {s.signed_at ? fmtDate(s.signed_at) : ""}
                              {s.version_number != null ? ` ${s.version_label ? vLabel(s.version_label) : `v${s.version_number}`}` : ""}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
          <DialogFooter>
            {trackerDoc && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => downloadSignatureReport(trackerDoc)}
                data-fn="export"
                disabled={downloadingSigReport}
                title="Download the combined signature report as an Excel workbook."
              >
                <FileSpreadsheet size={14} className="mr-1" />
                {downloadingSigReport ? "Generating..." : "Signature report (Excel)"}
              </Button>
            )}
            <Button variant="outline" onClick={() => setTrackerDoc(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {stepsOpen && activeLabId && (
        <ApprovalRoutesDialog labId={activeLabId} routes={workflows} canEdit={!!workflowsData?.can_edit} open={stepsOpen} onOpenChange={setStepsOpen} />
      )}

      {/* ── Per-manual approver mapping (#39) ──────────────────────────── */}
      <Dialog open={approversOpen} onOpenChange={(o) => { if (!o) setApproversOpen(false); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Manual approvers</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Designate who approves policies in a specific manual (department). When a
              manual names an approver for a workflow role, only that person can approve
              that step for policies in the manual. Manuals with no designation use the
              workflow&#8217;s normal role rule.
            </p>
            <div>
              <Label className="text-xs">Manual</Label>
              <Select value={approverManualId} onValueChange={setApproverManualId}>
                <SelectTrigger data-testid="approver-manual-select">
                  <SelectValue placeholder="Pick a manual" />
                </SelectTrigger>
                <SelectContent>
                  {manuals.filter((m) => !outsideManuals(m.id)).map((m) => (
                    <SelectItem key={m.id} value={String(m.id)}>{m.path || m.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {approverManualId && (
              <>
                <div className="border rounded divide-y">
                  {(approversData?.approvers ?? []).length === 0 ? (
                    <div className="p-3 text-xs text-muted-foreground">
                      No designated approvers yet. This manual uses the workflow&#8217;s
                      normal role rule.
                    </div>
                  ) : (
                    (approversData?.approvers ?? []).map((a) => (
                      <div key={a.id} className="flex items-center justify-between px-3 py-2 text-sm">
                        <span>
                          <span className="font-medium">
                            {APPROVER_ROLE_LABELS[a.required_role] || a.required_role}
                          </span>
                          <span className="mx-1 text-muted-foreground">:</span>
                          {a.user_name || a.user_email}
                        </span>
                        {canEditApprovers && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300"
                            onClick={() => removeApproverMutation.mutate(a.id)}
                            data-fn="delete"
                            data-testid={`approver-remove-${a.id}`}
                            disabled={removeApproverMutation.isPending}
                            title="Remove"
                          >
                            <Trash2 size={13} />
                          </Button>
                        )}
                      </div>
                    ))
                  )}
                </div>
                {approversData && !approversData.can_edit && (
                  <p className="text-xs text-muted-foreground" data-testid="approver-admin-note">{DC_LAB_SETTING_ADMIN_ONLY_MESSAGE}</p>
                )}
                {canEditApprovers && (
                <div className="flex items-end gap-2" data-testid="approver-add-row">
                  <div className="flex-1">
                    <Label className="text-xs">Role</Label>
                    <Select value={addApproverRole} onValueChange={setAddApproverRole}>
                      <SelectTrigger><SelectValue placeholder="Role" /></SelectTrigger>
                      <SelectContent>
                        {(approversData?.roleOptions ?? []).map((r) => (
                          <SelectItem key={r} value={r}>{APPROVER_ROLE_LABELS[r] || r}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex-1">
                    <Label className="text-xs">Approver</Label>
                    <Select value={addApproverUserId} onValueChange={setAddApproverUserId}>
                      <SelectTrigger><SelectValue placeholder="Member" /></SelectTrigger>
                      <SelectContent>
                        {(approversData?.members ?? []).map((m) => (
                          <SelectItem key={m.user_id} value={String(m.user_id)}>
                            {m.name || m.email}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <Button
                    onClick={() => addApproverMutation.mutate()}
                    disabled={!addApproverRole || !addApproverUserId || addApproverMutation.isPending}
                  >
                    {addApproverMutation.isPending && <Loader2 className="animate-spin mr-1" size={14} />}
                    Add
                  </Button>
                </div>
                )}
              </>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setApproversOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Approval delegation (#39) ──────────────────────────────────── */}
      <Dialog open={delegationsOpen} onOpenChange={(o) => { if (!o) setDelegationsOpen(false); }}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Approval delegation</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              When a reviewer is out, delegate their approval authority to a stand-in for
              a date window. The delegate inherits only what the delegator could already
              approve, and every signature taken by delegation is recorded with the
              delegator&#8217;s name. Leave Role or Manual as All to delegate all of them.
            </p>
            <div className="border rounded divide-y">
              {(delegationsData?.delegations ?? []).length === 0 ? (
                <div className="p-3 text-xs text-muted-foreground">No delegations yet.</div>
              ) : (
                (delegationsData?.delegations ?? []).map((d) => {
                  const chip = d.status === "active" ? "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300"
                    : d.status === "upcoming" ? "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300"
                    : d.status === "revoked" ? "bg-gray-200 text-gray-600"
                    : "bg-gray-100 text-gray-500";
                  const canRevoke = (d.status === "active" || d.status === "upcoming")
                    && (delegationsData?.callerIsAdmin || d.from_user_id === delegationsData?.callerUserId);
                  return (
                    <div key={d.id} className="flex items-start justify-between px-3 py-2 text-sm gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className={`text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded ${chip}`}>{d.status}</span>
                          <span className="font-medium">{d.from_name || d.from_email}</span>
                          <span className="text-muted-foreground">to</span>
                          <span className="font-medium">{d.to_name || d.to_email}</span>
                        </div>
                        <div className="text-xs text-muted-foreground mt-0.5">
                          {d.required_role ? (APPROVER_ROLE_LABELS[d.required_role] || d.required_role) : "All roles"}
                          {" · "}
                          {d.manual_name ? d.manual_name : "All manuals"}
                          {" · "}
                          {d.starts_on} to {d.ends_on}
                        </div>
                        {d.note && <div className="text-xs text-muted-foreground italic mt-0.5">{d.note}</div>}
                      </div>
                      {canRevoke && (
                        <Button size="sm" variant="ghost" className="h-7 text-red-600 hover:text-red-700 shrink-0 dark:text-red-400 dark:hover:text-red-300"
                          onClick={() => revokeDelegationMutation.mutate(d.id)}
                          disabled={revokeDelegationMutation.isPending} title="Revoke">
                          Revoke
                        </Button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
            <div className="border-t pt-3 space-y-3">
              <div className="text-xs font-medium text-muted-foreground">New delegation</div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="text-xs">From (delegator)</Label>
                  {delegationsData?.callerIsAdmin ? (
                    <Select value={delFrom} onValueChange={setDelFrom}>
                      <SelectTrigger data-testid="deleg-from"><SelectValue placeholder="Reviewer" /></SelectTrigger>
                      <SelectContent>
                        {(delegationsData?.members ?? []).map((m) => (
                          <SelectItem key={m.user_id} value={String(m.user_id)}>{m.name || m.email}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <div className="text-sm py-2 px-1 text-muted-foreground">You</div>
                  )}
                </div>
                <div>
                  <Label className="text-xs">To (delegate)</Label>
                  <Select value={delTo} onValueChange={setDelTo}>
                    <SelectTrigger data-testid="deleg-to"><SelectValue placeholder="Stand-in" /></SelectTrigger>
                    <SelectContent>
                      {(delegationsData?.members ?? []).map((m) => (
                        <SelectItem key={m.user_id} value={String(m.user_id)}>{m.name || m.email}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs">Role</Label>
                  <Select value={delRole} onValueChange={setDelRole}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__any__">All roles</SelectItem>
                      {(delegationsData?.roleOptions ?? []).map((r) => (
                        <SelectItem key={r} value={r}>{APPROVER_ROLE_LABELS[r] || r}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs">Manual</Label>
                  <Select value={delManual} onValueChange={setDelManual}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__any__">All manuals</SelectItem>
                      {(delegationsData?.manuals ?? []).map((m) => (
                        <SelectItem key={m.id} value={String(m.id)}>{m.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs">Starts</Label>
                  <Input type="date" value={delStart} onChange={(e) => setDelStart(e.target.value)} data-testid="deleg-start" />
                </div>
                <div>
                  <Label className="text-xs">Ends</Label>
                  <Input type="date" value={delEnd} onChange={(e) => setDelEnd(e.target.value)} data-testid="deleg-end" />
                </div>
              </div>
              <div>
                <Label className="text-xs">Note (optional)</Label>
                <Textarea value={delNote} onChange={(e) => setDelNote(e.target.value)} rows={2} placeholder="e.g. Covering for annual leave" />
              </div>
              <Button
                onClick={() => createDelegationMutation.mutate()}
                disabled={
                  createDelegationMutation.isPending ||
                  !delTo || !delStart || !delEnd ||
                  (!!delegationsData?.callerIsAdmin && !delFrom)
                }
                data-testid="deleg-create"
              >
                {createDelegationMutation.isPending && <Loader2 className="animate-spin mr-1" size={14} />}
                Create delegation
              </Button>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDelegationsOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Customizable reminder email templates (#39) ────────────────── */}
      <Dialog open={emailTemplatesOpen} onOpenChange={(o) => { if (!o) setEmailTemplatesOpen(false); }}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Email notices and review reminders</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {activeLabId && <DcEmailNotices labId={activeLabId} />}
            <p className="text-sm text-muted-foreground">
              Customize the three automated policy review-reminder emails, or leave them on the
              default. Available merge fields:{" "}
              {(emailTemplatesData?.mergeFields ?? []).map((f) => (
                <code key={f} className="text-[11px] bg-muted rounded px-1 mx-0.5">{`{{${f}}}`}</code>
              ))}
            </p>
            {(emailTemplatesData?.templates ?? []).map((t) => (
              <div key={t.reminder_type} className="border rounded p-2 space-y-2" data-testid={`email-template-${t.reminder_type}`}>
                <div className="flex items-center justify-between">
                  <span className="font-medium text-sm">{REMINDER_TYPE_LABELS[t.reminder_type] || t.reminder_type}</span>
                  <span className="text-[11px] text-muted-foreground">{t.is_custom ? "Custom" : "Default"}</span>
                </div>
                <div>
                  <Label className="text-xs">Subject</Label>
                  <Input
                    value={editTemplates[t.reminder_type]?.subject ?? ""}
                    onChange={(e) => setEditTemplates((m) => ({ ...m, [t.reminder_type]: { ...m[t.reminder_type], subject: e.target.value } }))}
                  />
                </div>
                <div>
                  <Label className="text-xs">Body (HTML)</Label>
                  <Textarea
                    rows={5}
                    className="font-mono text-xs"
                    value={editTemplates[t.reminder_type]?.body_html ?? ""}
                    onChange={(e) => setEditTemplates((m) => ({ ...m, [t.reminder_type]: { ...m[t.reminder_type], body_html: e.target.value } }))}
                  />
                </div>
                <div className="flex gap-2 justify-end">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => resetTemplateMutation.mutate(t.reminder_type)}
                    disabled={!t.is_custom || resetTemplateMutation.isPending}
                  >
                    Reset to default
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => saveTemplateMutation.mutate(t.reminder_type)}
                    disabled={saveTemplateMutation.isPending}
                    data-testid={`save-template-${t.reminder_type}`}
                  >
                    Save
                  </Button>
                </div>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEmailTemplatesOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Complete attestation modal ─────────────────────────────── */}
      <Dialog
        open={!!attestTarget}
        onOpenChange={(open) => {
          if (!open) {
            setAttestTarget(null);
            setAttestTypedName("");
            attestCred.reset();
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Attest to: {attestTarget?.title}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <SignaturePrompt
              cred={attestCred}
              typedName={attestTypedName}
              onTypedName={setAttestTypedName}
              reason={(how) => (
                <>
                  By submitting this form you confirm that you have read and understood the current
                  version of this policy. Typed name plus{" "}
                  {how === "sso" ? `your ${attestCred.hospital?.name ?? "hospital"} sign-in` : "password"} is your 21 CFR Part 11 electronic
                  signature; a sha256 of the current version is captured at attest time.
                </>
              )}
              testIds={{ name: "attest-name", password: "attest-password" }}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAttestTarget(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => attestCompleteMutation.mutate()}
              disabled={
                attestCompleteMutation.isPending ||
                attestTypedName.trim().length < 2 ||
                !attestCred.ready
              }
            >
              {attestCompleteMutation.isPending && (
                <Loader2 className="animate-spin mr-1" size={14} />
              )}
              I attest
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Rename / edit metadata modal ─────────────────────────────── */}
      <Dialog
        open={!!renameDoc}
        onOpenChange={(open) => {
          if (!open) setRenameDoc(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Edit document details</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label className="text-xs">Title</Label>
              <Input
                value={renameTitle}
                onChange={(e) => setRenameTitle(e.target.value)}
              />
            </div>
            <div>
              <Label className="text-xs">Document number (your lab's own, unique in this lab)</Label>
              <Input
                value={renameDocNumber}
                onChange={(e) => setRenameDocNumber(e.target.value)}
                maxLength={60}
                data-testid="edit-doc-number"
              />
            </div>
            <div>
              <Label className="text-xs">Document type</Label>
              <Select value={renameDocType} onValueChange={setRenameDocType}>
                <SelectTrigger data-testid="edit-doc-type">
                  <SelectValue placeholder="No type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_TYPE}>No type</SelectItem>
                  {POLICY_DOC_TYPES.map((t) => (
                    <SelectItem key={t.key} value={t.key}>{t.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Description</Label>
              <Textarea
                value={renameDescription}
                onChange={(e) => setRenameDescription(e.target.value)}
                rows={2}
              />
            </div>
            <div>
              <Label className="text-xs">Manual</Label>
              <Select value={renameManualId} onValueChange={setRenameManualId}>
                <SelectTrigger>
                  <SelectValue placeholder="Unassigned" />
                </SelectTrigger>
                <SelectContent>
                  {manuals.filter((m) => !outsideManuals(m.id)).map((m) => (
                    <SelectItem key={m.id} value={String(m.id)}>
                      {m.path || m.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenameDoc(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => renameMutation.mutate()}
              disabled={renameMutation.isPending || renameTitle.trim().length < 2}
            >
              {renameMutation.isPending && (
                <Loader2 className="animate-spin mr-1" size={14} />
              )}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Move to a different manual modal ──────────────────────────── */}
      <Dialog
        open={!!moveDoc}
        onOpenChange={(open) => {
          if (!open) setMoveDoc(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Move to a different manual</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {moveDoc && (
              <p className="text-sm text-muted-foreground">{moveDoc.title}</p>
            )}
            <div>
              <Label className="text-xs">Manual</Label>
              <Select value={moveManualId} onValueChange={setMoveManualId}>
                <SelectTrigger>
                  <SelectValue placeholder="Unassigned" />
                </SelectTrigger>
                <SelectContent>
                  {!dcLimit.limited && <SelectItem value={MOVE_UNASSIGNED}>Unassigned</SelectItem>}
                  {manuals.filter((m) => !outsideManuals(m.id)).map((m) => (
                    <SelectItem key={m.id} value={String(m.id)}>
                      {m.path || m.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="mt-1 text-xs text-muted-foreground">
                Filing only. This does not change the policy content, its
                approval, or its review date.
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMoveDoc(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => moveMutation.mutate()}
              disabled={
                moveMutation.isPending ||
                (moveDoc
                  ? moveManualId ===
                    (moveDoc.manual_id
                      ? String(moveDoc.manual_id)
                      : MOVE_UNASSIGNED)
                  : true)
              }
            >
              {moveMutation.isPending && (
                <Loader2 className="animate-spin mr-1" size={14} />
              )}
              Move
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
