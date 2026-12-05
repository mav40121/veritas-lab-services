// VeritaQC: control results received through the API (B27, 2026-12-04; server/apiQcResults.ts). An analyzer's middleware or the
// laboratory's QC program sends them with the organization's QC results key; each is stored as a run and judged by the lab's own
// rules, or waits here until a person matches its names. Two parts:
//   - Waiting to be matched: for the lab's VeritaQC editors. The names to choose are the file import's chooser (the choice is remembered
//     for every later send); "Check again" stores what matches now (after a lot was added, say). A result waits 30 days, then is dropped.
//   - Submissions: every request, what it was answered and how it stands now; an editor can take one back (its runs with no corrective
//     action and no signed review, and its results still waiting), as an import's undo.
// A view-only seat reads the submissions; a Staff login gets a note. Matching and taking back are the import function (B24), so a seat
// with import off doesn't see those buttons (data-fn="import").
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Inbox, Lock } from "lucide-react";
import { useAuth } from "@/components/AuthContext";
import { useIsReadOnly } from "@/components/SubscriptionBanner";
import { useStaffOwnScope } from "@/hooks/useStaffLogin";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { labDayOf, labStampLabel } from "@/lib/labDate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { NameChooser, type ChosenName } from "@/components/qcimport/PreviewPanel";
import { num, plural, sendJson, type UnplacedName } from "@/components/qcimport/importShared";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { API_QC_STATUS_WORDS, type ApiQcStatus } from "@shared/apiAccess";

interface WaitingRow {
  id: number; result_id: string | null; key_name: string; submission_id: number; received_at: string; waiting_until: string;
  test: string | null; level: string | null; lot: string | null; instrument: string | null; unit: string | null; value: number | null;
  run_date: string | null; run_time: string | null; now: "matches" | "duplicate" | "waiting" | "refused"; reason: string | null;
}
interface DroppedRow { id: number; result_id: string | null; key_name: string; test: string | null; level: string | null; lot: string | null; instrument: string | null; value: number | null; unit: string | null; run_date: string | null; run_time: string | null; received_at: string; dropped_at: string; reason: string | null }
interface Waiting { waiting_days: number; waiting_max: number; time_zone: string; rows: WaitingRow[]; names: UnplacedName[]; dropped: DroppedRow[]; can_match: boolean }
type Counts = Record<ApiQcStatus, number>;
interface Submission {
  id: number; key_name: string; received_at: string; results: number; answered: Pick<Counts, "stored" | "duplicate" | "waiting" | "refused">; now: Counts;
  missing_corrective_action: number; taken_back_at: string | null; taken_back_by_name: string | null; take_back_reason: string | null; taken_back_count: number | null;
}
interface DetailResult {
  index: number; result_id: string | null; status: ApiQcStatus; reason: string | null; run_id: number | null; verdict: "accepted" | "rejected" | null;
  rules: Array<{ rule: string; severity: string }>; needs_corrective_action: boolean; added_after_review: boolean; notes: string[]; waiting_until: string | null;
  test: string | null; level: string | null; lot: string | null; instrument: string | null; unit: string | null; value: number | null; run_date: string | null; run_time: string | null;
  matched_by: string | null; stored_as: { analyte: string; level: string; lot: string; instrument: string | null; voided: boolean } | null;
}
interface Detail { submission: Submission & { results: number }; results: DetailResult[]; take_back: { will_void: number; waiting: number; stays: Array<{ id: number; analyte: string; level: string; lot_number: string; result_date: string; why: string }> } }

const STATUS_CLASS: Record<ApiQcStatus, string> = {
  stored: "border-emerald-600/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300",
  duplicate: "border-border bg-muted text-foreground",
  waiting: "border-amber-600/30 bg-amber-500/10 text-amber-900 dark:text-amber-300",
  refused: "border-red-600/30 bg-red-500/10 text-red-800 dark:text-red-300",
  dropped: "border-border bg-muted text-muted-foreground",
  taken_back: "border-border bg-muted text-muted-foreground",
};
const api = (labId: number) => `${API_BASE}/api/labs/${labId}/qc`;
const what = (r: { test: string | null; level: string | null; lot: string | null }) => [r.test, r.level, r.lot && `lot ${r.lot}`].filter(Boolean).join(", ");
const when = (r: { run_date: string | null; run_time: string | null }) => `${r.run_date ?? ""}${r.run_time ? ` ${r.run_time}` : ""}`;
const valueOf = (r: { value: number | null; unit: string | null }) => (r.value == null ? "" : `${r.value}${r.unit ? ` ${r.unit}` : ""}`);

export default function VeritaQCApiPage() {
  const { user, isLoggedIn } = useAuth();
  const isReadOnly = useIsReadOnly("veritaqc");
  const { ownOnly: staffLogin, ready } = useStaffOwnScope();
  const labId = useActiveLabId();
  const { toast } = useToast();
  const hasPlanAccess = !!user && [
    "annual", "professional", "lab", "complete", "veritamap", "veritascan", "veritacomp", "clinic", "waived", "community", "hospital", "large_hospital", "enterprise",
  ].includes(user.plan);
  const allowed = isLoggedIn && hasPlanAccess && !!labId && ready && !staffLogin;
  const isEditor = allowed && !isReadOnly;

  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [subs, setSubs] = useState<Submission[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [taking, setTaking] = useState<Detail | null>(null);

  async function load() {
    if (!labId) return;
    try {
      const [w, s] = await Promise.all([isEditor ? fetch(`${api(labId)}/api-results/waiting`, { headers: authHeaders() }) : null, fetch(`${api(labId)}/api-submissions`, { headers: authHeaders() })]);
      if ((w && !w.ok) || !s.ok) throw new Error();
      setWaiting(w ? await w.json() : null);
      setSubs((await s.json()).submissions);
      setLoadError(false);
    } catch { setLoadError(true); }
  }
  async function open(id: number | null) {
    setOpenId(id); setDetail(null);
    if (!labId || id == null) return;
    const r = await fetch(`${api(labId)}/api-submissions/${id}`, { headers: authHeaders() });
    if (r.ok) setDetail(await r.json());
  }
  useEffect(() => {
    setWaiting(null); setSubs([]); setOpenId(null); setDetail(null);
    if (allowed) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [labId, allowed, isEditor]);

  async function match(choices: ChosenName[]) {
    if (!labId) return;
    setBusy("match"); setProblem(null);
    try {
      const r = await sendJson(`${api(labId)}/api-results/match`, "POST", { choices });
      if (!r.ok) { setProblem(r.data.error || "That didn't work. Nothing was stored."); return; }
      const d = r.data;
      setWaiting({ waiting_days: d.waiting_days, waiting_max: d.waiting_max, time_zone: d.time_zone, rows: d.rows, names: d.names, dropped: d.dropped, can_match: waiting?.can_match ?? true });
      toast({
        title: d.stored ? `${plural(d.stored, "result")} stored` : "Nothing new matched",
        description: [d.stored && d.rejected ? `${plural(d.rejected, "run needs", "runs need")} a corrective action on VeritaQC™.` : "", d.still_waiting ? `${plural(d.still_waiting, "result")} still waiting.` : "", d.refused ? `${plural(d.refused, "result")} couldn't be stored; see Submissions.` : ""].filter(Boolean).join(" ") || undefined,
      });
      const s = await fetch(`${api(labId)}/api-submissions`, { headers: authHeaders() });
      if (s.ok) setSubs((await s.json()).submissions);
      if (openId != null) await open(openId);
    } finally { setBusy(null); }
  }

  if (isLoggedIn && !ready) return <div className="container mx-auto max-w-5xl px-4 py-8 text-sm text-muted-foreground">Loading...</div>;
  if (!allowed) {
    return (
      <div className="container mx-auto max-w-2xl px-4 py-12">
        <Card><CardContent className="py-10 text-center">
          <Lock className="mx-auto mb-3 h-10 w-10 text-muted-foreground" />
          <h2 className="mb-1 text-lg font-semibold" data-testid="qcapi-refused">{!isLoggedIn ? "Sign in to use VeritaQC™" : !hasPlanAccess ? "VeritaQC™ requires a subscription" : !labId ? "Select a lab first" : "Results received through the API aren't part of a staff login"}</h2>
          {labId && <Button asChild variant="outline" size="sm" className="mt-4"><Link href={`/labs/${labId}/veritaqc-app`}>Back to VeritaQC™</Link></Button>}
        </CardContent></Card>
      </div>
    );
  }

  const ready_ = (waiting?.rows ?? []).filter((r) => r.now === "matches").length;
  return (
    <div className="container mx-auto max-w-5xl px-4 py-8">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Inbox className="h-6 w-6 text-primary" />
        <h1 className="text-2xl font-bold min-w-0">QC results received through the API</h1>
        <Button asChild variant="outline" size="sm" className="ml-auto"><Link href={`/labs/${labId}/veritaqc-app`}>Back to VeritaQC™</Link></Button>
      </div>
      <p className="mb-6 text-sm text-muted-foreground">
        An analyzer's middleware or your QC program can send control results here as they are run, with your organization's QC results key
        (made by an organization owner on API access). Each result is stored as a run and judged by this laboratory's QC rules, the same as a run
        typed in or imported from a file, and a rejection needs its corrective action from a person here. A run that came this way says
        "Received through the API" and the key's name. No email is sent to anyone.
      </p>
      {loadError && <Card className="mb-4"><CardContent className="py-4 text-sm">This page couldn't load. <Button size="sm" variant="outline" onClick={load}>Retry</Button></CardContent></Card>}

      <Card className="mb-4" data-testid="qcapi-waiting">
        <CardHeader className="pb-2"><CardTitle className="text-base">Waiting to be matched{waiting ? ` (${num(waiting.rows.length)})` : ""}</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {!isEditor ? (
            <p className="text-sm text-muted-foreground" data-testid="qcapi-waiting-editors">Matching results is for this laboratory's VeritaQC™ editors.</p>
          ) : !waiting ? <p className="text-sm text-muted-foreground">Loading...</p> : (
            <>
              <p className="text-sm text-muted-foreground" data-testid="qcapi-waiting-rule">
                A result waits here when its test, level, lot or analyzer isn't one this laboratory has yet. Nothing is matched for you: choose what each
                name means and it is remembered, so later results with that name are stored at once. A result not matched within {waiting.waiting_days} days
                is dropped (nothing is stored from it), and so is one whose key is revoked, expires or no longer reaches this laboratory; the system
                that sent it is told why when it asks.
              </p>
              {problem && <p className="rounded-md border border-red-500/30 bg-red-500/5 p-2 text-sm text-red-800 dark:text-red-300" role="alert" data-testid="qcapi-problem">{problem}</p>}
              {waiting.rows.length === 0 ? <p className="py-2 text-sm text-muted-foreground" data-testid="qcapi-waiting-empty">Nothing is waiting.</p> : (
                <>
                  {waiting.can_match
                    ? <NameChooser names={waiting.names} saving={busy === "match"} onSave={match} words={{
                        intro: "These names in the results aren't ones this lab has. Choose what each means; the choice is remembered for this lab.",
                        where: "sent",
                        rows: (n) => plural(n, "result"),
                        save: (n) => `Remember ${n ? plural(n, "choice") : "choices"} and store what matches`,
                      }} />
                    : <p className="text-sm text-muted-foreground" data-testid="qcapi-support-note">Veritas support reads this list. Someone in the laboratory matches the results.</p>}
                  <div className="overflow-x-auto rounded-md border">
                    <table className="w-full min-w-[720px] text-sm" data-testid="qcapi-waiting-rows">
                      <thead className="border-b bg-muted text-left text-xs text-muted-foreground">
                        <tr><th className="p-2">Received</th><th className="p-2">Result id, key</th><th className="p-2">Analyzer</th><th className="p-2">Test, level, lot</th><th className="p-2">Value</th><th className="p-2">Run</th><th className="p-2">Why it waits</th></tr>
                      </thead>
                      <tbody>
                        {waiting.rows.map((r) => (
                          <tr key={r.id} className="border-b align-top last:border-b-0" data-testid={`qcapi-waiting-${r.result_id}`}>
                            <td className="whitespace-nowrap p-2 text-xs">{labStampLabel(r.received_at)}<div className="text-muted-foreground">until {r.waiting_until}</div></td>
                            <td className="p-2 text-xs"><span className="font-mono break-all">{r.result_id}</span><div className="text-muted-foreground">{r.key_name}</div></td>
                            <td className="p-2 text-xs">{r.instrument || <span className="text-muted-foreground">none named</span>}</td>
                            <td className="p-2 text-xs">{what(r)}</td>
                            <td className="whitespace-nowrap p-2 font-mono text-xs">{valueOf(r)}</td>
                            <td className="whitespace-nowrap p-2 text-xs">{when(r)}</td>
                            <td className="max-w-xs p-2 text-xs">{r.now === "matches" ? <span className="font-medium text-emerald-800 dark:text-emerald-300">{r.reason}</span> : r.reason}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
              {waiting.can_match && (
                <div className="flex flex-wrap items-center gap-3">
                  <Button size="sm" variant="outline" onClick={() => match([])} disabled={busy !== null || !waiting.rows.length} data-testid="qcapi-check-again" data-fn="import">
                    {busy === "match" ? "Checking..." : ready_ ? `Store what matches (${num(ready_)})` : "Check again"}
                  </Button>
                  <span className="text-xs text-muted-foreground">After adding a lot on VeritaQC™, check again to store the results that now match.</span>
                </div>
              )}
              {waiting.dropped.length > 0 && (
                <details data-testid="qcapi-dropped">
                  <summary className="cursor-pointer text-sm">Dropped in the last {waiting.waiting_days} days ({num(waiting.dropped.length)}): not matched in time, or the key that sent them can no longer send</summary>
                  <ul className="mt-2 space-y-1 text-xs">
                    {waiting.dropped.map((d) => (
                      <li key={d.id} className="break-words">{labDayOf(d.dropped_at)}: <span className="font-mono">{d.result_id}</span> from {d.key_name}, {what(d)}, {valueOf(d)} run {when(d)}.{d.reason ? <span className="text-muted-foreground"> {d.reason}</span> : null}</li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Card className="mb-4" data-testid="qcapi-submissions">
        <CardHeader className="pb-2"><CardTitle className="text-base">Submissions</CardTitle></CardHeader>
        <CardContent>
          {subs.length === 0 ? <p className="text-sm text-muted-foreground" data-testid="qcapi-submissions-empty">Nothing has been received through the API yet.</p> : (
            <ul className="divide-y rounded-md border" data-testid="qcapi-submission-list">
              {subs.map((s) => (
                <li key={s.id} className="p-3" data-testid={`qcapi-submission-${s.id}`}>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                    <div className="min-w-0 flex-1 space-y-0.5 text-sm">
                      <div className="font-medium [overflow-wrap:anywhere]">#{s.id} from {s.key_name}, {labStampLabel(s.received_at)}</div>
                      <div className="text-xs text-muted-foreground">
                        {plural(s.results, "result")}: {num(s.now.stored)} stored, {num(s.now.waiting)} waiting, {num(s.now.refused)} refused, {num(s.now.duplicate)} duplicate
                        {s.now.dropped ? `, ${num(s.now.dropped)} dropped` : ""}{s.now.taken_back ? `, ${num(s.now.taken_back)} taken back` : ""}.
                        {s.missing_corrective_action ? <span className="ml-1 font-medium text-red-700 dark:text-red-400">{plural(s.missing_corrective_action, "run needs", "runs need")} a corrective action.</span> : null}
                      </div>
                      {s.taken_back_at && <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">Taken back by {s.taken_back_by_name} on {labDayOf(s.taken_back_at)}: {s.take_back_reason}</div>}
                    </div>
                    <Button size="sm" variant="outline" className="shrink-0 self-start" onClick={() => open(openId === s.id ? null : s.id)} data-testid={`qcapi-open-${s.id}`}>{openId === s.id ? "Close" : "Open"}</Button>
                  </div>
                  {openId === s.id && (detail ? <SubmissionDetail detail={detail} canTakeBack={isEditor && !!waiting?.can_match} onTakeBack={() => setTaking(detail)} /> : <p className="mt-2 text-xs text-muted-foreground">Loading...</p>)}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {taking && labId && (
        <TakeBackDialog labId={labId} detail={taking} onClose={() => setTaking(null)} onDone={async (msg) => { setTaking(null); toast({ title: "Taken back", description: msg }); await load(); await open(taking.submission.id); }} />
      )}
    </div>
  );
}

function SubmissionDetail({ detail, canTakeBack, onTakeBack }: { detail: Detail; canTakeBack: boolean; onTakeBack: () => void }) {
  const { take_back: tb } = detail;
  return (
    <div className="mt-3 space-y-2" data-testid={`qcapi-detail-${detail.submission.id}`}>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full min-w-[720px] text-xs">
          <thead className="border-b bg-muted text-left text-muted-foreground">
            <tr><th className="p-2">Result id</th><th className="p-2">Status</th><th className="p-2">Analyzer</th><th className="p-2">Test, level, lot</th><th className="p-2">Value</th><th className="p-2">Run</th><th className="p-2">Rules</th></tr>
          </thead>
          <tbody>
            {detail.results.map((r) => (
              <tr key={r.index} className="border-b align-top last:border-b-0" data-testid={`qcapi-result-${r.result_id}`}>
                <td className="p-2 font-mono break-all">{r.result_id}</td>
                <td className="p-2">
                  <Badge variant="outline" className={STATUS_CLASS[r.status]}>{API_QC_STATUS_WORDS[r.status]}</Badge>
                  {r.run_id && <div className="mt-1 text-muted-foreground">Run #{r.run_id}{r.matched_by ? `, matched by ${r.matched_by}` : ""}</div>}
                  {r.reason && <div className="mt-1 max-w-xs">{r.reason}</div>}
                  {r.added_after_review && <div className="mt-1 font-medium text-amber-800 dark:text-amber-300">Added after the review</div>}
                  {r.notes.filter((n) => !/review is signed/.test(n)).map((n) => <div key={n} className="mt-1 max-w-xs text-muted-foreground">{n}</div>)}
                </td>
                <td className="p-2">{r.stored_as?.instrument || r.instrument || ""}</td>
                <td className="p-2">{r.stored_as ? `${r.stored_as.analyte}, ${r.stored_as.level}, lot ${r.stored_as.lot}` : what(r)}</td>
                <td className="whitespace-nowrap p-2 font-mono">{valueOf(r)}</td>
                <td className="whitespace-nowrap p-2">{when(r)}</td>
                <td className="p-2">
                  {r.verdict && <span className={r.verdict === "rejected" ? "font-medium text-red-700 dark:text-red-400" : ""}>{r.verdict === "rejected" ? "Rejected" : "Accepted"}</span>}
                  {r.rules.length > 0 && <div className="text-muted-foreground">{r.rules.map((x) => `${x.rule} (${x.severity})`).join(", ")}</div>}
                  {r.needs_corrective_action && <div className="font-medium text-red-700 dark:text-red-400">Needs a corrective action</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {canTakeBack && !detail.submission.taken_back_at && (tb.will_void > 0 || tb.waiting > 0) && (
        <Button size="sm" variant="outline" className="text-red-700 dark:text-red-400" onClick={onTakeBack} data-testid={`qcapi-take-back-${detail.submission.id}`} data-fn="import">Take this submission back</Button>
      )}
    </div>
  );
}

function TakeBackDialog({ labId, detail, onClose, onDone }: { labId: number; detail: Detail; onClose: () => void; onDone: (msg: string) => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const tb = detail.take_back;
  async function go() {
    setBusy(true); setProblem(null);
    try {
      const r = await sendJson(`${api(labId)}/api-submissions/${detail.submission.id}/take-back`, "POST", { reason: reason.trim(), expected_void: tb.will_void });
      if (!r.ok) { setProblem(r.data.error || "That didn't work. Nothing was taken back."); return; }
      onDone(`${plural(r.data.voided, "run")} voided, ${plural(r.data.waiting_withdrawn, "waiting result")} withdrawn${r.data.stays.length ? `, ${plural(r.data.stays.length, "run")} stay` : ""}.`);
    } finally { setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto" data-testid="qcapi-take-back-dialog">
        <DialogHeader>
          <DialogTitle>Take back submission #{detail.submission.id}?</DialogTitle>
          <DialogDescription>
            {plural(tb.will_void, "run")} will be voided, as an import's undo voids them, and {plural(tb.waiting, "waiting result")} withdrawn. A voided run stays on file,
            marked, and no longer counts. Nothing is deleted.
          </DialogDescription>
        </DialogHeader>
        {tb.stays.length > 0 && (
          <div className="text-sm">
            <div className="font-medium">These stay:</div>
            <ul className="list-disc pl-5 text-xs text-muted-foreground">{tb.stays.map((s) => <li key={s.id}>{s.analyte} {s.level}, lot {s.lot_number}, {s.result_date}: {s.why}</li>)}</ul>
          </div>
        )}
        <div className="space-y-1">
          <Label htmlFor="qcapi-reason" className="text-xs">Why it is taken back</Label>
          <Textarea id="qcapi-reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder="For example: the middleware sent the wrong control level" data-testid="qcapi-take-back-reason" />
        </div>
        {problem && <p role="alert" className="text-sm text-red-700 dark:text-red-400" data-testid="qcapi-take-back-problem">{problem}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="destructive" onClick={go} disabled={busy || !reason.trim()} data-testid="qcapi-take-back-confirm" data-fn="import">Take back</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
