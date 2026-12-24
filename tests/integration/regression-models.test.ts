// tests/integration/regression-models.test.ts
//
// B14e (2026-12-01): the regression model a Correlation / Method Comparison study (and Calibration Verification +
// Correlation) reports: ordinary least squares, Deming (the default, unchanged), weighted Deming or Passing-Bablok;
// residual plots for method comparison and linearity; a precision profile. Boots the REAL routes on a scratch SQLite
// file with made-up labs and people (tests/integration/inspectionFixture.ts). Proves:
//   0. the old gap: origin/main e71a8bfa reported Deming and OLS only, with no choice saved on the study
//   1. a study saved before the choice (no model) reads back through the lab-scoped GET and computes exactly what
//      origin/main computed (tests/integration/regressionModelFixture.ts); an edit that doesn't send a model keeps it so
//   2. a chosen model is saved, read back, recomputed by the shared calculation module, and changed by an edit; a draft
//      keeps it; an unknown model, or one on a study type without a regression, is stored as nothing
//   3. Passing-Bablok saved on Real Statistics' published example reads back with that page's printed line and limits
//   4. the choice locks when the study is signed (an edit is refused 409, the model stays) and an amendment keeps it;
//      Veritas support can't sign the study
//   5. another lab's owner, a view-only seat and a support login on the wrong lab are refused, and nothing changes
//   6. the report prints the model, how its intervals were worked out, the residual plots and the precision profile, all
//      after the director's review block, so page 1 keeps its signature; a study saved before still prints Deming
// Run: npm run test:regression-models
import { inspectionWorld } from "./inspectionFixture";
import { LEGACY_STUDIES } from "./regressionModelRows";
import { MAIN_E71A8BFA_RESULTS } from "./regressionModelFixture";

async function main() {
  const w = await inspectionWorld("b14e");
  const { sqlite, call, check, finish, A, X, OWNER, OTHER, VIEWER, SUPPORT } = w;
  const { computeStudyResults } = await import("../../client/src/lib/studyResults");
  const { weightedDemingRegression, chosenRegression } = await import("../../client/src/lib/calculations");
  const { buildMethodCompHTML, buildCalVerCorrelationHTML, buildPrecisionHTML, buildLinearityHTML } = await import("../../server/pdfReport");

  const stored = (id: number) => (sqlite.prepare("SELECT regression_model FROM studies WHERE id = ?").get(id) as any)?.regression_model ?? null;
  const save = async (who: any, lab: number, body: any) => call(who, "POST", `/api/labs/${lab}/studies`, { status: "completed", createdAt: new Date().toISOString(), ...body }, lab);
  const edit = async (who: any, lab: number, id: number, body: any) => call(who, "PUT", `/api/labs/${lab}/studies/${id}`, { status: "completed", createdAt: new Date().toISOString(), ...body }, lab);
  const readBack = async (lab: number, id: number) => (await call(OWNER, "GET", `/api/labs/${lab}/studies/${id}`, undefined, lab)).j;
  const strip = (s: any) => { const { regressionModel, ...rest } = s; return rest; };

  // ── 0. The old gap ──
  const mainKeys = Object.keys(MAIN_E71A8BFA_RESULTS.twoAnalyzers.regression);
  check("0. before: origin/main reported a Deming row and an OLS row and nothing else, with no model on the study",
    mainKeys.join("|") === "Analyzer B vs. Primary (Deming)|Analyzer B vs. Primary (OLS)" && !("regressionModel" in MAIN_E71A8BFA_RESULTS.twoAnalyzers), mainKeys.join("|"));

  // ── 1. Studies saved before the choice ──
  const legacyIds: Record<string, number> = {};
  for (const [k, s] of Object.entries(LEGACY_STUDIES)) {
    const r = await save(OWNER, A, s); // what a page from before sends: no regressionModel
    legacyIds[k] = Number(r.j?.id);
    const got = await readBack(A, legacyIds[k]);
    const now = computeStudyResults(got);
    check(`1a. ${k}: saved with no model, it reads back with none and computes exactly what origin/main e71a8bfa computed`,
      (r.s === 200 || r.s === 201) && stored(legacyIds[k]) === null && got.regressionModel === null && JSON.stringify(now) === JSON.stringify(MAIN_E71A8BFA_RESULTS[k]), `${r.s} ${r.text.slice(0, 200)}`);
  }
  {
    const id = legacyIds.twoAnalyzers;
    const e = await edit(OWNER, A, id, { ...strip(LEGACY_STUDIES.twoAnalyzers), testName: "Made-up Glucose renamed" });
    check("1b. an edit that sends no model leaves it as it was (none), and the numbers stay main's", e.s === 200 && stored(id) === null && JSON.stringify(computeStudyResults(await readBack(A, id))) === JSON.stringify(MAIN_E71A8BFA_RESULTS.twoAnalyzers), `${e.s}`);
  }

  // ── 2. A chosen model is saved, read back, recomputed and changed ──
  const base = LEGACY_STUDIES.twoAnalyzers;
  const wd = await save(OWNER, A, { ...base, regressionModel: "weighted_deming" });
  const wdId = Number(wd.j?.id);
  const wdRow = await readBack(A, wdId);
  const wdRes: any = computeStudyResults(wdRow);
  const xs = JSON.parse(base.dataPoints).map((d: any) => d.instrumentValues["Analyzer A"]), ys = JSON.parse(base.dataPoints).map((d: any) => d.instrumentValues["Analyzer B"]);
  const expectWd = weightedDemingRegression(xs, ys).fit!;
  const gotWd = chosenRegression(wdRes, "Analyzer B").row;
  check("2a. weighted Deming saves, reads back, and the results page's computation reports the calculation module's line",
    stored(wdId) === "weighted_deming" && wdRow.regressionModel === "weighted_deming" && wdRes.regressionModel === "weighted_deming"
      && gotWd?.slope === expectWd.slope && gotWd?.slopeLo === expectWd.slopeLo && gotWd?.interceptHi === expectWd.interceptHi && /jackknife/.test(gotWd?.ciMethod || ""), JSON.stringify(gotWd));
  check("2b. the verdict is the one the study had with Deming (the model changes the line, not the rule)",
    wdRes.overallPass === MAIN_E71A8BFA_RESULTS.twoAnalyzers.overallPass && wdRes.passCount === MAIN_E71A8BFA_RESULTS.twoAnalyzers.passCount && wdRow.status === (sqlite.prepare("SELECT status FROM studies WHERE id = ?").get(legacyIds.twoAnalyzers) as any).status);
  const ch = await edit(OWNER, A, wdId, { ...base, regressionModel: "ols" });
  check("2c. an edit changes the model", ch.s === 200 && stored(wdId) === "ols" && Object.keys((computeStudyResults(await readBack(A, wdId)) as any).regression).join("|") === "Analyzer B vs. Primary (OLS)");
  const junk = await edit(OWNER, A, wdId, { ...base, regressionModel: "made-up" });
  check("2d. an unknown model is stored as nothing (the study reads as Deming)", junk.s === 200 && stored(wdId) === null);
  const draft = await call(OWNER, "POST", `/api/labs/${A}/studies`, { testName: "Made-up draft", studyType: "method_comparison", status: "draft", instruments: base.instruments, dataPoints: base.dataPoints, regressionModel: "passing_bablok" }, A);
  check("2e. a draft keeps its model", (draft.s === 200 || draft.s === 201) && stored(Number(draft.j?.id)) === "passing_bablok", `${draft.s} ${draft.text.slice(0, 160)}`);
  const prec = await save(OWNER, A, { testName: "Made-up precision", instrument: "Analyzer A", analyst: "IT", date: "2026-11-30", studyType: "precision", cliaAllowableError: 0.05, instruments: JSON.stringify(["Analyzer A"]), dataPoints: JSON.stringify([{ level: 1, levelName: "L1", values: [5, 5.1, 4.9] }]), regressionModel: "passing_bablok" });
  check("2f. a model sent with a study type that has no regression is stored as nothing", (prec.s === 200 || prec.s === 201) && stored(Number(prec.j?.id)) === null, `${prec.s}`);
  const cvc = await save(OWNER, A, { ...LEGACY_STUDIES.calVerCorrelation, regressionModel: "weighted_deming" });
  const cvcRes: any = computeStudyResults(await readBack(A, Number(cvc.j?.id)));
  check("2g. Calibration Verification + Correlation saves the model and its correlation half reports that line",
    stored(Number(cvc.j?.id)) === "weighted_deming" && cvcRes.correlation?.regressionModel === "weighted_deming" && !!chosenRegression(cvcRes.correlation, "Analyzer B").row
      && JSON.stringify(cvcRes.calVer) === JSON.stringify(MAIN_E71A8BFA_RESULTS.calVerCorrelation.calVer));

  // ── 3. Passing-Bablok on NIST Dataplot's published example (PASSING BABLOK FIT, Program 1: data, line and 95% limits) ──
  const NIST_X = [7.0, 8.3, 10.5, 9.0, 5.1, 8.2, 10.2, 10.3];
  const NIST_Y = [7.9, 8.2, 9.6, 9.0, 6.5, 7.3, 10.2, 10.6];
  const rs = await save(OWNER, A, {
    testName: "Made-up NIST example", instrument: "Existing, New", analyst: "IT", date: "2026-11-30", studyType: "method_comparison",
    cliaAllowableError: 0.3, teaIsPercentage: 1, teaUnit: "%", instruments: JSON.stringify(["Existing", "New"]),
    dataPoints: JSON.stringify(NIST_X.map((x, i) => ({ level: i + 1, expectedValue: null, instrumentValues: { Existing: x, New: NIST_Y[i] } }))), regressionModel: "passing_bablok",
  });
  const rsId = Number(rs.j?.id);
  const rsRes: any = computeStudyResults(await readBack(A, rsId));
  const pb = chosenRegression(rsRes, "New").row;
  const near = (v: number | undefined, p: number, d: number) => typeof v === "number" && Math.abs(v - p) <= 0.5 * 10 ** -d + 1e-12;
  check("3. read back, it reports slope 0.80332 (0.55000 to 1.45000) and intercept 1.88811 (-4.19250 to 3.93750), as NIST Dataplot prints",
    stored(rsId) === "passing_bablok" && near(pb?.slope, 0.80332, 5) && near(pb?.slopeLo, 0.55, 5) && near(pb?.slopeHi, 1.45, 5)
      && near(pb?.intercept, 1.88811, 5) && near(pb?.interceptLo, -4.1925, 5) && near(pb?.interceptHi, 3.9375, 5), JSON.stringify(pb));

  // ── 4. The choice locks when the study is signed ──
  const sup = await call(SUPPORT, "POST", `/api/labs/${A}/studies/${rsId}/finalize`, { typed_name: "Vera Support", password: "x", decision: "accepted", acceptReason: "Made-up reason for the test: the director reviewed it." }, A);
  check("4a. Veritas support can't sign the study, so it can't lock a model in", sup.s === 403 && (sqlite.prepare("SELECT lifecycle_state FROM studies WHERE id = ?").get(rsId) as any).lifecycle_state !== "finalized", `${sup.s} ${sup.text.slice(0, 160)}`);
  sqlite.prepare("UPDATE studies SET lifecycle_state = 'finalized', finalized_at = ?, finalized_by_user_id = ? WHERE id = ?").run(new Date().toISOString(), OWNER.id, rsId);
  const locked = await edit(OWNER, A, rsId, { testName: "Made-up NIST example", studyType: "method_comparison", instruments: JSON.stringify(["Existing", "New"]), dataPoints: "[]", instrument: "Existing, New", analyst: "IT", date: "2026-11-30", cliaAllowableError: 0.3, regressionModel: "ols" });
  check("4b. signed: an edit to the model is refused (409) and the model stays", locked.s === 409 && stored(rsId) === "passing_bablok", `${locked.s}`);
  const amend = await call(OWNER, "POST", `/api/labs/${A}/studies/${rsId}/amend`, {}, A);
  check("4c. an amendment of the signed study carries its model over", amend.s === 200 && stored(Number(amend.j?.id)) === "passing_bablok", `${amend.s}`);

  // ── 5. Wrong lab, wrong role, support on another customer's lab ──
  const before = stored(legacyIds.percentWithFloor);
  const other = await edit(OTHER, A, legacyIds.percentWithFloor, { ...LEGACY_STUDIES.percentWithFloor, regressionModel: "passing_bablok" });
  const otherViaX = await edit(OTHER, X, legacyIds.percentWithFloor, { ...LEGACY_STUDIES.percentWithFloor, regressionModel: "passing_bablok" });
  const otherRead = await call(OTHER, "GET", `/api/labs/${A}/studies/${legacyIds.percentWithFloor}`, undefined, A);
  const otherPost = await save(OTHER, A, { ...base, regressionModel: "passing_bablok" });
  check("5a. another lab's owner can't read, edit or add a model to lab A's study (nor reach it through their own lab)",
    other.s === 403 && otherViaX.s === 404 && otherRead.s === 403 && otherPost.s === 403 && stored(legacyIds.percentWithFloor) === before, `${other.s} ${otherViaX.s} ${otherRead.s} ${otherPost.s}`);
  const viewerEdit = await edit(VIEWER, A, legacyIds.percentWithFloor, { ...LEGACY_STUDIES.percentWithFloor, regressionModel: "passing_bablok" });
  const viewerPost = await save(VIEWER, A, { ...base, regressionModel: "passing_bablok" });
  check("5b. a view-only seat can't save or change a model", viewerEdit.s === 403 && viewerPost.s === 403 && stored(legacyIds.percentWithFloor) === before, `${viewerEdit.s} ${viewerPost.s}`);
  sqlite.prepare("UPDATE labs SET vls_support_access = 0 WHERE id = ?").run(X);
  const xStudy = await save(OTHER, X, { ...base, regressionModel: "deming" });
  const supX = await edit(SUPPORT, X, Number(xStudy.j?.id), { ...base, regressionModel: "passing_bablok" });
  check("5c. a support login on a lab that hasn't let support in is refused, and the model stays", supX.s === 403 && stored(Number(xStudy.j?.id)) === "deming", `${supX.s}`);

  // ── 6. The report ──
  const pdfOf = (row: any) => { const s = row; const r: any = computeStudyResults(s); return { s, r }; };
  // The regression table's rows on the continuation page (owner's call 2026-12-01: Prop. Bias carries no pass or fail colour).
  const regRows = (html: string) => html.match(/<td>(?:Passing-Bablok|Weighted Deming|Deming|OLS)<\/td>[\s\S]*?<\/tr>/g) || [];
  {
    const { s, r } = pdfOf(await readBack(A, legacyIds.twoAnalyzers));
    const html = buildMethodCompHTML(s, r);
    const sig = html.indexOf("Laboratory Director or Designee Review");
    check("6a. a study saved before prints Deming as it did (narrative wording too), names the model, and adds its residual plot after the review block",
      html.includes("Deming Regression: Analyzer B vs. Analyzer A") && html.includes("Deming Slope") && html.includes("95% Confidence Intervals shown in parentheses (OLS only)")
        && html.includes("The Deming regression slope of") && html.includes("(ideal: 1.000) indicates") && !html.includes("95% confidence interval of")
        && html.includes("Regression model: Deming.") && !html.includes("Passing-Bablok") && sig > 0 && html.indexOf("Residuals from the Deming line") > sig);
  }
  {
    const { s, r } = pdfOf(await readBack(A, rsId));
    const html = buildMethodCompHTML(s, r);
    const sig = html.indexOf("Laboratory Director or Designee Review");
    check("6b. Passing-Bablok prints its name on page 1's key statistics, a narrative read from its 95% intervals, and its line, limits, rank method and cusum test after the review block",
      html.includes("Passing-Bablok Slope") && html.includes("Passing-Bablok Regression: New vs. Existing")
        && html.includes("The Passing-Bablok regression slope of 0.803 has a 95% confidence interval of 0.550 to 1.450, which includes 1.000, so no proportional difference between the methods is shown at the 95% level.")
        && html.includes("The intercept of 1.888 has a 95% confidence interval of") && html.includes("which includes 0, so no constant difference between the methods is shown at the 95% level.")
        && !html.includes("(ideal: 1.000)") && regRows(html).length === 2 && regRows(html).every((row) => !/class="text-right (pass|fail)"/.test(row))
        && html.includes("0.8033 (0.550-1.450)") && html.includes("Regression model: Passing-Bablok, chosen for this study") && html.includes("rank method")
        && html.includes("Cusum test for linearity") && sig > 0 && html.indexOf("Residuals from the Passing-Bablok line") > sig && html.indexOf("Regression model: Passing-Bablok") > sig);
  }
  {
    const s = { ...(await readBack(A, Number(cvc.j?.id))) };
    const html = buildCalVerCorrelationHTML(s, computeStudyResults(s) as any);
    check("6c. Calibration Verification + Correlation prints the chosen line, the jackknife note and the residual plots", html.includes("Weighted Deming Slope vs.") && html.includes("(Weighted Deming)") && html.includes("jackknife") && html.includes("Residuals from the Weighted Deming line"));
  }
  {
    const p3 = { testName: "Made-up precision", instrument: "Analyzer A", analyst: "IT", date: "2026-11-30", studyType: "precision", cliaAllowableError: 0.05, teaIsPercentage: 1, instruments: JSON.stringify(["Analyzer A"]),
      dataPoints: JSON.stringify([{ level: 1, levelName: "Low", values: [48, 50, 49, 51, 47] }, { level: 2, levelName: "High", values: [245, 251, 248, 252, 246] }]) } as any;
    const html = buildPrecisionHTML(p3, computeStudyResults(p3));
    const one = { ...p3, dataPoints: JSON.stringify([{ level: 1, levelName: "Low", values: [48, 50, 49, 51, 47] }]) };
    check("6d. a precision study with two levels prints the profile (CV and SD charts, the table, the CV limit 5.0%); one level prints none",
      html.includes("Precision Profile: CV by Concentration") && html.includes("Precision Profile: SD by Concentration") && html.includes("Laboratory limit: CV limit 5.0%")
        && html.indexOf("Laboratory Director or Designee Review") > 0 && html.indexOf("Precision Profile") > html.indexOf("Laboratory Director or Designee Review") && !buildPrecisionHTML(one, computeStudyResults(one)).includes("Precision Profile"));
  }
  {
    const lin = { testName: "Made-up linearity", instrument: "Analyzer A", analyst: "IT", date: "2026-11-30", studyType: "linearity", cliaAllowableError: 0.1, teaIsPercentage: 1, instruments: JSON.stringify(["Analyzer A"]),
      dataPoints: JSON.stringify({ analyte: "Made-up", units: "mg/dL", levels: [10, 50, 100, 200, 300].map((a, i) => ({ name: `L${i + 1}`, assigned_value: a, replicates: [a * 1.01, a * 0.99 + 0.5] })) }) } as any;
    const html = buildLinearityHTML(lin, computeStudyResults(lin));
    check("6e. linearity prints its residual plot on the per-level page", html.includes("Residuals from the fitted line") && html.indexOf("Residuals from the fitted line") > html.indexOf("Per-Level Linearity Results"));
  }
  {
    const s = await readBack(A, rsId);
    const pdf = await call(OWNER, "POST", "/api/generate-pdf", { study: s, results: computeStudyResults(s) }, A);
    const got = pdf.j?.token ? await call(OWNER, "GET", `/api/pdf/${pdf.j.token}`) : null;
    check("6f. the PDF route renders the Passing-Bablok study", pdf.s === 200 && !!got && got.s === 200 && got.buf.subarray(0, 4).toString() === "%PDF", `${pdf.s} ${pdf.text.slice(0, 160)}`);
  }

  finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
