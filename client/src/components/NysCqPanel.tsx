// NYS certificates of qualification on VeritaStaff (NYS CLEP PR 3, Michael 2026-12-17, Q59 = 1). Shown only for a lab whose
// jurisdiction is New York State (primary_regime NYS-CLEP); the server answers 404 for any other lab. Rules: shared/nysCq.ts.
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { API_BASE, responseErrorText } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableHeader, TableRow, TableHead, TableBody, TableCell } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { Plus, Pencil, Trash2, AlertTriangle, ShieldCheck } from "lucide-react";
import { NYS_PERMIT_CATEGORIES, NYS_CQ_TYPE_LABEL, NYS_CQ_RENEWAL_LEAD_DAYS, NYS_CQ_RENEWAL_NOTICE_DAYS, type NysCqStatus, type NysCqType } from "@shared/nysCq";

interface Cert {
  id: number;
  staff_employee_id: number;
  employee_name: string | null;
  employee_active: boolean;
  cq_type: NysCqType;
  type_label: string;
  type_citation: string;
  certificate_number: string | null;
  issued_date: string | null;
  expiration_date: string;
  categories: Array<{ key: string; name: string }>;
  notes: string | null;
  renewal_deadline: string;
  renewal_citation: string;
  days_to_renewal_deadline: number;
  days_to_expiration: number;
  status: NysCqStatus;
  status_label: string;
}
interface CoverageRow { key: string; name: string; holders: Array<{ staff_employee_id: number; employee_name: string | null; status: NysCqStatus; status_label: string; expiration_date: string }> }
interface NysCqData {
  today: string;
  ownOnly: boolean;
  transition: { open: boolean; ends: string; text: string };
  permitCategories: string[] | null;
  coverage: CoverageRow[] | null;
  certificates: Cert[];
}
export interface NysCqPerson { id: number; name: string; active: boolean }

const STATUS_CLASS: Record<NysCqStatus, string> = {
  current: "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200",
  renewal_due: "bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200",
  renewal_deadline_passed: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200",
  expired: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200",
};
function StatusBadge({ status, label }: { status: NysCqStatus; label: string }) {
  return <span className={`inline-block rounded px-2 py-0.5 text-xs font-semibold ${STATUS_CLASS[status]}`} data-testid={`nys-cq-status-${status}`}>{label}</span>;
}

interface FormState { id: number | null; staff_employee_id: string; cq_type: NysCqType; certificate_number: string; issued_date: string; expiration_date: string; categories: string[]; notes: string }
const emptyForm = (): FormState => ({ id: null, staff_employee_id: "", cq_type: "TD", certificate_number: "", issued_date: "", expiration_date: "", categories: [], notes: "" });

function CategoryPicker({ value, onChange, testid }: { value: string[]; onChange: (v: string[]) => void; testid: string }) {
  const toggle = (k: string) => onChange(value.includes(k) ? value.filter((x) => x !== k) : [...value, k]);
  return (
    <div className="grid sm:grid-cols-2 gap-x-4 gap-y-1.5 max-h-72 overflow-y-auto rounded border border-border p-2" data-testid={testid}>
      {NYS_PERMIT_CATEGORIES.map((c) => (
        <label key={c.key} className="flex items-start gap-2 text-sm cursor-pointer">
          <Checkbox checked={value.includes(c.key)} onCheckedChange={() => toggle(c.key)} data-testid={`${testid}-${c.key}`} />
          <span><span className="text-muted-foreground">({c.key})</span> {c.name}</span>
        </label>
      ))}
    </div>
  );
}

export function NysCqPanel({ activeLabId, people, readOnly }: { activeLabId: number | null; people: NysCqPerson[]; readOnly: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const base = activeLabId ? `${API_BASE}/api/labs/${activeLabId}/nys-cq` : null;
  const q = useQuery<NysCqData>({
    queryKey: ["nys-cq", activeLabId], enabled: !!base,
    queryFn: async () => { const r = await fetch(base!, { headers: authHeaders() }); if (!r.ok) throw new Error(await responseErrorText(r)); return r.json(); },
  });
  const invalidate = () => qc.invalidateQueries({ queryKey: ["nys-cq", activeLabId] });
  const send = async (url: string, method: string, body: any) => {
    const r = await fetch(url, { method, headers: { ...authHeaders(), "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(await responseErrorText(r));
    return r.json();
  };

  const [form, setForm] = useState<FormState | null>(null);
  const [removing, setRemoving] = useState<{ id: number; reason: string } | null>(null);
  const [editingCats, setEditingCats] = useState<string[] | null>(null);

  const saveMut = useMutation({
    mutationFn: async (f: FormState) => send(f.id ? `${base}/certificates/${f.id}` : `${base}/certificates`, f.id ? "PUT" : "POST", {
      staff_employee_id: Number(f.staff_employee_id), cq_type: f.cq_type, certificate_number: f.certificate_number, issued_date: f.issued_date || null,
      expiration_date: f.expiration_date, categories: f.cq_type === "TD" ? f.categories : [], notes: f.notes,
    }),
    onSuccess: (_d, f) => { setForm(null); invalidate(); toast({ title: f.id ? "Certificate updated" : "Certificate added" }); },
    onError: (e: any) => toast({ title: "Not saved", description: String(e?.message || e), variant: "destructive" }),
  });
  const removeMut = useMutation({
    mutationFn: async (x: { id: number; reason: string }) => send(`${base}/certificates/${x.id}/remove`, "POST", { reason: x.reason }),
    onSuccess: () => { setRemoving(null); invalidate(); toast({ title: "Certificate removed", description: "It stays on file with the reason." }); },
    onError: (e: any) => toast({ title: "Not removed", description: String(e?.message || e), variant: "destructive" }),
  });
  const catsMut = useMutation({
    mutationFn: async (cats: string[]) => send(`${base}/permit-categories`, "PUT", { categories: cats }),
    onSuccess: () => { setEditingCats(null); invalidate(); toast({ title: "Permit categories saved" }); },
    onError: (e: any) => toast({ title: "Not saved", description: String(e?.message || e), variant: "destructive" }),
  });

  if (!activeLabId) return null;
  if (q.isLoading) return <p className="text-sm text-muted-foreground">Loading...</p>;
  if (q.isError || !q.data) return <p className="text-sm text-destructive">Couldn't load the certificates: {String((q.error as any)?.message || "")}</p>;
  const d = q.data;
  const canEdit = !readOnly && !d.ownOnly;
  const activePeople = people.filter((p) => p.active);
  const openEdit = (c: Cert) => setForm({
    id: c.id, staff_employee_id: String(c.staff_employee_id), cq_type: c.cq_type, certificate_number: c.certificate_number ?? "", issued_date: c.issued_date ?? "",
    expiration_date: c.expiration_date, categories: c.categories.map((x) => x.key), notes: c.notes ?? "",
  });
  const uncovered = (d.coverage ?? []).filter((c) => c.holders.length === 0);

  return (
    <div className="space-y-5" data-testid="nys-cq-panel">
      <div>
        <h2 className="text-xl font-semibold flex items-center gap-2"><ShieldCheck size={20} className="text-primary" /> NYS certificates of qualification</h2>
        <p className="text-sm text-muted-foreground mt-1">
          New York State, 10 NYCRR Subpart 58-6. Enter the number and dates printed on each certificate. A certificate is valid for two years.
          The renewal application is due {NYS_CQ_RENEWAL_LEAD_DAYS.LD} days before expiration for a laboratory director (58-6.2(c)) and{" "}
          {NYS_CQ_RENEWAL_LEAD_DAYS.TD} days before for a technical director (58-6.4(d)). A certificate reads Renewal due from {NYS_CQ_RENEWAL_NOTICE_DAYS} days
          before that deadline.
        </p>
      </div>

      {d.transition.open && (
        <div className="rounded border border-amber-300 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-700 p-3 text-sm flex gap-2" data-testid="nys-cq-transition">
          <AlertTriangle size={16} className="text-amber-700 dark:text-amber-300 shrink-0 mt-0.5" />
          <span>{d.transition.text}</span>
        </div>
      )}

      {!d.ownOnly && (
        <Card>
          <CardContent className="pt-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold">Categories on your NYS permit</h3>
              {canEdit && editingCats === null && (
                <Button size="sm" variant="outline" onClick={() => setEditingCats(d.permitCategories ?? [])} data-testid="nys-cq-edit-permit">Edit permit categories</Button>
              )}
            </div>
            {editingCats !== null ? (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">Tick the technical director categories on your laboratory's permit (10 NYCRR 58-6.4(f)).</p>
                <CategoryPicker value={editingCats} onChange={setEditingCats} testid="nys-cq-permit-picker" />
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => catsMut.mutate(editingCats)} disabled={catsMut.isPending} data-testid="nys-cq-save-permit">Save</Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditingCats(null)}>Cancel</Button>
                </div>
              </div>
            ) : d.permitCategories == null ? (
              <p className="text-sm text-muted-foreground" data-testid="nys-cq-permit-empty">Not entered yet. Enter them to see which categories have a technical director certificate on file.</p>
            ) : (
              <div className="space-y-1.5" data-testid="nys-cq-coverage">
                {(d.coverage ?? []).map((c) => (
                  <div key={c.key} className="flex flex-wrap items-baseline gap-x-2 text-sm" data-testid={`nys-cq-coverage-${c.key}`}>
                    <span className="font-medium">({c.key}) {c.name}:</span>
                    {c.holders.length === 0 ? (
                      <span className="text-red-700 dark:text-red-300 font-semibold">No unexpired technical director certificate on file here</span>
                    ) : c.holders.map((h) => (
                      <span key={`${c.key}-${h.staff_employee_id}-${h.expiration_date}`} className="inline-flex items-center gap-1">
                        {h.employee_name ?? "Unknown"} <StatusBadge status={h.status} label={h.status_label} />
                      </span>
                    ))}
                  </div>
                ))}
                {uncovered.length > 0 && (
                  <p className="text-xs text-muted-foreground pt-1">This reads only the certificates entered here; it says nothing about records kept elsewhere.</p>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="pt-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">{d.ownOnly ? "Your certificates" : "Certificates on file"}</h3>
            {canEdit && !form && (
              <Button size="sm" onClick={() => setForm(emptyForm())} data-testid="nys-cq-add"><Plus size={14} className="mr-1" /> Add certificate</Button>
            )}
          </div>

          {form && (
            <div className="rounded border border-border p-3 space-y-3 bg-muted/30" data-testid="nys-cq-form">
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="nys-cq-person">Person</Label>
                  <select id="nys-cq-person" className="w-full h-9 rounded border border-input bg-background px-2 text-sm" value={form.staff_employee_id}
                    onChange={(e) => setForm({ ...form, staff_employee_id: e.target.value })} data-testid="nys-cq-form-person">
                    <option value="">Choose...</option>
                    {(form.id ? people : activePeople).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </div>
                <div>
                  <Label htmlFor="nys-cq-type">Certificate</Label>
                  <select id="nys-cq-type" className="w-full h-9 rounded border border-input bg-background px-2 text-sm" value={form.cq_type}
                    onChange={(e) => setForm({ ...form, cq_type: e.target.value as NysCqType })} data-testid="nys-cq-form-type">
                    <option value="LD">{NYS_CQ_TYPE_LABEL.LD} (10 NYCRR 58-6.2)</option>
                    <option value="TD">{NYS_CQ_TYPE_LABEL.TD} (10 NYCRR 58-6.4)</option>
                  </select>
                </div>
                <div>
                  <Label htmlFor="nys-cq-number">Certificate number</Label>
                  <Input id="nys-cq-number" value={form.certificate_number} maxLength={40} onChange={(e) => setForm({ ...form, certificate_number: e.target.value })} data-testid="nys-cq-form-number" />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label htmlFor="nys-cq-issued">Issued</Label>
                    <Input id="nys-cq-issued" type="date" value={form.issued_date} onChange={(e) => setForm({ ...form, issued_date: e.target.value })} data-testid="nys-cq-form-issued" />
                  </div>
                  <div>
                    <Label htmlFor="nys-cq-expires">Expires</Label>
                    <Input id="nys-cq-expires" type="date" value={form.expiration_date} onChange={(e) => setForm({ ...form, expiration_date: e.target.value })} data-testid="nys-cq-form-expires" />
                  </div>
                </div>
              </div>
              {form.cq_type === "TD" && (
                <div>
                  <Label>Categories on this certificate</Label>
                  <CategoryPicker value={form.categories} onChange={(v) => setForm({ ...form, categories: v })} testid="nys-cq-form-cats" />
                </div>
              )}
              <div>
                <Label htmlFor="nys-cq-notes">Notes</Label>
                <Input id="nys-cq-notes" value={form.notes} maxLength={500} onChange={(e) => setForm({ ...form, notes: e.target.value })} data-testid="nys-cq-form-notes" />
              </div>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => saveMut.mutate(form)} disabled={saveMut.isPending} data-testid="nys-cq-form-save">{form.id ? "Save changes" : "Add certificate"}</Button>
                <Button size="sm" variant="ghost" onClick={() => setForm(null)}>Cancel</Button>
              </div>
            </div>
          )}

          {d.certificates.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="nys-cq-empty">No certificates entered yet.</p>
          ) : (
            <>
            {/* Narrow screens: one card per certificate, so nothing is cut off at the card's edge. */}
            <div className="md:hidden space-y-3" data-testid="nys-cq-cards">
              {d.certificates.map((c) => (
                <div key={c.id} className="rounded border border-border p-3 space-y-1.5 text-sm" data-testid={`nys-cq-card-${c.id}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-medium">{c.employee_name ?? "Unknown"}{!c.employee_active && <span className="text-xs text-muted-foreground"> (inactive)</span>}</div>
                      <div>{c.type_label} <span className="text-xs text-muted-foreground">{c.type_citation}</span></div>
                    </div>
                    <StatusBadge status={c.status} label={c.status_label} />
                  </div>
                  {c.cq_type === "TD" && <div>{c.categories.map((x) => <div key={x.key}>({x.key}) {x.name}</div>)}</div>}
                  <div className="grid grid-cols-2 gap-x-3 gap-y-0.5">
                    {c.certificate_number && <><span className="text-muted-foreground">Number</span><span>{c.certificate_number}</span></>}
                    {c.issued_date && <><span className="text-muted-foreground">Issued</span><span>{c.issued_date}</span></>}
                    <span className="text-muted-foreground">Expires</span><span>{c.expiration_date}</span>
                    <span className="text-muted-foreground">Apply to renew by</span><span>{c.renewal_deadline} <span className="text-xs text-muted-foreground">{c.renewal_citation}</span></span>
                  </div>
                  {canEdit && (
                    <div className="flex gap-1 pt-1">
                      <Button size="sm" variant="outline" onClick={() => openEdit(c)} data-testid={`nys-cq-card-edit-${c.id}`}><Pencil size={14} className="mr-1" /> Edit</Button>
                      <Button size="sm" variant="outline" onClick={() => setRemoving({ id: c.id, reason: "" })} data-testid={`nys-cq-card-remove-${c.id}`}><Trash2 size={14} className="mr-1" /> Remove</Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div className="hidden md:block overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Person</TableHead>
                    <TableHead>Certificate</TableHead>
                    <TableHead>Categories</TableHead>
                    <TableHead>Number</TableHead>
                    <TableHead>Issued</TableHead>
                    <TableHead>Expires</TableHead>
                    <TableHead>Apply to renew by</TableHead>
                    <TableHead>Status</TableHead>
                    {canEdit && <TableHead />}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {d.certificates.map((c) => (
                    <TableRow key={c.id} data-testid={`nys-cq-row-${c.id}`}>
                      <TableCell>{c.employee_name ?? "Unknown"}{!c.employee_active && <span className="text-xs text-muted-foreground"> (inactive)</span>}</TableCell>
                      <TableCell>{c.type_label}<div className="text-xs text-muted-foreground">{c.type_citation}</div></TableCell>
                      <TableCell className="text-sm">{c.cq_type === "LD" ? <span className="text-muted-foreground">Not by category</span> : c.categories.map((x) => <div key={x.key}>({x.key}) {x.name}</div>)}</TableCell>
                      <TableCell>{c.certificate_number ?? ""}</TableCell>
                      <TableCell>{c.issued_date ?? ""}</TableCell>
                      <TableCell>{c.expiration_date}</TableCell>
                      <TableCell>{c.renewal_deadline}<div className="text-xs text-muted-foreground">{c.renewal_citation}</div></TableCell>
                      <TableCell><StatusBadge status={c.status} label={c.status_label} /></TableCell>
                      {canEdit && (
                        <TableCell className="whitespace-nowrap">
                          <Button size="sm" variant="ghost" onClick={() => openEdit(c)} title="Edit" data-testid={`nys-cq-edit-${c.id}`}><Pencil size={14} /></Button>
                          <Button size="sm" variant="ghost" onClick={() => setRemoving({ id: c.id, reason: "" })} title="Remove" data-testid={`nys-cq-remove-${c.id}`}><Trash2 size={14} /></Button>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            </>
          )}

          {removing && (
            <div className="rounded border border-border p-3 space-y-2" data-testid="nys-cq-remove-form">
              <Label htmlFor="nys-cq-remove-reason">Why is this certificate being removed? It stays on file with the reason.</Label>
              <Input id="nys-cq-remove-reason" value={removing.reason} maxLength={500} onChange={(e) => setRemoving({ ...removing, reason: e.target.value })} data-testid="nys-cq-remove-reason" />
              <div className="flex gap-2">
                <Button size="sm" variant="destructive" onClick={() => removeMut.mutate(removing)} disabled={removeMut.isPending || !removing.reason.trim()} data-testid="nys-cq-remove-confirm">Remove</Button>
                <Button size="sm" variant="ghost" onClick={() => setRemoving(null)}>Cancel</Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
