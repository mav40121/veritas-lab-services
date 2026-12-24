// server/ptInvestigationRows.ts
//
// What a stored PT investigation row is (Michael 2026-12-24: one investigation per failing analyte, grouped when one cause explains
// several; server/ptInvestigations.ts). Plain reads with no route or event lookup of their own, so server/ptReviews.ts and
// server/ptApiImport.ts can read the same rule without a circular import.
//
// A row is LIVE while it stands on its own: not grouped into another investigation (grouped_into_id) and not ended (ended_at: a
// grouped investigation taken apart, or an imported whole-event investigation replaced by one per analyte). Only live rows are
// listed, offered to a review, counted as holding an analyte or changed and signed. A row that isn't live keeps everything on it.
import { ptInvAnalyteNames } from "@shared/ptInvestigation";
import type { PtEvent } from "@shared/ptEvents";

/** SQL for a live investigation; a new reader that lists, counts or links investigations takes it. */
export const PT_INV_LIVE = "grouped_into_id IS NULL AND ended_at IS NULL";
export const ptInvIsLive = (row: any): boolean => row && row.grouped_into_id == null && row.ended_at == null;

export type PtInvScope = "analyte" | "event" | "group";
/** A grouped investigation, one opened for one analyte, or one of the whole event (every investigation before 2026-12-24). */
export const ptInvScopeOf = (row: any): PtInvScope => (row?.group_member_ids_json ? "group" : row?.analyte ? "analyte" : "event");

export const ptInvParseIds = (s: unknown): number[] => {
  try { return (JSON.parse(String(s || "[]")) as any[]).map(Number).filter((n) => Number.isInteger(n) && n > 0); } catch { return []; }
};
export const ptInvMemberIds = (row: any): number[] => ptInvParseIds(row?.group_member_ids_json);

/** The analytes an investigation holds: those of its results in its event as the event reads now; with the event gone, the
 *  analytes its form's samples name, else the one it was opened for. */
export function ptInvAnalytesOfRow(row: any, event: PtEvent | null): string[] {
  const ids = new Set(ptInvParseIds(row?.result_ids_json));
  const fromEvent = event ? ptInvAnalyteNames(event.results.filter((r) => ids.has(r.id))) : [];
  if (fromEvent.length) return fromEvent;
  let samples: Array<{ analyte: string }> = [];
  try { const c = JSON.parse(String(row?.content_json || "{}")); if (Array.isArray(c.samples)) samples = c.samples.filter((s: any) => s && typeof s.analyte === "string"); } catch { /* none */ }
  const named = ptInvAnalyteNames(samples);
  return named.length ? named : row?.analyte ? [String(row.analyte)] : [];
}
