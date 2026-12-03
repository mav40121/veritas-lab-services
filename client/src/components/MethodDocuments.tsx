// client/src/components/MethodDocuments.tsx
//
// B22 (owner decision 2026-12-02, option 1): the VeritaDC documents behind a method's competency (server/competencyMethodDocuments.ts).
//   MethodDocumentsCard  on the method page (By instrument): the linked documents, and for a VeritaComp editor, Link a document (the
//                        lab's approved documents) and Unlink. The method's people owe them through VeritaDC read-and-sign.
//   LinkedDocumentList   on a person's record for one method: each linked document signed at its current version, signed an older
//                        version, or not signed.
//   GET    /api/labs/:labId/competency/methods/:instrumentId/documents
//   GET    /api/labs/:labId/competency/methods/:instrumentId/document-choices
//   POST   /api/labs/:labId/competency/methods/:instrumentId/documents { documentId }
//   DELETE /api/labs/:labId/competency/methods/:instrumentId/documents/:documentId
import { useMemo, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useToast } from "@/hooks/use-toast";
import { labDayOf } from "@/lib/labDate";
import { refreshCompetencyReads } from "@/hooks/useCompetencySigner";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { FileText, Link2, Loader2, X } from "lucide-react";
import { documentName, linkedDocumentStateText, type LinkedDocument } from "@shared/competencyMethodDocuments";

/** MM/DD/YYYY on the lab's calendar, as the sign-off panel prints dates. */
export const labDay = (stamp: string) => {
  const [y, m, d] = labDayOf(stamp).split("-");
  return y && m && d ? `${m}/${d}/${y}` : stamp;
};

const STATE_TONE: Record<LinkedDocument["state"], string> = {
  signed: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400",
  older_version: "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300",
  not_signed: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400",
  unavailable: "bg-muted text-muted-foreground",
};

/** A person's standing on each document linked to one method. Nothing shows when the method has none. */
export function LinkedDocumentList({ docs, ownOnly, manageHref }: { docs: LinkedDocument[] | undefined; ownOnly?: boolean; manageHref?: string | null }) {
  if (!docs?.length) {
    return manageHref ? (
      <p className="text-[11px] text-muted-foreground" data-testid="linked-docs-none">
        No VeritaDC&trade; procedures are linked to this method. <Link href={manageHref} className="text-primary underline">Link them on the method page</Link>.
      </p>
    ) : null;
  }
  const owing = docs.filter((d) => d.state === "older_version" || d.state === "not_signed").length;
  return (
    <div className="rounded-md border p-2.5 space-y-1.5" data-testid="linked-docs">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="text-xs font-semibold flex items-center gap-1.5"><FileText size={13} className="text-primary" /> Procedures for this method</div>
        {manageHref && <Link href={manageHref} className="text-[11px] text-primary underline" data-testid="linked-docs-manage">Change which are linked</Link>}
      </div>
      <ul className="space-y-1">
        {docs.map((d) => (
          <li key={d.documentId} className="flex items-start justify-between gap-2 flex-wrap text-xs" data-testid="linked-doc">
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {documentName(d)}
              {d.currentVersionLabel && <span className="text-muted-foreground"> (version {d.currentVersionLabel})</span>}
            </span>
            <Badge className={`text-[10px] whitespace-normal text-left ${STATE_TONE[d.state]}`} data-testid={`linked-doc-state-${d.state}`}>
              {linkedDocumentStateText(d, labDay)}
            </Badge>
          </li>
        ))}
      </ul>
      {owing > 0 && (
        <p className="text-[11px] text-muted-foreground" data-testid="linked-docs-owing">
          {ownOnly ? "Read and sign them under My sign-offs." : "They are in this person's My sign-offs to read and sign."} Signing off this method doesn't wait for them; the evaluator acknowledges it.
        </p>
      )}
    </div>
  );
}

interface MethodDocsPayload {
  method: { id: number; name: string; groupMembers: Array<{ id: number; name: string }> | null };
  documents: Array<{ documentId: number; title: string; docNumber: string | null; manualName: string | null; versionLabel: string | null; available: boolean; revisionInProgress: boolean; linkedAt: string }>;
  people: number;
  canEdit: boolean;
}
interface Choice { documentId: number; title: string; docNumber: string | null; manualName: string | null; versionLabel: string | null; linked: boolean }

async function send(method: string, url: string, body?: unknown) {
  const r = await fetch(`${API_BASE}${url}`, { method, headers: { "Content-Type": "application/json", ...authHeaders() }, body: body === undefined ? undefined : JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

/** The documents behind one method's competency, on the method page. Editors link and unlink here. */
export function MethodDocumentsCard({ labId, instrumentId, readOnly }: { labId: number | string; instrumentId: number; readOnly: boolean }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const url = `/api/labs/${labId}/competency/methods/${instrumentId}/documents`;
  const { data, isLoading } = useQuery<MethodDocsPayload>({
    queryKey: [url],
    queryFn: async () => {
      const r = await fetch(`${API_BASE}${url}`, { headers: authHeaders() });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    },
  });
  const canEdit = !!data?.canEdit && !readOnly;
  const [picking, setPicking] = useState(false);
  const [q, setQ] = useState("");
  const choicesUrl = `/api/labs/${labId}/competency/methods/${instrumentId}/document-choices`;
  const { data: choices, isLoading: choicesLoading } = useQuery<{ documents: Choice[] }>({
    queryKey: [choicesUrl],
    queryFn: async () => {
      const r = await fetch(`${API_BASE}${choicesUrl}`, { headers: authHeaders() });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    },
    enabled: picking && canEdit,
    refetchOnMount: "always",
  });
  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (choices?.documents || []).filter((c) => !term || `${c.docNumber || ""} ${c.title} ${c.manualName || ""}`.toLowerCase().includes(term)).slice(0, 200);
  }, [choices, q]);
  const changed = (d: MethodDocsPayload) => {
    qc.setQueryData([url], d);
    qc.invalidateQueries({ queryKey: [choicesUrl] });
    refreshCompetencyReads(qc);
  };
  const link = useMutation({
    mutationFn: (documentId: number) => send("POST", url, { documentId }),
    onSuccess: (d: MethodDocsPayload, documentId) => {
      changed(d);
      const doc = d.documents.find((x) => x.documentId === documentId);
      toast({ title: "Linked", description: `${doc ? documentName(doc) : "The document"} is linked to ${d.method.name}. ${d.people === 1 ? "The person" : `The ${d.people} people`} with this method's competency now have it to read and sign.` });
    },
    onError: (e: any) => toast({ title: "Not linked", description: String(e?.message || e), variant: "destructive" }),
  });
  const unlink = useMutation({
    mutationFn: (documentId: number) => send("DELETE", `${url}/${documentId}`),
    onSuccess: (d: MethodDocsPayload) => { changed(d); toast({ title: "Unlinked", description: "Signatures already made stay on file." }); },
    onError: (e: any) => toast({ title: "Not unlinked", description: String(e?.message || e), variant: "destructive" }),
  });

  return (
    <Card data-testid="method-documents">
      <CardContent className="p-4 space-y-2">
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <div className="min-w-0">
            <div className="font-semibold text-sm flex items-center gap-1.5"><FileText size={15} className="text-primary" /> Procedures behind this competency</div>
            <p className="text-xs text-muted-foreground mt-0.5">
              {data ? `${data.people === 1 ? "The 1 person" : `The ${data.people} people`} with this method's competency get these to read and sign in VeritaDC™ (My sign-offs). Each person's record shows whether they signed the current version.` : ""}
            </p>
          </div>
          {canEdit && (
            <Button size="sm" variant="outline" onClick={() => { setQ(""); setPicking(true); }} data-testid="method-documents-link">
              <Link2 size={13} className="mr-1" /> Link a document
            </Button>
          )}
        </div>
        {isLoading && <div className="text-xs text-muted-foreground flex items-center gap-1"><Loader2 className="animate-spin" size={12} /> Loading...</div>}
        {data && data.documents.length === 0 && (
          <p className="text-xs text-muted-foreground" data-testid="method-documents-none">No documents linked yet.</p>
        )}
        {data && data.documents.length > 0 && (
          <ul className="divide-y rounded-md border" data-testid="method-documents-list">
            {data.documents.map((d) => (
              <li key={d.documentId} className="flex items-center gap-2 px-3 py-2 text-sm" data-testid="method-document">
                <span className="flex-1 min-w-0 [overflow-wrap:anywhere]">
                  <span className="font-medium">{documentName(d)}</span>
                  <span className="block text-[11px] text-muted-foreground">
                    {[d.versionLabel ? `Version ${d.versionLabel}` : "No approved version now", d.manualName, d.revisionInProgress ? "a revision is in progress" : null, `linked ${labDay(d.linkedAt)}`].filter(Boolean).join(" · ")}
                  </span>
                </span>
                {canEdit && (
                  <ConfirmDialog title="Unlink this document?" confirmLabel="Unlink"
                    message={`Unlink ${documentName(d)} from ${data.method.name}? People stop owing it through this method. Every signature already made stays on file.`}
                    onConfirm={() => unlink.mutate(d.documentId)}>
                    <Button size="sm" variant="ghost" className="h-7 px-2 shrink-0" disabled={unlink.isPending} aria-label={`Unlink ${d.title}`} data-testid="method-document-unlink">
                      <X size={13} className="mr-1" /> Unlink
                    </Button>
                  </ConfirmDialog>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      <Dialog open={picking} onOpenChange={setPicking}>
        <DialogContent className="max-w-lg w-[calc(100vw-2rem)]" data-testid="method-documents-picker">
          <DialogHeader><DialogTitle>Link a VeritaDC&trade; document to {data?.method.name}</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">The lab's approved documents that go to staff for read-and-sign. Linking assigns it to everyone with this method's competency; it sends no email.</p>
          <Input autoFocus placeholder="Search by title, number or manual" value={q} onChange={(e) => setQ(e.target.value)} data-testid="method-documents-search" />
          <div className="max-h-80 overflow-y-auto border rounded-md divide-y">
            {choicesLoading && <div className="p-3 text-xs text-muted-foreground flex items-center gap-1"><Loader2 className="animate-spin" size={12} /> Loading...</div>}
            {!choicesLoading && shown.length === 0 && <div className="p-3 text-xs text-muted-foreground">No approved document matches.</div>}
            {shown.map((c) => (
              <div key={c.documentId} className="flex items-center gap-2 px-3 py-2 text-sm" data-testid="method-documents-choice">
                <span className="flex-1 min-w-0 [overflow-wrap:anywhere]">
                  <span className="font-medium">{documentName(c)}</span>
                  <span className="block text-[11px] text-muted-foreground">{[c.versionLabel ? `Version ${c.versionLabel}` : null, c.manualName].filter(Boolean).join(" · ")}</span>
                </span>
                {c.linked
                  ? <Badge variant="outline" className="text-[10px] shrink-0">Linked</Badge>
                  : <Button size="sm" className="h-7 shrink-0" disabled={link.isPending} onClick={() => link.mutate(c.documentId)} data-testid="method-documents-choose">Link</Button>}
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
