// client/src/components/PolicyVersionCompare.tsx
//
// Comparing two versions of a VeritaDC document (B30, 2026-12-07; server/policyVersionText.ts decides who and makes the redline,
// shared/policyCompare.ts has the words). For VeritaDC editors and the approvers on the document's route; the server refuses anyone
// else, and a limited Staff login is never offered it.
//   - PolicyVersionCompareDialog: pick any two versions (by default the version being worked on against the approved one) and read the
//     redline paragraph by paragraph: removed words struck through in red, added words underlined in green, unchanged text plain, with
//     the counts. "Only paragraphs with changes" hides the rest. Download PDF gives the same comparison with who made it and when.
//   - CompareVersionsButton: beside a document's version history.
//   - WhatChangedLink: in the approve and reject dialog, for an approver who may compare and a document with an earlier version.
//   - ApprovalWhatChanged: in My sign-offs (StaffApprovalsView), for a Staff login or anyone else approving there: only the pair they are
//     deciding, the version in review against the approved one, while it waits on their step; no pickers (coordinator 2026-12-07).
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, FileDiff, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { API_BASE, responseErrorText } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { COMPARE_LEGEND, COMPARE_NOT_CONTROLLED, countsLine, type CompareVersion, type CompareView } from "@shared/policyCompare";
import { STANDING_LABEL } from "@shared/policyVersionStanding";
import type { RedlineParagraph } from "@shared/textDiff";

const docUrl = (labId: number, documentId: number) => `/api/labs/${labId}/veritapolicy/documents/${documentId}`;

async function getJson<T>(path: string, fallback: string, headers: Record<string, string> = authHeaders()): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, { headers });
  if (!res.ok) throw new Error(await responseErrorText(res, fallback));
  return res.json();
}

const versionOption = (v: CompareVersion) => `Version ${v.label}, ${STANDING_LABEL[v.standing] ?? v.standing}, uploaded ${v.uploaded_on}${v.comparable ? "" : ` (${v.file_format.toUpperCase()}, no text)`}`;

const DEL = "rounded-sm px-0.5 line-through decoration-2 decoration-red-600 text-red-800 bg-red-50 dark:text-red-300 dark:bg-red-950/50 dark:decoration-red-400";
const INS = "rounded-sm px-0.5 underline decoration-2 underline-offset-2 decoration-green-600 text-green-800 bg-green-50 dark:text-green-300 dark:bg-green-950/50 dark:decoration-green-400";
const EDGE: Record<RedlineParagraph["kind"], string> = {
  same: "border-transparent",
  changed: "border-amber-400 dark:border-amber-600",
  added: "border-green-600 dark:border-green-500",
  deleted: "border-red-600 dark:border-red-500",
};
const KIND_WORD: Record<RedlineParagraph["kind"], string> = { same: "Unchanged", changed: "Changed", added: "Added", deleted: "Removed" };

function Redline({ paragraphs, changesOnly }: { paragraphs: RedlineParagraph[]; changesOnly: boolean }) {
  const shown = paragraphs.map((p, i) => ({ p, i })).filter(({ p }) => !changesOnly || p.kind !== "same");
  if (!shown.length) return <p className="text-sm text-muted-foreground italic">No paragraph changed.</p>;
  return (
    <div className="space-y-2 text-sm leading-relaxed break-words" data-testid="compare-redline">
      {shown.map(({ p, i }) => (
        <p key={i} className={`border-l-4 pl-2 ${EDGE[p.kind]}`} data-kind={p.kind} title={KIND_WORD[p.kind]}>
          {p.parts.map((part, k) => part.op === "delete" ? (
            <del key={k} className={DEL} aria-label={`Removed: ${part.text}`}>{part.text}</del>
          ) : part.op === "insert" ? (
            <ins key={k} className={INS} aria-label={`Added: ${part.text}`}>{part.text}</ins>
          ) : (
            <span key={k}>{part.text}</span>
          ))}
        </p>
      ))}
    </div>
  );
}

/** Where a comparison comes from: VeritaDC's own route (any two versions) or My sign-offs' (the one pair being decided). */
export interface CompareSource { url: string; headers: () => Record<string, string>; fixedPair: boolean }

export function PolicyVersionCompareDialog({ labId, documentId, open, onClose, source }: { labId: number; documentId: number; open: boolean; onClose: () => void; source?: CompareSource }) {
  const { toast } = useToast();
  const [pick, setPick] = useState<{ from: number; to: number } | null>(null);
  const [changesOnly, setChangesOnly] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const src: CompareSource = source ?? { url: `${docUrl(labId, documentId)}/compare`, headers: authHeaders, fixedPair: false };
  const qs = pick ? `?from=${pick.from}&to=${pick.to}` : "";
  const q = useQuery<CompareView>({
    queryKey: [src.url, pick?.from ?? "", pick?.to ?? ""],
    enabled: open,
    refetchOnMount: "always",
    placeholderData: (prev) => prev,
    retry: false,
    queryFn: () => getJson<CompareView>(`${src.url}${qs}`, "The comparison couldn't be made.", src.headers()),
  });
  // The last comparison that came back keeps the pickers on screen while a refused pair shows its message.
  const lastGood = useRef<CompareView | undefined>(undefined);
  if (q.data) lastGood.current = q.data;
  const v = q.data ?? lastGood.current;
  // What the two pickers hold: the person's own picks once they pick (a refused pair, such as one version twice, keeps them), else
  // the server's default pair.
  const shown = pick ?? (v ? { from: v.from.id, to: v.to.id } : null);
  const choose = (side: "from" | "to", id: number) => shown && setPick({ ...shown, [side]: id });
  const download = async () => {
    if (!v) return;
    setDownloading(true);
    const tab = window.open("", "_blank");
    try {
      const res = await fetch(`${API_BASE}${src.url}.pdf?from=${v.from.id}&to=${v.to.id}`, { headers: src.headers() });
      if (!res.ok) throw new Error(await responseErrorText(res, "The comparison PDF couldn't be made."));
      const url = URL.createObjectURL(await res.blob());
      if (tab) tab.location.href = url; else window.location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e: any) {
      tab?.close();
      toast({ variant: "destructive", title: "No PDF", description: e?.message });
    } finally {
      setDownloading(false);
    }
  };
  const close = () => { setPick(null); setChangesOnly(false); onClose(); };
  const select = "h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm text-foreground";
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent className="max-w-4xl w-[calc(100vw-1rem)] max-h-[92vh] overflow-y-auto p-4 sm:p-6" data-testid="compare-dialog">
        <DialogHeader>
          <DialogTitle className="pr-6 break-words">Compare versions{v ? `: ${[v.document.doc_number, v.document.title].filter(Boolean).join(" ")}` : ""}</DialogTitle>
        </DialogHeader>
        {q.isError && !v && <p className="text-sm text-red-700 dark:text-red-400" data-testid="compare-error">{(q.error as Error)?.message}</p>}
        {!v && !q.isError && <p className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="animate-spin" size={14} /> Comparing...</p>}
        {v && (
          <div className="space-y-3 min-w-0">
            {src.fixedPair ? (
              <p className="text-sm" data-testid="compare-pair">
                {v.from.id === v.to.id
                  ? `Version ${v.to.label}, the version you are deciding.`
                  : `Approved version ${v.from.label} (uploaded ${v.from.uploaded_on}) against version ${v.to.label} (uploaded ${v.to.uploaded_on}), the version you are deciding.`}
              </p>
            ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="text-xs font-medium space-y-1 min-w-0">
                <span>Compare from</span>
                <select className={select} value={shown?.from ?? v.from.id} onChange={(e) => choose("from", Number(e.target.value))} data-testid="compare-from">
                  {v.versions.map((x) => <option key={x.id} value={x.id}>{versionOption(x)}</option>)}
                </select>
              </label>
              <label className="text-xs font-medium space-y-1 min-w-0">
                <span>To</span>
                <select className={select} value={shown?.to ?? v.to.id} onChange={(e) => choose("to", Number(e.target.value))} data-testid="compare-to">
                  {v.versions.map((x) => <option key={x.id} value={x.id}>{versionOption(x)}</option>)}
                </select>
              </label>
            </div>
            )}
            {q.isFetching && <p className="text-xs text-muted-foreground flex items-center gap-1"><Loader2 className="animate-spin" size={12} /> Comparing...</p>}
            {q.isError && <p className="text-sm text-red-700 dark:text-red-400" data-testid="compare-error">{(q.error as Error)?.message}</p>}
            {q.isError ? null : !v.available ? (
              <div className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200" role="status" data-testid="compare-unavailable">
                {v.message}
              </div>
            ) : (
              <>
                <div className="rounded border bg-muted/30 p-2.5 text-sm space-y-1" data-testid="compare-counts">
                  <p className="font-medium">{v.counts ? countsLine(v.counts) : ""}</p>
                  <p className="text-xs text-muted-foreground">
                    {COMPARE_LEGEND} <del className={DEL}>removed</del> <ins className={INS}>added</ins>
                  </p>
                  <p className="text-xs text-muted-foreground">{COMPARE_NOT_CONTROLLED}</p>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={changesOnly} onChange={(e) => setChangesOnly(e.target.checked)} data-testid="compare-changes-only" />
                    Only paragraphs with changes
                  </label>
                  <Button size="sm" variant="outline" onClick={download} disabled={downloading} data-testid="compare-pdf" data-fn="export">
                    {downloading ? <Loader2 className="animate-spin mr-1" size={13} /> : <Download size={13} className="mr-1" />} Download PDF
                  </Button>
                </div>
                <div className="rounded border p-3 bg-background">
                  <Redline paragraphs={v.paragraphs ?? []} changesOnly={changesOnly} />
                </div>
              </>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Beside a document's version history, for someone the server lets open earlier versions. */
export function CompareVersionsButton({ labId, documentId }: { labId: number; documentId: number }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={() => setOpen(true)} data-testid="compare-open">
        <FileDiff size={11} className="mr-1" /> Compare versions
      </Button>
      {open && <PolicyVersionCompareDialog labId={labId} documentId={documentId} open={open} onClose={() => setOpen(false)} />}
    </>
  );
}

/** In the approve and reject dialog: "What changed", when this person may compare and the document has an earlier version. */
export function WhatChangedLink({ labId, documentId }: { labId: number | null; documentId: number | null }) {
  const [open, setOpen] = useState(false);
  const { data } = useQuery<{ versions?: unknown[]; can_open_versions?: boolean }>({
    queryKey: [labId && documentId ? docUrl(labId, documentId) : "", "what-changed"],
    enabled: labId != null && documentId != null,
    refetchOnMount: "always",
    queryFn: () => getJson(docUrl(labId!, documentId!), "Couldn't read the document."),
  });
  if (!labId || !documentId || !data?.can_open_versions || (data.versions?.length ?? 0) < 2) return null;
  return (
    <>
      <button type="button" className="inline-flex items-center gap-1 text-sm font-medium text-teal-700 underline underline-offset-2 hover:text-teal-900 dark:text-teal-400 dark:hover:text-teal-300" onClick={() => setOpen(true)} data-testid="what-changed">
        <FileDiff size={14} /> What changed
      </button>
      {open && <PolicyVersionCompareDialog labId={labId} documentId={documentId} open={open} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * In My sign-offs, beside the document waiting on this person's step: what changed since the approved version. The server answers only
 * while the step is theirs and only for that pair; with no approved version it says this is the first version.
 */
export function ApprovalWhatChanged({ documentId, title, headers }: { documentId: number; title: string; headers: () => Record<string, string> }) {
  const [open, setOpen] = useState(false);
  const source: CompareSource = { url: `/api/staff-portal-session/approvals/${documentId}/compare`, headers, fixedPair: true };
  return (
    <>
      <button type="button" className="inline-flex items-center gap-1 text-sm font-medium text-teal-700 underline underline-offset-2 hover:text-teal-900 dark:text-teal-400 dark:hover:text-teal-300" onClick={() => setOpen(true)} data-testid="sp-what-changed" aria-label={`What changed in ${title}`}>
        <FileDiff size={14} /> What changed
      </button>
      {open && <PolicyVersionCompareDialog labId={0} documentId={documentId} open={open} onClose={() => setOpen(false)} source={source} />}
    </>
  );
}
