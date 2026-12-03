// tests/integration/crosslab-menu-coverage.test.ts
//
// The test menu and the missing verification studies across a system's labs (B23, 2026-12-03; server/crossLabMenu.ts,
// server/crossLabMenuExcel.ts). Made-up people, two organizations and their labs on a fresh database, through the real routes.
// It checks:
//   0. the gap before: the readiness roll-up gives a system leader counts per lab and no test, analyzer or list
//   1. the menu: one row per active test on each analyzer of each lab the leader's roll-up holds, never another organization's
//      lab, a lab whose trial has ended or an inactive test; counts by test (how many labs, on which analyzers)
//   2. the missing studies: each lab's rows are its own Coverage (missing, overdue, to review), and the totals equal the sum
//      of each lab's Coverage page and of the roll-up's verification counts; exempt and covered tests are left out
//   3. filters: a group, labs in no group, one lab, part of an analyzer's or a test's name; a lab, group or system outside
//      the leader's view is ignored and shows nothing of it
//   4. who: the findings list's rule exactly. Signed out 401; a lab member who isn't a leader, a lab's own owner, a Staff
//      login and a support login 403 SYSTEM_LEADER_ONLY; an admin of an organization with no plan 403 PLAN_REQUIRED; each
//      leader reads exactly the labs of their findings list (less a trial that has ended), another organization's never
//   5. the workbooks: About first and open, prepared for the organization and lab count in three places, teal bold headings,
//      frozen at C2, a filter on every column, alternating rows, borders, status colors, every sheet protected, no blank
//      written as "null", no dashes; the rows are the screen's rows for the same filters
//   6. read only and nameless: nothing in the database changes, and no person's name (an outside record's reviewer, a user)
//      is in any answer
// Run: rm -f .tmp-crosslab.db && DB_PATH=.tmp-crosslab.db JWT_SECRET=test-jwt-secret ADMIN_SECRET=test-admin-secret STRIPE_SECRET_KEY=sk_test_dummy STRIPE_WEBHOOK_SECRET=whsec_dummy npx tsx tests/integration/crosslab-menu-coverage.test.ts
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  :: ${detail}`}`);
};

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { withLabClock, labToday, addLabDays } = await import("../../server/dateLocal");
  const sqlite = (db as any).$client;
  sqlite.pragma("foreign_keys = OFF");
  const cols = (t: string) => sqlite.prepare(`PRAGMA table_info(${t})`).all() as { name: string; notnull: number; dflt_value: any }[];
  const insert = (table: string, values: Record<string, unknown>) => {
    const row: Record<string, unknown> = { ...values };
    for (const c of cols(table)) if (c.notnull && c.dflt_value == null && !(c.name in row) && c.name !== "id") row[c.name] = /_at$|date/i.test(c.name) ? "2026-11-10T00:00:00Z" : /count|_id$|is_|mean|sd$|clia_allowable|value/i.test(c.name) ? 0 : "made-up";
    const keys = Object.keys(row);
    return Number(sqlite.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map((k) => "@" + k).join(",")})`).run(row).lastInsertRowid);
  };
  // Every person carries a surname that must never come back in these reads.
  const user = (tag: string, plan = "free") => insert("users", { email: `${tag}-xl@example.test`, name: `Pat Quillon${tag}`, plan, seat_count: 0 });
  const labOf = (name: string, owner: number, extra: Record<string, unknown> = {}) => insert("labs", { lab_name: name, owner_user_id: owner, plan: "hospital", time_zone: "America/New_York", ...extra });
  const member = (lab: number, u: number, role = "staff") => insert("lab_members", { lab_id: lab, user_id: u, role, status: "active" });
  const orgMember = (org: number, u: number, role: string) => insert("organization_members", { organization_id: org, user_id: u, org_role: role, status: "active" });

  // ── Two organizations, people and labs ──
  const O1 = user("owner1", "hospital"), O2 = user("owner2", "hospital"), O3 = user("owner3");
  const LEADER = user("leader"), LEADER2 = user("leader2"), DUAL = user("dual", "hospital"), MEM = user("member", "hospital"), STAFF = user("staff", "hospital");
  const SUPPORT = user("support", "enterprise"), ADMIN3 = user("admin3");
  const ORG1 = insert("organizations", { name: "Made-up System One", billing_owner_user_id: O1, plan: "enterprise" });
  const ORG2 = insert("organizations", { name: "Made-up System Two", billing_owner_user_id: O2, plan: "enterprise" });
  const ORG3 = insert("organizations", { name: "Made-up System Three", billing_owner_user_id: O3, plan: null });
  orgMember(ORG1, LEADER, "org_admin"); orgMember(ORG1, DUAL, "org_admin"); orgMember(ORG2, LEADER2, "org_owner"); orgMember(ORG3, ADMIN3, "org_admin");
  const X1 = labOf("Alder Lab", O1, { organization_id: ORG1, clia_number: "22D0000001" }), X2 = labOf("Birch Lab", O1, { organization_id: ORG1, clia_number: "22D0000002" });
  const X3 = labOf("Cedar Lab", O1, { organization_id: ORG1, clia_number: "22D0000003" });
  const XT = labOf("Elm Trial Lab", O1, { organization_id: ORG1, is_trial: 1, subscription_expires_at: "2026-01-01T00:00:00Z" });
  const XR = labOf("Repository", O1, { organization_id: ORG1, is_repository: 1 });
  const Y1 = labOf("Fir Lab", O2, { organization_id: ORG2, clia_number: "33D0000001" });
  const Z1 = labOf("Hazel Lab", O3, { organization_id: ORG3, plan: null });
  const S1 = labOf("Solo Lab", O1, { clia_number: "44D0000001" });
  member(X1, O1, "owner"); member(Y1, O2, "owner"); member(S1, O1, "owner"); member(X1, MEM); member(S1, DUAL);
  member(X1, STAFF);
  insert("user_seats", { owner_user_id: O1, seat_email: "staff-xl@example.test", seat_user_id: STAFF, invited_at: "2026-11-01T00:00:00Z", accepted_at: "2026-11-01T00:00:00Z", status: "active", permissions: '{"mode":"view_all"}', invite_token: "xl-staff-seat", lab_id: X1, seat_type: "staff_portal" });
  sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id = ?").run(SUPPORT);
  const ids = (...n: number[]) => JSON.stringify([...n].sort((a, b) => a - b));

  // ── What each lab's VeritaMap and VeritaCheck hold ──
  const today = withLabClock("America/New_York", () => labToday());
  const day = (n: number) => addLabDays(today, n);
  const map = (lab: number) => insert("veritamap_maps", { user_id: O1, lab_id: lab, name: "Made-up map" });
  const instrument = (m: number, name: string, nick: string) => insert("veritamap_instruments", { map_id: m, instrument_name: name, nickname: nick, role: "Primary", category: "Chemistry" });
  const test = (m: number, inst: number, analyte: string, extra: Record<string, unknown> = {}) => insert("veritamap_instrument_tests", { map_id: m, instrument_id: inst, analyte, specialty: "General Chemistry", complexity: "MODERATE", active: 1, ...extra });
  const study = (lab: number, name: string, inst: string, type: string, date: string, status = "pass", state = "finalized") => insert("studies", { user_id: O1, lab_id: lab, test_name: name, instrument: inst, study_type: type, status, lifecycle_state: state, date, finalized_at: date, data_points: "[]", instruments: "[]" });
  // X1: Sodium on two analyzers (overdue on Ann, its study is on Ann only so Ben's is to review, and no comparison of the two),
  // Potassium current, Chloride credited by an outside record, Glucose failed, Calcium exempt, an inactive test.
  const m1 = map(X1), A = instrument(m1, "Alphamatic 500", "Ann"), B = instrument(m1, "Betatron 9", "Ben");
  test(m1, A, "Sodium"); test(m1, B, "Sodium"); test(m1, A, "Potassium"); test(m1, A, "Chloride"); test(m1, A, "Glucose");
  test(m1, A, "Calcium", { linearity_exempt_multical: 1 }); test(m1, A, "Retired Analyte", { active: 0 });
  study(X1, "Sodium", "Alphamatic 500 Ann", "cal_ver", day(-250)); study(X1, "Potassium", "Alphamatic 500 Ann", "cal_ver", day(-20)); study(X1, "Glucose", "Alphamatic 500 Ann", "cal_ver", day(-10), "fail");
  insert("veritacheck_outside_records", { lab_id: X1, kind: "cal_ver", instrument_id: A, analyte: "Chloride", performed_on: day(-30), records_location: "Binder 3", reviewed_by: "Pat QuillonReviewer", created_by_user_id: O1 });
  // X2: Sodium with an unsigned study, Magnesium waived (exempt by complexity).
  const m2 = map(X2), C = instrument(m2, "Alphamatic 500", "Cy");
  test(m2, C, "Sodium"); test(m2, C, "Magnesium", { complexity: "WAIVED" });
  study(X2, "Sodium", "Alphamatic 500 Cy", "cal_ver", day(-5), "pass", "draft");
  // X3: no VeritaMap at all. The others: one test each that must never show to the first system's leader.
  for (const [lab, inst, analyte] of [[Y1, "Foreign 9000", "Zebra Analyte"], [XT, "Trial Analyzer", "Trial Analyte"], [XR, "Repository Analyzer", "Repository Analyte"], [S1, "Solo Analyzer", "Solo Analyte"], [Z1, "Hazel Analyzer", "Hazel Analyte"]] as const) {
    const m = map(lab); test(m, instrument(m, inst, ""), analyte);
  }

  const app = express();
  app.use(express.json());
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const jwt = (await import("jsonwebtoken")).default;
  const tok = (uid: number) => jwt.sign({ svc: true, userId: uid }, process.env.JWT_SECRET!, { expiresIn: "10m" });
  const call = async (path: string, uid: number | null, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, { headers: { ...(uid ? { Authorization: `Bearer ${tok(uid)}` } : {}), ...headers } });
    const buf = Buffer.from(await r.arrayBuffer());
    const text = buf.toString("utf8");
    let j: any = {}; try { j = JSON.parse(text); } catch { /* not JSON */ }
    return { s: r.status, j, text, buf, type: r.headers.get("content-type") || "", disposition: r.headers.get("content-disposition") || "" };
  };
  const MENU = "/api/readiness/rollup/test-menu", GAPS = "/api/readiness/rollup/verification-gaps";
  const menu = (uid: number, q = "") => call(`${MENU}${q}`, uid);
  const gaps = (uid: number, q = "") => call(`${GAPS}${q}`, uid);
  const labIdsOf = (j: any) => Array.isArray(j?.labs) ? ids(...j.labs.map((l: any) => l.lab_id)) : "none";
  const rowLabs = (j: any) => ids(...new Set<number>((j?.rows || []).map((r: any) => r.lab_id)));
  const snapshot = () => JSON.stringify(["veritamap_maps", "veritamap_instruments", "veritamap_instrument_tests", "veritamap_tests", "studies", "veritacheck_outside_records", "rollup_groups", "rollup_group_labs", "audit_log", "labs"]
    .map((t) => sqlite.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(id), 0) AS s FROM ${t}`).get()));
  const NAMES = /Quillon/;
  const DASH = new RegExp("[\\u2013\\u2014]"); // an en or em dash, written as escapes so this file holds none

  try {
    // Groups: North holds X1 and X3. A group row naming another organization's lab, put there behind the routes' back, grants nothing.
    const mk = await fetch(`${base}/api/rollup-groups`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok(LEADER)}` }, body: JSON.stringify({ name: "North", kind: "region", organizationId: ORG1, labIds: [X1, X3] }) });
    const NORTH = Number((await mk.json()).id);
    insert("rollup_group_labs", { group_id: NORTH, lab_id: Y1 });

    // 0. the gap before
    const roll = await call("/api/readiness/rollup", LEADER);
    const rx1 = (roll.j as any[]).find((l) => l.lab_id === X1);
    const vmod = (rx1?.modules || []).find((m: any) => m.key === "verification");
    check("0. before: the roll-up gives the leader counts for a lab and no test or analyzer to act on", roll.s === 200 && !!vmod?.counts && !/Glucose|Alphamatic|Betatron/.test(JSON.stringify(rx1)), JSON.stringify(vmod));

    // 1. the menu
    const m = await menu(LEADER);
    check("1. the leader's menu covers exactly the system's three labs (no ended trial, repository, standalone or other organization)", m.s === 200 && labIdsOf(m.j) === ids(X1, X2, X3), `${m.s} ${labIdsOf(m.j)} ${m.text.slice(0, 160)}`);
    const rowsOf = (j: any) => (j.rows as any[]).map((r) => `${r.lab_name}|${r.clia_number}|${r.groups.join(";")}|${r.analyzer}|${r.test}|${r.specialty}|${r.complexity}`);
    check("1. one row per active test on each analyzer, with lab, CLIA, group, analyzer, test, specialty and complexity",
      JSON.stringify(rowsOf(m.j)) === JSON.stringify([
        "Alder Lab|22D0000001|North|Alphamatic 500 (Ann)|Calcium|General Chemistry|MODERATE", "Alder Lab|22D0000001|North|Alphamatic 500 (Ann)|Chloride|General Chemistry|MODERATE",
        "Alder Lab|22D0000001|North|Alphamatic 500 (Ann)|Glucose|General Chemistry|MODERATE", "Alder Lab|22D0000001|North|Alphamatic 500 (Ann)|Potassium|General Chemistry|MODERATE",
        "Alder Lab|22D0000001|North|Alphamatic 500 (Ann)|Sodium|General Chemistry|MODERATE", "Alder Lab|22D0000001|North|Betatron 9 (Ben)|Sodium|General Chemistry|MODERATE",
        "Birch Lab|22D0000002||Alphamatic 500 (Cy)|Magnesium|General Chemistry|WAIVED", "Birch Lab|22D0000002||Alphamatic 500 (Cy)|Sodium|General Chemistry|MODERATE",
      ]), JSON.stringify(rowsOf(m.j)));
    check("1. nothing of another organization, an ended trial, the repository, a standalone lab or an inactive test", !/Zebra|Foreign|Trial|Repository|Solo|Hazel|Retired/.test(m.text));
    const na = (m.j.by_test as any[]).find((t) => t.test === "Sodium");
    check("1. counts by test: Sodium runs in 2 labs on 3 analyzers, Alphamatic 500 in both labs and Betatron 9 in one",
      na?.labs === 2 && na?.analyzers === 3 && JSON.stringify(na?.models) === JSON.stringify([{ analyzer_model: "Alphamatic 500", labs: 2, analyzers: 2 }, { analyzer_model: "Betatron 9", labs: 1, analyzers: 1 }]) && (m.j.by_test as any[])[0].test === "Sodium", JSON.stringify(m.j.by_test));
    check("1. totals: 6 tests on 3 analyzers in 2 labs, 8 rows", JSON.stringify(m.j.totals) === JSON.stringify({ labs: 2, analyzers: 3, tests: 6, rows: 8 }), JSON.stringify(m.j.totals));
    const x3 = (m.j.by_lab as any[]).find((l) => l.lab_id === X3);
    check("1. a lab with no VeritaMap is listed as having none", x3?.has_menu === false && x3?.tests === 0, JSON.stringify(x3));

    // 2. the missing studies, against each lab's own Coverage page
    const g = await gaps(LEADER);
    check("2. the leader's missing studies cover the same three labs", g.s === 200 && labIdsOf(g.j) === ids(X1, X2, X3), `${g.s} ${g.text.slice(0, 160)}`);
    const gRows = (g.j.rows as any[]).map((r) => `${r.lab_name}|${r.analyzer}|${r.test}|${r.requirement}|${r.status}|${r.reason}`);
    const covX1 = await call(`/api/labs/${X1}/veritacheck/coverage`, LEADER);
    const sodiumDue = (covX1.j.rows as any[]).find((r) => r.analyte === "Sodium" && /Ann/.test(r.instrument))?.nextDueOn;
    check("2. Alder: Sodium overdue on Ann, to review on Ben, no comparison of the two, Glucose failed; Birch: Sodium not signed. Covered, exempt and waived tests left out",
      !!sodiumDue && sodiumDue < today && JSON.stringify(gRows) === JSON.stringify([
        `Alder Lab|Alphamatic 500 (Ann)|Sodium|cal_ver|overdue|Was due ${sodiumDue}`,
        "Alder Lab|Alphamatic 500 (Ann)|Glucose|cal_ver|missing|The latest study failed",
        "Alder Lab|Alphamatic 500 (Ann), Betatron 9 (Ben)|Sodium|method_comparison|missing|No comparison on file",
        "Alder Lab|Betatron 9 (Ben)|Sodium|cal_ver|review|A study for this test is on file for another analyzer",
        "Birch Lab|Alphamatic 500 (Cy)|Sodium|cal_ver|missing|The latest study is not signed",
      ]), JSON.stringify(gRows));
    let sumMissingOverdue = 0, sumReview = 0, perLabOk = true, rollOk = true;
    const detail: string[] = [];
    for (const lab of [X1, X2, X3]) {
      const cov = await call(`/api/labs/${lab}/veritacheck/coverage`, LEADER);
      const s = cov.j.summary;
      const owed = s.linearityMissing + s.methodComparisonsNeeded - s.methodComparisonsDone;
      sumMissingOverdue += owed; sumReview += s.linearityReview;
      const mine = (g.j.by_lab as any[]).find((l) => l.lab_id === lab);
      if (cov.s !== 200 || mine.missing + mine.overdue !== owed || mine.review !== s.linearityReview) perLabOk = false;
      const rv = ((roll.j as any[]).find((l) => l.lab_id === lab)?.modules || []).find((x: any) => x.key === "verification");
      if ((rv?.counts?.missing ?? 0) + (rv?.counts?.overdue ?? 0) !== owed || (rv?.counts?.review ?? 0) !== s.linearityReview) rollOk = false;
      detail.push(`${lab}: coverage ${owed}/${s.linearityReview}, list ${mine.missing + mine.overdue}/${mine.review}, roll-up ${JSON.stringify(rv?.counts)}`);
    }
    check("2. each lab's missing and overdue equal its Coverage page's Missing plus comparisons not done, and its to review its Review", perLabOk, detail.join(" | "));
    check("2. the totals equal the sum of the labs' Coverage pages (3 missing, 1 overdue; 1 to review)", g.j.totals.missing + g.j.totals.overdue === sumMissingOverdue && g.j.totals.review === sumReview && g.j.totals.missing === 3 && g.j.totals.overdue === 1 && g.j.totals.review === 1, `${JSON.stringify(g.j.totals)} vs ${sumMissingOverdue}/${sumReview}`);
    check("2. ... and the roll-up's verification counts for each lab", rollOk, detail.join(" | "));
    check("2. the lab with no VeritaMap says so", (g.j.by_lab as any[]).find((l) => l.lab_id === X3)?.has_map === false);

    // 3. filters
    const north = await menu(LEADER, `?group=${NORTH}`);
    check("3. group North: Alder's rows only (Cedar has none), the group row naming another organization's lab ignored", north.s === 200 && rowLabs(north.j) === ids(X1) && ids(...(north.j.by_lab as any[]).map((l) => l.lab_id)) === ids(X1, X3) && !/Zebra|Fir Lab/.test(north.text) && north.j.filter.group === NORTH, `${rowLabs(north.j)} ${north.text.slice(0, 120)}`);
    check("3. ... and the group as the leader's groups read it: North holds Alder and Cedar", JSON.stringify(north.j.groups) === JSON.stringify([{ id: NORTH, name: "North", kind: "region", lab_ids: [X1, X3] }]), JSON.stringify(north.j.groups));
    const none = await gaps(LEADER, "?group=none");
    check("3. labs not in a group: Birch only", rowLabs(none.j) === ids(X2) && none.j.filter.group === "none", rowLabs(none.j));
    const one = await menu(LEADER, `?labId=${X2}`);
    check("3. one lab: Birch's two rows", rowLabs(one.j) === ids(X2) && one.j.rows.length === 2 && one.j.filter.labId === X2);
    const foreignLab = await menu(LEADER, `?labId=${Y1}`);
    check("3. naming another organization's lab: ignored, nothing of it, the leader's own labs as before", foreignLab.s === 200 && foreignLab.j.filter.labId === null && rowLabs(foreignLab.j) === ids(X1, X2) && !/Zebra|Fir Lab/.test(foreignLab.text));
    const foreignOrg = await gaps(LEADER, `?organizationId=${ORG2}`);
    check("3. naming another organization: ignored too", foreignOrg.j.filter.organizationId === null && labIdsOf(foreignOrg.j) === ids(X1, X2, X3) && !/Zebra|Fir Lab/.test(foreignOrg.text));
    const foreignGroup = insert("rollup_groups", { name: "Not mine", kind: "other", organization_id: ORG2, created_by_user_id: LEADER2 });
    insert("rollup_group_labs", { group_id: foreignGroup, lab_id: Y1 });
    const fg = await menu(LEADER, `?group=${foreignGroup}`);
    check("3. naming another organization's group: read as all labs, and the group isn't offered", fg.j.filter.group === "all" && rowLabs(fg.j) === ids(X1, X2) && !(fg.j.groups as any[]).some((x) => x.id === foreignGroup) && !/Not mine/.test(fg.text));
    const beta = await menu(LEADER, "?analyzer=beta");
    check("3. analyzer name contains 'beta': Sodium on Ben only", beta.j.rows.length === 1 && beta.j.rows[0].analyzer === "Betatron 9 (Ben)" && beta.j.rows[0].test === "Sodium");
    const sod = await gaps(LEADER, "?test=SOD");
    check("3. test name contains 'SOD' (any case): the four Sodium rows", sod.j.rows.length === 4 && (sod.j.rows as any[]).every((r) => r.test === "Sodium"), JSON.stringify(sod.j.totals));
    const both = await gaps(LEADER, `?group=${NORTH}&analyzer=Ben`);
    check("3. filters together: North and Ben gives the comparison and the review row", both.j.rows.length === 2 && (both.j.rows as any[]).every((r) => r.lab_id === X1 && /Ben/.test(r.analyzer)), JSON.stringify(both.j.rows));

    // 4. who
    const anon = await Promise.all([MENU, GAPS, `${MENU}.xlsx`, `${GAPS}.xlsx`].map((p) => call(p, null)));
    check("4. signed out: 401 on all four", anon.every((r) => r.s === 401), anon.map((r) => r.s).join());
    for (const [who, u] of [["a lab member who isn't a leader", MEM], ["a lab's own owner", O1], ["a Staff login", STAFF], ["a support login", SUPPORT]] as const) {
      const rs = await Promise.all([MENU, GAPS, `${MENU}.xlsx`, `${GAPS}.xlsx`].map((p) => call(p, u)));
      check(`4. ${who}: 403 SYSTEM_LEADER_ONLY on all four, and no row`, rs.every((r) => r.s === 403 && r.j.code === "SYSTEM_LEADER_ONLY" && !/Alphamatic|Sodium/.test(r.text)), rs.map((r) => `${r.s} ${r.j?.code}`).join());
    }
    const a3 = await Promise.all([MENU, `${GAPS}.xlsx`].map((p) => call(p, ADMIN3)));
    check("4. an admin of an organization with no plan: 403 PLAN_REQUIRED", a3.every((r) => r.s === 403 && r.j.code === "PLAN_REQUIRED"), a3.map((r) => `${r.s} ${r.j?.code}`).join());
    const findingsLabs = async (u: number) => {
      const f = await call("/api/readiness/rollup/findings", u);
      return ids(...(f.j.labs as any[]).map((l) => l.lab_id).filter((id: number) => id !== XT));
    };
    for (const [who, u, want] of [["the first system's admin", LEADER, ids(X1, X2, X3)], ["the second system's owner", LEADER2, ids(Y1)], ["an admin who also belongs to a standalone lab", DUAL, ids(X1, X2, X3, S1)]] as const) {
      const [mm, gg] = await Promise.all([menu(u), gaps(u)]);
      const fl = await findingsLabs(u);
      check(`4. ${who}: exactly the labs of their findings list, less the ended trial`, labIdsOf(mm.j) === want && labIdsOf(gg.j) === want && fl === want, `${labIdsOf(mm.j)} ${labIdsOf(gg.j)} ${fl}`);
    }
    const l2 = await menu(LEADER2);
    check("4. the second system's owner sees its own analyzer and test, and nothing of the first system", /Zebra Analyte/.test(l2.text) && !/Alder|Birch|Cedar|Alphamatic|Betatron/.test(l2.text));
    const asActive = await menu(LEADER, "", { "X-Active-Lab-Id": String(Y1) });
    check("4. naming another organization's lab as the active lab changes nothing", asActive.s === 200 && asActive.text === m.text);

    // 5. the workbooks
    const { default: ExcelJS } = await import("exceljs");
    const open = async (buf: Buffer) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf as any); return wb; };
    const dataRows = (ws: any) => { const out: any[][] = []; ws.eachRow((r: any, n: number) => { if (n > 1) out.push((r.values as any[]).slice(1)); }); return out; };
    const standard = (wb: any, name: string, identity: string) => {
      const problems: string[] = [];
      const names = wb.worksheets.map((s: any) => s.name);
      if (names[0] !== "About") problems.push(`first sheet ${names[0]}`);
      if ((wb.views?.[0]?.activeTab ?? 0) !== 0) problems.push("About not active");
      const about = wb.getWorksheet("About");
      if (about.getCell("A2").value !== `Prepared for: ${identity}`) problems.push(`About identity ${about.getCell("A2").value}`);
      for (const ws of wb.worksheets) {
        if (!(ws as any).sheetProtection?.sheet) problems.push(`${ws.name} not protected`);
        const hf = ws.headerFooter || {};
        if (!String(hf.oddHeader || "").includes(identity) || !String(hf.oddFooter || "").includes(identity)) problems.push(`${ws.name} header/footer`);
        if (ws.name === "About") continue;
        const h = ws.getRow(1).getCell(1);
        if (h.fill?.fgColor?.argb !== "FF01696F" || h.font?.color?.argb !== "FFFFFFFF" || !h.font?.bold || h.font?.name !== "Calibri" || h.font?.size !== 11 || ws.getRow(1).height !== 20) problems.push(`${ws.name} heading style`);
        const v = ws.views?.[0];
        if (v?.state !== "frozen" || v?.xSplit !== 2 || v?.ySplit !== 1) problems.push(`${ws.name} freeze ${JSON.stringify(v)}`);
        if (!ws.autoFilter) problems.push(`${ws.name} no filter`);
        if (ws.rowCount >= 3) {
          const even = ws.getRow(2).getCell(1), odd = ws.getRow(3).getCell(1);
          if (even.fill?.fgColor?.argb !== "FFFFFFFF" || odd.fill?.fgColor?.argb !== "FFEBF3F8") problems.push(`${ws.name} alternating rows`);
          if (even.border?.top?.color?.argb !== "FFD0D0D0" || even.font?.size !== 10 || even.font?.color?.argb !== "FF28251D") problems.push(`${ws.name} data style`);
        }
        ws.eachRow((r: any) => r.eachCell((c: any) => { const s = String(c.value ?? ""); if (/^(null|undefined)$/.test(s) || DASH.test(s)) problems.push(`${ws.name} ${c.address} ${s}`); }));
      }
      about.eachRow((r: any) => r.eachCell((c: any) => { if (DASH.test(String(c.value ?? ""))) problems.push(`About dash ${c.address}`); }));
      return problems;
    };
    const mx = await call(`${MENU}.xlsx`, LEADER);
    check("5. the menu workbook downloads as Excel, named for the system", mx.s === 200 && /spreadsheetml/.test(mx.type) && /attachment; filename="VeritaMap_Test_Menu_Across_Laboratories_Made-up_System_One_\d{4}-\d{2}-\d{2}\.xlsx"/.test(mx.disposition), `${mx.s} ${mx.type} ${mx.disposition}`);
    const mwb = await open(mx.buf);
    check("5. menu workbook: About, Test menu, By test, By laboratory", JSON.stringify(mwb.worksheets.map((s: any) => s.name)) === JSON.stringify(["About", "Test menu", "By test", "By laboratory"]));
    const mProblems = standard(mwb, "menu", "Made-up System One, 3 laboratories");
    check("5. menu workbook meets section 6 (About first and open, identity in three places, headings, C2, filters, rows, borders, protection, no null, no dashes)", mProblems.length === 0, mProblems.join(" | "));
    const mRows = dataRows(mwb.getWorksheet("Test menu"));
    check("5. the Test menu sheet holds the screen's rows, Birch's empty group a blank cell", mRows.length === 8 && JSON.stringify(mRows.map((r) => [r[0], r[1], r[2] ?? "", r[3], r[4], r[5], r[6]].join("|"))) === JSON.stringify(rowsOf(m.j)), JSON.stringify(mRows.slice(0, 3)));
    const byLab = dataRows(mwb.getWorksheet("By laboratory"));
    check("5. By laboratory says Cedar has no VeritaMap yet, in gray", byLab.some((r) => r[0] === "Cedar Lab" && r[5] === "No VeritaMap yet") && mwb.getWorksheet("By laboratory").getRow(4).getCell(6).font?.color?.argb === "FF7A7974", JSON.stringify(byLab));
    const sodX = await call(`${MENU}.xlsx?test=sod&group=${NORTH}`, LEADER);
    const sodWb = await open(sodX.buf);
    check("5. a filtered download holds the filtered screen (North, Sodium: 2 rows) and says so on About", dataRows(sodWb.getWorksheet("Test menu")).length === 2 && /Group: North\. Test name contains "sod"\./.test(String(sodWb.getWorksheet("About").getCell("A6").value)), String(sodWb.getWorksheet("About").getCell("A6").value));
    const gx = await call(`${GAPS}.xlsx`, LEADER);
    const gwb = await open(gx.buf);
    check("5. the missing studies workbook: About, Missing and overdue, By laboratory", gx.s === 200 && /VeritaCheck_Missing_Studies_Across_Laboratories_Made-up_System_One_/.test(gx.disposition) && JSON.stringify(gwb.worksheets.map((s: any) => s.name)) === JSON.stringify(["About", "Missing and overdue", "By laboratory"]), gx.disposition);
    const gProblems = standard(gwb, "gaps", "Made-up System One, 3 laboratories");
    check("5. missing studies workbook meets section 6", gProblems.length === 0, gProblems.join(" | "));
    const gws = gwb.getWorksheet("Missing and overdue");
    const gData = dataRows(gws);
    check("5. its rows are the screen's, with the date an overdue study was due", gData.length === 5 && gData[0][7] === "Overdue" && gData[0][9] === sodiumDue && gData[3][7] === "To review" && gData[1][9] == null, JSON.stringify(gData));
    check("5. status colors: overdue and missing bold red, to review bold amber", gws.getRow(2).getCell(8).font?.color?.argb === "FFA12C7B" && gws.getRow(2).getCell(8).font?.bold === true && gws.getRow(3).getCell(8).font?.color?.argb === "FFA12C7B" && gws.getRow(5).getCell(8).font?.color?.argb === "FF964219");
    const gLab = dataRows(gwb.getWorksheet("By laboratory"));
    check("5. By laboratory: Alder 2 missing, 1 overdue, 1 to review; Birch 1 missing; Cedar no VeritaMap", JSON.stringify(gLab.map((r) => [r[0], r[3], r[4], r[5], r[6], r[7] ?? ""])) === JSON.stringify([["Alder Lab", 2, 1, 3, 1, ""], ["Birch Lab", 1, 0, 1, 0, ""], ["Cedar Lab", 0, 0, 0, 0, "No VeritaMap yet"]]), JSON.stringify(gLab));
    const l2x = await open((await call(`${GAPS}.xlsx`, LEADER2)).buf);
    check("5. the second system's workbook is prepared for it and holds only its lab", l2x.getWorksheet("About").getCell("A2").value === "Prepared for: Made-up System Two, 1 laboratory" && dataRows(l2x.getWorksheet("Missing and overdue")).every((r) => r[0] === "Fir Lab"));

    // 6. read only and nameless
    const before6 = snapshot();
    for (const u of [LEADER, LEADER2, DUAL]) for (const p of [MENU, GAPS, `${MENU}.xlsx`, `${GAPS}.xlsx`]) for (const q of ["", `?group=${NORTH}&test=sod`, "?group=none&analyzer=a"]) await call(`${p}${q}`, u);
    check("6. nothing in the database changed after 36 reads and downloads (maps, studies, outside records, groups, the audit log, labs)", snapshot() === before6);
    const everything = [m, g, north, none, one, beta, sod, both, l2].map((r) => r.text).join("\n");
    const sheets = [mwb, gwb].flatMap((wb) => wb.worksheets.flatMap((ws: any) => { const out: string[] = []; ws.eachRow((r: any) => r.eachCell((c: any) => out.push(String(c.value ?? "")))); return out; })).join("\n");
    check("6. no person's name in any answer or workbook (the outside record's reviewer, the people who made the records)", !NAMES.test(everything) && !NAMES.test(sheets) && !/Binder 3/.test(everything));
  } finally {
    server.close();
  }
  console.log(failed ? `\n${failed} FAILED` : "\nALL PASS");
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
