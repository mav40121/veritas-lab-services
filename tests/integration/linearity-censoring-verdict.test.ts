// tests/integration/linearity-censoring-verdict.test.ts
//
// Receipt for Michael's 2026-12-23 decision (option 1): the saved verdict of a calibration verification / linearity study (and the
// combined study's calibration part) follows the study's censoring setting exactly as the results screen does (substitute uses the
// bound, half of it, exclude drops it), one rule (shared/linearityVerdict.ts) for computeStudyStatus, the screen and the PDF, M1's
// can't-pass rule first. Saved studies keep their stored verdicts until Michael decides. Boots the REAL routes on a throwaway DB
// with made-up studies and proves:
//   1. computeStudyStatus and computeStudyResults agree, case by case, under every censoring setting (linearity, percent and units
//      criteria, M1 first; calibration verification and the combined study)
//   2. the reading from before (every censored replicate dropped) is kept only to hold the rows the two judge differently
//   3. the boot recompute reads each study's own setting (it read none: every study was judged under Exclude) and holds the
//      rows whose verdict that changes; other rows are recomputed as before
//   4. a PUT that sends no censoring setting is judged under the one on file
//   5. GET /api/admin/veritacheck/censoring-setting-counts refuses without the secret and answers counts and lab ids only
//
// Run: rm -f .tmp-lincens.db && DB_PATH=.tmp-lincens.db JWT_SECRET=test-jwt-secret ADMIN_SECRET=test-admin-secret STRIPE_SECRET_KEY=sk_test_dummy STRIPE_WEBHOOK_SECRET=whsec_dummy npx tsx tests/integration/linearity-censoring-verdict.test.ts
import http from "node:http";
import express from "express";
import { randomUUID } from "node:crypto";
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
  const { computeStudyStatus, recomputeAllStudyStatuses, registerRoutes, censoringSettingBootChanges } = await import("../../server/routes");
  const { computeStudyResults } = await import("../../client/src/lib/studyResults");
  const { heldForVerdictRuleDecision, linearityStatusBeforeCensoringRule } = await import("../../server/verdictRuleHold");
  const sqlite = (db as any).$client;
  const POLICIES = ["exclude", "substitute_lld", "substitute_lld_half"] as const;

  // Made-up linearity studies. Percent: ±10% at 50 / 100 / 150. Units: Sodium ±4 mmol/L at 120 / 130 / 140.
  const lin = (l1: unknown[], opts: { pct?: boolean; extraLevel?: boolean } = {}) => {
    const pct = opts.pct !== false;
    const levels = pct
      ? [{ name: "L1", assigned_value: 50, replicates: l1 }, { name: "L2", assigned_value: 100, replicates: [100, 101, 99] }, { name: "L3", assigned_value: 150, replicates: [150, 149, 151] }]
      : [{ name: "L1", assigned_value: 120, replicates: l1 }, { name: "L2", assigned_value: 130, replicates: [130, 131, 129] }, { name: "L3", assigned_value: 140, replicates: [140, 139, 141] }];
    if (opts.extraLevel) levels.unshift({ name: "L0", assigned_value: 0, replicates: [3, 4, 2] });
    return {
      studyType: "linearity", testName: pct ? "Glucose" : "Sodium", instruments: JSON.stringify(["Made-up Analyzer"]),
      cliaAllowableError: pct ? 0.1 : 4, teaIsPercentage: pct ? 1 : 0, teaUnit: pct ? "%" : "mmol/L", cliaAbsoluteFloor: null,
      dataPoints: JSON.stringify({ analyte: pct ? "Glucose" : "Sodium", units: pct ? "mg/dL" : "mmol/L", levels }),
    };
  };
  const A = "Analyzer A", B = "Analyzer B";
  const calver = (cell: unknown, type = "cal_ver") => ({
    studyType: type, testName: "Sodium", instruments: JSON.stringify([A, B]), cliaAllowableError: 4, teaIsPercentage: 0, teaUnit: "mmol/L", cliaAbsoluteFloor: null,
    dataPoints: JSON.stringify([[120, 120, cell], [130, 131, 129], [140, 140, 141]].map(([e, a, b], i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [A]: a, [B]: b } }))),
  });
  const srv = (s: any, policy: string) => computeStudyStatus(s.studyType, s.dataPoints, s.instruments, s.cliaAllowableError, s.teaIsPercentage !== 0, s.cliaAbsoluteFloor, policy as any);
  const scr = (s: any, policy: string) => ((computeStudyResults({ ...s, censoringPolicy: policy } as any) as any).overallPass ? "pass" : "fail");

  // ── 1: server and screen agree under every setting ──
  const cases: Array<[string, any, Record<string, "pass" | "fail"> | null]> = [
    ["linearity ±10%: L1 <48, <48, 50 (could be within 45 to 55)", lin([lt(48), lt(48), 50]), { exclude: "pass", substitute_lld: "pass", substitute_lld_half: "fail" }],
    ["linearity ±10%: L1 <40 (cannot be within 45 to 55: M1 first)", lin([lt(40), 50, 51]), { exclude: "fail", substitute_lld: "fail", substitute_lld_half: "fail" }],
    ["linearity ±4 mmol/L: L1 119, 121, >118 (could be within 116 to 124)", lin([119, 121, gt(118)], { pct: false }), { exclude: "pass", substitute_lld: "pass", substitute_lld_half: "fail" }],
    ["linearity ±10%: plain numbers", lin([50, 51, 49]), { exclude: "pass", substitute_lld: "pass", substitute_lld_half: "pass" }],
    ["linearity ±10%: plain numbers and a level at assigned 0", lin([50, 51, 49], { extraLevel: true }), null],
    ["cal ver ±4: <117 at 120 (could be within)", calver(lt(117)), { exclude: "pass", substitute_lld: "pass", substitute_lld_half: "fail" }],
    ["combined ±4: <117 at 120 (could be within)", calver(lt(117), "cal_ver_correlation"), null],
  ];
  for (const [label, s, want] of cases) {
    for (const policy of POLICIES) {
      const a = srv(s, policy), b = scr(s, policy);
      check(`1. ${label}, ${policy}: stored verdict = results screen (${a})`, a === b, `server ${a}, screen ${b}`);
      if (want) check(`1. ${label}, ${policy}: ${want[policy]}`, a === want[policy], a);
    }
  }

  // ── 2: the reading from before, and the hold ──
  const before = lin([lt(48), lt(48), 50]);
  check("2. the reading from before dropped the censored replicates: PASS whatever the setting", linearityStatusBeforeCensoringRule(JSON.parse(before.dataPoints), 0.1, true, null) === "pass");
  check("2. held when the setting changes the verdict (half of the bound: FAIL now, PASS before)", heldForVerdictRuleDecision({ ...before, censoringPolicy: "substitute_lld_half" } as any) === "linearity_censoring");
  check("2. not held when the two agree (Exclude, the bound)", heldForVerdictRuleDecision({ ...before, censoringPolicy: "exclude" } as any) === null && heldForVerdictRuleDecision({ ...before, censoringPolicy: "substitute_lld" } as any) === null);
  check("2. a row M1 holds stays M1's", heldForVerdictRuleDecision({ ...lin([lt(40), 50, 51]), censoringPolicy: "exclude" } as any) === "censored_outside_limit");
  check("2. a plain row is not held", heldForVerdictRuleDecision({ ...lin([50, 51, 49]), censoringPolicy: "exclude" } as any) === null);
  const cvHalf = calver(lt(117));
  check("2. cal ver under half of the bound: the boot's Exclude reading differs, so it is held", censoringSettingBootChanges(cvHalf as any, "substitute_lld_half") === true);
  check("2. cal ver under Exclude, or with no censored value: nothing to hold", censoringSettingBootChanges(cvHalf as any, "exclude") === false && censoringSettingBootChanges(calver(121) as any, "substitute_lld_half") === false);

  // ── 3: the boot recompute ──
  sqlite.pragma("foreign_keys = OFF");
  const ins = sqlite.prepare(
    `INSERT INTO studies (user_id, lab_id, test_name, instrument, analyst, date, study_type, clia_allowable_error, tea_is_percentage, tea_unit, data_points, instruments, status, lifecycle_state, created_at, censoring_policy, clia_preset_label)
     VALUES (1, 981, ?, 'Made-up Analyzer', 'MU', '2026-12-01', ?, ?, ?, ?, ?, ?, ?, 'draft', '2026-12-01T00:00:00Z', ?, 'Lab-defined')`);
  const put = (s: any, status: string, policy: string) => Number(ins.run(s.testName, s.studyType, s.cliaAllowableError, s.teaIsPercentage, s.teaUnit, s.dataPoints, s.instruments, status, policy).lastInsertRowid);
  const idLinHeld = put(before, "pass", "substitute_lld_half");
  const idCvHeld = put(cvHalf, "pass", "substitute_lld_half");
  const idLinPlain = put(lin([50, 51, 49]), "fail", "exclude");
  const idCvLld = put(calver(lt(118)), "fail", "substitute_lld");
  sqlite.pragma("foreign_keys = ON");
  const st = (id: number) => (sqlite.prepare("SELECT status FROM studies WHERE id = ?").get(id) as any).status;
  recomputeAllStudyStatuses();
  check("3. a linearity row the setting changes keeps its stored verdict", st(idLinHeld) === "pass", st(idLinHeld));
  check("3. a cal ver row saved under half of the bound, which the boot read under Exclude, keeps its stored verdict", st(idCvHeld) === "pass", st(idCvHeld));
  check("3. a plain linearity row is recomputed as before", st(idLinPlain) === "pass", st(idLinPlain));
  check("3. a cal ver row under the bound (same verdict either way) is recomputed as before", st(idCvLld) === "pass", st(idCvLld));

  // ── 4 and 5: the routes ──
  const app = express();
  app.use(express.json({ limit: "5mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const call = async (method: string, p: string, body?: unknown, token?: string, labId?: number) => {
    const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(labId ? { "X-Active-Lab-Id": String(labId) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  const email = `lincens-${Date.now()}@example.test`, pw = `Mu-${randomUUID()}`;
  const reg = await call("POST", "/api/auth/register", { email, password: pw, name: "Made Up Director", hipaa_acknowledged: true });
  const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: process.env.ADMIN_SECRET, ownerEmail: email, labName: "Made-up Censoring Lab", plan: "hospital" })).body.labId as number;
  const userId = Number(reg.body.user?.id ?? reg.body.id);
  sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
  const token = (await call("POST", "/api/auth/login", { email, password: pw })).body.token as string;
  const s4 = lin([lt(48), lt(48), 50]);
  const created = await call("POST", `/api/labs/${labId}/studies`, { ...s4, instrument: "Made-up Analyzer", analyst: "MU", date: "2026-12-23", cliaAbsoluteUnit: null, cliaPresetLabel: "Lab-defined", status: "pass", createdAt: new Date().toISOString() }, token, labId);
  const sid = created.body.id as number;
  check("4. saved under Exclude (the default): PASS", created.status === 200 && st(sid) === "pass", `${created.status} ${st(sid)}`);
  sqlite.prepare("UPDATE studies SET censoring_policy = 'substitute_lld_half' WHERE id = ?").run(sid);
  const saved = await call("PUT", `/api/labs/${labId}/studies/${sid}`, { ...s4, instrument: "Made-up Analyzer", analyst: "MU", date: "2026-12-23", cliaAbsoluteUnit: null, cliaPresetLabel: "Lab-defined", status: "pass", createdAt: new Date().toISOString() }, token, labId);
  check("4. a PUT sending no setting is judged under the one on file (half of the bound): FAIL, as the screen reads it", saved.status === 200 && st(sid) === "fail", `${saved.status} ${st(sid)} ${JSON.stringify(saved.body).slice(0, 160)}`);

  const no = await call("GET", "/api/admin/veritacheck/censoring-setting-counts");
  check("5. the counts route refuses without the secret", no.status === 403);
  const r = await fetch(`${base}/api/admin/veritacheck/censoring-setting-counts`, { headers: { "x-admin-secret": process.env.ADMIN_SECRET! } });
  const j: any = await r.json();
  check("5. linearity: the held row counted, would change PASS to FAIL", r.status === 200 && j.linearity.studies >= 1 && j.linearity.passToFail >= 1 && j.linearity.byLab["981"]?.wouldChange >= 1, JSON.stringify(j.linearity).slice(0, 300));
  check("5. saved under a substitute setting: the cal ver row counted", j.savedUnderSubstitute.studies >= 1 && j.savedUnderSubstitute.byType.cal_ver >= 1, JSON.stringify(j.savedUnderSubstitute).slice(0, 300));
  check("5. totals carry counts only", typeof j.totals.linearityStudies === "number" && typeof j.totals.savedUnderSubstituteSetting === "number");
  const text = JSON.stringify(j);
  check("5. no names in the answer", !/Made Up|Made-up|Glucose|Sodium|example\.test/.test(text), text.slice(0, 200));
  server.close();

  console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
