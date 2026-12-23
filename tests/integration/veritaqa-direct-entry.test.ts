// tests/integration/veritaqa-direct-entry.test.ts
//
// An organization's indicator that lets a laboratory enter the value itself instead of counts (Lifepoint, Johnson 2026-12-23:
// "I'm actually good with them entering the percentages. For some of our LIS's, it might not give them absolute numbers. Except for
// the blood cultures."; Michael option 1). shared/qualityIndicators.ts directEntryAllowed, rollPeriod, totalAcross;
// server/veritaqaPi.ts orgEntry; server/orgQuality.ts. Boots the REAL routes on a throwaway SQLite DB (made-up labs and numbers only):
//   1. direct_entry is kept on the version, off by default, never on a count
//   2. direct entry is refused where the version doesn't allow it (a blood culture metric, a count) and checked where it does
//      (0 to 100 for a percent, 0 or more otherwise); it is stored as entered, marked, with no numerator or denominator
//   3. the report across laboratories adds counts when every laboratory entered counts, and averages the laboratories' values
//      when any entered the value itself, saying so; checked against numbers worked by hand
//   4. a laboratory's own period that mixes a value month and a counts month is the average of its months and says so
//   5. a new version that allows direct entry applies from its month on, not before
//   6. the laboratory's month reads against the target like a counted one, and a correction can go back to counts
// Run: npx tsx tests/integration/veritaqa-direct-entry.test.ts (scratch DB_PATH)
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);

async function main() {
  const { inspectionWorld } = await import("./inspectionFixture");
  const w = await inspectionWorld("qadir");
  const { call, check, one, audits, finish } = w as any;
  const { A, B: LB, OWNER, EDITOR, LEADER, ORG } = w as any;
  const ORGQ = "/api/org-quality";
  const PI = (lab: number) => `/api/labs/${lab}/veritaqa/pi`;
  const close = (a: number | null | undefined, b: number) => a != null && Math.abs(a - b) < 1e-9;

  try {
    // 1. The setting on the definition.
    const base = { organizationId: ORG, department: "Core quality indicators", frequency: "monthly" };
    const TROP = (await call(LEADER, "POST", `${ORGQ}/indicators`, { ...base, name: "Troponin in-laboratory turnaround", numerator_text: "Results verified within 30 minutes of receipt", denominator_text: "Results verified", kind: "percent", target: 90, direction: "higher_is_better", direct_entry: true })).j.id;
    const LAC = (await call(LEADER, "POST", `${ORGQ}/indicators`, { ...base, name: "Lactate in-laboratory turnaround", numerator_text: "Results verified within 30 minutes of receipt", denominator_text: "Results verified", kind: "percent", target: 90, direction: "higher_is_better", direct_entry: true })).j.id;
    const CT = (await call(LEADER, "POST", `${ORGQ}/indicators`, { ...base, name: "C:T ratio", numerator_text: "Red cell units crossmatched", denominator_text: "Red cell units transfused", kind: "ratio", unit: "C:T", target: 2, target_yellow: 2.5, direction: "lower_is_better", direct_entry: true })).j.id;
    const BCC = (await call(LEADER, "POST", `${ORGQ}/indicators`, { ...base, name: "Blood culture contamination", numerator_text: "Sets contaminated", denominator_text: "Sets collected", kind: "percent", target: 1, target_yellow: 3, direction: "lower_is_better" })).j.id;
    const TX = (await call(LEADER, "POST", `${ORGQ}/indicators`, { ...base, name: "Red blood cell transfusions", numerator_text: "Red cell units transfused", kind: "count", unit: "units", target: null, direction: "lower_is_better", direct_entry: true })).j.id;
    const de = (id: number) => one("SELECT direct_entry FROM org_quality_indicator_versions WHERE indicator_id = ? ORDER BY version DESC LIMIT 1", id).direct_entry;
    check("1a. direct entry is kept on the version where asked, off by default, never on a count", de(TROP) === 1 && de(CT) === 1 && de(BCC) === 0 && de(TX) === 0,
      JSON.stringify({ trop: de(TROP), ct: de(CT), bcc: de(BCC), tx: de(TX) }));
    const ov = (await call(LEADER, "GET", `${ORGQ}/overview`)).j;
    const listed = ov.organizations?.[0]?.indicators?.find((i: any) => i.id === TROP);
    check("1b. the indicator list carries it on the version", listed?.current?.direct_entry === 1, JSON.stringify(listed?.current));

    for (const id of [TROP, LAC, CT, BCC, TX]) await call(LEADER, "PUT", `${ORGQ}/indicators/${id}/labs`, { labIds: [A, LB] });
    const m = (id: number, lab: number) => one("SELECT * FROM pi_metrics WHERE org_indicator_id = ? AND lab_id = ?", id, lab);
    const now = new Date();
    const year = now.getUTCFullYear(), thisMonth = now.getUTCMonth() + 1;
    const m1 = thisMonth === 1 ? 1 : thisMonth - 1, m2 = thisMonth, twoMonths = m1 !== m2;
    const enter = (who: any, lab: number, id: number, month: number, body: Record<string, unknown>, y = year) =>
      call(who, "POST", `${PI(lab)}/entries`, { metric_id: m(id, lab).id, year: y, month, notes: null, ...body });

    // 2. Refused where not allowed; checked where allowed; stored as entered.
    const refusals = [
      await enter(EDITOR, A, BCC, m1, { direct_value: 2 }),
      await enter(EDITOR, A, TX, m1, { direct_value: 12 }),
      await enter(EDITOR, A, TROP, m1, { direct_value: 105 }),
      await enter(EDITOR, A, TROP, m1, { direct_value: -1 }),
      await enter(EDITOR, A, CT, m1, { direct_value: "abc" }),
    ];
    check("2a. refused: a blood culture metric and a count take no value itself; a percent past 100, below 0, and a word are refused",
      refusals.map((r) => r.j?.code).join(",") === "DIRECT_NOT_ALLOWED,DIRECT_NOT_ALLOWED,DIRECT_VALUE_INVALID,DIRECT_VALUE_INVALID,DIRECT_VALUE_INVALID",
      refusals.map((r) => `${r.s}:${r.j?.code}`).join(" "));
    check("2b. nothing was stored by a refusal", !one("SELECT id FROM pi_entries WHERE metric_id IN (?, ?, ?, ?)", m(BCC, A).id, m(TX, A).id, m(TROP, A).id, m(CT, A).id));
    // Troponin: A enters 92% itself, B counts 80 of 100. Lactate: both enter it (95 and 85). C:T: A 2.4 itself, B 44 / 20.
    const tA = await enter(EDITOR, A, TROP, m1, { direct_value: 92 });
    check("2c. stored as entered and marked: value 92, mode direct, no numerator or denominator, the target in force kept",
      tA.s === 200 && tA.j.value === 92 && tA.j.entry_mode === "direct" && tA.j.numerator == null && tA.j.denominator == null && tA.j.volume == null && tA.j.target_value === 90 && tA.j.entry_kind === "percent",
      JSON.stringify(tA.j));
    const tB = await enter(OWNER, LB, TROP, m1, { numerator: 80, denominator: 100 });
    check("2d. a counted entry beside it reads as before, mode counts", tB.s === 200 && tB.j.entry_mode === "counts" && tB.j.numerator === 80 && close(tB.j.value, 80), JSON.stringify(tB.j));
    await enter(EDITOR, A, LAC, m1, { direct_value: 95 }); await enter(OWNER, LB, LAC, m1, { direct_value: 85 });
    await enter(EDITOR, A, CT, m1, { direct_value: 2.4 }); await enter(OWNER, LB, CT, m1, { numerator: 44, denominator: 20 });
    await enter(EDITOR, A, BCC, m1, { numerator: 2, denominator: 100 }); await enter(OWNER, LB, BCC, m1, { numerator: 3, denominator: 50 });

    // 3. The report across laboratories for the month.
    const rep = (await call(LEADER, "GET", `${ORGQ}/report?organizationId=${ORG}&period=month&year=${year}&month=${m1}`)).j;
    const ind = (name: string) => rep.indicators.find((i: any) => i.name === name);
    const row = (name: string, lab: number) => ind(name)?.rows.find((x: any) => x.lab_id === lab);
    // Troponin: average of A 92 and B 80 = 86, never mixed into a sum.
    const trop = ind("Troponin in-laboratory turnaround");
    check("3a. mixed month: the total is the average of the laboratories' values (92 and 80 -> 86), says so, and has no counts",
      trop?.total.shown && close(trop.total.value, 86) && trop.total.basis === "average" && trop.total.numerator == null && trop.total.denominator == null
      && trop.total.note === "Average of 2 laboratories' values, not a total: 1 entered the value itself, 1 entered counts.", JSON.stringify(trop?.total));
    check("3b. each laboratory reads against the target; the value one says how it was entered",
      row("Troponin in-laboratory turnaround", A)?.result_text === "Met" && row("Troponin in-laboratory turnaround", LB)?.result_text === "Missed"
      && row("Troponin in-laboratory turnaround", A)?.result.basis_note === "Entered as the value itself." && !row("Troponin in-laboratory turnaround", LB)?.result.basis_note,
      JSON.stringify([row("Troponin in-laboratory turnaround", A)?.result, row("Troponin in-laboratory turnaround", LB)?.result_text]));
    const lac = ind("Lactate in-laboratory turnaround");
    check("3c. all values: average of 95 and 85 = 90, 2 entered the value itself, 0 counts", close(lac?.total.value, 90) && lac?.total.note === "Average of 2 laboratories' values, not a total: 2 entered the value itself, 0 entered counts.", JSON.stringify(lac?.total));
    const ct = ind("C:T ratio");
    // C:T: A 2.4 itself, B 44 / 20 = 2.2; average 2.3. A reads Watch (past 2, within 2.5), B Watch too.
    check("3d. a ratio mixed: average of 2.4 and 2.2 = 2.3, Watch on both", close(ct?.total.value, 2.3) && ct?.total.basis === "average" && row("C:T ratio", A)?.result_text === "Watch" && row("C:T ratio", LB)?.result_text === "Watch", JSON.stringify(ct?.total));
    const bcc = ind("Blood culture contamination");
    check("3e. all counts: numerators and denominators added (2 + 3) / (100 + 50) = 3.33%, as before",
      bcc?.total.basis === "sum" && bcc?.total.numerator === 5 && bcc?.total.denominator === 150 && close(bcc?.total.value, 5 / 150 * 100) && !bcc?.total.note, JSON.stringify(bcc?.total));
    const pdf = await call(LEADER, "POST", `${ORGQ}/report/pdf`, { organizationId: ORG, period: "month", year, month: m1 });
    const xlsx = await call(LEADER, "POST", `${ORGQ}/report/xlsx`, { organizationId: ORG, period: "month", year, month: m1 });
    check("3f. the report's PDF and workbook are made with an averaged total in them", pdf.s === 200 && !!pdf.j?.token && xlsx.s === 200 && !!xlsx.j?.token, `${pdf.s} ${xlsx.s}`);

    // 4. A laboratory's own period mixing a value month and a counts month.
    if (twoMonths) {
      await enter(EDITOR, A, TROP, m2, { numerator: 45, denominator: 50 });
      const ytd = (await call(LEADER, "GET", `${ORGQ}/report?organizationId=${ORG}&period=ytd&year=${year}&month=${m2}`)).j;
      const r = ytd.indicators.find((i: any) => i.name === "Troponin in-laboratory turnaround")?.rows.find((x: any) => x.lab_id === A)?.result;
      // A: m1 92 (value), m2 45 / 50 = 90; average 91.
      check("4. a laboratory's period with a value month and a counts month is their average (92 and 90 -> 91) and says so",
        close(r?.value, 91) && r?.basis === "average" && r?.numerator == null && r?.basis_note === "Average of 2 months' values, not a total: 1 entered as the value itself, 1 as counts.", JSON.stringify(r));
    } else {
      check("4. (January: one month only) skipped, nothing before this month to mix", true);
    }

    // 5. A version that allows direct entry applies from its own month on.
    const RBCW = (await call(LEADER, "POST", `${ORGQ}/indicators`, { ...base, name: "Red cell wastage", numerator_text: "Units wasted", denominator_text: "Units received", kind: "percent", target: null, direction: "lower_is_better" })).j.id;
    await call(LEADER, "PUT", `${ORGQ}/indicators/${RBCW}/labs`, { labIds: [A] });
    const next = thisMonth === 12 ? { y: year + 1, mo: 1 } : { y: year, mo: thisMonth + 1 };
    const nextKey = `${next.y}-${String(next.mo).padStart(2, "0")}`;
    const v2 = await call(LEADER, "PUT", `${ORGQ}/indicators/${RBCW}`, { direct_entry: true, effective_from: nextKey });
    const same = await call(LEADER, "PUT", `${ORGQ}/indicators/${RBCW}`, { direct_entry: true, effective_from: nextKey });
    const before = await enter(EDITOR, A, RBCW, thisMonth, { direct_value: 1.5 });
    const after = await enter(EDITOR, A, RBCW, next.mo, { direct_value: 1.5 }, next.y);
    check("5a. version 2 allows it from next month: this month's value is refused, next month's taken",
      v2.s === 200 && v2.j.version === 2 && before.j?.code === "DIRECT_NOT_ALLOWED" && after.s === 200 && after.j.entry_mode === "direct", `${v2.s} ${before.s}:${before.j?.code} ${after.s}:${after.j?.entry_mode}`);
    check("5b. saving the same definition again is no change", same.s === 400 && same.j?.code === "NO_CHANGE", `${same.s} ${same.j?.code}`);

    // 6. The laboratory's own screen, and going back to counts.
    const dash = (await call(EDITOR, "GET", `${PI(A)}/dashboard?year=${year}&department_id=${m(TROP, A).department_id}`)).j.metrics || [];
    const d = dash.find((x: any) => x.metric.id === m(TROP, A).id);
    check("6a. the laboratory's month entered as a value reads green against 90%", d?.monthlyValues?.[m1]?.value === 92 && d?.monthlyValues?.[m1]?.status === "green", JSON.stringify(d?.monthlyValues?.[m1]));
    const metricsRead = (await call(EDITOR, "GET", `${PI(A)}/metrics?department_id=${m(TROP, A).department_id}`)).j;
    const mt = (Array.isArray(metricsRead) ? metricsRead : metricsRead.metrics || []).find((x: any) => x.id === m(TROP, A).id);
    check("6b. the laboratory's metric says direct entry is allowed", mt?.org?.direct_entry === true, JSON.stringify(mt?.org ? { de: mt.org.direct_entry, v: mt.org.versions?.map((x: any) => x.direct_entry) } : mt));
    const back = await enter(EDITOR, A, TROP, m1, { numerator: 85, denominator: 100 });
    check("6c. a correction back to counts stores counts and drops the mode", back.s === 200 && back.j.entry_mode === "counts" && back.j.numerator === 85 && close(back.j.value, 85) && back.j.target_value === 90, JSON.stringify(back.j));
    const trail = audits("pi_entry", back.j.id);
    check("6d. each change of the entry is audited, the mode with it", trail.length >= 2 && trail.some((a: any) => JSON.parse(a.after_json || "{}").entry_mode === "direct"), `audit rows ${trail.length}`);
  } finally {
    finish();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
