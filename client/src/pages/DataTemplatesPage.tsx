// Data templates (Michael 2026-12-30, option 1): the intake workbooks a laboratory fills in and sends back so Veritas loads
// its data. The list is shared/intakeTemplates.ts, the same definitions the server builds the files from. Signed in with an
// active laboratory, a download comes from /api/labs/:labId/intake-templates/:key and carries that laboratory's own name and
// CLIA; signed out, it is the blank public copy from /api/intake-templates/:key.
import { useState } from "react";
import { Link } from "wouter";
import { useSEO } from "@/hooks/useSEO";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Download, FileSpreadsheet, Mail } from "lucide-react";
import { useAuth } from "@/components/AuthContext";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useMemberships } from "@/hooks/useMemberships";
import { authHeaders } from "@/lib/auth";
import { API_BASE, responseErrorText } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { INTAKE_TEMPLATES, intakeTemplateName, type IntakeTemplate } from "@shared/intakeTemplates";

const TITLE = "Data Templates: Send Us Your Laboratory's Information";

export default function DataTemplatesPage() {
  useSEO({
    title: "Data Templates for VeritaAssure: Staff, Instruments, Test Menu, Equipment and More",
    description:
      "Free Excel templates for sending your laboratory's staff roster, instruments and test menu, equipment and maintenance, QC lots, inventory, documents, quizzes, PT enrollment and quality indicators to Veritas Lab Services to load into VeritaAssure.",
  });
  const { isLoggedIn } = useAuth();
  // This is a public page, so the address bar rarely names a laboratory: the current one is the address bar's, else the one
  // the lab switcher is on (isPrimaryLab follows it), else the person's first.
  const urlLabId = useActiveLabId();
  const { data: memberships } = useMemberships();
  const current = isLoggedIn ? (memberships?.find((m) => m.labId === urlLabId) || memberships?.find((m) => m.isPrimaryLab) || memberships?.[0]) : undefined;
  const activeLabId = current?.labId ?? null;
  const stamped = isLoggedIn && !!activeLabId;
  const { toast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  async function downloadStamped(t: IntakeTemplate) {
    if (!activeLabId) return;
    setBusy(t.key);
    try {
      const res = await fetch(`${API_BASE}/api/labs/${activeLabId}/intake-templates/${t.key}`, { headers: authHeaders() });
      if (!res.ok) throw new Error(await responseErrorText(res));
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = t.file;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err: any) {
      toast({ title: "Could not download the template", description: err.message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="min-h-screen bg-background">
      <section className="border-b border-border bg-gradient-to-br from-primary/5 via-transparent to-transparent">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 py-12 sm:py-16">
          <div className="flex items-center gap-2 text-xs text-muted-foreground mb-4">
            <Link href="/resources" className="hover:text-primary transition-colors">Resources</Link>
            <span>/</span>
            <span>Data Templates</span>
          </div>
          <Badge variant="outline" className="mb-4 text-primary border-primary/30 bg-primary/5">Getting Started</Badge>
          <h1 className="font-serif text-3xl sm:text-4xl font-bold tracking-tight mb-4 leading-tight">{TITLE}</h1>
          <p className="text-base text-muted-foreground leading-relaxed">
            Tell us about your laboratory in a spreadsheet and we load it into your VeritaAssure® account for you. Each
            template covers one area. Fill in the ones you need, in any order, and email them to{" "}
            <a href="mailto:info@veritaslabservices.com" className="text-primary hover:underline">info@veritaslabservices.com</a>{" "}
            or to your VeritaAssure contact. We write back when the data is in.
          </p>
          {stamped ? (
            <p className="mt-4 text-sm text-foreground" data-testid="data-templates-stamped-note">
              You are signed in, so each download carries {current?.labName ? <strong>{current.labName}</strong> : "your laboratory's name"} and
              its CLIA number. To download for another of your laboratories, switch to it first.
            </p>
          ) : (
            <p className="mt-4 text-sm text-muted-foreground" data-testid="data-templates-blank-note">
              Signed-in customers get each template with their laboratory's name and CLIA number already on it. Anyone can
              download the blank copies below and type them in on the Laboratory sheet.
            </p>
          )}
        </div>
      </section>

      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-10">
        <h2 className="font-serif text-2xl font-semibold mb-2">Before you start</h2>
        <ul className="list-disc pl-5 space-y-1.5 text-[15px] leading-relaxed mb-10">
          <li>Every workbook opens on an About sheet that says what it is for and how to fill it in, and ends with a Column Guide that explains each column with an example.</li>
          <li>Pick from the list wherever a cell has one. People, tests, instruments, equipment and quizzes you type once on one sheet become the choices on the others, so nothing is typed twice.</li>
          <li>Columns marked * are needed. Leave anything else blank if you do not have it.</li>
          <li>Instruments and Test Menu is the place to start if you are new: most other areas refer to its instrument and test names.</li>
          <li>Do not put patient information anywhere in a template.</li>
        </ul>

        <h2 className="font-serif text-2xl font-semibold mb-4">The templates</h2>
        <div className="grid gap-4">
          {INTAKE_TEMPLATES.map((t) => (
            <Card key={t.key} data-testid={`template-card-${t.key}`}>
              <CardContent className="p-5">
                <div className="flex flex-col sm:flex-row sm:items-start gap-4">
                  <FileSpreadsheet className="text-primary shrink-0 mt-1" size={22} />
                  <div className="flex-1 min-w-0">
                    <h3 className="font-semibold text-lg leading-snug">{intakeTemplateName(t)}</h3>
                    <p className="text-xs text-muted-foreground mt-0.5">Usually filled in by: {t.who}</p>
                    <p className="text-sm leading-relaxed mt-2">{t.about.intro}</p>
                    <p className="text-xs text-muted-foreground mt-2">
                      Sheets: {t.sheets.map((s) => (s.optional ? `${s.name} (optional)` : s.name)).join(", ")}
                    </p>
                  </div>
                  <div className="shrink-0">
                    {stamped ? (
                      <Button onClick={() => downloadStamped(t)} disabled={busy === t.key} data-testid={`download-${t.key}`}>
                        <Download size={15} className="mr-1.5" />{busy === t.key ? "Preparing..." : "Download"}
                      </Button>
                    ) : (
                      <Button asChild data-testid={`download-${t.key}`}>
                        <a href={`${API_BASE}/api/intake-templates/${t.key}`} download={t.file}>
                          <Download size={15} className="mr-1.5" />Download
                        </a>
                      </Button>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>

        <h2 className="font-serif text-2xl font-semibold mt-12 mb-2">Already in VeritaAssure</h2>
        <p className="text-[15px] leading-relaxed mb-2">If you would rather load some of it yourself, three imports are built into the modules:</p>
        <ul className="list-disc pl-5 space-y-1.5 text-[15px] leading-relaxed">
          <li>VeritaStaff™: Bulk Import on the Staff tab loads a roster from its own template.</li>
          <li>VeritaComp™: Bulk Import loads past competency dates for each person and method, from a template filled in with your roster and instruments.</li>
          <li>VeritaComp™: past program records load from the program template in the same Bulk Import window.</li>
        </ul>

        <div className="mt-12 rounded-lg border border-border bg-primary/5 p-5 flex items-start gap-3">
          <Mail className="text-primary shrink-0 mt-0.5" size={18} />
          <p className="text-sm leading-relaxed">
            Something you want loaded that has no template? Write to{" "}
            <a href="mailto:info@veritaslabservices.com" className="text-primary hover:underline">info@veritaslabservices.com</a>{" "}
            and tell us what you have.
          </p>
        </div>
      </div>
    </div>
  );
}
