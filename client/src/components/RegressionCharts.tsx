// client/src/components/RegressionCharts.tsx
//
// B14e (2026-12-01): the results-page pieces for the regression choice, residual plots and the precision profile. Every
// number comes from client/src/lib/calculations.ts (chosenRegression, methodCompResidualPoints, linearityResidualPoints,
// precisionProfile), the functions the PDF reads too, so the screen and the report draw the same thing.
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ScatterChart, Scatter, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, ResponsiveContainer } from "recharts";
import { chosenRegression, precisionProfile, type MethodCompResults, type PrecisionResults } from "@/lib/calculations";
import { REGRESSION_CI_METHOD, REGRESSION_MODEL_LABEL } from "@shared/regressionModel";

const fmt = (v: number, d: number) => (Number.isFinite(v) ? v.toFixed(d) : "-");
// Axis ticks with as few decimals as the values' size needs, so they fit a phone.
const tickDigits = (values: number[]) => { const m = Math.max(...values.map((v) => Math.abs(v))); return m >= 100 ? 0 : m >= 10 ? 1 : 2; };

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

/** Residuals (difference from the fitted line) against concentration, with the zero line. */
export function ResidualPlotCard({ title, points, xLabel, color, testId }: { title: string; points: { x: number; residual: number }[] | null; xLabel: string; color: string; testId?: string }) {
  if (!points || !points.length) return null;
  const span = Math.max(...points.map((p) => Math.abs(p.residual))) * 1.25 || 1;
  const yd = tickDigits([span]), xd = tickDigits(points.map((p) => p.x));
  return (
    <Card data-testid={testId}>
      <CardHeader className="pb-2"><CardTitle className="text-sm">{title}</CardTitle></CardHeader>
      <CardContent>
        <ResponsiveContainer width="100%" height={220}>
          <ScatterChart margin={{ top: 10, right: 20, bottom: 20, left: 10 }}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis dataKey="x" name={xLabel} type="number" domain={["auto", "auto"]} tickFormatter={(v: number) => fmt(v, xd)} label={{ value: xLabel, position: "insideBottom", offset: -10, fontSize: 10 }} />
            <YAxis dataKey="residual" name="Residual" type="number" domain={[-span, span]} ticks={[-span, -span / 2, 0, span / 2, span]} tickFormatter={(v: number) => fmt(v, yd)} label={{ value: "Residual", angle: -90, position: "insideLeft", fontSize: 10 }} />
            <Tooltip formatter={(v: number) => fmt(Number(v), 3)} cursor={{ strokeDasharray: "3 3" }} />
            <ReferenceLine y={0} stroke="#888" />
            <Scatter name="Residual" data={points} fill={color} />
          </ScatterChart>
        </ResponsiveContainer>
      </CardContent>
    </Card>
  );
}

/** A precision study with more than one level: CV and SD against concentration, the laboratory's limit, and the table. */
export function PrecisionProfileCard({ results }: { results: PrecisionResults }) {
  const profile = precisionProfile(results);
  if (!profile) return null;
  const unit = profile.unit ? ` ${profile.unit}` : "";
  const chart = (metric: "cv" | "sd") => {
    const limit = metric === "cv" ? profile.cvLimit : profile.sdLimit;
    const data = profile.rows.map((r) => ({ mean: r.mean, value: metric === "cv" ? r.cv : r.sd }));
    const top = Math.max(...data.map((d) => d.value), limit ?? 0) * 1.2 || 1;
    return (
      <div>
        <div className="text-xs font-medium mb-1">{metric === "cv" ? "CV (%) by concentration" : `SD${profile.unit ? ` (${profile.unit})` : ""} by concentration`}</div>
        <ResponsiveContainer width="100%" height={220}>
          <LineChart data={data} margin={{ top: 10, right: 20, bottom: 20, left: 10 }}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis dataKey="mean" type="number" domain={["auto", "auto"]} tickFormatter={(v: number) => fmt(v, tickDigits(data.map((d) => d.mean)))} label={{ value: `Mean${unit}`, position: "insideBottom", offset: -10, fontSize: 10 }} />
            <YAxis type="number" domain={[0, top]} tickFormatter={(v: number) => fmt(v, metric === "cv" ? 1 : 2)} label={{ value: metric === "cv" ? "CV (%)" : "SD", angle: -90, position: "insideLeft", fontSize: 10 }} />
            <Tooltip formatter={(v: number) => fmt(Number(v), metric === "cv" ? 2 : 3)} labelFormatter={(v: number) => `Mean ${fmt(Number(v), 3)}`} />
            {limit != null && <ReferenceLine y={limit} stroke="#ef4444" strokeDasharray="4 2" label={{ value: `Limit ${metric === "cv" ? `${fmt(limit, 1)}%` : fmt(limit, 3)}`, fontSize: 9, fill: "#ef4444", position: "insideTopRight" }} />}
            <Line type="linear" dataKey="value" name={metric === "cv" ? "CV" : "SD"} stroke="#4f9ef5" strokeWidth={2} dot={{ r: 4, fill: "#4f9ef5" }} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
    );
  };
  return (
    <Card className="mb-6" data-testid="precision-profile">
      <CardHeader className="pb-2"><CardTitle className="text-sm">Precision Profile</CardTitle></CardHeader>
      <CardContent>
        <div className="grid sm:grid-cols-2 gap-5 mb-4">
          {chart("cv")}
          {chart("sd")}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-border">
                <th className="text-left py-2 pr-3 text-muted-foreground font-medium">Level</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">N</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Mean</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">SD</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">CV%</th>
                <th className="text-right py-2 pr-3 text-muted-foreground font-medium">Pass?</th>
              </tr>
            </thead>
            <tbody>
              {profile.rows.map((r, i) => (
                <tr key={i} className="border-b border-border/40">
                  <td className="py-2 pr-3">{r.levelName}</td>
                  <td className="text-right py-2 pr-3 font-mono">{r.n}</td>
                  <td className="text-right py-2 pr-3 font-mono">{fmt(r.mean, 3)}</td>
                  <td className="text-right py-2 pr-3 font-mono">{fmt(r.sd, 3)}</td>
                  <td className="text-right py-2 pr-3 font-mono">{fmt(r.cv, 2)}%</td>
                  <td className="text-right py-2 pr-3"><span className={r.passFail === "Pass" ? "pass-badge" : "fail-badge"}>{r.passFail}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground mt-2">
          Levels in order of concentration.{" "}
          {profile.cvLimit != null || profile.sdLimit != null
            ? <>Laboratory limit: {[profile.cvLimit != null ? `CV ${fmt(profile.cvLimit, 1)}%` : "", profile.sdLimit != null ? `SD ${fmt(profile.sdLimit, 3)}${unit} (2 SD within ${fmt(profile.sdLimit * 2, 3)}${unit})` : ""].filter(Boolean).join("; ")}.{profile.cvLimit != null && profile.sdLimit != null ? " A level meets the criterion when its CV is within the CV limit or its SD is within the SD limit." : ""}</>
            : "No laboratory limit is drawn: the study has none in these terms."}
        </p>
      </CardContent>
    </Card>
  );
}
