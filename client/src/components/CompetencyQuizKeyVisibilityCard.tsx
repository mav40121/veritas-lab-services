// client/src/components/CompetencyQuizKeyVisibilityCard.tsx
//
// VeritaComp "What staff see after a quiz attempt" (BUG-207, owner decision 2026-12-07; shared/quizKeyVisibility.ts). Three choices,
// option 1 for every lab until its owner or an admin picks another: the correct answers stay hidden while a retake remains, are
// never shown to staff, or are shown after every attempt. Editors and evaluators always see the full key.
//   GET/PUT /api/labs/:labId/competency/quiz-answer-visibility
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { API_BASE } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useIsReadOnly } from "@/components/SubscriptionBanner";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Eye, Loader2 } from "lucide-react";
import { QUIZ_KEY_VISIBILITY_TITLE, quizKeyVisibilityLabel, type QuizKeyVisibility } from "@shared/quizKeyVisibility";

interface QuizKeyVisibilityResponse {
  value: QuizKeyVisibility;
  choices: Array<{ value: QuizKeyVisibility; label: string; help: string }>;
  canEdit: boolean;
}

export function CompetencyQuizKeyVisibilityCard() {
  const activeLabId = useActiveLabId();
  const readOnly = useIsReadOnly("veritacomp");
  const { toast } = useToast();
  const qc = useQueryClient();
  const url = activeLabId ? `/api/labs/${activeLabId}/competency/quiz-answer-visibility` : null;
  const { data } = useQuery<QuizKeyVisibilityResponse>({
    queryKey: [url ?? "no-quiz-answer-visibility"],
    enabled: !!url,
    queryFn: async () => {
      const r = await fetch(`${API_BASE}${url}`, { headers: authHeaders() });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    },
  });
  const [value, setValue] = useState<QuizKeyVisibility | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (data) setValue(data.value); }, [data?.value]);
  if (!data || !value) return null;
  const canChange = data.canEdit && !readOnly;
  const dirty = value !== data.value;

  const save = async () => {
    if (!url) return;
    setSaving(true);
    try {
      const r = await fetch(`${API_BASE}/api/labs/${activeLabId}/competency/quiz-answer-visibility`, {
        method: "PUT", headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ value }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      toast({ title: "Saved", description: quizKeyVisibilityLabel(d.value) });
      qc.invalidateQueries({ queryKey: [url] });
    } catch (e: any) {
      toast({ title: "Could not save", description: String(e?.message || e), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="mt-4" data-testid="quiz-key-visibility-card">
      <CardContent className="p-4 space-y-2">
        <div className="flex items-center gap-2">
          <Eye size={16} className="text-primary shrink-0" />
          <span className="font-semibold text-sm">{QUIZ_KEY_VISIBILITY_TITLE}</span>
        </div>
        <p className="text-xs text-muted-foreground leading-relaxed">
          For staff taking a quiz on their own sign-in, and anyone reading their own competency record. Editors and evaluators always see
          the full answer key. Hidden means no correct answers, no numeric answer's correct value or tolerance, and no explanation on a
          question the person missed.
        </p>
        {canChange ? (
          <div className="space-y-2" role="radiogroup" aria-label={QUIZ_KEY_VISIBILITY_TITLE}>
            {data.choices.map((c) => (
              <label key={c.value} className={`flex items-start gap-2 text-sm cursor-pointer rounded-md border p-2 ${value === c.value ? "border-primary bg-primary/5" : "border-border"}`}>
                <input
                  type="radio"
                  name="quiz-key-visibility"
                  className="mt-1"
                  checked={value === c.value}
                  onChange={() => setValue(c.value)}
                  data-testid={`quiz-key-visibility-${c.value}`}
                />
                <span>
                  <span className="font-medium">{c.label}</span>
                  <span className="block text-xs text-muted-foreground">{c.help}</span>
                </span>
              </label>
            ))}
            <Button size="sm" onClick={save} disabled={!dirty || saving} data-testid="quiz-key-visibility-save">
              {saving && <Loader2 className="animate-spin mr-1" size={12} />} Save
            </Button>
          </div>
        ) : (
          <p className="text-xs" data-testid="quiz-key-visibility-value">
            {quizKeyVisibilityLabel(data.value)}.
            <span className="text-muted-foreground"> Only the lab's owner or an admin can change this.</span>
          </p>
        )}
      </CardContent>
    </Card>
  );
}
