// SurveyorViewPage.tsx
//
// Phase 8 of the MediaLab functional mirror. Public read-only view that a
// surveyor opens via a signed link without authentication. Lists every
// approved policy for the lab, lets the surveyor view each one inline
// with the signature timeline visible. Token validation + expiry +
// revocation enforced server-side; the page just renders the response.

import { useState } from "react";
import { useRoute } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Loader2, FileText, ShieldCheck, XCircle, Eye } from "lucide-react";
import { labLocaleDate } from "@/lib/labDate";
import { REVISION_IN_PROGRESS_NOTE, reviewOverdueNote } from "@shared/policyApprovedVersion";
import { CarriedOverPanel, type CarriedRecord } from "@/components/CarriedOverPanel";
import { AddendaView } from "@/components/AddendaView";
import { vLabel } from "@shared/policyVersion";
import { hidesPriorSystemName, monthOnlyDate, shownPriorSystem } from "@shared/policyCarriedOver";
import { PdfViewerFrame } from "@/components/PdfViewerFrame";
import { objectUrlFor } from "@/lib/pdfBlobs";

interface SurveyorDoc {
  id: number;
  title: string;
  description: string | null;
  effective_date: string | null;
  next_review_date: string | null;
  /** The prior system, when its dates were month and year only (PolicyStat): they print as month only. */
  month_only_from?: string | null;
  /** Set by the server on a PolicyStat record when the lab's organization hides the prior system's name (server/priorSystemName.ts). */
  prior_system_hidden?: boolean;
  review_interval_months: number;
  current_version_number: number | null;
  current_version_label?: string | null;
  doc_number?: string | null;
  current_file_format: string | null;
  manual_name: string | null;
  // Sub-manuals: the server sends documents in tree order with each manual's full path and depth.
  manual_path?: string | null;
  manual_depth?: number;
  // True while a newer revision is a draft or in review; the link shows the approved version (BUG-152).
  revision_in_progress?: boolean;
  // True when the review date has passed; the link shows the document marked Review overdue (BUG-164).
  review_overdue?: boolean;
  // The laboratory's own approved addenda to a system document, read with it (server/policySharedDocuments.ts).
  addenda?: Array<{ document_id: number; title: string; version_label: string | null }>;
}

interface SurveyorListResponse {
  lab: { lab_name: string | null; clia_number: string | null } | null;
  documents: SurveyorDoc[];
}

interface Signoff {
  id: number;
  action: string;
  comment: string | null;
  typed_signature: string;
  signed_document_hash: string;
  signed_at: string;
  user_name: string | null;
  step_name: string | null;
  step_order: number | null;
}

function fmtDate(s: string | null): string {
  if (!s) return "-";
  try {
    return labLocaleDate(s);
  } catch {
    return s;
  }
}

/** A document's date as the surveyor reads it: month only for a prior system that gave month and year (PolicyStat). */
function surveyDay(d: { month_only_from?: string | null; prior_system_hidden?: boolean }, s: string | null): string {
  return d.month_only_from && s ? monthOnlyDate(s, d.month_only_from, d.prior_system_hidden) ?? fmtDate(s) : fmtDate(s);
}

export default function SurveyorViewPage() {
  const [, params] = useRoute("/surveyor/:token");
  const token = params?.token || "";

  const { data, isLoading, error } = useQuery<SurveyorListResponse>({
    queryKey: [`/api/surveyor/${token}/policies`],
    queryFn: async () => {
      const res = await fetch(`/api/surveyor/${token}/policies`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error || "Link not valid");
      }
      return res.json();
    },
    enabled: !!token,
    retry: false,
  });

  const [viewDoc, setViewDoc] = useState<SurveyorDoc | null>(null);
  const [viewHtml, setViewHtml] = useState<string>("");
  const [viewPdfUrl, setViewPdfUrl] = useState<string>("");
  const [viewIsImage, setViewIsImage] = useState(false);
  const [viewTampered, setViewTampered] = useState(false);
  const [viewSignoffs, setViewSignoffs] = useState<Signoff[]>([]);
  const [viewStaffSignatures, setViewStaffSignatures] = useState<any[]>([]);
  const [viewPriorSignatures, setViewPriorSignatures] = useState<any[]>([]);
  const [viewCarried, setViewCarried] = useState<CarriedRecord | null>(null);
  const [viewLoading, setViewLoading] = useState(false);

  const openView = async (doc: SurveyorDoc) => {
    setViewDoc(doc);
    setViewHtml("");
    setViewPdfUrl("");
    setViewIsImage(false);
    setViewTampered(false);
    setViewSignoffs([]);
    setViewStaffSignatures([]);
    setViewPriorSignatures([]);
    setViewCarried(null);
    setViewLoading(true);
    try {
      fetch(`/api/surveyor/${token}/policies/${doc.id}/signoffs`)
        .then((r) => r.json())
        .then((b) => { setViewSignoffs(b?.signoffs || []); setViewStaffSignatures(b?.staffSignatures || []); setViewPriorSignatures(b?.priorSignatures || []); setViewCarried(b?.carried || null); })
        .catch(() => {});
      // PDF and images come back as the file itself, everything else as JSON with HTML (2026-10-16).
      const res = await fetch(`/api/surveyor/${token}/policies/${doc.id}/render`);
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
    } catch (err: any) {
      // best-effort
    } finally {
      setViewLoading(false);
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
    setViewCarried(null);
  };

  if (!token) {
    return (
      <div className="max-w-3xl mx-auto p-6">
        <Card>
          <CardContent className="p-6">No surveyor token in URL.</CardContent>
        </Card>
      </div>
    );
  }
  if (isLoading) {
    return (
      <div className="max-w-3xl mx-auto p-6">
        <Card>
          <CardContent className="p-6 flex items-center gap-2 text-muted-foreground">
            <Loader2 className="animate-spin" size={14} /> Loading...
          </CardContent>
        </Card>
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="max-w-3xl mx-auto p-6">
        <Card className="border-red-300 bg-red-50/40">
          <CardContent className="p-6">
            <div className="font-medium text-red-900 mb-2">Link unavailable</div>
            <div className="text-sm text-muted-foreground">
              The surveyor link may have expired, been revoked, or never existed. Please ask the
              lab to generate a fresh link.
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  const { lab, documents } = data;
  const byManual = new Map<string, SurveyorDoc[]>();
  documents.forEach((d) => {
    const key = d.manual_path || d.manual_name || "Unassigned";
    if (!byManual.has(key)) byManual.set(key, []);
    byManual.get(key)!.push(d);
  });

  return (
    <div className="max-w-5xl mx-auto p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Surveyor view</h1>
        <p className="text-sm text-muted-foreground">
          {lab?.lab_name && (
            <>
              <span className="font-medium">{lab.lab_name}</span>
              {lab.clia_number && <> · CLIA {lab.clia_number}</>}
              <span className="mx-2">·</span>
            </>
          )}
          {documents.length} approved {documents.length === 1 ? "policy" : "policies"}.
          Read-only access scoped to this link. Powered by VeritaAssure&reg; / VeritaDC&trade;.
        </p>
      </div>

      {documents.length === 0 ? (
        <Card>
          <CardContent className="p-6 text-sm text-muted-foreground">
            No approved policies are visible through this link yet.
          </CardContent>
        </Card>
      ) : (
        Array.from(byManual.entries()).map(([manualName, docs]) => (
          <Card key={manualName} style={{ marginLeft: Math.min(docs[0]?.manual_depth || 0, 6) * 16 }}>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                {manualName}
                <span className="ml-2 text-xs font-normal text-muted-foreground">
                  ({docs.length} {docs.length === 1 ? "policy" : "policies"})
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="divide-y">
                {docs.map((d) => (
                  <li key={d.id} className="py-2 flex items-center justify-between gap-3">
                    <div>
                      <div className="font-medium">{d.title}</div>
                      {d.description && (
                        <div className="text-xs text-muted-foreground">{d.description}</div>
                      )}
                      <div className="text-[10px] text-muted-foreground">
                        {d.doc_number ? `${d.doc_number} · ` : ""}{d.current_version_label ? vLabel(d.current_version_label) : `v${d.current_version_number}`} {d.current_file_format?.toUpperCase()} ·
                        effective {surveyDay(d, d.effective_date)} · next review {surveyDay(d, d.next_review_date)}
                      </div>
                      {!!d.addenda?.length && <div className="text-[11px] text-muted-foreground" data-testid="surveyor-addenda-row">With site {d.addenda.length === 1 ? "addendum" : "addenda"}: {d.addenda.map((a) => a.title).join(", ")}</div>}
                      {/* BUG-152: while the laboratory revises the document, the link shows the approved version. */}
                      {d.revision_in_progress && (
                        <div className="mt-1 inline-block rounded border border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200 px-2 py-0.5 text-[11px]" data-testid={`surveyor-revision-note-${d.id}`}>
                          {REVISION_IN_PROGRESS_NOTE}
                        </div>
                      )}
                      {/* BUG-164: a document whose review date has passed is shown, marked so. */}
                      {d.review_overdue && (
                        <div className="mt-1 inline-block rounded border border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200 px-2 py-0.5 text-[11px]" data-testid={`surveyor-overdue-note-${d.id}`}>
                          {reviewOverdueNote(d.next_review_date ? surveyDay(d, d.next_review_date) : null)}
                        </div>
                      )}
                    </div>
                    <Button size="sm" variant="outline" onClick={() => openView(d)}>
                      <Eye size={12} className="mr-1" /> View
                    </Button>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        ))
      )}

      {viewDoc && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-background rounded shadow-xl max-w-4xl w-full max-h-[90vh] overflow-y-auto p-4">
            <div className="flex items-start justify-between gap-3 mb-3">
              <div>
                <h2 className="text-lg font-bold">{viewDoc.title}</h2>
                {viewDoc.description && (
                  <p className="text-xs text-muted-foreground">{viewDoc.description}</p>
                )}
              </div>
              <Button variant="outline" size="sm" onClick={closeView}>
                Close
              </Button>
            </div>
            {viewDoc.revision_in_progress && (
              <div className="rounded border border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200 px-2 py-1 text-xs mb-2" data-testid="surveyor-view-revision-note">
                {REVISION_IN_PROGRESS_NOTE} Version {viewDoc.current_version_label ?? viewDoc.current_version_number}.
              </div>
            )}
            {viewDoc.review_overdue && (
              <div className="rounded border border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200 px-2 py-1 text-xs mb-2" data-testid="surveyor-view-overdue-note">
                {reviewOverdueNote(viewDoc.next_review_date ? surveyDay(viewDoc, viewDoc.next_review_date) : null)}
              </div>
            )}
            {viewTampered && (
              <div className="rounded border border-red-300 bg-red-50 text-red-900 p-2 text-xs mb-2">
                <div className="font-medium flex items-center gap-1">
                  <XCircle size={14} /> Tamper warning
                </div>
                <div>
                  The file on disk does not match the hash captured at upload. This is an
                  integrity anomaly the lab should investigate.
                </div>
              </div>
            )}
            {viewCarried && (
              <div className="mb-2">
                <CarriedOverPanel
                  carried={viewCarried}
                  title={viewDoc.title}
                  facePageUrl={`/api/surveyor/${token}/policies/${viewDoc.id}/carried/face-page`}
                  fmtDate={(s) => fmtDate(s ?? null)}
                />
              </div>
            )}
            {viewSignoffs.length > 0 && (
              <div className="rounded border bg-muted/30 p-2 text-xs space-y-1 mb-2">
                <div className="font-medium flex items-center gap-1">
                  <ShieldCheck size={14} /> Signature history ({viewSignoffs.length})
                </div>
                <ol className="space-y-1">
                  {viewSignoffs.map((s) => (
                    <li key={s.id} className="flex items-start gap-2 leading-snug">
                      <span
                        className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] uppercase border ${
                          s.action === "approved"
                            ? "bg-emerald-100 text-emerald-900 border-emerald-300"
                            : s.action === "recertified"
                            ? "bg-sky-100 text-sky-900 border-sky-300"
                            : "bg-red-100 text-red-900 border-red-300"
                        }`}
                      >
                        {s.action}
                      </span>
                      <span className="flex-1">
                        <span className="font-medium">
                          {s.typed_signature || s.user_name}
                        </span>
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
            {viewStaffSignatures.length > 0 && (
              <div className="rounded border bg-muted/30 p-2 text-xs space-y-1 mb-2">
                <div className="font-medium flex items-center gap-1">
                  <ShieldCheck size={14} /> Staff signatures ({viewStaffSignatures.length})
                </div>
                <ol className="space-y-1">
                  {viewStaffSignatures.map((s: any) => (
                    <li key={s.id} className="flex items-start gap-2 leading-snug">
                      <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] uppercase border bg-teal-100 text-teal-900 border-teal-300">
                        signed
                      </span>
                      <span className="flex-1">
                        <span className="font-medium">{s.signer_name}</span>
                        {s.signer_title && (
                          <span className="text-muted-foreground"> ({s.signer_title})</span>
                        )}
                        {s.version_number != null && (
                          <span className="text-muted-foreground"> on {s.version_label ? vLabel(s.version_label) : `v${s.version_number}`}</span>
                        )}
                        <span className="text-muted-foreground"> at {fmtDate(s.signed_at)}</span>
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
            {viewPriorSignatures.length > 0 && (
              <div className="rounded border bg-muted/30 p-2 text-xs space-y-1 mb-2" data-testid="surveyor-prior-signatures">
                <div className="font-medium flex items-center gap-1">
                  <ShieldCheck size={14} /> Read-and-sign in {hidesPriorSystemName(viewPriorSignatures[0].system, viewPriorSignatures[0].prior_system_hidden) ? "the lab's prior system" : `${viewPriorSignatures[0].system}, the lab's prior system`} ({viewPriorSignatures.length})
                </div>
                <p className="text-muted-foreground">
                  Carried over from {shownPriorSystem(viewPriorSignatures[0].system, viewPriorSignatures[0].prior_system_hidden)}'s report when the lab moved. These people signed there, not in VeritaAssure&reg;. The date and version are the ones that report gives.
                </p>
                <ol className="space-y-1 max-h-48 overflow-y-auto">
                  {viewPriorSignatures.map((s: any) => (
                    <li key={s.id} className="flex items-start gap-2 leading-snug" data-testid="surveyor-prior-row">
                      <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] uppercase border bg-muted text-muted-foreground border-border">
                        carried over
                      </span>
                      <span className="flex-1">
                        <span className="font-medium">{s.name}</span>
                        {s.credentials && <span className="text-muted-foreground"> ({s.credentials})</span>}
                        <span className="text-muted-foreground"> signed v{s.version} on {s.signed_on}</span>
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
            {viewLoading ? (
              <div className="p-6 flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="animate-spin" size={14} /> Loading...
              </div>
            ) : viewPdfUrl && viewIsImage ? (
              <img src={viewPdfUrl} alt={viewDoc?.title || "Policy"} className="max-w-full max-h-[70vh] mx-auto border rounded" />
            ) : viewPdfUrl ? (
              <PdfViewerFrame url={viewPdfUrl} title={viewDoc.title} frameClassName="w-full h-[70vh] border" marked={viewTampered} />
            ) : (
              <div
                className="prose prose-sm max-w-none border rounded p-4 bg-white"
                dangerouslySetInnerHTML={{ __html: viewHtml }}
              />
            )}
            {!!viewDoc.addenda?.length && (
              <div className="mt-3">
                <AddendaView addenda={viewDoc.addenda.map((a) => ({ key: a.document_id, title: a.title, version: a.version_label, url: `/api/surveyor/${token}/policies/${a.document_id}/render` }))} />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
