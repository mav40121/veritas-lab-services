// VeritaScan® Evidence Library — Inspection Proof View (Phase C, 2026-06-02)
//
// Per-accreditor coverage rollup over the static SCAN_ITEMS list. Drives the
// "I am being surveyed by CAP next week, show me which checklist items are
// covered and which still need evidence" workflow.
//
// Data flow:
//   1. Server returns a flat list of all active document<->checklist links
//      for the lab (with document metadata included).
//   2. Client groups by checklist_item_id into a Map.
//   3. The accreditor tabs filter SCAN_ITEMS to rows where that accreditor's
//      citation field is non-empty and not "N/A".
//   4. Each in-scope row gets a color status derived from the link map + the
//      review_due_date on the latest linked doc.
//
// Color status:
//   - Green: at least one active linked doc, all linked docs current
//   - Amber: linked but at least one linked doc has an overdue review_due_date
//   - Red: no linked docs in scope
// The VeritaDC documents linked to an item count too (B8; server/inspectionLinks.ts): one past its review
// date, not approved or archived makes the item amber and says so on its line.
// So does a file attached to the item (B21; server/veritascanItemFiles.ts), listed beside the linked documents.
// A file has no review date, so it never makes an item amber (shared/scanItemFiles.ts proofStatus).

import { useMemo, useState } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useLabRoute } from "@/hooks/useLabRoute";
import { authHeaders } from "@/lib/auth";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  SCAN_ITEMS,
  DOMAINS,
  type ScanItem,
  type ScanDomain,
} from "@/lib/veritaScanData";
import { displayRef, unverifiedRefNote, SCAN_ITEM_REFS, type RefSource } from "@shared/accreditorRefs";
import { ArrowLeft, ExternalLink, FileText, Paperclip, Printer, Search } from "lucide-react";
import { LinkedDocDialog, docFlag, docLabel, type LinkedDoc } from "@/components/LinkedDcDocument";
import { downloadFile } from "@/components/equipment/equipmentShared";
import { useToast } from "@/hooks/use-toast";
import { labDayOf } from "@/lib/labDate";
import { proofStatus, type ScanItemFile } from "@shared/scanItemFiles";

const API_BASE = "";

type Accreditor = "cap" | "tjc" | "cfr" | "aabb" | "cola";

const ACCREDITORS: { key: Accreditor; label: string; fieldName: keyof ScanItem; source: RefSource }[] = [
  { key: "cap",  label: "CAP",  fieldName: "cap", source: "CAP" },
  { key: "tjc",  label: "TJC",  fieldName: "tjc", source: "TJC" },
  { key: "cfr",  label: "CLIA / 42 CFR", fieldName: "cfr", source: "CFR" },
  { key: "aabb", label: "AABB", fieldName: "aabb", source: "AABB" },
  { key: "cola", label: "COLA", fieldName: "cola", source: "COLA" },
];

// The item's citation for the tab as it may be shown. BUG-191: our AABB numbers read "Being verified" until checked
// (shared/accreditorRefs.ts), and since which items they apply to came from the same mapping, every item is in scope on
// that tab until then. The items' COLA criteria are checked (2026-12-03): an item with none is out of the COLA tab's scope.
function citationOf(item: ScanItem, accreditor: Accreditor): string {
  const a = ACCREDITORS.find(x => x.key === accreditor)!;
  return displayRef(a.source, item[a.fieldName] as string, SCAN_ITEM_REFS);
}

interface CoverageLink {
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

type DcLink = LinkedDoc & { link_id: number; checklist_item_id: number };

type CoverageStatus = "green" | "amber" | "red";

function isInScope(item: ScanItem, accreditor: Accreditor): boolean {
  const value = citationOf(item, accreditor) || "";
  return value.trim() !== "" && value.trim().toUpperCase() !== "N/A";
}

// Library documents, linked VeritaDC documents and attached files (shared/scanItemFiles.ts).
function statusOf(links: CoverageLink[] | undefined, dc: DcLink[] | undefined, files: ScanItemFile[] | undefined): CoverageStatus {
  return proofStatus(links, dc, files);
}

// An item whose only trouble is a document that isn't approved (or is archived) doesn't read as a late review.
function amberLabel(dc: DcLink[] | undefined, links: CoverageLink[] | undefined): string {
  const late = dc?.some((d) => d.state === "past_review") || statusOf(links, undefined, undefined) === "amber";
  return late || !dc?.some((d) => d.state !== "current") ? "Review Overdue" : "Not Approved";
}

function statusBadge(status: CoverageStatus, label?: string) {
  if (status === "green") return <Badge className="bg-green-500/10 text-green-400 border-green-500/30 border">Covered</Badge>;
  if (status === "amber") return <Badge className="bg-amber-500/10 text-amber-400 border-amber-500/30 border">{label ?? "Review Overdue"}</Badge>;
  return <Badge variant="outline" className="text-red-400 border-red-500/30 bg-red-500/5">No Evidence Linked</Badge>;
}

export default function VeritaScanInspectionProofPage() {
  const labId = useActiveLabId();
  const labRoute = useLabRoute();
  const [accreditor, setAccreditor] = useState<Accreditor>("cap");
  const [statusFilter, setStatusFilter] = useState<"all" | CoverageStatus>("all");
  const [searchQ, setSearchQ] = useState("");

  const coverageQuery = useQuery<CoverageLink[]>({
    queryKey: [`/api/labs/${labId}/veritascan/coverage`],
    enabled: !!labId,
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/coverage`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`Failed to load coverage (${res.status})`);
      return res.json();
    },
  });

  // The VeritaDC documents linked to the checklist
  const dcQuery = useQuery<DcLink[]>({
    queryKey: [`/api/labs/${labId}/veritascan/policy-links`],
    enabled: !!labId,
    refetchOnMount: "always",
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/policy-links`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`Failed to load linked documents (${res.status})`);
      return res.json();
    },
  });
  const dcByItem = useMemo(() => {
    const map = new Map<number, DcLink[]>();
    for (const d of dcQuery.data || []) map.set(d.checklist_item_id, [...(map.get(d.checklist_item_id) || []), d]);
    return map;
  }, [dcQuery.data]);
  const [openDoc, setOpenDoc] = useState<LinkedDoc | null>(null);
  const { toast } = useToast();

  // Files attached to the checklist (B21)
  const filesQuery = useQuery<ScanItemFile[]>({
    queryKey: [`/api/labs/${labId}/veritascan/item-files`],
    enabled: !!labId,
    refetchOnMount: "always",
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/veritascan/item-files`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`Failed to load attached files (${res.status})`);
      return res.json();
    },
  });
  const filesByItem = useMemo(() => {
    const map = new Map<number, ScanItemFile[]>();
    for (const f of filesQuery.data || []) map.set(f.checklist_item_id, [...(map.get(f.checklist_item_id) || []), f]);
    return map;
  }, [filesQuery.data]);

  // Build the per-item link map once
  const linksByItem = useMemo(() => {
    const map = new Map<number, CoverageLink[]>();
    for (const link of coverageQuery.data || []) {
      const arr = map.get(link.checklist_item_id) || [];
      arr.push(link);
      map.set(link.checklist_item_id, arr);
    }
    return map;
  }, [coverageQuery.data]);

  // Filter SCAN_ITEMS to in-scope rows for the selected accreditor, sorted by
  // domain (in DOMAINS order) then by id within domain.
  const inScopeItems = useMemo(() => {
    const filtered = SCAN_ITEMS.filter(it => isInScope(it, accreditor));
    const lower = searchQ.trim().toLowerCase();
    const matchSearch = (it: ScanItem) => {
      if (!lower) return true;
      return it.question.toLowerCase().includes(lower) ||
        String(it.id).includes(lower) ||
        citationOf(it, accreditor).toLowerCase().includes(lower);
    };
    const matchStatus = (it: ScanItem) => {
      if (statusFilter === "all") return true;
      const status = statusOf(linksByItem.get(it.id), dcByItem.get(it.id), filesByItem.get(it.id));
      return status === statusFilter;
    };
    return filtered.filter(it => matchSearch(it) && matchStatus(it));
  }, [accreditor, searchQ, statusFilter, linksByItem, dcByItem, filesByItem]);

  // Per-status counts for the dashboard tiles
  const counts = useMemo(() => {
    const all = SCAN_ITEMS.filter(it => isInScope(it, accreditor));
    let green = 0, amber = 0, red = 0;
    for (const it of all) {
      const s = statusOf(linksByItem.get(it.id), dcByItem.get(it.id), filesByItem.get(it.id));
      if (s === "green") green++;
      else if (s === "amber") amber++;
      else red++;
    }
    return { total: all.length, green, amber, red };
  }, [accreditor, linksByItem, dcByItem, filesByItem]);

  const accreditorMeta = ACCREDITORS.find(a => a.key === accreditor)!;

  // Group displayed items by domain for rendering
  const grouped = useMemo(() => {
    const m = new Map<ScanDomain, ScanItem[]>();
    for (const it of inScopeItems) {
      const arr = m.get(it.domain) || [];
      arr.push(it);
      m.set(it.domain, arr);
    }
    return m;
  }, [inScopeItems]);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8 inspection-proof-page">
      <style>{`
        @media print {
          .inspection-proof-page .no-print { display: none !important; }
          .inspection-proof-page table { font-size: 9pt; }
          .inspection-proof-page .max-w-7xl { max-width: none !important; padding: 0 !important; }
          body { background: white !important; }
        }
      `}</style>

      <div className="flex items-start justify-between gap-3 mb-6 no-print">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Button asChild variant="ghost" size="sm" className="text-muted-foreground -ml-2">
              <Link href={labRoute("/veritascan/documents")}>
                <ArrowLeft size={14} className="mr-1" />Document Library
              </Link>
            </Button>
          </div>
          <h1 className="text-2xl font-bold">Inspection Proof View</h1>
          <p className="text-sm text-muted-foreground mt-1">
            See which checklist items are covered by linked evidence for the upcoming survey. Pick an accreditor and review your coverage.
          </p>
        </div>
        <Button variant="outline" onClick={() => window.print()} data-testid="button-print" data-fn="export">
          <Printer size={14} className="mr-1.5" />Print
        </Button>
      </div>

      <Tabs value={accreditor} onValueChange={(v) => setAccreditor(v as Accreditor)}>
        <TabsList className="no-print">
          {ACCREDITORS.map(a => (
            <TabsTrigger key={a.key} value={a.key} data-testid={`tab-${a.key}`}>{a.label}</TabsTrigger>
          ))}
        </TabsList>

        {ACCREDITORS.map(a => (
          <TabsContent key={a.key} value={a.key} className="mt-4 space-y-4">
            <h2 className="text-lg font-semibold print:block hidden">
              {a.label} Inspection Coverage
            </h2>
            {unverifiedRefNote([a.source], SCAN_ITEM_REFS) && (
              <p className="text-xs text-muted-foreground" data-testid={`note-unverified-${a.key}`}>
                {unverifiedRefNote([a.source], SCAN_ITEM_REFS)} Every checklist item is listed here until then.
              </p>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <Card><CardContent className="p-4">
                <div className="text-2xl font-bold">{counts.total}</div>
                <div className="text-xs text-muted-foreground mt-0.5">Items in Scope</div>
              </CardContent></Card>
              <Card><CardContent className="p-4">
                <div className="text-2xl font-bold text-green-400">{counts.green}</div>
                <div className="text-xs text-muted-foreground mt-0.5">Covered</div>
              </CardContent></Card>
              <Card><CardContent className="p-4">
                <div className="text-2xl font-bold text-amber-400">{counts.amber}</div>
                <div className="text-xs text-muted-foreground mt-0.5">Review Overdue or Not Approved</div>
              </CardContent></Card>
              <Card><CardContent className="p-4">
                <div className="text-2xl font-bold text-red-400">{counts.red}</div>
                <div className="text-xs text-muted-foreground mt-0.5">No Evidence Linked</div>
              </CardContent></Card>
            </div>

            <Card>
              <CardContent className="p-4 space-y-4">
                <div className="flex flex-wrap items-center gap-3 no-print">
                  <div className="flex items-center gap-1.5">
                    <Search size={14} className="text-muted-foreground" />
                    <Input
                      placeholder="Search items"
                      value={searchQ}
                      onChange={e => setSearchQ(e.target.value)}
                      className="h-9 w-64"
                      data-testid="input-search-items"
                    />
                  </div>
                  <div className="flex items-center gap-1.5 text-xs">
                    <span className="text-muted-foreground">Status:</span>
                    {([
                      { v: "all", label: "All" },
                      { v: "green", label: "Covered" },
                      { v: "amber", label: "Overdue" },
                      { v: "red", label: "No Evidence" },
                    ] as const).map(opt => (
                      <Button
                        key={opt.v}
                        variant={statusFilter === opt.v ? "default" : "outline"}
                        size="sm"
                        onClick={() => setStatusFilter(opt.v as any)}
                        className="h-7 text-xs"
                        data-testid={`filter-${opt.v}`}
                      >
                        {opt.label}
                      </Button>
                    ))}
                  </div>
                </div>

                {coverageQuery.isLoading && (
                  <div className="text-sm text-muted-foreground py-8 text-center">Loading coverage...</div>
                )}
                {!coverageQuery.isLoading && inScopeItems.length === 0 && (
                  <div className="text-sm text-muted-foreground py-8 text-center">No items match your filter.</div>
                )}

                {DOMAINS.map(dom => {
                  const items = grouped.get(dom);
                  if (!items || items.length === 0) return null;
                  return (
                    <div key={dom} className="space-y-1">
                      <h3 className="text-sm font-semibold border-b pb-1">{dom}</h3>
                      <div className="overflow-auto max-h-[70vh]">
                        <table className="w-full text-xs">
                          <thead className="[&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-muted">
                            <tr className="text-muted-foreground border-b">
                              <th className="text-left py-1 pr-3 w-12">#</th>
                              <th className="text-left py-1 pr-3">Item</th>
                              <th className="text-left py-1 pr-3 w-44">{accreditorMeta.label} Citation</th>
                              <th className="text-left py-1 pr-3 w-44">Status</th>
                              <th className="text-left py-1 pr-3 w-72">Linked Evidence</th>
                            </tr>
                          </thead>
                          <tbody>
                            {items.map(it => {
                              const links = linksByItem.get(it.id);
                              const dc = dcByItem.get(it.id);
                              const files = filesByItem.get(it.id);
                              const status = statusOf(links, dc, files);
                              const citation = citationOf(it, accreditor);
                              return (
                                <tr key={it.id} className="border-b border-border/40 align-top" data-testid={`row-item-${it.id}`}>
                                  <td className="py-2 pr-3 font-mono">{it.id}</td>
                                  <td className="py-2 pr-3">{it.question}</td>
                                  <td className="py-2 pr-3 text-muted-foreground">{citation}</td>
                                  <td className="py-2 pr-3">{statusBadge(status, status === "amber" ? amberLabel(dc, links) : undefined)}</td>
                                  <td className="py-2 pr-3">
                                    {!links?.length && !dc?.length && !files?.length ? (
                                      <span className="text-muted-foreground italic">No documents linked yet</span>
                                    ) : (
                                      <ul className="space-y-0.5">
                                        {(dc ?? []).map(d => (
                                          <li key={`dc${d.link_id}`} className="flex items-start gap-2" data-testid={`proof-dc-${d.link_id}`}>
                                            <FileText size={11} className="text-muted-foreground mt-0.5 shrink-0" />
                                            <span>
                                              <button type="button" className="text-primary hover:underline text-left" onClick={() => setOpenDoc(d)} data-testid={`proof-open-dc-${d.link_id}`}>{docLabel(d)}</button>
                                              <span className="text-muted-foreground"> VeritaDC™</span>
                                              {docFlag(d) && <span className="block font-medium text-amber-700 dark:text-amber-400" data-testid={`proof-flag-${d.link_id}`}>{docFlag(d)}</span>}
                                            </span>
                                          </li>
                                        ))}
                                        {(files ?? []).map(f => (
                                          <li key={`file${f.id}`} className="flex items-start gap-2" data-testid={`proof-file-${f.id}`}>
                                            <Paperclip size={11} className="text-muted-foreground mt-0.5 shrink-0" />
                                            <span className="min-w-0">
                                              <button
                                                type="button"
                                                className="text-primary hover:underline text-left break-all"
                                                onClick={async () => { const err = await downloadFile(`${API_BASE}/api/labs/${labId}/veritascan/checklist/items/${it.id}/files/${f.id}`, f.original_filename); if (err) toast({ title: err, variant: "destructive" }); }}
                                                data-testid={`proof-open-file-${f.id}`}
                                              >{f.original_filename}</button>
                                              <span className="text-muted-foreground"> File, {f.uploaded_by_name ? `added by ${f.uploaded_by_name}` : "added"} on {labDayOf(f.uploaded_at)}</span>
                                            </span>
                                          </li>
                                        ))}
                                        {(links ?? []).map(link => (
                                          <li key={link.link_id} className="flex items-center gap-2">
                                            <FileText size={11} className="text-muted-foreground" />
                                            <a
                                              href={link.external_url}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="text-primary hover:underline"
                                            >
                                              {link.display_label || link.title}
                                              <ExternalLink size={9} className="inline ml-1" />
                                            </a>
                                          </li>
                                        ))}
                                      </ul>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          </TabsContent>
        ))}
      </Tabs>
      {openDoc && labId && <LinkedDocDialog labId={labId} doc={openDoc} onClose={() => setOpenDoc(null)} />}
    </div>
  );
}
