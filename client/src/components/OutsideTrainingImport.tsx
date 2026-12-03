// VeritaCEU: outside training records from a learning system's or a course provider's export (B16b; server/outsideTraining.ts,
// shared/outsideTraining.ts). Choose the file, map its columns (remembered for the lab after an import), choose anyone the roster
// doesn't settle, look at what every row would do, then import. A whole import is taken back with a reason. Importing is for the
// lab's owner, an admin and VeritaStaff editors; a view-only seat reads the imports on file.
import { useEffect, useMemo, useRef, useState } from "react";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { labStampLabel } from "@/lib/labDate";
import { useToast } from "@/hooks/use-toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ReasonDialog } from "@/components/equipment/equipmentShared";
import { OT_FIELDS, OT_OUTCOME_LABEL, type OtCounts, type OtMapping, type OtOutcome, type OtPlannedRow, type OtUnmatchedPerson } from "@shared/outsideTraining";

interface Setup { mapping: { mapping: OtMapping; updated_by_name: string | null; updated_at: string } | null; roster: Array<{ id: number; name: string }>; can_import: boolean; max_rows: number; max_mb: number }
interface Inspect { file_name: string; file_sha256: string; kind: "csv" | "xlsx"; sheets: string[]; sheet: string | null; header_row: number; headers: string[]; sample: Array<{ row: number; cells: string[] }>; data_rows: number }
interface Preview { file_name: string; file_sha256: string; can_import: boolean; counts: OtCounts; rows: OtPlannedRow[]; people: OtUnmatchedPerson[] }
interface ImportRow {
  id: number; file_name: string; imported_by_name: string; imported_at: string; record_count: number; duplicate_count: number; unplaced_count: number;
  undone_at: string | null; undone_by_name: string | null; undo_reason: string | null; undone_count: number | null; records_on_file: number;
}

const SELECT = "h-9 w-full min-w-0 rounded-md border border-border bg-background px-2 text-sm text-foreground";
const num = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const outcomeClass: Record<OtOutcome, string> = {
  ready: "border-emerald-600/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300",
  duplicate: "border-border bg-muted text-foreground",
  unplaced: "border-amber-600/30 bg-amber-500/10 text-amber-900 dark:text-amber-300",
};
const LEAVE_OUT = "0";

async function sendFile(url: string, file: File, fields: Record<string, string | undefined>): Promise<{ ok: boolean; data: any }> {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) fd.append(k, v);
  fd.append("file", file);
  try {
    const r = await fetch(url, { method: "POST", headers: authHeaders(), body: fd });
    return { ok: r.ok, data: await r.json().catch(() => ({})) };
  } catch {
    return { ok: false, data: { error: "The file couldn't be sent. If it was saved again after you chose it, choose it again." } };
  }
}

/** The mapping kept for the lab, where this file has those columns; otherwise blank for a person to choose. */
function startingMapping(info: Inspect, saved: OtMapping | null): OtMapping {
  const columns: OtMapping["columns"] = {};
  for (const [k, v] of Object.entries(saved?.columns ?? {})) if (v && info.headers.includes(v)) (columns as any)[k] = v;
  return { sheet: info.sheet, headerRow: info.header_row, dateOrder: saved?.dateOrder ?? "mdy", columns };
}

export function OutsideTrainingImport({ labId }: { labId: number | null }) {
  const { toast } = useToast();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [imports, setImports] = useState<ImportRow[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [info, setInfo] = useState<Inspect | null>(null);
  const [mapping, setMapping] = useState<OtMapping | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [tab, setTab] = useState<OtOutcome>("ready");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [undoing, setUndoing] = useState<{ row: ImportRow; willRemove: number; stays: Array<{ id: number; title: string; employee_name: string; why: string }> } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  async function load() {
    if (!labId) return;
    try {
      const [s, l] = await Promise.all([
        fetch(`${API_BASE}/api/labs/${labId}/veritaceu/imports/setup`, { headers: authHeaders() }),
        fetch(`${API_BASE}/api/labs/${labId}/veritaceu/imports`, { headers: authHeaders() }),
      ]);
      setSetup(s.ok ? await s.json() : null);
      if (!l.ok) throw new Error();
      setImports((await l.json()).imports);
      setLoadError(false);
    } catch { setLoadError(true); }
  }
  useEffect(() => { clearFile(); load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [labId]);

  function clearFile() {
    setFile(null); setInfo(null); setMapping(null); setPreview(null); setChoices({}); setProblem(null);
    if (input.current) input.current.value = "";
  }

  async function inspect(f: File, at: { sheet?: string | null; headerRow?: number } = {}) {
    if (!labId) return;
    setBusy("inspect"); setProblem(null); setPreview(null); setDone(null);
    try {
      const r = await sendFile(`${API_BASE}/api/labs/${labId}/veritaceu/imports/inspect`, f, { sheet: at.sheet || undefined, headerRow: at.headerRow ? String(at.headerRow) : undefined });
      if (!r.ok) { setProblem(r.data.error || "The file couldn't be read."); setInfo(null); setMapping(null); return; }
      const i = r.data as Inspect;
      setInfo(i);
      setMapping(startingMapping(i, setup?.mapping?.mapping ?? null));
    } finally { setBusy(null); }
  }

  const sentChoices = () => Object.fromEntries(Object.entries(choices).filter(([, v]) => v !== "").map(([k, v]) => [k, Number(v)]));

  async function runPreview() {
    if (!labId || !file || !mapping) return;
    setBusy("preview"); setProblem(null); setDone(null);
    try {
      const r = await sendFile(`${API_BASE}/api/labs/${labId}/veritaceu/imports/preview`, file, { mapping: JSON.stringify(mapping), people: JSON.stringify(sentChoices()) });
      if (!r.ok) { setProblem(r.data.error || "The file couldn't be read."); setPreview(null); return; }
      const p = r.data as Preview;
      setPreview(p);
      setTab(p.counts.ready ? "ready" : p.counts.unplaced ? "unplaced" : "duplicate");
    } finally { setBusy(null); }
  }

  async function runImport() {
    if (!labId || !file || !mapping || !preview) return;
    setBusy("import"); setProblem(null);
    try {
      const expected = { ...preview.counts, file_sha256: preview.file_sha256 };
      const r = await sendFile(`${API_BASE}/api/labs/${labId}/veritaceu/imports`, file, { mapping: JSON.stringify(mapping), people: JSON.stringify(sentChoices()), expected: JSON.stringify(expected) });
      if (!r.ok) { setProblem(r.data.error || "The import didn't run."); return; }
      setDone(`${plural(r.data.counts.ready, "record")} imported for ${plural(r.data.people, "person", "people")}. ${num(r.data.counts.duplicate)} duplicate and ${num(r.data.counts.unplaced)} that couldn't be placed were left out.`);
      toast({ title: "Outside training imported" });
      clearFile();
      load();
    } finally { setBusy(null); }
  }

  async function startUndo(row: ImportRow) {
    const r = await fetch(`${API_BASE}/api/labs/${labId}/veritaceu/imports/${row.id}`, { headers: authHeaders() });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) { toast({ title: data.error || "Could not open the import", variant: "destructive" }); return; }
    setUndoing({ row, willRemove: data.undo.will_remove, stays: data.undo.stays });
  }

  const canImport = !!setup?.can_import;
  const shownRows = useMemo(() => (preview?.rows ?? []).filter((r) => r.outcome === tab), [preview, tab]);
  const roster = setup?.roster ?? [];

  return (
    <div className="space-y-5" data-testid="ot-import">
      {setup && (
        <Card>
          <CardContent className="p-4 space-y-4">
            <div>
              <h2 className="font-semibold">Import outside training</h2>
              <p className="text-sm text-muted-foreground mt-1">
                Load completed courses for many people at once from a CSV or Excel export of your learning system or a course provider. Each person is matched to your roster by email, else by their exact name; anyone it can't settle is listed for you to choose. Nothing is stored until you import, and the file itself is not kept. Credits count toward each person's CE requirement as a typed entry does.
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-0 flex-1">
                <label className="text-xs font-medium" htmlFor="ot-import-file">File</label>
                <Input id="ot-import-file" ref={input} type="file" accept=".csv,.txt,.xlsx" className="h-9 text-xs mt-1"
                  onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); setInfo(null); setMapping(null); setPreview(null); setChoices({}); if (f) inspect(f); }} data-testid="ot-import-file" data-fn="import" />
                <p className="text-[11px] text-muted-foreground mt-1">CSV or Excel (.xlsx), up to {setup.max_mb} MB and {num(setup.max_rows)} rows. A file holding patient information is refused.</p>
              </div>
              {file && <Button variant="outline" size="sm" onClick={clearFile}>Start over</Button>}
            </div>
            {busy === "inspect" && <p className="text-sm text-muted-foreground">Reading the file...</p>}
            {problem && <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive" data-testid="ot-import-problem">{problem}</div>}
            {done && <div className="rounded-md border border-emerald-600/30 bg-emerald-500/10 p-3 text-sm text-emerald-900 dark:text-emerald-200" data-testid="ot-import-done">{done}</div>}

            {info && mapping && (
              <div className="space-y-3" data-testid="ot-import-mapping">
                <div className="text-sm font-semibold">Match the columns</div>
                <p className="text-xs text-muted-foreground">
                  {info.file_name}: {plural(info.data_rows, "row")} under row {info.header_row}.{setup.mapping ? ` The columns your lab used last time are chosen where this file has them (saved by ${setup.mapping.updated_by_name || "your lab"}).` : " Your choices are remembered for the next file."}
                </p>
                <div className="grid gap-2 sm:grid-cols-3">
                  {info.sheets.length > 1 && (
                    <label className="text-xs font-medium">Sheet
                      <select className={SELECT} value={info.sheet ?? ""} onChange={(e) => file && inspect(file, { sheet: e.target.value })} data-testid="ot-import-sheet">
                        {info.sheets.map((s) => <option key={s} value={s}>{s}</option>)}
                      </select>
                    </label>
                  )}
                  <label className="text-xs font-medium">Header row
                    <Input type="number" min={1} max={50} className="h-9" value={info.header_row} onChange={(e) => { const n = Number(e.target.value); if (file && Number.isInteger(n) && n >= 1 && n <= 50) inspect(file, { sheet: info.sheet, headerRow: n }); }} data-testid="ot-import-header-row" />
                  </label>
                  <label className="text-xs font-medium">Dates are written
                    <select className={SELECT} value={mapping.dateOrder} onChange={(e) => setMapping({ ...mapping, dateOrder: e.target.value as OtMapping["dateOrder"] })} data-testid="ot-import-date-order">
                      <option value="mdy">Month, day, year (3/14/2026)</option>
                      <option value="dmy">Day, month, year (14/3/2026)</option>
                      <option value="ymd">Year, month, day (2026-03-14)</option>
                    </select>
                  </label>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {OT_FIELDS.map((f) => (
                    <label key={f.key} className="text-xs font-medium">{f.label}{f.required ? " *" : ""}
                      <select className={SELECT} value={mapping.columns[f.key] ?? ""} onChange={(e) => setMapping({ ...mapping, columns: { ...mapping.columns, [f.key]: e.target.value || undefined } })} data-testid={`ot-import-col-${f.key}`}>
                        <option value="">Not in this file</option>
                        {info.headers.map((h) => <option key={h} value={h}>{h}</option>)}
                      </select>
                    </label>
                  ))}
                </div>
                <p className="text-[11px] text-muted-foreground">Each person needs an email or a name (a full name, or a first and a last name). Course and date completed are required.</p>
                {info.sample.length > 0 && (
                  <div className="overflow-x-auto rounded-md border">
                    <table className="w-full text-xs" data-testid="ot-import-sample">
                      <thead className="bg-muted text-left text-muted-foreground"><tr><th className="p-1.5">Row</th>{info.headers.map((h) => <th key={h} className="p-1.5 whitespace-nowrap">{h}</th>)}</tr></thead>
                      <tbody>{info.sample.map((s) => <tr key={s.row} className="border-t"><td className="p-1.5 tabular-nums">{s.row}</td>{s.cells.map((c, i) => <td key={i} className="p-1.5 whitespace-nowrap">{c}</td>)}</tr>)}</tbody>
                    </table>
                  </div>
                )}
                <Button onClick={runPreview} disabled={!!busy} data-testid="ot-import-preview" data-fn="import">{busy === "preview" ? "Reading..." : preview ? "Preview again" : "Preview"}</Button>
              </div>
            )}

            {preview && (
              <div className="space-y-3" data-testid="ot-import-result">
                <div className="grid grid-cols-3 gap-2" role="tablist" aria-label="Rows by outcome">
                  {(["ready", "duplicate", "unplaced"] as const).map((o) => (
                    <button key={o} type="button" role="tab" aria-selected={tab === o} onClick={() => setTab(o)} className={`rounded-md border p-3 text-left ${tab === o ? "border-primary ring-1 ring-primary" : ""}`} data-testid={`ot-import-count-${o}`}>
                      <div className="text-xl font-bold tabular-nums">{num(preview.counts[o])}</div>
                      <div className="text-xs text-muted-foreground">{OT_OUTCOME_LABEL[o]}</div>
                    </button>
                  ))}
                </div>
                {preview.people.length > 0 && (
                  <div className="space-y-2 rounded-md border border-amber-600/30 bg-amber-500/5 p-3" data-testid="ot-import-people">
                    <div className="text-sm font-semibold">People to choose ({num(preview.people.length)})</div>
                    <p className="text-xs text-muted-foreground">These people in the file aren't matched to one person on your active roster. Choose who each is, or leave them out. Nobody is matched for you.</p>
                    <ul className="space-y-2">
                      {preview.people.map((p) => (
                        <li key={p.key} className="grid items-center gap-2 rounded-md border bg-background p-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" data-testid={`ot-import-person-${p.key}`}>
                          <div className="min-w-0 text-sm">
                            <span className="font-medium break-words">{p.name || p.email}</span>{p.name && p.email ? <span className="text-xs text-muted-foreground"> {p.email}</span> : null}
                            <div className="text-xs text-muted-foreground">{plural(p.rows, "row")}{p.why === "several" ? `, matches ${num(p.candidates.length)} people on the roster` : ", not on the roster"}</div>
                          </div>
                          <select className={SELECT} value={choices[p.key] ?? (p.chosen === null ? "" : String(p.chosen))} onChange={(e) => setChoices((c) => ({ ...c, [p.key]: e.target.value }))} aria-label={`Who ${p.name || p.email} is`} data-testid={`ot-import-choose-${p.key}`}>
                            <option value="">Choose...</option>
                            {roster.filter((r) => p.candidates.includes(r.id)).map((r) => <option key={`c${r.id}`} value={r.id}>{r.name} (matches)</option>)}
                            {roster.filter((r) => !p.candidates.includes(r.id)).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                            <option value={LEAVE_OUT}>Leave this person out</option>
                          </select>
                        </li>
                      ))}
                    </ul>
                    <Button size="sm" variant="outline" onClick={runPreview} disabled={!!busy} data-testid="ot-import-people-apply">Preview again with these choices</Button>
                  </div>
                )}
                {shownRows.length === 0 ? <p className="py-3 text-center text-sm text-muted-foreground">No rows here.</p> : (
                  <div className="overflow-x-auto rounded-md border">
                    <table className="w-full min-w-[640px] text-sm" data-testid="ot-import-rows">
                      <thead className="border-b bg-muted text-left text-xs text-muted-foreground">
                        <tr><th className="p-2">Row</th><th className="p-2">Outcome</th><th className="p-2">Person</th><th className="p-2">Course</th><th className="p-2">Completed</th><th className="p-2">Credits</th></tr>
                      </thead>
                      <tbody>
                        {shownRows.slice(0, 300).map((r) => (
                          <tr key={r.row} className="border-b align-top last:border-b-0" data-testid={`ot-import-row-${r.row}`}>
                            <td className="p-2 tabular-nums">{r.row}</td>
                            <td className="p-2"><Badge variant="outline" className={outcomeClass[r.outcome]}>{OT_OUTCOME_LABEL[r.outcome]}</Badge>{r.reason && <div className="mt-1 max-w-sm text-xs">{r.reason}</div>}</td>
                            <td className="p-2">{r.employee_name ?? <span className="text-muted-foreground">{r.person_text}</span>}{r.employee_name && r.matched_by && <div className="text-[11px] text-muted-foreground">by {r.matched_by === "chosen" ? "your choice" : r.matched_by}</div>}</td>
                            <td className="p-2">{r.course}{r.provider && <div className="text-[11px] text-muted-foreground">{r.provider}</div>}</td>
                            <td className="whitespace-nowrap p-2">{r.completed ?? ""}{r.expiration && <div className="text-[11px] text-muted-foreground">expires {r.expiration}</div>}</td>
                            <td className="p-2 tabular-nums">{r.credits ?? ""}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {shownRows.length > 300 && <p className="text-xs text-muted-foreground">The first 300 of {num(shownRows.length)} are shown.</p>}
                <div className="flex flex-wrap items-center gap-3">
                  {preview.can_import && canImport
                    ? <Button onClick={runImport} disabled={!!busy || !preview.counts.ready} data-testid="ot-import-run" data-fn="import">{busy === "import" ? "Importing..." : `Import ${plural(preview.counts.ready, "record")}`}</Button>
                    : <p className="text-sm text-muted-foreground">Veritas support can look at the preview. Someone in the laboratory imports the records.</p>}
                  {preview.counts.duplicate + preview.counts.unplaced > 0 && <span className="text-xs text-muted-foreground">{num(preview.counts.duplicate)} duplicate and {num(preview.counts.unplaced)} that can't be placed will be left out.</span>}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <div>
        <h2 className="text-sm font-semibold mb-2">Imports on file</h2>
        {loadError && <p className="text-sm text-destructive">Could not load the imports.</p>}
        {!loadError && imports.length === 0 && <p className="text-sm text-muted-foreground" data-testid="ot-imports-empty">No outside training has been imported from a file yet.</p>}
        <div className="space-y-2" data-testid="ot-imports">
          {imports.map((i) => (
            <Card key={i.id} data-testid={`ot-import-${i.id}`}>
              <CardContent className="py-3 flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium break-all">{i.file_name}</div>
                  <div className="text-xs text-muted-foreground">Imported by {i.imported_by_name} on {labStampLabel(i.imported_at)}: {plural(i.record_count, "record")}, {num(i.duplicate_count)} duplicate, {num(i.unplaced_count)} left out.</div>
                  {i.undone_at
                    ? <div className="text-xs text-amber-800 dark:text-amber-300 mt-0.5">Taken back by {i.undone_by_name} on {labStampLabel(i.undone_at)} ({plural(i.undone_count ?? 0, "record")} removed): {i.undo_reason}</div>
                    : <div className="text-xs text-muted-foreground mt-0.5">{plural(i.records_on_file, "record")} on file.</div>}
                </div>
                {canImport && !i.undone_at && i.records_on_file > 0 && (
                  <Button size="sm" variant="outline" onClick={() => startUndo(i)} data-testid={`ot-import-undo-${i.id}`} data-fn="import">Take back</Button>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      </div>

      <ReasonDialog
        open={!!undoing}
        title="Take back this import"
        confirmLabel={undoing ? `Remove ${plural(undoing.willRemove, "record")}` : "Remove"}
        destructive
        description={undoing ? `${plural(undoing.willRemove, "record")} from ${undoing.row.file_name} will be removed from people's records, and their credits stop counting.${undoing.stays.length ? ` ${plural(undoing.stays.length, "record stays", "records stay")}: a certificate file was attached after the import.` : ""}` : ""}
        label="Why is it being taken back"
        testId="ot-import-undo-dialog"
        onClose={() => setUndoing(null)}
        onConfirm={async (reason) => {
          const r = await fetch(`${API_BASE}/api/labs/${labId}/veritaceu/imports/${undoing!.row.id}/undo`, { method: "POST", headers: { "Content-Type": "application/json", ...authHeaders() }, body: JSON.stringify({ reason, expected_remove: undoing!.willRemove }) });
          const data = await r.json().catch(() => ({}));
          if (!r.ok) { toast({ title: data.error || "Could not take the import back", variant: "destructive" }); return false; }
          toast({ title: `${plural(data.removed, "record")} removed` });
          load();
          return true;
        }}
      >
        {undoing && undoing.stays.length > 0 && (
          <ul className="list-disc pl-5 text-xs text-muted-foreground">
            {undoing.stays.map((s) => <li key={s.id}>{s.employee_name}: {s.title}</li>)}
          </ul>
        )}
      </ReasonDialog>
    </div>
  );
}
