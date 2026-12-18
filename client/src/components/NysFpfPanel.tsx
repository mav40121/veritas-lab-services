// New York's Facility Personnel Form (DOH 709) on VeritaStaff (NYS CLEP PR 4, Michael 2026-12-18, Q78 = 1). Shown only for a lab whose
// jurisdiction is New York State (primary_regime NYS-CLEP); the server answers 404 for any other lab. One editable row per active
// roster person: what VeritaStaff already holds is shown, the lab enters the rest, and the download fills New York's own workbook
// in place (server/nysFpfWorkbook.ts). Rules: shared/nysFpf.ts.
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { API_BASE, responseErrorText } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useFreshRecord } from "@/lib/freshRecord";
import { labTodayIso } from "@/lib/labDate";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { FileSpreadsheet, ClipboardList, Save } from "lucide-react";
import {
  NYS_FPF_DEGREES, NYS_FPF_DEGREE_LABEL, NYS_FPF_HOURS, NYS_FPF_HOURS_LABEL, NYS_FPF_JOB_TITLES, NYS_FPF_JOB_TITLE_LABEL,
  NYS_FPF_LICENSE_TYPES, NYS_FPF_LICENSE_TYPE_LABEL, NYS_FPF_SHIFTS, NYS_FPF_TEXT_LIMITS, NYS_FPF_YEARS_EXPERIENCE, type NysFpfShift,
} from "@shared/nysFpf";

interface FpfValues {
  degree: string | null; major: string | null; degree_year: number | null; education_location: string | null; years_experience: string | null;
  fpf_job_title: string | null; supervisory: string | null; department: string | null; employment_hours: string | null;
  nys_license_type: string | null; nys_license_number: string | null;
  shift_wd_day: 0 | 1; shift_wd_evening: 0 | 1; shift_wd_night: 0 | 1; shift_we_day: 0 | 1; shift_we_evening: 0 | 1; shift_we_night: 0 | 1;
}
interface FpfPerson {
  staff_employee_id: number;
  last_name: string;
  first_name: string;
  middle_initial: string | null;
  title: string | null;
  hire_date: string | null;
  clia_roles: string[];
  default_supervisory: "Y" | "N";
  default_department: string;
  cq: { certificate_number: string; cq_type: string; expiration_date: string } | null;
  stored: (FpfValues & { updated_at: string | null }) | null;
  form: FpfValues & {
    supervisory: "Y" | "N"; supervisory_source: string; department: string; department_source: string;
    nys_license_number: string; license_number_source: string; nys_license_type: string; license_type_source: string;
  };
}
interface FpfData { today: string; ownOnly: boolean; formNumber: string; people: FpfPerson[] }

type Draft = Record<"degree" | "major" | "degree_year" | "education_location" | "years_experience" | "fpf_job_title" | "supervisory" | "department"
  | "employment_hours" | "nys_license_type" | "nys_license_number", string> & Record<NysFpfShift, boolean>;

const toDraft = (p: FpfPerson): Draft => {
  const s = p.stored;
  return {
    degree: s?.degree ?? "", major: s?.major ?? "", degree_year: s?.degree_year ? String(s.degree_year) : "", education_location: s?.education_location ?? "",
    years_experience: s?.years_experience ?? "", fpf_job_title: s?.fpf_job_title ?? "", supervisory: s?.supervisory ?? "", department: s?.department ?? "",
    employment_hours: s?.employment_hours ?? "", nys_license_type: s?.nys_license_type ?? "", nys_license_number: s?.nys_license_number ?? "",
    shift_wd_day: !!s?.shift_wd_day, shift_wd_evening: !!s?.shift_wd_evening, shift_wd_night: !!s?.shift_wd_night,
    shift_we_day: !!s?.shift_we_day, shift_we_evening: !!s?.shift_we_evening, shift_we_night: !!s?.shift_we_night,
  };
};
const sameDraft = (a: Draft, b: Draft) => (Object.keys(a) as Array<keyof Draft>).every((k) => a[k] === b[k]);
const toPayload = (d: Draft) => {
  const t = (v: string) => (v.trim() ? v.trim() : null);
  return {
    degree: t(d.degree), major: t(d.major), degree_year: t(d.degree_year), education_location: t(d.education_location), years_experience: t(d.years_experience),
    fpf_job_title: t(d.fpf_job_title), supervisory: t(d.supervisory), department: t(d.department), employment_hours: t(d.employment_hours),
    nys_license_type: t(d.nys_license_type), nys_license_number: t(d.nys_license_number),
    shift_wd_day: d.shift_wd_day, shift_wd_evening: d.shift_wd_evening, shift_wd_night: d.shift_wd_night,
    shift_we_day: d.shift_we_day, shift_we_evening: d.shift_we_evening, shift_we_night: d.shift_we_night,
  };
};

/** Fetches the filled form with the sign-in header and saves it under the server's file name. */
export async function downloadNysFpf(labId: number): Promise<void> {
  const res = await fetch(`${API_BASE}/api/labs/${labId}/nys-fpf.xlsx`, { headers: authHeaders() });
  if (!res.ok) throw new Error(await responseErrorText(res));
  const blob = await res.blob();
  const named = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") || "")?.[1];
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = named || `NYS_Facility_Personnel_Form_${labTodayIso()}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function NysFpfDownloadButton({ labId, variant = "outline", testid = "button-nys-fpf-download" }: { labId: number; variant?: "outline" | "default"; testid?: string }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant={variant}
      size="sm"
      disabled={busy}
      data-fn="export"
      data-testid={testid}
      title="New York's own Facility Personnel Form (DOH-709), filled in from the NYS personnel form tab. Submit it at your survey."
      onClick={async () => {
        setBusy(true);
        try { await downloadNysFpf(labId); } catch (e: any) {
          toast({ title: "Could not download the NYS Facility Personnel Form", description: String(e?.message || e), variant: "destructive" });
        } finally { setBusy(false); }
      }}
    >
      <FileSpreadsheet size={14} className="mr-1.5" /> {busy ? "Preparing..." : "NYS Facility Personnel Form (DOH-709)"}
    </Button>
  );
}

const SELECT_CLS = "w-full h-9 rounded border border-input bg-background text-foreground px-2 text-sm disabled:opacity-60";

function CodeSelect({ id, value, onChange, codes, labels, blankLabel, disabled, testid }: {
  id: string; value: string; onChange: (v: string) => void; codes: readonly string[]; labels?: Record<string, string>; blankLabel: string; disabled: boolean; testid: string;
}) {
  return (
    <select id={id} className={SELECT_CLS} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} data-testid={testid}>
      <option value="">{blankLabel}</option>
      {codes.map((c) => <option key={c} value={c}>{labels?.[c] ? `${c}: ${labels[c]}` : c}</option>)}
    </select>
  );
}

function PersonRow({ labId, person, rowNumber, canEdit }: { labId: number; person: FpfPerson; rowNumber: number | null; canEdit: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const base = toDraft(person);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const d = draft ?? base;
  const dirty = draft !== null && !sameDraft(draft, base);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => { setError(null); setDraft({ ...d, [k]: v }); };
  const id = person.staff_employee_id;
  const fid = (f: string) => `nys-fpf-${id}-${f}`;
  const save = useMutation({
    mutationFn: async () => {
      const r = await fetch(`${API_BASE}/api/labs/${labId}/nys-fpf/${id}`, {
        method: "PUT", headers: { ...authHeaders(), "Content-Type": "application/json" }, body: JSON.stringify(toPayload(d)),
      });
      if (!r.ok) throw new Error(await responseErrorText(r));
      return r.json() as Promise<{ changed: boolean; person: FpfPerson | null }>;
    },
    onSuccess: (res) => {
      qc.setQueryData<FpfData>(["nys-fpf", labId], (old) => old && res.person ? { ...old, people: old.people.map((p) => (p.staff_employee_id === id ? res.person! : p)) } : old);
      setDraft(null);
      // The list reads again so the row takes its place in the form's order if its job title changed.
      qc.invalidateQueries({ queryKey: ["nys-fpf", labId] });
      toast({ title: res.changed ? "Saved" : "No changes to save", description: `${person.first_name} ${person.last_name}` });
    },
    onError: (e: any) => setError(String(e?.message || e)),
  });
  const ro = !canEdit;
  const shiftBox = (s: NysFpfShift, label: string) => (
    <label className="flex items-center gap-1.5 text-sm cursor-pointer">
      <Checkbox checked={d[s]} onCheckedChange={(v) => set(s, v === true)} disabled={ro} data-testid={`${fid(s)}`} aria-label={label} />
      <span>{label.split(" ")[1]}</span>
    </label>
  );
  const roles = person.clia_roles.length ? person.clia_roles.join(", ") : "none";
  const supDefault = `Default: ${person.default_supervisory} (CLIA roles: ${roles})`;
  const typeDefault = person.cq && !d.nys_license_number.trim() ? "Default: CQ (NYS certificate)" : "Not entered";

  return (
    <div className="rounded border border-border p-3 space-y-3" data-testid={`nys-fpf-row-${id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-semibold">
            {rowNumber !== null && <span className="text-muted-foreground dark:text-gray-300 font-normal text-sm mr-1.5" title="The row on New York's form">Row {rowNumber}</span>}
            {person.last_name}, {person.first_name}
          </div>
          <div className="text-xs text-muted-foreground dark:text-gray-300" data-testid={`nys-fpf-from-staff-${id}`}>
            From VeritaStaff: {person.title || "no title"}; hired {person.hire_date || "date not on file"}; CLIA roles {roles}
          </div>
        </div>
        {canEdit && (
          <Button size="sm" onClick={() => save.mutate()} disabled={!dirty || save.isPending} data-testid={`nys-fpf-save-${id}`}>
            <Save size={14} className="mr-1.5" /> {save.isPending ? "Saving..." : "Save"}
          </Button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-3 gap-y-2">
        <div>
          <Label htmlFor={fid("job")}>Job title</Label>
          <CodeSelect id={fid("job")} value={d.fpf_job_title} onChange={(v) => set("fpf_job_title", v)} codes={NYS_FPF_JOB_TITLES} labels={NYS_FPF_JOB_TITLE_LABEL}
            blankLabel="Choose New York's code..." disabled={ro} testid={fid("fpf_job_title")} />
        </div>
        <div>
          <Label htmlFor={fid("degree")}>Degree</Label>
          <CodeSelect id={fid("degree")} value={d.degree} onChange={(v) => set("degree", v)} codes={NYS_FPF_DEGREES} labels={NYS_FPF_DEGREE_LABEL}
            blankLabel="Not entered" disabled={ro} testid={fid("degree")} />
        </div>
        <div>
          <Label htmlFor={fid("major")}>Major</Label>
          <Input id={fid("major")} value={d.major} maxLength={NYS_FPF_TEXT_LIMITS.major} onChange={(e) => set("major", e.target.value)} disabled={ro} data-testid={fid("major")} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <Label htmlFor={fid("year")}>Year</Label>
            <Input id={fid("year")} value={d.degree_year} inputMode="numeric" maxLength={4} placeholder="YYYY" onChange={(e) => set("degree_year", e.target.value.replace(/\D/g, ""))}
              disabled={ro} data-testid={fid("degree_year")} />
          </div>
          <div>
            <Label htmlFor={fid("fd")}>F/D</Label>
            <CodeSelect id={fid("fd")} value={d.education_location} onChange={(v) => set("education_location", v)} codes={["F", "D"]} labels={{ F: "Foreign", D: "Domestic" }}
              blankLabel="-" disabled={ro} testid={fid("education_location")} />
          </div>
        </div>
        <div>
          <Label htmlFor={fid("yrs")}>Years experience</Label>
          <CodeSelect id={fid("yrs")} value={d.years_experience} onChange={(v) => set("years_experience", v)} codes={NYS_FPF_YEARS_EXPERIENCE}
            blankLabel="Not entered" disabled={ro} testid={fid("years_experience")} />
        </div>
        <div>
          <Label htmlFor={fid("dept")}>Department</Label>
          <Input id={fid("dept")} value={d.department} maxLength={NYS_FPF_TEXT_LIMITS.department} placeholder={person.default_department || "No analyzers assigned"}
            onChange={(e) => set("department", e.target.value)} disabled={ro} data-testid={fid("department")} />
          <p className="text-xs text-muted-foreground dark:text-gray-300 mt-0.5" data-testid={fid("department-note")}>
            {d.department.trim() ? "Entered here" : person.default_department ? "Default: the assigned analyzers' departments" : "No default: no analyzers assigned"}
          </p>
        </div>
        <div>
          <Label htmlFor={fid("sup")}>Supervisory functions</Label>
          <CodeSelect id={fid("sup")} value={d.supervisory} onChange={(v) => set("supervisory", v)} codes={["Y", "N"]} labels={{ Y: "Yes", N: "No" }}
            blankLabel={supDefault} disabled={ro} testid={fid("supervisory")} />
        </div>
        <div>
          <Label htmlFor={fid("hrs")}>Hours</Label>
          <CodeSelect id={fid("hrs")} value={d.employment_hours} onChange={(v) => set("employment_hours", v)} codes={NYS_FPF_HOURS} labels={NYS_FPF_HOURS_LABEL}
            blankLabel="Not entered" disabled={ro} testid={fid("employment_hours")} />
        </div>
        <div>
          <Label htmlFor={fid("lictype")}>License type</Label>
          <CodeSelect id={fid("lictype")} value={d.nys_license_type} onChange={(v) => set("nys_license_type", v)} codes={NYS_FPF_LICENSE_TYPES} labels={NYS_FPF_LICENSE_TYPE_LABEL}
            blankLabel={typeDefault} disabled={ro} testid={fid("nys_license_type")} />
        </div>
        <div>
          <Label htmlFor={fid("licno")}>ID number or CQ code</Label>
          <Input id={fid("licno")} value={d.nys_license_number} maxLength={NYS_FPF_TEXT_LIMITS.nys_license_number} placeholder={person.cq?.certificate_number ?? ""}
            onChange={(e) => set("nys_license_number", e.target.value)} disabled={ro} data-testid={fid("nys_license_number")} />
          {person.cq && !d.nys_license_number.trim() && (
            <p className="text-xs text-muted-foreground dark:text-gray-300 mt-0.5" data-testid={fid("cq-note")}>Default: the CQ number on the NYS certificates tab</p>
          )}
        </div>
        <div className="sm:col-span-2">
          <span className="text-sm font-medium">Shift</span>
          <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1">
            <span className="text-xs text-muted-foreground dark:text-gray-300 w-14 pt-0.5">Weekday</span>
            {shiftBox("shift_wd_day", "Weekday Day")}{shiftBox("shift_wd_evening", "Weekday Evening")}{shiftBox("shift_wd_night", "Weekday Night")}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1">
            <span className="text-xs text-muted-foreground dark:text-gray-300 w-14 pt-0.5">Weekend</span>
            {shiftBox("shift_we_day", "Weekend Day")}{shiftBox("shift_we_evening", "Weekend Evening")}{shiftBox("shift_we_night", "Weekend Night")}
          </div>
        </div>
      </div>
      {dirty && canEdit && <p className="text-xs text-amber-800 dark:text-amber-300" data-testid={`nys-fpf-unsaved-${id}`}>Not saved yet.</p>}
      {error && <p className="text-sm text-red-700 dark:text-red-300" data-testid={`nys-fpf-error-${id}`}>Not saved: {error}</p>}
    </div>
  );
}

export function NysFpfPanel({ activeLabId, readOnly }: { activeLabId: number | null; readOnly: boolean }) {
  const q = useQuery<FpfData>({
    queryKey: ["nys-fpf", activeLabId], enabled: !!activeLabId, refetchOnMount: "always",
    queryFn: async () => {
      const r = await fetch(`${API_BASE}/api/labs/${activeLabId}/nys-fpf`, { headers: authHeaders() });
      if (!r.ok) throw new Error(await responseErrorText(r));
      return r.json();
    },
  });
  // The rows are edit forms: they fill only from a read made after this tab opened (client/src/lib/freshRecord.ts).
  const data = useFreshRecord(q);
  if (!activeLabId) return null;
  if (q.isError) return <p className="text-sm text-destructive">Couldn't load the form: {String((q.error as any)?.message || "")}</p>;
  if (!data) return <p className="text-sm text-muted-foreground">Loading...</p>;
  const canEdit = !readOnly && !data.ownOnly;

  return (
    <div className="space-y-5" data-testid="nys-fpf-panel">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-3xl">
          <h2 className="text-xl font-semibold flex items-center gap-2"><ClipboardList size={20} className="text-primary" /> NYS Facility Personnel Form</h2>
          {data.ownOnly ? (
            <p className="text-sm text-muted-foreground mt-1" data-testid="nys-fpf-intro">
              Your row on New York's Facility Personnel Form ({data.formNumber}). Your laboratory fills it in and submits the form at its survey.
            </p>
          ) : (
            <>
              <p className="text-sm text-muted-foreground mt-1" data-testid="nys-fpf-intro">
                The download is New York's own Facility Personnel Form ({data.formNumber}), filled in from this tab. Submit it at your survey, along
                with the CMS 209.
              </p>
              <p className="text-sm text-muted-foreground mt-1">
                People are listed in the form's order: the director, then assistant directors, then everyone else by last name. Choose each person's
                job title from New York's codes; anyone without one is listed last. New York's instructions list a sole director as Assistant
                Director (AD).
              </p>
            </>
          )}
        </div>
        {!data.ownOnly && <NysFpfDownloadButton labId={activeLabId} variant="default" testid="nys-fpf-download" />}
      </div>

      <Card>
        <CardContent className="pt-5 space-y-3">
          <h3 className="font-semibold">{data.ownOnly ? "Your row" : `People on the form (${data.people.length})`}</h3>
          {data.people.length === 0 ? (
            <p className="text-sm text-muted-foreground dark:text-gray-300" data-testid="nys-fpf-empty">No active people on the roster yet.</p>
          ) : (
            data.people.map((p, i) => <PersonRow key={p.staff_employee_id} labId={activeLabId} person={p} rowNumber={data.ownOnly ? null : 16 + i} canEdit={canEdit} />)
          )}
        </CardContent>
      </Card>
    </div>
  );
}
