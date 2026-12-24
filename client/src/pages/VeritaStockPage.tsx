import { useState, useEffect, useMemo, useCallback } from "react";
import { labTodayIso, labDayOf, labDaysFromToday } from "@/lib/labDate";
import { Link } from "wouter";
import { useAuth } from "@/components/AuthContext";
import { ModuleHowToCard } from "@/components/ModuleHowToCard";
import { useIsReadOnly, useCanRecord } from "@/components/SubscriptionBanner";
import { useSEO } from "@/hooks/useSEO";
import { API_BASE } from "@/lib/queryClient";
import { downloadPdfToken } from "@/lib/utils";
import { isStockHost, isSingleSiteDemo } from "@/lib/host";
import { authHeaders } from "@/lib/auth";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { DecimalInput } from "@/components/ui/decimal-input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Lock, Plus, Edit2, Trash2, AlertTriangle, Package, Clock, AlertCircle, RefreshCw,
  ChevronRight, CalendarClock, BellRing, FileSpreadsheet, FileText, Zap, Tag, ClipboardCheck, QrCode, Users, Building2, DollarSign, PackageCheck, PackageX, BarChart3, ScrollText, Layers, Barcode, Smartphone, Monitor, ShieldAlert,
  Search, X,
} from "lucide-react";
import { stockSearchMatcher } from "@/lib/stockSearch";
import { ADD_DEPARTMENT, DEPARTMENT_MAX, departmentChoices, resolveDepartment } from "@/lib/stockDepartments";
import BarcodeScannerModal from "@/components/BarcodeScannerModal";
import InventoryCountWorkflow, { type CountItem } from "@/components/InventoryCountWorkflow";
import { useToast } from "@/hooks/use-toast";
import { toCsv, downloadCsv, type CsvColumn } from "@/lib/csvExport";
import { unitLabel } from "@shared/units";
import { parseStockLevels, stockLevels } from "@shared/stockLevels";
import { normalizeGtin } from "@shared/gs1";
import { insertGsOnCtrlBracket, readScan, describeGs1 } from "@/lib/gs1Input";
import { ClinicPrice } from "@/components/ClinicPrice";

interface InventoryItem {
  id: number;
  account_id: number;
  item_name: string;
  catalog_number: string | null;
  internal_item_number?: string | null;
  lot_number: string | null;
  department: string;
  category: string;
  quantity_on_hand: number;
  expiration_date: string | null;
  vendor: string | null;
  storage_location: string | null;
  storage_temp: string | null;            // controlled: room | refrigerated | frozen | deep_frozen
  storage_temp_threshold: string | null;  // deep_frozen threshold, e.g. "-70 C"
  notes: string | null;
  status: string;
  burn_rate: number;
  unit_cost: number;                // $ per usage unit; powers valuation + extended cost
  on_order_qty?: number;            // qty (usage units) on a PO but not yet received
  on_order_expected_date?: string | null; // promised arrival date for the open PO
  on_order_placed_date?: string | null;    // date the open PO was placed (for lead-time tracking)
  order_unit: string;
  usage_unit: string;
  units_per_order_unit: number;
  // 2026-06-09 count-unit fields. count_unit is the unit the lab
  // physically counts in (each / box / case / pack / kit / vial / tube);
  // pack size converts count_unit -> usage_unit on adjust write.
  count_unit?: string;
  units_per_count_unit?: number;
  lead_time_days: number;
  safety_stock_days: number;
  desired_days_of_stock: number;
  standing_order: number;
  standing_order_review_date: string | null;
  barcode_value?: string | null;    // parking-lot #29 Phase 0
  gtin?: string | null;             // B18: manufacturer's GTIN (14 digits), matched from a GS1 barcode
  // B18: typed minimum and maximum (usage units); both null = the calculated par applies.
  min_level?: number | null;
  max_level?: number | null;
  // Calculated fields from API (decorateInventoryItem in server/veritabench.ts)
  reorder_point: number;            // burn × (lead + safety), or the typed minimum — trigger threshold
  order_to_qty: number;             // burn × desired_days, or the typed maximum — TARGET inventory level
  level_source?: "typed" | "calculated";
  calculated_reorder_point?: number; // the calculated par, shown beside typed levels as advice
  calculated_order_to_qty?: number;
  days_remaining: number | null;    // floor(on_hand / burn)
  needs_reorder: boolean;
  // Order-math fields (added 2026-05-20). Renderers consume these directly
  // so the math has a single source of truth.
  suggested_order_packs?: number;   // ceil(max(0, target - position) / upu)
  delivered_qty?: number;            // suggested_order_packs × upu
  ending_qty?: number;               // on_hand + delivered_qty
  ending_days?: number | null;       // floor(ending_qty / burn)
  inventory_position?: number;       // on_hand + on_order
  // Expiry-aware reorder fields (added 2026-06-20). effective_position caps
  // usable on-hand at burn × days_until_expiry, so a short-dated lot flags for
  // reorder even when raw quantity is above par.
  days_until_expiry?: number | null;
  usable_on_hand?: number;
  effective_position?: number;        // drives needs_reorder
  reorder_reason?: string | null;     // "Below reorder point" | "Expiring lot"
  expiry_driven_reorder?: boolean;
}

const CATEGORIES = ["Reagent", "Control", "Calibrator", "Consumable", "Supply"];
const DEPARTMENTS = ["Core Lab", "Chemistry", "Hematology", "Blood Bank", "Microbiology", "Urinalysis", "Point of Care", "Genetics"];
// VeritaStock standalone product is a supply-chain platform, not a lab tool.
// On the stock deployment the category/department vocabularies drop all lab
// framing so a CFO or materials manager sees terms that fit a med-surg network.
// STOCK_CATEGORIES must include every category the demo items actually use
// (Supply, Diagnostics, Point of Care) so the category filter never hides stock.
const STOCK_CATEGORIES = ["Supply", "Diagnostics", "Point of Care", "Consumable", "PPE", "Equipment"];
const STOCK_DEPARTMENTS = ["Materials Management", "Emergency", "Inpatient", "Outpatient Clinic", "Central Supply"];
const ORDER_UNITS = ["each", "box", "case", "kit", "pack", "bottle", "bag"];
const USAGE_UNITS = ["each", "test", "cartridge", "strip", "slide", "tube", "vial", "tip", "glove", "bottle", "mL", "roll", "set"];

// Statistical safety-stock advisor. Safety stock (units) = Z x sigma_demand x
// sqrt(lead time). With sigma_demand = CV x burn_rate this reduces to a number
// of DAYS that is independent of burn rate: SS_days = Z x CV x sqrt(lead_days).
// Z is the service-level factor; CV (coefficient of variation) is a chosen
// demand-variability level since there is no consumption ledger to learn it.
const SERVICE_LEVELS: { value: string; label: string; z: number }[] = [
  { value: "90", label: "90% service", z: 1.28 },
  { value: "95", label: "95% service", z: 1.65 },
  { value: "98", label: "98% service", z: 2.05 },
  { value: "99", label: "99% service", z: 2.33 },
];
const DEMAND_VARIABILITY: { value: string; label: string; cv: number }[] = [
  { value: "low", label: "Low variability", cv: 0.15 },
  { value: "med", label: "Medium variability", cv: 0.30 },
  { value: "high", label: "High variability", cv: 0.50 },
];
function suggestSafetyStockDays(leadTimeDays: number, serviceLevel: string, variability: string): number {
  const z = SERVICE_LEVELS.find((s) => s.value === serviceLevel)?.z ?? 1.65;
  const cv = DEMAND_VARIABILITY.find((v) => v.value === variability)?.cv ?? 0.30;
  if (!(leadTimeDays > 0)) return 0;
  return Math.ceil(z * cv * Math.sqrt(leadTimeDays));
}

type SortField = "item_name" | "category" | "department" | "quantity_on_hand" | "burn_rate" | "reorder_point" | "days_remaining" | "stock_status" | "expiration_date" | "vendor" | "barcode_value";
type SortDir = "asc" | "desc";

// Per-user column visibility (Pfizer demo follow-up 2026-05-19).
// Item Name and Actions always show; everything else is user-toggleable.
// Hidden columns are persisted as ui_preferences.veritastock_hidden_columns
// (array of these keys) on the user record.
type ToggleableColumnKey =
  | "category"
  | "department"
  | "quantity_on_hand"
  | "on_order"
  | "unit_cost"
  | "abc_class"
  | "burn_rate"
  | "reorder_point"
  | "days_remaining"
  | "stock_status"
  | "expiration_date"
  | "vendor"
  | "barcode";

const TOGGLEABLE_COLUMNS: { key: ToggleableColumnKey; label: string }[] = [
  { key: "category",           label: "Category" },
  { key: "department",         label: "Dept" },
  { key: "quantity_on_hand",   label: "On Hand" },
  { key: "on_order",           label: "On Order" },
  { key: "unit_cost",          label: "Unit Cost" },
  { key: "abc_class",          label: "ABC Class" },
  { key: "burn_rate",          label: "Burn Rate" },
  { key: "reorder_point",      label: "Par Level" },
  { key: "days_remaining",     label: "Days Left" },
  { key: "stock_status",       label: "Stock Status" },
  { key: "expiration_date",    label: "Expiration" },
  { key: "vendor",             label: "Vendor" },
  { key: "barcode",            label: "Barcode" },
];

// Parse a stored expiration into a local-midnight Date. Robust to BOTH the
// date-only "YYYY-MM-DD" the Add/Edit form writes AND the full ISO timestamp
// the demo seeds write (isoPlusDays -> toISOString). Appending "T00:00:00" to a
// full ISO string ("...T01:19:12.752Z") produced an Invalid Date, so the
// Expiration column and the "Expiring <60d" tile silently read OK/0 for every
// seeded item. Slicing to the date part fixes both.
function parseExpiration(s: string): Date {
  return new Date(String(s).slice(0, 10) + "T00:00:00");
}

function getExpirationStatus(expDate: string | null): { label: string; color: string; priority: number } {
  if (!expDate) return { label: "N/A", color: "gray", priority: 5 };
  const now = new Date();
  const exp = parseExpiration(expDate);
  const diffMs = exp.getTime() - now.getTime();
  const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
  if (diffDays < 0) return { label: "Expired", color: "red", priority: 0 };
  if (diffDays <= 30) return { label: "<30d", color: "darkamber", priority: 1 };
  if (diffDays <= 60) return { label: "<60d", color: "amber", priority: 2 };
  if (diffDays <= 90) return { label: "<90d", color: "yellow", priority: 3 };
  return { label: "OK", color: "green", priority: 4 };
}

function ExpirationBadge({ expDate }: { expDate: string | null }) {
  const status = getExpirationStatus(expDate);
  const colorMap: Record<string, string> = {
    red: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300",
    darkamber: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400",
    amber: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
    yellow: "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300",
    green: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300",
    gray: "bg-gray-100 text-gray-600 dark:bg-gray-800/40 dark:text-gray-400",
  };
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${colorMap[status.color] ?? colorMap.gray}`}>
      {status.label}
    </span>
  );
}

function StockStatusBadge({ item }: { item: InventoryItem }) {
  if (item.needs_reorder) {
    // When the reorder is driven by a short-dated lot rather than low quantity,
    // surface a second "Expiring lot" pill so it is obvious the item is on the
    // order list despite having sufficient quantity on the shelf.
    return (
      <span className="inline-flex flex-col items-start gap-0.5">
        <span
          className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300"
          title={item.reorder_reason || "Reorder Now"}
        >
          Reorder Now
        </span>
        {item.expiry_driven_reorder && (
          <span
            className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"
            title="On hand looks sufficient, but this lot expires before it can be used at the current burn rate. Reorder a fresh lot."
          >
            Expiring lot
          </span>
        )}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
      OK
    </span>
  );
}

// ABC class badge. A = the high-value few that drive most of annual spend
// (brand teal, the color the materials manager should watch); B = mid; C =
// the low-value many (muted). A dash shows when an item has no annual usage
// value to rank on (no burn rate or no unit cost on file).
function AbcBadge({ cls }: { cls?: "A" | "B" | "C" }) {
  if (!cls) return <span className="text-muted-foreground">-</span>;
  const colorMap: Record<string, string> = {
    A: "bg-teal-100 text-teal-900 dark:bg-teal-900/40 dark:text-teal-200",
    B: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
    C: "bg-gray-100 text-gray-600 dark:bg-gray-800/40 dark:text-gray-400",
  };
  return (
    <span className={`inline-flex items-center justify-center w-6 h-6 rounded-full text-xs font-bold ${colorMap[cls]}`}>
      {cls}
    </span>
  );
}

function DaysLeftDisplay({ item }: { item: InventoryItem }) {
  if (item.days_remaining === null) return <span className="text-muted-foreground">-</span>;
  const leadTime = item.lead_time_days || 0;
  const safetyBuffer = leadTime + (item.safety_stock_days || 0);
  let colorClass = "text-emerald-600 dark:text-emerald-400";
  if (item.days_remaining <= leadTime) {
    colorClass = "text-red-600 dark:text-red-400 font-bold";
  } else if (item.days_remaining <= safetyBuffer) {
    colorClass = "text-amber-600 dark:text-amber-400 font-semibold";
  }
  return <span className={`font-mono ${colorClass}`}>{item.days_remaining}d</span>;
}

// ── Add/Edit Modal ───────────────────────────────────────────────────────────

// FIFO matches: same item name, on-hand quantity > 0, earlier expiration date,
// not the same record being edited. Compares item_name case-insensitively.
function findOlderLots(
  form: Partial<InventoryItem>,
  inventory: InventoryItem[],
  editId: number | null,
): InventoryItem[] {
  const name = (form.item_name ?? "").trim().toLowerCase();
  const newExp = form.expiration_date ?? "";
  if (!name || !newExp) return [];
  return inventory.filter((it) => {
    if (it.id === editId) return false;
    if ((it.item_name ?? "").trim().toLowerCase() !== name) return false;
    if ((it.quantity_on_hand ?? 0) <= 0) return false;
    if (!it.expiration_date) return false;
    return it.expiration_date < newExp;
  });
}

// Consumption summary (Keystone Layer 2, Phase 2): actual draw-down for the
// active location over a trailing window. Module-scoped so both VeritaStockPage
// (the tile) and ItemFormDialog (the learned-burn advisor) can type it.
interface ConsumptionSummary {
  window_days: number; event_count: number; actual_threshold: number; is_actual: boolean;
  actual_daily_value: number;
  per_item: Record<string, { events: number; qty: number; learned_burn: number; value: number }>;
}

function ItemFormDialog({ open, onClose, onSave, editItem, inventory, consumptionSummary, viewingDepartment, prefill }: {
  open: boolean;
  onClose: () => void;
  onSave: (data: Partial<InventoryItem>) => void;
  editItem: InventoryItem | null;
  // B18: a new item started from a manufacturer's barcode scan (GTIN, lot, expiry).
  prefill?: Partial<InventoryItem> | null;
  inventory: InventoryItem[];
  consumptionSummary: ConsumptionSummary | null;
  // The department the list is filtered to ("All" when unfiltered). A new item
  // starts in that department so it lands in the list the user is looking at.
  viewingDepartment: string;
}) {
  const [form, setForm] = useState<Partial<InventoryItem>>({});
  // B18: typed minimum and maximum, kept as the text typed so an empty box stays empty (empty = calculated par).
  const [levelText, setLevelText] = useState<{ min: string; max: string }>({ min: "", max: "" });
  // Safety-stock advisor selections (not persisted; advisory only).
  const [serviceLevel, setServiceLevel] = useState("95");
  const [variability, setVariability] = useState("med");
  // Supply-chain vocabulary on the standalone VeritaStock deployment; lab
  // vocabulary in the suite. Defaults match the deployment so a new item never
  // opens pre-stamped with a lab category/department on the stock product.
  const onStock = isStockHost();
  const cats = onStock ? STOCK_CATEGORIES : CATEGORIES;
  const depts = onStock ? STOCK_DEPARTMENTS : DEPARTMENTS;
  const defaultCategory = onStock ? "Supply" : "Reagent";
  const defaultDepartment = onStock ? "Materials Management" : "Core Lab";
  // REQ-198 (Heywood 2026-12-21): the department being typed after "Add a department"; null while picking from the list.
  const [newDepartment, setNewDepartment] = useState<string | null>(null);
  const deptChoices = useMemo(() => departmentChoices(depts, inventory, form.department), [depts, inventory, form.department]);

  // The Vendor field picks from the lab's vendor directory (Heywood, Victor 2026-11-09, REQ-137), as the recall
  // form's vendor field already does. Typing stays allowed, so an item whose vendor isn't in the directory, or
  // was entered before it, keeps working; the item still stores the vendor's name as text.
  const activeLabId = useActiveLabId();
  const [vendorDirectory, setVendorDirectory] = useState<{ id: number; name: string }[]>([]);
  useEffect(() => {
    if (!open || !activeLabId) return;
    let gone = false;
    fetch(`${API_BASE}/api/labs/${activeLabId}/veritastock/vendors`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : []))
      .then((rows) => { if (!gone && Array.isArray(rows)) setVendorDirectory(rows); })
      .catch(() => {});
    return () => { gone = true; };
  }, [open, activeLabId]);

  useEffect(() => {
    setNewDepartment(null);
    setLevelText({ min: editItem?.min_level != null ? String(editItem.min_level) : "", max: editItem?.max_level != null ? String(editItem.max_level) : "" });
    if (editItem) {
      setForm({ ...editItem });
    } else {
      setForm({
        item_name: "",
        catalog_number: "",
        internal_item_number: "",
        lot_number: "",
        // 2026-10-08 (Sampson): a user "Working in" Chemistry added items that
        // defaulted to Core Lab and vanished from her filtered list.
        department: viewingDepartment !== "All" ? viewingDepartment : defaultDepartment,
        category: defaultCategory,
        quantity_on_hand: 0,
        unit_cost: 0,
        on_order_qty: 0,
        on_order_expected_date: "",
        on_order_placed_date: "",
        order_unit: "each",
        usage_unit: "each",
        units_per_order_unit: 1,
        count_unit: "each",
        units_per_count_unit: 1,
        burn_rate: 0,
        lead_time_days: 5,
        safety_stock_days: 3,
        desired_days_of_stock: 30,
        standing_order: 0,
        standing_order_review_date: "",
        expiration_date: "",
        vendor: "",
        storage_location: "",
        notes: "",
        status: "active",
        ...(prefill || {}),
      });
    }
  }, [editItem, open, viewingDepartment, prefill]);
  // B18: the GTIN box takes a typed GTIN or a whole scanned barcode (its AI (01) is kept); blank is allowed.
  const gtinText = String(form.gtin ?? "").trim();
  const gtinCheck = gtinText ? normalizeGtin(gtinText) : null;

  // FIFO banner: when the lab adds a new lot of an item that already has older
  // unexpired stock on hand, prompt the user to open older lots first.
  const olderLots = useMemo(
    () => findOlderLots(form, inventory, editItem?.id ?? null),
    [form.item_name, form.expiration_date, inventory, editItem?.id],
  );

  const levelsCheck = parseStockLevels(levelText.min, levelText.max);
  const departmentMissing = newDepartment !== null && !newDepartment.trim();
  const handleSubmit = () => {
    if (!form.item_name?.trim() || !levelsCheck.ok || (gtinCheck && !gtinCheck.ok) || departmentMissing) return;
    const department = newDepartment === null ? form.department : resolveDepartment(newDepartment, deptChoices);
    onSave({ ...form, department, min_level: levelsCheck.min, max_level: levelsCheck.max, gtin: gtinCheck?.ok ? gtinCheck.gtin : null });
  };

  // Calculated preview (shared/stockLevels.ts, the function the server uses)
  const burnRate = form.burn_rate || 0;
  const leadTime = form.lead_time_days || 0;
  const safetyDays = form.safety_stock_days || 0;
  const previewLevels = stockLevels({ ...form, min_level: levelsCheck.ok ? levelsCheck.min : null, max_level: levelsCheck.ok ? levelsCheck.max : null });
  const calcReorderPoint = previewLevels.calculatedReorderPoint;
  const calcOrderToQty = previewLevels.calculatedOrderUpTo;
  const usageUnit = form.usage_unit || "each";
  const suggestedSafetyDays = suggestSafetyStockDays(leadTime, serviceLevel, variability);

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editItem ? "Edit Item" : "Add Inventory Item"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-6">
          {/* FIFO rotation prompt: shown when an older unexpired lot of the
              same item already exists on hand. */}
          {olderLots.length > 0 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-900/20 p-3" data-testid="fifo-banner">
              <div className="flex items-start gap-2">
                <AlertTriangle size={18} className="text-amber-600 dark:text-amber-400 mt-0.5 flex-shrink-0" />
                <div className="text-sm">
                  <div className="font-semibold text-amber-900 dark:text-amber-200">FIFO reminder: older lot(s) of {form.item_name} still on hand</div>
                  <ul className="mt-1 space-y-0.5 text-amber-900/90 dark:text-amber-200/90">
                    {olderLots.slice(0, 4).map((lot) => (
                      <li key={lot.id}>
                        Lot {lot.lot_number || "(no lot #)"} expires {lot.expiration_date}, {lot.quantity_on_hand} {unitLabel(lot.usage_unit, lot.quantity_on_hand)} on hand
                      </li>
                    ))}
                    {olderLots.length > 4 && (
                      <li className="italic">and {olderLots.length - 4} more older lot(s)</li>
                    )}
                  </ul>
                  <div className="mt-1 text-amber-800 dark:text-amber-300">Open older lots first before this new lot.</div>
                </div>
              </div>
            </div>
          )}
          {/* Group 1: Item Details */}
          <div>
            <h4 className="text-sm font-semibold mb-3" style={{ color: "#01696F" }}>Item Details</h4>
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2 space-y-1.5">
                <Label>Item Name *</Label>
                <Input value={form.item_name ?? ""} onChange={(e) => setForm({ ...form, item_name: e.target.value })} placeholder={onStock ? "e.g. IV start kit" : "e.g. Troponin I Reagent Kit"} />
              </div>
              <div className="space-y-1.5">
                <Label>Category</Label>
                <Select value={form.category ?? defaultCategory} onValueChange={(v) => setForm({ ...form, category: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{cats.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={newDepartment === null ? undefined : "item-new-department"}>Department</Label>
                {newDepartment === null ? (
                  <Select value={form.department ?? defaultDepartment} onValueChange={(v) => (v === ADD_DEPARTMENT ? setNewDepartment("") : setForm({ ...form, department: v }))}>
                    <SelectTrigger data-testid="item-department-select"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {deptChoices.map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}
                      <SelectItem value={ADD_DEPARTMENT} data-testid="item-department-add">Add a department...</SelectItem>
                    </SelectContent>
                  </Select>
                ) : (
                  <>
                    <Input
                      id="item-new-department"
                      value={newDepartment}
                      onChange={(e) => setNewDepartment(e.target.value)}
                      maxLength={DEPARTMENT_MAX}
                      placeholder="Example: Outpatient Draw Room"
                      autoFocus
                      data-testid="item-new-department"
                    />
                    <p className="text-[11px] text-muted-foreground">
                      Saving this item adds the department for everyone in your lab.{" "}
                      <button type="button" className="underline hover:text-foreground" onClick={() => setNewDepartment(null)} data-testid="item-department-back">Pick from the list</button>
                    </p>
                  </>
                )}
              </div>
              <div className="space-y-1.5">
                <Label>Catalog #</Label>
                <Input value={form.catalog_number ?? ""} onChange={(e) => setForm({ ...form, catalog_number: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="item-internal-number">Internal Item Number</Label>
                <Input id="item-internal-number" data-testid="item-internal-number" placeholder="Your hospital's item number" value={form.internal_item_number ?? ""} onChange={(e) => setForm({ ...form, internal_item_number: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label>Lot #</Label>
                <Input value={form.lot_number ?? ""} onChange={(e) => setForm({ ...form, lot_number: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="item-vendor">Vendor</Label>
                <Input
                  id="item-vendor"
                  list="item-vendor-list"
                  data-testid="item-vendor"
                  placeholder={vendorDirectory.length ? "Pick from your vendor directory or type" : undefined}
                  value={form.vendor ?? ""}
                  onChange={(e) => setForm({ ...form, vendor: e.target.value })}
                />
                <datalist id="item-vendor-list">{vendorDirectory.map((v) => <option key={v.id} value={v.name} />)}</datalist>
              </div>
              <div className="space-y-1.5">
                <Label>Storage Location</Label>
                <Input value={form.storage_location ?? ""} onChange={(e) => setForm({ ...form, storage_location: e.target.value })} />
              </div>
              {/* Pfizer demo item 2: storage temperature requirement. Controlled
                  class; a threshold field appears only for deep frozen. */}
              <div className="space-y-1.5">
                <Label>Storage temperature</Label>
                <Select
                  value={form.storage_temp ?? "none"}
                  onValueChange={(v) => setForm({ ...form, storage_temp: v === "none" ? null : v, ...(v !== "deep_frozen" ? { storage_temp_threshold: null } : {}) })}
                >
                  <SelectTrigger data-testid="storage-temp-select"><SelectValue placeholder="Not specified" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Not specified</SelectItem>
                    <SelectItem value="room">Room temperature</SelectItem>
                    <SelectItem value="refrigerated">Refrigerated</SelectItem>
                    <SelectItem value="frozen">Frozen</SelectItem>
                    <SelectItem value="deep_frozen">Deep frozen</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {form.storage_temp === "deep_frozen" && (
                <div className="space-y-1.5">
                  <Label>Deep freeze threshold</Label>
                  <Input
                    value={form.storage_temp_threshold ?? ""}
                    onChange={(e) => setForm({ ...form, storage_temp_threshold: e.target.value })}
                    placeholder="-70 C"
                    data-testid="storage-temp-threshold-input"
                  />
                </div>
              )}
              {/* parking-lot #29 Phase 3A: optional barcode binding.
                  Leave blank, and the label sheet will print a synthesized
                  VLS-<id> placeholder for this item. Camera-driven binding
                  arrives in Phase 3B. */}
              <div className="col-span-2 space-y-1.5">
                <Label>Barcode (optional)</Label>
                <Input
                  value={form.barcode_value ?? ""}
                  onChange={(e) => setForm({ ...form, barcode_value: e.target.value })}
                  placeholder="Type or paste the barcode value (any Code 128 string)"
                  data-testid="barcode-value-input"
                />
                <p className="text-xs text-muted-foreground">
                  Bind this item to a printed barcode so scans decrement it directly. Leave blank to use the printed placeholder. Must be unique within this account.
                </p>
              </div>
              {/* B18: the manufacturer's GTIN, so a scan of the box's GS1 barcode (DataMatrix or GS1-128) finds this item. */}
              <div className="col-span-2 space-y-1.5">
                <Label htmlFor="item-gtin">Manufacturer GTIN (optional)</Label>
                <Input
                  id="item-gtin"
                  inputMode="numeric"
                  value={form.gtin ?? ""}
                  onChange={(e) => setForm({ ...form, gtin: e.target.value })}
                  onKeyDown={(e) => { insertGsOnCtrlBracket(e, (v) => setForm({ ...form, gtin: v })); }}
                  placeholder="Type the GTIN or scan the box"
                  className="font-mono"
                  data-testid="gtin-input"
                />
                {gtinCheck && !gtinCheck.ok ? (
                  <p className="text-xs font-medium text-red-700 dark:text-red-400" data-testid="gtin-error">{gtinCheck.reason}</p>
                ) : gtinCheck?.ok && gtinCheck.gtin !== gtinText ? (
                  <p className="text-xs text-muted-foreground" data-testid="gtin-normalized">Saved as GTIN {gtinCheck.gtin}.</p>
                ) : (
                  <p className="text-xs text-muted-foreground">The 14-digit number after (01) on the manufacturer's label. Scanning the box's barcode here keeps just the GTIN.</p>
                )}
              </div>
            </div>
          </div>

          {/* Group 2: Unit Configuration */}
          <div>
            <h4 className="text-sm font-semibold mb-3" style={{ color: "#01696F" }}>Unit Configuration</h4>
            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <Label>Order Unit</Label>
                <Select value={form.order_unit ?? "each"} onValueChange={(v) => setForm({ ...form, order_unit: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{ORDER_UNITS.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Usage Unit</Label>
                <Select value={form.usage_unit ?? "each"} onValueChange={(v) => setForm({ ...form, usage_unit: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{USAGE_UNITS.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Units per Order Unit</Label>
                <DecimalInput integer min={1} value={form.units_per_order_unit ?? 1} fallback={1} onChangeNumber={(n) => setForm({ ...form, units_per_order_unit: Math.max(1, n) })} data-testid="units-per-order-unit-input" />
              </div>
            </div>
            {/* 2026-06-09: Count unit + pack size. What you physically count
                when doing inventory. Defaults to order_unit when the lab
                hasn't picked anything specific. */}
            <div className="grid grid-cols-2 gap-3 mt-3">
              <div className="space-y-1.5">
                <Label>Count Unit</Label>
                <Select value={form.count_unit ?? form.order_unit ?? "each"} onValueChange={(v) => setForm({ ...form, count_unit: v })}>
                  <SelectTrigger data-testid="count-unit-select"><SelectValue /></SelectTrigger>
                  <SelectContent>{ORDER_UNITS.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}</SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">What you physically count on the shelf (each / box / case / pack / kit).</p>
              </div>
              <div className="space-y-1.5">
                <Label>Pack Size ({unitLabel(form.usage_unit ?? "each")} per {form.count_unit ?? form.order_unit ?? "each"})</Label>
                <DecimalInput
                  integer
                  min={1}
                  value={form.units_per_count_unit ?? 1}
                  fallback={1}
                  onChangeNumber={(n) => setForm({ ...form, units_per_count_unit: Math.max(1, n) })}
                  data-testid="pack-size-input"
                />
                <p className="text-xs text-muted-foreground">e.g. 100 tests in a box. Set to 1 if you count by the each.</p>
              </div>
            </div>
            {/* Unit cost: $ per usage unit. This single field powers valuation
                ($ on Hand), inventory turns, ABC stratification, and the
                estimated cost on every reorder PDF/Excel. The read-only
                Cost per Order Unit beside it derives unit_cost x units per
                order unit so the buyer sees what one box/case costs. */}
            <div className="grid grid-cols-2 gap-3 mt-3">
              <div className="space-y-1.5">
                <Label>Unit Cost (per {form.usage_unit ?? "each"})</Label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">$</span>
                  <DecimalInput
                    min={0}
                    step="0.01"
                    className="pl-6"
                    value={Number(form.unit_cost ?? 0)}
                    onChangeNumber={(n) => setForm({ ...form, unit_cost: n })}
                    fallback={0}
                    data-testid="unit-cost-input"
                  />
                </div>
                <p className="text-xs text-muted-foreground">Price per usage unit. Powers valuation, turns, ABC class, and order cost estimates.</p>
              </div>
              <div className="space-y-1.5">
                <Label>Cost per Order Unit</Label>
                <div className="h-9 flex items-center px-3 rounded-md border bg-muted/30 font-mono text-sm" data-testid="cost-per-order-unit">
                  {(form.unit_cost || 0) > 0
                    ? `$${((form.unit_cost || 0) * (form.units_per_order_unit || 1)).toFixed(2)}`
                    : <span className="text-muted-foreground">-</span>}
                </div>
                <p className="text-xs text-muted-foreground">Unit cost times units per {form.order_unit ?? "order unit"}. What one {form.order_unit ?? "order unit"} costs.</p>
              </div>
            </div>
          </div>

          {/* Group 3: Consumption & Ordering */}
          <div>
            <h4 className="text-sm font-semibold mb-3" style={{ color: "#01696F" }}>Consumption and Ordering</h4>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Burn Rate ({unitLabel(usageUnit)}/day)</Label>
                <DecimalInput value={form.burn_rate ?? 0} onChangeNumber={(n) => setForm({ ...form, burn_rate: n })} fallback={0} min={0} />
              </div>
              <div className="space-y-1.5">
                <Label>Lead Time (days)</Label>
                <DecimalInput integer min={0} value={form.lead_time_days ?? 5} fallback={0} onChangeNumber={(n) => setForm({ ...form, lead_time_days: Math.max(0, n) })} data-testid="lead-time-input" />
              </div>
              <div className="space-y-1.5">
                <Label>Safety Stock (days)</Label>
                <DecimalInput integer min={0} value={form.safety_stock_days ?? 3} fallback={0} onChangeNumber={(n) => setForm({ ...form, safety_stock_days: Math.max(0, n) })} data-testid="safety-stock-input" />
              </div>
              <div className="space-y-1.5">
                <Label>Desired Days of Stock</Label>
                <DecimalInput integer min={0} value={form.desired_days_of_stock ?? 30} fallback={0} onChangeNumber={(n) => setForm({ ...form, desired_days_of_stock: Math.max(0, n) })} data-testid="desired-days-input" />
              </div>
            </div>
            {/* B18: a typed minimum and maximum for this item at this location. Both set, they drive the reorder signal
                and the suggested order (up to the maximum) and the calculated par stays beside them as advice; both empty,
                the calculated par applies as before. */}
            <div className="grid grid-cols-2 gap-3 mt-3">
              <div className="space-y-1.5">
                <Label htmlFor="item-min-level">Minimum ({unitLabel(usageUnit)})</Label>
                <Input id="item-min-level" inputMode="numeric" placeholder="Calculated" value={levelText.min} onChange={(e) => setLevelText({ ...levelText, min: e.target.value })} data-testid="min-level-input" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="item-max-level">Maximum ({unitLabel(usageUnit)})</Label>
                <Input id="item-max-level" inputMode="numeric" placeholder="Calculated" value={levelText.max} onChange={(e) => setLevelText({ ...levelText, max: e.target.value })} data-testid="max-level-input" />
              </div>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">Optional. Type both to reorder at or below the minimum and order up to the maximum, in whole {unitLabel(usageUnit)}. Leave both empty to use the calculated par.</p>
            {!levelsCheck.ok && <p className="mt-1 text-xs font-medium text-red-700 dark:text-red-400" data-testid="levels-error">{levelsCheck.error}</p>}
            {(burnRate > 0 || previewLevels.source === "typed") && (
              <div className="mt-3 p-3 rounded-lg bg-muted/50 text-sm space-y-1" data-testid="levels-preview">
                {previewLevels.source === "typed" ? (
                  <>
                    <div>Reorder at or below: <strong>{previewLevels.reorderPoint} {unitLabel(usageUnit, previewLevels.reorderPoint)}</strong> (your minimum)</div>
                    <div>Order up to: <strong>{previewLevels.orderUpTo} {unitLabel(usageUnit, previewLevels.orderUpTo)}</strong> (your maximum)</div>
                    {burnRate > 0 && (
                      <div className="text-xs text-muted-foreground" data-testid="levels-calculated-advice">
                        Calculated from usage, for comparison: par {calcReorderPoint}, order-to {calcOrderToQty} {unitLabel(usageUnit, calcOrderToQty)}.
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <div>Par Level: <strong>{calcReorderPoint} {unitLabel(usageUnit, calcReorderPoint)}</strong></div>
                    <div>Order-to Quantity: <strong>{calcOrderToQty} {unitLabel(usageUnit, calcOrderToQty)}</strong></div>
                  </>
                )}
              </div>
            )}
            {/* Learned-burn advisor: suggests a burn rate from ACTUAL draw-down
                (consumption ledger) for THIS item over the trailing window.
                Advisory only — one-click Apply, never auto-overwrites. Shown only
                when editing an item that has real consumption in the window. */}
            {form.id != null && consumptionSummary?.per_item?.[String(form.id)] && consumptionSummary.per_item[String(form.id)].events >= 1 && (() => {
              const lb = consumptionSummary.per_item[String(form.id)];
              return (
                <div className="mt-3 p-3 rounded-lg border border-dashed text-sm" style={{ borderColor: "#01696F55" }} data-testid="learned-burn-advisor">
                  <div className="font-medium mb-1" style={{ color: "#01696F" }}>Learned Burn Advisor</div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs text-muted-foreground">
                      Suggested: <strong className="text-foreground" data-testid="learned-burn-value">{lb.learned_burn}</strong>/day from actual usage ({lb.events} event{lb.events === 1 ? "" : "s"}, last {consumptionSummary.window_days}d). Current: {form.burn_rate ?? 0}.
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => setForm({ ...form, burn_rate: lb.learned_burn })}
                      disabled={lb.learned_burn === (form.burn_rate ?? 0)}
                      data-testid="apply-learned-burn"
                    >
                      Apply
                    </Button>
                  </div>
                </div>
              );
            })()}
            {/* Safety-stock advisor: statistically-derived safety days
                (Z x CV x sqrt(lead time)) the director can compare against the
                flat value above and apply with one click. */}
            {leadTime > 0 && (
              <div className="mt-3 p-3 rounded-lg border border-dashed text-sm" style={{ borderColor: "#01696F55" }} data-testid="safety-stock-advisor">
                <div className="font-medium mb-2" style={{ color: "#01696F" }}>Safety Stock Advisor</div>
                <div className="grid grid-cols-2 gap-3 mb-2">
                  <div className="space-y-1">
                    <Label className="text-xs">Service Level</Label>
                    <Select value={serviceLevel} onValueChange={setServiceLevel}>
                      <SelectTrigger className="h-8" data-testid="service-level-select"><SelectValue /></SelectTrigger>
                      <SelectContent>{SERVICE_LEVELS.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Demand Variability</Label>
                    <Select value={variability} onValueChange={setVariability}>
                      <SelectTrigger className="h-8" data-testid="variability-select"><SelectValue /></SelectTrigger>
                      <SelectContent>{DEMAND_VARIABILITY.map((v) => <SelectItem key={v.value} value={v.value}>{v.label}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs text-muted-foreground">
                    Suggested: <strong className="text-foreground" data-testid="suggested-safety-days">{suggestedSafetyDays}</strong> day{suggestedSafetyDays === 1 ? "" : "s"} (Z x CV x &radic;lead). Current: {safetyDays}.
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => setForm({ ...form, safety_stock_days: suggestedSafetyDays })}
                    disabled={suggestedSafetyDays === safetyDays}
                    data-testid="apply-safety-days"
                    title="Replaces your Safety Stock (days) with the suggestion"
                  >
                    {/* BUG-020 (Sampson, 2026-10-09): a bare "Apply" read as "save my number", and clicking it
                        replaced the value the director had just typed with the suggestion. */}
                    Use {suggestedSafetyDays} day{suggestedSafetyDays === 1 ? "" : "s"}
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* Group 4: Standing Order */}
          <div>
            <h4 className="text-sm font-semibold mb-3" style={{ color: "#01696F" }}>Standing Order</h4>
            <div className="flex items-center gap-3 mb-3">
              <Switch
                checked={!!form.standing_order}
                onCheckedChange={(v) => setForm({ ...form, standing_order: v ? 1 : 0 })}
              />
              <Label className="cursor-pointer" onClick={() => setForm({ ...form, standing_order: form.standing_order ? 0 : 1 })}>
                This item has a standing order
              </Label>
            </div>
            {!!form.standing_order && (
              <div className="space-y-1.5">
                <Label>Next Review Date</Label>
                <Input type="date" value={form.standing_order_review_date ?? ""} onChange={(e) => setForm({ ...form, standing_order_review_date: e.target.value || null })} />
              </div>
            )}
          </div>

          {/* Group 5: Current Status */}
          <div>
            <h4 className="text-sm font-semibold mb-3" style={{ color: "#01696F" }}>Current Status</h4>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Quantity on Hand ({unitLabel(usageUnit)})</Label>
                <DecimalInput integer min={0} value={form.quantity_on_hand ?? 0} fallback={0} onChangeNumber={(n) => setForm({ ...form, quantity_on_hand: Math.max(0, n) })} data-testid="quantity-on-hand-input" />
              </div>
              <div className="space-y-1.5">
                <Label>Expiration Date</Label>
                <Input type="date" value={form.expiration_date ?? ""} onChange={(e) => setForm({ ...form, expiration_date: e.target.value || null })} />
              </div>
            </div>
            {/* On-order / in-transit. Inventory position (on hand + on order)
                drives the reorder decision, so an item already on a PO stops
                flagging Reorder Now and is not re-ordered. */}
            <div className="grid grid-cols-3 gap-3 mt-3">
              <div className="space-y-1.5">
                <Label>On Order ({unitLabel(usageUnit)})</Label>
                <DecimalInput min={0} fallback={0} value={Number(form.on_order_qty ?? 0)} onChangeNumber={(qty) => {
                  // Entering a quantity auto-stamps the order-placed date (today) and
                  // an expected arrival of placed + programmed lead time, both still
                  // editable. This is what lets the lab verify lead times later: the
                  // placed date is captured at order time, the received date at receipt.
                  const next: Partial<InventoryItem> = { ...form, on_order_qty: qty };
                  if (qty > 0 && !form.on_order_placed_date) {
                    const today = labTodayIso();
                    next.on_order_placed_date = today;
                    if (!form.on_order_expected_date) {
                      const lt = Number(form.lead_time_days) || 0;
                      next.on_order_expected_date = labDaysFromToday(lt);
                    }
                  }
                  setForm(next);
                }} data-testid="on-order-qty-input" />
                <p className="text-xs text-muted-foreground">On a PO, not yet received.</p>
              </div>
              <div className="space-y-1.5">
                <Label>Order Placed</Label>
                <Input type="date" value={form.on_order_placed_date ?? ""} onChange={(e) => setForm({ ...form, on_order_placed_date: e.target.value || null })} data-testid="on-order-placed-input" />
              </div>
              <div className="space-y-1.5">
                <Label>Expected Arrival</Label>
                <Input type="date" value={form.on_order_expected_date ?? ""} onChange={(e) => setForm({ ...form, on_order_expected_date: e.target.value || null })} data-testid="on-order-date-input" />
              </div>
            </div>
            {(form.on_order_qty || 0) > 0 && (
              <div className="mt-2 text-xs font-mono text-muted-foreground" data-testid="inventory-position-note">
                Inventory position: {((form.quantity_on_hand || 0) + (form.on_order_qty || 0)).toLocaleString()} {unitLabel(usageUnit, (form.quantity_on_hand || 0) + (form.on_order_qty || 0))} on hand plus on order
              </div>
            )}
          </div>

          {/* Group 6: Notes */}
          <div>
            <h4 className="text-sm font-semibold mb-3" style={{ color: "#01696F" }}>Notes</h4>
            <Input value={form.notes ?? ""} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Optional notes" />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button disabled={!form.item_name?.trim() || !levelsCheck.ok || (gtinCheck != null && !gtinCheck.ok) || departmentMissing} onClick={handleSubmit} style={{ backgroundColor: "#01696F" }}>
              {editItem ? "Save Changes" : "Add Item"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Main Page ────────────────────────────────────────────────────────────────

export default function VeritaStockInventoryPage() {
  const { user, isLoggedIn } = useAuth();
  const readOnly = useIsReadOnly("veritastock");
  // Counting, receiving and writing off stock is recording work, open to every
  // lab member (#84); readOnly still gates items, vendors and ordering.
  const canRecord = useCanRecord();
  const { toast } = useToast();
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  // parking-lot #29 Phase 3B: camera scanner modal state.
  const [scannerOpen, setScannerOpen] = useState(false);
  const [countWorkflowOpen, setCountWorkflowOpen] = useState(false);
  const [editItem, setEditItem] = useState<InventoryItem | null>(null);
  // B18: a new item started from a manufacturer's barcode whose GTIN no item has (GTIN, lot and expiry filled in).
  const [formPrefill, setFormPrefill] = useState<Partial<InventoryItem> | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<InventoryItem | null>(null);
  // Receive-against-PO dialog: target item + the quantity being received
  // (defaults to the full open on-order qty).
  const [receiveTarget, setReceiveTarget] = useState<InventoryItem | null>(null);
  const [receiveQty, setReceiveQty] = useState<number>(0);
  // Optional document link captured on receive (PO / packing slip / invoice).
  // URL pointer only, mirroring the dedicated Receiving page.
  const [receiveDocUrl, setReceiveDocUrl] = useState<string>("");
  // Lot # + expiration of the arriving stock; a different lot lands in its own row.
  const [receiveLot, setReceiveLot] = useState<string>("");
  const [receiveExp, setReceiveExp] = useState<string>("");
  // B18: scanning the box's GS1 barcode into the Lot box fills lot and expiry (never for a different product's GTIN).
  const [receiveScanNote, setReceiveScanNote] = useState<string | null>(null);
  useEffect(() => { setReceiveScanNote(null); }, [receiveTarget]);
  const fillReceiveFromScan = (value: string) => {
    if (!receiveTarget) return;
    const r = readScan(value);
    if (r.kind === "plain") return;
    if (r.kind === "error") { setReceiveScanNote(`Couldn't read that barcode: ${r.reason}`); return; }
    const g = r.data;
    if (g.gtin && receiveTarget.gtin && g.gtin !== receiveTarget.gtin) {
      setReceiveLot("");
      setReceiveScanNote(`This box is GTIN ${g.gtin}, not this item's GTIN ${receiveTarget.gtin}. Check the product before receiving.`);
      return;
    }
    setReceiveLot(g.lot ?? "");
    if (g.expiry) setReceiveExp(g.expiry);
    setReceiveScanNote(`Filled from the barcode: ${describeGs1(g)}.${g.gtin && !receiveTarget.gtin ? " This item has no GTIN yet; it can be added on the item's edit form." : ""}`);
  };
  // Write-off (waste capture) dialog: target item, qty, and reason code.
  const [writeOffTarget, setWriteOffTarget] = useState<InventoryItem | null>(null);
  const [writeOffQty, setWriteOffQty] = useState<number>(0);
  const [writeOffReason, setWriteOffReason] = useState<string>("expired");
  // Pfizer demo item 5: one-click removal of a whole expired lot (active step).
  const [expiredLotTarget, setExpiredLotTarget] = useState<InventoryItem | null>(null);
  // Lots dialog: shows a product's child lots (lot #, expiry, qty), oldest-first
  // (FEFO order). Fetched on demand from the lots endpoint.
  const [lotsTarget, setLotsTarget] = useState<InventoryItem | null>(null);
  const [lotsData, setLotsData] = useState<Array<{ id: number; lot_number: string | null; expiration_date: string | null; quantity: number }>>([]);
  const [lotsLoading, setLotsLoading] = useState(false);
  // Lot in-use / out-of-use log (St. Charles REQ-067): when each lot was put in use and taken out of use.
  // Kept apart from the lot rows (a lot row is removed when its stock reaches zero; the history stays).
  type LotUse = { id: number; lot_number: string | null; expiration_date: string | null; in_use_date: string; in_use_by_name: string | null; out_of_use_date: string | null; out_of_use_by_name: string | null; out_of_use_reason: string | null };
  const [lotUse, setLotUse] = useState<LotUse[]>([]);
  const [lotUseDate, setLotUseDate] = useState<string>(new Date().toLocaleDateString("en-CA"));
  const [lotUseReason, setLotUseReason] = useState<string>("finished");
  const [lotUseBusy, setLotUseBusy] = useState(false);
  const loadLotUse = async (itemId: number) => {
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/veritastock/items/${itemId}/lot-use`, { headers: authHeaders() });
      if (res.ok) { const d = await res.json(); setLotUse(Array.isArray(d.records) ? d.records : []); }
    } catch { /* leave as is */ }
  };
  const openLots = async (item: InventoryItem) => {
    setLotsTarget(item); setLotsData([]); setLotUse([]); setLotsLoading(true);
    setLotUseDate(new Date().toLocaleDateString("en-CA")); setLotUseReason("finished");
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/veritastock/items/${item.id}/lots`, { headers: authHeaders() });
      if (res.ok) { const d = await res.json(); setLotsData(Array.isArray(d.lots) ? d.lots : []); }
      await loadLotUse(item.id);
    } catch { /* leave empty */ } finally { setLotsLoading(false); }
  };
  const putLotInUse = async (lot: { lot_number: string | null; expiration_date: string | null }) => {
    if (!lotsTarget) return;
    setLotUseBusy(true);
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/veritastock/items/${lotsTarget.id}/lot-use`, {
        method: "POST", headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ lot_number: lot.lot_number, expiration_date: lot.expiration_date, in_use_date: lotUseDate }),
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); toast({ title: e.error || "Could not record the in-use date", variant: "destructive" }); return; }
      toast({ title: `Lot ${lot.lot_number || "(no lot #)"} in use from ${lotUseDate}` });
      await loadLotUse(lotsTarget.id);
    } finally { setLotUseBusy(false); }
  };
  const takeLotOutOfUse = async (rec: LotUse) => {
    if (!lotsTarget) return;
    setLotUseBusy(true);
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/veritastock/lot-use/${rec.id}`, {
        method: "PATCH", headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ out_of_use_date: lotUseDate, out_of_use_reason: lotUseReason }),
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); toast({ title: e.error || "Could not record the out-of-use date", variant: "destructive" }); return; }
      toast({ title: `Lot ${rec.lot_number || "(no lot #)"} out of use from ${lotUseDate}` });
      await loadLotUse(lotsTarget.id);
    } finally { setLotUseBusy(false); }
  };

  // Filters
  const [filterDept, setFilterDept] = useState("All");
  const [filterCat, setFilterCat] = useState("All");
  const [filterStatus, setFilterStatus] = useState("All");
  // Vendor filter requested by John (San Carlos) on 2026-05-21. Surfaces the
  // unique vendor list from the loaded items so the lab can scope the table
  // to one vendor and hand a vendor-specific list to the rep for ordering.
  const [filterVendor, setFilterVendor] = useState("All");
  // REQ-192 (Heywood 2026-12-17): a text search over the loaded list, so an item among hundreds is found without
  // scrolling. client/src/lib/stockSearch.ts is the rule. It narrows the table, its count and Export CSV (which
  // exports what the table shows); the reorder list and order documents don't read it.
  const [searchText, setSearchText] = useState("");

  // Sort - default: needs_reorder first, then days_remaining ascending
  const [sortField, setSortField] = useState<SortField>("days_remaining");
  const [sortDir, setSortDir] = useState<SortDir>("asc");

  // Per-user column visibility. Default to all-visible; hydrate from the
  // server-side ui_preferences blob on mount. Toggling persists immediately
  // so a refresh restores the user's view. Item Name and Actions are not
  // toggleable here (they are required for the table to be usable at all).
  const [hiddenColumns, setHiddenColumns] = useState<Set<ToggleableColumnKey>>(new Set());

  // Dept-scope toggle (PARKING_LOT #31, John / San Carlos ask 2026-05-21).
  // Persistent default scope: "lab-wide" or a specific department name.
  // When scope is a department, filterDept is initialized to that department
  // on page load so the user lands in their own workspace. Changing filterDept
  // mid-session does NOT change scope (transient override); changing scope via
  // the header selector DOES sync filterDept.
  const [scope, setScope] = useState<string>("lab-wide");

  useEffect(() => {
    if (!isLoggedIn) return;
    fetch(`${API_BASE}/api/account/ui-preferences`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : {}))
      .then((prefs: { veritastock_hidden_columns?: unknown; veritastock_scope?: unknown }) => {
        const hidden = (prefs && Array.isArray(prefs.veritastock_hidden_columns))
          ? prefs.veritastock_hidden_columns
          : [];
        setHiddenColumns(new Set(hidden));
        const savedScope = typeof prefs?.veritastock_scope === "string"
          ? prefs.veritastock_scope
          : "lab-wide";
        setScope(savedScope);
        // A saved department can be one the lab added (REQ-198). The stock deployment has no "Working in" list, so
        // there only a built-in name counts, as before.
        if (savedScope !== "lab-wide" && (DEPARTMENTS.includes(savedScope) || (savedScope.trim() !== "" && !isStockHost()))) {
          setFilterDept(savedScope);
        }
      })
      .catch(() => { /* default to all-visible / lab-wide on any failure */ });
  }, [isLoggedIn]);

  const persistHiddenColumns = useCallback((next: Set<ToggleableColumnKey>) => {
    fetch(`${API_BASE}/api/account/ui-preferences`, {
      method: "PATCH",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ veritastock_hidden_columns: Array.from(next) }),
    }).catch(() => { /* best-effort; local state already reflects the change */ });
  }, []);

  const persistScope = useCallback((newScope: string) => {
    fetch(`${API_BASE}/api/account/ui-preferences`, {
      method: "PATCH",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ veritastock_scope: newScope }),
    }).catch(() => { /* best-effort; local state already reflects the change */ });
  }, []);

  const handleScopeChange = useCallback((newScope: string) => {
    setScope(newScope);
    persistScope(newScope);
    // Sync filterDept so the table immediately reflects the new scope choice.
    if (newScope === "lab-wide") setFilterDept("All");
    else setFilterDept(newScope);
  }, [persistScope]);

  const toggleColumn = useCallback((key: ToggleableColumnKey) => {
    setHiddenColumns((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      persistHiddenColumns(next);
      return next;
    });
  }, [persistHiddenColumns]);

  const isColumnVisible = (key: ToggleableColumnKey): boolean => !hiddenColumns.has(key);

  const hasPlanAccess = user && ["annual", "professional", "lab", "complete", "veritamap", "veritascan", "veritacomp", "clinic", "waived", "community", "hospital", "large_hospital", "enterprise"].includes(user.plan);

  // Multi-Lab Tier 2 Phase 3.11b: lab-scope inventory reads/writes.
  const activeLabId = useActiveLabId();
  const inventoryListUrl = activeLabId
    ? `${API_BASE}/api/labs/${activeLabId}/inventory`
    : `${API_BASE}/api/inventory`;

  const loadItems = useCallback(async () => {
    try {
      const res = await fetch(inventoryListUrl, { headers: authHeaders() });
      if (res.ok) setItems(await res.json());
    } catch {} finally { setLoading(false); }
  }, [inventoryListUrl]);

  useEffect(() => {
    if (isLoggedIn && hasPlanAccess) loadItems();
    else setLoading(false);
  }, [isLoggedIn, hasPlanAccess, loadItems]);

  // Incoming transfers awaiting acceptance at the ACTIVE location. The Accept /
  // Reject panel lives on the Enterprise view, which is easy to miss, so we
  // surface a live count as a toolbar badge + banner here on the main page.
  // Counts distinct pending batches (shipments), matching the Enterprise panel.
  const [incomingCount, setIncomingCount] = useState(0);
  useEffect(() => {
    if (!isLoggedIn || !hasPlanAccess || !activeLabId) { setIncomingCount(0); return; }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/veritastock/transfers/incoming`, { headers: authHeaders() });
        if (!res.ok) return;
        const d = await res.json();
        // Active-location-scoped: the main-page badge/banner counts ONLY
        // shipments bound for the currently-selected location (server
        // active_count), not the whole enterprise group. A transfer waiting at
        // another location lives on the Enterprise page, not here. Fall back to
        // the client-side batch count only if the server hasn't shipped
        // active_count yet (deploy-window safety).
        let count: number;
        if (typeof d?.active_count === "number") {
          count = d.active_count;
        } else {
          const rows = Array.isArray(d?.incoming) ? d.incoming : [];
          count = new Set(rows.map((r: any) => r.batch_id ?? r.id)).size;
        }
        if (!cancelled) setIncomingCount(count);
      } catch { /* network error: leave prior count */ }
    })();
    return () => { cancelled = true; };
  }, [isLoggedIn, hasPlanAccess, activeLabId]);

  // Consumption summary (Keystone Layer 2, Phase 2): actual draw-down for the
  // active location over a trailing window (type is module-scoped above). Drives
  // the "actual vs estimated" turns / days-on-hand label and the per-item
  // learned-burn advisor. Refetched when the item list reloads so a fresh
  // write-off/adjust updates it.
  const [consumptionSummary, setConsumptionSummary] = useState<ConsumptionSummary | null>(null);
  useEffect(() => {
    if (!isLoggedIn || !hasPlanAccess || !activeLabId) { setConsumptionSummary(null); return; }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/veritastock/consumption-summary`, { headers: authHeaders() });
        if (!res.ok) return;
        const d = await res.json();
        if (!cancelled) setConsumptionSummary(d);
      } catch { /* leave prior summary */ }
    })();
    return () => { cancelled = true; };
  }, [isLoggedIn, hasPlanAccess, activeLabId, items.length]);

  // Expired-but-still-on-shelf alert across EVERY location in the enterprise.
  // Items past their expiration date that still have quantity on hand should
  // have been pulled; this surfaces them cross-location, grouped by product, so
  // the user sees "Product X is expired on the shelf at ED, Clinic, Inpatient".
  interface ExpiredProduct { item_name: string; total_qty: number; total_value: number; locations: Array<{ lab_id: number; location_name: string | null; lot_number: string | null; expiration_date: string | null; quantity_on_hand: number; usage_unit: string | null }>; }
  const [expiredProducts, setExpiredProducts] = useState<ExpiredProduct[]>([]);
  const [expiredCount, setExpiredCount] = useState(0);
  const [expiredValue, setExpiredValue] = useState(0);
  const reloadExpired = useCallback(async () => {
    if (!isLoggedIn || !hasPlanAccess || !activeLabId) { setExpiredProducts([]); setExpiredCount(0); setExpiredValue(0); return; }
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/veritastock/expired-on-shelf`, { headers: authHeaders() });
      if (!res.ok) return;
      const d = await res.json();
      setExpiredProducts(Array.isArray(d?.products) ? d.products : []);
      setExpiredCount(Number(d?.total) || 0);
      setExpiredValue(Number(d?.totalValue) || 0);
    } catch { /* network error: leave prior */ }
  }, [isLoggedIn, hasPlanAccess, activeLabId]);
  useEffect(() => { reloadExpired(); }, [reloadExpired]);

  const handleSave = async (data: Partial<InventoryItem>) => {
    const isEdit = !!editItem;
    const url = isEdit ? `${API_BASE}/api/inventory/${editItem!.id}` : inventoryListUrl;
    const method = isEdit ? "PUT" : "POST";
    try {
      const res = await fetch(url, {
        method,
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (res.ok) {
        toast({ title: isEdit ? "Item updated" : "Item added" });
        setShowForm(false);
        setEditItem(null);
        setFormPrefill(null);
        loadItems();
      } else {
        const err = await res.json();
        toast({ title: "Error", description: err.error, variant: "destructive" });
      }
    } catch {
      toast({ title: "Error", description: "Failed to save item", variant: "destructive" });
    }
  };

  // ── Order-Now document generation ─────────────────────────────────────────
  // Both handlers POST to the server's reorder-list endpoint. The PDF flow
  // returns a one-time token that downloadPdfToken fetches through an anchor
  // download at /api/pdf/:token (no blob URL, no popup). The Excel flow streams
  // the xlsx inline because purchasing edits the file before sending and
  // the binary blob is exactly what they need to save.
  const [generatingOrderDoc, setGeneratingOrderDoc] = useState<null | "pdf" | "excel" | "labels" | "count" | "intacct">(null);
  // Build the reorder URL with current client-side filters as query params
  // so the generated document only includes items the user can currently
  // see in the table. Status filter is intentionally omitted -- the reorder
  // endpoint already filters to items where needs_reorder=true, so passing
  // an additional Status filter would either narrow further (e.g. "Expiring
  // Soon" intersected with reorder list) or duplicate the implicit filter.
  // Vendor is the most-requested scoping per John (San Carlos) 2026-05-21.
  const buildReorderUrl = useCallback((kind: "pdf" | "excel" | "intacct-csv") => {
    const base = activeLabId
      ? `${API_BASE}/api/labs/${activeLabId}/inventory/reorder-list/${kind}`
      : `${API_BASE}/api/inventory/reorder-list/${kind}`;
    const params = new URLSearchParams();
    if (filterDept !== "All") params.set("department", filterDept);
    if (filterCat !== "All") params.set("category", filterCat);
    if (filterVendor !== "All") params.set("vendor", filterVendor);
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
  }, [activeLabId, filterDept, filterCat, filterVendor]);

  // Label hint so the user can see what scope the button will produce.
  const activeFilterLabels = useMemo(() => {
    const parts: string[] = [];
    if (filterVendor !== "All") parts.push(filterVendor);
    if (filterDept !== "All") parts.push(filterDept);
    if (filterCat !== "All") parts.push(filterCat);
    return parts;
  }, [filterDept, filterCat, filterVendor]);

  // Item 3 (John, San Carlos 2026-06-23): before generating an order document,
  // warn if any item that would land on it already has an open order placed
  // (on_order_qty > 0). Mirrors the same dept/cat/vendor scoping the reorder
  // endpoint applies, so the warning matches exactly what the PDF/XLSX include.
  // Returns true to proceed, false to abort.
  const confirmNoDuplicateOrder = useCallback((): boolean => {
    const inScope = (i: InventoryItem) =>
      (filterDept === "All" || i.department === filterDept) &&
      (filterCat === "All" || i.category === filterCat) &&
      (filterVendor === "All" || (i.vendor || "") === filterVendor);
    const alreadyOpen = items.filter(
      (i) => i.needs_reorder && inScope(i) && (i.on_order_qty || 0) > 0,
    );
    if (alreadyOpen.length === 0) return true;
    const lines = alreadyOpen
      .slice(0, 12)
      .map((i) => {
        const placed = i.on_order_placed_date ? ` (placed ${i.on_order_placed_date})` : "";
        return `• ${i.item_name}: ${(i.on_order_qty || 0).toLocaleString()} on order${placed}`;
      })
      .join("\n");
    const more = alreadyOpen.length > 12 ? `\n…and ${alreadyOpen.length - 12} more` : "";
    const n = alreadyOpen.length;
    return window.confirm(
      `${n} item${n === 1 ? "" : "s"} on this order already ha${n === 1 ? "s" : "ve"} an open order:\n\n${lines}${more}\n\nPlacing another order may duplicate it. Generate anyway?`,
    );
  }, [items, filterDept, filterCat, filterVendor]);

  const generateOrderPdf = async () => {
    if (!confirmNoDuplicateOrder()) return;
    setGeneratingOrderDoc("pdf");
    try {
      const res = await fetch(buildReorderUrl("pdf"), { method: "POST", headers: authHeaders() });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: "Could not generate PDF", description: err.error || `HTTP ${res.status}`, variant: "destructive" });
        return;
      }
      const { token, totalCount } = await res.json();
      // Anchor download via the token endpoint: no popup to block and no
      // about:blank tab for the Acrobat extension to orphan (parking lot #63).
      downloadPdfToken(token, `VeritaStock_Order_${labTodayIso()}.pdf`);
      toast({
        title: totalCount === 0 ? "PDF generated (no items due)" : `Order PDF generated for ${totalCount} item${totalCount === 1 ? "" : "s"}`,
        description: "Review and sign the PDF before sending to vendors.",
      });
    } catch {
      toast({ title: "Could not generate PDF", description: "Network error", variant: "destructive" });
    } finally {
      setGeneratingOrderDoc(null);
    }
  };

  const generateOrderExcel = async () => {
    if (!confirmNoDuplicateOrder()) return;
    setGeneratingOrderDoc("excel");
    try {
      const res = await fetch(buildReorderUrl("excel"), { method: "POST", headers: authHeaders() });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: "Could not generate Excel", description: err.error || `HTTP ${res.status}`, variant: "destructive" });
        return;
      }
      const blob = await res.blob();
      // Use the server's Content-Disposition filename so filter-scoped
      // downloads land with names like "VeritaStock_Reorder_fisher_2026-05-21.xlsx"
      // instead of a hardcoded generic name. Falls back to a sensible
      // default if the header is missing for any reason.
      const cd = res.headers.get("Content-Disposition") || "";
      const m = cd.match(/filename="?([^";]+)"?/i);
      const datestamp = labTodayIso();
      const filename = m?.[1] || `VeritaStock_Reorder_${datestamp}.xlsx`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast({ title: "Order workbook downloaded", description: "Confirmed Qty + Notes columns are unlocked for purchasing." });
    } catch {
      toast({ title: "Could not generate Excel", description: "Network error", variant: "destructive" });
    } finally {
      setGeneratingOrderDoc(null);
    }
  };

  // ── Count History (prior counts + true burn) ─────────────────────────────
  const [countHistoryOpen, setCountHistoryOpen] = useState(false);
  const [countHistory, setCountHistory] = useState<any | null>(null);
  const [countHistoryLoading, setCountHistoryLoading] = useState(false);
  const countHistoryUrl = (suffix = "") => activeLabId
    ? `${API_BASE}/api/labs/${activeLabId}/inventory/count-history${suffix}`
    : `${API_BASE}/api/inventory/count-history${suffix}`;
  useEffect(() => {
    if (!countHistoryOpen) return;
    setCountHistoryLoading(true);
    fetch(countHistoryUrl("?days=365"), { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((d) => setCountHistory(d))
      .catch(() => setCountHistory({ items: [] }))
      .finally(() => setCountHistoryLoading(false));
  }, [countHistoryOpen, activeLabId]);
  const downloadCountHistoryXlsx = async () => {
    try {
      const res = await fetch(countHistoryUrl("/xlsx"), { method: "POST", headers: authHeaders() });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: "Could not generate workbook", description: err.error || `HTTP ${res.status}`, variant: "destructive" });
        return;
      }
      const { token } = await res.json();
      downloadPdfToken(token, `VeritaStock_Count_History_${labTodayIso()}.xlsx`);
    } catch {
      toast({ title: "Could not generate workbook", description: "Network error", variant: "destructive" });
    }
  };
  // Flattened count rows (one per count event) for the on-screen table.
  const countHistoryRows = useMemo(() => {
    const out: any[] = [];
    for (const it of (countHistory?.items ?? [])) {
      for (const c of (it.counts ?? [])) {
        out.push({ item_name: it.item_name, count_unit: it.count_unit, true_burn: it.true_burn_per_day_count_unit, ...c });
      }
    }
    return out;
  }, [countHistory]);

  // ── Wastage and Losses report ────────────────────────────────────────────
  // Everything written off (expired / damaged / recalled / lost), grouped by
  // item and ranked by dollars lost. Reads the owner-scoped waste-report
  // endpoint; PDF and Excel exports come back as a token the same way Count
  // History and the Order documents do.
  const [wasteOpen, setWasteOpen] = useState(false);
  const [wasteReport, setWasteReport] = useState<any | null>(null);
  const [wasteLoading, setWasteLoading] = useState(false);
  const [wasteSince, setWasteSince] = useState<string>("");
  const [wasteUntil, setWasteUntil] = useState<string>("");
  const [wasteReason, setWasteReason] = useState<string>("all");
  const [wasteExporting, setWasteExporting] = useState<null | "pdf" | "xlsx">(null);
  // Build the waste-report URL the same way the reorder documents do: a single
  // `${kind}` path segment plus a `?${qs}` query, so the lab-scoped write-route
  // guard can statically match it to the server route (two adjacent `${...}`
  // segments collapse to an unmatchable `:p:p`).
  const wasteUrl = useCallback((kind: "" | "pdf" | "xlsx") => {
    const base = `${API_BASE}/api/labs/${activeLabId}/veritastock/waste-report${kind ? `/${kind}` : ""}`;
    const params = new URLSearchParams();
    if (wasteSince) params.set("since", wasteSince);
    if (wasteUntil) params.set("until", wasteUntil);
    if (wasteReason && wasteReason !== "all") params.set("reason", wasteReason);
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
  }, [activeLabId, wasteSince, wasteUntil, wasteReason]);
  useEffect(() => {
    if (!wasteOpen || !activeLabId) return;
    setWasteLoading(true);
    fetch(wasteUrl(""), { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setWasteReport(d))
      .catch(() => setWasteReport(null))
      .finally(() => setWasteLoading(false));
  }, [wasteOpen, activeLabId, wasteUrl]);
  const downloadWaste = async (kind: "pdf" | "xlsx") => {
    if (!activeLabId) return;
    setWasteExporting(kind);
    try {
      const res = await fetch(wasteUrl(kind), { method: "POST", headers: authHeaders() });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: `Could not generate ${kind === "pdf" ? "PDF" : "workbook"}`, description: err.error || `HTTP ${res.status}`, variant: "destructive" });
        return;
      }
      const { token } = await res.json();
      downloadPdfToken(token, `VeritaStock_Waste_${labTodayIso()}.${kind}`);
    } catch {
      toast({ title: "Export failed", description: "Network error", variant: "destructive" });
    } finally {
      setWasteExporting(null);
    }
  };
  const wasteMoney = (n: number) => (Number(n) || 0).toLocaleString("en-US", { style: "currency", currency: "USD" });
  const WASTE_REASON_COLOR: Record<string, string> = { Expired: "#d97706", Damaged: "#2563eb", Recalled: "#dc2626", Lost: "#6b7280" };
  const WASTE_REASON_PILL: Record<string, string> = {
    Expired: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
    Damaged: "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300",
    Recalled: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
    Lost: "bg-muted text-muted-foreground",
  };

  // ── Mobile / desktop view toggle ─────────────────────────────────────────
  // The inventory table hides Department/Vendor/Barcode below md/lg/xl to fit a
  // phone, so a counter on a phone loses columns (San Carlos). "Desktop view"
  // un-hides every column and lets the table scroll sideways, so the phone shows
  // the full grid. Persisted so the choice sticks across visits.
  const [viewMode, setViewMode] = useState<"mobile" | "desktop">(() => {
    try { return localStorage.getItem("veritastock_view_mode") === "desktop" ? "desktop" : "mobile"; } catch { return "mobile"; }
  });
  const forceDesktop = viewMode === "desktop";
  const respCol = (bp: "md" | "lg" | "xl") => (forceDesktop ? "" : `hidden ${bp}:table-cell`);
  const toggleViewMode = () => setViewMode((m) => {
    const next = m === "desktop" ? "mobile" : "desktop";
    try { localStorage.setItem("veritastock_view_mode", next); } catch {}
    return next;
  });

  // ── Export for Sage Intacct ──────────────────────────────────────────────
  // A config-driven CSV off the current reorder list that matches the customer's
  // Sage Intacct "Purchasing transactions" import template. The mapping (exact
  // headers, vendor IDs, transaction definition, GL + dimensions) is stored
  // per-location, so the controller uploads the file under Company > Setup >
  // Import Data and Intacct creates the requisition without re-keying lines.
  interface IntacctCol { header: string; source: string }
  interface IntacctConfig {
    transaction_definition?: string; gl_account?: string; date_format?: string;
    dimensions?: Record<string, string>; template_columns?: IntacctCol[];
  }
  interface IntacctVendorRow { id: number; name: string; intacct_vendor_id: string | null }
  const [intacctConfigured, setIntacctConfigured] = useState(false);
  const [intacctVendorRows, setIntacctVendorRows] = useState<IntacctVendorRow[]>([]);
  const [intacctSetupOpen, setIntacctSetupOpen] = useState(false);
  const [intacctPreflight, setIntacctPreflight] = useState<string[] | null>(null);
  const [savingIntacct, setSavingIntacct] = useState(false);
  // Editable setup-form state (reset from the saved config when the dialog opens).
  const [fTxnDef, setFTxnDef] = useState("");
  const [fGl, setFGl] = useState("");
  const [fDateFmt, setFDateFmt] = useState("MM/DD/YYYY");
  const [fDims, setFDims] = useState<{ key: string; value: string }[]>([]);
  const [fCols, setFCols] = useState<IntacctCol[]>([]);
  const [fVendorIds, setFVendorIds] = useState<Record<number, string>>({});

  const STARTER_COLS: IntacctCol[] = [
    { header: "Vendor ID", source: "vendor_id" },
    { header: "Transaction Definition", source: "transaction_definition" },
    { header: "Transaction Date", source: "transaction_date" },
    { header: "GL Account", source: "gl_account" },
    { header: "Location ID", source: "dimension:location_id" },
    { header: "Item Description", source: "item_name" },
    { header: "Quantity", source: "order_qty" },
    { header: "Unit Price", source: "unit_cost" },
  ];
  const INTACCT_SOURCES: { value: string; label: string }[] = [
    { value: "vendor_id", label: "Vendor ID (Intacct)" },
    { value: "vendor_name", label: "Vendor name" },
    { value: "transaction_definition", label: "Transaction definition" },
    { value: "transaction_date", label: "Transaction date" },
    { value: "gl_account", label: "GL account" },
    { value: "item_name", label: "Item name / description" },
    { value: "catalog_number", label: "Catalog number" },
    { value: "intacct_item_id", label: "Item ID (Intacct)" },
    { value: "order_qty", label: "Order quantity (order units)" },
    { value: "quantity_usage", label: "Quantity (usage units)" },
    { value: "unit_cost", label: "Unit cost" },
    { value: "extended_cost", label: "Extended cost" },
    { value: "order_unit", label: "Order unit" },
    { value: "usage_unit", label: "Usage unit" },
    { value: "dimension:location_id", label: "Dimension: Location ID" },
    { value: "dimension:department_id", label: "Dimension: Department ID" },
  ];

  const intacctConfigUrl = activeLabId
    ? `${API_BASE}/api/labs/${activeLabId}/veritastock/intacct-config`
    : null;

  const loadIntacctConfig = useCallback(async () => {
    if (!intacctConfigUrl) return;
    try {
      const res = await fetch(intacctConfigUrl, { headers: authHeaders() });
      if (!res.ok) return;
      const d = await res.json();
      setIntacctConfigured(!!d.configured);
      setIntacctVendorRows(Array.isArray(d.vendors) ? d.vendors : []);
    } catch { /* leave defaults */ }
  }, [intacctConfigUrl]);
  useEffect(() => {
    if (!isLoggedIn || !hasPlanAccess || !activeLabId) return;
    loadIntacctConfig();
  }, [isLoggedIn, hasPlanAccess, activeLabId, loadIntacctConfig]);

  const openIntacctSetup = useCallback(async () => {
    if (!intacctConfigUrl) return;
    // Pull the current saved config + vendor list to seed the form.
    let cfg: IntacctConfig = {};
    let vendors: IntacctVendorRow[] = intacctVendorRows;
    try {
      const res = await fetch(intacctConfigUrl, { headers: authHeaders() });
      if (res.ok) { const d = await res.json(); cfg = d.config || {}; vendors = Array.isArray(d.vendors) ? d.vendors : []; }
    } catch { /* seed from defaults */ }
    setIntacctVendorRows(vendors);
    setFTxnDef(cfg.transaction_definition || "");
    setFGl(cfg.gl_account || "");
    setFDateFmt(cfg.date_format || "MM/DD/YYYY");
    setFDims(cfg.dimensions ? Object.entries(cfg.dimensions).map(([key, value]) => ({ key, value: String(value) })) : [{ key: "location_id", value: "" }]);
    setFCols(cfg.template_columns && cfg.template_columns.length ? cfg.template_columns.map(c => ({ ...c })) : STARTER_COLS.map(c => ({ ...c })));
    const vmap: Record<number, string> = {};
    for (const v of vendors) vmap[v.id] = v.intacct_vendor_id || "";
    setFVendorIds(vmap);
    setIntacctSetupOpen(true);
  }, [intacctConfigUrl, intacctVendorRows]);

  const saveIntacctSetup = async () => {
    if (!intacctConfigUrl) return;
    setSavingIntacct(true);
    try {
      const dimensions: Record<string, string> = {};
      for (const d of fDims) { if (d.key.trim()) dimensions[d.key.trim()] = d.value; }
      const template_columns = fCols.filter(c => c.header.trim() && c.source).map(c => ({ header: c.header, source: c.source }));
      const config: IntacctConfig = { transaction_definition: fTxnDef.trim(), gl_account: fGl.trim(), date_format: fDateFmt, dimensions, template_columns };
      const res = await fetch(intacctConfigUrl, {
        method: "PUT",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ config, vendor_ids: fVendorIds }),
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); toast({ title: "Could not save Sage Intacct setup", description: e.error || `HTTP ${res.status}`, variant: "destructive" }); return; }
      setIntacctSetupOpen(false);
      await loadIntacctConfig();
      toast({ title: "Sage Intacct export configured", description: "Use “Export for Sage Intacct” to download the purchasing CSV." });
    } catch {
      toast({ title: "Could not save Sage Intacct setup", description: "Network error", variant: "destructive" });
    } finally {
      setSavingIntacct(false);
    }
  };

  const generateIntacctCsv = async () => {
    if (!activeLabId) return;
    if (!intacctConfigured) { openIntacctSetup(); return; }
    if (!confirmNoDuplicateOrder()) return;
    setGeneratingOrderDoc("intacct");
    try {
      const res = await fetch(buildReorderUrl("intacct-csv"), { method: "POST", headers: authHeaders() });
      if (res.status === 409) {
        const body = await res.json().catch(() => ({}));
        setIntacctPreflight(Array.isArray(body.missing) && body.missing.length ? body.missing : ["The export is not ready. Open Sage Intacct setup and complete the required fields."]);
        return;
      }
      if (!res.ok) { const e = await res.json().catch(() => ({})); toast({ title: "Could not export CSV", description: e.error || `HTTP ${res.status}`, variant: "destructive" }); return; }
      const blob = await res.blob();
      const cd = res.headers.get("Content-Disposition") || "";
      const m = cd.match(/filename="?([^";]+)"?/i);
      const datestamp = labTodayIso();
      const filename = m?.[1] || `SageIntacct_Purchasing_${datestamp}.csv`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      toast({ title: "Sage Intacct CSV downloaded", description: "Upload under Company > Setup > Import Data to create the purchasing transaction." });
    } catch {
      toast({ title: "Could not export CSV", description: "Network error", variant: "destructive" });
    } finally {
      setGeneratingOrderDoc(null);
    }
  };

  // parking-lot #29 Phase 3A: generate the Avery 5160 barcode label
  // sheet for EVERY inventory item in scope. Each item gets one barcode
  // label: its bound barcode_value, or a synthesized VLS-<id> code when
  // the item has not been bound yet, so a freshly added item still prints
  // a scannable label. This is the print-barcodes action, not an
  // only-the-unbound action.
  const [printingLabelId, setPrintingLabelId] = useState<number | null>(null);
  // Print a SINGLE item's Code 128 barcode label, using the same Avery 5160
  // endpoint as the full sheet but scoped to one item id (the backend already
  // accepts { itemIds }). Lets a lab label a freshly added item without
  // printing the whole sheet.
  const printItemLabel = async (item: InventoryItem) => {
    setPrintingLabelId(item.id);
    try {
      const url = activeLabId
        ? `${API_BASE}/api/labs/${activeLabId}/inventory/labels/pdf`
        : `${API_BASE}/api/inventory/labels/pdf`;
      const res = await fetch(url, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ itemIds: [item.id] }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: "Could not generate label", description: err.error || `HTTP ${res.status}`, variant: "destructive" });
        return;
      }
      const { token } = await res.json();
      downloadPdfToken(token, `VeritaStock_Label_${String(item.item_name || item.id).replace(/[^\w.-]+/g, "_")}.pdf`);
      toast({ title: `Barcode label for ${item.item_name}`, description: "Print on Avery 5160 label stock (30 per sheet)." });
    } catch {
      toast({ title: "Could not generate label", description: "Network error", variant: "destructive" });
    } finally {
      setPrintingLabelId(null);
    }
  };

  const generateLabelsPdf = async () => {
    setGeneratingOrderDoc("labels");
    try {
      // Lab-scoped URL when activeLabId is known. The legacy
      // /api/inventory/labels/pdf endpoint queries by account_id and misses
      // items added under seat users; the lab-scoped endpoint queries by
      // lab_id and is the correct behavior for any multi-lab account.
      const url = activeLabId
        ? `${API_BASE}/api/labs/${activeLabId}/inventory/labels/pdf`
        : `${API_BASE}/api/inventory/labels/pdf`;
      const res = await fetch(url, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: "Could not generate labels", description: err.error || `HTTP ${res.status}`, variant: "destructive" });
        return;
      }
      const { token, totalCount } = await res.json();
      downloadPdfToken(token, `VeritaStock_Labels_${labTodayIso()}.pdf`);
      toast({
        title: `Label sheet generated for ${totalCount} item${totalCount === 1 ? "" : "s"}`,
        description: "Print on Avery 5160 label stock (30 labels per sheet).",
      });
    } catch {
      toast({ title: "Could not generate labels", description: "Network error", variant: "destructive" });
    } finally {
      setGeneratingOrderDoc(null);
    }
  };

  // Generate the Inventory Count workbook for the periodic physical
  // inventory. Same filter scoping as Order PDF/XLSX (department,
  // category, vendor). Streamed inline as an xlsx, not token-based,
  // because the counter edits the file once they get it.
  const generateCountSheet = async () => {
    setGeneratingOrderDoc("count");
    try {
      const base = activeLabId
        ? `${API_BASE}/api/labs/${activeLabId}/inventory/count-sheet/excel`
        : `${API_BASE}/api/inventory/count-sheet/excel`;
      const params = new URLSearchParams();
      if (filterDept !== "All") params.set("department", filterDept);
      if (filterCat !== "All") params.set("category", filterCat);
      if (filterVendor !== "All") params.set("vendor", filterVendor);
      const qs = params.toString();
      const url = qs ? `${base}?${qs}` : base;
      const res = await fetch(url, { method: "POST", headers: authHeaders() });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: "Could not generate count sheet", description: err.error || `HTTP ${res.status}`, variant: "destructive" });
        return;
      }
      const blob = await res.blob();
      const cd = res.headers.get("Content-Disposition") || "";
      const m = cd.match(/filename="?([^";]+)"?/i);
      const datestamp = labTodayIso();
      const filename = m?.[1] || `VeritaStock_Count_${datestamp}.xlsx`;
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objectUrl);
      toast({ title: "Inventory Count workbook downloaded", description: "Counted Qty, Counted By, Count Date, and Notes columns are unlocked." });
    } catch {
      toast({ title: "Could not generate count sheet", description: "Network error", variant: "destructive" });
    } finally {
      setGeneratingOrderDoc(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      const res = await fetch(`${API_BASE}/api/inventory/${deleteTarget.id}`, { method: "DELETE", headers: authHeaders() });
      if (res.ok) {
        toast({ title: "Item deleted" });
        loadItems();
      }
    } catch {
      toast({ title: "Error", description: "Failed to delete item", variant: "destructive" });
    }
    setDeleteTarget(null);
  };

  // Receive inbound stock against an open PO. Posts to the dedicated /receive
  // endpoint (NOT a partial PUT, which would full-replace and zero on-hand).
  // The server moves the received qty from on-order into on-hand.
  const handleReceive = async () => {
    if (!receiveTarget) return;
    try {
      const res = await fetch(`${API_BASE}/api/inventory/${receiveTarget.id}/receive`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          received_qty: receiveQty,
          document_url: receiveDocUrl.trim() || undefined,
          received_lot_number: receiveLot.trim() || undefined,
          received_expiration_date: receiveExp.trim() || undefined,
        }),
      });
      if (res.ok) {
        const d = await res.json().catch(() => ({}));
        toast({
          title: "Stock received",
          description: d?.split_lot
            ? `${receiveQty} ${unitLabel(receiveTarget.usage_unit, receiveQty)} stored as a new lot of ${receiveTarget.item_name}`
            : `${receiveQty} ${unitLabel(receiveTarget.usage_unit, receiveQty)} moved into on-hand`,
        });
        loadItems();
        reloadExpired();
      } else {
        const err = await res.json();
        toast({ title: "Error", description: err.error, variant: "destructive" });
      }
    } catch {
      toast({ title: "Error", description: "Failed to receive stock", variant: "destructive" });
    }
    setReceiveTarget(null);
    setReceiveDocUrl(""); setReceiveLot(""); setReceiveExp("");
  };

  // Write off (waste capture). Posts to the dedicated /write-off endpoint, which
  // decrements on-hand, prices the loss, logs the event, and rolls the dollars
  // into this month's waste total. Reason defaults to Expired.
  const handleWriteOff = async () => {
    if (!writeOffTarget) return;
    try {
      const res = await fetch(`${API_BASE}/api/inventory/${writeOffTarget.id}/write-off`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ qty: writeOffQty, reason_code: writeOffReason }),
      });
      if (res.ok) {
        const data = await res.json();
        const v = data?.write_off?.waste_value || 0;
        toast({ title: "Written off", description: `${writeOffQty} ${unitLabel(writeOffTarget.usage_unit, writeOffQty)} (${writeOffReason}), $${v.toFixed(2)} recorded as waste` });
        loadItems();
        reloadExpired(); // pulling expired stock should clear it from the alert
      } else {
        const err = await res.json();
        toast({ title: "Error", description: err.error, variant: "destructive" });
      }
    } catch {
      toast({ title: "Error", description: "Failed to write off", variant: "destructive" });
    }
    setWriteOffTarget(null);
  };

  // Pfizer demo item 5: removing an expired lot off the shelf is an explicit
  // active step. A lot is "expired" when its expiration date has passed and it
  // still has stock on hand. handleWriteOffExpiredLot writes off the ENTIRE
  // remaining quantity in one click (reason = expired) via the same endpoint.
  const stockTodayStr = labTodayIso();
  const isLotExpired = (it: InventoryItem) =>
    !!it.expiration_date && it.expiration_date < stockTodayStr && (it.quantity_on_hand || 0) > 0;
  const STORAGE_TEMP_LABEL: Record<string, string> = {
    room: "Room temp", refrigerated: "Refrigerated", frozen: "Frozen", deep_frozen: "Deep frozen",
  };
  const storageTempLabel = (it: InventoryItem) => {
    if (!it.storage_temp) return "";
    const base = STORAGE_TEMP_LABEL[it.storage_temp] || it.storage_temp;
    return it.storage_temp === "deep_frozen" && it.storage_temp_threshold
      ? `${base} (${it.storage_temp_threshold})` : base;
  };
  const handleWriteOffExpiredLot = async () => {
    const it = expiredLotTarget;
    if (!it) return;
    try {
      const res = await fetch(`${API_BASE}/api/inventory/${it.id}/write-off`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ qty: it.quantity_on_hand, reason_code: "expired", note: "Expired lot removed from shelf" }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: "Could not remove lot", description: err.error || `HTTP ${res.status}`, variant: "destructive" });
        return;
      }
      const data = await res.json();
      const v = data?.write_off?.waste_value ?? (it.quantity_on_hand || 0) * (it.unit_cost || 0);
      toast({ title: "Expired lot removed", description: `${it.quantity_on_hand} ${unitLabel(it.usage_unit, it.quantity_on_hand)} of ${it.item_name}${it.lot_number ? ` (lot ${it.lot_number})` : ""}, $${Number(v).toFixed(2)} recorded as waste` });
      loadItems();
      reloadExpired();
    } catch {
      toast({ title: "Could not remove lot", description: "Network error", variant: "destructive" });
    }
    setExpiredLotTarget(null);
  };

  // Computed stats
  const stats = useMemo(() => {
    const today = labTodayIso();
    const now = new Date();
    let reorderNow = 0, expiringSoon = 0, standingOrdersDue = 0, stockoutRisk = 0, valueOnHand = 0, expiringValue = 0, dailyUsageValue = 0;
    for (const item of items) {
      if (item.needs_reorder) reorderNow++;
      valueOnHand += (item.quantity_on_hand || 0) * (item.unit_cost || 0);
      // Daily consumption value (burn rate x unit cost). Drives inventory turns
      // (annualized consumption / inventory value) and value-weighted days-on-hand.
      dailyUsageValue += (item.burn_rate || 0) * (item.unit_cost || 0);
      // Stockout risk: runway (days of supply) is at or below the replenishment
      // lead time, so the item runs out before a reorder can arrive. The sharpest
      // CFO / materials-management signal: act today or you stock out.
      if (item.days_remaining != null && item.burn_rate > 0 && item.days_remaining <= (item.lead_time_days || 0)) stockoutRisk++;
      if (item.expiration_date) {
        const exp = parseExpiration(item.expiration_date);
        const diffDays = Math.ceil((exp.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
        if (diffDays >= 0 && diffDays <= 60) {
          expiringSoon++;
          // Dollar value at risk of write-off if not used before expiry.
          expiringValue += (item.quantity_on_hand || 0) * (item.unit_cost || 0);
        }
      }
      if (item.standing_order === 1 && item.standing_order_review_date && item.standing_order_review_date < today) {
        standingOrdersDue++;
      }
    }
    return { total: items.length, reorderNow, expiringSoon, standingOrdersDue, stockoutRisk, valueOnHand, expiringValue, dailyUsageValue };
  }, [items]);

  // ABC stratification (Pareto by annual dollar usage). Annual usage value =
  // burn_rate x unit_cost x 365. Items are ranked by descending annual value;
  // Class A is the high-value few that together make up the first ~80% of total
  // annual spend, Class B the next ~15%, Class C the final ~5%. This is the
  // classic 80/15/5 materials-management split: tight control and frequent
  // counts on the A items that tie up most of the money, light touch on the
  // many C items. The boundary-crossing item falls into the higher (more
  // valuable) class. Items with no annual usage value (no burn rate or no unit
  // cost on file) are left unclassified. Computed across the full location list,
  // not the filtered subset, so an item's class does not shift as filters change.
  const abcClassMap = useMemo(() => {
    const map = new Map<number, "A" | "B" | "C">();
    const ranked = items
      .map((i) => ({ id: i.id, val: (i.burn_rate || 0) * (i.unit_cost || 0) * 365 }))
      .filter((r) => r.val > 0)
      .sort((a, b) => b.val - a.val);
    const totalVal = ranked.reduce((s, r) => s + r.val, 0);
    if (totalVal <= 0) return map;
    let cum = 0;
    for (const r of ranked) {
      const startPct = cum / totalVal; // cumulative share BEFORE adding this item
      cum += r.val;
      map.set(r.id, startPct < 0.8 ? "A" : startPct < 0.95 ? "B" : "C");
    }
    return map;
  }, [items]);

  // Filtered and sorted items
  const filteredItems = useMemo(() => {
    let result = [...items];
    const today = labTodayIso();
    const now = new Date();

    if (filterDept !== "All") result = result.filter((i) => i.department === filterDept);
    if (filterCat !== "All") result = result.filter((i) => i.category === filterCat);
    if (filterVendor !== "All") result = result.filter((i) => (i.vendor || "") === filterVendor);
    if (searchText.trim()) result = result.filter(stockSearchMatcher(searchText));
    if (filterStatus !== "All") {
      result = result.filter((i) => {
        if (filterStatus === "Reorder Now") return i.needs_reorder;
        if (filterStatus === "Expiring Soon") {
          if (!i.expiration_date) return false;
          const diff = Math.ceil((parseExpiration(i.expiration_date).getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
          return diff >= 0 && diff <= 60;
        }
        if (filterStatus === "Expired (on shelf)") {
          // Past expiration but still has stock to pull and write off.
          return !!i.expiration_date && i.expiration_date < today && (i.quantity_on_hand || 0) > 0;
        }
        if (filterStatus === "Standing Order Due") {
          return i.standing_order === 1 && i.standing_order_review_date != null && i.standing_order_review_date < today;
        }
        if (filterStatus === "Stockout Risk") return i.days_remaining != null && i.burn_rate > 0 && i.days_remaining <= (i.lead_time_days || 0);
        if (filterStatus === "Class A") return abcClassMap.get(i.id) === "A";
        if (filterStatus === "Class B") return abcClassMap.get(i.id) === "B";
        if (filterStatus === "Class C") return abcClassMap.get(i.id) === "C";
        if (filterStatus === "OK") return !i.needs_reorder;
        return true;
      });
    }

    // Sort by the user's selected column. The earlier short-circuit that
    // forced needs_reorder items to the top regardless of sort field was
    // removed 2026-05-19: it overrode the column header click, so picking
    // "Item Name" ascending still left Reorder Now items pinned to the top.
    // Users who want to see Reorder Now first can click the Stock Status
    // header, which sorts on needs_reorder explicitly.
    result.sort((a, b) => {
      let aVal: any, bVal: any;
      if (sortField === "days_remaining") {
        aVal = a.days_remaining ?? 99999;
        bVal = b.days_remaining ?? 99999;
      } else if (sortField === "expiration_date") {
        aVal = a.expiration_date ?? "9999-12-31";
        bVal = b.expiration_date ?? "9999-12-31";
      } else if (sortField === "quantity_on_hand" || sortField === "reorder_point" || sortField === "burn_rate") {
        aVal = a[sortField] ?? 0;
        bVal = b[sortField] ?? 0;
      } else if (sortField === "stock_status") {
        // Reorder Now (needs_reorder=true) before OK (false) on ascending,
        // matching the show-problems-first intent of the rest of the page.
        aVal = a.needs_reorder ? 0 : 1;
        bVal = b.needs_reorder ? 0 : 1;
      } else {
        aVal = (a[sortField] ?? "").toString().toLowerCase();
        bVal = (b[sortField] ?? "").toString().toLowerCase();
      }
      if (aVal < bVal) return sortDir === "asc" ? -1 : 1;
      if (aVal > bVal) return sortDir === "asc" ? 1 : -1;
      return 0;
    });

    return result;
  }, [items, filterDept, filterCat, filterStatus, filterVendor, searchText, sortField, sortDir, abcClassMap]);

  // Unique vendors derived from the loaded items list. Sorted alphabetically;
  // items with no vendor are excluded from the dropdown (the filter cannot
  // target them anyway). Recomputes whenever items change so newly added
  // vendors appear automatically.
  const uniqueVendors = useMemo(() => {
    const set = new Set<string>();
    for (const it of items) {
      if (it.vendor && it.vendor.trim()) set.add(it.vendor.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [items]);

  // Department filter options derived from the actual data, not the hardcoded
  // lab DEPARTMENTS list, so a supply network shows its own departments
  // (e.g. Materials Management) rather than Chemistry/Hematology/etc.
  const uniqueDepartments = useMemo(() => {
    const set = new Set<string>();
    for (const it of items) {
      if (it.department && it.department.trim()) set.add(it.department.trim());
    }
    // Always list the active filter (e.g. a saved "Working in" department with
    // no items yet); otherwise the dropdown renders blank and the user cannot
    // see that a filter is hiding the list.
    if (filterDept !== "All") set.add(filterDept);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [items, filterDept]);

  // "Working in" offers the built-in departments and the lab's own (REQ-198), and always the saved one.
  const scopeDepartments = useMemo(
    () => departmentChoices(DEPARTMENTS, items, scope === "lab-wide" ? null : scope),
    [items, scope],
  );

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir(sortDir === "asc" ? "desc" : "asc");
    } else {
      setSortField(field);
      setSortDir("asc");
    }
  };

  const handleExportCsv = useCallback(() => {
    if (filteredItems.length === 0) {
      toast({ title: "Nothing to export", description: "The filtered inventory list is empty.", variant: "destructive" });
      return;
    }
    const cols: CsvColumn<InventoryItem>[] = [
      { key: "item_name", header: "Item Name" },
      { key: "catalog_number", header: "Catalog #" },
      { key: "internal_item_number", header: "Internal Item Number" },
      { key: "lot_number", header: "Lot #" },
      { key: "department", header: "Department" },
      { key: "category", header: "Category" },
      { key: "vendor", header: "Vendor" },
      { key: "storage_location", header: "Storage Location" },
      { key: "quantity_on_hand", header: "Quantity On Hand" },
      { key: "order_unit", header: "Order Unit" },
      { key: "usage_unit", header: "Usage Unit" },
      { key: "units_per_order_unit", header: "Units per Order Unit" },
      { key: "burn_rate", header: "Burn Rate (per day)" },
      { key: "lead_time_days", header: "Lead Time (days)" },
      { key: "safety_stock_days", header: "Safety Stock (days)" },
      { key: "desired_days_of_stock", header: "Desired Days of Stock" },
      { key: "calculated_reorder_point", header: "Par Level (calculated)" },
      { key: "min_level", header: "Minimum (typed)" },
      { key: "max_level", header: "Maximum (typed)" },
      { key: "reorder_point", header: "Reorder Point (in use)" },
      { key: "order_to_qty", header: "Order-to Quantity" },
      { key: "days_remaining", header: "Days Remaining", format: (r) => (r.days_remaining === null ? "" : r.days_remaining) },
      { key: "needs_reorder", header: "Reorder Now", format: (r) => (r.needs_reorder ? "Yes" : "No") },
      { key: "expiration_date", header: "Expiration Date" },
      { key: "standing_order", header: "Standing Order", format: (r) => (r.standing_order ? "Yes" : "No") },
      { key: "standing_order_review_date", header: "Next Standing Order Review" },
      { key: "status", header: "Status" },
      { key: "notes", header: "Notes" },
    ];
    const csv = toCsv(filteredItems as unknown as Record<string, unknown>[], cols as unknown as CsvColumn<Record<string, unknown>>[]);
    const today = labTodayIso();
    downloadCsv(csv, `VeritaStock_Inventory_${today}.csv`);
  }, [filteredItems, toast]);

  // Sort indicator is shown on every column header at all times so users can
  // see which columns are sortable without having to click each one to find
  // out. Inactive columns get a muted up/down arrow; the active column gets
  // a solid directional arrow.
  const SortHeader = ({ field, children, className }: { field: SortField; children: React.ReactNode; className?: string }) => {
    const isActive = sortField === field;
    return (
      <th
        className={`text-left px-3 py-2 font-medium cursor-pointer hover:text-[#01696F] select-none sticky top-0 z-20 bg-muted ${className ?? ""}`}
        onClick={() => handleSort(field)}
      >
        <span className="inline-flex items-center gap-1">
          {children}
          {isActive ? (
            <span className="text-xs text-[#01696F]">{sortDir === "asc" ? "\u25B2" : "\u25BC"}</span>
          ) : (
            <span className="text-xs text-muted-foreground/40">{"\u2195"}</span>
          )}
        </span>
      </th>
    );
  };

  const onStock = isStockHost();
  // Temporary single-site demo (e.g. "Pfizer Proposed"): hide the multi-location
  // surfaces (Incoming accept, Enterprise/All-Locations) so the page reads as one
  // site. Presentational only; see client/src/lib/host.ts.
  const singleSiteDemo = isSingleSiteDemo();
  useSEO({ title: onStock ? "VeritaStock\u2122 | Multi-Location Inventory Management" : "VeritaStock\u2122 | Laboratory Inventory & Reagent Management", description: onStock ? "Multi-location supply inventory: burn-rate par levels, lead-time-aware reorder alerts, expiration tracking, valuation by location, and vendor-grouped order documents in PDF and Excel." : "Track reagent and supply inventory with burn-rate-aware par levels, lead-time-aware reorder alerts, and expiration tracking. Included with VeritaAssure\u00AE Suite plans." });

  if (!isLoggedIn) {
    return (
      <div>
        {/* Landing Hero for unauthenticated visitors */}
        <section className="border-b border-border bg-primary/5">
          <div className="container-default py-16">
            <div className="grid lg:grid-cols-2 gap-12 items-center max-w-5xl mx-auto">
              <div>
                <div className="flex items-center gap-2 mb-4">
                  <Package size={20} className="text-primary" />
                  <Badge className="bg-primary/10 text-primary border-0">{onStock ? "Multi-Location" : "Suite Module"}</Badge>
                  {!onStock && <Badge className="bg-emerald-500/10 text-emerald-600 border-emerald-500/20 border">Included</Badge>}
                </div>
                <h1 className="font-serif text-5xl font-bold mb-3 leading-tight">VeritaStock{"\u2122"}</h1>
                <p className="text-xl text-muted-foreground font-medium mb-5">
                  Laboratory Inventory & Reagent Management
                </p>
                <div className="border-l-4 border-primary pl-4 mb-6">
                  <p className="text-base leading-relaxed italic text-foreground/90">
                    "Stop running out of reagents at the worst possible moment."
                  </p>
                </div>
      <ModuleHowToCard
        moduleKey="veritastock"
        moduleName="VeritaStock™"
        whatItDoes="VeritaStock manages reagent and supply inventory. Lot and expiration tracking, reorder-point calculation by burn rate, vendor-grouped Order PDF and Excel for routine reorders, and Snap Order for emergency stockouts."
        howToUse={[
          "Add inventory items with vendor, catalog number, pack size, lead time, and safety stock days.",
          "Receive shipments; on-hand quantity updates automatically, and the Learned Burn Advisor suggests a burn rate from your actual usage.",
          "The system computes reorder point as burn-rate times (lead time + safety stock); items at or below are flagged. Or type a minimum and maximum on the item and it reorders at the minimum, up to the maximum.",
          "Generate the Order PDF or Excel for each vendor at reorder time; the medical director or designee signs.",
          "For an unexpected stockout, use Snap Order: enter the catalog number and quantity, generate the PDF immediately."
        ]}
      />

                <p className="text-muted-foreground leading-relaxed mb-4">
                  VeritaStock{"\u2122"} replaces the spreadsheet your lead tech maintains by hand. Track reagents, controls, calibrators, consumables, and supplies across every department with burn rates, lead-time-aware reorder points, and expiration alerts that fire before you have a problem. Built by a former TJC laboratory surveyor with 200+ facility inspections.
                </p>
                <ul className="space-y-2 mb-6 text-sm">
                  <li className="flex items-start gap-2"><BellRing size={16} className="text-primary mt-0.5 shrink-0" /><span>Color-coded status: Reorder Now, Expiring lot, OK, plus expiration and Standing Orders Due flags</span></li>
                  <li className="flex items-start gap-2"><CalendarClock size={16} className="text-primary mt-0.5 shrink-0" /><span>Burn-rate calculated days-on-hand and reorder points based on real lead times</span></li>
                  <li className="flex items-start gap-2"><AlertCircle size={16} className="text-primary mt-0.5 shrink-0" /><span>Expiration tracking with 30, 60, and 90 day flags on every item</span></li>
                  <li className="flex items-start gap-2"><RefreshCw size={16} className="text-primary mt-0.5 shrink-0" /><span>Standing order tracking with a next-review date and a Standing Orders Due flag</span></li>
                </ul>

                {/* Pricing */}
                <div className="flex flex-wrap gap-3 mb-8">
                  <div className="bg-card border border-border rounded-lg px-4 py-2.5 text-center">
                    <div className="text-2xl font-bold text-primary">From <ClinicPrice />/yr</div>
                    <div className="text-xs text-muted-foreground">{onStock ? "Standalone inventory platform" : "Included with VeritaAssure\u00AE Suite"}</div>
                  </div>
                  <div className="bg-card border border-border rounded-lg px-4 py-2.5 text-center">
                    <div className="text-2xl font-bold text-primary">Suite Plans</div>
                    <div className="text-xs text-muted-foreground">Clinic, Community, Hospital, System</div>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row gap-3">
                  <Button asChild size="lg" className="bg-primary hover:bg-primary/90 text-primary-foreground font-semibold">
                    <Link href="/login">Launch VeritaStock{"\u2122"} <ChevronRight size={15} className="ml-1" /></Link>
                  </Button>
                  <Button asChild variant="outline" size="lg">
                    <Link href="/login">Sign In / Create Account</Link>
                  </Button>
                </div>
              </div>

              {/* Right: teal product card */}
              <div className="flex justify-center lg:justify-end">
                <div className="relative">
                  <div className="w-64 h-80 bg-gradient-to-br from-[#0e8a82] to-[#0a5e58] rounded-lg shadow-2xl flex flex-col items-center justify-center p-8 text-white">
                    <Package size={40} className="text-white/80 mb-4" />
                    <div className="font-serif text-3xl font-bold text-center leading-tight mb-3">
                      VeritaStock{"\u2122"}
                    </div>
                    <div className="text-xs text-white/70 text-center space-y-1 mb-4">
                      <div>Reagent & Supply Tracking</div>
                      <div>Burn-Rate Par Levels</div>
                      <div>Expiration Alerts</div>
                      <div>Standing Orders</div>
                      <div>Multi-Department</div>
                    </div>
                    <div className="w-12 h-0.5 bg-white/40 mb-4" />
                    <div className="text-xs text-white/60 text-center">{onStock ? "Multi-Location Inventory" : "VeritaAssure\u00AE Suite Module"}</div>
                  </div>
                  <div className="absolute -bottom-2 -right-2 w-64 h-80 bg-black/20 rounded-lg -z-10" />
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    );
  }

  if (!hasPlanAccess) {
    return (
      <div className="max-w-4xl mx-auto px-4 py-16 text-center">
        <Lock size={40} className="mx-auto text-muted-foreground mb-4" />
        <h1 className="font-serif text-2xl font-bold mb-2">VeritaStock{"\u2122"} Inventory Manager</h1>
        <p className="text-muted-foreground">{onStock ? "VeritaStock™ requires an active subscription. Upgrade your plan to access inventory management." : "VeritaStock™ requires a suite subscription. Upgrade your plan to access inventory management."}</p>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-4 py-8">
      {/* Incoming-transfer banner: a shipment was sent TO this location and is
          waiting to be accepted. Surfaced at the very top so the destination
          user cannot miss where to go (the Accept/Reject panel is on the
          Enterprise view, anchored at #incoming). */}
      {incomingCount > 0 && activeLabId && !singleSiteDemo && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-300 bg-emerald-50 px-4 py-2.5" data-testid="incoming-transfers-banner">
          <div className="flex items-center gap-2 text-sm text-emerald-900">
            <PackageCheck size={16} className="text-emerald-600 shrink-0" />
            <span>
              <strong>{incomingCount}</strong> incoming transfer{incomingCount === 1 ? "" : "s"} waiting for you to accept at this location.
            </span>
          </div>
          <Link href={`/labs/${activeLabId}/veritastock/enterprise#incoming`}>
            <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700 text-white" data-testid="incoming-banner-review">
              Review and accept
            </Button>
          </Link>
        </div>
      )}
      {/* Expired-on-shelf alert: products past their expiration date that still
          have stock on hand, listed for EVERY location that holds them. This is
          the cross-location "expired but still on the shelf" alert. */}
      {expiredCount > 0 && activeLabId && !singleSiteDemo && (
        <div className="mb-4 rounded-md border border-red-300 bg-red-50 px-4 py-3" data-testid="expired-on-shelf-banner">
          <div className="flex items-start gap-2 text-sm text-red-900">
            <AlertTriangle size={16} className="text-red-600 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="font-semibold">
                {expiredCount} expired item{expiredCount === 1 ? "" : "s"} still on the shelf across your locations
                {expiredValue > 0 && <span className="font-normal"> (${expiredValue.toLocaleString()} to write off)</span>}
              </div>
              <ul className="mt-1 space-y-0.5 text-xs text-red-800">
                {expiredProducts.slice(0, 6).map((p, i) => (
                  <li key={i} data-testid="expired-product-row">
                    <span className="font-medium">{p.item_name}</span>{": "}
                    {p.locations.slice(0, 4).map((loc, j) => (
                      <span key={j}>{j > 0 ? ", " : ""}{loc.location_name || `Lab ${loc.lab_id}`} ({loc.quantity_on_hand.toLocaleString()} {unitLabel(loc.usage_unit, loc.quantity_on_hand)}, exp {loc.expiration_date})</span>
                    ))}
                    {p.locations.length > 4 ? `, +${p.locations.length - 4} more location${p.locations.length - 4 === 1 ? "" : "s"}` : ""}
                  </li>
                ))}
                {expiredProducts.length > 6 && <li className="text-red-700">and {expiredProducts.length - 6} more product{expiredProducts.length - 6 === 1 ? "" : "s"}</li>}
              </ul>
              <div className="mt-1.5 text-xs text-red-700">Pull this stock and write it off. Switch to a location in the header to write off its expired items.</div>
            </div>
          </div>
        </div>
      )}
      {/* Header. Stacks vertically on a phone so the action-button cluster
          wraps full-width below the title instead of being squeezed into a
          thin right column that runs off the right edge (San Carlos, mobile). */}
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between mb-6">
        <div>
          <h1 className="font-serif text-2xl font-bold" style={{ color: "#01696F" }}>VeritaStock{"™"}</h1>
          <p className="text-sm text-muted-foreground mt-1">Burn-rate tracking, calculated par levels, and standing order management</p>
          {/* Dept-scope toggle (PARKING_LOT #31). Persistent default scope
              for this user across reloads. "Lab-wide" shows the full lab;
              picking a specific department lands here filtered to that
              department on every visit. Filter dropdown below still works
              as a session-level override. */}
          {/* The department-scope selector lists lab departments and is
              meaningless for a supply network (one department), so it is hidden
              on the VeritaStock standalone deployment. Locations are the scope
              there, via the header location switcher. */}
          {!onStock && (
          <div className="mt-2 flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">Working in:</span>
            <Select value={scope} onValueChange={handleScopeChange}>
              <SelectTrigger className="w-44 h-7 text-xs" data-testid="veritastock-scope-selector">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="lab-wide">All departments</SelectItem>
                {scopeDepartments.map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          )}
        </div>
        <div className="flex flex-wrap gap-2 md:justify-end">
          {/* Incoming transfers waiting to accept at this location. Always
              present so the destination user learns where Accept/Reject lives
              (it is on the Enterprise view); emphasized with a live count badge
              when a shipment is pending. Fixes "hard to find where ED accepts". */}
          {!singleSiteDemo && (
          <Link href={activeLabId ? `/labs/${activeLabId}/veritastock/enterprise#incoming` : "/veritastock/enterprise"}>
            <Button
              size="sm"
              variant={incomingCount > 0 ? "default" : "outline"}
              className={incomingCount > 0 ? "bg-emerald-600 hover:bg-emerald-700 text-white" : ""}
              title="Transfers sent to this location that are waiting for you to Accept or Reject"
              data-testid="incoming-transfers-button"
            >
              <PackageCheck size={14} className="mr-1.5" />
              Incoming
              {incomingCount > 0 && (
                <span className="ml-1.5 inline-flex items-center justify-center rounded-full bg-white/90 px-1.5 text-xs font-semibold text-emerald-700" data-testid="incoming-count-badge">{incomingCount}</span>
              )}
            </Button>
          </Link>
          )}
          {/* Vendor Directory entry point (PR 2 of vendor management).
              Director clicks here to manage vendor accounts, ordering
              channels, and contact tracks. The Order PDF auto-fills
              from these records starting in PR 4. */}
          <Link href={activeLabId ? `/labs/${activeLabId}/veritastock/vendors` : "/veritastock"}>
            <Button
              size="sm"
              variant="outline"
              title="Manage vendor accounts, ordering channels, and contacts"
              data-testid="vendor-directory-button"
            >
              <Users size={14} className="mr-1.5" />
              Vendor Directory
            </Button>
          </Link>
          {/* Recall tracker: vendor recalls, product notifications and device
              corrections, matched to on-hand lots at every location, with a
              closeout checklist and sign-off (server/stockRecalls.ts). */}
          {activeLabId && (
          <Link href={`/labs/${activeLabId}/veritastock/recalls`}>
            <Button
              size="sm"
              variant="outline"
              title="Log a vendor recall, find the affected lots at every location, and close it out with sign-off"
              data-testid="recalls-button"
            >
              <ShieldAlert size={14} className="mr-1.5" />
              Recalls
            </Button>
          </Link>
          )}
          {/* Tissue tracking (server/tissue.ts): for labs inside VeritaAssure, never on veritastock.com. */}
          {activeLabId && !onStock && (
          <Link href={`/labs/${activeLabId}/veritastock/tissue`}>
            <Button
              size="sm"
              variant="outline"
              title="Receive, store, issue and track each tissue unit by its tissue ID"
              data-testid="tissue-button"
            >
              <PackageCheck size={14} className="mr-1.5" />
              Tissue
            </Button>
          </Link>
          )}
          {/* Receiving: one screen to receive all open POs, scan-to-receive, and
              a receipt history that documents placed vs received dates so the
              facility can verify its programmed lead times. */}
          <Link href={activeLabId ? `/labs/${activeLabId}/veritastock/receiving` : "/veritastock/receiving"}>
            <Button
              size="sm"
              variant="outline"
              title="Receive open purchase orders and review receipt history"
              data-testid="receiving-button"
            >
              <PackageCheck size={14} className="mr-1.5" />
              Receiving
            </Button>
          </Link>
          {/* Enterprise (multi-location) view: cross-location stock roll-up
              and warehouse-to-stockroom transfers. Backend in PR 1
              (enterpriseTransfer.ts + /api/labs/:labId/veritastock/*). */}
          {!singleSiteDemo && (
          <Link href={activeLabId ? `/labs/${activeLabId}/veritastock/enterprise` : "/veritastock/enterprise"}>
            <Button
              size="sm"
              variant="outline"
              title="Cross-location stock roll-up and transfers between the warehouse and stockrooms"
              data-testid="enterprise-button"
            >
              <Building2 size={14} className="mr-1.5" />
              Enterprise
            </Button>
          </Link>
          )}
          {/* Valuation Trends: 6-month inventory value on hand by location with
              monthly waste. Cross-location, reads /api/inventory/valuation-trend.
              Hidden in single-site demo mode (it would chart all locations). */}
          {!singleSiteDemo && (
          <Link href={activeLabId ? `/labs/${activeLabId}/veritastock/trends` : "/veritastock/trends"}>
            <Button
              size="sm"
              variant="outline"
              title="Six-month inventory value on hand by location, with monthly waste"
              data-testid="trends-button"
            >
              <BarChart3 size={14} className="mr-1.5" />
              Valuation Trends
            </Button>
          </Link>
          )}
          {/* Audit Trail: every inventory action across locations (receive, adjust,
              transfer, write-off, item edit), with who and when. Surveyor-defensible. */}
          <Link href={activeLabId ? `/labs/${activeLabId}/veritastock/audit` : "/veritastock/audit"}>
            <Button
              size="sm"
              variant="outline"
              title="Full audit trail: every receive, adjust, transfer, and write-off, with who and when"
              data-testid="audit-trail-button"
            >
              <ScrollText size={14} className="mr-1.5" />
              Audit Trail
            </Button>
          </Link>
          {/* Snap Order: emergency manual-order PDF (additive to calculated
              reorder). Use cases per John, San Carlos, 2026-05-21: respiratory
              outbreak surge, supply-chain shock, one-off correction.
              Carries the active vendor filter through as a ?vendor= URL
              param so a user who scoped the main table to one vendor
              lands on a snap-order page already scoped the same way. */}
          <Link
            href={(() => {
              const base = activeLabId ? `/labs/${activeLabId}/veritastock/snap-order` : "/veritastock/snap-order";
              return filterVendor !== "All" ? `${base}?vendor=${encodeURIComponent(filterVendor)}` : base;
            })()}
          >
            <Button
              size="sm"
              variant="outline"
              disabled={readOnly}
              title="Start a manual emergency order that bypasses calculated reorder math"
              data-testid="start-snap-order-button"
              style={{ borderColor: "#92400E", color: "#92400E" }}
            >
              <Zap size={14} className="mr-1.5" />
              {filterVendor !== "All" ? `Start Snap Order (${filterVendor})` : "Start Snap Order"}
            </Button>
          </Link>
          {/* Order-Now document generation. Renders even when 0 items are due
              so the lab can produce a dated "nothing to order" record if
              an external accreditor wants documentation of the check. */}
          <Button
            size="sm"
            variant="outline"
            onClick={generateOrderPdf}
            disabled={generatingOrderDoc !== null || readOnly}
            title={
              activeFilterLabels.length > 0
                ? `Generate Reorder PDF scoped to: ${activeFilterLabels.join(", ")}`
                : `Generate Reorder PDF (${stats.reorderNow} item${stats.reorderNow === 1 ? "" : "s"} currently at or below reorder point)`
            }
            data-testid="generate-order-pdf-button"
            data-fn="export"
          >
            <FileText size={14} className="mr-1.5" />
            {generatingOrderDoc === "pdf"
              ? "Generating..."
              : activeFilterLabels.length > 0
              ? `Order PDF (${activeFilterLabels.join(", ")})`
              : `Order PDF${stats.reorderNow > 0 ? ` (${stats.reorderNow})` : ""}`}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={generateOrderExcel}
            disabled={generatingOrderDoc !== null || readOnly}
            title={
              activeFilterLabels.length > 0
                ? `Generate Reorder workbook scoped to: ${activeFilterLabels.join(", ")}`
                : "Generate Reorder workbook (Confirmed Qty + Notes columns unlocked)"
            }
            data-testid="generate-order-excel-button"
            data-fn="export"
          >
            <FileSpreadsheet size={14} className="mr-1.5" />
            {generatingOrderDoc === "excel" ? "Generating..." : "Order XLSX"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setCountHistoryOpen(true)}
            title="See every physical count and its date per item, with a true burn rate reconciled against the counts"
            data-testid="count-history-button"
          >
            <BarChart3 size={14} className="mr-1.5" />
            Count History
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setWasteOpen(true)}
            title="Everything written off (expired, damaged, recalled, lost), grouped by item and ranked by dollars lost"
            data-testid="wastage-report-button"
          >
            <PackageX size={14} className="mr-1.5" />
            Wastage report
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={toggleViewMode}
            title={forceDesktop ? "Switch to mobile view (fits the phone screen)" : "Switch to desktop view (all columns, scroll sideways) for counting on a phone"}
            data-testid="view-mode-toggle"
          >
            {forceDesktop ? <Smartphone size={14} className="mr-1.5" /> : <Monitor size={14} className="mr-1.5" />}
            {forceDesktop ? "Mobile view" : "Desktop view"}
          </Button>
          {/* Sage Intacct hand-off: config-driven purchasing CSV off the reorder
              list. Unconfigured -> opens setup; configured -> exports (preflight
              blocks an incomplete file with a named list). San-Carlos-specific
              integration: gated to the standalone veritastock.com deployment
              (onStock) so the lab suite never surfaces Sage to general customers. */}
          {onStock && (<>
          <Button
            size="sm"
            variant="outline"
            onClick={generateIntacctCsv}
            disabled={generatingOrderDoc !== null || readOnly}
            title={intacctConfigured
              ? "Export the current reorder list as a Sage Intacct purchasing CSV"
              : "Set up the Sage Intacct purchasing export"}
            data-testid="export-intacct-csv-button"
            data-fn="export"
          >
            <Building2 size={14} className="mr-1.5" />
            {generatingOrderDoc === "intacct"
              ? "Generating..."
              : intacctConfigured ? "Export for Sage Intacct" : "Set up Sage Intacct"}
          </Button>
          {intacctConfigured && (
            <Button
              size="sm"
              variant="ghost"
              className="px-2"
              onClick={openIntacctSetup}
              disabled={readOnly}
              title="Edit the Sage Intacct export mapping"
              data-testid="intacct-setup-button"
            >
              <Edit2 size={13} />
            </Button>
          )}
          </>)}
          {/* parking-lot #29 Phase 3A: Avery 5160 barcode label sheet.
              Endpoint is at POST /api/inventory/labels/pdf. The scanner
              page lands in Phase 3B alongside the camera widget. */}
          <Button
            size="sm"
            variant="outline"
            onClick={generateLabelsPdf}
            disabled={generatingOrderDoc !== null || !canRecord}
            title="Print one Code 128 barcode label for every item (Avery 5160, 30 per page)"
            data-testid="generate-labels-pdf-button"
            data-fn="export"
          >
            <Tag size={14} className="mr-1.5" />
            {generatingOrderDoc === "labels" ? "Generating..." : "Print Barcodes"}
          </Button>
          {/* Inventory Count workbook for the periodic physical inventory.
              Streamed inline as .xlsx, not a PDF token, because the counter
              writes into the workbook. Locked identity / system columns,
              unlocked Counted Qty / Counted By / Count Date / Notes,
              Discrepancy is an in-cell formula. */}
          <Button
            size="sm"
            variant="outline"
            onClick={generateCountSheet}
            disabled={generatingOrderDoc !== null || !canRecord}
            title={
              activeFilterLabels.length > 0
                ? `Generate Inventory Count workbook scoped to: ${activeFilterLabels.join(", ")}`
                : "Generate Inventory Count workbook for a physical inventory walk-through"
            }
            data-testid="generate-count-sheet-button"
            data-fn="export"
          >
            <ClipboardCheck size={14} className="mr-1.5" />
            {generatingOrderDoc === "count"
              ? "Generating..."
              : activeFilterLabels.length > 0
              ? `Count Sheet (${activeFilterLabels.join(", ")})`
              : "Count Sheet"}
          </Button>
          {/* parking-lot #29 Phase 3B: camera scanner.
              Opens the BarcodeScannerModal in scan mode. Permissions-
              Policy was relaxed to camera=(self) in Phase 3A so the
              browser will offer to grant the camera permission. */}
          <Button
            size="sm"
            variant="outline"
            onClick={() => setScannerOpen(true)}
            disabled={!canRecord}
            title="Open the camera scanner to decrement, increment, or look up inventory items"
            data-testid="open-scanner-button"
          >
            <QrCode size={14} className="mr-1.5" />
            Scan Mode
          </Button>
          <Button
            size="sm"
            onClick={() => setCountWorkflowOpen(true)}
            disabled={!canRecord}
            title="Scan a barcode (or type it) and set the new on-hand count for that item"
            data-testid="open-count-workflow-button"
            style={{ backgroundColor: "#01696F" }}
          >
            <QrCode size={14} className="mr-1.5" />
            Scan to count
          </Button>
          <Button size="sm" onClick={() => { setEditItem(null); setShowForm(true); }} disabled={readOnly} style={{ backgroundColor: "#01696F" }}>
            <Plus size={14} className="mr-1.5" />Add Item
          </Button>
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-3 gap-4 mb-6">
        <Card>
          <CardContent className="pt-5 flex items-center gap-3">
            <div className="p-2 rounded-lg" style={{ backgroundColor: "#01696F15" }}>
              <Package size={20} style={{ color: "#01696F" }} />
            </div>
            <div>
              <div className="text-xs text-muted-foreground uppercase tracking-wider">Total Items</div>
              <div className="text-2xl font-bold font-mono" style={{ color: "#01696F" }}>{stats.total}</div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-5 flex items-center gap-3">
            <div className="p-2 rounded-lg" style={{ backgroundColor: "#01696F15" }}>
              <DollarSign size={20} style={{ color: "#01696F" }} />
            </div>
            <div>
              <div className="text-xs text-muted-foreground uppercase tracking-wider" title="Total value of inventory on hand: sum of quantity times unit cost across this location.">$ on Hand</div>
              <div className="text-2xl font-bold font-mono" style={{ color: "#01696F" }}>${stats.valueOnHand.toLocaleString(undefined, { maximumFractionDigits: 0 })}</div>
              {stats.valueOnHand > 0 && (() => {
                // Use ACTUAL draw-down (consumption ledger) once the location has
                // enough events in the window; otherwise the entered-burn estimate.
                const useActual = !!(consumptionSummary?.is_actual && consumptionSummary.actual_daily_value > 0);
                const dailyVal = useActual ? consumptionSummary!.actual_daily_value : stats.dailyUsageValue;
                if (!(dailyVal > 0)) return null;
                return (
                  <div className="text-[11px] font-mono text-muted-foreground flex items-center gap-1.5" title="Inventory turns = annual consumption value / inventory value. Days on hand = inventory value / daily consumption value. 'Actual' uses real draw-down from the consumption ledger; 'estimated' uses entered burn rates.">
                    <span>{((dailyVal * 365) / stats.valueOnHand).toFixed(1)}x turns/yr &middot; {Math.round(stats.valueOnHand / dailyVal)} days on hand</span>
                    <span
                      className={`px-1 rounded text-[9px] uppercase tracking-wide ${useActual ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300" : "bg-muted text-muted-foreground"}`}
                      data-testid="turns-basis"
                    >
                      {useActual ? "actual" : "estimated"}
                    </span>
                  </div>
                );
              })()}
            </div>
          </CardContent>
        </Card>
        <Card className={stats.reorderNow > 0 ? "border-red-300 dark:border-red-800" : ""}>
          <CardContent className="pt-5 flex items-center gap-3">
            <div className="p-2 rounded-lg bg-red-100 dark:bg-red-900/30">
              <AlertCircle size={20} className="text-red-600 dark:text-red-400" />
            </div>
            <div>
              <div className="text-xs text-muted-foreground uppercase tracking-wider">Reorder Now</div>
              <div className="text-2xl font-bold font-mono text-red-600 dark:text-red-400">{stats.reorderNow}</div>
            </div>
          </CardContent>
        </Card>
        <Card className={stats.stockoutRisk > 0 ? "border-red-400 dark:border-red-700" : ""}>
          <CardContent className="pt-5 flex items-center gap-3">
            <div className="p-2 rounded-lg bg-red-100 dark:bg-red-900/30">
              <CalendarClock size={20} className="text-red-600 dark:text-red-400" />
            </div>
            <div>
              <div className="text-xs text-muted-foreground uppercase tracking-wider" title="Days of supply at or below the replenishment lead time: these items run out before a reorder can arrive.">Stockout Risk</div>
              <div className="text-2xl font-bold font-mono text-red-600 dark:text-red-400">{stats.stockoutRisk}</div>
            </div>
          </CardContent>
        </Card>
        <Card className={stats.expiringSoon > 0 ? "border-amber-300 dark:border-amber-800" : ""}>
          <CardContent className="pt-5 flex items-center gap-3">
            <div className="p-2 rounded-lg bg-amber-100 dark:bg-amber-900/30">
              <Clock size={20} className="text-amber-600 dark:text-amber-400" />
            </div>
            <div>
              <div className="text-xs text-muted-foreground uppercase tracking-wider" title="Items expiring within 60 days, and the dollar value at risk of write-off if not used in time.">Expiring &lt;60d</div>
              <div className="text-2xl font-bold font-mono text-amber-600 dark:text-amber-400">{stats.expiringSoon}</div>
              {stats.expiringValue > 0 && <div className="text-[11px] font-mono text-amber-700 dark:text-amber-300">${stats.expiringValue.toLocaleString(undefined, { maximumFractionDigits: 0 })} at risk</div>}
            </div>
          </CardContent>
        </Card>
        <Card className={stats.standingOrdersDue > 0 ? "border-amber-300 dark:border-amber-800" : ""}>
          <CardContent className="pt-5 flex items-center gap-3">
            <div className="p-2 rounded-lg bg-amber-100 dark:bg-amber-900/30">
              <RefreshCw size={20} className="text-amber-600 dark:text-amber-400" />
            </div>
            <div>
              <div className="text-xs text-muted-foreground uppercase tracking-wider">Standing Orders Due</div>
              <div className="text-2xl font-bold font-mono text-amber-600 dark:text-amber-400">{stats.standingOrdersDue}</div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap gap-3 mb-4">
        <div className="relative w-full sm:w-[280px]">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" aria-hidden="true" />
          {/* type text, not search: a search input draws the browser's own clear button beside ours */}
          <Input
            type="text"
            enterKeyHint="search"
            autoComplete="off"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") setSearchText(""); }}
            placeholder="Search name, catalog #, vendor, lot, barcode"
            aria-label="Search inventory items"
            className="pl-8 pr-8 h-9"
            data-testid="stock-search"
          />
          {searchText && (
            <button
              type="button"
              onClick={() => setSearchText("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              aria-label="Clear search"
              data-testid="stock-search-clear"
            >
              <X size={14} />
            </button>
          )}
        </div>
        <Select value={filterDept} onValueChange={setFilterDept}>
          <SelectTrigger className="w-[180px]" data-testid="filter-dept-select"><SelectValue placeholder="Department" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="All">All Departments</SelectItem>
            {uniqueDepartments.map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={filterCat} onValueChange={setFilterCat}>
          <SelectTrigger className="w-[170px]"><SelectValue placeholder="Category" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="All">All Categories</SelectItem>
            {(onStock ? STOCK_CATEGORIES : CATEGORIES).map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={filterStatus} onValueChange={setFilterStatus}>
          <SelectTrigger className="w-[200px]"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="All">All Statuses</SelectItem>
            <SelectItem value="Reorder Now">Reorder Now</SelectItem>
            <SelectItem value="Expiring Soon">Expiring Soon</SelectItem>
            <SelectItem value="Expired (on shelf)">Expired (on shelf)</SelectItem>
            <SelectItem value="Standing Order Due">Standing Order Due</SelectItem>
            <SelectItem value="OK">OK</SelectItem>
            <SelectItem value="Class A">ABC: Class A (high value)</SelectItem>
            <SelectItem value="Class B">ABC: Class B</SelectItem>
            <SelectItem value="Class C">ABC: Class C (low value)</SelectItem>
          </SelectContent>
        </Select>
        <Select value={filterVendor} onValueChange={setFilterVendor}>
          <SelectTrigger className="w-[180px]" data-testid="filter-vendor"><SelectValue placeholder="Vendor" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="All">All Vendors</SelectItem>
            {uniqueVendors.map((v) => <SelectItem key={v} value={v}>{v}</SelectItem>)}
          </SelectContent>
        </Select>
        {(filterDept !== "All" || filterCat !== "All" || filterStatus !== "All" || filterVendor !== "All" || searchText.trim() !== "") && (
          <Button variant="ghost" size="sm" onClick={() => { setFilterDept("All"); setFilterCat("All"); setFilterStatus("All"); setFilterVendor("All"); setSearchText(""); }} data-testid="clear-filters">
            Clear Filters
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          className="ml-auto border-primary/30 text-primary hover:bg-primary/10"
          onClick={handleExportCsv}
          data-testid="button-stock-export-csv"
          data-fn="export"
        >
          <FileSpreadsheet size={14} className="mr-1.5" />
          Export CSV
        </Button>
      </div>

      {/* Column visibility panel (Pfizer demo follow-up 2026-05-19).
          Always visible per Louise's preference: the checkboxes sit above
          the table at all times so column control is a one-click action,
          not a hidden-behind-a-button workflow. Selections persist per
          user via /api/account/ui-preferences. Item Name and Actions are
          always shown. */}
      <div className="mb-4 p-3 border rounded-lg bg-card/50">
          <div className="flex items-center justify-between mb-2">
            <div className="text-xs text-muted-foreground">
              Show or hide columns. Your selection is saved to your account.
            </div>
            {hiddenColumns.size > 0 && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 text-xs"
                onClick={() => {
                  setHiddenColumns(new Set());
                  persistHiddenColumns(new Set());
                }}
                data-testid="button-stock-columns-reset"
              >
                Show all
              </Button>
            )}
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {TOGGLEABLE_COLUMNS.map(({ key, label }) => (
              <label key={key} className="flex items-center gap-2 text-sm cursor-pointer select-none">
                <Checkbox
                  checked={!hiddenColumns.has(key)}
                  onCheckedChange={() => toggleColumn(key)}
                  data-testid={`checkbox-stock-column-${key}`}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </div>

      {/* Table */}
      {loading ? (
        <div className="text-center py-12 text-muted-foreground">Loading inventory...</div>
      ) : filteredItems.length === 0 ? (
        <div className="text-center py-12">
          <Package size={40} className="mx-auto text-muted-foreground mb-4" />
          <p className="text-muted-foreground mb-4" data-testid="inventory-empty-message">
            {items.length === 0
              ? "No inventory items yet. Add your first item to get started."
              : `No items match the current ${searchText.trim() ? `search ("${searchText.trim()}") and ` : ""}filters${filterDept !== "All" ? ` (department: ${filterDept})` : ""}. ${items.length} item${items.length === 1 ? " is" : "s are"} hidden.`}
          </p>
          {items.length > 0 && (
            <Button variant="outline" onClick={() => { setFilterDept("All"); setFilterCat("All"); setFilterStatus("All"); setFilterVendor("All"); setSearchText(""); }} data-testid="inventory-show-all">
              Show all items
            </Button>
          )}
          {items.length === 0 && (
            <Button onClick={() => { setEditItem(null); setShowForm(true); }} disabled={readOnly} style={{ backgroundColor: "#01696F" }}>
              <Plus size={14} className="mr-1.5" />Add Item
            </Button>
          )}
        </div>
      ) : (
        <div className="overflow-auto border rounded-lg max-h-[70vh]">
          <table className={`text-sm ${forceDesktop ? "min-w-[900px]" : "w-full"}`}>
            <thead>
              <tr className="border-b">
                <SortHeader field="item_name">Item Name</SortHeader>
                {isColumnVisible("category") && <SortHeader field="category">Category</SortHeader>}
                {isColumnVisible("department") && <SortHeader field="department" className={respCol("md")}>Dept</SortHeader>}
                {isColumnVisible("quantity_on_hand") && <SortHeader field="quantity_on_hand">On Hand</SortHeader>}
                {isColumnVisible("on_order") && <th className="text-left px-3 py-2 font-medium sticky top-0 z-20 bg-muted" title="Quantity on a purchase order but not yet received. Counts toward inventory position so an inbound item does not re-trigger Reorder Now.">On Order</th>}
                {isColumnVisible("unit_cost") && <th className="text-left px-3 py-2 font-medium sticky top-0 z-20 bg-muted">Unit Cost</th>}
                {isColumnVisible("abc_class") && <th className="text-center px-3 py-2 font-medium sticky top-0 z-20 bg-muted" title="ABC class by annual dollar usage (burn rate x unit cost x 365). A = the high-value few making up the first ~80% of spend, B = next ~15%, C = final ~5%.">ABC</th>}
                {isColumnVisible("burn_rate") && <SortHeader field="burn_rate">Burn Rate</SortHeader>}
                {isColumnVisible("reorder_point") && <SortHeader field="reorder_point">Par Level</SortHeader>}
                {isColumnVisible("days_remaining") && <SortHeader field="days_remaining">Days Left</SortHeader>}
                {isColumnVisible("stock_status") && <SortHeader field="stock_status">Stock Status</SortHeader>}
                {isColumnVisible("expiration_date") && <SortHeader field="expiration_date">Expiration</SortHeader>}
                {isColumnVisible("vendor") && <SortHeader field="vendor" className={respCol("lg")}>Vendor</SortHeader>}
                {isColumnVisible("barcode") && <SortHeader field="barcode_value" className={respCol("xl")}>Barcode</SortHeader>}
                <th className="text-center px-3 py-2 font-medium w-[80px] sticky top-0 z-20 bg-muted">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.map((item, i) => (
                <tr key={item.id} className={`border-b ${i % 2 === 0 ? "" : "bg-muted/10"}`}>
                  <td className="px-3 py-2 font-medium max-w-[220px]">
                    {/* Item name opens the edit dialog: a width-independent edit
                        affordance (the Actions pencil can scroll off on a wide table). */}
                    <button
                      type="button"
                      className="text-left hover:underline disabled:no-underline disabled:cursor-default"
                      style={{ color: readOnly ? undefined : "#01696F" }}
                      onClick={() => { if (!readOnly) { setEditItem(item); setShowForm(true); } }}
                      disabled={readOnly}
                      title={readOnly ? undefined : "Edit item (price, lead time, vendor, par levels)"}
                      data-testid={`edit-name-${item.id}`}
                    >
                      {item.item_name}
                    </button>
                    <div className="text-xs text-muted-foreground">
                      {item.usage_unit}
                      {item.internal_item_number ? <span data-testid={`internal-item-number-${item.id}`}> &middot; Item # {item.internal_item_number}</span> : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-1 mt-0.5">
                      {item.storage_temp && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300" data-testid={`storage-temp-badge-${item.id}`}>
                          {storageTempLabel(item)}
                        </span>
                      )}
                      {isLotExpired(item) && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300">Expired</span>
                      )}
                    </div>
                  </td>
                  {isColumnVisible("category") && (
                    <td className="px-3 py-2">
                      <Badge variant="outline" className="text-xs">{item.category}</Badge>
                    </td>
                  )}
                  {isColumnVisible("department") && (
                    <td className={`px-3 py-2 text-xs ${respCol("md")}`}>{item.department}</td>
                  )}
                  {isColumnVisible("quantity_on_hand") && (
                    <td className="px-3 py-2 font-mono text-sm" data-testid="onhand-cell">
                      {(() => {
                        // 2026-06-16: show On Hand in count_unit whenever the lab
                        // set a count_unit that differs from usage_unit, REGARDLESS
                        // of pack size. Previously gated on pack_size > 1, which hid
                        // the count_unit (fell back to the usage_unit label, e.g.
                        // "3 eaches") for items counted in boxes at 1 each/box. This
                        // now matches the kiosk + staff portal on-hand displays,
                        // which already label with count_unit at any pack size. The
                        // parenthetical usage_unit total still shows only when
                        // pack_size > 1 (at pack 1 the count equals the usage total,
                        // so it is redundant). Falls back to the usage_unit display
                        // when count_unit is unset or equal to usage_unit.
                        const pack = item.units_per_count_unit && item.units_per_count_unit > 0 ? item.units_per_count_unit : 1;
                        const countUnit = item.count_unit || item.usage_unit || "each";
                        if (countUnit !== item.usage_unit) {
                          const countQty = pack > 1 ? Math.round(item.quantity_on_hand / pack) : item.quantity_on_hand;
                          return (
                            <>
                              {countQty.toLocaleString()} <span className="text-xs text-muted-foreground">{unitLabel(countUnit, countQty)}</span>
                              {pack > 1 && (
                                <div className="text-[10px] text-muted-foreground">({item.quantity_on_hand.toLocaleString()} {unitLabel(item.usage_unit, item.quantity_on_hand)})</div>
                              )}
                            </>
                          );
                        }
                        return <>{item.quantity_on_hand.toLocaleString()} <span className="text-xs text-muted-foreground">{unitLabel(item.usage_unit, item.quantity_on_hand)}</span></>;
                      })()}
                    </td>
                  )}
                  {isColumnVisible("on_order") && (
                    <td className="px-3 py-2 font-mono text-sm">
                      {(item.on_order_qty || 0) > 0 ? (
                        <>
                          {(item.on_order_qty || 0).toLocaleString()} <span className="text-xs text-muted-foreground">{unitLabel(item.usage_unit, item.on_order_qty || 0)}</span>
                          {item.on_order_expected_date && (
                            <div className="text-[10px] text-muted-foreground">ETA {String(item.on_order_expected_date).slice(0, 10)}</div>
                          )}
                        </>
                      ) : <span className="text-muted-foreground">-</span>}
                    </td>
                  )}
                  {isColumnVisible("unit_cost") && (
                    <td className="px-3 py-2 font-mono text-sm">{item.unit_cost ? `$${item.unit_cost.toFixed(2)}` : <span className="text-muted-foreground">-</span>}</td>
                  )}
                  {isColumnVisible("abc_class") && (
                    <td className="px-3 py-2 text-center"><AbcBadge cls={abcClassMap.get(item.id)} /></td>
                  )}
                  {isColumnVisible("burn_rate") && (
                    <td className="px-3 py-2 font-mono text-sm">
                      {item.burn_rate > 0 ? `${item.burn_rate}/day` : <span className="text-muted-foreground">-</span>}
                    </td>
                  )}
                  {isColumnVisible("reorder_point") && (
                    <td className="px-3 py-2 font-mono text-sm text-center" data-testid={`par-cell-${item.id}`}>
                      {item.level_source === "typed" ? (
                        // B18: a typed minimum / maximum drives the reorder signal; the calculated par stays as advice.
                        <span className="inline-flex flex-col items-center leading-tight" title="Typed minimum / maximum. The calculated par from usage is shown below for comparison.">
                          <span>{(item.min_level ?? 0).toLocaleString()} / {(item.max_level ?? 0).toLocaleString()}</span>
                          <span className="font-sans text-[10px] font-semibold text-teal-800 dark:text-teal-300">Min / max</span>
                          <span className="font-sans text-[10px] text-muted-foreground">Calculated {(item.calculated_reorder_point ?? 0).toLocaleString()}</span>
                        </span>
                      ) : item.reorder_point > 0 ? item.reorder_point.toLocaleString() : <span className="text-muted-foreground">-</span>}
                    </td>
                  )}
                  {isColumnVisible("days_remaining") && (
                    <td className="px-3 py-2 text-center"><DaysLeftDisplay item={item} /></td>
                  )}
                  {isColumnVisible("stock_status") && (
                    <td className="px-3 py-2"><StockStatusBadge item={item} /></td>
                  )}
                  {isColumnVisible("expiration_date") && (
                    <td className="px-3 py-2 whitespace-nowrap">
                      <ExpirationBadge expDate={item.expiration_date} />
                    </td>
                  )}
                  {isColumnVisible("vendor") && (
                    <td className={`px-3 py-2 text-xs ${respCol("lg")}`}>{item.vendor ?? "-"}</td>
                  )}
                  {isColumnVisible("barcode") && (
                    <td className={`px-3 py-2 font-mono text-xs whitespace-nowrap ${respCol("xl")}`}>
                      {(item as any).barcode_value || <span className="text-muted-foreground">-</span>}
                    </td>
                  )}
                  <td className="px-3 py-2 text-center">
                    <div className="flex items-center justify-center gap-1">
                      {(item.on_order_qty || 0) > 0 && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          style={{ color: "#01696F" }}
                          title={`Receive ${item.on_order_qty} ${unitLabel(item.usage_unit, item.on_order_qty)} on order`}
                          onClick={() => { setReceiveTarget(item); setReceiveQty(item.on_order_qty || 0); }}
                          disabled={!canRecord}
                          data-testid={`button-receive-${item.id}`}
                        >
                          <PackageCheck size={14} />
                        </Button>
                      )}
                      {isLotExpired(item) && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-red-600 dark:text-red-500"
                          title="Write off expired lot: remove the whole remaining lot from the shelf in one step"
                          onClick={() => setExpiredLotTarget(item)}
                          disabled={!canRecord}
                          data-testid={`button-writeoff-expired-lot-${item.id}`}
                        >
                          <CalendarClock size={14} />
                        </Button>
                      )}
                      {(item.quantity_on_hand || 0) > 0 && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-amber-600 dark:text-amber-500"
                          title="Write off expired or damaged stock"
                          onClick={() => { setWriteOffTarget(item); setWriteOffQty(item.quantity_on_hand || 0); setWriteOffReason("expired"); }}
                          disabled={!canRecord}
                          data-testid={`button-writeoff-${item.id}`}
                        >
                          <PackageX size={14} />
                        </Button>
                      )}
                      <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground" title="Print this item's barcode label (Code 128, Avery 5160)" onClick={() => printItemLabel(item)} disabled={printingLabelId === item.id} data-testid={`button-print-label-${item.id}`} data-fn="export">
                        <Barcode size={13} />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground" title="View lots: lot number and expiration of each batch on hand" onClick={() => openLots(item)} data-testid={`button-lots-${item.id}`}>
                        <Layers size={13} />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => { setEditItem(item); setShowForm(true); }} disabled={readOnly}>
                        <Edit2 size={13} />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => setDeleteTarget(item)} disabled={readOnly} data-fn="delete">
                        <Trash2 size={13} />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Showing count */}
      {filteredItems.length > 0 && (
        <div className="text-xs text-muted-foreground mt-2">
          Showing {filteredItems.length} of {items.length} items
        </div>
      )}

      {/* Add/Edit Dialog */}
      <ItemFormDialog
        open={showForm}
        onClose={() => { setShowForm(false); setEditItem(null); setFormPrefill(null); }}
        onSave={handleSave}
        editItem={editItem}
        inventory={items}
        consumptionSummary={consumptionSummary}
        viewingDepartment={filterDept}
        prefill={formPrefill}
      />

      {/* Lots dialog: a product's child lots (lot # + expiration + qty), oldest-
          expiration first. Stock depletes oldest-first (FEFO). */}
      <Dialog open={!!lotsTarget} onOpenChange={(o) => { if (!o) setLotsTarget(null); }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Layers size={16} /> Lots{lotsTarget ? `: ${lotsTarget.item_name}` : ""}</DialogTitle>
          </DialogHeader>
          {lotsLoading ? (
            <div className="py-6 text-center text-sm text-muted-foreground">Loading lots...</div>
          ) : lotsData.length === 0 ? (
            <div className="py-6 text-center text-sm text-muted-foreground">No lots recorded for this product yet.</div>
          ) : (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">Oldest expiration first. Stock is used and written off oldest-first (FEFO).</p>
              <table className="w-full text-sm" data-testid="lots-table">
                <thead>
                  <tr className="text-left text-xs uppercase text-muted-foreground border-b">
                    <th className="py-1.5 pr-3">Lot #</th>
                    <th className="py-1.5 pr-3">Expires</th>
                    <th className="py-1.5 pr-3 text-right">On hand</th>
                    <th className="py-1.5">In use</th>
                  </tr>
                </thead>
                <tbody>
                  {lotsData.map((l, i) => {
                    const open = lotUse.find(r => !r.out_of_use_date && (r.lot_number || "") === (l.lot_number || ""));
                    return (
                    <tr key={l.id} className="border-b last:border-0">
                      <td className="py-1.5 pr-3 font-mono text-xs">{l.lot_number || <span className="text-muted-foreground">(no lot #)</span>}</td>
                      <td className="py-1.5 pr-3">{l.expiration_date || <span className="text-muted-foreground">-</span>}{i === 0 && lotsData.length > 1 && <span className="ml-1.5 text-[10px] text-emerald-700">use first</span>}</td>
                      <td className="py-1.5 pr-3 text-right font-mono">{l.quantity.toLocaleString()} {unitLabel(lotsTarget?.usage_unit, l.quantity)}</td>
                      <td className="py-1.5 text-xs" data-testid={`lot-use-cell-${l.id}`}>
                        {open ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-emerald-700 dark:text-emerald-400">Since {open.in_use_date}</span>
                            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={!canRecord || lotUseBusy} onClick={() => takeLotOutOfUse(open)} data-testid={`button-lot-out-of-use-${l.id}`}>Take out of use</Button>
                          </div>
                        ) : (
                          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={!canRecord || lotUseBusy} onClick={() => putLotInUse(l)} data-testid={`button-lot-in-use-${l.id}`}>Put in use</Button>
                        )}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="flex flex-wrap items-end gap-3 rounded-md border border-border bg-muted/30 p-2 text-xs">
                <label className="flex flex-col gap-1" htmlFor="lot-use-date">
                  <span className="text-muted-foreground">Date for in use / out of use</span>
                  <Input id="lot-use-date" type="date" className="h-8 w-[9.5rem] text-xs" value={lotUseDate} max={new Date().toLocaleDateString("en-CA")} onChange={e => setLotUseDate(e.target.value)} data-testid="lot-use-date" />
                </label>
                <label className="flex flex-col gap-1" htmlFor="lot-use-reason">
                  <span className="text-muted-foreground">Reason taken out of use</span>
                  <select id="lot-use-reason" className="h-8 rounded-md border border-border bg-background px-2 text-xs" value={lotUseReason} onChange={e => setLotUseReason(e.target.value)} data-testid="lot-use-reason">
                    <option value="finished">Finished (used up)</option>
                    <option value="expired">Expired</option>
                    <option value="recalled">Recalled</option>
                    <option value="qc_failure">QC failure</option>
                    <option value="damaged">Damaged</option>
                    <option value="other">Other</option>
                  </select>
                </label>
              </div>
            </div>
          )}
          {!lotsLoading && lotUse.length > 0 && (
            <div className="space-y-1.5" data-testid="lot-use-history">
              <p className="text-xs font-medium text-foreground">In-use history</p>
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left uppercase text-muted-foreground border-b">
                    <th className="py-1 pr-2">Lot #</th>
                    <th className="py-1 pr-2">In use</th>
                    <th className="py-1 pr-2">Out of use</th>
                    <th className="py-1">Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {lotUse.map(r => (
                    <tr key={r.id} className="border-b last:border-0">
                      <td className="py-1 pr-2 font-mono">{r.lot_number || "(no lot #)"}</td>
                      <td className="py-1 pr-2">{r.in_use_date}{r.in_use_by_name ? ` (${r.in_use_by_name})` : ""}</td>
                      <td className="py-1 pr-2">{r.out_of_use_date ? `${r.out_of_use_date}${r.out_of_use_by_name ? ` (${r.out_of_use_by_name})` : ""}` : <span className="text-emerald-700 dark:text-emerald-400">still in use</span>}</td>
                      <td className="py-1">{r.out_of_use_reason ? ({ finished: "Finished", expired: "Expired", recalled: "Recalled", qc_failure: "QC failure", damaged: "Damaged", other: "Other" } as Record<string, string>)[r.out_of_use_reason] || r.out_of_use_reason : "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* parking-lot #29 Phase 3B: camera scanner modal.
          Reuses the existing API_BASE + authHeaders + activeLabId, and
          passes the live inventory list down so the "bind to item"
          picker on unknown barcodes can filter for unbound items. */}
      <BarcodeScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        mode="scan"
        apiBase={API_BASE}
        authHeaders={authHeaders}
        inventory={items}
        activeLabId={activeLabId}
        onScanComplete={loadItems}
        canEditItems={!readOnly}
        onCreateFromScan={(scan) => {
          setEditItem(null);
          setFormPrefill({ gtin: scan.gtin, lot_number: scan.lot ?? "", expiration_date: scan.expiry ?? "" });
          setShowForm(true);
        }}
      />

      <InventoryCountWorkflow
        open={countWorkflowOpen}
        onClose={() => {
          setCountWorkflowOpen(false);
          loadItems();
        }}
        authHeaders={authHeaders}
        lookupPath={`${API_BASE}/api/inventory/items/by-barcode`}
        adjustItemBasePath={`${API_BASE}/api/inventory`}
        extraAdjustBody={{}}
        signerWarning={null}
        onAdjustComplete={(_updated: CountItem) => {
          // Refresh on close handles the list update
        }}
      />


      {/* Delete Confirmation */}
      {/* Pfizer demo item 5: confirm removal of the whole expired lot. */}
      <AlertDialog open={!!expiredLotTarget} onOpenChange={(o) => { if (!o) setExpiredLotTarget(null); }}>
        <AlertDialogContent data-testid="writeoff-expired-lot-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Write off expired lot</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="text-sm">
                <p className="mb-2">Remove the entire expired lot from the shelf. This records the whole remaining quantity as expired waste; it appears in the audit trail, the wastage report, and the valuation trend.</p>
                {expiredLotTarget && (
                  <ul className="list-disc pl-5 space-y-0.5">
                    <li>{expiredLotTarget.item_name}{expiredLotTarget.lot_number ? ` (lot ${expiredLotTarget.lot_number})` : ""}</li>
                    <li>Quantity: {expiredLotTarget.quantity_on_hand} {unitLabel(expiredLotTarget.usage_unit, expiredLotTarget.quantity_on_hand || 0)}</li>
                    <li>Expiration: {expiredLotTarget.expiration_date}</li>
                    <li>Loss: {wasteMoney((expiredLotTarget.quantity_on_hand || 0) * (expiredLotTarget.unit_cost || 0))}</li>
                  </ul>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleWriteOffExpiredLot} className="bg-red-600 hover:bg-red-700 focus:ring-red-600" data-testid="writeoff-expired-lot-confirm">Write off lot</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!deleteTarget} onOpenChange={() => setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete item?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget ? `Delete "${deleteTarget.item_name}"? This cannot be undone.` : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Receive against PO. Moves received qty from on-order into on-hand via
          the dedicated /receive endpoint. Defaults to the full open PO. */}
      <Dialog open={!!receiveTarget} onOpenChange={(o) => { if (!o) { setReceiveTarget(null); setReceiveDocUrl(""); setReceiveLot(""); setReceiveExp(""); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Receive stock</DialogTitle>
          </DialogHeader>
          {receiveTarget && (
            <div className="space-y-3">
              <div className="text-sm">
                <div className="font-medium">{receiveTarget.item_name}</div>
                <div className="text-muted-foreground">
                  {receiveTarget.on_order_qty} {unitLabel(receiveTarget.usage_unit, receiveTarget.on_order_qty)} on order
                  {receiveTarget.on_order_expected_date ? ` · ETA ${String(receiveTarget.on_order_expected_date).slice(0, 10)}` : ""}
                </div>
              </div>
              <div className="space-y-1.5">
                <Label>Quantity received ({unitLabel(receiveTarget.usage_unit)})</Label>
                <DecimalInput
                  value={receiveQty}
                  onChangeNumber={setReceiveQty}
                  fallback={0}
                  min={0}
                  data-testid="receive-qty-input"
                />
                <p className="text-xs text-muted-foreground">
                  Moves into on-hand. Remaining stays on order. New on-hand: {((receiveTarget.quantity_on_hand || 0) + receiveQty).toLocaleString()} {unitLabel(receiveTarget.usage_unit, (receiveTarget.quantity_on_hand || 0) + receiveQty)}.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>Lot # (optional)</Label>
                  <Input
                    type="text"
                    placeholder="Lot, or scan the box"
                    value={receiveLot}
                    onChange={(e) => setReceiveLot(e.target.value)}
                    onKeyDown={(e) => {
                      if (insertGsOnCtrlBracket(e, setReceiveLot)) return;
                      if (e.key === "Enter") { e.preventDefault(); fillReceiveFromScan(receiveLot); }
                    }}
                    onBlur={() => fillReceiveFromScan(receiveLot)}
                    data-testid="receive-lot-input"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Expiration (optional)</Label>
                  <Input
                    type="date"
                    value={receiveExp}
                    onChange={(e) => setReceiveExp(e.target.value)}
                    data-testid="receive-exp-input"
                  />
                </div>
              </div>
              <p className="-mt-1 text-xs text-muted-foreground">
                A lot or expiry different from the current stock is tracked as its own lot-row.
              </p>
              {receiveScanNote && (
                <p className="-mt-1 rounded border border-teal-300 bg-teal-50 p-2 text-xs dark:border-teal-800 dark:bg-teal-950/40" data-testid="receive-scan-note">{receiveScanNote}</p>
              )}
              <div className="space-y-1.5">
                <Label>Document link (optional)</Label>
                <Input
                  type="url"
                  placeholder="https://... PO, packing slip, or invoice"
                  value={receiveDocUrl}
                  onChange={(e) => setReceiveDocUrl(e.target.value)}
                  data-testid="receive-docurl-input"
                />
                <p className="text-xs text-muted-foreground">
                  Link to the order paperwork. URL only, no file upload; the document stays in your own system.
                </p>
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <Button variant="outline" onClick={() => { setReceiveTarget(null); setReceiveDocUrl(""); setReceiveLot(""); setReceiveExp(""); }}>Cancel</Button>
                <Button
                  onClick={handleReceive}
                  disabled={receiveQty <= 0 || receiveQty > (receiveTarget.on_order_qty || 0)}
                  style={{ backgroundColor: "#01696F" }}
                  data-testid="receive-confirm"
                >
                  Receive
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Write off (waste capture). Reason defaults to Expired; qty defaults to
          the full lot on hand. Shows the dollar value being written off. */}
      <Dialog open={!!writeOffTarget} onOpenChange={(o) => { if (!o) setWriteOffTarget(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Write off stock</DialogTitle>
          </DialogHeader>
          {writeOffTarget && (
            <div className="space-y-3">
              <div className="text-sm">
                <div className="font-medium">{writeOffTarget.item_name}</div>
                <div className="text-muted-foreground">
                  {writeOffTarget.quantity_on_hand} {unitLabel(writeOffTarget.usage_unit, writeOffTarget.quantity_on_hand)} on hand
                  {writeOffTarget.unit_cost ? ` at $${writeOffTarget.unit_cost.toFixed(2)} each` : ""}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>Reason</Label>
                  <Select value={writeOffReason} onValueChange={setWriteOffReason}>
                    <SelectTrigger data-testid="writeoff-reason-select"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="expired">Expired</SelectItem>
                      <SelectItem value="damaged">Damaged</SelectItem>
                      <SelectItem value="recalled">Recalled</SelectItem>
                      <SelectItem value="lost">Lost</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>Quantity ({unitLabel(writeOffTarget.usage_unit)})</Label>
                  <DecimalInput
                    value={writeOffQty}
                    onChangeNumber={setWriteOffQty}
                    fallback={0}
                    min={0}
                    data-testid="writeoff-qty-input"
                  />
                </div>
              </div>
              <div className="text-xs font-mono p-2 rounded-md bg-muted/40" data-testid="writeoff-value">
                Waste value: ${((writeOffTarget.unit_cost || 0) * writeOffQty).toFixed(2)} (recorded against this month)
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <Button variant="outline" onClick={() => setWriteOffTarget(null)}>Cancel</Button>
                <Button
                  onClick={handleWriteOff}
                  disabled={writeOffQty <= 0 || writeOffQty > (writeOffTarget.quantity_on_hand || 0)}
                  className="bg-amber-600 text-white hover:bg-amber-700"
                  data-testid="writeoff-confirm"
                >
                  Write off
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Sage Intacct export setup: the per-location mapping that makes the CSV
          match the customer's Purchasing import template exactly. Config edit,
          not code change. */}
      <Dialog open={intacctSetupOpen} onOpenChange={setIntacctSetupOpen}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Sage Intacct export setup</DialogTitle>
          </DialogHeader>
          <div className="space-y-5 text-sm">
            <p className="text-muted-foreground">
              Map your reorder list to your Sage Intacct Purchasing import template. Header
              names and IDs must match your Intacct template and master data exactly. Upload the
              exported file under Company &gt; Setup &gt; Import Data.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Transaction definition</Label>
                <Input value={fTxnDef} onChange={(e) => setFTxnDef(e.target.value)} placeholder="e.g. Purchase Requisition" data-testid="intacct-txn-def" />
              </div>
              <div>
                <Label className="text-xs">Date format</Label>
                <Select value={fDateFmt} onValueChange={setFDateFmt}>
                  <SelectTrigger data-testid="intacct-date-format"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="MM/DD/YYYY">MM/DD/YYYY</SelectItem>
                    <SelectItem value="DD/MM/YYYY">DD/MM/YYYY</SelectItem>
                    <SelectItem value="YYYY-MM-DD">YYYY-MM-DD</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="sm:col-span-2">
                <Label className="text-xs">Default GL account</Label>
                <Input value={fGl} onChange={(e) => setFGl(e.target.value)} placeholder="e.g. 5000" data-testid="intacct-gl-account" />
                <p className="text-[11px] text-muted-foreground mt-1">Used on account-based lines (items with no Intacct Item ID).</p>
              </div>
            </div>

            {/* Dimensions */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <Label className="text-xs font-semibold">Dimension defaults</Label>
                <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setFDims([...fDims, { key: "", value: "" }])}>
                  <Plus size={12} className="mr-1" /> Add dimension
                </Button>
              </div>
              <div className="space-y-2">
                {fDims.map((d, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <Input className="flex-1" value={d.key} placeholder="key (e.g. location_id)" onChange={(e) => setFDims(fDims.map((x, j) => j === i ? { ...x, key: e.target.value } : x))} />
                    <Input className="flex-1" value={d.value} placeholder="value (e.g. SC-ED)" onChange={(e) => setFDims(fDims.map((x, j) => j === i ? { ...x, value: e.target.value } : x))} data-testid={`intacct-dim-value-${i}`} />
                    <Button size="sm" variant="ghost" className="px-2" onClick={() => setFDims(fDims.filter((_, j) => j !== i))}><Trash2 size={13} /></Button>
                  </div>
                ))}
                {fDims.length === 0 && <p className="text-xs text-muted-foreground">No dimensions. Add Location/Department IDs your template requires.</p>}
              </div>
            </div>

            {/* Template columns */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <Label className="text-xs font-semibold">Template columns (Intacct header &rarr; source)</Label>
                <div className="flex gap-1">
                  <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setFCols(STARTER_COLS.map(c => ({ ...c })))}>Load starter</Button>
                  <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setFCols([...fCols, { header: "", source: "item_name" }])}>
                    <Plus size={12} className="mr-1" /> Add column
                  </Button>
                </div>
              </div>
              <div className="space-y-2">
                {fCols.map((c, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <Input className="flex-1" value={c.header} placeholder="Exact Intacct header" onChange={(e) => setFCols(fCols.map((x, j) => j === i ? { ...x, header: e.target.value } : x))} data-testid={`intacct-col-header-${i}`} />
                    <Select value={c.source} onValueChange={(v) => setFCols(fCols.map((x, j) => j === i ? { ...x, source: v } : x))}>
                      <SelectTrigger className="flex-1"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {INTACCT_SOURCES.map(s => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <Button size="sm" variant="ghost" className="px-2" onClick={() => setFCols(fCols.filter((_, j) => j !== i))}><Trash2 size={13} /></Button>
                  </div>
                ))}
                {fCols.length === 0 && <p className="text-xs text-muted-foreground">No columns mapped. Add the headers from your Intacct template, in order.</p>}
              </div>
            </div>

            {/* Vendor Intacct IDs */}
            <div>
              <Label className="text-xs font-semibold">Vendor Sage Intacct IDs</Label>
              <p className="text-[11px] text-muted-foreground mb-1.5">Each must match an existing Intacct vendor record exactly (case-sensitive).</p>
              <div className="space-y-2">
                {intacctVendorRows.map((v) => (
                  <div key={v.id} className="flex items-center gap-2">
                    <span className="flex-1 text-xs truncate">{v.name}</span>
                    <Input className="flex-1" value={fVendorIds[v.id] ?? ""} placeholder="Intacct Vendor ID" onChange={(e) => setFVendorIds({ ...fVendorIds, [v.id]: e.target.value })} data-testid={`intacct-vendor-id-${v.id}`} />
                  </div>
                ))}
                {intacctVendorRows.length === 0 && <p className="text-xs text-muted-foreground">No vendors in the directory yet. Add vendors first.</p>}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setIntacctSetupOpen(false)}>Cancel</Button>
              <Button onClick={saveIntacctSetup} disabled={savingIntacct} data-testid="intacct-save-button">
                {savingIntacct ? "Saving..." : "Save setup"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Count History: every recorded physical count per item, with a true burn
          rate reconciled against the counts. Read-only; export to Excel. */}
      <Dialog open={countHistoryOpen} onOpenChange={setCountHistoryOpen}>
        <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto" data-testid="count-history-dialog">
          <DialogHeader>
            <DialogTitle>Count History</DialogTitle>
          </DialogHeader>
          <div className="flex items-center justify-between mb-3 gap-2 flex-wrap">
            <p className="text-xs text-muted-foreground max-w-lg">
              Every physical count recorded in the last 365 days, with who took it and when. True burn per day is calculated from the counts themselves (prior count plus receipts minus new count) and needs at least two counts per item.
            </p>
            <Button size="sm" variant="outline" onClick={downloadCountHistoryXlsx} disabled={countHistoryRows.length === 0} data-testid="count-history-export-button" data-fn="export">
              <FileSpreadsheet size={14} className="mr-1.5" /> Export Excel
            </Button>
          </div>
          {countHistoryLoading ? (
            <p className="text-sm text-muted-foreground py-8 text-center">Loading count history...</p>
          ) : countHistoryRows.length === 0 ? (
            <p className="text-sm text-muted-foreground py-8 text-center" data-testid="count-history-empty">
              No counts recorded yet. Counts appear here as staff record inventory counts with their staff login. History accrues from the day this feature went live; earlier counts were not recorded.
            </p>
          ) : (
            <div className="overflow-x-auto border border-border rounded-md">
              <table className="w-full text-xs">
                <thead className="bg-muted/50">
                  <tr className="text-left">
                    <th className="p-2">Item</th>
                    <th className="p-2">Count Date</th>
                    <th className="p-2 text-right">Counted</th>
                    <th className="p-2 text-right">Prior</th>
                    <th className="p-2 text-right">Change</th>
                    <th className="p-2">Counted By</th>
                    <th className="p-2">Source</th>
                    <th className="p-2 text-right">True Burn/day</th>
                  </tr>
                </thead>
                <tbody>
                  {countHistoryRows.map((r: any, i: number) => (
                    <tr key={i} className="border-t border-border">
                      <td className="p-2">{r.item_name}</td>
                      <td className="p-2 font-mono">{labDayOf(r.occurred_at)}</td>
                      <td className="p-2 text-right font-mono">{r.counted_qty}</td>
                      <td className="p-2 text-right font-mono">{r.previous_qty ?? ""}</td>
                      <td className="p-2 text-right font-mono">{r.delta == null ? "" : (r.delta > 0 ? `+${r.delta}` : r.delta)}</td>
                      <td className="p-2">{r.counted_by ?? ""}</td>
                      <td className="p-2">{r.source === "kiosk" ? "Count kiosk" : r.source === "staff_portal" ? "Staff login" : r.source}</td>
                      <td className="p-2 text-right font-mono">{r.true_burn == null ? "" : `${r.true_burn} ${r.count_unit || ""}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Wastage and Losses: everything written off (expired / damaged / recalled
          / lost), grouped by item and ranked by dollars lost. Read-only; export
          to PDF or Excel. */}
      <Dialog open={wasteOpen} onOpenChange={setWasteOpen}>
        <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto" data-testid="wastage-report-dialog">
          <DialogHeader>
            <DialogTitle>Wastage and losses</DialogTitle>
          </DialogHeader>
          <div className="flex flex-wrap items-end gap-3 mb-4">
            <div className="flex flex-col gap-1">
              <Label className="text-xs text-muted-foreground">From</Label>
              <Input type="date" value={wasteSince} onChange={(e) => setWasteSince(e.target.value)} className="h-9 w-40" data-testid="wastage-since" />
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs text-muted-foreground">To</Label>
              <Input type="date" value={wasteUntil} onChange={(e) => setWasteUntil(e.target.value)} className="h-9 w-40" data-testid="wastage-until" />
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs text-muted-foreground">Reason</Label>
              <Select value={wasteReason} onValueChange={setWasteReason}>
                <SelectTrigger className="h-9 w-36" data-testid="wastage-reason"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All reasons</SelectItem>
                  <SelectItem value="expired">Expired</SelectItem>
                  <SelectItem value="damaged">Damaged</SelectItem>
                  <SelectItem value="recalled">Recalled</SelectItem>
                  <SelectItem value="lost">Lost</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex-1" />
            <Button size="sm" variant="outline" onClick={() => downloadWaste("pdf")} disabled={wasteExporting !== null || !wasteReport?.summary?.event_count} data-testid="wastage-export-pdf" data-fn="export">
              <FileText size={14} className="mr-1.5" /> {wasteExporting === "pdf" ? "Generating..." : "Export PDF"}
            </Button>
            <Button size="sm" variant="outline" onClick={() => downloadWaste("xlsx")} disabled={wasteExporting !== null || !wasteReport?.summary?.event_count} data-testid="wastage-export-xlsx" data-fn="export">
              <FileSpreadsheet size={14} className="mr-1.5" /> {wasteExporting === "xlsx" ? "Generating..." : "Export Excel"}
            </Button>
          </div>
          {wasteLoading ? (
            <p className="text-sm text-muted-foreground py-8 text-center">Loading wastage report...</p>
          ) : !wasteReport || (wasteReport.summary?.event_count ?? 0) === 0 ? (
            <p className="text-sm text-muted-foreground py-8 text-center" data-testid="wastage-empty">
              No write-offs recorded for this period. Losses appear here as items are written off (expired, damaged, recalled, or lost) from the inventory table.
            </p>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
                <div className="rounded-lg bg-muted/40 p-3">
                  <div className="text-xs text-muted-foreground">Total loss</div>
                  <div className="text-2xl font-semibold" data-testid="wastage-total-loss">{wasteMoney(wasteReport.summary.total_loss)}</div>
                </div>
                <div className="rounded-lg bg-muted/40 p-3">
                  <div className="text-xs text-muted-foreground">Write-off events</div>
                  <div className="text-2xl font-semibold">{wasteReport.summary.event_count}</div>
                </div>
                <div className="rounded-lg bg-muted/40 p-3">
                  <div className="text-xs text-muted-foreground">Items affected</div>
                  <div className="text-2xl font-semibold">{wasteReport.summary.item_count}</div>
                </div>
                <div className="rounded-lg bg-muted/40 p-3">
                  <div className="text-xs text-muted-foreground">Largest loss</div>
                  <div className="text-sm font-medium truncate" title={wasteReport.summary.top_item?.item_name}>{wasteReport.summary.top_item?.item_name}</div>
                  <div className="text-xs text-muted-foreground">{wasteMoney(wasteReport.summary.top_item?.loss || 0)}</div>
                </div>
              </div>
              {wasteReport.summary.by_reason?.length > 0 && wasteReport.summary.total_loss > 0 && (
                <div className="mb-4">
                  <div className="text-xs text-muted-foreground mb-1">Loss by reason</div>
                  <div className="flex h-3.5 rounded overflow-hidden">
                    {wasteReport.summary.by_reason.map((r: any) => (
                      <div key={r.reason} style={{ width: `${(r.value / wasteReport.summary.total_loss) * 100}%`, background: WASTE_REASON_COLOR[r.label] || "#6b7280" }} title={`${r.label} ${wasteMoney(r.value)}`} />
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-4 mt-2 text-xs text-muted-foreground">
                    {wasteReport.summary.by_reason.map((r: any) => (
                      <span key={r.reason} className="flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-sm" style={{ background: WASTE_REASON_COLOR[r.label] || "#6b7280" }} />
                        {r.label} {wasteMoney(r.value)} ({r.events})
                      </span>
                    ))}
                  </div>
                </div>
              )}
              <div className="overflow-x-auto border border-border rounded-md">
                <table className="w-full text-xs">
                  <thead className="bg-muted/50">
                    <tr className="text-left">
                      <th className="p-2">Item</th>
                      <th className="p-2">Reason(s)</th>
                      <th className="p-2 text-right">Events</th>
                      <th className="p-2 text-right">Qty</th>
                      <th className="p-2 text-right">Unit cost</th>
                      <th className="p-2 text-right">Loss</th>
                      <th className="p-2 text-right">Share</th>
                    </tr>
                  </thead>
                  <tbody>
                    {wasteReport.by_item.map((g: any, i: number) => (
                      <tr key={i} className="border-t border-border" data-testid="wastage-row">
                        <td className="p-2">
                          <div>{g.item_name}</div>
                          <div className="text-[11px] text-muted-foreground">{[g.department, g.vendor].filter(Boolean).join(" · ")}</div>
                        </td>
                        <td className="p-2">
                          <div className="flex flex-wrap gap-1">
                            {g.reasons.map((rl: string) => (
                              <span key={rl} className={`px-1.5 py-0.5 rounded text-[11px] ${WASTE_REASON_PILL[rl] || "bg-muted text-muted-foreground"}`}>{rl}</span>
                            ))}
                          </div>
                        </td>
                        <td className="p-2 text-right font-mono">{g.events}</td>
                        <td className="p-2 text-right font-mono">{g.qty}</td>
                        <td className="p-2 text-right font-mono">{g.unit_cost == null ? "" : wasteMoney(g.unit_cost)}</td>
                        <td className="p-2 text-right font-mono font-medium">{wasteMoney(g.loss)}</td>
                        <td className="p-2 text-right font-mono">{g.share_pct}%</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-border font-medium">
                      <td className="p-2" colSpan={2}>Total</td>
                      <td className="p-2 text-right font-mono">{wasteReport.summary.event_count}</td>
                      <td className="p-2"></td>
                      <td className="p-2"></td>
                      <td className="p-2 text-right font-mono">{wasteMoney(wasteReport.summary.total_loss)}</td>
                      <td className="p-2 text-right font-mono">100%</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Preflight block: the server refused to emit a file Intacct would reject;
          show exactly what is missing. */}
      <AlertDialog open={!!intacctPreflight} onOpenChange={(o) => { if (!o) setIntacctPreflight(null); }}>
        <AlertDialogContent data-testid="intacct-preflight-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Finish Sage Intacct setup first</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="text-sm">
                <p className="mb-2">The export was blocked so Sage Intacct will not reject the upload. Resolve:</p>
                <ul className="list-disc pl-5 space-y-1">
                  {(intacctPreflight || []).map((m, i) => <li key={i}>{m}</li>)}
                </ul>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Close</AlertDialogCancel>
            <AlertDialogAction onClick={() => { setIntacctPreflight(null); openIntacctSetup(); }}>Open setup</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
