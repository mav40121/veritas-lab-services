// Outside training records' certificate files (B16b; server/outsideTraining.ts, shared/outsideTraining.ts). A record on a person's
// Continuing Education card can carry its certificate or completion file: attached after the person confirms it holds no patient
// information, listed with who added it and when, opened by anyone who reads the record, and removed with a reason.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Paperclip } from "lucide-react";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { labDayOf } from "@/lib/labDate";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { downloadFile, ReasonDialog } from "@/components/equipment/equipmentShared";
import { OT_FILE_ACCEPT, OT_FILE_ATTESTATION, OT_FILE_MAX_MB, OT_FILE_TYPES, type OutsideTrainingFile } from "@shared/outsideTraining";

const fileSize = (n: number | null) => (n == null ? "" : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export const trainingFilesKey = (labId: number | null, employeeId: number) => `/api/labs/${labId}/staff/employees/${employeeId}/training-files`;

/** The certificate files standing on a person's outside training records, by record. */
export function useTrainingFiles(labId: number | null, employeeId: number) {
  const key = trainingFilesKey(labId, employeeId);
  const q = useQuery<OutsideTrainingFile[]>({
    queryKey: [key],
    enabled: !!labId,
    queryFn: async () => {
      const r = await fetch(`${API_BASE}${key}`, { headers: authHeaders() });
      if (!r.ok) return [];
      return r.json();
    },
  });
  const byRecord: Record<number, OutsideTrainingFile[]> = {};
  for (const f of q.data ?? []) (byRecord[f.document_id] ??= []).push(f);
  return { byRecord, key };
}

/** Send one certificate file. Answers the server's error, or null, and its patient information warning. */
export async function uploadCertificate(labId: number, employeeId: number, docId: number, file: File): Promise<{ error: string | null; phiWarning: string | null }> {
  if (file.size > OT_FILE_MAX_MB * 1024 * 1024) return { error: `The file is too large (the limit is ${OT_FILE_MAX_MB} MB).`, phiWarning: null };
  const fd = new FormData();
  fd.append("hipaaAcknowledged", "true");
  fd.append("file", file);
  try {
    const r = await fetch(`${API_BASE}/api/labs/${labId}/staff/employees/${employeeId}/documents/${docId}/files`, { method: "POST", headers: authHeaders(), body: fd });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return { error: data.error || "Could not attach the file", phiWarning: null };
    return { error: null, phiWarning: data.phiWarning ?? null };
  } catch {
    return { error: "The file couldn't be sent. If it was saved again after you chose it, choose it again.", phiWarning: null };
  }
}

/** The no-patient-information confirmation every certificate upload needs. */
export function CertificateAttestation({ checked, onChange, testId }: { checked: boolean; onChange: (v: boolean) => void; testId: string }) {
  return (
    <label className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100">
      <Checkbox checked={checked} onCheckedChange={(v) => onChange(v === true)} className="mt-0.5" data-testid={testId} />
      <span>{OT_FILE_ATTESTATION}</span>
    </label>
  );
}

export function AttachCertificateDialog({ labId, employeeId, docId, title, onClose }: { labId: number; employeeId: number; docId: number; title: string; onClose: () => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  async function send() {
    if (!file || !ack) return;
    setBusy(true);
    try {
      const r = await uploadCertificate(labId, employeeId, docId, file);
      if (r.error) { toast({ title: r.error, variant: "destructive" }); return; }
      qc.invalidateQueries({ queryKey: [trainingFilesKey(labId, employeeId)] });
      if (r.phiWarning) toast({ title: "Check the file for patient information", description: r.phiWarning, variant: "destructive" });
      else toast({ title: "Certificate attached" });
      onClose();
    } finally { setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto" data-testid="attach-certificate-dialog">
        <DialogHeader>
          <DialogTitle>Attach the certificate</DialogTitle>
          <DialogDescription>{title}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <label className="text-xs font-medium" htmlFor={`cert-input-${docId}`}>Certificate or completion file</label>
            <Input id={`cert-input-${docId}`} type="file" accept={OT_FILE_ACCEPT} className="h-9 text-xs mt-1" onChange={(e) => setFile(e.target.files?.[0] ?? null)} data-testid="attach-certificate-input" />
            <p className="text-[11px] text-muted-foreground mt-1">{OT_FILE_TYPES}, up to {OT_FILE_MAX_MB} MB.</p>
          </div>
          <CertificateAttestation checked={ack} onChange={setAck} testId="attach-certificate-ack" />
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={send} disabled={busy || !file || !ack} data-testid="attach-certificate-send">{busy ? "Uploading..." : "Upload"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A record's certificate files: open, and remove with a reason where `canRemove` allows. */
export function CertificateFiles({ labId, employeeId, docId, files, canRemove }: {
  labId: number; employeeId: number; docId: number; files: OutsideTrainingFile[]; canRemove: (f: OutsideTrainingFile) => boolean;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [removing, setRemoving] = useState<OutsideTrainingFile | null>(null);
  if (!files.length) return null;
  const base = `${API_BASE}/api/labs/${labId}/staff/employees/${employeeId}/documents/${docId}/files`;
  return (
    <ul className="mt-1 space-y-0.5" data-testid={`certificate-files-${docId}`}>
      {files.map((f) => (
        <li key={f.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]" data-testid={`certificate-file-${f.id}`}>
          <Paperclip className="h-3 w-3 text-muted-foreground shrink-0" />
          <button
            type="button"
            className="text-primary underline break-all text-left inline-flex items-center gap-1"
            onClick={async () => { const err = await downloadFile(`${base}/${f.id}`, f.original_filename); if (err) toast({ title: err, variant: "destructive" }); }}
            data-testid={`certificate-file-open-${f.id}`}
          >
            <Download className="h-3 w-3 shrink-0" />{f.original_filename}
          </button>
          <span className="text-muted-foreground">{[fileSize(f.file_size), f.uploaded_by_name ? `added by ${f.uploaded_by_name}` : "added by your lab", labDayOf(f.uploaded_at)].filter(Boolean).join(" · ")}</span>
          {canRemove(f) && (
            <button type="button" className="text-muted-foreground hover:text-foreground underline" onClick={() => setRemoving(f)} data-testid={`certificate-file-remove-${f.id}`} data-fn="delete">Remove</button>
          )}
        </li>
      ))}
      <ReasonDialog
        open={!!removing}
        title="Remove this certificate"
        confirmLabel="Remove file"
        destructive
        description={`${removing?.original_filename ?? ""} is taken off this record. The record stays, and the audit trail keeps the file's name, who removed it and why.`}
        label="Why is it being removed"
        testId="certificate-file-remove-dialog"
        onClose={() => setRemoving(null)}
        onConfirm={async (reason) => {
          const r = await fetch(`${base}/${removing!.id}/remove`, { method: "POST", headers: { "Content-Type": "application/json", ...authHeaders() }, body: JSON.stringify({ reason }) });
          const data = await r.json().catch(() => ({}));
          if (!r.ok) { toast({ title: data.error || "Could not remove the file", variant: "destructive" }); return false; }
          toast({ title: "Certificate removed" });
          qc.invalidateQueries({ queryKey: [trainingFilesKey(labId, employeeId)] });
          return true;
        }}
      />
    </ul>
  );
}
