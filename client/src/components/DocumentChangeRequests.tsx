// client/src/components/DocumentChangeRequests.tsx
//
// VeritaDC change requests (B31; server/policyChangeRequests.ts, shared/policyChangeRequests.ts). On a document's view, anyone who
// reads the approved version asks for a change: what should change and why, optionally the section. Editors who can edit the
// document accept or decline each request (a reason is required to decline), and start a new version that answers it: the version
// records the requests and its change summary starts from them. The server decides who sees what: a Staff login and anyone else
// without VeritaDC edit sees only their own requests.
//
// Used by the document view (VeritaPolicyMyPoliciesPage.tsx), a Staff login's document in My sign-offs (StaffPortalPage.tsx), the
// lab-wide list (VeritaPolicyChangeRequestsPage.tsx), and the existing Upload new version dialog (AnswersRequestsPicker).

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { authHeaders } from "@/lib/auth";
import { queryClient } from "@/lib/queryClient";
import { labLocaleDate } from "@/lib/labDate";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  CHANGE_REQUEST_REASON_MAX, CHANGE_REQUEST_SECTION_MAX, CHANGE_REQUEST_STATUS_LABELS, CHANGE_REQUEST_WHAT_MAX, CHANGE_REQUEST_WHY_MAX,
  changeSummaryFrom, type ChangeRequestStatus,
} from "@shared/policyChangeRequests";
import { Loader2, MessageSquarePlus } from "lucide-react";

export interface ChangeRequestRow {
  id: number;
  number: number;
  document: { id: number; title: string; doc_number: string | null; manual_id: number | null; manual_name: string | null; archived: boolean; status: string };
  section: string | null;
  what: string;
  why: string;
  status: ChangeRequestStatus;
  mine: boolean;
  requester_name: string | null;
  via_staff_login: boolean;
  asked_on_version: string | null;
  created_at: string;
  decided_at: string | null;
  decision_note: string | null;
  decided_by_name: string | null;
  answer: { version_id: number; version_label: string | null; state: "draft" | "in_review" | "approved" | "replaced"; answered_at: string | null } | null;
  done_at: string | null;
  can_act: boolean;
}

export interface ChangeRequestList {
  requests: ChangeRequestRow[];
  counts: Record<ChangeRequestStatus, number>;
  manuals: Array<{ id: number; name: string }>;
  documents: Array<{ id: number; name: string }>;
  document?: {
    id: number; title: string; doc_number: string | null; status: string; can_ask: boolean; ask_refusal: string | null;
    approved_version: string | null; can_work: boolean;
  } | null;
  viewer: { works: boolean; limited: boolean; own_only: boolean; support: boolean };
}

type Headers = () => Record<string, string>;

export const changeRequestsPath = (labId: number) => `/api/labs/${labId}/veritapolicy/change-requests`;

/** Drop every cached change request list of this lab, after anything changes one. */
export function refreshChangeRequests(labId: number) {
  queryClient.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).startsWith(changeRequestsPath(labId)) });
}

async function readError(res: Response, fallback: string): Promise<string> {
  const text = await res.text().catch(() => "");
  try { const j = JSON.parse(text); if (typeof j?.error === "string" && j.error) return j.error; } catch {}
  return fallback;
}

export function useChangeRequests(labId: number | null | undefined, params: Record<string, string | number | undefined>, headers: Headers = authHeaders, enabled = true) {
  const qs = Object.entries(params).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");
  const url = labId ? `${changeRequestsPath(labId)}${qs ? `?${qs}` : ""}` : "";
  return useQuery<ChangeRequestList>({
    queryKey: [url],
    enabled: !!labId && enabled,
    refetchOnMount: "always",
    retry: false,
    queryFn: async () => {
      const res = await fetch(url, { headers: headers() });
      if (!res.ok) throw new Error(await readError(res, "Could not load the change requests."));
      return res.json();
    },
  });
}

const CHIP: Record<ChangeRequestStatus, string> = {
  open: "bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-900/30 dark:text-amber-200 dark:border-amber-700",
  accepted: "bg-sky-100 text-sky-900 border-sky-300 dark:bg-sky-900/30 dark:text-sky-200 dark:border-sky-700",
  declined: "bg-zinc-100 text-zinc-700 border-zinc-300 dark:bg-zinc-800 dark:text-zinc-300 dark:border-zinc-600",
  done: "bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-900/30 dark:text-emerald-200 dark:border-emerald-700",
};

export function ChangeRequestStatusChip({ status }: { status: ChangeRequestStatus }) {
  return (
    <span className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] uppercase border ${CHIP[status]}`} data-testid="change-request-status">
      {CHANGE_REQUEST_STATUS_LABELS[status]}
    </span>
  );
}

const docName = (d: { doc_number: string | null; title: string }) => `${d.doc_number ? `${d.doc_number} ` : ""}${d.title}`;

function answerLine(r: ChangeRequestRow): string | null {
  if (!r.answer) return null;
  const v = `Version ${r.answer.version_label ?? ""}`.trim();
  switch (r.answer.state) {
    case "approved": return r.status === "done" ? `Closed by ${v}, approved${r.done_at ? ` ${labLocaleDate(r.done_at)}` : ""}.` : `Answered by ${v}.`;
    case "draft": return `Answered by ${v}, a draft not yet approved.`;
    case "in_review": return `Answered by ${v}, in review.`;
    case "replaced": return `${v} was meant to answer it but was replaced before approval. Start a new version that answers it.`;
  }
}

/** One request: what was asked, where it stands, and the editor's actions. */
export function ChangeRequestCard({ r, labId, showDocument, onStartVersion, headers = authHeaders }: {
  r: ChangeRequestRow;
  labId: number;
  showDocument?: boolean;
  onStartVersion?: (r: ChangeRequestRow) => void;
  headers?: Headers;
}) {
  const { toast } = useToast();
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const decide = async (verb: "accept" | "decline") => {
    setBusy(true);
    setError(null);
    try {
      const init = { method: "POST", headers: { ...headers(), "Content-Type": "application/json" }, body: JSON.stringify(verb === "decline" ? { reason } : {}) };
      // Each path written out, so scripts/audit-labscoped-write-routes.mjs can match it to its server route.
      const res = verb === "decline"
        ? await fetch(`/api/labs/${labId}/veritapolicy/documents/${r.document.id}/change-requests/${r.id}/decline`, { ...init, method: "POST" })
        : await fetch(`/api/labs/${labId}/veritapolicy/documents/${r.document.id}/change-requests/${r.id}/accept`, { ...init, method: "POST" });
      if (!res.ok) throw new Error(await readError(res, verb === "decline" ? "Could not decline it." : "Could not accept it."));
      toast({ title: verb === "decline" ? `Change request ${r.number} declined` : `Change request ${r.number} accepted`, description: "The person who asked is emailed." });
      setDeclining(false);
      setReason("");
      refreshChangeRequests(labId);
    } catch (e: any) {
      setError(e?.message || "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };

  const needsVersion = r.status === "open" || (r.status === "accepted" && (!r.answer || r.answer.state === "replaced"));
  const answer = answerLine(r);
  return (
    <li className="rounded border bg-card p-2 text-xs space-y-1" data-testid={`change-request-${r.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <ChangeRequestStatusChip status={r.status} />
        <span className="font-medium">Change request {r.number}</span>
        {r.section && <span className="text-muted-foreground [overflow-wrap:anywhere]">Section: {r.section}</span>}
      </div>
      {showDocument && (
        <div className="text-muted-foreground [overflow-wrap:anywhere]" data-testid="change-request-document">
          {docName(r.document)}{r.document.manual_name ? ` (${r.document.manual_name})` : ""}{r.document.archived ? ", archived" : ""}
        </div>
      )}
      <div className="[overflow-wrap:anywhere] whitespace-pre-wrap"><span className="font-medium">What should change: </span>{r.what}</div>
      <div className="[overflow-wrap:anywhere] whitespace-pre-wrap"><span className="font-medium">Why: </span>{r.why}</div>
      <div className="text-muted-foreground">
        Asked {r.mine ? "by you" : r.requester_name ? `by ${r.requester_name}` : ""} on {labLocaleDate(r.created_at)}
        {r.asked_on_version ? `, reading version ${r.asked_on_version}` : ""}.
      </div>
      {r.decided_at && r.status !== "open" && (
        <div className="text-muted-foreground [overflow-wrap:anywhere] whitespace-pre-wrap" data-testid="change-request-decision">
          {r.status === "declined" ? "Declined" : "Accepted"}{r.decided_by_name ? ` by ${r.decided_by_name}` : ""} on {labLocaleDate(r.decided_at)}
          {r.decision_note ? `${r.status === "declined" ? ". Reason: " : ". Note: "}${r.decision_note}` : "."}
        </div>
      )}
      {answer && <div className="text-muted-foreground" data-testid="change-request-answer">{answer}</div>}
      {r.can_act && (
        <div className="space-y-2 pt-1">
          <div className="flex flex-wrap gap-2">
            {r.status === "open" && (
              <Button size="sm" variant="outline" className="h-7" disabled={busy} onClick={() => decide("accept")} data-testid={`change-request-accept-${r.id}`}>
                Accept
              </Button>
            )}
            {needsVersion && onStartVersion && (
              <Button size="sm" className="h-7" disabled={busy} onClick={() => onStartVersion(r)} data-testid={`change-request-start-version-${r.id}`}>
                {r.status === "open" ? "Accept and start a new version" : "Start a new version"}
              </Button>
            )}
            {!declining && (
              <Button size="sm" variant="ghost" className="h-7" disabled={busy} onClick={() => setDeclining(true)} data-testid={`change-request-decline-${r.id}`}>
                Decline
              </Button>
            )}
          </div>
          {declining && (
            <div className="space-y-1">
              <Label className="text-xs" htmlFor={`decline-reason-${r.id}`}>Why is it declined? The person who asked is told.</Label>
              <Textarea id={`decline-reason-${r.id}`} rows={2} maxLength={CHANGE_REQUEST_REASON_MAX} value={reason} onChange={(e) => setReason(e.target.value)} data-testid={`change-request-decline-reason-${r.id}`} />
              <div className="flex gap-2">
                <Button size="sm" variant="destructive" className="h-7" disabled={busy || reason.trim().length < 3} onClick={() => decide("decline")} data-testid={`change-request-decline-confirm-${r.id}`}>
                  Decline the request
                </Button>
                <Button size="sm" variant="ghost" className="h-7" disabled={busy} onClick={() => { setDeclining(false); setReason(""); }}>Cancel</Button>
              </div>
            </div>
          )}
        </div>
      )}
      {error && <div className="text-red-700 dark:text-red-300" role="alert">{error}</div>}
    </li>
  );
}

/** The form: what should change, why, and optionally the section. */
export function AskForChangeForm({ labId, documentId, headers = authHeaders, onSent, onCancel }: {
  labId: number; documentId: number; headers?: Headers; onSent: () => void; onCancel: () => void;
}) {
  const { toast } = useToast();
  const [section, setSection] = useState("");
  const [what, setWhat] = useState("");
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/labs/${labId}/veritapolicy/documents/${documentId}/change-requests`, {
        method: "POST",
        headers: { ...headers(), "Content-Type": "application/json" },
        body: JSON.stringify({ section, what, why }),
      });
      if (!res.ok) throw new Error(await readError(res, "Could not send the request."));
      const body = await res.json();
      toast({ title: `Change request ${body.number} sent`, description: "The document's owner and its editors are emailed. You can follow it under Change requests." });
      refreshChangeRequests(labId);
      onSent();
    } catch (e: any) {
      setError(e?.message || "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded border bg-muted/20 p-2 space-y-2" data-testid="change-request-form">
      <p className="text-xs text-muted-foreground">
        Say what should change in this document and why. No patient information.
      </p>
      <div className="space-y-1">
        <Label className="text-xs" htmlFor={`cr-section-${documentId}`}>Section (optional)</Label>
        <Input id={`cr-section-${documentId}`} value={section} maxLength={CHANGE_REQUEST_SECTION_MAX} onChange={(e) => setSection(e.target.value)} placeholder="For example, 4.2 Specimen rejection" data-testid="change-request-section" />
      </div>
      <div className="space-y-1">
        <Label className="text-xs" htmlFor={`cr-what-${documentId}`}>What should change</Label>
        <Textarea id={`cr-what-${documentId}`} rows={3} value={what} maxLength={CHANGE_REQUEST_WHAT_MAX} onChange={(e) => setWhat(e.target.value)} data-testid="change-request-what" />
      </div>
      <div className="space-y-1">
        <Label className="text-xs" htmlFor={`cr-why-${documentId}`}>Why</Label>
        <Textarea id={`cr-why-${documentId}`} rows={3} value={why} maxLength={CHANGE_REQUEST_WHY_MAX} onChange={(e) => setWhy(e.target.value)} data-testid="change-request-why" />
      </div>
      {error && <div className="text-xs text-red-700 dark:text-red-300" role="alert" data-testid="change-request-error">{error}</div>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy || !what.trim() || !why.trim()} onClick={send} data-testid="change-request-send">
          {busy && <Loader2 className="animate-spin mr-1" size={14} />} Send the request
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

/**
 * The requests a new version can answer (open or accepted, on this document), with a box each. Ticking them fills the change
 * summary while it is empty or still the one they filled.
 */
export function AnswersRequestsPicker({ labId, documentId, selected, onSelected, summary, onSummary, headers = authHeaders }: {
  labId: number; documentId: number; selected: number[]; onSelected: (ids: number[]) => void; summary: string; onSummary: (s: string) => void; headers?: Headers;
}) {
  const { data } = useChangeRequests(labId, { document_id: documentId }, headers);
  const choices = useMemo(
    () => (data?.requests ?? []).filter((r) => r.can_act && (r.status === "open" || r.status === "accepted")).sort((a, b) => a.number - b.number),
    [data],
  );
  const lastAuto = useRef<string>("");
  useEffect(() => {
    const picked = choices.filter((r) => selected.includes(r.id));
    const auto = changeSummaryFrom(picked);
    if (!summary.trim() || summary === lastAuto.current) onSummary(auto);
    lastAuto.current = auto;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected.join(","), choices.length]);
  if (!choices.length) return null;
  const toggle = (id: number) => onSelected(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  return (
    <div className="space-y-1" data-testid="answers-requests-picker">
      <Label className="text-xs">Change requests this version answers</Label>
      <ul className="space-y-1 max-h-40 overflow-y-auto">
        {choices.map((r) => (
          <li key={r.id}>
            <label className="flex items-start gap-2 text-xs cursor-pointer">
              <input type="checkbox" className="mt-0.5" checked={selected.includes(r.id)} onChange={() => toggle(r.id)} data-testid={`answers-request-${r.id}`} />
              <span className="[overflow-wrap:anywhere]">
                <span className="font-medium">Change request {r.number}</span> ({r.status === "open" ? "open; this version accepts it" : "accepted"}){r.section ? `, ${r.section}` : ""}: {r.what}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <p className="text-[11px] text-muted-foreground">When this version is approved, the requests it answers are done and each person who asked is emailed.</p>
    </div>
  );
}

/** Upload a new version that answers chosen requests: the file, major or not, the change summary started from the requests. */
export function ChangeRequestVersionDialog({ labId, document, preselect, onClose, headers = authHeaders }: {
  labId: number;
  document: { id: number; title: string; doc_number?: string | null; status?: string } | null;
  preselect: number[];
  onClose: () => void;
  headers?: Headers;
}) {
  const { toast } = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [major, setMajor] = useState(false);
  const [summary, setSummary] = useState("");
  const [selected, setSelected] = useState<number[]>(preselect);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setSelected(preselect); setFile(null); setMajor(false); setSummary(""); setError(null); }, [document?.id, preselect.join(",")]);
  const upload = async () => {
    if (!document || !file) return;
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      if (summary.trim()) fd.append("change_summary", summary.trim());
      fd.append("is_major_revision", major ? "1" : "0");
      fd.append("answers_requests", selected.join(","));
      const { "Content-Type": _json, ...multipartHeaders } = headers(); // the browser sets the multipart type itself
      const res = await fetch(`/api/labs/${labId}/veritapolicy/documents/${document.id}/versions`, { method: "POST", headers: multipartHeaders, body: fd });
      if (!res.ok) throw new Error(await readError(res, "The upload failed."));
      const body = await res.json();
      const answered = selected.length ? `It answers ${selected.length === 1 ? "1 change request" : `${selected.length} change requests`}. ` : "";
      toast(body?.current_without_approval
        ? { title: `Version ${body.version_label ?? body.version_number} is current`, description: `${answered}Its type needs no approval in this lab.` }
        : { title: `Version ${body.version_label ?? body.version_number} uploaded as a draft`, description: `${answered}Submit it for approval when it is ready.` });
      if (body?.phiWarning) toast({ title: "Possible patient information in this file", description: body.phiWarning, variant: "destructive", duration: 20000 });
      refreshChangeRequests(labId);
      queryClient.invalidateQueries({ queryKey: [`/api/labs/${labId}/veritapolicy/documents`] });
      onClose();
    } catch (e: any) {
      setError(e?.message || "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!document} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto" data-testid="change-request-version-dialog">
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">New version: {document ? docName({ doc_number: document.doc_number ?? null, title: document.title }) : ""}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Upload the revised file. It starts as a draft and the approval route runs again; the approved version stays in use until then.
          </p>
          {document?.status === "in_review" && (
            <p className="text-xs rounded border border-amber-300 bg-amber-50 text-amber-900 p-2 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200">
              This document is in review. A new version takes it out of review, and the approval route starts again with the new file.
            </p>
          )}
          <div className="space-y-1">
            <Label className="text-xs" htmlFor="cr-version-file">File (Word, PDF, HTML, Excel, PNG/JPG image or text; up to 25 MB)</Label>
            <Input id="cr-version-file" type="file" accept=".docx,.pdf,.html,.htm,.xlsx,.xls,.png,.jpg,.jpeg,.txt" onChange={(e) => setFile(e.target.files?.[0] || null)} data-testid="change-request-version-file" />
          </div>
          {document && (
            <AnswersRequestsPicker labId={labId} documentId={document.id} selected={selected} onSelected={setSelected} summary={summary} onSummary={setSummary} headers={headers} />
          )}
          <div className="space-y-1">
            <Label className="text-xs" htmlFor="cr-version-summary">Change summary</Label>
            <Textarea id="cr-version-summary" rows={3} value={summary} onChange={(e) => setSummary(e.target.value)} data-testid="change-request-version-summary" />
          </div>
          <label className="flex items-start gap-2 text-sm cursor-pointer">
            <input type="checkbox" className="mt-0.5" checked={major} onChange={(e) => setMajor(e.target.checked)} />
            <span><span className="font-medium">Major revision.</span> Requires the lab's designated Medical Director to approve. No owner or admin designee.</span>
          </label>
          {error && <div className="text-xs text-red-700 dark:text-red-300" role="alert" data-testid="change-request-version-error">{error}</div>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={upload} disabled={!file || busy} data-testid="change-request-version-upload">
            {busy && <Loader2 className="animate-spin mr-1" size={14} />} Upload the new version
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The change requests section of one document's view. */
export function DocumentChangeRequests({ labId, documentId, headers = authHeaders }: { labId: number; documentId: number; headers?: Headers }) {
  const { data, isLoading, isError, error } = useChangeRequests(labId, { document_id: documentId }, headers);
  const [asking, setAsking] = useState(false);
  const [versionFor, setVersionFor] = useState<number[] | null>(null);
  useEffect(() => { setAsking(false); setVersionFor(null); }, [documentId]);
  const doc = data?.document ?? null;
  if (isLoading) return null;
  if (isError) return <div className="text-xs text-red-700 dark:text-red-300">{(error as Error)?.message}</div>;
  if (!doc) return null;
  const requests = data?.requests ?? [];
  const openCount = requests.filter((r) => r.status === "open").length;
  return (
    <div className="rounded border bg-muted/20 p-2 text-xs space-y-2" data-testid="dc-change-requests">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-medium flex items-center gap-1">
          <MessageSquarePlus size={14} /> Change requests
          {data?.viewer.own_only ? (requests.length ? ` (yours: ${requests.length})` : "") : requests.length ? ` (${openCount} open of ${requests.length})` : ""}
        </div>
        {doc.can_ask && !asking && (
          <Button size="sm" variant="outline" className="h-7" onClick={() => setAsking(true)} data-testid="change-request-ask">
            Ask for a change
          </Button>
        )}
      </div>
      {!doc.can_ask && doc.ask_refusal && !data?.viewer.support && requests.length === 0 && (
        <div className="text-muted-foreground">{doc.ask_refusal}</div>
      )}
      {asking && <AskForChangeForm labId={labId} documentId={documentId} headers={headers} onSent={() => setAsking(false)} onCancel={() => setAsking(false)} />}
      {requests.length === 0 ? (
        !asking && <div className="text-muted-foreground">{data?.viewer.own_only ? "You haven't asked for a change to this document." : "No change requests on this document."}</div>
      ) : (
        <ul className="space-y-2">
          {requests.map((r) => (
            <ChangeRequestCard key={r.id} r={r} labId={labId} headers={headers} onStartVersion={doc.can_work ? (x) => setVersionFor([x.id]) : undefined} />
          ))}
        </ul>
      )}
      {doc.can_work && (
        <ChangeRequestVersionDialog
          labId={labId}
          document={versionFor ? { id: doc.id, title: doc.title, doc_number: doc.doc_number, status: doc.status } : null}
          preselect={versionFor ?? []}
          onClose={() => setVersionFor(null)}
          headers={headers}
        />
      )}
    </div>
  );
}
