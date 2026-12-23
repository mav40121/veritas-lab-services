// tests/integration/veritaqa-org-yellow-band.test.ts
//
// An organization's indicator with a yellow (watch) band, and the report across laboratories adding numerators and
// denominators for the core quality set's kinds (Michael 2026-12-22, Q117 = 1; shared/qualityIndicators.ts bandOf, rollPeriod,
// totalAcross; server/orgQuality.ts). Boots the REAL routes on a throwaway SQLite DB (made-up labs and numbers only):
//   1. a yellow band is taken beside the target, refused on the wrong side of it or with no target, and kept on its version
//   2. a laboratory's copy carries it (pi_metrics.benchmark_yellow) and each entry keeps the band in force (pi_entries.target_yellow)
//   3. the laboratory's status and the report read Watch between the target and the band, Met within the target, Missed past both
//   4. the report across two laboratories adds numerators and denominators for a percent, a ratio and a count, checked against
//      numbers added by hand, never an average of the laboratories' values
//   5. an indicator with no band reads Met or Missed as before
// Run: npx tsx tests/integration/veritaqa-org-yellow-band.test.ts (scratch DB_PATH)
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);

async function main() {
  const { inspectionWorld } = await import("./inspectionFixture");
  const w = await inspectionWorld("qayel");
  const { call, check, one, finish } = w;
  const { A, B: LB, OWNER, EDITOR, LEADER, ORG } = w as any;
  const ORGQ = "/api/org-quality";
  const PI = (lab: number) => `/api/labs/${lab}/veritaqa/pi`;
  const close = (a: number | null | undefined, b: number) => a != null && Math.abs(a - b) < 1e-9;

  try {
    // 1. The band on the definition.
    const base = { organizationId: ORG, department: "Core quality indicators", frequency: "monthly" };
    const bcc = { ...base, name: "Blood culture contamination", numerator_text: "Blood culture sets counted as contaminated", denominator_text: "Blood culture sets collected", kind: "percent", target: 1, target_yellow: 3, direction: "lower_is_better" };
    const bad = [
      await call(LEADER, "POST", `${ORGQ}/indicators`, { ...bcc, target_yellow: 0.5 }),
      await call(LEADER, "POST", `${ORGQ}/indicators`, { ...bcc, target: null }),
      await call(LEADER, "POST", `${ORGQ}/indicators`, { ...bcc, direction: "higher_is_better", target: 90, target_yellow: 95 }),
      await call(LEADER, "POST", `${ORGQ}/indicators`, { ...bcc, target_yellow: "abc" }),
    ];
    check("1a. a band on the wrong side of the target, with no target, or not a number is refused",
      bad.map((r) => r.j?.code).join(",") === "BAD_YELLOW,BAD_YELLOW,BAD_YELLOW,BAD_VALUE", bad.map((r) => `${r.s}:${r.j?.code}`).join(" "));
    const BCC = (await call(LEADER, "POST", `${ORGQ}/indicators`, bcc)).j.id;
    const CT = (await call(LEADER, "POST", `${ORGQ}/indicators`, { ...base, name: "C:T ratio", numerator_text: "Red cell units crossmatched", denominator_text: "Red cell units transfused", kind: "ratio", unit: "C:T", target: 2, target_yellow: 2.5, direction: "lower_is_better" })).j.id;
    const TX = (await call(LEADER, "POST", `${ORGQ}/indicators`, { ...base, name: "Red blood cell transfusions", numerator_text: "Red cell units transfused", kind: "count", unit: "units", target: null, direction: "lower_is_better" })).j.id;
    const TAT = (await call(LEADER, "POST", `${ORGQ}/indicators`, { ...base, name: "Troponin in-laboratory turnaround", numerator_text: "Results within 30 minutes", denominator_text: "Results", kind: "percent", target: 90, target_yellow: 85, direction: "higher_is_better" })).j.id;
    const NOBAND = (await call(LEADER, "POST", `${ORGQ}/indicators`, { ...base, name: "Lactate in-laboratory turnaround", numerator_text: "Results within 30 minutes", denominator_text: "Results", kind: "percent", target: 90, direction: "higher_is_better" })).j.id;
    check("1b. the band is kept on the version", one("SELECT target_yellow FROM org_quality_indicator_versions WHERE indicator_id = ? AND version = 1", BCC).target_yellow === 3
      && one("SELECT target_yellow FROM org_quality_indicator_versions WHERE indicator_id = ?", NOBAND).target_yellow == null && one("SELECT target_yellow FROM org_quality_indicator_versions WHERE indicator_id = ?", TAT).target_yellow === 85);

    // 2. Turned on in both laboratories.
    for (const id of [BCC, CT, TX, TAT, NOBAND]) await call(LEADER, "PUT", `${ORGQ}/indicators/${id}/labs`, { labIds: [A, LB] });
    const m = (id: number, lab: number) => one("SELECT * FROM pi_metrics WHERE org_indicator_id = ? AND lab_id = ?", id, lab);
    check("2a. each laboratory's copy carries the band", m(BCC, A).benchmark_green === 1 && m(BCC, A).benchmark_yellow === 3 && m(CT, LB).benchmark_yellow === 2.5 && m(NOBAND, A).benchmark_yellow == null);
    const year = Number(new Date().toISOString().slice(0, 4)), enter = (who: any, lab: number, id: number, month: number, numerator: number, denominator: number | null) =>
      call(who, "POST", `${PI(lab)}/entries`, { metric_id: m(id, lab).id, year, month, numerator, denominator, notes: null });
    const thisMonth = Number(new Date().toISOString().slice(5, 7));
    // Entered in the current month and the one before, so each is open (monthly) and under version 1.
    const m1 = thisMonth === 1 ? 1 : thisMonth - 1, m2 = thisMonth;
    // Laboratory A: contamination 2 of 100 (2%: Watch), then 1 of 100 (1%: Met). Laboratory B: 3 of 50 (6%: Missed), then 0 of 150.
    const eA1 = await enter(EDITOR, A, BCC, m1, 2, 100);
    await enter(EDITOR, A, BCC, m2, 1, 100);
    await enter(OWNER, LB, BCC, m1, 3, 50);
    await enter(OWNER, LB, BCC, m2, 0, 150);
    check("2b. an entry keeps the band in force", eA1.s === 200 && eA1.j.target_value === 1 && eA1.j.target_yellow === 3, JSON.stringify(eA1.j));
    // C:T: A 50/25 and 30/10; B 40/20 and 44/20.   Transfusions: A 25, 10; B 20, 20.
    await enter(EDITOR, A, CT, m1, 50, 25); await enter(EDITOR, A, CT, m2, 30, 10);
    await enter(OWNER, LB, CT, m1, 40, 20); await enter(OWNER, LB, CT, m2, 44, 20);
    await enter(EDITOR, A, TX, m1, 25, null); await enter(EDITOR, A, TX, m2, 10, null);
    await enter(OWNER, LB, TX, m1, 20, null); await enter(OWNER, LB, TX, m2, 20, null);
    // Troponin within 30 minutes: A 88 of 100 (Watch), B 80 of 100 (Missed). Lactate (no band): A 88 of 100 (Missed).
    await enter(EDITOR, A, TAT, m1, 88, 100); await enter(OWNER, LB, TAT, m1, 80, 100);
    await enter(EDITOR, A, NOBAND, m1, 88, 100);

    // 3. Watch on the laboratory's screen and in the report.
    const dash = (await call(EDITOR, "GET", `${PI(A)}/dashboard?year=${year}&department_id=${m(BCC, A).department_id}`)).j.metrics || [];
    const d = (id: number) => dash.find((x: any) => x.metric.id === m(id, A).id);
    check("3a. the laboratory's months read yellow between the target and the band, green within the target",
      d(BCC)?.monthlyValues?.[m1]?.status === "yellow" && (m1 === m2 || d(BCC)?.monthlyValues?.[m2]?.status === "green") && d(TAT)?.monthlyValues?.[m1]?.status === "yellow" && d(NOBAND)?.monthlyValues?.[m1]?.status === "red",
      JSON.stringify({ bcc: d(BCC)?.monthlyValues, tat: d(TAT)?.monthlyValues?.[m1], lac: d(NOBAND)?.monthlyValues?.[m1] }));
    const month = (await call(LEADER, "GET", `${ORGQ}/report?organizationId=${ORG}&period=month&year=${year}&month=${m1}`)).j;
    const ind = (r: any, name: string) => r.indicators.find((i: any) => i.name === name);
    const row = (r: any, name: string, lab: number) => ind(r, name)?.rows.find((x: any) => x.lab_id === lab);
    check("3b. the report reads Watch, Met and Missed by the band",
      row(month, "Blood culture contamination", A)?.result_text === "Watch" && row(month, "Blood culture contamination", LB)?.result_text === "Missed"
      && row(month, "Troponin in-laboratory turnaround", A)?.result_text === "Watch" && row(month, "Troponin in-laboratory turnaround", LB)?.result_text === "Missed",
      JSON.stringify(ind(month, "Blood culture contamination")?.rows.map((x: any) => x.result_text)));
    check("3c. the target's words carry the band", row(month, "Blood culture contamination", A)?.target_text === "At most 1%, Watch to 3%" && row(month, "C:T ratio", A)?.target_text === "At most 2 C:T, Watch to 2.5 C:T",
      `${row(month, "Blood culture contamination", A)?.target_text} | ${row(month, "C:T ratio", A)?.target_text}`);

    // 4. The year to date across both laboratories, against numbers added by hand.
    const ytd = (await call(LEADER, "GET", `${ORGQ}/report?organizationId=${ORG}&period=ytd&year=${year}&month=${m2}`)).j;
    const bccRows = ind(ytd, "Blood culture contamination");
    const twoMonths = m1 !== m2;
    // Contamination: A (2 + 1) / (100 + 100) = 1.5%; B (3 + 0) / (50 + 150) = 1.5%; both (2 + 1 + 3 + 0) / (100 + 100 + 50 + 150) = 6 / 400 = 1.5%.
    // The average of the four months' percents would be (2 + 1 + 6 + 0) / 4 = 2.25%.
    if (twoMonths) {
      check("4a. a percent: each laboratory and the total add numerators and denominators",
        close(row(ytd, "Blood culture contamination", A)?.result.value, 1.5) && row(ytd, "Blood culture contamination", A)?.result.numerator === 3 && row(ytd, "Blood culture contamination", A)?.result.denominator === 200
        && close(bccRows?.total.value, 6 / 400 * 100) && bccRows?.total.numerator === 6 && bccRows?.total.denominator === 400 && row(ytd, "Blood culture contamination", A)?.result_text === "Watch",
        JSON.stringify(bccRows?.total));
      // C:T: A (50 + 30) / (25 + 10) = 80 / 35 = 2.2857; B (40 + 44) / (20 + 20) = 84 / 40 = 2.1; total 164 / 75 = 2.1867.
      // The average of the laboratories' ratios would be (2.2857 + 2.1) / 2 = 2.1929.
      const ct = ind(ytd, "C:T ratio");
      check("4b. a ratio: 80/35 and 84/40, total 164/75, never the average of the ratios",
        close(row(ytd, "C:T ratio", A)?.result.value, 80 / 35) && close(row(ytd, "C:T ratio", LB)?.result.value, 84 / 40) && close(ct?.total.value, 164 / 75) && ct?.total.numerator === 164 && ct?.total.denominator === 75,
        JSON.stringify(ct?.total));
      // Transfusions: A 25 + 10 = 35; B 20 + 20 = 40; total 75.
      const tx = ind(ytd, "Red blood cell transfusions");
      check("4c. a count: 35 and 40, total 75", row(ytd, "Red blood cell transfusions", A)?.result.value === 35 && row(ytd, "Red blood cell transfusions", LB)?.result.value === 40 && tx?.total.value === 75 && tx?.total.denominator == null, JSON.stringify(tx?.total));
    } else {
      check("4. (January: one month only) the month's total adds numerators and denominators", bccRows?.total.numerator === 5 && bccRows?.total.denominator === 150, JSON.stringify(bccRows?.total));
    }

    // 5. No band: Met or Missed as before.
    check("5. an indicator with no band reads Missed, never Watch", row(month, "Lactate in-laboratory turnaround", A)?.result_text === "Missed" && row(month, "Lactate in-laboratory turnaround", A)?.target_text === "At least 90%");
  } finally {
    finish();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
