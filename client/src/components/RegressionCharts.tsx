// client/src/components/RegressionCharts.tsx
//
// B14e (2026-12-01): the results-page pieces for the regression choice. Every number comes from
// client/src/lib/calculations.ts (chosenRegression), the function the PDF reads too, so the screen and the report agree.
import { chosenRegression, type MethodCompResults } from "@/lib/calculations";
import { REGRESSION_CI_METHOD, REGRESSION_MODEL_LABEL } from "@shared/regressionModel";

const fmt = (v: number, d: number) => (Number.isFinite(v) ? v.toFixed(d) : "-");

/** Under the regression table: the model, how its intervals are worked out, the cusum test, and any comparison refused. */
export function RegressionModelNote({ results, compNames }: { results: MethodCompResults; compNames: string[] }) {
  if (!results.regressionModel) {
    return <p className="text-xs text-muted-foreground mt-2" data-testid="regression-model-note">Regression model: Deming.</p>;
  }
  const model = results.regressionModel;
  const label = REGRESSION_MODEL_LABEL[model];
  return (
    <div className="text-xs text-muted-foreground mt-2 space-y-1" data-testid="regression-model-note">
      <p><span className="font-medium text-foreground">Regression model: {label}</span>, chosen for this study. {REGRESSION_CI_METHOD[model]}{model !== "ols" ? " OLS is shown beside it for reference; its 95% intervals use t with n - 2 degrees of freedom." : ""}</p>
      {compNames.map((n) => {
        const c = chosenRegression(results, n);
        if (c.refused) return <p key={n} className="text-amber-700 dark:text-amber-400" data-testid="regression-refused">No {label} line for {n}: {c.refused}</p>;
        if (c.row && typeof c.row.cusumH === "number") {
          return <p key={n} data-testid="regression-cusum">{n}: cusum test for linearity H = {fmt(c.row.cusumH, 3)}, 5% critical value {fmt(c.row.cusumCritical5 ?? 1.36, 2)}; {c.row.linearityRejected5 ? "a departure from linearity is detected at the 5% level." : "no departure from linearity is detected at the 5% level."}</p>;
        }
        return null;
      })}
    </div>
  );
}

/** The chosen line's two ends across the primary's range, for a ReferenceLine segment on the correlation chart. */
export function chosenLineSegment(results: MethodCompResults, compName: string): { x: number; y: number }[] | null {
  if (!results.regressionModel) return null;
  const { row } = chosenRegression(results, compName);
  const xs = (results.levelResults || []).filter((r) => r.instruments?.[compName]).map((r) => r.referenceValue);
  if (!row || xs.length < 2) return null;
  const lo = Math.min(...xs), hi = Math.max(...xs);
  return [{ x: lo, y: row.intercept + row.slope * lo }, { x: hi, y: row.intercept + row.slope * hi }];
}
