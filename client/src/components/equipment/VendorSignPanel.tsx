// The vendor's signature on one maintenance entry (B28; server/vendorPmSigning.ts). In the entry's history: the vendor technician's
// signature through a one-time link, with whether the entry changed after it; the lab's "Vendor PM reviewed" signature; and, for someone
// who can edit VeritaMaintain, making a link (emailed, or copied for the lab's tablet), the entry's links and withdrawing one. The link's
// address is shown once, when it is made: only its hash is kept.
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { authHeaders } from "@/lib/auth";
import { labStampLabel } from "@/lib/labDate";
import { SignaturePrompt, useSignatureCredential } from "@/components/SignaturePrompt";
import { signedWithText } from "@shared/eSignature";
import { SAME_PERSON_COPIED_AND_ACCEPTED, VENDOR_LINK_DAYS, VENDOR_LINK_STATUS_LABEL } from "@shared/vendorPmSign";
import { equipmentApi, sendJson, type MaintEvent } from "./equipmentShared";

interface LinkRow {
  id: number; technician_name: string; technician_email: string; company: string | null; created_at: string; created_by_name: string | null; expires_at: string;
  emailed_at: string | null; email_error: string | null; first_opened_at: string | null; open_count: number; spent_at: string | null; revoked_at: string | null; status: string;
}

function LinkMaker({ labId, equipmentId, ev, onMade }: { labId: number; equipmentId: number; ev: MaintEvent; onMade: () => void }) {
  const { toast } = useToast();
  const [name, setName] = useState(ev.vendor_technician || "");
  const [email, setEmail] = useState("");
  const [company, setCompany] = useState(ev.vendor_company || "");
  const [send, setSend] = useState(true);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ url: string; emailed: boolean; email_error: string | null } | null>(null);
  async function make() {
    setBusy(true);
    try {
      const r = await sendJson(`${equipmentApi(labId)}/${equipmentId}/events/${ev.id}/vendor-links`, "POST", { technician_name: name.trim(), technician_email: email.trim(), company: company.trim(), send_email: send });
      if (!r.ok) { toast({ title: r.data.error || "Could not make the link", variant: "destructive" }); return; }
      setMade({ url: r.data.url, emailed: r.data.emailed, email_error: r.data.email_error });
      toast({ title: r.data.emailed ? `Link emailed to ${email.trim()}` : "Link made", description: r.data.email_error || undefined, variant: r.data.email_error ? "destructive" : undefined });
      onMade();
    } finally { setBusy(false); }
  }
  if (made) {
    return (
      <div className="rounded-md border bg-muted/40 p-2 text-xs space-y-1.5" data-testid={`vendor-link-made-${ev.id}`}>
        <div>{made.emailed ? "Emailed. You can also copy it here, once: it isn't shown again." : "Copy the link now, for the technician or the lab's tablet. It isn't shown again."}</div>
        <div className="flex gap-1.5 min-w-0">
          <Input readOnly value={made.url} className="h-8 text-xs min-w-0" data-testid={`vendor-link-url-${ev.id}`} onFocus={(e) => e.currentTarget.select()} />
          <Button size="sm" variant="outline" onClick={async () => { try { await navigator.clipboard.writeText(made.url); toast({ title: "Link copied" }); } catch { toast({ title: "Select the link and copy it", variant: "destructive" }); } }} data-testid={`vendor-link-copy-${ev.id}`}>Copy</Button>
        </div>
        <Button size="sm" variant="ghost" onClick={() => setMade(null)}>Done</Button>
      </div>
    );
  }
  return (
    <div className="rounded-md border p-2 space-y-2" data-testid={`vendor-link-form-${ev.id}`}>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 min-w-0">
        <div><Label htmlFor={`vl-name-${ev.id}`} className="text-xs">Technician's name</Label><Input id={`vl-name-${ev.id}`} className="h-8 text-sm" value={name} onChange={(e) => setName(e.target.value)} data-testid={`vendor-link-name-${ev.id}`} /></div>
        <div><Label htmlFor={`vl-email-${ev.id}`} className="text-xs">Technician's email</Label><Input id={`vl-email-${ev.id}`} type="email" className="h-8 text-sm" value={email} onChange={(e) => setEmail(e.target.value)} data-testid={`vendor-link-email-${ev.id}`} /></div>
        <div><Label htmlFor={`vl-company-${ev.id}`} className="text-xs">Company</Label><Input id={`vl-company-${ev.id}`} className="h-8 text-sm" value={company} onChange={(e) => setCompany(e.target.value)} data-testid={`vendor-link-company-${ev.id}`} /></div>
      </div>
      <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} data-testid={`vendor-link-send-${ev.id}`} /> Email the link to the technician (otherwise copy it, for example for the lab's tablet)</label>
      <p className="text-xs text-muted-foreground">The link opens this entry alone, without a login, works once and expires in {VENDOR_LINK_DAYS} days.</p>
      <Button size="sm" onClick={make} disabled={busy || name.trim().length < 2 || !email.trim()} data-testid={`vendor-link-make-${ev.id}`}>{busy ? "Making..." : send ? "Make and email the link" : "Make the link"}</Button>
    </div>
  );
}

function AcceptForm({ labId, equipmentId, ev, onDone }: { labId: number; equipmentId: number; ev: MaintEvent; onDone: () => void }) {
  const { toast } = useToast();
  const cred = useSignatureCredential("maintain_vendor_pm_review");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  async function sign() {
    if (typed.trim().length < 2) { toast({ title: "Type your full name to sign", variant: "destructive" }); return; }
    if (!cred.ready) { toast({ title: cred.passwordAllowed ? "Enter your password to sign" : `Sign in with ${cred.hospital?.name ?? "your hospital"} to sign`, variant: "destructive" }); return; }
    setBusy(true);
    try {
      const r = await sendJson(`${equipmentApi(labId)}/${equipmentId}/events/${ev.id}/vendor-signature/accept`, "POST", { typed_signature: typed.trim(), ...cred.body("snake") });
      if (!r.ok) { toast({ title: r.data.error || "Could not sign", variant: "destructive" }); return; }
      toast({ title: "Vendor PM reviewed" }); cred.reset(); onDone();
    } finally { setBusy(false); }
  }
  return (
    <div className="rounded-md border p-2 mt-1.5" data-testid={`vendor-accept-form-${ev.id}`}>
      <SignaturePrompt
        cred={cred} typedName={typed} onTypedName={setTyped} required labelClassName="text-xs" layout="grid"
        reason={<p className="text-xs text-muted-foreground mb-2">You reviewed the vendor's record of this PM and accept it.</p>}
        labels={{ name: "Type your full name to sign", password: "Password" }} ids={{ name: `va-name-${ev.id}`, password: `va-password-${ev.id}` }}
        testIds={{ name: `vendor-accept-name-${ev.id}`, password: `vendor-accept-password-${ev.id}`, hospital: `vendor-accept-hospital-${ev.id}` }}
      />
      <Button size="sm" onClick={sign} disabled={busy} data-testid={`vendor-accept-sign-${ev.id}`}>{busy ? "Signing..." : "Sign: Vendor PM reviewed"}</Button>
    </div>
  );
}

export function VendorSignPanel({ labId, equipmentId, ev, canEdit, live, onChanged }: { labId: number; equipmentId: number; ev: MaintEvent; canEdit: boolean; live: boolean; onChanged: () => void }) {
  const { toast } = useToast();
  const sig = ev.vendor_signature ?? null;
  const [open, setOpen] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [links, setLinks] = useState<LinkRow[] | null>(null);
  const base = `${equipmentApi(labId)}/${equipmentId}/events/${ev.id}/vendor-links`;
  async function loadLinks() {
    const r = await fetch(base, { headers: authHeaders() });
    setLinks(r.ok ? (await r.json()).links : []);
  }
  useEffect(() => { if (open) loadLinks(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [open, ev.id]);
  if (!sig && !(ev.by_vendor === 1 && live && canEdit)) return null;

  if (sig) {
    return (
      <div className="mt-2 rounded-md border border-emerald-500/30 bg-emerald-500/5 p-2 text-xs space-y-1" data-testid={`vendor-signature-${ev.id}`}>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-medium">Signed by the vendor: {sig.typed_name}, {sig.company}, {labStampLabel(sig.signed_at)}</span>
          {sig.changed_after_signing && <Badge variant="outline" className="bg-amber-500/10 text-amber-800 border-amber-500/30 dark:text-amber-300" data-testid={`vendor-changed-${ev.id}`}>Changed after the vendor signed</Badge>}
        </div>
        <div className="text-muted-foreground">{sig.signed_through}.</div>
        <div className="italic">"{sig.attestation_text}"</div>
        {sig.accepted_at ? (
          <div className="pt-1 border-t border-emerald-500/20" data-testid={`vendor-accepted-${ev.id}`}>
            <span className="font-medium">Vendor PM reviewed</span>{sig.accepted_typed_name ? ` by ${sig.accepted_typed_name}` : ""}, {labStampLabel(sig.accepted_at)}. {signedWithText(sig.accepted_signed_with, sig.accepted_signed_with_provider)}.
            {sig.copied_and_accepted_by_same_person && <div className="text-amber-800 dark:text-amber-300" data-testid={`vendor-same-person-${ev.id}`}>{SAME_PERSON_COPIED_AND_ACCEPTED}.</div>}
            {sig.changed_after_acceptance && <span className="text-amber-800 dark:text-amber-300"> Changed after this review.</span>}
          </div>
        ) : (
          <div className="pt-1 border-t border-emerald-500/20">
            <span className="text-amber-800 dark:text-amber-300 font-medium">Not yet reviewed by the lab.</span>
            {canEdit && !sig.carried_from_lab_name && !accepting && <Button size="sm" variant="ghost" className="ml-1 h-7" onClick={() => setAccepting(true)} data-testid={`vendor-accept-${ev.id}`}>Review and sign</Button>}
            {accepting && <AcceptForm labId={labId} equipmentId={equipmentId} ev={ev} onDone={() => { setAccepting(false); onChanged(); }} />}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="mt-2" data-testid={`vendor-sign-${ev.id}`}>
      {!open ? (
        <Button size="sm" variant="outline" onClick={() => setOpen(true)} data-testid={`vendor-sign-open-${ev.id}`}>Get the vendor's signature</Button>
      ) : (
        <div className="rounded-md border border-dashed p-2 space-y-2">
          <div className="text-xs font-medium">The vendor's signature</div>
          <LinkMaker labId={labId} equipmentId={equipmentId} ev={ev} onMade={() => { loadLinks(); }} />
          {links && links.length > 0 && (
            <ul className="text-xs space-y-1" data-testid={`vendor-links-${ev.id}`}>
              {links.map((l) => (
                <li key={l.id} className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline">{VENDOR_LINK_STATUS_LABEL[l.status] || l.status}</Badge>
                  <span>{l.technician_name} ({l.technician_email}), made {labStampLabel(l.created_at)}{l.emailed_at ? ", emailed" : ""}{l.open_count ? `, opened ${l.open_count === 1 ? "once" : `${l.open_count} times`}` : ""}{l.status === "open" ? `, expires ${labStampLabel(l.expires_at)}` : ""}</span>
                  {l.status === "open" && (
                    <Button size="sm" variant="ghost" className="h-6" data-testid={`vendor-link-revoke-${l.id}`} onClick={async () => {
                      const r = await sendJson(`${base}/${l.id}/revoke`, "POST", {});
                      if (!r.ok) { toast({ title: r.data.error || "Could not withdraw the link", variant: "destructive" }); return; }
                      toast({ title: "Link withdrawn" }); loadLinks();
                    }}>Withdraw</Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button>
        </div>
      )}
    </div>
  );
}
