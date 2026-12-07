import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Link } from "wouter";
import { ArrowRight, CheckCircle2, Download, FileText } from "lucide-react";
import { trackEvent } from "@/lib/analytics";
import { NewsletterHoneypot, honeypotValue } from "@/components/NewsletterHoneypot";
import { useNewsletterFormToken, newsletterFormToken } from "@/lib/newsletterFormToken";
import { NewsletterTurnstile, useNewsletterTurnstile } from "@/components/NewsletterTurnstile";

// Contextual, page-specific email-gated content upgrade (lead-capture
// experiment, handoff 2026-07-29). Reuses the existing /api/newsletter/subscribe
// pipeline with a distinct `source` per page so each is measurable, delivers the
// PDF immediately (no email is sent on signup since 2026-12-01), and fires a GA4
// `lead_capture` event. Deliberately NOT a forced modal; a clean inline offer.
interface ContentUpgradeProps {
  source: string;       // distinct per page, e.g. "upgrade-tea-table"
  assetUrl: string;     // public file path, e.g. "/clia-tea-reference-2026.pdf"
  assetName: string;    // download filename
  title: string;
  description: string;
  // What the file is, in the button and the "click here to download the ..." line. "PDF" unless the file isn't one
  // (the EP26 page offers an Excel log, 2026-11-09).
  assetLabel?: string;
  buttonLabel?: string;
  // A line under the download confirmation pointing to the product, with a GA4 `next_step_click` event (SEO handoff
  // 2026-12-07, Michael's option 1). Only the TEa pages pass one; the other downloads end at the confirmation.
  nextStep?: ContentUpgradeNextStep;
}

export interface ContentUpgradeNextStep {
  lead: string;
  text: string;
  href: string;       // internal route, same tab
  linkLabel: string;
}

// The TEa article and the TEa lookup page share this line. "When your lab uses one, or a criterion your director adopts"
// matches the article's own VeritaCheck block: using the PT limit is the laboratory's choice.
export const TEA_DOWNLOAD_NEXT_STEP: ContentUpgradeNextStep = {
  lead: "Using these limits in a verification study?",
  text: "VeritaCheck® applies the CLIA PT limit when your lab uses one, or a criterion your director adopts, and writes the CFR-cited report ready for signature.",
  href: "/veritacheck",
  linkLabel: "See how VeritaCheck® works",
};

export function ContentUpgrade({
  source, assetUrl, assetName, title, description, assetLabel = "PDF", buttonLabel = `Get the free ${assetLabel}`, nextStep,
}: ContentUpgradeProps) {
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "done" | "error">("idle");
  useNewsletterFormToken();
  const turnstile = useNewsletterTurnstile();

  const triggerDownload = () => {
    const a = document.createElement("a");
    a.href = assetUrl;
    a.download = assetName;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!email.includes("@")) { setStatus("error"); return; }
    const website = honeypotValue(e.currentTarget);
    setStatus("loading");
    try {
      const formToken = await newsletterFormToken();
      const turnstileToken = await turnstile.token();
      const res = await fetch("/api/newsletter/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), source, website, formToken, turnstileToken }),
      }).finally(turnstile.reset);
      if (!res.ok) throw new Error("subscribe failed");
      trackEvent("lead_capture", { source });
      triggerDownload();
      setStatus("done");
    } catch {
      setStatus("error");
    }
  };

  if (status === "done") {
    return (
      <div className="rounded-xl border border-primary/30 bg-primary/5 p-5 my-6" data-testid="content-upgrade-done">
        <p className="flex items-center gap-2 text-sm font-semibold text-primary">
          <CheckCircle2 size={16} /> Your download is starting.
        </p>
        <p className="text-sm text-muted-foreground mt-1">
          If it did not begin,{" "}
          <a href={assetUrl} download={assetName} className="text-primary underline">click here to download the {assetLabel}</a>.
        </p>
        {nextStep && (
          <p className="text-sm text-foreground mt-3 pt-3 border-t border-primary/20" data-testid="content-upgrade-next-step">
            <span className="font-semibold">{nextStep.lead}</span>{" "}
            {nextStep.text}{" "}
            <Link
              href={nextStep.href}
              className="inline-flex items-center gap-1 font-semibold text-primary underline"
              onClick={() => trackEvent("next_step_click", { source })}
              data-testid="content-upgrade-next-step-link"
            >
              {nextStep.linkLabel} <ArrowRight size={14} />
            </Link>
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-primary/30 bg-primary/5 p-5 my-6" data-testid={`content-upgrade-${source}`}>
      <p className="flex items-center gap-2 text-sm font-bold text-primary">
        <FileText size={16} /> {title}
      </p>
      <p className="text-sm text-muted-foreground mt-1 mb-3">{description}</p>
      <form onSubmit={submit} className="flex flex-col sm:flex-row gap-2">
        <Input
          type="email"
          required
          placeholder="Work email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="sm:max-w-xs"
          aria-label="Work email"
        />
        <Button type="submit" disabled={status === "loading"} className="shrink-0">
          <Download size={14} className="mr-1.5" /> {status === "loading" ? "Sending…" : buttonLabel}
        </Button>
        <NewsletterHoneypot />
      </form>
      <NewsletterTurnstile turnstile={turnstile} className="mt-2" />
      {status === "error" && (
        <p className="text-xs text-destructive mt-2">Please enter a valid email and try again.</p>
      )}
      <p className="text-[11px] text-muted-foreground mt-2">Free. No spam. Unsubscribe anytime.</p>
    </div>
  );
}
