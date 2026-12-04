// client/src/components/LabRulesPanel.tsx
//
// B26: the laboratory's acceptance rules in force for the study being built, on the VeritaCheck study form. It asks the server which
// rules apply (GET /api/labs/:labId/veritacheck/acceptance-rules/for-study: the study type, its kind of comparison and its analyte by
// VeritaCheck's own matching) and lists them. B14a's lock applies the same way:
//   - unlocked: every rule applies, and the person may set one aside for this study (a reason is optional);
//   - locked: every rule applies; only the lab's owner or an admin may set one aside, and must give the reason, which is saved with
//     the study and printed on its PDF.
// What the save sends: labRulesSetAside, the rules set aside (with their reasons). A rule set aside before keeps the reason it was
// given. The server checks every save the same way (server/labAcceptanceRules.ts labRulesSaveGate), so this is a convenience.
import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Lock, ListChecks } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { useLabRoute } from "@/hooks/useLabRoute";
import { RULE_STUDY_TYPES, parseSnapshot, type LabRule } from "@shared/labAcceptanceRules";

interface RuleView extends LabRule { statistic_text: string; rule_text: string }
interface ForStudy { locked: boolean; can_override: boolean; analyte: string | null; rules: RuleView[] }
interface Props {
  labId: number | null;
  studyType: string;
  assayType: string;
  testName: string;
  presetLabel: string | null;
  /** The list analyte a saved study was checked against (B14a). */
  savedAnalyte: string | null;
  /** The saved study's rules (studies.lab_rules_json), for the set-asides it already has. */
  savedRules: string | null;
  onBodyChange: (extra: Record<string, unknown>) => void;
}

export function LabRulesPanel(p: Props) {
  const labRoute = useLabRoute();
  const supported = RULE_STUDY_TYPES.some((t) => t.key === p.studyType);
  const [name, setName] = useState(p.testName);
  useEffect(() => { const t = setTimeout(() => setName(p.testName), 400); return () => clearTimeout(t); }, [p.testName]);
  const params = new URLSearchParams({ testName: name.trim(), presetLabel: p.presetLabel ?? "", studyType: p.studyType, assayType: p.assayType, analyte: p.savedAnalyte ?? "" });
  const url = p.labId && supported ? `/api/labs/${p.labId}/veritacheck/acceptance-rules/for-study?${params.toString()}` : null;
  const { data } = useQuery<ForStudy>({ queryKey: [url], enabled: !!url, staleTime: 0 });
  const rules = data?.rules ?? [];

  // The set-asides the saved study already has, once.
  const [aside, setAside] = useState<Record<number, { on: boolean; reason: string; kept: boolean }>>({});
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current || p.savedRules == null) return;
    seeded.current = true;
    const snap = parseSnapshot(p.savedRules);
    const init: Record<number, { on: boolean; reason: string; kept: boolean }> = {};
    for (const r of snap?.rules ?? []) if (r.setAside) init[r.id] = { on: true, reason: r.setAside.reason ?? "", kept: true };
    setAside(init);
  }, [p.savedRules]);

  const locked = !!data?.locked;
  const canSetAside = !locked || !!data?.can_override;
  useEffect(() => {
    if (!rules.length) { p.onBodyChange({}); return; }
    const list = rules.filter((r) => aside[r.id]?.on).map((r) => ({ ruleId: r.id, reason: aside[r.id].reason.trim() || null }));
    p.onBodyChange({ labRulesSetAside: list });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(rules.map((r) => r.id)), JSON.stringify(aside)]);

  if (!supported || !data || !rules.length) return null;
  const listLink = <Link href={labRoute("/veritacheck/acceptance-criteria")} className="underline underline-offset-2 hover:text-primary">acceptance criteria</Link>;
  return (
    <div className={`rounded-md border ${locked ? "border-primary/40 bg-primary/5" : "border-border bg-muted/40"} px-3 py-2.5 text-sm space-y-2`} data-testid="lab-rules-panel">
      <div className="flex gap-2">
        {locked ? <Lock size={14} className="mt-0.5 shrink-0 text-primary" /> : <ListChecks size={14} className="mt-0.5 shrink-0 text-muted-foreground" />}
        <div className="min-w-0">
          <div className="font-medium">Laboratory acceptance rules for this study{data.analyte ? ` (${data.analyte})` : ""}</div>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Each rule is judged on this study's results; the study passes only when the acceptance criterion and every rule are met.{" "}
            {locked
              ? (canSetAside ? "The laboratory's acceptance criteria are locked: setting a rule aside needs a reason, printed on the study's PDF." : "The laboratory's acceptance criteria are locked: every rule applies. The lab's owner or an admin can set one aside.")
              : "You can set a rule aside for this study."}{" "}See the laboratory's {listLink}.
          </p>
        </div>
      </div>
      <ul className="space-y-2">
        {rules.map((r) => {
          const a = aside[r.id];
          const on = !!a?.on;
          return (
            <li key={r.id} className="rounded border border-border/70 bg-background/60 px-2.5 py-2 space-y-1.5" data-testid={`lab-rule-${r.id}`}>
              <div className="break-words"><span className="font-medium">{r.name}</span>: {r.statistic_text} {r.rule_text}{r.analyte ? "" : ", every analyte"}</div>
              {r.source && <div className="text-xs text-muted-foreground break-words">Source: {r.source}</div>}
              <label className={`flex items-center gap-2 text-xs ${canSetAside || a?.kept ? "" : "text-muted-foreground"}`}>
                <Checkbox checked={on} disabled={!canSetAside && !a?.kept}
                  onCheckedChange={(v) => setAside((s) => ({ ...s, [r.id]: { on: !!v, reason: s[r.id]?.reason ?? "", kept: !!s[r.id]?.kept && !!v } }))}
                  data-testid={`lab-rule-aside-${r.id}`} />
                Set aside for this study
              </label>
              {on && !a?.kept && (
                <Textarea rows={2} maxLength={1000} value={a?.reason ?? ""} placeholder={locked ? "Reason (required, printed on the study's PDF). Do not enter patient information." : "Reason (optional). Do not enter patient information."}
                  onChange={(e) => setAside((s) => ({ ...s, [r.id]: { on: true, reason: e.target.value, kept: false } }))} data-testid={`lab-rule-reason-${r.id}`} />
              )}
              {on && a?.kept && <p className="text-xs text-muted-foreground">Set aside when the study was saved{a.reason ? `: "${a.reason}"` : ""}.</p>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
