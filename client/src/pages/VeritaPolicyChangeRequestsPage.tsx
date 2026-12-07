// VeritaPolicyChangeRequestsPage.tsx
//
// The lab-wide "Change requests" list in VeritaDC (B31; server/policyChangeRequests.ts). Editors see every request on the documents
// they can edit, filter by status, manual and document, accept or decline each one, and start a new version that answers it. A
// Staff login and anyone else without VeritaDC edit sees only their own requests and where each stands. Veritas support reads.

import { useState } from "react";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { VeritaPolicyTabs } from "@/components/VeritaPolicyTabs";
import { ChangeRequestCard, ChangeRequestVersionDialog, useChangeRequests, type ChangeRequestRow } from "@/components/DocumentChangeRequests";
import { CHANGE_REQUEST_STATUS_LABELS, CHANGE_REQUEST_STATUSES } from "@shared/policyChangeRequests";
import { Loader2, MessageSquarePlus } from "lucide-react";

const selectCls = "h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground min-w-0 w-full sm:w-auto";

export default function VeritaPolicyChangeRequestsPage() {
  const labId = useActiveLabId();
  const [status, setStatus] = useState<string>("open");
  const [manualId, setManualId] = useState<string>("");
  const [documentId, setDocumentId] = useState<string>("");
  const [versionFor, setVersionFor] = useState<ChangeRequestRow | null>(null);
  const { data, isLoading, isError, error } = useChangeRequests(labId, { status: status || undefined, manual_id: manualId || undefined, document_id: documentId || undefined });
  const ownOnly = !!data?.viewer.own_only;
  const counts = data?.counts;
  const total = counts ? CHANGE_REQUEST_STATUSES.reduce((n, s) => n + counts[s], 0) : 0;

  return (
    <div className="max-w-5xl mx-auto px-4 py-6">
      <div className="flex items-center gap-2 mb-1">
        <MessageSquarePlus className="text-primary" size={22} />
        <h1 className="text-2xl font-bold text-foreground">{ownOnly ? "My change requests" : "Change requests"}</h1>
      </div>
      <p className="text-sm text-muted-foreground mb-4">
        {ownOnly
          ? "The changes you asked for on VeritaDC™ documents and where each one stands. To ask for a change, open the document and choose Ask for a change."
          : "Anyone who reads a document can ask for a change to it. Accept or decline each request; a declined one needs a reason. A new version records the requests it answers, and when it is approved they are done. The person who asked is emailed at each step."}
      </p>

      <VeritaPolicyTabs active="change-requests" />

      <div className="mt-4 mb-3 flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2" data-testid="change-requests-filters">
        <select className={selectCls} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status" data-testid="change-requests-status-filter">
          <option value="">All statuses{counts ? ` (${total})` : ""}</option>
          {CHANGE_REQUEST_STATUSES.map((s) => (
            <option key={s} value={s}>{CHANGE_REQUEST_STATUS_LABELS[s]}{counts ? ` (${counts[s]})` : ""}</option>
          ))}
        </select>
        {!ownOnly && (
          <select className={selectCls} value={manualId} onChange={(e) => setManualId(e.target.value)} aria-label="Manual" data-testid="change-requests-manual-filter">
            <option value="">All manuals</option>
            {(data?.manuals ?? []).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        )}
        <select className={selectCls} value={documentId} onChange={(e) => setDocumentId(e.target.value)} aria-label="Document" data-testid="change-requests-document-filter">
          <option value="">All documents</option>
          {(data?.documents ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </div>

      {isLoading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground py-10">
          <Loader2 className="animate-spin" size={16} /> Loading change requests...
        </div>
      ) : isError ? (
        <div className="text-sm text-red-700 dark:text-red-300 py-6">{(error as Error)?.message}</div>
      ) : !data?.requests.length ? (
        <div className="text-sm text-muted-foreground py-10" data-testid="change-requests-empty">
          {status ? `No ${CHANGE_REQUEST_STATUS_LABELS[status as keyof typeof CHANGE_REQUEST_STATUS_LABELS]?.toLowerCase() ?? ""} change requests here.` : "No change requests here."}
        </div>
      ) : (
        <ul className="space-y-2" data-testid="change-requests-list">
          {data.requests.map((r) => (
            <ChangeRequestCard key={r.id} r={r} labId={labId!} showDocument onStartVersion={(x) => setVersionFor(x)} />
          ))}
        </ul>
      )}

      {labId && (
        <ChangeRequestVersionDialog
          labId={labId}
          document={versionFor ? { id: versionFor.document.id, title: versionFor.document.title, doc_number: versionFor.document.doc_number, status: versionFor.document.status } : null}
          preselect={versionFor ? [versionFor.id] : []}
          onClose={() => setVersionFor(null)}
        />
      )}
    </div>
  );
}
