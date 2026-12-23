// Shared files in a health system's leadership location (server/leadershipLocation.ts, Michael 2026-12-23): what the system's
// leadership hands Veritas Lab Services, such as a proficiency testing provider's download for every facility. Upload after
// confirming the file holds no patient information, list, download, and remove with a reason (the row stays, the file goes).
import { useRef, useState } from "react";
import { useParams } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, FolderLock, Trash2, Upload } from "lucide-react";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { labDayOf } from "@/lib/labDate";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { downloadFile, ReasonDialog } from "@/components/equipment/equipmentShared";
import { useLeadershipLab } from "@/components/LeadershipLocation";
import { fileSizeText, LEADERSHIP_FILE_ACCEPT, LEADERSHIP_FILE_ATTESTATION, LEADERSHIP_FILE_MAX_MB, LEADERSHIP_FILE_TYPES } from "@shared/leadershipLocation";

interface SharedFile {
  id: number; original_filename: string; file_format: string | null; file_size: number; note: string | null;
  uploaded_by_name: string | null; uploaded_at: string; removed_at: string | null; removed_by_name: string | null; removal_reason: string | null;
  can_remove: boolean;
}

export default function LeadershipSharedFilesPage() {
  const params = useParams<{ labId: string }>();
  const labId = Number(params.labId);
  const lab = useLeadershipLab(labId);
  const { toast } = useToast();
  const qc = useQueryClient();
  const key = `/api/labs/${labId}/shared-files`;
  const q = useQuery<{ files: SharedFile[]; canUpload: boolean; maxMb: number; types: string }>({
    queryKey: [key],
    queryFn: async () => {
      const r = await fetch(`${API_BASE}${key}`, { headers: authHeaders() });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "Shared files could not be read");
      return j;
    },
    refetchOnMount: "always",
  });
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [phiWarning, setPhiWarning] = useState<string | null>(null);
  const [removing, setRemoving] = useState<SharedFile | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: [key] });

  async function upload() {
    if (!file) { toast({ title: "Choose a file", variant: "destructive" }); return; }
    if (!ack) { toast({ title: "Confirm the file contains no patient information", variant: "destructive" }); return; }
    if (file.size > LEADERSHIP_FILE_MAX_MB * 1024 * 1024) { toast({ title: `The file is too large (the limit is ${LEADERSHIP_FILE_MAX_MB} MB).`, variant: "destructive" }); return; }
    setBusy(true); setPhiWarning(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("hipaaAcknowledged", "true");
      if (note.trim()) fd.append("note", note.trim());
      const r = await fetch(`${API_BASE}${key}`, { method: "POST", headers: authHeaders(), body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { toast({ title: j.error || "The file could not be uploaded", variant: "destructive" }); return; }
      toast({ title: `Uploaded ${j.original_filename}` });
      setPhiWarning(j.phiWarning || null);
      setFile(null); setNote(""); setAck(false);
      if (fileRef.current) fileRef.current.value = "";
      refresh();
    } finally { setBusy(false); }
  }

  const files = q.data?.files ?? [];
  const live = files.filter((f) => !f.removed_at);
  const removed = files.filter((f) => f.removed_at);
  return (
    <div className="max-w-5xl mx-auto px-4 py-8 space-y-6" data-testid="leadership-shared-files">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold flex items-center gap-2"><FolderLock size={22} className="text-sky-700 dark:text-sky-300" /> Shared files</h1>
        <p className="text-sm text-muted-foreground">
          {lab?.labName ? `${lab.labName}. ` : ""}Files your system's leadership shares with Veritas Lab Services, such as a proficiency testing provider's download for all facilities. Only the members of this location and Veritas can see them; the facility labs can't.
        </p>
      </div>

      {q.isError && <p className="text-sm text-red-700 dark:text-red-400" data-testid="leadership-files-error">{(q.error as Error).message}</p>}

      {q.data?.canUpload && (
        <section className="rounded-lg border p-4 space-y-3" data-testid="leadership-upload">
          <h2 className="font-medium">Upload a file</h2>
          <p className="text-xs text-muted-foreground">{LEADERSHIP_FILE_TYPES}, up to {LEADERSHIP_FILE_MAX_MB} MB.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <input ref={fileRef} type="file" accept={LEADERSHIP_FILE_ACCEPT} onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="text-sm file:mr-3 file:rounded file:border file:bg-background file:px-3 file:py-1.5 file:text-sm" data-testid="leadership-file-input" />
            <Input placeholder="Note (optional), for example: API PT download, all facilities, 2026 Q4" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} data-testid="leadership-file-note" />
          </div>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox checked={ack} onCheckedChange={(v) => setAck(v === true)} data-testid="leadership-file-ack" />
            <span>{LEADERSHIP_FILE_ATTESTATION}</span>
          </label>
          <Button onClick={upload} disabled={busy} data-testid="leadership-file-upload"><Upload size={15} className="mr-1.5" />{busy ? "Uploading..." : "Upload"}</Button>
          {phiWarning && <p className="text-sm text-amber-800 dark:text-amber-300" data-testid="leadership-phi-warning">{phiWarning}</p>}
        </section>
      )}

      <section className="space-y-2">
        <h2 className="font-medium">Files ({live.length})</h2>
        {q.isLoading ? <p className="text-sm text-muted-foreground">Loading...</p> : live.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="leadership-files-empty">No files yet.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm" data-testid="leadership-files-table">
              <thead className="bg-muted/50 text-left">
                <tr><th className="p-2">File</th><th className="p-2">Size</th><th className="p-2">Uploaded</th><th className="p-2">Note</th><th className="p-2"></th></tr>
              </thead>
              <tbody>
                {live.map((f) => (
                  <tr key={f.id} className="border-t" data-testid={`leadership-file-${f.id}`}>
                    <td className="p-2 font-medium break-all">{f.original_filename}</td>
                    <td className="p-2 whitespace-nowrap">{fileSizeText(f.file_size)}</td>
                    <td className="p-2 whitespace-nowrap">{labDayOf(f.uploaded_at)}{f.uploaded_by_name ? `, ${f.uploaded_by_name}` : ""}</td>
                    <td className="p-2">{f.note ?? ""}</td>
                    <td className="p-2 whitespace-nowrap text-right space-x-1">
                      <Button size="sm" variant="outline" data-testid={`leadership-file-download-${f.id}`} onClick={async () => {
                        const err = await downloadFile(`${API_BASE}${key}/${f.id}/download`, f.original_filename);
                        if (err) toast({ title: err, variant: "destructive" });
                      }}><Download size={14} className="mr-1" />Download</Button>
                      {f.can_remove && (
                        <Button size="sm" variant="ghost" data-testid={`leadership-file-remove-${f.id}`} onClick={() => setRemoving(f)}><Trash2 size={14} className="mr-1" />Remove</Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {removed.length > 0 && (
        <section className="space-y-1" data-testid="leadership-files-removed">
          <h2 className="font-medium text-sm">Removed</h2>
          {removed.map((f) => (
            <p key={f.id} className="text-xs text-muted-foreground">
              {f.original_filename}: removed {labDayOf(f.removed_at!)}{f.removed_by_name ? ` by ${f.removed_by_name}` : ""}. {f.removal_reason}
            </p>
          ))}
        </section>
      )}

      <ReasonDialog open={!!removing} title="Remove this file?" description={removing ? `${removing.original_filename} is removed for everyone here. Its name, who removed it, when and why stay on the list.` : ""}
        label="Why is it being removed?" confirmLabel="Remove" destructive testId="leadership-remove-dialog"
        onClose={() => setRemoving(null)}
        onConfirm={async (reason) => {
          const r = await fetch(`${API_BASE}${key}/${removing!.id}/remove`, { method: "POST", headers: { "Content-Type": "application/json", ...authHeaders() }, body: JSON.stringify({ reason }) });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) { toast({ title: j.error || "The file could not be removed", variant: "destructive" }); return false; }
          toast({ title: `Removed ${removing!.original_filename}` });
          refresh();
          return true;
        }} />
    </div>
  );
}
