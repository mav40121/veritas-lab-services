// VeritaScan® Evidence Library (Phase A, 2026-06-02)
//
// URL-pointers-only document library per the locked architectural decision
// (see project_veritascan_url_pointers_only memory entry). No file uploads.
// The lab links external URLs (SharePoint, Drive, OneDrive, network share,
// etc.) and VeritaScan stores only metadata + the URL.
//
// Phase A scope:
//   - Library table (filter by type, search by title/description)
//   - Add document modal (title, type, display label, external URL,
//     storage provider, version, effective date, review due date)
//   - Edit document drawer with archive action
//   - Settings tab for per-type review-window defaults
//
// Phase B (checklist linking) and Phase C (Inspection Proof view) ship
// separately. The detail drawer carries a placeholder "Linked checklist
// items" section that Phase B fills in.

import { useEffect, useMemo, useState } from "react";
import { labTodayIso, labDayOf } from "@/lib/labDate";
import { useIsReadOnly } from "@/components/SubscriptionBanner";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { authHeaders } from "@/lib/auth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { ExternalLink, Archive, Pencil, Plus, Search, Link2, X, FileCheck2, FileSpreadsheet } from "lucide-react";
import { SCAN_ITEMS } from "@/lib/veritaScanData";
import { displayRef, SCAN_ITEM_REFS } from "@shared/accreditorRefs";
import { Link as RouterLink } from "wouter";
import { useLabRoute } from "@/hooks/useLabRoute";

const API_BASE = "";

const DOC_TYPES = [
  { value: "policy",            label: "Policy" },
  { value: "procedure",         label: "Procedure" },
  { value: "training_record",   label: "Training Record" },
  { value: "competency",        label: "Competency Assessment" },
  { value: "validation_study",  label: "Validation Study" },
  { value: "equipment_log",     label: "Equipment Log" },
  { value: "regulatory_record", label: "Regulatory Record" },
  { value: "other",             label: "Other" },
] as const;

const STORAGE_PROVIDERS = [
  { value: "sharepoint",     label: "SharePoint" },
  { value: "google_drive",   label: "Google Drive" },
  { value: "onedrive",       label: "OneDrive" },
  { value: "network_share",  label: "Network Share" },
  { value: "dropbox",        label: "Dropbox" },
  { value: "box",            label: "Box" },
  { value: "internal_url",   label: "Internal URL" },
  { value: "other",          label: "Other" },
] as const;

const DOC_TYPE_LABEL_MAP = Object.fromEntries(DOC_TYPES.map(t => [t.value, t.label]));

interface LabDocument {
  id: number;
  lab_id: number;
  title: string;
  description: string | null;
  document_type: string;
  display_label: string | null;
  external_url: string;
  storage_provider: string | null;
  version: string | null;
  status: string;
  superseded_by_document_id: number | null;
  effective_date: string | null;
  review_due_date: string | null;
  linked_at: string;
  linked_by_user_id: number;
  // Wave A1.3 (2026-06-06): per-link owner attestation.
  owner_user_id: number | null;
  owner_name: string | null;
  owner_attested_at: string | null;
}

// Wave A1.3 (2026-06-06): lab members for the Owner picker.
interface LabMemberPick {
  user_id: number;
  name: string;
  email: string;
}

interface TypeDefault {
  document_type: string;
  default_review_days: number | null;
}

function humanizeType(value: string): string {
  return DOC_TYPE_LABEL_MAP[value] || value;
}

function reviewStatus(due: string | null): { tone: "ok" | "amber" | "red" | "none"; label: string } {
  if (!due) return { tone: "none", label: "No review set" };
  const dueDate = new Date(due + "T00:00:00");
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const daysOut = Math.floor((dueDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
  if (daysOut < 0) return { tone: "red", label: `${-daysOut} day${daysOut === -1 ? "" : "s"} overdue` };
  if (daysOut <= 30) return { tone: "amber", label: `Due in ${daysOut} day${daysOut === 1 ? "" : "s"}` };
  return { tone: "ok", label: `Due ${due}` };
}

export default function VeritaScanDocumentLibraryPage() {
  // #84 Phase 3: the document library and its links are VeritaScan setup.
  const isReadOnly = useIsReadOnly("veritascan");
  const labId = useActiveLabId();
  const labRoute = useLabRoute();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [filterType, setFilterType] = useState<string>("all");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [searchQ, setSearchQ] = useState("");
  // Wave A1.1 (2026-06-06): "Needs review" filter surfaces rows linked
  // before the required-date gate landed (NULL effective_date or NULL
  // review_due_date) plus rows past their review_due_date.
  const [needsReviewOnly, setNeedsReviewOnly] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [editDoc, setEditDoc] = useState<LabDocument | null>(null);

  const docsQuery = useQuery<LabDocument[]>({
    queryKey: [`/api/labs/${labId}/veritascan/documents`, filterType, includeArchived, searchQ, needsReviewOnly],
    enabled: !!labId,
    queryFn: async () => {
      const params = new URLSearchParams();
      if (filterType !== "all") params.set("type", filterType);
      if (includeArchived) params.set("include_archived", "1");
      if (searchQ.trim()) params.set("q", searchQ.trim());
      if (needsReviewOnly) params.set("filter", "needs-review");
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/documents?${params}`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`Failed to load documents (${res.status})`);
      return res.json();
    },
  });

  const defaultsQuery = useQuery<TypeDefault[]>({
    queryKey: [`/api/labs/${labId}/veritascan/document-type-defaults`],
    enabled: !!labId,
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/document-type-defaults`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`Failed to load defaults (${res.status})`);
      return res.json();
    },
  });

  const createMutation = useMutation({
    mutationFn: async (body: Record<string, any>) => {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/documents`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error || `Create failed (${res.status})`);
      }
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Document added" });
      qc.invalidateQueries({ queryKey: [`/api/labs/${labId}/veritascan/documents`] });
      setAddOpen(false);
    },
    onError: (err: Error) => {
      toast({ title: "Could not add document", description: err.message, variant: "destructive" });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, body }: { id: number; body: Record<string, any> }) => {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/documents/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error || `Update failed (${res.status})`);
      }
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Document updated" });
      qc.invalidateQueries({ queryKey: [`/api/labs/${labId}/veritascan/documents`] });
      setEditDoc(null);
    },
    onError: (err: Error) => {
      toast({ title: "Could not update document", description: err.message, variant: "destructive" });
    },
  });

  const archiveMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/documents/${id}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error || `Archive failed (${res.status})`);
      }
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Document archived" });
      qc.invalidateQueries({ queryKey: [`/api/labs/${labId}/veritascan/documents`] });
      setEditDoc(null);
    },
    onError: (err: Error) => {
      toast({ title: "Could not archive document", description: err.message, variant: "destructive" });
    },
  });

  const setDefaultMutation = useMutation({
    mutationFn: async ({ type, days }: { type: string; days: number | null }) => {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/document-type-defaults/${type}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ default_review_days: days }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error || `Update default failed (${res.status})`);
      }
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [`/api/labs/${labId}/veritascan/document-type-defaults`] });
      toast({ title: "Default updated" });
    },
    onError: (err: Error) => {
      toast({ title: "Could not update default", description: err.message, variant: "destructive" });
    },
  });

  const docs = docsQuery.data || [];
  const defaults = defaultsQuery.data || [];

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8">
      <div className="flex items-start justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold">VeritaScan® Evidence Library</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Link external documents that satisfy your accreditation checklists. URLs only. Files stay in your SharePoint, Drive, OneDrive, or network share.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button asChild variant="outline" data-testid="button-inspection-proof">
            <RouterLink href={labRoute("/veritascan/inspection-proof")}>
              <FileCheck2 size={14} className="mr-1.5" />Inspection Proof View
            </RouterLink>
          </Button>
          {/* Wave A1.4 (2026-06-06): xlsx export with surveyor-defensibility
              About sheet (URL pointers only, no PHI by architecture,
              per-document attestation). Same auth path as the list endpoint. */}
          <Button
            variant="outline"
            data-testid="button-export-library"
            data-fn="export"
            onClick={async () => {
              try {
                const r = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/documents/export.xlsx`, { headers: authHeaders() });
                if (!r.ok) throw new Error(`Export failed (${r.status})`);
                const blob = await r.blob();
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                const today = labTodayIso();
                a.download = `VeritaScan_Library_${today}.xlsx`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(url);
              } catch (err: any) {
                toast({ title: "Export failed", description: err.message, variant: "destructive" });
              }
            }}
          >
            <FileSpreadsheet size={14} className="mr-1.5" />Export
          </Button>
          <Button hidden={isReadOnly} onClick={() => setAddOpen(true)} data-testid="button-add-document">
            <Plus size={14} className="mr-1.5" />Add Document
          </Button>
        </div>
      </div>

      <Tabs defaultValue="library">
        <TabsList>
          <TabsTrigger value="library">Library</TabsTrigger>
          <TabsTrigger value="settings">Review-Cadence Defaults</TabsTrigger>
        </TabsList>

        <TabsContent value="library" className="mt-4">
          <Card>
            <CardContent className="p-4 space-y-4">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1.5">
                  <Search size={14} className="text-muted-foreground" />
                  <Input
                    placeholder="Search title / description"
                    value={searchQ}
                    onChange={e => setSearchQ(e.target.value)}
                    className="h-9 w-64"
                    data-testid="input-search-documents"
                  />
                </div>
                <Select value={filterType} onValueChange={setFilterType}>
                  <SelectTrigger className="h-9 w-56"><SelectValue placeholder="All types" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All types</SelectItem>
                    {DOC_TYPES.map(t => (
                      <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <label className="flex items-center gap-1.5 text-xs">
                  <input type="checkbox" checked={includeArchived} onChange={e => setIncludeArchived(e.target.checked)} />
                  Include archived
                </label>
                {/* Wave A1.1: Needs review surface (NULL or past-due dates) */}
                <label className="flex items-center gap-1.5 text-xs">
                  <input type="checkbox" checked={needsReviewOnly} onChange={e => setNeedsReviewOnly(e.target.checked)} data-testid="checkbox-needs-review" />
                  Needs review
                </label>
              </div>

              <div className="overflow-auto max-h-[70vh]">
                <table className="w-full text-sm">
                  <thead className="[&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-muted">
                    <tr className="border-b text-xs text-muted-foreground">
                      <th className="text-left py-2 pr-3">Document</th>
                      <th className="text-left py-2 pr-3">Type</th>
                      <th className="text-left py-2 pr-3">Storage</th>
                      <th className="text-left py-2 pr-3">Version</th>
                      <th className="text-left py-2 pr-3">Effective</th>
                      <th className="text-left py-2 pr-3">Review</th>
                      <th className="text-left py-2 pr-3">Status</th>
                      <th className="text-right py-2 pr-3">Open</th>
                      <th className="text-right py-2 pr-3"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {docsQuery.isLoading && (
                      <tr><td colSpan={9} className="text-center py-8 text-sm text-muted-foreground">
                        Loading documents...
                      </td></tr>
                    )}
                    {docsQuery.isError && !docsQuery.isLoading && (
                      <tr><td colSpan={9} className="text-center py-8 text-sm text-red-600 dark:text-red-400">
                        Could not load documents. Check your connection and retry.
                      </td></tr>
                    )}
                    {!docsQuery.isLoading && !docsQuery.isError && docs.length === 0 && (
                      <tr><td colSpan={9} className="text-center py-8 text-sm text-muted-foreground">
                        No documents yet. Click <strong>Add Document</strong> to link your first one.
                      </td></tr>
                    )}
                    {docs.map(doc => {
                      const rs = reviewStatus(doc.review_due_date);
                      return (
                        <tr key={doc.id} className="border-b border-border/40 hover:bg-muted/40">
                          <td className="py-2 pr-3">
                            <div className="font-medium">{doc.display_label || doc.title}</div>
                            {doc.display_label && doc.display_label !== doc.title && (
                              <div className="text-xs text-muted-foreground">{doc.title}</div>
                            )}
                          </td>
                          <td className="py-2 pr-3"><Badge variant="outline">{humanizeType(doc.document_type)}</Badge></td>
                          <td className="py-2 pr-3 text-xs">{doc.storage_provider ? (STORAGE_PROVIDERS.find(s => s.value === doc.storage_provider)?.label ?? doc.storage_provider) : "—"}</td>
                          <td className="py-2 pr-3 text-xs">{doc.version || "—"}</td>
                          <td className="py-2 pr-3 text-xs">{doc.effective_date || "—"}</td>
                          <td className="py-2 pr-3 text-xs">
                            <span className={
                              rs.tone === "red" ? "text-red-600 dark:text-red-400 font-medium"
                              : rs.tone === "amber" ? "text-amber-600 dark:text-amber-400 font-medium"
                              : "text-muted-foreground"
                            }>{rs.label}</span>
                          </td>
                          <td className="py-2 pr-3">
                            {doc.status === "active"
                              ? <Badge className="bg-green-500/10 text-green-400 border-green-500/30 border">Active</Badge>
                              : doc.status === "superseded"
                                ? <Badge variant="outline">Superseded</Badge>
                                : doc.status === "draft"
                                  ? <Badge variant="outline">Draft</Badge>
                                  : <Badge variant="outline" className="text-muted-foreground">Archived</Badge>}
                          </td>
                          <td className="py-2 pr-3 text-right">
                            <a href={doc.external_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center text-primary hover:underline text-xs" data-testid={`link-open-${doc.id}`}>
                              <ExternalLink size={12} className="mr-1" />Open
                            </a>
                          </td>
                          <td className="py-2 pr-3 text-right">
                            <Button hidden={isReadOnly} variant="ghost" size="sm" onClick={() => setEditDoc(doc)} data-testid={`button-edit-${doc.id}`}>
                              <Pencil size={13} />
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="settings" className="mt-4">
          <Card>
            <CardHeader><CardTitle className="text-base">Per-Type Review-Cadence Defaults</CardTitle></CardHeader>
            <CardContent>
              <p className="text-xs text-muted-foreground mb-4">
                Set a default review window for each document type. New documents auto-fill the review-due date based on these defaults. Leave a field blank to disable the default for that type. Lab admins can still override on individual documents.
              </p>
              <div className="space-y-2">
                {DOC_TYPES.map(t => {
                  const current = defaults.find(d => d.document_type === t.value);
                  return (
                    <DefaultRow
                      key={t.value}
                      typeValue={t.value}
                      typeLabel={t.label}
                      initialDays={current?.default_review_days ?? null}
                      onSave={(days) => setDefaultMutation.mutate({ type: t.value, days })}
                    />
                  );
                })}
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <AddDocumentDialog
        open={addOpen}
        labId={labId!}
        onClose={() => setAddOpen(false)}
        onSubmit={(body) => createMutation.mutate(body)}
        pending={createMutation.isPending}
      />

      {editDoc && (
        <EditDocumentDialog
          doc={editDoc}
          labId={labId!}
          onClose={() => setEditDoc(null)}
          onSubmit={(body) => updateMutation.mutate({ id: editDoc.id, body })}
          onArchive={() => archiveMutation.mutate(editDoc.id)}
          pending={updateMutation.isPending || archiveMutation.isPending}
        />
      )}
    </div>
  );
}

function DefaultRow({ typeValue, typeLabel, initialDays, onSave }: {
  typeValue: string;
  typeLabel: string;
  initialDays: number | null;
  onSave: (days: number | null) => void;
}) {
  // #84 Phase 3: the document library and its links are VeritaScan setup.
  const isReadOnly = useIsReadOnly("veritascan");
  const [val, setVal] = useState<string>(initialDays !== null ? String(initialDays) : "");
  useEffect(() => { setVal(initialDays !== null ? String(initialDays) : ""); }, [initialDays]);
  const dirty = (initialDays ?? null) !== (val.trim() === "" ? null : Number(val));
  return (
    <div className="flex items-center gap-3">
      <Label className="text-sm w-48">{typeLabel}</Label>
      <Input
        type="text" inputMode="decimal"
        min={0}
        max={3650}
        value={val}
        onChange={e => setVal(e.target.value)}
        className="h-8 w-32 text-sm"
        placeholder="days"
        data-testid={`input-default-${typeValue}`}
      />
      <span className="text-xs text-muted-foreground">days</span>
      <Button hidden={isReadOnly}
        variant="outline"
        size="sm"
        disabled={!dirty}
        onClick={() => onSave(val.trim() === "" ? null : Number(val))}
        data-testid={`button-save-default-${typeValue}`}
      >
        Save
      </Button>
    </div>
  );
}

function AddDocumentDialog({ open, labId, onClose, onSubmit, pending }: {
  open: boolean;
  labId: number;
  onClose: () => void;
  onSubmit: (body: Record<string, any>) => void;
  pending: boolean;
}) {
  const [form, setForm] = useState({
    title: "",
    document_type: "policy",
    display_label: "",
    external_url: "",
    storage_provider: "",
    version: "",
    effective_date: "",
    review_due_date: "",
    description: "",
    owner_user_id: "" as string,
  });
  useEffect(() => {
    if (open) setForm({
      title: "", document_type: "policy", display_label: "", external_url: "",
      storage_provider: "", version: "", effective_date: "", review_due_date: "",
      description: "", owner_user_id: "",
    });
  }, [open]);
  // Wave A1.3 (2026-06-06): pull active members for the Owner picker.
  const membersQuery = useQuery<LabMemberPick[]>({
    queryKey: [`/api/labs/${labId}/members`],
    enabled: open && !!labId,
    queryFn: async () => {
      const r = await fetch(`${API_BASE}/api/labs/${labId}/members`, { headers: authHeaders() });
      if (!r.ok) return [];
      const data = await r.json();
      return Array.isArray(data?.members) ? data.members : Array.isArray(data) ? data : [];
    },
  });
  const members = membersQuery.data || [];
  // Wave A1.1 (2026-06-06): effective_date is required at write time; the
  // server validates the same constraint so submitting without it would
  // return a 400. Surface the requirement in the form before the request.
  // Wave A1.2 (2026-06-06): storage_provider added to the gate.
  // Wave A1.3 (2026-06-06): owner_user_id added to the gate.
  const canSubmit = form.title.trim() && form.external_url.trim() && form.effective_date.trim() && form.storage_provider.trim() && form.owner_user_id.trim();
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Add Document</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 max-h-[60vh] overflow-y-auto">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>Title *</Label>
              <Input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="e.g. Critical Value Reporting Policy" data-testid="input-add-title" />
            </div>
            <div className="space-y-1">
              <Label>Document Type *</Label>
              <Select value={form.document_type} onValueChange={v => setForm({ ...form, document_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {DOC_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1">
            <Label>External URL *</Label>
            <Input value={form.external_url} onChange={e => setForm({ ...form, external_url: e.target.value })} placeholder="https://yourorg.sharepoint.com/policies/critical-values.docx" data-testid="input-add-url" />
            <p className="text-xs text-muted-foreground">URL pointer to your document in SharePoint, Drive, OneDrive, or another store. VeritaAssure never stores the file itself.</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>Storage Provider <span className="text-red-500" aria-hidden>*</span></Label>
              <Select value={form.storage_provider || ""} onValueChange={v => setForm({ ...form, storage_provider: v })}>
                <SelectTrigger><SelectValue placeholder="Pick one" /></SelectTrigger>
                <SelectContent>
                  {STORAGE_PROVIDERS.map(s => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Display Label</Label>
              <Input value={form.display_label} onChange={e => setForm({ ...form, display_label: e.target.value })} placeholder="Override what appears in the library" />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1">
              <Label>Version</Label>
              <Input value={form.version} onChange={e => setForm({ ...form, version: e.target.value })} placeholder="3.2" />
            </div>
            <div className="space-y-1">
              <Label>Effective Date <span className="text-red-500" aria-hidden>*</span></Label>
              <Input type="date" value={form.effective_date} onChange={e => setForm({ ...form, effective_date: e.target.value })} required />
            </div>
            <div className="space-y-1">
              <Label>Review Due</Label>
              <Input type="date" value={form.review_due_date} onChange={e => setForm({ ...form, review_due_date: e.target.value })} />
            </div>
          </div>
          <div className="space-y-1">
            <Label>Owner <span className="text-red-500" aria-hidden>*</span></Label>
            <Select value={form.owner_user_id} onValueChange={v => setForm({ ...form, owner_user_id: v })}>
              <SelectTrigger data-testid="select-add-owner"><SelectValue placeholder="Who attests this URL is authoritative?" /></SelectTrigger>
              <SelectContent>
                {members.map(m => (
                  <SelectItem key={m.user_id} value={String(m.user_id)}>{m.name || m.email}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">Their name + the current date are stamped on the record as the attestation.</p>
          </div>
          <div className="space-y-1">
            <Label>Description</Label>
            <textarea value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} className="w-full min-h-[60px] rounded-md border border-input bg-background px-3 py-2 text-sm" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={pending}>Cancel</Button>
          <Button
            onClick={() => onSubmit({
              ...form,
              owner_user_id: Number(form.owner_user_id) || null,
              storage_provider: form.storage_provider || null,
              display_label: form.display_label || null,
              version: form.version || null,
              effective_date: form.effective_date || null,
              review_due_date: form.review_due_date || null,
              description: form.description || null,
            })}
            disabled={!canSubmit || pending}
            data-testid="button-submit-add"
          >
            {pending ? "Adding..." : "Add Document"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditDocumentDialog({ doc, labId, onClose, onSubmit, onArchive, pending }: {
  doc: LabDocument;
  labId: number;
  onClose: () => void;
  onSubmit: (body: Record<string, any>) => void;
  onArchive: () => void;
  pending: boolean;
}) {
  const [form, setForm] = useState({
    title: doc.title,
    document_type: doc.document_type,
    display_label: doc.display_label || "",
    external_url: doc.external_url,
    storage_provider: doc.storage_provider || "",
    version: doc.version || "",
    effective_date: doc.effective_date || "",
    review_due_date: doc.review_due_date || "",
    description: doc.description || "",
    status: doc.status,
    owner_user_id: doc.owner_user_id ? String(doc.owner_user_id) : "",
  });
  // Wave A1.3 (2026-06-06): pull active members for the Owner picker.
  const membersQuery = useQuery<LabMemberPick[]>({
    queryKey: [`/api/labs/${labId}/members`],
    enabled: !!labId,
    queryFn: async () => {
      const r = await fetch(`${API_BASE}/api/labs/${labId}/members`, { headers: authHeaders() });
      if (!r.ok) return [];
      const data = await r.json();
      return Array.isArray(data?.members) ? data.members : Array.isArray(data) ? data : [];
    },
  });
  const members = membersQuery.data || [];
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Edit Document</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 max-h-[60vh] overflow-y-auto">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>Title</Label>
              <Input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label>Document Type</Label>
              <Select value={form.document_type} onValueChange={v => setForm({ ...form, document_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {DOC_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1">
            <Label>External URL</Label>
            <Input value={form.external_url} onChange={e => setForm({ ...form, external_url: e.target.value })} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>Storage Provider <span className="text-red-500" aria-hidden>*</span></Label>
              <Select value={form.storage_provider || ""} onValueChange={v => setForm({ ...form, storage_provider: v })}>
                <SelectTrigger><SelectValue placeholder="Pick one" /></SelectTrigger>
                <SelectContent>
                  {STORAGE_PROVIDERS.map(s => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Display Label</Label>
              <Input value={form.display_label} onChange={e => setForm({ ...form, display_label: e.target.value })} />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1">
              <Label>Version</Label>
              <Input value={form.version} onChange={e => setForm({ ...form, version: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label>Effective Date <span className="text-red-500" aria-hidden>*</span></Label>
              <Input type="date" value={form.effective_date} onChange={e => setForm({ ...form, effective_date: e.target.value })} required />
            </div>
            <div className="space-y-1">
              <Label>Review Due</Label>
              <Input type="date" value={form.review_due_date} onChange={e => setForm({ ...form, review_due_date: e.target.value })} />
            </div>
          </div>
          <div className="space-y-1">
            <Label>Owner <span className="text-red-500" aria-hidden>*</span></Label>
            <Select value={form.owner_user_id} onValueChange={v => setForm({ ...form, owner_user_id: v })}>
              <SelectTrigger data-testid="select-edit-owner"><SelectValue placeholder="Who attests this URL is authoritative?" /></SelectTrigger>
              <SelectContent>
                {members.map(m => (
                  <SelectItem key={m.user_id} value={String(m.user_id)}>{m.name || m.email}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {doc.owner_name && doc.owner_attested_at && (
              <p className="text-xs text-muted-foreground">Last attested by <strong>{doc.owner_name}</strong> on {labDayOf(doc.owner_attested_at)}. Changing owner restamps the attestation.</p>
            )}
          </div>
          <div className="space-y-1">
            <Label>Description</Label>
            <textarea value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} className="w-full min-h-[60px] rounded-md border border-input bg-background px-3 py-2 text-sm" />
          </div>
          <LinkedItemsSection docId={doc.id} />
          <LinkedPolicySection docId={doc.id} />
          </div>
        <DialogFooter className="justify-between">
          <Button variant="outline" onClick={onArchive} disabled={pending || doc.status === "archived"} data-fn="delete">
            <Archive size={13} className="mr-1.5" />Archive
          </Button>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={pending}>Cancel</Button>
            <Button
              onClick={() => {
                // Wave A1.1 (2026-06-06): the server PATCH rejects clearing
                // effective_date or review_due_date once set. If the user
                // blanks them here, skip the field so the existing value
                // stays. Non-empty dates flow through normally.
                const body: Record<string, any> = {
                  ...form,
                  display_label: form.display_label || null,
                  version: form.version || null,
                  description: form.description || null,
                };
                // Wave A1.1 + A1.2 + A1.3 (2026-06-06): the server PATCH rejects
                // clearing required fields once set. If the user blanks
                // them here, skip the field so the existing value stays.
                // Non-empty values flow through normally. This lets
                // labs save other field edits without being forced to
                // fix every required field at once; the needs-review
                // filter still surfaces incomplete rows for cleanup.
                if (form.effective_date.trim()) body.effective_date = form.effective_date;
                else delete body.effective_date;
                if (form.review_due_date.trim()) body.review_due_date = form.review_due_date;
                else delete body.review_due_date;
                if (form.storage_provider.trim()) body.storage_provider = form.storage_provider;
                else delete body.storage_provider;
                if (form.owner_user_id.trim()) body.owner_user_id = Number(form.owner_user_id);
                else delete body.owner_user_id;
                onSubmit(body);
              }}
              disabled={pending}
              data-testid="button-submit-edit"
            >
              {pending ? "Saving..." : "Save"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Phase B: linked checklist items section in the edit drawer ─────────────
function LinkedItemsSection({ docId }: { docId: number }) {
  // #84 Phase 3: the document library and its links are VeritaScan setup.
  const isReadOnly = useIsReadOnly("veritascan");
  const labId = useActiveLabId();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [pickerOpen, setPickerOpen] = useState(false);

  const linksQuery = useQuery<{ id: number; checklist_item_id: number; notes: string | null; linked_at: string }[]>({
    queryKey: [`/api/labs/${labId}/veritascan/documents/${docId}/links`],
    enabled: !!labId,
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/documents/${docId}/links`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`Failed to load links (${res.status})`);
      return res.json();
    },
  });

  const linkMutation = useMutation({
    mutationFn: async (checklistItemId: number) => {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/documents/${docId}/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ checklist_item_id: checklistItemId }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error || `Link failed (${res.status})`);
      }
      return res.json();
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: [`/api/labs/${labId}/veritascan/documents/${docId}/links`] }),
    onError: (err: Error) => toast({ title: "Could not link item", description: err.message, variant: "destructive" }),
  });

  const unlinkMutation = useMutation({
    mutationFn: async (linkId: number) => {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/documents/${docId}/links/${linkId}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error || `Unlink failed (${res.status})`);
      }
      return res.json();
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: [`/api/labs/${labId}/veritascan/documents/${docId}/links`] }),
    onError: (err: Error) => toast({ title: "Could not unlink item", description: err.message, variant: "destructive" }),
  });

  const links = linksQuery.data || [];
  const linkedIds = useMemo(() => new Set(links.map(l => l.checklist_item_id)), [links]);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Label className="text-sm">Linked Checklist Items <span className="text-muted-foreground text-xs">({links.length})</span></Label>
        <Button hidden={isReadOnly} variant="outline" size="sm" onClick={() => setPickerOpen(true)} data-testid="button-open-link-picker">
          <Link2 size={13} className="mr-1.5" />Link Items
        </Button>
      </div>
      {links.length === 0 && (
        <p className="text-xs text-muted-foreground italic">No checklist items linked yet.</p>
      )}
      <div className="space-y-1.5">
        {links.map(link => {
          const item = SCAN_ITEMS.find(i => i.id === link.checklist_item_id);
          return (
            <div key={link.id} className="flex items-start gap-2 p-2 rounded border bg-muted/30">
              <div className="flex-1 text-xs">
                <div className="font-medium">#{link.checklist_item_id} <span className="text-muted-foreground">[{item?.domain || "?"}]</span></div>
                <div className="text-muted-foreground line-clamp-2">{item?.question || "Item not found"}</div>
                <div className="text-muted-foreground mt-1 text-[10px]">
                  {item ? `TJC: ${item.tjc} | CAP: ${item.cap} | CFR: ${item.cfr} | AABB: ${displayRef("AABB", item.aabb, SCAN_ITEM_REFS)}${displayRef("COLA", item.cola, SCAN_ITEM_REFS) ? ` | COLA: ${displayRef("COLA", item.cola, SCAN_ITEM_REFS)}` : ""}` : ""}
                </div>
              </div>
              <Button hidden={isReadOnly} variant="ghost" size="sm" onClick={() => unlinkMutation.mutate(link.id)} disabled={unlinkMutation.isPending} data-testid={`button-unlink-${link.id}`} data-fn="delete">
                <X size={13} />
              </Button>
            </div>
          );
        })}
      </div>
      {pickerOpen && (
        <ChecklistItemPicker
          alreadyLinkedIds={linkedIds}
          onPick={(itemId) => {
            linkMutation.mutate(itemId);
            setPickerOpen(false);
          }}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </div>
  );
}

// ─── Linked VeritaPolicy policy: attach one of the lab's VeritaPolicy policies
// to this document (optional) and open it from here. Reuses the existing
// cross-link endpoints (target_module = "veritapolicy"); the policy list and
// the inline render both come from VeritaPolicy. No new backend.
type PolicyDoc = { id: number; title: string; status?: string; current_file_format?: string | null };
type PolicyXLink = { id: number; document_id: number; target_module: string; target_entity_id: number; target_entity_label: string | null; linked_at: string };

function LinkedPolicySection({ docId }: { docId: number }) {
  // #84 Phase 3: the document library and its links are VeritaScan setup.
  const isReadOnly = useIsReadOnly("veritascan");
  const labId = useActiveLabId();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const xlinkKey = `/api/labs/${labId}/veritascan/documents/${docId}/cross-links`;

  const xlinksQuery = useQuery<PolicyXLink[]>({
    queryKey: [xlinkKey],
    enabled: !!labId,
    queryFn: async () => {
      const res = await fetch(`${API_BASE}${xlinkKey}`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`Failed to load links (${res.status})`);
      return res.json();
    },
  });
  const policyLinks = (xlinksQuery.data || []).filter(x => x.target_module === "veritapolicy");
  const linkedPolicyIds = useMemo(() => new Set(policyLinks.map(l => l.target_entity_id)), [policyLinks]);

  const policiesQuery = useQuery<PolicyDoc[]>({
    queryKey: [`/api/labs/${labId}/veritapolicy/documents`, "scan-link-picker"],
    enabled: !!labId && pickerOpen,
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritapolicy/documents`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`Failed to load policies (${res.status})`);
      const body = await res.json();
      return (body?.documents || []) as PolicyDoc[];
    },
  });

  const linkMutation = useMutation({
    mutationFn: async (policy: PolicyDoc) => {
      const res = await fetch(`${API_BASE}${xlinkKey}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ target_module: "veritapolicy", target_entity_id: policy.id, target_entity_label: policy.title }),
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e?.error || `Link failed (${res.status})`); }
      return res.json();
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: [xlinkKey] }),
    onError: (err: Error) => toast({ title: "Could not link policy", description: err.message, variant: "destructive" }),
  });

  const unlinkMutation = useMutation({
    mutationFn: async (linkId: number) => {
      const res = await fetch(`${API_BASE}${xlinkKey}/${linkId}`, { method: "DELETE", headers: authHeaders() });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e?.error || `Unlink failed (${res.status})`); }
      return res.json();
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: [xlinkKey] }),
    onError: (err: Error) => toast({ title: "Could not unlink policy", description: err.message, variant: "destructive" }),
  });

  // Open the linked policy. VeritaPolicy render returns a PDF blob for PDFs and
  // JSON { html } for DOCX/HTML; handle both. Bearer auth means we fetch first.
  // HTML goes to a pre-opened tab (popup-safe). A PDF blob must NOT be handed to
  // that tab: with Adobe Acrobat as the PDF handler the tab is left on about:blank
  // while Acrobat grabs the blob (parking lot #63), so PDFs close the pre-opened
  // tab and go through an anchor download instead.
  const openPolicy = async (policyId: number) => {
    if (opening) return;
    setOpening(true);
    const win = window.open("", "_blank");
    try {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritapolicy/documents/${policyId}/render`, { headers: authHeaders() });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e?.error || `Open failed (${res.status})`); }
      const ct = res.headers.get("content-type") || "";
      if (ct.includes("application/json")) {
        const body = await res.json();
        const blob = new Blob([body?.html || "<p>This policy has no viewable content.</p>"], { type: "text/html" });
        const url = URL.createObjectURL(blob);
        if (win) win.location.href = url; else window.open(url, "_blank");
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      } else {
        if (win) win.close();
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        // PDF or image policy (2026-10-16: more file types); name the file by what came back.
        a.download = `Policy_${policyId}.${ct.startsWith("image/png") ? "png" : ct.startsWith("image/jpeg") ? "jpg" : "pdf"}`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
    } catch (err: any) {
      if (win) win.close();
      toast({ title: "Could not open policy", description: String(err?.message || err), variant: "destructive" });
    } finally {
      setOpening(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Label className="text-sm">Linked Policy <span className="text-muted-foreground text-xs">({policyLinks.length})</span></Label>
        <Button hidden={isReadOnly} variant="outline" size="sm" onClick={() => setPickerOpen(true)} data-testid="button-open-policy-picker">
          <Link2 size={13} className="mr-1.5" />Link Policy
        </Button>
      </div>
      {policyLinks.length === 0 && (
        <p className="text-xs text-muted-foreground italic">No VeritaDC policy linked. Link one so it can be opened from here.</p>
      )}
      <div className="space-y-1.5">
        {policyLinks.map(link => (
          <div key={link.id} className="flex items-center gap-2 p-2 rounded border bg-muted/30" data-testid={`policy-link-${link.id}`}>
            <FileCheck2 size={14} className="text-primary shrink-0" />
            <div className="flex-1 text-xs font-medium truncate" title={link.target_entity_label || `Policy #${link.target_entity_id}`}>
              {link.target_entity_label || `Policy #${link.target_entity_id}`}
            </div>
            <Button variant="ghost" size="sm" className="h-7" onClick={() => openPolicy(link.target_entity_id)} disabled={opening} data-testid={`button-open-policy-${link.target_entity_id}`}>
              <ExternalLink size={13} className="mr-1" />Open
            </Button>
            <Button hidden={isReadOnly} variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => unlinkMutation.mutate(link.id)} disabled={unlinkMutation.isPending} data-testid={`button-unlink-policy-${link.id}`} data-fn="delete">
              <X size={13} />
            </Button>
          </div>
        ))}
      </div>
      {pickerOpen && (
        <Dialog open onOpenChange={(o) => { if (!o) setPickerOpen(false); }}>
          <DialogContent className="max-w-lg">
            <DialogHeader><DialogTitle>Link a VeritaDC policy</DialogTitle></DialogHeader>
            <div className="space-y-1.5 max-h-[60vh] overflow-y-auto">
              {policiesQuery.isLoading && <p className="text-sm text-muted-foreground">Loading policies...</p>}
              {policiesQuery.isError && <p className="text-sm text-destructive">Could not load VeritaDC policies.</p>}
              {policiesQuery.data && policiesQuery.data.length === 0 && (
                <p className="text-sm text-muted-foreground">No policies found in VeritaDC for this lab.</p>
              )}
              {(policiesQuery.data || []).map(p => {
                const already = linkedPolicyIds.has(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    disabled={already || linkMutation.isPending}
                    onClick={() => linkMutation.mutate(p, { onSuccess: () => setPickerOpen(false) })}
                    className="w-full text-left p-2 rounded border hover:bg-muted/50 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
                    data-testid={`policy-option-${p.id}`}
                  >
                    <FileCheck2 size={14} className="text-primary shrink-0" />
                    <span className="flex-1 text-sm truncate">{p.title}</span>
                    {already && <Badge variant="outline" className="text-[10px]">Linked</Badge>}
                  </button>
                );
              })}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

// ─── Phase B: multi-select-style picker for the SCAN_ITEMS list ─────────────
function ChecklistItemPicker({ alreadyLinkedIds, onPick, onClose }: {
  alreadyLinkedIds: Set<number>;
  onPick: (itemId: number) => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState("");
  const [domain, setDomain] = useState<string>("all");
  const domains = useMemo(() => Array.from(new Set(SCAN_ITEMS.map(i => i.domain))), []);
  const filtered = useMemo(() => {
    const lower = search.toLowerCase();
    return SCAN_ITEMS.filter(it => {
      if (alreadyLinkedIds.has(it.id)) return false;
      if (domain !== "all" && it.domain !== domain) return false;
      if (lower) {
        return it.question.toLowerCase().includes(lower) ||
          String(it.id).includes(lower) ||
          it.tjc.toLowerCase().includes(lower) ||
          it.cap.toLowerCase().includes(lower) ||
          it.cfr.toLowerCase().includes(lower) ||
          displayRef("AABB", it.aabb, SCAN_ITEM_REFS).toLowerCase().includes(lower) ||
          displayRef("COLA", it.cola, SCAN_ITEM_REFS).toLowerCase().includes(lower);
      }
      return true;
    });
  }, [search, domain, alreadyLinkedIds]);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Link a Checklist Item</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex gap-2">
            <Input placeholder="Search by question text, citation, or item #" value={search} onChange={e => setSearch(e.target.value)} className="h-9" data-testid="input-picker-search" />
            <Select value={domain} onValueChange={setDomain}>
              <SelectTrigger className="h-9 w-56"><SelectValue placeholder="All domains" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All domains</SelectItem>
                {domains.map(d => <SelectItem key={d} value={d}>{d}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="text-xs text-muted-foreground">{filtered.length} matching items (already-linked items hidden)</div>
          <div className="max-h-[50vh] overflow-y-auto space-y-1">
            {filtered.map(it => (
              <button
                key={it.id}
                onClick={() => onPick(it.id)}
                className="w-full text-left p-2 rounded border hover:bg-muted/50 transition-colors"
                data-testid={`button-pick-${it.id}`}
              >
                <div className="text-xs font-medium">#{it.id} <span className="text-muted-foreground">[{it.domain}]</span></div>
                <div className="text-xs">{it.question}</div>
                <div className="text-[10px] text-muted-foreground mt-0.5">
                  TJC: {it.tjc} | CAP: {it.cap} | CFR: {it.cfr} | AABB: {displayRef("AABB", it.aabb, SCAN_ITEM_REFS)}{displayRef("COLA", it.cola, SCAN_ITEM_REFS) ? ` | COLA: ${displayRef("COLA", it.cola, SCAN_ITEM_REFS)}` : ""}
                </div>
              </button>
            ))}
            {filtered.length === 0 && (
              <p className="text-xs text-muted-foreground italic py-4 text-center">No matching items.</p>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

