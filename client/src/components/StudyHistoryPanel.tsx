// client/src/components/StudyHistoryPanel.tsx
//
// B33 (2026-12-07): a VeritaCheck study's change history on its page, the list its PDF, Word and Excel reports print
// (server/studyChangeHistory.ts, GET /api/labs/:labId/studies/:id/history): who, when, what changed, before and after, oldest
// first. Each save before signing is one entry with every field and data point it changed listed under it. A study saved before
// edits were listed says so. Read only; nothing here changes the study.
import { useQuery } from "@tanstack/react-query";
import { History, Loader2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { apiErrorMessage } from "@/lib/queryClient";
import { changeHistoryIntro, type HistoryChange } from "@shared/studyChangeHistoryText";

interface Entry { at: string; when: string; who: string; what: string; before: string; after: string; amendment?: boolean; changes?: HistoryChange[] }
interface HistoryView { entries: Entry[]; signed: boolean; not_listed_before: string | null }

export function StudyHistoryPanel({ labId, studyId }: { labId: number; studyId: number }) {
  const url = `/api/labs/${labId}/studies/${studyId}/history`;
  const { data, isLoading, error } = useQuery<HistoryView>({ queryKey: [url], refetchOnMount: "always" });
  const entries = data?.entries ?? [];

  return (
    <Card className="mt-6" data-testid="study-history">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2"><History size={14} /> Change history</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {data && <p className="text-xs text-muted-foreground leading-relaxed">{changeHistoryIntro(data.signed, "page")} The study's PDF prints the same list.</p>}
        {data?.not_listed_before && (
          <p className="text-xs font-semibold text-amber-900 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-700/50 rounded px-2 py-1.5" data-testid="study-history-not-listed">
            {data.not_listed_before}
          </p>
        )}
        {isLoading && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 size={14} className="animate-spin" /> Loading the history...</div>}
        {error && <div className="text-sm text-destructive bg-destructive/10 border border-destructive/30 rounded px-2 py-2">{apiErrorMessage(error, "Could not load the history.")}</div>}
        {data && entries.length === 0 && <div className="text-sm text-muted-foreground">No change is recorded for this study.</div>}
        {entries.length > 0 && (
          <ol className="space-y-2" data-testid="study-history-list">
            {entries.map((e, i) => (
              <li key={`${e.at}-${i}`} className="border border-border rounded px-2.5 py-2 text-sm bg-muted/40" data-testid="study-history-entry">
                <div className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                  <span>{e.when}</span><span>{e.who}</span>
                </div>
                <div className="font-medium break-words">{e.what}</div>
                {(e.before || e.after) && (
                  <div className="text-xs leading-relaxed break-words mt-0.5">
                    {e.before && <div><span className="text-muted-foreground">Before: </span>{e.before}</div>}
                    {e.after && <div><span className="text-muted-foreground">After: </span>{e.after}</div>}
                  </div>
                )}
                {e.changes && e.changes.length > 0 && (
                  <div className="mt-1.5 overflow-x-auto">
                    <table className="w-full text-xs" data-testid="study-history-changes">
                      <thead>
                        <tr className="text-left text-muted-foreground">
                          <th className="py-1 pr-3 font-medium">What changed</th>
                          <th className="py-1 pr-3 font-medium">Before</th>
                          <th className="py-1 font-medium">After</th>
                        </tr>
                      </thead>
                      <tbody>
                        {e.changes.map((c, j) => (
                          <tr key={j} className="border-t border-border/60 align-top">
                            <td className="py-1 pr-3 break-words min-w-[8rem]">{c.what}</td>
                            <td className="py-1 pr-3 break-words text-muted-foreground">{c.before}</td>
                            <td className="py-1 break-words">{c.after}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
