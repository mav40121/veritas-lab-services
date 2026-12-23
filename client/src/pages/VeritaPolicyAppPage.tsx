import React, { useState, useEffect, useCallback, useRef } from "react";
import { labTodayIso } from "@/lib/labDate";
import { useAuth } from "@/components/AuthContext";
import { ModuleHowToCard } from "@/components/ModuleHowToCard";
import { useIsReadOnly } from "@/components/SubscriptionBanner";
import { useDcManualLimit } from "@/hooks/useDcManualLimit";
import { useToast } from "@/hooks/use-toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Lock, Download, ChevronDown, ChevronUp, Search, ChevronRight, FileText, Plus, Trash2 } from "lucide-react";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { VeritaPolicyTabs } from "@/components/VeritaPolicyTabs";
import { ClinicPrice } from "@/components/ClinicPrice";

// ── Types ──────────────────────────────────────────────────────────────────────
interface PolicySettings {
  id?: number;
  user_id?: number;
  has_blood_bank: number;
  has_transplant: number;
  has_microbiology: number;
  has_maternal_serum: number;
  is_independent: number;
  waived_only: number;
  accreditation_body: string;
  accreditation_choice?: string;  // 'TJC' | 'CAP' | 'AABB' | 'COLA' | 'CAP+AABB' | 'CLIA'
  setup_complete: number;
}

const CHOICE_LABEL: Record<string, string> = {
  TJC: "TJC",
  CAP: "CAP",
  AABB: "AABB",
  COLA: "COLA",
  "CAP+AABB": "CAP + AABB",
  CLIA: "CLIA",
};

// Master List policy row -- mirrors the polished 58-row Excel.
interface MasterPolicy {
  policy_id: string;
  policy_name: string;
  section: string;
  subspecialty: string;
  service_line: string;
  description: string;
  cfr_citations: string;
  ao_citations: { label: string; value: string }[];
  notes: string;
  status: string;            // 'not_started' | 'in_progress' | 'complete' | 'na'
  is_na: boolean;
  na_reason: string | null;
  our_policy_name: string | null;
  user_notes: string | null;
  updated_at: string | null;
}

interface Summary {
  total: number;
  complete: number;
  in_progress: number;
  not_started: number;
  na: number;
  applicable: number;
  score: number;
  ao_label: string;
}

// ── Status config ──────────────────────────────────────────────────────────────
const STATUS_CONFIG: Record<string, { label: string; color: string }> = {
  not_started: { label: "Not Started", color: "bg-muted text-muted-foreground" },
  in_progress: { label: "In Progress", color: "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400" },
  complete:    { label: "Complete",    color: "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400" },
  na:          { label: "N/A",         color: "bg-muted/50 text-muted-foreground" },
};

const DEFAULT_SETTINGS: PolicySettings = {
  has_blood_bank: 1,
  has_transplant: 0,
  has_microbiology: 1,
  has_maternal_serum: 0,
  is_independent: 0,
  waived_only: 0,
  accreditation_body: "clia",
  accreditation_choice: "CLIA",
  setup_complete: 1,
};

// ── Toggle switch component ────────────────────────────────────────────────────
function Toggle({ checked, onChange, disabled }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors
        ${checked ? "bg-primary" : "bg-muted"}
        ${disabled ? "opacity-50 cursor-not-allowed" : ""}
        focus:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
    >
      <span className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${checked ? "translate-x-4" : "translate-x-0"}`} />
    </button>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────
export default function VeritaPolicyAppPage() {
  const { user, isLoggedIn } = useAuth();
  // B17: an editor limited to chosen manuals changes nothing that covers the whole lab here (shared/dcManualLimit.ts).
  const dcLimited = useDcManualLimit().limited;
  const isReadOnly = useIsReadOnly('veritapolicy') || dcLimited;
  const { toast } = useToast();

  // Multi-Lab Tier 2 Phase 3.2b: route the in-app reads/writes to the
  // lab-scoped variants when on /labs/:labId/veritapolicy-app. Excel and
  // PDF downloads stay on the legacy URL for now; they will flip in a
  // follow-up once a multi-lab user requests per-lab exports.
  const activeLabId = useActiveLabId();
  const policyApi = activeLabId
    ? `${API_BASE}/api/labs/${activeLabId}/veritapolicy`
    : `${API_BASE}/api/veritapolicy`;

  const hasPlanAccess = !!user && ["annual", "professional", "lab", "complete", "veritamap", "veritascan", "veritacomp", "clinic", "waived", "community", "hospital", "large_hospital", "enterprise"].includes(user.plan);

  const [settings, setSettings] = useState<PolicySettings>(DEFAULT_SETTINGS);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [policies, setPolicies] = useState<MasterPolicy[]>([]);
  const [aoColumns, setAoColumns] = useState<string[]>([]);
  const [aoLabel, setAoLabel] = useState<string>("CLIA only");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [downloadingMasterList, setDownloadingMasterList] = useState(false);
  const [loading, setLoading] = useState(true);

  // Filter/search state
  const [search, setSearch] = useState("");
  const [filterStatus, setFilterStatus] = useState("all");
  const [filterSection, setFilterSection] = useState("all");
  const [filterServiceLine, setFilterServiceLine] = useState("all");
  // #47: per-lab "hide N/A" master-list view toggle. Opt-in, default off; keyed by
  // activeLabId and re-read on lab switch so the choice never bleeds across labs.
  const [hideNa, setHideNa] = useState(false);
  useEffect(() => {
    if (activeLabId == null) { setHideNa(false); return; }
    try { setHideNa(localStorage.getItem(`vp_hide_na_${activeLabId}`) === "1"); }
    catch { setHideNa(false); }
  }, [activeLabId]);
  const toggleHideNa = (v: boolean) => {
    setHideNa(v);
    try { if (activeLabId != null) localStorage.setItem(`vp_hide_na_${activeLabId}`, v ? "1" : "0"); } catch {}
  };
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());
  const [editingPolicyName, setEditingPolicyName] = useState<Record<string, string>>({});
  const [bulkConfirm, setBulkConfirm] = useState<{ section: string; rows: MasterPolicy[]; markNa: boolean } | null>(null);
  const [bulkApplying, setBulkApplying] = useState(false);
  const [downloadingDocx, setDownloadingDocx] = useState<Record<string, boolean>>({});
  const [downloadingBundle, setDownloadingBundle] = useState(false);
  const [hasCustomTemplate, setHasCustomTemplate] = useState<{ count: number } | null>(null);
  const [addCustomOpen, setAddCustomOpen] = useState(false);
  const [addCustomForm, setAddCustomForm] = useState({ policy_name: "", section: "", cap_citations: "", cfr_citations: "", notes: "" });
  const [savingCustom, setSavingCustom] = useState(false);
  // Opt-in "UNCONTROLLED COPY" watermark on downloaded Word starters. Off by
  // default: the in-system copy is the controlled master, so a watermark only
  // goes on hand-out / printed copies when the user asks for it.
  const [uncontrolledCopy, setUncontrolledCopy] = useState(false);

  const settingsSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [settingsRes, summaryRes, listRes] = await Promise.all([
        fetch(`${policyApi}/settings`, { headers: authHeaders() }),
        fetch(`${policyApi}/master-list/summary`, { headers: authHeaders() }),
        fetch(`${policyApi}/master-list`, { headers: authHeaders() }),
      ]);
      const [s, sum, list] = await Promise.all([settingsRes.json(), summaryRes.json(), listRes.json()]);
      setSettings({ ...DEFAULT_SETTINGS, ...s });
      setSummary(sum);
      setPolicies(list.rows || []);
      setAoColumns(list.ao_columns || []);
      setAoLabel(list.ao_label || "CLIA only");
      if (!s.setup_complete) setSettingsOpen(true);
    } catch {
      toast({ title: "Error loading data", variant: "destructive" });
    } finally {
      setLoading(false);
    }
    // policyApi is derived from activeLabId; include it so loadAll is
    // recreated on a lab switch and the effect below re-fires, reloading the
    // new lab's settings/summary/master-list instead of the prior lab's.
  }, [toast, policyApi]);

  useEffect(() => {
    if (isLoggedIn && hasPlanAccess) loadAll();
  }, [isLoggedIn, hasPlanAccess, loadAll]);

  // Detect whether this lab has custom-formatted DOCX artifacts stored.
  // If so, surface a "Custom template" badge so the director knows their
  // downloads are using their facility template, not the generic one.
  useEffect(() => {
    if (!activeLabId) { setHasCustomTemplate(null); return; }
    let cancelled = false;
    fetch(`${API_BASE}/api/labs/${activeLabId}/veritapolicy/templates/has-custom`, { headers: authHeaders() })
      .then((r) => r.ok ? r.json() : null)
      .then((d) => { if (!cancelled && d) setHasCustomTemplate({ count: d.count || 0 }); })
      .catch(() => { /* ignore */ });
    return () => { cancelled = true; };
  }, [activeLabId]);

  // Add a custom policy entry (a required policy not on the built-in catalog).
  async function submitCustomPolicy() {
    const name = addCustomForm.policy_name.trim();
    if (!name) { toast({ title: "Policy name required", variant: "destructive" }); return; }
    setSavingCustom(true);
    try {
      const res = await fetch(`${policyApi}/custom-entries`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          policy_name: name,
          section: addCustomForm.section.trim() || "Custom",
          cap_citations: addCustomForm.cap_citations.trim() || null,
          cfr_citations: addCustomForm.cfr_citations.trim() || null,
          notes: addCustomForm.notes.trim() || null,
        }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || "Failed to add");
      toast({ title: "Custom policy added" });
      setAddCustomOpen(false);
      setAddCustomForm({ policy_name: "", section: "", cap_citations: "", cfr_citations: "", notes: "" });
      await loadAll();
    } catch (e: any) {
      toast({ title: "Could not add policy", description: String(e?.message || e), variant: "destructive" });
    } finally { setSavingCustom(false); }
  }

  async function deleteCustomPolicy(policyId: string) {
    const id = Number(String(policyId).replace("custom-", ""));
    if (!Number.isInteger(id)) return;
    if (!confirm("Delete this custom policy entry? Its status and any linked notes will be removed.")) return;
    try {
      const res = await fetch(`${policyApi}/custom-entries/${id}`, { method: "DELETE", headers: authHeaders() });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || "Failed to remove");
      toast({ title: "Custom policy removed" });
      await loadAll();
    } catch (e: any) {
      toast({ title: "Could not remove", description: String(e?.message || e), variant: "destructive" });
    }
  }

  async function saveSettings(updated: PolicySettings) {
    if (settingsSaveTimer.current) clearTimeout(settingsSaveTimer.current);
    settingsSaveTimer.current = setTimeout(async () => {
      try {
        await fetch(`${policyApi}/settings`, {
          method: "PUT",
          headers: { ...authHeaders(), "Content-Type": "application/json" },
          body: JSON.stringify({ ...updated, setup_complete: true }),
        });
        // Reload list + summary -- accreditor change affects AO columns shown.
        const [sumRes, listRes] = await Promise.all([
          fetch(`${policyApi}/master-list/summary`, { headers: authHeaders() }),
          fetch(`${policyApi}/master-list`, { headers: authHeaders() }),
        ]);
        const [sum, list] = await Promise.all([sumRes.json(), listRes.json()]);
        setSummary(sum);
        setPolicies(list.rows || []);
        setAoColumns(list.ao_columns || []);
        setAoLabel(list.ao_label || "CLIA only");
      } catch {
        toast({ title: "Error saving settings", variant: "destructive" });
      }
    }, 600);
  }

  function updateSetting(key: keyof PolicySettings, value: any) {
    const updated = { ...settings, [key]: value };
    setSettings(updated);
    saveSettings(updated);
  }

  async function updatePolicy(p: MasterPolicy, patch: Partial<MasterPolicy>) {
    setPolicies(prev => prev.map(r => r.policy_id === p.policy_id ? { ...r, ...patch } : r));
    try {
      await fetch(`${policyApi}/master-list/${encodeURIComponent(p.policy_id)}`, {
        method: "PATCH",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          status: patch.status ?? p.status,
          is_na: patch.is_na ?? p.is_na,
          na_reason: patch.na_reason ?? p.na_reason,
          our_policy_name: patch.our_policy_name ?? p.our_policy_name,
          notes: patch.user_notes ?? p.user_notes,
        }),
      });
      const sum = await fetch(`${policyApi}/master-list/summary`, { headers: authHeaders() }).then(r => r.json());
      setSummary(sum);
    } catch {
      toast({ title: "Error saving", variant: "destructive" });
      setPolicies(prev => prev.map(r => r.policy_id === p.policy_id ? p : r));
    }
  }

  async function handleDownloadPdf() {
    setDownloadingPdf(true);
    try {
      const pdfUrl = activeLabId
        ? `${API_BASE}/api/labs/${activeLabId}/veritapolicy/pdf`
        : `${API_BASE}/api/veritapolicy/pdf`;
      const res = await fetch(pdfUrl, { method: "POST", headers: authHeaders() });
      if (!res.ok) throw new Error("PDF generation failed");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "VeritaDC-Report.pdf";
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast({ title: "PDF generation failed", variant: "destructive" });
    } finally {
      setDownloadingPdf(false);
    }
  }

  async function handleDownloadPolicyDocx(policyId: string, policyName: string) {
    if (!activeLabId) {
      toast({ title: "Lab context required", description: "Per-policy Word download is available when you are inside a specific lab.", variant: "destructive" });
      return;
    }
    setDownloadingDocx(prev => ({ ...prev, [policyId]: true }));
    try {
      const url = `${API_BASE}/api/labs/${activeLabId}/veritapolicy/templates/${encodeURIComponent(policyId)}/docx${uncontrolledCopy ? "?uncontrolled=true" : ""}`;
      const res = await fetch(url, { headers: authHeaders() });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody?.error || `Download failed (HTTP ${res.status})`);
      }
      const blob = await res.blob();
      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = dlUrl;
      const safeName = policyName.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 60);
      a.download = `VeritaDC_${String(policyId).padStart(3, "0")}_${safeName}${uncontrolledCopy ? "_UNCONTROLLED" : ""}.docx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(dlUrl);
      toast({ title: "Policy downloaded", description: `${policyName} (Word doc${uncontrolledCopy ? ", UNCONTROLLED COPY watermark" : ""})` });
    } catch (e: any) {
      toast({ title: "Download failed", description: e?.message || "Could not generate the Word document.", variant: "destructive" });
    } finally {
      setDownloadingDocx(prev => { const n = { ...prev }; delete n[policyId]; return n; });
    }
  }

  async function handleDownloadBundle() {
    if (!activeLabId) {
      toast({ title: "Lab context required", description: "Bundle download is available when you are inside a specific lab.", variant: "destructive" });
      return;
    }
    setDownloadingBundle(true);
    try {
      const url = `${API_BASE}/api/labs/${activeLabId}/veritapolicy/templates/bundle.zip${uncontrolledCopy ? "?uncontrolled=true" : ""}`;
      const res = await fetch(url, { headers: authHeaders() });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody?.error || `Bundle download failed (HTTP ${res.status})`);
      }
      const count = res.headers.get("X-VeritaPolicy-Bundle-Policies") || "?";
      const blob = await res.blob();
      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = dlUrl;
      const date = labTodayIso();
      a.download = `VeritaDC_Bundle_${date}${uncontrolledCopy ? "_UNCONTROLLED" : ""}.zip`;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(dlUrl);
      toast({ title: "Bundle downloaded", description: `${count} policy Word starters in one ZIP` });
    } catch (e: any) {
      toast({ title: "Bundle download failed", description: e?.message || "Could not generate the bundle.", variant: "destructive" });
    } finally {
      setDownloadingBundle(false);
    }
  }

  async function handleDownloadMasterList() {
    setDownloadingMasterList(true);
    try {
      const excelUrl = activeLabId
        ? `${API_BASE}/api/labs/${activeLabId}/veritapolicy/master-list/excel`
        : `${API_BASE}/api/veritapolicy/master-list/excel`;
      const res = await fetch(excelUrl, { headers: authHeaders() });
      if (!res.ok) throw new Error("Excel generation failed");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const date = labTodayIso();
      a.download = `VeritaDC_MasterList_${date}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast({ title: "Excel generation failed", variant: "destructive" });
    } finally {
      setDownloadingMasterList(false);
    }
  }

  async function handleBulkNa(section: string, rows: MasterPolicy[], markNa: boolean) {
    setBulkConfirm({ section, rows, markNa });
  }

  async function confirmBulkNa() {
    if (!bulkConfirm) return;
    setBulkApplying(true);
    const { rows, markNa } = bulkConfirm;
    const target = rows.filter(r => r.is_na !== markNa);
    let failed = 0;
    setPolicies(prev => prev.map(r => {
      if (target.some(t => t.policy_id === r.policy_id)) {
        return { ...r, is_na: markNa, status: markNa ? 'na' : 'not_started' };
      }
      return r;
    }));
    for (const p of target) {
      try {
        await fetch(`${policyApi}/master-list/${encodeURIComponent(p.policy_id)}`, {
          method: "PATCH",
          headers: { ...authHeaders(), "Content-Type": "application/json" },
          body: JSON.stringify({
            status: markNa ? 'na' : 'not_started',
            is_na: markNa,
            na_reason: p.na_reason,
            our_policy_name: p.our_policy_name,
            notes: p.user_notes,
          }),
        });
      } catch { failed++; }
    }
    try {
      const sum = await fetch(`${policyApi}/master-list/summary`, { headers: authHeaders() }).then(r => r.json());
      setSummary(sum);
    } catch {}
    setBulkApplying(false);
    setBulkConfirm(null);
    if (failed > 0) {
      toast({ title: `${target.length - failed} updated, ${failed} failed`, variant: "destructive" });
    } else {
      toast({ title: `Marked ${target.length} ${bulkConfirm.section} policies as ${markNa ? 'N/A' : 'Applicable'}` });
    }
  }

  // ── Auth / plan gates ──────────────────────────────────────────────────────
  if (!isLoggedIn) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center text-center px-4">
        <Lock size={40} className="text-muted-foreground mb-4" />
        <h2 className="text-xl font-semibold text-foreground mb-2">Sign in to access VeritaDC&#8482;</h2>
        <p className="text-muted-foreground text-sm">Your policy compliance tracker requires a VeritaAssure&#174; account.</p>
      </div>
    );
  }

  if (!hasPlanAccess) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center text-center px-4">
        <Lock size={40} className="text-muted-foreground mb-4" />
        <h2 className="text-xl font-semibold text-foreground mb-2">Upgrade to access VeritaDC&#8482;</h2>
        <p className="text-muted-foreground text-sm mb-4">VeritaDC&#8482; is included in Clinic (<ClinicPrice />/yr) and above.</p>
        <a href="/pricing"><Button>View Plans</Button></a>
      </div>
    );
  }

  // ── Filter ─────────────────────────────────────────────────────────────────
  const sections = Array.from(new Set(policies.map(p => p.section))).sort();
  const serviceLines = Array.from(new Set(policies.map(p => p.service_line).filter(Boolean))).sort();

  const choice = settings.accreditation_choice || 'CLIA';
  const headerLabel = `${CHOICE_LABEL[choice] || choice} Policy Compliance Tracker`;

  const filtered = policies.filter(p => {
    if (filterStatus !== "all" && p.status !== filterStatus) return false;
    if (filterSection !== "all" && p.section !== filterSection) return false;
    if (filterServiceLine !== "all" && p.service_line !== filterServiceLine) return false;
    if (hideNa && p.status === "na") return false;
    if (search) {
      const s = search.toLowerCase();
      const hay = [p.policy_id, p.policy_name, p.subspecialty, p.description, p.cfr_citations,
                    ...(p.ao_citations || []).map(a => a.value), p.our_policy_name || ""]
                    .join(" ").toLowerCase();
      if (!hay.includes(s)) return false;
    }
    return true;
  });

  // Group by Section (preserving order of first appearance).
  const grouped: { section: string; rows: MasterPolicy[] }[] = [];
  const seenSections = new Set<string>();
  for (const p of filtered) {
    if (!seenSections.has(p.section)) {
      seenSections.add(p.section);
      grouped.push({ section: p.section, rows: [] });
    }
    grouped.find(g => g.section === p.section)!.rows.push(p);
  }

  const totalCols = 6 + (aoColumns.length > 0 ? 1 : 0); // ID, Policy, Citations, Our Policy, Status, N/A (+ optional AO column always merged with citations? we'll keep one citations column showing CFR + AO chips)

  return (
    <div className="container-default py-8 space-y-4">

      <VeritaPolicyTabs active="master" />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground">VeritaDC&#8482;</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {headerLabel}
            {summary ? ` - ${summary.total} policies (${aoLabel})` : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={handleDownloadMasterList} disabled={downloadingMasterList} className="gap-1.5" data-fn="export">
            <Download size={14} /> {downloadingMasterList ? "Generating..." : "Master List (Excel)"}
          </Button>
          <div className="flex items-center gap-1.5">
            <Button size="sm" variant="outline" onClick={handleDownloadBundle} disabled={!activeLabId || downloadingBundle} className="gap-1.5"
              title={activeLabId ? (hasCustomTemplate && hasCustomTemplate.count > 0
                ? `Download all policies as a ZIP. ${hasCustomTemplate.count} of these use your facility template; the rest use the VeritaAssure default.`
                : "Download all policy starters as a single ZIP, each with your lab name and CLIA filled in")
                : "Open this lab to download the bundle"}>
              <FileText size={14} /> {downloadingBundle ? "Bundling..." : "All Starters (ZIP)"}
            </Button>
            {hasCustomTemplate && hasCustomTemplate.count > 0 && (
              <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-primary text-primary"
                title={`Your facility template is active for ${hasCustomTemplate.count} polic${hasCustomTemplate.count === 1 ? "y" : "ies"}. Downloads use your custom format instead of the VeritaAssure default.`}>
                Custom template ({hasCustomTemplate.count})
              </Badge>
            )}
          </div>
          <label
            className={`flex items-center gap-1.5 text-xs select-none ${activeLabId ? "text-muted-foreground cursor-pointer" : "text-muted-foreground/50 cursor-not-allowed"}`}
            title={activeLabId
              ? "Stamp a diagonal UNCONTROLLED COPY watermark on the Word starters you download. Use it for printed or hand-out copies; leave it off for the controlled master in VeritaDC."
              : "Open this lab to download watermarked Word starters"}>
            <input
              type="checkbox"
              className="h-3.5 w-3.5 rounded border-border accent-primary"
              checked={uncontrolledCopy}
              disabled={!activeLabId}
              onChange={(e) => setUncontrolledCopy(e.target.checked)}
              aria-label="Watermark downloaded Word starters as Uncontrolled Copy" />
            Uncontrolled copy
          </label>
          <Button size="sm" onClick={handleDownloadPdf} disabled={downloadingPdf} className="gap-1.5" data-fn="export">
            <Download size={14} /> {downloadingPdf ? "Generating..." : "Download PDF"}
          </Button>
        </div>
      </div>

      <ModuleHowToCard
        moduleKey="veritapolicy"
        moduleName="VeritaDC™"
        whatItDoes={`VeritaDC is a ${policies.length || 58}-policy master list keyed to the CFR plus the TJC or CAP citation set for your accrediting body; COLA and AABB citations are being verified. For each policy, the lab maps its own existing policy manual entry, marks status (Not Started, In Progress, Complete, or N/A), and watches the live readiness score update. Use it as the crosswalk between what your binder already covers and what every regulation expects.`}
        howToUse={[
          `Browse the ${policies.length || 58}-row master list; expand any row to read the description, citations, and notes.`,
          "In each row, enter the name of the policy in your manual that addresses it under 'Our Policy Name'.",
          "Click the status badge to cycle Not Started → In Progress → Complete; mark N/A for policies your lab does not need.",
          "Watch the readiness score update live as you map your binder against the master list.",
          "Export the Master List (Excel) or the Readiness Report (PDF) from the top-right buttons for board reporting or inspection prep."
        ]}
      />

      {/* Settings panel */}
      <div className="border border-border rounded-lg overflow-hidden">
        <button
          onClick={() => setSettingsOpen(p => !p)}
          className="w-full flex items-center justify-between px-4 py-3 bg-muted/40 hover:bg-muted/60 transition-colors text-sm font-medium text-foreground"
        >
          <span>Lab Settings</span>
          {settingsOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
        {settingsOpen && (
          <div className="px-4 py-4 grid grid-cols-1 sm:grid-cols-2 gap-4 border-t border-border bg-card">
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm text-foreground">Independent Laboratory (not hospital-based)</span>
              <Toggle
                checked={!!settings.is_independent}
                disabled={isReadOnly}
                onChange={v => updateSetting("is_independent", v ? 1 : 0)}
              />
            </div>
            <p className="sm:col-span-2 text-xs text-muted-foreground">
              Independent labs have additional governance requirements. Use the N/A button on individual policies for service lines your lab does not offer.
            </p>
          </div>
        )}
      </div>

      {/* Summary bar */}
      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: "Complete",    value: summary.complete,    color: "text-green-600 dark:text-green-400" },
            { label: "In Progress", value: summary.in_progress, color: "text-amber-600 dark:text-amber-400" },
            { label: "Not Started", value: summary.not_started, color: "text-muted-foreground" },
            { label: "N/A",         value: summary.na,          color: "text-muted-foreground" },
          ].map(s => (
            <div key={s.label} className="bg-card border border-border rounded-lg p-3 text-center">
              <div className={`text-2xl font-bold ${s.color}`}>{s.value}</div>
              <div className="text-xs text-muted-foreground">{s.label}</div>
            </div>
          ))}
        </div>
      )}

      {/* Readiness bar */}
      {summary && summary.total > 0 && (
        <div className="bg-card border border-border rounded-lg p-4">
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-medium text-foreground">Readiness Score</span>
            <span className="text-sm font-bold text-primary">{summary.score}%</span>
          </div>
          <div className="w-full bg-muted rounded-full h-2">
            <div className="bg-primary h-2 rounded-full transition-all" style={{ width: `${summary.score}%` }} />
          </div>
        </div>
      )}

      {/* Instruction banner */}
      <div className="bg-primary/5 border border-primary/20 rounded-lg px-4 py-3 text-sm text-muted-foreground">
        For each policy, enter the name of the policy in your manual that addresses it, then mark the status.
        Click the status badge to cycle: Not Started, In Progress, Complete. Use N/A for policies that do not apply.
        Click any row to expand the description, citations, and notes from the master list.
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-2">
        <div className="relative flex-1 min-w-[180px]">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Search policies, citations, descriptions..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="pl-8 h-8 text-sm"
          />
        </div>
        <select value={filterStatus} onChange={e => setFilterStatus(e.target.value)}
          className="border border-border rounded px-2 py-1 text-sm bg-background text-foreground h-8">
          <option value="all">All Statuses</option>
          <option value="not_started">Not Started</option>
          <option value="in_progress">In Progress</option>
          <option value="complete">Complete</option>
          <option value="na">N/A</option>
        </select>
        <select value={filterSection} onChange={e => setFilterSection(e.target.value)}
          className="border border-border rounded px-2 py-1 text-sm bg-background text-foreground h-8">
          <option value="all">All Sections</option>
          {sections.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        {serviceLines.length > 1 && (
          <select value={filterServiceLine} onChange={e => setFilterServiceLine(e.target.value)}
            className="border border-border rounded px-2 py-1 text-sm bg-background text-foreground h-8">
            <option value="all">All Service Lines</option>
            {serviceLines.map(sl => <option key={sl} value={sl}>{sl}</option>)}
          </select>
        )}
        <label
          data-testid="hide-na-toggle"
          title="Hide the requirements this lab has marked N/A"
          className="flex items-center gap-1.5 text-sm text-foreground h-8 px-2 cursor-pointer select-none border border-border rounded bg-background"
        >
          <input type="checkbox" checked={hideNa} onChange={e => toggleHideNa(e.target.checked)} />
          <span>Show only applicable</span>
        </label>
        {activeLabId && !isReadOnly && (
          <Button size="sm" variant="outline" className="h-8 text-xs gap-1" onClick={() => setAddCustomOpen(true)} data-testid="add-custom-policy">
            <Plus size={14} /> Add custom policy
          </Button>
        )}
      </div>

      {/* Master List table */}
      <div className="border border-border rounded-lg overflow-hidden">
        <div className="overflow-auto max-h-[70vh]">
          <table className="w-full text-sm">
            <thead className="[&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-muted">
              <tr className="bg-muted/50 border-b border-border">
                <th className="text-left px-3 py-2 font-semibold text-foreground w-20">ID</th>
                <th className="text-left px-3 py-2 font-semibold text-foreground">Policy</th>
                <th className="text-left px-3 py-2 font-semibold text-foreground min-w-[180px]">Citations</th>
                <th className="text-left px-3 py-2 font-semibold text-foreground min-w-[200px]">Our Policy Name</th>
                <th className="text-left px-3 py-2 font-semibold text-foreground w-28">Status</th>
                <th className="text-left px-3 py-2 font-semibold text-foreground w-14">N/A</th>
              </tr>
            </thead>
            <tbody>
              {loading && (
                <tr><td colSpan={6} className="px-3 py-8 text-center text-muted-foreground">Loading...</td></tr>
              )}
              {!loading && filtered.length === 0 && (
                <tr><td colSpan={6} className="px-3 py-8 text-center text-muted-foreground">No policies match your filters.</td></tr>
              )}
              {!loading && grouped.map(group => {
                const allNa = group.rows.every(r => r.is_na);
                return (
                  <React.Fragment key={`group-${group.section}`}>
                    <tr className="bg-muted/70 border-b border-border">
                      <td colSpan={6} className="px-3 py-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-foreground">
                            {group.section}
                            <span className="ml-2 font-normal text-muted-foreground">({group.rows.length})</span>
                          </span>
                          {!isReadOnly && group.rows.length > 0 && (
                            <div className="flex gap-1.5">
                              {!allNa && (
                                <button
                                  onClick={() => handleBulkNa(group.section, group.rows, true)}
                                  className="text-[11px] px-2 py-0.5 rounded border border-border text-muted-foreground hover:border-foreground hover:text-foreground transition-colors">
                                  Mark all N/A
                                </button>
                              )}
                              {allNa && (
                                <button
                                  onClick={() => handleBulkNa(group.section, group.rows, false)}
                                  className="text-[11px] px-2 py-0.5 rounded border border-border text-muted-foreground hover:border-foreground hover:text-foreground transition-colors">
                                  Mark all Applicable
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                    {group.rows.map((p, i) => {
                      const isExpanded = expandedRows.has(p.policy_id);
                      const isNa = p.is_na;
                      const statusCfg = STATUS_CONFIG[isNa ? "na" : p.status] || STATUS_CONFIG.not_started;
                      const policyVal = editingPolicyName[p.policy_id] ?? p.our_policy_name ?? "";

                      return (
                        <tr key={p.policy_id}
                          className={`border-b border-border last:border-0 ${i % 2 === 0 ? "bg-background" : "bg-muted/20"} ${isNa ? "opacity-60" : ""}`}>

                          {/* Policy ID + Word download icon + subspecialty + service line */}
                          <td className="px-3 py-2 align-top">
                            <div className="flex flex-col gap-1">
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono text-xs font-bold text-primary">{p.policy_id}</span>
                                <button
                                  type="button"
                                  disabled={!activeLabId || !!downloadingDocx[p.policy_id]}
                                  onClick={(e) => { e.stopPropagation(); handleDownloadPolicyDocx(p.policy_id, p.policy_name); }}
                                  title={activeLabId ? "Download this policy as a Word starter" : "Open this lab to download per-policy starters"}
                                  className="inline-flex items-center justify-center w-5 h-5 rounded text-primary/60 hover:text-primary hover:bg-primary/10 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                                  aria-label="Download Word starter"
                                >
                                  <FileText size={12} />
                                </button>
                              </div>
                              {p.subspecialty && <Badge variant="outline" className="text-[10px] px-1 py-0 w-fit">{p.subspecialty}</Badge>}
                              {p.service_line && p.service_line !== "all" && (
                                <Badge variant="outline" className="text-[10px] px-1 py-0 w-fit">{p.service_line}</Badge>
                              )}
                              {(p as any).is_custom && (
                                <div className="flex items-center gap-1">
                                  <Badge variant="outline" className="text-[10px] px-1 py-0 w-fit border-primary/40 text-primary">Custom</Badge>
                                  {!isReadOnly && (
                                    <button type="button"
                                      onClick={(e) => { e.stopPropagation(); deleteCustomPolicy(p.policy_id); }}
                                      title="Remove this custom policy" aria-label="Remove custom policy" data-fn="delete"
                                      className="inline-flex items-center justify-center w-5 h-5 rounded text-rose-500/70 hover:text-rose-600 hover:bg-rose-500/10">
                                      <Trash2 size={12} />
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          </td>

                          {/* Policy name + description */}
                          <td className="px-3 py-2 align-top">
                            <button className="text-left w-full"
                              onClick={() => setExpandedRows(prev => {
                                const next = new Set(prev);
                                next.has(p.policy_id) ? next.delete(p.policy_id) : next.add(p.policy_id);
                                return next;
                              })}>
                              <div className="flex items-start gap-1">
                                <span className={`text-foreground font-medium ${isNa ? "line-through text-muted-foreground" : ""}`}>{p.policy_name}</span>
                                {(p.description || p.notes) && (
                                  isExpanded
                                    ? <ChevronUp size={12} className="shrink-0 mt-1 text-muted-foreground" />
                                    : <ChevronRight size={12} className="shrink-0 mt-1 text-muted-foreground" />
                                )}
                              </div>
                              {isExpanded && p.description && (
                                <div className="text-xs text-muted-foreground mt-2 leading-relaxed border-l-2 border-primary/30 pl-2">
                                  {p.description}
                                </div>
                              )}
                              {isExpanded && p.notes && (
                                <div className="text-[11px] text-muted-foreground mt-2 leading-relaxed border-l-2 border-amber-400/40 pl-2 italic">
                                  <span className="not-italic font-semibold">Notes from master list: </span>{p.notes}
                                </div>
                              )}
                            </button>
                          </td>

                          {/* Citations: CFR + AO chips */}
                          <td className="px-3 py-2 align-top">
                            <div className="flex flex-col gap-1.5">
                              {p.cfr_citations && (
                                <div className="text-[11px]">
                                  <span className="font-mono font-bold text-primary mr-1">CFR</span>
                                  <span className="text-foreground">{p.cfr_citations}</span>
                                </div>
                              )}
                              {(p.ao_citations || []).filter(a => a.value).map(a => (
                                <div key={a.label} className="text-[11px]">
                                  <span className="font-mono font-bold text-primary mr-1">{a.label}</span>
                                  <span className="text-foreground">{a.value}</span>
                                </div>
                              ))}
                              {!p.cfr_citations && !(p.ao_citations || []).some(a => a.value) && (
                                <span className="text-[11px] text-muted-foreground italic">No citations</span>
                              )}
                            </div>
                          </td>

                          {/* Our Policy Name */}
                          <td className="px-3 py-2 align-top">
                            <Input
                              value={policyVal}
                              disabled={isNa || isReadOnly}
                              placeholder={isNa ? "N/A" : "e.g. QC Policy (POL-003)"}
                              className="h-7 text-xs"
                              onChange={e => setEditingPolicyName(prev => ({ ...prev, [p.policy_id]: e.target.value }))}
                              onBlur={() => {
                                const val = editingPolicyName[p.policy_id];
                                if (val !== undefined && val !== p.our_policy_name) {
                                  updatePolicy(p, { our_policy_name: val });
                                  setEditingPolicyName(prev => { const n = { ...prev }; delete n[p.policy_id]; return n; });
                                }
                              }}
                              onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                            />
                          </td>

                          {/* Status */}
                          <td className="px-3 py-2 align-top">
                            <Select
                              value={isNa ? "na" : p.status}
                              disabled={isReadOnly || isNa}
                              onValueChange={(v) => updatePolicy(p, { status: v })}
                            >
                              <SelectTrigger
                                title={isNa ? "Marked N/A" : "Change status"}
                                className={`h-7 text-xs w-36 border ${statusCfg.color} ${isReadOnly || isNa ? "cursor-default" : "cursor-pointer"}`}
                              >
                                <SelectValue>{statusCfg.label}</SelectValue>
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="not_started" className="text-xs">Not Started</SelectItem>
                                <SelectItem value="in_progress" className="text-xs">In Progress</SelectItem>
                                <SelectItem value="complete" className="text-xs">Complete</SelectItem>
                              </SelectContent>
                            </Select>
                          </td>

                          {/* N/A toggle */}
                          <td className="px-3 py-2 align-top">
                            <button
                              disabled={isReadOnly}
                              onClick={() => updatePolicy(p, { is_na: !isNa, status: isNa ? "not_started" : p.status })}
                              title={isNa ? "Mark as applicable" : "Mark as N/A"}
                              className={`text-xs px-1.5 py-1 rounded border transition-colors ${isNa ? "bg-primary text-white border-primary" : "border-border text-muted-foreground hover:border-foreground"}`}>
                              N/A
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Policy library: shipped on the My Documents tab */}
      <div className="bg-card border border-border rounded-lg p-6">
        <div className="flex items-center gap-3 mb-2">
          <h2 className="text-base font-semibold text-foreground">Policy Library</h2>
        </div>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Upload documents, track review dates, and route approvals on the My Documents tab.
        </p>
      </div>

      {/* Bulk N/A confirmation dialog */}
      {addCustomOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={() => !savingCustom && setAddCustomOpen(false)}>
          <div className="bg-card border border-border rounded-lg p-6 max-w-md w-full mx-4 shadow-lg" onClick={e => e.stopPropagation()}>
            <h3 className="text-base font-semibold text-foreground mb-1">Add a custom policy</h3>
            <p className="text-xs text-muted-foreground mb-4">For a required policy that is not on the built-in list, for example a Chemical Hygiene Plan. It appears as its own entry line and tracks status like any other policy.</p>
            <div className="space-y-3">
              <div>
                <label className="text-xs font-medium text-foreground">Policy name</label>
                <Input value={addCustomForm.policy_name} onChange={e => setAddCustomForm(f => ({ ...f, policy_name: e.target.value }))} placeholder="e.g. Chemical Hygiene Plan" data-testid="custom-policy-name" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-foreground">Section</label>
                  <Input value={addCustomForm.section} onChange={e => setAddCustomForm(f => ({ ...f, section: e.target.value }))} placeholder="e.g. Safety" />
                </div>
                <div>
                  <label className="text-xs font-medium text-foreground">CAP citation</label>
                  <Input value={addCustomForm.cap_citations} onChange={e => setAddCustomForm(f => ({ ...f, cap_citations: e.target.value }))} placeholder="optional" />
                </div>
              </div>
              <div>
                <label className="text-xs font-medium text-foreground">CFR citation</label>
                <Input value={addCustomForm.cfr_citations} onChange={e => setAddCustomForm(f => ({ ...f, cfr_citations: e.target.value }))} placeholder="e.g. 29 CFR 1910.1450" />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground">Notes</label>
                <Input value={addCustomForm.notes} onChange={e => setAddCustomForm(f => ({ ...f, notes: e.target.value }))} placeholder="optional" />
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-5">
              <Button variant="ghost" size="sm" onClick={() => setAddCustomOpen(false)} disabled={savingCustom}>Cancel</Button>
              <Button size="sm" onClick={submitCustomPolicy} disabled={savingCustom || !addCustomForm.policy_name.trim()} data-testid="save-custom-policy">
                {savingCustom ? "Adding..." : "Add policy"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {bulkConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={() => !bulkApplying && setBulkConfirm(null)}>
          <div className="bg-card border border-border rounded-lg p-6 max-w-md mx-4 shadow-lg" onClick={e => e.stopPropagation()}>
            <h3 className="text-base font-semibold text-foreground mb-2">
              {bulkConfirm.markNa ? "Mark section as N/A?" : "Mark section as Applicable?"}
            </h3>
            <p className="text-sm text-muted-foreground mb-4">
              {bulkConfirm.markNa
                ? `Mark all ${bulkConfirm.rows.filter(r => !r.is_na).length} ${bulkConfirm.section} policies as N/A?`
                : `Mark all ${bulkConfirm.rows.filter(r => r.is_na).length} ${bulkConfirm.section} policies as Applicable?`}
            </p>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" disabled={bulkApplying} onClick={() => setBulkConfirm(null)}>Cancel</Button>
              <Button size="sm" disabled={bulkApplying} onClick={confirmBulkNa}>
                {bulkApplying ? "Applying..." : bulkConfirm.markNa ? "Mark N/A" : "Mark Applicable"}
              </Button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
