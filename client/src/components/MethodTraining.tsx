// client/src/components/MethodTraining.tsx
//
// B16a: an item-by-item training checklist for each method, signed by the trainer and the trainee (server/competencyTraining.ts,
// shared/competencyTraining.ts).
//   TrainingChecklistCard  on the method page: the method's checklist as ordered items, and for a VeritaComp editor, Edit (a save
//                          makes a new version; a training already under way keeps the version it started on).
//   MethodTrainingPanel    on a person's record for one method: where the training stands (Not started, In progress n of N,
//                          Waiting for a signature, Complete), each item with its date and who trained, Mark done for an editor, and
//                          the two signatures: the trainer and the trainee each sign as themselves.
//   GET  /api/labs/:labId/competency/methods/:instrumentId/training-checklist
//   PUT  /api/labs/:labId/competency/methods/:instrumentId/training-checklist { items, changeNote }
//   GET  /api/labs/:labId/competency/training-people
//   POST /api/labs/:labId/competency/employee/:employeeId/test-system/:instrumentId/training/items/:itemId { doneOn, trainerStaffEmployeeId }
//   DELETE (same path) clears a mark
//   POST /api/labs/:labId/competency/employee/:employeeId/test-system/:instrumentId/training/sign { role, typedName, password | ssoProof }
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useToast } from "@/hooks/use-toast";
import { useCompetencySigner, refreshCompetencyReads } from "@/hooks/useCompetencySigner";
import { SignaturePrompt, useSignatureCredential } from "@/components/SignaturePrompt";
import { labDay } from "@/components/MethodDocuments";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ArrowDown, ArrowUp, CheckCircle2, GraduationCap, Loader2, Pencil, Plus, X } from "lucide-react";
import { signedWithText } from "@shared/eSignature";
import {
  trainingStateText, trainingSignedText, trainingSignStatement, waitingFor, TRAINING_ITEM_MAX, TRAINING_ITEMS_MAX, TRAINING_NOTE_MAX,
  type MethodTraining, type TrainingSignRole, type TrainingState,
} from "@shared/competencyTraining";

const ROLE_NAME: Record<string, string> = { LD: "Laboratory Director", TC: "Technical Consultant", TS: "Technical Supervisor", GS: "General Supervisor" };
const localToday = () => new Date().toLocaleDateString("en-CA");

export const TRAINING_TONE: Record<TrainingState, string> = {
  no_checklist: "bg-muted text-muted-foreground",
  not_started: "bg-muted text-muted-foreground",
  in_progress: "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300",
  waiting: "bg-teal-100 text-teal-800 dark:bg-teal-900/30 dark:text-teal-300",
  complete: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400",
};

async function send(method: string, url: string, body?: unknown) {
  const r = await fetch(`${API_BASE}${url}`, { method, headers: { "Content-Type": "application/json", ...authHeaders() }, body: body === undefined ? undefined : JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

/** The training state as a badge: "Training: In progress (3 of 8 items)". */
export function TrainingBadge({ training }: { training: MethodTraining | undefined | null }) {
  if (!training || training.state === "no_checklist") return null;
  return (
    <Badge className={`text-[10px] whitespace-normal text-left ${TRAINING_TONE[training.state]}`} data-testid="training-badge">
      Training: {trainingStateText(training)}
    </Badge>
  );
}

interface MethodTs { instrumentId: number; instrumentName: string; training?: MethodTraining }

/** One person's training on one method. */
export function MethodTrainingPanel({ labId, employeeId, employeeName, ts, canMark, ownOnly, manageHref, onChanged }: {
  labId: number | string; employeeId: number; employeeName: string; ts: MethodTs;
  /** a VeritaComp editor: marks items done, changes or clears them until someone signs */
  canMark: boolean;
  ownOnly?: boolean;
  /** where the method's checklist is written (the method page), for an editor */
  manageHref?: string | null;
  onChanged: () => void;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const t = ts.training;
  const firstName = employeeName.split(" ")[0] || employeeName;
  const { data: signerData } = useCompetencySigner(labId);
  const me = signerData?.me ?? null;
  const base = `/api/labs/${labId}/competency/employee/${employeeId}/test-system/${ts.instrumentId}/training`;
  const signed = !!(t?.trainer || t?.trainee);
  const marking = canMark && !signed && !ownOnly;
  const [editing, setEditing] = useState<number | null>(null);
  const [doneOn, setDoneOn] = useState(localToday());
  const [trainerId, setTrainerId] = useState<string>("");
  const peopleUrl = `/api/labs/${labId}/competency/training-people`;
  const { data: people } = useQuery<{ people: Array<{ id: number; name: string; title: string | null }> }>({
    queryKey: [peopleUrl],
    queryFn: async () => {
      const r = await fetch(`${API_BASE}${peopleUrl}`, { headers: authHeaders() });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    },
    enabled: marking && editing != null,
    staleTime: 60_000,
  });
  const choices = (people?.people || []).filter((p) => p.id !== employeeId);
  useEffect(() => { setEditing(null); }, [ts.instrumentId, employeeId]);
  const changed = () => { refreshCompetencyReads(qc); onChanged(); };
  const mark = useMutation({
    mutationFn: (itemId: number) => send("POST", `${base}/items/${itemId}`, { doneOn, trainerStaffEmployeeId: Number(trainerId) }),
    onSuccess: () => { setEditing(null); changed(); },
    onError: (e: any) => toast({ title: "Not saved", description: String(e?.message || e), variant: "destructive" }),
  });
  const clear = useMutation({
    mutationFn: (itemId: number) => send("DELETE", `${base}/items/${itemId}`),
    onSuccess: () => changed(),
    onError: (e: any) => toast({ title: "Not cleared", description: String(e?.message || e), variant: "destructive" }),
  });

  if (!t) return null;
  if (t.state === "no_checklist") {
    return (
      <p className="text-[11px] text-muted-foreground" data-testid="training-none">
        No training checklist for this method.{manageHref ? <> <Link href={manageHref} className="text-primary underline">Write one on the method page</Link>.</> : null}
      </p>
    );
  }
  const openItem = (itemId: number, current?: { doneOn: string | null; trainerStaffEmployeeId: number | null }) => {
    setEditing(itemId);
    setDoneOn(current?.doneOn || localToday());
    const mine = me && me.staffEmployeeId !== employeeId ? String(me.staffEmployeeId) : "";
    setTrainerId(current?.trainerStaffEmployeeId != null ? String(current.trainerStaffEmployeeId) : mine);
  };
  const allDone = t.total > 0 && t.done >= t.total;
  const iAmTrainee = !!me && me.staffEmployeeId === employeeId;
  const iMayTrain = !!me && !iAmTrainee && t.trainerIds.includes(me.staffEmployeeId);
  const waits = waitingFor(t);
  return (
    <div className="rounded-md border p-3 space-y-2" data-testid="method-training">
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div className="min-w-0">
          <div className="text-sm font-semibold flex items-center gap-1.5"><GraduationCap size={15} className="text-primary" /> Training checklist</div>
          <div className="text-[11px] text-muted-foreground mt-0.5" data-testid="training-version">
            {t.trainingId == null
              ? `Checklist version ${t.currentVersionNo}. ${ownOnly ? "Your" : `${firstName}'s`} training starts when the first item is marked done.`
              : t.versionNo !== t.currentVersionNo
                ? `Started on version ${t.versionNo} of the checklist and keeps it; the checklist is now version ${t.currentVersionNo}.`
                : `Checklist version ${t.versionNo}.`}
            {manageHref ? <> <Link href={manageHref} className="text-primary underline" data-testid="training-manage">Change the checklist</Link></> : null}
          </div>
        </div>
        <Badge className={`text-[10px] whitespace-normal text-left ${TRAINING_TONE[t.state]}`} data-testid="training-state">{trainingStateText(t)}</Badge>
      </div>

      <ol className="space-y-1.5">
        {t.items.map((it) => {
          const open = editing === it.itemId;
          return (
            <li key={it.itemId} className="rounded-md border px-2.5 py-2 text-xs space-y-1.5" data-testid="training-item">
              <div className="space-y-1">
                <div className="min-w-0 [overflow-wrap:anywhere]"><span className="text-muted-foreground mr-1">{it.position}.</span>{it.text}</div>
                <div className="flex items-center gap-x-3 gap-y-1 flex-wrap min-w-0">
                  {it.doneOn
                    ? <span className="text-emerald-700 dark:text-emerald-400 inline-flex items-start gap-1 min-w-0 [overflow-wrap:anywhere]" data-testid="training-item-done"><CheckCircle2 size={12} className="mt-0.5 shrink-0" /> Done {labDay(it.doneOn)}{it.trainerName ? `, trained by ${it.trainerName}` : ""}</span>
                    : <span className="text-muted-foreground" data-testid="training-item-open">Not done</span>}
                  {marking && !open && (
                    <button type="button" className="underline text-primary" onClick={() => openItem(it.itemId, it)} data-testid="training-item-mark">{it.doneOn ? "Change" : "Mark done"}</button>
                  )}
                  {marking && !open && it.doneOn && (
                    <button type="button" className="underline text-muted-foreground hover:text-foreground" disabled={clear.isPending} onClick={() => clear.mutate(it.itemId)} data-testid="training-item-clear" data-fn="delete">Clear</button>
                  )}
                </div>
              </div>
              {open && (
                <div className="grid grid-cols-1 sm:grid-cols-[9rem_1fr_auto] gap-2 items-end" data-testid="training-item-form">
                  <div>
                    <label className="text-[10px] text-muted-foreground uppercase tracking-wide" htmlFor={`train-date-${it.itemId}`}>Date done</label>
                    <Input id={`train-date-${it.itemId}`} type="date" className="h-8 text-xs" value={doneOn} max={localToday()} onChange={(e) => setDoneOn(e.target.value)} data-testid="training-item-date" />
                  </div>
                  <div className="min-w-0">
                    <label className="text-[10px] text-muted-foreground uppercase tracking-wide" htmlFor={`train-by-${it.itemId}`}>Trained by</label>
                    <select id={`train-by-${it.itemId}`} className="w-full h-8 text-xs rounded-md border bg-background px-2" value={trainerId} onChange={(e) => setTrainerId(e.target.value)} data-testid="training-item-trainer">
                      <option value="">Choose who trained</option>
                      {choices.map((p) => <option key={p.id} value={String(p.id)}>{p.name}{p.title ? `, ${p.title}` : ""}</option>)}
                    </select>
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" className="h-8" disabled={mark.isPending || !doneOn || !trainerId} onClick={() => mark.mutate(it.itemId)} data-testid="training-item-save">
                      {mark.isPending && <Loader2 className="animate-spin mr-1" size={12} />} Save
                    </Button>
                    <Button size="sm" variant="ghost" className="h-8" onClick={() => setEditing(null)}>Cancel</Button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ol>

      {(allDone || signed) && (
        <div className="space-y-1.5 border-t pt-2" data-testid="training-signatures">
          <SignatureLine label="Trainer" sig={t.trainer} waitingText="Waiting for the trainer's signature" testId="training-trainer-signature" />
          <SignatureLine label="Trainee" sig={t.trainee} waitingText={`Waiting for ${ownOnly ? "your" : `${firstName}'s`} signature`} testId="training-trainee-signature" />
          {t.state === "complete" && (
            <p className="text-xs text-emerald-800 dark:text-emerald-300" data-testid="training-complete">{trainingSignedText(t, labDay)}.</p>
          )}
        </div>
      )}

      {allDone && iAmTrainee && !t.trainee && (
        <TrainingSignForm role="trainee" base={base} statement={trainingSignStatement("trainee", firstName, ts.instrumentName)} onSigned={changed} />
      )}
      {allDone && iMayTrain && !t.trainer && (
        <TrainingSignForm role="trainer" base={base} statement={trainingSignStatement("trainer", firstName, ts.instrumentName)} onSigned={changed} />
      )}
      {allDone && waits.length > 0 && !(iAmTrainee && waits.includes("trainee")) && !(iMayTrain && waits.includes("trainer")) && (
        <p className="text-[11px] text-muted-foreground" data-testid="training-who-signs">
          {waits.includes("trainer") ? "The trainer signs as themselves: a laboratory director, technical consultant, technical supervisor or general supervisor who may evaluate this method's complexity, never the trainee. " : ""}
          {waits.includes("trainee") ? `${ownOnly ? "You sign" : `${firstName} signs`} as the trainee on ${ownOnly ? "your" : "their"} own login, on this page.` : ""}
        </p>
      )}
      {!allDone && t.trainingId != null && (
        <p className="text-[11px] text-muted-foreground">The trainer and the trainee sign once every item is done.</p>
      )}
    </div>
  );
}

function SignatureLine({ label, sig, waitingText, testId }: { label: string; sig: MethodTraining["trainer"]; waitingText: string; testId: string }) {
  return (
    <div className="text-xs flex items-start gap-1.5 [overflow-wrap:anywhere]" data-testid={testId}>
      <span className="font-semibold shrink-0">{label}:</span>
      {sig
        ? <span>{sig.name}{sig.role ? `, ${ROLE_NAME[sig.role] || sig.role}` : ""}, {sig.signedAtText}. <span className="text-muted-foreground">{signedWithText(sig.signedWith, sig.provider)}.</span></span>
        : <span className="text-muted-foreground">{waitingText}</span>}
    </div>
  );
}

function TrainingSignForm({ role, base, statement, onSigned }: { role: TrainingSignRole; base: string; statement: string; onSigned: () => void }) {
  const { toast } = useToast();
  const cred = useSignatureCredential(role === "trainer" ? "competency_training_trainer" : "competency_training_trainee");
  const [typedName, setTypedName] = useState("");
  const sign = useMutation({
    mutationFn: () => send("POST", `${base}/sign`, { role, typedName, ...cred.body() }),
    onSuccess: (d: any) => { setTypedName(""); cred.reset(); toast({ title: "Signed", description: d?.message || "" }); onSigned(); },
    onError: (e: any) => { cred.setPassword(""); toast({ title: "Not signed", description: String(e?.message || e), variant: "destructive" }); },
  });
  return (
    <div className="rounded-lg border-2 border-primary/60 bg-primary/5 p-3 space-y-2" data-testid={`training-sign-${role}`}>
      <div className="text-sm font-semibold text-primary">{role === "trainer" ? "Sign as the trainer" : "Sign as the trainee"}</div>
      <p className="text-xs">{statement}</p>
      <SignaturePrompt cred={cred} typedName={typedName} onTypedName={setTypedName} layout="grid"
        labels={{ name: "Full name", password: "Your password" }} ids={{ name: `training-${role}-name`, password: `training-${role}-password` }}
        testIds={{ name: `training-${role}-name`, password: `training-${role}-password`, hospital: `training-${role}-hospital` }} />
      <Button size="sm" className="whitespace-normal h-auto min-h-8 py-1.5" disabled={sign.isPending || typedName.trim().length < 2 || !cred.ready} onClick={() => sign.mutate()} data-testid={`training-sign-${role}-submit`}>
        {sign.isPending && <Loader2 className="animate-spin mr-1" size={12} />} Sign
      </Button>
      <p className="text-[11px] text-muted-foreground">You sign as yourself, with your own name and password. The date and time are recorded.</p>
    </div>
  );
}

interface ChecklistPayload {
  method: { id: number; name: string; groupMembers: Array<{ id: number; name: string }> | null };
  current: { versionId: number; versionNo: number; changeNote: string | null; createdByName: string | null; createdAt: string; items: Array<{ id: number; position: number; text: string }> } | null;
  versions: Array<{ versionNo: number; createdAt: string; createdByName: string | null; changeNote: string | null; itemCount: number; trainings: number }>;
  trainings: { total: number; complete: number; onOlderVersion: number };
  canEdit: boolean;
}

/** A method's training checklist, on the method page. A VeritaComp editor writes it; each save is a new version. */
export function TrainingChecklistCard({ labId, instrumentId, readOnly }: { labId: number | string; instrumentId: number; readOnly: boolean }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const url = `/api/labs/${labId}/competency/methods/${instrumentId}/training-checklist`;
  const { data, isLoading } = useQuery<ChecklistPayload>({
    queryKey: [url],
    queryFn: async () => {
      const r = await fetch(`${API_BASE}${url}`, { headers: authHeaders() });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    },
  });
  const canEdit = !!data?.canEdit && !readOnly;
  const [editing, setEditing] = useState(false);
  const [items, setItems] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const start = () => { setItems(data?.current?.items.map((i) => i.text) || [""]); setNote(""); setEditing(true); };
  const move = (i: number, d: -1 | 1) => setItems((list) => { const j = i + d; if (j < 0 || j >= list.length) return list; const n = [...list]; [n[i], n[j]] = [n[j], n[i]]; return n; });
  const save = useMutation({
    mutationFn: () => send("PUT", url, { items, changeNote: note }),
    onSuccess: (d: ChecklistPayload) => {
      qc.setQueryData([url], d);
      refreshCompetencyReads(qc);
      setEditing(false);
      toast({ title: "Saved", description: `Training checklist for ${d.method.name} is now version ${d.current?.versionNo}.${d.trainings.total ? " Training already under way keeps the version it started on." : ""}` });
    },
    onError: (e: any) => toast({ title: "Not saved", description: String(e?.message || e), variant: "destructive" }),
  });
  const filled = items.filter((s) => s.trim()).length;
  return (
    <Card data-testid="training-checklist">
      <CardContent className="p-4 space-y-2">
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <div className="min-w-0">
            <div className="font-semibold text-sm flex items-center gap-1.5"><GraduationCap size={15} className="text-primary" /> Training checklist</div>
            <p className="text-xs text-muted-foreground mt-0.5" data-testid="training-checklist-summary">
              {!data ? "" : data.current
                ? `Version ${data.current.versionNo}, saved ${labDay(data.current.createdAt)}${data.current.createdByName ? ` by ${data.current.createdByName}` : ""}. `
                  + `Each person's training is marked item by item, then signed by the trainer and the trainee. `
                  + (data.trainings.total ? `${data.trainings.total} ${data.trainings.total === 1 ? "person has" : "people have"} started (${data.trainings.complete} complete).` : "Nobody has started yet.")
                : "No checklist yet. List what a person is trained on for this method, in order; each person's training is then marked item by item and signed by the trainer and the trainee."}
            </p>
          </div>
          {canEdit && !editing && (
            <Button size="sm" variant="outline" onClick={start} data-testid="training-checklist-edit">
              <Pencil size={13} className="mr-1" /> {data?.current ? "Edit checklist" : "Write checklist"}
            </Button>
          )}
        </div>
        {isLoading && <div className="text-xs text-muted-foreground flex items-center gap-1"><Loader2 className="animate-spin" size={12} /> Loading...</div>}
        {!editing && data?.current && (
          <ol className="list-decimal pl-5 space-y-1 text-sm" data-testid="training-checklist-items">
            {data.current.items.map((it) => <li key={it.id} className="[overflow-wrap:anywhere]" data-testid="training-checklist-item">{it.text}</li>)}
          </ol>
        )}
        {editing && (
          <div className="space-y-2" data-testid="training-checklist-editor">
            {items.map((text, i) => (
              <div key={i} className="flex items-start gap-1.5" data-testid="training-checklist-row">
                <span className="text-xs text-muted-foreground w-5 pt-2 text-right shrink-0">{i + 1}.</span>
                <Input className="h-8 text-xs flex-1 min-w-0" value={text} maxLength={TRAINING_ITEM_MAX} placeholder="For example: Load reagents and check on-board stability"
                  aria-label={`Item ${i + 1}`} onChange={(e) => setItems((list) => list.map((x, j) => (j === i ? e.target.value : x)))} data-testid="training-checklist-input" />
                <div className="flex shrink-0">
                  <Button size="icon" variant="ghost" className="h-8 w-7" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move item ${i + 1} up`}><ArrowUp size={13} /></Button>
                  <Button size="icon" variant="ghost" className="h-8 w-7" disabled={i === items.length - 1} onClick={() => move(i, 1)} aria-label={`Move item ${i + 1} down`}><ArrowDown size={13} /></Button>
                  <Button size="icon" variant="ghost" className="h-8 w-7" onClick={() => setItems((list) => list.filter((_, j) => j !== i))} aria-label={`Remove item ${i + 1}`}><X size={13} /></Button>
                </div>
              </div>
            ))}
            <Button size="sm" variant="outline" disabled={items.length >= TRAINING_ITEMS_MAX} onClick={() => setItems((list) => [...list, ""])} data-testid="training-checklist-add">
              <Plus size={13} className="mr-1" /> Add item
            </Button>
            <div>
              <label className="text-[10px] text-muted-foreground uppercase tracking-wide" htmlFor={`training-note-${instrumentId}`}>What changed (optional)</label>
              <Input id={`training-note-${instrumentId}`} className="h-8 text-xs" maxLength={TRAINING_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: added the new calibration step" data-testid="training-checklist-note" />
            </div>
            <p className="text-[11px] text-muted-foreground">Saving makes a new version. Training already under way keeps the version it started on; new training uses this one.</p>
            <div className="flex gap-2 flex-wrap">
              <Button size="sm" disabled={save.isPending || filled === 0} onClick={() => save.mutate()} data-testid="training-checklist-save">
                {save.isPending && <Loader2 className="animate-spin mr-1" size={12} />} Save {data?.current ? `as version ${data.versions.reduce((m, v) => Math.max(m, v.versionNo), 0) + 1}` : "version 1"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
            </div>
          </div>
        )}
        {!editing && data && data.versions.length > 1 && (
          <p className="text-[11px] text-muted-foreground [overflow-wrap:anywhere]" data-testid="training-checklist-versions">
            Earlier versions: {data.versions.slice(1).map((v) => `version ${v.versionNo}, ${labDay(v.createdAt)}, ${v.itemCount} item${v.itemCount === 1 ? "" : "s"}${v.trainings ? `, ${v.trainings} in use` : ""}`).join("; ")}.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
