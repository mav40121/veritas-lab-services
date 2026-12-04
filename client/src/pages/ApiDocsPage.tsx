// How to use the read-only API (B19, 2026-12-04): each endpoint, its fields and an example request, drawn from the one list the
// server answers by (shared/apiAccess.ts API_ENDPOINTS; tests/integration/readonly-api.test.ts checks every field against a live
// answer). Behind sign-in and for an organization's owners only: the page asks GET /api/api-keys first and shows nothing else
// when that is refused. There is no public OpenAPI file.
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
} from "@shared/apiAccess";

export default function ApiDocsPage() {
  const { isLoggedIn } = useAuth();
  const activeLabId = useActiveLabId();
  const [state, setState] = useState<"loading" | "ready" | "refused" | "error">("loading");
  const [refusal, setRefusal] = useState("");

  useEffect(() => {
    if (!isLoggedIn) return;
    (async () => {
      try {
        const res = await fetch(`${API_BASE}/api/api-keys`, { headers: authHeaders() });
        if (res.status === 403) { setRefusal((await res.json().catch(() => ({})))?.error || ""); setState("refused"); return; }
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
          The VeritaAssure&reg; read-only API gives your organization's own systems the same counts and lists your laboratories' screens
          show. It reads; it never changes a record. It holds no patient information.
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
                <li>Only GET. Anything else answers 405.</li>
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

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">When a request is refused</CardTitle></CardHeader>
            <CardContent className="text-sm">
              <p className="text-muted-foreground mb-2">A refusal answers <code className="font-mono">{"{ \"error\": \"...\", \"code\": \"...\" }"}</code>.</p>
              <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs" data-testid="api-docs-errors">
                {API_ERRORS.map((r) => <Fragment key={r.code}><dt className="font-mono">{r.status} {r.code}</dt><dd className="text-muted-foreground">{r.when}</dd></Fragment>)}
              </dl>
            </CardContent>
          </Card>
          <p className="text-xs text-muted-foreground flex items-center gap-1.5"><KeyRound className="h-3.5 w-3.5" />There is no connection to Epic, Data Innovations, an LIS or an instrument. Your systems read from VeritaAssure&reg;; nothing is sent to them.</p>
        </div>
      )}
    </div>
  );
}
