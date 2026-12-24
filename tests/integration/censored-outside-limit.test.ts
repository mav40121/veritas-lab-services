// tests/integration/censored-outside-limit.test.ts
//
// Receipt for M1 (Michael 2026-12-23, option 1): in calibration verification and linearity (the combined Calibration
// Verification / Linearity + Correlation / Method Comparison study's calibration part included), a censored result that can't
// be within its level's limit ("<17" at 120 with ±4 mmol/L, ">500" at 300 with ±10%) fails that level whatever the censoring
// setting; one whose bound could still be within the limit follows the setting as before. Boots the REAL routes against a
// throwaway SQLite DB (DB_PATH from the runner) with made-up studies and proves:
//   1. the stored verdict (computeStudyStatus) and the results page's calculation (computeStudyResults) agree, case by case,
//      under every censoring setting, at the edges ("<116" at 116 to 124 can't be within; "<117" could)
//   2. the level carries the reason the screen and PDF print ("<17 cannot be within 116 to 124")
//   3. the boot recompute holds a saved study the rule judges differently (server/verdictRuleHold.ts) and leaves others alone
//   4. GET /api/admin/veritacheck/censored-limit-counts refuses without the secret and answers counts and lab ids only
//
// Run: rm -f .tmp-cens.db && DB_PATH=.tmp-cens.db JWT_SECRET=test-jwt-secret ADMIN_SECRET=test-admin-secret STRIPE_SECRET_KEY=sk_test_dummy STRIPE_WEBHOOK_SECRET=whsec_dummy npx tsx tests/integration/censored-outside-limit.test.ts
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}
const lt = (v: number) => ({ censored: true, censor_direction: "below", censor_value: v });
const gt = (v: number) => ({ censored: true, censor_direction: "above", censor_value: v });

async function main() {
  const { db } = await import("../../server/db");
  const { computeStudyStatus, recomputeAllStudyStatuses, registerRoutes } = await import("../../server/routes");
  const { computeStudyResults } = await import("../../client/src/lib/studyResults");
  const { heldForVerdictRuleDecision } = await import("../../server/verdictRuleHold");
  const sqlite = (db as any).$client;
  const POLICIES = ["exclude", "substitute_lld", "substitute_lld_half"] as const;

  // A made-up Sodium study, ±4 mmol/L, two analyzers at 120 / 130 / 140; `cell` replaces analyzer B's result at 120.
  const A = "Analyzer A", B = "Analyzer B";
  const calver = (cell: unknown, type = "cal_ver") => ({
    studyType: type, testName: "Sodium", instruments: JSON.stringify([A, B]), cliaAllowableError: 4, teaIsPercentage: 0, teaUnit: "mmol/L", cliaAbsoluteFloor: null,
    dataPoints: JSON.stringify([[120, 120, cell], [130, 131, 129], [140, 140, 141]].map(([e, a, b], i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [A]: a, [B]: b } }))),
  });
  // A made-up Glucose study, ±10% (no floor), at 100 / 300 / 500; `cell` replaces B at 300 (limit 270 to 330).
  const glucose = (cell: unknown) => ({
    studyType: "cal_ver", testName: "Glucose", instruments: JSON.stringify([A, B]), cliaAllowableError: 0.1, teaIsPercentage: 1, teaUnit: "%", cliaAbsoluteFloor: null,
    dataPoints: JSON.stringify([[100, 101, 99], [300, 302, cell], [500, 505, 498]].map(([e, a, b], i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [A]: a, [B]: b } }))),
  });
  const srv = (s: any, policy: string) => computeStudyStatus(s.studyType, s.dataPoints, s.instruments, s.cliaAllowableError, s.teaIsPercentage !== 0, s.cliaAbsoluteFloor, policy as any);
  const scr = (s: any, policy: string) => computeStudyResults({ ...s, censoringPolicy: policy } as any) as any;
  const pass = (r: any) => (r.overallPass ? "pass" : "fail");

  // ── 1: server and screen agree ──
  const cases: Array<[string, any, Record<string, "pass" | "fail">]> = [
    ["<17 at 120 ±4 (cannot be within 116 to 124)", calver(lt(17)), { exclude: "fail", substitute_lld: "fail", substitute_lld_half: "fail" }],
    ["<116 at 120 ±4 (the edge: below 116 cannot be within)", calver(lt(116)), { exclude: "fail", substitute_lld: "fail", substitute_lld_half: "fail" }],
    ["<117 at 120 ±4 (could be within: follows the setting)", calver(lt(117)), { exclude: "pass", substitute_lld: "pass", substitute_lld_half: "fail" }],
    [">118 at 120 ±4 (could be within: follows the setting)", calver(gt(118)), { exclude: "pass", substitute_lld: "pass", substitute_lld_half: "fail" }],
    [">124 at 120 ±4 (the edge: above 124 cannot be within)", calver(gt(124)), { exclude: "fail", substitute_lld: "fail", substitute_lld_half: "fail" }],
    [">500 at 300 ±10% (cannot be within 270 to 330)", glucose(gt(500)), { exclude: "fail", substitute_lld: "fail", substitute_lld_half: "fail" }],
    ["<280 at 300 ±10% (could be within: follows the setting)", glucose(lt(280)), { exclude: "pass", substitute_lld: "pass", substitute_lld_half: "fail" }],
    ["no censored result: unchanged", calver(121), { exclude: "pass", substitute_lld: "pass", substitute_lld_half: "pass" }],
  ];
  for (const [what, study, want] of cases) {
    for (const p of POLICIES) {
      const s = srv(study, p), c = pass(scr(study, p));
      check(`1. cal ver ${what}, ${p}: server ${want[p]}, screen ${want[p]}`, s === want[p] && c === want[p], `server ${s} screen ${c}`);
    }
  }
  // The combined study's calibration part, and its stored verdict.
  for (const p of POLICIES) {
    const st = calver(lt(17), "cal_ver_correlation");
    const r = scr(st, p);
    check(`1. combined study <17 at 120, ${p}: the calibration part fails on server and screen`, srv(st, p) === "fail" && r.calVer.overallPass === false && r.overallPass === false, JSON.stringify({ s: srv(st, p), cv: r.calVer.overallPass }));
  }
  // Linearity, units and percent.
  const lin = (rep: unknown, pct: boolean) => ({
    studyType: "linearity", testName: pct ? "Glucose" : "Sodium", instruments: JSON.stringify(["Analyzer A"]), cliaAllowableError: pct ? 0.1 : 4, teaIsPercentage: pct ? 1 : 0,
    teaUnit: pct ? "%" : "mmol/L", cliaAbsoluteFloor: null,
    dataPoints: JSON.stringify({ analyte: "x", units: "u", levels: [110, 130, 150, 170].map((a, i) => ({ name: `L${i + 1}`, assigned_value: a, replicates: i === 0 ? [a, rep, a + 0.5] : [a - 0.5, a, a + 0.5] })) }),
  });
  for (const p of POLICIES) {
    const u = lin(lt(17), false), pc = lin(gt(500), true), ok = lin(gt(111), false);
    check(`1. linearity units, <17 at 110 ±4, ${p}: fail on server and screen`, srv(u, p) === "fail" && pass(scr(u, p)) === "fail", `${srv(u, p)} ${pass(scr(u, p))}`);
    check(`1. linearity percent, >500 at 110 ±10%, ${p}: fail on server and screen`, srv(pc, p) === "fail" && pass(scr(pc, p)) === "fail", `${srv(pc, p)} ${pass(scr(pc, p))}`);
    // A replicate whose bound could be within: the rule doesn't touch it. Under exclude both drop it; under a substitute setting the
    // stored linearity verdict has always left censored replicates out while the screen substitutes them (before this change too,
    // reported to Michael, not changed here), so only exclude is compared.
    if (p === "exclude") check(`1. linearity units, >111 at 110 ±4 (could be within), exclude: server and screen agree (pass)`, srv(ok, p) === "pass" && pass(scr(ok, p)) === "pass", `${srv(ok, p)} ${pass(scr(ok, p))}`);
  }

  // ── 2: the reason the screen and PDF print ──
  const r = scr(calver(lt(17)), "exclude");
  const l1 = r.levelResults.find((x: any) => x.level === 1);
  check("2. the level holds the reason, with the analyzer", l1?.censoredReasons?.[0] === `<17 cannot be within 116 to 124 (${B})`, JSON.stringify(l1?.censoredReasons));
  check("2. the analyzer's cell reads <17 and Fail, counted in the total", l1?.instruments?.[B]?.censored === "<17" && l1.instruments[B].passFail === "Fail" && r.totalCount === 6 && r.passCount === 5, JSON.stringify({ cell: l1?.instruments?.[B], p: r.passCount, t: r.totalCount }));
  check("2. under exclude it stays out of the means and lines", l1?.instruments?.[B]?.inStats === false && l1.mean === 120, JSON.stringify({ mean: l1?.mean }));
  check("2. the summary says why", String(r.summary).includes("<17 cannot be within 116 to 124"), r.summary);
  const g = scr(glucose(gt(500)), "exclude").levelResults.find((x: any) => x.level === 2);
  check("2. >500 at 300 ±10%: \">500 cannot be within 270 to 330\"", g?.censoredReasons?.[0]?.startsWith(">500 cannot be within 270 to 330"), JSON.stringify(g?.censoredReasons));
  const lr = scr(lin(lt(17), false), "exclude").levels[0];
  check("2. linearity: the level reads fail with \"<17 cannot be within 106 to 114\"", lr.verdict === "fail" && lr.censoredReasons?.[0] === "<17 cannot be within 106 to 114", JSON.stringify(lr));

  // ── 3: the boot recompute holds the saved studies the rule judges differently ──
  const ins = sqlite.prepare(
    `INSERT INTO studies (user_id, lab_id, test_name, instrument, analyst, date, study_type, clia_allowable_error, tea_is_percentage, tea_unit, data_points, instruments, status, lifecycle_state, created_at, clia_preset_label, censoring_policy)
     VALUES (1, ?, ?, 'Made-up', 'made-up', '2026-12-23', ?, ?, ?, ?, ?, ?, ?, ?, '2026-12-23T00:00:00Z', 'Lab-defined', ?)`
  );
  sqlite.pragma("foreign_keys = OFF");
  const row = (lab: number, s: any, status: string, life = "draft_or_final", policy = "exclude") =>
    Number(ins.run(lab, s.testName, s.studyType, s.cliaAllowableError, s.teaIsPercentage, s.teaUnit, s.dataPoints, s.instruments, status, life === "final" ? "finalized" : "draft", policy).lastInsertRowid);
  const heldPass = row(951, calver(lt(17)), "pass", "final");              // saved PASS under exclude; the rule reads FAIL
  const heldLin = row(952, lin(lt(17), false), "pass");                     // a linearity study the same way
  const heldDraft = row(952, calver(lt(17), "cal_ver_correlation"), "draft");
  const freeRow = row(953, calver(gt(118)), "fail");                       // could be within: not held, recomputed as before
  sqlite.pragma("foreign_keys = ON");
  const status = (id: number) => (sqlite.prepare("SELECT status FROM studies WHERE id = ?").get(id) as any)?.status;
  check("3. held: a study with a censored result that can't be within", heldForVerdictRuleDecision({ studyType: "cal_ver", ...calver(lt(17)) } as any) === "censored_outside_limit");
  check("3. not held: one whose bound could be within, and one with no censored result",
    heldForVerdictRuleDecision(calver(gt(118)) as any) === null && heldForVerdictRuleDecision(calver(121) as any) === null);
  recomputeAllStudyStatuses();
  check("3. boot recompute leaves a held saved PASS as saved", status(heldPass) === "pass" && status(heldLin) === "pass" && status(heldDraft) === "draft", `${status(heldPass)} ${status(heldLin)} ${status(heldDraft)}`);
  check("3. boot recompute still recomputes a study the rule doesn't touch (fail -> pass)", status(freeRow) === "pass", status(freeRow));

  // ── 4: the counts read ──
  const app = express();
  app.use(express.json());
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const noSecret = await fetch(`${base}/api/admin/veritacheck/censored-limit-counts`);
  check("4. counts read refuses without the secret (403)", noSecret.status === 403, String(noSecret.status));
  const res = await fetch(`${base}/api/admin/veritacheck/censored-limit-counts`, { headers: { "x-admin-secret": process.env.ADMIN_SECRET! } });
  const j: any = await res.json();
  check("4. counts: 3 studies, 1 draft, 1 signed, 2 saved PASS that would read FAIL, 1 signed of them",
    j.studies === 3 && j.drafts === 1 && j.signed === 1 && j.savedPass === 2 && j.wouldChange === 2 && j.passToFail === 2 && j.signedWouldChange === 1, JSON.stringify(j));
  check("4. counts by type and setting", j.byType?.cal_ver === 1 && j.byType?.linearity === 1 && j.byType?.cal_ver_correlation === 1 && j.byPolicy?.exclude === 3, JSON.stringify({ t: j.byType, p: j.byPolicy }));
  check("4. counts by lab id: 951 one changing, 952 two with one draft", j.byLab?.["951"]?.wouldChange === 1 && j.byLab?.["952"]?.studies === 2 && j.byLab["952"].drafts === 1, JSON.stringify(j.byLab));
  const text = JSON.stringify(j);
  check("4. counts carry no study id, names or values", !text.includes(`"id"`) && !text.includes("made-up") && !text.includes("Sodium") && !text.includes("120"), text);
  server.close();

  console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
