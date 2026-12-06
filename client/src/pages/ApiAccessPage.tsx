// API access (B19, 2026-12-04; server/apiKeys.ts): an organization's owner makes and revokes the keys its own systems (a data
// warehouse, an HR or learning system) use to read its laboratories through the read-only API (server/apiV1.ts). Reached from
// Inspection Readiness. The server refuses everyone but an organization's owner, and asks the owner's name and password again
// (components/SignaturePrompt.tsx) to make or revoke a key. A new key is shown here once, then never again: only its first
// characters are kept for the list.
//
// B27 (2026-12-04): a key is Read (B19's) or QC results (sends control results to VeritaQC through the API and reads what became of
// them; server/apiQcResults.ts). The make dialog asks which; the list shows each key's kind, and a QC results key's laboratories
// with their ids, which the sending system puts in the path.
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { AlertTriangle, ArrowLeft, BookOpen, Check, Copy, KeyRound, Loader2, Lock, Plus } from "lucide-react";
import { useAuth } from "@/components/AuthContext";
import { API_BASE, apiErrorMessage, apiRequest } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { labDayOf, labStampLabel } from "@/lib/labDate";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SignaturePrompt, useSignatureCredential } from "@/components/SignaturePrompt";
import {
  API_KEY_EXPIRY_CHOICES, API_KEY_EXPIRY_DAYS_DEFAULT, API_KEY_KINDS, API_KEY_NAME_MAX, API_KEYS_PER_ORGANIZATION_MAX, API_ORG_RATE_LIMIT_PER_MINUTE, API_RATE_LIMIT_PER_MINUTE,
  apiKeyKindLabel, type ApiKeyKind, type ApiKeyView,
} from "@shared/apiAccess";

interface OrgKeys { id: number; name: string; labs: { id: number; name: string; clia_number: string | null }[]; keys: ApiKeyView[] }

const selectCls = "h-9 w-full rounded-md border border-input bg-background px-2 text-sm";
const STATUS_STYLE: Record<ApiKeyView["status"], string> = {
  active: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20",
  expired: "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20",
  revoked: "bg-muted text-muted-foreground",
};
const STATUS_LABEL: Record<ApiKeyView["status"], string> = { active: "Active", expired: "Expired", revoked: "Revoked" };
const KIND_STYLE: Record<ApiKeyKind, string> = {
  read: "border-border text-muted-foreground",
  qc_results: "bg-sky-500/10 text-sky-800 dark:text-sky-300 border-sky-500/30",
};
/** What a key reaches, in the list: a Read key reads; a QC results key sends to each laboratory by its id. */
function reachText(k: ApiKeyView, org: OrgKeys): string {
  const labs = k.lab_scope === "all" ? org.labs : k.labs;
  if (k.kind === "qc_results") {
    if (!labs.length) return "Sends QC results to no laboratory now (its laboratories left the organization)";
    return `Sends QC results to ${k.lab_scope === "all" ? `every laboratory of ${org.name}: ` : ""}${labs.map((l) => `${l.name} (laboratory id ${l.id})`).join(", ")}`;
  }
  return `Reads ${k.lab_scope === "all" ? `every laboratory of ${org.name} (${org.labs.length})` : k.labs.length ? k.labs.map((l) => l.name).join(", ") : "no laboratory now (its laboratories left the organization)"}`;
}

export default function ApiAccessPage() {
  const { isLoggedIn, user } = useAuth();
  const activeLabId = useActiveLabId();
  const [orgs, setOrgs] = useState<OrgKeys[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "refused" | "error">("loading");
  const [refusal, setRefusal] = useState("");
  const [making, setMaking] = useState<OrgKeys | null>(null);
  const [revoking, setRevoking] = useState<{ org: OrgKeys; key: ApiKeyView } | null>(null);

  async function load() {
    try {
      const res = await fetch(`${API_BASE}/api/api-keys`, { headers: authHeaders() });
      const body = await res.json().catch(() => ({}));
      if (res.status === 403) { setRefusal(body?.error || ""); setState("refused"); return; }
      if (!res.ok) throw new Error(`api-keys ${res.status}`);
      setOrgs(body.organizations || []);
      setState("ready");
    } catch (e) {
      console.error("Failed to load API keys:", e);
      setState("error");
    }
  }
  useEffect(() => {
    if (isLoggedIn) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoggedIn]);

  const back = activeLabId ? `/labs/${activeLabId}/readiness` : "/readiness";
  const docs = activeLabId ? `/labs/${activeLabId}/readiness/api-docs` : "/readiness/api-docs";
  if (!isLoggedIn) {
    return <div className="container max-w-2xl mx-auto py-12 px-4"><Card><CardContent className="py-10 text-center"><Lock className="mx-auto h-10 w-10 text-muted-foreground mb-3" /><h2 className="text-lg font-semibold mb-1">Sign in to manage API access</h2><Button asChild className="mt-3"><Link href="/login">Sign in</Link></Button></CardContent></Card></div>;
  }

  return (
    <div className="container max-w-4xl mx-auto py-8 px-4">
      <div className="mb-6">
        <Button asChild size="sm" variant="ghost" className="-ml-2 mb-2" data-testid="api-access-back"><Link href={back}><ArrowLeft className="h-4 w-4 mr-1.5" />Inspection Readiness</Link></Button>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="h-6 w-6 text-primary" />
            <h1 className="text-2xl font-bold">API access</h1>
          </div>
          <Button asChild size="sm" variant="outline" data-testid="api-docs-link"><Link href={docs}><BookOpen className="h-4 w-4 mr-1.5" />How to use the API</Link></Button>
        </div>
        <p className="text-sm text-muted-foreground mt-1">
          Your organization's own systems, such as a data warehouse or an HR and learning system, can read your laboratories'
          readiness, competency, verification coverage, QC, findings and documents with a Read key. An analyzer's middleware or your
          QC program can send control results to VeritaQC&trade; as they are run with a QC results key, which does nothing else. Give
          each system its own key. A Read key never changes a record. Nothing here connects to Epic, an LIS or an instrument by itself:
          your own system sends or reads.
        </p>
      </div>

      {state === "loading" ? (
        <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">Loading API keys...</CardContent></Card>
      ) : state === "refused" ? (
        <Card><CardContent className="py-10 text-center" data-testid="api-access-refused"><Lock className="mx-auto h-10 w-10 text-muted-foreground mb-3" /><p className="text-sm">{refusal || "API keys are made by an organization's owner."}</p></CardContent></Card>
      ) : state === "error" ? (
        <Card><CardContent className="py-8 text-center"><p className="text-destructive font-medium mb-2">Couldn't load the API keys.</p><Button size="sm" variant="outline" onClick={load}>Retry</Button></CardContent></Card>
      ) : (
        <div className="space-y-6">
          {orgs.map((org) => (
            <Card key={org.id} data-testid={`api-org-${org.id}`}>
              <CardHeader className="pb-2 flex-row flex-wrap items-center justify-between gap-2 space-y-0">
                <CardTitle className="text-base min-w-0 [overflow-wrap:anywhere]">Keys for {org.name}</CardTitle>
                <Button size="sm" onClick={() => setMaking(org)} disabled={!org.labs.length} data-testid="api-key-new"><Plus className="h-4 w-4 mr-1.5" />Make a key</Button>
              </CardHeader>
              <CardContent>
                {!org.labs.length && <p className="text-sm text-muted-foreground mb-3">None of this organization's laboratories is on a plan that includes the API.</p>}
                {org.keys.length === 0 ? (
                  <p className="text-sm text-muted-foreground" data-testid="api-keys-empty">No keys yet. Make one for each system that will read your laboratories.</p>
                ) : (
                  <ul className="divide-y border rounded-md" data-testid="api-key-list">
                    {org.keys.map((k) => (
                      <li key={k.id} className="p-3 flex flex-col sm:flex-row sm:items-start gap-2" data-testid={`api-key-${k.id}`}>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium [overflow-wrap:anywhere]">{k.name}</span>
                            <Badge variant="outline" className={STATUS_STYLE[k.status]} data-testid={`api-key-status-${k.id}`}>{STATUS_LABEL[k.status]}</Badge>
                            <Badge variant="outline" className={KIND_STYLE[k.kind ?? "read"]} data-testid={`api-key-kind-${k.id}`}>{apiKeyKindLabel(k.kind)}</Badge>
                          </div>
                          <div className="font-mono text-xs text-muted-foreground">{k.shown}...</div>
                          <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]" data-testid={`api-key-reach-${k.id}`}>
                            {reachText(k, org)}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            Made by {k.created_by} on {labDayOf(k.created_at)}.{" "}
                            {k.status === "revoked" ? `Revoked${k.revoked_by ? ` by ${k.revoked_by}` : ""} on ${labDayOf(k.revoked_at)}.` : `${k.status === "expired" ? "Expired" : "Expires"} ${labDayOf(k.expires_at)}.`}{" "}
                            {k.last_used_at ? `Last used ${labStampLabel(k.last_used_at)}.` : "Not used yet."}
                          </div>
                        </div>
                        {k.status !== "revoked" && (
                          <Button size="sm" variant="outline" className="shrink-0 self-start text-red-700 dark:text-red-400" onClick={() => setRevoking({ org, key: k })} data-testid={`api-key-revoke-${k.id}`}>Revoke</Button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          ))}
          <p className="text-xs text-muted-foreground">
            A key lasts up to two years and stops at once when revoked. Each key may make {API_RATE_LIMIT_PER_MINUTE} requests a minute, and the organization's keys {API_ORG_RATE_LIMIT_PER_MINUTE} between them.
            Read keys and QC results keys count together toward the organization's {API_KEYS_PER_ORGANIZATION_MAX} active keys.
            Every use is recorded with the key, the endpoint and the time. A key keeps working if the person who made it stops being an
            owner; any owner of the organization can revoke it.
          </p>
        </div>
      )}

      {making && <MakeKeyDialog org={making} signerName={user?.name || ""} onClose={() => setMaking(null)} onMade={load} />}
      {revoking && <RevokeKeyDialog org={revoking.org} apiKey={revoking.key} signerName={user?.name || ""} onClose={() => setRevoking(null)} onRevoked={load} />}
    </div>
  );
}

function MakeKeyDialog({ org, signerName, onClose, onMade }: { org: OrgKeys; signerName: string; onClose: () => void; onMade: () => void }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ApiKeyKind>("read");
  const [scope, setScope] = useState<"all" | "chosen">("all");
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [days, setDays] = useState(API_KEY_EXPIRY_DAYS_DEFAULT);
  const [typedName, setTypedName] = useState(signerName);
  const cred = useSignatureCredential("api_key_create");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [made, setMade] = useState<{ key: string; view: ApiKeyView } | null>(null);
  const [copied, setCopied] = useState(false);
  const ready = name.trim().length > 0 && (scope === "all" || picked.size > 0) && typedName.trim().length >= 2 && cred.ready && !busy;

  async function submit() {
    setBusy(true);
    setProblem(null);
    try {
      const res = await apiRequest("POST", `/api/organizations/${org.id}/api-keys`, {
        name: name.trim(), kind, labScope: scope, labIds: scope === "chosen" ? [...picked] : undefined, expiresInDays: days, typedName: typedName.trim(), ...cred.body(),
      });
      const body = await res.json();
      cred.reset();
      setMade({ key: body.key, view: body.api_key });
      onMade();
    } catch (e) {
      setProblem(`No key was made. ${apiErrorMessage(e, "Try again.")}`);
    } finally {
      setBusy(false);
    }
  }
  async function copy() {
    if (!made) return;
    try { await navigator.clipboard.writeText(made.key); setCopied(true); } catch { setCopied(false); }
  }
  const close = () => { if (!busy) { setMade(null); onClose(); } };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto" data-testid="api-key-dialog">
        <DialogHeader><DialogTitle>{made ? "Copy your new key now" : `Make a key for ${org.name}`}</DialogTitle></DialogHeader>
        {made ? (
          <div className="space-y-3 min-w-0">
            <p className="flex items-start gap-2 text-sm text-amber-800 dark:text-amber-300" role="status">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>This is the only time the key is shown. VeritaAssure&reg; keeps only a fingerprint of it, so it can't be shown again. Store it in the system that will use it.</span>
            </p>
            <div className="rounded-md border bg-muted/40 p-3 font-mono text-sm break-all select-all" data-testid="api-key-once">{made.key}</div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" onClick={copy} data-testid="api-key-copy">{copied ? <Check className="h-4 w-4 mr-1.5" /> : <Copy className="h-4 w-4 mr-1.5" />}{copied ? "Copied" : "Copy key"}</Button>
              <span className="text-xs text-muted-foreground">{made.view.name}, {apiKeyKindLabel(made.view.kind)}, expires {labDayOf(made.view.expires_at)}</span>
            </div>
            {made.view.kind === "qc_results" && (
              <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]" data-testid="api-key-once-labs">
                It sends to {(made.view.lab_scope === "all" ? org.labs : made.view.labs).map((l) => `${l.name} (laboratory id ${l.id})`).join(", ")}:
                POST /api/v1/labs/&#123;laboratory id&#125;/qc-results. How to use the API has the fields and an example.
              </p>
            )}
            <DialogFooter><Button onClick={close} data-testid="api-key-done">I've stored it</Button></DialogFooter>
          </div>
        ) : (
          <div className="space-y-4 min-w-0">
            <div>
              <Label htmlFor="api-key-name" className="text-xs">Name (the system that will use it)</Label>
              <Input id="api-key-name" value={name} maxLength={API_KEY_NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder="Data warehouse" data-testid="api-key-name" />
            </div>
            <fieldset className="space-y-2" data-testid="api-key-kind">
              <legend className="text-xs font-medium mb-1">What the key does</legend>
              {API_KEY_KINDS.map((k) => (
                <label key={k.kind} className="flex items-start gap-2 text-sm">
                  <input type="radio" name="api-kind" className="mt-1" checked={kind === k.kind} onChange={() => setKind(k.kind)} data-testid={`api-key-kind-${k.kind}`} />
                  <span className="min-w-0"><span className="font-medium">{k.label}.</span> <span className="text-muted-foreground">{k.what}</span></span>
                </label>
              ))}
            </fieldset>
            <fieldset className="space-y-2">
              <legend className="text-xs font-medium mb-1">{kind === "qc_results" ? "Laboratories it sends results to" : "Laboratories it reads"}</legend>
              <label className="flex items-center gap-2 text-sm"><input type="radio" name="api-scope" checked={scope === "all"} onChange={() => setScope("all")} data-testid="api-key-scope-all" />Every laboratory of {org.name} ({org.labs.length}), including ones added later</label>
              <label className="flex items-center gap-2 text-sm"><input type="radio" name="api-scope" checked={scope === "chosen"} onChange={() => setScope("chosen")} data-testid="api-key-scope-chosen" />Only the laboratories I choose</label>
              {scope === "chosen" && (
                <ul className="border rounded-md divide-y max-h-48 overflow-y-auto ml-5" data-testid="api-key-labs">
                  {org.labs.map((l) => (
                    <li key={l.id} className="p-2">
                      <label className="flex items-center gap-2 text-sm min-w-0">
                        <Checkbox checked={picked.has(l.id)} onCheckedChange={() => setPicked((p) => { const n = new Set(p); if (n.has(l.id)) n.delete(l.id); else n.add(l.id); return n; })} data-testid={`api-key-lab-${l.id}`} />
                        <span className="min-w-0 [overflow-wrap:anywhere]">{l.name}{l.clia_number ? <span className="text-xs text-muted-foreground"> CLIA {l.clia_number}</span> : null}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </fieldset>
            <div>
              <Label htmlFor="api-key-expiry" className="text-xs">Expires after</Label>
              <select id="api-key-expiry" className={selectCls} value={days} onChange={(e) => setDays(Number(e.target.value))} data-testid="api-key-expiry">
                {API_KEY_EXPIRY_CHOICES.map((c) => <option key={c.days} value={c.days}>{c.label}{c.days === API_KEY_EXPIRY_DAYS_DEFAULT ? " (standard)" : ""}</option>)}
              </select>
            </div>
            <SignaturePrompt cred={cred} typedName={typedName} onTypedName={setTypedName} layout="grid"
              reason="Confirm it is you: type your full name and enter your password." labels={{ name: "Type your full name", password: "Your password" }}
              testIds={{ name: "api-key-signer", password: "api-key-password" }} />
            {problem && <p role="alert" className="text-sm text-red-700 dark:text-red-400" data-testid="api-key-problem">{problem}</p>}
            <DialogFooter>
              <Button variant="outline" onClick={close} disabled={busy}>Cancel</Button>
              <Button onClick={submit} disabled={!ready} data-testid="api-key-make">{busy && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}Make key</Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RevokeKeyDialog({ org, apiKey, signerName, onClose, onRevoked }: { org: OrgKeys; apiKey: ApiKeyView; signerName: string; onClose: () => void; onRevoked: () => void }) {
  const [typedName, setTypedName] = useState(signerName);
  const cred = useSignatureCredential("api_key_revoke");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function submit() {
    setBusy(true);
    setProblem(null);
    try {
      await apiRequest("POST", `/api/organizations/${org.id}/api-keys/${apiKey.id}/revoke`, { typedName: typedName.trim(), ...cred.body() });
      cred.reset();
      onRevoked();
      onClose();
    } catch (e) {
      setProblem(`The key was not revoked. ${apiErrorMessage(e, "Try again.")}`);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto" data-testid="api-revoke-dialog">
        <DialogHeader><DialogTitle className="[overflow-wrap:anywhere]">Revoke {apiKey.name}?</DialogTitle></DialogHeader>
        <div className="space-y-4 min-w-0">
          <p className="text-sm text-muted-foreground">The system using this key stops reading at once. This can't be undone; make a new key if it needs access again.</p>
          <SignaturePrompt cred={cred} typedName={typedName} onTypedName={setTypedName} layout="grid"
            labels={{ name: "Type your full name", password: "Your password" }} testIds={{ name: "api-revoke-signer", password: "api-revoke-password" }} />
          {problem && <p role="alert" className="text-sm text-red-700 dark:text-red-400" data-testid="api-revoke-problem">{problem}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button variant="destructive" onClick={submit} disabled={busy || typedName.trim().length < 2 || !cred.ready} data-testid="api-revoke-confirm">{busy && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}Revoke key</Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
