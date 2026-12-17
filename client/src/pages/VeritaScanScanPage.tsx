import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { labTodayIso } from "@/lib/labDate";
import { Link, useParams } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/components/AuthContext";
import { API_BASE, responseErrorText } from "@/lib/queryClient";
import { useFreshRecord } from "@/lib/freshRecord";
import { authHeaders } from "@/lib/auth";
import { downloadPdfToken } from "@/lib/utils";
import { saveAs } from "file-saver";
import { useIsReadOnly } from "@/components/SubscriptionBanner";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  SCAN_ITEMS,
  DOMAINS,
  DOMAIN_COLORS,
  STATUS_COLORS,
  type ScanItem,
  type ScanDomain,
  type ScanStatus,
  isVeritaCheckEvidence,
} from "@/lib/veritaScanData";
import { displayRef, refSourceVerified, unverifiedRefNote, SCAN_ITEM_REFS } from "@shared/accreditorRefs";
import { clepRef, clepShownFor, CLEP_PENDING, CLEP_REFS_SIGNED_OFF } from "@shared/clepRefs";
import {
  ArrowLeft,
  Download,
  FileText,
  FileSpreadsheet,
  Save,
  Check,
  ChevronDown,
  ChevronUp,
  Loader2,
  Link2,
  X,
  ExternalLink,
  Plus,
  Search,
  GraduationCap,
  Eye,
  EyeOff,
  UserRound,
  Copy,
  Paperclip,
} from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useLabRoute } from "@/hooks/useLabRoute";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useMemberships } from "@/hooks/useMemberships";
import { AssignPersonDialog } from "@/components/AssignPersonDialog";
import { BulkSetDialog, CopyToLabDialog } from "@/components/ScanBulkDialogs";
import { Checkbox } from "@/components/ui/checkbox";
import { LinkedDocDialog, docFlag, docLabel, type LinkedDoc } from "@/components/LinkedDcDocument";
import { labDayOf } from "@/lib/labDate";
import { downloadFile, ReasonDialog } from "@/components/equipment/equipmentShared";
import { SCAN_FILE_ACCEPT, SCAN_FILE_ATTESTATION, SCAN_FILE_MAX_MB, SCAN_FILE_TYPES, type ScanItemFile } from "@shared/scanItemFiles";
import { ScanItemChangesBanner, ScanItemChangesProvider, ScanItemUpdatedMark } from "@/components/ScanItemChanges";

// ─── Types ───────────────────────────────────────────────────────────────────

interface ScanMeta {
  id: number;
  name: string;
  createdAt: string;
  updatedAt: string;
  // VeritaScan teaching mode (Build #7).
  is_teaching?: number;
  teaching_intro?: string | null;
}

interface ItemState {
  itemId: number;
  status: ScanStatus;
  notes: string;
  owner: string;
  // The owner is a person on the lab (B6); `owner` is then their name, changed only by the picker.
  ownerUserId?: number | null;
  dueDate: string;
  completionSource?: string;
  completionLink?: string;
  completionNote?: string;
  // Instructional explanation shown in the Teaching View. Distinct from
  // `notes`, which is the assessment finding.
  teachingNote?: string;
  // A carried answer nobody has reviewed (B7). `status` stays Not Assessed, so it counts nowhere, until
  // someone gives the item a status or sets the carried answer aside (clearCarried, read by the save).
  carriedPending?: boolean;
  carriedStatus?: ScanStatus;
  carriedFromName?: string;
  carriedFromDate?: string;
  clearCarried?: boolean;
}

// Global running-tally ordinal map. Iterates DOMAINS in display order,
// then items within each domain in array order, assigning a sequential
// 1-based number. Per operator preference (2026-05-10): users want a
// single running tally across the whole report (e.g. 1..173) rather than
// per-domain ordinals (1..N reset per domain). Computed once at module
// load since SCAN_ITEMS and DOMAINS are static.
const GLOBAL_ORDINALS: Record<number, number> = (() => {
  const map: Record<number, number> = {};
  let n = 0;
  for (const domain of DOMAINS) {
    for (const item of SCAN_ITEMS.filter((i) => i.domain === domain)) {
      n++;
      map[item.id] = n;
    }
  }
  return map;
})();

// Build the initial flat map of all SCAN_ITEMS (count is dynamic).
function buildInitialItems(): Record<number, ItemState> {
  const map: Record<number, ItemState> = {};
  for (const item of SCAN_ITEMS) {
    map[item.id] = {
      itemId: item.id,
      status: "Not Assessed",
      notes: "",
      owner: "",
      dueDate: "",
      teachingNote: "",
    };
  }
  return map;
}

// ─── Score helpers ────────────────────────────────────────────────────────────

function domainStats(
  domain: ScanDomain,
  items: Record<number, ItemState>
): { compliant: number; total: number; na: number; gap: number; notAssessed: number } {
  const domainItems = SCAN_ITEMS.filter((i) => i.domain === domain);
  let compliant = 0, na = 0, gap = 0, notAssessed = 0;
  for (const di of domainItems) {
    const s = items[di.id]?.status ?? "Not Assessed";
    if (s === "Compliant") compliant++;
    else if (s === "N/A") na++;
    else if (s === "Needs Attention" || s === "Immediate Action") gap++;
    else notAssessed++;
  }
  return { compliant, total: domainItems.length, na, gap, notAssessed };
}

function overallScore(items: Record<number, ItemState>): number | null {
  let compliant = 0, na = 0, assessed = 0;
  for (const id in items) {
    const s = items[id].status;
    if (s === "N/A") na++;
    else if (s !== "Not Assessed") {
      assessed++;
      if (s === "Compliant") compliant++;
    }
  }
  const denom = SCAN_ITEMS.length - na;
  if (assessed === 0 || denom === 0) return null;
  return (compliant / denom) * 100;
}

function scoreColor(pct: number | null) {
  if (pct === null) return "text-muted-foreground";
  if (pct >= 80) return "text-emerald-600 dark:text-emerald-400";
  if (pct >= 60) return "text-amber-600 dark:text-amber-400";
  return "text-red-600 dark:text-red-400";
}

function scoreBg(pct: number | null) {
  if (pct === null) return "bg-muted";
  if (pct >= 80) return "bg-emerald-500";
  if (pct >= 60) return "bg-amber-500";
  return "bg-red-500";
}

// ─── Row left-border based on status ─────────────────────────────────────────
function rowBorderClass(status: ScanStatus): string {
  switch (status) {
    case "Immediate Action":
      return "border-l-2 border-l-red-400 bg-red-50/30 dark:bg-red-950/10";
    case "Needs Attention":
      return "border-l-2 border-l-amber-400 bg-amber-50/30 dark:bg-amber-950/10";
    case "Compliant":
      return "border-l-2 border-l-emerald-300 opacity-80";
    case "N/A":
      return "border-l-2 border-l-muted-foreground/20 opacity-60";
    default:
      return "border-l-2 border-l-transparent";
  }
}

// ─── Citation badge ───────────────────────────────────────────────────────────
// Phase 3.5 (2026-05-01): badges are now gated by the lab's accreditation_choice
// surfaced from /api/account/settings. CFR is always shown (every CLIA lab is
// bound by it). TJC, CAP, AABB, COLA each render only when the lab's choice
// includes that accreditor. "CAP+AABB" -> CAP and AABB both render. "CLIA"
// (no accreditor) -> only CFR renders.
// NYS PR 1 (2026-12-17): the page adds "+CLEP" to the choice for a NYS-CLEP laboratory once any item carries a CLEP
// reference (shared/clepRefs.ts clepShownFor), so the CLEP badge renders only there; a CLIA laboratory's choice never has it.
function choiceIncludes(choice: string, body: "TJC" | "CAP" | "AABB" | "COLA" | "CLEP"): boolean {
  if (!choice) return false;
  const parts = choice.split("+").map((p) => p.trim().toUpperCase());
  return parts.includes(body);
}

function CitationRow({
  item,
  expanded,
  accreditationChoice,
}: {
  item: ScanItem;
  expanded: boolean;
  accreditationChoice: string;
}) {
  if (!expanded) return null;
  const showTjc = choiceIncludes(accreditationChoice, "TJC") && item.tjc && item.tjc !== "N/A";
  const showCap = choiceIncludes(accreditationChoice, "CAP") && item.cap && item.cap !== "N/A";
  // BUG-191 follow-up (2026-12-03): the items' COLA criteria and AABB standards are checked and show, blank where none
  // applies (shared/accreditorRefs.ts SCAN_ITEM_REFS). The data holds numbers only; the badge names the accreditor.
  const aabb = displayRef("AABB", item.aabb, SCAN_ITEM_REFS);
  const cola = displayRef("COLA", item.cola, SCAN_ITEM_REFS);
  const showAabb = choiceIncludes(accreditationChoice, "AABB") && aabb && aabb !== "N/A";
  const showCola = choiceIncludes(accreditationChoice, "COLA") && cola && cola !== "N/A";
  const clep = clepRef(item.clep);
  const showClep = choiceIncludes(accreditationChoice, "CLEP") && clep !== "";
  const showCfr = item.cfr && item.cfr !== "N/A";
  return (
    <div className="flex flex-wrap gap-1.5 mt-1.5">
      {showTjc && (
        <span className="text-[10px] font-mono bg-blue-50 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 rounded px-1.5 py-0.5">
          TJC {item.tjc}
        </span>
      )}
      {showCap && (
        <span className="text-[10px] font-mono bg-violet-50 dark:bg-violet-950/30 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800 rounded px-1.5 py-0.5">
          CAP {item.cap}
        </span>
      )}
      {showAabb && (
        <span data-testid={`ref-aabb-${item.id}`} title={refSourceVerified("AABB", SCAN_ITEM_REFS) ? undefined : unverifiedRefNote(["AABB"], SCAN_ITEM_REFS)} className="text-[10px] font-mono bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 rounded px-1.5 py-0.5">
          AABB {aabb}
        </span>
      )}
      {showCola && (
        <span data-testid={`ref-cola-${item.id}`} title={refSourceVerified("COLA", SCAN_ITEM_REFS) ? undefined : unverifiedRefNote(["COLA"], SCAN_ITEM_REFS)} className="text-[10px] font-mono bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 rounded px-1.5 py-0.5">
          COLA {cola}
        </span>
      )}
      {showClep && (
        <span
          data-testid={`ref-clep-${item.id}`}
          title={CLEP_REFS_SIGNED_OFF ? "New York State CLEP standard(s)" : "New York State CLEP standard(s). Pending review by Veritas Lab Services; may change."}
          className="text-[10px] font-mono bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 rounded px-1.5 py-0.5"
        >
          CLEP {clep}{CLEP_REFS_SIGNED_OFF ? "" : <span className="font-sans italic opacity-80"> ({CLEP_PENDING})</span>}
        </span>
      )}
      {showCfr && (
        <span className="text-[10px] font-mono bg-slate-50 dark:bg-slate-800/40 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded px-1.5 py-0.5">
          {item.cfr}
        </span>
      )}
    </div>
  );
}

// ─── Evidence-of-compliance linking ─────────────────────────────────────────
// The per-item evidence model already lives server-side: lab_documents (URL
// pointers) + document_checklist_links, with a coverage rollup endpoint. This
// surfaces it on the scan walk so a user sitting on an item can see and attach
// the documents that prove it, instead of only linking from the Library side.
// No new store. Coverage is fetched ONCE for the whole lab (one query, not one
// per row) and sliced by checklist_item_id. Creating a brand-new document
// stays in the Library, where the governed owner / effective-date / review
// fields are collected; here we link documents that already exist.
interface CoverageRow {
  document_id: number;
  title: string;
  display_label: string | null;
  document_type: string;
  external_url: string;
  storage_provider: string | null;
  status: string;
  review_due_date: string | null;
  link_id: number;
  checklist_item_id: number;
  link_notes: string | null;
  linked_at: string;
}

// A VeritaDC document linked to an item (B8; server/inspectionLinks.ts), beside the web-address evidence.
type DcLink = LinkedDoc & { link_id: number; checklist_item_id: number };

interface EvidenceCtx {
  byItem: Record<number, CoverageRow[]>;
  dcByItem: Record<number, DcLink[]>;
  // Files attached to an item (B21; server/veritascanItemFiles.ts). Veritas support doesn't attach or remove them.
  filesByItem: Record<number, ScanItemFile[]>;
  canAttach: boolean;
  labId: number | null;
  readOnly: boolean;
  invalidate: () => void;
  openDoc: (d: LinkedDoc) => void;
}

const SCAN_DOC_TYPE_LABELS: Record<string, string> = {
  policy: "Policy",
  procedure: "Procedure",
  training_record: "Training record",
  competency: "Competency",
  validation_study: "Validation study",
  equipment_log: "Equipment log",
  regulatory_record: "Regulatory record",
  other: "Other",
};
function scanDocTypeLabel(v: string): string {
  return SCAN_DOC_TYPE_LABELS[v] || v;
}

// Picker: attach a document already catalogued in the lab's evidence library.
function EvidencePicker({
  itemId,
  labId,
  alreadyLinkedDocIds,
  alreadyLinkedDcIds,
  onClose,
  onLinked,
}: {
  itemId: number;
  labId: number;
  alreadyLinkedDocIds: Set<number>;
  alreadyLinkedDcIds: Set<number>;
  onClose: () => void;
  onLinked: () => void;
}) {
  const { toast } = useToast();
  const labRoute = useLabRoute();
  const [search, setSearch] = useState("");
  // Which evidence to pick from: the lab's VeritaDC documents, or the web addresses in the evidence library.
  const [source, setSource] = useState<"veritadc" | "library">("veritadc");
  const [term, setTerm] = useState("");
  useEffect(() => { const t = setTimeout(() => setTerm(search.trim()), 250); return () => clearTimeout(t); }, [search]);
  const dcQuery = useQuery<LinkedDoc[]>({
    queryKey: [`/api/labs/${labId}/veritascan/policy-candidates`, term],
    refetchOnMount: "always",
    placeholderData: (prev) => prev,
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/policy-candidates?q=${encodeURIComponent(term)}`, { headers: authHeaders() });
      if (!res.ok) throw new Error(await responseErrorText(res, "Could not load your VeritaDC™ documents"));
      return res.json();
    },
  });
  const linkDc = useMutation({
    mutationFn: async (documentId: number) => {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/checklist/items/${itemId}/policy-links`, {
        method: "POST", headers: { "Content-Type": "application/json", ...authHeaders() }, body: JSON.stringify({ document_id: documentId }),
      });
      if (!res.ok) throw new Error(await responseErrorText(res, "Could not link that document"));
      return res.json();
    },
    onSuccess: () => { toast({ title: "Document linked" }); onLinked(); onClose(); },
    onError: (err: Error) => toast({ title: "Could not link the document", description: err.message, variant: "destructive" }),
  });

  const docsQuery = useQuery<any[]>({
    queryKey: [`/api/labs/${labId}/veritascan/documents`, "evidence-picker"],
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/documents`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`Failed to load documents (${res.status})`);
      return res.json();
    },
  });

  const linkMutation = useMutation({
    mutationFn: async (docId: number) => {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/documents/${docId}/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ checklist_item_id: itemId }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error || `Link failed (${res.status})`);
      }
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Evidence linked" });
      onLinked();
      onClose();
    },
    onError: (err: Error) => toast({ title: "Could not link evidence", description: err.message, variant: "destructive" }),
  });

  const docs = (docsQuery.data || []).filter((d: any) => d.status !== "archived" && !alreadyLinkedDocIds.has(d.id));
  const lower = search.toLowerCase();
  const filtered = lower
    ? docs.filter((d: any) =>
        (d.title || "").toLowerCase().includes(lower) ||
        (d.display_label || "").toLowerCase().includes(lower) ||
        scanDocTypeLabel(d.document_type).toLowerCase().includes(lower))
    : docs;

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Link evidence to this item</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" className="h-7 text-xs" variant={source === "veritadc" ? "default" : "outline"} onClick={() => setSource("veritadc")} data-testid="evidence-source-veritadc">VeritaDC™ document</Button>
            <Button type="button" size="sm" className="h-7 text-xs" variant={source === "library" ? "default" : "outline"} onClick={() => setSource("library")} data-testid="evidence-source-library">Evidence library (web address)</Button>
          </div>
          <p className="text-xs text-muted-foreground">
            {source === "veritadc"
              ? "Pick an approved document. The link opens its current approved version here in the app."
              : <>Attach a document from your VeritaScan&#174; evidence library. Links point to your file in SharePoint, Drive, or OneDrive; VeritaAssure&#174; stores the pointer, never the file.</>}
          </p>
          <div className="relative">
            <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              placeholder={source === "veritadc" ? "Search your documents" : "Search the evidence library"}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-9 pl-8"
              data-testid="input-evidence-search"
            />
          </div>
          {source === "veritadc" ? (
            <div className="max-h-[46vh] overflow-y-auto space-y-1">
              {(dcQuery.data ?? []).filter((d) => !alreadyLinkedDcIds.has(d.document_id)).map((d) => (
                <button
                  key={d.document_id}
                  type="button"
                  onClick={() => linkDc.mutate(d.document_id)}
                  disabled={linkDc.isPending}
                  className="w-full text-left p-2 rounded border hover:bg-muted/50 transition-colors disabled:opacity-50"
                  data-testid={`evidence-pick-dc-${d.document_id}`}
                >
                  <span className="flex items-center gap-1.5 text-xs font-medium">
                    <FileText className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span className="truncate">{docLabel(d)}</span>
                  </span>
                  <span className="block text-[10px] text-muted-foreground mt-0.5">
                    {docFlag(d) ?? (d.next_review_date ? `Review due ${d.next_review_date}` : "Approved")}{d.revision_in_progress ? ", a revision is in progress" : ""}
                  </span>
                </button>
              ))}
              {(dcQuery.data ?? []).filter((d) => !alreadyLinkedDcIds.has(d.document_id)).length === 0 && (
                <p className="text-xs text-muted-foreground italic py-6 text-center">
                  {dcQuery.isLoading ? "Loading your documents…" : dcQuery.error ? (dcQuery.error as Error).message : "No approved documents match."}
                </p>
              )}
            </div>
          ) : (
          <div className="max-h-[46vh] overflow-y-auto space-y-1">
            {filtered.map((d: any) => (
              <button
                key={d.id}
                type="button"
                onClick={() => linkMutation.mutate(d.id)}
                disabled={linkMutation.isPending}
                className="w-full text-left p-2 rounded border hover:bg-muted/50 transition-colors disabled:opacity-50"
                data-testid={`evidence-pick-${d.id}`}
              >
                <div className="flex items-center gap-1.5 text-xs font-medium">
                  <FileText className="h-3.5 w-3.5 text-primary shrink-0" />
                  <span className="truncate">{d.display_label || d.title}</span>
                </div>
                <div className="text-[10px] text-muted-foreground mt-0.5">
                  {scanDocTypeLabel(d.document_type)}
                  {d.storage_provider ? ` · ${d.storage_provider}` : ""}
                </div>
              </button>
            ))}
            {filtered.length === 0 && (
              <p className="text-xs text-muted-foreground italic py-6 text-center">
                {docsQuery.isLoading ? "Loading library…" : "No matching documents in the library."}
              </p>
            )}
          </div>
          )}
        </div>
        <DialogFooter className="sm:justify-between gap-2">
          <Button asChild variant="ghost" size="sm">
            <Link href={labRoute("/veritascan/documents")}>
              <Plus className="h-3.5 w-3.5 mr-1" />
              Add a new document in the Library
            </Link>
          </Button>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const fileSize = (n: number | null) => (n == null ? "" : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

// Attach files to an item (B21; server/veritascanItemFiles.ts): one or more, each its own upload, after the person confirms the
// file holds no patient information. A file that reads like patient information is still stored, with a warning to the person.
function AttachFilesDialog({ itemId, labId, onClose, onAttached }: { itemId: number; labId: number; onClose: () => void; onAttached: () => void }) {
  const { toast } = useToast();
  const [files, setFiles] = useState<File[]>([]);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const tooBig = files.filter((f) => f.size > SCAN_FILE_MAX_MB * 1024 * 1024);
  async function send() {
    if (!files.length) { toast({ title: "Choose a file", variant: "destructive" }); return; }
    if (!ack) { toast({ title: "Confirm the file contains no patient information", variant: "destructive" }); return; }
    if (tooBig.length) { toast({ title: `The file is too large (the limit is ${SCAN_FILE_MAX_MB} MB).`, description: tooBig.map((f) => f.name).join(", "), variant: "destructive" }); return; }
    setBusy(true);
    const failed: string[] = [], warnings: string[] = [];
    let sent = 0;
    try {
      for (const f of files) {
        const fd = new FormData();
        fd.append("hipaaAcknowledged", "true");
        fd.append("file", f);
        const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/checklist/items/${itemId}/files`, { method: "POST", headers: authHeaders(), body: fd });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { failed.push(`${f.name}: ${data.error || "Could not attach the file"}`); continue; }
        sent++;
        if (data.phiWarning) warnings.push(`${f.name}: ${data.phiWarning}`);
      }
    } finally { setBusy(false); }
    if (sent) onAttached();
    if (failed.length) toast({ title: sent ? `${sent} attached, ${failed.length} not attached` : "Could not attach the file", description: failed.join(" "), variant: "destructive" });
    if (warnings.length) toast({ title: "Check the file for patient information", description: warnings.join(" "), variant: "destructive" });
    if (!failed.length && !warnings.length) toast({ title: sent === 1 ? "File attached" : `${sent} files attached` });
    if (!failed.length) onClose();
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto" data-testid="attach-files-dialog">
        <DialogHeader>
          <DialogTitle>Attach files to this item</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">
            Each file is stored with this checklist item in VeritaScan&#174; and shows on every scan of this lab and on Inspection Proof. For a controlled document with versions and approval, use VeritaDC&#8482; and link it instead.
          </p>
          <div>
            <label className="text-xs font-medium" htmlFor={`attach-input-${itemId}`}>Files</label>
            <Input id={`attach-input-${itemId}`} type="file" multiple accept={SCAN_FILE_ACCEPT} className="h-9 text-xs mt-1" onChange={(e) => setFiles(Array.from(e.target.files ?? []))} data-testid="attach-files-input" />
            <p className="text-[11px] text-muted-foreground mt-1">{SCAN_FILE_TYPES}, up to {SCAN_FILE_MAX_MB} MB each.</p>
            {files.length > 0 && (
              <ul className="mt-1.5 space-y-0.5 text-xs" data-testid="attach-files-chosen">
                {files.map((f, i) => (
                  <li key={i} className={`flex items-center gap-1.5 ${tooBig.includes(f) ? "text-destructive" : ""}`}>
                    <Paperclip className="h-3 w-3 shrink-0" />
                    <span className="break-all">{f.name}</span>
                    <span className="text-muted-foreground shrink-0">{fileSize(f.size)}{tooBig.includes(f) ? ", too large" : ""}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <label className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100">
            <Checkbox checked={ack} onCheckedChange={(v) => setAck(v === true)} className="mt-0.5" data-testid="attach-files-ack" />
            <span>{SCAN_FILE_ATTESTATION}</span>
          </label>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={send} disabled={busy || !files.length || !ack} data-testid="attach-files-send">
            {busy ? "Uploading..." : files.length > 1 ? `Upload ${files.length} files` : "Upload"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// The files on an item: name, who added it and when; opens for anyone who reads the scan; an editor removes one with a reason.
function ItemFiles({ itemId, ctx, files, canEdit }: { itemId: number; ctx: EvidenceCtx; files: ScanItemFile[]; canEdit: boolean }) {
  const { toast } = useToast();
  const [removing, setRemoving] = useState<ScanItemFile | null>(null);
  if (!files.length) return null;
  return (
    <ul className="mt-1.5 space-y-1" data-testid={`item-files-${itemId}`}>
      {files.map((f) => (
        <li key={f.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]" data-testid={`item-file-${f.id}`}>
          <Paperclip className="h-3 w-3 text-muted-foreground shrink-0" />
          <button
            type="button"
            className="text-primary underline break-all text-left inline-flex items-center gap-1"
            onClick={async () => { const err = await downloadFile(`${API_BASE}/api/labs/${ctx.labId}/veritascan/checklist/items/${itemId}/files/${f.id}`, f.original_filename); if (err) toast({ title: err, variant: "destructive" }); }}
            data-testid={`item-file-open-${f.id}`}
          >
            <Download className="h-3 w-3 shrink-0" />{f.original_filename}
          </button>
          <span className="text-muted-foreground">{[fileSize(f.file_size), f.uploaded_by_name ? `added by ${f.uploaded_by_name}` : "added", labDayOf(f.uploaded_at)].filter(Boolean).join(" · ")}</span>
          {canEdit && (
            <button type="button" className="text-muted-foreground hover:text-foreground underline" onClick={() => setRemoving(f)} data-testid={`item-file-remove-${f.id}`} data-fn="delete">Remove</button>
          )}
        </li>
      ))}
      <ReasonDialog
        open={!!removing}
        title="Remove this file"
        confirmLabel="Remove file"
        destructive
        description={`${removing?.original_filename ?? ""} stops showing on this item and on Inspection Proof. The audit trail keeps its name, who removed it and why.`}
        label="Why is it being removed"
        testId="item-file-remove-dialog"
        onClose={() => setRemoving(null)}
        onConfirm={async (reason) => {
          const res = await fetch(`${API_BASE}/api/labs/${ctx.labId}/veritascan/checklist/items/${itemId}/files/${removing!.id}/remove`, { method: "POST", headers: { "Content-Type": "application/json", ...authHeaders() }, body: JSON.stringify({ reason }) });
          if (!res.ok) { toast({ title: await responseErrorText(res, "Could not remove the file"), variant: "destructive" }); return false; }
          toast({ title: "File removed" });
          ctx.invalidate();
          return true;
        }}
      />
    </ul>
  );
}

// Per-item evidence chips + an add/remove affordance. Renders nothing on rows
// with no evidence when the user cannot edit (read-only or legacy no-lab route),
// so the walk stays uncluttered.
function ItemEvidence({ itemId, ctx }: { itemId: number; ctx: EvidenceCtx }) {
  const { toast } = useToast();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const rows = ctx.byItem[itemId] || [];
  const dcRows = ctx.dcByItem[itemId] || [];
  const files = ctx.filesByItem[itemId] || [];
  const canEdit = !ctx.readOnly && !!ctx.labId;
  const canAttach = canEdit && ctx.canAttach;
  const unlinkDc = useMutation({
    mutationFn: async (row: DcLink) => {
      const res = await fetch(`${API_BASE}/api/labs/${ctx.labId}/veritascan/checklist/items/${itemId}/policy-links/${row.link_id}`, { method: "DELETE", headers: authHeaders() });
      if (!res.ok) throw new Error(await responseErrorText(res, "Could not remove that link"));
      return res.json();
    },
    onSuccess: () => ctx.invalidate(),
    onError: (err: Error) => toast({ title: "Could not remove evidence", description: err.message, variant: "destructive" }),
  });

  const unlinkMutation = useMutation({
    mutationFn: async (row: CoverageRow) => {
      const res = await fetch(
        `${API_BASE}/api/labs/${ctx.labId}/veritascan/documents/${row.document_id}/links/${row.link_id}`,
        { method: "DELETE", headers: authHeaders() },
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error || `Remove failed (${res.status})`);
      }
      return res.json();
    },
    onSuccess: () => ctx.invalidate(),
    onError: (err: Error) => toast({ title: "Could not remove evidence", description: err.message, variant: "destructive" }),
  });

  if (rows.length === 0 && dcRows.length === 0 && files.length === 0 && !canEdit) return null;

  return (
    <>
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground mr-0.5">
        <Link2 className="h-3 w-3" />
        Evidence
      </span>
      {dcRows.map((d) => (
        <span
          key={`dc${d.link_id}`}
          className={`inline-flex items-center gap-1.5 max-w-full rounded-md border px-2 py-0.5 text-[11px] ${docFlag(d) ? "border-amber-400/60 bg-amber-50 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200" : "border-primary/20 bg-primary/10 text-primary"}`}
          title={docFlag(d) ? `VeritaDC™: ${docLabel(d)}. ${docFlag(d)}` : `VeritaDC™: ${docLabel(d)}`}
        >
          <FileText className="h-3 w-3 shrink-0" />
          <button type="button" className="truncate max-w-[220px] hover:underline" onClick={() => ctx.openDoc(d)} data-testid={`evidence-open-dc-${d.link_id}`}>{docLabel(d)}</button>
          {docFlag(d) && <span className="shrink-0">({docFlag(d)})</span>}
          {canEdit && (
            <button type="button" onClick={() => unlinkDc.mutate(d)} disabled={unlinkDc.isPending} className="ml-0.5 opacity-70 hover:opacity-100" title="Remove this evidence link" data-testid={`evidence-unlink-dc-${d.link_id}`} data-fn="delete">
              <X className="h-3 w-3" />
            </button>
          )}
        </span>
      ))}
      {rows.map((row) => (
        <span
          key={row.link_id}
          className="inline-flex items-center gap-1.5 max-w-full rounded-md border border-primary/20 bg-primary/10 text-primary px-2 py-0.5 text-[11px]"
          title={`${scanDocTypeLabel(row.document_type)}: ${row.title}`}
        >
          <FileText className="h-3 w-3 shrink-0" />
          <a
            href={row.external_url}
            target="_blank"
            rel="noopener noreferrer"
            className="truncate max-w-[180px] hover:underline"
            data-testid={`evidence-open-${row.link_id}`}
          >
            {row.display_label || row.title}
          </a>
          <ExternalLink className="h-2.5 w-2.5 shrink-0 opacity-60" />
          {canEdit && (
            <button
              type="button"
              onClick={() => unlinkMutation.mutate(row)}
              disabled={unlinkMutation.isPending}
              className="ml-0.5 opacity-70 hover:opacity-100"
              title="Remove this evidence link"
              data-testid={`evidence-unlink-${row.link_id}`}
              data-fn="delete"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </span>
      ))}
      {canEdit && (
        <button
          type="button"
          onClick={() => setPickerOpen(true)}
          className="inline-flex items-center gap-1 rounded-md border border-dashed border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground hover:border-foreground/40 transition-colors"
          data-testid={`evidence-add-${itemId}`}
        >
          <Plus className="h-3 w-3" />
          {rows.length === 0 && dcRows.length === 0 ? "Link evidence" : "Add"}
        </button>
      )}
      {canAttach && (
        <button
          type="button"
          onClick={() => setAttachOpen(true)}
          className="inline-flex items-center gap-1 rounded-md border border-dashed border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground hover:border-foreground/40 transition-colors"
          data-testid={`evidence-attach-${itemId}`}
        >
          <Paperclip className="h-3 w-3" />
          Attach file
        </button>
      )}
      {pickerOpen && ctx.labId && (
        <EvidencePicker
          itemId={itemId}
          labId={ctx.labId}
          alreadyLinkedDocIds={new Set(rows.map((r) => r.document_id))}
          alreadyLinkedDcIds={new Set(dcRows.map((r) => r.document_id))}
          onClose={() => setPickerOpen(false)}
          onLinked={ctx.invalidate}
        />
      )}
    </div>
    <ItemFiles itemId={itemId} ctx={ctx} files={files} canEdit={canAttach} />
    {attachOpen && ctx.labId && (
      <AttachFilesDialog itemId={itemId} labId={ctx.labId} onClose={() => setAttachOpen(false)} onAttached={ctx.invalidate} />
    )}
    </>
  );
}

// Assigning an item to a person (B6): who is signed in, whether they may assign, and how to open the picker.
interface AssignCtx {
  userId: number | null;
  canAssign: boolean;
  pick: (itemId: number) => void;
  clear: (itemId: number) => void;
  busy: boolean;
  // Veritas support doesn't review a carried answer for the lab.
  canReview: boolean;
  // Selecting several items to set together; null when not selecting.
  selected: Set<number> | null;
  toggle: (itemIds: number[], on: boolean) => void;
}

// ─── Single checklist item row ────────────────────────────────────────────────
function ItemRow({
  item,
  state,
  onChange,
  accreditationChoice,
  displayNumber,
  evidence,
  assign,
}: {
  item: ScanItem;
  state: ItemState;
  onChange: (patch: Partial<ItemState>) => void;
  accreditationChoice: string;
  assign: AssignCtx;
  // Domain-relative ordinal (1, 2, 3...) for the visible row label.
  // Underlying item.id is still the persistence key; this is rendering only.
  displayNumber: number;
  evidence: EvidenceCtx;
}) {
  const [citExpanded, setCitExpanded] = useState(false);
  const [notesExpanded, setNotesExpanded] = useState(false);
  // #84 Phase 3: a view-only login (e.g. a Staff login) reads the assessment.
  const rowReadOnly = evidence.readOnly;

  const showDueDate =
    state.status === "Needs Attention" || state.status === "Immediate Action";
  const vcEvidence = isVeritaCheckEvidence(state.completionSource, state.completionLink);
  const pending = !!state.carriedPending && state.status === "Not Assessed";

  return (
    <div
      className={`px-3 py-2.5 rounded-lg mb-1 transition-colors ${pending ? "border-l-2 border-l-sky-400 bg-sky-50/40 dark:bg-sky-950/20" : rowBorderClass(state.status)}`}
    >
      <div className="flex items-start gap-2.5">
        {assign.selected && (
          <Checkbox
            className="mt-0.5 shrink-0"
            checked={assign.selected.has(item.id)}
            onCheckedChange={(v) => assign.toggle([item.id], v === true)}
            aria-label={`Select item ${displayNumber}`}
            data-testid={`select-item-${item.id}`}
          />
        )}
        {/* Item number (domain-relative ordinal; persistence still uses item.id) */}
        <span className="text-[11px] font-mono text-muted-foreground/60 mt-0.5 shrink-0 w-7 text-right">
          {displayNumber}
        </span>

        {/* Main content */}
        <div className="flex-1 min-w-0">
          {/* Question + citation toggle */}
          <div className="flex items-start gap-1.5">
            <p className="text-sm leading-snug flex-1">{item.question}</p>
            <button
              type="button"
              onClick={() => setCitExpanded((p) => !p)}
              className="text-muted-foreground/50 hover:text-muted-foreground mt-0.5 shrink-0 transition-colors"
              title={citExpanded ? "Hide citations" : "Show citations"}
            >
              {citExpanded ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          </div>

          {/* Citation badges */}
          <CitationRow item={item} expanded={citExpanded} accreditationChoice={accreditationChoice} />

          {/* We changed this item and the lab hasn't marked the change reviewed (B32) */}
          <ScanItemUpdatedMark itemId={item.id} />

          {/* VC badge: a VeritaCheck mark, or a study linked as evidence (BUG-135; a corrected mark keeps its study link) */}
          {(state.completionSource === "veritacheck_auto" || vcEvidence) && (
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex items-center px-1.5 py-0.5 mt-1 rounded text-[9px] font-bold bg-primary/10 text-primary border border-primary/20 cursor-help">
                    {vcEvidence ? "VC evidence" : "VC"}
                  </span>
                </TooltipTrigger>
                <TooltipContent side="right" className="max-w-xs">
                  <p className="text-xs font-medium">{vcEvidence ? "Evidence from VeritaCheck®" : "Auto-completed by VeritaCheck®"}</p>
                  {state.completionNote && <p className="text-xs text-muted-foreground mt-0.5">{state.completionNote}</p>}
                  {state.completionLink && (
                    <Link href={state.completionLink} className="text-xs text-primary mt-1 block hover:underline">
                      {state.completionLink.startsWith("/study/") ? "Click to view study" : "Click to view coverage"} &rarr;
                    </Link>
                  )}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          )}

          {/* A carried answer: where it came from, and the two ways to deal with it. Picking any status reviews it too. */}
          {pending && (
            <div className="mt-1.5 rounded-md border border-dashed border-sky-400/70 px-2 py-1.5 text-xs text-sky-900 dark:text-sky-200" data-testid={`carried-${item.id}`}>
              <span className="font-semibold">Carried from {state.carriedFromName || "an earlier scan"}{state.carriedFromDate ? `, ${labDayOf(state.carriedFromDate)}` : ""}, not yet reviewed.</span>{" "}
              Answer there: {state.carriedStatus}{state.dueDate ? `, due ${state.dueDate}` : ""}.
              {!rowReadOnly && assign.canReview && (
                <span className="inline-flex flex-wrap gap-1.5 ml-1.5 align-middle">
                  {state.carriedStatus && state.carriedStatus !== "Not Assessed" && (
                    <button type="button" className="rounded border border-sky-500/60 px-1.5 py-0.5 hover:bg-sky-100 dark:hover:bg-sky-900/40" onClick={() => onChange({ status: state.carriedStatus as ScanStatus })} data-testid={`carried-confirm-${item.id}`}>
                      Reviewed: {state.carriedStatus}
                    </button>
                  )}
                  <button
                    type="button"
                    className="rounded border border-border px-1.5 py-0.5 text-muted-foreground hover:text-foreground hover:bg-muted"
                    onClick={() => onChange({ clearCarried: true, carriedPending: false, notes: "", owner: "", ownerUserId: null, dueDate: "" })}
                    data-testid={`carried-clear-${item.id}`}
                  >
                    Set aside and start fresh
                  </button>
                </span>
              )}
            </div>
          )}

          {/* Controls row */}
          <div className="flex flex-wrap items-start gap-2 mt-2">
            {/* Status */}
            <Select
              value={state.status}
              onValueChange={(v) => onChange({ status: v as ScanStatus })}
              disabled={rowReadOnly || (pending && !assign.canReview)}
            >
              <SelectTrigger
                className={`h-7 text-xs w-40 border ${STATUS_COLORS[state.status]}`}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(
                  [
                    "Not Assessed",
                    "Compliant",
                    "Needs Attention",
                    "Immediate Action",
                    "N/A",
                  ] as ScanStatus[]
                ).map((s) => (
                  <SelectItem key={s} value={s} className="text-xs">
                    {s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {/* Owner: a person on the lab, or a typed name */}
            {state.ownerUserId ? (
              <span
                className="inline-flex items-center gap-1 h-7 rounded-md border border-primary/30 bg-primary/10 text-primary px-2 text-xs max-w-[14rem]"
                title={`Assigned to ${state.owner}`}
                data-testid={`item-owner-${item.id}`}
              >
                <UserRound className="h-3 w-3 shrink-0" />
                <span className="truncate">{state.owner}{state.ownerUserId === assign.userId ? " (you)" : ""}</span>
                {assign.canAssign && (
                  <>
                    <button type="button" className="hover:underline" onClick={() => assign.pick(item.id)} disabled={assign.busy} data-testid={`item-reassign-${item.id}`}>change</button>
                    <button type="button" title="Clear the assignment" onClick={() => assign.clear(item.id)} disabled={assign.busy} data-testid={`item-unassign-${item.id}`}><X className="h-3 w-3" /></button>
                  </>
                )}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1">
                <Input
                  className="h-7 text-xs w-32 min-w-0"
                  placeholder="Owner"
                  value={state.owner}
                  disabled={rowReadOnly}
                  onChange={(e) => onChange({ owner: e.target.value })}
                />
                {assign.canAssign && (
                  <button
                    type="button"
                    className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                    title="Assign to a person on this lab"
                    onClick={() => assign.pick(item.id)}
                    disabled={assign.busy}
                    data-testid={`item-assign-${item.id}`}
                  >
                    <UserRound className="h-3.5 w-3.5" />
                  </button>
                )}
              </span>
            )}

            {/* Due date — only for gap statuses */}
            {showDueDate && (
              <Input
                type="date"
                className="h-7 text-xs w-36 min-w-0"
                value={state.dueDate}
                disabled={rowReadOnly}
                onChange={(e) => onChange({ dueDate: e.target.value })}
              />
            )}

            {/* Notes toggle */}
            <button
              type="button"
              onClick={() => setNotesExpanded((p) => !p)}
              className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground border border-border rounded-md bg-background hover:bg-muted transition-colors"
            >
              {notesExpanded ? "Hide notes" : state.notes ? "Notes ●" : "Notes"}
            </button>
          </div>

          {/* Notes textarea */}
          {notesExpanded && (
            <Textarea
              className="mt-2 text-xs min-h-[52px] resize-none"
              placeholder="Add notes, evidence references, or findings…"
              value={state.notes}
              readOnly={rowReadOnly}
              onChange={(e) => onChange({ notes: e.target.value })}
            />
          )}

          {/* Evidence-of-compliance links (VeritaScan document library) */}
          <ItemEvidence itemId={item.id} ctx={evidence} />
        </div>
      </div>
    </div>
  );
}

// ─── Domain section ───────────────────────────────────────────────────────────
function DomainSection({
  domain,
  items,
  onChange,
  sectionRef,
  accreditationChoice,
  evidence,
  assign,
  visible,
}: {
  domain: ScanDomain;
  items: Record<number, ItemState>;
  onChange: (id: number, patch: Partial<ItemState>) => void;
  sectionRef?: (el: HTMLDivElement | null) => void;
  accreditationChoice: string;
  evidence: EvidenceCtx;
  assign: AssignCtx;
  // The "Show" filter: which items to list. The domain's counts stay the whole domain's.
  visible: (id: number) => boolean;
}) {
  // Total items in this domain (used for stats); active items exclude N/A
  // because N/A items render in the parked section at the bottom of the
  // report so they do not consume the lab's attention during the scan walk.
  const allDomainItems = SCAN_ITEMS.filter((i) => i.domain === domain);
  const activeDomainItems = allDomainItems.filter(
    (i) => (items[i.id]?.status ?? "Not Assessed") !== "N/A",
  );
  const listed = activeDomainItems.filter((i) => visible(i.id));
  const stats = domainStats(domain, items);
  const denom = stats.total - stats.na;
  const pct = denom > 0 && stats.compliant + stats.gap > 0
    ? (stats.compliant / denom) * 100
    : null;

  const colorClass = DOMAIN_COLORS[domain];
  // Extract just the text color class for the badge
  const badgeClasses = colorClass;
  if (listed.length === 0 && activeDomainItems.length > 0) return null; // nothing here under the filter

  return (
    <div ref={sectionRef} className="mb-10">
      {/* Domain header */}
      <div className="flex items-center gap-3 mb-3">
        <Badge
          variant="outline"
          className={`text-xs font-semibold px-2.5 py-1 ${badgeClasses}`}
        >
          {domain}
        </Badge>
        <span className="text-xs text-muted-foreground">
          {activeDomainItems.length} items
          {stats.na > 0 && (
            <span className="text-muted-foreground/60"> ({stats.na} N/A parked)</span>
          )}
        </span>
        {pct !== null && (
          <span className={`text-xs font-semibold ${scoreColor(pct)}`}>
            {Math.round(pct)}% compliant
          </span>
        )}
        {stats.gap > 0 && (
          <span className="text-xs text-amber-600 dark:text-amber-400">
            {stats.gap} gap{stats.gap !== 1 ? "s" : ""}
          </span>
        )}
        {assign.selected && listed.length > 0 && (
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
            <Checkbox
              checked={listed.every((i) => assign.selected!.has(i.id))}
              onCheckedChange={(v) => assign.toggle(listed.map((i) => i.id), v === true)}
              data-testid={`select-domain-${domain}`}
            />
            Select these {listed.length}
          </label>
        )}
      </div>

      {/* Item rows (N/A items omitted; they render in the Parked section) */}
      <div className="space-y-0.5">
        {listed.map((item) => (
          <ItemRow
            key={item.id}
            item={item}
            displayNumber={GLOBAL_ORDINALS[item.id]}
            state={items[item.id] ?? {
              itemId: item.id,
              status: "Not Assessed",
              notes: "",
              owner: "",
              dueDate: "",
            }}
            onChange={(patch) => onChange(item.id, patch)}
            accreditationChoice={accreditationChoice}
            evidence={evidence}
            assign={assign}
          />
        ))}
      </div>
    </div>
  );
}

// ─── Parked (N/A) items section ──────────────────────────────────────────────
// Renders below all the active domain sections. Collects every item the lab
// has marked N/A across every domain, grouped under sub-headers so the
// surveyor narrative ("we excluded these because we don't run them") still
// reads cleanly. Per operator request: keeping N/A items inline in their
// domain pulls attention to work that does not apply to the lab; routing
// them to the bottom keeps the active domains uncluttered.
function ParkedItemsSection({
  items,
  onChange,
  accreditationChoice,
  evidence,
  assign,
  visible,
}: {
  items: Record<number, ItemState>;
  onChange: (id: number, patch: Partial<ItemState>) => void;
  accreditationChoice: string;
  evidence: EvidenceCtx;
  assign: AssignCtx;
  visible: (id: number) => boolean;
}) {
  const naByDomain: Partial<Record<ScanDomain, ScanItem[]>> = {};
  for (const domain of DOMAINS) {
    naByDomain[domain] = SCAN_ITEMS.filter(
      (i) => i.domain === domain && items[i.id]?.status === "N/A" && visible(i.id),
    );
  }
  const totalNa = Object.values(naByDomain).reduce(
    (sum, arr) => sum + (arr?.length ?? 0),
    0,
  );
  if (totalNa === 0) return null;

  return (
    <div className="mt-12 pt-8 border-t border-muted-foreground/20">
      {/* Parked-section header */}
      <div className="flex items-center gap-3 mb-4">
        <Badge
          variant="outline"
          className="text-xs font-semibold px-2.5 py-1 bg-muted/50 text-muted-foreground border-muted-foreground/30"
        >
          N/A Items (parked)
        </Badge>
        <span className="text-xs text-muted-foreground">
          {totalNa} item{totalNa !== 1 ? "s" : ""} not applicable to this lab
        </span>
      </div>

      {/* Per-domain sub-groups (only domains that have N/A items) */}
      {DOMAINS.map((domain) => {
        const naItems = naByDomain[domain] ?? [];
        if (naItems.length === 0) return null;
        return (
          <div key={domain} className="mb-6 opacity-70">
            <div className="flex items-center gap-2 mb-2">
              <Badge
                variant="outline"
                className={`text-[10px] px-2 py-0.5 ${DOMAIN_COLORS[domain]}`}
              >
                {domain}
              </Badge>
              <span className="text-[11px] text-muted-foreground">
                {naItems.length} N/A
              </span>
            </div>
            <div className="space-y-0.5">
              {naItems.map((item) => (
                <ItemRow
                  key={item.id}
                  item={item}
                  displayNumber={GLOBAL_ORDINALS[item.id]}
                  state={items[item.id] ?? {
                    itemId: item.id,
                    status: "N/A",
                    notes: "",
                    owner: "",
                    dueDate: "",
                  }}
                  onChange={(patch) => onChange(item.id, patch)}
                  accreditationChoice={accreditationChoice}
                  evidence={evidence}
                  assign={assign}
                />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ─── Sidebar mini domain row ──────────────────────────────────────────────────
function SidebarDomainRow({
  domain,
  items,
  onClick,
}: {
  domain: ScanDomain;
  items: Record<number, ItemState>;
  onClick: () => void;
}) {
  const stats = domainStats(domain, items);
  const denom = stats.total - stats.na;
  const pct =
    denom > 0 && stats.compliant + stats.gap > 0
      ? (stats.compliant / denom) * 100
      : null;

  const colorClass = DOMAIN_COLORS[domain];

  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full text-left group px-2 py-1.5 rounded-lg hover:bg-muted/70 transition-colors"
    >
      <div className="flex items-center justify-between gap-1 mb-0.5">
        <span className="text-xs font-medium leading-snug truncate group-hover:text-primary transition-colors">
          {domain}
        </span>
        {pct !== null && (
          <span className={`text-[10px] font-semibold tabular-nums shrink-0 ${scoreColor(pct)}`}>
            {Math.round(pct)}%
          </span>
        )}
      </div>
      <div className="flex items-center gap-1.5">
        <div className="flex-1 bg-muted rounded-full h-1 overflow-hidden">
          {pct !== null && (
            <div
              className={`h-full rounded-full transition-all ${scoreBg(pct)}`}
              style={{ width: `${Math.min(100, pct)}%` }}
            />
          )}
        </div>
        <span className="text-[9px] text-muted-foreground tabular-nums shrink-0">
          {stats.compliant}/{stats.total - stats.na > 0 ? stats.total - stats.na : stats.total}
        </span>
      </div>
    </button>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────
// ─── Teaching View (Build #7) ─────────────────────────────────────────────
// A guided walkthrough of a scan used as a teaching example. A trainer (writer)
// authors a teaching note per item explaining what a surveyor looks for and why
// a status was assigned; a trainee studies the same scan, revealing the model
// status and explanation item by item. Assessment edits are made in the normal
// scan view — here writers only author the instructional notes.
function TeachingCardTrainee({ item, state, accreditationChoice }: {
  item: ScanItem; state: ItemState; accreditationChoice: string;
}) {
  const [revealed, setRevealed] = useState(false);
  return (
    <div className="px-3 py-2.5 rounded-lg mb-1.5 border border-border">
      <div className="flex items-start gap-2.5">
        <span className="text-[11px] font-mono text-muted-foreground/60 mt-0.5 shrink-0 w-7 text-right">
          {GLOBAL_ORDINALS[item.id]}
        </span>
        <div className="flex-1 min-w-0">
          <p className="text-sm leading-snug">{item.question}</p>
          <CitationRow item={item} expanded accreditationChoice={accreditationChoice} />
          {!revealed ? (
            <Button variant="outline" size="sm" className="h-7 text-xs mt-2" onClick={() => setRevealed(true)}>
              <Eye className="h-3 w-3 mr-1" /> Reveal explanation
            </Button>
          ) : (
            <div className="mt-2 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium border ${STATUS_COLORS[state.status]}`}>{state.status}</span>
                <button type="button" className="text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1" onClick={() => setRevealed(false)}>
                  <EyeOff className="h-3 w-3" /> Hide
                </button>
              </div>
              <p className="text-sm whitespace-pre-wrap text-foreground/90">{state.teachingNote}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function TeachingCardAuthor({ item, state, onChange, accreditationChoice }: {
  item: ScanItem; state: ItemState; onChange: (id: number, patch: Partial<ItemState>) => void; accreditationChoice: string;
}) {
  return (
    <div className="px-3 py-2.5 rounded-lg mb-1.5 border border-border">
      <div className="flex items-start gap-2.5">
        <span className="text-[11px] font-mono text-muted-foreground/60 mt-0.5 shrink-0 w-7 text-right">
          {GLOBAL_ORDINALS[item.id]}
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-start gap-2">
            <p className="text-sm leading-snug flex-1">{item.question}</p>
            <span className={`shrink-0 inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium border ${STATUS_COLORS[state.status]}`}>{state.status}</span>
          </div>
          <CitationRow item={item} expanded accreditationChoice={accreditationChoice} />
          <Textarea
            className="mt-2 text-xs min-h-[52px] resize-none"
            placeholder="Teaching note: what a surveyor looks for here and why this status. Shown to trainees in the Teaching View."
            value={state.teachingNote ?? ""}
            onChange={(e) => onChange(item.id, { teachingNote: e.target.value })}
          />
        </div>
      </div>
    </div>
  );
}

function TeachingView({ items, onChange, readOnly, accreditationChoice, intro, onSaveIntro, savingIntro }: {
  items: Record<number, ItemState>;
  onChange: (id: number, patch: Partial<ItemState>) => void;
  readOnly: boolean;
  accreditationChoice: string;
  intro: string;
  onSaveIntro: (text: string) => void;
  savingIntro: boolean;
}) {
  const [introDraft, setIntroDraft] = useState(intro);
  useEffect(() => { setIntroDraft(intro); }, [intro]);
  const introDirty = introDraft.trim() !== (intro ?? "").trim();

  // Trainee curated set: items the trainer annotated, in report order.
  const annotated = useMemo(() => {
    const out: ScanItem[] = [];
    for (const domain of DOMAINS) {
      for (const it of SCAN_ITEMS.filter((i) => i.domain === domain)) {
        if ((items[it.id]?.teachingNote ?? "").trim()) out.push(it);
      }
    }
    return out;
  }, [items]);

  return (
    <div>
      {/* Learning objectives / intro */}
      {readOnly ? (
        intro?.trim() ? (
          <div className="mb-4 rounded-lg border border-indigo-500/30 bg-indigo-500/5 p-3">
            <div className="flex items-center gap-2 mb-1 text-indigo-700 dark:text-indigo-300">
              <GraduationCap className="h-4 w-4" />
              <span className="text-sm font-semibold">Learning objectives</span>
            </div>
            <p className="text-sm whitespace-pre-wrap text-foreground/90">{intro}</p>
          </div>
        ) : null
      ) : (
        <div className="mb-4 rounded-lg border border-border p-3">
          <div className="flex items-center gap-2 mb-1.5">
            <GraduationCap className="h-4 w-4 text-primary" />
            <span className="text-sm font-semibold">Learning objectives</span>
          </div>
          <Textarea
            className="text-xs min-h-[60px] resize-none"
            placeholder="What should a trainee take away from this scan? Shown at the top of the Teaching View."
            value={introDraft}
            onChange={(e) => setIntroDraft(e.target.value)}
          />
          <div className="flex justify-end mt-1.5">
            <Button size="sm" className="h-7 text-xs" disabled={!introDirty || savingIntro} onClick={() => onSaveIntro(introDraft)}>
              {savingIntro ? "Saving…" : "Save objectives"}
            </Button>
          </div>
        </div>
      )}

      {readOnly ? (
        annotated.length === 0 ? (
          <p className="text-sm text-muted-foreground">This teaching example has no annotated items yet. Ask the author to add teaching notes.</p>
        ) : (
          annotated.map((it) => (
            <TeachingCardTrainee key={it.id} item={it} state={items[it.id]} accreditationChoice={accreditationChoice} />
          ))
        )
      ) : (
        DOMAINS.map((domain) => {
          const domainItems = SCAN_ITEMS.filter((i) => i.domain === domain);
          if (domainItems.length === 0) return null;
          return (
            <div key={domain} className="mb-5">
              <h3 className="text-sm font-semibold mb-2">{domain}</h3>
              {domainItems.map((it) => (
                <TeachingCardAuthor key={it.id} item={it} state={items[it.id]} onChange={onChange} accreditationChoice={accreditationChoice} />
              ))}
            </div>
          );
        })
      )}
    </div>
  );
}

export default function VeritaScanScanPage() {
  const labRoute = useLabRoute();
  const activeLabId = useActiveLabId();
  const params = useParams<{ id: string }>();
  const scanId = Number(params.id);
  const { user } = useAuth();
  const qc = useQueryClient();
  const readOnly = useIsReadOnly('veritascan');
  // Veritas support sets a lab up but doesn't assign work in its name (server/vlsSupport.ts).
  const { data: memberships } = useMemberships();
  const viaSupport = !!memberships?.find((m) => m.labId === activeLabId)?.viaVlsSupport;
  const [show, setShow] = useState<"all" | "mine" | "carried">("all");
  const [pickingFor, setPickingFor] = useState<number | null>(null);
  // Several items set together, and this scan's answers copied to another lab (B7).
  const [selected, setSelected] = useState<Set<number> | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const { data: copyTargets } = useQuery<{ allowed: boolean; labs: Array<{ id: number; name: string }> }>({
    queryKey: [`/api/labs/${activeLabId}/veritascan/copy-targets`],
    enabled: !!activeLabId,
  });

  // Local item state
  const [items, setItems] = useState<Record<number, ItemState>>(buildInitialItems);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [pdfLoading, setPdfLoading] = useState<"executive" | "full" | null>(null);
  const [excelLoading, setExcelLoading] = useState(false);
  // VeritaScan teaching mode (Build #7): whether the read-only guided Teaching
  // View is showing instead of the editable scan. Defaults on for a read-only
  // viewer of a teaching scan (a trainee lands in the walkthrough).
  const [teachingViewOn, setTeachingViewOn] = useState(false);
  const teachingViewInit = useRef(false);

  const sectionRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirtyRef = useRef(false);
  const { toast } = useToast();

  // Lab-scoped URLs for scan-by-id and items. When activeLabId is set, the
  // server enforces "this scan belongs to this lab" via WHERE lab_id = ? so
  // the page 404s instead of silently rendering a scan from another lab.
  const scanMetaUrl = activeLabId
    ? `/api/labs/${activeLabId}/veritascan/scans/${scanId}`
    : `/api/veritascan/scans/${scanId}`;
  const scanItemsUrl = activeLabId
    ? `/api/labs/${activeLabId}/veritascan/scans/${scanId}/items`
    : `/api/veritascan/scans/${scanId}/items`;

  // ── Fetch scan meta ─────────────────────────────────────────────────────
  const { data: scanMeta, isLoading: metaLoading } = useQuery<ScanMeta>({
    queryKey: [scanMetaUrl],
    enabled: !isNaN(scanId),
  });
  const isTeaching = !!scanMeta?.is_teaching;

  // Once the scan meta loads, a read-only viewer of a teaching scan lands in
  // the guided Teaching View. Writers stay in the editable scan by default and
  // toggle in. Runs once so a writer's manual toggle is never overridden.
  useEffect(() => {
    if (teachingViewInit.current || !scanMeta) return;
    teachingViewInit.current = true;
    if (isTeaching && readOnly) setTeachingViewOn(true);
  }, [scanMeta, isTeaching, readOnly]);

  // VeritaScan teaching mode: flag the scan as a teaching example and set its
  // learning-objectives intro. Write-gated server side; disabled for readOnly.
  const teachingMutation = useMutation({
    mutationFn: async (payload: { isTeaching: boolean; teachingIntro?: string }) => {
      const url = activeLabId
        ? `${API_BASE}/api/labs/${activeLabId}/veritascan/scans/${scanId}/teaching`
        : null;
      if (!url) throw new Error("Active lab required for teaching mode.");
      const res = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        throw new Error(await responseErrorText(res, "Failed to update teaching settings"));
      }
      return res.json();
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: [scanMetaUrl] }),
    onError: (e: any) => toast({ title: "Teaching update failed", description: String(e?.message ?? e), variant: "destructive" }),
  });

  // ── Phase 3.5: fetch lab accreditation_choice for per-row badge gating ──
  const { data: accountSettings } = useQuery<{ accreditation_choice?: string }>({
    queryKey: ["/api/account/settings"],
  });
  const baseAccreditationChoice = accountSettings?.accreditation_choice || "CLIA";
  // NYS PR 1: a NYS-CLEP laboratory also sees each item's CLEP reference (shared/clepRefs.ts); every other lab, unchanged.
  const labRegime = memberships?.find((m) => m.labId === activeLabId)?.primaryRegime;
  const accreditationChoice = clepShownFor(labRegime, SCAN_ITEMS) ? `${baseAccreditationChoice}+CLEP` : baseAccreditationChoice;

  // ── Evidence-of-compliance coverage (VeritaScan document library) ─────────
  // One coverage fetch for the whole lab, sliced per checklist item below, so
  // the walk never fires a request per row. Lab-scoped only; on the legacy
  // non-lab route we skip it and the per-item affordance stays hidden.
  const coverageKey = activeLabId
    ? [`/api/labs/${activeLabId}/veritascan/coverage`]
    : ["veritascan-coverage-disabled"];
  const coverageQuery = useQuery<CoverageRow[]>({
    queryKey: coverageKey,
    enabled: !!activeLabId,
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/veritascan/coverage`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`Failed to load evidence coverage (${res.status})`);
      return res.json();
    },
  });
  const evidenceByItem = useMemo(() => {
    const map: Record<number, CoverageRow[]> = {};
    for (const row of coverageQuery.data || []) {
      if (!map[row.checklist_item_id]) map[row.checklist_item_id] = [];
      map[row.checklist_item_id].push(row);
    }
    return map;
  }, [coverageQuery.data]);
  // The VeritaDC documents linked to the checklist, once for the lab, as the web addresses above.
  const dcLinksKey = [`/api/labs/${activeLabId}/veritascan/policy-links`];
  const dcLinksQuery = useQuery<DcLink[]>({
    queryKey: dcLinksKey,
    enabled: !!activeLabId,
    refetchOnMount: "always",
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/veritascan/policy-links`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`Failed to load linked documents (${res.status})`);
      return res.json();
    },
  });
  const dcByItem = useMemo(() => {
    const map: Record<number, DcLink[]> = {};
    for (const d of dcLinksQuery.data || []) (map[d.checklist_item_id] ??= []).push(d);
    return map;
  }, [dcLinksQuery.data]);
  // Files attached to the checklist (B21), once for the lab, as the links above.
  const itemFilesKey = [`/api/labs/${activeLabId}/veritascan/item-files`];
  const itemFilesQuery = useQuery<ScanItemFile[]>({
    queryKey: itemFilesKey,
    enabled: !!activeLabId,
    refetchOnMount: "always",
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/veritascan/item-files`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`Failed to load attached files (${res.status})`);
      return res.json();
    },
  });
  const filesByItem = useMemo(() => {
    const map: Record<number, ScanItemFile[]> = {};
    for (const f of itemFilesQuery.data || []) (map[f.checklist_item_id] ??= []).push(f);
    return map;
  }, [itemFilesQuery.data]);
  const [openDoc, setOpenDoc] = useState<LinkedDoc | null>(null);
  const evidenceCtx: EvidenceCtx = {
    byItem: evidenceByItem,
    dcByItem,
    filesByItem,
    canAttach: !viaSupport,
    labId: activeLabId ?? null,
    readOnly,
    invalidate: () => { qc.invalidateQueries({ queryKey: coverageKey }); qc.invalidateQueries({ queryKey: dcLinksKey }); qc.invalidateQueries({ queryKey: itemFilesKey }); },
    openDoc: setOpenDoc,
  };

  // ── Fetch scan items ────────────────────────────────────────────────────
  const itemsQuery = useQuery<ItemState[]>({
    queryKey: [scanItemsUrl],
    enabled: !isNaN(scanId),
    staleTime: 0,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    select: (data: any) => data,
    // @ts-ignore — using onSuccess via select + useEffect below
  });
  const { isLoading: itemsLoading } = itemsQuery;

  // Merge the items into local state only from a read made after the scan opened (Sampson 2026-11-11, the
  // stale-reopen class). Autosave sends every item in local state, and it left the cached read behind, so a click
  // made on a reopened scan before its own read came back (or after that read failed) wrote the cached statuses
  // back over every item saved since. Edits wait for that read (itemsReady).
  const rawItemData = useFreshRecord(itemsQuery);
  const itemsReady = rawItemData !== undefined;
  useEffect(() => {
    if (!rawItemData) return;
    setItems((prev) => {
      const next = { ...prev };
      for (const apiItem of rawItemData) {
        const id = (apiItem as any).item_id ?? apiItem.itemId;
        if (!id) continue;
        next[id] = {
          itemId: id,
          status: (apiItem.status as ScanStatus) || "Not Assessed",
          notes: apiItem.notes || (apiItem as any).notes || "",
          owner: apiItem.owner || (apiItem as any).owner || "",
          ownerUserId: (apiItem as any).owner_user_id ?? null,
          dueDate: apiItem.dueDate || (apiItem as any).due_date || "",
          completionSource: (apiItem as any).completion_source || (apiItem as any).completionSource || undefined,
          completionLink: (apiItem as any).completion_link || (apiItem as any).completionLink || undefined,
          completionNote: (apiItem as any).completion_note || (apiItem as any).completionNote || undefined,
          teachingNote: (apiItem as any).teaching_note || (apiItem as any).teachingNote || "",
          carriedPending: !!(apiItem as any).carried_pending,
          carriedStatus: (apiItem as any).carried_status || undefined,
          carriedFromName: (apiItem as any).carried_from_name || undefined,
          carriedFromDate: (apiItem as any).carried_from_date || undefined,
        };
      }
      return next;
    });
  }, [rawItemData]);

  // ── Auto-save logic ─────────────────────────────────────────────────────
  const saveMutation = useMutation({
    mutationFn: async (itemsToSave: ItemState[]) => {
      const res = await fetch(
        `${API_BASE}${scanItemsUrl}`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            ...authHeaders(),
          },
          body: JSON.stringify({ items: itemsToSave }),
        }
      );
      if (!res.ok) {
        throw new Error(await responseErrorText(res, "Save failed"));
      }
      return res.json();
    },
    onMutate: () => setSaveStatus("saving"),
    onSuccess: () => {
      setSaveStatus("saved");
      dirtyRef.current = false;
      setTimeout(() => setSaveStatus("idle"), 2500);
    },
    onError: () => {
      setSaveStatus("idle");
      toast({ title: "Changes not saved", description: "The save was rejected; your last edits are not stored. Try again.", variant: "destructive" });
    },
  });

  const scheduleAutoSave = useCallback(
    (currentItems: Record<number, ItemState>) => {
      if (readOnly) return;
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      setSaveStatus("saving");
      saveTimerRef.current = setTimeout(() => {
        const itemsArray = Object.values(currentItems);
        saveMutation.mutate(itemsArray);
      }, 1500);
    },
    [saveMutation, readOnly]
  );

  // ── Item change handler ─────────────────────────────────────────────────
  const handleItemChange = useCallback(
    (id: number, patch: Partial<ItemState>) => {
      if (readOnly || !itemsReady) return;
      setItems((prev) => {
        // Giving a carried item a status is its review (the server records who and when).
        const reviewed = prev[id]?.carriedPending && patch.status && patch.status !== "Not Assessed" ? { carriedPending: false } : {};
        const next = {
          ...prev,
          [id]: { ...prev[id], ...patch, ...reviewed },
        };
        dirtyRef.current = true;
        scheduleAutoSave(next);
        return next;
      });
    },
    [scheduleAutoSave, readOnly, itemsReady]
  );

  // Assign an item to a person, or clear it. Saved on its own: the auto-save never changes the owner of an assigned item.
  const assignMutation = useMutation({
    mutationFn: async ({ itemId, userId }: { itemId: number; userId: number | null }) => {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/veritascan/scans/${scanId}/items/${itemId}/assignee`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ user_id: userId }),
      });
      if (!res.ok) throw new Error(await responseErrorText(res, "Could not save the assignment"));
      return { itemId, ...(await res.json()) } as { itemId: number; owner: string | null; owner_user_id: number | null; email: string };
    },
    onSuccess: (r) => {
      setPickingFor(null);
      setItems((prev) => {
        const next = { ...prev, [r.itemId]: { ...prev[r.itemId], owner: r.owner ?? "", ownerUserId: r.owner_user_id } };
        // A save already waiting holds the owner as it was before; send this one instead.
        if (dirtyRef.current) scheduleAutoSave(next);
        return next;
      });
      toast(r.owner_user_id
        ? { title: `Assigned to ${r.owner}`, description: r.email === "failed" ? "The email could not be sent. Let them know yourself." : r.email === "sent" ? "They have been emailed." : undefined }
        : { title: "Assignment cleared" });
    },
    onError: (e: Error) => toast({ title: "Assignment not saved", description: e.message, variant: "destructive" }),
  });
  const assignCtx: AssignCtx = {
    userId: user?.id != null ? Number(user.id) : null,
    canAssign: !readOnly && !!activeLabId && !viaSupport && itemsReady,
    pick: (itemId) => setPickingFor(itemId),
    clear: (itemId) => assignMutation.mutate({ itemId, userId: null }),
    busy: assignMutation.isPending,
    canReview: !viaSupport,
    selected,
    toggle: (ids, on) => setSelected((prev) => {
      if (!prev) return prev;
      const next = new Set(prev);
      for (const id of ids) { if (on) next.add(id); else next.delete(id); }
      return next;
    }),
  };
  const isPending = (i: ItemState | undefined) => !!i?.carriedPending && i.status === "Not Assessed";
  const carriedCount = SCAN_ITEMS.filter((i) => isPending(items[i.id])).length;
  const canBulk = !readOnly && !!activeLabId && itemsReady;
  // What the screen still holds goes first, so a save waiting on its timer can't land on top of a bulk change.
  const flushSave = async () => {
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null; }
    if (dirtyRef.current) await saveMutation.mutateAsync(Object.values(items));
  };
  const mineCount = SCAN_ITEMS.filter((i) => items[i.id]?.ownerUserId && items[i.id].ownerUserId === assignCtx.userId).length;
  const itemVisible = useCallback(
    (id: number) => show === "all"
      || (show === "mine" && !!items[id]?.ownerUserId && items[id].ownerUserId === Number(user?.id))
      || (show === "carried" && !!items[id]?.carriedPending && items[id].status === "Not Assessed"),
    [show, items, user?.id],
  );

  // Manual save
  const handleManualSave = () => {
    if (!itemsReady) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveMutation.mutate(Object.values(items));
  };

  // ── PDF download ────────────────────────────────────────────────────────
  const downloadPdf = async (type: "executive" | "full") => {
    setPdfLoading(type);
    try {
      const referenceItems = SCAN_ITEMS.map((item) => ({
        id: item.id,
        domain: item.domain,
        question: item.question,
        tjc: item.tjc,
        cap: item.cap,
        cfr: item.cfr,
        aabb: displayRef("AABB", item.aabb, SCAN_ITEM_REFS),
        cola: displayRef("COLA", item.cola, SCAN_ITEM_REFS),
      }));
      const pdfUrl = activeLabId
        ? `${API_BASE}/api/labs/${activeLabId}/veritascan/pdf/${scanId}/${type}`
        : `${API_BASE}/api/veritascan/pdf/${scanId}/${type}`;
      const res = await fetch(
        pdfUrl,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...authHeaders(),
          },
          body: JSON.stringify({ referenceItems }),
        }
      );
      if (!res.ok) throw new Error("PDF generation failed");
      const { token: pdfToken } = await res.json();
      const date = labTodayIso();
      const safeName = (scanMeta?.name ?? "Scan").replace(/[^a-zA-Z0-9_\- ]/g, "").trim();
      const filename = type === "executive"
        ? `VeritaScan_Executive_${safeName}_${date}.pdf`
        : `VeritaScan_Full_${safeName}_${date}.pdf`;
      downloadPdfToken(pdfToken, filename);
    } catch (e) {
      // fail silently — server may not be ready
      console.error("PDF error:", e);
    } finally {
      setPdfLoading(null);
    }
  };

  // ── Excel download ───────────────────────────────────────────────────────
  const downloadExcel = async () => {
    setExcelLoading(true);
    try {
      const referenceItems = SCAN_ITEMS.map((item) => ({
        id: item.id,
        domain: item.domain,
        question: item.question,
        tjc: item.tjc,
        cap: item.cap,
        cfr: item.cfr,
        aabb: displayRef("AABB", item.aabb, SCAN_ITEM_REFS),
        cola: displayRef("COLA", item.cola, SCAN_ITEM_REFS),
      }));
      const excelUrl = activeLabId
        ? `${API_BASE}/api/labs/${activeLabId}/veritascan/excel/${scanId}`
        : `${API_BASE}/api/veritascan/excel/${scanId}`;
      const res = await fetch(
        excelUrl,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...authHeaders(),
          },
          body: JSON.stringify({ referenceItems }),
        }
      );
      if (!res.ok) throw new Error("Excel generation failed");
      const blob = await res.blob();
      const date = labTodayIso();
      const safeName = (scanMeta?.name ?? "Scan").replace(/[^a-zA-Z0-9_\- ]/g, "").trim();
      saveAs(blob, `VeritaScan_${safeName}_${date}.xlsx`);
    } catch (e) {
      console.error("Excel error:", e);
    } finally {
      setExcelLoading(false);
    }
  };

  // ── Scroll to domain ────────────────────────────────────────────────────
  const scrollToDomain = (domain: ScanDomain) => {
    const el = sectionRefs.current[domain];
    if (el) {
      const top = el.getBoundingClientRect().top + window.scrollY - 80;
      window.scrollTo({ top, behavior: "smooth" });
    }
  };

  // ── Overall score ───────────────────────────────────────────────────────
  const score = overallScore(items);

  // Total assessed
  const totalAssessed = Object.values(items).filter(
    (i) => i.status !== "Not Assessed"
  ).length;

  const dateStr = scanMeta
    ? new Date(scanMeta.updatedAt || scanMeta.createdAt).toLocaleDateString(
        "en-US",
        { month: "short", day: "numeric", year: "numeric" }
      )
    : "";

  const isLoading = metaLoading || itemsLoading;

  // ── Loading state ───────────────────────────────────────────────────────
  // Also while this open's own read of the items is on its way, so the cached statuses never show as current.
  if ((isLoading && !scanMeta) || (!itemsReady && itemsQuery.isFetching)) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <ScanItemChangesProvider labId={activeLabId}>
    <div className="flex gap-0 relative">
      {/* ── Sidebar ─────────────────────────────────────────────────────── */}
      <aside className="hidden lg:flex flex-col gap-0 w-60 shrink-0 sticky top-0 h-screen overflow-y-auto border-r border-border bg-card/50 pt-4 pb-6">
        <div className="px-3 mb-4">
          {/* Back */}
          <Link
            href={labRoute("/veritascan-app")}
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors mb-3"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            All Scans
          </Link>

          {/* Scan name */}
          <div className="font-semibold text-sm leading-snug mb-0.5 truncate" title={scanMeta?.name}>
            {scanMeta?.name ?? "Loading…"}
          </div>
          {dateStr && (
            <p className="text-[11px] text-muted-foreground">{dateStr}</p>
          )}

          {/* Overall score */}
          <div className="mt-3 rounded-xl bg-muted/50 p-3 text-center">
            <div
              className={`text-3xl font-bold tabular-nums ${scoreColor(score)}`}
            >
              {score !== null ? `${Math.round(score)}%` : "-"}
            </div>
            <div className="text-[10px] text-muted-foreground mt-0.5">
              Overall Readiness
            </div>
            <div className="text-[10px] text-muted-foreground">
              {totalAssessed}/{SCAN_ITEMS.length} assessed
            </div>
          </div>
        </div>

        {/* Domain list */}
        <div className="px-1.5 flex-1">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/60 px-2 mb-1.5">
            Domains
          </p>
          {DOMAINS.map((domain) => (
            <SidebarDomainRow
              key={domain}
              domain={domain}
              items={items}
              onClick={() => scrollToDomain(domain)}
            />
          ))}
        </div>

        {/* Actions */}
        <div className="px-3 mt-4 space-y-2">
          {/* Save status */}
          <div className="flex items-center justify-between">
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs gap-1.5"
              onClick={handleManualSave}
              disabled={saveMutation.isPending}
              hidden={readOnly}
            >
              <Save className="h-3.5 w-3.5" />
              Save
            </Button>
            <span className="text-[11px] text-muted-foreground">
              {saveStatus === "saving" && (
                <span className="flex items-center gap-1">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Saving…
                </span>
              )}
              {saveStatus === "saved" && (
                <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                  <Check className="h-3 w-3" />
                  Saved
                </span>
              )}
            </span>
          </div>

          <Button
            size="sm"
            variant="outline"
            className="w-full h-8 text-xs gap-1.5"
            onClick={() => downloadPdf("executive")}
            data-fn="export"
            disabled={pdfLoading !== null}
          >
            {pdfLoading === "executive" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            Executive Report
          </Button>

          <Button
            size="sm"
            variant="outline"
            className="w-full h-8 text-xs gap-1.5"
            onClick={() => downloadPdf("full")}
            data-fn="export"
            disabled={pdfLoading !== null}
          >
            {pdfLoading === "full" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileText className="h-3.5 w-3.5" />
            )}
            Full Report
          </Button>

          <Button
            size="sm"
            variant="outline"
            className="w-full h-8 text-xs gap-1.5"
            onClick={downloadExcel}
            data-fn="export"
            disabled={excelLoading}
          >
            {excelLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileSpreadsheet className="h-3.5 w-3.5" />
            )}
            Excel Export
          </Button>

          {copyTargets?.allowed && !readOnly && (
            <Button size="sm" variant="outline" className="w-full h-8 text-xs gap-1.5" onClick={async () => { await flushSave(); setCopyOpen(true); }} data-testid="copy-to-lab">
              <Copy className="h-3.5 w-3.5" />
              Copy to another lab
            </Button>
          )}
        </div>
      </aside>

      {/* ── Main content ─────────────────────────────────────────────────── */}
      <div className="flex-1 min-w-0 px-4 sm:px-6 py-6">
        {/* Mobile header */}
        <div className="flex items-center justify-between gap-3 mb-6 lg:hidden">
          <div className="flex items-center gap-2">
            <Link
              href={labRoute("/veritascan-app")}
              className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <div>
              <div className="font-semibold text-sm truncate max-w-[180px]">
                {scanMeta?.name ?? "Loading…"}
              </div>
              {dateStr && (
                <p className="text-xs text-muted-foreground">{dateStr}</p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className={`text-lg font-bold ${scoreColor(score)}`}>
              {score !== null ? `${Math.round(score)}%` : "-"}
            </span>
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={handleManualSave}
              disabled={saveMutation.isPending}
              hidden={readOnly}
            >
              {saveStatus === "saving" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : saveStatus === "saved" ? (
                <Check className="h-3.5 w-3.5 text-emerald-600" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
            </Button>
          </div>
        </div>

        {/* Mobile download buttons */}
        <div className="flex gap-2 mb-4 lg:hidden flex-wrap">
          <Button
            size="sm"
            variant="outline"
            className="flex-1 text-xs h-8 gap-1.5"
            onClick={() => downloadPdf("executive")}
            data-fn="export"
            disabled={pdfLoading !== null}
          >
            <Download className="h-3.5 w-3.5" />
            Executive PDF
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="flex-1 text-xs h-8 gap-1.5"
            onClick={() => downloadPdf("full")}
            data-fn="export"
            disabled={pdfLoading !== null}
          >
            <FileText className="h-3.5 w-3.5" />
            Full PDF
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="flex-1 text-xs h-8 gap-1.5"
            onClick={downloadExcel}
            data-fn="export"
            disabled={excelLoading}
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            Excel
          </Button>
          {copyTargets?.allowed && !readOnly && (
            <Button size="sm" variant="outline" className="flex-1 text-xs h-8 gap-1.5" onClick={async () => { await flushSave(); setCopyOpen(true); }}>
              <Copy className="h-3.5 w-3.5" />
              Copy to lab
            </Button>
          )}
        </div>

        {/* Desktop page title (visible in main content when sidebar present) */}
        <div className="hidden lg:block mb-6">
          <div className="flex items-center gap-3">
            <h1 className="text-xl font-bold truncate">
              {scanMeta?.name ?? "Loading…"}
            </h1>
            <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <span>{totalAssessed}/{SCAN_ITEMS.length} assessed</span>
              {carriedCount > 0 && <span className="text-sky-700 dark:text-sky-300" data-testid="carried-count">{carriedCount} carried, not reviewed</span>}
            </div>
            <div className="ml-auto flex items-center gap-2">
              {isTeaching && (
                <Badge variant="outline" className="text-[10px] border text-indigo-700 bg-indigo-500/10 border-indigo-500/30">
                  <GraduationCap className="h-3 w-3 mr-1" /> Teaching example
                </Badge>
              )}
              {isTeaching && (
                <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => setTeachingViewOn((v) => !v)}>
                  {teachingViewOn ? "Edit scan" : "Teaching View"}
                </Button>
              )}
              {saveStatus === "saving" && (
                <span className="text-xs text-muted-foreground flex items-center gap-1">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Saving…
                </span>
              )}
              {saveStatus === "saved" && (
                <span className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                  <Check className="h-3 w-3" />
                  Saved
                </span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-3 mt-1">
            <p className="text-xs text-muted-foreground">
              {teachingViewOn
                ? "Teaching View: a guided, read-only walkthrough for training. Assessment edits are made in the scan."
                : "Status changes save automatically. Click a domain in the sidebar to navigate."}
            </p>
            {!readOnly && (
              <button
                type="button"
                onClick={() => teachingMutation.mutate({ isTeaching: !isTeaching, teachingIntro: scanMeta?.teaching_intro ?? "" })}
                disabled={teachingMutation.isPending}
                className="text-xs text-primary hover:underline disabled:opacity-50 whitespace-nowrap"
              >
                {isTeaching ? "Remove teaching flag" : "Mark as teaching example"}
              </button>
            )}
          </div>
        </div>

        {teachingViewOn ? (
          <TeachingView
            items={items}
            onChange={handleItemChange}
            readOnly={readOnly}
            accreditationChoice={accreditationChoice}
            intro={scanMeta?.teaching_intro ?? ""}
            onSaveIntro={(text) => teachingMutation.mutate({ isTeaching: true, teachingIntro: text })}
            savingIntro={teachingMutation.isPending}
          />
        ) : (
          <>
            {/* Our changes to checklist items since this lab began, until marked reviewed (B32) */}
            <ScanItemChangesBanner labId={activeLabId} />
            {(mineCount > 0 || carriedCount > 0 || show !== "all" || canBulk) && (
              <div className="flex flex-wrap items-center gap-2 mb-4" data-testid="scan-show">
                {(mineCount > 0 || carriedCount > 0 || show !== "all") && (
                  <>
                    <span className="text-xs text-muted-foreground">Show</span>
                    <Button size="sm" className="h-7 text-xs" variant={show === "all" ? "default" : "outline"} onClick={() => setShow("all")} data-testid="scan-show-all">All items</Button>
                    {(mineCount > 0 || show === "mine") && <Button size="sm" className="h-7 text-xs" variant={show === "mine" ? "default" : "outline"} onClick={() => setShow("mine")} data-testid="scan-show-mine">Assigned to me ({mineCount})</Button>}
                    {(carriedCount > 0 || show === "carried") && <Button size="sm" className="h-7 text-xs" variant={show === "carried" ? "default" : "outline"} onClick={() => setShow("carried")} data-testid="scan-show-carried">Carried, not reviewed ({carriedCount})</Button>}
                  </>
                )}
                {canBulk && (
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setSelected((p) => (p ? null : new Set()))} data-testid="scan-select-toggle">
                    {selected ? "Stop selecting" : "Select items"}
                  </Button>
                )}
              </div>
            )}
            {show === "carried" && carriedCount === 0 && <p className="text-sm text-muted-foreground mb-6">Every carried answer has been reviewed.</p>}
            {/* Domain sections */}
            {DOMAINS.map((domain) => (
              <DomainSection
                key={domain}
                domain={domain}
                items={items}
                onChange={handleItemChange}
                sectionRef={(el) => {
                  sectionRefs.current[domain] = el;
                }}
                accreditationChoice={accreditationChoice}
                evidence={evidenceCtx}
                assign={assignCtx}
                visible={itemVisible}
              />
            ))}

            {/* Parked (N/A) items section -- always renders last, below every
                active domain. Lets the lab N/A items they don't apply and have
                them disappear from active work without losing the audit trail. */}
            <ParkedItemsSection
              items={items}
              onChange={handleItemChange}
              accreditationChoice={accreditationChoice}
              evidence={evidenceCtx}
              assign={assignCtx}
              visible={itemVisible}
            />

            {/* #55 phase 3: the lab's own custom questions, scored in their own
                section (excluded from the standardized readiness %). */}
            <CustomQuestionsSection scanId={scanId} labId={activeLabId} readOnly={readOnly} />
          </>
        )}
      </div>
      {selected && !teachingViewOn && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 flex flex-wrap items-center justify-center gap-2 rounded-lg border border-border bg-background shadow-lg px-3 py-2 max-w-[calc(100vw-2rem)]" data-testid="bulk-bar">
          <span className="text-sm font-medium" data-testid="bulk-count">{selected.size} selected</span>
          <Button size="sm" className="h-8" disabled={selected.size === 0} onClick={() => setBulkOpen(true)} data-testid="bulk-open">Set answers</Button>
          <Button size="sm" variant="ghost" className="h-8" disabled={selected.size === 0} onClick={() => setSelected(new Set())}>Clear</Button>
        </div>
      )}
      {bulkOpen && selected && activeLabId && (
        <BulkSetDialog
          labId={activeLabId}
          scanId={scanId}
          itemIds={[...selected]}
          pendingCount={[...selected].filter((id) => isPending(items[id])).length}
          viaSupport={viaSupport}
          beforeSave={flushSave}
          onDone={(r) => {
            setBulkOpen(false);
            setSelected(null);
            setItems((prev) => {
              const next = { ...prev };
              for (const i of r.items) {
                next[i.item_id] = {
                  ...next[i.item_id], status: i.status, owner: i.owner ?? "", ownerUserId: i.owner_user_id, dueDate: i.due_date ?? "",
                  carriedPending: next[i.item_id]?.carriedPending && i.status === "Not Assessed",
                };
              }
              return next;
            });
          }}
          onClose={() => setBulkOpen(false)}
        />
      )}
      {openDoc && activeLabId && <LinkedDocDialog labId={activeLabId} doc={openDoc} onClose={() => setOpenDoc(null)} />}
      {copyOpen && activeLabId && copyTargets && (
        <CopyToLabDialog labId={activeLabId} scanId={scanId} scanName={scanMeta?.name ?? "Scan"} labs={copyTargets.labs} onClose={() => setCopyOpen(false)} />
      )}
      {pickingFor != null && activeLabId && (
        <AssignPersonDialog
          labId={activeLabId}
          module="veritascan"
          title={`Assign item ${GLOBAL_ORDINALS[pickingFor]}`}
          currentUserId={items[pickingFor]?.ownerUserId ?? null}
          busy={assignMutation.isPending}
          onPick={(p) => assignMutation.mutate({ itemId: pickingFor, userId: p.userId })}
          onClose={() => setPickingFor(null)}
        />
      )}
    </div>
    </ScanItemChangesProvider>
  );
}

// ─── Custom / site-specific questions section (parking-lot #55, phase 3) ──────
// The lab's own custom scan items, assessed alongside the standardized set but
// scored in THIS separate section. It has its own tally and never feeds the
// standardized readiness % (that math stays over SCAN_ITEMS only). Self-
// contained: own query + per-item save, so it cannot touch the master scoring.
interface CustomScanItem {
  custom_item_id: number;
  domain: string | null;
  question: string;
  tjc: string | null; cap: string | null; cfr: string | null; aabb: string | null; cola: string | null;
  status: ScanStatus;
  notes: string | null; owner: string | null; due_date: string | null;
}

const CUSTOM_STATUS_OPTIONS: ScanStatus[] = [
  "Not Assessed", "Compliant", "Needs Attention", "Immediate Action", "N/A",
];

function CustomQuestionsSection({
  scanId, labId, readOnly,
}: { scanId: number; labId: number | null; readOnly: boolean }) {
  const { toast } = useToast();
  const [statuses, setStatuses] = useState<Record<number, ScanStatus>>({});

  const key = labId
    ? [`/api/labs/${labId}/veritascan/scans/${scanId}/custom-items`]
    : ["vs-custom-items-disabled"];
  const { data } = useQuery<CustomScanItem[]>({
    queryKey: key,
    enabled: !!labId && !isNaN(scanId),
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/scans/${scanId}/custom-items`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`Failed to load custom questions (${res.status})`);
      return res.json();
    },
  });

  useEffect(() => {
    if (!data) return;
    setStatuses((prev) => {
      const next = { ...prev };
      for (const r of data) if (next[r.custom_item_id] === undefined) next[r.custom_item_id] = (r.status as ScanStatus) || "Not Assessed";
      return next;
    });
  }, [data]);

  const saveStatus = useMutation({
    mutationFn: async ({ id, status }: { id: number; status: ScanStatus }) => {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/scans/${scanId}/custom-items/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) throw new Error("Save failed");
      return res.json();
    },
    onError: () => toast({ title: "Custom question not saved", description: "Your last change was rejected. Try again.", variant: "destructive" }),
  });

  if (!labId || !data || data.length === 0) return null;

  const effective = (r: CustomScanItem): ScanStatus => statuses[r.custom_item_id] ?? r.status ?? "Not Assessed";
  const applicable = data.filter((r) => effective(r) !== "N/A");
  const compliant = applicable.filter((r) => effective(r) === "Compliant").length;
  const pct = applicable.length > 0 ? (compliant / applicable.length) * 100 : null;

  const onChange = (id: number, status: ScanStatus) => {
    setStatuses((p) => ({ ...p, [id]: status }));
    saveStatus.mutate({ id, status });
  };

  return (
    <div className="mb-10">
      <div className="flex items-center gap-3 mb-3 flex-wrap">
        <Badge variant="outline" className="text-xs font-semibold px-2.5 py-1 border-primary/30 text-primary">
          Custom / site-specific
        </Badge>
        <span className="text-xs text-muted-foreground">{data.length} question{data.length !== 1 ? "s" : ""}</span>
        {pct !== null && (
          <span className={`text-xs font-semibold ${scoreColor(pct)}`}>{Math.round(pct)}% compliant</span>
        )}
        <span className="text-[11px] text-muted-foreground/70">Not included in the standardized readiness score</span>
      </div>
      <div className="space-y-0.5">
        {data.map((r) => {
          const st = effective(r);
          return (
            <div key={r.custom_item_id} className={`px-3 py-2.5 rounded-lg mb-1 transition-colors ${rowBorderClass(st)}`}>
              <div className="flex-1 min-w-0">
                {r.domain && <Badge variant="outline" className="text-[10px] mb-1">{r.domain}</Badge>}
                <p className="text-sm leading-snug">{r.question}</p>
                {(r.tjc || r.cap || r.cfr || r.aabb || r.cola) && (
                  <p className="text-[11px] text-muted-foreground mt-1">
                    {[
                      r.tjc && `TJC: ${r.tjc}`, r.cap && `CAP: ${r.cap}`, r.cfr && `CFR: ${r.cfr}`,
                      r.aabb && `AABB: ${r.aabb}`, r.cola && `COLA: ${r.cola}`,
                    ].filter(Boolean).join("  ·  ")}
                  </p>
                )}
                <div className="mt-2">
                  <Select value={st} onValueChange={(v) => onChange(r.custom_item_id, v as ScanStatus)} disabled={readOnly}>
                    <SelectTrigger className={`h-7 text-xs w-40 border ${STATUS_COLORS[st]}`}><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {CUSTOM_STATUS_OPTIONS.map((s) => <SelectItem key={s} value={s} className="text-xs">{s}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
