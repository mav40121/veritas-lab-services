// VendorPmSignPage.tsx
//
// The page behind a vendor's one-time signing link (/vendor-pm/:token; server/vendorPmSigning.ts, B28). No login: the vendor's
// technician reads the laboratory's record of one maintenance entry (the instrument, the date and type, the checklist the lab
// recorded), types their name, confirms the company, ticks the statement, may attach the service report, and signs. Signing uses
// the link up. A wrong link, and an expired, used or withdrawn one, each get a plain message with nothing of the laboratory in it.
// Rendered alone, without the site's navigation (App.tsx), never indexed, and laid out for a phone first.

import { useState } from "react";
import { useRoute } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { useSEO } from "@/hooks/useSEO";
import { detectPhi } from "@shared/phiPatterns";
import { limitsLabel } from "@shared/equipmentSchedules";
import { STEP_RESULT_WORD, VENDOR_LINK_TEXT, longDate, stepValue, type SignedStep } from "@shared/vendorPmSign";

interface PageData {
  lab_name: string;
  instrument: { name: string; model: string | null; serial_number: string | null };
  entry: { type: string; type_label: string; date: string };
  checklists: { name: string; version: number | null; steps: SignedStep[] }[];
  technician_name: string;
  company: string;
  attestation: string;
  content_hash: string;
  expires_at: string;
  vendor_fills_checklist: boolean;
  report: { accept: string; types: string; max_mb: number };
}
type Answer = { ok: true; data: PageData } | { ok: false; message: string };

function Plain({ message, testId = "vendor-not-active" }: { message: string; testId?: string }) {
  return (
    <Card data-testid={testId}>
      <CardContent className="p-5 flex items-start gap-2">
        <XCircle size={18} className="mt-0.5 shrink-0 text-muted-foreground" />
        <div className="font-medium">{message}</div>
      </CardContent>
    </Card>
  );
}

export default function VendorPmSignPage() {
  const [, params] = useRoute("/vendor-pm/:token");
  const token = params?.token || "";
  const api = `/api/public/vendor-pm/${encodeURIComponent(token)}`;
  useSEO({ title: "Sign a maintenance record | VeritaAssure®", description: "A laboratory's maintenance record to sign.", robots: "noindex, nofollow" });

  const { data, isLoading, refetch } = useQuery<Answer>({
    queryKey: ["public-vendor-pm", token],
    queryFn: async () => {
      const r = await fetch(api, { cache: "no-store" });
      const body = await r.json().catch(() => ({}));
      return r.ok ? { ok: true, data: body as PageData } : { ok: false, message: body?.error || VENDOR_LINK_TEXT.not_active };
    },
    enabled: !!token,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: Infinity,
  });

  const [typed, setTyped] = useState("");
  const [company, setCompany] = useState<string | null>(null);
  const [attest, setAttest] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ at: string; warning: string | null } | null>(null);

  const page = data?.ok ? data.data : null;
  const companyValue = company ?? page?.company ?? "";
  const phi = detectPhi(`${typed}\n${companyValue}`);

  async function sign() {
    if (!page) return;
    setError(null);
    if (typed.trim().length < 2) { setError("Type your full name to sign."); return; }
    if (!companyValue.trim()) { setError("Enter your company."); return; }
    if (!attest) { setError("Tick the statement to sign."); return; }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("typed_name", typed.trim());
      fd.append("company", companyValue.trim());
      fd.append("attest", "true");
      fd.append("content_hash", page.content_hash);
      if (file) fd.append("file", file);
      const r = await fetch(`${api}/sign`, { method: "POST", body: fd, cache: "no-store" });
      const body = await r.json().catch(() => ({}));
      if (r.status === 201) { setDone({ at: body.signed_at, warning: body.phiWarning ?? null }); return; }
      if (body?.code === "CHANGED") { setError(body.error); await refetch(); return; }
      setError(body?.error || "The signature could not be saved. Try again.");
    } catch {
      setError("The signature could not be sent. Check the connection and try again.");
    } finally { setBusy(false); }
  }

  let body: JSX.Element;
  if (!token) body = <Plain message={VENDOR_LINK_TEXT.not_active} />;
  else if (isLoading) body = <div className="p-6 flex items-center gap-2 text-sm text-muted-foreground" role="status"><Loader2 className="animate-spin" size={14} /> Loading...</div>;
  else if (!data || !data.ok) body = <Plain message={data && !data.ok ? data.message : VENDOR_LINK_TEXT.not_active} />;
  else if (done) {
    body = (
      <Card data-testid="vendor-signed">
        <CardContent className="p-5 space-y-2">
          <div className="flex items-start gap-2"><CheckCircle2 size={20} className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" /><div className="font-semibold">Signed. Thank you.</div></div>
          <p className="text-sm text-muted-foreground">{page!.lab_name} has your signature on this record. The link is now used up; you can close this page.</p>
          {done.warning && <p className="text-sm text-amber-800 dark:text-amber-300" data-testid="vendor-phi-warning">{done.warning}</p>}
        </CardContent>
      </Card>
    );
  } else {
    const p = page!;
    body = (
      <div className="space-y-4">
        <header className="space-y-1">
          <div className="text-sm text-muted-foreground" data-testid="vendor-lab">{p.lab_name}</div>
          <h1 className="text-xl sm:text-2xl font-bold leading-tight break-words" data-testid="vendor-title">{p.entry.type_label}: {p.instrument.name}</h1>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm pt-1" data-testid="vendor-facts">
            <dt className="text-muted-foreground">Date</dt><dd className="font-medium" data-testid="vendor-date">{longDate(p.entry.date)}</dd>
            <dt className="text-muted-foreground">Instrument</dt><dd className="font-medium break-words">{p.instrument.name}</dd>
            <dt className="text-muted-foreground">Model</dt><dd className="font-medium break-words">{p.instrument.model || "Not recorded"}</dd>
            <dt className="text-muted-foreground">Serial</dt><dd className="font-medium break-words" data-testid="vendor-serial">{p.instrument.serial_number || "Not recorded"}</dd>
          </dl>
        </header>

        <section className="space-y-2" data-testid="vendor-checklists">
          <h2 className="text-base font-semibold">What the laboratory recorded</h2>
          <p className="text-xs text-muted-foreground">You sign the laboratory's record as it stands; you don't fill it in here. If something is wrong, don't sign: tell the laboratory.</p>
          {p.checklists.length === 0 ? (
            <p className="text-sm text-muted-foreground">No checklist was recorded for this entry.</p>
          ) : p.checklists.map((c, i) => (
            <div key={i} className="rounded-md border p-3">
              <div className="text-sm font-medium mb-1">{c.name}{c.version ? `, version ${c.version}` : ""}</div>
              <ol className="space-y-1 text-sm">
                {c.steps.map((s, j) => (
                  <li key={j} className="break-words">
                    <span className={s.result === "fail" ? "font-medium text-red-700 dark:text-red-400" : s.result === "pass" ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"}>{STEP_RESULT_WORD[s.result || ""] || s.result}</span>
                    {" "}{s.step_text}{stepValue(s) ? `: ${stepValue(s)}` : ""}{limitsLabel(s) ? <span className="text-muted-foreground"> ({limitsLabel(s)})</span> : null}
                    {s.corrective_action ? <div className="pl-4 text-xs text-muted-foreground">Corrective action: {s.corrective_action}</div> : null}
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </section>

        <section className="space-y-3 rounded-md border p-3" data-testid="vendor-sign-form">
          <h2 className="text-base font-semibold">Sign</h2>
          <div>
            <Label htmlFor="vp-name">Your full name</Label>
            <Input id="vp-name" autoComplete="name" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={p.technician_name} data-testid="vendor-typed-name" />
          </div>
          <div>
            <Label htmlFor="vp-company">Your company</Label>
            <Input id="vp-company" autoComplete="organization" value={companyValue} onChange={(e) => setCompany(e.target.value)} data-testid="vendor-company" />
          </div>
          {phi.length > 0 && <p className="text-xs text-amber-800 dark:text-amber-300" data-testid="vendor-phi">This looks like patient information. Only your name and company belong here.</p>}
          <div>
            <Label htmlFor="vp-file">Service report (optional)</Label>
            <Input id="vp-file" type="file" accept={p.report.accept} onChange={(e) => setFile(e.target.files?.[0] ?? null)} data-testid="vendor-file" />
            <p className="text-xs text-muted-foreground mt-1">A {p.report.types}, up to {p.report.max_mb} MB. No patient information.</p>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" checked={attest} onChange={(e) => setAttest(e.target.checked)} data-testid="vendor-attest" />
            <span data-testid="vendor-attestation">{p.attestation}</span>
          </label>
          {error && <p className="text-sm text-red-700 dark:text-red-400" role="alert" data-testid="vendor-error">{error}</p>}
          <Button className="w-full h-11" onClick={sign} disabled={busy} data-testid="vendor-sign">{busy ? "Signing..." : "Sign"}</Button>
          <p className="text-xs text-muted-foreground">Your typed name, company, the time, your network address and browser are recorded with your signature. The link works once.</p>
        </section>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <main className="max-w-xl mx-auto px-4 py-5 space-y-5">
        {body}
        <footer className="border-t pt-3 text-xs text-muted-foreground">Signed through VeritaAssure&reg; / VeritaMaintain&trade;</footer>
      </main>
    </div>
  );
}
