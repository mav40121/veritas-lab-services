// client/src/components/ScanItemChanges.tsx
//
// What a laboratory sees when we change a built-in VeritaScan® item (B32, owner direction 2026-12-07; server/
// veritascanItemChanges.ts, shared/veritaScanItemChanges.ts): "N items were updated since <date>" with the list on VeritaScan
// and on a scan, and an "Updated" mark on each changed item of a scan until the change is marked reviewed. Marking reviewed
// (one or all) needs VeritaScan edit; the server records who and when. Answers recorded on an item never change.

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useIsReadOnly } from "@/components/SubscriptionBanner";
import { API_BASE, responseErrorText } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { labDayOf } from "@/lib/labDate";
import { DOMAINS, SCAN_ITEMS } from "@/lib/veritaScanData";

export interface ScanItemChangeRow {
  id: string;
  itemId: number;
  date: string;
  summary: string;
  kind: "changed" | "added" | "removed";
  question: string | null;
  domain: string | null;
  wording: { before: string; after: string } | null;
  reviewed: { at: string; by: string | null } | null;
}
export interface ScanItemChangesData {
  baseline: string;
  canMark: boolean;
  total: number;
  unreviewed: number;
  unreviewedItems: number;
  since: string | null;
  changes: ScanItemChangeRow[];
}

const changesUrl = (labId: number) => `/api/labs/${labId}/veritascan/item-changes`;

// The running item number the scan screen shows (VeritaScanScanPage GLOBAL_ORDINALS: domains in order, then items in order).
const ORDINAL: Record<number, number> = (() => {
  const map: Record<number, number> = {};
  let n = 0;
  for (const d of DOMAINS) for (const i of SCAN_ITEMS.filter((x) => x.domain === d)) map[i.id] = ++n;
  return map;
})();

/** "Dec 3, 2026" for a day (YYYY-MM-DD) or a stored moment, on the lab's calendar. */
export function changeDayLabel(value: string | null | undefined): string {
  const day = labDayOf(value);
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) return day;
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function useScanItemChanges(labId: number | null | undefined) {
  return useQuery<ScanItemChangesData>({ queryKey: [changesUrl(Number(labId))], enabled: !!labId });
}

function useMarkReviewed(labId: number | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (ids: string[]) => {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/item-changes/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ change_ids: ids }),
      });
      if (!res.ok) throw new Error(await responseErrorText(res, "Could not mark the update reviewed"));
      return res.json();
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: [changesUrl(Number(labId))] }),
  });
}

function Wording({ w }: { w: { before: string; after: string } }) {
  return (
    <div className="mt-1 grid gap-0.5 text-xs">
      <p><span className="font-semibold">Was:</span> <span className="text-muted-foreground">{w.before}</span></p>
      <p><span className="font-semibold">Now:</span> {w.after}</p>
    </div>
  );
}

function ChangeRow({ c, canMark, busy, onMark }: { c: ScanItemChangeRow; canMark: boolean; busy: boolean; onMark: (ids: string[]) => void }) {
  const n = ORDINAL[c.itemId];
  return (
    <li className="py-2 border-b border-border last:border-b-0" data-testid={`change-${c.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1">
          <p className="text-sm leading-snug">
            <span className="font-mono text-xs text-muted-foreground">{n ? `Item ${n}` : c.kind === "removed" ? "Removed item" : `Item ${c.itemId}`}</span>{" "}
            {c.question}
          </p>
          <p className="text-xs text-violet-800 dark:text-violet-200 mt-0.5">
            {changeDayLabel(c.date)}: {c.summary}
          </p>
          {c.wording && <Wording w={c.wording} />}
          {c.reviewed && (
            <p className="text-xs text-muted-foreground mt-0.5" data-testid={`change-reviewed-${c.id}`}>
              Reviewed{c.reviewed.by ? ` by ${c.reviewed.by}` : ""} on {changeDayLabel(c.reviewed.at)}
            </p>
          )}
        </div>
        {!c.reviewed && canMark && (
          <Button size="sm" variant="outline" className="h-7 text-xs shrink-0" disabled={busy} onClick={() => onMark([c.id])} data-testid={`change-mark-${c.id}`}>
            Mark reviewed
          </Button>
        )}
      </div>
    </li>
  );
}

const FIRST = 20;

/** "N items were updated since <date>" and the list. Nothing when the lab has nothing to review and never had. */
export function ScanItemChangesBanner({ labId }: { labId: number | null | undefined }) {
  const { data } = useScanItemChanges(labId);
  const readOnly = useIsReadOnly("veritascan");
  const mark = useMarkReviewed(labId);
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const [showReviewed, setShowReviewed] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);
  if (!labId || !data || data.total === 0) return null;
  const canMark = data.canMark && !readOnly;
  const pending = data.changes.filter((c) => !c.reviewed);
  const done = data.changes.filter((c) => c.reviewed);
  const busy = mark.isPending;
  const markIds = (ids: string[]) => mark.mutate(ids, { onSuccess: () => setConfirmAll(false) });
  const shown = all ? pending : pending.slice(0, FIRST);

  if (pending.length === 0) {
    return (
      <div className="mb-6 text-xs text-muted-foreground" data-testid="scan-changes-all-reviewed">
        Every checklist item update has been reviewed.{" "}
        <button type="button" className="text-primary hover:underline" onClick={() => setShowReviewed((v) => !v)} data-testid="scan-changes-history-toggle">
          {showReviewed ? "Hide them" : `Show them (${done.length})`}
        </button>
        {showReviewed && (
          <ul className="mt-2 rounded-md border border-border bg-card px-3 max-h-96 overflow-y-auto">
            {done.map((c) => <ChangeRow key={c.id} c={c} canMark={false} busy onMark={() => {}} />)}
          </ul>
        )}
      </div>
    );
  }

  const items = data.unreviewedItems;
  return (
    <section
      className="mb-6 rounded-lg border border-violet-300 dark:border-violet-800 bg-violet-50/70 dark:bg-violet-950/30 px-4 py-3"
      data-testid="scan-changes-banner"
      aria-label="Checklist item updates"
    >
      <div className="flex items-start gap-2.5">
        <RefreshCw className="h-4 w-4 mt-0.5 shrink-0 text-violet-700 dark:text-violet-300" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-violet-950 dark:text-violet-100" data-testid="scan-changes-headline">
            {items} {items === 1 ? "item was" : "items were"} updated since {changeDayLabel(data.since)}
          </p>
          <p className="text-xs text-violet-900/80 dark:text-violet-200/80 mt-0.5">
            We changed the wording or references of {items === 1 ? "this checklist item" : "these checklist items"}. Answers you recorded are kept as
            they were; check that each still holds, then mark the update reviewed. Each changed item shows Updated on your scans until then.
          </p>
          <div className="flex flex-wrap items-center gap-2 mt-2">
            <Button size="sm" variant="outline" className="h-7 text-xs bg-background" onClick={() => setOpen((v) => !v)} aria-expanded={open} data-testid="scan-changes-toggle">
              {open ? "Hide the list" : `Show the list (${pending.length})`}
            </Button>
            {canMark && !confirmAll && (
              <Button size="sm" variant="outline" className="h-7 text-xs bg-background" disabled={busy} onClick={() => setConfirmAll(true)} data-testid="scan-changes-mark-all">
                Mark all reviewed
              </Button>
            )}
            {canMark && confirmAll && (
              <span className="inline-flex flex-wrap items-center gap-2 text-xs" data-testid="scan-changes-confirm-all">
                <span>Mark all {pending.length} reviewed under your name today?</span>
                <Button size="sm" className="h-7 text-xs" disabled={busy} onClick={() => markIds(pending.map((c) => c.id))} data-testid="scan-changes-confirm-all-yes">
                  Yes, mark all
                </Button>
                <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={busy} onClick={() => setConfirmAll(false)}>
                  Cancel
                </Button>
              </span>
            )}
          </div>
          {mark.isError && <p className="text-xs text-destructive mt-1.5">{(mark.error as Error).message}</p>}
          {open && (
            <div className="mt-3">
              <ul className="rounded-md border border-border bg-card px-3" data-testid="scan-changes-list">
                {shown.map((c) => <ChangeRow key={c.id} c={c} canMark={canMark} busy={busy} onMark={markIds} />)}
              </ul>
              {pending.length > FIRST && (
                <button type="button" className="mt-2 text-xs text-primary hover:underline" onClick={() => setAll((v) => !v)} data-testid="scan-changes-show-all">
                  {all ? `Show the first ${FIRST}` : `Show all ${pending.length}`}
                </button>
              )}
              {done.length > 0 && (
                <div className="mt-2 text-xs">
                  <button type="button" className="text-primary hover:underline" onClick={() => setShowReviewed((v) => !v)} data-testid="scan-changes-history-toggle">
                    {showReviewed ? "Hide the ones reviewed" : `Show the ${done.length} reviewed`}
                  </button>
                  {showReviewed && (
                    <ul className="mt-2 rounded-md border border-border bg-card px-3">
                      {done.map((c) => <ChangeRow key={c.id} c={c} canMark={false} busy onMark={() => {}} />)}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

interface MarkCtx { byItem: Map<number, ScanItemChangeRow[]>; canMark: boolean; busy: boolean; mark: (ids: string[]) => void; error: string | null }
const ScanItemChangesContext = createContext<MarkCtx | null>(null);

/** One read of the lab's changes for a scan screen; ScanItemUpdatedMark reads it per item. */
export function ScanItemChangesProvider({ labId, children }: { labId: number | null | undefined; children: ReactNode }) {
  const { data } = useScanItemChanges(labId);
  const readOnly = useIsReadOnly("veritascan");
  const m = useMarkReviewed(labId);
  const value = useMemo<MarkCtx>(() => {
    const byItem = new Map<number, ScanItemChangeRow[]>();
    for (const c of data?.changes ?? []) if (!c.reviewed) byItem.set(c.itemId, [...(byItem.get(c.itemId) ?? []), c]);
    return { byItem, canMark: !!data?.canMark && !readOnly, busy: m.isPending, mark: (ids) => m.mutate(ids), error: m.isError ? (m.error as Error).message : null };
  }, [data, readOnly, m.isPending, m.isError, m.error, m.mutate]);
  return <ScanItemChangesContext.Provider value={value}>{children}</ScanItemChangesContext.Provider>;
}

/** The "Updated" mark on a changed item of a scan, until the change is marked reviewed. */
export function ScanItemUpdatedMark({ itemId }: { itemId: number }) {
  const ctx = useContext(ScanItemChangesContext);
  const [open, setOpen] = useState(false);
  const rows = ctx?.byItem.get(itemId);
  if (!ctx || !rows?.length) return null;
  const latest = rows[0];
  return (
    <div className="mt-1" data-testid={`item-updated-${itemId}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={`${changeDayLabel(latest.date)}: ${latest.summary}`}
        className="inline-flex items-center gap-1 rounded border border-violet-300 dark:border-violet-700 bg-violet-50 dark:bg-violet-950/40 px-1.5 py-0.5 text-[10px] font-semibold text-violet-800 dark:text-violet-200 hover:bg-violet-100 dark:hover:bg-violet-900/50"
        data-testid={`item-updated-toggle-${itemId}`}
      >
        <RefreshCw className="h-3 w-3" />
        Updated {changeDayLabel(latest.date)}
      </button>
      {open && (
        <div className="mt-1.5 rounded-md border border-violet-300/70 dark:border-violet-800 px-2 py-1.5 text-xs" data-testid={`item-updated-detail-${itemId}`}>
          {rows.map((c) => (
            <div key={c.id} className="mb-1 last:mb-0">
              <p>{changeDayLabel(c.date)}: {c.summary}</p>
              {c.wording && <Wording w={c.wording} />}
            </div>
          ))}
          <p className="text-muted-foreground mt-1">The answer recorded on this item is kept as it was.</p>
          {ctx.canMark && (
            <Button size="sm" variant="outline" className="h-7 text-xs mt-1.5" disabled={ctx.busy} onClick={() => ctx.mark(rows.map((c) => c.id))} data-testid={`item-updated-mark-${itemId}`}>
              Mark reviewed
            </Button>
          )}
          {ctx.error && <p className="text-destructive mt-1">{ctx.error}</p>}
        </div>
      )}
    </div>
  );
}
