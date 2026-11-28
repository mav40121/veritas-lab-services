// client/src/components/ClericalCorrectionDialog.tsx
//
// VeritaDC clerical corrections (B13 part 2; server/policyClerical.ts has the rules). Two pieces for the documents page:
//   - ClericalCorrectionDialog: an editor uploads the corrected file against the approved version and says what was fixed
//     (POST .../documents/:id/clerical-correction). It becomes the next minor version, waiting on one signature.
//   - ClericalSignNote: in the approve and reject dialog, what a waiting correction fixed and which version it corrects, so the
//     signer compares before signing (GET .../documents/:id/pending-step carries `clerical`).
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, SpellCheck2 } from "lucide-react";
import { getQueryFn } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { CLERICAL_FLOW_TEXT, CLERICAL_NOTE_MAX, CLERICAL_SCOPE_TEXT, CLERICAL_SIGNER_TEXT } from "@shared/policyClerical";

export interface ClericalDoc { id: number; title: string; current_version_label?: string | null }

export function ClericalCorrectionDialog({ labId, doc, onClose, onDone }: { labId: number | null; doc: ClericalDoc | null; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setFile(null);
    setNote("");
    setError(null);
    onClose();
  };
  const send = async () => {
    if (!doc || !file || !note.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("what_was_fixed", note.trim());
      const token = localStorage.getItem("veritas_token") || "";
      const res = await fetch(`/api/labs/${labId}/veritapolicy/documents/${doc.id}/clerical-correction`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: fd,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || "The correction was not saved.");
      toast({
        title: "Clerical correction sent for signature",
        description: `Version ${body.version_label} corrects ${body.corrects_version_label}. It waits on the medical director or designee; staff keep reading ${body.corrects_version_label} until it is signed.`,
      });
      if (body?.phiWarning) toast({ title: "Possible patient information in this file", description: body.phiWarning, variant: "destructive", duration: 20000 });
      close();
      onDone();
    } catch (err: any) {
      setError(String(err?.message || err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!doc} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className="max-w-md" data-testid="clerical-dialog">
        <DialogHeader>
          <DialogTitle>Clerical correction: {doc?.title}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-sm">{CLERICAL_SCOPE_TEXT}</p>
          <p className="text-sm text-muted-foreground">{CLERICAL_FLOW_TEXT}</p>
          <div>
            <Label className="text-xs">Corrected file (Word, PDF, HTML, Excel, PNG/JPG image or text; up to 25 MB)</Label>
            <Input
              type="file"
              accept=".docx,.pdf,.html,.htm,.xlsx,.xls,.png,.jpg,.jpeg,.txt"
              onChange={(e) => setFile(e.target.files?.[0] || null)}
              data-testid="clerical-file"
            />
            {file && <div className="text-xs text-muted-foreground mt-1">{file.name} ({Math.round(file.size / 1024)} KB)</div>}
          </div>
          <div>
            <Label className="text-xs" htmlFor="clerical-note">What was fixed (staff and the signer see this)</Label>
            <Textarea
              id="clerical-note"
              value={note}
              maxLength={CLERICAL_NOTE_MAX}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              placeholder="e.g., Corrected the spelling of 'receive' in step 3."
              data-testid="clerical-note"
            />
          </div>
          {error && <p className="text-sm text-red-700 dark:text-red-400" role="alert" data-testid="clerical-error">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>Cancel</Button>
          <Button onClick={send} disabled={!file || !note.trim() || busy} data-testid="clerical-submit">
            {busy ? <Loader2 className="animate-spin mr-1" size={14} /> : <SpellCheck2 size={14} className="mr-1" />}
            Send for signature
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface PendingStep { clerical?: { note: string; of_version_label: string | null; line: string } | null }

export function ClericalSignNote({ labId, documentId }: { labId: number | null; documentId: number | null }) {
  const { data } = useQuery<PendingStep>({
    queryKey: [`/api/labs/${labId}/veritapolicy/documents/${documentId}/pending-step`],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: labId != null && documentId != null,
    refetchOnMount: "always",
  });
  const c = data?.clerical;
  if (!c) return null;
  return (
    <div className="rounded border border-amber-300 bg-amber-50 p-2.5 text-sm dark:border-amber-700 dark:bg-amber-950/40" data-testid="clerical-sign-note">
      <p className="font-medium">{c.line}</p>
      <p className="mt-1 text-muted-foreground">{CLERICAL_SIGNER_TEXT}</p>
    </div>
  );
}
