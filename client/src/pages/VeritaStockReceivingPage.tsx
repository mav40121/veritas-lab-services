import { useState, useEffect, useMemo, useCallback } from "react";
import { Link } from "wouter";
import { useAuth } from "@/components/AuthContext";
import { useIsReadOnly, useCanRecord } from "@/components/SubscriptionBanner";
import { useSEO } from "@/hooks/useSEO";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ArrowLeft, Search, PackageCheck, QrCode, History, X, AlertTriangle, Clock, FileText, ScanLine } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import BarcodeScannerModal from "@/components/BarcodeScannerModal";
import { unitLabel } from "@shared/units";
import type { Gs1Data } from "@shared/gs1";
import { insertGsOnCtrlBracket, readScan, describeGs1 } from "@/lib/gs1Input";

// Open-PO row: an item with quantity on order not yet received.
interface OpenItem {
  id: number;
  item_name: string;
  vendor: string | null;
  catalog_number: string | null;
  usage_unit: string;
  on_order_qty: number;
  on_order_placed_date: string | null;
  on_order_expected_date: string | null;
  barcode_value: string | null;
  gtin?: string | null; // B18: the manufacturer's GTIN, matched from a GS1 barcode
}

interface Receipt {
  id: number;
  item_name: string;
  vendor: string | null;
  qty_received: number;
  usage_unit: string | null;
  order_placed_date: string | null;
  expected_date: string | null;
  received_date: string | null;
  note?: string | null;
  document_url?: string | null;
  document_label?: string | null;
  received_lot_number?: string | null;
  received_expiration_date?: string | null;
  programmed_lead_time_days: number | null;
  actual_lead_time_days: number | null;
}

interface LeadFlag {
  item_id: number;
  item_name: string;
  vendor: string | null;
  programmed_lead_time_days: number;
  avg_actual_lead_time_days: number;
  suggested_lead_time_days: number;
  sample_size: number;
  direction: "slower" | "faster";
  delta_days: number;
}

// Lead-time drift threshold: only meaningful once actual deviates from
// programmed by more than a few days. Matches the PR 3 flag direction so the
// history column reads consistently (red = took longer, amber = arrived early).
function leadColor(actual: number | null, programmed: number | null): string {
  if (actual == null || programmed == null) return "text-muted-foreground";
  const tol = Math.max(3, programmed * 0.25);
  if (actual > programmed + tol) return "text-red-600 dark:text-red-400 font-semibold";
  if (actual < programmed - tol) return "text-amber-600 dark:text-amber-500 font-semibold";
  return "text-emerald-700 dark:text-emerald-400";
}

export default function VeritaStockReceivingPage() {
  useSEO({
    title: "Receiving - VeritaStock",
    description: "Receive open purchase orders and document received dates to verify lead times.",
  });

  const { isLoggedIn } = useAuth();
  const readOnly = useIsReadOnly("veritastock");
  // Receiving is recording work, open to every lab member (#84); applying a
  // lead time to the item stays a setup action (readOnly).
  const canRecord = useCanRecord();
  const { toast } = useToast();
  const activeLabId = useActiveLabId();

  const [items, setItems] = useState<OpenItem[]>([]);
  // B18: every item at this location (a GS1 scan may name one with nothing on order), the open order a scan matched, and a
  // scanned GTIN no item has yet (the person chooses the item; nothing is matched for them).
  const [allItems, setAllItems] = useState<OpenItem[]>([]);
  const [scanMatch, setScanMatch] = useState<{ itemId: number; data: Gs1Data } | null>(null);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [unknownScan, setUnknownScan] = useState<Gs1Data | null>(null);
  const [pickQuery, setPickQuery] = useState("");
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [flags, setFlags] = useState<LeadFlag[]>([]);
  const [applyingId, setApplyingId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [scanOpen, setScanOpen] = useState(false);
  const [receiveQ, setReceiveQ] = useState<Record<number, string>>({});
  const [receiveNote, setReceiveNote] = useState<Record<number, string>>({});
  // Optional document attachment per item: a URL pointer to the PO / packing
  // slip / invoice, plus a short label. URL only (no file upload), so the lab's
  // document stays in its own SharePoint / Drive and VeritaStock stores the link.
  const [receiveDocUrl, setReceiveDocUrl] = useState<Record<number, string>>({});
  const [receiveDocLabel, setReceiveDocLabel] = useState<Record<number, string>>({});
  // Lot # + expiration of the arriving stock. When they differ from the item's
  // current lot/expiry, the server lands the received qty in a separate lot-row
  // so multiple lots/expirations of the same product are tracked side by side.
  const [receiveLot, setReceiveLot] = useState<Record<number, string>>({});
  const [receiveExp, setReceiveExp] = useState<Record<number, string>>({});
  const [busyId, setBusyId] = useState<number | null>(null);

  const inventoryListUrl = activeLabId ? `${API_BASE}/api/labs/${activeLabId}/inventory` : `${API_BASE}/api/inventory`;
  const receiptsUrl = activeLabId ? `${API_BASE}/api/labs/${activeLabId}/veritastock/receipts` : null;
  const flagsUrl = activeLabId ? `${API_BASE}/api/labs/${activeLabId}/veritastock/lead-time-flags` : null;
  const stockReturnUrl = activeLabId ? `/labs/${activeLabId}/veritastock` : "/veritastock";

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const invRes = await fetch(inventoryListUrl, { headers: authHeaders() });
      const inv = invRes.ok ? await invRes.json() : [];
      setAllItems(inv as any[]);
      setItems((inv as any[]).filter((i) => (i.on_order_qty || 0) > 0));
      if (receiptsUrl) {
        const rRes = await fetch(receiptsUrl, { headers: authHeaders() });
        setReceipts(rRes.ok ? await rRes.json() : []);
      }
      if (flagsUrl) {
        const fRes = await fetch(flagsUrl, { headers: authHeaders() });
        setFlags(fRes.ok ? await fRes.json() : []);
      }
    } catch {
      toast({ title: "Could not load receiving data", variant: "destructive" });
    } finally {
      setLoading(false);
    }
  }, [inventoryListUrl, receiptsUrl, flagsUrl, toast]);

  const applyLeadTime = async (f: LeadFlag) => {
    setApplyingId(f.item_id);
    try {
      const res = await fetch(`${API_BASE}/api/inventory/${f.item_id}/lead-time`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ lead_time_days: f.suggested_lead_time_days }),
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        toast({ title: "Could not update lead time", description: e.error || `HTTP ${res.status}`, variant: "destructive" });
        return;
      }
      toast({ title: `${f.item_name}: programmed lead time updated to ${f.suggested_lead_time_days} days`, description: "Reorder point recalculated." });
      await load();
    } finally {
      setApplyingId(null);
    }
  };

  useEffect(() => { if (isLoggedIn) load(); }, [isLoggedIn, load]);

  // B18: a manufacturer's GS1 barcode, from a keyboard-style scanner (Enter ends it) or the camera. Its GTIN finds the item;
  // the open order is shown alone with the lot and expiry filled in. An unknown GTIN asks the person to choose the item.
  const applyScanMatch = (item: OpenItem, data: Gs1Data) => {
    setUnknownScan(null);
    if (!((item.on_order_qty || 0) > 0)) {
      setScanMatch(null);
      setScanNote(`${describeGs1(data)} is ${item.item_name}, which has nothing on order. Set an On Order quantity on the item to receive it here.`);
      return;
    }
    setScanNote(null);
    setScanMatch({ itemId: item.id, data });
    if (data.lot) setReceiveLot((p) => ({ ...p, [item.id]: data.lot! }));
    if (data.expiry) setReceiveExp((p) => ({ ...p, [item.id]: data.expiry! }));
  };
  const handleScanText = (text: string) => {
    const r = readScan(text);
    if (r.kind === "plain") { setSearch(r.text); return; }
    setSearch("");
    if (r.kind === "error") { toast({ title: "Couldn't read that barcode", description: r.reason, variant: "destructive" }); return; }
    if (!r.data.gtin) { toast({ title: "That barcode has no GTIN to match", description: describeGs1(r.data) || undefined, variant: "destructive" }); return; }
    const match = allItems.find((i) => i.gtin === r.data.gtin);
    if (match) { applyScanMatch(match, r.data); return; }
    setScanMatch(null); setScanNote(null); setPickQuery(""); setUnknownScan(r.data);
  };
  // The person says which item an unknown GTIN is. Someone who edits inventory attaches the GTIN to it (the next scan finds
  // it); anyone else receives against it this once.
  const chooseForGtin = async (item: OpenItem) => {
    const data = unknownScan;
    if (!data?.gtin) return;
    if (!readOnly && activeLabId) {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/inventory/${item.id}/gtin`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ gtin: data.gtin }),
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        toast({ title: "Could not attach the GTIN", description: e.error || `HTTP ${res.status}`, variant: "destructive" });
        return;
      }
      toast({ title: `GTIN ${data.gtin} attached to ${item.item_name}`, description: "The next scan of this product finds it." });
      await load();
    } else {
      toast({ title: `Receiving as ${item.item_name}`, description: "The GTIN isn't saved on the item. A person who edits inventory can attach it." });
    }
    applyScanMatch({ ...item, gtin: data.gtin }, data);
  };
  const pickList = useMemo(() => {
    const q = pickQuery.trim().toLowerCase();
    return allItems
      .filter((i) => !i.gtin)
      .filter((i) => !q || i.item_name.toLowerCase().includes(q) || (i.catalog_number || "").toLowerCase().includes(q) || (i.vendor || "").toLowerCase().includes(q))
      .slice(0, 20);
  }, [allItems, pickQuery]);

  const filtered = useMemo(() => {
    if (scanMatch) return items.filter((i) => i.id === scanMatch.itemId);
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter((i) =>
      i.item_name.toLowerCase().includes(q) ||
      (i.vendor || "").toLowerCase().includes(q) ||
      (i.catalog_number || "").toLowerCase().includes(q) ||
      (i.barcode_value || "").toLowerCase().includes(q),
    );
  }, [items, search, scanMatch]);

  const handleReceive = async (item: OpenItem) => {
    const raw = receiveQ[item.id];
    const qty = raw === undefined || raw === "" ? item.on_order_qty : Number(raw);
    if (!Number.isFinite(qty) || qty <= 0) { toast({ title: "Enter a quantity to receive", variant: "destructive" }); return; }
    setBusyId(item.id);
    try {
      const res = await fetch(`${API_BASE}/api/inventory/${item.id}/receive`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          received_qty: qty,
          received_lot_number: (receiveLot[item.id] || "").trim() || undefined,
          received_expiration_date: (receiveExp[item.id] || "").trim() || undefined,
          note: (receiveNote[item.id] || "").trim() || undefined,
          document_url: (receiveDocUrl[item.id] || "").trim() || undefined,
          document_label: (receiveDocLabel[item.id] || "").trim() || undefined,
        }),
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        toast({ title: "Receive failed", description: e.error || `HTTP ${res.status}`, variant: "destructive" });
        return;
      }
      const body = await res.json();
      const lead = body.receipt?.actual_lead_time_days;
      toast({
        title: `Received ${qty} ${unitLabel(item.usage_unit, qty)} of ${item.item_name}`,
        description: lead != null ? `Logged. Actual lead time: ${lead} days (programmed ${body.receipt.programmed_lead_time_days ?? "n/a"}).` : "Receipt logged.",
      });
      setReceiveQ((p) => { const n = { ...p }; delete n[item.id]; return n; });
      setReceiveNote((p) => { const n = { ...p }; delete n[item.id]; return n; });
      setReceiveLot((p) => { const n = { ...p }; delete n[item.id]; return n; });
      setReceiveExp((p) => { const n = { ...p }; delete n[item.id]; return n; });
      setReceiveDocUrl((p) => { const n = { ...p }; delete n[item.id]; return n; });
      setReceiveDocLabel((p) => { const n = { ...p }; delete n[item.id]; return n; });
      await load();
    } finally {
      setBusyId(null);
    }
  };

  if (!isLoggedIn) {
    return <div className="max-w-3xl mx-auto px-4 py-10 text-center text-muted-foreground">Please log in to use Receiving.</div>;
  }

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6">
      <Link href={stockReturnUrl}>
        <Button variant="ghost" size="sm" className="mb-3"><ArrowLeft size={14} className="mr-1.5" />Back to Inventory</Button>
      </Link>
      <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2"><PackageCheck size={20} style={{ color: "#01696F" }} />Receiving</h1>
          <p className="text-sm text-muted-foreground">Receive open purchase orders. Every receipt is documented with the order-placed and received dates so you can verify your programmed lead times.</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="pl-8 w-64"
              placeholder="Scan or search item, vendor, barcode"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setScanMatch(null); setScanNote(null); }}
              onKeyDown={(e) => {
                if (insertGsOnCtrlBracket(e, setSearch)) return;
                if (e.key === "Enter") { e.preventDefault(); handleScanText(search); }
              }}
              autoFocus
              data-testid="receiving-search"
            />
            {search && (
              <button className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground" onClick={() => setSearch("")} aria-label="Clear"><X size={14} /></button>
            )}
          </div>
          <Button variant="outline" size="sm" onClick={() => setScanOpen(true)} data-testid="receiving-scan-button">
            <QrCode size={14} className="mr-1.5" />Scan
          </Button>
        </div>
      </div>

      {/* B18: what a manufacturer's barcode scan found. */}
      {scanMatch && (
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2 rounded-lg border border-teal-300 bg-teal-50 p-3 text-sm dark:border-teal-800 dark:bg-teal-950/40" data-testid="receiving-scan-match">
          <div className="flex items-start gap-2">
            <ScanLine size={16} className="mt-0.5 shrink-0 text-teal-700 dark:text-teal-300" />
            <div>
              <div className="font-medium">Scanned {describeGs1(scanMatch.data)}</div>
              <div className="text-muted-foreground">Showing its open order{scanMatch.data.lot || scanMatch.data.expiry ? " with the lot and expiry filled in from the barcode. Check them against the box." : "."}</div>
            </div>
          </div>
          <Button size="sm" variant="ghost" onClick={() => setScanMatch(null)} data-testid="receiving-scan-clear"><X size={14} className="mr-1" />Show all orders</Button>
        </div>
      )}
      {scanNote && (
        <div className="mb-3 flex items-start justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200" data-testid="receiving-scan-note">
          <span>{scanNote}</span>
          <button className="shrink-0" onClick={() => setScanNote(null)} aria-label="Dismiss"><X size={14} /></button>
        </div>
      )}
      {unknownScan && (
        <div className="mb-3 space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950/40" data-testid="receiving-unknown-gtin">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="font-semibold text-amber-900 dark:text-amber-200">No item has GTIN {unknownScan.gtin} yet</div>
              <div className="text-amber-900/90 dark:text-amber-200/90">
                Choose the item this box is{readOnly ? "" : " and the GTIN is saved on it"}, or add the item on the inventory page first. {describeGs1(unknownScan)}.
              </div>
            </div>
            <button className="shrink-0 text-muted-foreground" onClick={() => setUnknownScan(null)} aria-label="Cancel"><X size={14} /></button>
          </div>
          <Input placeholder="Search item name, catalog, vendor" value={pickQuery} onChange={(e) => setPickQuery(e.target.value)} className="h-8" data-testid="receiving-unknown-search" />
          <div className="max-h-56 divide-y overflow-y-auto rounded border bg-background">
            {pickList.length === 0 ? (
              <div className="p-2 text-xs text-muted-foreground">No item without a GTIN matches. An item that already has a GTIN is changed on its edit form.</div>
            ) : pickList.map((it) => (
              <button key={it.id} type="button" onClick={() => chooseForGtin(it)} className="flex w-full items-center justify-between gap-3 p-2 text-left hover:bg-muted" data-testid={`receiving-choose-${it.id}`}>
                <span>
                  <span className="font-medium">{it.item_name}</span>
                  <span className="block text-xs text-muted-foreground">{[it.vendor, it.catalog_number].filter(Boolean).join(", ") || "No vendor or catalog number"}{(it.on_order_qty || 0) > 0 ? "" : ". Nothing on order"}</span>
                </span>
                <span className="shrink-0 text-xs text-teal-800 dark:text-teal-300">{readOnly ? "Receive as this" : "This item"}</span>
              </button>
            ))}
          </div>
          <Link href={stockReturnUrl} className="text-xs underline underline-offset-2">Add the item on the inventory page</Link>
        </div>
      )}

      {/* Open purchase orders */}
      <Card>
        <CardContent className="p-0">
          <div className="overflow-auto max-h-[55vh]">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-muted-foreground border-b">
                  <th className="px-3 py-2 font-medium sticky top-0 bg-muted z-10">Item</th>
                  <th className="px-3 py-2 font-medium sticky top-0 bg-muted z-10">Vendor</th>
                  <th className="px-3 py-2 font-medium sticky top-0 bg-muted z-10 text-right">On Order</th>
                  <th className="px-3 py-2 font-medium sticky top-0 bg-muted z-10">Order Placed</th>
                  <th className="px-3 py-2 font-medium sticky top-0 bg-muted z-10">Expected</th>
                  <th className="px-3 py-2 font-medium sticky top-0 bg-muted z-10 text-right">Receive Qty</th>
                  <th className="px-3 py-2 font-medium sticky top-0 bg-muted z-10"></th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan={7} className="px-3 py-8 text-center text-muted-foreground">Loading...</td></tr>
                ) : filtered.length === 0 ? (
                  <tr><td colSpan={7} className="px-3 py-8 text-center text-muted-foreground" data-testid="receiving-empty">
                    {items.length === 0 ? "Nothing is on order right now. Items show here once a purchase order is placed (set an On Order quantity on the item)." : "No open orders match your search."}
                  </td></tr>
                ) : filtered.map((it) => (
                  <tr key={it.id} className="border-b hover:bg-muted/40" data-testid={`receiving-row-${it.id}`}>
                    <td className="px-3 py-2">
                      <div className="font-medium">{it.item_name}</div>
                      {it.catalog_number && <div className="text-xs text-muted-foreground">{it.catalog_number}</div>}
                    </td>
                    <td className="px-3 py-2">{it.vendor || <span className="text-muted-foreground">-</span>}</td>
                    <td className="px-3 py-2 text-right font-mono">{it.on_order_qty.toLocaleString()} {unitLabel(it.usage_unit, it.on_order_qty)}</td>
                    <td className="px-3 py-2">{it.on_order_placed_date || <span className="text-muted-foreground">-</span>}</td>
                    <td className="px-3 py-2">{it.on_order_expected_date || <span className="text-muted-foreground">-</span>}</td>
                    <td className="px-3 py-2 text-right">
                      <Input
                        type="text" inputMode="decimal" min={0} className="w-24 h-8 text-right ml-auto"
                        placeholder={String(it.on_order_qty)}
                        value={receiveQ[it.id] ?? ""}
                        onChange={(e) => setReceiveQ((p) => ({ ...p, [it.id]: e.target.value }))}
                        data-testid={`receiving-qty-${it.id}`}
                        disabled={!canRecord}
                      />
                      {/* Lot # + expiration of the arriving stock. If different
                          from the item's current lot/expiry, the received qty is
                          stored as a separate lot-row (multi-lot tracking). */}
                      <Input
                        type="text"
                        className="w-40 h-7 mt-1 text-xs ml-auto"
                        placeholder="Lot # (optional)"
                        value={receiveLot[it.id] ?? ""}
                        onChange={(e) => setReceiveLot((p) => ({ ...p, [it.id]: e.target.value }))}
                        data-testid={`receiving-lot-${it.id}`}
                        disabled={!canRecord}
                        title="Lot number of the stock you are receiving. A new lot is stored separately from existing stock."
                      />
                      <Input
                        type="date"
                        className="w-40 h-7 mt-1 text-xs ml-auto"
                        value={receiveExp[it.id] ?? ""}
                        onChange={(e) => setReceiveExp((p) => ({ ...p, [it.id]: e.target.value }))}
                        data-testid={`receiving-exp-${it.id}`}
                        disabled={!canRecord}
                        title="Expiration date of the stock you are receiving. A different expiry is tracked as its own lot."
                      />
                      <Input
                        type="text"
                        className="w-40 h-7 mt-1 text-xs ml-auto"
                        placeholder="Note (optional)"
                        value={receiveNote[it.id] ?? ""}
                        onChange={(e) => setReceiveNote((p) => ({ ...p, [it.id]: e.target.value }))}
                        data-testid={`receiving-note-${it.id}`}
                        disabled={!canRecord}
                        title="Optional: partial shipment, damaged, received out of temperature, etc."
                      />
                      {/* Optional document link: paste a URL to the PO, packing
                          slip, or invoice (SharePoint / Drive / etc). URL only,
                          no file upload; the document stays in the lab's system. */}
                      <Input
                        type="url"
                        className="w-40 h-7 mt-1 text-xs ml-auto"
                        placeholder="Document URL (optional)"
                        value={receiveDocUrl[it.id] ?? ""}
                        onChange={(e) => setReceiveDocUrl((p) => ({ ...p, [it.id]: e.target.value }))}
                        data-testid={`receiving-docurl-${it.id}`}
                        disabled={!canRecord}
                        title="Optional: link to the PO, packing slip, or invoice for this delivery (URL only, no file upload)."
                      />
                      {(receiveDocUrl[it.id] || "").trim() && (
                        <Input
                          type="text"
                          className="w-40 h-7 mt-1 text-xs ml-auto"
                          placeholder="Document label (e.g. PO #1234)"
                          value={receiveDocLabel[it.id] ?? ""}
                          onChange={(e) => setReceiveDocLabel((p) => ({ ...p, [it.id]: e.target.value }))}
                          data-testid={`receiving-doclabel-${it.id}`}
                          disabled={!canRecord}
                          title="Optional label shown in the receipt history (defaults to 'Attached document')."
                        />
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Button size="sm" onClick={() => handleReceive(it)} disabled={!canRecord || busyId === it.id} data-testid={`receiving-receive-${it.id}`} style={{ backgroundColor: "#01696F" }}>
                        <PackageCheck size={14} className="mr-1.5" />{busyId === it.id ? "..." : "Receive"}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Lead-time drift: items whose actual lead time consistently differs from
          the programmed value that drives their reorder point. Slower = stockout
          risk; faster = over-buffered safety stock. One-click apply the actual. */}
      <div className="mt-8" data-testid="leadtime-drift-panel">
        <h2 className="text-base font-semibold mb-2 flex items-center gap-2"><Clock size={16} />Lead-time check</h2>
        {flags.length === 0 ? (
          <p className="text-xs text-muted-foreground rounded-lg border border-dashed p-3" data-testid="leadtime-empty">No lead-time drift detected. As you receive orders, any item that consistently arrives off its programmed lead time will flag here, with a one-click way to update its reorder point.</p>
        ) : (
          <>
          <p className="text-xs text-muted-foreground mb-2">These items consistently arrive on a different schedule than their programmed lead time, so their reorder points may be off. Review and apply the observed lead time.</p>
          <div className="space-y-2">
            {flags.map((f) => {
              const slower = f.direction === "slower";
              return (
                <div key={f.item_id} className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 ${slower ? "border-red-300 bg-red-50 dark:border-red-800 dark:bg-red-950/30" : "border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/30"}`} data-testid={`leadtime-flag-${f.item_id}`}>
                  <div className="flex items-start gap-2">
                    <AlertTriangle size={18} className={`mt-0.5 shrink-0 ${slower ? "text-red-600 dark:text-red-400" : "text-amber-600 dark:text-amber-500"}`} />
                    <div className="text-sm">
                      <div className="font-semibold">{f.item_name}{f.vendor ? ` (${f.vendor})` : ""}</div>
                      <div className={slower ? "text-red-800 dark:text-red-300" : "text-amber-800 dark:text-amber-300"}>
                        Programmed lead time {f.programmed_lead_time_days} days, but the last {f.sample_size} receipts averaged {f.avg_actual_lead_time_days} days
                        {slower ? ` (${f.delta_days} days slower, stockout risk).` : ` (${Math.abs(f.delta_days)} days faster, over-buffered).`}
                      </div>
                    </div>
                  </div>
                  <Button size="sm" variant="outline" disabled={readOnly || applyingId === f.item_id} onClick={() => applyLeadTime(f)} data-testid={`leadtime-apply-${f.item_id}`}>
                    {applyingId === f.item_id ? "..." : `Update to ${f.suggested_lead_time_days} days`}
                  </Button>
                </div>
              );
            })}
          </div>
          </>
        )}
      </div>

      {/* Receipt history */}
      <h2 className="text-base font-semibold mt-8 mb-2 flex items-center gap-2"><History size={16} />Receipt history</h2>
      <p className="text-xs text-muted-foreground mb-2">Every received order, with the actual lead time (received minus placed) against your programmed lead time. Red took longer than programmed; amber arrived early.</p>
      <Card>
        <CardContent className="p-0">
          <div className="overflow-auto max-h-[45vh]">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-muted-foreground border-b">
                  <th className="px-3 py-2 font-medium sticky top-0 bg-muted z-10">Received</th>
                  <th className="px-3 py-2 font-medium sticky top-0 bg-muted z-10">Item</th>
                  <th className="px-3 py-2 font-medium sticky top-0 bg-muted z-10">Vendor</th>
                  <th className="px-3 py-2 font-medium sticky top-0 bg-muted z-10 text-right">Qty</th>
                  <th className="px-3 py-2 font-medium sticky top-0 bg-muted z-10">Placed</th>
                  <th className="px-3 py-2 font-medium sticky top-0 bg-muted z-10 text-right">Programmed</th>
                  <th className="px-3 py-2 font-medium sticky top-0 bg-muted z-10 text-right">Actual lead</th>
                  <th className="px-3 py-2 font-medium sticky top-0 bg-muted z-10">Lot</th>
                  <th className="px-3 py-2 font-medium sticky top-0 bg-muted z-10">Exp</th>
                  <th className="px-3 py-2 font-medium sticky top-0 bg-muted z-10">Document</th>
                  <th className="px-3 py-2 font-medium sticky top-0 bg-muted z-10">Note</th>
                </tr>
              </thead>
              <tbody>
                {receipts.length === 0 ? (
                  <tr><td colSpan={11} className="px-3 py-6 text-center text-muted-foreground" data-testid="receipts-empty">No receipts logged yet. Receiving an order above records it here.</td></tr>
                ) : receipts.map((r) => (
                  <tr key={r.id} className="border-b" data-testid={`receipt-row-${r.id}`}>
                    <td className="px-3 py-2">{r.received_date || "-"}</td>
                    <td className="px-3 py-2">{r.item_name}</td>
                    <td className="px-3 py-2">{r.vendor || <span className="text-muted-foreground">-</span>}</td>
                    <td className="px-3 py-2 text-right font-mono">{(r.qty_received || 0).toLocaleString()} {unitLabel(r.usage_unit, r.qty_received || 0)}</td>
                    <td className="px-3 py-2">{r.order_placed_date || <span className="text-muted-foreground">-</span>}</td>
                    <td className="px-3 py-2 text-right font-mono">{r.programmed_lead_time_days != null ? `${r.programmed_lead_time_days}d` : "-"}</td>
                    <td className={`px-3 py-2 text-right font-mono ${leadColor(r.actual_lead_time_days, r.programmed_lead_time_days)}`}>
                      {r.actual_lead_time_days != null ? `${r.actual_lead_time_days}d` : "-"}
                    </td>
                    <td className="px-3 py-2 text-xs font-mono">{r.received_lot_number || <span className="text-muted-foreground">-</span>}</td>
                    <td className="px-3 py-2 text-xs">{r.received_expiration_date || <span className="text-muted-foreground">-</span>}</td>
                    <td className="px-3 py-2 text-xs">
                      {r.document_url ? (
                        <a href={r.document_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary underline underline-offset-2" data-testid={`receipt-doc-${r.id}`}>
                          <FileText size={12} />{r.document_label || "Document"}
                        </a>
                      ) : <span className="text-muted-foreground">-</span>}
                    </td>
                    <td className="px-3 py-2 text-xs">{r.note || <span className="text-muted-foreground">-</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Scan to receive: capture a barcode and drop it into the search so the
          matching open PO surfaces. Uses the existing scanner in bind mode. */}
      <BarcodeScannerModal
        open={scanOpen}
        onClose={() => setScanOpen(false)}
        mode="bind"
        apiBase={API_BASE}
        authHeaders={authHeaders}
        inventory={items.map((i) => ({ id: i.id, item_name: i.item_name, barcode_value: i.barcode_value }))}
        activeLabId={activeLabId}
        onBindComplete={(value) => { handleScanText(value); setScanOpen(false); }}
      />
    </div>
  );
}
