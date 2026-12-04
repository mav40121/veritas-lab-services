// client/src/components/LabRulesCard.tsx
//
// B26: the laboratory's own acceptance rules on the VeritaCheck results screen. The rules are the ones copied onto the study when it
// was saved (study.labRules, server/labAcceptanceRules.ts), each judged on the statistic as this screen calculates it
// (shared/labAcceptanceRules.ts evaluateLabRules): met or not met with the value, or set aside for this study with who and why.
// A study saved without rules shows nothing. The PDF prints the same rows after the director's review block.
import { CheckCircle2, XCircle, MinusCircle, ListChecks } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { labDayOf } from "@/lib/labDate";
import { evaluateLabRules, labRulesSentence, type RuleOutcome, type RulesEvaluation } from "@shared/labAcceptanceRules";

/** The rules a study was saved with, judged on its results; null when it has none. */
export function studyRulesEvaluation(study: any, results: any): RulesEvaluation | null {
  try { return evaluateLabRules(study?.labRules ?? null, results); } catch { return null; }
}

function Status({ o }: { o: RuleOutcome }) {
  if (o.met === null) return <span className="inline-flex items-center gap-1 text-muted-foreground font-semibold whitespace-nowrap"><MinusCircle size={13} />Set aside</span>;
  return o.met
    ? <span className="inline-flex items-center gap-1 text-green-700 dark:text-green-400 font-semibold whitespace-nowrap" data-testid="rule-met"><CheckCircle2 size={13} />Met</span>
    : <span className="inline-flex items-center gap-1 text-red-700 dark:text-red-400 font-semibold whitespace-nowrap" data-testid="rule-not-met"><XCircle size={13} />Not met</span>;
}

function Value({ o }: { o: RuleOutcome }) {
  if (!o.values.length) return <span className="text-muted-foreground">{o.valueText}</span>;
  return (
    <div className="space-y-0.5">
      {o.values.map((v, i) => (
        <div key={i} className="whitespace-nowrap">{v.label ? <span className="text-muted-foreground">{v.label}: </span> : null}<span className="font-mono">{v.text}</span></div>
      ))}
    </div>
  );
}

function SetAsideNote({ o }: { o: RuleOutcome }) {
  const s = o.rule.setAside;
  if (!s) return null;
  return (
    <p className="text-xs text-muted-foreground leading-relaxed">
      {o.rule.name} was set aside for this study{s.byName ? ` by ${s.byName}` : ""}{s.at ? ` on ${labDayOf(s.at)}` : ""}{s.locked ? ", with the laboratory's acceptance criteria locked" : ""}.{s.reason ? ` Reason: "${s.reason}"` : ""}
    </p>
  );
}

export function LabRulesCard({ study, results }: { study: any; results: any }) {
  const ev = studyRulesEvaluation(study, results);
  if (!ev || !ev.outcomes.length || !results || results.notEvaluable) return null;
  const sentence = labRulesSentence(ev, !!results.overallPass);
  return (
    <Card className="mb-6" data-testid="lab-rules-card">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2 flex-wrap">
          <ListChecks size={14} className="text-primary" />Laboratory acceptance rules
          <span className={`text-xs font-semibold rounded-full border px-2 py-0.5 ${ev.allMet ? "border-green-500/30 bg-green-500/10 text-green-700 dark:text-green-400" : "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-400"}`} data-testid="lab-rules-count">
            {ev.applied ? `${ev.metCount} of ${ev.applied} met` : "All set aside"}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {sentence && <p className="text-sm leading-relaxed" data-testid="lab-rules-sentence">{sentence}</p>}
        {/* Phone width: one card per rule. */}
        <div className="grid gap-2 sm:hidden">
          {ev.outcomes.map((o) => (
            <div key={o.rule.id} className="rounded-md border border-border p-3 text-sm space-y-1">
              <div className="flex items-start justify-between gap-2">
                <div className="font-semibold break-words min-w-0">{o.rule.name}</div>
                <Status o={o} />
              </div>
              <div className="text-xs text-muted-foreground break-words">{o.statisticText} {o.ruleText}{o.rule.analyte ? `, ${o.rule.analyte}` : ""}</div>
              <div className="text-xs"><Value o={o} /></div>
              {o.rule.source && <div className="text-xs text-muted-foreground break-words">Source: {o.rule.source}</div>}
            </div>
          ))}
        </div>
        <div className="hidden sm:block overflow-x-auto">
          <table className="w-full text-xs" data-testid="lab-rules-table">
            <thead>
              <tr className="border-b border-border text-left text-muted-foreground">
                <th className="py-1.5 pr-3 font-medium">Rule</th>
                <th className="py-1.5 pr-3 font-medium">Statistic</th>
                <th className="py-1.5 pr-3 font-medium">Acceptance</th>
                <th className="py-1.5 pr-3 font-medium">Value</th>
                <th className="py-1.5 pr-3 font-medium">Result</th>
                <th className="py-1.5 font-medium">Source</th>
              </tr>
            </thead>
            <tbody>
              {ev.outcomes.map((o) => (
                <tr key={o.rule.id} className="border-b border-border/40 align-top" data-testid={`lab-rule-row-${o.rule.id}`}>
                  <td className="py-1.5 pr-3 font-medium">{o.rule.name}{o.rule.analyte && <div className="text-muted-foreground font-normal">{o.rule.analyte}</div>}</td>
                  <td className="py-1.5 pr-3">{o.statisticText}</td>
                  <td className="py-1.5 pr-3 whitespace-nowrap">{o.ruleText}</td>
                  <td className="py-1.5 pr-3"><Value o={o} /></td>
                  <td className="py-1.5 pr-3"><Status o={o} /></td>
                  <td className="py-1.5 text-muted-foreground max-w-[220px] break-words">{o.rule.source || ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {ev.outcomes.map((o) => <SetAsideNote key={`aside-${o.rule.id}`} o={o} />)}
        <p className="text-xs text-muted-foreground">These are the rules in force when the study was saved. A later change to the laboratory's list doesn't change this study.</p>
      </CardContent>
    </Card>
  );
}
