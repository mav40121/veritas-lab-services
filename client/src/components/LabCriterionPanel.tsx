// client/src/components/LabCriterionPanel.tsx
//
// B14a: the laboratory's acceptance criterion on the VeritaCheck study form. It asks the server which analyte on the lab's list
// this study is (GET /api/labs/:labId/veritacheck/acceptance-criteria/for-study: VeritaCheck's own analyte matching on the test
// name, with the picked preset), shows the laboratory's value for the limit this study type uses, and:
//   - unlocked: a new study starts from a value the laboratory set (a CLIA default is what the picker already gives); the person
//     changes it as they always could;
//   - locked: a new study takes the laboratory's value, CLIA default included. The lab's owner or an admin may choose another
//     one and must give the reason, which is saved with the study and printed on its PDF; anyone else is put back on the
//     laboratory's value.
// Editing a saved study never moves its criterion: the panel only offers the laboratory's value. The server checks every save
// the same way (server/labAcceptanceCriteria.ts criterionGate), so this screen is a convenience, not the guard.
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Lock, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useLabRoute } from "@/hooks/useLabRoute";
import { CLIA_PRESETS } from "@shared/cliaPresets";
import { LAB_DEFINED_LABEL, limitKindFor, num, sameAsLabValue, type LabValue, type SubmittedValue } from "@shared/labAcceptanceCriteria";
import type { SavedCriterion } from "@/lib/studyFormPayload";

interface ForStudy {
  locked: boolean; can_override: boolean; limit: string | null; limit_name: string | null;
  analyte: string | null; preset_label: string | null; from_laboratory: boolean; value: LabValue | null;
}
export type LabCriterionApply = { presetIndex: number } | { saved: SavedCriterion };
interface Props {
  labId: number | null;
  isEditing: boolean;
  studyType: string;
  assayType: string;
  testName: string;
  /** The preset the picker is on (kept while it holds a laboratory value). */
  presetLabel: string | null;
  /** The list analyte a saved study was checked against. */
  savedAnalyte: string | null;
  criterion: { cliaValue: number; teaIsPercentage: boolean; teaUnit: string; cliaAbsoluteFloor: number | null; cliaAbsoluteUnit: string | null };
  loqCvPct: number;
  agreement: number;
  onApplyCriterion: (a: LabCriterionApply) => void;
  onApplyLoq: (pct: number) => void;
  onApplyAgreement: (fraction: number) => void;
  /** What the save sends with the study: the list analyte, and the reason when the owner or an admin sets the lock aside. */
  onBodyChange: (extra: Record<string, unknown>) => void;
}

export function LabCriterionPanel(p: Props) {
  const labRoute = useLabRoute();
  const limit = limitKindFor(p.studyType, p.assayType);
  // The test name settles before the server is asked.
  const [name, setName] = useState(p.testName);
  useEffect(() => { const t = setTimeout(() => setName(p.testName), 400); return () => clearTimeout(t); }, [p.testName]);
  const params = new URLSearchParams({ testName: name.trim(), presetLabel: p.presetLabel ?? "", studyType: p.studyType, assayType: p.assayType, analyte: p.savedAnalyte ?? "" });
  const url = p.labId && limit ? `/api/labs/${p.labId}/veritacheck/acceptance-criteria/for-study?${params.toString()}` : null;
  const { data } = useQuery<ForStudy>({ queryKey: [url], enabled: !!url, staleTime: 0 });
  const value = data?.value ?? null;

  const current: SubmittedValue | null = limit === "loq" ? { kind: "threshold", fraction: p.loqCvPct / 100 }
    : limit === "agreement" ? { kind: "threshold", fraction: p.agreement }
    : limit ? { kind: "criterion", criterion: { value: p.criterion.cliaValue, isPercentage: p.criterion.teaIsPercentage, unit: p.criterion.teaUnit, absoluteFloor: p.criterion.cliaAbsoluteFloor, absoluteUnit: p.criterion.cliaAbsoluteUnit } }
    : null;
  const matches = !!value && sameAsLabValue(value, current);
  const locked = !!data?.locked;
  const canOverride = !!data?.can_override;

  const apply = () => {
    if (!value) return;
    if (value.kind === "threshold") {
      if (value.limit === "loq") p.onApplyLoq(Number(num(value.fraction * 100)));
      else p.onApplyAgreement(value.fraction);
      return;
    }
    const c = value.criterion;
    const idx = value.cliaDefault && data?.preset_label ? CLIA_PRESETS.findIndex((x) => x.label === data.preset_label) : -1;
    if (idx >= 0) return p.onApplyCriterion({ presetIndex: idx });
    p.onApplyCriterion({ saved: {
      value: c.value, isPercentage: c.isPercentage, unit: c.unit ?? (c.isPercentage ? "%" : null),
      absoluteFloor: c.absoluteFloor, absoluteUnit: c.absoluteUnit, label: value.cliaDefault ? (data?.preset_label ?? LAB_DEFINED_LABEL) : LAB_DEFINED_LABEL,
    } });
  };

  // A new study takes the laboratory's value once per analyte (unlocked: only a value the laboratory set). Locked, someone who
  // can't set it aside is put back on it whenever the value moves; a few tries at most, so nothing can loop.
  const resolutionKey = useMemo(() => (data?.analyte && value ? `${data.analyte}|${JSON.stringify(value)}` : ""), [data?.analyte, value]);
  const appliedFor = useRef("");
  const tries = useRef<Record<string, number>>({});
  useEffect(() => {
    if (p.isEditing || !value || !resolutionKey) return;
    if (!locked && !data?.from_laboratory) return;
    if (matches) { appliedFor.current = resolutionKey; return; }
    const snapBack = locked && !canOverride;
    if (appliedFor.current === resolutionKey && !snapBack) return;
    const n = (tries.current[resolutionKey] ?? 0) + 1;
    if (n > 3) return;
    tries.current[resolutionKey] = n;
    appliedFor.current = resolutionKey;
    apply();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolutionKey, matches, locked, canOverride, p.isEditing]);

  const [reason, setReason] = useState("");
  const needsReason = locked && canOverride && !!value && !matches;
  useEffect(() => {
    const extra: Record<string, unknown> = {};
    if (data?.analyte && value) extra.labCriterionAnalyte = data.analyte;
    if (needsReason && reason.trim()) extra.criterionOverrideReason = reason.trim();
    p.onBodyChange(extra);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.analyte, value, needsReason, reason]);

  // Unlocked, an analyte the laboratory never changed is the picker's own CLIA preset: nothing to show, as before this list.
  if (!limit || !data || (!locked && !data.from_laboratory)) return null;
  const listLink = <Link href={labRoute("/veritacheck/acceptance-criteria")} className="underline underline-offset-2 hover:text-primary">acceptance criteria</Link>;
  if (!value) {
    if (!locked) return null;
    return (
      <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground flex gap-2" data-testid="lab-criterion-none">
        <Lock size={13} className="mt-0.5 shrink-0" />
        <span>
          {data.analyte
            ? `The laboratory's ${data.limit_name} for ${data.analyte} isn't set, so this study's value is chosen here.`
            : "No analyte on the laboratory's list matches this test. Pick the analyte in the list below, or set it on the laboratory's "}
          {!data.analyte && listLink}{!data.analyte && "."}
        </span>
      </div>
    );
  }
  const tone = locked ? "border-primary/40 bg-primary/5" : "border-border bg-muted/40";
  return (
    <div className={`rounded-md border ${tone} px-3 py-2.5 text-sm space-y-2`} data-testid="lab-criterion-panel">
      <div className="flex gap-2">
        {locked ? <Lock size={14} className="mt-0.5 shrink-0 text-primary" /> : <Info size={14} className="mt-0.5 shrink-0 text-muted-foreground" />}
        <div className="min-w-0">
          <div className="font-medium break-words" data-testid="lab-criterion-value">
            Laboratory {data.limit_name} for {data.analyte}: {value.text}
            <span className="text-xs font-normal text-muted-foreground"> ({value.cliaDefault ? "CLIA default" : "laboratory value"})</span>
          </div>
          <p className="text-xs text-muted-foreground leading-relaxed">
            {locked ? "The laboratory's acceptance criteria are locked. " : ""}
            {matches ? "This study uses it." : p.isEditing
              ? "This study keeps the value it was saved with."
              : locked && !canOverride ? "This study takes it." : "This study uses a different value."}
            {" "}See the laboratory's {listLink}.
          </p>
        </div>
      </div>
      {!matches && (p.isEditing || !locked || canOverride) && (
        <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={apply} data-testid="lab-criterion-use">Use the laboratory's value</Button>
      )}
      {p.isEditing && locked && !canOverride && !matches && (
        <p className="text-xs text-muted-foreground">Locked: the criterion can be changed only to the laboratory's value. The lab's owner or an admin can choose another.</p>
      )}
      {needsReason && (
        <div className="space-y-1">
          <label htmlFor="criterion-override-reason" className="text-xs font-medium">Reason for a different value (required, printed on the study's PDF)</label>
          <Textarea id="criterion-override-reason" rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)}
            placeholder="Why this study uses a different value. Do not enter patient information." data-testid="criterion-override-reason" />
        </div>
      )}
    </div>
  );
}
