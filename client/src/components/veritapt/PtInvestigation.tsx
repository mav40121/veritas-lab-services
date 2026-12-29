// A proficiency testing investigation and corrective action record (Q116, 2026-12-22; Lifepoint Health's form; server/ptInvestigations.ts,
// shared/ptInvestigation.ts): the section on an event's screen, and the record itself with its three sign-offs.
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { SignaturePrompt, useSignatureCredential } from "@/components/SignaturePrompt";
import { downloadPdfToken } from "@/lib/utils";
import { labDayOf } from "@/lib/labDate";
import { useFreshRecord } from "@/lib/freshRecord";
import { signedWithText } from "@shared/eSignature";
import type { PtEvent } from "@shared/ptEvents";
import {
  emptyPtInvSample, ptAnalyteKey, ptInvAnalytesToOpen, ptInvAssessmentOf, ptInvImpactQuestion, PT_INV_ASSESSMENTS, PT_INV_CATEGORIES, PT_INV_EVENT_NUMBERS, PT_INV_GRID, PT_INV_MAX_SAMPLES, PT_INV_PURPOSE,
  PT_INV_ROLE_LABEL, PT_INV_ROLE_WORDS, PT_INV_ROOT_CAUSES, PT_INV_STATE_LABEL, PT_INV_VENDORS, type PtInvContent, type PtInvRole, type PtInvSample, type PtInvState,
} from "@shared/ptInvestigation";
import { PtError, PtField, ptInputClass, ptSelectClass, ptRequest, usePtChanged } from "./ptUi";
import { ptImportedLabel } from "@shared/ptEvents";

type PtInvScope = "analyte" | "event" | "group";
interface PtInvMember { id: number; analytes: string[] }
interface PtInvListRow {
  id: number; state: PtInvState; next_role: PtInvRole | null; created_at: string; created_by_name: string | null; locked_at: string | null;
  scope?: PtInvScope; analytes?: string[]; signed?: boolean; members?: PtInvMember[] | null;
}
interface PtInvView {
  id: number; event_label: string | null; program_label: string | null; content: PtInvContent; state: PtInvState; next_role: PtInvRole | null; missing: string[];
  /** The patient impact question this investigation asks (REQ-208): "could" from 12/29/2026, "were" for one opened before. */
  impact_wording?: "were" | "could";
  locked_at: string | null; created_by_name: string | null; created_at: string; updated_at: string;
  imported?: { batch_id: number; label: string; is_test: boolean } | null;
  scope?: PtInvScope; analytes?: string[]; members?: PtInvMember[] | null; grouped_into_id?: number | null; ended?: { at: string; day: string | null; reason: string | null } | null;
  signatures: Array<{ role: PtInvRole; label: string; signature: { typed_name: string; signed_at: string; signed_day: string | null; signed_with: string | null; signed_with_provider: string | null; via: string | null } | null }>;
  history: Array<{ role: PtInvRole; typed_name: string; signed_at: string; signed_day: string | null; revoked_at: string; revoked_day: string | null; revoke_reason: string }>;
  can: { sign: boolean; unlock: boolean } | null;
}
interface RosterName { id: number; first_name: string; last_name: string; middle_initial: string | null; title: string | null }

const STATE_TONE: Record<PtInvState, string> = {
  drafting: "text-amber-700 dark:text-amber-400", awaiting_administrative_director: "text-amber-700 dark:text-amber-400",
  awaiting_medical_director: "text-amber-700 dark:text-amber-400", locked: "text-emerald-700 dark:text-emerald-400",
};
const nameOf = (e: RosterName) => `${e.first_name} ${e.last_name}`.trim();
const assessmentWords = (keys: string[]) => keys.map((k) => PT_INV_ASSESSMENTS.find((a) => a.value === k)?.label ?? k).join(", ");

/** What an investigation covers, in words: one analyte, several grouped under one cause, or the whole event. */
export function ptInvCoverText(v: { scope?: PtInvScope; analytes?: string[]; members?: PtInvMember[] | null }): string {
  const list = (v.analytes ?? []).join(", ");
  if (v.scope === "group") return `Grouped: one cause for ${list}${v.members?.length ? ` (from investigations ${v.members.map((m) => `#${m.id}`).join(", ")})` : ""}`;
  if (v.scope === "event") return `The whole event${list ? ` (${list})` : ""}`;
  return list || "No analyte on file";
}

const OPEN_EACH = "__each__", OPEN_WHOLE = "__whole__";

/** The investigations of an event, on its screen: one per failing analyte, grouped where one cause explains several (2026-12-24). */
export function PtInvestigationSection({ labId, event, canEdit }: { labId: number; event: PtEvent; canEdit: boolean }) {
  const url = `/api/labs/${labId}/pt/investigations?result_id=${event.id}`;
  const list = useQuery<PtInvListRow[]>({ queryKey: [url], queryFn: () => ptRequest(url), retry: false });
  const [openId, setOpenId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<number[]>([]);
  const [opening, setOpening] = useState<string>("");
  const changed = usePtChanged(labId);
  const called = ptInvAssessmentOf(event.results);
  const rows = list.data ?? [];
  // What live investigations already hold: an investigation of the whole event holds every analyte.
  const held = new Set(rows.flatMap((r) => (r.scope === "event" ? event.analytes : r.analytes ?? []).map(ptAnalyteKey)));
  const toOpen = ptInvAnalytesToOpen(event.results).filter((a) => !held.has(ptAnalyteKey(a)));
  const choice = opening || (toOpen.length ? OPEN_EACH : OPEN_WHOLE);
  const groupable = (r: PtInvListRow) => canEdit && !r.signed && r.scope !== "event";
  if (list.error) return null; // a reader the server refuses (a limited Staff login) sees no section
  const run = async (fn: () => Promise<any>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  const start = () => run(async () => {
    const json = choice === OPEN_EACH ? { result_id: event.id } : choice === OPEN_WHOLE ? { result_id: event.id, whole_event: true } : { result_id: event.id, analyte: choice };
    const v = await ptRequest(`/api/labs/${labId}/pt/investigations`, { method: "POST", json });
    changed(); setOpening("");
    if ((v.opened ?? []).length <= 1) setOpenId(v.id);
  });
  const group = () => run(async () => {
    const v = await ptRequest(`/api/labs/${labId}/pt/investigations/group`, { method: "POST", json: { ids: picked } });
    setPicked([]); changed(); setOpenId(v.id);
  });
  const ungroup = (id: number) => run(async () => { await ptRequest(`/api/labs/${labId}/pt/investigations/${id}/ungroup`, { method: "POST", json: {} }); setPicked([]); changed(); });
  const toggle = (id: number) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  return (
    <section className="space-y-2" data-testid="pt-investigations">
      <h3 className="text-sm font-semibold">Investigation and corrective action</h3>
      <p className="text-xs text-muted-foreground">42 CFR §493.1445(e)(4)(iv) and §493.1407(e)(4)(iv): "An approved corrective action plan is followed when any proficiency testing result is found to be unacceptable or unsatisfactory."</p>
      <p className="text-xs text-muted-foreground" data-testid="pt-investigation-called">
        {called.length ? `This event calls for an investigation: ${assessmentWords(called)}.` : "No result of this event calls for an investigation. One can still be opened."}
      </p>
      <p className="text-xs text-muted-foreground" data-testid="pt-investigation-how">Each failing analyte gets its own investigation. When one cause explains several (a sample swap fails every analyte on those samples), tick them and group them: one shared cause, corrective action and sign-off for all of them. A grouped investigation can be ungrouped while nothing on it is signed.</p>
      {rows.map((r) => (
        <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded border p-2 text-xs" data-testid={`pt-investigation-row-${r.id}`}>
          <span className="flex items-start gap-2">
            {groupable(r) && <input type="checkbox" className="mt-0.5" checked={picked.includes(r.id)} onChange={() => toggle(r.id)} aria-label={`Choose investigation #${r.id} to group`} data-testid={`pt-investigation-pick-${r.id}`} />}
            <span>
              <span className="font-medium" data-testid={`pt-investigation-cover-${r.id}`}>{ptInvCoverText(r)}</span>
              <span className="block">Investigation #{r.id}, opened {labDayOf(r.created_at)}{r.created_by_name ? ` by ${r.created_by_name}` : ""}. <span className={`font-medium ${STATE_TONE[r.state]}`}>{PT_INV_STATE_LABEL[r.state]}</span></span>
            </span>
          </span>
          <span className="flex gap-2">
            {r.scope === "group" && canEdit && !r.signed && <Button size="sm" variant="outline" className="h-7 text-xs" disabled={busy} onClick={() => ungroup(r.id)} data-testid={`pt-investigation-ungroup-${r.id}`}>Ungroup</Button>}
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setOpenId(r.id)} data-testid={`pt-investigation-open-${r.id}`}>Open</Button>
          </span>
        </div>
      ))}
      {canEdit && picked.length >= 2 && (
        <div className="flex flex-wrap items-center gap-2 rounded border border-primary/50 bg-primary/5 p-2 text-xs" data-testid="pt-investigation-group-bar">
          <span>{picked.length} chosen. Group them when one cause explains these failures; their samples and answers go on one investigation.</span>
          <Button size="sm" className="h-7 text-xs" disabled={busy} onClick={group} data-testid="pt-investigation-group">{busy ? "Grouping..." : "Group as one investigation"}</Button>
        </div>
      )}
      <PtError error={error} />
      {canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <select className={ptSelectClass} value={choice} onChange={(e) => setOpening(e.target.value)} aria-label="What to open an investigation for" data-testid="pt-investigation-start-for">
            {toOpen.length > 0 && <option value={OPEN_EACH}>Each failing analyte without one ({toOpen.join(", ")})</option>}
            {event.analytes.map((a) => <option key={a} value={a} disabled={held.has(ptAnalyteKey(a))}>{a}{held.has(ptAnalyteKey(a)) ? " (has one)" : ""}</option>)}
            <option value={OPEN_WHOLE}>The whole event</option>
          </select>
          <Button size="sm" variant={toOpen.length && !rows.length ? "default" : "outline"} disabled={busy} onClick={start} data-testid="pt-investigation-start">{busy ? "Opening..." : "Open an investigation"}</Button>
        </div>
      )}
      {openId != null && <PtInvestigationDialog labId={labId} id={openId} canEdit={canEdit} onClose={() => setOpenId(null)} />}
    </section>
  );
}

function Choice({ checked, label, onChange, disabled, type = "radio", testId }: { checked: boolean; label: string; onChange: () => void; disabled: boolean; type?: "radio" | "checkbox"; testId?: string }) {
  return (
    <label className="inline-flex items-center gap-1 mr-3 text-xs whitespace-nowrap">
      <input type={type} checked={checked} onChange={onChange} disabled={disabled} data-testid={testId} />{label}
    </label>
  );
}

function RosterPick({ roster, id, name, onPick, disabled, testId }: { roster: RosterName[]; id: number | null; name: string; onPick: (id: number | null, name: string) => void; disabled: boolean; testId: string }) {
  const known = id != null && roster.some((e) => e.id === id);
  return (
    <select className={`${ptSelectClass} w-full`} value={known ? String(id) : ""} disabled={disabled} data-testid={testId}
      onChange={(e) => { const emp = roster.find((r) => r.id === Number(e.target.value)); onPick(emp ? emp.id : null, emp ? nameOf(emp) : ""); }}>
      <option value="">{!known && name ? name : "Choose"}</option>
      {roster.map((e) => <option key={e.id} value={e.id}>{e.last_name}, {e.first_name}{e.title ? ` (${e.title})` : ""}</option>)}
    </select>
  );
}

function SignForm({ labId, id, role, onDone }: { labId: number; id: number; role: PtInvRole; onDone: () => void }) {
  const cred = useSignatureCredential(PT_INV_PURPOSE[role]);
  // The name and credential fields' ids, ptinv-<role>-<field> (built from the field names, so no id reads as a typed-in secret).
  const fieldIds = Object.fromEntries((["name", "password"] as const).map((k) => [k, `ptinv-${role}-${k}`])) as { name: string; password: string };
  const [typedName, setTypedName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sign = async () => {
    setBusy(true); setError(null);
    try {
      await ptRequest(`/api/labs/${labId}/pt/investigations/${id}/sign`, { method: "POST", json: { role, typed_name: typedName, ...cred.body("snake") } });
      setTypedName(""); cred.reset(); onDone();
    } catch (e: any) { cred.setPassword(""); setError(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="rounded-lg border-2 border-primary/60 bg-primary/5 p-3 space-y-2" data-testid={`pt-investigation-sign-${role}`}>
      <div className="text-sm font-semibold text-primary">Sign as the {PT_INV_ROLE_WORDS[role]}</div>
      <p className="text-xs">By signing you confirm this investigation as recorded above. The record can't be changed while a signature stands.</p>
      <SignaturePrompt cred={cred} typedName={typedName} onTypedName={setTypedName} layout="grid" labels={{ name: "Full name", password: "Your password" }}
        ids={fieldIds} testIds={{ ...fieldIds, hospital: `ptinv-${role}-hospital` }} />
      <PtError error={error} />
      <Button size="sm" disabled={busy || typedName.trim().length < 2 || !cred.ready} onClick={sign} data-testid={`pt-investigation-sign-${role}-submit`}>{busy ? "Signing..." : "Sign"}</Button>
    </div>
  );
}

/** One investigation: the form, its sign-offs, unlocking and the printout. */
export function PtInvestigationDialog({ labId, id, canEdit, onClose }: { labId: number; id: number; canEdit: boolean; onClose: () => void }) {
  const url = `/api/labs/${labId}/pt/investigations/${id}`;
  const query = useQuery<PtInvView>({ queryKey: [url], queryFn: () => ptRequest(url), refetchOnMount: "always", retry: false });
  const data = useFreshRecord(query);
  const rosterUrl = `/api/labs/${labId}/staff/employees?names=1`;
  const roster = useQuery<RosterName[]>({ queryKey: [rosterUrl], queryFn: () => ptRequest(rosterUrl), retry: false });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto" data-testid="pt-investigation-dialog">
        <DialogHeader><DialogTitle>Proficiency testing investigation #{id}</DialogTitle></DialogHeader>
        {!data && <p className="text-sm text-muted-foreground py-6 text-center">{query.error ? (query.error as Error).message : "Loading..."}</p>}
        {data && <InvestigationBody key={data.updated_at + (data.locked_at ?? "")} labId={labId} data={data} canEdit={canEdit} roster={Array.isArray(roster.data) ? roster.data : []} refetch={() => query.refetch()} />}
        <DialogFooter><Button variant="outline" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function InvestigationBody({ labId, data, canEdit, roster, refetch }: { labId: number; data: PtInvView; canEdit: boolean; roster: RosterName[]; refetch: () => void }) {
  const [c, setC] = useState<PtInvContent>(data.content);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const changed = usePtChanged(labId);
  const signedAny = data.signatures.some((s) => s.signature);
  // One grouped into another, or ended (ungrouped, or replaced by one per analyte), is read-only: the server refuses it too.
  const live = data.grouped_into_id == null && !data.ended;
  const editable = canEdit && !signedAny && live;
  const dirty = useMemo(() => JSON.stringify(c) !== JSON.stringify(data.content), [c, data.content]);
  const set = <K extends keyof PtInvContent>(k: K, v: PtInvContent[K]) => setC((p) => ({ ...p, [k]: v }));
  const toggle = (k: "assessment" | "root_causes", v: string) => setC((p) => ({ ...p, [k]: p[k].includes(v) ? p[k].filter((x) => x !== v) : [...p[k], v] }));
  const setSample = (i: number, patch: Partial<PtInvSample>) => setC((p) => ({ ...p, samples: p.samples.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));
  const after = () => { changed(); refetch(); };
  const save = async () => {
    setSaving(true); setError(null);
    try { await ptRequest(`/api/labs/${labId}/pt/investigations/${data.id}`, { method: "PUT", json: { content: c } }); after(); }
    catch (e: any) { setError(e.message); } finally { setSaving(false); }
  };
  const unlock = async () => {
    setError(null);
    try { await ptRequest(`/api/labs/${labId}/pt/investigations/${data.id}/unlock`, { method: "POST", json: { reason } }); setReason(""); after(); }
    catch (e: any) { setError(e.message); }
  };
  const pdf = async () => {
    setError(null);
    try { const { token, filename } = await ptRequest(`/api/labs/${labId}/pt/investigations/${data.id}/pdf`); downloadPdfToken(token, filename); }
    catch (e: any) { setError(e.message); }
  };
  const ta = (k: "findings" | "action" | "patient_impact_how" | "patient_impact_process", rows = 4) => (
    <textarea rows={rows} className={ptInputClass} value={c[k]} disabled={!editable} onChange={(e) => set(k, e.target.value)} data-testid={`ptinv-${k}`} />
  );
  const next = data.next_role;
  return (
    <div className="space-y-5 min-w-0 text-sm" data-testid="pt-investigation-body">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{data.program_label}{data.event_label ? `, ${data.event_label}` : ""}. Opened {labDayOf(data.created_at)}{data.created_by_name ? ` by ${data.created_by_name}` : ""}.</p>
        {data.imported && <p className="text-xs rounded border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 text-amber-800 dark:text-amber-300 px-3 py-2" data-testid="pt-investigation-imported">{ptImportedLabel(data.imported)}. Opened by the import, not by a person; fill it in and sign it as any investigation.</p>}
        <div className="flex items-center gap-2">
          <span className={`text-xs font-medium ${STATE_TONE[data.state]}`} data-testid="pt-investigation-state">{PT_INV_STATE_LABEL[data.state]}</span>
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={pdf} data-testid="pt-investigation-pdf">Print (PDF)</Button>
        </div>
      </div>
      <p className="text-xs" data-testid="pt-investigation-cover"><span className="font-medium">Covers: </span>{ptInvCoverText(data)}.{data.scope === "group" ? " Its sign-offs cover every analyte listed." : ""}</p>
      {data.grouped_into_id != null && <p className="text-xs rounded border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 text-amber-800 dark:text-amber-300 px-3 py-2" data-testid="pt-investigation-grouped-note">Grouped into investigation #{data.grouped_into_id}, where its cause and corrective action are recorded. Read-only here; ungroup that one to work on this one again.</p>}
      {data.ended && <p className="text-xs rounded border px-3 py-2 text-muted-foreground" data-testid="pt-investigation-ended-note">{data.ended.reason === "split" ? "Replaced by one investigation for each failing analyte" : "Ungrouped: each analyte has its own investigation again"}{data.ended.day ? ` on ${data.ended.day}` : ""}. Kept on file, read-only.</p>}
      {signedAny && <p className="text-xs text-muted-foreground" data-testid="pt-investigation-locked-note">{data.state === "locked" ? "Signed by the medical director or designee and locked." : "A signature is on file, so the record can't be changed."} Unlocking needs a reason and removes every standing signature (they stay on the record's history).</p>}

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">Event</h3>
        <div className="grid grid-cols-1 md:grid-cols-[120px_1fr] gap-3 items-end">
          <PtField label="Survey year"><input className={ptInputClass} inputMode="numeric" maxLength={4} value={c.survey_year} disabled={!editable} onChange={(e) => set("survey_year", e.target.value.replace(/\D/g, ""))} data-testid="ptinv-survey_year" /></PtField>
          <PtField label="Instrument / method"><input className={ptInputClass} value={c.instrument_method} disabled={!editable} onChange={(e) => set("instrument_method", e.target.value)} data-testid="ptinv-instrument_method" /></PtField>
        </div>
        <div><span className="text-xs font-medium mr-2">Event</span>{PT_INV_CATEGORIES.map((x) => <Choice key={x.value} checked={c.category === x.value} label={x.label} disabled={!editable} onChange={() => set("category", x.value)} testId={`ptinv-category-${x.value}`} />)}
          {c.category === "other" && <input className={`${ptSelectClass} w-48`} placeholder="Other category" value={c.category_other} disabled={!editable} onChange={(e) => set("category_other", e.target.value)} data-testid="ptinv-category_other" />}</div>
        <div><span className="text-xs font-medium mr-2">Event number</span>{PT_INV_EVENT_NUMBERS.map((n) => <Choice key={n} checked={c.event_number === n} label={n} disabled={!editable} onChange={() => set("event_number", n)} testId={`ptinv-event_number-${n}`} />)}
          <span className="text-xs font-medium mx-2">Survey vendor</span>{PT_INV_VENDORS.map((v) => <Choice key={v} checked={c.vendor === v} label={v} disabled={!editable} onChange={() => set("vendor", v)} testId={`ptinv-vendor-${v}`} />)}
          {c.vendor === "Other" && <input className={`${ptSelectClass} w-40`} placeholder="Other vendor" value={c.vendor_other} disabled={!editable} onChange={(e) => set("vendor_other", e.target.value)} data-testid="ptinv-vendor_other" />}</div>
        <div className="rounded bg-muted/40 p-2"><span className="text-xs font-semibold mr-2">Result / initial assessment</span>{PT_INV_ASSESSMENTS.map((a) => <Choice key={a.value} type="checkbox" checked={c.assessment.includes(a.value)} label={a.label} disabled={!editable} onChange={() => toggle("assessment", a.value)} testId={`ptinv-assessment-${a.value}`} />)}</div>
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">Samples</h3>
        <div className="overflow-x-auto rounded border">
          <table className="w-full text-xs" style={{ minWidth: 1100 }}>
            <thead><tr className="text-muted-foreground border-b bg-muted/40">
              {["Sample #", "Analyte", "Reported result", "Peer mean / intended result", "Acceptable range", "Performing tech", "Repeat result", "Repeat acceptable?", "Repeat performing tech", "Comments", ""].map((h, i) => <th key={i} className="text-left py-2 px-1 font-medium">{h}</th>)}
            </tr></thead>
            <tbody>
              {c.samples.map((s, i) => (
                <tr key={i} className="border-b border-border/50 align-top" data-testid={`ptinv-sample-${i}`}>
                  {(["sample", "analyte", "reported", "intended", "acceptable_range"] as const).map((k) => <td key={k} className="p-1"><input className={`${ptSelectClass} w-full`} value={s[k]} disabled={!editable} onChange={(e) => setSample(i, { [k]: e.target.value })} data-testid={`ptinv-sample-${i}-${k}`} /></td>)}
                  <td className="p-1" style={{ minWidth: 140 }}><RosterPick roster={roster} id={s.tech_employee_id} name={s.tech_name} disabled={!editable} onPick={(id, name) => setSample(i, { tech_employee_id: id, tech_name: name })} testId={`ptinv-sample-${i}-tech`} /></td>
                  <td className="p-1"><input className={`${ptSelectClass} w-full`} value={s.repeat_result} disabled={!editable} onChange={(e) => setSample(i, { repeat_result: e.target.value })} data-testid={`ptinv-sample-${i}-repeat_result`} /></td>
                  <td className="p-1"><select className={ptSelectClass} value={s.repeat_acceptable} disabled={!editable} onChange={(e) => setSample(i, { repeat_acceptable: e.target.value as any })} data-testid={`ptinv-sample-${i}-repeat_acceptable`}><option value="" /> <option value="yes">Yes</option><option value="no">No</option></select></td>
                  <td className="p-1" style={{ minWidth: 140 }}><RosterPick roster={roster} id={s.repeat_tech_employee_id} name={s.repeat_tech_name} disabled={!editable} onPick={(id, name) => setSample(i, { repeat_tech_employee_id: id, repeat_tech_name: name })} testId={`ptinv-sample-${i}-repeat_tech`} /></td>
                  <td className="p-1"><input className={`${ptSelectClass} w-full`} value={s.comments} disabled={!editable} onChange={(e) => setSample(i, { comments: e.target.value })} data-testid={`ptinv-sample-${i}-comments`} /></td>
                  <td className="p-1">{editable && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => set("samples", c.samples.filter((_, j) => j !== i))}>Remove</Button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {editable && c.samples.length < PT_INV_MAX_SAMPLES && <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => set("samples", [...c.samples, emptyPtInvSample()])} data-testid="ptinv-sample-add">Add a sample</Button>}
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">Error type / investigation grid</h3>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {PT_INV_GRID.map((sec) => (
            <div key={sec.section} className="rounded border p-2 space-y-1">
              <div className="text-xs font-semibold text-primary">{sec.section}</div>
              {sec.items.map((it) => (
                <div key={it.key}>
                  <div className="flex items-start gap-2 text-xs" data-testid={`ptinv-grid-${it.key}`}>
                    <span className="whitespace-nowrap">{(["yes", "no", "na"] as const).map((v) => (
                      <label key={v} className="inline-flex items-center gap-0.5 mr-1.5"><input type="radio" name={`grid-${it.key}`} checked={c.grid[it.key] === v} disabled={!editable} onChange={() => set("grid", { ...c.grid, [it.key]: v })} data-testid={`ptinv-grid-${it.key}-${v}`} />{v === "na" ? "N/A" : v === "yes" ? "Yes" : "No"}</label>
                    ))}</span>
                    <span>{it.label}</span>
                  </div>
                  {it.key === "calibration" && (
                    <div className="grid grid-cols-3 gap-2 mt-1 ml-6">
                      <PtField label="Cal interval"><input className={`${ptSelectClass} w-full`} value={c.cal_interval} disabled={!editable} onChange={(e) => set("cal_interval", e.target.value)} data-testid="ptinv-cal_interval" /></PtField>
                      <PtField label="Last cal date"><input type="date" className={`${ptSelectClass} w-full`} value={c.last_cal_date} disabled={!editable} onChange={(e) => set("last_cal_date", e.target.value)} data-testid="ptinv-last_cal_date" /></PtField>
                      <PtField label="Last cal ver"><input type="date" className={`${ptSelectClass} w-full`} value={c.last_cal_ver} disabled={!editable} onChange={(e) => set("last_cal_ver", e.target.value)} data-testid="ptinv-last_cal_ver" /></PtField>
                    </div>
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-sm font-semibold">Findings, root cause and corrective action</h3>
        <PtField label="Investigation findings / probable cause">{ta("findings")}</PtField>
        <div><span className="text-xs font-medium mr-2">Root cause classification</span>{PT_INV_ROOT_CAUSES.map((r) => <Choice key={r.value} type="checkbox" checked={c.root_causes.includes(r.value)} label={r.label} disabled={!editable} onChange={() => toggle("root_causes", r.value)} testId={`ptinv-root-${r.value}`} />)}
          {c.root_causes.includes("other") && <input className={`${ptSelectClass} w-64`} placeholder="Explain other" value={c.root_cause_other} disabled={!editable} onChange={(e) => set("root_cause_other", e.target.value)} data-testid="ptinv-root_cause_other" />}</div>
        <PtField label="Corrective / preventive action and effectiveness check">{ta("action")}</PtField>
      </section>

      <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2 rounded border p-3">
          <h3 className="text-sm font-semibold">Retraining / competency</h3>
          <div><span className="text-xs font-medium mr-2">Is retraining/competency required?</span>
            <Choice checked={c.retraining_required === "yes"} label="Yes" disabled={!editable} onChange={() => set("retraining_required", "yes")} testId="ptinv-retraining-yes" />
            <Choice checked={c.retraining_required === "no"} label="No" disabled={!editable} onChange={() => set("retraining_required", "no")} testId="ptinv-retraining-no" /></div>
          {c.retraining_required === "yes" && (<>
            <PtField label="Performing tech"><RosterPick roster={roster} id={c.retraining_employee_id} name={c.retraining_name} disabled={!editable} onPick={(id, name) => setC((p) => ({ ...p, retraining_employee_id: id, retraining_name: name }))} testId="ptinv-retraining-person" /></PtField>
            {c.retraining_employee_id != null && <p className="text-xs"><Link href={`/labs/${labId}/veritacomp-app/employee/${c.retraining_employee_id}`} className="underline" data-testid="ptinv-retraining-veritacomp">Open {c.retraining_name || "their"} VeritaComp&trade; record</Link></p>}
            <PtField label="Date"><input type="date" className={ptInputClass} value={c.retraining_date} disabled={!editable} onChange={(e) => set("retraining_date", e.target.value)} data-testid="ptinv-retraining_date" /></PtField>
            <PtField label="Documentation" hint="Where the retraining or competency documentation is: the VeritaComp record, or the personnel file."><input className={ptInputClass} value={c.retraining_documentation} disabled={!editable} onChange={(e) => set("retraining_documentation", e.target.value)} data-testid="ptinv-retraining_documentation" /></PtField>
          </>)}
        </div>
        <div className="space-y-2 rounded border p-3">
          <h3 className="text-sm font-semibold">Patient impact</h3>
          <div><span className="text-xs font-medium mr-2" data-testid="ptinv-impact-question">{ptInvImpactQuestion(data.impact_wording)}</span>
            <Choice checked={c.patient_impact === "yes"} label="Yes" disabled={!editable} onChange={() => set("patient_impact", "yes")} testId="ptinv-impact-yes" />
            <Choice checked={c.patient_impact === "no"} label="No" disabled={!editable} onChange={() => set("patient_impact", "no")} testId="ptinv-impact-no" /></div>
          <PtField label="How was this determined">{ta("patient_impact_how", 3)}</PtField>
          {c.patient_impact === "yes" && <PtField label="Notification / correction process for affected patient results">{ta("patient_impact_process", 3)}</PtField>}
          <p className="text-[11px] text-muted-foreground">Describe how, never who: no patient names, record numbers or dates of birth.</p>
        </div>
      </section>

      {editable && (
        <div className="space-y-2">
          {data.missing.length > 0 && <div className="text-xs text-amber-700 dark:text-amber-400" data-testid="pt-investigation-missing"><p className="font-medium">Before it can be signed:</p><ul className="list-disc ml-5">{data.missing.map((m) => <li key={m}>{m}</li>)}</ul></div>}
          <PtError error={error} />
          <Button size="sm" disabled={saving || !dirty} onClick={save} data-testid="pt-investigation-save">{saving ? "Saving..." : dirty ? "Save" : "Saved"}</Button>
        </div>
      )}

      <section className="space-y-2" data-testid="pt-investigation-signoffs">
        <h3 className="text-sm font-semibold">Review and approval</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {data.signatures.map((s) => (
            <div key={s.role} className="rounded border p-2 text-xs space-y-1" data-testid={`pt-investigation-signoff-${s.role}`}>
              <p className="font-semibold">{s.label}</p>
              {s.signature
                ? <><p>{s.signature.typed_name}, {s.signature.signed_day ?? labDayOf(s.signature.signed_at)}</p><p className="text-muted-foreground">{signedWithText(s.signature.signed_with, s.signature.signed_with_provider)}{s.signature.via ? `. As ${s.signature.via.replace(/_/g, " ")}` : ""}</p></>
                : <p className="text-muted-foreground">{next === s.role ? "Next to sign." : "Not signed."}</p>}
            </div>
          ))}
        </div>
        {next && data.can?.sign && (dirty ? <p className="text-xs text-amber-700 dark:text-amber-400">Save your changes before signing.</p>
          : data.missing.length ? <p className="text-xs text-muted-foreground">Complete the investigation before it is signed.</p>
          : <SignForm labId={labId} id={data.id} role={next} onDone={after} />)}
        {next && !data.can?.sign && <p className="text-xs text-muted-foreground" data-testid="pt-investigation-waiting">Waiting for the {PT_INV_ROLE_WORDS[next]} to sign.</p>}
        {!editable && <PtError error={error} />}
      </section>

      {data.can?.unlock && (
        <section className="space-y-2 rounded border border-amber-300 dark:border-amber-800 p-3" data-testid="pt-investigation-unlock">
          <h3 className="text-sm font-semibold">Unlock</h3>
          <p className="text-xs text-muted-foreground">Every standing signature is removed and kept on the record's history, and the investigation can be changed and signed again.</p>
          <PtField label="Reason for unlocking"><input className={ptInputClass} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} data-testid="pt-investigation-unlock-reason" /></PtField>
          <Button size="sm" variant="outline" disabled={!reason.trim()} onClick={unlock} data-testid="pt-investigation-unlock-submit">Unlock</Button>
        </section>
      )}

      {data.history.length > 0 && (
        <section className="text-xs space-y-1" data-testid="pt-investigation-history">
          <h3 className="text-sm font-semibold">Earlier signatures</h3>
          {data.history.map((h, i) => <p key={i}>{PT_INV_ROLE_LABEL[h.role]}: {h.typed_name}, signed {h.signed_day ?? labDayOf(h.signed_at)}, removed {h.revoked_day ?? labDayOf(h.revoked_at)}: {h.revoke_reason}</p>)}
        </section>
      )}
    </div>
  );
}
