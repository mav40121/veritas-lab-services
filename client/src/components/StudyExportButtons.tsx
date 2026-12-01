// B14d (2026-12-01): a VeritaCheck study's editable exports beside its PDF button. The Excel report holds the entered
// data and a live-formula calculation sheet (server/studyWorkbook.ts). Built on the server from the stored study in the
// signed-in laboratory (GET /api/labs/:labId/studies/:id/export.xlsx), with the same access as opening the study.
import { useState } from "react";
import { FileSpreadsheet, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { API_BASE, responseErrorText } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useActiveLabId } from "@/hooks/useActiveLabId";

type Kind = "xlsx";
const LABEL: Record<Kind, string> = { xlsx: "Excel report" };

export function StudyExportButtons({ study, disabled, size }: { study: { id: number; lab_id?: number | null } & Record<string, any>; disabled?: boolean; size?: "sm" | "default" }) {
  const activeLabId = useActiveLabId();
  const labId = (study as any).lab_id ?? activeLabId;
  const { toast } = useToast();
  const [busy, setBusy] = useState<Kind | null>(null);
  const run = async (kind: Kind) => {
    if (!labId) return;
    setBusy(kind);
    try {
      const res = await fetch(`${API_BASE}/api/labs/${labId}/studies/${study.id}/export.${kind}`, { headers: { ...authHeaders(), "X-Active-Lab-Id": String(labId) } });
      if (!res.ok) throw new Error(await responseErrorText(res));
      const blob = await res.blob();
      const named = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") || "")?.[1];
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      a.download = named || `VeritaCheck_study${study.id}.${kind}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    } catch (err: any) {
      toast({ title: `${LABEL[kind]} could not be downloaded`, description: err?.message || "Please try again.", variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };
  if (!labId || !study?.id) return null;
  return (
    <Button
      onClick={() => run("xlsx")}
      disabled={disabled || busy !== null}
      variant="outline"
      size={size}
      className="border-primary/30 text-primary hover:bg-primary/10"
      title="Excel workbook with the study's data and a sheet of live formulas showing how each number was calculated. The signed record is the PDF."
      data-testid="button-export-xlsx"
    >
      {busy === "xlsx" ? <Loader2 size={14} className="mr-1.5 animate-spin" /> : <FileSpreadsheet size={14} className="mr-1.5" />}
      {LABEL.xlsx}
    </Button>
  );
}
