// How to use the read-only API (B19, 2026-12-04): each endpoint, its fields and an example request, drawn from the one list the
// server answers by (shared/apiAccess.ts API_ENDPOINTS; tests/integration/readonly-api.test.ts checks every field against a live
// answer). Behind sign-in and for an organization's owners only: the page asks GET /api/api-keys first and shows nothing else
// when that is refused. There is no public OpenAPI file.
//
// B27 (2026-12-04): a section on sending QC results with a QC results key (shared/apiAccess.ts API_QC_ENDPOINTS; the integration test
// tests/integration/qc-results-api.test.ts checks every documented answer field against a live answer), the laboratories' ids it
// sends to, an example request and answer, and what "waiting to be matched" means.
import { Fragment, useEffect, useState } from "react";
import { Link } from "wouter";
import { ArrowLeft, BookOpen, KeyRound, Lock } from "lucide-react";
import { useAuth } from "@/components/AuthContext";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  API_BASE_URL, API_CACHE_SECONDS, API_ENDPOINTS, API_ERRORS, API_KEY_PREFIX, API_ORG_RATE_LIMIT_PER_MINUTE, API_PAGE_SIZE_DEFAULT, API_PAGE_SIZE_MAX, API_RATE_LIMIT_PER_MINUTE,
  API_QC_ANSWER_KEEP_DAYS, API_QC_ENDPOINTS, API_QC_ERRORS, API_QC_MAX_BODY_BYTES, API_QC_MAX_RESULTS, API_QC_ORG_RESULTS_PER_MINUTE, API_QC_RESULT_ANSWER_FIELDS,
  API_QC_RESULTS_PER_MINUTE, API_QC_STATUS_WORDS, API_QC_WAITING_DAYS, API_QC_WAITING_MAX,
} from "@shared/apiAccess";

export default function ApiDocsPage() {
  const { isLoggedIn } = useAuth();
  const activeLabId = useActiveLabId();
  const [state, setState] = useState<"loading" | "ready" | "refused" | "error">("loading");
  const [refusal, setRefusal] = useState("");
  // B27: the organization's laboratories and their ids, for the QC results section.
  const [orgs, setOrgs] = useState<Array<{ id: number; name: string; labs: Array<{ id: number; name: string; clia_number: string | null }> }>>([]);

  useEffect(() => {
    if (!isLoggedIn) return;
    (async () => {
      try {
        const res = await fetch(`${API_BASE}/api/api-keys`, { headers: authHeaders() });
        if (res.status === 403) { setRefusal((await res.json().catch(() => ({})))?.error || ""); setState("refused"); return; }
        if (res.ok) setOrgs(((await res.json().catch(() => ({}))) as any)?.organizations ?? []);
        setState(res.ok ? "ready" : "error");
      } catch {
        setState("error");
      }
    })();
  }, [isLoggedIn]);

  const access = activeLabId ? `/labs/${activeLabId}/readiness/api-access` : "/readiness/api-access";
  if (!isLoggedIn) {
    return <div className="container max-w-2xl mx-auto py-12 px-4"><Card><CardContent className="py-10 text-center"><Lock className="mx-auto h-10 w-10 text-muted-foreground mb-3" /><h2 className="text-lg font-semibold mb-1">Sign in to read the API documentation</h2><Button asChild className="mt-3"><Link href="/login">Sign in</Link></Button></CardContent></Card></div>;
  }

  return (
    <div className="container max-w-4xl mx-auto py-8 px-4">
      <div className="mb-6">
        <Button asChild size="sm" variant="ghost" className="-ml-2 mb-2" data-testid="api-docs-back"><Link href={access}><ArrowLeft className="h-4 w-4 mr-1.5" />API access</Link></Button>
        <div className="flex items-center gap-2">
          <BookOpen className="h-6 w-6 text-primary" />
          <h1 className="text-2xl font-bold">How to use the API</h1>
        </div>
        <p className="text-sm text-muted-foreground mt-1">
          The VeritaAssure&reg; API gives your organization's own systems the same counts and lists your laboratories' screens show, with a
          Read key, which never changes a record. With a QC results key, an analyzer's middleware or your QC program sends control results to
          VeritaQC&trade; (below). It holds no patient information.
        </p>
      </div>

      {state === "loading" ? (
        <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">Loading...</CardContent></Card>
      ) : state === "refused" ? (
        <Card><CardContent className="py-10 text-center" data-testid="api-docs-refused"><Lock className="mx-auto h-10 w-10 text-muted-foreground mb-3" /><p className="text-sm">{refusal || "The API documentation is for an organization's owners."}</p></CardContent></Card>
      ) : state === "error" ? (
        <Card><CardContent className="py-8 text-center"><p className="text-destructive font-medium">Couldn't load this page. Reload to try again.</p></CardContent></Card>
      ) : (
        <div className="space-y-6" data-testid="api-docs">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">Signing in with a key</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm">
              <p>
                Make a key on the <Link href={access} className="underline">API access</Link> page and send it in the Authorization header
                of every request. Keys start with <code className="font-mono">{API_KEY_PREFIX}</code>.
              </p>
              <pre className="rounded-md border bg-muted/40 p-3 text-xs font-mono whitespace-pre-wrap break-all" data-testid="api-docs-auth">{`Authorization: Bearer ${API_KEY_PREFIX}YOUR_KEY`}</pre>
              <ul className="list-disc pl-5 space-y-1 text-muted-foreground">
                <li>Every path starts with <code className="font-mono">{API_BASE_URL}/api/v1/</code> and answers JSON.</li>
                <li>Only GET, except sending QC results with a QC results key (below). Anything else answers 405.</li>
                <li>A key works only here, and a person's sign-in doesn't work here.</li>
                <li>A laboratory the key doesn't reach answers 404, the same as one that doesn't exist.</li>
                <li>{API_RATE_LIMIT_PER_MINUTE} requests a minute per key, and {API_ORG_RATE_LIMIT_PER_MINUTE} a minute across all of your organization's keys. Over that, 429 with Retry-After (seconds to wait).</li>
                <li>Competency and verification coverage are worked out for the whole laboratory and kept for {API_CACHE_SECONDS} seconds, so a change can take that long to show.</li>
                <li>Lists come in pages: <code className="font-mono">page</code> from 1 and <code className="font-mono">per_page</code> up to {API_PAGE_SIZE_MAX} (default {API_PAGE_SIZE_DEFAULT}). Each answer gives <code className="font-mono">total</code> and <code className="font-mono">next_page</code> (null on the last page).</li>
                <li>Dates are the laboratory's own calendar days (YYYY-MM-DD); moments are UTC (ISO 8601).</li>
                <li>Keep keys out of web pages, spreadsheets and email. Revoke a key at once if it may have been seen.</li>
              </ul>
            </CardContent>
          </Card>

          {API_ENDPOINTS.map((e) => (
            <Card key={e.path} data-testid={`api-doc-${e.path.replace(/[^a-z0-9]+/gi, "-")}`}>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">{e.title}</CardTitle>
                <code className="font-mono text-sm [overflow-wrap:anywhere]">GET {e.path}</code>
              </CardHeader>
              <CardContent className="space-y-3 text-sm min-w-0">
                <p className="text-muted-foreground">{e.what}</p>
                {e.params.length > 0 && (
                  <div>
                    <div className="text-xs font-medium mb-1">Parameters</div>
                    <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                      {e.params.map((p) => <Fragment key={p.name}><dt className="font-mono">{p.name}</dt><dd className="text-muted-foreground">{p.what}</dd></Fragment>)}
                    </dl>
                  </div>
                )}
                <div>
                  <div className="text-xs font-medium mb-1">{e.rowsAt === "data" ? "Each row in data" : "The answer"}</div>
                  <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                    {e.fields.map((f) => <Fragment key={f.name}><dt className="font-mono">{f.name}</dt><dd className="text-muted-foreground">{f.what}</dd></Fragment>)}
                  </dl>
                </div>
                <div>
                  <div className="text-xs font-medium mb-1">Example</div>
                  <pre className="rounded-md border bg-muted/40 p-3 text-xs font-mono whitespace-pre-wrap break-all">{e.example}</pre>
                </div>
              </CardContent>
            </Card>
          ))}

          <QcResultsDocs orgs={orgs} />

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">When a request is refused</CardTitle></CardHeader>
            <CardContent className="text-sm">
              <p className="text-muted-foreground mb-2">A refusal answers <code className="font-mono">{"{ \"error\": \"...\", \"code\": \"...\" }"}</code>.</p>
              <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs" data-testid="api-docs-errors">
                {[...API_ERRORS, ...API_QC_ERRORS].map((r) => <Fragment key={`${r.status}-${r.code}`}><dt className="font-mono">{r.status} {r.code}</dt><dd className="text-muted-foreground">{r.when}</dd></Fragment>)}
              </dl>
            </CardContent>
          </Card>
          <p className="text-xs text-muted-foreground flex items-center gap-1.5"><KeyRound className="h-3.5 w-3.5" />VeritaAssure&reg; connects to no Epic, LIS, middleware or instrument by itself. Your systems read from it, or send QC results to it; nothing is sent to them.</p>
        </div>
      )}
    </div>
  );
}

const STATUS_MEANING: Record<keyof typeof API_QC_STATUS_WORDS, string> = {
  stored: "Stored as a VeritaQC™ run (run_id) and judged by the laboratory's own QC rules, the same as a run typed in. A rejection needs its corrective action from a person in VeritaQC™.",
  duplicate: "Not stored again: the result_id was already received from another of your systems, it was twice in the request, or the same run (control lot, day, time and value) is already on file. A result with no analyzer matches that run whatever analyzer it names.",
  waiting: `Held, not lost: its test, level, lot or analyzer isn't one the laboratory has yet. A VeritaQC™ editor matches it on the Waiting to be matched list; it is then stored, and the match is remembered for later results with that name. It waits ${API_QC_WAITING_DAYS} days (waiting_until).`,
  refused: "Not stored, with the reason: a field missing or in the wrong form, a time in the future, a lot retired or on hold before the run, or too many results already waiting. Fix it and send it again with the same result_id.",
  dropped: `It waited ${API_QC_WAITING_DAYS} days without being matched, or the key that sent it was revoked, expired or no longer reaches the laboratory, so it was dropped (the reason says which). Nothing was stored from it.`,
  taken_back: "A person in the laboratory took the submission back: its run was voided (it no longer counts) or its waiting result withdrawn. Sending the same result_id again answers taken_back.",
};

/** Sending QC results with a QC results key (B27): the three endpoints, the laboratories' ids, an example request and answer. */
function QcResultsDocs({ orgs }: { orgs: Array<{ id: number; name: string; labs: Array<{ id: number; name: string; clia_number: string | null }> }> }) {
  const labs = orgs.flatMap((o) => o.labs.map((l) => ({ ...l, org: o.name })));
  return (
    <Card data-testid="api-qc-docs">
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Sending QC results (VeritaQC&trade;)</CardTitle>
        <p className="text-sm text-muted-foreground">
          With a QC results key, an analyzer's middleware or your laboratory's QC program sends control results to VeritaQC&trade; as they are
          run. That key does nothing else: it reads none of the endpoints above, and a Read key can't send. The same limits apply ({API_RATE_LIMIT_PER_MINUTE} requests
          a minute per key), each request carries up to {API_QC_MAX_RESULTS} results and {API_QC_MAX_BODY_BYTES / 1024} KB, and a key sends up to {API_QC_RESULTS_PER_MINUTE.toLocaleString("en-US")} results
          a minute ({API_QC_ORG_RESULTS_PER_MINUTE.toLocaleString("en-US")} across your organization's QC results keys). The answer to a result that stored nothing is kept {API_QC_ANSWER_KEEP_DAYS} days.
        </p>
      </CardHeader>
      <CardContent className="space-y-5 text-sm min-w-0">
        <div>
          <div className="text-xs font-medium mb-1">Your laboratories' ids (the id in the path)</div>
          {labs.length === 0 ? <p className="text-xs text-muted-foreground">None of your organization's laboratories is on a plan that includes the API.</p> : (
            <ul className="text-xs space-y-0.5" data-testid="api-qc-lab-ids">
              {labs.map((l) => <li key={l.id} className="[overflow-wrap:anywhere]"><span className="font-mono">{l.id}</span> {l.name}{l.clia_number ? <span className="text-muted-foreground"> (CLIA {l.clia_number})</span> : null}</li>)}
            </ul>
          )}
        </div>
        {API_QC_ENDPOINTS.map((e) => (
          <div key={e.path} className="space-y-2 border-t pt-4" data-testid={`api-qc-doc-${e.method}-${e.path.replace(/[^a-z0-9]+/gi, "-")}`}>
            <div className="font-medium">{e.title}</div>
            <code className="block font-mono text-sm [overflow-wrap:anywhere]">{e.method} {e.path}</code>
            <p className="text-muted-foreground">{e.what}</p>
            {e.params.length > 0 && (
              <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                {e.params.map((x) => <Fragment key={x.name}><dt className="font-mono">{x.name}</dt><dd className="text-muted-foreground">{x.what}</dd></Fragment>)}
              </dl>
            )}
            {e.body.length > 0 && (
              <div>
                <div className="text-xs font-medium mb-1">The request body (JSON). Any other field refuses the whole request (400 UNKNOWN_FIELD), so nothing else, patient data included, can be sent.</div>
                <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs" data-testid="api-qc-body-fields">
                  {e.body.map((x) => <Fragment key={x.name}><dt className="font-mono">{x.name}{x.required ? "" : " (optional)"}</dt><dd className="text-muted-foreground">{x.what}</dd></Fragment>)}
                </dl>
              </div>
            )}
            <div>
              <div className="text-xs font-medium mb-1">The answer</div>
              <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                {e.answer.map((x) => <Fragment key={x.name}><dt className="font-mono">{x.name}</dt><dd className="text-muted-foreground">{x.what}</dd></Fragment>)}
              </dl>
            </div>
            {e.method === "POST" && (
              <div>
                <div className="text-xs font-medium mb-1">Each result in the answer</div>
                <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs" data-testid="api-qc-result-fields">
                  {API_QC_RESULT_ANSWER_FIELDS.map((x) => <Fragment key={x.name}><dt className="font-mono">{x.name}</dt><dd className="text-muted-foreground">{x.what}</dd></Fragment>)}
                </dl>
              </div>
            )}
            <div>
              <div className="text-xs font-medium mb-1">Example</div>
              <pre className="rounded-md border bg-muted/40 p-3 text-xs font-mono whitespace-pre-wrap break-all">{e.example}</pre>
            </div>
            <div>
              <div className="text-xs font-medium mb-1">Example answer</div>
              <pre className="rounded-md border bg-muted/40 p-3 text-xs font-mono whitespace-pre-wrap break-all" data-testid={e.method === "POST" ? "api-qc-example-answer" : undefined}>{e.exampleAnswer}</pre>
            </div>
          </div>
        ))}
        <div className="space-y-2 border-t pt-4" data-testid="api-qc-statuses">
          <div className="font-medium">What each status means</div>
          <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
            {(Object.keys(API_QC_STATUS_WORDS) as Array<keyof typeof API_QC_STATUS_WORDS>).map((k) => <Fragment key={k}><dt className="font-mono">{k}</dt><dd className="text-muted-foreground">{STATUS_MEANING[k]}</dd></Fragment>)}
          </dl>
          <p className="text-xs text-muted-foreground" data-testid="api-qc-waiting-meaning">
            Waiting to be matched means VeritaQC&trade; has the result but can't tell yet which control lot it belongs to, because a name your system
            sends (the analyzer, test, level or lot) isn't one the laboratory has. Nothing is guessed: a person in the laboratory chooses once what the
            name means, and later results with that name are stored at once. At most {API_QC_WAITING_MAX.toLocaleString("en-US")} results wait in one
            laboratory. Ask for a submission or a result_id to see how it stands now; a retry with the same result_id is always safe.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
