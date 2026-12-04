// tests/integration/ecfr-clia-check.test.ts
//
// B25: the built-in CLIA allowable error limits checked against the live eCFR. Boots the REAL routes on a scratch SQLite file with
// made-up labs and people (tests/integration/inspectionFixture.ts). The eCFR is the responses saved in tests/fixtures/ecfr, served by
// a fake fetch (tests/integration/ecfrFixture.ts); any request to ecfr.gov fails the test. Proves:
//   1. the old gap: before a comparison is stored the picker has nothing to say (no line), and nothing has been stored
//   2. GET /api/admin/veritacheck/ecfr-clia-compare: refused without the header, with the secret in the query, with a wrong one, to an
//      owner's, a Staff and a support login; with it, a live comparison (78 Same today), and nothing written or sent
//   3. the weekly job on today's eCFR: stores the comparison, sends nothing; GET /api/veritacheck/ecfr-clia-status gives every preset
//      "Matches the eCFR as of December 2, 2026"; the same body for every signed-in user, no lab data; refused without a login
//   4. the eCFR changes Sodium: Different with both values, one email to info@ only, and the same change never emailed again; the
//      picker line reads "The eCFR changed on July 11, 2024; Veritas is reviewing"
//   5. a further change is a new change: one more email
//   6. an entry the reader can't read is reported (email, admin answer), never guessed, and the picker shows no line for it
//   7. the eCFR can't be reached: the failure is stored, nothing is sent, and the picker keeps the last good comparison
//   8. a new eCFR entry not in our list is emailed once; a failed send is tried again on the next run
//   9. no preset, stored study or verdict changes, the boot catch-up runs only when a week has passed, and nothing called ecfr.gov
// Run: npm run test:ecfr-clia-check
import { inspectionWorld } from "./inspectionFixture";
import { SAVED, fixtureFetch, withCriterion, withRowAfter } from "./ecfrFixture";

async function main() {
  // Nothing in this test may reach ecfr.gov: the real fetch refuses it (and counts it), everything else goes through.
  const realFetch = globalThis.fetch;
  const ecfrHits: string[] = [];
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(typeof input === "string" ? input : input?.url ?? input);
    if (/ecfr\.gov/i.test(url)) { ecfrHits.push(url); throw new Error("ecfr.gov is not reachable from tests"); }
    return realFetch(input, init);
  }) as typeof fetch;

  const w = await inspectionWorld("ecfr");
  const { sqlite, base, call, check, one, all, seed, A, OWNER, OTHER, STAFF, VIEWER, SUPPORT, ADMIN, finish } = w;
  const { ecfrCliaDeps, ecfrCliaMailer, runWeeklyEcfrCliaCheck, weeklyCheckIsDue } = await import("../../server/ecfrCliaCheck");
  const { ecfrPickerLine } = await import("../../shared/ecfrCliaStatus");
  const { CLIA_PRESETS } = await import("../../shared/cliaPresets");
  const presetsBefore = JSON.stringify(CLIA_PRESETS);

  const mail: Array<{ to: string; subject: string; html: string }> = [];
  const mailer = { fail: false };
  ecfrCliaMailer.send = async (m) => { if (mailer.fail) throw new Error("made-up mail failure"); mail.push(m); };
  const useEcfr = (opts: { xml?: string; failWith?: number } = {}) => { const f = fixtureFetch(opts); ecfrCliaDeps.fetch = f; return f; };
  const status = async (who: any) => call(who, "GET", "/api/veritacheck/ecfr-clia-status", undefined, A);
  const admin = (headers: Record<string, string>, query = "") => fetch(`${base}/api/admin/veritacheck/ecfr-clia-compare${query}`, { headers });
  const counts = () => ({ checks: Number(one("SELECT COUNT(*) n FROM ecfr_clia_checks").n), alerts: Number(one("SELECT COUNT(*) n FROM ecfr_clia_alerts").n) });
  const SODIUM = "Sodium (±4 mmol/L)", POTASSIUM = "Potassium (±0.3 mmol/L)", GLUCOSE = "Glucose (±8% or ±6 mg/dL)";
  const GLUCOSE_ROW = "Glucose (excluding measurements devices cleared by FDA for home use.)";

  // A saved study in lab A, to show the check never touches one.
  const studyId = seed("studies", { user_id: OWNER.id, lab_id: A, test_name: "Made-up Sodium", instrument: "Made-up analyzer", analyst: "-", date: "2026-11-01", study_type: "cal_ver",
    clia_allowable_error: 4, tea_is_percentage: 0, tea_unit: "mmol/L", clia_preset_label: SODIUM, data_points: "[]", instruments: "[]", status: "pass", created_at: "2026-11-01T12:00:00.000Z" });
  const studiesBefore = JSON.stringify(all("SELECT * FROM studies ORDER BY id"));

  // ── 1. The old gap ──
  const s0 = await status(OWNER);
  check("1a. before any comparison is stored: the status answers with no date and no presets", s0.s === 200 && s0.j?.checkedAt === null && s0.j?.asOf === null && Object.keys(s0.j?.presets ?? {}).length === 0, s0.text.slice(0, 200));
  check("1b. ... so the picker shows no line under Sodium", ecfrPickerLine(s0.j, SODIUM) === null);
  check("1c. nothing stored, nothing sent", counts().checks === 0 && counts().alerts === 0 && mail.length === 0);

  // ── 2. The admin route ──
  const f2 = useEcfr();
  const refused = [
    ["no header", await admin({})],
    ["the secret in the query", await admin({}, `?secret=${encodeURIComponent(ADMIN)}`)],
    ["a wrong secret", await admin({ "x-admin-secret": "not-the-secret" })],
    ["a lab owner's login", await admin({ Authorization: `Bearer ${OWNER.token}` })],
    ["a Staff login", await admin({ Authorization: `Bearer ${STAFF.token}` })],
    ["a support login", await admin({ Authorization: `Bearer ${SUPPORT.token}` })],
  ] as const;
  for (const [why, r] of refused) check(`2a. refused with ${why} (403)`, r.status === 403, String(r.status));
  check("2b. ... and a refused request never reads the eCFR", f2.calls.length === 0, f2.calls.join(" "));
  const r2 = await admin({ "x-admin-secret": ADMIN });
  const j2: any = await r2.json();
  check("2c. with the header: 200, the eCFR as of 2026-12-02, 78 presets Same, 0 Different, 0 Not found, 0 couldn't be read",
    r2.status === 200 && j2.live?.asOf === "2026-12-02" && j2.live?.counts?.presets === 78 && j2.live?.counts?.same === 78 && j2.live?.counts?.different === 0 && j2.live?.counts?.notFound === 0 && j2.live?.counts?.unreadable === 0, JSON.stringify(j2.live?.counts));
  const na2 = j2.live?.presets?.find((p: any) => p.label === SODIUM);
  check("2d. ... each preset with ours, the eCFR's, and where (Sodium: ±4 mmol/L, §493.931 Sodium ±4 mmol/L, amended 2024-07-11)",
    na2?.ours === "±4 mmol/L" && na2?.ecfr === "±4 mmol/L" && na2?.ecfrSection === "493.931" && na2?.changedOn === "2024-07-11", JSON.stringify(na2));
  check("2e. ... the 27 eCFR entries not in our list, and the three documented calls it made", j2.live?.counts?.notInOurList === 27 && f2.calls.length === 3 && (j2.live?.sources ?? []).length === 3);
  check("2f. ... read-only: nothing stored, nothing sent", counts().checks === 0 && counts().alerts === 0 && mail.length === 0);

  // ── 3. The weekly job on today's eCFR ──
  useEcfr();
  const run3 = await runWeeklyEcfrCliaCheck(sqlite);
  const row3 = one("SELECT * FROM ecfr_clia_checks ORDER BY id DESC LIMIT 1");
  check("3a. the job stores the comparison: ok, eCFR as of 2026-12-02, 78 same, 0 different, 0 not found, 27 not in our list",
    run3.ok && row3.ok === 1 && row3.ecfr_as_of === "2026-12-02" && row3.ran_by === "weekly" && row3.presets === 78 && row3.same_count === 78 && row3.different_count === 0 && row3.not_found_count === 0 && row3.not_in_list_count === 27, JSON.stringify({ ...row3, result_json: undefined }));
  check("3b. ... and sends nothing: nothing differs", !run3.emailed && run3.reason === "nothing differs" && mail.length === 0 && counts().alerts === 0, run3.reason);
  const s3 = await status(OWNER);
  check("3c. the status: every one of the 78 presets Same, eCFR as of 2026-12-02", s3.s === 200 && s3.j?.asOf === "2026-12-02" && Object.keys(s3.j?.presets ?? {}).length === 78
    && Object.values(s3.j.presets).every((p: any) => p.status === "same"), s3.text.slice(0, 200));
  check(`3d. the picker line under Sodium: "Matches the eCFR as of December 2, 2026"`, ecfrPickerLine(s3.j, SODIUM) === "Matches the eCFR as of December 2, 2026", String(ecfrPickerLine(s3.j, SODIUM)));
  check("3e. no line for a preset with no CLIA citation (Lipase, Custom)", ecfrPickerLine(s3.j, "Lipase") === null && ecfrPickerLine(s3.j, "Custom") === null);
  const others = await Promise.all([OTHER, STAFF, VIEWER, SUPPORT].map((u) => status(u)));
  check("3f. the same body for another customer, a Staff login, a view-only seat and a support login: public regulatory status, no lab data",
    others.every((o) => o.s === 200 && o.text === s3.text), others.map((o) => o.s).join(","));
  check("3g. ... with no lab, person or email in it", !/Made-up Lab|@example\.test|Avery|Olive|lab_?id/i.test(s3.text));
  const anon = await call(null, "GET", "/api/veritacheck/ecfr-clia-status");
  check("3h. refused without a login (401)", anon.s === 401, String(anon.s));
  check("3i. the boot catch-up isn't due right after a run, and is due a week later",
    !weeklyCheckIsDue(sqlite) && weeklyCheckIsDue(sqlite, new Date(Date.now() + 8 * 24 * 3600 * 1000)));

  // ── 4. The eCFR changes Sodium ──
  useEcfr({ xml: withCriterion(SAVED.xml, "Sodium", "Target value ±5 mmol/L.") });
  const run4 = await runWeeklyEcfrCliaCheck(sqlite);
  check("4a. the job: 77 same, 1 different, and it emails", run4.ok && run4.counts?.different === 1 && run4.counts?.same === 77 && run4.emailed && mail.length === 1, JSON.stringify(run4));
  check("4b. ... to info@ only, never a customer", mail.every((m) => m.to === "info@veritaslabservices.com"));
  check("4c. ... naming the preset with both values (ours ±4 mmol/L, the eCFR's ±5 mmol/L) and the section's amendment date",
    /1 CLIA preset not the same as the eCFR as of 2026-12-02/.test(mail[0]?.subject ?? "") && mail[0].html.includes("Sodium (±4 mmol/L)") && mail[0].html.includes("<td style=\"padding:4px 8px;border:1px solid #ddd;vertical-align:top\">±4 mmol/L</td>")
      && mail[0].html.includes("±5 mmol/L") && mail[0].html.includes("§493.931, 2024-07-11") && /No preset was changed/.test(mail[0].html), mail[0]?.subject);
  check("4d. ... logged once (ecfr_clia_alerts)", counts().alerts === 1 && one("SELECT sent_to FROM ecfr_clia_alerts").sent_to === "info@veritaslabservices.com");
  const run4b = await runWeeklyEcfrCliaCheck(sqlite);
  const run4c = await runWeeklyEcfrCliaCheck(sqlite);
  check("4e. the same change on the next two runs: stored, not emailed again", !run4b.emailed && !run4c.emailed && run4b.reason === "every change was already sent" && mail.length === 1 && counts().alerts === 1 && counts().checks === 4, run4b.reason);
  const s4 = await status(OWNER);
  check("4f. the status: Sodium different, changed on 2024-07-11 (the eCFR's own amendment date for §493.931)", s4.j?.presets?.[SODIUM]?.status === "different" && s4.j?.presets?.[SODIUM]?.changedOn === "2024-07-11", JSON.stringify(s4.j?.presets?.[SODIUM]));
  check(`4g. the picker line under Sodium: "The eCFR changed on July 11, 2024; Veritas is reviewing"`, ecfrPickerLine(s4.j, SODIUM) === "The eCFR changed on July 11, 2024; Veritas is reviewing", String(ecfrPickerLine(s4.j, SODIUM)));
  check("4h. ... and under Potassium, unchanged: Matches", ecfrPickerLine(s4.j, POTASSIUM) === "Matches the eCFR as of December 2, 2026");

  // ── 5. A further change is a new change ──
  useEcfr({ xml: withCriterion(withCriterion(SAVED.xml, "Sodium", "Target value ±5 mmol/L."), GLUCOSE_ROW, "Target value ±7% or ±6 mg/dL (greater).") });
  const run5 = await runWeeklyEcfrCliaCheck(sqlite);
  check("5a. Sodium and now Glucose: Glucose is a new change, so one more email, naming both", run5.emailed && mail.length === 2 && mail[1].html.includes(SODIUM) && mail[1].html.includes(GLUCOSE) && mail[1].html.includes("±7% or ±6 mg/dL (greater)"), run5.reason);
  check("5b. ... Glucose marked New, Sodium marked Sent before; only Glucose's change logged now (two changes, two log rows)",
    /Glucose \(±8% or ±6 mg\/dL\)[\s\S]*?>New</.test(mail[1].html) && /Sodium \(±4 mmol\/L\)[\s\S]*?>Sent before</.test(mail[1].html) && counts().alerts === 2 && run5.newChanges?.length === 1, JSON.stringify(run5.newChanges));

  // ── 6. An entry the reader can't read ──
  useEcfr({ xml: withCriterion(SAVED.xml, "Potassium", "Target value ±0.3 mmol/L or as the program decides.") });
  const run6 = await runWeeklyEcfrCliaCheck(sqlite);
  const s6 = await status(OWNER);
  check("6a. Potassium unreadable: counted as couldn't be read, not Same or Different", run6.counts?.unreadable === 1 && run6.counts?.different === 0 && s6.j?.presets?.[POTASSIUM]?.status === "unreadable", JSON.stringify(run6.counts));
  check("6b. ... the picker shows no line for it (never 'Matches', never a made-up change)", ecfrPickerLine(s6.j, POTASSIUM) === null);
  check("6c. ... the email names it as couldn't be read, with its text and why, and makes up no value", run6.emailed && mail.length === 3 && /Potassium \(±0\.3 mmol\/L\)<\/td><td [^>]*>Couldn't be read<\/td><td [^>]*>±0\.3 mmol\/L<\/td><td [^>]*>Target value ±0\.3 mmol\/L or as the program decides\.<\/td>/.test(mail[2].html)
    && /unknown text after the limit/.test(mail[2].html), mail[2]?.html.slice(0, 600));
  const r6 = await admin({ "x-admin-secret": ADMIN });
  const j6: any = await r6.json();
  const k6 = j6.live?.presets?.find((p: any) => p.label === POTASSIUM);
  check("6d. the admin answer: Potassium unreadable with the eCFR's text, no eCFR value, and in the unreadable list",
    k6?.status === "unreadable" && k6?.ecfr === null && /as the program decides/.test(k6?.ecfrText ?? "") && j6.live?.unreadable?.some((u: any) => u.analyte === "Potassium"), JSON.stringify(k6));
  check("6e. ... and it reports the last stored comparison and the emails sent", j6.lastStored?.counts?.unreadable === 1 && Array.isArray(j6.alertsSent) && j6.alertsSent.length === 3);

  // ── 7. The eCFR can't be reached ──
  const before7 = counts();
  useEcfr({ failWith: 503 });
  const run7 = await runWeeklyEcfrCliaCheck(sqlite);
  const row7 = one("SELECT * FROM ecfr_clia_checks ORDER BY id DESC LIMIT 1");
  check("7a. the failure is stored with why, and nothing is sent", !run7.ok && row7.ok === 0 && /503/.test(row7.error ?? "") && mail.length === 3 && counts().alerts === before7.alerts, row7.error);
  const s7 = await status(OWNER);
  check("7b. the picker keeps the last good comparison", s7.j?.checkedAt === s6.j?.checkedAt && s7.j?.presets?.[POTASSIUM]?.status === "unreadable");
  const r7 = await admin({ "x-admin-secret": ADMIN });
  check("7c. the admin route says the eCFR couldn't be read (502)", r7.status === 502);

  // ── 8. New in the eCFR, and a failed send ──
  useEcfr();
  const back = await runWeeklyEcfrCliaCheck(sqlite);
  check("8a. back to today's eCFR: all Same, nothing to send", back.ok && back.counts?.same === 78 && !back.emailed && mail.length === 3, back.reason);
  useEcfr({ xml: withRowAfter(SAVED.xml, "Vancomycin", "Made-up new drug", "Target Value ±20%.") });
  mailer.fail = true;
  const run8 = await runWeeklyEcfrCliaCheck(sqlite);
  check("8b. a new eCFR entry not in our list; the send fails: nothing logged, so the next run tries again", run8.ok && !run8.emailed && /next run tries again/.test(run8.reason) && counts().alerts === 3, run8.reason);
  mailer.fail = false;
  const run8b = await runWeeklyEcfrCliaCheck(sqlite);
  check("8c. the change that failed to send is sent on the next run (new entries are measured from the first stored comparison)",
    run8b.emailed && mail.length === 4 && /Made-up new drug: ±20% \(New\)/.test(mail[3].html) && /the CLIA tables changed/.test(mail[3].subject) && counts().alerts === 4, run8b.reason);
  const run8c = await runWeeklyEcfrCliaCheck(sqlite);
  check("8d. and not again", !run8c.emailed && mail.length === 4 && run8c.reason === "every change was already sent", run8c.reason);
  check("8e. every email went to info@ and nowhere else", mail.length === 4 && mail.every((m) => m.to === "info@veritaslabservices.com"));

  // ── 9. Nothing else changes ──
  check("9a. the built-in presets are exactly as they were", JSON.stringify(CLIA_PRESETS) === presetsBefore);
  check("9b. every stored study (and its verdict) is exactly as it was", JSON.stringify(all("SELECT * FROM studies ORDER BY id")) === studiesBefore && one("SELECT status FROM studies WHERE id = ?", studyId).status === "pass");
  check("9c. nothing in this test called ecfr.gov", ecfrHits.length === 0, ecfrHits.join(" "));
  globalThis.fetch = realFetch;
  finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
